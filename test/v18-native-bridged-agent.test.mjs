import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { FleetBridgedAgent } from '../lib/bridge/fleet-bridged-agent.js'
import { SessionEventMirror } from '../lib/bridge/session-event-mirror.js'
import { validateRequest } from '../lib/fleet/actions.js'
import {
  attachDshWorkspaceSync,
  bindingSessionId,
  createBindingStore,
} from '../lib/bridge/dsh-workspace-sync.js'
import { appendAcpFrame, getPersistedAcpSession, recordAcpSession } from '../lib/fleet/acp-history.js'
import { PaneNameStore } from '../lib/fleet/session-brief.js'

const flushMicrotasks = async (rounds = 10) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

const waitUntil = async (predicate, timeoutMs = 1500) => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitUntil timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function createMockHost() {
  const listeners = new Map()
  const dispatched = []
  const sessionsMap = new Map()
  const workspacesMap = new Map()
  const agentsStore = new Map()
  const llmAdapters = new Map()
  const approvalRequests = []
  let approvalHandler = async () => 'allowed-once'

  const emit = (name, ...args) => {
    dispatched.push({ name, args })
    const set = listeners.get(name)
    if (!set) return
    for (const fn of [...set]) fn(...args)
  }

  const ctx = {
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(fn)
      return () => { listeners.get(name)?.delete(fn) }
    },
    emit,
    events: {
      dispatch(type, args) {
        if (type !== 'emit') return []
        const hasCarrier = typeof args[0] !== 'string'
        const name = hasCarrier ? args[1] : args[0]
        const payload = hasCarrier ? args.slice(2) : args.slice(1)
        dispatched.push({ name, carrier: hasCarrier ? args[0] : null, args: payload })
        const set = listeners.get(name)
        if (!set) return []
        return [...set].map((fn) => (...callArgs) => {
          const callPayload = typeof callArgs[0] !== 'string' ? callArgs.slice(2) : callArgs.slice(1)
          return fn(...callPayload)
        })
      },
    },
    inject(deps, cb) {
      const scope = {}
      for (const dep of deps) {
        if (dep === 'workspaceRegistry') scope.workspaceRegistry = workspaceRegistry
        else if (dep === 'sessions') scope.sessions = sessions
        else if (dep === 'agents') scope.agents = agents
        else if (dep === 'llm') scope.llm = llm
        else if (dep === 'approval') scope.approval = approval
        else if (dep === 'attachments') scope.attachments = attachments
      }
      if (Object.keys(scope).length === deps.length) {
        return cb(scope)
      }
      return () => {}
    },
  }

  const makeSession = (id, meta = {}) => {
    const events = []
    const session = {
      id,
      header: { version: 4, id, cwd: meta.cwd, createdAt: Date.now(), isSeeded: false },
      meta,
      get seq() { return events.length },
      snapshotEvents() { return [...events] },
      append(type, data, opts) {
        const seq = events.length
        const event = { type, seq, time: Date.now(), data, ...(opts?.surfaceOp ? { surfaceOp: opts.surfaceOp } : {}) }
        events.push(event)
        emit('session/event', session, event)
        return seq
      },
    }
    return session
  }

  const sessions = {
    get(id) { return sessionsMap.get(id) },
    create(id, opts = {}) {
      if (sessionsMap.has(id)) return sessionsMap.get(id)
      const s = makeSession(id, opts.meta ?? {})
      sessionsMap.set(id, s)
      return s
    },
    list() { return [...sessionsMap.values()] },
  }

  const workspaceRegistry = {
    archivedSessionIds: [],
    list() { return [...workspacesMap.values()] },
    create(wsPath, title) {
      const existing = [...workspacesMap.values()].find((w) => w.path === wsPath)
      if (existing) return existing
      const id = `ws-${workspacesMap.size + 1}`
      const ws = {
        id,
        path: wsPath,
        title: title || path.basename(wsPath),
        sessionIds: [],
        attachSession(sid) {
          if (!ws.sessionIds.includes(sid)) ws.sessionIds.push(sid)
        },
        detachSession(sid) {
          ws.sessionIds = ws.sessionIds.filter((s) => s !== sid)
        },
      }
      workspacesMap.set(id, ws)
      return ws
    },
    archiveSession(sid) {
      if (!this.archivedSessionIds.includes(sid)) this.archivedSessionIds.push(sid)
    },
    unarchiveSession(sid) {
      this.archivedSessionIds = this.archivedSessionIds.filter((s) => s !== sid)
    },
    delete(id) {
      return workspacesMap.delete(id)
    },
  }

  const agents = {
    store: agentsStore,
    get(id) { return agentsStore.get(id)?.agent },
    list() { return [...agentsStore.values()].map((e) => e.agent) },
    register(agent) {
      if (agent.id !== agent.session.id) {
        throw new Error(`agent id "${agent.id}" does not match session id "${agent.session.id}"`)
      }
      if (agentsStore.has(agent.id)) {
        throw new Error(`agent "${agent.id}" is already registered`)
      }
      const carrier = { __carrierFor: agent.id }
      agentsStore.set(agent.id, { id: agent.id, agent, carrier })
      emit('agent/created', { agent, source: 'startup' })
      return () => {
        if (agentsStore.get(agent.id)?.agent === agent) {
          agentsStore.delete(agent.id)
          emit('agent/disposed', { agent })
        }
      }
    },
  }

  const llm = {
    listProviders() {
      return [...llmAdapters.entries()].map(([id, entry]) => entry.adapter.providerInfo(id))
    },
    registerAdapter(providers, adapter) {
      for (const p of providers) {
        if (llmAdapters.has(p)) throw new Error(`DUPLICATE_ADAPTER:${p}`)
      }
      for (const p of providers) {
        llmAdapters.set(p, { adapter })
      }
      return () => {
        for (const p of providers) {
          if (llmAdapters.get(p)?.adapter === adapter) llmAdapters.delete(p)
        }
      }
    },
    async listModels(provider) {
      return await llmAdapters.get(provider).adapter.listModels(provider)
    },
    async resolveModelInfo(provider, model) {
      return await llmAdapters.get(provider).adapter.resolveModel(provider, model)
    },
  }

  const approval = {
    setHandler(fn) { approvalHandler = fn },
    async request(req) {
      approvalRequests.push(req)
      return await approvalHandler(req)
    },
  }

  const storedImages = new Map()
  const storedFiles = new Map()
  const attachments = {
    putImage(id, { data, mediaType = 'image/png', name = 'shot.png', hostPath = `/tmp/${id}.png` }) {
      storedImages.set(id, { data: Buffer.from(data), ref: { attachmentId: id, mediaType, bytes: data.length, width: 100, height: 100, name }, hostPath })
    },
    putFile(id, { text = '', name = 'notes.txt', hostPath = `/tmp/${id}.txt` }) {
      const buf = Buffer.from(text, 'utf8')
      storedFiles.set(id, { data: buf, ref: { attachmentId: id, name, bytes: buf.length }, hostPath })
    },
    async readImage(ref) {
      const entry = storedImages.get(ref.attachmentId)
      if (!entry) throw new Error('missing image')
      return { ref: entry.ref, data: new Uint8Array(entry.data) }
    },
    imageHostPath(ref) {
      return storedImages.get(ref.attachmentId)?.hostPath
    },
    fileHostPath(ref) {
      return storedFiles.get(ref.attachmentId)?.hostPath
    },
    async *readFileStream(ref) {
      const entry = storedFiles.get(ref.attachmentId)
      if (!entry) throw new Error('missing file')
      yield new Uint8Array(entry.data)
    },
  }

  ctx.sessions = sessions
  ctx.agents = agents
  ctx.llm = llm
  ctx.approval = approval
  ctx.attachments = attachments
  ctx.workspaceRegistry = workspaceRegistry

  return {
    ctx,
    sessions,
    sessionsMap,
    workspaceRegistry,
    workspacesMap,
    agents,
    agentsStore,
    llm,
    llmAdapters,
    approval,
    approvalRequests,
    attachments,
    dispatched,
  }
}

