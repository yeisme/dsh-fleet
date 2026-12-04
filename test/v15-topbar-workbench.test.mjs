import { before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'
import { scanText } from './helpers/hard-rules.mjs'
import { deduplicateBranchWorktree } from '../src/fleet/pane-helpers.js'

const FLEET_VIEW_PATH = join(ROOT, 'src/app/fleet-view-impl.jsx')
const APPROVAL_PATH = join(ROOT, 'src/fleet/approval-inbox.jsx')
const PANE_VIEW_PATH = join(ROOT, 'src/fleet/pane-view.jsx')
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

describe('V15 Topbar & Shell — Static CSS & Copy Contracts', () => {
  const fleetViewSrc = readFileSync(FLEET_VIEW_PATH, 'utf8')
  const paneViewSrc = readFileSync(PANE_VIEW_PATH, 'utf8')
  const approvalSrc = readFileSync(APPROVAL_PATH, 'utf8')
  const workbenchCss = readFileSync(WORKBENCH_CSS_PATH, 'utf8')
  const composerCss = readFileSync(COMPOSER_CSS_PATH, 'utf8')

  it('defines opaque topbar overflow menu rules in 12-workbench.css', () => {
    assert.match(workbenchCss, /\.dsh-fleet-topbar\{[^}]*overflow:visible/)
    assert.match(workbenchCss, /\.dsh-fleet-topbar-overflow\{[^}]*background:var\(--fl-bg-popover-solid,var\(--fleet-bg\)\)/)
    assert.equal(/backdrop-?filter/i.test(workbenchCss), false)
    assert.equal(workbenchCss.includes('--dsw-'), false)
  })

  it('keeps 12d-composer.css responsive rules within budget and hard rules', () => {
    assert.match(composerCss, /\.dsh-fleet-dock\{[^}]*container-type:inline-size[^}]*gap:10px/)
    assert.equal(/backdrop-?filter/i.test(composerCss), false)
    assert.equal(composerCss.includes('--dsw-'), false)
    assert.ok(Buffer.byteLength(composerCss) <= 4100)
  })

  it('unifies plain engineering copy across FleetView and slimmed right-pane pin', () => {
    assert.equal(fleetViewSrc.includes('+ 派活 (Spawn Agent)'), false, 'must replace bilingual Spawn Agent label')
    assert.equal(fleetViewSrc.includes('钉到右栏 Pane'), false, 'must replace 钉到右栏 Pane with 固定到右栏')
    assert.equal(fleetViewSrc.includes('等你'), false, 'must unify 等你 to 待审批')
    assert.ok(fleetViewSrc.includes('新建 Agent'), 'SpawnAgentDrawer should use 新建 Agent')
    assert.ok(fleetViewSrc.includes('固定到右栏'), 'overflow menu should use 固定到右栏')
    assert.ok(fleetViewSrc.includes('data-fleet-topbar-more=""'), 'topbar overflow trigger attribute required')
    assert.ok(fleetViewSrc.includes('dsh-fleet-topbar-overflow'), 'topbar overflow popover class required')

    for (const [label, src] of [
      ['fleet-view-impl.jsx', fleetViewSrc],
      ['pane-view.jsx', paneViewSrc],
      ['approval-inbox.jsx', approvalSrc],
    ]) {
      const hits = scanText(label, src)
      assert.deepEqual(hits, [], `${label} violated hard rules: ${JSON.stringify(hits)}`)
    }
  })
})

describe('V15 Topbar & Shell — Component Behavior', { skip: !hasBun && 'bun is not installed' }, () => {
  let fleetMod

  before(() => {
    const fleetOut = build(['--entry', FLEET_VIEW_PATH, '--no-legacy'])
    assert.equal(fleetOut.status, 0, fleetOut.stderr)
    fleetMod = simulateLoader(fleetOut.code, makeRenderSeeds(), { fileName: 'v15-fleet.bundle.js' }).plugin
  })

  it('deduplicateBranchWorktree merges identical or containing worktree into a single pill', () => {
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
    assert.ok(directChildren.length <= 4 && directChildren.length >= 3, 'topbar right cluster must have 3-4 visible controls (without ⌘K)')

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
