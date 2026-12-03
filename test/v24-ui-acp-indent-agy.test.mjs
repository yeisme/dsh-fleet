import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'

const LEASED_SOURCE_PATHS = [
  'src/bridge/model-engine-options.jsx',
  'src/bridge/native-chat-bridge.jsx',
  'src/bridge/fleet-bridge-store.js',
  'src/fleet/pane-view.jsx',
]

function createHookHarness({ portalToBody = false } = {}) {
  const states = new Map()
  const refs = new Map()
  const effects = new Map()
  const cleanups = new Map()
  let currentScope = 'root'
  let stateIdx = 0
  let refIdx = 0
  let effectIdx = 0
  let pendingEffects = []
  const portalElements = new Map()
  const docListeners = new Map()

  const makeMockDomEl = (tag) => {
    const elListeners = new Map()
    return {
      tagName: String(tag || 'DIV').toUpperCase(),
      addEventListener(type, fn) {
        if (!elListeners.has(type)) elListeners.set(type, new Set())
        elListeners.get(type).add(fn)
      },
      removeEventListener(type, fn) {
        elListeners.get(type)?.delete(fn)
      },
      dispatchEvent(ev) {
        for (const fn of [...(elListeners.get(ev.type) || [])]) fn(ev)
      },
      getListenerCount(type) {
        return elListeners.get(type)?.size || 0
      },
      contains(target) {
        return target === this
      },
      getBoundingClientRect() {
        return { top: 200, left: 120, right: 320, bottom: 234, width: 200, height: 34 }
      },
    }
  }

  const mockDocument = {
    body: { nodeName: 'BODY' },
    documentElement: { setAttribute() {}, style: {} },
    head: { appendChild() {} },
    createElement: (tag) => ({ tagName: String(tag || 'div').toUpperCase(), style: {}, setAttribute() {}, appendChild() {}, getContext: () => null }),
    getElementById: () => null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn)
    },
    dispatchEvent(ev) {
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev)
    },
  }

  const Fragment = Symbol('Fragment')
  const createElement = (type, props, ...children) => ({
    type,
    props: {
      ...(props || {}),
      ...(children.length === 1 ? { children: children[0] } : children.length > 1 ? { children } : {}),
    },
  })

  const React = {
    Fragment,
    createElement,
    forwardRef(renderFn) {
      return (props) => renderFn(props, null)
    },
    useState(initial) {
      const key = `${currentScope}:s:${stateIdx++}`
      if (!states.has(key)) states.set(key, typeof initial === 'function' ? initial() : initial)
      const setState = (next) => {
        states.set(key, typeof next === 'function' ? next(states.get(key)) : next)
      }
      return [states.get(key), setState]
    },
    useRef(initial) {
      const key = `${currentScope}:r:${refIdx++}`
      if (!refs.has(key)) refs.set(key, { current: initial })
      return refs.get(key)
    },
    useEffect(fn, deps) {
      const key = `${currentScope}:e:${effectIdx++}`
      const prev = effects.get(key)
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]))
      effects.set(key, { fn, deps })
      if (changed) pendingEffects.push({ key, fn })
    },
    useLayoutEffect(fn, deps) {
      return React.useEffect(fn, deps)
    },
    useId() { return 'test-id' },
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot()
    },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
  }

  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  const portalCalls = []
  const seeds = {
    ...Object.fromEntries(SEEDS.map((spec) => [spec, {}])),
    react: React,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment },
    'react-dom': {
      createPortal: (node, container) => {
        portalCalls.push({ node, container })
        return node
      },
    },
    '@tanstack/react-virtual': { useVirtualizer: () => ({}) },
  }

  function renderElement(node, path = '0') {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map((child, i) => renderElement(child, `${path}.${i}`)).filter((v) => v !== null)
    if (typeof node === 'object') {
      if (node.type === Fragment) return renderElement(node.props?.children, `${path}.F`)
      if (typeof node.type === 'function') {
        const prevScope = currentScope
        const prevS = stateIdx
        const prevR = refIdx
        const prevE = effectIdx
        currentScope = `${path}:${node.type.name || 'fn'}`
        stateIdx = 0
        refIdx = 0
        effectIdx = 0
        try {
          const out = node.type(node.props || {})
          return renderElement(out, `${path}.C`)
        } finally {
          currentScope = prevScope
          stateIdx = prevS
          refIdx = prevR
          effectIdx = prevE
        }
      }
      const props = node.props ? { ...node.props } : {}
      if (props.ref && typeof props.ref === 'object') {
        const key = props['data-fleet-submenu-portal'] || props['data-fleet-engine-trigger']
        if (key) {
          if (!portalElements.has(key)) portalElements.set(key, makeMockDomEl(node.type))
          props.ref.current = portalElements.get(key)
        }
      }
      if ('children' in props) props.children = renderElement(props.children, `${path}.c`)
      return { type: node.type, props }
    }
    return null
  }

  function render(Component, props) {
    pendingEffects = []
    const tree = renderElement({ type: Component, props }, 'root')
    const toRun = pendingEffects
    pendingEffects = []
    for (const item of toRun) {
      const prevCleanup = cleanups.get(item.key)
      if (typeof prevCleanup === 'function') prevCleanup()
      const cleanup = item.fn()
      cleanups.set(item.key, typeof cleanup === 'function' ? cleanup : null)
    }
    return tree
  }

  function findAll(node, predicate, out = []) {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
      for (const child of node) findAll(child, predicate, out)
      return out
    }
    if (predicate(node)) out.push(node)
    if (node.props?.children !== undefined) findAll(node.props.children, predicate, out)
    return out
  }

  function textOf(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (typeof node === 'object' && node.props?.children !== undefined) return textOf(node.props.children)
    return ''
  }

  return {
    seeds,
    render,
    findAll,
    textOf,
    portalCalls,
    portalElements,
    mockDocument: portalToBody ? mockDocument : undefined,
  }
}

