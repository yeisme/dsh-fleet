/**
 * macOS Sequoia Monitor Command Deck.
 *
 * Compact telemetry, action-first attention, live swimlanes, and analytical ECharts.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  formatElapsed,
  isStalled,
  sortByAttention,
} from '../../shared/fleet/attention.js'
import {
  CHART_COLORS,
  FleetSwimlaneChart,
  FleetVelocityStrip,
  MachineLoadChart,
} from './charts.jsx'
import {
  EChartsActivityArea,
  EChartsActivityHeatmap,
  EChartsAgentRadar,
  EChartsContextScatter,
  EChartsLatencyBar,
  EChartsStatusDonut,
  EChartsTokenCacheBar,
  EChartsTokenSankey,
  EChartsToolTreemap,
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
  IconClose,
  IconFlame,
  IconLayers,
  IconNetwork,
  IconRefresh,
  IconServer,
  IconTile,
} from './icons.jsx'
import { NodeDetailSheet } from './node-detail-sheet.jsx'
import { PlanetDetailSheet } from '../ui/sheets/planet-detail-sheet.jsx'
import { pop, push } from '../ui/context-dock/index.js'
import { MonitorScope } from '../features/monitor/scope.js'
import { derivePlanets } from '../../shared/contracts/planet-kernel.js'

const WINDOW_MS_DEFAULT = 3_600_000
const SERIES_BUCKETS = 30

const MONITOR_SECTIONS = [
  { key: 'overview', label: '总览', icon: IconActivity },
  { key: 'efficiency', label: '效能与流向', icon: IconNetwork },
  { key: 'tools', label: '工具与热力', icon: IconFlame },
  { key: 'all', label: '全量仪表盘', icon: IconLayers },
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
  let blocked = 0
  let done = 0
  let stalled = 0
  let idle = 0
  let longestBlockedMs = 0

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
      const ac = (a.satellites?.length || 0)
      const bc = (b.satellites?.length || 0)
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
                  {working > 0 ? `运行 ${working}` : blocked > 0 ? `待审 ${blocked}` : done > 0 ? `完成 ${done}` : meta.label}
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

function TelemetryStrip({ model, onStatusFilter, onShowEfficiency, onShowHosts }) {
  const items = [
    { key: 'working', label: '运行中', value: model.statusCounts.working, tone: 'working', onClick: () => onStatusFilter('working') },
    { key: 'blocked', label: '待处理', value: model.statusCounts.blocked, tone: 'blocked', onClick: () => onStatusFilter('blocked') },
    { key: 'tokens', label: 'Token 消耗', value: model.totalTokens > 0 ? formatCompactTokens(model.totalTokens) : '—', tone: 'blue', onClick: onShowEfficiency },
    { key: 'hosts', label: '主机在线', value: model.machines.length, tone: 'done', onClick: onShowHosts },
  ]
  return (
    <section className="dsh-fleet-telemetry-strip" aria-label="舰队遥测指标">
      {items.map((item) => (
        <button key={item.key} type="button" className="dsh-fleet-telemetry-item" onClick={item.onClick}>
          <span className={'dsh-fleet-telemetry-dot dsh-fleet-telemetry-dot--' + item.tone} aria-hidden="true" />
          <span className="dsh-fleet-telemetry-label">{item.label}</span>
          <strong className="dsh-fleet-telemetry-value dsh-fleet-num">{item.value}</strong>
        </button>
      ))}
    </section>
  )
}

function AttentionQueue({ panes, now, onView, onTakeOver, onApprove }) {
  const blocked = panes.filter((pane) => effectiveStatus(pane, now) === 'blocked')
  if (blocked.length === 0) return null
  return (
    <section className="dsh-fleet-attention-queue" aria-label="待处理行动队列">
      <div className="dsh-fleet-attention-heading">待处理</div>
      <div className="dsh-fleet-attention-list">
        {blocked.map((pane) => {
          const title = paneDisplayTitle(pane)
          const workspace = pane.workspaceLabel || pane.workspaceName || pane.projectName || paneMachineKey(pane) || '未命名工作区'
          const waited = formatElapsed(Math.max(0, now - (pane.stateSince ?? now)))
          return (
            <div className="dsh-fleet-attention-row" key={pane.id}>
              <AgentGlyph kind={pane.agent?.kind} isBot={isBotPane(pane)} isRemote={isRemotePane(pane)} size={14} />
              <span className="dsh-fleet-attention-agent" title={title}>{title}</span>
              <span className="dsh-fleet-attention-workspace" title={workspace}>{workspace}</span>
              <span className="dsh-fleet-attention-wait dsh-fleet-num">等待 {waited}</span>
              <div className="dsh-fleet-attention-actions">
                <button type="button" className="dsh-fleet-queue-action" onClick={() => onView?.(pane.id)}>查看</button>
                <button type="button" className="dsh-fleet-queue-action" onClick={() => onTakeOver?.(pane.id)}>接管</button>
                <button type="button" className="dsh-fleet-queue-action dsh-fleet-queue-action--primary" onClick={() => onApprove?.(pane.id)}>批准</button>
              </div>
            </div>
          )
        })}
      </div>
    </section>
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

export function MonitorView({
  state,
  telemetry = null,
  machines: externalMachines = [],
  now = Date.now(),
  seen = {},
  transport = null,
  baseUrl = '',
  onSelectPane,
  onInspectPane = null,
  onPinPane,
  onPinRight,
  onOpenTerminal,
  onOpenDiff = null,
  onOpenFile = null,
  onOpenSsh = null,
  onSplitCompare = null,
  onRenamePane = null,
  onAct = null,
  onRefreshTelemetry,
  initialSection = 'overview',
  scene: Scene = null,
}) {
  const [section, setSection] = useState(initialSection)
  const [heroMode, setHeroMode] = useState('matrix') // 'matrix' | 'donut'
  const [eventFilter, setEventFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState(null)
  const [machineFilter, setMachineFilter] = useState(null)
  const [radarPaneId, setRadarPaneId] = useState(null)
  const [inspectedPaneId, setInspectedPaneId] = useState(null)
  const monitorScopeRef = useRef(null)
  const planetary = state?.planetaryState || derivePlanets({ ...state, panes: Array.isArray(state?.panes) ? state.panes : [] })
  const planetaryProjects = Array.isArray(planetary?.projects)
    ? planetary.projects
    : Array.isArray(state?.projects) ? state.projects : []
  if (!monitorScopeRef.current) monitorScopeRef.current = new MonitorScope({ projects: planetaryProjects, telemetry })
  useEffect(() => { monitorScopeRef.current?.update({ projects: planetaryProjects, telemetry }) }, [planetaryProjects, telemetry])

  const effectivePin = onPinRight || onPinPane

  const model = useMemo(() => {
    const panes = Array.isArray(state?.panes) ? state.panes : []
    const agentPanes = sortByAttention(
      panes.filter((p) => p && p.agent !== null),
      { now, seen },
    )
    const paneById = new Map(panes.filter(Boolean).map((p) => [p.id, p]))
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
      : Array.isArray(externalMachines) && externalMachines.length > 0
        ? externalMachines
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

    // Aggregate top KPI metrics (Tokens, Cache Hit %, Decode Throughput tok/s)
    let totalTokens = 0
    let totalOutputTokens = 0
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
    }

    for (const p of agentPanes) {
      const tps = p?.metrics?.activity?.decodeTokPerSec
      if (finite(tps) && tps > 0) {
        tokPerSecSum += tps
        hasTokPerSec = true
      }
    }

    const cacheHitPct = cacheDenomSum > 0 ? Math.round((cacheReadSum / cacheDenomSum) * 100) : null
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
      contextMatrix,
    }
  }, [state, telemetry, externalMachines, now, seen])

  // Inspect pane in-place via NodeDetailSheet (or delegate to parent `onInspectPane`)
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
    push({
      type: 'planet-detail',
      id: project.id || 'planet-detail',
      props: {
        project,
        onClose: pop,
        onSelectSatellite: (satellite) => {
          const paneId = satellite?.paneId || satellite?.id
          if (paneId) onSelectPane?.(paneId)
        },
      },
    })
  }, [onSelectPane])

  const inspectedPane = inspectedPaneId ? (model.paneById.get(inspectedPaneId) ?? null) : null

  const filteredLanes = useMemo(
    () =>
      model.lanes.filter((lane) => {
        if (statusFilter && lane.status !== statusFilter) return false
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

  // Sparkline series derived cleanly from telemetry buckets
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
    const base = model.cacheHitPct ?? 0
    return [base, base, base]
  }, [filteredUsageLeaders, model.cacheHitPct])

  const hasFilters = Boolean(statusFilter || machineFilter)
  const showHero = section === 'all'
  const showOverviewSplit = false
  const showEfficiency = section === 'efficiency' || section === 'all'
  const showTools = section === 'tools' || section === 'all'
  const showVelocityAndTimeline = section === 'all'

  return (
    <div
      className="dsh-fleet-monitor-scroll dsh-fleet-monitor dsh-fleet-monitor--v11"
      data-fleet-view="monitor"
      data-monitor-section={section}
    >
      {/* macOS Sequoia Mission Control Top Bar */}
      <header className="dsh-fleet-monitor-head">
        <div className="dsh-fleet-monitor-head-left">
          <IconTile icon={IconActivity} tone="blue" size={26} />
          <div className="dsh-fleet-monitor-title-wrap">
            <div className="dsh-fleet-monitor-title-row">
              <strong className="dsh-fleet-monitor-title">舰队监控指挥舱</strong>
              <span className="dsh-fleet-pill">
                {model.isLiveTelemetry ? '实时遥测' : '状态推演'}
              </span>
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
          {/* macOS Segmented View Switcher */}
          <nav
            className="dsh-fleet-mac-segmented dsh-fleet-monitor-sections"
            role="tablist"
            aria-label="监控图表面板分组"
          >
            {MONITOR_SECTIONS.map((tab) => {
              const active = section === tab.key
              const TabIcon = tab.icon
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-monitor-tab={tab.key}
                  className={`dsh-fleet-mac-seg-btn ${active ? 'dsh-fleet-mac-seg-btn--active' : ''}`}
                  onClick={() => setSection(tab.key)}
                >
                  {TabIcon && <TabIcon size={12} />}
                  <span>{tab.label}</span>
                </button>
              )
            })}
          </nav>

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

      <TelemetryStrip
        model={model}
        onStatusFilter={(next) => setStatusFilter((current) => (current === next ? null : next))}
        onShowEfficiency={() => setSection('efficiency')}
        onShowHosts={() => setSection('tools')}
      />
      <AttentionQueue
        panes={model.agentPanes}
        now={now}
        onView={handleInspectPane}
        onTakeOver={(id) => onSelectPane?.(id)}
        onApprove={(id) => {
          const request = { verb: 'answer', pane: id, text: 'yes', enter: true }
          return typeof onAct === 'function' ? onAct(request) : transport?.act?.(request)
        }}
      />
      {section === 'overview' && (
        <section className="dsh-fleet-monitor-grid-command" aria-label="实时活动与会话状态">
          <SectionCard icon={IconActivity} tone="blue" title="实时活动" meta={`${filteredLanes.length} / ${model.lanes.length} 个 Agent`}>
            <FleetSwimlaneChart lanes={filteredLanes} panes={model.agentPanes} windowStart={model.windowStart} windowMs={model.windowMs} now={now} onSelectPane={handleInspectPane} onPinPane={effectivePin} onOpenTerminal={onOpenTerminal} />
          </SectionCard>
          <SectionCard icon={IconLayers} tone="slate" title="会话状态" meta={`${model.agentPanes.length} 个会话`}>
            <SessionStatusTable lanes={filteredLanes} now={now} onSelectPane={handleInspectPane} />
          </SectionCard>
        </section>
      )}
      {section === 'overview' && (
        <section className="dsh-fleet-monitor-grid-analysis" aria-label="Token 成本与 24 小时活动">
          <SectionCard icon={IconFlame} tone="blue" title="Token 与成本" meta={`${filteredUsageLeaders.length} 个会话`}>
            <EChartsTokenCacheBar usageLeaders={filteredUsageLeaders} onSelectPane={handleInspectPane} height={220} />
          </SectionCard>
          <SectionCard icon={IconActivity} tone="blue" title="24 小时活动" meta="按小时聚合">
            <EChartsActivityHeatmap heatmap24h={model.heatmap24h} panes={model.agentPanes} events={model.events} now={now} height={220} />
          </SectionCard>
        </section>
      )}

      {/* Hero Row: 2D Project Health Matrix (Toggleable to 2D Status Donut) + 60m Stacked Area */}
      {showHero && (
        <section
          aria-label="项目态势矩阵与 60 分钟活跃趋势"
          className="dsh-fleet-monitor-grid-hero"
        >
          <SectionCard
            icon={heroMode === 'matrix' ? IconFolderOpen : IconBarChart}
            tone="indigo"
            title={heroMode === 'matrix' ? '活跃项目态势矩阵' : '状态分布环'}
            meta={heroMode === 'matrix' ? `${planetaryProjects.length} 个项目 · 单击查看详情` : '点击扇区筛选泳道'}
            className="dsh-fleet-hero-spatial"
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
                height={310}
              />
            )}
          </SectionCard>

          <SectionCard
            icon={IconActivity}
            tone="blue"
            title="60 分钟活跃趋势"
            meta={`运行 ${model.statusCounts.working} · 待审 ${model.statusCounts.blocked} · 完成 ${model.statusCounts.done}`}
          >
            <EChartsActivityArea series={model.series} height={310} />
          </SectionCard>
        </section>
      )}

      {/* Overview Split: ECharts Token Sankey + ECharts Context Pressure Scatter */}
      {showOverviewSplit && (
        <section
          aria-label="Token 流向与上下文水位"
          className="dsh-fleet-monitor-grid-split"
        >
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
              height={250}
              onSelectNode={(node) => {
                if (node.col === 0 && node.key) {
                  setMachineFilter((cur) => (cur === node.key ? null : node.key))
                }
              }}
            />
          </SectionCard>

          <SectionCard
            icon={IconLayers}
            tone="amber"
            title="上下文水位气泡矩阵"
            meta="轮次 × 上下文% · 80% 压缩预警"
          >
            <EChartsContextScatter
              contextMatrix={model.contextMatrix}
              panes={model.agentPanes}
              height={250}
              onSelectPane={handleInspectPane}
            />
          </SectionCard>
        </section>
      )}

      {/* Efficiency & Flow Section (also included in Full Dashboard) */}
      {showEfficiency && (
        <>
          <section
            aria-label="Token 成本桑基图与五维效能雷达"
            className="dsh-fleet-monitor-grid-weighted"
          >
            <SectionCard
              icon={IconNetwork}
              tone="teal"
              title="Token 成本流向桑基图"
              meta="悬停节点聚焦整条上下游链路"
            >
              <EChartsTokenSankey
                sankeyFlows={model.sankeyFlows}
                panes={model.agentPanes}
                usageLeaders={filteredUsageLeaders}
                height={260}
                onSelectNode={(node) => {
                  if (node.col === 0 && node.key) {
                    setMachineFilter((cur) => (cur === node.key ? null : node.key))
                  }
                }}
              />
            </SectionCard>

            <SectionCard
              icon={IconZap}
              tone="indigo"
              title="五维效能雷达罗盘"
              meta="Agent 个体 vs 舰队基线"
            >
              <EChartsAgentRadar
                radarSeries={model.radarSeries}
                panes={model.agentPanes}
                selectedPaneId={radarPaneId}
                onSelectPane={(pid) => setRadarPaneId(pid)}
                height={260}
              />
            </SectionCard>
          </section>

          <section
            aria-label="Token 缓存排行与耗时分布"
            className="dsh-fleet-monitor-grid-split"
          >
            <SectionCard
              icon={IconFlame}
              tone="violet"
              title="Token 消耗与缓存命中排行"
              meta={`${filteredUsageLeaders.length} 个会话 · 点击查看详情`}
            >
              <EChartsTokenCacheBar
                usageLeaders={filteredUsageLeaders}
                onSelectPane={handleInspectPane}
                height={244}
              />
            </SectionCard>

            <SectionCard
              icon={IconClock}
              tone="blue"
              title="LLM 与工具耗时分布 (P50 / P90 / P99)"
              meta="单步响应延迟直方图"
            >
              <EChartsLatencyBar
                latencyStats={model.latencyStats}
                panes={model.agentPanes}
                height={244}
              />
            </SectionCard>
          </section>
        </>
      )}

      {/* Tools & Heatmap Section (also included in Full Dashboard) */}
      {showTools && (
        <>
          <section
            aria-label="工具调用矩形树图与上下文水位矩阵"
            className="dsh-fleet-monitor-grid-split"
          >
            <SectionCard
              icon={IconBarChart}
              tone="emerald"
              title="工具调用分布矩形树图 (Treemap)"
              meta="Read · Edit · Bash · Search · MCP"
            >
              <EChartsToolTreemap
                toolMix={model.toolMix}
                panes={model.agentPanes}
                height={236}
              />
            </SectionCard>

            <SectionCard
              icon={IconLayers}
              tone="amber"
              title="上下文水位气泡矩阵"
              meta="点击气泡查看详情 · 80% 预警线"
            >
              <EChartsContextScatter
                contextMatrix={model.contextMatrix}
                panes={model.agentPanes}
                height={236}
                onSelectPane={handleInspectPane}
              />
            </SectionCard>
          </section>

          <section
            aria-label="24 小时活跃热力与多机负载"
            className="dsh-fleet-monitor-grid-split"
          >
            <SectionCard
              icon={IconActivity}
              tone="blue"
              title="24 小时活跃节律热力图"
              meta="活跃样本 · 事件 · Token 分位"
            >
              <EChartsActivityHeatmap
                heatmap24h={model.heatmap24h}
                panes={model.agentPanes}
                events={model.events}
                now={now}
                height={208}
              />
            </SectionCard>

            <SectionCard
              icon={IconServer}
              tone="indigo"
              title="多机负载与延迟"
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

      {/* Velocity Strip, Interactive 60m Swimlane, and Global Event Feed */}
      {showVelocityAndTimeline && (
        <>
          <section aria-label="舰队吞吐与完成健康" className="dsh-fleet-monitor-card">
            <FleetVelocityStrip panes={model.agentPanes} telemetry={telemetry || model} now={now} />
          </section>

          <SectionCard
            icon={IconClock}
            tone="blue"
            title="60 分钟实时泳道时间轴"
            meta={`${filteredLanes.length} / ${model.lanes.length} 个 Agent · 点击查看详情`}
          >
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

      {/* In-Place macOS Frosted Glass Detail Sheet when inspecting a node from 3D / charts */}
      {inspectedPane && !onInspectPane && (
        <NodeDetailSheet
          pane={inspectedPane}
          now={now}
          metrics={inspectedPane.metrics || null}
          transport={transport}
          baseUrl={baseUrl}
          onClose={() => setInspectedPaneId(null)}
          onEnterWorkbench={(id) => {
            setInspectedPaneId(null)
            onSelectPane?.(id || inspectedPane.id)
          }}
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
          onOpenSsh={onOpenSsh}
          onSplitCompare={onSplitCompare}
          onRenamePane={onRenamePane}
        />
      )}
    </div>
  )
}
