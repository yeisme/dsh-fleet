import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import {
  buildMultiAgentWaterfall,
  detectSessionAnomalies,
  exportOtelGenAiTrace,
} from '../lib/fleet/trajectory-anomalies.js'
import {
  detectWorktreeConflicts,
  detectWriteScopeConflicts,
  writeScopesOverlap,
} from '../lib/fleet/conflict-radar.js'
import { FleetTelemetry, classifyPaneEngine } from '../lib/fleet/telemetry.js'

function attrMap(attributes = []) {
  const out = {}
  for (const attr of attributes) {
    if (!attr?.key || !attr?.value) continue
    const v = attr.value
    if ('stringValue' in v) out[attr.key] = v.stringValue
    else if ('intValue' in v) out[attr.key] = v.intValue
    else if ('doubleValue' in v) out[attr.key] = v.doubleValue
    else if ('boolValue' in v) out[attr.key] = v.boolValue
  }
  return out
}

describe('V19 Trajectory Anomalies (all 4 detectors across all runtimes)', () => {
  const NOW = 1_700_005_000_000

  it('detects tool_loop when same tool + normalized args repeat >= 3 times (and ignores varied args)', () => {
    // DSH events with equivalent JSON args in different key order
    const loopSession = {
      sessionId: 'sess-loop',
      paneId: 'dsh:sess-loop',
      runtime: 'dsh-native',
      status: 'working',
      lastActivityAt: NOW - 5_000,
      events: [
        { type: 'tool/call', data: { callId: 'c1', name: 'read_file', arguments: '{"b":2,"a":1}' }, time: NOW - 30_000 },
        { type: 'tool/call', data: { callId: 'c2', name: 'read_file', arguments: '{"a":1,"b":2}' }, time: NOW - 20_000 },
        { type: 'tool/call', data: { callId: 'c3', name: 'read_file', arguments: { a: 1, b: 2 } }, time: NOW - 10_000 },
      ],
    }
    const found = detectSessionAnomalies(loopSession, { now: NOW })
    assert.equal(found.length, 1)
    assert.equal(found[0].kind, 'tool_loop')
    assert.equal(found[0].sessionId, 'sess-loop')
    assert.equal(found[0].paneId, 'dsh:sess-loop')
    assert.equal(found[0].runtime, 'dsh-native')
    assert.equal(found[0].metric.toolName, 'read_file')
    assert.equal(found[0].metric.repeats, 3)

    // Varied args should NOT trigger tool_loop
    const healthySession = {
      sessionId: 'sess-ok',
      paneId: 'acp:sess-ok',
      runtime: 'acp',
      status: 'working',
      lastActivityAt: NOW - 5_000,
      frames: [
        { kind: 'tool_call', toolName: 'read_file', arguments: { path: 'a.js' }, at: NOW - 30_000 },
        { kind: 'tool_call', toolName: 'read_file', arguments: { path: 'b.js' }, at: NOW - 20_000 },
        { kind: 'tool_call', toolName: 'read_file', arguments: { path: 'c.js' }, at: NOW - 10_000 },
      ],
    }
    assert.deepEqual(detectSessionAnomalies(healthySession, { now: NOW }), [])
  })

  it('detects stalled when working/running and silent > 120_000ms (strict threshold)', () => {
    const stalled = detectSessionAnomalies({
      sessionId: 's-stall',
      paneId: 'dsh:s-stall',
      runtime: 'dsh-subagent',
      status: 'running',
      lastActivityAt: NOW - 125_000,
    }, { now: NOW })
    assert.equal(stalled.length, 1)
    assert.equal(stalled[0].kind, 'stalled')
    assert.equal(stalled[0].metric.idleMs, 125_000)

    // Exactly 120_000ms is NOT stalled (> 120_000)
    assert.deepEqual(detectSessionAnomalies({
      sessionId: 's-edge',
      paneId: 'dsh:s-edge',
      runtime: 'dsh-native',
      status: 'working',
      lastActivityAt: NOW - 120_000,
    }, { now: NOW }), [])

    // Idle session silent for 10m is NOT stalled
    assert.deepEqual(detectSessionAnomalies({
      sessionId: 's-idle',
      paneId: 'herdr:p1',
      runtime: 'herdr',
      status: 'idle',
      lastActivityAt: NOW - 600_000,
    }, { now: NOW }), [])
  })

  it('detects context_spike on single-step jump > 35pp OR utilization >= 85%', () => {
    // Case A: Single-step jump 20% -> 62% (+42pp > 35pp)
    const jump = detectSessionAnomalies({
      sessionId: 's-jump',
      paneId: 'dsh:s-jump',
      runtime: 'dsh-native',
      status: 'working',
      lastActivityAt: NOW - 2_000,
      events: [
        { type: 'assistant/message', data: { contextPercent: 20 }, time: NOW - 20_000 },
        { type: 'assistant/message', data: { contextPercent: 62 }, time: NOW - 10_000 },
      ],
    }, { now: NOW })
    assert.equal(jump.length, 1)
    assert.equal(jump[0].kind, 'context_spike')
    assert.equal(jump[0].metric.deltaPercent, 42)
    assert.equal(jump[0].metric.fromPercent, 20)
    assert.equal(jump[0].metric.toPercent, 62)

    // Case B: High context >= 85% via metrics without large single jump
    const high = detectSessionAnomalies({
      sessionId: 's-high',
      paneId: 'acp:s-high',
      runtime: 'acp',
      status: 'idle',
      metrics: { contextPercent: 88 },
    }, { now: NOW })
    assert.equal(high.length, 1)
    assert.equal(high[0].kind, 'context_spike')
    assert.equal(high[0].metric.currentPercent, 88)

    // Case C: Normal gradual growth 20 -> 40 -> 60 -> 0 anomalies
    const normal = detectSessionAnomalies({
      sessionId: 's-norm',
      paneId: 'dsh:s-norm',
      runtime: 'dsh-native',
      status: 'idle',
      contextHistory: [20, 40, 60],
    }, { now: NOW })
    assert.deepEqual(normal, [])
  })

  it('detects retry_storm on >= 3 consecutive tool/turn errors (and resets streak on success)', () => {
    // Herdr work rows with 3 consecutive errors
    const storm = detectSessionAnomalies({
      paneId: 'w1:p3',
      runtime: 'herdr',
      status: 'working',
      lastActivityAt: NOW - 2_000,
      frames: [
        {
          kind: 'work',
          rows: [
            { verb: 'read', object: 'package.json', outcome: 'ok', ms: 50 },
            { verb: 'bash', object: 'npm run lint', outcome: 'error', ms: 100 },
            { verb: 'edit', object: 'a.js', outcome: 'error', ms: 80 },
            { verb: 'bash', object: 'npm test', outcome: 'error', ms: 100 },
          ],
        },
      ],
    }, { now: NOW })
    assert.equal(storm.length, 1)
    assert.equal(storm[0].kind, 'retry_storm')
    assert.equal(storm[0].metric.consecutiveErrors, 3)

    // Broken streak (2 errors, 1 ok, 2 errors) -> NOT a retry_storm
    const nonStorm = detectSessionAnomalies({
      paneId: 'dsh:s-retry-ok',
      sessionId: 's-retry-ok',
      runtime: 'dsh-native',
      status: 'idle',
      events: [
        { type: 'tool/result', data: { isError: true, error: 'e1' }, time: NOW - 5000 },
        { type: 'tool/result', data: { isError: true, error: 'e2' }, time: NOW - 4000 },
        { type: 'tool/result', data: { isError: false }, time: NOW - 3000 },
        { type: 'tool/result', data: { isError: true, error: 'e3' }, time: NOW - 2000 },
        { type: 'tool/result', data: { isError: true, error: 'e4' }, time: NOW - 1000 },
      ],
    }, { now: NOW })
    assert.deepEqual(nonStorm, [])
  })
})

