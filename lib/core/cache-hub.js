/**
 * Unified L1 Cache Hub for dsh-fleet V13.
 *
 * Pure ESM, zero external dependencies, deterministic clock injection.
 * Provides:
 *  - L1 LRU map bounded by both `maxEntries` and `maxTotalBytes` + `maxValueBytes`
 *  - Stale-While-Revalidate (SWR) background refresh with unhandled-rejection safety
 *  - Singleflight in-flight coalescing so N concurrent misses invoke loader once
 *  - Negative error cache (`errorTtlMs`) to prevent hammering broken/non-git targets
 *  - Tag-based, prefix, namespace, regex, and predicate invalidation (including in-flight fences)
 *  - Real-time per-namespace observability stats
 */

function stableSerialize(value) {
  if (value === null) return 'null'
  if (value === undefined) return ''
  const type = typeof value
  if (type === 'string' || type === 'number' || type === 'boolean' || type === 'bigint') {
    return String(value)
  }
  if (value instanceof Date) return String(value.getTime())
  if (Array.isArray(value)) {
    return '[' + value.map((item) => stableSerialize(item)).join(',') + ']'
  }
  if (type === 'object') {
    const keys = Object.keys(value).sort()
    const pairs = keys.map((k) => `${JSON.stringify(k)}:${stableSerialize(value[k])}`)
    return '{' + pairs.join(',') + '}'
  }
  return String(value)
}

/**
 * Deterministically build a namespaced cache key from positional parts.
 * Null/undefined parts preserve positional slots as empty strings.
 *
 * @param {...unknown} parts
 * @returns {string}
 */
export function makeCacheKey(...parts) {
  return parts
    .map((part) => {
      if (part === null || part === undefined) return ''
      if (typeof part === 'string') return part
      if (typeof part === 'number' || typeof part === 'boolean' || typeof part === 'bigint') {
        return String(part)
      }
      if (part instanceof Date) return String(part.getTime())
      return stableSerialize(part)
    })
    .join(':')
}

/**
 * Estimate byte footprint of a cached value.
 * Returns `Infinity` for non-serializable values so they are never retained in memory.
 *
 * @param {unknown} value
 * @returns {number}
 */
export function estimateBytes(value) {
  if (value === undefined) return 0
  if (Buffer.isBuffer(value)) return value.byteLength
  if (ArrayBuffer.isView(value)) return value.byteLength
  if (value instanceof ArrayBuffer) return value.byteLength
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8')
  try {
    const serialized = JSON.stringify(value)
    return serialized === undefined ? 0 : Buffer.byteLength(serialized, 'utf8')
  } catch {
    return Infinity
  }
}

function resolveNamespace(key, explicitNs) {
  if (typeof explicitNs === 'string' && explicitNs.length > 0) return explicitNs
  const raw = String(key)
  const sep = raw.indexOf(':')
  const ns = sep === -1 ? raw : raw.slice(0, sep)
  return ns.length > 0 ? ns : 'default'
}

function normalizeTags(tags) {
  if (!tags) return new Set()
  if (tags instanceof Set) {
    const out = new Set()
    for (const tag of tags) {
      if (typeof tag === 'string' && tag.length > 0) out.add(tag)
    }
    return out
  }
  if (Array.isArray(tags)) {
    const out = new Set()
    for (const tag of tags) {
      if (typeof tag === 'string' && tag.length > 0) out.add(tag)
    }
    return out
  }
  return new Set()
}

