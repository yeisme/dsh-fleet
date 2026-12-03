import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn as nodeSpawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { CacheHub } from '../lib/core/cache-hub.js'
import { ProcessScheduler } from '../lib/core/process-scheduler.js'
import { clearCachedGitChurn } from '../lib/fleet/git-inspector.js'
import { PaneMetricsEngine, computeMetricsFromRecords } from '../lib/fleet/pane-metrics.js'
import { SessionBriefEngine, parseGitShortstat } from '../lib/fleet/session-brief.js'
import { FleetTelemetry } from '../lib/fleet/telemetry.js'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'

const MONITOR_PATH = path.join(ROOT, 'src/fleet/monitor-view.jsx')
const temps = []

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  temps.push(dir)
  return dir
}

function initTempGitRepo() {
  const repoDir = makeTempDir('dsh-v14-git-')
  const git = (...args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', stdio: 'pipe' })
  git('init', '-b', 'feat/v14-churn')
  git('config', 'user.email', 'v14@example.com')
  git('config', 'user.name', 'V14 Tester')
  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true })
  fs.writeFileSync(
    path.join(repoDir, 'src', 'index.js'),
    ['line 1', 'line 2', 'line 3', 'line 4', 'line 5'].join('\n') + '\n',
    'utf8',
  )
  git('add', 'src/index.js')
  git('commit', '-m', 'chore: init')
  return { repoDir, git }
}

function collectTree(node, out = { texts: [], props: [] }) {
  if (node == null || typeof node === 'boolean') return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.texts.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) collectTree(child, out)
    return out
  }
  if (typeof node === 'object' && node.type) {
    if (node.props) {
      out.props.push({ type: node.type, props: node.props })
      collectTree(node.props.children, out)
    }
  }
  return out
}

function renderTree(element, depth = 0) {
  if (depth > 20 || element == null || typeof element === 'boolean') return element
  if (typeof element === 'string' || typeof element === 'number') return element
  if (Array.isArray(element)) return element.map((c) => renderTree(c, depth + 1))
  if (typeof element === 'object' && element.type) {
    if (typeof element.type === 'function') {
      return renderTree(element.type(element.props || {}), depth + 1)
    }
    if (element.props && 'children' in element.props) {
      return {
        ...element,
        props: {
          ...element.props,
          children: renderTree(element.props.children, depth + 1),
        },
      }
    }
  }
  return element
}