describe('V19 Multi-Agent Waterfall & OpenTelemetry GenAI Trace Export', () => {
  const T0 = 1_700_010_000_000

  it('builds a concurrent multi-agent waterfall across DSH + Subagent + ACP + Herdr and exports valid OTel GenAI OTLP JSON', () => {
    const sessions = [
      {
        id: 'dsh:sub-1',
        paneId: 'dsh:sub-1',
        sessionId: 'sub-1',
        parentSessionId: 'lead-1',
        rootSessionId: 'lead-1',
        teamId: 'team-v19',
        runtime: 'dsh-subagent',
        label: 'Subagent Implementer',
        provider: 'deepseek',
        model: 'deepseek-reasoner',
        status: 'working',
        lastActivityAt: T0 + 8_000,
        metrics: { inputTokens: 12_000, outputTokens: 2_400, contextPercent: 90 },
        events: [
          { type: 'step/start', data: { turn: 0, step: 0 }, time: T0 + 2_000 },
          { type: 'assistant/message', data: { usage: { inputTokens: 12_000, outputTokens: 2_400 } }, time: T0 + 4_500 },
          { type: 'tool/call', data: { callId: 't1', name: 'edit_file', arguments: '{"path":"a.js"}' }, time: T0 + 4_600 },
          { type: 'tool/result', data: { callId: 't1', isError: false }, time: T0 + 5_100 },
        ],
      },
      {
        id: 'dsh:lead-1',
        paneId: 'dsh:lead-1',
        sessionId: 'lead-1',
        rootSessionId: 'lead-1',
        teamId: 'team-v19',
        runtime: 'dsh-native',
        label: 'DSH Lead',
        provider: 'deepseek',
        model: 'deepseek-chat',
        status: 'working',
        lastActivityAt: T0 + 9_000,
        metrics: { inputTokens: 8_000, outputTokens: 1_200 },
        events: [
          { type: 'turn/start', data: { turn: 0 }, time: T0 },
          { type: 'step/start', data: { turn: 0, step: 0 }, time: T0 + 200 },
          { type: 'assistant/message', data: { usage: { inputTokens: 8_000, outputTokens: 1_200 } }, time: T0 + 1_800 },
          { type: 'approval/asked', data: { id: 'ap-1', toolName: 'bash' }, time: T0 + 6_000 },
          { type: 'approval/decided', data: { id: 'ap-1', decision: 'allow' }, time: T0 + 8_500 },
        ],
      },
      {
        id: 'acp:codex-1',
        paneId: 'acp:codex-1',
        sessionId: 'codex-1',
        teamId: 'team-v19',
        runtime: 'acp',
        label: 'Codex ACP Reviewer',
        provider: 'openai',
        model: 'gpt-5-codex',
        status: 'done',
        lastActivityAt: T0 + 7_500,
        metrics: { inputTokens: 5_000, outputTokens: 900 },
        frames: [
          { kind: 'text', role: 'user', text: 'Review PR', at: T0 + 3_000 },
          { kind: 'tool_call', toolName: 'grep', arguments: { q: 'TODO' }, at: T0 + 4_000 },
          { kind: 'text', role: 'assistant', text: 'LGTM', usage: { inputTokens: 5_000, outputTokens: 900 }, at: T0 + 7_500 },
        ],
      },
      {
        id: 'w1:p2',
        paneId: 'w1:p2',
        sessionId: 'w1:p2',
        teamId: 'team-v19',
        runtime: 'herdr',
        label: 'Herdr Claude QA',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        status: 'done',
        startedAt: T0 + 5_000,
        lastActivityAt: T0 + 9_500,
        metrics: { inputTokens: 4_000, outputTokens: 800 },
        frames: [
          { kind: 'work', at: T0 + 5_000, rows: [{ verb: 'bash', object: 'bun run test', outcome: 'ok', ms: 2_500 }] },
        ],
      },
    ]

    const wf = buildMultiAgentWaterfall(sessions, { now: T0 + 10_000, teamId: 'team-v19' })
    assert.equal(wf.tracks.length, 4)
    assert.equal(wf.startedAt, T0)
    assert.ok(wf.totalDurationMs >= 8_500)

    // Parent (`lead-1`) MUST be ordered immediately before its child (`sub-1`) even though `sub-1` came first in input!
    const leadIdx = wf.tracks.findIndex((t) => t.sessionId === 'lead-1')
    const subIdx = wf.tracks.findIndex((t) => t.sessionId === 'sub-1')
    assert.equal(leadIdx, 0)
    assert.equal(subIdx, 1)
    assert.deepEqual(
      new Set(wf.tracks.map((t) => t.runtime)),
      new Set(['dsh-native', 'dsh-subagent', 'acp', 'herdr']),
    )

    // Anomaly from sub-1 (contextPercent 90% >= 85%) must surface in waterfall.anomalies
    assert.ok(wf.anomalies.some((a) => a.kind === 'context_spike' && a.sessionId === 'sub-1'))

    // Export OTLP JSON and validate GenAI semantic conventions
    const otel = exportOtelGenAiTrace(wf, { serviceName: 'dsh-fleet-test' })
    assert.equal(otel.resourceSpans.length, 1)
    const resAttrs = attrMap(otel.resourceSpans[0].resource.attributes)
    assert.equal(resAttrs['service.name'], 'dsh-fleet-test')

    const scopeSpan = otel.resourceSpans[0].scopeSpans[0]
    assert.deepEqual(scopeSpan.scope, { name: 'dsh-fleet', version: '19.0.0' })
    assert.ok(scopeSpan.spans.length >= 10)

    const traceId = scopeSpan.spans[0].traceId
    assert.match(traceId, /^[0-9a-f]{32}$/)
    assert.notEqual(traceId, '0'.repeat(32))

    const spanByName = new Map(scopeSpan.spans.map((s) => [s.name, s]))
    const leadTrackSpan = spanByName.get('invoke_agent DSH Lead')
    const subTrackSpan = spanByName.get('invoke_agent Subagent Implementer')
    assert.ok(leadTrackSpan && subTrackSpan)
    assert.equal(subTrackSpan.parentSpanId, leadTrackSpan.spanId, 'subagent track must parent to lead track spanId')

    for (const sp of scopeSpan.spans) {
      assert.equal(sp.traceId, traceId)
      assert.match(sp.spanId, /^[0-9a-f]{16}$/)
      assert.ok(BigInt(sp.endTimeUnixNano) >= BigInt(sp.startTimeUnixNano))
      const a = attrMap(sp.attributes)
      assert.ok(typeof a['gen_ai.system'] === 'string' && a['gen_ai.system'].length > 0)
      assert.ok(typeof a['gen_ai.request.model'] === 'string' && a['gen_ai.request.model'].length > 0)
      assert.ok(typeof a['gen_ai.operation.name'] === 'string' && a['gen_ai.operation.name'].length > 0)
      assert.ok(typeof a['dsh.session.id'] === 'string' && a['dsh.session.id'].length > 0)
      assert.ok(typeof a['dsh.runtime'] === 'string' && a['dsh.runtime'].length > 0)
      assert.equal(a['dsh.team.id'], 'team-v19')
    }

    const subTrackAttrs = attrMap(subTrackSpan.attributes)
    assert.equal(subTrackAttrs['gen_ai.system'], 'deepseek')
    assert.equal(subTrackAttrs['gen_ai.request.model'], 'deepseek-reasoner')
    assert.equal(subTrackAttrs['gen_ai.usage.input_tokens'], 12_000)
    assert.equal(subTrackAttrs['gen_ai.usage.output_tokens'], 2_400)
  })
})