function matchesRule(key, ns, tags, entry, match) {
  if (typeof match === 'string') {
    if (match.endsWith('*')) return key.startsWith(match.slice(0, -1))
    return key === match || key.startsWith(match)
  }
  if (match instanceof RegExp) return match.test(key)
  if (typeof match === 'function') return Boolean(match(key, entry))
  if (match && typeof match === 'object') {
    let checked = false
    if (typeof match.key === 'string') {
      checked = true
      if (key !== match.key) return false
    }
    if (typeof match.prefix === 'string') {
      checked = true
      if (!key.startsWith(match.prefix)) return false
    }
    if (typeof match.ns === 'string') {
      checked = true
      if (ns !== match.ns) return false
    }
    if (typeof match.tag === 'string') {
      checked = true
      if (!tags || !tags.has(match.tag)) return false
    }
    if (match.tags) {
      checked = true
      const wanted = match.tags instanceof Set ? match.tags : Array.isArray(match.tags) ? match.tags : []
      let found = false
      for (const tag of wanted) {
        if (tags && tags.has(tag)) {
          found = true
          break
        }
      }
      if (!found) return false
    }
    return checked
  }
  return false
}

export class CacheHub {
  #now
  #maxEntries
  #maxTotalBytes
  #maxValueBytes
  #defaultTtlMs
  #defaultSwrMs
  #defaultErrorTtlMs
  #entries = new Map()
  #inflight = new Map()
  #totalBytes = 0
  #totalGets = 0
  #loaderCalls = 0
  #stats = {
    hits: 0,
    staleHits: 0,
    misses: 0,
    coalesced: 0,
    errors: 0,
    evictions: 0,
  }
  #byNs = new Map()

  /**
   * @param {object} [options]
   * @param {() => number} [options.now=Date.now]
   * @param {number} [options.maxEntries=512]
   * @param {number} [options.maxTotalBytes=25165824]
   * @param {number} [options.maxValueBytes=524288]
   * @param {number} [options.defaultTtlMs=0]
   * @param {number} [options.defaultSwrMs=0]
   * @param {number} [options.defaultErrorTtlMs=1500]
   */
  constructor({
    now = Date.now,
    maxEntries = 512,
    maxTotalBytes = 24 * 1024 * 1024,
    maxValueBytes = 512 * 1024,
    defaultTtlMs = 0,
    defaultSwrMs = 0,
    defaultErrorTtlMs = 1500,
  } = {}) {
    this.#now = typeof now === 'function' ? now : Date.now
    this.#maxEntries = Math.max(1, Math.floor(Number(maxEntries) || 512))
    this.#maxTotalBytes = Math.max(0, Math.floor(Number.isFinite(Number(maxTotalBytes)) ? Number(maxTotalBytes) : 24 * 1024 * 1024))
    this.#maxValueBytes = Math.max(0, Math.floor(Number.isFinite(Number(maxValueBytes)) ? Number(maxValueBytes) : 512 * 1024))
    this.#defaultTtlMs = Math.max(0, Number(defaultTtlMs) || 0)
    this.#defaultSwrMs = Math.max(0, Number(defaultSwrMs) || 0)
    this.#defaultErrorTtlMs = Math.max(0, Number(defaultErrorTtlMs) || 0)
  }

  #time() {
    const value = Number(this.#now())
    return Number.isFinite(value) ? value : Date.now()
  }

  #nsBucket(ns) {
    let bucket = this.#byNs.get(ns)
    if (!bucket) {
      bucket = {
        size: 0,
        bytes: 0,
        hits: 0,
        staleHits: 0,
        misses: 0,
        coalesced: 0,
        errors: 0,
      }
      this.#byNs.set(ns, bucket)
    }
    return bucket
  }

  #touch(key, entry) {
    this.#entries.delete(key)
    this.#entries.set(key, entry)
  }

  #removeEntry(key, { isEviction = false } = {}) {
    const entry = this.#entries.get(key)
    if (!entry) return false
    this.#entries.delete(key)
    this.#totalBytes = Math.max(0, this.#totalBytes - entry.bytes)
    const bucket = this.#byNs.get(entry.ns)
    if (bucket) {
      bucket.size = Math.max(0, bucket.size - 1)
      bucket.bytes = Math.max(0, bucket.bytes - entry.bytes)
    }
    if (isEviction) this.#stats.evictions++
    return true
  }

  #storeEntry(key, entry) {
    if (entry.bytes > this.#maxValueBytes || entry.bytes > this.#maxTotalBytes) {
      this.#removeEntry(key)
      return false
    }
    if (this.#entries.has(key)) {
      this.#removeEntry(key)
    }
    this.#entries.set(key, entry)
    this.#totalBytes += entry.bytes
    const bucket = this.#nsBucket(entry.ns)
    bucket.size += 1
    bucket.bytes += entry.bytes

    while (this.#entries.size > this.#maxEntries || this.#totalBytes > this.#maxTotalBytes) {
      const oldestKey = this.#entries.keys().next().value
      if (oldestKey === undefined || oldestKey === key) break
      this.#removeEntry(oldestKey, { isEviction: true })
    }
    return true
  }

  #normalizeOptions(key, options = {}) {
    const ttlMs = options.ttlMs === undefined ? this.#defaultTtlMs : Math.max(0, Number(options.ttlMs) || 0)
    const swrMs = options.swrMs === undefined ? this.#defaultSwrMs : Math.max(0, Number(options.swrMs) || 0)
    const errorTtlMs = options.errorTtlMs === undefined ? this.#defaultErrorTtlMs : Math.max(0, Number(options.errorTtlMs) || 0)
    return {
      ttlMs,
      swrMs,
      errorTtlMs,
      tags: normalizeTags(options.tags),
      ns: resolveNamespace(key, options.ns),
      force: Boolean(options.force),
    }
  }

  /**
   * Synchronously inspect a cached entry without invoking a loader.
   * Returns null for missing, expired, or negative-error entries.
   *
   * @param {string} key
   * @returns {{ value: unknown, ageMs: number, state: 'fresh' | 'stale', stale: boolean, bytes: number } | null}
   */
  peek(key) {
    const cacheKey = String(key)
    const entry = this.#entries.get(cacheKey)
    if (!entry || entry.isError || !entry.hasValue) return null
    const ageMs = Math.max(0, this.#time() - entry.at)
    if (ageMs < entry.ttlMs) {
      this.#touch(cacheKey, entry)
      return { value: entry.value, ageMs, state: 'fresh', stale: false, bytes: entry.bytes }
    }
    if (ageMs < entry.ttlMs + entry.swrMs) {
      this.#touch(cacheKey, entry)
      return { value: entry.value, ageMs, state: 'stale', stale: true, bytes: entry.bytes }
    }
    return null
  }

  /**
   * Check whether a non-expired positive value exists for `key`.
   *
   * @param {string} key
   * @returns {boolean}
   */
  has(key) {
    const cacheKey = String(key)
    const entry = this.#entries.get(cacheKey)
    if (!entry || entry.isError || !entry.hasValue) return false
    const ageMs = Math.max(0, this.#time() - entry.at)
    return ageMs < entry.ttlMs + entry.swrMs
  }

  /**
   * Directly write a value into L1 cache respecting byte & entry limits.
   *
   * @param {string} key
   * @param {unknown} value
   * @param {object} [options]
   * @returns {boolean} True if stored, false if oversized or zero-TTL.
   */
  set(key, value, options = {}) {
    const cacheKey = String(key)
    const opts = this.#normalizeOptions(cacheKey, options)
    const existingInflight = this.#inflight.get(cacheKey)
    if (existingInflight) {
      existingInflight.invalidated = true
      this.#inflight.delete(cacheKey)
    }
    if (opts.ttlMs <= 0 && opts.swrMs <= 0) {
      this.#removeEntry(cacheKey)
      return false
    }
    const bytes = estimateBytes(value)
    return this.#storeEntry(cacheKey, {
      value,
      hasValue: true,
      isError: false,
      error: null,
      errorUntil: 0,
      at: this.#time(),
      ttlMs: opts.ttlMs,
      swrMs: opts.swrMs,
      errorTtlMs: opts.errorTtlMs,
      tags: opts.tags,
      ns: opts.ns,
      bytes,
    })
  }

  /**
   * Read through L1 LRU + SWR + Singleflight + negative error cache.
   *
   * @template T
   * @param {string} key
   * @param {() => Promise<T> | T} loader
   * @param {object} [options]
   * @param {number} [options.ttlMs]
   * @param {number} [options.swrMs=0]
   * @param {number} [options.errorTtlMs=1500]
   * @param {string[] | Set<string>} [options.tags]
   * @param {string} [options.ns]
   * @param {boolean} [options.force=false]
   * @returns {Promise<T>}
   */
  async get(key, loader, options = {}) {
    if (typeof loader !== 'function') throw new TypeError('loader must be a function')
    const cacheKey = String(key)
    const opts = this.#normalizeOptions(cacheKey, options)
    const bucket = this.#nsBucket(opts.ns)
    const now = this.#time()
    this.#totalGets++

    const existing = this.#entries.get(cacheKey)
    if (existing && !opts.force) {
      const ageMs = Math.max(0, now - existing.at)
      if (existing.isError) {
        if (ageMs < existing.errorTtlMs) {
          this.#stats.hits++
          bucket.hits++
          this.#touch(cacheKey, existing)
          throw existing.error
        }
      } else if (existing.hasValue) {
        if (ageMs < existing.ttlMs) {
          this.#stats.hits++
          bucket.hits++
          this.#touch(cacheKey, existing)
          return existing.value
        }
        if (ageMs < existing.ttlMs + existing.swrMs) {
          this.#stats.staleHits++
          bucket.staleHits++
          this.#touch(cacheKey, existing)
          if (!(existing.errorUntil > now) && !this.#inflight.has(cacheKey)) {
            this.#load(cacheKey, loader, opts, existing, true).catch(() => {})
          }
          return existing.value
        }
      }
    }

    if (!opts.force && this.#inflight.has(cacheKey)) {
      this.#stats.coalesced++
      bucket.coalesced++
      return this.#inflight.get(cacheKey).promise
    }

    if (opts.force && this.#inflight.has(cacheKey)) {
      const prev = this.#inflight.get(cacheKey)
      prev.invalidated = true
      this.#inflight.delete(cacheKey)
    }

    this.#stats.misses++
    bucket.misses++
    return this.#load(cacheKey, loader, opts, existing ?? null, false)
  }

  #load(key, loader, opts, previous, background) {
    this.#loaderCalls++
    const bucket = this.#nsBucket(opts.ns)
    const inflightRec = {
      promise: null,
      ns: opts.ns,
      tags: opts.tags,
      invalidated: false,
    }

    const promise = Promise.resolve()
      .then(() => loader())
      .then(
        (value) => {
          if (!inflightRec.invalidated) {
            if (opts.ttlMs > 0 || opts.swrMs > 0) {
              const bytes = estimateBytes(value)
              this.#storeEntry(key, {
                value,
                hasValue: true,
                isError: false,
                error: null,
                errorUntil: 0,
                at: this.#time(),
                ttlMs: opts.ttlMs,
                swrMs: opts.swrMs,
                errorTtlMs: opts.errorTtlMs,
                tags: new Set(opts.tags),
                ns: opts.ns,
                bytes,
              })
            } else {
              this.#removeEntry(key)
            }
          }
          return value
        },
        (error) => {
          this.#stats.errors++
          bucket.errors++
          if (!inflightRec.invalidated) {
            const now = this.#time()
            if (background && previous && previous.hasValue && this.#entries.get(key) === previous) {
              previous.errorUntil = opts.errorTtlMs > 0 ? now + opts.errorTtlMs : 0
            } else if (opts.errorTtlMs > 0) {
              this.#storeEntry(key, {
                value: undefined,
                hasValue: false,
                isError: true,
                error,
                errorUntil: 0,
                at: now,
                ttlMs: opts.ttlMs,
                swrMs: opts.swrMs,
                errorTtlMs: opts.errorTtlMs,
                tags: new Set(opts.tags),
                ns: opts.ns,
                bytes: 0,
              })
            } else if (!background && previous && this.#entries.get(key) === previous) {
              this.#removeEntry(key)
            }
          }
          throw error
        },
      )
      .finally(() => {
        if (this.#inflight.get(key) === inflightRec) {
          this.#inflight.delete(key)
        }
      })

    inflightRec.promise = promise
    this.#inflight.set(key, inflightRec)
    return promise
  }

  /**
   * Delete a single key and fence any matching in-flight load.
   *
   * @param {string} key
   * @returns {boolean}
   */
  delete(key) {
    const cacheKey = String(key)
    const inflight = this.#inflight.get(cacheKey)
    if (inflight) {
      inflight.invalidated = true
      this.#inflight.delete(cacheKey)
    }
    return this.#removeEntry(cacheKey)
  }

  /**
   * Invalidate entries by prefix/glob string, RegExp, predicate function,
   * or structured object `{ key?, prefix?, ns?, tag?, tags? }`.
   * Also fences matching in-flight loads so stale results cannot repopulate.
   *
   * @param {string | RegExp | ((key: string, entry: object) => boolean) | { key?: string, prefix?: string, ns?: string, tag?: string, tags?: string[] | Set<string> }} match
   * @returns {number} Number of cached entries removed.
   */
  invalidate(match) {
    if (match === undefined || match === null) return 0
    let count = 0
    const toDelete = []
    for (const [key, entry] of this.#entries) {
      if (matchesRule(key, entry.ns, entry.tags, entry, match)) {
        toDelete.push(key)
      }
    }
    for (const key of toDelete) {
      if (this.#removeEntry(key)) count++
    }
    for (const [key, inflight] of this.#inflight) {
      if (matchesRule(key, inflight.ns, inflight.tags, null, match)) {
        inflight.invalidated = true
        this.#inflight.delete(key)
      }
    }
    return count
  }

  /**
   * Clear all cached entries, or only entries belonging to namespace `ns`.
   *
   * @param {string} [ns]
   * @returns {number} Number of cached entries removed.
   */
  clear(ns) {
    if (typeof ns === 'string' && ns.length > 0) {
      return this.invalidate({ ns })
    }
    const removed = this.#entries.size
    this.#entries.clear()
    this.#totalBytes = 0
    for (const bucket of this.#byNs.values()) {
      bucket.size = 0
      bucket.bytes = 0
    }
    for (const inflight of this.#inflight.values()) {
      inflight.invalidated = true
    }
    this.#inflight.clear()
    return removed
  }

  /**
   * Snapshot cache metrics and per-namespace breakdowns.
   */
  stats() {
    const byNs = {}
    for (const [ns, bucket] of this.#byNs) {
      byNs[ns] = {
        size: bucket.size,
        bytes: bucket.bytes,
        hits: bucket.hits,
        staleHits: bucket.staleHits,
        misses: bucket.misses,
        coalesced: bucket.coalesced,
        errors: bucket.errors,
      }
    }
    const total = this.#stats.hits + this.#stats.staleHits + this.#stats.coalesced + this.#stats.misses
    const hitRate = total === 0 ? 0 : (this.#stats.hits + this.#stats.staleHits + this.#stats.coalesced) / total
    const savedLoads = Math.max(0, this.#totalGets - this.#loaderCalls)
    return {
      size: this.#entries.size,
      totalBytes: this.#totalBytes,
      maxTotalBytes: this.#maxTotalBytes,
      maxEntries: this.#maxEntries,
      maxValueBytes: this.#maxValueBytes,
      inflight: this.#inflight.size,
      hits: this.#stats.hits,
      staleHits: this.#stats.staleHits,
      misses: this.#stats.misses,
      coalesced: this.#stats.coalesced,
      errors: this.#stats.errors,
      evictions: this.#stats.evictions,
      savedLoads,
      hitRate,
      byNs,
    }
  }
}
