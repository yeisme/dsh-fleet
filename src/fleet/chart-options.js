/**
 * Pure ECharts 5 Option Builders, V13 Observability/FinOps Charts & 3D Fleet Spatial Graph Layout.
 *
 * STRICTLY PURE JS — ZERO React, DOM, echarts, or three imports so `node --test`
 * can import and verify every visualization builder directly without a browser.
 *
 * Curated Apple macOS Sequoia Light & Quartz Dark palettes (`MAC_PALETTE`),
 * 100% opaque solid HTML tooltips (zero blur or translucent panel washes), anti-collision padding for
 * Radar / Sankey / Latency, V13 observability & FinOps builders, inline Markdown
 * table-to-chart builders, Mermaid xychart/pie builders, and deterministic 3D orbital
 * coordinates for `ThreeFleetScene`.
 */

const FONT_SANS = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", system-ui, sans-serif'
const FONT_MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace'

export const MAC_PALETTE = Object.freeze({
  light: Object.freeze({
    blue: '#007AFF',
    cobalt: '#007AFF',
    indigo: '#5856D6',
    teal: '#30B0C7',
    emerald: '#34C759',
    amber: '#FF9500',
    coral: '#FF3B30',
    violet: '#AF52DE',
    slate: '#8E8E93',
    steel: '#475569',
    slateDark: '#334155',
    cyan: '#0891B2',
    pink: '#FF2D55',
    surface: '#FFFFFF',
    surfaceSolid: '#FFFFFF',
    surfaceSubtle: '#F2F2F7',
    border: '#E5E5EA',
    gridLine: '#ECECF0',
    axisLine: '#D1D1D6',
    textPrimary: '#1D1D1F',
    textSecondary: '#48484A',
    textTertiary: '#8E8E93',
    tooltipBg: '#FFFFFF',
    tooltipBorder: '#D1D1D6',
    tooltipShadow: '0 10px 28px rgba(0, 0, 0, 0.12), 0 1px 3px rgba(0, 0, 0, 0.06)',
    emptyCell: '#F2F2F7',
    emptyCellBorder: '#E5E5EA',
    heatScale: Object.freeze(['#F2F2F7', '#CCE5FF', '#80BDFF', '#3395FF', '#007AFF']),
    spaceBg: '#F4F7FC',
    spaceBgEdge: '#E8EEF7',
    ringColor: '#B5C2D6',
    ringGlow: '#007AFF',
    starColor: '#7A8CA8',
    series: Object.freeze(['#007AFF', '#5856D6', '#30B0C7', '#34C759', '#FF9500', '#AF52DE', '#FF3B30']),
    signalSeries: Object.freeze(['#007AFF', '#0891B2', '#475569', '#16A34A', '#D97706', '#DC2626', '#64748B']),
  }),
  dark: Object.freeze({
    blue: '#0A84FF',
    cobalt: '#0A84FF',
    indigo: '#5E5CE6',
    teal: '#40C8E0',
    emerald: '#30D158',
    amber: '#FF9F0A',
    coral: '#FF453A',
    violet: '#BF5AF2',
    slate: '#98989D',
    steel: '#94A3B8',
    slateDark: '#CBD5E1',
    cyan: '#38BDF8',
    pink: '#FF375F',
    surface: '#1A1B20',
    surfaceSolid: '#1C1C1E',
    surfaceSubtle: '#24252B',
    border: '#2E2F36',
    gridLine: '#2A2B32',
    axisLine: '#3A3A3F',
    textPrimary: '#F5F5F7',
    textSecondary: '#AEAEB2',
    textTertiary: '#8E8E93',
    tooltipBg: '#1C1C1E',
    tooltipBorder: '#38383D',
    tooltipShadow: '0 14px 36px rgba(0, 0, 0, 0.55), 0 1px 4px rgba(0, 0, 0, 0.32)',
    emptyCell: '#24252B',
    emptyCellBorder: '#2E2F36',
    heatScale: Object.freeze(['#24252B', '#113A66', '#0D5AA8', '#0A70DB', '#0A84FF']),
    spaceBg: '#111319',
    spaceBgEdge: '#181C28',
    ringColor: '#3E4861',
    ringGlow: '#0A84FF',
    starColor: '#8CA3C7',
    series: Object.freeze(['#0A84FF', '#5E5CE6', '#40C8E0', '#30D158', '#FF9F0A', '#BF5AF2', '#FF453A']),
    signalSeries: Object.freeze(['#0A84FF', '#38BDF8', '#94A3B8', '#30D158', '#FF9F0A', '#FF453A', '#64748B']),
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
    extraCssText: `border-radius:10px;box-shadow:${p.tooltipShadow};`,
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
      alignTicks: false,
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
      alignTicks: false,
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
    output: p.cyan,
    cacheWrite: p.teal,
  }
  const agentColors = {
    agy: p.blue,
    claude: p.amber,
    codex: p.emerald,
    pi: p.teal,
    opencode: p.steel,
    bot: p.cyan,
  }
  const hostColors = [p.blue, p.teal, p.steel, p.cyan]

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
    const color = agentColors[clean.toLowerCase()] || p.signalSeries[(idx + 1) % p.signalSeries.length]
    addNode(agentIdOf(clean), label, 1, color, clean)
  })

  buckets.forEach((item, idx) => {
    const raw = typeof item === 'string' ? item : (item?.id || item?.key || item?.label || `bucket-${idx}`)
    const clean = String(raw).replace(/^bucket:/, '')
    const label = (typeof item === 'object' && item?.label) || SANKEY_BUCKET_LABELS[clean] || clean
    const color = bucketColors[clean] || p.signalSeries[(idx + 3) % p.signalSeries.length]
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
      addNode(targetId, aClean, 1, agentColors[aClean.toLowerCase()] || p.steel, aClean)
    } else if (lk.kind === 'agent-token' || rawTo.startsWith('bucket:') || SANKEY_BUCKET_LABELS[rawTo.replace(/^bucket:/, '')] || nodeMap.has(bucketIdOf(rawTo))) {
      const aClean = rawFrom.replace(/^agent:/, '')
      const bClean = rawTo.replace(/^bucket:/, '')
      sourceId = agentIdOf(aClean)
      targetId = bucketIdOf(bClean)
      addNode(sourceId, aClean, 1, agentColors[aClean.toLowerCase()] || p.steel, aClean)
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
        color: verticalGradient(hexToRgba(p.blue, isDark ? 0.34 : 0.26), hexToRgba(p.teal, isDark ? 0.12 : 0.08)),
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
      splitNumber: 5,
      alignTicks: false,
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
    color: [p.emerald, p.blue, p.teal],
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
      left: 12,
      right: 22,
      top: 34,
      bottom: 22,
      containLabel: true,
    },
    xAxis: {
      type: 'value',
      alignTicks: false,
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
        itemStyle: { color: horizontalGradient(hexToRgba(p.teal, 0.85), p.teal), borderRadius: [0, 5, 5, 0] },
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
    if (pct === null) return p.steel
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
      alignTicks: false,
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
      alignTicks: false,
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
    { key: 'mcp', name: 'MCP 集成', color: p.cyan },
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
      alignTicks: false,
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
          color: verticalGradient(p.blue, hexToRgba(p.teal, isDark ? 0.65 : 0.72)),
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
        itemStyle: { color: p.signalSeries[idx % p.signalSeries.length], borderRadius: 6, borderColor: p.surfaceSolid, borderWidth: 1.5 },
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
    color: p.signalSeries,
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
      alignTicks: false,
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
      const baseColor = p.signalSeries[idx % p.signalSeries.length]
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
          color: p.signalSeries[idx % p.signalSeries.length],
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
      const baseColor = p.signalSeries[idx % p.signalSeries.length]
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
      color: p.signalSeries,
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
        alignTicks: false,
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
        colorLight: MAC_PALETTE.light.teal,
        colorDark: MAC_PALETTE.dark.teal,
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

/* ============================================================================
 * V13 Helpers (Formatting & FinOps Reference Pricing)
 * ============================================================================ */

function formatBytesCompact(bytes) {
  const v = Math.max(0, safeNum(bytes, 0))
  if (v >= 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`
  if (v >= 1024) return `${(v / 1024).toFixed(1)} KB`
  return `${Math.round(v)} B`
}

function formatUsd(usd) {
  const v = safeNum(usd, 0)
  const sign = v < 0 ? '-' : ''
  const abs = Math.abs(v)
  if (abs === 0) return '$0.00'
  if (abs < 0.01) return `${sign}$${abs.toFixed(4)}`
  if (abs < 1) return `${sign}$${abs.toFixed(3)}`
  if (abs < 100) return `${sign}$${abs.toFixed(2)}`
  return `${sign}$${abs.toFixed(1)}`
}

const REFERENCE_PRICING_PER_1M = Object.freeze({
  claude: Object.freeze({ input: 3.0, cacheRead: 0.3, output: 15.0 }),
  codex: Object.freeze({ input: 2.5, cacheRead: 0.25, output: 10.0 }),
  openai: Object.freeze({ input: 2.5, cacheRead: 0.25, output: 10.0 }),
  gemini: Object.freeze({ input: 1.25, cacheRead: 0.125, output: 10.0 }),
  deepseek: Object.freeze({ input: 0.55, cacheRead: 0.07, output: 2.19 }),
  dsh: Object.freeze({ input: 0.55, cacheRead: 0.07, output: 2.19 }),
  default: Object.freeze({ input: 3.0, cacheRead: 0.3, output: 15.0 }),
})

function resolveReferencePricing(providerOrModel) {
  const key = String(providerOrModel || '').toLowerCase()
  if (key.includes('claude') || key.includes('sonnet') || key.includes('opus')) return REFERENCE_PRICING_PER_1M.claude
  if (key.includes('codex') || key.includes('gpt') || key.includes('openai')) return REFERENCE_PRICING_PER_1M.codex
  if (key.includes('gemini')) return REFERENCE_PRICING_PER_1M.gemini
  if (key.includes('deepseek') || key.includes('dsh')) return REFERENCE_PRICING_PER_1M.deepseek
  return REFERENCE_PRICING_PER_1M.default
}

/* ============================================================================
 * 14. buildCacheEfficiencyOption (V13 Multi-Tier Cache Efficiency Stacked Bar)
 * ============================================================================ */

const CACHE_NS_LABELS = Object.freeze({
  'git:status': 'Git 状态',
  'git:diff': 'Git Diff',
  'git:history': 'Git 历史',
  'git:blame': 'Git Blame',
  'fs:preview': '文件预览',
  'telemetry:snap': '遥测快照',
  'acp:catalog': 'ACP 目录',
  'sync:reconcile': '空间同步',
  git: 'Git 域',
  preview: '文件预览',
  brief: '会话摘要',
  metrics: '指标引擎',
  telemetry: '遥测域',
  sync: '空间同步',
})

export function buildCacheEfficiencyOption(cacheStats = null, isDark = false) {
  const p = getMacPalette(isDark)
  if (!cacheStats || typeof cacheStats !== 'object') return null

  const rawRows = []
  if (Array.isArray(cacheStats)) {
    for (const item of cacheStats) {
      if (!item || typeof item !== 'object') continue
      rawRows.push({ ns: String(item.ns || item.namespace || item.name || item.key || 'default'), data: item })
    }
  } else if (Array.isArray(cacheStats.namespaces) && cacheStats.namespaces.length > 0) {
    for (const item of cacheStats.namespaces) {
      if (!item || typeof item !== 'object') continue
      rawRows.push({ ns: String(item.ns || item.namespace || item.name || item.key || 'default'), data: item })
    }
  } else if (cacheStats.byNs && typeof cacheStats.byNs === 'object' && !Array.isArray(cacheStats.byNs)) {
    for (const [ns, data] of Object.entries(cacheStats.byNs)) {
      if (data && typeof data === 'object') rawRows.push({ ns, data })
    }
  } else if (cacheStats.namespaces && typeof cacheStats.namespaces === 'object' && !Array.isArray(cacheStats.namespaces)) {
    for (const [ns, data] of Object.entries(cacheStats.namespaces)) {
      if (data && typeof data === 'object') rawRows.push({ ns, data })
    }
  }

  if (rawRows.length === 0 && !Array.isArray(cacheStats)) {
    const hits = Math.max(0, safeNum(cacheStats.hits ?? cacheStats.l1Hits, 0))
    const swr = Math.max(0, safeNum(cacheStats.staleHits ?? cacheStats.swrHits, 0))
    const coalesced = Math.max(0, safeNum(cacheStats.coalesced, 0))
    const misses = Math.max(0, safeNum(cacheStats.misses, 0))
    if (hits + swr + coalesced + misses > 0) {
      rawRows.push({ ns: 'global', data: cacheStats })
    }
  }

  const rows = rawRows
    .map(({ ns, data }) => {
      const l1 = Math.max(0, safeNum(data.hits ?? data.l1Hits, 0))
      const swr = Math.max(0, safeNum(data.staleHits ?? data.swrHits, 0))
      const coalesced = Math.max(0, safeNum(data.coalesced, 0))
      const misses = Math.max(0, safeNum(data.misses, 0))
      const total = l1 + swr + coalesced + misses
      if (total <= 0) return null
      const savedSpawns = finite(data.savedLoads)
        ? Math.max(0, data.savedLoads)
        : finite(data.savedSpawns)
          ? Math.max(0, data.savedSpawns)
          : l1 + swr + coalesced
      const hitPct = Math.round(((l1 + swr + coalesced) / total) * 1000) / 10
      const bytes = Math.max(0, safeNum(data.bytes ?? data.totalBytes, 0))
      const errors = Math.max(0, safeNum(data.errors, 0))
      const label = data.label || CACHE_NS_LABELS[ns] || (ns === 'global' ? '全局缓存' : ns)
      return { ns, label, l1, swr, coalesced, misses, total, savedSpawns, hitPct, bytes, errors }
    })
    .filter(Boolean)
    .sort((a, b) => b.total - a.total)
    .slice(0, 10)
    .reverse()

  if (rows.length === 0) return null

  return {
    animationDuration: 420,
    color: [p.emerald, p.blue, p.teal, p.slate],
    tooltip: macTooltip(p, {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: hexToRgba(p.slate, isDark ? 0.14 : 0.1) } },
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params]
        if (!list.length) return ''
        const row = rows[list[0].dataIndex]
        if (!row) return ''
        const bytesMeta = row.bytes > 0 ? ` · 占用 ${formatBytesCompact(row.bytes)}` : ''
        const lines = list
          .map((r) => `<div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px">
            <span style="display:inline-flex;align-items:center;gap:6px;color:${p.textSecondary}">
              <span style="width:7px;height:7px;border-radius:2px;background:${r.color};display:inline-block"></span>
              ${escapeHtml(r.seriesName)}
            </span>
            <strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${formatExactNum(r.value)}</strong>
          </div>`)
          .join('')
        return `<div style="font-weight:600;margin-bottom:3px">${escapeHtml(row.label)} <span style="font-family:${FONT_MONO};font-size:11px;color:${p.textTertiary}">(${escapeHtml(row.ns)})</span></div>
          <div style="font-size:11px;font-family:${FONT_MONO};color:${p.emerald};margin-bottom:4px">命中率 ${row.hitPct.toFixed(1)}% · 节省加载 ${formatExactNum(row.savedSpawns)} 次${bytesMeta}</div>${lines}`
      },
    }),
    legend: {
      top: 0,
      right: 6,
      itemWidth: 9,
      itemHeight: 9,
      itemGap: 12,
      icon: 'roundRect',
      textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      data: ['L1 命中', 'SWR 命中', '请求合并', '未命中'],
    },
    grid: {
      left: 12,
      right: 22,
      top: 34,
      bottom: 22,
      containLabel: true,
    },
    xAxis: {
      type: 'value',
      alignTicks: false,
      minInterval: 1,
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
      data: rows.map((r) => truncateLabel(r.label, 14)),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: { color: p.textPrimary, fontSize: 11.5, fontFamily: FONT_SANS },
    },
    series: [
      {
        name: 'L1 命中',
        type: 'bar',
        stack: 'cache',
        barMaxWidth: 16,
        itemStyle: { color: p.emerald, borderRadius: [4, 0, 0, 4] },
        data: rows.map((r) => ({ value: r.l1, ns: r.ns, savedSpawns: r.savedSpawns, hitPct: r.hitPct })),
      },
      {
        name: 'SWR 命中',
        type: 'bar',
        stack: 'cache',
        barMaxWidth: 16,
        itemStyle: { color: p.blue },
        data: rows.map((r) => ({ value: r.swr, ns: r.ns, savedSpawns: r.savedSpawns, hitPct: r.hitPct })),
      },
      {
        name: '请求合并',
        type: 'bar',
        stack: 'cache',
        barMaxWidth: 16,
        itemStyle: { color: p.teal },
        data: rows.map((r) => ({ value: r.coalesced, ns: r.ns, savedSpawns: r.savedSpawns, hitPct: r.hitPct })),
      },
      {
        name: '未命中',
        type: 'bar',
        stack: 'cache',
        barMaxWidth: 16,
        itemStyle: { color: p.slate, borderRadius: [0, 4, 4, 0] },
        data: rows.map((r) => ({ value: r.misses, ns: r.ns, savedSpawns: r.savedSpawns, hitPct: r.hitPct })),
      },
    ],
  }
}

/* ============================================================================
 * 15. buildPercentileBandOption (V13 APM P50/P90/P99 Band + Concurrency + SLO)
 * ============================================================================ */

export function buildPercentileBandOption(latencySeries = null, isDark = false) {
  const p = getMacPalette(isDark)
  if (!latencySeries) return null

  const rawPoints = Array.isArray(latencySeries)
    ? latencySeries
    : Array.isArray(latencySeries.points)
      ? latencySeries.points
      : Array.isArray(latencySeries.series)
        ? latencySeries.series
        : Array.isArray(latencySeries.buckets)
          ? latencySeries.buckets
          : []

  if (rawPoints.length === 0) return null

  const points = rawPoints
    .map((pt, idx) => {
      if (!pt || typeof pt !== 'object') return null
      const p50Raw = pt.p50Ms ?? pt.p50
      const p90Raw = pt.p90Ms ?? pt.p90
      const p99Raw = pt.p99Ms ?? pt.p99
      if (!finite(p50Raw) && !finite(p90Raw) && !finite(p99Raw)) return null
      const p50 = Math.max(0, safeNum(p50Raw ?? p90Raw ?? p99Raw, 0))
      const p90 = Math.max(p50, safeNum(p90Raw ?? p50, p50))
      const p99 = Math.max(p90, safeNum(p99Raw ?? p90, p90))
      const concurrency = Math.max(0, safeNum(pt.concurrency ?? pt.inflight ?? pt.active ?? pt.count, 0))
      const at = finite(pt.at) ? pt.at : (finite(pt.ts) ? pt.ts : null)
      const label = pt.label || (finite(at) ? formatClock(at) : `#${idx + 1}`)
      return { idx, at, label, p50, p90, p99, concurrency }
    })
    .filter(Boolean)

  if (points.length === 0) return null

  const sloInput = Array.isArray(latencySeries) ? undefined : (latencySeries.sloMs ?? latencySeries.sloTargetMs)
  const sloMs = sloInput === false || sloInput === 0
    ? null
    : finite(sloInput) && sloInput > 0
      ? sloInput
      : 2000

  const maxConcurrency = Math.max(1, ...points.map((pt) => pt.concurrency))
  const maxLatency = Math.max(100, ...points.map((pt) => pt.p99), sloMs || 0)
  const yMaxLatency = Math.ceil((maxLatency * 1.15) / 100) * 100

  return {
    animationDuration: 420,
    color: [p.blue, p.amber, p.coral, p.teal],
    tooltip: macTooltip(p, {
      trigger: 'axis',
      axisPointer: { type: 'cross', lineStyle: { color: p.textTertiary, width: 1, type: 'dashed' } },
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params]
        if (!list.length) return ''
        const pt = points[list[0].dataIndex]
        if (!pt) return ''
        const sloBreach = sloMs !== null && pt.p99 > sloMs
        const sloHtml = sloMs !== null
          ? `<div style="margin-top:4px;font-size:11px;font-family:${FONT_MONO};color:${sloBreach ? p.coral : p.emerald}">SLO ${formatLatencyMs(sloMs)} · ${sloBreach ? '超出阈值' : '达标'}</div>`
          : ''
        return `<div style="font-weight:600;margin-bottom:4px;font-family:${FONT_MONO}">${escapeHtml(pt.label)}</div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.blue}">P50</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${formatLatencyMs(pt.p50)}</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.amber}">P90</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${formatLatencyMs(pt.p90)}</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.coral}">P99</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${formatLatencyMs(pt.p99)}</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.teal}">并发</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${formatExactNum(pt.concurrency)}</strong></div>${sloHtml}`
      },
    }),
    legend: {
      top: 0,
      left: 0,
      itemWidth: 10,
      itemHeight: 6,
      itemGap: 12,
      icon: 'roundRect',
      textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      data: ['P50', 'P90', 'P99', '并发'],
    },
    grid: {
      left: 52,
      right: 42,
      top: 46,
      bottom: 24,
      containLabel: false,
    },
    xAxis: {
      type: 'category',
      boundaryGap: true,
      data: points.map((pt) => pt.label),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: {
        color: p.textTertiary,
        fontSize: 10.5,
        fontFamily: FONT_MONO,
        interval: Math.max(0, Math.floor(points.length / 6) - 1),
      },
    },
    yAxis: [
      {
        type: 'value',
        alignTicks: false,
        min: 0,
        max: yMaxLatency,
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
        axisLabel: {
          color: p.textTertiary,
          fontSize: 10.5,
          fontFamily: FONT_MONO,
          formatter: (val) => formatLatencyMs(val),
        },
      },
      {
        type: 'value',
        alignTicks: false,
        name: '并发',
        nameGap: 10,
        nameTextStyle: { color: p.textTertiary, fontSize: 10, fontFamily: FONT_SANS },
        min: 0,
        max: Math.max(4, Math.ceil(maxConcurrency * 2.6)),
        minInterval: 1,
        splitNumber: 3,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: p.textTertiary, fontSize: 10, fontFamily: FONT_MONO },
      },
    ],
    series: [
      {
        name: '并发',
        type: 'bar',
        yAxisIndex: 1,
        barMaxWidth: 14,
        z: 1,
        itemStyle: {
          color: hexToRgba(p.teal, isDark ? 0.34 : 0.28),
          borderRadius: [3, 3, 0, 0],
        },
        data: points.map((pt) => pt.concurrency),
      },
      {
        name: '_p50BandBase',
        type: 'line',
        stack: 'percentileBand',
        yAxisIndex: 0,
        symbol: 'none',
        silent: true,
        z: 2,
        lineStyle: { opacity: 0, width: 0 },
        areaStyle: { opacity: 0 },
        tooltip: { show: false },
        data: points.map((pt) => pt.p50),
      },
      {
        name: '_p90Band',
        type: 'line',
        stack: 'percentileBand',
        yAxisIndex: 0,
        symbol: 'none',
        silent: true,
        z: 2,
        lineStyle: { opacity: 0, width: 0 },
        areaStyle: { color: hexToRgba(p.amber, isDark ? 0.2 : 0.16) },
        tooltip: { show: false },
        data: points.map((pt) => Math.max(0, pt.p90 - pt.p50)),
      },
      {
        name: '_p99Band',
        type: 'line',
        stack: 'percentileBand',
        yAxisIndex: 0,
        symbol: 'none',
        silent: true,
        z: 2,
        lineStyle: { opacity: 0, width: 0 },
        areaStyle: { color: hexToRgba(p.coral, isDark ? 0.16 : 0.12) },
        tooltip: { show: false },
        data: points.map((pt) => Math.max(0, pt.p99 - pt.p90)),
      },
      {
        name: 'P50',
        type: 'line',
        yAxisIndex: 0,
        z: 5,
        showSymbol: points.length <= 2,
        symbol: 'circle',
        symbolSize: 5,
        lineStyle: { width: 2.2, color: p.blue },
        itemStyle: { color: p.blue, borderColor: p.surfaceSolid, borderWidth: 1.5 },
        data: points.map((pt) => pt.p50),
      },
      {
        name: 'P90',
        type: 'line',
        yAxisIndex: 0,
        z: 4,
        showSymbol: false,
        symbol: 'circle',
        symbolSize: 4,
        lineStyle: { width: 1.5, color: p.amber, type: 'dashed' },
        itemStyle: { color: p.amber, borderColor: p.surfaceSolid, borderWidth: 1.5 },
        data: points.map((pt) => pt.p90),
      },
      {
        name: 'P99',
        type: 'line',
        yAxisIndex: 0,
        z: 4,
        showSymbol: false,
        symbol: 'circle',
        symbolSize: 4,
        lineStyle: { width: 1.4, color: p.coral, type: 'dotted' },
        itemStyle: { color: p.coral, borderColor: p.surfaceSolid, borderWidth: 1.5 },
        data: points.map((pt) => pt.p99),
        ...(sloMs !== null
          ? {
              markLine: {
                silent: true,
                symbol: ['none', 'none'],
                lineStyle: { color: p.coral, width: 1.4, type: 'dashed' },
                label: {
                  show: true,
                  position: 'insideEndTop',
                  formatter: `SLO ${formatLatencyMs(sloMs)}`,
                  color: p.coral,
                  fontSize: 10,
                  fontWeight: 620,
                  fontFamily: FONT_MONO,
                  backgroundColor: p.tooltipBg,
                  borderColor: p.coral,
                  borderWidth: 1,
                  borderRadius: 4,
                  padding: [1, 5],
                },
                data: [{ yAxis: sloMs }],
              },
            }
          : {}),
      },
    ],
  }
}

