/**
 * Zero-dependency DSH-native SVG visualization suite for Fleet Mission Control.
 * Uses DSH semantic & chart tokens exclusively (done uses state-success tokens),
 * with interactive hover callouts, keyboard accessibility, empty-state placeholders,
 * and full Light + Quartz Dark contrast legibility.
 */
import { useId, useMemo, useState } from 'react'
import { formatElapsed, isStalled } from '../../shared/fleet/attention.js'
import { TRACE_SPAN_KINDS, normalizeTraceWaterfall } from './chart-options.js'
import { WithTaskHover, paneDisplayTitle, paneMachineKey, paneWorkBrief } from './hover-card.jsx'
import { AgentGlyph, IconLock, IconServer } from './icons.jsx'
import { AppleSelect } from '../ui/primitives/apple-select.jsx'

export const CHART_COLORS = {
  working: 'var(--fleet-c-blue, #007AFF)',
  blocked: 'var(--fleet-c-amber, #FF9500)',
  done: 'var(--fleet-c-success, #34C759)',
  stalled: 'var(--fleet-c-error, #FF3B30)',
  idle: 'var(--fleet-c-idle, #8E8E93)',
  offline: 'var(--fleet-c-idle, #8E8E93)',
  cacheRead: 'var(--fleet-c-success, #34C759)',
  uncachedInput: 'var(--fleet-c-blue, #007AFF)',
  cacheWrite: 'var(--fleet-c-blue, #007AFF)',
  output: 'var(--fleet-c-blue, #007AFF)',
  grid: 'var(--fleet-border, rgba(60, 60, 67, .14))',
  textPrimary: 'var(--fleet-text, #1D1D1F)',
  textSecondary: 'var(--fleet-text-2, #48484A)',
  textTertiary: 'var(--fleet-text-3, #8E8E93)',
}

const STATUS_ORDER = [
  { key: 'working', label: '运行中', color: CHART_COLORS.working },
  { key: 'blocked', label: '待审批', color: CHART_COLORS.blocked },
  { key: 'done', label: '已完成', color: CHART_COLORS.done },
  { key: 'stalled', label: '停滞', color: CHART_COLORS.stalled },
  { key: 'idle', label: '空闲', color: CHART_COLORS.idle },
]

const STATUS_LABEL_MAP = {
  working: '运行中',
  blocked: '待审批',
  done: '已完成',
  stalled: '停滞',
  idle: '空闲',
  offline: '离线',
  unknown: '未识别',
}

const STATUS_COLOR_MAP = {
  working: CHART_COLORS.working,
  blocked: CHART_COLORS.blocked,
  done: CHART_COLORS.done,
  stalled: CHART_COLORS.stalled,
  idle: CHART_COLORS.idle,
  offline: CHART_COLORS.offline,
  unknown: CHART_COLORS.idle,
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}

