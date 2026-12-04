import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { before, beforeEach, describe, it } from 'node:test'
import vm from 'node:vm'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import {
  applyServerBindingsPayload,
  applySharedSnapshotForTest,
  authenticateBridgedAcp,
  describeImportJob,
  dismissBridgeNotice,
  getBridgeSessionDescriptor,
  hasBridgeDisconnect,
  isBridgeNoticeDismissed,
  isReadonlyBinding,
  listBridgeBindings,
  patchBridgeBinding,
  resetBridgeStoreForTest,
  runBridgedHistoryImport,
  sendBridgedPrompt,
  subscribeBridgeStore,
} from '../src/bridge/fleet-bridge-store.js'

const plain = (value) => JSON.parse(JSON.stringify(value))
const flushMicrotasks = async (rounds = 10) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

const acpBinding = (sessionId, extra = {}) => ({
  sessionId,
  paneId: `acp:${sessionId.replace(/^fleet-acp-/, '')}`,
  runtime: 'acp',
  title: 'OpenCode',
  cwd: '/workspace/demo',
  status: 'done',
  running: false,
  hidden: false,
  ...extra,
})

/* ------------------------------------------------------------------------------------------------- store (logic) */

describe('V26 bridge store: quiet idle, notice dismissal, import jobs', () => {
  beforeEach(() => {
    resetBridgeStoreForTest()
  })

  it('recognises read-only copies and recorded disconnects, and nothing else', () => {
    for (const binding of [{ mode: 'archive' }, { readonly: true }, { importMode: 'readonly' }, { recovery: { level: 'readonly' } }]) {
      assert.equal(isReadonlyBinding(binding), true)
    }
    for (const binding of [null, undefined, {}, { mode: 'live' }, { recovery: { level: 'L1a' } }]) {
      assert.equal(isReadonlyBinding(binding), false)
    }
    assert.equal(hasBridgeDisconnect({ disconnect: { kind: 'send-failed', at: 1 } }), true)
    assert.equal(hasBridgeDisconnect({ disconnect: null }), false)
    assert.equal(hasBridgeDisconnect({ status: 'disconnected', bridgeState: 'offline' }), false, 'not running is not disconnected')
    assert.equal(hasBridgeDisconnect(null), false)
  })

  it('records a failed send that could not reach the agent as a disconnect, and clears it on the next good send', async () => {
    applyServerBindingsPayload({ ok: true, bindings: [acpBinding('fleet-acp-q-1', { running: true, status: 'idle' })] })
    applySharedSnapshotForTest({ state: { panes: [{ id: 'acp:q-1', source: 'acp', engine: 'acp', status: 'idle', revision: 1 }] } })
    const clientWith = (result) => ({ panes: { act: async () => result } })

    // A refusal is not a disconnect.
    const refused = await sendBridgedPrompt('fleet-acp-q-1', 'hi', { client: clientWith({ ok: false, reason: 'policy-denied', message: 'no' }) })
    assert.equal(refused.ok, false)
    assert.equal(hasBridgeDisconnect(getBridgeSessionDescriptor('fleet-acp-q-1')), false)

    // The agent being unreachable is.
    const lost = await sendBridgedPrompt('fleet-acp-q-1', 'hi', { client: clientWith({ ok: false, reason: 'herdr-offline', message: 'process is gone' }) })
    assert.equal(lost.ok, false)
    const marked = getBridgeSessionDescriptor('fleet-acp-q-1')
    assert.equal(hasBridgeDisconnect(marked), true)
    assert.equal(marked.disconnect.kind, 'send-failed')
    assert.equal(marked.disconnect.message, 'process is gone')

    // A send that goes through clears it.
    const sent = await sendBridgedPrompt('fleet-acp-q-1', 'hi again', { client: clientWith({ ok: true }) })
    assert.equal(sent.ok, true)
    assert.equal(hasBridgeDisconnect(getBridgeSessionDescriptor('fleet-acp-q-1')), false)
  })

  it('keeps a dismissed notice dismissed for the page lifetime, per session and per kind', () => {
    assert.equal(isBridgeNoticeDismissed('fleet-acp-a', 'degraded'), false)
    assert.equal(dismissBridgeNotice('fleet-acp-a', 'degraded'), true)
    assert.equal(dismissBridgeNotice('fleet-acp-a', 'degraded'), false, 'dismissing twice is a no-op')
    assert.equal(isBridgeNoticeDismissed('fleet-acp-a', 'degraded'), true)
    assert.equal(isBridgeNoticeDismissed('fleet-acp-a', 'partial'), false, 'another kind of notice is its own thing')
    assert.equal(isBridgeNoticeDismissed('fleet-acp-b', 'degraded'), false, 'another session is its own thing')

    // Fresh server bindings (a refresh, a session switch) do not resurrect it.
    applyServerBindingsPayload({ ok: true, bindings: [acpBinding('fleet-acp-a', { recovery: { level: 'L3' } })] })
    applyServerBindingsPayload({ ok: true, bindings: [acpBinding('fleet-acp-a', { recovery: { level: 'L3' } })] })
    assert.equal(isBridgeNoticeDismissed('fleet-acp-a', 'degraded'), true)
    assert.equal(dismissBridgeNotice('', 'degraded'), false, 'no session, nothing to remember')

    resetBridgeStoreForTest()
    assert.equal(isBridgeNoticeDismissed('fleet-acp-a', 'degraded'), false, 'a new page starts clean')
  })

  it('merges a server binding patch at once and tells subscribers', () => {
    applyServerBindingsPayload({ ok: true, bindings: [acpBinding('fleet-acp-ro-1', { mode: 'archive', family: 'claude', nativeSessionId: 'n-1' })] })
    let notified = 0
    const unsubscribe = subscribeBridgeStore(() => { notified += 1 })
    assert.equal(listBridgeBindings().find((b) => b.sessionId === 'fleet-acp-ro-1').mode, 'archive')

    assert.equal(patchBridgeBinding('fleet-acp-ro-1', { mode: 'live', recovery: { level: 'L1b', resumedVia: 'session/load' }, disconnect: null }), true)
    const upgraded = listBridgeBindings().find((b) => b.sessionId === 'fleet-acp-ro-1')
    assert.equal(upgraded.mode, 'live')
    assert.equal(upgraded.recovery.resumedVia, 'session/load')
    assert.equal(upgraded.nativeSessionId, 'n-1', 'a patch keeps what it does not mention')
    assert.ok(notified >= 1)
    assert.equal(isReadonlyBinding(upgraded), false)

    assert.equal(patchBridgeBinding('', { mode: 'live' }), false)
    unsubscribe()
  })

  it('words an import job: determinate while mirroring, indeterminate while the engine comes back', () => {
    assert.deepEqual(plain(describeImportJob(null)), { label: '', ratio: null })
    assert.deepEqual(plain(describeImportJob({ status: 'running', phase: 'importing' })), { label: '正在回填历史…', ratio: null })
    assert.deepEqual(plain(describeImportJob({ status: 'running', phase: 'importing', done: 120, total: 200 })), { label: '回填 120 / 200 轮', ratio: 0.6 })
    assert.deepEqual(plain(describeImportJob({ status: 'running', phase: 'resolving', done: 200, total: 200 })), { label: '正在恢复 ACP 会话…', ratio: null })
    assert.deepEqual(plain(describeImportJob({ status: 'done', phase: 'done', done: 200, total: 200 })), { label: '回填 200 / 200 轮', ratio: 1 })
    assert.equal(describeImportJob({ status: 'running', phase: 'importing', done: 999, total: 200 }).ratio, 1, 'never past full')
  })

  describe('runBridgedHistoryImport', () => {
    const body = { key: 'claude:sess-1', mode: 'continue', workspacePath: '/workspace/demo', historyTurns: 200 }
    const makeSleep = () => {
      const delays = []
      return { delays, sleep: async (ms) => { delays.push(ms) } }
    }

    it('asks for a background job, follows it with a backing-off poll, and reports determinate progress', async () => {
      const bodies = []
      const polled = []
      const script = [
        { ok: true, status: 'running', phase: 'importing', done: 40, total: 200 },
        { ok: true, status: 'running', phase: 'importing', done: 120, total: 200 },
        { ok: true, status: 'running', phase: 'resolving', done: 200, total: 200 },
        { ok: true, status: 'running', phase: 'resolving', done: 200, total: 200 },
        { ok: true, status: 'running', phase: 'resolving', done: 200, total: 200 },
        {
          ok: true,
          status: 'done',
          phase: 'done',
          done: 200,
          total: 200,
          sessionId: 'fleet-acp-claude-9',
          resumedVia: 'session/load',
          historyState: 'partial',
          binding: { sessionId: 'fleet-acp-claude-9', mode: 'live', recovery: { level: 'L1b', resumedVia: 'session/load' }, historyState: 'partial' },
        },
      ]
      const acp = {
        importHistory: async (payload) => { bodies.push(plain(payload)); return { ok: true, importId: 'imp-1', status: 'running' } },
        getImport: async (id) => { polled.push(id); return script[Math.min(polled.length - 1, script.length - 1)] },
      }
      const labels = []
      const { delays, sleep } = makeSleep()
      applyServerBindingsPayload({ ok: true, bindings: [acpBinding('fleet-acp-claude-9', { mode: 'archive' })] })

      const result = await runBridgedHistoryImport(body, {
        acp,
        sleep,
        onProgress: (job) => labels.push(describeImportJob(job).label),
      })

      assert.deepEqual(bodies, [{ ...body, async: true }], 'the caller body is passed through, plus async:true')
      assert.deepEqual(polled, ['imp-1', 'imp-1', 'imp-1', 'imp-1', 'imp-1', 'imp-1'])
      assert.deepEqual(delays, [250, 375, 563, 845, 1000, 1000], '250 ms backing off to a 1 s ceiling')
      assert.deepEqual(labels, [
        '正在回填历史…',
        '回填 40 / 200 轮',
        '回填 120 / 200 轮',
        '正在恢复 ACP 会话…',
        '正在恢复 ACP 会话…',
        '正在恢复 ACP 会话…',
        '回填 200 / 200 轮',
      ])
      assert.equal(result.ok, true)
      assert.equal(result.sessionId, 'fleet-acp-claude-9')
      assert.equal(result.resumedVia, 'session/load')
      assert.equal(result.historyState, 'partial')
      const merged = listBridgeBindings().find((b) => b.sessionId === 'fleet-acp-claude-9')
      assert.equal(merged.mode, 'live', 'the binding the job returned is merged into the store at once')
      assert.equal(isReadonlyBinding(merged), false)
    })

    it('treats a synchronous answer (older backend, plain reuse) as already final, without polling', async () => {
      const { delays, sleep } = makeSleep()
      let polls = 0
      const result = await runBridgedHistoryImport(body, {
        sleep,
        acp: {
          importHistory: async () => ({ ok: true, sessionId: 'fleet-acp-claude-1', state: 'live', recovery: { level: 'L1a', resumedVia: 'session/resume' } }),
          getImport: async () => { polls += 1; return { ok: true } },
        },
      })
      assert.equal(result.ok, true)
      assert.equal(result.sessionId, 'fleet-acp-claude-1')
      assert.equal(result.recovery.resumedVia, 'session/resume')
      assert.equal(polls, 0)
      assert.deepEqual(delays, [])
    })

    it('settles needs-auth, failure and an unsupported backend as ok:false with the reason a UI needs', async () => {
      const { sleep } = makeSleep()
      const needsAuth = await runBridgedHistoryImport(body, {
        sleep,
        acp: {
          importHistory: async () => ({ ok: true, importId: 'imp-a', status: 'running' }),
          getImport: async () => ({
            ok: true, status: 'failed', state: 'needs-auth', phase: 'needs-auth',
            error: { reason: 'auth-required', message: 'Authentication required', authMethods: [{ id: 'oauth', name: 'OAuth' }] },
          }),
        },
      })
      assert.equal(needsAuth.ok, false)
      assert.equal(needsAuth.state, 'needs-auth')
      assert.equal(needsAuth.reason, 'auth-required')
      assert.equal(needsAuth.error.authMethods[0].id, 'oauth')

      const syncNeedsAuth = await runBridgedHistoryImport(body, {
        sleep,
        acp: { importHistory: async () => ({ ok: false, state: 'needs-auth', error: { reason: 'auth-required', message: 'login first' } }) },
      })
      assert.equal(syncNeedsAuth.ok, false)
      assert.equal(syncNeedsAuth.state, 'needs-auth')
      assert.equal(syncNeedsAuth.message, 'login first')

      const failed = await runBridgedHistoryImport(body, {
        sleep,
        acp: {
          importHistory: async () => ({ ok: true, importId: 'imp-f', status: 'running' }),
          getImport: async () => ({ ok: true, status: 'failed', phase: 'failed', error: { reason: 'cli-not-found', message: 'claude is not installed' } }),
        },
      })
      assert.equal(failed.ok, false)
      assert.equal(failed.reason, 'cli-not-found')
      assert.equal(failed.message, 'claude is not installed')

      const rejected = await runBridgedHistoryImport(body, { sleep, acp: { importHistory: async () => ({ ok: false, reason: 'unknown-history-key', message: '没有这条历史' }) } })
      assert.equal(rejected.ok, false)
      assert.equal(rejected.reason, 'unknown-history-key')

      const unsupported = await runBridgedHistoryImport(body, { acp: {} })
      assert.equal(unsupported.ok, false)
      assert.equal(unsupported.reason, 'unsupported')
    })

    it('stops following when cancelled, when the job cannot be polled, or when it takes too long', async () => {
      const { sleep } = makeSleep()
      const running = { ok: true, importId: 'imp-r', status: 'running' }

      let cancelAfter = 1
      const cancelled = await runBridgedHistoryImport(body, {
        sleep,
        isCancelled: () => (cancelAfter -= 1) < 0,
        acp: { importHistory: async () => running, getImport: async () => ({ ok: true, status: 'running', phase: 'importing', done: 1, total: 9 }) },
      })
      assert.equal(cancelled.ok, false)
      assert.equal(cancelled.cancelled, true)

      let polls = 0
      const lost = await runBridgedHistoryImport(body, {
        sleep,
        acp: { importHistory: async () => running, getImport: async () => { polls += 1; return { ok: false, reason: 'unknown-import' } } },
      })
      assert.equal(lost.ok, false)
      assert.equal(lost.reason, 'poll-failed')
      assert.equal(polls, 3, 'three failed polls in a row end the wait')

      const slow = await runBridgedHistoryImport(body, {
        sleep,
        maxWaitMs: -1,
        acp: { importHistory: async () => running, getImport: async () => ({ ok: true, status: 'running' }) },
      })
      assert.equal(slow.ok, false)
      assert.equal(slow.timedOut, true)
    })
  })

  describe('authenticateBridgedAcp', () => {
    it('prefers an injected handler, then the caller\'s client, then the bridge transport, and says so when there is none', async () => {
      const calls = []
      const record = (label) => async (id, payload) => { calls.push([label, id, plain(payload)]); return { ok: true } }

      const injected = await authenticateBridgedAcp('acp:codex-3', {
        methodId: 'oauth',
        onAuthenticate: record('injected'),
        client: { acp: { authenticateAcpSession: record('client') } },
        transport: { authenticateAcpSession: record('transport') },
      })
      assert.equal(injected.ok, true)

      await authenticateBridgedAcp('acp:codex-3', {
        methodId: 'key',
        client: { acp: { authenticateAcpSession: record('client') } },
        transport: { authenticateAcpSession: record('transport') },
      })
      await authenticateBridgedAcp('acp:codex-3', {
        client: { acp: {} },
        transport: { authenticateAcpSession: record('transport') },
      })
      assert.deepEqual(calls, [
        ['injected', 'acp:codex-3', { methodId: 'oauth' }],
        ['client', 'acp:codex-3', { methodId: 'key' }],
        ['transport', 'acp:codex-3', {}],
      ])

      const none = await authenticateBridgedAcp('acp:codex-3', { transport: {}, client: { acp: {} } })
      assert.equal(none.ok, false)
      assert.ok(none.message)
    })
  })
})

