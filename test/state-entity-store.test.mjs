import test from 'node:test'
import assert from 'node:assert/strict'
import { EntityStore } from '../src/state/entity-store.js'
import { ClockStore } from '../src/state/clock.js'

test('EntityStore applies pane deltas and isolates entity listeners', () => {
  const store = new EntityStore({ revision: 1, panes: [{ id: 'a', status: 'idle' }, { id: 'b', status: 'idle' }] })
  let a = 0
  let b = 0
  store.subscribeEntity('panes', 'a', () => { a++ })
  store.subscribeEntity('panes', 'b', () => { b++ })
  const result = store.applyDelta({ baseRevision: 1, revision: 2, upsertPanes: [{ id: 'a', status: 'working' }] })
  assert.deepEqual(result.changedPaneIds, ['a'])
  assert.equal(a, 1)
  assert.equal(b, 0)
})

test('ClockStore ticks notify only clock subscribers', () => {
  const clock = new ClockStore({ now: () => 1000 })
  let count = 0
  const stop = clock.subscribe(() => { count++ })
  clock.tick(6000)
  stop()
  assert.equal(count, 1)
  assert.equal(clock.getSnapshot(), 6000)
})

test('EntityStore derives planetary state and capabilities defaults', () => {
  const store = new EntityStore({ revision: 3, panes: [{ id: 'a', workspaceId: 'w', status: 'working', agent: { kind: 'codex' } }] })
  assert.equal(store.getSnapshot().planetaryState.source, 'client')
  assert.equal(store.getSnapshot().planetaryState.capabilities.history, false)
})
