/**
 * Shared singleton client store for Fleet state across all DSH surfaces:
 * Left Nav Icon (`sidebar.panellist`), Composer Chips (`conversation.input.left/right`),
 * Main Page (`main`), Right Sidebar Pane (`sidebar.right.pane.tab`), and Tab Title.
 *
 * Keeps ONE `/plugin/fleet/stream` EventSource open for the entire page, ref-counted
 * with a short disconnect grace period so switching panels never flaps the stream.
 */
import { useEffect, useState } from 'react'
import { isUnread } from '../../lib/fleet/attention.js'
import { LiveTransport } from './transport.js'

const SEEN_STORAGE_KEY = 'dsh-fleet:seen:v1'
const IDLE_DISCONNECT_MS = 3000

export function loadSeenMap() {
  try {
    const raw = globalThis.localStorage?.getItem(SEEN_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function saveSeenMap(map) {
  try {
    globalThis.localStorage?.setItem(SEEN_STORAGE_KEY, JSON.stringify(map))
  } catch { /* ignore storage quota errors */ }
}

function computeAttentionSummary(state, seen) {
  const panes = state?.panes ?? []
  let blocked = 0
  let unread = 0
  let working = 0
  let agents = 0
  for (const pane of panes) {
    if (pane?.agent === null) continue
    agents += 1
    if (pane.status === 'blocked') blocked += 1
    else if (isUnread(pane, seen)) unread += 1
    else if (pane.status === 'working') working += 1
  }
  return { blocked, unread, working, agents }
}

export function createFleetClientStore({ transport = new LiveTransport() } = {}) {
  let state = null
  let seen = loadSeenMap()
  let snapshot = { state, seen, summary: computeAttentionSummary(state, seen) }
  const listeners = new Set()
  let unsubTransport = null
  let stopTimer = null

  function emit() {
    snapshot = { state, seen, summary: computeAttentionSummary(state, seen) }
    for (const listener of listeners) {
      try { listener(snapshot) } catch { /* isolate subscriber errors */ }
    }
  }

  function ensureRunning() {
    if (stopTimer !== null) {
      clearTimeout(stopTimer)
      stopTimer = null
    }
    if (unsubTransport !== null) return
    unsubTransport = transport.subscribe((nextState) => {
      state = nextState
      emit()
    })
    if (typeof transport.start === 'function') {
      transport.start()
    }
  }

  function scheduleStopIfEmpty() {
    if (listeners.size > 0 || stopTimer !== null) return
    stopTimer = setTimeout(() => {
      stopTimer = null
      if (listeners.size > 0) return
      if (unsubTransport !== null) {
        try { unsubTransport() } catch { /* ignore */ }
        unsubTransport = null
      }
      try {
        if (typeof transport.stop === 'function') transport.stop()
        else if (typeof transport.close === 'function') transport.close()
      } catch { /* ignore */ }
    }, IDLE_DISCONNECT_MS)
  }

  return {
    get transport() {
      return transport
    },
    getSnapshot() {
      return snapshot
    },
    subscribe(listener) {
      listeners.add(listener)
      ensureRunning()
      return () => {
        listeners.delete(listener)
        scheduleStopIfEmpty()
      }
    },
    markSeen(paneId, completionSeq) {
      if (!paneId || typeof completionSeq !== 'number') return
      if ((seen[paneId] ?? 0) >= completionSeq) return
      seen = { ...seen, [paneId]: completionSeq }
      saveSeenMap(seen)
      emit()
    },
    setSeenMap(nextSeen) {
      if (!nextSeen || typeof nextSeen !== 'object') return
      seen = { ...nextSeen }
      saveSeenMap(seen)
      emit()
    },
    async refresh() {
      if (typeof transport.getState === 'function') {
        try {
          const next = await transport.getState()
          if (next) {
            state = next
            emit()
          }
        } catch { /* keep last known state */ }
      }
    },
  }
}

let sharedStore = null

export function getSharedFleetStore() {
  if (sharedStore === null) sharedStore = createFleetClientStore()
  return sharedStore
}

export function useFleetStore(store = getSharedFleetStore()) {
  const [snap, setSnap] = useState(() => store.getSnapshot())
  useEffect(() => {
    setSnap(store.getSnapshot())
    return store.subscribe(setSnap)
  }, [store])
  return { ...snap, store }
}
