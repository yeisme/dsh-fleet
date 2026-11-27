/**
 * Mission Control Monitoring & Visualization view for Fleet Control Room.
 * Renders KPI telemetry cards with SVG sparkline, a 60-minute SVG swimlane
 * timeline per agent, and a filterable live event feed.
 *
 * Gracefully derives fallback telemetry from `state` whenever `telemetry` is
 * null (e.g. Fixture mode or before initial telemetry fetch) so the view
 * always renders informative visuals and never crashes on empty state.
 */
import { useMemo, useState } from 'react'
import {
  formatElapsed,
  isStalled,
  sortByAttention,
} from '../../lib/fleet/attention.js'

const WINDOW_MS_DEFAULT = 3_600_000
const SPARKLINE_BUCKETS = 30

const STATUS_COLORS = {
  working: 'var(--fleet-c-working, #0a84ff)',
  blocked: 'var(--fleet-c-blocked, #ff9f0a)',
  done: 'var(--fleet-c-success, var(--dsw-alias-state-success-primary, #30d158))',
  stalled: 'var(--fleet-c-error, #ff453a)',
  idle: 'var(--fleet-c-idle, #8e8e93)',
  unknown: 'var(--fleet-c-idle, #8e8e93)',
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
  { key: 'gate', label: '门禁' },
  { key: 'anomaly', label: '异常' },
]

