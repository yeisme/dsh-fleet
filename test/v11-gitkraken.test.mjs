import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { GIT_WORKSTATION_ACTIONS, GIT_BRANCH_RE, GIT_COMMIT_RE } from '../shared/contracts/git-workstation.js'
import { inspectGitGraph, runGitWorkstationAction } from '../lib/fleet/git-inspector.js'
import { registerRoutes } from '../lib/api/routes/git.js'

describe('V11 GitKraken workstation', () => {
  it('keeps action and ref contracts bounded', () => {
    assert.deepEqual(GIT_WORKSTATION_ACTIONS, ['stage-hunk', 'unstage-hunk', 'commit', 'checkout', 'create-branch', 'stash-push', 'stash-pop', 'stash-drop'])
    assert.equal(GIT_BRANCH_RE.test('feature/workstation'), true)
    assert.equal(GIT_BRANCH_RE.test('-bad'), false)
    assert.equal(GIT_COMMIT_RE.test('0123456'), true)
    assert.equal(GIT_COMMIT_RE.test('HEAD'), false)
  })

  it('rejects remote panes before resolving a repository', async () => {
    const routes = registerRoutes({ state: { snapshot: { panes: [{ id: 'm:air:w1:p1', cwd: '/tmp/remote', isRemote: true }] } } })
    const graph = routes.find((route) => route.path.endsWith('/git/graph'))
    assert.throws(() => graph.handler({ url: new URL('http://local/plugin/fleet/git/graph?paneId=m%3Aair%3Aw1%3Ap1') }), (error) => error.status === 409 && error.reason === 'remote-unsupported')
  })

  it('returns a graph for the local checkout and validates hunk input', async () => {
    const graph = await inspectGitGraph(process.cwd(), { limit: 3 })
    assert.equal(graph.ok, true)
    assert.ok(Array.isArray(graph.commits))
    const invalid = await runGitWorkstationAction(process.cwd(), { action: 'stage-hunk', patch: '--exec rm -rf' })
    assert.equal(invalid.error, 'invalid-patch')
  })
})
