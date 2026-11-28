import { defineRoute } from '../router.js'
import { ApiError } from '../errors.js'
import { inspectGit, runGitAction, runDeliveryAction } from '../../fleet/git-inspector.js'
export const domain = 'git'
const cwdOf = (body, deps) => { const cwd = body?.cwd ?? body?.path ?? deps?.cwd; if (typeof cwd !== 'string' || cwd.trim() === '') throw new ApiError(400, 'invalid-request', 'cwd is required'); return cwd }
function remoteError(deps, body) { const pane = body?.pane; if (pane && typeof deps?.dataPlane?.forPane === 'function' && deps.dataPlane.forPane({ id: pane, machine: body.machine })?.kind === 'unsupported') throw new ApiError(409, 'remote-unsupported', 'remote data plane is unavailable') }
export function registerRoutes(deps = {}) {
  const inspector = deps.gitInspector ?? inspectGit
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/git', handler: async ({ url }) => inspector(url.searchParams.get('cwd') || deps.cwd, { base: url.searchParams.get('base') || 'working' }) }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/git/action', body: { schema: (v) => v && typeof v === 'object' }, policy: { confirm: false }, handler: async ({ body }) => { remoteError(deps, body); const cwd = cwdOf(body, deps); const action = ['commit','stash-list','stash-push','stash-apply','stash-drop','preflight','push','pr-draft','worktree-cleanup'].includes(body.action) ? runDeliveryAction : runGitAction; return action(cwd, body, { spawn: deps.spawn }) } }),
  ]
}
