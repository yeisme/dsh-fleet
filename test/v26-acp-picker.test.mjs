import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import vm from 'node:vm'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'

const PICKER_PATH = path.join(ROOT, 'src/bridge/acp-history-picker.jsx')
const plain = (value) => JSON.parse(JSON.stringify(value))
const flush = async (rounds = 12) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

/* ------------------------------------------------------------------------------------------------------ fakes */

/** Enough of a document for style injection plus recorded keyboard listeners; there is no body, so nothing portals. */
function createFakeDocument() {
  const listeners = []
  return {
    head: { appendChild: (el) => el },
    documentElement: { setAttribute() {} },
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: (tag) => ({ tagName: tag, setAttribute() {}, textContent: '' }),
    addEventListener(type, fn) { listeners.push({ type, fn }) },
    removeEventListener(type, fn) {
      const at = listeners.findIndex((l) => l.type === type && l.fn === fn)
      if (at >= 0) listeners.splice(at, 1)
    },
    count: (type) => listeners.filter((l) => l.type === type).length,
    dispatch(type, ev) {
      for (const l of [...listeners]) if (l.type === type) l.fn(ev)
      return ev
    },
  }
}

/** Timers the test steps by hand. */
function createFakeTimers() {
  let nextId = 1
  const queue = new Map()
  return {
    setTimeout: (fn, ms) => { const id = nextId++; queue.set(id, { fn, ms }); return id },
    clearTimeout: (id) => { queue.delete(id) },
    pending: () => [...queue.values()].map((t) => t.ms),
    async run() {
      const due = [...queue.entries()]
      queue.clear()
      for (const [, t] of due) t.fn()
      await flush()
    },
  }
}

const keyEvent = (key, target, extra = {}) => ({
  key,
  target,
  isComposing: false,
  keyCode: 0,
  defaultPrevented: false,
  stopped: false,
  preventDefault() { this.defaultPrevented = true },
  stopPropagation() { this.stopped = true },
  ...extra,
})
/** An event target whose `closest()` answers truthy for the selectors that mention any of `within`. */
const target = (tagName, within = []) => ({ tagName, closest: (selector) => (within.some((token) => selector.includes(token)) ? {} : null) })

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
const rowKeys = (tree) => plain(collectNodes(tree, (n) => typeof n.props?.['data-fl-hist-item'] === 'string').map((n) => n.props['data-fl-hist-item']))
const selectedKeys = (tree) => plain(collectNodes(tree, (n) => typeof n.props?.['data-fl-hist-item'] === 'string' && n.props['aria-selected'] === true).map((n) => n.props['data-fl-hist-item']))

const entry = (n, extra = {}) => ({
  key: `claude:s-${n}`,
  engine: 'claude',
  presetId: 'claude',
  nativeSessionId: `s-${n}`,
  cwd: '/workspace/demo',
  title: `会话 ${n}`,
  updatedAt: Date.now() - 120_000,
  messageCount: 6,
  lastUser: `第 ${n} 个问题`,
  lastAssistant: `第 ${n} 个回答`,
  capabilities: { resume: 'acp-resume' },
  ...extra,
})

/* ---------------------------------------------------------------------------------------------------- tests */

