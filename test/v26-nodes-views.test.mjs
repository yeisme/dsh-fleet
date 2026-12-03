import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'

/*
 * V26 Lane 1C — the 「节点与引擎」 view, rendered for real: one bundle with the real ConnectionsView, its four sections, the
 * real SDK client (so capability detection reads real adapters) and the shared history picker (so its state is shared).
 * Neutral fixtures only: /repo/demo, dev@air.example.
 */

const DEV_KEY = ['dsh-fleet', 'dev-mode'].join(':')

function createFakeDoc() {
  return {
    body: { appendChild: () => {} },
    documentElement: { setAttribute() {}, getAttribute: () => null },
    createElement: () => ({ setAttribute() {}, appendChild() {}, remove() {}, children: [], style: {} }),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  }
}

function loadBundle(code, seeds, { extraSandbox = {} } = {}) {
  let handoff
  const sandbox = {
    __ModuleLoader__: { load: (h) => { handoff = h } },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    console,
    document: createFakeDoc(),
    ...extraSandbox,
  }
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  new vm.Script(code, { filename: 'v26-nodes-bundle.js' }).runInContext(sandbox)
  if (handoff === undefined) throw new Error('bundle never called window.__ModuleLoader__.load')
  const hostRequire = (spec) => {
    if (Object.hasOwn(seeds, spec)) return seeds[spec]
    throw new Error(`client-modules: require("${spec}") missed the module table`)
  }
  return handoff.factory(hostRequire)
}

/** Minimal hook-capable renderer: function components are expanded, state survives between render() calls. */
function createHookHarness() {
  const fibers = new Map()
  let activeFiber = null
  let pendingEffects = []

  const getFiber = (pathKey) => {
    if (!fibers.has(pathKey)) fibers.set(pathKey, { states: [], refs: [], effects: [], cleanups: [], sIdx: 0, rIdx: 0, eIdx: 0 })
    const f = fibers.get(pathKey)
    f.sIdx = 0
    f.rIdx = 0
    f.eIdx = 0
    return f
  }

  const Fragment = Symbol('Fragment')
  const createElement = (type, props, ...children) => ({
    type,
    props: { ...(props || {}), ...(children.length === 1 ? { children: children[0] } : children.length > 1 ? { children } : {}) },
  })

  const React = {
    Fragment,
    createElement,
    memo: (Comp) => Comp,
    forwardRef: (fn) => function ForwardRefWrapper(props) { return fn(props, null) },
    createContext: (val) => ({ Provider: ({ children }) => children, _defaultValue: val }),
    useContext: (ctx) => ctx?._defaultValue,
    useId: () => 'v26-nodes-id',
    useState(initial) {
      const f = activeFiber
      const idx = f.sIdx++
      if (!(idx in f.states)) f.states[idx] = typeof initial === 'function' ? initial() : initial
      return [f.states[idx], (next) => { f.states[idx] = typeof next === 'function' ? next(f.states[idx]) : next }]
    },
    useRef(initial) {
      const f = activeFiber
      const idx = f.rIdx++
      if (!(idx in f.refs)) f.refs[idx] = { current: initial }
      return f.refs[idx]
    },
    useEffect(fn, deps) {
      const f = activeFiber
      const idx = f.eIdx++
      const prev = f.effects[idx]
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, i) => !Object.is(d, prev.deps[i]))
      f.effects[idx] = { fn, deps }
      if (changed) pendingEffects.push({ f, idx, fn })
    },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
  }

  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  const seeds = {
    ...Object.fromEntries(SEEDS.map((spec) => [spec, {}])),
    react: React,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment },
    'react-dom': { createPortal: (node) => node },
    '@tanstack/react-virtual': { useVirtualizer: () => ({}) },
  }

  function renderElement(node, pathKey = 'root') {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map((item, i) => renderElement(item, `${pathKey}[${i}]`))
    if (node.type === Fragment) return renderElement(node.props?.children, `${pathKey}/F`)
    if (typeof node.type === 'function') {
      const prev = activeFiber
      const key = `${pathKey}/${node.type.name || 'fn'}:${node.key ?? ''}`
      activeFiber = getFiber(key)
      let out
      try { out = node.type(node.props || {}) } finally { activeFiber = prev }
      return renderElement(out, key)
    }
    if (node.props && 'children' in node.props) {
      return { ...node, props: { ...node.props, children: renderElement(node.props.children, `${pathKey}/${String(node.type)}`) } }
    }
    return node
  }

  function render(Comp, props = {}) {
    pendingEffects = []
    const tree = renderElement(createElement(Comp, props), 'root')
    for (const eff of pendingEffects) {
      if (typeof eff.f.cleanups[eff.idx] === 'function') {
        try { eff.f.cleanups[eff.idx]() } catch { /* ignore */ }
      }
      const res = eff.fn()
      eff.f.cleanups[eff.idx] = typeof res === 'function' ? res : null
    }
    return tree
  }

  function unmount() {
    for (const f of fibers.values()) {
      for (const fn of f.cleanups) {
        if (typeof fn === 'function') { try { fn() } catch { /* ignore */ } }
      }
      f.cleanups.length = 0
    }
  }

  return { seeds, render, unmount }
}

function collect(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collect(item, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  if (node.props?.children !== undefined) collect(node.props.children, pred, out)
  return out
}
const attr = (tree, name, value = undefined) => collect(tree, (n) => (value === undefined ? n.props?.[name] !== undefined : n.props?.[name] === value))
const text = (node) => {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join('')
  return node.props?.children !== undefined ? text(node.props.children) : ''
}
const buttons = (tree) => collect(tree, (n) => n.type === 'button')
const buttonByText = (tree, label) => buttons(tree).find((b) => text(b).trim() === label)
const flush = async (rounds = 3) => { for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)) }
const occurrences = (haystack, needle) => haystack.split(needle).length - 1
const plain = (value) => JSON.parse(JSON.stringify(value))

const MACHINES = [
  { id: 'm1', label: 'dev-box', target: 'dev@dev-box.example', session: 'default', discovered: false, reachable: true, latencyMs: 18, fleetEnabled: true, readOnly: false, status: 'connected', transport: 'ssh-tunnel', paneCount: 7, activeCount: 2, lastError: null },
  { id: 'm2', label: 'old-nas', target: 'old-nas.example', discovered: true, reachable: false, latencyMs: null, fleetEnabled: true, readOnly: false, status: 'offline', paneCount: 0, lastError: 'ssh: connect to host old-nas.example timed out' },
  { id: 'm3', label: 'cold', target: 'cold.example', discovered: true, reachable: null, latencyMs: null, fleetEnabled: false, readOnly: false, status: 'offline', paneCount: 0, lastError: null },
]

// assembled from segments: a home-style absolute path, without a literal user directory in the source
const HOME_SOCKET = ['', 'home', 'dev', '.config', 'herdr', 'sessions', 'default.sock'].join('/')

const FLEET_STATE = {
  health: { connected: true, version: '0.9.5', protocol: 1, socket: HOME_SOCKET },
  workspaces: [{ id: 'w1', path: '/repo/demo' }, { id: 'w2', path: '/repo/api' }],
  panes: [{ id: 'p1', cwd: '/repo/demo' }, { id: 'p2', cwd: '/repo/api' }, { id: 'p3', cwd: '/repo/api' }],
  counts: { agents: 2 },
  capabilities: {},
}

