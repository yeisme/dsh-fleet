import { afterEach, describe, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { STALL_MS, summarizeAttention } from '../shared/fleet/attention.js'
import {
  LEGACY_SEEN_STORAGE_KEY, SEEN_STORAGE_KEY, createFleetClientStore, createSeenStore, getSharedFleetStore, getSharedSeenStore,
  loadSeenMap, saveSeenMap, useFleetStore, useSeenMap,
} from '../src/fleet/store-client.js'

const NOW = 1_800_000_000_000
const SEC = 1000
const MIN = 60 * SEC
const AGENT = { kind: 'claude', name: null, display: 'claude', session: null, interactiveReady: true }
const pane = (overrides = {}) => ({
  id: 'w1:p1', agent: AGENT, status: 'idle', completionSeq: 0, stateSince: NOW - 10 * SEC, outputAt: NOW - 1 * SEC, ...overrides,
})

/** localStorage, with a log and switches to make it fail the way a full or blocked one does. */
class FakeStorage {
  constructor(initial = {}) {
    this.data = new Map(Object.entries(initial))
    this.log = []
    this.failGet = false
    this.failSet = false
    this.failRemove = false
  }
  getItem(key) {
    if (this.failGet) throw new Error('blocked')
    return this.data.has(key) ? this.data.get(key) : null
  }
  setItem(key, value) {
    if (this.failSet) throw new Error('quota')
    this.data.set(key, String(value))
    this.log.push(['set', key])
  }
  removeItem(key) {
    if (this.failRemove) throw new Error('blocked')
    this.data.delete(key)
    this.log.push(['remove', key])
  }
  json(key) { return this.data.has(key) ? JSON.parse(this.data.get(key)) : undefined }
}

describe('the seen storage keys', () => {
  it('there is one current key and one legacy key, spelled exactly', () => {
    assert.equal(SEEN_STORAGE_KEY, 'dsh-fleet:seen:v1')
    assert.equal(LEGACY_SEEN_STORAGE_KEY, 'dsh-fleet:seen-completions')
  })

  it('the legacy key is the one the Fleet page used to keep (until the page moves to the shared map)', () => {
    const page = readFileSync(new URL('../src/app/fleet-view-impl.jsx', import.meta.url), 'utf8')
    const own = /const SEEN_STORAGE_KEY = '([^']+)'/.exec(page)
    // After the page adopts the shared seen map it no longer has a key of its own, which is the point.
    if (own !== null) assert.equal(own[1], LEGACY_SEEN_STORAGE_KEY)
  })
})

describe('loadSeenMap', () => {
  it('is empty for no storage and for an empty one, and writes nothing', () => {
    assert.deepEqual(loadSeenMap(null), {})
    const storage = new FakeStorage()
    assert.deepEqual(loadSeenMap(storage), {})
    assert.deepEqual(storage.log, [], 'a first load of nothing must not create a key')
  })

  it('reads the saved map and keeps only what a read cursor can be', () => {
    const storage = new FakeStorage({
      [SEEN_STORAGE_KEY]: JSON.stringify({ a: 3, b: 0, c: -1, d: 'x', e: null, f: Number.MAX_SAFE_INTEGER, g: { n: 1 }, h: [1] }),
    })
    assert.deepEqual(loadSeenMap(storage), { a: 3, b: 0, f: Number.MAX_SAFE_INTEGER })
  })

  it('treats corrupt or wrongly shaped storage as empty, never as an error', () => {
    for (const raw of ['{not json', '[]', '"text"', '7', 'null', 'true']) {
      assert.deepEqual(loadSeenMap(new FakeStorage({ [SEEN_STORAGE_KEY]: raw })), {}, raw)
    }
    const blocked = new FakeStorage({ [SEEN_STORAGE_KEY]: '{"a":1}' })
    blocked.failGet = true
    assert.deepEqual(loadSeenMap(blocked), {})
  })
})

