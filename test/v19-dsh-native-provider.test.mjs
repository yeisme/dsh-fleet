import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import {
  DshNativeProvider,
  analyzeDshSessionEvents,
  isFleetBridgedSessionId,
  safeProp,
} from '../lib/fleet/providers/dsh-native.js'
import { ProviderRegistry } from '../lib/fleet/providers/registry.js'
import { FleetService } from '../lib/fleet/service.js'

const STRICT_SERVICES = new Set([
  'sessions',
  'agents',
  'subagents',
  'agentTeams',
  'workspaceRegistry',
  'approval',
])

/**
 * Simulates DSH 0.2.2-rc.5 Cordis strict-inject context:
 * reading `ctx.<service>` directly without `ctx.inject([name], cb)` throws
 * `Error('cannot get property "<name>" without inject')`!
 */
function createStrictCordisCtx(services = {}) {
  const emitter = new EventEmitter()
  const injectedCalls = []

  const makeScope = (allowed = new Set()) => {
    const base = {
      logger: { info: () => {}, warn: () => {} },
      on(event, listener) {
        emitter.on(event, listener)
        return () => emitter.off(event, listener)
      },
      emit(event, ...args) {
        emitter.emit(event, ...args)
      },
      inject(deps, callback) {
        const depList = Array.isArray(deps) ? deps : []
        injectedCalls.push([...depList])
        const nextAllowed = new Set([...allowed, ...depList])
        const hasAll = depList.every((d) => services[d] !== undefined)
        if (!hasAll) return () => {}
        const cleanup = callback(makeScope(nextAllowed))
        return typeof cleanup === 'function' ? cleanup : () => {}
      },
    }

    return new Proxy(base, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && STRICT_SERVICES.has(prop)) {
          if (!allowed.has(prop)) {
            throw new Error(`cannot get property "${prop}" without inject`)
          }
          return services[prop]
        }
        return Reflect.get(target, prop, receiver)
      },
    })
  }

  return {
    ctx: makeScope(),
    emit: (event, ...args) => emitter.emit(event, ...args),
    injectedCalls,
    listenerCount: (event) => emitter.listenerCount(event),
  }
}

function makeMockSession({
  id,
  cwd = '/workspace/demo',
  origin = 'user',
  parentSessionId = null,
  rootSessionId = null,
  subagentPath = null,
  createdAt = 1_700_000_000_000,
  meta = {},
  events = [],
} = {}) {
  const log = [...events]
  return {
    id,
    header: {
      cwd,
      origin,
      ...(parentSessionId ? { parentSessionId } : {}),
      ...(rootSessionId ? { rootSessionId } : {}),
      ...(subagentPath ? { subagentPath } : {}),
      createdAt,
    },
    meta,
    get seq() { return log.length },
    snapshotEvents: () => [...log],
    append(type, data) {
      log.push({ type, data, time: Date.now() })
      return log.length
    },
  }
}

function makeMockAgent({
  session,
  status = 'idle',
  provider = 'deepseek',
  model = 'deepseek-reasoner',
} = {}) {
  const followups = []
  const cancels = []
  return {
    id: session.id,
    session,
    status,
    followups,
    cancels,
    model: {
      current: () => ({ provider, model }),
    },
    async followup(msg) {
      followups.push(msg)
      this.status = 'running'
    },
    async cancel(cause) {
      cancels.push(cause)
      this.status = 'idle'
    },
  }
}

