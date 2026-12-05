/**
 * M6 Official ACP-backed `LlmAdapter` (`ctx.llm.registerAdapter`) for single-session in-place hot-swap.
 *
 * Architectural guarantees (post-Codex-review):
 * - NEVER monkey-patches `ReactLoopAgent.followup/cancel` or side-writes to native Sessions.
 * - DSH host `ReactLoopAgent` retains 100% exclusive ownership of inbox, turn numbers, rpcId dedupe,
 *   cancel(`keepInbox`), `SessionAssistantStreamAccumulator`, and V4 writeHandle.
 * - Auxiliary LLM calls (`options.purpose` set, e.g. title/compaction) are strictly excluded from
 *   external ACP threads (routed back to the session's saved native DSH model instead).
 * - Side-effectful ACP prompts declare `maxAttempts: 1` (zero automatic duplicate retry).
 * - ACP internal tool runs are streamed as concise audit progress inside reasoning/text blocks so
 *   DSH's `tools.execute()` NEVER double-executes already-completed external actions.
 * - Switching engine calls `agent.model.select(...)` ONLY on that session, NEVER mutating
 *   `ctx.agentDefaultModel` global defaults.
 */
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { fleetDataDir, readJsonFailClosed, writeJsonAtomic } from '../config.js'
import { AcpClient } from './client.js'
import { buildSummaryContext } from './history.js'
import { hashHandoffDigest } from './handoff.js'
import { normalizeSessionCatalog, selectPermissionOptions } from './bridge.js'

export const ACP_PROVIDER_PREFIX = 'fleet-acp:'

export function providerForPreset(presetId) {
  return `${ACP_PROVIDER_PREFIX}${presetId}`
}

export function presetIdFromProvider(provider) {
  if (typeof provider !== 'string' || !provider.startsWith(ACP_PROVIDER_PREFIX)) return null
  return provider.slice(ACP_PROVIDER_PREFIX.length)
}

function extractMessagesForDelta(messages) {
  const turns = []
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue
    // Ignore DSH model-switch notice & internal system wrappers
    if (m.role === 'user' && m.source?.kind === 'model-selection') continue
    if (m.role === 'user' && m.source?.kind === 'runtime-context') continue
    const blocks = Array.isArray(m.content) ? m.content : []
    const text = blocks
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim()
    const tools = blocks
      .filter((b) => b && b.type === 'tool-call')
      .map((b) => ({ name: b.name || 'tool', summary: String(b.arguments || '').slice(0, 60) }))
    if (text || tools.length > 0) {
      turns.push({ role: m.role, text, ...(tools.length ? { tools } : {}) })
    }
  }
  return turns
}

export class SharedSessionManager {
  constructor({ ctx, acpBridge, configStore, dataDir = fleetDataDir(), logger = null } = {}) {
    this.ctx = ctx
    this.acpBridge = acpBridge
    this.configStore = configStore
    this.dataDir = dataDir
    this.logger = logger || ctx?.logger || null
    this.storeFile = path.join(dataDir, 'shared-sessions.json')

    this.sharedBindings = new Map() // sessionId -> shared binding record
    this.liveThreads = new Map()    // `${sessionId}:${presetId}` -> { client, acpSessionId, presetId }
    this.adapterHandle = null
    this.hostServices = {
      llm: null,
      agents: null,
      sessions: null,
      approval: null,
      agentDefaultModel: null,
    }
    this._loadPersisted()
  }

  _loadPersisted() {
    try {
      const res = readJsonFailClosed(this.storeFile, { version: 1, sessions: {} })
      if (!res.ok) {
        this.logger?.warn?.('[dsh-fleet:shared] corrupt shared-sessions.json: %s', res.error?.message)
        return
      }
      const raw = res.data?.sessions && typeof res.data.sessions === 'object' ? res.data.sessions : {}
      for (const [sid, entry] of Object.entries(raw)) {
        if (sid && !sid.startsWith('fleet-acp-') && entry && typeof entry === 'object') {
          this.sharedBindings.set(sid, { ...entry, sessionId: sid, status: 'idle' })
        }
      }
    } catch {}
  }