function formatCompactTokens(n) {
  if (!finite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1_000)}K`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(Math.round(n))
}

function formatExactTokens(n) {
  if (!finite(n) || n <= 0) return '0'
  return Math.round(n).toLocaleString('en-US')
}

function formatClock(ts, withSeconds = false) {
  if (!finite(ts)) return '—'
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  if (!withSeconds) return `${hh}:${mm}`
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

function extractMachineLabel(pane) {
  if (!pane) return null
  if (typeof pane.machine === 'string' && pane.machine.trim() && pane.machine !== 'local') {
    return pane.machine.trim()
  }
  if (typeof pane.id === 'string' && pane.id.startsWith('m:')) {
    const parts = pane.id.split(':')
    if (parts[1]) return parts[1]
  }
  return null
}

function isRemotePane(pane) {
  return Boolean(pane?.isRemote || extractMachineLabel(pane))
}

function deriveStatusCountsFromPanes(panes, now = Date.now()) {
  const counts = { working: 0, blocked: 0, done: 0, stalled: 0, idle: 0, offline: 0 }
  if (!Array.isArray(panes)) return counts
  for (const pane of panes) {
    if (!pane || pane.agent === null) continue
    if (pane.status === 'working') {
      if (pane.stalled === true || isStalled(pane, now)) counts.stalled += 1
      else counts.working += 1
    } else if (pane.status === 'blocked') {
      counts.blocked += 1
    } else if (pane.status === 'done') {
      counts.done += 1
    } else if (pane.status === 'offline') {
      counts.offline += 1
    } else {
      counts.idle += 1
    }
  }
  return counts
}

/**
 * Monotone smooth cubic path between sorted points, strictly clamped within [minY, maxY]
 * so stacked areas never dip below baseline or overshoot ceiling.
 */
function buildMonotonePath(points, minY, maxY) {
  if (points.length === 0) return ''
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[Math.min(points.length - 1, i + 2)]

    const dx12 = p2.x - p1.x
    const m1 = i === 0 ? (p2.y - p1.y) : (p2.y - p0.y) * 0.5
    const m2 = i === points.length - 2 ? (p2.y - p1.y) : (p3.y - p1.y) * 0.5
    const dy12 = p2.y - p1.y

    const s1 = dy12 === 0 || (m1 * dy12 < 0) ? 0 : m1
    const s2 = dy12 === 0 || (m2 * dy12 < 0) ? 0 : m2

    const cp1x = p1.x + dx12 / 3
    const cp1y = clamp(p1.y + s1 / 3, minY, maxY)
    const cp2x = p2.x - dx12 / 3
    const cp2y = clamp(p2.y - s2 / 3, minY, maxY)

    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
  }
  return d
}

function buildBandAreaPath(topPts, bottomPts, minY, maxY) {
  if (topPts.length === 0 || bottomPts.length === 0) return ''
  const upper = buildMonotonePath(topPts, minY, maxY)
  const reversedBottom = [...bottomPts].reverse()
  const lower = buildMonotonePath(reversedBottom, minY, maxY)
  return `${upper} L ${reversedBottom[0].x.toFixed(1)} ${reversedBottom[0].y.toFixed(1)} ${lower.slice(1)} Z`
}

const tooltipBoxStyle = {
  position: 'absolute',
  zIndex: 20,
  pointerEvents: 'none',
  padding: '7px 10px',
  borderRadius: 8,
  border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border-strong, rgba(0, 0, 0, 0.14)))',
  background: 'var(--fleet-menu-bg, var(--dsw-specific-menu, var(--fleet-card, #ffffff)))',
  color: CHART_COLORS.textPrimary,
  boxShadow: '0 6px 18px rgba(0, 0, 0, 0.12)',
  fontSize: 11.5,
  lineHeight: 1.45,
  whiteSpace: 'nowrap',
}

/* ============================================================================
 * 1. FleetStatusDonut
 * ============================================================================ */

export function FleetStatusDonut({
  statusCounts = null,
  panes = [],
  activeStatusFilter = null,
  onSelectStatus,
}) {
  const [hoveredKey, setHoveredKey] = useState(null)

  const counts = useMemo(() => {
    if (statusCounts && typeof statusCounts === 'object') {
      return {
        working: finite(statusCounts.working) ? Math.max(0, statusCounts.working) : 0,
        blocked: finite(statusCounts.blocked) ? Math.max(0, statusCounts.blocked) : 0,
        done: finite(statusCounts.done) ? Math.max(0, statusCounts.done) : 0,
        stalled: finite(statusCounts.stalled) ? Math.max(0, statusCounts.stalled) : 0,
        idle: finite(statusCounts.idle) ? Math.max(0, statusCounts.idle) : 0,
        offline: finite(statusCounts.offline) ? Math.max(0, statusCounts.offline) : 0,
      }
    }
    return deriveStatusCountsFromPanes(panes)
  }, [statusCounts, panes])

  const slices = useMemo(() => {
    const items = STATUS_ORDER.map((meta) => ({
      ...meta,
      count: counts[meta.key] || 0,
    }))
    const total = items.reduce((acc, item) => acc + item.count, 0)
    const radius = 50
    const circumference = 2 * Math.PI * radius
    const nonZeroCount = items.filter((i) => i.count > 0).length
    const gap = nonZeroCount > 1 ? 3 : 0

    let offset = 0
    const arcs = items.map((item) => {
      const share = total > 0 ? item.count / total : 0
      const rawLen = share * circumference
      const dashLen = item.count > 0 ? Math.max(3, rawLen - gap) : 0
      const arc = {
        ...item,
        share,
        percent: total > 0 ? Math.round(share * 100) : 0,
        dashLen,
        dashOffset: -offset,
      }
      offset += rawLen
      return arc
    })

    return { items: arcs, total, radius, circumference }
  }, [counts])

  const focusSlice = hoveredKey
    ? slices.items.find((s) => s.key === hoveredKey)
    : activeStatusFilter
      ? slices.items.find((s) => s.key === activeStatusFilter)
      : null

  const handleToggle = (key) => {
    if (typeof onSelectStatus !== 'function') return
    onSelectStatus(activeStatusFilter === key ? null : key)
  }

  return (
    <div className="dsh-fleet-chart-donut" style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
      <div className="dsh-fleet-chart-donut-ring" style={{ position: 'relative', width: 132, height: 132, flexShrink: 0 }}>
        <svg
          width="132"
          height="132"
          viewBox="0 0 132 132"
          role="img"
          aria-label={`舰队状态分布：共 ${slices.total} 个在线 Agent`}
          style={{ display: 'block', overflow: 'visible' }}
        >
          {/* Base track */}
          <circle
            cx="66"
            cy="66"
            r={slices.radius}
            fill="none"
            stroke={CHART_COLORS.grid}
            strokeWidth="12"
            strokeDasharray={slices.total === 0 ? '4 4' : undefined}
          />
          {/* Status arcs rotated so 12 o'clock is start */}
          <g transform="rotate(-90 66 66)">
            {slices.items.map((arc) => {
              if (arc.count <= 0) return null
              const isHovered = hoveredKey === arc.key
              const isSelected = activeStatusFilter === arc.key
              const isDimmed = Boolean(
                (hoveredKey && !isHovered) ||
                (!hoveredKey && activeStatusFilter && !isSelected),
              )
              return (
                <circle
                  key={arc.key}
                  cx="66"
                  cy="66"
                  r={slices.radius}
                  fill="none"
                  stroke={arc.color}
                  strokeWidth={isHovered || isSelected ? 15 : 12}
                  strokeDasharray={`${arc.dashLen.toFixed(2)} ${slices.circumference.toFixed(2)}`}
                  strokeDashoffset={arc.dashOffset.toFixed(2)}
                  strokeLinecap="butt"
                  opacity={isDimmed ? 0.34 : 0.94}
                  role={onSelectStatus ? 'button' : undefined}
                  tabIndex={onSelectStatus ? 0 : undefined}
                  aria-label={`${arc.label} ${arc.count} (${arc.percent}%)`}
                  aria-pressed={onSelectStatus ? isSelected : undefined}
                  onMouseEnter={() => setHoveredKey(arc.key)}
                  onMouseLeave={() => setHoveredKey(null)}
                  onFocus={() => setHoveredKey(arc.key)}
                  onBlur={() => setHoveredKey(null)}
                  onClick={() => handleToggle(arc.key)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      handleToggle(arc.key)
                    }
                  }}
                  style={{
                    cursor: onSelectStatus ? 'pointer' : 'default',
                    transition: 'stroke-width 140ms ease, opacity 140ms ease',
                    outline: 'none',
                  }}
                />
              )
            })}
          </g>
        </svg>

        {/* Centered numeric readout */}
        <div
          className="dsh-fleet-chart-donut-center"
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
            textAlign: 'center',
          }}
        >
          <span
            className="dsh-fleet-num"
            style={{
              fontSize: 24,
              fontWeight: 620,
              lineHeight: 1.1,
              letterSpacing: '-0.02em',
              color: focusSlice ? focusSlice.color : CHART_COLORS.textPrimary,
            }}
          >
            {focusSlice ? focusSlice.count : slices.total}
          </span>
          <span style={{ fontSize: 11, color: CHART_COLORS.textTertiary, marginTop: 2 }}>
            {focusSlice ? `${focusSlice.label} · ${focusSlice.percent}%` : (slices.total === 0 ? '暂无在线' : '在线 Agent')}
          </span>
        </div>
      </div>

      {/* Hover-linked interactive legend */}
      <div
        className="dsh-fleet-chart-donut-legend"
        style={{
          flex: '1 1 130px',
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
        }}
      >
        {slices.items.map((item) => {
          const isHovered = hoveredKey === item.key
          const isSelected = activeStatusFilter === item.key
          const interactive = typeof onSelectStatus === 'function'
          return (
            <button
              key={item.key}
              type="button"
              className={`dsh-fleet-chart-legend-row${isSelected ? ' dsh-fleet-chart-legend-row--active' : ''}`}
              disabled={!interactive && item.count === 0}
              aria-pressed={interactive ? isSelected : undefined}
              onMouseEnter={() => setHoveredKey(item.key)}
              onMouseLeave={() => setHoveredKey(null)}
              onFocus={() => setHoveredKey(item.key)}
              onBlur={() => setHoveredKey(null)}
              onClick={() => handleToggle(item.key)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                width: '100%',
                padding: '4px 8px',
                borderRadius: 6,
                border: isSelected
                  ? `0.5px solid color-mix(in srgb, ${item.color} 50%, transparent)`
                  : '0.5px solid transparent',
                background: isSelected
                  ? `color-mix(in srgb, ${item.color} 10%, transparent)`
                  : isHovered
                    ? 'var(--fleet-bg-hover, rgba(0, 0, 0, 0.04))'
                    : 'transparent',
                color: CHART_COLORS.textPrimary,
                fontSize: 12,
                cursor: interactive ? 'pointer' : 'default',
                textAlign: 'left',
                opacity: item.count === 0 && !isSelected ? 0.55 : 1,
                transition: 'background 120ms ease, border-color 120ms ease',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: item.color,
                    flexShrink: 0,
                  }}
                />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {item.label}
                </span>
              </span>
              <span className="dsh-fleet-num" style={{ display: 'inline-flex', alignItems: 'baseline', gap: 6, flexShrink: 0 }}>
                <strong style={{ fontWeight: 580, fontSize: 12 }}>{item.count}</strong>
                <span style={{ fontSize: 10.5, color: CHART_COLORS.textTertiary, minWidth: 28, textAlign: 'right' }}>
                  {item.percent}%
                </span>
              </span>
            </button>
          )
        })}
        {counts.offline > 0 && (
          <div style={{ padding: '2px 8px 0', fontSize: 11, color: CHART_COLORS.textTertiary }} className="dsh-fleet-num">
            离线节点：{counts.offline}
          </div>
        )}
      </div>

      {/* Floating hover callout */}
      {hoveredKey && focusSlice && (
        <div
          className="dsh-fleet-chart-tooltip"
          role="status"
          style={{
            ...tooltipBoxStyle,
            top: 4,
            right: 4,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 580 }}>
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: focusSlice.color }} />
            <span>{focusSlice.label}</span>
          </div>
          <div className="dsh-fleet-num" style={{ color: CHART_COLORS.textSecondary, marginTop: 2 }}>
            {focusSlice.count} / {slices.total} 个 Agent（{focusSlice.percent}%）
          </div>
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * 2. ActivityAreaChart (60-minute 3-series smooth stacked area chart)
 * ============================================================================ */

export function ActivityAreaChart({ series = [], width = 560, height = 168 }) {
  const uid = useId().replace(/:/g, '')
  const [hoveredIdx, setHoveredIdx] = useState(null)

  const normalized = useMemo(() => {
    if (!Array.isArray(series) || series.length === 0) return []
    return series.map((item, idx) => {
      if (typeof item === 'number') {
        return { idx, at: null, working: Math.max(0, item), blocked: 0, done: 0 }
      }
      const blocked = finite(item?.blocked) ? Math.max(0, item.blocked) : 0
      const done = finite(item?.done) ? Math.max(0, item.done) : 0
      const working = finite(item?.working)
        ? Math.max(0, item.working)
        : finite(item?.active)
          ? Math.max(0, item.active - blocked)
          : 0
      return {
        idx,
        at: finite(item?.at) ? item.at : (finite(item?.from) ? item.from : null),
        working,
        blocked,
        done,
      }
    })
  }, [series])

  const layout = useMemo(() => {
    const padL = 28
    const padR = 12
    const padT = 12
    const padB = 24
    const innerW = Math.max(40, width - padL - padR)
    const innerH = Math.max(40, height - padT - padB)
    const count = normalized.length
    const maxRaw = normalized.reduce((m, d) => Math.max(m, d.done + d.working + d.blocked), 0)
    const maxYVal = Math.max(2, Math.ceil(maxRaw / 2) * 2)

    const yFor = (val) => padT + innerH - (val / maxYVal) * innerH
    const xFor = (i) => (count > 1 ? padL + (i / (count - 1)) * innerW : padL + innerW / 2)
    const baseY = padT + innerH

    const basePts = normalized.map((_, i) => ({ x: xFor(i), y: baseY }))
    const donePts = normalized.map((d, i) => ({ x: xFor(i), y: yFor(d.done) }))
    const workPts = normalized.map((d, i) => ({ x: xFor(i), y: yFor(d.done + d.working) }))
    const blockPts = normalized.map((d, i) => ({ x: xFor(i), y: yFor(d.done + d.working + d.blocked) }))

    const yTicks = [0, Math.round(maxYVal / 2), maxYVal]

    return {
      padL,
      padR,
      padT,
      padB,
      innerW,
      innerH,
      baseY,
      maxYVal,
      yTicks,
      yFor,
      xFor,
      basePts,
      donePts,
      workPts,
      blockPts,
      doneArea: buildBandAreaPath(donePts, basePts, padT, baseY),
      workArea: buildBandAreaPath(workPts, donePts, padT, baseY),
      blockArea: buildBandAreaPath(blockPts, workPts, padT, baseY),
      doneLine: buildMonotonePath(donePts, padT, baseY),
      workLine: buildMonotonePath(workPts, padT, baseY),
      blockLine: buildMonotonePath(blockPts, padT, baseY),
    }
  }, [normalized, width, height])

  if (normalized.length === 0) {
    return (
      <div className="dsh-fleet-chart-empty" style={{ padding: '28px 12px', textAlign: 'center', fontSize: 12, color: CHART_COLORS.textTertiary }}>
        暂无 60 分钟活跃趋势数据
      </div>
    )
  }

  const hovered = hoveredIdx !== null ? normalized[hoveredIdx] : null
  const hoveredX = hoveredIdx !== null ? layout.xFor(hoveredIdx) : 0
  const tooltipLeftPct = hoveredIdx !== null
    ? clamp((hoveredX / width) * 100, 6, 94)
    : 50
  const alignRight = tooltipLeftPct > 62

  const handlePointer = (e) => {
    const svg = e.currentTarget
    const rect = svg.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    const relX = ((e.clientX - rect.left) / rect.width) * width
    const ratio = clamp((relX - layout.padL) / layout.innerW, 0, 1)
    const idx = Math.round(ratio * (normalized.length - 1))
    setHoveredIdx(clamp(idx, 0, normalized.length - 1))
  }

  const xLabels = (() => {
    const n = normalized.length
    const indices = [0, Math.floor((n - 1) * 0.25), Math.floor((n - 1) * 0.5), Math.floor((n - 1) * 0.75), n - 1]
    const fallback = ['-60m', '-45m', '-30m', '-15m', '现在']
    return indices.map((idx, pos) => {
      const at = normalized[idx]?.at
      const label = pos === 4
        ? '现在'
        : finite(at)
          ? formatClock(at)
          : fallback[pos]
      return { x: layout.xFor(idx), label, anchor: pos === 0 ? 'start' : pos === 4 ? 'end' : 'middle' }
    })
  })()

  return (
    <div className="dsh-fleet-chart-area" style={{ position: 'relative', width: '100%' }}>
      {/* Series legend */}
      <div
        className="dsh-fleet-chart-area-legend"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: 12,
          marginBottom: 4,
          fontSize: 11,
          color: CHART_COLORS.textSecondary,
        }}
      >
        {[
          { key: 'working', label: '运行中', color: CHART_COLORS.working },
          { key: 'blocked', label: '待审批', color: CHART_COLORS.blocked },
          { key: 'done', label: '已完成', color: CHART_COLORS.done },
        ].map((s) => (
          <span key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: s.color }} />
            <span>{s.label}</span>
          </span>
        ))}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        height={height}
        role="img"
        aria-label="最近 60 分钟三序列堆叠活跃面积图"
        onMouseMove={handlePointer}
        onMouseLeave={() => setHoveredIdx(null)}
        style={{ display: 'block', overflow: 'visible', cursor: 'crosshair' }}
      >
        <defs>
          <linearGradient id={`${uid}-done`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={CHART_COLORS.done} stopOpacity="0.28" />
            <stop offset="100%" stopColor={CHART_COLORS.done} stopOpacity="0.04" />
          </linearGradient>
          <linearGradient id={`${uid}-working`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={CHART_COLORS.working} stopOpacity="0.32" />
            <stop offset="100%" stopColor={CHART_COLORS.working} stopOpacity="0.06" />
          </linearGradient>
          <linearGradient id={`${uid}-blocked`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={CHART_COLORS.blocked} stopOpacity="0.38" />
            <stop offset="100%" stopColor={CHART_COLORS.blocked} stopOpacity="0.08" />
          </linearGradient>
        </defs>

        {/* Horizontal dashed gridlines & Y ticks */}
        {layout.yTicks.map((val) => {
          const y = layout.yFor(val)
          return (
            <g key={val}>
              <line
                x1={layout.padL}
                y1={y}
                x2={width - layout.padR}
                y2={y}
                stroke={CHART_COLORS.grid}
                strokeWidth="1"
                strokeDasharray={val === 0 ? undefined : '3 3'}
              />
              <text
                x={layout.padL - 6}
                y={y + 3.5}
                textAnchor="end"
                fontSize="10"
                fill={CHART_COLORS.textTertiary}
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {val}
              </text>
            </g>
          )
        })}

        {/* Stacked areas: Done (base) -> Working (middle) -> Blocked (top) */}
        <path d={layout.doneArea} fill={`url(#${uid}-done)`} />
        <path d={layout.workArea} fill={`url(#${uid}-working)`} />
        <path d={layout.blockArea} fill={`url(#${uid}-blocked)`} />

        {/* Crisp top stroke lines */}
        <path d={layout.doneLine} fill="none" stroke={CHART_COLORS.done} strokeWidth="1.5" strokeLinecap="round" />
        <path d={layout.workLine} fill="none" stroke={CHART_COLORS.working} strokeWidth="1.7" strokeLinecap="round" />
        <path d={layout.blockLine} fill="none" stroke={CHART_COLORS.blocked} strokeWidth="1.6" strokeLinecap="round" />

        {/* X axis labels */}
        {xLabels.map((tick, i) => (
          <text
            key={i}
            x={tick.x}
            y={height - 6}
            textAnchor={tick.anchor}
            fontSize="10"
            fill={CHART_COLORS.textTertiary}
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            {tick.label}
          </text>
        ))}

        {/* Interactive vertical crosshair + focus dots */}
        {hoveredIdx !== null && (
          <g>
            <line
              x1={hoveredX}
              y1={layout.padT}
              x2={hoveredX}
              y2={layout.baseY}
              stroke={CHART_COLORS.textTertiary}
              strokeWidth="1"
              strokeDasharray="2.5 2.5"
            />
            {[
              { pt: layout.donePts[hoveredIdx], color: CHART_COLORS.done },
              { pt: layout.workPts[hoveredIdx], color: CHART_COLORS.working },
              { pt: layout.blockPts[hoveredIdx], color: CHART_COLORS.blocked },
            ].map((m, i) => (
              <circle
                key={i}
                cx={m.pt.x}
                cy={m.pt.y}
                r="3.2"
                fill={m.color}
                stroke="var(--fleet-bg, #ffffff)"
                strokeWidth="1.5"
              />
            ))}
          </g>
        )}
      </svg>

      {/* Floating crosshair tooltip */}
      {hovered && (
        <div
          className="dsh-fleet-chart-tooltip dsh-fleet-num"
          role="status"
          style={{
            ...tooltipBoxStyle,
            top: 26,
            left: alignRight ? undefined : `calc(${tooltipLeftPct}% + 10px)`,
            right: alignRight ? `calc(${100 - tooltipLeftPct}% + 10px)` : undefined,
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: 3, color: CHART_COLORS.textPrimary }}>
            {finite(hovered.at) ? formatClock(hovered.at) : `时段 #${hovered.idx + 1}`}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
              <span style={{ color: CHART_COLORS.working }}>运行中</span>
              <strong>{hovered.working}</strong>
            </span>
            <span style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
              <span style={{ color: CHART_COLORS.blocked }}>待审批</span>
              <strong>{hovered.blocked}</strong>
            </span>
            <span style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
              <span style={{ color: CHART_COLORS.done }}>已完成</span>
              <strong>{hovered.done}</strong>
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * 3. TokenCacheBarChart
 * ============================================================================ */

function normalizeUsageLeader(item, idx) {
  if (!item || typeof item !== 'object') return null
  const u = item.usage && typeof item.usage === 'object' ? item.usage : item
  const cacheRead = finite(u.cacheReadTokens) ? Math.max(0, u.cacheReadTokens) : (finite(u.cacheRead) ? Math.max(0, u.cacheRead) : 0)
  const uncachedInput = finite(u.uncachedInputTokens) ? Math.max(0, u.uncachedInputTokens) : (finite(u.uncachedInput) ? Math.max(0, u.uncachedInput) : 0)
  const cacheWrite = finite(u.cacheWriteTokens) ? Math.max(0, u.cacheWriteTokens) : (finite(u.cacheWrite) ? Math.max(0, u.cacheWrite) : 0)
  const output = finite(u.outputTokens) ? Math.max(0, u.outputTokens) : (finite(u.output) ? Math.max(0, u.output) : 0)
  const sum = cacheRead + uncachedInput + cacheWrite + output
  const total = finite(u.totalTokens) ? Math.max(sum, u.totalTokens) : sum
  if (total <= 0) return null

  const denom = uncachedInput + cacheRead + cacheWrite
  const cacheHitPercent = finite(u.cacheHitPercent)
    ? u.cacheHitPercent
    : denom > 0
      ? Math.round((cacheRead / denom) * 1000) / 10
      : null

  const paneId = item.paneId || item.id || `usage-${idx}`
  return {
    paneId,
    label: item.sessionTitle || item.label || item.title || item.name || paneId,
    kind: item.agentKind || item.kind || item.agent?.kind || null,
    isBot: Boolean(item.isBot || String(paneId).startsWith('bot:')),
    isRemote: Boolean(item.isRemote || String(paneId).startsWith('m:')),
    cacheRead,
    uncachedInput,
    cacheWrite,
    output,
    total,
    cacheHitPercent,
  }
}

export function TokenCacheBarChart({
  usageLeaders = [],
  paneById = null,
  now = Date.now(),
  onSelectPane,
  onPinRight,
  onOpenTerminal,
}) {
  const [hoveredId, setHoveredId] = useState(null)

  const rows = useMemo(() => {
    if (!Array.isArray(usageLeaders)) return []
    return usageLeaders
      .map(normalizeUsageLeader)
      .filter(Boolean)
      .sort((a, b) => b.total - a.total)
      .slice(0, 8)
  }, [usageLeaders])

  const maxTotal = useMemo(
    () => rows.reduce((m, r) => Math.max(m, r.total), 1),
    [rows],
  )

  const hoveredRow = hoveredId ? rows.find((r) => r.paneId === hoveredId) : null

  if (rows.length === 0) {
    return (
      <div className="dsh-fleet-chart-empty" style={{ padding: '24px 12px', textAlign: 'center', fontSize: 12, color: CHART_COLORS.textTertiary }}>
        <div>暂无 Token 与缓存遥测记录</div>
        <div style={{ fontSize: 11, marginTop: 4 }}>
          当活跃会话产生真实 Transcript usage 记录后，这里将自动呈现缓存命中与 Token 构成排行。
        </div>
      </div>
    )
  }

  return (
    <div className="dsh-fleet-chart-tokens" style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* Compact legend */}
      <div
        className="dsh-fleet-chart-tokens-legend"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
          fontSize: 11,
          color: CHART_COLORS.textSecondary,
        }}
      >
        {[
          { label: '缓存命中', color: CHART_COLORS.cacheRead },
          { label: '未缓存输入', color: CHART_COLORS.uncachedInput },
          { label: '输出', color: CHART_COLORS.output },
        ].map((item) => (
          <span key={item.label} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: item.color }} />
            <span>{item.label}</span>
          </span>
        ))}
      </div>

      {/* Rows */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {rows.map((row) => {
          const scale = (row.total / maxTotal) * 100
          const denom = Math.max(1, row.cacheRead + row.uncachedInput + row.cacheWrite + row.output)
          const wCacheRead = (row.cacheRead / denom) * scale
          const wUncached = ((row.uncachedInput + row.cacheWrite) / denom) * scale
          const wOutput = (row.output / denom) * scale
          const isHovered = hoveredId === row.paneId
          const clickable = typeof onSelectPane === 'function'
          const hitPct = row.cacheHitPercent
          const hitTone = hitPct === null
            ? 'neutral'
            : hitPct >= 70
              ? 'high'
              : hitPct >= 35
                ? 'mid'
                : 'low'

          const matchedPane = paneById instanceof Map ? paneById.get(row.paneId) : null
          const rowButton = (
            <button
              key={row.paneId}
              type="button"
              className={`dsh-fleet-chart-token-row${isHovered ? ' dsh-fleet-chart-token-row--hover' : ''}`}
              onClick={() => clickable && onSelectPane(row.paneId)}
              onMouseEnter={() => setHoveredId(row.paneId)}
              onMouseLeave={() => setHoveredId(null)}
              onFocus={() => setHoveredId(row.paneId)}
              onBlur={() => setHoveredId(null)}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                width: '100%',
                padding: '6px 8px',
                borderRadius: 8,
                border: '0.5px solid transparent',
                background: isHovered
                  ? 'var(--fleet-bg-hover, rgba(0, 0, 0, 0.04))'
                  : 'var(--fleet-bg-elev, transparent)',
                color: CHART_COLORS.textPrimary,
                textAlign: 'left',
                cursor: clickable ? 'pointer' : 'default',
                transition: 'background 120ms ease',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%', minWidth: 0 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flex: '1 1 auto' }}>
                  <AgentGlyph kind={row.kind} isBot={row.isBot} isRemote={row.isRemote} size={14} />
                  <span
                    title={row.label}
                    style={{
                      fontSize: 12,
                      fontWeight: 540,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {row.label}
                  </span>
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  {hitPct !== null && (
                    <span
                      className={`dsh-fleet-chart-cache-pill dsh-fleet-chart-cache-pill--${hitTone} dsh-fleet-num`}
                      style={{
                        fontSize: 10.5,
                        padding: '1px 6px',
                        borderRadius: 999,
                        border: '0.5px solid',
                        color: hitTone === 'high'
                          ? CHART_COLORS.done
                          : hitTone === 'low'
                            ? CHART_COLORS.blocked
                            : CHART_COLORS.textSecondary,
                        borderColor: hitTone === 'high'
                          ? `color-mix(in srgb, ${CHART_COLORS.done} 36%, transparent)`
                          : hitTone === 'low'
                            ? `color-mix(in srgb, ${CHART_COLORS.blocked} 40%, transparent)`
                            : CHART_COLORS.grid,
                        background: hitTone === 'high'
                          ? `color-mix(in srgb, ${CHART_COLORS.done} 9%, transparent)`
                          : hitTone === 'low'
                            ? `color-mix(in srgb, ${CHART_COLORS.blocked} 9%, transparent)`
                            : 'transparent',
                      }}
                    >
                      缓存命中 {Math.round(hitPct)}%
                    </span>
                  )}
                  <span className="dsh-fleet-num" style={{ fontSize: 11.5, fontWeight: 560, color: CHART_COLORS.textSecondary, minWidth: 42, textAlign: 'right' }}>
                    {formatCompactTokens(row.total)}
                  </span>
                </span>
              </div>

              {/* Stacked SVG bar */}
              <svg
                viewBox="0 0 100 7"
                width="100%"
                height="7"
                preserveAspectRatio="none"
                aria-hidden="true"
                style={{ display: 'block', borderRadius: 4, overflow: 'hidden', background: 'var(--fleet-bg-subtle, rgba(0, 0, 0, 0.05))' }}
              >
                {wCacheRead > 0 && (
                  <rect x="0" y="0" width={wCacheRead.toFixed(2)} height="7" fill={CHART_COLORS.cacheRead} fillOpacity="0.88" />
                )}
                {wUncached > 0 && (
                  <rect x={wCacheRead.toFixed(2)} y="0" width={wUncached.toFixed(2)} height="7" fill={CHART_COLORS.uncachedInput} fillOpacity="0.88" />
                )}
                {wOutput > 0 && (
                  <rect x={(wCacheRead + wUncached).toFixed(2)} y="0" width={wOutput.toFixed(2)} height="7" fill={CHART_COLORS.output} fillOpacity="0.88" />
                )}
              </svg>
            </button>
          )

          return matchedPane ? (
            <WithTaskHover
              key={row.paneId}
              pane={matchedPane}
              now={now}
              onSelect={onSelectPane}
              onPinRight={onPinRight}
              onOpenTerminal={onOpenTerminal}
              placement="right"
            >
              {rowButton}
            </WithTaskHover>
          ) : rowButton
        })}
      </div>

      {/* Hover callout */}
      {hoveredRow && (
        <div
          className="dsh-fleet-chart-tooltip dsh-fleet-num"
          role="status"
          style={{ ...tooltipBoxStyle, top: 0, right: 0 }}
        >
          <div style={{ fontWeight: 600, marginBottom: 3 }}>{hoveredRow.label}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
              <span style={{ color: CHART_COLORS.cacheRead }}>缓存命中</span>
              <strong>{formatExactTokens(hoveredRow.cacheRead)}</strong>
            </span>
            <span style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
              <span style={{ color: CHART_COLORS.uncachedInput }}>未缓存输入</span>
              <strong>{formatExactTokens(hoveredRow.uncachedInput)}</strong>
            </span>
            {hoveredRow.cacheWrite > 0 && (
              <span style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
                <span style={{ color: CHART_COLORS.cacheWrite }}>缓存写入</span>
                <strong>{formatExactTokens(hoveredRow.cacheWrite)}</strong>
              </span>
            )}
            <span style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
              <span style={{ color: CHART_COLORS.output }}>输出</span>
              <strong>{formatExactTokens(hoveredRow.output)}</strong>
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * 4. MachineLoadChart
 * ============================================================================ */

function normalizeMachine(m, idx) {
  if (!m || typeof m !== 'object') return null
  const isLocal = Boolean(m.isLocal || m.id === 'local' || m.label === 'local' || m.label === '本机')
  const rawLabel = m.label || m.id || (isLocal ? '本机' : `host-${idx + 1}`)
  const displayLabel = isLocal && rawLabel === 'local' ? '本机' : rawLabel
  const key = isLocal ? 'local' : rawLabel
  const total = finite(m.total) ? m.total : (finite(m.paneCount) ? m.paneCount : 0)
  const working = finite(m.working) ? m.working : (finite(m.activeCount) ? m.activeCount : 0)
  const blocked = finite(m.blocked) ? m.blocked : 0
  const status = m.status || (isLocal ? 'connected' : (m.reachable === false ? 'offline' : 'connected'))
  return {
    key,
    label: displayLabel,
    isLocal,
    status,
    latencyMs: finite(m.latencyMs) ? Math.round(m.latencyMs) : null,
    total: Math.max(0, total),
    working: Math.max(0, working),
    blocked: Math.max(0, blocked),
    readOnly: Boolean(m.readOnly),
    transport: m.transport || (isLocal ? 'local' : null),
  }
}

function machineDotColor(status) {
  if (status === 'connected' || status === 'online' || status === 'ready') return CHART_COLORS.done
  if (status === 'connecting' || status === 'degraded') return CHART_COLORS.blocked
  return CHART_COLORS.stalled
}

function machineStatusLabel(status) {
  if (status === 'connected' || status === 'online' || status === 'ready') return '已连接'
  if (status === 'connecting') return '连接中'
  if (status === 'degraded') return '降级'
  return '离线'
}

export function MachineLoadChart({
  machines = [],
  activeMachineFilter = null,
  onSelectMachine,
}) {
  const [hoveredKey, setHoveredKey] = useState(null)

  const items = useMemo(() => {
    if (!Array.isArray(machines)) return []
    return machines.map(normalizeMachine).filter(Boolean)
  }, [machines])

  const maxTotal = useMemo(
    () => items.reduce((m, item) => Math.max(m, item.total), 1),
    [items],
  )

  const hoveredItem = hoveredKey ? items.find((m) => m.key === hoveredKey) : null

  if (items.length === 0) {
    return (
      <div className="dsh-fleet-chart-empty" style={{ padding: '24px 12px', textAlign: 'center', fontSize: 12, color: CHART_COLORS.textTertiary }}>
        暂无主机节点信息
      </div>
    )
  }

  return (
    <div className="dsh-fleet-chart-machines" style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 6 }}>
      {items.map((m) => {
        const isSelected = activeMachineFilter === m.key
        const isHovered = hoveredKey === m.key
        const clickable = typeof onSelectMachine === 'function'
        const dotColor = machineDotColor(m.status)
        const totalPct = (m.total / maxTotal) * 100
        const workingPct = m.total > 0 ? (Math.min(m.working, m.total) / maxTotal) * 100 : 0
        const blockedPct = m.total > 0 ? (Math.min(m.blocked, Math.max(0, m.total - m.working)) / maxTotal) * 100 : 0
        const restPct = Math.max(0, totalPct - workingPct - blockedPct)

        return (
          <button
            key={m.key}
            type="button"
            className={`dsh-fleet-chart-machine-row${isSelected ? ' dsh-fleet-chart-machine-row--active' : ''}`}
            aria-pressed={clickable ? isSelected : undefined}
            onClick={() => clickable && onSelectMachine(isSelected ? null : m.key)}
            onMouseEnter={() => setHoveredKey(m.key)}
            onMouseLeave={() => setHoveredKey(null)}
            onFocus={() => setHoveredKey(m.key)}
            onBlur={() => setHoveredKey(null)}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
              width: '100%',
              padding: '7px 9px',
              borderRadius: 8,
              border: isSelected
                ? '0.5px solid var(--fleet-border-selected, #3964fe)'
                : '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
              background: isSelected
                ? 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 8%, var(--fleet-bg))'
                : isHovered
                  ? 'var(--fleet-bg-hover, rgba(0, 0, 0, 0.04))'
                  : 'var(--fleet-bg-elev, transparent)',
              color: CHART_COLORS.textPrimary,
              textAlign: 'left',
              cursor: clickable ? 'pointer' : 'default',
              transition: 'background 120ms ease, border-color 120ms ease',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%', minWidth: 0 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: dotColor,
                    flexShrink: 0,
                  }}
                />
                <IconServer size={13} style={{ color: CHART_COLORS.textSecondary }} />
                <strong style={{ fontSize: 12.5, fontWeight: 560, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {m.label}
                </strong>
                {m.readOnly && (
                  <span className="dsh-fleet-pill" style={{ fontSize: 10, padding: '0 5px' }}>
                    <IconLock size={10} />
                    <span>只读</span>
                  </span>
                )}
              </span>

              <span className="dsh-fleet-num" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 11, color: CHART_COLORS.textSecondary, flexShrink: 0 }}>
                <span>
                  运行 <strong style={{ color: CHART_COLORS.working }}>{m.working}</strong> / {m.total}
                </span>
                <span
                  style={{
                    minWidth: 44,
                    textAlign: 'right',
                    color: m.status === 'offline' ? CHART_COLORS.stalled : CHART_COLORS.textTertiary,
                  }}
                >
                  {m.status === 'offline'
                    ? '离线'
                    : m.latencyMs !== null
                      ? `${m.latencyMs}ms`
                      : (m.isLocal ? '本机' : '在线')}
                </span>
              </span>
            </div>

            {/* Horizontal load ratio SVG bar */}
            <svg
              viewBox="0 0 100 6"
              width="100%"
              height="6"
              preserveAspectRatio="none"
              aria-hidden="true"
              style={{ display: 'block', borderRadius: 3, overflow: 'hidden', background: 'var(--fleet-bg-subtle, rgba(0, 0, 0, 0.05))' }}
            >
              {workingPct > 0 && (
                <rect x="0" y="0" width={workingPct.toFixed(2)} height="6" fill={CHART_COLORS.working} fillOpacity="0.9" />
              )}
              {blockedPct > 0 && (
                <rect x={workingPct.toFixed(2)} y="0" width={blockedPct.toFixed(2)} height="6" fill={CHART_COLORS.blocked} fillOpacity="0.9" />
              )}
              {restPct > 0 && (
                <rect x={(workingPct + blockedPct).toFixed(2)} y="0" width={restPct.toFixed(2)} height="6" fill={CHART_COLORS.idle} fillOpacity="0.35" />
              )}
            </svg>
          </button>
        )
      })}

      {/* Hover callout */}
      {hoveredItem && (
        <div
          className="dsh-fleet-chart-tooltip dsh-fleet-num"
          role="status"
          style={{ ...tooltipBoxStyle, bottom: 4, right: 4 }}
        >
          <div style={{ fontWeight: 600, marginBottom: 2 }}>
            {hoveredItem.label} · {machineStatusLabel(hoveredItem.status)}
          </div>
          <div style={{ color: CHART_COLORS.textSecondary }}>
            在线 {hoveredItem.total} · 运行 {hoveredItem.working} · 待审 {hoveredItem.blocked}
            {hoveredItem.latencyMs !== null ? ` · 延迟 ${hoveredItem.latencyMs}ms` : ''}
          </div>
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * 5. FleetVelocityStrip (V7: Active Throughput, Cache Efficiency & Completion Health)
 * ============================================================================ */

export function FleetVelocityStrip({ panes = [], telemetry = null, now = Date.now() }) {
  const [hoveredSeg, setHoveredSeg] = useState(null)

  const summary = useMemo(() => {
    const agentPanes = (Array.isArray(panes) ? panes : []).filter((p) => p && p.agent !== null)
    const derived = deriveStatusCountsFromPanes(agentPanes, now)
    const sc = telemetry?.statusCounts && typeof telemetry.statusCounts === 'object' ? telemetry.statusCounts : null

    const working = finite(sc?.working) ? Math.max(0, sc.working) : derived.working
    const blocked = finite(sc?.blocked) ? Math.max(0, sc.blocked) : derived.blocked
    const done = finite(sc?.done) ? Math.max(0, sc.done) : derived.done
    const stalled = finite(sc?.stalled) ? Math.max(0, sc.stalled) : derived.stalled
    const idle = finite(sc?.idle) ? Math.max(0, sc.idle) : derived.idle
    const total = working + blocked + done + stalled + idle

    let maxBlockedMs = finite(telemetry?.kpis?.longestBlockedMs) ? Math.max(0, telemetry.kpis.longestBlockedMs) : 0
    if (maxBlockedMs === 0) {
      for (const p of agentPanes) {
        if (p.status === 'blocked' && finite(p.stateSince)) {
          maxBlockedMs = Math.max(maxBlockedMs, Math.max(0, now - p.stateSince))
        }
      }
    }

    // Weighted cache hit efficiency from telemetry.usageLeaders or panes
    let cacheReadSum = 0
    let cacheDenomSum = 0
    let totalTurns = 0
    let swarmCount = 0
    let swarmWorkersTotal = 0

    const leaders = Array.isArray(telemetry?.usageLeaders) && telemetry.usageLeaders.length > 0
      ? telemetry.usageLeaders
      : agentPanes.map((p) => ({ usage: p.metrics?.usage || p.usage || null, turns: p.metrics?.turns }))

    for (const item of leaders) {
      const u = item?.usage && typeof item.usage === 'object' ? item.usage : item
      if (!u || typeof u !== 'object') continue
      const cr = finite(u.cacheReadTokens) ? Math.max(0, u.cacheReadTokens) : (finite(u.cacheRead) ? Math.max(0, u.cacheRead) : 0)
      const uc = finite(u.uncachedInputTokens) ? Math.max(0, u.uncachedInputTokens) : (finite(u.uncachedInput) ? Math.max(0, u.uncachedInput) : 0)
      const cw = finite(u.cacheWriteTokens) ? Math.max(0, u.cacheWriteTokens) : (finite(u.cacheWrite) ? Math.max(0, u.cacheWrite) : 0)
      cacheReadSum += cr
      cacheDenomSum += cr + uc + cw
      if (finite(item.turns)) totalTurns += Math.max(0, item.turns)
      else if (finite(u.turns)) totalTurns += Math.max(0, u.turns)
    }

    for (const p of agentPanes) {
      const sw = p.swarm || p.metrics?.swarm
      if (sw && typeof sw === 'object') {
        swarmCount += 1
        if (Array.isArray(sw.workers)) swarmWorkersTotal += sw.workers.length
      }
      if (totalTurns === 0 && finite(p.completionSeq) && p.completionSeq > 0) {
        totalTurns += p.completionSeq
      }
    }

    const cacheEfficiencyPct = cacheDenomSum > 0 ? Math.round((cacheReadSum / cacheDenomSum) * 100) : null
    const healthyCount = done + working + idle
    const healthScore = total > 0 ? Math.round((healthyCount / total) * 100) : null

    return {
      total,
      working,
      blocked,
      done,
      stalled,
      idle,
      maxBlockedMs,
      cacheEfficiencyPct,
      totalTurns,
      swarmCount,
      swarmWorkersTotal,
      healthScore,
    }
  }, [panes, telemetry, now])

  const segments = useMemo(() => {
    const raw = [
      { key: 'done', label: '已完成', count: summary.done, color: CHART_COLORS.done },
      { key: 'working', label: '运行中', count: summary.working, color: CHART_COLORS.working },
      { key: 'blocked', label: '待审批', count: summary.blocked, color: CHART_COLORS.blocked },
      { key: 'stalled', label: '停滞', count: summary.stalled, color: CHART_COLORS.stalled },
      { key: 'idle', label: '空闲', count: summary.idle, color: CHART_COLORS.idle },
    ]
    const total = raw.reduce((acc, s) => acc + s.count, 0)
    let cursor = 0
    const laid = raw.map((s) => {
      const pct = total > 0 ? (s.count / total) * 100 : 0
      const seg = { ...s, x: cursor, width: pct, percent: Math.round(pct) }
      cursor += pct
      return seg
    })
    return { items: laid, total }
  }, [summary])

  const hasWait = summary.maxBlockedMs > 0
  const hoveredItem = hoveredSeg ? segments.items.find((s) => s.key === hoveredSeg) : null

  return (
    <div className="dsh-fleet-chart-velocity-strip" style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: CHART_COLORS.textPrimary }}>
            舰队吞吐与完成健康
          </span>
          <span
            className="dsh-fleet-num"
            style={{
              fontSize: 12.5,
              fontWeight: 620,
              color: summary.healthScore === null
                ? CHART_COLORS.textTertiary
                : summary.healthScore >= 80
                  ? CHART_COLORS.done
                  : summary.healthScore >= 55
                    ? CHART_COLORS.blocked
                    : CHART_COLORS.stalled,
            }}
          >
            {summary.healthScore === null ? '暂无活跃会话' : `健康度 ${summary.healthScore}%`}
          </span>
          <span className="dsh-fleet-num" style={{ fontSize: 11.5, color: CHART_COLORS.textSecondary }}>
            活跃吞吐 {summary.working}/{summary.total}
            {summary.done > 0 ? ` · 完成 ${summary.done}` : ''}
            {summary.totalTurns > 0 ? ` · ${summary.totalTurns} 轮` : ''}
          </span>
          {summary.cacheEfficiencyPct !== null && (
            <span
              className="dsh-fleet-pill dsh-fleet-num"
              style={{
                color: summary.cacheEfficiencyPct >= 70 ? CHART_COLORS.done : CHART_COLORS.textSecondary,
                borderColor: summary.cacheEfficiencyPct >= 70
                  ? `color-mix(in srgb, ${CHART_COLORS.done} 36%, transparent)`
                  : CHART_COLORS.grid,
              }}
            >
              缓存效率 {summary.cacheEfficiencyPct}%
            </span>
          )}
          {summary.swarmCount > 0 && (
            <span className="dsh-fleet-pill dsh-fleet-pill--running dsh-fleet-num">
              Swarm {summary.swarmCount}{summary.swarmWorkersTotal > 0 ? ` · ${summary.swarmWorkersTotal} 成员` : ''}
            </span>
          )}
        </div>

        {/* Approval response wait indicator */}
        <span
          className={`dsh-fleet-chart-sla-badge dsh-fleet-num${hasWait ? ' dsh-fleet-chart-sla-badge--warn' : ''}`}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '2px 8px',
            borderRadius: 999,
            fontSize: 11,
            fontWeight: 540,
            color: hasWait ? CHART_COLORS.blocked : CHART_COLORS.done,
            border: `0.5px solid color-mix(in srgb, ${hasWait ? CHART_COLORS.blocked : CHART_COLORS.done} 38%, transparent)`,
            background: `color-mix(in srgb, ${hasWait ? CHART_COLORS.blocked : CHART_COLORS.done} 8%, transparent)`,
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: hasWait ? CHART_COLORS.blocked : CHART_COLORS.done,
            }}
          />
          <span>
            {hasWait
              ? `待审批最长等待 ${formatElapsed(summary.maxBlockedMs)}`
              : '响应通畅 · 无阻塞'}
          </span>
        </span>
      </div>

      {/* Segmented SVG health bar */}
      <svg
        viewBox="0 0 100 8"
        width="100%"
        height="8"
        preserveAspectRatio="none"
        role="img"
        aria-label={summary.healthScore === null ? '暂无活跃会话数据' : `舰队完成健康度 ${summary.healthScore}%`}
        style={{
          display: 'block',
          borderRadius: 999,
          overflow: 'hidden',
          background: 'var(--fleet-bg-subtle, rgba(0, 0, 0, 0.05))',
        }}
      >
        {segments.total > 0 && segments.items.map((seg) => {
          if (seg.count <= 0) return null
          return (
            <rect
              key={seg.key}
              x={seg.x.toFixed(2)}
              y="0"
              width={seg.width.toFixed(2)}
              height="8"
              fill={seg.color}
              fillOpacity={hoveredSeg && hoveredSeg !== seg.key ? 0.35 : (seg.key === 'idle' ? 0.38 : 0.9)}
              onMouseEnter={() => setHoveredSeg(seg.key)}
              onMouseLeave={() => setHoveredSeg(null)}
              style={{ transition: 'fill-opacity 120ms ease', cursor: 'pointer' }}
            />
          )
        })}
      </svg>

      {hoveredItem && (
        <div
          className="dsh-fleet-chart-tooltip dsh-fleet-num"
          role="status"
          style={{ ...tooltipBoxStyle, top: -6, right: 0, transform: 'translateY(-100%)' }}
        >
          <span style={{ color: hoveredItem.color, fontWeight: 600 }}>{hoveredItem.label}</span>
          <span> · {hoveredItem.count} 个 Agent（{hoveredItem.percent}%）</span>
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * 6. FleetSwimlaneChart (Upgraded 60m interactive swimlane timeline)
 * ============================================================================ */

function normalizeSwimlaneEntries(lanes, panes, now, windowMs) {
  const paneMap = new Map()
  if (Array.isArray(panes)) {
    for (const p of panes) {
      if (p?.id) paneMap.set(p.id, p)
    }
  }
  const windowStart = now - windowMs
  const list = Array.isArray(lanes) ? lanes : []

  return list.map((entry) => {
    const pane = entry.pane || paneMap.get(entry.paneId || entry.id) || {
      id: entry.paneId || entry.id,
      title: entry.label || entry.paneId || '未命名 Agent',
      status: entry.status || 'idle',
      agent: entry.agent ? { kind: typeof entry.agent === 'string' ? entry.agent : entry.agent.kind } : null,
      workspaceLabel: entry.workspaceLabel || '',
      stateSince: now,
    }
    const status = entry.status || (pane.status === 'working' && isStalled(pane, now) ? 'stalled' : (pane.status || 'idle'))
    const rawSegs = Array.isArray(entry.segments) && entry.segments.length > 0
      ? entry.segments
      : [{ status, from: clamp(pane.stateSince ?? now - 300_000, windowStart, now), to: now }]
    return { pane, status, segments: rawSegs }
  })
}

const SWIMLANE_DEFAULT_LIMIT = 15

export function FleetSwimlaneChart({
  lanes = [],
  panes = [],
  windowStart: propWindowStart,
  windowMs = 3_600_000,
  now = Date.now(),
  onSelectPane,
  onPinPane,
  onOpenTerminal,
}) {
  const [hoveredTip, setHoveredTip] = useState(null)
  const [expanded, setExpanded] = useState(false)
  const [onlyActive, setOnlyActive] = useState(false)
  const windowStart = finite(propWindowStart) ? propWindowStart : now - windowMs
  const span = Math.max(1, windowMs)

  const entries = useMemo(
    () => normalizeSwimlaneEntries(lanes, panes, now, windowMs),
    [lanes, panes, now, windowMs],
  )

  const activeCount = useMemo(
    () => entries.filter((e) => e.status === 'blocked' || e.status === 'working' || e.status === 'stalled').length,
    [entries],
  )

  const filteredEntries = useMemo(
    () => (onlyActive
      ? entries.filter((e) => e.status === 'blocked' || e.status === 'working' || e.status === 'stalled')
      : entries),
    [entries, onlyActive],
  )

  const visibleEntries = expanded ? filteredEntries : filteredEntries.slice(0, SWIMLANE_DEFAULT_LIMIT)
  const hiddenCount = Math.max(0, filteredEntries.length - visibleEntries.length)

  if (entries.length === 0) {
    return (
      <div className="dsh-fleet-empty" style={{ padding: '24px 16px' }}>
        <div>暂无匹配的 Agent 泳道</div>
        <div style={{ fontSize: 11, color: CHART_COLORS.textTertiary }}>
          启动编码 Agent、接入远程主机或外部 Bot 后，这里将实时呈现 60 分钟交互泳道。
        </div>
      </div>
    )
  }

  return (
    <div className="dsh-fleet-chart-swimlane" style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 5 }}>
      {/* Legend & filter controls */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          fontSize: 11,
          color: CHART_COLORS.textSecondary,
          marginBottom: 2,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {STATUS_ORDER.map((st) => (
            <span key={st.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 2,
                  background: st.color,
                  opacity: st.key === 'idle' ? 0.35 : 0.9,
                }}
              />
              <span>{st.label}</span>
            </span>
          ))}
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`dsh-fleet-btn dsh-fleet-btn--sm${onlyActive ? ' dsh-fleet-btn--primary' : ''}`}
            onClick={() => setOnlyActive((v) => !v)}
            aria-pressed={onlyActive}
          >
            仅看活跃 ({activeCount})
          </button>
          <span style={{ fontSize: 10.5, color: CHART_COLORS.textTertiary }}>
            显示 {visibleEntries.length}/{filteredEntries.length} 条 · 点击行进入工作台
          </span>
        </div>
      </div>

      {/* Bounded scrollable swimlane rows */}
      <div
        className="dsh-fleet-chart-swimlane-list"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
          maxHeight: expanded ? 560 : 420,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          paddingRight: 2,
        }}
      >
      {visibleEntries.length === 0 ? (
        <div className="dsh-fleet-empty" style={{ padding: '20px 12px', fontSize: 12 }}>
          当前没有进行中或待审批的 Agent，可关闭「仅看活跃」查看全部 {entries.length} 条泳道。
        </div>
      ) : visibleEntries.map(({ pane, status, segments }) => {
        const title = paneDisplayTitle(pane)
        const brief = paneWorkBrief(pane)
        const elapsed = formatElapsed(Math.max(0, now - (pane.stateSince ?? now)))
        const bot = isBotPane(pane)
        const remote = isRemotePane(pane)
        const machine = extractMachineLabel(pane)
        const svgW = 600
        const svgH = 20

        return (
          <div
            key={pane.id}
            role="button"
            tabIndex={0}
            data-monitor-lane-id={pane.id}
            className={`dsh-fleet-chart-swimlane-row${status === 'blocked' ? ' dsh-fleet-chart-swimlane-row--blocked' : ''}`}
            onClick={() => onSelectPane?.(pane.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onSelectPane?.(pane.id)
              }
            }}
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(180px, 245px) minmax(0, 1fr) auto',
              alignItems: 'center',
              gap: 10,
              padding: '7px 10px',
              borderRadius: 8,
              background: status === 'blocked'
                ? `color-mix(in srgb, ${CHART_COLORS.blocked} 6%, var(--fleet-bg-elev, transparent))`
                : 'var(--fleet-bg-elev, transparent)',
              cursor: onSelectPane ? 'pointer' : 'default',
            }}
          >
            {/* Agent identity with AgentGlyph + sessionTitle + taskBrief + TaskHoverCard */}
            <WithTaskHover
              pane={pane}
              now={now}
              onSelect={onSelectPane}
              onPinRight={onPinPane}
              onOpenTerminal={onOpenTerminal}
              placement="right"
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <AgentGlyph kind={pane.agent?.kind} isBot={bot} isRemote={remote} size={15} />
                  <span
                    title={title}
                    style={{
                      flex: '1 1 auto',
                      minWidth: 0,
                      fontSize: 12,
                      fontWeight: 580,
                      color: CHART_COLORS.textPrimary,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {title}
                  </span>
                  {machine && (
                    <span
                      className="dsh-fleet-pill"
                      title={`远程主机：${machine}`}
                      style={{ fontSize: 10, padding: '0 5px', gap: 3 }}
                    >
                      <IconServer size={10} />
                      <span>{machine}</span>
                    </span>
                  )}
                </div>
                {brief && (
                  <span
                    title={brief}
                    style={{
                      paddingLeft: 21,
                      fontSize: 10.5,
                      color: CHART_COLORS.textTertiary,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {brief}
                  </span>
                )}
              </div>
            </WithTaskHover>

            {/* Interactive SVG track with live "now" rule */}
            <div style={{ minWidth: 0, position: 'relative' }}>
              <svg
                viewBox={`0 0 ${svgW} ${svgH}`}
                width="100%"
                height={svgH}
                preserveAspectRatio="none"
                role="img"
                aria-label={`${title} 60 分钟状态泳道`}
                onMouseLeave={() => setHoveredTip(null)}
                style={{
                  display: 'block',
                  borderRadius: 4,
                  background: 'var(--fleet-bg-subtle, rgba(0, 0, 0, 0.04))',
                }}
              >
                {/* -45m, -30m, -15m vertical guidelines */}
                <line x1={150} y1={0} x2={150} y2={svgH} stroke={CHART_COLORS.grid} strokeWidth="1" strokeDasharray="2 2" />
                <line x1={300} y1={0} x2={300} y2={svgH} stroke={CHART_COLORS.grid} strokeWidth="1" strokeDasharray="2 2" />
                <line x1={450} y1={0} x2={450} y2={svgH} stroke={CHART_COLORS.grid} strokeWidth="1" strokeDasharray="2 2" />

                {segments.map((seg, idx) => {
                  const x1 = clamp(((seg.from - windowStart) / span) * svgW, 0, svgW)
                  const x2 = clamp(((seg.to - windowStart) / span) * svgW, x1, svgW)
                  const segW = Math.max(3, Math.min(x2 - x1, svgW - x1))
                  const fill = STATUS_COLOR_MAP[seg.status] || CHART_COLORS.idle
                  const baseOpacity = seg.status === 'idle' ? 0.28 : 0.88
                  const isActiveTip = hoveredTip && hoveredTip.paneId === pane.id && hoveredTip.segIdx === idx

                  return (
                    <rect
                      key={`${seg.status}-${idx}`}
                      x={x1.toFixed(1)}
                      y={4}
                      width={segW.toFixed(1)}
                      height={12}
                      rx={3}
                      ry={3}
                      fill={fill}
                      fillOpacity={isActiveTip ? 1 : baseOpacity}
                      onMouseEnter={() => {
                        const midPct = clamp(((x1 + segW / 2) / svgW) * 100, 10, 90)
                        setHoveredTip({
                          paneId: pane.id,
                          segIdx: idx,
                          title,
                          status: seg.status,
                          from: seg.from,
                          to: seg.to,
                          durationMs: Math.max(0, seg.to - seg.from),
                          midPct,
                        })
                      }}
                      style={{ transition: 'fill-opacity 100ms ease' }}
                    />
                  )
                })}

                {/* Live "now" vertical rule */}
                <line
                  x1={svgW - 1.5}
                  y1={0}
                  x2={svgW - 1.5}
                  y2={svgH}
                  stroke={CHART_COLORS.working}
                  strokeWidth="2"
                  strokeOpacity="0.85"
                />
              </svg>

              {/* Segment floating tooltip */}
              {hoveredTip && hoveredTip.paneId === pane.id && (
                <div
                  className="dsh-fleet-chart-tooltip dsh-fleet-num"
                  role="status"
                  style={{
                    ...tooltipBoxStyle,
                    bottom: 'calc(100% + 6px)',
                    left: `${hoveredTip.midPct}%`,
                    transform: 'translateX(-50%)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: STATUS_COLOR_MAP[hoveredTip.status] || CHART_COLORS.idle,
                      }}
                    />
                    <span>{STATUS_LABEL_MAP[hoveredTip.status] || hoveredTip.status}</span>
                    <span style={{ color: CHART_COLORS.textTertiary, fontWeight: 450 }}>
                      · {formatElapsed(hoveredTip.durationMs)}
                    </span>
                  </div>
                  <div style={{ fontSize: 10.5, color: CHART_COLORS.textSecondary, marginTop: 2 }}>
                    {formatClock(hoveredTip.from, true)} – {formatClock(hoveredTip.to, true)}
                  </div>
                </div>
              )}
            </div>

            {/* Elapsed & pin button */}
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <span
                className="dsh-fleet-num"
                style={{ fontSize: 11, color: CHART_COLORS.textTertiary, minWidth: 36, textAlign: 'right' }}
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
      </div>

      {filteredEntries.length > SWIMLANE_DEFAULT_LIMIT && (
        <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 4 }}>
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded
              ? `收起为前 ${SWIMLANE_DEFAULT_LIMIT} 条泳道`
              : `展开其余 ${hiddenCount} 条泳道（共 ${filteredEntries.length} 条）`}
          </button>
        </div>
      )}

      {/* Bottom time axis aligned under SVG tracks */}
      <div
        className="dsh-fleet-chart-swimlane-axis"
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(180px, 245px) minmax(0, 1fr) auto',
          gap: 10,
          padding: '2px 10px 0',
          fontSize: 10,
          color: CHART_COLORS.textTertiary,
        }}
      >
        <span />
        <div className="dsh-fleet-num" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span>-60m</span>
          <span>-45m</span>
          <span>-30m</span>
          <span>-15m</span>
          <span style={{ color: CHART_COLORS.working, fontWeight: 560 }}>现在</span>
        </div>
        <span style={{ width: onPinPane ? 92 : 36 }} />
      </div>
    </div>
  )
}

