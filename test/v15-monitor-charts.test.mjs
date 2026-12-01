import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  MAC_PALETTE,
  TRACE_SPAN_KINDS,
  buildActivityAreaOption,
  buildAgentRadarOption,
  buildCacheEfficiencyOption,
  buildCodeChurnOption,
  buildContextScatterOption,
  buildCostWaterfallOption,
  buildLatencyHistogramOption,
  buildReliabilityFunnelOption,
  buildTokenCacheBarOption,
  buildTokenSankeyOption,
  buildToolTreemapOption,
  getMacPalette,
} from '../src/fleet/chart-options.js'

const FORBIDDEN_VIOLET_RE = /#(?:AF52DE|BF5AF2|5856D6|5E5CE6|8B5CF6|6366F1|A855F7|C084FC)\b/i

function collectStrings(value, out = [], seen = new Set()) {
  if (typeof value === 'string') {
    out.push(value)
    return out
  }
  if (!value || typeof value !== 'object') return out
  if (seen.has(value)) return out
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, seen)
    return out
  }
  for (const v of Object.values(value)) collectStrings(v, out, seen)
  return out
}

function assertNoVioletHex(option, label) {
  assert.ok(option, `${label} must return a non-null option`)
  const strings = collectStrings(option)
  for (const s of strings) {
    assert.equal(
      FORBIDDEN_VIOLET_RE.test(s),
      false,
      `${label} must not emit violet/indigo hex color: ${s}`,
    )
  }
}