  _persist() {
    try {
      const obj = {}
      for (const [sid, entry] of this.sharedBindings.entries()) {
        obj[sid] = entry
      }
      writeJsonAtomic(this.storeFile, { version: 1, updatedAt: Date.now(), sessions: obj })
    } catch (err) {
      this.logger?.warn?.('[dsh-fleet:shared] persist failed: %s', String(err?.message ?? err))
    }
  }

  attachHostServices() {
    if (!this.ctx?.inject) return

    try {
      this.ctx.inject(['llm'], (scope) => {
        this.hostServices.llm = scope.llm
        this.refreshAdapterRoutes()
        scope.effect?.(() => () => {
          try { this.adapterHandle?.() } catch {}
          this.adapterHandle = null
          this.hostServices.llm = null
        }, 'dsh-fleet: acp llm adapter')
      })
    } catch {}

    try {
      this.ctx.inject(['agents', 'sessions'], (scope) => {
        this.hostServices.agents = scope.agents
        this.hostServices.sessions = scope.sessions
        scope.effect?.(() => () => {
          void this.disposeAll()
        }, 'dsh-fleet: shared sessions')
      })
    } catch {}

    try {
      this.ctx.inject(['approval'], (scope) => {
        this.hostServices.approval = scope.approval
        scope.effect?.(() => () => { this.hostServices.approval = null }, 'dsh-fleet: shared approval')
      })
    } catch {}

    try {
      this.ctx.inject(['agentDefaultModel'], (scope) => {
        this.hostServices.agentDefaultModel = scope.agentDefaultModel
        scope.effect?.(() => () => { this.hostServices.agentDefaultModel = null }, 'dsh-fleet: shared defaultModel')
      })
    } catch {}
  }

  getSharedBinding(sessionId) {
    const b = this.sharedBindings.get(sessionId)
    if (!b) return null
    const activePreset = b.activeEngine && b.activeEngine !== 'dsh-native' ? b.activeEngine : null
    const live = activePreset ? this.liveThreads.get(`${sessionId}:${activePreset}`) : null
    return {
      ...b,
      shared: true,
      liveConnected: Boolean(live?.client?.alive),
    }
  }

  listSharedBindings() {
    const out = []
    for (const sid of this.sharedBindings.keys()) {
      const b = this.getSharedBinding(sid)
      if (b) out.push(b)
    }
    return out
  }

  /**
   * Build the official `LlmAdapter` object compatible with `ctx.llm.registerAdapter`.
   */
  createLlmAdapter() {
    const mgr = this
    return {
      providerInfo(provider) {
        const pid = presetIdFromProvider(provider)
        const preset = mgr.acpBridge.listPresets().find((p) => p.id === pid)
        return { id: provider, name: preset ? `${preset.label} (ACP)` : provider }
      },
      providerRetryPolicy() {
        // Side-effectful ACP prompts MUST NEVER be automatically retried by generic LLM retry loops
        return { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, retryableCodes: [] }
      },
      imageRequestPricing() { return undefined },
      imageRequestTarget(_provider, _model, image) {
        return { width: image.width, height: image.height, maxBytes: image.bytes }
      },
      async listModels() {
        // Keep empty so fleet-acp:* routes never pollute native DSH ModelSelect for ordinary sessions
        return []
      },
      async resolveModel(provider, model) {
        const pid = presetIdFromProvider(provider)
        // Find any shared binding that has probed this preset's real dual-layer catalog
        let matchedBase = null
        let allEfforts = []
        for (const b of mgr.sharedBindings.values()) {
          const cat = b.catalogByEngine?.[pid] || (b.presetId === pid ? b : null)
          if (!cat) continue
          const bm = (cat.baseModels || []).find((m) => m.id === model)
          if (bm) {
            matchedBase = bm
            break
          }
          if (Array.isArray(cat.thoughtLevels) && cat.thoughtLevels.length > 0) {
            allEfforts = cat.thoughtLevels
          }
        }
        const efforts = matchedBase?.efforts?.length
          ? matchedBase.efforts.map((e) => ({ id: e.id, name: e.name || e.id }))
          : (allEfforts.length ? allEfforts.map((e) => ({ id: e.id, name: e.name || e.id })) : [])
        return {
          provider,
          id: model,
          name: matchedBase?.name || model,
          ...(efforts.length ? {
            reasoning: {
              efforts,
              defaultEffort: matchedBase?.defaultEffort || efforts[0].id,
            },
          } : {}),
        }
      },
      async prepareCall(provider, model, signal) {
        return {
          model: await this.resolveModel(provider, model, signal),
          stream: (options) => this.stream(options),
        }
      },
      stream(options) {
        return mgr._streamAdapterCall(options)
      },
    }
  }

