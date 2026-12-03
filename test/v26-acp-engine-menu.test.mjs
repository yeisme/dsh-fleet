import { before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'

const SLOT_SOURCE_PATH = join(ROOT, 'src/bridge/model-engine-options.jsx')

const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}
const clonePlain = (value) => JSON.parse(JSON.stringify(value))
/** Arrays built inside the bundle's vm context are of another realm; compare plain copies. */
const plain = (value) => clonePlain(value)

/** A document that is just enough for the engine menu: styles injection plus recorded key/mouse listeners. */
function createFakeDocument() {
  const listeners = []
  return {
    head: { appendChild: (el) => el },
    documentElement: { setAttribute() {} },
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: (tag) => ({ tagName: tag, setAttribute() {}, textContent: '' }),
    addEventListener(type, fn, capture) { listeners.push({ type, fn, capture: Boolean(capture) }) },
    removeEventListener(type, fn, capture) {
      const at = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === Boolean(capture))
      if (at >= 0) listeners.splice(at, 1)
    },
    count: (type) => listeners.filter((l) => l.type === type).length,
    /** Fire `type` at the capture-phase listeners (they run first), then the bubble ones, until one stops it. */
    dispatch(type, ev) {
      const ordered = [...listeners.filter((l) => l.type === type && l.capture), ...listeners.filter((l) => l.type === type && !l.capture)]
      for (const l of ordered) {
        l.fn(ev)
        if (ev.propagationStopped) break
      }
      return ev
    },
  }
}

function keyEvent(key, extra = {}) {
  return {
    key,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() { this.propagationStopped = true },
    ...extra,
  }
}

