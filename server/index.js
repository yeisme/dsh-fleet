/**
 * dsh-fleet v0.2 host plugin entry.
 * Registers `/plugin/fleet/*` authenticated HTTP/SSE routes cleanly without touching host internals.
 */
import { AcpBridge } from './acp/bridge.js'
import { listHistory, parseTranscriptTurns } from './acp/history.js'
import { createConfigStore, fleetDataDir, resolveDshHome } from './config.js'

export const name = 'dsh-fleet'
export const inject = ['webServer', 'connection']
export { fleetDataDir, resolveDshHome }

const MAX_BODY_BYTES = 64 * 1024

export function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

export async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(Object.assign(new Error('payload too large'), { statusCode: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(Object.assign(new Error('invalid JSON body'), { statusCode: 400 }))
      }
    })
    req.on('error', reject)
  })
}

export function apply(ctx) {
  const startedAt = Date.now()
  const dataDir = fleetDataDir()
  const configStore = createConfigStore(dataDir)
  const acpBridge = new AcpBridge({ ctx, configStore, dataDir, logger: ctx.logger })
  acpBridge.attachHostServices()

  const sseClients = new Set()
  const unsubscribeBridge = acpBridge.subscribe((ev) => {
    const line = `event: ${ev.type}\ndata: ${JSON.stringify(ev.payload)}\n\n`
    for (const res of sseClients) {
      try { res.write(line) } catch { sseClients.delete(res) }
    }
  })

  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      try { res.write(': ping\n\n') } catch { sseClients.delete(res) }
    }
  }, 20_000)
  heartbeat.unref?.()

  ctx.effect?.(() => () => {
    clearInterval(heartbeat)
    unsubscribeBridge()
    for (const res of sseClients) {
      try { res.end() } catch {}
    }
    sseClients.clear()
  }, 'dsh-fleet: sse cleanup')

  async function handleRequest(req, res) {
    const rejection = ctx.connection?.requestRejection?.(req)
    if (rejection !== undefined) {
      sendJson(res, 403, { ok: false, reason: 'forbidden' })
      return
    }

    const method = String(req.method ?? 'GET').toUpperCase()
    const url = new URL(req.url ?? '/', 'http://localhost')
    const pathname = url.pathname.replace(/\/+$/, '') || '/'

    // Health
    if (method === 'GET' && pathname === '/plugin/fleet/health') {
      sendJson(res, 200, {
        ok: true,
        version: '0.2.0',
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        dataDir,
      })
      return
    }

    // Config (custom ACP commands, SSH hosts, write policy)
    if (method === 'GET' && pathname === '/plugin/fleet/config') {
      sendJson(res, 200, { ok: true, config: configStore.load() })
      return
    }
    if (method === 'PUT' && pathname === '/plugin/fleet/config') {
      const body = await readJsonBody(req)
      const config = configStore.update(body)
      sendJson(res, 200, { ok: true, config, presets: acpBridge.listPresets() })
      return
    }

    // ACP presets & probe
    if (method === 'GET' && pathname === '/plugin/fleet/acp/presets') {
      sendJson(res, 200, { ok: true, presets: acpBridge.listPresets() })
      return
    }
    const probeMatch = pathname.match(/^\/plugin\/fleet\/acp\/presets\/([^/]+)\/probe$/)
    if (method === 'POST' && probeMatch) {
      const id = decodeURIComponent(probeMatch[1])
      const result = await acpBridge.probePresetById(id)
      sendJson(res, 200, { ok: true, result, presets: acpBridge.listPresets() })
      return
    }

    // ACP bindings & SSE stream
    if (method === 'GET' && pathname === '/plugin/fleet/acp/bindings') {
      sendJson(res, 200, { ok: true, bindings: acpBridge.listBindings() })
      return
    }
    if (method === 'GET' && pathname === '/plugin/fleet/acp/stream') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      sseClients.add(res)
      res.write(`event: snapshot\ndata: ${JSON.stringify({
        presets: acpBridge.listPresets(),
        bindings: acpBridge.listBindings(),
      })}\n\n`)
      req.on('close', () => sseClients.delete(res))
      return
    }

    // ACP session spawn / reconnect / model / mode / upgrade
    if (method === 'POST' && pathname === '/plugin/fleet/acp/sessions') {
      const body = await readJsonBody(req)
      const binding = await acpBridge.spawnSession(body)
      sendJson(res, 200, { ok: true, binding })
      return
    }
    const sessionAction = pathname.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/(reconnect|model|mode|upgrade)$/)
    if (method === 'POST' && sessionAction) {
      const sessionId = decodeURIComponent(sessionAction[1])
      const action = sessionAction[2]
      const body = await readJsonBody(req)
      let binding
      if (action === 'reconnect') binding = await acpBridge.reconnectSession(sessionId)
      else if (action === 'model') binding = await acpBridge.setModel(sessionId, body.modelId)
      else if (action === 'mode') binding = await acpBridge.setMode(sessionId, body.modeId)
      else if (action === 'upgrade') binding = await acpBridge.upgradeReadonly(sessionId, body)
      sendJson(res, 200, { ok: true, binding })
      return
    }

    // ACP & local history discovery / preview / import
    if (method === 'GET' && pathname === '/plugin/fleet/acp/history') {
      const engine = url.searchParams.get('engine') || 'all'
      const query = url.searchParams.get('q') || ''
      const workspaceCwd = url.searchParams.get('cwd') || ''
      const includeAcpList = url.searchParams.get('live') === '1'
      const items = await listHistory({
        presets: acpBridge.listPresets(),
        workspaceCwd,
        engine,
        query,
        includeAcpList,
      })
      sendJson(res, 200, { ok: true, items })
      return
    }
    if (method === 'GET' && pathname === '/plugin/fleet/acp/history/preview') {
      const key = url.searchParams.get('key') || ''
      const items = await listHistory({ presets: acpBridge.listPresets(), limit: 400 })
      const item = items.find((x) => x.key === key)
      if (!item) {
        sendJson(res, 404, { ok: false, reason: 'not-found' })
        return
      }
      const turns = parseTranscriptTurns(item)
      sendJson(res, 200, { ok: true, item, turns })
      return
    }
    if (method === 'POST' && pathname === '/plugin/fleet/acp/history/import') {
      const body = await readJsonBody(req)
      const binding = await acpBridge.importHistory(body)
      sendJson(res, 200, { ok: true, binding })
      return
    }

    sendJson(res, 404, { ok: false, reason: 'not-found' })
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/plugin/fleet',
    async handler(req, res) {
      try {
        await handleRequest(req, res)
      } catch (error) {
        const status = Number(error?.statusCode) || 500
        ctx.logger?.warn?.('[dsh-fleet] %s %s failed: %s', req.method, req.url, String(error?.message ?? error))
        if (!res.headersSent) {
          sendJson(res, status, { ok: false, error: String(error?.message ?? error) })
        }
      }
    },
  }), 'dsh-fleet: http prefix')
}