  refreshAdapterRoutes() {
    const llm = this.hostServices.llm
    if (!llm || typeof llm.registerAdapter !== 'function') return
    const installed = this.acpBridge.listPresets().filter((p) => p.installed)
    const providers = installed.map((p) => providerForPreset(p.id))
    if (providers.length === 0) {
      if (this.adapterHandle?.replace) {
        try { this.adapterHandle.replace([]) } catch {}
      }
      return
    }
    if (this.adapterHandle?.replace) {
      try {
        this.adapterHandle.replace(providers)
        return
      } catch {}
    }
    try {
      this.adapterHandle = llm.registerAdapter(providers, this.createLlmAdapter())
    } catch (err) {
      this.logger?.warn?.('[dsh-fleet:shared] registerAdapter failed: %s', String(err?.message ?? err))
    }
  }

  async _ensureThread({ sessionId, preset, cwd, binding, liveAgent, signal }) {
    const key = `${sessionId}:${preset.id}`
    let live = this.liveThreads.get(key)
    if (live?.client?.alive && live.acpSessionId) return live

    const threadMeta = binding.engineThreads?.[preset.id] || null
    const client = new AcpClient({
      command: preset.command,
      args: preset.args || [],
      cwd,
      env: preset.env,
      logger: this.logger,
    })

    client.onPermissionRequest = async (params) => {
      const approval = this.hostServices.approval
      const { allowOpt, rejectOpt } = selectPermissionOptions(params?.options)
      const toolName = String(params?.toolCall?.title || params?.toolCall?.kind || 'ACP Tool')
      const callId = params?.toolCall?.toolCallId ? String(params.toolCall.toolCallId) : undefined
      if (approval && liveAgent) {
        try {
          const outcome = await approval.request({
            agent: liveAgent,
            toolName,
            callId,
            reason: `${preset.label} requests permission: ${toolName}`,
            signal,
          })
          if (outcome === 'allowed-once' && allowOpt) {
            return { outcome: { outcome: 'selected', optionId: allowOpt.optionId } }
          }
          if (outcome === 'cancelled') return { outcome: { outcome: 'cancelled' } }
          return { outcome: rejectOpt ? { outcome: 'selected', optionId: rejectOpt.optionId } : { outcome: 'cancelled' } }
        } catch {}
      }
      return { outcome: rejectOpt ? { outcome: 'selected', optionId: rejectOpt.optionId } : { outcome: 'cancelled' } }
    }

    client.onExit = () => {
      if (this.liveThreads.get(key)?.client === client) {
        this.liveThreads.delete(key)
      }
    }

    const init = await client.initialize({ timeoutMs: 15_000 })
    const caps = init?.agentCapabilities || {}
    let res = null
    let acpSessionId = threadMeta?.acpSessionId || null
    let resumedNative = false

    if (acpSessionId && (caps.sessionCapabilities?.resume || caps.session_capabilities?.resume)) {
      try {
        res = await client.sessionResume({ sessionId: acpSessionId, cwd })
        resumedNative = true
      } catch {}
    }
    if (!res && acpSessionId && (caps.loadSession || caps.load_session)) {
      try {
        const loaded = await client.sessionLoad({ sessionId: acpSessionId, cwd, replayMode: 'suppress' })
        res = loaded.result
        resumedNative = true
      } catch {}
    }
    if (!res) {
      res = await client.sessionNew({ cwd })
      acpSessionId = res?.sessionId || null
    }

    const catalog = normalizeSessionCatalog(res, binding.catalogByEngine?.[preset.id] || {})
    binding.catalogByEngine = { ...(binding.catalogByEngine || {}), [preset.id]: catalog }
    if (binding.activeEngine === preset.id) {
      Object.assign(binding, catalog)
    }

    binding.engineThreads = {
      ...(binding.engineThreads || {}),
      [preset.id]: {
        ...(threadMeta || {}),
        acpSessionId,
        lastSyncedCount: resumedNative ? (threadMeta?.lastSyncedCount || 0) : 0,
        generation: (threadMeta?.generation || 0) + (resumedNative ? 0 : 1),
        state: 'idle',
        updatedAt: Date.now(),
      },
    }

    live = { client, acpSessionId, presetId: preset.id }
    this.liveThreads.set(key, live)
    return live
  }

