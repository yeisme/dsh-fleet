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

function loadBundle(code, seeds, { fileName = 'v22b-bots-bundle.js', document = createFakeDoc() } = {}) {
  let handoff
  const sandbox = {
    window: {
      __ModuleLoader__: { load: (h) => { handoff = h } },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
    navigator: { clipboard: { writeText() {} } },
    setTimeout: () => 0,
    clearTimeout() {},
    document,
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

const flush = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

const SAMPLE_BOTS = [
  {
    id: 'ci-guard',
    name: 'CI 审批助手',
    kind: 'webhook',
    status: 'ready',
    hasToken: true,
    description: '自动化构建、发布审批与覆盖率播报',
    boundTeamIds: ['team-alpha', 'team-beta'],
    lastHeartbeatAt: Date.now() - 45_000,
    commands: [
      { name: '/ping', description: '检查连通性' },
      { name: '/deploy', description: '发起发布审批' },
      { name: '/status', description: '查看流水线状态' },
    ],
  },
  {
    id: 'ops-daemon',
    name: '巡检守护 Bot',
    kind: 'daemon',
    status: 'offline',
    hasToken: false,
    description: '夜间巡检与日志归档',
    boundTeamIds: [],
    lastHeartbeatAt: Date.now() - 7_200_000,
  },
]

const SAMPLE_FRAMES = [
  { kind: 'session', id: 'f-sess', sessionId: 's1', cwd: '/repo' },
  { kind: 'text', id: 'f-1', role: 'user', text: '请汇报主干构建状态', at: Date.now() - 180_000 },
  {
    kind: 'text',
    id: 'f-2',
    role: 'assistant',
    text: '构建已通过，附带变更清单：',
    at: Date.now() - 120_000,
    attachments: [{ kind: 'file', path: 'src/features/connections/sections/bots/index.jsx', title: 'index.jsx', added: 42, removed: 8 }],
  },
  {
    kind: 'card',
    id: 'f-card-1',
    tone: 'warning',
    title: '生产发布审批 #REL-42',
    summary: '等待人工确认后推送至预发集群',
    fields: [
      { label: '分支', value: 'v22b-release' },
      { label: '测试通过率', value: '100%' },
    ],
    actions: [
      { id: 'approve', label: '批准发布', style: 'primary' },
      { id: 'reject', label: '驳回', style: 'danger' },
    ],
    resolvedAction: null,
    at: Date.now() - 60_000,
  },
  {
    kind: 'work',
    id: 'f-work-1',
    summary: '执行发布前校验',
    rows: [{ verb: 'test', object: 'v22b-suite', outcome: 'ok', ms: 320 }],
    at: Date.now() - 30_000,
  },
  {
    kind: 'final',
    id: 'f-final-1',
    text: '所有预检步骤均已就绪。',
    reason: 'done',
    at: Date.now() - 10_000,
  },
]

describe('V22-B Bots Interactive Console & Cards UI', { skip: !hasBun && 'bun is not installed' }, () => {
  let botsCode

  before(() => {
    const built = build(['--entry', path.join(ROOT, 'src/features/connections/sections/bots/index.jsx'), '--no-legacy'])
    assert.equal(built.status, 0, `bots/index.jsx bundle failed:\n${built.stderr}`)
    botsCode = built.code
  })

  it('renders Master-Detail layout, roster search, and online/offline filtering', async () => {
    const h = createHookHarness()
    const { plugin } = loadBundle(botsCode, h.seeds)
    const { BotsSection } = plugin

    const getFramesCalls = []
    const mockApi = {
      bots: {
        async getBotFrames(botId) {
          getFramesCalls.push(botId)
          return { ok: true, frames: botId === 'ci-guard' ? SAMPLE_FRAMES : [] }
        },
      },
    }

    const props = {
      bots: SAMPLE_BOTS,
      api: mockApi,
      teams: [{ id: 'team-alpha', name: 'Alpha 编队' }, { id: 'team-beta', name: 'Beta 编队' }],
    }

    let tree = h.render(BotsSection, props)
    await Promise.resolve()
    tree = h.render(BotsSection, props)

    assert.equal(collectNodes(tree, (n) => n.props?.['data-bots-split'] === 'true').length, 1)
    assert.equal(collectNodes(tree, (n) => n.props?.['data-bots-roster'] === 'true').length, 1)
    assert.equal(collectNodes(tree, (n) => n.props?.['data-bots-main'] === 'true').length, 1)
    assert.equal(getFramesCalls[0], 'ci-guard')

    // Both bots visible initially + team count badge
    let items = collectNodes(tree, (n) => typeof n.props?.['data-bot-item'] === 'string')
    assert.equal(items.length, 2)
    assert.equal(collectNodes(tree, (n) => n.props?.['data-bot-team-badge'] === 2).length, 1)

    // Filter online
    const onlineBtn = collectNodes(tree, (n) => n.props?.['data-bots-filter'] === 'online')[0]
    onlineBtn.props.onClick()
    tree = h.render(BotsSection, props)
    items = collectNodes(tree, (n) => typeof n.props?.['data-bot-item'] === 'string')
    assert.deepEqual(items.map((n) => n.props['data-bot-item']), ['ci-guard'])

    // Filter offline
    const offlineBtn = collectNodes(tree, (n) => n.props?.['data-bots-filter'] === 'offline')[0]
    offlineBtn.props.onClick()
    tree = h.render(BotsSection, props)
    items = collectNodes(tree, (n) => typeof n.props?.['data-bot-item'] === 'string')
    assert.deepEqual(items.map((n) => n.props['data-bot-item']), ['ops-daemon'])

    // Reset filter to all & search by name
    collectNodes(tree, (n) => n.props?.['data-bots-filter'] === 'all')[0].props.onClick()
    tree = h.render(BotsSection, props)
    const searchInput = collectNodes(tree, (n) => n.props?.['data-bots-search'] === 'true')[0]
    searchInput.props.onChange({ target: { value: '巡检' } })
    tree = h.render(BotsSection, props)
    items = collectNodes(tree, (n) => typeof n.props?.['data-bot-item'] === 'string')
    assert.deepEqual(items.map((n) => n.props['data-bot-item']), ['ops-daemon'])

    h.unmount()
  })

  it('converts Bot frames to IM feed messages (file cards + interactive cards) and triggers card actions optimistically', async () => {
    const h = createHookHarness()
    const { plugin } = loadBundle(botsCode, h.seeds)
    const { BotsSection } = plugin

    const cardActionCalls = []
    const mockApi = {
      bots: {
        async getBotFrames() {
          return { ok: true, frames: structuredClone(SAMPLE_FRAMES) }
        },
        async triggerBotCardAction(botId, payload) {
          cardActionCalls.push({ botId, payload })
          return {
            ok: true,
            frame: {
              ...SAMPLE_FRAMES[3],
              resolvedAction: { actionId: payload.actionId, label: payload.label, actor: 'user', at: Date.now() },
            },
          }
        },
      },
    }

    const props = { bots: SAMPLE_BOTS, api: mockApi }
    let tree = h.render(BotsSection, props)
    await flush()
    tree = h.render(BotsSection, props)

    // Session frame skipped; 5 renderable frames remain
    const rows = collectNodes(tree, (n) => typeof n.props?.['data-im-msg-id'] === 'string')
    assert.equal(rows.length, 5)
    assert.equal(rows[0].props['data-im-self'], 'true')
    assert.equal(rows[1].props['data-im-self'], 'false')

    // File card & interactive card both rendered
    assert.equal(collectNodes(tree, (n) => typeof n.props?.['data-im-file-card'] === 'string').length, 1)
    const icard = collectNodes(tree, (n) => typeof n.props?.['data-im-interactive-card'] === 'string')[0]
    assert.ok(icard)
    assert.equal(icard.props['data-im-card-tone'], 'amber')

    // Click Approve action on interactive card
    const approveBtn = collectNodes(tree, (n) => n.props?.['data-im-card-action'] === 'approve')[0]
    assert.ok(approveBtn)
    approveBtn.props.onClick({ stopPropagation() {} })
    tree = h.render(BotsSection, props)

    assert.equal(cardActionCalls.length, 1)
    assert.equal(cardActionCalls[0].botId, 'ci-guard')
    assert.deepEqual(
      JSON.parse(JSON.stringify(cardActionCalls[0].payload)),
      { frameId: 'f-card-1', actionId: 'approve', label: '批准发布' },
    )
    const resolvedBadge = collectNodes(tree, (n) => n.props?.['data-im-card-resolved'] === 'true')[0]
    assert.ok(resolvedBadge)
    assert.match(extractText(resolvedBadge), /批准发布/)

    h.unmount()
  })

  it('dispatches quick command chips, test ping, and composer messages with optimistic user bubble + quote/ack', async () => {
    const h = createHookHarness()
    const { plugin } = loadBundle(botsCode, h.seeds)
    const { BotsSection } = plugin

    const sentCalls = []
    const mockApi = {
      bots: {
        async getBotFrames() {
          return { ok: true, frames: [SAMPLE_FRAMES[1]] }
        },
        async sendBotMessage(botId, payload) {
          sentCalls.push({ botId, payload })
          return {
            ok: true,
            frame: { kind: 'text', id: `srv-${sentCalls.length}`, role: 'user', text: payload.text, at: Date.now() },
          }
        },
      },
    }

    const props = { bots: SAMPLE_BOTS, api: mockApi }
    let tree = h.render(BotsSection, props)
    await flush()
    tree = h.render(BotsSection, props)

    // Quick command chip click (/deploy)
    const deployChip = collectNodes(tree, (n) => n.props?.['data-bot-cmd'] === '/deploy')[0]
    assert.ok(deployChip)
    deployChip.props.onClick()
    await flush()
    tree = h.render(BotsSection, props)
    assert.equal(sentCalls.length, 1)
    assert.equal(sentCalls[0].botId, 'ci-guard')
    assert.equal(sentCalls[0].payload.text, '/deploy')
    assert.equal(sentCalls[0].payload.command, '/deploy')

    // Quote reply + Composer send
    const quoteBtn = collectNodes(tree, (n) => n.props?.['data-im-act'] === 'quote')[0]
    assert.ok(quoteBtn)
    quoteBtn.props.onClick()
    tree = h.render(BotsSection, props)
    assert.equal(collectNodes(tree, (n) => n.props?.['data-im-comp-quote'] === 'true').length, 1)

    const textarea = collectNodes(tree, (n) => n.props?.['data-im-textarea'] === 'true')[0]
    textarea.props.onChange({ target: { value: '请执行灰度回滚检查', selectionStart: 9 } })
    tree = h.render(BotsSection, props)
    const sendBtn = collectNodes(tree, (n) => n.props?.['data-im-send-btn'] === 'true')[0]
    sendBtn.props.onClick()
    await flush()
    tree = h.render(BotsSection, props)

    assert.equal(sentCalls.length, 2)
    assert.equal(sentCalls[1].payload.text, '请执行灰度回滚检查')
    assert.ok(sentCalls[1].payload.replyTo)

    // Ack toggle works cleanly
    const ackBtn = collectNodes(tree, (n) => n.props?.['data-im-act'] === 'ack:ack')[0]
    assert.ok(ackBtn)
    ackBtn.props.onClick()
    tree = h.render(BotsSection, props)
    assert.equal(collectNodes(tree, (n) => n.props?.['data-im-ack-chip'] === 'ack').length, 1)

    h.unmount()
  })

  it('toggles collapsible config & notification drawer, rotates token, and preserves standalone BotConnectSheet / NotifyRuleEditor', async () => {
    const h = createHookHarness()
    const { plugin } = loadBundle(botsCode, h.seeds)
    const { BotsSection, BotConnectSheet, NotifyRuleEditor } = plugin

    let rotatedFor = null
    let savedRule = null
    let testedNotify = null
    let registeredPayload = null

    const mockApi = {
      bots: {
        async getBotFrames() { return { ok: true, frames: [] } },
        async rotateBotToken(botId) {
          rotatedFor = botId
          return { ok: true, id: botId, token: 'bot-tok-once-999' }
        },
      },
    }

    const props = {
      bots: SAMPLE_BOTS,
      api: mockApi,
      onRegister: (p) => { registeredPayload = p; return Promise.resolve({ ok: true, token: 'reg-tok-123' }) },
      onSaveRule: (p) => { savedRule = p },
      onTestNotification: (p) => { testedNotify = p },
    }

    let tree = h.render(BotsSection, props)
    // Drawer closed initially
    assert.equal(collectNodes(tree, (n) => n.props?.['data-bots-drawer'] === 'true').length, 0)

    // Open config & notify drawer
    collectNodes(tree, (n) => n.props?.['data-bots-drawer-toggle'] === 'true')[0].props.onClick()
    tree = h.render(BotsSection, props)
    assert.equal(collectNodes(tree, (n) => n.props?.['data-bots-drawer'] === 'true').length, 1)
    assert.equal(collectNodes(tree, (n) => n.props?.['data-bots-token-card'] === 'true').length, 1)
    assert.equal(collectNodes(tree, (n) => n.props?.['data-notify-rule-editor'] === 'true').length, 1)

    // Rotate token -> copy-once token displayed
    const rotateBtn = collectNodes(tree, (n) => n.props?.['data-bots-rotate-token'] === 'true')[0]
    rotateBtn.props.onClick()
    await flush()
    tree = h.render(BotsSection, props)
    assert.equal(rotatedFor, 'ci-guard')
    const secretBox = collectNodes(tree, (n) => n.props?.['data-bots-rotated-secret'] === 'true')[0]
    assert.ok(secretBox)
    assert.match(extractText(secretBox), /bot-tok-once-999/)

    // Switch to register tab via + 接入 Bot
    collectNodes(tree, (n) => n.props?.['data-bots-add-btn'] === 'true')[0].props.onClick()
    tree = h.render(BotsSection, props)
    assert.equal(collectNodes(tree, (n) => n.props?.['data-bot-connect-sheet'] === 'true').length, 1)

    // Standalone BotConnectSheet backward compatibility
    const h2 = createHookHarness()
    const { plugin: p2 } = loadBundle(botsCode, h2.seeds)
    let sheetTree = h2.render(p2.BotConnectSheet, { onRegister: props.onRegister })
    const inputs = collectNodes(sheetTree, (n) => n.type === 'input')
    inputs[0].props.onChange({ target: { value: 'release-bot' } })
    inputs[1].props.onChange({ target: { value: '发布机器人' } })
    sheetTree = h2.render(p2.BotConnectSheet, { onRegister: props.onRegister })
    const form = collectNodes(sheetTree, (n) => n.type === 'form')[0]
    form.props.onSubmit({ preventDefault() {} })
    await flush()
    sheetTree = h2.render(p2.BotConnectSheet, { onRegister: props.onRegister })
    assert.equal(registeredPayload.id, 'release-bot')
    assert.equal(registeredPayload.confirm, true)
    assert.match(extractText(sheetTree), /reg-tok-123/)

    // Standalone NotifyRuleEditor backward compatibility
    const h3 = createHookHarness()
    const { plugin: p3 } = loadBundle(botsCode, h3.seeds)
    const notifyTree = h3.render(p3.NotifyRuleEditor, { onSave: props.onSaveRule, onTest: props.onTestNotification })
    const buttons = collectNodes(notifyTree, (n) => n.type === 'button')
    buttons.find((b) => extractText(b).includes('保存规则')).props.onClick()
    buttons.find((b) => extractText(b).includes('发送测试通知')).props.onClick()
    assert.equal(savedRule.confirm, true)
    assert.equal(savedRule.onlyWhenAway, true)
    assert.equal(testedNotify.confirm, true)

    // Empty state renders BotConnectSheet onboarding gracefully with legacy props only
    const h4 = createHookHarness()
    const { plugin: p4 } = loadBundle(botsCode, h4.seeds)
    const emptyTree = h4.render(p4.BotsSection, { bots: [] })
    assert.equal(collectNodes(emptyTree, (n) => n.props?.['data-bots-empty-state'] === 'true').length, 1)
    assert.equal(collectNodes(emptyTree, (n) => n.props?.['data-bot-connect-sheet'] === 'true').length, 1)

    h.unmount()
    h2.unmount()
    h3.unmount()
    h4.unmount()
  })

  it('satisfies hard rules: zero raw fetch, zero /plugin/fleet/, zero native select, zero backdrop-filter, zero --dsw-*, zero emoji', () => {
    const filePath = path.join(ROOT, 'src/features/connections/sections/bots/index.jsx')
    const src = readFileSync(filePath, 'utf8')
    assert.deepEqual(scanText(src), [])
    assert.doesNotMatch(src, /\bfetch\s*\(/)
    assert.doesNotMatch(src, /\/plugin\/fleet\//)
    assert.doesNotMatch(src, /<select[\s>]/i)
    assert.doesNotMatch(src, /backdrop-filter/i)
    assert.doesNotMatch(src, /--dsw-/)
    assert.doesNotMatch(src, /\p{Extended_Pictographic}/u)
  })
})
