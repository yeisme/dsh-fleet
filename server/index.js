/**
 * dsh-fleet v0.2 host plugin entry.
 * Registers `/plugin/fleet/*` authenticated HTTP/SSE routes cleanly without touching host internals.
 */
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-fleet'
export const inject = ['webServer', 'connection']

export function resolveDshHome(env = process.env) {
  const explicit = typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME.trim() : null
  return explicit ? path.resolve(explicit) : path.join(os.homedir(), '.dsh')
}

export function fleetDataDir(env = process.env) {
  return path.join(resolveDshHome(env), 'fleet-v2')
}

export function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

export function apply(ctx) {
  const startedAt = Date.now()
  const routes = new Map()

  routes.set('GET /plugin/fleet/health', (_req, res) => {
    sendJson(res, 200, {
      ok: true,
      version: '0.2.0',
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      dataDir: fleetDataDir(),
    })
  })

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/plugin/fleet',
    async handler(req, res) {
      const rejection = ctx.connection?.requestRejection?.(req)
      if (rejection !== undefined) {
        sendJson(res, 403, { ok: false, reason: 'forbidden' })
        return
      }
      const method = String(req.method ?? 'GET').toUpperCase()
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/'
      const fn = routes.get(`${method} ${pathname}`)
      if (!fn) {
        sendJson(res, 404, { ok: false, reason: 'not-found' })
        return
      }
      try {
        await fn(req, res)
      } catch (error) {
        ctx.logger?.warn?.('[dsh-fleet] %s %s failed: %s', method, pathname, String(error?.message ?? error))
        if (!res.headersSent) sendJson(res, 500, { ok: false, reason: 'internal-error' })
      }
    },
  }), 'dsh-fleet: http prefix')
}
