/**
 * Zero-dependency DSH-native SVG visualization suite for Fleet Mission Control.
 * Uses DSH semantic & chart tokens exclusively (done uses state-success tokens),
 * with interactive hover callouts, keyboard accessibility, empty-state placeholders,
 * and full Light + Quartz Dark contrast legibility.
 */
import { useId, useMemo, useState } from 'react'
import { formatElapsed, isStalled } from '../../lib/fleet/attention.js'
import { AgentGlyph, IconLock, IconServer } from './icons.jsx'

export const CHART_COLORS = {
  working: 'var(--dsw-alias-state-business-primary, var(--fleet-c-working, #3964fe))',
  blocked: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, var(--fleet-c-blocked, #ff9f0a)))',
  done: 'var(--dsw-alias-state-success-primary, var(--fleet-c-success, #30d158))',
  stalled: 'var(--dsw-alias-state-error-primary, var(--fleet-c-error, #ff453a))',
  idle: 'var(--fleet-c-idle, var(--dsw-alias-text-tertiary, #8e8e93))',
  offline: 'var(--dsw-alias-text-tertiary, var(--fleet-text-3, #86868b))',
  cacheRead: 'var(--dsw-alias-state-success-primary, var(--fleet-c-success, #30d158))',
  uncachedInput: 'var(--dsw-alias-chart-system, var(--dsw-alias-state-business-primary, #3964fe))',
  cacheWrite: 'var(--dsw-alias-chart-tools, #0ea5e9)',
  output: 'var(--dsw-alias-chart-messages, #8b5cf6)',
  grid: 'var(--dsw-alias-border-l2, var(--fleet-border, rgba(0, 0, 0, 0.09)))',
  textPrimary: 'var(--dsw-alias-text-primary, var(--fleet-text, #1d1d1f))',
  textSecondary: 'var(--dsw-alias-text-secondary, var(--fleet-text-2, #515154))',
  textTertiary: 'var(--dsw-alias-text-tertiary, var(--fleet-text-3, #86868b))',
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
    label: item.label || item.title || item.name || paneId,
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

export function TokenCacheBarChart({ usageLeaders = [], onSelectPane }) {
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

          return (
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
 * 5. GateHealthStrip
 * ============================================================================ */

export function GateHealthStrip({ gateStats = null, gates = null }) {
  const [hoveredSeg, setHoveredSeg] = useState(null)

  const stats = useMemo(() => {
    if (gateStats && typeof gateStats === 'object') {
      const passed = finite(gateStats.passed) ? Math.max(0, gateStats.passed) : 0
      const failed = finite(gateStats.failed) ? Math.max(0, gateStats.failed) : 0
      const running = finite(gateStats.running) ? Math.max(0, gateStats.running) : 0
      const unknown = finite(gateStats.unknown) ? Math.max(0, gateStats.unknown) : 0
      const maxApprovalWaitMs = finite(gateStats.maxApprovalWaitSec)
        ? Math.max(0, gateStats.maxApprovalWaitSec * 1000)
        : finite(gateStats.longestBlockedMs)
          ? Math.max(0, gateStats.longestBlockedMs)
          : 0
      return { passed, failed, running, unknown, maxApprovalWaitMs }
    }

    let passed = 0
    let failed = 0
    let running = 0
    let unknown = 0
    if (Array.isArray(gates)) {
      for (const g of gates) {
        const val = typeof g === 'string' ? g : (g?.gate || g?.status)
        if (val === 'passed') passed += 1
        else if (val === 'failed') failed += 1
        else if (val === 'running') running += 1
        else if (val && val !== 'none') unknown += 1
      }
    }
    return { passed, failed, running, unknown, maxApprovalWaitMs: 0 }
  }, [gateStats, gates])

  const segments = useMemo(() => {
    const raw = [
      { key: 'passed', label: '门禁通过', count: stats.passed, color: CHART_COLORS.done },
      { key: 'running', label: '运行中', count: stats.running, color: CHART_COLORS.working },
      { key: 'failed', label: '门禁失败', count: stats.failed, color: CHART_COLORS.stalled },
      { key: 'unknown', label: '未验证/过期', count: stats.unknown, color: CHART_COLORS.idle },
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
  }, [stats])

  const decided = stats.passed + stats.failed
  const passRate = decided > 0 ? Math.round((stats.passed / decided) * 100) : null
  const hasSlaWait = stats.maxApprovalWaitMs > 0
  const hoveredItem = hoveredSeg ? segments.items.find((s) => s.key === hoveredSeg) : null

  return (
    <div className="dsh-fleet-chart-gate-strip" style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: CHART_COLORS.textPrimary }}>
            门禁健康与审批 SLA
          </span>
          <span
            className="dsh-fleet-num"
            style={{
              fontSize: 12.5,
              fontWeight: 620,
              color: passRate === null
                ? CHART_COLORS.textTertiary
                : passRate >= 80
                  ? CHART_COLORS.done
                  : passRate >= 50
                    ? CHART_COLORS.blocked
                    : CHART_COLORS.stalled,
            }}
          >
            {passRate === null ? '暂无门禁判定' : `通过率 ${passRate}%`}
          </span>
          <span className="dsh-fleet-num" style={{ fontSize: 11.5, color: CHART_COLORS.textSecondary }}>
            通过 {stats.passed} · 失败 {stats.failed}
            {stats.running > 0 ? ` · 运行 ${stats.running}` : ''}
          </span>
        </div>

        {/* Approval SLA wait indicator */}
        <span
          className={`dsh-fleet-chart-sla-badge dsh-fleet-num${hasSlaWait ? ' dsh-fleet-chart-sla-badge--warn' : ''}`}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '2px 8px',
            borderRadius: 999,
            fontSize: 11,
            fontWeight: 540,
            color: hasSlaWait ? CHART_COLORS.blocked : CHART_COLORS.done,
            border: `0.5px solid color-mix(in srgb, ${hasSlaWait ? CHART_COLORS.blocked : CHART_COLORS.done} 38%, transparent)`,
            background: `color-mix(in srgb, ${hasSlaWait ? CHART_COLORS.blocked : CHART_COLORS.done} 8%, transparent)`,
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: hasSlaWait ? CHART_COLORS.blocked : CHART_COLORS.done,
            }}
          />
          <span>
            {hasSlaWait
              ? `审批最长等待 ${formatElapsed(stats.maxApprovalWaitMs)}`
              : '审批 SLA 正常 · 无阻塞'}
          </span>
        </span>
      </div>

      {/* Segmented SVG bar */}
      <svg
        viewBox="0 0 100 8"
        width="100%"
        height="8"
        preserveAspectRatio="none"
        role="img"
        aria-label={passRate === null ? '暂无门禁数据' : `门禁通过率 ${passRate}%`}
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
              fillOpacity={hoveredSeg && hoveredSeg !== seg.key ? 0.35 : 0.9}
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
          <span> · {hoveredItem.count} 项（{hoveredItem.percent}%）</span>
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

export function FleetSwimlaneChart({
  lanes = [],
  panes = [],
  windowStart: propWindowStart,
  windowMs = 3_600_000,
  now = Date.now(),
  onSelectPane,
  onPinPane,
}) {
  const [hoveredTip, setHoveredTip] = useState(null)
  const windowStart = finite(propWindowStart) ? propWindowStart : now - windowMs
  const span = Math.max(1, windowMs)

  const entries = useMemo(
    () => normalizeSwimlaneEntries(lanes, panes, now, windowMs),
    [lanes, panes, now, windowMs],
  )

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
      {/* Legend */}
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
        <span style={{ fontSize: 10.5, color: CHART_COLORS.textTertiary }}>
          悬停色块查看起止时间与耗时 · 点击行进入工作台
        </span>
      </div>

      {/* Swimlane rows */}
      {entries.map(({ pane, status, segments }) => {
        const title = pane.title || pane.agent?.display || pane.agent?.name || pane.id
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
              gridTemplateColumns: 'minmax(170px, 235px) minmax(0, 1fr) auto',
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
            {/* Agent identity with AgentGlyph + machine badge */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <AgentGlyph kind={pane.agent?.kind} isBot={bot} isRemote={remote} size={15} />
              <span
                title={title}
                style={{
                  flex: '1 1 auto',
                  minWidth: 0,
                  fontSize: 12,
                  fontWeight: 540,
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

      {/* Bottom time axis aligned under SVG tracks */}
      <div
        className="dsh-fleet-chart-swimlane-axis"
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(170px, 235px) minmax(0, 1fr) auto',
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
