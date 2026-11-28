import { ApiError, errorResponse, normalizeError } from './errors.js'
import { guardRequest, readJsonBody, requireJson } from '../security.js'

const json = (response, status, payload, headers = {}) => {
  const text = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
    ...headers,
  })
  response.end(text)
}
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function compilePath(pattern) {
  if (!pattern.includes(':')) return null
  const names = []
  const regex = '^' + pattern.split('/').map((seg) => {
    if (seg.startsWith(':')) {
      names.push(seg.slice(1))
      return '([^/]+)'
    }
    return seg.replace(/[.+^$()|[\]\\]/g, '\\$&')
  }).join('/') + '$'
  return { re: new RegExp(regex), names }
}

export function defineRoute({ method, path, body = {}, policy = {}, handler }) {
  if (!method || !path || typeof handler !== 'function') throw new TypeError('route requires method, path and handler')
  return { method: String(method).toUpperCase(), path, body, policy, handler }
}

export function createApiRouter({ connection, logger, routes = [], state } = {}) {
  const exactTable = new Map()
  const paramRoutes = []
  for (const route of routes) {
    const compiled = compilePath(route.path)
    if (compiled) {
      paramRoutes.push({ route, ...compiled })
    } else {
      const list = exactTable.get(route.path) ?? []
      list.push(route)
      exactTable.set(route.path, list)
    }
  }

  const matchPath = (pathname) => {
    const exact = exactTable.get(pathname)
    if (exact && exact.length) return { candidates: exact, params: {} }
    const matched = []
    let params = {}
    for (const entry of paramRoutes) {
      const m = entry.re.exec(pathname)
      if (m) {
        if (!matched.length) {
          params = {}
          entry.names.forEach((name, idx) => { params[name] = decodeURIComponent(m[idx + 1]) })
        }
        matched.push(entry.route)
      }
    }
    return { candidates: matched, params }
  }

  const dispatch = async (request, response, path = new URL(request.url ?? '/', 'http://localhost').pathname) => {
    try {
      if (connection && typeof connection.requestRejection === 'function') guardRequest(connection, request)
      const { candidates, params } = matchPath(path)
      const method = String(request.method ?? 'GET').toUpperCase()
      const route = candidates.find((item) => item.method === method)
      if (!route) {
        if (candidates.length) {
          throw new ApiError(405, 'method-not-allowed', 'method not allowed', {
            allow: candidates.map((item) => item.method).join(', '),
          })
        }
        throw new ApiError(404, 'not-found', 'not found')
      }
      let body
      if (route.body?.schema || route.method === 'POST' || route.method === 'PUT' || route.method === 'PATCH') {
        requireJson(request)
        body = await readJsonBody(request, { limitBytes: route.body?.maxBytes ?? 262144 })
        if (route.body.schema) {
          const verdict = typeof route.body.schema === 'function'
            ? route.body.schema(body)
            : route.body.schema.safeParse?.(body)?.success
          if (!verdict) throw new ApiError(400, 'invalid-request', 'request body is invalid')
        }
      }
      if (route.policy?.confirm && body?.confirm !== true) throw new ApiError(400, 'confirm-required', 'confirm must be true')
      if (route.policy?.expectRevision && typeof state === 'function') {
        const actual = state()?.revision
        if (body?.expectRevision !== actual) throw new ApiError(409, 'screen-changed', 'revision has changed', { revision: actual })
      }
      const result = await route.handler({
        request,
        response,
        body,
        params,
        url: new URL(request.url ?? '/', 'http://localhost'),
      })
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

  return { routes: [...exactTable.values()].flat().concat(paramRoutes.map((e) => e.route)), handler: dispatch, dispatch, matchPath }
}

export function routeSchemaObject(value) { return isObject(value) }
