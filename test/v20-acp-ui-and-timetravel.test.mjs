import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { lintVisibleCopy } from '../scripts/taste-gate.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { scanText } from './helpers/hard-rules.mjs'

const plain = (value) => JSON.parse(JSON.stringify(value))

const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

function createFakeDoc() {
  return {
    head: { appendChild: (el) => el },
    body: { appendChild: (el) => el },
    documentElement: {
      clientWidth: 1280,
      clientHeight: 800,
      setAttribute() {},
      getAttribute: () => '',
      classList: { contains: () => false, toggle() {} },
    },
    createElement: (tag) => ({
      tagName: tag,
      dataset: {},
      style: {},
      isConnected: true,
      classList: { contains: () => false, toggle() {} },
      setAttribute() {},
      removeAttribute() {},
      appendChild() {},
      remove() {},
      textContent: '',
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
  }
}

function createHookHarness() {
  const buckets = new Map()
  let activeBucket = null
  let pendingEffects = []

  function getBucket(pathKey) {
    let b = buckets.get(pathKey)
    if (!b) {
      b = { states: [], refs: [], effects: [], cleanups: [], stateIdx: 0, refIdx: 0, effectIdx: 0 }
      buckets.set(pathKey, b)
    }
    return b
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
    memo: (comp) => comp,
    forwardRef: (fn) => (props) => fn(props || {}, null),
    createContext: (val) => ({ Provider: ({ children }) => children, _val: val }),
    useContext: (ctx) => ctx?._val,
    Component: class Component { constructor(p) { this.props = p } },
    useState(initial) {
      const b = activeBucket
      const idx = b.stateIdx++
      if (!(idx in b.states)) b.states[idx] = typeof initial === 'function' ? initial() : initial
      const setState = (next) => {
        b.states[idx] = typeof next === 'function' ? next(b.states[idx]) : next
      }
      return [b.states[idx], setState]
    },
    useRef(initial) {
      const b = activeBucket
      const idx = b.refIdx++
      if (!(idx in b.refs)) b.refs[idx] = { current: initial }
      return b.refs[idx]
    },
    useEffect(fn, deps) {
      const b = activeBucket
      const idx = b.effectIdx++
      const prev = b.effects[idx]
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]))
      b.effects[idx] = { fn, deps }
      if (changed) pendingEffects.push({ b, idx, fn })
    },
    useLayoutEffect(fn, deps) { return this.useEffect(fn, deps) },
    useSyncExternalStore(_sub, getSnap) { return getSnap() },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
  }

  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  const seeds = {
    ...Object.fromEntries(SEEDS.map((spec) => [spec, {}])),
    react: React,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment },
    'react-dom': { createPortal: (node) => ({ type: '__Portal__', props: { children: node } }) },
    '@tanstack/react-virtual': { useVirtualizer: () => ({}) },
  }

  function renderElement(node, depth = 0, pathKey = 'root') {
    if (depth > 35 || node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) {
      return node
        .map((n, i) => renderElement(n, depth + 1, `${pathKey}[${n?.key ?? i}]`))
        .filter((v) => v !== null)
    }
    if (typeof node === 'object') {
      if (node.type === Fragment) return renderElement(node.props?.children, depth + 1, `${pathKey}.F`)
      if (typeof node.type === 'function') {
        const compKey = `${pathKey}/${node.type.name || 'Comp'}${node.key != null ? `:${node.key}` : ''}`
        const prevBucket = activeBucket
        const b = getBucket(compKey)
        b.stateIdx = 0
        b.refIdx = 0
        b.effectIdx = 0
        activeBucket = b
        let out
        try {
          out = node.type(node.props || {})
        } finally {
          activeBucket = prevBucket
        }
        return renderElement(out, depth + 1, compKey)
      }
      const props = node.props ? { ...node.props } : {}
      if ('children' in props) props.children = renderElement(props.children, depth + 1, `${pathKey}.${String(node.type)}`)
      return { type: node.type, props }
    }
    return null
  }

  function render(Component, props) {
    pendingEffects = []
    const tree = renderElement({ type: Component, props }, 0, 'root')
    const toRun = pendingEffects
    pendingEffects = []
    for (const item of toRun) {
      if (typeof item.b.cleanups[item.idx] === 'function') item.b.cleanups[item.idx]()
      const cleanup = item.fn()
      item.b.cleanups[item.idx] = typeof cleanup === 'function' ? cleanup : null
    }
    return tree
  }

  function unmount() {
    for (const b of buckets.values()) {
      for (let i = 0; i < b.cleanups.length; i += 1) {
        if (typeof b.cleanups[i] === 'function') b.cleanups[i]()
        b.cleanups[i] = null
      }
    }
  }

  return { seeds, render, unmount }
}

