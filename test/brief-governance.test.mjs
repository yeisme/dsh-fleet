import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { briefTriggerKey } from '../lib/fleet/service.js'

describe('brief refresh governance', () => {
  it('does not change its semantic key for pure revision/output churn', () => {
    const pane = { id: 'p1', revision: 1, agentStatus: 'working', title: 'Task', cwd: '/workspace/demo', transcriptBytes: 100 }
    const baseline = briefTriggerKey(pane)
    let recomputes = 0
    for (let index = 0; index < 100; index += 1) {
      const next = { ...pane, revision: index + 2, outputBytes: index + 2, transcriptBytes: 100 }
      if (briefTriggerKey(next) !== baseline) recomputes += 1
    }
    assert.equal(recomputes, 0)
    assert.ok((100 - recomputes) / 100 >= 0.9)
  })
})