after(() => {
  clearCachedGitChurn()
  for (const dir of temps) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ============================================================================
 * 1. Consistent Active/Working Count (Telemetry + MonitorView)
 * ============================================================================ */

describe('V14 Fix 1: Consistent Active/Working Count across Telemetry & MonitorView', () => {
  let monitorMod

  before(() => {
    if (!hasBun) return
    const react = {
      ...permissiveReact(),
      useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
      useMemo: (fn) => fn(),
      useCallback: (fn) => fn,
      useRef: (v) => ({ current: v }),
      useEffect: () => {},
      useId: () => 'v14-id',
      memo: (c) => c,
      forwardRef: (render) => (props) => render(props, null),
    }
    const jsx = (type, props, key) => ({ $$: 'element', type, props: props || {}, key })
    const seeds = {
      react,
      'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: react.Fragment },
      'react-dom': { createPortal: (children) => children },
      '@deepseek-ai/dsh-client-ui-primitives': {},
    }
    const built = build(['--entry', MONITOR_PATH, '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    monitorMod = simulateLoader(built.code, seeds).plugin
  })

  it('counts all working panes in kpis.working with local/remote split while keeping statusCounts mutually exclusive', () => {
    const now = Date.UTC(2026, 11, 1, 1, 0, 0)
    const emitter = new EventEmitter()
    const panes = [
      { id: 'w1:p1', agent: { kind: 'claude' }, status: 'working', stalled: true, stateSince: now - 240_000 },
      { id: 'w1:p2', agent: { kind: 'codex' }, status: 'working', stalled: true, stateSince: now - 300_000 },
      { id: 'm:gpu1:w1:p3', machine: 'gpu1', isRemote: true, agent: { kind: 'agy' }, status: 'working', stalled: true, stateSince: now - 400_000 },
      { id: 'm:gpu1:w1:p4', machine: 'gpu1', isRemote: true, agent: { kind: 'agy' }, status: 'working', stalled: true, stateSince: now - 420_000 },
      { id: 'm:gpu2:w1:p5', machine: 'gpu2', isRemote: true, agent: { kind: 'pi' }, status: 'working', stalled: true, stateSince: now - 500_000 },
    ]
    const service = {
      state: () => ({ ok: true, panes }),
      onChange: (fn) => {
        emitter.on('change', fn)
        return () => emitter.off('change', fn)
      },
    }
    const telemetry = new FleetTelemetry({ service, now: () => now })
    try {
      const snap = telemetry.snapshot('overview')
      assert.equal(snap.kpis.agents, 5)
      assert.equal(snap.kpis.working, 5, 'all 5 working panes must be counted in kpis.working')
      assert.equal(snap.kpis.workingActive, 0)
      assert.equal(snap.kpis.stalled, 5)
      assert.equal(snap.kpis.localAgents, 2)
      assert.equal(snap.kpis.remoteAgents, 3)
      assert.equal(snap.kpis.localWorking, 2)
      assert.equal(snap.kpis.remoteWorking, 3)

      // Donut partition stays mutually exclusive and sums to 5
      assert.deepEqual(snap.statusCounts, { working: 0, blocked: 0, done: 0, stalled: 5, idle: 0, offline: 0 })
      const machineWorkingSum = snap.machines.reduce((acc, m) => acc + m.working, 0)
      assert.equal(machineWorkingSum, snap.kpis.working)
    } finally {
      telemetry.stop()
    }
  })

  it('renders non-zero 运行中 and 活跃 Agent matching kpis.working and reconciles remote panes cleanly', { skip: !hasBun }, () => {
    const { MonitorView } = monitorMod
    const now = Date.UTC(2026, 11, 1, 1, 0, 0)

    // Case A: 5 working panes, ALL stalled -> TelemetryStrip & KPI must display 5 + stalled badge, NEVER 0!
    const stalledPanes = Array.from({ length: 5 }, (_, i) => ({
      id: `w1:p${i + 1}`,
      sessionTitle: `Worker ${i + 1}`,
      workspaceId: 'ws-1',
      workspaceLabel: 'fleet',
      status: 'working',
      stalled: true,
      stateSince: now - 300_000,
      outputAt: now - 240_000,
      agent: { kind: 'claude', display: 'Claude' },
    }))
    const stalledTelemetry = {
      ok: true,
      windowMs: 3_600_000,
      kpis: { agents: 5, working: 5, workingActive: 0, blocked: 0, done: 0, stalled: 5, localAgents: 5, remoteAgents: 0, localWorking: 5, remoteWorking: 0, longestBlockedMs: 0 },
      statusCounts: { working: 0, blocked: 0, done: 0, stalled: 5, idle: 0, offline: 0 },
    }
    const elA = renderTree(MonitorView({ state: { panes: stalledPanes }, telemetry: stalledTelemetry, now, perspective: 'overview' }))
    const treeA = collectTree(elA)

    const workingStripBtn = treeA.props.find((n) => n.props?.['data-telemetry-key'] === 'working')
    assert.ok(workingStripBtn, 'TelemetryStrip working button must exist')
    const stripTexts = collectTree(workingStripBtn.props.children).texts
    assert.ok(stripTexts.includes('运行中'))
    assert.ok(stripTexts.includes('5'), `TelemetryStrip working count must be 5, got: ${stripTexts.join(' | ')}`)
    assert.ok(stripTexts.some((t) => t.includes('停滞 5')), `stalled badge must be surfaced, got: ${stripTexts.join(' | ')}`)

    const kpiCards = treeA.props.filter((n) => typeof n.props?.className === 'string' && n.props.className.includes('dsh-fleet-kpi-card'))
    const activeKpiTexts = collectTree(kpiCards[0].props.children).texts
    assert.ok(activeKpiTexts.includes('活跃 Agent'))
    assert.ok(activeKpiTexts.includes('5'), `Active Agent KPI must be 5, got: ${activeKpiTexts.join(' | ')}`)
    assert.ok(activeKpiTexts.includes('停滞 5'))

    // Case B: Topbar state has 12 working panes (5 local + 7 remote) while stale telemetry only saw 5 local panes
    const mixedPanes = [
      ...stalledPanes,
      ...Array.from({ length: 7 }, (_, i) => ({
        id: `m:air:w1:r${i + 1}`,
        machine: 'air',
        isRemote: true,
        sessionTitle: `Remote ${i + 1}`,
        workspaceId: 'ws-remote',
        workspaceLabel: 'air-repo',
        status: 'working',
        stalled: false,
        stateSince: now - 60_000,
        outputAt: now - 2_000,
        agent: { kind: 'codex', display: 'Codex' },
      })),
    ]
    const elB = renderTree(MonitorView({ state: { panes: mixedPanes }, telemetry: stalledTelemetry, now, perspective: 'overview' }))
    const treeB = collectTree(elB)
    const stripB = collectTree(treeB.props.find((n) => n.props?.['data-telemetry-key'] === 'working').props.children).texts
    assert.ok(stripB.includes('12'), `Reconciled TelemetryStrip must display 12 working panes, got: ${stripB.join(' | ')}`)
    const kpiB = collectTree(
      treeB.props.filter((n) => typeof n.props?.className === 'string' && n.props.className.includes('dsh-fleet-kpi-card'))[0].props.children,
    ).texts
    assert.ok(kpiB.includes('12'), `Reconciled Active Agent KPI must display 12, got: ${kpiB.join(' | ')}`)
    assert.ok(kpiB.some((t) => t.includes('本机 5 · 远程 7')), `Must show local/remote split, got: ${kpiB.join(' | ')}`)
  })
})

/* ============================================================================
 * 2. Real Worktree Code Churn (+Additions / -Deletions)
 * ============================================================================ */

describe('V14 Fix 2: Real Worktree Code Churn from SessionBriefEngine -> Telemetry -> Chart', () => {
  it('parses git diff --shortstat variants deterministically', () => {
    assert.deepEqual(parseGitShortstat(' 3 files changed, 142 insertions(+), 28 deletions(-)\n'), {
      filesChanged: 3,
      additions: 142,
      deletions: 28,
    })
    assert.deepEqual(parseGitShortstat(' 1 file changed, 7 insertions(+)\n'), {
      filesChanged: 1,
      additions: 7,
      deletions: 0,
    })
    assert.deepEqual(parseGitShortstat(' 2 files changed, 19 deletions(-)\n'), {
      filesChanged: 2,
      additions: 0,
      deletions: 19,
    })
    assert.deepEqual(parseGitShortstat(''), { filesChanged: 0, additions: 0, deletions: 0 })
  })

  it('collects real unstaged & staged shortstat additions/deletions via scheduler + cacheHub and feeds codeChurn chart', async () => {
    clearCachedGitChurn()
    const { repoDir, git } = initTempGitRepo()
    const cacheHub = new CacheHub()
    const scheduler = new ProcessScheduler()

    const spawnCalls = []
    const trackedSpawn = (cmd, args, opts) => {
      spawnCalls.push({ cmd, args: [...args], shell: opts?.shell, optLocks: opts?.env?.GIT_OPTIONAL_LOCKS })
      return nodeSpawn(cmd, args, opts)
    }

    const engine = new SessionBriefEngine({ spawn: trackedSpawn, cacheHub, scheduler })

    // 1. Clean repo -> 0 additions, 0 deletions, 0 dirty, zero `git diff` calls
    const cleanMeta = await engine.getGitMeta(repoDir)
    assert.equal(cleanMeta.branch, 'feat/v14-churn')
    assert.equal(cleanMeta.dirtyCount, 0)
    assert.equal(cleanMeta.additions, 0)
    assert.equal(cleanMeta.deletions, 0)
    assert.equal(spawnCalls.some((c) => c.args[0] === 'diff'), false, 'clean repo should not spawn git diff')

    // 2. Unstaged modification (+4 insertions, -2 deletions)
    fs.writeFileSync(
      path.join(repoDir, 'src', 'index.js'),
      ['line 1', 'modified 2', 'modified 3', 'added 4', 'added 5', 'line 4', 'line 5'].join('\n') + '\n',
      'utf8',
    )
    const unstagedMeta = await engine.getGitMeta(repoDir, { force: true })
    assert.equal(unstagedMeta.dirtyCount, 1)
    assert.equal(unstagedMeta.additions, 4)
    assert.equal(unstagedMeta.deletions, 2)
    assert.ok(spawnCalls.every((c) => c.shell === false && c.optLocks === '0'))
    assert.ok(scheduler.stats().lanes['git-read'].completed >= 2)
    assert.ok(cacheHub.stats().byNs['git:status'])

    // 3. Stage the edit (clean unstaged, staged diff!) -> must read `git diff --cached --shortstat`
    git('add', 'src/index.js')
    const stagedMeta = await engine.getGitMeta(repoDir, { force: true })
    assert.equal(stagedMeta.dirtyCount, 1)
    assert.equal(stagedMeta.additions, 4)
    assert.equal(stagedMeta.deletions, 2)
    assert.ok(spawnCalls.some((c) => c.args.includes('--cached') && c.args.includes('--shortstat')))

    // 4. Refresh pane brief and verify FleetTelemetry -> buildCodeChurnOption receives real diverging bars
    const pane = {
      id: 'w1:churn',
      cwd: repoDir,
      branch: 'feat/v14-churn',
      agent: { kind: 'claude', name: 'churn-agent' },
      status: 'working',
      stalled: false,
      revision: 1,
    }
    const brief = await engine.refreshPane(pane, { force: true })
    assert.equal(brief.gitMeta.additions, 4)
    assert.equal(brief.gitMeta.deletions, 2)

    const emitter = new EventEmitter()
    const telemetry = new FleetTelemetry({
      service: {
        state: () => ({ ok: true, panes: [pane] }),
        onChange: (fn) => {
          emitter.on('change', fn)
          return () => emitter.off('change', fn)
        },
      },
      sessionBriefEngine: engine,
      getGitChurn: () => [],
      now: () => Date.UTC(2026, 11, 1, 1, 5, 0),
    })
    try {
      const snap = telemetry.snapshot('delivery')
      assert.equal(snap.codeChurn.length, 1)
      assert.equal(snap.codeChurn[0].additions, 4)
      assert.equal(snap.codeChurn[0].deletions, 2)
      assert.equal(snap.codeChurn[0].filesChanged, 1)
    } finally {
      telemetry.stop()
    }
  })
})

/* ============================================================================
 * 3. Real Multi-Segment Agent Turn Trace Spans
 * ============================================================================ */

describe('V14 Fix 3: Real Multi-Segment Agent Turn Trace Spans', () => {
  it('extracts multi-color per-turn spans from JSONL transcripts, caps at 12 turns, and feeds traceSpans', async () => {
    const t0 = Date.UTC(2026, 11, 1, 1, 10, 0)
    const records = [
      {
        type: 'user',
        timestamp: new Date(t0).toISOString(),
        message: { role: 'user', content: 'Fix telemetry charts and run tests' },
      },
      {
        type: 'assistant',
        timestamp: new Date(t0 + 1200).toISOString(),
        message: {
          id: 'msg-1',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 1500, cache_read_input_tokens: 8500, output_tokens: 320 },
          content: [
            { type: 'thinking', thinking: 'Inspecting telemetry.js first' },
            { type: 'tool_use', id: 'tc-read', name: 'read_file', input: { file_path: 'lib/fleet/telemetry.js' } },
          ],
        },
      },
      {
        type: 'user',
        timestamp: new Date(t0 + 1500).toISOString(),
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tc-read', content: 'ok' }],
        },
      },
      {
        type: 'assistant',
        timestamp: new Date(t0 + 2400).toISOString(),
        message: {
          id: 'msg-2',
          model: 'claude-sonnet-4-5',
          usage: { input_tokens: 400, cache_read_input_tokens: 9200, output_tokens: 410 },
          content: [
            { type: 'tool_use', id: 'tc-edit', name: 'edit_file', input: { file_path: 'lib/fleet/telemetry.js' } },
          ],
        },
      },
      {
        type: 'user',
        timestamp: new Date(t0 + 2850).toISOString(),
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tc-edit', content: 'patched' }],
        },
      },
      {
        type: 'assistant',
        timestamp: new Date(t0 + 3500).toISOString(),
        message: {
          id: 'msg-3',
          model: 'claude-sonnet-4-5',
          content: [
            { type: 'tool_use', id: 'tc-bash', name: 'bash', input: { command: 'node --test' } },
            { type: 'tool_use', id: 'tc-mcp', name: 'mcp__docs__search', input: { query: 'echarts' } },
          ],
        },
      },
      {
        type: 'user',
        timestamp: new Date(t0 + 5200).toISOString(),
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'tc-bash', durationMs: 1400, content: 'pass' },
            { type: 'tool_result', tool_use_id: 'tc-mcp', durationMs: 300, content: 'docs' },
          ],
        },
      },
      {
        type: 'system',
        subtype: 'turn_duration',
        timestamp: new Date(t0 + 5600).toISOString(),
        durationMs: 5600,
      },
    ]

    const metrics = computeMetricsFromRecords(records, { kind: 'claude' })
    assert.equal(metrics.recentTurns.length, 1)
    const turn = metrics.recentTurns[0]
    assert.equal(turn.id, 'turn-1')
    assert.match(turn.label, /Fix telemetry charts/)
    assert.equal(turn.startedAt, t0)
    assert.ok(turn.totalMs >= 5200)

    const kinds = new Set(turn.spans.map((s) => s.kind))
    assert.ok(kinds.has('llm'), 'must contain llm span')
    assert.ok(kinds.has('read'), 'must contain read span')
    assert.ok(kinds.has('edit'), 'must contain edit span')
    assert.ok(kinds.has('bash'), 'must contain bash span')
    assert.ok(kinds.has('mcp'), 'must contain mcp span')

    // Verify 12-turn cap
    const manyRecords = []
    for (let i = 0; i < 16; i += 1) {
      const base = t0 + i * 10_000
      manyRecords.push({ type: 'user', timestamp: new Date(base).toISOString(), message: { role: 'user', content: `Turn task ${i + 1}` } })
      manyRecords.push({
        type: 'assistant',
        timestamp: new Date(base + 500).toISOString(),
        message: { id: `m-${i}`, content: [{ type: 'tool_use', id: `c-${i}`, name: 'grep', input: { pattern: 'foo' } }] },
      })
      manyRecords.push({
        type: 'user',
        timestamp: new Date(base + 800).toISOString(),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `c-${i}`, content: 'ok' }] },
      })
    }
    const capped = computeMetricsFromRecords(manyRecords, { kind: 'claude' })
    assert.equal(capped.recentTurns.length, 12, 'recentTurns must be capped at last 12 turns')
    assert.equal(capped.recentTurns[0].turnIndex, 5)
    assert.equal(capped.recentTurns[11].turnIndex, 16)
    assert.ok(capped.recentTurns[11].spans.some((s) => s.kind === 'search'))

    // Wire real JSONL file through PaneMetricsEngine -> FleetTelemetry -> normalizeTraceWaterfall
    const home = makeTempDir('dsh-v14-metrics-home-')
    const claudeDir = path.join(home, '.claude', 'projects', 'demo')
    fs.mkdirSync(claudeDir, { recursive: true })
    const transcriptFile = path.join(claudeDir, 'session-v14.jsonl')
    fs.writeFileSync(transcriptFile, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')

    const metricsEngine = new PaneMetricsEngine({
      home,
      locateTranscript: () => ({ path: transcriptFile }),
      now: () => t0 + 6000,
    })
    const pane = {
      id: 'w1:trace',
      sessionTitle: 'Trace Worker',
      agent: { kind: 'claude', name: 'claude-trace' },
      status: 'working',
      stalled: false,
      stateSince: t0,
    }
    const pm = await metricsEngine.getPaneMetrics(pane)
    assert.equal(pm.available, true)
    assert.equal(pm.recentTurns.length, 1)

    const emitter = new EventEmitter()
    const telemetry = new FleetTelemetry({
      service: {
        state: () => ({ ok: true, panes: [pane] }),
        onChange: (fn) => {
          emitter.on('change', fn)
          return () => emitter.off('change', fn)
        },
      },
      metricsEngine,
      now: () => t0 + 6000,
    })
    try {
      const snap = telemetry.snapshot('delivery')
      const spans = Array.isArray(snap.traceSpans) ? snap.traceSpans : []
      assert.ok(spans.length >= 5, `expected multi-segment spans, got ${spans.length}`)
      const kinds = new Set(spans.map((s) => s.kind))
      assert.ok(kinds.has('read'))
      assert.ok(kinds.has('edit'))
      assert.ok(kinds.has('bash'))
      assert.ok(kinds.has('mcp'))
    } finally {
      telemetry.stop()
    }
  })
})

