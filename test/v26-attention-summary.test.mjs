import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import {
  ATTENTION_GROUPS, STALL_MS, attentionGroup, needsYou, sortByAttention, summarizeAttention,
} from '../shared/fleet/attention.js'
import * as libAttention from '../lib/fleet/attention.js'
import * as sharedAttention from '../shared/fleet/attention.js'
import { EntityStore } from '../src/state/entity-store.js'
import { computeAttentionSummary, selectNavBadge, useAttentionSummary } from '../src/state/selectors.js'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const fixtures = JSON.parse(read('fixtures/fleet.json'))
const NOW = fixtures.now
const SEC = 1000
const MIN = 60 * SEC

const AGENT = { kind: 'claude', name: null, display: 'claude', session: null, interactiveReady: true }
/** A contract Pane (only what attention reads); an agent unless `agent: null` is passed. */
const pane = (overrides = {}) => ({
  id: 'w1:p1',
  agent: AGENT,
  status: 'idle',
  completionSeq: 0,
  stateSince: NOW - 10 * SEC,
  outputAt: NOW - 1 * SEC,
  ...overrides,
})
const shell = (overrides = {}) => pane({ agent: null, status: 'unknown', ...overrides })
const BUCKETS = ['blocked', 'unread', 'stalled', 'working', 'done', 'idle', 'unknown']
const bucketSum = (summary) => BUCKETS.reduce((sum, key) => sum + summary[key], 0)
const withoutIds = ({ nextIds, ...rest }) => rest

describe('needsYou (the one definition)', () => {
  it('is a blocked agent, or an agent carrying an object pendingPermission', () => {
    assert.equal(needsYou(pane({ status: 'blocked' })), true)
    assert.equal(needsYou(pane({ status: 'working', pendingPermission: { requestId: '7' } })), true)
    assert.equal(needsYou(pane({ status: 'done', pendingPermission: { requestId: '7' } })), true)
  })

  it('is false for everything else: other statuses, and a pendingPermission that is not an object', () => {
    for (const status of ['working', 'done', 'idle', 'unknown']) assert.equal(needsYou(pane({ status })), false, status)
    for (const pendingPermission of [true, 'yes', 1, [], [{}], null, undefined]) {
      assert.equal(needsYou(pane({ status: 'working', pendingPermission })), false, JSON.stringify(pendingPermission))
    }
  })

  it('never applies to a plain shell, whatever it says; and survives junk', () => {
    assert.equal(needsYou(shell({ status: 'blocked' })), false)
    assert.equal(needsYou(shell({ pendingPermission: { requestId: '7' } })), false)
    for (const junk of [null, undefined, 'blocked', 7, [], () => {}]) assert.equal(needsYou(junk), false)
  })
})

