import test from 'node:test'
import assert from 'node:assert/strict'
import { topologyScope } from '../src/features/topology/scope.js'
test.beforeEach(() => topologyScope.reset())
test('scope preserves selection and focus while switching lens', () => { topologyScope.setSelection(['a']); topologyScope.setFocus('a'); topologyScope.setLens('hosts'); const snapshot = topologyScope.getSnapshot(); assert.deepEqual([...snapshot.selection], ['a']); assert.equal(snapshot.focus, 'a'); assert.equal(snapshot.lens, 'hosts') })
test('scope remembers viewports per lens', () => { topologyScope.setViewport('canvas', { x: 4, k: 2 }); topologyScope.setViewport('hosts', { x: 9 }); assert.equal(topologyScope.getSnapshot().viewport.canvas.x, 4); assert.equal(topologyScope.getSnapshot().viewport.hosts.x, 9) })
test('scope toggles selection and collapsed projects', () => { topologyScope.toggleSelection('a'); topologyScope.toggleCollapsed('p'); assert.equal(topologyScope.getSnapshot().selection.has('a'), true); assert.equal(topologyScope.getSnapshot().collapsed.has('p'), true) })
test('scope filters retain set semantics', () => { topologyScope.setFilters({ tones: ['working'] }); assert.equal(topologyScope.getSnapshot().filters.tones.has('working'), true) })
