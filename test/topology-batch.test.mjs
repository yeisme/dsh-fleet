import test from 'node:test'
import assert from 'node:assert/strict'
import { clampBatchTargets, KEY_CHORDS, MAX_BATCH_TARGETS, rectFromPoints, selectInRect } from '../src/features/topology/canvas/marquee.js'
import { canConfirm, dryRunBatch, makeBatchRequest } from '../src/features/topology/batch/batch-model.js'
test('marquee selects nodes in rectangle', () => { assert.deepEqual(selectInRect([{ id: 'a', x: 2, y: 2, width: 4, height: 4 }], rectFromPoints({ x: 0, y: 0 }, { x: 10, y: 10 })), ['a']) })
test('batch target limit is twenty', () => { assert.equal(clampBatchTargets(Array.from({ length: 30 }, (_, i) => String(i))).length, MAX_BATCH_TARGETS); assert.throws(() => makeBatchRequest(Array.from({ length: 21 }, (_, i) => String(i)), 'broadcast')) })
test('dry run requires strict confirmation', () => { const plan = dryRunBatch([{ id: 'a', revision: 3, writable: true }], 'interrupt'); assert.equal(plan.requiresConfirmation, true); assert.equal(canConfirm(plan, true), true); assert.equal(canConfirm(plan, 1), false) })
test('batch request carries per-target revisions', () => { const request = makeBatchRequest(['a'], 'broadcast', { revisions: { a: 8 } }); assert.equal(request.expectRevision.a, 8); assert.equal(request.dryRun, true) })
test('key chords use plus separators', () => { assert.ok(KEY_CHORDS.every((key) => !key.includes('-') || key === 'shift+arrow')) })
