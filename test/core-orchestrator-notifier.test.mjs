import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { executeBatch } from '../lib/core/orchestrator.js'
import { Notifier, privacyPayload } from '../lib/core/notifier.js'

describe('core orchestrator and notifier', () => {
  it('plans batch dry runs and requires confirmation for execution', async () => {
    const targets = new Map([['p1', { id: 'p1', revision: 3 }]])
    const dry = await executeBatch({ paneIds: ['p1'], action: 'prompt', dryRun: true }, { resolve: id => targets.get(id) })
    assert.equal(dry.dryRun, true)
    const result = await executeBatch({ paneIds: ['p1'], action: 'prompt', confirm: true, expectRevision: { p1: 3 } }, { resolve: id => targets.get(id), execute: () => ({ sent: true }) })
    assert.equal(result.ok, true)
  })

  it('enforces notification privacy whitelist and 45 second away detection', () => {
    const payload = privacyPayload({ event: 'blocked', project: 'Demo', agent: 'codex', kind: 'codex', status: 'blocked', title: 'Needs input', transcript: 'secret', file: '/private/file', command: 'rm -rf' })
    assert.deepEqual(Object.keys(payload).sort(), ['agent', 'event', 'kind', 'project', 'status', 'title'])
    const notifier = new Notifier()
    notifier.presence({ clientId: 'client-1', visible: true })
    assert.equal(notifier.isAway(Date.now()), false)
    assert.equal(notifier.isAway(Date.now() + 45001), true)
  })
})