/* ============================================================================
 * 7. TokenFlowSankey (V6: 3-Column Cubic Bézier Token Flow Sankey)
 *    Hosts/Projects -> Agent Runtimes -> Cache Read / Uncached Input / Output
 * ============================================================================ */

const SANKEY_BUCKET_META = {
  cacheRead: { label: '缓存命中读', color: CHART_COLORS.cacheRead },
  uncachedInput: { label: '未缓存输入', color: CHART_COLORS.uncachedInput },
  output: { label: '模型输出', color: CHART_COLORS.output },
  cacheWrite: { label: '缓存写入', color: CHART_COLORS.cacheWrite },
}

const SANKEY_AGENT_COLORS = {
  agy: 'var(--dsw-alias-state-business-primary, #3964fe)',
  claude: '#d97757',
  codex: 'var(--dsw-alias-state-success-primary, #10a37f)',
  pi: 'var(--dsw-alias-chart-messages, #0ea5e9)',
  opencode: 'var(--dsw-alias-chart-system, #6366f1)',
  bot: 'var(--dsw-alias-chart-tools, #8b5cf6)',
}

const SANKEY_HOST_PALETTE = [
  'var(--dsw-alias-state-business-primary, #3964fe)',
  'var(--dsw-alias-chart-tools, #0ea5e9)',
  'var(--dsw-alias-chart-messages, #8b5cf6)',
  'var(--dsw-alias-chart-system, #6366f1)',
]