/* ------------------------------------------------------------------------------------------ components (render) */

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
    useState(initial) {
      const idx = stateIdx++
      if (!(idx in states)) states[idx] = typeof initial === 'function' ? initial() : initial
      return [states[idx], (next) => { states[idx] = typeof next === 'function' ? next(states[idx]) : next }]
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
  React.default = React

  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  const seeds = {
    react: React,
    'react-dom': { createPortal: (node) => node },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment },
    '@deepseek-ai/dsh-client-ui-primitives': {},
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
  if (Array.isArray(node)) return node.map(extractText).join(' ')
  if (typeof node === 'object' && node.props?.children !== undefined) return extractText(node.props.children)
  return ''
}

const byAttr = (tree, attr, value = 'true') => collectNodes(tree, (n) => n.props?.[attr] === value)

describe('V26 inline alert and sidebar, store-driven', { skip: !hasBun && 'bun is not installed' }, () => {
  let entryDir
  let bundleCode

  before(() => {
    // One bundle holds the store, the alert and the sidebar slots, so they share a single store instance.
    entryDir = mkdtempSync(path.join(tmpdir(), 'v26-acp-quiet-'))
    const entry = path.join(entryDir, 'entry.js')
    const at = (rel) => JSON.stringify(path.join(ROOT, rel))
    writeFileSync(entry, [
      `export { applyServerBindingsPayload, applySharedSnapshotForTest, resetBridgeStoreForTest, dismissBridgeNotice, isBridgeNoticeDismissed, registerBridgeNativeDshStarter } from ${at('src/bridge/fleet-bridge-store.js')}`,
      `export { AcpInlineAlert, resolveForkContextText } from ${at('src/bridge/acp-inline-alert.jsx')}`,
      `export { FleetSidebarSessionLeading, FleetSidebarSessionTrailing } from ${at('src/bridge/sidebar-workspace-slots.jsx')}`,
    ].join('\n'))
    const built = build(['--entry', entry, '--no-legacy'])
    rmSync(entryDir, { recursive: true, force: true })
    assert.equal(built.status, 0, built.stderr)
    bundleCode = built.code
  })

  const load = () => {
    const harness = createHookHarness()
    let handoff
    // No timers in this sandbox: the import poll's sleep resolves at once, so each poll is one microtask round.
    const sandbox = { window: { __ModuleLoader__: { load: (h) => { handoff = h } } } }
    vm.createContext(sandbox)
    new vm.Script(bundleCode, { filename: 'v26-quiet-idle.bundle.js' }).runInContext(sandbox)
    assert.ok(handoff, 'bundle must hand off its module')
    const plugin = handoff.factory((spec) => {
      if (Object.hasOwn(harness.seeds, spec)) return harness.seeds[spec]
      throw new Error(`client-modules: require("${spec}") missed the module table`)
    })
    plugin.resetBridgeStoreForTest()
    return { harness, plugin }
  }

  it('says nothing for an ACP session that is merely not running, and 已断开 · 重连 only after a recorded failure', async () => {
    const { harness, plugin } = load()
    const { AcpInlineAlert } = plugin
    plugin.applyServerBindingsPayload({ ok: true, bindings: [acpBinding('fleet-acp-idle-1')] })
    plugin.applySharedSnapshotForTest({ state: { panes: [] } })

    assert.equal(harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-idle-1' }), null, 'quiet idle: zero DOM nodes')

    // The process died under a running turn: the host records it on the binding.
    plugin.applyServerBindingsPayload({
      ok: true,
      bindings: [acpBinding('fleet-acp-idle-1', { disconnect: { kind: 'exited-while-running', at: 1, message: 'killed' } })],
    })
    const reconnects = []
    const props = {
      sessionId: 'fleet-acp-idle-1',
      onReconnect: async (sid) => { reconnects.push(sid); return { ok: true } },
    }
    const bar = harness.render(AcpInlineAlert, props)
    assert.equal(bar.props['data-fleet-inline-alert'], 'disconnected')
    assert.ok(extractText(bar).includes('已断开'))
    assert.ok(extractText(bar).includes('重连'))
    assert.equal(extractText(bar).includes('ACP 进程已断开'), false, 'the old, false-alarm copy is gone')

    await byAttr(bar, 'data-fleet-inline-reconnect')[0].props.onClick()
    await flushMicrotasks()
    assert.deepEqual(reconnects, ['fleet-acp-idle-1'])
    assert.equal(harness.render(AcpInlineAlert, props), null, 'a successful reconnect clears the bar at once')
    harness.unmount()
  })

  it('remembers a dismissed 摘要续聊 bar per session for the page lifetime', () => {
    const { harness, plugin } = load()
    const { AcpInlineAlert } = plugin
    const l3 = { recovery: { level: 'L3', resumedVia: 'summary' }, state: 'degraded' }
    plugin.applyServerBindingsPayload({ ok: true, bindings: [acpBinding('fleet-acp-l3-a', l3), acpBinding('fleet-acp-l3-b', l3)] })
    plugin.applySharedSnapshotForTest({ state: { panes: [] } })

    const barA = harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-l3-a' })
    assert.equal(barA.props['data-fleet-inline-alert'], 'degraded')
    byAttr(barA, 'data-fleet-inline-degraded-dismiss')[0].props.onClick()
    assert.equal(harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-l3-a' }), null)

    // Switching away and back: still dismissed. Another session is unaffected.
    assert.equal(harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-l3-b' }).props['data-fleet-inline-alert'], 'degraded')
    assert.equal(harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-l3-a' }), null, 'dismissal survives a session switch')
    harness.unmount()
  })

  it('tells that earlier turns are folded when a history import was partial', () => {
    const { harness, plugin } = load()
    const { AcpInlineAlert } = plugin
    plugin.applyServerBindingsPayload({
      ok: true,
      bindings: [acpBinding('fleet-acp-partial-1', { historyState: 'partial', truncatedTurns: 36, recovery: { level: 'L1a', resumedVia: 'session/resume' } })],
    })
    plugin.applySharedSnapshotForTest({ state: { panes: [] } })
    const bar = harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-partial-1' })
    assert.equal(bar.props['data-fleet-inline-alert'], 'partial')
    assert.ok(extractText(bar).includes('较早的 36 轮已折叠'))
    byAttr(bar, 'data-fleet-inline-partial-dismiss')[0].props.onClick()
    assert.equal(harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-partial-1' }), null)
    harness.unmount()
  })

  it('upgrades a read-only copy in place with visible progress when 续聊 is pressed', async () => {
    const { harness, plugin } = load()
    const { AcpInlineAlert } = plugin
    plugin.applyServerBindingsPayload({
      ok: true,
      bindings: [acpBinding('fleet-acp-ro-9', { mode: 'archive', family: 'claude', nativeSessionId: 'sess-ro-9', title: '修复回放' })],
    })
    plugin.applySharedSnapshotForTest({ state: { panes: [] } })

    const importBodies = []
    const stepResolvers = []
    const apiClient = {
      acp: {
        importHistory: async (body) => { importBodies.push(plain(body)); return { ok: true, importId: 'imp-9', status: 'running' } },
        getImport: () => new Promise((resolve) => { stepResolvers.push(resolve) }),
      },
    }
    const props = { sessionId: 'fleet-acp-ro-9', apiClient }

    const ro = harness.render(AcpInlineAlert, props)
    assert.equal(ro.props['data-fleet-inline-alert'], 'readonly')
    const pressed = byAttr(ro, 'data-fleet-inline-continue')[0].props.onClick()
    await flushMicrotasks()

    assert.deepEqual(importBodies, [{ key: 'claude:sess-ro-9', mode: 'continue', workspacePath: '/workspace/demo', async: true }])
    let tree = harness.render(AcpInlineAlert, props)
    assert.equal(tree.props['aria-busy'], 'true')
    assert.equal(byAttr(tree, 'data-fleet-inline-progress').length, 1, 'progress is visible from the first moment')
    assert.ok(extractText(tree).includes('正在回填历史…'))

    stepResolvers.shift()({ ok: true, status: 'running', phase: 'importing', done: 120, total: 200 })
    await flushMicrotasks()
    tree = harness.render(AcpInlineAlert, props)
    assert.ok(extractText(tree).includes('回填 120 / 200 轮'))
    const bar = byAttr(tree, 'role', 'progressbar')[0]
    assert.equal(bar.props['aria-valuenow'], 60)
    assert.equal(byAttr(tree, 'data-fleet-inline-continue')[0].props.disabled, true, 'no double submit while it runs')

    stepResolvers.shift()({
      ok: true,
      status: 'done',
      phase: 'done',
      done: 200,
      total: 200,
      sessionId: 'fleet-acp-ro-9',
      resumedVia: 'session/load',
      binding: { sessionId: 'fleet-acp-ro-9', mode: 'live', recovery: { level: 'L1b', resumedVia: 'session/load' }, disconnect: null },
    })
    await pressed
    await flushMicrotasks()
    assert.equal(harness.render(AcpInlineAlert, props), null, 'the same session is live now: no read-only bar, no noise')
    harness.unmount()
  })

  it('shows a failed upgrade inline and keeps the copy read-only', async () => {
    const { harness, plugin } = load()
    const { AcpInlineAlert } = plugin
    plugin.applyServerBindingsPayload({
      ok: true,
      bindings: [acpBinding('fleet-acp-ro-8', { mode: 'archive', family: 'claude', nativeSessionId: 'sess-ro-8' })],
    })
    plugin.applySharedSnapshotForTest({ state: { panes: [] } })
    const props = {
      sessionId: 'fleet-acp-ro-8',
      apiClient: { acp: { importHistory: async () => ({ ok: false, reason: 'cli-not-found', message: '没有找到 claude 命令' }) } },
    }
    const ro = harness.render(AcpInlineAlert, props)
    await byAttr(ro, 'data-fleet-inline-continue')[0].props.onClick()
    await flushMicrotasks()
    const after = harness.render(AcpInlineAlert, props)
    assert.equal(after.props['data-fleet-inline-alert'], 'readonly')
    assert.ok(extractText(after).includes('没有找到 claude 命令'))
    harness.unmount()
  })

  it('forks to DSH native with the copy summary through onForkToNative, and falls back to starting a blank chat', () => {
    const { harness, plugin } = load()
    const { AcpInlineAlert, resolveForkContextText } = plugin
    plugin.applyServerBindingsPayload({
      ok: true,
      bindings: [
        acpBinding('fleet-acp-fork-1', { mode: 'archive', title: 'Refactor plan', forkContext: '## 先前对话摘要\n用户想重构 parser。' }),
        acpBinding('fleet-acp-fork-2', { mode: 'archive', pendingHandoffContext: 'handoff summary' }),
        acpBinding('fleet-acp-fork-3', { mode: 'archive', cwd: '/workspace/blank' }),
      ],
    })
    plugin.applySharedSnapshotForTest({ state: { panes: [] } })

    assert.equal(resolveForkContextText({ forkContext: 'a', pendingHandoffContext: 'b' }), 'a')
    assert.equal(resolveForkContextText({ forkContext: '  ', pendingHandoffContext: 'b' }), 'b')
    assert.equal(resolveForkContextText({}), '')
    assert.equal(resolveForkContextText(null), '')

    const forks = []
    const onForkToNative = (payload) => forks.push(plain(payload))
    byAttr(harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-fork-1', onForkToNative }), 'data-fleet-inline-fork')[0].props.onClick()
    byAttr(harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-fork-2', onForkToNative }), 'data-fleet-inline-fork')[0].props.onClick()
    assert.deepEqual(forks, [
      { sessionId: 'fleet-acp-fork-1', contextText: '## 先前对话摘要\n用户想重构 parser。', cwd: '/workspace/demo', title: 'Refactor plan' },
      { sessionId: 'fleet-acp-fork-2', contextText: 'handoff summary', cwd: '/workspace/demo', title: 'OpenCode' },
    ])

    // No injected handler: today's behavior, a new native chat in the copy's workspace.
    const started = []
    plugin.registerBridgeNativeDshStarter((cwd) => { started.push(cwd); return { ok: true } })
    byAttr(harness.render(AcpInlineAlert, { sessionId: 'fleet-acp-fork-3' }), 'data-fleet-inline-fork')[0].props.onClick()
    assert.deepEqual(started, ['/workspace/blank'])
    harness.unmount()
  })

  it('marks resumed sessions 已续接 next to the 摘要续聊 and 只读 tags, and filters on the attributes the CSS selects', () => {
    const { harness, plugin } = load()
    const { FleetSidebarSessionTrailing, FleetSidebarSessionLeading } = plugin
    plugin.applyServerBindingsPayload({
      ok: true,
      bindings: [
        acpBinding('fleet-acp-s-resume', { recovery: { level: 'L1a', resumedVia: 'session/resume' } }),
        acpBinding('fleet-acp-s-load', { recovery: { level: 'L1b', resumedVia: 'session/load' } }),
        acpBinding('fleet-acp-s-l3', { recovery: { level: 'L3', resumedVia: 'summary' }, state: 'degraded' }),
        acpBinding('fleet-acp-s-ro', { mode: 'archive' }),
        acpBinding('fleet-acp-s-plain'),
      ],
    })
    plugin.applySharedSnapshotForTest({ state: { panes: [] } })

    const badgesOf = (sessionId) => byAttr(harness.render(FleetSidebarSessionTrailing, { sessionId }), 'data-fl-semantic-badge', 'l1').length
    assert.equal(badgesOf('fleet-acp-s-resume'), 1)
    assert.equal(badgesOf('fleet-acp-s-load'), 1)
    const resumedTree = harness.render(FleetSidebarSessionTrailing, { sessionId: 'fleet-acp-s-resume' })
    assert.ok(extractText(resumedTree).includes('已续接'))

    const l3Tree = harness.render(FleetSidebarSessionTrailing, { sessionId: 'fleet-acp-s-l3' })
    assert.equal(byAttr(l3Tree, 'data-fl-semantic-badge', 'l1').length, 0, 'L3 is not a resume, it is the summary tag')
    assert.equal(byAttr(l3Tree, 'data-fl-semantic-badge', 'l3').length, 1)
    assert.ok(extractText(l3Tree).includes('摘要续聊'))

    const roTree = harness.render(FleetSidebarSessionTrailing, { sessionId: 'fleet-acp-s-ro' })
    assert.equal(byAttr(roTree, 'data-fl-semantic-badge', 'readonly').length, 1)
    assert.equal(byAttr(roTree, 'data-fl-semantic-badge', 'l1').length, 0)
    assert.equal(badgesOf('fleet-acp-s-plain'), 0, 'an ordinary live session carries no marker')

    // The sidebar filter CSS selects [data-fl-status] / [data-fl-tag-match] on the host row; the leading slot sets them.
    const attrs = {}
    const row = { setAttribute: (name, value) => { attrs[name] = value } }
    const el = { closest: (selector) => (selector === '[data-row-key]' ? row : null) }
    const leading = harness.render(FleetSidebarSessionLeading, { sessionId: 'fleet-acp-s-plain' })
    const ref = collectNodes(leading, (n) => n.props?.ref)[0].props.ref
    ref.current = el
    // A status change re-runs the effect that stamps the row.
    plugin.applyServerBindingsPayload({ ok: true, bindings: [acpBinding('fleet-acp-s-plain', { status: 'blocked', running: true })] })
    harness.render(FleetSidebarSessionLeading, { sessionId: 'fleet-acp-s-plain' })
    assert.equal(attrs['data-fl-status'], 'blocked')
    assert.equal(attrs['data-fl-tag-match'], 'true')
    assert.equal(Object.hasOwn(attrs, 'data-fl-match-status'), false, 'the old, inert attribute names are gone')
    assert.equal(Object.hasOwn(attrs, 'data-fl-match-tags'), false)
    harness.unmount()
  })

  it('has no undefined tone tokens and no stale attribute names in the sources', () => {
    for (const rel of ['src/bridge/sidebar-workspace-slots.jsx', 'src/bridge/acp-history-picker.jsx', 'src/bridge/acp-inline-alert.jsx', 'src/bridge/model-engine-options.jsx']) {
      const src = readFileSync(path.join(ROOT, rel), 'utf8')
      assert.doesNotMatch(src, /--fl-tone-(warn|ok)\b/u, `${rel} must only use defined tone tokens`)
    }
    const sidebar = readFileSync(path.join(ROOT, 'src/bridge/sidebar-workspace-slots.jsx'), 'utf8')
    assert.doesNotMatch(sidebar, /data-fl-match-status|data-fl-match-tags/u)
    assert.ok(sidebar.includes('data-fl-status') && sidebar.includes('data-fl-tag-match'))
  })
})
