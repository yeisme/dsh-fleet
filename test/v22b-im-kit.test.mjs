import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { scanText } from './helpers/hard-rules.mjs'

const plain = (value) => JSON.parse(JSON.stringify(value))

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
    if (depth > 40 || node === null || node === undefined || typeof node === 'boolean') return null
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

function loadBundle(code, seeds, { fileName = 'v22b-im-bundle.js', document = createFakeDoc() } = {}) {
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

describe('V22-B Shared Feishu/WeChat IM Component Kit', { skip: !hasBun && 'bun is not installed' }, () => {
  let imKitCode

  before(() => {
    const res = build(['--entry', path.join(ROOT, 'src/ui/im/index.js'), '--no-legacy'])
    assert.equal(res.status, 0, `src/ui/im/index.js bundle failed:\n${res.stderr}`)
    imKitCode = res.code
  })

  it('exports all barrel symbols and pure helpers (groupMessagesForFeed, parseTriggerAtCursor, extractMentionsFromText)', () => {
    const h = createHookHarness()
    const { plugin: im } = loadBundle(imKitCode, h.seeds)

    for (const name of [
      'ImFileCard',
      'ImAttachmentList',
      'ImDiffCard',
      'ImInteractiveCard',
      'ImReferenceChip',
      'ImMessageFeed',
      'groupMessagesForFeed',
      'ACK_KINDS',
      'ImMentionComposer',
      'parseTriggerAtCursor',
      'extractMentionsFromText',
      'ImThreadDrawer',
    ]) {
      assert.ok(im[name], `index.js must export ${name}`)
    }

    assert.equal(im.ACK_KINDS.length, 4)
    assert.deepEqual(
      plain(im.ACK_KINDS.map((a) => a.kind)),
      ['ack', 'reviewing', 'resolved', 'risk'],
    )

    // groupMessagesForFeed: 5-min divider + 2-min same-sender collapse
    const t0 = 1_700_000_000_000
    const grouped = im.groupMessagesForFeed([
      { id: 'm1', sender: 'alice', text: 'first', at: t0 },
      { id: 'm2', sender: 'alice', text: 'second within 2m', at: t0 + 60_000 },
      { id: 'm3', sender: 'bob', text: 'other sender', at: t0 + 90_000 },
      { id: 'm4', sender: 'bob', text: 'after 6m gap', at: t0 + 450_000 },
    ])
    assert.equal(grouped[0].showTimeDivider, true)
    assert.equal(grouped[0].collapsedHeader, false)
    assert.equal(grouped[1].showTimeDivider, false)
    assert.equal(grouped[1].collapsedHeader, true)
    assert.equal(grouped[2].showTimeDivider, false)
    assert.equal(grouped[2].collapsedHeader, false)
    assert.equal(grouped[3].showTimeDivider, true)
    assert.equal(grouped[3].collapsedHeader, false)

    // parseTriggerAtCursor
    assert.deepEqual(plain(im.parseTriggerAtCursor('hello @ali', 10)), {
      trigger: '@', query: 'ali', start: 6, end: 10,
    })
    assert.deepEqual(plain(im.parseTriggerAtCursor('see #T-12', 9)), {
      trigger: '#', query: 'T-12', start: 4, end: 9,
    })
    assert.deepEqual(plain(im.parseTriggerAtCursor('/ass', 4)), {
      trigger: '/', query: 'ass', start: 0, end: 4,
    })
    assert.equal(im.parseTriggerAtCursor('email foo@bar.com', 17), null)
    assert.equal(im.parseTriggerAtCursor('not /cmd mid line', 8), null)

    // extractMentionsFromText
    const mentions = im.extractMentionsFromText(
      '@所有人 请 @alice @bot:DeployBot 检查 @src/app.js 并关联 #T-12 与 #CP-08',
      {
        members: [{ id: 'm-alice', name: 'alice', runtime: 'DSH' }],
        bots: [{ id: 'b-deploy', name: 'DeployBot', status: 'online' }],
        files: [{ path: 'src/app.js' }],
        tasks: [{ id: 'T-12', title: '修复侧栏', status: 'open' }],
        checkpoints: [{ id: 'CP-08', label: '自动快照', branch: 'main' }],
      },
    )
    assert.deepEqual(
      plain(mentions.map((m) => `${m.kind}:${m.id}`)),
      ['all:all', 'member:m-alice', 'bot:b-deploy', 'file:src/app.js', 'task:T-12', 'checkpoint:CP-08'],
    )
  })

  it('ImAttachmentList renders single file card, 2-col grid, >4 overflow collapse, ImDiffCard modal, and ImInteractiveCard', () => {
    const h = createHookHarness()
    const { plugin: im } = loadBundle(imKitCode, h.seeds)
    const { ImAttachmentList, ImInteractiveCard } = im

    const previewed = []
    const referenced = []
    const cardActions = []

    // 1. Single file -> single compact layout
    const tSingle = h.render(ImAttachmentList, {
      attachments: [{ kind: 'file', path: 'src/ui/app.jsx', size: 2048, added: 12, removed: 3 }],
      onPreviewFile: (f) => previewed.push(f.path),
      onReferenceFile: (f) => referenced.push(f.path),
    })
    assert.equal(collectNodes(tSingle, (n) => n.props?.['data-im-file-layout'] === 'single').length, 1)
    assert.equal(collectNodes(tSingle, (n) => n.props?.['data-im-file-grid'] === 'true').length, 0)
    const prevBtn = collectNodes(tSingle, (n) => n.props?.['data-im-file-preview'] === 'src/ui/app.jsx')[0]
    const refBtn = collectNodes(tSingle, (n) => n.props?.['data-im-file-ref'] === 'src/ui/app.jsx')[0]
    prevBtn.props.onClick({ stopPropagation() {} })
    refBtn.props.onClick({ stopPropagation() {} })
    assert.deepEqual(previewed, ['src/ui/app.jsx'])
    assert.deepEqual(referenced, ['src/ui/app.jsx'])

    // 2. 6 files -> 2-col grid with 4 visible + "+2 个文件，点击展开" button
    const sixFiles = Array.from({ length: 6 }, (_, i) => ({
      kind: 'file',
      path: `src/mod/f${i + 1}.js`,
      size: 512 * (i + 1),
    }))
    const tSix = h.render(ImAttachmentList, { attachments: sixFiles })
    assert.equal(collectNodes(tSix, (n) => n.props?.['data-im-file-grid'] === 'true').length, 1)
    assert.equal(collectNodes(tSix, (n) => n.props?.['data-im-file-card']).length, 4)
    const moreBtn = collectNodes(tSix, (n) => n.props?.['data-im-file-overflow'] === 'true')[0]
    assert.ok(moreBtn && extractText(moreBtn).includes('+2 个文件'))
    moreBtn.props.onClick()
    const tSixExpanded = h.render(ImAttachmentList, { attachments: sixFiles })
    assert.equal(collectNodes(tSixExpanded, (n) => n.props?.['data-im-file-card']).length, 6)

    // 3. Diff card + modal toggle + Interactive card
    const diffAndCard = [
      {
        kind: 'diff',
        title: 'auth.js diff',
        added: 2,
        removed: 1,
        diff: '--- a/auth.js\n+++ b/auth.js\n@@ -1,1 +1,2 @@\n-const a = 1\n+const a = 2\n+const b = 3',
      },
      {
        kind: 'card',
        id: 'card-1',
        tone: 'amber',
        title: '生产发布审批',
        fields: [
          { label: '环境', value: 'prod' },
          { label: '版本', value: 'v22b' },
        ],
        actions: [
          { id: 'approve', label: '批准', style: 'primary' },
          { id: 'reject', label: '拒绝', style: 'danger' },
        ],
      },
    ]
    const tMixed = h.render(ImAttachmentList, {
      attachments: diffAndCard,
      onCardAction: (act, card) => cardActions.push(`${card.id}:${act.id}`),
    })
    assert.equal(collectNodes(tMixed, (n) => n.props?.['data-im-diff-card']).length, 1)
    assert.equal(collectNodes(tMixed, (n) => n.props?.['data-im-diff-modal'] === 'true').length, 0)
    const expBtn = collectNodes(tMixed, (n) => n.props?.['data-im-diff-expand'] === 'true')[0]
    expBtn.props.onClick()
    const tModal = h.render(ImAttachmentList, { attachments: diffAndCard })
    assert.equal(collectNodes(tModal, (n) => n.props?.['data-im-diff-modal'] === 'true').length, 1)

    const approveBtn = collectNodes(tMixed, (n) => n.props?.['data-im-card-action'] === 'approve')[0]
    approveBtn.props.onClick({ stopPropagation() {} })
    assert.deepEqual(cardActions, ['card-1:approve'])

    // Resolved interactive card hides buttons and shows resolved badge
    const tResolved = h.render(ImInteractiveCard, {
      card: {
        id: 'card-2',
        tone: 'emerald',
        title: 'CI 通过',
        actions: [{ id: 'ok', label: '确认' }],
        resolvedAction: { id: 'ok', label: '已批准' },
      },
    })
    assert.equal(collectNodes(tResolved, (n) => n.props?.['data-im-card-resolved'] === 'true').length, 1)
    assert.equal(collectNodes(tResolved, (n) => n.props?.['data-im-card-action']).length, 0)
    h.unmount()
  })

  it('ImMessageFeed renders bubbles, quote bar, hover actions, non-emoji acks, long-text collapse, and thread counter', () => {
    const h = createHookHarness()
    const { plugin: im } = loadBundle(imKitCode, h.seeds)
    const { ImMessageFeed } = im

    const events = []
    const t0 = 1_700_000_000_000
    const longText = Array.from({ length: 18 }, (_, i) => `line ${i + 1}`).join('\n')
    const messages = [
      {
        id: 'm1',
        sender: 'alice',
        senderName: 'Alice',
        runtime: 'DSH',
        text: longText,
        at: t0,
        pinned: true,
        linkedTaskId: 'T-42',
        acks: [{ kind: 'ack', by: 'user' }, { kind: 'resolved', by: 'bob' }],
      },
      {
        id: 'm2',
        sender: 'user',
        text: '收到 @alice',
        at: t0 + 30_000,
        replyTo: { messageId: 'm1', sender: 'Alice', excerpt: 'line 1' },
      },
      {
        id: 'm1-r1',
        threadParentId: 'm1',
        sender: 'bob',
        text: '话题内回复 1',
        at: t0 + 40_000,
      },
    ]

    const props = {
      messages,
      currentUser: 'user',
      onQuote: (m) => events.push(`quote:${m.id}`),
      onOpenThread: (m) => events.push(`thread:${m.id}`),
      onConvertToTask: (m) => events.push(`task:${m.id}`),
      onForward: (m) => events.push(`forward:${m.id}`),
      onTogglePin: (m) => events.push(`pin:${m.id}`),
      onToggleAck: (m, kind) => events.push(`ack:${m.id}:${kind}`),
      onOpenTask: (tid) => events.push(`open-task:${tid}`),
      onJumpToMessage: (mid) => events.push(`jump:${mid}`),
    }

    const tree = h.render(ImMessageFeed, props)
    // Only 2 root messages rendered; thread reply m1-r1 is counted on m1
    const rows = collectNodes(tree, (n) => n.props?.['data-im-msg-id'])
    assert.equal(rows.length, 2)
    assert.equal(rows[0].props['data-im-self'], 'false')
    assert.equal(rows[1].props['data-im-self'], 'true')

    // Long text (>14 lines) soft-collapse button
    const expandBtn = collectNodes(tree, (n) => n.props?.['data-im-expand-text'] === 'true')[0]
    assert.ok(expandBtn && extractText(expandBtn).includes('展开全文（共 18 行）'))

    // Thread reply counter
    const threadBtn = collectNodes(tree, (n) => n.props?.['data-im-thread-btn'] === 'm1')[0]
    assert.ok(threadBtn && extractText(threadBtn).includes('1 条话题回复'))
    threadBtn.props.onClick()

    // Quote jump
    const quoteBtn = collectNodes(tree, (n) => n.props?.['data-im-quote-target'] === 'm1')[0]
    assert.ok(quoteBtn)
    quoteBtn.props.onClick()

    // Hover actions & non-emoji acks
    const ackBtn = collectNodes(rows[0], (n) => n.props?.['data-im-act'] === 'ack:reviewing')[0]
    const toTaskBtn = collectNodes(rows[0], (n) => n.props?.['data-im-act'] === 'to-task')[0]
    ackBtn.props.onClick()
    toTaskBtn.props.onClick()

    assert.deepEqual(events, ['thread:m1', 'jump:m1', 'ack:m1:reviewing', 'task:m1'])
    h.unmount()
  })

  it('ImMentionComposer supports @/#// popup keyboard selection, attach menu, quote strip, and ImThreadDrawer reply tagging', () => {
    const h = createHookHarness()
    const { plugin: im } = loadBundle(imKitCode, h.seeds)
    const { ImMentionComposer, ImThreadDrawer } = im

    const sent = []
    const compProps = {
      members: [{ id: 'm1', name: 'Alice', runtime: 'DSH' }],
      bots: [{ id: 'b1', name: 'ReviewBot', description: '代码审查' }],
      files: [{ path: 'src/index.js' }],
      tasks: [{ id: 'T-9', title: '修复样式', status: 'open' }],
      replyTo: { messageId: 'm0', sender: 'Bob', excerpt: '请看一下' },
      onSend: (payload) => sent.push(payload),
    }

    const t1 = h.render(ImMentionComposer, compProps)
    assert.equal(collectNodes(t1, (n) => n.props?.['data-im-comp-quote'] === 'true').length, 1)

    // Type "@" to trigger mention popup
    const ta1 = collectNodes(t1, (n) => n.props?.['data-im-textarea'] === 'true')[0]
    ta1.props.onChange({ target: { value: '@Al', selectionStart: 3 } })
    const tPop = h.render(ImMentionComposer, compProps)
    const pop = collectNodes(tPop, (n) => n.props?.['data-im-mention-pop'] === 'true')[0]
    assert.ok(pop, 'typing @Al should open mention popup')
    assert.equal(pop.props['data-im-trigger'], '@')

    // Press ArrowDown (past @所有人) then Enter to select Alice
    const ta2 = collectNodes(tPop, (n) => n.props?.['data-im-textarea'] === 'true')[0]
    ta2.props.onKeyDown({ key: 'ArrowDown', shiftKey: false, preventDefault() {} })
    const tPop2 = h.render(ImMentionComposer, compProps)
    const ta2b = collectNodes(tPop2, (n) => n.props?.['data-im-textarea'] === 'true')[0]
    ta2b.props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} })
    const tAfterPick = h.render(ImMentionComposer, compProps)
    const ta3 = collectNodes(tAfterPick, (n) => n.props?.['data-im-textarea'] === 'true')[0]
    assert.equal(ta3.props.value, '@Alice ')

    // Press Enter again (popup closed) to send
    ta3.props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} })
    assert.equal(sent.length, 1)
    assert.equal(sent[0].text, '@Alice')
    assert.equal(sent[0].mentions[0].kind, 'member')
    assert.equal(sent[0].replyTo.messageId, 'm0')

    // ImThreadDrawer filters replies & tags threadParentId automatically
    const threadRepliesSent = []
    const h2 = createHookHarness()
    const { plugin: im2 } = loadBundle(imKitCode, h2.seeds)
    const drawerProps = {
      open: true,
      parentMessage: { id: 'p1', sender: 'Alice', text: '主话题消息' },
      replies: [
        { id: 'r1', threadParentId: 'p1', sender: 'Bob', text: '属于 p1' },
        { id: 'r2', threadParentId: 'p2', sender: 'Carol', text: '属于 p2' },
      ],
      onSendReply: (payload) => threadRepliesSent.push(payload),
    }
    const td = h2.render(im2.ImThreadDrawer, drawerProps)
    assert.equal(collectNodes(td, (n) => n.props?.['data-im-thread-drawer'] === 'true').length, 1)
    assert.equal(collectNodes(td, (n) => n.props?.['data-im-msg-id']).length, 1)
    const dTa = collectNodes(td, (n) => n.props?.['data-im-textarea'] === 'true')[0]
    dTa.props.onChange({ target: { value: '跟进一下', selectionStart: 4 } })
    const td2 = h2.render(im2.ImThreadDrawer, drawerProps)
    const dSend = collectNodes(td2, (n) => n.props?.['data-im-send-btn'] === 'true')[0]
    dSend.props.onClick()
    assert.equal(threadRepliesSent.length, 1)
    assert.equal(threadRepliesSent[0].threadParentId, 'p1')
    assert.equal(threadRepliesSent[0].text, '跟进一下')

    h.unmount()
    h2.unmount()
  })

  it('enforces CSS budget (<= 198,000 B, exact 13 files) and hard rules on all V22-B IM files', () => {
    const stylesDir = path.join(ROOT, 'src/ui/styles')
    const cssFiles = readdirSync(stylesDir).filter((f) => f.endsWith('.css')).sort()
    assert.equal(cssFiles.length, 13, `expected 13 CSS files, got ${cssFiles.length}`)

    const stateDoneRe = new RegExp(['state', 'done', ''].join('-'))
    const emojiRe = /[\u{1F000}-\u{1FAFF}]/u
    let totalBytes = 0

    for (const file of cssFiles) {
      const full = path.join(stylesDir, file)
      totalBytes += statSync(full).size
      const css = readFileSync(full, 'utf8')
      assert.doesNotMatch(css, /backdrop-filter/i, `${file}: zero backdrop-filter`)
      assert.equal(stateDoneRe.test(css), false, `${file}: zero state-done-*`)
      if (file !== '00-tokens.css') {
        assert.equal(css.includes('--dsw-'), false, `${file}: zero --dsw-*`)
      }
    }
    assert.ok(totalBytes <= 198_000, `total CSS (${totalBytes} B) must stay <= 198,000 B`)

    for (const rel of [
      'src/ui/im/im-attachment-cards.jsx',
      'src/ui/im/im-message-feed.jsx',
      'src/ui/im/im-mention-composer.jsx',
      'src/ui/im/im-thread-drawer.jsx',
      'src/ui/im/index.js',
    ]) {
      const src = readFileSync(path.join(ROOT, rel), 'utf8')
      assert.deepEqual(scanText(src, rel), [], `${rel}: zero hard-rule violations`)
      assert.doesNotMatch(src, /backdrop-?filter|backdropFilter/iu, `${rel}: zero backdrop-filter`)
      assert.doesNotMatch(src, /<select\b/iu, `${rel}: zero native <select>`)
      assert.equal(emojiRe.test(src), false, `${rel}: zero UI emoji`)
      assert.equal(stateDoneRe.test(src), false, `${rel}: zero state-done-*`)
      assert.doesNotMatch(src, /\bfetch\s*\(/, `${rel}: zero raw fetch`)
      assert.doesNotMatch(src, /\/plugin\/fleet\//, `${rel}: zero /plugin/fleet/`)
    }
  })
})
