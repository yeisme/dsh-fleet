import test from 'node:test'
import assert from 'node:assert/strict'
import { DIAGNOSE_STEPS, DIAGNOSE_HINTS, diagnoseHint, diagnoseStepForReason } from '../src/features/connections/model.js'

test('diagnose exposes four ordered steps', () => {
  assert.deepEqual(DIAGNOSE_STEPS.map((step) => step.id), ['reachability', 'identity', 'capability', 'smoke'])
  assert.equal(DIAGNOSE_STEPS.length, 4)
})
for (const reason of Object.keys(DIAGNOSE_HINTS)) {
  test(`diagnose hint maps ${reason}`, () => {
    assert.match(diagnoseHint(reason), /。$/)
    assert.ok(diagnoseStepForReason(reason))
  })
}
