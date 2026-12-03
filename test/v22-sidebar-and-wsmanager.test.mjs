import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { before, beforeEach, describe, it } from 'node:test'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { scanText } from './helpers/hard-rules.mjs'
import {
  PRESET_TAGS,
  TAG_COLORS,
  applyServerBindingsPayload,
  applySharedSnapshotForTest,
  batchWorkspaceAction,
  createSyncTag,
  deleteSyncTag,
  doesSessionMatchFilters,
  getSessionTags,
  getSidebarCounts,
  getWorkspaceMeta,
  getWorkspaceSyncPrefs,
  hideBridgedSession,
  hideBridgedWorkspace,
  isSessionPinned,
  resetBridgeStoreForTest,
  setEngineSyncToggle,
  setStatusFilter,
  setTagFilter,
  toggleSessionPin,
  toggleSessionTag,
  toggleTagFilter,
  toggleWorkspacePin,
  toggleWorkspaceTag,
  unhideBridgedItem,
  updateWorkspaceMetaAction,
} from '../src/bridge/fleet-bridge-store.js'

const readSource = (rel) => readFileSync(path.join(ROOT, rel), 'utf8')
const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

function createFakeDoc() {
  const attrs = new Map()
  const listeners = new Map()
  const bodyChildren = []

  const makeEl = (tagName = 'div') => {
    const elAttrs = new Map()
    const elChildren = []
    const el = {
      tagName: tagName.toUpperCase(),
      textContent: '',
      parentNode: null,
      children: elChildren,
      setAttribute(k, v) { elAttrs.set(k, String(v)) },
      getAttribute(k) { return elAttrs.has(k) ? elAttrs.get(k) : null },
      appendChild(child) {
        child.parentNode = el
        elChildren.push(child)
        return child
      },
      remove() {
        if (el.parentNode) {
          const idx = el.parentNode.children.indexOf(el)
          if (idx >= 0) el.parentNode.children.splice(idx, 1)
          el.parentNode = null
        }
      },
      querySelector() { return null },
      querySelectorAll() { return [] },
      closest() { return null },
    }
    return el
  }

  const body = {
    children: bodyChildren,
    appendChild(child) {
      child.parentNode = body
      bodyChildren.push(child)
      return child
    },
  }

  return {
    attrs,
    body,
    documentElement: {
      setAttribute(k, v) { attrs.set(k, String(v)) },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null },
    },
    createElement: makeEl,
    querySelectorAll(selector) {
      if (selector === '[role="menu"]') {
        return bodyChildren.filter((c) => c.getAttribute('role') === 'menu')
      }
      return []
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    dispatchEvent() { return true },
  }
}

