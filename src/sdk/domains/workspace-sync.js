import { domainMethods } from './_factory.js'

const PATHS = Object.freeze({
  prefs: '/workspace-sync/prefs',
  hide: '/workspace-sync/hide',
  unhide: '/workspace-sync/unhide',
  bindings: '/workspace-sync/bindings',
  tags: '/workspace-sync/tags',
  meta: '/workspace-sync/meta',
  batch: '/workspace-sync/batch',
  reconcile: '/workspace-sync/reconcile',
  spawn: '/workspace-sync/spawn',
  bridgePane: '/workspace-sync/bridge-pane',
  switchEngine: '/workspace-sync/switch-engine',
  cleanup: '/workspace-sync/cleanup',
})
function request(adapter, path, init) {
  if (typeof adapter?._json !== 'function') return Promise.resolve({ ok: false, status: 501, reason: 'unsupported', message: 'workspace sync is unavailable' })
  return adapter._json(adapter.baseUrl + path, init)
}

function normalizeMetaPayload(kindOrBody, key, patch) {
  if (kindOrBody && typeof kindOrBody === 'object' && !Array.isArray(kindOrBody)) {
    return kindOrBody
  }
  return { kind: kindOrBody, key, patch }
}

export function createWorkspaceSyncDomain(adapter) {
  const fallback = {
    getPrefs: () => request(adapter, PATHS.prefs),
    savePrefs: (prefs) => request(adapter, PATHS.prefs, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(prefs) }),
    hideItem: (item) => request(adapter, PATHS.hide, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(item) }),
    unhideItem: (item) => request(adapter, PATHS.unhide, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(item) }),
    getBindings: () => request(adapter, PATHS.bindings),
    saveWorkspaceTag: (tag = {}) => request(adapter, PATHS.tags, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'upsert', tag }) }),
    deleteWorkspaceTag: (tagId) => {
      const id = typeof tagId === 'object' && tagId !== null ? (tagId.tagId ?? tagId.id) : tagId
      return request(adapter, PATHS.tags, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'delete', tagId: id }) })
    },
    updateWorkspaceMeta: (kindOrBody, key, patch) => request(adapter, PATHS.meta, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(normalizeMetaPayload(kindOrBody, key, patch)) }),
    batchWorkspaceSync: (body = {}) => request(adapter, PATHS.batch, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, confirm: true }) }),
    reconcile: () => request(adapter, PATHS.reconcile, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) }),
    spawnSession: (body = {}) => request(adapter, PATHS.spawn, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, confirm: true }) }),
    bridgePaneToNative: (paneId) => {
      const cleanId = paneId && typeof paneId === 'object' ? (paneId.paneId ?? paneId.id ?? '') : paneId
      return request(adapter, PATHS.bridgePane, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paneId: String(cleanId ?? '').trim() }) })
    },
    switchEngine: (body = {}) => request(adapter, PATHS.switchEngine, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, confirm: true }) }),
    cleanupWorkspaces: () => request(adapter, PATHS.cleanup, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) }),
  }
  const methods = domainMethods(adapter, [
    'getWorkspaceSyncPrefs',
    'saveWorkspaceSyncPrefs',
    'hideWorkspaceSyncItem',
    'unhideWorkspaceSyncItem',
    'getWorkspaceSyncBindings',
    'saveWorkspaceTag',
    'deleteWorkspaceTag',
    'updateWorkspaceMeta',
    'batchWorkspaceSync',
    'reconcileWorkspaceSync',
    'spawnWorkspaceSession',
    'bridgePaneToNative',
    'switchWorkspaceEngine',
    'cleanupWorkspaces',
  ])
  return {
    getPrefs: typeof adapter?.getWorkspaceSyncPrefs === 'function' ? methods.getWorkspaceSyncPrefs : fallback.getPrefs,
    savePrefs: typeof adapter?.saveWorkspaceSyncPrefs === 'function' ? methods.saveWorkspaceSyncPrefs : fallback.savePrefs,
    hideItem: typeof adapter?.hideWorkspaceSyncItem === 'function' ? methods.hideWorkspaceSyncItem : fallback.hideItem,
    unhideItem: typeof adapter?.unhideWorkspaceSyncItem === 'function' ? methods.unhideWorkspaceSyncItem : fallback.unhideItem,
    getBindings: typeof adapter?.getWorkspaceSyncBindings === 'function' ? methods.getWorkspaceSyncBindings : fallback.getBindings,
    saveWorkspaceTag: typeof adapter?.saveWorkspaceTag === 'function' ? methods.saveWorkspaceTag : fallback.saveWorkspaceTag,
    deleteWorkspaceTag: typeof adapter?.deleteWorkspaceTag === 'function' ? methods.deleteWorkspaceTag : fallback.deleteWorkspaceTag,
    updateWorkspaceMeta: typeof adapter?.updateWorkspaceMeta === 'function' ? methods.updateWorkspaceMeta : fallback.updateWorkspaceMeta,
    batchWorkspaceSync: typeof adapter?.batchWorkspaceSync === 'function' ? methods.batchWorkspaceSync : fallback.batchWorkspaceSync,
    reconcile: typeof adapter?.reconcileWorkspaceSync === 'function' ? methods.reconcileWorkspaceSync : fallback.reconcile,
    spawnSession: typeof adapter?.spawnWorkspaceSession === 'function' ? methods.spawnWorkspaceSession : fallback.spawnSession,
    bridgePaneToNative: typeof adapter?.bridgePaneToNative === 'function' ? methods.bridgePaneToNative : fallback.bridgePaneToNative,
    switchEngine: typeof adapter?.switchWorkspaceEngine === 'function' ? methods.switchWorkspaceEngine : fallback.switchEngine,
    cleanupWorkspaces: typeof adapter?.cleanupWorkspaces === 'function' ? methods.cleanupWorkspaces : fallback.cleanupWorkspaces,
  }
}
