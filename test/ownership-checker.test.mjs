import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
test('ownership globs are disjoint', () => {
  const result = spawnSync(process.execPath, ['scripts/check-ownership.mjs', '--check-disjoint'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /"ok":true/)
})
