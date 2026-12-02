/**
 * V19 Teams & Multi-Agent Trajectory Application Module (`lib/app/modules/teams.js`).
 *
 * Instantiates `TeamOrchestrator` with `fleetDataPath('teams.json')` and exposes
 * team orchestration + multi-agent trajectory waterfall & OTel GenAI trace export.
 *
 * Zero hard static import on `../fleet/trajectory-anomalies.js` so this module
 * works cleanly both standalone and when fused with Worker 1's anomaly engine.
 */
import crypto from 'node:crypto'
import { fleetDataPath } from '../../core/fleet-paths.js'
import { TeamOrchestrator } from '../../fleet/team-orchestrator.js'

const STALL_THRESHOLD_MS = 120_000
const CONTEXT_SPIKE_PERCENT = 85

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function safeProp(target, key) {
  if (!target || typeof target !== 'object') return null
  try {
    return target[key] ?? null
  } catch {
    return null
  }
}

function inferRuntime(pane) {
  if (typeof pane?.runtime === 'string' && pane.runtime.trim()) return pane.runtime.trim()
  const id = String(pane?.id ?? pane?.paneId ?? '')
  if (id.startsWith('dsh:')) {
    return pane?.parentSessionId || pane?.agent?.kind === 'dsh-subagent' ? 'dsh-subagent' : 'dsh-native'
  }
  if (id.startsWith('acp:') || pane?.agent?.session?.source === 'acp') return 'acp'
  if (pane?.agent?.kind === 'dsh-subagent') return 'dsh-subagent'
  if (pane?.agent?.kind === 'dsh') return 'dsh-native'
  return 'herdr'
}

function hexId(seed, bytes) {
  return crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, bytes * 2)
}

function msToUnixNano(ms) {
  const safe = Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : Date.now()
  return `${BigInt(safe) * 1_000_000n}`
}

function fallbackDetectSessionAnomalies(input = {}, { now = Date.now() } = {}) {
  const anomalies = []
  const sessionId = nonEmpty(input.sessionId) ?? nonEmpty(input.paneId) ?? 'unknown'
  const paneId = nonEmpty(input.paneId) ?? sessionId
  const runtime = nonEmpty(input.runtime) ?? 'herdr'
  const status = String(input.status ?? '').toLowerCase()
  const lastActivityAt = typeof input.lastActivityAt === 'number'
    ? input.lastActivityAt
    : (typeof input.outputAt === 'number' ? input.outputAt : null)

  if ((status === 'working' || status === 'running') && lastActivityAt !== null && now - lastActivityAt > STALL_THRESHOLD_MS) {
    anomalies.push({
      id: `anom:stalled:${paneId}`,
      kind: 'stalled',
      severity: 'high',
      sessionId,
      paneId,
      runtime,
      title: '长时卡顿',
      detail: `会话已持续 ${Math.round((now - lastActivityAt) / 1000)}s 无输出`,
      detectedAt: now,
      metric: { idleMs: now - lastActivityAt },
    })
  }

  const contextPercent = input.metrics?.contextPercent ?? input.context?.percent ?? null
  if (typeof contextPercent === 'number' && Number.isFinite(contextPercent) && contextPercent >= CONTEXT_SPIKE_PERCENT) {
    anomalies.push({
      id: `anom:context_spike:${paneId}`,
      kind: 'context_spike',
      severity: contextPercent >= 95 ? 'high' : 'medium',
      sessionId,
      paneId,
      runtime,
      title: '上下文陡增',
      detail: `上下文占用已达 ${Math.round(contextPercent * 10) / 10}%`,
      detectedAt: now,
      metric: { contextPercent },
    })
  }

  const spans = Array.isArray(input.spans) ? input.spans : []
  const toolCounts = new Map()
  let consecutiveErrors = 0
  let maxConsecutiveErrors = 0

  for (const span of spans) {
    if (!isObject(span)) continue
    if (span.status === 'error' || span.error) {
      consecutiveErrors += 1
      if (consecutiveErrors > maxConsecutiveErrors) maxConsecutiveErrors = consecutiveErrors
    } else {
      consecutiveErrors = 0
    }
    if (span.kind === 'tool' && nonEmpty(span.name)) {
      const key = `${span.name}:${typeof span.argsHash === 'string' ? span.argsHash : ''}`
      toolCounts.set(key, (toolCounts.get(key) ?? 0) + 1)
    }
  }

  for (const [key, count] of toolCounts.entries()) {
    if (count >= 3) {
      const toolName = key.split(':')[0]
      anomalies.push({
        id: `anom:tool_loop:${paneId}:${toolName}`,
        kind: 'tool_loop',
        severity: 'medium',
        sessionId,
        paneId,
        runtime,
        title: '工具循环',
        detail: `工具 ${toolName} 连续或重复调用 ${count} 次`,
        detectedAt: now,
        metric: { tool: toolName, count },
      })
      break
    }
  }

  if (maxConsecutiveErrors >= 3) {
    anomalies.push({
      id: `anom:retry_storm:${paneId}`,
      kind: 'retry_storm',
      severity: 'high',
      sessionId,
      paneId,
      runtime,
      title: '连续失败',
      detail: `检测到连续 ${maxConsecutiveErrors} 次工具或回合失败`,
      detectedAt: now,
      metric: { consecutiveErrors: maxConsecutiveErrors },
    })
  }

  return anomalies
}