/* ============================================================================
 * 16. buildBulkheadSaturationOption (V13 4-Lane Bulkhead Bullet + Circuit)
 * ============================================================================ */

const BULKHEAD_LANE_ORDER = Object.freeze(['git-read', 'git-write', 'fs-io', 'probe'])
const BULKHEAD_LANE_META = Object.freeze({
  'git-read': 'Git 只读',
  'git-write': 'Git 互斥写',
  'fs-io': '文件 I/O',
  probe: '探测心跳',
})

function resolveLaneCircuitState(laneName, laneData, openCircuits) {
  const explicit = String(laneData?.circuitState || laneData?.circuit || '').toLowerCase()
  if (explicit === 'open' || explicit === 'half-open' || explicit === 'closed') return explicit
  if (!Array.isArray(openCircuits) || openCircuits.length === 0) return 'closed'
  for (const c of openCircuits) {
    if (typeof c === 'string') {
      const lc = c.toLowerCase()
      if (lc.includes(laneName) || ((laneName === 'git-read' || laneName === 'git-write') && lc.startsWith('repo:'))) {
        return 'open'
      }
      continue
    }
    if (!c || typeof c !== 'object') continue
    const cLane = String(c.lane || '').toLowerCase()
    const cKey = String(c.key || '').toLowerCase()
    const cState = String(c.state || 'open').toLowerCase()
    if (cLane === laneName || cKey.includes(laneName) || ((laneName === 'git-read' || laneName === 'git-write') && cKey.startsWith('repo:')) || (laneName === 'probe' && cKey.startsWith('host:'))) {
      return cState === 'half-open' ? 'half-open' : 'open'
    }
  }
  return 'closed'
}

