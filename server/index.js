/**
 * dsh-fleet v0.2 host plugin entry.
 * Registers `/plugin/fleet/*` authenticated HTTP/SSE routes cleanly without touching host internals.
 */
import { AcpBridge } from './acp/bridge.js'
import {
  buildHandoffPayload,
  buildPortableBundle,
  formatHandoffMarkdown,
  getOperationReceipt,
  MAX_IMPORT_UPLOAD_BYTES,
  readSessionExportData,
  sendHandoffToLocalAgy,
} from './acp/handoff.js'
import { listHistory, parseTranscriptTurnsWithMeta, resolveHistoryItem } from './acp/history.js'
import { SharedSessionManager } from './acp/llm-adapter.js'
import { createConfigStore, fleetDataDir, resolveDshHome } from './config.js'
import { HerdrManager } from './herdr/manager.js'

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

function startSse(res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
  })
}

export function apply(ctx) {
  const startedAt = Date.now()
  const dataDir = fleetDataDir()
  const configStore = createConfigStore(dataDir)
  const acpBridge = new AcpBridge({ ctx, configStore, dataDir, logger: ctx.logger })
  acpBridge.attachHostServices()
  const sharedSessions = new SharedSessionManager({ ctx, acpBridge, configStore, dataDir, logger: ctx.logger })
  sharedSessions.attachHostServices()

  const listAllBindings = () => [...acpBridge.listBindings(), ...sharedSessions.listSharedBindings()]

  // M5 Real executable DSH slash commands (strictly non-colliding with host `/export`)
  try {
    ctx.inject?.(['commands'], (scope) => {
      const reg = scope.commands
      if (!reg || typeof reg.register !== 'function') return
      const defs = [
        {
          definitionId: 'dsh-fleet:fleet-import',
          name: 'fleet-import',
          description: '打开外部历史与文件导入选择器（AGY / Claude / Codex / JSON / Markdown）',
          input: '[关键词或会话ID]',
          handler: async (inv) => ({
            kind: 'success',
            text: inv?.rawInput?.trim()
              ? `已打开历史导入（筛选：${inv.rawInput.trim()}）。`
              : '已打开外部历史与文件导入选择器。',
          }),
        },
        {
          definitionId: 'dsh-fleet:fleet-handoff',
          name: 'fleet-handoff',
          description: '打开当前会话的交接上下文、便携 JSON 导出与本机 AGY / Herdr 派发',
          handler: async () => ({ kind: 'success', text: '已打开交接与便携导出面板。' }),
        },
        {
          definitionId: 'dsh-fleet:fleet-engine',
          name: 'fleet-engine',
          description: '带上下文分叉或切换当前会话引擎（agy / claude / codex / opencode / dsh）',
          input: '<agy|claude|codex|opencode|dsh>',
          handler: async (inv) => ({
            kind: 'success',
            text: inv?.rawInput?.trim()
              ? `正在处理引擎指令：${inv.rawInput.trim()}`
              : '请指定目标引擎：agy / claude / codex / opencode / dsh',
          }),
        },
      ]
      for (const d of defs) {
        scope.effect?.(() => reg.register(d), `dsh-fleet: cmd ${d.name}`)
      }
    })
  } catch {}

  const herdr = new HerdrManager({ configStore, dataDir, logger: ctx.logger })

  const acpSseClients = new Set()
  const allSseResponses = new Set()

  const unsubscribeBridge = acpBridge.subscribe((ev) => {
    const line = `event: ${ev.type}\ndata: ${JSON.stringify(ev.payload)}\n\n`
    for (const res of acpSseClients) {
      try { res.write(line) } catch { acpSseClients.delete(res) }
    }
  })

  const heartbeat = setInterval(() => {
    for (const res of allSseResponses) {
      try { res.write(': ping\n\n') } catch { allSseResponses.delete(res) }
    }
  }, 20_000)
  heartbeat.unref?.()

  ctx.effect?.(() => () => {
    clearInterval(heartbeat)
    unsubscribeBridge()
    void sharedSessions.disposeAll()
    herdr.dispose()
    for (const res of allSseResponses) {
      try { res.end() } catch {}
    }
    acpSseClients.clear()
    allSseResponses.clear()
  }, 'dsh-fleet: cleanup')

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
        activeViewports: herdr.getActiveLeaseCount(),
      })
      return
    }

    // Config (custom ACP commands, SSH hosts, write policy)
    if (method === 'GET' && pathname === '/plugin/fleet/config') {
      const discovered = await herdr._getDiscoveredMachines(false).catch(() => [])
      sendJson(res, 200, { ok: true, config: configStore.load(), discoveredMachines: discovered })
      return
    }
    if (method === 'PUT' && pathname === '/plugin/fleet/config') {
      const body = await readJsonBody(req)
      const config = configStore.update(body)
      sharedSessions.refreshAdapterRoutes()
      void herdr.refreshState().catch(() => {})
      sendJson(res, 200, { ok: true, config, presets: acpBridge.listPresets() })
      return
    }

    // --- Track 1: ACP ---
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
    if (method === 'GET' && pathname === '/plugin/fleet/acp/bindings') {
      sendJson(res, 200, { ok: true, bindings: listAllBindings() })
      return
    }
    if (method === 'GET' && pathname === '/plugin/fleet/acp/stream') {
      startSse(res)
      acpSseClients.add(res)
      allSseResponses.add(res)
      res.write(`event: snapshot\ndata: ${JSON.stringify({
        presets: acpBridge.listPresets(),
        bindings: listAllBindings(),
      })}\n\n`)
      req.on('close', () => {
        acpSseClients.delete(res)
        allSseResponses.delete(res)
      })
      return
    }
    if (method === 'POST' && pathname === '/plugin/fleet/acp/sessions') {
      const body = await readJsonBody(req)
      const binding = await acpBridge.spawnSession(body)
      sendJson(res, 200, { ok: true, binding })
      return
    }
    const sessionAction = pathname.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/(reconnect|model|mode|upgrade|switch-engine)$/)
    if (method === 'POST' && sessionAction) {
      const sessionId = decodeURIComponent(sessionAction[1])
      const action = sessionAction[2]
      const body = await readJsonBody(req)
      let binding
      if (action === 'switch-engine') {
        binding = await sharedSessions.switchSessionEngine({
          sessionId,
          targetEngine: body.targetEngine,
          modelId: body.modelId,
          reasoningEffort: body.reasoningEffort,
        })
      } else if (action === 'reconnect') {
        binding = await acpBridge.reconnectSession(sessionId)
      } else if (action === 'model') {
        binding = sharedSessions.getSharedBinding(sessionId)
          ? await sharedSessions.setSharedModel(sessionId, body.modelId, body.reasoningEffort)
          : await acpBridge.setModel(sessionId, body.modelId, body.reasoningEffort)
      } else if (action === 'mode') {
        binding = sharedSessions.getSharedBinding(sessionId)
          ? await sharedSessions.setSharedMode(sessionId, body.modeId)
          : await acpBridge.setMode(sessionId, body.modeId)
      } else if (action === 'upgrade') {
        binding = await acpBridge.upgradeReadonly(sessionId, body)
      }
      sendJson(res, 200, { ok: true, binding })
      return
    }
    if (method === 'GET' && pathname === '/plugin/fleet/acp/history') {
      const items = await listHistory({
        presets: acpBridge.listPresets(),
        workspaceCwd: url.searchParams.get('cwd') || '',
        engine: url.searchParams.get('engine') || 'all',
        query: url.searchParams.get('q') || '',
        includeAcpList: url.searchParams.get('live') === '1',
      })
      sendJson(res, 200, { ok: true, items })
      return
    }
    if (method === 'GET' && pathname === '/plugin/fleet/acp/history/preview') {
      const key = url.searchParams.get('key') || ''
      const item = await resolveHistoryItem({ key, presets: acpBridge.listPresets() })
      if (!item) {
        sendJson(res, 404, { ok: false, reason: 'not-found' })
        return
      }
      const parsed = parseTranscriptTurnsWithMeta(item)
      sendJson(res, 200, {
        ok: true,
        item,
        turns: parsed.turns,
        totalTurns: parsed.totalTurns,
        truncated: parsed.truncated,
      })
      return
    }
    if (method === 'POST' && pathname === '/plugin/fleet/acp/history/import') {
      const body = await readJsonBody(req)
      const binding = await acpBridge.importHistory(body)
      sendJson(res, 200, { ok: true, binding })
      return
    }
    if (method === 'POST' && pathname === '/plugin/fleet/acp/history/upload') {
      const body = await readJsonBody(req, MAX_IMPORT_UPLOAD_BYTES + 64 * 1024)
      const result = await acpBridge.importFromUpload(body)
      sendJson(res, 200, { ok: true, ...result })
      return
    }
    if (method === 'POST' && pathname === '/plugin/fleet/acp/fork') {
      const body = await readJsonBody(req)
      const result = await acpBridge.forkSessionToEngine(body)
      sendJson(res, 200, { ok: true, ...result })
      return
    }
    if (method === 'POST' && pathname === '/plugin/fleet/acp/import-herdr') {
      const body = await readJsonBody(req)
      const uid = String(body?.uid || '')
      if (!uid) {
        sendJson(res, 400, { ok: false, error: 'Missing Herdr uid' })
        return
      }
      const frame = await herdr.readViewportFrame(uid)
      const binding = await acpBridge.importFromHerdr({
        agent: frame.agent,
        turns: frame.turns,
        screenText: frame.screen,
        presetId: body.presetId,
        workspaceId: body.workspaceId,
        cwd: body.cwd,
      })
      sendJson(res, 200, { ok: true, binding })
      return
    }
    const reconcileMatch = pathname.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/handoff$/)
    if (method === 'POST' && reconcileMatch) {
      const sessionId = decodeURIComponent(reconcileMatch[1])
      const body = await readJsonBody(req)
      const binding = acpBridge.reconcileHandoff(sessionId, body?.action)
      sendJson(res, 200, { ok: true, binding })
      return
    }
    const exportMatch = pathname.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/export$/)
    if (method === 'GET' && exportMatch) {
      const sessionId = decodeURIComponent(exportMatch[1])
      const exportData = await readSessionExportData({
        hostServices: acpBridge.hostServices,
        acpBridge,
        sessionId,
      })
      const bundle = buildPortableBundle(exportData)
      const markdown = formatHandoffMarkdown(exportData)
      const handoff = buildHandoffPayload(exportData)
      sendJson(res, 200, {
        ok: true,
        sessionId,
        title: exportData.title,
        cwd: exportData.cwd,
        engineLabel: exportData.engineLabel,
        bundle,
        markdown,
        handoff,
      })
      return
    }
    const sendAgyMatch = pathname.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/send-agy$/)
    if (method === 'POST' && sendAgyMatch) {
      const sessionId = decodeURIComponent(sendAgyMatch[1])
      const body = await readJsonBody(req)
      const exportData = await readSessionExportData({
        hostServices: acpBridge.hostServices,
        acpBridge,
        sessionId,
      })
      const handoff = buildHandoffPayload(exportData)
      const receipt = await sendHandoffToLocalAgy({
        presets: acpBridge.listPresets(),
        cwd: body?.cwd || exportData.cwd || process.cwd(),
        handoffText: handoff.text,
        taskPrompt: body?.taskPrompt || '',
        submitNow: Boolean(body?.submitNow),
        logger: ctx.logger,
      })
      sendJson(res, 200, { ok: true, receipt })
      return
    }
    const receiptMatch = pathname.match(/^\/plugin\/fleet\/operations\/([^/]+)$/)
    if (method === 'GET' && receiptMatch) {
      const receipt = getOperationReceipt(decodeURIComponent(receiptMatch[1]))
      if (!receipt) {
        sendJson(res, 404, { ok: false, reason: 'not-found' })
        return
      }
      sendJson(res, 200, { ok: true, receipt })
      return
    }

    // --- Track 2: Herdr Zero-Write External Agents ---
    if (method === 'GET' && pathname === '/plugin/fleet/herdr/state') {
      const state = await herdr.refreshState({ includeDiscovered: url.searchParams.get('discover') === '1' })
      sendJson(res, 200, { ok: true, ...state, writePolicy: configStore.load().writePolicy })
      return
    }
    if (method === 'GET' && pathname === '/plugin/fleet/herdr/stream') {
      startSse(res)
      allSseResponses.add(res)
      const push = (st) => {
        try { res.write(`event: state\ndata: ${JSON.stringify({ ...st, writePolicy: configStore.load().writePolicy })}\n\n`) } catch {}
      }
      const unsub = herdr.subscribeState(push)
      req.on('close', () => {
        unsub()
        allSseResponses.delete(res)
      })
      return
    }
    if (method === 'POST' && pathname === '/plugin/fleet/herdr/act') {
      const body = await readJsonBody(req)
      const result = await herdr.act({ ...body, origin: 'dsh-ui' })
      sendJson(res, 200, result)
      return
    }
    if (method === 'GET' && pathname === '/plugin/fleet/herdr/integrations') {
      const integrations = await herdr.listIntegrations()
      sendJson(res, 200, { ok: true, integrations })
      return
    }
    if (method === 'POST' && pathname === '/plugin/fleet/herdr/integrations/install') {
      const body = await readJsonBody(req)
      const result = await herdr.installIntegration(body?.id, { origin: 'dsh-ui' })
      const integrations = await herdr.listIntegrations()
      sendJson(res, 200, { ...result, integrations })
      return
    }
    if (method === 'POST' && pathname === '/plugin/fleet/herdr/manage') {
      const body = await readJsonBody(req)
      const result = await herdr.manage({ ...body, origin: 'dsh-ui' })
      sendJson(res, result.ok === false ? 207 : 200, result)
      return
    }
    if (method === 'GET' && pathname === '/plugin/fleet/herdr/diff') {
      const uid = url.searchParams.get('uid') || ''
      const file = url.searchParams.get('file') || ''
      const result = await herdr.readDiff({ uid, file })
      sendJson(res, 200, result)
      return
    }
    if (method === 'POST' && pathname === '/plugin/fleet/herdr/viewports') {
      const body = await readJsonBody(req)
      const lease = herdr.acquireViewport(body)
      sendJson(res, 200, { ok: true, ...lease })
      return
    }
    const vpStreamMatch = pathname.match(/^\/plugin\/fleet\/herdr\/viewports\/([^/]+)\/stream$/)
    if (method === 'GET' && vpStreamMatch) {
      const leaseId = decodeURIComponent(vpStreamMatch[1])
      startSse(res)
      allSseResponses.add(res)
      const detach = herdr.attachViewportStream(leaseId, (frame) => {
        try { res.write(`event: frame\ndata: ${JSON.stringify(frame)}\n\n`) } catch {}
      })
      if (!detach) {
        res.write(`event: error\ndata: ${JSON.stringify({ reason: 'lease-not-found' })}\n\n`)
        res.end()
        allSseResponses.delete(res)
        return
      }
      req.on('close', () => {
        detach()
        allSseResponses.delete(res)
      })
      return
    }
    const vpDeleteMatch = pathname.match(/^\/plugin\/fleet\/herdr\/viewports\/([^/]+)$/)
    if (method === 'DELETE' && vpDeleteMatch) {
      const leaseId = decodeURIComponent(vpDeleteMatch[1])
      const released = herdr.releaseViewport(leaseId)
      sendJson(res, 200, { ok: true, released })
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
          sendJson(res, status, {
            ok: false,
            code: error?.code || undefined,
            currentRevision: error?.currentRevision,
            error: String(error?.message ?? error),
          })
        }
      }
    },
  }), 'dsh-fleet: http prefix')
}
