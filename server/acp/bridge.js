/**
 * Native DSH Session <-> ACP Agent bridge (`fleet-acp-*` sessions ONLY).
 *
 * Guarantees:
 * - Zero writes for non-ACP / Herdr sessions.
 * - Durable persistence through `ctx.sessionPersistence` + `ctx.sessions` + `ctx.workspaceRegistry`.
 * - Registers live custom `Agent` into `ctx.agents` so DSH UI chat/tools/approvals/model-select work natively.
 * - Startup reconcile is strictly additive-only and lazy (never spawns idle subprocesses, never archives sessions).
 * - L1 (`session/resume`) -> L2 (`session/load(capture|suppress)`) -> L3 (`pendingContext` prepended to first user prompt).
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createBindingStore, fleetDataDir } from '../config.js'
import { AcpClient } from './client.js'
import { discoverPresets, probePreset } from './discovery.js'
import { buildSummaryContext, listHistory, parseTranscriptTurns } from './history.js'

function isAuthError(err) {
  const code = err?.code
  const msg = String(err?.message ?? err ?? '').toLowerCase()
  return code === -32000 || msg.includes('auth') || msg.includes('login') || msg.includes('api key') || msg.includes('unauthorized')
}

function normalizeModelsFromSessionResult(res) {
  const models = []
  let currentModelId = null

  if (res?.models?.availableModels && Array.isArray(res.models.availableModels)) {
    currentModelId = res.models.currentModelId || null
    for (const m of res.models.availableModels) {
      if (!m?.modelId) continue
      models.push({ id: String(m.modelId), name: String(m.name || m.modelId), description: m.description || '' })
    }
  } else if (Array.isArray(res?.configOptions)) {
    const opt = res.configOptions.find((c) => c?.category === 'model' || c?.id === 'model')
    if (opt) {
      currentModelId = opt.currentValue || null
      for (const v of opt.options || []) {
        const id = v?.value ?? v?.id
        if (!id) continue
        models.push({ id: String(id), name: String(v.name || v.label || id), description: v.description || '' })
      }
    }
  }

  return { models, currentModelId }
}

function normalizeModesFromSessionResult(res) {
  const modes = []
  let currentModeId = null
  if (res?.modes?.availableModes && Array.isArray(res.modes.availableModes)) {
    currentModeId = res.modes.currentModeId || null
    for (const m of res.modes.availableModes) {
      if (!m?.id) continue
      modes.push({ id: String(m.id), name: String(m.name || m.id), description: m.description || '' })
    }
  }
  return { modes, currentModeId }
}

function extractUserText(message) {
  if (!message) return ''
  if (typeof message === 'string') return message
  const content = Array.isArray(message.content) ? message.content : []
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim()
}

function createNoopInbox() {
  return {
    nextTurn: [],
    nextStep: [],
    clear() {},
    append() {},
    prepend() {},
    replace() { return false },
    remove() { return false },
    splice() { return [] },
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
  // Close dangling open user turn cleanly if transcript ended on a user prompt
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

    this.bindings = new Map()   // sessionId -> persisted binding record
    this.runtimes = new Map()   // sessionId -> { agent, session, client, writeHandle, detachSession, detachAgent, ... }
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

    // Additive-only: restore lazy live AcpAgent stubs for persisted fleet-acp-* sessions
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
        source: { kind: 'fallback' },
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
      currentModelId: null,
      modes: [],
      currentModeId: null,
      availableCommands: [],
      pendingContext: null,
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
    const all = await listHistory({ presets, includeAcpList: false, limit: 400 })
    const item = all.find((x) => x.key === key)
    if (!item) throw new Error(`History item not found: ${key}`)

    const targetCwd = cwd || item.cwd || process.cwd()
    const { ws, cwd: canonicalCwd } = await this._resolveWorkspaceAndCwd({ workspaceId, cwd: targetCwd })
    const turns = parseTranscriptTurns(item)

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
      importedFrom: { key: item.key, nativeSessionId: item.nativeSessionId, filePath: item.filePath },
      resumedVia: wantReadonly ? 'readonly' : 'pending',
      readonly: wantReadonly,
      status: wantReadonly ? 'readonly' : 'connecting',
      error: null,
      models: [],
      currentModelId: null,
      modes: [],
      currentModeId: null,
      availableCommands: [],
      pendingContext: null,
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
      ? parseTranscriptTurns({ family: binding.family, filePath: binding.importedFrom.filePath })
      : this._extractTurnsFromSession(rt?.session)

    if (fork) {
      const { ws, cwd } = await this._resolveWorkspaceAndCwd({ workspaceId: binding.workspaceId, cwd: binding.cwd })
      const childId = `fleet-acp-${randomUUID().slice(0, 12)}`
      const { session, writeHandle, detachSession } = await this._createNativeSession({
        sessionId: childId,
        cwd,
        ws,
        title: `${binding.engineLabel} · Fork`,
        seedTurns: turns,
        modelName: targetPreset.id,
      })
      const childBinding = {
        ...binding,
        sessionId: childId,
        presetId: targetPreset.id,
        family: targetPreset.family,
        engineLabel: targetPreset.label,
        acpSessionId: null,
        readonly: false,
        resumedVia: 'summary',
        status: 'connecting',
        error: null,
        pendingContext: buildSummaryContext(turns, { engineLabel: binding.engineLabel, family: binding.family }),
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

    // Upgrade in-place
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

  async setModel(sessionId, modelId) {
    const rt = this.runtimes.get(sessionId)
    const binding = this.bindings.get(sessionId)
    if (!rt || !binding) throw new Error(`Unknown ACP session: ${sessionId}`)
    if (binding.readonly) throw new Error('Read-only archive cannot switch models')
    await this._ensureConnected(rt)
    try {
      await rt.client.sessionSetModel({ sessionId: binding.acpSessionId, modelId })
    } catch {
      await rt.client.sessionSetConfigOption({ sessionId: binding.acpSessionId, configId: 'model', value: modelId })
    }
    binding.currentModelId = modelId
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
    await rt.client.sessionSetMode({ sessionId: binding.acpSessionId, modeId })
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
      let sessionRes = null
      let resumedVia = 'new'

      // L1: native session/resume
      if (nativeId && caps.sessionCapabilities?.resume) {
        try {
          sessionRes = await client.sessionResume({ sessionId: nativeId, cwd: binding.cwd })
          binding.acpSessionId = nativeId
          resumedVia = 'session/resume'
        } catch {}
      }

      // L2: native session/load (with strict replay isolation!)
      if (!sessionRes && nativeId && caps.loadSession) {
        try {
          const replayMode = (!suppressReplay && turns.length === 0) ? 'capture' : 'suppress'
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
        } catch {}
      }

      // L3: session/new + pendingContext summary prepended to the user's FIRST real prompt (zero synthetic turn!)
      if (!sessionRes) {
        sessionRes = await client.sessionNew({ cwd: binding.cwd })
        binding.acpSessionId = sessionRes?.sessionId || null
        resumedVia = turns.length > 0 ? 'summary' : 'new'
        if (turns.length > 0) {
          binding.pendingContext = buildSummaryContext(turns, {
            engineLabel: item?.engineLabel || binding.engineLabel,
            family: item?.family || binding.family,
            title: item?.title,
          })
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

  async _connectRuntime(rt, { mode = 'new' } = {}) {
    const { binding } = rt
    const preset = this.listPresets().find((p) => p.id === binding.presetId)
    if (!preset?.installed) throw new Error(`ACP engine "${binding.engineLabel}" is not installed`)
    const client = this._spawnClientForRuntime(rt, preset)
    await client.initialize()
    const res = mode === 'new'
      ? await client.sessionNew({ cwd: binding.cwd })
      : await client.sessionNew({ cwd: binding.cwd })
    binding.acpSessionId = res?.sessionId || null
    this._applySessionMetadata(binding, res)
    binding.status = 'ready'
    binding.error = null
    binding.updatedAt = Date.now()
  }

  _applySessionMetadata(binding, res) {
    if (!res || typeof res !== 'object') return
    const { models, currentModelId } = normalizeModelsFromSessionResult(res)
    if (models.length > 0) binding.models = models
    if (currentModelId) binding.currentModelId = currentModelId
    const { modes, currentModeId } = normalizeModesFromSessionResult(res)
    if (modes.length > 0) binding.modes = modes
    if (currentModeId) binding.currentModeId = currentModeId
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

    client.onUpdate = (params) => this._handleSessionUpdate(rt, params)
    client.onPermissionRequest = (params) => this._handlePermissionRequest(rt, params)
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
        // Quiet exit when idle -> stay clean 'idle' (zero noisy alert)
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
    await this._connectRuntime(rt, { mode: 'new' })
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
      const text = extractUserText(message)
      if (!text) return
      if (binding.readonly) {
        throw new Error('This imported conversation is read-only. Upgrade or fork to continue.')
      }
      void bridge._runPromptTurn(rt, message, text, emitStatus)
    }

    rt.agent = {
      id: binding.sessionId,
      session,
      ctx: bridge.ctx,
      options: { provider: 'acp', model: binding.currentModelId || binding.presetId },
      get status() { return rt.status },
      inbox: createNoopInbox(),
      model: {
        current() {
          return { provider: 'acp', model: binding.currentModelId || binding.presetId }
        },
        select(sel) {
          if (sel?.model) void bridge.setModel(binding.sessionId, sel.model).catch(() => {})
        },
      },
      followup(message) { enqueuePrompt(message) },
      steer(message) { enqueuePrompt(message) },
      send(message) { enqueuePrompt(message) },
      inject() {},
      cancel() {
        if (rt.activeTurn) {
          rt.activeTurn.cancelled = true
          try { rt.activeTurn.abort?.abort() } catch {}
        }
        if (rt.client?.alive && binding.acpSessionId) {
          rt.client.sessionCancel({ sessionId: binding.acpSessionId })
        }
      },
      whenIdle() {
        if (rt.status === 'idle') return Promise.resolve()
        return new Promise((resolve) => rt.idleResolvers.push(resolve))
      },
      async runMaintenance(task) {
        const ac = new AbortController()
        return task(ac.signal)
      },
    }

    return rt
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
        const text = extractUserText(ev.data)
        if (text) turns.push({ role: 'user', text })
      } else if (ev.type === 'assistant/message') {
        const blocks = ev.data?.message?.content || []
        const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim()
        if (text) turns.push({ role: 'assistant', text })
      }
    }
    return turns
  }

  async _runPromptTurn(rt, userMessage, rawText, emitStatus) {
    const { binding, session } = rt
    const turn = ++rt.turnNum
    const step = 1
    const attemptId = randomUUID()
    const abort = new AbortController()

    rt.activeTurn = {
      turn,
      step,
      attemptId,
      revision: 1,
      chunkIndex: 0,
      abort,
      cancelled: false,
      textBuf: '',
      reasoningBuf: '',
      activeBlockType: null,
      activeBlockIndex: -1,
      startedStream: false,
      toolCalls: new Map(), // acpToolCallId -> { name, args, seq, emittedResult }
    }

    emitStatus('running')
    session.append('turn/start', { turn })
    session.append('step/start', { turn, step })
    session.append('user/message', {
      id: userMessage?.id || randomUUID(),
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: rawText }],
    }, { surfaceOp: 'append' })

    let endReason = { kind: 'completed' }
    try {
      await this._ensureConnected(rt)

      // Prepend L3 pendingContext ONCE on the user's first real prompt (never sends a fake assistant turn!)
      let promptText = rawText
      if (binding.pendingContext) {
        promptText = `${binding.pendingContext}\n\n---\n\n${rawText}`
        binding.pendingContext = null
        this._persistBindings()
      }

      this._emitStreamStart(rt)
      const res = await rt.client.sessionPrompt({
        sessionId: binding.acpSessionId,
        prompt: [{ type: 'text', text: promptText }],
      })

      if (rt.activeTurn.cancelled || res?.stopReason === 'cancelled') {
        endReason = { kind: 'aborted', reason: { kind: 'user' } }
      }
      this._commitAssistantMessage(rt, endReason.kind === 'aborted')
    } catch (err) {
      binding.status = isAuthError(err) ? 'needs-auth' : 'disconnected'
      binding.error = String(err?.message ?? err)
      this._persistBindings()
      this._notify('binding', this.getBinding(binding.sessionId))

      if (rt.activeTurn.textBuf || rt.activeTurn.reasoningBuf) {
        this._commitAssistantMessage(rt, true)
      } else if (rt.activeTurn.startedStream) {
        this._emitStreamEnd(rt, { kind: 'abandoned' })
      }
      endReason = rt.activeTurn.cancelled
        ? { kind: 'aborted', reason: { kind: 'user' } }
        : { kind: 'error', error: { message: String(err?.message ?? err), code: 'ACP_ERROR' } }
    } finally {
      session.append('step/end', { turn, step })
      session.append('turn/end', { turn, reason: endReason })
      await this.hostServices.sessions?.flush(session).catch(() => {})
      rt.activeTurn = null
      emitStatus('idle')
    }
  }

  _emitStreamStart(rt) {
    const t = rt.activeTurn
    if (!t || t.startedStream) return
    t.startedStream = true
    try {
      this.ctx?.emit?.('agent/assistant-stream', {
        agent: rt.agent,
        frame: { type: 'start', attemptId: t.attemptId, revision: t.revision, turn: t.turn, step: t.step },
      })
    } catch {}
  }

  _emitStreamChunk(rt, blockType, deltaText) {
    const t = rt.activeTurn
    if (!t || !deltaText) return
    this._emitStreamStart(rt)
    const now = Date.now()
    if (t.activeBlockType !== blockType) {
      if (t.activeBlockType !== null) {
        try {
          this.ctx?.emit?.('agent/assistant-stream', {
            agent: rt.agent,
            frame: {
              type: 'chunk',
              attemptId: t.attemptId,
              revision: t.revision,
              index: t.chunkIndex++,
              time: now,
              chunk: { type: 'block-end', index: t.activeBlockIndex },
            },
          })
        } catch {}
      }
      t.activeBlockIndex += 1
      t.activeBlockType = blockType
      try {
        this.ctx?.emit?.('agent/assistant-stream', {
          agent: rt.agent,
          frame: {
            type: 'chunk',
            attemptId: t.attemptId,
            revision: t.revision,
            index: t.chunkIndex++,
            time: now,
            chunk: { type: 'block-start', index: t.activeBlockIndex, blockType },
          },
        })
      } catch {}
    }
    const chunkType = blockType === 'reasoning' ? 'reasoning-delta' : 'text-delta'
    try {
      this.ctx?.emit?.('agent/assistant-stream', {
        agent: rt.agent,
        frame: {
          type: 'chunk',
          attemptId: t.attemptId,
          revision: t.revision,
          index: t.chunkIndex++,
          time: now,
          chunk: { type: chunkType, index: t.activeBlockIndex, text: deltaText },
        },
      })
    } catch {}
  }

  _emitStreamEnd(rt, outcome) {
    const t = rt.activeTurn
    if (!t || !t.startedStream) return
    if (t.activeBlockType !== null) {
      try {
        this.ctx?.emit?.('agent/assistant-stream', {
          agent: rt.agent,
          frame: {
            type: 'chunk',
            attemptId: t.attemptId,
            revision: t.revision,
            index: t.chunkIndex++,
            time: Date.now(),
            chunk: { type: 'block-end', index: t.activeBlockIndex },
          },
        })
      } catch {}
      t.activeBlockType = null
    }
    try {
      this.ctx?.emit?.('agent/assistant-stream', {
        agent: rt.agent,
        frame: { type: 'end', attemptId: t.attemptId, revision: t.revision, index: t.chunkIndex, outcome },
      })
    } catch {}
  }

  _commitAssistantMessage(rt, interrupted = false) {
    const t = rt.activeTurn
    if (!t) return
    const content = []
    if (t.reasoningBuf) content.push({ type: 'reasoning', text: t.reasoningBuf })
    if (t.textBuf) content.push({ type: 'text', text: t.textBuf })
    if (content.length === 0) {
      this._emitStreamEnd(rt, { kind: 'abandoned' })
      return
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
      if (text) {
        t.textBuf += text
        this._emitStreamChunk(rt, 'text', text)
      }
      return
    }

    if (kind === 'agent_thought_chunk') {
      const text = upd.content?.text || ''
      if (text) {
        t.reasoningBuf += text
        this._emitStreamChunk(rt, 'reasoning', text)
      }
      return
    }

    if (kind === 'tool_call') {
      const callId = String(upd.toolCallId || randomUUID())
      const name = String(upd.title || upd.kind || 'tool')
      const argsStr = JSON.stringify(upd.rawInput ?? {})
      const ev = rt.session.append('tool/call', {
        turn: t.turn,
        step: t.step,
        callId,
        name,
        arguments: argsStr,
      })
      t.toolCalls.set(callId, { callId, name, seq: ev.seq, emittedResult: false })
      return
    }

    if (kind === 'tool_call_update') {
      const callId = String(upd.toolCallId || '')
      if (!callId) return
      let rec = t.toolCalls.get(callId)
      if (!rec) {
        const name = String(upd.title || upd.kind || 'tool')
        const ev = rt.session.append('tool/call', {
          turn: t.turn,
          step: t.step,
          callId,
          name,
          arguments: JSON.stringify(upd.rawInput ?? {}),
        })
        rec = { callId, name, seq: ev.seq, emittedResult: false }
        t.toolCalls.set(callId, rec)
      }
      if ((upd.status === 'completed' || upd.status === 'failed') && !rec.emittedResult) {
        rec.emittedResult = true
        const { text, diffs } = extractToolText(upd.content)
        const fallbackText = typeof upd.rawOutput === 'string'
          ? upd.rawOutput
          : upd.rawOutput !== undefined
            ? JSON.stringify(upd.rawOutput)
            : ''
        const body = text || fallbackText || (upd.status === 'failed' ? 'Tool failed' : 'Done')
        rt.session.append('tool/result', {
          turn: t.turn,
          step: t.step,
          message: {
            id: randomUUID(),
            role: 'tool',
            source: { kind: 'tool', callId },
            toolCallId: callId,
            content: [{ type: 'text', text: body }],
            isError: upd.status === 'failed',
          },
          ...(diffs.length > 0 ? { meta: { diffs } } : {}),
        }, { surfaceOp: 'append', sourceEventSeqs: [rec.seq] })
      }
    }
  }

  async _handlePermissionRequest(rt, params) {
    const options = Array.isArray(params?.options) ? params.options : []
    const allowOpt = options.find((o) => o.kind === 'allow_once' || o.kind === 'allow_always') || options[0]
    const rejectOpt = options.find((o) => o.kind === 'reject_once' || o.kind === 'reject_always') || options[options.length - 1]
    const toolName = String(params?.toolCall?.title || params?.toolCall?.kind || 'ACP Tool')
    const callId = params?.toolCall?.toolCallId ? String(params.toolCall.toolCallId) : undefined

    const approval = this.hostServices.approval
    if (approval && rt.activeTurn) {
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
