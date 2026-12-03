import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'

import { ViewportLeaseManager } from '../lib/fleet/viewports.js'
import { createApiRouter } from '../lib/api/router.js'
import { viewportsRoutes, parseLeaseIds, MAX_MULTIPLEX_LEASES } from '../lib/api/routes/viewports.js'
import { createViewportsDomain } from '../src/sdk/domains/viewports.js'
import { HttpAdapter } from '../src/sdk/adapters/http.js'
import { applyTranscriptEvent, MAX_VIEWPORT_FRAMES } from '../src/ui/viewport/viewport-frames.js'
import { createLeaseRegistry, HEARTBEAT_MS } from '../src/ui/viewport/lease-registry.js'

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

/* ------------------------------------------------------------------------------------------ SDK domain */

test('V26 viewports domain never falls back to generic adapter methods (close must not reach HttpAdapter.close)', async () => {
  let genericCalls = 0
  const generic = {
    open: () => { genericCalls += 1 },
    stream: () => { genericCalls += 1 },
    heartbeat: () => { genericCalls += 1 },
    close: () => { genericCalls += 1 },
    action: () => { genericCalls += 1 },
  }
  const domain = createViewportsDomain(generic)
  assert.equal(domain.supported, false)
  assert.equal((await domain.open({ paneId: 'w1:p1' })).status, 501)
  assert.equal((await domain.close('vp-1')).status, 501)
  assert.equal((await domain.heartbeat('vp-1')).status, 501)
  assert.equal((await domain.action('vp-1', {})).status, 501)
  assert.equal(typeof domain.stream('vp-1', {}), 'function')
  assert.equal(genericCalls, 0, 'generic names must never be called')

  const calls = []
  const canonical = createViewportsDomain({
    openViewport: (input) => { calls.push(['open', input.paneId]); return Promise.resolve({ ok: true, leaseId: 'vp-1' }) },
    streamViewports: (ids) => { calls.push(['streamMany', ids.join(',')]); return () => {} },
    closeViewport: (id) => { calls.push(['close', id]); return Promise.resolve({ ok: true }) },
    refreshViewportDiff: (id, opts) => { calls.push(['diff', id, opts?.file ?? null]); return Promise.resolve({ ok: true }) },
  })
  assert.equal(canonical.supported, true)
  await canonical.open({ paneId: 'w1:p1' })
  canonical.streamMany(['vp-1', 'vp-2'], {})
  await canonical.refreshDiff('vp-1', { file: 'a.js' })
  await canonical.close('vp-1')
  assert.deepEqual(calls, [['open', 'w1:p1'], ['streamMany', 'vp-1,vp-2'], ['diff', 'vp-1', 'a.js'], ['close', 'vp-1']])
})

/* ------------------------------------------------------------------------------------------ HttpAdapter */

class FakeEventSource {
  static instances = []
  constructor(url) {
    this.url = url
    this.readyState = 0
    this.listeners = new Map()
    this.closed = false
    FakeEventSource.instances.push(this)
  }
  addEventListener(type, fn) { this.listeners.set(type, fn) }
  emit(type, payload) { this.listeners.get(type)?.({ data: JSON.stringify(payload) }) }
  close() { this.closed = true; this.readyState = 2 }
}

