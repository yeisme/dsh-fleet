/**
 * V20 Time-Travel Application Module (`lib/app/modules/timetravel.js`).
 *
 * Wraps:
 *  - `CheckpointEngine` (non-invasive Git tree snapshots, bounded diff, confirm-guarded restore)
 *  - `compareTrajectories` (dual trajectory KPI deltas, step alignment, divergence detection)
 *  - `forkSessionAtStep` (DSH native `ctx.sessions.fork` / fallback event replay + workspace attach)
 *
 * Strictly adheres to Cordis strict-inject rules: optional host services (`sessions`,
 * `sessionQuery`, `workspaceRegistry`) are ALWAYS accessed via `safeProp` + `ctx.inject`.
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { expandTilde, fleetDataPath } from '../../core/fleet-paths.js'
import { CheckpointEngine } from '../../fleet/checkpoint-engine.js'
import { compareTrajectories } from '../../fleet/trajectory-diff.js'
import { buildMultiAgentWaterfall } from '../../fleet/trajectory-anomalies.js'

const SAFE_ID_RE = /[^A-Za-z0-9_-]/g
const MAX_FORKS_RECORDED = 200

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

function safeProp(target, key) {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) return null
  try {
    const val = target[key]
    return val === undefined ? null : val
  } catch {
    return null
  }
}

function stripSessionPrefix(value) {
  const clean = nonEmpty(value)
  if (!clean) return ''
  return clean.replace(/^(?:dsh|acp):/i, '')
}

function safePart(value) {
  return String(value ?? 'session')
    .trim()
    .replace(SAFE_ID_RE, '-')
    .replace(/^-+|-+$/g, '') || 'session'
}

function normalizePathLoose(raw, home) {
  const expanded = expandTilde(raw, { home })
  if (!expanded) return null
  try {
    return path.resolve(expanded)
  } catch {
    return expanded
  }
}

function matchesSessionKey(candidate, target) {
  const cleanTarget = nonEmpty(target)
  if (!cleanTarget || !candidate) return false
  const bareTarget = stripSessionPrefix(cleanTarget)
  const keys = [
    candidate.id,
    candidate.paneId,
    candidate.sessionId,
    candidate.agent?.session?.sessionId,
  ]
    .map((v) => nonEmpty(v))
    .filter(Boolean)
  for (const key of keys) {
    if (key === cleanTarget || stripSessionPrefix(key) === bareTarget) return true
  }
  return false
}

function sliceEventsUpToSeq(events, boundarySeq) {
  if (!Array.isArray(events) || events.length === 0) return []
  if (boundarySeq === null || boundarySeq === undefined) return [...events]
  const limit = Math.max(0, Math.trunc(Number(boundarySeq)))
  const hasExplicitSeq = events.some((ev) => isObject(ev) && typeof ev.seq === 'number' && Number.isFinite(ev.seq))
  if (hasExplicitSeq) {
    return events.filter((ev, idx) => {
      const seq = isObject(ev) && typeof ev.seq === 'number' && Number.isFinite(ev.seq)
        ? ev.seq
        : idx + 1
      return seq <= limit
    })
  }
  return events.slice(0, limit)
}

export function createTimeTravelModule(deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now()
  const logger = deps.logger ?? safeProp(deps.ctx, 'logger')
  const home = deps.home

  const checkpointEngine = deps.checkpointEngine ?? new CheckpointEngine({
    checkpointsPath: deps.checkpointsPath ?? fleetDataPath('checkpoints.json', { env: deps.env, home }),
    maxEntries: deps.maxEntries,
    maxDiffBytes: deps.maxDiffBytes,
    timeoutMs: deps.timeoutMs,
    now,
    home,
    logger,
  })

  const directServices = {
    sessions: deps.sessions ?? null,
    sessionQuery: deps.sessionQuery ?? null,
    workspaceRegistry: deps.workspaceRegistry ?? null,
  }
  const host = {
    sessions: directServices.sessions,
    sessionQuery: directServices.sessionQuery,
    workspaceRegistry: directServices.workspaceRegistry,
  }
  const injectDisposers = []
  const forkHistory = []

  const ctx = deps.ctx ?? null
  if (ctx) {
    const injectFn = safeProp(ctx, 'inject')
    const serviceNames = ['sessions', 'sessionQuery', 'workspaceRegistry']
    if (typeof injectFn === 'function') {
      for (const serviceName of serviceNames) {
        if (directServices[serviceName]) continue
        try {
          const disposer = injectFn.call(ctx, [serviceName], (scope) => {
            const svc = safeProp(scope, serviceName)
            if (svc) host[serviceName] = svc
            return () => {
              if (!directServices[serviceName]) host[serviceName] = null
            }
          })
          if (typeof disposer === 'function') {
            injectDisposers.push(disposer)
          } else if (typeof disposer?.dispose === 'function') {
            injectDisposers.push(() => disposer.dispose())
          }
        } catch { /* optional Cordis service may not exist in minimal host */ }
      }
    } else {
      for (const serviceName of serviceNames) {
        if (directServices[serviceName]) continue
        const svc = safeProp(ctx, serviceName)
        if (svc) host[serviceName] = svc
      }
    }
  }

  const readSessionFromHost = async (rawId, bareSid) => {
    const sessionsSvc = host.sessions
    if (!sessionsSvc || typeof sessionsSvc.get !== 'function') return null
    for (const candidate of [rawId, bareSid]) {
      if (!candidate) continue
      try {
        const entity = await sessionsSvc.get(candidate)
        if (entity) return entity
      } catch { /* ignore */ }
    }
    return null
  }

  const readPersistedSession = async (rawId, bareSid) => {
    const querySvc = host.sessionQuery
    if (!querySvc) return null
    if (typeof querySvc.readSession === 'function') {
      for (const candidate of [bareSid, rawId]) {
        if (!candidate) continue
        try {
          const snap = await querySvc.readSession(candidate)
          if (isObject(snap)) return snap
        } catch { /* ignore */ }
      }
    }
    if (typeof querySvc.listEvents === 'function') {
      for (const candidate of [bareSid, rawId]) {
        if (!candidate) continue
        try {
          const events = await querySvc.listEvents(candidate)
          if (Array.isArray(events) && events.length > 0) return { session: { id: candidate }, events }
        } catch { /* ignore */ }
      }
    }
    return null
  }

  const resolveCwdForTarget = async ({ sessionId = null, paneId = null, source = null, persisted = null } = {}) => {
    const rawId = nonEmpty(sessionId) ?? nonEmpty(paneId)
    const bareSid = stripSessionPrefix(rawId)

    const fromSource = nonEmpty(safeProp(safeProp(source, 'header'), 'cwd'))
      ?? nonEmpty(safeProp(safeProp(source, 'meta'), 'cwd'))
      ?? nonEmpty(safeProp(source, 'cwd'))
    if (fromSource) return fromSource

    const fromPersisted = nonEmpty(persisted?.session?.cwd)
      ?? nonEmpty(persisted?.header?.cwd)
      ?? nonEmpty(persisted?.cwd)
    if (fromPersisted) return fromPersisted

    if (rawId && !source) {
      const liveEntity = await readSessionFromHost(rawId, bareSid)
      const liveCwd = nonEmpty(safeProp(safeProp(liveEntity, 'header'), 'cwd'))
        ?? nonEmpty(safeProp(safeProp(liveEntity, 'meta'), 'cwd'))
        ?? nonEmpty(safeProp(liveEntity, 'cwd'))
      if (liveCwd) return liveCwd
    }

    try {
      const panes = deps.service?.state?.()?.panes ?? []
      const matched = panes.find((p) => matchesSessionKey(p, paneId ?? rawId))
      if (nonEmpty(matched?.cwd)) return nonEmpty(matched.cwd)
    } catch { /* ignore */ }

    try {
      const nativePanes = deps.dshNative?.listPanes?.() ?? []
      const matched = nativePanes.find((p) => matchesSessionKey(p, paneId ?? rawId))
      if (nonEmpty(matched?.cwd)) return nonEmpty(matched.cwd)
    } catch { /* ignore */ }

    try {
      const bindings = await deps.workspaceSync?.getBindings?.()
      if (Array.isArray(bindings)) {
        const matched = bindings.find((b) => matchesSessionKey(b, paneId ?? rawId))
        const bindingCwd = nonEmpty(matched?.cwd) ?? nonEmpty(matched?.workspacePath)
        if (bindingCwd) return bindingCwd
      }
    } catch { /* ignore */ }

    if (host.workspaceRegistry && typeof host.workspaceRegistry.list === 'function' && bareSid) {
      try {
        const workspaces = await host.workspaceRegistry.list()
        for (const ws of Array.isArray(workspaces) ? workspaces : []) {
          const ids = Array.isArray(ws?.sessionIds) ? ws.sessionIds.map(String) : []
          if (ids.includes(bareSid) || (rawId && ids.includes(rawId))) {
            const wsPath = nonEmpty(ws?.path)
            if (wsPath) return wsPath
          }
        }
      } catch { /* ignore */ }
    }

    if (rawId && !persisted) {
      const snap = await readPersistedSession(rawId, bareSid)
      const pCwd = nonEmpty(snap?.session?.cwd) ?? nonEmpty(snap?.header?.cwd)
      if (pCwd) return pCwd
    }

    return null
  }

  const attachChildToWorkspace = async ({ parentIds, cwd, childSessionId }) => {
    const registry = host.workspaceRegistry
    if (!registry || !childSessionId) return null
    let targetWs = null
    try {
      if (typeof registry.list === 'function') {
        const list = await registry.list()
        const workspaces = Array.isArray(list) ? list : []
        targetWs = workspaces.find((ws) => {
          const ids = Array.isArray(ws?.sessionIds) ? ws.sessionIds.map(String) : []
          return parentIds.some((pid) => pid && ids.includes(pid))
        }) ?? null

        if (!targetWs && cwd) {
          const normCwd = normalizePathLoose(cwd, home)
          targetWs = workspaces.find((ws) => {
            const wsPath = normalizePathLoose(ws?.path, home)
            return Boolean(wsPath && normCwd && (wsPath === normCwd || normCwd.startsWith(`${wsPath}${path.sep}`)))
          }) ?? null
        }
      }
      if (!targetWs && cwd && typeof registry.getByPath === 'function') {
        targetWs = await registry.getByPath(cwd)
      }
      if (!targetWs) return null

      const alreadyAttached = Array.isArray(targetWs.sessionIds)
        && targetWs.sessionIds.map(String).includes(String(childSessionId))
      if (!alreadyAttached) {
        if (typeof targetWs.attachSession === 'function') {
          await targetWs.attachSession(childSessionId)
        } else if (typeof registry.attachSession === 'function' && targetWs.id) {
          await registry.attachSession(targetWs.id, childSessionId)
        }
      }
      return nonEmpty(targetWs.id) ?? null
    } catch (error) {
      logger?.warn?.('timetravel: failed to attach forked session to workspace: %s', String(error?.message ?? error))
      return null
    }
  }

  const resolveTrackForSession = async (sessionId, cachedWaterfalls = {}) => {
    const cleanId = nonEmpty(sessionId)
    if (!cleanId) return null
    const bareId = stripSessionPrefix(cleanId)

    const pickFromWaterfall = (wf) => {
      if (!isObject(wf) || !Array.isArray(wf.tracks)) return null
      const found = wf.tracks.find((t) => matchesSessionKey(t, cleanId))
      if (!found) return null
      const relatedAnomalies = Array.isArray(wf.anomalies)
        ? wf.anomalies.filter((a) => matchesSessionKey(a, cleanId))
        : []
      return {
        ...found,
        anomalies: Array.isArray(found.anomalies) ? found.anomalies : relatedAnomalies,
      }
    }

    // 1. Teams module waterfall
    if (typeof deps.teams?.getWaterfall === 'function') {
      if (cachedWaterfalls.teams === undefined) {
        try {
          cachedWaterfalls.teams = await deps.teams.getWaterfall({ limit: 100 })
        } catch {
          cachedWaterfalls.teams = null
        }
      }
      const hit = pickFromWaterfall(cachedWaterfalls.teams)
      if (hit) return hit
    }

    // 2. Telemetry waterfall
    if (typeof deps.telemetry?.getWaterfall === 'function') {
      if (cachedWaterfalls.telemetry === undefined) {
        try {
          cachedWaterfalls.telemetry = await deps.telemetry.getWaterfall({ limit: 100 })
        } catch {
          cachedWaterfalls.telemetry = null
        }
      }
      const hit = pickFromWaterfall(cachedWaterfalls.telemetry)
      if (hit) return hit
    }

    // 3. DSH native session events
    if (typeof deps.dshNative?.getSessionEvents === 'function') {
      try {
        const events = await deps.dshNative.getSessionEvents(cleanId)
        if (Array.isArray(events) && events.length > 0) {
          const wf = buildMultiAgentWaterfall([{
            id: cleanId.startsWith('dsh:') ? cleanId : `dsh:${bareId}`,
            paneId: cleanId.startsWith('dsh:') ? cleanId : `dsh:${bareId}`,
            sessionId: bareId,
            runtime: 'dsh-native',
            label: bareId,
            events,
          }], { now: now(), limit: 4 })
          const hit = pickFromWaterfall(wf)
          if (hit) return hit
        }
      } catch { /* ignore */ }
    }

    // 4. Persisted session events via `ctx.sessionQuery`
    const persisted = await readPersistedSession(cleanId, bareId)
    if (Array.isArray(persisted?.events) && persisted.events.length > 0) {
      const wf = buildMultiAgentWaterfall([{
        id: cleanId,
        sessionId: bareId,
        runtime: 'dsh-native',
        label: nonEmpty(persisted?.session?.title ?? persisted?.header?.title) ?? bareId,
        events: persisted.events,
      }], { now: now(), limit: 4 })
      const hit = pickFromWaterfall(wf)
      if (hit) return hit
    }

    // 5. Fallback to FleetService pane snapshot
    try {
      const panes = deps.service?.state?.()?.panes ?? []
      const pane = panes.find((p) => matchesSessionKey(p, cleanId))
      if (pane) {
        const wf = buildMultiAgentWaterfall([pane], { now: now(), limit: 4 })
        const hit = pickFromWaterfall(wf)
        if (hit) return hit
      }
    } catch { /* ignore */ }

    return null
  }

  return {
    checkpointEngine,

    listCheckpoints(query = {}) {
      const checkpoints = checkpointEngine.listCheckpoints(query)
      return {
        ok: true,
        checkpoints,
        count: checkpoints.length,
      }
    },

    getCheckpoint(checkpointId) {
      return checkpointEngine.getCheckpoint(checkpointId)
    },

    async createCheckpoint(body = {}) {
      const payload = isObject(body) ? body : {}
      const cwd = nonEmpty(payload.cwd)
        ?? await resolveCwdForTarget({ sessionId: payload.sessionId, paneId: payload.paneId })
      if (!cwd) {
        return {
          ok: false,
          status: 400,
          reason: 'invalid-cwd',
          message: '无法确定工作目录 cwd，请显式传入 cwd 或有效的 sessionId / paneId',
        }
      }
      return await checkpointEngine.createCheckpoint({
        sessionId: payload.sessionId ?? null,
        paneId: payload.paneId ?? null,
        cwd,
        turn: payload.turn ?? 0,
        step: payload.step ?? 0,
        seq: payload.seq ?? null,
        label: payload.label ?? '',
        auto: payload.auto === true,
        deduplicate: payload.deduplicate === true,
      })
    },

    async createAutoCheckpoint(body = {}) {
      try {
        const writePolicy = deps.service?.state?.()?.policy?.write
        if (writePolicy === 'read-only') {
          return { ok: true, skipped: true, reason: 'policy-read-only' }
        }
        const payload = isObject(body) ? body : {}
        const cwd = nonEmpty(payload.cwd)
          ?? await resolveCwdForTarget({ sessionId: payload.sessionId, paneId: payload.paneId })
        if (!cwd) {
          return { ok: true, skipped: true, reason: 'no-cwd' }
        }
        const turnNum = Number.isFinite(Number(payload.turn)) ? Math.max(0, Math.trunc(Number(payload.turn))) : 0
        const defaultLabel = turnNum > 0 ? `自动快照 · 第 ${turnNum} 轮前` : '自动快照 · 轮次前'
        return await checkpointEngine.createCheckpoint({
          sessionId: payload.sessionId ?? null,
          paneId: payload.paneId ?? null,
          cwd,
          turn: turnNum,
          step: payload.step ?? 0,
          seq: payload.seq ?? null,
          label: nonEmpty(payload.label) ?? defaultLabel,
          auto: true,
          deduplicate: true,
        })
      } catch (error) {
        logger?.warn?.('timetravel: auto-checkpoint skipped: %s', String(error?.message ?? error))
        return { ok: false, skipped: true, reason: 'auto-checkpoint-error' }
      }
    },

    async diffCheckpoint(checkpointId, query = {}) {
      return await checkpointEngine.diffCheckpoint(checkpointId, query)
    },

    async restoreCheckpoint(checkpointId, body = {}) {
      const payload = isObject(body) ? body : {}
      return await checkpointEngine.restoreCheckpoint(checkpointId, {
        confirm: payload.confirm === true,
        createSafetyBackup: payload.createSafetyBackup !== false,
      })
    },

    async forkSessionAtStep({
      sessionId = null,
      paneId = null,
      boundarySeq = null,
      label = '',
      createCheckpoint = true,
      cwd: explicitCwd = null,
    } = {}) {
      const rawId = nonEmpty(sessionId) ?? nonEmpty(paneId)
      if (!rawId) {
        return {
          ok: false,
          status: 400,
          reason: 'invalid-request',
          message: 'sessionId 或 paneId 不能为空',
        }
      }
      const bareSid = stripSessionPrefix(rawId)
      const cleanLabel = typeof label === 'string' ? label.trim().slice(0, 120) : ''

      let parsedBoundary = null
      if (boundarySeq !== null && boundarySeq !== undefined && boundarySeq !== '') {
        const num = Number(boundarySeq)
        if (!Number.isInteger(num) || num < 0) {
          return {
            ok: false,
            status: 400,
            reason: 'invalid-request',
            message: 'boundarySeq 必须为非负整数',
          }
        }
        parsedBoundary = num
      }

      const source = await readSessionFromHost(rawId, bareSid)
      let persisted = null
      if (!source) {
        persisted = await readPersistedSession(rawId, bareSid)
      }

      let sourceEvents = []
      if (source && typeof safeProp(source, 'snapshotEvents') === 'function') {
        try {
          const evs = await source.snapshotEvents()
          if (Array.isArray(evs)) sourceEvents = evs
        } catch { /* ignore */ }
      }
      if (sourceEvents.length === 0 && Array.isArray(persisted?.events)) {
        sourceEvents = persisted.events
      }
      if (sourceEvents.length === 0 && typeof deps.dshNative?.getSessionEvents === 'function') {
        try {
          const evs = deps.dshNative.getSessionEvents(bareSid)
          if (Array.isArray(evs)) sourceEvents = evs
        } catch { /* ignore */ }
      }

      const resolvedCwd = nonEmpty(explicitCwd)
        ?? await resolveCwdForTarget({ sessionId: rawId, paneId, source, persisted })

      const sourceSeq = safeProp(source, 'seq')
      const effectiveBoundarySeq = parsedBoundary !== null
        ? parsedBoundary
        : (Number.isInteger(sourceSeq) && sourceSeq >= 0
          ? sourceSeq
          : (sourceEvents.length > 0 ? sourceEvents.length : null))

      let childSessionId = null
      let mode = 'descriptor'
      let replayedEvents = 0

      if (source && typeof safeProp(host.sessions, 'fork') === 'function') {
        const forked = await host.sessions.fork(source, effectiveBoundarySeq)
        childSessionId = nonEmpty(
          typeof forked === 'string'
            ? forked
            : (safeProp(forked, 'id') ?? safeProp(forked, 'sessionId')),
        )
        if (!childSessionId) {
          childSessionId = `fork-${safePart(bareSid).slice(0, 28)}-${now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
        }
        if (cleanLabel && typeof safeProp(forked, 'append') === 'function') {
          try {
            await forked.append({ type: 'session/title', data: { title: cleanLabel, source: { kind: 'fleet-fork' } } })
          } catch { /* ignore */ }
        }
        mode = 'native-fork'
      } else if (typeof safeProp(host.sessions, 'create') === 'function') {
        childSessionId = `fork-${safePart(bareSid).slice(0, 28)}-${now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
        const meta = {
          ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
          ...(cleanLabel ? { title: cleanLabel } : {}),
          forkedFrom: {
            sessionId: bareSid,
            boundarySeq: effectiveBoundarySeq,
            forkedAt: now(),
          },
        }
        const child = await host.sessions.create(childSessionId, { meta })
        const childIdFromEntity = nonEmpty(safeProp(child, 'id') ?? safeProp(child, 'sessionId'))
        if (childIdFromEntity) childSessionId = childIdFromEntity

        const toReplay = sliceEventsUpToSeq(sourceEvents, effectiveBoundarySeq)
        const appendFn = safeProp(child, 'append')
        if (typeof appendFn === 'function') {
          for (const ev of toReplay) {
            try {
              await appendFn.call(child, ev)
              replayedEvents += 1
            } catch { /* isolate replay event schema mismatch */ }
          }
          if (cleanLabel) {
            try {
              await appendFn.call(child, { type: 'session/title', data: { title: cleanLabel, source: { kind: 'fleet-fork' } } })
            } catch { /* ignore */ }
          }
        }
        mode = 'replay-create'
      } else {
        childSessionId = `fork-${safePart(bareSid).slice(0, 28)}-${now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
        mode = 'descriptor'
      }

      const workspaceId = await attachChildToWorkspace({
        parentIds: [rawId, bareSid],
        cwd: resolvedCwd,
        childSessionId,
      })

      let checkpoint = null
      if (createCheckpoint !== false && resolvedCwd) {
        try {
          const cpRes = await checkpointEngine.createCheckpoint({
            sessionId: bareSid,
            paneId: nonEmpty(paneId),
            cwd: resolvedCwd,
            seq: effectiveBoundarySeq,
            label: cleanLabel ? `fork: ${cleanLabel}` : `fork @ seq ${effectiveBoundarySeq ?? 'head'}`,
          })
          if (cpRes?.ok && cpRes.checkpoint) {
            checkpoint = cpRes.checkpoint
          }
        } catch { /* non-fatal when fork cwd is not on local disk */ }
      }

      const record = {
        ok: true,
        parentSessionId: bareSid,
        childSessionId,
        boundarySeq: effectiveBoundarySeq,
        checkpoint,
        cwd: resolvedCwd,
        workspaceId,
        mode,
        replayedEvents,
        label: cleanLabel || null,
        createdAt: now(),
      }
      forkHistory.push(record)
      if (forkHistory.length > MAX_FORKS_RECORDED) {
        forkHistory.splice(0, forkHistory.length - MAX_FORKS_RECORDED)
      }
      return record
    },

    listForks() {
      return forkHistory.map((item) => structuredClone(item))
    },

    async compareSessions(leftSessionId, rightSessionId, opts = {}) {
      const leftId = nonEmpty(leftSessionId)
      const rightId = nonEmpty(rightSessionId)
      if (!leftId || !rightId) {
        return {
          ok: false,
          status: 400,
          reason: 'invalid-request',
          message: 'leftSessionId 与 rightSessionId 不能为空',
        }
      }

      const cachedWaterfalls = {}
      const [leftTrack, rightTrack] = await Promise.all([
        resolveTrackForSession(leftId, cachedWaterfalls),
        resolveTrackForSession(rightId, cachedWaterfalls),
      ])

      const missing = []
      if (!leftTrack) missing.push(leftId)
      if (!rightTrack) missing.push(rightId)
      if (missing.length > 0) {
        return {
          ok: false,
          status: 404,
          reason: 'session-not-found',
          message: `未找到轨迹会话：${missing.join(', ')}`,
          detail: { missing },
        }
      }

      return compareTrajectories(leftTrack, rightTrack, opts)
    },

    compareTrajectories(leftTrack, rightTrack) {
      return compareTrajectories(leftTrack, rightTrack)
    },

    dispose() {
      for (const disposer of injectDisposers.splice(0)) {
        try { disposer() } catch { /* ignore */ }
      }
      host.sessions = null
      host.sessionQuery = null
      host.workspaceRegistry = null
    },
  }
}
