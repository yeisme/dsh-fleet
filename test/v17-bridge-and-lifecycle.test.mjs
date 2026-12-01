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

  it('FleetNativeComposer preserves draft & displays inline error on send failure, and renders unified BridgeRuntimeSelector', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(bridgeBundleCode, harness.seeds, {
      fileName: 'v17-composer-runtime.js',
      document: createFakeDoc(),
    })
    const { FleetNativeComposer } = plugin

    const sendCalls = []
    const configCalls = []
    const nativeDshStarts = []
    let nextSendResult = { ok: false, reason: 'pane-offline', message: '底层 ACP 进程已断开' }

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
      matched: liveBinding,
      onSendPrompt: async (sid, text) => {
        sendCalls.push({ sid, text })
        return nextSendResult
      },
      onSetAcpConfig: async (sid, payload) => {
        configCalls.push({ sid, payload })
        return { ok: true }
      },
      onStartNativeDsh: (cwd) => nativeDshStarts.push(cwd),
      apiClient: { acp: { listAcp: async () => ({ ok: true, presets: [] }) } },
    }

    // 1. Type draft and fail send -> draft MUST stay intact & inline error alert MUST appear
    const tree1 = harness.render(FleetNativeComposer, baseProps)
    const textarea1 = collectNodes(tree1, (n) => n.type === 'textarea')[0]
    textarea1.props.onChange({ target: { value: '请帮我检查 bug', selectionStart: 9 } })

    const tree2 = harness.render(FleetNativeComposer, baseProps)
    const sendBtn = collectNodes(tree2, (n) => n.type === 'button' && extractText(n).includes('发送'))[0]
    assert.ok(sendBtn)
    sendBtn.props.onClick()
    await flushMicrotasks()

    const treeAfterFail = harness.render(FleetNativeComposer, baseProps)
    const textareaAfterFail = collectNodes(treeAfterFail, (n) => n.type === 'textarea')[0]
    assert.equal(textareaAfterFail.props.value, '请帮我检查 bug', 'draft must be preserved on send failure')
    const errorBar = collectNodes(treeAfterFail, (n) => n.props?.['data-fleet-send-error'] === 'true')[0]
    assert.ok(errorBar, 'inline send error alert must render on failure')
    assert.equal(errorBar.props.role, 'alert')
    assert.ok(extractText(errorBar).includes('底层 ACP 进程已断开'))

    // 2. Retry and succeed -> draft clears & error disappears
    nextSendResult = { ok: true }
    const retrySendBtn = collectNodes(treeAfterFail, (n) => n.type === 'button' && extractText(n).includes('发送'))[0]
    retrySendBtn.props.onClick()
    await flushMicrotasks()

    const treeAfterOk = harness.render(FleetNativeComposer, baseProps)
    assert.equal(collectNodes(treeAfterOk, (n) => n.type === 'textarea')[0].props.value, '')
    assert.equal(collectNodes(treeAfterOk, (n) => n.props?.['data-fleet-send-error'] === 'true').length, 0)
    assert.equal(sendCalls.length, 2)

    // 3. Open BridgeRuntimeSelector trigger -> shows current model + mode badge + menu
    const trigger = collectNodes(treeAfterOk, (n) => n.type === 'button' && n.props?.['data-fleet-runtime-trigger'] === 'true')[0]
    assert.ok(trigger, 'BridgeRuntimeSelector trigger must render in bottom toolbar')
    assert.match(trigger.props.className, /dsh-fleet-bridge-runtime-btn/)
    assert.ok(extractText(trigger).includes('Alpha Free'))
    assert.ok(extractText(trigger).includes('Build'))

    trigger.props.onClick()
    const treeMenu = harness.render(FleetNativeComposer, baseProps)
    const menu = collectNodes(treeMenu, (n) => n.props?.['data-fleet-runtime-menu'] === 'true')[0]
    assert.ok(menu, 'runtime menu popover must open on trigger click')
    assert.match(menu.props.className, /dsh-fleet-bridge-runtime-menu/)

    // Mode pill click -> calls setAcpConfig with { configId: 'mode', value: 'plan' }
    const planPill = collectNodes(menu, (n) => n.type === 'button' && n.props?.['data-fleet-acp-mode'] === 'plan')[0]
    assert.ok(planPill)
    planPill.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(plain(configCalls[0]), { sid: 'custom-live-acp-1', payload: { configId: 'mode', value: 'plan' } })

    // > 8 models shows filter input & grouped headers
    const searchInput = collectNodes(menu, (n) => n.type === 'input' && n.props?.placeholder === '筛选模型…')[0]
    assert.ok(searchInput, 'filter input must render when modelOptions.length > 8')
    assert.ok(extractText(menu).includes('Fast'))
    assert.ok(extractText(menu).includes('Pro'))

    // Filter to Model 9
    searchInput.props.onChange({ target: { value: 'Model 9' } })
    const treeFiltered = harness.render(FleetNativeComposer, baseProps)
    const modelButtons = collectNodes(treeFiltered, (n) => n.type === 'button' && Boolean(n.props?.['data-fleet-acp-model']))
    assert.equal(modelButtons.length, 1)
    assert.equal(modelButtons[0].props['data-fleet-acp-model'], 'model-9')

    // Click model -> calls setAcpConfig with { configId: 'model', value: 'model-9' }
    modelButtons[0].props.onClick()
    await flushMicrotasks()
    assert.deepEqual(plain(configCalls[1]), { sid: 'custom-live-acp-1', payload: { configId: 'model', value: 'model-9' } })

    // Re-open menu and click embedded DSH 原生 -> invokes onStartNativeDsh with cwd!
    const treeReopen = harness.render(FleetNativeComposer, baseProps)
    collectNodes(treeReopen, (n) => n.props?.['data-fleet-runtime-trigger'] === 'true')[0].props.onClick()
    const treeMenu2 = harness.render(FleetNativeComposer, baseProps)
    const dshRow = collectNodes(treeMenu2, (n) => n.type === 'button' && n.props?.['data-fleet-engine'] === 'dsh')[0]
    assert.ok(dshRow, 'embedded FleetModelEngineOptions must include DSH 原生')
    dshRow.props.onClick()
    assert.deepEqual(plain(nativeDshStarts), ['/workspace/dsh-fleet'])

    harness.unmount()
  })

  it('FleetModelEngineOptions supports Herdr Claude/Codex/AGY quick chips with localStorage persistence and DSH 原生 switching', async () => {
    const storeMap = new Map()
    const mockLocalStorage = {
      getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
      setItem: (k, v) => storeMap.set(k, String(v)),
      removeItem: (k) => storeMap.delete(k),
    }

    const harness1 = createHookHarness()
    const { plugin: mod1 } = loadBundle(modelSlotBundleCode, harness1.seeds, {
      fileName: 'v17-model-chips-1.js',
      document: createFakeDoc(),
      extraSandbox: { localStorage: mockLocalStorage },
    })

    const spawns = []
    const nativeStarts = []
    let stopPropCalled = 0
    const props1 = {
      sessionId: 'fleet-acp-demo-1',
      cwd: '/workspace/alpha',
      dismiss: () => {},
      reportFailure: () => {},
      onOpenedSession: () => {},
      onSelectNativeDsh: (cwd) => nativeStarts.push(cwd),
      apiClient: { acp: { listAcp: async () => ({ ok: true, presets: [] }) } },
      spawnSession: async (payload) => {
        spawns.push(payload)
        return { ok: true, sessionId: 'fleet-herdr-1' }
      },
    }

    const tree1 = harness1.render(mod1.FleetModelEngineOptions, props1)
    const chips = collectNodes(tree1, (n) => Boolean(n.props?.['data-fleet-herdr-agent']))
    assert.deepEqual(chips.map((c) => c.props['data-fleet-herdr-agent']), ['claude', 'codex', 'agy'])

    // Click Claude chip -> stops propagation, persists localStorage, immediately spawns with agentKind: 'claude'
    chips[0].props.onClick({ stopPropagation: () => { stopPropCalled += 1 }, preventDefault: () => {} })
    await flushMicrotasks()
    assert.equal(stopPropCalled, 1)
    assert.equal(storeMap.get('dsh-fleet:herdr-agent-kind'), 'claude')
    assert.deepEqual(plain(spawns[0]), { engine: 'herdr', agentKind: 'claude', cwd: '/workspace/alpha' })

    // Clicking DSH 原生 on a bridged session calls onSelectNativeDsh(cwd)
    const dshBtn = collectNodes(tree1, (n) => n.type === 'button' && n.props?.['data-fleet-engine'] === 'dsh')[0]
    dshBtn.props.onClick()
    assert.deepEqual(plain(nativeStarts), ['/workspace/alpha'])
    harness1.unmount()

    // Fresh mount restores 'claude' from localStorage -> clicking main Herdr row launches with agentKind: 'claude'
    const harness2 = createHookHarness()
    const { plugin: mod2 } = loadBundle(modelSlotBundleCode, harness2.seeds, {
      fileName: 'v17-model-chips-2.js',
      document: createFakeDoc(),
      extraSandbox: { localStorage: mockLocalStorage },
    })
    const tree2 = harness2.render(mod2.FleetModelEngineOptions, { ...props1, sessionId: 'dsh-native-1' })
    const herdrRow = collectNodes(tree2, (n) => n.type === 'button' && n.props?.['data-fleet-engine'] === 'herdr')[0]
    herdrRow.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(plain(spawns[1]), { engine: 'herdr', agentKind: 'claude', cwd: '/workspace/alpha' })
    harness2.unmount()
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
    collectNodes(tree1, (n) => n.type === 'button' && n.props?.['data-workspace-sync-cleanup'] === 'true')[0].props.onClick()
    await flushMicrotasks()
    const tree2 = harness.render(WorkspaceSyncSection, props)
    const resultNode = collectNodes(tree2, (n) => n.props?.['data-workspace-sync-cleanup-result'] === 'true')[0]
    assert.ok(resultNode)
    assert.equal(extractText(resultNode), '已清理 3 个空工作区，归档 7 个失效会话')
    harness.unmount()
  })

  it('AcpSection renders 查看会话 + 停止 (not 恢复会话) for running ACP, 恢复会话 for stopped ACP, and runtime chips', async () => {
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
    assert.ok(stoppedRow)

    // Running row: 查看会话 + 停止 + runtime chip, NO 恢复会话!
    const runningText = extractText(runningRow)
    assert.ok(runningText.includes('查看会话'))
    assert.ok(runningText.includes('停止'))
    assert.equal(runningText.includes('恢复会话'), false, 'running ACP session must NOT show 恢复会话')
    const runtimeChip = collectNodes(runningRow, (n) => n.props?.['data-acp-runtime-chip'] === 'true')[0]
    assert.ok(runtimeChip)
    assert.equal(extractText(runtimeChip), 'GPT-5 Codex · Build')

    // Stopped row: 恢复会话, NO 停止!
    const stoppedText = extractText(stoppedRow)
    assert.ok(stoppedText.includes('恢复会话'))
    assert.equal(collectNodes(stoppedRow, (n) => Boolean(n.props?.['data-acp-stop-btn'])).length, 0)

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

  it('enforces SSE coalesced streaming, CSS 13-file <= 198,000 B budget, and all V17 hard rules', () => {
    const bridgeSrc = readSource('src/bridge/native-chat-bridge.jsx')
    assert.match(bridgeSrc, /queuedForceRef/u, 'useBridgeData must coalesce SSE revision bumps with queuedForceRef')
    assert.match(bridgeSrc, /binding\?\.engine !== 'acp'/u, 'useBridgeData must skip getBridgeScreen for ACP')
    assert.match(bridgeSrc, /\?\s*2500\s*:\s*6000\b/u, 'fallback poll intervals must be 2500ms / 6000ms')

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
