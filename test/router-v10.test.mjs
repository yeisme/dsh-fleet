import test from 'node:test'
import assert from 'node:assert/strict'
import { clearReturnTo, getRoute, goBack, navigate } from '../src/app/router.js'
test('router accepts four views', () => { clearReturnTo(); for (const view of ['monitor', 'topology', 'workbench', 'connections']) assert.equal(navigate({ view }).ok, true) })
test('router rejects unknown targets', () => { assert.deepEqual(navigate({ view: 'missing' }), { ok: false, notice: '目标视图不可用' }) })
test('return stack is capped at five', () => { clearReturnTo(); for (let i = 0; i < 7; i += 1) navigate({ view: 'workbench', returnTo: { view: 'monitor', selection: [String(i)] } }); assert.equal(getRoute().returnTo.length, 5); assert.deepEqual(getRoute().returnTo[0].selection, ['2']) })
test('back restores anchor state', () => { clearReturnTo(); navigate({ view: 'workbench', returnTo: { view: 'monitor', selection: ['pane-1'], viewport: { x: 1, y: 2, k: 3 }, scrollTop: 4, dock: { type: 'node', id: 'n1' } } }); assert.equal(goBack().intent.view, 'monitor'); assert.deepEqual(getRoute().intent.selection, ['pane-1']) })
test('back is safe when empty', () => { clearReturnTo(); assert.equal(goBack().ok, false) })