describe('V15 Anti-Violet Linear/Datadog Chart Palette', () => {
  it('exposes restrained signalSeries while preserving backward-compatible MAC_PALETTE keys', () => {
    assert.equal(MAC_PALETTE.light.indigo, '#5856D6')
    assert.equal(MAC_PALETTE.light.violet, '#AF52DE')
    assert.equal(MAC_PALETTE.dark.indigo, '#5E5CE6')
    assert.equal(MAC_PALETTE.dark.violet, '#BF5AF2')

    assert.deepEqual(MAC_PALETTE.light.signalSeries, [
      '#007AFF', '#0891B2', '#475569', '#16A34A', '#D97706', '#DC2626', '#64748B',
    ])
    assert.deepEqual(MAC_PALETTE.dark.signalSeries, [
      '#0A84FF', '#38BDF8', '#94A3B8', '#30D158', '#FF9F0A', '#FF453A', '#64748B',
    ])

    for (const hex of [...MAC_PALETTE.light.signalSeries, ...MAC_PALETTE.dark.signalSeries]) {
      assert.equal(FORBIDDEN_VIOLET_RE.test(hex), false, `signalSeries color must not be violet/indigo: ${hex}`)
    }
  })

  it('emits zero violet/indigo hexes across all Monitor chart builders in Light & Dark', () => {
    const now = Date.UTC(2026, 11, 1, 8, 0, 0)
    const builders = [
      ['buildReliabilityFunnelOption(stages)', (d) => buildReliabilityFunnelOption({
        stages: [
          { key: 'total', name: '总任务', count: 40, tone: 'blue' },
          { key: 'active', name: '活跃执行', count: 32, tone: 'indigo' },
          { key: 'checked', name: '通过检查', count: 28, tone: 'steel' },
          { key: 'completed', name: '完成', count: 24, tone: 'emerald' },
        ],
      }, d)],
      ['buildReliabilityFunnelOption(flat)', (d) => buildReliabilityFunnelOption({
        dispatched: 40, toolCalls: 30, approvals: 6, completed: 24, errors: 2, interrupted: 1,
      }, d)],
      ['buildCodeChurnOption', (d) => buildCodeChurnOption([
        { paneId: 'p1', worktree: 'feat/v15', additions: 180, deletions: 64, filesChanged: 5 },
      ], d)],
      ['buildCacheEfficiencyOption', (d) => buildCacheEfficiencyOption({
        byNs: { 'git:status': { hits: 64, staleHits: 12, coalesced: 18, misses: 6 } },
      }, d)],
      ['buildCostWaterfallOption', (d) => buildCostWaterfallOption({
        grossInputTokens: 600_000, cacheReadTokens: 480_000, outputTokens: 60_000,
      }, d)],
      ['buildTokenSankeyOption', (d) => buildTokenSankeyOption({
        hosts: ['local'],
        agents: ['agy', 'claude', 'opencode', 'bot'],
        links: [
          { from: 'host:local', to: 'agent:agy', value: 12000 },
          { from: 'host:local', to: 'agent:opencode', value: 8000 },
          { from: 'agent:agy', to: 'bucket:output', value: 4000 },
          { from: 'agent:opencode', to: 'bucket:cacheRead', value: 6000 },
        ],
      }, d)],
      ['buildAgentRadarOption', (d) => buildAgentRadarOption({
        baseline: [60, 70, 80, 75, 85],
        agents: [{ paneId: 'p1', label: 'Worker 1', values: [80, 90, 72, 88, 92] }],
      }, 'p1', d)],
      ['buildToolTreemapOption', (d) => buildToolTreemapOption({
        read: 40, edit: 25, bash: 15, search: 12, mcp: 8, other: 4,
      }, d)],
      ['buildTokenCacheBarOption', (d) => buildTokenCacheBarOption([
        { paneId: 'p1', label: 'Worker 1', cacheReadTokens: 8000, uncachedInputTokens: 2000, outputTokens: 1500 },
      ], d)],
      ['buildLatencyHistogramOption', (d) => buildLatencyHistogramOption({
        p50Ms: 320, p90Ms: 850, p99Ms: 1400,
        buckets: [{ label: '<500ms', minMs: 0, maxMs: 500, count: 10 }, { label: '0.5-1s', minMs: 500, maxMs: 1000, count: 5 }],
      }, d)],
      ['buildActivityAreaOption', (d) => buildActivityAreaOption([
        { at: now - 60_000, working: 4, blocked: 1, done: 3 },
        { at: now, working: 6, blocked: 0, done: 5 },
      ], d)],
      ['buildContextScatterOption', (d) => buildContextScatterOption([
        { paneId: 'p1', label: 'Worker 1', turns: 8, contextPercent: 54, totalTokens: 60_000, cacheHitPercent: null },
      ], d)],
    ]

    for (const [name, fn] of builders) {
      for (const isDark of [false, true]) {
        assertNoVioletHex(fn(isDark), `${name}(${isDark ? 'dark' : 'light'})`)
      }
    }

    assert.equal(TRACE_SPAN_KINDS.llm.tone, 'blue')
    assert.equal(TRACE_SPAN_KINDS.mcp.tone, 'cyan')
    for (const isDark of [false, true]) {
      const p = getMacPalette(isDark)
      const cacheOpt = buildCacheEfficiencyOption({ hits: 20, staleHits: 4, coalesced: 8, misses: 2 }, isDark)
      assert.equal(cacheOpt.series[2].itemStyle.color, p.teal)
      const churnOpt = buildCodeChurnOption([{ paneId: 'p1', additions: 50, deletions: 10, filesChanged: 3 }], isDark)
      assert.equal(churnOpt.series[2].lineStyle.color, p.blue)
    }
  })

  it('de-violets charts.jsx and flattens MachineLoadChart rows', () => {
    const chartsSrc = fs.readFileSync(new URL('../src/fleet/charts.jsx', import.meta.url), 'utf8')
    assert.equal(FORBIDDEN_VIOLET_RE.test(chartsSrc), false, 'charts.jsx must contain zero violet/indigo hexes')
    assert.match(chartsSrc, /llm:\s*'var\(--fleet-c-blue/)
    assert.match(chartsSrc, /mcp:\s*'var\(--fleet-c-teal/)
    assert.match(chartsSrc, /borderBottom:\s*'1px solid var\(--fl-edge/)
  })
})

describe('V15 Monitor De-Nesting & Plain Engineering Copy', () => {
  const monitorSrc = fs.readFileSync(new URL('../src/fleet/monitor-view.jsx', import.meta.url), 'utf8')
  const monitorCss = fs.readFileSync(new URL('../src/ui/styles/10-monitor.css', import.meta.url), 'utf8')

  it('uses plain engineering copy and removes indigo/violet IconTile tones', () => {
    for (const expected of [
      '监控概览',
      '活跃项目',
      '任务执行漏斗',
      '代码变更统计',
      '缓存命中与合并',
      '并发通道与熔断',
    ]) {
      assert.ok(monitorSrc.includes(expected), `monitor-view.jsx must use plain copy: ${expected}`)
    }

    for (const banned of [
      '舰队监控指挥舱',
      '活跃项目态势矩阵',
      '任务生命周期与审批流转漏斗',
      'Worktree 代码增删变动',
      '多级缓存命中与请求合并',
      '并发舱壁饱和度与熔断保护',
    ]) {
      assert.equal(monitorSrc.includes(banned), false, `monitor-view.jsx must not contain old slop copy: ${banned}`)
    }

    assert.equal(/tone=["'](?:indigo|violet)["']/.test(monitorSrc), false, 'monitor-view.jsx must not pass indigo/violet IconTile tones')
    assert.equal(/tone:\s*'(?:indigo|violet)'/.test(monitorSrc), false, 'monitor-view.jsx must not use indigo/violet tone configs')
  })

  it('flattens ProjectHealthMatrix, RuntimeDiagnosticsStrip, and eliminates duplicate overview KPI wall within CSS budget', () => {
    assert.ok(Buffer.byteLength(monitorCss) <= 6200, `10-monitor.css (${Buffer.byteLength(monitorCss)} B) must stay <= 6,200 B`)
    assert.equal(monitorCss.includes('backdrop-filter'), false)
    assert.equal(monitorCss.includes('--dsw-'), false)
    assert.match(monitorCss, /\[data-monitor-perspective=overview\]\s+\.dsh-fleet-telemetry-strip\{display:none\}/)
    assert.match(monitorCss, /\.dsh-fleet-proj-tile/)
    assert.match(monitorCss, /\.dsh-fl-diag-s/)
    assert.match(monitorCss, /\.dsh-fleet-proj-bar\{height:2px\}/)
    assert.match(monitorCss, /\.dsh-fleet-proj-kind-chip\{[^}]*border:0/)
  })
})
