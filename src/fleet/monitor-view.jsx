/**
 * Mission Control Monitoring & 12-Chart Visualization Suite for Fleet Control Room (V6).
 * Integrates all 12 zero-dependency DSH SVG charts (`./charts.jsx`):
 *   V5 Core 6:
 *     - FleetStatusDonut, ActivityAreaChart, GateHealthStrip,
 *       TokenCacheBarChart, MachineLoadChart, FleetSwimlaneChart
 *   V6 Advanced 6:
 *     - TokenFlowSankey, AgentRadarChart, ActivityHeatmapChart,
 *       ToolMixTreemap, LatencyHistogramChart, ContextPressureMatrix
 *
 * Organized cleanly with a DSH section switcher:
 *   总览 (6) | 效能炫技 (Sankey·雷达·热力·延迟) | 工具与水位 (树图·矩阵·Token) | 全量 12 图
 * Swimlane, Token leader, and Live Event Feed rows display real `sessionTitle` & `taskBrief`
 * and open `TaskHoverCard` via `WithTaskHover`.
 */
import { useMemo, useState } from 'react'
import {
  formatElapsed,
  isStalled,
  sortByAttention,
} from '../../lib/fleet/attention.js'
import {
  ActivityAreaChart,
  ActivityHeatmapChart,
  AgentRadarChart,
  CHART_COLORS,
  ContextPressureMatrix,
  FleetStatusDonut,
  FleetSwimlaneChart,
  GateHealthStrip,
  LatencyHistogramChart,
  MachineLoadChart,
  TokenCacheBarChart,
  TokenFlowSankey,
  ToolMixTreemap,
} from './charts.jsx'
import {
  WithTaskHover,
  paneDisplayTitle,
  paneMachineKey,
  paneWorkBrief,
} from './hover-card.jsx'
import {
  AgentGlyph,
  IconChart,
  IconClose,
  IconRefresh,
  IconServer,
} from './icons.jsx'

const WINDOW_MS_DEFAULT = 3_600_000
const SERIES_BUCKETS = 30

const MONITOR_SECTIONS = [
  { key: 'overview', label: '总览 (6)' },
  { key: 'efficiency', label: '效能炫技 (Sankey·雷达·热力·延迟)' },
  { key: 'tools', label: '工具与水位 (树图·矩阵·Token)' },
  { key: 'all', label: '全量 12 图' },
]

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
  { key: 'gate', label: '门禁' },
  { key: 'anomaly', label: '异常' },
]

