/**
 * Native DSH Session <-> ACP Agent bridge (`fleet-acp-*` sessions + M6 shared adapters).
 *
 * v0.3.1 M4 guarantees:
 * - Strict V4 multi-step tool pairing: `assistant(tool-call)` -> `tool/call` -> `tool/result(toolCallId)` -> next step.
 *   Passes real `@deepseek-ai/dsh-llm-deepseek` serializer with zero orphan or unresolved tool calls.
 * - Single ordered block accumulator + strictly monotonic stream revisions + complete `block-end` payloads.
 *   Passes real `SessionAssistantStreamAccumulator` with zero dropped attempts.
 * - Real FIFO single-turn queue, `source.rpcId` idempotency, proper `cancel({ keepInbox })`, and image blocks.
 * - Dual-layer AGY model catalog (`baseModels` + per-model `thought_level` efforts + `modes`).
 * - Honest L1 (`session/resume`) -> L2 (`session/load`) -> L3 (`pending` -> `unknown` -> `confirmed` handoff).
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createBindingStore, fleetDataDir } from '../config.js'
import { AcpClient } from './client.js'
import { discoverPresets, probePreset } from './discovery.js'
import {
  buildSummaryContext,
  parseTranscriptTurnsFull,
  resolveHistoryItem,
} from './history.js'
import {
  buildHandoffPayload,
  hashHandoffDigest,
  parseImportedUpload,
  readSessionExportData,
  recordOperationReceipt,
} from './handoff.js'

const MAX_SEEN_RPC_IDS = 200

function isAuthError(err) {
  const code = err?.code
  const msg = String(err?.message ?? err ?? '').toLowerCase()
  return code === -32000 || msg.includes('auth') || msg.includes('login') || msg.includes('api key') || msg.includes('unauthorized')
}

function isSessionNotFoundOrUnsupported(err) {
  const code = err?.code
  const msg = String(err?.message ?? err ?? '').toLowerCase()
  return (
    code === -32601
    || code === -32602
    || msg.includes('not found')
    || msg.includes('unknown session')
    || msg.includes('does not exist')
    || msg.includes('not supported')
    || msg.includes('unimplemented')
  )
}

function normalizeConfigOptions(res) {
  const raw = Array.isArray(res?.configOptions) ? res.configOptions : []
  const byCategory = {}
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue
    const key = String(c.category || c.id || '').toLowerCase()
    if (!key) continue
    byCategory[key] = {
      id: String(c.id || key),
      name: String(c.name || key),
      category: key,
      currentValue: c.currentValue ? String(c.currentValue) : null,
      options: (Array.isArray(c.options) ? c.options : [])
        .map((o) => {
          const val = o?.value ?? o?.id
          if (!val) return null
          return {
            id: String(val),
            name: String(o.name || o.label || val),
            ...(o.description ? { description: String(o.description) } : {}),
          }
        })
        .filter(Boolean),
    }
  }
  return byCategory
}

export function normalizeSessionCatalog(res, prev = {}) {
  const flatModels = []
  let currentModelId = prev.currentModelId || null

  if (res?.models?.availableModels && Array.isArray(res.models.availableModels)) {
    currentModelId = res.models.currentModelId ? String(res.models.currentModelId) : currentModelId
    for (const m of res.models.availableModels) {
      if (!m?.modelId) continue
      flatModels.push({
        id: String(m.modelId),
        name: String(m.name || m.modelId),
        ...(m.description ? { description: String(m.description) } : {}),
      })
    }
  }

  const cfg = normalizeConfigOptions(res)
  const modelOpt = cfg.model || null
  const effortOpt = cfg.thought_level || cfg.reasoning_effort || null
  const modeOpt = cfg.mode || null

  const effectiveFlat = flatModels.length > 0
    ? flatModels
    : (modelOpt?.options?.length ? modelOpt.options : (prev.models || []))

  const allEfforts = effortOpt?.options || prev.thoughtLevels || []
  const currentThoughtLevel = effortOpt?.currentValue || prev.currentThoughtLevel || null
  const currentBaseModel = modelOpt?.currentValue || prev.currentBaseModel || null

  let baseModels = []
  if (modelOpt?.options?.length) {
    const flatIds = new Set(effectiveFlat.map((m) => m.id))
    baseModels = modelOpt.options.map((bm) => {
      let allowedEfforts = []
      if (allEfforts.length > 0) {
        if (flatIds.size > 0) {
          // Cross-reference composite modelIds (e.g. `gemini-4-neon-xhigh`) so Carbon/Claude never advertise unsupported `xhigh`
          allowedEfforts = allEfforts.filter((ef) => flatIds.has(`${bm.id}-${ef.id}`))
          if (allowedEfforts.length === 0 && !flatIds.has(bm.id)) {
            allowedEfforts = allEfforts
          }
        } else {
          allowedEfforts = allEfforts
        }
      }
      const defaultEffort = allowedEfforts.some((e) => e.id === currentThoughtLevel)
        ? currentThoughtLevel
        : (allowedEfforts.find((e) => e.id === 'high')?.id || allowedEfforts[0]?.id || undefined)
      return {
        id: bm.id,
        name: bm.name,
        ...(bm.description ? { description: bm.description } : {}),
        efforts: allowedEfforts,
        ...(defaultEffort ? { defaultEffort } : {}),
      }
    })
  } else if (effectiveFlat.length > 0) {
    baseModels = effectiveFlat.map((m) => ({ ...m, efforts: [] }))
  } else {
    baseModels = prev.baseModels || []
  }

  // Reconcile currentModelId / currentBaseModel / currentThoughtLevel
  let resolvedBase = currentBaseModel
  let resolvedEffort = currentThoughtLevel
  if (!resolvedBase && currentModelId && baseModels.length > 0) {
    const exact = baseModels.find((b) => b.id === currentModelId)
    if (exact) {
      resolvedBase = exact.id
    } else {
      for (const b of baseModels) {
        if (currentModelId.startsWith(`${b.id}-`)) {
          resolvedBase = b.id
          resolvedEffort = currentModelId.slice(b.id.length + 1)
          break
        }
      }
    }
  }
  if (!currentModelId && resolvedBase) {
    currentModelId = resolvedEffort && effectiveFlat.some((m) => m.id === `${resolvedBase}-${resolvedEffort}`)
      ? `${resolvedBase}-${resolvedEffort}`
      : resolvedBase
  }

  // Modes
  let modes = prev.modes || []
  let currentModeId = prev.currentModeId || null
  if (res?.modes?.availableModes && Array.isArray(res.modes.availableModes)) {
    currentModeId = res.modes.currentModeId ? String(res.modes.currentModeId) : currentModeId
    modes = res.modes.availableModes
      .filter((m) => m?.id)
      .map((m) => ({
        id: String(m.id),
        name: String(m.name || m.id),
        ...(m.description ? { description: String(m.description) } : {}),
      }))
  } else if (modeOpt?.options?.length) {
    modes = modeOpt.options
    currentModeId = modeOpt.currentValue || currentModeId
  }

  return {
    models: effectiveFlat,
    baseModels,
    thoughtLevels: allEfforts,
    hasConfigModel: Boolean(modelOpt) || Boolean(prev.hasConfigModel),
    hasConfigEffort: Boolean(effortOpt) || Boolean(prev.hasConfigEffort),
    effortConfigId: effortOpt?.id || prev.effortConfigId || 'thought_level',
    currentModelId,
    currentBaseModel: resolvedBase,
    currentThoughtLevel: resolvedEffort,
    modes,
    currentModeId,
  }
}

function extractUserContent(message) {
  if (!message) return { text: '', blocks: [], hasContent: false }
  if (typeof message === 'string') {
    const t = message.trim()
    return { text: t, blocks: t ? [{ type: 'text', text: t }] : [], hasContent: Boolean(t) }
  }
  const content = Array.isArray(message.content) ? message.content : []
  const texts = []
  const blocks = []
  for (const b of content) {
    if (!b) continue
    if (b.type === 'text' && typeof b.text === 'string') {
      texts.push(b.text)
      blocks.push({ type: 'text', text: b.text })
    } else if (b.type === 'image') {
      blocks.push(b)
    } else if (b.type === 'file') {
      blocks.push(b)
    }
  }
  const text = texts.join('\n').trim()
  return { text, blocks, hasContent: blocks.length > 0 }
}

function createQueueInbox(rt) {
  return {
    get nextTurn() { return rt.queue },
    nextStep: [],
    clear() { rt.queue.length = 0 },
    append(msg) { rt.queue.push(msg) },
    prepend(msg) { rt.queue.unshift(msg) },
    replace(idx, msg) {
      if (idx < 0 || idx >= rt.queue.length) return false
      rt.queue[idx] = msg
      return true
    },
    remove(idx) {
      if (idx < 0 || idx >= rt.queue.length) return false
      rt.queue.splice(idx, 1)
      return true
    },
    splice(_target, start, deleteCount, items = []) {
      const idx = start === Infinity ? rt.queue.length : Math.max(0, start)
      return rt.queue.splice(idx, deleteCount || 0, ...(Array.isArray(items) ? items : []))
    },
  }
}

function extractToolText(content) {
  if (!content) return { text: '', diffs: [] }
  if (typeof content === 'string') return { text: content, diffs: [] }
  const parts = []
  const diffs = []
  const list = Array.isArray(content) ? content : [content]
  for (const item of list) {
    if (!item) continue
    if (item.type === 'diff' && item.path) {
      diffs.push({
        path: String(item.path),
        oldText: typeof item.oldText === 'string' ? item.oldText : '',
        newText: typeof item.newText === 'string' ? item.newText : '',
      })
      parts.push(`Edited ${item.path}`)
    } else if (item.type === 'content' && item.content?.type === 'text') {
      parts.push(String(item.content.text || ''))
    } else if (item.type === 'text') {
      parts.push(String(item.text || ''))
    }
  }
  return { text: parts.join('\n').trim(), diffs }
}

function normalizeJsonArgs(rawInput) {
  if (typeof rawInput === 'string') {
    try {
      const parsed = JSON.parse(rawInput)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return JSON.stringify(parsed)
      return JSON.stringify({ value: parsed })
    } catch {
      return JSON.stringify({ raw: rawInput })
    }
  }
  if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    try { return JSON.stringify(rawInput) } catch { return '{}' }
  }
  return '{}'
}

function turnsFromReplayedUpdates(updates) {
  const turns = []
  for (const params of updates || []) {
    const upd = params?.update || params
    if (!upd || typeof upd !== 'object') continue
    const kind = upd.sessionUpdate
    if (kind === 'user_message_chunk') {
      const txt = upd.content?.text || ''
      if (!txt) continue
      const prev = turns[turns.length - 1]
      if (prev && prev.role === 'user') prev.text += txt
      else turns.push({ role: 'user', text: txt })
    } else if (kind === 'agent_message_chunk') {
      const txt = upd.content?.text || ''
      if (!txt) continue
      const prev = turns[turns.length - 1]
      if (prev && prev.role === 'assistant') prev.text += txt
      else turns.push({ role: 'assistant', text: txt })
    } else if (kind === 'agent_thought_chunk') {
      const txt = upd.content?.text || ''
      if (!txt) continue
      const prev = turns[turns.length - 1]
      if (prev && prev.role === 'assistant') prev.reasoning = (prev.reasoning || '') + txt
      else turns.push({ role: 'assistant', text: '', reasoning: txt })
    }
  }
  return turns
}

function appendTurnsToSession(session, turns, { provider = 'acp', model = 'acp' } = {}) {
  let turnNum = 0
  for (const t of turns || []) {
    if (t.role === 'user' && t.text) {
      turnNum += 1
      session.append('turn/start', { turn: turnNum })
      session.append('step/start', { turn: turnNum, step: 1 })
      session.append('user/message', {
        id: randomUUID(),
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: t.text }],
      }, { surfaceOp: 'append' })
    } else if (t.role === 'assistant' && (t.text || t.reasoning)) {
      if (turnNum === 0) {
        turnNum = 1
        session.append('turn/start', { turn: turnNum })
        session.append('step/start', { turn: turnNum, step: 1 })
      }
      const content = []
      if (t.reasoning) content.push({ type: 'reasoning', text: t.reasoning })
      if (t.text) content.push({ type: 'text', text: t.text })
      session.append('assistant/message', {
        turn: turnNum,
        step: 1,
        message: {
          id: randomUUID(),
          role: 'assistant',
          source: { kind: 'model', provider, model },
          content,
        },
        stream: [],
      }, { surfaceOp: 'append' })
      session.append('step/end', { turn: turnNum, step: 1 })
      session.append('turn/end', { turn: turnNum, reason: { kind: 'completed' } })
    }
  }
  const events = session.snapshotEvents()
  let openTurn = null
  for (const ev of events) {
    if (ev.type === 'turn/start') openTurn = ev.data.turn
    else if (ev.type === 'turn/end') openTurn = null
  }
  if (openTurn !== null) {
    session.append('step/end', { turn: openTurn, step: 1 })
    session.append('turn/end', { turn: openTurn, reason: { kind: 'completed' } })
  }
}

export function selectPermissionOptions(options = []) {
  const list = Array.isArray(options) ? options : []
  const allowOpt = list.find((o) => o?.kind === 'allow_once')
    || list.find((o) => o?.kind === 'allow_always')
    || null
  const rejectOpt = list.find((o) => o?.kind === 'reject_once')
    || list.find((o) => o?.kind === 'reject_always')
    || null
  return { allowOpt, rejectOpt }
}

export class AcpBridge {
  constructor({ ctx, configStore, dataDir = fleetDataDir(), logger = null } = {}) {
    this.ctx = ctx
    this.configStore = configStore
    this.dataDir = dataDir
    this.logger = logger || ctx?.logger || null
    this.bindingStore = createBindingStore(dataDir)

    this.hostServices = {
      sessions: null,
      agents: null,
      workspaceRegistry: null,
      sessionPersistence: null,
      approval: null,
      userQuestions: null,
    }

    this.bindings = new Map()
    this.runtimes = new Map()
    this.listeners = new Set()
    this.reconciled = false
  }

  attachHostServices() {
    if (!this.ctx?.inject) return
    this.ctx.inject(['sessions', 'agents', 'workspaceRegistry', 'sessionPersistence'], (scope) => {
      this.hostServices.sessions = scope.sessions
      this.hostServices.agents = scope.agents
      this.hostServices.workspaceRegistry = scope.workspaceRegistry
      this.hostServices.sessionPersistence = scope.sessionPersistence
      void this.reconcile().catch((err) => {
        this.logger?.warn?.('[dsh-fleet:acp] reconcile failed: %s', String(err?.message ?? err))
      })
      scope.effect?.(() => () => {
        void this.disposeAll()
      }, 'dsh-fleet: acp bridge')
    })

    try {
      this.ctx.inject(['approval'], (scope) => {
        this.hostServices.approval = scope.approval
        scope.effect?.(() => () => { this.hostServices.approval = null }, 'dsh-fleet: acp approval')
      })
    } catch {}

    try {
      this.ctx.inject(['userQuestions'], (scope) => {
        this.hostServices.userQuestions = scope.userQuestions
        scope.effect?.(() => () => { this.hostServices.userQuestions = null }, 'dsh-fleet: acp questions')
      })
    } catch {}
  }

  subscribe(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  _notify(type, payload) {
    for (const fn of this.listeners) {
      try { fn({ type, payload, ts: Date.now() }) } catch {}
    }
  }

  _persistBindings() {
    try {
      this.bindingStore.saveAll(this.bindings)
    } catch (err) {
      this.logger?.warn?.('[dsh-fleet:acp] failed saving bindings: %s', String(err?.message ?? err))
    }
  }

  listPresets() {
    const cfg = this.configStore.load()
    return discoverPresets({ customAcp: cfg.customAcp, dataDir: this.dataDir })
  }

  async probePresetById(id) {
    const preset = this.listPresets().find((p) => p.id === id)
    if (!preset) throw new Error(`Unknown ACP preset: ${id}`)
    const res = await probePreset(preset, { dataDir: this.dataDir })
    this._notify('presets', this.listPresets())
    return res
  }

  listBindings() {
    const out = []
    for (const b of this.bindings.values()) {
      const rt = this.runtimes.get(b.sessionId)
      out.push({
        ...b,
        liveConnected: Boolean(rt?.client?.alive),
        running: rt?.status === 'running',
      })
    }
    return out
  }

  getBinding(sessionId) {
    const b = this.bindings.get(sessionId)
    if (!b) return null
    const rt = this.runtimes.get(sessionId)
    return {
      ...b,
      liveConnected: Boolean(rt?.client?.alive),
      running: rt?.status === 'running',
    }
  }

  async reconcile() {
    if (this.reconciled) return
    this.reconciled = true
    const loaded = this.bindingStore.loadAll()
    for (const [id, binding] of loaded.entries()) {
      this.bindings.set(id, {
        ...binding,
        status: binding.readonly ? 'readonly' : 'idle',
      })
    }

    const { sessions, agents, sessionPersistence } = this.hostServices
    if (!sessions || !agents || !sessionPersistence) return

    for (const binding of this.bindings.values()) {
      if (this.runtimes.has(binding.sessionId) || agents.get(binding.sessionId)) continue
      try {
        const stat = await sessionPersistence.stat(binding.sessionId)
        if (!stat) continue
        const handle = await sessionPersistence.open(binding.sessionId, 'write')
        const cold = await handle.read(0)
        const session = sessions.prepare(binding.sessionId, {
          seed: cold.events,
          meta: structuredClone(handle.header),
          inheritedEventCount: handle.inheritedEventCount,
          eventState: cold.eventState,
        })
        const detachSession = sessions.enter(session)
        sessions.announce(session)
        const rt = this._createRuntime({ binding, session, writeHandle: handle, detachSession })
        rt.detachAgent = agents.register(rt.agent)
        this.runtimes.set(binding.sessionId, rt)
      } catch (err) {
        this.logger?.warn?.('[dsh-fleet:acp] lazy restore skipped for %s: %s', binding.sessionId, String(err?.message ?? err))
      }
    }
    this._notify('bindings', this.listBindings())
  }

  async _resolveWorkspaceAndCwd({ workspaceId, cwd }) {
    const reg = this.hostServices.workspaceRegistry
    let resolvedCwd = cwd ? path.resolve(cwd) : ''
    let ws = null
    if (workspaceId && reg) {
      ws = reg.get(workspaceId) || null
      if (ws && !resolvedCwd) resolvedCwd = ws.path
    }
    if (!resolvedCwd && reg) {
      const all = reg.list()
      if (all[0]) {
        ws = all[0]
        resolvedCwd = all[0].path
      }
    }
    if (!resolvedCwd) resolvedCwd = process.cwd()
    try {
      resolvedCwd = fs.realpathSync(resolvedCwd)
    } catch {}
    if (!ws && reg) {
      try {
        ws = (await reg.resolveByPath(resolvedCwd)) || (await reg.create(resolvedCwd))
      } catch {}
    }
    return { ws, cwd: resolvedCwd }
  }

  async _createNativeSession({ sessionId, cwd, ws, title, seedTurns = [], modelName = 'acp' }) {
    const { sessions, sessionPersistence } = this.hostServices
    if (!sessions) throw new Error('DSH session store not ready')

    const session = sessions.prepare(sessionId, {
      meta: { cwd, agentPreset: `acp:${modelName}` },
    })
    const writeHandle = sessionPersistence ? await sessionPersistence.create(session.header) : null
    const detachSession = sessions.enter(session)
    sessions.announce(session)

    if (title) {
      session.append('session/title', {
        title: String(title).slice(0, 120),
        messageSeqs: [],
        source: { kind: 'user' },
      })
    }
    if (seedTurns.length > 0) {
      appendTurnsToSession(session, seedTurns, { provider: 'acp', model: modelName })
    }
    await sessions.flush(session).catch(() => {})

    if (ws) {
      try { await ws.attachSession(sessionId) } catch {}
    }
    return { session, writeHandle, detachSession }
  }

  async spawnSession({ presetId, workspaceId, cwd, title, initialPrompt } = {}) {
    const preset = this.listPresets().find((p) => p.id === presetId)
    if (!preset) throw new Error(`Unknown ACP preset: ${presetId}`)
    if (!preset.installed) throw new Error(`ACP engine "${preset.label}" is not installed`)

    const { ws, cwd: canonicalCwd } = await this._resolveWorkspaceAndCwd({ workspaceId, cwd })
    const sessionId = `fleet-acp-${randomUUID().slice(0, 12)}`
    const displayTitle = title || preset.label

    const { session, writeHandle, detachSession } = await this._createNativeSession({
      sessionId,
      cwd: canonicalCwd,
      ws,
      title: displayTitle,
      modelName: preset.id,
    })

    const binding = {
      sessionId,
      origin: 'user',
      presetId: preset.id,
      family: preset.family,
      engineLabel: preset.label,
      cwd: canonicalCwd,
      workspaceId: ws?.id || null,
      acpSessionId: null,
      resumedVia: 'new',
      readonly: false,
      status: 'connecting',
      error: null,
      models: [],
      baseModels: [],
      thoughtLevels: [],
      hasConfigModel: false,
      hasConfigEffort: false,
      effortConfigId: 'thought_level',
      currentModelId: null,
      currentBaseModel: null,
      currentThoughtLevel: null,
      modes: [],
      currentModeId: null,
      availableCommands: [],
      pendingContext: null,
      handoff: { state: 'idle', requestId: null, updatedAt: Date.now() },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    this.bindings.set(sessionId, binding)

    const rt = this._createRuntime({ binding, session, writeHandle, detachSession })
    if (this.hostServices.agents) {
      rt.detachAgent = this.hostServices.agents.register(rt.agent)
    }
    this.runtimes.set(sessionId, rt)

    try {
      await this._connectRuntime(rt, { mode: 'new' })
    } catch (err) {
      binding.status = isAuthError(err) ? 'needs-auth' : 'error'
      binding.error = String(err?.message ?? err)
    }

    this._persistBindings()
    this._notify('binding', this.getBinding(sessionId))

    if (initialPrompt && !binding.readonly && binding.status === 'ready') {
      rt.agent.followup({
        id: randomUUID(),
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: String(initialPrompt) }],
      })
    }

    return this.getBinding(sessionId)
  }

  async importHistory({ key, mode = 'continue', workspaceId, cwd } = {}) {
    const presets = this.listPresets()
    const item = await resolveHistoryItem({ key, presets })
    if (!item) throw new Error(`History item not found: ${key}`)

    const targetCwd = cwd || item.cwd || process.cwd()
    const { ws, cwd: canonicalCwd } = await this._resolveWorkspaceAndCwd({ workspaceId, cwd: targetCwd })
    const parsed = parseTranscriptTurnsFull(item)
    const turns = parsed.turns

    const preset = presets.find((p) => p.id === item.engineId || p.family === item.family) || null
    const wantReadonly = mode === 'readonly' || !item.resumable || !preset?.installed
    const sessionId = `fleet-acp-${randomUUID().slice(0, 12)}`

    const { session, writeHandle, detachSession } = await this._createNativeSession({
      sessionId,
      cwd: canonicalCwd,
      ws,
      title: item.title,
      seedTurns: turns,
      modelName: preset?.id || item.engineId,
    })

    const binding = {
      sessionId,
      origin: 'import',
      presetId: preset?.id || item.engineId,
      family: item.family,
      engineLabel: preset?.label || item.engineLabel,
      cwd: canonicalCwd,
      workspaceId: ws?.id || null,
      acpSessionId: item.nativeSessionId,
      importedFrom: {
        key: item.key,
        nativeSessionId: item.nativeSessionId,
        filePath: item.filePath,
        source: item.source,
        truncated: parsed.truncated,
        totalTurns: parsed.totalTurns,
      },
      resumedVia: wantReadonly ? 'readonly' : 'pending',
      readonly: wantReadonly,
      status: wantReadonly ? 'readonly' : 'connecting',
      error: null,
      models: [],
      baseModels: [],
      thoughtLevels: [],
      hasConfigModel: false,
      hasConfigEffort: false,
      effortConfigId: 'thought_level',
      currentModelId: null,
      currentBaseModel: null,
      currentThoughtLevel: null,
      modes: [],
      currentModeId: null,
      availableCommands: [],
      pendingContext: null,
      handoff: { state: 'idle', requestId: null, updatedAt: Date.now() },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    this.bindings.set(sessionId, binding)

    const rt = this._createRuntime({ binding, session, writeHandle, detachSession })
    if (this.hostServices.agents) {
      rt.detachAgent = this.hostServices.agents.register(rt.agent)
    }
    this.runtimes.set(sessionId, rt)

    if (!wantReadonly) {
      await this._connectImportedRuntime(rt, { item, turns })
    }

    this._persistBindings()
    this._notify('binding', this.getBinding(sessionId))
    return this.getBinding(sessionId)
  }

  async upgradeReadonly(sessionId, { fork = false, presetId } = {}) {
    const binding = this.bindings.get(sessionId)
    if (!binding) throw new Error(`Unknown ACP session: ${sessionId}`)
    const presets = this.listPresets()
    const targetPreset = presets.find((p) => p.id === (presetId || binding.presetId) && p.installed)
      || presets.find((p) => p.installed)
    if (!targetPreset) throw new Error('No installed ACP engine available to continue this conversation')

    const rt = this.runtimes.get(sessionId)
    const turns = binding.importedFrom?.filePath
      ? parseTranscriptTurnsFull({ family: binding.family, filePath: binding.importedFrom.filePath }).turns
      : this._extractTurnsFromSession(rt?.session)

    if (fork) {
      const { ws, cwd } = await this._resolveWorkspaceAndCwd({ workspaceId: binding.workspaceId, cwd: binding.cwd })
      const childId = `fleet-acp-${randomUUID().slice(0, 12)}`
      const { session, writeHandle, detachSession } = await this._createNativeSession({
        sessionId: childId,
        cwd,
        ws,
        title: `${targetPreset.label} · Fork`,
        seedTurns: turns,
        modelName: targetPreset.id,
      })
      const summaryText = buildSummaryContext(turns, { engineLabel: binding.engineLabel, family: binding.family })
      const childBinding = {
        ...binding,
        sessionId: childId,
        parentSessionId: sessionId,
        presetId: targetPreset.id,
        family: targetPreset.family,
        engineLabel: targetPreset.label,
        acpSessionId: null,
        readonly: false,
        resumedVia: 'summary',
        status: 'connecting',
        error: null,
        pendingContext: summaryText || null,
        handoff: { state: summaryText ? 'pending' : 'idle', requestId: null, updatedAt: Date.now() },
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      this.bindings.set(childId, childBinding)
      const childRt = this._createRuntime({ binding: childBinding, session, writeHandle, detachSession })
      if (this.hostServices.agents) childRt.detachAgent = this.hostServices.agents.register(childRt.agent)
      this.runtimes.set(childId, childRt)
      try {
        await this._connectRuntime(childRt, { mode: 'new' })
        childBinding.resumedVia = 'summary'
      } catch (err) {
        childBinding.status = isAuthError(err) ? 'needs-auth' : 'error'
        childBinding.error = String(err?.message ?? err)
      }
      this._persistBindings()
      this._notify('binding', this.getBinding(childId))
      return this.getBinding(childId)
    }

    binding.readonly = false
    binding.presetId = targetPreset.id
    binding.family = targetPreset.family
    binding.engineLabel = targetPreset.label
    binding.status = 'connecting'
    binding.error = null
    if (rt) {
      await this._connectImportedRuntime(rt, {
        item: {
          nativeSessionId: binding.importedFrom?.nativeSessionId || binding.acpSessionId,
          family: binding.family,
          engineLabel: binding.engineLabel,
          title: binding.engineLabel,
        },
        turns,
      })
    }
    this._persistBindings()
    this._notify('binding', this.getBinding(sessionId))
    return this.getBinding(sessionId)
  }

  /**
   * M5 Explicit Fork-with-Context from ANY DSH session (native `session-*` OR `fleet-acp-*`)
   * into any target ACP engine (preserving parent lineage, normalized V4 turns, and budgeted handoff).
   */
  async forkSessionToEngine({ sourceSessionId, targetPresetId, workspaceId, cwd, title } = {}) {
    const exportData = await readSessionExportData({
      hostServices: this.hostServices,
      acpBridge: this,
      sessionId: sourceSessionId,
    })
    const presets = this.listPresets()
    const targetPreset = presets.find((p) => p.id === targetPresetId && p.installed)
    if (!targetPreset) {
      throw Object.assign(new Error(`Target ACP engine is not installed: ${targetPresetId}`), { statusCode: 400 })
    }

    const targetCwd = cwd || exportData.cwd || process.cwd()
    const { ws, cwd: canonicalCwd } = await this._resolveWorkspaceAndCwd({
      workspaceId: workspaceId || exportData.binding?.workspaceId,
      cwd: targetCwd,
    })

    const childId = `fleet-acp-${randomUUID().slice(0, 12)}`
    const displayTitle = title || `${exportData.title} · ${targetPreset.label}`
    const { session, writeHandle, detachSession } = await this._createNativeSession({
      sessionId: childId,
      cwd: canonicalCwd,
      ws,
      title: displayTitle,
      seedTurns: exportData.turns,
      modelName: targetPreset.id,
    })

    const handoffPayload = buildHandoffPayload(exportData)
    const binding = {
      sessionId: childId,
      origin: 'fork',
      parentSessionId: sourceSessionId,
      forkedFromEngine: exportData.engineLabel,
      presetId: targetPreset.id,
      family: targetPreset.family,
      engineLabel: targetPreset.label,
      cwd: canonicalCwd,
      workspaceId: ws?.id || null,
      acpSessionId: null,
      resumedVia: handoffPayload.text ? 'summary' : 'new',
      readonly: false,
      status: 'connecting',
      error: null,
      models: [],
      baseModels: [],
      thoughtLevels: [],
      hasConfigModel: false,
      hasConfigEffort: false,
      effortConfigId: 'thought_level',
      currentModelId: null,
      currentBaseModel: null,
      currentThoughtLevel: null,
      modes: [],
      currentModeId: null,
      availableCommands: [],
      pendingContext: handoffPayload.text || null,
      handoff: {
        state: handoffPayload.text ? 'pending' : 'idle',
        requestId: null,
        sourceSessionId,
        syncedSeq: exportData.lastSeq,
        digestHash: handoffPayload.digestHash,
        omittedTurns: handoffPayload.omittedTurns,
        missingAttachments: handoffPayload.missingAttachments,
        updatedAt: Date.now(),
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    this.bindings.set(childId, binding)

    const rt = this._createRuntime({ binding, session, writeHandle, detachSession })
    if (this.hostServices.agents) {
      rt.detachAgent = this.hostServices.agents.register(rt.agent)
    }
    this.runtimes.set(childId, rt)

    try {
      await this._connectRuntime(rt)
    } catch (err) {
      binding.status = isAuthError(err) ? 'needs-auth' : 'error'
      binding.error = String(err?.message ?? err)
    }

    this._persistBindings()
    this._notify('binding', this.getBinding(childId))
    const receipt = recordOperationReceipt({
      kind: 'fork',
      sourceSessionId,
      targetSessionId: childId,
      targetPresetId: targetPreset.id,
      state: binding.status === 'ready' ? 'ready' : binding.status,
      digestHash: handoffPayload.digestHash,
      omittedTurns: handoffPayload.omittedTurns,
    })
    return { binding: this.getBinding(childId), receipt }
  }

  /**
   * M5 Safe Uploaded File Import (`.dsh-chat.json`, `.md`, `.jsonl`).
   * Never reads arbitrary host filesystem paths submitted from browser.
   */
  async importFromUpload({ filename, content, mode = 'continue', presetId, workspaceId, cwd } = {}) {
    const parsed = parseImportedUpload({ filename, content })
    const presets = this.listPresets()
    const targetPreset = presets.find((p) => p.id === presetId && p.installed)
      || presets.find((p) => p.family === parsed.family && p.installed)
      || presets.find((p) => p.installed)
      || null

    const wantReadonly = mode === 'readonly' || !targetPreset
    const { ws, cwd: canonicalCwd } = await this._resolveWorkspaceAndCwd({ workspaceId, cwd })
    const sessionId = `fleet-acp-${randomUUID().slice(0, 12)}`
    const { session, writeHandle, detachSession } = await this._createNativeSession({
      sessionId,
      cwd: canonicalCwd,
      ws,
      title: parsed.title,
      seedTurns: parsed.turns,
      modelName: targetPreset?.id || 'archive',
    })

    const summaryText = !wantReadonly && parsed.turns.length > 0
      ? buildSummaryContext(parsed.turns, {
          engineLabel: parsed.family,
          family: parsed.family,
          title: parsed.title,
          missingAttachments: parsed.coverage.missingAttachments,
        })
      : null

    const binding = {
      sessionId,
      origin: 'upload',
      presetId: targetPreset?.id || 'archive',
      family: targetPreset?.family || parsed.family || 'custom',
      engineLabel: targetPreset?.label || '导入归档',
      cwd: canonicalCwd,
      workspaceId: ws?.id || null,
      acpSessionId: null,
      importedFrom: {
        filename: String(filename || 'upload'),
        cwdHint: parsed.cwdHint,
        coverage: parsed.coverage,
      },
      resumedVia: wantReadonly ? 'readonly' : (summaryText ? 'summary' : 'new'),
      readonly: wantReadonly,
      status: wantReadonly ? 'readonly' : 'connecting',
      error: null,
      models: [],
      baseModels: [],
      thoughtLevels: [],
      hasConfigModel: false,
      hasConfigEffort: false,
      effortConfigId: 'thought_level',
      currentModelId: null,
      currentBaseModel: null,
      currentThoughtLevel: null,
      modes: [],
      currentModeId: null,
      availableCommands: [],
      pendingContext: summaryText,
      handoff: {
        state: summaryText ? 'pending' : 'idle',
        requestId: null,
        digestHash: summaryText ? hashHandoffDigest(summaryText) : null,
        missingAttachments: parsed.coverage.missingAttachments,
        updatedAt: Date.now(),
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    this.bindings.set(sessionId, binding)

    const rt = this._createRuntime({ binding, session, writeHandle, detachSession })
    if (this.hostServices.agents) {
      rt.detachAgent = this.hostServices.agents.register(rt.agent)
    }
    this.runtimes.set(sessionId, rt)

    if (!wantReadonly) {
      try {
        await this._connectRuntime(rt)
      } catch (err) {
        binding.status = isAuthError(err) ? 'needs-auth' : 'error'
        binding.error = String(err?.message ?? err)
      }
    }

    this._persistBindings()
    this._notify('binding', this.getBinding(sessionId))
    return { binding: this.getBinding(sessionId), coverage: parsed.coverage }
  }

  /**
   * M5 User-Confirmed Import from a live Herdr pane (Herdr itself stays strictly zero-write!).
   * Always creates an independent DSH copy/fork so two clients never contend over the live Herdr thread.
   */
  async importFromHerdr({ agent, turns = [], screenText = '', presetId, workspaceId, cwd } = {}) {
    if (!agent?.uid) throw Object.assign(new Error('Missing Herdr agent metadata'), { statusCode: 400 })
    const presets = this.listPresets()
    const targetPreset = presets.find((p) => p.id === presetId && p.installed)
      || presets.find((p) => p.family === agent.family && p.installed)
      || presets.find((p) => p.installed)
      || null

    const wantReadonly = !targetPreset
    const effectiveTurns = Array.isArray(turns) && turns.length > 0
      ? turns
      : (screenText ? [{ role: 'assistant', text: String(screenText).slice(-4000) }] : [])
    const targetCwd = cwd || (!agent.remote ? agent.cwd : '') || process.cwd()
    const { ws, cwd: canonicalCwd } = await this._resolveWorkspaceAndCwd({ workspaceId, cwd: targetCwd })

    const sessionId = `fleet-acp-${randomUUID().slice(0, 12)}`
    const title = `${agent.title || agent.paneId} · Herdr 导入`
    const { session, writeHandle, detachSession } = await this._createNativeSession({
      sessionId,
      cwd: canonicalCwd,
      ws,
      title,
      seedTurns: effectiveTurns,
      modelName: targetPreset?.id || agent.family || 'herdr',
    })

    const summaryText = !wantReadonly && effectiveTurns.length > 0
      ? buildSummaryContext(effectiveTurns, {
          engineLabel: `${agent.title || agent.family} (${agent.machineLabel || 'Herdr'})`,
          family: agent.family,
          title,
        })
      : null

    const binding = {
      sessionId,
      origin: 'herdr-import',
      presetId: targetPreset?.id || 'archive',
      family: targetPreset?.family || agent.family || 'custom',
      engineLabel: targetPreset?.label || agent.title || 'Herdr 导入',
      cwd: canonicalCwd,
      workspaceId: ws?.id || null,
      acpSessionId: null,
      importedFrom: {
        herdrUid: agent.uid,
        machineLabel: agent.machineLabel,
        paneId: agent.paneId,
      },
      resumedVia: wantReadonly ? 'readonly' : (summaryText ? 'summary' : 'new'),
      readonly: wantReadonly,
      status: wantReadonly ? 'readonly' : 'connecting',
      error: null,
      models: [],
      baseModels: [],
      thoughtLevels: [],
      hasConfigModel: false,
      hasConfigEffort: false,
      effortConfigId: 'thought_level',
      currentModelId: null,
      currentBaseModel: null,
      currentThoughtLevel: null,
      modes: [],
      currentModeId: null,
      availableCommands: [],
      pendingContext: summaryText,
      handoff: {
        state: summaryText ? 'pending' : 'idle',
        requestId: null,
        digestHash: summaryText ? hashHandoffDigest(summaryText) : null,
        updatedAt: Date.now(),
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    this.bindings.set(sessionId, binding)

    const rt = this._createRuntime({ binding, session, writeHandle, detachSession })
    if (this.hostServices.agents) {
      rt.detachAgent = this.hostServices.agents.register(rt.agent)
    }
    this.runtimes.set(sessionId, rt)

    if (!wantReadonly) {
      try {
        await this._connectRuntime(rt)
      } catch (err) {
        binding.status = isAuthError(err) ? 'needs-auth' : 'error'
        binding.error = String(err?.message ?? err)
      }
    }

    this._persistBindings()
    this._notify('binding', this.getBinding(sessionId))
    return this.getBinding(sessionId)
  }

  /**
   * M5 Delta/Handoff reconciliation when a handoff entered `unknown` state after disconnect/timeout.
   */
  reconcileHandoff(sessionId, action = 'confirm') {
    const binding = this.bindings.get(sessionId)
    if (!binding) throw Object.assign(new Error(`Unknown ACP session: ${sessionId}`), { statusCode: 404 })
    if (action === 'retry' && binding.pendingContext) {
      binding.handoff = { ...(binding.handoff || {}), state: 'pending', updatedAt: Date.now() }
    } else {
      binding.pendingContext = null
      binding.handoff = { ...(binding.handoff || {}), state: 'confirmed', updatedAt: Date.now() }
    }
    binding.updatedAt = Date.now()
    this._persistBindings()
    this._notify('binding', this.getBinding(sessionId))
    return this.getBinding(sessionId)
  }

  async reconnectSession(sessionId) {
    const rt = this.runtimes.get(sessionId)
    const binding = this.bindings.get(sessionId)
    if (!rt || !binding) throw new Error(`Unknown ACP session: ${sessionId}`)
    if (binding.readonly) throw new Error('Read-only archive cannot reconnect; upgrade or fork first')

    if (rt.client) {
      await rt.client.close().catch(() => {})
      rt.client = null
    }
    binding.status = 'connecting'
    binding.error = null
    this._notify('binding', this.getBinding(sessionId))

    const turns = this._extractTurnsFromSession(rt.session)
    await this._connectImportedRuntime(rt, {
      item: {
        nativeSessionId: binding.acpSessionId,
        family: binding.family,
        engineLabel: binding.engineLabel,
        title: binding.engineLabel,
      },
      turns,
      suppressReplay: true,
    })

    this._persistBindings()
    this._notify('binding', this.getBinding(sessionId))
    return this.getBinding(sessionId)
  }

  async setModel(sessionId, modelId, reasoningEffort = undefined) {
    const rt = this.runtimes.get(sessionId)
    const binding = this.bindings.get(sessionId)
    if (!rt || !binding) throw new Error(`Unknown ACP session: ${sessionId}`)
    if (binding.readonly) throw new Error('Read-only archive cannot switch models')
    if (rt.status === 'running') throw Object.assign(new Error('Cannot switch model while a turn is running'), { statusCode: 409 })
    await this._ensureConnected(rt)

    const targetModel = modelId ? String(modelId) : (binding.currentBaseModel || binding.currentModelId)
    const targetEffort = reasoningEffort ? String(reasoningEffort) : undefined

    if (binding.hasConfigModel) {
      // Step 1: set base model via configOptions if base model changed
      const baseMatch = (binding.baseModels || []).find((b) => b.id === targetModel)
      const baseId = baseMatch
        ? baseMatch.id
        : (binding.baseModels || []).find((b) => targetModel?.startsWith(`${b.id}-`))?.id || targetModel

      if (baseId && baseId !== binding.currentBaseModel) {
        const res1 = await rt.client.sessionSetConfigOption({
          sessionId: binding.acpSessionId,
          configId: 'model',
          value: baseId,
        })
        if (res1?.configOptions) this._applySessionMetadata(binding, res1)
        else binding.currentBaseModel = baseId
      }

      // Step 2: set thought_level if requested & allowed by updated catalog
      const desiredEffort = targetEffort
        || (!baseMatch && baseId && targetModel?.startsWith(`${baseId}-`) ? targetModel.slice(baseId.length + 1) : undefined)
      if (desiredEffort && binding.hasConfigEffort) {
        const activeBase = (binding.baseModels || []).find((b) => b.id === binding.currentBaseModel)
        const allowed = !activeBase?.efforts?.length || activeBase.efforts.some((e) => e.id === desiredEffort)
        if (allowed && desiredEffort !== binding.currentThoughtLevel) {
          try {
            const res2 = await rt.client.sessionSetConfigOption({
              sessionId: binding.acpSessionId,
              configId: binding.effortConfigId || 'thought_level',
              value: desiredEffort,
            })
            if (res2?.configOptions) this._applySessionMetadata(binding, res2)
            else binding.currentThoughtLevel = desiredEffort
          } catch (err) {
            // Keep server-actual state from step 1 if step 2 fails
            this.logger?.warn?.('[dsh-fleet:acp] thought_level update failed: %s', String(err?.message ?? err))
          }
        }
      }

      // Recompute effective composite currentModelId cleanly
      const composite = binding.currentBaseModel && binding.currentThoughtLevel
        ? `${binding.currentBaseModel}-${binding.currentThoughtLevel}`
        : binding.currentBaseModel
      binding.currentModelId = (binding.models || []).some((m) => m.id === composite)
        ? composite
        : (binding.currentBaseModel || targetModel)
    } else {
      const composite = targetEffort && (binding.models || []).some((m) => m.id === `${targetModel}-${targetEffort}`)
        ? `${targetModel}-${targetEffort}`
        : targetModel
      try {
        await rt.client.sessionSetModel({ sessionId: binding.acpSessionId, modelId: composite })
      } catch {
        const res = await rt.client.sessionSetConfigOption({ sessionId: binding.acpSessionId, configId: 'model', value: composite })
        if (res?.configOptions) this._applySessionMetadata(binding, res)
      }
      binding.currentModelId = composite
      if (targetEffort) binding.currentThoughtLevel = targetEffort
    }

    binding.updatedAt = Date.now()
    this._persistBindings()
    this._notify('binding', this.getBinding(sessionId))
    return this.getBinding(sessionId)
  }

  async setMode(sessionId, modeId) {
    const rt = this.runtimes.get(sessionId)
    const binding = this.bindings.get(sessionId)
    if (!rt || !binding) throw new Error(`Unknown ACP session: ${sessionId}`)
    if (binding.readonly) throw new Error('Read-only archive cannot switch modes')
    await this._ensureConnected(rt)
    try {
      await rt.client.sessionSetMode({ sessionId: binding.acpSessionId, modeId })
    } catch {
      const res = await rt.client.sessionSetConfigOption({ sessionId: binding.acpSessionId, configId: 'mode', value: modeId })
      if (res?.configOptions) this._applySessionMetadata(binding, res)
    }
    binding.currentModeId = modeId
    binding.updatedAt = Date.now()
    this._persistBindings()
    this._notify('binding', this.getBinding(sessionId))
    return this.getBinding(sessionId)
  }

  async _connectImportedRuntime(rt, { item, turns = [], suppressReplay = false }) {
    const { binding } = rt
    const nativeId = item?.nativeSessionId || binding.acpSessionId
    const preset = this.listPresets().find((p) => p.id === binding.presetId)
    if (!preset?.installed) {
      binding.status = 'error'
      binding.error = `ACP engine "${binding.engineLabel}" is not installed`
      return
    }

    const client = this._spawnClientForRuntime(rt, preset)
    try {
      const init = await client.initialize()
      const caps = init?.agentCapabilities || {}
      const canResume = Boolean(caps.sessionCapabilities?.resume || caps.session_capabilities?.resume)
      const canLoad = Boolean(caps.loadSession || caps.load_session)
      let sessionRes = null
      let resumedVia = 'new'

      // When importing an ACP-only item with 0 local turns, prefer L2 `session/load(capture)` so display history is populated
      const needDisplayHistory = !suppressReplay && turns.length === 0

      // L1: native session/resume (note: AGY resume does not replay history)
      if (nativeId && canResume && !(needDisplayHistory && canLoad)) {
        try {
          sessionRes = await client.sessionResume({ sessionId: nativeId, cwd: binding.cwd })
          binding.acpSessionId = nativeId
          resumedVia = 'session/resume'
        } catch (err) {
          if (isAuthError(err) || !isSessionNotFoundOrUnsupported(err)) throw err
        }
      }

      // L2: native session/load (with strict replay isolation)
      if (!sessionRes && nativeId && canLoad) {
        try {
          const replayMode = needDisplayHistory ? 'capture' : 'suppress'
          const loaded = await client.sessionLoad({ sessionId: nativeId, cwd: binding.cwd, replayMode })
          sessionRes = loaded.result
          binding.acpSessionId = nativeId
          resumedVia = 'session/load'
          if (replayMode === 'capture' && loaded.replayedUpdates.length > 0) {
            const replayed = turnsFromReplayedUpdates(loaded.replayedUpdates)
            if (replayed.length > 0) {
              appendTurnsToSession(rt.session, replayed, { provider: 'acp', model: preset.id })
              await this.hostServices.sessions?.flush(rt.session).catch(() => {})
            }
          }
        } catch (err) {
          if (isAuthError(err) || !isSessionNotFoundOrUnsupported(err)) throw err
        }
      }

      // L3: explicit degradation to new thread + budgeted summary handoff (NEVER swallows auth/transient failures!)
      if (!sessionRes) {
        sessionRes = await client.sessionNew({ cwd: binding.cwd })
        binding.acpSessionId = sessionRes?.sessionId || null
        resumedVia = turns.length > 0 ? 'summary' : 'new'
        if (turns.length > 0) {
          const summary = buildSummaryContext(turns, {
            engineLabel: item?.engineLabel || binding.engineLabel,
            family: item?.family || binding.family,
            title: item?.title,
          })
          binding.pendingContext = summary || null
          binding.handoff = { state: summary ? 'pending' : 'idle', requestId: null, updatedAt: Date.now() }
        }
      }

      this._applySessionMetadata(binding, sessionRes)
      binding.resumedVia = resumedVia
      binding.status = 'ready'
      binding.error = null
      binding.updatedAt = Date.now()
    } catch (err) {
      await client.close().catch(() => {})
      if (rt.client === client) rt.client = null
      binding.status = isAuthError(err) ? 'needs-auth' : 'error'
      binding.error = String(err?.message ?? err)
    }
  }

  async _connectRuntime(rt) {
    const { binding } = rt
    const preset = this.listPresets().find((p) => p.id === binding.presetId)
    if (!preset?.installed) throw new Error(`ACP engine "${binding.engineLabel}" is not installed`)
    const client = this._spawnClientForRuntime(rt, preset)
    await client.initialize()
    const res = await client.sessionNew({ cwd: binding.cwd })
    binding.acpSessionId = res?.sessionId || null
    this._applySessionMetadata(binding, res)
    binding.status = 'ready'
    binding.error = null
    binding.updatedAt = Date.now()
  }

  _applySessionMetadata(binding, res) {
    if (!res || typeof res !== 'object') return
    const cat = normalizeSessionCatalog(res, binding)
    Object.assign(binding, cat)
  }

  _spawnClientForRuntime(rt, preset) {
    const client = new AcpClient({
      command: preset.command,
      args: preset.args || [],
      cwd: rt.binding.cwd,
      env: preset.env,
      logger: this.logger,
    })
    rt.client = client

    client.onUpdate = (params) => {
      if (rt.client !== client) return
      this._handleSessionUpdate(rt, params)
    }
    client.onPermissionRequest = (params) => {
      if (rt.client !== client) return { outcome: { outcome: 'cancelled' } }
      return this._handlePermissionRequest(rt, params)
    }
    client.onExit = ({ code, error }) => {
      if (rt.client !== client) return
      rt.client = null
      if (rt.binding.readonly) return
      if (code !== 0 && error) {
        rt.binding.status = 'disconnected'
        rt.binding.error = String(error.message || 'ACP subprocess disconnected')
        this._persistBindings()
        this._notify('binding', this.getBinding(rt.binding.sessionId))
      } else {
        rt.binding.status = 'idle'
        this._notify('binding', this.getBinding(rt.binding.sessionId))
      }
    }
    return client
  }

  async _ensureConnected(rt) {
    if (rt.client?.alive && rt.binding.acpSessionId) return
    if (rt.binding.acpSessionId) {
      await this.reconnectSession(rt.binding.sessionId)
      if (!rt.client?.alive) throw new Error(rt.binding.error || 'Failed to reconnect ACP engine')
      return
    }
    await this._connectRuntime(rt)
  }

  _createRuntime({ binding, session, writeHandle, detachSession }) {
    const bridge = this
    const rt = {
      binding,
      session,
      writeHandle,
      detachSession,
      detachAgent: null,
      client: null,
      status: 'idle',
      turnNum: this._countExistingTurns(session),
      streamRevision: 0,
      queue: [],
      draining: false,
      seenRpcIds: new Set(),
      activeTurn: null,
      idleResolvers: [],
      agent: null,
    }

    const emitStatus = (next) => {
      if (rt.status === next) return
      rt.status = next
      try { bridge.ctx?.emit?.('agent/status', { agent: rt.agent, status: next }) } catch {}
      bridge._notify('binding', bridge.getBinding(binding.sessionId))
      if (next === 'idle') {
        const list = rt.idleResolvers.splice(0)
        for (const r of list) r()
      }
    }

    const enqueuePrompt = (message) => {
      const { hasContent } = extractUserContent(message)
      if (!hasContent) return
      if (binding.readonly) {
        throw new Error('This imported conversation is read-only. Upgrade or fork to continue.')
      }
      const rpcId = message?.source?.rpcId
      if (rpcId) {
        if (rt.seenRpcIds.has(rpcId)) return
        rt.seenRpcIds.add(rpcId)
        if (rt.seenRpcIds.size > MAX_SEEN_RPC_IDS) {
          const first = rt.seenRpcIds.values().next().value
          rt.seenRpcIds.delete(first)
        }
      }
      rt.queue.push(message)
      void bridge._drainQueue(rt, emitStatus)
    }

    rt.agent = {
      id: binding.sessionId,
      session,
      ctx: bridge.ctx,
      options: { provider: 'acp', model: binding.currentModelId || binding.presetId },
      get status() { return rt.status },
      inbox: createQueueInbox(rt),
      model: {
        current() {
          return {
            provider: 'acp',
            model: binding.currentBaseModel || binding.currentModelId || binding.presetId,
            ...(binding.currentThoughtLevel ? { reasoningEffort: binding.currentThoughtLevel } : {}),
          }
        },
        select(sel) {
          if (sel?.model || sel?.reasoningEffort) {
            void bridge.setModel(binding.sessionId, sel.model, sel.reasoningEffort).catch(() => {})
          }
        },
      },
      followup(message) { enqueuePrompt(message) },
      steer(message) { enqueuePrompt(message) },
      send(message) { enqueuePrompt(message) },
      inject() {},
      cancel(_cause, opts = {}) {
        if (!opts?.keepInbox) rt.queue.length = 0
        if (rt.activeTurn) {
          rt.activeTurn.cancelled = true
          try { rt.activeTurn.abort?.abort() } catch {}
        }
        if (rt.client?.alive && binding.acpSessionId) {
          rt.client.sessionCancel({ sessionId: binding.acpSessionId })
        }
      },
      whenIdle() {
        if (rt.status === 'idle' && !rt.draining && rt.queue.length === 0) return Promise.resolve()
        return new Promise((resolve) => rt.idleResolvers.push(resolve))
      },
      async runMaintenance(task) {
        const ac = new AbortController()
        return task(ac.signal)
      },
    }

    return rt
  }

  async _drainQueue(rt, emitStatus) {
    if (rt.draining) return
    rt.draining = true
    emitStatus('running')
    try {
      while (rt.queue.length > 0) {
        const msg = rt.queue.shift()
        await this._runPromptTurn(rt, msg)
      }
    } finally {
      rt.draining = false
      emitStatus('idle')
    }
  }

  _countExistingTurns(session) {
    let maxTurn = 0
    for (const ev of session.snapshotEvents()) {
      if (ev.type === 'turn/start' && typeof ev.data?.turn === 'number') {
        maxTurn = Math.max(maxTurn, ev.data.turn)
      }
    }
    return maxTurn
  }

  _extractTurnsFromSession(session) {
    if (!session) return []
    const turns = []
    for (const ev of session.snapshotEvents()) {
      if (ev.type === 'user/message') {
        const { text } = extractUserContent(ev.data)
        if (text) turns.push({ role: 'user', text })
      } else if (ev.type === 'assistant/message') {
        const blocks = ev.data?.message?.content || []
        const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim()
        const tools = blocks.filter((b) => b.type === 'tool-call').map((b) => ({ name: b.name, summary: b.arguments?.slice(0, 60) || '' }))
        if (text || tools.length) turns.push({ role: 'assistant', text, ...(tools.length ? { tools } : {}) })
      }
    }
    return turns
  }

  _resetStepState(t) {
    t.attemptId = randomUUID()
    t.chunkIndex = 0
    t.nextBlockIndex = 0
    t.startedStream = false
    t.blocks = []
    t.openBlock = null
  }

  _buildAcpPromptBlocks(userBlocks, promptText) {
    const out = []
    if (promptText) out.push({ type: 'text', text: promptText })
    for (const b of userBlocks) {
      if (b.type === 'image' && b.attachment?.data && b.attachment?.mediaType) {
        out.push({
          type: 'image',
          mimeType: b.attachment.mediaType,
          data: Buffer.isBuffer(b.attachment.data) ? b.attachment.data.toString('base64') : String(b.attachment.data),
        })
      }
    }
    if (out.length === 0) out.push({ type: 'text', text: '[Attachment]' })
    return out
  }

  async _runPromptTurn(rt, userMessage) {
    const { binding, session } = rt
    const { text: rawText, blocks: userBlocks } = extractUserContent(userMessage)
    const turn = ++rt.turnNum
    const abort = new AbortController()

    const t = {
      turn,
      step: 1,
      stepOpen: false,
      attemptId: randomUUID(),
      chunkIndex: 0,
      nextBlockIndex: 0,
      startedStream: false,
      blocks: [],
      openBlock: null,
      abort,
      cancelled: false,
      pendingBatch: new Map(), // rawAcpToolId -> { uniqueId, name, arguments, done, isError, body, diffs }
      seenCallIds: new Set(),
    }
    rt.activeTurn = t

    session.append('turn/start', { turn })
    session.append('step/start', { turn, step: t.step })
    t.stepOpen = true

    const persistedContent = userBlocks.length > 0 ? userBlocks : [{ type: 'text', text: rawText }]
    const userSource = userMessage?.source && typeof userMessage.source === 'object'
      ? userMessage.source
      : { kind: 'user' }
    session.append('user/message', {
      id: userMessage?.id || randomUUID(),
      role: 'user',
      source: userSource,
      content: persistedContent,
    }, { surfaceOp: 'append' })

    let endReason = { kind: 'completed' }
    let sentHandoff = false
    const handoffReqId = randomUUID()
    try {
      await this._ensureConnected(rt)

      // Deliver pending handoff safely: mark 'unknown' before sending, clear/confirm ONLY after settlement
      let promptText = rawText
      if (binding.pendingContext && binding.handoff?.state !== 'unknown') {
        promptText = `${binding.pendingContext}\n\n---\n\n${rawText}`
        sentHandoff = true
        binding.handoff = { state: 'unknown', requestId: handoffReqId, updatedAt: Date.now() }
        this._persistBindings()
      }

      const acpBlocks = this._buildAcpPromptBlocks(userBlocks, promptText)
      this._emitStreamStart(rt)
      const res = await rt.client.sessionPrompt({
        sessionId: binding.acpSessionId,
        prompt: acpBlocks,
      })

      if (sentHandoff) {
        binding.pendingContext = null
        binding.handoff = { state: 'confirmed', requestId: handoffReqId, updatedAt: Date.now() }
        this._persistBindings()
      }

      if (t.cancelled || res?.stopReason === 'cancelled') {
        endReason = { kind: 'aborted', reason: { kind: 'user' } }
      }
      // Flush any trailing tool batch (closing unfinished tools honestly as outcome unknown)
      if (t.pendingBatch.size > 0) {
        this._flushToolBatch(rt, { closeUnfinished: true, advanceStep: false })
      } else {
        this._commitStepAssistantMessage(rt, endReason.kind === 'aborted')
      }
    } catch (err) {
      binding.status = isAuthError(err) ? 'needs-auth' : 'disconnected'
      binding.error = String(err?.message ?? err)
      this._persistBindings()
      this._notify('binding', this.getBinding(binding.sessionId))

      if (t.pendingBatch.size > 0) {
        this._flushToolBatch(rt, { closeUnfinished: true, advanceStep: false, interrupted: true })
      } else if (t.blocks.length > 0 || t.openBlock) {
        this._commitStepAssistantMessage(rt, true)
      } else if (t.startedStream) {
        this._emitStreamEnd(rt, { kind: 'abandoned' })
      }
      endReason = t.cancelled
        ? { kind: 'aborted', reason: { kind: 'user' } }
        : { kind: 'error', error: { message: String(err?.message ?? err), code: 'ACP_ERROR' } }
    } finally {
      if (t.stepOpen) {
        session.append('step/end', { turn, step: t.step })
        t.stepOpen = false
      }
      session.append('turn/end', { turn, reason: endReason })
      await this.hostServices.sessions?.flush(session).catch(() => {})
      rt.activeTurn = null
    }
  }

  _emitStreamFrame(rt, frame) {
    try {
      this.ctx?.emit?.('agent/assistant-stream', { agent: rt.agent, frame })
    } catch {}
  }

  _emitStreamStart(rt) {
    const t = rt.activeTurn
    if (!t || t.startedStream) return
    t.startedStream = true
    this._emitStreamFrame(rt, {
      type: 'start',
      attemptId: t.attemptId,
      revision: ++rt.streamRevision,
      turn: t.turn,
      step: t.step,
    })
  }

  _closeOpenStreamBlock(rt) {
    const t = rt.activeTurn
    if (!t || !t.openBlock) return
    const ob = t.openBlock
    t.openBlock = null
    const block = ob.type === 'reasoning'
      ? { type: 'reasoning', text: ob.text }
      : { type: 'text', text: ob.text }
    t.blocks.push(block)
    this._emitStreamFrame(rt, {
      type: 'chunk',
      attemptId: t.attemptId,
      revision: ++rt.streamRevision,
      index: t.chunkIndex++,
      time: Date.now(),
      chunk: { type: 'block-end', index: ob.index, block },
    })
  }

  _appendOrderedTextDelta(rt, blockType, deltaText) {
    const t = rt.activeTurn
    if (!t || !deltaText) return
    this._emitStreamStart(rt)
    const now = Date.now()
    if (t.openBlock && t.openBlock.type !== blockType) {
      this._closeOpenStreamBlock(rt)
    }
    if (!t.openBlock) {
      const idx = t.nextBlockIndex++
      t.openBlock = { index: idx, type: blockType, text: '' }
      this._emitStreamFrame(rt, {
        type: 'chunk',
        attemptId: t.attemptId,
        revision: ++rt.streamRevision,
        index: t.chunkIndex++,
        time: now,
        chunk: { type: 'block-start', index: idx, blockType },
      })
    }
    t.openBlock.text += deltaText
    const chunkType = blockType === 'reasoning' ? 'reasoning-delta' : 'text-delta'
    this._emitStreamFrame(rt, {
      type: 'chunk',
      attemptId: t.attemptId,
      revision: ++rt.streamRevision,
      index: t.chunkIndex++,
      time: now,
      chunk: { type: chunkType, index: t.openBlock.index, text: deltaText },
    })
  }

  _emitToolCallStreamBlock(rt, tc) {
    const t = rt.activeTurn
    if (!t) return
    this._emitStreamStart(rt)
    const idx = t.nextBlockIndex++
    const now = Date.now()
    const block = { type: 'tool-call', id: tc.uniqueId, name: tc.name, arguments: tc.arguments }
    t.blocks.push(block)
    this._emitStreamFrame(rt, {
      type: 'chunk',
      attemptId: t.attemptId,
      revision: ++rt.streamRevision,
      index: t.chunkIndex++,
      time: now,
      chunk: { type: 'block-start', index: idx, blockType: 'tool-call' },
    })
    this._emitStreamFrame(rt, {
      type: 'chunk',
      attemptId: t.attemptId,
      revision: ++rt.streamRevision,
      index: t.chunkIndex++,
      time: now,
      chunk: { type: 'tool-call-delta', index: idx, id: tc.uniqueId, name: tc.name, argumentsDelta: tc.arguments },
    })
    this._emitStreamFrame(rt, {
      type: 'chunk',
      attemptId: t.attemptId,
      revision: ++rt.streamRevision,
      index: t.chunkIndex++,
      time: now,
      chunk: { type: 'block-end', index: idx, block },
    })
  }

  _emitStreamEnd(rt, outcome) {
    const t = rt.activeTurn
    if (!t || !t.startedStream) return
    this._closeOpenStreamBlock(rt)
    this._emitStreamFrame(rt, {
      type: 'end',
      attemptId: t.attemptId,
      revision: ++rt.streamRevision,
      index: t.chunkIndex,
      outcome,
    })
    t.startedStream = false
  }

  _commitStepAssistantMessage(rt, interrupted = false) {
    const t = rt.activeTurn
    if (!t) return null
    this._closeOpenStreamBlock(rt)
    const content = t.blocks.filter((b) => (b.type === 'tool-call' ? true : Boolean(b.text)))
    if (content.length === 0) {
      this._emitStreamEnd(rt, { kind: 'abandoned' })
      return null
    }
    const ev = rt.session.append('assistant/message', {
      turn: t.turn,
      step: t.step,
      message: {
        id: randomUUID(),
        role: 'assistant',
        source: { kind: 'model', provider: 'acp', model: rt.binding.currentModelId || rt.binding.presetId },
        content,
      },
      stream: [],
      ...(interrupted ? { interrupted: true } : {}),
    }, { surfaceOp: 'append' })
    this._emitStreamEnd(rt, { kind: 'committed', eventType: 'assistant/message', seq: ev.seq })
    return ev
  }

  _flushToolBatch(rt, { closeUnfinished = false, advanceStep = true, interrupted = false } = {}) {
    const t = rt.activeTurn
    if (!t || t.pendingBatch.size === 0) return

    const batch = [...t.pendingBatch.values()]
    t.pendingBatch.clear()

    // 1. Append every tool-call block into the assistant message BEFORE emitting any tool/result
    this._closeOpenStreamBlock(rt)
    for (const tc of batch) {
      this._emitToolCallStreamBlock(rt, tc)
    }

    // 2. Commit assistant/message containing the tool-call blocks
    this._commitStepAssistantMessage(rt, interrupted)

    // 3. Emit paired tool/call log + tool/result surface event for every call in exact order
    for (const tc of batch) {
      const callEv = rt.session.append('tool/call', {
        turn: t.turn,
        step: t.step,
        callId: tc.uniqueId,
        name: tc.name,
        arguments: tc.arguments,
      })
      const body = tc.done
        ? tc.body
        : (closeUnfinished ? 'Outcome unknown (interrupted before tool completion)' : 'Done')
      const isError = tc.done ? Boolean(tc.isError) : Boolean(closeUnfinished)
      rt.session.append('tool/result', {
        turn: t.turn,
        step: t.step,
        message: {
          id: randomUUID(),
          role: 'tool',
          source: { kind: 'tool', callId: tc.uniqueId },
          toolCallId: tc.uniqueId,
          content: [{ type: 'text', text: body }],
          isError,
        },
        ...(tc.diffs?.length ? { meta: { diffs: tc.diffs } } : {}),
      }, { surfaceOp: 'append', sourceEventSeqs: [callEv.seq] })
    }

    // 4. Advance to a clean next step for subsequent post-tool assistant reply
    if (advanceStep) {
      rt.session.append('step/end', { turn: t.turn, step: t.step })
      t.step += 1
      rt.session.append('step/start', { turn: t.turn, step: t.step })
      t.stepOpen = true
      this._resetStepState(t)
    }
  }

  _allocateUniqueCallId(t, rawId) {
    const base = String(rawId || `tc-${randomUUID().slice(0, 8)}`)
    if (!t.seenCallIds.has(base)) {
      t.seenCallIds.add(base)
      return base
    }
    let n = 2
    while (t.seenCallIds.has(`${base}-${n}`)) n += 1
    const uniq = `${base}-${n}`
    t.seenCallIds.add(uniq)
    return uniq
  }

  _handleSessionUpdate(rt, params) {
    const upd = params?.update || params
    if (!upd || typeof upd !== 'object') return
    const kind = upd.sessionUpdate

    if (kind === 'available_commands_update' && Array.isArray(upd.availableCommands)) {
      rt.binding.availableCommands = upd.availableCommands
        .filter((c) => c && typeof c.name === 'string')
        .map((c) => ({ name: c.name, description: c.description || '', inputHint: c.input?.hint || '' }))
      this._persistBindings()
      this._notify('binding', this.getBinding(rt.binding.sessionId))
      return
    }

    if (kind === 'current_mode_update' && upd.currentModeId) {
      rt.binding.currentModeId = String(upd.currentModeId)
      this._persistBindings()
      this._notify('binding', this.getBinding(rt.binding.sessionId))
      return
    }

    if (kind === 'config_option_update' && Array.isArray(upd.configOptions)) {
      this._applySessionMetadata(rt.binding, { configOptions: upd.configOptions })
      this._persistBindings()
      this._notify('binding', this.getBinding(rt.binding.sessionId))
      return
    }

    const t = rt.activeTurn
    if (!t) return

    if (kind === 'agent_message_chunk') {
      const text = upd.content?.text || ''
      if (text) this._appendOrderedTextDelta(rt, 'text', text)
      return
    }

    if (kind === 'agent_thought_chunk') {
      const text = upd.content?.text || ''
      if (text) this._appendOrderedTextDelta(rt, 'reasoning', text)
      return
    }

    if (kind === 'tool_call') {
      const rawId = String(upd.toolCallId || randomUUID())
      const existing = t.pendingBatch.get(rawId)
      if (!existing) {
        t.pendingBatch.set(rawId, {
          uniqueId: this._allocateUniqueCallId(t, rawId),
          name: String(upd.title || upd.kind || 'tool'),
          arguments: normalizeJsonArgs(upd.rawInput),
          done: false,
          isError: false,
          body: '',
          diffs: [],
        })
      }
      return
    }

    if (kind === 'tool_call_update') {
      const rawId = String(upd.toolCallId || '')
      if (!rawId) return
      let rec = t.pendingBatch.get(rawId)
      if (!rec) {
        rec = {
          uniqueId: this._allocateUniqueCallId(t, rawId),
          name: String(upd.title || upd.kind || 'tool'),
          arguments: normalizeJsonArgs(upd.rawInput),
          done: false,
          isError: false,
          body: '',
          diffs: [],
        }
        t.pendingBatch.set(rawId, rec)
      }
      if (upd.title && rec.name === 'tool') rec.name = String(upd.title)
      if (upd.rawInput && rec.arguments === '{}') rec.arguments = normalizeJsonArgs(upd.rawInput)

      if ((upd.status === 'completed' || upd.status === 'failed') && !rec.done) {
        rec.done = true
        rec.isError = upd.status === 'failed'
        const { text, diffs } = extractToolText(upd.content)
        const fallbackText = typeof upd.rawOutput === 'string'
          ? upd.rawOutput
          : upd.rawOutput !== undefined
            ? JSON.stringify(upd.rawOutput)
            : ''
        rec.body = text || fallbackText || (rec.isError ? 'Tool failed' : 'Done')
        rec.diffs = diffs

        // Flush batch as soon as ALL tools in this parallel batch have settled
        const allDone = [...t.pendingBatch.values()].every((item) => item.done)
        if (allDone) {
          this._flushToolBatch(rt, { closeUnfinished: false, advanceStep: true })
        }
      }
    }
  }

  async _handlePermissionRequest(rt, params) {
    if (!rt.activeTurn) {
      return { outcome: { outcome: 'cancelled' } }
    }
    const { allowOpt, rejectOpt } = selectPermissionOptions(params?.options)
    const toolName = String(params?.toolCall?.title || params?.toolCall?.kind || 'ACP Tool')
    const callId = params?.toolCall?.toolCallId ? String(params.toolCall.toolCallId) : undefined

    const approval = this.hostServices.approval
    if (approval) {
      try {
        const outcome = await approval.request({
          agent: rt.agent,
          toolName,
          callId,
          reason: `${rt.binding.engineLabel} requests permission: ${toolName}`,
          signal: rt.activeTurn.abort.signal,
        })
        if (outcome === 'allowed-once' && allowOpt) {
          return { outcome: { outcome: 'selected', optionId: allowOpt.optionId } }
        }
        if (outcome === 'cancelled') {
          return { outcome: { outcome: 'cancelled' } }
        }
        return { outcome: rejectOpt ? { outcome: 'selected', optionId: rejectOpt.optionId } : { outcome: 'cancelled' } }
      } catch (err) {
        this.logger?.warn?.('[dsh-fleet:acp] approval.request failed: %s', String(err?.message ?? err))
      }
    }
    return { outcome: rejectOpt ? { outcome: 'selected', optionId: rejectOpt.optionId } : { outcome: 'cancelled' } }
  }

  async disposeAll() {
    for (const rt of this.runtimes.values()) {
      try { await rt.client?.close() } catch {}
      try { rt.detachAgent?.() } catch {}
      try { rt.detachSession?.() } catch {}
      try { await rt.writeHandle?.close() } catch {}
    }
    this.runtimes.clear()
  }
}
