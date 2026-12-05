/**
 * Lightweight reactive store for ACP presets, session bindings, and History Picker modal state.
 * Compatible with React's `useSyncExternalStore`.
 */
import { useSyncExternalStore } from 'react'

export function createAcpStore(sdk) {
  let state = {
    presets: [],
    bindings: new Map(), // sessionId -> binding
    loaded: false,
    picker: { open: false, workspaceId: null, cwd: '', query: '' },
    handoff: { open: false, sessionId: null, cwd: '' },
    dismissedSummaryAlerts: new Set(),
  }
  const listeners = new Set()
  let stopSse = null

  function emit() {
    state = { ...state }
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  function applyBindingsList(list) {
    const next = new Map()
    for (const b of Array.isArray(list) ? list : []) {
      if (b?.sessionId) next.set(b.sessionId, b)
    }
    state = { ...state, bindings: next, loaded: true }
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  function upsertBinding(binding) {
    if (!binding?.sessionId) return
    const next = new Map(state.bindings)
    next.set(binding.sessionId, binding)
    state = { ...state, bindings: next, loaded: true }
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  async function refresh() {
    try {
      const [pRes, bRes] = await Promise.all([sdk.getAcpPresets(), sdk.getAcpBindings()])
      const next = new Map()
      for (const b of bRes?.bindings || []) {
        if (b?.sessionId) next.set(b.sessionId, b)
      }
      state = {
        ...state,
        presets: Array.isArray(pRes?.presets) ? pRes.presets : [],
        bindings: next,
        loaded: true,
      }
      for (const fn of listeners) {
        try { fn() } catch {}
      }
    } catch {
      // Keep previous snapshot on transient errors
    }
  }

  function start() {
    if (stopSse) return stopSse
    void refresh()
    stopSse = sdk.subscribeAcp({
      snapshot: (data) => {
        const next = new Map()
        for (const b of data?.bindings || []) {
          if (b?.sessionId) next.set(b.sessionId, b)
        }
        state = {
          ...state,
          presets: Array.isArray(data?.presets) ? data.presets : state.presets,
          bindings: next,
          loaded: true,
        }
        for (const fn of listeners) {
          try { fn() } catch {}
        }
      },
      presets: (presets) => {
        if (!Array.isArray(presets)) return
        state = { ...state, presets }
        emit()
      },
      bindings: (bindings) => applyBindingsList(bindings),
      binding: (binding) => upsertBinding(binding),
    })
    return () => {
      stopSse?.()
      stopSse = null
    }
  }

  function openHistoryPicker({ workspaceId = null, cwd = '', query = '' } = {}) {
    state = { ...state, picker: { open: true, workspaceId, cwd, query } }
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  function closeHistoryPicker() {
    if (!state.picker.open) return
    state = { ...state, picker: { open: false, workspaceId: null, cwd: '', query: '' } }
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  function openHandoffModal({ sessionId = null, cwd = '' } = {}) {
    if (!sessionId) return
    state = { ...state, handoff: { open: true, sessionId, cwd } }
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  function closeHandoffModal() {
    if (!state.handoff.open) return
    state = { ...state, handoff: { open: false, sessionId: null, cwd: '' } }
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  function dismissSummaryAlert(sessionId) {
    const next = new Set(state.dismissedSummaryAlerts)
    next.add(sessionId)
    state = { ...state, dismissedSummaryAlerts: next }
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  const store = {
    sdk,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    getSnapshot() { return state },
    getBinding(sessionId) { return state.bindings.get(sessionId) || null },
    upsertBinding,
    refresh,
    start,
    openHistoryPicker,
    closeHistoryPicker,
    openHandoffModal,
    closeHandoffModal,
    dismissSummaryAlert,
  }

  return store
}

export function useAcpState(store) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
