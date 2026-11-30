import { domainMethods } from './_factory.js'

const PATHS = Object.freeze({ prefs: '/workspace-sync/prefs', hide: '/workspace-sync/hide', unhide: '/workspace-sync/unhide' })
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
  }
  const methods = domainMethods(adapter, ['getWorkspaceSyncPrefs', 'saveWorkspaceSyncPrefs', 'hideWorkspaceSyncItem', 'unhideWorkspaceSyncItem'])
  return {
    getPrefs: typeof adapter?.getWorkspaceSyncPrefs === 'function' ? methods.getWorkspaceSyncPrefs : fallback.getPrefs,
    savePrefs: typeof adapter?.saveWorkspaceSyncPrefs === 'function' ? methods.saveWorkspaceSyncPrefs : fallback.savePrefs,
    hideItem: typeof adapter?.hideWorkspaceSyncItem === 'function' ? methods.hideWorkspaceSyncItem : fallback.hideItem,
    unhideItem: typeof adapter?.unhideWorkspaceSyncItem === 'function' ? methods.unhideWorkspaceSyncItem : fallback.unhideItem,
  }
}
