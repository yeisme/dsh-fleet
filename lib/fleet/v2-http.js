/**
 * Fleet v2 HTTP routes:
 *  - GET  /plugin/fleet/terminal/stream?pane=<id>
 *  - POST /plugin/fleet/terminal/input
 *  - POST /plugin/fleet/terminal/resize
 *  - POST /plugin/fleet/terminal/scroll
 *  - GET  /plugin/fleet/git?pane=<id> (or ?cwd=<path>)
 *  - GET  /plugin/fleet/telemetry
 *
 * Uses the same transport guards (`lib/security.js`) and contract error shape
 * (`{ ok: false, reason, message, detail? }`) as `lib/http.js`.
 */
import { HttpError, guardRequest, readJsonBody, requireJson } from '../security.js'
import { frame as sseFrame } from '../sse.js'
import { FleetError } from './errors.js'
import { inspectGit as defaultInspectGit } from './git-inspector.js'

export const V2_PATHS = Object.freeze({
  terminalStream: '/plugin/fleet/terminal/stream',
  terminalInput: '/plugin/fleet/terminal/input',
  terminalResize: '/plugin/fleet/terminal/resize',
  terminalScroll: '/plugin/fleet/terminal/scroll',
  git: '/plugin/fleet/git',
  telemetry: '/plugin/fleet/telemetry',
})

const MAX_ID_CHARS = 64
const DEFAULT_HEARTBEAT_MS = 15_000

const SSE_HEADERS = Object.freeze({
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-store',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
})

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isTyped = (error) => typeof error?.reason === 'string' && Number.isInteger(error?.status)
const bad = (message) => new HttpError(400, 'invalid-request', message)

function json(response, status, payload, headers = {}) {
  const text = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
    ...headers,
  })
  response.end(text)
}

function errorBody(error) {
  const body = { ok: false, reason: error.reason, message: error.message }
  if (error.detail !== undefined) body.detail = error.detail
  return body
}

/** `code @ file:line:col` of the first stack frame; never the error message (may contain request content). */
function where(error) {
  const stackLine = String(error?.stack ?? '').split('\n').find((line) => line.trimStart().startsWith('at '))
  return `${error?.code ?? '-'} @ ${stackLine ? stackLine.trim().replace(/^at /, '') : 'unknown'}`
}

function paneParam(url) {
  const pane = url.searchParams.get('pane')
  if (pane === null || pane === '') throw bad('pane is required')
  if (pane.length > MAX_ID_CHARS) throw bad('pane is too long')
  return pane
}

function paneFromBody(body) {
  if (!isPlainObject(body)) throw bad('request body must be a JSON object')
  const pane = body.pane ?? body.paneId
  if (typeof pane !== 'string' || pane === '') throw bad('pane is required')
  if (pane.length > MAX_ID_CHARS) throw bad('pane is too long')
  return pane
}

/**
 * @param {object} deps
 * @param {object} deps.terminalBridge
 * @param {Function} [deps.gitInspector]
 * @param {object} deps.telemetry
 * @param {object} deps.service
 * @param {{ requestRejection: Function }} deps.connection
 * @param {{ warn?: Function }} [deps.logger]
 * @param {number} [deps.heartbeatMs]
 */