describe('first-load migration of the old Fleet page key', () => {
  const legacyOnly = () => new FakeStorage({ [LEGACY_SEEN_STORAGE_KEY]: JSON.stringify({ 'w1:p1': 4, 'w1:p2': 9 }) })

  it('moves the old entries into the current key and removes the old key', () => {
    const storage = legacyOnly()
    assert.deepEqual(loadSeenMap(storage), { 'w1:p1': 4, 'w1:p2': 9 })
    assert.deepEqual(storage.json(SEEN_STORAGE_KEY), { 'w1:p1': 4, 'w1:p2': 9 })
    assert.equal(storage.data.has(LEGACY_SEEN_STORAGE_KEY), false)
  })

  it('takes the larger cursor per pane when both keys know a pane, and keeps the panes only one of them knows', () => {
    const storage = new FakeStorage({
      [SEEN_STORAGE_KEY]: JSON.stringify({ both_current_higher: 10, both_legacy_higher: 2, only_current: 5 }),
      [LEGACY_SEEN_STORAGE_KEY]: JSON.stringify({ both_current_higher: 3, both_legacy_higher: 8, only_legacy: 6 }),
    })
    const merged = { both_current_higher: 10, both_legacy_higher: 8, only_current: 5, only_legacy: 6 }
    assert.deepEqual(loadSeenMap(storage), merged)
    assert.deepEqual(storage.json(SEEN_STORAGE_KEY), merged)
    assert.equal(storage.data.has(LEGACY_SEEN_STORAGE_KEY), false)
  })

  it('writes the merged map BEFORE it removes the old key, so a crash in between loses nothing', () => {
    const storage = legacyOnly()
    loadSeenMap(storage)
    assert.deepEqual(storage.log, [['set', SEEN_STORAGE_KEY], ['remove', LEGACY_SEEN_STORAGE_KEY]])
  })

  it('happens once: the next load finds nothing to migrate and writes nothing', () => {
    const storage = legacyOnly()
    const first = loadSeenMap(storage)
    storage.log.length = 0
    assert.deepEqual(loadSeenMap(storage), first)
    assert.deepEqual(storage.log, [])
  })

  it('drops junk entries from the old key and still removes it, even when it is corrupt or empty', () => {
    const junk = new FakeStorage({ [LEGACY_SEEN_STORAGE_KEY]: JSON.stringify({ a: 2, b: 'x', c: -4, d: null }) })
    assert.deepEqual(loadSeenMap(junk), { a: 2 })
    assert.equal(junk.data.has(LEGACY_SEEN_STORAGE_KEY), false)
    for (const raw of ['{broken', '[]', '"x"', '{}']) {
      const storage = new FakeStorage({ [SEEN_STORAGE_KEY]: '{"keep":1}', [LEGACY_SEEN_STORAGE_KEY]: raw })
      assert.deepEqual(loadSeenMap(storage), { keep: 1 }, raw)
      assert.equal(storage.data.has(LEGACY_SEEN_STORAGE_KEY), false, raw)
    }
  })

  it('keeps the old key when the new one cannot be written, so the next load can try again', () => {
    const storage = legacyOnly()
    storage.failSet = true
    assert.deepEqual(loadSeenMap(storage), { 'w1:p1': 4, 'w1:p2': 9 }, 'the page still gets the map for this session')
    assert.equal(storage.data.has(LEGACY_SEEN_STORAGE_KEY), true)
    assert.equal(storage.data.has(SEEN_STORAGE_KEY), false)
    storage.failSet = false
    assert.deepEqual(loadSeenMap(storage), { 'w1:p1': 4, 'w1:p2': 9 })
    assert.equal(storage.data.has(LEGACY_SEEN_STORAGE_KEY), false)
  })

  it('survives an old key that cannot be removed: the merge is idempotent, so nothing is lost or doubled', () => {
    const storage = legacyOnly()
    storage.failRemove = true
    assert.deepEqual(loadSeenMap(storage), { 'w1:p1': 4, 'w1:p2': 9 })
    assert.deepEqual(loadSeenMap(storage), { 'w1:p1': 4, 'w1:p2': 9 })
    storage.failRemove = false
    loadSeenMap(storage)
    assert.equal(storage.data.has(LEGACY_SEEN_STORAGE_KEY), false)
  })

  it('never touches any other key', () => {
    const storage = legacyOnly()
    storage.data.set('dsh-fleet:dev-mode', '1')
    storage.data.set('unrelated', 'x')
    loadSeenMap(storage)
    assert.equal(storage.data.get('dsh-fleet:dev-mode'), '1')
    assert.equal(storage.data.get('unrelated'), 'x')
  })

  it('a progress made on the old key is never undone by an older copy: reading only ever moves forward', () => {
    const storage = new FakeStorage({
      [SEEN_STORAGE_KEY]: JSON.stringify({ 'w1:p1': 7 }),
      [LEGACY_SEEN_STORAGE_KEY]: JSON.stringify({ 'w1:p1': 2 }),
    })
    assert.deepEqual(loadSeenMap(storage), { 'w1:p1': 7 })
  })
})

