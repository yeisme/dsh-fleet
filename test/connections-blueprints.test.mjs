import test from 'node:test'
import assert from 'node:assert/strict'
import { validateBlueprint } from '../src/features/connections/model.js'

test('blueprint validation accepts a bounded member graph', () => {
  const result = validateBlueprint({ name: 'Pair', members: [{ key: 'a', kind: 'codex' }], links: [] })
  assert.equal(result.ok, true)
})
test('blueprint validation rejects more than twelve members', () => {
  const result = validateBlueprint({ name: 'Too many', members: Array.from({ length: 13 }, (_, index) => ({ key: String(index), kind: 'codex' })), links: [] })
  assert.equal(result.reason, 'members-limit')
})
test('blueprint validation rejects executable-free malformed members', () => {
  assert.equal(validateBlueprint({ name: 'Bad', members: [{}], links: [] }).reason, 'invalid-member')
  assert.equal(validateBlueprint({ name: 'Bad', members: [], links: null }).reason, 'links-required')
})
