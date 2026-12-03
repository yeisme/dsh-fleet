import { ApiError } from '../errors.js'
import { defineRoute } from '../router.js'

export const domain = 'viewports'

const SSE_KEEPALIVE_MS = 15_000

function getManager(deps) {
  const manager = deps?.viewports ?? null
  if (!manager) {
    throw new ApiError(503, 'viewports-unavailable', 'Viewport manager is not available.')
  }
  return manager
}

function unwrapResult(result) {
  if (!result || result.ok !== false) return result
  const status = Number.isInteger(result.status) && result.status >= 400 ? result.status : 400
  const reason = result.reason ?? result.error ?? 'viewport-error'
  const message = result.message ?? String(reason)
  const extra = {}
  if (result.revision !== undefined) extra.revision = result.revision
  throw new ApiError(status, reason, message, extra)
}

export function registerRoutes(deps = {}) {
  return [
    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/viewports',
      handler: async ({ body }) => {
        const manager = getManager(deps)
        const res = await manager.open(body ?? {})
        return unwrapResult(res)
      },
    }),

    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/viewports/:id/stream',
      handler: ({ params, request, response }) => {
        const manager = getManager(deps)
        const leaseId = params.id
        if (!manager.get(leaseId)) {
          throw new ApiError(404, 'viewport-not-found', 'Viewport lease not found.')
        }

        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })
        response.flushHeaders?.()

        const writeEvent = (event) => {
          if (response.writableEnded || response.destroyed) return
          const name = typeof event?.type === 'string' ? event.type : 'message'
          try {
            response.write(`event: ${name}\ndata: ${JSON.stringify(event)}\n\n`)
          } catch { /* socket closed */ }
        }

        const unsubscribe = manager.subscribe(leaseId, writeEvent)
        if (!unsubscribe) {
          response.end()
          return
        }

        const keepalive = setInterval(() => {
          if (response.writableEnded || response.destroyed) return
          try { response.write(': keepalive\n\n') } catch { /* ignore */ }
        }, SSE_KEEPALIVE_MS)
        keepalive.unref?.()

        let closed = false
        const cleanup = () => {
          if (closed) return
          closed = true
          clearInterval(keepalive)
          try { unsubscribe() } catch { /* ignore */ }
        }

        request.on('close', cleanup)
        response.on('close', cleanup)
        response.on('error', cleanup)
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/viewports/:id/heartbeat',
      handler: ({ params }) => {
        const manager = getManager(deps)
        const res = manager.heartbeat(params.id)
        return unwrapResult(res)
      },
    }),

    defineRoute({
      method: 'DELETE',
      path: '/plugin/fleet/viewports/:id',
      handler: ({ params }) => {
        const manager = getManager(deps)
        const res = manager.release(params.id)
        return unwrapResult(res)
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/viewports/:id/action',
      handler: async ({ params, body }) => {
        const manager = getManager(deps)
        const res = await manager.action(params.id, body ?? {})
        return unwrapResult(res)
      },
    }),
  ]
}

export const viewportsRoutes = Object.freeze({
  domain,
  registerRoutes,
})
