import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ClientRequestCache, cacheResponse, makeClientCacheKey } from '../src/sdk/cache.js'
import { HttpAdapter } from '../src/sdk/adapters/http.js'
import { createFleetApiClient } from '../src/sdk/fleet-api-client.js'
import { createDiagnosticsDomain } from '../src/sdk/domains/diagnostics.js'
import { EntityStore } from '../src/state/entity-store.js'
import {
  createAdaptiveIntervalController,
  selectCapabilities,
  selectCounts,
  selectPane,
  selectPaneIds,
  selectPlanet,
  selectPlanets,
  selectWorkspace,
  useAdaptiveInterval,
  useAttentionSummary,
  usePaneEntity,
  usePaneIds,
  useWorkspaceEntity,
} from '../src/state/selectors.js'

const ROOT = path.resolve(new URL('..', import.meta.url).pathname)

function createMockDocument(initialState = 'visible') {
  const listeners = new Map()
  return {
    visibilityState: initialState,
    hidden: initialState === 'hidden',
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0
    },
    setVisibility(nextState) {
      this.visibilityState = nextState
      this.hidden = nextState === 'hidden'
      for (const fn of [...(listeners.get('visibilitychange') ?? [])]) {
        fn({ type: 'visibilitychange' })
      }
    },
  }
}

function createFakeTimers() {
  let nextId = 1
  const timers = new Map()
  return {
    setIntervalFn(fn, ms) {
      const id = nextId++
      timers.set(id, { fn, ms })
      return id
    },
    clearIntervalFn(id) {
      timers.delete(id)
    },
    activeCount() {
      return timers.size
    },
    tickAll() {
      for (const entry of [...timers.values()]) {
        entry.fn()
      }
    },
  }
}

