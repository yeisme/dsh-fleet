/**
 * V19 Agent Teams & Multi-Agent Trajectory HTTP Routes (`lib/api/routes/teams.js`).
 *
 * Follows the exact `defineRoute` pattern used across `lib/api/routes/*.js`.
 */
import { defineRoute } from '../router.js'
import { ApiError } from '../errors.js'
import { TEAM_BLUEPRINTS } from '../../fleet/team-orchestrator.js'

export const domain = 'teams'

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
const VALID_ACTIONS = new Set(['pause', 'resume', 'disband', 'enable', 'disable'])
const VALID_MESSAGE_ACTIONS = new Set(['pin', 'unpin', 'ack', 'link-task'])

function resolveWritePolicy(deps = {}) {
  const fromService = deps.service?.state?.()?.policy?.write
  if (typeof fromService === 'string') return fromService
  const rawPolicy = typeof deps.policy === 'function' ? deps.policy() : deps.policy
  if (typeof rawPolicy === 'string') return rawPolicy
  if (isPlainObject(rawPolicy) && typeof rawPolicy.write === 'string') return rawPolicy.write
  return 'all'
}

function assertWritable(deps, message = '当前写策略为只读锁定，无法修改编队') {
  if (resolveWritePolicy(deps) === 'read-only') {
    throw new ApiError(403, 'policy-denied', message)
  }
}

function throwForFailure(result, fallbackMessage) {
  const reason = nonEmpty(result?.reason) ?? nonEmpty(result?.error) ?? 'team-error'
  const message = nonEmpty(result?.message) ?? fallbackMessage
  const detail = isPlainObject(result?.detail) ? { detail: result.detail } : {}
  if (reason === 'policy-denied') throw new ApiError(403, reason, message, detail)
  if (reason === 'unknown-team' || reason === 'unknown-task' || reason === 'unknown-member' || reason === 'not-found') {
    throw new ApiError(404, reason, message, detail)
  }
  if (reason === 'invalid-request' || reason === 'unknown-blueprint') {
    throw new ApiError(400, reason, message, detail)
  }
  if (reason === 'unsupported') throw new ApiError(409, reason, message, detail)
  if (reason === 'teams-unavailable' || reason === 'host-unavailable') throw new ApiError(503, reason, message, detail)
  throw new ApiError(400, reason, message, detail)
}

function parseQueryLimit(url, fallback = 40) {
  const raw = url?.searchParams?.get('limit')
  if (raw === null || raw === undefined || raw === '') return fallback
  if (!/^\d+$/.test(raw)) throw new ApiError(400, 'invalid-request', 'limit must be a positive integer')
  const val = Number(raw)
  if (!Number.isInteger(val) || val < 1) throw new ApiError(400, 'invalid-request', 'limit must be a positive integer')
  return Math.min(val, 100)
}