function normalizeSankeyModel(sankeyFlows, panes, usageLeaders) {
  const linksRaw = Array.isArray(sankeyFlows?.links) ? sankeyFlows.links : []

  if (linksRaw.length > 0) {
    const normalizeNodeList = (list, col) => {
      if (!Array.isArray(list)) return []
      return list.map((item, idx) => {
        if (typeof item === 'string') {
          const bucketMeta = col === 2 ? SANKEY_BUCKET_META[item] : null
          return {
            id: item,
            key: item.replace(/^(host|agent|bucket):/, ''),
            label: bucketMeta?.label || (item === 'local' ? '本机' : item.replace(/^(host|agent|bucket):/, '')),
            col,
            color: bucketMeta?.color
              || (col === 1 ? SANKEY_AGENT_COLORS[item.replace(/^agent:/, '').toLowerCase()] : null)
              || SANKEY_HOST_PALETTE[idx % SANKEY_HOST_PALETTE.length],
          }
        }
        const rawId = item.id || item.key || item.label || `n-${col}-${idx}`
        const cleanKey = String(rawId).replace(/^(host|agent|bucket):/, '')
        const bucketMeta = col === 2 ? SANKEY_BUCKET_META[cleanKey] : null
        return {
          id: rawId,
          key: cleanKey,
          label: item.label || bucketMeta?.label || (cleanKey === 'local' ? '本机' : cleanKey),
          col,
          color: item.color
            || bucketMeta?.color
            || (col === 1 ? SANKEY_AGENT_COLORS[cleanKey.toLowerCase()] : null)
            || SANKEY_HOST_PALETTE[idx % SANKEY_HOST_PALETTE.length],
        }
      })
    }

    const col0 = normalizeNodeList(sankeyFlows.hosts || [], 0)
    const col1 = normalizeNodeList(sankeyFlows.agents || [], 1)
    const col2 = normalizeNodeList(sankeyFlows.tokenBuckets || sankeyFlows.buckets || ['cacheRead', 'uncachedInput', 'output'], 2)

    const nodeById = new Map()
    for (const n of [...col0, ...col1, ...col2]) {
      nodeById.set(n.id, n)
      if (!nodeById.has(n.key)) nodeById.set(n.key, n)
    }

    const validLinks = []
    for (const lk of linksRaw) {
      const val = finite(lk?.value) ? lk.value : 0
      if (val <= 0) continue
      const src = nodeById.get(lk.from) || nodeById.get(String(lk.from || '').replace(/^(host|agent|bucket):/, ''))
      const dst = nodeById.get(lk.to) || nodeById.get(String(lk.to || '').replace(/^(host|agent|bucket):/, ''))
      if (!src || !dst || src.col === dst.col) continue
      validLinks.push({ from: src.id, to: dst.id, value: val, kind: lk.kind || null })
    }

    if (validLinks.length > 0) {
      return { columns: [col0, col1, col2], links: validLinks }
    }
  }

  // Graceful fallback derivation from usageLeaders / panes
  const hostMap = new Map()
  const agentMap = new Map()
  const linkMap = new Map()
  const addLink = (from, to, value) => {
    if (!finite(value) || value <= 0) return
    const key = `${from}=>${to}`
    linkMap.set(key, (linkMap.get(key) || 0) + value)
  }

  const paneById = new Map((Array.isArray(panes) ? panes : []).filter(Boolean).map((p) => [p.id, p]))
  const sources = Array.isArray(usageLeaders) && usageLeaders.length > 0
    ? usageLeaders
    : (Array.isArray(panes) ? panes : [])
        .filter((p) => p && p.agent !== null)
        .map((p) => ({
          paneId: p.id,
          agentKind: p.agent?.kind || 'agent',
          machine: paneMachineKey(p),
          usage: p.metrics?.usage || p.usage || null,
        }))

  for (const item of sources) {
    const u = item?.usage || item
    if (!u || typeof u !== 'object') continue
    const pane = paneById.get(item.paneId || item.id)
    const hostKey = item.machine || (pane ? paneMachineKey(pane) : 'local')
    const agentKey = String(item.agentKind || item.kind || pane?.agent?.kind || 'agent').toLowerCase()
    const cr = finite(u.cacheReadTokens) ? Math.max(0, u.cacheReadTokens) : 0
    const uc = (finite(u.uncachedInputTokens) ? Math.max(0, u.uncachedInputTokens) : 0)
      + (finite(u.cacheWriteTokens) ? Math.max(0, u.cacheWriteTokens) : 0)
    const out = finite(u.outputTokens) ? Math.max(0, u.outputTokens) : 0
    const sum = cr + uc + out
    if (sum <= 0) continue

    const hostId = `host:${hostKey}`
    const agentId = `agent:${agentKey}`
    if (!hostMap.has(hostId)) {
      hostMap.set(hostId, {
        id: hostId,
        key: hostKey,
        label: hostKey === 'local' ? '本机' : hostKey,
        col: 0,
        color: SANKEY_HOST_PALETTE[hostMap.size % SANKEY_HOST_PALETTE.length],
      })
    }
    if (!agentMap.has(agentId)) {
      agentMap.set(agentId, {
        id: agentId,
        key: agentKey,
        label: agentKey,
        col: 1,
        color: SANKEY_AGENT_COLORS[agentKey] || SANKEY_HOST_PALETTE[(agentMap.size + 1) % SANKEY_HOST_PALETTE.length],
      })
    }
    addLink(hostId, agentId, sum)
    addLink(agentId, 'bucket:cacheRead', cr)
    addLink(agentId, 'bucket:uncachedInput', uc)
    addLink(agentId, 'bucket:output', out)
  }

  const col2 = ['cacheRead', 'uncachedInput', 'output'].map((k) => ({
    id: `bucket:${k}`,
    key: k,
    label: SANKEY_BUCKET_META[k].label,
    col: 2,
    color: SANKEY_BUCKET_META[k].color,
  }))

  const links = Array.from(linkMap.entries()).map(([k, value]) => {
    const [from, to] = k.split('=>')
    return { from, to, value }
  })

  return {
    columns: [Array.from(hostMap.values()), Array.from(agentMap.values()), col2],
    links,
  }
}

