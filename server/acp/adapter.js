/**
 * Unified v0.4 ACP runtime built strictly on official DSH `ctx.llm.registerAdapter` + `ctx.agents.create`.
 * Zero custom fake Agent, <5ms optimistic engine swaps backed by `AcpProcessPool` + `catalog-cache.json`,
 * strict auxiliary `purpose` isolation, `maxAttempts: 1`, Delta `pending -> unknown -> confirmed` state machine,
 * and a compact read-only compatibility shim for legacy `fleet-acp-*` bindings.
 */
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { createBindingStore, fleetDataDir, readJsonFailClosed, writeJsonAtomic } from '../config.js'
import { discoverPresets, probePreset } from './discovery.js'
import { buildHandoffPayload, hashHandoffDigest, parseImportedUpload, readSessionExportData, recordOperationReceipt } from './handoff.js'
import { buildSummaryContext, getHistoryIndex, parseTranscriptTurnsFull, resolveHistoryItem, warmHistoryIndex } from './history.js'
import { AcpProcessPool, canonicalizeCwd, isAuthError, normalizeSessionCatalog, selectPermissionOptions } from './pool.js'

export const ACP_PROVIDER_PREFIX = 'fleet-acp:'
export const providerForPreset = (presetId) => `${ACP_PROVIDER_PREFIX}${presetId}`
export const presetIdFromProvider = (p) => (typeof p === 'string' && p.startsWith(ACP_PROVIDER_PREFIX) ? p.slice(ACP_PROVIDER_PREFIX.length) : null)

const httpErr = (msg, statusCode = 400, code) => Object.assign(new Error(msg), { statusCode, ...(code ? { code } : {}) })
const isInternalUser = (m) => m?.role === 'user' && (m.source?.kind === 'model-selection' || m.source?.kind === 'runtime-context')

function extractToolTarget(upd) {
  const loc = Array.isArray(upd?.locations) && upd.locations[0]?.path ? String(upd.locations[0].path) : ''
  const inp = upd?.rawInput && typeof upd.rawInput === 'object' ? upd.rawInput : null
  const raw = loc || inp?.path || inp?.file_path || inp?.filePath || inp?.command || inp?.cmd || ''
  return String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 60)
}

function formatToolAuditLine(upd, rec) {
  const base = String(upd?.title || rec?.title || upd?.kind || rec?.kind || upd?.toolCallId || 'tool').trim()
  const target = extractToolTarget(upd) || rec?.target || ''
  const label = (target && !base.includes(target) ? `${base} ${target}` : base).slice(0, 88)
  const dur = rec?.startedAt ? `${Math.max(0, (Date.now() - rec.startedAt) / 1000).toFixed(1)}s` : ''
  return upd?.status === 'failed'
    ? `▸ ${label}${dur ? ` · ${dur}` : ''} · failed ✗`
    : `▸ ${label}${dur ? ` · ${dur}` : ''} ✓`
}

const extractSystemPrompt = (msgs) => (Array.isArray(msgs) ? msgs : []).filter((m) => m?.role === 'system').flatMap((m) => typeof m.content === 'string' ? [m.content] : (Array.isArray(m.content) ? m.content.filter((b) => b?.type === 'text').map((b) => b.text) : [])).map((s) => String(s || '').trim()).filter(Boolean).join('\n\n').slice(0, 12_000)
function extractMessagesForDelta(messages) {
  const turns = []
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || isInternalUser(m)) continue
    const blocks = Array.isArray(m.content) ? m.content : []
    const text = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim()
    const tools = blocks.filter((b) => b?.type === 'tool-call').map((b) => ({ name: b.name || 'tool', summary: String(b.arguments || '').slice(0, 60) }))
    if (text || tools.length) turns.push({ role: m.role, text, ...(tools.length ? { tools } : {}) })
  }
  return turns
}

function extractLastUserImages(messages) {
  for (let i = (Array.isArray(messages) ? messages.length : 0) - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (m?.role !== 'user' || isInternalUser(m)) continue
    return (Array.isArray(m.content) ? m.content : [])
      .filter((b) => b?.type === 'image' && b.attachment?.data && b.attachment?.mediaType)
      .map((b) => ({ type: 'image', mimeType: b.attachment.mediaType, data: Buffer.isBuffer(b.attachment.data) ? b.attachment.data.toString('base64') : String(b.attachment.data) }))
  }
  return []
}

function turnsFromReplayedUpdates(updates) {
  const turns = []
  for (const p of updates || []) {
    const upd = p?.update || p, kind = upd?.sessionUpdate, txt = upd?.content?.text || ''
    if (!txt) continue
    const prev = turns[turns.length - 1]
    if (kind === 'user_message_chunk') prev?.role === 'user' ? (prev.text += txt) : turns.push({ role: 'user', text: txt })
    else if (kind === 'agent_message_chunk') prev?.role === 'assistant' ? (prev.text += txt) : turns.push({ role: 'assistant', text: txt })
    else if (kind === 'agent_thought_chunk') prev?.role === 'assistant' ? (prev.reasoning = (prev.reasoning || '') + txt) : turns.push({ role: 'assistant', text: '', reasoning: txt })
  }
  return turns
}

export function buildSeedEvents({ title = '', turns = [], provider = 'acp', model = 'acp', selection = null } = {}) {
  const events = [], now = Date.now()
  const push = (type, data, extra) => events.push({ type, seq: events.length, time: now, data, ...(extra || {}) })
  if (title) push('session/title', { title: String(title).slice(0, 120), messageSeqs: [], source: { kind: 'user' } })
  let turnNum = 0, openTurn = null
  const closeTurn = () => { if (openTurn !== null) { push('step/end', { turn: openTurn, step: 1 }); push('turn/end', { turn: openTurn, reason: { kind: 'completed' } }); openTurn = null } }
  for (const t of turns || []) {
    if (t.role === 'user' && t.text) {
      closeTurn(); openTurn = ++turnNum
      push('turn/start', { turn: turnNum }); push('step/start', { turn: turnNum, step: 1 })
      push('user/message', { id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: String(t.text) }] }, { surfaceOp: 'append' })
    } else if (t.role === 'assistant' && (t.text || t.reasoning)) {
      if (openTurn === null) { openTurn = ++turnNum; push('turn/start', { turn: turnNum }); push('step/start', { turn: turnNum, step: 1 }) }
      const content = [...(t.reasoning ? [{ type: 'reasoning', text: String(t.reasoning) }] : []), ...(t.text ? [{ type: 'text', text: String(t.text) }] : [])]
      push('assistant/message', { turn: openTurn, step: 1, message: { id: randomUUID(), role: 'assistant', source: { kind: 'model', provider: t.provider || provider, model: t.model || model }, content }, stream: [] }, { surfaceOp: 'append' })
      closeTurn()
    }
  }
  closeTurn()
  if (selection?.provider && selection?.model) {
    push('model/selection', { provider: selection.provider, model: selection.model, ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) })
  }
  return events
}