function buildFallbackWaterfall(deps = {}, query = {}) {
  const now = Date.now()
  const panes = []
  const seen = new Set()
  const push = (p) => {
    if (!isPlainObject(p)) return
    const id = nonEmpty(p.id ?? p.paneId)
    if (!id || seen.has(id)) return
    seen.add(id)
    panes.push(p)
  }
  try {
    for (const p of deps.service?.state?.()?.panes ?? []) push(p)
  } catch { /* ignore */ }
  try {
    for (const p of deps.dshNative?.listPanes?.() ?? []) push(p)
  } catch { /* ignore */ }

  const tracks = []
  for (const p of panes) {
    if (p.agent === null && !String(p.id ?? '').startsWith('dsh:')) continue
    const paneId = nonEmpty(p.id ?? p.paneId)
    const sessionId = nonEmpty(p.sessionId ?? p.agent?.session?.sessionId) ?? paneId.replace(/^(?:dsh|acp):/, '')
    if (query.teamId && p.teamId !== query.teamId) continue
    if (query.sessionId && sessionId !== query.sessionId) continue
    if (query.paneId && paneId !== query.paneId) continue
    const startedAt = typeof p.stateSince === 'number' ? p.stateSince : now - 30_000
    const endedAt = typeof p.outputAt === 'number' ? Math.max(p.outputAt, startedAt + 1000) : now
    tracks.push({
      id: paneId,
      sessionId,
      paneId,
      parentSessionId: nonEmpty(p.parentSessionId) ?? null,
      rootSessionId: nonEmpty(p.rootSessionId) ?? nonEmpty(p.parentSessionId) ?? sessionId,
      teamId: nonEmpty(p.teamId) ?? null,
      runtime: nonEmpty(p.runtime) ?? (paneId.startsWith('dsh:') ? 'dsh-native' : paneId.startsWith('acp:') ? 'acp' : 'herdr'),
      label: nonEmpty(p.title ?? p.agent?.display ?? p.agent?.name) ?? paneId,
      status: nonEmpty(p.status) ?? 'idle',
      startedAt,
      endedAt,
      durationMs: Math.max(1, endedAt - startedAt),
      metrics: isPlainObject(p.metrics) ? { ...p.metrics } : {},
      spans: [{
        id: `${paneId}:sp:1`,
        kind: p.status === 'blocked' ? 'wait' : 'llm',
        name: p.status === 'blocked' ? 'await-approval' : 'agent-turn',
        startedAt,
        endedAt,
        durationMs: Math.max(1, endedAt - startedAt),
        status: p.status === 'blocked' ? 'blocked' : 'ok',
        inputTokens: p.metrics?.inputTokens ?? 0,
        outputTokens: p.metrics?.outputTokens ?? 0,
        error: null,
      }],
    })
  }
  const limited = tracks.slice(0, query.limit ?? 40)
  const startedAt = limited.length > 0 ? Math.min(...limited.map((t) => t.startedAt)) : now
  const endedAt = limited.length > 0 ? Math.max(...limited.map((t) => t.endedAt)) : now
  return {
    ok: true,
    teamId: query.teamId ?? null,
    startedAt,
    endedAt,
    totalDurationMs: Math.max(0, endedAt - startedAt),
    tracks: limited,
    anomalies: [],
  }
}

function buildFallbackOtel(waterfall = {}, serviceName = 'dsh-fleet') {
  const tracks = Array.isArray(waterfall?.tracks) ? waterfall.tracks : []
  const spans = tracks.map((t, idx) => ({
    traceId: '00000000000000000000000000000001',
    spanId: String(idx + 1).padStart(16, '0'),
    name: `invoke_agent ${t.label ?? t.id}`,
    kind: 1,
    startTimeUnixNano: `${BigInt(Math.max(0, Math.floor(t.startedAt ?? Date.now()))) * 1_000_000n}`,
    endTimeUnixNano: `${BigInt(Math.max(0, Math.floor(t.endedAt ?? Date.now()))) * 1_000_000n}`,
    attributes: [
      { key: 'gen_ai.system', value: { stringValue: t.runtime?.startsWith('dsh') ? 'deepseek' : (t.runtime ?? 'herdr') } },
      { key: 'gen_ai.request.model', value: { stringValue: t.model ?? t.runtime ?? 'unknown' } },
      { key: 'gen_ai.operation.name', value: { stringValue: 'invoke_agent' } },
      { key: 'gen_ai.usage.input_tokens', value: { intValue: String(t.metrics?.inputTokens ?? 0) } },
      { key: 'gen_ai.usage.output_tokens', value: { intValue: String(t.metrics?.outputTokens ?? 0) } },
      { key: 'dsh.session.id', value: { stringValue: String(t.sessionId ?? '') } },
      { key: 'dsh.runtime', value: { stringValue: String(t.runtime ?? '') } },
      ...(t.teamId ? [{ key: 'dsh.team.id', value: { stringValue: String(t.teamId) } }] : []),
    ],
    status: { code: 1 },
  }))
  const resourceSpans = [{
    resource: {
      attributes: [
        { key: 'service.name', value: { stringValue: serviceName } },
        { key: 'service.version', value: { stringValue: '19.0.0' } },
      ],
    },
    scopeSpans: [{
      scope: { name: 'dsh-fleet', version: '19.0.0' },
      spans,
    }],
  }]
  return {
    ok: true,
    format: 'otlp-json',
    exportedAt: Date.now(),
    teamId: waterfall?.teamId ?? null,
    resourceSpans,
    trace: { resourceSpans },
  }
}