export function TokenFlowSankey({
  sankeyFlows = null,
  panes = [],
  usageLeaders = [],
  width = 560,
  height = 224,
  onSelectNode,
}) {
  const uid = useId().replace(/:/g, '')
  const [hoverTarget, setHoverTarget] = useState(null) // { type: 'node'|'link', id }

  const layout = useMemo(() => {
    const raw = normalizeSankeyModel(sankeyFlows, panes, usageLeaders)
    if (raw.links.length === 0) return null

    const padX = 12
    const padTop = 24
    const padBot = 14
    const nodeW = 12
    const gapY = 10
    const innerH = Math.max(80, height - padTop - padBot)
    const colXs = [padX + 76, width / 2 - nodeW / 2, width - padX - 96 - nodeW]

    // Accumulate node values
    const inSum = new Map()
    const outSum = new Map()
    for (const lk of raw.links) {
      outSum.set(lk.from, (outSum.get(lk.from) || 0) + lk.value)
      inSum.set(lk.to, (inSum.get(lk.to) || 0) + lk.value)
    }

    const colNodes = raw.columns.map((nodes) =>
      nodes
        .map((n) => ({ ...n, value: Math.max(inSum.get(n.id) || 0, outSum.get(n.id) || 0) }))
        .filter((n) => n.value > 0)
        .sort((a, b) => b.value - a.value),
    )

    const grandTotal = colNodes[0].reduce((acc, n) => acc + n.value, 0)
      || colNodes[1].reduce((acc, n) => acc + n.value, 0)
      || colNodes[2].reduce((acc, n) => acc + n.value, 0)
      || 1

    const positionedNodes = []
    const nodeMap = new Map()

    colNodes.forEach((nodes, colIdx) => {
      const colTotal = nodes.reduce((acc, n) => acc + n.value, 0) || 1
      const totalGap = Math.max(0, nodes.length - 1) * gapY
      const availH = Math.max(40, innerH - totalGap)
      let y = padTop
      for (const n of nodes) {
        const h = Math.max(10, (n.value / colTotal) * availH)
        const placed = {
          ...n,
          x: colXs[colIdx],
          y,
          w: nodeW,
          h,
          percent: Math.round((n.value / grandTotal) * 1000) / 10,
          outCursor: y,
          inCursor: y,
        }
        positionedNodes.push(placed)
        nodeMap.set(placed.id, placed)
        y += h + gapY
      }
    })

    // De-collide vertical label positions per column so small stacked nodes (e.g. 2.8% & 0.7%) never overlap
    const minLabelGap = 25
    const labelMinY = 26
    const labelMaxY = height - 12
    for (let colIdx = 0; colIdx < 3; colIdx += 1) {
      const colNodes = positionedNodes
        .filter((n) => n.col === colIdx)
        .sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2))
      for (const n of colNodes) {
        n.labelY = clamp(n.y + n.h / 2, labelMinY, labelMaxY)
      }
      // Forward pass: push overlapping labels down
      for (let i = 1; i < colNodes.length; i += 1) {
        if (colNodes[i].labelY - colNodes[i - 1].labelY < minLabelGap) {
          colNodes[i].labelY = colNodes[i - 1].labelY + minLabelGap
        }
      }
      // Backward pass: pull back inside bottom bound while keeping spacing
      if (colNodes.length > 0 && colNodes[colNodes.length - 1].labelY > labelMaxY) {
        colNodes[colNodes.length - 1].labelY = labelMaxY
        for (let i = colNodes.length - 2; i >= 0; i -= 1) {
          if (colNodes[i + 1].labelY - colNodes[i].labelY < minLabelGap) {
            colNodes[i].labelY = Math.max(labelMinY, colNodes[i + 1].labelY - minLabelGap)
          }
        }
      }
    }

    // Sort links deterministically to minimize crossings
    const sortedLinks = [...raw.links]
      .filter((lk) => nodeMap.has(lk.from) && nodeMap.has(lk.to))
      .sort((a, b) => {
        const na = nodeMap.get(a.from)
        const nb = nodeMap.get(b.from)
        if (na.y !== nb.y) return na.y - nb.y
        return nodeMap.get(a.to).y - nodeMap.get(b.to).y
      })

    const ribbons = sortedLinks.map((lk, idx) => {
      const src = nodeMap.get(lk.from)
      const dst = nodeMap.get(lk.to)
      const srcTotalOut = outSum.get(src.id) || src.value || 1
      const dstTotalIn = inSum.get(dst.id) || dst.value || 1
      const h1 = Math.max(2, (lk.value / srcTotalOut) * src.h)
      const h2 = Math.max(2, (lk.value / dstTotalIn) * dst.h)

      const y1t = src.outCursor
      const y1b = Math.min(src.y + src.h, y1t + h1)
      src.outCursor = y1b

      const y2t = dst.inCursor
      const y2b = Math.min(dst.y + dst.h, y2t + h2)
      dst.inCursor = y2b

      const x1 = src.x + src.w
      const x2 = dst.x
      const cx = (x1 + x2) / 2
      const d = [
        `M ${x1.toFixed(1)} ${y1t.toFixed(1)}`,
        `C ${cx.toFixed(1)} ${y1t.toFixed(1)}, ${cx.toFixed(1)} ${y2t.toFixed(1)}, ${x2.toFixed(1)} ${y2t.toFixed(1)}`,
        `L ${x2.toFixed(1)} ${y2b.toFixed(1)}`,
        `C ${cx.toFixed(1)} ${y2b.toFixed(1)}, ${cx.toFixed(1)} ${y1b.toFixed(1)}, ${x1.toFixed(1)} ${y1b.toFixed(1)}`,
        'Z',
      ].join(' ')

      return {
        id: `rib-${idx}`,
        from: src.id,
        to: dst.id,
        fromLabel: src.label,
        toLabel: dst.label,
        srcColor: src.color,
        dstColor: dst.color,
        value: lk.value,
        percent: Math.round((lk.value / grandTotal) * 1000) / 10,
        d,
      }
    })

    return { nodes: positionedNodes, ribbons, grandTotal, colXs, nodeW }
  }, [sankeyFlows, panes, usageLeaders, width, height])

  const connectedSet = useMemo(() => {
    if (!hoverTarget || !layout) return null
    const nodeIds = new Set()
    const linkIds = new Set()

    if (hoverTarget.type === 'link') {
      const target = layout.ribbons.find((r) => r.id === hoverTarget.id)
      if (!target) return null
      linkIds.add(target.id)
      nodeIds.add(target.from)
      nodeIds.add(target.to)
      // Trace upstream/downstream neighbors cleanly
      for (const r of layout.ribbons) {
        if (r.to === target.from || r.from === target.to) {
          linkIds.add(r.id)
          nodeIds.add(r.from)
          nodeIds.add(r.to)
        }
      }
    } else if (hoverTarget.type === 'node') {
      nodeIds.add(hoverTarget.id)
      // BFS forward + backward
      for (let pass = 0; pass < 2; pass += 1) {
        for (const r of layout.ribbons) {
          if (nodeIds.has(r.from) || nodeIds.has(r.to)) {
            linkIds.add(r.id)
            nodeIds.add(r.from)
            nodeIds.add(r.to)
          }
        }
      }
    }
    return { nodeIds, linkIds }
  }, [hoverTarget, layout])

  if (!layout) {
    return (
      <div className="dsh-fleet-chart-empty" style={{ padding: '28px 12px', textAlign: 'center', fontSize: 12, color: CHART_COLORS.textTertiary }}>
        暂无 Token 流向遥测数据，会话产生 Token 消耗后将自动渲染三列成本流向桑基图。
      </div>
    )
  }

  const activeNode = hoverTarget?.type === 'node' ? layout.nodes.find((n) => n.id === hoverTarget.id) : null
  const activeRibbon = hoverTarget?.type === 'link' ? layout.ribbons.find((r) => r.id === hoverTarget.id) : null

  return (
    <div className="dsh-fleet-chart-sankey" style={{ position: 'relative', width: '100%' }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        height={height}
        role="img"
        aria-label="Token 成本三列流向桑基图"
        onMouseLeave={() => setHoverTarget(null)}
        style={{ display: 'block', overflow: 'visible' }}
      >
        <defs>
          {layout.ribbons.map((r) => (
            <linearGradient key={r.id} id={`${uid}-${r.id}`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor={r.srcColor} />
              <stop offset="100%" stopColor={r.dstColor} />
            </linearGradient>
          ))}
        </defs>

        {/* Column headers */}
        {[
          { x: layout.colXs[0] + layout.nodeW / 2, label: '主机 / 项目', anchor: 'middle' },
          { x: layout.colXs[1] + layout.nodeW / 2, label: 'Agent 运行时', anchor: 'middle' },
          { x: layout.colXs[2] + layout.nodeW / 2, label: 'Token 构成', anchor: 'middle' },
        ].map((hdr) => (
          <text
            key={hdr.label}
            x={hdr.x}
            y={12}
            textAnchor={hdr.anchor}
            fontSize="10.5"
            fontWeight="560"
            fill={CHART_COLORS.textTertiary}
          >
            {hdr.label}
          </text>
        ))}

        {/* Flow ribbons */}
        {layout.ribbons.map((r) => {
          const isLit = !connectedSet || connectedSet.linkIds.has(r.id)
          const isDirect = hoverTarget?.type === 'link' && hoverTarget.id === r.id
          return (
            <path
              key={r.id}
              d={r.d}
              fill={`url(#${uid}-${r.id})`}
              fillOpacity={isDirect ? 0.64 : isLit ? 0.38 : 0.08}
              onMouseEnter={() => setHoverTarget({ type: 'link', id: r.id })}
              style={{ transition: 'fill-opacity 140ms ease', cursor: 'pointer' }}
            />
          )
        })}

        {/* Column nodes + crisp labels */}
        {layout.nodes.map((n) => {
          const isLit = !connectedSet || connectedSet.nodeIds.has(n.id)
          const labelX = n.col === 0 ? n.x - 7 : n.x + n.w + 7
          const anchor = n.col === 0 ? 'end' : 'start'
          return (
            <g
              key={n.id}
              onMouseEnter={() => setHoverTarget({ type: 'node', id: n.id })}
              onClick={() => onSelectNode?.(n)}
              style={{ cursor: onSelectNode ? 'pointer' : 'default' }}
            >
              <rect
                x={n.x}
                y={n.y}
                width={n.w}
                height={n.h}
                rx={3}
                fill={n.color}
                fillOpacity={isLit ? 0.94 : 0.28}
                style={{ transition: 'fill-opacity 140ms ease' }}
              />
              <text
                x={labelX}
                y={(n.labelY ?? (n.y + n.h / 2)) - 2}
                textAnchor={anchor}
                fontSize="11"
                fontWeight="560"
                fill={CHART_COLORS.textPrimary}
                fillOpacity={isLit ? 1 : 0.35}
              >
                {n.label}
              </text>
              <text
                x={labelX}
                y={(n.labelY ?? (n.y + n.h / 2)) + 10}
                textAnchor={anchor}
                fontSize="10"
                fill={CHART_COLORS.textTertiary}
                fillOpacity={isLit ? 1 : 0.35}
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {formatCompactTokens(n.value)} · {n.percent}%
              </text>
            </g>
          )
        })}
      </svg>

      {/* Hover Tooltip */}
      {(activeNode || activeRibbon) && (
        <div
          className="dsh-fleet-chart-tooltip dsh-fleet-num"
          role="status"
          style={{ ...tooltipBoxStyle, top: 4, right: 4 }}
        >
          {activeNode ? (
            <>
              <div style={{ fontWeight: 600 }}>{activeNode.label}</div>
              <div style={{ color: CHART_COLORS.textSecondary, marginTop: 2 }}>
                总计 {formatExactTokens(activeNode.value)} tokens（占比 {activeNode.percent}%）
              </div>
            </>
          ) : (
            <>
              <div style={{ fontWeight: 600 }}>
                {activeRibbon.fromLabel} → {activeRibbon.toLabel}
              </div>
              <div style={{ color: CHART_COLORS.textSecondary, marginTop: 2 }}>
                {formatExactTokens(activeRibbon.value)} tokens（占全舰队 {activeRibbon.percent}%）
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * 8. AgentRadarChart (V6: 5-Axis Fleet Baseline vs Agent Efficiency Radar)
 * ============================================================================ */

const DEFAULT_RADAR_AXES = ['速度', '缓存', '余量', '完成度', '流畅']

function deriveFallbackRadar(panes) {
  const agentPanes = (Array.isArray(panes) ? panes : []).filter((p) => p && p.agent !== null)
  if (agentPanes.length === 0) return null

  const agents = agentPanes.slice(0, 10).map((p) => {
    const usage = p.metrics?.usage || p.usage || {}
    const ctx = p.metrics?.context || p.context || {}
    const cache = finite(usage.cacheHitPercent) ? clamp(Math.round(usage.cacheHitPercent), 0, 100) : 55
    const ctxUsed = finite(ctx.percent) ? ctx.percent : (finite(p.contextPercent) ? p.contextPercent : 35)
    const headroom = clamp(Math.round(100 - ctxUsed), 5, 100)
    const seqBoost = finite(p.completionSeq) ? Math.min(18, Math.max(0, p.completionSeq) * 6) : 0
    const completion = p.status === 'done'
      ? 96
      : p.stalled
        ? 24
        : p.status === 'blocked'
          ? 48
          : p.status === 'working'
            ? clamp(74 + seqBoost, 60, 92)
            : (seqBoost > 0 ? 84 : 68)
    const fluency = p.status === 'blocked' ? 42 : p.stalled ? 24 : p.status === 'working' ? 88 : 78
    const speed = finite(p.metrics?.latencyP50Ms)
      ? clamp(Math.round(100 - (p.metrics.latencyP50Ms / 100)), 18, 98)
      : (p.stalled ? 32 : 76)
    return {
      paneId: p.id,
      label: paneDisplayTitle(p),
      agentKind: p.agent?.kind || null,
      values: [speed, cache, headroom, completion, fluency],
    }
  })

  const baseline = DEFAULT_RADAR_AXES.map((_, idx) =>
    Math.round(agents.reduce((acc, a) => acc + a.values[idx], 0) / agents.length),
  )

  return { axes: DEFAULT_RADAR_AXES, baseline, agents }
}

export function AgentRadarChart({
  radarSeries = null,
  panes = [],
  selectedPaneId = null,
  onSelectPane,
  size = 232,
}) {
  const [hoveredAxis, setHoveredAxis] = useState(null)
  const [localSelectedId, setLocalSelectedId] = useState(null)

  const data = useMemo(() => {
    if (
      radarSeries &&
      Array.isArray(radarSeries.axes) &&
      radarSeries.axes.length >= 3 &&
      Array.isArray(radarSeries.baseline)
    ) {
      return {
        axes: radarSeries.axes.slice(0, 5).map((label, idx) => (idx === 3 ? '完成度' : label)),
        baseline: radarSeries.baseline.slice(0, 5).map((v) => clamp(finite(v) ? v : 0, 0, 100)),
        agents: Array.isArray(radarSeries.agents) ? radarSeries.agents : [],
      }
    }
    return deriveFallbackRadar(panes)
  }, [radarSeries, panes])

  if (!data || data.axes.length === 0) {
    return (
      <div className="dsh-fleet-chart-empty" style={{ padding: '28px 12px', textAlign: 'center', fontSize: 12, color: CHART_COLORS.textTertiary }}>
        暂无五维效能评估数据
      </div>
    )
  }

  const activeId = selectedPaneId || localSelectedId || data.agents[0]?.paneId || null
  const activeAgent = data.agents.find((a) => a.paneId === activeId) || data.agents[0] || null

  const cx = size / 2
  const cy = size / 2 + 4
  const radius = size * 0.34
  const axisCount = data.axes.length

  const pointAt = (axisIdx, pct) => {
    const angle = -Math.PI / 2 + (axisIdx * 2 * Math.PI) / axisCount
    const r = (clamp(pct, 0, 100) / 100) * radius
    return { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r }
  }

  const polygonPoints = (vals) =>
    vals.map((v, i) => {
      const pt = pointAt(i, v)
      return `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`
    }).join(' ')

  const rings = [20, 40, 60, 80, 100]

  const handleSelectChange = (pid) => {
    setLocalSelectedId(pid)
    onSelectPane?.(pid)
  }

  return (
    <div className="dsh-fleet-chart-radar" style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* Agent selector + Legend */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        {data.agents.length > 0 && (
          <AppleSelect className='dsh-fleet-select' ariaLabel='选择对比的 Agent' value={activeAgent?.paneId || ''} onChange={handleSelectChange} style={{ maxWidth: 195 }} options={data.agents.map((a) => ({ value: a.paneId, label: a.label || a.paneId }))} />
        )}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 11, color: CHART_COLORS.textSecondary }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 9, height: 2, background: CHART_COLORS.textTertiary, display: 'inline-block' }} />
            <span>舰队基线</span>
          </span>
          {activeAgent && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: CHART_COLORS.working, display: 'inline-block' }} />
              <span>当前 Agent</span>
            </span>
          )}
        </div>
      </div>

      {/* SVG Radar Compass */}
      <div style={{ display: 'flex', justifyContent: 'center' }}>
        <svg
          viewBox={`0 0 ${size} ${size}`}
          width={size}
          height={size}
          role="img"
          aria-label="五维效能雷达图"
          onMouseLeave={() => setHoveredAxis(null)}
          style={{ display: 'block', overflow: 'visible' }}
        >
          {/* Concentric polygon grid rings */}
          {rings.map((ring) => (
            <polygon
              key={ring}
              points={polygonPoints(Array(axisCount).fill(ring))}
              fill="none"
              stroke={CHART_COLORS.grid}
              strokeWidth={ring === 100 ? 1.1 : 0.8}
              strokeDasharray={ring === 100 ? undefined : '2.5 2.5'}
            />
          ))}

          {/* Radial spokes + Axis labels */}
          {data.axes.map((label, i) => {
            const outer = pointAt(i, 100)
            const lblPt = pointAt(i, 122)
            const isLit = hoveredAxis === i
            return (
              <g
                key={label}
                onMouseEnter={() => setHoveredAxis(i)}
                style={{ cursor: 'pointer' }}
              >
                <line
                  x1={cx}
                  y1={cy}
                  x2={outer.x}
                  y2={outer.y}
                  stroke={isLit ? CHART_COLORS.working : CHART_COLORS.grid}
                  strokeWidth={isLit ? 1.4 : 0.9}
                />
                <text
                  x={lblPt.x}
                  y={lblPt.y + 3}
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight={isLit ? 640 : 520}
                  fill={isLit ? CHART_COLORS.working : CHART_COLORS.textSecondary}
                >
                  {label}
                </text>
              </g>
            )
          })}

          {/* Baseline polygon */}
          <polygon
            points={polygonPoints(data.baseline)}
            fill={CHART_COLORS.textTertiary}
            fillOpacity="0.12"
            stroke={CHART_COLORS.textTertiary}
            strokeWidth="1.3"
            strokeDasharray="3.5 2.5"
          />

          {/* Selected Agent polygon */}
          {activeAgent && Array.isArray(activeAgent.values) && (
            <>
              <polygon
                points={polygonPoints(activeAgent.values.slice(0, axisCount))}
                fill={CHART_COLORS.working}
                fillOpacity="0.22"
                stroke={CHART_COLORS.working}
                strokeWidth="2"
                strokeLinejoin="round"
              />
              {activeAgent.values.slice(0, axisCount).map((val, i) => {
                const pt = pointAt(i, val)
                const isLit = hoveredAxis === i
                return (
                  <circle
                    key={i}
                    cx={pt.x}
                    cy={pt.y}
                    r={isLit ? 4.5 : 3.2}
                    fill={CHART_COLORS.working}
                    stroke="var(--fleet-bg, #ffffff)"
                    strokeWidth="1.5"
                    onMouseEnter={() => setHoveredAxis(i)}
                    style={{ cursor: 'pointer', transition: 'r 100ms ease' }}
                  />
                )
              })}
            </>
          )}
        </svg>
      </div>

      {/* Hover Axis Readout */}
      {hoveredAxis !== null && (
        <div
          className="dsh-fleet-chart-tooltip dsh-fleet-num"
          role="status"
          style={{ ...tooltipBoxStyle, bottom: 4, right: 4 }}
        >
          <div style={{ fontWeight: 600 }}>{data.axes[hoveredAxis]}维度</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 2 }}>
            {activeAgent && (
              <span style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
                <span style={{ color: CHART_COLORS.working }}>{activeAgent.label || '当前 Agent'}</span>
                <strong>{Math.round(activeAgent.values?.[hoveredAxis] ?? 0)}</strong>
              </span>
            )}
            <span style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
              <span style={{ color: CHART_COLORS.textSecondary }}>舰队基线</span>
              <strong>{Math.round(data.baseline[hoveredAxis] ?? 0)}</strong>
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * 9. ActivityHeatmapChart (V6: 24-Hour Intensity Heatmap Matrix)
 * ============================================================================ */

const HEATMAP_ROWS = [
  { key: 'activeSamples', label: '活跃' },
  { key: 'events', label: '事件' },
  { key: 'tokens', label: 'Token' },
]

function heatmapColorFor(ratio, isZero) {
  if (isZero || ratio <= 0) return 'color-mix(in srgb, var(--fleet-text, #888) 6%, var(--fleet-bg, #fff))'
  if (ratio < 0.25) return 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 22%, var(--fleet-bg))'
  if (ratio < 0.5) return 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 45%, var(--fleet-bg))'
  if (ratio < 0.78) return 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 72%, var(--fleet-bg))'
  return 'var(--dsw-alias-state-business-primary, #3964fe)'
}

