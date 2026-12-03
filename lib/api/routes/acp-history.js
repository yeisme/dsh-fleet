import { defineRoute } from '../router.js'
import { ApiError } from '../errors.js'
import { frame as sseFrame } from '../../sse.js'
import { probePresetCapabilities } from '../../fleet/acp-capabilities.js'

export const domain = 'acp-history'

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonEmpty = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

function parsePositiveInt(raw, fallback, max) {
  if (raw === null || raw === undefined || raw === '') return fallback
  if (!/^\d+$/.test(String(raw))) throw new ApiError(400, 'invalid-request', 'parameter must be a positive integer')
  const val = Number(raw)
  if (!Number.isInteger(val) || val < 1) throw new ApiError(400, 'invalid-request', 'parameter must be a positive integer')
  return Math.min(val, max)
}

function sendJson(response, status, payload) {
  const text = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  response.end(text)
}

function throwForResultError(result, fallback) {
  const reason = nonEmpty(result?.reason) ?? 'acp-history-error'
  const message = nonEmpty(result?.message) ?? fallback
  if (reason === 'not-found' || reason === 'session-not-found' || reason === 'preset-not-found') {
    throw new ApiError(404, reason, message)
  }
  if (reason === 'auth-required') {
    throw new ApiError(401, reason, message, result?.error?.authMethods ? { authMethods: result.error.authMethods } : {})
  }
  if (reason === 'cli-not-found' || reason === 'acp-disabled') {
    throw new ApiError(503, reason, message)
  }
  if (reason === 'timeout') {
    throw new ApiError(504, reason, message)
  }
  throw new ApiError(400, reason, message)
}

export function registerRoutes(deps = {}) {
  const importer = deps.acpHistoryImporter ?? deps.historyImporter ?? null
  const acp = deps.acp ?? null

  const requireImporter = () => {
    if (!importer) throw new ApiError(503, 'acp-history-unavailable', 'ACP history importer is not configured.')
    return importer
  }

  return [
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/acp/history',
      handler: async ({ url }) => {
        const svc = requireImporter()
        const workspacePath = nonEmpty(url.searchParams.get('workspacePath'))
        const engine = nonEmpty(url.searchParams.get('engine'))
        const q = nonEmpty(url.searchParams.get('q'))
        const cursor = nonEmpty(url.searchParams.get('cursor'))
        const limit = parsePositiveInt(url.searchParams.get('limit'), 50, 200)
        const refreshRaw = url.searchParams.get('refresh')
        const refresh = refreshRaw === '1' || refreshRaw === 'true'
        return await svc.listHistory({ workspacePath, engine, q, cursor, limit, refresh })
      },
    }),

    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/acp/history/stream',
      handler: async ({ request, response }) => {
        const svc = requireImporter()
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        })
        response.write(': connected acp-history\n\n')
        const off = svc.onEvent((payload) => {
          try {
            response.write(sseFrame({ event: payload.event, data: payload.data }))
          } catch { /* client disconnected */ }
        })
        const heartbeat = setInterval(() => {
          try { response.write(': ping\n\n') } catch { /* ignore */ }
        }, 15_000)
        heartbeat.unref?.()
        const cleanup = () => {
          clearInterval(heartbeat)
          off()
        }
        request.on?.('close', cleanup)
        response.on?.('close', cleanup)
        return undefined
      },
    }),

    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/acp/history/:key/preview',
      handler: async ({ params, url }) => {
        const svc = requireImporter()
        const key = nonEmpty(params.key)
        if (!key) throw new ApiError(400, 'invalid-request', 'history key is required')
        const turns = parsePositiveInt(url.searchParams.get('turns'), 1, 20)
        const res = await svc.previewHistory(key, { turns })
        if (!res?.ok) throwForResultError(res, 'Failed to preview history entry.')
        return res
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/acp/history/import',
      body: {
        schema: (body) => isPlainObject(body) && nonEmpty(body.key) !== null,
      },
      handler: async ({ body, response }) => {
        const svc = requireImporter()
        const res = await svc.importHistory({
          key: body.key,
          mode: body.mode === 'readonly' ? 'readonly' : 'continue',
          workspacePath: nonEmpty(body.workspacePath),
          presetId: nonEmpty(body.presetId),
          strategy: nonEmpty(body.strategy),
          historyTurns: Number.isInteger(Number(body.historyTurns)) && Number(body.historyTurns) > 0
            ? Math.min(500, Number(body.historyTurns))
            : 200,
          idempotencyKey: nonEmpty(body.idempotencyKey),
          command: nonEmpty(body.command),
          args: Array.isArray(body.args) ? body.args.map(String) : undefined,
          strictResume: body.strictResume === true,
          forceLoad: body.forceLoad === true,
          // Opt-in: the job runs in the background and `GET .../imports/:importId` reports its progress.
          async: body.async === true || body.async === 'true' || body.async === 1 || body.async === '1',
        })
        if (!res?.ok && res?.state !== 'needs-auth') {
          throwForResultError(res, 'Failed to import ACP history session.')
        }
        const status = res.status === 'running' ? 202 : (res.reused ? 200 : (res.ok ? 202 : 401))
        sendJson(response, status, res)
        return undefined
      },
    }),

    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/acp/history/imports/:importId',
      handler: async ({ params }) => {
        const svc = requireImporter()
        const importId = nonEmpty(params.importId)
        if (!importId) throw new ApiError(400, 'invalid-request', 'importId is required')
        const record = svc.getImport(importId)
        if (!record) throw new ApiError(404, 'not-found', `Import job not found: ${importId}`)
        return { ok: true, ...record }
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/acp/sessions/:sessionId/reconnect',
      handler: async ({ params, body }) => {
        const svc = requireImporter()
        const sessionId = nonEmpty(params.sessionId)
        if (!sessionId) throw new ApiError(400, 'invalid-request', 'sessionId is required')
        const opts = isPlainObject(body) ? body : {}
        const res = await svc.reconnectSession(sessionId, {
          cwd: nonEmpty(opts.cwd),
          presetId: nonEmpty(opts.presetId),
          nativeSessionId: nonEmpty(opts.nativeSessionId),
          command: nonEmpty(opts.command),
          args: Array.isArray(opts.args) ? opts.args.map(String) : undefined,
          replay: opts.replay,
          forceLoad: opts.forceLoad === true,
          strictResume: opts.strictResume === true,
        })
        if (!res?.ok) throwForResultError(res, 'Failed to reconnect ACP session.')
        return res
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/acp/presets/:id/probe',
      handler: async ({ params, body }) => {
        const presetId = nonEmpty(params.id)
        if (!presetId) throw new ApiError(400, 'invalid-request', 'preset id is required')
        const opts = isPlainObject(body) ? body : {}
        const probeOpts = {
          force: opts.force === true,
          timeoutMs: Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : undefined,
          scheduler: deps.scheduler ?? undefined,
        }
        const target = nonEmpty(opts.command)
          ? { presetId, command: opts.command, args: Array.isArray(opts.args) ? opts.args.map(String) : [], env: opts.env }
          : presetId
        const res = importer
          ? await importer.probePreset(target, probeOpts)
          : (acp?.provider?.probePreset
            ? await acp.provider.probePreset(target, probeOpts)
            : await probePresetCapabilities(target, probeOpts))
        if (!res?.ok) throwForResultError(res, 'Failed to probe ACP preset capabilities.')
        return res
      },
    }),
  ]
}
