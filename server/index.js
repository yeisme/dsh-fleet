/**
 * dsh-fleet host plugin entry.
 * Wires unified `AcpRuntime` + push-driven `HerdrHub` + `FleetRunManager` over a single multiplexed SSE channel
 * (`/plugin/fleet/stream`) and lean authenticated REST endpoints (`/plugin/fleet/*`).
 */
import { randomUUID } from 'node:crypto'
import { AcpRuntime } from './acp/adapter.js'
import { HostSessionGateway } from './session-gateway.js'
import {
  buildHandoffPayload, buildPortableBundle, formatHandoffMarkdown, getOperationReceipt,
  MAX_IMPORT_UPLOAD_BYTES, readSessionExportData, sendHandoffToLocalAgy,
} from './acp/handoff.js'
import { listHistory, parseTranscriptTurnsWithMeta, resolveHistoryItem } from './acp/history.js'
import { createConfigStore, fleetDataDir, resolveDshHome } from './config.js'
import { runDoctor } from './doctor.js'
import { createLicenseStore } from './license.js'
import manifest from '../package.json' with { type: 'json' }
import { CheckpointService } from './herdr/checkpoints.js'
import { HerdrHub } from './herdr/hub.js'
import { JudgeService } from './herdr/judge.js'
import { FleetRunManager } from './herdr/runs.js'
import { sanitizePublicError, sanitizePublicPayload } from './public-error.js'

export const name = 'dsh-fleet'
export const inject = ['webServer', 'connection']
export { fleetDataDir, resolveDshHome }

const VERSION = manifest.version
const MAX_BODY_BYTES = 64 * 1024

export function sendJson(res, status, payload) {
  const body = JSON.stringify(sanitizePublicPayload(payload))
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
      try { resolve(JSON.parse(raw)) }
      catch { reject(Object.assign(new Error('invalid JSON body'), { statusCode: 400 })) }
    })
    req.on('error', reject)
  })
}

function registerSlashCommands(ctx) {
  try {
    ctx.inject?.(['commands'], (scope) => {
      const reg = scope.commands
      if (!reg || typeof reg.register !== 'function') return
      const defs = [
        {
          definitionId: 'dsh-fleet:fleet-import', name: 'fleet-import',
          description: '打开外部历史与文件导入面板（AGY / Claude / Codex / JSON / Markdown）',
          input: '[关键词或会话ID]',
          handler: async (inv) => ({
            kind: 'success',
            text: inv?.rawInput?.trim() ? `已打开历史导入（筛选：${inv.rawInput.trim()}）。` : '已打开外部历史与文件导入面板。',
          }),
        },
        {
          definitionId: 'dsh-fleet:fleet-handoff', name: 'fleet-handoff',
          description: '打开当前会话的交接上下文、便携 JSON 导出与本机 AGY 派发',
          handler: async () => ({ kind: 'success', text: '已打开交接与便携导出面板。' }),
        },
        {
          definitionId: 'dsh-fleet:fleet-engine', name: 'fleet-engine',
          description: '热切或分叉当前会话引擎（agy / claude / codex / opencode / dsh）',
          input: '<agy|claude|codex|opencode|dsh>',
          handler: async (inv) => ({
            kind: 'success',
            text: inv?.rawInput?.trim() ? `正在处理引擎指令：${inv.rawInput.trim()}` : '请指定目标引擎：agy / claude / codex / opencode / dsh',
          }),
        },
      ]
      for (const d of defs) scope.effect?.(() => reg.register(d), `dsh-fleet: cmd ${d.name}`)
    })
  } catch {}
}

