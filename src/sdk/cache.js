/**
 * Client-side L0 Request Cache for dsh-fleet V13.
 *
 * Pure ESM, zero external dependencies, browser + Node compatible.
 * Provides:
 *  - L0 LRU eviction bounded by `maxEntries`
 *  - Stale-While-Revalidate (SWR) background refresh with unhandled-rejection safety
 *  - Singleflight in-flight coalescing so N concurrent misses issue 1 HTTP request
 *  - Conditional `ETag` storage & `304 Not Modified` cached payload reuse
 *  - Per-scope `AbortController` registry (`cancelScope(scope)`) to abort stale
 *    in-flight fetches immediately when users switch panes or tabs
 *  - Live stats `{ hits, staleHits, misses, coalesced, notModified304, aborted }`
 */

const CACHE_RESPONSE_TAG = Symbol.for('dsh-fleet.client-cache.response')

function makeAbortError(message = 'Request aborted') {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

function isAbortError(error) {
  return Boolean(error && (error.name === 'AbortError' || error.code === 'ABORT_ERR'))
}

function resolveNamespace(key, explicitNs) {
  if (typeof explicitNs === 'string' && explicitNs.length > 0) return explicitNs
  const raw = String(key)
  const sep = raw.indexOf(':')
  const ns = sep === -1 ? raw : raw.slice(0, sep)
  return ns.length > 0 ? ns : 'default'
}

function normalizeTags(tags) {
  const out = new Set()
  if (!tags) return out
  const iter = tags instanceof Set || Array.isArray(tags) ? tags : []
  for (const tag of iter) {
    if (typeof tag === 'string' && tag.length > 0) out.add(tag)
  }
  return out
}

function matchesRule(key, ns, tags, scope, entry, match) {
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
    if (typeof match.scope === 'string') {
      checked = true
      if (scope !== match.scope) return false
    }
    if (typeof match.tag === 'string') {
      checked = true
      if (!tags || !tags.has(match.tag)) return false
    }
    if (match.tags) {
      checked = true
      const wanted = match.tags instanceof Set || Array.isArray(match.tags) ? match.tags : []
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

/**
 * Wrap a loader response with HTTP cache metadata (`etag` and/or `notModified`).
 *
 * @template T
 * @param {T} value
 * @param {{ etag?: string | null, notModified?: boolean }} [meta]
 */
export function cacheResponse(value, { etag = null, notModified = false } = {}) {
  return {
    [CACHE_RESPONSE_TAG]: true,
    value,
    etag: typeof etag === 'string' && etag.length > 0 ? etag : null,
    notModified: Boolean(notModified),
  }
}

/**
 * Build a deterministic client cache key from positional segments.
 *
 * @param {...unknown} parts
 * @returns {string}
 */
export function makeClientCacheKey(...parts) {
  return parts
    .map((part) => {
      if (part === null || part === undefined) return ''
      if (typeof part === 'string' || typeof part === 'number' || typeof part === 'boolean') {
        return String(part)
      }
      try {
        return JSON.stringify(part)
      } catch {
        return String(part)
      }
    })
    .join(':')
}

function unwrapLoaderResult(raw) {
  if (raw && typeof raw === 'object' && raw[CACHE_RESPONSE_TAG] === true) {
    return {
      value: raw.value,
      etag: raw.etag ?? null,
      notModified: Boolean(raw.notModified),
    }
  }
  if (raw && typeof raw === 'object' && (raw.notModified === true || raw.status === 304)) {
    return {
      value: raw.value,
      etag: typeof raw.etag === 'string' && raw.etag.length > 0 ? raw.etag : null,
      notModified: true,
    }
  }
  const inlineEtag = raw && typeof raw === 'object' && typeof raw.etag === 'string' && raw.etag.length > 0
    ? raw.etag
    : null
  return {
    value: raw,
    etag: inlineEtag,
    notModified: false,
  }
}

function raceWithSignal(promise, signal, onAbort) {
  if (!signal) return promise
  if (signal.aborted) {
    onAbort?.()
    return Promise.reject(makeAbortError())
  }
  return new Promise((resolve, reject) => {
    const handleAbort = () => {
      onAbort?.()
      reject(makeAbortError())
    }
    signal.addEventListener('abort', handleAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', handleAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', handleAbort)
        reject(error)
      },
    )
  })
}

export class ClientRequestCache {
  #now
  #maxEntries
  #defaultTtlMs
  #defaultSwrMs
  #entries = new Map()
  #inflight = new Map()
  #scopes = new Map()
  #stats = {
    hits: 0,
    staleHits: 0,
    misses: 0,
    coalesced: 0,
    notModified304: 0,
    aborted: 0,
  }

  /**
   * @param {object} [options]
   * @param {() => number} [options.now=Date.now]
   * @param {number} [options.maxEntries=256]
   * @param {number} [options.defaultTtlMs=0]
   * @param {number} [options.defaultSwrMs=0]
   */
  constructor({
    now = Date.now,
    maxEntries = 256,
    defaultTtlMs = 0,
    defaultSwrMs = 0,
  } = {}) {
    this.#now = typeof now === 'function' ? now : Date.now
    this.#maxEntries = Math.max(1, Math.floor(Number(maxEntries) || 256))
    this.#defaultTtlMs = Math.max(0, Number(defaultTtlMs) || 0)
    this.#defaultSwrMs = Math.max(0, Number(defaultSwrMs) || 0)
  }

  #time() {
    const value = Number(this.#now())
    return Number.isFinite(value) ? value : Date.now()
  }

  #touch(key, entry) {
    this.#entries.delete(key)
    this.#entries.set(key, entry)
  }

  #storeEntry(key, entry) {
    if (this.#entries.has(key)) this.#entries.delete(key)
    this.#entries.set(key, entry)
    while (this.#entries.size > this.#maxEntries) {
      const oldestKey = this.#entries.keys().next().value
      if (oldestKey === undefined || oldestKey === key) break
      this.#entries.delete(oldestKey)
    }
  }

  #registerScopeRecord(scope, rec) {
    if (!scope) return
    let bucket = this.#scopes.get(scope)
    if (!bucket) {
      bucket = new Set()
      this.#scopes.set(scope, bucket)
    }
    bucket.add(rec)
  }

  #unregisterScopeRecord(scope, rec) {
    if (!scope) return
    const bucket = this.#scopes.get(scope)
    if (!bucket) return
    bucket.delete(rec)
    if (bucket.size === 0) this.#scopes.delete(scope)
  }

  #normalizeOptions(key, options = {}) {
    const ttlMs = options.ttlMs === undefined ? this.#defaultTtlMs : Math.max(0, Number(options.ttlMs) || 0)
    const swrMs = options.swrMs === undefined ? this.#defaultSwrMs : Math.max(0, Number(options.swrMs) || 0)
    const scope = typeof options.scope === 'string' && options.scope.length > 0 ? options.scope : null
    return {
      ttlMs,
      swrMs,
      ns: resolveNamespace(key, options.ns),
      tags: normalizeTags(options.tags),
      scope,
      signal: options.signal ?? null,
      force: Boolean(options.force),
      ignoreEtag: Boolean(options.ignoreEtag),
      shouldCache: typeof options.shouldCache === 'function'
        ? options.shouldCache
        : (value) => value !== undefined && !(value && typeof value === 'object' && value.ok === false),
    }
  }

  /**
   * Inspect a cached entry without invoking a loader.
   *
   * @param {string} key
   * @returns {{ value: unknown, etag: string | null, ageMs: number, state: 'fresh' | 'stale' | 'expired', stale: boolean } | null}
   */
  peek(key) {
    const cacheKey = String(key)
    const entry = this.#entries.get(cacheKey)
    if (!entry) return null
    const ageMs = Math.max(0, this.#time() - entry.at)
    if (ageMs < entry.ttlMs) {
      this.#touch(cacheKey, entry)
      return { value: entry.value, etag: entry.etag, ageMs, state: 'fresh', stale: false }
    }
    if (ageMs < entry.ttlMs + entry.swrMs) {
      this.#touch(cacheKey, entry)
      return { value: entry.value, etag: entry.etag, ageMs, state: 'stale', stale: true }
    }
    return { value: entry.value, etag: entry.etag, ageMs, state: 'expired', stale: true }
  }

  /**
   * Read the stored ETag for a key (even after TTL expiry, for conditional revalidation).
   *
   * @param {string} key
   * @returns {string | null}
   */
  getEtag(key) {
    return this.#entries.get(String(key))?.etag ?? null
  }

  /**
   * Directly write a value (and optional ETag) into the L0 LRU cache.
   *
   * @param {string} key
   * @param {unknown} value
   * @param {object} [options]
   */
  set(key, value, options = {}) {
    const cacheKey = String(key)
    const opts = this.#normalizeOptions(cacheKey, options)
    const existingInflight = this.#inflight.get(cacheKey)
    if (existingInflight) {
      existingInflight.invalidated = true
      this.#inflight.delete(cacheKey)
    }
    const etag = typeof options.etag === 'string' && options.etag.length > 0 ? options.etag : null
    if (opts.ttlMs <= 0 && opts.swrMs <= 0 && !etag) {
      this.#entries.delete(cacheKey)
      return false
    }
    this.#storeEntry(cacheKey, {
      value,
      etag,
      at: this.#time(),
      ttlMs: opts.ttlMs,
      swrMs: opts.swrMs,
      tags: opts.tags,
      ns: opts.ns,
      scope: opts.scope,
    })
    return true
  }

  /**
   * Read through L0 LRU + SWR + Singleflight coalescing + ETag/304 + scope abort.
   *
   * @template T
   * @param {string} key
   * @param {(ctx: { signal: AbortSignal | null, etag: string | null, cachedValue: T | undefined }) => Promise<T> | T} loader
   * @param {object} [options]
   * @returns {Promise<T>}
   */
  async get(key, loader, options = {}) {
    if (typeof loader !== 'function') throw new TypeError('loader must be a function')
    const cacheKey = String(key)
    const opts = this.#normalizeOptions(cacheKey, options)
    const now = this.#time()

    if (opts.signal?.aborted) {
      this.#stats.aborted++
      throw makeAbortError()
    }

    const existing = this.#entries.get(cacheKey)
    if (existing && !opts.force) {
      const ageMs = Math.max(0, now - existing.at)
      if (ageMs < existing.ttlMs) {
        this.#stats.hits++
        this.#touch(cacheKey, existing)
        return existing.value
      }
      if (ageMs < existing.ttlMs + existing.swrMs) {
        this.#stats.staleHits++
        this.#touch(cacheKey, existing)
        if (!this.#inflight.has(cacheKey)) {
          this.#load(cacheKey, loader, opts, existing, true).catch(() => {})
        }
        return existing.value
      }
    }

    const inflight = this.#inflight.get(cacheKey)
    if (!opts.force && inflight && !inflight.aborted) {
      this.#stats.coalesced++
      return raceWithSignal(inflight.promise, opts.signal, () => {
        this.#stats.aborted++
      })
    }

    if (opts.force && inflight) {
      inflight.invalidated = true
      this.#inflight.delete(cacheKey)
    }

    this.#stats.misses++
    return this.#load(cacheKey, loader, opts, existing ?? null, false)
  }

  /** Alias for `get()` for HTTP-centric callers. */
  fetch(key, loader, options = {}) {
    return this.get(key, loader, options)
  }

  #load(key, loader, opts, previous, background) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const rec = {
      key,
      promise: null,
      controller,
      scope: opts.scope,
      ns: opts.ns,
      tags: opts.tags,
      invalidated: false,
      aborted: false,
      abortCounted: false,
      background,
    }

    const markAborted = () => {
      if (!rec.abortCounted) {
        rec.abortCounted = true
        this.#stats.aborted++
      }
      rec.aborted = true
      if (this.#inflight.get(key) === rec) this.#inflight.delete(key)
    }

    let detachExternalAbort = null
    if (!background && opts.signal && controller) {
      const onExternalAbort = () => {
        markAborted()
        try { controller.abort() } catch { /* ignore */ }
      }
      if (opts.signal.aborted) {
        onExternalAbort()
      } else {
        opts.signal.addEventListener('abort', onExternalAbort, { once: true })
        detachExternalAbort = () => opts.signal.removeEventListener('abort', onExternalAbort)
      }
    }

    this.#registerScopeRecord(opts.scope, rec)

    const etagToSend = opts.ignoreEtag ? null : (previous?.etag ?? null)
    const cachedValue = previous ? previous.value : undefined

    const promise = Promise.resolve()
      .then(() => {
        if (controller?.signal?.aborted) throw makeAbortError()
        return loader({
          signal: controller?.signal ?? null,
          etag: etagToSend,
          cachedValue,
        })
      })
      .then((raw) => {
        if (controller?.signal?.aborted || rec.aborted) {
          throw makeAbortError()
        }
        const parsed = unwrapLoaderResult(raw)
        if (parsed.notModified) {
          this.#stats.notModified304++
          const resolvedValue = previous ? previous.value : parsed.value
          const resolvedEtag = parsed.etag ?? previous?.etag ?? null
          if (!rec.invalidated && resolvedValue !== undefined && opts.shouldCache(resolvedValue)) {
            this.#storeEntry(key, {
              value: resolvedValue,
              etag: resolvedEtag,
              at: this.#time(),
              ttlMs: opts.ttlMs,
              swrMs: opts.swrMs,
              tags: new Set(opts.tags),
              ns: opts.ns,
              scope: opts.scope,
            })
          }
          return resolvedValue
        }

        const value = parsed.value
        const nextEtag = parsed.etag ?? null
        if (!rec.invalidated && opts.shouldCache(value) && (opts.ttlMs > 0 || opts.swrMs > 0 || nextEtag)) {
          this.#storeEntry(key, {
            value,
            etag: nextEtag,
            at: this.#time(),
            ttlMs: opts.ttlMs,
            swrMs: opts.swrMs,
            tags: new Set(opts.tags),
            ns: opts.ns,
            scope: opts.scope,
          })
        }
        return value
      })
      .catch((error) => {
        if (isAbortError(error) || controller?.signal?.aborted || rec.aborted) {
          markAborted()
          throw isAbortError(error) ? error : makeAbortError()
        }
        throw error
      })
      .finally(() => {
        detachExternalAbort?.()
        this.#unregisterScopeRecord(opts.scope, rec)
        if (this.#inflight.get(key) === rec) {
          this.#inflight.delete(key)
        }
      })

    rec.promise = promise
    this.#inflight.set(key, rec)
    return promise
  }

  /**
   * Abort all in-flight requests registered under `scope` (e.g. when switching panes or routes).
   *
   * @param {string} scope
   * @returns {number} Number of in-flight requests cancelled.
   */
  cancelScope(scope) {
    if (typeof scope !== 'string' || scope.length === 0) return 0
    const bucket = this.#scopes.get(scope)
    if (!bucket || bucket.size === 0) return 0
    const records = [...bucket]
    this.#scopes.delete(scope)
    let cancelled = 0
    for (const rec of records) {
      if (rec.aborted) continue
      rec.aborted = true
      rec.invalidated = true
      if (!rec.abortCounted) {
        rec.abortCounted = true
        this.#stats.aborted++
      }
      if (this.#inflight.get(rec.key) === rec) this.#inflight.delete(rec.key)
      try { rec.controller?.abort() } catch { /* ignore */ }
      cancelled++
    }
    return cancelled
  }

  /**
   * Abort every active in-flight request across all scopes.
   *
   * @returns {number}
   */
  cancelAll() {
    const scopes = [...this.#scopes.keys()]
    let cancelled = 0
    for (const scope of scopes) cancelled += this.cancelScope(scope)
    for (const [key, rec] of [...this.#inflight.entries()]) {
      if (rec.aborted) continue
      rec.aborted = true
      rec.invalidated = true
      if (!rec.abortCounted) {
        rec.abortCounted = true
        this.#stats.aborted++
      }
      this.#inflight.delete(key)
      try { rec.controller?.abort() } catch { /* ignore */ }
      cancelled++
    }
    return cancelled
  }

  /**
   * Delete a single cached entry and fence any matching in-flight load.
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
    return this.#entries.delete(cacheKey)
  }

  /**
   * Invalidate entries by prefix/glob, RegExp, predicate, or `{ key?, prefix?, ns?, tag?, tags?, scope? }`.
   * Also fences matching in-flight loads so stale data never repopulates after a mutation.
   *
   * @param {string | RegExp | Function | object} match
   * @returns {number}
   */
  invalidate(match) {
    if (match === undefined || match === null) return 0
    let removed = 0
    for (const [key, entry] of [...this.#entries.entries()]) {
      if (matchesRule(key, entry.ns, entry.tags, entry.scope, entry, match)) {
        this.#entries.delete(key)
        removed++
      }
    }
    for (const [key, inflight] of [...this.#inflight.entries()]) {
      if (matchesRule(key, inflight.ns, inflight.tags, inflight.scope, null, match)) {
        inflight.invalidated = true
        this.#inflight.delete(key)
      }
    }
    return removed
  }

  /**
   * Clear all entries, or only entries in a single namespace `ns`.
   *
   * @param {string} [ns]
   * @returns {number}
   */
  clear(ns) {
    if (typeof ns === 'string' && ns.length > 0) {
      return this.invalidate({ ns })
    }
    const removed = this.#entries.size
    this.#entries.clear()
    for (const inflight of this.#inflight.values()) {
      inflight.invalidated = true
    }
    this.#inflight.clear()
    return removed
  }

  /** Snapshot cache performance counters. */
  stats() {
    const { hits, staleHits, misses, coalesced, notModified304, aborted } = this.#stats
    const total = hits + staleHits + coalesced + misses
    const hitRate = total === 0 ? 0 : (hits + staleHits + coalesced) / total
    return {
      size: this.#entries.size,
      maxEntries: this.#maxEntries,
      inflight: this.#inflight.size,
      hits,
      staleHits,
      misses,
      coalesced,
      notModified304,
      aborted,
      hitRate,
    }
  }

  resetStats() {
    this.#stats = {
      hits: 0,
      staleHits: 0,
      misses: 0,
      coalesced: 0,
      notModified304: 0,
      aborted: 0,
    }
  }
}