describe('summarizeAttention', () => {
  it('returns the whole shape, zeroed, for nothing at all', () => {
    const zero = { needsYou: 0, blocked: 0, unread: 0, stalled: 0, working: 0, done: 0, idle: 0, unknown: 0, agents: 0, shells: 0, nextIds: [] }
    assert.deepEqual(summarizeAttention(), zero)
    assert.deepEqual(summarizeAttention({}), zero)
    assert.deepEqual(summarizeAttention({ panes: [] }), zero)
    assert.deepEqual(Object.keys(summarizeAttention()).sort(), Object.keys(zero).sort())
  })

  it('puts every agent in exactly one bucket and counts plain shells apart', () => {
    const panes = [
      pane({ id: 'b', status: 'blocked' }),
      pane({ id: 'u', status: 'done', completionSeq: 5 }),
      pane({ id: 'r', status: 'done', completionSeq: 3 }),
      pane({ id: 's', status: 'working', outputAt: NOW - 4 * MIN }),
      pane({ id: 'w', status: 'working', outputAt: NOW - 1 * SEC }),
      pane({ id: 'i', status: 'idle' }),
      pane({ id: 'k', status: 'unknown' }),
      shell({ id: 'sh', status: 'blocked' }),
    ]
    const summary = summarizeAttention({ panes, seen: { r: 3 }, now: NOW })
    assert.deepEqual(withoutIds(summary), {
      needsYou: 1, blocked: 1, unread: 1, stalled: 1, working: 1, done: 1, idle: 1, unknown: 1, agents: 7, shells: 1,
    })
    assert.equal(bucketSum(summary), summary.agents, 'the buckets partition the agents')
  })

  it('treats a status it does not recognise as unknown, like attentionGroup does', () => {
    const summary = summarizeAttention({ panes: [pane({ status: 'thinking' }), pane({ id: 'x', status: undefined })], now: NOW })
    assert.equal(summary.unknown, 2)
    assert.equal(summary.agents, 2)
  })

  it('uses the seen map: a finished run is unread until its completionSeq is at or below the cursor', () => {
    const done = pane({ id: 'w1:p9', status: 'done', completionSeq: 7 })
    const count = (seen) => summarizeAttention({ panes: [done], seen, now: NOW })
    assert.deepEqual([count({}).unread, count({}).done], [1, 0])
    assert.deepEqual([count({ 'w1:p9': 6 }).unread, count({ 'w1:p9': 6 }).done], [1, 0])
    assert.deepEqual([count({ 'w1:p9': 7 }).unread, count({ 'w1:p9': 7 }).done], [0, 1])
    assert.deepEqual([count({ 'w1:p9': 99 }).unread, count({ 'w1:p9': 99 }).done], [0, 1])
    assert.deepEqual([count(null).unread, count(undefined).unread, count('junk').unread], [1, 1, 1], 'a broken cursor means never read')
    assert.equal(summarizeAttention({ panes: [pane({ status: 'done', completionSeq: 0 })], now: NOW }).unread, 0, 'nothing ever completed: nothing unread')
  })

  it('judges stalled by the `now` and `stallMs` it is given: silent for MORE than the threshold', () => {
    const at = (silentFor) => summarizeAttention({ panes: [pane({ status: 'working', outputAt: NOW - silentFor })], now: NOW })
    assert.deepEqual([at(STALL_MS).stalled, at(STALL_MS).working], [0, 1])
    assert.deepEqual([at(STALL_MS + 1).stalled, at(STALL_MS + 1).working], [1, 0])
    const quiet = [pane({ status: 'working', outputAt: NOW - 90 * SEC })]
    assert.equal(summarizeAttention({ panes: quiet, now: NOW }).stalled, 0)
    assert.equal(summarizeAttention({ panes: quiet, now: NOW, stallMs: 60 * SEC }).stalled, 1)
    assert.equal(summarizeAttention({ panes: quiet, now: NOW + 100 * SEC }).stalled, 1, 'the clock moved on, the pane did not speak')
    assert.equal(summarizeAttention({ panes: [pane({ status: 'working', outputAt: null })], now: NOW }).stalled, 0, 'unknown last output is not stalled')
  })

  it('does not trust the host `stalled` flag over its own clock', () => {
    const lying = pane({ status: 'working', outputAt: NOW - 1 * SEC, stalled: true })
    assert.equal(summarizeAttention({ panes: [lying], now: NOW }).stalled, 0)
  })

  it('reads the clock only as a default: with no `now` it is the real clock', () => {
    const silent = pane({ status: 'working', outputAt: Date.now() - STALL_MS - 5_000 })
    const busy = pane({ id: 'w1:p2', status: 'working', outputAt: Date.now() - 1_000 })
    const summary = summarizeAttention({ panes: [silent, busy] })
    assert.deepEqual([summary.stalled, summary.working], [1, 1])
  })

  describe('needsYou', () => {
    it('counts blocked agents and agents carrying an object pendingPermission, once each', () => {
      const panes = [
        pane({ id: 'a', status: 'blocked' }),
        pane({ id: 'b', status: 'blocked', pendingPermission: { requestId: '1' } }),
        pane({ id: 'c', status: 'working', pendingPermission: { requestId: '2' } }),
        pane({ id: 'd', status: 'working', pendingPermission: true }),
        pane({ id: 'e', status: 'working', pendingPermission: null }),
      ]
      const summary = summarizeAttention({ panes, now: NOW })
      assert.equal(summary.needsYou, 3)
      assert.equal(summary.blocked, 2, 'blocked is the status; needsYou also has the approval-carrying agent')
      assert.equal(summary.working, 3, 'an agent waiting on a permission is still, by status, working')
    })

    it('never counts a plain shell, even a blocked one or one carrying a pendingPermission', () => {
      const summary = summarizeAttention({
        panes: [shell({ id: 'a', status: 'blocked' }), shell({ id: 'b', pendingPermission: { requestId: '1' } })],
        now: NOW,
      })
      assert.deepEqual([summary.needsYou, summary.blocked, summary.agents, summary.shells], [0, 0, 0, 2])
      assert.deepEqual(summary.nextIds, [])
    })

    it('is never below blocked and never above agents', () => {
      for (const scenario of Object.values(fixtures.scenarios)) {
        const summary = summarizeAttention({ panes: scenario.state.panes, now: scenario.state.now })
        assert.ok(summary.needsYou >= summary.blocked)
        assert.ok(summary.needsYou <= summary.agents)
      }
    })
  })

  describe('nextIds ("下一个待处理")', () => {
    const queue = [
      pane({ id: 'w1:p10', status: 'blocked', stateSince: NOW - 1 * MIN }),
      pane({ id: 'w1:p2', status: 'blocked', stateSince: NOW - 1 * MIN }),
      pane({ id: 'w3:p1', status: 'working', stateSince: NOW - 30 * SEC, pendingPermission: { requestId: '9' } }),
      pane({ id: 'w4:p1', status: 'done', completionSeq: 2, stateSince: NOW - 2 * MIN }),
      pane({ id: 'w5:p1', status: 'working', outputAt: NOW - 5 * MIN, stateSince: NOW - 9 * MIN }),
      pane({ id: 'x:working', status: 'working', stateSince: NOW - 20 * MIN }),
      pane({ id: 'x:read', status: 'done', completionSeq: 4, stateSince: NOW - 30 * MIN }),
      pane({ id: 'x:idle', status: 'idle', stateSince: NOW - 40 * MIN }),
      pane({ id: 'x:unknown', status: 'unknown', stateSince: NOW - 50 * MIN }),
      shell({ id: 'x:shell', status: 'blocked', stateSince: NOW - 60 * MIN }),
    ]

    it('lists who a person should look at, most urgent first: by group, then longest in state, then natural id order', () => {
      const summary = summarizeAttention({ panes: queue, seen: { 'x:read': 4 }, now: NOW })
      assert.deepEqual(summary.nextIds, ['w1:p2', 'w1:p10', 'w3:p1', 'w4:p1', 'w5:p1'])
    })

    it('an agent carrying a pending approval ranks as blocked even though its status has not caught up', () => {
      const approval = pane({ id: 'late', status: 'working', stateSince: NOW - 1 * SEC, pendingPermission: { requestId: '1' } })
      const unread = pane({ id: 'early', status: 'done', completionSeq: 1, stateSince: NOW - 1 * MIN })
      assert.deepEqual(summarizeAttention({ panes: [unread, approval], now: NOW }).nextIds, ['late', 'early'])
    })

    it('is independent of the input order', () => {
      const forward = summarizeAttention({ panes: queue, now: NOW }).nextIds
      assert.deepEqual(summarizeAttention({ panes: [...queue].reverse(), now: NOW }).nextIds, forward)
    })

    it('answers the same as the Fleet page does today: sortByAttention filtered to groups up to stalled', () => {
      const cases = [{}, { 'w1:p2': 15 }, { 'w1:p2': 99 }]
      for (const [name, scenario] of Object.entries(fixtures.scenarios)) {
        for (const seen of cases) {
          const ctx = { now: scenario.state.now, seen }
          const expected = sortByAttention(scenario.state.panes, ctx)
            .filter((candidate) => attentionGroup(candidate, ctx) <= ATTENTION_GROUPS.stalled)
            .map((candidate) => candidate.id)
          assert.deepEqual(summarizeAttention({ panes: scenario.state.panes, ...ctx }).nextIds, expected, `${name} ${JSON.stringify(seen)}`)
        }
      }
    })

    it('leaves out panes that have no usable id, and returns a fresh array every call', () => {
      const panes = [pane({ id: undefined, status: 'blocked' }), pane({ id: '', status: 'blocked' }), pane({ id: 'ok', status: 'blocked' })]
      const first = summarizeAttention({ panes, now: NOW })
      assert.deepEqual(first.nextIds, ['ok'])
      assert.equal(first.needsYou, 3, 'they still count')
      assert.notEqual(summarizeAttention({ panes, now: NOW }).nextIds, first.nextIds)
    })
  })

  describe('against the fixtures', () => {
    it('agrees with the host counts of every scenario (the host counts stalled agents as working, finished as done)', () => {
      let checked = 0
      for (const [name, scenario] of Object.entries(fixtures.scenarios)) {
        const { counts } = scenario.state
        const summary = summarizeAttention({ panes: scenario.state.panes, now: scenario.state.now })
        assert.equal(summary.agents, counts.agents, `${name} agents`)
        assert.equal(summary.shells, counts.shells, `${name} shells`)
        assert.equal(summary.blocked, counts.blocked, `${name} blocked`)
        assert.equal(summary.working + summary.stalled, counts.working, `${name} working`)
        assert.equal(summary.done + summary.unread, counts.done, `${name} done`)
        assert.equal(summary.idle, counts.idle, `${name} idle`)
        assert.equal(summary.unknown, counts.unknown, `${name} unknown`)
        assert.equal(bucketSum(summary), summary.agents, `${name} partition`)
        checked += 1
      }
      assert.ok(checked >= 5)
    })

    it('the busy fleet: one needs you, one is unread, one stalled, two working, two shells', () => {
      const { panes, now } = fixtures.scenarios.busy.state
      const summary = summarizeAttention({ panes, now })
      assert.deepEqual(withoutIds(summary), {
        needsYou: 1, blocked: 1, unread: 1, stalled: 1, working: 2, done: 0, idle: 2, unknown: 1, agents: 8, shells: 2,
      })
      assert.deepEqual(summary.nextIds, ['w1:p1', 'w1:p2', 'w2:p1'])
      const afterReading = summarizeAttention({ panes, now, seen: { 'w1:p2': 15 } })
      assert.deepEqual([afterReading.unread, afterReading.done], [0, 1])
      assert.deepEqual(afterReading.nextIds, ['w1:p1', 'w2:p1'])
    })
  })

  describe('as a pure function', () => {
    it('tolerates junk: non-objects among the panes, and a `panes` that is not an array', () => {
      const summary = summarizeAttention({ panes: [null, undefined, 'blocked', 7, [], pane({ id: 'ok', status: 'blocked' })], now: NOW })
      assert.deepEqual([summary.agents, summary.needsYou], [1, 1])
      for (const panes of [null, 'abc', 5, {}, new Map([['a', pane()]])]) assert.equal(summarizeAttention({ panes }).agents, 0)
    })

    it('does not touch its input and gives the same answer for the same input', () => {
      const frozen = Object.freeze([
        Object.freeze(pane({ id: 'a', status: 'blocked' })),
        Object.freeze(pane({ id: 'b', status: 'done', completionSeq: 3 })),
      ])
      const seen = Object.freeze({ a: 1 })
      const first = summarizeAttention({ panes: frozen, seen, now: NOW })
      assert.deepEqual(summarizeAttention({ panes: frozen, seen, now: NOW }), first)
      assert.deepEqual(first.nextIds, ['a', 'b'])
    })
  })
})

