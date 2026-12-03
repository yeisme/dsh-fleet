/**
 * 24h Durable Telemetry Store (V14 Part 2 — Track D1).
 *
 * Persists a bounded JSON snapshot of FleetTelemetry rolling trends at
 * `~/.dsh/fleet/telemetry-history.json` (configurable via `filePath`):
 *  - `version: 1`
 *  - `savedAt`: epoch ms
 *  - `buckets`: last 60m sparkline / multi-series buckets
 *  - `hourlyBuckets`: last 24h hourly heatmap buckets
 *  - `events`: last 120 structured transition events (within 24h)
 *  - `latencySamples`: last 128 latency percentile samples (within 24h)
 *
 * Writes atomically via temp file + rename. All filesystem / JSON parse
 * errors (ENOENT, truncated/corrupt JSON, permission errors) are safely
 * contained and never thrown to callers.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fleetDataPath } from '../core/fleet-paths.js'

export const TELEMETRY_HISTORY_VERSION = 1
export const DEFAULT_TELEMETRY_HISTORY_PATH = fleetDataPath('telemetry-history.json')

const HOUR_MS = 3_600_000
const BUCKET_RETENTION_MS = 60 * 60_000 // 60m
const HISTORY_RETENTION_MS = 24 * HOUR_MS // 24h
const MAX_BUCKETS = 64
const MAX_HOURLY_BUCKETS = 24
const MAX_EVENTS = 120
const MAX_LATENCY_SAMPLES = 128
const DEFAULT_FLUSH_MS = 60_000

let tempSeq = 0

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const finiteNumber = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const nonNegInt = (value) => {
  const n = finiteNumber(value)
  return n !== null && n >= 0 ? Math.floor(n) : 0
}

function emptySnapshot() {
  return {
    version: TELEMETRY_HISTORY_VERSION,
    savedAt: null,
    buckets: [],
    hourlyBuckets: [],
    events: [],
    latencySamples: [],
  }
}

function sanitizeBuckets(raw, now) {
  if (!Array.isArray(raw)) return []
  const cutoff = now - BUCKET_RETENTION_MS
  const byAt = new Map()
  for (const item of raw) {
    if (!isObject(item)) continue
    const at = finiteNumber(item.at)
    if (at === null || at < cutoff) continue
    const working = nonNegInt(item.working ?? item.active)
    const active = nonNegInt(item.active ?? working)
    const blocked = nonNegInt(item.blocked)
    const done = nonNegInt(item.done)
    const idle = nonNegInt(item.idle)
    byAt.set(Math.floor(at), {
      at: Math.floor(at),
      active,
      working,
      blocked,
      done,
      idle,
    })
  }
  return [...byAt.values()]
    .sort((a, b) => a.at - b.at)
    .slice(-MAX_BUCKETS)
}

function sanitizeHourlyBuckets(raw, now) {
  if (!Array.isArray(raw)) return []
  const currentHourIdx = Math.floor(now / HOUR_MS)
  const minHourIdx = currentHourIdx - (MAX_HOURLY_BUCKETS - 1)
  const byHour = new Map()
  for (const item of raw) {
    if (!isObject(item)) continue
    let hIdx = finiteNumber(item.hourIdx)
    if (hIdx !== null) {
      hIdx = Math.floor(hIdx)
    } else {
      const at = finiteNumber(item.at)
      if (at === null) continue
      hIdx = Math.floor(at / HOUR_MS)
    }
    if (hIdx < minHourIdx) continue
    const at = hIdx * HOUR_MS
    const activeSamples = nonNegInt(item.activeSamples)
    const events = nonNegInt(item.events)
    byHour.set(hIdx, {
      hourIdx: hIdx,
      at,
      activeSamples,
      events,
    })
  }
  return [...byHour.values()]
    .sort((a, b) => a.hourIdx - b.hourIdx)
    .slice(-MAX_HOURLY_BUCKETS)
}

function sanitizeEvents(raw, now) {
  if (!Array.isArray(raw)) return []
  const cutoff = now - HISTORY_RETENTION_MS
  const list = []
  for (const item of raw) {
    if (!isObject(item)) continue
    const at = finiteNumber(item.at)
    if (at === null || at < cutoff) continue
    const type = typeof item.type === 'string' && item.type !== '' ? item.type.slice(0, 40) : 'status-change'
    const ev = {
      at: Math.floor(at),
      type,
      paneId: typeof item.paneId === 'string' ? item.paneId.slice(0, 160) : '',
      label: typeof item.label === 'string' ? item.label.slice(0, 200) : '',
      agent: typeof item.agent === 'string' ? item.agent.slice(0, 48) : null,
      summary: typeof item.summary === 'string' ? item.summary.slice(0, 400) : '',
    }
    const id = finiteNumber(item.id)
    if (id !== null && id > 0) ev.id = Math.floor(id)
    if (typeof item.from === 'string') ev.from = item.from.slice(0, 40)
    if (typeof item.to === 'string') ev.to = item.to.slice(0, 40)
    list.push(ev)
  }
  list.sort((a, b) => (a.at - b.at) || ((a.id ?? 0) - (b.id ?? 0)))
  return list.slice(-MAX_EVENTS)
}

function sanitizeLatencySamples(raw, now) {
  if (!Array.isArray(raw)) return []
  const cutoff = now - HISTORY_RETENTION_MS
  const list = []
  for (const item of raw) {
    if (typeof item === 'number' && Number.isFinite(item) && item >= 0) {
      list.push(Math.round(item))
      continue
    }
    if (!isObject(item)) continue
    const at = finiteNumber(item.at)
    if (at === null || at < cutoff) continue
    const p50Ms = finiteNumber(item.p50Ms)
    if (p50Ms === null || p50Ms < 0) continue
    const p90Ms = finiteNumber(item.p90Ms)
    const p99Ms = finiteNumber(item.p99Ms)
    list.push({
      at: Math.floor(at),
      p50Ms: Math.round(p50Ms),
      p90Ms: Math.round(p90Ms !== null && p90Ms >= p50Ms ? p90Ms : p50Ms),
      p99Ms: Math.round(p99Ms !== null && p99Ms >= (p90Ms ?? p50Ms) ? p99Ms : (p90Ms ?? p50Ms)),
      concurrency: nonNegInt(item.concurrency),
    })
  }
  return list.slice(-MAX_LATENCY_SAMPLES)
}

function normalizeSnapshot(raw, now, { includeSavedAt = false } = {}) {
  if (!isObject(raw)) return emptySnapshot()
  if (raw.version !== undefined && raw.version !== TELEMETRY_HISTORY_VERSION) {
    return emptySnapshot()
  }
  const savedAt = includeSavedAt
    ? now
    : (finiteNumber(raw.savedAt) !== null ? Math.floor(raw.savedAt) : null)
  return {
    version: TELEMETRY_HISTORY_VERSION,
    savedAt,
    buckets: sanitizeBuckets(raw.buckets, now),
    hourlyBuckets: sanitizeHourlyBuckets(raw.hourlyBuckets, now),
    events: sanitizeEvents(raw.events, now),
    latencySamples: sanitizeLatencySamples(raw.latencySamples, now),
  }
}

export class TelemetryStore {
  #filePath
  #flushMs
  #now
  #timer = null
  #pendingPayload = null
  #lastSavedAt = null

  constructor({
    filePath = DEFAULT_TELEMETRY_HISTORY_PATH,
    flushMs = DEFAULT_FLUSH_MS,
    now = Date.now,
  } = {}) {
    this.#filePath = typeof filePath === 'string' && filePath.trim() !== ''
      ? filePath
      : DEFAULT_TELEMETRY_HISTORY_PATH
    this.#flushMs = Number.isFinite(flushMs) && flushMs >= 0 ? Math.floor(flushMs) : DEFAULT_FLUSH_MS
    this.#now = typeof now === 'function' ? now : Date.now
  }

  get filePath() {
    return this.#filePath
  }

  get lastSavedAt() {
    return this.#lastSavedAt
  }

  #clock() {
    const value = Number(this.#now())
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : Date.now()
  }

  /**
   * Synchronously read and validate persisted telemetry history, pruning
   * entries outside retention bounds. Never throws on ENOENT or corrupt JSON.
   */
  load() {
    const now = this.#clock()
    let rawText
    try {
      rawText = fs.readFileSync(this.#filePath, 'utf8')
    } catch {
      return emptySnapshot()
    }
    if (typeof rawText !== 'string' || rawText.trim() === '') {
      return emptySnapshot()
    }
    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch {
      return emptySnapshot()
    }
    const normalized = normalizeSnapshot(parsed, now, { includeSavedAt: false })
    if (normalized.savedAt !== null) {
      this.#lastSavedAt = normalized.savedAt
    }
    return normalized
  }

  /**
   * Schedule a debounced/coalesced persistence write after `flushMs`.
   * Timer is `.unref()`ed so it never holds the Node event loop open.
   */
  scheduleSave(payload) {
    if (payload !== undefined) {
      this.#pendingPayload = payload
    }
    if (this.#timer !== null) return
    const delay = this.#flushMs
    this.#timer = setTimeout(() => {
      this.#timer = null
      const pending = this.#pendingPayload
      this.#pendingPayload = null
      if (pending !== null && pending !== undefined) {
        this.flush(pending)
      }
    }, delay)
    this.#timer.unref?.()
  }

  /** Cancel any scheduled pending flush timer without writing. */
  cancel() {
    if (this.#timer !== null) {
      clearTimeout(this.#timer)
      this.#timer = null
    }
    this.#pendingPayload = null
  }

  /**
   * Immediately persist the bounded snapshot via atomic temp-file + rename.
   * Safe error containment: returns `true` on success, `false` on error.
   */
  flush(payload) {
    if (this.#timer !== null) {
      clearTimeout(this.#timer)
      this.#timer = null
    }
    const target = payload !== undefined ? payload : this.#pendingPayload
    this.#pendingPayload = null
    if (target === null || target === undefined) return false

    const resolved = typeof target === 'function' ? target() : target
    const now = this.#clock()
    const normalized = normalizeSnapshot(resolved, now, { includeSavedAt: true })

    const dir = path.dirname(this.#filePath)
    tempSeq += 1
    const tmpPath = `${this.#filePath}.${process.pid}.${now}.${tempSeq}.tmp`
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(tmpPath, JSON.stringify(normalized), { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(tmpPath, this.#filePath)
      this.#lastSavedAt = normalized.savedAt
      return true
    } catch {
      try { fs.unlinkSync(tmpPath) } catch { /* ignore cleanup failure */ }
      return false
    }
  }
}

export function createTelemetryStore(options = {}) {
  return new TelemetryStore(options)
}