function fallbackBuildMultiAgentWaterfall(sessions = [], { now = Date.now(), teamId = null, limit = 40 } = {}) {
  const maxTracks = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 40
  const filtered = (Array.isArray(sessions) ? sessions : [])
    .filter((s) => isObject(s))
    .filter((s) => (!teamId || s.teamId === teamId))
    .slice(0, maxTracks)

  const tracks = []
  const anomalies = []
  let minStart = Infinity
  let maxEnd = 0

  for (let i = 0; i < filtered.length; i += 1) {
    const s = filtered[i]
    const paneId = nonEmpty(s.paneId ?? s.id) ?? `session-${i + 1}`
    const sessionId = nonEmpty(s.sessionId) ?? paneId.replace(/^(?:dsh|acp):/, '')
    const runtime = nonEmpty(s.runtime) ?? inferRuntime(s)
    const label = nonEmpty(s.label ?? s.title ?? s.agent?.display ?? s.agent?.name) ?? paneId
    const rawSpans = Array.isArray(s.spans) ? s.spans.filter(isObject) : []
    const defaultStart = typeof s.startedAt === 'number'
      ? s.startedAt
      : (typeof s.stateSince === 'number' ? s.stateSince : now - 60_000)
    const defaultEnd = typeof s.endedAt === 'number'
      ? s.endedAt
      : (typeof s.outputAt === 'number' ? Math.max(s.outputAt, defaultStart + 1000) : now)

    const spans = rawSpans.length > 0
      ? rawSpans.map((sp, idx) => {
        const spStart = typeof sp.startedAt === 'number' ? sp.startedAt : defaultStart + idx * 1000
        const spDur = Number.isFinite(sp.durationMs) && sp.durationMs > 0 ? sp.durationMs : 1000
        const spEnd = typeof sp.endedAt === 'number' ? sp.endedAt : spStart + spDur
        return {
          id: nonEmpty(sp.id) ?? `${paneId}:sp:${idx + 1}`,
          kind: nonEmpty(sp.kind) ?? 'llm',
          name: nonEmpty(sp.name) ?? (sp.kind === 'tool' ? 'tool' : 'model'),
          startedAt: spStart,
          endedAt: spEnd,
          durationMs: Math.max(1, spEnd - spStart),
          status: nonEmpty(sp.status) ?? (sp.error ? 'error' : 'ok'),
          inputTokens: Number.isFinite(sp.inputTokens) ? sp.inputTokens : 0,
          outputTokens: Number.isFinite(sp.outputTokens) ? sp.outputTokens : 0,
          error: nonEmpty(sp.error) ?? null,
        }
      })
      : [{
        id: `${paneId}:sp:1`,
        kind: s.status === 'blocked' ? 'wait' : 'llm',
        name: s.status === 'blocked' ? 'await-approval' : (nonEmpty(s.model ?? s.agent?.model) ?? 'agent-turn'),
        startedAt: defaultStart,
        endedAt: defaultEnd,
        durationMs: Math.max(1, defaultEnd - defaultStart),
        status: s.status === 'blocked' ? 'blocked' : 'ok',
        inputTokens: Number.isFinite(s.metrics?.inputTokens) ? s.metrics.inputTokens : 0,
        outputTokens: Number.isFinite(s.metrics?.outputTokens) ? s.metrics.outputTokens : 0,
        error: null,
      }]

    const trackStart = Math.min(...spans.map((sp) => sp.startedAt))
    const trackEnd = Math.max(...spans.map((sp) => sp.endedAt))
    if (trackStart < minStart) minStart = trackStart
    if (trackEnd > maxEnd) maxEnd = trackEnd

    const track = {
      id: paneId,
      sessionId,
      paneId,
      parentSessionId: nonEmpty(s.parentSessionId) ?? null,
      rootSessionId: nonEmpty(s.rootSessionId) ?? nonEmpty(s.parentSessionId) ?? sessionId,
      teamId: nonEmpty(s.teamId) ?? null,
      runtime,
      model: nonEmpty(s.model ?? s.agent?.model) ?? null,
      label,
      status: nonEmpty(s.status) ?? 'idle',
      startedAt: trackStart,
      endedAt: trackEnd,
      durationMs: Math.max(1, trackEnd - trackStart),
      metrics: isObject(s.metrics) ? { ...s.metrics } : {},
      spans,
    }
    tracks.push(track)

    const detected = fallbackDetectSessionAnomalies({
      ...s,
      sessionId,
      paneId,
      runtime,
      spans,
    }, { now })
    anomalies.push(...detected)
  }

  const startedAt = Number.isFinite(minStart) ? minStart : now
  const endedAt = maxEnd > 0 ? Math.max(maxEnd, startedAt) : now
  return {
    startedAt,
    endedAt,
    totalDurationMs: Math.max(0, endedAt - startedAt),
    tracks,
    anomalies,
  }
}