test('V26 HttpAdapter viewport methods: leaseId alias, keepalive release, multiplexed stream routing', async () => {
  const requests = []
  const adapter = new HttpAdapter({
    baseUrl: '/plugin/fleet',
    EventSourceImpl: FakeEventSource,
    fetchImpl: async (url, init = {}) => {
      requests.push({ url, method: init.method ?? 'GET', keepalive: init.keepalive === true, body: init.body ?? null })
      if (String(url).endsWith('/viewports') && init.method === 'POST') {
        return { status: 200, json: async () => ({ ok: true, leaseId: 'vp-abc', mode: 'local' }) }
      }
      return { status: 200, json: async () => ({ ok: true, released: true }) }
    },
  })
  try {
    const opened = await adapter.openViewport({ paneId: 'w1:p1', machine: 'local' })
    assert.equal(opened.leaseId, 'vp-abc')
    assert.equal(opened.viewportId, 'vp-abc')

    await adapter.closeViewport('vp-abc')
    const del = requests.find((r) => r.method === 'DELETE')
    assert.ok(del, 'DELETE was sent')
    assert.match(String(del.url), /\/viewports\/vp-abc$/)
    assert.equal(del.keepalive, true, 'release must survive pagehide')

    await adapter.refreshViewportDiff('vp-abc', { file: 'src/a.js' })
    const diffReq = requests.find((r) => String(r.url).endsWith('/viewports/vp-abc/diff'))
    assert.deepEqual(JSON.parse(diffReq.body), { file: 'src/a.js', force: true })

    const events = []
    const stop = adapter.streamViewports(['vp-a', 'vp-b', 'vp-a', ''], { onEvent: (ev) => events.push(ev) })
    const es = FakeEventSource.instances.at(-1)
    assert.match(es.url, /\/viewports\/stream\?ids=vp-a,vp-b$/)
    es.emit('transcript', { type: 'transcript', leaseId: 'vp-b', reset: true, frames: [{ id: 'f1' }] })
    es.emit('status', { type: 'status', leaseId: 'vp-a', mode: 'local' })
    assert.deepEqual(events.map((e) => [e.type, e.leaseId]), [['transcript', 'vp-b'], ['status', 'vp-a']])
    stop()
    assert.equal(es.closed, true)

    const single = []
    adapter.streamViewport('vp-x', { onEvent: (ev) => single.push(ev) })
    FakeEventSource.instances.at(-1).emit('diff', { type: 'diff', ok: true })
    assert.equal(single[0].leaseId, 'vp-x', 'single-lease stream fills in the lease id')

    // Releasing a viewport must never tear down the shared fleet SSE.
    let sharedClosed = false
    adapter._closeStream = () => { sharedClosed = true }
    await createViewportsDomain(adapter).close('vp-abc')
    assert.equal(sharedClosed, false)
  } finally {
    FakeEventSource.instances.length = 0
  }
})

/* ------------------------------------------------------------------------------------------ Routes */

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

function readSse(base, path, { until, timeoutMs = 2000 }) {
  return new Promise((resolve, reject) => {
    const events = []
    const req = http.get(`${base}${path}`, (res) => {
      let buffer = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        buffer += chunk
        let index
        while ((index = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, index)
          buffer = buffer.slice(index + 2)
          const data = block.split('\n').find((line) => line.startsWith('data: '))
          if (data) events.push(JSON.parse(data.slice(6)))
          if (until(events)) {
            req.destroy()
            resolve(events)
            return
          }
        }
      })
    })
    req.on('error', (error) => { if (error.code !== 'ECONNRESET') reject(error) })
    setTimeout(() => { req.destroy(); resolve(events) }, timeoutMs)
  })
}