describe('ClientRequestCache (L0 LRU + SWR + Singleflight + ETag/304 + Scope Abort)', () => {
  it('serves L0 hits within TTL and enforces LRU maxEntries eviction', async () => {
    let clock = 1000
    const cache = new ClientRequestCache({ now: () => clock, maxEntries: 2 })
    let calls = 0

    const a1 = await cache.get('k:a', () => { calls++; return { ok: true, id: 'a' } }, { ttlMs: 5000 })
    const a2 = await cache.get('k:a', () => { calls++; return { ok: true, id: 'a2' } }, { ttlMs: 5000 })
    assert.deepEqual(a1, { ok: true, id: 'a' })
    assert.deepEqual(a2, a1)
    assert.equal(calls, 1)

    await cache.get('k:b', () => { calls++; return { ok: true, id: 'b' } }, { ttlMs: 5000 })
    // Touch k:a so k:b becomes LRU
    await cache.get('k:a', () => { calls++; return { ok: true, id: 'a3' } }, { ttlMs: 5000 })
    await cache.get('k:c', () => { calls++; return { ok: true, id: 'c' } }, { ttlMs: 5000 })

    assert.ok(cache.peek('k:a'))
    assert.equal(cache.peek('k:b'), null, 'LRU entry k:b should be evicted')
    assert.ok(cache.peek('k:c'))
    const stats = cache.stats()
    assert.equal(stats.hits, 2)
    assert.equal(stats.misses, 3)
  })

  it('serves stale value immediately under SWR and refreshes in the background', async () => {
    let clock = 1000
    const cache = new ClientRequestCache({ now: () => clock })
    let version = 0
    let resolveBg
    const bgPromise = new Promise((resolve) => { resolveBg = resolve })

    const first = await cache.get(
      'telemetry:overview',
      () => ({ ok: true, v: ++version }),
      { ttlMs: 1000, swrMs: 4000 },
    )
    assert.equal(first.v, 1)

    // Move into SWR window [1000, 5000)
    clock += 1500
    const stale = await cache.get(
      'telemetry:overview',
      async () => {
        await bgPromise
        return { ok: true, v: ++version }
      },
      { ttlMs: 1000, swrMs: 4000 },
    )
    assert.equal(stale.v, 1, 'SWR returns stale cached payload immediately')
    assert.equal(cache.stats().staleHits, 1)

    // Complete background revalidation
    resolveBg()
    await new Promise((r) => setTimeout(r, 15))
    const refreshed = await cache.get(
      'telemetry:overview',
      () => ({ ok: true, v: 999 }),
      { ttlMs: 1000, swrMs: 4000 },
    )
    assert.equal(refreshed.v, 2, 'subsequent read gets revalidated payload from L0')
    assert.equal(cache.stats().hits, 1)
  })

  it('coalesces concurrent misses via singleflight so loader runs once', async () => {
    const cache = new ClientRequestCache()
    let loaderRuns = 0
    let release
    const gate = new Promise((resolve) => { release = resolve })

    const loader = async () => {
      loaderRuns += 1
      await gate
      return { ok: true, payload: 'shared' }
    }

    const promises = Array.from({ length: 8 }, () => cache.get('git:diff:p1', loader, { ttlMs: 3000 }))
    release()
    const results = await Promise.all(promises)

    assert.equal(loaderRuns, 1)
    assert.equal(results.length, 8)
    for (const res of results) assert.deepEqual(res, { ok: true, payload: 'shared' })
    const stats = cache.stats()
    assert.equal(stats.misses, 1)
    assert.equal(stats.coalesced, 7)
  })

  it('stores ETag and reuses cached JSON on 304 Not Modified after TTL expiry', async () => {
    let clock = 10_000
    const cache = new ClientRequestCache({ now: () => clock })
    const receivedEtags = []

    const v1 = await cache.get(
      'telemetry:perf',
      ({ etag }) => {
        receivedEtags.push(etag)
        return cacheResponse({ ok: true, section: 'perf', samples: [1, 2, 3] }, { etag: 'W/"perf-v1"' })
      },
      { ttlMs: 1000, swrMs: 0 },
    )
    assert.deepEqual(v1, { ok: true, section: 'perf', samples: [1, 2, 3] })
    assert.equal(cache.getEtag('telemetry:perf'), 'W/"perf-v1"')
    assert.deepEqual(receivedEtags, [null])

    // Advance beyond TTL so a conditional revalidation is issued with stored ETag
    clock += 2500
    const v2 = await cache.get(
      'telemetry:perf',
      ({ etag, cachedValue }) => {
        receivedEtags.push(etag)
        assert.deepEqual(cachedValue, v1)
        return cacheResponse(undefined, { etag: 'W/"perf-v1"', notModified: true })
      },
      { ttlMs: 1000, swrMs: 0 },
    )
    assert.deepEqual(v2, v1, '304 must return cached JSON payload')
    assert.deepEqual(receivedEtags, [null, 'W/"perf-v1"'])
    assert.equal(cache.stats().notModified304, 1)

    // Subsequent call within refreshed TTL is a direct L0 hit
    const v3 = await cache.get('telemetry:perf', () => { throw new Error('should not hit network') }, { ttlMs: 1000 })
    assert.deepEqual(v3, v1)
    assert.equal(cache.stats().hits, 1)
  })

  it('aborts in-flight requests by scope via cancelScope without affecting other scopes', async () => {
    const cache = new ClientRequestCache()
    const signals = {}

    const paneA = cache.get(
      'git:diff:paneA',
      ({ signal }) => new Promise((resolve, reject) => {
        signals.paneA = signal
        signal.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
      }),
      { scope: 'pane:A', ttlMs: 3000 },
    )

    let resolveB
    const paneB = cache.get(
      'git:diff:paneB',
      ({ signal }) => new Promise((resolve) => {
        signals.paneB = signal
        resolveB = resolve
      }),
      { scope: 'pane:B', ttlMs: 3000 },
    )

    // Wait a microtask so loaders start
    await Promise.resolve()
    const cancelled = cache.cancelScope('pane:A')
    assert.equal(cancelled, 1)
    assert.equal(signals.paneA.aborted, true)
    assert.equal(signals.paneB.aborted, false)

    await assert.rejects(paneA, (err) => err?.name === 'AbortError')
    resolveB({ ok: true, diff: 'clean' })
    assert.deepEqual(await paneB, { ok: true, diff: 'clean' })
    assert.equal(cache.stats().aborted, 1)
  })

  it('fences invalidated in-flight requests so stale payloads do not repopulate cache', async () => {
    const cache = new ClientRequestCache()
    let release
    const slow = cache.get(
      'git:diff:p1',
      () => new Promise((resolve) => { release = resolve }),
      { ttlMs: 5000, tags: ['pane:p1'] },
    )
    await Promise.resolve()
    cache.invalidate({ tag: 'pane:p1' })
    release({ ok: true, stale: true })
    await slow
    assert.equal(cache.peek('git:diff:p1'), null)
  })

  it('builds deterministic cache keys via makeClientCacheKey', () => {
    assert.equal(makeClientCacheKey('git', 'diff', 'w1:p1', null, 1), 'git:diff:w1:p1::1')
  })
})