function loadBundle(code, seeds, { fileName = 'bundle.js', document } = {}) {
  let handoff
  const sandbox = {
    window: { __ModuleLoader__: { load: (h) => { handoff = h } } },
    ...(document ? { document } : {}),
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

const itemIds = (tree) => plain(collectNodes(tree, (n) => typeof n.props?.['data-fleet-menu-item'] === 'string').map((n) => n.props['data-fleet-menu-item']))
const itemById = (tree, id) => collectNodes(tree, (n) => n.props?.['data-fleet-menu-item'] === id)[0]
const activeIds = (tree) => plain(collectNodes(tree, (n) => n.props?.['data-fl-active'] === 'true').map((n) => n.props['data-fleet-menu-item']))
const skeletonCount = (tree) => collectNodes(tree, (n) => n.props?.['data-fleet-engine-skeleton'] === 'true').length
const triggerOf = (tree) => collectNodes(tree, (n) => n.type === 'button' && n.props?.['data-fleet-engine-trigger'] === 'true')[0]
const noEvent = { stopPropagation() {}, preventDefault() {} }

const PRESETS = [
  { id: 'claude-acp', name: 'Claude Code (ACP)', binary: 'claude-code-acp', kind: 'claude', available: true },
  { id: 'opencode-acp', name: 'OpenCode (ACP)', argv: ['opencode', 'acp'], binary: 'opencode', kind: 'opencode', available: true },
  { id: 'dsh-acp', name: 'DSH (ACP)', binary: 'dsh', kind: 'dsh', available: true },
  { id: 'codex-acp', name: 'Codex (ACP)', binary: 'codex-acp', kind: 'codex', available: false },
]

describe('V26 engine menu (static)', () => {
  const source = readFileSync(SLOT_SOURCE_PATH, 'utf8')

  it('keeps the hard rules: no 已安装 tag, no native select, no emoji, no network literals', () => {
    assert.equal(source.includes('已安装'), false, 'the 已安装 tag is dropped')
    assert.doesNotMatch(source, /<select\b/u)
    assert.doesNotMatch(source, /\bfetch\s*\(/u)
    assert.doesNotMatch(source, /backdrop-?filter|backdropFilter/iu)
    assert.doesNotMatch(source, /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u)
    assert.doesNotMatch(source, /--fl-tone-(warn|ok)\b/u, 'only defined tone tokens')
  })
})

describe('V26 engine menu (data and behavior)', { skip: !hasBun && 'bun is not installed' }, () => {
  let slotBundleCode

  before(() => {
    const slotBuild = build(['--entry', SLOT_SOURCE_PATH, '--no-legacy'])
    assert.equal(slotBuild.status, 0, slotBuild.stderr)
    slotBundleCode = slotBuild.code
  })

  const load = (document) => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(slotBundleCode, harness.seeds, { fileName: 'v26-engine-menu.bundle.js', document })
    return { harness, plugin }
  }

  it('builds three groups: 新开会话, 当前对话改用…（续接上下文） (current engine excluded), 导入历史对话…', () => {
    const { plugin } = load(createFakeDocument())
    const presets = plugin.normalizeInstalledAcpPresets({ presets: PRESETS })
    assert.deepEqual(plain(presets.map((p) => p.id)), ['claude-acp', 'opencode-acp'], 'unavailable and DSH-as-ACP presets are not engines')

    const items = plugin.buildEngineMenuItems({ presets, status: 'ready', currentPresetId: 'claude-acp', hasSession: true })
    const outline = plain(items.map((entry) => entry.type === 'label' ? `# ${entry.text}` : entry.type === 'separator' ? '---' : entry.id))
    assert.deepEqual(outline, [
      '# 新开会话',
      'dsh',
      'acp:claude-acp',
      'acp:opencode-acp',
      '---',
      '# 当前对话改用…（续接上下文）',
      'handoff:opencode-acp',
      '---',
      'import-history',
    ])
    const labelOf = (id) => items.find((entry) => entry.id === id)?.label
    assert.equal(labelOf('dsh'), 'DSH 原生', 'DSH 原生 comes first, as it is')
    assert.equal(labelOf('acp:claude-acp'), '新开 Claude Code 会话', 'the rows say they start a NEW conversation')
    assert.equal(labelOf('acp:opencode-acp'), '新开 OpenCode 会话')
    assert.equal(labelOf('handoff:opencode-acp'), 'OpenCode')
    assert.equal(labelOf('import-history'), '导入历史对话…')
    assert.equal(JSON.stringify(items.map((e) => e.label ?? e.text)).includes('已安装'), false)
  })

  it('has no switch group without a current session, and offers every engine once when none is current', () => {
    const { plugin } = load(createFakeDocument())
    const presets = plugin.normalizeInstalledAcpPresets({ presets: PRESETS })
    const withoutSession = plugin.buildEngineMenuItems({ presets, status: 'ready', hasSession: false })
    assert.equal(withoutSession.some((entry) => String(entry.id).startsWith('handoff:')), false)
    assert.equal(withoutSession.some((entry) => entry.text === '当前对话改用…（续接上下文）'), false)
    assert.ok(withoutSession.some((entry) => entry.id === 'import-history'))

    const native = plugin.buildEngineMenuItems({ presets, status: 'ready', currentPresetId: '', hasSession: true })
    assert.deepEqual(
      plain(native.filter((entry) => String(entry.id).startsWith('handoff:')).map((entry) => entry.id)),
      ['handoff:claude-acp', 'handoff:opencode-acp'],
      'a native DSH conversation can move to any engine',
    )
  })

  it('shows a skeleton while loading and a retry row on failure, never a stuck generic entry', () => {
    const { plugin } = load(createFakeDocument())
    const presets = plugin.normalizeInstalledAcpPresets({ presets: PRESETS })
    const loading = plugin.buildEngineMenuItems({ presets, status: 'loading', hasSession: true })
    assert.deepEqual(plain(loading.map((entry) => entry.type ?? entry.id)), ['label', 'dsh', 'skeleton', 'separator', 'import-history'])
    assert.ok(loading.find((entry) => entry.type === 'skeleton').rows >= 1)

    const fallback = plugin.normalizeInstalledAcpPresets({ presets: [] })
    const failed = plugin.buildEngineMenuItems({ presets: fallback, status: 'error', hasSession: true })
    assert.ok(failed.some((entry) => entry.id === 'retry-list' && entry.label === '无法加载引擎列表 · 重试'))
    assert.ok(failed.some((entry) => entry.id === 'acp:acp-fallback'), 'the generic agent stays usable next to the retry row')
    assert.equal(plugin.ENGINE_MENU_LABELS.loadFailed, '无法加载引擎列表 · 重试')
  })

  it('names engines the way people do and wraps keyboard navigation around', () => {
    const { plugin } = load(createFakeDocument())
    assert.equal(plugin.engineDisplayName({ name: 'Gemini CLI (ACP)' }), 'Gemini CLI')
    assert.equal(plugin.engineDisplayName({ name: 'Codex' }), 'Codex')
    assert.equal(plugin.engineDisplayName({ id: 'x', name: '' }), 'x')

    const ids = ['a', 'b', 'c']
    assert.equal(plugin.nextEngineMenuActiveId(ids, null, 'ArrowDown'), 'a')
    assert.equal(plugin.nextEngineMenuActiveId(ids, null, 'ArrowUp'), 'c')
    assert.equal(plugin.nextEngineMenuActiveId(ids, 'a', 'ArrowDown'), 'b')
    assert.equal(plugin.nextEngineMenuActiveId(ids, 'c', 'ArrowDown'), 'a', 'down wraps to the top')
    assert.equal(plugin.nextEngineMenuActiveId(ids, 'a', 'ArrowUp'), 'c', 'up wraps to the end')
    assert.equal(plugin.nextEngineMenuActiveId(ids, 'b', 'Home'), 'a')
    assert.equal(plugin.nextEngineMenuActiveId(ids, 'b', 'End'), 'c')
    assert.equal(plugin.nextEngineMenuActiveId([], 'a', 'ArrowDown'), null)
    assert.equal(plugin.nextEngineMenuActiveId(ids, 'zz', 'x'), null)
  })

  it('renders a skeleton while the engine list loads, then the groups', async () => {
    const { harness, plugin } = load(createFakeDocument())
    let resolveList
    const apiClient = { acp: { listAcp: () => new Promise((resolve) => { resolveList = resolve }) } }
    const props = { sessionId: 'dsh-native-1', cwd: '/workspace/demo', apiClient, dismiss() {}, reportFailure() {} }

    harness.render(plugin.FleetModelEngineOptions, props)
    await flushMicrotasks()
    assert.equal(typeof resolveList, 'function', 'the list request is in flight')
    triggerOf(harness.render(plugin.FleetModelEngineOptions, props)).props.onClick(noEvent)
    const loadingTree = harness.render(plugin.FleetModelEngineOptions, props)
    assert.ok(skeletonCount(loadingTree) >= 1, 'a skeleton stands in for the engine rows')
    assert.deepEqual(itemIds(loadingTree), ['dsh', 'import-history'], 'only what does not depend on the list is offered')
    assert.equal(extractText(loadingTree).includes('ACP Agent'), false, 'no generic entry flashes before the list is here')

    resolveList({ ok: true, presets: PRESETS })
    await flushMicrotasks()
    const readyTree = harness.render(plugin.FleetModelEngineOptions, props)
    assert.equal(skeletonCount(readyTree), 0)
    assert.deepEqual(itemIds(readyTree), [
      'dsh', 'acp:claude-acp', 'acp:opencode-acp', 'handoff:claude-acp', 'handoff:opencode-acp', 'import-history',
    ])
    const text = extractText(readyTree)
    assert.ok(text.includes('新开会话'))
    assert.ok(text.includes('当前对话改用…（续接上下文）'))
    assert.ok(text.includes('新开 Claude Code 会话'))
    assert.equal(text.includes('已安装'), false)
    harness.unmount()
  })

  it('on failure offers the generic agent plus a retry row that reloads the list', async () => {
    const { harness, plugin } = load(createFakeDocument())
    let attempt = 0
    let resolveSecond
    const apiClient = {
      acp: {
        listAcp: () => {
          attempt += 1
          if (attempt === 1) return Promise.reject(new Error('offline'))
          return new Promise((resolve) => { resolveSecond = resolve })
        },
      },
    }
    const props = { sessionId: 'dsh-native-2', cwd: '/workspace/demo', apiClient, dismiss() {}, reportFailure() {} }

    harness.render(plugin.FleetModelEngineOptions, props)
    await flushMicrotasks()
    triggerOf(harness.render(plugin.FleetModelEngineOptions, props)).props.onClick(noEvent)
    const failedTree = harness.render(plugin.FleetModelEngineOptions, props)
    assert.deepEqual(itemIds(failedTree), ['dsh', 'acp:acp-fallback', 'retry-list', 'handoff:acp-fallback', 'import-history'])
    assert.ok(extractText(itemById(failedTree, 'retry-list')).includes('无法加载引擎列表 · 重试'))
    assert.ok(extractText(itemById(failedTree, 'acp:acp-fallback')).includes('ACP Agent'))

    itemById(failedTree, 'retry-list').props.onClick()
    harness.render(plugin.FleetModelEngineOptions, props)
    await flushMicrotasks()
    assert.equal(attempt, 2, 'retry asks for the list again')
    const retryingTree = harness.render(plugin.FleetModelEngineOptions, props)
    assert.ok(skeletonCount(retryingTree) >= 1, 'the skeleton is back while retrying')
    assert.equal(itemIds(retryingTree).includes('retry-list'), false)

    resolveSecond({ ok: true, presets: PRESETS })
    await flushMicrotasks()
    const recovered = harness.render(plugin.FleetModelEngineOptions, props)
    assert.equal(itemIds(recovered).includes('retry-list'), false)
    assert.ok(itemIds(recovered).includes('acp:opencode-acp'))
    harness.unmount()
  })

  it('has no switch group in a composer without a session, but keeps starting and importing', async () => {
    const { harness, plugin } = load(createFakeDocument())
    const apiClient = { acp: { listAcp: async () => ({ ok: true, presets: PRESETS }) } }
    const props = { sessionId: '', cwd: '/workspace/new', apiClient, dismiss() {}, reportFailure() {} }
    harness.render(plugin.FleetModelEngineOptions, props)
    await flushMicrotasks()
    triggerOf(harness.render(plugin.FleetModelEngineOptions, props)).props.onClick(noEvent)
    const tree = harness.render(plugin.FleetModelEngineOptions, props)
    assert.deepEqual(itemIds(tree), ['dsh', 'acp:claude-acp', 'acp:opencode-acp', 'import-history'])
    assert.equal(extractText(tree).includes('当前对话改用'), false)
    harness.unmount()
  })

  it('navigates with the arrow keys, Home/End and Enter, and closes on Escape, owning those keys while open', async () => {
    const doc = createFakeDocument()
    const { harness, plugin } = load(doc)
    const spawnCalls = []
    const dismissed = []
    const apiClient = { acp: { listAcp: async () => ({ ok: true, presets: PRESETS }) } }
    const props = {
      sessionId: 'dsh-native-3',
      cwd: '/workspace/demo',
      apiClient,
      dismiss: () => dismissed.push(true),
      reportFailure() {},
      spawnSession: async (payload) => { spawnCalls.push(clonePlain(payload)); return { ok: true, sessionId: 'fleet-acp-new-1' } },
      onOpenedSession() {},
    }
    harness.render(plugin.FleetModelEngineOptions, props)
    await flushMicrotasks()
    triggerOf(harness.render(plugin.FleetModelEngineOptions, props)).props.onClick(noEvent)
    let tree = harness.render(plugin.FleetModelEngineOptions, props)
    assert.deepEqual(activeIds(tree), [], 'nothing is active until the mouse or keyboard says so')
    assert.ok(doc.count('keydown') >= 1, 'the open menu listens for keys')

    const press = (key, extra) => {
      const ev = doc.dispatch('keydown', keyEvent(key, extra))
      tree = harness.render(plugin.FleetModelEngineOptions, props)
      return ev
    }

    const first = press('ArrowDown')
    assert.deepEqual(activeIds(tree), ['dsh'])
    assert.equal(first.defaultPrevented, true, 'the menu owns the arrows while open')
    assert.equal(first.propagationStopped, true, 'the popover hosting the menu does not also move')
    press('ArrowDown')
    assert.deepEqual(activeIds(tree), ['acp:claude-acp'])
    press('ArrowUp')
    assert.deepEqual(activeIds(tree), ['dsh'])
    press('ArrowUp')
    assert.deepEqual(activeIds(tree), ['import-history'], 'wraps from the top to the last row')
    press('Home')
    assert.deepEqual(activeIds(tree), ['dsh'])
    press('End')
    assert.deepEqual(activeIds(tree), ['import-history'])
    const composing = press('ArrowUp', { isComposing: true })
    assert.deepEqual(activeIds(tree), ['import-history'], 'an IME composition keeps its keys')
    assert.equal(composing.defaultPrevented, false)

    press('Home')
    press('ArrowDown')
    assert.deepEqual(activeIds(tree), ['acp:claude-acp'])
    const enter = press('Enter')
    await flushMicrotasks()
    assert.equal(enter.defaultPrevented, true)
    assert.deepEqual(spawnCalls, [{ engine: 'acp', presetId: 'claude-acp', cwd: '/workspace/demo' }], 'Enter picks the active row')
    assert.equal(dismissed.length, 1)

    // Reopen, then Escape closes the submenu and nothing else.
    triggerOf(harness.render(plugin.FleetModelEngineOptions, props)).props.onClick(noEvent)
    tree = harness.render(plugin.FleetModelEngineOptions, props)
    assert.equal(collectNodes(tree, (n) => n.props?.['data-fleet-submenu'] === 'engine').length, 1)
    const esc = press('Escape')
    assert.equal(esc.propagationStopped, true)
    assert.equal(collectNodes(tree, (n) => n.props?.['data-fleet-submenu'] === 'engine').length, 0, 'Escape closes the submenu')
    harness.unmount()
  })

  it('keeps every row inert while locked: the arrows find nothing to move to', async () => {
    const doc = createFakeDocument()
    const { harness, plugin } = load(doc)
    const apiClient = { acp: { listAcp: async () => ({ ok: true, presets: PRESETS }) } }
    const props = { sessionId: 'dsh-native-4', cwd: '/w', apiClient, dismiss() {}, reportFailure() {}, locked: true }
    harness.render(plugin.FleetModelEngineOptions, props)
    await flushMicrotasks()
    const tree = harness.render(plugin.FleetModelEngineOptions, props)
    assert.equal(triggerOf(tree).props.disabled, true)
    assert.equal(doc.count('keydown'), 0, 'a closed menu does not listen for keys')
    harness.unmount()
  })
})
