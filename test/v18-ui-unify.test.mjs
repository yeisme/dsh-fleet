import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { scanText } from './helpers/hard-rules.mjs'
import {
  applyServerBindingsPayload,
  applySharedSnapshotForTest,
  fetchBridgedAcpRuntime,
  getBridgeSessionDescriptor,
  isAcpBridgeSession,
  isHerdrBridgeSession,
  resetBridgeStoreForTest,
} from '../src/bridge/fleet-bridge-store.js'

const readSource = (rel) => readFileSync(path.join(ROOT, rel), 'utf8')
const plain = (value) => JSON.parse(JSON.stringify(value))

const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

function createFakeDoc(tabs = []) {
  return {
    head: { appendChild: (el) => el },
    body: { appendChild: (el) => el },
    documentElement: { setAttribute() {} },
    createElement: (tag) => ({ tagName: tag, style: {}, setAttribute() {}, appendChild() {}, textContent: '' }),
    querySelector: () => null,
    querySelectorAll: (sel) => (sel.includes('[role="tab"]') ? tabs : []),
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
  }
}

function createHookHarness() {
  const states = []
  const refs = []
  const effects = []
  const cleanups = []
  let stateIdx = 0
  let refIdx = 0
  let effectIdx = 0
  let pendingEffects = []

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
    memo: (comp) => comp,
    forwardRef: (renderFn) => (props) => renderFn(props || {}, null),
    createContext: (val) => ({ Provider: ({ children }) => children, _val: val }),
    useContext: (ctx) => ctx?._val,
    Component: class Component { constructor(p) { this.props = p } },
    useState(initial) {
      const idx = stateIdx++
      if (!(idx in states)) states[idx] = typeof initial === 'function' ? initial() : initial
      const setState = (next) => {
        states[idx] = typeof next === 'function' ? next(states[idx]) : next
      }
      return [states[idx], setState]
    },
    useRef(initial) {
      const idx = refIdx++
      if (!(idx in refs)) refs[idx] = { current: initial }
      return refs[idx]
    },
    useEffect(fn, deps) {
      const idx = effectIdx++
      const prev = effects[idx]
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]))
      effects[idx] = { fn, deps }
      if (changed) pendingEffects.push({ idx, fn })
    },
    useLayoutEffect(fn, deps) {
      return this.useEffect(fn, deps)
    },
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot()
    },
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

  function renderElement(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map(renderElement).filter((v) => v !== null)
    if (typeof node === 'object') {
      if (node.type === Fragment) return renderElement(node.props?.children)
      if (typeof node.type === 'function') {
        if (node.props && Object.hasOwn(node.props, 'pane') && Object.hasOwn(node.props, 'onOpenOfficialTerminal')) {
          return { type: 'InteractiveTuiStub', props: node.props }
        }
        return renderElement(node.type(node.props || {}))
      }
      const props = node.props ? { ...node.props } : {}
      if ('children' in props) props.children = renderElement(props.children)
      return { type: node.type, props }
    }
    return null
  }

  function render(Component, props) {
    stateIdx = 0
    refIdx = 0
    effectIdx = 0
    pendingEffects = []
    const tree = renderElement({ type: Component, props })
    const toRun = pendingEffects
    pendingEffects = []
    for (const item of toRun) {
      if (typeof cleanups[item.idx] === 'function') cleanups[item.idx]()
      const cleanup = item.fn()
      cleanups[item.idx] = typeof cleanup === 'function' ? cleanup : null
    }
    return tree
  }

  function unmount() {
    for (let i = 0; i < cleanups.length; i += 1) {
      if (typeof cleanups[i] === 'function') cleanups[i]()
      cleanups[i] = null
    }
  }

  return { seeds, render, unmount }
}

