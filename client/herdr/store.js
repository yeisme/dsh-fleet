/**
 * Lightweight reactive store for Herdr external agents (local + SSH remote) + seen state.
 * Compatible with React's `useSyncExternalStore`.
 */
import { useSyncExternalStore } from 'react'

const SEEN_STORAGE_KEY = 'dsh-fleet:seen:v2'

function loadSeenMap() {
  try {
    const raw = globalThis.localStorage?.getItem(SEEN_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function saveSeenMap(map) {
  try {
    globalThis.localStorage?.setItem(SEEN_STORAGE_KEY, JSON.stringify(map))
  } catch {}
}

export function createHerdrStore(sdk) {
  let state = {
    machines: [],
    workspaces: [],
    agents: [],
    discoveredMachines: [],
    writePolicy: 'dsh-only',
    localOnline: false,
    updatedAt: 0,
    loaded: false,
    error: null,
    seenMap: loadSeenMap(),
    selectedUid: null,
  }

  const listeners = new Set()
  let stopSse = null

  function publish(patch) {
    state = { ...state, ...patch }
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  function applyStatePayload(data) {
    if (!data || typeof data !== 'object') return
    const agents = Array.isArray(data.agents) ? data.agents : []
    // Auto-seed initial seen watermark for already-idle agents on first load so fresh open isn't flooded with stale unread badges
    const seenMap = { ...state.seenMap }
    let seenDirty = false
    for (const a of agents) {
      if (a.uid && seenMap[a.uid] === undefined && a.completionSeq > 0) {
        seenMap[a.uid] = a.completionSeq
        seenDirty = true
      }
    }
    if (seenDirty) saveSeenMap(seenMap)

    publish({
      machines: Array.isArray(data.machines) ? data.machines : state.machines,
      workspaces: Array.isArray(data.workspaces) ? data.workspaces : state.workspaces,
      agents,
      discoveredMachines: Array.isArray(data.discoveredMachines) ? data.discoveredMachines : state.discoveredMachines,
      writePolicy: data.writePolicy || state.writePolicy,
      localOnline: Boolean(data.localOnline),
      updatedAt: data.updatedAt || Date.now(),
      loaded: true,
      error: data.error || null,
      seenMap,
    })
  }

  async function refresh(params) {
    try {
      const res = await sdk.getHerdrState(params)
      applyStatePayload(res)
      return res
    } catch (err) {
      publish({ loaded: true, error: String(err?.message ?? err) })
      return null
    }
  }

  function start() {
    if (stopSse) return stopSse
    stopSse = sdk.subscribeHerdrState({
      state: (data) => applyStatePayload(data),
    })
    return () => {
      stopSse?.()
      stopSse = null
    }
  }

  function selectAgent(uid) {
    const agent = state.agents.find((a) => a.uid === uid)
    const seenMap = { ...state.seenMap }
    if (agent && agent.completionSeq > 0 && (seenMap[uid] || 0) < agent.completionSeq) {
      seenMap[uid] = agent.completionSeq
      saveSeenMap(seenMap)
    }
    publish({ selectedUid: uid, seenMap })
  }

  function markSeen(uid, completionSeq) {
    if (!uid || !completionSeq) return
    if ((state.seenMap[uid] || 0) >= completionSeq) return
    const seenMap = { ...state.seenMap, [uid]: completionSeq }
    saveSeenMap(seenMap)
    publish({ seenMap })
  }

  return {
    sdk,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    getSnapshot() { return state },
    refresh,
    start,
    selectAgent,
    markSeen,
  }
}

export function useHerdrState(store) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
