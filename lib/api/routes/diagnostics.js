import { defineRoute } from '../router.js'

export const domain = 'diagnostics'

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function emptyCacheStats() {
  return {
    size: 0,
    totalBytes: 0,
    maxTotalBytes: 24 * 1024 * 1024,
    maxEntries: 512,
    maxValueBytes: 524_288,
    inflight: 0,
    hits: 0,
    staleHits: 0,
    misses: 0,
    coalesced: 0,
    errors: 0,
    evictions: 0,
    savedLoads: 0,
    hitRate: 0,
    byNs: {},
  }
}

function buildConnectionsSnapshot(deps = {}) {
  const rawStreamHub = deps.streamHub ?? deps.hub ?? null
  const streamHub = typeof rawStreamHub?.getStats === 'function'
    ? rawStreamHub.getStats()
    : (typeof rawStreamHub?.stats === 'function'
      ? rawStreamHub.stats()
      : (rawStreamHub && typeof rawStreamHub.size === 'number'
        ? {
          activeClients: rawStreamHub.size,
          totalConnections: 0,
          deltaReplays: 0,
          fullResyncs: 0,
          bufferedDeltas: 0,
        }
        : null))

  const clientStats = typeof deps.client?.getStats === 'function'
    ? deps.client.getStats()
    : (typeof deps.client?.stats === 'function' ? deps.client.stats() : null)
  const stateStats = typeof deps.state?.getStats === 'function'
    ? deps.state.getStats()
    : null
  const client = clientStats
    ? { ...clientStats, ...(stateStats ? { state: stateStats } : {}) }
    : (stateStats ? { state: stateStats } : null)

  const rawSshMux = deps.sshMux ?? deps.dataPlane?.mux ?? null
  const sshMux = typeof rawSshMux?.getStats === 'function'
    ? rawSshMux.getStats()
    : (typeof rawSshMux?.stats === 'function' ? rawSshMux.stats() : null)

  const rawRemoteCache = deps.remoteCache ?? deps.dataPlane?.remoteCache ?? null
  const remoteCache = typeof rawRemoteCache?.getStats === 'function'
    ? rawRemoteCache.getStats()
    : (typeof rawRemoteCache?.stats === 'function' ? rawRemoteCache.stats() : null)

  const acp = deps.acp
    ? (typeof deps.acp.getStats === 'function'
      ? deps.acp.getStats()
      : {
        enabled: deps.acp.enabled === true,
        liveSessions: Array.isArray(deps.acp.list?.()) ? deps.acp.list().length : 0,
        catalogCache: deps.cacheHub?.stats?.()?.byNs?.['acp:catalog'] ?? null,
      })
    : null

  return {
    streamHub,
    client,
    sshMux,
    remoteCache,
    acp,
  }
}

function nonNegCount(value) {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

function buildResourcesSnapshot(deps = {}, connections = {}) {
  const viewportStats = typeof deps.viewports?.getStats === 'function'
    ? deps.viewports.getStats()
    : (typeof deps.viewports?.stats === 'function' ? deps.viewports.stats() : null)
  const ptyList = typeof deps.ptyBridge?.list === 'function' ? deps.ptyBridge.list() : null
  const ptyCount = Array.isArray(ptyList)
    ? ptyList.filter((item) => item?.exited !== true).length
    : nonNegCount(deps.ptyBridge?.getStats?.()?.active)
  const rawStreamHub = deps.streamHub ?? deps.hub ?? null
  const sseClients = nonNegCount(
    connections?.streamHub?.activeClients
    ?? (typeof rawStreamHub?.size === 'number' ? rawStreamHub.size : 0),
  )
  return {
    viewports: nonNegCount(viewportStats?.active ?? viewportStats?.viewports ?? 0),
    tails: nonNegCount(viewportStats?.tails ?? 0),
    ptys: nonNegCount(ptyCount),
    watchers: nonNegCount(viewportStats?.watchers ?? 0),
    sseClients,
  }
}

function buildDiagnosticsSnapshot(deps = {}) {
  const cacheStats = typeof deps.cacheHub?.stats === 'function'
    ? deps.cacheHub.stats()
    : emptyCacheStats()
  const schedulerStats = typeof deps.scheduler?.stats === 'function'
    ? deps.scheduler.stats()
    : { lanes: {}, openCircuits: [] }
  const reconcileStats = typeof deps.workspaceSync?.getStats === 'function'
    ? deps.workspaceSync.getStats()
    : (typeof deps.workspaceSync?.stats === 'function' ? deps.workspaceSync.stats() : null)
  const connections = buildConnectionsSnapshot(deps)
  const resources = buildResourcesSnapshot(deps, connections)
  const mem = process.memoryUsage()
  return {
    ok: true,
    at: Date.now(),
    uptimeSec: Math.round(process.uptime()),
    memory: {
      rss: mem.rss,
      heapTotal: mem.heapTotal,
      heapUsed: mem.heapUsed,
      external: mem.external,
      arrayBuffers: mem.arrayBuffers,
    },
    cacheStats,
    schedulerStats,
    reconcileStats,
    connections,
    resources,
  }
}

export function registerRoutes(deps = {}) {
  return [
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/diagnostics',
      handler: () => buildDiagnosticsSnapshot(deps),
    }),
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/diagnostics/cache-clear',
      body: {
        schema: (value) => {
          if (!isPlainObject(value)) return false
          const ns = value.namespace ?? value.ns
          if (ns === undefined || ns === null || ns === '') return true
          return typeof ns === 'string' && ns.length <= 128 && !ns.includes('\0')
        },
      },
      handler: ({ body = {} }) => {
        const rawNs = body.namespace ?? body.ns ?? null
        const namespace = typeof rawNs === 'string' && rawNs.trim() !== '' ? rawNs.trim() : null
        let cleared = 0
        if (deps.cacheHub) {
          if (namespace) {
            if (typeof deps.cacheHub.clear === 'function') {
              cleared = deps.cacheHub.clear(namespace)
            }
            if (cleared === 0 && !namespace.includes(':') && typeof deps.cacheHub.invalidate === 'function') {
              cleared = deps.cacheHub.invalidate({ prefix: `${namespace}:` })
            }
          } else if (typeof deps.cacheHub.clear === 'function') {
            cleared = deps.cacheHub.clear()
          }
        }
        const snapshot = buildDiagnosticsSnapshot(deps)
        return {
          ...snapshot,
          cleared,
          namespace,
        }
      },
    }),
  ]
}