function bundleComponentModule(relPath, seeds, { mockDocument } = {}) {
  const result = build(['--entry', join(ROOT, relPath), '--no-legacy'])
  assert.equal(result.status, 0, `Failed to bundle ${relPath}: ${result.stderr}`)
  let handoff
  const mockNav = { userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', appVersion: '5.0 (Macintosh)', vendor: 'Apple', language: 'en-US' }
  const sandbox = {
    window: {
      __ModuleLoader__: { load: (h) => { handoff = h } },
      innerWidth: 1440,
      innerHeight: 900,
      navigator: mockNav,
      ...(mockDocument ? { document: mockDocument } : {}),
    },
    ...(mockDocument ? { document: mockDocument } : {}),
    navigator: mockNav,
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    queueMicrotask,
    Promise,
  }
  vm.createContext(sandbox)
  new vm.Script(result.code, { filename: relPath }).runInContext(sandbox)
  assert.ok(handoff, `${relPath} bundle did not invoke __ModuleLoader__.load`)
  const hostRequire = (spec) => {
    if (Object.hasOwn(seeds, spec)) return seeds[spec]
    throw new Error(`Unexpected require: ${spec}`)
  }
  return handoff.factory(hostRequire)
}

const flushMicrotasks = async (rounds = 6) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

describe('V24 Static Hard Rules & CSS Child Indent', () => {
  it('leased JS/JSX sources contain zero raw fetch, /plugin/fleet/, native <select>, or backdrop-filter', () => {
    for (const rel of LEASED_SOURCE_PATHS) {
      const code = readFileSync(join(ROOT, rel), 'utf8')
      assert.doesNotMatch(code, /\bfetch\s*\(/, `${rel} must not use raw fetch()`)
      assert.doesNotMatch(code, /\/plugin\/fleet\//, `${rel} must not hardcode /plugin/fleet/`)
      assert.doesNotMatch(code, /<select[\s>]/i, `${rel} must not use native <select>`)
      assert.doesNotMatch(code, /backdrop-filter|backdropFilter/, `${rel} must not use backdrop-filter`)
    }
  })

  it('03-primitives.css includes +14px child tree indent for [data-row-key^="session:fleet-"], zero --dsw-*, and total 13 CSS files <= 186,000 B', () => {
    const cssPath = join(ROOT, 'src/ui/styles/03-primitives.css')
    const css = readFileSync(cssPath, 'utf8')
    assert.match(css, /\[data-row-key\^="session:fleet-"\]/, '03-primitives.css must style bridged session rows')
    assert.match(css, /\+\s*14px\)\s*!important/, '03-primitives.css must add +14px child indent')
    assert.doesNotMatch(css, /--dsw-/, '03-primitives.css must contain zero --dsw-* variables')

    const stylesDir = join(ROOT, 'src/ui/styles')
    const cssFiles = readdirSync(stylesDir).filter((f) => f.endsWith('.css'))
    const totalBytes = cssFiles.reduce((sum, f) => sum + statSync(join(stylesDir, f)).size, 0)
    assert.ok(totalBytes <= 186_000, `Total CSS budget exceeded: ${totalBytes} B > 186,000 B`)
  })
})

describe('V24 FleetModelEngineOptions: Remove DSH (ACP) & Fix Portal Click Unmount', { skip: !hasBun }, () => {
  it('excludes dsh-acp / kind=dsh, attaches native mousedown stopPropagation guard on portal, and spawns + opens + dismisses on ACP click', async () => {
    const harness = createHookHarness({ portalToBody: true })
    const mod = await bundleComponentModule('src/bridge/model-engine-options.jsx', harness.seeds, {
      mockDocument: harness.mockDocument,
    })
    const { FleetModelEngineOptions, normalizeInstalledAcpPresets } = mod

    // Direct unit check on normalizeInstalledAcpPresets
    const normalized = normalizeInstalledAcpPresets({
      presets: [
        { id: 'dsh-acp', name: 'DSH (ACP)', kind: 'dsh', available: true },
        { id: 'custom-dsh', name: 'DeepSeek DSH', kind: 'dsh', available: true },
        { id: 'claude', name: 'Claude Code (ACP)', kind: 'claude', available: true },
        { id: 'codex', name: 'Codex (ACP)', kind: 'codex', available: true },
        { id: 'opencode', name: 'OpenCode (ACP)', kind: 'opencode', available: true },
      ],
    })
    assert.deepEqual(JSON.parse(JSON.stringify(normalized.map((p) => p.id))), ['claude', 'codex', 'opencode'])

    const apiClient = {
      acp: {
        listAcp: async () => ({
          presets: [
            { id: 'dsh-acp', name: 'DSH (ACP)', kind: 'dsh', available: true },
            { id: 'codex', name: 'Codex (ACP)', kind: 'codex', available: true },
            { id: 'opencode', name: 'OpenCode (ACP)', kind: 'opencode', available: true },
          ],
        }),
      },
    }

    const spawned = []
    const opened = []
    let dismissed = 0

    const props = {
      sessionId: 'sess-native-1',
      cwd: '/tmp/workspace',
      isBridged: false,
      apiClient,
      spawnSession: async (payload) => {
        spawned.push(payload)
        return { ok: true, sessionId: 'fleet-acp-opencode-42' }
      },
      onOpenedSession: (sid) => { opened.push(sid) },
      dismiss: () => { dismissed += 1 },
    }

    // Initial render + flush listAcp()
    harness.render(FleetModelEngineOptions, props)
    await flushMicrotasks()
    let tree = harness.render(FleetModelEngineOptions, props)

    // Open 运行引擎 submenu
    const trigger = harness.findAll(tree, (n) => n.props?.['data-fleet-engine-trigger'] === 'true')[0]
    assert.ok(trigger, 'engine trigger should render')
    trigger.props.onClick()
    tree = harness.render(FleetModelEngineOptions, props)

    // Portal rendered to document.body with data-fleet-submenu-portal="engine"
    assert.ok(harness.portalCalls.length >= 1, 'submenu must portal to document.body')
    assert.equal(harness.portalCalls.at(-1).container, harness.mockDocument.body)

    // Native DOM mousedown stopPropagation guard attached on portal element!
    const portalEl = harness.portalElements.get('engine')
    assert.ok(portalEl, 'portal ref element must be mounted')
    assert.ok(portalEl.getListenerCount('mousedown') >= 1, 'native mousedown listener must be attached to portal')

    let stopped = false
    portalEl.dispatchEvent({ type: 'mousedown', stopPropagation() { stopped = true } })
    assert.equal(stopped, true, 'native mousedown on portal must call stopPropagation() to prevent ModelSelect unmount')

    // DSH (ACP) must NOT appear in submenu items
    const items = harness.findAll(tree, (n) => typeof n.props?.['data-fleet-menu-item'] === 'string')
    const itemIds = items.map((n) => n.props['data-fleet-menu-item'])
    assert.ok(!itemIds.includes('acp:dsh-acp'), 'dsh-acp must be excluded')
    assert.ok(!itemIds.includes('acp:dsh'), 'dsh must be excluded')
    assert.ok(itemIds.includes('dsh'), 'DSH 原生 must remain')
    assert.ok(itemIds.includes('acp:codex'), 'Codex (ACP) must be present')
    assert.ok(itemIds.includes('acp:opencode'), 'OpenCode (ACP) must be present')

    // Click OpenCode (ACP) -> spawnSession + onOpenedSession + dismiss
    const opencodeBtn = items.find((n) => n.props['data-fleet-menu-item'] === 'acp:opencode')
    assert.ok(opencodeBtn)
    opencodeBtn.props.onClick()
    await flushMicrotasks()

    assert.equal(spawned.length, 1)
    assert.equal(spawned[0].engine, 'acp')
    assert.equal(spawned[0].presetId, 'opencode')
    assert.deepEqual(opened, ['fleet-acp-opencode-42'])
    assert.equal(dismissed, 1)
  })
})

describe('V24 FleetBridgeStore: bridgePaneToNativeSession', { skip: !hasBun }, () => {
  it('calls client.workspaceSync.bridgePaneToNative and registers binding into store', async () => {
    const harness = createHookHarness()
    const store = await bundleComponentModule('src/bridge/fleet-bridge-store.js', harness.seeds)
    store.resetBridgeStoreForTest()

    const called = []
    const client = {
      workspaceSync: {
        bridgePaneToNative: async (paneId) => {
          called.push(paneId)
          return {
            ok: true,
            sessionId: 'fleet-herdr-agy-9',
            binding: {
              sessionId: 'fleet-herdr-agy-9',
              paneId: 'herdr-pane-9',
              engine: 'herdr',
              agentKind: 'agy',
              title: 'AGY Native Session',
              cwd: '/tmp/muweave',
              status: 'working',
            },
          }
        },
      },
    }

    const res = await store.bridgePaneToNativeSession('herdr-pane-9', { client })
    assert.deepEqual(called, ['herdr-pane-9'])
    assert.equal(res.ok, true)
    assert.equal(res.sessionId, 'fleet-herdr-agy-9')
    assert.equal(res.binding.paneId, 'herdr-pane-9')

    const registered = store.getBindingForSession('fleet-herdr-agy-9')
    assert.ok(registered, 'binding must be immediately registered in store')
    assert.equal(registered.paneId, 'herdr-pane-9')
    assert.equal(store.findBridgeSessionIdByPaneId('herdr-pane-9'), 'fleet-herdr-agy-9')
  })
})

describe('V24 FleetPaneView: AGY Default Transcript Mode & Auto-Bridge', { skip: !hasBun }, () => {
  it('defaults to transcript mode when agy frames exist, respects manual tab switch, and auto-bridges on 打开原生对话 click', async () => {
    const harness = createHookHarness({ portalToBody: true })
    const { FleetPaneView } = await bundleComponentModule('src/fleet/pane-view.jsx', harness.seeds, {
      mockDocument: harness.mockDocument,
    })
    assert.equal(typeof FleetPaneView, 'function')

    const agyPane = {
      id: 'herdr-agy-1',
      source: 'herdr',
      engine: 'herdr',
      title: 'AGY Agent',
      cwd: '/tmp/muweave',
      status: 'working',
      writable: true,
      revision: 3,
      stateSince: Date.now() - 5000,
      agent: { kind: 'agy', name: 'agy', display: 'AGY' },
    }
    const agyFrames = [
      { id: 'f1', kind: 'user', text: 'Please inspect the build' },
      { id: 'f2', kind: 'final', text: 'Build looks healthy.' },
    ]
    const mockFleetStore = {
      transport: {
        baseUrl: '',
        getFrames: async () => ({ ok: true, frames: agyFrames }),
        getScreen: async () => ({ ok: true, text: 'raw pty escape output' }),
        act: async () => ({ ok: true }),
      },
      subscribe: () => () => {},
      getSnapshot: () => ({
        state: { panes: [agyPane], health: { connected: true } },
        seen: {},
        summary: { blocked: 0, unread: 0, working: 1, agents: 1 },
      }),
      markSeen() {},
    }

    const bridgedCalls = []
    const props = {
      paneId: 'herdr-agy-1',
      fleetStore: mockFleetStore,
      bridgePane: async (pid) => {
        bridgedCalls.push(pid)
        return {
          ok: true,
          sessionId: 'fleet-herdr-agy-1',
          binding: { sessionId: 'fleet-herdr-agy-1', paneId: pid, engine: 'herdr', agentKind: 'agy' },
        }
      },
    }

    // Initial render kicks off getFrames(); flush microtasks and re-render
    harness.render(FleetPaneView, props)
    await flushMicrotasks()
    let tree = harness.render(FleetPaneView, props)

    // Defaults to 'transcript' (对话流) when agy frames exist!
    const transcriptTab = harness.findAll(tree, (n) => n.props?.['data-pane-surface-mode'] === 'transcript')[0]
    const terminalTab = harness.findAll(tree, (n) => n.props?.['data-pane-surface-mode'] === 'terminal')[0]
    assert.ok(transcriptTab, '对话流 toggle button must render for agy pane')
    assert.equal(transcriptTab.props['aria-selected'], true, 'agy pane with frames must default to transcript mode')
    assert.equal(terminalTab.props['aria-selected'], false)

    // User can explicitly switch to terminal and it sticks
    terminalTab.props.onClick()
    tree = harness.render(FleetPaneView, props)
    const terminalTabAfter = harness.findAll(tree, (n) => n.props?.['data-pane-surface-mode'] === 'terminal')[0]
    assert.equal(terminalTabAfter.props['aria-selected'], true, 'explicit terminal selection must be honored')

    // V25 removes 打开原生对话 Herdr-bridging CTA while keeping 对话流 / 终端 / Diff toggle and 接入主对话
    const openNativeBtn = harness.findAll(tree, (n) => n.props?.['data-pane-action'] === 'open-native-chat')[0]
    assert.equal(openNativeBtn, undefined, 'V25 removes 打开原生对话 Herdr-bridging button')
    const handoffBtn = harness.findAll(tree, (n) => n.type === 'button' && n.props?.['aria-label'] === '接入主对话')[0]
    assert.ok(handoffBtn, '接入主对话 button must remain available')
    assert.deepEqual(bridgedCalls, [], 'must never call bridgePane')
  })
})
