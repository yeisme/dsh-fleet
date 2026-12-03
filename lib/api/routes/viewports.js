import { ApiError } from '../errors.js'
import { defineRoute } from '../router.js'

export const domain = 'viewports'

const SSE_KEEPALIVE_MS = 15_000
/** V26: one EventSource carries every lease a page holds (detail + watch wall + drawer), well under the HTTP/1.1 cap. */
export const MAX_MULTIPLEX_LEASES = 12
const LEASE_ID_RE = /^[A-Za-z0-9:_-]{1,80}$/

/** `?ids=a,b` and/or repeated `?id=a&id=b`; trimmed, validated, de-duplicated, order kept. */
export function parseLeaseIds(url) {
  const raw = []
  for (const value of url?.searchParams?.getAll?.('ids') ?? []) raw.push(...String(value).split(','))
  for (const value of url?.searchParams?.getAll?.('id') ?? []) raw.push(String(value))
  const out = []
  for (const item of raw) {
    const id = item.trim()
    if (id && LEASE_ID_RE.test(id) && !out.includes(id)) out.push(id)
  }
  return out
}

function openSse(response) {
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  response.flushHeaders?.()
}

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
        const input = body && typeof body === 'object' && !Array.isArray(body) ? { ...body } : {}
        // A local pane's transcript binding (kind / session / cwd) is resolved on the host: the browser's contract
        // pane never carries the session path, and the client must not choose which file the host tails.
        const machine = typeof input.machine === 'string' && input.machine.trim() ? input.machine.trim() : 'local'
        if (machine === 'local' && typeof input.paneId === 'string' && typeof deps.service?.transcriptSource === 'function') {
          const source = deps.service.transcriptSource(input.paneId.trim())
          if (source) {
            input.kind = source.kind
            input.session = source.session
            input.cwd = source.cwd ?? (typeof input.cwd === 'string' ? input.cwd : null)
          }
        }
        const res = await manager.open(input)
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
      method: 'GET',
      path: '/plugin/fleet/viewports/stream',
      handler: ({ url, request, response }) => {
        const manager = getManager(deps)
        const ids = parseLeaseIds(url)
        if (ids.length === 0) {
          throw new ApiError(400, 'invalid-request', 'ids is required.')
        }
        if (ids.length > MAX_MULTIPLEX_LEASES) {
          throw new ApiError(400, 'invalid-request', `At most ${MAX_MULTIPLEX_LEASES} leases per stream.`)
        }

        openSse(response)

        // Every event names the lease it belongs to, so one client registry can route it; the manager's own
        // events only carry the viewport key, which two leases on the same pane share.
        const writeEvent = (leaseId, event) => {
          if (response.writableEnded || response.destroyed) return
          const name = typeof event?.type === 'string' ? event.type : 'message'
          try {
            response.write(`event: ${name}\ndata: ${JSON.stringify({ ...event, leaseId })}\n\n`)
          } catch { /* socket closed */ }
        }

        const unsubscribers = []
        for (const leaseId of ids) {
          const unsubscribe = manager.get(leaseId) ? manager.subscribe(leaseId, (event) => writeEvent(leaseId, event)) : null
          if (typeof unsubscribe === 'function') unsubscribers.push(unsubscribe)
          else writeEvent(leaseId, { type: 'gone', reason: 'viewport-not-found' })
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
          for (const unsubscribe of unsubscribers) {
            try { unsubscribe() } catch { /* ignore */ }
          }
        }

        request.on('close', cleanup)
        response.on('close', cleanup)
        response.on('error', cleanup)
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/viewports/:id/diff',
      handler: async ({ params, body }) => {
        const manager = getManager(deps)
        if (typeof manager.refreshDiff !== 'function') {
          throw new ApiError(501, 'unsupported', 'Diff refresh is not available.')
        }
        const file = typeof body?.file === 'string' && body.file.trim() ? body.file.trim() : null
        const res = await manager.refreshDiff(params.id, { file, force: body?.force !== false })
        // A missing lease is an error; "not a git repo" / "no cwd" is a state the Diff tab shows, not a failure.
        if (res?.ok === false && (res.status === 404 || res.reason === 'viewport-not-found' || res.error === 'viewport-not-found')) {
          return unwrapResult(res)
        }
        return res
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