describe('HttpAdapter + FleetApiClient caching, ETag 304, diagnostics & invalidation', () => {
  it('routes getTelemetry({ section }) with If-None-Match / 304 reuse and exposes diagnostics domain', async () => {
    let clock = 1000
    const cache = new ClientRequestCache({ now: () => clock })
    const requests = []
    const fetchImpl = async (url, init = {}) => {
      requests.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body })
      if (url.includes('/telemetry?section=perf')) {
        if (init.headers?.['if-none-match'] === 'W/"tel-1"') {
          return {
            status: 304,
            headers: new Headers({ etag: 'W/"tel-1"' }),
            json: async () => { throw new Error('304 has no body') },
          }
        }
        return {
          status: 200,
          headers: new Headers({ etag: 'W/"tel-1"' }),
          json: async () => ({ ok: true, section: 'perf', cacheStats: { hits: 42 } }),
        }
      }
      if (url.endsWith('/diagnostics')) {
        return {
          status: 200,
          headers: new Headers({ etag: 'W/"diag-1"' }),
          json: async () => ({ ok: true, uptimeSec: 120, cacheStats: { hits: 42 } }),
        }
      }
      if (url.endsWith('/diagnostics/cache-clear')) {
        return {
          status: 200,
          headers: new Headers(),
          json: async () => ({ ok: true, cleared: true }),
        }
      }
      return { status: 200, headers: new Headers(), json: async () => ({ ok: true }) }
    }

    const adapter = new HttpAdapter({ baseUrl: '/plugin/fleet', fetchImpl, cache })
    const client = createFleetApiClient({ adapter })

    assert.equal(typeof client.diagnostics.getDiagnostics, 'function')
    assert.equal(typeof client.diagnostics.clearCache, 'function')
    assert.deepEqual(Object.keys(createDiagnosticsDomain(adapter)).sort(), ['clearCache', 'getDiagnostics'])

    // 1. First telemetry?section=perf call -> miss + stores ETag
    const t1 = await client.telemetry.getTelemetry({ section: 'perf' })
    assert.equal(t1.ok, true)
    assert.equal(t1.section, 'perf')
    assert.equal(requests.at(-1).url, '/plugin/fleet/telemetry?section=perf')

    // 2. Within TTL -> L0 hit (zero network calls)
    const t2 = await client.telemetry.getTelemetry({ section: 'perf' })
    assert.deepEqual(t2, t1)
    assert.equal(requests.length, 1)

    // 3. Past TTL + SWR -> conditional request with If-None-Match -> 304 returns cached JSON
    clock += 20_000
    const t3 = await client.telemetry.getTelemetry({ section: 'perf' })
    assert.deepEqual(t3, t1)
    assert.equal(requests.length, 2)
    assert.equal(requests[1].headers['if-none-match'], 'W/"tel-1"')
    assert.equal(adapter.getCacheStats().notModified304, 1)

    // 4. Diagnostics GET + cache-clear POST
    const d1 = await client.diagnostics.getDiagnostics()
    assert.equal(d1.ok, true)
    assert.equal(d1.uptimeSec, 120)
    assert.equal(requests.at(-1).url, '/plugin/fleet/diagnostics')

    const cleared = await client.diagnostics.clearCache('git')
    assert.equal(cleared.ok, true)
    assert.equal(requests.at(-1).url, '/plugin/fleet/diagnostics/cache-clear')
    assert.equal(requests.at(-1).method, 'POST')
    assert.deepEqual(JSON.parse(requests.at(-1).body), { namespace: 'git' })
  })

  it('caches read-only git/frames/screen/preview calls, coalesces concurrent reads, and invalidates on mutations', async () => {
    const cache = new ClientRequestCache()
    let diffCalls = 0
    let framesCalls = 0
    let screenCalls = 0
    let previewCalls = 0

    const fetchImpl = async (url, init = {}) => {
      if (url.includes('/git?')) {
        diffCalls += 1
        return { status: 200, json: async () => ({ ok: true, diffVersion: diffCalls }) }
      }
      if (url.includes('/frames?')) {
        framesCalls += 1
        return { status: 200, json: async () => ({ ok: true, framesVersion: framesCalls, frames: [] }) }
      }
      if (url.includes('/screen?')) {
        screenCalls += 1
        return { status: 200, json: async () => ({ ok: true, screenVersion: screenCalls, text: 'ok' }) }
      }
      if (url.includes('/file/preview?')) {
        previewCalls += 1
        return { status: 200, json: async () => ({ ok: true, previewVersion: previewCalls, content: 'abc' }) }
      }
      if (url.includes('/git/action') || url.includes('/act')) {
        return { status: 200, json: async () => ({ ok: true, method: init.method }) }
      }
      return { status: 200, json: async () => ({ ok: true }) }
    }

    const adapter = new HttpAdapter({ baseUrl: '/plugin/fleet', fetchImpl, cache })

    // Coalesce 4 concurrent git diff calls
    const diffs = await Promise.all([
      adapter.getGitDiff('w1:p1'),
      adapter.getGitDiff('w1:p1'),
      adapter.getGitDiff('w1:p1'),
      adapter.getGitDiff('w1:p1'),
    ])
    assert.equal(diffCalls, 1)
    assert.equal(diffs[0].diffVersion, 1)

    // Frames, screen, and preview hit cache on immediate second read
    await adapter.getFrames('w1:p1')
    await adapter.getFrames('w1:p1')
    assert.equal(framesCalls, 1)

    await adapter.getScreen('w1:p1')
    await adapter.getScreen('w1:p1')
    assert.equal(screenCalls, 1)

    await adapter.getFilePreview('w1:p1', 'src/index.js')
    await adapter.getFilePreview('w1:p1', 'src/index.js')
    assert.equal(previewCalls, 1)

    // Mutating gitAction invalidates git & preview caches
    await adapter.gitAction('w1:p1', { action: 'stage', file: 'src/index.js' })
    const diffAfter = await adapter.getGitDiff('w1:p1')
    const previewAfter = await adapter.getFilePreview('w1:p1', 'src/index.js')
    assert.equal(diffAfter.diffVersion, 2)
    assert.equal(previewAfter.previewVersion, 2)

    // Mutating act invalidates pane frames & screen caches
    await adapter.act({ verb: 'prompt', pane: 'w1:p1', text: 'hello' })
    const framesAfter = await adapter.getFrames('w1:p1')
    const screenAfter = await adapter.getScreen('w1:p1')
    assert.equal(framesAfter.framesVersion, 2)
    assert.equal(screenAfter.screenVersion, 2)
  })

  it('aborts in-flight HttpAdapter read cleanly via cancelScope', async () => {
    const fetchImpl = (_url, init = {}) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const err = new Error('Aborted')
        err.name = 'AbortError'
        reject(err)
      })
    })
    const adapter = new HttpAdapter({ baseUrl: '/plugin/fleet', fetchImpl })
    const req = adapter.getGitDiff('w1:p9')
    await Promise.resolve()
    assert.equal(adapter.cancelScope('pane:w1:p9'), 1)
    const res = await req
    assert.equal(res.ok, false)
    assert.equal(res.aborted, true)
    assert.equal(adapter.getCacheStats().aborted, 1)
  })
})

