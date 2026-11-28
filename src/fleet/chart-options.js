/**
 * Pure ECharts 5 Option Builders & 3D Fleet Spatial Graph Layout (V8).
 *
 * STRICTLY PURE JS — ZERO React, DOM, echarts, or three imports so `node --test`
 * can import and verify every visualization builder directly without a browser.
 *
 * Curated Apple macOS Sequoia Light & Quartz Dark palettes (`MAC_PALETTE`),
 * frosted macOS HTML tooltips, anti-collision padding for Radar / Sankey / Latency,
 * inline Markdown table-to-chart builders, Mermaid xychart/pie builders, and
 * deterministic 3D orbital coordinates for `ThreeFleetScene`.
 */

const FONT_SANS = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", system-ui, sans-serif'
const FONT_MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace'

export const MAC_PALETTE = Object.freeze({
  light: Object.freeze({
    blue: '#007AFF',
    indigo: '#5856D6',
    teal: '#30B0C7',
    emerald: '#34C759',
    amber: '#FF9500',
    coral: '#FF3B30',
    violet: '#AF52DE',
    slate: '#8E8E93',
    cyan: '#32ADE6',
    pink: '#FF2D55',
    surface: 'rgba(255, 255, 255, 0.86)',
    surfaceSolid: '#FFFFFF',
    surfaceSubtle: 'rgba(118, 118, 128, 0.08)',
    border: 'rgba(60, 60, 67, 0.14)',
    gridLine: 'rgba(60, 60, 67, 0.09)',
    axisLine: 'rgba(60, 60, 67, 0.16)',
    textPrimary: '#1D1D1F',
    textSecondary: '#48484A',
    textTertiary: '#8E8E93',
    tooltipBg: 'rgba(255, 255, 255, 0.92)',
    tooltipBorder: 'rgba(60, 60, 67, 0.14)',
    tooltipShadow: '0 10px 30px rgba(0, 0, 0, 0.12), 0 1px 3px rgba(0, 0, 0, 0.06)',
    emptyCell: '#F2F2F7',
    emptyCellBorder: 'rgba(60, 60, 67, 0.08)',
    heatScale: Object.freeze(['#F2F2F7', '#CCE5FF', '#80BDFF', '#3395FF', '#007AFF']),
    spaceBg: '#F4F7FC',
    spaceBgEdge: '#E8EEF7',
    ringColor: '#B5C2D6',
    ringGlow: '#007AFF',
    starColor: '#7A8CA8',
    series: Object.freeze(['#007AFF', '#5856D6', '#30B0C7', '#34C759', '#FF9500', '#AF52DE', '#FF3B30']),
  }),
  dark: Object.freeze({
    blue: '#0A84FF',
    indigo: '#5E5CE6',
    teal: '#40C8E0',
    emerald: '#30D158',
    amber: '#FF9F0A',
    coral: '#FF453A',
    violet: '#BF5AF2',
    slate: '#98989D',
    cyan: '#64D2FF',
    pink: '#FF375F',
    surface: 'rgba(34, 34, 38, 0.88)',
    surfaceSolid: '#1C1C1E',
    surfaceSubtle: 'rgba(255, 255, 255, 0.06)',
    border: 'rgba(255, 255, 255, 0.12)',
    gridLine: 'rgba(255, 255, 255, 0.08)',
    axisLine: 'rgba(255, 255, 255, 0.15)',
    textPrimary: '#F5F5F7',
    textSecondary: '#AEAEB2',
    textTertiary: '#8E8E93',
    tooltipBg: 'rgba(28, 28, 32, 0.92)',
    tooltipBorder: 'rgba(255, 255, 255, 0.15)',
    tooltipShadow: '0 14px 38px rgba(0, 0, 0, 0.55), 0 1px 4px rgba(0, 0, 0, 0.32)',
    emptyCell: 'rgba(255, 255, 255, 0.055)',
    emptyCellBorder: 'rgba(255, 255, 255, 0.08)',
    heatScale: Object.freeze(['rgba(255, 255, 255, 0.055)', '#113A66', '#0D5AA8', '#0A70DB', '#0A84FF']),
    spaceBg: '#111319',
    spaceBgEdge: '#181C28',
    ringColor: '#3E4861',
    ringGlow: '#0A84FF',
    starColor: '#8CA3C7',
    series: Object.freeze(['#0A84FF', '#5E5CE6', '#40C8E0', '#30D158', '#FF9F0A', '#BF5AF2', '#FF453A']),
  }),
})

export function getMacPalette(isDark = false) {
  return isDark ? MAC_PALETTE.dark : MAC_PALETTE.light
}

export function sliceMonitorRows(rows = [], selection = null) {
  const list = Array.isArray(rows) ? rows : []
  if (!selection?.type || selection.id == null) return list
  const id = String(selection.id)
  if (selection.type === 'project') return list.filter((row) => String(row?.projectId ?? row?.project?.id ?? '') === id)
  if (selection.type === 'host') return list.filter((row) => String(row?.hostKey ?? row?.machine ?? row?.host ?? '') === id)
  return list
}

export function monitorCoverageLabel(coverage = {}, fallbackTotal = 0) {
  const total = Number.isFinite(coverage?.total) ? coverage.total : fallbackTotal
  const covered = Number.isFinite(coverage?.covered) ? coverage.covered : null
  const source = coverage?.source === 'server' ? 'L-B' : coverage?.source === 'client' ? 'L-A' : '未知来源'
  return covered === null ? '覆盖 —/' + total + ' · ' + source : '覆盖 ' + covered + '/' + total + ' · ' + source
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

function safeNum(v, fallback = 0) {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : fallback
}

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo
  return Math.max(lo, Math.min(hi, v))
}

