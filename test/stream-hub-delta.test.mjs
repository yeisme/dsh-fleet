import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createStreamHub } from '../lib/api/stream-hub.js'

function response() {
  const result = new EventEmitter()
  result.chunks = []
  result.writeHead = () => {}
  result.write = (chunk) => { result.chunks.push(String(chunk)); return true }
  result.end = () => result.emit('close')
  return result
}

test('delta stream emits one compact pane update and planets channel', async () => {
  const hub = createStreamHub({ throttleMs: 10 })
  const res = response()
  hub.add(res, { state: { revision: 1, panes: [{ id: 'p1', revision: 1 }] }, planets: { revision: 1, projects: [] }, delta: true, subscribePlanets: true })
  hub.broadcast({ state: { revision: 2, panes: [{ id: 'p1', revision: 2, status: 'working' }] }, previous: { revision: 1, panes: [{ id: 'p1', revision: 1 }] }, planets: { revision: 2, projects: [{ id: 'x' }] }, previousPlanets: { revision: 1, projects: [] } })
  await new Promise((resolve) => setTimeout(resolve, 30))
  const delta = res.chunks.find((chunk) => chunk.includes('event: delta'))
  assert.ok(delta)
  assert.ok(Buffer.byteLength(delta) <= 2048)
  assert.ok(res.chunks.some((chunk) => chunk.includes('event: planets-delta')))
  hub.close()
})

test('burst updates coalesce into one trailing delta', async () => {
  const hub = createStreamHub({ throttleMs: 15 })
  const res = response()
  hub.add(res, { state: { revision: 1, panes: [] }, delta: true })
  hub.broadcast({ state: { revision: 2, panes: [{ id: 'p', revision: 2 }] }, previous: { revision: 1, panes: [] } })
  hub.broadcast({ state: { revision: 3, panes: [{ id: 'p', revision: 3 }] }, previous: { revision: 2, panes: [{ id: 'p', revision: 2 }] } })
  await new Promise((resolve) => setTimeout(resolve, 35))
  assert.equal(res.chunks.filter((chunk) => chunk.includes('event: delta')).length, 1)
  assert.match(res.chunks.find((chunk) => chunk.includes('event: delta')), /"baseRevision":1/)
  hub.close()
})

test('backpressure drain does NOT self-amplify initial state snapshot', async () => {
  const hub = createStreamHub({ throttleMs: 10 })
  const res = new EventEmitter()
  res.chunks = []
  res.writeHead = () => {}
  res.end = () => res.emit('close')
  res.write = (chunk) => {
    res.chunks.push(String(chunk))
    setImmediate(() => res.emit('drain'))
    return false
  }
  hub.add(res, {
    state: { revision: 10, panes: [{ id: 'p1', revision: 10 }] },
    planets: { revision: 10, projects: [] },
    delta: true,
    subscribePlanets: true,
  })
  await new Promise((resolve) => setTimeout(resolve, 40))
  const stateCount = res.chunks.filter((c) => c.includes('event: state\n')).length
  const planetsCount = res.chunks.filter((c) => c.includes('event: planets\n')).length
  assert.equal(stateCount, 1, `expected exactly 1 state event, got ${stateCount}`)
  assert.equal(planetsCount, 1, `expected initial planets delivered once on drain, got ${planetsCount}`)
  hub.close()
})

test('backpressure resyncs exactly once when updates were dropped during drain', async () => {
  const hub = createStreamHub({ throttleMs: 10 })
  const res = new EventEmitter()
  res.chunks = []
  res.writeHead = () => {}
  res.end = () => res.emit('close')
  let allowDrain = false
  res.write = (chunk) => {
    res.chunks.push(String(chunk))
    if (allowDrain) setImmediate(() => res.emit('drain'))
    return false
  }
  hub.add(res, { state: { revision: 1, panes: [] }, delta: true })
  hub.broadcast({ state: { revision: 2, panes: [{ id: 'p1', revision: 2 }] }, previous: { revision: 1, panes: [] } })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(res.chunks.filter((c) => c.includes('event: state\n')).length, 1)
  allowDrain = true
  res.emit('drain')
  await new Promise((resolve) => setTimeout(resolve, 30))
  const stateChunks = res.chunks.filter((c) => c.includes('event: state\n'))
  assert.equal(stateChunks.length, 2, 'should resync latest state once after dropped delta, without looping')
  assert.match(stateChunks[1], /"revision":2/)
  hub.close()
})
