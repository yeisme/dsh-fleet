import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeParity, PARITY_ITEMS, PARITY_STATES, buildSshCommand } from '../src/features/connections/model.js'

test('parity normalizes all five badges and unknown values', () => {
  const parity = normalizeParity({ transcript: 'parity', metrics: 'degraded', git: 'unsupported', files: 'unknown', worktree: 'invalid' })
  assert.deepEqual(Object.keys(parity), PARITY_ITEMS.map(([key]) => key))
  assert.equal(parity.worktree, 'unknown')
  assert.ok(PARITY_STATES.includes(parity.transcript))
})
test('ssh command uses BatchMode and never disables host key checks', () => {
  const command = buildSshCommand('dev@example.invalid')
  assert.deepEqual(command.slice(0, 3), ['ssh', '-o', 'BatchMode=yes'])
  assert.equal(command.includes('StrictHostKeyChecking=no'), false)
})
