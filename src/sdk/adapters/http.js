/** HTTP adapter. This is the only SDK module that touches fetch, EventSource, or Fleet route literals. */
import { ClientRequestCache, cacheResponse, makeClientCacheKey } from '../cache.js'

export function resolveFleetBase(input = undefined) {
  const raw = input ?? globalThis?.location?.origin ?? ''
  const value = String(raw || '').replace(/\/+$/, '')
  if (!value || value === 'null' || value === 'undefined') return '/plugin/fleet'
  if (value.endsWith('/plugin/fleet')) return value
  return value + '/plugin/fleet'
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readHeader(headers, name) {
  if (!headers) return null
  if (typeof headers.get === 'function') {
    return headers.get(name) ?? headers.get(name.toLowerCase()) ?? null
  }
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() === lower) return v
  }
  return null
}

const READ_CACHE_TTLS = Object.freeze({
  telemetry: { ttlMs: 3000, swrMs: 12000 },
  diagnostics: { ttlMs: 2500, swrMs: 8000 },
  conflicts: { ttlMs: 3000, swrMs: 10000 },
  gitDiff: { ttlMs: 4000, swrMs: 15000 },
  frames: { ttlMs: 1500, swrMs: 5000 },
  screen: { ttlMs: 1200, swrMs: 4000 },
  filePreview: { ttlMs: 8000, swrMs: 30000 },
  acpCatalog: { ttlMs: 15000, swrMs: 60000 },
  workspaceSyncBindings: { ttlMs: 5000, swrMs: 30000 },
})

const STREAM_BACKOFF_BASE_MS = 500
const STREAM_BACKOFF_MAX_MS = 15000
const STREAM_BACKOFF_JITTER_MS = 250

export class HttpAdapter {
  constructor({
    baseUrl = resolveFleetBase(),
    fetchImpl = globalThis.fetch?.bind(globalThis),
    EventSourceImpl = globalThis.EventSource,
    documentImpl = globalThis?.document ?? null,
    random = Math.random,
    setTimeoutImpl = globalThis.setTimeout?.bind(globalThis),
    clearTimeoutImpl = globalThis.clearTimeout?.bind(globalThis),
    backoffBaseMs = STREAM_BACKOFF_BASE_MS,
    backoffMaxMs = STREAM_BACKOFF_MAX_MS,
    backoffJitterMs = STREAM_BACKOFF_JITTER_MS,
    cache = null,
    cacheOptions = undefined,
  } = {}) {
    this.kind = 'live'
    this.baseUrl = resolveFleetBase(baseUrl)
    this._fetch = fetchImpl
    this._EventSource = EventSourceImpl
    this._document = documentImpl
    this._random = typeof random === 'function' ? random : Math.random
    this._setTimeout = typeof setTimeoutImpl === 'function'
      ? setTimeoutImpl
      : (typeof globalThis.setTimeout === 'function' ? globalThis.setTimeout.bind(globalThis) : null)
    this._clearTimeout = typeof clearTimeoutImpl === 'function'
      ? clearTimeoutImpl
      : (typeof globalThis.clearTimeout === 'function' ? globalThis.clearTimeout.bind(globalThis) : null)
    this._backoffBaseMs = Number.isFinite(backoffBaseMs) && backoffBaseMs >= 0 ? backoffBaseMs : STREAM_BACKOFF_BASE_MS
    this._backoffMaxMs = Number.isFinite(backoffMaxMs) && backoffMaxMs >= this._backoffBaseMs ? backoffMaxMs : STREAM_BACKOFF_MAX_MS
    this._backoffJitterMs = Number.isFinite(backoffJitterMs) && backoffJitterMs >= 0 ? backoffJitterMs : STREAM_BACKOFF_JITTER_MS
    this._listeners = new Set()
    this._stream = null
    this._state = null
    this._lastEventId = null
    this._reconnectAttempt = 0
    this._reconnectTimer = null
    this._visibilityHandler = null
    this._wasHidden = false
    this._disposed = false
    this.cache = cache instanceof ClientRequestCache ? cache : new ClientRequestCache(cacheOptions)
  }

  cancelScope(scope) {
    return this.cache.cancelScope(scope)
  }

  clearClientCache(namespace = undefined) {
    return this.cache.clear(namespace)
  }

  getCacheStats() {
    return this.cache.stats()
  }

  openStream({ lastEventId = this._lastEventId } = {}) {
    if (typeof this._EventSource !== 'function') return null
    const params = new URLSearchParams({ delta: '1', planets: '1' })
    if (lastEventId !== null && lastEventId !== undefined && String(lastEventId).trim() !== '') {
      params.set('lastEventId', String(lastEventId).trim())
    }
    return new this._EventSource(`${this.baseUrl}/stream?${params.toString()}`)
  }