function fallbackExportOtelGenAiTrace(waterfall = {}, { serviceName = 'dsh-fleet' } = {}) {
  const tracks = Array.isArray(waterfall?.tracks) ? waterfall.tracks : []
  const traceSeed = `${serviceName}:${waterfall?.startedAt ?? 0}:${tracks.map((t) => t.id).join(',')}`
  const traceId = hexId(traceSeed, 16)
  const rootSpanBySession = new Map()
  const otelSpans = []

  for (const track of tracks) {
    const trackSpanId = hexId(`track:${track.sessionId}:${track.id}`, 8)
    rootSpanBySession.set(track.sessionId, trackSpanId)
  }

  for (const track of tracks) {
    const trackSpanId = rootSpanBySession.get(track.sessionId) ?? hexId(`track:${track.id}`, 8)
    const parentTrackSpanId = track.parentSessionId ? (rootSpanBySession.get(track.parentSessionId) ?? '') : ''
    const system = track.runtime === 'dsh-native' || track.runtime === 'dsh-subagent'
      ? 'deepseek'
      : (track.runtime === 'acp' ? 'acp' : 'herdr')
    const modelName = nonEmpty(track.model) ?? track.runtime ?? 'unknown'

    otelSpans.push({
      traceId,
      spanId: trackSpanId,
      ...(parentTrackSpanId ? { parentSpanId: parentTrackSpanId } : {}),
      name: `agent.session ${track.label}`,
      kind: 1,
      startTimeUnixNano: msToUnixNano(track.startedAt),
      endTimeUnixNano: msToUnixNano(track.endedAt),
      attributes: [
        { key: 'gen_ai.system', value: { stringValue: system } },
        { key: 'gen_ai.request.model', value: { stringValue: modelName } },
        { key: 'gen_ai.operation.name', value: { stringValue: 'invoke_agent' } },
        { key: 'gen_ai.usage.input_tokens', value: { intValue: String(track.metrics?.inputTokens ?? 0) } },
        { key: 'gen_ai.usage.output_tokens', value: { intValue: String(track.metrics?.outputTokens ?? 0) } },
        { key: 'dsh.session.id', value: { stringValue: String(track.sessionId ?? '') } },
        { key: 'dsh.runtime', value: { stringValue: String(track.runtime ?? '') } },
        ...(track.teamId ? [{ key: 'dsh.team.id', value: { stringValue: String(track.teamId) } }] : []),
      ],
      status: { code: track.status === 'error' ? 2 : 1 },
    })

    for (const sp of Array.isArray(track.spans) ? track.spans : []) {
      const opName = sp.kind === 'tool' ? 'execute_tool' : 'chat'
      otelSpans.push({
        traceId,
        spanId: hexId(`span:${track.id}:${sp.id}`, 8),
        parentSpanId: trackSpanId,
        name: `${opName} ${sp.name}`,
        kind: 1,
        startTimeUnixNano: msToUnixNano(sp.startedAt),
        endTimeUnixNano: msToUnixNano(sp.endedAt),
        attributes: [
          { key: 'gen_ai.system', value: { stringValue: system } },
          { key: 'gen_ai.request.model', value: { stringValue: modelName } },
          { key: 'gen_ai.operation.name', value: { stringValue: opName } },
          { key: 'gen_ai.usage.input_tokens', value: { intValue: String(sp.inputTokens ?? 0) } },
          { key: 'gen_ai.usage.output_tokens', value: { intValue: String(sp.outputTokens ?? 0) } },
          { key: 'dsh.session.id', value: { stringValue: String(track.sessionId ?? '') } },
          { key: 'dsh.runtime', value: { stringValue: String(track.runtime ?? '') } },
          ...(track.teamId ? [{ key: 'dsh.team.id', value: { stringValue: String(track.teamId) } }] : []),
        ],
        status: {
          code: sp.status === 'error' || sp.error ? 2 : 1,
          ...(sp.error ? { message: String(sp.error) } : {}),
        },
      })
    }
  }

  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: 'service.name', value: { stringValue: nonEmpty(serviceName) ?? 'dsh-fleet' } },
            { key: 'service.version', value: { stringValue: '19.0.0' } },
          ],
        },
        scopeSpans: [
          {
            scope: { name: 'dsh-fleet', version: '19.0.0' },
            spans: otelSpans,
          },
        ],
      },
    ],
  }
}

