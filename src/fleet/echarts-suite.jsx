/**
 * Tree-Shaken ECharts 5 Dashboard & Inline Chat Visualization Suite (V8).
 *
 * - Lazily requires `echarts/core` + ONLY the 9 charts, 6 components, and CanvasRenderer
 *   inside browser-only `loadECharts()` (matching `loadXtermModules()` in `xterm-terminal.jsx`)
 *   so Node SSR / `loader-sim` NEVER crashes!
 * - Auto-observes `document.documentElement` theme mutations (Light <-> Quartz Dark),
 *   `ResizeObserver` container resizing, and `prefers-reduced-motion`.
 * - Exports `EChartBox` + all 12 curated macOS Sequoia chart wrappers.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { isStalled } from '../../shared/fleet/attention.js'
import {
  buildActivityAreaOption,
  buildAgentRadarOption,
  buildContextScatterOption,
  buildHeatmap24hOption,
  buildInlineTableChartOption,
  buildLatencyHistogramOption,
  buildMermaidXyOrPieOption,
  buildSparklineOption,
  buildStatusDonutOption,
  buildTokenCacheBarOption,
  buildTokenSankeyOption,
  buildToolTreemapOption,
  getMacPalette,
  sliceMonitorRows,
} from './chart-options.js'
import { paneDisplayTitle, paneMachineKey } from './hover-card.jsx'
import { IconTile } from './icons.jsx'

let cachedEchartsCore = null
let echartsRegistered = false

/**
 * Browser-only lazy tree-shaken ECharts loader.
 * Bun.build statically bundles these subpaths into `client.js` with ZERO external host requires,
 * while deferring browser Canvas/DOM inspection until an `EChartBox` actually mounts.
 */
export function loadECharts() {
  if (cachedEchartsCore) return cachedEchartsCore
  if (typeof globalThis.document === 'undefined') return null
  try {
    // eslint-disable-next-line no-undef
    const core = require('echarts/core')
    // eslint-disable-next-line no-undef
    const charts = require('echarts/charts')
    // eslint-disable-next-line no-undef
    const components = require('echarts/components')
    // eslint-disable-next-line no-undef
    const renderers = require('echarts/renderers')

    if (!echartsRegistered && typeof core?.use === 'function') {
      core.use([
        renderers.CanvasRenderer,
        charts.PieChart,
        charts.LineChart,
        charts.BarChart,
        charts.RadarChart,
        charts.SankeyChart,
        charts.TreemapChart,
        charts.HeatmapChart,
        charts.ScatterChart,
        charts.GaugeChart,
        components.TooltipComponent,
        components.GridComponent,
        components.LegendComponent,
        components.MarkLineComponent,
        components.TitleComponent,
        components.VisualMapComponent,
      ])
      echartsRegistered = true
    }
    cachedEchartsCore = core
    return cachedEchartsCore
  } catch {
    return null
  }
}

export function detectIsDarkTheme() {
  const docEl = globalThis.document?.documentElement
  const body = globalThis.document?.body
  if (docEl) {
    const attrTheme = (docEl.getAttribute('data-theme') || docEl.getAttribute('data-color-scheme') || '').toLowerCase()
    if (attrTheme === 'dark' || docEl.classList.contains('dark') || body?.classList?.contains('dark')) return true
    if (attrTheme === 'light' || docEl.classList.contains('light')) return false
  }
  try {
    if (globalThis.window?.matchMedia?.('(prefers-color-scheme: dark)')?.matches) return true
  } catch { /* ignore */ }
  return false
}

export function useIsDarkTheme() {
  const [isDark, setIsDark] = useState(detectIsDarkTheme)

  useEffect(() => {
    const docEl = globalThis.document?.documentElement
    if (!docEl) return undefined
    const sync = () => setIsDark(detectIsDarkTheme())
    sync()

    let mo = null
    if (typeof globalThis.MutationObserver === 'function') {
      mo = new globalThis.MutationObserver(sync)
      mo.observe(docEl, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'style'],
      })
    }
    let mq = null
    if (typeof globalThis.window?.matchMedia === 'function') {
      mq = globalThis.window.matchMedia('(prefers-color-scheme: dark)')
      mq.addEventListener?.('change', sync)
    }
    return () => {
      mo?.disconnect()
      mq?.removeEventListener?.('change', sync)
    }
  }, [])

  return isDark
}

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() => {
    try {
      return Boolean(globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
    } catch {
      return false
    }
  })

  useEffect(() => {
    if (typeof globalThis.window?.matchMedia !== 'function') return undefined
    const mq = globalThis.window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = () => setReduced(Boolean(mq.matches))
    mq.addEventListener?.('change', onChange)
    return () => mq.removeEventListener?.('change', onChange)
  }, [])

  return reduced
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