export function createTeamRoutes(deps = {}) {
  const getTeams = () => deps.teams ?? null

  return [
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/teams',
      handler: async ({ url } = {}) => {
        const teams = getTeams()
        const source = nonEmpty(url?.searchParams?.get('source'))
        if (teams && typeof teams.snapshot === 'function') {
          const snap = await teams.snapshot({ ...(source ? { source } : {}) })
          if (source && Array.isArray(snap?.teams)) {
            const filtered = snap.teams.filter((t) => t.source === source)
            return { ...snap, ok: true, teams: filtered }
          }
          return { ok: true, ...snap }
        }
        return {
          ok: true,
          teams: [],
          blueprints: TEAM_BLUEPRINTS,
          writeScopeConflicts: [],
          summary: {
            totalTeams: 0,
            activeTeams: 0,
            pausedTeams: 0,
            totalMembers: 0,
            activeMembers: 0,
            totalTasks: 0,
            pendingTasks: 0,
            readyTasks: 0,
            inProgressTasks: 0,
            completedTasks: 0,
            conflictCount: 0,
            bySource: { 'dsh-native': 0, swarm: 0, 'fleet-managed': 0 },
          },
          updatedAt: Date.now(),
        }
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/teams',
      body: { schema: isPlainObject },
      handler: async ({ body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法创建编队')
        const teams = getTeams()
        if (!teams || typeof teams.createTeam !== 'function') {
          throw new ApiError(503, 'teams-unavailable', 'teams module is unavailable')
        }
        const res = await teams.createTeam(body)
        if (!res?.ok) throwForFailure(res, '创建编队失败')
        return res
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/teams/:id/tasks',
      body: { schema: (b) => isPlainObject(b) && nonEmpty(b.subject) !== null },
      handler: async ({ params, body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法创建编队任务')
        const teams = getTeams()
        if (!teams || typeof teams.createTask !== 'function') {
          throw new ApiError(503, 'teams-unavailable', 'teams module is unavailable')
        }
        const res = await teams.createTask(params.id, body)
        if (!res?.ok) throwForFailure(res, '创建编队任务失败')
        return res
      },
    }),

    defineRoute({
      method: 'PATCH',
      path: '/plugin/fleet/teams/:id/tasks/:taskId',
      body: { schema: isPlainObject },
      handler: async ({ params, body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法更新编队任务')
        const teams = getTeams()
        if (!teams || typeof teams.updateTask !== 'function') {
          throw new ApiError(503, 'teams-unavailable', 'teams module is unavailable')
        }
        const res = await teams.updateTask(params.id, params.taskId, body)
        if (!res?.ok) throwForFailure(res, '更新编队任务失败')
        return res
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/teams/:id/message',
      body: { schema: (b) => isPlainObject(b) && nonEmpty(b.text) !== null },
      handler: async ({ params, body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法发送编队消息')
        const teams = getTeams()
        if (!teams || typeof teams.sendMessage !== 'function') {
          throw new ApiError(503, 'teams-unavailable', 'teams module is unavailable')
        }
        const res = await teams.sendMessage(params.id, body)
        if (!res?.ok) throwForFailure(res, '发送编队消息失败')
        return res
      },
    }),

    defineRoute({
      method: 'PATCH',
      path: '/plugin/fleet/teams/:id/messages/:msgId',
      body: { schema: (b) => isPlainObject(b) && VALID_MESSAGE_ACTIONS.has(String(b.action ?? '').trim().toLowerCase()) },
      handler: async ({ params, body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法更新编队消息')
        const teams = getTeams()
        if (!teams || typeof teams.updateMessage !== 'function') {
          throw new ApiError(503, 'teams-unavailable', 'teams module is unavailable')
        }
        const res = await teams.updateMessage(params.id, params.msgId, body)
        if (!res?.ok) throwForFailure(res, '更新编队消息失败')
        return res
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/teams/:id/messages/:msgId/to-task',
      body: { schema: (b) => b === undefined || b === null || isPlainObject(b) },
      handler: async ({ params, body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法将消息转为任务')
        const teams = getTeams()
        if (!teams || typeof teams.convertMessageToTask !== 'function') {
          throw new ApiError(503, 'teams-unavailable', 'teams module is unavailable')
        }
        const res = await teams.convertMessageToTask(params.id, params.msgId, body ?? {})
        if (!res?.ok) throwForFailure(res, '消息转为任务失败')
        return res
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/teams/:id/messages/:msgId/forward',
      body: { schema: isPlainObject },
      handler: async ({ params, body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法转发编队消息')
        const teams = getTeams()
        if (!teams || typeof teams.forwardMessage !== 'function') {
          throw new ApiError(503, 'teams-unavailable', 'teams module is unavailable')
        }
        const res = await teams.forwardMessage(params.id, params.msgId, body)
        if (!res?.ok) throwForFailure(res, '转发编队消息失败')
        return res
      },
    }),

    defineRoute({
      method: 'POST',
      path: '/plugin/fleet/teams/:id/state',
      body: { schema: (b) => isPlainObject(b) && VALID_ACTIONS.has(String(b.action ?? '').trim().toLowerCase()) },
      handler: async ({ params, body }) => {
        assertWritable(deps, '当前写策略为只读锁定，无法切换编队状态')
        const teams = getTeams()
        if (!teams || typeof teams.setTeamState !== 'function') {
          throw new ApiError(503, 'teams-unavailable', 'teams module is unavailable')
        }
        const res = await teams.setTeamState(params.id, body)
        if (!res?.ok) throwForFailure(res, '更新编队状态失败')
        return res
      },
    }),

    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/trajectories/waterfall',
      handler: async ({ url } = {}) => {
        const query = {
          teamId: nonEmpty(url?.searchParams?.get('teamId')),
          sessionId: nonEmpty(url?.searchParams?.get('sessionId')),
          paneId: nonEmpty(url?.searchParams?.get('paneId')),
          limit: parseQueryLimit(url, 40),
        }
        const teams = getTeams()
        if (teams && typeof teams.getWaterfall === 'function') {
          const result = await teams.getWaterfall(query)
          if (isPlainObject(result)) return { ok: true, ...result }
        }
        if (typeof deps.telemetry?.getWaterfall === 'function') {
          const result = await deps.telemetry.getWaterfall(query)
          if (isPlainObject(result)) return { ok: true, ...result }
        }
        if (typeof deps.telemetry?.waterfall === 'function') {
          const result = await deps.telemetry.waterfall(query)
          if (isPlainObject(result)) return { ok: true, ...result }
        }
        return buildFallbackWaterfall(deps, query)
      },
    }),

    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/trajectories/otel',
      handler: async ({ url } = {}) => {
        const query = {
          teamId: nonEmpty(url?.searchParams?.get('teamId')),
          sessionId: nonEmpty(url?.searchParams?.get('sessionId')),
          paneId: nonEmpty(url?.searchParams?.get('paneId')),
          serviceName: nonEmpty(url?.searchParams?.get('serviceName')) ?? 'dsh-fleet',
          limit: parseQueryLimit(url, 40),
        }
        const teams = getTeams()
        if (teams && typeof teams.exportOtel === 'function') {
          const result = await teams.exportOtel(query)
          if (isPlainObject(result)) return { ok: true, ...result }
        }
        if (typeof deps.telemetry?.exportOtel === 'function') {
          const result = await deps.telemetry.exportOtel(query)
          if (isPlainObject(result)) return { ok: true, ...result }
        }
        const wf = (teams && typeof teams.getWaterfall === 'function')
          ? await teams.getWaterfall(query)
          : buildFallbackWaterfall(deps, query)
        return buildFallbackOtel(wf, query.serviceName)
      },
    }),
  ]
}

export function registerRoutes(deps = {}) {
  return createTeamRoutes(deps)
}