function pickModelAndEffort(cat = {}, presetId, modelId, reasoningEffort) {
  const baseModels = Array.isArray(cat.baseModels) ? cat.baseModels : []
  let selectedModel = modelId || cat.currentBaseModel || cat.currentModelId || presetId
  let baseEntry = baseModels.find((b) => b.id === selectedModel) || null
  let inferred = reasoningEffort
  if (!baseEntry && selectedModel) {
    const pref = baseModels.find((bm) => selectedModel.startsWith(`${bm.id}-`))
    if (pref) { baseEntry = pref; if (!inferred) inferred = selectedModel.slice(pref.id.length + 1); selectedModel = pref.id }
  }
  const selectedEffort = inferred || (baseEntry?.efforts?.length
    ? (baseEntry.efforts.some((e) => e.id === cat.currentThoughtLevel) ? cat.currentThoughtLevel : (baseEntry.defaultEffort || baseEntry.efforts[0].id))
    : undefined)
  return { selectedModel, baseEntry, selectedEffort: selectedEffort || undefined }
}

export class AcpRuntime {
  constructor({ ctx, configStore, dataDir = fleetDataDir(), pool = null, logger = null, warmHistory = null } = {}) {
    this.ctx = ctx; this.configStore = configStore; this.dataDir = dataDir
    this.logger = logger || ctx?.logger || null
    this.warmHistory = warmHistory === null ? Boolean(ctx?.webServer) : Boolean(warmHistory)
    this.pool = pool || new AcpProcessPool({ dataDir, logger: this.logger })
    this.storeFile = path.join(dataDir, 'shared-sessions.json')
    this.bindings = new Map(); this.listeners = new Set(); this.legacyCleanups = []
    this.adapterHandle = null; this.legacyReconciled = false; this._warming = new Set(); this._disposed = false
    this.hostServices = { llm: null, agents: null, sessions: null, workspaceRegistry: null, sessionPersistence: null, approval: null, agentDefaultModel: null, agentPresets: null }
    this._loadPersisted()
  }

  _loadPersisted() {
    try {
      const res = readJsonFailClosed(this.storeFile, { version: 1, sessions: {} })
      for (const [sid, e] of Object.entries((res.ok && res.data?.sessions) || {})) {
        if (sid && !sid.startsWith('fleet-acp-') && e && typeof e === 'object') this.bindings.set(sid, { ...e, sessionId: sid, status: e.readonly ? 'readonly' : 'idle' })
      }
    } catch {}
    // Backward-compat shim: load legacy `fleet-acp-*` bindings from `bindings.json` as read-only records
    try {
      for (const [sid, e] of createBindingStore(this.dataDir).loadAll().entries()) {
        if (!this.bindings.has(sid)) this.bindings.set(sid, { ...e, sessionId: sid, legacy: true, readonly: true, status: 'readonly' })
      }
    } catch {}
  }

  _persist() {
    clearImmediate(this._persistTimer); this._persistTimer = null
    try { writeJsonAtomic(this.storeFile, { version: 1, updatedAt: Date.now(), sessions: Object.fromEntries([...this.bindings.entries()].filter(([sid, e]) => !e.legacy && !sid.startsWith('fleet-acp-'))) }) } catch {}
  }

  _commit(sessionId) { if (!this._persistTimer) { this._persistTimer = setImmediate(() => this._persist()); this._persistTimer.unref?.() } const snap = this.getBinding(sessionId); this._notify('binding', snap); return snap }

  attachHostServices() {
    if (!this.ctx?.inject) return
    const bindOpt = (k) => { try { this.ctx.inject([k], (s) => { this.hostServices[k] = s[k]; s.effect?.(() => () => { this.hostServices[k] = null }, `dsh-fleet: ${k}`) }) } catch {} }
    try {
      this.ctx.inject(['llm'], (s) => {
        this.hostServices.llm = s.llm; this.refreshAdapterRoutes()
        s.effect?.(() => () => { try { this.adapterHandle?.() } catch {}; this.adapterHandle = null; this.hostServices.llm = null }, 'dsh-fleet: acp llm')
      })
    } catch {}
    try {
      this.ctx.inject(['sessions', 'agents', 'workspaceRegistry', 'sessionPersistence'], (s) => {
        Object.assign(this.hostServices, { sessions: s.sessions, agents: s.agents, workspaceRegistry: s.workspaceRegistry, sessionPersistence: s.sessionPersistence })
        void this._reconcileLegacySessions().catch(() => {})
        s.effect?.(() => () => { void this.disposeAll() }, 'dsh-fleet: acp runtime')
      })
    } catch {}
    try { this.ctx.inject(['agents', 'sessions'], (s) => { this.hostServices.agents ||= s.agents; this.hostServices.sessions ||= s.sessions }) } catch {}
    bindOpt('approval'); bindOpt('agentDefaultModel'); bindOpt('agentPresets')
    if (this.warmHistory) warmHistoryIndex({ presets: this.listPresets() })
  }