/* ============================================================================
 * Core EChartBox Component
 * ============================================================================ */

export function EChartBox({
  option,
  height = 220,
  className = '',
  onEvent = null,
  ariaLabel = '',
  emptyText = '暂无可视化数据',
}) {
  const hostRef = useRef(null)
  const chartRef = useRef(null)
  const onEventRef = useRef(onEvent)
  onEventRef.current = onEvent

  const reducedMotion = usePrefersReducedMotion()
  const [unavailable, setUnavailable] = useState(false)

  useEffect(() => {
    const node = hostRef.current
    if (!node || !option) return undefined

    const echarts = loadECharts()
    if (!echarts || typeof echarts.init !== 'function') {
      setUnavailable(true)
      return undefined
    }
    setUnavailable(false)

    const chart = echarts.init(node, null, { renderer: 'canvas' })
    chartRef.current = chart

    let rafId = null
    const scheduleResize = () => {
      if (rafId !== null) return
      const raf = typeof globalThis.requestAnimationFrame === 'function'
        ? globalThis.requestAnimationFrame
        : (cb) => setTimeout(cb, 16)
      rafId = raf(() => {
        rafId = null
        try {
          if (chartRef.current && !chartRef.current.isDisposed?.()) {
            chartRef.current.resize()
          }
        } catch { /* ignore resize errors */ }
      })
    }

    let ro = null
    if (typeof globalThis.ResizeObserver === 'function') {
      ro = new globalThis.ResizeObserver(scheduleResize)
      ro.observe(node)
    }
    globalThis.window?.addEventListener?.('resize', scheduleResize)

    const clickHandler = (params) => {
      const handler = onEventRef.current
      if (typeof handler === 'function') handler(params)
      else if (handler && typeof handler.click === 'function') handler.click(params)
    }
    const hoverHandler = (params) => {
      const handler = onEventRef.current
      if (handler && typeof handler.mouseover === 'function') handler.mouseover(params)
    }
    chart.on('click', clickHandler)
    chart.on('mouseover', hoverHandler)

    return () => {
      if (rafId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
        globalThis.cancelAnimationFrame(rafId)
      }
      ro?.disconnect()
      globalThis.window?.removeEventListener?.('resize', scheduleResize)
      try {
        chart.off('click', clickHandler)
        chart.off('mouseover', hoverHandler)
        chart.dispose()
      } catch { /* ignore */ }
      if (chartRef.current === chart) chartRef.current = null
    }
  }, [Boolean(option)])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !option || chart.isDisposed?.()) return
    try {
      const finalOption = reducedMotion
        ? { ...option, animation: false, animationDuration: 0 }
        : { animation: true, animationEasing: 'cubicOut', ...option }
      chart.setOption(finalOption, { notMerge: true, lazyUpdate: true })
    } catch { /* ignore option update failure */ }
  }, [option, reducedMotion])

  if (!option || unavailable) {
    return (
      <div
        className={`dsh-fleet-echart-empty ${className}`.trim()}
        role="status"
        aria-label={ariaLabel || emptyText}
        style={{ height }}
      >
        <span>{emptyText}</span>
      </div>
    )
  }

  return (
    <div
      ref={hostRef}
      className={`dsh-fleet-echart-box ${className}`.trim()}
      role="img"
      aria-label={ariaLabel || 'ECharts 交互式图表'}
      style={{ width: '100%', height }}
    />
  )
}

/* ============================================================================
 * 1. KpiSparkCard (macOS Sequoia Glass KPI Metric + Embedded ECharts Sparkline)
 * ============================================================================ */

