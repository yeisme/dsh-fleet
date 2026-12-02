import { before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'

const LEASED_SOURCE_PATHS = [
  'src/bridge/model-directory-bridge.js',
  'src/bridge/acp-slash-trigger.js',
  'src/bridge/model-engine-options.jsx',
  'src/bridge/native-chat-bridge.jsx',
]

let deriveSessionModelDirectoryState
let installModelDirectoryBridge
let buildAcpSlashCandidates
let registerAcpSlashTrigger

before(async () => {
  if (!hasBun) return
  const baseHarness = createHookHarness()
  const mdb = await bundleComponentModule('src/bridge/model-directory-bridge.js', baseHarness.seeds)
  deriveSessionModelDirectoryState = mdb.deriveSessionModelDirectoryState
  installModelDirectoryBridge = mdb.installModelDirectoryBridge
  const slash = await bundleComponentModule('src/bridge/acp-slash-trigger.js', baseHarness.seeds)
  buildAcpSlashCandidates = slash.buildAcpSlashCandidates
  registerAcpSlashTrigger = slash.registerAcpSlashTrigger
})

const clonePlain = (value) => JSON.parse(JSON.stringify(value))

function createMockDirectory(initialState) {
  let state = initialState
  const listeners = new Set()
  const selectCalls = []
  let loadCalls = 0
  return {
    store: {
      getSnapshot: () => state,
      subscribe: (fn) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    },
    setState(next) {
      state = next
      for (const fn of listeners) fn()
    },
    async load() {
      loadCalls += 1
      return state
    },
    async select(selection) {
      selectCalls.push(selection)
      state = { ...state, current: selection }
      for (const fn of listeners) fn()
      return { ok: true, value: undefined }
    },
    resetConnected() {},
    dispose() { listeners.clear() },
    get selectCalls() { return selectCalls },
    get loadCalls() { return loadCalls },
  }
}

const SAMPLE_BASE_STATE = {
  current: { provider: 'deepseek-account', model: 'deepseek-reasoner', reasoningEffort: 'high' },
  routable: true,
  groups: [
    {
      id: 'deepseek-account',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-chat', name: 'DeepSeek V3' },
        { id: 'deepseek-reasoner', name: 'DeepSeek R1' },
      ],
    },
    {
      id: 'openai',
      name: 'OpenAI',
      models: [{ id: 'gpt-5', name: 'GPT-5' }],
    },
    {
      id: 'acp-codex',
      name: 'Codex (ACP)',
      models: [{ id: 'codex/default', name: 'Codex Default' }],
    },
    {
      id: 'acp-claude',
      name: 'Claude Code (ACP)',
      models: [{ id: 'claude/default', name: 'Claude Default' }],
    },
    {
      id: 'fleet-herdr',
      name: 'Herdr Agents',
      models: [{ id: 'herdr/claude', name: 'Herdr Claude' }],
    },
  ],
  failures: [
    { id: 'anthropic', name: 'Anthropic', message: 'missing key' },
    { id: 'acp-claude', name: 'Claude Code (ACP)', message: 'offline' },
  ],
  status: 'ready',
  pending: null,
  error: null,
}

const SAMPLE_CODEX_RUNTIME = {
  currentModelId: 'gpt-5.3-codex',
  currentThoughtLevel: 'xhigh',
  modelOptions: [
    { value: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
    { value: 'gpt-5.4-codex', label: 'GPT-5.4 Codex' },
  ],
  thoughtLevelOptions: [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'Xhigh' },
  ],
}