export function buildBulkheadSaturationOption(schedulerStats = null, isDark = false) {
  const p = getMacPalette(isDark)
  if (!schedulerStats || typeof schedulerStats !== 'object') return null

  const openCircuits = Array.isArray(schedulerStats.openCircuits) ? schedulerStats.openCircuits : []
  const rawEntries = []
  if (Array.isArray(schedulerStats)) {
    for (const item of schedulerStats) {
      if (item && typeof item === 'object') {
        rawEntries.push([String(item.name || item.lane || 'lane'), item])
      }
    }
  } else if (schedulerStats.lanes && typeof schedulerStats.lanes === 'object') {
    if (Array.isArray(schedulerStats.lanes)) {
      for (const item of schedulerStats.lanes) {
        if (item && typeof item === 'object') {
          rawEntries.push([String(item.name || item.lane || 'lane'), item])
        }
      }
    } else {
      for (const [name, data] of Object.entries(schedulerStats.lanes)) {
        if (data && typeof data === 'object') rawEntries.push([name, data])
      }
    }
  }

  if (rawEntries.length === 0) return null

  const lanes = rawEntries
    .map(([name, data]) => {
      const active = Math.max(0, safeNum(data.active, 0))
      const queued = Math.max(0, safeNum(data.queued, 0))
      const capacity = Math.max(0, safeNum(data.maxConcurrency ?? data.capacity, 0))
      const maxQueue = Math.max(0, safeNum(data.maxQueue, 0))
      const completed = Math.max(0, safeNum(data.completed, 0))
      const rejected = Math.max(0, safeNum(data.rejected, 0))
      const failed = Math.max(0, safeNum(data.failed, 0))
      if (capacity <= 0 && active === 0 && queued === 0 && completed === 0) return null
      const effectiveCap = Math.max(1, capacity, active)
      const utilizationPct = Math.round((active / effectiveCap) * 100)
      const circuitState = resolveLaneCircuitState(name, data, openCircuits)
      const waitP50Ms = finite(data.waitP50Ms) ? data.waitP50Ms : null
      const waitP99Ms = finite(data.waitP99Ms) ? data.waitP99Ms : null
      const runP50Ms = finite(data.runP50Ms) ? data.runP50Ms : null
      const runP99Ms = finite(data.runP99Ms) ? data.runP99Ms : null
      const activeColor = circuitState === 'open'
        ? p.coral
        : circuitState === 'half-open'
          ? p.amber
          : (utilizationPct >= 85 || rejected > 0)
            ? p.coral
            : (utilizationPct >= 60 || queued > 0)
              ? p.amber
              : p.emerald
      return {
        name,
        label: data.label || BULKHEAD_LANE_META[name] || name,
        active,
        queued,
        capacity: effectiveCap,
        maxQueue,
        completed,
        rejected,
        failed,
        utilizationPct,
        circuitState,
        activeColor,
        waitP50Ms,
        waitP99Ms,
        runP50Ms,
        runP99Ms,
      }
    })
    .filter(Boolean)
    .sort((a, b) => {
      const ia = BULKHEAD_LANE_ORDER.indexOf(a.name)
      const ib = BULKHEAD_LANE_ORDER.indexOf(b.name)
      if (ia !== -1 && ib !== -1) return ia - ib
      if (ia !== -1) return -1
      if (ib !== -1) return 1
      return a.name.localeCompare(b.name)
    })
    .reverse()

  if (lanes.length === 0) return null

  const maxAxis = Math.max(4, ...lanes.map((l) => Math.max(l.capacity, l.active + l.queued)))
  const circuitBadge = (state) => (
    state === 'open'
      ? { text: '熔断 OPEN', color: p.coral }
      : state === 'half-open'
        ? { text: '半开 HALF-OPEN', color: p.amber }
        : { text: '正常 CLOSED', color: p.emerald }
  )

  return {
    animationDuration: 380,
    tooltip: macTooltip(p, {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: hexToRgba(p.slate, isDark ? 0.14 : 0.1) } },
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params]
        if (!list.length) return ''
        const lane = lanes[list[0].dataIndex]
        if (!lane) return ''
        const badge = circuitBadge(lane.circuitState)
        const latencyRow = (lane.runP50Ms !== null || lane.waitP50Ms !== null)
          ? `<div style="margin-top:4px;font-size:11px;font-family:${FONT_MONO};color:${p.textTertiary}">排队 P50/P99: ${formatLatencyMs(lane.waitP50Ms)} / ${formatLatencyMs(lane.waitP99Ms)} · 执行: ${formatLatencyMs(lane.runP50Ms)} / ${formatLatencyMs(lane.runP99Ms)}</div>`
          : ''
        return `<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:4px">
            <strong>${escapeHtml(lane.label)} <span style="font-family:${FONT_MONO};font-weight:500;color:${p.textTertiary}">(${escapeHtml(lane.name)})</span></strong>
            <span style="font-size:10.5px;font-family:${FONT_MONO};font-weight:600;color:${badge.color}">${badge.text}</span>
          </div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.textSecondary}">活跃槽位 / 容量</span><strong style="font-family:${FONT_MONO};color:${lane.activeColor}">${lane.active} / ${lane.capacity} (${lane.utilizationPct}%)</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.textSecondary}">排队深度</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${lane.queued}${lane.maxQueue > 0 ? ` / ${lane.maxQueue}` : ''}</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.textSecondary}">完成 / 拒绝 / 失败</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${lane.completed} / ${lane.rejected} / ${lane.failed}</strong></div>${latencyRow}`
      },
    }),
    legend: {
      top: 0,
      right: 8,
      itemWidth: 9,
      itemHeight: 9,
      itemGap: 12,
      icon: 'roundRect',
      textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      data: ['总容量', '运行中', '排队中'],
    },
    grid: {
      left: 96,
      right: 26,
      top: 30,
      bottom: 22,
      containLabel: false,
    },
    xAxis: {
      type: 'value',
      alignTicks: false,
      min: 0,
      max: maxAxis,
      minInterval: 1,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
      axisLabel: { color: p.textTertiary, fontSize: 10.5, fontFamily: FONT_MONO },
    },
    yAxis: {
      type: 'category',
      data: lanes.map((l) => l.name),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: { color: p.textPrimary, fontSize: 11.5, fontFamily: FONT_MONO },
    },
    series: [
      {
        name: '总容量',
        type: 'bar',
        barGap: '-100%',
        barMaxWidth: 22,
        z: 1,
        silent: false,
        itemStyle: {
          color: p.surfaceSubtle,
          borderColor: p.border,
          borderWidth: 1,
          borderRadius: 5,
        },
        data: lanes.map((l) => ({ value: l.capacity, lane: l.name, circuitState: l.circuitState })),
      },
      {
        name: '运行中',
        type: 'bar',
        stack: 'bulkheadLoad',
        barMaxWidth: 14,
        z: 3,
        itemStyle: { borderRadius: [4, 4, 4, 4] },
        data: lanes.map((l) => ({
          value: l.active,
          lane: l.name,
          circuitState: l.circuitState,
          itemStyle: { color: l.activeColor, borderRadius: l.queued > 0 ? [4, 0, 0, 4] : [4, 4, 4, 4] },
        })),
      },
      {
        name: '排队中',
        type: 'bar',
        stack: 'bulkheadLoad',
        barMaxWidth: 14,
        z: 3,
        itemStyle: { color: p.amber, borderRadius: [0, 4, 4, 0] },
        data: lanes.map((l) => ({
          value: l.queued,
          lane: l.name,
          circuitState: l.circuitState,
          itemStyle: { color: l.circuitState === 'open' ? p.coral : p.amber, borderRadius: [0, 4, 4, 0] },
        })),
      },
    ],
  }
}

