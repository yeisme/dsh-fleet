/**
 * Client-side registry of Herdr viewport leases (V26).
 *
 * One page may hold several leases at once (指挥台详情 + 2×2 监看墙 + 拓扑抽屉 + 右栏). Each SSE connection holds one of the
 * ~6 HTTP/1.1 connections a browser allows per origin, so the registry multiplexes every lease over ONE
 * `streamViewports(ids)` SSE connection, re-opened (debounced) when the lease set changes; the server replays
 * `status` / `transcript{reset}` / `diff` for each lease on (re)subscribe, so a re-open never duplicates frames.
 *
 * It also owns the shared 10 s heartbeat and releases every lease on `pagehide` (`closeViewport` uses keepalive).
 * Pure JS (no React); the hook in `use-viewport-lease.js` is the only intended consumer.
 */

export const HEARTBEAT_MS = 10_000
export const RESUBSCRIBE_DEBOUNCE_MS = 100
export const STREAM_RETRY_LIMIT = 3

const registries = new WeakMap()

function defaultTimers() {
  return {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id),
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (id) => globalThis.clearInterval(id),
  }
}

/**
 * @param {{ viewports: object }} client  the `createFleetApiClient()` result (its `viewports` domain is used)
 * @param {{ timers?: object, windowImpl?: object }} [options]
 */
export function createLeaseRegistry(client, { timers = defaultTimers(), windowImpl = globalThis.window ?? null } = {}) {
  const domain = client?.viewports ?? null
  /** leaseId -> { leaseId, owner, paneId, onEvent } */
  const leases = new Map()
  let unsubscribeStream = null
  let streamIds = ''
  let resubscribeTimer = null
  let heartbeatTimer = null
  let retries = 0
  let disposed = false

  const canMultiplex = () => typeof domain?.streamMany === 'function'

  const deliver = (event) => {
    const entry = event?.leaseId ? leases.get(event.leaseId) : null
    if (!entry) return
    try { entry.onEvent?.(event) } catch { /* a broken consumer must not break the others */ }
  }

  const closeStream = () => {
    if (typeof unsubscribeStream === 'function') {
      try { unsubscribeStream() } catch { /* ignore */ }
    }
    unsubscribeStream = null
    streamIds = ''
  }

  const openStream = () => {
    resubscribeTimer = null
    if (disposed) return
    const ids = [...leases.keys()]
    const key = ids.join(',')
    if (key === streamIds && unsubscribeStream) return
    closeStream()
    if (ids.length === 0) return
    streamIds = key
    const handlers = {
      onEvent: (event) => {
        retries = 0
        deliver(event)
      },
      onError: (_error, info) => {
        // readyState 2 = CLOSED: the browser will not reconnect on its own (e.g. a 4xx); 0 = it is retrying itself.
        if (info?.readyState !== 2 || disposed) return
        closeStream()
        if (retries >= STREAM_RETRY_LIMIT) {
          for (const entry of leases.values()) deliver({ type: 'stream-failed', leaseId: entry.leaseId })
          return
        }
        retries += 1
        resubscribeTimer = timers.setTimeout(openStream, RESUBSCRIBE_DEBOUNCE_MS * 2 ** retries)
      },
    }
    if (canMultiplex()) {
      unsubscribeStream = domain.streamMany(ids, handlers)
    } else if (typeof domain?.stream === 'function') {
      const subs = ids.map((id) => domain.stream(id, handlers))
      unsubscribeStream = () => subs.forEach((sub) => { try { sub?.() } catch { /* ignore */ } })
    }
  }

  const scheduleStream = () => {
    if (resubscribeTimer !== null) timers.clearTimeout(resubscribeTimer)
    resubscribeTimer = timers.setTimeout(openStream, RESUBSCRIBE_DEBOUNCE_MS)
  }

  const beat = () => {
    for (const entry of [...leases.values()]) {
      Promise.resolve(domain?.heartbeat?.(entry.leaseId)).then((res) => {
        if (res && res.ok === false && (res.status === 404 || res.reason === 'viewport-not-found')) {
          deliver({ type: 'gone', leaseId: entry.leaseId, reason: 'viewport-not-found' })
        }
      }).catch(() => {})
    }
  }

  const syncHeartbeat = () => {
    if (leases.size > 0 && heartbeatTimer === null) heartbeatTimer = timers.setInterval(beat, HEARTBEAT_MS)
    if (leases.size === 0 && heartbeatTimer !== null) {
      timers.clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
  }

  const releaseAll = () => {
    for (const leaseId of [...leases.keys()]) {
      leases.delete(leaseId)
      try { void domain?.close?.(leaseId) } catch { /* ignore */ }
    }
    closeStream()
    syncHeartbeat()
  }

  const onPageHide = () => releaseAll()
  windowImpl?.addEventListener?.('pagehide', onPageHide)

  return {
    /**
     * Track an opened lease and route its stream events to `onEvent`.
     * @returns {() => void} release: drops the subscription and DELETEs the lease (idempotent)
     */
    acquire({ leaseId, owner = 'viewport', paneId = null, onEvent }) {
      if (disposed || !leaseId) return () => {}
      leases.set(leaseId, { leaseId, owner, paneId, onEvent })
      retries = 0
      syncHeartbeat()
      scheduleStream()
      let released = false
      return () => {
        if (released) return
        released = true
        if (leases.get(leaseId)?.onEvent === onEvent) leases.delete(leaseId)
        try { void domain?.close?.(leaseId) } catch { /* ignore */ }
        syncHeartbeat()
        scheduleStream()
      }
    },
    /** Release every lease a given owner holds (e.g. the right pane when its tab closes). */
    releaseOwner(owner, paneId = null) {
      let count = 0
      for (const entry of [...leases.values()]) {
        if (entry.owner !== owner || (paneId !== null && entry.paneId !== paneId)) continue
        leases.delete(entry.leaseId)
        try { void domain?.close?.(entry.leaseId) } catch { /* ignore */ }
        count += 1
      }
      if (count > 0) {
        syncHeartbeat()
        scheduleStream()
      }
      return count
    },
    stats() {
      return { leases: leases.size, streams: unsubscribeStream ? 1 : 0, ids: [...leases.keys()] }
    },
    dispose() {
      disposed = true
      if (resubscribeTimer !== null) timers.clearTimeout(resubscribeTimer)
      releaseAll()
      windowImpl?.removeEventListener?.('pagehide', onPageHide)
    },
  }
}

/** One registry per API client (per adapter): every viewport on the page shares its stream and heartbeat. */
export function getLeaseRegistry(client) {
  if (!client || typeof client !== 'object') return null
  const key = client.adapter && typeof client.adapter === 'object' ? client.adapter : client
  let registry = registries.get(key)
  if (!registry) {
    registry = createLeaseRegistry(client)
    registries.set(key, registry)
  }
  return registry
}