  // ~20-line backward-compat shim so legacy `~/.dsh-test` `fleet-acp-*` sessions open cleanly read-only
  async _reconcileLegacySessions() {
    if (this.legacyReconciled) return
    this.legacyReconciled = true
    const { sessions, agents, sessionPersistence } = this.hostServices
    if (!sessions || !agents || !sessionPersistence) return
    for (const b of this.bindings.values()) {
      if (!b.legacy || agents.get?.(b.sessionId)) continue
      try {
        if (!(await sessionPersistence.stat(b.sessionId))) continue
        const h = await sessionPersistence.open(b.sessionId, 'read'), cold = await h.read(0); await h.close?.().catch(() => {})
        const session = sessions.prepare(b.sessionId, { seed: cold.events, meta: structuredClone(h.header), inheritedEventCount: h.inheritedEventCount, eventState: cold.eventState })
        const detachS = sessions.enter(session); sessions.announce(session)
        const stub = {
          id: b.sessionId, session, ctx: this.ctx, status: 'idle', inbox: { nextTurn: [], nextStep: [], clear() {}, append() {} },
          model: { current: () => ({ provider: providerForPreset(b.presetId), model: b.currentModelId || b.presetId }), select() {} },
          followup() { throw new Error('旧版 fleet-acp 会话为只读兼容记录，请使用「交接分叉」迁移为原生会话') },
          steer() {}, send() {}, inject() {}, cancel() {}, whenIdle: () => Promise.resolve(),
        }
        const detachA = agents.register?.(stub)
        this.legacyCleanups.push(() => { try { detachA?.() } catch {}; try { detachS?.() } catch {} })
      } catch {}
    }
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  _notify(type, payload) { for (const fn of this.listeners) { try { fn({ type, payload, ts: Date.now() }) } catch {} } }

  listPresets({ force = false } = {}) {
    const customAcp = this.configStore.load().customAcp, key = JSON.stringify(customAcp), now = Date.now()
    if (force || !this._presetCache || this._presetCache.key !== key || (now - this._presetCache.at) > 5000) {
      this._presetCache = { key, at: now, list: discoverPresets({ customAcp, dataDir: this.dataDir }) }
    }
    return this._presetCache.list.map((p) => {
      const c = this.pool.getCachedCatalog(p.id), hasCachedCatalog = Boolean(c)
      const warmReady = Boolean(p.installed && (this.pool.hasAlivePreset(p.id) || hasCachedCatalog))
      return { ...p, ...(c ? { cachedCatalog: c } : {}), hasCachedCatalog, warmReady }
    })
  }

  getTelemetry() {
    const hist = getHistoryIndex()
    const history = hist.getStats?.() || { count: hist.byKey?.size || 0, indexedAt: hist.lastScanAt || 0 }
    let activeBindings = 0
    for (const b of this.bindings.values()) if (!b.legacy && b.activeEngine && b.activeEngine !== 'dsh-native') activeBindings += 1
    return { pool: this.pool.getStats(), history, activeBindings }
  }

  async probePresetById(id) {
    const preset = this.listPresets({ force: true }).find((p) => p.id === id)
    if (!preset) throw httpErr(`Unknown ACP preset: ${id}`, 404)
    const res = await probePreset(preset, { dataDir: this.dataDir, pool: this.pool })
    this._notify('presets', this.listPresets({ force: true }))
    return res
  }

  getBinding(sessionId) {
    const b = this.bindings.get(sessionId)
    if (!b) return null
    const pid = b.activeEngine && b.activeEngine !== 'dsh-native' ? b.activeEngine : null
    const tid = pid ? (b.engineThreads?.[pid]?.acpSessionId || b.acpSessionId) : null
    return { ...b, shared: !b.legacy, liveConnected: Boolean(pid && tid && this.pool.getAliveClient(pid, b.cwd)), deltaStatus: b.handoff?.state || 'idle' }
  }

  listBindings() { return [...this.bindings.keys()].map((id) => this.getBinding(id)).filter(Boolean) }

  _bestCatalog(binding, pid) {
    const bCat = binding?.catalogByEngine?.[pid]
    return (bCat?.baseModels?.length ? bCat : null) || this.pool.getCachedCatalog(pid) || bCat || {}
  }

  _findCatalogForPreset(pid) {
    const cached = this.pool.getCachedCatalog(pid)
    if (cached) return cached
    for (const b of this.bindings.values()) {
      const cat = b.catalogByEngine?.[pid] || (b.presetId === pid ? b : null)
      if (cat?.baseModels?.length || cat?.models?.length) return cat
    }
    return null
  }

  createLlmAdapter() {
    const rt = this
    return {
      providerInfo(provider) { const p = rt.listPresets().find((x) => x.id === presetIdFromProvider(provider)); return { id: provider, name: p ? `${p.label} (ACP)` : provider } },
      providerRetryPolicy() { return { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, retryableCodes: [] } },
      imageRequestPricing() { return undefined },
      imageRequestTarget(_p, _m, img) { return { width: img.width, height: img.height, maxBytes: img.bytes } },
      async listModels() { return [] },
      async resolveModel(provider, model) {
        const cat = rt._findCatalogForPreset(presetIdFromProvider(provider)), bms = cat?.baseModels || []
        const matched = bms.find((m) => m.id === model) || bms.find((m) => String(model || '').startsWith(`${m.id}-`)) || null
        const raw = matched ? (matched.efforts || []) : (!bms.length && Array.isArray(cat?.thoughtLevels) ? cat.thoughtLevels : [])
        const efforts = raw.map((e) => ({ id: e.id, name: e.name || e.id }))
        return {
          provider, id: model, name: matched?.name || model, context: { contextWindow: Number(matched?.contextWindow) || 200_000 },
          defaultMaxTokens: Number(matched?.maxTokens) || 16_384, inputModalities: ['text', 'image'],
          ...(efforts.length ? { reasoning: { efforts, defaultEffort: matched?.defaultEffort || efforts[0].id } } : {}),
        }
      },
      async prepareCall(provider, model, signal) { return { model: await this.resolveModel(provider, model, signal), stream: (o) => this.stream(o) } },
      stream(options) { return rt._streamAdapterCall(options) },
    }
  }

  refreshAdapterRoutes() {
    const llm = this.hostServices.llm
    if (!llm || typeof llm.registerAdapter !== 'function') return
    const providers = this.listPresets().filter((p) => p.installed).map((p) => providerForPreset(p.id))
    this._registeredProviders = new Set(providers)
    if (this.adapterHandle?.replace) { try { this.adapterHandle.replace(providers); return } catch {} }
    if (providers.length) try { this.adapterHandle = llm.registerAdapter(providers, this.createLlmAdapter()) } catch {}
  }

  async _syncThreadConfig(client, acpSessionId, presetId, cat, { model, reasoningEffort, modeId }) {
    let next = cat
    const known = !next.baseModels?.length || next.baseModels.some((b) => b.id === model) || next.models?.some((m) => m.id === model)
    if (model && model !== presetId && known && model !== next.currentBaseModel && model !== next.currentModelId) {
      try {
        if (next.hasConfigModel) {
          const r = await client.sessionSetConfigOption({ sessionId: acpSessionId, configId: 'model', value: model })
          next = r?.configOptions ? normalizeSessionCatalog(r, next) : { ...next, currentBaseModel: model, currentModelId: model }
        } else { await client.sessionSetModel({ sessionId: acpSessionId, modelId: model }); next = { ...next, currentModelId: model } }
      } catch {}
    }
    if (reasoningEffort && next.hasConfigEffort && reasoningEffort !== next.currentThoughtLevel) {
      try {
        const r = await client.sessionSetConfigOption({ sessionId: acpSessionId, configId: next.effortConfigId || 'thought_level', value: reasoningEffort })
        next = r?.configOptions ? normalizeSessionCatalog(r, next) : { ...next, currentThoughtLevel: reasoningEffort }
      } catch {}
    }
    if (modeId && modeId !== next.currentModeId) {
      try { await client.sessionSetMode({ sessionId: acpSessionId, modeId }) }
      catch { try { await client.sessionSetConfigOption({ sessionId: acpSessionId, configId: 'mode', value: modeId }) } catch {} }
      next = { ...next, currentModeId: modeId }
    }
    this.pool.updateCatalogCache(presetId, next)
    return next
  }

  async *_streamAdapterCall(options) {
    const presetId = presetIdFromProvider(options?.provider), sessionId = String(options?.sessionId || '')
    const binding = sessionId ? this.bindings.get(sessionId) : null

    // Auxiliary LLM calls (`purpose` set: title / compaction) route to saved native DSH model and NEVER touch ACP threads
    if (options?.purpose) {
      const nativeSel = binding?.savedNativeModel || this.hostServices.agentDefaultModel?.currentSelection?.()
      if (nativeSel && this.hostServices.llm && !String(nativeSel.provider || '').startsWith(ACP_PROVIDER_PREFIX)) {
        yield* this.hostServices.llm.stream({ ...options, provider: nativeSel.provider, model: nativeSel.model, reasoningEffort: nativeSel.reasoningEffort || undefined })
        return
      }
      const txt = binding?.title || 'Conversation'
      yield { type: 'block-start', index: 0, blockType: 'text' }; yield { type: 'text-delta', index: 0, text: txt }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: txt } }; yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }

