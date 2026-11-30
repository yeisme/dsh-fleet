import { defineRoute } from '../router.js'
import { hideWorkspaceSyncItem, loadWorkspaceSyncPrefs, saveWorkspaceSyncPrefs, unhideWorkspaceSyncItem } from '../../fleet/workspace-sync-prefs.js'

export const domain = 'workspace-sync'
const objectBody = (value) => value && typeof value === 'object' && !Array.isArray(value)
const options = (deps) => deps?.prefsPath ? { prefsPath: deps.prefsPath } : {}

export function registerRoutes(deps = {}) {
  const storage = options(deps)
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/workspace-sync/prefs', handler: async () => ({ ok: true, prefs: await loadWorkspaceSyncPrefs(storage) }) }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/prefs', body: { schema: objectBody }, handler: async ({ body }) => ({ ok: true, prefs: await saveWorkspaceSyncPrefs(body.prefs ?? body, storage) }) }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/hide', body: { schema: objectBody }, handler: async ({ body }) => ({ ok: true, prefs: await hideWorkspaceSyncItem(body, storage) }) }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/unhide', body: { schema: objectBody }, handler: async ({ body }) => ({ ok: true, prefs: await unhideWorkspaceSyncItem(body, storage) }) }),
  ]
}
