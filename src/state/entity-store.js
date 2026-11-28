import { derivePlanets } from '../../shared/contracts/planet-kernel.js'

const MAP_SLICES = ['panes', 'workspaces', 'hosts', 'projects', 'worktrees', 'edges', 'conflicts', 'metrics', 'machines', 'blueprints']
const array = (value) => Array.isArray(value) ? value : []
const cloneMap = (value) => value instanceof Map ? new Map(value) : new Map()
const idOf = (item, fallback) => item && typeof item === 'object' && item.id != null ? String(item.id) : fallback

function mapFrom(value) {
  if (value instanceof Map) return new Map(value)
  const result = new Map()
  for (const [index, item] of array(value).entries()) {
    const id = idOf(item, String(index))
    result.set(id, item)
  }
  return result
}

function mapToObject(map) {
  return Object.fromEntries(map.entries())
}

/** Normalized external store for Fleet entities and revisioned deltas. */
export class EntityStore {
  constructor(initial = {}) {
    this.listeners = new Set()
    this.entityListeners = new Map()
    this.sliceVersions = Object.fromEntries(MAP_SLICES.map((name) => [name, 0]))
    this.entityVersions = new Map()
    this.state = this._emptyState()
    if (initial && Object.keys(initial).length > 0) this.applySnapshot(initial)
  }

  _emptyState() {
    const state = { revision: 0, counts: {}, capabilities: {}, planetaryState: null }
    for (const name of MAP_SLICES) state[name] = new Map()
    return state
  }

  getSnapshot() { return this.state }
  getSlice(name) { return this.state[name] instanceof Map ? this.state[name] : undefined }
  getEntity(slice, id) { return this.getSlice(slice)?.get(String(id)) ?? null }

  subscribe(listener, options = {}) {
    const entry = { listener, slice: options.slice ?? null, entityId: options.entityId == null ? null : String(options.entityId) }
    this.listeners.add(entry)
    return () => this.listeners.delete(entry)
  }

  subscribeEntity(slice, id, listener) { return this.subscribe(listener, { slice, entityId: id }) }

  _emit(changedSlices, changedIds) {
    for (const entry of this.listeners) {
      if (entry.slice && !changedSlices.has(entry.slice)) continue
      if (entry.entityId != null && !changedIds.has(entry.entityId)) continue
      try { entry.listener() } catch { /* isolate subscribers */ }
    }
  }

  _replaceSlice(name, value, changedSlices, changedIds) {
    const next = mapFrom(value)
    const previous = this.state[name]
    const ids = new Set([...previous.keys(), ...next.keys()])
    for (const id of ids) {
      if (previous.get(id) !== next.get(id)) {
        changedIds.add(id)
        this.entityVersions.set(`${name}:${id}`, (this.entityVersions.get(`${name}:${id}`) ?? 0) + 1)
      }
    }
    if (ids.size > 0 || previous.size !== next.size) {
      this.state[name] = next
      this.sliceVersions[name] += 1
      changedSlices.add(name)
    }
  }

  applySnapshot(input = {}) {
    const state = input?.state && !input.panes ? input.state : input
    const changedSlices = new Set()
    const changedIds = new Set()
    for (const name of MAP_SLICES) {
      const source = state?.[name] ?? (name === 'panes' ? [] : undefined)
      if (source !== undefined) this._replaceSlice(name, source, changedSlices, changedIds)
    }
    this.state.revision = Number.isInteger(state?.revision) ? state.revision : this.state.revision
    this.state.counts = state?.counts && typeof state.counts === 'object' ? state.counts : this.state.counts
    this.state.capabilities = state?.capabilities && typeof state.capabilities === 'object' ? state.capabilities : this.state.capabilities
    if (state?.planets || state?.planetaryState) this.state.planetaryState = state.planets ?? state.planetaryState
    else if (!this.state.planetaryState) this.state.planetaryState = derivePlanets({ ...state, panes: [...this.state.panes.values()] })
    this.state = { ...this.state }
    this._emit(changedSlices, changedIds)
    return { changedPaneIds: this._changedPaneIds(changedSlices, changedIds), removedPaneIds: [], changedSlices: [...changedSlices] }
  }

  applyDelta(delta = {}) {
    const changedSlices = new Set()
    const changedIds = new Set()
    const paneChanges = new Set()
    const paneRemovals = new Set(array(delta.removePaneIds).map(String))
    const panes = new Map(this.state.panes)
    for (const pane of array(delta.upsertPanes)) {
      if (!pane?.id) continue
      panes.set(String(pane.id), pane); changedIds.add(String(pane.id)); paneChanges.add(String(pane.id))
    }
    for (const id of paneRemovals) { panes.delete(id); changedIds.add(id); paneChanges.add(id) }
    if (delta.upsertPanes || delta.removePaneIds) this._replaceSlice('panes', panes, changedSlices, changedIds)
    for (const name of MAP_SLICES.filter((item) => item !== 'panes')) {
      const key = `upsert${name[0].toUpperCase()}${name.slice(1)}`
      const removeKey = `remove${name[0].toUpperCase()}${name.slice(1)}Ids`
      if (!delta[key] && !delta[removeKey]) continue
      const next = new Map(this.state[name])
      for (const item of array(delta[key])) if (item?.id != null) next.set(String(item.id), item)
      for (const id of array(delta[removeKey])) next.delete(String(id))
      this._replaceSlice(name, next, changedSlices, changedIds)
    }
    if (delta.counts) this.state.counts = delta.counts
    if (delta.capabilities) this.state.capabilities = delta.capabilities
    if (Number.isInteger(delta.revision)) this.state.revision = delta.revision
    this.state = { ...this.state }
    this._emit(changedSlices, changedIds)
    return { changedPaneIds: [...paneChanges].filter((id) => panes.has(id)), removedPaneIds: [...paneRemovals], changedSlices: [...changedSlices] }
  }

  _changedPaneIds(changedSlices, changedIds) {
    return changedSlices.has('panes') ? [...changedIds].filter((id) => this.state.panes.has(id)) : []
  }

  applyPlanetsSnapshot(value) { this.state.planetaryState = value; this._emit(new Set(['planetaryState']), new Set()) }
  applyPlanetsDelta(delta = {}) {
    const previous = this.state.planetaryState ?? { projects: [], links: [], hosts: [] }
    const byId = (items) => new Map(array(items).filter((item) => item?.id != null).map((item) => [String(item.id), item]))
    const projects = byId(previous.projects); for (const item of array(delta.upsertProjects)) projects.set(String(item.id), item); for (const id of array(delta.removeProjectIds)) projects.delete(String(id))
    this.state.planetaryState = { ...previous, ...delta, projects: [...projects.values()], revision: delta.revision ?? previous.revision }
    this._emit(new Set(['planetaryState']), new Set())
  }

  toJSON() {
    const value = { ...this.state }
    for (const name of MAP_SLICES) value[name] = mapToObject(this.state[name])
    return value
  }
}

export const createEntityStore = (initial) => new EntityStore(initial)