function spansFromMetricsTurns(metricsEntry) {
  const turns = Array.isArray(metricsEntry?.recentTurns) ? metricsEntry.recentTurns : []
  const out = []
  let idx = 0
  for (const turn of turns) {
    const turnSpans = Array.isArray(turn?.spans) ? turn.spans : []
    for (const sp of turnSpans) {
      idx += 1
      const kind = sp.kind === 'llm' || sp.kind === 'model'
        ? 'llm'
        : (sp.kind === 'approval' || sp.kind === 'wait' ? 'wait' : 'tool')
      const startedAt = typeof sp.startMs === 'number' ? sp.startMs : (typeof turn.startedAt === 'number' ? turn.startedAt : undefined)
      const durationMs = Number.isFinite(sp.durationMs) && sp.durationMs > 0 ? sp.durationMs : 500
      out.push({
        id: `m-sp-${idx}`,
        kind,
        name: nonEmpty(sp.label ?? sp.name ?? sp.kind) ?? kind,
        startedAt,
        endedAt: typeof startedAt === 'number' ? startedAt + durationMs : undefined,
        durationMs,
        status: sp.error || sp.outcome === 'error' ? 'error' : 'ok',
        inputTokens: Number.isFinite(sp.inputTokens) ? sp.inputTokens : 0,
        outputTokens: Number.isFinite(sp.outputTokens) ? sp.outputTokens : 0,
        error: nonEmpty(sp.error) ?? null,
      })
    }
  }
  return out
}

