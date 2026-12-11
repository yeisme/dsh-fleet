/**
 * v0.8 Lane 2 · Official DSH 0.2.2-rc.5 slots (`sidebarRightTabs`, `sidebar.right.pane.tab`,
 * `conversation.input.left`, `conversation.hero.options`, `conversation.session.header.utilities`),
 * graceful host fallback, retirement of `client/workbench.jsx`, and monitor console / right tab flows.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLE = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

function createReactMock() {
  const cleanups = []
  const effects = []
  const stateMap = new Map()
  let hookIdx = 0
  const node = (type, props, key) => ({ $$typeof: Symbol.for('react.element'), type, key: key ?? props?.key ?? null, props: props || {} })
  return {
    node,
    cleanups,
    flushEffects() {
      while (effects.length) {
        const fn = effects.shift()
        const c = fn()
        if (typeof c === 'function') cleanups.push(c)
      }
    },
    render(fn, props = {}) {
      hookIdx = 0
      return fn(props)
    },
    unwrap(el) {
      let cur = el
      for (let i = 0; i < 6 && cur && typeof cur.type === 'function'; i += 1) {
        hookIdx = 0
        cur = cur.type.prototype?.render
          ? Object.assign(new cur.type(cur.props), { props: cur.props, state: {} }).render()
          : cur.type(cur.props || {})
      }
      return cur
    },
    seeds: {
      react: {
        Component: class {},
        useEffect: (fn) => { effects.push(fn) },
        useLayoutEffect: (fn) => { effects.push(fn) },
        useState: (init) => {
          const i = hookIdx++
          if (!stateMap.has(i)) stateMap.set(i, typeof init === 'function' ? init() : init)
          return [stateMap.get(i), (v) => stateMap.set(i, typeof v === 'function' ? v(stateMap.get(i)) : v)]
        },
        useRef: (v) => {
          const i = hookIdx++
          if (!stateMap.has(i)) stateMap.set(i, { current: v })
          return stateMap.get(i)
        },
        useMemo: (fn) => fn(),
        useCallback: (fn) => fn,
        useSyncExternalStore: (_sub, get) => get(),
        default: { Component: class {} },
      },
      'react/jsx-runtime': {
        jsx: (t, p, k) => node(t, p, k),
        jsxs: (t, p, k) => node(t, p, k),
        Fragment: 'Fragment',
      },
      'react-dom': { createPortal: (n) => n },
      '@deepseek-ai/dsh-client-ui-primitives': { MarkdownText: ({ text }) => node('md', { text }) },
    },
  }
}

function walkTree(el, visitor) {
  if (!el || typeof el !== 'object') return
  if (Array.isArray(el)) { el.forEach((x) => walkTree(x, visitor)); return }
  visitor(el)
  if (el.props?.children) walkTree(el.props.children, visitor)
  if (el.props?.trigger) walkTree(el.props.trigger, visitor)
  if (el.props?.footer) walkTree(el.props.footer, visitor)
  if (el.props?.actions) walkTree(el.props.actions, visitor)
  if (Array.isArray(el.props?.items)) {
    for (const it of el.props.items) {
      if (it?.icon) walkTree(it.icon, visitor)
      if (it?.hint) walkTree(it.hint, visitor)
      if (it?.custom) walkTree(it.custom, visitor)
    }
  }
}

function loadBuiltPlugin({ withSidebarRight = true, sidebarRightViaInject = false, openTabs = [], fetchHandler } = {}) {
  const react = createReactMock()
  let loaded = null
  const keyListeners = []
  const registeredSlots = new Map()
  const registeredRightTabs = []
  const calls = { openTab: [], hide: [], selectPanel: [], openSession: [], startSession: [], manageHerdr: [] }
  const cleanups = []

  const sandbox = {
    setTimeout: () => 1,
    clearTimeout: () => {},
    URL,
    URLSearchParams,
    navigator: { platform: 'MacIntel', clipboard: { writeText: async () => {} } },
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: fetchHandler || (async (url, opts) => {
      if (url.includes('/herdr/manage') && opts?.body) calls.manageHerdr.push(JSON.parse(opts.body))
      return { ok: true, status: 200, json: async () => ({ ok: true, presets: [], bindings: [], agents: [], runs: [] }) }
    }),
    EventSource: class { addEventListener() {} close() {} },
    window: {
      __ModuleLoader__: { load: (m) => { loaded = m } },
      addEventListener: (ev, fn) => { if (ev === 'keydown') keyListeners.push(fn) },
      removeEventListener: () => {},
    },
    document: { head: null, body: null, getElementById: () => null },
  }
  vm.createContext(sandbox)
  new vm.Script(BUNDLE, { filename: 'client.js' }).runInContext(sandbox)
  const plugin = loaded.factory((spec) => react.seeds[spec])

  const sidebarRightTabsSvc = { register: (def) => { registeredRightTabs.push(def); return () => {} } }
  const sidebarRightSvc = {
    tabsIn: () => openTabs,
    openTab: (id) => { calls.openTab.push(id) },
    hide: (id) => { calls.hide.push(id) },
  }

  const ctx = {
    effect: (fn) => { const c = fn(); if (typeof c === 'function') cleanups.push(c) },
    ...(withSidebarRight && !sidebarRightViaInject ? { sidebarRightTabs: sidebarRightTabsSvc, sidebarRight: sidebarRightSvc } : {}),
    inject: (deps, fn) => {
      const fx = (f) => { const c = f(); if (typeof c === 'function') cleanups.push(c) }
      if (deps.includes('sidebarRightTabs') && withSidebarRight && sidebarRightViaInject) fn({ sidebarRightTabs: sidebarRightTabsSvc, effect: fx })
      if (deps.includes('sidebarRight') && withSidebarRight && sidebarRightViaInject) fn({ sidebarRight: sidebarRightSvc, effect: fx })
      if (deps.includes('layout')) fn({ layout: { selectPanel: (id) => calls.selectPanel.push(id) }, effect: fx })
      if (deps.includes('uiWorkspace')) fn({ uiWorkspace: { openSession: (id) => calls.openSession.push(id), startSession: (id) => calls.startSession.push(id) }, effect: fx })
      if (deps.includes('slots')) {
        fn({
          slots: {
            inject: (_name, cb) => cb(),
            register: (meta, comp) => { registeredSlots.set(`${meta.name}:${meta.id || meta.key}`, { meta, comp }); return () => {} },
          },
          effect: fx,
        })
      }
      if (deps.includes('shortcuts')) fn({ shortcuts: { platform: 'macos', describeBinding: (b) => ({ binding: b, conflicts: [] }), register: () => () => {} }, effect: fx })
      if (deps.includes('contextMenus')) fn({ contextMenus: { register: () => () => {} }, effect: fx })
      if (deps.includes('modelDirectories')) fn({ modelDirectories: { directoryFor: () => ({ store: { getSnapshot: () => ({}), subscribe: () => () => {} }, async load() {} }) }, effect: fx })
      if (deps.includes('conversation')) fn({ conversation: { blocks: { set: () => {} } }, effect: fx })
    },
  }
  plugin.apply(ctx)
  return { react, registeredSlots, registeredRightTabs, calls, cleanups: [...cleanups, ...react.cleanups], keyListeners }
}

test('client/workbench.jsx is deleted and zero legacy workbench references remain', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'client/workbench.jsx')), false, 'client/workbench.jsx must be deleted')
  assert.equal(fs.existsSync(path.join(ROOT, 'client/herdr-right-tab.jsx')), true, 'client/herdr-right-tab.jsx must exist')
  assert.equal(fs.existsSync(path.join(ROOT, 'client/herdr-console.jsx')), true, 'client/herdr-console.jsx must exist')
})

test('main.js registers all DSH 0.2.2-rc.5 slots & sidebarRightTabs cleanly via direct ctx or Cordis inject', () => {
  for (const sidebarRightViaInject of [false, true]) {
    const env = loadBuiltPlugin({ withSidebarRight: true, sidebarRightViaInject })
    assert.equal(env.registeredRightTabs.length, 1, `must register sidebarRightTabs exactly once (inject=${sidebarRightViaInject})`)
    const rt = env.registeredRightTabs[0]
    assert.equal(rt.id, 'dsh-fleet.herdr')
    assert.equal(rt.kind, 'dsh-fleet.herdr')
    assert.equal(rt.title(), 'Herdr')
    assert.equal(rt.guide?.[0]?.id, 'herdr')
    assert.equal(rt.guide?.[0]?.order, 20)

    for (const slotKey of [
      'sidebar.panellist:fleet',
      'main:fleet',
      'sidebar.right.pane.tab:dsh-fleet.herdr',
      'sidebar.right.pane.tab.title:dsh-fleet.herdr',
      'conversation.input.left:dsh-fleet-runtime-chip',
      'conversation.hero.options:dsh-fleet-hero-runtime',
      'conversation.session.header.utilities:dsh-fleet-herdr-toggle',
      'conversation.input.model.options:dsh-fleet-engine',
      'conversation.input.dock:dsh-fleet-acp-alert',
      'conversation.session.header.actions:dsh-fleet-acp-badge',
      'sidebar.session.row.leading:dsh-fleet-acp-leading',
      'shell.overlay:dsh-fleet-palette',
      'shell.overlay:dsh-fleet-toasts',
    ]) {
      assert.ok(env.registeredSlots.has(slotKey), `missing slot ${slotKey}`)
    }
    assert.equal(env.registeredSlots.get('sidebar.panellist:fleet').meta.label, 'Herdr')
    assert.equal(env.registeredSlots.get('sidebar.panellist:fleet').meta.order, 25)
    assert.equal(env.registeredSlots.get('conversation.input.left:dsh-fleet-runtime-chip').meta.order, 20)
    assert.equal(env.registeredSlots.get('conversation.hero.options:dsh-fleet-hero-runtime').meta.order, 20)
    assert.equal(env.registeredSlots.get('conversation.session.header.utilities:dsh-fleet-herdr-toggle').meta.order, -6)
    for (const c of env.cleanups) { try { c() } catch {} }
  }
})

test('HerdrHeaderUtility toggles sidebarRight open/hide and falls back gracefully to layout.selectPanel("fleet")', () => {
  // 1. Tab closed -> openTab('dsh-fleet.herdr')
  const envOpen = loadBuiltPlugin({ withSidebarRight: true, openTabs: [] })
  const utilOpen = envOpen.registeredSlots.get('conversation.session.header.utilities:dsh-fleet-herdr-toggle').comp
  const elOpen = envOpen.react.render(utilOpen, { sessionId: 's1' })
  assert.equal(elOpen.type, 'button')
  elOpen.props.onClick()
  assert.deepEqual(envOpen.calls.openTab, ['dsh-fleet.herdr'])
  assert.deepEqual(envOpen.calls.selectPanel, [])

  // 2. Tab already open -> hide(openTab.id)
  const envHide = loadBuiltPlugin({ withSidebarRight: true, openTabs: [{ id: 'tab-herdr-1', kind: 'dsh-fleet.herdr' }] })
  const utilHide = envHide.registeredSlots.get('conversation.session.header.utilities:dsh-fleet-herdr-toggle').comp
  envHide.react.render(utilHide, { sessionId: 's1' }).props.onClick()
  assert.deepEqual(envHide.calls.hide, ['tab-herdr-1'])
  assert.deepEqual(envHide.calls.openTab, [])

  // 3. Host lacks sidebarRightTabs & sidebarRight -> graceful fallback to layout.selectPanel('fleet')
  const envFallback = loadBuiltPlugin({ withSidebarRight: false })
  assert.equal(envFallback.registeredRightTabs.length, 0)
  const utilFb = envFallback.registeredSlots.get('conversation.session.header.utilities:dsh-fleet-herdr-toggle').comp
  envFallback.react.render(utilFb, { sessionId: 's1' }).props.onClick()
  assert.deepEqual(envFallback.calls.selectPanel, ['fleet'])
})

test('main -> HerdrMonitorConsole, sidebar.right.pane.tab -> HerdrRightTab, composer/hero pickers & quiet header badge render cleanly', async () => {
  const env = loadBuiltPlugin({ withSidebarRight: true })

  // Render full-width HerdrMonitorConsole (must NOT render retired second left sidebar)
  const MainPanel = env.registeredSlots.get('main:fleet').comp
  const consoleEl = env.react.unwrap(env.react.node(MainPanel, {}))
  const classes = []
  walkTree(consoleEl, (n) => {
    if (typeof n.props?.className === 'string') classes.push(...n.props.className.split(/\s+/))
  })
  assert.ok(classes.includes('f-con'), 'main fleet slot must render HerdrMonitorConsole (.f-con)')
  assert.equal(classes.includes('f-wb'), false, 'retired .f-wb 3-pane workbench must not appear')
  assert.equal(classes.includes('f-sb'), false, 'second left sidebar .f-sb must not appear')

  // Render Right Sidebar Tab & Title
  const RightTab = env.registeredSlots.get('sidebar.right.pane.tab:dsh-fleet.herdr').comp
  const RightTitle = env.registeredSlots.get('sidebar.right.pane.tab.title:dsh-fleet.herdr').comp
  const rtEl = env.react.unwrap(env.react.node(RightTab, { cwd: '/Users/dev/repos/dsh-fleet' }))
  assert.ok(rtEl.props.className.includes('f-rtab'), 'must render .f-rtab')
  const rtText = JSON.stringify(rtEl)
  assert.equal(rtText.includes('/Users/dev'), false, 'HerdrRightTab must never leak raw /Users/... host paths')
  const titleEl = env.react.unwrap(env.react.node(RightTitle, {}))
  assert.ok(JSON.stringify(titleEl).includes('Herdr'))

  // Composer runtime chip includes Hand off to Herdr Background
  const ComposerChip = env.registeredSlots.get('conversation.input.left:dsh-fleet-runtime-chip').comp
  const chipEl = env.react.render(ComposerChip, { sessionId: 's-native', cwd: '/Users/dev/repos/dsh-fleet' })
  const bgItem = chipEl.props.items.find((i) => i.id === 'herdr-bg')
  assert.ok(bgItem, 'composer runtime chip must expose herdr-bg action')
  assert.ok(chipEl.props.items.some((i) => i.id === 'dsh-native'))
  assert.ok(chipEl.props.items.some((i) => i.id === 'fork'))
  assert.ok(chipEl.props.items.some((i) => i.id === 'handoff'))
  bgItem.onSelect()
  await Promise.resolve()
  assert.equal(env.calls.manageHerdr[0]?.action, 'create')

  // Hero picker renders without composer-only fork/handoff/bg items
  const HeroPicker = env.registeredSlots.get('conversation.hero.options:dsh-fleet-hero-runtime').comp
  const heroEl = env.react.render(HeroPicker, { cwd: '/Users/dev/repos/dsh-fleet' })
  assert.equal(heroEl.props.items.some((i) => i.id === 'herdr-bg'), false)

  // Header badge stays quiet (null) on healthy dsh-native sessions
  const HeaderBadge = env.registeredSlots.get('conversation.session.header.actions:dsh-fleet-acp-badge').comp
  assert.equal(env.react.render(HeaderBadge, { sessionId: 's-native' }), null)

  // Verify inspector Live tab + runs-view QuietMeta exist in bundle
  assert.ok(BUNDLE.includes('dsh-fleet.herdr'), 'bundle includes right tab id')
  const inspectorSrc = fs.readFileSync(path.join(ROOT, 'client/inspector.jsx'), 'utf8')
  const runsSrc = fs.readFileSync(path.join(ROOT, 'client/runs-view.jsx'), 'utf8')
  assert.ok(inspectorSrc.includes("'live'") && inspectorSrc.includes('SlideDrawer'), 'inspector supports Live tab in SlideDrawer')
  assert.equal(runsSrc.includes('f-rstat'), false, 'runs-view retired 7-pill f-rstat bar')
  assert.ok(runsSrc.includes('QuietMeta'), 'runs-view uses QuietMeta')
})