function loadBundle(code, seeds, { fileName = 'bundle.js', document, extraSandbox = {} } = {}) {
  let handoff
  const sandbox = {
    window: {
      __ModuleLoader__: { load: (h) => { handoff = h } },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
    setTimeout,
    clearTimeout,
    ...(document ? { document } : {}),
    ...extraSandbox,
  }
  vm.createContext(sandbox)
  new vm.Script(code, { filename: fileName }).runInContext(sandbox)
  if (handoff === undefined) throw new Error('bundle never called window.__ModuleLoader__.load')
  const hostRequire = (spec) => {
    if (Object.hasOwn(seeds, spec)) return seeds[spec]
    throw new Error(`client-modules: require("${spec}") missed the module table`)
  }
  return { id: handoff.id, plugin: handoff.factory(hostRequire) }
}

function collectNodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  if (node.props?.children !== undefined) collectNodes(node.props.children, predicate, out)
  return out
}

function extractText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (typeof node === 'object' && node.props?.children !== undefined) return extractText(node.props.children)
  return ''
}

describe('V18 Bridge Store lightweight runtime & engine helpers', () => {
  it('identifies Herdr vs ACP sessions and hydrates ACP runtime on demand without polling', async () => {
    resetBridgeStoreForTest()
    assert.equal(isHerdrBridgeSession('fleet-herdr-pane-7'), true)
    assert.equal(isHerdrBridgeSession('fleet-acp-opencode-1'), false)
    assert.equal(isHerdrBridgeSession('dsh-native-uuid'), false)
    assert.equal(isAcpBridgeSession('fleet-acp-gemini-2'), true)
    assert.equal(isAcpBridgeSession('fleet-herdr-pane-7'), false)

    applySharedSnapshotForTest({
      state: {
        panes: [
          { id: 'acp:opencode-1', source: 'acp', engine: 'acp', status: 'idle', cwd: '/ws/demo' },
        ],
      },
    })
    applyServerBindingsPayload({
      ok: true,
      bindings: [
        { sessionId: 'fleet-acp-opencode-1', paneId: 'acp:opencode-1', runtime: 'acp', running: true, status: 'idle', cwd: '/ws/demo' },
      ],
    })

    let listCalls = 0
    const mockClient = {
      acp: {
        listAcp: async () => {
          listCalls += 1
          return {
            ok: true,
            sessions: [
              {
                id: 'acp:opencode-1',
                runtime: {
                  model: 'GPT-5 Codex',
                  mode: 'Build',
                  currentModelId: 'gpt-5-codex',
                  currentModeId: 'build',
                  modelConfigId: 'model',
                  modeConfigId: 'mode',
                  modelOptions: [{ value: 'gpt-5-codex', label: 'GPT-5 Codex' }],
                  modeOptions: [{ value: 'build', label: 'Build' }, { value: 'plan', label: 'Plan' }],
                },
              },
            ],
          }
        },
      },
    }

    // First call fetches on-demand; second call uses cached runtime without another network hit
    const rt1 = await fetchBridgedAcpRuntime('fleet-acp-opencode-1', { client: mockClient })
    assert.equal(listCalls, 1)
    assert.equal(rt1.currentModelId, 'gpt-5-codex')
    assert.equal(getBridgeSessionDescriptor('fleet-acp-opencode-1')?.pane?.runtime?.currentModeId, 'build')

    const rt2 = await fetchBridgedAcpRuntime('fleet-acp-opencode-1', { client: mockClient })
    assert.equal(listCalls, 1, 'subsequent call with loaded runtime must not refetch')
    assert.equal(rt2.currentModelId, 'gpt-5-codex')

    resetBridgeStoreForTest()
  })
})

