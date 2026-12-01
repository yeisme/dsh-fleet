import { before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'
import { scanText } from './helpers/hard-rules.mjs'

const FLEET_VIEW_PATH = join(ROOT, 'src/app/fleet-view-impl.jsx')
const STAGE_PATH = join(ROOT, 'src/fleet/stage.jsx')
const DOCK_PATH = join(ROOT, 'src/fleet/composer-dock.jsx')
const APPROVAL_PATH = join(ROOT, 'src/fleet/approval-inbox.jsx')
const WORKBENCH_CSS_PATH = join(ROOT, 'src/ui/styles/12-workbench.css')
const COMPOSER_CSS_PATH = join(ROOT, 'src/ui/styles/12d-composer.css')

function makeRenderSeeds() {
  const react = permissiveReact()
  react.useState = (initial) => [typeof initial === 'function' ? initial() : initial, () => {}]
  react.useMemo = (fn) => fn()
  react.useCallback = (fn) => fn
  react.useEffect = () => {}
  react.useLayoutEffect = () => {}
  react.useRef = (initial) => ({ current: initial })
  react.memo = (comp) => comp
  const makeEl = (type, props) => ({ $$: 'el', type, props: props ?? {} })
  return {
    ...Object.fromEntries(SEEDS.map((spec) => [spec, {}])),
    react,
    'react/jsx-runtime': {
      jsx: makeEl,
      jsxs: makeEl,
      Fragment: Symbol.for('react.fragment'),
    },
    'react-dom': { createPortal: (node) => ({ $$portal: true, node }) },
    '@tanstack/react-virtual': { useVirtualizer: () => ({}) },
  }
}

function collectNodes(node, predicate, out = [], depth = 0) {
  if (depth > 30 || node == null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, predicate, out, depth + 1)
    return out
  }
  if (node.$$portal) return collectNodes(node.node, predicate, out, depth + 1)
  if (predicate(node)) out.push(node)
  const children = node.props?.children
  if (children !== undefined) collectNodes(children, predicate, out, depth + 1)
  return out
}

function textOf(node, depth = 0) {
  if (depth > 30 || node == null) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((c) => textOf(c, depth + 1)).join('')
  if (typeof node === 'object') {
    if (node.$$portal) return textOf(node.node, depth + 1)
    return textOf(node.props?.children, depth + 1)
  }
  return ''
}