export function hexToRgba(hex, alpha = 1) {
  const a = clamp(safeNum(alpha, 1), 0, 1)
  if (typeof hex !== 'string') return `rgba(0, 122, 255, ${a})`
  const clean = hex.trim()
  if (clean.startsWith('rgba(') || clean.startsWith('rgb(')) return clean
  const raw = clean.replace(/^#/, '')
  let r = 0
  let g = 122
  let b = 255
  if (raw.length === 3) {
    r = Number.parseInt(raw[0] + raw[0], 16) || 0
    g = Number.parseInt(raw[1] + raw[1], 16) || 0
    b = Number.parseInt(raw[2] + raw[2], 16) || 0
  } else if (raw.length >= 6) {
    r = Number.parseInt(raw.slice(0, 2), 16) || 0
    g = Number.parseInt(raw.slice(2, 4), 16) || 0
    b = Number.parseInt(raw.slice(4, 6), 16) || 0
  }
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`
}

function verticalGradient(topColor, bottomColor) {
  return {
    type: 'linear',
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: topColor },
      { offset: 1, color: bottomColor },
    ],
  }
}

function horizontalGradient(leftColor, rightColor) {
  return {
    type: 'linear',
    x: 0,
    y: 0,
    x2: 1,
    y2: 0,
    colorStops: [
      { offset: 0, color: leftColor },
      { offset: 1, color: rightColor },
    ],
  }
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatCompactTokens(n) {
  const v = safeNum(n, 0)
  if (v <= 0) return '0'
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(1)}B`
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`
  if (v >= 10_000) return `${Math.round(v / 1_000)}K`
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`
  return String(Math.round(v))
}

function formatExactNum(n) {
  const v = safeNum(n, 0)
  return Math.round(v).toLocaleString('en-US')
}

function formatClock(ts) {
  if (!finite(ts)) return ''
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function formatLatencyMs(ms) {
  if (!finite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function truncateLabel(str, maxLen = 18) {
  const s = String(str ?? '').trim()
  if (s.length <= maxLen) return s
  return `${s.slice(0, Math.max(2, maxLen - 1))}…`
}

function resolveToneColor(colorOrTone, p) {
  if (!colorOrTone) return p.blue
  if (p[colorOrTone]) return p[colorOrTone]
  return colorOrTone
}

function macTooltip(p, extra = {}) {
  return {
    confine: true,
    backgroundColor: p.tooltipBg,
    borderColor: p.tooltipBorder,
    borderWidth: 1,
    padding: [8, 12],
    textStyle: {
      color: p.textPrimary,
      fontSize: 12,
      fontFamily: FONT_SANS,
    },
    extraCssText: `border-radius:10px;backdrop-filter:blur(18px) saturate(180%);-webkit-backdrop-filter:blur(18px) saturate(180%);box-shadow:${p.tooltipShadow};`,
    ...extra,
  }
}

/* ============================================================================
 * 1. buildSparklineOption
 * ============================================================================ */

export function buildSparklineOption(values = [], color = 'blue', isDark = false) {
  const p = getMacPalette(isDark)
  const stroke = resolveToneColor(color, p)
  const raw = Array.isArray(values) ? values : []
  const points = raw.map((v) => {
    if (typeof v === 'number') return safeNum(v, 0)
    if (v && typeof v === 'object') {
      return safeNum(v.value ?? v.active ?? v.working ?? v.count ?? 0, 0)
    }
    return safeNum(v, 0)
  })
  const data = points.length >= 2 ? points : points.length === 1 ? [points[0], points[0]] : [0, 0]
  const minVal = Math.min(...data)
  const maxVal = Math.max(...data)
  const pad = maxVal === minVal ? Math.max(1, Math.abs(maxVal) * 0.25) : (maxVal - minVal) * 0.14

  return {
    animationDuration: 360,
    grid: { left: 2, right: 2, top: 4, bottom: 2, containLabel: false },
    tooltip: macTooltip(p, {
      trigger: 'axis',
      axisPointer: {
        type: 'line',
        lineStyle: { color: hexToRgba(stroke, 0.45), width: 1, type: 'dashed' },
      },
      formatter: (params) => {
        const pt = Array.isArray(params) ? params[0] : params
        if (!pt) return ''
        const val = safeNum(pt.value, 0)
        return `<span style="font-family:${FONT_MONO};font-weight:600;color:${stroke}">${val % 1 === 0 ? val : val.toFixed(1)}</span>`
      },
    }),
    xAxis: {
      type: 'category',
      show: false,
      boundaryGap: false,
      data: data.map((_, i) => i),
    },
    yAxis: {
      type: 'value',
      show: false,
      min: Math.max(0, minVal - pad),
      max: maxVal + pad,
    },
    series: [
      {
        type: 'line',
        smooth: 0.44,
        showSymbol: false,
        symbol: 'circle',
        symbolSize: 5,
        data,
        lineStyle: { width: 2, color: stroke, cap: 'round' },
        itemStyle: { color: stroke, borderColor: p.surfaceSolid, borderWidth: 1.5 },
        areaStyle: {
          color: verticalGradient(hexToRgba(stroke, isDark ? 0.32 : 0.24), hexToRgba(stroke, 0.01)),
        },
      },
    ],
  }
}

/* ============================================================================
 * 2. buildActivityAreaOption (60m Smooth Stacked Gradient Area)
 * ============================================================================ */

export function buildActivityAreaOption(series = [], isDark = false) {
  const p = getMacPalette(isDark)
  const list = Array.isArray(series) ? series : []
  const normalized = list.length > 0
    ? list.map((item, idx) => {
        if (typeof item === 'number') {
          return { idx, at: null, working: Math.max(0, safeNum(item, 0)), blocked: 0, done: 0 }
        }
        const blocked = Math.max(0, safeNum(item?.blocked, 0))
        const done = Math.max(0, safeNum(item?.done, 0))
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
    : Array.from({ length: 12 }, (_, idx) => ({ idx, at: null, working: 0, blocked: 0, done: 0 }))

  const count = normalized.length
  const xLabels = normalized.map((d, idx) => {
    if (idx === count - 1) return '现在'
    if (finite(d.at)) return formatClock(d.at)
    const minsAgo = Math.round(((count - 1 - idx) / Math.max(1, count - 1)) * 60)
    return `-${minsAgo}m`
  })

  return {
    animationDuration: 450,
    color: [p.emerald, p.blue, p.amber],
    tooltip: macTooltip(p, {
      trigger: 'axis',
      axisPointer: {
        type: 'line',
        lineStyle: { color: p.textTertiary, width: 1, type: 'dashed' },
      },
      formatter: (params) => {
        const rows = Array.isArray(params) ? params : [params]
        if (!rows.length) return ''
        const title = escapeHtml(rows[0].axisValueLabel || rows[0].name || '')
        const lines = rows
          .slice()
          .reverse()
          .map((r) => {
            const val = safeNum(r.value, 0)
            return `<div style="display:flex;align-items:center;justify-content:space-between;gap:16px;margin-top:3px">
              <span style="display:inline-flex;align-items:center;gap:6px;color:${p.textSecondary}">
                <span style="width:7px;height:7px;border-radius:50%;background:${r.color};display:inline-block"></span>
                ${escapeHtml(r.seriesName)}
              </span>
              <strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${val}</strong>
            </div>`
          })
          .join('')
        return `<div style="font-weight:600;margin-bottom:4px;font-family:${FONT_MONO}">${title}</div>${lines}`
      },
    }),
    legend: {
      top: 0,
      right: 6,
      itemWidth: 10,
      itemHeight: 6,
      itemGap: 14,
      icon: 'roundRect',
      textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      data: ['运行中', '待审批', '已完成'],
    },
    grid: {
      left: 34,
      right: 16,
      top: 34,
      bottom: 24,
      containLabel: false,
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: xLabels,
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: {
        color: p.textTertiary,
        fontSize: 10.5,
        fontFamily: FONT_MONO,
        interval: Math.max(0, Math.floor(count / 5) - 1),
      },
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
      min: 0,
      splitNumber: 3,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
      axisLabel: { color: p.textTertiary, fontSize: 10.5, fontFamily: FONT_MONO },
    },
    series: [
      {
        name: '已完成',
        type: 'line',
        stack: 'fleet',
        smooth: 0.36,
        showSymbol: false,
        symbol: 'circle',
        symbolSize: 6,
        lineStyle: { width: 1.8, color: p.emerald },
        itemStyle: { color: p.emerald, borderColor: p.surfaceSolid, borderWidth: 1.5 },
        areaStyle: {
          color: verticalGradient(hexToRgba(p.emerald, isDark ? 0.3 : 0.24), hexToRgba(p.emerald, 0.02)),
        },
        emphasis: { focus: 'series' },
        data: normalized.map((d) => d.done),
      },
      {
        name: '运行中',
        type: 'line',
        stack: 'fleet',
        smooth: 0.36,
        showSymbol: false,
        symbol: 'circle',
        symbolSize: 6,
        lineStyle: { width: 2.2, color: p.blue },
        itemStyle: { color: p.blue, borderColor: p.surfaceSolid, borderWidth: 1.5 },
        areaStyle: {
          color: verticalGradient(hexToRgba(p.blue, isDark ? 0.36 : 0.28), hexToRgba(p.blue, 0.03)),
        },
        emphasis: { focus: 'series' },
        data: normalized.map((d) => d.working),
      },
      {
        name: '待审批',
        type: 'line',
        stack: 'fleet',
        smooth: 0.36,
        showSymbol: false,
        symbol: 'circle',
        symbolSize: 6,
        lineStyle: { width: 1.9, color: p.amber },
        itemStyle: { color: p.amber, borderColor: p.surfaceSolid, borderWidth: 1.5 },
        areaStyle: {
          color: verticalGradient(hexToRgba(p.amber, isDark ? 0.38 : 0.3), hexToRgba(p.amber, 0.03)),
        },
        emphasis: { focus: 'series' },
        data: normalized.map((d) => d.blocked),
      },
    ],
  }
}

/* ============================================================================
 * 3. buildStatusDonutOption (Rounded macOS Donut with Center Readout)
 * ============================================================================ */

export function buildStatusDonutOption(statusCounts = null, isDark = false) {
  const p = getMacPalette(isDark)
  const sc = statusCounts && typeof statusCounts === 'object' ? statusCounts : {}
  const defs = [
    { key: 'working', name: '运行中', value: Math.max(0, safeNum(sc.working, 0)), color: p.blue },
    { key: 'blocked', name: '待审批', value: Math.max(0, safeNum(sc.blocked, 0)), color: p.amber },
    { key: 'done', name: '已完成', value: Math.max(0, safeNum(sc.done, 0)), color: p.emerald },
    { key: 'stalled', name: '停滞', value: Math.max(0, safeNum(sc.stalled, 0)), color: p.coral },
    { key: 'idle', name: '空闲', value: Math.max(0, safeNum(sc.idle, 0)), color: p.slate },
  ]
  const total = defs.reduce((acc, d) => acc + d.value, 0)
  const activeSlices = defs
    .filter((d) => d.value > 0)
    .map((d) => ({
      name: d.name,
      value: d.value,
      statusKey: d.key,
      itemStyle: { color: d.color, borderRadius: 6, borderColor: p.surfaceSolid, borderWidth: 1.5 },
    }))

  const countByName = Object.fromEntries(defs.map((d) => [d.name, d.value]))

  return {
    animationDuration: 460,
    title: {
      text: String(total),
      subtext: total > 0 ? '在线 Agent' : '暂无在线',
      left: '33%',
      top: '41%',
      textAlign: 'center',
      itemGap: 4,
      textStyle: {
        fontSize: 26,
        fontWeight: 650,
        color: p.textPrimary,
        fontFamily: FONT_MONO,
      },
      subtextStyle: {
        fontSize: 11,
        color: p.textTertiary,
        fontFamily: FONT_SANS,
      },
    },
    tooltip: macTooltip(p, {
      trigger: 'item',
      formatter: (params) => {
        if (!params || params.data?.placeholder) return ''
        const val = safeNum(params.value, 0)
        const pct = total > 0 ? Math.round((val / total) * 100) : 0
        return `<div style="display:flex;align-items:center;gap:6px;font-weight:600">
          <span style="width:8px;height:8px;border-radius:50%;background:${params.color};display:inline-block"></span>
          <span>${escapeHtml(params.name)}</span>
        </div>
        <div style="margin-top:3px;font-family:${FONT_MONO};color:${p.textSecondary}">${val} / ${total}（${pct}%）</div>`
      },
    }),
    legend: {
      orient: 'vertical',
      right: 10,
      top: 'middle',
      itemWidth: 9,
      itemHeight: 9,
      itemGap: 10,
      icon: 'circle',
      textStyle: { color: p.textSecondary, fontSize: 12, fontFamily: FONT_SANS },
      formatter: (name) => {
        const c = countByName[name] ?? 0
        const pct = total > 0 ? Math.round((c / total) * 100) : 0
        return `${name}  ${c} (${pct}%)`
      },
      data: defs.map((d) => d.name),
    },
    series: [
      {
        name: '舰队状态',
        type: 'pie',
        radius: ['58%', '80%'],
        center: ['34%', '50%'],
        avoidLabelOverlap: true,
        padAngle: 2,
        itemStyle: {
          borderRadius: 6,
          borderColor: p.surfaceSolid,
          borderWidth: 1.5,
        },
        label: { show: false },
        labelLine: { show: false },
        emphasis: {
          scale: true,
          scaleSize: 5,
        },
        data: activeSlices.length > 0
          ? activeSlices
          : [
              {
                name: '暂无在线',
                value: 1,
                placeholder: true,
                itemStyle: { color: p.emptyCell, borderRadius: 6, borderWidth: 0 },
                tooltip: { show: false },
              },
            ],
      },
    ],
  }
}

/* ============================================================================
 * 4. buildTokenSankeyOption (Gradient Links, Zero Label Collision)
 * ============================================================================ */

const SANKEY_BUCKET_LABELS = {
  cacheRead: '缓存命中读',
  uncachedInput: '未缓存输入',
  output: '模型输出',
  cacheWrite: '缓存写入',
}

export function buildTokenSankeyOption(sankeyFlows = null, isDark = false) {
  const p = getMacPalette(isDark)
  if (!sankeyFlows || typeof sankeyFlows !== 'object') return null

  const bucketColors = {
    cacheRead: p.emerald,
    uncachedInput: p.blue,
    output: p.violet,
    cacheWrite: p.teal,
  }
  const agentColors = {
    agy: p.indigo,
    claude: p.amber,
    codex: p.emerald,
    pi: p.teal,
    opencode: p.violet,
    bot: p.blue,
  }
  const hostColors = [p.blue, p.teal, p.indigo, p.violet]

  const nodeMap = new Map()
  const addNode = (id, displayName, depth, color, rawKey) => {
    if (!nodeMap.has(id)) {
      nodeMap.set(id, {
        name: id,
        displayName,
        depth,
        rawKey,
        itemStyle: { color, borderRadius: 4, borderWidth: 0 },
      })
    }
  }

  const rawLinks = Array.isArray(sankeyFlows.links) ? sankeyFlows.links : []
  if (rawLinks.length === 0) return null

  const hosts = Array.isArray(sankeyFlows.hosts) ? sankeyFlows.hosts : []
  const agents = Array.isArray(sankeyFlows.agents) ? sankeyFlows.agents : []
  const buckets = Array.isArray(sankeyFlows.tokenBuckets || sankeyFlows.buckets)
    ? (sankeyFlows.tokenBuckets || sankeyFlows.buckets)
    : ['cacheRead', 'uncachedInput', 'output']

  const hostIdOf = (h) => `host::${String(h).replace(/^host:/, '')}`
  const agentIdOf = (a) => `agent::${String(a).replace(/^agent:/, '')}`
  const bucketIdOf = (b) => `bucket::${String(b).replace(/^bucket:/, '')}`

  hosts.forEach((item, idx) => {
    const raw = typeof item === 'string' ? item : (item?.id || item?.key || item?.label || `host-${idx}`)
    const clean = String(raw).replace(/^host:/, '')
    const label = (typeof item === 'object' && item?.label) || (clean === 'local' ? '本机' : clean)
    addNode(hostIdOf(clean), label, 0, hostColors[idx % hostColors.length], clean)
  })

  agents.forEach((item, idx) => {
    const raw = typeof item === 'string' ? item : (item?.id || item?.key || item?.label || `agent-${idx}`)
    const clean = String(raw).replace(/^agent:/, '')
    const label = (typeof item === 'object' && item?.label) || clean
    const color = agentColors[clean.toLowerCase()] || p.series[(idx + 1) % p.series.length]
    addNode(agentIdOf(clean), label, 1, color, clean)
  })

  buckets.forEach((item, idx) => {
    const raw = typeof item === 'string' ? item : (item?.id || item?.key || item?.label || `bucket-${idx}`)
    const clean = String(raw).replace(/^bucket:/, '')
    const label = (typeof item === 'object' && item?.label) || SANKEY_BUCKET_LABELS[clean] || clean
    const color = bucketColors[clean] || p.series[(idx + 3) % p.series.length]
    addNode(bucketIdOf(clean), label, 2, color, clean)
  })

  const linkAgg = new Map()
  for (const lk of rawLinks) {
    if (!lk || typeof lk !== 'object') continue
    const val = Math.max(0, safeNum(lk.value, 0))
    if (val <= 0) continue

    const rawFrom = String(lk.from ?? lk.source ?? '').trim()
    const rawTo = String(lk.to ?? lk.target ?? '').trim()
    if (!rawFrom || !rawTo) continue

    let sourceId = null
    let targetId = null

    if (lk.kind === 'host-agent' || rawFrom.startsWith('host:') || nodeMap.has(hostIdOf(rawFrom))) {
      const hClean = rawFrom.replace(/^host:/, '')
      const aClean = rawTo.replace(/^agent:/, '')
      sourceId = hostIdOf(hClean)
      targetId = agentIdOf(aClean)
      addNode(sourceId, hClean === 'local' ? '本机' : hClean, 0, hostColors[nodeMap.size % hostColors.length], hClean)
      addNode(targetId, aClean, 1, agentColors[aClean.toLowerCase()] || p.indigo, aClean)
    } else if (lk.kind === 'agent-token' || rawTo.startsWith('bucket:') || SANKEY_BUCKET_LABELS[rawTo.replace(/^bucket:/, '')] || nodeMap.has(bucketIdOf(rawTo))) {
      const aClean = rawFrom.replace(/^agent:/, '')
      const bClean = rawTo.replace(/^bucket:/, '')
      sourceId = agentIdOf(aClean)
      targetId = bucketIdOf(bClean)
      addNode(sourceId, aClean, 1, agentColors[aClean.toLowerCase()] || p.indigo, aClean)
      addNode(targetId, SANKEY_BUCKET_LABELS[bClean] || bClean, 2, bucketColors[bClean] || p.teal, bClean)
    } else {
      // Generic fallback DAG mapping
      sourceId = `n0::${rawFrom}`
      targetId = `n1::${rawTo}`
      addNode(sourceId, rawFrom, 0, p.blue, rawFrom)
      addNode(targetId, rawTo, 1, p.teal, rawTo)
    }

    if (sourceId === targetId) continue
    const srcNode = nodeMap.get(sourceId)
    const dstNode = nodeMap.get(targetId)
    if (!srcNode || !dstNode || srcNode.depth >= dstNode.depth) continue

    const key = `${sourceId}\0${targetId}`
    linkAgg.set(key, (linkAgg.get(key) || 0) + val)
  }

  const links = []
  const usedNodes = new Set()
  for (const [key, value] of linkAgg.entries()) {
    const [source, target] = key.split('\0')
    usedNodes.add(source)
    usedNodes.add(target)
    links.push({ source, target, value })
  }

  if (links.length === 0) return null

  const data = [...nodeMap.values()].filter((n) => usedNodes.has(n.name))
  const displayById = Object.fromEntries(data.map((n) => [n.name, n.displayName]))
  const totalOut = links
    .filter((l) => nodeMap.get(l.source)?.depth === 0)
    .reduce((acc, l) => acc + l.value, 0) || links.reduce((acc, l) => acc + l.value, 0) || 1

  return {
    animationDuration: 520,
    tooltip: macTooltip(p, {
      trigger: 'item',
      triggerOn: 'mousemove',
      formatter: (params) => {
        if (!params) return ''
        if (params.dataType === 'edge') {
          const sName = escapeHtml(displayById[params.data.source] || params.data.source)
          const tName = escapeHtml(displayById[params.data.target] || params.data.target)
          const v = safeNum(params.data.value, 0)
          const pct = Math.round((v / totalOut) * 1000) / 10
          return `<div style="font-weight:600">${sName} → ${tName}</div>
            <div style="margin-top:3px;font-family:${FONT_MONO};color:${p.textSecondary}">${formatExactNum(v)} tokens（${pct}%）</div>`
        }
        const name = escapeHtml(displayById[params.name] || params.name)
        const v = safeNum(params.value, 0)
        const pct = Math.round((v / totalOut) * 1000) / 10
        return `<div style="font-weight:600">${name}</div>
          <div style="margin-top:3px;font-family:${FONT_MONO};color:${p.textSecondary}">${formatExactNum(v)} tokens（${pct}%）</div>`
      },
    }),
    series: [
      {
        type: 'sankey',
        left: 16,
        right: 140,
        top: 16,
        bottom: 16,
        nodeWidth: 12,
        nodeGap: 16,
        layoutIterations: 32,
        draggable: false,
        emphasis: { focus: 'adjacency' },
        lineStyle: {
          color: 'gradient',
          curveness: 0.5,
          opacity: isDark ? 0.42 : 0.34,
        },
        label: {
          show: true,
          position: 'right',
          distance: 8,
          color: p.textPrimary,
          fontSize: 11.5,
          fontWeight: 540,
          fontFamily: FONT_SANS,
          overflow: 'truncate',
          width: 128,
          formatter: (params) => {
            const label = displayById[params.name] || params.name
            return `${truncateLabel(label, 12)} ${formatCompactTokens(params.value)}`
          },
        },
        levels: [
          { depth: 0, itemStyle: { borderRadius: 4 } },
          { depth: 1, itemStyle: { borderRadius: 4 } },
          { depth: 2, itemStyle: { borderRadius: 4 } },
        ],
        data,
        links,
      },
    ],
  }
}

/* ============================================================================
 * 5. buildAgentRadarOption (Zero Axis Label Collision: radius '60%', axisNameGap 14)
 * ============================================================================ */

const DEFAULT_RADAR_AXES = ['速度', '缓存', '余量', '完成度', '流畅']

export function buildAgentRadarOption(radarSeries = null, selectedPaneId = null, isDark = false) {
  const p = getMacPalette(isDark)
  if (!radarSeries || typeof radarSeries !== 'object') return null

  const rawAxes = Array.isArray(radarSeries.axes) && radarSeries.axes.length >= 3
    ? radarSeries.axes.slice(0, 5)
    : DEFAULT_RADAR_AXES
  const axes = rawAxes.map((ax, idx) => (idx === 3 ? '完成度' : String(ax || DEFAULT_RADAR_AXES[idx] || `维度${idx + 1}`)))

  const baseline = axes.map((_, idx) => clamp(safeNum(radarSeries.baseline?.[idx], 0), 0, 100))
  const agents = Array.isArray(radarSeries.agents) ? radarSeries.agents.filter(Boolean) : []
  const activeAgent = (selectedPaneId && agents.find((a) => a.paneId === selectedPaneId))
    || agents[0]
    || null

  const activeName = activeAgent ? truncateLabel(activeAgent.label || activeAgent.paneId || '当前 Agent', 18) : null
  const activeValues = activeAgent
    ? axes.map((_, idx) => clamp(safeNum(activeAgent.values?.[idx], 0), 0, 100))
    : null

  const seriesData = [
    {
      name: '舰队基线',
      value: baseline,
      symbol: 'none',
      lineStyle: { color: p.textTertiary, width: 1.5, type: 'dashed' },
      itemStyle: { color: p.textTertiary },
      areaStyle: { color: hexToRgba(p.slate, isDark ? 0.14 : 0.1) },
    },
  ]

  if (activeValues && activeName) {
    seriesData.push({
      name: activeName,
      value: activeValues,
      symbol: 'circle',
      symbolSize: 6,
      lineStyle: { color: p.blue, width: 2.2 },
      itemStyle: { color: p.blue, borderColor: p.surfaceSolid, borderWidth: 1.5 },
      areaStyle: {
        color: verticalGradient(hexToRgba(p.blue, isDark ? 0.34 : 0.26), hexToRgba(p.indigo, isDark ? 0.12 : 0.08)),
      },
    })
  }

  return {
    animationDuration: 480,
    tooltip: macTooltip(p, {
      trigger: 'item',
      formatter: (params) => {
        if (!params || !Array.isArray(params.value)) return ''
        const rows = axes
          .map((ax, idx) => `<div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px">
            <span style="color:${p.textSecondary}">${escapeHtml(ax)}</span>
            <strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${Math.round(safeNum(params.value[idx], 0))}</strong>
          </div>`)
          .join('')
        return `<div style="font-weight:600;margin-bottom:4px;color:${params.color || p.textPrimary}">${escapeHtml(params.name)}</div>${rows}`
      },
    }),
    legend: {
      top: 0,
      left: 'center',
      itemWidth: 10,
      itemHeight: 6,
      itemGap: 14,
      icon: 'roundRect',
      textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      data: activeName ? [activeName, '舰队基线'] : ['舰队基线'],
    },
    radar: {
      center: ['50%', '56%'],
      radius: '60%',
      startAngle: 90,
      splitNumber: 4,
      axisNameGap: 14,
      indicator: axes.map((name) => ({ name, max: 100 })),
      axisName: {
        color: p.textSecondary,
        fontSize: 11.5,
        fontWeight: 560,
        fontFamily: FONT_SANS,
        padding: [2, 4],
      },
      splitLine: { lineStyle: { color: p.gridLine, width: 1 } },
      splitArea: { areaStyle: { color: [p.surfaceSubtle, 'transparent'] } },
      axisLine: { lineStyle: { color: p.axisLine } },
    },
    series: [
      {
        name: '五维效能',
        type: 'radar',
        data: seriesData,
      },
    ],
  }
}

/* ============================================================================
 * 6. buildTokenCacheBarOption (Horizontal Rounded Stacked Bars)
 * ============================================================================ */

export function buildTokenCacheBarOption(usageLeaders = [], isDark = false) {
  const p = getMacPalette(isDark)
  if (!Array.isArray(usageLeaders) || usageLeaders.length === 0) return null

  const normalized = usageLeaders
    .map((item, idx) => {
      if (!item || typeof item !== 'object') return null
      const u = item.usage && typeof item.usage === 'object' ? item.usage : item
      const cacheRead = Math.max(0, safeNum(u.cacheReadTokens ?? u.cacheRead, 0))
      const uncachedInput = Math.max(0, safeNum(u.uncachedInputTokens ?? u.uncachedInput, 0))
      const cacheWrite = Math.max(0, safeNum(u.cacheWriteTokens ?? u.cacheWrite, 0))
      const output = Math.max(0, safeNum(u.outputTokens ?? u.output, 0))
      const sum = cacheRead + uncachedInput + cacheWrite + output
      const total = Math.max(sum, safeNum(u.totalTokens, 0))
      if (total <= 0) return null
      const denom = cacheRead + uncachedInput + cacheWrite
      const cacheHitPercent = finite(u.cacheHitPercent)
        ? clamp(u.cacheHitPercent, 0, 100)
        : denom > 0
          ? Math.round((cacheRead / denom) * 1000) / 10
          : null
      const paneId = item.paneId || item.id || `usage-${idx}`
      return {
        paneId,
        label: item.sessionTitle || item.label || item.title || paneId,
        cacheRead,
        uncachedInput: uncachedInput + cacheWrite,
        output,
        total,
        cacheHitPercent,
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.total - a.total)
    .slice(0, 8)
    .reverse()

  if (normalized.length === 0) return null

  return {
    animationDuration: 460,
    color: [p.emerald, p.blue, p.violet],
    tooltip: macTooltip(p, {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: p.surfaceSubtle } },
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params]
        if (!list.length) return ''
        const idx = list[0].dataIndex
        const row = normalized[idx]
        if (!row) return ''
        const hitStr = row.cacheHitPercent !== null ? ` · 缓存命中 ${Math.round(row.cacheHitPercent)}%` : ''
        const lines = list
          .map((r) => `<div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px">
            <span style="display:inline-flex;align-items:center;gap:6px;color:${p.textSecondary}">
              <span style="width:7px;height:7px;border-radius:2px;background:${r.color};display:inline-block"></span>
              ${escapeHtml(r.seriesName)}
            </span>
            <strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${formatExactNum(r.value)}</strong>
          </div>`)
          .join('')
        return `<div style="font-weight:600;margin-bottom:3px">${escapeHtml(row.label)}</div>
          <div style="font-size:11px;color:${p.textTertiary};margin-bottom:4px;font-family:${FONT_MONO}">总计 ${formatCompactTokens(row.total)}${hitStr}</div>${lines}`
      },
    }),
    legend: {
      top: 0,
      right: 6,
      itemWidth: 9,
      itemHeight: 9,
      itemGap: 14,
      icon: 'roundRect',
      textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      data: ['缓存命中', '未缓存输入', '输出'],
    },
    grid: {
      left: 118,
      right: 22,
      top: 32,
      bottom: 22,
      containLabel: false,
    },
    xAxis: {
      type: 'value',
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
      axisLabel: {
        color: p.textTertiary,
        fontSize: 10.5,
        fontFamily: FONT_MONO,
        formatter: (val) => formatCompactTokens(val),
      },
    },
    yAxis: {
      type: 'category',
      data: normalized.map((r) => truncateLabel(r.label, 14)),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: { color: p.textPrimary, fontSize: 11.5, fontFamily: FONT_SANS },
    },
    series: [
      {
        name: '缓存命中',
        type: 'bar',
        stack: 'tokens',
        barMaxWidth: 16,
        itemStyle: { color: horizontalGradient(hexToRgba(p.emerald, 0.85), p.emerald), borderRadius: [5, 0, 0, 5] },
        data: normalized.map((r) => ({ value: r.cacheRead, paneId: r.paneId })),
      },
      {
        name: '未缓存输入',
        type: 'bar',
        stack: 'tokens',
        barMaxWidth: 16,
        itemStyle: { color: horizontalGradient(hexToRgba(p.blue, 0.85), p.blue) },
        data: normalized.map((r) => ({ value: r.uncachedInput, paneId: r.paneId })),
      },
      {
        name: '输出',
        type: 'bar',
        stack: 'tokens',
        barMaxWidth: 16,
        itemStyle: { color: horizontalGradient(hexToRgba(p.violet, 0.85), p.violet), borderRadius: [0, 5, 5, 0] },
        data: normalized.map((r) => ({ value: r.output, paneId: r.paneId })),
      },
    ],
  }
}

/* ============================================================================
 * 7. buildContextScatterOption (Bubble Scatter + 80% Dashed Warning MarkLine)
 * ============================================================================ */

export function buildContextScatterOption(contextMatrix = [], isDark = false) {
  const p = getMacPalette(isDark)
  if (!Array.isArray(contextMatrix) || contextMatrix.length === 0) return null

  const points = contextMatrix
    .filter((item) => item && typeof item === 'object')
    .map((item, idx) => ({
      paneId: item.paneId || item.id || `ctx-${idx}`,
      label: item.sessionTitle || item.label || item.paneId || `Agent ${idx + 1}`,
      turns: Math.max(0, safeNum(item.turns, 1)),
      contextPercent: clamp(safeNum(item.contextPercent, 0), 0, 100),
      totalTokens: Math.max(0, safeNum(item.totalTokens, 0)),
      cacheHitPercent: finite(item.cacheHitPercent) ? clamp(item.cacheHitPercent, 0, 100) : null,
      status: item.status || 'idle',
    }))

  if (points.length === 0) return null

  const maxTokens = Math.max(1, ...points.map((pt) => pt.totalTokens))
  const maxTurns = Math.max(10, Math.ceil(Math.max(...points.map((pt) => pt.turns), 1) / 5) * 5)

  const colorForCache = (pct) => {
    if (pct === null) return p.indigo
    if (pct >= 70) return p.emerald
    if (pct >= 35) return p.blue
    return p.amber
  }

  const data = points.map((pt) => {
    const size = Math.round(12 + Math.sqrt(clamp(pt.totalTokens / maxTokens, 0, 1)) * 22)
    const fill = colorForCache(pt.cacheHitPercent)
    const isHigh = pt.contextPercent >= 80
    return {
      name: pt.label,
      value: [pt.turns, pt.contextPercent, pt.totalTokens],
      paneId: pt.paneId,
      cacheHitPercent: pt.cacheHitPercent,
      symbolSize: size,
      itemStyle: {
        color: hexToRgba(fill, isDark ? 0.78 : 0.72),
        borderColor: isHigh ? p.coral : fill,
        borderWidth: isHigh ? 2.2 : 1.4,
        shadowBlur: isHigh ? 10 : 6,
        shadowColor: hexToRgba(isHigh ? p.coral : fill, 0.32),
      },
    }
  })

  return {
    animationDuration: 480,
    tooltip: macTooltip(p, {
      trigger: 'item',
      formatter: (params) => {
        const d = params?.data
        if (!d) return ''
        const [turns, ctxPct, tokens] = d.value || [0, 0, 0]
        const hitStr = d.cacheHitPercent !== null ? `${Math.round(d.cacheHitPercent)}%` : '—'
        const ctxColor = ctxPct >= 80 ? p.coral : ctxPct >= 65 ? p.amber : p.textPrimary
        return `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(d.name)}</div>
          <div style="display:flex;gap:14px;font-family:${FONT_MONO};font-size:11.5px;color:${p.textSecondary}">
            <span>轮次 <strong style="color:${p.textPrimary}">${turns}</strong></span>
            <span>上下文 <strong style="color:${ctxColor}">${Math.round(ctxPct)}%</strong></span>
            <span>Token <strong style="color:${p.textPrimary}">${formatCompactTokens(tokens)}</strong></span>
            <span>缓存 <strong style="color:${p.textPrimary}">${hitStr}</strong></span>
          </div>`
      },
    }),
    grid: {
      left: 42,
      right: 22,
      top: 24,
      bottom: 30,
      containLabel: false,
    },
    xAxis: {
      type: 'value',
      name: '轮次',
      nameLocation: 'end',
      nameGap: 6,
      nameTextStyle: { color: p.textTertiary, fontSize: 10.5, fontFamily: FONT_SANS },
      min: 0,
      max: maxTurns,
      splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
      axisLine: { lineStyle: { color: p.axisLine } },
      axisLabel: { color: p.textTertiary, fontSize: 10.5, fontFamily: FONT_MONO },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: 100,
      splitNumber: 4,
      splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
      axisLine: { show: false },
      axisLabel: {
        color: p.textTertiary,
        fontSize: 10.5,
        fontFamily: FONT_MONO,
        formatter: '{value}%',
      },
    },
    series: [
      {
        name: '上下文水位',
        type: 'scatter',
        data,
        emphasis: {
          scale: 1.25,
          focus: 'self',
        },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: p.coral, width: 1.5, type: 'dashed' },
          label: {
            show: true,
            position: 'insideEndTop',
            formatter: '80% 压缩预警',
            color: p.coral,
            fontSize: 10.5,
            fontWeight: 600,
            fontFamily: FONT_SANS,
          },
          data: [{ yAxis: 80 }],
        },
      },
    ],
  }
}

/* ============================================================================
 * 8. buildToolTreemapOption (Rounded macOS Tiles)
 * ============================================================================ */

export function buildToolTreemapOption(toolMix = null, isDark = false) {
  const p = getMacPalette(isDark)
  if (!toolMix || typeof toolMix !== 'object') return null

  const src = toolMix.totals && typeof toolMix.totals === 'object' ? toolMix.totals : toolMix
  const defs = [
    { key: 'read', name: 'Read 读取', color: p.blue },
    { key: 'edit', name: 'Edit 编辑', color: p.emerald },
    { key: 'bash', name: 'Bash 执行', color: p.amber },
    { key: 'search', name: 'Search 检索', color: p.teal },
    { key: 'mcp', name: 'MCP 集成', color: p.violet },
    { key: 'other', name: 'Other 其它', color: p.slate },
  ]

  const items = defs
    .map((d) => ({
      name: d.name,
      toolKey: d.key,
      value: Math.max(0, safeNum(src[d.key], 0)),
      itemStyle: {
        color: verticalGradient(d.color, hexToRgba(d.color, isDark ? 0.72 : 0.84)),
        borderRadius: 8,
        gapWidth: 4,
        borderColor: p.surfaceSolid,
      },
    }))
    .filter((it) => it.value > 0)

  if (items.length === 0) return null
  const total = items.reduce((acc, it) => acc + it.value, 0)

  return {
    animationDuration: 460,
    tooltip: macTooltip(p, {
      trigger: 'item',
      formatter: (params) => {
        if (!params) return ''
        const v = safeNum(params.value, 0)
        const pct = total > 0 ? Math.round((v / total) * 1000) / 10 : 0
        return `<div style="font-weight:600">${escapeHtml(params.name)}</div>
          <div style="margin-top:3px;font-family:${FONT_MONO};color:${p.textSecondary}">${formatExactNum(v)} / ${formatExactNum(total)} 次（${pct}%）</div>`
      },
    }),
    series: [
      {
        type: 'treemap',
        left: 2,
        right: 2,
        top: 2,
        bottom: 2,
        roam: false,
        nodeClick: false,
        breadcrumb: { show: false },
        itemStyle: {
          borderRadius: 8,
          gapWidth: 4,
          borderColor: p.surfaceSolid,
        },
        label: {
          show: true,
          position: 'insideTopLeft',
          distance: 8,
          color: '#FFFFFF',
          fontFamily: FONT_SANS,
          formatter: (params) => {
            const v = safeNum(params.value, 0)
            const pct = total > 0 ? Math.round((v / total) * 100) : 0
            return `{name|${params.name}}\n{meta|${pct}% · ${v} 次}`
          },
          rich: {
            name: { color: '#FFFFFF', fontSize: 12, fontWeight: 620, lineHeight: 18 },
            meta: { color: 'rgba(255,255,255,0.88)', fontSize: 11, fontFamily: FONT_MONO, lineHeight: 16 },
          },
        },
        data: items,
      },
    ],
  }
}

/* ============================================================================
 * 9. buildLatencyHistogramOption (Gradient Bars + Non-Overlapping P50/P90/P99)
 * ============================================================================ */

export function buildLatencyHistogramOption(latencyStats = null, isDark = false) {
  const p = getMacPalette(isDark)
  if (!latencyStats || typeof latencyStats !== 'object') return null

  const rawBuckets = latencyStats.buckets || latencyStats.histogramBuckets
  if (!Array.isArray(rawBuckets) || rawBuckets.length === 0) return null

  const buckets = rawBuckets.map((b, i) => ({
    label: String(b?.label || `#${i + 1}`),
    minMs: safeNum(b?.minMs, i * 1000),
    maxMs: finite(b?.maxMs) ? b.maxMs : null,
    count: Math.max(0, safeNum(b?.count, 0)),
  }))

  const total = buckets.reduce((acc, b) => acc + b.count, 0)
  if (total <= 0) return null

  const bucketIdxForMs = (ms) => {
    if (!finite(ms)) return null
    for (let i = 0; i < buckets.length; i += 1) {
      const b = buckets[i]
      if (b.maxMs === null || ms < b.maxMs || i === buckets.length - 1) return i
    }
    return buckets.length - 1
  }

  // Group percentiles that land on the same bucket so markLine labels NEVER collide!
  const rawMarkers = [
    { key: 'P50', ms: latencyStats.p50Ms, color: p.emerald },
    { key: 'P90', ms: latencyStats.p90Ms, color: p.amber },
    { key: 'P99', ms: latencyStats.p99Ms, color: p.coral },
  ].filter((m) => finite(m.ms))

  const groupedByBucket = new Map()
  for (const m of rawMarkers) {
    const idx = bucketIdxForMs(m.ms)
    if (idx === null) continue
    if (!groupedByBucket.has(idx)) groupedByBucket.set(idx, [])
    groupedByBucket.get(idx).push(m)
  }

  const markLineData = []
  let lineIdx = 0
  for (const [idx, group] of groupedByBucket.entries()) {
    const topColor = group[group.length - 1].color
    const labelText = group.map((g) => g.key).join('·')
    markLineData.push({
      xAxis: idx,
      lineStyle: { color: topColor, width: 1.5, type: 'dashed' },
      label: {
        show: true,
        position: 'end',
        distance: 4 + (lineIdx % 2) * 14,
        formatter: labelText,
        color: topColor,
        fontSize: 10,
        fontWeight: 640,
        fontFamily: FONT_MONO,
        backgroundColor: p.tooltipBg,
        borderColor: hexToRgba(topColor, 0.38),
        borderWidth: 1,
        borderRadius: 4,
        padding: [1, 5],
      },
    })
    lineIdx += 1
  }

  return {
    animationDuration: 460,
    tooltip: macTooltip(p, {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: p.surfaceSubtle } },
      formatter: (params) => {
        const pt = Array.isArray(params) ? params[0] : params
        if (!pt) return ''
        const c = safeNum(pt.value, 0)
        const pct = Math.round((c / total) * 100)
        return `<div style="font-weight:600">延迟区间 ${escapeHtml(pt.name)}</div>
          <div style="margin-top:3px;font-family:${FONT_MONO};color:${p.textSecondary}">${c} 次样本（${pct}%）</div>`
      },
    }),
    grid: {
      left: 34,
      right: 18,
      top: 38,
      bottom: 26,
      containLabel: false,
    },
    xAxis: {
      type: 'category',
      data: buckets.map((b) => b.label),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: { color: p.textTertiary, fontSize: 10.5, fontFamily: FONT_MONO },
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
      splitNumber: 3,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
      axisLabel: { color: p.textTertiary, fontSize: 10.5, fontFamily: FONT_MONO },
    },
    series: [
      {
        name: '耗时分布',
        type: 'bar',
        barMaxWidth: 30,
        itemStyle: {
          borderRadius: [6, 6, 2, 2],
          color: verticalGradient(p.blue, hexToRgba(p.indigo, isDark ? 0.65 : 0.72)),
        },
        emphasis: {
          itemStyle: { color: verticalGradient(p.cyan, p.blue) },
        },
        data: buckets.map((b) => b.count),
        ...(markLineData.length > 0
          ? {
              markLine: {
                silent: true,
                symbol: ['none', 'none'],
                data: markLineData,
              },
            }
          : {}),
      },
    ],
  }
}