describe('V26 history picker (static)', () => {
  const source = readFileSync(PICKER_PATH, 'utf8')

  it('keeps the hard rules and only defined tokens', () => {
    assert.doesNotMatch(source, /\bfetch\s*\(/u)
    assert.doesNotMatch(source, /\bEventSource\b/u)
    assert.doesNotMatch(source, /\/plugin\/fleet\//u)
    assert.doesNotMatch(source, /<select\b/u)
    assert.doesNotMatch(source, /backdrop-?filter|backdropFilter/iu)
    assert.doesNotMatch(source, /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u)
    assert.doesNotMatch(source, /--fl-tone-(warn|ok)\b/u)
    assert.ok(source.includes('DshMarkdown'), 'the preview goes through the host markdown primitive')
    assert.ok(source.includes('AppleSelect'))
  })
})

describe('V26 history picker (behavior)', { skip: !hasBun && 'bun is not installed' }, () => {
  let bundleCode

  before(() => {
    const built = build(['--entry', PICKER_PATH, '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    bundleCode = built.code
  })

  /** A fresh module instance (its own bus and store) per test. */
  const load = ({ document, timers } = {}) => {
    const harness = createHookHarness()
    let handoff
    const sandbox = {
      window: { __ModuleLoader__: { load: (h) => { handoff = h } } },
      ...(document ? { document } : {}),
      ...(timers ? { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout } : {}),
    }
    vm.createContext(sandbox)
    new vm.Script(bundleCode, { filename: 'v26-picker.bundle.js' }).runInContext(sandbox)
    assert.ok(handoff, 'bundle must hand off its module')
    const plugin = handoff.factory((spec) => {
      if (Object.hasOwn(harness.seeds, spec)) return harness.seeds[spec]
      throw new Error(`client-modules: require("${spec}") missed the module table`)
    })
    return { harness, plugin }
  }

  /** A mock SDK client; `overrides` replaces any acp call. */
  const makeApi = (overrides = {}) => {
    const calls = { list: [], preview: [], imports: [], polls: [], auth: [] }
    const api = {
      acp: {
        listHistory: async (params) => { calls.list.push(plain(params)); return { ok: true, items: [entry(1), entry(2)], total: 2, nextCursor: null } },
        previewHistory: async (key) => ({ ok: true, key, frames: [], lastUser: '预览的问题', lastAssistant: '预览的**回答**' }),
        importHistory: async (body) => {
          calls.imports.push(plain(body))
          return { ok: true, sessionId: 'fleet-acp-claude-new', state: 'live', recovery: { level: 'L1a', resumedVia: 'session/resume' }, resumedVia: 'session/resume' }
        },
        getImport: async (id) => { calls.polls.push(id); return { ok: true, status: 'done' } },
        authenticateAcpSession: async (id, payload) => { calls.auth.push([id, plain(payload)]); return { ok: true } },
        ...overrides,
      },
    }
    return { api, calls }
  }

  /**
   * Open the picker and let it settle. Each render lets the next effect start (reset for this opening, then the list,
   * then the preview of the selected row), and each flush lets its promise land.
   */
  const open = async ({ plugin, harness }, props, args) => {
    plugin.openAcpHistoryPicker(args)
    for (let cycle = 0; cycle < 4; cycle += 1) {
      harness.render(plugin.AcpHistoryPicker, props)
      await flush()
    }
    return harness.render(plugin.AcpHistoryPicker, props)
  }

  it('makes titles human: opaque ids become the first prompt line, empty becomes 未命名会话', () => {
    const { plugin } = load()
    const { humanizeHistoryTitle, isOpaqueHistoryTitle } = plugin
    const uuid = '3f2b8c1e-9d4a-4e7b-8a21-5c6d7e8f9a0b'
    assert.equal(humanizeHistoryTitle({ title: '修复 ACP 回放去重' }), '修复 ACP 回放去重', 'a real title is kept')
    assert.equal(humanizeHistoryTitle({ title: uuid, lastUser: '帮我看看 CI\n为什么挂了' }), '帮我看看 CI')
    assert.equal(humanizeHistoryTitle({ title: '', lastUser: '   \n  第二行才有字' }), '第二行才有字')
    assert.equal(humanizeHistoryTitle({ title: 'sess-9', nativeSessionId: 'sess-9', lastUser: '用户的话' }), '用户的话', 'the native id is not a title')
    assert.equal(humanizeHistoryTitle({ title: uuid }), '未命名会话')
    assert.equal(humanizeHistoryTitle({}), '未命名会话')
    const long = '请把这个非常非常长的需求描述整理成一份可以直接执行的详细计划并逐条列出风险'
    const clipped = humanizeHistoryTitle({ title: '', lastUser: long })
    assert.ok(clipped.endsWith('…') && [...clipped].length <= 29, `a long prompt is clipped to one short line (got ${clipped})`)

    for (const opaque of ['', '  ', uuid, uuid.toUpperCase(), 'a1b2c3d4e5f60718293a4b5c6d7e8f90', `claude (${uuid})`, 'rollout-2025-08-02T10-11-12-abc']) {
      assert.equal(isOpaqueHistoryTitle(opaque), true, `${JSON.stringify(opaque)} is opaque`)
    }
    for (const fine of ['修复回放', 'Refactor the parser', 'v2 migration']) {
      assert.equal(isOpaqueHistoryTitle(fine), false, `${fine} is a title`)
    }
  })

  it('tells how an import came back with a badge, and keeps the capability badges', () => {
    const { plugin } = load()
    const { resolveResumedViaBadge, resolveHistoryCapabilityBadge } = plugin
    assert.deepEqual(plain(resolveResumedViaBadge('session/resume')), { kind: 'l1', label: '已续接 · resume' })
    assert.deepEqual(plain(resolveResumedViaBadge('session/load')), { kind: 'l1', label: '已续接 · load' })
    assert.deepEqual(plain(resolveResumedViaBadge('', 'L1a')), { kind: 'l1', label: '已续接 · resume' })
    assert.deepEqual(plain(resolveResumedViaBadge('adapter-hook')), { kind: 'l1', label: '已续接 · 适配器' })
    assert.deepEqual(plain(resolveResumedViaBadge('summary')), { kind: 'l3', label: '摘要续聊' })
    assert.deepEqual(plain(resolveResumedViaBadge('readonly')), { kind: 'readonly', label: '只读副本' })
    assert.equal(resolveResumedViaBadge('').label, '已导入')
    assert.equal(resolveHistoryCapabilityBadge({ engine: 'claude', capabilities: { resume: 'acp-load' } }).label, 'L1 续聊')
  })

  it('pre-filters by workspace only when opened from a workspace entry, and always keeps the toggle for a path', async () => {
    // From a workspace entry (the default when a path is given): filtered.
    {
      const ctx = load()
      const { api, calls } = makeApi()
      const props = { apiClient: api }
      const tree = await open(ctx, props, { workspacePath: '/workspace/demo' })
      assert.equal(ctx.plugin.getAcpHistoryPickerState().prefilter, true)
      assert.equal(calls.list[0].workspacePath, '/workspace/demo')
      assert.equal(byAttr(tree, 'data-fl-hist-ws-toggle').length, 1)
      assert.ok(extractText(tree).includes('当前工作区'))
      ctx.harness.unmount()
    }
    // From Nodes: a default path is only offered, the list starts unfiltered, and the toggle can still narrow it.
    {
      const ctx = load()
      const { api, calls } = makeApi()
      const props = { apiClient: api }
      const tree = await open(ctx, props, { workspacePath: '/workspace/demo', prefilter: false })
      assert.equal(ctx.plugin.getAcpHistoryPickerState().prefilter, false)
      assert.equal('workspacePath' in calls.list[0], false, 'no workspace filter in the first request')
      const toggle = byAttr(tree, 'data-fl-hist-ws-toggle')[0]
      assert.ok(toggle, 'the toggle is still available')
      assert.equal(toggle.props['aria-checked'], false)
      assert.ok(extractText(tree).includes('全部工作区'))

      toggle.props.onClick()
      ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
      await flush()
      assert.equal(calls.list.at(-1).workspacePath, '/workspace/demo', 'switching the toggle on narrows the list')
      ctx.harness.unmount()
    }
    // Without any path there is nothing to filter by and no toggle.
    {
      const ctx = load()
      const { api, calls } = makeApi()
      const tree = await open(ctx, { apiClient: api }, {})
      assert.equal(ctx.plugin.getAcpHistoryPickerState().prefilter, false)
      assert.equal('workspacePath' in calls.list[0], false)
      assert.equal(byAttr(tree, 'data-fl-hist-ws-toggle').length, 0)
      ctx.harness.unmount()
    }
  })

  it('shows skeleton rows while loading, a real empty state, and a retryable error', async () => {
    const ctx = load()
    let release
    const { api, calls } = makeApi({
      listHistory: (params) => new Promise((resolve) => { calls.list.push(plain(params)); release = resolve }),
    })
    const props = { apiClient: api }
    ctx.plugin.openAcpHistoryPicker({ workspacePath: '/workspace/demo' })
    ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    await flush()
    ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    await flush()
    const loading = ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    assert.ok(byAttr(loading, 'data-fl-hist-skeleton').length >= 3, 'skeleton rows, not a blank list')
    assert.equal(byAttr(loading, 'data-fl-hist-empty').length, 0, 'loading is not empty')

    release({ ok: true, items: [], total: 0, nextCursor: null })
    await flush()
    const empty = ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    assert.equal(byAttr(empty, 'data-fl-hist-skeleton').length, 0)
    assert.equal(byAttr(empty, 'data-fl-hist-empty').length, 1)
    assert.ok(extractText(empty).includes('未发现匹配的历史对话'))
    assert.equal(byAttr(empty, 'data-fl-hist-all-workspaces').length, 1, 'a workspace-filtered empty list offers the way out')
    ctx.harness.unmount()

    const failing = load()
    let attempts = 0
    const { api: failApi } = makeApi({
      listHistory: async () => { attempts += 1; return attempts === 1 ? { ok: false, message: '索引暂时不可用' } : { ok: true, items: [entry(1)], total: 1, nextCursor: null } },
    })
    const failProps = { apiClient: failApi }
    const errTree = await open(failing, failProps, { workspacePath: '' })
    const errBox = byAttr(errTree, 'data-fl-hist-list-error')[0]
    assert.ok(errBox && extractText(errBox).includes('索引暂时不可用'))
    const retry = collectNodes(errBox, (n) => n.type === 'button')[0]
    retry.props.onClick()
    await flush()
    const ok = failing.harness.render(failing.plugin.AcpHistoryPicker, failProps)
    assert.equal(byAttr(ok, 'data-fl-hist-list-error').length, 0)
    assert.deepEqual(rowKeys(ok), ['claude:s-1'])
    failing.harness.unmount()
  })

  it('pages the list with a cursor behind 加载更多 and does not repeat rows', async () => {
    const ctx = load()
    const { api, calls } = makeApi({
      listHistory: async (params) => {
        calls.list.push(plain(params))
        if (params.cursor === 'c1') return { ok: true, items: [entry(3), entry(4), entry(2)], total: 4, nextCursor: null }
        return { ok: true, items: [entry(1), entry(2)], total: 4, nextCursor: 'c1' }
      },
    })
    const props = { apiClient: api }
    let tree = await open(ctx, props, {})
    assert.deepEqual(rowKeys(tree), ['claude:s-1', 'claude:s-2'])
    const more = byAttr(tree, 'data-fl-hist-load-more')[0]
    assert.ok(more, '加载更多 appears while the server has a next cursor')
    assert.ok(extractText(more).includes('加载更多'))
    assert.ok(extractText(tree).includes('共 4 条'), 'the count is the real total, not the page size')

    more.props.onClick()
    await flush()
    tree = ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    assert.equal(calls.list.at(-1).cursor, 'c1')
    assert.deepEqual(rowKeys(tree), ['claude:s-1', 'claude:s-2', 'claude:s-3', 'claude:s-4'], 'the next page is appended, a repeated row is dropped')
    assert.equal(byAttr(tree, 'data-fl-hist-load-more').length, 0, 'no more pages, no button')
    ctx.harness.unmount()
  })

  it('debounces the search by 200 ms so one pause makes one request', async () => {
    const timers = createFakeTimers()
    const ctx = load({ timers })
    const { api, calls } = makeApi()
    const props = { apiClient: api }
    let tree = await open(ctx, props, {})
    const baseline = calls.list.length
    const typeInto = (value) => {
      byAttr(tree, 'data-fl-hist-search')[0].props.onChange({ target: { value } })
      tree = ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    }

    typeInto('r')
    typeInto('re')
    typeInto('rep')
    assert.deepEqual(timers.pending(), [200], 'one pending timer of 200 ms, the earlier ones were cancelled')
    await flush()
    assert.equal(calls.list.length, baseline, 'nothing is requested while the user is still typing')

    await timers.run()
    ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    await flush()
    assert.equal(calls.list.length, baseline + 1)
    assert.equal(calls.list.at(-1).q, 'rep')
    ctx.harness.unmount()
  })

  it('follows an async import: determinate progress, then the way it came back, with a partial notice', async () => {
    const timers = createFakeTimers()
    const ctx = load({ timers })
    const opened = []
    const { api, calls } = makeApi({
      importHistory: async (body) => {
        calls.imports.push(plain(body))
        return {
          ok: true,
          sessionId: 'fleet-acp-claude-new',
          state: 'live',
          resumedVia: 'session/load',
          historyState: 'partial',
          truncatedTurns: 36,
          recovery: { level: 'L1b', resumedVia: 'session/load' },
        }
      },
    })
    const props = { apiClient: api, openSession: (sid) => opened.push(sid) }
    const tree = await open(ctx, props, { workspacePath: '/workspace/demo' })
    await byAttr(tree, 'data-fl-hist-import-continue')[0].props.onClick()
    await flush()

    assert.equal(calls.imports.length, 1)
    assert.equal(calls.imports[0].key, 'claude:s-1')
    assert.equal(calls.imports[0].mode, 'continue')
    assert.equal(calls.imports[0].async, true, 'the picker asks for a background job')
    assert.deepEqual(opened, ['fleet-acp-claude-new'])

    // The finished state stays for a beat before the picker gets out of the way.
    const flash = ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    assert.ok(flash, 'still open while the result registers')
    const resumedVia = byAttr(flash, 'data-fl-hist-resumed-via', 'l1')[0]
    assert.ok(resumedVia && extractText(resumedVia).includes('已续接 · load'))
    const partial = byAttr(flash, 'data-fl-hist-partial')[0]
    assert.ok(partial, 'a partial import says so')
    assert.ok(extractText(partial).includes('较早的 36 轮已折叠'))
    assert.ok(extractText(partial).includes('最近 200 轮'))

    await timers.run()
    assert.equal(ctx.harness.render(ctx.plugin.AcpHistoryPicker, props), null, 'then it closes')
    ctx.harness.unmount()
  })

  it('shows real progress while a background import runs, and drops the follow-ups if dismissed meanwhile', async () => {
    const doc = createFakeDocument()
    const ctx = load({ document: doc })
    const opened = []
    const stepResolvers = []
    const { api, calls } = makeApi({
      importHistory: async (body) => { calls.imports.push(plain(body)); return { ok: true, importId: 'imp-7', status: 'running' } },
      getImport: () => new Promise((resolve) => { stepResolvers.push(resolve) }),
    })
    const props = { apiClient: api, openSession: (sid) => opened.push(sid) }

    // Run 1: followed to the end.
    let tree = await open(ctx, props, {})
    const pressed = byAttr(tree, 'data-fl-hist-import-continue')[0].props.onClick()
    await flush()
    tree = ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    assert.ok(extractText(byAttr(tree, 'data-fl-hist-progress')[0]).includes('正在回填历史…'))
    assert.equal(byAttr(tree, 'data-fl-hist-import-continue')[0].props.disabled, true, 'no second import while one runs')

    stepResolvers.shift()({ ok: true, status: 'running', phase: 'importing', done: 120, total: 200 })
    await flush()
    tree = ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    const progress = byAttr(tree, 'data-fl-hist-progress')[0]
    assert.ok(extractText(progress).includes('回填 120 / 200 轮'))
    assert.equal(collectNodes(progress, (n) => n.props?.role === 'progressbar')[0].props['aria-valuenow'], 60)

    stepResolvers.shift()({
      ok: true, status: 'done', phase: 'done', done: 200, total: 200, sessionId: 'fleet-acp-claude-1', resumedVia: 'session/resume',
      binding: { sessionId: 'fleet-acp-claude-1', mode: 'live' },
    })
    await pressed
    await flush()
    assert.deepEqual(opened, ['fleet-acp-claude-1'])
    assert.equal(ctx.harness.render(ctx.plugin.AcpHistoryPicker, props), null)

    // Run 2: dismissed (Esc) while the job runs. The job goes on host-side; the picker does not navigate afterwards.
    tree = await open(ctx, props, {})
    const second = byAttr(tree, 'data-fl-hist-import-continue')[0].props.onClick()
    await flush()
    ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    const esc = doc.dispatch('keydown', keyEvent('Escape', target('INPUT')))
    assert.equal(esc.stopped, true)
    assert.equal(ctx.harness.render(ctx.plugin.AcpHistoryPicker, props), null, 'Esc closes the picker even mid-import')
    stepResolvers.shift()({
      ok: true, status: 'done', phase: 'done', done: 200, total: 200, sessionId: 'fleet-acp-claude-2', resumedVia: 'session/resume',
    })
    await second
    await flush()
    assert.deepEqual(opened, ['fleet-acp-claude-1'], 'a dismissed picker does not open the session afterwards')
    ctx.harness.unmount()
  })

  it('sends needs-auth to 去认证 and retries the import once authenticated', async () => {
    const ctx = load()
    const opened = []
    let importAttempt = 0
    const { api, calls } = makeApi({
      importHistory: async (body) => {
        importAttempt += 1
        calls.imports.push(plain(body))
        if (importAttempt === 1) {
          return { ok: false, state: 'needs-auth', error: { reason: 'auth-required', message: '登录已过期', authMethods: [{ id: 'oauth', name: 'OAuth 登录' }] } }
        }
        return { ok: true, sessionId: 'fleet-acp-claude-auth', state: 'live', resumedVia: 'session/resume', recovery: { level: 'L1a', resumedVia: 'session/resume' } }
      },
    })
    const props = { apiClient: api, openSession: (sid) => opened.push(sid), resultFlashMs: 0 }
    let tree = await open(ctx, props, {})
    await byAttr(tree, 'data-fl-hist-import-continue')[0].props.onClick()
    await flush()

    tree = ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    const authBox = byAttr(tree, 'data-fl-hist-auth')[0]
    assert.ok(authBox, 'needs-auth is a box with an action, not just red text')
    assert.ok(extractText(authBox).includes('登录已过期'))
    assert.equal(byAttr(tree, 'data-fl-hist-error').length, 0)
    const go = byAttr(tree, 'data-fl-hist-auth-go', 'oauth')[0]
    assert.ok(go && extractText(go).includes('去认证'))
    assert.equal(byAttr(tree, 'data-fl-hist-auth-retry').length, 1)

    await go.props.onClick()
    await flush()
    assert.deepEqual(calls.auth, [['acp:claude-s-1', { methodId: 'oauth' }]], 'the same authenticate call the inline bar makes')
    assert.equal(calls.imports.length, 2, 'authenticating retries the import')
    assert.deepEqual(opened, ['fleet-acp-claude-auth'])
    ctx.harness.unmount()
  })

  it('keeps the user on a hint when authenticating is not possible from here, and lets them retry', async () => {
    const ctx = load()
    const { api, calls } = makeApi({
      importHistory: async (body) => {
        calls.imports.push(plain(body))
        return { ok: false, state: 'needs-auth', error: { reason: 'auth-required', message: '需要登录' } }
      },
      authenticateAcpSession: async () => ({ ok: false, message: '请先在终端运行 claude login' }),
    })
    const props = { apiClient: api }
    let tree = await open(ctx, props, {})
    await byAttr(tree, 'data-fl-hist-import-continue')[0].props.onClick()
    await flush()
    tree = ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    await byAttr(tree, 'data-fl-hist-auth-go', 'default')[0].props.onClick()
    await flush()
    tree = ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    assert.ok(extractText(byAttr(tree, 'data-fl-hist-auth-note')[0]).includes('请先在终端运行 claude login'))
    assert.equal(calls.imports.length, 1, 'a failed authentication does not retry blindly')

    byAttr(tree, 'data-fl-hist-auth-retry')[0].props.onClick()
    await flush()
    assert.equal(calls.imports.length, 2, '重试导入 imports again')
    ctx.harness.unmount()
  })

  it('renders the preview through the markdown primitive with a plain-text fallback', async () => {
    const ctx = load()
    const { api } = makeApi()
    const tree = await open(ctx, { apiClient: api }, {})
    const assistant = byAttr(tree, 'data-fl-hist-preview-assistant')[0]
    assert.ok(assistant, 'the assistant side of the last turn is shown')
    assert.ok(extractText(assistant).includes('预览的**回答**'), 'without the host primitive the raw text is shown as is')
    assert.ok(extractText(byAttr(tree, 'data-fl-hist-preview-user')[0]).includes('预览的问题'))
    ctx.harness.unmount()
  })

  it('lists humanized titles', async () => {
    const ctx = load()
    const uuid = '3f2b8c1e-9d4a-4e7b-8a21-5c6d7e8f9a0b'
    const { api } = makeApi({
      listHistory: async () => ({ ok: true, items: [entry(1, { title: uuid, lastUser: '修一下登录页的样式' }), entry(2, { title: '' , lastUser: ''})], total: 2, nextCursor: null }),
    })
    const tree = await open(ctx, { apiClient: api }, {})
    const rows = collectNodes(tree, (n) => typeof n.props?.['data-fl-hist-item'] === 'string')
    assert.ok(extractText(rows[0]).includes('修一下登录页的样式'))
    assert.equal(extractText(rows[0]).includes(uuid), false)
    assert.ok(extractText(rows[1]).includes('未命名会话'))
    ctx.harness.unmount()
  })

  it('is driven from the keyboard: arrows select, Enter imports and continues, Esc closes', async () => {
    const doc = createFakeDocument()
    const ctx = load({ document: doc })
    const opened = []
    const { api, calls } = makeApi({
      listHistory: async () => ({ ok: true, items: [entry(1), entry(2), entry(3)], total: 3, nextCursor: null }),
    })
    const props = { apiClient: api, openSession: (sid) => opened.push(sid), resultFlashMs: 0 }
    let tree = await open(ctx, props, {})
    assert.equal(doc.count('keydown'), 1, 'one document listener while open')
    assert.deepEqual(selectedKeys(tree), ['claude:s-1'], 'the first row starts selected')
    const press = (key, tgt = target('INPUT'), extra) => {
      const ev = doc.dispatch('keydown', keyEvent(key, tgt, extra))
      tree = ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
      return ev
    }

    const down = press('ArrowDown')
    assert.deepEqual(selectedKeys(tree), ['claude:s-2'])
    assert.equal(down.defaultPrevented, true)
    press('ArrowDown')
    press('ArrowDown')
    assert.deepEqual(selectedKeys(tree), ['claude:s-3'], 'stops at the last row')
    press('ArrowUp')
    assert.deepEqual(selectedKeys(tree), ['claude:s-2'])

    // Keys that belong to something else are left alone.
    const inSelect = press('ArrowDown', target('BUTTON', ['aria-haspopup']))
    assert.equal(inSelect.defaultPrevented, false, 'an open AppleSelect keeps its arrows')
    assert.deepEqual(selectedKeys(tree), ['claude:s-2'])
    press('ArrowDown', target('INPUT'), { isComposing: true })
    assert.deepEqual(selectedKeys(tree), ['claude:s-2'], 'an IME composition keeps its keys')
    const onButton = press('Enter', target('BUTTON'))
    assert.equal(calls.imports.length, 0, 'Enter on a focused button is that button')
    assert.equal(onButton.defaultPrevented, false)

    // Enter in the search box (or on a row) is 导入并续聊 for the selected row.
    press('Enter', target('INPUT'))
    await flush()
    assert.equal(calls.imports.length, 1)
    assert.equal(calls.imports[0].key, 'claude:s-2')
    assert.equal(calls.imports[0].mode, 'continue')
    assert.deepEqual(opened, ['fleet-acp-claude-new'])
    assert.equal(ctx.harness.render(ctx.plugin.AcpHistoryPicker, props), null)

    // Esc closes; an Esc already handled (an AppleSelect closing its popover) does not.
    tree = await open(ctx, props, {})
    const handled = press('Escape', target('INPUT'), { defaultPrevented: true })
    assert.ok(tree, 'an Escape that closed a popover leaves the picker open')
    assert.equal(handled.stopped, false)
    const esc = press('Escape')
    assert.equal(esc.stopped, true)
    assert.equal(tree, null, 'Esc closes the picker')
    assert.equal(doc.count('keydown'), 0, 'the listener goes away with it')
    ctx.harness.unmount()
  })

  it('runs a pending search before Enter may import, so Enter never imports a stale row', async () => {
    const timers = createFakeTimers()
    const doc = createFakeDocument()
    const ctx = load({ document: doc, timers })
    const { api, calls } = makeApi()
    const props = { apiClient: api, resultFlashMs: 0 }
    let tree = await open(ctx, props, {})
    byAttr(tree, 'data-fl-hist-search')[0].props.onChange({ target: { value: 'oauth' } })
    tree = ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    const before = calls.list.length

    const ev = doc.dispatch('keydown', keyEvent('Enter', target('INPUT')))
    ctx.harness.render(ctx.plugin.AcpHistoryPicker, props)
    await flush()
    assert.equal(ev.defaultPrevented, true)
    assert.equal(calls.imports.length, 0, 'the first Enter only runs the search')
    assert.equal(calls.list.length, before + 1)
    assert.equal(calls.list.at(-1).q, 'oauth')
    ctx.harness.unmount()
  })
})
