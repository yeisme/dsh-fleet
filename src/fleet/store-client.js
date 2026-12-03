/** Compatibility store facade. Entity data is normalized in EntityStore while UI callers retain the legacy snapshot shape. */
import { useSyncExternalStore } from 'react'
import { summarizeAttention } from '../../shared/fleet/attention.js'
import { LiveTransport } from './transport.js'
import { EntityStore } from '../state/entity-store.js'

/** The ONE place the read cursor lives: `{ [paneId]: last read completionSeq }`. */
export const SEEN_STORAGE_KEY = 'dsh-fleet:seen:v1'
/** The Fleet page used to keep a second, private copy under this key. loadSeenMap() folds it into SEEN_STORAGE_KEY once. */
export const LEGACY_SEEN_STORAGE_KEY = 'dsh-fleet:seen-completions'
const IDLE_DISCONNECT_MS = 3000

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const markOf = (map, paneId) => (Object.hasOwn(map, paneId) && Number.isFinite(map[paneId]) ? map[paneId] : 0)
function defaultStorage() { try { return globalThis.localStorage ?? null } catch { return null } }

/** Keeps what a read cursor can be: a pane id mapped to a finite, non-negative number. Everything else is dropped. */
function cleanSeenMap(raw) {
  const clean = {}
  if (!isPlainObject(raw)) return clean
  for (const [paneId, mark] of Object.entries(raw)) if (typeof mark === 'number' && Number.isFinite(mark) && mark >= 0) clean[paneId] = mark
  return clean
}
/** A pane's cursor is the furthest any copy of it got: reading is never undone by merging an older copy. */
function mergeSeenMaps(...maps) {
  const merged = {}
  for (const map of maps) for (const [paneId, mark] of Object.entries(map)) if (!Object.hasOwn(merged, paneId) || mark > merged[paneId]) merged[paneId] = mark
  return merged
}
/** undefined: the key is not in storage. `{}`: it is there but holds nothing usable. */
function readSeenRecord(storage, key) {
  let raw
  try { raw = storage.getItem(key) } catch { return undefined }
  if (raw === null || raw === undefined) return undefined
  try { return cleanSeenMap(JSON.parse(raw)) } catch { return {} }
}

/**
 * The saved seen map. First load also migrates the old Fleet page key: both maps are merged (the larger cursor per pane
 * wins), written to SEEN_STORAGE_KEY, and only then is the old key removed. If that write fails the old key stays and the
 * next load folds it in again (the merge is idempotent).
 */
export function loadSeenMap(storage = defaultStorage()) {
  if (!storage) return {}
  const current = readSeenRecord(storage, SEEN_STORAGE_KEY) ?? {}
  const legacy = readSeenRecord(storage, LEGACY_SEEN_STORAGE_KEY)
  if (legacy === undefined) return current
  const merged = mergeSeenMaps(current, legacy)
  try {
    storage.setItem(SEEN_STORAGE_KEY, JSON.stringify(merged))
    storage.removeItem(LEGACY_SEEN_STORAGE_KEY)
  } catch { /* storage is full or blocked: keep the old key for the next load */ }
  return merged
}
export function saveSeenMap(map, storage = defaultStorage()) { try { storage?.setItem(SEEN_STORAGE_KEY, JSON.stringify(map)) } catch { /* ignore */ } }

/**
 * The seen map as an external store. Immutable updates: every change is a new object, so identity says "changed".
 * Independent of any transport, so any UI can read and mark without starting a Fleet connection.
 */
export function createSeenStore({ storage = defaultStorage() } = {}) {
  let seen = loadSeenMap(storage)
  const listeners = new Set()
  const commit = (next) => { seen = next; saveSeenMap(seen, storage); for (const listener of [...listeners]) { try { listener() } catch {} } }
  return {
    getSnapshot: () => seen,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    markSeen(paneId, completionSeq) {
      if (!paneId || typeof completionSeq !== 'number' || !Number.isFinite(completionSeq) || markOf(seen, paneId) >= completionSeq) return
      commit({ ...seen, [paneId]: completionSeq })
    },
    setSeenMap(nextSeen) { if (isPlainObject(nextSeen)) commit(cleanSeenMap(nextSeen)) },
  }
}
let sharedSeenStore = null
export function getSharedSeenStore() { if (!sharedSeenStore) sharedSeenStore = createSeenStore(); return sharedSeenStore }
/** `{ seen, markSeen, setSeenMap, store }` from the shared seen store (or the one passed), re-rendering when it changes. */
export function useSeenMap(store = getSharedSeenStore()) {
  const seen = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  return { seen, markSeen: store.markSeen, setSeenMap: store.setSeenMap, store }
}

export function createFleetClientStore({ transport = new LiveTransport(), seenStore = createSeenStore() } = {}) {
  const entityStore = new EntityStore()
  let state = null
  // The summary is the one shared definition (shared/fleet/attention.js). The host's clock, when the state carries it,
  // keeps the stalled count identical to the host's own `stalled` flags whatever the browser's clock says.
  const build = () => {
    const seen = seenStore.getSnapshot()
    return { state, seen, summary: summarizeAttention({ panes: state?.panes ?? [], seen, now: Number.isFinite(state?.now) ? state.now : Date.now() }) }
  }
  let snapshot = build()
  const listeners = new Set()
  let unsubTransport = null, unsubSeen = null, stopTimer = null
  const emit = () => { snapshot = build(); for (const listener of listeners) { try { listener() } catch {} } }
  // A seen change made while nobody listens is not announced to anyone, so the snapshot notices it by identity instead.
  const getSnapshot = () => (snapshot.seen === seenStore.getSnapshot() ? snapshot : (snapshot = build()))
  const update = (next) => { if (!next) return; state = next; entityStore.applySnapshot(next); globalThis.__fleetEntityStore = entityStore; emit() }
  const ensureRunning = () => {
    if (stopTimer !== null) { clearTimeout(stopTimer); stopTimer = null }
    if (unsubTransport) return
    unsubSeen = seenStore.subscribe(emit)
    unsubTransport = transport.subscribe(update)
  }
  const scheduleStop = () => { if (listeners.size || stopTimer) return; stopTimer = setTimeout(() => { stopTimer = null; if (listeners.size) return; unsubSeen?.(); unsubSeen = null; unsubTransport?.(); unsubTransport = null; transport.stop?.(); transport.close?.() }, IDLE_DISCONNECT_MS) }
  return {
    transport, entityStore, seenStore, getSnapshot,
    subscribe(listener) { listeners.add(listener); ensureRunning(); return () => { listeners.delete(listener); scheduleStop() } },
    markSeen: (paneId, completionSeq) => seenStore.markSeen(paneId, completionSeq),
    setSeenMap: (nextSeen) => seenStore.setSeenMap(nextSeen),
    async refresh() { try { update(await transport.getState()) } catch {} },
  }
}
let sharedStore = null
export function getSharedFleetStore() { if (!sharedStore) sharedStore = createFleetClientStore({ seenStore: getSharedSeenStore() }); return sharedStore }
export function createFleetStore(options) { return createFleetClientStore(options) }
export function useFleetStore(store = getSharedFleetStore()) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  return { ...snap, store }
}
