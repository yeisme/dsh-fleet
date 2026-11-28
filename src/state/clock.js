/** Independent wall-clock store. Its ticks never mutate EntityStore snapshots. */
export class ClockStore {
  constructor({ intervalMs = 5_000, now = () => Date.now() } = {}) {
    this.intervalMs = intervalMs
    this.now = now
    this.value = now()
    this.listeners = new Set()
    this.timer = null
  }
  getSnapshot = () => this.value
  subscribe = (listener) => { this.listeners.add(listener); this.start(); return () => { this.listeners.delete(listener); if (!this.listeners.size) this.stop() } }
  tick(value = this.now()) { this.value = value; for (const listener of this.listeners) { try { listener() } catch { /* isolate */ } } }
  start() { if (!this.timer) this.timer = setInterval(() => this.tick(), this.intervalMs); return this }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null }
}
export const clockStore = new ClockStore()
export const createClockStore = (options) => new ClockStore(options)