/* ============================================================================
 * 17. buildCostWaterfallOption (V13 FinOps Prompt Cache Savings Waterfall)
 * ============================================================================ */

export function buildCostWaterfallOption(costWaterfall = null, isDark = false) {
  const p = getMacPalette(isDark)
  if (!costWaterfall || typeof costWaterfall !== 'object') return null

  const src = costWaterfall.usage && typeof costWaterfall.usage === 'object'
    ? { ...costWaterfall.usage, ...costWaterfall }
    : costWaterfall

  const cacheReadTokens = Math.max(0, safeNum(src.cacheReadTokens ?? src.cacheRead ?? src.cacheSavedTokens, 0))
  const uncachedInputTokens = Math.max(0, safeNum(src.uncachedInputTokens ?? src.uncachedInput, 0))
  const cacheWriteTokens = Math.max(0, safeNum(src.cacheWriteTokens ?? src.cacheWrite, 0))
  const grossInputTokens = finite(src.grossInputTokens ?? src.grossInput ?? src.inputTokens)
    ? Math.max(0, safeNum(src.grossInputTokens ?? src.grossInput ?? src.inputTokens, 0))
    : uncachedInputTokens + cacheReadTokens + cacheWriteTokens
  const outputTokens = Math.max(0, safeNum(src.outputTokens ?? src.output, 0))

  const pricing = resolveReferencePricing(src.model || src.provider)
  const grossInputUsd = finite(src.grossInputUsd)
    ? Math.max(0, src.grossInputUsd)
    : (grossInputTokens / 1_000_000) * pricing.input
  const cacheSavingsUsd = finite(src.cacheSavingsUsd ?? src.cacheReadSavingsUsd)
    ? Math.max(0, Math.min(grossInputUsd, safeNum(src.cacheSavingsUsd ?? src.cacheReadSavingsUsd, 0)))
    : Math.min(grossInputUsd, (cacheReadTokens / 1_000_000) * Math.max(0, pricing.input - pricing.cacheRead))
  const outputUsd = finite(src.outputUsd)
    ? Math.max(0, src.outputUsd)
    : (outputTokens / 1_000_000) * pricing.output

  const totalTokens = grossInputTokens + outputTokens + cacheReadTokens
  if (totalTokens <= 0 && grossInputUsd <= 0 && outputUsd <= 0) return null

  const afterCacheUsd = Math.max(0, grossInputUsd - cacheSavingsUsd)
  const netEffectiveUsd = finite(src.netEffectiveUsd)
    ? Math.max(0, src.netEffectiveUsd)
    : afterCacheUsd + outputUsd
  const netEffectiveTokens = finite(src.netEffectiveTokens)
    ? Math.max(0, src.netEffectiveTokens)
    : Math.max(0, grossInputTokens - cacheReadTokens) + outputTokens
  const grossTotalUsd = grossInputUsd + outputUsd
  const savingsPct = finite(src.savingsPercent)
    ? clamp(src.savingsPercent, 0, 100)
    : grossTotalUsd > 0
      ? Math.round((cacheSavingsUsd / grossTotalUsd) * 1000) / 10
      : 0

  const steps = [
    {
      key: 'grossInput',
      label: '原始输入',
      tokens: grossInputTokens,
      usd: Number(grossInputUsd.toFixed(6)),
      sign: '',
      color: p.blue,
      kind: 'add',
    },
    {
      key: 'cacheSavings',
      label: '缓存减免',
      tokens: cacheReadTokens,
      usd: Number(cacheSavingsUsd.toFixed(6)),
      sign: '-',
      color: p.emerald,
      kind: 'drop',
    },
    {
      key: 'output',
      label: '输出生成',
      tokens: outputTokens,
      usd: Number(outputUsd.toFixed(6)),
      sign: '+',
      color: p.teal,
      kind: 'add',
    },
    {
      key: 'netEffective',
      label: '净有效成本',
      tokens: netEffectiveTokens,
      usd: Number(netEffectiveUsd.toFixed(6)),
      sign: '=',
      color: p.steel,
      kind: 'total',
    },
  ]

  const baseOffsets = [0, Number(afterCacheUsd.toFixed(6)), Number(afterCacheUsd.toFixed(6)), 0]

  return {
    animationDuration: 460,
    tooltip: macTooltip(p, {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: hexToRgba(p.slate, isDark ? 0.14 : 0.1) } },
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params]
        if (!list.length) return ''
        const step = steps[list[0].dataIndex]
        if (!step) return ''
        const usdStr = `${step.sign === '-' ? '-' : step.sign === '+' ? '+' : ''}${formatUsd(step.usd)}`
        const tokLabel = step.key === 'cacheSavings' ? '命中缓存 Token' : '对应 Token'
        const saveLine = step.key === 'cacheSavings' || step.key === 'netEffective'
          ? `<div style="margin-top:4px;font-size:11px;font-family:${FONT_MONO};color:${p.emerald}">Prompt Cache 省费率 ${savingsPct.toFixed(1)}%</div>`
          : ''
        return `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(step.label)}</div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.textSecondary}">参考金额（估算）</span><strong style="font-family:${FONT_MONO};color:${step.color}">${usdStr}</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.textSecondary}">${tokLabel}</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${formatExactNum(step.tokens)} (${formatCompactTokens(step.tokens)})</strong></div>${saveLine}`
      },
    }),
    legend: {
      top: 0,
      right: 8,
      itemWidth: 9,
      itemHeight: 9,
      itemGap: 12,
      icon: 'roundRect',
      textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      data: ['输入/输出/净额', '缓存省费减免'],
    },
    grid: {
      left: 56,
      right: 18,
      top: 34,
      bottom: 26,
      containLabel: false,
    },
    xAxis: {
      type: 'category',
      data: steps.map((s) => s.label),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: { color: p.textPrimary, fontSize: 11.5, fontFamily: FONT_SANS },
    },
    yAxis: {
      type: 'value',
      alignTicks: false,
      min: 0,
      splitNumber: 4,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
      axisLabel: {
        color: p.textTertiary,
        fontSize: 10.5,
        fontFamily: FONT_MONO,
        formatter: (val) => formatUsd(val),
      },
    },
    series: [
      {
        name: '_waterfallBase',
        type: 'bar',
        stack: 'finopsWaterfall',
        silent: true,
        barMaxWidth: 38,
        itemStyle: { color: 'transparent', borderColor: 'transparent' },
        emphasis: { itemStyle: { color: 'transparent', borderColor: 'transparent' } },
        tooltip: { show: false },
        data: baseOffsets,
      },
      {
        name: '输入/输出/净额',
        type: 'bar',
        stack: 'finopsWaterfall',
        barMaxWidth: 38,
        label: {
          show: true,
          position: 'top',
          fontSize: 10.5,
          fontWeight: 600,
          fontFamily: FONT_MONO,
          color: p.textPrimary,
          formatter: (params) => {
            const st = steps[params.dataIndex]
            if (!st || st.kind === 'drop') return ''
            return `${st.sign === '+' ? '+' : ''}${formatUsd(st.usd)}`
          },
        },
        data: [
          { value: steps[0].usd, tokens: steps[0].tokens, stepKey: 'grossInput', itemStyle: { color: p.blue, borderRadius: [6, 6, 2, 2] } },
          '-',
          { value: steps[2].usd, tokens: steps[2].tokens, stepKey: 'output', itemStyle: { color: p.teal, borderRadius: [6, 6, 2, 2] } },
          { value: steps[3].usd, tokens: steps[3].tokens, stepKey: 'netEffective', itemStyle: { color: p.steel, borderRadius: [6, 6, 2, 2] } },
        ],
      },
      {
        name: '缓存省费减免',
        type: 'bar',
        stack: 'finopsWaterfall',
        barMaxWidth: 38,
        itemStyle: { color: p.emerald, borderRadius: [4, 4, 6, 6] },
        label: {
          show: true,
          position: 'bottom',
          fontSize: 10.5,
          fontWeight: 620,
          fontFamily: FONT_MONO,
          color: p.emerald,
          formatter: () => (cacheSavingsUsd > 0 ? `-${formatUsd(cacheSavingsUsd)}` : '$0.00'),
        },
        data: [
          '-',
          { value: steps[1].usd, tokens: steps[1].tokens, stepKey: 'cacheSavings', savingsPct, itemStyle: { color: p.emerald, borderRadius: [4, 4, 6, 6] } },
          '-',
          '-',
        ],
      },
    ],
  }
}