describe('V15 Topbar & Workbench — Static CSS & Copy Contracts', () => {
  const fleetViewSrc = readFileSync(FLEET_VIEW_PATH, 'utf8')
  const stageSrc = readFileSync(STAGE_PATH, 'utf8')
  const dockSrc = readFileSync(DOCK_PATH, 'utf8')
  const approvalSrc = readFileSync(APPROVAL_PATH, 'utf8')
  const workbenchCss = readFileSync(WORKBENCH_CSS_PATH, 'utf8')
  const composerCss = readFileSync(COMPOSER_CSS_PATH, 'utf8')

  it('defines opaque topbar overflow menu and stage header zero-overlap rules in 12-workbench.css', () => {
    assert.match(workbenchCss, /\.dsh-fleet-topbar\{[^}]*overflow:visible/)
    assert.match(workbenchCss, /\.dsh-fleet-topbar-overflow\{[^}]*background:var\(--fl-bg-popover-solid,var\(--fleet-bg\)\)/)
    assert.match(workbenchCss, /\.dsh-fleet-stage-header\{[^}]*gap:12px/)
    assert.match(workbenchCss, /\.dsh-fleet-stage-title-wrap\{[^}]*flex:1 1 0;min-width:0;overflow:hidden/)
    assert.match(workbenchCss, /\.dsh-fleet-stage-title\{[^}]*min-width:0;overflow:hidden/)
    assert.match(workbenchCss, /\.dsh-fleet-stage-git-pill\{[^}]*max-width:148px[^}]*overflow:hidden[^}]*text-overflow:ellipsis/)
    assert.match(workbenchCss, /\.dsh-fleet-stage-actions\{[^}]*flex-shrink:0/)
    assert.equal(/backdrop-?filter/i.test(workbenchCss), false)
    assert.equal(workbenchCss.includes('--dsw-'), false)
  })

  it('defines @container responsive priority collapse on ComposerDock in 12d-composer.css', () => {
    assert.match(composerCss, /\.dsh-fleet-dock\{[^}]*container-type:inline-size[^}]*gap:10px/)
    assert.match(composerCss, /\.dsh-fleet-dock-left\{[^}]*flex:1 1 0;min-width:0;overflow:hidden/)
    assert.match(composerCss, /\.dsh-fleet-dock-right\{[^}]*flex:0 0 auto;max-width:46%;min-width:0/)
    assert.match(composerCss, /@container\s*\(max-width:680px\)\{[^}]*\.dsh-fleet-dock-verbose[^}]*\.dsh-fleet-dock-pill--branch\{display:none\}\}/)
    assert.match(composerCss, /@container\s*\(max-width:520px\)\{[^}]*\.dsh-fleet-runtime-verbose\{display:none\}\}/)
    assert.equal(/backdrop-?filter/i.test(composerCss), false)
    assert.equal(composerCss.includes('--dsw-'), false)
  })

  it('unifies plain engineering copy and removes violet hexes from ComposerDock', () => {
    assert.equal(fleetViewSrc.includes('+ 派活 (Spawn Agent)'), false, 'must replace bilingual Spawn Agent label')
    assert.equal(fleetViewSrc.includes('钉到右栏 Pane'), false, 'must replace 钉到右栏 Pane with 固定到右栏')
    assert.equal(fleetViewSrc.includes('等你'), false, 'must unify 等你 to 待审批')
    assert.ok(fleetViewSrc.includes('新建 Agent'), 'SpawnAgentDrawer should use 新建 Agent')
    assert.ok(fleetViewSrc.includes('固定到右栏'), 'overflow menu and context menu should use 固定到右栏')
    assert.ok(fleetViewSrc.includes('data-fleet-topbar-more=""'), 'topbar overflow trigger attribute required')
    assert.ok(fleetViewSrc.includes('dsh-fleet-topbar-overflow'), 'topbar overflow popover class required')

    assert.equal(dockSrc.includes('#5856d6'), false, 'composer-dock.jsx must not hardcode violet #5856d6')
    assert.ok(dockSrc.includes('var(--fleet-chart-sys, #475569)'), 'composer-dock.jsx should use slate --fleet-chart-sys')
    assert.ok(dockSrc.includes('dsh-fleet-dock-verbose'), 'composer-dock.jsx should mark verbose telemetry suffixes')
    assert.ok(dockSrc.includes('dsh-fleet-runtime-verbose'), 'composer-dock.jsx should mark verbose runtime chips')

    for (const [label, src] of [
      ['fleet-view-impl.jsx', fleetViewSrc],
      ['stage.jsx', stageSrc],
      ['composer-dock.jsx', dockSrc],
      ['approval-inbox.jsx', approvalSrc],
    ]) {
      const hits = scanText(label, src)
      assert.deepEqual(hits, [], `${label} violated hard rules: ${JSON.stringify(hits)}`)
    }
  })
})

