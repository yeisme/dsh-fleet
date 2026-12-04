import test, { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { simulateLoader } from './helpers/loader-sim.mjs'

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
/** Values built inside the loader's VM realm have foreign prototypes: compare them as plain JSON. */
const plain = (value) => JSON.parse(JSON.stringify(value))

const NOW = 1_800_000_000_000
const MIN = 60_000
const AGENT = (kind = 'claude') => ({ kind, name: null, display: kind, session: null, interactiveReady: true })
const pane = (id, overrides = {}) => ({
  id,
  agent: AGENT(overrides.kind ?? 'claude'),
  status: 'idle',
  completionSeq: 0,
  stateSince: NOW - 10 * MIN,
  outputAt: NOW - MIN,
  workspaceLabel: 'demo',
  revision: 3,
  writable: true,
  ...overrides,
})

/* ---------------------------------------------------------------------------------- pure roster model */

describe('V26 command desk roster model', { skip: !hasBun && 'bun is not installed' }, () => {
  let dir
  let mod
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-v26-desk-'))
    const entry = join(dir, 'entry.js')
    writeFileSync(entry, [
      `export * from ${JSON.stringify(join(ROOT, 'src/features/live/roster-model.js'))}`,
      `export { suggestWall, WALL_MAX } from ${JSON.stringify(join(ROOT, 'src/features/live/watch-wall.jsx'))}`,
      `export { paneStateLabel, formatSince } from ${JSON.stringify(join(ROOT, 'src/ui/viewport/agent-viewport.jsx'))}`,
      `export { composerBlockReason, PROMPT_MAX_CHARS, ANSWER_MAX_CHARS } from ${JSON.stringify(join(ROOT, 'src/ui/viewport/takeover-composer.jsx'))}`,
    ].join('\n'))
    const built = build(['--entry', entry, '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    const react = {
      createElement: () => null,
      Fragment: Symbol.for('react.fragment'),
      useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
      useEffect: () => {},
      useMemo: (fn) => fn(),
      useCallback: (fn) => fn,
      useRef: (v) => ({ current: v }),
      useSyncExternalStore: (_s, get) => get(),
      lazy: (fn) => fn,
      Suspense: () => null,
      forwardRef: (fn) => fn,
      memo: (fn) => fn,
    }
    const { plugin } = simulateLoader(built.code, {
      react,
      'react/jsx-runtime': { jsx: () => null, jsxs: () => null, Fragment: Symbol.for('react.fragment') },
      'react-dom': { createPortal: () => null },
    }, { fileName: 'v26-desk.js' })
    mod = plugin
  })
  after(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

  it('puts agents that need you first, then just-finished, then machine → workspace; stalled folded; shells only counted', () => {
    const panes = [
      pane('w1:a', { status: 'working', stateSince: NOW - 2 * MIN, outputAt: NOW - 30_000, workspaceLabel: 'lares' }),
      pane('w1:b', { status: 'blocked', workspaceLabel: 'lares' }),
      pane('w1:c', { status: 'done', completionSeq: 4, workspaceLabel: 'muweave' }),
      pane('w1:d', { status: 'working', outputAt: NOW - 10 * MIN, workspaceLabel: 'muweave' }),
      pane('r:e', { status: 'idle', isRemote: true, machine: 's101', workspaceLabel: 'game' }),
      pane('w1:f', { status: 'idle', pendingPermission: { requestId: 'q1', title: 'Edit file' } }),
      { id: 'w1:shell', agent: null, status: 'idle' },
    ]
    const roster = mod.buildRoster({ panes, seen: {}, now: NOW })
    assert.deepEqual(plain(roster.sections.map((s) => s.id)), ['needs-you', 'unread', 'machine:local', 'machine:s101', 'stalled'])
    assert.deepEqual(plain(roster.sections[0].panes.map((p) => p.id).sort()), ['w1:b', 'w1:f'])
    assert.deepEqual(plain(roster.sections[1].panes.map((p) => p.id)), ['w1:c'])
    assert.equal(roster.sections.find((s) => s.id === 'stalled').defaultCollapsed, true)
    assert.equal(roster.shells, 1)
    assert.equal(roster.counts.needs, 2)
    // stalled is folded: not in the j/k order unless expanded
    assert.equal(mod.visibleOrder(roster).includes('w1:d'), false)
    assert.equal(mod.visibleOrder(roster, { stalled: false }).includes('w1:d'), true)
    assert.equal(mod.machineName('local'), '本机')
  })

  it('filters (需要你 / 运行中) and multi-word search narrow the roster', () => {
    const panes = [
      pane('w1:a', { status: 'working', stateSince: NOW - MIN, outputAt: NOW - 10_000, title: 'fix login bug', branch: 'feat/auth' }),
      pane('w1:b', { status: 'blocked', title: 'deploy docs' }),
      pane('w1:c', { status: 'idle', title: 'refactor parser' }),
    ]
    assert.deepEqual(plain(mod.buildRoster({ panes, now: NOW, filter: 'needs' }).order), ['w1:b'])
    assert.deepEqual(plain(mod.buildRoster({ panes, now: NOW, filter: 'working' }).order.sort()), ['w1:a', 'w1:b'])
    assert.deepEqual(plain(mod.buildRoster({ panes, now: NOW, query: 'login auth' }).order), ['w1:a'])
    assert.deepEqual(plain(mod.buildRoster({ panes, now: NOW, query: 'nothing-matches' }).sections), [])
  })

  it('swimlane segments are clipped to the 60-minute window and expressed as fractions', () => {
    const lane = { segments: [
      { status: 'idle', from: NOW - 90 * MIN, to: NOW - 45 * MIN },
      { status: 'working', from: NOW - 45 * MIN, to: NOW - 15 * MIN },
      { status: 'blocked', from: NOW - 15 * MIN, to: NOW },
    ] }
    const segs = mod.laneSegments(lane, { now: NOW })
    assert.equal(segs.length, 3)
    assert.equal(segs[0].left, 0)
    assert.ok(Math.abs(segs[0].width - 0.25) < 1e-9)
    assert.ok(Math.abs(segs[1].left - 0.25) < 1e-9 && Math.abs(segs[1].width - 0.5) < 1e-9)
    assert.ok(Math.abs(segs[2].left - 0.75) < 1e-9 && Math.abs(segs[2].width - 0.25) < 1e-9)
    assert.deepEqual(plain(mod.laneSegments(null, { now: NOW })), [])
  })

  it('watch wall keeps the chosen agents and fills empty slots with the most attention-worthy, max 4', () => {
    assert.equal(mod.WALL_MAX, 4)
    assert.deepEqual(plain(mod.suggestWall(['x'], ['a', 'x', 'b', 'c', 'd'])), ['x', 'a', 'b', 'c'])
    assert.deepEqual(plain(mod.suggestWall([], ['a'])), ['a'])
    assert.deepEqual(plain(mod.suggestWall(['a', 'a', 'b'], [])), ['a', 'b'])
  })

  it('one vocabulary for state and one duration format', () => {
    assert.equal(mod.paneStateLabel(pane('a', { status: 'blocked' }), { now: NOW }).label, '需要你')
    assert.equal(mod.paneStateLabel(pane('a', { status: 'idle', pendingPermission: { requestId: 1 } }), { now: NOW }).label, '需要你')
    assert.equal(mod.paneStateLabel(pane('a', { status: 'working', outputAt: NOW - 10 * MIN }), { now: NOW }).label, '可能卡住')
    assert.equal(mod.paneStateLabel(pane('a', { status: 'working', outputAt: NOW - 10_000 }), { now: NOW }).label, '运行中')
    assert.equal(mod.paneStateLabel(pane('a', { status: 'done', completionSeq: 2 }), { now: NOW, seen: {} }).key, 'unread')
    assert.equal(mod.paneStateLabel(pane('a', { status: 'done', completionSeq: 2 }), { now: NOW, seen: { a: 2 } }).key, 'done')
    assert.equal(mod.formatSince(20_000), '刚刚')
    assert.equal(mod.formatSince(3 * MIN), '3 分钟')
    assert.equal(mod.formatSince(125 * MIN), '2 小时')
    assert.equal(mod.formatSince(3 * 24 * 60 * MIN), '3 天')
  })

  it('takeover composer: contract limits and a stated reason whenever it is disabled', () => {
    assert.equal(mod.PROMPT_MAX_CHARS, 20000)
    assert.equal(mod.ANSWER_MAX_CHARS, 2000)
    assert.equal(mod.composerBlockReason(pane('a')), null)
    assert.equal(mod.composerBlockReason({ id: 's', agent: null }), '普通终端不可接管')
    assert.equal(mod.composerBlockReason(pane('a', { writable: false, writableReason: 'policy-read-only' })), '写策略为只读')
    assert.match(mod.composerBlockReason(pane('a', { writable: false, writableReason: 'odd' })), /odd/)
    assert.equal(mod.composerBlockReason(null), '没有选中的 Agent')
  })
})

/* ---------------------------------------------------------------------------------- source guarantees */

test('V26 the Live view is the command desk; BI moved to Nodes → 诊断与用量; no page bounce', () => {
  const fv = read('src/app/fleet-view-impl.jsx')
  assert.ok(fv.includes('<LiveConsole'), 'live view mounts the command desk')
  assert.ok(fv.includes("id: 'usage'") && fv.includes("title: '诊断与用量'"), 'monitor dashboard lives in Nodes')
  assert.equal(fv.includes('data-fleet-live-sub'), false, 'the 运行概览/拓扑结构 sub-tabs are gone')
  assert.ok(/handledJumpRef/.test(fv), 'external jump signals are consumed once')
  const jumpBlock = fv.slice(fv.indexOf('const jumpNextAttention = useCallback'), fv.indexOf('const viewAgent = useCallback'))
  assert.equal(jumpBlock.includes('handleOpenNativeChat'), false, '下一个待处理 selects on the desk instead of leaving the page')
})

test('V26 terminal tab never falls back to a LOCAL shell for a remote or read-only agent', () => {
  const tui = read('src/fleet/interactive-tui.jsx')
  assert.ok(tui.includes("const safeMode = (mode) => (mode === 'herdr-attach' && (isRemotePane || !writable) ? 'herdr' : mode)"))
  assert.ok(tui.includes("return pane?.agent ? 'herdr' : 'pty-shell'"))
})

test('V26 one viewport component: right pane and desk share the same data path and approval card', () => {
  const pv = read('src/fleet/pane-view.jsx')
  const av = read('src/ui/viewport/agent-viewport.jsx')
  for (const src of [pv, av]) {
    assert.ok(src.includes('useAgentSurface('))
    assert.ok(src.includes('<ApprovalCard'))
    assert.ok(src.includes('<TakeoverComposer'))
  }
  assert.ok(read('src/fleet/session-surface.jsx').includes('renderApproval'))
})

test('V26 desk styles: no invalid hairline colors, no backdrop-filter, 13 files', () => {
  const dir = new URL('../src/ui/styles/', import.meta.url)
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.css'))
  assert.equal(files.length, 13)
  for (const file of files) {
    const css = fs.readFileSync(new URL(file, dir), 'utf8')
    assert.equal(/solid var\(--fl-hairline/.test(css), false, `${file}: --fl-hairline is a width token, not a color`)
    assert.equal(css.includes('backdrop-filter'), false, file)
  }
})