/* ============================================================================
 * 18. buildProviderBenchmarkOption (V13 Multi-Engine Efficiency Comparison)
 * ============================================================================ */

const PROVIDER_DISPLAY_LABELS = Object.freeze({
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  opencode: 'OpenCode',
  pi: 'Pi',
  dsh: 'DSH',
  deepseek: 'DSH',
  agy: 'AGY',
  acp: 'ACP',
  cursor: 'Cursor',
})

export function buildProviderBenchmarkOption(providerBenchmark = null, isDark = false) {
  const p = getMacPalette(isDark)
  if (!providerBenchmark) return null

  const rawList = Array.isArray(providerBenchmark)
    ? providerBenchmark
    : Array.isArray(providerBenchmark.providers)
      ? providerBenchmark.providers
      : Array.isArray(providerBenchmark.engines)
        ? providerBenchmark.engines
        : Array.isArray(providerBenchmark.items)
          ? providerBenchmark.items
          : typeof providerBenchmark === 'object'
            ? Object.entries(providerBenchmark).map(([k, v]) => (v && typeof v === 'object' ? { provider: k, ...v } : null)).filter(Boolean)
            : []

  if (rawList.length === 0) return null

  const rows = rawList
    .map((item, idx) => {
      if (!item || typeof item !== 'object') return null
      const key = String(item.provider || item.engine || item.kind || item.id || item.name || `engine-${idx}`).toLowerCase()
      const label = item.label || PROVIDER_DISPLAY_LABELS[key] || item.name || key
      const decodeTokPerSec = Math.max(0, safeNum(item.decodeTokPerSec ?? item.tokPerSec ?? item.tokensPerSec ?? item.decodeSpeed, 0))
      let cacheHitPct = 0
      if (finite(item.cacheHitPercent)) {
        cacheHitPct = clamp(item.cacheHitPercent, 0, 100)
      } else if (finite(item.cacheHitRate)) {
        cacheHitPct = clamp(item.cacheHitRate <= 1 ? item.cacheHitRate * 100 : item.cacheHitRate, 0, 100)
      }
      const avgTurnLatencyMs = Math.max(0, safeNum(item.avgTurnLatencyMs ?? item.avgLatencyMs ?? item.latencyMs ?? item.p50Ms, 0))
      const toolSuccessPct = finite(item.toolSuccessPercent) ? clamp(item.toolSuccessPercent, 0, 100) : null
      const samples = Math.max(0, safeNum(item.samples ?? item.turns ?? item.sessions ?? item.panes, 0))
      if (decodeTokPerSec <= 0 && cacheHitPct <= 0 && avgTurnLatencyMs <= 0) return null
      return {
        key,
        label: truncateLabel(label, 12),
        decodeTokPerSec: Number(decodeTokPerSec.toFixed(1)),
        cacheHitPct: Number(cacheHitPct.toFixed(1)),
        avgTurnLatencyMs: Math.round(avgTurnLatencyMs),
        avgTurnLatencySec: Number((avgTurnLatencyMs / 1000).toFixed(2)),
        toolSuccessPct,
        samples,
      }
    })
    .filter(Boolean)

  if (rows.length === 0) return null

  const maxSpeed = Math.max(40, Math.ceil((Math.max(...rows.map((r) => r.decodeTokPerSec)) * 1.15) / 40) * 40)
  const maxLatSec = Math.max(1, Math.ceil(Math.max(...rows.map((r) => r.avgTurnLatencySec)) * 1.25))

  return {
    animationDuration: 460,
    color: [p.blue, p.emerald, p.amber],
    tooltip: macTooltip(p, {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: hexToRgba(p.slate, isDark ? 0.14 : 0.1) } },
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params]
        if (!list.length) return ''
        const row = rows[list[0].dataIndex]
        if (!row) return ''
        const toolLine = row.toolSuccessPct !== null
          ? `<div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.textSecondary}">工具成功率</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${row.toolSuccessPct.toFixed(1)}%</strong></div>`
          : ''
        const sampleMeta = row.samples > 0 ? ` <span style="font-family:${FONT_MONO};font-size:11px;color:${p.textTertiary}">(${row.samples} 样本)</span>` : ''
        return `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(row.label)}${sampleMeta}</div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.blue}">解码速率</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${row.decodeTokPerSec} tok/s</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.emerald}">缓存命中率</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${row.cacheHitPct}%</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.amber}">平均轮次耗时</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${formatLatencyMs(row.avgTurnLatencyMs)}</strong></div>${toolLine}`
      },
    }),
    legend: {
      top: 0,
      left: 0,
      itemWidth: 10,
      itemHeight: 6,
      itemGap: 12,
      icon: 'roundRect',
      textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      data: ['解码速率 (tok/s)', '缓存命中 (%)', '平均轮次耗时 (s)'],
    },
    grid: {
      left: 48,
      right: 46,
      top: 48,
      bottom: 26,
      containLabel: false,
    },
    xAxis: {
      type: 'category',
      data: rows.map((r) => r.label),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: { color: p.textPrimary, fontSize: 11.5, fontFamily: FONT_SANS },
    },
    yAxis: [
      {
        type: 'value',
        alignTicks: false,
        name: 'tok/s',
        nameGap: 10,
        nameTextStyle: { color: p.textTertiary, fontSize: 10, fontFamily: FONT_MONO },
        min: 0,
        max: maxSpeed,
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
        axisLabel: { color: p.textTertiary, fontSize: 10.5, fontFamily: FONT_MONO },
      },
      {
        type: 'value',
        alignTicks: false,
        name: '命中%',
        nameGap: 10,
        nameTextStyle: { color: p.textTertiary, fontSize: 10, fontFamily: FONT_SANS },
        min: 0,
        max: 100,
        interval: 25,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: p.textTertiary, fontSize: 10.5, fontFamily: FONT_MONO, formatter: '{value}%' },
      },
      {
        type: 'value',
        alignTicks: false,
        show: false,
        min: 0,
        max: maxLatSec,
      },
    ],
    series: [
      {
        name: '解码速率 (tok/s)',
        type: 'bar',
        yAxisIndex: 0,
        barMaxWidth: 20,
        barGap: '18%',
        itemStyle: { color: p.blue, borderRadius: [5, 5, 2, 2] },
        data: rows.map((r) => ({ value: r.decodeTokPerSec, provider: r.key })),
      },
      {
        name: '缓存命中 (%)',
        type: 'bar',
        yAxisIndex: 1,
        barMaxWidth: 20,
        itemStyle: { color: p.emerald, borderRadius: [5, 5, 2, 2] },
        data: rows.map((r) => ({ value: r.cacheHitPct, provider: r.key })),
      },
      {
        name: '平均轮次耗时 (s)',
        type: 'line',
        yAxisIndex: 2,
        smooth: 0.25,
        symbol: 'circle',
        symbolSize: 7,
        lineStyle: { width: 2.2, color: p.amber },
        itemStyle: { color: p.amber, borderColor: p.surfaceSolid, borderWidth: 1.5 },
        label: {
          show: true,
          position: 'top',
          fontSize: 10,
          fontFamily: FONT_MONO,
          color: p.amber,
          formatter: (params) => formatLatencyMs(rows[params.dataIndex]?.avgTurnLatencyMs),
        },
        data: rows.map((r) => ({ value: r.avgTurnLatencySec, provider: r.key })),
      },
    ],
  }
}

