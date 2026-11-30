import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { CacheHub, makeCacheKey, estimateBytes } from '../lib/core/cache-hub.js'
import {
  ProcessScheduler,
  RingBuffer,
  DEFAULT_LANES,
  SchedulerBusyError,
  CircuitOpenError,
  SchedulerTimeoutError,
} from '../lib/core/process-scheduler.js'

function createClock(initial = 1_000_000) {
  let current = initial
  return {
    now: () => current,
    advance(ms) {
      current += ms
      return current
    },
    set(ms) {
      current = ms
      return current
    },
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve))

describe('CacheHub & makeCacheKey', () => {
  it('makeCacheKey produces deterministic colon-delimited keys and stable object serialization', () => {
    assert.equal(makeCacheKey('git', 'diff', '/repo/demo', 'working', null), 'git:diff:/repo/demo:working:')
    assert.equal(
      makeCacheKey('telemetry', 'snap', { b: 2, a: 1 }),
      makeCacheKey('telemetry', 'snap', { a: 1, b: 2 }),
    )
    assert.notEqual(
      makeCacheKey('git', 'diff', undefined, 'file.js'),
      makeCacheKey('git', 'diff', 'file.js'),
    )
    assert.equal(estimateBytes('hello'), 5)
    assert.equal(estimateBytes(Buffer.alloc(16)), 16)
    assert.equal(estimateBytes(new Uint8Array(8)), 8)
    assert.equal(estimateBytes(undefined), 0)
    const circular = {}
    circular.self = circular
    assert.equal(estimateBytes(circular), Infinity)
  })

  it('enforces LRU eviction by maxEntries, maxTotalBytes, and maxValueBytes with exact byte accounting', async () => {
    const clock = createClock(10_000)
    const hub = new CacheHub({
      now: clock.now,
      maxEntries: 3,
      maxTotalBytes: 100,
      maxValueBytes: 60,
    })

    // Store 3 entries of 30 bytes each (total = 90 <= 100)
    await hub.get('fs:a', () => 'a'.repeat(30), { ttlMs: 10_000 })
    await hub.get('fs:b', () => 'b'.repeat(30), { ttlMs: 10_000 })
    await hub.get('fs:c', () => 'c'.repeat(30), { ttlMs: 10_000 })

    // Touch 'fs:a' so LRU order becomes [fs:b, fs:c, fs:a]
    const hitA = await hub.get('fs:a', () => { throw new Error('should hit') }, { ttlMs: 10_000 })
    assert.equal(hitA, 'a'.repeat(30))

    // Adding 'git:d' (30B) hits BOTH maxEntries (4 > 3) and maxTotalBytes (120 > 100) -> evicts fs:b
    await hub.get('git:d', () => 'd'.repeat(30), { ttlMs: 10_000 })
    assert.equal(hub.peek('fs:b'), null)
    assert.ok(hub.peek('fs:c'))
    assert.ok(hub.peek('fs:a'))
    assert.ok(hub.peek('git:d'))

    let stats = hub.stats()
    assert.equal(stats.size, 3)
    assert.equal(stats.totalBytes, 90)
    assert.equal(stats.maxTotalBytes, 100)
    assert.equal(stats.evictions, 1)
    assert.equal(stats.byNs.fs.size, 2)
    assert.equal(stats.byNs.fs.bytes, 60)
    assert.equal(stats.byNs.git.size, 1)
    assert.equal(stats.byNs.git.bytes, 30)

    // Adding 'git:e' (55B <= maxValueBytes 60) brings total to 145 -> must evict fs:c (115) and fs:a (85 <= 100)
    // Wait: peek('fs:c'), peek('fs:a'), peek('git:d') touched them in that order, so LRU is [fs:c, fs:a, git:d]
    await hub.get('git:e', () => 'e'.repeat(55), { ttlMs: 10_000 })
    assert.equal(hub.peek('fs:c'), null)
    assert.equal(hub.peek('fs:a'), null)
    assert.ok(hub.peek('git:d'))
    assert.ok(hub.peek('git:e'))

    stats = hub.stats()
    assert.equal(stats.size, 2)
    assert.equal(stats.totalBytes, 85)
    assert.equal(stats.evictions, 3)
    assert.equal(stats.byNs.fs.size, 0)
    assert.equal(stats.byNs.fs.bytes, 0)
    assert.equal(stats.byNs.git.size, 2)
    assert.equal(stats.byNs.git.bytes, 85)

    // Oversized single value (> maxValueBytes 60) returns value but is NOT stored and does NOT evict existing entries
    const huge = await hub.get('fs:huge', () => 'x'.repeat(80), { ttlMs: 10_000 })
    assert.equal(huge.length, 80)
    assert.equal(hub.peek('fs:huge'), null)
    stats = hub.stats()
    assert.equal(stats.size, 2)
    assert.equal(stats.totalBytes, 85)
    assert.equal(stats.evictions, 3)
  })

  it('supports SWR background refresh without double-refreshing or unhandled rejections', async () => {
    const clock = createClock(50_000)
    const hub = new CacheHub({ now: clock.now })
    let calls = 0
    const refreshGate = deferred()

    const v1 = await hub.get('git:status:r1', () => {
      calls++
      return { rev: 1 }
    }, { ttlMs: 2_000, swrMs: 8_000, errorTtlMs: 1_500 })
    assert.deepEqual(v1, { rev: 1 })
    assert.equal(calls, 1)

    // Within fresh TTL
    clock.advance(1_999)
    const v1Fresh = await hub.get('git:status:r1', () => {
      calls++
      return { rev: 99 }
    }, { ttlMs: 2_000, swrMs: 8_000 })
    assert.deepEqual(v1Fresh, { rev: 1 })
    assert.equal(calls, 1)

    // Enter SWR window (age = 2500ms: 2000 <= 2500 < 10000)
    clock.advance(501)
    const staleA = await hub.get('git:status:r1', () => {
      calls++
      return refreshGate.promise
    }, { ttlMs: 2_000, swrMs: 8_000 })
    // Second caller during in-flight SWR refresh also gets stale immediately without spawning another loader
    const staleB = await hub.get('git:status:r1', () => {
      calls++
      return { rev: 999 }
    }, { ttlMs: 2_000, swrMs: 8_000 })

    assert.deepEqual(staleA, { rev: 1 })
    assert.deepEqual(staleB, { rev: 1 })
    assert.equal(calls, 2)

    refreshGate.resolve({ rev: 2 })
    await flushMicrotasks()

    const v2 = await hub.get('git:status:r1', () => {
      calls++
      return { rev: 3 }
    }, { ttlMs: 2_000, swrMs: 8_000 })
    assert.deepEqual(v2, { rev: 2 })
    assert.equal(calls, 2)

    // Background SWR failure should not throw unhandled rejection and should preserve stale value during errorTtlMs
    clock.advance(3_000)
    const staleBeforeFail = await hub.get('git:status:r1', async () => {
      calls++
      throw new Error('transient git error')
    }, { ttlMs: 2_000, swrMs: 8_000, errorTtlMs: 1_500 })
    assert.deepEqual(staleBeforeFail, { rev: 2 })
    await flushMicrotasks()
    assert.equal(calls, 3)

    // Within errorTtlMs cooldown, stale value is still returned without hammering failing loader
    clock.advance(500)
    const staleDuringCooldown = await hub.get('git:status:r1', async () => {
      calls++
      return { rev: 4 }
    }, { ttlMs: 2_000, swrMs: 8_000, errorTtlMs: 1_500 })
    assert.deepEqual(staleDuringCooldown, { rev: 2 })
    assert.equal(calls, 3)

    // Past ttlMs + swrMs -> foreground miss
    clock.advance(10_000)
    const v5 = await hub.get('git:status:r1', () => {
      calls++
      return { rev: 5 }
    }, { ttlMs: 2_000, swrMs: 8_000 })
    assert.deepEqual(v5, { rev: 5 })
    assert.equal(calls, 4)

    const stats = hub.stats()
    assert.equal(stats.hits, 2)
    assert.equal(stats.staleHits, 4)
    assert.equal(stats.misses, 2)
    assert.equal(stats.errors, 1)
    assert.equal(stats.byNs.git.staleHits, 4)
    assert.equal(stats.byNs.git.errors, 1)
  })

  it('coalesces 10 concurrent misses via singleflight into exactly 1 loader invocation', async () => {
    const clock = createClock(100_000)
    const hub = new CacheHub({ now: clock.now })
    let loaderCalls = 0
    const gate = deferred()

    const promises = Array.from({ length: 10 }, () =>
      hub.get('git:diff:/repo/main', async () => {
        loaderCalls++
        return gate.promise
      }, { ttlMs: 3_000, tags: ['repo:/repo'] }),
    )

    assert.equal(hub.stats().inflight, 1)
    gate.resolve({ files: ['a.js'], diff: '+ok' })
    const results = await Promise.all(promises)

    assert.equal(loaderCalls, 1)
    for (const r of results) {
      assert.deepEqual(r, { files: ['a.js'], diff: '+ok' })
    }

    const stats = hub.stats()
    assert.equal(stats.misses, 1)
    assert.equal(stats.coalesced, 9)
    assert.equal(stats.savedLoads, 9)
    assert.equal(stats.hitRate, 0.9)
    assert.equal(stats.inflight, 0)
    assert.equal(stats.byNs.git.misses, 1)
    assert.equal(stats.byNs.git.coalesced, 9)
  })

  it('caches negative errors for errorTtlMs and retries after expiry', async () => {
    const clock = createClock(200_000)
    const hub = new CacheHub({ now: clock.now })
    let calls = 0

    await assert.rejects(
      hub.get('git:status:/not-a-repo', async () => {
        calls++
        throw new Error('not a git repository')
      }, { ttlMs: 2_000, errorTtlMs: 5_000, tags: ['repo:/not-a-repo'] }),
      /not a git repository/,
    )
    assert.equal(calls, 1)
    assert.equal(hub.peek('git:status:/not-a-repo'), null)

    // Within errorTtlMs -> rejects with cached error, zero extra loader calls
    clock.advance(2_000)
    await assert.rejects(
      hub.get('git:status:/not-a-repo', async () => {
        calls++
        return { ok: true }
      }, { ttlMs: 2_000, errorTtlMs: 5_000 }),
      /not a git repository/,
    )
    assert.equal(calls, 1)

    // Advance past errorTtlMs -> retries and succeeds
    clock.advance(3_001)
    const recovered = await hub.get('git:status:/not-a-repo', async () => {
      calls++
      return { ok: true }
    }, { ttlMs: 2_000, errorTtlMs: 5_000 })
    assert.deepEqual(recovered, { ok: true })
    assert.equal(calls, 2)

    const stats = hub.stats()
    assert.equal(stats.errors, 1)
    assert.equal(stats.hits, 1)
    assert.equal(stats.savedLoads, 1)
  })

  it('supports tag, prefix/glob, namespace clear, and in-flight invalidation fencing', async () => {
    const clock = createClock(300_000)
    const hub = new CacheHub({ now: clock.now })

    hub.set('git:status:/repo-a', { dirty: true }, { ttlMs: 10_000, tags: ['repo:/repo-a'] })
    hub.set('git:diff:/repo-a:working', 'diff-a', { ttlMs: 10_000, tags: ['repo:/repo-a'] })
    hub.set('git:status:/repo-b', { dirty: false }, { ttlMs: 10_000, tags: ['repo:/repo-b'] })
    hub.set('fs:preview:/repo-a/readme.md', 'readme', { ttlMs: 10_000, tags: ['repo:/repo-a'] })

    // Tag invalidation removes across namespaces for repo-a only
    assert.equal(hub.invalidate({ tag: 'repo:/repo-a' }), 3)
    assert.equal(hub.has('git:status:/repo-a'), false)
    assert.equal(hub.has('git:diff:/repo-a:working'), false)
    assert.equal(hub.has('fs:preview:/repo-a/readme.md'), false)
    assert.equal(hub.has('git:status:/repo-b'), true)

    // Prefix + glob invalidation
    hub.set('git:diff:/repo-b:main', 'diff-b1', { ttlMs: 10_000 })
    hub.set('git:diff:/repo-b:staged', 'diff-b2', { ttlMs: 10_000 })
    hub.set('fs:preview:/repo-b/index.js', 'code', { ttlMs: 10_000 })
    assert.equal(hub.invalidate('git:diff:*'), 2)
    assert.equal(hub.has('git:status:/repo-b'), true)
    assert.equal(hub.has('fs:preview:/repo-b/index.js'), true)

    // Namespace clear only removes that namespace
    assert.equal(hub.clear('git'), 1)
    assert.equal(hub.has('git:status:/repo-b'), false)
    assert.equal(hub.has('fs:preview:/repo-b/index.js'), true)
    assert.equal(hub.stats().byNs.git.size, 0)
    assert.equal(hub.stats().byNs.git.bytes, 0)
    assert.equal(hub.stats().byNs.fs.size, 1)

    // Full clear
    assert.equal(hub.clear(), 1)
    assert.equal(hub.stats().size, 0)
    assert.equal(hub.stats().totalBytes, 0)

    // In-flight fence: invalidating while a loader is pending prevents stale data from being stored
    const staleGate = deferred()
    let calls = 0
    const p1 = hub.get('git:status:/repo-c', () => {
      calls++
      return staleGate.promise
    }, { ttlMs: 10_000, tags: ['repo:/repo-c'] })

    hub.invalidate({ tag: 'repo:/repo-c' })
    const p2 = hub.get('git:status:/repo-c', () => {
      calls++
      return { fresh: true }
    }, { ttlMs: 10_000, tags: ['repo:/repo-c'] })

    assert.deepEqual(await p2, { fresh: true })
    staleGate.resolve({ fresh: false })
    assert.deepEqual(await p1, { fresh: false })
    assert.equal(calls, 2)
    // Cache must hold the post-invalidation value, NOT the stale in-flight resolution
    assert.deepEqual(hub.peek('git:status:/repo-c')?.value, { fresh: true })
  })

  it('caches falsy values, coalesces concurrent failures, and supports force bypass', async () => {
    const clock = createClock(400_000)
    const hub = new CacheHub({ now: clock.now })
    let calls = 0

    for (const [k, val] of [['f:zero', 0], ['f:false', false], ['f:empty', ''], ['f:null', null]]) {
      const first = await hub.get(k, () => { calls++; return val }, { ttlMs: 5_000 })
      const second = await hub.get(k, () => { calls++; return 'unexpected' }, { ttlMs: 5_000 })
      assert.strictEqual(first, val)
      assert.strictEqual(second, val)
    }
    assert.equal(calls, 4)

    // force: true bypasses fresh entry and updates cache
    const forced = await hub.get('f:zero', () => { calls++; return 42 }, { ttlMs: 5_000, force: true })
    assert.equal(forced, 42)
    assert.equal(hub.peek('f:zero')?.value, 42)
    assert.equal(calls, 5)

    // Concurrent failures coalesce into 1 loader call
    const failGate = deferred()
    let failCalls = 0
    const batch = Array.from({ length: 5 }, () =>
      hub.get('probe:host-x', () => {
        failCalls++
        return failGate.promise
      }, { ttlMs: 5_000, errorTtlMs: 2_000 }),
    )
    failGate.reject(new Error('unreachable'))
    const settled = await Promise.allSettled(batch)
    assert.equal(failCalls, 1)
    assert.equal(settled.every((r) => r.status === 'rejected' && /unreachable/.test(r.reason.message)), true)
  })
})

