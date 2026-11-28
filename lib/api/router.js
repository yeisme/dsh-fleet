import { ApiError, errorResponse, normalizeError } from './errors.js'
import { guardRequest, readJsonBody, requireJson } from '../security.js'

const json = (response, status, payload, headers = {}) => { const text = JSON.stringify(payload); response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text), ...headers }); response.end(text) }
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export function defineRoute({ method, path, body = {}, policy = {}, handler }) {
  if (!method || !path || typeof handler !== 'function') throw new TypeError('route requires method, path and handler')
  return { method: String(method).toUpperCase(), path, body, policy, handler }
}

export function createApiRouter({ connection, logger, routes = [], state } = {}) {
  const table = new Map()
  for (const route of routes) { const list = table.get(route.path) ?? []; list.push(route); table.set(route.path, list) }
  const dispatch = async (request, response, path = new URL(request.url ?? '/', 'http://localhost').pathname) => {
    try {
      if (connection && typeof connection.requestRejection === 'function') guardRequest(connection, request)
      const candidates = table.get(path) ?? []
      const method = String(request.method ?? 'GET').toUpperCase()
      const route = candidates.find((item) => item.method === method)
      if (!route) { if (candidates.length) throw new ApiError(405, 'method-not-allowed', 'method not allowed', { allow: candidates.map((item) => item.method).join(', ') }); throw new ApiError(404, 'not-found', 'not found') }
      let body
      if (route.body?.schema || route.method === 'POST' || route.method === 'PUT' || route.method === 'PATCH') { requireJson(request); body = await readJsonBody(request, { limitBytes: route.body?.maxBytes ?? 262144 }); if (route.body.schema) { const verdict = typeof route.body.schema === 'function' ? route.body.schema(body) : route.body.schema.safeParse?.(body)?.success; if (!verdict) throw new ApiError(400, 'invalid-request', 'request body is invalid') } }
      if (route.policy?.confirm && body?.confirm !== true) throw new ApiError(400, 'confirm-required', 'confirm must be true')
      if (route.policy?.expectRevision && typeof state === 'function') { const actual = state()?.revision; if (body?.expectRevision !== actual) throw new ApiError(409, 'screen-changed', 'revision has changed', { revision: actual }) }
      const result = await route.handler({ request, response, body, url: new URL(request.url ?? '/', 'http://localhost') })
      if (!response.headersSent && result !== undefined) json(response, 200, result)
    } catch (error) {
      if (response.headersSent) { try { response.end() } catch {}; return }
      const normalized = normalizeError(error)
      const headers = normalized.allow ? { allow: normalized.allow } : {}
      if (normalized.status === 413) headers.connection = 'close'
      if (normalized.status === 500) logger?.warn?.('fleet-api: internal error')
      json(response, normalized.status, errorResponse(normalized), headers)
    }
  }
  return { routes: [...table.values()].flat(), handler: dispatch, dispatch }
}

export function routeSchemaObject(value) { return isObject(value) }