/* ============================================================================
 * 19. buildCodeChurnOption (V13 Diverging +Additions / -Deletions + Files Line)
 * ============================================================================ */

export function buildCodeChurnOption(codeChurn = null, isDark = false) {
  const p = getMacPalette(isDark)
  if (!codeChurn) return null

  const rawList = Array.isArray(codeChurn)
    ? codeChurn
    : Array.isArray(codeChurn.items)
      ? codeChurn.items
      : Array.isArray(codeChurn.worktrees)
        ? codeChurn.worktrees
        : Array.isArray(codeChurn.repos)
          ? codeChurn.repos
          : Array.isArray(codeChurn.rows)
            ? codeChurn.rows
            : []

  if (rawList.length === 0) return null

  const rows = rawList
    .map((item, idx) => {
      if (!item || typeof item !== 'object') return null
      const additions = Math.max(0, safeNum(item.additions ?? item.added ?? item.insertions ?? item.linesAdded, 0))
      const deletions = Math.abs(safeNum(item.deletions ?? item.deleted ?? item.removed ?? item.linesDeleted, 0))
      const filesChanged = Math.max(0, safeNum(item.filesChanged ?? item.files ?? item.changedFiles, 0))
      if (additions === 0 && deletions === 0 && filesChanged === 0) return null
      const label = item.label || item.worktree || item.branch || item.project || item.name || `wt-${idx + 1}`
      return {
        id: item.id || item.paneId || item.repoRoot || `churn-${idx}`,
        paneId: item.paneId || null,
        repoRoot: item.repoRoot || null,
        worktree: item.worktree || item.branch || label,
        label,
        additions,
        deletions,
        filesChanged,
        net: additions - deletions,
      }
    })
    .filter(Boolean)
    .sort((a, b) => ((b.additions + b.deletions) - (a.additions + a.deletions)) || (b.filesChanged - a.filesChanged))
    .slice(0, 12)

  if (rows.length === 0) return null

  const maxLines = Math.max(10, ...rows.map((r) => Math.max(r.additions, r.deletions)))
  const bound = Math.ceil((maxLines * 1.15) / 10) * 10
  const maxFiles = Math.max(2, Math.ceil(Math.max(...rows.map((r) => r.filesChanged)) * 1.35))

  return {
    animationDuration: 460,
    color: [p.emerald, p.coral, p.blue],
    tooltip: macTooltip(p, {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: hexToRgba(p.slate, isDark ? 0.14 : 0.1) } },
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params]
        if (!list.length) return ''
        const row = rows[list[0].dataIndex]
        if (!row) return ''
        const netStr = row.net >= 0 ? `+${formatExactNum(row.net)}` : `-${formatExactNum(Math.abs(row.net))}`
        return `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(row.label)}</div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.emerald}">+ 新增行</span><strong style="font-family:${FONT_MONO};color:${p.emerald}">+${formatExactNum(row.additions)}</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.coral}">- 删除行</span><strong style="font-family:${FONT_MONO};color:${p.coral}">-${formatExactNum(row.deletions)}</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.textSecondary}">净变动</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${netStr}</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.blue}">修改文件</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${formatExactNum(row.filesChanged)} 个</strong></div>`
      },
    }),
    legend: {
      top: 0,
      left: 0,
      itemWidth: 10,
      itemHeight: 6,
      itemGap: 12,
      icon: 'roundRect',
      textStyle: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
      data: ['+新增行', '-删除行', '修改文件数'],
    },
    grid: {
      left: 50,
      right: 42,
      top: 46,
      bottom: 28,
      containLabel: false,
    },
    xAxis: {
      type: 'category',
      data: rows.map((r) => truncateLabel(r.label, 14)),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: { color: p.textSecondary, fontSize: 11, fontFamily: FONT_SANS },
    },
    yAxis: [
      {
        type: 'value',
        alignTicks: false,
        min: -bound,
        max: bound,
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: p.gridLine, type: 'dashed' } },
        axisLabel: {
          color: p.textTertiary,
          fontSize: 10.5,
          fontFamily: FONT_MONO,
          formatter: (val) => (val > 0 ? `+${formatCompactTokens(val)}` : val < 0 ? `-${formatCompactTokens(Math.abs(val))}` : '0'),
        },
      },
      {
        type: 'value',
        alignTicks: false,
        name: '文件',
        nameGap: 10,
        nameTextStyle: { color: p.textTertiary, fontSize: 10, fontFamily: FONT_SANS },
        min: 0,
        max: maxFiles,
        minInterval: 1,
        splitNumber: 3,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: p.textTertiary, fontSize: 10, fontFamily: FONT_MONO },
      },
    ],
    series: [
      {
        name: '+新增行',
        type: 'bar',
        stack: 'codeChurn',
        yAxisIndex: 0,
        barMaxWidth: 26,
        itemStyle: { color: p.emerald, borderRadius: [5, 5, 0, 0] },
        data: rows.map((r) => ({ value: r.additions, paneId: r.paneId, repoRoot: r.repoRoot, worktree: r.worktree })),
      },
      {
        name: '-删除行',
        type: 'bar',
        stack: 'codeChurn',
        yAxisIndex: 0,
        barMaxWidth: 26,
        itemStyle: { color: p.coral, borderRadius: [0, 0, 5, 5] },
        data: rows.map((r) => ({ value: -r.deletions, paneId: r.paneId, repoRoot: r.repoRoot, worktree: r.worktree })),
      },
      {
        name: '修改文件数',
        type: 'line',
        yAxisIndex: 1,
        smooth: 0.25,
        symbol: 'circle',
        symbolSize: 6,
        lineStyle: { width: 2, color: p.blue },
        itemStyle: { color: p.blue, borderColor: p.surfaceSolid, borderWidth: 1.5 },
        data: rows.map((r) => ({ value: r.filesChanged, paneId: r.paneId, repoRoot: r.repoRoot, worktree: r.worktree })),
      },
    ],
  }
}

