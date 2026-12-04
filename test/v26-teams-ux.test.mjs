import assert from 'node:assert/strict'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'

/**
 * V26 lane 2B: 团队协作 is calm, consistent and safe, and any member can be looked at in place.
 * Renders the real TeamsView bundle in a hook harness; the AgentViewport and AppleSelect are kept as leaf nodes so the
 * tests assert the exact props the Teams view hands them (the viewport itself is covered by the viewport tests).
 */

/* ------------------------------------------------------------------------------------------------ environment */

function createEnv() {
  const timers = []
  const listeners = new Map()
  let nextId = 1
  const doc = {
    head: { appendChild: (el) => el },
    body: { appendChild: (el) => el },
    documentElement: { clientWidth: 1440, clientHeight: 900, setAttribute() {}, getAttribute: () => '', classList: { contains: () => false, toggle() {} } },
    createElement: (tag) => ({
      tagName: tag, dataset: {}, style: {}, isConnected: true,
      classList: { contains: () => false, toggle() {}, add() {}, remove() {} },
      setAttribute() {}, removeAttribute() {}, appendChild() {}, remove() {}, textContent: '',
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn) },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn) },
  }
  return {
    doc,
    setTimeout(fn, ms) { const id = nextId++; timers.push({ id, fn, ms }); return id },
    clearTimeout(id) { const index = timers.findIndex((timer) => timer.id === id); if (index >= 0) timers.splice(index, 1) },
    /** Runs (and removes) every pending timer scheduled with this delay. */
    fire(ms) { const due = timers.filter((timer) => timer.ms === ms); for (const timer of due) { timers.splice(timers.indexOf(timer), 1); timer.fn() } return due.length },
    delays: () => timers.map((timer) => timer.ms),
    /** A keydown on the document (what MemberDrawer listens to). */
    press(key, extra = {}) { for (const fn of [...(listeners.get('keydown') ?? [])]) fn({ key, ...extra }) },
    keydownListeners: () => (listeners.get('keydown') ?? new Set()).size,
  }
}

function createHookHarness() {
  const buckets = new Map()
  let activeBucket = null
  let pendingEffects = []
  const getBucket = (key) => {
    let bucket = buckets.get(key)
    if (!bucket) { bucket = { states: [], refs: [], effects: [], cleanups: [], stateIdx: 0, refIdx: 0, effectIdx: 0 }; buckets.set(key, bucket) }
    return bucket
  }
  const Fragment = Symbol('Fragment')
  const createElement = (type, props, ...children) => ({
    type,
    props: { ...(props || {}), ...(children.length === 1 ? { children: children[0] } : children.length > 1 ? { children } : {}) },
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
      const bucket = activeBucket
      const idx = bucket.stateIdx++
      if (!(idx in bucket.states)) bucket.states[idx] = typeof initial === 'function' ? initial() : initial
      const setState = (next) => { bucket.states[idx] = typeof next === 'function' ? next(bucket.states[idx]) : next }
      return [bucket.states[idx], setState]
    },
    useRef(initial) {
      const bucket = activeBucket
      const idx = bucket.refIdx++
      if (!(idx in bucket.refs)) bucket.refs[idx] = { current: initial }
      return bucket.refs[idx]
    },
    useEffect(fn, deps) {
      const bucket = activeBucket
      const idx = bucket.effectIdx++
      const prev = bucket.effects[idx]
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, i) => !Object.is(d, prev.deps[i]))
      bucket.effects[idx] = { fn, deps }
      if (changed) pendingEffects.push({ bucket, idx, fn })
    },
    useLayoutEffect(fn, deps) { return this.useEffect(fn, deps) },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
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
  }

  /** Components the tests assert on by the props they receive, not by what they render. */
  const leafName = (node) => {
    if (node.props?.owner === 'teams-drawer') return 'AgentViewport'
    if (Array.isArray(node.props?.options) && 'ariaLabel' in node.props) return 'AppleSelect'
    return null
  }

  let visitedBuckets = new Set()

  function renderElement(node, depth = 0, pathKey = 'root') {
    if (depth > 48 || node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) {
      return node.map((n, i) => renderElement(n, depth + 1, `${pathKey}[${n?.key ?? i}]`)).filter((v) => v !== null)
    }
    if (typeof node === 'object') {
      if (node.type === Fragment) return renderElement(node.props?.children, depth + 1, `${pathKey}.F`)
      if (typeof node.type === 'function') {
        const leaf = leafName(node)
        if (leaf) return { type: leaf, props: { ...node.props } }
        if (node.type.prototype && typeof node.type.prototype.render === 'function') {
          const inst = new node.type(node.props || {})
          return renderElement(inst.render(), depth + 1, `${pathKey}/${node.type.name || 'Class'}`)
        }
        const compKey = `${pathKey}/${node.type.name || 'Comp'}${node.key != null ? `:${node.key}` : ''}`
        const prevBucket = activeBucket
        const bucket = getBucket(compKey)
        visitedBuckets.add(compKey)
        bucket.stateIdx = 0
        bucket.refIdx = 0
        bucket.effectIdx = 0
        activeBucket = bucket
        let out
        try { out = node.type(node.props || {}) } finally { activeBucket = prevBucket }
        return renderElement(out, depth + 1, compKey)
      }
      const props = node.props ? { ...node.props } : {}
      if (props.ref && typeof props.ref === 'object' && !props.ref.current) {
        props.ref.current = { style: {}, scrollHeight: 48, focus() {}, setSelectionRange() {}, querySelector: () => null }
      }
      if ('children' in props) props.children = renderElement(props.children, depth + 1, `${pathKey}.${String(node.type)}`)
      return { type: node.type, props }
    }
    return null
  }

  function render(Component, props) {
    pendingEffects = []
    visitedBuckets = new Set()
    const tree = renderElement({ type: Component, props }, 0, 'root')
    for (const [key, bucket] of [...buckets.entries()]) {
      if (!visitedBuckets.has(key)) {
        for (const cleanup of bucket.cleanups) {
          if (typeof cleanup === 'function') cleanup()
        }
        buckets.delete(key)
      }
    }
    const toRun = pendingEffects
    pendingEffects = []
    for (const item of toRun) {
      if (typeof item.bucket.cleanups[item.idx] === 'function') item.bucket.cleanups[item.idx]()
      const cleanup = item.fn()
      item.bucket.cleanups[item.idx] = typeof cleanup === 'function' ? cleanup : null
    }
    return tree
  }
  return { seeds, render }
}