export function createTeamsModule(deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now()
  const orchestrator = new TeamOrchestrator({
    ctx: deps.ctx ?? null,
    service: deps.service ?? null,
    metricsEngine: deps.metricsEngine ?? null,
    acp: deps.acp ?? null,
    botProvider: deps.botProvider ?? null,
    workspaceSync: deps.workspaceSync ?? null,
    dshNative: deps.dshNative ?? null,
    agentTeams: deps.agentTeams ?? null,
    subagents: deps.subagents ?? null,
    sessions: deps.sessions ?? null,
    agents: deps.agents ?? null,
    workspaceRegistry: deps.workspaceRegistry ?? null,
    teamsPath: deps.teamsPath ?? fleetDataPath('teams.json'),
    claudeTeamsDir: deps.claudeTeamsDir,
    spawnSession: deps.spawnSession ?? null,
    now,
    logger: deps.logger ?? safeProp(deps.ctx, 'logger'),
  })

  let anomalyEngineLoaded = false
  let anomalyEngine = isObject(deps.trajectoryAnomalies) ? deps.trajectoryAnomalies : null

  const ensureAnomalyEngine = async () => {
    if (anomalyEngine || anomalyEngineLoaded) return anomalyEngine
    anomalyEngineLoaded = true
    try {
      const mod = await import('../../fleet/trajectory-anomalies.js')
      if (isObject(mod)) anomalyEngine = mod
    } catch {
      anomalyEngine = null
    }
    return anomalyEngine
  }

  const collectSessionsForWaterfall = (query = {}) => {
    const teamIdFilter = nonEmpty(query.teamId)
    const sessionIdFilter = nonEmpty(query.sessionId)
    const paneIdFilter = nonEmpty(query.paneId)

    const panes = []
    const seen = new Set()
    const pushPane = (p) => {
      if (!isObject(p)) return
      const id = nonEmpty(p.id ?? p.paneId)
      if (!id || seen.has(id)) return
      seen.add(id)
      panes.push(p)
    }

    try {
      for (const p of deps.service?.state?.()?.panes ?? []) pushPane(p)
    } catch { /* ignore */ }
    try {
      for (const p of deps.dshNative?.listPanes?.() ?? []) pushPane(p)
    } catch { /* ignore */ }

    const metricsByPane = new Map()
    try {
      for (const m of deps.metricsEngine?.getCachedSummary?.() ?? []) {
        if (m?.paneId) metricsByPane.set(String(m.paneId), m)
      }
    } catch { /* ignore */ }

    // Map paneId/sessionId -> teamId from orchestrator snapshot when pane itself has no teamId.
    const teamLookupByPane = new Map()
    const teamLookupBySession = new Map()
    const snap = orchestrator.snapshot()
    for (const team of snap.teams) {
      for (const member of team.members) {
        if (member.paneId) teamLookupByPane.set(member.paneId, team.id)
        if (member.sessionId) teamLookupBySession.set(member.sessionId, team.id)
      }
    }

    const sessions = []
    for (const pane of panes) {
      if (pane.agent === null && !String(pane.id ?? '').startsWith('dsh:')) continue
      const paneId = nonEmpty(pane.id ?? pane.paneId)
      const sessionId = nonEmpty(pane.sessionId ?? pane.agent?.session?.sessionId) ?? paneId.replace(/^(?:dsh|acp):/, '')
      const resolvedTeamId = nonEmpty(pane.teamId)
        ?? teamLookupByPane.get(paneId)
        ?? teamLookupBySession.get(sessionId)
        ?? null

      if (teamIdFilter && resolvedTeamId !== teamIdFilter) continue
      if (sessionIdFilter && sessionId !== sessionIdFilter) continue
      if (paneIdFilter && paneId !== paneIdFilter) continue

      const metricsEntry = metricsByPane.get(paneId) ?? null
      let events = null
      if (typeof deps.dshNative?.getSessionEvents === 'function' && (paneId.startsWith('dsh:') || inferRuntime(pane).startsWith('dsh-'))) {
        try { events = deps.dshNative.getSessionEvents(sessionId) } catch { events = null }
      }

      const spans = spansFromMetricsTurns(metricsEntry)
      sessions.push({
        id: paneId,
        paneId,
        sessionId,
        parentSessionId: nonEmpty(pane.parentSessionId) ?? null,
        rootSessionId: nonEmpty(pane.rootSessionId) ?? nonEmpty(pane.parentSessionId) ?? sessionId,
        teamId: resolvedTeamId,
        runtime: inferRuntime(pane),
        model: nonEmpty(pane.agent?.model ?? metricsEntry?.model) ?? null,
        label: nonEmpty(pane.title ?? pane.agent?.display ?? pane.agent?.name) ?? paneId,
        status: nonEmpty(pane.status) ?? 'idle',
        startedAt: pane.stateSince ?? pane.createdAt ?? null,
        outputAt: pane.outputAt ?? null,
        lastActivityAt: pane.lastActivityAt ?? pane.outputAt ?? null,
        metrics: {
          inputTokens: pane.metrics?.inputTokens ?? metricsEntry?.uncachedInputTokens ?? 0,
          outputTokens: pane.metrics?.outputTokens ?? metricsEntry?.outputTokens ?? 0,
          cacheReadTokens: pane.metrics?.cacheReadTokens ?? metricsEntry?.cacheReadTokens ?? 0,
          costUsd: pane.metrics?.costUsd ?? metricsEntry?.usage?.costUsd ?? null,
          contextPercent: pane.metrics?.contextPercent ?? metricsEntry?.context?.percent ?? null,
          turns: pane.metrics?.turns ?? metricsEntry?.activity?.turns ?? 0,
          toolCalls: pane.metrics?.toolCalls ?? metricsEntry?.activity?.toolCalls ?? 0,
        },
        ...(Array.isArray(events) ? { events } : {}),
        ...(spans.length > 0 ? { spans } : {}),
      })
    }

    return sessions
  }

  return {
    orchestrator,
    snapshot(opts = {}) {
      const snap = orchestrator.snapshot()
      const sourceFilter = nonEmpty(opts?.source)
      if (!sourceFilter) return snap
      const filteredTeams = snap.teams.filter((t) => t.source === sourceFilter)
      const conflicts = filteredTeams.flatMap((t) => t.writeScopeConflicts ?? [])
      return {
        ...snap,
        teams: filteredTeams,
        writeScopeConflicts: conflicts,
      }
    },
    getTeam(id) {
      return orchestrator.getTeam(id)
    },
    async createTeam(body = {}) {
      return await orchestrator.createTeam(body)
    },
    async createTask(id, body = {}) {
      return await orchestrator.createTask(id, body)
    },
    async updateTask(id, taskId, body = {}) {
      return await orchestrator.updateTask(id, taskId, body)
    },
    async sendMessage(id, body = {}) {
      return await orchestrator.sendMessage(id, body)
    },
    async setTeamState(id, body = {}) {
      return await orchestrator.setTeamState(id, body)
    },
    async updateMessage(id, msgId, body = {}) {
      return await orchestrator.updateMessage(id, msgId, body)
    },
    async convertMessageToTask(id, msgId, body = {}) {
      return await orchestrator.convertMessageToTask(id, msgId, body)
    },
    async forwardMessage(id, msgId, body = {}) {
      return await orchestrator.forwardMessage(id, msgId, body)
    },
    async getWaterfall(query = {}) {
      const engine = await ensureAnomalyEngine()
      const sessions = collectSessionsForWaterfall(query)
      const nowMs = now()
      const rawLimit = Number(query?.limit)
      const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 40
      const teamId = nonEmpty(query?.teamId)

      const buildFn = typeof engine?.buildMultiAgentWaterfall === 'function'
        ? engine.buildMultiAgentWaterfall
        : fallbackBuildMultiAgentWaterfall
      const built = buildFn(sessions, { now: nowMs, teamId, limit })
      return {
        ok: true,
        teamId,
        ...built,
      }
    },
    async exportOtel(query = {}) {
      const engine = await ensureAnomalyEngine()
      const waterfall = await this.getWaterfall(query)
      const serviceName = nonEmpty(query?.serviceName) ?? 'dsh-fleet'
      const exportFn = typeof engine?.exportOtelGenAiTrace === 'function'
        ? engine.exportOtelGenAiTrace
        : fallbackExportOtelGenAiTrace
      const otel = exportFn(waterfall, { serviceName })
      const resourceSpans = Array.isArray(otel?.resourceSpans) ? otel.resourceSpans : []
      return {
        ok: true,
        format: 'otlp-json',
        exportedAt: now(),
        teamId: waterfall.teamId ?? null,
        resourceSpans,
        trace: { resourceSpans },
      }
    },
    dispose() {
      orchestrator.dispose()
    },
  }
}