const EVENT_META = {
  blocked: { label: '审批触发', category: 'approval', color: STATUS_COLORS.blocked },
  'gate-passed': { label: '门禁通过', category: 'gate', color: STATUS_COLORS.done },
  'gate-failed': { label: '门禁失败', category: 'gate', color: STATUS_COLORS.stalled },
  'gate-running': { label: '门禁运行', category: 'gate', color: STATUS_COLORS.working },
  stalled: { label: '响应停滞', category: 'anomaly', color: STATUS_COLORS.stalled },
  error: { label: '异常告警', category: 'anomaly', color: STATUS_COLORS.stalled },
  done: { label: '任务完成', category: 'status', color: STATUS_COLORS.done },
  'status-change': { label: '状态跃迁', category: 'status', color: STATUS_COLORS.working },
  'bot-heartbeat': { label: 'Bot 心跳', category: 'status', color: 'var(--fleet-accent, #0a84ff)' },
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

function isAcpPane(pane) {
  return Boolean(
    pane && (
      pane.id?.startsWith('acp:') ||
      pane.agent?.kind === 'acp' ||
      pane.agent?.session?.source?.startsWith?.('acp')
    ),
  )
}

function effectiveStatus(pane, now) {
  if (!pane) return 'idle'
  if (pane.status === 'working' && isStalled(pane, now)) return 'stalled'
  if (pane.status === 'blocked' || pane.status === 'working' || pane.status === 'done' || pane.status === 'idle') {
    return pane.status
  }
  return 'unknown'
}

function dotClassFor(status) {
  if (status === 'working') return 'dsh-fleet-dot dsh-fleet-dot--working'
  if (status === 'blocked') return 'dsh-fleet-dot dsh-fleet-dot--blocked'
  if (status === 'done') return 'dsh-fleet-dot dsh-fleet-dot--done'
  if (status === 'stalled') return 'dsh-fleet-dot dsh-fleet-dot--stalled'
  if (status === 'idle') return 'dsh-fleet-dot dsh-fleet-dot--idle'
  return 'dsh-fleet-dot dsh-fleet-dot--unknown'
}

function paneTitle(pane) {
  return pane?.title || pane?.agent?.display || pane?.agent?.name || pane?.id || '未命名 Agent'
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
    // Show realistic pre-transition history in fallback mode based on current state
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

function buildFallbackSparkline(agentPanes, now, windowMs) {
  const bucketMs = windowMs / SPARKLINE_BUCKETS
  const windowStart = now - windowMs
  const buckets = []

  for (let i = 0; i < SPARKLINE_BUCKETS; i += 1) {
    const bucketStart = windowStart + i * bucketMs
    const bucketEnd = bucketStart + bucketMs
    let active = 0
    let blocked = 0
    let done = 0

    for (const pane of agentPanes) {
      const segs = buildFallbackSegments(pane, now, windowMs)
      const hit = segs.find((s) => s.from < bucketEnd && s.to > bucketStart)
      if (!hit) continue
      if (hit.status === 'working' || hit.status === 'stalled') active += 1
      else if (hit.status === 'blocked') {
        active += 1
        blocked += 1
      } else if (hit.status === 'done') {
        done += 1
      }
    }
    buckets.push({ from: bucketStart, to: bucketEnd, active, blocked, done })
  }
  return buckets
}

function normalizeSparkline(rawSparkline, agentPanes, now, windowMs) {
  if (!Array.isArray(rawSparkline) || rawSparkline.length === 0) {
    return buildFallbackSparkline(agentPanes, now, windowMs)
  }
  return rawSparkline.slice(-SPARKLINE_BUCKETS).map((item, idx) => {
    if (typeof item === 'number') {
      return { idx, active: Math.max(0, item), blocked: 0, done: 0 }
    }
    const active = finite(item?.active)
      ? item.active
      : (finite(item?.working) ? item.working : 0) + (finite(item?.blocked) ? item.blocked : 0)
    return {
      idx,
      from: item?.from ?? item?.at,
      active: Math.max(0, active),
      blocked: finite(item?.blocked) ? item.blocked : 0,
      done: finite(item?.done) ? item.done : 0,
    }
  })
}

function buildFallbackEvents(agentPanes, now) {
  const events = []
  for (const pane of agentPanes) {
    const title = paneTitle(pane)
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
        message: pane.summary || '等待人工审批或输入确认',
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
        message: pane.summary || '已完成当前任务',
        at: baseAt,
      })
    } else if (status === 'working') {
      events.push({
        id: `fb-working-${pane.id}`,
        type: 'status-change',
        paneId: pane.id,
        title,
        workspaceLabel: ws,
        message: pane.summary || '正在执行任务',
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
        title: ev.title || (pane ? paneTitle(pane) : ev.paneId || '系统事件'),
        workspaceLabel: ev.workspaceLabel || pane?.workspaceLabel || '',
        message: ev.message || ev.summary || ev.detail || EVENT_META[type]?.label || type,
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
  let longestBlockedMs = 0
  let gatePassed = 0
  let gateFailed = 0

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
    }

    if (pane.checks?.gate === 'passed') gatePassed += 1
    else if (pane.checks?.gate === 'failed') gateFailed += 1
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
    sparkline: buildFallbackSparkline(agentPanes, now, WINDOW_MS_DEFAULT),
    lanes: agentPanes.map((pane) => ({
      paneId: pane.id,
      segments: buildFallbackSegments(pane, now, WINDOW_MS_DEFAULT),
    })),
    events: buildFallbackEvents(agentPanes, now),
  }
}

function SparklineSvg({ buckets }) {
  const width = 180
  const height = 42
  const padX = 4
  const padY = 5
  const values = buckets.map((b) => (finite(b?.active) ? b.active : 0))
  const maxVal = Math.max(1, ...values)
  const count = Math.max(1, values.length)
  const stepX = count > 1 ? (width - padX * 2) / (count - 1) : 0

  const points = values.map((v, i) => {
    const x = padX + i * stepX
    const y = height - padY - (v / maxVal) * (height - padY * 2)
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), v }
  })

  const lineD = points
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`)
    .join(' ')

  const areaD = points.length > 0
    ? `${lineD} L ${points[points.length - 1].x} ${height - padY} L ${points[0].x} ${height - padY} Z`
    : ''

  const last = points[points.length - 1]

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      role="img"
      aria-label="最近 60 分钟活跃吞吐趋势图"
      style={{ display: 'block', overflow: 'visible' }}
    >
      <defs>
        <linearGradient id="dsh-fleet-spark-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--fleet-c-working, #0a84ff)" stopOpacity="0.28" />
          <stop offset="100%" stopColor="var(--fleet-c-working, #0a84ff)" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <line
        x1={padX}
        y1={height - padY}
        x2={width - padX}
        y2={height - padY}
        stroke="var(--fleet-border, rgba(0,0,0,0.08))"
        strokeWidth="1"
      />
      {areaD && <path d={areaD} fill="url(#dsh-fleet-spark-fill)" />}
      {lineD && (
        <path
          d={lineD}
          fill="none"
          stroke="var(--fleet-c-working, #0a84ff)"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {last && (
        <circle
          cx={last.x}
          cy={last.y}
          r="2.8"
          fill="var(--fleet-c-working, #0a84ff)"
          stroke="var(--fleet-card, #ffffff)"
          strokeWidth="1.2"
        />
      )}
    </svg>
  )
}

function SwimlaneBarSvg({ segments, windowStart, windowMs, title }) {
  const width = 600
  const height = 18
  const barY = 3
  const barH = 12
  const span = Math.max(1, windowMs)

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      preserveAspectRatio="none"
      role="img"
      aria-label={`${title} 60 分钟状态泳道`}
      style={{ display: 'block', borderRadius: 4, background: 'var(--fleet-bg-subtle)' }}
    >
      {/* Subtle tick guidelines at -30m (50%) and -15m (75%) */}
      <line x1={300} y1={0} x2={300} y2={height} stroke="var(--fleet-border)" strokeWidth="1" strokeDasharray="2 2" />
      <line x1={450} y1={0} x2={450} y2={height} stroke="var(--fleet-border)" strokeWidth="1" strokeDasharray="2 2" />
      {segments.map((seg, idx) => {
        const x1 = clamp(((seg.from - windowStart) / span) * width, 0, width)
        const x2 = clamp(((seg.to - windowStart) / span) * width, x1, width)
        const w = Math.max(3, x2 - x1)
        const fill = STATUS_COLORS[seg.status] || STATUS_COLORS.idle
        const opacity = seg.status === 'idle' ? 0.25 : 0.88
        return (
          <rect
            key={`${seg.status}-${idx}`}
            x={Number(x1.toFixed(1))}
            y={barY}
            width={Number(Math.min(w, width - x1).toFixed(1))}
            height={barH}
            rx={3}
            ry={3}
            fill={fill}
            fillOpacity={opacity}
          >
            <title>
              {`${STATUS_LABELS[seg.status] || seg.status} · ${formatElapsed(Math.max(0, seg.to - seg.from))}`}
            </title>
          </rect>
        )
      })}
    </svg>
  )
}

export function MonitorView({
  state,
  telemetry = null,
  now = Date.now(),
  seen = {},
  onSelectPane,
  onPinPane,
  onRefreshTelemetry,
}) {
  const [eventFilter, setEventFilter] = useState('all')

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

    const botCount = agentPanes.filter(isBotPane).length
    const acpCount = agentPanes.filter(isAcpPane).length
    const laneMap = extractLaneSegmentsMap(telemetry)

    const lanes = agentPanes.map((pane) => ({
      pane,
      status: effectiveStatus(pane, now),
      segments: normalizeSegments(laneMap.get(pane.id), pane, now, windowMs),
    }))

    const sparkline = normalizeSparkline(telemetry?.sparkline, agentPanes, now, windowMs)
    const events = normalizeEvents(telemetry?.events, agentPanes, paneById, now)

    return {
      isLiveTelemetry,
      windowMs,
      windowStart: now - windowMs,
      kpis,
      botCount,
      acpCount,
      lanes,
      sparkline,
      events,
    }
  }, [state, telemetry, now, seen])

  const filteredEvents = useMemo(() => {
    if (eventFilter === 'all') return model.events
    return model.events.filter((ev) => eventCategory(ev) === eventFilter)
  }, [model.events, eventFilter])

  const gateTotal = model.kpis.gatePassed + model.kpis.gateFailed
  const gateRate = gateTotal > 0 ? Math.round((model.kpis.gatePassed / gateTotal) * 100) : null
  const latestThroughput = model.sparkline.length > 0
    ? model.sparkline[model.sparkline.length - 1].active
    : 0

  return (
    <div
      className="dsh-fleet-stage-scroll"
      data-fleet-view="monitor"
      style={{ gap: 14, padding: '14px 16px 20px' }}
    >
      {/* Top header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong style={{ fontSize: 14, fontWeight: 600 }}>舰队监控中心</strong>
          <span className="dsh-fleet-pill">
            {model.isLiveTelemetry ? '实时遥测' : '状态推演'}
          </span>
          <span style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
            窗口：最近 {Math.round(model.windowMs / 60_000)} 分钟
          </span>
        </div>
        {onRefreshTelemetry && (
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            onClick={onRefreshTelemetry}
          >
            刷新遥测
          </button>
        )}
      </div>

      {/* KPI Telemetry Row */}
      <section
        aria-label="核心监控指标"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
          gap: 10,
        }}
      >
        {/* KPI 1: Online Agents / Bots */}
        <div style={cardStyle}>
          <div style={cardLabelStyle}>在线 Agent / Bot</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span className="dsh-fleet-num" style={cardValueStyle}>
              {model.kpis.agents}
            </span>
            <span
              className="dsh-fleet-num"
              style={{ fontSize: 12, color: 'var(--fleet-c-working)', fontWeight: 500 }}
            >
              运行中 {model.kpis.working}
            </span>
          </div>
          <div style={cardSubStyle} className="dsh-fleet-num">
            已完成 {model.kpis.done}
            {model.botCount > 0 ? ` · Bot ${model.botCount}` : ''}
            {model.acpCount > 0 ? ` · ACP ${model.acpCount}` : ''}
            {model.kpis.stalled > 0 ? ` · 停滞 ${model.kpis.stalled}` : ''}
          </div>
        </div>

        {/* KPI 2: Blocked Approvals + SLA */}
        <div
          style={{
            ...cardStyle,
            borderColor: model.kpis.blocked > 0
              ? 'color-mix(in srgb, var(--fleet-c-blocked) 45%, transparent)'
              : 'var(--fleet-border)',
            background: model.kpis.blocked > 0
              ? 'color-mix(in srgb, var(--fleet-c-blocked) 6%, var(--fleet-card))'
              : 'var(--fleet-card)',
          }}
        >
          <div style={cardLabelStyle}>待审批 (Blocked)</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span
              className="dsh-fleet-num"
              style={{
                ...cardValueStyle,
                color: model.kpis.blocked > 0 ? 'var(--fleet-c-blocked)' : 'var(--fleet-text)',
              }}
            >
              {model.kpis.blocked}
            </span>
            <span
              className="dsh-fleet-num"
              style={{
                fontSize: 12,
                color: model.kpis.blocked > 0 ? 'var(--fleet-c-blocked)' : 'var(--fleet-text-3)',
                fontWeight: 500,
              }}
            >
              SLA {model.kpis.longestBlockedMs > 0 ? formatElapsed(model.kpis.longestBlockedMs) : '0s'}
            </span>
          </div>
          <div style={cardSubStyle}>
            {model.kpis.blocked > 0 ? '最长等待审批时长 · 需优先处理' : '当前无阻塞审批项'}
          </div>
        </div>

        {/* KPI 3: Gate Pass Rate */}
        <div style={cardStyle}>
          <div style={cardLabelStyle}>门禁通过率</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span
              className="dsh-fleet-num"
              style={{
                ...cardValueStyle,
                color: gateRate === null
                  ? 'var(--fleet-text)'
                  : gateRate >= 80
                    ? 'var(--fleet-c-success)'
                    : gateRate >= 50
                      ? 'var(--fleet-c-blocked)'
                      : 'var(--fleet-c-error)',
              }}
            >
              {gateRate === null ? '—' : `${gateRate}%`}
            </span>
            <span className="dsh-fleet-num" style={{ fontSize: 12, color: 'var(--fleet-text-2)' }}>
              {model.kpis.gatePassed}/{gateTotal}
            </span>
          </div>
          <div style={cardSubStyle} className="dsh-fleet-num">
            通过 {model.kpis.gatePassed} · 失败 {model.kpis.gateFailed}
          </div>
        </div>

        {/* KPI 4: Active Throughput Sparkline */}
        <div style={cardStyle}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={cardLabelStyle}>活跃吞吐 (30 桶)</span>
            <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-c-working)', fontWeight: 560 }}>
              当前 {latestThroughput}
            </span>
          </div>
          <div style={{ marginTop: 2 }}>
            <SparklineSvg buckets={model.sparkline} />
          </div>
        </div>
      </section>

      {/* 60-minute SVG Swimlane Timeline */}
      <section aria-label="60 分钟实时泳道时间轴" style={panelStyle}>
        <div style={panelHeadStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 12, fontWeight: 600 }}>60 分钟实时泳道时间轴</strong>
            <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
              {model.lanes.length} 个 Agent
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 11, color: 'var(--fleet-text-2)' }}>
            {(['working', 'blocked', 'done', 'stalled', 'idle']).map((st) => (
              <span key={st} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 2,
                    background: STATUS_COLORS[st],
                    opacity: st === 'idle' ? 0.35 : 0.9,
                  }}
                />
                {STATUS_LABELS[st]}
              </span>
            ))}
          </div>
        </div>

        {model.lanes.length === 0 ? (
          <div className="dsh-fleet-empty" style={{ padding: '24px 16px' }}>
            <div>暂无在线 Agent 或 Bot</div>
            <div style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
              启动编码 Agent 或接入外部 Bot 后，这里将实时呈现 60 分钟状态泳道。
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {model.lanes.map(({ pane, status, segments }) => {
              const title = paneTitle(pane)
              const elapsed = formatElapsed(now - (pane.stateSince ?? now))
              const bot = isBotPane(pane)
              const acp = isAcpPane(pane)
              return (
                <div
                  key={pane.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectPane?.(pane.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onSelectPane?.(pane.id)
                    }
                  }}
                  data-monitor-lane-id={pane.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(150px, 210px) minmax(0, 1fr) auto',
                    alignItems: 'center',
                    gap: 10,
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: '0.5px solid var(--fleet-border)',
                    background: status === 'blocked'
                      ? 'color-mix(in srgb, var(--fleet-c-blocked) 6%, var(--fleet-bg-elev))'
                      : 'var(--fleet-bg-elev)',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <span className={dotClassFor(status)} title={STATUS_LABELS[status]} />
                    <span
                      title={title}
                      style={{
                        flex: '1 1 auto',
                        minWidth: 0,
                        fontSize: 12,
                        fontWeight: 540,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {title}
                    </span>
                    {pane.agent?.kind && (
                      <span className={`dsh-fleet-pill${bot ? ' dsh-fleet-pill--bot' : ''}`}>
                        {bot ? 'Bot' : acp ? 'ACP' : pane.agent.kind}
                      </span>
                    )}
                  </div>

                  <div style={{ minWidth: 0 }}>
                    <SwimlaneBarSvg
                      segments={segments}
                      windowStart={model.windowStart}
                      windowMs={model.windowMs}
                      title={title}
                    />
                  </div>

                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <span
                      className="dsh-fleet-num"
                      style={{ fontSize: 11, color: 'var(--fleet-text-3)', minWidth: 34, textAlign: 'right' }}
                    >
                      {elapsed}
                    </span>
                    {onPinPane && (
                      <button
                        type="button"
                        className="dsh-fleet-btn dsh-fleet-btn--sm"
                        onClick={(e) => {
                          e.stopPropagation()
                          onPinPane(pane.id)
                        }}
                        title="固定到右侧分栏"
                      >
                        钉右栏
                      </button>
                    )}
                  </div>
                </div>
              )
            })}

            {/* Time axis aligned under the SVG bar column */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(150px, 210px) minmax(0, 1fr) auto',
                gap: 10,
                padding: '2px 8px 0',
                fontSize: 10,
                color: 'var(--fleet-text-3)',
              }}
            >
              <span />
              <div
                className="dsh-fleet-num"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <span>-60m</span>
                <span>-30m</span>
                <span>-15m</span>
                <span>现在</span>
              </div>
              <span style={{ width: onPinPane ? 90 : 34 }} />
            </div>
          </div>
        )}
      </section>

      {/* Global Live Event Feed */}
      <section aria-label="全局实时事件流" style={panelStyle}>
        <div style={panelHeadStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 12, fontWeight: 600 }}>全局实时事件流</strong>
            <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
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
          <div style={{ padding: '18px 12px', textAlign: 'center', fontSize: 12, color: 'var(--fleet-text-3)' }}>
            当前筛选条件下暂无事件记录
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              maxHeight: 260,
              overflowY: 'auto',
            }}
          >
            {filteredEvents.slice(0, 60).map((ev) => {
              const meta = EVENT_META[ev.type] || {
                label: ev.type,
                color: 'var(--fleet-text-2)',
              }
              const ago = formatElapsed(Math.max(0, now - (ev.at ?? now)))
              const clickable = Boolean(ev.paneId && onSelectPane)
              return (
                <button
                  key={ev.id}
                  type="button"
                  disabled={!clickable}
                  onClick={() => clickable && onSelectPane(ev.paneId)}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '52px 72px minmax(90px, 140px) minmax(0, 1fr)',
                    alignItems: 'center',
                    gap: 8,
                    width: '100%',
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: '0.5px solid var(--fleet-border)',
                    background: 'var(--fleet-bg-elev)',
                    color: 'var(--fleet-text)',
                    textAlign: 'left',
                    fontSize: 12,
                    cursor: clickable ? 'pointer' : 'default',
                  }}
                >
                  <span
                    className="dsh-fleet-num"
                    style={{ fontSize: 11, color: 'var(--fleet-text-3)', whiteSpace: 'nowrap' }}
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
                      fontWeight: 540,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {ev.title}
                  </span>
                  <span
                    title={ev.message}
                    style={{
                      color: 'var(--fleet-text-2)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {ev.message}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}

const cardStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
  padding: '10px 12px',
  borderRadius: 10,
  border: '0.5px solid var(--fleet-border)',
  background: 'var(--fleet-card)',
  minWidth: 0,
}

const cardLabelStyle = {
  fontSize: 11,
  fontWeight: 540,
  color: 'var(--fleet-text-3)',
  letterSpacing: '0.01em',
}

const cardValueStyle = {
  fontSize: 22,
  fontWeight: 620,
  lineHeight: 1.15,
  letterSpacing: '-0.02em',
  color: 'var(--fleet-text)',
}

const cardSubStyle = {
  fontSize: 11,
  color: 'var(--fleet-text-2)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const panelStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: '12px 14px',
  borderRadius: 10,
  border: '0.5px solid var(--fleet-border)',
  background: 'var(--fleet-card)',
}

const panelHeadStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  flexWrap: 'wrap',
}
