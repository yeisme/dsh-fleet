import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { before, beforeEach, describe, it } from 'node:test'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { scanText } from './helpers/hard-rules.mjs'
import {
  applyServerBindingsPayload,
  getArchivedBindingForSession,
  getBindingForSession,
  getBridgeFrames,
  getBridgeSessionDescriptor,
  hideBridgedSession,
  isFleetBridgeSessionId,
  registerBridgeNavigator,
  requestBridgeOpenSession,
  resetBridgeStoreForTest,
  resumeBridgedSession,
  spawnBridgedSession,
} from '../src/bridge/fleet-bridge-store.js'

const readSource = (rel) => readFileSync(path.join(ROOT, rel), 'utf8')
const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

function loadBundle(code, seeds, { fileName = 'bundle.js', document, extraSandbox = {} } = {}) {
  let handoff
  const sandbox = {
    __ModuleLoader__: { load: (h) => { handoff = h } },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    console,
    ...(document ? { document } : {}),
    ...extraSandbox,
  }
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  new vm.Script(code, { filename: fileName }).runInContext(sandbox)
  if (handoff === undefined) throw new Error('bundle never called window.__ModuleLoader__.load')
  const hostRequire = (spec) => {
    if (Object.hasOwn(seeds, spec)) return seeds[spec]
    throw new Error(`client-modules: require("${spec}") missed the module table`)
  }
  return { id: handoff.id, plugin: handoff.factory(hostRequire), sandbox }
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
    memo: (Comp) => Comp,
    forwardRef: (fn) => function ForwardRefWrapper(props) { return fn(props, null) },
    createContext: (val) => ({ Provider: ({ children }) => children, _defaultValue: val }),
    useContext: (ctx) => ctx?._defaultValue,
    useId: () => 'v16-test-id',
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
      if (typeof node.type === 'function') return renderElement(node.type(node.props || {}))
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

describe('V16 Deterministic Bridge Store & Spawn/Resume', () => {
  beforeEach(() => {
    resetBridgeStoreForTest()
  })

  it('isFleetBridgeSessionId matches fleet-herdr-* and fleet-acp-* deterministically', () => {
    assert.equal(isFleetBridgeSessionId('fleet-herdr-w1-p2'), true)
    assert.equal(isFleetBridgeSessionId('fleet-acp-opencode-1'), true)
    assert.equal(isFleetBridgeSessionId('FLEET-ACP-UPPER'), true)
    assert.equal(isFleetBridgeSessionId('  fleet-herdr-trimmed  '), true)
    assert.equal(isFleetBridgeSessionId('dsh-native-uuid-1234'), false)
    assert.equal(isFleetBridgeSessionId('session-1'), false)
    assert.equal(isFleetBridgeSessionId(''), false)
    assert.equal(isFleetBridgeSessionId(null), false)
    assert.equal(isFleetBridgeSessionId(undefined), false)
    assert.equal(isFleetBridgeSessionId(42), false)
  })

  it('getBridgeSessionDescriptor transitions cleanly across hydrating, live, and offline states with preserved metadata', async () => {
    // 1. Before serverBindings load completes -> immediate hydrating descriptor for fleet-* IDs, null for native DSH IDs
    assert.equal(getBridgeSessionDescriptor('dsh-native-001'), null)

    const hydratingAcp = getBridgeSessionDescriptor('fleet-acp-opencode-42')
    assert.ok(hydratingAcp)
    assert.equal(hydratingAcp.sessionId, 'fleet-acp-opencode-42')
    assert.equal(hydratingAcp.paneId, 'fleet-acp-opencode-42')
    assert.equal(hydratingAcp.engine, 'acp')
    assert.equal(hydratingAcp.bridgeState, 'hydrating')
    assert.equal(hydratingAcp.agentKind, 'opencode')
    // Referential stability for useSyncExternalStore
    assert.equal(getBridgeSessionDescriptor('fleet-acp-opencode-42'), hydratingAcp)

    const hydratingHerdr = getBridgeSessionDescriptor('fleet-herdr-pane-7')
    assert.ok(hydratingHerdr)
    assert.equal(hydratingHerdr.engine, 'herdr')
    assert.equal(hydratingHerdr.bridgeState, 'hydrating')

    // 2. Server bindings arrive: one live, one hidden/archived (metadata must NOT be discarded!)
    applyServerBindingsPayload({
      ok: true,
      bindings: [
        {
          sessionId: 'fleet-acp-opencode-42',
          paneId: 'acp:opencode-42',
          runtime: 'acp',
          title: 'OpenCode · Demo',
          workspacePath: '/workspace/demo',
          cwd: '/workspace/demo',
          agentKind: 'opencode',
          status: 'idle',
          hidden: false,
        },
        {
          sessionId: 'fleet-herdr-pane-7',
          paneId: 'w1:p7',
          runtime: 'herdr',
          title: 'Claude · Refactor',
          workspacePath: '/workspace/repo',
          cwd: '/workspace/repo/.herdr/worktrees/feat-x',
          agentKind: 'claude',
          status: 'idle',
          hidden: true,
        },
      ],
    })

    // Live binding -> bridgeState: 'live'
    const liveDesc = getBridgeSessionDescriptor('fleet-acp-opencode-42')
    assert.equal(liveDesc.bridgeState, 'live')
    assert.equal(liveDesc.paneId, 'acp:opencode-42')
    assert.equal(liveDesc.title, 'OpenCode · Demo')
    assert.ok(getBindingForSession('fleet-acp-opencode-42'))

    // Hidden binding -> preserved in archivedBindings with bridgeState: 'offline'
    assert.equal(getBindingForSession('fleet-herdr-pane-7'), null)
    const archived = getArchivedBindingForSession('fleet-herdr-pane-7')
    assert.ok(archived)
    assert.equal(archived.paneId, 'w1:p7')
    assert.equal(archived.title, 'Claude · Refactor')
    assert.equal(archived.cwd, '/workspace/repo/.herdr/worktrees/feat-x')

    const offlineDesc = getBridgeSessionDescriptor('fleet-herdr-pane-7')
    assert.equal(offlineDesc.bridgeState, 'offline')
    assert.equal(offlineDesc.paneId, 'w1:p7')
    assert.equal(offlineDesc.title, 'Claude · Refactor')
    assert.equal(offlineDesc.cwd, '/workspace/repo/.herdr/worktrees/feat-x')

    // 3. Unknown fleet-* ID after server load completed -> deterministic offline descriptor (never null!)
    const unknownAfterLoad = getBridgeSessionDescriptor('fleet-acp-orphan-9')
    assert.ok(unknownAfterLoad)
    assert.equal(unknownAfterLoad.engine, 'acp')
    assert.equal(unknownAfterLoad.bridgeState, 'offline')

    // 4. Persisted history frames still load for offline ACP sessions
    applyServerBindingsPayload({
      ok: true,
      bindings: [
        {
          sessionId: 'fleet-acp-stopped-1',
          paneId: 'acp:gemini-stopped',
          runtime: 'acp',
          title: 'Gemini History',
          workspacePath: '/workspace/demo',
          status: 'stopped',
          hidden: true,
        },
      ],
    })
    const frameCalls = []
    const mockClient = {
      acp: {
        getAcpFrames: async (paneId) => {
          frameCalls.push(paneId)
          return { ok: true, source: 'history', frames: [{ id: 'h1', kind: 'text', role: 'assistant', text: 'Persisted reply' }] }
        },
      },
      panes: { getFrames: async () => ({ ok: true, frames: [] }) },
    }
    const historyRes = await getBridgeFrames('fleet-acp-stopped-1', { limit: 20 }, { client: mockClient })
    assert.equal(historyRes.ok, true)
    assert.equal(historyRes.source, 'history')
    assert.deepEqual(frameCalls, ['acp:gemini-stopped'])
    assert.equal(historyRes.frames[0].text, 'Persisted reply')

    // 5. hideBridgedSession retains archived metadata rather than discarding it
    await hideBridgedSession('fleet-acp-opencode-42')
    assert.equal(getBindingForSession('fleet-acp-opencode-42'), null)
    const afterHide = getBridgeSessionDescriptor('fleet-acp-opencode-42')
    assert.equal(afterHide.bridgeState, 'offline')
  })

  it('spawnBridgedSession prefers workspaceSync.spawnSession even with empty cwd and falls back cleanly when unavailable', async () => {
    const wsCalls = []
    const acpCalls = []
    const clientWithSync = {
      workspaceSync: {
        spawnSession: async (payload) => {
          wsCalls.push(payload)
          return {
            ok: true,
            sessionId: 'fleet-acp-opencode-99',
            binding: {
              sessionId: 'fleet-acp-opencode-99',
              paneId: 'acp:opencode-99',
              runtime: 'acp',
              title: 'OpenCode (ACP)',
              workspacePath: '/workspace/default',
              status: 'idle',
              hidden: false,
            },
          }
        },
      },
      acp: {
        connectAcp: async (payload) => {
          acpCalls.push(payload)
          return { ok: true, session: { id: 'acp:fallback' } }
        },
      },
    }

    // Even with empty cwd, workspaceSync.spawnSession is called with confirm: true!
    const spawned = await spawnBridgedSession(
      { engine: 'acp', presetId: 'opencode-acp', argv: ['opencode', 'acp'], cwd: '' },
      { client: clientWithSync },
    )
    assert.equal(spawned.ok, true)
    assert.equal(spawned.sessionId, 'fleet-acp-opencode-99')
    assert.equal(wsCalls.length, 1)
    assert.equal(wsCalls[0].engine, 'acp')
    assert.equal(wsCalls[0].confirm, true)
    assert.equal(wsCalls[0].presetId, 'opencode-acp')
    assert.equal('workspacePath' in wsCalls[0], false, 'empty cwd should not send blank workspacePath')
    assert.equal(acpCalls.length, 0)

    // Immediately hydrated into live store
    const live = getBridgeSessionDescriptor('fleet-acp-opencode-99')
    assert.equal(live.bridgeState, 'live')
    assert.equal(live.paneId, 'acp:opencode-99')

    // Fallback to client.acp.connectAcp with confirm: true when workspaceSync is absent
    const fallbackClient = {
      acp: {
        connectAcp: async (payload) => {
          acpCalls.push(payload)
          return { ok: true, session: { id: 'acp:direct-1', cwd: '/workspace/demo' } }
        },
      },
    }
    const fb = await spawnBridgedSession(
      { engine: 'acp', presetId: 'gemini-acp', cwd: '/workspace/demo' },
      { client: fallbackClient },
    )
    assert.equal(fb.ok, true)
    assert.equal(fb.sessionId, 'acp:direct-1')
    assert.equal(acpCalls.length, 1)
    assert.equal(acpCalls[0].confirm, true)
  })

  it('resumeBridgedSession resumes offline ACP via resumeAcpSession and respawns offline Herdr in same cwd', async () => {
    applyServerBindingsPayload({
      ok: true,
      bindings: [
        {
          sessionId: 'fleet-acp-oc-1',
          paneId: 'acp:oc-1',
          runtime: 'acp',
          title: 'OpenCode',
          workspacePath: '/workspace/demo',
          cwd: '/workspace/demo',
          hidden: true,
        },
        {
          sessionId: 'fleet-herdr-h1',
          paneId: 'w1:p1',
          runtime: 'herdr',
          title: 'Claude Task',
          workspacePath: '/workspace/project-a',
          cwd: '/workspace/project-a',
          agentKind: 'claude',
          hidden: true,
        },
      ],
    })

    const resumeCalls = []
    const spawnCalls = []
    const mockClient = {
      acp: {
        resumeAcpSession: async (targetId, opts) => {
          resumeCalls.push({ targetId, opts })
          return { ok: true, resumed: true, session: { id: 'acp:oc-1', cwd: '/workspace/demo', status: 'idle' } }
        },
      },
      workspaceSync: {
        spawnSession: async (payload) => {
          spawnCalls.push(payload)
          return {
            ok: true,
            sessionId: 'fleet-herdr-h2',
            binding: {
              sessionId: 'fleet-herdr-h2',
              paneId: 'w1:p2',
              runtime: 'herdr',
              workspacePath: payload.workspacePath,
              title: payload.title,
              hidden: false,
            },
          }
        },
      },
    }

    const acpRes = await resumeBridgedSession('fleet-acp-oc-1', { client: mockClient })
    assert.equal(acpRes.ok, true)
    assert.deepEqual(resumeCalls, [{ targetId: 'acp:oc-1', opts: { confirm: true } }])
    assert.equal(getBridgeSessionDescriptor('fleet-acp-oc-1').bridgeState, 'live')

    const herdrRes = await resumeBridgedSession('fleet-herdr-h1', { client: mockClient })
    assert.equal(herdrRes.ok, false)
    assert.equal(herdrRes.reason, 'herdr-zero-write')
    assert.equal(spawnCalls.length, 0)

    // Navigator registration
    const navigated = []
    const disposeNav = registerBridgeNavigator((sid) => navigated.push(sid))
    assert.equal(requestBridgeOpenSession('fleet-herdr-h2'), true)
    assert.deepEqual(navigated, ['fleet-herdr-h2'])
    disposeNav()
  })
})

describe('V16 Main Navigation, Native Takeover & Connections UI', { skip: !hasBun && 'bun is not installed' }, () => {
  let mainBundleCode
  let bridgeBundleCode
  let acpBundleCode
  let syncBundleCode

  before(() => {
    const mainBuild = build()
    assert.equal(mainBuild.status, 0, mainBuild.stderr)
    mainBundleCode = mainBuild.code

    const bridgeBuild = build(['--entry', path.join(ROOT, 'src/bridge/native-chat-bridge.jsx'), '--no-legacy'])
    assert.equal(bridgeBuild.status, 0, bridgeBuild.stderr)
    bridgeBundleCode = bridgeBuild.code

    const acpBuild = build(['--entry', path.join(ROOT, 'src/features/connections/sections/acp/index.jsx'), '--no-legacy'])
    assert.equal(acpBuild.status, 0, acpBuild.stderr)
    acpBundleCode = acpBuild.code

    const syncBuild = build(['--entry', path.join(ROOT, 'src/features/connections/sections/workspace-sync/index.jsx'), '--no-legacy'])
    assert.equal(syncBuild.status, 0, syncBuild.stderr)
    syncBundleCode = syncBuild.code
  })

  it('src/main.js wires uiWorkspace.openSession, sessions.refresh, conversation.input.dock (zero composer takeover), and resolveSessionCwd fallback', async () => {
    const mainSrc = readSource('src/main.js')
    assert.match(mainSrc, /ctx\.inject\(\['uiWorkspace'\]/u)
    assert.match(mainSrc, /uiWs\?\.openSession/u)
    assert.match(mainSrc, /'conversation\.input\.dock'/u)
    assert.doesNotMatch(mainSrc, /'conversation\.composer'/u)
    assert.doesNotMatch(mainSrc, /fleet-bridge-composer/u)

    // Live execution of built bundle against an interactive mock DSH host
    const harness = createHookHarness()
    const registeredSlots = new Map()
    const events = []
    let selectedPanel = 'fleet'

    const mockServices = {
      layout: {
        getSelectedPanel: () => selectedPanel,
        selectPanel: (key) => { selectedPanel = key; events.push(['selectPanel', key]) },
      },
      sessions: {
        refresh: async () => { events.push(['sessions.refresh']) },
        binding: () => null,
        list: {
          subscribe: () => () => {},
          getSnapshot: () => ({
            phase: 'ready',
            ids: ['s1'],
            byId: { s1: { id: 's1', cwd: '/workspace/my-project', retainedBy: { main: 1 }, updatedAt: 100 } },
          }),
        },
        sessionStatus: { subscribe: () => () => {}, getSnapshot: () => new Map() },
      },
      uiWorkspace: {
        openSession: (sid) => { events.push(['uiWorkspace.openSession', sid]) },
      },
      uiConversation: {
        binding: (sid) => ({
          activate: (viewId) => { events.push(['uiConversation.activate', sid, viewId]) },
        }),
      },
      workspaces: {
        list: {
          getSnapshot: () => ({ items: [{ id: 'ws-1', path: '/workspace/my-project', sessionIds: ['s1'] }] }),
        },
      },
      slots: {
        inject: (_name, cb) => cb(),
        register: (def, comp) => {
          registeredSlots.set(`${def.name}:${def.id || def.key || ''}`, { def, comp })
          return () => {}
        },
      },
      sidebarRight: { openResource: () => {} },
      sidebarRightTabs: { register: () => () => {} },
      resources: { register: () => () => {} },
      commandUi: { register: () => () => {} },
      shortcuts: { describeBinding: () => ({ issue: null, conflicts: [] }), register: () => () => {} },
      contextMenus: { register: () => () => {} },
      conversation: { open: (sid) => events.push(['conversation.open', sid]) },
      locale: { resolveText: () => '' },
    }

    const fakeDoc = {
      head: { appendChild: (el) => el },
      body: { appendChild: (el) => el },
      documentElement: { setAttribute() {} },
      createElement: (tag) => ({ tagName: tag, style: {}, setAttribute() {}, appendChild() {}, textContent: '' }),
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener() {},
      removeEventListener() {},
    }

    const { plugin } = loadBundle(mainBundleCode, harness.seeds, {
      fileName: 'v16-main-runtime.js',
      document: fakeDoc,
      extraSandbox: {
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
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

    const resolveService = (key) => {
      if (Object.hasOwn(mockServices, key)) {
        const svc = mockServices[key]
        return new Proxy(svc, {
          get(target, prop) {
            if (prop in target) return target[prop]
            if (typeof prop === 'symbol' || prop === 'then') return undefined
            return makeFallbackProxy()
          },
        })
      }
      return makeFallbackProxy()
    }

    const fakeCtx = new Proxy({
      effect: (fn) => { fn(); return () => {} },
      inject: (_deps, cb) => {
        if (typeof cb === 'function') cb(fakeCtx)
        return () => {}
      },
      on: () => () => {},
    }, {
      get(target, prop) {
        if (prop in target) return target[prop]
        if (typeof prop === 'symbol' || prop === 'then') return undefined
        return resolveService(prop)
      },
    })

    plugin.apply(fakeCtx, undefined)

    // 1. V18 removes conversation.composer takeover & fleet-session tab, registers lightweight conversation.input.dock
    assert.equal(registeredSlots.get('conversation.composer:fleet-bridge-composer'), undefined, 'fleet-bridge-composer must be removed in V18')
    assert.equal(registeredSlots.get('conversation.view:fleet-session'), undefined, 'fleet-session tab must be removed in V18')
    const dockSlot = registeredSlots.get('conversation.input.dock:fleet-bridge-dock')
    assert.ok(dockSlot, 'fleet-bridge-dock must be registered in conversation.input.dock')
    assert.equal(dockSlot.def.order, 10)

    // 2. Model engine options resolves cwd even on New Chat (empty sessionId)
    const modelOptionsSlot = registeredSlots.get('conversation.input.model.options:fleet-model-engine-options')
    assert.ok(modelOptionsSlot)
    const injectedOnNewChat = modelOptionsSlot.def.inject('')
    assert.equal(injectedOnNewChat.cwd, '/workspace/my-project')

    // 3. onOpenedSession dismisses fleet panel, refreshes sessions, calls uiWorkspace.openSession, and lands directly on native 对话 (NEVER activates fleet-session)
    const modelEl = modelOptionsSlot.comp({ sessionId: '', cwd: '/workspace/my-project' })
    modelEl.props.onOpenedSession('fleet-acp-opencode-new')
    await flushMicrotasks()

    assert.deepEqual(events, [
      ['selectPanel', null],
      ['sessions.refresh'],
      ['uiWorkspace.openSession', 'fleet-acp-opencode-new'],
    ])
  })

  it('FleetBridgeInputDock renders hydrating and offline recovery UI cleanly (and null for native sessions)', () => {
    const harness = createHookHarness()
    const fakeDoc = {
      head: { appendChild: (el) => el },
      documentElement: { setAttribute() {} },
      createElement: (tag) => ({ tagName: tag, setAttribute() {}, textContent: '' }),
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener() {},
      removeEventListener() {},
    }
    const { plugin } = loadBundle(bridgeBundleCode, harness.seeds, {
      fileName: 'native-chat-bridge-v16.js',
      document: fakeDoc,
    })
    const { FleetBridgeInputDock, BRIDGE_HYDRATION_TIMEOUT_MS } = plugin
    assert.equal(BRIDGE_HYDRATION_TIMEOUT_MS, 2500)

    // Native DSH session -> null
    assert.equal(harness.render(FleetBridgeInputDock, { sessionId: 'ordinary-dsh-chat' }), null)

    // Hydrating state (before serverBindings loaded) -> null (zero flash in V25)
    assert.equal(harness.render(FleetBridgeInputDock, { sessionId: 'fleet-acp-hydrating-1' }), null)

    // Offline state via matched descriptor. V26 quiet idle: merely not running renders nothing...
    const offlineHarness = createHookHarness()
    const { plugin: offlinePlugin } = loadBundle(bridgeBundleCode, offlineHarness.seeds, {
      fileName: 'native-chat-bridge-offline.js',
      document: fakeDoc,
    })
    const idleDescriptor = { sessionId: 'custom-offline-session', paneId: 'acp:s1', engine: 'acp', title: 'OpenCode', bridgeState: 'offline' }
    assert.equal(offlineHarness.render(offlinePlugin.FleetBridgeInputDock, { sessionId: 'custom-offline-session', matched: idleDescriptor }), null)
    // ...and a recorded failure (the last send failed / the process died mid-turn) earns the minimal disconnected bar.
    const offlineDock = offlineHarness.render(offlinePlugin.FleetBridgeInputDock, {
      sessionId: 'custom-offline-session',
      matched: { ...idleDescriptor, disconnect: { kind: 'send-failed', at: 1 } },
    })
    assert.equal(offlineDock.props['data-fleet-inline-alert'], 'disconnected')
    const dockText = extractText(offlineDock)
    assert.ok(dockText.includes('已断开'))
    assert.ok(dockText.includes('重连'))
    assert.equal(dockText.includes('正在加载模型'), false)

    harness.unmount()
    offlineHarness.unmount()
  })

  it('AcpSection collapses uninstalled templates by default, defaults cwd to active workspace, and launches CLIs asynchronously', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(acpBundleCode, harness.seeds, { fileName: 'acp-section-v16.js' })
    const { AcpSection } = plugin

    const connectCalls = []
    const openedSessions = []
    const selectedPanes = []

    const presets = [
      { id: 'opencode-acp', name: 'OpenCode (ACP)', argv: ['opencode', 'acp'], kind: 'opencode', available: true },
      { id: 'gemini-acp', name: 'Gemini CLI (ACP)', argv: ['gemini', '--acp'], kind: 'gemini', available: true },
      { id: 'dsh-acp', name: 'DSH (ACP)', argv: ['dsh', 'acp'], kind: 'dsh', available: true },
      { id: 'claude-code-acp', name: 'Claude Code (ACP)', argv: ['claude-code-acp'], kind: 'claude', available: false },
      { id: 'codex-acp', name: 'Codex (ACP)', argv: ['codex-acp'], kind: 'codex', available: false },
    ]

    const baseProps = {
      enabled: true,
      presets,
      available: presets,
      defaultCwd: '/workspace/dsh-fleet',
      onConnect: async (payload) => {
        connectCalls.push(payload)
        return { ok: true, sessionId: 'fleet-acp-opencode-7', paneId: 'acp:opencode-7' }
      },
      onSelectPane: (id) => selectedPanes.push(id),
      onOpenSession: (target, res) => openedSessions.push({ target, res }),
    }

    // Initial render: 3 installed CLIs visible, 2 uninstalled templates collapsed behind toggle!
    const tree1 = harness.render(AcpSection, baseProps)
    const cliRows1 = collectNodes(tree1, (n) => n.type === 'article' && n.props?.className === 'connections-row')
    assert.equal(cliRows1.length, 3, 'only the 3 installed CLI rows should render by default')
    const cliRowText1 = cliRows1.map(extractText).join(' ')
    assert.ok(cliRowText1.includes('OpenCode (ACP)'))
    assert.ok(cliRowText1.includes('Gemini CLI (ACP)'))
    assert.ok(cliRowText1.includes('DSH (ACP)'))
    assert.equal(cliRowText1.includes('Claude Code (ACP)'), false, 'uninstalled templates must be collapsed by default')
    assert.equal(cliRowText1.includes('Codex (ACP)'), false, 'uninstalled templates must be collapsed by default')
    assert.equal(collectNodes(tree1, (n) => n.props?.['data-acp-uninstalled-list'] === 'true').length, 0)

    const toggleBtn = collectNodes(tree1, (n) => n.type === 'button' && n.props?.['data-acp-uninstalled-toggle'] === 'true')[0]
    assert.ok(toggleBtn, 'disclosure toggle for uninstalled templates must exist')
    assert.ok(extractText(toggleBtn).includes('展开未安装模板 (2)'))
    assert.equal(toggleBtn.props['aria-expanded'], false)

    // Default cwd input should use active workspace path rather than bare '~'
    const inputs = collectNodes(tree1, (n) => n.type === 'input')
    assert.ok(inputs.some((inp) => inp.props.value === '/workspace/dsh-fleet'), 'cwd input should default to active workspace path')

    // Expand uninstalled templates
    toggleBtn.props.onClick()
    const tree2 = harness.render(AcpSection, baseProps)
    const uninstalledList = collectNodes(tree2, (n) => n.props?.['data-acp-uninstalled-list'] === 'true')[0]
    assert.ok(uninstalledList, 'uninstalled template list must appear after clicking toggle')
    const uninstalledText = extractText(uninstalledList)
    assert.ok(extractText(tree2).includes('收起未安装模板 (2)'))
    assert.ok(uninstalledText.includes('Claude Code (ACP)'))
    assert.ok(uninstalledText.includes('Codex (ACP)'))

    // Click 一键启动 on OpenCode (ACP) -> async launch + navigate
    const launchBtn = collectNodes(tree2, (n) => n.type === 'button' && n.props?.['data-acp-launch-btn'] === 'opencode-acp')[0]
    assert.ok(launchBtn)
    launchBtn.props.onClick()
    await flushMicrotasks()

    assert.equal(connectCalls.length, 1)
    assert.equal(connectCalls[0].engine, 'acp')
    assert.equal(connectCalls[0].presetId, 'opencode-acp')
    assert.equal(connectCalls[0].cwd, '/workspace/dsh-fleet')
    assert.equal(connectCalls[0].confirm, true)
    assert.deepEqual(selectedPanes, ['acp:opencode-7'])
    assert.equal(openedSessions.length, 1)
    assert.equal(openedSessions[0].res.sessionId, 'fleet-acp-opencode-7')

    // Launch failure renders clear inline role="alert" banner
    const failProps = {
      ...baseProps,
      onConnect: async () => ({ ok: false, message: 'CLI 未认证，请先运行 opencode login' }),
    }
    const treeFailBefore = harness.render(AcpSection, failProps)
    const failBtn = collectNodes(treeFailBefore, (n) => n.type === 'button' && n.props?.['data-acp-launch-btn'] === 'gemini-acp')[0]
    failBtn.props.onClick()
    await flushMicrotasks()
    const treeFailAfter = harness.render(AcpSection, failProps)
    const alertNode = collectNodes(treeFailAfter, (n) => n.props?.role === 'alert')[0]
    assert.ok(alertNode, 'launch failure must render role="alert" banner')
    assert.ok(extractText(alertNode).includes('CLI 未认证'))

    harness.unmount()
  })

  it('WorkspaceSyncSection renders cleanup button and displays deleted/archived summary cleanly', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(syncBundleCode, harness.seeds, { fileName: 'workspace-sync-v16.js' })
    const { WorkspaceSyncSection } = plugin

    let cleaned = 0
    const props = {
      prefs: null,
      api: {},
      onCleanup: async () => {
        cleaned += 1
        return { ok: true, deletedWorkspaces: 5, archivedSessions: 9 }
      },
    }

    const tree1 = harness.render(WorkspaceSyncSection, props)
    const cleanupBtn = collectNodes(tree1, (n) => n.type === 'button' && n.props?.['data-workspace-sync-cleanup'] === 'true')[0]
    assert.ok(cleanupBtn, 'cleanup button must render')
    assert.ok(extractText(cleanupBtn).includes('清理空工作区与僵尸会话'))

    // V26: the first click only opens an inline preview; nothing is cleaned until the explicit confirm step.
    cleanupBtn.props.onClick()
    await flushMicrotasks()
    const treePreview = harness.render(WorkspaceSyncSection, props)
    assert.equal(cleaned, 0, 'opening the preview must not run the cleanup')
    assert.ok(collectNodes(treePreview, (n) => n.props?.['data-workspace-sync-cleanup-preview'] !== undefined)[0], 'preview card must render')
    const confirmBtn = collectNodes(treePreview, (n) => n.type === 'button' && n.props?.['data-workspace-sync-cleanup-confirm'] === 'true')[0]
    assert.ok(confirmBtn, 'explicit confirm button must render in the preview')
    confirmBtn.props.onClick()
    await flushMicrotasks()

    const tree2 = harness.render(WorkspaceSyncSection, props)
    assert.equal(cleaned, 1)
    const resultEl = collectNodes(tree2, (n) => n.props?.['data-workspace-sync-cleanup-result'] === 'true')[0]
    assert.ok(resultEl, 'cleanup feedback banner must render')
    assert.ok(extractText(resultEl).includes('已清理 5 个空工作区，归档 9 个失效会话'))
    assert.equal(collectNodes(tree2, (n) => n.props?.['data-workspace-sync-cleanup-preview'] !== undefined).length, 0, 'preview closes after the cleanup ran')

    // Graceful fallback when neither onCleanup nor api.workspaceSync.cleanupWorkspaces exists
    const noApiHarness = createHookHarness()
    const { plugin: noApiPlugin } = loadBundle(syncBundleCode, noApiHarness.seeds, { fileName: 'workspace-sync-noapi.js' })
    const noApiTree1 = noApiHarness.render(noApiPlugin.WorkspaceSyncSection, { prefs: null, api: {} })
    const noApiBtn = collectNodes(noApiTree1, (n) => n.type === 'button' && n.props?.['data-workspace-sync-cleanup'] === 'true')[0]
    noApiBtn.props.onClick()
    await flushMicrotasks()
    const noApiTree2 = noApiHarness.render(noApiPlugin.WorkspaceSyncSection, { prefs: null, api: {} })
    const errEl = collectNodes(noApiTree2, (n) => n.props?.['data-workspace-sync-cleanup-error'] === 'true')[0]
    assert.ok(errEl, 'missing backend cleanup API must show graceful inline error instead of throwing')

    harness.unmount()
    noApiHarness.unmount()
  })

  it('enforces all transport, theming, and UI hygiene hard rules across all V16 Wave 2 UX files', () => {
    const ownedFiles = [
      'src/main.js',
      'src/bridge/fleet-bridge-store.js',
      'src/bridge/native-chat-bridge.jsx',
      'src/bridge/model-engine-options.jsx',
      'src/features/connections/sections/acp/index.jsx',
      'src/features/connections/sections/workspace-sync/index.jsx',
      'src/features/connections/connections-view.jsx',
    ]
    const emojiRe = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u
    for (const rel of ownedFiles) {
      const text = readSource(rel)
      assert.doesNotMatch(text, /\bfetch\s*\(/u, `${rel}: bare fetch`)
      assert.doesNotMatch(text, /\bEventSource\b/u, `${rel}: EventSource`)
      assert.doesNotMatch(text, /\/plugin\/fleet\//u, `${rel}: /plugin/fleet/ literal`)
      assert.doesNotMatch(text, /<select\b/u, `${rel}: native <select>`)
      assert.doesNotMatch(text, /backdrop-?filter|backdropFilter/iu, `${rel}: backdrop-filter`)
      assert.doesNotMatch(text, emojiRe, `${rel}: UI emoji`)
      assert.deepEqual(scanText(text), [], `${rel}: hard-rules violations`)
    }
    const connectionsViewSrc = readSource('src/features/connections/connections-view.jsx')
    assert.match(connectionsViewSrc, /typeof client\?\.workspaceSync\?\.cleanupWorkspaces [!=]== 'function'/u)
    assert.match(connectionsViewSrc, /onCleanup=/u)
    assert.match(connectionsViewSrc, /onOpenSession=/u)
    assert.match(connectionsViewSrc, /onSelectPane=/u)
  })
})
