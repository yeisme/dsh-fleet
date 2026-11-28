import { useSyncExternalStore } from 'react'

export const LENSES = Object.freeze(['canvas', 'planets', 'worktrees', 'tabs', 'hosts'])
export const DETAILS = Object.freeze(['project', 'worktree', 'agent'])
const makeFilters = () => ({ hosts: new Set(), agents: new Set(), tones: new Set(), linkKinds: new Set() })
const makeState = () => ({ lens: 'canvas', selection: new Set(), hover: null, focus: null, filters: makeFilters(), detail: 'project', collapsed: new Set(), viewport: Object.fromEntries(LENSES.map((lens) => [lens, { x: 0, y: 0, k: 1 }])) })
let state = makeState()
const listeners = new Set()
const emit = () => listeners.forEach((listener) => listener())
const toSet = (value) => new Set(value instanceof Set || Array.isArray(value) ? value : [])

export const topologyScope = {
  getSnapshot: () => state,
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  setLens(lens) { if (LENSES.includes(lens)) { state = { ...state, lens }; emit() } },
  setSelection(selection) { state = { ...state, selection: toSet(selection) }; emit() },
  toggleSelection(id) { const selection = toSet(state.selection); selection.has(id) ? selection.delete(id) : selection.add(id); state = { ...state, selection }; emit() },
  clearSelection() { state = { ...state, selection: new Set() }; emit() },
  setHover(hover) { state = { ...state, hover: hover || null }; emit() },
  setFocus(focus) { state = { ...state, focus: focus || null }; emit() },
  setDetail(detail) { if (DETAILS.includes(detail)) { state = { ...state, detail }; emit() } },
  setFilters(filters = {}) { state = { ...state, filters: { ...state.filters, ...filters, hosts: toSet(filters.hosts ?? state.filters.hosts), agents: toSet(filters.agents ?? state.filters.agents), tones: toSet(filters.tones ?? state.filters.tones), linkKinds: toSet(filters.linkKinds ?? state.filters.linkKinds) } }; emit() },
  toggleCollapsed(id) { const collapsed = toSet(state.collapsed); collapsed.has(id) ? collapsed.delete(id) : collapsed.add(id); state = { ...state, collapsed }; emit() },
  setViewport(lens, viewport = {}) { if (LENSES.includes(lens)) { state = { ...state, viewport: { ...state.viewport, [lens]: { ...state.viewport[lens], ...viewport } } }; emit() } },
  reset() { state = makeState(); emit() },
}
export function useTopologyScope() { return useSyncExternalStore(topologyScope.subscribe, topologyScope.getSnapshot, topologyScope.getSnapshot) }
