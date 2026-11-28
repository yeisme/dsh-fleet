/** Compatibility store facade. Entity data is normalized in EntityStore while UI callers retain the legacy snapshot shape. */
import { useSyncExternalStore } from 'react'
import { isUnread } from '../../shared/fleet/attention.js'
import { LiveTransport } from './transport.js'
import { EntityStore } from '../state/entity-store.js'

const SEEN_STORAGE_KEY = 'dsh-fleet:seen:v1'
const IDLE_DISCONNECT_MS = 3000

export function loadSeenMap() {
  try { const raw = globalThis.localStorage?.getItem(SEEN_STORAGE_KEY); const parsed = raw ? JSON.parse(raw) : {}; return parsed && typeof parsed === 'object' ? parsed : {} } catch { return {} }
}
export function saveSeenMap(map) { try { globalThis.localStorage?.setItem(SEEN_STORAGE_KEY, JSON.stringify(map)) } catch { /* ignore */ } }
function computeAttentionSummary(state, seen) {
  const panes = state?.panes ?? []
  let blocked = 0, unread = 0, working = 0, agents = 0
  for (const pane of panes) { if (!pane?.agent) continue; agents++; if (pane.status === 'blocked') blocked++; else if (isUnread(pane, seen)) unread++; else if (pane.status === 'working') working++ }
  return { blocked, unread, working, agents }
}

export function createFleetClientStore({ transport = new LiveTransport() } = {}) {
  const entityStore = new EntityStore()
  let state = null
  let seen = loadSeenMap()
  let snapshot = { state, seen, summary: computeAttentionSummary(state, seen) }
  const listeners = new Set()
  let unsubTransport = null, stopTimer = null
  const emit = () => { snapshot = { state, seen, summary: computeAttentionSummary(state, seen) }; for (const listener of listeners) { try { listener() } catch {} } }
  const update = (next) => { if (!next) return; state = next; entityStore.applySnapshot(next); globalThis.__fleetEntityStore = entityStore; emit() }
  const ensureRunning = () => {
    if (stopTimer !== null) { clearTimeout(stopTimer); stopTimer = null }
    if (unsubTransport) return
    unsubTransport = transport.subscribe(update)
  }
  const scheduleStop = () => { if (listeners.size || stopTimer) return; stopTimer = setTimeout(() => { stopTimer = null; if (listeners.size) return; unsubTransport?.(); unsubTransport = null; transport.stop?.(); transport.close?.() }, IDLE_DISCONNECT_MS) }
  return {
    transport, entityStore, getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); ensureRunning(); return () => { listeners.delete(listener); scheduleStop() } },
    markSeen(paneId, completionSeq) { if (!paneId || typeof completionSeq !== 'number' || (seen[paneId] ?? 0) >= completionSeq) return; seen = { ...seen, [paneId]: completionSeq }; saveSeenMap(seen); emit() },
    setSeenMap(nextSeen) { if (!nextSeen || typeof nextSeen !== 'object') return; seen = { ...nextSeen }; saveSeenMap(seen); emit() },
    async refresh() { try { update(await transport.getState()) } catch {} },
  }
}
let sharedStore = null
export function getSharedFleetStore() { if (!sharedStore) sharedStore = createFleetClientStore(); return sharedStore }
export function createFleetStore(options) { return createFleetClientStore(options) }
export function useFleetStore(store = getSharedFleetStore()) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  return { ...snap, store }
}