export function ActivityHeatmapChart({
  heatmap24h = null,
  panes = [],
  events = [],
  now = Date.now(),
}) {
  const [hoveredCell, setHoveredCell] = useState(null) // { hour, rowKey }
  const currentHour = new Date(now).getHours()

  const hours = useMemo(() => {
    const base = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      label: `${String(hour).padStart(2, '0')}:00`,
      activeSamples: 0,
      events: 0,
      tokens: 0,
    }))

    if (Array.isArray(heatmap24h) && heatmap24h.length > 0) {
      for (const item of heatmap24h) {
        if (!item || !finite(item.hour)) continue
        const h = clamp(Math.floor(item.hour), 0, 23)
        base[h] = {
          hour: h,
          label: item.label || `${String(h).padStart(2, '0')}:00`,
          activeSamples: finite(item.activeSamples) ? Math.max(0, item.activeSamples) : 0,
          events: finite(item.events) ? Math.max(0, item.events) : 0,
          tokens: finite(item.tokens) ? Math.max(0, item.tokens) : 0,
        }
      }
      return base
    }

    // Fallback derivation from panes & events
    for (const ev of (Array.isArray(events) ? events : [])) {
      if (finite(ev?.at)) base[new Date(ev.at).getHours()].events += 1
    }
    for (const p of (Array.isArray(panes) ? panes : [])) {
      if (!p || p.agent === null) continue
      const ts = finite(p.outputAt) ? p.outputAt : (finite(p.stateSince) ? p.stateSince : now)
      const h = new Date(ts).getHours()
      base[h].activeSamples += 1
      const tot = p.metrics?.usage?.totalTokens ?? p.usage?.totalTokens ?? 0
      if (finite(tot)) base[h].tokens += tot
    }
    return base
  }, [heatmap24h, panes, events, now])

  const maxByRow = useMemo(() => ({
    activeSamples: Math.max(1, ...hours.map((h) => h.activeSamples)),
    events: Math.max(1, ...hours.map((h) => h.events)),
    tokens: Math.max(1, ...hours.map((h) => h.tokens)),
  }), [hours])

  const svgW = 540
  const labelW = 42
  const cellGap = 3
  const cellW = (svgW - labelW - 23 * cellGap - 6) / 24
  const cellH = 22
  const rowGap = 5
  const topPad = 22
  const svgH = topPad + HEATMAP_ROWS.length * (cellH + rowGap) + 22

  const hoveredHourData = hoveredCell ? hours[hoveredCell.hour] : null

  return (
    <div className="dsh-fleet-chart-heatmap" style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        width="100%"
        height={svgH}
        role="img"
        aria-label="24 小时活跃强度热力矩阵"
        onMouseLeave={() => setHoveredCell(null)}
        style={{ display: 'block', overflow: 'visible' }}
      >
        {/* Day/Night bands header */}
        {[
          { start: 0, span: 6, label: '夜间 00–06' },
          { start: 6, span: 6, label: '上午 06–12' },
          { start: 12, span: 6, label: '下午 12–18' },
          { start: 18, span: 6, label: '晚间 18–24' },
        ].map((band) => {
          const x = labelW + band.start * (cellW + cellGap)
          const w = band.span * (cellW + cellGap) - cellGap
          return (
            <g key={band.label}>
              <rect
                x={x}
                y={2}
                width={w}
                height={13}
                rx={3}
                fill={band.start === 0 || band.start === 18
                  ? 'var(--fleet-bg-subtle, rgba(0, 0, 0, 0.04))'
                  : 'color-mix(in srgb, var(--dsw-alias-state-warning-primary, #ff9f0a) 8%, transparent)'}
              />
              <text
                x={x + w / 2}
                y={11.5}
                textAnchor="middle"
                fontSize="9.5"
                fill={CHART_COLORS.textTertiary}
              >
                {band.label}
              </text>
            </g>
          )
        })}

        {/* 3 Signal Rows x 24 Hours */}
        {HEATMAP_ROWS.map((row, rIdx) => {
          const y = topPad + rIdx * (cellH + rowGap)
          const rowMax = maxByRow[row.key]
          return (
            <g key={row.key}>
              <text
                x={labelW - 7}
                y={y + cellH / 2 + 3.5}
                textAnchor="end"
                fontSize="10.5"
                fontWeight="520"
                fill={CHART_COLORS.textSecondary}
              >
                {row.label}
              </text>
              {hours.map((h) => {
                const x = labelW + h.hour * (cellW + cellGap)
                const val = h[row.key]
                const ratio = val / rowMax
                const isNowCol = h.hour === currentHour
                const isHovered = hoveredCell?.hour === h.hour
                return (
                  <rect
                    key={h.hour}
                    x={x}
                    y={y}
                    width={cellW}
                    height={cellH}
                    rx={4}
                    fill={heatmapColorFor(ratio, val <= 0)}
                    stroke={isHovered
                      ? CHART_COLORS.textPrimary
                      : isNowCol
                        ? CHART_COLORS.working
                        : val <= 0
                          ? 'var(--fleet-border, rgba(128, 128, 128, 0.18))'
                          : 'transparent'}
                    strokeWidth={isHovered ? 1.4 : isNowCol ? 1.1 : val <= 0 ? 0.6 : 0}
                    onMouseEnter={() => setHoveredCell({ hour: h.hour, rowKey: row.key })}
                    style={{ cursor: 'pointer', transition: 'fill 120ms ease' }}
                  />
                )
              })}
            </g>
          )
        })}

        {/* Hour ticks */}
        {[0, 3, 6, 9, 12, 15, 18, 21, 23].map((hr) => {
          const x = labelW + hr * (cellW + cellGap) + cellW / 2
          return (
            <text
              key={hr}
              x={x}
              y={svgH - 4}
              textAnchor="middle"
              fontSize="9.5"
              fontWeight={hr === currentHour ? 620 : 450}
              fill={hr === currentHour ? CHART_COLORS.working : CHART_COLORS.textTertiary}
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {String(hr).padStart(2, '0')}
            </text>
          )
        })}
      </svg>

      {/* Quantile Legend */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 10.5, color: CHART_COLORS.textTertiary }}>
        <span className="dsh-fleet-num">当前时段：{String(currentHour).padStart(2, '0')}:00</span>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span>低</span>
          {[0, 0.2, 0.45, 0.72, 1].map((r, i) => (
            <span
              key={i}
              style={{
                width: 11,
                height: 11,
                borderRadius: 3,
                background: heatmapColorFor(r, i === 0),
                border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
              }}
            />
          ))}
          <span>高</span>
        </div>
      </div>

      {hoveredHourData && (
        <div
          className="dsh-fleet-chart-tooltip dsh-fleet-num"
          role="status"
          style={{ ...tooltipBoxStyle, top: 2, right: 4 }}
        >
          <div style={{ fontWeight: 600 }}>
            {hoveredHourData.label} – {String((hoveredHourData.hour + 1) % 24).padStart(2, '0')}:00
          </div>
          <div style={{ color: CHART_COLORS.textSecondary, marginTop: 2 }}>
            活跃 {hoveredHourData.activeSamples} · 事件 {hoveredHourData.events} · Token {formatCompactTokens(hoveredHourData.tokens)}
          </div>
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * 10. ToolMixTreemap (V6: Squarified SVG Treemap of Tool Calls)
 * ============================================================================ */

const TOOL_CATEGORY_META = [
  { key: 'read', label: 'Read 读取', short: 'Read', color: 'var(--dsw-alias-chart-system, #3964fe)' },
  { key: 'edit', label: 'Edit 编辑', short: 'Edit', color: 'var(--dsw-alias-state-success-primary, #30d158)' },
  { key: 'bash', label: 'Bash 执行', short: 'Bash', color: 'var(--dsw-alias-state-warning-primary, #ff9f0a)' },
  { key: 'search', label: 'Search 检索', short: 'Search', color: 'var(--dsw-alias-chart-messages, #0ea5e9)' },
  { key: 'mcp', label: 'MCP 集成', short: 'MCP', color: 'var(--dsw-alias-chart-tools, #8b5cf6)' },
  { key: 'other', label: 'Other 其它', short: 'Other', color: 'var(--fleet-c-idle, #8e8e93)' },
]

/** Pure squarified treemap partitioner producing crisp non-overlapping tiles inside (x, y, w, h). */
function squarifyLayout(items, x, y, w, h) {
  const sorted = [...items].filter((it) => it.value > 0).sort((a, b) => b.value - a.value)
  const total = sorted.reduce((acc, it) => acc + it.value, 0)
  if (total <= 0 || w <= 0 || h <= 0) return []

  const areaScale = (w * h) / total
  const scaled = sorted.map((it) => ({ ...it, area: it.value * areaScale }))
  const rects = []

  const worstRatio = (row, sideLen) => {
    if (row.length === 0 || sideLen <= 0) return Infinity
    const sum = row.reduce((a, b) => a + b.area, 0)
    const maxA = Math.max(...row.map((r) => r.area))
    const minA = Math.min(...row.map((r) => r.area))
    const s2 = sideLen * sideLen
    return Math.max((s2 * maxA) / (sum * sum), (sum * sum) / (s2 * minA))
  }

  let rx = x
  let ry = y
  let rw = w
  let rh = h
  let idx = 0

  while (idx < scaled.length) {
    const horizontal = rw >= rh
    const side = horizontal ? rh : rw
    const row = [scaled[idx]]
    idx += 1

    while (idx < scaled.length) {
      const nextRow = [...row, scaled[idx]]
      if (worstRatio(nextRow, side) <= worstRatio(row, side)) {
        row.push(scaled[idx])
        idx += 1
      } else {
        break
      }
    }

    const rowArea = row.reduce((a, b) => a + b.area, 0)
    const thickness = side > 0 ? rowArea / side : 0
    let offset = 0

    for (const item of row) {
      const len = thickness > 0 ? item.area / thickness : 0
      if (horizontal) {
        rects.push({ ...item, x: rx, y: ry + offset, w: thickness, h: len })
      } else {
        rects.push({ ...item, x: rx + offset, y: ry, w: len, h: thickness })
      }
      offset += len
    }

    if (horizontal) {
      rx += thickness
      rw = Math.max(0, rw - thickness)
    } else {
      ry += thickness
      rh = Math.max(0, rh - thickness)
    }
  }

  return rects
}

export function ToolMixTreemap({ toolMix = null, panes = [], width = 440, height = 192 }) {
  const [hoveredKey, setHoveredKey] = useState(null)

  const { tiles, total, byAgent } = useMemo(() => {
    const totals = { read: 0, edit: 0, bash: 0, search: 0, mcp: 0, other: 0 }
    const srcTotals = toolMix?.totals && typeof toolMix.totals === 'object' ? toolMix.totals : toolMix

    if (srcTotals && typeof srcTotals === 'object') {
      for (const cat of TOOL_CATEGORY_META) {
        if (finite(srcTotals[cat.key])) totals[cat.key] = Math.max(0, srcTotals[cat.key])
      }
    }

    const sumGiven = Object.values(totals).reduce((a, b) => a + b, 0)
    if (sumGiven === 0 && Array.isArray(panes)) {
      // Fallback from pane.metrics.toolMix or pane.recentActions
      for (const p of panes) {
        const pm = p?.metrics?.toolMix
        if (pm && typeof pm === 'object') {
          for (const cat of TOOL_CATEGORY_META) {
            if (finite(pm[cat.key])) totals[cat.key] += Math.max(0, pm[cat.key])
          }
        } else if (Array.isArray(p?.recentActions)) {
          for (const act of p.recentActions) {
            if (act?.kind === 'read') totals.read += 1
            else if (act?.kind === 'edit') totals.edit += 1
            else if (act?.kind === 'run') totals.bash += 1
            else totals.other += 1
          }
        }
      }
    }

    const items = TOOL_CATEGORY_META
      .map((meta) => ({ ...meta, value: totals[meta.key] || 0 }))
      .filter((it) => it.value > 0)
    const tot = items.reduce((a, b) => a + b.value, 0)
    const laid = squarifyLayout(items, 0, 0, width, height).map((t) => ({
      ...t,
      percent: tot > 0 ? Math.round((t.value / tot) * 1000) / 10 : 0,
    }))

    return {
      tiles: laid,
      total: tot,
      byAgent: Array.isArray(toolMix?.byAgent) ? toolMix.byAgent : [],
    }
  }, [toolMix, panes, width, height])

  const hoveredTile = hoveredKey ? tiles.find((t) => t.key === hoveredKey) : null

  if (tiles.length === 0) {
    return (
      <div className="dsh-fleet-chart-empty" style={{ padding: '28px 12px', textAlign: 'center', fontSize: 12, color: CHART_COLORS.textTertiary }}>
        暂无工具调用分布记录，Agent 执行 Read / Edit / Bash / MCP 工具后将自动生成矩形树图。
      </div>
    )
  }

  return (
    <div className="dsh-fleet-chart-treemap" style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        height={height}
        role="img"
        aria-label={`工具调用矩形树图：总计 ${total} 次`}
        onMouseLeave={() => setHoveredKey(null)}
        style={{ display: 'block', borderRadius: 8, overflow: 'hidden' }}
      >
        {tiles.map((t) => {
          const pad = 2
          const tx = t.x + pad
          const ty = t.y + pad
          const tw = Math.max(2, t.w - pad * 2)
          const th = Math.max(2, t.h - pad * 2)
          const isHovered = hoveredKey === t.key
          const showFull = tw >= 78 && th >= 44
          const showCompact = !showFull && tw >= 44 && th >= 26
          return (
            <g
              key={t.key}
              onMouseEnter={() => setHoveredKey(t.key)}
              style={{ cursor: 'pointer' }}
            >
              <rect
                x={tx}
                y={ty}
                width={tw}
                height={th}
                rx={6}
                fill={t.color}
                fillOpacity={hoveredKey && !isHovered ? 0.34 : isHovered ? 0.94 : 0.78}
                stroke={isHovered ? 'var(--fleet-text, #1d1d1f)' : 'var(--fleet-bg, #ffffff)'}
                strokeWidth={isHovered ? 1.5 : 1}
                style={{ transition: 'fill-opacity 120ms ease' }}
              />
              {showFull && (
                <>
                  <text x={tx + 9} y={ty + 20} fontSize="11.5" fontWeight="620" fill="#ffffff">
                    {t.label}
                  </text>
                  <text
                    x={tx + 9}
                    y={ty + 36}
                    fontSize="11"
                    fill="#ffffff"
                    fillOpacity="0.9"
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    {t.percent}% · {t.value} 次
                  </text>
                </>
              )}
              {showCompact && (
                <text x={tx + 6} y={ty + 17} fontSize="10.5" fontWeight="600" fill="#ffffff">
                  {t.short} {Math.round(t.percent)}%
                </text>
              )}
            </g>
          )
        })}
      </svg>

      {/* Bottom compact breakdown strip */}
      <div className="dsh-fleet-num" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 11, color: CHART_COLORS.textSecondary }}>
        {tiles.map((t) => (
          <span
            key={t.key}
            onMouseEnter={() => setHoveredKey(t.key)}
            onMouseLeave={() => setHoveredKey(null)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}
          >
            <span style={{ width: 8, height: 8, borderRadius: 2, background: t.color }} />
            <span>{t.short}</span>
            <strong style={{ color: CHART_COLORS.textPrimary }}>{t.percent}%</strong>
          </span>
        ))}
      </div>

      {hoveredTile && (
        <div
          className="dsh-fleet-chart-tooltip dsh-fleet-num"
          role="status"
          style={{ ...tooltipBoxStyle, top: 4, right: 4 }}
        >
          <div style={{ fontWeight: 600 }}>{hoveredTile.label}</div>
          <div style={{ color: CHART_COLORS.textSecondary, marginTop: 2 }}>
            {hoveredTile.value} / {total} 次调用（占比 {hoveredTile.percent}%）
          </div>
          {byAgent.length > 0 && (
            <div style={{ fontSize: 10.5, color: CHART_COLORS.textTertiary, marginTop: 2 }}>
              覆盖 {byAgent.length} 个活跃会话
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * 11. LatencyHistogramChart (V6: Latency Distribution Bars + P50/P90/P99 Lines)
 * ============================================================================ */

const DEFAULT_LATENCY_BINS = [
  { label: '<0.5s', minMs: 0, maxMs: 500 },
  { label: '0.5–1s', minMs: 500, maxMs: 1000 },
  { label: '1–2s', minMs: 1000, maxMs: 2000 },
  { label: '2–5s', minMs: 2000, maxMs: 5000 },
  { label: '5–10s', minMs: 5000, maxMs: 10000 },
  { label: '10s+', minMs: 10000, maxMs: 30000 },
]

function formatLatencyMs(ms) {
  if (!finite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function percentileSorted(sorted, p) {
  if (sorted.length === 0) return null
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

export function LatencyHistogramChart({ latencyStats = null, panes = [], width = 440, height = 192 }) {
  const [hoveredIdx, setHoveredIdx] = useState(null)

  const model = useMemo(() => {
    const rawBuckets = latencyStats?.buckets || latencyStats?.histogramBuckets
    if (Array.isArray(rawBuckets) && rawBuckets.length > 0) {
      const buckets = rawBuckets.map((b, i) => ({
        label: b.label || `#${i + 1}`,
        minMs: finite(b.minMs) ? b.minMs : i * 1000,
        maxMs: finite(b.maxMs) ? b.maxMs : (i + 1) * 1000,
        count: finite(b.count) ? Math.max(0, b.count) : 0,
      }))
      const total = buckets.reduce((a, b) => a + b.count, 0)
      if (total > 0) {
        return {
          buckets,
          total,
          p50Ms: finite(latencyStats.p50Ms) ? latencyStats.p50Ms : null,
          p90Ms: finite(latencyStats.p90Ms) ? latencyStats.p90Ms : null,
          p99Ms: finite(latencyStats.p99Ms) ? latencyStats.p99Ms : null,
        }
      }
    }

    // Fallback derivation from pane stepLatenciesMs or turn latency
    const samples = []
    for (const p of (Array.isArray(panes) ? panes : [])) {
      if (Array.isArray(p?.metrics?.stepLatenciesMs)) {
        for (const ms of p.metrics.stepLatenciesMs) {
          if (finite(ms) && ms >= 0) samples.push(ms)
        }
      }
      if (finite(p?.metrics?.lastTurnMs) && p.metrics.lastTurnMs > 0) {
        samples.push(p.metrics.lastTurnMs)
      }
    }
    if (samples.length === 0) return null
    samples.sort((a, b) => a - b)

    const buckets = DEFAULT_LATENCY_BINS.map((bin, idx) => ({
      ...bin,
      count: samples.filter((s) => (
        idx === DEFAULT_LATENCY_BINS.length - 1 ? s >= bin.minMs : (s >= bin.minMs && s < bin.maxMs)
      )).length,
    }))

    return {
      buckets,
      total: samples.length,
      p50Ms: percentileSorted(samples, 50),
      p90Ms: percentileSorted(samples, 90),
      p99Ms: percentileSorted(samples, 99),
    }
  }, [latencyStats, panes])

  if (!model) {
    return (
      <div className="dsh-fleet-chart-empty" style={{ padding: '28px 12px', textAlign: 'center', fontSize: 12, color: CHART_COLORS.textTertiary }}>
        暂无步骤耗时样本，产生模型推理或工具执行耗时后将自动呈现 P50 / P90 / P99 分布直方图。
      </div>
    )
  }

  const padL = 28
  const padR = 12
  const padT = 24
  const padB = 26
  const innerW = width - padL - padR
  const innerH = height - padT - padB
  const maxCount = Math.max(1, ...model.buckets.map((b) => b.count))
  const n = model.buckets.length
  const slotW = innerW / n
  const barW = Math.max(12, slotW * 0.62)

  // Map a millisecond marker onto the bucket x-scale smoothly
  const xForMs = (ms) => {
    if (!finite(ms)) return null
    for (let i = 0; i < n; i += 1) {
      const b = model.buckets[i]
      const hi = finite(b.maxMs) && b.maxMs > b.minMs ? b.maxMs : b.minMs + 10000
      if (ms <= hi || i === n - 1) {
        const frac = clamp((ms - b.minMs) / Math.max(1, hi - b.minMs), 0.1, 0.92)
        return padL + i * slotW + frac * slotW
      }
    }
    return padL + innerW - 4
  }

  const markers = [
    { key: 'P50', ms: model.p50Ms, color: CHART_COLORS.done },
    { key: 'P90', ms: model.p90Ms, color: CHART_COLORS.blocked },
    { key: 'P99', ms: model.p99Ms, color: CHART_COLORS.stalled },
  ].filter((m) => finite(m.ms))

  const hovered = hoveredIdx !== null ? model.buckets[hoveredIdx] : null

  return (
    <div className="dsh-fleet-chart-latency" style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 6 }}>
      {/* Percentile KPI badges */}
      <div className="dsh-fleet-num" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 11 }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          {markers.map((m) => (
            <span
              key={m.key}
              className="dsh-fleet-pill"
              style={{
                color: m.color,
                borderColor: `color-mix(in srgb, ${m.color} 40%, transparent)`,
                background: `color-mix(in srgb, ${m.color} 8%, transparent)`,
                fontWeight: 580,
              }}
            >
              {m.key} {formatLatencyMs(m.ms)}
            </span>
          ))}
        </div>
        <span style={{ color: CHART_COLORS.textTertiary }}>样本 {model.total}</span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        height={height}
        role="img"
        aria-label="耗时分布直方图与 P50/P90/P99 分位线"
        onMouseLeave={() => setHoveredIdx(null)}
        style={{ display: 'block', overflow: 'visible' }}
      >
        {/* Horizontal gridlines */}
        {[0, Math.ceil(maxCount / 2), maxCount].map((tick) => {
          const y = padT + innerH - (tick / maxCount) * innerH
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke={CHART_COLORS.grid}
                strokeWidth="1"
                strokeDasharray={tick === 0 ? undefined : '3 3'}
              />
              <text
                x={padL - 6}
                y={y + 3.5}
                textAnchor="end"
                fontSize="10"
                fill={CHART_COLORS.textTertiary}
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {tick}
              </text>
            </g>
          )
        })}

        {/* Histogram bars */}
        {model.buckets.map((b, i) => {
          const barH = (b.count / maxCount) * innerH
          const x = padL + i * slotW + (slotW - barW) / 2
          const y = padT + innerH - barH
          const isHovered = hoveredIdx === i
          return (
            <g key={b.label} onMouseEnter={() => setHoveredIdx(i)} style={{ cursor: 'pointer' }}>
              <rect
                x={x}
                y={y}
                width={barW}
                height={Math.max(1.5, barH)}
                rx={4}
                fill={CHART_COLORS.working}
                fillOpacity={hoveredIdx !== null && !isHovered ? 0.35 : isHovered ? 0.96 : 0.72}
                style={{ transition: 'fill-opacity 110ms ease' }}
              />
              <text
                x={padL + i * slotW + slotW / 2}
                y={height - 8}
                textAnchor="middle"
                fontSize="10"
                fill={isHovered ? CHART_COLORS.textPrimary : CHART_COLORS.textTertiary}
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {b.label}
              </text>
            </g>
          )
        })}

        {/* P50 / P90 / P99 vertical dashed rules (with horizontal label de-collision) */}
        {(() => {
          const placed = markers
            .map((m) => ({ ...m, mx: xForMs(m.ms) }))
            .filter((m) => m.mx !== null)
            .sort((a, b) => a.mx - b.mx)
          const minGap = 26
          const minX = padL + 12
          const maxX = width - padR - 12
          for (const m of placed) m.labelX = clamp(m.mx, minX, maxX)
          for (let i = 1; i < placed.length; i += 1) {
            if (placed[i].labelX - placed[i - 1].labelX < minGap) {
              placed[i].labelX = placed[i - 1].labelX + minGap
            }
          }
          if (placed.length > 0 && placed[placed.length - 1].labelX > maxX) {
            placed[placed.length - 1].labelX = maxX
            for (let i = placed.length - 2; i >= 0; i -= 1) {
              if (placed[i + 1].labelX - placed[i].labelX < minGap) {
                placed[i].labelX = Math.max(minX, placed[i + 1].labelX - minGap)
              }
            }
          }
          return placed.map((m) => (
            <g key={m.key} pointerEvents="none">
              <line
                x1={m.mx}
                y1={padT - 6}
                x2={m.mx}
                y2={padT + innerH}
                stroke={m.color}
                strokeWidth="1.5"
                strokeDasharray="3.5 2.5"
              />
              <text
                x={m.labelX}
                y={padT - 10}
                textAnchor="middle"
                fontSize="9.5"
                fontWeight="640"
                fill={m.color}
              >
                {m.key}
              </text>
            </g>
          ))
        })()}
      </svg>

      {hovered && (
        <div
          className="dsh-fleet-chart-tooltip dsh-fleet-num"
          role="status"
          style={{ ...tooltipBoxStyle, top: 28, right: 4 }}
        >
          <div style={{ fontWeight: 600 }}>区间 {hovered.label}</div>
          <div style={{ color: CHART_COLORS.textSecondary, marginTop: 2 }}>
            {hovered.count} 次样本（占比 {Math.round((hovered.count / model.total) * 100)}%）
          </div>
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * 12. ContextPressureMatrix (V6: Interactive Bubble Scatter Plot)
 *     X = turns, Y = context%, radius = totalTokens, color = cacheHit%, 80% warning line
 * ============================================================================ */

function bubbleColorForCache(cacheHitPercent) {
  if (!finite(cacheHitPercent)) return CHART_COLORS.idle
  if (cacheHitPercent >= 70) return CHART_COLORS.done
  if (cacheHitPercent >= 35) return CHART_COLORS.working
  return CHART_COLORS.blocked
}

export function ContextPressureMatrix({
  contextMatrix = null,
  panes = [],
  now = Date.now(),
  width = 480,
  height = 216,
  onSelectPane,
}) {
  const [hoveredId, setHoveredId] = useState(null)

  const paneById = useMemo(
    () => new Map((Array.isArray(panes) ? panes : []).filter(Boolean).map((p) => [p.id, p])),
    [panes],
  )

  const points = useMemo(() => {
    if (Array.isArray(contextMatrix) && contextMatrix.length > 0) {
      return contextMatrix
        .filter((item) => item && typeof item === 'object')
        .map((item, idx) => {
          const pane = paneById.get(item.paneId || item.id)
          return {
            paneId: item.paneId || item.id || `ctx-${idx}`,
            label: item.sessionTitle || (pane ? paneDisplayTitle(pane) : null) || item.label || item.paneId,
            brief: pane ? paneWorkBrief(pane) : '',
            agentKind: item.agentKind || pane?.agent?.kind || null,
            turns: finite(item.turns) ? Math.max(0, item.turns) : 1,
            contextPercent: finite(item.contextPercent) ? clamp(item.contextPercent, 0, 100) : 0,
            totalTokens: finite(item.totalTokens) ? Math.max(0, item.totalTokens) : 0,
            cacheHitPercent: finite(item.cacheHitPercent) ? clamp(item.cacheHitPercent, 0, 100) : null,
            pane,
          }
        })
    }

    // Graceful fallback derivation from panes
    return (Array.isArray(panes) ? panes : [])
      .filter((p) => p && p.agent !== null)
      .map((p) => {
        const usage = p.metrics?.usage || p.usage || {}
        const ctx = p.metrics?.context || p.context || {}
        const turns = finite(p.metrics?.turns)
          ? p.metrics.turns
          : finite(usage.turns)
            ? usage.turns
            : Math.max(1, (p.completionSeq || 0) + (p.stateChangeSeq || 0))
        const contextPercent = finite(ctx.percent)
          ? clamp(ctx.percent, 0, 100)
          : finite(p.contextPercent)
            ? clamp(p.contextPercent, 0, 100)
            : clamp(turns * 4, 4, 72)
        const totalTokens = finite(usage.totalTokens) ? Math.max(0, usage.totalTokens) : turns * 4000
        const cacheHitPercent = finite(usage.cacheHitPercent) ? usage.cacheHitPercent : null
        return {
          paneId: p.id,
          label: paneDisplayTitle(p),
          brief: paneWorkBrief(p),
          agentKind: p.agent?.kind || null,
          turns,
          contextPercent,
          totalTokens,
          cacheHitPercent,
          pane: p,
        }
      })
  }, [contextMatrix, panes, paneById])

  if (points.length === 0) {
    return (
      <div className="dsh-fleet-chart-empty" style={{ padding: '28px 12px', textAlign: 'center', fontSize: 12, color: CHART_COLORS.textTertiary }}>
        暂无会话上下文水位数据
      </div>
    )
  }

  const padL = 36
  const padR = 18
  const padT = 16
  const padB = 28
  const innerW = width - padL - padR
  const innerH = height - padT - padB
  const maxTurns = Math.max(10, Math.ceil(Math.max(...points.map((p) => p.turns), 1) / 5) * 5)
  const maxTokens = Math.max(1, ...points.map((p) => p.totalTokens))

  const xForTurns = (t) => padL + (clamp(t, 0, maxTurns) / maxTurns) * innerW
  const yForPct = (pct) => padT + innerH - (clamp(pct, 0, 100) / 100) * innerH
  const rForTokens = (tok) => 6 + Math.sqrt(clamp(tok, 0, maxTokens) / maxTokens) * 13

  const warnY = yForPct(80)
  const hoveredPt = hoveredId ? points.find((p) => p.paneId === hoveredId) : null

  return (
    <div className="dsh-fleet-chart-context-matrix" style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 6 }}>
      {/* Legend */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 11, color: CHART_COLORS.textSecondary }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: CHART_COLORS.done }} />
            <span>缓存 ≥70%</span>
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: CHART_COLORS.working }} />
            <span>35–69%</span>
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: CHART_COLORS.blocked }} />
            <span>&lt;35%</span>
          </span>
        </div>
        <span style={{ fontSize: 10.5, color: CHART_COLORS.textTertiary }}>气泡大小 = Token 总量</span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        height={height}
        role="img"
        aria-label="上下文水位气泡散点矩阵"
        onMouseLeave={() => setHoveredId(null)}
        style={{ display: 'block', overflow: 'visible' }}
      >
        {/* 80%-100% Red Warning Band */}
        <rect
          x={padL}
          y={padT}
          width={innerW}
          height={Math.max(0, warnY - padT)}
          fill={CHART_COLORS.stalled}
          fillOpacity="0.06"
        />

        {/* Y gridlines */}
        {[0, 25, 50, 75, 100].map((pct) => {
          const y = yForPct(pct)
          return (
            <g key={pct}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke={CHART_COLORS.grid}
                strokeWidth="1"
                strokeDasharray={pct === 0 ? undefined : '3 3'}
              />
              <text
                x={padL - 6}
                y={y + 3.5}
                textAnchor="end"
                fontSize="10"
                fill={CHART_COLORS.textTertiary}
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {pct}%
              </text>
            </g>
          )
        })}

        {/* 80% Red Dashed Warning Threshold Line */}
        <line
          x1={padL}
          y1={warnY}
          x2={width - padR}
          y2={warnY}
          stroke={CHART_COLORS.stalled}
          strokeWidth="1.4"
          strokeDasharray="4 3"
        />
        <text
          x={width - padR - 2}
          y={warnY - 4}
          textAnchor="end"
          fontSize="9.5"
          fontWeight="600"
          fill={CHART_COLORS.stalled}
        >
          80% 压缩预警线
        </text>

        {/* X axis ticks (turns) */}
        {[0, Math.round(maxTurns / 2), maxTurns].map((t) => (
          <text
            key={t}
            x={xForTurns(t)}
            y={height - 8}
            textAnchor={t === 0 ? 'start' : t === maxTurns ? 'end' : 'middle'}
            fontSize="10"
            fill={CHART_COLORS.textTertiary}
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            {t} 轮
          </text>
        ))}

        {/* Interactive Bubbles */}
        {points.map((pt) => {
          const cx = xForTurns(pt.turns)
          const cy = yForPct(pt.contextPercent)
          const r = rForTokens(pt.totalTokens)
          const fill = bubbleColorForCache(pt.cacheHitPercent)
          const isHovered = hoveredId === pt.paneId
          const isHighPressure = pt.contextPercent >= 80
          return (
            <g
              key={pt.paneId}
              role={onSelectPane ? 'button' : undefined}
              tabIndex={onSelectPane ? 0 : undefined}
              aria-label={`${pt.label}: ${pt.turns} 轮, 上下文 ${Math.round(pt.contextPercent)}%`}
              onMouseEnter={() => setHoveredId(pt.paneId)}
              onFocus={() => setHoveredId(pt.paneId)}
              onBlur={() => setHoveredId(null)}
              onClick={() => onSelectPane?.(pt.paneId)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onSelectPane?.(pt.paneId)
                }
              }}
              style={{ cursor: onSelectPane ? 'pointer' : 'default', outline: 'none' }}
            >
              <circle
                cx={cx}
                cy={cy}
                r={isHovered ? r + 2.5 : r}
                fill={fill}
                fillOpacity={hoveredId && !isHovered ? 0.28 : 0.72}
                stroke={isHighPressure ? CHART_COLORS.stalled : isHovered ? CHART_COLORS.textPrimary : 'var(--fleet-bg, #ffffff)'}
                strokeWidth={isHovered || isHighPressure ? 1.8 : 1.2}
                style={{ transition: 'r 120ms ease, fill-opacity 120ms ease' }}
              />
            </g>
          )
        })}
      </svg>

      {/* Rich Bubble Hover Callout */}
      {hoveredPt && (
        <div
          className="dsh-fleet-chart-tooltip dsh-fleet-num"
          role="status"
          style={{ ...tooltipBoxStyle, top: 24, left: 42, maxWidth: 270, whiteSpace: 'normal' }}
        >
          <div style={{ fontWeight: 620, marginBottom: 2 }}>{hoveredPt.label}</div>
          {hoveredPt.brief && (
            <div style={{ fontSize: 11, color: CHART_COLORS.textSecondary, marginBottom: 4 }}>
              {hoveredPt.brief.slice(0, 76)}{hoveredPt.brief.length > 76 ? '…' : ''}
            </div>
          )}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', color: CHART_COLORS.textSecondary }}>
            <span>轮次 <strong>{hoveredPt.turns}</strong></span>
            <span>
              水位{' '}
              <strong style={{ color: hoveredPt.contextPercent >= 80 ? CHART_COLORS.stalled : CHART_COLORS.textPrimary }}>
                {Math.round(hoveredPt.contextPercent)}%
              </strong>
            </span>
            <span>Token <strong>{formatCompactTokens(hoveredPt.totalTokens)}</strong></span>
            {hoveredPt.cacheHitPercent !== null && (
              <span>缓存 <strong>{Math.round(hoveredPt.cacheHitPercent)}%</strong></span>
            )}
          </div>
          {onSelectPane && (
            <div style={{ fontSize: 10.5, color: CHART_COLORS.working, marginTop: 3 }}>
              点击气泡直达该会话
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/* ============================================================================
 * V13. AgentTraceWaterfall (OpenTelemetry / Apple Instruments Turn Waterfall)
 * ============================================================================ */

const TRACE_KIND_COLORS = Object.freeze({
  llm: 'var(--fleet-c-indigo, #5856D6)',
  read: 'var(--fleet-c-teal, #30B0C7)',
  edit: 'var(--fleet-c-success, #34C759)',
  bash: 'var(--fleet-c-amber, #FF9500)',
  mcp: 'var(--fleet-c-violet, #AF52DE)',
  approval: 'var(--fleet-c-error, #FF3B30)',
  idle: 'var(--fleet-c-idle, #8E8E93)',
})

function formatSpanDuration(ms) {
  if (!finite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`
  const mins = Math.floor(ms / 60_000)
  const secs = Math.round((ms % 60_000) / 1000)
  return `${mins}m ${secs}s`
}

export function AgentTraceWaterfall({
  traceSpans = null,
  panes = [],
  selectedPaneId = null,
  onSelectPane = null,
  onSelectSpan = null,
  maxRows = 16,
  className = '',
}) {
  const [hoveredId, setHoveredId] = useState(null)
  const [inspectedId, setInspectedId] = useState(null)

  const resolvedSpans = useMemo(() => {
    const direct = normalizeTraceWaterfall(traceSpans)
    if (!direct.empty) return direct

    const paneList = Array.isArray(panes) ? panes : []
    const scoped = selectedPaneId
      ? paneList.filter((p) => p && p.id === selectedPaneId)
      : paneList
    const collected = []
    for (const p of scoped) {
      const spList = p?.metrics?.traceSpans || p?.traceSpans
      if (!Array.isArray(spList)) continue
      const pLabel = paneDisplayTitle(p)
      for (const sp of spList) {
        if (sp && typeof sp === 'object') {
          collected.push({ paneId: p.id, paneLabel: pLabel, ...sp })
        }
      }
    }
    return normalizeTraceWaterfall(collected)
  }, [traceSpans, panes, selectedPaneId])

  const visibleSpans = useMemo(
    () => resolvedSpans.spans.slice(0, Math.max(1, maxRows)),
    [resolvedSpans.spans, maxRows],
  )

  const hoveredSpan = hoveredId ? visibleSpans.find((s) => s.id === hoveredId) : null
  const inspectedSpan = inspectedId ? visibleSpans.find((s) => s.id === inspectedId) : null

  if (resolvedSpans.empty) {
    return (
      <div
        className={`dsh-fleet-chart-empty dsh-fleet-trace-empty ${className}`.trim()}
        role="status"
        style={{
          padding: '28px 14px',
          textAlign: 'center',
          fontSize: 12,
          color: CHART_COLORS.textTertiary,
          background: 'var(--fl-bg-panel, var(--fleet-card, #ffffff))',
          borderRadius: 10,
          border: '1px solid var(--fl-edge, var(--fleet-border, #e5e5ea))',
        }}
      >
        暂无 Agent Turn 追踪 Span 数据，执行模型推理或工具调用后自动采集
      </div>
    )
  }

  const activeKinds = Object.keys(TRACE_SPAN_KINDS).filter((k) => resolvedSpans.byKind[k]?.count > 0)

  const handleInspect = (span) => {
    setInspectedId((prev) => (prev === span.id ? null : span.id))
    onSelectSpan?.(span)
  }

  return (
    <div
      className={`dsh-fleet-trace-waterfall ${className}`.trim()}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '10px 12px',
        borderRadius: 10,
        background: 'var(--fl-bg-panel, var(--fleet-card, #ffffff))',
        border: '1px solid var(--fl-edge, var(--fleet-border, #e5e5ea))',
        color: CHART_COLORS.textPrimary,
      }}
    >
      {/* Top Breakdown Legend + Summary */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          fontSize: 11,
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {activeKinds.map((kindKey) => {
            const meta = TRACE_SPAN_KINDS[kindKey]
            const stat = resolvedSpans.byKind[kindKey]
            return (
              <span
                key={kindKey}
                className="dsh-fleet-num"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '2px 7px',
                  borderRadius: 6,
                  background: 'var(--fl-bg-sheet, var(--fleet-bg-subtle, #f8f9fb))',
                  border: '1px solid var(--fl-edge, var(--fleet-border, #e5e5ea))',
                  color: CHART_COLORS.textSecondary,
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 2,
                    background: TRACE_KIND_COLORS[kindKey] || TRACE_KIND_COLORS.idle,
                    flexShrink: 0,
                  }}
                />
                <span>{meta.label}</span>
                <strong style={{ color: CHART_COLORS.textPrimary }}>{stat.percent.toFixed(0)}%</strong>
              </span>
            )
          })}
        </div>

        <div className="dsh-fleet-num" style={{ display: 'inline-flex', alignItems: 'center', gap: 10, color: CHART_COLORS.textTertiary }}>
          <span>总耗时 <strong style={{ color: CHART_COLORS.textPrimary }}>{formatSpanDuration(resolvedSpans.totalDurationMs)}</strong></span>
          <span>Spans <strong style={{ color: CHART_COLORS.textPrimary }}>{resolvedSpans.spanCount}</strong></span>
          {resolvedSpans.bottleneckSpan && (
            <span>
              热点 <strong style={{ color: TRACE_KIND_COLORS[resolvedSpans.bottleneckSpan.kind] }}>{resolvedSpans.bottleneckSpan.name}</strong>
            </span>
          )}
        </div>
      </div>

      {/* Time Axis Header */}
      <div
        className="dsh-fleet-num"
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(120px, 168px) 1fr 64px',
          alignItems: 'center',
          gap: 10,
          fontSize: 10,
          color: CHART_COLORS.textTertiary,
          paddingBottom: 2,
          borderBottom: '1px solid var(--fl-edge, var(--fleet-border, #e5e5ea))',
        }}
      >
        <span>Span / 阶段</span>
        <div style={{ position: 'relative', height: 14 }}>
          {resolvedSpans.ticks.map((tick) => (
            <span
              key={tick.pct}
              style={{
                position: 'absolute',
                left: `${tick.pct}%`,
                transform: tick.pct === 0 ? 'none' : tick.pct === 100 ? 'translateX(-100%)' : 'translateX(-50%)',
                whiteSpace: 'nowrap',
              }}
            >
              {tick.label}
            </span>
          ))}
        </div>
        <span style={{ textAlign: 'right' }}>耗时</span>
      </div>

      {/* Waterfall Span Rows */}
      <div
        role="list"
        aria-label="OpenTelemetry Agent Turn 耗时瀑布流"
        style={{ display: 'flex', flexDirection: 'column', gap: 3 }}
        onMouseLeave={() => setHoveredId(null)}
      >
        {visibleSpans.map((span) => {
          const fill = TRACE_KIND_COLORS[span.kind] || TRACE_KIND_COLORS.idle
          const isHovered = hoveredId === span.id
          const isInspected = inspectedId === span.id
          const isAlert = span.status === 'error' || span.kind === 'approval'
          return (
            <div
              key={span.id}
              role="button"
              tabIndex={0}
              aria-pressed={isInspected}
              aria-label={`${span.name} (${span.kindLabel}) ${formatSpanDuration(span.durationMs)}`}
              onMouseEnter={() => setHoveredId(span.id)}
              onFocus={() => setHoveredId(span.id)}
              onBlur={() => setHoveredId(null)}
              onClick={() => handleInspect(span)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  handleInspect(span)
                }
              }}
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(120px, 168px) 1fr 64px',
                alignItems: 'center',
                gap: 10,
                padding: '4px 6px',
                borderRadius: 6,
                cursor: 'pointer',
                background: isInspected || isHovered
                  ? 'var(--fl-bg-sheet, var(--fleet-bg-subtle, #f2f2f7))'
                  : 'transparent',
                border: isInspected
                  ? `1px solid ${fill}`
                  : '1px solid transparent',
                outline: 'none',
              }}
            >
              {/* Span Label */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 2,
                    background: fill,
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: isInspected ? 600 : 500,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    color: CHART_COLORS.textPrimary,
                  }}
                  title={span.name}
                >
                  {span.name}
                </span>
                {span.turnIndex !== null && (
                  <span
                    className="dsh-fleet-num"
                    style={{
                      fontSize: 9.5,
                      color: CHART_COLORS.textTertiary,
                      flexShrink: 0,
                    }}
                  >
                    T{span.turnIndex}
                  </span>
                )}
              </div>

              {/* SVG Timeline Bar Track */}
              <svg
                viewBox="0 0 100 16"
                preserveAspectRatio="none"
                width="100%"
                height="16"
                aria-hidden="true"
                style={{ display: 'block', overflow: 'visible' }}
              >
                <rect
                  x="0"
                  y="3"
                  width="100"
                  height="10"
                  rx="2.5"
                  fill="var(--fl-bg-sheet, var(--fleet-bg-subtle, #f2f2f7))"
                />
                {[25, 50, 75].map((tickPct) => (
                  <line
                    key={tickPct}
                    x1={tickPct}
                    y1="0"
                    x2={tickPct}
                    y2="16"
                    stroke="var(--fl-edge, var(--fleet-border, #e5e5ea))"
                    strokeWidth="0.4"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                <rect
                  x={span.offsetPct}
                  y="2.5"
                  width={Math.max(1.2, span.widthPct)}
                  height="11"
                  rx="2.5"
                  fill={fill}
                  stroke={isAlert ? CHART_COLORS.stalled : 'none'}
                  strokeWidth={isAlert ? '0.8' : '0'}
                  vectorEffect="non-scaling-stroke"
                />
              </svg>

              {/* Duration */}
              <span
                className="dsh-fleet-num"
                style={{
                  textAlign: 'right',
                  fontSize: 11,
                  fontWeight: 560,
                  color: isAlert ? CHART_COLORS.stalled : CHART_COLORS.textSecondary,
                }}
              >
                {formatSpanDuration(span.durationMs)}
              </span>
            </div>
          )
        })}
      </div>

      {/* 100% Opaque Solid Hover Tooltip */}
      {hoveredSpan && (
        <div
          className="dsh-fleet-chart-tooltip dsh-fleet-num"
          role="status"
          style={{
            ...tooltipBoxStyle,
            top: 8,
            right: 12,
            maxWidth: 290,
            whiteSpace: 'normal',
            background: 'var(--fl-bg-popover, var(--fleet-menu-bg, var(--fleet-card, #ffffff)))',
            border: '1px solid var(--fl-edge-strong, var(--fleet-border, #d1d1d6))',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 620, marginBottom: 3 }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: TRACE_KIND_COLORS[hoveredSpan.kind] }} />
            <span>{hoveredSpan.name}</span>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', color: CHART_COLORS.textSecondary }}>
            <span>类型 <strong style={{ color: CHART_COLORS.textPrimary }}>{hoveredSpan.kindLabel}</strong></span>
            <span>起点 <strong style={{ color: CHART_COLORS.textPrimary }}>+{formatSpanDuration(hoveredSpan.offsetMs)}</strong></span>
            <span>耗时 <strong style={{ color: CHART_COLORS.textPrimary }}>{formatSpanDuration(hoveredSpan.durationMs)}</strong></span>
            {hoveredSpan.tokens !== null && (
              <span>Token <strong style={{ color: CHART_COLORS.textPrimary }}>{formatCompactTokens(hoveredSpan.tokens)}</strong></span>
            )}
          </div>
          {hoveredSpan.detail && (
            <div style={{ marginTop: 3, fontSize: 10.5, color: CHART_COLORS.textTertiary }}>
              {hoveredSpan.detail.slice(0, 96)}{hoveredSpan.detail.length > 96 ? '…' : ''}
            </div>
          )}
        </div>
      )}

      {/* Click-to-Inspect Solid Opaque Drawer */}
      {inspectedSpan && (
        <div
          className="dsh-fleet-trace-inspector dsh-fleet-num"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            padding: '8px 10px',
            borderRadius: 8,
            background: 'var(--fl-bg-sheet, var(--fleet-bg-subtle, #f8f9fb))',
            border: '1px solid var(--fl-edge-strong, var(--fleet-border, #d1d1d6))',
            fontSize: 11.5,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: TRACE_KIND_COLORS[inspectedSpan.kind] }} />
              <strong>{inspectedSpan.name}</strong>
              <span style={{ color: CHART_COLORS.textTertiary }}>({inspectedSpan.kindLabel})</span>
              {inspectedSpan.paneLabel && (
                <span style={{ color: CHART_COLORS.textSecondary }}>· {inspectedSpan.paneLabel}</span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', color: CHART_COLORS.textSecondary, fontSize: 11 }}>
              <span>偏移 +{formatSpanDuration(inspectedSpan.offsetMs)}</span>
              <span>持续 {formatSpanDuration(inspectedSpan.durationMs)}</span>
              <span>状态 {inspectedSpan.status}</span>
              {inspectedSpan.tokens !== null && <span>Token {formatExactTokens(inspectedSpan.tokens)}</span>}
            </div>
            {inspectedSpan.detail && (
              <div style={{ fontSize: 11, color: CHART_COLORS.textTertiary, wordBreak: 'break-all' }}>
                {inspectedSpan.detail}
              </div>
            )}
          </div>
          {inspectedSpan.paneId && typeof onSelectPane === 'function' && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => onSelectPane(inspectedSpan.paneId)}
              style={{
                padding: '4px 10px',
                borderRadius: 6,
                border: '1px solid var(--fl-edge-strong, var(--fleet-border, #d1d1d6))',
                background: 'var(--fl-bg-panel, var(--fleet-card, #ffffff))',
                color: CHART_COLORS.working,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              定位到会话
            </button>
          )}
        </div>
      )}
    </div>
  )
}