describe('State selectors & useAdaptiveInterval visibility gating', () => {
  it('exports fine-grained hooks and preserves legacy selector functions', () => {
    for (const fn of [
      selectPane,
      selectPaneIds,
      selectCounts,
      selectPlanets,
      selectPlanet,
      selectCapabilities,
      selectWorkspace,
      usePaneEntity,
      usePaneIds,
      useAttentionSummary,
      useWorkspaceEntity,
      useAdaptiveInterval,
      createAdaptiveIntervalController,
    ]) {
      assert.equal(typeof fn, 'function')
    }

    const store = new EntityStore({
      revision: 1,
      panes: [
        { id: 'w1:p1', workspaceId: 'ws-1', status: 'blocked', agent: { kind: 'claude' } },
        { id: 'w1:p2', workspaceId: 'ws-1', status: 'working', agent: { kind: 'codex' } },
      ],
      workspaces: [{ id: 'ws-1', label: 'dsh-fleet' }],
    })
    assert.equal(selectPane('w1:p1')(store.getSnapshot()).status, 'blocked')
    assert.deepEqual(selectPaneIds()(store.getSnapshot()), ['w1:p1', 'w1:p2'])
    assert.equal(selectWorkspace('ws-1')(store.getSnapshot()).label, 'dsh-fleet')
  })

  it('performs ZERO polling while hidden and resumes immediately on visible', () => {
    const doc = createMockDocument('hidden')
    const timers = createFakeTimers()
    let ticks = 0

    const ctrl = createAdaptiveIntervalController(() => { ticks += 1 }, 5000, {
      enabled: true,
      pauseWhenHidden: true,
      immediateOnVisible: true,
      doc,
      setIntervalFn: timers.setIntervalFn,
      clearIntervalFn: timers.clearIntervalFn,
    })

    // Started in hidden tab -> zero active timers, zero ticks
    assert.equal(ctrl.isRunning(), false)
    assert.equal(ctrl.isPaused(), true)
    assert.equal(timers.activeCount(), 0)
    assert.equal(ticks, 0)
    assert.equal(doc.listenerCount('visibilitychange'), 1)

    // Switch tab to visible -> fires immediately and starts interval
    doc.setVisibility('visible')
    assert.equal(ticks, 1)
    assert.equal(ctrl.isRunning(), true)
    assert.equal(timers.activeCount(), 1)

    timers.tickAll()
    assert.equal(ticks, 2)

    // Hide tab again -> clears interval immediately (zero background polling)
    doc.setVisibility('hidden')
    assert.equal(ctrl.isRunning(), false)
    assert.equal(timers.activeCount(), 0)
    timers.tickAll()
    assert.equal(ticks, 2)

    // Return to visible -> immediate refresh + timer restarts
    doc.setVisibility('visible')
    assert.equal(ticks, 3)
    assert.equal(timers.activeCount(), 1)

    // Dispose cleans up timer & visibilitychange listener
    ctrl.dispose()
    assert.equal(timers.activeCount(), 0)
    assert.equal(doc.listenerCount('visibilitychange'), 0)
  })

  it('does not schedule timers or listeners when disabled', () => {
    const doc = createMockDocument('visible')
    const timers = createFakeTimers()
    let ticks = 0
    const ctrl = createAdaptiveIntervalController(() => { ticks += 1 }, 5000, {
      enabled: false,
      doc,
      setIntervalFn: timers.setIntervalFn,
      clearIntervalFn: timers.clearIntervalFn,
    })
    assert.equal(ctrl.isRunning(), false)
    assert.equal(timers.activeCount(), 0)
    assert.equal(doc.listenerCount('visibilitychange'), 0)
    assert.equal(ticks, 0)
    ctrl.dispose()
  })
})

