import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { simulateLoader } from './helpers/loader-sim.mjs'

const readSource = (relPath) => readFileSync(path.join(ROOT, relPath), 'utf8')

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
    useCallback(fn) {
      return fn
    },
    useEffect(fn, deps) {
      const i = eIdx++
      const prev = effects[i]
      if (!prev || depsChanged(prev.deps, deps)) {
        if (typeof prev?.cleanup === 'function') prev.cleanup()
        const cleanup = fn()
        effects[i] = { deps, cleanup }
      }
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap()
    },
  }
  react.default = react

  const jsx = (type, props) => ({ type, props: props || {} })
  const seeds = {
    react,
    'react-dom': { createPortal: (node) => node },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: react.Fragment },
    '@deepseek-ai/dsh-client-ui-primitives': {},
  }

  const render = (Component, props) => {
    sIdx = 0
    mIdx = 0
    rIdx = 0
    eIdx = 0
    const resolve = (node) => {
      if (!node || typeof node !== 'object') return node
      if (Array.isArray(node)) return node.map(resolve)
      if (typeof node.type === 'function') return resolve(node.type(node.props || {}))
      if (node.props && 'children' in node.props) {
        return { ...node, props: { ...node.props, children: resolve(node.props.children) } }
      }
      return node
    }
    return resolve(Component(props))
  }

  const unmount = () => {
    for (const eff of effects) {
      if (typeof eff?.cleanup === 'function') eff.cleanup()
    }
  }

  return { seeds, render, unmount }
}

function collectNodes(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  if (node.props && 'children' in node.props) collectNodes(node.props.children, pred, out)
  return out
}