/* ============================================================================
 * 10. buildHeatmap24hOption (Auto-Scaled Intensity + Clean Dark/Light Empty Cells)
 * ============================================================================ */

export function buildHeatmap24hOption(heatmap24h = [], isDark = false) {
  const p = getMacPalette(isDark)
  const hours = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    activeSamples: 0,
    events: 0,
    tokens: 0,
  }))

  if (Array.isArray(heatmap24h)) {
    for (const item of heatmap24h) {
      if (!item || !finite(item.hour)) continue
      const h = clamp(Math.floor(item.hour), 0, 23)
      hours[h] = {
        hour: h,
        label: item.label || `${String(h).padStart(2, '0')}:00`,
        activeSamples: Math.max(0, safeNum(item.activeSamples, 0)),
        events: Math.max(0, safeNum(item.events, 0)),
        tokens: Math.max(0, safeNum(item.tokens, 0)),
      }
    }
  }

  const maxActive = Math.max(1, ...hours.map((h) => h.activeSamples))
  const maxEvents = Math.max(1, ...hours.map((h) => h.events))
  const maxTokens = Math.max(1, ...hours.map((h) => h.tokens))

  const rows = [
    { key: 'tokens', label: 'Token', max: maxTokens },
    { key: 'events', label: '事件', max: maxEvents },
    { key: 'activeSamples', label: '活跃', max: maxActive },
  ]

  const cells = []
  rows.forEach((row, yIdx) => {
    hours.forEach((h, xIdx) => {
      const raw = h[row.key]
      const scaled = raw <= 0 ? 0 : Math.max(12, Math.round((raw / row.max) * 100))
      cells.push({
        value: [xIdx, yIdx, scaled],
        raw,
        hourData: h,
        rowLabel: row.label,
        rowKey: row.key,
      })
    })
  })

  return {
    animationDuration: 420,
    tooltip: macTooltip(p, {
      position: 'top',
      formatter: (params) => {
        const d = params?.data
        if (!d?.hourData) return ''
        const h = d.hourData
        const nextH = `${String((h.hour + 1) % 24).padStart(2, '0')}:00`
        return `<div style="font-weight:600;font-family:${FONT_MONO}">${escapeHtml(h.label)} – ${nextH}</div>
          <div style="margin-top:4px;font-family:${FONT_MONO};font-size:11.5px;color:${p.textSecondary}">
            活跃 <strong style="color:${p.textPrimary}">${h.activeSamples}</strong> · 事件 <strong style="color:${p.textPrimary}">${h.events}</strong> · Token <strong style="color:${p.textPrimary}">${formatCompactTokens(h.tokens)}</strong>
          </div>`
      },
    }),
    grid: {
      left: 46,
      right: 12,
      top: 12,
      bottom: 24,
      containLabel: false,
    },
    xAxis: {
      type: 'category',
      data: hours.map((h) => String(h.hour).padStart(2, '0')),
      splitArea: { show: false },
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: p.textTertiary,
        fontSize: 10,
        fontFamily: FONT_MONO,
        interval: 2,
      },
    },
    yAxis: {
      type: 'category',
      data: rows.map((r) => r.label),
      splitArea: { show: false },
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
    },
    visualMap: {
      show: false,
      type: 'piecewise',
      dimension: 2,
      pieces: [
        { value: 0, color: p.emptyCell },
        { gt: 0, lte: 25, color: p.heatScale[1] },
        { gt: 25, lte: 50, color: p.heatScale[2] },
        { gt: 50, lte: 78, color: p.heatScale[3] },
        { gt: 78, color: p.heatScale[4] },
      ],
    },
    series: [
      {
        name: '24h 活跃热力',
        type: 'heatmap',
        data: cells,
        itemStyle: {
          borderRadius: 4,
          borderColor: p.surfaceSolid,
          borderWidth: 2,
        },
        emphasis: {
          itemStyle: {
            borderColor: p.blue,
            borderWidth: 1.5,
          },
        },
      },
    ],
  }
}