describe('lib/fleet/attention.js is the host copy of shared/fleet/attention.js', () => {
  // The same source without comments: the one comment line that differs ("no node:*") must not count.
  const codeOf = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '')

  it('has identical code (only comments may differ), so the two cannot drift', () => {
    assert.equal(codeOf(read('lib/fleet/attention.js')), codeOf(read('shared/fleet/attention.js')))
  })

  it('exports the same names', () => {
    assert.deepEqual(Object.keys(libAttention).sort(), Object.keys(sharedAttention).sort())
    for (const name of ['summarizeAttention', 'needsYou']) assert.equal(typeof libAttention[name], 'function', name)
  })

  it('answers the same on every fixture scenario', () => {
    for (const scenario of Object.values(fixtures.scenarios)) {
      const input = { panes: scenario.state.panes, now: scenario.state.now, seen: { 'w1:p2': 15 } }
      assert.deepEqual(libAttention.summarizeAttention(input), sharedAttention.summarizeAttention(input))
    }
  })

  it('summarizeAttention runs in a bare JavaScript realm with no Node or browser API', () => {
    const realm = vm.createContext({})
    const source = read('lib/fleet/attention.js').replace(/^export /gm, '')
    const api = vm.runInContext(`${source}\n;({ summarizeAttention, needsYou })`, realm)
    const summary = api.summarizeAttention({ panes: fixtures.scenarios.busy.state.panes, now: NOW })
    assert.equal(summary.needsYou, 1)
    assert.deepEqual([...summary.nextIds], ['w1:p1', 'w1:p2', 'w2:p1'])
    assert.equal(api.needsYou({ agent: {}, status: 'working', pendingPermission: {} }), true)
  })
})

