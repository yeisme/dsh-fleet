import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'

export const selectPane = (id) => (state) => state?.panes?.get?.(String(id)) ?? null
export const selectPaneIds = (filter = null) => (state) => {
  const ids = [...(state?.panes?.keys?.() ?? [])]
  return typeof filter === 'function' ? ids.filter((id) => filter(state.panes.get(id), id)) : ids
}
export const selectCounts = (state) => state?.counts ?? {}
export const selectPlanets = (state) => state?.planetaryState ?? null
export const selectPlanet = (id) => (state) => (state?.planetaryState?.projects ?? []).find((item) => String(item.id) === String(id)) ?? null
export const selectCapabilities = (state) => state?.capabilities ?? state?.planetaryState?.capabilities ?? {}
export const selectWorkspace = (id) => (state) => {
  if (id == null) return null
  const key = String(id)
  const direct = state?.workspaces?.get?.(key)
  if (direct) return direct
  const projects = state?.planetaryState?.projects
  if (Array.isArray(projects)) {
    return projects.find((item) => String(item?.id) === key) ?? null
  }
  return null
}

const EMPTY_IDS = Object.freeze([])
const EMPTY_ATTENTION = Object.freeze({
  total: 0,
  agents: 0,
  blocked: 0,
  working: 0,
  stalled: 0,
  done: 0,
  idle: 0,
  attentionCount: 0,
})

function resolveStore(store) {
  return store ?? globalThis.__fleetEntityStore ?? null
}

function arraysShallowEqual(a, b) {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function computeAttentionSummary(state) {
  if (!state) return EMPTY_ATTENTION
  const counts = state.counts && typeof state.counts === 'object' ? state.counts : null
  const panesMap = state.panes instanceof Map ? state.panes : null
  let total = 0
  let agents = 0
  let blocked = 0
  let working = 0
  let stalled = 0
  let done = 0
  let idle = 0

  if (panesMap && panesMap.size > 0) {
    total = panesMap.size
    for (const pane of panesMap.values()) {
      if (!pane || pane.agent === null || pane.agent === undefined) continue
      agents += 1
      if (pane.status === 'blocked') blocked += 1
      else if (pane.status === 'working') {
        if (pane.stalled === true) stalled += 1
        else working += 1
      } else if (pane.status === 'done') done += 1
      else idle += 1
    }
  } else if (counts) {
    agents = Number(counts.agents) || 0
    blocked = Number(counts.blocked) || 0
    working = Number(counts.working) || 0
    stalled = Number(counts.stalled) || 0
    done = Number(counts.done) || 0
    idle = Number(counts.idle) || 0
    total = Number(counts.total) || (agents + (Number(counts.shells) || 0))
  }

  return {
    total,
    agents,
    blocked,
    working,
    stalled,
    done,
    idle,
    attentionCount: blocked + stalled,
  }
}

function attentionSummaryEqual(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.total === b.total
    && a.agents === b.agents
    && a.blocked === b.blocked
    && a.working === b.working
    && a.stalled === b.stalled
    && a.done === b.done
    && a.idle === b.idle
    && a.attentionCount === b.attentionCount
  )
}

const noopSubscribe = () => () => {}

/**
 * Fine-grained React hook subscribing ONLY to a single pane entity in EntityStore.
 * Unrelated pane mutations do not wake or re-render the subscriber.
 */
