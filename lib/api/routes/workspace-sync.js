import { defineRoute } from '../router.js'
import { hideWorkspaceSyncItem, loadWorkspaceSyncPrefs, saveWorkspaceSyncPrefs, unhideWorkspaceSyncItem } from '../../fleet/workspace-sync-prefs.js'

export const domain = 'workspace-sync'
const objectBody = (value) => value && typeof value === 'object' && !Array.isArray(value)
const options = (deps) => deps?.prefsPath ? { prefsPath: deps.prefsPath } : {}
const sync = (deps) => deps?.workspaceSync ?? null
const afterChange = (deps) => {
  try { void sync(deps)?.reconcile?.() } catch { /* preference writes must not fail on a missing host */ }
}

export function registerRoutes(deps = {}) {
  const storage = options(deps)
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/workspace-sync/prefs', handler: async () => ({ ok: true, prefs: await loadWorkspaceSyncPrefs(storage) }) }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/prefs', body: { schema: objectBody }, handler: async ({ body }) => { const prefs = await saveWorkspaceSyncPrefs(body.prefs ?? body, storage); afterChange(deps); return { ok: true, prefs } } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/hide', body: { schema: objectBody }, handler: async ({ body }) => { const prefs = await hideWorkspaceSyncItem(body, storage); afterChange(deps); return { ok: true, prefs } } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/unhide', body: { schema: objectBody }, handler: async ({ body }) => { const prefs = await unhideWorkspaceSyncItem(body, storage); afterChange(deps); return { ok: true, prefs } } }),
    defineRoute({ method: 'GET', path: '/plugin/fleet/workspace-sync/bindings', handler: async () => {
      const controller = sync(deps)
      const prefs = await loadWorkspaceSyncPrefs(storage)
      const bindings = await controller?.getBindings?.() ?? []
      const workspaces = await controller?.listWorkspaces?.() ?? []
      return { ok: true, hostAttached: controller?.hostAttached === true, prefs, bindings, workspaces }
    } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/reconcile', handler: async () => {
      const result = await sync(deps)?.reconcile?.()
      return result ?? { ok: false, reason: 'host-unavailable', syncedWorkspaces: 0, syncedSessions: 0, hiddenCount: 0, bindings: [] }
    } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/cleanup', policy: { confirm: true }, handler: async () => {
      const result = await sync(deps)?.cleanupStaleWorkspaces?.()
      return result ?? { ok: false, reason: 'host-unavailable', message: 'workspace sync is unavailable', scannedWorkspaces: 0, removedCount: 0, removedWorkspaces: [], archivedCount: 0, archivedSessions: [], detachedCount: 0, detachedSessions: [] }
    } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/spawn', body: { schema: objectBody }, policy: { confirm: true }, handler: async ({ body }) => {
      const result = await sync(deps)?.spawnSession?.(body)
      return result ?? { ok: false, reason: 'host-unavailable', message: 'workspace sync is unavailable' }
    } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/switch-engine', body: { schema: objectBody }, policy: { confirm: true }, handler: async ({ body }) => {
      const result = await sync(deps)?.switchEngine?.(body)
      return result ?? { ok: false, reason: 'host-unavailable', message: 'workspace sync is unavailable' }
    } }),
  ]
}