function loadBundle(code, seeds, env) {
  let handoff
  const sandbox = {
    window: {
      __ModuleLoader__: { load: (h) => { handoff = h } },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
    setTimeout: env.setTimeout,
    clearTimeout: env.clearTimeout,
    document: env.doc,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  new vm.Script(code, { filename: 'v26-teams-bundle.js' }).runInContext(sandbox)
  if (handoff === undefined) throw new Error('bundle never called window.__ModuleLoader__.load')
  const hostRequire = (spec) => {
    if (Object.hasOwn(seeds, spec)) return seeds[spec]
    throw new Error(`Unexpected external import: ${spec}`)
  }
  return handoff.factory(hostRequire)
}

/* ------------------------------------------------------------------------------------------------ tree helpers */

function findAll(tree, pred, acc = []) {
  if (!tree || typeof tree !== 'object') return acc
  if (Array.isArray(tree)) { for (const item of tree) findAll(item, pred, acc); return acc }
  if (pred(tree)) acc.push(tree)
  if (tree.props?.children !== undefined) findAll(tree.props.children, pred, acc)
  return acc
}
const findOne = (tree, pred) => findAll(tree, pred)[0] || null
function textOf(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object' && node.props?.children !== undefined) return textOf(node.props.children)
  return ''
}
const attr = (name, value) => (node) => node.props?.[name] === value
const byAction = (name) => attr('data-team-action', name)
const flush = () => new Promise((resolve) => setTimeout(resolve, 10))
const plain = (value) => JSON.parse(JSON.stringify(value))
const primaryButtons = (tree) => findAll(tree, (n) => n.type === 'button' && String(n.props?.className || '').includes('dsh-fleet-btn--primary'))

/* ------------------------------------------------------------------------------------------------ fixtures */

const MIN = 60_000
const HOUR = 60 * MIN
const LEAD_CWD = '/repo/demo/.worktrees/feat-v13-fe-craft'
const DEV_CWD = '/repo/demo/.worktrees/feat-v13-api'

function livePanes(now = Date.now()) {
  return [
    {
      id: 'w1:lead', agent: { kind: 'claude' }, status: 'working', stateSince: now - 3 * MIN, outputAt: now - 5_000,
      cwd: LEAD_CWD, writable: true, metrics: { contextPercent: 42.4 },
    },
    { id: 'w1:dev', agent: { kind: 'codex' }, status: 'idle', stateSince: now - 2 * HOUR, cwd: DEV_CWD, writable: true },
  ]
}

function team(id, name, members, extra = {}) {
  return { id, name, source: 'dsh-native', state: 'active', cwd: LEAD_CWD, members, tasks: [], messages: [], ...extra }
}

const ALICE = { id: 'm-lead', paneId: 'w1:lead', name: 'Alice', role: 'lead', runtime: 'herdr', status: 'working', summary: '正在评审架构' }
const BOB = { id: 'm-dev', paneId: 'w1:dev', name: 'Bob', role: 'teammate', runtime: 'herdr', status: 'idle' }
const OFFLINE = { id: 'm-off', paneId: 'w9:gone', name: 'Dora', role: 'teammate', runtime: 'herdr', status: 'idle' }

function snapshot(teams) {
  return { ok: true, teams, blueprints: [], writeScopeConflicts: [] }
}

const alphaTeam = () => team('team-alpha', 'Alpha 小队', [BOB, ALICE, OFFLINE], {
  tasks: [
    { id: 'T-1', subject: '补齐回归单测', status: 'in_progress', owner: 'Alice' },
    { id: 'T-2', subject: '整理发布说明', status: 'ready', owner: 'Bob' },
  ],
})
const betaTeam = () => team('team-beta', 'Beta 验证队', [{ id: 'b-1', paneId: 'w2:b1', name: 'Carol', role: 'lead', runtime: 'herdr', status: 'idle' }, { id: 'b-2', paneId: 'w2:b2', name: 'Dan', role: 'teammate', runtime: 'herdr', status: 'idle' }])

/* ------------------------------------------------------------------------------------------------ rig */

describe('V26 lane 2B: 团队协作', { skip: !hasBun && 'bun is not installed' }, () => {
  let bundleCode = ''
  before(() => {
    const built = build(['--entry', path.join(ROOT, 'src/features/teams/index.jsx'), '--no-legacy'])
    assert.equal(built.status, 0, `src/features/teams/index.jsx bundle failed:\n${built.stderr}`)
    bundleCode = built.code
  })

  /** Mounts a fresh TeamsView; `rig.tree` is always the latest render. */
  async function mount({ teams = [alphaTeam(), betaTeam()], panes = livePanes(), transport = {}, props = {}, settle = true } = {}) {
    const env = createEnv()
    const harness = createHookHarness()
    const mod = loadBundle(bundleCode, harness.seeds, env)
    const calls = { act: [], setTeamState: [], send: [], pin: [] }
    const fullTransport = {
      getTeams: async () => snapshot(teams),
      listBots: async () => ({ bots: [] }),
      setTeamState: async (teamId, payload) => { calls.setTeamState.push({ teamId, payload: plain(payload) }); return { ok: true } },
      sendTeamMessage: async (teamId, payload) => { calls.send.push({ teamId, payload }); return { ok: true } },
      act: async (request) => { calls.act.push(plain(request)); return { ok: true } },
      ...transport,
    }
    const viewProps = { transport: fullTransport, panes, bindings: [], onPinRight: (id) => calls.pin.push(id), ...props }
    const rig = { env, calls, mod, props: viewProps, harness, tree: null }
    rig.render = () => { rig.tree = harness.render(mod.TeamsView, viewProps); return rig.tree }
    rig.settle = async () => { await flush(); return rig.render() }
    rig.render()
    if (settle) { await flush(); rig.render() }
    return rig
  }
  const rows = (rig) => findAll(rig.tree, (n) => n.props?.['data-team-member'] !== undefined)
  const row = (rig, id) => findOne(rig.tree, attr('data-team-member', id))
  const rowAct = (rig, id, act) => findOne(row(rig, id), attr('data-team-act', act))
  const viewport = (rig) => findOne(rig.tree, (n) => n.type === 'AgentViewport')
  const drawer = (rig) => findOne(rig.tree, (n) => n.props?.['data-team-drawer'] !== undefined)
  const textareaOf = (rig) => findOne(rig.tree, attr('data-im-textarea', 'true'))
  const clickTab = (rig, id) => { findOne(rig.tree, attr('data-team-subtab', id)).props.onClick(); return rig.render() }
  const type = (rig, value) => { textareaOf(rig).props.onChange({ target: { value, selectionStart: value.length } }); return rig.render() }

  /* ---------------------------------------------------------------------------------------------- header */

  describe('header', () => {
    it('Bots mode hides every team action: 暂停 / 解散 / 刷新 / 新建团队, the team pills, the overflow menu and the 单人会话 picker', async () => {
      const solo = team('solo-1', '单人整理', [{ id: 's1', paneId: 'w3:s1', name: 'Solo', role: 'lead', runtime: 'herdr', status: 'idle' }], { source: 'swarm', isSoloSwarm: true })
      const rig = await mount({ teams: [alphaTeam(), betaTeam(), solo] })

      // Teams mode has all of them.
      assert.deepEqual(findAll(rig.tree, (n) => n.props?.['data-team-action'] !== undefined).map((n) => n.props['data-team-action']).sort(), ['create', 'disband', 'pause', 'refresh'])
      assert.ok(findOne(rig.tree, attr('data-team-primary-pills', 'true')))
      assert.ok(findOne(rig.tree, attr('data-team-solo-picker', 'true')))
      assert.equal(findOne(rig.tree, attr('data-teams-bots-panel', 'true')), null)

      findOne(rig.tree, attr('data-teams-mode', 'bots')).props.onClick()
      rig.render()
      assert.deepEqual(findAll(rig.tree, (n) => n.props?.['data-team-action'] !== undefined), [], 'no team action while in Bots mode')
      assert.equal(findAll(rig.tree, (n) => n.props?.['data-team-actions'] !== undefined).length, 0)
      assert.equal(findOne(rig.tree, attr('data-team-primary-pills', 'true')), null)
      assert.equal(findOne(rig.tree, attr('data-team-solo-picker', 'true')), null)
      assert.equal(findOne(rig.tree, attr('data-team-overflow', 'true')), null)
      assert.ok(findOne(rig.tree, attr('data-teams-bots-panel', 'true')), 'the Bots section is what is shown')
      // The view switch itself stays, and the page keeps one name.
      assert.equal(findOne(rig.tree, attr('data-fleet-view', 'teams')).props['aria-label'], '团队协作')
      assert.ok(findOne(rig.tree, attr('data-teams-mode', 'teams')))

      findOne(rig.tree, attr('data-teams-mode', 'teams')).props.onClick()
      rig.render()
      assert.ok(findOne(rig.tree, byAction('disband')), 'team actions are back in Teams mode')
    })

    it('shows the pills for up to three teams, and the current team plus an overflow menu for more', async () => {
      const three = await mount({ teams: [alphaTeam(), betaTeam(), team('t3', 'Gamma 小队', [BOB, ALICE])] })
      const pills3 = findOne(three.tree, attr('data-team-primary-pills', 'true'))
      assert.equal(findAll(pills3, (n) => n.props?.role === 'tab').length, 3)
      assert.equal(findOne(three.tree, attr('data-team-overflow', 'true')), null)

      const teams = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].map((name, i) => team(`t${i}`, `${name} 小队`, [BOB, ALICE]))
      const rig = await mount({ teams })
      const pills = findOne(rig.tree, attr('data-team-primary-pills', 'true'))
      const tabs = findAll(pills, (n) => n.props?.role === 'tab')
      assert.equal(tabs.length, 1, 'the strip is not truncated, it only shows the current team')
      assert.ok(textOf(tabs[0]).includes('Alpha 小队'))

      const overflow = findOne(findOne(rig.tree, attr('data-team-overflow', 'true')), (n) => n.type === 'AppleSelect')
      assert.ok(overflow, 'an AppleSelect menu, never a native <select>')
      assert.equal(overflow.props.options.length, 5)
      assert.equal(overflow.props.placeholder, '全部团队 (5)')
      assert.deepEqual(Array.from(overflow.props.options.filter((o) => o.badge).map((o) => o.label)), ['Alpha 小队'], 'the current team is marked')

      overflow.props.onChange('t3')
      rig.render()
      const after = findAll(findOne(rig.tree, attr('data-team-primary-pills', 'true')), (n) => n.props?.role === 'tab')
      assert.equal(after.length, 1)
      assert.ok(textOf(after[0]).includes('Delta 小队'), 'choosing from the menu switches the current team')
    })

    it('shows the 单人会话 count once and pauses with a pause glyph (two bars), not the stop square', async () => {
      const solos = [1, 2].map((n) => team(`solo-${n}`, `单人 ${n}`, [{ id: `s${n}`, paneId: `w3:s${n}`, name: `Solo${n}`, role: 'lead', runtime: 'herdr', status: 'idle' }], { source: 'swarm', isSoloSwarm: true }))
      const rig = await mount({ teams: [alphaTeam(), betaTeam(), ...solos] })
      const picker = findOne(rig.tree, attr('data-team-solo-picker', 'true'))
      assert.equal((textOf(picker).match(/单人会话/g) || []).length, 1)
      assert.ok(textOf(picker).includes('单人会话 (2)'))
      const select = findOne(picker, (n) => n.type === 'AppleSelect')
      assert.equal(JSON.stringify([select.props.placeholder, select.props.ariaLabel]).includes('(2)'), false, 'the count is not repeated in the select')

      const pause = findOne(rig.tree, byAction('pause'))
      assert.equal(textOf(pause), '暂停')
      assert.equal(findAll(pause, (n) => n.type === 'rect').length, 2, 'IconPause: two bars')
      assert.equal(findAll(pause, (n) => n.type === 'path').length, 0)

      // Paused teams offer 恢复 with the play glyph.
      const paused = await mount({ teams: [team('p1', 'Paused 小队', [BOB, ALICE], { state: 'paused' })] })
      const resume = findOne(paused.tree, byAction('pause'))
      assert.equal(textOf(resume), '恢复')
      assert.equal(findAll(resume, (n) => n.type === 'rect').length, 0)
    })

    it('解散 asks for an inline two-step confirm that cancels itself', async () => {
      const rig = await mount()
      findOne(rig.tree, byAction('disband')).props.onClick()
      rig.render()
      assert.deepEqual(rig.calls.setTeamState, [], 'the first click only arms')
      assert.equal(findOne(rig.tree, byAction('disband')), null)
      assert.equal(textOf(findOne(rig.tree, byAction('disband-confirm'))), '确认解散')

      // cancel
      findOne(rig.tree, byAction('disband-cancel')).props.onClick()
      rig.render()
      assert.ok(findOne(rig.tree, byAction('disband')))

      // it lapses on its own
      findOne(rig.tree, byAction('disband')).props.onClick()
      rig.render()
      assert.ok(rig.env.delays().includes(5000))
      rig.env.fire(5000)
      rig.render()
      assert.ok(findOne(rig.tree, byAction('disband')), 'an armed confirm is a moment, not a mode')
      assert.equal(findOne(rig.tree, byAction('disband-confirm')), null)

      // the second click sends it
      findOne(rig.tree, byAction('disband')).props.onClick()
      rig.render()
      findOne(rig.tree, byAction('disband-confirm')).props.onClick()
      await rig.settle()
      assert.deepEqual(rig.calls.setTeamState, [{ teamId: 'team-alpha', payload: { action: 'disband' } }])
      assert.ok(textOf(findOne(rig.tree, attr('data-team-notice', 'ok'))).includes('团队已解散'))
    })

    it('a failed 解散 is an inline error that stays until it is dismissed', async () => {
      const rig = await mount({ transport: { setTeamState: async () => ({ ok: false, message: '没有权限解散这个团队' }) } })
      findOne(rig.tree, byAction('disband')).props.onClick()
      rig.render()
      findOne(rig.tree, byAction('disband-confirm')).props.onClick()
      await rig.settle()
      const note = findOne(rig.tree, attr('data-team-notice', 'error'))
      assert.ok(note, 'no silent failure')
      assert.equal(note.props.role, 'alert')
      assert.ok(textOf(note).includes('没有权限解散这个团队'))
      assert.equal(rig.env.delays().includes(2800), false, 'an error does not clear itself')
      findOne(note, (n) => n.props?.['aria-label'] === '关闭提示').props.onClick()
      rig.render()
      assert.equal(findOne(rig.tree, attr('data-team-notice', 'error')), null)
    })

    it('has at most one primary button in the header, and none while an empty state owns the primary', async () => {
      const rig = await mount()
      const header = findOne(rig.tree, (n) => n.type === 'header')
      assert.equal(primaryButtons(header).length, 1)
      assert.equal(textOf(primaryButtons(header)[0]), '新建团队')

      const empty = await mount({ teams: [], panes: [] })
      assert.equal(primaryButtons(findOne(empty.tree, (n) => n.type === 'header')).length, 0)
    })
  })

  /* ---------------------------------------------------------------------------------------------- member rows */

  describe('member rows', () => {
    it('renders one compact row per member, lead first, with state, engine, role, short path, 上下文 and time', async () => {
      const rig = await mount()
      assert.deepEqual(rows(rig).map((n) => n.props['data-team-member']), ['m-lead', 'm-dev', 'm-off'], 'lead first, then members')

      const alice = row(rig, 'm-lead')
      const text = textOf(alice)
      assert.equal(alice.props['data-state'], 'working')
      for (const expected of ['Alice', 'Herdr', '负责人', '正在评审架构', '…/.worktrees/feat-v13-fe-craft', '上下文 42%', '运行中 · 3 分钟']) {
        assert.ok(text.includes(expected), `row shows ${expected} (got: ${text})`)
      }
      assert.equal(text.includes(LEAD_CWD), false, 'the full absolute path is not repeated on every row')
      const pathCell = findOne(alice, (n) => n.props?.title === LEAD_CWD)
      assert.ok(pathCell, 'the full path lives in title')
      assert.equal(textOf(pathCell), '…/.worktrees/feat-v13-fe-craft')
      const dot = findOne(alice, (n) => String(n.props?.className).includes('fl-roster-dot'))
      assert.equal(dot.props['data-state'], 'working')
      assert.equal(dot.props.title, '运行中')

      const bob = row(rig, 'm-dev')
      assert.equal(bob.props['data-state'], 'idle')
      assert.ok(textOf(bob).includes('成员'))
      assert.ok(textOf(bob).includes('空闲 · 2 小时'))
      assert.equal(textOf(bob).includes('上下文'), false, '上下文 only when the engine reports it')
    })

    it('offers 查看 / 发消息 / 中断, never 打开原生对话, and 中断 only where an interrupt means something', async () => {
      const rig = await mount()
      assert.equal(textOf(rig.tree).includes('打开原生对话'), false)
      assert.equal(findAll(rig.tree, (n) => n.type === 'button' && textOf(n).includes('打开原生对话')).length, 0)
      assert.deepEqual(findAll(row(rig, 'm-lead'), (n) => n.type === 'button').map(textOf), ['查看', '发消息', '中断'])
      assert.deepEqual(findAll(row(rig, 'm-dev'), (n) => n.type === 'button').map(textOf), ['查看', '发消息'], 'an idle member has nothing to interrupt')
      // A member the fleet has no live pane for cannot be viewed in place; it is described by the team snapshot.
      assert.deepEqual(findAll(row(rig, 'm-off'), (n) => n.type === 'button').map(textOf), ['发消息'])
      assert.equal(row(rig, 'm-off').props['data-viewable'], undefined)
      assert.equal(row(rig, 'm-lead').props['data-viewable'], 'true')
    })

    it('查看 opens the in-page drawer with an AgentViewport (full density, owner teams-drawer); the row click does the same', async () => {
      const rig = await mount()
      assert.equal(drawer(rig), null)
      let stopped = 0
      rowAct(rig, 'm-lead', 'view').props.onClick({ stopPropagation() { stopped += 1 } })
      assert.equal(stopped, 1, 'the button does not also trigger the row click')
      rig.render()

      assert.ok(drawer(rig), 'a right drawer is open')
      assert.ok(String(drawer(rig).props.className).includes('fl-desk-drawer'), 'same look as the command desk drawer')
      const vp = viewport(rig)
      assert.ok(vp, 'the shared AgentViewport is what shows the member')
      assert.equal(vp.props.density, 'full')
      assert.equal(vp.props.owner, 'teams-drawer')
      assert.equal(vp.props.pane.id, 'w1:lead')
      assert.equal(vp.props.transport, rig.props.transport)
      assert.equal(typeof vp.props.onClose, 'function')
      assert.equal(vp.props.onPinRight, rig.props.onPinRight, '「在对话旁打开」 is the viewport’s, via onPinRight')
      assert.equal(typeof vp.props.onMarkSeen, 'function', 'reading a finished agent clears its unread mark')
      assert.equal(vp.props.onHandoff, null, 'no handoff host: the button stays hidden')
      assert.ok(String(row(rig, 'm-lead').props.className).includes('is-viewing'))

      // the row itself is a primary click too
      vp.props.onClose()
      rig.render()
      assert.equal(drawer(rig), null)
      row(rig, 'm-dev').props.onClick({})
      rig.render()
      assert.equal(viewport(rig).props.pane.id, 'w1:dev')
    })

    it('hands the host-provided handoff / terminal / file openers to the viewport when there are any', async () => {
      const onHandoff = () => {}
      const onOpenOfficialTerminal = () => {}
      const onOpenDshFile = () => {}
      const rig = await mount({ props: { onHandoff, onOpenOfficialTerminal, onOpenDshFile } })
      rowAct(rig, 'm-lead', 'view').props.onClick()
      rig.render()
      const vp = viewport(rig)
      assert.equal(vp.props.onHandoff, onHandoff)
      assert.equal(vp.props.onOpenOfficialTerminal, onOpenOfficialTerminal)
      assert.equal(vp.props.onOpenDshFile, onOpenDshFile)
    })

    it('closes with × (the viewport’s onClose) or Esc, but not while an IME is composing or another layer took the key', async () => {
      const rig = await mount()
      rowAct(rig, 'm-lead', 'view').props.onClick()
      rig.render()
      assert.equal(rig.env.keydownListeners(), 1, 'the drawer listens for Esc while it is open')

      rig.env.press('Enter')
      rig.env.press('Escape', { isComposing: true })
      rig.env.press('Escape', { keyCode: 229 })
      rig.env.press('Escape', { defaultPrevented: true })
      rig.env.press('Escape', { metaKey: true })
      rig.render()
      assert.ok(drawer(rig), 'still open')

      rig.env.press('Escape')
      rig.render()
      assert.equal(drawer(rig), null, 'Esc closes')
      assert.equal(rig.env.keydownListeners(), 0, 'and stops listening')

      rowAct(rig, 'm-dev', 'view').props.onClick()
      rig.render()
      viewport(rig).props.onClose()
      rig.render()
      assert.equal(drawer(rig), null, '× closes')
    })

    it('closes the drawer when the team changes, the member leaves the fleet, or Bots mode is opened', async () => {
      const rig = await mount()
      rowAct(rig, 'm-lead', 'view').props.onClick()
      rig.render()
      findAll(findOne(rig.tree, attr('data-team-primary-pills', 'true')), (n) => n.props?.role === 'tab')[1].props.onClick()
      rig.render()
      assert.equal(drawer(rig), null, 'switching team closes it')

      const gone = await mount()
      rowAct(gone, 'm-dev', 'view').props.onClick()
      gone.render()
      assert.ok(drawer(gone))
      gone.props.panes = livePanes().filter((p) => p.id !== 'w1:dev')
      gone.render()
      gone.render() // the effect that drops a vanished pane runs after the render that noticed it
      assert.equal(drawer(gone), null, 'no empty viewport for an agent that left')

      const bots = await mount()
      rowAct(bots, 'm-lead', 'view').props.onClick()
      bots.render()
      findOne(bots.tree, attr('data-teams-mode', 'bots')).props.onClick()
      bots.render()
      assert.equal(drawer(bots), null)
    })

    it('中断 needs a second click ("再次点击确认中断") and the first one lapses after 3 s', async () => {
      const rig = await mount({ props: { onAct: async (request) => { rig.calls.act.push(plain(request)); return { ok: true } } } })
      const interrupt = () => rowAct(rig, 'm-lead', 'interrupt')
      assert.equal(textOf(interrupt()), '中断')

      interrupt().props.onClick({ stopPropagation() {} })
      rig.render()
      assert.deepEqual(rig.calls.act, [], 'one click must never interrupt')
      assert.equal(textOf(interrupt()), '再次点击确认中断')
      assert.equal(row(rig, 'm-lead').props['data-armed'], 'true', 'the row keeps its actions visible while armed')
      assert.ok(rig.env.delays().includes(3000))

      // it lapses
      rig.env.fire(3000)
      rig.render()
      assert.equal(textOf(interrupt()), '中断')
      assert.deepEqual(rig.calls.act, [])

      // arm again, then confirm
      interrupt().props.onClick()
      rig.render()
      interrupt().props.onClick()
      await rig.settle()
      assert.deepEqual(rig.calls.act, [{ pane: 'w1:lead', verb: 'interrupt' }], 'exactly one interrupt, through /act')
      assert.equal(textOf(interrupt()), '中断', 'disarmed after sending')
      assert.ok(textOf(findOne(rig.tree, attr('data-team-notice', 'ok'))).includes('已向 Alice 发送中断指令'))
    })

    it('uses transport.act when the page gives no onAct, and arms only one interrupt at a time', async () => {
      const two = [{ ...ALICE }, { id: 'm-two', paneId: 'w1:two', name: 'Erin', role: 'teammate', runtime: 'herdr', status: 'working' }]
      const panes = [...livePanes(), { id: 'w1:two', agent: { kind: 'claude' }, status: 'working', stateSince: Date.now() - MIN, outputAt: Date.now(), writable: true }]
      const rig = await mount({ teams: [team('team-alpha', 'Alpha 小队', two)], panes })
      rowAct(rig, 'm-lead', 'interrupt').props.onClick()
      rig.render()
      rowAct(rig, 'm-two', 'interrupt').props.onClick()
      rig.render()
      assert.equal(textOf(rowAct(rig, 'm-lead', 'interrupt')), '中断', 'arming another member disarms the first')
      assert.equal(textOf(rowAct(rig, 'm-two', 'interrupt')), '再次点击确认中断')
      rowAct(rig, 'm-two', 'interrupt').props.onClick()
      await rig.settle()
      assert.deepEqual(rig.calls.act, [{ pane: 'w1:two', verb: 'interrupt' }])
    })

    it('shows an interrupt that failed as an inline error (rejected, thrown or unsupported), never as a success', async () => {
      const refused = await mount({ transport: { act: async () => ({ ok: false, message: '屏幕已变化，请重新查看' }) } })
      rowAct(refused, 'm-lead', 'interrupt').props.onClick()
      refused.render()
      rowAct(refused, 'm-lead', 'interrupt').props.onClick()
      await refused.settle()
      const note = findOne(refused.tree, attr('data-team-notice', 'error'))
      assert.ok(note && textOf(note).includes('中断 Alice 失败') && textOf(note).includes('屏幕已变化，请重新查看'))
      assert.equal(findOne(refused.tree, attr('data-team-notice', 'ok')), null)

      const thrown = await mount({ transport: { act: async () => { throw new Error('连接已断开') } } })
      rowAct(thrown, 'm-lead', 'interrupt').props.onClick()
      thrown.render()
      rowAct(thrown, 'm-lead', 'interrupt').props.onClick()
      await thrown.settle()
      assert.ok(textOf(findOne(thrown.tree, attr('data-team-notice', 'error'))).includes('连接已断开'))

      const none = await mount({ transport: { act: undefined } })
      rowAct(none, 'm-lead', 'interrupt').props.onClick()
      none.render()
      rowAct(none, 'm-lead', 'interrupt').props.onClick()
      await none.settle()
      assert.ok(textOf(findOne(none.tree, attr('data-team-notice', 'error'))).includes('不支持'))
    })

    it('一个 member that is read-only in the fleet offers no interrupt', async () => {
      const panes = livePanes()
      panes[0].writable = false
      const rig = await mount({ panes })
      assert.equal(rowAct(rig, 'm-lead', 'interrupt'), null)
    })
  })

  /* ---------------------------------------------------------------------------------------------- drafts, IME */

  describe('composers', () => {
    it('keeps a separate draft per composer (and per team): the quick composer never leaks into the message composer', async () => {
      const rig = await mount()
      assert.ok(findOne(rig.tree, attr('data-team-overview-composer', 'true')))
      type(rig, '快速指令：先跑回归')
      assert.equal(textareaOf(rig).props.value, '快速指令：先跑回归')

      clickTab(rig, 'messages')
      assert.equal(textareaOf(rig).props.value, '', 'the message composer starts empty')
      type(rig, '这是一条群聊草稿')
      assert.equal(textareaOf(rig).props.value, '这是一条群聊草稿')

      clickTab(rig, 'overview')
      assert.equal(textareaOf(rig).props.value, '快速指令：先跑回归', 'the quick draft is still its own')
      clickTab(rig, 'messages')
      assert.equal(textareaOf(rig).props.value, '这是一条群聊草稿')

      // drafts belong to their team: a half-written message is not sent to another team by accident
      clickTab(rig, 'overview')
      findAll(findOne(rig.tree, attr('data-team-primary-pills', 'true')), (n) => n.props?.role === 'tab')[1].props.onClick()
      rig.render()
      assert.equal(textareaOf(rig).props.value, '')
      findAll(findOne(rig.tree, attr('data-team-primary-pills', 'true')), (n) => n.props?.role === 'tab')[0].props.onClick()
      rig.render()
      assert.equal(textareaOf(rig).props.value, '快速指令：先跑回归')
    })

    it('发消息 writes the @mention into the quick composer only; @TA in the side panel writes into the message composer only', async () => {
      const rig = await mount()
      rowAct(rig, 'm-dev', 'message').props.onClick({ stopPropagation() {} })
      rig.render()
      assert.equal(textareaOf(rig).props.value, '@Bob ')

      clickTab(rig, 'messages')
      assert.equal(textareaOf(rig).props.value, '', 'not copied into the message composer')
      findOne(rig.tree, attr('data-im-side-mention', 'm-lead')).props.onClick()
      rig.render()
      assert.equal(textareaOf(rig).props.value, '@Alice ')
      clickTab(rig, 'overview')
      assert.equal(textareaOf(rig).props.value, '@Bob ', 'and not copied back')
    })

    it('respects the IME guard in both composers: Enter that confirms a candidate is not a send', async () => {
      const sendFromEnter = async (rig, text) => {
        type(rig, text)
        const textarea = () => textareaOf(rig)
        let prevented = 0
        const composing = [
          { key: 'Enter', isComposing: true },
          { key: 'Enter', nativeEvent: { isComposing: true } },
          { key: 'Enter', keyCode: 229 },
        ]
        for (const extra of composing) textarea().props.onKeyDown({ shiftKey: false, preventDefault() { prevented += 1 }, ...extra })
        await rig.settle()
        assert.equal(rig.calls.send.length, 0, 'composing Enter must not send')
        assert.equal(prevented, 0, 'and must not be swallowed: the IME owns it')
        textarea().props.onKeyDown({ key: 'Enter', shiftKey: true, preventDefault() {} })
        await rig.settle()
        assert.equal(rig.calls.send.length, 0, 'Shift+Enter is a newline')
        textarea().props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() { prevented += 1 } })
        await rig.settle()
        assert.equal(rig.calls.send.length, 1, 'a plain Enter sends')
        assert.equal(rig.calls.send[0].payload.text, text)
      }

      const quick = await mount()
      await sendFromEnter(quick, '你好，评审一下')
      const chat = await mount()
      clickTab(chat, 'messages')
      await sendFromEnter(chat, '群里的消息')
    })
  })

  /* ---------------------------------------------------------------------------------------------- board */

  describe('shared board', () => {
    it('shows 进行中 with the working color, never the blocked amber', async () => {
      const rig = await mount()
      clickTab(rig, 'board')
      const dotOf = (col) => findOne(findOne(rig.tree, attr('data-kanban-col', col)), (n) => String(n.props?.className).includes('dsh-fleet-dot'))
      assert.ok(String(dotOf('in_progress').props.className).includes('dsh-fleet-dot--working'))
      for (const col of ['pending', 'ready', 'in_progress', 'completed']) {
        assert.equal(String(dotOf(col).props.className).includes('dsh-fleet-dot--blocked'), false, `${col} never wears the blocked amber`)
      }
      assert.equal(String(dotOf('ready').props.className).includes('dsh-fleet-dot--working'), false, 'only the running column is blue')
      assert.ok(String(dotOf('completed').props.className).includes('dsh-fleet-dot--success'))
    })

    it('opens a task owner in the same in-page drawer (查看), like a member row', async () => {
      const rig = await mount()
      clickTab(rig, 'board')
      const owner = findOne(rig.tree, (n) => n.type === 'button' && n.props?.title === '查看成员：Alice')
      assert.ok(owner, 'the owner chip says 查看成员')
      owner.props.onClick()
      rig.render()
      assert.equal(viewport(rig).props.pane.id, 'w1:lead')
    })
  })

  /* ---------------------------------------------------------------------------------------------- states */

  describe('states', () => {
    it('shows skeleton rows while the first read is in flight, not a flash of 「还没有团队」', async () => {
      const rig = await mount({ teams: [], panes: [], transport: { getTeams: () => new Promise(() => {}) }, settle: false })
      const loading = findOne(rig.tree, attr('data-team-loading', 'true'))
      assert.ok(loading)
      assert.equal(findAll(loading, (n) => n.props?.className === 'connections-skel').length, 3)
      assert.equal(findOne(rig.tree, attr('data-team-empty', 'true')), null)
    })

    it('with no teams shows 「还没有团队」 and exactly one primary 新建团队', async () => {
      const rig = await mount({ teams: [], panes: [] })
      const empty = findOne(rig.tree, attr('data-team-empty', 'true'))
      assert.ok(empty)
      assert.ok(textOf(empty).includes('还没有团队'))
      assert.equal(findOne(rig.tree, attr('data-team-loading', 'true')), null)
      assert.equal(primaryButtons(rig.tree).length, 1, 'one primary on the whole page')
      assert.equal(primaryButtons(empty).length, 1)
      assert.equal(textOf(primaryButtons(empty)[0]), '新建团队')
      assert.equal(typeof primaryButtons(empty)[0].props.onClick, 'function')
      // no template cards competing with it
      assert.equal(textOf(empty).includes('以此模板新建'), false)
    })

    it('shows a failed first read as an error with 重试, and a failed refresh as an inline bar that keeps the teams', async () => {
      let fail = true
      const getTeams = async () => { if (fail) throw new Error('网络不可达'); return snapshot([alphaTeam(), betaTeam()]) }
      const rig = await mount({ teams: [], panes: [], transport: { getTeams } })
      const failed = findOne(rig.tree, attr('data-team-error', 'empty'))
      assert.ok(failed, 'an error, not 「还没有团队」')
      assert.equal(findOne(rig.tree, attr('data-team-empty', 'true')), null)
      assert.ok(textOf(failed).includes('团队列表加载失败') && textOf(failed).includes('网络不可达'))
      assert.equal(primaryButtons(rig.tree).length, 1)
      assert.equal(textOf(primaryButtons(failed)[0]), '重试')

      fail = false
      primaryButtons(failed)[0].props.onClick()
      await rig.settle()
      assert.equal(findOne(rig.tree, attr('data-team-error', 'empty')), null)
      assert.equal(rows(rig).length, 3, 'recovered')

      fail = true
      findOne(rig.tree, byAction('refresh')).props.onClick()
      await rig.settle()
      const bar = findOne(rig.tree, attr('data-team-error', 'load'))
      assert.ok(bar && bar.props.role === 'alert' && textOf(bar).includes('网络不可达'))
      assert.equal(rows(rig).length, 3, 'the last good teams stay on screen')
    })

    it('reports a failed message send inline', async () => {
      const rig = await mount({ transport: { sendTeamMessage: async () => ({ ok: false, message: '群消息服务不可用' }) } })
      type(rig, '收到')
      findOne(rig.tree, attr('data-im-send-btn', 'true')).props.onClick()
      await rig.settle()
      assert.ok(textOf(findOne(rig.tree, attr('data-team-notice', 'error'))).includes('群消息服务不可用'))
    })
  })
})