export function usePaneEntity(paneId, store = undefined) {
  const source = resolveStore(store)
  const key = paneId == null ? null : String(paneId)
  const subscribe = useCallback((listener) => {
    if (!source || key === null) return () => {}
    if (typeof source.subscribeEntity === 'function') {
      return source.subscribeEntity('panes', key, listener)
    }
    return typeof source.subscribe === 'function' ? source.subscribe(listener) : () => {}
  }, [source, key])

  const getSnapshot = useCallback(() => {
    if (!source || key === null) return null
    if (typeof source.getEntity === 'function') return source.getEntity('panes', key)
    return selectPane(key)(source.getSnapshot?.())
  }, [source, key])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/**
 * Fine-grained React hook subscribing to the ordered list of pane IDs in EntityStore.
 * Preserves referential stability when pane membership is unchanged.
 */
export function usePaneIds(filter = null, store = undefined) {
  const source = resolveStore(store)
  const cacheRef = useRef({ snapshot: null, filter: null, ids: EMPTY_IDS })

  const subscribe = useCallback((listener) => {
    if (!source || typeof source.subscribe !== 'function') return () => {}
    return source.subscribe(listener, { slice: 'panes' })
  }, [source])

  const getSnapshot = useCallback(() => {
    if (!source || typeof source.getSnapshot !== 'function') return EMPTY_IDS
    const snapshot = source.getSnapshot()
    if (cacheRef.current.snapshot === snapshot && cacheRef.current.filter === filter) {
      return cacheRef.current.ids
    }
    const nextIds = selectPaneIds(filter)(snapshot)
    if (!arraysShallowEqual(cacheRef.current.ids, nextIds)) {
      cacheRef.current.ids = nextIds
    }
    cacheRef.current.snapshot = snapshot
    cacheRef.current.filter = filter
    return cacheRef.current.ids
  }, [source, filter])

  return useSyncExternalStore(source ? subscribe : noopSubscribe, getSnapshot, getSnapshot)
}

/**
 * Fine-grained React hook for fleet-wide attention counts backed by EntityStore.
 * Only triggers re-render when at least one summary counter actually changes.
 */
export function useAttentionSummary(store = undefined) {
  const source = resolveStore(store)
  const cacheRef = useRef({ snapshot: null, summary: EMPTY_ATTENTION })

  const subscribe = useCallback((listener) => {
    if (!source || typeof source.subscribe !== 'function') return () => {}
    return source.subscribe(listener, { slice: 'panes' })
  }, [source])

  const getSnapshot = useCallback(() => {
    if (!source || typeof source.getSnapshot !== 'function') return EMPTY_ATTENTION
    const snapshot = source.getSnapshot()
    if (cacheRef.current.snapshot === snapshot) return cacheRef.current.summary
    const nextSummary = computeAttentionSummary(snapshot)
    if (!attentionSummaryEqual(cacheRef.current.summary, nextSummary)) {
      cacheRef.current.summary = nextSummary
    }
    cacheRef.current.snapshot = snapshot
    return cacheRef.current.summary
  }, [source])

  return useSyncExternalStore(source ? subscribe : noopSubscribe, getSnapshot, getSnapshot)
}

/**
 * Fine-grained React hook subscribing ONLY to a single workspace entity in EntityStore.
 */
export function useWorkspaceEntity(workspaceId, store = undefined) {
  const source = resolveStore(store)
  const key = workspaceId == null ? null : String(workspaceId)
  const subscribe = useCallback((listener) => {
    if (!source || key === null) return () => {}
    if (typeof source.subscribeEntity === 'function') {
      return source.subscribeEntity('workspaces', key, listener)
    }
    return typeof source.subscribe === 'function' ? source.subscribe(listener) : () => {}
  }, [source, key])

  const getSnapshot = useCallback(() => {
    if (!source || key === null) return null
    if (typeof source.getEntity === 'function') {
      const entity = source.getEntity('workspaces', key)
      if (entity) return entity
    }
    return selectWorkspace(key)(source.getSnapshot?.())
  }, [source, key])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

function isDocumentHidden(doc) {
  if (!doc) return false
  if (typeof doc.visibilityState === 'string') return doc.visibilityState === 'hidden'
  return doc.hidden === true
}

/**
 * Pure, testable visibility-aware adaptive interval controller.
 * Pauses polling completely when `document.visibilityState === 'hidden'` and
 * optionally fires immediately when returning to `'visible'`.
 */
export function createAdaptiveIntervalController(
  callback,
  intervalMs,
  {
    enabled = true,
    pauseWhenHidden = true,
    immediateOnVisible = true,
    immediate = false,
    doc = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
    setIntervalFn = globalThis.setInterval,
    clearIntervalFn = globalThis.clearInterval,
  } = {},
) {
  let timer = null
  let disposed = false
  let paused = false

  const clearTimer = () => {
    if (timer !== null) {
      clearIntervalFn(timer)
      timer = null
    }
  }

  const startTimer = () => {
    if (disposed || !enabled || !Number.isFinite(intervalMs) || intervalMs <= 0) return
    if (timer !== null) return
    timer = setIntervalFn(() => {
      if (disposed) return
      if (pauseWhenHidden && isDocumentHidden(doc)) {
        paused = true
        clearTimer()
        return
      }
      callback?.()
    }, intervalMs)
  }

  const onVisibilityChange = () => {
    if (disposed || !enabled || !pauseWhenHidden) return
    if (isDocumentHidden(doc)) {
      paused = true
      clearTimer()
    } else {
      const wasPaused = paused || timer === null
      paused = false
      if (wasPaused && immediateOnVisible) {
        callback?.()
      }
      startTimer()
    }
  }

  if (enabled && Number.isFinite(intervalMs) && intervalMs > 0) {
    if (pauseWhenHidden && doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', onVisibilityChange)
    }
    if (pauseWhenHidden && isDocumentHidden(doc)) {
      paused = true
    } else {
      if (immediate) callback?.()
      startTimer()
    }
  }

  return {
    isRunning: () => timer !== null,
    isPaused: () => paused,
    dispose() {
      if (disposed) return
      disposed = true
      clearTimer()
      if (pauseWhenHidden && doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('visibilitychange', onVisibilityChange)
      }
    },
  }
}

/**
 * Visibility-aware adaptive polling hook. Background tabs perform ZERO polling.
 */
export function useAdaptiveInterval(
  callback,
  intervalMs,
  { enabled = true, pauseWhenHidden = true, immediateOnVisible = true, immediate = false } = {},
) {
  const callbackRef = useRef(callback)
  callbackRef.current = callback

  useEffect(() => {
    if (!enabled || !Number.isFinite(intervalMs) || intervalMs <= 0) return undefined
    const controller = createAdaptiveIntervalController(
      () => callbackRef.current?.(),
      intervalMs,
      { enabled, pauseWhenHidden, immediateOnVisible, immediate },
    )
    return () => controller.dispose()
  }, [enabled, intervalMs, pauseWhenHidden, immediateOnVisible, immediate])
}