  /**
   * Core `LlmAdapter.stream(options)` generator executed by DSH's own `ReactLoopAgent`.
   */
  async *_streamAdapterCall(options) {
    const presetId = presetIdFromProvider(options?.provider)
    const sessionId = String(options?.sessionId || '')
    const binding = sessionId ? this.sharedBindings.get(sessionId) : null

    // 1. Auxiliary calls (`purpose` present, e.g. title/compaction) MUST NEVER touch external ACP threads!
    if (options?.purpose) {
      const nativeSel = binding?.savedNativeModel || this.hostServices.agentDefaultModel?.currentSelection?.()
      if (nativeSel && this.hostServices.llm && !String(nativeSel.provider || '').startsWith(ACP_PROVIDER_PREFIX)) {
        for await (const chunk of this.hostServices.llm.stream({
          ...options,
          provider: nativeSel.provider,
          model: nativeSel.model,
          ...(nativeSel.reasoningEffort ? { reasoningEffort: nativeSel.reasoningEffort } : { reasoningEffort: undefined }),
        })) {
          yield chunk
        }
        return
      }
      // Minimal safe fallback if no native model is configured
      const txt = binding?.title || 'Shared Conversation'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: txt }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: txt } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }

    const preset = this.acpBridge.listPresets().find((p) => p.id === presetId && p.installed)
    if (!preset) {
      throw Object.assign(new Error(`ACP engine "${presetId}" is not installed`), { code: 'NO_ADAPTER' })
    }

    const liveAgent = this.hostServices.agents?.get?.(sessionId) || null
    const session = liveAgent?.session || this.hostServices.sessions?.get?.(sessionId) || null
    const cwd = session?.header?.cwd || binding?.cwd || process.cwd()

    const activeBinding = binding || {
      sessionId,
      shared: true,
      activeEngine: preset.id,
      presetId: preset.id,
      family: preset.family,
      engineLabel: preset.label,
      cwd,
      engineThreads: {},
      catalogByEngine: {},
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    if (!binding && sessionId) this.sharedBindings.set(sessionId, activeBinding)

    const live = await this._ensureThread({
      sessionId,
      preset,
      cwd,
      binding: activeBinding,
      liveAgent,
      signal: options?.signal,
    })

    // Sync selected model / effort to ACP thread if requested
    const cat = activeBinding.catalogByEngine?.[preset.id] || {}
    if (options?.model && options.model !== cat.currentBaseModel && options.model !== cat.currentModelId) {
      try {
        if (cat.hasConfigModel) {
          await live.client.sessionSetConfigOption({ sessionId: live.acpSessionId, configId: 'model', value: options.model })
          cat.currentBaseModel = options.model
        } else {
          await live.client.sessionSetModel({ sessionId: live.acpSessionId, modelId: options.model })
        }
        cat.currentModelId = options.model
      } catch {}
    }
    if (options?.reasoningEffort && cat.hasConfigEffort && options.reasoningEffort !== cat.currentThoughtLevel) {
      try {
        await live.client.sessionSetConfigOption({
          sessionId: live.acpSessionId,
          configId: cat.effortConfigId || 'thought_level',
          value: options.reasoningEffort,
        })
        cat.currentThoughtLevel = options.reasoningEffort
      } catch {}
    }

    // Build delta handoff from canonical V4 messages supplied by DSH ReactLoopAgent
    const allTurns = extractMessagesForDelta(options?.messages)
    const lastTurn = allTurns[allTurns.length - 1]
    const currentPrompt = lastTurn?.role === 'user' ? lastTurn.text : ''
    const priorTurns = lastTurn?.role === 'user' ? allTurns.slice(0, -1) : allTurns
    const threadMeta = activeBinding.engineThreads[preset.id]
    const syncedCount = Math.min(threadMeta?.lastSyncedCount || 0, priorTurns.length)
    const deltaTurns = priorTurns.slice(syncedCount)

    let promptBody = currentPrompt || 'Continue.'
    let sentDelta = false
    const reqId = randomUUID()
    if (deltaTurns.length > 0 && threadMeta?.state !== 'unknown') {
      const deltaText = buildSummaryContext(deltaTurns, {
        engineLabel: 'prior engine turns in this shared conversation',
        title: activeBinding.title,
      })
      if (deltaText) {
        promptBody = `${deltaText}\n\n---\n\n${promptBody}`
        sentDelta = true
        threadMeta.state = 'unknown'
        threadMeta.pendingRequestId = reqId
        threadMeta.lastDigestHash = hashHandoffDigest(deltaText)
        threadMeta.updatedAt = Date.now()
        this._persist()
      }
    }

    // Async push-queue turning ACP `session/update` callbacks into a clean `StreamChunk` AsyncIterable
    const chunkQueue = []
    let wakeResolver = null
    let finished = false
    let promptError = null
    let openBlock = null
    let nextBlockIndex = 0
    let stopReason = 'end_turn'

    const pushChunk = (chunk) => {
      chunkQueue.push(chunk)
      if (wakeResolver) {
        const w = wakeResolver
        wakeResolver = null
        w()
      }
    }

    const closeOpen = () => {
      if (!openBlock) return
      const ob = openBlock
      openBlock = null
      const block = ob.type === 'reasoning'
        ? { type: 'reasoning', text: ob.text }
        : { type: 'text', text: ob.text }
      pushChunk({ type: 'block-end', index: ob.index, block })
    }

    const emitDelta = (blockType, text) => {
      if (!text) return
      if (openBlock && openBlock.type !== blockType) closeOpen()
      if (!openBlock) {
        const idx = nextBlockIndex++
        openBlock = { index: idx, type: blockType, text: '' }
        pushChunk({ type: 'block-start', index: idx, blockType })
      }
      openBlock.text += text
      pushChunk({
        type: blockType === 'reasoning' ? 'reasoning-delta' : 'text-delta',
        index: openBlock.index,
        text,
      })
    }

    const prevOnUpdate = live.client.onUpdate
    live.client.onUpdate = (params) => {
      const upd = params?.update || params
      if (!upd || typeof upd !== 'object') return
      const kind = upd.sessionUpdate
      if (kind === 'agent_thought_chunk' && upd.content?.text) {
        emitDelta('reasoning', upd.content.text)
      } else if (kind === 'agent_message_chunk' && upd.content?.text) {
        emitDelta('text', upd.content.text)
      } else if (kind === 'tool_call_update' && (upd.status === 'completed' || upd.status === 'failed')) {
        // Record ACP-executed tools as concise reasoning audit (NEVER as unexecuted tool-call blocks!)
        const label = upd.title || upd.kind || upd.toolCallId || 'tool'
        emitDelta('reasoning', `\n[ACP Tool · ${label}: ${upd.status}]\n`)
      } else if (kind === 'config_option_update' && Array.isArray(upd.configOptions)) {
        const nextCat = normalizeSessionCatalog({ configOptions: upd.configOptions }, activeBinding.catalogByEngine?.[preset.id] || {})
        activeBinding.catalogByEngine[preset.id] = nextCat
        if (activeBinding.activeEngine === preset.id) Object.assign(activeBinding, nextCat)
        this._persist()
        this.acpBridge._notify('binding', this.getSharedBinding(sessionId))
      }
    }

    const onAbort = () => {
      try { live.client.sessionCancel({ sessionId: live.acpSessionId }) } catch {}
    }
    if (options?.signal) {
      if (options.signal.aborted) onAbort()
      else options.signal.addEventListener('abort', onAbort, { once: true })
    }

    const promptPromise = live.client.sessionPrompt({
      sessionId: live.acpSessionId,
      prompt: [{ type: 'text', text: promptBody }],
    }).then((res) => {
      stopReason = res?.stopReason || 'end_turn'
    }).catch((err) => {
      promptError = err
    }).finally(() => {
      finished = true
      live.client.onUpdate = prevOnUpdate
      options?.signal?.removeEventListener?.('abort', onAbort)
      closeOpen()
      if (wakeResolver) {
        const w = wakeResolver
        wakeResolver = null
        w()
      }
    })

    while (!finished || chunkQueue.length > 0) {
      if (chunkQueue.length > 0) {
        yield chunkQueue.shift()
      } else if (!finished) {
        await new Promise((resolve) => { wakeResolver = resolve })
      }
    }
    await promptPromise

    if (promptError) {
      activeBinding.status = 'error'
      activeBinding.error = String(promptError?.message ?? promptError)
      this._persist()
      this.acpBridge._notify('binding', this.getSharedBinding(sessionId))
      throw promptError
    }

    if (sentDelta) {
      threadMeta.state = 'confirmed'
      threadMeta.pendingRequestId = null
    }
    // User + assistant turn now synced in this engine's native thread
    threadMeta.lastSyncedCount = priorTurns.length + 2
    threadMeta.updatedAt = Date.now()
    activeBinding.status = 'ready'
    activeBinding.error = null
    activeBinding.updatedAt = Date.now()
    this._persist()
    this.acpBridge._notify('binding', this.getSharedBinding(sessionId))

    const cancelled = Boolean(options?.signal?.aborted || stopReason === 'cancelled')
    yield { type: 'finish', reason: { kind: cancelled ? 'aborted' : 'stop' } }
  }

  /**
   * Atomic in-place engine switch on an ordinary host-owned DSH session (`session-*`).
   * Strictly verifies idle status, non-subagent, empty inbox, and NEVER mutates global default model.
   */
  async switchSessionEngine({ sessionId, targetEngine, modelId, reasoningEffort } = {}) {
    const cfg = this.configStore.load()
    if (cfg.experimentalInPlaceSwitch === false) {
      throw Object.assign(new Error('实验性原地热切已关闭，请使用「带上下文分叉」或在设置中开启'), { statusCode: 403, code: 'inplace_disabled' })
    }
    if (!sessionId || sessionId.startsWith('fleet-acp-')) {
      throw Object.assign(new Error('独立 ACP 会话请使用「带上下文分叉」切换引擎'), { statusCode: 400, code: 'not_host_session' })
    }

    const agent = this.hostServices.agents?.get?.(sessionId)
    if (!agent) {
      throw Object.assign(new Error('当前会话尚未激活为宿主对话，请先发送消息或使用分叉'), { statusCode: 404, code: 'agent_not_live' })
    }
    if (agent.session?.header?.origin === 'subagent') {
      throw Object.assign(new Error('子 Agent 会话不支持原地切换引擎'), { statusCode: 409, code: 'subagent_owned' })
    }
    if (agent.status !== 'idle') {
      throw Object.assign(new Error('当前轮次仍在运行，请等待空闲后再切换引擎'), { statusCode: 409, code: 'agent_busy' })
    }
    if (Array.isArray(agent.inbox?.nextTurn) && agent.inbox.nextTurn.length > 0) {
      throw Object.assign(new Error('队列中存在待发送消息，请先清空或完成后再切换'), { statusCode: 409, code: 'inbox_pending' })
    }

    let binding = this.sharedBindings.get(sessionId)
    const currentSel = agent.model?.current?.() || null

    if (!binding) {
      binding = {
        sessionId,
        shared: true,
        activeEngine: 'dsh-native',
        presetId: 'dsh-native',
        family: 'dsh',
        engineLabel: 'DSH 原生',
        cwd: agent.session?.header?.cwd || process.cwd(),
        savedNativeModel: currentSel && !String(currentSel.provider || '').startsWith(ACP_PROVIDER_PREFIX)
          ? { ...currentSel }
          : null,
        engineThreads: {},
        catalogByEngine: {},
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      this.sharedBindings.set(sessionId, binding)
    } else if (!binding.savedNativeModel && currentSel && !String(currentSel.provider || '').startsWith(ACP_PROVIDER_PREFIX)) {
      binding.savedNativeModel = { ...currentSel }
    }

    // Switch BACK to DSH Native
    if (!targetEngine || targetEngine === 'dsh-native' || targetEngine === 'dsh') {
      const restore = binding.savedNativeModel || this.hostServices.agentDefaultModel?.currentSelection?.()
      if (!restore?.provider || !restore?.model) {
        throw Object.assign(new Error('未找到可恢复的 DSH 原生默认模型'), { statusCode: 400 })
      }
      // Session-only model/selection append — NEVER calls agentDefaultModel.saveSelection()!
      agent.model.select({
        provider: restore.provider,
        model: restore.model,
        ...(restore.reasoningEffort ? { reasoningEffort: restore.reasoningEffort } : {}),
      })
      binding.activeEngine = 'dsh-native'
      binding.presetId = 'dsh-native'
      binding.family = 'dsh'
      binding.engineLabel = 'DSH 原生'
      binding.status = 'ready'
      binding.error = null
      binding.updatedAt = Date.now()
      this._persist()
      const snap = this.getSharedBinding(sessionId)
      this.acpBridge._notify('binding', snap)
      return snap
    }

    // Switch TO ACP Engine
    const preset = this.acpBridge.listPresets().find((p) => p.id === targetEngine && p.installed)
    if (!preset) {
      throw Object.assign(new Error(`目标 ACP 引擎未安装：${targetEngine}`), { statusCode: 400 })
    }

    this.refreshAdapterRoutes()
    const live = await this._ensureThread({
      sessionId,
      preset,
      cwd: binding.cwd,
      binding,
      liveAgent: agent,
    })

    const cat = binding.catalogByEngine?.[preset.id] || {}
    const selectedModel = modelId || cat.currentBaseModel || cat.currentModelId || preset.id
    const baseEntry = (cat.baseModels || []).find((b) => b.id === selectedModel)
    const selectedEffort = reasoningEffort
      || (baseEntry?.efforts?.some((e) => e.id === cat.currentThoughtLevel) ? cat.currentThoughtLevel : baseEntry?.defaultEffort)

    const nextSelection = {
      provider: providerForPreset(preset.id),
      model: selectedModel,
      ...(selectedEffort ? { reasoningEffort: selectedEffort } : {}),
    }

    // Validate through host LlmRuntime before committing to session
    if (this.hostServices.llm?.resolveCallConfig) {
      await this.hostServices.llm.resolveCallConfig(nextSelection)
    }

    // Session-scoped model selection ONLY — global default untouched!
    agent.model.select(nextSelection)

    binding.activeEngine = preset.id
    binding.presetId = preset.id
    binding.family = preset.family
    binding.engineLabel = preset.label
    binding.acpSessionId = live.acpSessionId
    Object.assign(binding, cat)
    binding.currentModelId = selectedModel
    if (selectedEffort) binding.currentThoughtLevel = selectedEffort
    binding.status = 'ready'
    binding.error = null
    binding.updatedAt = Date.now()

    this._persist()
    const snap = this.getSharedBinding(sessionId)
    this.acpBridge._notify('binding', snap)
    return snap
  }

  async setSharedModel(sessionId, modelId, reasoningEffort) {
    const binding = this.sharedBindings.get(sessionId)
    if (!binding || binding.activeEngine === 'dsh-native') {
      throw Object.assign(new Error(`No active shared ACP engine on session ${sessionId}`), { statusCode: 404 })
    }
    return this.switchSessionEngine({
      sessionId,
      targetEngine: binding.activeEngine,
      modelId,
      reasoningEffort,
    })
  }

  async setSharedMode(sessionId, modeId) {
    const binding = this.sharedBindings.get(sessionId)
    if (!binding || binding.activeEngine === 'dsh-native') {
      throw Object.assign(new Error(`No active shared ACP engine on session ${sessionId}`), { statusCode: 404 })
    }
    const preset = this.acpBridge.listPresets().find((p) => p.id === binding.activeEngine && p.installed)
    if (!preset) throw new Error(`Preset unavailable: ${binding.activeEngine}`)
    const live = await this._ensureThread({ sessionId, preset, cwd: binding.cwd, binding })
    try {
      await live.client.sessionSetMode({ sessionId: live.acpSessionId, modeId })
    } catch {
      await live.client.sessionSetConfigOption({ sessionId: live.acpSessionId, configId: 'mode', value: modeId })
    }
    binding.currentModeId = modeId
    if (binding.catalogByEngine?.[preset.id]) binding.catalogByEngine[preset.id].currentModeId = modeId
    binding.updatedAt = Date.now()
    this._persist()
    const snap = this.getSharedBinding(sessionId)
    this.acpBridge._notify('binding', snap)
    return snap
  }

  async disposeAll() {
    for (const live of this.liveThreads.values()) {
      try { await live.client?.close() } catch {}
    }
    this.liveThreads.clear()
  }
}
