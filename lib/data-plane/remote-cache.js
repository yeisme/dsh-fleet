const DEFAULT_MAX_ENTRIES = 512
const DEFAULT_MAX_VALUE_BYTES = 512 * 1024

function byteSize(value) {
  if (value === undefined) return 0
  if (Buffer.isBuffer(value)) return value.byteLength
  if (typeof value === 'string') return Buffer.byteLength(value)
  try { return Buffer.byteLength(JSON.stringify(value)) } catch { return Infinity }
}

export class RemoteCache {
  #now
  #maxEntries
  #maxValueBytes
  #entries = new Map()
  #inflight = new Map()
  #stats = {
    hits: 0,
    misses: 0,
    staleHits: 0,
    coalesced: 0,
    errors: 0,
    evictions: 0,
  }

  constructor({ now = Date.now, maxEntries = DEFAULT_MAX_ENTRIES, maxValueBytes = DEFAULT_MAX_VALUE_BYTES } = {}) {
    this.#now = typeof now === 'function' ? now : Date.now
    this.#maxEntries = Math.max(1, Math.floor(Number(maxEntries) || DEFAULT_MAX_ENTRIES))
    this.#maxValueBytes = Math.max(1, Math.floor(Number(maxValueBytes) || DEFAULT_MAX_VALUE_BYTES))
  }

  #time() {
    const n = Number(this.#now())
    return Number.isFinite(n) ? n : Date.now()
  }

  #touch(key, entry) {
    this.#entries.delete(key)
    this.#entries.set(key, entry)
  }

  #storeEntry(key, entry) {
    if (this.#entries.has(key)) {
      this.#entries.delete(key)
    }
    this.#entries.set(key, entry)
    while (this.#entries.size > this.#maxEntries) {
      const oldestKey = this.#entries.keys().next().value
      if (oldestKey === undefined || oldestKey === key) break
      this.#entries.delete(oldestKey)
      this.#stats.evictions += 1
    }
  }

  #state(entry, now = this.#time()) {
    const ageMs = Math.max(0, now - entry.at)
    if (entry.error) {
      return {
        value: entry.value,
        ageMs,
        state: ageMs < entry.errorTtlMs ? 'fresh' : 'expired',
        stale: Boolean(entry.value !== undefined),
      }
    }
    const state = ageMs < entry.ttlMs ? 'fresh' : ageMs < entry.ttlMs + entry.swrMs ? 'stale' : 'expired'
    return { value: entry.value, ageMs, state, stale: state === 'stale' }
  }

  set(key, value, { ttlMs = 30_000, swrMs = 0, errorTtlMs = 1500, tags = [] } = {}) {
    if (byteSize(value) > this.#maxValueBytes) {
      this.#entries.delete(key)
      return false
    }
    const entry = {
      value,
      at: this.#time(),
      ttlMs: Math.max(0, Number(ttlMs) || 0),
      swrMs: Math.max(0, Number(swrMs) || 0),
      errorTtlMs: Math.max(0, Number(errorTtlMs) || 0),
      tags: new Set(Array.isArray(tags) ? tags : []),
      error: false,
    }
    this.#storeEntry(key, entry)
    return true
  }

  peek(key) {
    const entry = this.#entries.get(key)
    if (!entry) return null
    const out = this.#state(entry)
    if (out.state === 'expired') return null
    this.#touch(key, entry)
    return out
  }

  async get(key, loader = undefined, { ttlMs, swrMs = 0, errorTtlMs = 1500, tags = [] } = {}) {
    if (loader !== undefined && typeof loader !== 'function') {
      throw new TypeError('loader must be a function')
    }
    const existing = this.#entries.get(key)
    if (existing) {
      const state = this.#state(existing)
      if (state.state === 'fresh') {
        this.#stats.hits += 1
        this.#touch(key, existing)
        return existing.value
      }
      if (state.state === 'stale' && existing.value !== undefined) {
        this.#stats.staleHits += 1
        this.#touch(key, existing)
        if (typeof loader === 'function') {
          const opts = {
            ttlMs: Math.max(0, Number(ttlMs) || 0),
            swrMs: Math.max(0, Number(swrMs) || 0),
            errorTtlMs: Math.max(0, Number(errorTtlMs) || 0),
            tags: Array.isArray(tags) ? tags : [],
          }
          this.#refresh(key, loader, opts, existing).catch(() => {})
        }
        return existing.value
      }
      this.#stats.misses += 1
    } else {
      this.#stats.misses += 1
    }

    if (typeof loader !== 'function') {
      return undefined
    }

    const opts = {
      ttlMs: Math.max(0, Number(ttlMs) || 0),
      swrMs: Math.max(0, Number(swrMs) || 0),
      errorTtlMs: Math.max(0, Number(errorTtlMs) || 0),
      tags: Array.isArray(tags) ? tags : [],
    }
    return this.#refresh(key, loader, opts, existing)
  }

  #refresh(key, loader, opts, previous = null) {
    if (this.#inflight.has(key)) {
      this.#stats.coalesced += 1
      return this.#inflight.get(key)
    }
    const promise = Promise.resolve()
      .then(loader)
      .then((value) => {
        if (byteSize(value) <= this.#maxValueBytes) {
          this.#storeEntry(key, {
            value,
            at: this.#time(),
            ttlMs: opts.ttlMs,
            swrMs: opts.swrMs,
            errorTtlMs: opts.errorTtlMs,
            tags: new Set(opts.tags),
            error: false,
          })
        } else {
          this.#entries.delete(key)
        }
        return value
      })
      .catch((error) => {
        this.#stats.errors += 1
        if (previous?.value !== undefined) {
          this.#storeEntry(key, {
            ...previous,
            at: this.#time(),
            error: true,
            errorTtlMs: opts.errorTtlMs,
          })
        } else if (opts.errorTtlMs > 0) {
          this.#storeEntry(key, {
            value: undefined,
            at: this.#time(),
            ttlMs: opts.ttlMs,
            swrMs: opts.swrMs,
            errorTtlMs: opts.errorTtlMs,
            tags: new Set(opts.tags),
            error: true,
          })
        }
        throw error
      })
      .finally(() => this.#inflight.delete(key))

    this.#inflight.set(key, promise)
    return promise
  }

  sweepExpired() {
    const now = this.#time()
    let removed = 0
    for (const [key, entry] of [...this.#entries.entries()]) {
      if (this.#state(entry, now).state === 'expired') {
        this.#entries.delete(key)
        removed += 1
      }
    }
    return removed
  }

  invalidate(match) {
    let count = 0
    for (const [key, entry] of [...this.#entries.entries()]) {
      const hit = typeof match === 'string'
        ? (match.endsWith('*') ? key.startsWith(match.slice(0, -1)) : key === match || key.startsWith(match))
        : match && typeof match === 'object' && match.tag ? entry.tags?.has(match.tag) : false
      if (hit) {
        this.#entries.delete(key)
        count += 1
      }
    }
    return count
  }

  getStats() {
    const byNs = {}
    for (const key of this.#entries.keys()) {
      const ns = String(key).split(':', 1)[0]
      byNs[ns] = (byNs[ns] ?? 0) + 1
    }
    return {
      size: this.#entries.size,
      maxEntries: this.#maxEntries,
      hits: this.#stats.hits,
      misses: this.#stats.misses,
      staleHits: this.#stats.staleHits,
      coalesced: this.#stats.coalesced,
      errors: this.#stats.errors,
      evictions: this.#stats.evictions,
      inflight: this.#inflight.size,
      byNs,
    }
  }

  stats() {
    return this.getStats()
  }
}
