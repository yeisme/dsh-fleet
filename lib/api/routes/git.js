import { defineRoute } from '../router.js'
import { ApiError } from '../errors.js'
import { parseRemotePaneId } from '../../fleet/providers/remote-herdr.js'
import { inspectGit, inspectGitBranches, inspectGitCommit, inspectGitGraph, inspectGitStashes, runGitWorkstationAction } from '../../fleet/git-inspector.js'
export const domain = 'git'

function snapshotOf(deps) { return deps.service?.state?.() ?? deps.state?.snapshot ?? deps.state?.getSnapshot?.() ?? {} }
function resolveCwd(deps, source = {}) {
  const paneId = source.paneId ?? source.pane ?? null
  if (paneId) {
    if (parseRemotePaneId(paneId)) throw new ApiError(409, 'remote-unsupported', 'remote Git workspaces are unavailable')
    const pane = (snapshotOf(deps).panes ?? []).find((entry) => String(entry.id) === String(paneId))
    if (pane?.isRemote || pane?.remoteTarget || (pane?.machine && pane.machine !== 'local')) throw new ApiError(409, 'remote-unsupported', 'remote Git workspaces are unavailable')
    if (typeof pane?.cwd === 'string' && pane.cwd.trim() !== '') return pane.cwd
    throw new ApiError(400, 'invalid-request', 'paneId does not resolve to a local cwd')
  }
  if (typeof source.cwd === 'string' && source.cwd.trim() !== '' && !source.cwd.startsWith('m:')) return source.cwd
  throw new ApiError(400, 'invalid-request', 'cwd or paneId is required')
}
function assertWritable(deps) { const policy = deps.store?.policy ?? snapshotOf(deps).policy?.write; if (policy === 'read-only') throw new ApiError(403, 'policy-denied', 'read-only policy blocks Git writes') }
function queryObject(url) { return Object.fromEntries(url.searchParams.entries()) }

export function registerRoutes(deps = {}) {
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/git/graph', handler: ({ url }) => { const q = queryObject(url); return inspectGitGraph(resolveCwd(deps, q), { limit: q.limit, branch: q.branch || null }) } }),
    defineRoute({ method: 'GET', path: '/plugin/fleet/git/commit', handler: ({ url }) => { const q = queryObject(url); if (!q.hash) throw new ApiError(400, 'invalid-hash', 'hash is required'); return inspectGitCommit(resolveCwd(deps, q), q.hash) } }),
    defineRoute({ method: 'GET', path: '/plugin/fleet/git/branches', handler: ({ url }) => inspectGitBranches(resolveCwd(deps, queryObject(url))) }),
    defineRoute({ method: 'GET', path: '/plugin/fleet/git/stashes', handler: ({ url }) => inspectGitStashes(resolveCwd(deps, queryObject(url))) }),
    defineRoute({ method: 'GET', path: '/plugin/fleet/git/status', handler: ({ url }) => { const q = queryObject(url); return inspectGit(resolveCwd(deps, q), { base: q.base || 'working', ignoreWhitespace: q.ignoreWhitespace === '1' }) } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/git/workstation-action', body: { schema: (value) => value && typeof value === 'object' }, handler: ({ body }) => { assertWritable(deps); return runGitWorkstationAction(resolveCwd(deps, body), body) } }),
  ]
}
