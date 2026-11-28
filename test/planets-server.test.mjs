import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createPlanetsModule } from '../lib/app/modules/planets.js'
import { derivePlanets } from '../shared/contracts/planet-kernel.js'
import { detectConflicts, conflictLinks } from '../lib/core/conflicts.js'

describe('server planets aggregation', () => {
  it('reports coverage, conflicts and a bounded snapshot', () => {
    const panes = [
      { id: 'p1', workspaceId: 'repo', workspaceLabel: 'Repo', agent: { kind: 'codex' }, status: 'working', cwd: '/workspace/demo', changedFiles: ['src/a.js'], contextPercent: 12 },
      { id: 'p2', workspaceId: 'repo', workspaceLabel: 'Repo', agent: { kind: 'claude' }, status: 'blocked', cwd: '/workspace/demo', changedFiles: ['src/a.js'], contextPercent: 30 },
    ]
    const service = { state: () => ({ revision: 2, now: 1000, panes }) }
    const module = createPlanetsModule({ service, memory: { capabilities: { history: false, 'sessions.fts': false } } })
    const snapshot = module.snapshot()
    assert.equal(snapshot.source, 'server')
    assert.deepEqual(snapshot.coverage, { panes: 2, withMetrics: 2, remotePanes: 0, remoteWithMetrics: 0, historyFrom: null })
    assert.equal(snapshot.projects[0].conflictCount, 1)
    assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) <= 64 * 1024)
    assert.ok(detectConflicts(panes).length === 1)
    assert.equal(conflictLinks(snapshot.projects[0].conflicts).length, 1)
  })

  it('keeps the pure kernel valid for an empty server state', () => {
    const result = derivePlanets({ revision: 0, now: 1, panes: [] }, { source: 'server' })
    assert.equal(result.source, 'server')
    assert.equal(result.coverage.panes, 0)
  })
})