describe('V22 Hard Rules static audit', () => {
  it('leased source files contain zero raw fetch, /plugin/fleet/, native <select>, backdrop-filter, or remote.session.selectModel', () => {
    for (const rel of LEASED_SOURCE_PATHS) {
      const code = readFileSync(join(ROOT, rel), 'utf8')
      assert.doesNotMatch(code, /\bfetch\s*\(/, `${rel} must not use raw fetch()`)
      assert.doesNotMatch(code, /\/plugin\/fleet\//, `${rel} must not hardcode /plugin/fleet/`)
      assert.doesNotMatch(code, /<select[\s>]/i, `${rel} must not use native <select>`)
      assert.doesNotMatch(code, /backdrop-filter|backdropFilter/, `${rel} must not use backdrop-filter`)
      assert.doesNotMatch(code, /remote\.session\.selectModel\s*\(/, `${rel} must not call remote.session.selectModel`)
    }
  })
})

describe('V22 ModelDirectory Bridge — deriveSessionModelDirectoryState', () => {
  it('ACP session strictly hides DSH native and other virtual providers, and maps thoughtLevelOptions to reasoning', () => {
    const derived = deriveSessionModelDirectoryState(SAMPLE_BASE_STATE, {
      sessionId: 'fleet-acp-codex-1',
      binding: { sessionId: 'fleet-acp-codex-1', engine: 'acp', agentKind: 'codex' },
      runtime: SAMPLE_CODEX_RUNTIME,
    })

    assert.equal(derived.groups.length, 1)
    assert.equal(derived.groups[0].id, 'acp-codex')
    assert.equal(derived.groups[0].name, 'Codex (ACP)')
    assert.deepEqual(
      clonePlain(derived.groups[0].models.map((m) => m.id)),
      ['gpt-5.3-codex', 'gpt-5.4-codex'],
    )
    assert.deepEqual(clonePlain(derived.groups[0].models[0].reasoning), {
      defaultEffort: 'xhigh',
      efforts: [
        { id: 'low', name: 'Low' },
        { id: 'medium', name: 'Medium' },
        { id: 'high', name: 'High' },
        { id: 'xhigh', name: 'Xhigh' },
      ],
    })
    assert.deepEqual(clonePlain(derived.current), {
      provider: 'acp-codex',
      model: 'gpt-5.3-codex',
      reasoningEffort: 'xhigh',
    })
    assert.equal(derived.retainedEffort, 'Xhigh')
    assert.equal(derived.routable, true)
    assert.equal(derived.failures.length, 0)
  })

  it('Herdr session exposes ONLY fleet-herdr and hides DSH native & acp-* providers', () => {
    const derived = deriveSessionModelDirectoryState(SAMPLE_BASE_STATE, {
      sessionId: 'fleet-herdr-1',
      binding: { sessionId: 'fleet-herdr-1', engine: 'herdr', agentKind: 'claude' },
    })

    assert.equal(derived.groups.length, 1)
    assert.equal(derived.groups[0].id, 'fleet-herdr')
    assert.equal(derived.current?.provider, 'fleet-herdr')
    assert.equal(derived.failures.length, 0)
  })

  it('DSH native session filters out all virtual Fleet providers (acp-* and fleet-herdr)', () => {
    const derived = deriveSessionModelDirectoryState(SAMPLE_BASE_STATE, {
      sessionId: 'sess-native-dsh-1',
      binding: null,
    })

    assert.deepEqual(clonePlain(derived.groups.map((g) => g.id)), ['deepseek-account', 'openai'])
    assert.deepEqual(clonePlain(derived.failures.map((f) => f.id)), ['anthropic'])
    assert.deepEqual(clonePlain(derived.current), SAMPLE_BASE_STATE.current)
  })
})

describe('V22 ModelDirectory Bridge — installModelDirectoryBridge', () => {
  it('intercepts ACP select() via setBridgedAcpConfig with pending state and NEVER calls baseDirectory.select()', async () => {
    const acpBaseDir = createMockDirectory(SAMPLE_BASE_STATE)
    const dshBaseDir = createMockDirectory(SAMPLE_BASE_STATE)
    const dirs = {
      'fleet-acp-codex-1': acpBaseDir,
      'sess-native-1': dshBaseDir,
    }
    const modelDirectories = {
      directoryFor(sid) {
        return dirs[sid]
      },
    }
    const originalDirectoryFor = modelDirectories.directoryFor

    const configCalls = []
    let resolveConfig
    let currentRuntime = { ...SAMPLE_CODEX_RUNTIME }

    const dispose = installModelDirectoryBridge(
      { modelDirectories },
      {
        getBinding: (sid) => (sid.startsWith('fleet-acp-')
          ? { sessionId: sid, engine: 'acp', agentKind: 'codex', pane: { runtime: currentRuntime } }
          : null),
        getPane: (sid) => (sid.startsWith('fleet-acp-') ? { id: sid, runtime: currentRuntime } : null),
        fetchRuntime: async () => currentRuntime,
        setAcpConfig: (sid, payload) => {
          configCalls.push({ sid, payload })
          return new Promise((resolve) => {
            resolveConfig = () => {
              if (payload.modelId) currentRuntime = { ...currentRuntime, currentModelId: payload.modelId }
              if (payload.thoughtLevel) currentRuntime = { ...currentRuntime, currentThoughtLevel: payload.thoughtLevel }
              resolve({ ok: true, runtime: currentRuntime })
            }
          })
        },
        subscribeFleet: () => () => {},
      },
    )

    try {
      const acpDir = modelDirectories.directoryFor('fleet-acp-codex-1')
      assert.equal(modelDirectories.directoryFor('fleet-acp-codex-1'), acpDir, 'caches stable directory per session')

      // Snapshot strictly isolated to acp-codex
      assert.deepEqual(clonePlain(acpDir.store.getSnapshot().groups.map((g) => g.id)), ['acp-codex'])

      // Switch model (in-flight pending check)
      const selectPromise = acpDir.select({
        provider: 'acp-codex',
        model: 'gpt-5.4-codex',
        reasoningEffort: 'xhigh',
      })
      assert.equal(acpDir.store.getSnapshot().status, 'selecting')
      assert.equal(acpDir.store.getSnapshot().pending?.model, 'gpt-5.4-codex')

      resolveConfig()
      const res = await selectPromise
      assert.equal(res.ok, true)
      assert.equal(acpDir.store.getSnapshot().status, 'ready')
      assert.equal(acpDir.store.getSnapshot().pending, null)
      assert.equal(acpDir.store.getSnapshot().current?.model, 'gpt-5.4-codex')
      assert.deepEqual(clonePlain(configCalls), [{ sid: 'fleet-acp-codex-1', payload: { modelId: 'gpt-5.4-codex' } }])
      assert.equal(acpBaseDir.selectCalls.length, 0, 'MUST NEVER call baseDirectory.select() for ACP!')

      // Effort-only switch
      const effortPromise = acpDir.select({
        provider: 'acp-codex',
        model: 'gpt-5.4-codex',
        reasoningEffort: 'medium',
      })
      resolveConfig()
      const effortRes = await effortPromise
      assert.equal(effortRes.ok, true)
      assert.deepEqual(clonePlain(configCalls[1]), { sid: 'fleet-acp-codex-1', payload: { thoughtLevel: 'medium' } })
      assert.equal(acpDir.store.getSnapshot().current?.reasoningEffort, 'medium')
      assert.equal(acpBaseDir.selectCalls.length, 0, 'MUST NEVER call baseDirectory.select() for ACP effort!')

      // Native DSH session still delegates select() and hides virtual providers
      const dshDir = modelDirectories.directoryFor('sess-native-1')
      assert.deepEqual(clonePlain(dshDir.store.getSnapshot().groups.map((g) => g.id)), ['deepseek-account', 'openai'])
      await dshDir.select({ provider: 'openai', model: 'gpt-5' })
      assert.equal(dshBaseDir.selectCalls.length, 1)
    } finally {
      dispose()
    }

    assert.equal(modelDirectories.directoryFor, originalDirectoryFor, 'dispose restores original directoryFor')
  })
})

describe('V22 Native "/" ACP Slash Trigger', () => {
  it('buildAcpSlashCandidates normalizes, ranks, deduplicates, and skips host existingNames', () => {
    const cmds = [
      { name: '/init', description: 'Initialize repo' },
      { name: 'review', description: 'Code review', inputHint: '<branch>' },
      { name: 'compact', description: 'Compact context' },
      { name: 'model', description: 'Host conflict should be skipped' },
      { name: 'review', description: 'Duplicate should be skipped' },
    ]
    const all = buildAcpSlashCandidates(cmds, '', ['model', '/help'])
    assert.deepEqual(clonePlain(all.map((c) => c.name)), ['init', 'review', 'compact'])
    assert.equal(all[1].hint, '<branch>')
    assert.equal(all[1].section, 'ACP 命令')

    const filtered = buildAcpSlashCandidates(cmds, 'rev', ['model'])
    assert.deepEqual(clonePlain(filtered.map((c) => c.name)), ['review'])
  })

  it('registerAcpSlashTrigger serves ACP sessions only and inserts via pick.apply or PickOutcome text', async () => {
    const registered = []
    let unregistered = false
    const ctx = {
      inputTriggers: {
        registerSource(src) {
          registered.push(src)
          return () => { unregistered = true }
        },
      },
    }

    const dispose = registerAcpSlashTrigger(ctx, {
      getBinding: (sid) => (sid.startsWith('fleet-acp-') ? { sessionId: sid, engine: 'acp' } : null),
      getPane: (sid) => (sid.startsWith('fleet-acp-')
        ? {
            id: sid,
            runtime: {
              availableCommands: [
                { name: 'init', description: 'Init project' },
                { name: 'review', description: 'Review diff' },
                { name: 'model', description: 'Duplicate host command' },
              ],
            },
          }
        : null),
      fetchRuntime: async () => null,
      getHostCommandNames: () => ['model', 'clear'],
      subscribeFleet: () => () => {},
    })

    assert.equal(registered.length, 1)
    const src = registered[0]
    assert.equal(src.trigger, '/')
    assert.equal(src.name, 'fleet-acp-commands')

    // DSH native session gets empty list
    const dshCandidates = await src.candidates({ sessionId: 'sess-native-1' }, { query: '' })
    assert.deepEqual(clonePlain(dshCandidates), [])

    // Herdr session gets empty list
    const herdrCandidates = await src.candidates({ sessionId: 'fleet-herdr-1' }, { query: '' })
    assert.deepEqual(clonePlain(herdrCandidates), [])

    // ACP session gets live commands minus host conflicts
    const acpCandidates = await src.candidates({ sessionId: 'fleet-acp-codex-1' }, { query: '' })
    assert.deepEqual(clonePlain(acpCandidates.map((c) => c.name)), ['init', 'review'])

    // onPick with official PickOutcome
    const outcome = src.onPick({ candidate: { name: 'review', value: 'review' } })
    assert.deepEqual(clonePlain(outcome), { text: '/review ' })

    // onPick with pick.apply callback
    const applied = []
    const appliedOutcome = src.onPick({
      candidate: { name: 'init', value: 'init' },
      apply: (snippet) => applied.push(snippet),
    })
    assert.equal(appliedOutcome, 'handled')
    assert.deepEqual(clonePlain(applied), ['/init '])

    dispose()
    assert.equal(unregistered, true)
  })
})

// ---------------------------------------------------------------------------
// React UI component rendering tests (using lightweight hook harness + Bun bundle)
// ---------------------------------------------------------------------------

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
    forwardRef(renderFn) {
      return (props) => renderFn(props, null)
    },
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

  return { seeds, render, findAll, textOf }
}

function bundleComponentModule(relPath, seeds) {
  const result = build(['--entry', join(ROOT, relPath), '--no-legacy'])
  assert.equal(result.status, 0, `Failed to bundle ${relPath}: ${result.stderr}`)
  let handoff
  const sandbox = {
    window: { __ModuleLoader__: { load: (h) => { handoff = h } } },
    console,
    setTimeout,
    clearTimeout,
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

describe('V22 FleetModelEngineOptions (Zero-Clip <= 2 Rows)', { skip: !hasBun }, () => {
  it('removes bespoke ACP config box, flat 6 engine rows, and bottom Herdr chips; renders <= 2 rows with submenu', async () => {
    const harness = createHookHarness()
    const { FleetModelEngineOptions } = await bundleComponentModule('src/bridge/model-engine-options.jsx', harness.seeds)

    const apiClient = {
      acp: {
        listAcp: async () => ({
          presets: [
            { id: 'claude', name: 'Claude Code (ACP)', kind: 'claude', available: true },
            { id: 'codex', name: 'Codex (ACP)', kind: 'codex', available: true },
          ],
        }),
      },
    }

    const configUpdates = []
    const acpBinding = {
      sessionId: 'fleet-acp-codex-1',
      engine: 'acp',
      agentKind: 'codex',
      bridgeState: 'live',
      pane: {
        runtime: {
          ...SAMPLE_CODEX_RUNTIME,
          modeOptions: [
            { value: 'read-only', label: 'Read-only' },
            { value: 'full-access', label: 'Full access' },
          ],
          speedOptions: [
            { value: 'standard', label: 'Standard' },
            { value: 'fast', label: 'Fast' },
          ],
          currentSpeed: 'standard',
        },
      },
    }

    let tree = harness.render(FleetModelEngineOptions, {
      sessionId: 'fleet-acp-codex-1',
      isBridged: true,
      matched: acpBinding,
      apiClient,
      onSetAcpConfig: async (sid, payload) => {
        configUpdates.push({ sid, payload })
        return { ok: true }
      },
    })
    await flushMicrotasks()
    tree = harness.render(FleetModelEngineOptions, {
      sessionId: 'fleet-acp-codex-1',
      isBridged: true,
      matched: acpBinding,
      apiClient,
      onSetAcpConfig: async (sid, payload) => {
        configUpdates.push({ sid, payload })
        return { ok: true }
      },
    })

    // ZERO bespoke ACP runtime box / model search / mode pills / thought pills / flat chips
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-acp-runtime-section']).length, 0)
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-acp-modes']).length, 0)
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-acp-thought-levels']).length, 0)
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-acp-models']).length, 0)
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-herdr-chips']).length, 0)
    assert.equal(harness.findAll(tree, (n) => n.type === 'input').length, 0)

    // Has binary 极速模式 switch row + single 运行引擎 row
    const speedSwitch = harness.findAll(tree, (n) => n.props?.role === 'switch')
    assert.equal(speedSwitch.length, 1)
    assert.equal(speedSwitch[0].props['aria-checked'], false)

    // Toggling speed switch calls onSetAcpConfig
    speedSwitch[0].props.onClick()
    await flushMicrotasks()
    assert.deepEqual(clonePlain(configUpdates), [{ sid: 'fleet-acp-codex-1', payload: { speed: 'fast' } }])

    // Single 运行引擎 trigger row opens submenu with DSH / ACP / Herdr groups
    const engineTrigger = harness.findAll(tree, (n) => n.props?.['data-fleet-engine-trigger'] === 'true')
    assert.equal(engineTrigger.length, 1)
    assert.match(harness.textOf(engineTrigger[0]), /运行引擎/)
    assert.match(harness.textOf(engineTrigger[0]), /Codex \(ACP\)/)

    engineTrigger[0].props.onClick()
    tree = harness.render(FleetModelEngineOptions, {
      sessionId: 'fleet-acp-codex-1',
      isBridged: true,
      matched: acpBinding,
      apiClient,
    })
    const submenuItems = harness.findAll(tree, (n) => typeof n.props?.['data-fleet-menu-item'] === 'string')
    const itemIds = submenuItems.map((n) => n.props['data-fleet-menu-item'])
    assert.ok(itemIds.includes('dsh'))
    assert.ok(itemIds.includes('acp:claude'))
    assert.ok(itemIds.includes('acp:codex'))
    assert.ok(itemIds.includes('herdr:claude'))
    assert.ok(itemIds.includes('herdr:codex'))
    assert.ok(itemIds.includes('herdr:agy'))
  })
})

describe('V22 Option A Slim FleetBridgeInputDock', { skip: !hasBun }, () => {
  it('deletes duplicated mode/thought/speed/slash controls while keeping Handoff switcher, icon actions, and on-demand cards', async () => {
    const harness = createHookHarness()
    const { FleetBridgeInputDock } = await bundleComponentModule('src/bridge/native-chat-bridge.jsx', harness.seeds)

    // 1. DSH native session returns null
    const nativeTree = harness.render(FleetBridgeInputDock, { sessionId: 'sess-native-1', matched: null })
    assert.equal(nativeTree, null)

    // 2. Online ACP session with full runtime (mode, thought, speed, commands, plan, elicitation)
    const acpMatched = {
      sessionId: 'fleet-acp-codex-1',
      paneId: 'acp:codex-1',
      engine: 'acp',
      agentKind: 'codex',
      bridgeState: 'live',
      status: 'working',
      cwd: '/tmp/repo',
      pane: {
        id: 'acp:codex-1',
        runtime: {
          ...SAMPLE_CODEX_RUNTIME,
          currentModeId: 'full-access',
          modeOptions: [{ value: 'full-access', label: 'Full access' }],
          currentSpeed: 'fast',
          speedOptions: [{ value: 'standard', label: 'Standard' }, { value: 'fast', label: 'Fast' }],
          availableCommands: [{ name: 'init', description: 'Init' }],
          plan: {
            entries: [
              { id: 'p1', title: 'Step 1', status: 'completed' },
              { id: 'p2', title: 'Step 2', status: 'in_progress' },
            ],
          },
          pendingElicitation: {
            requestId: 'elicit-1',
            title: 'Need confirmation',
            message: 'Proceed?',
          },
        },
      },
    }

    const tree = harness.render(FleetBridgeInputDock, {
      sessionId: 'fleet-acp-codex-1',
      matched: acpMatched,
    })

    // ZERO duplicated controls
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-dock-mode']).length, 0, 'mode pill removed')
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-dock-thought']).length, 0, 'thought pill removed')
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-dock-speed']).length, 0, 'speed pill removed')
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-dock-commands']).length, 0, 'slash button removed')
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-dock-commands-popover']).length, 0, 'slash popover removed')

    // Slim single row controls preserved
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-dock-runtime'] === 'true').length, 1)
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-dock-checkpoint'] === 'true').length, 1)
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-dock-locate'] === 'true').length, 1)
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-dock-terminal'] === 'true').length, 0, 'ACP has no Herdr terminal button')

    // On-demand contextual cards preserved
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-dock-plan-toggle'] === 'true').length, 1)
    assert.equal(harness.findAll(tree, (n) => n.props?.['data-fleet-dock-elicitation'] === 'true').length, 1)

    // 3. Herdr session shows 打开终端 button
    const herdrHarness = createHookHarness()
    const { FleetBridgeInputDock: HerdrDock } = await bundleComponentModule('src/bridge/native-chat-bridge.jsx', herdrHarness.seeds)
    const herdrTree = herdrHarness.render(HerdrDock, {
      sessionId: 'fleet-herdr-1',
      matched: {
        sessionId: 'fleet-herdr-1',
        paneId: 'pane-1',
        engine: 'herdr',
        agentKind: 'claude',
        bridgeState: 'live',
      },
    })
    assert.equal(herdrHarness.findAll(herdrTree, (n) => n.props?.['data-fleet-dock-terminal'] === 'true').length, 1)
  })
})