describe('computeAttentionSummary (src/state/selectors.js) delegates to summarizeAttention', () => {
  const panes = [
    pane({ id: 'w1:p1', status: 'blocked' }),
    pane({ id: 'w1:p2', status: 'done', completionSeq: 5 }),
    pane({ id: 'w1:p3', status: 'working', outputAt: NOW - 5 * MIN }),
    pane({ id: 'w1:p4', status: 'working', outputAt: NOW - 1 * SEC, pendingPermission: { requestId: '3' } }),
    pane({ id: 'w1:p5', status: 'idle' }),
    pane({ id: 'w1:p6', status: 'unknown' }),
    shell({ id: 'w2:p1' }),
  ]
  const snapshotOf = (list) => new EntityStore({ revision: 1, panes: list }).getSnapshot()

  it('keeps every field it always had, and adds the new ones', () => {
    const summary = computeAttentionSummary(snapshotOf(panes), { now: NOW })
    for (const key of ['total', 'agents', 'blocked', 'working', 'stalled', 'done', 'idle', 'attentionCount']) assert.ok(key in summary, key)
    for (const key of ['needsYou', 'unread', 'unknown', 'shells', 'nextIds']) assert.ok(key in summary, key)
    assert.equal(summary.total, 7, 'total still counts shells')
    assert.equal(summary.attentionCount, summary.needsYou + summary.stalled)
  })

  it('has the numbers summarizeAttention has, for every field they share', () => {
    const seen = { 'w1:p2': 5 }
    const summary = computeAttentionSummary(snapshotOf(panes), { seen, now: NOW })
    const shared = summarizeAttention({ panes, seen, now: NOW })
    for (const key of Object.keys(shared)) assert.deepEqual(summary[key], shared[key], key)
  })

  it('applies the seen map and the clock it is given', () => {
    const snapshot = snapshotOf(panes)
    assert.deepEqual(
      (({ unread, done }) => ({ unread, done }))(computeAttentionSummary(snapshot, { now: NOW })),
      { unread: 1, done: 0 },
    )
    assert.deepEqual(
      (({ unread, done }) => ({ unread, done }))(computeAttentionSummary(snapshot, { seen: { 'w1:p2': 5 }, now: NOW })),
      { unread: 0, done: 1 },
    )
    assert.equal(computeAttentionSummary(snapshot, { now: NOW }).stalled, 1)
    assert.equal(computeAttentionSummary(snapshot, { now: NOW - 10 * MIN }).stalled, 0, 'the clock is a parameter')
  })

  it('counts an agent carrying a pending approval as needing you, and in attentionCount', () => {
    const summary = computeAttentionSummary(snapshotOf(panes), { now: NOW })
    assert.equal(summary.blocked, 1)
    assert.equal(summary.needsYou, 2)
    assert.equal(summary.attentionCount, 3)
    // Same stateSince everywhere, so: group (needs you first, the approval-carrying agent included), then natural id order.
    assert.deepEqual(summary.nextIds, ['w1:p1', 'w1:p4', 'w1:p2', 'w1:p3'])
  })

  it('falls back to host counts when a snapshot has no panes, and says seen cannot apply there', () => {
    const counts = { blocked: 2, done: 3, working: 4, idle: 1, unknown: 1, agents: 11, shells: 2, panes: 13 }
    const summary = computeAttentionSummary({ panes: new Map(), counts }, { seen: { x: 1 }, now: NOW })
    assert.deepEqual(withoutIds(summary), {
      total: 13, agents: 11, blocked: 2, working: 4, stalled: 0, done: 3, idle: 1, attentionCount: 2,
      needsYou: 2, unread: 0, unknown: 1, shells: 2,
    })
    assert.deepEqual(summary.nextIds, [])
  })

  it('is all zero for nothing, with a frozen empty id list', () => {
    for (const state of [null, undefined, {}, { panes: new Map(), counts: null }]) {
      const summary = computeAttentionSummary(state)
      assert.equal(summary.agents + summary.needsYou + summary.total + summary.unread, 0)
      assert.deepEqual(summary.nextIds, [])
      assert.ok(Object.isFrozen(summary.nextIds), 'the shared empty list cannot be pushed to')
    }
  })

  it('takes a plain array of panes too', () => {
    const summary = computeAttentionSummary({ panes }, { now: NOW })
    assert.equal(summary.agents, 6)
    assert.equal(summary.total, 7)
  })

  it('useAttentionSummary is still the hook it was, now reading the seen map from its options', () => {
    assert.equal(typeof useAttentionSummary, 'function')
    const source = read('src/state/selectors.js')
    assert.match(source, /export function useAttentionSummary\(store = undefined, \{ seen = undefined \} = \{\}\)/)
    assert.match(source, /computeAttentionSummary\(snapshot, \{ seen \}\)/)
    assert.match(source, /import \{ summarizeAttention \} from '\.\.\/\.\.\/shared\/fleet\/attention\.js'/)
  })
})

