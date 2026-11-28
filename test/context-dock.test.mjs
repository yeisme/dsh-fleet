import test from 'node:test'
import assert from 'node:assert/strict'
import { clear, current, getStack, pop, push, replace, stack } from '../src/ui/context-dock/index.js'
test('dock pushes and exposes current', () => { clear(); push({ type: 'node', id: 'n1', props: {} }); assert.equal(current().id, 'n1'); assert.equal(stack().length, 1) })
test('dock replaces and pops', () => { push({ type: 'planet', id: 'p1' }); replace({ type: 'node', id: 'n2' }); assert.equal(current().id, 'n2'); assert.equal(pop().id, 'n2'); clear(); assert.deepEqual(getStack(), []) })
test('dock ignores malformed entries', () => { clear(); assert.equal(push(null), null); assert.equal(current(), null) })