/* ============================================================================
 * 20. buildReliabilityFunnelOption (V13 Task Lifecycle & Approval Funnel)
 * ============================================================================ */

export function buildReliabilityFunnelOption(reliabilityFunnel = null, isDark = false) {
  const p = getMacPalette(isDark)
  if (!reliabilityFunnel || typeof reliabilityFunnel !== 'object') return null

  const avgApprovalWaitMs = finite(reliabilityFunnel.avgApprovalWaitMs)
    ? Math.max(0, reliabilityFunnel.avgApprovalWaitMs)
    : null
  const toolCallsTotal = finite(reliabilityFunnel.toolCallsTotal)
    ? Math.max(0, Math.floor(reliabilityFunnel.toolCallsTotal))
    : null
  const toolSuccessRate = finite(reliabilityFunnel.toolSuccessRate)
    ? clamp(reliabilityFunnel.toolSuccessRate, 0, 100)
    : null
  const metaErrors = finite(reliabilityFunnel.errorCount ?? reliabilityFunnel.errors)
    ? Math.max(0, Math.floor(reliabilityFunnel.errorCount ?? reliabilityFunnel.errors))
    : 0
  const metaInterrupted = finite(reliabilityFunnel.interruptedCount ?? reliabilityFunnel.interrupted)
    ? Math.max(0, Math.floor(reliabilityFunnel.interruptedCount ?? reliabilityFunnel.interrupted))
    : 0

  let stages = []
  let enforceMonotone = false
  if (Array.isArray(reliabilityFunnel) || Array.isArray(reliabilityFunnel.stages)) {
    enforceMonotone = true
    const rawStages = Array.isArray(reliabilityFunnel) ? reliabilityFunnel : reliabilityFunnel.stages
    const funnelScale = [p.blue, p.teal, p.steel, p.emerald]
    const parsed = rawStages
      .map((s, idx) => {
        if (!s || typeof s !== 'object') return null
        const value = Math.max(0, safeNum(s.count ?? s.value, 0))
        const key = String(s.key || s.id || `stage-${idx}`)
        const tone = s.tone === 'indigo' ? 'teal' : s.tone === 'violet' ? 'steel' : s.tone
        const color = tone ? resolveToneColor(tone, p) : funnelScale[idx % funnelScale.length]
        return {
          key,
          name: String(s.name || s.label || key),
          value,
          color,
          meta: s.meta || null,
        }
      })
      .filter(Boolean)

    if (parsed.length > 0 && parsed[0].value > 0) {
      let runningMax = parsed[0].value
      stages = parsed.map((st, idx) => {
        const clampedVal = idx === 0 ? st.value : Math.min(runningMax, st.value)
        runningMax = clampedVal
        return { ...st, value: clampedVal }
      })
    }
  } else {
    const dispatched = Math.max(0, safeNum(reliabilityFunnel.dispatched ?? reliabilityFunnel.totalTasks ?? reliabilityFunnel.tasks, 0))
    const rawToolCalls = Math.max(0, safeNum(reliabilityFunnel.toolCalls ?? reliabilityFunnel.toolInvoked ?? reliabilityFunnel.withTools, 0))
    const toolCalls = dispatched > 0 ? Math.min(dispatched, rawToolCalls) : rawToolCalls
    const approvals = Math.max(0, safeNum(reliabilityFunnel.approvals ?? reliabilityFunnel.approvalTriggered, 0))
    const completed = Math.max(0, safeNum(reliabilityFunnel.completed ?? reliabilityFunnel.done ?? reliabilityFunnel.succeeded, 0))
    const errors = Math.max(0, safeNum(reliabilityFunnel.errors ?? reliabilityFunnel.failed, 0))
    const interrupted = Math.max(0, safeNum(reliabilityFunnel.interrupted ?? reliabilityFunnel.aborted, 0))
    const failedTotal = errors + interrupted

    const candidates = [
      { key: 'dispatched', name: '派发任务', value: dispatched, color: p.blue },
      { key: 'toolCalls', name: '工具调用', value: toolCalls, color: p.teal },
      { key: 'approvals', name: '触发审批', value: approvals, color: p.amber },
      { key: 'completed', name: '顺利完成', value: completed, color: p.emerald },
      { key: 'failed', name: '错误 / 中断', value: failedTotal, color: p.coral, meta: { errors, interrupted } },
    ]
    stages = candidates.filter((s) => s.value > 0)
  }

  if (stages.length === 0) return null

  const baseTotal = Math.max(1, stages[0].value)
  const enriched = stages.map((st, idx) => {
    const prevVal = idx === 0 ? st.value : stages[idx - 1].value
    const rawOverall = Math.round((st.value / baseTotal) * 1000) / 10
    const overallPct = enforceMonotone ? Math.min(100, Math.max(0, rawOverall)) : Math.min(100, Math.max(0, rawOverall))
    const rawStep = idx === 0 ? 100 : (prevVal > 0 ? Math.round((st.value / prevVal) * 1000) / 10 : 0)
    const stepPct = enforceMonotone ? Math.min(100, Math.max(0, rawStep)) : rawStep
    return {
      ...st,
      overallPct,
      stepPct,
      itemStyle: {
        color: st.color,
        borderColor: p.surfaceSolid,
        borderWidth: 1.5,
      },
    }
  })

  return {
    animationDuration: 460,
    tooltip: macTooltip(p, {
      trigger: 'item',
      formatter: (params) => {
        const d = params?.data
        if (!d) return ''
        const failDetail = d.meta && (d.meta.errors > 0 || d.meta.interrupted > 0)
          ? `<div style="margin-top:3px;font-size:11px;font-family:${FONT_MONO};color:${p.textTertiary}">错误 ${d.meta.errors} · 中断 ${d.meta.interrupted}</div>`
          : (enforceMonotone && (metaErrors > 0 || metaInterrupted > 0))
            ? `<div style="margin-top:3px;font-size:11px;font-family:${FONT_MONO};color:${p.textTertiary}">异常 ${metaErrors} · 中断 ${metaInterrupted}</div>`
            : ''
        const toolDetail = toolCallsTotal !== null && toolCallsTotal > 0
          ? `<div style="margin-top:3px;font-size:11px;font-family:${FONT_MONO};color:${p.textSecondary}">工具调用 ${formatExactNum(toolCallsTotal)}${toolSuccessRate !== null ? ` · 成功率 ${toolSuccessRate.toFixed(1)}%` : ''}</div>`
          : ''
        const waitDetail = (d.key === 'approvals' || d.key === 'checked') && avgApprovalWaitMs !== null
          ? `<div style="margin-top:3px;font-size:11px;font-family:${FONT_MONO};color:${p.amber}">平均审批等待 ${formatLatencyMs(avgApprovalWaitMs)}</div>`
          : ''
        return `<div style="display:flex;align-items:center;gap:6px;font-weight:600;margin-bottom:4px">
            <span style="width:8px;height:8px;border-radius:2px;background:${d.color};display:inline-block"></span>
            <span>${escapeHtml(d.name)}</span>
          </div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.textSecondary}">数量</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${formatExactNum(d.value)}</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.textSecondary}">总转化率</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${d.overallPct.toFixed(1)}%</strong></div>
          <div style="display:flex;justify-content:space-between;gap:16px;margin-top:2px"><span style="color:${p.textSecondary}">环比转化</span><strong style="font-family:${FONT_MONO};color:${p.textPrimary}">${d.stepPct.toFixed(1)}%</strong></div>${toolDetail}${failDetail}${waitDetail}`
      },
    }),
    series: [
      {
        name: '任务流转漏斗',
        type: 'funnel',
        left: '8%',
        right: '30%',
        top: 14,
        bottom: 14,
        minSize: '18%',
        maxSize: '100%',
        sort: 'none',
        gap: 4,
        label: {
          show: true,
          position: 'right',
          color: p.textPrimary,
          fontSize: 11.5,
          fontFamily: FONT_SANS,
          formatter: (params) => {
            const d = params?.data
            if (!d) return ''
            return `${d.name}  ${formatExactNum(d.value)} (${d.overallPct.toFixed(0)}%)`
          },
        },
        labelLine: {
          length: 12,
          lineStyle: { width: 1, color: p.axisLine },
        },
        emphasis: {
          label: { fontWeight: 620 },
        },
        data: enriched,
      },
    ],
  }
}