describe('RingBuffer', () => {
  it('computes exact nearest-rank P50/P90/P99 and wraps cleanly at capacity', () => {
    const empty = new RingBuffer(128)
    assert.equal(empty.size, 0)
    assert.equal(empty.percentile(50), 0)
    assert.equal(empty.percentile(90), 0)
    assert.equal(empty.percentile(99), 0)

    const rb = new RingBuffer(128)
    for (let i = 1; i <= 100; i++) rb.push(i)
    rb.push(Number.NaN)
    rb.push(Number.POSITIVE_INFINITY)
    assert.equal(rb.size, 100)
    assert.equal(rb.percentile(50), 50)
    assert.equal(rb.percentile(90), 90)
    assert.equal(rb.percentile(99), 99)

    // Wrap-around on small capacity
    const small = new RingBuffer(4)
    for (const v of [10, 20, 30, 40, 50, 60]) small.push(v)
    assert.equal(small.size, 4)
    assert.deepEqual(small.toArray(), [30, 40, 50, 60])
    assert.equal(small.percentile(50), 40)
    assert.equal(small.percentile(90), 60)
    assert.equal(small.percentile(99), 60)

    small.clear()
    assert.equal(small.size, 0)
    assert.deepEqual(small.toArray(), [])
  })
})

describe('ProcessScheduler', () => {
  it('exposes default bulkhead lanes, isolates lanes, and rejects queue overflow', async () => {
    const scheduler = new ProcessScheduler({
      lanes: {
        'git-read': { maxConcurrency: 2, maxQueue: 1 },
      },
    })

    const initial = scheduler.stats()
    assert.equal(initial.lanes['git-read'].maxConcurrency, 2)
    assert.equal(initial.lanes['git-read'].maxQueue, 1)
    assert.equal(initial.lanes['git-write'].maxConcurrency, DEFAULT_LANES['git-write'].maxConcurrency)
    assert.equal(initial.lanes['git-write'].maxQueue, DEFAULT_LANES['git-write'].maxQueue)
    assert.equal(initial.lanes['fs-io'].maxConcurrency, DEFAULT_LANES['fs-io'].maxConcurrency)
    assert.equal(initial.lanes['probe'].maxConcurrency, DEFAULT_LANES['probe'].maxConcurrency)

    const g1 = deferred()
    const g2 = deferred()
    const g3 = deferred()
    let activeNow = 0
    let peakActive = 0

    const runGated = (gate) =>
      scheduler.schedule('git-read', async () => {
        activeNow++
        peakActive = Math.max(peakActive, activeNow)
        try {
          return await gate.promise
        } finally {
          activeNow--
        }
      })

    const p1 = runGated(g1)
    const p2 = runGated(g2)
    const p3 = runGated(g3) // queued (1 / 1)

    assert.equal(scheduler.stats().lanes['git-read'].active, 2)
    assert.equal(scheduler.stats().lanes['git-read'].queued, 1)

    // 4th exceeds maxQueue -> SchedulerBusyError
    await assert.rejects(
      scheduler.schedule('git-read', () => 'overflow'),
      (err) => err instanceof SchedulerBusyError && err.status === 503 && err.lane === 'git-read',
    )
    assert.equal(scheduler.stats().lanes['git-read'].rejected, 1)

    // Independent lane ('fs-io') is completely unaffected by saturated 'git-read'
    const fsResult = await scheduler.schedule('fs-io', () => 'fast-preview')
    assert.equal(fsResult, 'fast-preview')

    g1.resolve('r1')
    g2.resolve('r2')
    g3.resolve('r3')
    assert.deepEqual(await Promise.all([p1, p2, p3]), ['r1', 'r2', 'r3'])
    assert.equal(peakActive, 2)
    assert.equal(scheduler.stats().lanes['git-read'].completed, 3)
  })

  it('dequeues interactive priority=0 ahead of background priority=1 while keeping FIFO within priority', async () => {
    const scheduler = new ProcessScheduler({
      lanes: { 'git-read': { maxConcurrency: 1, maxQueue: 10 } },
    })

    const blocker = deferred()
    const order = []

    const p0 = scheduler.schedule('git-read', async () => {
      order.push('blocker')
      await blocker.promise
    })

    const bg1 = scheduler.schedule('git-read', () => order.push('bg-1'), { priority: 1 })
    const bg2 = scheduler.schedule('git-read', () => order.push('bg-2'), { priority: 1 })
    const fg1 = scheduler.schedule('git-read', () => order.push('fg-1'), { priority: 0 })
    const fg2 = scheduler.schedule('git-read', () => order.push('fg-2'), { priority: 0 })

    blocker.resolve()
    await Promise.all([p0, bg1, bg2, fg1, fg2])

    assert.deepEqual(order, ['blocker', 'fg-1', 'fg-2', 'bg-1', 'bg-2'])
  })

  it('serializes same mutexKey while running distinct mutexKeys concurrently without head-of-line blocking', async () => {
    const scheduler = new ProcessScheduler({
      lanes: { 'git-write': { maxConcurrency: 2, maxQueue: 8 } },
    })

    const repoA1Gate = deferred()
    const repoB1Gate = deferred()
    const events = []
    let repoAActive = 0
    let repoAMaxActive = 0

    const pA1 = scheduler.schedule('git-write', async () => {
      repoAActive++
      repoAMaxActive = Math.max(repoAMaxActive, repoAActive)
      events.push('A1:start')
      await repoA1Gate.promise
      events.push('A1:end')
      repoAActive--
      return 'A1'
    }, { mutexKey: 'repo:/alpha', priority: 0 })

    // Second write to same repo MUST wait
    const pA2 = scheduler.schedule('git-write', async () => {
      repoAActive++
      repoAMaxActive = Math.max(repoAMaxActive, repoAActive)
      events.push('A2:start')
      events.push('A2:end')
      repoAActive--
      return 'A2'
    }, { mutexKey: 'repo:/alpha', priority: 0 })

    // Write to different repo MUST run concurrently right now despite lower priority and A2 queued
    const pB1 = scheduler.schedule('git-write', async () => {
      events.push('B1:start')
      await repoB1Gate.promise
      events.push('B1:end')
      return 'B1'
    }, { mutexKey: 'repo:/beta', priority: 1 })

    await flushMicrotasks()
    assert.deepEqual(events, ['A1:start', 'B1:start'])
    assert.equal(scheduler.stats().lanes['git-write'].active, 2)
    assert.equal(scheduler.stats().lanes['git-write'].queued, 1)

    repoB1Gate.resolve()
    await pB1
    // A2 still cannot start because A1 still holds repo:/alpha
    assert.deepEqual(events, ['A1:start', 'B1:start', 'B1:end'])

    repoA1Gate.resolve()
    assert.deepEqual(await Promise.all([pA1, pA2]), ['A1', 'A2'])
    assert.equal(repoAMaxActive, 1)
    assert.deepEqual(events, ['A1:start', 'B1:start', 'B1:end', 'A1:end', 'A2:start', 'A2:end'])
  })

  it('supports AbortSignal for pre-aborted, queued cancellation, and running signal forwarding', async () => {
    const scheduler = new ProcessScheduler({
      lanes: { 'git-read': { maxConcurrency: 1, maxQueue: 4 } },
    })

    // 1. Pre-aborted signal
    const preCtrl = new AbortController()
    preCtrl.abort('already-gone')
    let preRan = false
    await assert.rejects(
      scheduler.schedule('git-read', () => { preRan = true }, { signal: preCtrl.signal }),
      (err) => err.name === 'AbortError',
    )
    assert.equal(preRan, false)

    // 2. Running task + queued task cancellation
    const runCtrl = new AbortController()
    const queueCtrl = new AbortController()
    let receivedSignal = null
    let runningSawAbort = false
    let queuedRan = false

    const pRunning = scheduler.schedule('git-read', (signal) => {
      receivedSignal = signal
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
          runningSawAbort = true
          reject(signal.reason)
        }, { once: true })
      })
    }, { signal: runCtrl.signal, circuitKey: 'repo:/cancel-test' })

    const pQueued = scheduler.schedule('git-read', () => {
      queuedRan = true
      return 'never'
    }, { signal: queueCtrl.signal })

    assert.equal(scheduler.stats().lanes['git-read'].active, 1)
    assert.equal(scheduler.stats().lanes['git-read'].queued, 1)

    // Abort queued task: immediately removed from queue with AbortError
    queueCtrl.abort('pane-switched')
    await assert.rejects(pQueued, (err) => err.name === 'AbortError')
    assert.equal(queuedRan, false)
    assert.equal(scheduler.stats().lanes['git-read'].queued, 0)

    // Abort running task: forwards signal to fn(signal), does NOT count as circuit failure
    runCtrl.abort('user-cancelled')
    await assert.rejects(pRunning, (err) => err.name === 'AbortError')
    assert.ok(receivedSignal)
    assert.equal(receivedSignal.aborted, true)
    assert.equal(runningSawAbort, true)

    const stats = scheduler.stats()
    assert.equal(stats.lanes['git-read'].aborted, 3)
    assert.equal(stats.lanes['git-read'].failed, 0)
    assert.equal(scheduler.getCircuitState('repo:/cancel-test').failures, 0)
    assert.equal(scheduler.getCircuitState('repo:/cancel-test').state, 'closed')
  })

  it('implements per-key circuit breaker with 15s -> 30s -> 60s exponential backoff, half-open probe, and reset on success', async () => {
    const clock = createClock(1_000_000)
    const scheduler = new ProcessScheduler({
      now: clock.now,
      failureThreshold: 3,
      cooldownsMs: [15_000, 30_000, 60_000],
    })
    const key = 'repo:/slow-disk'
    let attempts = 0

    // Non-consecutive failures reset on success (2 fails + 1 ok + 2 fails stays closed)
    for (let i = 0; i < 2; i++) {
      await assert.rejects(
        scheduler.schedule('git-read', () => { attempts++; throw new Error('timeout') }, { circuitKey: key }),
      )
    }
    await scheduler.schedule('git-read', () => { attempts++; return 'ok' }, { circuitKey: key })
    assert.equal(scheduler.getCircuitState(key).failures, 0)
    assert.equal(scheduler.getCircuitState(key).state, 'closed')

    // 3 consecutive failures trip circuit -> open for 15_000ms
    for (let i = 0; i < 3; i++) {
      await assert.rejects(
        scheduler.schedule('git-read', () => { attempts++; throw new Error(`fail-${i + 1}`) }, { circuitKey: key }),
      )
    }
    assert.equal(attempts, 6)

    let state = scheduler.getCircuitState(key)
    assert.equal(state.state, 'open')
    assert.equal(state.openCount, 1)
    assert.equal(state.retryAfterMs, 15_000)
    assert.equal(scheduler.stats().openCircuits.length, 1)
    assert.equal(scheduler.stats().openCircuits[0].key, key)

    // Calls during cooldown reject immediately with CircuitOpenError without invoking fn
    clock.advance(14_999)
    await assert.rejects(
      scheduler.schedule('git-read', () => { attempts++; return 'blocked' }, { circuitKey: key }),
      (err) => err instanceof CircuitOpenError && err.circuitKey === key && err.retryAfterMs === 1,
    )
    assert.equal(attempts, 6)

    // Independent circuitKey still runs freely
    const healthy = await scheduler.schedule('git-read', () => 'healthy', { circuitKey: 'repo:/healthy' })
    assert.equal(healthy, 'healthy')

    // Reach 15s -> half-open probe; concurrent second call rejected while probe is in flight
    clock.advance(1)
    assert.equal(scheduler.getCircuitState(key).state, 'half-open')
    const probeGate = deferred()
    const probe1 = scheduler.schedule('git-read', async () => {
      attempts++
      return probeGate.promise
    }, { circuitKey: key })

    await assert.rejects(
      scheduler.schedule('git-read', () => { attempts++; return 'concurrent' }, { circuitKey: key }),
      CircuitOpenError,
    )
    assert.equal(attempts, 7)

    // Probe 1 fails -> re-opens with 30s cooldown
    probeGate.reject(new Error('still-broken'))
    await assert.rejects(probe1, /still-broken/)
    state = scheduler.getCircuitState(key)
    assert.equal(state.state, 'open')
    assert.equal(state.openCount, 2)
    assert.equal(state.retryAfterMs, 30_000)

    // Advance 30s -> Probe 2 fails -> re-opens with 60s cooldown
    clock.advance(30_000)
    await assert.rejects(
      scheduler.schedule('git-read', () => { attempts++; throw new Error('still-broken-2') }, { circuitKey: key }),
      /still-broken-2/,
    )
    state = scheduler.getCircuitState(key)
    assert.equal(state.state, 'open')
    assert.equal(state.openCount, 3)
    assert.equal(state.retryAfterMs, 60_000)

    // Advance 60s -> Probe 3 fails -> stays capped at 60s cooldown
    clock.advance(60_000)
    await assert.rejects(
      scheduler.schedule('git-read', () => { attempts++; throw new Error('still-broken-3') }, { circuitKey: key }),
      /still-broken-3/,
    )
    assert.equal(scheduler.getCircuitState(key).retryAfterMs, 60_000)

    // Advance 60s -> Probe 4 succeeds -> resets completely to closed
    clock.advance(60_000)
    const recovered = await scheduler.schedule('git-read', () => { attempts++; return 'recovered' }, { circuitKey: key })
    assert.equal(recovered, 'recovered')
    state = scheduler.getCircuitState(key)
    assert.equal(state.state, 'closed')
    assert.equal(state.failures, 0)
    assert.equal(state.openCount, 0)
    assert.deepEqual(scheduler.stats().openCircuits, [])
  })

  it('enforces timeoutMs and isFailure predicate toward failed stats and circuit breaker', async () => {
    const clock = createClock(500_000)
    const scheduler = new ProcessScheduler({ now: clock.now, failureThreshold: 2 })

    let sawAbortOnTimeout = false
    await assert.rejects(
      scheduler.schedule('probe', (signal) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
          sawAbortOnTimeout = true
          reject(signal.reason)
        }, { once: true })
      }), { timeoutMs: 15, circuitKey: 'host:slow' }),
      (err) => err instanceof SchedulerTimeoutError && err.status === 504,
    )
    assert.equal(sawAbortOnTimeout, true)
    assert.equal(scheduler.getCircuitState('host:slow').failures, 1)

    // Second failure via isFailure predicate (e.g. runProcess-style { timedOut: true }) opens circuit
    const res = await scheduler.schedule(
      'probe',
      () => ({ ok: false, timedOut: true }),
      { circuitKey: 'host:slow', isFailure: (r) => Boolean(r?.timedOut) },
    )
    assert.equal(res.timedOut, true)
    assert.equal(scheduler.getCircuitState('host:slow').state, 'open')
    assert.equal(scheduler.stats().lanes.probe.failed, 2)
  })

  it('records deterministic wait and run P50/P90/P99 latency percentiles via injected clock', async () => {
    const clock = createClock(10_000)
    const scheduler = new ProcessScheduler({
      now: clock.now,
      lanes: { 'fs-io': { maxConcurrency: 1, maxQueue: 32 } },
      ringBufferSize: 128,
    })

    // Run 10 queued-then-executed tasks with exact controlled wait & run durations
    const gates = Array.from({ length: 10 }, () => deferred())
    const tasks = gates.map((gate, idx) =>
      scheduler.schedule('fs-io', async () => {
        // Each task takes (idx + 1) * 10 ms to run
        clock.advance((idx + 1) * 10)
        return gate.promise
      }),
    )

    // Resolve tasks sequentially so task i starts after tasks 0..i-1 finished
    // Task 0: wait = 0, run = 10
    // Task 1: wait = 10, run = 20
    // Task 2: wait = 30, run = 30
    // Task 3: wait = 60, run = 40
    // Task 4: wait = 100, run = 50
    // Task 5: wait = 150, run = 60
    // Task 6: wait = 210, run = 70
    // Task 7: wait = 280, run = 80
    // Task 8: wait = 360, run = 90
    // Task 9: wait = 450, run = 100
    for (let i = 0; i < gates.length; i++) {
      gates[i].resolve(i)
      await tasks[i]
    }

    const laneStats = scheduler.stats().lanes['fs-io']
    assert.equal(laneStats.completed, 10)
    assert.equal(laneStats.active, 0)
    assert.equal(laneStats.queued, 0)
    // Run durations: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] -> P50=50, P90=90, P99=100
    assert.equal(laneStats.runP50Ms, 50)
    assert.equal(laneStats.runP90Ms, 90)
    assert.equal(laneStats.runP99Ms, 100)
    // Wait durations: [0, 10, 30, 60, 100, 150, 210, 280, 360, 450] -> P50=100, P90=360, P99=450
    assert.equal(laneStats.waitP50Ms, 100)
    assert.equal(laneStats.waitP90Ms, 360)
    assert.equal(laneStats.waitP99Ms, 450)
  })

  it('rolls back half-open circuit probe when aborted in queue and validates lane arguments', async () => {
    const clock = createClock(800_000)
    const scheduler = new ProcessScheduler({
      now: clock.now,
      lanes: { 'git-read': { maxConcurrency: 1, maxQueue: 4 } },
      failureThreshold: 1,
      cooldownsMs: [15_000, 30_000, 60_000],
    })

    await assert.rejects(scheduler.schedule('unknown-lane', () => 1), RangeError)
    await assert.rejects(scheduler.schedule('git-read', null), TypeError)

    // Trip circuit on single failure (sync throw)
    await assert.rejects(
      scheduler.schedule('git-read', () => { throw new Error('disk-io-err') }, { circuitKey: 'repo:/flaky' }),
      /disk-io-err/,
    )
    assert.equal(scheduler.getCircuitState('repo:/flaky').state, 'open')

    // Occupy the single slot with an unrelated task, then advance clock past cooldown
    const hold = deferred()
    const pHold = scheduler.schedule('git-read', () => hold.promise)
    clock.advance(15_000)

    // Enqueue a half-open probe, then abort it while still queued -> must release half-open lock
    const ctrl = new AbortController()
    const pAbortedProbe = scheduler.schedule('git-read', () => 'never', {
      circuitKey: 'repo:/flaky',
      signal: ctrl.signal,
    })
    ctrl.abort('cancelled-in-queue')
    await assert.rejects(pAbortedProbe, (err) => err.name === 'AbortError')

    // Release hold and verify next caller can probe and close the circuit
    hold.resolve('done')
    await pHold
    const recovered = await scheduler.schedule('git-read', () => 'ok', { circuitKey: 'repo:/flaky' })
    assert.equal(recovered, 'ok')
    assert.equal(scheduler.getCircuitState('repo:/flaky').state, 'closed')
  })
})