export function KpiSparkCard({
  title,
  value,
  subtitle = '',
  delta = null,
  values = [],
  tone = 'blue',
  icon: IconComp = null,
  onClick = null,
  className = '',
}) {
  const isDark = useIsDarkTheme()
  const option = useMemo(
    () => buildSparklineOption(values, tone, isDark),
    [values, tone, isDark],
  )
  const palette = getMacPalette(isDark)
  const accentColor = palette[tone] || palette.blue
  const clickable = typeof onClick === 'function'

  return (
    <div
      className={`dsh-fleet-kpi-card dsh-fleet-glass-card ${clickable ? 'dsh-fleet-kpi-card--clickable' : ''} ${className}`.trim()}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={clickable ? onClick : undefined}
      onKeyDown={clickable ? (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick()
        }
      } : undefined}
    >
      <div className="dsh-fleet-kpi-card-top">
        <div className="dsh-fleet-kpi-card-label">
          {IconComp && (
            <IconTile icon={IconComp} tone={tone} size={24} />
          )}
          <span>{title}</span>
        </div>
        {delta && (
          <span
            className="dsh-fleet-kpi-delta dsh-fleet-num"
            style={{
              color: accentColor,
              borderColor: `color-mix(in srgb, ${accentColor} 32%, transparent)`,
              background: `color-mix(in srgb, ${accentColor} 10%, transparent)`,
            }}
          >
            {delta}
          </span>
        )}
      </div>

      <div className="dsh-fleet-kpi-card-body">
        <div className="dsh-fleet-kpi-card-figures">
          <div className="dsh-fleet-kpi-value dsh-fleet-num">{value}</div>
          {subtitle && (
            <div className="dsh-fleet-kpi-sub dsh-fleet-num" title={subtitle}>
              {subtitle}
            </div>
          )}
        </div>
        <div className="dsh-fleet-kpi-spark">
          <EChartBox
            option={option}
            height={44}
            ariaLabel={`${title}趋势微图`}
            emptyText=""
          />
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * 2. EChartsActivityArea
 * ============================================================================ */

export function EChartsActivityArea({
  series = [],
  height = 280,
  className = '',
}) {
  const isDark = useIsDarkTheme()
  const option = useMemo(
    () => (Array.isArray(series) && series.length > 0 ? buildActivityAreaOption(series, isDark) : null),
    [series, isDark],
  )
  return (
    <EChartBox
      option={option}
      height={height}
      className={`dsh-fleet-echart-area ${className}`.trim()}
      ariaLabel="最近 60 分钟舰队多序列活跃面积图"
      emptyText="暂无 60 分钟活跃趋势数据"
    />
  )
}

/* ============================================================================
 * 3. EChartsStatusDonut
 * ============================================================================ */

function deriveStatusCounts(panes, now = Date.now()) {
  const counts = { working: 0, blocked: 0, done: 0, stalled: 0, idle: 0, offline: 0 }
  for (const p of (Array.isArray(panes) ? panes : [])) {
    if (!p || p.agent === null) continue
    if (p.status === 'working') {
      if (p.stalled === true || isStalled(p, now)) counts.stalled += 1
      else counts.working += 1
    } else if (p.status === 'blocked') counts.blocked += 1
    else if (p.status === 'done') counts.done += 1
    else if (p.status === 'offline') counts.offline += 1
    else counts.idle += 1
  }
  return counts
}

export function EChartsStatusDonut({
  statusCounts = null,
  panes = [],
  activeStatusFilter = null,
  onSelectStatus = null,
  height = 280,
  className = '',
}) {
  const isDark = useIsDarkTheme()
  const counts = useMemo(
    () => (statusCounts && typeof statusCounts === 'object' ? statusCounts : deriveStatusCounts(panes)),
    [statusCounts, panes],
  )
  const option = useMemo(
    () => buildStatusDonutOption(counts, isDark),
    [counts, isDark],
  )

  return (
    <EChartBox
      option={option}
      height={height}
      className={`dsh-fleet-echart-donut ${className}`.trim()}
      ariaLabel="舰队 Agent 状态分布环形图"
      emptyText="暂无在线 Agent"
      onEvent={(params) => {
        const key = params?.data?.statusKey
        if (key && typeof onSelectStatus === 'function') {
          onSelectStatus(activeStatusFilter === key ? null : key)
        }
      }}
    />
  )
}

/* ============================================================================
 * 4. EChartsTokenSankey
 * ============================================================================ */

function deriveFallbackSankey(panes, usageLeaders) {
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

  const hostSet = new Set()
  const agentSet = new Set()
  const links = []
  for (const item of sources) {
    const u = item?.usage || item
    if (!u || typeof u !== 'object') continue
    const pane = paneById.get(item.paneId || item.id)
    const host = item.machine || (pane ? paneMachineKey(pane) : 'local')
    const agent = String(item.agentKind || item.kind || pane?.agent?.kind || 'agent').toLowerCase()
    const cr = finite(u.cacheReadTokens) ? Math.max(0, u.cacheReadTokens) : 0
    const uc = (finite(u.uncachedInputTokens) ? Math.max(0, u.uncachedInputTokens) : 0)
      + (finite(u.cacheWriteTokens) ? Math.max(0, u.cacheWriteTokens) : 0)
    const out = finite(u.outputTokens) ? Math.max(0, u.outputTokens) : 0
    const sum = cr + uc + out
    if (sum <= 0) continue
    hostSet.add(host)
    agentSet.add(agent)
    links.push({ from: host, to: agent, value: sum, kind: 'host-agent' })
    if (cr > 0) links.push({ from: agent, to: 'cacheRead', value: cr, kind: 'agent-token' })
    if (uc > 0) links.push({ from: agent, to: 'uncachedInput', value: uc, kind: 'agent-token' })
    if (out > 0) links.push({ from: agent, to: 'output', value: out, kind: 'agent-token' })
  }
  if (links.length === 0) return null
  return {
    hosts: [...hostSet],
    agents: [...agentSet],
    tokenBuckets: ['cacheRead', 'uncachedInput', 'output'],
    links,
  }
}

export function EChartsTokenSankey({
  sankeyFlows = null,
  panes = [],
  usageLeaders = [],
  onSelectNode = null,
  height = 250,
  className = '',
}) {
  const isDark = useIsDarkTheme()
  const resolvedFlows = useMemo(() => {
    if (sankeyFlows && Array.isArray(sankeyFlows.links) && sankeyFlows.links.length > 0) {
      return sankeyFlows
    }
    return deriveFallbackSankey(panes, usageLeaders)
  }, [sankeyFlows, panes, usageLeaders])

  const option = useMemo(
    () => buildTokenSankeyOption(resolvedFlows, isDark),
    [resolvedFlows, isDark],
  )

  return (
    <EChartBox
      option={option}
      height={height}
      className={`dsh-fleet-echart-sankey ${className}`.trim()}
      ariaLabel="Token 成本流向桑基图"
      emptyText="暂无 Token 流向遥测数据，会话产生 Token 消耗后自动渲染"
      onEvent={(params) => {
        if (params?.dataType === 'node' && typeof onSelectNode === 'function') {
          const d = params.data || {}
          onSelectNode({ col: d.depth ?? 0, key: d.rawKey || d.name, label: d.displayName || d.name })
        }
      }}
    />
  )
}

/* ============================================================================
 * 5. EChartsAgentRadar (With Agent Selector Pills)
 * ============================================================================ */

function deriveFallbackRadar(panes) {
  const agentPanes = (Array.isArray(panes) ? panes : []).filter((p) => p && p.agent !== null)
  if (agentPanes.length === 0) return null
  const agents = agentPanes.slice(0, 10).map((p) => {
    const usage = p.metrics?.usage || p.usage || {}
    const ctx = p.metrics?.context || p.context || {}
    const cache = finite(usage.cacheHitPercent) ? Math.max(0, Math.min(100, Math.round(usage.cacheHitPercent))) : 55
    const ctxUsed = finite(ctx.percent) ? ctx.percent : (finite(p.contextPercent) ? p.contextPercent : 35)
    const headroom = Math.max(5, Math.min(100, Math.round(100 - ctxUsed)))
    const completion = p.status === 'done' ? 96 : p.stalled ? 24 : p.status === 'blocked' ? 48 : p.status === 'working' ? 80 : 68
    const fluency = p.status === 'blocked' ? 42 : p.stalled ? 24 : p.status === 'working' ? 88 : 78
    const speed = finite(p.metrics?.latencyP50Ms)
      ? Math.max(18, Math.min(98, Math.round(100 - p.metrics.latencyP50Ms / 100)))
      : (p.stalled ? 32 : 76)
    return {
      paneId: p.id,
      label: paneDisplayTitle(p),
      values: [speed, cache, headroom, completion, fluency],
    }
  })
  const baseline = [0, 1, 2, 3, 4].map((idx) =>
    Math.round(agents.reduce((acc, a) => acc + a.values[idx], 0) / agents.length),
  )
  return { axes: ['速度', '缓存', '余量', '完成度', '流畅'], baseline, agents }
}

export function EChartsAgentRadar({
  radarSeries = null,
  panes = [],
  selectedPaneId = null,
  onSelectPane = null,
  height = 250,
  className = '',
}) {
  const isDark = useIsDarkTheme()
  const [localId, setLocalId] = useState(null)

  const data = useMemo(() => {
    if (radarSeries && Array.isArray(radarSeries.axes) && Array.isArray(radarSeries.baseline)) {
      return radarSeries
    }
    return deriveFallbackRadar(panes)
  }, [radarSeries, panes])

  const agents = Array.isArray(data?.agents) ? data.agents : []
  const activeId = selectedPaneId || localId || agents[0]?.paneId || null

  const option = useMemo(
    () => buildAgentRadarOption(data, activeId, isDark),
    [data, activeId, isDark],
  )

  return (
    <div className={`dsh-fleet-echart-radar-wrap ${className}`.trim()}>
      {agents.length > 1 && (
        <div className="dsh-fleet-echart-subtoolbar">
          <label className="dsh-fleet-echart-select-label">
            <span style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>对比对象</span>
            <select
              className="dsh-fleet-select dsh-fleet-select--sm"
              value={activeId || ''}
              onChange={(e) => {
                setLocalId(e.target.value)
                onSelectPane?.(e.target.value)
              }}
              aria-label="选择雷达图对比 Agent"
            >
              {agents.map((a) => (
                <option key={a.paneId} value={a.paneId}>
                  {a.label || a.paneId}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <EChartBox
        option={option}
        height={agents.length > 1 ? Math.max(180, height - 30) : height}
        ariaLabel="五维效能雷达罗盘"
        emptyText="暂无五维效能评估数据"
      />
    </div>
  )
}

/* ============================================================================
 * 6. EChartsTokenCacheBar
 * ============================================================================ */

export function EChartsTokenCacheBar({
  usageLeaders = [],
  onSelectPane = null,
  height = 240,
  className = '',
}) {
  const isDark = useIsDarkTheme()
  const option = useMemo(
    () => buildTokenCacheBarOption(usageLeaders, isDark),
    [usageLeaders, isDark],
  )

  return (
    <EChartBox
      option={option}
      height={height}
      className={`dsh-fleet-echart-token-bar ${className}`.trim()}
      ariaLabel="Token 消耗与缓存构成堆叠柱状图"
      emptyText="暂无 Token 与缓存遥测记录"
      onEvent={(params) => {
        const pid = params?.data?.paneId
        if (pid && typeof onSelectPane === 'function') onSelectPane(pid)
      }}
    />
  )
}

/* ============================================================================
 * 7. EChartsContextScatter
 * ============================================================================ */

function deriveFallbackContextMatrix(panes) {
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
        ? ctx.percent
        : finite(p.contextPercent)
          ? p.contextPercent
          : Math.min(72, Math.max(6, turns * 5))
      const totalTokens = finite(usage.totalTokens) ? usage.totalTokens : turns * 4000
      return {
        paneId: p.id,
        label: paneDisplayTitle(p),
        turns,
        contextPercent,
        totalTokens,
        cacheHitPercent: finite(usage.cacheHitPercent) ? usage.cacheHitPercent : null,
        status: p.status || 'idle',
      }
    })
}

export function EChartsContextScatter({
  contextMatrix = null,
  panes = [],
  onSelectPane = null,
  height = 240,
  className = '',
}) {
  const isDark = useIsDarkTheme()
  const resolved = useMemo(() => {
    if (Array.isArray(contextMatrix) && contextMatrix.length > 0) return contextMatrix
    return deriveFallbackContextMatrix(panes)
  }, [contextMatrix, panes])

  const option = useMemo(
    () => buildContextScatterOption(resolved, isDark),
    [resolved, isDark],
  )

  return (
    <EChartBox
      option={option}
      height={height}
      className={`dsh-fleet-echart-scatter ${className}`.trim()}
      ariaLabel="上下文水位气泡散点矩阵"
      emptyText="暂无会话上下文水位数据"
      onEvent={(params) => {
        const pid = params?.data?.paneId
        if (pid && typeof onSelectPane === 'function') onSelectPane(pid)
      }}
    />
  )
}

/* ============================================================================
 * 8. EChartsToolTreemap
 * ============================================================================ */

function deriveFallbackToolMix(panes) {
  const totals = { read: 0, edit: 0, bash: 0, search: 0, mcp: 0, other: 0 }
  for (const p of (Array.isArray(panes) ? panes : [])) {
    const pm = p?.metrics?.toolMix
    if (pm && typeof pm === 'object') {
      for (const k of Object.keys(totals)) {
        if (finite(pm[k])) totals[k] += Math.max(0, pm[k])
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
  const sum = Object.values(totals).reduce((a, b) => a + b, 0)
  return sum > 0 ? { totals } : null
}

export function EChartsToolTreemap({
  toolMix = null,
  panes = [],
  height = 220,
  className = '',
}) {
  const isDark = useIsDarkTheme()
  const resolved = useMemo(() => {
    const src = toolMix?.totals || toolMix
    const sum = src && typeof src === 'object'
      ? ['read', 'edit', 'bash', 'search', 'mcp', 'other'].reduce((a, k) => a + (finite(src[k]) ? src[k] : 0), 0)
      : 0
    return sum > 0 ? toolMix : deriveFallbackToolMix(panes)
  }, [toolMix, panes])

  const option = useMemo(
    () => buildToolTreemapOption(resolved, isDark),
    [resolved, isDark],
  )

  return (
    <EChartBox
      option={option}
      height={height}
      className={`dsh-fleet-echart-treemap ${className}`.trim()}
      ariaLabel="工具调用分布矩形树图"
      emptyText="暂无工具调用分布记录"
    />
  )
}

/* ============================================================================
 * 9. EChartsLatencyBar
 * ============================================================================ */

function fmtMs(ms) {
  if (!finite(ms)) return '—'
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

export function EChartsLatencyBar({
  latencyStats = null,
  panes = [],
  height = 220,
  className = '',
}) {
  const isDark = useIsDarkTheme()
  const palette = getMacPalette(isDark)

  const resolved = useMemo(() => {
    const rawBuckets = latencyStats?.buckets || latencyStats?.histogramBuckets
    if (Array.isArray(rawBuckets) && rawBuckets.some((b) => finite(b?.count) && b.count > 0)) {
      return latencyStats
    }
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
    const defs = [
      { label: '<0.5s', minMs: 0, maxMs: 500 },
      { label: '0.5–1s', minMs: 500, maxMs: 1000 },
      { label: '1–2s', minMs: 1000, maxMs: 2000 },
      { label: '2–5s', minMs: 2000, maxMs: 5000 },
      { label: '5–10s', minMs: 5000, maxMs: 10000 },
      { label: '10s+', minMs: 10000, maxMs: null },
    ]
    const buckets = defs.map((d) => ({
      ...d,
      count: samples.filter((s) => s >= d.minMs && (d.maxMs === null || s < d.maxMs)).length,
    }))
    const pct = (q) => samples[Math.min(samples.length - 1, Math.max(0, Math.ceil((q / 100) * samples.length) - 1))]
    return { buckets, sampleCount: samples.length, p50Ms: pct(50), p90Ms: pct(90), p99Ms: pct(99) }
  }, [latencyStats, panes])

  const option = useMemo(
    () => buildLatencyHistogramOption(resolved, isDark),
    [resolved, isDark],
  )

  return (
    <div className={`dsh-fleet-echart-latency-wrap ${className}`.trim()}>
      {resolved && (
        <div className="dsh-fleet-echart-subtoolbar dsh-fleet-num">
          <div className="dsh-fleet-echart-pills">
            {finite(resolved.p50Ms) && (
              <span className="dsh-fleet-pill" style={{ color: palette.emerald }}>
                P50 {fmtMs(resolved.p50Ms)}
              </span>
            )}
            {finite(resolved.p90Ms) && (
              <span className="dsh-fleet-pill" style={{ color: palette.amber }}>
                P90 {fmtMs(resolved.p90Ms)}
              </span>
            )}
            {finite(resolved.p99Ms) && (
              <span className="dsh-fleet-pill" style={{ color: palette.coral }}>
                P99 {fmtMs(resolved.p99Ms)}
              </span>
            )}
          </div>
          {finite(resolved.sampleCount) && (
            <span className="dsh-fleet-echart-meta">样本 {resolved.sampleCount}</span>
          )}
        </div>
      )}
      <EChartBox
        option={option}
        height={resolved ? Math.max(170, height - 28) : height}
        ariaLabel="耗时分布直方图与 P50/P90/P99 分位"
        emptyText="暂无步骤耗时样本"
      />
    </div>
  )
}

/* ============================================================================
 * 10. EChartsActivityHeatmap
 * ============================================================================ */

export function EChartsActivityHeatmap({
  heatmap24h = null,
  panes = [],
  events = [],
  now = Date.now(),
  height = 190,
  className = '',
}) {
  const isDark = useIsDarkTheme()
  const resolved = useMemo(() => {
    if (Array.isArray(heatmap24h) && heatmap24h.length > 0) return heatmap24h
    const base = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      label: `${String(hour).padStart(2, '0')}:00`,
      activeSamples: 0,
      events: 0,
      tokens: 0,
    }))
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

  const option = useMemo(
    () => buildHeatmap24hOption(resolved, isDark),
    [resolved, isDark],
  )

  return (
    <EChartBox
      option={option}
      height={height}
      className={`dsh-fleet-echart-heatmap ${className}`.trim()}
      ariaLabel="24 小时活跃强度热力图"
      emptyText="暂无 24 小时活跃数据"
    />
  )
}

/* ============================================================================
 * 11. EChartsInlineTableChart (Chat Numeric Markdown Tables)
 * ============================================================================ */

export function EChartsInlineTableChart({
  headers = [],
  header = null,
  rows = [],
  chartType = 'bar',
  height = 240,
  className = '',
}) {
  const isDark = useIsDarkTheme()
  const cols = Array.isArray(headers) && headers.length > 0 ? headers : (Array.isArray(header) ? header : [])
  const option = useMemo(
    () => buildInlineTableChartOption({ headers: cols, rows, chartType, isDark }),
    [cols, rows, chartType, isDark],
  )

  return (
    <EChartBox
      option={option}
      height={height}
      className={`dsh-fleet-echart-inline-table ${className}`.trim()}
      ariaLabel="Markdown 表格交互式图表"
      emptyText="当前表格暂无可绘制的数值列"
    />
  )
}

/* ============================================================================
 * 12. EChartsMermaidChart (Chat Mermaid `xychart-beta` & `pie`)
 * ============================================================================ */

export function EChartsMermaidChart({
  spec = null,
  height = 250,
  className = '',
}) {
  const isDark = useIsDarkTheme()
  const option = useMemo(
    () => buildMermaidXyOrPieOption(spec, isDark),
    [spec, isDark],
  )

  return (
    <EChartBox
      option={option}
      height={height}
      className={`dsh-fleet-echart-mermaid ${className}`.trim()}
      ariaLabel={spec?.title ? `Mermaid 图表：${spec.title}` : 'Mermaid 交互图表'}
      emptyText="未能解析 Mermaid 图表数据"
    />
  )
}

export function MonitorScopeChart({ rows = [], selection = null, optionBuilder, height = 220, className = '', ariaLabel = '监控范围图表' }) {
  const isDark = useIsDarkTheme()
  const scopedRows = useMemo(() => sliceMonitorRows(rows, selection), [rows, selection])
  const option = useMemo(() => (typeof optionBuilder === 'function' ? optionBuilder(scopedRows, isDark) : null), [optionBuilder, scopedRows, isDark])
  return <EChartBox option={option} height={height} className={className} ariaLabel={ariaLabel} emptyText="当前范围暂无遥测数据" />
}