/* ============================================================================
 * 21. normalizeTraceWaterfall (V13 OpenTelemetry / Apple Instruments Spans)
 * ============================================================================ */

export const TRACE_SPAN_KINDS = Object.freeze({
  llm: Object.freeze({ key: 'llm', label: 'LLM 推理', tone: 'blue' }),
  read: Object.freeze({ key: 'read', label: '代码读取', tone: 'teal' }),
  edit: Object.freeze({ key: 'edit', label: '代码编辑', tone: 'emerald' }),
  bash: Object.freeze({ key: 'bash', label: '命令执行', tone: 'amber' }),
  mcp: Object.freeze({ key: 'mcp', label: 'MCP 工具', tone: 'cyan' }),
  approval: Object.freeze({ key: 'approval', label: '等待审批', tone: 'coral' }),
  idle: Object.freeze({ key: 'idle', label: '空闲等待', tone: 'slate' }),
})

function normalizeTraceSpanKind(raw) {
  const s = String(raw || '').toLowerCase().trim()
  if (s === 'llm' || s.includes('model') || s.includes('infer') || s.includes('think') || s.includes('reason') || s.includes('gen')) return 'llm'
  if (s === 'read' || s.includes('search') || s.includes('grep') || s.includes('glob') || s.includes('list') || s.includes('view') || s.includes('inspect')) return 'read'
  if (s === 'edit' || s.includes('write') || s.includes('patch') || s.includes('replace') || s.includes('modify') || s.includes('diff')) return 'edit'
  if (s === 'bash' || s.includes('run') || s.includes('exec') || s.includes('shell') || s.includes('cmd') || s.includes('command') || s.includes('test') || s.includes('build')) return 'bash'
  if (s === 'mcp' || s.includes('tool') || s.includes('http') || s.includes('web') || s.includes('external')) return 'mcp'
  if (s === 'approval' || s.includes('block') || s.includes('perm') || s.includes('confirm')) return 'approval'
  return 'idle'
}

export function normalizeTraceWaterfall(traceSpans = null) {
  const emptyByKind = Object.fromEntries(
    Object.keys(TRACE_SPAN_KINDS).map((k) => [k, { count: 0, durationMs: 0, percent: 0 }]),
  )
  const emptyResult = {
    spans: [],
    startMs: 0,
    endMs: 0,
    totalDurationMs: 0,
    spanCount: 0,
    errorCount: 0,
    approvalCount: 0,
    bottleneckSpan: null,
    byKind: emptyByKind,
    ticks: [],
    empty: true,
  }

  if (!traceSpans) return emptyResult

  let rawSpans = []
  let defaultPaneId = null
  let defaultPaneLabel = null

  if (Array.isArray(traceSpans)) {
    rawSpans = traceSpans
  } else if (typeof traceSpans === 'object') {
    defaultPaneId = traceSpans.paneId || null
    defaultPaneLabel = traceSpans.paneLabel || traceSpans.label || null
    if (Array.isArray(traceSpans.spans)) {
      rawSpans = traceSpans.spans
    } else if (Array.isArray(traceSpans.turns)) {
      for (let tIdx = 0; tIdx < traceSpans.turns.length; tIdx += 1) {
        const turn = traceSpans.turns[tIdx]
        if (!turn || !Array.isArray(turn.spans)) continue
        for (const sp of turn.spans) {
          if (sp && typeof sp === 'object') {
            rawSpans.push({ turnIndex: turn.turn ?? turn.index ?? tIdx + 1, ...sp })
          }
        }
      }
    }
  }

  if (rawSpans.length === 0) return emptyResult

  let seqCursor = 0
  const parsed = []
  for (let i = 0; i < rawSpans.length; i += 1) {
    const sp = rawSpans[i]
    if (!sp || typeof sp !== 'object') continue
    const rawStart = sp.startMs ?? sp.startAt ?? sp.start ?? sp.from ?? sp.ts
    const rawEnd = sp.endMs ?? sp.endAt ?? sp.end ?? sp.to
    const rawDur = sp.durationMs ?? sp.duration ?? sp.elapsedMs

    let startMs
    let endMs
    let durationMs

    if (finite(rawStart) && finite(rawEnd)) {
      startMs = rawStart
      endMs = Math.max(rawStart, rawEnd)
      durationMs = endMs - startMs
    } else if (finite(rawStart) && finite(rawDur)) {
      startMs = rawStart
      durationMs = Math.max(0, rawDur)
      endMs = startMs + durationMs
    } else if (finite(rawDur)) {
      durationMs = Math.max(0, rawDur)
      startMs = seqCursor
      endMs = startMs + durationMs
      seqCursor = endMs
    } else {
      continue
    }

    const kind = normalizeTraceSpanKind(sp.kind ?? sp.type ?? sp.category ?? sp.tool)
    const meta = TRACE_SPAN_KINDS[kind]
    const statusRaw = String(sp.status || (kind === 'approval' ? 'blocked' : 'ok')).toLowerCase()
    const status = statusRaw === 'error' || statusRaw === 'failed'
      ? 'error'
      : statusRaw === 'blocked' || statusRaw === 'waiting'
        ? 'blocked'
        : statusRaw === 'running' || statusRaw === 'working'
          ? 'running'
          : 'ok'

    parsed.push({
      id: String(sp.id || sp.spanId || `span-${i}`),
      parentId: sp.parentId ? String(sp.parentId) : null,
      paneId: sp.paneId || defaultPaneId || null,
      paneLabel: sp.paneLabel || defaultPaneLabel || null,
      turnIndex: finite(sp.turnIndex ?? sp.turn) ? Math.max(0, Math.floor(sp.turnIndex ?? sp.turn)) : null,
      kind,
      kindLabel: meta.label,
      tone: meta.tone,
      name: String(sp.name || sp.label || sp.title || sp.toolName || meta.label).trim(),
      status,
      startMs,
      endMs,
      durationMs,
      tokens: finite(sp.tokens) && sp.tokens > 0 ? Math.round(sp.tokens) : null,
      detail: typeof (sp.detail ?? sp.summary ?? sp.command ?? sp.file) === 'string'
        ? String(sp.detail ?? sp.summary ?? sp.command ?? sp.file).trim()
        : '',
    })
  }

  if (parsed.length === 0) return emptyResult

  parsed.sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : b.durationMs - a.durationMs))

  const minStart = parsed.reduce((m, s) => Math.min(m, s.startMs), parsed[0].startMs)
  const maxEnd = parsed.reduce((m, s) => Math.max(m, s.endMs), parsed[0].endMs)
  const totalDurationMs = Math.max(0, maxEnd - minStart)
  const spanDenominator = totalDurationMs > 0 ? totalDurationMs : 1

  const byKind = Object.fromEntries(
    Object.keys(TRACE_SPAN_KINDS).map((k) => [k, { count: 0, durationMs: 0, percent: 0 }]),
  )

  let sumKindDuration = 0
  let errorCount = 0
  let approvalCount = 0
  let bottleneckSpan = null

  const spans = parsed.map((sp) => {
    const offsetMs = Math.max(0, sp.startMs - minStart)
    const offsetPct = totalDurationMs > 0
      ? Number(clamp((offsetMs / spanDenominator) * 100, 0, 99.2).toFixed(2))
      : 0
    const rawWidthPct = totalDurationMs > 0 ? (sp.durationMs / spanDenominator) * 100 : 100
    const widthPct = Number(clamp(rawWidthPct, 0.8, Math.max(0.8, 100 - offsetPct)).toFixed(2))

    byKind[sp.kind].count += 1
    byKind[sp.kind].durationMs += sp.durationMs
    sumKindDuration += sp.durationMs
    if (sp.status === 'error') errorCount += 1
    if (sp.kind === 'approval') approvalCount += 1

    const normalized = { ...sp, offsetMs, offsetPct, widthPct }
    if (!bottleneckSpan || normalized.durationMs > bottleneckSpan.durationMs) {
      bottleneckSpan = normalized
    }
    return normalized
  })

  if (sumKindDuration > 0) {
    for (const k of Object.keys(byKind)) {
      byKind[k].percent = Math.round((byKind[k].durationMs / sumKindDuration) * 1000) / 10
    }
  }

  const ticks = [0, 25, 50, 75, 100].map((pct) => {
    const offsetMs = Math.round((pct / 100) * totalDurationMs)
    return {
      pct,
      offsetMs,
      label: offsetMs === 0 ? '0ms' : formatLatencyMs(offsetMs),
    }
  })

  return {
    spans,
    startMs: minStart,
    endMs: maxEnd,
    totalDurationMs,
    spanCount: spans.length,
    errorCount,
    approvalCount,
    bottleneckSpan,
    byKind,
    ticks,
    empty: false,
  }
}