describe('V19 DshNativeProvider — Cordis strict-inject safety & zero double-counting', () => {
  it('enforces Cordis strict-inject via safeProp + ctx.inject without ever throwing on direct access', () => {
    const now = 1_700_000_100_000
    const s1 = makeMockSession({
      id: 'native-alpha',
      cwd: '/repos/app',
      createdAt: now - 60_000,
      events: [
        { type: 'session/title', data: { title: 'Native Alpha' }, time: now - 50_000 },
        { type: 'user/message', data: { content: [{ type: 'text', text: 'Inspect API' }] }, time: now - 40_000 },
        { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'API looks clean.' }] } }, time: now - 30_000 },
      ],
    })
    const a1 = makeMockAgent({ session: s1, status: 'running' })

    // Only provide `sessions` and `agents` (omit optional `subagents`, `agentTeams`, `workspaceRegistry`, `approval`).
    const { ctx, injectedCalls } = createStrictCordisCtx({
      sessions: { list: () => [s1], get: (id) => (id === s1.id ? s1 : null) },
      agents: { list: () => [a1], get: (id) => (id === a1.id ? a1 : null) },
    })

    // Confirm our strict mock actually throws on direct access without inject.
    assert.throws(() => ctx.sessions, /cannot get property "sessions" without inject/)
    assert.equal(safeProp(ctx, 'sessions'), null)

    const provider = new DshNativeProvider({ ctx, now: () => now, debounceMs: 0 })
    try {
      assert.equal(provider.id, 'dsh-native')
      assert.equal(provider.kind, 'dsh-native')
      assert.equal(provider.idPrefix, 'dsh:')

      const requested = new Set(injectedCalls.flat())
      for (const name of ['sessions', 'agents', 'subagents', 'agentTeams', 'workspaceRegistry', 'approval']) {
        assert.equal(requested.has(name), true, `expected ctx.inject to request ${name}`)
      }

      const panes = provider.listPanes()
      assert.equal(panes.length, 1)
      assert.equal(panes[0].id, 'dsh:native-alpha')
      assert.equal(panes[0].sessionId, 'native-alpha')
      assert.equal(panes[0].runtime, 'dsh-native')
      assert.equal(panes[0].status, 'working')
      assert.equal(panes[0].title, 'Native Alpha')
      assert.equal(panes[0].agent.kind, 'dsh')
      assert.equal(panes[0].agent.provider, 'deepseek')
      assert.equal(panes[0].agent.model, 'deepseek-reasoner')
      assert.deepEqual(panes[0].capabilities, {
        prompt: true,
        cancel: true,
        interrupt: true,
        terminal: false,
        team: true,
      })
    } finally {
      provider.dispose()
    }
  })

  it('guarantees ZERO double counting of fleet-herdr-*, fleet-acp-*, fleet-*, and meta.fleetRuntime sessions', async () => {
    assert.equal(isFleetBridgedSessionId('fleet-herdr-w1-p1'), true)
    assert.equal(isFleetBridgedSessionId('fleet-acp-opencode-1'), true)
    assert.equal(isFleetBridgedSessionId('fleet-custom-9'), true)
    assert.equal(isFleetBridgedSessionId('dsh:fleet-herdr-w1-p1'), true)
    assert.equal(isFleetBridgedSessionId('native-001'), false)
    assert.equal(isFleetBridgedSessionId('dsh:native-001'), false)
    assert.equal(isFleetBridgedSessionId(''), false)
    assert.equal(isFleetBridgedSessionId(null), false)

    const now = 1_700_000_200_000
    const baseEvents = [
      { type: 'user/message', data: { content: [{ type: 'text', text: 'hello' }] }, time: now - 5_000 },
      { type: 'approval/asked', data: { id: 'ap-bridged', toolName: 'bash', reason: 'Run cmd?' }, time: now - 4_000 },
    ]
    const nativeSession = makeMockSession({ id: 'native-real-1', createdAt: now - 10_000, events: baseEvents })
    const bridgedHerdr = makeMockSession({ id: 'fleet-herdr-w1-p7', createdAt: now - 10_000, events: baseEvents })
    const bridgedAcp = makeMockSession({ id: 'fleet-acp-codex-3', createdAt: now - 10_000, events: baseEvents })
    const bridgedGeneric = makeMockSession({ id: 'fleet-other-1', createdAt: now - 10_000, events: baseEvents })
    const bridgedByMeta = makeMockSession({
      id: 'custom-uuid-999',
      meta: { fleetRuntime: 'acp' },
      createdAt: now - 10_000,
      events: baseEvents,
    })

    const allSessions = [nativeSession, bridgedHerdr, bridgedAcp, bridgedGeneric, bridgedByMeta]
    const allAgents = allSessions.map((s) => makeMockAgent({ session: s, status: 'running' }))

    const { ctx } = createStrictCordisCtx({
      sessions: {
        list: () => allSessions,
        get: (id) => allSessions.find((s) => s.id === id) ?? null,
      },
      agents: {
        list: () => allAgents,
        get: (id) => allAgents.find((a) => a.id === id) ?? null,
      },
    })

    const provider = new DshNativeProvider({ ctx, now: () => now, debounceMs: 0 })
    try {
      const panes = provider.listPanes()
      assert.equal(panes.length, 1, 'ONLY the real native session must be surfaced')
      assert.equal(panes[0].id, 'dsh:native-real-1')

      // Approvals, events, frames, and act must all ignore bridged sessions.
      const approvals = provider.listApprovals()
      assert.equal(approvals.length, 1)
      assert.equal(approvals[0].sessionId, 'native-real-1')
      assert.deepEqual(provider.getSessionEvents('fleet-herdr-w1-p7'), [])
      assert.deepEqual(provider.getSessionEvents('custom-uuid-999'), [])
      await assert.rejects(() => provider.act({ verb: 'prompt', pane: 'dsh:fleet-acp-codex-3', text: 'hi' }), /no native DSH session/i)
      await assert.rejects(() => provider.frames('dsh:fleet-herdr-w1-p7'), /no native DSH session/i)
    } finally {
      provider.dispose()
    }
  })

  it('bounds recent non-blank native sessions and filters blank shells & stale >24h history', () => {
    const now = 1_700_100_000_000
    const sessions = [
      // Blank shell (only turn/start, no live agent) -> excluded
      makeMockSession({
        id: 'blank-shell',
        createdAt: now - 1000,
        events: [{ type: 'turn/start', data: { turn: 0 }, time: now - 1000 }],
      }),
      // Stale session (> 24h old, no live agent) -> excluded
      makeMockSession({
        id: 'stale-old',
        createdAt: now - 30 * 3_600_000,
        events: [{ type: 'user/message', data: { content: [{ type: 'text', text: 'old prompt' }] }, time: now - 26 * 3_600_000 }],
      }),
    ]

    // 10 recent non-blank sessions
    for (let i = 0; i < 10; i += 1) {
      sessions.push(makeMockSession({
        id: `recent-${i}`,
        createdAt: now - (20 - i) * 60_000,
        events: [
          { type: 'user/message', data: { content: [{ type: 'text', text: `msg ${i}` }] }, time: now - (20 - i) * 60_000 },
          { type: 'turn/end', data: { turn: 0, reason: { kind: 'completed' } }, time: now - (19 - i) * 60_000 },
        ],
      }))
    }

    const { ctx } = createStrictCordisCtx({
      sessions: { list: () => sessions, get: (id) => sessions.find((s) => s.id === id) ?? null },
      agents: { list: () => [], get: () => null },
    })

    const provider = new DshNativeProvider({ ctx, now: () => now, maxRecentSessions: 5, debounceMs: 0 })
    try {
      const panes = provider.listPanes()
      assert.equal(panes.length, 5, 'non-live recent sessions must be capped at maxRecentSessions')
      assert.equal(panes.some((p) => p.sessionId === 'blank-shell'), false)
      assert.equal(panes.some((p) => p.sessionId === 'stale-old'), false)
      // Must retain newest 5 (`recent-9` down to `recent-5`)
      const ids = panes.map((p) => p.sessionId).sort()
      assert.deepEqual(ids, ['recent-5', 'recent-6', 'recent-7', 'recent-8', 'recent-9'])
    } finally {
      provider.dispose()
    }
  })
})