    const preset = this.listPresets().find((p) => p.id === presetId && p.installed)
    if (!preset) throw httpErr(`ACP engine "${presetId}" is not installed`, 400, 'NO_ADAPTER')
    const liveAgent = this.hostServices.agents?.get?.(sessionId) || null
    const session = liveAgent?.session || this.hostServices.sessions?.get?.(sessionId) || null
    const cwd = canonicalizeCwd(session?.header?.cwd || binding?.cwd || process.cwd())
    const activeBinding = binding || this._buildNewBinding({ sessionId, origin: 'shared', preset, cwd, ws: null, title: preset.label, savedNativeModel: null })
    if (!binding && sessionId) this.bindings.set(sessionId, activeBinding)

    const prevMeta = activeBinding.engineThreads?.[preset.id] || null, sysPrompt = extractSystemPrompt(options?.messages), sysHash = sysPrompt ? hashHandoffDigest(sysPrompt) : ''
    const thread = await this.pool.ensureThread({ preset, cwd, acpSessionId: prevMeta?.acpSessionId || null, prevCatalog: this._bestCatalog(activeBinding, preset.id), systemPrompt: sysPrompt })
    const syncedCat = await this._syncThreadConfig(thread.client, thread.acpSessionId, preset.id, thread.catalog, { model: options?.model, reasoningEffort: options?.reasoningEffort, modeId: activeBinding.currentModeId })
    activeBinding.catalogByEngine = { ...(activeBinding.catalogByEngine || {}), [preset.id]: syncedCat }
    if (activeBinding.activeEngine === preset.id) {
      Object.assign(activeBinding, syncedCat, { acpSessionId: thread.acpSessionId, resumedVia: thread.resumedVia })
      if (options?.model && options.model !== preset.id) activeBinding.currentModelId = options.model
      if (options?.reasoningEffort) activeBinding.currentThoughtLevel = options.reasoningEffort
    }
    const threadMeta = { ...(prevMeta || {}), acpSessionId: thread.acpSessionId, lastSyncedCount: thread.resumedNative ? (prevMeta?.lastSyncedCount || 0) : 0, generation: (prevMeta?.generation || 0) + (thread.resumedNative ? 0 : 1), state: prevMeta?.state === 'unknown' ? 'unknown' : 'idle', updatedAt: Date.now() }
    activeBinding.engineThreads = { ...(activeBinding.engineThreads || {}), [preset.id]: threadMeta }

    const allTurns = extractMessagesForDelta(options?.messages), lastTurn = allTurns[allTurns.length - 1]
    const priorTurns = lastTurn?.role === 'user' ? allTurns.slice(0, -1) : allTurns
    const deltaTurns = priorTurns.slice(Math.min(threadMeta.lastSyncedCount || 0, priorTurns.length))
    let promptBody = (lastTurn?.role === 'user' ? lastTurn.text : '') || 'Continue.', sentDelta = false
    if (sysPrompt && thread.systemInjected) threadMeta.systemPromptHash = sysHash
    else if (sysPrompt && !thread.resumedNative && threadMeta.systemPromptHash !== sysHash) { promptBody = `[Host System Instructions]\n${sysPrompt}\n\n---\n\n${promptBody}`; threadMeta.systemPromptHash = sysHash }
    const reqId = randomUUID(), isUnknown = threadMeta.state === 'unknown' || activeBinding.handoff?.state === 'unknown'
    const handoffText = activeBinding.pendingContext || (deltaTurns.length ? buildSummaryContext(deltaTurns, { engineLabel: 'prior engine turns in this shared conversation', title: activeBinding.title }) : '')
    if (handoffText && !isUnknown) {
      promptBody = `${handoffText}\n\n---\n\n${promptBody}`; sentDelta = true
      const digestHash = hashHandoffDigest(handoffText)
      activeBinding.pendingContext = handoffText
      Object.assign(threadMeta, { state: 'unknown', pendingRequestId: reqId, pendingSyncedCount: priorTurns.length, lastDigestHash: digestHash, updatedAt: Date.now() })
      activeBinding.handoff = { ...(activeBinding.handoff || {}), state: 'unknown', requestId: reqId, digestHash, updatedAt: Date.now() }
      this._persist()
    }