export function apply(ctx) {
  const startedAt = Date.now()
  const dshHome = resolveDshHome()
  const dataDir = fleetDataDir()
  const licenseStore = createLicenseStore(dataDir)
  const configStore = createConfigStore(dataDir)
  const acp = new AcpRuntime({ ctx, configStore, dataDir, logger: ctx.logger })
  acp.attachHostServices()
  const sessions = new HostSessionGateway({ acp })
  const herdr = new HerdrHub({ configStore, dataDir, logger: ctx.logger })
  let runs = null
  const judge = new JudgeService({
    hub: herdr, dataDir, logger: ctx.logger,
    listPresets: () => acp.listPresets(),
    acquireReadOnlyClient: (preset, cwd) => acp.pool.acquireClient(preset, cwd, { readOnly: true }),
    markPoolActive: (key, delta) => acp.pool.markActive(key, delta),
    getVerifyTail: (q) => runs?.getVerifyTail(q) || '',
    onReviewSaved: (rev) => { if (runs?.tracksUid(rev.uid)) pushRunsSse() },
  })
  runs = new FleetRunManager({
    hub: herdr, dataDir, configStore,
    getLatestJudge: (uid) => judge.getLatestSummary(uid),
    logger: ctx.logger,
  })
  const checkpoints = new CheckpointService({
    hub: herdr, dataDir, logger: ctx.logger,
    onRewound: (uid) => { if (runs.tracksUid(uid)) pushRunsSse() },
  })
  herdr.onBeforePrompt = (agent, text) => checkpoints.captureAutoPrePrompt(agent, text)
  registerSlashCommands(ctx)

  const sseClients = new Map()
  let unsubHerdr = null

  function dropClient(client) {
    if (!client || client.closed) return
    client.closed = true
    if (sseClients.get(client.clientId) === client) {
      sseClients.delete(client.clientId)
      herdr.releaseClient(client.clientId)
    }
    if (sseClients.size === 0 && unsubHerdr) {
      try { unsubHerdr() } catch {}
      unsubHerdr = null
    }
  }

  function sendToClients(raw, pred = null, onSent = null) {
    for (const c of [...sseClients.values()]) {
      if (c.closed || (pred && !pred(c))) continue
      try { c.res.write(raw); onSent?.(c) } catch { dropClient(c) }
    }
  }

  function encodeSse(event, payload) {
    return `event: ${event}\ndata: ${JSON.stringify(sanitizePublicPayload(payload))}\n\n`
  }

  function writeSse(client, event, payload) {
    if (!client || client.closed) return false
    try { client.res.write(encodeSse(event, payload)); return true }
    catch { dropClient(client); return false }
  }

  const broadcastSse = (event, payload) => sendToClients(encodeSse(event, payload))
  const pushRunsSse = (st = null) => sendToClients(
    encodeSse('herdr:runs', { runs: runs.listRunsEnriched(st || herdr._statePayload()) }),
    null,
    (c) => { c.hasHerdrRuns = true },
  )

  function ensureHerdrSub() {
    if (unsubHerdr) return
    unsubHerdr = herdr.subscribe((ev) => {
      if (ev.type === 'state') {
        sendToClients(encodeSse('herdr:state', ev.payload), null, (c) => { c.hasHerdrState = true })
        pushRunsSse(ev.payload)
      } else if (ev.type === 'frame') {
        sendToClients(encodeSse('herdr:frame', ev.payload), (c) => c.watchingUid === ev.uid, (c) => { c.frameSeq += 1 })
        if (runs.tracksUid(ev.uid)) pushRunsSse()
      }
    })
  }

  const unsubRuns = runs.subscribe((ev) => {
    if (ev.type === 'runs') sendToClients(encodeSse('herdr:runs', ev.payload), null, (c) => { c.hasHerdrRuns = true })
  })

  const unsubAcp = acp.subscribe((ev) => {
    if (ev.type === 'binding') broadcastSse('acp:binding', ev.payload)
    else if (ev.type === 'presets') broadcastSse('acp:snapshot', { presets: ev.payload, bindings: acp.listBindings() })
  })
  const unsubSessionEvents = typeof ctx.on === 'function' ? ctx.on('session/event', (session, event) => {
    sessions.ingestSessionEvent(session, event)
  }) : null
  const unsubSessionGateway = sessions.subscribe((payload) => broadcastSse('acp:session-event', payload))

  const heartbeat = setInterval(() => sendToClients(': ping\n\n'), 20_000)
  heartbeat.unref?.()

  ctx.effect?.(() => () => {
    clearInterval(heartbeat)
    try { unsubAcp() } catch {}
    try { unsubSessionEvents?.() } catch {}
    try { unsubSessionGateway() } catch {}
    try { unsubRuns() } catch {}
    if (unsubHerdr) { try { unsubHerdr() } catch {}; unsubHerdr = null }
    for (const c of [...sseClients.values()]) { c.closed = true; try { c.res.end() } catch {} }
    sseClients.clear()
    void acp.disposeAll()
    runs.dispose()
    herdr.dispose()
  }, 'dsh-fleet: cleanup')

  async function handleRequest(req, res, peer = null) {
    if (!peer && (typeof ctx.connection?.requestRejection !== 'function' || ctx.connection.requestRejection(req) !== undefined)) {
      return sendJson(res, 403, { ok: false, reason: 'forbidden' })
    }

    const method = String(req.method ?? 'GET').toUpperCase()
    const url = new URL(req.url ?? '/', 'http://localhost')
    const p = url.pathname.replace(/\/+$/, '') || '/'
    let m

    // Health, Telemetry & Config
    if (method === 'GET' && p === '/plugin/fleet/health') {
      return sendJson(res, 200, {
        ok: true, version: VERSION, uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        dataDir, activeViewports: herdr.getActiveLeaseCount(),
      })
    }
    if (method === 'GET' && p === '/plugin/fleet/doctor') {
      return sendJson(res, 200, await runDoctor({ dshHome, dataDir, herdr, licenseStore }))
    }
    if (method === 'GET' && p === '/plugin/fleet/license') {
      return sendJson(res, 200, { ok: true, license: licenseStore.getStatus() })
    }
    if (method === 'POST' && p === '/plugin/fleet/license') {
      const body = await readJsonBody(req)
      const license = body?.action === 'clear' ? licenseStore.clear() : licenseStore.activate(body?.key)
      return sendJson(res, 200, { ok: true, license })
    }
    if (method === 'GET' && p === '/plugin/fleet/telemetry') {
      return sendJson(res, 200, { ok: true, acp: acp.getTelemetry(), herdr: { ...herdr.getTelemetry(), activeRuns: runs.getActiveRunCount() } })
    }
    if (method === 'GET' && p === '/plugin/fleet/config') {
      const discoveredMachines = await herdr.getDiscoveredMachines(false).catch(() => [])
      return sendJson(res, 200, { ok: true, config: configStore.load(), discoveredMachines })
    }
    if (method === 'PUT' && p === '/plugin/fleet/config') {
      const config = configStore.update(await readJsonBody(req))
      acp.refreshAdapterRoutes()
      void herdr.refreshState().catch(() => {})
      const presets = acp.listPresets()
      broadcastSse('acp:snapshot', { presets, bindings: acp.listBindings() })
      return sendJson(res, 200, { ok: true, config, presets })
    }

    // Multiplexed SSE + Watch Switcher
    if (method === 'GET' && p === '/plugin/fleet/stream') {
      const clientId = (url.searchParams.get('clientId') || '').trim() || randomUUID()
      const prev = sseClients.get(clientId)
      if (prev) {
        prev.closed = true
        try { prev.res.end() } catch {}
        sseClients.delete(clientId)
        herdr.releaseClient(clientId)
      }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' })
      const client = { clientId, res, watchingUid: null, closed: false, hasHerdrState: false, hasHerdrRuns: false, frameSeq: 0 }
      sseClients.set(clientId, client)
      req.on('close', () => dropClient(client))
      res.on?.('close', () => dropClient(client))
      writeSse(client, 'acp:snapshot', { presets: acp.listPresets(), bindings: acp.listBindings() })
      const state = await herdr.getState().catch(() => null)
      if (client.closed) return
      if (state && !client.hasHerdrState) { writeSse(client, 'herdr:state', state); client.hasHerdrState = true }
      if (!client.hasHerdrRuns) { writeSse(client, 'herdr:runs', { runs: runs.listRunsEnriched(state || herdr._statePayload()) }); client.hasHerdrRuns = true }
      ensureHerdrSub()
      return
    }
    if (method === 'POST' && p === '/plugin/fleet/watch') {
      const body = await readJsonBody(req)
      const clientId = String(body?.clientId || '').trim()
      if (!clientId) return sendJson(res, 400, { ok: false, error: 'Missing clientId' })
      const uid = typeof body?.uid === 'string' && body.uid.trim() ? body.uid.trim() : null
      const client = sseClients.get(clientId) || null
      const seqBefore = client ? client.frameSeq : 0
      if (client) client.watchingUid = uid
      const lease = herdr.setClientWatch(clientId, uid)
      let frame = null
      if (uid) {
        frame = await herdr.readViewportFrame(uid)
        if (client && !client.closed && client.watchingUid === uid && client.frameSeq === seqBefore) {
          writeSse(client, 'herdr:frame', frame)
          client.frameSeq += 1
        }
      }
      return sendJson(res, 200, { ok: true, uid, frame, activeLeases: lease.activeLeases })
    }

    // Track 1: Unified ACP Runtime
    if (method === 'GET' && p === '/plugin/fleet/acp/presets') return sendJson(res, 200, { ok: true, presets: acp.listPresets() })
    if (method === 'POST' && p === '/plugin/fleet/acp/pool/flush') {
      const { flushed } = await acp.pool.flushIdle()
      broadcastSse('acp:snapshot', { presets: acp.listPresets(), bindings: acp.listBindings() })
      return sendJson(res, 200, { ok: true, flushed, pool: acp.pool.getStats() })
    }
    if (method === 'POST' && (m = p.match(/^\/plugin\/fleet\/acp\/presets\/([^/]+)\/probe$/))) {
      const result = await acp.probePresetById(decodeURIComponent(m[1]))
      return sendJson(res, 200, { ok: true, result, presets: acp.listPresets() })
    }
    if (method === 'GET' && p === '/plugin/fleet/acp/bindings') return sendJson(res, 200, { ok: true, bindings: acp.listBindings() })
    if (method === 'POST' && (m = p.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/messages$/))) {
      return sendJson(res, 200, await sessions.send(decodeURIComponent(m[1]), await readJsonBody(req)))
    }
    if (method === 'GET' && (m = p.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/context$/))) {
      return sendJson(res, 200, sessions.observe(decodeURIComponent(m[1]), { limit: url.searchParams.get('limit') }))
    }
    if (method === 'GET' && (m = p.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/lock$/))) {
      return sendJson(res, 200, sessions.getLock(decodeURIComponent(m[1])))
    }
    if (method === 'POST' && (m = p.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/lock$/))) {
      return sendJson(res, 200, sessions.release(decodeURIComponent(m[1]), await readJsonBody(req)))
    }
    if (method === 'POST' && (m = p.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/reconcile$/))) {
      return sendJson(res, 200, sessions.reconcile(decodeURIComponent(m[1]), await readJsonBody(req)))
    }
    if (method === 'POST' && p === '/plugin/fleet/acp/sessions') {
      return sendJson(res, 200, { ok: true, binding: await acp.spawnSession(await readJsonBody(req)) })
    }
    if (method === 'POST' && (m = p.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/(switch-engine|model|mode|handoff|reset-thread)$/))) {
      const sid = decodeURIComponent(m[1]), action = m[2], body = await readJsonBody(req)
      const binding = action === 'switch-engine'
        ? await acp.switchEngine(sid, { targetEngine: body.targetEngine, modelId: body.modelId, reasoningEffort: body.reasoningEffort })
        : action === 'model' ? await acp.setModel(sid, body.modelId, body.reasoningEffort)
          : action === 'mode' ? await acp.setMode(sid, body.modeId)
            : action === 'reset-thread' ? acp.resetThread(sid)
              : acp.reconcileHandoff(sid, body?.action)
      return sendJson(res, 200, { ok: true, binding })
    }
    if (method === 'GET' && (m = p.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/export$/))) {
      const sid = decodeURIComponent(m[1])
      const data = await readSessionExportData({ hostServices: acp.hostServices, acpRuntime: acp, sessionId: sid })
      return sendJson(res, 200, {
        ok: true, sessionId: sid, title: data.title, cwd: data.cwd, engineLabel: data.engineLabel,
        bundle: buildPortableBundle(data), markdown: formatHandoffMarkdown(data), handoff: buildHandoffPayload(data),
      })
    }
    if (method === 'POST' && (m = p.match(/^\/plugin\/fleet\/acp\/sessions\/([^/]+)\/send-agy$/))) {
      const sid = decodeURIComponent(m[1]), body = await readJsonBody(req)
      const data = await readSessionExportData({ hostServices: acp.hostServices, acpRuntime: acp, sessionId: sid })
      const receipt = await sendHandoffToLocalAgy({
        presets: acp.listPresets(), pool: acp.pool, cwd: body?.cwd || data.cwd || process.cwd(),
        handoffText: buildHandoffPayload(data).text, taskPrompt: body?.taskPrompt || body?.task || '',
        submitNow: Boolean(body?.submitNow), logger: ctx.logger,
      })
      return sendJson(res, 200, { ok: true, receipt })
    }
    if (method === 'GET' && p === '/plugin/fleet/acp/history') {
      const items = await listHistory({
        presets: acp.listPresets(), pool: acp.pool, workspaceCwd: url.searchParams.get('cwd') || '',
        engine: url.searchParams.get('engine') || 'all', query: url.searchParams.get('q') || '',
        includeAcpList: url.searchParams.get('live') === '1',
      })
      return sendJson(res, 200, { ok: true, items })
    }
    if (method === 'GET' && p === '/plugin/fleet/acp/history/preview') {
      const item = await resolveHistoryItem({ key: url.searchParams.get('key') || '', presets: acp.listPresets(), pool: acp.pool })
      if (!item) return sendJson(res, 404, { ok: false, reason: 'not-found' })
      const parsed = parseTranscriptTurnsWithMeta(item)
      return sendJson(res, 200, { ok: true, item, turns: parsed.turns, totalTurns: parsed.totalTurns, truncated: parsed.truncated })
    }
    if (method === 'POST' && p === '/plugin/fleet/acp/history/import') {
      return sendJson(res, 200, { ok: true, binding: await acp.importHistory(await readJsonBody(req)) })
    }
    if (method === 'POST' && p === '/plugin/fleet/acp/history/upload') {
      return sendJson(res, 200, { ok: true, ...(await acp.importFromUpload(await readJsonBody(req, MAX_IMPORT_UPLOAD_BYTES + 64 * 1024))) })
    }
    if (method === 'POST' && p === '/plugin/fleet/acp/fork') {
      return sendJson(res, 200, { ok: true, ...(await acp.forkSessionToEngine(await readJsonBody(req))) })
    }
    if (method === 'POST' && p === '/plugin/fleet/acp/import-herdr') {
      const body = await readJsonBody(req), uid = String(body?.uid || '')
      if (!uid) return sendJson(res, 400, { ok: false, error: 'Missing Herdr uid' })
      const frame = await herdr.readViewportFrame(uid)
      const binding = await acp.importFromHerdr({
        agent: frame.agent, turns: frame.turns, screenText: frame.screen,
        presetId: body.presetId, workspaceId: body.workspaceId, cwd: body.cwd,
      })
      return sendJson(res, 200, { ok: true, binding })
    }
    if (method === 'GET' && (m = p.match(/^\/plugin\/fleet\/operations\/([^/]+)$/))) {
      const receipt = getOperationReceipt(decodeURIComponent(m[1]))
      return receipt ? sendJson(res, 200, { ok: true, receipt }) : sendJson(res, 404, { ok: false, reason: 'not-found' })
    }

    // Track 2: Push-Driven Herdr Zero-Write External Agents
    if (method === 'GET' && p === '/plugin/fleet/herdr/state') {
      return sendJson(res, 200, { ok: true, ...(await herdr.getState({ discover: url.searchParams.get('discover') === '1' })) })
    }
    if (method === 'POST' && p === '/plugin/fleet/herdr/act') {
      return sendJson(res, 200, await herdr.act({ ...(await readJsonBody(req)), origin: 'dsh-ui' }))
    }
    if (method === 'GET' && p === '/plugin/fleet/herdr/diff') {
      return sendJson(res, 200, await herdr.readDiff({ uid: url.searchParams.get('uid') || '', file: url.searchParams.get('file') || '' }))
    }
    if (method === 'POST' && p === '/plugin/fleet/herdr/git') {
      const body = await readJsonBody(req)
      const out = await herdr.gitAction({ ...body, origin: 'dsh-ui' })
      if (runs.tracksUid(body?.uid)) pushRunsSse()
      return sendJson(res, 200, out)
    }
    if (method === 'GET' && p === '/plugin/fleet/herdr/runs') {
      const st = herdr.state.updatedAt > 0 ? herdr._statePayload() : await herdr.getState().catch(() => herdr._statePayload())
      return sendJson(res, 200, { ok: true, runs: runs.listRunsEnriched(st) })
    }
    if (method === 'POST' && p === '/plugin/fleet/herdr/runs') {
      return sendJson(res, 200, { ok: true, run: await runs.createRun({ ...(await readJsonBody(req)), origin: 'dsh-ui' }) })
    }
    if (method === 'POST' && (m = p.match(/^\/plugin\/fleet\/herdr\/runs\/([^/]+)\/verify$/))) {
      return sendJson(res, 200, await runs.verifyRun(decodeURIComponent(m[1]), { ...(await readJsonBody(req)), origin: 'dsh-ui' }))
    }
    if (method === 'POST' && (m = p.match(/^\/plugin\/fleet\/herdr\/runs\/([^/]+)\/action$/))) {
      const out = await runs.runAction(decodeURIComponent(m[1]), { ...(await readJsonBody(req)), origin: 'dsh-ui' })
      return sendJson(res, 200, { ok: true, ...out })
    }
    if (method === 'DELETE' && (m = p.match(/^\/plugin\/fleet\/herdr\/runs\/([^/]+)$/))) {
      runs.deleteRun(decodeURIComponent(m[1]))
      return sendJson(res, 200, { ok: true })
    }
    if (method === 'GET' && p === '/plugin/fleet/herdr/checkpoints') {
      const uid = url.searchParams.get('uid') || ''
      return sendJson(res, 200, { ok: true, uid: uid.trim(), checkpoints: checkpoints.list(uid) })
    }
    if (method === 'POST' && p === '/plugin/fleet/herdr/checkpoints/capture') {
      return sendJson(res, 200, await checkpoints.capture({ ...(await readJsonBody(req)), origin: 'dsh-ui' }))
    }
    if (method === 'POST' && p === '/plugin/fleet/herdr/checkpoints/rewind') {
      return sendJson(res, 200, await checkpoints.rewind({ ...(await readJsonBody(req)), origin: 'dsh-ui' }))
    }
    if (method === 'GET' && p === '/plugin/fleet/herdr/judge') {
      return sendJson(res, 200, judge.list(url.searchParams.get('uid') || ''))
    }
    if (method === 'POST' && p === '/plugin/fleet/herdr/judge') {
      return sendJson(res, 200, await judge.review({ ...(await readJsonBody(req)), origin: 'dsh-ui' }))
    }
    if (method === 'POST' && p === '/plugin/fleet/herdr/open-ide') {
      return sendJson(res, 200, await herdr.openInIde({ ...(await readJsonBody(req)), origin: 'dsh-ui' }))
    }
    if (method === 'GET' && p === '/plugin/fleet/herdr/integrations') {
      return sendJson(res, 200, { ok: true, integrations: await herdr.listIntegrations() })
    }
    if (method === 'POST' && p === '/plugin/fleet/herdr/integrations/install') {
      const body = await readJsonBody(req)
      const result = await herdr.installIntegration(body?.id, { origin: 'dsh-ui' })
      return sendJson(res, 200, { ...result, integrations: await herdr.listIntegrations() })
    }
    if (method === 'POST' && p === '/plugin/fleet/herdr/manage') {
      const result = await herdr.manage({ ...(await readJsonBody(req)), origin: 'dsh-ui' })
      return sendJson(res, result.ok === false ? 207 : 200, result)
    }

    return sendJson(res, 404, { ok: false, reason: 'not-found' })
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    auth: 'required',
    path: '/plugin/fleet',
    async handler(req, res, peer) {
      try {
        if (peer && peer.principal?.kind !== 'owner') {
          return sendJson(res, 403, { ok: false, reason: 'forbidden' })
        }
        await handleRequest(req, res, peer)
      } catch (error) {
        const status = Number(error?.statusCode) || 500
        ctx.logger?.warn?.('[dsh-fleet] %s %s failed: %s', req.method, req.url, String(error?.message ?? error))
        if (!res.headersSent) {
          sendJson(res, status, {
            ok: false, code: error?.code || undefined, currentRevision: error?.currentRevision,
            error: sanitizePublicError(error?.message ?? error),
          })
        }
      }
    },
  }), 'dsh-fleet: http prefix')
}