describe('V19 DshNativeProvider — Subagent tree, Agent Teams, approvals, metrics, act & Registry', () => {
  it('resolves subagent parent/child tree, workspace labels, and Agent Teams writeScopes', () => {
    const now = 1_700_000_500_000
    const leadSession = makeMockSession({
      id: 'sess-lead',
      cwd: '/repos/dsh-fleet',
      createdAt: now - 120_000,
      events: [
        { type: 'session/title', data: { title: 'V19 Lead' }, time: now - 115_000 },
        { type: 'team/mode', data: { enabled: true }, time: now - 110_000 },
        { type: 'user/message', data: { content: [{ type: 'text', text: 'Build V19' }] }, time: now - 100_000 },
      ],
    })
    const subSession = makeMockSession({
      id: 'sess-sub-1',
      cwd: '/repos/dsh-fleet',
      origin: 'subagent',
      parentSessionId: 'sess-lead',
      subagentPath: ['sess-lead', 'sess-sub-1'],
      createdAt: now - 90_000,
      events: [
        { type: 'session/title', data: { title: 'Backend Worker' }, time: now - 85_000 },
        { type: 'user/message', data: { content: [{ type: 'text', text: 'Implement provider' }] }, time: now - 80_000 },
      ],
    })
    const grandChild = makeMockSession({
      id: 'sess-sub-2',
      cwd: '/repos/dsh-fleet',
      origin: 'subagent',
      parentSessionId: 'sess-sub-1',
      createdAt: now - 70_000,
      events: [
        { type: 'user/message', data: { content: [{ type: 'text', text: 'Write tests' }] }, time: now - 65_000 },
      ],
    })

    const leadAgent = makeMockAgent({ session: leadSession, status: 'running' })
    const subAgent = makeMockAgent({ session: subSession, status: 'running' })
    const grandAgent = makeMockAgent({ session: grandChild, status: 'idle' })
    const sessionsMap = new Map([leadSession, subSession, grandChild].map((s) => [s.id, s]))
    const agentsMap = new Map([leadAgent, subAgent, grandAgent].map((a) => [a.id, a]))

    const { ctx } = createStrictCordisCtx({
      sessions: { list: () => [...sessionsMap.values()], get: (id) => sessionsMap.get(id) ?? null },
      agents: { list: () => [...agentsMap.values()], get: (id) => agentsMap.get(id) ?? null },
      subagents: {
        rootOf: (caller) => {
          const id = caller?.session?.id ?? caller?.id
          return id === 'sess-sub-2' ? 'sess-lead' : id
        },
        listDescendants: (rootId) => (rootId === 'sess-lead'
          ? [{ sessionId: 'sess-sub-1', parentSessionId: 'sess-lead' }, { sessionId: 'sess-sub-2', parentSessionId: 'sess-sub-1' }]
          : []),
      },
      agentTeams: {
        isEnabled: (caller) => (caller?.session?.id ?? caller?.id) === 'sess-lead',
        projection: {
          stateOf: (session) => (session.id === 'sess-lead'
            ? {
                enabled: true,
                tasks: [
                  { id: 't1', subject: 'Provider', status: 'in_progress', owner: 'sess-sub-1', blockedBy: [], writeScopes: ['lib/fleet/providers/dsh-native.js'] },
                  { id: 't2', subject: 'Tests', status: 'in_progress', owner: 'sess-sub-2', blockedBy: ['t1'], writeScopes: ['test/v19-*.test.mjs'] },
                  { id: 't3', subject: 'Old Done', status: 'completed', owner: 'sess-sub-1', blockedBy: [], writeScopes: ['should/not/include.js'] },
                ],
              }
            : { enabled: false, tasks: [] }),
        },
        listTasks: () => [],
      },
      workspaceRegistry: {
        list: () => [{ id: 'ws-fleet', path: '/repos/dsh-fleet', title: 'dsh-fleet', sessionIds: ['sess-lead', 'sess-sub-1', 'sess-sub-2'] }],
      },
    })

    const provider = new DshNativeProvider({ ctx, now: () => now, debounceMs: 0 })
    try {
      const panes = provider.listPanes()
      assert.equal(panes.length, 3)

      const lead = panes.find((p) => p.sessionId === 'sess-lead')
      const sub1 = panes.find((p) => p.sessionId === 'sess-sub-1')
      const sub2 = panes.find((p) => p.sessionId === 'sess-sub-2')

      assert.equal(lead.runtime, 'dsh-native')
      assert.equal(lead.agent.kind, 'dsh')
      assert.equal(lead.parentSessionId, null)
      assert.equal(lead.rootSessionId, 'sess-lead')
      assert.equal(lead.teamId, 'dsh-team:sess-lead')
      assert.equal(lead.teamRole, 'lead')
      assert.equal(lead.workspaceId, 'ws-fleet')
      assert.equal(lead.workspaceLabel, 'dsh-fleet')

      assert.equal(sub1.runtime, 'dsh-subagent')
      assert.equal(sub1.agent.kind, 'dsh-subagent')
      assert.equal(sub1.parentSessionId, 'sess-lead')
      assert.equal(sub1.rootSessionId, 'sess-lead')
      assert.deepEqual(sub1.subagentPath, ['sess-lead', 'sess-sub-1'])
      assert.equal(sub1.teamId, 'dsh-team:sess-lead')
      assert.equal(sub1.teamRole, 'teammate')
      assert.deepEqual(sub1.writeScopes, ['lib/fleet/providers/dsh-native.js'])

      assert.equal(sub2.runtime, 'dsh-subagent')
      assert.equal(sub2.parentSessionId, 'sess-sub-1')
      assert.equal(sub2.rootSessionId, 'sess-lead')
      assert.equal(sub2.teamId, 'dsh-team:sess-lead')
      assert.deepEqual(sub2.writeScopes, ['test/v19-*.test.mjs'])
    } finally {
      provider.dispose()
    }
  })

  it('extracts real metrics and pending approvals (approval/asked minus approval/decided) and dispatches act()', async () => {
    const now = 1_700_001_000_000
    const session = makeMockSession({
      id: 'sess-metrics',
      cwd: '/repos/dsh-fleet',
      createdAt: now - 60_000,
      events: [
        { type: 'session/title', data: { title: 'Refactor Engine' }, time: now - 59_000 },
        { type: 'model/selection', data: { provider: 'deepseek', model: 'deepseek-chat' }, time: now - 58_000 },
        { type: 'turn/start', data: { turn: 0 }, time: now - 50_000 },
        { type: 'user/message', data: { content: [{ type: 'text', text: 'Optimize telemetry' }] }, time: now - 50_000 },
        { type: 'step/start', data: { turn: 0, step: 0 }, time: now - 49_500 },
        {
          type: 'assistant/message',
          time: now - 48_000,
          data: {
            message: { content: [{ type: 'text', text: 'Reading telemetry.js now.' }] },
            stream: [{ type: 'chunk', time: now - 49_000, chunk: { type: 'text-delta', text: 'Read' } }],
            usage: { inputTokens: 10_000, cacheReadTokens: 40_000, cacheWriteTokens: 2_000, outputTokens: 1_500 },
          },
        },
        { type: 'tool/call', data: { callId: 'c1', name: 'read_file', arguments: '{"path":"lib/fleet/telemetry.js"}' }, time: now - 47_500 },
        { type: 'tool/result', data: { callId: 'c1', meta: { name: 'read_file', durationMs: 120 } }, time: now - 47_380 },
        { type: 'tool/call', data: { callId: 'c2', name: 'run_command', arguments: '{"cmd":"npm test"}' }, time: now - 46_000 },
        { type: 'tool/result', data: { callId: 'c2', isError: true, error: 'exit 1' }, time: now - 45_000 },
        { type: 'step/end', data: { turn: 0, step: 0 }, time: now - 44_500 },
        { type: 'approval/asked', data: { id: 'ap-1', toolName: 'edit_file', reason: 'Modify lib/fleet/telemetry.js?' }, time: now - 40_000 },
        { type: 'approval/decided', data: { id: 'ap-1', decision: 'allow' }, time: now - 39_000 },
        { type: 'approval/asked', data: { id: 'ap-2', toolName: 'run_command', reason: 'Run git clean?' }, time: now - 10_000 },
      ],
    })

    const agent = makeMockAgent({ session, status: 'running', provider: 'deepseek', model: 'deepseek-chat' })
    const approvalDecisions = []
    const { ctx, emit } = createStrictCordisCtx({
      sessions: { list: () => [session], get: (id) => (id === session.id ? session : null) },
      agents: { list: () => [agent], get: (id) => (id === agent.id ? agent : null) },
      approval: {
        effectivePolicy: () => 'ask',
        setPolicy: () => {},
        decide: async (payload) => {
          approvalDecisions.push(payload)
          session.append('approval/decided', { id: payload.id, decision: payload.decision })
        },
      },
    })

    const provider = new DshNativeProvider({ ctx, now: () => now, debounceMs: 5 })
    let changeCount = 0
    const unsub = provider.onChange(() => { changeCount += 1 })

    try {
      const [pane] = provider.listPanes()
      assert.equal(pane.status, 'blocked', 'unresolved approval/asked must mark pane blocked')
      assert.equal(pane.title, 'Refactor Engine')
      assert.equal(pane.summary, 'Run git clean?')
      assert.equal(pane.pendingApprovals.length, 1)
      assert.equal(pane.pendingApprovals[0].id, 'ap-2')

      // Metrics verification
      assert.equal(pane.metrics.turns, 1)
      assert.equal(pane.metrics.steps, 1)
      assert.equal(pane.metrics.inputTokens, 10_000)
      assert.equal(pane.metrics.cacheReadTokens, 40_000)
      assert.equal(pane.metrics.cacheWriteTokens, 2_000)
      assert.equal(pane.metrics.outputTokens, 1_500)
      assert.equal(pane.metrics.totalTokens, 53_500)
      assert.equal(pane.metrics.toolCalls, 2)
      assert.equal(pane.metrics.errorCount, 1)
      assert.equal(pane.metrics.ttftMs, 500)
      assert.ok(pane.metrics.costUsd > 0)
      assert.ok(pane.metrics.contextPercent > 0 && pane.metrics.contextPercent < 100)
      assert.equal(pane.metrics.toolMix.read, 1)
      assert.equal(pane.metrics.toolMix.bash, 1)

      // listApprovals()
      const approvals = provider.listApprovals()
      assert.equal(approvals.length, 1)
      assert.equal(approvals[0].id, 'ap-2')
      assert.equal(approvals[0].effectivePolicy, 'ask')

      // screen() shows approval details
      const scr = await provider.screen('dsh:sess-metrics')
      assert.equal(scr.ok, true)
      assert.match(scr.text, /Run git clean\?/)

      // frames() projects DSH events cleanly
      const fr = await provider.frames('dsh:sess-metrics')
      assert.equal(fr.ok, true)
      assert.equal(fr.source, 'transcript')
      assert.ok(fr.frames.some((f) => f.kind === 'text' && f.role === 'user'))
      assert.ok(fr.frames.some((f) => f.kind === 'text' && f.role === 'assistant'))
      assert.ok(fr.frames.some((f) => f.kind === 'work' && f.rows.length === 2))

      // act(answer) resolves pending approval via ctx.approval.decide
      const ansRes = await provider.act({ verb: 'answer', pane: 'dsh:sess-metrics', decision: 'allow' })
      assert.equal(ansRes.ok, true)
      assert.equal(ansRes.mode, 'approval')
      assert.equal(ansRes.approvalId, 'ap-2')
      assert.equal(approvalDecisions.length, 1)
      assert.equal(provider.listApprovals().length, 0)

      // act(prompt) forwards to agent.followup
      const promptRes = await provider.act({ verb: 'prompt', pane: 'dsh:sess-metrics', text: 'Continue refactor' })
      assert.equal(promptRes.ok, true)
      assert.deepEqual(agent.followups, ['Continue refactor'])

      // act(cancel) & act(interrupt) forward to agent.cancel({ kind: 'user' })
      const cancelRes = await provider.act({ verb: 'cancel', pane: 'dsh:sess-metrics' })
      assert.equal(cancelRes.ok, true)
      assert.deepEqual(agent.cancels, [{ kind: 'user' }])

      const intRes = await provider.act({ verb: 'interrupt', pane: 'dsh:sess-metrics' })
      assert.equal(intRes.ok, true)
      assert.equal(agent.cancels.length, 2)

      // Debounced notifications coalesce bursts on session/event & agent/status
      const beforeBurst = changeCount
      emit('session/event', session, { type: 'step/start' })
      emit('session/event', session, { type: 'step/end' })
      emit('agent/status', { agent, status: 'idle' })
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(changeCount - beforeBurst, 1, 'burst of host events should debounce into 1 notification')

      // Policy read-only refuses writes
      provider.setPolicy('read-only')
      await assert.rejects(() => provider.act({ verb: 'prompt', pane: 'dsh:sess-metrics', text: 'blocked' }), /read-only/i)
    } finally {
      unsub()
      provider.dispose()
    }
  })

  it('integrates cleanly with ProviderRegistry and FleetService without mutating herdr panes', async () => {
    const now = 1_700_002_000_000
    const s1 = makeMockSession({
      id: 'dsh-live-1',
      cwd: '/repos/fleet',
      createdAt: now - 30_000,
      events: [
        { type: 'session/title', data: { title: 'Native Architect' }, time: now - 25_000 },
        { type: 'user/message', data: { content: [{ type: 'text', text: 'Design V19' }] }, time: now - 20_000 },
      ],
    })
    const a1 = makeMockAgent({ session: s1, status: 'running' })
    const { ctx } = createStrictCordisCtx({
      sessions: { list: () => [s1], get: (id) => (id === s1.id ? s1 : null) },
      agents: { list: () => [a1], get: (id) => (id === a1.id ? a1 : null) },
    })

    const dshProvider = new DshNativeProvider({ ctx, now: () => now, debounceMs: 0 })
    const registry = new ProviderRegistry()
    registry.register(dshProvider)

    try {
      const regPanes = registry.listPanes({ now })
      assert.equal(regPanes.length, 1)
      assert.equal(regPanes[0].id, 'dsh:dsh-live-1')

      // Route act/frames/screen through ProviderRegistry
      const actRes = await registry.act({ verb: 'prompt', pane: 'dsh:dsh-live-1', text: 'Ship it' })
      assert.equal(actRes.ok, true)
      assert.equal(actRes.pane, 'dsh:dsh-live-1')
      assert.deepEqual(a1.followups, ['Ship it'])

      const framesRes = await registry.frames('dsh:dsh-live-1')
      assert.equal(framesRes.ok, true)
      assert.equal(framesRes.paneId, 'dsh:dsh-live-1')

      // Integrate into FleetService alongside empty herdr snapshot
      const herdrState = Object.assign(new EventEmitter(), {
        snapshot: { workspaces: [], tabs: [], panes: [], revision: 1 },
        health: { connected: true, socket: '/tmp/herdr.sock', version: '1.0', protocol: 1, lastOkAt: now, error: null, session: null },
        stale: false,
      })
      const service = new FleetService({
        client: { request: async () => ({}) },
        state: herdrState,
        transcripts: { readFrames: async () => ({ status: 'none' }) },
        store: { policy: 'all', dshPanes: new Set() },
        registry,
        now: () => now,
      })
      const st = service.state()
      assert.equal(st.panes.length, 1)
      assert.equal(st.panes[0].id, 'dsh:dsh-live-1')
      assert.equal(st.counts.agents, 1)
      assert.equal(st.counts.working, 1)
      service.stop()
    } finally {
      dshProvider.dispose()
    }
  })

  it('handles direct analyzeDshSessionEvents edge cases gracefully', () => {
    const empty = analyzeDshSessionEvents([])
    assert.equal(empty.hasContent, false)
    assert.equal(empty.metrics.turns, 0)
    assert.equal(empty.metrics.totalTokens, 0)
    assert.equal(empty.metrics.contextPercent, null)
    assert.deepEqual(empty.pendingApprovals, [])
  })

  it('hydrates recent persisted native DSH sessions from ctx.sessionQuery while skipping fleet-* bridged sessions', async () => {
    const now = 1_796_200_000_000
    const sessionQuery = {
      async listSessions() {
        return [
          { header: { id: 'fleet-herdr-w1-p1', cwd: '/repo', createdAt: now - 5000 }, live: false, persisted: true },
          { header: { id: 'native-cold-1', cwd: '/repo/app', createdAt: now - 10_000 }, live: false, persisted: true },
        ]
      },
      async readSession(id) {
        if (id !== 'native-cold-1') return { session: { id }, events: [] }
        return {
          session: { id: 'native-cold-1', cwd: '/repo/app', createdAt: now - 10_000 },
          events: [
            { type: 'session/title', time: now - 9000, data: { title: 'Cold Native Session' } },
            { type: 'user/message', time: now - 8500, data: { role: 'user', content: [{ type: 'text', text: 'Hello' }] } },
            { type: 'assistant/message', time: now - 8000, data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Done!' }] }, usage: { inputTokens: 120, outputTokens: 30 } } },
          ],
        }
      },
    }
    const provider = new DshNativeProvider({
      sessions: { list: () => [], get: () => null },
      agents: { list: () => [], get: () => null },
      sessionQuery,
      now: () => now,
      debounceMs: 0,
    })
    try {
      provider.listPanes({ now })
      await new Promise((r) => setTimeout(r, 30))
      const panes = provider.listPanes({ now })
      assert.equal(panes.length, 1)
      assert.equal(panes[0].id, 'dsh:native-cold-1')
      assert.equal(panes[0].runtime, 'dsh-native')
      assert.equal(panes[0].title, 'Cold Native Session')
      assert.equal(panes[0].metrics.inputTokens, 120)
      assert.equal(provider.getSessionEvents('dsh:native-cold-1').length, 3)
    } finally {
      provider.dispose()
    }
  })
})