describe('saveSeenMap', () => {
  it('writes the current key, and shrugs off a storage that refuses', () => {
    const storage = new FakeStorage()
    saveSeenMap({ a: 1 }, storage)
    assert.deepEqual(storage.json(SEEN_STORAGE_KEY), { a: 1 })
    storage.failSet = true
    assert.doesNotThrow(() => saveSeenMap({ a: 2 }, storage))
    assert.doesNotThrow(() => saveSeenMap({ a: 2 }, null))
  })
})

describe('createSeenStore: the one in-memory seen map', () => {
  it('starts from storage (migrating on the way) and exposes the map as an immutable snapshot', () => {
    const storage = new FakeStorage({ [LEGACY_SEEN_STORAGE_KEY]: '{"w1:p1":3}' })
    const store = createSeenStore({ storage })
    assert.deepEqual(store.getSnapshot(), { 'w1:p1': 3 })
    assert.equal(store.getSnapshot(), store.getSnapshot(), 'the same object until something changes')
  })

  it('markSeen only moves a cursor forward, persists it, and announces each real change once', () => {
    const storage = new FakeStorage()
    const store = createSeenStore({ storage })
    let announced = 0
    store.subscribe(() => { announced += 1 })
    const empty = store.getSnapshot()

    store.markSeen('w1:p1', 3)
    assert.deepEqual(store.getSnapshot(), { 'w1:p1': 3 })
    assert.notEqual(store.getSnapshot(), empty, 'a new object, so identity says "changed"')
    assert.deepEqual(empty, {}, 'the old snapshot was not mutated')
    assert.deepEqual(storage.json(SEEN_STORAGE_KEY), { 'w1:p1': 3 })

    const afterThree = store.getSnapshot()
    for (const [id, seq] of [['w1:p1', 3], ['w1:p1', 2], ['w1:p1', 0], ['w1:p1', -1]]) store.markSeen(id, seq)
    assert.equal(store.getSnapshot(), afterThree, 'equal, lower or non-positive marks change nothing')
    assert.equal(announced, 1)

    store.markSeen('w1:p1', 5)
    store.markSeen('w1:p2', 1)
    assert.deepEqual(store.getSnapshot(), { 'w1:p1': 5, 'w1:p2': 1 })
    assert.equal(announced, 3)
  })

  it('ignores a mark that is not a pane id and a finite number', () => {
    const store = createSeenStore({ storage: new FakeStorage() })
    const before = store.getSnapshot()
    for (const [id, seq] of [['', 4], [null, 4], [undefined, 4], ['w1:p1', NaN], ['w1:p1', Infinity], ['w1:p1', '4'], ['w1:p1', null], ['w1:p1', undefined]]) {
      store.markSeen(id, seq)
    }
    assert.equal(store.getSnapshot(), before)
  })

  it('does not confuse a pane id with an inherited property name', () => {
    const store = createSeenStore({ storage: new FakeStorage() })
    store.markSeen('constructor', 3)
    store.markSeen('toString', 1)
    assert.deepEqual(store.getSnapshot(), { constructor: 3, toString: 1 })
    assert.equal({}.constructor, Object, 'nothing leaked onto Object.prototype')
  })

  it('setSeenMap replaces the whole map, cleaned; anything that is not a map is ignored', () => {
    const storage = new FakeStorage()
    const store = createSeenStore({ storage })
    store.markSeen('old', 9)
    store.setSeenMap({ a: 2, b: 'x', c: -1 })
    assert.deepEqual(store.getSnapshot(), { a: 2 })
    assert.deepEqual(storage.json(SEEN_STORAGE_KEY), { a: 2 })
    const kept = store.getSnapshot()
    for (const junk of [null, undefined, [], 'x', 7]) store.setSeenMap(junk)
    assert.equal(store.getSnapshot(), kept)
  })

  it('subscribe returns an unsubscribe, and one throwing listener does not stop the others', () => {
    const store = createSeenStore({ storage: new FakeStorage() })
    const calls = []
    const stopFirst = store.subscribe(() => { throw new Error('bad listener') })
    store.subscribe(() => calls.push('second'))
    store.markSeen('a', 1)
    assert.deepEqual(calls, ['second'])
    stopFirst()
    const stopSecond = store.subscribe(() => calls.push('third'))
    store.markSeen('a', 2)
    assert.deepEqual(calls, ['second', 'second', 'third'])
    stopSecond()
    store.markSeen('a', 3)
    assert.equal(calls.filter((entry) => entry === 'third').length, 1)
  })

  it('works with no storage at all (map in memory only)', () => {
    const store = createSeenStore({ storage: null })
    store.markSeen('a', 1)
    assert.deepEqual(store.getSnapshot(), { a: 1 })
  })

  it('reads the real localStorage global by default, and writes the one current key', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const storage = new FakeStorage({ [LEGACY_SEEN_STORAGE_KEY]: '{"w9:p9":2}' })
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
    try {
      const store = createSeenStore()
      assert.deepEqual(store.getSnapshot(), { 'w9:p9': 2 })
      store.markSeen('w9:p9', 4)
      assert.deepEqual(storage.json(SEEN_STORAGE_KEY), { 'w9:p9': 4 })
      assert.equal(storage.data.has(LEGACY_SEEN_STORAGE_KEY), false)
      assert.deepEqual(loadSeenMap(), { 'w9:p9': 4 }, 'the default storage of loadSeenMap is the same global')
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original)
      else delete globalThis.localStorage
    }
  })
})

