import test from 'node:test'
import assert from 'node:assert/strict'
import { createAcpModule } from '../lib/app/modules/acp.js'

test('ACP is enabled by default and can be explicitly disabled', async () => {
  const enabled = createAcpModule({ historyDir: '/tmp/dsh-acp-module-test' })
  assert.equal(enabled.enabled, true)
  assert.equal(enabled.name, 'acp')
  assert.equal(typeof enabled.catalog, 'function')
  await enabled.dispose()
  assert.equal(createAcpModule({ enabled: false }).enabled, false)
  assert.equal(createAcpModule({ acp: { enabled: false } }).enabled, false)
})