describe('V18 Unified Native Chat UI & Default Lexical Composer Reuse', { skip: !hasBun && 'bun is not installed' }, () => {
  let mainBundleCode
  let bridgeBundleCode
  let modelSlotBundleCode

  before(() => {
    const mainRes = build()
    assert.equal(mainRes.status, 0, mainRes.stderr)
    mainBundleCode = mainRes.code

    const bridgeRes = build(['--entry', path.join(ROOT, 'src/bridge/native-chat-bridge.jsx'), '--no-legacy'])
    assert.equal(bridgeRes.status, 0, bridgeRes.stderr)
    bridgeBundleCode = bridgeRes.code

    const modelRes = build(['--entry', path.join(ROOT, 'src/bridge/model-engine-options.jsx'), '--no-legacy'])
    assert.equal(modelRes.status, 0, modelRes.stderr)
    modelSlotBundleCode = modelRes.code
  })

  it('removes conversation.composer takeover & Herdr / ACP tab, registers Herdr-only 终端 tab dynamically, and scrubs legacy localStorage view', async () => {
    const harness = createHookHarness()
    const activeSlots = new Map()
    const events = []
    const listSubscribers = new Set()
    const storageMap = new Map([
      ['dsh.conversation.fleet-acp-opencode-1', JSON.stringify({ view: 'fleet-session', draft: 'hello' })],
    ])
    const mockStorage = {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    }

    let currentListSnap = {
      ids: ['native-1', 'fleet-acp-opencode-1', 'fleet-herdr-p9'],
      byId: {
        'native-1': { id: 'native-1', cwd: '/ws/alpha', retainedBy: { mainView: 1 } },
        'fleet-acp-opencode-1': { id: 'fleet-acp-opencode-1', cwd: '/ws/alpha', retainedBy: {} },
        'fleet-herdr-p9': { id: 'fleet-herdr-p9', cwd: '/ws/alpha', retainedBy: {} },
      },
    }
    const switchMainSession = (nextId) => {
      const nextById = {}
      for (const [id, row] of Object.entries(currentListSnap.byId)) {
        nextById[id] = { ...row, retainedBy: id === nextId ? { mainView: 1 } : {} }
      }
      currentListSnap = { ...currentListSnap, byId: nextById }
      for (const fn of listSubscribers) fn()
    }

    const mockServices = {
      layout: { getSelectedPanel: () => 'fleet', selectPanel: (key) => events.push(['selectPanel', key]) },
      sessions: {
        refresh: async () => { events.push(['sessions.refresh']) },
        binding: () => null,
        list: {
          subscribe: (fn) => { listSubscribers.add(fn); return () => listSubscribers.delete(fn) },
          getSnapshot: () => currentListSnap,
        },
        sessionStatus: { subscribe: () => () => {}, getSnapshot: () => new Map() },
      },
      uiWorkspace: {
        openSession: (sid) => { events.push(['uiWorkspace.openSession', sid]); switchMainSession(sid) },
        startSession: () => { events.push(['uiWorkspace.startSession']); switchMainSession('native-1') },
      },
      uiConversation: {
        binding: (sid) => ({ activate: (viewId) => events.push(['uiConversation.activate', sid, viewId]) }),
      },
      workspaces: { list: { getSnapshot: () => ({ items: [{ id: 'ws-1', path: '/ws/alpha', sessionIds: ['native-1'] }] }) } },
      slots: {
        inject: (_name, cb) => cb(),
        register: (def, comp) => {
          const key = `${def.name}:${def.id || def.key || ''}`
          activeSlots.set(key, { def, comp })
          return () => { activeSlots.delete(key) }
        },
      },
      sidebarRight: { openResource: (addr) => events.push(['sidebarRight.openResource', addr]) },
      sidebarRightTabs: { register: () => () => {} },
      resources: { register: () => () => {} },
      commandUi: { register: () => () => {} },
      shortcuts: { describeBinding: () => ({ issue: null, conflicts: [] }), register: () => () => {} },
      contextMenus: { register: () => () => {} },
      conversation: { open: (sid) => events.push(['conversation.open', sid]) },
      locale: { resolveText: () => '' },
    }

    const { plugin } = loadBundle(mainBundleCode, harness.seeds, {
      fileName: 'v18-main-unify.js',
      document: createFakeDoc(),
      extraSandbox: {
        localStorage: mockStorage,
        location: { origin: 'http://127.0.0.1:3082', href: 'http://127.0.0.1:3082/' },
        navigator: { platform: 'MacIntel', language: 'zh-CN' },
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      },
    })

    const makeFallbackProxy = () => {
      const fn = function noopProxy() { return () => {} }
      return new Proxy(fn, {
        get(_t, prop) {
          if (prop === 'then' || prop === Symbol.toPrimitive || typeof prop === 'symbol') return undefined
          if (prop === 'getSnapshot') return () => []
          if (prop === 'subscribe' || prop === 'on' || prop === 'register') return () => () => {}
          return makeFallbackProxy()
        },
        apply() { return () => {} },
      })
    }
    const resolveService = (key) => (Object.hasOwn(mockServices, key)
      ? new Proxy(mockServices[key], {
          get(target, prop) {
            if (prop in target) return target[prop]
            if (typeof prop === 'symbol' || prop === 'then') return undefined
            return makeFallbackProxy()
          },
        })
      : makeFallbackProxy())
    const fakeCtx = new Proxy({
      effect: (fn) => { fn(); return () => {} },
      inject: (_deps, cb) => { if (typeof cb === 'function') cb(fakeCtx); return () => {} },
      on: () => () => {},
    }, {
      get(target, prop) {
        if (prop in target) return target[prop]
        if (typeof prop === 'symbol' || prop === 'then') return undefined
        return resolveService(prop)
      },
    })

    plugin.apply(fakeCtx, undefined)

    // 1. ZERO conversation.composer, ZERO fleet-session, ZERO fleet-terminal on native DSH session
    assert.equal(activeSlots.get('conversation.composer:fleet-bridge-composer'), undefined)
    assert.equal(activeSlots.get('conversation.view:fleet-session'), undefined)
    assert.equal(activeSlots.get('conversation.view:fleet-terminal'), undefined, 'native DSH session must see ZERO 终端 tab')
    const dockSlot = activeSlots.get('conversation.input.dock:fleet-bridge-dock')
    assert.ok(dockSlot, 'fleet-bridge-dock must be registered on conversation.input.dock')
    assert.equal(dockSlot.def.order, 10)

    // 2. Opening an ACP session lands on native 对话, scrubs legacy fleet-session pref, and sees ZERO 终端 tab!
    const modelSlot = activeSlots.get('conversation.input.model.options:fleet-model-engine-options')
    modelSlot.comp({ sessionId: '', cwd: '/ws/alpha' }).props.onOpenedSession('fleet-acp-opencode-1')
    await flushMicrotasks()
    assert.equal(activeSlots.get('conversation.view:fleet-terminal'), undefined, 'ACP session must see ZERO 终端 tab')
    assert.deepEqual(JSON.parse(storageMap.get('dsh.conversation.fleet-acp-opencode-1')), { draft: 'hello' })
    assert.equal(events.some((e) => e[0] === 'uiConversation.activate' && e[2] === 'fleet-session'), false)

    // 3. Switching to a Herdr session dynamically registers lightweight 终端 tab (order 25, label '终端')
    switchMainSession('fleet-herdr-p9')
    const termSlot = activeSlots.get('conversation.view:fleet-terminal')
    assert.ok(termSlot, 'Herdr session must register fleet-terminal auxiliary tab')
    assert.equal(termSlot.def.order, 25)
    assert.equal(termSlot.def.label(), '终端')

    // 4. Switching back to ACP or native DSH immediately disposes fleet-terminal tab!
    switchMainSession('fleet-acp-opencode-1')
    assert.equal(activeSlots.get('conversation.view:fleet-terminal'), undefined, 'switching Herdr -> ACP must remove 终端 tab')

    switchMainSession('fleet-herdr-p9')
    assert.ok(activeSlots.get('conversation.view:fleet-terminal'))
    modelSlot.comp({ sessionId: 'fleet-herdr-p9', cwd: '/ws/alpha' }).props.onSelectNativeDsh('/ws/alpha')
    assert.equal(activeSlots.get('conversation.view:fleet-terminal'), undefined, 'switching Herdr -> DSH 原生 must remove 终端 tab')
  })

  it('FleetBridgeInputDock renders null for native DSH, compact pills for live ACP/Herdr, and recovery actions for offline sessions', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(bridgeBundleCode, harness.seeds, {
      fileName: 'v18-dock.js',
      document: createFakeDoc(),
    })
    const { FleetBridgeInputDock } = plugin

    // 1. Native DSH session -> null
    assert.equal(harness.render(FleetBridgeInputDock, { sessionId: 'ordinary-dsh-session' }), null)
    assert.equal(harness.render(FleetBridgeInputDock, { sessionId: '' }), null)

    // 2. Online ACP session -> runtime glyph + branch + live mode badge + locate button, ZERO 终端 button
    const located = []
    const acpTree = harness.render(FleetBridgeInputDock, {
      sessionId: 'fleet-acp-opencode-1',
      matched: {
        sessionId: 'fleet-acp-opencode-1',
        paneId: 'acp:opencode-1',
        engine: 'acp',
        agentKind: 'opencode',
        branch: 'feat/v18',
        status: 'working',
        bridgeState: 'live',
        pane: {
          id: 'acp:opencode-1',
          status: 'working',
          runtime: {
            currentModeId: 'plan',
            modeOptions: [{ value: 'build', label: 'Build' }, { value: 'plan', label: 'Plan' }],
          },
        },
      },
      onOpenInFleet: (b) => located.push(b.paneId),
    })
    assert.equal(acpTree.props['data-fleet-bridge-dock'], 'true')
    assert.equal(acpTree.props['data-fleet-bridge-state'], 'live')
    assert.ok(extractText(acpTree).includes('OpenCode'))
    assert.ok(extractText(acpTree).includes('feat/v18'))
    assert.ok(extractText(acpTree).includes('Plan'))
    assert.equal(collectNodes(acpTree, (n) => n.props?.['data-fleet-dock-terminal'] === 'true').length, 0, 'ACP dock must not show 终端 button')
    const acpLocateBtn = collectNodes(acpTree, (n) => n.props?.['data-fleet-dock-locate'] === 'true')[0]
    acpLocateBtn.props.onClick()
    assert.deepEqual(located, ['acp:opencode-1'])

    // 3. Online Herdr session -> Herdr · Claude + 终端 button + locate button
    const termClicks = []
    const herdrTree = harness.render(FleetBridgeInputDock, {
      sessionId: 'fleet-herdr-p5',
      matched: {
        sessionId: 'fleet-herdr-p5',
        paneId: 'w1:p5',
        engine: 'herdr',
        agentKind: 'claude',
        branch: 'main',
        status: 'idle',
        bridgeState: 'live',
      },
      onOpenTerminalTab: (sid) => termClicks.push(sid),
    })
    assert.ok(extractText(herdrTree).includes('Herdr · Claude'))
    const termBtn = collectNodes(herdrTree, (n) => n.props?.['data-fleet-dock-terminal'] === 'true')[0]
    assert.ok(termBtn, 'Herdr dock must include compact 终端 button')
    termBtn.props.onClick()
    assert.deepEqual(termClicks, ['fleet-herdr-p5'])

    // 4. Offline session -> honest status message + 立即恢复会话 + 从侧栏移出 + inline error on resume fail
    const resumed = []
    const hidden = []
    let nextResume = { ok: false, message: 'ACP 进程启动超时' }
    const offlineProps = {
      sessionId: 'fleet-acp-gemini-2',
      matched: {
        sessionId: 'fleet-acp-gemini-2',
        paneId: 'acp:gemini-2',
        engine: 'acp',
        agentKind: 'gemini',
        bridgeState: 'offline',
      },
      onResumeSession: async (sid) => { resumed.push(sid); return nextResume },
      onHideSession: async (sid) => { hidden.push(sid) },
    }
    const offTree1 = harness.render(FleetBridgeInputDock, offlineProps)
    assert.equal(offTree1.props['data-fleet-bridge-state'], 'offline')
    assert.ok(extractText(offTree1).includes('底层进程已停止 · 直接发消息将自动恢复会话'))
    const resumeBtn = collectNodes(offTree1, (n) => n.props?.['data-fleet-dock-resume'] === 'true')[0]
    const hideBtn = collectNodes(offTree1, (n) => n.props?.['data-fleet-dock-hide'] === 'true')[0]
    assert.ok(resumeBtn)
    assert.ok(hideBtn)

    resumeBtn.props.onClick()
    await flushMicrotasks()
    const offTreeErr = harness.render(FleetBridgeInputDock, offlineProps)
    assert.ok(extractText(offTreeErr).includes('ACP 进程启动超时'))

    hideBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(resumed, ['fleet-acp-gemini-2'])
    assert.deepEqual(hidden, ['fleet-acp-gemini-2'])

    harness.unmount()
  })

  it('FleetHerdrTerminalView renders 60fps InteractiveTui with 返回对话 & 钉到右栏 for Herdr, and safe guard for non-Herdr', () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(bridgeBundleCode, harness.seeds, {
      fileName: 'v18-terminal-view.js',
      document: createFakeDoc(),
    })
    const { FleetHerdrTerminalView } = plugin

    const actions = []
    const liveTree = harness.render(FleetHerdrTerminalView, {
      sessionId: 'fleet-herdr-p9',
      matched: {
        sessionId: 'fleet-herdr-p9',
        paneId: 'w2:p9',
        engine: 'herdr',
        agentKind: 'codex',
        title: 'Codex Worker',
        branch: 'feat/tui',
        bridgeState: 'live',
        pane: { id: 'w2:p9', cwd: '/ws/demo', writable: true },
      },
      openView: (view) => actions.push(['openView', view]),
      onBackToChat: (sid) => actions.push(['back', sid]),
      onPinToRightPane: (paneId) => actions.push(['pin', paneId]),
    })
    assert.equal(liveTree.props['data-fleet-terminal-view'], 'true')
    assert.ok(extractText(liveTree).includes('Herdr · Codex'))
    assert.ok(extractText(liveTree).includes('Codex Worker'))
    const tuiNodes = collectNodes(liveTree, (n) => n.type === 'InteractiveTuiStub')
    assert.equal(tuiNodes.length, 1, 'must mount InteractiveTui for live Herdr pane')
    assert.equal(tuiNodes[0].props.pane.id, 'w2:p9')

    collectNodes(liveTree, (n) => n.props?.['data-fleet-terminal-back'] === 'true')[0].props.onClick()
    collectNodes(liveTree, (n) => n.props?.['data-fleet-terminal-pin'] === 'true')[0].props.onClick()
    assert.deepEqual(actions, [
      ['openView', 'chat'],
      ['back', 'fleet-herdr-p9'],
      ['pin', 'w2:p9'],
    ])

    // Render guard for ACP session -> unavailable card, NO InteractiveTui
    const acpTree = harness.render(FleetHerdrTerminalView, {
      sessionId: 'fleet-acp-opencode-1',
      matched: { sessionId: 'fleet-acp-opencode-1', engine: 'acp', bridgeState: 'live' },
    })
    assert.equal(acpTree.props['data-fleet-terminal-unavailable'], 'true')
    assert.equal(collectNodes(acpTree, (n) => n.type === 'InteractiveTuiStub').length, 0)
    harness.unmount()
  })

  it('FleetModelEngineOptions supports 86 searchable OpenCode models + Gemini modes inline, hidden on native DSH', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(modelSlotBundleCode, harness.seeds, {
      fileName: 'v18-model-options.js',
      document: createFakeDoc(),
    })
    const { FleetModelEngineOptions } = plugin

    // 1. Native DSH -> NO 当前 ACP 运行配置 section
    const nativeTree = harness.render(FleetModelEngineOptions, {
      sessionId: 'dsh-native-99',
      cwd: '/ws/demo',
      apiClient: { acp: { listAcp: async () => ({ ok: true, presets: [] }) } },
    })
    assert.equal(collectNodes(nativeTree, (n) => n.props?.['data-fleet-acp-runtime-section'] === 'true').length, 0)
    assert.ok(extractText(nativeTree).includes('切换 / 新开运行引擎'))

    // 2. Active OpenCode ACP with 86 models across provider groups
    const models86 = Array.from({ length: 86 }, (_, idx) => ({
      value: `provider-${idx % 4}/model-${idx + 1}`,
      label: idx === 72 ? 'DeepSeek V4.1 Flash Free' : `Model #${idx + 1}`,
      group: ['DeepSeek', 'OpenAI', 'Anthropic', 'Google'][idx % 4],
    }))
    const configCalls = []
    const acpProps = {
      sessionId: 'fleet-acp-opencode-86',
      cwd: '/ws/demo',
      matched: {
        sessionId: 'fleet-acp-opencode-86',
        paneId: 'acp:opencode-86',
        engine: 'acp',
        agentKind: 'opencode',
        bridgeState: 'live',
        pane: {
          id: 'acp:opencode-86',
          runtime: {
            currentModelId: 'provider-0/model-1',
            currentModeId: 'build',
            modelConfigId: 'model',
            modeConfigId: 'mode',
            modelOptions: models86,
            modeOptions: [{ value: 'build', label: 'Build' }, { value: 'plan', label: 'Plan' }],
          },
        },
      },
      onSetAcpConfig: async (sid, payload) => { configCalls.push({ sid, payload }); return { ok: true } },
      apiClient: { acp: { listAcp: async () => ({ ok: true, presets: [] }) } },
    }
    const acpTree = harness.render(FleetModelEngineOptions, acpProps)
    assert.equal(collectNodes(acpTree, (n) => Boolean(n.props?.['data-fleet-acp-model'])).length, 86)

    // Search input stops non-Escape keydown propagation and narrows 86 -> 1 match
    const searchInput = collectNodes(acpTree, (n) => n.type === 'input' && n.props?.placeholder === '筛选模型…')[0]
    let stopped = 0
    searchInput.props.onKeyDown({ key: 'd', stopPropagation: () => { stopped += 1 } })
    searchInput.props.onKeyDown({ key: 'Escape', stopPropagation: () => { stopped += 1 } })
    assert.equal(stopped, 1, 'non-Escape typing must stop propagation; Escape must bubble to close menu')

    searchInput.props.onChange({ target: { value: 'Flash Free' } })
    const filteredTree = harness.render(FleetModelEngineOptions, acpProps)
    const filteredBtns = collectNodes(filteredTree, (n) => Boolean(n.props?.['data-fleet-acp-model']))
    assert.equal(filteredBtns.length, 1)
    assert.equal(filteredBtns[0].props['data-fleet-acp-model'], 'provider-0/model-73')
    filteredBtns[0].props.onClick()
    await flushMicrotasks()
    assert.deepEqual(plain(configCalls[0]), {
      sid: 'fleet-acp-opencode-86',
      payload: { configId: 'model', value: 'provider-0/model-73' },
    })

    // 3. Gemini CLI without configOptions falls back cleanly to { modeId } / { modelId }
    const geminiHarness = createHookHarness()
    const { plugin: gPlugin } = loadBundle(modelSlotBundleCode, geminiHarness.seeds, {
      fileName: 'v18-gemini-options.js',
      document: createFakeDoc(),
    })
    const geminiCalls = []
    const gTree = geminiHarness.render(gPlugin.FleetModelEngineOptions, {
      sessionId: 'fleet-acp-gemini-1',
      cwd: '/ws/demo',
      matched: {
        sessionId: 'fleet-acp-gemini-1',
        paneId: 'acp:gemini-1',
        engine: 'acp',
        agentKind: 'gemini',
        bridgeState: 'live',
        pane: {
          id: 'acp:gemini-1',
          runtime: {
            models: {
              currentModelId: 'gemini-2.5-pro',
              availableModels: [
                { modelId: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
                { modelId: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
              ],
            },
            modes: {
              currentModeId: 'default',
              availableModes: [
                { id: 'default', name: 'Default' },
                { id: 'autoEdit', name: 'Auto Edit' },
                { id: 'yolo', name: 'YOLO' },
                { id: 'plan', name: 'Plan' },
              ],
            },
          },
        },
      },
      onSetAcpConfig: async (_sid, payload) => { geminiCalls.push(payload); return { ok: true } },
      apiClient: { acp: { listAcp: async () => ({ ok: true, presets: [] }) } },
    })
    collectNodes(gTree, (n) => n.props?.['data-fleet-acp-mode'] === 'autoEdit')[0].props.onClick()
    await flushMicrotasks()
    collectNodes(gTree, (n) => n.props?.['data-fleet-acp-model'] === 'gemini-2.5-flash')[0].props.onClick()
    await flushMicrotasks()
    assert.deepEqual(plain(geminiCalls), [{ modeId: 'autoEdit' }, { modelId: 'gemini-2.5-flash' }])

    harness.unmount()
    geminiHarness.unmount()
  })

  it('enforces all V18 CSS budget (13 files <= 198,000 B, 12d <= 4,100 B) and static hard rules', () => {
    const stylesDir = path.join(ROOT, 'src/ui/styles')
    const cssFiles = readdirSync(stylesDir).filter((f) => f.endsWith('.css')).sort()
    assert.equal(cssFiles.length, 13, `expected exact 13 CSS files, got ${cssFiles.length}`)
    let totalBytes = 0
    for (const file of cssFiles) {
      const size = statSync(path.join(stylesDir, file)).size
      totalBytes += size
      const css = readFileSync(path.join(stylesDir, file), 'utf8')
      assert.doesNotMatch(css, /backdrop-filter/i, `${file}: zero backdrop-filter`)
      assert.equal(css.includes(['state', 'done'].join('-')), false, `${file}: zero state-done-*`)
      if (file !== '00-tokens.css') {
        assert.equal(css.includes('--dsw-'), false, `${file}: zero --dsw-* outside 00-tokens.css`)
      }
      if (file === '12d-composer.css') {
        assert.ok(size <= 4100, `12d-composer.css (${size} B) must stay <= 4,100 B`)
      }
    }
    assert.ok(totalBytes <= 198_000, `total CSS (${totalBytes} B) must stay <= 198,000 B (and <= 200,000 B)`)

    const ownedFiles = [
      'src/main.js',
      'src/bridge/native-chat-bridge.jsx',
      'src/bridge/fleet-bridge-store.js',
      'src/bridge/model-engine-options.jsx',
    ]
    for (const rel of ownedFiles) {
      const src = readSource(rel)
      assert.deepEqual(scanText(src, rel), [], `${rel}: hard-rule violations`)
      assert.doesNotMatch(src, /backdrop-?filter|backdropFilter/iu, `${rel}: zero backdrop-filter`)
      assert.doesNotMatch(src, /<select\b/iu, `${rel}: zero native <select>`)
      assert.doesNotMatch(src, /[\u{1F000}-\u{1FAFF}]/u, `${rel}: zero UI emoji`)
      assert.doesNotMatch(src, /\bctrl-c\b/iu, `${rel}: zero ctrl-c`)
      if (rel !== 'src/main.js') {
        assert.equal(src.includes('--dsw-'), false, `${rel}: zero --dsw-*`)
      }
    }
  })
})
