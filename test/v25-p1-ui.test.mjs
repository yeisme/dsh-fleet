import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { recordManifest } from './helpers/fake-host.mjs'
import { simulateLoader } from './helpers/loader-sim.mjs'

const readSource = (relPath) => readFileSync(path.join(ROOT, relPath), 'utf8')

function createFakeDoc() {
  return {
    head: { appendChild: (el) => el },
    body: null,
    documentElement: { setAttribute() {} },
    createElement: (tag) => ({ tagName: tag, setAttribute() {}, textContent: '' }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
  }
}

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

describe('V25 Phase 1B — Global UI Subtraction, AcpInlineAlert & Capability Consolidation', { skip: !hasBun && 'bun is not installed' }, () => {
  let fullBundleCode
  let alertBundleCode
  let modelSlotBundleCode

  before(() => {
    const fullBuild = build()
    assert.equal(fullBuild.status, 0, fullBuild.stderr)
    fullBundleCode = fullBuild.code

    const alertBuild = build(['--entry', path.join(ROOT, 'src/bridge/acp-inline-alert.jsx'), '--no-legacy'])
    assert.equal(alertBuild.status, 0, alertBuild.stderr)
    alertBundleCode = alertBuild.code

    const modelBuild = build(['--entry', path.join(ROOT, 'src/bridge/model-engine-options.jsx'), '--no-legacy'])
    assert.equal(modelBuild.status, 0, modelBuild.stderr)
    modelSlotBundleCode = modelBuild.code
  })

  it('unregisters the 5 redundant slots in src/main.js and keeps required viewport/bridge slots + localStorage cleanup', async () => {
    const mainSrc = readSource('src/main.js')

    // Static check: removed slots must not be registered
    const removedSlots = [
      'conversation.input.left',
      'conversation.input.right',
      'sidebar.session.row.hover',
      'sidebar.right.tab.guide.entry',
      'conversation.view',
    ]
    for (const slot of removedSlots) {
      assert.equal(mainSrc.includes(`'${slot}'`), false, `src/main.js must not register removed slot ${slot}`)
    }

    // Runtime manifest check against fresh client bundle (slice past legacy threads-btw prefix)
    const golden = JSON.parse(readSource('test/fixtures/legacy-manifest.json'))
    const manifest = await recordManifest(fullBundleCode, { fileName: 'v25-p1-manifest' })
    const fleetCalls = manifest.calls.slice(golden.manifest.calls.length)
    const registeredSlots = new Set(
      fleetCalls
        .filter((c) => c.call === 'ctx.slots.register')
        .map((c) => c.args?.[0]?.name),
    )

    for (const slot of removedSlots) {
      assert.equal(registeredSlots.has(slot), false, `Fleet registrations must NOT register ${slot}`)
    }

    // Required slots & protocols MUST remain registered
    for (const kept of [
      'main',
      'sidebar.panellist',
      'sidebar.right.pane.tab',
      'sidebar.right.pane.tab.title',
      'sidebar.session.row.leading',
      'sidebar.session.row.trailing',
      'sidebar.workspaces.session.menu.item',
      'conversation.input.dock',
      'conversation.input.model.options',
    ]) {
      assert.equal(registeredSlots.has(kept), true, `built bundle MUST keep ${kept}`)
    }
    assert.ok(
      manifest.calls.some((c) => c.call === 'ctx.resources.register' && c.args?.[0]?.protocol === 'fleet'),
      'fleet resource protocol must remain registered for Herdr viewport',
    )

    // Startup cleanup of legacy localStorage key & deduplicated Git checkpoint action (via FleetSidebarSessionMenuItem + ACP header)
    assert.match(mainSrc, /dsh-fleet:herdr-agent-kind/)
    assert.match(mainSrc, /removeItem/)
    assert.match(mainSrc, /onCreateCheckpoint:\s*createSessionCheckpoint/)
    assert.match(mainSrc, /Git 快照/)
  })

  it('AcpInlineAlert returns null for healthy live ACP sessions and renders cleanly for disconnected, needs-auth, readonly, and fallback userQuestions', async () => {
    const harness = createHookHarness()
    const { plugin } = simulateLoader(alertBundleCode, harness.seeds, {
      fileName: 'v25-acp-inline-alert.js',
    })
    const { AcpInlineAlert } = plugin
    assert.equal(typeof AcpInlineAlert, 'function')

    // 1. Healthy live ACP session -> strictly null (0 DOM nodes)
    const healthy = {
      sessionId: 'fleet-acp-claude-1',
      paneId: 'acp:claude-1',
      engine: 'acp',
      agentKind: 'claude',
      status: 'working',
      bridgeState: 'live',
      pane: { id: 'acp:claude-1', status: 'working', runtime: { currentModelId: 'claude-sonnet-4' } },
    }
    assert.equal(harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-claude-1', matched: healthy }), null)
    assert.equal(harness.render(AcpInlineAlert, { sessionId: 'native-dsh-1', matched: null }), null)

    // 2. V26 quiet idle: a process that is merely not running says nothing; only a recorded failure (the last send
    // failed, or the process died under a running turn) earns 「已断开」 + 「重连」.
    const reconnectCalls = []
    const idleOffline = { ...healthy, sessionId: 'fleet-acp-claude-2', bridgeState: 'offline', status: 'disconnected' }
    assert.equal(
      harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-claude-2', matched: idleOffline }),
      null,
      'not running is not an error: quiet idle renders nothing',
    )
    const offlineTree = harness.render(AcpInlineAlert, {
      sessionId: 'fleet-acp-claude-2',
      matched: { ...idleOffline, disconnect: { kind: 'send-failed', at: 1, message: 'process gone' } },
      onReconnect: async (sid) => { reconnectCalls.push(sid); return { ok: true } },
    })
    assert.equal(offlineTree.props['data-fleet-inline-alert'], 'disconnected')
    assert.ok(extractText(offlineTree).includes('已断开'))
    assert.ok(extractText(offlineTree).includes('重连'))
    const reconnectBtn = collectNodes(offlineTree, (n) => n.props?.['data-fleet-inline-reconnect'] === 'true')[0]
    assert.ok(reconnectBtn)
    await reconnectBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(reconnectCalls, ['fleet-acp-claude-2'])

    // 3. needs-auth -> 「需要登录认证」 + auth action buttons
    const authCalls = []
    const authTree = harness.render(AcpInlineAlert, {
      sessionId: 'fleet-acp-codex-3',
      matched: {
        ...healthy,
        sessionId: 'fleet-acp-codex-3',
        paneId: 'acp:codex-3',
        pane: {
          id: 'acp:codex-3',
          authRequired: true,
          authMethods: [{ id: 'oauth', name: 'OAuth 登录' }],
        },
      },
      onAuthenticate: async (id, body) => { authCalls.push({ id, body }); return { ok: true } },
    })
    assert.equal(authTree.props['data-fleet-inline-alert'], 'needs-auth')
    assert.ok(extractText(authTree).includes('需要登录认证'))
    assert.ok(extractText(authTree).includes('OAuth 登录'))
    const authBtn = collectNodes(authTree, (n) => n.props?.['data-fleet-inline-auth'] === 'oauth')[0]
    assert.ok(authBtn)
    await authBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(JSON.parse(JSON.stringify(authCalls)), [{ id: 'acp:codex-3', body: { methodId: 'oauth' } }])

    // 4. readonly (mode === 'archive') -> 「只读历史副本」 + 「续聊」 & 「Fork 到 DSH 原生」
    const continueCalls = []
    const forkCalls = []
    const readonlyTree = harness.render(AcpInlineAlert, {
      sessionId: 'fleet-acp-archive-4',
      matched: { ...healthy, sessionId: 'fleet-acp-archive-4', mode: 'archive' },
      onContinueSession: async (sid) => { continueCalls.push(sid); return { ok: true } },
      onForkToNative: (payload) => { forkCalls.push(payload) },
    })
    assert.equal(readonlyTree.props['data-fleet-inline-alert'], 'readonly')
    const roText = extractText(readonlyTree)
    assert.ok(roText.includes('只读历史副本'))
    assert.ok(roText.includes('续聊'))
    assert.ok(roText.includes('Fork 到 DSH 原生'))
    await collectNodes(readonlyTree, (n) => n.props?.['data-fleet-inline-continue'] === 'true')[0].props.onClick()
    collectNodes(readonlyTree, (n) => n.props?.['data-fleet-inline-fork'] === 'true')[0].props.onClick()
    await flushMicrotasks()
    assert.deepEqual(continueCalls, ['fleet-acp-archive-4'])
    assert.equal(forkCalls.length, 1)
    assert.equal(forkCalls[0].sessionId, 'fleet-acp-archive-4', 'fork hands the session id over inside a payload')
    assert.equal(typeof forkCalls[0].contextText, 'string')

    // 5. userQuestions fallback: null when host has userQuestions; renders inline form when host lacks it
    const withQuestion = {
      ...healthy,
      sessionId: 'fleet-acp-q-5',
      pane: {
        id: 'acp:q-5',
        pendingElicitation: {
          requestId: 'q-1',
          title: '选择部署环境',
          options: ['staging', 'prod'],
        },
      },
    }
    assert.equal(
      harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-q-5', matched: withQuestion, hasHostUserQuestions: true }),
      null,
      'must return null when host already provides userQuestions service',
    )
    const qTree = harness.render(AcpInlineAlert, {
      sessionId: 'fleet-acp-q-5',
      matched: withQuestion,
      hasHostUserQuestions: false,
    })
    assert.equal(qTree.props['data-fleet-inline-alert'], 'user-questions')
    assert.ok(extractText(qTree).includes('选择部署环境'))
    assert.ok(collectNodes(qTree, (n) => n.props?.['data-fleet-inline-elicit-accept'] === 'true').length === 1)

    harness.unmount()
  })

  it('model-engine-options.jsx has zero Herdr group or dsh-acp references and includes the 当前对话改用…（续接上下文） handoff group', async () => {
    const src = readSource('src/bridge/model-engine-options.jsx')
    assert.equal(src.includes('Herdr 终端'), false, 'model-engine-options.jsx must not contain Herdr 终端 group')
    assert.equal(src.includes('dsh-acp'), false, 'model-engine-options.jsx must not contain dsh-acp references')
    assert.ok(src.includes('当前对话改用…（续接上下文）'), 'model-engine-options.jsx must include the handoff group label')

    const harness = createHookHarness()
    const { plugin } = simulateLoader(modelSlotBundleCode, harness.seeds, {
      fileName: 'v25-model-engine.js',
    })
    const { FleetModelEngineOptions } = plugin
    const switchCalls = []
    const props = {
      sessionId: 'fleet-acp-claude-1',
      cwd: '/workspace/demo',
      apiClient: {
        acp: {
          listAcp: async () => ({
            ok: true,
            presets: [
              { id: 'claude', name: 'Claude Code', kind: 'claude', available: true },
              { id: 'codex', name: 'Codex', kind: 'codex', available: true },
            ],
          }),
        },
      },
      switchEngine: async (payload) => {
        switchCalls.push(payload)
        return { ok: true, sessionId: 'fleet-acp-codex-handoff' }
      },
    }

    harness.render(FleetModelEngineOptions, props)
    await flushMicrotasks()
    const tree = harness.render(FleetModelEngineOptions, props)
    const trigger = collectNodes(tree, (n) => n.type === 'button' && n.props?.['data-fleet-engine-trigger'] === 'true')[0]
    trigger.props.onClick()
    const openTree = harness.render(FleetModelEngineOptions, props)
    const menuItems = collectNodes(openTree, (n) => typeof n.props?.['data-fleet-menu-item'] === 'string')
    const ids = menuItems.map((n) => n.props['data-fleet-menu-item'])

    assert.equal(ids.some((id) => id.startsWith('herdr:')), false, 'must have zero herdr:* submenu items')
    // V26: this conversation already runs on Claude Code, so only the OTHER engines are switch targets.
    assert.equal(ids.includes('handoff:claude'), false, 'the current engine is not offered as a switch target')
    assert.ok(ids.includes('acp:claude'), 'but it can still be started as a new conversation')
    assert.ok(ids.includes('handoff:codex'))
    assert.ok(extractText(openTree).includes('当前对话改用…（续接上下文）'))
    assert.ok(extractText(openTree).includes('新开会话'))
    assert.equal(extractText(openTree).includes('已安装'), false, 'the 已安装 tag is gone')

    const handoffCodex = menuItems.find((n) => n.props['data-fleet-menu-item'] === 'handoff:codex')
    handoffCodex.props.onClick()
    await flushMicrotasks()
    assert.equal(switchCalls.length, 1)
    assert.equal(switchCalls[0].mode, 'handoff')
    assert.equal(switchCalls[0].presetId, 'codex')
    harness.unmount()
  })

  it('pane-view.jsx no longer calls bridgePaneToNativeSession or renders 打开原生对话, and CSS budgets hold', () => {
    const paneSrc = readSource('src/fleet/pane-view.jsx')
    assert.equal(paneSrc.includes('bridgePaneToNativeSession'), false, 'pane-view.jsx must not reference bridgePaneToNativeSession')
    assert.equal(paneSrc.includes('打开原生对话'), false, 'pane-view.jsx must not render 打开原生对话')
    assert.ok(paneSrc.includes('data-pane-surface-toggle="true"'), 'pane-view.jsx must retain 对话流/终端/Diff toggle')
    assert.ok(paneSrc.includes('onHandoffContinue'), 'pane-view.jsx must retain 带上下文开新对话 handoff')

    // CSS budgets & hard rules
    const stylesDir = path.join(ROOT, 'src/ui/styles')
    const cssFiles = readdirSync(stylesDir).filter((f) => f.endsWith('.css'))
    assert.equal(cssFiles.length, 13, 'must keep strictly 13 CSS files')
    let totalCssBytes = 0
    for (const file of cssFiles) {
      const size = statSync(path.join(stylesDir, file)).size
      totalCssBytes += size
      if (file === '12d-composer.css') {
        assert.ok(size <= 4100, `12d-composer.css must be <= 4100 B (got ${size})`)
      }
      if (file !== '00-tokens.css') {
        const content = readFileSync(path.join(stylesDir, file), 'utf8')
        assert.equal(content.includes('--dsw-'), false, `${file} must not contain --dsw-*`)
        assert.equal(content.includes('backdrop-filter'), false, `${file} must not contain backdrop-filter`)
      }
    }
    assert.ok(totalCssBytes <= 198000, `total CSS must be <= 198000 B (got ${totalCssBytes})`)

    const alertSrc = readSource('src/bridge/acp-inline-alert.jsx')
    assert.doesNotMatch(alertSrc, /<select\b/u)
    assert.doesNotMatch(alertSrc, /backdropFilter|backdrop-filter/u)
    assert.doesNotMatch(alertSrc, /[😀-🙏🌀-🫿]/u)
  })
})
