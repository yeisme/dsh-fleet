import test from 'node:test'
import assert from 'node:assert/strict'
import { createAcpModule } from '../lib/app/modules/acp.js'

test('ACP is opt-in', () => {
  assert.equal(createAcpModule().enabled, false)
  assert.equal(createAcpModule({ enabled: true }).enabled, true)
})
