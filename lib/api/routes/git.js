import { defineRoute } from '../router.js'
import { ApiError } from '../errors.js'
import { inspectGit, runGitAction, runDeliveryAction } from '../../fleet/git-inspector.js'
export const domain = 'git'
const cwdOf = (body, deps) => { const cwd = body?.cwd ?? body?.path ?? deps?.cwd; if (typeof cwd !== 'string' || cwd.trim() === '') throw new ApiError(400, 'invalid-request', 'cwd is required'); return cwd }
function remoteError(deps, body) { const pane = body?.pane; if (pane && typeof deps?.dataPlane?.forPane === 'function' && deps.dataPlane.forPane({ id: pane, machine: body.machine })?.kind === 'unsupported') throw new ApiError(409, 'remote-unsupported', 'remote data plane is unavailable') }
export function registerRoutes() { return [] }