const EVENT_META = {
  blocked: { label: '审批触发', category: 'approval', color: CHART_COLORS.blocked },
  'gate-passed': { label: '门禁通过', category: 'gate', color: CHART_COLORS.done },
  'gate-failed': { label: '门禁失败', category: 'gate', color: CHART_COLORS.stalled },
  'gate-running': { label: '门禁运行', category: 'gate', color: CHART_COLORS.working },
  stalled: { label: '响应停滞', category: 'anomaly', color: CHART_COLORS.stalled },
  error: { label: '异常告警', category: 'anomaly', color: CHART_COLORS.stalled },
  done: { label: '任务完成', category: 'status', color: CHART_COLORS.done },
  'status-change': { label: '状态跃迁', category: 'status', color: CHART_COLORS.working },
  'bot-heartbeat': { label: 'Bot 心跳', category: 'status', color: CHART_COLORS.working },
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

function isRemotePane(pane) {
  return Boolean(pane?.isRemote || paneMachineKey(pane) !== 'local')
}

function effectiveStatus(pane, now) {
  if (!pane) return 'idle'
  if (pane.status === 'working' && (pane.stalled === true || isStalled(pane, now))) return 'stalled'
  if (pane.status === 'blocked' || pane.status === 'working' || pane.status === 'done' || pane.status === 'idle') {
    return pane.status
  }
  return 'unknown'
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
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
        transport: 'ssh-tunnel',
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

    const gate = pane.checks?.gate
    if (gate === 'failed') {
      events.push({
        id: `fb-gate-failed-${pane.id}`,
        type: 'gate-failed',
        paneId: pane.id,
        title,
        workspaceLabel: ws,
        message: pane.checks?.failure?.message || pane.checks?.failure?.summary || '门禁校验失败，需修复后重试',
        at: finite(pane.checks?.startedAt) ? pane.checks.startedAt : baseAt + 1000,
      })
    } else if (gate === 'passed') {
      const dur = finite(pane.checks?.durationMs) ? ` (${formatElapsed(pane.checks.durationMs)})` : ''
      events.push({
        id: `fb-gate-passed-${pane.id}`,
        type: 'gate-passed',
        paneId: pane.id,
        title,
        workspaceLabel: ws,
        message: `门禁校验通过${dur}`,
        at: baseAt + 500,
      })
    } else if (gate === 'running') {
      events.push({
        id: `fb-gate-running-${pane.id}`,
        type: 'gate-running',
        paneId: pane.id,
        title,
        workspaceLabel: ws,
        message: '门禁校验运行中…',
        at: finite(pane.checks?.startedAt) ? pane.checks.startedAt : now,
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
    .filter((ev) => ev && typeof ev === 'object')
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
  if (t.includes('gate') || t.includes('check')) return 'gate'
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
  let blocked = 0
  let done = 0
  let stalled = 0
  let idle = 0
  let longestBlockedMs = 0
  let gatePassed = 0
  let gateFailed = 0
  let gateRunning = 0
  let gateUnknown = 0

  for (const pane of agentPanes) {
    const st = effectiveStatus(pane, now)
    if (st === 'working') working += 1
    else if (st === 'stalled') stalled += 1
    else if (st === 'blocked') {
      blocked += 1
      if (finite(pane.stateSince)) {
        longestBlockedMs = Math.max(longestBlockedMs, Math.max(0, now - pane.stateSince))
      }
    } else if (st === 'done') {
      done += 1
    } else {
      idle += 1
    }

    const g = pane.checks?.gate
    if (g === 'passed') gatePassed += 1
    else if (g === 'failed') gateFailed += 1
    else if (g === 'running') gateRunning += 1
    else if (g && g !== 'none') gateUnknown += 1
  }

  const series = buildFallbackSeries(agentPanes, now, WINDOW_MS_DEFAULT)
  const events = buildFallbackEvents(agentPanes, now)

  // V6 fallback datasets (charts also handle partial data gracefully)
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

  return {
    ok: true,
    fallback: true,
    now,
    windowMs: WINDOW_MS_DEFAULT,
    kpis: {
      agents: agentPanes.length,
      working,
      blocked,
      done,
      stalled,
      longestBlockedMs,
      gatePassed,
      gateFailed,
    },
    statusCounts: {
      working,
      blocked,
      done,
      stalled,
      idle,
      offline: 0,
    },
    series,
    sparkline: series,
    machines: buildFallbackMachines(agentPanes, state, now),
    usageLeaders: buildFallbackUsageLeaders(agentPanes),
    gateStats: {
      passed: gatePassed,
      failed: gateFailed,
      running: gateRunning,
      unknown: gateUnknown,
      maxApprovalWaitSec: Math.round(longestBlockedMs / 1000),
    },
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
    contextMatrix: null,
  }
}

export function MonitorView({
  state,
  telemetry = null,
  now = Date.now(),
  seen = {},
  onSelectPane,
  onPinPane,
  onPinRight,
  onOpenTerminal,
  onRefreshTelemetry,
  initialSection = 'overview',
}) {
  const [section, setSection] = useState(initialSection)
  const [eventFilter, setEventFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState(null)
  const [machineFilter, setMachineFilter] = useState(null)
  const [radarPaneId, setRadarPaneId] = useState(null)

  const effectivePin = onPinRight || onPinPane

  const model = useMemo(() => {
    const panes = Array.isArray(state?.panes) ? state.panes : []
    const agentPanes = sortByAttention(
      panes.filter((p) => p && p.agent !== null),
      { now, seen },
    )
    const paneById = new Map(agentPanes.map((p) => [p.id, p]))
    const fallback = buildFallbackTelemetry(state, now, seen)
    const isLiveTelemetry = Boolean(telemetry && typeof telemetry === 'object')
    const windowMs = finite(telemetry?.windowMs) && telemetry.windowMs > 0
      ? telemetry.windowMs
      : WINDOW_MS_DEFAULT

    const rawKpis = telemetry?.kpis || {}
    const kpis = {
      agents: finite(rawKpis.agents) ? rawKpis.agents : fallback.kpis.agents,
      working: finite(rawKpis.working) ? rawKpis.working : fallback.kpis.working,
      blocked: finite(rawKpis.blocked) ? rawKpis.blocked : fallback.kpis.blocked,
      done: finite(rawKpis.done) ? rawKpis.done : fallback.kpis.done,
      stalled: finite(rawKpis.stalled) ? rawKpis.stalled : fallback.kpis.stalled,
      longestBlockedMs: finite(rawKpis.longestBlockedMs)
        ? rawKpis.longestBlockedMs
        : fallback.kpis.longestBlockedMs,
      gatePassed: finite(rawKpis.gatePassed) ? rawKpis.gatePassed : fallback.kpis.gatePassed,
      gateFailed: finite(rawKpis.gateFailed) ? rawKpis.gateFailed : fallback.kpis.gateFailed,
    }

    const statusCounts = telemetry?.statusCounts && typeof telemetry.statusCounts === 'object'
      ? {
          working: finite(telemetry.statusCounts.working) ? telemetry.statusCounts.working : fallback.statusCounts.working,
          blocked: finite(telemetry.statusCounts.blocked) ? telemetry.statusCounts.blocked : fallback.statusCounts.blocked,
          done: finite(telemetry.statusCounts.done) ? telemetry.statusCounts.done : fallback.statusCounts.done,
          stalled: finite(telemetry.statusCounts.stalled) ? telemetry.statusCounts.stalled : fallback.statusCounts.stalled,
          idle: finite(telemetry.statusCounts.idle) ? telemetry.statusCounts.idle : fallback.statusCounts.idle,
          offline: finite(telemetry.statusCounts.offline) ? telemetry.statusCounts.offline : 0,
        }
      : fallback.statusCounts

    const rawSeries = telemetry?.series || telemetry?.timeline || telemetry?.sparkline
    const series = normalizeSeries(rawSeries, agentPanes, now, windowMs)

    const machines = Array.isArray(telemetry?.machines) && telemetry.machines.length > 0
      ? telemetry.machines
      : fallback.machines

    const rawLeaders = Array.isArray(telemetry?.usageLeaders) && telemetry.usageLeaders.length > 0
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
          }
        })
      : fallback.usageLeaders

    const gateStats = telemetry?.gateStats && typeof telemetry.gateStats === 'object'
      ? {
          passed: finite(telemetry.gateStats.passed) ? telemetry.gateStats.passed : kpis.gatePassed,
          failed: finite(telemetry.gateStats.failed) ? telemetry.gateStats.failed : kpis.gateFailed,
          running: finite(telemetry.gateStats.running) ? telemetry.gateStats.running : fallback.gateStats.running,
          unknown: finite(telemetry.gateStats.unknown) ? telemetry.gateStats.unknown : fallback.gateStats.unknown,
          maxApprovalWaitSec: finite(telemetry.gateStats.maxApprovalWaitSec)
            ? telemetry.gateStats.maxApprovalWaitSec
            : Math.round(kpis.longestBlockedMs / 1000),
        }
      : {
          ...fallback.gateStats,
          passed: kpis.gatePassed,
          failed: kpis.gateFailed,
          maxApprovalWaitSec: Math.round(kpis.longestBlockedMs / 1000),
        }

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

    // Enrich V6 radarSeries / contextMatrix labels with real sessionTitle
    const rawRadar = telemetry?.radarSeries || null
    const radarSeries = rawRadar && Array.isArray(rawRadar.agents)
      ? {
          ...rawRadar,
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
      gateStats,
      botCount,
      remoteCount,
      lanes,
      events,
      heatmap24h: Array.isArray(telemetry?.heatmap24h) && telemetry.heatmap24h.length > 0
        ? telemetry.heatmap24h
        : fallback.heatmap24h,
      sankeyFlows: telemetry?.sankeyFlows || null,
      radarSeries,
      toolMix: telemetry?.toolMix || null,
      latencyStats: telemetry?.latencyStats || null,
      contextMatrix,
    }
  }, [state, telemetry, now, seen])

  const filteredLanes = useMemo(() => {
    return model.lanes.filter((lane) => {
      if (statusFilter && lane.status !== statusFilter) return false
      if (machineFilter && lane.machine !== machineFilter) return false
      return true
    })
  }, [model.lanes, statusFilter, machineFilter])

  const filteredUsageLeaders = useMemo(() => {
    if (!machineFilter) return model.usageLeaders
    return model.usageLeaders.filter((item) => {
      const m = item.machine || paneMachineKey(model.paneById.get(item.paneId))
      return m === machineFilter
    })
  }, [model.usageLeaders, model.paneById, machineFilter])

  const filteredEvents = useMemo(() => {
    return model.events.filter((ev) => {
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
    })
  }, [model.events, model.paneById, eventFilter, machineFilter, statusFilter, now])

  const hasFilters = Boolean(statusFilter || machineFilter)

  const showHero = section === 'overview' || section === 'all'
  const showSankey = section === 'overview' || section === 'efficiency' || section === 'all'
  const showRadar = section === 'efficiency' || section === 'all'
  const showHeatmap = section === 'efficiency' || section === 'all'
  const showLatency = section === 'efficiency' || section === 'all'
  const showTreemap = section === 'tools' || section === 'all'
  const showContextMatrix = section === 'overview' || section === 'tools' || section === 'all'
  const showTokenAndMachine = section === 'tools' || section === 'all'
  const showGate = section === 'overview' || section === 'all'
  const showSwimlane = section === 'overview' || section === 'all'
  const showEvents = section === 'overview' || section === 'all'

  return (
    <div
      className="dsh-fleet-stage-scroll dsh-fleet-monitor"
      data-fleet-view="monitor"
      data-monitor-section={section}
      style={{ gap: 14, padding: '14px 16px 26px' }}
    >
      {/* Top header */}
      <div className="dsh-fleet-monitor-head" style={panelHeadStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <IconChart size={15} style={{ color: CHART_COLORS.working }} />
          <strong style={{ fontSize: 14, fontWeight: 600 }}>舰队监控中心 · 12 图指挥舱</strong>
          <span className="dsh-fleet-pill">
            {model.isLiveTelemetry ? '实时遥测' : '状态推演'}
          </span>
          <span style={{ fontSize: 11, color: CHART_COLORS.textTertiary }} className="dsh-fleet-num">
            最近 {Math.round(model.windowMs / 60_000)} 分钟
            {model.botCount > 0 ? ` · Bot ${model.botCount}` : ''}
            {model.remoteCount > 0 ? ` · 远程 ${model.remoteCount}` : ''}
          </span>

          {statusFilter && (
            <button
              type="button"
              className="dsh-fleet-monitor-filter-chip"
              onClick={() => setStatusFilter(null)}
              style={filterChipStyle}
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
              style={filterChipStyle}
            >
              <IconServer size={11} />
              <span>主机：{machineFilter === 'local' ? '本机' : machineFilter}</span>
              <IconClose size={11} />
            </button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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
              <span>刷新遥测</span>
            </button>
          )}
        </div>
      </div>

      {/* DSH Section Bar for 12-Chart Mission Control */}
      <nav
        className="dsh-fleet-monitor-sections"
        role="tablist"
        aria-label="监控图表面板分组"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          flexWrap: 'wrap',
          borderBottom: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
          paddingBottom: 8,
        }}
      >
        {MONITOR_SECTIONS.map((tab) => {
          const active = section === tab.key
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              data-monitor-tab={tab.key}
              className={`dsh-fleet-monitor-section-pill${active ? ' dsh-fleet-monitor-section-pill--active' : ''}`}
              onClick={() => setSection(tab.key)}
              style={{
                padding: '5px 11px',
                borderRadius: 999,
                border: active
                  ? '0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 48%, transparent)'
                  : '0.5px solid transparent',
                background: active
                  ? 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 11%, transparent)'
                  : 'transparent',
                color: active
                  ? 'var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))'
                  : CHART_COLORS.textSecondary,
                fontSize: 12,
                fontWeight: active ? 580 : 480,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                transition: 'background 120ms ease, color 120ms ease',
              }}
            >
              {tab.label}
            </button>
          )
        })}
      </nav>

      {/* Row 1: Hero Analytics Grid — Status Donut + 60m Multi-Series Area */}
      {showHero && (
        <section
          aria-label="舰队状态分布与活跃趋势"
          className="dsh-fleet-monitor-grid-hero"
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(275px, 1fr) minmax(340px, 1.65fr)',
            gap: 12,
          }}
        >
          <div className="dsh-fleet-monitor-card" style={panelStyle}>
            <div style={panelHeadStyle}>
              <strong style={cardTitleStyle}>状态分布</strong>
              <span style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                点击扇区筛选泳道
              </span>
            </div>
            <FleetStatusDonut
              statusCounts={model.statusCounts}
              panes={model.agentPanes}
              activeStatusFilter={statusFilter}
              onSelectStatus={setStatusFilter}
            />
          </div>

          <div className="dsh-fleet-monitor-card" style={panelStyle}>
            <div style={panelHeadStyle}>
              <strong style={cardTitleStyle}>60 分钟活跃趋势（堆叠）</strong>
              <span className="dsh-fleet-num" style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                运行 {model.statusCounts.working} · 待审 {model.statusCounts.blocked} · 完成 {model.statusCounts.done}
              </span>
            </div>
            <ActivityAreaChart series={model.series} />
          </div>
        </section>
      )}

      {/* Row 2 (Overview): Sankey + Context Pressure Matrix Showcase */}
      {section === 'overview' && (
        <section
          aria-label="Token 流向与上下文水位矩阵"
          className="dsh-fleet-monitor-grid-split"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
            gap: 12,
          }}
        >
          <div className="dsh-fleet-monitor-card" style={panelStyle}>
            <div style={panelHeadStyle}>
              <strong style={cardTitleStyle}>Token 成本流向桑基图</strong>
              <span style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                主机 → Agent → 缓存/输入/输出
              </span>
            </div>
            <TokenFlowSankey
              sankeyFlows={model.sankeyFlows}
              panes={model.agentPanes}
              usageLeaders={filteredUsageLeaders}
              onSelectNode={(node) => {
                if (node.col === 0 && node.key) {
                  setMachineFilter((cur) => (cur === node.key ? null : node.key))
                }
              }}
            />
          </div>

          <div className="dsh-fleet-monitor-card" style={panelStyle}>
            <div style={panelHeadStyle}>
              <strong style={cardTitleStyle}>上下文水位气泡矩阵</strong>
              <span style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                轮次 × 上下文% · 80% 压缩预警线
              </span>
            </div>
            <ContextPressureMatrix
              contextMatrix={model.contextMatrix}
              panes={model.agentPanes}
              now={now}
              onSelectPane={onSelectPane}
              onPinRight={effectivePin}
              onOpenTerminal={onOpenTerminal}
            />
          </div>
        </section>
      )}

      {/* Efficiency Section / All 12: Sankey + 5-Axis Radar */}
      {showSankey && showRadar && (
        <section
          aria-label="Token 成本桑基图与五维效能雷达"
          className="dsh-fleet-monitor-grid-split"
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(340px, 1.35fr) minmax(290px, 1fr)',
            gap: 12,
          }}
        >
          <div className="dsh-fleet-monitor-card" style={panelStyle}>
            <div style={panelHeadStyle}>
              <strong style={cardTitleStyle}>Token 成本流向桑基图</strong>
              <span style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                悬停节点或流带高亮上下游路径
              </span>
            </div>
            <TokenFlowSankey
              sankeyFlows={model.sankeyFlows}
              panes={model.agentPanes}
              usageLeaders={filteredUsageLeaders}
              onSelectNode={(node) => {
                if (node.col === 0 && node.key) {
                  setMachineFilter((cur) => (cur === node.key ? null : node.key))
                }
              }}
            />
          </div>

          <div className="dsh-fleet-monitor-card" style={panelStyle}>
            <div style={panelHeadStyle}>
              <strong style={cardTitleStyle}>五维效能雷达罗盘</strong>
              <span style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                Agent 个体 vs 舰队基线
              </span>
            </div>
            <AgentRadarChart
              radarSeries={model.radarSeries}
              panes={model.agentPanes}
              selectedPaneId={radarPaneId}
              onSelectPane={(pid) => setRadarPaneId(pid)}
            />
          </div>
        </section>
      )}

      {/* Efficiency Section / All 12: 24h Activity Heatmap + P50/P90/P99 Latency Histogram */}
      {showHeatmap && showLatency && (
        <section
          aria-label="24 小时活跃热力矩阵与耗时分布"
          className="dsh-fleet-monitor-grid-split"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))',
            gap: 12,
          }}
        >
          <div className="dsh-fleet-monitor-card" style={panelStyle}>
            <div style={panelHeadStyle}>
              <strong style={cardTitleStyle}>24 小时活跃热力矩阵</strong>
              <span style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                昼夜节律 · 活跃/事件/Token 分位
              </span>
            </div>
            <ActivityHeatmapChart
              heatmap24h={model.heatmap24h}
              panes={model.agentPanes}
              events={model.events}
              now={now}
            />
          </div>

          <div className="dsh-fleet-monitor-card" style={panelStyle}>
            <div style={panelHeadStyle}>
              <strong style={cardTitleStyle}>LLM 与工具耗时分布 (P50 / P90 / P99)</strong>
              <span style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                单步响应延迟直方图
              </span>
            </div>
            <LatencyHistogramChart
              latencyStats={model.latencyStats}
              panes={model.agentPanes}
            />
          </div>
        </section>
      )}

      {/* Tools & Context Section / All 12: Tool Mix Treemap + Context Pressure Matrix */}
      {showTreemap && showContextMatrix && (
        <section
          aria-label="工具调用矩形树图与上下文水位矩阵"
          className="dsh-fleet-monitor-grid-split"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))',
            gap: 12,
          }}
        >
          <div className="dsh-fleet-monitor-card" style={panelStyle}>
            <div style={panelHeadStyle}>
              <strong style={cardTitleStyle}>工具调用分布矩形树图 (Treemap)</strong>
              <span style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                Read · Edit · Bash · Search · MCP · Other
              </span>
            </div>
            <ToolMixTreemap
              toolMix={model.toolMix}
              panes={model.agentPanes}
            />
          </div>

          <div className="dsh-fleet-monitor-card" style={panelStyle}>
            <div style={panelHeadStyle}>
              <strong style={cardTitleStyle}>上下文水位气泡矩阵</strong>
              <span style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                点击气泡直达会话 · 80% 预警线
              </span>
            </div>
            <ContextPressureMatrix
              contextMatrix={model.contextMatrix}
              panes={model.agentPanes}
              now={now}
              onSelectPane={onSelectPane}
              onPinRight={effectivePin}
              onOpenTerminal={onOpenTerminal}
            />
          </div>
        </section>
      )}

      {/* Gate Health & Approval SLA Strip */}
      {showGate && (
        <section aria-label="门禁健康与审批 SLA" className="dsh-fleet-monitor-card" style={panelStyle}>
          <GateHealthStrip gateStats={model.gateStats} />
        </section>
      )}

      {/* Token/Cache Leaders + Multi-Machine Load Grid */}
      {showTokenAndMachine && (
        <section
          aria-label="Token 缓存与多机负载"
          className="dsh-fleet-monitor-grid-split"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: 12,
          }}
        >
          <div className="dsh-fleet-monitor-card" style={panelStyle}>
            <div style={panelHeadStyle}>
              <strong style={cardTitleStyle}>Token 消耗与缓存命中率</strong>
              <span className="dsh-fleet-num" style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                {filteredUsageLeaders.length} 个会话
              </span>
            </div>
            <TokenCacheBarChart
              usageLeaders={filteredUsageLeaders}
              paneById={model.paneById}
              now={now}
              onSelectPane={onSelectPane}
              onPinRight={effectivePin}
              onOpenTerminal={onOpenTerminal}
            />
          </div>

          <div className="dsh-fleet-monitor-card" style={panelStyle}>
            <div style={panelHeadStyle}>
              <strong style={cardTitleStyle}>多机负载与延迟</strong>
              <span className="dsh-fleet-num" style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                {model.machines.length} 台主机 · 点击按主机筛选
              </span>
            </div>
            <MachineLoadChart
              machines={model.machines}
              activeMachineFilter={machineFilter}
              onSelectMachine={setMachineFilter}
            />
          </div>
        </section>
      )}

      {/* 60-minute Interactive Swimlane Timeline */}
      {showSwimlane && (
        <section aria-label="60 分钟实时泳道时间轴" className="dsh-fleet-monitor-card" style={panelStyle}>
          <div style={panelHeadStyle}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong style={cardTitleStyle}>60 分钟实时泳道时间轴</strong>
              <span className="dsh-fleet-num" style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                {filteredLanes.length} / {model.lanes.length} 个 Agent
              </span>
            </div>
          </div>

          <FleetSwimlaneChart
            lanes={filteredLanes}
            panes={model.agentPanes}
            windowStart={model.windowStart}
            windowMs={model.windowMs}
            now={now}
            onSelectPane={onSelectPane}
            onPinPane={effectivePin}
            onOpenTerminal={onOpenTerminal}
          />
        </section>
      )}

      {/* Global Live Event Feed */}
      {showEvents && (
        <section aria-label="全局实时事件流" className="dsh-fleet-monitor-card" style={panelStyle}>
          <div style={panelHeadStyle}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong style={cardTitleStyle}>全局实时事件流</strong>
              <span className="dsh-fleet-num" style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
                {filteredEvents.length} 条
              </span>
            </div>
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
          </div>

          {filteredEvents.length === 0 ? (
            <div style={{ padding: '18px 12px', textAlign: 'center', fontSize: 12, color: CHART_COLORS.textTertiary }}>
              当前筛选条件下暂无事件记录
            </div>
          ) : (
            <div
              className="dsh-fleet-monitor-events"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 3,
                maxHeight: 260,
                overflowY: 'auto',
              }}
            >
              {filteredEvents.slice(0, 60).map((ev) => {
                const meta = EVENT_META[ev.type] || {
                  label: ev.type,
                  color: CHART_COLORS.textSecondary,
                }
                const pane = ev.paneId ? model.paneById.get(ev.paneId) : null
                const ago = formatElapsed(Math.max(0, now - (ev.at ?? now)))
                const clickable = Boolean(ev.paneId && onSelectPane)
                const rowBtn = (
                  <button
                    type="button"
                    className="dsh-fleet-monitor-event-row"
                    disabled={!clickable}
                    onClick={() => clickable && onSelectPane(ev.paneId)}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '52px 72px minmax(120px, 185px) minmax(0, 1fr)',
                      alignItems: 'center',
                      gap: 8,
                      width: '100%',
                      padding: '6px 10px',
                      borderRadius: 8,
                      border: 'none',
                      background: 'transparent',
                      color: CHART_COLORS.textPrimary,
                      textAlign: 'left',
                      fontSize: 12,
                      cursor: clickable ? 'pointer' : 'default',
                    }}
                  >
                    <span
                      className="dsh-fleet-num"
                      style={{ fontSize: 11, color: CHART_COLORS.textTertiary, whiteSpace: 'nowrap' }}
                    >
                      {ago === '—' ? '刚刚' : `${ago}前`}
                    </span>
                    <span
                      className="dsh-fleet-pill"
                      style={{
                        justifyContent: 'center',
                        color: meta.color,
                        borderColor: `color-mix(in srgb, ${meta.color} 40%, transparent)`,
                      }}
                    >
                      {meta.label}
                    </span>
                    <span
                      title={ev.title}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        minWidth: 0,
                        fontWeight: 560,
                      }}
                    >
                      {pane && (
                        <AgentGlyph
                          kind={pane.agent?.kind}
                          isBot={isBotPane(pane)}
                          isRemote={isRemotePane(pane)}
                          size={13}
                        />
                      )}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {ev.title}
                      </span>
                    </span>
                    <span
                      title={ev.message}
                      style={{
                        color: CHART_COLORS.textSecondary,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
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
        </section>
      )}
    </div>
  )
}

const cardTitleStyle = {
  fontSize: 12.5,
  fontWeight: 600,
  color: CHART_COLORS.textPrimary,
}

const panelStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: '14px 16px',
  borderRadius: 12,
  border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
  background: 'var(--fleet-bg)',
  minWidth: 0,
}

const panelHeadStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  flexWrap: 'wrap',
}

const filterChipStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '2px 8px',
  borderRadius: 999,
  border: '0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 42%, transparent)',
  background: 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 10%, transparent)',
  color: 'var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))',
  fontSize: 11,
  fontWeight: 520,
  cursor: 'pointer',
}