  _recordEventId(event) {
    const raw = event?.lastEventId
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      this._lastEventId = String(raw).trim()
    }
  }

  _computeReconnectDelayMs(attempt = this._reconnectAttempt) {
    const exp = Math.min(this._backoffMaxMs, this._backoffBaseMs * (2 ** Math.min(Math.max(0, attempt), 10)))
    const rand = Math.max(0, Math.min(1, Number(this._random()) || 0))
    const jitter = Math.floor(rand * this._backoffJitterMs)
    return exp + jitter
  }

  _clearReconnectTimer() {
    if (this._reconnectTimer !== null) {
      if (typeof this._clearTimeout === 'function') {
        try { this._clearTimeout(this._reconnectTimer) } catch { /* ignore */ }
      }
      this._reconnectTimer = null
    }
  }

  _scheduleReconnect() {
    if (this._disposed || this._listeners.size === 0 || this._reconnectTimer !== null) return
    if (typeof this._setTimeout !== 'function') return
    const delay = this._computeReconnectDelayMs(this._reconnectAttempt)
    this._reconnectAttempt += 1
    this._reconnectTimer = this._setTimeout(() => {
      this._reconnectTimer = null
      if (this._disposed || this._listeners.size === 0) return
      this._openStream()
    }, delay)
    this._reconnectTimer?.unref?.()
  }

  _attachVisibilityListener() {
    if (this._visibilityHandler || !this._document || typeof this._document.addEventListener !== 'function') return
    this._visibilityHandler = () => {
      if (this._disposed) return
      const hidden = this._document.visibilityState === 'hidden' || this._document.hidden === true
      if (hidden) {
        this._wasHidden = true
        return
      }
      if (this._listeners.size === 0) return
      const returningFromSleep = this._wasHidden
      this._wasHidden = false
      this._reconnectAttempt = 0
      const streamClosed = !this._stream || this._stream.readyState === 2
      if (streamClosed || returningFromSleep) {
        this._clearReconnectTimer()
        if (streamClosed) {
          this._closeStream()
          this._openStream()
        }
        void this.getState().then((s) => {
          if (!this._disposed && s && s.ok === true && this._listeners.size > 0) this._notify(s)
        }).catch(() => {})
      }
    }
    this._document.addEventListener('visibilitychange', this._visibilityHandler)
  }

  _detachVisibilityListener() {
    if (this._visibilityHandler && this._document && typeof this._document.removeEventListener === 'function') {
      try { this._document.removeEventListener('visibilitychange', this._visibilityHandler) } catch { /* ignore */ }
    }
    this._visibilityHandler = null
  }

  _notify(state) {
    this._state = state
    for (const listener of this._listeners) {
      try { listener(state) } catch { /* isolate subscriber errors */ }
    }
  }

  _invalidatePaneReadCache(paneId) {
    if (!paneId) return
    this.cache.invalidate({ tag: `pane:${paneId}` })
  }

  _invalidateChangedPanes(prevState, nextState) {
    if (!prevState?.panes || !Array.isArray(nextState?.panes)) return
    const prevById = new Map(prevState.panes.map((p) => [String(p.id), p]))
    for (const pane of nextState.panes) {
      const id = String(pane.id)
      const prev = prevById.get(id)
      if (!prev || prev.revision !== pane.revision || prev.status !== pane.status) {
        this._invalidatePaneReadCache(id)
      }
      prevById.delete(id)
    }
    for (const removedId of prevById.keys()) {
      this._invalidatePaneReadCache(removedId)
    }
  }

  _openStream() {
    if (this._disposed || this._stream || typeof this._EventSource !== 'function') return
    this._clearReconnectTimer()
    const es = this.openStream({ lastEventId: this._lastEventId })
    if (!es) return
    this._stream = es

    const onOpen = () => {
      if (this._stream !== es) return
      this._reconnectAttempt = 0
    }
    const onError = () => {
      if (this._stream !== es) return
      this._closeStream()
      this._scheduleReconnect()
    }
    es.onopen = onOpen
    es.onerror = onError
    es.addEventListener?.('open', onOpen)
    es.addEventListener?.('error', onError)

    es.addEventListener('state', (event) => {
      if (this._stream !== es) return
      this._recordEventId(event)
      this._reconnectAttempt = 0
      try {
        const parsed = JSON.parse(event.data)
        if (parsed && parsed.ok === true) {
          this._invalidateChangedPanes(this._state, parsed)
          this._notify(parsed)
        }
      } catch { /* ignore malformed SSE payload */ }
    })
    es.addEventListener?.('delta', (event) => {
      if (this._stream !== es) return
      this._recordEventId(event)
      this._reconnectAttempt = 0
      try {
        const delta = JSON.parse(event.data)
        if (!this._state || delta?.baseRevision !== this._state.revision) {
          void this.getState().then((state) => { if (!this._disposed && state?.ok === true) this._notify(state) }).catch(() => {})
          return
        }
        if (
          delta.revision === this._state.revision
          && !(delta.upsertPanes?.length)
          && !(delta.removePaneIds?.length)
        ) {
          return
        }
        const panes = new Map((this._state.panes || []).map((pane) => [String(pane.id), pane]))
        for (const pane of delta.upsertPanes || []) {
          const id = String(pane.id)
          panes.set(id, pane)
          this._invalidatePaneReadCache(id)
        }
        for (const id of delta.removePaneIds || []) {
          panes.delete(String(id))
          this._invalidatePaneReadCache(String(id))
        }
        this._notify({ ...this._state, ...delta, panes: [...panes.values()], ok: true })
      } catch { /* ignore malformed SSE payload */ }
    })
    es.addEventListener?.('planets', (event) => {
      if (this._stream !== es) return
      this._recordEventId(event)
      this._reconnectAttempt = 0
      try {
        const planets = JSON.parse(event.data)
        this._notify({ ...this._state, planetaryState: planets, planets, ok: true })
      } catch { /* ignore malformed SSE payload */ }
    })
    es.addEventListener?.('planets-delta', (event) => {
      if (this._stream !== es) return
      this._recordEventId(event)
      this._reconnectAttempt = 0
      try {
        const delta = JSON.parse(event.data)
        const previous = this._state?.planetaryState || { projects: [], links: [], hosts: [] }
        const projects = new Map((previous.projects || []).map((project) => [String(project.id), project]))
        for (const project of delta.upsertProjects || []) projects.set(String(project.id), project)
        for (const id of delta.removeProjectIds || []) projects.delete(String(id))
        const planets = { ...previous, ...delta, projects: [...projects.values()] }
        this._notify({ ...this._state, planetaryState: planets, planets, ok: true })
      } catch { /* ignore malformed SSE payload */ }
    })
  }

  _closeStream() {
    if (!this._stream) return
    const current = this._stream
    this._stream = null
    try { current.onopen = null } catch { /* ignore */ }
    try { current.onerror = null } catch { /* ignore */ }
    try { current.close() } catch { /* ignore */ }
  }

  subscribe(listener) {
    this._disposed = false
    this._listeners.add(listener)
    if (this._state) listener(this._state)
    if (this._listeners.size === 1) {
      this._attachVisibilityListener()
      this._openStream()
      if (!this._state) {
        void this.getState().then((s) => {
          if (!this._disposed && s && s.ok === true && this._listeners.size > 0) this._notify(s)
        }).catch(() => {})
      }
    }
    return () => {
      this._listeners.delete(listener)
      if (this._listeners.size === 0) {
        this._clearReconnectTimer()
        this._closeStream()
        this._detachVisibilityListener()
      }
    }
  }

  reconnect() {
    this._reconnectAttempt = 0
    this._clearReconnectTimer()
    this._closeStream()
    if (!this._disposed && this._listeners.size > 0) this._openStream()
    return this.getState().then((s) => {
      if (!this._disposed && s && s.ok === true) this._notify(s)
      return s
    })
  }

  async _json(url, init) {
    if (typeof this._fetch !== 'function') {
      return { ok: false, status: 503, reason: 'herdr-offline', message: 'fetch 不可用' }
    }
    const method = String(init?.method || 'GET').toUpperCase()
    const isIdempotentGet = method === 'GET'
    const attempt = async () => {
      const response = await this._fetch(url, { credentials: 'same-origin', ...init })
      let payload
      try {
        payload = await response.json()
      } catch {
        payload = { ok: false, reason: 'internal', message: `HTTP ${response.status}` }
      }
      if (payload && typeof payload === 'object') {
        return { status: response.status, ...payload }
      }
      return { ok: false, status: response.status, reason: 'internal', message: '响应格式错误' }
    }
    try {
      return await attempt()
    } catch (error) {
      if (error?.name === 'AbortError') {
        return { ok: false, status: 0, aborted: true, reason: 'aborted', message: '请求已取消' }
      }
      if (isIdempotentGet) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        try {
          return await attempt()
        } catch (retryError) {
          if (retryError?.name === 'AbortError') {
            return { ok: false, status: 0, aborted: true, reason: 'aborted', message: '请求已取消' }
          }
          const raw = String(retryError?.message ?? retryError)
          const friendly = /failed to fetch|load failed|networkerror/i.test(raw)
            ? '网络请求暂时中断，正在自动重连…'
            : raw
          return { ok: false, status: 503, reason: 'herdr-offline', message: friendly }
        }
      }
      const raw = String(error?.message ?? error)
      const friendly = /failed to fetch|load failed|networkerror/i.test(raw)
        ? '网络请求暂时中断，请稍后重试'
        : raw
      return { ok: false, status: 503, reason: 'herdr-offline', message: friendly }
    }
  }

  async _jsonConditional(url, init, { etag = null, cachedValue = undefined, signal = null } = {}) {
    if (typeof this._fetch !== 'function') {
      return cacheResponse({ ok: false, status: 503, reason: 'herdr-offline', message: 'fetch 不可用' })
    }
    const headers = { ...(init?.headers || {}) }
    if (etag) headers['if-none-match'] = etag
    const effectiveSignal = signal ?? init?.signal ?? undefined
    const attempt = async () => {
      const response = await this._fetch(url, {
        credentials: 'same-origin',
        ...init,
        headers,
        ...(effectiveSignal ? { signal: effectiveSignal } : {}),
      })
      const responseEtag = readHeader(response?.headers, 'etag')
      if (response.status === 304) {
        return cacheResponse(cachedValue, { etag: responseEtag ?? etag, notModified: true })
      }
      let payload
      try {
        payload = await response.json()
      } catch {
        payload = { ok: false, reason: 'internal', message: `HTTP ${response.status}` }
      }
      const merged = payload && typeof payload === 'object'
        ? { status: response.status, ...payload }
        : { ok: false, status: response.status, reason: 'internal', message: '响应格式错误' }
      const effectiveEtag = responseEtag || (typeof merged.etag === 'string' && merged.etag.length > 0 ? merged.etag : null)
      return cacheResponse(merged, { etag: effectiveEtag })
    }
    try {
      return await attempt()
    } catch (error) {
      if (error?.name === 'AbortError' || effectiveSignal?.aborted) throw error
      await new Promise((resolve) => setTimeout(resolve, 250))
      if (effectiveSignal?.aborted) {
        const abortErr = new Error('Request aborted')
        abortErr.name = 'AbortError'
        throw abortErr
      }
      try {
        return await attempt()
      } catch (retryError) {
        if (retryError?.name === 'AbortError' || effectiveSignal?.aborted) throw retryError
        const raw = String(retryError?.message ?? retryError)
        const friendly = /failed to fetch|load failed|networkerror/i.test(raw)
          ? '网络请求暂时中断，正在自动重连…'
          : raw
        return cacheResponse({ ok: false, status: 503, reason: 'herdr-offline', message: friendly })
      }
    }
  }

  async _cachedJson(key, url, { ttlMs, swrMs, ns, tags, scope, force = false, signal = null, init = undefined } = {}) {
    try {
      return await this.cache.get(
        key,
        ({ signal: reqSignal, etag, cachedValue }) => this._jsonConditional(url, init, {
          etag,
          cachedValue,
          signal: reqSignal,
        }),
        { ttlMs, swrMs, ns, tags, scope, force, signal },
      )
    } catch (error) {
      if (error?.name === 'AbortError') {
        return { ok: false, status: 0, aborted: true, reason: 'aborted', message: '请求已取消' }
      }
      const raw = String(error?.message ?? error)
      return { ok: false, status: 503, reason: 'herdr-offline', message: raw }
    }
  }

  async getState() {
    return await this._json(`${this.baseUrl}/state`)
  }

  async getTelemetry(options = {}) {
    const opts = typeof options === 'string' ? { section: options } : (isPlainObject(options) ? options : {})
    const section = typeof opts.section === 'string' && opts.section.trim() ? opts.section.trim() : null
    const qs = section ? `?${new URLSearchParams({ section }).toString()}` : ''
    const key = makeClientCacheKey('telemetry', section || 'all')
    return await this._cachedJson(key, `${this.baseUrl}/telemetry${qs}`, {
      ...READ_CACHE_TTLS.telemetry,
      ns: 'telemetry',
      tags: ['telemetry'],
      scope: opts.scope ?? 'route:monitor',
      force: Boolean(opts.force),
      signal: opts.signal ?? null,
    })
  }

  async getDiagnostics(options = {}) {
    const opts = isPlainObject(options) ? options : {}
    return await this._cachedJson('diagnostics:snapshot', `${this.baseUrl}/diagnostics`, {
      ...READ_CACHE_TTLS.diagnostics,
      ns: 'diagnostics',
      tags: ['diagnostics'],
      scope: opts.scope ?? 'route:monitor',
      force: Boolean(opts.force),
      signal: opts.signal ?? null,
    })
  }

  async getConflicts(options = {}) {
    const opts = isPlainObject(options) ? options : {}
    const qs = opts.force ? '?force=1' : ''
    return await this._cachedJson('conflicts:snapshot', `${this.baseUrl}/conflicts${qs}`, {
      ...READ_CACHE_TTLS.conflicts,
      ns: 'conflicts',
      tags: ['conflicts', 'git'],
      scope: opts.scope ?? 'conflicts',
      force: Boolean(opts.force),
      signal: opts.signal ?? null,
    })
  }

  async dryRunBatch(request = {}) {
    const body = isPlainObject(request) ? request : {}
    return await this._json(`${this.baseUrl}/batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, dryRun: true, confirm: false }),
    })
  }

  async runBatch(request = {}) {
    const body = isPlainObject(request) ? request : {}
    const res = await this._json(`${this.baseUrl}/batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, dryRun: false, confirm: body.confirm !== false }),
    })
    const ids = Array.isArray(body.paneIds) ? body.paneIds : (Array.isArray(body.targets) ? body.targets : [])
    for (const id of ids) this._invalidatePaneReadCache(id)
    this.cache.invalidate({ ns: 'telemetry' })
    return res
  }

  async clearCache(namespace = undefined) {
    const ns = typeof namespace === 'string'
      ? namespace.trim()
      : (isPlainObject(namespace) && typeof namespace.namespace === 'string' ? namespace.namespace.trim() : '')
    if (ns) {
      this.cache.clear(ns)
      this.cache.invalidate({ ns: 'diagnostics' })
      this.cache.invalidate({ ns: 'telemetry' })
    } else {
      this.cache.clear()
    }
    const payload = ns ? { namespace: ns } : {}
    return await this._json(`${this.baseUrl}/diagnostics/cache-clear`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async getMetrics(paneId) {
    const params = new URLSearchParams({ pane: paneId })
    return await this._json(`${this.baseUrl}/metrics?${params.toString()}`)
  }

  async getMachines({ refresh = false } = {}) {
    const qs = refresh ? '?refresh=1' : ''
    return await this._json(`${this.baseUrl}/machines${qs}`)
  }

  async getWorktrees(paneId) {
    const params = new URLSearchParams({ pane: paneId })
    return await this._json(`${this.baseUrl}/worktrees?${params.toString()}`)
  }

  async listFiles(paneId, q = '') {
    const params = new URLSearchParams({ pane: paneId })
    if (q) params.set('q', String(q))
    return await this._json(`${this.baseUrl}/files?${params.toString()}`)
  }

  async listMachines(opts) {
    return await this.getMachines(opts)
  }

  async toggleMachine(labelOrPayload, patch = undefined) {
    const payload = typeof labelOrPayload === 'string'
      ? { label: labelOrPayload, ...(patch ?? {}) }
      : labelOrPayload
    return await this._json(`${this.baseUrl}/machines/toggle`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async reconnectMachine(label) {
    const payload = typeof label === 'string' ? { label } : label
    return await this._json(`${this.baseUrl}/machines/reconnect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async connectAllMachines() {
    return await this._json(`${this.baseUrl}/machines/connect-all`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
  }

  async addMachine(payload) {
    return await this._json(`${this.baseUrl}/machines/add`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async removeMachine(label) {
    const payload = typeof label === 'string' ? { label } : label
    return await this._json(`${this.baseUrl}/machines/remove`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async getSshConfig() {
    return await this._json(`${this.baseUrl}/machines/ssh-config`)
  }

  async diagnoseMachine(label, opts = {}) {
    const payload = typeof label === 'string' ? { label, ...(isPlainObject(opts) ? opts : {}) } : label
    return await this._json(`${this.baseUrl}/machines/diagnose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  // Compatibility responses for connection panels awaiting the discovery-only API.
  async getSshConnections() { return { ok: true, hosts: [] } }
  async resetSshConnection(label) { return { ok: true, label: String(label ?? ''), closed: false } }
  async warmSshConnection(label) { return { ok: true, label: String(label ?? ''), alive: false, reused: false } }

  async ptyOpen(payload = {}) {
    return await this._json(`${this.baseUrl}/pty/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async ptyCloseKeepalive(sessionId) {
    return await this.ptyClose(sessionId)
  }

  subscribePty(sessionId, onEvent, opts = {}) {
    if (typeof this._EventSource !== 'function' || !sessionId) {
      return () => {}
    }
    const url = `${this.baseUrl}/pty/stream?id=${encodeURIComponent(sessionId)}`
    let closed = false
    let es
    try {
      es = new this._EventSource(url)
    } catch {
      opts?.onError?.(undefined, { readyState: 2 })
      return () => {}
    }
    const dispatch = (eventType) => (event) => {
      if (closed || !event?.data) return
      try {
        const parsed = JSON.parse(event.data)
        onEvent?.(parsed && typeof parsed === 'object' ? { type: parsed.type ?? eventType, ...parsed } : { type: eventType, data: event.data })
      } catch {
        onEvent?.({ type: eventType, data: event.data })
      }
    }
    es.onopen = () => { if (!closed) opts?.onOpen?.() }
    es.onmessage = dispatch('output')
    es.addEventListener?.('snapshot', dispatch('snapshot'))
    es.addEventListener?.('output', dispatch('output'))
    es.addEventListener?.('exit', dispatch('exit'))
    es.onerror = (err) => { if (!closed) opts?.onError?.(err, { readyState: es.readyState }) }
    return () => {
      closed = true
      try { es.close() } catch { /* ignore */ }
    }
  }

  async ptyWrite(sessionId, data) {
    return await this._json(`${this.baseUrl}/pty/input`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: sessionId, sessionId, data }),
    })
  }

  async ptyInput(sessionId, data) {
    return await this.ptyWrite(sessionId, data)
  }

  async ptyResize(sessionId, { cols, rows } = {}) {
    return await this._json(`${this.baseUrl}/pty/resize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: sessionId, sessionId, cols, rows }),
    })
  }

  async ptyClose(sessionId) {
    return await this._json(`${this.baseUrl}/pty/close`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: sessionId, sessionId }),
    })
  }

  async getGitDiff(paneId, { base, ignoreWhitespace, force = false, signal = null, scope = undefined } = {}) {
    const params = new URLSearchParams({ pane: paneId })
    if (base && base !== 'working') params.set('base', base)
    if (ignoreWhitespace) params.set('ignoreWhitespace', '1')
    const key = makeClientCacheKey('git', 'diff', paneId, base || 'working', ignoreWhitespace ? 1 : 0)
    return await this._cachedJson(key, `${this.baseUrl}/git?${params.toString()}`, {
      ...READ_CACHE_TTLS.gitDiff,
      ns: 'git',
      tags: ['git', `pane:${paneId}`],
      scope: scope ?? `pane:${paneId}`,
      force: Boolean(force),
      signal,
    })
  }

  async gitGraph(paneId, { limit = 40, branch = null } = {}) {
    const params = new URLSearchParams({ paneId: String(paneId ?? ''), limit: String(limit) })
    if (branch) params.set('branch', branch)
    return await this._json(this.baseUrl + '/git/graph?' + params.toString())
  }

  async gitCommit(paneId, hash) {
    const params = new URLSearchParams({ paneId: String(paneId ?? ''), hash: String(hash ?? '') })
    return await this._json(this.baseUrl + '/git/commit?' + params.toString())
  }

  async gitBranches(paneId) {
    return await this._json(this.baseUrl + '/git/branches?' + new URLSearchParams({ paneId: String(paneId ?? '') }).toString())
  }

  async gitStashes(paneId) {
    return await this._json(this.baseUrl + '/git/stashes?' + new URLSearchParams({ paneId: String(paneId ?? '') }).toString())
  }

  async gitWorkstationAction(paneId, payload = {}) {
    const res = await this._json(this.baseUrl + '/git/workstation-action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paneId, ...payload }),
    })
    this.cache.invalidate({ ns: 'git' })
    this.cache.invalidate({ ns: 'conflicts' })
    this.cache.invalidate({ ns: 'preview' })
    this._invalidatePaneReadCache(paneId)
    return res
  }

  async getGitBlame(paneId, file) {
    const params = new URLSearchParams({ pane: paneId, file })
    return await this._json(`${this.baseUrl}/git/blame?${params.toString()}`)
  }

  async getGitContext(paneId, file, start = 1, end = 40) {
    const params = new URLSearchParams({
      pane: paneId,
      file,
      start: String(start),
      end: String(end),
    })
    return await this._json(`${this.baseUrl}/git/context?${params.toString()}`)
  }

  async getGitHistory(paneId, { file, limit = 20 } = {}) {
    const params = new URLSearchParams({ pane: paneId, limit: String(limit) })
    if (file) params.set('file', file)
    return await this._json(`${this.baseUrl}/git/history?${params.toString()}`)
  }

  async gitAction(paneId, { action, file, confirm = false } = {}) {
    const res = await this._json(`${this.baseUrl}/git/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pane: paneId,
        action,
        ...(file ? { file } : {}),
        ...(confirm ? { confirm: true } : {}),
      }),
    })
    this.cache.invalidate({ ns: 'git' })
    this.cache.invalidate({ ns: 'conflicts' })
    this.cache.invalidate({ ns: 'preview' })
    this._invalidatePaneReadCache(paneId)
    return res
  }

  async renamePane(paneId, title) {
    const res = await this._json(`${this.baseUrl}/pane/rename`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pane: paneId, title }),
    })
    this._invalidatePaneReadCache(paneId)
    return res
  }


  async getCiCd(paneId) {
    const params = new URLSearchParams({ pane: paneId })
    return await this._json(`${this.baseUrl}/cicd?${params.toString()}`)
  }

  async getCiCdLogs(paneId, runId) {
    const params = new URLSearchParams({ pane: paneId, runId: String(runId) })
    return await this._json(`${this.baseUrl}/cicd/logs?${params.toString()}`)
  }

  async rerunCiCd(paneId, runId, { confirm = true } = {}) {
    return await this._json(`${this.baseUrl}/cicd/rerun`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pane: paneId, runId: String(runId), confirm: confirm === true }),
    })
  }

  async getCiCdTools({ refresh = false } = {}) {
    const qs = refresh ? '?refresh=1' : ''
    return await this._json(`${this.baseUrl}/cicd/tools${qs}`)
  }

  async resolveFile(paneId, target, { hints = [] } = {}) {
    const params = new URLSearchParams({ pane: paneId, target: String(target ?? '') })
    if (Array.isArray(hints) && hints.length > 0) {
      params.set('hints', hints.slice(0, 30).join(','))
    }
    return await this._json(`${this.baseUrl}/file/resolve?${params.toString()}`)
  }

  async getFilePreview(paneId, filePath, { start = null, end = null, rev = null, reveal = false, force = false, signal = null, scope = undefined } = {}) {
    const params = new URLSearchParams({ pane: paneId, path: String(filePath ?? '') })
    if (Number.isInteger(start) && start >= 1) params.set('start', String(start))
    if (Number.isInteger(end) && end >= 1) params.set('end', String(end))
    if (rev === 'HEAD') params.set('rev', 'HEAD')
    if (reveal) params.set('reveal', '1')
    const key = makeClientCacheKey('preview', paneId, String(filePath ?? ''), start ?? '', end ?? '', rev ?? '', reveal ? 1 : 0)
    return await this._cachedJson(key, `${this.baseUrl}/file/preview?${params.toString()}`, {
      ...READ_CACHE_TTLS.filePreview,
      ns: 'preview',
      tags: ['preview', `pane:${paneId}`],
      scope: scope ?? `pane:${paneId}`,
      force: Boolean(force),
      signal,
    })
  }

  getFileRawUrl(paneId, filePath, { download = false } = {}) {
    const params = new URLSearchParams({ pane: paneId, path: String(filePath ?? '') })
    if (download) params.set('download', '1')
    return `${this.baseUrl}/file/raw?${params.toString()}`
  }

  async getFileTree(paneId, { dir = '', showHidden = false } = {}) {
    const params = new URLSearchParams({ pane: paneId })
    if (dir) params.set('dir', dir)
    if (showHidden) params.set('showHidden', '1')
    return await this._json(`${this.baseUrl}/file/tree?${params.toString()}`)
  }

  subscribeTerminal(paneId, onFrame, opts = {}) {
    if (typeof this._EventSource !== 'function' || !paneId) {
      return () => {}
    }
    const source = opts?.source === 'recent_unwrapped' ? 'recent_unwrapped' : 'visible'
    const params = new URLSearchParams({ pane: paneId, source })
    const url = `${this.baseUrl}/terminal/stream?${params.toString()}`
    let closed = false
    let es
    try {
      es = new this._EventSource(url)
    } catch {
      opts?.onError?.()
      return () => {}
    }
    const handle = (event) => {
      if (closed || !event?.data) return
      try {
        const parsed = JSON.parse(event.data)
        onFrame?.(parsed)
      } catch { /* ignore malformed SSE payload */ }
    }
    es.onopen = () => { if (!closed) opts?.onOpen?.() }
    es.onmessage = handle
    es.addEventListener?.('screen', handle)
    es.addEventListener?.('frame', handle)
    es.onerror = (err) => { if (!closed) opts?.onError?.(err) }
    return () => {
      closed = true
      try { es.close() } catch { /* ignore */ }
    }
  }

  async terminalInput(paneId, payload = {}) {
    const res = await this._json(`${this.baseUrl}/terminal/input`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pane: paneId, ...payload }),
    })
    this.cache.delete(makeClientCacheKey('screen', paneId))
    return res
  }

  async terminalResize(paneId, { cols, rows } = {}) {
    const res = await this._json(`${this.baseUrl}/terminal/resize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pane: paneId, cols, rows }),
    })
    this.cache.delete(makeClientCacheKey('screen', paneId))
    return res
  }

  async terminalScroll(paneId, body = {}) {
    const payload = isPlainObject(body) ? body : { lines: body }
    const res = await this._json(`${this.baseUrl}/terminal/scroll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pane: paneId,
        paneId,
        ...(payload.deltaLines !== undefined ? { deltaLines: payload.deltaLines } : {}),
        ...(payload.lines !== undefined ? { lines: payload.lines } : {}),
        ...(payload.offsetFromBottom !== undefined ? { offsetFromBottom: payload.offsetFromBottom } : {}),
      }),
    })
    this.cache.delete(makeClientCacheKey('screen', paneId))
    return res
  }

  async terminalLayout(paneId, body = {}) {
    const payload = isPlainObject(body) ? body : {}
    return await this._json(`${this.baseUrl}/terminal/layout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pane: paneId, paneId, ...payload }),
    })
  }

  async getFrames(paneId, { after, before, limit, force = false, signal = null, scope = undefined } = {}) {
    const params = new URLSearchParams({ pane: paneId })
    if (after !== undefined && after !== null) params.set('after', String(after))
    if (before !== undefined && before !== null) params.set('before', String(before))
    if (limit !== undefined && limit !== null) params.set('limit', String(limit))
    const key = makeClientCacheKey('frames', paneId, after ?? '', before ?? '', limit ?? '')
    return await this._cachedJson(key, `${this.baseUrl}/frames?${params.toString()}`, {
      ...READ_CACHE_TTLS.frames,
      ns: 'frames',
      tags: ['frames', `pane:${paneId}`],
      scope: scope ?? `pane:${paneId}`,
      force: Boolean(force),
      signal,
    })
  }

  async getScreen(paneId, { force = false, signal = null, scope = undefined } = {}) {
    const params = new URLSearchParams({ pane: paneId })
    const key = makeClientCacheKey('screen', paneId)
    return await this._cachedJson(key, `${this.baseUrl}/screen?${params.toString()}`, {
      ...READ_CACHE_TTLS.screen,
      ns: 'screen',
      tags: ['screen', `pane:${paneId}`],
      scope: scope ?? `pane:${paneId}`,
      force: Boolean(force),
      signal,
    })
  }

  async act(request) {
    const res = await this._json(`${this.baseUrl}/act`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    })
    if (request?.pane) this._invalidatePaneReadCache(request.pane)
    this.cache.invalidate({ ns: 'telemetry' })
    return res
  }

  async setPolicy(write) {
    const res = await this._json(`${this.baseUrl}/policy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ write }),
    })
    this.cache.invalidate({ ns: 'telemetry' })
    return res
  }

  async listBots() {
    return await this._json(`${this.baseUrl}/bots`)
  }

  async registerBot(bot) {
    const res = await this._json(`${this.baseUrl}/bots/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(bot),
    })
    this.cache.invalidate({ ns: 'telemetry' })
    return res
  }

  async updateBot(botId, patch = {}) {
    const body = isPlainObject(patch) ? patch : {}
    return await this._json(`${this.baseUrl}/bots/${encodeURIComponent(String(botId ?? ''))}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  async rotateBotToken(botId) {
    return await this._json(`${this.baseUrl}/bots/${encodeURIComponent(String(botId ?? ''))}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    })
  }

  async getBotFrames(botId, opts = {}) {
    const options = isPlainObject(opts) ? opts : {}
    const params = new URLSearchParams()
    if (options.limit !== undefined && options.limit !== null) params.set('limit', String(options.limit))
    if (options.before) params.set('before', String(options.before))
    if (options.after) params.set('after', String(options.after))
    const qs = params.toString()
    return await this._json(`${this.baseUrl}/bots/${encodeURIComponent(String(botId ?? ''))}/frames${qs ? `?${qs}` : ''}`)
  }

  async sendBotMessage(botId, payload = {}) {
    const body = isPlainObject(payload) ? payload : { text: String(payload ?? '') }
    return await this._json(`${this.baseUrl}/bots/${encodeURIComponent(String(botId ?? ''))}/message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  async triggerBotCardAction(botId, payload = {}) {
    const body = isPlainObject(payload) ? payload : {}
    return await this._json(`${this.baseUrl}/bots/${encodeURIComponent(String(botId ?? ''))}/card-action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  async spawn(spec) {
    const res = await this._json(`${this.baseUrl}/spawn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(spec),
    })
    this.cache.invalidate({ ns: 'telemetry' })
    return res
  }

  async spawnAgent(spec) {
    return await this.spawn(spec)
  }

  async getAcp() { return await this._json(this.baseUrl + '/acp/sessions') }
  async listAcp() { return await this.getAcp() }
  async connectAcp(body = {}) {
    const res = await this._json(this.baseUrl + '/acp/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, confirm: true }) })
    if (res?.ok === true) this.cache.invalidate({ tag: 'workspace-sync:bindings' })
    return res
  }
  async disconnectAcp(id) {
    const res = await this._json(this.baseUrl + '/acp/sessions/' + encodeURIComponent(id), { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) })
    if (res?.ok === true) this.cache.invalidate({ tag: 'workspace-sync:bindings' })
    return res
  }
  async getAcpPresets(options = {}) {
    const opts = isPlainObject(options) ? options : {}
    const qs = opts.refresh ? '?refresh=1' : ''
    return await this._json(this.baseUrl + '/acp/presets' + qs)
  }
  async getAcpCatalog(options = {}) {
    const opts = isPlainObject(options) ? options : {}
    const refresh = Boolean(opts.refresh || opts.force)
    const qs = refresh ? '?refresh=1' : ''
    return await this._cachedJson('acp:catalog', `${this.baseUrl}/acp/catalog${qs}`, {
      ...READ_CACHE_TTLS.acpCatalog,
      ns: 'acp',
      tags: ['acp', 'acp:catalog'],
      scope: opts.scope ?? 'acp',
      force: refresh,
      signal: opts.signal ?? null,
    })
  }
  async getAcpRemoteSessions(options = {}) {
    const opts = isPlainObject(options) ? options : {}
    const params = new URLSearchParams()
    if (opts.presetId) params.set('presetId', String(opts.presetId))
    if (opts.profileId) params.set('profileId', String(opts.profileId))
    if (opts.cwd) params.set('cwd', String(opts.cwd))
    if (opts.cursor) params.set('cursor', String(opts.cursor))
    if (opts.sessionId) params.set('sessionId', String(opts.sessionId))
    const qs = params.toString()
    return await this._json(`${this.baseUrl}/acp/remote-sessions${qs ? `?${qs}` : ''}`)
  }
  async getAcpPresetEnv(presetId) {
    return await this._json(`${this.baseUrl}/acp/presets/${encodeURIComponent(String(presetId ?? ''))}/env`)
  }
  async saveAcpPresetEnv(presetId, payload = {}) {
    const body = isPlainObject(payload) ? payload : {}
    const res = await this._json(`${this.baseUrl}/acp/presets/${encodeURIComponent(String(presetId ?? ''))}/env`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, confirm: true }),
    })
    this.cache.invalidate({ tag: 'acp:catalog' })
    return res
  }
  async deleteAcpPresetEnv(presetId, payload = {}) {
    const body = isPlainObject(payload) ? payload : {}
    const res = await this._json(`${this.baseUrl}/acp/presets/${encodeURIComponent(String(presetId ?? ''))}/env`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, confirm: true }),
    })
    this.cache.invalidate({ tag: 'acp:catalog' })
    return res
  }
  async saveAcpProfile(profile) {
    const res = await this._json(this.baseUrl + '/acp/profiles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...profile, confirm: true }) })
    this.cache.invalidate({ tag: 'acp:catalog' })
    return res
  }
  async getAcpFrames(sessionId, opts = {}) {
    const params = new URLSearchParams()
    if (opts?.limit !== undefined && opts?.limit !== null) params.set('limit', String(opts.limit))
    const qs = params.toString()
    return await this._json(`${this.baseUrl}/acp/sessions/${encodeURIComponent(String(sessionId ?? ''))}/frames${qs ? `?${qs}` : ''}`)
  }
  async respondAcpPermission(sessionId, payload = {}) {
    const body = isPlainObject(payload) ? payload : {}
    const res = await this._json(`${this.baseUrl}/acp/sessions/${encodeURIComponent(String(sessionId ?? ''))}/permission`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res?.ok === true) {
      this.cache.invalidate({ ns: 'frames' })
      this.cache.invalidate({ ns: 'screen' })
    }
    return res
  }
  async setAcpConfig(sessionId, payload = {}) {
    const cleanId = String(sessionId ?? '')
    const body = isPlainObject(payload) ? payload : {}
    const res = await this._json(`${this.baseUrl}/acp/sessions/${encodeURIComponent(cleanId)}/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res?.ok === true) {
      if (cleanId) this._invalidatePaneReadCache(cleanId)
      if (typeof res.sessionId === 'string' && res.sessionId && res.sessionId !== cleanId) {
        this._invalidatePaneReadCache(res.sessionId)
      }
      this.cache.invalidate({ ns: 'telemetry' })
    }
    return res
  }
  async setAcpSessionConfig(sessionId, opts = {}) {
    return await this.setAcpConfig(sessionId, opts)
  }
  async respondAcpElicitation(sessionId, body = {}) {
    const cleanId = String(sessionId ?? '')
    const payload = isPlainObject(body) ? body : {}
    const res = await this._json(`${this.baseUrl}/acp/sessions/${encodeURIComponent(cleanId)}/elicitation`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (res?.ok === true) {
      this.cache.invalidate({ ns: 'frames' })
      this.cache.invalidate({ ns: 'screen' })
      this.cache.invalidate({ ns: 'telemetry' })
    }
    return res
  }
  async authenticateAcpSession(sessionId, body = {}) {
    const cleanId = String(sessionId ?? '')
    const payload = isPlainObject(body) ? body : {}
    const res = await this._json(`${this.baseUrl}/acp/sessions/${encodeURIComponent(cleanId)}/authenticate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (res?.ok === true) {
      this.cache.invalidate({ tag: 'acp:catalog' })
      this.cache.invalidate({ ns: 'telemetry' })
    }
    return res
  }
  async resumeAcpSession(sessionId, opts = {}) {
    const body = isPlainObject(opts) ? opts : {}
    const res = await this._json(`${this.baseUrl}/acp/sessions/${encodeURIComponent(String(sessionId ?? ''))}/resume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, confirm: true }),
    })
    if (res?.ok === true) {
      this.cache.invalidate({ ns: 'frames' })
      this.cache.invalidate({ ns: 'telemetry' })
      this.cache.invalidate({ tag: 'workspace-sync:bindings' })
    }
    return res
  }
  async listHistory(params = {}) {
    const qs = new URLSearchParams()
    if (isPlainObject(params)) {
      if (params.workspacePath) qs.set('workspacePath', String(params.workspacePath))
      if (params.engine) qs.set('engine', String(params.engine))
      if (params.q) qs.set('q', String(params.q))
      if (params.cursor) qs.set('cursor', String(params.cursor))
      if (Number.isInteger(params.limit) && params.limit > 0) qs.set('limit', String(params.limit))
      if (params.refresh === true || params.refresh === 1 || params.refresh === '1') qs.set('refresh', '1')
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : ''
    return await this._json(`${this.baseUrl}/acp/history${suffix}`)
  }
  async previewHistory(key, opts = {}) {
    const turns = Number.isInteger(opts?.turns) && opts.turns > 0 ? opts.turns : 1
    return await this._json(`${this.baseUrl}/acp/history/${encodeURIComponent(String(key ?? ''))}/preview?turns=${turns}`)
  }
  async importHistory(body = {}) {
    const payload = isPlainObject(body) ? body : {}
    const res = await this._json(`${this.baseUrl}/acp/history/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (res?.ok === true) {
      this.cache.invalidate({ tag: 'workspace-sync:bindings' })
      this.cache.invalidate({ ns: 'frames' })
    }
    return res
  }
  async getImport(importId) {
    return await this._json(`${this.baseUrl}/acp/history/imports/${encodeURIComponent(String(importId ?? ''))}`)
  }
  async reconnectSession(sessionId, opts = {}) {
    const payload = isPlainObject(opts) ? opts : {}
    const res = await this._json(`${this.baseUrl}/acp/sessions/${encodeURIComponent(String(sessionId ?? ''))}/reconnect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (res?.ok === true) {
      this.cache.invalidate({ tag: 'workspace-sync:bindings' })
      this.cache.invalidate({ ns: 'frames' })
    }
    return res
  }
  async probePreset(presetId, opts = {}) {
    const payload = isPlainObject(opts) ? opts : {}
    const res = await this._json(`${this.baseUrl}/acp/presets/${encodeURIComponent(String(presetId ?? ''))}/probe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (res?.ok === true) {
      this.cache.invalidate({ tag: 'acp:catalog' })
    }
    return res
  }
  async getWorkspaceSyncPrefs() { return await this._json(this.baseUrl + '/workspace-sync/prefs') }
  async saveWorkspaceSyncPrefs(body = {}) {
    const res = await this._json(this.baseUrl + '/workspace-sync/prefs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    this.cache.invalidate({ ns: 'workspace-sync' })
    return res
  }
  async hideWorkspaceSyncItem(body = {}) {
    const res = await this._json(this.baseUrl + '/workspace-sync/hide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    this.cache.invalidate({ ns: 'workspace-sync' })
    return res
  }
  async unhideWorkspaceSyncItem(body = {}) {
    const res = await this._json(this.baseUrl + '/workspace-sync/unhide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    this.cache.invalidate({ ns: 'workspace-sync' })
    return res
  }
  async getWorkspaceSyncBindings(options = {}) {
    const opts = isPlainObject(options) ? options : {}
    return await this._cachedJson('workspace-sync:bindings', `${this.baseUrl}/workspace-sync/bindings`, {
      ...READ_CACHE_TTLS.workspaceSyncBindings,
      ns: 'workspace-sync',
      tags: ['workspace-sync', 'workspace-sync:bindings'],
      scope: opts.scope ?? 'workspace-sync',
      force: Boolean(opts.force),
      signal: opts.signal ?? null,
    })
  }
  async saveWorkspaceTag(tag = {}) {
    const res = await this._json(this.baseUrl + '/workspace-sync/tags', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'upsert', tag }),
    })
    this.cache.invalidate({ ns: 'workspace-sync' })
    return res
  }
  async deleteWorkspaceTag(tagId) {
    const id = isPlainObject(tagId) ? (tagId.tagId ?? tagId.id) : tagId
    const res = await this._json(this.baseUrl + '/workspace-sync/tags', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'delete', tagId: id }),
    })
    this.cache.invalidate({ ns: 'workspace-sync' })
    return res
  }
  async updateWorkspaceMeta(kindOrBody, key, patch) {
    const body = isPlainObject(kindOrBody) ? kindOrBody : { kind: kindOrBody, key, patch }
    const res = await this._json(this.baseUrl + '/workspace-sync/meta', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    this.cache.invalidate({ ns: 'workspace-sync' })
    return res
  }
  async batchWorkspaceSync(body = {}) {
    const res = await this._json(this.baseUrl + '/workspace-sync/batch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, confirm: true }),
    })
    this.cache.invalidate({ ns: 'workspace-sync' })
    return res
  }
  async reconcileWorkspaceSync() {
    const res = await this._json(this.baseUrl + '/workspace-sync/reconcile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) })
    this.cache.invalidate({ ns: 'workspace-sync' })
    return res
  }
  async spawnWorkspaceSession(body = {}) {
    const res = await this._json(this.baseUrl + '/workspace-sync/spawn', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, confirm: true }) })
    this.cache.invalidate({ ns: 'workspace-sync' })
    return res
  }
  async switchWorkspaceEngine(body = {}) {
    const res = await this._json(this.baseUrl + '/workspace-sync/switch-engine', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, confirm: true }) })
    this.cache.invalidate({ ns: 'workspace-sync' })
    return res
  }
  async cleanupWorkspaces() {
    const res = await this._json(this.baseUrl + '/workspace-sync/cleanup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) })
    this.cache.invalidate({ ns: 'workspace-sync' })
    return res
  }
  async bridgePaneToNative(paneId) {
    const cleanId = isPlainObject(paneId) ? String(paneId.paneId ?? paneId.id ?? '').trim() : String(paneId ?? '').trim()
    const res = await this._json(`${this.baseUrl}/workspace-sync/bridge-pane`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paneId: cleanId }),
    })
    this.cache.invalidate({ ns: 'workspace-sync' })
    return res
  }

  async getTeams(options = {}) {
    const opts = isPlainObject(options) ? options : {}
    const params = new URLSearchParams()
    if (typeof opts.source === 'string' && opts.source.trim()) params.set('source', opts.source.trim())
    const qs = params.toString()
    return await this._json(`${this.baseUrl}/teams${qs ? `?${qs}` : ''}`)
  }

  async createTeam(spec = {}) {
    const body = isPlainObject(spec) ? spec : {}
    const res = await this._json(`${this.baseUrl}/teams`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    this.cache.invalidate({ ns: 'telemetry' })
    this.cache.invalidate({ ns: 'conflicts' })
    return res
  }

  async createTeamTask(teamId, task = {}) {
    const body = isPlainObject(task) ? task : {}
    const res = await this._json(`${this.baseUrl}/teams/${encodeURIComponent(String(teamId ?? ''))}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    this.cache.invalidate({ ns: 'conflicts' })
    return res
  }

  async updateTeamTask(teamId, taskId, patch = {}) {
    const body = isPlainObject(patch) ? patch : {}
    const res = await this._json(
      `${this.baseUrl}/teams/${encodeURIComponent(String(teamId ?? ''))}/tasks/${encodeURIComponent(String(taskId ?? ''))}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    )
    this.cache.invalidate({ ns: 'conflicts' })
    return res
  }

  async sendTeamMessage(teamId, payload = {}) {
    const body = isPlainObject(payload) ? payload : { text: String(payload ?? '') }
    return await this._json(`${this.baseUrl}/teams/${encodeURIComponent(String(teamId ?? ''))}/message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  async updateTeamMessage(teamId, msgId, payload = {}) {
    const body = isPlainObject(payload) ? payload : {}
    return await this._json(
      `${this.baseUrl}/teams/${encodeURIComponent(String(teamId ?? ''))}/messages/${encodeURIComponent(String(msgId ?? ''))}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    )
  }

  async convertTeamMessageToTask(teamId, msgId, payload = {}) {
    const body = isPlainObject(payload) ? payload : {}
    const res = await this._json(
      `${this.baseUrl}/teams/${encodeURIComponent(String(teamId ?? ''))}/messages/${encodeURIComponent(String(msgId ?? ''))}/to-task`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    )
    this.cache.invalidate({ ns: 'conflicts' })
    return res
  }

  async forwardTeamMessage(teamId, msgId, payload = {}) {
    const body = isPlainObject(payload) ? payload : {}
    return await this._json(
      `${this.baseUrl}/teams/${encodeURIComponent(String(teamId ?? ''))}/messages/${encodeURIComponent(String(msgId ?? ''))}/forward`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    )
  }

  async setTeamState(teamId, payload = {}) {
    const body = typeof payload === 'string' ? { action: payload } : (isPlainObject(payload) ? payload : {})
    const res = await this._json(`${this.baseUrl}/teams/${encodeURIComponent(String(teamId ?? ''))}/state`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    this.cache.invalidate({ ns: 'telemetry' })
    return res
  }

  async getTrajectoryWaterfall(opts = {}) {
    const options = isPlainObject(opts) ? opts : {}
    const params = new URLSearchParams()
    if (options.teamId) params.set('teamId', String(options.teamId))
    if (options.sessionId) params.set('sessionId', String(options.sessionId))
    if (options.paneId) params.set('paneId', String(options.paneId))
    if (options.limit !== undefined && options.limit !== null) params.set('limit', String(options.limit))
    const qs = params.toString()
    return await this._json(`${this.baseUrl}/trajectories/waterfall${qs ? `?${qs}` : ''}`)
  }

  async exportOtelTrace(opts = {}) {
    const options = isPlainObject(opts) ? opts : {}
    const params = new URLSearchParams()
    if (options.teamId) params.set('teamId', String(options.teamId))
    if (options.sessionId) params.set('sessionId', String(options.sessionId))
    if (options.paneId) params.set('paneId', String(options.paneId))
    if (options.limit !== undefined && options.limit !== null) params.set('limit', String(options.limit))
    if (options.serviceName) params.set('serviceName', String(options.serviceName))
    const qs = params.toString()
    return await this._json(`${this.baseUrl}/trajectories/otel${qs ? `?${qs}` : ''}`)
  }

  async listCheckpoints(query = {}) {
    const opts = isPlainObject(query) ? query : {}
    const params = new URLSearchParams()
    if (opts.sessionId) params.set('sessionId', String(opts.sessionId))
    if (opts.paneId) params.set('paneId', String(opts.paneId))
    if (opts.cwd) params.set('cwd', String(opts.cwd))
    if (opts.limit !== undefined && opts.limit !== null) params.set('limit', String(opts.limit))
    const qs = params.toString()
    return await this._json(`${this.baseUrl}/checkpoints${qs ? `?${qs}` : ''}`)
  }

  async createCheckpoint(body = {}) {
    const payload = isPlainObject(body) ? body : {}
    return await this._json(`${this.baseUrl}/checkpoints`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async diffCheckpoint(checkpointId, query = {}) {
    const cleanId = String(checkpointId ?? '')
    const opts = typeof query === 'string' ? { against: query } : (isPlainObject(query) ? query : {})
    const params = new URLSearchParams()
    if (opts.against) params.set('against', String(opts.against))
    const qs = params.toString()
    return await this._json(`${this.baseUrl}/checkpoints/${encodeURIComponent(cleanId)}/diff${qs ? `?${qs}` : ''}`)
  }

  async restoreCheckpoint(checkpointId, body = {}) {
    const cleanId = String(checkpointId ?? '')
    const payload = isPlainObject(body) ? body : {}
    const res = await this._json(`${this.baseUrl}/checkpoints/${encodeURIComponent(cleanId)}/restore`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (res?.ok === true) {
      this.cache.invalidate({ ns: 'gitDiff' })
      this.cache.invalidate({ ns: 'telemetry' })
    }
    return res
  }

  async forkSessionAtStep(body = {}) {
    const payload = isPlainObject(body) ? body : {}
    const res = await this._json(`${this.baseUrl}/trajectories/fork`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (res?.ok === true) {
      this.cache.invalidate({ ns: 'workspace-sync' })
      this.cache.invalidate({ ns: 'telemetry' })
    }
    return res
  }

  async compareTrajectories(leftId, rightId = undefined) {
    if (isPlainObject(leftId)) {
      const payload = leftId
      if (isPlainObject(payload.leftTrack) && isPlainObject(payload.rightTrack)) {
        return await this._json(`${this.baseUrl}/trajectories/compare`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
      }
      const left = String(payload.leftSessionId ?? payload.left ?? '').trim()
      const right = String(payload.rightSessionId ?? payload.right ?? '').trim()
      if (payload.method === 'POST') {
        return await this._json(`${this.baseUrl}/trajectories/compare`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ leftSessionId: left, rightSessionId: right }),
        })
      }
      const params = new URLSearchParams()
      if (left) params.set('left', left)
      if (right) params.set('right', right)
      const qs = params.toString()
      return await this._json(`${this.baseUrl}/trajectories/compare${qs ? `?${qs}` : ''}`)
    }
    const params = new URLSearchParams()
    if (leftId !== undefined && leftId !== null && String(leftId).trim()) params.set('left', String(leftId).trim())
    if (rightId !== undefined && rightId !== null && String(rightId).trim()) params.set('right', String(rightId).trim())
    const qs = params.toString()
    return await this._json(`${this.baseUrl}/trajectories/compare${qs ? `?${qs}` : ''}`)
  }

  /* ---- V23: Unified Inbox, Guard Policy & Atomic Handoff Edges ---- */

  async getUnifiedInbox() {
    return await this._json(`${this.baseUrl}/inbox`)
  }

  async resolveInboxItem(body = {}) {
    const res = await this._json(`${this.baseUrl}/inbox/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body && typeof body === 'object' ? body : {}),
    })
    this.cache.invalidate({ ns: 'conflicts' })
    return res
  }

  async getGuardPolicy() {
    return await this._json(`${this.baseUrl}/guards/policy`)
  }

  async saveGuardPolicy(policy = {}) {
    return await this._json(`${this.baseUrl}/guards/policy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(policy && typeof policy === 'object' ? policy : {}),
    })
  }

  async listHandoffEdges({ sessionId = null, cwd = null } = {}) {
    const params = new URLSearchParams()
    if (sessionId) params.set('sessionId', String(sessionId))
    if (cwd) params.set('cwd', String(cwd))
    const qs = params.toString()
    return await this._json(`${this.baseUrl}/handoffs${qs ? `?${qs}` : ''}`)
  }

  // ------------------------------------------------------------------------------------------------ Viewports (V26)
  // Herdr zero-write viewport leases. Writes never go through here (they use `act`); these are read-only streams.

  async openViewport(input = {}) {
    const body = isPlainObject(input) ? input : {}
    const res = await this._json(`${this.baseUrl}/viewports`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    // The server names it `leaseId`; older UI code read `viewportId`. Expose both so neither silently gets nothing.
    if (res?.ok === true && typeof res.leaseId === 'string') return { ...res, viewportId: res.leaseId }
    return res
  }

  async heartbeatViewport(leaseId) {
    if (!leaseId) return { ok: false, status: 400, reason: 'invalid-request', message: 'leaseId is required' }
    return await this._json(`${this.baseUrl}/viewports/${encodeURIComponent(String(leaseId))}/heartbeat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
  }

  /** `keepalive` so a release sent from `pagehide` still reaches the server after the page is gone. */
  async closeViewport(leaseId) {
    if (!leaseId) return { ok: false, status: 400, reason: 'invalid-request', message: 'leaseId is required' }
    return await this._json(`${this.baseUrl}/viewports/${encodeURIComponent(String(leaseId))}`, {
      method: 'DELETE',
      keepalive: true,
    })
  }

  async refreshViewportDiff(leaseId, { file = null, force = true } = {}) {
    if (!leaseId) return { ok: false, status: 400, reason: 'invalid-request', message: 'leaseId is required' }
    return await this._json(`${this.baseUrl}/viewports/${encodeURIComponent(String(leaseId))}/diff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...(file ? { file: String(file) } : {}), force: force !== false }),
    })
  }

  async viewportAction(leaseId, payload = {}) {
    if (!leaseId) return { ok: false, status: 400, reason: 'invalid-request', message: 'leaseId is required' }
    return await this._json(`${this.baseUrl}/viewports/${encodeURIComponent(String(leaseId))}/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(isPlainObject(payload) ? payload : {}),
    })
  }

  /** One lease, one EventSource. Prefer `streamViewports` when a page holds more than one lease. */
  streamViewport(leaseId, handlers = {}) {
    if (!leaseId) return () => {}
    return this._openViewportEventSource(
      `${this.baseUrl}/viewports/${encodeURIComponent(String(leaseId))}/stream`,
      handlers,
      String(leaseId),
    )
  }

  /** Many leases multiplexed over one EventSource (`/viewports/stream?ids=`); every event carries its `leaseId`. */
  streamViewports(leaseIds, handlers = {}) {
    const ids = [...new Set((Array.isArray(leaseIds) ? leaseIds : []).map((id) => String(id ?? '').trim()).filter(Boolean))]
    if (ids.length === 0) return () => {}
    return this._openViewportEventSource(
      `${this.baseUrl}/viewports/stream?ids=${ids.map((id) => encodeURIComponent(id)).join(',')}`,
      handlers,
      null,
    )
  }

  _openViewportEventSource(url, handlers, defaultLeaseId) {
    const onEvent = typeof handlers === 'function' ? handlers : handlers?.onEvent
    const onError = typeof handlers === 'object' ? handlers?.onError : null
    const onOpen = typeof handlers === 'object' ? handlers?.onOpen : null
    if (typeof this._EventSource !== 'function') {
      onError?.(undefined, { readyState: 2, unsupported: true })
      return () => {}
    }
    let closed = false
    let es
    try {
      es = new this._EventSource(url)
    } catch {
      onError?.(undefined, { readyState: 2 })
      return () => {}
    }
    const dispatch = (eventType) => (event) => {
      if (closed || !event?.data) return
      let parsed = null
      try { parsed = JSON.parse(event.data) } catch { parsed = null }
      if (!parsed || typeof parsed !== 'object') return
      const leaseId = typeof parsed.leaseId === 'string' ? parsed.leaseId : defaultLeaseId
      try { onEvent?.({ ...parsed, type: parsed.type ?? eventType, leaseId }) } catch { /* a broken consumer must not kill the stream */ }
    }
    es.onopen = () => { if (!closed) onOpen?.() }
    es.onmessage = dispatch('message')
    for (const type of ['status', 'transcript', 'diff', 'gone']) es.addEventListener?.(type, dispatch(type))
    es.onerror = (err) => { if (!closed) onError?.(err, { readyState: es.readyState }) }
    return () => {
      closed = true
      try { es.close() } catch { /* ignore */ }
    }
  }

  close() {
    this._listeners.clear()
    this._clearReconnectTimer()
    this._closeStream()
    this._detachVisibilityListener()
    this.cache.cancelAll()
  }

  dispose() {
    this._disposed = true
    this.close()
  }
}
