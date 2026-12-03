import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { simulateLoader } from './helpers/loader-sim.mjs'

const NOW = 1_800_000_000_000
const SEC = 1000
const AGENT = { kind: 'claude', name: null, display: 'claude', session: null, interactiveReady: true }
const pane = (overrides = {}) => ({ id: 'w1:p1', agent: AGENT, status: 'idle', completionSeq: 0, stateSince: NOW - 10 * SEC, outputAt: NOW - 1 * SEC, ...overrides })
const stateOf = (panes) => ({ revision: 1, now: NOW, panes, counts: {} })

/** Just enough React to render a component that only uses useEffect and useSyncExternalStore: elements are plain objects. */
const fakeReact = () => ({
  createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
  Fragment: Symbol.for('react.fragment'),
  useEffect: () => {},
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
})
const seedsFor = (react) => ({
  react,
  'react/jsx-runtime': {
    jsx: (type, props, key) => ({ type, props: props ?? {}, key }),
    jsxs: (type, props, key) => ({ type, props: props ?? {}, key }),
    Fragment: Symbol.for('react.fragment'),
  },
})
function collect(node, predicate, out = []) {
  if (node === null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) collect(child, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  if (node.props && 'children' in node.props) collect(node.props.children, predicate, out)
  return out
}
const text = (node) => (node === null || node === undefined || typeof node === 'boolean' ? '' : typeof node === 'object' ? (Array.isArray(node) ? node.map(text).join('') : text(node.props?.children)) : String(node))

describe('FleetNavIcon, built and rendered for real (bundle of nav-icon.jsx and the real store)', { skip: !hasBun && 'bun is not installed' }, () => {
  let dir
  let nav
  let shared
  let seen

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-v26-nav-'))
    const entry = join(dir, 'entry.js')
    writeFileSync(entry, [
      `export { FleetNavIcon } from ${JSON.stringify(join(ROOT, 'src/fleet/nav-icon.jsx'))}`,
      `export { getSharedFleetStore, getSharedSeenStore } from ${JSON.stringify(join(ROOT, 'src/fleet/store-client.js'))}`,
    ].join('\n'))
    const built = build(['--entry', entry, '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    // The bundle runs in its own VM context (as the host loads it): it has no localStorage, so the seen map lives in memory here.
    const { plugin } = simulateLoader(built.code, seedsFor(fakeReact()), { fileName: 'v26-nav-icon.js' })
    nav = plugin.FleetNavIcon
    shared = plugin.getSharedFleetStore()
    seen = plugin.getSharedSeenStore()
  })

  after(() => { rmSync(dir, { recursive: true, force: true }) })

  /** Pushes a state through the real store, as the stream would, and renders the icon from what the store now says. */
  async function show(panes) {
    shared.transport.getState = async () => stateOf(panes)
    await shared.refresh()
    const tree = nav({ size: 16, active: false })
    const badges = collect(tree, (node) => String(node.props?.className ?? '').includes('dsh-fleet-nav-badge'))
    const dots = collect(tree, (node) => String(node.props?.className ?? '').includes('dsh-fleet-nav-dot'))
    return { tree, badges, dots }
  }

  it('is a function component, and renders the emblem with no badge for a calm fleet', async () => {
    assert.equal(typeof nav, 'function')
    const { tree, badges, dots } = await show([pane({ id: 'a', status: 'idle' })])
    assert.equal(tree.props.className, 'dsh-fleet-nav-icon')
    assert.equal(tree.props['data-active'], 'false')
    assert.deepEqual([badges.length, dots.length], [0, 0])
  })

  it('shows the count of who needs you as the amber badge, and says "waiting for approval" when they are all blocked', async () => {
    const { badges } = await show([pane({ id: 'a', status: 'blocked' }), pane({ id: 'b', status: 'blocked' }), pane({ id: 'c', status: 'working' })])
    assert.equal(badges.length, 1)
    assert.equal(badges[0].props['data-fleet-nav-alert-count'], 2)
    assert.equal(badges[0].props['aria-label'], '2 个等待审批')
    assert.equal(badges[0].props.className, 'dsh-fleet-nav-badge dsh-fleet-nav-badge--blocked dsh-fleet-num')
    assert.equal(text(badges[0]), '2')
  })

  it('counts an agent carrying a pending approval too, and then the label says "to handle" instead', async () => {
    const { badges } = await show([
      pane({ id: 'a', status: 'blocked' }),
      pane({ id: 'b', status: 'working', pendingPermission: { requestId: '1' } }),
      pane({ id: 'x', agent: null, status: 'blocked' }),
    ])
    assert.equal(badges[0].props['data-fleet-nav-alert-count'], 2, 'a plain shell never counts')
    assert.equal(badges[0].props['aria-label'], '2 个待处理')
  })

  it('caps the number at 9+', async () => {
    const panes = Array.from({ length: 12 }, (_, index) => pane({ id: `w1:p${index}`, status: 'blocked' }))
    const { badges } = await show(panes)
    assert.equal(badges[0].props['data-fleet-nav-alert-count'], 12)
    assert.equal(text(badges[0]), '9+')
  })

  it('with nobody needed, shows a green dot for an unread result, and it goes out when the result is read through the shared seen map', async () => {
    const panes = [pane({ id: 'w1:p1', status: 'done', completionSeq: 4 }), pane({ id: 'w1:p2', status: 'working' })]
    const unread = await show(panes)
    assert.equal(unread.badges.length, 0)
    assert.equal(unread.dots.length, 1)
    assert.equal(unread.dots[0].props.className, 'dsh-fleet-nav-dot dsh-fleet-nav-dot--success')
    assert.equal(unread.dots[0].props['aria-label'], '1 个已完成未读')

    seen.markSeen('w1:p1', 4) // no state push, no listener: the next render must still see it
    const afterReading = nav({ size: 16, active: false })
    const dots = collect(afterReading, (node) => String(node.props?.className ?? '').includes('dsh-fleet-nav-dot'))
    assert.equal(dots.length, 1)
    assert.equal(dots[0].props.className, 'dsh-fleet-nav-dot dsh-fleet-nav-dot--working', 'what is left is the working agent')
    assert.equal(dots[0].props['aria-label'], '1 个运行中')
  })

  it('a blue dot for running agents counts a stalled one as running', async () => {
    const { dots } = await show([pane({ id: 'a', status: 'working' }), pane({ id: 'b', status: 'working', outputAt: NOW - 10 * 60 * SEC })])
    assert.equal(dots[0].props.className, 'dsh-fleet-nav-dot dsh-fleet-nav-dot--working')
    assert.equal(dots[0].props['aria-label'], '2 个运行中')
  })

  it('the amber badge outranks both dots', async () => {
    const { badges, dots } = await show([
      pane({ id: 'a', status: 'blocked' }), pane({ id: 'b', status: 'done', completionSeq: 9 }), pane({ id: 'c', status: 'working' }),
    ])
    assert.deepEqual([badges.length, dots.length], [1, 0])
  })

  it('the icon, the shared Fleet store and the shared seen store are one map, not three copies', () => {
    assert.equal(shared.seenStore, seen)
    seen.markSeen('w7:p7', 5)
    assert.equal(shared.getSnapshot().seen, seen.getSnapshot())
    assert.equal(shared.getSnapshot().seen['w7:p7'], 5)
    shared.markSeen('w7:p7', 8)
    assert.equal(seen.getSnapshot()['w7:p7'], 8)
  })

  it('passes size and active through to the emblem', () => {
    const tree = nav({ size: 24, active: true })
    assert.equal(tree.props['data-active'], 'true')
    const svg = collect(tree, (node) => node.type === 'svg')[0]
    assert.equal(svg.props.width, 24)
    assert.equal(svg.props.height, 24)
  })
})
