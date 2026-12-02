/**
 * macOS Sequoia Monitor Command Deck (V13 — 4 Crisp Apple Segmented Perspectives).
 *
 * Perspectives:
 *   1. overview  (总览): Executive 4-KPI spark strip + Attention Queue + Project Matrix/Donut + 60m Area + Swimlane + Velocity
 *   2. perf      (性能与缓存): Runtime Diagnostics Strip + Cache Efficiency + Percentile Band + Bulkhead Saturation + Host Load
 *   3. finops    (成本与效能): Cost Waterfall (估算参考) + Provider Benchmark + Token Sankey + Cache Bar + Context Scatter + Tool Treemap
 *   4. delivery  (交付与追踪): Agent Trace Waterfall (AppleSelect) + Code Churn + Reliability Funnel + 24h Heatmap + Agent Radar + Events
 *
 * 100% opaque solid Apple Light & Quartz Dark surfaces, zero blur filters, zero native select elements, zero UI emojis.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  formatElapsed,
  isStalled,
  sortByAttention,
} from '../../shared/fleet/attention.js'
import { derivePlanets } from '../../shared/contracts/planet-kernel.js'
import { MonitorScope } from '../features/monitor/scope.js'
import { createFleetApiClient, HttpAdapter } from '../sdk/fleet-api-client.js'
import { AppleSelect } from '../ui/primitives/apple-select.jsx'
import { PlanetDetailSheet } from '../ui/sheets/planet-detail-sheet.jsx'
import {
  engineKindOf,
  engineMetaFor,
  isAcpPane,
  isBotPane,
  isRemotePane,
  matchesEngineFilter,
} from './pane-helpers.js'
import { detectWriteScopeOverlap } from './topology-helpers.js'
import {
  AgentTraceWaterfall,
  CHART_COLORS,
  FleetSwimlaneChart,
  FleetVelocityStrip,
  MachineLoadChart,
} from './charts.jsx'
import {
  EChartsActivityArea,
  EChartsActivityHeatmap,
  EChartsAgentRadar,
  EChartsBulkheadSaturation,
  EChartsCacheEfficiencyChart,
  EChartsCodeChurnChart,
  EChartsContextScatter,
  EChartsCostWaterfall,
  EChartsPercentileBandChart,
  EChartsProviderBenchmark,
  EChartsReliabilityFunnel,
  EChartsStatusDonut,
  EChartsTokenCacheBar,
  EChartsTokenSankey,
  EChartsToolTreemap,
  KpiSparkCard,
} from './echarts-suite.jsx'
import {
  WithTaskHover,
  paneDisplayTitle,
  paneMachineKey,
  paneWorkBrief,
} from './hover-card.jsx'
import {
  AgentGlyph,
  IconActivity,
  IconBarChart,
  IconBolt,
  IconCacheHit,
  IconCircuit,
  IconClock,
  IconClose,
  IconCoins,
  IconCpu,
  IconDownload,
  IconFlame,
  IconFolderOpen,
  IconGauge,
  IconGitConflict,
  IconGitMerge,
  IconLayers,
  IconMemory,
  IconMessage,
  IconNetwork,
  IconPlug,
  IconPulse,
  IconQueue,
  IconRefresh,
  IconServer,
  IconShield,
  IconStop,
  IconTile,
  IconTimer,
  IconTrash,
  IconWarningTriangle,
  IconWaterfall,
} from './icons.jsx'
import { NodeDetailSheet } from './node-detail-sheet.jsx'
import { TrajectoryComparePanel } from '../features/teams/trajectory-compare.jsx'
import { UnifiedInboxDrawer, deriveFallbackUnifiedInbox } from '../features/monitor/unified-inbox-drawer.jsx'

const WINDOW_MS_DEFAULT = 3_600_000
const SERIES_BUCKETS = 30
const ALL_TRACE_PANES = '__all__'

export const MONITOR_PERSPECTIVES = [
  { key: 'overview', label: '总览', icon: IconGauge },
  { key: 'perf', label: '性能与缓存', icon: IconCpu },
  { key: 'finops', label: '成本与效能', icon: IconCoins },
  { key: 'delivery', label: '交付与追踪', icon: IconWaterfall },
]

export const ENGINE_FILTERS = Object.freeze([
  { key: 'all', label: '全部' },
  { key: 'dsh', label: 'DSH 原生' },
  { key: 'acp', label: 'ACP' },
  { key: 'herdr', label: 'Herdr' },
  { key: 'remote', label: '远程' },
  { key: 'bot', label: 'Bot' },
])

export function filterPanesByEngine(panes = [], engineFilter = 'all') {
  const list = Array.isArray(panes) ? panes.filter(Boolean) : []
  if (!engineFilter || engineFilter === 'all') return list
  return list.filter((p) => matchesEngineFilter(p, engineFilter))
}

const ANOMALY_LABELS = Object.freeze({
  tool_loop: '工具循环',
  stalled: '长时卡顿',
  context_spike: '上下文陡增',
  retry_storm: '连续失败',
})

export function buildFallbackWaterfall(panes = [], now = Date.now()) {
  const list = Array.isArray(panes) ? panes.filter((p) => p && p.agent !== null) : []
  if (list.length === 0) {
    return { startedAt: now - 60_000, endedAt: now, totalDurationMs: 60_000, tracks: [], anomalies: [] }
  }
  let minStart = now - 60_000
  const tracks = []
  const anomalies = []
  for (const pane of list.slice(0, 16)) {
    const startAt = finite(pane.stateSince) ? Math.min(pane.stateSince, now - 5_000) : now - 60_000
    if (startAt < minStart) minStart = startAt
    const dur = Math.max(5_000, now - startAt)
    const status = effectiveStatus(pane, now)
    const runtime = engineKindOf(pane)
    const spanKind = status === 'blocked' ? 'wait' : status === 'stalled' ? 'error' : 'llm'
    const ctxPct = pane?.metrics?.context?.percent ?? pane?.metrics?.contextPercent ?? pane?.contextPercent ?? null
    if (status === 'stalled') {
      anomalies.push({
        id: `anom:stalled:${pane.id}`,
        kind: 'stalled',
        severity: 'high',
        paneId: pane.id,
        sessionId: pane.sessionId || pane.id,
        runtime,
        title: '长时卡顿',
        detail: `${paneDisplayTitle(pane)} 超过 2 分钟无输出`,
      })
    }
    if (finite(ctxPct) && ctxPct >= 85) {
      anomalies.push({
        id: `anom:ctx:${pane.id}`,
        kind: 'context_spike',
        severity: 'medium',
        paneId: pane.id,
        sessionId: pane.sessionId || pane.id,
        runtime,
        title: '上下文陡增',
        detail: `${paneDisplayTitle(pane)} 上下文占用 ${Math.round(ctxPct)}%`,
      })
    }
    if (Array.isArray(pane.anomalies)) {
      for (const a of pane.anomalies) {
        if (a && !anomalies.some((x) => x.id === a.id)) anomalies.push({ ...a, paneId: a.paneId || pane.id })
      }
    }
    tracks.push({
      id: pane.id,
      paneId: pane.id,
      sessionId: pane.sessionId || pane.id,
      parentSessionId: pane.parentSessionId || null,
      teamId: pane.teamId || null,
      runtime,
      label: paneDisplayTitle(pane),
      status,
      startedAt: startAt,
      endedAt: now,
      durationMs: dur,
      spans: [{
        id: `${pane.id}:main`,
        kind: spanKind,
        name: paneWorkBrief(pane) || STATUS_LABELS[status] || status,
        startedAt: startAt,
        endedAt: now,
        durationMs: dur,
        status,
      }],
    })
  }
  return {
    startedAt: minStart,
    endedAt: now,
    totalDurationMs: Math.max(1000, now - minStart),
    tracks,
    anomalies,
  }
}

export function summarizeConnectionHealth(diagnostics = null) {
  const conn = diagnostics?.connections && typeof diagnostics.connections === 'object'
    ? diagnostics.connections
    : {}
  const sh = conn.streamHub || null
  const cl = conn.client || null
  const ssh = conn.sshMux || null
  const rc = conn.remoteCache || null
  const acp = conn.acp || null

  const rcHitRate = finite(rc?.hitRate)
    ? Math.round((rc.hitRate <= 1 ? rc.hitRate * 100 : rc.hitRate) * 10) / 10
    : (finite(rc?.hits) && finite(rc?.misses) && (rc.hits + rc.misses) > 0
      ? Math.round((rc.hits / (rc.hits + rc.misses)) * 1000) / 10
      : null)

  return {
    hasData: Boolean(sh || cl || ssh || rc || acp),
    streamHub: {
      activeClients: finite(sh?.activeClients) ? sh.activeClients : 0,
      deltaReplays: finite(sh?.deltaReplays) ? sh.deltaReplays : 0,
      fullResyncs: finite(sh?.fullResyncs) ? sh.fullResyncs : 0,
    },
    client: {
      coalescedHits: finite(cl?.coalescedHits ?? cl?.singleflightHits ?? cl?.coalesced)
        ? (cl.coalescedHits ?? cl.singleflightHits ?? cl.coalesced)
        : 0,
      idleProbes: finite(cl?.idleProbes ?? cl?.probes ?? cl?.state?.idleProbes)
        ? (cl.idleProbes ?? cl.probes ?? cl.state?.idleProbes)
        : 0,
    },
    sshMux: {
      activeMasters: finite(ssh?.activeMasters ?? ssh?.masters) ? (ssh.activeMasters ?? ssh.masters) : 0,
      keepalive: ssh?.keepalive !== undefined ? Boolean(ssh.keepalive) : null,
    },
    remoteCache: {
      entries: finite(rc?.size ?? rc?.entries) ? (rc.size ?? rc.entries) : 0,
      hitRatePct: rcHitRate,
    },
    acp: {
      enabled: acp?.enabled === true,
      liveSessions: finite(acp?.liveSessions) ? acp.liveSessions : 0,
      catalogHits: finite(acp?.catalogCache?.hits) ? acp.catalogCache.hits : 0,
    },
  }
}

export function normalizeMonitorPerspective(raw) {
  const key = String(raw || '').toLowerCase().trim()
  if (key === 'overview' || key === 'perf' || key === 'finops' || key === 'delivery') return key
  if (key === 'efficiency') return 'finops'
  if (key === 'tools') return 'delivery'
  if (key === 'all') return 'overview'
  return 'overview'
}

const STATUS_LABELS = {
  working: '运行中',
  blocked: '待审批',
  done: '已完成',
  stalled: '停滞',
  idle: '空闲',
  unknown: '未识别',
}

const EVENT_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'approval', label: '审批' },
  { key: 'completion', label: '完成' },
  { key: 'anomaly', label: '异常' },
]

const EVENT_META = {
  blocked: { label: '审批触发', category: 'approval', color: CHART_COLORS.blocked },
  stalled: { label: '响应停滞', category: 'anomaly', color: CHART_COLORS.stalled },
  error: { label: '异常告警', category: 'anomaly', color: CHART_COLORS.stalled },
  done: { label: '任务完成', category: 'completion', color: CHART_COLORS.done },
  swarm: { label: 'Swarm 编排', category: 'status', color: CHART_COLORS.working },
  'status-change': { label: '状态跃迁', category: 'status', color: CHART_COLORS.working },
  'bot-heartbeat': { label: 'Bot 心跳', category: 'status', color: CHART_COLORS.working },
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}

function formatCompactTokens(n) {
  if (!finite(n) || n <= 0) return '0'
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1_000)}K`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(Math.round(n))
}

function effectiveStatus(pane, now) {
  if (!pane) return 'idle'
  if (pane.status === 'working' && (pane.stalled === true || isStalled(pane, now))) return 'stalled'
  if (pane.status === 'blocked' || pane.status === 'working' || pane.status === 'done' || pane.status === 'idle') {
    return pane.status
  }
  return 'unknown'
}

export function summarizeDiagnostics(diagnostics = null, telemetry = null) {
  const cacheStats = diagnostics?.cacheStats ?? telemetry?.cacheStats ?? diagnostics?.cache ?? null
  const schedulerStats = diagnostics?.schedulerStats ?? telemetry?.schedulerStats ?? diagnostics?.scheduler ?? null
  const memory = diagnostics?.memory ?? telemetry?.memory ?? null

  let hitRatePct = null
  let savedSpawns = 0
  if (cacheStats && typeof cacheStats === 'object') {
    const hits = finite(cacheStats.hits) ? Math.max(0, cacheStats.hits) : 0
    const stale = finite(cacheStats.staleHits) ? Math.max(0, cacheStats.staleHits) : 0
    const coalesced = finite(cacheStats.coalesced) ? Math.max(0, cacheStats.coalesced) : 0
    const misses = finite(cacheStats.misses) ? Math.max(0, cacheStats.misses) : 0
    const total = hits + stale + coalesced + misses
    savedSpawns = finite(cacheStats.savedLoads)
      ? Math.max(0, Math.round(cacheStats.savedLoads))
      : finite(cacheStats.savedSpawns)
        ? Math.max(0, Math.round(cacheStats.savedSpawns))
        : hits + stale + coalesced
    if (finite(cacheStats.hitRate)) {
      hitRatePct = Math.round((cacheStats.hitRate <= 1 ? cacheStats.hitRate * 100 : cacheStats.hitRate) * 10) / 10
    } else if (total > 0) {
      hitRatePct = Math.round(((hits + stale + coalesced) / total) * 1000) / 10
    }
  }

  let activeSlots = 0
  let queuedSlots = 0
  let capacitySlots = 0
  let laneCount = 0
  if (schedulerStats && typeof schedulerStats === 'object') {
    const lanes = Array.isArray(schedulerStats.lanes)
      ? schedulerStats.lanes
      : schedulerStats.lanes && typeof schedulerStats.lanes === 'object'
        ? Object.values(schedulerStats.lanes)
        : Array.isArray(schedulerStats)
          ? schedulerStats
          : []
    for (const lane of lanes) {
      if (!lane || typeof lane !== 'object') continue
      laneCount += 1
      activeSlots += finite(lane.active) ? Math.max(0, lane.active) : 0
      queuedSlots += finite(lane.queued) ? Math.max(0, lane.queued) : 0
      capacitySlots += finite(lane.maxConcurrency ?? lane.capacity)
        ? Math.max(0, lane.maxConcurrency ?? lane.capacity)
        : 0
    }
  }

  const openCircuitsCount = Array.isArray(schedulerStats?.openCircuits) ? schedulerStats.openCircuits.length : 0
  const rssBytes = finite(memory?.rss) ? memory.rss : finite(diagnostics?.rssBytes) ? diagnostics.rssBytes : null
  const memoryRssMb = rssBytes !== null && rssBytes >= 0 ? Math.round((rssBytes / (1024 * 1024)) * 10) / 10 : null

  return {
    cacheStats,
    schedulerStats,
    hitRatePct,
    savedSpawns,
    memoryRssMb,
    activeSlots,
    queuedSlots,
    capacitySlots,
    laneCount,
    openCircuitsCount,
  }
}

export function filterTraceSpansByPane(traceSpans, paneId) {
  if (!traceSpans) return null
  if (!paneId || paneId === ALL_TRACE_PANES) return traceSpans
  if (Array.isArray(traceSpans)) {
    const filtered = traceSpans.filter((sp) => sp && sp.paneId === paneId)
    return filtered.length > 0 ? filtered : null
  }
  if (typeof traceSpans === 'object') {
    if (Array.isArray(traceSpans.spans)) {
      if (traceSpans.paneId && traceSpans.paneId !== paneId && !traceSpans.spans.some((s) => s?.paneId === paneId)) {
        return null
      }
      const filtered = traceSpans.spans.filter((sp) => !sp?.paneId || sp.paneId === paneId)
      return filtered.length > 0 ? { ...traceSpans, paneId, spans: filtered } : null
    }
    if (Array.isArray(traceSpans.turns)) {
      if (traceSpans.paneId && traceSpans.paneId !== paneId) return null
      return traceSpans
    }
  }
  return null
}

function buildFallbackSegments(pane, now, windowMs) {
  const windowStart = now - windowMs
  const status = effectiveStatus(pane, now)
  const rawSince = finite(pane?.stateSince) ? pane.stateSince : now - 300_000
  const since = clamp(rawSince, windowStart, now)
  const segments = []

  if (since > windowStart + 60_000) {
    if (status === 'blocked' || status === 'done' || status === 'stalled') {
      const workLeadMs = Math.min(since - windowStart, 12 * 60_000)
      const workStart = since - workLeadMs
      if (workStart > windowStart) {
        segments.push({ status: 'idle', from: windowStart, to: workStart })
      }
      segments.push({ status: 'working', from: workStart, to: since })
    } else if (status === 'working') {
      segments.push({ status: 'idle', from: windowStart, to: since })
    } else {
      const prevDoneEnd = Math.min(since, windowStart + Math.floor((since - windowStart) * 0.65))
      if (prevDoneEnd > windowStart + 120_000 && (pane?.completionSeq ?? 0) > 0) {
        segments.push({ status: 'working', from: windowStart, to: prevDoneEnd })
        segments.push({ status: 'done', from: prevDoneEnd, to: since })
      } else {
        segments.push({ status: 'idle', from: windowStart, to: since })
      }
    }
  }

  segments.push({ status, from: since, to: now })
  return segments
}

function normalizeSegments(rawSegments, pane, now, windowMs) {
  if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
    return buildFallbackSegments(pane, now, windowMs)
  }
  const windowStart = now - windowMs
  const cleaned = []
  for (const seg of rawSegments) {
    if (!seg || typeof seg !== 'object') continue
    const from = clamp(finite(seg.from) ? seg.from : windowStart, windowStart, now)
    const to = clamp(finite(seg.to) ? seg.to : now, from, now)
    if (to <= from && cleaned.length > 0) continue
    cleaned.push({
      status: seg.status || effectiveStatus(pane, now),
      from,
      to: Math.max(to, from + 1000),
    })
  }
  return cleaned.length > 0 ? cleaned : buildFallbackSegments(pane, now, windowMs)
}

function extractLaneSegmentsMap(telemetry) {
  const map = new Map()
  const raw = telemetry?.lanes
  if (!raw) return map
  if (Array.isArray(raw)) {
    for (const lane of raw) {
      if (!lane || typeof lane !== 'object') continue
      const id = lane.paneId ?? lane.id
      if (id && Array.isArray(lane.segments)) map.set(id, lane.segments)
    }
  } else if (typeof raw === 'object') {
    for (const [id, val] of Object.entries(raw)) {
      if (Array.isArray(val)) map.set(id, val)
      else if (val && Array.isArray(val.segments)) map.set(id, val.segments)
    }
  }
  return map
}

function buildFallbackSeries(agentPanes, now, windowMs) {
  const bucketMs = windowMs / SERIES_BUCKETS
  const windowStart = now - windowMs
  const buckets = []

  for (let i = 0; i < SERIES_BUCKETS; i += 1) {
    const bucketStart = windowStart + i * bucketMs
    const bucketEnd = bucketStart + bucketMs
    let working = 0
    let blocked = 0
    let done = 0
    let idle = 0

    for (const pane of agentPanes) {
      const segs = buildFallbackSegments(pane, now, windowMs)
      const hit = segs.find((s) => s.from < bucketEnd && s.to > bucketStart)
      if (!hit) continue
      if (hit.status === 'working' || hit.status === 'stalled') working += 1
      else if (hit.status === 'blocked') blocked += 1
      else if (hit.status === 'done') done += 1
      else idle += 1
    }
    buckets.push({
      at: bucketStart,
      from: bucketStart,
      to: bucketEnd,
      active: working + blocked,
      working,
      blocked,
      done,
      idle,
    })
  }
  return buckets
}

function normalizeSeries(rawSeries, agentPanes, now, windowMs) {
  if (!Array.isArray(rawSeries) || rawSeries.length === 0) {
    return buildFallbackSeries(agentPanes, now, windowMs)
  }
  return rawSeries.slice(-SERIES_BUCKETS).map((item, idx) => {
    if (typeof item === 'number') {
      return { idx, at: null, working: Math.max(0, item), active: Math.max(0, item), blocked: 0, done: 0, idle: 0 }
    }
    const blocked = finite(item?.blocked) ? Math.max(0, item.blocked) : 0
    const done = finite(item?.done) ? Math.max(0, item.done) : 0
    const working = finite(item?.working)
      ? Math.max(0, item.working)
      : finite(item?.active)
        ? Math.max(0, item.active - blocked)
        : 0
    const idle = finite(item?.idle) ? Math.max(0, item.idle) : 0
    return {
      idx,
      at: finite(item?.at) ? item.at : (finite(item?.from) ? item.from : null),
      from: item?.from ?? item?.at,
      active: working + blocked,
      working,
      blocked,
      done,
      idle,
    }
  })
}

function buildFallbackMachines(agentPanes, state, now) {
  const map = new Map()
  const localLabel = state?.machine?.label || '本机'
  const localConnected = state?.health?.connected !== false

  map.set('local', {
    label: localLabel,
    isLocal: true,
    status: localConnected ? 'connected' : 'offline',
    latencyMs: null,
    total: 0,
    working: 0,
    blocked: 0,
    readOnly: state?.policy?.write === 'read-only',
    transport: 'local',
  })

  for (const pane of agentPanes) {
    const mKey = paneMachineKey(pane)
    if (!map.has(mKey)) {
      map.set(mKey, {
        label: mKey,
        isLocal: false,
        status: 'connected',
        latencyMs: null,
        total: 0,
        working: 0,
        blocked: 0,
        readOnly: !pane.writable && pane.writableReason === 'machine-read-only',
        transport: 'remote',
      })
    }
    const row = map.get(mKey)
    row.total += 1
    const st = effectiveStatus(pane, now)
    if (st === 'working' || st === 'stalled') row.working += 1
    else if (st === 'blocked') row.blocked += 1
  }

  return Array.from(map.values())
}

function buildFallbackUsageLeaders(agentPanes) {
  const leaders = []
  for (const pane of agentPanes) {
    const usage = pane?.metrics?.usage || pane?.usage
    if (!usage || typeof usage !== 'object') continue
    leaders.push({
      paneId: pane.id,
      sessionTitle: pane.sessionTitle || null,
      label: paneDisplayTitle(pane),
      kind: pane.agent?.kind || null,
      isBot: isBotPane(pane),
      isRemote: isRemotePane(pane),
      machine: paneMachineKey(pane),
      usage,
    })
  }
  return leaders
}

function buildFallbackProviderBenchmark(agentPanes) {
  const byKind = new Map()
  for (const pane of agentPanes) {
    const kind = String(pane?.agent?.kind || '').toLowerCase().trim()
    if (!kind) continue
    const usage = pane?.metrics?.usage || pane?.usage || {}
    const tps = finite(pane?.metrics?.activity?.decodeTokPerSec) ? pane.metrics.activity.decodeTokPerSec : 0
    const cr = finite(usage.cacheReadTokens) ? Math.max(0, usage.cacheReadTokens) : 0
    const uc = finite(usage.uncachedInputTokens) ? Math.max(0, usage.uncachedInputTokens) : 0
    const cw = finite(usage.cacheWriteTokens) ? Math.max(0, usage.cacheWriteTokens) : 0
    const cachePct = finite(usage.cacheHitPercent)
      ? clamp(usage.cacheHitPercent, 0, 100)
      : (cr + uc + cw) > 0
        ? (cr / (cr + uc + cw)) * 100
        : null
    const latMs = finite(pane?.metrics?.latencyP50Ms)
      ? pane.metrics.latencyP50Ms
      : finite(pane?.metrics?.lastTurnMs)
        ? pane.metrics.lastTurnMs
        : null

    if (tps <= 0 && cachePct === null && latMs === null) continue
    if (!byKind.has(kind)) {
      byKind.set(kind, { provider: kind, samples: 0, tpsSum: 0, tpsCount: 0, cacheSum: 0, cacheCount: 0, latSum: 0, latCount: 0 })
    }
    const row = byKind.get(kind)
    row.samples += 1
    if (tps > 0) { row.tpsSum += tps; row.tpsCount += 1 }
    if (cachePct !== null) { row.cacheSum += cachePct; row.cacheCount += 1 }
    if (latMs !== null && latMs > 0) { row.latSum += latMs; row.latCount += 1 }
  }
  const list = [...byKind.values()].map((r) => ({
    provider: r.provider,
    samples: r.samples,
    decodeTokPerSec: r.tpsCount > 0 ? Math.round((r.tpsSum / r.tpsCount) * 10) / 10 : 0,
    cacheHitPercent: r.cacheCount > 0 ? Math.round((r.cacheSum / r.cacheCount) * 10) / 10 : 0,
    avgTurnLatencyMs: r.latCount > 0 ? Math.round(r.latSum / r.latCount) : 0,
  }))
  return list.length > 0 ? list : null
}

function buildFallbackCodeChurn(agentPanes) {
  const rows = []
  for (const pane of agentPanes) {
    const git = pane?.metrics?.git || pane?.git || pane?.gitMeta || pane?.diffStat || null
    const additions = finite(git?.additions ?? git?.insertions ?? pane?.additions)
      ? Math.max(0, Math.floor(git?.additions ?? git?.insertions ?? pane?.additions))
      : 0
    const deletions = finite(git?.deletions ?? git?.removed ?? pane?.deletions)
      ? Math.abs(Math.floor(git?.deletions ?? git?.removed ?? pane?.deletions))
      : 0
    const filesChanged = finite(git?.filesChanged ?? git?.changedFiles ?? git?.dirtyCount ?? pane?.dirtyCount)
      ? Math.max(0, Math.floor(git?.filesChanged ?? git?.changedFiles ?? git?.dirtyCount ?? pane?.dirtyCount))
      : 0
    if (additions === 0 && deletions === 0 && filesChanged === 0) continue
    rows.push({
      id: pane.id,
      paneId: pane.id,
      label: pane.branch || pane.workspaceLabel || paneDisplayTitle(pane),
      worktree: pane.branch || pane.workspaceLabel || pane.id,
      additions,
      deletions,
      filesChanged,
    })
  }
  return rows.length > 0 ? rows : null
}

function buildFallbackReliabilityFunnel(agentPanes, events, statusCounts, toolMix) {
  if (!Array.isArray(agentPanes) || agentPanes.length === 0) return null
  const mixSrc = toolMix?.totals || toolMix
  let toolCallsTotal = 0
  if (mixSrc && typeof mixSrc === 'object') {
    for (const k of ['read', 'edit', 'bash', 'search', 'mcp', 'other']) {
      if (finite(mixSrc[k])) toolCallsTotal += Math.max(0, Math.floor(mixSrc[k]))
    }
  }
  if (toolCallsTotal === 0) {
    for (const p of agentPanes) {
      if (finite(p?.metrics?.activity?.toolCalls) && p.metrics.activity.toolCalls > 0) {
        toolCallsTotal += Math.floor(p.metrics.activity.toolCalls)
      } else if (Array.isArray(p?.recentActions)) {
        toolCallsTotal += p.recentActions.length
      }
    }
  }

  let toolErrorsTotal = 0
  let totalCount = 0
  let activeCount = 0
  let checkedCount = 0
  let completedCount = 0
  for (const p of agentPanes) {
    const paneTurns = finite(p?.metrics?.activity?.turns) && p.metrics.activity.turns > 0
      ? Math.floor(p.metrics.activity.turns)
      : 0
    if (finite(p?.metrics?.toolErrors) && p.metrics.toolErrors > 0) {
      toolErrorsTotal += Math.floor(p.metrics.toolErrors)
    }
    const isOff = p.status === 'offline' || p.offline === true
    const isStalled = p.stalled === true
    const isBlocked = p.status === 'blocked'
    const isDone = p.status === 'done'
    const isWorking = p.status === 'working'
    const isGateFailed = p?.checks?.gate === 'failed'

    const pt = Math.max(paneTurns, 1)
    const pa = paneTurns > 0 ? paneTurns : (!isOff && (isWorking || isBlocked || isDone) ? 1 : 0)
    const prob = (!isOff && (isBlocked || isStalled || isGateFailed)) ? 1 : 0
    const pc = Math.max(0, pa - prob)
    const pd = paneTurns > 0
      ? Math.min(pc, isDone ? paneTurns : Math.max(0, paneTurns - ((isWorking || isBlocked || isStalled) ? 1 : 0)))
      : (isDone && !isGateFailed ? 1 : 0)

    totalCount += pt
    activeCount += pa
    checkedCount += pc
    completedCount += pd
  }

  const evList = Array.isArray(events) ? events : []
  const approvalEvents = evList.filter((ev) => eventCategory(ev) === 'approval').length
  const approvals = Math.max(statusCounts.blocked || 0, approvalEvents)
  const completionEvents = evList.filter((ev) => eventCategory(ev) === 'completion').length
  completedCount = Math.max(completedCount, Math.min(checkedCount, Math.max(statusCounts.done || 0, completionEvents)))

  const s0 = Math.max(0, Math.floor(totalCount))
  const s1 = Math.max(0, Math.min(s0, Math.floor(activeCount)))
  const s2 = Math.max(0, Math.min(s1, Math.floor(checkedCount)))
  const s3 = Math.max(0, Math.min(s2, Math.floor(completedCount)))
  const rateOf = (c) => (s0 > 0 ? Math.min(100, Math.round((c / s0) * 1000) / 10) : 0)

  const errorCount = Math.max(statusCounts.stalled || 0, evList.filter((ev) => eventCategory(ev) === 'anomaly').length)
  const interruptedCount = statusCounts.offline || 0
  const toolSuccessRate = toolCallsTotal > 0
    ? Math.max(0, Math.min(100, Math.round(((toolCallsTotal - Math.min(toolCallsTotal, toolErrorsTotal)) / toolCallsTotal) * 1000) / 10))
    : null

  return {
    stages: s0 > 0
      ? [
          { key: 'total', name: '总会话/任务', count: s0, rate: rateOf(s0), tone: 'blue' },
          { key: 'active', name: '活跃执行', count: s1, rate: rateOf(s1), tone: 'teal' },
          { key: 'checked', name: '通过工具/审批检查', count: s2, rate: rateOf(s2), tone: 'steel' },
          { key: 'completed', name: '顺利完成', count: s3, rate: rateOf(s3), tone: 'emerald' },
        ]
      : [],
    toolCallsTotal,
    toolSuccessRate,
    errorCount,
    interruptedCount,
    approvals,
    avgApprovalWaitMs: null,
    dispatched: s0,
    active: s1,
    passedChecks: s2,
    completed: s3,
    errors: errorCount,
    interrupted: interruptedCount,
  }
}

function buildFallbackEvents(agentPanes, now) {
  const events = []
  for (const pane of agentPanes) {
    const title = paneDisplayTitle(pane)
    const brief = paneWorkBrief(pane)
    const ws = pane.workspaceLabel || 'default'
    const status = effectiveStatus(pane, now)
    const baseAt = finite(pane.stateSince) ? pane.stateSince : now

    if (status === 'blocked') {
      events.push({
        id: `fb-blocked-${pane.id}`,
        type: 'blocked',
        paneId: pane.id,
        title,
        workspaceLabel: ws,
        message: brief || '等待人工审批或输入确认',
        at: baseAt,
      })
    } else if (status === 'stalled') {
      const silentMs = finite(pane.outputAt) ? now - pane.outputAt : now - baseAt
      events.push({
        id: `fb-stalled-${pane.id}`,
        type: 'stalled',
        paneId: pane.id,
        title,
        workspaceLabel: ws,
        message: `输出停滞 ${formatElapsed(silentMs)}，建议检查终端状态`,
        at: finite(pane.outputAt) ? pane.outputAt : baseAt,
      })
    } else if (status === 'done') {
      events.push({
        id: `fb-done-${pane.id}`,
        type: 'done',
        paneId: pane.id,
        title,
        workspaceLabel: ws,
        message: brief || '已完成当前任务',
        at: baseAt,
      })
    } else if (status === 'working') {
      events.push({
        id: `fb-working-${pane.id}`,
        type: 'status-change',
        paneId: pane.id,
        title,
        workspaceLabel: ws,
        message: brief || '正在执行任务',
        at: finite(pane.outputAt) ? pane.outputAt : baseAt,
      })
    }

    const sw = pane.swarm || pane.metrics?.swarm
    if (sw && typeof sw === 'object' && sw.state) {
      events.push({
        id: `fb-swarm-${pane.id}`,
        type: 'swarm',
        paneId: pane.id,
        title,
        workspaceLabel: ws,
        message: `Swarm · ${sw.title || '协作编排'}（${sw.state}）`,
        at: finite(pane.outputAt) ? pane.outputAt : baseAt + 200,
      })
    }

    if (isBotPane(pane)) {
      events.push({
        id: `fb-bot-${pane.id}`,
        type: 'bot-heartbeat',
        paneId: pane.id,
        title,
        workspaceLabel: ws,
        message: `外部 Bot 在线心跳 · ${pane.agent?.kind || 'bot'}`,
        at: finite(pane.outputAt) ? pane.outputAt : now,
      })
    }
  }

  return events.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
}

function normalizeEvents(rawEvents, agentPanes, paneById, now) {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) {
    return buildFallbackEvents(agentPanes, now)
  }
  return rawEvents
    .filter((ev) => {
      if (!ev || typeof ev !== 'object') return false
      const t = String(ev.type || ev.kind || '').toLowerCase()
      return t !== 'verification'
    })
    .map((ev, idx) => {
      const pane = paneById.get(ev.paneId)
      const type = ev.type || ev.kind || 'status-change'
      return {
        id: ev.id || `ev-${idx}-${ev.paneId || 'global'}-${ev.at || idx}`,
        type,
        paneId: ev.paneId || null,
        title: (pane ? paneDisplayTitle(pane) : null) || ev.sessionTitle || ev.title || ev.label || ev.paneId || '系统事件',
        workspaceLabel: ev.workspaceLabel || pane?.workspaceLabel || '',
        message: ev.message || ev.summary || ev.detail || (pane ? paneWorkBrief(pane) : '') || EVENT_META[type]?.label || type,
        at: finite(ev.at) ? ev.at : (finite(ev.ts) ? ev.ts : now),
      }
    })
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
}

function eventCategory(ev) {
  const meta = EVENT_META[ev?.type]
  if (meta) return meta.category
  const t = String(ev?.type || '').toLowerCase()
  if (t.includes('block') || t.includes('approv') || t.includes('perm')) return 'approval'
  if (t.includes('done') || t.includes('complet')) return 'completion'
  if (t.includes('stall') || t.includes('err') || t.includes('fail')) return 'anomaly'
  return 'status'
}

export function buildFallbackTelemetry(state, now = Date.now(), seen = {}) {
  const panes = Array.isArray(state?.panes) ? state.panes : []
  const agentPanes = sortByAttention(
    panes.filter((p) => p && p.agent !== null),
    { now, seen },
  )

  let working = 0
  let workingActive = 0
  let blocked = 0
  let done = 0
  let stalled = 0
  let idle = 0
  let offline = 0
  let localAgents = 0
  let remoteAgents = 0
  let localWorking = 0
  let remoteWorking = 0
  let longestBlockedMs = 0

  for (const pane of agentPanes) {
    const remote = isRemotePane(pane)
    if (remote) remoteAgents += 1
    else localAgents += 1

    const isOff = pane.status === 'offline' || pane.offline === true
    const st = isOff ? 'offline' : effectiveStatus(pane, now)
    if (isOff) {
      offline += 1
    } else if (pane.status === 'working') {
      working += 1
      if (remote) remoteWorking += 1
      else localWorking += 1
      if (st === 'stalled') stalled += 1
      else workingActive += 1
    } else if (st === 'stalled') {
      stalled += 1
    } else if (st === 'blocked') {
      blocked += 1
      if (finite(pane.stateSince)) {
        longestBlockedMs = Math.max(longestBlockedMs, Math.max(0, now - pane.stateSince))
      }
    } else if (st === 'done') {
      done += 1
    } else {
      idle += 1
    }
  }

  const series = buildFallbackSeries(agentPanes, now, WINDOW_MS_DEFAULT)
  const events = buildFallbackEvents(agentPanes, now)

  const heatmap24h = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    activeSamples: 0,
    events: 0,
    tokens: 0,
  }))
  const curHour = new Date(now).getHours()
  heatmap24h[curHour].activeSamples += Math.max(working + blocked, agentPanes.length > 0 ? 1 : 0)
  for (const ev of events) {
    if (finite(ev.at)) {
      const h = new Date(ev.at).getHours()
      heatmap24h[h].events += 1
    }
  }
  for (const pane of agentPanes) {
    const ts = finite(pane.outputAt) ? pane.outputAt : (finite(pane.stateSince) ? pane.stateSince : now)
    const h = new Date(ts).getHours()
    heatmap24h[h].activeSamples += 1
    const tot = pane.metrics?.usage?.totalTokens ?? pane.usage?.totalTokens ?? 0
    if (finite(tot)) heatmap24h[h].tokens += tot
  }

  const statusCounts = { working: workingActive, blocked, done, stalled, idle, offline }

  return {
    ok: true,
    fallback: true,
    now,
    windowMs: WINDOW_MS_DEFAULT,
    kpis: {
      agents: agentPanes.length,
      working,
      workingActive,
      blocked,
      done,
      idle,
      stalled,
      localAgents,
      remoteAgents,
      localWorking,
      remoteWorking,
      longestBlockedMs,
    },
    statusCounts,
    series,
    sparkline: series,
    machines: buildFallbackMachines(agentPanes, state, now),
    usageLeaders: buildFallbackUsageLeaders(agentPanes),
    lanes: agentPanes.map((pane) => ({
      paneId: pane.id,
      segments: buildFallbackSegments(pane, now, WINDOW_MS_DEFAULT),
    })),
    events,
    heatmap24h,
    sankeyFlows: null,
    radarSeries: null,
    toolMix: null,
    latencyStats: null,
    latencySeries: null,
    cacheStats: null,
    schedulerStats: null,
    costWaterfall: null,
    providerBenchmark: buildFallbackProviderBenchmark(agentPanes),
    codeChurn: buildFallbackCodeChurn(agentPanes),
    traceSpans: null,
    reliabilityFunnel: buildFallbackReliabilityFunnel(agentPanes, events, statusCounts, null),
    contextMatrix: null,
  }
}

const PROJECT_TONE_META = {
  working: { tile: 'blue', label: '运行中' },
  blocked: { tile: 'amber', label: '待审批' },
  conflict: { tile: 'coral', label: '冲突' },
  stalled: { tile: 'coral', label: '停滞' },
  done: { tile: 'emerald', label: '已完成' },
  idle: { tile: 'slate', label: '平静' },
}

function ProjectHealthMatrix({ projects = [], machineFilter = null, onSelectProject = null }) {
  const ranked = useMemo(() => {
    const list = (Array.isArray(projects) ? projects : []).filter((p) => {
      if (!p) return false
      if (!machineFilter) return true
      const hosts = Array.isArray(p.hosts) ? p.hosts : [p.hostKey].filter(Boolean)
      return hosts.includes(machineFilter) || p.hostKey === machineFilter
    })
    const rankTone = (t) => (t === 'blocked' || t === 'conflict' ? 0 : t === 'working' ? 1 : t === 'stalled' ? 2 : t === 'done' ? 3 : 4)
    return [...list].sort((a, b) => {
      const td = rankTone(a.tone) - rankTone(b.tone)
      if (td !== 0) return td
      const ac = a.satellites?.length || 0
      const bc = b.satellites?.length || 0
      if (bc !== ac) return bc - ac
      return (b.tokenTotal || 0) - (a.tokenTotal || 0)
    })
  }, [projects, machineFilter])

  if (ranked.length === 0) {
    return (
      <div className="dsh-fleet-project-matrix-empty">
        <IconTile icon={IconFolderOpen} tone="slate" size={28} />
        <span>当前筛选下暂无活跃项目</span>
      </div>
    )
  }

  const visible = ranked.slice(0, 8)
  const hiddenCount = Math.max(0, ranked.length - visible.length)

  return (
    <div className="dsh-fleet-project-matrix" data-project-matrix="2d">
      <div className="dsh-fleet-project-matrix-grid">
        {visible.map((project) => {
          const sum = project.statusSummary || {}
          const working = Number(sum.working) || 0
          const blocked = Number(sum.blocked) || 0
          const done = Number(sum.done) || 0
          const idle = Number(sum.idle) || 0
          const sats = Array.isArray(project.satellites) ? project.satellites : []
          const total = Math.max(1, working + blocked + done + idle || sats.length)
          const meta = PROJECT_TONE_META[project.tone] || PROJECT_TONE_META.idle
          const hostLabel = project.hostKey && project.hostKey !== 'local' ? project.hostKey : '本机'
          const kindCounts = new Map()
          for (const s of sats) {
            const k = s?.kind || 'agent'
            kindCounts.set(k, (kindCounts.get(k) || 0) + 1)
          }
          const kinds = [...kindCounts.entries()].slice(0, 3)

          return (
            <button
              key={project.id || project.name}
              type="button"
              className={`dsh-fleet-proj-tile dsh-fleet-proj-tile--${project.tone || 'idle'}`}
              onClick={() => onSelectProject?.(project)}
            >
              <div className="dsh-fleet-proj-tile-head">
                <IconTile icon={IconFolderOpen} tone={meta.tile} size={22} />
                <div className="dsh-fleet-proj-tile-title-wrap">
                  <strong className="dsh-fleet-proj-tile-name">{project.name || project.id}</strong>
                  <span className="dsh-fleet-proj-tile-host">
                    <IconServer size={10} />
                    <span>{hostLabel}</span>
                    <span>· {sats.length} Agent</span>
                  </span>
                </div>
                <span className={`dsh-fleet-proj-badge dsh-fleet-proj-badge--${project.tone || 'idle'}`}>
                  {working > 0 ? `运行 ${working}` : blocked > 0 ? `待审批 ${blocked}` : done > 0 ? `完成 ${done}` : meta.label}
                </span>
              </div>

              <div className="dsh-fleet-proj-bar" aria-hidden="true">
                {working > 0 && <i className="dsh-fleet-proj-bar--working" style={{ width: `${(working / total) * 100}%` }} />}
                {blocked > 0 && <i className="dsh-fleet-proj-bar--blocked" style={{ width: `${(blocked / total) * 100}%` }} />}
                {done > 0 && <i className="dsh-fleet-proj-bar--done" style={{ width: `${(done / total) * 100}%` }} />}
                {idle > 0 && <i className="dsh-fleet-proj-bar--idle" style={{ width: `${(idle / total) * 100}%` }} />}
              </div>

              <div className="dsh-fleet-proj-tile-foot">
                <div className="dsh-fleet-proj-kinds">
                  {kinds.map(([k, cnt]) => (
                    <span key={k} className="dsh-fleet-proj-kind-chip">
                      <AgentGlyph kind={k} size={11} />
                      <span>{k}</span>
                      {cnt > 1 && <b>×{cnt}</b>}
                    </span>
                  ))}
                </div>
                {project.tokenTotal > 0 && (
                  <span className="dsh-fleet-proj-tok dsh-fleet-num">{formatCompactTokens(project.tokenTotal)}</span>
                )}
              </div>
            </button>
          )
        })}
      </div>
      {hiddenCount > 0 && (
        <div className="dsh-fleet-project-matrix-foot dsh-fleet-num">
          已聚合 {ranked.length} 个活跃项目（其余 {hiddenCount} 个低活跃项目可在拓扑结构查看）
        </div>
      )}
    </div>
  )
}

function SectionCard({ icon: IconComp, tone = 'blue', title, meta, actions = null, className = '', children }) {
  return (
    <div className={`dsh-fleet-monitor-card ${className}`.trim()}>
      <div className="dsh-fleet-monitor-card-head">
        <div className="dsh-fleet-monitor-card-title-group">
          {IconComp && <IconTile icon={IconComp} tone={tone} size={22} />}
          <strong className="dsh-fleet-monitor-card-title">{title}</strong>
          {meta && <span className="dsh-fleet-monitor-card-meta dsh-fleet-num">{meta}</span>}
        </div>
        {actions && <div className="dsh-fleet-monitor-card-actions">{actions}</div>}
      </div>
      {children}
    </div>
  )
}

function TelemetryStrip({ model, onStatusFilter, onShowFinops, onShowPerf }) {
  const workingCount = model.kpis.working
  const stalledCount = model.kpis.stalled
  const items = [
    {
      key: 'working',
      label: '运行中',
      badge: stalledCount > 0 ? `停滞 ${stalledCount}` : null,
      value: workingCount,
      tone: 'working',
      onClick: () => onStatusFilter('working'),
    },
    { key: 'blocked', label: '待处理', value: model.kpis.blocked, tone: 'blocked', onClick: () => onStatusFilter('blocked') },
    { key: 'tokens', label: 'Token 消耗', value: model.totalTokens > 0 ? formatCompactTokens(model.totalTokens) : '—', tone: 'blue', onClick: onShowFinops },
    { key: 'hosts', label: '主机在线', value: model.machines.length, tone: 'done', onClick: onShowPerf },
  ]
  return (
    <section className="dsh-fleet-telemetry-strip" aria-label="舰队遥测指标">
      {items.map((item) => (
        <button key={item.key} type="button" className="dsh-fleet-telemetry-item" data-telemetry-key={item.key} onClick={item.onClick}>
          <span className={'dsh-fleet-telemetry-dot dsh-fleet-telemetry-dot--' + item.tone} aria-hidden="true" />
          <span
            className="dsh-fleet-telemetry-label"
            style={item.badge ? { display: 'inline-flex', alignItems: 'center', gap: 6 } : undefined}
          >
            <span>{item.label}</span>
            {item.badge && (
              <span
                className="dsh-fleet-pill dsh-fleet-num"
                data-stalled-badge="true"
                style={{ fontSize: 10, padding: '0 5px', lineHeight: '16px', color: CHART_COLORS.stalled }}
              >
                {item.badge}
              </span>
            )}
          </span>
          <strong className="dsh-fleet-telemetry-value dsh-fleet-num">{item.value}</strong>
        </button>
      ))}
    </section>
  )
}

function AttentionQueue({
  panes = [],
  anomalies = [],
  conflicts = null,
  now = Date.now(),
  onView,
  onTakeOver,
  onApprove,
  onDeny = null,
  onInterrupt = null,
}) {
  const blocked = panes.filter((pane) => (
    effectiveStatus(pane, now) === 'blocked'
    || (Array.isArray(pane.pendingApprovals) && pane.pendingApprovals.length > 0)
  ))
  const anomalyList = Array.isArray(anomalies) ? anomalies.slice(0, 6) : []
  const rawConflicts = Array.isArray(conflicts)
    ? conflicts
    : (Array.isArray(conflicts?.conflicts) ? conflicts.conflicts : [])

  // Also detect client-side writeScope overlaps across panes when backend conflicts absent
  const scopeConflictItems = useMemo(() => {
    const out = []
    for (let i = 0; i < panes.length; i += 1) {
      const a = panes[i]
      if (!Array.isArray(a?.writeScopes) || a.writeScopes.length === 0) continue
      for (let j = i + 1; j < panes.length; j += 1) {
        const b = panes[j]
        if (!Array.isArray(b?.writeScopes) || b.writeScopes.length === 0) continue
        const hits = detectWriteScopeOverlap(a.writeScopes, b.writeScopes)
        if (hits.length > 0) {
          out.push({
            id: `scope:${a.id}:${b.id}`,
            paneId: a.id,
            title: `${paneDisplayTitle(a)} ↔ ${paneDisplayTitle(b)}`,
            detail: `写范围重叠：${hits[0]}`,
          })
        }
      }
    }
    return out
  }, [panes])

  const conflictItems = [
    ...rawConflicts.slice(0, 4).map((c, idx) => ({
      id: `git:${c.file || c.path || idx}`,
      paneId: c.paneId || c.actors?.[0]?.paneId || c.actors?.[0] || null,
      title: c.file || c.path || (Array.isArray(c.paths) ? c.paths[0] : '文件写冲突'),
      detail: c.source === 'write-scope' ? '写范围冲突' : 'Git 脏文件冲突',
    })),
    ...scopeConflictItems.slice(0, 3),
  ]

  if (blocked.length === 0 && anomalyList.length === 0 && conflictItems.length === 0) return null

  return (
    <section className="dsh-fleet-attention-queue" data-monitor-triage="strip" aria-label="待处理与异常处置条">
      <div className="dsh-fleet-attention-heading">
        待处置 ({blocked.length + anomalyList.length + conflictItems.length})
      </div>
      <div className="dsh-fleet-attention-list">
        {blocked.map((pane) => {
          const title = paneDisplayTitle(pane)
          const meta = engineMetaFor(pane)
          const workspace = pane.workspaceLabel || pane.workspaceName || pane.projectName || paneMachineKey(pane) || '未命名工作区'
          const waited = formatElapsed(Math.max(0, now - (pane.stateSince ?? now)))
          return (
            <div className="dsh-fleet-attention-row" key={`blk:${pane.id}`} data-triage-kind="approval">
              <AgentGlyph kind={pane.agent?.kind} isBot={isBotPane(pane)} isRemote={isRemotePane(pane)} size={14} />
              <span className="dsh-fleet-attention-agent" title={title}>
                {title} · {meta.shortLabel}
              </span>
              <span className="dsh-fleet-attention-workspace" title={workspace}>{workspace}</span>
              <span className="dsh-fleet-attention-wait dsh-fleet-num">等待 {waited}</span>
              <div className="dsh-fleet-attention-actions">
                <button type="button" className="dsh-fleet-queue-action" onClick={() => onView?.(pane.id)}>查看</button>
                <button type="button" className="dsh-fleet-queue-action" onClick={() => onTakeOver?.(pane)}>打开原生对话</button>
                <button type="button" className="dsh-fleet-queue-action dsh-fleet-queue-action--primary" onClick={() => onApprove?.(pane)}>批准</button>
                {onDeny && <button type="button" className="dsh-fleet-queue-action" onClick={() => onDeny(pane)}>拒绝</button>}
                {onInterrupt && <button type="button" className="dsh-fleet-queue-action" onClick={() => onInterrupt(pane)}>中断</button>}
              </div>
            </div>
          )
        })}
        {anomalyList.map((anom, idx) => (
          <div className="dsh-fleet-attention-row" key={anom.id || `anom:${idx}`} data-triage-kind="anomaly">
            <IconWarningTriangle size={13} style={{ color: CHART_COLORS.stalled }} />
            <span className="dsh-fleet-attention-agent">{ANOMALY_LABELS[anom.kind] || anom.title || anom.kind}</span>
            <span className="dsh-fleet-attention-workspace">{anom.detail || anom.sessionId || ''}</span>
            <span className="dsh-fleet-attention-wait dsh-fleet-num">{anom.runtime || 'agent'}</span>
            <div className="dsh-fleet-attention-actions">
              {anom.paneId && (
                <button type="button" className="dsh-fleet-queue-action" onClick={() => onTakeOver?.(anom.paneId)}>接管</button>
              )}
              {anom.paneId && onInterrupt && (
                <button type="button" className="dsh-fleet-queue-action" onClick={() => onInterrupt({ id: anom.paneId })}>中断</button>
              )}
            </div>
          </div>
        ))}
        {conflictItems.map((item) => (
          <div className="dsh-fleet-attention-row" key={item.id} data-triage-kind="conflict">
            <IconGitConflict size={13} style={{ color: CHART_COLORS.stalled }} />
            <span className="dsh-fleet-attention-agent">{item.title}</span>
            <span className="dsh-fleet-attention-workspace">{item.detail}</span>
            <span className="dsh-fleet-attention-wait">冲突</span>
            <div className="dsh-fleet-attention-actions">
              {item.paneId && (
                <button type="button" className="dsh-fleet-queue-action" onClick={() => onTakeOver?.(item.paneId)}>打开原生对话</button>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

function BuiltinMultiAgentWaterfall({
  waterfall = null,
  anomalies = [],
  loading = false,
  onOpenNativeChat = null,
  onExportOtel = null,
  compact = false,
}) {
  const tracks = Array.isArray(waterfall?.tracks) ? waterfall.tracks : []
  const anomList = Array.isArray(anomalies) && anomalies.length > 0
    ? anomalies
    : (Array.isArray(waterfall?.anomalies) ? waterfall.anomalies : [])
  const totalDur = Math.max(1000, Number(waterfall?.totalDurationMs) || 60_000)
  const baseStart = Number(waterfall?.startedAt) || (Date.now() - totalDur)

  const spanColor = (kind) => {
    if (kind === 'error') return 'var(--fl-tone-conflict, #ff3b30)'
    if (kind === 'wait' || kind === 'blocked') return 'var(--fl-tone-blocked, #ff9500)'
    if (kind === 'tool') return 'var(--fl-tone-handoff, #0891b2)'
    return 'var(--fl-tone-working, #007aff)'
  }

  return (
    <div className="fl-wf" data-multi-agent-waterfall="builtin">
      <div className="fl-wfh">
        <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fl-text-3)' }}>
          {loading ? '正在加载跨代理轨迹…' : `${tracks.length} 条并发轨迹 · ${anomList.length} 项异常`}
        </span>
        {typeof onExportOtel === 'function' && (
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" data-export-otel="true" onClick={onExportOtel}>
            <IconDownload size={11} />
            <span>导出 OTel JSON</span>
          </button>
        )}
      </div>

      {anomList.length > 0 && (
        <div className="fl-wfa">
          {anomList.slice(0, 6).map((a, idx) => (
            <button
              key={a.id || `wfa-${idx}`}
              type="button"
              className="dsh-fleet-queue-action"
              onClick={() => a.paneId && onOpenNativeChat?.(a.paneId)}
              title={a.detail || a.title}
            >
              <span>{ANOMALY_LABELS[a.kind] || a.title || a.kind}</span>
              {a.paneId && <span> · 打开原生对话</span>}
            </button>
          ))}
        </div>
      )}

      {tracks.length === 0 ? (
        <div className="dsh-fleet-session-empty">当前筛选范围内暂无活跃代理轨迹</div>
      ) : (
        <div className="fl-wft">
          {tracks.slice(0, compact ? 8 : 20).map((track) => {
            const isChild = Boolean(track.parentSessionId)
            const meta = engineMetaFor(track.runtime || 'herdr')
            const spans = Array.isArray(track.spans) ? track.spans : []
            return (
              <div key={track.id || track.paneId} className="fl-wfr" style={{ paddingLeft: isChild ? 16 : 0 }}>
                <button
                  type="button"
                  className="fl-wfl"
                  onClick={() => onOpenNativeChat?.(track.paneId || track.sessionId)}
                  title={`点击打开 ${track.label} 原生对话`}
                >
                  <span className={'dsh-fleet-session-dot dsh-fleet-session-dot--' + (track.status || 'idle')} />
                  <span className="dsh-fleet-pill" style={{ fontSize: 9.5, padding: '0 4px' }}>{meta.shortLabel}</span>
                  <span className="fl-wfn">{track.label || track.paneId}</span>
                </button>
                <div className="fl-wfb">
                  {spans.map((sp, sIdx) => {
                    const leftPct = Math.max(0, Math.min(96, (((Number(sp.startedAt) || baseStart) - baseStart) / totalDur) * 100))
                    const widthPct = Math.max(3, Math.min(100 - leftPct, ((Number(sp.durationMs) || 2000) / totalDur) * 100))
                    return (
                      <span
                        key={sp.id || sIdx}
                        className="fl-wfs"
                        title={`${sp.name || sp.kind} · ${formatElapsed(sp.durationMs || 0)}`}
                        style={{
                          left: `${leftPct.toFixed(1)}%`,
                          width: `${widthPct.toFixed(1)}%`,
                          background: spanColor(sp.kind),
                        }}
                      />
                    )
                  })}
                </div>
                <span className="dsh-fleet-num fl-wfd">{formatElapsed(track.durationMs || 0)}</span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function ConnectionHealthCard({ diagnostics = null }) {
  const health = useMemo(() => summarizeConnectionHealth(diagnostics), [diagnostics])
  const items = [
    {
      key: 'streamHub',
      label: 'SSE StreamHub',
      value: `${health.streamHub.activeClients} 活跃`,
      sub: `增量重放 ${health.streamHub.deltaReplays} · 全量 ${health.streamHub.fullResyncs}`,
    },
    {
      key: 'client',
      label: 'Herdr Singleflight',
      value: `${health.client.coalescedHits} 合并命中`,
      sub: `空闲探活 ${health.client.idleProbes}`,
    },
    {
      key: 'sshMux',
      label: 'SSH Mux 复用池',
      value: `${health.sshMux.activeMasters} 主连接`,
      sub: health.sshMux.keepalive === null ? '待连接' : (health.sshMux.keepalive ? 'Keepalive 活跃' : 'Keepalive 关闭'),
    },
    {
      key: 'remoteCache',
      label: '远端 LRU 缓存',
      value: `${health.remoteCache.entries} 条`,
      sub: health.remoteCache.hitRatePct !== null ? `命中率 ${health.remoteCache.hitRatePct}%` : '等待采样',
    },
    {
      key: 'acp',
      label: 'ACP 会话与目录',
      value: `${health.acp.liveSessions} 活跃会话`,
      sub: `Catalog 命中 ${health.acp.catalogHits}`,
    },
  ]

  return (
    <SectionCard
      icon={IconPlug}
      tone="teal"
      title="长连接与缓存健康"
      meta={health.hasData ? 'diagnostics.connections 实时采样' : '等待后端诊断回报'}
    >
      <div className="fl-cg" data-connection-health="card">
        {items.map((it) => (
          <div key={it.key} className="fl-ci">
            <span className="dsh-fl-diag-l">{it.label}</span>
            <strong className="dsh-fl-diag-v dsh-fleet-num">{it.value}</strong>
            <span className="dsh-fl-diag-l dsh-fleet-num">{it.sub}</span>
          </div>
        ))}
      </div>
    </SectionCard>
  )
}

function SessionStatusTable({ lanes, now, onSelectPane }) {
  return (
    <div className="dsh-fleet-session-table" role="table" aria-label="会话状态">
      <div className="dsh-fleet-session-table-head" role="row">
        <span role="columnheader">会话</span><span role="columnheader">工作区</span><span role="columnheader">状态</span><span role="columnheader">持续</span>
      </div>
      <div className="dsh-fleet-session-table-body">
        {lanes.length === 0 ? <div className="dsh-fleet-session-empty">暂无会话</div> : lanes.slice(0, 40).map(({ pane, status }) => {
          const label = STATUS_LABELS[status] || status
          const workspace = pane.workspaceLabel || pane.workspaceName || pane.projectName || paneMachineKey(pane) || '—'
          return (
            <button type="button" role="row" className="dsh-fleet-session-row" key={pane.id} onClick={() => onSelectPane?.(pane.id)}>
              <span className="dsh-fleet-session-name" title={paneDisplayTitle(pane)}><AgentGlyph kind={pane.agent?.kind} isBot={isBotPane(pane)} isRemote={isRemotePane(pane)} size={13} /><span>{paneDisplayTitle(pane)}</span></span>
              <span className="dsh-fleet-session-workspace" title={workspace}>{workspace}</span>
              <span className="dsh-fleet-session-status"><span className={'dsh-fleet-session-dot dsh-fleet-session-dot--' + status} />{label}</span>
              <span className="dsh-fleet-session-duration dsh-fleet-num">{formatElapsed(Math.max(0, now - (pane.stateSince ?? now)))}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function RuntimeDiagnosticsStrip({
  summary,
  busy = false,
  notice = null,
  onClearCache = null,
  onRefreshDiagnostics = null,
}) {
  const stats = [
    {
      key: 'hitRate',
      icon: IconCacheHit,
      tone: 'emerald',
      label: 'L1 缓存命中率',
      value: summary.hitRatePct !== null ? `${summary.hitRatePct.toFixed(1)}%` : '—',
    },
    {
      key: 'savedSpawns',
      icon: IconBolt,
      tone: 'blue',
      label: '节省子进程',
      value: `${summary.savedSpawns} 次`,
    },
    {
      key: 'memoryRss',
      icon: IconMemory,
      tone: 'slate',
      label: '内存 RSS',
      value: summary.memoryRssMb !== null ? `${summary.memoryRssMb.toFixed(1)} MB` : '—',
    },
    {
      key: 'bulkheadSlots',
      icon: IconQueue,
      tone: summary.openCircuitsCount > 0 ? 'coral' : 'amber',
      label: '活跃舱壁槽位',
      value: summary.capacitySlots > 0
        ? `${summary.activeSlots} / ${summary.capacitySlots}`
        : `${summary.activeSlots} 活跃`,
    },
  ]

  return (
    <section
      className="dsh-fl-diag"
      data-runtime-diagnostics="strip"
      aria-label="运行时诊断与缓存控制"
    >
      <div className="dsh-fl-diag-m">
        {stats.map((st) => (
          <div key={st.key} className="dsh-fl-diag-s">
            <IconTile icon={st.icon} tone={st.tone} size={24} />
            <div className="dsh-fl-diag-c">
              <span className="dsh-fl-diag-l">{st.label}</span>
              <strong className="dsh-fl-diag-v dsh-fleet-num">{st.value}</strong>
            </div>
          </div>
        ))}
      </div>
      <div className="dsh-fl-diag-a">
        {notice && (
          <span className="dsh-fleet-pill" role="status">{notice}</span>
        )}
        <button
          type="button"
          className="dsh-fleet-btn dsh-fleet-btn--sm"
          disabled={busy}
          onClick={onRefreshDiagnostics}
        >
          <IconRefresh size={12} />
          <span>刷新诊断</span>
        </button>
        <button
          type="button"
          className="dsh-fleet-btn dsh-fleet-btn--sm"
          disabled={busy}
          onClick={onClearCache}
        >
          <IconTrash size={12} />
          <span>清空缓存</span>
        </button>
      </div>
    </section>
  )
}

export function MonitorView({
  state,
  telemetry = null,
  diagnostics = null,
  conflicts = null,
  machines: externalMachines = [],
  now = Date.now(),
  seen = {},
  transport = null,
  baseUrl = '',
  perspective = undefined,
  onPerspectiveChange = null,
  onClearCache = null,
  onRefreshDiagnostics = null,
  onSelectPane,
  onOpenNativeChat = null,
  onInspectPane = null,
  onPinPane,
  onPinRight,
  onOpenTerminal,
  onOpenDiff = null,
  onOpenFile = null,
  onRenamePane = null,
  onAct = null,
  onRespondAcpPermission = null,
  onRefreshTelemetry,
  section: sectionProp = undefined,
  initialSection = 'overview',
  initialDeliveryMode = 'waterfall',
  WaterfallComponent = null,
}) {
  const controlledRaw = perspective !== undefined ? perspective : sectionProp
  const [internalPerspective, setInternalPerspective] = useState(() =>
    normalizeMonitorPerspective(controlledRaw ?? initialSection),
  )
  const activePerspective = controlledRaw !== undefined
    ? normalizeMonitorPerspective(controlledRaw)
    : internalPerspective

  const handleSelectPerspective = useCallback(
    (nextKey) => {
      const normalized = normalizeMonitorPerspective(nextKey)
      if (controlledRaw === undefined) setInternalPerspective(normalized)
      onPerspectiveChange?.(normalized)
    },
    [controlledRaw, onPerspectiveChange],
  )

  const [heroMode, setHeroMode] = useState('matrix') // 'matrix' | 'donut'
  const [deliveryMode, setDeliveryMode] = useState(() => (initialDeliveryMode === 'timetravel' ? 'timetravel' : 'waterfall'))
  const [engineFilter, setEngineFilter] = useState('all') // 'all' | 'dsh' | 'acp' | 'herdr' | 'remote' | 'bot'
  const [eventFilter, setEventFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState(null)
  const [machineFilter, setMachineFilter] = useState(null)
  const [radarPaneId, setRadarPaneId] = useState(null)
  const [tracePaneId, setTracePaneId] = useState(ALL_TRACE_PANES)
  const [inspectedPaneId, setInspectedPaneId] = useState(null)
  const [selectedProject, setSelectedProject] = useState(null)
  const [localDiagnostics, setLocalDiagnostics] = useState(null)
  const [waterfallData, setWaterfallData] = useState(null)
  const [waterfallLoading, setWaterfallLoading] = useState(false)
  const [diagBusy, setDiagBusy] = useState(false)
  const [diagNotice, setDiagNotice] = useState(null)
  const [inboxOpen, setInboxOpen] = useState(false)

  const openNativeChat = useCallback((paneOrId) => {
    if (!paneOrId) return
    if (typeof onOpenNativeChat === 'function') onOpenNativeChat(paneOrId)
    else onSelectPane?.(typeof paneOrId === 'string' ? paneOrId : paneOrId.id)
  }, [onOpenNativeChat, onSelectPane])

  const sdkClient = useMemo(() => {
    if (!transport && !baseUrl) return null
    try {
      return createFleetApiClient({
        adapter: transport && typeof transport === 'object' ? transport : new HttpAdapter({ baseUrl }),
      })
    } catch {
      return null
    }
  }, [transport, baseUrl])

  const filteredAllPanes = useMemo(
    () => filterPanesByEngine(Array.isArray(state?.panes) ? state.panes : [], engineFilter),
    [state?.panes, engineFilter],
  )

  const monitorScopeRef = useRef(null)
  const planetary = engineFilter === 'all' && state?.planetaryState
    ? state.planetaryState
    : derivePlanets({ ...state, panes: filteredAllPanes })
  const planetaryProjects = Array.isArray(planetary?.projects)
    ? planetary.projects
    : Array.isArray(state?.projects) ? state.projects : []
  if (!monitorScopeRef.current) monitorScopeRef.current = new MonitorScope({ projects: planetaryProjects, telemetry })
  useEffect(() => { monitorScopeRef.current?.update({ projects: planetaryProjects, telemetry }) }, [planetaryProjects, telemetry])

  useEffect(() => {
    if (typeof transport?.getTrajectoryWaterfall !== 'function') {
      setWaterfallData(null)
      return undefined
    }
    let cancelled = false
    setWaterfallLoading(true)
    Promise.resolve(transport.getTrajectoryWaterfall())
      .then((res) => {
        if (!cancelled && res && res.ok !== false) {
          setWaterfallData(res.waterfall || res)
        }
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setWaterfallLoading(false) })
    return () => { cancelled = true }
  }, [transport, activePerspective])

  const effectivePin = onPinRight || onPinPane
  const effectiveDiagnostics = diagnostics || localDiagnostics

  const handleRefreshDiagnostics = useCallback(async () => {
    setDiagBusy(true)
    try {
      if (typeof onRefreshDiagnostics === 'function') {
        const res = await onRefreshDiagnostics()
        if (res && typeof res === 'object') setLocalDiagnostics(res)
        setDiagNotice('诊断已刷新')
      } else if (typeof sdkClient?.diagnostics?.getDiagnostics === 'function') {
        const res = await sdkClient.diagnostics.getDiagnostics()
        if (res && typeof res === 'object') setLocalDiagnostics(res)
        setDiagNotice('诊断已刷新')
      } else if (typeof onRefreshTelemetry === 'function') {
        await onRefreshTelemetry()
        setDiagNotice('已同步遥测')
      } else {
        setDiagNotice('诊断接口就绪后自动更新')
      }
    } catch {
      setDiagNotice('刷新诊断失败')
    } finally {
      setDiagBusy(false)
    }
  }, [onRefreshDiagnostics, sdkClient, onRefreshTelemetry])

  const handleClearCache = useCallback(async () => {
    setDiagBusy(true)
    try {
      if (typeof onClearCache === 'function') {
        const res = await onClearCache()
        if (res && typeof res === 'object' && (res.cacheStats || res.schedulerStats)) {
          setLocalDiagnostics((prev) => ({ ...(prev || {}), ...res }))
        }
        setDiagNotice('缓存已清空')
      } else if (typeof sdkClient?.diagnostics?.clearCache === 'function') {
        const res = await sdkClient.diagnostics.clearCache()
        if (res && typeof res === 'object') {
          setLocalDiagnostics((prev) => ({ ...(prev || {}), ...res }))
        }
        setDiagNotice('缓存已清空')
      } else {
        setDiagNotice('缓存清理接口未挂载')
      }
    } catch {
      setDiagNotice('清空缓存失败')
    } finally {
      setDiagBusy(false)
    }
  }, [onClearCache, sdkClient])

  useEffect(() => {
    if (activePerspective !== 'perf') return undefined
    if (diagnostics || localDiagnostics || telemetry?.cacheStats) return undefined
    if (typeof sdkClient?.diagnostics?.getDiagnostics !== 'function') return undefined
    let cancelled = false
    Promise.resolve(sdkClient.diagnostics.getDiagnostics())
      .then((res) => {
        if (!cancelled && res && typeof res === 'object') setLocalDiagnostics(res)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [activePerspective, diagnostics, localDiagnostics, telemetry?.cacheStats, sdkClient])

  const model = useMemo(() => {
    const panes = filteredAllPanes
    const scopedState = engineFilter === 'all' ? state : { ...state, panes }
    const agentPanes = sortByAttention(
      panes.filter((p) => p && p.agent !== null),
      { now, seen },
    )
    const paneById = new Map(panes.filter(Boolean).map((p) => [p.id, p]))
    const fallback = buildFallbackTelemetry(scopedState, now, seen)
    const isLiveTelemetry = Boolean(telemetry && typeof telemetry === 'object')
    const windowMs = finite(telemetry?.windowMs) && telemetry.windowMs > 0
      ? telemetry.windowMs
      : WINDOW_MS_DEFAULT

    const rawKpis = telemetry?.kpis || {}
    const preferLivePaneCounts = engineFilter !== 'all' || (
      agentPanes.length > 0
      && (!finite(rawKpis.agents) || rawKpis.agents !== agentPanes.length)
    )

    const statusCounts = !preferLivePaneCounts && telemetry?.statusCounts && typeof telemetry.statusCounts === 'object'
      ? {
          working: finite(telemetry.statusCounts.working) ? telemetry.statusCounts.working : fallback.statusCounts.working,
          blocked: finite(telemetry.statusCounts.blocked) ? telemetry.statusCounts.blocked : fallback.statusCounts.blocked,
          done: finite(telemetry.statusCounts.done) ? telemetry.statusCounts.done : fallback.statusCounts.done,
          stalled: finite(telemetry.statusCounts.stalled) ? telemetry.statusCounts.stalled : fallback.statusCounts.stalled,
          idle: finite(telemetry.statusCounts.idle) ? telemetry.statusCounts.idle : fallback.statusCounts.idle,
          offline: finite(telemetry.statusCounts.offline) ? telemetry.statusCounts.offline : fallback.statusCounts.offline,
        }
      : fallback.statusCounts

    const kpis = preferLivePaneCounts
      ? {
          ...fallback.kpis,
          longestBlockedMs: Math.max(
            fallback.kpis.longestBlockedMs,
            finite(rawKpis.longestBlockedMs) ? rawKpis.longestBlockedMs : 0,
          ),
        }
      : {
          agents: finite(rawKpis.agents) ? rawKpis.agents : fallback.kpis.agents,
          working: finite(rawKpis.working)
            ? Math.max(rawKpis.working, statusCounts.working)
            : fallback.kpis.working,
          workingActive: finite(rawKpis.workingActive) ? rawKpis.workingActive : statusCounts.working,
          blocked: finite(rawKpis.blocked) ? rawKpis.blocked : fallback.kpis.blocked,
          done: finite(rawKpis.done) ? rawKpis.done : fallback.kpis.done,
          idle: finite(rawKpis.idle) ? rawKpis.idle : statusCounts.idle,
          stalled: finite(rawKpis.stalled) ? rawKpis.stalled : statusCounts.stalled,
          localAgents: finite(rawKpis.localAgents) ? rawKpis.localAgents : fallback.kpis.localAgents,
          remoteAgents: finite(rawKpis.remoteAgents) ? rawKpis.remoteAgents : fallback.kpis.remoteAgents,
          localWorking: finite(rawKpis.localWorking) ? rawKpis.localWorking : fallback.kpis.localWorking,
          remoteWorking: finite(rawKpis.remoteWorking) ? rawKpis.remoteWorking : fallback.kpis.remoteWorking,
          longestBlockedMs: finite(rawKpis.longestBlockedMs)
            ? rawKpis.longestBlockedMs
            : fallback.kpis.longestBlockedMs,
        }

    const rawSeries = telemetry?.series || telemetry?.timeline || telemetry?.sparkline
    const series = normalizeSeries(rawSeries, agentPanes, now, windowMs)

    const machines = Array.isArray(telemetry?.machines) && telemetry.machines.length > 0
      ? telemetry.machines
      : Array.isArray(externalMachines) && externalMachines.length > 0
        ? externalMachines
        : fallback.machines

    const allRawLeaders = Array.isArray(telemetry?.usageLeaders) && telemetry.usageLeaders.length > 0
      ? telemetry.usageLeaders.map((item) => {
          const pane = paneById.get(item.paneId || item.id)
          return {
            ...item,
            sessionTitle: item.sessionTitle || pane?.sessionTitle || null,
            label: (pane ? paneDisplayTitle(pane) : null) || item.sessionTitle || item.label || item.title || item.paneId,
            kind: item.agentKind || item.kind || pane?.agent?.kind || null,
            isBot: item.isBot ?? (pane ? isBotPane(pane) : false),
            isRemote: item.isRemote ?? (pane ? isRemotePane(pane) : false),
            machine: item.machine || (pane ? paneMachineKey(pane) : 'local'),
            _pane: pane || null,
          }
        })
      : fallback.usageLeaders

    const rawLeaders = engineFilter === 'all'
      ? allRawLeaders
      : allRawLeaders.filter((item) => {
          const pane = item._pane || paneById.get(item.paneId || item.id)
          if (pane) return matchesEngineFilter(pane, engineFilter)
          if (engineFilter === 'remote') return Boolean(item.isRemote)
          if (engineFilter === 'bot') return Boolean(item.isBot)
          const rt = String(item.runtime || '').toLowerCase()
          if (engineFilter === 'dsh') return rt === 'dsh-native' || rt === 'dsh-subagent' || String(item.paneId || '').startsWith('dsh:')
          if (engineFilter === 'acp') return rt === 'acp' || rt === 'acp-subagent' || String(item.paneId || '').startsWith('acp:')
          return engineFilter === 'herdr'
        })

    let totalTokens = 0
    let totalOutputTokens = 0
    let totalCostUsd = 0
    let cacheReadSum = 0
    let cacheDenomSum = 0
    let tokPerSecSum = 0
    let hasTokPerSec = false

    for (const item of rawLeaders) {
      const u = item?.usage || item
      if (!u || typeof u !== 'object') continue
      const cr = finite(u.cacheReadTokens) ? Math.max(0, u.cacheReadTokens) : 0
      const uc = finite(u.uncachedInputTokens) ? Math.max(0, u.uncachedInputTokens) : 0
      const cw = finite(u.cacheWriteTokens) ? Math.max(0, u.cacheWriteTokens) : 0
      const out = finite(u.outputTokens) ? Math.max(0, u.outputTokens) : 0
      const tot = finite(u.totalTokens) ? Math.max(cr + uc + cw + out, u.totalTokens) : cr + uc + cw + out
      totalTokens += tot
      totalOutputTokens += out
      cacheReadSum += cr
      cacheDenomSum += cr + uc + cw
      if (finite(item.costUsd) && item.costUsd > 0) totalCostUsd += item.costUsd
    }

    // Backfill token / cache / cost KPIs from `telemetry.byEngine` when `usageLeaders` is omitted
    // (e.g. `section=overview`, `section=perf`, `section=delivery` omit heavy leader rows to save payload).
    const byEngine = telemetry?.byEngine && typeof telemetry.byEngine === 'object' ? telemetry.byEngine : null
    let engineSessionTotal = 0
    let engineTtftP50Ms = null
    if (byEngine) {
      const buckets = engineFilter === 'all'
        ? Object.values(byEngine).filter((b) => b && typeof b === 'object')
        : (byEngine[engineFilter] && typeof byEngine[engineFilter] === 'object' ? [byEngine[engineFilter]] : [])
      let engTokens = 0
      let engCacheRead = 0
      let engCost = 0
      for (const b of buckets) {
        if (finite(b.tokens) && b.tokens > 0) engTokens += b.tokens
        if (finite(b.cacheReadTokens) && b.cacheReadTokens > 0) engCacheRead += b.cacheReadTokens
        if (finite(b.costUsd) && b.costUsd > 0) engCost += b.costUsd
        if (finite(b.total) && b.total > 0) engineSessionTotal += b.total
        if (engineTtftP50Ms === null && finite(b.ttftP50Ms) && b.ttftP50Ms > 0) engineTtftP50Ms = b.ttftP50Ms
      }
      if (totalTokens === 0 && engTokens > 0) {
        totalTokens = engTokens
        cacheReadSum = Math.min(engCacheRead, engTokens)
        cacheDenomSum = engTokens
      }
      if (totalCostUsd === 0 && engCost > 0) {
        totalCostUsd = engCost
      }
    }

    for (const p of agentPanes) {
      const tps = p?.metrics?.activity?.decodeTokPerSec
      if (finite(tps) && tps > 0) {
        tokPerSecSum += tps
        hasTokPerSec = true
      }
    }

    const cacheHitPct = cacheDenomSum > 0 ? Math.min(100, Math.round((cacheReadSum / cacheDenomSum) * 100)) : null
    const usageSessionCount = rawLeaders.length > 0 ? rawLeaders.length : engineSessionTotal
    const estimatedTokPerSec = hasTokPerSec
      ? Math.round(tokPerSecSum)
      : totalOutputTokens > 0
        ? Math.max(1, Math.round(totalOutputTokens / Math.max(60, windowMs / 1000)))
        : 0

    const botCount = agentPanes.filter(isBotPane).length
    const remoteCount = agentPanes.filter(isRemotePane).length
    const laneMap = extractLaneSegmentsMap(telemetry)

    const lanes = agentPanes.map((pane) => ({
      pane,
      status: effectiveStatus(pane, now),
      machine: paneMachineKey(pane),
      segments: normalizeSegments(laneMap.get(pane.id), pane, now, windowMs),
    }))

    const events = normalizeEvents(telemetry?.events, agentPanes, paneById, now)

    const rawRadar = telemetry?.radarSeries || null
    const radarSeries = rawRadar && Array.isArray(rawRadar.agents)
      ? {
          ...rawRadar,
          axes: Array.isArray(rawRadar.axes)
            ? rawRadar.axes.map((ax, idx) => (idx === 3 ? '完成度' : ax))
            : undefined,
          agents: rawRadar.agents.map((a) => {
            const p = paneById.get(a.paneId)
            return { ...a, label: p ? paneDisplayTitle(p) : (a.sessionTitle || a.label || a.paneId) }
          }),
        }
      : null

    const rawCtxMatrix = Array.isArray(telemetry?.contextMatrix) ? telemetry.contextMatrix : null
    const contextMatrix = rawCtxMatrix
      ? rawCtxMatrix.map((c) => {
          const p = paneById.get(c.paneId)
          return {
            ...c,
            sessionTitle: c.sessionTitle || (p ? paneDisplayTitle(p) : c.label),
            label: p ? paneDisplayTitle(p) : (c.sessionTitle || c.label || c.paneId),
          }
        })
      : null

    const heatmap24h = Array.isArray(telemetry?.heatmap24h) && telemetry.heatmap24h.length > 0
      ? telemetry.heatmap24h
      : fallback.heatmap24h

    const diagSummary = summarizeDiagnostics(effectiveDiagnostics, telemetry)

    // Percentile latency series (live telemetry preferred; single-point fallback only when real samples exist)
    const latencySeries = telemetry?.latencySeries || (
      telemetry?.latencyStats && finite(telemetry.latencyStats.p50Ms) && (telemetry.latencyStats.sampleCount ?? 0) > 0
        ? [{
            at: now,
            label: '当前',
            p50Ms: telemetry.latencyStats.p50Ms,
            p90Ms: telemetry.latencyStats.p90Ms ?? telemetry.latencyStats.p50Ms,
            p99Ms: telemetry.latencyStats.p99Ms ?? telemetry.latencyStats.p90Ms ?? telemetry.latencyStats.p50Ms,
            concurrency: kpis.working,
          }]
        : null
    )
    const latencySloMs = telemetry?.latencySeries?.sloMs ?? telemetry?.sloMs ?? 2000

    const providerBenchmark = telemetry?.providerBenchmark || buildFallbackProviderBenchmark(agentPanes)
    const codeChurn = telemetry?.codeChurn || buildFallbackCodeChurn(agentPanes)
    const reliabilityFunnel = telemetry?.reliabilityFunnel
      || buildFallbackReliabilityFunnel(agentPanes, events, statusCounts, telemetry?.toolMix || null)

    return {
      isLiveTelemetry,
      windowMs,
      windowStart: now - windowMs,
      agentPanes,
      paneById,
      kpis,
      statusCounts,
      series,
      machines,
      usageLeaders: rawLeaders,
      totalTokens,
      totalOutputTokens,
      totalCostUsd,
      usageSessionCount,
      engineTtftP50Ms,
      cacheReadSum,
      cacheHitPct,
      estimatedTokPerSec,
      hasTokPerSec,
      botCount,
      remoteCount,
      lanes,
      events,
      heatmap24h,
      sankeyFlows: telemetry?.sankeyFlows || null,
      radarSeries,
      toolMix: telemetry?.toolMix || null,
      latencyStats: telemetry?.latencyStats || null,
      latencySeries,
      latencySloMs,
      costWaterfall: telemetry?.costWaterfall || null,
      providerBenchmark,
      codeChurn,
      traceSpans: telemetry?.traceSpans || null,
      reliabilityFunnel,
      contextMatrix,
      diagSummary,
    }
  }, [state, filteredAllPanes, engineFilter, telemetry, effectiveDiagnostics, externalMachines, now, seen])

  const effectiveWaterfall = useMemo(() => {
    if (waterfallData && Array.isArray(waterfallData.tracks) && waterfallData.tracks.length > 0) {
      if (engineFilter === 'all') return waterfallData
      const allowedIds = new Set(model.agentPanes.map((p) => p.id))
      const tracks = waterfallData.tracks.filter((t) => !t.paneId || allowedIds.has(t.paneId))
      return { ...waterfallData, tracks }
    }
    return buildFallbackWaterfall(model.agentPanes, now)
  }, [waterfallData, engineFilter, model.agentPanes, now])

  const effectiveAnomalies = useMemo(() => {
    if (Array.isArray(effectiveWaterfall?.anomalies) && effectiveWaterfall.anomalies.length > 0) {
      return effectiveWaterfall.anomalies
    }
    return Array.isArray(telemetry?.anomalies) ? telemetry.anomalies : []
  }, [effectiveWaterfall, telemetry])

  const inboxSummary = useMemo(
    () => deriveFallbackUnifiedInbox({
      panes: model.agentPanes,
      anomalies: effectiveAnomalies,
      conflicts,
      now,
    }),
    [model.agentPanes, effectiveAnomalies, conflicts, now],
  )

  const handleExportOtel = useCallback(async () => {
    let payload = null
    if (typeof transport?.exportOtelTrace === 'function') {
      try {
        const res = await transport.exportOtelTrace()
        payload = res?.trace || res
      } catch { /* fallback below */ }
    }
    if (!payload) {
      payload = {
        resourceSpans: [{
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'dsh-fleet' } }] },
          scopeSpans: [{
            scope: { name: 'dsh-fleet', version: '19.0.0' },
            spans: (effectiveWaterfall?.tracks || []).flatMap((t) => (t.spans || []).map((sp) => ({
              spanId: String(sp.id || t.id),
              name: String(sp.name || sp.kind || 'agent.span'),
              startTimeUnixNano: String(Math.max(0, Math.round((sp.startedAt || now) * 1e6))),
              endTimeUnixNano: String(Math.max(0, Math.round((sp.endedAt || now) * 1e6))),
              attributes: [
                { key: 'dsh.session.id', value: { stringValue: String(t.sessionId || t.paneId || '') } },
                { key: 'dsh.runtime', value: { stringValue: String(t.runtime || 'herdr') } },
              ],
            }))),
          }],
        }],
      }
    }
    const json = JSON.stringify(payload, null, 2)
    try {
      await globalThis.navigator?.clipboard?.writeText?.(json)
      setDiagNotice('已复制 OTel JSON')
    } catch {
      setDiagNotice('已生成 OTel JSON')
    }
  }, [transport, effectiveWaterfall, now])

  const handleWaterfallCheckpoint = useCallback(async (track) => {
    if (!track || typeof transport?.createCheckpoint !== 'function') return
    const pane = track.paneId ? model.paneById.get(track.paneId) : null
    try {
      const res = await transport.createCheckpoint({
        sessionId: track.sessionId || track.paneId || track.id,
        paneId: track.paneId || track.id,
        cwd: pane?.cwd || track.cwd || '',
        step: Array.isArray(track.spans) ? track.spans.length : 0,
      })
      if (res && res.ok !== false) setDiagNotice('已创建 Git 快照')
    } catch { /* ignore */ }
  }, [transport, model.paneById])

  const handleWaterfallFork = useCallback(async (track) => {
    if (!track || typeof transport?.forkSessionAtStep !== 'function') return
    try {
      const res = await transport.forkSessionAtStep({
        sessionId: track.sessionId || track.paneId || track.id,
        boundarySeq: Array.isArray(track.spans) ? track.spans.length : 0,
        label: track.label || undefined,
      })
      const childId = res?.childSessionId || res?.sessionId
      if (res && res.ok !== false && childId) openNativeChat(childId)
    } catch { /* ignore */ }
  }, [transport, openNativeChat])

  const handleInspectPane = useCallback(
    (paneOrId) => {
      if (!paneOrId) return
      const pane = typeof paneOrId === 'string' ? model.paneById.get(paneOrId) : paneOrId
      if (!pane) return
      if (typeof onInspectPane === 'function') {
        onInspectPane(pane)
      } else {
        setInspectedPaneId((cur) => (cur === pane.id ? null : pane.id))
      }
    },
    [model.paneById, onInspectPane],
  )

  const handleSelectProject = useCallback((project) => {
    if (!project) return
    monitorScopeRef.current?.selectProject(project.id)
    setSelectedProject((cur) => (cur?.id === project.id ? null : project))
  }, [])

  const inspectedPane = inspectedPaneId ? (model.paneById.get(inspectedPaneId) ?? null) : null

  const filteredLanes = useMemo(
    () =>
      model.lanes.filter((lane) => {
        if (statusFilter === 'working') {
          if (lane.status !== 'working' && lane.pane?.status !== 'working') return false
        } else if (statusFilter && lane.status !== statusFilter) {
          return false
        }
        if (machineFilter && lane.machine !== machineFilter) return false
        return true
      }),
    [model.lanes, statusFilter, machineFilter],
  )

  const filteredUsageLeaders = useMemo(() => {
    if (!machineFilter) return model.usageLeaders
    return model.usageLeaders.filter((item) => {
      const m = item.machine || paneMachineKey(model.paneById.get(item.paneId))
      return m === machineFilter
    })
  }, [model.usageLeaders, model.paneById, machineFilter])

  const filteredEvents = useMemo(
    () =>
      model.events.filter((ev) => {
        if (eventFilter !== 'all' && eventCategory(ev) !== eventFilter) return false
        if (machineFilter && ev.paneId) {
          const pane = model.paneById.get(ev.paneId)
          if (pane && paneMachineKey(pane) !== machineFilter) return false
        }
        if (statusFilter && ev.paneId) {
          const pane = model.paneById.get(ev.paneId)
          if (pane && effectiveStatus(pane, now) !== statusFilter) return false
        }
        return true
      }),
    [model.events, model.paneById, eventFilter, machineFilter, statusFilter, now],
  )

  const tracePaneOptions = useMemo(() => {
    const opts = [{ value: ALL_TRACE_PANES, label: '全部活跃会话' }]
    for (const p of model.agentPanes) {
      opts.push({ value: p.id, label: paneDisplayTitle(p) })
    }
    return opts
  }, [model.agentPanes])

  const scopedTraceSpans = useMemo(
    () => filterTraceSpansByPane(model.traceSpans, tracePaneId),
    [model.traceSpans, tracePaneId],
  )

  const activeSpark = useMemo(() => model.series.map((s) => s.working + s.blocked), [model.series])
  const workingSpark = useMemo(() => model.series.map((s) => s.working), [model.series])
  const tokenHourSpark = useMemo(
    () => model.heatmap24h.slice(-12).map((h) => Math.round((h.tokens || 0) / 1000)),
    [model.heatmap24h],
  )
  const cacheSpark = useMemo(() => {
    const vals = filteredUsageLeaders
      .map((u) => u?.usage?.cacheHitPercent ?? u?.cacheHitPercent)
      .filter(finite)
    if (vals.length >= 2) return vals
    const base = model.cacheHitPct ?? model.diagSummary.hitRatePct ?? 0
    return [base, base, base]
  }, [filteredUsageLeaders, model.cacheHitPct, model.diagSummary.hitRatePct])

  const connectedHosts = useMemo(
    () => model.machines.filter((m) => m && m.status !== 'offline' && m.status !== 'error').length,
    [model.machines],
  )

  const effectiveCacheHitPct = model.cacheHitPct !== null
    ? model.cacheHitPct
    : model.diagSummary.hitRatePct !== null
      ? Math.round(model.diagSummary.hitRatePct)
      : null

  const hasFilters = Boolean(statusFilter || machineFilter)

  return (
    <div
      className="dsh-fleet-monitor-scroll dsh-fleet-monitor dsh-fleet-monitor--v13"
      data-fleet-view="monitor"
      data-monitor-perspective={activePerspective}
      data-monitor-section={activePerspective}
    >
      {/* macOS Sequoia Mission Control Top Bar */}
      <header className="dsh-fleet-monitor-head">
        <div className="dsh-fleet-monitor-head-left">
          <IconTile icon={IconGauge} tone="blue" size={26} />
          <div className="dsh-fleet-monitor-title-wrap">
            <div className="dsh-fleet-monitor-title-row">
              <strong className="dsh-fleet-monitor-title">监控概览</strong>
              <span className="dsh-fleet-pill">
                {model.isLiveTelemetry ? '实时遥测' : '状态推演'}
              </span>
              {model.kpis.stalled > 0 && (
                <button
                  type="button"
                  className="dsh-fleet-pill dsh-fleet-num"
                  style={{ color: CHART_COLORS.stalled, cursor: 'pointer' }}
                  onClick={() => setStatusFilter((cur) => (cur === 'stalled' ? null : 'stalled'))}
                >
                  停滞 {model.kpis.stalled}
                </button>
              )}
            </div>
            <span className="dsh-fleet-monitor-subtitle dsh-fleet-num">
              最近 {Math.round(model.windowMs / 60_000)} 分钟 · {model.machines.length} 台主机
              {model.botCount > 0 ? ` · Bot ${model.botCount}` : ''}
              {model.remoteCount > 0 ? ` · 远程 ${model.remoteCount}` : ''}
            </span>
          </div>

          {statusFilter && (
            <button
              type="button"
              className="dsh-fleet-monitor-filter-chip"
              onClick={() => setStatusFilter(null)}
            >
              <span>状态：{STATUS_LABELS[statusFilter] || statusFilter}</span>
              <IconClose size={11} />
            </button>
          )}
          {machineFilter && (
            <button
              type="button"
              className="dsh-fleet-monitor-filter-chip"
              onClick={() => setMachineFilter(null)}
            >
              <IconServer size={11} />
              <span>主机：{machineFilter === 'local' ? '本机' : machineFilter}</span>
              <IconClose size={11} />
            </button>
          )}
        </div>

        <div className="dsh-fleet-monitor-head-right">
          <nav
            className="dsh-fleet-mac-segmented dsh-fleet-monitor-sections"
            role="tablist"
            aria-label="监控分析视角"
          >
            {MONITOR_PERSPECTIVES.map((tab) => {
              const active = activePerspective === tab.key
              const TabIcon = tab.icon
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-monitor-tab={tab.key}
                  className={`dsh-fleet-mac-seg-btn ${active ? 'dsh-fleet-mac-seg-btn--active' : ''}`}
                  onClick={() => handleSelectPerspective(tab.key)}
                >
                  {TabIcon && <TabIcon size={12} />}
                  <span>{tab.label}</span>
                </button>
              )
            })}
          </nav>

          <button
            type="button"
            data-monitor-open-inbox="true"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            onClick={() => setInboxOpen(true)}
            title="打开全局统一审批与护栏中心"
          >
            <IconShield size={12} />
            <span>统一收件箱 & 护栏</span>
            {inboxSummary.counts.total > 0 && (
              <span className="dsh-fleet-num" data-monitor-inbox-badge="true">
                ({inboxSummary.counts.total})
              </span>
            )}
            <span className="dsh-fleet-num" data-monitor-budget-pill="true">
              ${Number(inboxSummary.budgetSummary?.dailySpentUsd ?? model.totalCostUsd ?? 0).toFixed(2)}/${Number(inboxSummary.budgetSummary?.dailyBudgetUsd ?? 50).toFixed(0)}
            </span>
          </button>

          {hasFilters && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => {
                setStatusFilter(null)
                setMachineFilter(null)
              }}
            >
              清除筛选
            </button>
          )}
          {onRefreshTelemetry && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={onRefreshTelemetry}
            >
              <IconRefresh size={12} />
              <span>刷新</span>
            </button>
          )}
        </div>
      </header>

      {/* Engine Dimension Filter Pills */}
      <div className="fl-eb" data-engine-filters="bar" role="tablist" aria-label="引擎维度筛选">
        {ENGINE_FILTERS.map((ef) => {
          const active = engineFilter === ef.key
          const count = filterPanesByEngine(
            (Array.isArray(state?.panes) ? state.panes : []).filter((p) => p && p.agent !== null),
            ef.key,
          ).length
          return (
            <button
              key={ef.key}
              type="button"
              role="tab"
              data-engine-filter={ef.key}
              aria-selected={active}
              className={`dsh-fleet-source-pill${active ? ' dsh-fleet-source-pill--active' : ''}`}
              onClick={() => setEngineFilter(ef.key)}
            >
              <span>{ef.label}</span>
              <span className="dsh-fleet-num">{count}</span>
            </button>
          )
        })}
      </div>

      <TelemetryStrip
        model={model}
        onStatusFilter={(next) => setStatusFilter((current) => (current === next ? null : next))}
        onShowFinops={() => handleSelectPerspective('finops')}
        onShowPerf={() => handleSelectPerspective('perf')}
      />

      <AttentionQueue
        panes={model.agentPanes}
        anomalies={effectiveAnomalies}
        conflicts={conflicts}
        now={now}
        onView={handleInspectPane}
        onTakeOver={openNativeChat}
        onApprove={(paneOrId) => {
          const p = typeof paneOrId === 'string' ? model.paneById.get(paneOrId) : paneOrId
          const pid = typeof paneOrId === 'string' ? paneOrId : paneOrId?.id
          if (!pid) return undefined
          if (p && isAcpPane(p) && typeof onRespondAcpPermission === 'function') {
            return onRespondAcpPermission(pid, { decision: 'allow_once' })
          }
          const request = { verb: 'answer', pane: pid, text: 'y', enter: true, expectRevision: p?.revision }
          return typeof onAct === 'function' ? onAct(request) : transport?.act?.(request)
        }}
        onDeny={(paneOrId) => {
          const p = typeof paneOrId === 'string' ? model.paneById.get(paneOrId) : paneOrId
          const pid = typeof paneOrId === 'string' ? paneOrId : paneOrId?.id
          if (!pid) return undefined
          if (p && isAcpPane(p) && typeof onRespondAcpPermission === 'function') {
            return onRespondAcpPermission(pid, { decision: 'reject_once' })
          }
          const request = { verb: 'answer', pane: pid, text: 'n', enter: true, expectRevision: p?.revision }
          return typeof onAct === 'function' ? onAct(request) : transport?.act?.(request)
        }}
        onInterrupt={(paneOrId) => {
          const pid = typeof paneOrId === 'string' ? paneOrId : paneOrId?.id
          if (!pid) return undefined
          const request = { verb: 'interrupt', pane: pid }
          return typeof onAct === 'function' ? onAct(request) : transport?.act?.(request)
        }}
      />

      {/* Perspective 1: 总览 (overview) */}
      {activePerspective === 'overview' && (
        <>
          <section className="dsh-fleet-kpi-grid" aria-label="核心执行 KPI 概览">
            <KpiSparkCard
              icon={IconPulse}
              tone="blue"
              title="活跃 Agent"
              value={model.kpis.working}
              subtitle={
                model.kpis.remoteAgents > 0
                  ? `在线 ${model.kpis.agents}（本机 ${model.kpis.localWorking} · 远程 ${model.kpis.remoteWorking}）· 待审批 ${model.kpis.blocked}`
                  : `在线 ${model.kpis.agents} · 待审批 ${model.kpis.blocked}`
              }
              delta={model.kpis.stalled > 0 ? `停滞 ${model.kpis.stalled}` : `完成 ${model.kpis.done}`}
              values={workingSpark}
              onClick={() => setStatusFilter((cur) => (cur === 'working' ? null : 'working'))}
            />
            <KpiSparkCard
              icon={IconFlame}
              tone="teal"
              title="Token 吞吐"
              value={model.totalTokens > 0 ? formatCompactTokens(model.totalTokens) : '—'}
              subtitle={(() => {
                const count = filteredUsageLeaders.length > 0 ? filteredUsageLeaders.length : (model.usageSessionCount || model.kpis.agents)
                if (model.estimatedTokPerSec > 0) return `${model.estimatedTokPerSec} tok/s · ${count} 会话`
                if (model.totalCostUsd > 0) {
                  const costStr = model.totalCostUsd >= 0.01 ? `$${model.totalCostUsd.toFixed(2)}` : `$${model.totalCostUsd.toFixed(4)}`
                  return `${costStr} · ${count} 会话`
                }
                if (model.engineTtftP50Ms > 0) return `TTFT ${Math.round(model.engineTtftP50Ms)}ms · ${count} 会话`
                return `等待采样 · ${count} 会话`
              })()}
              delta={effectiveCacheHitPct !== null ? `缓存命中 ${effectiveCacheHitPct}%` : 'FinOps'}
              values={tokenHourSpark}
              onClick={() => handleSelectPerspective('finops')}
            />
            <KpiSparkCard
              icon={IconCacheHit}
              tone="emerald"
              title="缓存命中率"
              value={effectiveCacheHitPct !== null ? `${effectiveCacheHitPct}%` : '—'}
              subtitle={model.diagSummary.savedSpawns > 0 ? `L1 节省 ${model.diagSummary.savedSpawns} 次加载` : 'Prompt + L1 缓存'}
              delta={model.diagSummary.hitRatePct !== null ? `L1 ${model.diagSummary.hitRatePct.toFixed(0)}%` : 'Cache'}
              values={cacheSpark}
              onClick={() => handleSelectPerspective('perf')}
            />
            <KpiSparkCard
              icon={IconServer}
              tone="teal"
              title="节点与并发"
              value={`${connectedHosts} / ${model.machines.length}`}
              subtitle={`${model.remoteCount > 0 ? `远程 ${model.remoteCount} · ` : ''}Bot ${model.botCount}`}
              delta={model.diagSummary.capacitySlots > 0 ? `槽位 ${model.diagSummary.activeSlots}/${model.diagSummary.capacitySlots}` : '主机在线'}
              values={activeSpark}
              onClick={() => handleSelectPerspective('perf')}
            />
          </section>

          <section aria-label="活跃项目与 60 分钟活跃趋势" className="dsh-fleet-monitor-grid-hero">
            <SectionCard
              icon={heroMode === 'matrix' ? IconFolderOpen : IconBarChart}
              tone="blue"
              title={heroMode === 'matrix' ? '活跃项目' : '状态分布环'}
              meta={heroMode === 'matrix' ? `${planetaryProjects.length} 个项目 · 单击查看详情` : '点击扇区筛选泳道'}
              actions={
                <div className="dsh-fleet-mac-segmented dsh-fleet-mac-segmented--sm" role="tablist" aria-label="态势总览模式">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={heroMode === 'matrix'}
                    className={`dsh-fleet-mac-seg-btn ${heroMode === 'matrix' ? 'dsh-fleet-mac-seg-btn--active' : ''}`}
                    onClick={() => setHeroMode('matrix')}
                  >
                    <IconLayers size={11} />
                    <span>项目矩阵</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={heroMode === 'donut'}
                    className={`dsh-fleet-mac-seg-btn ${heroMode === 'donut' ? 'dsh-fleet-mac-seg-btn--active' : ''}`}
                    onClick={() => setHeroMode('donut')}
                  >
                    <IconBarChart size={11} />
                    <span>状态分布环</span>
                  </button>
                </div>
              }
            >
              {heroMode === 'matrix' ? (
                <ProjectHealthMatrix
                  projects={planetaryProjects}
                  machineFilter={machineFilter}
                  onSelectProject={handleSelectProject}
                />
              ) : (
                <EChartsStatusDonut
                  statusCounts={model.statusCounts}
                  panes={model.agentPanes}
                  activeStatusFilter={statusFilter}
                  onSelectStatus={setStatusFilter}
                  height={280}
                />
              )}
            </SectionCard>

            <SectionCard
              icon={IconActivity}
              tone="blue"
              title="60 分钟活跃趋势"
              meta={`运行 ${model.kpis.working}${model.kpis.stalled > 0 ? `（停滞 ${model.kpis.stalled}）` : ''} · 待审批 ${model.kpis.blocked} · 完成 ${model.kpis.done}`}
            >
              <EChartsActivityArea series={model.series} height={280} />
            </SectionCard>
          </section>

          <section aria-label="舰队吞吐与完成健康" className="dsh-fleet-monitor-card">
            <FleetVelocityStrip panes={model.agentPanes} telemetry={telemetry || model} now={now} />
          </section>

          <section className="dsh-fleet-monitor-grid-command" aria-label="实时活动与会话状态">
            <SectionCard icon={IconClock} tone="blue" title="60 分钟实时泳道" meta={`${filteredLanes.length} / ${model.lanes.length} 个 Agent`}>
              <FleetSwimlaneChart
                lanes={filteredLanes}
                panes={model.agentPanes}
                windowStart={model.windowStart}
                windowMs={model.windowMs}
                now={now}
                onSelectPane={handleInspectPane}
                onPinPane={effectivePin}
                onOpenTerminal={onOpenTerminal}
              />
            </SectionCard>
            <SectionCard icon={IconLayers} tone="slate" title="会话状态" meta={`${model.agentPanes.length} 个会话`}>
              <SessionStatusTable lanes={filteredLanes} now={now} onSelectPane={handleInspectPane} />
            </SectionCard>
          </section>

          <section data-monitor-waterfall="section" aria-label="跨代理轨迹与异常">
            <SectionCard icon={IconWaterfall} tone="teal" title="跨代理轨迹与异常" meta={`${effectiveWaterfall.tracks.length} 轨迹 · ${effectiveAnomalies.length} 异常`}>
              {WaterfallComponent ? (
                <WaterfallComponent
                  waterfall={effectiveWaterfall}
                  anomalies={effectiveAnomalies}
                  loading={waterfallLoading}
                  onOpenNativeChat={openNativeChat}
                  onExportOtel={handleExportOtel}
                  compact={true}
                />
              ) : (
                <BuiltinMultiAgentWaterfall
                  waterfall={effectiveWaterfall}
                  anomalies={effectiveAnomalies}
                  loading={waterfallLoading}
                  onOpenNativeChat={openNativeChat}
                  onExportOtel={handleExportOtel}
                  compact={true}
                />
              )}
            </SectionCard>
          </section>
        </>
      )}

      {/* Perspective 2: 性能与缓存 (perf) */}
      {activePerspective === 'perf' && (
        <>
          <RuntimeDiagnosticsStrip
            summary={model.diagSummary}
            busy={diagBusy}
            notice={diagNotice}
            onClearCache={handleClearCache}
            onRefreshDiagnostics={handleRefreshDiagnostics}
          />

          <ConnectionHealthCard diagnostics={effectiveDiagnostics} />

          <section aria-label="缓存效率与分位延迟带" className="dsh-fleet-monitor-grid-analysis">
            <SectionCard
              icon={IconCacheHit}
              tone="emerald"
              title="缓存命中与合并"
              meta="L1 · SWR · Singleflight · Miss"
            >
              <EChartsCacheEfficiencyChart cacheStats={model.diagSummary.cacheStats} height={248} />
            </SectionCard>

            <SectionCard
              icon={IconTimer}
              tone="blue"
              title="分位延迟带与并发 (P50 / P90 / P99)"
              meta={`SLO ${model.latencySloMs}ms 基准`}
            >
              <EChartsPercentileBandChart
                latencySeries={model.latencySeries}
                sloMs={model.latencySloMs}
                height={248}
              />
            </SectionCard>
          </section>

          <section aria-label="并发通道与多机负载" className="dsh-fleet-monitor-grid-split">
            <SectionCard
              icon={IconCircuit}
              tone="amber"
              title="并发通道与熔断"
              meta="git-read · git-write · fs-io · probe"
            >
              <EChartsBulkheadSaturation schedulerStats={model.diagSummary.schedulerStats} height={232} />
            </SectionCard>

            <SectionCard
              icon={IconServer}
              tone="slate"
              title="多机健康与节点负载"
              meta={`${model.machines.length} 台主机 · 点击按主机筛选`}
            >
              <MachineLoadChart
                machines={model.machines}
                activeMachineFilter={machineFilter}
                onSelectMachine={setMachineFilter}
              />
            </SectionCard>
          </section>
        </>
      )}

      {/* Perspective 3: 成本与效能 (finops) */}
      {activePerspective === 'finops' && (
        <>
          <section aria-label="FinOps 成本瀑布与多引擎基准" className="dsh-fleet-monitor-grid-analysis">
            <SectionCard
              icon={IconCoins}
              tone="emerald"
              title="FinOps 成本与缓存省费瀑布"
              meta="原始输入 → 缓存减免 → 输出 → 净额"
              actions={<span className="dsh-fl-est" data-finops-estimate="true">估算参考</span>}
            >
              <EChartsCostWaterfall
                costWaterfall={model.costWaterfall}
                usageLeaders={filteredUsageLeaders}
                panes={model.agentPanes}
                height={252}
              />
            </SectionCard>

            <SectionCard
              icon={IconBolt}
              tone="blue"
              title="多引擎效能基准对比"
              meta="Claude · Codex · Gemini · OpenCode · Pi · DSH"
            >
              <EChartsProviderBenchmark providerBenchmark={model.providerBenchmark} height={252} />
            </SectionCard>
          </section>

          <section aria-label="Token 成本桑基图与缓存命中排行" className="dsh-fleet-monitor-grid-weighted">
            <SectionCard
              icon={IconNetwork}
              tone="teal"
              title="Token 成本流向桑基图"
              meta="主机 → Agent → 缓存/输入/输出"
            >
              <EChartsTokenSankey
                sankeyFlows={model.sankeyFlows}
                panes={model.agentPanes}
                usageLeaders={filteredUsageLeaders}
                height={252}
                onSelectNode={(node) => {
                  if (node.col === 0 && node.key) {
                    setMachineFilter((cur) => (cur === node.key ? null : node.key))
                  }
                }}
              />
            </SectionCard>

            <SectionCard
              icon={IconFlame}
              tone="teal"
              title="Token 消耗与缓存命中排行"
              meta={`${filteredUsageLeaders.length} 个会话 · 点击查看详情`}
            >
              <EChartsTokenCacheBar
                usageLeaders={filteredUsageLeaders}
                onSelectPane={handleInspectPane}
                height={252}
              />
            </SectionCard>
          </section>

          <section aria-label="上下文水位矩阵与工具调用分布" className="dsh-fleet-monitor-grid-split">
            <SectionCard
              icon={IconLayers}
              tone="amber"
              title="上下文水位气泡矩阵"
              meta="轮次 × 上下文% · 80% 预警线"
            >
              <EChartsContextScatter
                contextMatrix={model.contextMatrix}
                panes={model.agentPanes}
                height={236}
                onSelectPane={handleInspectPane}
              />
            </SectionCard>

            <SectionCard
              icon={IconBarChart}
              tone="emerald"
              title="工具调用分布矩形树图"
              meta="Read · Edit · Bash · Search · MCP"
            >
              <EChartsToolTreemap
                toolMix={model.toolMix}
                panes={model.agentPanes}
                height={236}
              />
            </SectionCard>
          </section>
        </>
      )}

      {/* Perspective 4: 交付与追踪 (delivery) */}
      {activePerspective === 'delivery' && (
        <>
          <div className="fl-tt-subbar" data-delivery-subswitch="true">
            <div className="dsh-fleet-mac-segmented dsh-fleet-mac-segmented--sm" role="tablist" aria-label="交付与追踪子视图">
              <button
                type="button"
                role="tab"
                data-delivery-tab="waterfall"
                aria-selected={deliveryMode === 'waterfall'}
                className={`dsh-fleet-mac-seg-btn ${deliveryMode === 'waterfall' ? 'dsh-fleet-mac-seg-btn--active' : ''}`}
                onClick={() => setDeliveryMode('waterfall')}
              >
                <IconWaterfall size={11} />
                <span>轨迹瀑布</span>
              </button>
              <button
                type="button"
                role="tab"
                data-delivery-tab="timetravel"
                aria-selected={deliveryMode === 'timetravel'}
                className={`dsh-fleet-mac-seg-btn ${deliveryMode === 'timetravel' ? 'dsh-fleet-mac-seg-btn--active' : ''}`}
                onClick={() => setDeliveryMode('timetravel')}
              >
                <IconGitMerge size={11} />
                <span>双轨迹对比与时间旅行</span>
              </button>
            </div>
            {diagNotice && <span className="dsh-fleet-pill" role="status">{diagNotice}</span>}
          </div>

          {deliveryMode === 'timetravel' ? (
            <TrajectoryComparePanel
              transport={transport}
              tracks={effectiveWaterfall.tracks}
              panes={model.agentPanes}
              onOpenNativeChat={openNativeChat}
            />
          ) : (
            <>
              <SectionCard icon={IconWaterfall} tone="teal" title="跨代理轨迹与异常" meta={`${effectiveWaterfall.tracks.length} 轨迹 · ${effectiveAnomalies.length} 异常`}>
                {WaterfallComponent ? (
                  <WaterfallComponent
                    waterfall={effectiveWaterfall}
                    anomalies={effectiveAnomalies}
                    loading={waterfallLoading}
                    onOpenNativeChat={openNativeChat}
                    onExportOtel={handleExportOtel}
                    onCheckpoint={typeof transport?.createCheckpoint === 'function' ? handleWaterfallCheckpoint : null}
                    onFork={typeof transport?.forkSessionAtStep === 'function' ? handleWaterfallFork : null}
                    compact={false}
                  />
                ) : (
                  <BuiltinMultiAgentWaterfall
                    waterfall={effectiveWaterfall}
                    anomalies={effectiveAnomalies}
                    loading={waterfallLoading}
                    onOpenNativeChat={openNativeChat}
                    onExportOtel={handleExportOtel}
                    compact={false}
                  />
                )}
              </SectionCard>

          <SectionCard
            icon={IconWaterfall}
            tone="blue"
            title="Agent Turn 追踪瀑布流"
            meta="OpenTelemetry Span 时间线"
            actions={
              <label className="dsh-fl-tpick">
                <span>会话范围</span>
                <AppleSelect
                  size="compact"
                  value={tracePaneId}
                  onChange={setTracePaneId}
                  ariaLabel="选择追踪瀑布流会话"
                  options={tracePaneOptions}
                />
              </label>
            }
          >
            <AgentTraceWaterfall
              traceSpans={scopedTraceSpans}
              panes={model.agentPanes}
              selectedPaneId={tracePaneId === ALL_TRACE_PANES ? null : tracePaneId}
              onSelectPane={handleInspectPane}
            />
          </SectionCard>

          <section aria-label="代码变更统计与任务执行漏斗" className="dsh-fleet-monitor-grid-split">
            <SectionCard
              icon={IconGitMerge}
              tone="emerald"
              title="代码变更统计"
              meta="+新增行 / -删除行 / 修改文件数"
            >
              <EChartsCodeChurnChart
                codeChurn={model.codeChurn}
                onSelectPane={handleInspectPane}
                height={244}
              />
            </SectionCard>

            <SectionCard
              icon={IconPulse}
              tone="blue"
              title="任务执行漏斗"
              meta={(() => {
                const rf = model.reliabilityFunnel
                const parts = ['总任务 → 活跃执行 → 通过检查 → 完成']
                if (finite(rf?.toolCallsTotal) && rf.toolCallsTotal > 0) {
                  parts.push(`工具 ${formatCompactTokens(rf.toolCallsTotal)}`)
                }
                if (finite(rf?.toolSuccessRate)) {
                  parts.push(`成功率 ${rf.toolSuccessRate.toFixed(1)}%`)
                }
                return parts.join(' · ')
              })()}
              actions={(() => {
                const rf = model.reliabilityFunnel
                const err = finite(rf?.errorCount) ? rf.errorCount : 0
                const intr = finite(rf?.interruptedCount) ? rf.interruptedCount : 0
                if (err <= 0 && intr <= 0) return null
                return (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {err > 0 && (
                      <span className="dsh-fleet-pill dsh-fleet-num" style={{ color: CHART_COLORS.stalled }}>
                        异常 {err}
                      </span>
                    )}
                    {intr > 0 && (
                      <span className="dsh-fleet-pill dsh-fleet-num" style={{ color: CHART_COLORS.textSecondary }}>
                        中断 {intr}
                      </span>
                    )}
                  </div>
                )
              })()}
            >
              <EChartsReliabilityFunnel reliabilityFunnel={model.reliabilityFunnel} height={244} />
            </SectionCard>
          </section>

          <section aria-label="24 小时活跃节律与五维效能雷达" className="dsh-fleet-monitor-grid-split">
            <SectionCard
              icon={IconFlame}
              tone="amber"
              title="24 小时活跃节律热力图"
              meta="活跃样本 · 事件 · Token 分位"
            >
              <EChartsActivityHeatmap
                heatmap24h={model.heatmap24h}
                panes={model.agentPanes}
                events={model.events}
                now={now}
                height={232}
              />
            </SectionCard>

            <SectionCard
              icon={IconGauge}
              tone="teal"
              title="五维效能雷达罗盘"
              meta="Agent 个体 vs 舰队基线"
            >
              <EChartsAgentRadar
                radarSeries={model.radarSeries}
                panes={model.agentPanes}
                selectedPaneId={radarPaneId}
                onSelectPane={(pid) => setRadarPaneId(pid)}
                height={232}
              />
            </SectionCard>
          </section>

          <SectionCard
            icon={IconActivity}
            tone="slate"
            title="全局实时事件流"
            meta={`${filteredEvents.length} 条`}
            actions={
              <div className="dsh-fleet-source-pills" role="tablist" aria-label="事件类型过滤">
                {EVENT_FILTERS.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    role="tab"
                    aria-selected={eventFilter === f.key}
                    className={`dsh-fleet-source-pill${eventFilter === f.key ? ' dsh-fleet-source-pill--active' : ''}`}
                    onClick={() => setEventFilter(f.key)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            }
          >
            {filteredEvents.length === 0 ? (
              <div className="dsh-fleet-monitor-empty">
                当前筛选条件下暂无事件记录
              </div>
            ) : (
              <div className="dsh-fleet-monitor-events">
                {filteredEvents.slice(0, 60).map((ev) => {
                  const meta = EVENT_META[ev.type] || {
                    label: ev.type,
                    color: CHART_COLORS.textSecondary,
                  }
                  const pane = ev.paneId ? model.paneById.get(ev.paneId) : null
                  const ago = formatElapsed(Math.max(0, now - (ev.at ?? now)))
                  const clickable = Boolean(pane)
                  const rowBtn = (
                    <button
                      type="button"
                      className="dsh-fleet-monitor-event-row"
                      disabled={!clickable}
                      onClick={() => clickable && handleInspectPane(pane)}
                    >
                      <span className="dsh-fleet-monitor-event-time dsh-fleet-num">
                        {ago === '—' ? '刚刚' : `${ago}前`}
                      </span>
                      <span
                        className="dsh-fleet-pill dsh-fleet-monitor-event-tag"
                        style={{
                          color: meta.color,
                          borderColor: `color-mix(in srgb, ${meta.color} 40%, transparent)`,
                        }}
                      >
                        {meta.label}
                      </span>
                      <span className="dsh-fleet-monitor-event-agent" title={ev.title}>
                        {pane && (
                          <AgentGlyph
                            kind={pane.agent?.kind}
                            isBot={isBotPane(pane)}
                            isRemote={isRemotePane(pane)}
                            size={13}
                          />
                        )}
                        <span className="dsh-fleet-ellipsis">{ev.title}</span>
                      </span>
                      <span className="dsh-fleet-monitor-event-msg" title={ev.message}>
                        {ev.message}
                      </span>
                    </button>
                  )
                  return pane ? (
                    <WithTaskHover
                      key={ev.id}
                      pane={pane}
                      now={now}
                      onSelect={onSelectPane}
                      onPinRight={effectivePin}
                      onOpenTerminal={onOpenTerminal}
                      placement="top"
                    >
                      {rowBtn}
                    </WithTaskHover>
                  ) : (
                    <div key={ev.id}>{rowBtn}</div>
                  )
                })}
              </div>
            )}
          </SectionCard>
            </>
          )}
        </>
      )}

      {/* Inline Opaque Project Detail Sheet */}
      {selectedProject && (
        <div
          style={{
            position: 'fixed',
            top: 56,
            right: 16,
            bottom: 34,
            width: 360,
            maxWidth: 'calc(100vw - 32px)',
            zIndex: 960,
            background: 'var(--fl-bg-sheet-solid, var(--fleet-bg))',
            border: '1px solid var(--fl-edge-strong)',
            borderRadius: 12,
            padding: 14,
            overflowY: 'auto',
            boxShadow: '0 16px 40px rgba(0, 0, 0, 0.18)',
          }}
        >
          <PlanetDetailSheet
            project={selectedProject}
            onClose={() => setSelectedProject(null)}
            onSelectSatellite={(satellite) => {
              const paneId = satellite?.paneId || satellite?.id
              setSelectedProject(null)
              if (paneId) openNativeChat(paneId)
            }}
          />
        </div>
      )}

      {/* In-Place Opaque Solid Detail Sheet when inspecting a node from charts */}
      {inspectedPane && !onInspectPane && (
        <NodeDetailSheet
          pane={inspectedPane}
          now={now}
          metrics={inspectedPane.metrics || null}
          transport={transport}
          baseUrl={baseUrl}
          onClose={() => setInspectedPaneId(null)}
          onOpenNativeChat={(target) => {
            setInspectedPaneId(null)
            openNativeChat(target || inspectedPane)
          }}
          onEnterWorkbench={(id) => {
            setInspectedPaneId(null)
            openNativeChat(id || inspectedPane.id)
          }}
          onAct={onAct}
          onRespondAcpPermission={onRespondAcpPermission}
          onOpenTerminal={(p) => {
            setInspectedPaneId(null)
            onOpenTerminal?.(p || inspectedPane)
          }}
          onOpenDiff={onOpenDiff ? (id, target) => {
            setInspectedPaneId(null)
            onOpenDiff(id || inspectedPane.id, typeof target === 'string' ? target : null)
          } : null}
          onOpenFile={onOpenFile ? (req, targetPane) => {
            setInspectedPaneId(null)
            onOpenFile(req, targetPane || inspectedPane)
          } : null}
          onPinRight={effectivePin ? (id) => effectivePin(id || inspectedPane.id) : null}
          onRenamePane={onRenamePane}
        />
      )}

      {inboxOpen && (
        <UnifiedInboxDrawer
          open={inboxOpen}
          onClose={() => setInboxOpen(false)}
          transport={transport}
          panes={model.agentPanes}
          anomalies={effectiveAnomalies}
          conflicts={conflicts}
          now={now}
          onOpenNativeChat={openNativeChat}
          onAct={onAct}
          onRespondAcpPermission={onRespondAcpPermission}
        />
      )}
    </div>
  )
}
