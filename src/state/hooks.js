import { useRef, useSyncExternalStore } from 'react'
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
export { defaultSubscribe }
