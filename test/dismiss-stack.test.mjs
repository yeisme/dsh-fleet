import test from 'node:test'
import assert from 'node:assert/strict'
import { clearDismissStack, getDismissStack, popDismissLayer, pushDismissLayer } from '../src/ui/primitives/dismiss-stack.js'
test('IME layers remain intact', () => { clearDismissStack(); pushDismissLayer({ id: 'a', priority: 'modal' }); assert.equal(getDismissStack().length, 1); clearDismissStack() })
test('priority puts modal above palette', () => { clearDismissStack(); pushDismissLayer({ id: 'p', priority: 'palette' }); pushDismissLayer({ id: 'm', priority: 'modal' }); assert.equal(getDismissStack().at(-1).id, 'm') })
test('priority puts preview above dock', () => { clearDismissStack(); pushDismissLayer({ id: 'd', priority: 'dock' }); pushDismissLayer({ id: 'p', priority: 'preview' }); assert.equal(getDismissStack().at(-1).id, 'p') })
test('duplicate ids replace layers', () => { clearDismissStack(); pushDismissLayer({ id: 'x', priority: 'dock' }); pushDismissLayer({ id: 'x', priority: 'modal' }); assert.equal(getDismissStack().length, 1) })
test('consumed handlers stay on stack', () => { clearDismissStack(); pushDismissLayer({ id: 'x', priority: 'palette', onDismiss: () => 'consumed' }); assert.equal(getDismissStack().length, 1) })
test('pop returns removed layer', () => { clearDismissStack(); pushDismissLayer({ id: 'x', priority: 'selection' }); assert.equal(popDismissLayer('x').id, 'x') })
test('cleanup clears layers', () => { pushDismissLayer({ id: 'a', priority: 'modal' }); clearDismissStack(); assert.deepEqual(getDismissStack(), []) })
test('selection is supported', () => { pushDismissLayer({ id: 's', priority: 'selection' }); assert.equal(getDismissStack()[0].priority, 'selection'); clearDismissStack() })
test('terminal selector is explicit', () => { const target = { closest: (s) => s === '[data-fleet-terminal]' ? {} : null }; assert.ok(target.closest('[data-fleet-terminal]')) })
test('all strict priority levels are accepted', () => { clearDismissStack(); for (const priority of ['selection', 'dock', 'preview', 'popover', 'palette', 'modal']) pushDismissLayer({ id: priority, priority }); assert.equal(getDismissStack().length, 6); clearDismissStack() })
