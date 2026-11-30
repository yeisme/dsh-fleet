import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  MAC_PALETTE,
  TRACE_SPAN_KINDS,
  buildBulkheadSaturationOption,
  buildCacheEfficiencyOption,
  buildCodeChurnOption,
  buildCostWaterfallOption,
  buildPercentileBandOption,
  buildProviderBenchmarkOption,
  buildReliabilityFunnelOption,
  getMacPalette,
  normalizeTraceWaterfall,
} from '../src/fleet/chart-options.js'

/** Recursively assert zero `NaN` or non-finite numbers and zero `backdrop-filter` inside option trees. */
function assertOptionClean(value, path = 'root', seen = new Set()) {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `non-finite number at ${path}: ${value}`)
    return
  }
  if (typeof value === 'string') {
    assert.equal(value.includes('NaN'), false, `string contains "NaN" at ${path}: ${value}`)
    assert.equal(/backdrop-filter/i.test(value), false, `backdrop-filter forbidden at ${path}: ${value}`)
    return
  }
  if (!value || typeof value !== 'object') return
  if (seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertOptionClean(item, `${path}[${idx}]`, seen))
    return
  }
  for (const [k, v] of Object.entries(value)) {
    assertOptionClean(v, `${path}.${k}`, seen)
  }
}

const SOLID_HEX_RE = /^#[0-9a-fA-F]{6}$/