describe('selectNavBadge (what the nav icon shows)', () => {
  it('shows the count of who needs you, first and above everything else', () => {
    assert.deepEqual(selectNavBadge({ needsYou: 3, blocked: 3, unread: 5, working: 2 }), { kind: 'alert', count: 3, allBlocked: true })
  })

  it('says "waiting for approval" only when every one of them is plainly blocked', () => {
    assert.equal(selectNavBadge({ needsYou: 2, blocked: 1 }).allBlocked, false)
    assert.equal(selectNavBadge({ needsYou: 1, blocked: 0 }).allBlocked, false)
    assert.equal(selectNavBadge({ needsYou: 1, blocked: 1 }).allBlocked, true)
  })

  it('falls back to a dot for unread results, then a dot for running agents (a stalled one still runs)', () => {
    assert.deepEqual(selectNavBadge({ needsYou: 0, unread: 2, working: 4 }), { kind: 'unread', count: 2, allBlocked: false })
    assert.deepEqual(selectNavBadge({ needsYou: 0, unread: 0, working: 2, stalled: 1 }), { kind: 'working', count: 3, allBlocked: false })
    assert.deepEqual(selectNavBadge({ working: 0, stalled: 1 }), { kind: 'working', count: 1, allBlocked: false })
  })

  it('shows nothing for a calm fleet, a missing summary, or numbers that are not numbers', () => {
    const none = { kind: 'none', count: 0, allBlocked: false }
    for (const summary of [undefined, null, {}, { needsYou: 0, unread: 0, working: 0, stalled: 0 }, { needsYou: NaN, unread: -1, working: 'x' }]) {
      assert.deepEqual(selectNavBadge(summary), none, JSON.stringify(summary))
    }
  })

  it('is what the real summary feeds it: a pending approval alone lights the badge', () => {
    const summary = summarizeAttention({ panes: [pane({ status: 'working', pendingPermission: { requestId: '1' } })], now: NOW })
    assert.deepEqual(selectNavBadge(summary), { kind: 'alert', count: 1, allBlocked: false })
  })
})

