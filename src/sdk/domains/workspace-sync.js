import { domainMethods } from './_factory.js'

const PATHS = Object.freeze({
  prefs: '/workspace-sync/prefs',
  hide: '/workspace-sync/hide',
  unhide: '/workspace-sync/unhide',
  bindings: '/workspace-sync/bindings',
  reconcile: '/workspace-sync/reconcile',
  spawn: '/workspace-sync/spawn',
  switchEngine: '/workspace-sync/switch-engine',
  cleanup: '/workspace-sync/cleanup',
})
function request(adapter, path, init) {
  if (typeof adapter?._json !== 'function') return Promise.resolve({ ok: false, status: 501, reason: 'unsupported', message: 'workspace sync is unavailable' })
  return adapter._json(adapter.baseUrl + path, init)
}

export function createWorkspaceSyncDomain(adapter) {
  const fallback = {
    getPrefs: () => request(adapter, PATHS.prefs),
    savePrefs: (prefs) => request(adapter, PATHS.prefs, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(prefs) }),
    hideItem: (item) => request(adapter, PATHS.hide, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(item) }),
    unhideItem: (item) => request(adapter, PATHS.unhide, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(item) }),
    getBindings: () => request(adapter, PATHS.bindings),
    reconcile: () => request(adapter, PATHS.reconcile, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) }),
    spawnSession: (body = {}) => request(adapter, PATHS.spawn, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, confirm: true }) }),
    switchEngine: (body = {}) => request(adapter, PATHS.switchEngine, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, confirm: true }) }),
    cleanupWorkspaces: () => request(adapter, PATHS.cleanup, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) }),
  }
  const methods = domainMethods(adapter, ['getWorkspaceSyncPrefs', 'saveWorkspaceSyncPrefs', 'hideWorkspaceSyncItem', 'unhideWorkspaceSyncItem', 'getWorkspaceSyncBindings', 'reconcileWorkspaceSync', 'spawnWorkspaceSession', 'switchWorkspaceEngine', 'cleanupWorkspaces'])
  return {
    getPrefs: typeof adapter?.getWorkspaceSyncPrefs === 'function' ? methods.getWorkspaceSyncPrefs : fallback.getPrefs,
    savePrefs: typeof adapter?.saveWorkspaceSyncPrefs === 'function' ? methods.saveWorkspaceSyncPrefs : fallback.savePrefs,
    hideItem: typeof adapter?.hideWorkspaceSyncItem === 'function' ? methods.hideWorkspaceSyncItem : fallback.hideItem,
    unhideItem: typeof adapter?.unhideWorkspaceSyncItem === 'function' ? methods.unhideWorkspaceSyncItem : fallback.unhideItem,
    getBindings: typeof adapter?.getWorkspaceSyncBindings === 'function' ? methods.getWorkspaceSyncBindings : fallback.getBindings,
    reconcile: typeof adapter?.reconcileWorkspaceSync === 'function' ? methods.reconcileWorkspaceSync : fallback.reconcile,
    spawnSession: typeof adapter?.spawnWorkspaceSession === 'function' ? methods.spawnWorkspaceSession : fallback.spawnSession,
    switchEngine: typeof adapter?.switchWorkspaceEngine === 'function' ? methods.switchWorkspaceEngine : fallback.switchEngine,
    cleanupWorkspaces: typeof adapter?.cleanupWorkspaces === 'function' ? methods.cleanupWorkspaces : fallback.cleanupWorkspaces,
  }
}