function loadBundle(code, seeds, { fileName = 'v22-bundle.js', document, extraSandbox = {} } = {}) {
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
  const fibers = new Map()
  let activeFiber = null
  let pendingEffects = []

  const getFiber = (pathKey) => {
    if (!fibers.has(pathKey)) {
      fibers.set(pathKey, { states: [], refs: [], effects: [], cleanups: [], sIdx: 0, rIdx: 0, eIdx: 0 })
    }
    const f = fibers.get(pathKey)
    f.sIdx = 0
    f.rIdx = 0
    f.eIdx = 0
    return f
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
    memo: (Comp) => Comp,
    forwardRef: (fn) => function ForwardRefWrapper(props) { return fn(props, null) },
    createContext: (val) => ({ Provider: ({ children }) => children, _defaultValue: val }),
    useContext: (ctx) => ctx?._defaultValue,
    useId: () => 'v22-test-id',
    useState(initial) {
      const f = activeFiber
      const idx = f.sIdx++
      if (!(idx in f.states)) f.states[idx] = typeof initial === 'function' ? initial() : initial
      const setState = (next) => {
        f.states[idx] = typeof next === 'function' ? next(f.states[idx]) : next
      }
      return [f.states[idx], setState]
    },
    useRef(initial) {
      const f = activeFiber
      const idx = f.rIdx++
      if (!(idx in f.refs)) f.refs[idx] = { current: initial }
      return f.refs[idx]
    },
    useEffect(fn, deps) {
      const f = activeFiber
      const idx = f.eIdx++
      const prev = f.effects[idx]
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]))
      f.effects[idx] = { fn, deps }
      if (changed) pendingEffects.push({ f, idx, fn })
    },
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot()
    },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
  }

  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  const portals = []
  const seeds = {
    ...Object.fromEntries(SEEDS.map((spec) => [spec, {}])),
    react: React,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment },
    'react-dom': {
      createPortal: (node, container) => {
        portals.push({ node, container })
        return node
      },
    },
    '@tanstack/react-virtual': { useVirtualizer: () => ({}) },
  }

  function renderElement(node, pathKey = 'root') {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map((item, i) => renderElement(item, `${pathKey}[${i}]`))
    if (node.type === Fragment) return renderElement(node.props?.children, `${pathKey}/F`)
    if (typeof node.type === 'function') {
      const prev = activeFiber
      const key = `${pathKey}/${node.type.name || 'fn'}:${node.key ?? ''}`
      activeFiber = getFiber(key)
      let out
      try {
        out = node.type(node.props || {})
      } finally {
        activeFiber = prev
      }
      return renderElement(out, key)
    }
    if (node.props && 'children' in node.props) {
      return {
        ...node,
        props: { ...node.props, children: renderElement(node.props.children, `${pathKey}/${String(node.type)}`) },
      }
    }
    return node
  }

  function render(Comp, props = {}) {
    pendingEffects = []
    const tree = renderElement(createElement(Comp, props), 'root')
    for (const eff of pendingEffects) {
      if (typeof eff.f.cleanups[eff.idx] === 'function') {
        try { eff.f.cleanups[eff.idx]() } catch { /* ignore */ }
      }
      const res = eff.fn()
      eff.f.cleanups[eff.idx] = typeof res === 'function' ? res : null
    }
    return tree
  }

  function unmount() {
    for (const f of fibers.values()) {
      for (const fn of f.cleanups) {
        if (typeof fn === 'function') {
          try { fn() } catch { /* ignore */ }
        }
      }
      f.cleanups.length = 0
    }
  }

  return { seeds, render, unmount, portals }
}

function collectNodes(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  if (node.props?.children !== undefined) collectNodes(node.props.children, pred, out)
  return out
}

function extractText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (node.props?.children !== undefined) return extractText(node.props.children)
  return ''
}