describe('Hot UI paths & hard-rule compliance', () => {
  const fleetViewSrc = fs.readFileSync(path.join(ROOT, 'src/app/fleet-view-impl.jsx'), 'utf8')
  const rosterSrc = fs.readFileSync(path.join(ROOT, 'src/fleet/roster.jsx'), 'utf8')
  const topologySrc = fs.readFileSync(path.join(ROOT, 'src/fleet/topology-view.jsx'), 'utf8')

  it('fleet-view-impl uses useAdaptiveInterval, gates telemetry strictly on monitor route, and passes V13 MonitorView props', () => {
    assert.doesNotMatch(fleetViewSrc, /\bsetInterval\s*\(/, 'no blind setInterval loops in fleet-view-impl.jsx')
    assert.match(fleetViewSrc, /import\s+\{\s*useAdaptiveInterval\s*\}\s+from\s+['"]\.\.\/state\/selectors\.js['"]/)
    assert.match(fleetViewSrc, /getTelemetry\(\{\s*section,/)
    assert.match(fleetViewSrc, /pageView\s*===\s*['"]monitor['"]/)
    assert.doesNotMatch(fleetViewSrc, /if\s*\(\s*pageView\s*!==\s*['"]monitor['"]\s*&&\s*pageView\s*!==\s*['"]topology['"]\s*\)/)
    for (const prop of [
      'perspective={monitorPerspective}',
      'onPerspectiveChange={setMonitorPerspective}',
      'diagnostics={diagnostics}',
      'onClearCache={handleClearCache}',
      'onRefreshDiagnostics={refreshDiagnostics}',
    ]) {
      assert.ok(fleetViewSrc.includes(prop), `MonitorView must receive ${prop}`)
    }
  })

  it('roster wraps RosterRow in memo with shallow pane comparator and windows > 48 rows', () => {
    assert.match(rosterSrc, /export const ROSTER_WINDOW_THRESHOLD = 48/)
    assert.match(rosterSrc, /export const RosterRow = memo\(/)
    assert.match(rosterSrc, /export function areRosterRowPropsEqual\(/)
    assert.match(rosterSrc, /export function computeRosterWindow\(/)
    for (const field of ['p.id', 'p.status', 'p.revision', 'p.title', 'p.summary', 'stalled', 'isUnread', 'selected']) {
      assert.ok(rosterSrc.includes(field), `RosterRow comparator must inspect ${field}`)
    }
  })

  it('topology-view memoizes node cards and adds viewport culling for > 30 nodes', () => {
    assert.match(topologySrc, /export const TOPOLOGY_CULL_THRESHOLD = 30/)
    assert.match(topologySrc, /export function isRectInViewport\(/)
    assert.match(topologySrc, /export function computeViewportCulledNodes\(/)
    assert.match(topologySrc, /const WorkspaceTopologyCard = memo\(/)
    assert.match(topologySrc, /const SwarmWorkerTopologyCard = memo\(/)
    assert.match(topologySrc, /const AgentTopologyCard = memo\(/)
    assert.match(topologySrc, /areAgentTopologyCardPropsEqual/)
  })

  it('enforces hard rules: zero bare fetch/EventSource/route literals outside src/sdk/, zero <select>, zero backdropFilter, zero UI emoji, zero state-done-*', () => {
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return walk(full)
      return /\.(?:m?js|jsx)$/.test(entry.name) ? [full] : []
    })
    const emojiRe = /[\u{1F000}-\u{1FAFF}]/u
    const stateDoneRe = new RegExp(['state', 'done'].join('-'))
    const ownedUiFiles = [
      'src/state/selectors.js',
      'src/fleet/roster.jsx',
      'src/fleet/topology-view.jsx',
      'src/app/fleet-view-impl.jsx',
    ]

    for (const rel of ownedUiFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      assert.equal(/\bfetch\s*\(/.test(src), false, `${rel}: bare fetch`)
      assert.equal(/\bEventSource\b/.test(src), false, `${rel}: EventSource`)
      assert.equal(/\/plugin\/fleet\//.test(src), false, `${rel}: route literal`)
      assert.equal(src.includes('<select'), false, `${rel}: native <select>`)
      assert.equal(/backdropFilter|backdrop-filter/i.test(src), false, `${rel}: backdropFilter`)
      assert.equal(emojiRe.test(src), false, `${rel}: UI emoji`)
      assert.equal(stateDoneRe.test(src), false, `${rel}: state-done token`)
    }

    // Also verify entire src/ outside src/sdk/ and src/legacy/ has zero bare fetch/EventSource/route literals
    const nonSdkFiles = walk(path.join(ROOT, 'src'))
      .map((f) => path.relative(ROOT, f))
      .filter((rel) => !rel.startsWith(`src${path.sep}sdk${path.sep}`) && !rel.startsWith(`src${path.sep}legacy${path.sep}`))
    for (const rel of nonSdkFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      assert.equal(/\bfetch\s*\(/.test(src), false, `${rel}: bare fetch outside src/sdk/`)
      assert.equal(/\bEventSource\b/.test(src), false, `${rel}: EventSource outside src/sdk/`)
      assert.equal(/\/plugin\/fleet\//.test(src), false, `${rel}: /plugin/fleet/ outside src/sdk/`)
    }
  })
})
