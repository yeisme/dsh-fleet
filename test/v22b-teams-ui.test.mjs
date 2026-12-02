import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { scanText } from './helpers/hard-rules.mjs'

function createFakeDoc() {
  return {
    head: { appendChild: (el) => el },
    body: { appendChild: (el) => el },
    documentElement: {
      clientWidth: 1440,
      clientHeight: 900,
      setAttribute() {},
      getAttribute: () => '',
      classList: { contains: () => false, toggle() {} },
    },
    createElement: (tag) => ({
      tagName: tag,
      dataset: {},
      style: {},
      isConnected: true,
      classList: { contains: () => false, toggle() {}, add() {}, remove() {} },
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

function createHookHarness(extraSeeds = {}) {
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
    ...extraSeeds,
  }

  function renderElement(node, depth = 0, pathKey = 'root') {
    if (depth > 48 || node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) {
      return node
        .map((n, i) => renderElement(n, depth + 1, `${pathKey}[${n?.key ?? i}]`))
        .filter((v) => v !== null)
    }
    if (typeof node === 'object') {
      if (node.type === Fragment) return renderElement(node.props?.children, depth + 1, `${pathKey}.F`)
      if (typeof node.type === 'function') {
        if (node.type.prototype && typeof node.type.prototype.render === 'function') {
          const inst = new node.type(node.props || {})
          return renderElement(inst.render(), depth + 1, `${pathKey}/${node.type.name || 'Class'}`)
        }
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
      if (props.ref && typeof props.ref === 'object' && !props.ref.current) {
        props.ref.current = {
          style: {},
          scrollHeight: 48,
          focus() {},
          setSelectionRange() {},
          querySelector: () => null,
        }
      }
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

  return { seeds, render }
}

function loadBundle(code, seeds) {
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
    document: createFakeDoc(),
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  new vm.Script(code, { filename: 'v22b-teams-bundle.js' }).runInContext(sandbox)
  if (handoff === undefined) throw new Error('bundle never called window.__ModuleLoader__.load')
  const hostRequire = (spec) => {
    if (Object.hasOwn(seeds, spec)) return seeds[spec]
    throw new Error(`Unexpected external import: ${spec}`)
  }
  return handoff.factory(hostRequire)
}

function findAll(tree, pred, acc = []) {
  if (!tree || typeof tree !== 'object') return acc
  if (Array.isArray(tree)) {
    for (const item of tree) findAll(item, pred, acc)
    return acc
  }
  if (pred(tree)) acc.push(tree)
  if (tree.props?.children !== undefined) findAll(tree.props.children, pred, acc)
  return acc
}

function findOne(tree, pred) {
  return findAll(tree, pred)[0] || null
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object' && node.props?.children !== undefined) return textOf(node.props.children)
  return ''
}

const flushMicrotasks = () => new Promise((r) => setTimeout(r, 10))
const plain = (v) => JSON.parse(JSON.stringify(v))

function makeSampleSnapshot() {
  const baseAt = Date.now() - 120_000
  return {
    teams: [
      {
        id: 'team-alpha',
        name: 'Alpha 协同编队',
        source: 'dsh-native',
        state: 'active',
        cwd: '/repo/dsh-fleet',
        members: [
          { id: 'm-lead', paneId: 'dsh:lead', name: 'Alice', role: 'lead', runtime: 'dsh-native', status: 'working', summary: '架构评审' },
          { id: 'm-dev', paneId: 'acp:dev', name: 'Bob', role: 'teammate', runtime: 'acp', status: 'idle', summary: '待命' },
        ],
        tasks: [
          { id: 'T-101', subject: '实现飞书群聊工作台', status: 'in_progress', owner: 'Bob', writeScopes: ['src/features/teams/index.jsx'] },
          { id: 'T-102', subject: '补充回归单测', status: 'pending', owner: 'Alice', writeScopes: ['test/v22b-teams-ui.test.mjs'] },
        ],
        messages: [
          {
            id: 'msg-1',
            sender: 'Alice',
            senderId: 'm-lead',
            text: '各位请注意，今日封板前完成 @Bob 的评审',
            at: baseAt,
            pinned: true,
            mentions: [{ kind: 'member', id: 'm-dev', label: 'Bob' }],
            attachments: [{ kind: 'file', path: 'src/ui/im/im-message-feed.jsx', title: 'im-message-feed.jsx', added: 42, removed: 5 }],
            acks: [{ kind: 'ack', by: 'Alice', at: baseAt + 1000 }],
          },
          {
            id: 'msg-2',
            sender: 'Bob',
            senderId: 'm-dev',
            text: '收到，已关联任务 #T-101',
            at: baseAt + 30_000,
            linkedTaskId: 'T-101',
            mentions: [{ kind: 'task', id: 'T-101', label: 'T-101' }],
          },
          {
            id: 'msg-1-reply',
            sender: 'Bob',
            senderId: 'm-dev',
            threadParentId: 'msg-1',
            text: '话题内回复：正在检查样式',
            at: baseAt + 40_000,
          },
        ],
      },
      {
        id: 'team-beta',
        name: 'Beta 验证队',
        source: 'swarm',
        state: 'active',
        cwd: '/repo/dsh-fleet',
        members: [{ id: 'm-qa', paneId: 'herdr:qa', name: 'Carol', role: 'lead', runtime: 'herdr', status: 'idle' }],
        tasks: [],
        messages: [],
      },
    ],
    writeScopeConflicts: [],
  }
}

describe('V22-B Teams Feishu/WeChat Group Chat Workbench', () => {
  let bundleCode = ''

  before(() => {
    if (!hasBun) return
    const built = build(['--entry', path.join(ROOT, 'src/features/teams/index.jsx'), '--no-legacy'])
    assert.equal(built.status, 0, `src/features/teams/index.jsx bundle failed:\n${built.stderr}`)
    bundleCode = built.code
  })

  it('hard rules: zero raw fetch, zero /plugin/fleet/, zero <select>, zero backdrop-filter, zero UI emoji, zero --dsw-*', () => {
    const src = readFileSync(path.join(ROOT, 'src/features/teams/index.jsx'), 'utf8')
    assert.equal(/\bfetch\s*\(/.test(src), false, 'must not contain raw fetch()')
    assert.equal(src.includes('/plugin/fleet/'), false, 'must not contain /plugin/fleet/ literals')
    assert.equal(/<select\b/i.test(src), false, 'must not contain native <select>')
    assert.equal(/backdrop-filter/i.test(src), false, 'must not contain backdrop-filter')
    assert.equal(/--dsw-/.test(src), false, 'must not contain --dsw-* tokens')
    assert.equal(/[\u{1F000}-\u{1FAFF}]/u.test(src), false, 'must not contain UI emoji')
    assert.deepEqual(scanText(src), [], 'hard-rules scanner must pass')
  })

  it('preserves all existing exports (TeamTaskBoard, TeamLauncherDrawer, MultiAgentWaterfall, TeamsView, default)', { skip: !hasBun }, () => {
    const harness = createHookHarness()
    const mod = loadBundle(bundleCode, harness.seeds)
    assert.equal(typeof mod.TeamTaskBoard, 'function')
    assert.equal(typeof mod.TeamLauncherDrawer, 'function')
    assert.equal(typeof mod.MultiAgentWaterfall, 'function')
    assert.equal(typeof mod.TeamsView, 'function')
    assert.equal(mod.default, mod.TeamsView)
  })

  it('renders overview compact ImMentionComposer and upgrades messages tab to Feishu 2-column workbench', { skip: !hasBun }, async () => {
    const harness = createHookHarness()
    const { TeamsView } = loadBundle(bundleCode, harness.seeds)
    const calls = {
      send: [],
      update: [],
      toTask: [],
      forward: [],
      openChat: [],
    }
    const snap = makeSampleSnapshot()
    const transport = {
      getTeams: async () => snap,
      listBots: async () => ({ bots: [{ id: 'bot-ci', name: 'CI-Bot', status: 'online', description: 'CI 助手' }] }),
      listCheckpoints: async () => ({ checkpoints: [{ id: 'CP-01', label: '封板前快照', branch: 'main' }] }),
      sendTeamMessage: async (teamId, payload) => { calls.send.push({ teamId, payload }); return { ok: true } },
      updateTeamMessage: async (teamId, msgId, payload) => { calls.update.push({ teamId, msgId, payload }); return { ok: true } },
      convertTeamMessageToTask: async (teamId, msgId, payload) => { calls.toTask.push({ teamId, msgId, payload }); return { ok: true, task: { id: 'T-200' } } },
      forwardTeamMessage: async (teamId, msgId, payload) => { calls.forward.push({ teamId, msgId, payload }); return { ok: true } },
    }
    const props = {
      transport,
      panes: [],
      bindings: [],
      onOpenNativeChat: (m) => calls.openChat.push(m),
    }

    let tree = harness.render(TeamsView, props)
    await flushMicrotasks()
    tree = harness.render(TeamsView, props)
    await flushMicrotasks()
    tree = harness.render(TeamsView, props)

    // Preserves data-fleet-view="teams"
    assert.ok(findOne(tree, (n) => n.props?.['data-fleet-view'] === 'teams'))

    // Overview bottom quick bar uses compact ImMentionComposer instead of legacy <input>
    const overviewComp = findOne(tree, (n) => n.props?.['data-team-overview-composer'] === 'true')
    assert.ok(overviewComp, 'overview should have upgraded compact composer')
    assert.ok(findOne(overviewComp, (n) => n.props?.['data-im-composer'] === 'true'))
    assert.equal(findOne(overviewComp, (n) => n.type === 'input'), null, 'no legacy single-line input')

    // Switch to messages tab
    const msgTabBtn = findOne(tree, (n) => n.props?.['data-team-subtab'] === 'messages')
    assert.ok(msgTabBtn, 'messages subtab button must exist')
    msgTabBtn.props.onClick()
    tree = harness.render(TeamsView, props)

    // 2-column Feishu workbench structure
    const split = findOne(tree, (n) => n.props?.['data-im-team-split'] === 'true')
    assert.ok(split, 'fl-im-team-split must render')
    assert.ok(String(split.props.className).includes('fl-im-team-split'))
    assert.equal(String(split.props.className).includes('is-collapsed'), false)

    // Pinned announcement banner
    const pinBar = findOne(tree, (n) => n.props?.['data-im-pin-bar'] === 'true')
    assert.ok(pinBar, 'pinned announcement banner must render for pinned messages')
    assert.ok(textOf(pinBar).includes('置顶公告'))

    // Filter pills
    for (const id of ['all', 'mentions', 'files', 'tasks', 'pinned']) {
      assert.ok(findOne(tree, (n) => n.props?.['data-im-msg-filter'] === id), `filter pill ${id} must exist`)
    }

    // Main feed filters out thread replies (msg-1-reply) and shows 2 root messages with thread count on msg-1
    const feed = findOne(tree, (n) => n.props?.['data-im-feed'] === 'true')
    assert.ok(feed)
    const rows = findAll(feed, (n) => Boolean(n.props?.['data-im-msg-id']))
    assert.deepEqual(rows.map((r) => r.props['data-im-msg-id']), ['msg-1', 'msg-2'])
    const threadBtn = findOne(feed, (n) => n.props?.['data-im-thread-btn'] === 'msg-1')
    assert.ok(threadBtn, 'parent msg-1 must show thread reply count button')
    assert.ok(textOf(threadBtn).includes('1 条话题回复'))

    // Filter by 'pinned' -> only msg-1 shown
    findOne(tree, (n) => n.props?.['data-im-msg-filter'] === 'pinned').props.onClick()
    tree = harness.render(TeamsView, props)
    const pinnedRows = findAll(
      findOne(tree, (n) => n.props?.['data-im-feed'] === 'true'),
      (n) => Boolean(n.props?.['data-im-msg-id']),
    )
    assert.deepEqual(pinnedRows.map((r) => r.props['data-im-msg-id']), ['msg-1'])

    // Reset filter to 'all'
    findOne(tree, (n) => n.props?.['data-im-msg-filter'] === 'all').props.onClick()
    tree = harness.render(TeamsView, props)

    // Right Group Context Sidebar: members / files / tasks
    const side = findOne(tree, (n) => n.props?.['data-im-team-side'] === 'true')
    assert.ok(side, 'right group context sidebar must render')
    assert.ok(findOne(side, (n) => n.props?.['data-im-side-member'] === 'm-lead'))
    assert.ok(findOne(side, (n) => n.props?.['data-im-side-member'] === 'm-dev'))

    // Clicking @TA inserts @Bob into composer
    findOne(side, (n) => n.props?.['data-im-side-mention'] === 'm-dev').props.onClick()
    tree = harness.render(TeamsView, props)
    const textareaAfterAt = findOne(tree, (n) => n.props?.['data-im-textarea'] === 'true')
    assert.ok(String(textareaAfterAt.props.value).includes('@Bob '))

    // Switch sidebar to 'files' -> shows aggregated message attachment + task writeScopes
    findOne(tree, (n) => n.props?.['data-im-side-tab'] === 'files').props.onClick()
    tree = harness.render(TeamsView, props)
    assert.ok(findOne(tree, (n) => n.props?.['data-im-side-file'] === 'src/ui/im/im-message-feed.jsx'))
    assert.ok(findOne(tree, (n) => n.props?.['data-im-side-file'] === 'src/features/teams/index.jsx'))

    // Switch sidebar to 'tasks' -> shows team tasks with #引用
    findOne(tree, (n) => n.props?.['data-im-side-tab'] === 'tasks').props.onClick()
    tree = harness.render(TeamsView, props)
    assert.ok(findOne(tree, (n) => n.props?.['data-im-side-task'] === 'T-101'))

    // Collapse right sidebar via 群侧栏 toggle
    findOne(tree, (n) => n.props?.['data-im-side-toggle'] === 'true').props.onClick()
    tree = harness.render(TeamsView, props)
    assert.equal(findOne(tree, (n) => n.props?.['data-im-team-side'] === 'true'), null)
    assert.ok(String(findOne(tree, (n) => n.props?.['data-im-team-split'] === 'true').props.className).includes('is-collapsed'))

    // Open thread drawer by clicking thread button on msg-1
    findOne(tree, (n) => n.props?.['data-im-thread-btn'] === 'msg-1').props.onClick()
    tree = harness.render(TeamsView, props)
    const drawer = findOne(tree, (n) => n.props?.['data-im-thread-drawer'] === 'true')
    assert.ok(drawer, 'ImThreadDrawer must open for msg-1')
    assert.equal(drawer.props['data-im-thread-parent'], 'msg-1')
    assert.ok(textOf(drawer).includes('话题内回复：正在检查样式'))

    // Send a thread reply inside drawer -> calls transport.sendTeamMessage with threadParentId
    const drawerTextarea = findOne(drawer, (n) => n.props?.['data-im-textarea'] === 'true')
    drawerTextarea.props.onChange({ target: { value: '收到，样式已确认', selectionStart: 8 } })
    tree = harness.render(TeamsView, props)
    const drawerSendBtn = findOne(
      findOne(tree, (n) => n.props?.['data-im-thread-drawer'] === 'true'),
      (n) => n.props?.['data-im-send-btn'] === 'true',
    )
    drawerSendBtn.props.onClick()
    await flushMicrotasks()
    assert.equal(calls.send.length, 1)
    assert.equal(calls.send[0].payload.threadParentId, 'msg-1')
    assert.equal(calls.send[0].payload.text, '收到，样式已确认')

    // Close thread drawer
    findOne(tree, (n) => n.props?.['data-im-thread-close'] === 'true').props.onClick()
    tree = harness.render(TeamsView, props)
    assert.equal(findOne(tree, (n) => n.props?.['data-im-thread-drawer'] === 'true'), null)

    // Wire actions: pin, ack, convert-to-task, forward
    const msg1Row = findOne(tree, (n) => n.props?.['data-im-msg-id'] === 'msg-1')
    findOne(msg1Row, (n) => n.props?.['data-im-act'] === 'pin').props.onClick()
    await flushMicrotasks()
    assert.equal(calls.update[0].payload.action, 'unpin')

    findOne(msg1Row, (n) => n.props?.['data-im-act'] === 'ack:resolved').props.onClick()
    await flushMicrotasks()
    assert.deepEqual(plain(calls.update[1].payload), { action: 'ack', ackKind: 'resolved', by: 'user' })

    findOne(msg1Row, (n) => n.props?.['data-im-act'] === 'to-task').props.onClick()
    await flushMicrotasks()
    assert.equal(calls.toTask.length, 1)
    assert.equal(calls.toTask[0].msgId, 'msg-1')

    // Forward popover -> pick external bot
    findOne(msg1Row, (n) => n.props?.['data-im-act'] === 'forward').props.onClick()
    tree = harness.render(TeamsView, props)
    const fwPop = findOne(tree, (n) => n.props?.['data-im-forward-popover'] === 'true')
    assert.ok(fwPop, 'forward popover must appear')
    findOne(fwPop, (n) => n.props?.['data-im-forward-target'] === 'bot:bot-ci').props.onClick()
    await flushMicrotasks()
    assert.equal(calls.forward.length, 1)
    assert.deepEqual(plain(calls.forward[0].payload), { botId: 'bot-ci', sender: 'user' })

    // Slash command /announce sends with pinned: true
    tree = harness.render(TeamsView, props)
    const mainTextarea = findOne(tree, (n) => n.props?.['data-im-textarea'] === 'true')
    mainTextarea.props.onChange({ target: { value: '/announce 今晚 20:00 封板', selectionStart: 19 } })
    tree = harness.render(TeamsView, props)
    findOne(tree, (n) => n.props?.['data-im-send-btn'] === 'true').props.onClick()
    await flushMicrotasks()
    assert.equal(calls.send.length, 2)
    assert.equal(calls.send[1].payload.pinned, true)
    assert.equal(calls.send[1].payload.text, '今晚 20:00 封板')

    // Clicking linked task chip jumps to board tab
    tree = harness.render(TeamsView, props)
    const msg2Row = findOne(tree, (n) => n.props?.['data-im-msg-id'] === 'msg-2')
    const linkedTaskBtn = findOne(msg2Row, (n) => n.props?.['data-im-chip-kind'] === 'task' && textOf(n).includes('已关联任务'))
    assert.ok(linkedTaskBtn)
    findOne(linkedTaskBtn, (n) => n.type === 'button').props.onClick({ stopPropagation() {} })
    tree = harness.render(TeamsView, props)
    const boardTab = findOne(tree, (n) => n.props?.['data-team-subtab'] === 'board')
    assert.equal(boardTab.props['aria-selected'], true)
  })
})