describe('V22 Lane 3: fleet-bridge-store tags, filters & optimistic actions', () => {
  beforeEach(() => {
    resetBridgeStoreForTest()
  })

  it('initializes 5 preset tags and supports workspace-to-session tag inheritance', async () => {
    const prefs = getWorkspaceSyncPrefs()
    assert.equal(prefs.tags.length, 5)
    assert.deepEqual(prefs.tags.map((t) => t.label), PRESET_TAGS.map((t) => t.label))
    assert.equal(TAG_COLORS.length, 8)

    applyServerBindingsPayload({
      ok: true,
      bindings: [
        {
          sessionId: 'fleet-acp-codex-1',
          paneId: 'acp:codex-1',
          engine: 'acp',
          agentKind: 'codex',
          title: 'Codex ACP',
          workspacePath: '/work/alpha',
          cwd: '/work/alpha',
          status: 'working',
          running: true,
        },
      ],
      prefs: {
        tags: PRESET_TAGS,
        workspaceMeta: { '/work/alpha': { tags: ['main-dev'], pinned: false } },
        sessionMeta: { 'fleet-acp-codex-1': { tags: ['review'], pinned: false } },
      },
    })

    const tags = getSessionTags('fleet-acp-codex-1')
    assert.equal(tags.length, 2)
    assert.equal(tags[0].id, 'main-dev')
    assert.equal(tags[0].inherited, true)
    assert.equal(tags[1].id, 'review')
    assert.equal(tags[1].inherited, false)
    assert.equal(tags[1].own, true)

    // Filter by inherited tag matches!
    setTagFilter(['main-dev'], { persist: false })
    assert.equal(doesSessionMatchFilters('fleet-acp-codex-1').matchTags, true)

    // Toggle session tag & workspace tag
    await toggleSessionTag('fleet-acp-codex-1', 'followup')
    assert.equal(getSessionTags('fleet-acp-codex-1').some((t) => t.id === 'followup'), true)

    await toggleWorkspaceTag('/work/alpha', 'research')
    assert.equal(getWorkspaceMeta('/work/alpha').tagIds.includes('research'), true)
    assert.equal(getSessionTags('fleet-acp-codex-1').some((t) => t.id === 'research' && t.inherited), true)
  })

  it('supports createSyncTag, cascade deleteSyncTag, pin, unhide, and batchWorkspaceAction', async () => {
    applyServerBindingsPayload({
      ok: true,
      bindings: [
        {
          sessionId: 'fleet-acp-1',
          paneId: 'acp:1',
          engine: 'acp',
          agentKind: 'claude',
          workspacePath: '/work/beta',
          cwd: '/work/beta',
          status: 'blocked',
          running: true,
        },
        {
          sessionId: 'fleet-herdr-1',
          paneId: 'herdr-1',
          engine: 'herdr',
          agentKind: 'herdr',
          workspacePath: '/work/gamma',
          cwd: '/work/gamma',
          status: 'working',
          running: true,
        },
      ],
    })

    // Create custom tag and apply it
    const created = await createSyncTag({ id: 'custom-urgent', label: '紧急修复', color: 'rose' }, { client: null })
    assert.equal(created.ok, true)
    await toggleWorkspaceTag('/work/beta', 'custom-urgent', { client: null })
    setTagFilter(['custom-urgent'], { persist: false })
    assert.equal(getSessionTags('fleet-acp-1').some((t) => t.id === 'custom-urgent'), true)

    // Delete cascades out of workspaceMeta and tagFilter
    await deleteSyncTag('custom-urgent', { client: null })
    assert.equal(getWorkspaceSyncPrefs().tags.some((t) => t.id === 'custom-urgent'), false)
    assert.equal(getWorkspaceMeta('/work/beta').tagIds.includes('custom-urgent'), false)

    // Pinning + status filter + sidebar counts
    await toggleWorkspacePin('/work/beta', { client: null })
    assert.equal(isSessionPinned('fleet-acp-1'), true)
    setStatusFilter('pinned', { persist: false })
    assert.equal(doesSessionMatchFilters('fleet-acp-1').matchStatus, true)
    assert.equal(doesSessionMatchFilters('fleet-herdr-1').matchStatus, false)

    const counts = getSidebarCounts()
    assert.equal(counts.acp, 1)
    assert.equal(counts.herdr, 1)
    assert.equal(counts.blocked, 1)
    assert.equal(counts.working, 1)
    assert.equal(counts.pinned, 1)

    // Hide & Unhide (never kills process)
    await hideBridgedSession('fleet-acp-1')
    assert.equal(getSidebarCounts().hiddenSessions, 1)
    await unhideBridgedItem('session', 'fleet-acp-1')
    assert.equal(getSidebarCounts().hiddenSessions, 0)

    await hideBridgedWorkspace('/work/gamma')
    assert.equal(getSidebarCounts().hiddenWorkspaces, 1)
    await unhideBridgedItem('workspace', '/work/gamma')
    assert.equal(getSidebarCounts().hiddenWorkspaces, 0)

    // Update workspace meta alias/note
    await updateWorkspaceMetaAction('workspace', '/work/beta', { alias: '核心仓库', note: 'V22 联调' })
    const wsMeta = getWorkspaceMeta('/work/beta')
    assert.equal(wsMeta.alias, '核心仓库')
    assert.equal(wsMeta.note, 'V22 联调')

    // Batch actions
    await batchWorkspaceAction('tag', [{ kind: 'workspace', key: '/work/gamma' }], { tagIds: ['main-dev'] })
    assert.equal(getWorkspaceMeta('/work/gamma').tagIds.includes('main-dev'), true)
    await batchWorkspaceAction('whitelist-add', [{ kind: 'workspace', key: '/work/gamma' }])
    assert.equal(getWorkspaceMeta('/work/gamma').whitelisted, true)
    await batchWorkspaceAction('hide', [{ kind: 'workspace', key: '/work/gamma' }])
    assert.equal(getWorkspaceMeta('/work/gamma').hidden, true)
    await batchWorkspaceAction('unhide', [{ kind: 'workspace', key: '/work/gamma' }])
    assert.equal(getWorkspaceMeta('/work/gamma').hidden, false)

    // Engine sync toggle + toggleTagFilter
    const nextFilter = setEngineSyncToggle('acp', false, { persist: false })
    assert.equal(nextFilter.syncAcp, false)
    const toggled = toggleTagFilter('main-dev', { persist: false })
    assert.deepEqual(toggled.tagFilter, ['main-dev'])
    await toggleSessionPin('fleet-herdr-1')
    assert.equal(isSessionPinned('fleet-herdr-1'), true)
  })
})

