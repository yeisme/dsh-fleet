import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { clockStore } from './clock.js'
import { selectCapabilities, selectCounts, selectPane, selectPaneIds, selectPlanet, selectPlanets } from './selectors.js'

const identity = (value) => value
const defaultSubscribe = () => () => {}

/** React 18 selector hook over an EntityStore-like external store. */
export function useFleetSelector(selector = identity, equalityFn = Object.is, store) {
  const source = store ?? globalThis.__fleetEntityStore
  if (!source) return selector({})
  const cache = useRef({ snapshot: null, selected: undefined })
  const getSelected = () => {
    const snapshot = source.getSnapshot()
    if (cache.current.snapshot !== snapshot) {
      const selected = selector(snapshot)
      if (!cache.current.snapshot || !equalityFn(cache.current.selected, selected)) cache.current.selected = selected
      cache.current.snapshot = snapshot
    }
    return cache.current.selected
  }
  return useSyncExternalStore(source.subscribe.bind(source), getSelected, getSelected)
}
export const usePane = (id, store) => useFleetSelector(selectPane(id), Object.is, store)
export const usePaneIds = (filter, store) => useFleetSelector(selectPaneIds(filter), Object.is, store)
export const useCounts = (store) => useFleetSelector(selectCounts, Object.is, store)
export const usePlanets = (store) => useFleetSelector(selectPlanets, Object.is, store)
export const usePlanet = (id, store) => useFleetSelector(selectPlanet(id), Object.is, store)
export const useCapabilities = (store) => useFleetSelector(selectCapabilities, Object.is, store)
export const useClockNow = () => useSyncExternalStore(clockStore.subscribe, clockStore.getSnapshot, clockStore.getSnapshot)

/** Deduplicated, visibility-aware polling hook for non-entity SDK resources (RFC-03 §4.1). */
export function useResource(loader, { refreshMs = 0, pauseWhenHidden = true, enabled = true, initialData = null } = {}) {
  const [state, setState] = useState({ data: initialData, loading: Boolean(enabled), error: null, updatedAt: null })
  const loaderRef = useRef(loader)
  loaderRef.current = loader
  const inFlightRef = useRef(false)
  const backoffRef = useRef(0)

  const refresh = useCallback(async () => {
    if (!enabled || inFlightRef.current || typeof loaderRef.current !== 'function') return
    if (pauseWhenHidden && typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    inFlightRef.current = true
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null
    try {
      const data = await loaderRef.current({ signal: ctrl?.signal })
      backoffRef.current = 0
      setState({ data, loading: false, error: null, updatedAt: Date.now() })
    } catch (error) {
      backoffRef.current = Math.min(30000, backoffRef.current ? backoffRef.current * 2 : 1000)
      setState((prev) => ({ ...prev, loading: false, error }))
    } finally {
      inFlightRef.current = false
    }
  }, [enabled, pauseWhenHidden])

  useEffect(() => {
    if (!enabled) return undefined
    let active = true
    let timer = null
    const schedule = () => {
      if (!active || refreshMs <= 0) return
      const delay = backoffRef.current > 0 ? Math.max(refreshMs, backoffRef.current) : refreshMs
      timer = setTimeout(async () => {
        if (!active) return
        await refresh()
        schedule()
      }, delay)
    }
    void refresh().then(schedule)
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') void refresh()
    }
    if (pauseWhenHidden && typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    return () => {
      active = false
      if (timer) clearTimeout(timer)
      if (pauseWhenHidden && typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, refreshMs, pauseWhenHidden, refresh])

  return { ...state, refresh }
}

export { defaultSubscribe }