describe('the nav icon and the store use the shared summary, never a count of their own', () => {
  const nav = read('src/fleet/nav-icon.jsx')

  it('nav-icon.jsx reads the badge from the summary and does not look at panes itself', () => {
    assert.match(nav, /selectNavBadge\(summary\)/)
    assert.doesNotMatch(nav, /state\.panes|\.status\s*===|pendingElicitation|\.filter\(/)
  })

  it('nav-icon.jsx keeps its data attribute, classes and labels', () => {
    for (const needle of [
      'data-fleet-nav-alert-count={count}', 'dsh-fleet-nav-badge dsh-fleet-nav-badge--blocked dsh-fleet-num',
      'dsh-fleet-nav-dot dsh-fleet-nav-dot--success', 'dsh-fleet-nav-dot dsh-fleet-nav-dot--working',
      '个等待审批', '个待处理', '个已完成未读', '个运行中', "count > 9 ? '9+' : count",
    ]) assert.ok(nav.includes(needle), needle)
  })

  it('store-client.js builds its summary with summarizeAttention', () => {
    const store = read('src/fleet/store-client.js')
    assert.match(store, /import \{ summarizeAttention \} from '\.\.\/\.\.\/shared\/fleet\/attention\.js'/)
    assert.doesNotMatch(store, /isUnread|pane\.status === 'blocked'/)
  })
})
