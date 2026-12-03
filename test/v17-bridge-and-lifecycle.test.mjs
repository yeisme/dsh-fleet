import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { before, beforeEach, describe, it } from 'node:test'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { scanText } from './helpers/hard-rules.mjs'
import {
  applyServerBindingsPayload,
  applySharedSnapshotForTest,
  getArchivedBindingForSession,
  getBindingForSession,
  getBridgeSessionDescriptor,
  registerBridgeNativeDshStarter,
  requestBridgeStartNativeDsh,
  resetBridgeStoreForTest,
  resumeBridgedSession,
  sendBridgedPrompt,
  setBridgedAcpConfig,
  spawnBridgedSession,
  stopBridgedAcpSession,
} from '../src/bridge/fleet-bridge-store.js'

const readSource = (rel) => readFileSync(path.join(ROOT, rel), 'utf8')
const plain = (value) => JSON.parse(JSON.stringify(value))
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
    useId: () => 'v17-test-id',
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

function createFakeDoc(overrides = {}) {
  return {
    head: { appendChild: (el) => el },
    body: { appendChild: (el) => el },
    documentElement: { setAttribute() {} },
    createElement: (tag) => ({ tagName: tag, style: {}, setAttribute() {}, appendChild() {}, textContent: '' }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
    ...overrides,
  }
}

describe('V17 Bridge Store Offline Detection, ACP Config Switch & Lifecycle', () => {
  beforeEach(() => {
    resetBridgeStoreForTest()
  })

  it('classifies non-live persisted ACP sessions strictly into offline after restart and protects fresh spawns from flicker', async () => {
    // 1. Stopped/running:false persisted ACP binding -> immediately offline even before sharedSnapshot arrives
    applyServerBindingsPayload({
      ok: true,
      bindings: [
        {
          sessionId: 'fleet-acp-stopped-flag',
          paneId: 'acp:stopped-flag',
          runtime: 'acp',
          title: 'OpenCode Stopped',
          cwd: '/workspace/demo',
          status: 'done',
          running: false,
          hidden: false,
        },
        {
          sessionId: 'fleet-acp-stale-done',
          paneId: 'acp:stale-done',
          runtime: 'acp',
          title: 'Gemini Stale Done',
          cwd: '/workspace/demo',
          status: 'done',
          hidden: false,
        },
      ],
    })

    assert.equal(getBindingForSession('fleet-acp-stopped-flag'), null)
    const stoppedFlagDesc = getBridgeSessionDescriptor('fleet-acp-stopped-flag')
    assert.equal(stoppedFlagDesc.bridgeState, 'offline')
    assert.equal(stoppedFlagDesc.pane.writable, false)
    assert.ok(getArchivedBindingForSession('fleet-acp-stopped-flag'))

    // 2. Once shared Fleet snapshot loads without acp:stale-done in live panes -> MUST become offline!
    applySharedSnapshotForTest({ state: { panes: [] } })
    assert.equal(getBindingForSession('fleet-acp-stale-done'), null)
    const staleDesc = getBridgeSessionDescriptor('fleet-acp-stale-done')
    assert.equal(staleDesc.bridgeState, 'offline')
    assert.equal(staleDesc.pane.source, 'acp')

    // 3. Freshly spawned ACP session stays live during grace window even if a stale empty snapshot arrives
    const spawned = await spawnBridgedSession(
      { engine: 'acp', presetId: 'opencode-acp', cwd: '/workspace/demo' },
      {
        client: {
          workspaceSync: {
            spawnSession: async () => ({
              ok: true,
              sessionId: 'fleet-acp-fresh-1',
              pane: {
                id: 'acp:fresh-1',
                source: 'acp',
                engine: 'acp',
                cwd: '/workspace/demo',
                status: 'idle',
                runtime: { model: 'GPT-5 Codex', mode: 'Build', currentModelId: 'gpt-5-codex', currentModeId: 'build' },
              },
              binding: {
                sessionId: 'fleet-acp-fresh-1',
                paneId: 'acp:fresh-1',
                runtime: 'acp',
                title: 'OpenCode Fresh',
                cwd: '/workspace/demo',
                status: 'idle',
                hidden: false,
              },
            }),
          },
        },
      },
    )
    assert.equal(spawned.ok, true)
    assert.equal(getBridgeSessionDescriptor('fleet-acp-fresh-1').bridgeState, 'live')
    assert.equal(getBridgeSessionDescriptor('fleet-acp-fresh-1').pane.runtime.model, 'GPT-5 Codex')

    // Intervening stale empty snapshot must NOT flicker fresh spawn to offline
    applySharedSnapshotForTest({ state: { panes: [] } })
    assert.equal(getBridgeSessionDescriptor('fleet-acp-fresh-1').bridgeState, 'live')
    assert.equal(getBridgeSessionDescriptor('fleet-acp-fresh-1').pane.runtime.model, 'GPT-5 Codex')

    // 4. Stopping a live/fresh ACP session immediately transitions it to offline
    const disconnectCalls = []
    const stopRes = await stopBridgedAcpSession('fleet-acp-fresh-1', {
      client: {
        acp: {
          disconnectAcp: async (targetId) => {
            disconnectCalls.push(targetId)
            return { ok: true, disconnected: true, sessionId: targetId }
          },
        },
      },
    })
    assert.equal(stopRes.ok, true)
    assert.deepEqual(disconnectCalls, ['acp:fresh-1'])
    assert.equal(getBindingForSession('fleet-acp-fresh-1'), null)
    assert.equal(getBridgeSessionDescriptor('fleet-acp-fresh-1').bridgeState, 'offline')

    // 5. Resuming the stopped ACP session immediately restores live state + upserts pane
    const resumed = await resumeBridgedSession('fleet-acp-fresh-1', {
      client: {
        acp: {
          resumeAcpSession: async (targetId) => ({
            ok: true,
            resumed: true,
            session: {
              id: targetId,
              cwd: '/workspace/demo',
              status: 'idle',
              runtime: { model: 'GPT-5 Codex', mode: 'Plan' },
            },
          }),
        },
      },
    })
    assert.equal(resumed.ok, true)
    assert.equal(getBridgeSessionDescriptor('fleet-acp-fresh-1').bridgeState, 'live')
    assert.equal(getBridgeSessionDescriptor('fleet-acp-fresh-1').pane.runtime.mode, 'Plan')
  })

  it('preserves backend reason/message on sendBridgedPrompt failures and supports setBridgedAcpConfig + native DSH starter', async () => {
    applyServerBindingsPayload({
      ok: true,
      bindings: [
        {
          sessionId: 'fleet-acp-cfg-1',
          paneId: 'acp:cfg-1',
          runtime: 'acp',
          title: 'Gemini CLI',
          cwd: '/workspace/demo',
          status: 'idle',
          running: true,
          hidden: false,
        },
      ],
    })
    applySharedSnapshotForTest({
      state: {
        panes: [
          {
            id: 'acp:cfg-1',
            source: 'acp',
            engine: 'acp',
            status: 'idle',
            revision: 3,
            runtime: {
              model: 'Gemini 2.5 Pro',
              mode: 'Default',
              currentModelId: 'gemini-2.5-pro',
              currentModeId: 'default',
              modelOptions: [
                { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
                { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
              ],
              modeOptions: [
                { value: 'default', label: 'Default' },
                { value: 'plan', label: 'Plan' },
              ],
            },
          },
        ],
      },
    })

    // sendBridgedPrompt preserves backend error reason & message
    const failRes = await sendBridgedPrompt('fleet-acp-cfg-1', 'hello', {
      client: {
        panes: {
          act: async () => ({ ok: false, reason: 'policy-denied', message: '当前为只读模式，禁止发送消息' }),
        },
      },
    })
    assert.equal(failRes.ok, false)
    assert.equal(failRes.reason, 'policy-denied')
    assert.equal(failRes.message, '当前为只读模式，禁止发送消息')

    // sendBridgedPrompt preserves rejected error message & code/reason
    const throwRes = await sendBridgedPrompt('fleet-acp-cfg-1', 'hello', {
      client: {
        panes: {
          act: async () => {
            const err = new Error('ACP stdio pipe closed')
            err.reason = 'process-exited'
            throw err
          },
        },
      },
    })
    assert.equal(throwRes.ok, false)
    assert.equal(throwRes.reason, 'process-exited')
    assert.equal(throwRes.message, 'ACP stdio pipe closed')

    // setBridgedAcpConfig updates pane.runtime optimistically and returns server payload
    const cfgCalls = []
    const cfgRes = await setBridgedAcpConfig('fleet-acp-cfg-1', { modeId: 'plan' }, {
      client: {
        acp: {
          setAcpConfig: async (paneId, payload) => {
            cfgCalls.push({ paneId, payload })
            return {
              ok: true,
              sessionId: paneId,
              revision: 4,
              runtime: {
                model: 'Gemini 2.5 Pro',
                mode: 'Plan',
                currentModelId: 'gemini-2.5-pro',
                currentModeId: 'plan',
                modeOptions: [
                  { value: 'default', label: 'Default' },
                  { value: 'plan', label: 'Plan' },
                ],
              },
            }
          },
        },
      },
    })
    assert.equal(cfgRes.ok, true)
    assert.deepEqual(cfgCalls, [{ paneId: 'acp:cfg-1', payload: { modeId: 'plan' } }])
    const updated = getBridgeSessionDescriptor('fleet-acp-cfg-1')
    assert.equal(updated.pane.runtime.mode, 'Plan')
    assert.equal(updated.pane.runtime.currentModeId, 'plan')
    assert.equal(updated.pane.revision, 4)

    // registerBridgeNativeDshStarter + requestBridgeStartNativeDsh
    const startedCwds = []
    assert.equal(requestBridgeStartNativeDsh('/workspace/demo'), false)
    const dispose = registerBridgeNativeDshStarter((cwd) => startedCwds.push(cwd))
    assert.equal(requestBridgeStartNativeDsh('  /workspace/demo  '), true)
    assert.deepEqual(startedCwds, ['/workspace/demo'])
    dispose()
    assert.equal(requestBridgeStartNativeDsh('/workspace/demo'), false)
  })
})

describe('V17 Native Bridge UI, Runtime Switcher, SessionSurface & Connections', { skip: !hasBun && 'bun is not installed' }, () => {
  let bridgeBundleCode
  let modelSlotBundleCode
  let surfaceBundleCode
  let mainBundleCode
  let syncBundleCode
  let acpBundleCode

  before(() => {
    const buildEntry = (rel) => {
      const res = build(['--entry', path.join(ROOT, rel), '--no-legacy'])
      assert.equal(res.status, 0, res.stderr)
      return res.code
    }
    bridgeBundleCode = buildEntry('src/bridge/native-chat-bridge.jsx')
    modelSlotBundleCode = buildEntry('src/bridge/model-engine-options.jsx')
    surfaceBundleCode = buildEntry('src/fleet/session-surface.jsx')
    syncBundleCode = buildEntry('src/features/connections/sections/workspace-sync/index.jsx')
    acpBundleCode = buildEntry('src/features/connections/sections/acp/index.jsx')
    const mainRes = build()
    assert.equal(mainRes.status, 0, mainRes.stderr)
    mainBundleCode = mainRes.code
  })

  it('extractRuntimeOptions parses normalized, flat configOptions, grouped configOptions, and Gemini models/modes', () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(bridgeBundleCode, harness.seeds, {
      fileName: 'v17-extract-runtime.js',
      document: createFakeDoc(),
    })
    const { extractRuntimeOptions } = plugin
    assert.equal(typeof extractRuntimeOptions, 'function')

    // 1. Normalized runtime (from Pillar 1)
    const normalized = extractRuntimeOptions({
      model: 'GPT-5 Codex',
      mode: 'Build',
      currentModelId: 'gpt-5-codex',
      currentModeId: 'build',
      modelConfigId: 'model',
      modeConfigId: 'mode',
      modelOptions: [{ value: 'gpt-5-codex', label: 'GPT-5 Codex', group: 'OpenAI' }],
      modeOptions: [{ value: 'build', label: 'Build' }, { value: 'plan', label: 'Plan' }],
    })
    assert.equal(normalized.currentModelId, 'gpt-5-codex')
    assert.equal(normalized.currentModelLabel, 'GPT-5 Codex')
    assert.equal(normalized.currentModeId, 'build')
    assert.equal(normalized.modelConfigId, 'model')
    assert.equal(normalized.modeConfigId, 'mode')
    assert.equal(normalized.modelOptions.length, 1)
    assert.equal(normalized.modelOptions[0].group, 'OpenAI')
    assert.equal(normalized.modeOptions.length, 2)

    // 2. Grouped configOptions (dsh acp)
    const grouped = extractRuntimeOptions({
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'deepseek-r1',
          options: [
            {
              group: 'deepseek',
              name: 'DeepSeek',
              options: [
                { value: 'deepseek-chat', name: 'DeepSeek Chat' },
                { value: 'deepseek-r1', name: 'DeepSeek R1' },
              ],
            },
            {
              group: 'other',
              name: 'Other',
              options: [{ value: 'claude-sonnet', name: 'Claude Sonnet' }],
            },
          ],
        },
      ],
    })
    assert.equal(grouped.modelConfigId, 'model')
    assert.equal(grouped.currentModelId, 'deepseek-r1')
    assert.equal(grouped.currentModelLabel, 'DeepSeek R1')
    assert.deepEqual(
      plain(grouped.modelOptions.map((o) => [o.value, o.label, o.group])),
      [
        ['deepseek-chat', 'DeepSeek Chat', 'DeepSeek'],
        ['deepseek-r1', 'DeepSeek R1', 'DeepSeek'],
        ['claude-sonnet', 'Claude Sonnet', 'Other'],
      ],
    )

    // 3. Raw Gemini models + modes (no configOptions)
    const gemini = extractRuntimeOptions({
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
          { id: 'plan', name: 'Plan' },
          { id: 'yolo', name: 'YOLO' },
        ],
      },
    })
    assert.equal(gemini.modelConfigId, null)
    assert.equal(gemini.modeConfigId, null)
    assert.equal(gemini.currentModelId, 'gemini-2.5-pro')
    assert.equal(gemini.currentModeId, 'default')
    assert.equal(gemini.modelOptions.length, 2)
    assert.equal(gemini.modeOptions.length, 3)
  })

  it('FleetModelEngineOptions renders inline ACP runtime config (modes, searchable grouped models, errors) and DSH 原生 switch', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(modelSlotBundleCode, harness.seeds, {
      fileName: 'v17-v18-model-runtime.js',
      document: createFakeDoc(),
    })
    const { FleetModelEngineOptions } = plugin

    const configCalls = []
    const nativeDshStarts = []
    const dismissed = []
    let nextConfigResult = { ok: true }

    const manyModels = Array.from({ length: 10 }, (_, idx) => ({
      value: `model-${idx + 1}`,
      label: idx === 0 ? 'Alpha Free' : `Model ${idx + 1}`,
      group: idx < 5 ? 'Fast' : 'Pro',
    }))

    const liveBinding = {
      sessionId: 'custom-live-acp-1',
      paneId: 'acp:opencode-1',
      engine: 'acp',
      agentKind: 'opencode',
      title: 'OpenCode',
      cwd: '/workspace/dsh-fleet',
      status: 'idle',
      bridgeState: 'live',
      pane: {
        id: 'acp:opencode-1',
        source: 'acp',
        engine: 'acp',
        cwd: '/workspace/dsh-fleet',
        status: 'idle',
        runtime: {
          model: 'Alpha Free',
          mode: 'Build',
          currentModelId: 'model-1',
          currentModeId: 'build',
          modelConfigId: 'model',
          modeConfigId: 'mode',
          modelOptions: manyModels,
          modeOptions: [
            { value: 'build', label: 'Build' },
            { value: 'plan', label: 'Plan' },
          ],
        },
      },
    }

    const baseProps = {
      sessionId: 'custom-live-acp-1',
      cwd: '/workspace/dsh-fleet',
      matched: liveBinding,
      dismiss: () => dismissed.push(true),
      onSetAcpConfig: async (sid, payload) => {
        configCalls.push({ sid, payload })
        return nextConfigResult
      },
      onSelectNativeDsh: (cwd) => nativeDshStarts.push(cwd),
      apiClient: { acp: { listAcp: async () => ({ ok: true, presets: [] }) } },
    }

    const tree = harness.render(FleetModelEngineOptions, baseProps)
    // V22: bespoke 当前 ACP 运行配置 box & inline model search are removed in favor of official ModelSelect + model-directory-bridge.
    assert.equal(collectNodes(tree, (n) => n.props?.['data-fleet-acp-runtime-section'] === 'true').length, 0)
    assert.equal(collectNodes(tree, (n) => n.type === 'input').length, 0)
    const trigger = collectNodes(tree, (n) => n.type === 'button' && n.props?.['data-fleet-engine-trigger'] === 'true')[0]
    assert.ok(trigger, 'V22 single 34px 运行引擎 trigger row must render')
    trigger.props.onClick?.({ stopPropagation() {}, preventDefault() {} })
    const openTree = harness.render(FleetModelEngineOptions, baseProps)

    // Click DSH 原生 -> invokes onSelectNativeDsh with cwd
    const dshRow = collectNodes(openTree, (n) => n.type === 'button' && n.props?.['data-fleet-menu-item'] === 'dsh')[0]
    assert.ok(dshRow)
    dshRow.props.onClick()
    assert.deepEqual(plain(nativeDshStarts), ['/workspace/dsh-fleet'])

    harness.unmount()
  })

  it('FleetModelEngineOptions removes Herdr group, supports handoff context switching and DSH 原生 switching', async () => {
    const harness1 = createHookHarness()
    const { plugin: mod1 } = loadBundle(modelSlotBundleCode, harness1.seeds, {
      fileName: 'v17-model-chips-1.js',
      document: createFakeDoc(),
    })

    const switches = []
    const nativeStarts = []
    const props1 = {
      sessionId: 'fleet-acp-demo-1',
      cwd: '/workspace/alpha',
      dismiss: () => {},
      reportFailure: () => {},
      onOpenedSession: () => {},
      onSelectNativeDsh: (cwd) => nativeStarts.push(cwd),
      apiClient: {
        acp: {
          listAcp: async () => ({
            ok: true,
            presets: [{ id: 'claude-acp', name: 'Claude Code (ACP)', kind: 'claude', available: true }],
          }),
        },
      },
      spawnSession: async () => ({ ok: true, sessionId: 'fleet-acp-new-1' }),
      switchEngine: async (payload) => {
        switches.push(payload)
        return { ok: true, sessionId: 'fleet-acp-handoff-1' }
      },
    }

    harness1.render(mod1.FleetModelEngineOptions, props1)
    await flushMicrotasks()
    const tree1 = harness1.render(mod1.FleetModelEngineOptions, props1)
    const trigger1 = collectNodes(tree1, (n) => n.type === 'button' && n.props?.['data-fleet-engine-trigger'] === 'true')[0]
    trigger1.props.onClick?.({ stopPropagation() {}, preventDefault() {} })
    const openTree1 = harness1.render(mod1.FleetModelEngineOptions, props1)
    const herdrItems = collectNodes(openTree1, (n) => n.type === 'button' && String(n.props?.['data-fleet-menu-item'] || '').startsWith('herdr:'))
    assert.equal(herdrItems.length, 0, 'V25 removes Herdr 终端 items from engine submenu')

    const handoffItems = collectNodes(openTree1, (n) => n.type === 'button' && String(n.props?.['data-fleet-menu-item'] || '').startsWith('handoff:'))
    assert.equal(handoffItems.length, 1)
    handoffItems[0].props.onClick({ stopPropagation() {}, preventDefault() {} })
    await flushMicrotasks()
    assert.equal(switches[0].engine, 'acp')
    assert.equal(switches[0].mode, 'handoff')
    assert.equal(switches[0].cwd, '/workspace/alpha')

    // Re-open menu and click DSH 原生 on a bridged session -> calls onSelectNativeDsh(cwd)
    trigger1.props.onClick?.({ stopPropagation() {}, preventDefault() {} })
    const openTree2 = harness1.render(mod1.FleetModelEngineOptions, props1)
    const dshBtn = collectNodes(openTree2, (n) => n.type === 'button' && n.props?.['data-fleet-menu-item'] === 'dsh')[0]
    dshBtn.props.onClick()
    assert.deepEqual(plain(nativeStarts), ['/workspace/alpha'])
    harness1.unmount()
  })

  it('SessionSurface hides invalid 真终端 tab for ACP sessions, normalizes terminal -> transcript, and renders runtime badge', () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(surfaceBundleCode, harness.seeds, {
      fileName: 'v17-session-surface.js',
      document: createFakeDoc(),
    })
    const { SessionSurface, isAcpSurfacePane } = plugin

    assert.equal(isAcpSurfacePane({ id: 'acp:opencode-1' }), true)
    assert.equal(isAcpSurfacePane({ id: 'p1', engine: 'acp' }), true)
    assert.equal(isAcpSurfacePane({ id: 'w1:p2', source: 'herdr' }), false)

    // ACP pane with activeTab='terminal' -> hides 真终端 tab, normalizes to transcript, renders runtime badge
    const acpTree = harness.render(SessionSurface, {
      pane: {
        id: 'acp:gemini-1',
        source: 'acp',
        agent: { kind: 'gemini', session: { source: 'acp' } },
        runtime: { model: 'Gemini 2.5 Pro', mode: 'Plan' },
      },
      activeTab: 'terminal',
      renderTranscript: () => ({ type: 'div', props: { 'data-transcript-marker': 'yes' } }),
    })
    const acpTabs = collectNodes(acpTree, (n) => n.type === 'button' && n.props?.role === 'tab')
    assert.deepEqual(acpTabs.map((t) => extractText(t).trim()), ['对话', 'Diff'])
    assert.equal(acpTabs[0].props['aria-selected'], true, 'terminal tab must normalize to transcript for ACP')
    const badge = collectNodes(acpTree, (n) => n.props?.['data-session-runtime-badge'] === 'true')[0]
    assert.ok(badge)
    assert.equal(extractText(badge), 'Gemini 2.5 Pro · Plan')
    assert.equal(collectNodes(acpTree, (n) => n.props?.className === 'fl-session-surface-terminal').length, 0)

    // Herdr pane still shows 真终端 tab
    const herdrHarness = createHookHarness()
    const { plugin: herdrPlugin } = loadBundle(surfaceBundleCode, herdrHarness.seeds, {
      fileName: 'v17-session-surface-herdr.js',
      document: createFakeDoc(),
    })
    const herdrTree = herdrPlugin.SessionSurface({
      pane: { id: 'w1:p1', source: 'herdr', agent: { kind: 'codex' } },
      activeTab: 'transcript',
    })
    const herdrTabs = collectNodes(herdrTree, (n) => n.type === 'button' && n.props?.role === 'tab')
    assert.equal(herdrTabs.length, 3)
    assert.ok(herdrTabs.some((t) => extractText(t).includes('真终端')))
    harness.unmount()
  })

  it('src/main.js wires native DSH starter via uiWorkspace.startSession and improves resolveSessionCwd on New Chat', () => {
    const harness = createHookHarness()
    const registeredSlots = new Map()
    const startedWsIds = []
    const blockedWorkspace = ['', 'Users', 'alice', 'workspace'].join('/')
    const oldRepo = `${blockedWorkspace}/old-repo`
    const alphaRepo = `${blockedWorkspace}/alpha`
    const betaRepo = `${blockedWorkspace}/beta`

    const mockServices = {
      layout: { getSelectedPanel: () => null, selectPanel: () => {} },
      sessions: {
        refresh: async () => {},
        binding: () => null,
        list: {
          subscribe: () => () => {},
          getSnapshot: () => ({
            ids: ['stale-blocked', 'stale-old'],
            byId: {
              'stale-blocked': { id: 'stale-blocked', cwd: blockedWorkspace, retainedBy: { main: 1 }, updatedAt: 999 },
              'stale-old': { id: 'stale-old', cwd: oldRepo, updatedAt: 500 },
            },
          }),
        },
        sessionStatus: { subscribe: () => () => {}, getSnapshot: () => new Map() },
      },
      uiWorkspace: {
        openSession: () => {},
        startSession: (wsId) => startedWsIds.push(wsId ?? null),
        getSelectedWorkspaceId: () => 'ws-beta',
      },
      uiConversation: { binding: () => ({ activate: () => {} }) },
      workspaces: {
        list: {
          getSnapshot: () => ({
            selectedId: 'ws-beta',
            items: [
              { id: 'ws-blocked', path: blockedWorkspace, sessionIds: [] },
              { id: 'ws-alpha', path: alphaRepo, sessionIds: [] },
              { id: 'ws-beta', path: betaRepo, sessionIds: [] },
            ],
          }),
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
      conversation: { open: () => {} },
      locale: { resolveText: () => '' },
    }

    const { plugin } = loadBundle(mainBundleCode, harness.seeds, {
      fileName: 'v17-main-runtime.js',
      document: createFakeDoc(),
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

    // 1. On New Chat (empty sessionId), prefers active workspace ws-beta over stale-old and skips blocked home container
    const modelOptionsSlot = registeredSlots.get('conversation.input.model.options:fleet-model-engine-options')
    assert.ok(modelOptionsSlot)
    assert.equal(modelOptionsSlot.def.inject('').cwd, betaRepo)

    // 2. Model options passes onSelectNativeDsh -> calls uiWorkspace.startSession(matchedWs.id) or fallback ()
    const el = modelOptionsSlot.comp({ sessionId: 'fleet-acp-1', cwd: alphaRepo })
    el.props.onSelectNativeDsh(alphaRepo)
    el.props.onSelectNativeDsh(`${alphaRepo}/subdir`)
    el.props.onSelectNativeDsh('/unmatched/path')
    assert.deepEqual(startedWsIds, ['ws-alpha', 'ws-alpha', null])
  })

  it('WorkspaceSyncSection fixes cleanup counts (removedCount/archivedCount + array lengths, never Number(arr))', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(syncBundleCode, harness.seeds, {
      fileName: 'v17-workspace-sync-cleanup.js',
      document: createFakeDoc(),
    })
    const { WorkspaceSyncSection, extractCleanupCounts } = plugin

    // Pure count parsing across all backend shapes
    assert.deepEqual(
      plain(extractCleanupCounts({ removedCount: 4, removedWorkspaces: ['/a', '/b', '/c', '/d'], archivedCount: 6, archivedSessions: ['1', '2', '3', '4', '5', '6'] })),
      { deletedWorkspaces: 4, archivedSessions: 6 },
    )
    assert.deepEqual(
      plain(extractCleanupCounts({ removedWorkspaces: ['/only-arr-1', '/only-arr-2'], archivedSessions: ['s1', 's2', 's3'] })),
      { deletedWorkspaces: 2, archivedSessions: 3 },
    )
    assert.deepEqual(
      plain(extractCleanupCounts({ deletedWorkspaces: 5, cleanedSessions: 9 })),
      { deletedWorkspaces: 5, archivedSessions: 9 },
    )

    // Component displays accurate counts for array-carrying backend response
    const props = {
      prefs: null,
      api: {},
      onCleanup: async () => ({
        ok: true,
        removedCount: 3,
        removedWorkspaces: ['/ws/1', '/ws/2', '/ws/3'],
        archivedCount: 7,
        archivedSessions: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
      }),
    }
    const tree1 = harness.render(WorkspaceSyncSection, props)
    // V26: click opens the dry-run preview, the explicit confirm button performs the cleanup.
    collectNodes(tree1, (n) => n.type === 'button' && n.props?.['data-workspace-sync-cleanup'] === 'true')[0].props.onClick()
    await flushMicrotasks()
    const treePreview = harness.render(WorkspaceSyncSection, props)
    collectNodes(treePreview, (n) => n.type === 'button' && n.props?.['data-workspace-sync-cleanup-confirm'] === 'true')[0].props.onClick()
    await flushMicrotasks()
    const tree2 = harness.render(WorkspaceSyncSection, props)
    const resultNode = collectNodes(tree2, (n) => n.props?.['data-workspace-sync-cleanup-result'] === 'true')[0]
    assert.ok(resultNode)
    assert.equal(extractText(resultNode), '已清理 3 个空工作区，归档 7 个失效会话')
    harness.unmount()
  })

  it('AcpSection lists only running ACP sessions (查看会话 + 停止, no 恢复会话 wall) with runtime chips; history lives in one card', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(acpBundleCode, harness.seeds, {
      fileName: 'v17-acp-stop-ui.js',
      document: createFakeDoc(),
    })
    const { AcpSection } = plugin

    const disconnectCalls = []
    let refreshCount = 0
    let disconnectResult = { ok: true, disconnected: true }

    const props = {
      enabled: true,
      sessions: [
        {
          id: 'acp:live-opencode',
          title: 'OpenCode Live',
          cwd: '/workspace/dsh-fleet',
          running: true,
          status: 'idle',
          frameCount: 12,
          turnCount: 2,
          runtime: { model: 'GPT-5 Codex', mode: 'Build' },
        },
        {
          id: 'acp:stopped-gemini',
          title: 'Gemini Stopped',
          cwd: '/workspace/dsh-fleet',
          running: false,
          status: 'stopped',
          frameCount: 8,
          runtime: { model: 'Gemini 2.5 Pro' },
        },
      ],
      api: {
        acp: {
          disconnectAcp: async (sid) => {
            disconnectCalls.push(sid)
            return disconnectResult
          },
          resumeAcpSession: async () => ({ ok: true }),
        },
      },
      onRefresh: () => { refreshCount += 1 },
    }

    const tree1 = harness.render(AcpSection, props)
    const runningRow = collectNodes(tree1, (n) => n.props?.['data-acp-session-id'] === 'acp:live-opencode')[0]
    const stoppedRow = collectNodes(tree1, (n) => n.props?.['data-acp-session-id'] === 'acp:stopped-gemini')[0]
    assert.ok(runningRow)
    // V26: stopped sessions are history, not a wall of 恢复会话 buttons: they are reachable from the shared import picker.
    assert.equal(stoppedRow, undefined, 'stopped ACP sessions must not render as resume rows')
    assert.equal(extractText(tree1).includes('恢复会话'), false)
    assert.equal(collectNodes(tree1, (n) => Boolean(n.props?.['data-acp-resume-btn'])).length, 0)
    const historyCard = collectNodes(tree1, (n) => n.props?.['data-acp-history-card'] === 'true')[0]
    assert.ok(historyCard, 'one compact 历史对话 card replaces the duplicate list')
    assert.ok(extractText(historyCard).includes('历史对话'))
    const pickerBtns = collectNodes(tree1, (n) => n.type === 'button' && n.props?.['data-acp-open-history-picker'] === 'true')
    assert.equal(pickerBtns.length, 1, 'exactly one entry to the shared picker')
    assert.equal(pickerBtns[0].props.className, 'connections-primary', 'the picker entry is the one primary button')
    assert.ok(extractText(pickerBtns[0]).includes('导入历史对话…'))
    assert.equal(collectNodes(tree1, (n) => n.type === 'button' && n.props?.className === 'connections-primary').length, 1, 'at most one primary button in the section')
    assert.equal(extractText(tree1).includes('confirm: true'), false, 'internal protocol flags must not be user-facing copy')

    // Running row: 查看会话 + 停止 + runtime chip, NO 恢复会话!
    const runningText = extractText(runningRow)
    assert.ok(runningText.includes('查看会话'))
    assert.ok(runningText.includes('停止'))
    assert.equal(runningText.includes('恢复会话'), false, 'running ACP session must NOT show 恢复会话')
    assert.equal(runningText.includes('帧'), false, 'internal frame counts are not user-facing')
    const runtimeChip = collectNodes(runningRow, (n) => n.props?.['data-acp-runtime-chip'] === 'true')[0]
    assert.ok(runtimeChip)
    assert.equal(extractText(runtimeChip), 'GPT-5 Codex · Build')

    // Click 停止 -> calls disconnectAcp + onRefresh
    const stopBtn = collectNodes(runningRow, (n) => n.type === 'button' && n.props?.['data-acp-stop-btn'] === 'acp:live-opencode')[0]
    assert.ok(stopBtn)
    stopBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(disconnectCalls, ['acp:live-opencode'])
    assert.equal(refreshCount, 1)

    // Stop failure renders role="alert" banner
    disconnectResult = { ok: false, reason: 'policy-denied', message: '只读策略禁止停止会话' }
    const treeBeforeFail = harness.render(AcpSection, props)
    collectNodes(treeBeforeFail, (n) => n.type === 'button' && n.props?.['data-acp-stop-btn'] === 'acp:live-opencode')[0].props.onClick()
    await flushMicrotasks()
    const treeAfterFail = harness.render(AcpSection, props)
    const alertNode = collectNodes(treeAfterFail, (n) => n.props?.role === 'alert')[0]
    assert.ok(alertNode)
    assert.ok(extractText(alertNode).includes('只读策略禁止停止会话'))
    harness.unmount()
  })

  it('enforces zero bridge polling, CSS 13-file <= 198,000 B budget, and all hard rules', () => {
    const bridgeSrc = readSource('src/bridge/native-chat-bridge.jsx')
    assert.doesNotMatch(bridgeSrc, /useBridgeData|FleetNativeComposer|setInterval/u, 'V25 native-chat-bridge must have zero polling and zero duplicate composer')
    assert.match(bridgeSrc, /AcpInlineAlert/u)
    assert.doesNotMatch(bridgeSrc, /FleetHerdrTerminalView/u)

    const stylesDir = path.join(ROOT, 'src/ui/styles')
    const cssFiles = readdirSync(stylesDir).filter((f) => f.endsWith('.css')).sort()
    assert.equal(cssFiles.length, 13, `expected 13 CSS files, got ${cssFiles.length}`)
    let totalCssBytes = 0
    for (const file of cssFiles) {
      const full = path.join(stylesDir, file)
      totalCssBytes += statSync(full).size
      const text = readFileSync(full, 'utf8')
      assert.doesNotMatch(text, /backdrop-filter/i, `${file}: zero backdrop-filter`)
      if (file !== '00-tokens.css') {
        assert.equal(text.includes('--dsw-'), false, `${file}: zero --dsw-* outside 00-tokens.css`)
      }
    }
    assert.ok(totalCssBytes <= 198_000, `total CSS (${totalCssBytes} B) must stay <= 198,000 B`)

    const ownedFiles = [
      'src/bridge/fleet-bridge-store.js',
      'src/bridge/native-chat-bridge.jsx',
      'src/bridge/model-engine-options.jsx',
      'src/fleet/session-surface.jsx',
      'src/main.js',
      'src/features/connections/sections/workspace-sync/index.jsx',
      'src/features/connections/sections/acp/index.jsx',
      'src/features/connections/connections-view.jsx',
      'src/ui/styles/12d-composer.css',
    ]
    const emojiRe = /[\u{1F000}-\u{1FAFF}]/u
    for (const rel of ownedFiles) {
      const text = readSource(rel)
      assert.deepEqual(scanText(text), [], `${rel}: hard-rules violation`)
      assert.doesNotMatch(text, /backdrop-?filter|backdropFilter/iu, `${rel}: zero backdrop-filter`)
      assert.doesNotMatch(text, /<select\b/iu, `${rel}: zero native <select>`)
      assert.doesNotMatch(text, emojiRe, `${rel}: zero UI emoji`)
      if (rel !== 'src/main.js') {
        assert.equal(text.includes('--dsw-'), false, `${rel}: zero --dsw-*`)
      }
    }
  })
})