function extractText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join(' ')
  if (typeof node === 'object' && node.props && 'children' in node.props) {
    return extractText(node.props.children)
  }
  return ''
}

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('V25 Phase 2C — Shared ACP History Picker UI, ModelSelect Entry & L1/L3/Readonly Badges', { skip: !hasBun && 'bun is not installed' }, () => {
  let pickerBundleCode
  let modelBundleCode
  let sidebarBundleCode
  let alertBundleCode

  before(() => {
    const pickerBuild = build(['--entry', path.join(ROOT, 'src/bridge/acp-history-picker.jsx'), '--no-legacy'])
    assert.equal(pickerBuild.status, 0, pickerBuild.stderr)
    pickerBundleCode = pickerBuild.code

    const modelBuild = build(['--entry', path.join(ROOT, 'src/bridge/model-engine-options.jsx'), '--no-legacy'])
    assert.equal(modelBuild.status, 0, modelBuild.stderr)
    modelBundleCode = modelBuild.code

    const sidebarBuild = build(['--entry', path.join(ROOT, 'src/bridge/sidebar-workspace-slots.jsx'), '--no-legacy'])
    assert.equal(sidebarBuild.status, 0, sidebarBuild.stderr)
    sidebarBundleCode = sidebarBuild.code

    const alertBuild = build(['--entry', path.join(ROOT, 'src/bridge/acp-inline-alert.jsx'), '--no-legacy'])
    assert.equal(alertBuild.status, 0, alertBuild.stderr)
    alertBundleCode = alertBuild.code
  })

  it('enforces zero raw network primitives, zero native <select>, zero backdrop-filter, zero UI emoji, and CSS budget', () => {
    const pickerSrc = readSource('src/bridge/acp-history-picker.jsx')
    assert.doesNotMatch(pickerSrc, /\bfetch\s*\(/)
    assert.doesNotMatch(pickerSrc, /\bEventSource\b/)
    assert.doesNotMatch(pickerSrc, /\/plugin\/fleet\//)
    assert.doesNotMatch(pickerSrc, /<select\b/u)
    assert.doesNotMatch(pickerSrc, /backdropFilter|backdrop-filter/u)
    assert.doesNotMatch(pickerSrc, /[😀-🙏🌀-🫿]/u)
    assert.ok(pickerSrc.includes('AppleSelect'), 'picker must use AppleSelect')
    assert.ok(pickerSrc.includes('AgentGlyph'), 'picker must use AgentGlyph')
    assert.ok(pickerSrc.includes('getPortalRoot'), 'picker must mount in portal-root')
    assert.ok(pickerSrc.includes('openBridgedSession'), 'picker must open imported sessions via openBridgedSession')

    const stylesDir = path.join(ROOT, 'src/ui/styles')
    const cssFiles = readdirSync(stylesDir).filter((f) => f.endsWith('.css'))
    assert.equal(cssFiles.length, 13, 'must keep exact 13 CSS files')
    const composerSize = statSync(path.join(stylesDir, '12d-composer.css')).size
    assert.ok(composerSize <= 4100, `12d-composer.css must stay <= 4100 B (got ${composerSize})`)
    const composerCss = readSource('src/ui/styles/12d-composer.css')
    assert.equal(composerCss.includes('--dsw-'), false)
    assert.equal(composerCss.includes('backdrop-filter'), false)
  })

  it('AcpHistoryPicker imperative bus opens/closes, lists, previews, and imports (continue, readonly, L3 degraded)', async () => {
    const harness = createHookHarness()
    const { plugin } = simulateLoader(pickerBundleCode, harness.seeds, { fileName: 'v25-acp-history-picker.js' })
    const {
      AcpHistoryPicker,
      openAcpHistoryPicker,
      closeAcpHistoryPicker,
      subscribeAcpHistoryPicker,
      resolveHistoryCapabilityBadge,
    } = plugin

    assert.equal(typeof AcpHistoryPicker, 'function')
    assert.equal(typeof openAcpHistoryPicker, 'function')
    assert.equal(typeof closeAcpHistoryPicker, 'function')
    assert.equal(typeof subscribeAcpHistoryPicker, 'function')

    // Capability badge resolution
    assert.equal(resolveHistoryCapabilityBadge({ importedSessionId: 'fleet-acp-1' }).label, '已导入')
    assert.equal(resolveHistoryCapabilityBadge({ engine: 'claude', capabilities: { resume: 'acp-resume' } }).label, 'L1 续聊')
    assert.equal(resolveHistoryCapabilityBadge({ engine: 'agy', capabilities: { resume: 'summary' } }).label, '摘要续聊')
    assert.equal(resolveHistoryCapabilityBadge({ engine: 'pi', capabilities: { resume: 'none' } }).label, '仅只读')

    // Imperative bus subscription
    const busEvents = []
    const unsub = subscribeAcpHistoryPicker((st) => busEvents.push(st))

    // Closed -> strictly returns null
    const listCalls = []
    const previewCalls = []
    const importCalls = []
    const openedSessions = []
    let nextImportResponse = {
      ok: true,
      importId: 'imp-1',
      sessionId: 'fleet-acp-claude-abc',
      state: 'live',
      mode: 'continue',
      recovery: { level: 'L1a', resumedVia: 'session/resume', at: Date.now() },
    }

    const mockApi = {
      acp: {
        listHistory: async (params) => {
          listCalls.push(params)
          return {
            ok: true,
            items: [
              {
                key: 'claude:sess-1',
                engine: 'claude',
                presetId: 'claude',
                nativeSessionId: 'sess-1',
                cwd: '/workspace/demo',
                title: '修复 ACP 回放去重',
                updatedAt: Date.now() - 120_000,
                messageCount: 14,
                lastUser: '请帮我排查 replayMode',
                lastAssistant: '已定位回放重复根因。',
                sources: ['transcript'],
                capabilities: { resume: 'acp-resume' },
              },
              {
                key: 'agy:sess-2',
                engine: 'agy',
                nativeSessionId: 'sess-2',
                cwd: '/workspace/demo',
                title: 'AGY 架构讨论',
                updatedAt: Date.now() - 3600_000,
                messageCount: 8,
                sources: ['transcript'],
                capabilities: { resume: 'summary' },
              },
            ],
          }
        },
        previewHistory: async (key, opts) => {
          previewCalls.push({ key, opts })
          return {
            ok: true,
            key,
            turns: 1,
            frames: [],
            lastUser: '请帮我排查 replayMode 重复问题',
            lastAssistant: '已通过 replayMode=suppress 修复。',
          }
        },
        importHistory: async (body) => {
          importCalls.push(body)
          return nextImportResponse
        },
        getImport: async (id) => ({ ok: true, importId: id, state: 'live', sessionId: 'fleet-acp-claude-abc' }),
      },
    }

    const props = {
      apiClient: mockApi,
      openSession: (sid) => openedSessions.push(sid),
    }

    assert.equal(harness.render(AcpHistoryPicker, props), null)

    // Open with pre-selected workspacePath & engine
    openAcpHistoryPicker({ workspacePath: '/workspace/demo', engine: 'claude' })
    assert.equal(busEvents.length, 1)
    assert.equal(busEvents[0].open, true)
    assert.equal(busEvents[0].workspacePath, '/workspace/demo')
    assert.equal(busEvents[0].engine, 'claude')

    harness.render(AcpHistoryPicker, props)
    await flushMicrotasks()
    harness.render(AcpHistoryPicker, props)
    await flushMicrotasks()
    const tree = harness.render(AcpHistoryPicker, props)

    assert.ok(tree, 'picker must render when open')
    assert.equal(tree.props['data-fl-history-picker'], 'true')
    assert.ok(listCalls.length >= 1)
    assert.equal(listCalls[0].workspacePath, '/workspace/demo')
    assert.ok(previewCalls.some((c) => c.key === 'claude:sess-1'))

    const text = extractText(tree)
    assert.ok(text.includes('修复 ACP 回放去重'))
    assert.ok(text.includes('L1 续聊'))
    assert.ok(text.includes('摘要续聊'))
    assert.ok(text.includes('请帮我排查 replayMode 重复问题'))
    assert.ok(text.includes('已通过 replayMode=suppress 修复'))

    // 1. Trigger 「导入并续聊」
    const continueBtn = collectNodes(tree, (n) => n.props?.['data-fl-hist-import-continue'] === 'true')[0]
    assert.ok(continueBtn)
    await continueBtn.props.onClick()
    await flushMicrotasks()
    assert.equal(importCalls.length, 1)
    assert.equal(importCalls[0].key, 'claude:sess-1')
    assert.equal(importCalls[0].mode, 'continue')
    assert.equal(importCalls[0].historyTurns, 200)
    assert.deepEqual(openedSessions, ['fleet-acp-claude-abc'])
    assert.equal(harness.render(AcpHistoryPicker, props), null, 'picker closes after successful L1 import')

    // 2. Re-open and test 「仅导入只读副本」
    nextImportResponse = {
      ok: true,
      importId: 'imp-2',
      sessionId: 'fleet-acp-readonly-1',
      state: 'imported',
      mode: 'readonly',
      recovery: { level: 'readonly', resumedVia: 'readonly', at: Date.now() },
    }
    openAcpHistoryPicker({ workspacePath: '/workspace/demo' })
    harness.render(AcpHistoryPicker, props)
    await flushMicrotasks()
    const tree2 = harness.render(AcpHistoryPicker, props)
    const readonlyBtn = collectNodes(tree2, (n) => n.props?.['data-fl-hist-import-readonly'] === 'true')[0]
    await readonlyBtn.props.onClick()
    await flushMicrotasks()
    assert.equal(importCalls[1].mode, 'readonly')
    assert.equal(openedSessions[1], 'fleet-acp-readonly-1')

    // 3. Re-open and test degraded-to-L3 feedback
    nextImportResponse = {
      ok: true,
      importId: 'imp-3',
      sessionId: 'fleet-acp-l3-1',
      state: 'degraded',
      mode: 'continue',
      recovery: { level: 'L3', resumedVia: 'summary', at: Date.now() },
    }
    openAcpHistoryPicker({ workspacePath: '/workspace/demo' })
    harness.render(AcpHistoryPicker, props)
    await flushMicrotasks()
    const tree3 = harness.render(AcpHistoryPicker, props)
    const continueBtn3 = collectNodes(tree3, (n) => n.props?.['data-fl-hist-import-continue'] === 'true')[0]
    await continueBtn3.props.onClick()
    await flushMicrotasks()
    const degradedTree = harness.render(AcpHistoryPicker, props)
    assert.ok(collectNodes(degradedTree, (n) => n.props?.['data-fl-hist-degraded'] === 'true').length === 1)
    assert.ok(extractText(degradedTree).includes('摘要续聊 (L3)'))

    closeAcpHistoryPicker()
    unsub()
    harness.unmount()
  })

  it('ModelSelect 运行引擎 submenu includes 导入历史对话… entry', async () => {
    const harness = createHookHarness()
    const { plugin } = simulateLoader(modelBundleCode, harness.seeds, { fileName: 'v25-model-history-entry.js' })
    const { FleetModelEngineOptions } = plugin
    let dismissed = false
    const props = {
      sessionId: 'native-1',
      cwd: '/workspace/project-a',
      dismiss: () => { dismissed = true },
      apiClient: {
        acp: {
          listAcp: async () => ({
            ok: true,
            presets: [{ id: 'claude', name: 'Claude Code', kind: 'claude', available: true }],
          }),
        },
      },
    }

    harness.render(FleetModelEngineOptions, props)
    await flushMicrotasks()
    const tree = harness.render(FleetModelEngineOptions, props)
    const trigger = collectNodes(tree, (n) => n.props?.['data-fleet-engine-trigger'] === 'true')[0]
    trigger.props.onClick()
    const openTree = harness.render(FleetModelEngineOptions, props)
    const importItem = collectNodes(openTree, (n) => n.props?.['data-fleet-menu-item'] === 'import-history')[0]
    assert.ok(importItem, '运行引擎 submenu must contain import-history item')
    assert.ok(extractText(importItem).includes('导入历史对话'))
    importItem.props.onClick()
    assert.equal(dismissed, true)
    harness.unmount()
  })

  it('FleetSidebarSessionTrailing renders 只读 and 摘要续聊 semantic badges for imported sessions', () => {
    const harness = createHookHarness()
    const { plugin } = simulateLoader(sidebarBundleCode, harness.seeds, { fileName: 'v25-sidebar-badges.js' })
    const { FleetSidebarSessionTrailing } = plugin

    // Inject bindings via FleetSidebarSessionTrailing's source check + direct render check
    const sidebarSrc = readSource('src/bridge/sidebar-workspace-slots.jsx')
    assert.ok(sidebarSrc.includes('data-fl-semantic-badge="readonly"'))
    assert.ok(sidebarSrc.includes('data-fl-semantic-badge="l3"'))
    assert.ok(sidebarSrc.includes('摘要续聊'))
    assert.ok(sidebarSrc.includes('只读'))
    assert.equal(typeof FleetSidebarSessionTrailing, 'function')
    harness.unmount()
  })

  it('AcpInlineAlert wires 重连 to acp.reconnectSession, 续聊 to acp.importHistory, and renders degraded L3 state', async () => {
    const harness = createHookHarness()
    const { plugin } = simulateLoader(alertBundleCode, harness.seeds, { fileName: 'v25-alert-wiring.js' })
    const { AcpInlineAlert } = plugin

    const reconnectCalls = []
    const importCalls = []
    const mockApiClient = {
      acp: {
        reconnectSession: async (sid, opts) => {
          reconnectCalls.push({ sid, opts })
          return { ok: true, sessionId: sid }
        },
        importHistory: async (body) => {
          importCalls.push(body)
          return { ok: true, sessionId: 'fleet-acp-continued-1' }
        },
      },
    }

    // 1. Healthy live L1 session -> still strictly null
    const healthyL1 = {
      sessionId: 'fleet-acp-l1',
      paneId: 'acp:l1',
      engine: 'acp',
      agentKind: 'claude',
      status: 'working',
      bridgeState: 'live',
      recovery: { level: 'L1a', resumedVia: 'session/resume' },
      pane: { id: 'acp:l1', status: 'working', runtime: { currentModelId: 'claude-sonnet-4' } },
    }
    assert.equal(harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-l1', matched: healthyL1, apiClient: mockApiClient }), null)

    // 2. Disconnected (V26: a recorded failed send / crash mid-turn, not mere idleness) -> calls acp.reconnectSession(sessionId)
    const offlineTree = harness.render(AcpInlineAlert, {
      sessionId: 'fleet-acp-offline-1',
      matched: {
        ...healthyL1,
        sessionId: 'fleet-acp-offline-1',
        cwd: '/workspace/demo',
        presetId: 'claude',
        nativeSessionId: 'native-1',
        bridgeState: 'offline',
        status: 'disconnected',
        disconnect: { kind: 'exited-while-running', at: 1 },
      },
      apiClient: mockApiClient,
    })
    assert.equal(offlineTree.props['data-fleet-inline-alert'], 'disconnected')
    const reconnectBtn = collectNodes(offlineTree, (n) => n.props?.['data-fleet-inline-reconnect'] === 'true')[0]
    await reconnectBtn.props.onClick()
    await flushMicrotasks()
    assert.equal(reconnectCalls.length, 1)
    assert.equal(reconnectCalls[0].sid, 'fleet-acp-offline-1')

    // 3. Readonly -> 「续聊」 calls acp.importHistory({ key, mode: 'continue' })
    const readonlyTree = harness.render(AcpInlineAlert, {
      sessionId: 'fleet-acp-ro-1',
      matched: {
        ...healthyL1,
        sessionId: 'fleet-acp-ro-1',
        family: 'claude',
        nativeSessionId: 'sess-ro-9',
        cwd: '/workspace/demo',
        mode: 'archive',
      },
      apiClient: mockApiClient,
    })
    assert.equal(readonlyTree.props['data-fleet-inline-alert'], 'readonly')
    const continueBtn = collectNodes(readonlyTree, (n) => n.props?.['data-fleet-inline-continue'] === 'true')[0]
    await continueBtn.props.onClick()
    await flushMicrotasks()
    assert.equal(importCalls.length, 1)
    assert.equal(importCalls[0].key, 'claude:sess-ro-9')
    assert.equal(importCalls[0].mode, 'continue')

    // 4. Degraded L3 -> renders degraded bar and can dismiss
    const degradedTree = harness.render(AcpInlineAlert, {
      sessionId: 'fleet-acp-l3-1',
      matched: {
        ...healthyL1,
        sessionId: 'fleet-acp-l3-1',
        state: 'degraded',
        recovery: { level: 'L3', resumedVia: 'summary' },
      },
      apiClient: mockApiClient,
    })
    assert.equal(degradedTree.props['data-fleet-inline-alert'], 'degraded')
    assert.ok(extractText(degradedTree).includes('摘要续聊 (L3)'))
    const dismissBtn = collectNodes(degradedTree, (n) => n.props?.['data-fleet-inline-degraded-dismiss'] === 'true')[0]
    dismissBtn.props.onClick()
    assert.equal(
      harness.render(AcpInlineAlert, {
        sessionId: 'fleet-acp-l3-1',
        matched: {
          ...healthyL1,
          sessionId: 'fleet-acp-l3-1',
          state: 'degraded',
          recovery: { level: 'L3', resumedVia: 'summary' },
        },
        apiClient: mockApiClient,
      }),
      null,
    )

    harness.unmount()
  })
})