describe('V18 Native Bridged Agent & SessionEventMirror', () => {
  it('implements full DSH 0.2.2-rc.5 Agent contract, inbox, runMaintenance, and carrier-scoped agent/status', async () => {
    const host = createMockHost()
    const session = host.sessions.create('fleet-acp-opencode-1', { cwd: '/tmp/proj' })
    const actCalls = []
    const streamListeners = new Set()
    const acp = {
      list: () => [{ id: 'opencode-1', status: 'idle', running: true }],
      onStreamEvent: (fn) => { streamListeners.add(fn); return () => streamListeners.delete(fn) },
      async act(req) { actCalls.push(req); return { ok: true } },
    }
    const mirror = new SessionEventMirror({ ctx: host.ctx, sessions: host.sessions, agents: host.agents, acp })
    const binding = { sessionId: session.id, runtime: 'acp', paneId: 'opencode-1', cwd: '/tmp/proj', agentKind: 'opencode', running: true }
    await mirror.ensureSessionMirrored({ session, binding, title: 'OpenCode Task' })

    const agent = new FleetBridgedAgent({
      ctx: host.ctx,
      session,
      binding,
      acp,
      eventMirror: mirror,
      agents: host.agents,
    })
    const unregister = host.agents.register(agent)
    mirror.attachAgent(session.id, agent)

    assert.equal(agent.id, session.id)
    assert.equal(host.agents.get(session.id), agent)
    assert.equal(agent.status, 'idle')
    assert.equal(agent.options.provider, 'acp-opencode')
    assert.equal(typeof agent.model.current, 'function')
    assert.equal(typeof agent.model.select, 'function')
    assert.equal(typeof agent.send, 'function')
    assert.equal(typeof agent.followup, 'function')
    assert.equal(typeof agent.steer, 'function')
    assert.equal(typeof agent.inject, 'function')
    assert.equal(typeof agent.cancel, 'function')
    assert.equal(typeof agent.whenIdle, 'function')
    assert.equal(typeof agent.runMaintenance, 'function')

    // Inbox CRUD
    agent.inject({ id: 'm1', role: 'user', content: [{ type: 'text', text: 'ctx-1' }], source: { kind: 'user' } })
    assert.equal(agent.inbox.nextStep.length, 1)
    assert.equal(agent.inbox.replace('m1', { id: 'm1', role: 'user', content: [{ type: 'text', text: 'ctx-2' }], source: { kind: 'user' } }), true)
    assert.equal(agent.inbox.nextStep[0].content[0].text, 'ctx-2')
    assert.equal(agent.inbox.remove('m1'), true)
    assert.equal(agent.inbox.nextStep.length, 0)
    agent.inbox.append('next-turn', { id: 'm2', role: 'user', content: [{ type: 'text', text: 'later' }], source: { kind: 'user' } })
    agent.inbox.prepend('next-turn', { id: 'm0', role: 'user', content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } })
    assert.deepEqual(agent.inbox.nextTurn.map((m) => m.id), ['m0', 'm2'])
    agent.inbox.clear()
    assert.equal(agent.inbox.nextTurn.length, 0)

    // runMaintenance while idle
    const maint = await agent.runMaintenance(async (sig) => {
      assert.equal(sig.aborted, false)
      return 'maint-ok'
    })
    assert.equal(maint, 'maint-ok')

    // followup transitions status synchronously to running & emits agent/status with scope carrier
    const statuses = []
    host.ctx.on('agent/status', ({ agent: a, status }) => {
      if (a.id === agent.id) statuses.push(status)
    })
    agent.followup({ id: 'u1', role: 'user', content: [{ type: 'text', text: 'Hello ACP' }], source: { kind: 'user' } })
    assert.equal(agent.status, 'running')
    assert.throws(() => agent.runMaintenance(async () => {}), /busy/)

    await flushMicrotasks()
    assert.equal(actCalls.length, 1)
    assert.equal(actCalls[0].verb, 'prompt')
    assert.equal(actCalls[0].text, 'Hello ACP')
    assert.equal('id' in actCalls[0], false)
    assert.doesNotThrow(() => validateRequest(actCalls[0]))

    // Inbox consumption MUST append a matching dequeue splice so DSH client inbox projection clears immediately
    const splices = session.snapshotEvents().filter((e) => e.type === 'agent/inbox/spliced')
    const lastTwo = splices.slice(-2)
    assert.equal(lastTwo.length, 2)
    assert.equal(lastTwo[0].data.inserted.length, 1)
    assert.equal(lastTwo[1].data.removedCount, 1)
    assert.equal(lastTwo[1].data.inserted.length, 0)

    // Complete turn via stream event -> transitions back to idle and resolves whenIdle()
    const idlePromise = agent.whenIdle()
    for (const fn of streamListeners) {
      fn({ type: 'text-delta', sessionId: 'opencode-1', timestamp: Date.now(), data: { text: 'Hi back!' } })
      fn({ type: 'turn-end', sessionId: 'opencode-1', timestamp: Date.now(), data: { stopReason: 'end_turn' } })
    }
    await idlePromise
    assert.equal(agent.status, 'idle')
    assert.deepEqual(statuses, ['running', 'idle'])
    const statusDispatch = host.dispatched.find((d) => d.name === 'agent/status')
    assert.equal(statusDispatch.carrier?.__carrierFor, session.id)

    unregister()
    agent.dispose()
    mirror.dispose()
  })

  it('extracts image & file attachments via ctx.attachments and auto-resumes offline ACP before prompting', async () => {
    const host = createMockHost()
    host.attachments.putImage('img-1', { data: Buffer.from([0x89, 0x50, 0x4e, 0x47]), mediaType: 'image/png', name: 'ui.png', hostPath: '/tmp/ui.png' })
    host.attachments.putFile('file-1', { text: 'const x = 42\n', name: 'demo.js', hostPath: '/tmp/demo.js' })

    const session = host.sessions.create('fleet-acp-gemini-off', { cwd: '/tmp/repo' })
    const callOrder = []
    let online = false
    const acp = {
      list: () => (online ? [{ id: 'gemini-off', status: 'idle', running: true }] : []),
      async resumeSession(id, opts) {
        callOrder.push({ op: 'resume', id, cwd: opts.cwd })
        online = true
        return { ok: true, resumed: true, session: { id } }
      },
      async act(req) {
        callOrder.push({ op: 'act', req })
        return { ok: true }
      },
    }

    const mirror = new SessionEventMirror({ ctx: host.ctx, sessions: host.sessions, agents: host.agents, acp })
    const binding = { sessionId: session.id, runtime: 'acp', paneId: 'gemini-off', cwd: '/tmp/repo', agentKind: 'gemini', running: false, status: 'stopped' }
    await mirror.ensureSessionMirrored({ session, binding, title: 'Gemini Offline' })

    const agent = new FleetBridgedAgent({
      ctx: host.ctx,
      session,
      binding,
      acp,
      eventMirror: mirror,
      agents: host.agents,
      attachments: host.attachments,
    })
    host.agents.register(agent)
    mirror.attachAgent(session.id, agent)

    agent.followup({
      id: 'u-mm',
      role: 'user',
      content: [
        { type: 'text', text: 'Inspect screenshot and file' },
        { type: 'image', attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 4, width: 100, height: 100, name: 'ui.png' } },
        { type: 'file', attachment: { attachmentId: 'file-1', name: 'demo.js', bytes: 13 } },
      ],
      source: { kind: 'user', rpcId: 'rpc-42' },
    })

    await flushMicrotasks(20)
    assert.equal(callOrder.length, 2)
    assert.equal(callOrder[0].op, 'resume')
    assert.equal(callOrder[0].id, 'gemini-off')
    assert.equal(callOrder[1].op, 'act')
    assert.equal(callOrder[1].req.text, 'Inspect screenshot and file')
    assert.equal(callOrder[1].req.attachments.length, 2)
    assert.equal(callOrder[1].req.attachments[0].kind, 'image')
    assert.equal(callOrder[1].req.attachments[0].base64, Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'))
    assert.equal(callOrder[1].req.attachments[0].mimeType, 'image/png')
    assert.equal(callOrder[1].req.attachments[1].kind, 'file')
    assert.equal(callOrder[1].req.attachments[1].uri, 'file:///tmp/demo.js')
    assert.equal(callOrder[1].req.attachments[1].text, 'const x = 42\n')

    // User message preserves rpcId for DSH prompt retry dedup
    const userEv = session.snapshotEvents().find((e) => e.type === 'user/message')
    assert.equal(userEv.data.source.rpcId, 'rpc-42')

    agent.dispose()
    mirror.dispose()
  })

  it('cancels ACP turns via cancel/interrupt and cancels Herdr panes strictly with ctrl+c (plus-separated)', async () => {
    const host = createMockHost()

    // 1. ACP cancel
    const acpSession = host.sessions.create('fleet-acp-c1', { cwd: '/tmp/a' })
    const acpActs = []
    const acp = {
      list: () => [{ id: 'c1', status: 'idle', running: true }],
      async act(req) { acpActs.push(req); return { ok: true } },
    }
    const acpMirror = new SessionEventMirror({ ctx: host.ctx, sessions: host.sessions, agents: host.agents, acp })
    await acpMirror.ensureSessionMirrored({ session: acpSession, binding: { sessionId: acpSession.id, runtime: 'acp', paneId: 'c1', cwd: '/tmp/a' } })
    const acpAgent = new FleetBridgedAgent({
      ctx: host.ctx,
      session: acpSession,
      binding: { sessionId: acpSession.id, runtime: 'acp', paneId: 'c1', cwd: '/tmp/a' },
      acp,
      eventMirror: acpMirror,
    })
    acpAgent.followup({ id: 'u1', role: 'user', content: [{ type: 'text', text: 'Long task' }], source: { kind: 'user' } })
    await flushMicrotasks()
    acpAgent.cancel({ kind: 'user' })
    await flushMicrotasks()
    assert.equal(acpAgent.status, 'idle')
    assert.equal(acpActs.some((c) => c.verb === 'cancel' || c.verb === 'interrupt'), true)
    assert.equal(acpSession.snapshotEvents().some((e) => e.type === 'turn/end' && e.data.reason.kind === 'aborted'), true)

    // 2. Herdr cancel MUST use plus-separated 'ctrl+c'
    const herdrSession = host.sessions.create('fleet-herdr-w1-p1', { cwd: '/tmp/b' })
    const sentKeys = []
    const herdr = {
      async prompt() { await new Promise(() => {}) },
      async sendKey(paneId, key) { sentKeys.push({ paneId, key }) },
    }
    const herdrAgent = new FleetBridgedAgent({
      ctx: host.ctx,
      session: herdrSession,
      binding: { sessionId: herdrSession.id, runtime: 'herdr', paneId: 'w1:p1', cwd: '/tmp/b', agentKind: 'claude' },
      herdr,
    })
    herdrAgent.followup({ id: 'u2', role: 'user', content: [{ type: 'text', text: 'Run build' }], source: { kind: 'user' } })
    await flushMicrotasks()
    herdrAgent.cancel({ kind: 'user' })
    await flushMicrotasks()
    assert.deepEqual(sentKeys, [{ paneId: 'w1:p1', key: 'ctrl+c' }])
    assert.equal(herdrAgent.status, 'idle')

    acpAgent.dispose()
    herdrAgent.dispose()
    acpMirror.dispose()
  })

  it('bridges ACP permission requests to ctx.approval.request and prevents double-answering when resolved in Fleet UI', async () => {
    const host = createMockHost()
    const session = host.sessions.create('fleet-acp-perm1', { cwd: '/tmp/p' })
    const responded = []
    const streamListeners = new Set()
    const acp = {
      onStreamEvent: (fn) => { streamListeners.add(fn); return () => streamListeners.delete(fn) },
      async respondPermission(id, payload) { responded.push({ id, ...payload }); return { ok: true } },
    }

    const mirror = new SessionEventMirror({ ctx: host.ctx, sessions: host.sessions, agents: host.agents, acp })
    const binding = { sessionId: session.id, runtime: 'acp', paneId: 'perm1', cwd: '/tmp/p' }
    await mirror.ensureSessionMirrored({ session, binding })
    const agent = new FleetBridgedAgent({
      ctx: host.ctx,
      session,
      binding,
      acp,
      eventMirror: mirror,
      approval: host.approval,
    })
    host.agents.register(agent)
    mirror.attachAgent(session.id, agent)

    // Case A: approved natively in DSH -> forwarded as allow_once
    host.approval.setHandler(async () => 'allowed-once')
    for (const fn of streamListeners) {
      fn({
        type: 'permission-request',
        sessionId: 'perm1',
        data: { requestId: 'req-1', toolName: 'bash', callId: 'call-1', reason: 'Run npm test' },
      })
    }
    await flushMicrotasks(12)
    assert.equal(host.approvalRequests.length, 1)
    assert.equal(host.approvalRequests[0].toolName, 'bash')
    assert.deepEqual(responded, [{ id: 'perm1', requestId: 'req-1', decision: 'allow_once' }])

    // Case B: Fleet UI resolves req-2 while DSH native approval dialog is still open -> ZERO duplicate respondPermission
    let resolvePendingApproval
    host.approval.setHandler(async (req) => new Promise((resolve) => {
      resolvePendingApproval = resolve
      req.signal?.addEventListener('abort', () => resolve('cancelled'), { once: true })
    }))
    const bridgePromise = agent.handleAcpPermissionRequest({ requestId: 'req-2', toolName: 'write_file', reason: 'Edit README' })
    await flushMicrotasks()
    agent.markPermissionResolved('req-2')
    resolvePendingApproval?.('allowed-once')
    await bridgePromise
    assert.equal(responded.length, 1)

    agent.dispose()
    mirror.dispose()
  })

  it('mirrors live ACP stream events into valid DSH v4 events and monotone assistant-stream frames without duplicating local prompts', async () => {
    const host = createMockHost()
    const session = host.sessions.create('fleet-acp-live1', { cwd: '/tmp/live' })
    const streamListeners = new Set()
    const acp = {
      onStreamEvent: (fn) => { streamListeners.add(fn); return () => streamListeners.delete(fn) },
      async act() { return { ok: true } },
    }
    const mirror = new SessionEventMirror({ ctx: host.ctx, sessions: host.sessions, agents: host.agents, acp })
    const binding = { sessionId: session.id, runtime: 'acp', paneId: 'live1', cwd: '/tmp/live', agentKind: 'opencode', running: true }
    await mirror.ensureSessionMirrored({ session, binding, title: 'Live Stream' })

    const agent = new FleetBridgedAgent({ ctx: host.ctx, session, binding, acp, eventMirror: mirror, agents: host.agents })
    host.agents.register(agent)
    mirror.attachAgent(session.id, agent)

    const streamFrames = []
    host.ctx.on('agent/assistant-stream', ({ frame }) => streamFrames.push(frame))

    // User sends prompt locally (reuses placeholder turn 0!)
    await mirror.recordLocalUserPrompt(session.id, {
      id: 'user-local-1',
      role: 'user',
      content: [{ type: 'text', text: 'Summarize repo' }],
      source: { kind: 'user' },
    })

    const emitAcp = async (ev) => {
      for (const fn of streamListeners) fn({ sessionId: 'live1', timestamp: 1_760_000_000_000, ...ev })
      await flushMicrotasks()
    }

    // Echo of same user prompt should be deduplicated
    await emitAcp({ type: 'user-message', data: { id: 'echo-1', text: 'Summarize repo' } })
    await emitAcp({ type: 'reasoning-delta', data: { text: 'Checking files...' } })
    await emitAcp({ type: 'text-delta', data: { text: 'Reading package.json. ' } })
    await emitAcp({ type: 'tool-call', data: { callId: 'tc-1', name: 'read_file', arguments: { path: 'package.json' } } })
    await emitAcp({ type: 'tool-result', data: { callId: 'tc-1', name: 'read_file', text: '{"name":"dsh-fleet"}', isError: false } })
    await emitAcp({ type: 'text-delta', data: { text: 'Done!' } })
    await emitAcp({ type: 'turn-end', data: { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 45 } } })

    // Verify monotone dense revisions on agent/assistant-stream frames
    assert.ok(streamFrames.length >= 8)
    assert.equal(streamFrames[0].type, 'start')
    assert.equal(streamFrames.at(-1).type, 'end')
    assert.equal(streamFrames.at(-1).outcome.kind, 'committed')
    assert.equal(streamFrames.at(-1).outcome.eventType, 'assistant/message')
    for (let i = 0; i < streamFrames.length; i += 1) {
      assert.equal(streamFrames[i].revision, i + 1, `frame ${i} revision must be strictly monotone`)
    }

    // Verify committed DSH v4 session events
    const events = session.snapshotEvents()
    assert.equal(events.filter((e) => e.type === 'user/message').length, 1, 'local prompt echo must not duplicate')
    const toolCallEv = events.find((e) => e.type === 'tool/call')
    assert.equal(toolCallEv.data.callId, 'tc-1')
    assert.equal(toolCallEv.data.name, 'read_file')

    const toolResultEv = events.find((e) => e.type === 'tool/result')
    assert.equal(toolResultEv.surfaceOp, 'append')
    assert.equal(toolResultEv.data.message.role, 'tool')
    assert.equal(toolResultEv.data.message.toolCallId, 'tc-1')
    assert.equal(toolResultEv.data.message.source.kind, 'tool')
    assert.equal(toolResultEv.data.message.source.callId, 'tc-1')

    const assistantEv = events.find((e) => e.type === 'assistant/message')
    assert.equal(assistantEv.surfaceOp, 'append')
    assert.equal(assistantEv.data.message.role, 'assistant')
    assert.equal(assistantEv.data.message.source.kind, 'model')
    assert.equal(assistantEv.data.message.source.provider, 'acp-opencode')
    assert.equal(assistantEv.data.usage.inputTokens, 120)
    assert.equal(assistantEv.data.usage.outputTokens, 45)
    assert.ok(assistantEv.data.message.content.some((b) => b.type === 'reasoning' && b.text === 'Checking files...'))
    assert.ok(assistantEv.data.message.content.some((b) => b.type === 'text' && b.text === 'Done!'))
    assert.ok(events.some((e) => e.type === 'step/end'))
    assert.ok(events.some((e) => e.type === 'turn/end' && e.data.reason.kind === 'completed'))

    agent.dispose()
    mirror.dispose()
  })

  it('preserves blankBit without fake turn/end for empty shells, backfills legacy empty fleet-* sessions, and avoids duplicates across restarts', async (t) => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'v18-mirror-wm-'))
    t.after(() => fsp.rm(tmpDir, { recursive: true, force: true }))
    const historyDir = path.join(tmpDir, 'acp-history')
    const bindingStore = createBindingStore({ bindingsPath: path.join(tmpDir, 'bindings.json') })
    const host = createMockHost()

    // 1. Brand-new 0-message session -> ONLY turn/start { turn: 0 }, session/title, model/selection (ZERO turn/end!)
    const emptySession = host.sessions.create('fleet-acp-fresh', { cwd: tmpDir })
    const emptyBinding = await bindingStore.set({
      sessionId: emptySession.id,
      runtime: 'acp',
      paneId: 'fresh',
      cwd: tmpDir,
      agentKind: 'opencode',
    })
    const mirror1 = new SessionEventMirror({
      ctx: host.ctx,
      sessions: host.sessions,
      bindingStore,
      historyDir,
    })
    await mirror1.ensureSessionMirrored({ session: emptySession, binding: emptyBinding, title: 'Fresh Chat' })
    const emptyEvents = emptySession.snapshotEvents()
    assert.equal(emptyEvents.some((e) => e.type === 'turn/start' && e.data.turn === 0), true)
    assert.equal(emptyEvents.some((e) => e.type === 'turn/end'), false, 'must NEVER emit fake turn/end on empty shell')
    assert.equal(emptyEvents.some((e) => e.type === 'session/title'), true)
    assert.equal(emptyEvents.some((e) => e.type === 'model/selection'), true)

    // 2. Legacy empty placeholder session (already has turn/start { turn: 0 } + session/title, 0 messages) + real ACP JSONL history -> backfills cleanly!
    const legacySession = host.sessions.create('fleet-acp-legacy', { cwd: tmpDir })
    legacySession.append('turn/start', { turn: 0 })
    legacySession.append('session/title', { title: 'Legacy ACP', messageSeqs: [], source: { kind: 'user' } })
    recordAcpSession({ id: 'legacy', name: 'Legacy ACP', cwd: tmpDir, agentKind: 'opencode' }, { historyDir })
    appendAcpFrame('legacy', { id: 'f1', kind: 'user', role: 'user', text: 'What is 2+2?', at: 1000 }, { historyDir })
    appendAcpFrame('legacy', { id: 'f2', kind: 'text', role: 'assistant', text: '4', at: 2000 }, { historyDir })
    const legacyBinding = await bindingStore.set({
      sessionId: legacySession.id,
      runtime: 'acp',
      paneId: 'legacy',
      cwd: tmpDir,
      agentKind: 'opencode',
    })
    const res1 = await mirror1.ensureSessionMirrored({ session: legacySession, binding: legacyBinding, title: 'Legacy ACP' })
    assert.equal(res1.mirroredCount, 2)
    const countAfterFirst = legacySession.snapshotEvents().length
    assert.equal(legacySession.snapshotEvents().filter((e) => e.type === 'user/message').length, 1)
    assert.equal(legacySession.snapshotEvents().filter((e) => e.type === 'assistant/message').length, 1)

    // Persisted mirrorWatermark exists in bindingStore
    const persistedBinding = await bindingStore.get(legacySession.id)
    assert.equal(persistedBinding.mirrorWatermark.lastFrameId, 'f2')
    mirror1.dispose()

    // 3. Simulated process restart with fresh SessionEventMirror + reloaded bindingStore -> ZERO duplicates!
    const reloadedStore = createBindingStore({ bindingsPath: path.join(tmpDir, 'bindings.json') })
    const mirror2 = new SessionEventMirror({
      ctx: host.ctx,
      sessions: host.sessions,
      bindingStore: reloadedStore,
      historyDir,
    })
    const res2 = await mirror2.ensureSessionMirrored({ session: legacySession, binding: await reloadedStore.get(legacySession.id), title: 'Legacy ACP' })
    assert.equal(res2.mirroredCount, 0)
    assert.equal(legacySession.snapshotEvents().length, countAfterFirst)
    mirror2.dispose()
  })

  it('incrementally mirrors Herdr transcripts via readFrames cursor without polling loops', async (t) => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'v18-herdr-mirror-'))
    t.after(() => fsp.rm(tmpDir, { recursive: true, force: true }))
    const bindingStore = createBindingStore({ bindingsPath: path.join(tmpDir, 'bindings.json') })
    const host = createMockHost()
    const session = host.sessions.create('fleet-herdr-w1-p9', { cwd: tmpDir })
    const binding = await bindingStore.set({
      sessionId: session.id,
      runtime: 'herdr',
      paneId: 'w1:p9',
      cwd: tmpDir,
      agentKind: 'claude',
    })

    const readCalls = []
    let phase = 1
    const fakeTranscripts = {
      supportsKind: () => true,
      async readFrames(opts) {
        readCalls.push(opts)
        if (phase === 1) {
          return {
            status: 'ok',
            frames: [
              { id: 'h1', kind: 'text', role: 'user', text: 'Fix bug', at: 1000 },
              { id: 'h2', kind: 'reasoning', text: 'Analyzing stack trace', at: 1100 },
              { id: 'h3', kind: 'work', summary: 'Read', rows: [{ verb: 'Read', object: 'index.js', outcome: 'ok', ms: 12 }], at: 1200 },
              { id: 'h4', kind: 'final', text: 'Fixed the bug.', reason: 'completed', at: 1500 },
            ],
            cursor: { start: 'c0', end: 'cursor-v1' },
          }
        }
        return {
          status: 'ok',
          frames: [
            { id: 'h5', kind: 'text', role: 'user', text: 'Add test', at: 2000 },
            { id: 'h6', kind: 'text', role: 'assistant', text: 'Added test.', at: 2200 },
          ],
          cursor: { start: 'cursor-v1', end: 'cursor-v2' },
        }
      },
    }

    const mirror = new SessionEventMirror({
      ctx: host.ctx,
      sessions: host.sessions,
      bindingStore,
      transcripts: fakeTranscripts,
    })

    await mirror.ensureSessionMirrored({ session, binding, title: 'Claude Pane' })
    assert.equal(readCalls.length, 1)
    assert.equal(readCalls[0].after, undefined)
    assert.equal(session.snapshotEvents().filter((e) => e.type === 'user/message').length, 1)
    assert.equal(session.snapshotEvents().filter((e) => e.type === 'tool/call').length, 1)
    assert.equal(session.snapshotEvents().filter((e) => e.type === 'tool/result').length, 1)
    assert.equal(session.snapshotEvents().filter((e) => e.type === 'assistant/message').length, 1)

    // Trigger incremental sync on pane activity
    phase = 2
    await mirror.syncHerdrSession(session.id, { session, binding })
    assert.equal(readCalls.length, 2)
    assert.equal(readCalls[1].after, 'cursor-v1')
    assert.equal(session.snapshotEvents().filter((e) => e.type === 'user/message').length, 2)
    assert.equal(session.snapshotEvents().filter((e) => e.type === 'assistant/message').length, 2)
    assert.equal((await bindingStore.get(session.id)).mirrorWatermark.transcriptCursor, 'cursor-v2')

    mirror.dispose()
  })

  it('wires attachDshWorkspaceSync end-to-end: registers agents + LLM adapter, syncs reverse session/title renames, and disposes cleanly', async (t) => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'v18-sync-e2e-'))
    t.after(() => fsp.rm(tmpDir, { recursive: true, force: true }))
    const repoDir = path.join(tmpDir, 'my-project')
    await fsp.mkdir(repoDir, { recursive: true })
    const historyDir = path.join(tmpDir, 'acp-history')
    const paneNameStore = new PaneNameStore({ configPath: path.join(tmpDir, 'pane-names.json') })
    const host = createMockHost()

    let panes = [
      { id: 'w1:p1', cwd: repoDir, status: 'idle', agentKind: 'claude', title: 'Claude Initial', lastActivityAt: Date.now() },
    ]
    let acpSessions = [
      { id: 'opencode-xyz', cwd: repoDir, status: 'idle', running: true, agentKind: 'opencode', title: 'OpenCode Initial', lastActivityAt: Date.now() },
    ]

    const sync = attachDshWorkspaceSync(host.ctx, {
      panes: () => panes,
      acpSessions: () => acpSessions,
      paneNameStore,
      bindingsPath: path.join(tmpDir, 'bindings.json'),
      prefsPath: path.join(tmpDir, 'prefs.json'),
      historyDir,
      autoStart: false,
      home: tmpDir,
    })

    const summary = await sync.reconcile({ force: true })
    assert.equal(summary.ok, true)
    assert.equal(summary.syncedSessions, 2)

    const herdrSid = bindingSessionId('herdr', 'w1:p1')
    const acpSid = bindingSessionId('acp', 'opencode-xyz')

    // Both bridged agents registered in ctx.agents and LLM providers registered in ctx.llm
    assert.ok(host.agents.get(herdrSid))
    assert.ok(host.agents.get(acpSid))
    assert.deepEqual(host.llm.listProviders().map((p) => p.id), ['acp-claude', 'acp-codex', 'acp-opencode', 'acp-dsh', 'acp-custom', 'fleet-herdr'])

    // Both sessions have initial model/selection matching their provider route
    const herdrSel = host.sessions.get(herdrSid).snapshotEvents().find((e) => e.type === 'model/selection')
    assert.equal(herdrSel.data.provider, 'fleet-herdr')
    assert.equal(herdrSel.data.model, 'herdr/claude')

    const acpSel = host.sessions.get(acpSid).snapshotEvents().find((e) => e.type === 'model/selection')
    assert.equal(acpSel.data.provider, 'acp-opencode')

    // Reverse session/title rename sync -> Herdr paneNameStore & ACP acp-history
    host.sessions.get(herdrSid).append('session/title', { title: 'Renamed Herdr', messageSeqs: [], source: { kind: 'user' } })
    host.sessions.get(acpSid).append('session/title', { title: 'Renamed OpenCode', messageSeqs: [], source: { kind: 'user' } })
    await waitUntil(() => paneNameStore.get('w1:p1') === 'Renamed Herdr' && getPersistedAcpSession('opencode-xyz', { historyDir })?.title === 'Renamed OpenCode')

    assert.equal(paneNameStore.get('w1:p1'), 'Renamed Herdr')
    const persistedAcp = getPersistedAcpSession('opencode-xyz', { historyDir })
    assert.equal(persistedAcp?.title, 'Renamed OpenCode')

    // Clean disposal unregisters all agents and LLM routes
    sync.dispose()
    assert.equal(host.agents.list().length, 0)
    assert.equal(host.llm.listProviders().length, 0)
  })

  it('covers spawnSession registration, keepInbox cancel, cancel->interrupt fallback, resume->start fallback, and fleetService.onChange Herdr mirroring', async (t) => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'v18-edge-cases-'))
    t.after(() => fsp.rm(tmpDir, { recursive: true, force: true }))
    const repoDir = path.join(tmpDir, 'edge-repo')
    await fsp.mkdir(repoDir, { recursive: true })
    const host = createMockHost()

    // 1. ACP resumeSession fails -> falls back to acp.start; cancel throws invalid-request -> falls back to interrupt; keepInbox preserves queue
    const actVerbs = []
    let startCalls = 0
    const acpMock = {
      list: () => (startCalls > 0 ? [{ id: 'fallback-1', status: 'idle', running: true }] : []),
      async resumeSession() { return { ok: false, reason: 'session-not-found' } },
      async start(opts) {
        startCalls += 1
        return { id: opts.id || 'fallback-1', cwd: opts.cwd, agentKind: 'opencode', running: true }
      },
      async act(req) {
        actVerbs.push(req.verb)
        if (req.verb === 'cancel') {
          const err = new Error('unsupported')
          err.reason = 'invalid-request'
          throw err
        }
        return { ok: true }
      },
    }

    const fleetChangeListeners = new Set()
    const fleetService = {
      onChange: (fn) => { fleetChangeListeners.add(fn); return () => fleetChangeListeners.delete(fn) },
      async act() { return { ok: true } },
    }
    let herdrSyncCalls = 0
    const fakeTranscripts = {
      supportsKind: () => true,
      async readFrames() {
        herdrSyncCalls += 1
        return {
          status: 'ok',
          frames: [{ id: `hf-${herdrSyncCalls}`, kind: 'text', role: 'assistant', text: `Update ${herdrSyncCalls}`, at: Date.now() }],
          cursor: { start: 's', end: `c-${herdrSyncCalls}` },
        }
      },
    }

    const sync = attachDshWorkspaceSync(host.ctx, {
      panes: () => [{ id: 'w2:p2', cwd: repoDir, status: 'working', revision: 1, agentKind: 'codex', lastActivityAt: Date.now() }],
      acpSessions: () => [],
      acp: acpMock,
      fleetService,
      transcripts: fakeTranscripts,
      bindingsPath: path.join(tmpDir, 'bindings.json'),
      prefsPath: path.join(tmpDir, 'prefs.json'),
      autoStart: false,
      home: tmpDir,
    })

    // Reconcile registers Herdr agent, then fleetService.onChange triggers incremental Herdr sync without polling
    await sync.reconcile({ force: true })
    const initialCalls = herdrSyncCalls
    for (const fn of fleetChangeListeners) {
      fn({ panes: [{ id: 'w2:p2', cwd: repoDir, status: 'working', revision: 2, outputAt: Date.now(), agentKind: 'codex' }] })
    }
    await flushMicrotasks(10)
    assert.equal(herdrSyncCalls, initialCalls + 1)

    // spawnSession creates + registers FleetBridgedAgent + seeds model/selection immediately
    const spawned = await sync.spawnSession({ engine: 'acp', workspacePath: repoDir, agentKind: 'opencode', title: 'Spawned ACP' })
    assert.equal(spawned.ok, true)
    const spawnedAgent = host.agents.get(spawned.sessionId)
    assert.ok(spawnedAgent)
    assert.equal(spawnedAgent.model.current().provider, 'acp-opencode')

    // Force offline binding to test resume -> start fallback
    spawnedAgent.updateBinding({ running: false, status: 'stopped' })
    startCalls = 0
    spawnedAgent.followup({ id: 'p-1', role: 'user', content: [{ type: 'text', text: 'First prompt' }], source: { kind: 'user' } })
    await waitUntil(() => actVerbs.length >= 1)
    assert.equal(startCalls, 1)
    assert.equal(actVerbs[0], 'prompt')

    // Queue a pending item and cancel with keepInbox: true -> pending item survives & cancel falls back to interrupt
    spawnedAgent.inbox.append('next-turn', { id: 'p-kept', role: 'user', content: [{ type: 'text', text: 'Keep me' }], source: { kind: 'user' } })
    spawnedAgent.cancel({ kind: 'user' }, { keepInbox: true })
    await waitUntil(() => actVerbs.length >= 3)
    assert.deepEqual(spawnedAgent.inbox.nextTurn.map((m) => m.id), ['p-kept'])
    assert.deepEqual(actVerbs.slice(1), ['cancel', 'interrupt'])

    sync.dispose()
  })

  it('handles Cordis strict-inject throws, callable-thenable agents.register, and multi-agent registration without errors', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v18-cordis-'))
    const repoDir = path.join(tmpDir, 'repo')
    fs.mkdirSync(repoDir, { recursive: true })

    const baseHost = createMockHost()
    let awaitedCount = 0
    const strictAgents = {
      get: (id) => baseHost.agents.get(id),
      list: () => baseHost.agents.list(),
      carrier: (agent) => baseHost.agents.carrier(agent),
      register(agent) {
        const unregister = baseHost.agents.register(agent)
        const promise = Promise.resolve().then(() => {
          awaitedCount += 1
          return unregister
        })
        // Mimic Cordis `effect(async function* ...)` callable thenable
        const wrapper = () => unregister()
        wrapper.then = (...args) => promise.then(...args)
        wrapper.catch = (...args) => promise.catch(...args)
        wrapper.finally = (...args) => promise.finally(...args)
        return wrapper
      },
    }

    const serviceMap = {
      workspaceRegistry: baseHost.workspaceRegistry,
      sessions: baseHost.sessions,
      agents: strictAgents,
      llm: baseHost.llm,
    }
    const makeStrictScope = (allowed) => new Proxy(baseHost.ctx, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && prop in serviceMap) {
          if (!allowed.has(prop)) throw new Error(`cannot get property "${prop}" without inject`)
          return serviceMap[prop]
        }
        if (prop === 'inject') {
          return (deps, cb) => {
            const list = Array.isArray(deps) ? deps : []
            if (list.every((dep) => dep in serviceMap)) {
              return cb(makeStrictScope(new Set([...allowed, ...list])))
            }
            return () => {}
          }
        }
        if (typeof prop === 'string' && !allowed.has(prop)) {
          throw new Error(`cannot get property "${prop}" without inject`)
        }
        return Reflect.get(target, prop, receiver)
      },
    })
    const strictCtx = makeStrictScope(new Set(['inject', 'on', 'emit', 'events', 'logger', 'extend', 'plugin', 'root']))

    const sync = attachDshWorkspaceSync(strictCtx, {
      panes: () => [
        { id: 'w1:p1', cwd: repoDir, status: 'idle', agentKind: 'claude', lastActivityAt: Date.now() },
        { id: 'w1:p2', cwd: repoDir, status: 'idle', agentKind: 'codex', lastActivityAt: Date.now() },
      ],
      acpSessions: () => [
        { id: 'opencode-cordis', cwd: repoDir, status: 'idle', running: true, agentKind: 'opencode', lastActivityAt: Date.now() },
      ],
      bindingsPath: path.join(tmpDir, 'bindings.json'),
      prefsPath: path.join(tmpDir, 'prefs.json'),
      autoStart: false,
      home: tmpDir,
    })

    const res = await sync.reconcile({ force: true })
    assert.equal(res.ok, true)
    assert.equal(awaitedCount, 3)
    const stats = sync.getStats()
    assert.equal(stats.bridgedAgents, 3)
    assert.equal(stats.lastRegisterError, null)
    assert.equal(stats.hostAgentsAttached, true)
    assert.equal(stats.hostLlmAttached, true)

    sync.dispose()
  })

  it('does NOT duplicate live-streamed ACP turns when syncAcpHistory runs on subsequent reconcile', async () => {
    const host = createMockHost()
    const session = host.sessions.create('fleet-acp-dedup-1', { cwd: '/tmp/repo' })
    const streamListeners = new Set()
    const persistedFrames = []
    const acp = {
      onStreamEvent(fn) { streamListeners.add(fn); return () => streamListeners.delete(fn) },
      getSessionFrames() { return [...persistedFrames] },
      list: () => [{ id: 'dedup-1', status: 'idle', running: true }],
      async act(req) {
        persistedFrames.push({ id: 'acp-f-user-1', kind: 'user', role: 'user', text: req.text, at: Date.now() })
        return { ok: true }
      },
    }

    const mirror = new SessionEventMirror({ ctx: host.ctx, sessions: host.sessions, agents: host.agents, acp })
    const binding = { sessionId: session.id, runtime: 'acp', paneId: 'dedup-1', cwd: '/tmp/repo', agentKind: 'opencode', running: true }
    await mirror.ensureSessionMirrored({ session, binding, title: 'OpenCode Dedup' })
    const agent = new FleetBridgedAgent({ ctx: host.ctx, session, binding, acp, eventMirror: mirror, agents: host.agents })
    host.agents.register(agent)
    mirror.attachAgent(session.id, agent)

    agent.followup({ id: 'u-dedup-1', role: 'user', content: [{ type: 'text', text: 'Ping' }], source: { kind: 'user' } })
    await flushMicrotasks(15)

    // Mid-turn reconcile MUST NOT duplicate while turn is open
    const midMirrored = await mirror.syncAcpHistory(session.id, { session, binding })
    assert.equal(midMirrored, 0)

    // Simulate AcpProvider persisting the assistant frame before turn-end
    persistedFrames.push({ id: 'acp-f-asst-1', kind: 'text', role: 'assistant', text: 'PONG_ONCE', at: Date.now() })
    for (const fn of streamListeners) {
      fn({ type: 'text-delta', sessionId: 'dedup-1', timestamp: Date.now(), data: { text: 'PONG_ONCE' } })
      fn({ type: 'turn-end', sessionId: 'dedup-1', timestamp: Date.now(), data: { stopReason: 'end_turn' } })
    }
    await flushMicrotasks(15)

    // Subsequent reconcile MUST see frame IDs already marked and append 0 duplicates
    const afterMirrored = await mirror.ensureSessionMirrored({ session, binding, title: 'OpenCode Dedup' })
    assert.equal(afterMirrored.mirroredCount, 0)
    const assistantMessages = session.snapshotEvents().filter((e) => e.type === 'assistant/message')
    assert.equal(assistantMessages.length, 1)

    agent.dispose()
    mirror.dispose()
  })
})