describe('V22 Lane 3: Sidebar Slots, ViewOptionsIntegrator & WorkspaceManager UI', { skip: !hasBun }, () => {
  let slotsBundle
  let wsSyncBundle
  let wsMgrBundle

  before(() => {
    const s = build(['--entry', 'src/bridge/sidebar-workspace-slots.jsx', '--no-legacy'])
    assert.equal(s.status, 0, s.stderr)
    slotsBundle = s.code
    const w = build(['--entry', 'src/features/connections/sections/workspace-sync/index.jsx', '--no-legacy'])
    assert.equal(w.status, 0, w.stderr)
    wsSyncBundle = w.code
    const m = build(['--entry', 'src/features/connections/sections/workspace-sync/workspace-manager.jsx', '--no-legacy'])
    assert.equal(m.status, 0, m.stderr)
    wsMgrBundle = m.code
  })

  it('FleetSidebarSessionLeading is strict 16x16, has NO StatusDot, keeps stopped icon at 0.52 opacity, and renders 4.5px pin corner dot', async () => {
    const harness = createHookHarness()
    const doc = createFakeDoc()
    const { plugin } = loadBundle(slotsBundle, harness.seeds, {
      fileName: 'v22-slots-leading.js',
      document: doc,
      extraSandbox: {
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            bindings: [
              {
                sessionId: 'fleet-acp-opencode-stopped',
                paneId: 'acp:opencode-stopped',
                engine: 'acp',
                agentKind: 'opencode',
                title: 'OpenCode (ACP)',
                status: 'stopped',
                running: false,
              },
            ],
          }),
        }),
      },
    })
    const { FleetSidebarSessionLeading, FleetSidebarSessionMenuItem } = plugin

    // Render once to trigger initial server hydration, then flush microtasks so stopped OpenCode ACP transitions to offline
    harness.render(FleetSidebarSessionLeading, { sessionId: 'fleet-acp-opencode-stopped' })
    await flushMicrotasks(20)
    const stoppedTree = harness.render(FleetSidebarSessionLeading, { sessionId: 'fleet-acp-opencode-stopped' })
    assert.ok(stoppedTree, 'stopped ACP session must still render leading icon')
    assert.equal(stoppedTree.props.style.width, 16)
    assert.equal(stoppedTree.props.style.height, 16)
    assert.equal(stoppedTree.props.style.position, 'relative')
    assert.equal(stoppedTree.props.style.flexShrink, 0)

    // Verify NO StatusDot (no 6x6 dot span with aria-label working/idle/blocked/done)
    const statusDots = collectNodes(stoppedTree, (n) => n.type === 'span' && n.props?.style?.width === 6 && n.props?.style?.height === 6)
    assert.equal(statusDots.length, 0, 'FleetSidebarSessionLeading must NOT render StatusDot')

    // Verify SVG icon is 14px with stopped opacity 0.52
    const svgs = collectNodes(stoppedTree, (n) => n.type === 'svg')
    assert.ok(svgs.length >= 1, 'must render AgentGlyph SVG')
    assert.equal(svgs[0].props.width, 14)
    assert.equal(svgs[0].props.style?.opacity, 0.52)

    // Verify 4.5px pin corner dot renders when session is pinned via FleetSidebarSessionMenuItem
    const menuTree = harness.render(FleetSidebarSessionMenuItem, { sessionId: 'fleet-acp-opencode-stopped' })
    const pinBtn = collectNodes(menuTree, (n) => n.type === 'button' && extractText(n).includes('置顶此会话'))[0]
    assert.ok(pinBtn, 'context menu must offer 置顶此会话')
    pinBtn.props.onClick({ stopPropagation() {} })
    await flushMicrotasks()
    const pinnedTree = harness.render(FleetSidebarSessionLeading, { sessionId: 'fleet-acp-opencode-stopped' })
    const pinDot = collectNodes(pinnedTree, (n) => n.props?.['data-fl-pin-dot'] === 'true')[0]
    assert.ok(pinDot, 'pinned session must render 4.5px pin corner dot inside 16x16 box')
    assert.equal(pinDot.props.style.width, 4.5)
    assert.equal(pinDot.props.style.height, 4.5)
    assert.equal(pinDot.props.style.position, 'absolute')
    assert.equal(pinDot.props.style.top, 0)
    assert.equal(pinDot.props.style.right, 0)

    harness.unmount()
  })

  it('filterWorkspaceCatalog filters by query, visibility, engine, and inherited/own tags', () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(wsMgrBundle, harness.seeds, { fileName: 'v22-ws-mgr.js' })
    const { filterWorkspaceCatalog } = plugin
    const catalog = [
      {
        path: '/work/alpha',
        title: 'alpha',
        alias: '主力仓',
        pinned: true,
        hidden: false,
        acpCount: 2,
        herdrCount: 1,
        tags: [{ id: 'main-dev', label: '主力开发', color: 'blue' }],
        sessions: [{ sessionId: 's1', title: 'Codex', branch: 'feat/v22', effectiveTags: [{ id: 'main-dev' }] }],
      },
      {
        path: '/work/beta',
        title: 'beta',
        pinned: false,
        hidden: true,
        acpCount: 0,
        herdrCount: 2,
        tags: [{ id: 'archive-ref', label: '归档参考', color: 'slate' }],
        sessions: [],
      },
    ]

    assert.equal(filterWorkspaceCatalog(catalog, { visibility: 'visible' }).length, 1)
    assert.equal(filterWorkspaceCatalog(catalog, { visibility: 'hidden' }).length, 1)
    assert.equal(filterWorkspaceCatalog(catalog, { visibility: 'pinned' }).length, 1)
    assert.equal(filterWorkspaceCatalog(catalog, { engine: 'mixed' }).length, 1)
    assert.equal(filterWorkspaceCatalog(catalog, { engine: 'acp' }).length, 1)
    assert.equal(filterWorkspaceCatalog(catalog, { engine: 'herdr' }).length, 2)
    assert.equal(filterWorkspaceCatalog(catalog, { tagIds: ['main-dev'] }).length, 1)
    assert.equal(filterWorkspaceCatalog(catalog, { query: 'feat/v22' }).length, 1)
    assert.equal(filterWorkspaceCatalog(catalog, { query: '主力仓' }).length, 1)
  })

  it('FleetSidebarSessionTrailing renders concise engine badge + up to 2 tags + +N overflow without Herdr tabLabel clipping', () => {
    const harness = createHookHarness()
    const doc = createFakeDoc()
    const { plugin } = loadBundle(slotsBundle, harness.seeds, { fileName: 'v22-slots-trailing.js', document: doc })
    const { FleetSidebarSessionTrailing, FleetWorkspaceFilterAction } = plugin

    // Deprecated filter button returns null
    assert.equal(FleetWorkspaceFilterAction(), null)

    const tree = harness.render(FleetSidebarSessionTrailing, { sessionId: 'fleet-acp-longtab-1' })
    assert.ok(tree)
    const text = extractText(tree)
    assert.equal(text.includes('ACP'), true)
    assert.equal(text.includes('Herdr ·'), false, 'must NOT render verbose Herdr · tabLabel')

    const badge = collectNodes(tree, (n) => n.props?.className === 'fl-sb-tag')[0]
    assert.ok(badge)
    assert.equal(badge.props.style.display, 'inline-block')
    assert.equal(badge.props.style.maxWidth, 44)
    assert.equal(badge.props.style.textOverflow, 'ellipsis')

    harness.unmount()
  })

  it('FleetViewOptionsPanel renders all 5 sections and FleetViewOptionsIntegrator portals into official menu', () => {
    const harness = createHookHarness()
    const doc = createFakeDoc()

    // Create an official DSH View Options menu element in document.body
    const officialMenu = doc.createElement('div')
    officialMenu.setAttribute('role', 'menu')
    officialMenu.textContent = '分组方式 排序方式 筛选会话'
    doc.body.appendChild(officialMenu)

    const { plugin } = loadBundle(slotsBundle, harness.seeds, { fileName: 'v22-vo-integrator.js', document: doc })
    const { FleetViewOptionsIntegrator, FleetViewOptionsPanel } = plugin

    let hubOpened = 0
    const panelTree = harness.render(FleetViewOptionsPanel, { onOpenSyncHub: () => { hubOpened += 1 } })
    const panelText = extractText(panelTree)
    assert.ok(panelText.includes('来源筛选'))
    assert.ok(panelText.includes('全部来源'))
    assert.ok(panelText.includes('仅 DSH 原生'))
    assert.ok(panelText.includes('仅 ACP'))
    assert.equal(panelText.includes('仅 Herdr'), false, 'V25 removes Herdr filter option')
    assert.ok(panelText.includes('状态筛选'))
    assert.ok(panelText.includes('运行中'))
    assert.ok(panelText.includes('待审批'))
    assert.ok(panelText.includes('已置顶'))
    assert.ok(panelText.includes('标签筛选'))
    assert.ok(panelText.includes('主力开发'))
    assert.ok(panelText.includes('同步开关'))
    assert.ok(panelText.includes('同步 ACP'))
    assert.equal(panelText.includes('同步 Herdr'), false, 'V25 removes Herdr sync toggle')
    assert.ok(panelText.includes('已隐藏项 (0)'))
    assert.ok(panelText.includes('工作区同步与管理…'))

    const openHubBtn = collectNodes(panelTree, (n) => n.props?.['data-fl-vo-open-hub'] === 'true')[0]
    assert.ok(openHubBtn)
    openHubBtn.props.onClick()
    assert.equal(hubOpened, 1)

    // Test portal mount into officialMenu
    const intHarness = createHookHarness()
    const { plugin: intPlugin } = loadBundle(slotsBundle, intHarness.seeds, { fileName: 'v22-vo-portal.js', document: doc })
    intHarness.render(intPlugin.FleetViewOptionsIntegrator, { onOpenSyncHub: () => {} })
    // Re-render after effect sets portalHost
    intHarness.render(intPlugin.FleetViewOptionsIntegrator, { onOpenSyncHub: () => {} })
    assert.equal(officialMenu.children.length, 1, 'must append portal container to official menu')
    assert.equal(officialMenu.children[0].getAttribute('data-fl-view-options-portal'), 'true')
    assert.equal(intHarness.portals.length >= 1, true, 'must invoke ReactDOM.createPortal')

    intHarness.unmount()
    assert.equal(officialMenu.children.length, 0, 'must clean up portal container on unmount')
    harness.unmount()
  })

  it('WorkspaceSyncSection & WorkspaceManager render aggregated workbench, filters, switches, and Tag Library', async () => {
    const harness = createHookHarness()
    const doc = createFakeDoc()
    const { plugin } = loadBundle(wsSyncBundle, harness.seeds, { fileName: 'v22-ws-sync.js', document: doc })
    const { WorkspaceSyncSection } = plugin

    const sampleCatalog = [
      {
        path: '/work/dsh-fleet',
        title: 'dsh-fleet',
        alias: '舰队主仓',
        note: 'V22 冲刺',
        pinned: true,
        hidden: false,
        whitelisted: true,
        tags: [{ id: 'main-dev', label: '主力开发', color: 'blue' }],
        acpCount: 2,
        herdrCount: 1,
        blockedCount: 1,
        sessions: [
          {
            sessionId: 'fleet-acp-codex-1',
            title: 'Codex ACP',
            engine: 'acp',
            agentKind: 'codex',
            model: 'gpt-5.4',
            status: 'working',
            effectiveTags: [{ id: 'main-dev', label: '主力开发', color: 'blue', inherited: true }],
          },
        ],
      },
      {
        path: '/work/archive-proj',
        title: 'archive-proj',
        pinned: false,
        hidden: true,
        tags: [{ id: 'archive-ref', label: '归档参考', color: 'slate' }],
        acpCount: 0,
        herdrCount: 1,
        blockedCount: 0,
        sessions: [],
      },
    ]

    const mockApi = {
      workspaceSync: {
        getBindings: async () => ({ ok: true, workspaceCatalog: sampleCatalog, bindings: [] }),
      },
    }

    const tree1 = harness.render(WorkspaceSyncSection, { prefs: null, api: mockApi })
    await flushMicrotasks()
    const tree2 = harness.render(WorkspaceSyncSection, { prefs: null, api: mockApi })
    const text = extractText(tree2)

    assert.ok(text.includes('工作区与标签'))
    const heading = collectNodes(tree2, (n) => n.type === 'h2')[0]
    assert.equal(extractText(heading), '工作区与标签', 'V26 renamed the section from 工作区与标签管理')
    assert.ok(text.includes('同步 ACP 工作区'))
    assert.equal(text.includes('同步 Herdr 工作区'), false)
    // V26: leftover Herdr sync options are gone from the form
    for (const retired of ['同步策略', '默认隐藏纯 Shell', '仅展示活跃面板', '闲置阈值']) {
      assert.equal(text.includes(retired), false, `${retired} must be removed (Herdr is zero-write)`)
    }
    assert.ok(text.includes('舰队主仓'))
    assert.ok(text.includes('ACP · 2'))
    assert.ok(text.includes('Herdr · 1'))
    assert.ok(text.includes('需要你 · 1'))
    assert.ok(text.includes('标签库管理'))
    // V26: the developer diagnostics card ships only in devMode
    assert.equal(text.includes('运行时自观测与缓存诊断'), false, 'diagnostics card must be hidden outside devMode')
    assert.ok(extractText(harness.render(WorkspaceSyncSection, { prefs: null, api: mockApi, devMode: true })).includes('运行时自观测与缓存诊断'))

    // Zero native <select> elements
    const selects = collectNodes(tree2, (n) => n.type === 'select')
    assert.equal(selects.length, 0, 'WorkspaceSyncSection must contain zero native <select>')

    // Toggle Tag Library panel open
    const tagLibBtn = collectNodes(tree2, (n) => n.props?.['data-ws-tag-library-toggle'] === 'true')[0]
    assert.ok(tagLibBtn)
    tagLibBtn.props.onClick()
    const tree3 = harness.render(WorkspaceSyncSection, { prefs: null, api: mockApi })
    assert.ok(extractText(tree3).includes('全局标签库'))

    harness.unmount()
  })

  it('enforces all hard rules across Lane 3 owned source files', () => {
    const owned = [
      'src/bridge/fleet-bridge-store.js',
      'src/bridge/sidebar-workspace-slots.jsx',
      'src/features/connections/sections/workspace-sync/workspace-manager.jsx',
      'src/features/connections/sections/workspace-sync/index.jsx',
    ]
    for (const rel of owned) {
      const src = readSource(rel)
      const issues = scanText(src, rel)
      assert.equal(issues.length, 0, `${rel} hard-rule violations: ${JSON.stringify(issues)}`)
      assert.equal(src.includes('/plugin/fleet/'), false, `${rel} must not contain raw /plugin/fleet/ strings`)
      assert.equal(/\bfetch\s*\(/.test(src), false, `${rel} must not contain raw fetch() calls`)
    }
  })
})