describe('V26 Lane 1C: 节点与引擎 rendered end to end', { skip: !hasBun && 'bun is not installed' }, () => {
  let dir
  let bundle
  const harnesses = []

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-v26-nodes-'))
    const entry = join(dir, 'entry.js')
    const at = (rel) => JSON.stringify(join(ROOT, rel))
    writeFileSync(entry, [
      `export { ConnectionsView } from ${at('src/features/connections/connections-view.jsx')}`,
      `export { NodesSection } from ${at('src/features/connections/sections/nodes/index.jsx')}`,
      `export { AcpSection } from ${at('src/features/connections/sections/acp/index.jsx')}`,
      `export { WorkspaceSyncSection } from ${at('src/features/connections/sections/workspace-sync/index.jsx')}`,
      `export { WorkspaceManager } from ${at('src/features/connections/sections/workspace-sync/workspace-manager.jsx')}`,
      `export { ToolchainSection } from ${at('src/features/connections/sections/toolchain/index.jsx')}`,
      `export { connectionClient } from ${at('src/features/connections/api.js')}`,
      `export { subscribeAcpHistoryPicker } from ${at('src/bridge/acp-history-picker.jsx')}`,
    ].join('\n'))
    const built = build(['--entry', entry, '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    bundle = built.code
  })

  after(() => {
    for (const harness of harnesses) harness.unmount()
    rmSync(dir, { recursive: true, force: true })
  })

  /** A fresh module instance + harness per test, so stores and pickers never leak between tests. */
  function mount(options = {}) {
    const harness = createHookHarness()
    harnesses.push(harness)
    const plugin = loadBundle(bundle, harness.seeds, options)
    return { harness, plugin }
  }

  /* ------------------------------------------------------------------------------------------ view shell */

  it('lists the sections in order (节点 first), badges workspaces not hidden items, and defaults to 节点', async () => {
    const { harness, plugin } = mount()
    const transport = {
      getMachines: async () => ({ ok: true, machines: MACHINES }),
      getWorkspaceSyncPrefs: async () => ({ ok: true, prefs: { hiddenWorkspaces: ['/repo/hidden'], hiddenSessions: ['s1', 's2', 's3'] } }),
      getWorkspaceSyncBindings: async () => ({
        ok: true,
        workspaceCatalog: [{ path: '/repo/demo', title: 'demo', sessions: [] }, { path: '/repo/api', title: 'api', sessions: [] }, { path: '/repo/web', title: 'web', sessions: [] }],
        bindings: [],
        workspaces: [],
      }),
      listAcp: async () => ({ ok: true, enabled: true, sessions: [{ id: 'acp:s1', running: true }], persisted: [], presets: [], available: [] }),
      getCiCdTools: async () => ({ ok: true, tools: [{ id: 'git', ok: true, version: 'git 2.45' }] }),
    }
    const props = { state: FLEET_STATE, machines: [], transport, baseUrl: '' }
    harness.render(plugin.ConnectionsView, props)
    await flush()
    const tree = harness.render(plugin.ConnectionsView, props)

    const items = attr(tree, 'data-connections-section')
    assert.deepEqual(items.map((n) => n.props['data-connections-section']), ['nodes', 'acp', 'workspace-sync', 'toolchain'])
    assert.deepEqual(items.map((n) => text(n).replace(/\d+$/, '')), ['节点', 'ACP 引擎', '工作区与标签', '工具链与蓝图'])
    assert.equal(items[0].props['aria-current'], 'page', 'the first section is the default')
    assert.equal(items.slice(1).some((n) => n.props['aria-current'] === 'page'), false)
    assert.equal(attr(tree, 'data-nodes-section').length, 1)

    const badge = (id) => text(attr(tree, 'data-connections-section', id)[0]).match(/(\d+)$/)?.[1]
    assert.equal(badge('nodes'), '3', 'SSH hosts')
    assert.equal(badge('acp'), '1', 'running ACP sessions')
    assert.equal(badge('workspace-sync'), '3', 'number of workspaces, not the 4 hidden items')
    assert.equal(badge('toolchain'), '1')
  })

  it('Nodes reads the real `machines` field: real rows, no fabricated 本机 default row, daemon card on top', async () => {
    const { harness, plugin } = mount()
    const transport = { getMachines: async () => ({ ok: true, machines: MACHINES }) }
    const props = { state: FLEET_STATE, machines: null, transport, baseUrl: '' }
    harness.render(plugin.ConnectionsView, props)
    await flush()
    const tree = harness.render(plugin.ConnectionsView, props)

    const rows = attr(tree, 'data-node-row')
    assert.deepEqual(rows.map((n) => n.props['data-node-row']), ['dev-box', 'old-nas', 'cold'])
    assert.deepEqual(rows.map((n) => n.props['data-node-state']), ['connected', 'offline', 'idle'])
    assert.equal(text(tree).includes('本机 default'), false)
    const dev = text(rows[0])
    assert.ok(dev.includes('dev@dev-box.example') && dev.includes('18 ms') && dev.includes('已连接') && dev.includes('7'))
    assert.ok(text(attr(tree, 'data-node-note', 'old-nas')[0]).includes('最近一次错误：ssh: connect to host old-nas.example timed out'))

    const local = attr(tree, 'data-nodes-local', 'true')[0]
    assert.equal(local.props['data-nodes-local-state'], 'connected')
    const localText = text(local)
    assert.ok(localText.includes('本机 Herdr') && localText.includes('0.9.5') && localText.includes('协议 1'))
    assert.ok(localText.includes('~/.config/herdr/sessions/default.sock'), 'home directory shortened')
    assert.ok(localText.includes('2 个工作区 · 3 个窗格 · 2 个 Agent'))
    assert.equal(buttons(local).length, 0, 'the daemon card has no fake actions')
  })

  it('host-supplied machines (prop) are used when the loader returns nothing; deep link and extra sections work', async () => {
    const { harness, plugin } = mount()
    const renders = []
    const extra = {
      id: 'usage',
      title: '诊断与用量',
      badge: 2,
      render: () => { renders.push('usage'); return { type: 'div', props: { 'data-usage-body': 'true', children: '用量内容' } } },
    }
    const base = { state: FLEET_STATE, machines: MACHINES, onRefreshMachines: async () => undefined, transport: {}, baseUrl: '', extraSections: [extra] }
    harness.render(plugin.ConnectionsView, base)
    await flush()
    let tree = harness.render(plugin.ConnectionsView, base)
    assert.equal(attr(tree, 'data-node-row').length, 3, 'a refresh callback that returns nothing keeps the host list')

    const items = attr(tree, 'data-connections-section')
    assert.deepEqual(items.map((n) => n.props['data-connections-section']), ['nodes', 'acp', 'workspace-sync', 'toolchain', 'usage'], 'extra section comes after the built-ins')
    assert.equal(text(items[4]), '诊断与用量2')
    assert.equal(items[4].props.className, items[0].props.className.replace(' connections-sidebar-item--active', ''), 'same row styling')
    assert.equal(renders.length, 0, 'render() is not called while the section is not selected')

    items[4].props.onClick()
    tree = harness.render(plugin.ConnectionsView, base)
    assert.equal(renders.length, 1, 'render() is called once the section is selected')
    assert.ok(text(attr(tree, 'data-connections-extra-content', 'usage')[0]).includes('用量内容'))
    assert.equal(attr(tree, 'data-nodes-section').length, 0)
    assert.equal(attr(tree, 'data-connections-section', 'usage')[0].props['aria-current'], 'page')

    // deep link on mount, deep link after mount, unknown ids
    const deep = mount()
    const deepProps = { ...base, initialSection: 'usage' }
    const deepTree = deep.harness.render(deep.plugin.ConnectionsView, deepProps)
    assert.ok(text(deepTree).includes('用量内容'))
    deep.harness.render(deep.plugin.ConnectionsView, { ...deepProps, initialSection: 'toolchain' })
    const moved = deep.harness.render(deep.plugin.ConnectionsView, { ...deepProps, initialSection: 'toolchain' })
    assert.equal(attr(moved, 'data-toolchain-section').length, 1, 'changing initialSection after mount follows the deep link')

    const unknown = mount()
    const unknownTree = unknown.harness.render(unknown.plugin.ConnectionsView, { ...base, initialSection: 'does-not-exist' })
    assert.equal(attr(unknownTree, 'data-nodes-section').length, 1)
    const legacy = mount()
    assert.equal(attr(legacy.harness.render(legacy.plugin.ConnectionsView, { ...base, initialSection: 'herdr' }), 'data-nodes-section').length, 1, 'legacy herdr entry maps to 节点')

    // a render() that throws only takes down its own section
    const broken = mount()
    const brokenProps = { ...base, initialSection: 'boom', extraSections: [{ id: 'boom', title: '坏掉的', render: () => { throw new Error('渲染炸了') } }] }
    const brokenTree = broken.harness.render(broken.plugin.ConnectionsView, brokenProps)
    assert.ok(text(attr(brokenTree, 'data-connections-extra-error')[0]).includes('渲染炸了'))
    assert.equal(attr(brokenTree, 'data-connections-section').length, 5, 'the sidebar stays usable')
  })

  /* ------------------------------------------------------------------------------------------ nodes */

  function nodesApi(plugin, overrides = {}) {
    const calls = []
    const note = (name, result) => async (...args) => { calls.push([name, ...args]); return typeof result === 'function' ? result(...args) : result }
    const updated = (label, patch) => MACHINES.map((m) => (m.label === label ? { ...m, ...patch } : m))
    const adapter = {
      toggleMachine: note('toggleMachine', (label, patch) => ({
        ok: true,
        machine: {},
        machines: updated(label, { ...patch, ...(patch.fleetEnabled ? { status: 'connected', latencyMs: 20, paneCount: 1 } : {}), ...(patch.fleetEnabled === false ? { status: 'offline' } : {}) }),
      })),
      reconnectMachine: note('reconnectMachine', (label) => ({ ok: true, machines: updated(label, { fleetEnabled: true, status: 'connected', lastError: null }) })),
      diagnoseMachine: note('diagnoseMachine', {
        ok: false,
        label: 'dev-box',
        target: 'dev@dev-box.example',
        durationMs: 4200,
        steps: [
          { id: 'ssh-reach', label: 'TCP / SSH 连通性', status: 'pass', durationMs: 14, detail: 'SSH endpoint reachable (14ms)' },
          { id: 'ssh-auth', label: 'SSH 免密鉴权', status: 'pass', durationMs: 22, detail: 'BatchMode SSH authentication succeeded' },
          { id: 'herdr-probe', label: '远端 Herdr 探测', status: 'fail', durationMs: 18, detail: 'herdr: command not found', hint: 'English hint' },
          { id: 'snapshot-read', label: '快照读取测试', status: 'skip', durationMs: 0, detail: 'Skipped' },
        ],
      }),
      getSshConfig: note('getSshConfig', {
        ok: true,
        hosts: [
          { label: 'build-box', target: 'build-box', hostName: 'build.example', user: 'ci', port: null, alreadyManaged: false },
          { label: 'dev-box', target: 'dev-box', alreadyManaged: true },
        ],
      }),
      addMachine: note('addMachine', (payload) => ({ ok: true, machine: payload, machines: [...MACHINES, { id: `m:${payload.label}`, ...payload, status: 'offline', discovered: false }] })),
      removeMachine: note('removeMachine', (label) => ({ ok: true, label, removed: true, machines: MACHINES.filter((m) => m.label !== label) })),
      ...overrides,
    }
    return { calls, adapter, client: plugin.connectionClient({ transport: adapter }) }
  }

  const rowOf = (tree, label) => attr(tree, 'data-node-row', label)[0]
  const actionsOf = (tree, label) => buttons(rowOf(tree, label)).filter((b) => b.props['data-node-action']).map((b) => b.props['data-node-action'])

  it('node rows offer exactly the actions that fit their state, call the SDK with the right arguments, and show the new state at once', async () => {
    const { harness, plugin } = mount()
    const { calls, client } = nodesApi(plugin)
    const refreshes = []
    const props = { machines: MACHINES, api: client, daemon: null, onRefresh: async (opts) => { refreshes.push(opts) } }
    let tree = harness.render(plugin.NodesSection, props)

    assert.deepEqual(actionsOf(tree, 'dev-box'), ['disconnect', 'diagnose', 'remove'], 'connected custom host: no connect button, removable')
    assert.deepEqual(actionsOf(tree, 'old-nas'), ['reconnect', 'disconnect', 'diagnose'], 'enabled but offline: reconnect is offered')
    assert.deepEqual(actionsOf(tree, 'cold'), ['connect', 'diagnose'], 'never connected: connect, not disconnect')
    assert.equal(actionsOf(tree, 'old-nas').includes('remove'), false, 'discovered machines cannot be removed (the backend refuses)')
    assert.equal(actionsOf(tree, 'cold').includes('remove'), false)

    // connect
    const connectBtn = buttons(rowOf(tree, 'cold')).find((b) => b.props['data-node-action'] === 'connect')
    await connectBtn.props.onClick()
    await flush()
    assert.deepEqual(plain(calls.at(-1)), ['toggleMachine', 'cold', { fleetEnabled: true }])
    tree = harness.render(plugin.NodesSection, props)
    assert.equal(rowOf(tree, 'cold').props['data-node-state'], 'connected', 'the action response updates the row immediately')
    assert.deepEqual(actionsOf(tree, 'cold'), ['disconnect', 'diagnose'])
    assert.ok(refreshes.length >= 1, 'a normal refresh follows every successful action')

    // disconnect
    await buttons(rowOf(tree, 'dev-box')).find((b) => b.props['data-node-action'] === 'disconnect').props.onClick()
    await flush()
    assert.deepEqual(plain(calls.at(-1)), ['toggleMachine', 'dev-box', { fleetEnabled: false }])

    // reconnect
    tree = harness.render(plugin.NodesSection, props)
    await buttons(rowOf(tree, 'old-nas')).find((b) => b.props['data-node-action'] === 'reconnect').props.onClick()
    await flush()
    assert.deepEqual(plain(calls.at(-1)), ['reconnectMachine', 'old-nas'])

    // read-only protection
    tree = harness.render(plugin.NodesSection, props)
    const lock = attr(tree, 'data-node-readonly', 'dev-box')[0]
    assert.equal(lock.props.role, 'switch')
    assert.equal(lock.props['aria-checked'], false)
    await lock.props.onClick()
    await flush()
    assert.deepEqual(plain(calls.at(-1)), ['toggleMachine', 'dev-box', { readOnly: true }])
    tree = harness.render(plugin.NodesSection, props)
    assert.equal(attr(tree, 'data-node-readonly', 'dev-box')[0].props['aria-checked'], true)
  })

  it('failed actions are never silent: the reason is shown on the row', async () => {
    const { harness, plugin } = mount()
    const { client } = nodesApi(plugin, {
      toggleMachine: async () => ({ ok: false, status: 403, reason: 'policy-denied', message: '写策略为只读，无法修改主机设置' }),
      reconnectMachine: async () => { throw new Error('socket hang up') },
    })
    const props = { machines: MACHINES, api: client, onRefresh: async () => {} }
    let tree = harness.render(plugin.NodesSection, props)
    await buttons(rowOf(tree, 'cold')).find((b) => b.props['data-node-action'] === 'connect').props.onClick()
    await flush()
    tree = harness.render(plugin.NodesSection, props)
    const alert = collect(attr(tree, 'data-node-note', 'cold')[0], (n) => n.props?.role === 'alert')[0]
    assert.ok(alert && text(alert).includes('写策略为只读，无法修改主机设置'))
    assert.equal(rowOf(tree, 'cold').props['data-node-state'], 'idle', 'a failed action does not pretend the state changed')

    await buttons(rowOf(tree, 'old-nas')).find((b) => b.props['data-node-action'] === 'reconnect').props.onClick()
    await flush()
    tree = harness.render(plugin.NodesSection, props)
    assert.ok(text(attr(tree, 'data-node-note', 'old-nas')[0]).includes('socket hang up'))
  })

  it('诊断 shows the diagnosis steps inline, with a Chinese next step on the failing one', async () => {
    const { harness, plugin } = mount()
    const { calls, client } = nodesApi(plugin)
    const props = { machines: MACHINES, api: client, onRefresh: async () => {} }
    let tree = harness.render(plugin.NodesSection, props)
    assert.equal(attr(tree, 'data-node-diagnosis').length, 0)
    const click = buttons(rowOf(tree, 'dev-box')).find((b) => b.props['data-node-action'] === 'diagnose').props.onClick()
    tree = harness.render(plugin.NodesSection, props)
    assert.ok(text(attr(tree, 'data-node-diagnosis', 'dev-box')[0]).includes('正在诊断 dev-box'), 'running state is visible')
    assert.equal(buttons(rowOf(tree, 'dev-box')).find((b) => b.props['data-node-action'] === 'diagnose').props.disabled, true)
    await click
    await flush()
    tree = harness.render(plugin.NodesSection, props)

    assert.deepEqual(plain(calls.at(-1)), ['diagnoseMachine', 'dev-box'])
    const panel = attr(tree, 'data-node-diagnosis', 'dev-box')[0]
    const result = attr(panel, 'data-node-diagnosis-result')[0]
    assert.equal(result.props['data-node-diagnosis-result'], 'fail')
    const steps = attr(panel, 'data-diag-step')
    assert.deepEqual(steps.map((s) => [s.props['data-diag-step'], s.props['data-diag-status']]), [
      ['ssh-reach', 'pass'], ['ssh-auth', 'pass'], ['herdr-probe', 'fail'], ['snapshot-read', 'skip'],
    ])
    assert.ok(text(steps[2]).includes('herdr: command not found'))
    assert.ok(text(steps[2]).includes('在远端安装并启动 herdr'), 'failing step carries the Chinese suggestion')
    assert.ok(text(steps[3]).includes('已跳过'))
    assert.ok(text(panel).includes('诊断发现问题'))

    // collapse
    await buttons(panel).find((b) => text(b) === '收起').props.onClick()
    tree = harness.render(plugin.NodesSection, props)
    assert.equal(attr(tree, 'data-node-diagnosis').length, 0)
  })

  it('a diagnosis request that fails (not a failed check) is reported as an error', async () => {
    const { harness, plugin } = mount()
    const { client } = nodesApi(plugin, { diagnoseMachine: async () => ({ ok: false, status: 404, reason: 'unknown-machine', message: 'Unknown machine "dev-box".' }) })
    const props = { machines: MACHINES, api: client, onRefresh: async () => {} }
    let tree = harness.render(plugin.NodesSection, props)
    await buttons(rowOf(tree, 'dev-box')).find((b) => b.props['data-node-action'] === 'diagnose').props.onClick()
    await flush()
    tree = harness.render(plugin.NodesSection, props)
    assert.ok(text(attr(tree, 'data-node-diagnosis-error')[0]).includes('Unknown machine "dev-box".'))
  })

  it('buttons whose SDK method does not exist are not rendered (no silent no-ops), and the dead Herdr include/exclude path is gone', async () => {
    const { harness, plugin } = mount()
    // an adapter with no machine mutation methods at all: only listing exists
    const bare = plugin.connectionClient({ transport: { getMachines: async () => ({ ok: true, machines: MACHINES }) } })
    // the facade still *has* these functions, which is exactly why detection must look at the adapter
    assert.equal(typeof bare.machines.toggleMachine, 'function')
    assert.equal(typeof bare.machines.setHerdrSessionIncluded, 'function')
    const tree = harness.render(plugin.NodesSection, { machines: MACHINES, api: bare, onRefresh: null })
    assert.equal(buttons(tree).length, 0, 'no machine action buttons, no refresh, no add')
    assert.equal(attr(tree, 'data-node-readonly').length, 0, 'read-only becomes a plain label')
    assert.ok(text(rowOf(tree, 'dev-box')).includes('可写'))
    const all = text(tree)
    for (const dead of ['纳入 Fleet', '移出 Fleet']) assert.equal(all.includes(dead), false)

    // only diagnose exists: only the diagnose button appears
    const partial = plugin.connectionClient({ transport: { diagnoseMachine: async () => ({ ok: true, steps: [] }) } })
    const partialTree = harness.render(plugin.NodesSection, { machines: MACHINES, api: partial })
    assert.deepEqual(actionsOf(partialTree, 'dev-box'), ['diagnose'])
    assert.deepEqual(actionsOf(partialTree, 'cold'), ['diagnose'])
  })

  it('the host reconnect callback is honoured, and reconnect alone is enough to offer 连接', async () => {
    const { harness, plugin } = mount()
    const reconnected = []
    const onlyReconnect = plugin.connectionClient({ transport: {} })
    const tree = harness.render(plugin.NodesSection, { machines: MACHINES, api: onlyReconnect, onReconnect: async (label) => { reconnected.push(label); return { ok: true } }, onRefresh: async () => {} })
    assert.deepEqual(actionsOf(tree, 'cold'), ['connect'], 'toggle/diagnose are unsupported here, reconnect is available through the host callback')
    await buttons(rowOf(tree, 'cold')).find((b) => b.props['data-node-action'] === 'connect').props.onClick()
    await flush()
    assert.deepEqual(reconnected, ['cold'])
  })

  it('custom hosts can be removed after an inline confirm; add panel imports from ~/.ssh/config and validates the manual form', async () => {
    const { harness, plugin } = mount()
    const { calls, client } = nodesApi(plugin)
    const refreshes = []
    const props = { machines: MACHINES, api: client, onRefresh: async (opts) => { refreshes.push(opts) } }
    let tree = harness.render(plugin.NodesSection, props)

    // remove: first click only asks
    assert.ok(actionsOf(tree, 'dev-box').includes('remove'), 'dev-box is a custom host')
    await buttons(rowOf(tree, 'dev-box')).find((b) => b.props['data-node-action'] === 'remove').props.onClick()
    tree = harness.render(plugin.NodesSection, props)
    assert.equal(calls.some((c) => c[0] === 'removeMachine'), false, 'the first click must not remove anything')
    await buttons(rowOf(tree, 'dev-box')).find((b) => b.props['data-node-action'] === 'remove-confirm').props.onClick()
    await flush()
    assert.deepEqual(plain(calls.at(-1)), ['removeMachine', 'dev-box'])

    // add panel
    tree = harness.render(plugin.NodesSection, props)
    assert.equal(attr(tree, 'data-nodes-add-panel').length, 0)
    attr(tree, 'data-nodes-add-toggle')[0].props.onClick()
    harness.render(plugin.NodesSection, props)
    await flush()
    tree = harness.render(plugin.NodesSection, props)
    const panel = attr(tree, 'data-nodes-add-panel')[0]
    assert.ok(panel)
    assert.ok(calls.some((c) => c[0] === 'getSshConfig'))
    const hosts = attr(panel, 'data-ssh-host')
    assert.deepEqual(hosts.map((h) => h.props['data-ssh-host']), ['build-box'], 'hosts that are already managed are not offered')
    assert.ok(text(hosts[0]).includes('ci@build.example'))

    await attr(panel, 'data-ssh-host-add', 'build-box')[0].props.onClick()
    await flush()
    assert.deepEqual(plain(calls.at(-1)), ['addMachine', { label: 'build-box', target: 'build-box', fleetEnabled: false, readOnly: false }])

    // manual form: invalid label is rejected before any request, then a valid one is sent
    tree = harness.render(plugin.NodesSection, props)
    const form = attr(tree, 'data-nodes-add-form')[0]
    const inputs = collect(form, (n) => n.type === 'input')
    const setValue = (input, value) => input.props.onChange({ target: { value } })
    setValue(inputs[0], 'bad label')
    setValue(inputs[1], 'dev@air.example')
    tree = harness.render(plugin.NodesSection, props)
    const before = calls.length
    attr(tree, 'data-nodes-add-form')[0].props.onSubmit({ preventDefault() {} })
    tree = harness.render(plugin.NodesSection, props)
    assert.ok(text(attr(tree, 'data-nodes-add-error')[0]).includes('名称只能用字母'))
    assert.equal(calls.length, before, 'no request for an invalid form')
    setValue(collect(attr(tree, 'data-nodes-add-form')[0], (n) => n.type === 'input')[0], 'air')
    tree = harness.render(plugin.NodesSection, props)
    attr(tree, 'data-nodes-add-form')[0].props.onSubmit({ preventDefault() {} })
    await flush()
    assert.deepEqual(plain(calls.at(-1)), ['addMachine', { label: 'air', target: 'dev@air.example', fleetEnabled: false, readOnly: false }])
    assert.equal(buttons(attr(harness.render(plugin.NodesSection, props), 'data-nodes-add-panel')[0]).filter((b) => b.props.className === 'connections-primary').length, 1, 'one primary button while the panel is open')
  })

  it('刷新状态 re-probes reachability; loading, empty and error states each render', async () => {
    const { harness, plugin } = mount()
    const { client } = nodesApi(plugin)
    const refreshes = []
    const onRefresh = async (opts) => { refreshes.push(opts); return opts?.probe ? { ok: true, machines: MACHINES.map((m) => ({ ...m, latencyMs: 7 })) } : undefined }

    let tree = harness.render(plugin.NodesSection, { machines: MACHINES, api: client, onRefresh })
    await buttons(tree).find((b) => b.props['data-nodes-refresh']).props.onClick()
    await flush()
    assert.deepEqual(plain(refreshes[0]), { probe: true })
    tree = harness.render(plugin.NodesSection, { machines: MACHINES, api: client, onRefresh })
    assert.ok(text(rowOf(tree, 'dev-box')).includes('7 ms'), 'the probed list replaces the stale one')

    // a failed probe is reported
    const failing = async () => ({ ok: false, message: '后端离线' })
    tree = harness.render(plugin.NodesSection, { machines: MACHINES, api: client, onRefresh: failing })
    await buttons(tree).find((b) => b.props['data-nodes-refresh']).props.onClick()
    await flush()
    tree = harness.render(plugin.NodesSection, { machines: MACHINES, api: client, onRefresh: failing })
    assert.ok(text(attr(tree, 'data-nodes-refresh-error')[0]).includes('后端离线'))

    // states with no machines
    const loading = harness.render(plugin.NodesSection, { machines: [], api: client, loading: true, onRefresh })
    assert.equal(attr(loading, 'data-nodes-skeleton').length, 1)
    assert.equal(attr(loading, 'data-nodes-empty').length, 0)
    const empty = harness.render(plugin.NodesSection, { machines: [], api: client, onRefresh })
    assert.ok(text(attr(empty, 'data-nodes-empty')[0]).includes('还没有接入远程主机'))
    const errored = harness.render(plugin.NodesSection, { machines: [], api: client, error: 'fetch 不可用', onRefresh })
    assert.ok(text(attr(errored, 'data-nodes-error')[0]).includes('无法读取主机列表：fetch 不可用'))
    assert.ok(buttonByText(attr(errored, 'data-nodes-error')[0], '重试'))
    assert.equal(attr(harness.render(plugin.NodesSection, { machines: MACHINES, api: client, loading: true, error: 'x', onRefresh }), 'data-nodes-skeleton').length, 0, 'known machines are never hidden behind a skeleton or error')
    // daemon card states
    const offline = harness.render(plugin.NodesSection, { machines: [], api: client, daemon: { connected: false, version: '', protocol: null, socket: '', error: '', workspaceCount: 0, paneCount: 0, agentCount: 0 } })
    assert.equal(attr(offline, 'data-nodes-local')[0].props['data-nodes-local-state'], 'offline')
    assert.ok(text(attr(offline, 'data-nodes-local')[0]).includes('请先启动 herdr'))
    assert.equal(attr(harness.render(plugin.NodesSection, { machines: [], api: client, daemon: null }), 'data-nodes-local-skeleton').length, 1)
  })

  /* ------------------------------------------------------------------------------------------ ACP */

  const PRESETS = [
    { id: 'claude-acp', name: 'Claude Code (ACP)', argv: ['claude-code-acp'], kind: 'claude', available: true },
    { id: 'codex-acp', name: 'Codex (ACP)', argv: ['codex-acp'], kind: 'codex', available: true },
  ]

  it('每个引擎都能「探测能力」: capability chips with the probe time, force on re-probe, failures explained', async () => {
    const { harness, plugin } = mount()
    const probes = []
    const adapter = {
      probePreset: async (id, opts) => {
        probes.push([id, opts])
        if (id === 'codex-acp') return { ok: false, status: 503, reason: 'cli-not-found', message: 'ENOENT' }
        return { ok: true, cached: false, presetId: id, capabilities: { resume: false, loadSession: true, list: true, resumeStrategy: 'acp-load' }, cachedAt: Date.now() }
      },
    }
    const api = plugin.connectionClient({ transport: adapter })
    const props = { enabled: true, presets: PRESETS, available: PRESETS, defaultCwd: '/repo/demo', api, onConnect: async () => ({ ok: true }) }
    let tree = harness.render(plugin.AcpSection, props)
    const probeBtn = (t, id) => attr(t, 'data-acp-probe-btn', id)[0]
    assert.equal(text(probeBtn(tree, 'claude-acp')), '探测能力')
    assert.equal(attr(tree, 'data-acp-capabilities').length, 0, 'nothing is shown until a probe ran')

    await probeBtn(tree, 'claude-acp').props.onClick()
    await flush()
    tree = harness.render(plugin.AcpSection, props)
    assert.deepEqual(plain(probes[0]), ['claude-acp', {}])
    const chips = attr(tree, 'data-acp-cap')
    assert.deepEqual(chips.map((c) => [c.props['data-acp-cap'], text(c)]), [['load', '可回放'], ['list', '可列出']])
    assert.ok(text(attr(tree, 'data-acp-probe-time')[0]).startsWith('刚刚探测'))
    assert.equal(text(probeBtn(tree, 'claude-acp')), '重新探测')

    await probeBtn(tree, 'claude-acp').props.onClick()
    await flush()
    assert.deepEqual(plain(probes[1]), ['claude-acp', { force: true }], 're-probing bypasses the cache')

    // failure
    tree = harness.render(plugin.AcpSection, props)
    await probeBtn(tree, 'codex-acp').props.onClick()
    await flush()
    tree = harness.render(plugin.AcpSection, props)
    assert.ok(text(attr(tree, 'data-acp-probe-error', 'codex-acp')[0]).includes('没有找到这个引擎的命令'))

    // summary-only engine and the "cached" note
    const summaryApi = plugin.connectionClient({ transport: { probePreset: async () => ({ ok: true, cached: true, cachedAt: Date.now() - 3 * 60_000, capabilities: { resume: false, loadSession: false, list: false } }) } })
    const summaryProps = { ...props, api: summaryApi }
    harness.render(plugin.AcpSection, summaryProps)
    const summaryTree0 = harness.render(plugin.AcpSection, summaryProps)
    await probeBtn(summaryTree0, 'claude-acp').props.onClick()
    await flush()
    const summaryTree = harness.render(plugin.AcpSection, summaryProps)
    assert.deepEqual(attr(summaryTree, 'data-acp-cap').map((c) => text(c)), ['仅摘要续聊'])
    assert.ok(text(attr(summaryTree, 'data-acp-probe-time')[0]).includes('3 分钟前探测 · 缓存结果'))
  })

  it('没有探测接口的适配器：不渲染「探测能力」', () => {
    const { harness, plugin } = mount()
    const api = plugin.connectionClient({ transport: {} })
    assert.equal(typeof api.acp.probePreset, 'function', 'the facade always lists it')
    const tree = harness.render(plugin.AcpSection, { enabled: true, presets: PRESETS, available: PRESETS, api })
    assert.equal(attr(tree, 'data-acp-probe-btn').length, 0)
  })

  it('历史对话: one compact card with one primary button that opens the shared picker; the count appears when cheaply known', async () => {
    const { harness, plugin } = mount()
    const picker = []
    plugin.subscribeAcpHistoryPicker((state) => picker.push(state))
    const listCalls = []
    const api = plugin.connectionClient({ transport: { listHistory: async (params) => { listCalls.push(params); return { ok: true, items: [], total: 128, nextCursor: 'x' } } } })
    const props = { enabled: true, presets: PRESETS, available: PRESETS, defaultCwd: '/repo/demo', api, sessions: [{ id: 'acp:live-1', title: 'claude', presetId: 'claude', cwd: '/repo/demo', running: true, status: 'idle', turnCount: 3, frameCount: 0 }], persisted: [{ id: 'acp:old-1', title: 'old', running: false }] }
    harness.render(plugin.AcpSection, props)
    await flush()
    const tree = harness.render(plugin.AcpSection, props)

    assert.deepEqual(plain(listCalls[0]), { limit: 1 }, 'the count is one cheap query, not a list')
    const card = attr(tree, 'data-acp-history-card', 'true')[0]
    assert.ok(text(card).includes('历史对话'))
    assert.equal(text(attr(card, 'data-acp-history-count')[0]), '已索引 128 条')
    const primaries = buttons(tree).filter((b) => b.props.className === 'connections-primary')
    assert.equal(primaries.length, 1, 'exactly one primary button in the ACP section')
    assert.equal(primaries[0].props['data-acp-open-history-picker'], 'true')
    assert.equal(text(primaries[0]).trim(), '导入历史对话…')
    assert.equal(attr(tree, 'data-acp-open-history-picker').length, 1)

    primaries[0].props.onClick()
    const opened = picker.at(-1)
    assert.equal(opened.open, true)
    assert.equal(opened.workspacePath, '/repo/demo')

    // no wall of resume buttons, no jargon
    const all = text(tree)
    assert.equal(all.includes('恢复会话'), false)
    assert.equal(all.includes('历史会话'), false)
    assert.equal(all.includes('confirm: true'), false)
    assert.equal(attr(tree, 'data-acp-resume-btn').length, 0)
    assert.equal(attr(tree, 'data-acp-session-id').length, 1, 'only the running session is listed')
    const row = text(attr(tree, 'data-acp-session-id', 'acp:live-1')[0])
    assert.ok(row.includes('demo'), 'a generic engine-name title falls back to the folder name')
    assert.ok(row.includes('3 轮对话'))
    assert.equal(row.includes('帧'), false)
    assert.ok(row.includes('空闲'))
  })

  it('ACP states: loading skeleton, empty hint, inline error with retry; the disabled copy has no protocol flags', () => {
    const { harness, plugin } = mount()
    const api = plugin.connectionClient({ transport: {} })
    const loading = harness.render(plugin.AcpSection, { enabled: true, loading: true, api })
    assert.equal(attr(loading, 'data-acp-skeleton').length, 1)
    const empty = harness.render(plugin.AcpSection, { enabled: true, api })
    assert.ok(text(attr(empty, 'data-acp-empty')[0]).includes('未在本机 PATH 检出内置 ACP CLI'))
    const retried = []
    const failed = harness.render(plugin.AcpSection, { enabled: true, error: '读取失败', api, onRefresh: () => retried.push(1) })
    const alert = attr(failed, 'data-acp-error')[0]
    assert.ok(text(alert).includes('无法读取 ACP 引擎列表：读取失败'))
    buttonByText(alert, '重试').props.onClick()
    assert.equal(retried.length, 1)
    // known engines are never hidden behind a skeleton
    assert.equal(attr(harness.render(plugin.AcpSection, { enabled: true, loading: true, presets: PRESETS, available: PRESETS, api }), 'data-acp-skeleton').length, 0)
    const off = harness.render(plugin.AcpSection, { enabled: false, api })
    assert.equal(text(off).includes('confirm: true'), false)
    assert.ok(text(off).includes('ACP 已关闭'))
    assert.equal(buttons(off).filter((b) => b.props.className === 'connections-primary').length, 0)
  })

  it('停止 / 启用 failures show a reason; toggling reports the backend answer', async () => {
    const { harness, plugin } = mount()
    const api = plugin.connectionClient({ transport: {} })
    const toggles = []
    const props = { enabled: true, api, sessions: [{ id: 'acp:live-1', title: 'x', running: true }], onToggle: async (next) => { toggles.push(next); return { ok: false, message: '写策略只读' } }, onStop: async () => ({ ok: false, message: '只读策略禁止停止会话' }) }
    let tree = harness.render(plugin.AcpSection, props)
    const toggle = collect(tree, (n) => n.type === 'input' && n.props.type === 'checkbox')[0]
    await toggle.props.onChange({ target: { checked: false } })
    await flush()
    tree = harness.render(plugin.AcpSection, props)
    assert.deepEqual(toggles, [false])
    assert.ok(text(collect(tree, (n) => n.props?.role === 'alert')[0]).includes('写策略只读'))
  })

  /* ------------------------------------------------------------------------------------------ workspaces */

  const PLAN_DATA = {
    ok: true,
    workspaceCatalog: [],
    bindings: [
      { sessionId: 'fleet-acp-live', workspaceId: 'w1', hidden: false, title: 'Live one' },
      { sessionId: 'fleet-acp-hidden', workspaceId: 'w2', hidden: true, title: 'Hidden one' },
      { sessionId: 'fleet-acp-d', workspaceId: 'w4', hidden: false },
    ],
    workspaces: [
      { id: 'w1', path: '/repo/demo', title: 'demo', sessionIds: ['fleet-acp-live', 'fleet-acp-gone'] },
      { id: 'w2', path: '/repo/api', title: 'api', sessionIds: ['fleet-acp-hidden'] },
      { id: 'w4', path: '/repo/empty', title: 'empty', sessionIds: [] },
    ],
  }

  it('清理: click only previews (dry run); the estimate lists what would go; cancel does nothing; confirm runs once with one result', async () => {
    const { harness, plugin } = mount()
    const cleanups = []
    const api = { workspaceSync: { getBindings: async () => PLAN_DATA, cleanupWorkspaces: async () => { cleanups.push(1); return { ok: true, removedCount: 2, archivedCount: 3 } } } }
    const props = { prefs: null, api }
    harness.render(plugin.WorkspaceSyncSection, props)
    await flush()
    let tree = harness.render(plugin.WorkspaceSyncSection, props)

    const entry = attr(tree, 'data-workspace-sync-cleanup', 'true')[0]
    assert.ok(text(entry).includes('清理空工作区与僵尸会话…'))
    assert.equal(attr(tree, 'data-workspace-sync-cleanup-preview').length, 0)
    entry.props.onClick()
    await flush()
    tree = harness.render(plugin.WorkspaceSyncSection, props)

    assert.deepEqual(cleanups, [], 'the first click is a dry run')
    const preview = attr(tree, 'data-workspace-sync-cleanup-preview')[0]
    assert.equal(preview.props['data-workspace-sync-cleanup-preview'], 'preview')
    const previewText = text(preview)
    assert.ok(previewText.includes('预估'), 'the list is labelled an estimate')
    assert.ok(previewText.includes('将归档 2 个失效会话'))
    assert.ok(previewText.includes('fleet-acp-gone') && previewText.includes('Hidden one'))
    // w2 is emptied by archiving its only (hidden) session, w4 is already empty
    assert.ok(previewText.includes('将移除 2 个空工作区') && previewText.includes('api') && previewText.includes('empty'))
    assert.ok(previewText.includes('不会删除磁盘上的代码目录'))
    assert.equal(buttons(preview).some((b) => b.props.className === 'connections-primary'), false, 'the destructive confirm is not styled as the primary action')
    assert.equal(attr(tree, 'data-workspace-sync-cleanup', 'true')[0].props.disabled, true, 'the entry is disabled while the preview is open')

    // cancel
    attr(preview, 'data-workspace-sync-cleanup-cancel')[0].props.onClick()
    tree = harness.render(plugin.WorkspaceSyncSection, props)
    assert.equal(attr(tree, 'data-workspace-sync-cleanup-preview').length, 0)
    assert.deepEqual(cleanups, [])

    // confirm
    attr(tree, 'data-workspace-sync-cleanup', 'true')[0].props.onClick()
    await flush()
    tree = harness.render(plugin.WorkspaceSyncSection, props)
    await attr(tree, 'data-workspace-sync-cleanup-confirm')[0].props.onClick()
    await flush()
    tree = harness.render(plugin.WorkspaceSyncSection, props)
    assert.deepEqual(cleanups, [1])
    assert.equal(occurrences(text(tree), '已清理 2 个空工作区，归档 3 个失效会话'), 1, 'one result message')
    assert.equal(attr(tree, 'data-workspace-sync-cleanup-preview').length, 0)
  })

  it('清理: with nothing to estimate the preview says so honestly, failures are shown, a missing API is reported without a preview', async () => {
    const { harness, plugin } = mount()
    // no workspace list from the backend -> cannot estimate, still needs the explicit confirm
    const failing = { workspaceSync: { getBindings: async () => ({ ok: true, workspaceCatalog: [], bindings: [] }), cleanupWorkspaces: async () => ({ ok: false, message: 'host 不可用' }) } }
    const props = { prefs: null, api: failing }
    harness.render(plugin.WorkspaceSyncSection, props)
    await flush()
    let tree = harness.render(plugin.WorkspaceSyncSection, props)
    attr(tree, 'data-workspace-sync-cleanup', 'true')[0].props.onClick()
    await flush()
    tree = harness.render(plugin.WorkspaceSyncSection, props)
    assert.ok(text(attr(tree, 'data-workspace-sync-cleanup-preview')[0]).includes('无法预估'))
    await attr(tree, 'data-workspace-sync-cleanup-confirm')[0].props.onClick()
    await flush()
    tree = harness.render(plugin.WorkspaceSyncSection, props)
    assert.ok(text(attr(tree, 'data-workspace-sync-cleanup-error')[0]).includes('host 不可用'))
    assert.equal(attr(tree, 'data-workspace-sync-cleanup-result').length, 0)

    // empty estimate (fresh mount: component state is per harness)
    const quietMount = mount()
    const quiet = { workspaceSync: { getBindings: async () => ({ ok: true, workspaceCatalog: [], bindings: [], workspaces: [{ id: 'w1', path: '/repo/demo', title: 'demo', sessionIds: [] }] }), cleanupWorkspaces: async () => ({ ok: true }) } }
    const quietProps = { prefs: null, api: quiet }
    quietMount.harness.render(quietMount.plugin.WorkspaceSyncSection, quietProps)
    await flush()
    tree = quietMount.harness.render(quietMount.plugin.WorkspaceSyncSection, quietProps)
    attr(tree, 'data-workspace-sync-cleanup', 'true')[0].props.onClick()
    await flush()
    tree = quietMount.harness.render(quietMount.plugin.WorkspaceSyncSection, quietProps)
    assert.ok(text(attr(tree, 'data-workspace-sync-cleanup-preview')[0]).includes('没有发现失效会话或空工作区'))

    // no API at all
    const bare = mount()
    const none = bare.harness.render(bare.plugin.WorkspaceSyncSection, { prefs: null, api: {} })
    attr(none, 'data-workspace-sync-cleanup', 'true')[0].props.onClick()
    await flush()
    const noneAfter = bare.harness.render(bare.plugin.WorkspaceSyncSection, { prefs: null, api: {} })
    assert.equal(attr(noneAfter, 'data-workspace-sync-cleanup-preview').length, 0)
    assert.ok(attr(noneAfter, 'data-workspace-sync-cleanup-error')[0])
  })

  it('the cleanup result is shown once for the whole view (no second global banner), and the view refreshes its data', async () => {
    const { harness, plugin } = mount()
    let cleaned = 0
    const transport = {
      getMachines: async () => ({ ok: true, machines: [] }),
      getWorkspaceSyncPrefs: async () => ({ ok: true, prefs: {} }),
      getWorkspaceSyncBindings: async () => PLAN_DATA,
      cleanupWorkspaces: async () => { cleaned += 1; return { ok: true, removedCount: 1, archivedCount: 2 } },
    }
    const props = { state: FLEET_STATE, machines: [], transport, baseUrl: '', initialSection: 'workspace-sync' }
    harness.render(plugin.ConnectionsView, props)
    await flush()
    let tree = harness.render(plugin.ConnectionsView, props)
    attr(tree, 'data-workspace-sync-cleanup', 'true')[0].props.onClick()
    await flush()
    tree = harness.render(plugin.ConnectionsView, props)
    assert.equal(cleaned, 0)
    await attr(tree, 'data-workspace-sync-cleanup-confirm')[0].props.onClick()
    await flush()
    tree = harness.render(plugin.ConnectionsView, props)
    assert.equal(cleaned, 1)
    assert.equal(occurrences(text(tree), '已清理 1 个空工作区，归档 2 个失效会话'), 1)
    assert.equal(attr(tree, 'role', 'status').filter((n) => text(n).includes('已清理')).length, 1)
  })

  it('the developer diagnostics card appears only in dev mode (prop or the localStorage switch)', async () => {
    const api = { workspaceSync: { getBindings: async () => PLAN_DATA }, diagnostics: { getDiagnostics: async () => ({ cacheStats: { hitRate: 0.5, hits: 1, misses: 1 } }) } }
    const off = mount()
    assert.equal(attr(off.harness.render(off.plugin.WorkspaceSyncSection, { prefs: null, api }), 'data-runtime-diagnostics-card').length, 0)

    const prop = mount()
    assert.equal(attr(prop.harness.render(prop.plugin.WorkspaceSyncSection, { prefs: null, api, devMode: true }), 'data-runtime-diagnostics-card').length, 1)

    const stored = mount({ extraSandbox: { localStorage: { getItem: (key) => (key === DEV_KEY ? '1' : null) } } })
    assert.equal(attr(stored.harness.render(stored.plugin.WorkspaceSyncSection, { prefs: null, api }), 'data-runtime-diagnostics-card').length, 1)
    const notOne = mount({ extraSandbox: { localStorage: { getItem: () => 'true' } } })
    assert.equal(attr(notOne.harness.render(notOne.plugin.WorkspaceSyncSection, { prefs: null, api }), 'data-runtime-diagnostics-card').length, 0, 'only the exact value 1 counts')

    // and it never even asks the backend for diagnostics while hidden
    const asked = []
    const spy = { workspaceSync: { getBindings: async () => PLAN_DATA }, diagnostics: { getDiagnostics: async () => { asked.push(1); return {} } } }
    const quiet = mount()
    quiet.harness.render(quiet.plugin.WorkspaceSyncSection, { prefs: null, api: spy })
    await flush()
    assert.deepEqual(asked, [])
    const loud = mount()
    loud.harness.render(loud.plugin.WorkspaceSyncSection, { prefs: null, api: spy, devMode: true })
    await flush()
    assert.equal(asked.length >= 1, true)
  })

  it('the old Herdr sync options are gone; 保存策略 stays the one primary button and reports its result', async () => {
    const { harness, plugin } = mount()
    const saved = []
    const props = { prefs: { engineFilter: 'acp', syncMode: 'whitelist' }, api: {}, onSave: async (draft) => { saved.push(draft); return { ok: false, message: '写策略为只读' } } }
    let tree = harness.render(plugin.WorkspaceSyncSection, props)
    const all = text(tree)
    for (const gone of ['同步策略', '默认隐藏纯 Shell', '仅展示活跃面板', '闲置阈值', '同步 Herdr']) assert.equal(all.includes(gone), false, gone)
    for (const kept of ['引擎筛选', '启用工作区同步', '同步 ACP 工作区']) assert.ok(all.includes(kept), kept)
    const primaries = buttons(tree).filter((b) => b.props.className === 'connections-primary')
    assert.equal(primaries.length, 1)
    assert.ok(text(primaries[0]).includes('保存策略'))

    await primaries[0].props.onClick()
    await flush()
    assert.equal(saved[0].syncMode, 'whitelist', 'values whose controls were removed round-trip untouched')
    tree = harness.render(plugin.WorkspaceSyncSection, props)
    assert.ok(text(attr(tree, 'data-workspace-sync-save-note', 'error')[0]).includes('保存失败：写策略为只读'))
  })

  const CATALOG = [
    {
      path: '/repo/demo',
      title: 'demo',
      acpCount: 1,
      herdrCount: 1,
      blockedCount: 1,
      tags: [{ id: 'main-dev', label: '主力开发', color: 'blue' }],
      sessions: [
        { sessionId: 'fleet-acp-1', title: 'ACP session', engine: 'acp', status: 'blocked', effectiveTags: [] },
        { sessionId: 'herdr-1', title: 'Herdr pane', engine: 'herdr', status: 'working', effectiveTags: [] },
      ],
    },
    { path: '/repo/api', title: 'api', acpCount: 1, herdrCount: 0, tags: [], sessions: [] },
  ]

  it('workspace rows: one-line structure, token-coloured swatches (no hex), no Herdr launch, refusals surfaced, Herdr rows cannot open a native chat', async () => {
    const { harness, plugin } = mount()
    const spawned = []
    const api = { workspaceSync: { spawnSession: async (body) => { spawned.push(body); return { ok: false, reason: 'herdr-zero-write', message: 'Herdr 视口已解耦，不再写入 DSH 原生会话' } } } }
    const props = { catalog: CATALOG, prefs: { tags: [{ id: 'main-dev', label: '主力开发', color: 'blue' }, { id: 'review', label: '审校', color: 'amber' }] }, api, onRefresh: () => {} }
    let tree = harness.render(plugin.WorkspaceManager, props)

    const rows = attr(tree, 'data-ws-row')
    assert.equal(rows.length, 2)
    for (const row of rows) {
      const main = Array.isArray(row.props.children) ? row.props.children[0] : row.props.children
      assert.equal(main.props.className, 'fl-ws-main', 'every row is one fixed line, so row heights stay consistent')
      assert.equal(row.props.style, undefined, 'no inline layout on rows')
    }
    assert.ok(text(rows[0]).includes('需要你 · 1'))
    assert.ok(text(rows[0]).includes('ACP · 1') && text(rows[0]).includes('Herdr · 1'))

    // expand the first workspace
    collect(rows[0], (n) => n.type === 'button' && n.props['aria-label'] === '展开子会话')[0].props.onClick()
    tree = harness.render(plugin.WorkspaceManager, props)
    const kids = attr(tree, 'data-ws-children', '/repo/demo')[0]
    const launchRow = collect(kids, (n) => n.props?.className === 'fl-ws-launch connections-actions')[0]
    assert.deepEqual(buttons(launchRow).map((b) => text(b).trim()), ['Claude ACP', 'Codex ACP'], 'the refused Herdr quick launch is gone')
    assert.equal(text(kids).includes('+ Herdr'), false)
    const subs = collect(kids, (n) => n.props?.className === 'fl-ws-sub')
    assert.equal(subs.length, 2)
    assert.ok(buttonByText(subs[0], '打开原生对话'), 'ACP sessions can open their native chat')
    assert.equal(buttonByText(subs[1], '打开原生对话'), undefined, 'Herdr is zero-write: there is no native chat to open')
    assert.ok(text(subs[0]).includes('需要你') && text(subs[1]).includes('运行中'), 'status uses the shared vocabulary')

    // a refused quick launch is shown, not swallowed
    await buttons(launchRow)[0].props.onClick()
    await flush()
    tree = harness.render(plugin.WorkspaceManager, props)
    assert.equal(spawned[0].engine, 'acp')
    assert.equal(spawned[0].cwd, '/repo/demo')
    const notice = attr(tree, 'data-ws-notice', 'true')[0]
    assert.equal(notice.props.role, 'alert')
    assert.ok(text(notice).includes('Herdr 视口已解耦'))

    // swatches: colour comes from the --fl-tag-* data-color rules; no inline hex anywhere in the tree
    collect(tree, (n) => n.type === 'button' && n.props['data-ws-tag-library-toggle'] === 'true')[0].props.onClick()
    tree = harness.render(plugin.WorkspaceManager, props)
    const picks = collect(tree, (n) => n.props?.role === 'radio')
    assert.equal(picks.length, 8, 'all eight tag colours')
    for (const pick of picks) {
      assert.match(pick.props.className, /fl-ws-dot/)
      assert.ok(['blue', 'indigo', 'purple', 'emerald', 'amber', 'rose', 'teal', 'slate'].includes(pick.props['data-color']))
      assert.equal(pick.props.style, undefined)
    }
    const inlineHex = collect(tree, (n) => n.props?.style && JSON.stringify(n.props.style).match(/#[0-9a-f]{3,8}/i))
    assert.equal(inlineHex.length, 0)
  })

  it('workspace states: skeleton while the first read is in flight, inline error with retry, and the empty hints', () => {
    const { harness, plugin } = mount()
    const retried = []
    const prefs = { tags: [] }
    const loading = harness.render(plugin.WorkspaceManager, { catalog: null, bindings: [], prefs, loading: true })
    assert.equal(attr(loading, 'data-ws-skeleton').length, 1)
    const failed = harness.render(plugin.WorkspaceManager, { catalog: null, bindings: [], prefs, error: '读取工作区目录失败', onRefresh: () => retried.push(1) })
    assert.ok(text(attr(failed, 'data-ws-error')[0]).includes('无法读取工作区：读取工作区目录失败'))
    buttonByText(attr(failed, 'data-ws-error')[0], '重试').props.onClick()
    assert.equal(retried.length, 1)
    const empty = harness.render(plugin.WorkspaceManager, { catalog: null, bindings: [], prefs })
    assert.ok(text(attr(empty, 'data-ws-empty')[0]).includes('暂未发现'))
    assert.equal(attr(harness.render(plugin.WorkspaceManager, { catalog: CATALOG, prefs, loading: true, error: 'x' }), 'data-ws-skeleton').length, 0)
  })

  /* ------------------------------------------------------------------------------------------ toolchain */

  const BLUEPRINT = { id: 'squad', name: 'Fullstack squad', members: [{ key: 'lead', kind: 'claude', cwd: '/repo/demo' }, { key: 'reviewer', kind: 'codex' }], links: [{ from: 'lead', to: 'reviewer' }] }

  it('蓝图 without apply support: 预演应用 and import are hidden and the notice says what is missing', () => {
    const { harness, plugin } = mount()
    const tree = harness.render(plugin.ToolchainSection, { tools: [], blueprints: [BLUEPRINT], blueprintSupport: { list: false, apply: false }, onApply: async () => ({ ok: true }) })
    const note = attr(tree, 'data-blueprint-unsupported', 'true')[0]
    assert.ok(text(note).includes('getBlueprints') && text(note).includes('applyBlueprint'))
    assert.equal(buttonByText(tree, '预演应用'), undefined, 'no 预演应用 button')
    assert.equal(attr(tree, 'data-blueprint-preview-btn').length, 0)
    assert.equal(collect(tree, (n) => n.type === 'input' && n.props.type === 'file').length, 0, 'no import entry either: it could only dead-end')
    assert.equal(text(tree).includes('Fullstack squad'), false, 'no library is shown when it cannot be applied')
  })

  it('蓝图 with apply support: 预演应用 previews locally, only 确认应用 calls the SDK, results and errors are shown', async () => {
    const { harness, plugin } = mount()
    const applied = []
    let result = { ok: true, applied: 2 }
    const props = { tools: [], blueprints: [BLUEPRINT], blueprintSupport: { list: true, apply: true }, onApply: async (payload) => { applied.push(payload); return result } }
    let tree = harness.render(plugin.ToolchainSection, props)
    assert.equal(buttons(tree).filter((b) => b.props.className === 'connections-primary').length, 0, 'no primary button until there is something to confirm')
    attr(tree, 'data-blueprint-preview-btn', 'squad')[0].props.onClick()
    tree = harness.render(plugin.ToolchainSection, props)
    assert.deepEqual(applied, [], 'previewing never applies')
    const preview = attr(tree, 'data-blueprint-preview', 'true')[0]
    const previewText = text(preview)
    assert.ok(previewText.includes('预演：Fullstack squad') && previewText.includes('2 个成员') && previewText.includes('1 条连线'))
    assert.ok(previewText.includes('lead') && previewText.includes('claude · /repo/demo') && previewText.includes('reviewer'))
    assert.ok(previewText.includes('不会创建任何会话'))
    assert.equal(buttons(tree).filter((b) => b.props.className === 'connections-primary').length, 1, 'the confirm is the one primary')

    // cancel, then apply with a failure, then success
    attr(preview, 'data-blueprint-cancel')[0].props.onClick()
    tree = harness.render(plugin.ToolchainSection, props)
    assert.equal(attr(tree, 'data-blueprint-preview').length, 0)
    attr(tree, 'data-blueprint-preview-btn', 'squad')[0].props.onClick()
    tree = harness.render(plugin.ToolchainSection, props)
    result = { ok: false, message: '成员 reviewer 的引擎未安装' }
    await attr(tree, 'data-blueprint-apply-confirm')[0].props.onClick()
    await flush()
    tree = harness.render(plugin.ToolchainSection, props)
    assert.deepEqual(plain(applied.at(-1)), { blueprint: BLUEPRINT, confirm: true })
    assert.ok(text(attr(tree, 'data-blueprint-note', 'error')[0]).includes('应用失败：成员 reviewer 的引擎未安装'))
    assert.equal(attr(tree, 'data-blueprint-preview').length, 1, 'a failed apply keeps the preview so it can be retried')
    result = { ok: true }
    await attr(tree, 'data-blueprint-apply-confirm')[0].props.onClick()
    await flush()
    tree = harness.render(plugin.ToolchainSection, props)
    assert.ok(text(attr(tree, 'data-blueprint-note', 'ok')[0]).includes('已应用蓝图「Fullstack squad」'))
    assert.equal(attr(tree, 'data-blueprint-preview').length, 0)
  })

  it('工具链 states and 重新体检 results are shown; the view falls back to the real cicd method when probeToolchain is missing', async () => {
    const { harness, plugin } = mount()
    const retried = []
    const loading = harness.render(plugin.ToolchainSection, { tools: [], loading: true })
    assert.equal(attr(loading, 'data-toolchain-skeleton').length, 1)
    const failed = harness.render(plugin.ToolchainSection, { tools: [], error: '读取失败', onRetry: () => retried.push(1) })
    buttonByText(attr(failed, 'data-toolchain-error')[0], '重试').props.onClick()
    assert.equal(retried.length, 1)
    const empty = harness.render(plugin.ToolchainSection, { tools: [] })
    assert.ok(text(attr(empty, 'data-toolchain-empty')[0]).includes('还没有体检结果'))
    const withTools = harness.render(plugin.ToolchainSection, { tools: [{ id: 'git', ok: true, version: 'git 2.45' }, { id: 'gh', ok: false }] })
    const tiles = text(withTools)
    assert.ok(tiles.includes('可用') && tiles.includes('未找到') && tiles.includes('未检测'))

    // 重新体检 result is shown (secondary button)
    const probeProps = { tools: [], onProbe: async () => ({ ok: false, message: '后端离线' }) }
    let tree = harness.render(plugin.ToolchainSection, probeProps)
    const probe = attr(tree, 'data-toolchain-probe', 'true')[0]
    assert.notEqual(probe.props.className, 'connections-primary')
    await probe.props.onClick()
    await flush()
    tree = harness.render(plugin.ToolchainSection, probeProps)
    assert.ok(text(attr(tree, 'data-toolchain-probe-note', 'error')[0]).includes('体检失败：后端离线'))

    // end to end: a transport with getCiCdTools but no probeToolchain / blueprint methods
    const toolCalls = []
    const transport = { getCiCdTools: async (opts) => { toolCalls.push(opts); return { ok: true, tools: { git: { installed: true, version: 'git 2.45' } } } } }
    const props = { state: FLEET_STATE, machines: [], transport, baseUrl: '', initialSection: 'toolchain' }
    harness.render(plugin.ConnectionsView, props)
    await flush()
    tree = harness.render(plugin.ConnectionsView, props)
    assert.ok(attr(tree, 'data-blueprint-unsupported', 'true')[0], 'the real client reports no blueprint adapter methods')
    assert.ok(text(tree).includes('可用'), 'a {name: {...}} tool map is understood')
    await attr(tree, 'data-toolchain-probe', 'true')[0].props.onClick()
    await flush()
    assert.ok(toolCalls.some((call) => call && call.refresh === true), 're-check uses the cicd method that exists instead of a dead one')
    tree = harness.render(plugin.ConnectionsView, props)
    assert.ok(attr(tree, 'data-toolchain-probe-note', 'ok')[0])
  })
})