/* ============================================================================
 * 11. buildInlineTableChartOption (Chat Numeric Markdown Tables -> ECharts)
 * ============================================================================ */

export function parseTableNumericValue(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw !== 'string') return null
  let s = raw.trim()
  if (!s || s === '-' || s === '—' || s === 'N/A' || s === 'null') return null
  // Strip markdown formatting like **95%**, `120ms`, etc.
  s = s.replace(/[*_`~]/g, '').trim()
  // Extract optional leading currency/sign + number + optional suffix
  const m = s.match(/^[¥$€£]?\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*(%|K|M|B|ms|s|MB|GB|KB)?$/i)
  if (!m) return null
  const base = Number(m[1].replace(/,/g, ''))
  if (!Number.isFinite(base)) return null
  const unit = (m[2] || '').toLowerCase()
  if (unit === 'k') return base * 1_000
  if (unit === 'm') return base * 1_000_000
  if (unit === 'b') return base * 1_000_000_000
  return base
}

export function buildInlineTableChartOption({ headers = [], rows = [], chartType = 'bar', isDark = false } = {}) {
  const p = getMacPalette(isDark)
  if (!Array.isArray(headers) || headers.length < 2 || !Array.isArray(rows) || rows.length === 0) {
    return null
  }

  const colCount = headers.length
  const numericCols = []
  let labelCol = 0

  for (let c = 0; c < colCount; c += 1) {
    let validCount = 0
    let percentCount = 0
    const parsedValues = rows.map((row) => {
      const cell = Array.isArray(row) ? row[c] : null
      if (typeof cell === 'string' && cell.includes('%')) percentCount += 1
      const val = parseTableNumericValue(cell)
      if (val !== null) validCount += 1
      return val
    })
    if (validCount >= Math.max(1, Math.ceil(rows.length * 0.6))) {
      numericCols.push({
        index: c,
        name: String(headers[c] || `列 ${c + 1}`).replace(/[*_`]/g, '').trim(),
        isPercent: percentCount >= Math.ceil(validCount * 0.6),
        values: parsedValues.map((v) => (v === null ? 0 : v)),
      })
    }
  }

  if (numericCols.length === 0) return null

  const numericIdxSet = new Set(numericCols.map((c) => c.index))
  for (let c = 0; c < colCount; c += 1) {
    if (!numericIdxSet.has(c)) {
      labelCol = c
      break
    }
  }
  const valueCols = numericCols.filter((c) => c.index !== labelCol)
  const activeCols = valueCols.length > 0 ? valueCols : numericCols

  const labels = rows.map((row, idx) => {
    const raw = Array.isArray(row) ? row[labelCol] : null
    const clean = String(raw ?? `#${idx + 1}`).replace(/[*_`]/g, '').trim()
    return truncateLabel(clean || `#${idx + 1}`, 18)
  })

  if (chartType === 'pie') {
    const primary = activeCols[0]
    const pieData = labels
      .map((name, idx) => ({
        name,
        value: Math.max(0, safeNum(primary.values[idx], 0)),
        itemStyle: { color: p.series[idx % p.series.length], borderRadius: 6, borderColor: p.surfaceSolid, borderWidth: 1.5 },
      }))
      .filter((d) => d.value > 0)
    if (pieData.length === 0) return null

    return {
      animationDuration: 420,
      tooltip: macTooltip(p, {
        trigger: 'item',
        formatter: (params) => `<div style="font-weight:600">${escapeHtml(params.name)}</div>
          <div style="margin-top:3px;font-family:${FONT_MONO};color:${p.textSecondary}">${params.value}${primary.isPercent ? '%' : ''}（${params.percent}%）</div>`,
      }),
      legend: {
        bottom: 0,
        left: 'center',
        itemWidth: 9,
        itemHeight: 9,
        icon: 'circle',
        textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      },
      series: [
        {
          name: primary.name,
          type: 'pie',
          radius: ['44%', '72%'],
          center: ['50%', '44%'],
          padAngle: 2,
          itemStyle: { borderRadius: 6, borderColor: p.surfaceSolid, borderWidth: 1.5 },
          label: { color: p.textSecondary, fontSize: 11, formatter: '{b}: {d}%' },
          data: pieData,
        },
      ],
    }
  }

  const allPercent = activeCols.every((c) => c.isPercent)
  const isLine = chartType === 'line'

  return {
    animationDuration: 420,
    color: p.series,
    tooltip: macTooltip(p, {
      trigger: 'axis',
      axisPointer: { type: isLine ? 'line' : 'shadow', shadowStyle: { color: p.surfaceSubtle } },
    }),
    legend: {
      show: activeCols.length > 1,
      top: 0,
      right: 8,
      itemWidth: 10,
      itemHeight: 6,
      icon: 'roundRect',
      textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
    },
    grid: {
      left: 44,
      right: 16,
      top: activeCols.length > 1 ? 34 : 18,
      bottom: 30,
      containLabel: true,
    },
    xAxis: {
      type: 'category',
      boundaryGap: !isLine,
      data: labels,
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
      axisLine: { show: false },
      axisLabel: {
        color: p.textTertiary,
        fontSize: 10.5,
        fontFamily: FONT_MONO,
        formatter: (val) => (allPercent ? `${val}%` : formatCompactTokens(val)),
      },
    },
    series: activeCols.map((col, idx) => {
      const baseColor = p.series[idx % p.series.length]
      if (isLine) {
        return {
          name: col.name,
          type: 'line',
          smooth: 0.36,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { width: 2.2, color: baseColor },
          itemStyle: { color: baseColor, borderColor: p.surfaceSolid, borderWidth: 1.5 },
          areaStyle: activeCols.length <= 2
            ? { color: verticalGradient(hexToRgba(baseColor, isDark ? 0.24 : 0.18), hexToRgba(baseColor, 0.01)) }
            : undefined,
          data: col.values,
        }
      }
      return {
        name: col.name,
        type: 'bar',
        barMaxWidth: 28,
        itemStyle: {
          borderRadius: [6, 6, 2, 2],
          color: verticalGradient(baseColor, hexToRgba(baseColor, isDark ? 0.68 : 0.78)),
        },
        data: col.values,
      }
    }),
  }
}

/* ============================================================================
 * 12. buildMermaidXyOrPieOption (Chat Mermaid `xychart-beta` & `pie` -> ECharts)
 * ============================================================================ */

export function buildMermaidXyOrPieOption(spec = null, isDark = false) {
  const p = getMacPalette(isDark)
  if (!spec || typeof spec !== 'object') return null

  const kind = String(spec.type || '').toLowerCase()

  if (kind === 'pie') {
    const rawSlices = Array.isArray(spec.slices)
      ? spec.slices
      : Array.isArray(spec.items)
        ? spec.items
        : Array.isArray(spec.data)
          ? spec.data
          : []
    const slices = rawSlices
      .map((s, idx) => ({
        name: String(s?.name ?? s?.label ?? `项 ${idx + 1}`).trim(),
        value: Math.max(0, safeNum(s?.value, 0)),
        itemStyle: {
          color: p.series[idx % p.series.length],
          borderRadius: 6,
          borderColor: p.surfaceSolid,
          borderWidth: 1.5,
        },
      }))
      .filter((s) => s.value > 0)

    if (slices.length === 0) return null

    return {
      animationDuration: 460,
      ...(spec.title
        ? {
            title: {
              text: String(spec.title),
              left: 'center',
              top: 4,
              textStyle: { color: p.textPrimary, fontSize: 13, fontWeight: 600, fontFamily: FONT_SANS },
            },
          }
        : {}),
      tooltip: macTooltip(p, {
        trigger: 'item',
        formatter: (params) => `<div style="font-weight:600">${escapeHtml(params.name)}</div>
          <div style="margin-top:3px;font-family:${FONT_MONO};color:${p.textSecondary}">${params.value}（${params.percent}%）</div>`,
      }),
      legend: {
        bottom: 2,
        left: 'center',
        itemWidth: 9,
        itemHeight: 9,
        icon: 'circle',
        textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      },
      series: [
        {
          name: spec.title ? String(spec.title) : '占比分布',
          type: 'pie',
          radius: ['42%', '70%'],
          center: ['50%', spec.title ? '50%' : '46%'],
          padAngle: 2,
          itemStyle: { borderRadius: 6, borderColor: p.surfaceSolid, borderWidth: 1.5 },
          label: { color: p.textSecondary, fontSize: 11, formatter: '{b} {d}%' },
          data: slices,
        },
      ],
    }
  }

  if (kind === 'xychart' || kind === 'xychart-beta') {
    const rawSeries = Array.isArray(spec.series) ? spec.series : []
    if (rawSeries.length === 0) return null

    const maxLen = rawSeries.reduce((m, s) => Math.max(m, Array.isArray(s?.data) ? s.data.length : 0), 0)
    if (maxLen === 0) return null

    let xLabels = []
    if (Array.isArray(spec.xAxis)) {
      xLabels = spec.xAxis.map((v) => String(v))
    } else if (Array.isArray(spec.xAxis?.labels)) {
      xLabels = spec.xAxis.labels.map((v) => String(v))
    } else if (Array.isArray(spec.xAxis?.categories)) {
      xLabels = spec.xAxis.categories.map((v) => String(v))
    } else {
      xLabels = Array.from({ length: maxLen }, (_, i) => `#${i + 1}`)
    }

    const yAxisName = typeof spec.yAxis === 'string'
      ? spec.yAxis
      : typeof spec.yAxis?.title === 'string'
        ? spec.yAxis.title
        : ''
    const yMin = finite(spec.yAxis?.min) ? spec.yAxis.min : undefined
    const yMax = finite(spec.yAxis?.max) ? spec.yAxis.max : undefined

    const series = rawSeries.map((s, idx) => {
      const sType = String(s?.type || 'bar').toLowerCase() === 'line' ? 'line' : 'bar'
      const baseColor = p.series[idx % p.series.length]
      const data = (Array.isArray(s?.data) ? s.data : []).map((v) => safeNum(v, 0))
      const name = s?.name || (sType === 'line' ? `折线 ${idx + 1}` : `柱状 ${idx + 1}`)
      if (sType === 'line') {
        return {
          name,
          type: 'line',
          smooth: 0.36,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { width: 2.2, color: baseColor },
          itemStyle: { color: baseColor, borderColor: p.surfaceSolid, borderWidth: 1.5 },
          data,
        }
      }
      return {
        name,
        type: 'bar',
        barMaxWidth: 28,
        itemStyle: {
          borderRadius: [6, 6, 2, 2],
          color: verticalGradient(baseColor, hexToRgba(baseColor, isDark ? 0.68 : 0.78)),
        },
        data,
      }
    })

    return {
      animationDuration: 460,
      color: p.series,
      ...(spec.title
        ? {
            title: {
              text: String(spec.title),
              left: 12,
              top: 2,
              textStyle: { color: p.textPrimary, fontSize: 13, fontWeight: 600, fontFamily: FONT_SANS },
            },
          }
        : {}),
      tooltip: macTooltip(p, {
        trigger: 'axis',
        axisPointer: { type: 'shadow', shadowStyle: { color: p.surfaceSubtle } },
      }),
      legend: {
        show: series.length > 1,
        top: 2,
        right: 12,
        itemWidth: 10,
        itemHeight: 6,
        icon: 'roundRect',
        textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      },
      grid: {
        left: 44,
        right: 18,
        top: spec.title || series.length > 1 ? 38 : 22,
        bottom: 26,
        containLabel: true,
      },
      xAxis: {
        type: 'category',
        data: xLabels,
        axisLine: { lineStyle: { color: p.axisLine } },
        axisTick: { show: false },
        axisLabel: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      },
      yAxis: {
        type: 'value',
        name: yAxisName,
        nameTextStyle: { color: p.textTertiary, fontSize: 10.5, fontFamily: FONT_SANS },
        ...(yMin !== undefined ? { min: yMin } : {}),
        ...(yMax !== undefined ? { max: yMax } : {}),
        splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
        axisLine: { show: false },
        axisLabel: { color: p.textTertiary, fontSize: 10.5, fontFamily: FONT_MONO },
      },
      series,
    }
  }

  return null
}

/* ============================================================================
 * 13. build3DFleetGraphData (Deterministic 3D Orbital Galaxy Layout)
 * ============================================================================ */

function paneHostKey(pane) {
  if (!pane) return 'local'
  if (typeof pane.machine === 'string' && pane.machine.trim() && pane.machine !== 'local') {
    return pane.machine.trim()
  }
  if (typeof pane.id === 'string' && pane.id.startsWith('m:')) {
    const parts = pane.id.split(':')
    if (parts[1]) return parts[1]
  }
  return 'local'
}

function classify3DStatus(pane, now) {
  if (!pane) return 'idle'
  if (pane.agent === null) return 'shell' // Idle shell is calm slate, NEVER red!
  if (pane.status === 'working') {
    if (pane.stalled === true) return 'stalled'
    if (finite(pane.outputAt) && now - pane.outputAt > 600_000) return 'stalled'
    return 'working'
  }
  if (pane.status === 'blocked' || pane.status === 'done' || pane.status === 'idle') {
    return pane.status
  }
  return 'idle'
}

function statusPaletteColors(status) {
  const light = MAC_PALETTE.light
  const dark = MAC_PALETTE.dark
  switch (status) {
    case 'working':
      return { light: light.blue, dark: dark.blue }
    case 'blocked':
      return { light: light.amber, dark: dark.amber }
    case 'done':
      return { light: light.emerald, dark: dark.emerald }
    case 'stalled':
      return { light: light.coral, dark: dark.coral }
    case 'shell':
      return { light: light.slate, dark: dark.slate }
    default:
      return { light: light.slate, dark: dark.slate }
  }
}

function hashSeed(str) {
  let h = 2166136261
  const s = String(str ?? '')
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967295
}

export function build3DFleetGraphData({
  panes = [],
  machines = [],
  telemetry = null,
  now = Date.now(),
  activeMachine = null,
} = {}) {
  const allPanes = (Array.isArray(panes) ? panes : []).filter(Boolean)
  const filteredPanes = activeMachine
    ? allPanes.filter((p) => paneHostKey(p) === activeMachine)
    : allPanes

  // Index token totals from telemetry.usageLeaders for orb sizing
  const tokensByPane = new Map()
  if (Array.isArray(telemetry?.usageLeaders)) {
    for (const item of telemetry.usageLeaders) {
      const id = item?.paneId || item?.id
      const tot = safeNum(item?.usage?.totalTokens ?? item?.totalTokens, 0)
      if (id && tot > 0) tokensByPane.set(id, tot)
    }
  }

  // Collect hosts in deterministic order (local first, then alphabetical remotes)
  const hostMap = new Map()
  const ensureHost = (key, label, isLocal, status = 'connected') => {
    if (!hostMap.has(key)) {
      hostMap.set(key, { key, label: label || (isLocal ? '本机' : key), isLocal, status, panes: [] })
    }
    return hostMap.get(key)
  }

  if (!activeMachine || activeMachine === 'local') {
    ensureHost('local', '本机', true, 'connected')
  }
  for (const m of (Array.isArray(machines) ? machines : [])) {
    if (!m || typeof m !== 'object') continue
    const isLocal = Boolean(m.isLocal || m.id === 'local' || m.label === 'local' || m.label === '本机')
    const key = isLocal ? 'local' : String(m.label || m.id || '').trim()
    if (!key) continue
    if (activeMachine && key !== activeMachine) continue
    ensureHost(key, isLocal ? '本机' : key, isLocal, m.status || 'connected')
  }
  for (const pane of filteredPanes) {
    const key = paneHostKey(pane)
    ensureHost(key, key === 'local' ? '本机' : key, key === 'local', 'connected').panes.push(pane)
  }

  const orderedHosts = [...hostMap.values()].sort((a, b) => {
    if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1
    return a.key.localeCompare(b.key)
  })

  const hosts = []
  const workspaces = []
  const nodes = []
  const edges = []
  const swarmGroups = new Map()

  orderedHosts.forEach((h, hIdx) => {
    const ringRadius = h.isLocal ? 3.5 : 5.8 + (hIdx - 1) * 2.4
    const ringY = h.isLocal ? 0 : (hIdx % 2 === 1 ? 1.05 : -1.05) * (1 + Math.floor((hIdx - 1) / 2) * 0.45)
    const tiltX = h.isLocal ? 0 : (hIdx % 2 === 1 ? 0.11 : -0.11)
    const tiltZ = h.isLocal ? 0 : (hIdx % 2 === 1 ? -0.07 : 0.08)

    hosts.push({
      id: `host:${h.key}`,
      key: h.key,
      label: h.label,
      isLocal: h.isLocal,
      status: h.status,
      radius: Number(ringRadius.toFixed(3)),
      y: Number(ringY.toFixed(3)),
      tiltX: Number(tiltX.toFixed(3)),
      tiltZ: Number(tiltZ.toFixed(3)),
      paneCount: h.panes.length,
      colorLight: MAC_PALETTE.light.series[hIdx % MAC_PALETTE.light.series.length],
      colorDark: MAC_PALETTE.dark.series[hIdx % MAC_PALETTE.dark.series.length],
    })

    // Group panes by workspace within this host
    const wsMap = new Map()
    for (const pane of h.panes) {
      const wsKey = String(pane.workspaceId || pane.workspaceLabel || 'default')
      if (!wsMap.has(wsKey)) {
        wsMap.set(wsKey, {
          key: wsKey,
          label: pane.workspaceLabel || wsKey,
          panes: [],
        })
      }
      wsMap.get(wsKey).panes.push(pane)
    }

    const wsList = [...wsMap.values()].sort((a, b) => a.key.localeCompare(b.key))
    const wsCount = wsList.length

    wsList.forEach((ws, wsIdx) => {
      const baseAngle = (wsIdx / Math.max(1, wsCount)) * Math.PI * 2 + hIdx * 0.65
      const wx = Math.cos(baseAngle) * ringRadius
      const wz = Math.sin(baseAngle) * ringRadius
      const wy = ringY + Math.sin(baseAngle) * ringRadius * Math.sin(tiltX) + Math.cos(baseAngle) * ringRadius * Math.sin(tiltZ)
      const wsId = `ws:${h.key}:${ws.key}`

      workspaces.push({
        id: wsId,
        hostKey: h.key,
        label: ws.label,
        x: Number(wx.toFixed(3)),
        y: Number(wy.toFixed(3)),
        z: Number(wz.toFixed(3)),
        angle: Number(baseAngle.toFixed(4)),
        paneCount: ws.panes.length,
        colorLight: MAC_PALETTE.light.indigo,
        colorDark: MAC_PALETTE.dark.indigo,
      })

      edges.push({
        id: `edge:host:${h.key}->${wsId}`,
        kind: 'host-workspace',
        from: { x: 0, y: Number(ringY.toFixed(3)), z: 0 },
        to: { x: Number(wx.toFixed(3)), y: Number(wy.toFixed(3)), z: Number(wz.toFixed(3)) },
        active: false,
      })

      const sortedPanes = [...ws.panes].sort((a, b) => String(a.id).localeCompare(String(b.id)))
      const pCount = sortedPanes.length

      sortedPanes.forEach((pane, pIdx) => {
        const status = classify3DStatus(pane, now)
        const colors = statusPaletteColors(status)
        const tokens = Math.max(
          0,
          safeNum(
            tokensByPane.get(pane.id)
              ?? pane.metrics?.usage?.totalTokens
              ?? pane.usage?.totalTokens,
            0,
          ),
        )
        const orbRadius = Number((0.26 + Math.min(0.3, Math.log1p(tokens) * 0.022)).toFixed(3))

        // Spread agents around their workspace anchor in a graceful 3D halo
        const orbitR = pCount === 1 ? 0.72 : 0.95 + Math.min(0.85, (pCount - 1) * 0.16)
        const localAngle = baseAngle + ((pIdx - (pCount - 1) / 2) * (Math.PI * 2)) / Math.max(3, pCount + 1)
        const elevSeed = (hashSeed(pane.id) - 0.5) * 0.9
        const nx = wx + Math.cos(localAngle) * orbitR
        const nz = wz + Math.sin(localAngle) * orbitR
        const ny = wy + (pCount > 1 ? Math.sin(pIdx * 1.7 + 0.5) * 0.42 : 0.18) + elevSeed * 0.28

        const node = {
          id: `node:${pane.id}`,
          paneId: pane.id,
          pane,
          title: pane.sessionTitle || pane.title || pane.agent?.display || pane.agent?.name || pane.id,
          brief: pane.taskBrief || pane.summary || '',
          hostKey: h.key,
          hostLabel: h.label,
          workspaceId: wsId,
          workspaceLabel: ws.label,
          agentKind: pane.agent?.kind || null,
          isBot: Boolean(pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'),
          isRemote: !h.isLocal,
          isShell: pane.agent === null,
          status,
          tokens,
          radius: orbRadius,
          pulse: status === 'working' || status === 'blocked',
          colorLight: colors.light,
          colorDark: colors.dark,
          x: Number(nx.toFixed(3)),
          y: Number(ny.toFixed(3)),
          z: Number(nz.toFixed(3)),
        }
        nodes.push(node)

        edges.push({
          id: `edge:${wsId}->${pane.id}`,
          kind: 'workspace-agent',
          paneId: pane.id,
          status,
          active: status === 'working' || status === 'blocked',
          from: { x: Number(wx.toFixed(3)), y: Number(wy.toFixed(3)), z: Number(wz.toFixed(3)) },
          to: { x: node.x, y: node.y, z: node.z },
        })

        const sw = pane.swarm || pane.metrics?.swarm
        const swKey = sw && typeof sw === 'object' ? (sw.title || sw.goal?.title || sw.state || null) : null
        if (swKey) {
          if (!swarmGroups.has(swKey)) swarmGroups.set(swKey, [])
          swarmGroups.get(swKey).push(node)
        }
      })
    })
  })

  // Add glowing swarm collaboration arcs between co-swarming agents
  for (const [swTitle, members] of swarmGroups.entries()) {
    if (members.length < 2) continue
    const hub = members[0]
    for (let i = 1; i < members.length; i += 1) {
      const peer = members[i]
      edges.push({
        id: `edge:swarm:${swTitle}:${hub.paneId}->${peer.paneId}`,
        kind: 'swarm',
        active: true,
        from: { x: hub.x, y: hub.y, z: hub.z },
        to: { x: peer.x, y: peer.y, z: peer.z },
      })
    }
  }

  return {
    hosts,
    workspaces,
    nodes,
    edges,
    stats: {
      hostCount: hosts.length,
      workspaceCount: workspaces.length,
      nodeCount: nodes.length,
      workingCount: nodes.filter((n) => n.status === 'working').length,
      blockedCount: nodes.filter((n) => n.status === 'blocked').length,
      doneCount: nodes.filter((n) => n.status === 'done').length,
      edgeCount: edges.length,
    },
  }
}