describe('V15 Topbar & Workbench — Component Behavior', { skip: !hasBun && 'bun is not installed' }, () => {
  let stageMod
  let dockMod
  let fleetMod

  before(() => {
    const stageOut = build(['--entry', STAGE_PATH, '--no-legacy'])
    assert.equal(stageOut.status, 0, stageOut.stderr)
    const dockOut = build(['--entry', DOCK_PATH, '--no-legacy'])
    assert.equal(dockOut.status, 0, dockOut.stderr)
    const fleetOut = build(['--entry', FLEET_VIEW_PATH, '--no-legacy'])
    assert.equal(fleetOut.status, 0, fleetOut.stderr)
    stageMod = simulateLoader(stageOut.code, makeRenderSeeds(), { fileName: 'v15-stage.bundle.js' }).plugin
    dockMod = simulateLoader(dockOut.code, makeRenderSeeds(), { fileName: 'v15-dock.bundle.js' }).plugin
    fleetMod = simulateLoader(fleetOut.code, makeRenderSeeds(), { fileName: 'v15-fleet.bundle.js' }).plugin
  })

  it('deduplicateBranchWorktree merges identical or containing worktree into a single pill', () => {
    const { deduplicateBranchWorktree } = stageMod
    assert.equal(typeof deduplicateBranchWorktree, 'function')

    const same = deduplicateBranchWorktree('feat/v12-ui-acp-bots-design', 'feat/v12-ui-acp-bots-design')
    assert.equal(same.branch, 'feat/v12-ui-acp-bots-design')
    assert.equal(same.worktree, null)
    assert.equal(same.combined, true)

    const contains = deduplicateBranchWorktree('feat/v15', 'dsh-fleet-feat/v15')
    assert.equal(contains.branch, 'feat/v15')
    assert.equal(contains.worktree, null)
    assert.equal(contains.combined, true)

    const distinct = deduplicateBranchWorktree('main', 'wt-alpha')
    assert.equal(distinct.branch, 'main')
    assert.equal(distinct.worktree, 'wt-alpha')
    assert.equal(distinct.combined, false)

    const empty = deduplicateBranchWorktree('', '')
    assert.equal(empty.branch, null)
    assert.equal(empty.worktree, null)
  })

  it('Stage renders only ONE git pill when pane.worktree equals pane.branch', () => {
    const { Stage } = stageMod
    const pane = {
      id: 'w1:p1',
      title: 'Agent Alpha',
      status: 'working',
      stateSince: Date.now() - 10_000,
      writable: true,
      branch: 'feat/v12-ui-acp-bots-design',
      worktree: 'feat/v12-ui-acp-bots-design',
      cwd: '/tmp/repo',
      workspaceLabel: 'ws',
      tabLabel: 'tab',
      agent: { kind: 'claude', name: 'alpha' },
    }
    const tree = Stage({
      pane,
      panes: [pane],
      now: Date.now(),
      seen: {},
      activeTab: 'transcript',
      onTabChange: () => {},
      framesData: { ok: true, source: 'transcript', frames: [] },
      framesLoading: false,
      onLoadEarlier: () => {},
      screenData: null,
      screenLoading: false,
      onRefreshScreen: () => {},
      onAct: async () => ({ ok: true }),
      onHandoff: async () => ({ ok: true }),
      inspectorOpen: false,
      onToggleInspector: () => {},
    })

    const gitPills = collectNodes(
      tree,
      (n) => typeof n.props?.className === 'string' && n.props.className.includes('dsh-fleet-stage-git-pill'),
    )
    assert.equal(gitPills.length, 1, 'duplicate branch/worktree must collapse into 1 pill')
    assert.equal(textOf(gitPills[0]), 'feat/v12-ui-acp-bots-design')
  })

  it('ComposerDock wraps verbose telemetry suffixes and runtime mode/profile chips for container collapse', () => {
    const { ComposerDock } = dockMod
    const tree = ComposerDock({
      pane: { id: 'w1:p1', branch: 'feat/v15', agent: { kind: 'codex' } },
      metrics: {
        activity: { turns: 3, steps: 8, toolCalls: 4, decodeTokPerSec: 45 },
        usage: { totalTokens: 12400, cacheHitPercent: 84 },
        context: { percent: 42, usedTokens: 42000, windowTokens: 100000 },
      },
      runtimeInfo: { mode: 'auto', modeTone: 'info', profile: 'Orchestrator', model: 'GPT-5', effort: 'high' },
    })

    const dockVerbose = collectNodes(
      tree,
      (n) => typeof n.props?.className === 'string' && n.props.className.includes('dsh-fleet-dock-verbose'),
    )
    assert.equal(dockVerbose.length, 2, 'tok/s and cacheHitPercent should be wrapped in .dsh-fleet-dock-verbose')

    const runtimeVerbose = collectNodes(
      tree,
      (n) => typeof n.props?.className === 'string' && n.props.className.includes('dsh-fleet-runtime-verbose'),
    )
    assert.ok(runtimeVerbose.length >= 2, 'mode and profile should be wrapped in .dsh-fleet-runtime-verbose')
  })

  it('FleetView topbar renders at most 4 right-cluster controls with overflow button trigger', () => {
    const { FleetView } = fleetMod
    const stubTransport = { subscribe: () => () => {}, close: () => {}, getMachines: async () => ({ ok: true, machines: [] }) }
    const tree = FleetView({ transport: stubTransport })

    const rightCluster = collectNodes(
      tree,
      (n) => typeof n.props?.className === 'string' && n.props.className.includes('dsh-fleet-topbar-right'),
    )
    assert.equal(rightCluster.length, 1, 'should render single .dsh-fleet-topbar-right cluster')

    const directChildren = (Array.isArray(rightCluster[0].props.children)
      ? rightCluster[0].props.children
      : [rightCluster[0].props.children]
    ).filter(Boolean)
    assert.equal(directChildren.length, 4, 'topbar right cluster must have at most 4 visible controls')

    const moreBtn = collectNodes(
      rightCluster[0],
      (n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-fleet-topbar-more'),
    )
    assert.equal(moreBtn.length, 1, 'should render overflow button with data-fleet-topbar-more')
    assert.equal(moreBtn[0].props['aria-haspopup'], 'menu')
    assert.equal(moreBtn[0].props['aria-expanded'], false)

    const rightText = textOf(rightCluster[0])
    assert.equal(rightText.includes('⌘⇧A'), false, '⌘⇧A should move to title, not button text')
    assert.equal(rightText.includes('⌘⌥A'), false, '⌘⌥A should move to title, not button text')
  })
})
