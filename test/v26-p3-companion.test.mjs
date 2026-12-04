import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { build, ROOT } from './helpers/bun-build.mjs'
import { simulateLoader } from './helpers/loader-sim.mjs'
import { ATTENTION_SHORTCUT_CANDIDATES, formatShortcutLabel, pickFreeBinding } from '../src/fleet/shortcuts.js'

function createHookHarness() {
  const states = []
  const memos = []
  const refs = []
  const effects = []
  let sIdx = 0
  let mIdx = 0
  let rIdx = 0
  let eIdx = 0
  const depsChanged = (prev, next) => {
    if (!prev || !next || prev.length !== next.length) return true
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true
    }
    return false
  }
  const react = {
    Fragment: Symbol.for('react.fragment'),
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true)
      return { type, props: { ...(props || {}), children: flat.length <= 1 ? flat[0] : flat } }
    },
    useState(initial) {
      const i = sIdx++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], (val) => { states[i] = typeof val === 'function' ? val(states[i]) : val }]
    },
    useMemo(factory, deps) {
      const i = mIdx++
      if (!(i in memos) || depsChanged(memos[i].deps, deps)) {
        memos[i] = { deps, value: factory() }
      }
      return memos[i].value
    },
    useRef(initial) {
      const i = rIdx++
      if (!(i in refs)) refs[i] = { current: initial }
      return refs[i]
    },
    useCallback(fn) { return fn },
    useEffect(fn, deps) {
      const i = eIdx++
      const prev = effects[i]
      if (!prev || depsChanged(prev.deps, deps)) {
        if (typeof prev?.cleanup === 'function') prev.cleanup()
        const cleanup = fn()
        effects[i] = { deps, cleanup }
      }
    },
    useSyncExternalStore(_sub, getSnap) { return getSnap() },
    memo(c) { return c },
    forwardRef(c) { return c },
    createContext(v) { return { Provider: ({ children }) => children, _v: v } },
    useContext(c) { return c?._v },
    Component: class {},
  }
  react.default = react
  const jsx = (type, props) => ({ type, props: props || {} })
  const seeds = {
    react,
    'react-dom': { createPortal: (node) => node },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: react.Fragment },
    '@deepseek-ai/dsh-client-ui-primitives': {},
  }
  const render = (fn) => {
    sIdx = 0; mIdx = 0; rIdx = 0; eIdx = 0
    return fn()
  }
  const expand = (node) => {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map(expand)
    if (typeof node.type === 'function') {
      try { return expand(node.type(node.props || {})) } catch { return node }
    }
    if (node.props?.children !== undefined) {
      return { ...node, props: { ...node.props, children: expand(node.props.children) } }
    }
    return node
  }
  const cleanup = () => {
    for (const eff of effects) {
      if (typeof eff?.cleanup === 'function') {
        try { eff.cleanup() } catch { /* ignore */ }
      }
    }
  }
  return { seeds, render, expand, cleanup }
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (typeof node === 'object' && node.props) return collectText(node.props.children)
  return ''
}

function findNode(node, pred) {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findNode(item, pred)
      if (hit) return hit
    }
    return null
  }
  if (pred(node)) return node
  if (node.props?.children) return findNode(node.props.children, pred)
  return null
}