    const queue = [], closeOpen = () => { if (!openBlock) return; const ob = openBlock; openBlock = null; push({ type: 'block-end', index: ob.index, block: { type: ob.type, text: ob.text } }) }
    let wake = null, finished = false, promptError = null, openBlock = null, nextIdx = 0, stopReason = 'end_turn'
    const push = (ch) => { queue.push(ch); if (wake) { const w = wake; wake = null; w() } }
    const emitDelta = (type, text) => {
      if (!text) return
      if (openBlock && openBlock.type !== type) closeOpen()
      if (!openBlock) { openBlock = { index: nextIdx++, type, text: '' }; push({ type: 'block-start', index: openBlock.index, blockType: type }) }
      openBlock.text += text; push({ type: type === 'reasoning' ? 'reasoning-delta' : 'text-delta', index: openBlock.index, text })
    }
    this.pool.markActive(thread.key, 1)
    const unsubPerm = thread.client.onSessionPermission(thread.acpSessionId, async (params) => {
      const { allowOpt, rejectOpt } = selectPermissionOptions(params?.options)
      if (this.hostServices.approval && liveAgent) {
        try {
          const toolName = String(params?.toolCall?.title || params?.toolCall?.kind || 'ACP Tool')
          const outcome = await this.hostServices.approval.request({ agent: liveAgent, toolName, callId: params?.toolCall?.toolCallId ? String(params.toolCall.toolCallId) : undefined, reason: `${preset.label} requests permission: ${toolName}`, signal: options?.signal })
          if (outcome === 'allowed-once' && allowOpt) return { outcome: { outcome: 'selected', optionId: allowOpt.optionId } }
          if (outcome === 'cancelled') return { outcome: { outcome: 'cancelled' } }
        } catch {}
      }
      return { outcome: rejectOpt ? { outcome: 'selected', optionId: rejectOpt.optionId } : { outcome: 'cancelled' } }
    })
    const toolRuns = new Map()
    const unsubUpdate = thread.client.onSessionUpdate(thread.acpSessionId, (params) => {
      const upd = params?.update || params, kind = upd?.sessionUpdate
      if (kind === 'agent_thought_chunk' && upd.content?.text) emitDelta('reasoning', upd.content.text)
      else if (kind === 'agent_message_chunk' && upd.content?.text) emitDelta('text', upd.content.text)
      else if (kind === 'tool_call' || kind === 'tool_call_update') {
        const tid = upd.toolCallId ? String(upd.toolCallId) : ''
        const prev = tid ? toolRuns.get(tid) : null
        const rec = prev || { startedAt: Date.now(), title: '', kind: '', target: '', done: false }
        if (upd.title && !rec.title) rec.title = String(upd.title)
        if (upd.kind && !rec.kind) rec.kind = String(upd.kind)
        const target = extractToolTarget(upd)
        if (target && !rec.target) rec.target = target
        if (tid && !prev) toolRuns.set(tid, rec)
        if ((upd.status === 'completed' || upd.status === 'failed') && !rec.done) {
          rec.done = true
          const line = formatToolAuditLine(upd, prev)
          const prefix = openBlock?.type === 'reasoning' && openBlock.text && !openBlock.text.endsWith('\n') ? '\n' : ''
          emitDelta('reasoning', `${prefix}${line}\n`)
        }
      } else if (kind === 'config_option_update' && Array.isArray(upd.configOptions)) {
        const nextCat = normalizeSessionCatalog({ configOptions: upd.configOptions }, activeBinding.catalogByEngine?.[preset.id] || {})
        activeBinding.catalogByEngine[preset.id] = nextCat; this.pool.updateCatalogCache(preset.id, nextCat)
        if (activeBinding.activeEngine === preset.id) Object.assign(activeBinding, nextCat)
        this._commit(sessionId)
      } else if (kind === 'current_mode_update' && upd.currentModeId) { activeBinding.currentModeId = String(upd.currentModeId); this._commit(sessionId) }
      else if (kind === 'available_commands_update' && Array.isArray(upd.availableCommands)) {
        activeBinding.availableCommands = upd.availableCommands.filter((c) => typeof c?.name === 'string').map((c) => ({ name: c.name, description: c.description || '', inputHint: c.input?.hint || '' }))
        this._notify('binding', this.getBinding(sessionId))
      }
    })
    const onAbort = () => { try { thread.client.sessionCancel({ sessionId: thread.acpSessionId }) } catch {} }
    if (options?.signal) { if (options.signal.aborted) onAbort(); else options.signal.addEventListener('abort', onAbort, { once: true }) }
    const promptPromise = thread.client.sessionPrompt({ sessionId: thread.acpSessionId, prompt: [{ type: 'text', text: promptBody }, ...extractLastUserImages(options?.messages)] })
      .then((res) => { stopReason = res?.stopReason || 'end_turn' }).catch((err) => { promptError = err })
      .finally(() => { finished = true; unsubUpdate(); unsubPerm(); this.pool.markActive(thread.key, -1); options?.signal?.removeEventListener?.('abort', onAbort); closeOpen(); if (wake) { const w = wake; wake = null; w() } })
    while (!finished || queue.length) { if (queue.length) yield queue.shift(); else if (!finished) await new Promise((r) => { wake = r }) }
    await promptPromise
    if (promptError) { Object.assign(activeBinding, { status: isAuthError(promptError) ? 'needs-auth' : 'error', error: String(promptError?.message ?? promptError), updatedAt: Date.now() }); this._commit(sessionId); throw promptError }
    if (sentDelta) { activeBinding.pendingContext = null; Object.assign(threadMeta, { state: 'confirmed', pendingRequestId: null, pendingSyncedCount: null }); activeBinding.handoff = { ...(activeBinding.handoff || {}), state: 'confirmed', requestId: reqId, updatedAt: Date.now() } }
    threadMeta.lastSyncedCount = priorTurns.length + 2; threadMeta.updatedAt = Date.now()
    Object.assign(activeBinding, { status: 'ready', error: null, updatedAt: Date.now() }); this._commit(sessionId)
    yield { type: 'finish', reason: { kind: (options?.signal?.aborted || stopReason === 'cancelled') ? 'aborted' : 'stop' } }
  }

  /** Cindy-style <5ms optimistic engine switch: updates `agent.model.select` ONLY (never `ctx.agentDefaultModel`). */
  async switchEngine(sessionIdOrBody, maybeBody = {}) {
    const isObj = sessionIdOrBody && typeof sessionIdOrBody === 'object'
    const sessionId = isObj ? sessionIdOrBody.sessionId : sessionIdOrBody
    const { targetEngine, modelId, reasoningEffort } = isObj ? sessionIdOrBody : (maybeBody || {})

    if (this.configStore.load().experimentalInPlaceSwitch === false) throw httpErr('实验性原地热切已关闭，请使用「交接分叉」或在设置中开启', 403, 'inplace_disabled')
    if (!sessionId || String(sessionId).startsWith('fleet-acp-')) throw httpErr('旧版 ACP 会话请使用「交接分叉」迁移至原生会话', 400, 'not_host_session')
    const agent = this.hostServices.agents?.get?.(sessionId)
    if (!agent) throw httpErr('当前会话尚未激活为宿主对话，请先发送消息或使用分叉', 404, 'agent_not_live')
    if (agent.session?.header?.origin === 'subagent') throw httpErr('子 Agent 会话不支持原地切换引擎', 409, 'subagent_owned')
    if (agent.status !== 'idle') throw httpErr('当前轮次仍在运行，请等待空闲后再切换引擎', 409, 'agent_busy')
    if (agent.inbox?.nextTurn?.length) throw httpErr('队列中存在待发送消息，请先清空或完成后再切换', 409, 'inbox_pending')

    let binding = this.bindings.get(sessionId)
    const curSel = agent.model?.current?.() || null
    const isNative = (s) => Boolean(s?.provider && !String(s.provider).startsWith(ACP_PROVIDER_PREFIX))
    if (!binding) {
      binding = this._buildNewBinding({ sessionId, origin: 'shared', preset: null, cwd: canonicalizeCwd(agent.session?.header?.cwd || process.cwd()), ws: null, title: 'DSH 原生', savedNativeModel: isNative(curSel) ? curSel : null })
      this.bindings.set(sessionId, binding)
    } else if (!binding.savedNativeModel && isNative(curSel)) binding.savedNativeModel = { ...curSel }

    if (!targetEngine || targetEngine === 'dsh-native' || targetEngine === 'dsh') {
      const restore = binding.savedNativeModel || this.hostServices.agentDefaultModel?.currentSelection?.()
      if (!restore?.provider || !restore?.model) throw httpErr('未找到可恢复的 DSH 原生默认模型', 400)
      agent.model.select({ provider: restore.provider, model: restore.model, ...(restore.reasoningEffort ? { reasoningEffort: restore.reasoningEffort } : {}) })
      Object.assign(binding, { activeEngine: 'dsh-native', presetId: 'dsh-native', family: 'dsh', engineLabel: 'DSH 原生', status: 'ready', error: null, updatedAt: Date.now() })
      return this._commit(sessionId)
    }

    const preset = this.listPresets().find((p) => p.id === targetEngine && p.installed)
    if (!preset) throw httpErr(`目标 ACP 引擎未安装：${targetEngine}`, 400)
    if (!this._registeredProviders?.has(providerForPreset(preset.id))) this.refreshAdapterRoutes()
    const cat = this._bestCatalog(binding, preset.id)
    const { selectedModel, baseEntry, selectedEffort } = pickModelAndEffort(cat, preset.id, modelId, reasoningEffort)
    const nextSel = { provider: providerForPreset(preset.id), model: selectedModel, ...(selectedEffort ? { reasoningEffort: selectedEffort } : {}) }
    if (this.hostServices.llm?.resolveCallConfig) await this.hostServices.llm.resolveCallConfig(nextSel)
    agent.model.select(nextSel)

    const updatedCat = {
      models: cat.models || [], baseModels: cat.baseModels || [], thoughtLevels: cat.thoughtLevels || [], modes: cat.modes || [],
      hasConfigModel: Boolean(cat.hasConfigModel), hasConfigEffort: Boolean(cat.hasConfigEffort), effortConfigId: cat.effortConfigId || null,
      currentModeId: cat.currentModeId || null, currentModelId: selectedModel, currentBaseModel: baseEntry?.id || selectedModel, currentThoughtLevel: selectedEffort || null,
    }
    Object.assign(binding, updatedCat, { activeEngine: preset.id, presetId: preset.id, family: preset.family, engineLabel: preset.label, acpSessionId: binding.engineThreads?.[preset.id]?.acpSessionId || null, status: 'ready', error: null, updatedAt: Date.now() })
    binding.catalogByEngine = { ...(binding.catalogByEngine || {}), [preset.id]: updatedCat }
    if (!cat.baseModels?.length && !cat.models?.length) this._warmPresetCatalog(preset, binding.cwd, sessionId)
    return this._commit(sessionId)
  }

  _warmPresetCatalog(preset, cwd, sessionId) {
    if (!preset?.installed || this._disposed || this._warming.has(preset.id)) return
    this._warming.add(preset.id)
    void (async () => {
      try {
        const b0 = this.bindings.get(sessionId), thread = await this.pool.ensureThread({ preset, cwd: canonicalizeCwd(cwd || process.cwd()), acpSessionId: b0?.engineThreads?.[preset.id]?.acpSessionId || null })
        if (this._disposed || !thread?.catalog) return
        const cat = thread.catalog, prov = providerForPreset(preset.id)
        for (const [sid, b] of this.bindings.entries()) {
          if (b.legacy || b.activeEngine !== preset.id || b.catalogByEngine?.[preset.id]?.baseModels?.length || b.catalogByEngine?.[preset.id]?.models?.length) continue
          const ph = !b.currentModelId || b.currentModelId === preset.id, p = pickModelAndEffort(cat, preset.id, ph ? undefined : b.currentModelId, ph ? undefined : b.currentThoughtLevel)
          const merged = { ...cat, currentModelId: p.selectedModel, currentBaseModel: p.baseEntry?.id || p.selectedModel, ...(p.selectedEffort ? { currentThoughtLevel: p.selectedEffort } : {}) }
          b.catalogByEngine = { ...(b.catalogByEngine || {}), [preset.id]: merged }
          if (sid === sessionId && thread.acpSessionId && !b.engineThreads?.[preset.id]?.acpSessionId) {
            b.engineThreads = { ...(b.engineThreads || {}), [preset.id]: { acpSessionId: thread.acpSessionId, lastSyncedCount: 0, generation: 1, state: 'idle', updatedAt: Date.now() } }; b.acpSessionId = thread.acpSessionId
          }
          Object.assign(b, merged, { updatedAt: Date.now() })
          const live = this.hostServices.agents?.get?.(sid), cur = live?.model?.current?.()
          if (ph && live?.status === 'idle' && cur?.provider === prov && cur?.model === preset.id) try { live.model.select({ provider: prov, model: p.selectedModel, ...(p.selectedEffort ? { reasoningEffort: p.selectedEffort } : {}) }) } catch {}
          this._commit(sid)
        }
        this._notify('presets', this.listPresets())
      } catch {} finally { this._warming.delete(preset.id) }
    })()
  }

  async setModel(sessionId, modelId, reasoningEffort = undefined) {
    const b = this.bindings.get(sessionId)
    if (!b || b.activeEngine === 'dsh-native') throw httpErr(`No active ACP engine on session ${sessionId}`, 404)
    if (this.hostServices.agents?.get?.(sessionId)) return this.switchEngine(sessionId, { targetEngine: b.activeEngine, modelId, reasoningEffort })
    const { selectedModel, baseEntry, selectedEffort } = pickModelAndEffort(this._bestCatalog(b, b.activeEngine), b.activeEngine, modelId, reasoningEffort)
    Object.assign(b, { currentModelId: selectedModel, currentBaseModel: baseEntry?.id || selectedModel, ...(selectedEffort ? { currentThoughtLevel: selectedEffort } : {}), updatedAt: Date.now() })
    return this._commit(sessionId)
  }

  async setMode(sessionId, modeId) {
    const b = this.bindings.get(sessionId)
    if (!b || b.activeEngine === 'dsh-native') throw httpErr(`No active ACP engine on session ${sessionId}`, 404)
    const pid = b.activeEngine, client = this.pool.getAliveClient(pid, b.cwd), acpSessionId = b.engineThreads?.[pid]?.acpSessionId || b.acpSessionId
    if (client && acpSessionId) {
      try { await client.sessionSetMode({ sessionId: acpSessionId, modeId }) }
      catch { await client.sessionSetConfigOption({ sessionId: acpSessionId, configId: 'mode', value: modeId }) }
    }
    b.currentModeId = modeId; b.updatedAt = Date.now()
    if (b.catalogByEngine?.[pid]) b.catalogByEngine[pid].currentModeId = modeId
    return this._commit(sessionId)
  }

  reconcileHandoff(sessionId, action = 'confirm') {
    const b = this.bindings.get(sessionId)
    if (!b) throw httpErr(`Unknown ACP session: ${sessionId}`, 404)
    const tm = b.activeEngine && b.engineThreads?.[b.activeEngine]
    if ((action === 'resend' || action === 'retry') && b.pendingContext) {
      b.handoff = { ...(b.handoff || {}), state: 'pending', updatedAt: Date.now() }
      if (tm) tm.state = 'pending'
    } else {
      b.pendingContext = null
      b.handoff = { ...(b.handoff || {}), state: 'confirmed', updatedAt: Date.now() }
      if (tm) {
        if (tm.pendingSyncedCount > (tm.lastSyncedCount || 0)) tm.lastSyncedCount = tm.pendingSyncedCount
        Object.assign(tm, { state: 'confirmed', pendingRequestId: null, pendingSyncedCount: null })
      }
    }
    b.updatedAt = Date.now()
    return this._commit(sessionId)
  }

  resetThread(sessionId) {
    const b = this.bindings.get(sessionId)
    if (!b) throw httpErr(`Unknown ACP session: ${sessionId}`, 404)
    if (b.legacy || b.readonly) throw httpErr('只读会话不支持重置外部线程', 400, 'readonly_session')
    const live = this.hostServices.agents?.get?.(sessionId)
    if (live && live.status !== 'idle') throw httpErr('当前轮次仍在运行，请等待空闲后再重置外部线程', 409, 'agent_busy')
    b.engineThreads = {}
    b.acpSessionId = null
    b.pendingContext = null
    b.handoff = { state: 'idle', requestId: null, updatedAt: Date.now() }
    b.resumedVia = 'new'
    b.status = 'ready'
    b.error = null
    b.updatedAt = Date.now()
    return this._commit(sessionId)
  }

  async _resolveWorkspaceAndCwd({ workspaceId, cwd }) {
    const reg = this.hostServices.workspaceRegistry
    let resolved = cwd ? path.resolve(cwd) : '', ws = workspaceId && reg ? (reg.get(workspaceId) || null) : null
    if (ws && !resolved) resolved = ws.path
    if (!resolved && reg) { const first = reg.list?.()?.[0]; if (first) { ws = first; resolved = first.path } }
    resolved = canonicalizeCwd(resolved || process.cwd())
    if (!ws && reg) { try { ws = (await reg.resolveByPath(resolved)) || (await reg.create(resolved)) } catch {} }
    return { ws, cwd: resolved }
  }

  async _createNativeSession({ cwd, ws, title, parentSession = null, seedTurns = [], provider = 'acp', model = 'acp', selection = null }) {
    const sessionId = `session-${randomUUID()}`, seed = buildSeedEvents({ title, turns: seedTurns, provider, model, selection })
    const meta = { cwd, ...(parentSession ? { parentSession } : {}) }
    const nativeDefault = this.hostServices.agentDefaultModel?.currentSelection?.() || null

    if (typeof this.hostServices.agents?.create === 'function') {
      const agentOptions = nativeDefault?.provider && nativeDefault?.model
        ? { provider: nativeDefault.provider, model: nativeDefault.model, ...(nativeDefault.reasoningEffort ? { reasoningEffort: nativeDefault.reasoningEffort } : {}) }
        : (selection ? { ...selection } : {})
      let setup
      if (this.hostServices.agentPresets) {
        try { const rp = await this.hostServices.agentPresets.resolve(); if (rp?.id) setup = async (ac) => { try { await this.hostServices.agentPresets.mount(ac, rp.id) } catch {} } } catch {}
      }
      const handle = await this.hostServices.agents.create({ sessionId, seed, meta, agentOptions, ...(setup ? { setup } : {}) })
      const agent = handle?.agent || this.hostServices.agents.get?.(sessionId) || null
      if (selection && agent?.model?.select) { try { agent.model.select(selection) } catch {} }
      if (ws?.attachSession) { try { await ws.attachSession(sessionId) } catch {} }
      return { sessionId, agent, savedNativeModel: nativeDefault }
    }

    const { sessions, sessionPersistence } = this.hostServices
    if (!sessions) throw new Error('DSH session store not ready')
    const session = sessions.prepare(sessionId, { seed, meta })
    if (sessionPersistence?.create) {
      const h = await sessionPersistence.create(session.header)
      try { await h.append?.(session.snapshotEvents()); await h.flush?.() } finally { await h.close?.().catch(() => {}) }
    }
    sessions.enter(session); sessions.announce(session); await sessions.flush?.(session).catch(() => {})
    if (ws?.attachSession) { try { await ws.attachSession(sessionId) } catch {} }
    return { sessionId, agent: null, savedNativeModel: nativeDefault }
  }

  _buildNewBinding({ sessionId, origin, preset, cwd, ws, title, savedNativeModel, cat = {}, extra = {} }) {
    const picked = preset ? pickModelAndEffort(cat, preset.id) : null
    return {
      sessionId, shared: true, origin, title: title || preset?.label || 'DSH 原生',
      activeEngine: preset ? preset.id : 'dsh-native', presetId: preset ? preset.id : 'dsh-native',
      family: preset ? preset.family : 'dsh', engineLabel: preset ? preset.label : 'DSH 原生',
      cwd, workspaceId: ws?.id || null, acpSessionId: null,
      savedNativeModel: savedNativeModel && !String(savedNativeModel.provider || '').startsWith(ACP_PROVIDER_PREFIX) ? { ...savedNativeModel } : null,
      engineThreads: {}, catalogByEngine: preset ? { [preset.id]: cat } : {}, ...cat,
      ...(picked ? { currentModelId: picked.selectedModel, currentBaseModel: picked.baseEntry?.id || picked.selectedModel, ...(picked.selectedEffort ? { currentThoughtLevel: picked.selectedEffort } : {}) } : {}),
      readonly: false, status: 'ready', error: null, pendingContext: null,
      handoff: { state: 'idle', requestId: null, updatedAt: Date.now() }, createdAt: Date.now(), updatedAt: Date.now(), ...extra,
    }
  }

  _pickPreset(presetId, family) {
    const list = this.listPresets()
    return list.find((p) => p.id === presetId && p.installed) || list.find((p) => p.family === family && p.installed) || list.find((p) => p.installed) || null
  }

  async _createBoundSession({ origin, preset, workspaceId, cwd, title, parentSession = null, seedTurns = [], fallbackModel = 'archive', catOverride = null, extra = {} }) {
    if (preset) this.refreshAdapterRoutes()
    const { ws, cwd: canonicalCwd } = await this._resolveWorkspaceAndCwd({ workspaceId, cwd })
    const cat = catOverride || (preset ? (this.pool.getCachedCatalog(preset.id) || {}) : {})
    const picked = preset ? pickModelAndEffort(cat, preset.id) : null
    const selection = picked ? { provider: providerForPreset(preset.id), model: picked.selectedModel, ...(picked.selectedEffort ? { reasoningEffort: picked.selectedEffort } : {}) } : null
    const { sessionId, agent, savedNativeModel } = await this._createNativeSession({ cwd: canonicalCwd, ws, title: title || preset?.label || 'DSH 原生', parentSession, seedTurns, provider: selection?.provider || 'acp', model: selection?.model || fallbackModel, selection })
    this.bindings.set(sessionId, this._buildNewBinding({ sessionId, origin, preset, cwd: canonicalCwd, ws, title, savedNativeModel, cat, extra }))
    return { snap: this._commit(sessionId), agent, sessionId }
  }

  async spawnSession({ presetId, workspaceId, cwd, title, initialPrompt } = {}) {
    const preset = this.listPresets().find((p) => p.id === presetId)
    if (!preset) throw httpErr(`Unknown ACP preset: ${presetId}`, 400)
    if (!preset.installed) throw httpErr(`ACP engine "${preset.label}" is not installed`, 400)
    const { snap, agent } = await this._createBoundSession({ origin: 'user', preset, workspaceId, cwd, title: title || preset.label, extra: { resumedVia: 'new' } })
    if (!snap.baseModels?.length && !snap.models?.length) this._warmPresetCatalog(preset, snap.cwd, snap.sessionId)
    if (initialPrompt && agent?.followup) agent.followup({ id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: String(initialPrompt) }] })
    return snap
  }

  async forkSessionToEngine({ sourceSessionId, targetPresetId, workspaceId, cwd, title } = {}) {
    const exportData = await readSessionExportData({ hostServices: this.hostServices, acpRuntime: this, sessionId: sourceSessionId })
    const toNative = !targetPresetId || targetPresetId === 'dsh-native' || targetPresetId === 'dsh'
    const preset = toNative ? null : this.listPresets().find((p) => p.id === targetPresetId && p.installed)
    if (!toNative && !preset) throw httpErr(`Target ACP engine is not installed: ${targetPresetId}`, 400)
    const handoffPayload = buildHandoffPayload(exportData), pendingText = !toNative && handoffPayload.text ? handoffPayload.text : null
    const { snap } = await this._createBoundSession({
      origin: 'fork', preset, workspaceId: workspaceId || exportData.binding?.workspaceId, cwd: cwd || exportData.cwd || process.cwd(),
      title: title || `${exportData.title} · ${preset ? preset.label : 'DSH 原生'}`, parentSession: sourceSessionId, seedTurns: exportData.turns, fallbackModel: 'dsh',
      extra: {
        parentSessionId: sourceSessionId, forkedFromEngine: exportData.engineLabel, resumedVia: pendingText ? 'summary' : 'new', pendingContext: pendingText,
        handoff: { state: pendingText ? 'pending' : 'idle', requestId: null, sourceSessionId, syncedSeq: exportData.lastSeq, digestHash: handoffPayload.digestHash, omittedTurns: handoffPayload.omittedTurns, missingAttachments: handoffPayload.missingAttachments, updatedAt: Date.now() },
      },
    })
    return { binding: snap, receipt: recordOperationReceipt({ kind: 'fork', sourceSessionId, targetSessionId: snap.sessionId, targetPresetId: preset?.id || 'dsh-native', state: 'ready', digestHash: handoffPayload.digestHash, omittedTurns: handoffPayload.omittedTurns }) }
  }

  async importHistory({ key, mode = 'continue', workspaceId, cwd, homeDir } = {}) {
    const presets = this.listPresets(), item = await resolveHistoryItem({ key, presets, pool: this.pool, ...(homeDir ? { homeDir } : {}) })
    if (!item) throw httpErr(`History item not found: ${key}`, 404)
    const parsed = parseTranscriptTurnsFull(item)
    let turns = parsed.turns, catOverride = null, preResumed = null
    const preset = presets.find((p) => p.id === item.engineId || p.family === item.family) || null
    const wantReadonly = mode === 'readonly' || !item.resumable || !preset?.installed
    if (!wantReadonly && preset && !turns.length && item.nativeSessionId) {
      try {
        preResumed = await this.pool.ensureThread({ preset, cwd: cwd || item.cwd || process.cwd(), acpSessionId: item.nativeSessionId, needDisplayHistory: true })
        catOverride = preResumed.catalog
        if (preResumed.replayedUpdates?.length) turns = turnsFromReplayedUpdates(preResumed.replayedUpdates)
      } catch {}
    }
    return (await this._createBoundSession({
      origin: 'import', preset: wantReadonly ? null : preset, workspaceId, cwd: cwd || item.cwd || process.cwd(),
      title: item.title, seedTurns: turns, fallbackModel: item.engineId, catOverride,
      extra: {
        acpSessionId: preResumed?.acpSessionId || item.nativeSessionId,
        engineThreads: (!wantReadonly && preset && item.nativeSessionId) ? { [preset.id]: { acpSessionId: preResumed?.acpSessionId || item.nativeSessionId, lastSyncedCount: turns.length, generation: 1, state: 'idle', updatedAt: Date.now() } } : {},
        importedFrom: { key: item.key, nativeSessionId: item.nativeSessionId, filePath: item.filePath, source: item.source, truncated: parsed.truncated, totalTurns: parsed.totalTurns },
        resumedVia: wantReadonly ? 'readonly' : (preResumed?.resumedVia || 'pending'), readonly: wantReadonly, status: wantReadonly ? 'readonly' : 'ready',
      },
    })).snap
  }

  _handoffExtra(summary, wantReadonly, importedFrom, extra = {}) {
    return {
      importedFrom, readonly: wantReadonly, status: wantReadonly ? 'readonly' : 'ready',
      resumedVia: wantReadonly ? 'readonly' : (summary ? 'summary' : 'new'),
      pendingContext: summary || null,
      handoff: { state: summary ? 'pending' : 'idle', requestId: null, digestHash: summary ? hashHandoffDigest(summary) : null, updatedAt: Date.now(), ...extra },
    }
  }

  async importFromUpload({ filename, content, mode = 'continue', presetId, workspaceId, cwd } = {}) {
    const parsed = parseImportedUpload({ filename, content }), preset = this._pickPreset(presetId, parsed.family)
    const wantReadonly = mode === 'readonly' || !preset
    const summary = !wantReadonly && parsed.turns.length ? buildSummaryContext(parsed.turns, { engineLabel: parsed.family, family: parsed.family, title: parsed.title, missingAttachments: parsed.coverage.missingAttachments }) : null
    const { snap } = await this._createBoundSession({
      origin: 'upload', preset: wantReadonly ? null : preset, workspaceId, cwd, title: parsed.title, seedTurns: parsed.turns,
      extra: this._handoffExtra(summary, wantReadonly, { filename: String(filename || 'upload'), cwdHint: parsed.cwdHint, coverage: parsed.coverage }, { missingAttachments: parsed.coverage.missingAttachments }),
    })
    return { binding: snap, coverage: parsed.coverage }
  }

  async importFromHerdr({ agent, turns = [], screenText = '', presetId, workspaceId, cwd } = {}) {
    if (!agent?.uid) throw httpErr('Missing Herdr agent metadata', 400)
    const preset = this._pickPreset(presetId, agent.family), wantReadonly = !preset
    const effectiveTurns = turns?.length ? turns : (screenText ? [{ role: 'assistant', text: String(screenText).slice(-4000) }] : [])
    const title = `${agent.title || agent.paneId} · Herdr 导入`
    const summary = !wantReadonly && effectiveTurns.length ? buildSummaryContext(effectiveTurns, { engineLabel: `${agent.title || agent.family} (${agent.machineLabel || 'Herdr'})`, family: agent.family, title }) : null
    return (await this._createBoundSession({
      origin: 'herdr-import', preset: wantReadonly ? null : preset, workspaceId, cwd: cwd || (!agent.remote ? agent.cwd : '') || process.cwd(),
      title, seedTurns: effectiveTurns, fallbackModel: agent.family || 'herdr',
      extra: this._handoffExtra(summary, wantReadonly, { herdrUid: agent.uid, machineLabel: agent.machineLabel, paneId: agent.paneId }),
    })).snap
  }

  async disposeAll() {
    this._disposed = true
    if (this._persistTimer) this._persist()
    for (const fn of this.legacyCleanups.splice(0)) { try { fn() } catch {} }
    await this.pool.disposeAll()
  }
}
