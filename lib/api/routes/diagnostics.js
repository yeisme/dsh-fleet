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