export function createV2Endpoints({
  terminalBridge,
  gitInspector = defaultInspectGit,
  telemetry,
  service,
  connection,
  logger,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
}) {
  const activeStreams = new Set()

  const routes = {
    [V2_PATHS.terminalStream]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = paneParam(url)
        response.writeHead(200, SSE_HEADERS)

        let closed = false
        let unsub = null
        const pingTimer = setInterval(() => {
          if (closed) return
          try { response.write(': ping\n\n') } catch { cleanup() }
        }, heartbeatMs)
        pingTimer.unref?.()

        const cleanup = () => {
          if (closed) return
          closed = true
          clearInterval(pingTimer)
          if (typeof unsub === 'function') {
            try { unsub() } catch { /* ignore */ }
            unsub = null
          }
          activeStreams.delete(cleanup)
          try { response.end() } catch { /* already closed */ }
        }

        activeStreams.add(cleanup)
        response.once('close', cleanup)
        response.once('error', cleanup)

        unsub = terminalBridge.subscribeScreen(paneId, (screen) => {
          if (closed) return
          try {
            response.write(sseFrame({ event: 'screen', id: screen.revision, data: screen }))
          } catch {
            cleanup()
          }
        })
      },
    },

    [V2_PATHS.terminalInput]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        const pane = paneFromBody(body)
        const result = await terminalBridge.sendInput(pane, { text: body.text, keys: body.keys })
        json(response, 200, result)
      },
    },

    [V2_PATHS.terminalResize]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        const pane = paneFromBody(body)
        const result = await terminalBridge.resize(pane, { cols: body.cols, rows: body.rows })
        json(response, 200, result)
      },
    },

    [V2_PATHS.terminalScroll]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        const pane = paneFromBody(body)
        const result = await terminalBridge.scroll(pane, { lines: body.lines })
        json(response, 200, result)
      },
    },

    [V2_PATHS.git]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = url.searchParams.get('pane')
        const cwdParam = url.searchParams.get('cwd')
        let targetCwd = null

        if (paneId !== null && paneId !== '') {
          if (paneId.length > MAX_ID_CHARS) throw bad('pane is too long')
          const state = service?.state?.()
          const pane = state?.panes?.find((candidate) => candidate.id === paneId)
          if (!pane) throw new FleetError('unknown-pane', 'There is no pane with this id (it may have been closed).')
          targetCwd = typeof pane.cwd === 'string' ? pane.cwd : ''
        } else if (cwdParam !== null && cwdParam !== '') {
          targetCwd = cwdParam
        } else {
          throw bad('pane or cwd is required')
        }

        const report = await gitInspector(targetCwd)
        const payload = paneId ? { ...report, paneId } : report
        json(response, 200, payload)
      },
    },

    [V2_PATHS.telemetry]: {
      GET: async (_request, response) => {
        json(response, 200, telemetry.snapshot())
      },
    },
  }

  const endpoints = Object.entries(routes).map(([path, handlers]) => ({
    path,
    async handler(request, response) {
      try {
        guardRequest(connection, request)
        const handle = handlers[String(request.method ?? 'GET').toUpperCase()]
        if (handle === undefined) {
          throw Object.assign(new HttpError(405, 'method-not-allowed', 'method not allowed'), { allow: Object.keys(handlers).join(', ') })
        }
        await handle(request, response)
      } catch (error) {
        if (response.headersSent) {
          try { response.end() } catch { /* already closed */ }
          return
        }
        const headers = error?.allow ? { allow: error.allow } : {}
        if (error?.status === 413) headers.connection = 'close'
        if (isTyped(error)) {
          json(response, error.status, errorBody(error), headers)
          return
        }
        logger?.warn?.('fleet-v2: %s failed: %s %s', path, String(error?.name ?? 'Error'), where(error))
        json(response, 500, { ok: false, reason: 'internal', message: 'internal error' })
      }
    },
  }))

  return {
    endpoints,
    dispose() {
      for (const cleanup of [...activeStreams]) cleanup()
      activeStreams.clear()
    },
  }
}

/**
 * Register Fleet v2 routes on the DSH web server with `ctx.effect` lifecycle cleanup.
 * @param ctx host root context (`ctx.webServer`, `ctx.connection`, `ctx.effect`, `ctx.logger`)
 */
export function installV2Routes(ctx, { terminalBridge, gitInspector, telemetry, service, heartbeatMs } = {}) {
  const v2 = createV2Endpoints({
    terminalBridge,
    gitInspector,
    telemetry,
    service,
    connection: ctx.connection,
    logger: ctx.logger,
    heartbeatMs,
  })
  for (const { path, handler } of v2.endpoints) {
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path, handler }), `fleet-v2: ${path}`)
  }
  ctx.effect(() => () => v2.dispose(), 'fleet-v2: streams')
  return v2
}