/* ============================================================================
 * 4. Monotone Reliability Funnel
 * ============================================================================ */

describe('V14 Fix 4: Strict Monotone Reliability Funnel', () => {
  it('never mixes raw tool calls (10,382) into turn-count stages (294) and enforces strict monotone rates <= 100%', () => {
    const now = Date.UTC(2026, 11, 1, 1, 20, 0)
    const emitter = new EventEmitter()
    const panes = [
      { id: 'w1:p1', agent: { kind: 'claude' }, status: 'working', stalled: false, stateSince: now - 30_000, checks: { gate: 'passed' } },
      { id: 'w1:p2', agent: { kind: 'codex' }, status: 'blocked', stalled: false, stateSince: now - 20_000, checks: { gate: 'none' } },
      { id: 'w1:p3', agent: { kind: 'agy' }, status: 'done', stalled: false, stateSince: now - 10_000, checks: { gate: 'passed' } },
      { id: 'w1:p4', agent: { kind: 'pi' }, status: 'working', stalled: true, stateSince: now - 240_000, checks: { gate: 'failed' } },
      { id: 'w1:p5', agent: { kind: 'claude' }, status: 'idle', stalled: false, stateSince: now - 600_000, checks: { gate: 'none' } },
    ]
    const metricsEngine = {
      getCachedSummary: () => [
        { paneId: 'w1:p1', activity: { turns: 120, toolCalls: 4200 }, toolErrors: 20, completedTurns: 119 },
        { paneId: 'w1:p2', activity: { turns: 80, toolCalls: 3100 }, toolErrors: 15, completedTurns: 79 },
        { paneId: 'w1:p3', activity: { turns: 64, toolCalls: 2082 }, toolErrors: 5, completedTurns: 64 },
        { paneId: 'w1:p4', activity: { turns: 30, toolCalls: 1000 }, toolErrors: 10, completedTurns: 28 },
      ],
    }

    const telemetry = new FleetTelemetry({
      service: {
        state: () => ({ ok: true, panes }),
        onChange: (fn) => {
          emitter.on('change', fn)
          return () => emitter.off('change', fn)
        },
      },
      metricsEngine,
      now: () => now,
    })
    try {
      const snap = telemetry.snapshot('delivery')
      const rf = snap.reliabilityFunnel
      assert.ok(Array.isArray(rf.stages))
      assert.equal(rf.stages.length, 4)

      // Strict monotonicity across all stages: count <= previous.count, 0 <= rate <= 100
      for (let i = 0; i < rf.stages.length; i += 1) {
        const st = rf.stages[i]
        assert.ok(st.count >= 0, `stage ${st.key} count must be >= 0`)
        assert.ok(st.rate >= 0 && st.rate <= 100, `stage ${st.key} rate (${st.rate}%) must be within 0..100%`)
        if (i > 0) {
          assert.ok(
            st.count <= rf.stages[i - 1].count,
            `stage ${st.key} (${st.count}) must be <= previous stage (${rf.stages[i - 1].count})`,
          )
          assert.ok(
            st.rate <= rf.stages[i - 1].rate,
            `stage ${st.key} rate (${st.rate}) must be <= previous stage rate (${rf.stages[i - 1].rate})`,
          )
        }
      }

      // Clean metadata carries tool call volume & reliability counters separately
      assert.equal(rf.toolCallsTotal, 10_382)
      assert.equal(rf.toolSuccessRate, 99.5)
      assert.ok(rf.errorCount >= 2)
      assert.equal(rf.interruptedCount, 0)
    } finally {
      telemetry.stop()
    }
  })
})

/* ============================================================================
 * 5. Zero ECharts `alignTicks` Console Warning Audit
 * ============================================================================ */

describe('V25 Phase 3B: ECharts & chart-options.js removed', () => {
  it('verifies chart-options.js and echarts-suite.jsx no longer exist', () => {
    assert.equal(fs.existsSync(path.join(ROOT, 'src/fleet/chart-options.js')), false)
    assert.equal(fs.existsSync(path.join(ROOT, 'src/fleet/echarts-suite.jsx')), false)
  })
})
