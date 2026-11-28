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