describe('V13 Opaque Solid Surfaces & Palette Contract', () => {
  it('uses 100% opaque solid hex colors for Light & Dark surfaces and tooltip backgrounds', () => {
    for (const isDark of [false, true]) {
      const p = getMacPalette(isDark)
      const mode = isDark ? 'dark' : 'light'
      assert.match(p.surface, SOLID_HEX_RE, `${mode}.surface must be solid hex`)
      assert.match(p.surfaceSolid, SOLID_HEX_RE, `${mode}.surfaceSolid must be solid hex`)
      assert.match(p.surfaceSubtle, SOLID_HEX_RE, `${mode}.surfaceSubtle must be solid hex`)
      assert.match(p.tooltipBg, SOLID_HEX_RE, `${mode}.tooltipBg must be solid hex`)
      assert.match(p.tooltipBorder, SOLID_HEX_RE, `${mode}.tooltipBorder must be solid hex`)
      assert.match(p.emptyCell, SOLID_HEX_RE, `${mode}.emptyCell must be solid hex`)
    }
    assert.equal(MAC_PALETTE.light.tooltipBg, '#FFFFFF')
    assert.equal(MAC_PALETTE.dark.tooltipBg, '#1C1C1E')
  })

  it('has zero backdrop-filter, zero <select>, zero bare fetch/EventSource, and tree-shaken ECharts imports', () => {
    const files = [
      '../src/fleet/chart-options.js',
      '../src/fleet/echarts-suite.jsx',
      '../src/fleet/charts.jsx',
    ]
    for (const rel of files) {
      const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
      assert.equal(/backdrop-?filter/i.test(src), false, `${rel} must contain zero backdrop-filter`)
      assert.equal(/<select\b/i.test(src), false, `${rel} must contain zero native <select>`)
      assert.equal(/(?<!\.)\bfetch\s*\(/.test(src), false, `${rel} must contain zero bare fetch()`)
      assert.equal(/\bnew\s+EventSource\s*\(/.test(src), false, `${rel} must contain zero bare EventSource()`)
      assert.equal(/state-done-/i.test(src), false, `${rel} must contain zero state-done-* tokens`)
    }

    const suiteSrc = fs.readFileSync(new URL('../src/fleet/echarts-suite.jsx', import.meta.url), 'utf8')
    assert.equal(/require\(['"]echarts\/charts['"]\)/.test(suiteSrc), false, 'echarts/charts barrel must be tree-shaken')
    assert.equal(/require\(['"]echarts\/components['"]\)/.test(suiteSrc), false, 'echarts/components barrel must be tree-shaken')
    assert.equal(/require\(['"]echarts\/renderers['"]\)/.test(suiteSrc), false, 'echarts/renderers barrel must be tree-shaken')
    assert.match(suiteSrc, /IntersectionObserver/, 'EChartBox must gate offscreen updates with IntersectionObserver')
    assert.match(suiteSrc, /ResizeObserver/, 'EChartBox must observe container resizes')
    assert.match(suiteSrc, /requestAnimationFrame/, 'ResizeObserver must debounce onto requestAnimationFrame')
    assert.match(suiteSrc, /cancelAnimationFrame/, 'pending rAF resize frame must cancel on unmount')

    for (const comp of [
      'EChartsCacheEfficiencyChart',
      'EChartsPercentileBandChart',
      'EChartsBulkheadSaturation',
      'EChartsCostWaterfall',
      'EChartsProviderBenchmark',
      'EChartsCodeChurnChart',
      'EChartsReliabilityFunnel',
    ]) {
      assert.match(suiteSrc, new RegExp(`export function ${comp}\\b`), `echarts-suite.jsx must export ${comp}`)
    }

    const chartsSrc = fs.readFileSync(new URL('../src/fleet/charts.jsx', import.meta.url), 'utf8')
    assert.match(chartsSrc, /export function AgentTraceWaterfall\b/, 'charts.jsx must export AgentTraceWaterfall')
  })
})

describe('buildCacheEfficiencyOption', () => {
  const sampleStats = {
    size: 42,
    totalBytes: 3_400_000,
    maxTotalBytes: 24 * 1024 * 1024,
    hits: 140,
    staleHits: 24,
    coalesced: 36,
    misses: 20,
    savedLoads: 200,
    hitRate: 0.909,
    byNs: {
      'git:status': { size: 12, bytes: 800_000, hits: 64, staleHits: 10, coalesced: 18, misses: 8, errors: 0 },
      'fs:preview': { size: 20, bytes: 2_100_000, hits: 52, staleHits: 8, coalesced: 12, misses: 8, errors: 0 },
      'telemetry:snap': { size: 10, bytes: 500_000, hits: 24, staleHits: 6, coalesced: 6, misses: 4, errors: 0 },
    },
  }

  it('builds stacked horizontal bars per namespace in Light & Dark with opaque tooltip showing saved spawns & hit %', () => {
    for (const isDark of [false, true]) {
      const p = getMacPalette(isDark)
      const opt = buildCacheEfficiencyOption(sampleStats, isDark)
      assert.ok(opt)
      assertOptionClean(opt)
      assert.equal(opt.tooltip.backgroundColor, p.tooltipBg)
      assert.equal(opt.yAxis.type, 'category')
      assert.equal(opt.series.length, 4)
      assert.deepEqual(opt.series.map((s) => s.name), ['L1 命中', 'SWR 命中', '请求合并', '未命中'])
      assert.equal(opt.series[0].itemStyle.color, p.emerald)
      assert.equal(opt.series[1].itemStyle.color, p.blue)
      assert.equal(opt.series[2].itemStyle.color, p.indigo)
      assert.equal(opt.series[3].itemStyle.color, p.slate)
      assert.equal(opt.yAxis.data.length, 3)

      const tip = opt.tooltip.formatter([
        { dataIndex: 2, seriesName: 'L1 命中', value: 64, color: p.emerald },
        { dataIndex: 2, seriesName: 'SWR 命中', value: 10, color: p.blue },
      ])
      assert.match(tip, /92\.0%/)
      assert.match(tip, /92/)
      assert.match(tip, /git:status/)
    }
  })

  it('handles top-level aggregate fallback and returns null honestly when empty', () => {
    const agg = buildCacheEfficiencyOption({ hits: 10, staleHits: 2, coalesced: 3, misses: 5 }, false)
    assert.ok(agg)
    assertOptionClean(agg)
    assert.equal(agg.yAxis.data.length, 1)

    assert.equal(buildCacheEfficiencyOption(null, false), null)
    assert.equal(buildCacheEfficiencyOption({}, true), null)
    assert.equal(buildCacheEfficiencyOption({ byNs: { 'git:status': { hits: 0, staleHits: 0, coalesced: 0, misses: 0 } } }, false), null)
  })
})

describe('buildPercentileBandOption', () => {
  const now = 1_760_000_000_000
  const sampleSeries = {
    sloMs: 1500,
    points: [
      { at: now - 240_000, p50Ms: 220, p90Ms: 680, p99Ms: 1240, concurrency: 4 },
      { at: now - 180_000, p50Ms: 310, p90Ms: 840, p99Ms: 1720, concurrency: 7 },
      { at: now - 120_000, p50Ms: 260, p90Ms: 720, p99Ms: 1380, concurrency: 5 },
      { at: now - 60_000, p50Ms: 190, p90Ms: 560, p99Ms: 980, concurrency: 3 },
    ],
  }

  it('builds APM P50 solid line, P90/P99 band area, concurrency bar on secondary yAxis, and SLO markLine', () => {
    for (const isDark of [false, true]) {
      const p = getMacPalette(isDark)
      const opt = buildPercentileBandOption(sampleSeries, isDark)
      assert.ok(opt)
      assertOptionClean(opt)
      assert.equal(opt.tooltip.backgroundColor, p.tooltipBg)
      assert.equal(Array.isArray(opt.yAxis), true)
      assert.equal(opt.yAxis.length, 2)

      const concBar = opt.series.find((s) => s.name === '并发')
      const p50Line = opt.series.find((s) => s.name === 'P50')
      const p90Band = opt.series.find((s) => s.name === '_p90Band')
      const p99Band = opt.series.find((s) => s.name === '_p99Band')
      const p99Line = opt.series.find((s) => s.name === 'P99')

      assert.equal(concBar.type, 'bar')
      assert.equal(concBar.yAxisIndex, 1)
      assert.equal(p50Line.type, 'line')
      assert.equal(p50Line.lineStyle.color, p.blue)
      assert.ok(p90Band.areaStyle.color)
      assert.ok(p99Band.areaStyle.color)
      assert.equal(p99Line.markLine.data[0].yAxis, 1500)

      const breachTip = opt.tooltip.formatter([{ dataIndex: 1 }])
      assert.match(breachTip, /超出阈值/)
      const okTip = opt.tooltip.formatter([{ dataIndex: 0 }])
      assert.match(okTip, /达标/)
    }
  })

  it('clamps inverted percentiles safely and returns null honestly when empty', () => {
    const clamped = buildPercentileBandOption([{ p50Ms: 500, p90Ms: 300, p99Ms: 200, concurrency: 2 }], true)
    assert.ok(clamped)
    assertOptionClean(clamped)
    const p90Band = clamped.series.find((s) => s.name === '_p90Band')
    assert.deepEqual(p90Band.data, [0])

    assert.equal(buildPercentileBandOption(null, false), null)
    assert.equal(buildPercentileBandOption([], true), null)
    assert.equal(buildPercentileBandOption({ points: [{ concurrency: 3 }] }, false), null)
  })
})

describe('buildBulkheadSaturationOption', () => {
  const sampleScheduler = {
    lanes: {
      'git-read': { active: 2, queued: 1, maxConcurrency: 4, maxQueue: 24, completed: 92, rejected: 0, failed: 0, waitP50Ms: 12, waitP99Ms: 65, runP50Ms: 110, runP99Ms: 420 },
      'git-write': { active: 2, queued: 3, maxConcurrency: 2, maxQueue: 16, completed: 18, rejected: 1, failed: 2, waitP50Ms: 40, waitP99Ms: 320, runP50Ms: 260, runP99Ms: 880 },
      'fs-io': { active: 1, queued: 0, maxConcurrency: 6, maxQueue: 32, completed: 145, rejected: 0, failed: 0 },
      probe: { active: 1, queued: 0, maxConcurrency: 3, maxQueue: 16, completed: 40, rejected: 0, failed: 1 },
    },
    openCircuits: [{ key: 'host:gpu-01', lane: 'probe', state: 'open' }],
  }

  it('builds 4 bulkhead lanes with capacity bullet track and circuit state colors in Light & Dark', () => {
    for (const isDark of [false, true]) {
      const p = getMacPalette(isDark)
      const opt = buildBulkheadSaturationOption(sampleScheduler, isDark)
      assert.ok(opt)
      assertOptionClean(opt)
      assert.equal(opt.tooltip.backgroundColor, p.tooltipBg)
      assert.deepEqual(opt.yAxis.data, ['probe', 'fs-io', 'git-write', 'git-read'])
      assert.equal(opt.series[0].name, '总容量')
      assert.equal(opt.series[0].barGap, '-100%')

      const activeSeries = opt.series[1]
      const probeBar = activeSeries.data.find((d) => d.lane === 'probe')
      const fsBar = activeSeries.data.find((d) => d.lane === 'fs-io')
      assert.equal(probeBar.circuitState, 'open')
      assert.equal(probeBar.itemStyle.color, p.coral)
      assert.equal(fsBar.circuitState, 'closed')
      assert.equal(fsBar.itemStyle.color, p.emerald)

      const probeTip = opt.tooltip.formatter([{ dataIndex: 0 }])
      assert.match(probeTip, /熔断 OPEN/)
    }
  })

  it('returns null honestly when schedulerStats is empty', () => {
    assert.equal(buildBulkheadSaturationOption(null, false), null)
    assert.equal(buildBulkheadSaturationOption({}, true), null)
    assert.equal(buildBulkheadSaturationOption({ lanes: {} }, false), null)
  })
})

describe('buildCostWaterfallOption', () => {
  const sampleCost = {
    provider: 'claude',
    grossInputTokens: 1_000_000,
    cacheReadTokens: 800_000,
    outputTokens: 100_000,
  }

  it('builds FinOps Gross -> -Cache Savings (emerald drop) -> +Output -> =Net waterfall with dual Token & USD tooltip', () => {
    for (const isDark of [false, true]) {
      const p = getMacPalette(isDark)
      const opt = buildCostWaterfallOption(sampleCost, isDark)
      assert.ok(opt)
      assertOptionClean(opt)
      assert.equal(opt.tooltip.backgroundColor, p.tooltipBg)
      assert.deepEqual(opt.xAxis.data, ['原始输入', '缓存减免', '输出生成', '净有效成本'])

      // Claude ref pricing: input $3/1M -> $3.00, cache savings 0.8M * $2.70 = $2.16, output 0.1M * $15 = $1.50, net = $2.34
      const baseOffsets = opt.series[0].data
      const grossBar = opt.series[1].data[0]
      const saveBar = opt.series[2].data[1]
      const outputBar = opt.series[1].data[2]
      const netBar = opt.series[1].data[3]

      assert.equal(grossBar.value, 3)
      assert.equal(saveBar.value, 2.16)
      assert.equal(saveBar.itemStyle.color, p.emerald)
      assert.equal(outputBar.value, 1.5)
      assert.equal(netBar.value, 2.34)
      assert.equal(baseOffsets[1], 0.84)
      assert.equal(baseOffsets[2], 0.84)

      const saveTip = opt.tooltip.formatter([{ dataIndex: 1 }])
      assert.match(saveTip, /-\$2\.16/)
      assert.match(saveTip, /800,000/)
      assert.match(saveTip, /估算/)
    }
  })

  it('returns null honestly when token and USD totals are zero', () => {
    assert.equal(buildCostWaterfallOption(null, false), null)
    assert.equal(buildCostWaterfallOption({ grossInputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, true), null)
  })
})

describe('buildProviderBenchmarkOption', () => {
  const sampleProviders = [
    { provider: 'claude', decodeTokPerSec: 68.5, cacheHitPercent: 86.4, avgTurnLatencyMs: 2400, toolSuccessPercent: 97.5, samples: 18 },
    { provider: 'codex', decodeTokPerSec: 94.2, cacheHitRate: 0.78, avgTurnLatencyMs: 1650, samples: 24 },
    { provider: 'gemini', decodeTokPerSec: 112.0, cacheHitPercent: 72.0, avgTurnLatencyMs: 1300, samples: 9 },
    { provider: 'opencode', decodeTokPerSec: 54.0, cacheHitPercent: 61.5, avgTurnLatencyMs: 2900, samples: 6 },
    { provider: 'pi', decodeTokPerSec: 48.0, cacheHitPercent: 52.0, avgTurnLatencyMs: 3100, samples: 4 },
    { provider: 'dsh', decodeTokPerSec: 88.0, cacheHitPercent: 81.0, avgTurnLatencyMs: 1850, samples: 15 },
  ]

  it('compares decode tok/s, cache hit %, and avg turn latency across all 6 engines in Light & Dark', () => {
    for (const isDark of [false, true]) {
      const p = getMacPalette(isDark)
      const opt = buildProviderBenchmarkOption(sampleProviders, isDark)
      assert.ok(opt)
      assertOptionClean(opt)
      assert.equal(opt.tooltip.backgroundColor, p.tooltipBg)
      assert.deepEqual(opt.xAxis.data, ['Claude', 'Codex', 'Gemini', 'OpenCode', 'Pi', 'DSH'])
      assert.equal(opt.series.length, 3)
      assert.equal(opt.series[0].type, 'bar')
      assert.equal(opt.series[1].type, 'bar')
      assert.equal(opt.series[1].data[1].value, 78) // normalized from 0.78 -> 78%
      assert.equal(opt.series[2].type, 'line')

      const tip = opt.tooltip.formatter([{ dataIndex: 0 }])
      assert.match(tip, /68\.5 tok\/s/)
      assert.match(tip, /86\.4%/)
      assert.match(tip, /2\.4s/)
      assert.match(tip, /97\.5%/)
    }
  })

  it('returns null honestly when empty', () => {
    assert.equal(buildProviderBenchmarkOption(null, false), null)
    assert.equal(buildProviderBenchmarkOption([], true), null)
    assert.equal(buildProviderBenchmarkOption([{ provider: 'claude', decodeTokPerSec: 0, cacheHitPercent: 0, avgTurnLatencyMs: 0 }], false), null)
  })
})

describe('buildCodeChurnOption', () => {
  const sampleChurn = [
    { paneId: 'w1:p1', worktree: 'feat/v13-charts', additions: 640, deletions: 180, filesChanged: 6 },
    { paneId: 'w1:p2', worktree: 'fix/cache-hub', additions: 210, deletions: -320, filesChanged: 4 },
  ]

  it('builds diverging +Additions (emerald up) vs -Deletions (coral down) + files-changed overlay line', () => {
    for (const isDark of [false, true]) {
      const p = getMacPalette(isDark)
      const opt = buildCodeChurnOption(sampleChurn, isDark)
      assert.ok(opt)
      assertOptionClean(opt)
      assert.equal(opt.tooltip.backgroundColor, p.tooltipBg)
      assert.equal(opt.series.length, 3)

      const addSeries = opt.series[0]
      const delSeries = opt.series[1]
      const filesSeries = opt.series[2]

      assert.equal(addSeries.itemStyle.color, p.emerald)
      assert.equal(delSeries.itemStyle.color, p.coral)
      assert.equal(filesSeries.type, 'line')
      assert.equal(filesSeries.yAxisIndex, 1)
      assert.ok(addSeries.data.every((d) => d.value >= 0))
      assert.ok(delSeries.data.every((d) => d.value <= 0))
      assert.equal(addSeries.data[0].paneId, 'w1:p1')

      const tip = opt.tooltip.formatter([{ dataIndex: 0 }])
      assert.match(tip, /\+640/)
      assert.match(tip, /-180/)
      assert.match(tip, /6 个/)
    }
  })

  it('returns null honestly when no churn records exist', () => {
    assert.equal(buildCodeChurnOption(null, false), null)
    assert.equal(buildCodeChurnOption([], true), null)
    assert.equal(buildCodeChurnOption([{ label: 'clean', additions: 0, deletions: 0, filesChanged: 0 }], false), null)
  })
})

describe('buildReliabilityFunnelOption', () => {
  const sampleFunnel = {
    dispatched: 50,
    toolCalls: 45,
    approvals: 20,
    completed: 42,
    errors: 5,
    interrupted: 3,
    avgApprovalWaitMs: 12_400,
  }

  it('builds ordered task lifecycle funnel with conversion % and approval MTTR in tooltip', () => {
    for (const isDark of [false, true]) {
      const p = getMacPalette(isDark)
      const opt = buildReliabilityFunnelOption(sampleFunnel, isDark)
      assert.ok(opt)
      assertOptionClean(opt)
      assert.equal(opt.tooltip.backgroundColor, p.tooltipBg)
      assert.equal(opt.series[0].type, 'funnel')
      assert.equal(opt.series[0].sort, 'none')
      assert.equal(opt.series[0].data.length, 5)
      assert.deepEqual(opt.series[0].data.map((d) => d.key), ['dispatched', 'toolCalls', 'approvals', 'completed', 'failed'])
      assert.equal(opt.series[0].data[3].overallPct, 84)
      assert.equal(opt.series[0].data[4].value, 8)

      const apprTip = opt.tooltip.formatter({ data: opt.series[0].data[2] })
      assert.match(apprTip, /12\.4s/)
      const failTip = opt.tooltip.formatter({ data: opt.series[0].data[4] })
      assert.match(failTip, /错误 5/)
      assert.match(failTip, /中断 3/)
    }
  })

  it('returns null honestly when all funnel counts are zero', () => {
    assert.equal(buildReliabilityFunnelOption(null, false), null)
    assert.equal(buildReliabilityFunnelOption({ dispatched: 0, toolCalls: 0, approvals: 0, completed: 0 }, true), null)
  })
})

describe('normalizeTraceWaterfall', () => {
  it('normalizes all 7 OpenTelemetry span kinds, computes offsets/widths/percentages, and identifies bottleneck', () => {
    const t0 = 1_760_000_000_000
    const rawSpans = [
      { id: 's1', paneId: 'w1:p1', turn: 1, kind: 'llm', name: 'Claude 推理', startMs: t0, endMs: t0 + 1800, tokens: 4200 },
      { id: 's2', paneId: 'w1:p1', turn: 1, kind: 'read', name: 'read_file chart-options.js', startMs: t0 + 1800, endMs: t0 + 2100 },
      { id: 's3', paneId: 'w1:p1', turn: 1, kind: 'edit', name: 'edit_file echarts-suite.jsx', startMs: t0 + 2100, endMs: t0 + 2700 },
      { id: 's4', paneId: 'w1:p1', turn: 1, kind: 'bash', name: 'node --test', startMs: t0 + 2700, endMs: t0 + 5200 },
      { id: 's5', paneId: 'w1:p1', turn: 1, kind: 'mcp', name: 'mcp:docs-search', startMs: t0 + 5200, endMs: t0 + 5900 },
      { id: 's6', paneId: 'w1:p1', turn: 1, kind: 'approval', name: '等待人工放行', startMs: t0 + 5900, endMs: t0 + 9900 },
      { id: 's7', paneId: 'w1:p1', turn: 1, kind: 'idle', name: '队列空闲', startMs: t0 + 9900, endMs: t0 + 10_000 },
    ]

    const res = normalizeTraceWaterfall(rawSpans)
    assertOptionClean(res)
    assert.equal(res.empty, false)
    assert.equal(res.spanCount, 7)
    assert.equal(res.totalDurationMs, 10_000)
    assert.equal(res.approvalCount, 1)
    assert.equal(res.bottleneckSpan.id, 's6')
    assert.equal(res.bottleneckSpan.kind, 'approval')
    assert.equal(res.ticks.length, 5)
    assert.equal(res.ticks[0].label, '0ms')
    assert.equal(res.ticks[4].label, '10.0s')

    for (const k of Object.keys(TRACE_SPAN_KINDS)) {
      assert.equal(res.byKind[k].count, 1, `expected 1 span of kind ${k}`)
      assert.ok(res.byKind[k].durationMs > 0)
    }

    const totalPct = Object.values(res.byKind).reduce((acc, v) => acc + v.percent, 0)
    assert.ok(Math.abs(totalPct - 100) <= 0.5, `byKind percents should sum to ~100% (got ${totalPct})`)
    assert.equal(res.spans[0].offsetPct, 0)
    assert.equal(res.spans[0].widthPct, 18)
  })

  it('supports duration-only sequential spans, nested turns, aliases, and honest empty fallback', () => {
    const nested = normalizeTraceWaterfall({
      paneId: 'w2:p3',
      paneLabel: 'Codex Worker',
      turns: [
        {
          turn: 2,
          spans: [
            { type: 'reasoning', label: 'Think', durationMs: 400 },
            { tool: 'grep', label: 'Search', durationMs: 100 },
            { type: 'command', label: 'Run Tests', durationMs: 500, status: 'error' },
          ],
        },
      ],
    })
    assertOptionClean(nested)
    assert.equal(nested.empty, false)
    assert.equal(nested.totalDurationMs, 1000)
    assert.equal(nested.errorCount, 1)
    assert.deepEqual(nested.spans.map((s) => s.kind), ['llm', 'read', 'bash'])
    assert.deepEqual(nested.spans.map((s) => s.offsetMs), [0, 400, 500])
    assert.equal(nested.spans[0].paneId, 'w2:p3')

    const empty = normalizeTraceWaterfall([])
    assert.equal(empty.empty, true)
    assert.equal(empty.spanCount, 0)
    assert.deepEqual(empty.spans, [])
    assert.equal(normalizeTraceWaterfall(null).empty, true)
  })
})