describe('V19 Conflict Radar — Write-Scope Glob/Prefix Overlap & Git-Dirty Fusion', () => {
  it('matches exact, directory-prefix, *, and ** glob overlaps accurately without false positives', () => {
    // True overlaps
    assert.equal(writeScopesOverlap('src/app.js', './src/app.js'), true)
    assert.equal(writeScopesOverlap('src/fleet/', 'src/fleet/monitor.jsx'), true)
    assert.equal(writeScopesOverlap('src/fleet', 'src/fleet/monitor.jsx'), true)
    assert.equal(writeScopesOverlap('src/fleet/', 'src/fleet/sub/deep.js'), true)
    assert.equal(writeScopesOverlap('src/fleet/*.jsx', 'src/fleet/monitor.jsx'), true)
    assert.equal(writeScopesOverlap('src/fleet/a*.js', 'src/fleet/*b.js'), true)
    assert.equal(writeScopesOverlap('src/**', 'src/fleet/monitor.jsx'), true)
    assert.equal(writeScopesOverlap('src/fleet/**/*.js', 'src/fleet/sub/helper.js'), true)

    // Non-overlaps
    assert.equal(writeScopesOverlap('src/fleet', 'src/fleet-other/monitor.jsx'), false)
    assert.equal(writeScopesOverlap('src/fleet/*.jsx', 'src/fleet/monitor.js'), false)
    assert.equal(writeScopesOverlap('src/fleet/*.jsx', 'src/fleet/sub/monitor.jsx'), false)
    assert.equal(writeScopesOverlap('src/fleet/a*', 'src/fleet/b*'), false)
    assert.equal(writeScopesOverlap('lib/fleet/telemetry.js', 'lib/fleet/conflict-radar.js'), false)
  })

  it('detects write-scope conflicts across tasks/panes and fuses them with git-dirty conflicts', () => {
    const scopeConflicts = detectWriteScopeConflicts([
      { id: 't1', subject: 'Monitor UI', status: 'in_progress', owner: 'dsh:sub-a', teamId: 'team-1', writeScopes: ['src/fleet/'] },
      { id: 't2', subject: 'Chart Fix', status: 'in_progress', owner: 'acp:codex-1', teamId: 'team-1', writeScopes: ['src/fleet/monitor.jsx'] },
      { id: 't3', subject: 'Completed Task', status: 'completed', owner: 'herdr:p9', teamId: 'team-1', writeScopes: ['src/fleet/monitor.jsx'] },
      { id: 't4', subject: 'Same Owner Task', status: 'in_progress', owner: 'dsh:sub-a', teamId: 'team-1', writeScopes: ['src/fleet/telemetry.jsx'] },
      { id: 't5', subject: 'Disjoint Docs', status: 'in_progress', owner: 'dsh:sub-b', teamId: 'team-1', writeScopes: ['docs/*.md'] },
    ])

    assert.equal(scopeConflicts.length, 1)
    assert.equal(scopeConflicts[0].source, 'write-scope')
    assert.equal(scopeConflicts[0].severity, 'high')
    assert.equal(scopeConflicts[0].teamId, 'team-1')
    assert.deepEqual(scopeConflicts[0].paths, ['src/fleet/', 'src/fleet/monitor.jsx'])
    assert.deepEqual(scopeConflicts[0].actors.map((a) => a.actorId).sort(), ['acp:codex-1', 'dsh:sub-a'])

    // Fuse both git-dirty and write-scope into one unified report via detectWorktreeConflicts
    const panes = [
      {
        id: 'w1:p1',
        sessionTitle: 'Herdr A',
        cwd: '/repos/fleet/.worktrees/wt-a',
        worktree: 'wt-a',
        status: 'working',
        agent: { kind: 'claude' },
      },
      {
        id: 'w1:p2',
        sessionTitle: 'Herdr B',
        cwd: '/repos/fleet/.worktrees/wt-b',
        worktree: 'wt-b',
        status: 'working',
        agent: { kind: 'codex' },
      },
      {
        id: 'dsh:sub-1',
        sessionTitle: 'DSH Sub 1',
        runtime: 'dsh-subagent',
        teamId: 'team-v19',
        cwd: '/repos/fleet',
        status: 'working',
        agent: { kind: 'dsh-subagent' },
        writeScopes: ['lib/fleet/*.js'],
      },
      {
        id: 'dsh:sub-2',
        sessionTitle: 'DSH Sub 2',
        runtime: 'dsh-subagent',
        teamId: 'team-v19',
        cwd: '/repos/fleet',
        status: 'working',
        agent: { kind: 'dsh-subagent' },
        writeScopes: ['lib/fleet/telemetry.js'],
      },
    ]

    const fused = detectWorktreeConflicts(panes, {
      resolveRepoKey: () => '/repos/fleet',
      getDirtyFiles: (pane) => (pane.id.startsWith('w1:') ? ['lib/fleet/service.js'] : []),
    })

    assert.equal(fused.ok, true)
    assert.equal(fused.gitConflictCount, 1)
    assert.equal(fused.writeScopeConflictCount, 1)
    assert.equal(fused.conflictCount, 2)

    const gitItem = fused.conflicts.find((c) => c.source === 'git-dirty')
    const scopeItem = fused.conflicts.find((c) => c.source === 'write-scope')
    assert.ok(gitItem && scopeItem)
    assert.deepEqual(gitItem.paths, ['lib/fleet/service.js'])
    assert.equal(gitItem.actors.length, 2)
    assert.equal(scopeItem.teamId, 'team-v19')
    assert.deepEqual(scopeItem.paths, ['lib/fleet/*.js', 'lib/fleet/telemetry.js'])
    assert.equal(scopeItem.actors.length, 2)
  })
})