function loadBundle(code, seeds, { fileName = 'v20-bundle.js', document = createFakeDoc(), extraSandbox = {} } = {}) {
  let handoff
  const sandbox = {
    window: {
      __ModuleLoader__: { load: (h) => { handoff = h } },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
    setTimeout: () => 0,
    clearTimeout() {},
    document,
    ...extraSandbox,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  new vm.Script(code, { filename: fileName }).runInContext(sandbox)
  if (handoff === undefined) throw new Error('bundle never called window.__ModuleLoader__.load')
  const hostRequire = (spec) => {
    if (Object.hasOwn(seeds, spec)) return seeds[spec]
    throw new Error(`require("${spec}") missed module table`)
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

describe('V20 ACP v2 Dock, ModelSelect Speed, ACP Auth, TrajectoryCompare & Monitor', { skip: !hasBun && 'bun is not installed' }, () => {
  let bridgeCode
  let modelCode
  let acpSectionCode
  let compareCode
  let waterfallCode
  let monitorCode

  before(() => {
    const compile = (rel) => {
      const res = build(['--entry', path.join(ROOT, rel), '--no-legacy'])
      assert.equal(res.status, 0, `${rel} bundle failed:\n${res.stderr}`)
      return res.code
    }
    bridgeCode = compile('src/bridge/native-chat-bridge.jsx')
    modelCode = compile('src/bridge/model-engine-options.jsx')
    acpSectionCode = compile('src/features/connections/sections/acp/index.jsx')
    compareCode = compile('src/features/teams/trajectory-compare.jsx')
    waterfallCode = compile('src/features/teams/team-waterfall.jsx')
    monitorCode = compile('src/fleet/monitor-view.jsx')
  })

  it('FleetBridgeInputDock supports speed pill, / commands popover, plan checklist, elicitation Q&A, auth login & quick checkpoint', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(bridgeCode, harness.seeds, { fileName: 'v20-dock.js' })
    const { FleetBridgeInputDock } = plugin

    const calls = { speed: [], elicit: [], auth: [], checkpoint: [], inserted: [] }
    const mockTransport = {
      setAcpSessionConfig: async (id, opts) => { calls.speed.push({ id, opts }); return { ok: true } },
      respondAcpElicitation: async (id, body) => { calls.elicit.push({ id, body }); return { ok: true } },
      authenticateAcpSession: async (id, body) => { calls.auth.push({ id, body }); return { ok: true, authenticated: true } },
      createCheckpoint: async (body) => { calls.checkpoint.push(body); return { ok: true, checkpoint: { id: 'cp-1' } } },
    }

    const baseProps = {
      sessionId: 'fleet-acp-codex-v20',
      transport: mockTransport,
      inputActions: { insertText: (txt) => calls.inserted.push(txt) },
      matched: {
        sessionId: 'fleet-acp-codex-v20',
        paneId: 'acp:codex-v20',
        engine: 'acp',
        agentKind: 'codex',
        branch: 'feat/v20',
        cwd: '/repo/demo',
        status: 'blocked',
        bridgeState: 'live',
        pane: {
          id: 'acp:codex-v20',
          status: 'blocked',
          cwd: '/repo/demo',
          authRequired: true,
          authMethods: [{ id: 'chatgpt', name: 'ChatGPT Login' }],
          availableCommands: [
            { name: 'review', description: '代码审校当前变更' },
            { name: 'compact', description: '压缩会话上下文' },
          ],
          plan: {
            entries: [
              { id: 'p1', title: '梳理 ACP v2 协议字段', status: 'completed' },
              { id: 'p2', title: '实现交互 Dock 控件', status: 'in_progress' },
              { id: 'p3', title: '运行完整验证测试', status: 'pending' },
            ],
          },
          pendingElicitation: {
            requestId: 'el-42',
            title: '确认部署目标环境',
            message: '请选择发布环境并填写备注',
            schema: {
              properties: {
                env: { title: '目标环境', enum: ['staging', 'prod'], default: 'staging' },
                dryRun: { title: '仅演练不写入', type: 'boolean', default: true },
                note: { title: '备注说明', type: 'string', default: 'v20' },
              },
              required: ['env'],
            },
          },
          runtime: {
            speed: 'standard',
            speedOptions: [
              { value: 'fast', label: 'fast' },
              { value: 'standard', label: 'standard' },
              { value: 'thorough', label: 'thorough' },
            ],
            currentModeId: 'build',
            modeOptions: [{ value: 'build', label: 'Build' }, { value: 'plan', label: 'Plan' }],
          },
        },
      },
    }

    const tree1 = harness.render(FleetBridgeInputDock, baseProps)
    assert.equal(tree1.props['data-fleet-bridge-dock'], 'true')
    assert.equal(tree1.props['data-fleet-bridge-state'], 'live')
    const txt1 = extractText(tree1)
    assert.ok(txt1.includes('标准'), 'should render localized speed pill')
    assert.ok(txt1.includes('计划 1/3'), 'should render live plan checklist counter')
    assert.ok(txt1.includes('需认证 · 一键登录'), 'should render one-click auth CTA')
    assert.ok(txt1.includes('确认部署目标环境'), 'should render elicitation title')
    assert.ok(txt1.includes('提交回答') && txt1.includes('跳过'), 'should render elicitation submit/skip actions')

    // 1. Speed pill click cycles standard -> thorough
    const speedBtn = collectNodes(tree1, (n) => n.props?.['data-fleet-dock-speed'] === 'true')[0]
    assert.ok(speedBtn)
    await speedBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(plain(calls.speed), [{ id: 'acp:codex-v20', opts: { speed: 'thorough' } }])

    // 2. Dynamic / commands popover inserts `/review ` into inputActions
    const cmdBtn = collectNodes(tree1, (n) => n.props?.['data-fleet-dock-commands'] === 'true')[0]
    assert.ok(cmdBtn)
    cmdBtn.props.onClick()
    const treeCmdOpen = harness.render(FleetBridgeInputDock, baseProps)
    const cmdPopover = collectNodes(treeCmdOpen, (n) => n.props?.['data-fleet-dock-commands-popover'] === 'true')
    assert.equal(cmdPopover.length, 1)
    const reviewItem = collectNodes(treeCmdOpen, (n) => n.props?.['data-fleet-dock-cmd-item'] === 'review')[0]
    assert.ok(reviewItem)
    await reviewItem.props.onClick()
    assert.deepEqual(plain(calls.inserted), ['/review '])

    // 3. Plan checklist expands right above dock
    const planToggle = collectNodes(treeCmdOpen, (n) => n.props?.['data-fleet-dock-plan-toggle'] === 'true')[0]
    planToggle.props.onClick()
    const treePlanOpen = harness.render(FleetBridgeInputDock, baseProps)
    const planCard = collectNodes(treePlanOpen, (n) => n.props?.['data-fleet-dock-plan-card'] === 'true')[0]
    assert.ok(planCard)
    const planItems = collectNodes(planCard, (n) => Boolean(n.props?.['data-plan-status']))
    assert.deepEqual(plain(planItems.map((i) => i.props['data-plan-status'])), ['completed', 'in_progress', 'pending'])

    // 4. Auth login click calls transport.authenticateAcpSession
    const authBtn = collectNodes(treePlanOpen, (n) => n.props?.['data-fleet-dock-auth'] === 'true')[0]
    await authBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(plain(calls.auth), [{ id: 'acp:codex-v20', body: { methodId: 'chatgpt' } }])

    // 5. Elicitation submit calls transport.respondAcpElicitation with structured content
    const submitBtn = collectNodes(treePlanOpen, (n) => n.props?.['data-fleet-elicitation-submit'] === 'true')[0]
    await submitBtn.props.onClick()
    await flushMicrotasks()
    assert.equal(calls.elicit.length, 1)
    assert.equal(calls.elicit[0].id, 'acp:codex-v20')
    assert.equal(calls.elicit[0].body.requestId, 'el-42')
    assert.equal(calls.elicit[0].body.action, 'accept')
    assert.equal(calls.elicit[0].body.content.env, 'staging')
    assert.equal(calls.elicit[0].body.content.dryRun, true)

    // 6. Quick checkpoint pill creates checkpoint and displays 已打快照
    const cpBtn = collectNodes(treePlanOpen, (n) => n.props?.['data-fleet-dock-checkpoint'] === 'true')[0]
    await cpBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(plain(calls.checkpoint), [{ sessionId: 'fleet-acp-codex-v20', paneId: 'acp:codex-v20', cwd: '/repo/demo' }])
    const treeAfterCp = harness.render(FleetBridgeInputDock, baseProps)
    assert.ok(extractText(treeAfterCp).includes('已打快照'))

    harness.unmount()
  })

  it('FleetModelEngineOptions renders inline 速度 pills alongside Build / Plan and sends { speed }', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(modelCode, harness.seeds, { fileName: 'v20-model-speed.js' })
    const { FleetModelEngineOptions } = plugin
    const configCalls = []
    const tree = harness.render(FleetModelEngineOptions, {
      sessionId: 'fleet-acp-codex-1',
      cwd: '/repo/demo',
      matched: {
        sessionId: 'fleet-acp-codex-1',
        paneId: 'acp:codex-1',
        engine: 'acp',
        bridgeState: 'live',
        pane: {
          id: 'acp:codex-1',
          runtime: {
            currentModeId: 'build',
            modeOptions: [{ value: 'build', label: 'Build' }, { value: 'plan', label: 'Plan' }],
            speed: 'standard',
            speedOptions: [
              { value: 'fast', label: 'fast' },
              { value: 'standard', label: 'standard' },
              { value: 'thorough', label: 'thorough' },
            ],
          },
        },
      },
      onSetAcpConfig: async (sid, payload) => { configCalls.push({ sid, payload }); return { ok: true } },
      apiClient: { acp: { listAcp: async () => ({ ok: true, presets: [] }) } },
    })

    const speedGroup = collectNodes(tree, (n) => n.props?.['data-fleet-acp-speeds'] === 'true')[0]
    assert.ok(speedGroup)
    const speedTxt = extractText(speedGroup)
    assert.ok(speedTxt.includes('极速') && speedTxt.includes('标准') && speedTxt.includes('深度'))
    const fastBtn = collectNodes(speedGroup, (n) => n.props?.['data-fleet-acp-speed'] === 'fast')[0]
    await fastBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(plain(configCalls), [{ sid: 'fleet-acp-codex-1', payload: { speed: 'fast' } }])
    harness.unmount()
  })

  it('AcpSection renders compact 终端认证 / 登录 buttons for presets & sessions exposing authMethods', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(acpSectionCode, harness.seeds, { fileName: 'v20-acp-sec.js' })
    const { AcpSection } = plugin
    const authClicks = []
    const tree = harness.render(AcpSection, {
      enabled: true,
      presets: [
        { id: 'codex-acp', name: 'Codex ACP', argv: ['codex-acp'], available: true, authMethods: [{ id: 'chatgpt', name: 'ChatGPT Login' }] },
      ],
      sessions: [
        { id: 'acp:s1', title: 'Codex 1', cwd: '/repo/demo', running: true, status: 'blocked', authRequired: true, authMethods: [{ id: 'chatgpt', name: 'ChatGPT Login' }] },
      ],
      onAuthenticate: async (target, method) => { authClicks.push({ id: target.id, method: method?.id }); return { ok: true, hint: '登录完成' } },
    })

    const presetAuthBtn = collectNodes(tree, (n) => n.props?.['data-acp-preset-auth-btn'] === 'codex-acp')[0]
    const sessionAuthBtn = collectNodes(tree, (n) => n.props?.['data-acp-session-auth-btn'] === 'acp:s1')[0]
    assert.ok(presetAuthBtn && extractText(presetAuthBtn).includes('终端认证'))
    assert.ok(sessionAuthBtn && extractText(sessionAuthBtn).includes('登录'))
    await sessionAuthBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(plain(authClicks), [{ id: 'acp:s1', method: 'chatgpt' }])
    harness.unmount()
  })

  it('TrajectoryComparePanel renders checkpoints (diff, fork, 2-step confirm restore) & dual-trajectory diff with client fallback', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(compareCode, harness.seeds, { fileName: 'v20-compare.js' })
    const { TrajectoryComparePanel, compareTrajectoriesClient } = plugin

    const leftTrack = {
      id: 't-a',
      sessionId: 'sess-a',
      paneId: 'dsh:sess-a',
      label: '轨道 A · 基准',
      runtime: 'dsh-native',
      durationMs: 4200,
      metrics: { usage: { totalTokens: 1200, costUsd: 0.012 } },
      spans: [
        { id: 's1', kind: 'read', name: 'read src/app.js', durationMs: 800, inputTokens: 400, outputTokens: 200 },
        { id: 's2', kind: 'edit', name: 'edit src/auth.js', durationMs: 1400, inputTokens: 300, outputTokens: 300 },
      ],
    }
    const rightTrack = {
      id: 't-b',
      sessionId: 'sess-b',
      paneId: 'acp:sess-b',
      label: '轨道 B · 对比',
      runtime: 'acp',
      durationMs: 6500,
      metrics: { usage: { totalTokens: 1850, costUsd: 0.019 } },
      spans: [
        { id: 'r1', kind: 'read', name: 'read src/app.js', durationMs: 700, inputTokens: 450, outputTokens: 200 },
        { id: 'r2', kind: 'exec', name: 'run test suite', durationMs: 3200, inputTokens: 500, outputTokens: 300 },
        { id: 'r3', kind: 'edit', name: 'edit src/auth.js', durationMs: 2600, inputTokens: 200, outputTokens: 200 },
      ],
    }

    // 1. Pure client comparator verification
    const diffRes = compareTrajectoriesClient(leftTrack, rightTrack)
    assert.equal(diffRes.deltas.durationDeltaMs, 2300)
    assert.equal(diffRes.deltas.tokensDelta, 650)
    assert.equal(diffRes.deltas.toolCallsDelta, 1)
    assert.equal(diffRes.firstDivergenceIndex, 1)
    assert.deepEqual(plain(diffRes.rows.map((r) => r.status)), ['same', 'diverged', 'only-right'])

    // 2. Full panel interactions (diff, fork, 2-step confirm restore)
    const calls = { diff: [], fork: [], restore: [], opened: [] }
    const cpList = [
      { id: 'cp-101', sessionId: 'sess-a', paneId: 'dsh:sess-a', branch: 'feat/v20', fileCount: 3, turn: 2, step: 5, seq: 5, label: '认证改动前', createdAt: Date.now() - 10_000 },
    ]
    const mockTransport = {
      listCheckpoints: async () => ({ ok: true, checkpoints: cpList }),
      createCheckpoint: async (body) => ({ ok: true, checkpoint: { id: 'cp-102', ...body, branch: 'feat/v20', fileCount: 1, turn: 3, step: 6, seq: 6, createdAt: Date.now() } }),
      diffCheckpoint: async (id) => { calls.diff.push(id); return { ok: true, stat: '1 file changed, 2 insertions(+)', diff: '@@ -1,2 +1,4 @@\n+const v20 = true' } },
      forkSessionAtStep: async (body) => { calls.fork.push(body); return { ok: true, childSessionId: 'dsh-fork-55' } },
      restoreCheckpoint: async (id, body) => { calls.restore.push({ id, body }); return { ok: true, safetyBackup: { id: 'cp-backup-9' } } },
    }
    const panelProps = {
      transport: mockTransport,
      tracks: [leftTrack, rightTrack],
      panes: [{ id: 'dsh:sess-a', sessionId: 'sess-a', cwd: '/repo/demo', agent: { kind: 'claude' } }],
      onOpenNativeChat: (sid) => calls.opened.push(sid),
      initialCheckpoints: cpList,
    }

    const t1 = harness.render(TrajectoryComparePanel, panelProps)
    const panelText = extractText(t1)
    assert.ok(panelText.includes('Git Checkpoint 时间旅行'))
    assert.ok(panelText.includes('双轨迹 Diff 对比'))
    assert.ok(panelText.includes('耗时差') && panelText.includes('Token 差') && panelText.includes('费用差') && panelText.includes('工具调用差') && panelText.includes('首个分歧点'))
    const rowStatuses = collectNodes(t1, (n) => Boolean(n.props?.['data-tt-row-status'])).map((n) => n.props['data-tt-row-status'])
    assert.deepEqual(plain(rowStatuses), ['same', 'diverged', 'only-right'])

    // View diff
    const diffBtn = collectNodes(t1, (n) => n.props?.['data-tt-cp-diff'] === 'cp-101')[0]
    await diffBtn.props.onClick()
    await flushMicrotasks()
    const tDiff = harness.render(TrajectoryComparePanel, panelProps)
    const viewer = collectNodes(tDiff, (n) => n.props?.['data-tt-diff-viewer'] === 'cp-101')[0]
    assert.ok(viewer && extractText(viewer).includes('+const v20 = true'))
    assert.deepEqual(plain(calls.diff), ['cp-101'])

    // Fork -> jumps immediately via onOpenNativeChat(childSessionId)
    const forkBtn = collectNodes(tDiff, (n) => n.props?.['data-tt-cp-fork'] === 'cp-101')[0]
    await forkBtn.props.onClick()
    await flushMicrotasks()
    assert.equal(calls.fork[0].sessionId, 'sess-a')
    assert.equal(calls.fork[0].boundarySeq, 5)
    assert.deepEqual(plain(calls.opened), ['dsh-fork-55'])

    // Restore requires 2-step inline confirm
    const restoreBtn = collectNodes(tDiff, (n) => n.props?.['data-tt-cp-restore'] === 'cp-101')[0]
    restoreBtn.props.onClick()
    assert.equal(calls.restore.length, 0, 'first click must ONLY open inline confirm, never mutate')
    const tConfirm = harness.render(TrajectoryComparePanel, panelProps)
    const confirmBtn = collectNodes(tConfirm, (n) => n.props?.['data-tt-cp-restore-confirm'] === 'cp-101')[0]
    const cancelBtn = collectNodes(tConfirm, (n) => n.props?.['data-tt-cp-restore-cancel'] === 'cp-101')[0]
    assert.ok(confirmBtn && cancelBtn)
    await confirmBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(plain(calls.restore), [{ id: 'cp-101', body: { confirm: true } }])

    harness.unmount()
  })

  it('MultiAgentWaterfall exposes optional 快照 & Fork micro-buttons and MonitorView delivery sub-switch mounts TrajectoryComparePanel', () => {
    const wfHarness = createHookHarness()
    const { plugin: wfPlugin } = loadBundle(waterfallCode, wfHarness.seeds, { fileName: 'v20-wf.js' })
    const wfCalls = { cp: [], fork: [] }
    const wfTree = wfHarness.render(wfPlugin.MultiAgentWaterfall, {
      waterfall: {
        tracks: [{ id: 't1', sessionId: 's1', paneId: 'dsh:s1', label: 'Lead', runtime: 'dsh-native', status: 'working', startedAt: 1000, endedAt: 3000, spans: [] }],
      },
      onCheckpoint: (tr) => wfCalls.cp.push(tr.sessionId),
      onFork: (tr) => wfCalls.fork.push(tr.sessionId),
    })
    const cpMicro = collectNodes(wfTree, (n) => n.props?.['data-wf-checkpoint'] === 's1')[0]
    const forkMicro = collectNodes(wfTree, (n) => n.props?.['data-wf-fork'] === 's1')[0]
    assert.ok(cpMicro && forkMicro)
    cpMicro.props.onClick({ stopPropagation() {} })
    forkMicro.props.onClick({ stopPropagation() {} })
    assert.deepEqual(plain(wfCalls), { cp: ['s1'], fork: ['s1'] })
    wfHarness.unmount()

    // MonitorView delivery sub-switch
    const monHarness = createHookHarness()
    const { plugin: monPlugin } = loadBundle(monitorCode, monHarness.seeds, { fileName: 'v20-monitor.js' })
    const monProps = {
      state: {
        panes: [
          { id: 'dsh:s1', sessionId: 's1', runtime: 'dsh-native', status: 'working', title: 'DSH Lead', cwd: '/repo', agent: { kind: 'claude' } },
          { id: 'acp:a2', sessionId: 'a2', runtime: 'acp', status: 'done', title: 'Codex ACP', cwd: '/repo', agent: { kind: 'codex' } },
        ],
      },
      perspective: 'delivery',
    }
    const delTree1 = monHarness.render(monPlugin.MonitorView, monProps)
    const subSwitch = collectNodes(delTree1, (n) => n.props?.['data-delivery-subswitch'] === 'true')[0]
    assert.ok(subSwitch)
    assert.ok(extractText(subSwitch).includes('轨迹瀑布'))
    assert.ok(extractText(subSwitch).includes('双轨迹对比与时间旅行'))

    const ttTab = collectNodes(delTree1, (n) => n.props?.['data-delivery-tab'] === 'timetravel')[0]
    ttTab.props.onClick()
    const delTree2 = monHarness.render(monPlugin.MonitorView, monProps)
    const mountedCompare = collectNodes(delTree2, (n) => n.props?.['data-trajectory-compare-panel'] === 'true')
    assert.equal(mountedCompare.length, 1, 'clicking 双轨迹对比与时间旅行 must mount TrajectoryComparePanel')
    monHarness.unmount()
  })

  it('enforces exact 13 CSS files <= 195,000 B (and <= 192,000 B target), untouched 12d/10 caps, and zero hard-rule violations', () => {
    const stylesDir = path.join(ROOT, 'src/ui/styles')
    const cssFiles = readdirSync(stylesDir).filter((f) => f.endsWith('.css')).sort()
    assert.equal(cssFiles.length, 13, `expected exact 13 CSS files, got ${cssFiles.length}`)

    const stateDoneRe = new RegExp(['state', 'done', ''].join('-'))
    const violetRe = /#(?:5856d6|af52de)\b/i
    const emojiRe = /[\u{1F000}-\u{1FAFF}]/u
    let totalBytes = 0

    for (const file of cssFiles) {
      const full = path.join(stylesDir, file)
      const size = statSync(full).size
      totalBytes += size
      const css = readFileSync(full, 'utf8')
      assert.doesNotMatch(css, /backdrop-filter/i, `${file}: zero backdrop-filter`)
      assert.equal(stateDoneRe.test(css), false, `${file}: zero state-done-*`)
      assert.equal(violetRe.test(css), false, `${file}: zero non-brand violet`)
      if (file !== '00-tokens.css') {
        assert.equal(css.includes('--dsw-'), false, `${file}: zero --dsw-* outside 00-tokens.css`)
      }
      if (file === '12d-composer.css') {
        assert.ok(size <= 4100, `12d-composer.css (${size} B) must stay <= 4,100 B`)
      }
      if (file === '10-monitor.css') {
        assert.ok(size <= 6200, `10-monitor.css (${size} B) must stay <= 6,200 B`)
      }
    }
    assert.ok(totalBytes <= 195_000, `total CSS (${totalBytes} B) must stay <= 195,000 B`)
    assert.ok(totalBytes <= 192_000, `total CSS (${totalBytes} B) should stay <= 192,000 B goal`)

    const ownedJsx = [
      'src/bridge/native-chat-bridge.jsx',
      'src/bridge/model-engine-options.jsx',
      'src/features/connections/sections/acp/index.jsx',
      'src/features/teams/trajectory-compare.jsx',
      'src/features/teams/team-waterfall.jsx',
      'src/fleet/monitor-view.jsx',
    ]
    for (const rel of ownedJsx) {
      const src = readFileSync(path.join(ROOT, rel), 'utf8')
      assert.deepEqual(scanText(src, rel), [], `${rel}: hard-rules violation`)
      assert.doesNotMatch(src, /backdrop-?filter|backdropFilter/iu, `${rel}: zero backdrop-filter`)
      assert.doesNotMatch(src, /<select\b/iu, `${rel}: zero native <select>`)
      assert.equal(emojiRe.test(src), false, `${rel}: zero UI emoji`)
      assert.equal(stateDoneRe.test(src), false, `${rel}: zero state-done-*`)
      assert.equal(src.includes('--dsw-'), false, `${rel}: zero --dsw-*`)
      assert.equal(violetRe.test(src), false, `${rel}: zero non-brand violet`)
      assert.doesNotMatch(src, /\bfetch\s*\(/, `${rel}: zero raw fetch outside src/sdk/`)
      assert.doesNotMatch(src, /\/plugin\/fleet\//, `${rel}: zero /plugin/fleet/ outside src/sdk/`)
      assert.deepEqual(lintVisibleCopy(src).violations, [], `${rel}: zero banned hype copy`)
    }
  })
})
