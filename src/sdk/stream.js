import { derivePlanets } from '../../shared/contracts/planet-kernel.js'

/** Delta-aware stream coordinator. It accepts EventSource-like implementations for tests. */
export class FleetStream {
  constructor({ adapter, store = null, EventSourceImpl = globalThis.EventSource, pollMs = 15_000 } = {}) {
    this.adapter = adapter
    this.store = store
    this.EventSourceImpl = EventSourceImpl
    this.pollMs = pollMs
    this.eventSource = null
    this.timer = null
    this.revision = 0
  }

  async resync() {
    const state = await this.adapter.getState()
    if (state?.ok !== false) {
      this.revision = Number.isInteger(state?.revision) ? state.revision : this.revision
      this.store?.applySnapshot(state)
      return state
    }
    return state
  }

  applyState(state) {
    if (state?.ok === false) return false
    this.revision = Number.isInteger(state?.revision) ? state.revision : this.revision
    this.store?.applySnapshot(state)
    return true
  }

  async applyDelta(delta) {
    if (!delta || delta.baseRevision !== this.revision) {
      await this.resync()
      return false
    }
    this.store?.applyDelta(delta)
    this.revision = Number.isInteger(delta.revision) ? delta.revision : this.revision
    return true
  }

  applyPlanets(payload) {
    if (payload?.type === 'delta' || payload?.baseRevision !== undefined) {
      if (payload.baseRevision !== this.revision) { void this.resync(); return false }
      this.store?.applyPlanetsDelta(payload)
    } else this.store?.applyPlanetsSnapshot(payload)
    return true
  }

  start() {
    if (this.eventSource || this.timer) return this
    if (typeof this.EventSourceImpl !== 'function') {
      this.timer = setInterval(() => void this.resync(), this.pollMs)
      void this.resync()
      return this
    }
    try {
      const source = this.adapter?.openStream?.() ?? new this.EventSourceImpl(this.adapter?.streamUrl ?? '')
      this.eventSource = source
      const parse = (event, handler) => { try { handler(JSON.parse(event.data)) } catch { /* malformed frames are ignored */ } }
      source.addEventListener?.('state', (event) => parse(event, (value) => this.applyState(value)))
      source.addEventListener?.('delta', (event) => parse(event, (value) => void this.applyDelta(value)))
      source.addEventListener?.('planets', (event) => parse(event, (value) => this.applyPlanets(value)))
      source.addEventListener?.('planets-delta', (event) => parse(event, (value) => this.applyPlanets(value)))
      source.onerror = () => { this.stop(); this.timer = setInterval(() => void this.resync(), this.pollMs); void this.resync() }
      return this
    } catch {
      this.timer = setInterval(() => void this.resync(), this.pollMs)
      void this.resync()
      return this
    }
  }

  stop() {
    try { this.eventSource?.close?.() } catch { /* ignore */ }
    this.eventSource = null
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}

export function createFleetStream(options) { return new FleetStream(options) }
export { derivePlanets }
