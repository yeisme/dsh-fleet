import { defineRoute } from '../router.js'
import { makeCacheKey } from '../../core/cache-hub.js'
import { detectWorktreeConflicts, probeGitDirtyFiles } from '../../fleet/conflict-radar.js'

export const domain = 'conflicts'

const CONFLICT_STATUS_TTL_MS = 2500
const CONFLICT_STATUS_SWR_MS = 8000

function snapshotPanes(deps = {}) {
  const fromService = deps.service?.state?.()?.panes
  if (Array.isArray(fromService)) return fromService
  const fromState = deps.state?.snapshot?.panes ?? deps.state?.getSnapshot?.()?.panes
  return Array.isArray(fromState) ? fromState : []
}

function enrichPaneWithCachedMeta(pane, briefEngine) {
  if (!pane || typeof pane !== 'object') return pane
  const paneId = pane.id ?? pane.paneId
  const brief = typeof briefEngine?.getCachedBrief === 'function' && paneId
    ? briefEngine.getCachedBrief(paneId)
    : null
  const cwd = pane.foregroundCwd ?? pane.cwd ?? null
  const cachedGitMeta = typeof briefEngine?.getCachedGitMeta === 'function' && cwd
    ? briefEngine.getCachedGitMeta(cwd)
    : null
  const mergedGitMeta = {
    ...(cachedGitMeta ?? {}),
    ...(brief?.gitMeta ?? {}),
    ...(pane.gitMeta ?? {}),
  }
  return {
    ...pane,
    sessionTitle: pane.sessionTitle ?? brief?.sessionTitle ?? null,
    branch: pane.branch ?? brief?.branch ?? mergedGitMeta.branch ?? null,
    worktree: pane.worktree ?? brief?.worktree ?? mergedGitMeta.worktree ?? null,
    gitMeta: mergedGitMeta,
  }
}

function createCachedDirtyFilesProbe(deps = {}, { force = false } = {}) {
  const inScan = new Map()
  return async (pane, repoInfo) => {
    const inline = pane?.changedFiles ?? pane?.dirtyFiles ?? pane?.git?.changedFiles ?? pane?.gitMeta?.dirtyFiles
    if (Array.isArray(inline)) return inline

    const targetDir = repoInfo?.worktreeRoot ?? pane?.foregroundCwd ?? pane?.cwd ?? null
    if (!targetDir || typeof targetDir !== 'string') return []
    if (inScan.has(targetDir)) return inScan.get(targetDir)

    const runProbe = async (signal = null) => {
      if (typeof deps.scheduler?.schedule === 'function') {
        try {
          return await deps.scheduler.schedule(
            'git-read',
            (schedSignal) => probeGitDirtyFiles(targetDir, { signal: schedSignal }),
            { priority: 1, signal, circuitKey: targetDir },
          )
        } catch {
          return []
        }
      }
      return probeGitDirtyFiles(targetDir, { signal })
    }

    const job = (async () => {
      if (typeof deps.cacheHub?.get === 'function') {
        try {
          return await deps.cacheHub.get(
            makeCacheKey('git', 'conflicts', 'dirty', targetDir),
            () => runProbe(null),
            {
              ns: 'git:conflicts',
              ttlMs: CONFLICT_STATUS_TTL_MS,
              swrMs: CONFLICT_STATUS_SWR_MS,
              errorTtlMs: 0,
              tags: [`repo:${targetDir}`],
              force,
            },
          )
        } catch {
          return []
        }
      }
      return runProbe(null)
    })()

    inScan.set(targetDir, job)
    return job
  }
}

export function registerRoutes(deps = {}) {
  return [
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/conflicts',
      handler: async ({ url } = {}) => {
        const force = url?.searchParams?.get('force') === '1'
        const rawPanes = snapshotPanes(deps)
        const briefEngine = deps.sessionBriefEngine ?? null
        const enrichedPanes = rawPanes.map((pane) => enrichPaneWithCachedMeta(pane, briefEngine))

        let teamTasks = []
        try {
          const teamSnap = await Promise.resolve(deps.teams?.snapshot?.())
          const teams = Array.isArray(teamSnap?.teams) ? teamSnap.teams : []
          for (const team of teams) {
            if (!team || team.status === 'disbanded') continue
            for (const task of (Array.isArray(team.tasks) ? team.tasks : [])) {
              if (task && typeof task === 'object') {
                teamTasks.push({ ...task, teamId: task.teamId ?? team.id })
              }
            }
          }
        } catch {
          teamTasks = []
        }

        const options = {
          ...(teamTasks.length > 0 ? { tasks: teamTasks } : {}),
          ...(typeof deps.resolveRepoKey === 'function' ? { resolveRepoKey: deps.resolveRepoKey } : {}),
          getDirtyFiles: typeof deps.getDirtyFiles === 'function'
            ? deps.getDirtyFiles
            : createCachedDirtyFilesProbe(deps, { force }),
        }

        const report = await detectWorktreeConflicts(enrichedPanes, options)
        return {
          ...report,
          checkedAt: Date.now(),
        }
      },
    }),
  ]
}