describe('the Fleet client store and its summary', () => {
  const made = []
  afterEach(() => {
    mock.timers.reset()
    delete globalThis.__fleetEntityStore
    made.length = 0
  })

  function fakeTransport() {
    const transport = {
      subscribed: 0, unsubscribed: 0, stopped: 0, closed: 0, listener: null,
      subscribe(listener) { transport.subscribed += 1; transport.listener = listener; return () => { transport.unsubscribed += 1 } },
      stop() { transport.stopped += 1 },
      close() { transport.closed += 1 },
      async getState() { return transport.next },
      next: null,
    }
    return transport
  }
  const stateOf = (panes, extra = {}) => ({ revision: 1, now: NOW, panes, counts: {}, ...extra })
  const fresh = (initialSeen = {}) => {
    const storage = new FakeStorage({ [SEEN_STORAGE_KEY]: JSON.stringify(initialSeen) })
    const seenStore = createSeenStore({ storage })
    const transport = fakeTransport()
    const store = createFleetClientStore({ transport, seenStore })
    made.push(store)
    return { storage, seenStore, transport, store }
  }
  const PANES = [
    pane({ id: 'w1:p1', status: 'blocked' }),
    pane({ id: 'w1:p2', status: 'done', completionSeq: 5 }),
    pane({ id: 'w1:p3', status: 'working', outputAt: NOW - 5 * MIN }),
    pane({ id: 'w1:p4', status: 'working', pendingPermission: { requestId: '3' } }),
    pane({ id: 'w2:p1', agent: null, status: 'unknown' }),
  ]

  it('starts empty, with the saved seen map, before any state has arrived', () => {
    const { store } = fresh({ 'w1:p2': 2 })
    const snapshot = store.getSnapshot()
    assert.equal(snapshot.state, null)
    assert.deepEqual(snapshot.seen, { 'w1:p2': 2 })
    assert.deepEqual(snapshot.summary, summarizeAttention({ panes: [], seen: { 'w1:p2': 2 }, now: NOW }))
    assert.equal(snapshot.summary.needsYou, 0)
  })

  it('builds the summary with summarizeAttention, and keeps the fields its callers have always read', () => {
    const { store, transport } = fresh()
    store.subscribe(() => {})
    transport.listener(stateOf(PANES))
    const { summary, seen } = store.getSnapshot()
    assert.deepEqual(summary, summarizeAttention({ panes: PANES, seen, now: NOW }))
    for (const key of ['blocked', 'unread', 'working', 'agents']) assert.equal(typeof summary[key], 'number', key)
    assert.deepEqual(
      { needsYou: summary.needsYou, blocked: summary.blocked, unread: summary.unread, stalled: summary.stalled, working: summary.working, agents: summary.agents, shells: summary.shells },
      { needsYou: 2, blocked: 1, unread: 1, stalled: 1, working: 1, agents: 4, shells: 1 },
    )
    assert.deepEqual(summary.nextIds, ['w1:p1', 'w1:p4', 'w1:p2', 'w1:p3'])
  })

  it('markSeen on the store clears the unread, persists it, and tells the subscribers', () => {
    const { store, transport, storage } = fresh()
    let announced = 0
    store.subscribe(() => { announced += 1 })
    transport.listener(stateOf(PANES))
    announced = 0
    assert.equal(store.getSnapshot().summary.unread, 1)

    store.markSeen('w1:p2', 5)
    assert.equal(announced, 1)
    assert.equal(store.getSnapshot().summary.unread, 0)
    assert.equal(store.getSnapshot().summary.done, 1)
    assert.deepEqual(store.getSnapshot().seen, { 'w1:p2': 5 })
    assert.deepEqual(storage.json(SEEN_STORAGE_KEY), { 'w1:p2': 5 })
    assert.deepEqual(store.getSnapshot().summary.nextIds, ['w1:p1', 'w1:p4', 'w1:p3'])

    store.markSeen('w1:p2', 5)
    assert.equal(announced, 1, 'marking the same thing again is not news')
  })

  it('a mark made on the shared seen store (by any other UI) reaches the store and its subscribers', () => {
    const { store, transport, seenStore } = fresh()
    let announced = 0
    store.subscribe(() => { announced += 1 })
    transport.listener(stateOf(PANES))
    announced = 0
    seenStore.markSeen('w1:p2', 5)
    assert.equal(announced, 1)
    assert.equal(store.getSnapshot().summary.unread, 0)
    assert.equal(store.getSnapshot().seen, seenStore.getSnapshot())
  })

  it('a mark made while nobody listens is still in the next snapshot, and the snapshot is stable until something changes', () => {
    mock.timers.enable({ apis: ['setTimeout'] }) // unsubscribing arms the idle-disconnect timer; keep it off the real clock
    const { store, transport, seenStore } = fresh()
    store.subscribe(() => {})()
    transport.listener(stateOf(PANES))
    const before = store.getSnapshot()
    assert.equal(store.getSnapshot(), before)
    seenStore.markSeen('w1:p2', 5)
    const after = store.getSnapshot()
    assert.notEqual(after, before)
    assert.equal(after.summary.unread, 0)
    assert.equal(store.getSnapshot(), after, 'stable again: useSyncExternalStore needs that')
  })

  it('stores that share a seen store share one map; setSeenMap goes through it', () => {
    const storage = new FakeStorage()
    const seenStore = createSeenStore({ storage })
    const first = createFleetClientStore({ transport: fakeTransport(), seenStore })
    const second = createFleetClientStore({ transport: fakeTransport(), seenStore })
    first.markSeen('w1:p1', 4)
    assert.deepEqual(second.getSnapshot().seen, { 'w1:p1': 4 })
    second.setSeenMap({ 'w1:p9': 1 })
    assert.deepEqual(first.getSnapshot().seen, { 'w1:p9': 1 })
    assert.equal(first.seenStore, seenStore)
    assert.deepEqual(storage.json(SEEN_STORAGE_KEY), { 'w1:p9': 1 })
  })

  it('judges stalled by the clock the host stamped on the state, so the browser clock cannot disagree with the host', () => {
    const { store, transport } = fresh()
    store.subscribe(() => {})
    const quiet = pane({ id: 'q', status: 'working', outputAt: NOW - STALL_MS - 1 })
    const justOk = pane({ id: 'j', status: 'working', outputAt: NOW - STALL_MS })
    transport.listener(stateOf([quiet, justOk]))
    assert.deepEqual([store.getSnapshot().summary.stalled, store.getSnapshot().summary.working], [1, 1])
  })

  it('falls back to the real clock when the state carries none', () => {
    const { store, transport } = fresh()
    store.subscribe(() => {})
    const quiet = pane({ id: 'q', status: 'working', outputAt: Date.now() - STALL_MS - 5_000 })
    transport.listener({ revision: 1, panes: [quiet], counts: {} })
    assert.equal(store.getSnapshot().summary.stalled, 1)
  })

  it('subscribes to the transport and the seen store while it has listeners, and lets go of both after the idle timeout', () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    const { store, transport, seenStore } = fresh()
    let seenAnnounced = 0
    const stop = store.subscribe(() => { seenAnnounced += 1 })
    assert.equal(transport.subscribed, 1)
    stop()
    assert.equal(transport.unsubscribed, 0, 'not at once: a quick remount must not reconnect')
    mock.timers.tick(2_999)
    assert.equal(transport.unsubscribed, 0)
    mock.timers.tick(1)
    assert.equal([transport.unsubscribed, transport.stopped, transport.closed].join(), '1,1,1')
    seenAnnounced = 0
    seenStore.markSeen('w1:p1', 1)
    assert.equal(seenAnnounced, 0, 'no longer subscribed to the seen store either')
  })

  it('a listener that comes back inside the idle window keeps the connection', () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    const { store, transport } = fresh()
    store.subscribe(() => {})()
    mock.timers.tick(1_000)
    store.subscribe(() => {})
    mock.timers.tick(10_000)
    assert.equal(transport.subscribed, 1)
    assert.equal(transport.unsubscribed, 0)
  })

  it('refresh() pulls the state through the transport', async () => {
    const { store, transport } = fresh()
    transport.next = stateOf(PANES)
    await store.refresh()
    assert.equal(store.getSnapshot().summary.needsYou, 2)
    transport.getState = async () => { throw new Error('offline') }
    await assert.doesNotReject(store.refresh())
  })

  it('the shared Fleet store runs on the shared seen store, which is what lets every UI see the same map', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: new FakeStorage() })
    try {
      const shared = getSharedFleetStore()
      assert.equal(shared.seenStore, getSharedSeenStore())
      assert.equal(getSharedFleetStore(), shared)
      shared.markSeen('w1:p1', 2)
      assert.deepEqual(getSharedSeenStore().getSnapshot(), { 'w1:p1': 2 })
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original)
      else delete globalThis.localStorage
    }
  })

  it('exports the hooks the UI uses', () => {
    assert.equal(typeof useFleetStore, 'function')
    assert.equal(typeof useSeenMap, 'function')
  })
})