describe('V26 Phase 3 — DSH Native Companion', () => {
  it('pickFreeBinding avoids host archive chords and picks the first conflict-free candidate', () => {
    for (const cand of ATTENTION_SHORTCUT_CANDIDATES) {
      assert.notEqual(cand.code, 'KeyA', 'attention candidates must never collide with archive KeyA')
    }

    const shortcuts = {
      describeBinding({ code }) {
        if (code === 'KeyJ') return { conflicts: ['session.archive'], keys: ['⌘', '⇧', 'J'] }
        return { issue: null, conflicts: [], keys: ['⌘', '⇧', 'E'] }
      },
    }
    const picked = pickFreeBinding(shortcuts)
    assert.deepEqual(picked, {
      binding: { code: 'KeyE', modifiers: ['primary', 'shift'] },
      keys: ['⌘', '⇧', 'E'],
    })
    assert.equal(formatShortcutLabel(picked.keys), '⌘⇧E')

    const allBusy = { describeBinding: () => ({ conflicts: ['taken'] }) }
    assert.equal(pickFreeBinding(allBusy), null)

    const legacyHost = { register: () => () => {} }
    const fallback = pickFreeBinding(legacyHost)
    assert.equal(fallback?.binding?.code, 'KeyJ')
  })

  it('fleetPaneAddress / parseFleetPaneAddress / parseFleetPaneTab handle ?tab=diff and remain backwards compatible', () => {
    const built = build(['--entry', path.join(ROOT, 'src/fleet/pane-view.jsx'), '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    const harness = createHookHarness()
    const { plugin } = simulateLoader(built.code, harness.seeds, { fileName: 'v26-p3-pane-view.js' })

    const plain = plugin.fleetPaneAddress('pane-42')
    assert.equal(plain, 'dsh-resource://fleet/pane/pane-42')
    assert.equal(plugin.parseFleetPaneAddress(plain), 'pane-42')
    assert.equal(plugin.parseFleetPaneTab(plain), null)

    const diffAddr = plugin.fleetPaneAddress('pane-42', { tab: 'diff' })
    assert.equal(diffAddr, 'dsh-resource://fleet/pane/pane-42?tab=diff')
    assert.equal(plugin.parseFleetPaneAddress(diffAddr), 'pane-42')
    assert.equal(plugin.parseFleetPaneTab(diffAddr), 'diff')

    const bogusTab = plugin.fleetPaneAddress('pane-42', { tab: 'invalid' })
    assert.equal(bogusTab, 'dsh-resource://fleet/pane/pane-42')
    assert.equal(plugin.parseFleetPaneTab('dsh-resource://fleet/pane/pane-42?tab=bogus'), null)
  })

  it('AcpSessionHeaderBadge returns null on non-ACP sessions and renders engine + recovery level + actions on ACP sessions', async () => {
    const built = build(['--entry', path.join(ROOT, 'src/bridge/acp-header-badge.jsx'), '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    const harness = createHookHarness()
    const { plugin } = simulateLoader(built.code, harness.seeds, { fileName: 'v26-p3-acp-header.js' })
    const { AcpSessionHeaderBadge, resolveAcpHeaderMeta } = plugin

    const nonAcp = harness.render(() => AcpSessionHeaderBadge({ sessionId: 'native-1', binding: null }))
    assert.equal(nonAcp, null)

    assert.equal(resolveAcpHeaderMeta({ runtime: 'acp', agentKind: 'claude', mode: 'archive' }).levelLabel, '只读')
    assert.equal(resolveAcpHeaderMeta({ runtime: 'acp', agentKind: 'codex', recovery: { level: 'L3', resumedVia: 'summary' } }).levelLabel, '摘要续聊')
    assert.equal(resolveAcpHeaderMeta({ runtime: 'acp', agentKind: 'opencode', recovery: { level: 'L1A', resumedVia: 'session/resume' } }).levelLabel, '已续接')

    const binding = {
      sessionId: 'fleet-acp-claude-1',
      runtime: 'acp',
      agentKind: 'claude',
      cwd: '/tmp/repo',
      recovery: { level: 'L1A', resumedVia: 'session/resume' },
    }
    let reconnected = false
    let imported = false
    let checkpointed = false
    const render = () => harness.render(() => AcpSessionHeaderBadge({
      sessionId: binding.sessionId,
      binding,
      onReconnect: () => { reconnected = true },
      onImportHistory: () => { imported = true },
      onCreateCheckpoint: () => { checkpointed = true },
    }))
    let tree = render()
    assert.ok(tree, 'ACP session renders header badge')
    assert.match(collectText(tree), /Claude Code/)
    assert.match(collectText(tree), /已续接/)

    const trigger = findNode(tree, (n) => n.type === 'button' && n.props?.['aria-haspopup'] === 'menu')
    assert.ok(trigger)
    trigger.props.onClick()
    tree = render()
    const menu = findNode(tree, (n) => n.props?.['data-acp-header-menu'] === '')
    assert.ok(menu, 'clicking badge opens quick-action menu')

    await findNode(menu, (n) => n.props?.['data-acp-header-action'] === 'reconnect').props.onClick()
    assert.equal(reconnected, true)

    trigger.props.onClick()
    tree = render()
    findNode(tree, (n) => n.props?.['data-acp-header-action'] === 'import').props.onClick()
    assert.equal(imported, true)

    trigger.props.onClick()
    tree = render()
    await findNode(tree, (n) => n.props?.['data-acp-header-action'] === 'checkpoint').props.onClick()
    assert.equal(checkpointed, true)
    harness.cleanup()
  })

  it('FleetNeedsYouChip is 0 DOM when healthy and FleetInboxPane renders cleanly when needsYou > 0', () => {
    const built = build(['--entry', path.join(ROOT, 'src/fleet/inbox-pane.jsx'), '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    const harness = createHookHarness()
    const { plugin } = simulateLoader(built.code, harness.seeds, {
      fileName: 'v26-p3-inbox.js',
      globals: { setInterval: () => 1, clearInterval: () => {} },
    })
    const { FleetNeedsYouChip, FleetInboxPane } = plugin

    const healthy = harness.render(() => FleetNeedsYouChip({ onOpenInbox: () => {} }))
    assert.equal(healthy, null)

    const mockStore = {
      transport: { getScreen: async () => ({ ok: true, text: 'Allow rm?\n1. Allow\n2. Deny', revision: 7 }), act: async () => ({ ok: true }) },
      subscribe: () => () => {},
      getSnapshot: () => ({
        state: {
          health: { connected: true },
          panes: [
            { id: 'p-1', agent: { kind: 'claude', name: 'claude' }, title: 'fix-bug', status: 'blocked', summary: 'Allow rm?', revision: 7, stateSince: Date.now() - 60_000 },
            { id: 'p-2', agent: { kind: 'codex', name: 'codex' }, title: 'write-tests', status: 'done', completionSeq: 3, summary: 'Done', stateSince: Date.now() - 120_000 },
          ],
        },
        summary: { needsYou: 1, unread: 1 },
      }),
    }
    let viewed = null
    const inboxTree = harness.render(() => FleetInboxPane({
      fleetStore: mockStore,
      onViewPane: (id) => { viewed = id },
      onOpenFleet: () => {},
    }))
    const text = collectText(inboxTree)
    assert.match(text, /Agent 收件箱/)
    assert.match(text, /1 个需要你/)
    assert.match(text, /刚完成/)
    const expanded = harness.expand(inboxTree)
    const viewBtn = findNode(expanded, (n) => n.props?.['data-inbox-action'] === 'view')
    assert.ok(viewBtn)
    viewBtn.props.onClick()
    assert.equal(viewed, 'p-1')
    harness.cleanup()
  })

  it('degrades gracefully when host lacks guide/keepMounted/conversation.blocks/startSession', () => {
    const built = build(['--entry', path.join(ROOT, 'src/main.js')])
    assert.equal(built.status, 0, built.stderr)
    const harness = createHookHarness()
    const { plugin } = simulateLoader(built.code, harness.seeds, {
      fileName: 'v26-p3-degrade.js',
      globals: { setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1, clearTimeout: () => {} },
    })
    const tabRegistrations = []
    const noopProxy = () => new Proxy(function noop() {}, {
      get: (_t, prop) => (prop === 'then' ? undefined : noopProxy()),
      apply: () => noopProxy(),
    })
    const sharedScope = new Proxy({
      effect: (fn) => { try { fn() } catch { /* noop */ } },
      slots: { inject: (_s, fn) => fn(), register: () => () => {} },
      sidebarRightTabs: {
        register: (def) => {
          if (def?.guide || def?.keepMounted) throw new Error('unsupported guide/keepMounted on older host')
          if (def?.id) tabRegistrations.push(def.id)
          return () => {}
        },
      },
      sidebarRight: { openResource: () => {}, openTab: () => {} },
      resources: { register: () => () => {} },
      commandUi: { register: () => () => {} },
      shortcuts: { register: () => () => {} },
      conversation: {},
      layout: {},
      sessions: {},
      on: () => () => {},
    }, {
      get: (target, prop) => (prop in target ? target[prop] : noopProxy()),
    })
    const ctx = new Proxy({
      inject: (_deps, cb) => { try { cb(sharedScope) } catch { /* isolate */ } },
      logger: { warn: () => {}, error: () => {} },
    }, {
      get: (target, prop) => (prop in target ? target[prop] : sharedScope[prop]),
    })
    assert.doesNotThrow(() => plugin.apply(ctx, {}))
    assert.ok(tabRegistrations.includes('@local/dsh-threads/fleet-pane'))
    assert.ok(tabRegistrations.includes('@local/dsh-threads/fleet-inbox'), 'inbox page type falls back cleanly without guide/keepMounted')
  })
})