describe('V19 FleetTelemetry — DSH native/subagent aggregation, byEngine & trajectory hooks', () => {
  it('aggregates dsh-native & dsh-subagent metrics alongside ACP, Herdr, Remote, and Bot into byEngine and all charts', () => {
    const now = Date.UTC(2026, 11, 2, 1, 30, 0)
    const emitter = new EventEmitter()

    const panes = [
      {
        id: 'dsh:lead-1',
        sessionId: 'lead-1',
        runtime: 'dsh-native',
        teamId: 'team-alpha',
        sessionTitle: 'DSH Lead',
        cwd: '/repos/fleet',
        agent: { kind: 'dsh', name: 'dsh-lead', provider: 'deepseek', model: 'deepseek-chat', session: { kind: 'dsh', source: 'dsh-native' } },
        status: 'working',
        stalled: false,
        stateSince: now - 30_000,
        lastActivityAt: now - 5_000,
        metrics: {
          turns: 3,
          steps: 6,
          inputTokens: 50_000,
          uncachedInputTokens: 50_000,
          cacheReadTokens: 150_000,
          cacheWriteTokens: 0,
          outputTokens: 8_000,
          totalTokens: 208_000,
          cacheHitPercent: 75,
          costUsd: 0.05552,
          contextPercent: 45,
          ttftMs: 420,
          toolCalls: 5,
          errorCount: 0,
          toolMix: { read: 3, edit: 1, bash: 1, search: 0, mcp: 0, other: 0 },
          stepLatenciesMs: [420, 680],
        },
      },
      {
        id: 'dsh:sub-1',
        sessionId: 'sub-1',
        parentSessionId: 'lead-1',
        rootSessionId: 'lead-1',
        runtime: 'dsh-subagent',
        teamId: 'team-alpha',
        sessionTitle: 'DSH Subagent',
        cwd: '/repos/fleet',
        agent: { kind: 'dsh-subagent', name: 'dsh-sub', provider: 'deepseek', model: 'deepseek-reasoner', session: { kind: 'dsh', source: 'dsh-native' } },
        status: 'working',
        stalled: false,
        stateSince: now - 200_000,
        lastActivityAt: now - 150_000, // > 120s -> triggers `stalled` anomaly!
        metrics: {
          turns: 2,
          steps: 4,
          inputTokens: 20_000,
          uncachedInputTokens: 20_000,
          cacheReadTokens: 80_000,
          cacheWriteTokens: 0,
          outputTokens: 4_000,
          totalTokens: 104_000,
          cacheHitPercent: 80,
          costUsd: 0.02536,
          contextPercent: 88, // >= 85% -> triggers `context_spike` anomaly!
          ttftMs: 600,
          toolCalls: 3,
          errorCount: 1,
          toolMix: { read: 1, edit: 2, bash: 0, search: 0, mcp: 0, other: 0 },
          stepLatenciesMs: [600],
        },
      },
      {
        id: 'acp:opencode-1',
        runtime: 'acp',
        sessionTitle: 'OpenCode ACP',
        agent: { kind: 'opencode', name: 'opencode-1', session: { kind: 'opencode', source: 'acp' } },
        status: 'done',
        stalled: false,
        stateSince: now - 40_000,
      },
      {
        id: 'w1:p1',
        sessionTitle: 'Herdr Claude',
        agent: { kind: 'claude', name: 'claude-1' },
        status: 'blocked',
        stalled: false,
        stateSince: now - 10_000,
      },
      {
        id: 'm:gpu1:w1:p2',
        machine: 'gpu1',
        isRemote: true,
        sessionTitle: 'Remote Codex',
        agent: { kind: 'codex', name: 'codex-r' },
        status: 'working',
        stalled: false,
        stateSince: now - 15_000,
      },
      {
        id: 'bot:ci-guard',
        sessionTitle: 'CI Bot',
        agent: { kind: 'bot', name: 'ci-guard', session: { kind: 'bot', source: 'external-bot' } },
        status: 'idle',
        stalled: false,
        stateSince: now - 60_000,
      },
    ]

    assert.equal(classifyPaneEngine(panes[0]), 'dsh')
    assert.equal(classifyPaneEngine(panes[1]), 'dsh')
    assert.equal(classifyPaneEngine(panes[2]), 'acp')
    assert.equal(classifyPaneEngine(panes[3]), 'herdr')
    assert.equal(classifyPaneEngine(panes[4]), 'remote')
    assert.equal(classifyPaneEngine(panes[5]), 'bot')

    const service = {
      state: () => ({ ok: true, panes }),
      onChange: (fn) => {
        emitter.on('change', fn)
        return () => emitter.off('change', fn)
      },
    }
    const metricsEngine = {
      getCachedSummary: () => [
        {
          paneId: 'w1:p1',
          agentKind: 'claude',
          model: 'claude-sonnet-4-5',
          uncachedInputTokens: 10_000,
          cacheReadTokens: 30_000,
          cacheWriteTokens: 0,
          outputTokens: 2_000,
          totalTokens: 42_000,
          cacheHitPercent: 75,
          activity: { turns: 2, toolCalls: 2 },
          toolMix: { read: 1, edit: 0, bash: 1, search: 0, mcp: 0, other: 0 },
          stepLatenciesMs: [900],
          updatedAt: now,
        },
      ],
    }

    const telemetry = new FleetTelemetry({ service, metricsEngine, now: () => now })
    try {
      const snap = telemetry.snapshot('all')
      assert.equal(snap.ok, true)
      assert.equal(snap.kpis.agents, 6)
      assert.equal(snap.kpis.working, 3)

      // byEngine breakdown
      assert.deepEqual(Object.keys(snap.byEngine).sort(), ['acp', 'bot', 'dsh', 'herdr', 'remote'])
      assert.equal(snap.byEngine.dsh.total, 2)
      assert.equal(snap.byEngine.dsh.working, 2)
      assert.equal(snap.byEngine.dsh.subagents, 1)
      assert.equal(snap.byEngine.dsh.tokens, 312_000)
      assert.equal(snap.byEngine.dsh.cacheReadTokens, 230_000)
      assert.equal(snap.byEngine.dsh.toolCalls, 8)
      assert.equal(snap.byEngine.dsh.errorCount, 1)
      assert.equal(snap.byEngine.dsh.ttftP50Ms, 420)
      assert.ok(snap.byEngine.dsh.costUsd > 0)

      assert.equal(snap.byEngine.acp.total, 1)
      assert.equal(snap.byEngine.acp.done, 1)
      assert.equal(snap.byEngine.herdr.total, 1)
      assert.equal(snap.byEngine.herdr.blocked, 1)
      assert.equal(snap.byEngine.herdr.tokens, 42_000)
      assert.equal(snap.byEngine.remote.total, 1)
      assert.equal(snap.byEngine.remote.working, 1)
      assert.equal(snap.byEngine.bot.total, 1)
      assert.equal(snap.byEngine.bot.idle, 1)

      // DSH panes included in FinOps, ToolMix, Latency, ProviderBenchmark, ContextMatrix
      assert.ok(snap.usageLeaders.some((u) => u.paneId === 'dsh:lead-1' && u.totalTokens === 208_000))
      assert.ok(snap.usageLeaders.some((u) => u.paneId === 'dsh:sub-1' && u.totalTokens === 104_000))
      assert.equal(snap.toolMix.totals.read, 5)
      assert.equal(snap.toolMix.totals.edit, 3)
      assert.equal(snap.toolMix.totals.bash, 2)
      assert.equal(snap.costWaterfall.cacheReadTokens, 260_000)
      assert.ok(snap.providerBenchmark.some((p) => p.provider === 'dsh'))
      assert.equal(snap.latencyStats.ttftP50Ms, 420)
      assert.ok(snap.contextMatrix.some((c) => c.paneId === 'dsh:sub-1' && c.contextPercent === 88))

      // Anomalies & Waterfall summary hooks
      assert.ok(Array.isArray(snap.anomalies))
      assert.ok(snap.anomalies.some((a) => a.kind === 'stalled' && a.paneId === 'dsh:sub-1'))
      assert.ok(snap.anomalies.some((a) => a.kind === 'context_spike' && a.paneId === 'dsh:sub-1'))
      assert.ok(snap.waterfall && Array.isArray(snap.waterfall.tracks))
      assert.equal(snap.waterfall.tracks.length, 6)

      // Direct helper methods
      const teamWf = telemetry.getWaterfall({ teamId: 'team-alpha' })
      assert.equal(teamWf.tracks.length, 2)
      assert.equal(teamWf.tracks[0].paneId, 'dsh:lead-1')
      assert.equal(teamWf.tracks[1].paneId, 'dsh:sub-1')
    } finally {
      telemetry.stop()
    }
  })
})