test('V26 multiplexed viewport stream tags every event with its leaseId and reports missing leases as gone', async () => {
  const manager = new ViewportLeaseManager({ policy: 'all' })
  const router = createApiRouter({ routes: viewportsRoutes.registerRoutes({ viewports: manager }) })
  const server = http.createServer((req, res) => { void router.dispatch(req, res) })
  const port = await listen(server)
  const base = `http://127.0.0.1:${port}`
  try {
    const open = async (paneId) => (await (await fetch(`${base}/plugin/fleet/viewports`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ machine: 'local', paneId, channels: ['status'] }),
    })).json()).leaseId
    const a = await open('w1:a')
    const b = await open('w1:b')
    const events = await readSse(base, `/plugin/fleet/viewports/stream?ids=${a},${b},vp-missing`, {
      until: (list) => list.length >= 3,
    })
    const byLease = new Map(events.map((ev) => [ev.leaseId, ev.type]))
    assert.equal(byLease.get(a), 'status')
    assert.equal(byLease.get(b), 'status')
    assert.equal(byLease.get('vp-missing'), 'gone')

    const bad = await fetch(`${base}/plugin/fleet/viewports/stream`)
    assert.equal(bad.status, 400)
  } finally {
    manager.dispose()
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

test('V26 parseLeaseIds validates, de-duplicates and caps', () => {
  const url = new URL('http://x/plugin/fleet/viewports/stream?ids=vp-1,vp-2,,vp-1&id=vp-3&id=../etc')
  assert.deepEqual(parseLeaseIds(url), ['vp-1', 'vp-2', 'vp-3'])
  assert.ok(MAX_MULTIPLEX_LEASES >= 8, 'room for detail + 2x2 wall + drawer + right pane')
})

test('V26 open route resolves a LOCAL pane transcript binding on the host, not from the client', async () => {
  const seen = []
  const fakeManager = {
    open: async (input) => { seen.push(input); return { ok: true, leaseId: 'vp-1' } },
    get: () => null,
  }
  const service = {
    transcriptSource: (paneId) => (paneId === 'w1:p1' ? { kind: 'claude', session: { kind: 'claude', value: 's-1' }, cwd: '/repo/demo' } : null),
  }
  const router = createApiRouter({ routes: viewportsRoutes.registerRoutes({ viewports: fakeManager, service }) })
  const server = http.createServer((req, res) => { void router.dispatch(req, res) })
  const port = await listen(server)
  try {
    const post = (body) => fetch(`http://127.0.0.1:${port}/plugin/fleet/viewports`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    await post({ paneId: 'w1:p1', machine: 'local', kind: 'evil', cwd: '/etc', session: { value: '/etc/passwd' } })
    await post({ paneId: 'r1', machine: 's101', kind: 'codex', cwd: '/repo/remote' })
    assert.deepEqual(seen[0].session, { kind: 'claude', value: 's-1' })
    assert.equal(seen[0].kind, 'claude')
    assert.equal(seen[0].cwd, '/repo/demo')
    assert.equal(seen[1].kind, 'codex', 'remote panes keep the client hints (no host binding available)')
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

test('V26 compose wires the lease manager with the dependency names its constructor reads', () => {
  const src = read('lib/app/compose.js')
  const block = src.slice(src.indexOf('const viewportManager = createViewportManager({'), src.indexOf('routeDeps.viewports = viewportManager'))
  for (const name of ['pool:', 'mux: sshMux', 'localDataPlane:', 'memory:', 'isDshPane:', 'isMachineReadOnly:', 'resolveTarget:', 'executeAction:']) {
    assert.ok(block.includes(name), `createViewportManager is passed ${name}`)
  }
  for (const stale of [/^\s+service: fleetService,$/m, /^\s+sshMux,$/m, /^\s+dataPlane: dataPlaneModule,$/m, /^\s+remoteManager,$/m]) {
    assert.equal(stale.test(block), false, `stale V25 option ${stale} is gone`)
  }
  assert.ok(block.includes("'viewport-action-unwired'"), 'viewport writes are explicitly unwired (writes go through /act)')
  assert.ok(src.includes('viewportManager.dispose()'))
  assert.equal(src.includes('viewportManager.closeAll'), false)
  assert.ok(src.includes('auditSink = (row) => memoryModule?.store?.recordAudit?.(row)'), '/act writes are audited')
})

/* ------------------------------------------------------------------------------------------ Frames reducer */

test('V26 transcript reducer: reset replaces, upsert by id, never duplicates a replay, caps history', () => {
  let frames = applyTranscriptEvent([], { reset: true, frames: [{ id: 'a', t: 1 }, { id: 'b', t: 1 }] })
  frames = applyTranscriptEvent(frames, { frames: [{ id: 'b', t: 2 }, { id: 'c', t: 1 }] })
  assert.deepEqual(frames.map((f) => `${f.id}${f.t}`), ['a1', 'b2', 'c1'])
  const replay = applyTranscriptEvent(frames, { reset: true, frames: [{ id: 'a', t: 1 }, { id: 'b', t: 2 }, { id: 'c', t: 1 }] })
  assert.equal(replay.length, 3, 'a reconnect replay does not duplicate')
  const same = applyTranscriptEvent(replay, { frames: [] })
  assert.equal(same, replay, 'no-op returns the same array')
  const many = Array.from({ length: MAX_VIEWPORT_FRAMES + 50 }, (_, i) => ({ id: `f${i}` }))
  assert.equal(applyTranscriptEvent([], { frames: many }).length, MAX_VIEWPORT_FRAMES)
})

/* ------------------------------------------------------------------------------------------ Lease registry */

function fakeTimers() {
  const timeouts = new Map()
  const intervals = new Map()
  let seq = 0
  return {
    timers: {
      setTimeout: (fn) => { seq += 1; timeouts.set(seq, fn); return seq },
      clearTimeout: (id) => { timeouts.delete(id) },
      setInterval: (fn) => { seq += 1; intervals.set(seq, fn); return seq },
      clearInterval: (id) => { intervals.delete(id) },
    },
    flushTimeouts() {
      for (const [id, fn] of [...timeouts]) { timeouts.delete(id); fn() }
    },
    tickIntervals() { for (const fn of intervals.values()) fn() },
    intervalCount: () => intervals.size,
  }
}

test('V26 lease registry multiplexes every lease over ONE stream and routes events by leaseId', async () => {
  const clock = fakeTimers()
  const streams = []
  const closed = []
  const beats = []
  const listeners = new Map()
  const client = {
    viewports: {
      streamMany: (ids, handlers) => {
        const entry = { ids: [...ids], handlers, open: true }
        streams.push(entry)
        return () => { entry.open = false }
      },
      heartbeat: (id) => { beats.push(id); return Promise.resolve(id === 'vp-b' ? { ok: false, status: 404 } : { ok: true }) },
      close: (id) => { closed.push(id); return Promise.resolve({ ok: true }) },
    },
  }
  const windowImpl = { addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener: () => {} }
  const registry = createLeaseRegistry(client, { timers: clock.timers, windowImpl })
  const gotA = []
  const gotB = []
  const releaseA = registry.acquire({ leaseId: 'vp-a', owner: 'live', paneId: 'p1', onEvent: (e) => gotA.push(e) })
  registry.acquire({ leaseId: 'vp-b', owner: 'right-pane', paneId: 'p2', onEvent: (e) => gotB.push(e) })
  clock.flushTimeouts()
  assert.equal(streams.length, 1, 'two leases, one EventSource')
  assert.deepEqual(streams[0].ids, ['vp-a', 'vp-b'])
  assert.equal(clock.intervalCount(), 1, 'one shared heartbeat timer')

  streams[0].handlers.onEvent({ type: 'transcript', leaseId: 'vp-b', frames: [] })
  streams[0].handlers.onEvent({ type: 'status', leaseId: 'vp-a', mode: 'local' })
  assert.equal(gotA.length, 1)
  assert.equal(gotB.length, 1)

  clock.tickIntervals()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(beats.sort(), ['vp-a', 'vp-b'])
  assert.equal(gotB.at(-1).type, 'gone', 'heartbeat 404 surfaces as gone so the hook can re-open')

  releaseA()
  clock.flushTimeouts()
  assert.ok(closed.includes('vp-a'))
  assert.equal(streams[0].open, false, 'the old stream is closed when the lease set changes')
  assert.deepEqual(streams.at(-1).ids, ['vp-b'])

  assert.equal(registry.releaseOwner('right-pane', 'p2'), 1)
  listeners.get('pagehide')?.()
  assert.equal(registry.stats().leases, 0)
  assert.equal(clock.intervalCount(), 0, 'no heartbeat without leases')
  assert.ok(HEARTBEAT_MS <= 10_000, 'heartbeat well inside the 20 s server GC')
})

test('V26 pagehide releases every lease (keepalive DELETE path)', () => {
  const clock = fakeTimers()
  const closed = []
  const listeners = new Map()
  const registry = createLeaseRegistry({
    viewports: { streamMany: () => () => {}, close: (id) => { closed.push(id); return Promise.resolve({ ok: true }) } },
  }, { timers: clock.timers, windowImpl: { addEventListener: (t, fn) => listeners.set(t, fn), removeEventListener: () => {} } })
  registry.acquire({ leaseId: 'vp-1', onEvent: () => {} })
  registry.acquire({ leaseId: 'vp-2', onEvent: () => {} })
  listeners.get('pagehide')()
  assert.deepEqual(closed.sort(), ['vp-1', 'vp-2'])
})
