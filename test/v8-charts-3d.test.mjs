import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAC_PALETTE,
  build3DFleetGraphData,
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
  hexToRgba,
  parseTableNumericValue,
} from '../src/fleet/chart-options.js'

/** Recursively assert zero `NaN` or non-finite numbers anywhere inside an ECharts option or 3D layout object. */
function assertNoNaN(value, path = 'root', seen = new Set()) {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `non-finite number at ${path}: ${value}`)
    return
  }
  if (typeof value === 'string') {
    assert.equal(value.includes('NaN'), false, `string contains "NaN" at ${path}: ${value}`)
    return
  }
  if (!value || typeof value !== 'object') return
  if (seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertNoNaN(item, `${path}[${idx}]`, seen))
    return
  }
  for (const [k, v] of Object.entries(value)) {
    assertNoNaN(v, `${path}.${k}`, seen)
  }
}

describe('MAC_PALETTE & color helpers', () => {
  it('provides curated macOS Sequoia Light & Quartz Dark jewel palettes', () => {
    assert.equal(MAC_PALETTE.light.blue, '#007AFF')
    assert.equal(MAC_PALETTE.dark.blue, '#0A84FF')
    assert.equal(MAC_PALETTE.light.indigo, '#5856D6')
    assert.equal(MAC_PALETTE.dark.indigo, '#5E5CE6')
    assert.equal(MAC_PALETTE.light.emerald, '#34C759')
    assert.equal(MAC_PALETTE.dark.emerald, '#30D158')
    assert.equal(MAC_PALETTE.light.amber, '#FF9500')
    assert.equal(MAC_PALETTE.dark.amber, '#FF9F0A')
    assert.equal(MAC_PALETTE.light.coral, '#FF3B30')
    assert.equal(MAC_PALETTE.dark.coral, '#FF453A')
    assert.equal(MAC_PALETTE.light.violet, '#AF52DE')
    assert.equal(MAC_PALETTE.dark.violet, '#BF5AF2')
    assert.equal(getMacPalette(false), MAC_PALETTE.light)
    assert.equal(getMacPalette(true), MAC_PALETTE.dark)
    assert.equal(hexToRgba('#007AFF', 0.5), 'rgba(0, 122, 255, 0.5)')
    assert.equal(hexToRgba('#0AF', 0.25), 'rgba(0, 170, 255, 0.25)')
  })
})

describe('buildSparklineOption & buildActivityAreaOption', () => {
  it('builds valid smooth sparkline options for live, single-point, and empty series in Light & Dark', () => {
    for (const isDark of [false, true]) {
      const live = buildSparklineOption([2, 4, 3, 6, 8], 'emerald', isDark)
      assertNoNaN(live)
      assert.equal(live.series[0].type, 'line')
      assert.equal(live.series[0].smooth > 0, true)
      assert.equal(live.series[0].data.length, 5)
      assert.equal(live.series[0].areaStyle.color.type, 'linear')

      const fromObjects = buildSparklineOption([{ active: 1 }, { working: 3 }], 'blue', isDark)
      assertNoNaN(fromObjects)
      assert.deepEqual(fromObjects.series[0].data, [1, 3])

      const empty = buildSparklineOption([], 'violet', isDark)
      assertNoNaN(empty)
      assert.equal(empty.series[0].data.length, 2)
    }
  })

  it('builds 60m stacked gradient area options with working/blocked/done series and zero NaN', () => {
    const now = 1_760_000_000_000
    const series = Array.from({ length: 12 }, (_, i) => ({
      at: now - (11 - i) * 300_000,
      working: (i % 4) + 1,
      blocked: i % 3 === 0 ? 1 : 0,
      done: Math.floor(i / 4),
    }))
    for (const isDark of [false, true]) {
      const opt = buildActivityAreaOption(series, isDark)
      assertNoNaN(opt)
      assert.equal(opt.series.length, 3)
      assert.deepEqual(opt.series.map((s) => s.name), ['已完成', '运行中', '待审批'])
      assert.equal(opt.xAxis.data[opt.xAxis.data.length - 1], '现在')
      assert.ok(opt.tooltip.formatter([{ axisValueLabel: '现在', seriesName: '运行中', value: 3, color: '#007AFF' }]).includes('运行中'))

      const emptyOpt = buildActivityAreaOption([], isDark)
      assertNoNaN(emptyOpt)
      assert.equal(emptyOpt.series.length, 3)
    }
  })
})

describe('buildStatusDonutOption', () => {
  it('builds rounded donut with borderRadius 6, padAngle 2, and center total readout', () => {
    for (const isDark of [false, true]) {
      const live = buildStatusDonutOption({ working: 4, blocked: 1, done: 3, stalled: 1, idle: 2 }, isDark)
      assertNoNaN(live)
      assert.equal(live.title.text, '11')
      assert.equal(live.title.subtext, '在线 Agent')
      assert.equal(live.series[0].padAngle, 2)
      assert.equal(live.series[0].itemStyle.borderRadius, 6)
      assert.equal(live.series[0].data.length, 5)
      assert.equal(live.series[0].data[0].statusKey, 'working')

      const empty = buildStatusDonutOption({ working: 0, blocked: 0, done: 0, stalled: 0, idle: 0 }, isDark)
      assertNoNaN(empty)
      assert.equal(empty.title.text, '0')
      assert.equal(empty.title.subtext, '暂无在线')
      assert.equal(empty.series[0].data[0].placeholder, true)
    }
  })
})

describe('buildTokenSankeyOption', () => {
  it('builds 3-column gradient sankey with adjacency focus, curveness 0.5, and collision-free padding', () => {
    const flows = {
      hosts: ['local', 'air'],
      agents: ['agy', 'claude', 'codex'],
      tokenBuckets: ['cacheRead', 'uncachedInput', 'output'],
      links: [
        { from: 'local', to: 'agy', value: 420_000, kind: 'host-agent' },
        { from: 'local', to: 'claude', value: 180_000, kind: 'host-agent' },
        { from: 'air', to: 'codex', value: 95_000, kind: 'host-agent' },
        { from: 'agy', to: 'cacheRead', value: 310_000, kind: 'agent-token' },
        { from: 'agy', to: 'uncachedInput', value: 70_000, kind: 'agent-token' },
        { from: 'agy', to: 'output', value: 40_000, kind: 'agent-token' },
        { from: 'claude', to: 'cacheRead', value: 120_000, kind: 'agent-token' },
        { from: 'claude', to: 'output', value: 60_000, kind: 'agent-token' },
        { from: 'codex', to: 'uncachedInput', value: 65_000, kind: 'agent-token' },
        { from: 'codex', to: 'output', value: 30_000, kind: 'agent-token' },
      ],
    }

    for (const isDark of [false, true]) {
      const opt = buildTokenSankeyOption(flows, isDark)
      assertNoNaN(opt)
      assert.equal(opt.series[0].type, 'sankey')
      assert.equal(opt.series[0].lineStyle.curveness, 0.5)
      assert.equal(opt.series[0].lineStyle.color, 'gradient')
      assert.equal(opt.series[0].emphasis.focus, 'adjacency')
      assert.ok(opt.series[0].right >= 96, 'right padding keeps right-side labels inside viewport')
      assert.equal(opt.series[0].links.length, 10)
      // Duplicate-name safety: hosts and agents use distinct internal namespaces
      assert.ok(opt.series[0].data.every((n) => n.name.includes('::')))
    }

    assert.equal(buildTokenSankeyOption(null), null)
    assert.equal(buildTokenSankeyOption({ hosts: [], agents: [], links: [] }), null)
  })
})

describe('buildAgentRadarOption', () => {
  it('spaces 5 Chinese axes safely (radius 60%, axisNameGap >= 14) with dashed baseline + luminous active agent', () => {
    const radarSeries = {
      axes: ['速度', '缓存', '余量', '完成度', '流畅'],
      baseline: [72, 68, 75, 80, 84],
      agents: [
        { paneId: 'w1:p1', label: '重构监控大盘', values: [88, 92, 64, 95, 90] },
        { paneId: 'w1:p2', label: '远程构建检查', values: [60, 45, 82, 70, 66] },
      ],
    }

    for (const isDark of [false, true]) {
      const opt = buildAgentRadarOption(radarSeries, 'w1:p2', isDark)
      assertNoNaN(opt)
      assert.equal(opt.radar.radius, '60%')
      assert.ok(opt.radar.axisNameGap >= 14)
      assert.deepEqual(opt.radar.indicator.map((i) => i.name), ['速度', '缓存', '余量', '完成度', '流畅'])
      assert.equal(opt.series[0].data.length, 2)
      assert.equal(opt.series[0].data[0].name, '舰队基线')
      assert.equal(opt.series[0].data[0].lineStyle.type, 'dashed')
      assert.equal(opt.series[0].data[1].name, '远程构建检查')
      assert.deepEqual(opt.series[0].data[1].value, [60, 45, 82, 70, 66])
      assert.equal(opt.series[0].data[1].areaStyle.color.type, 'linear')
    }

    assert.equal(buildAgentRadarOption(null), null)
  })
})

describe('buildTokenCacheBarOption, buildContextScatterOption, buildToolTreemapOption', () => {
  it('builds horizontal rounded stacked token/cache bars carrying paneId', () => {
    const leaders = [
      { paneId: 'w1:p1', sessionTitle: '核心重构', usage: { cacheReadTokens: 180_000, uncachedInputTokens: 40_000, outputTokens: 22_000, totalTokens: 242_000 } },
      { paneId: 'w1:p2', sessionTitle: '后端校验', usage: { cacheReadTokens: 90_000, uncachedInputTokens: 30_000, outputTokens: 15_000, totalTokens: 135_000 } },
    ]
    for (const isDark of [false, true]) {
      const opt = buildTokenCacheBarOption(leaders, isDark)
      assertNoNaN(opt)
      assert.equal(opt.series.length, 3)
      assert.equal(opt.yAxis.type, 'category')
      assert.equal(opt.series[0].data.length, 2)
      assert.equal(opt.series[0].data[1].paneId, 'w1:p1') // sorted descending then reversed for top-down Y axis
    }
    assert.equal(buildTokenCacheBarOption([]), null)
  })

  it('builds context bubble scatter with 80% dashed warning markLine and scaled symbolSize', () => {
    const matrix = [
      { paneId: 'w1:p1', label: '高水位任务', turns: 18, contextPercent: 86, totalTokens: 520_000, cacheHitPercent: 81 },
      { paneId: 'w1:p2', label: '轻量检查', turns: 4, contextPercent: 22, totalTokens: 32_000, cacheHitPercent: 28 },
    ]
    for (const isDark of [false, true]) {
      const opt = buildContextScatterOption(matrix, isDark)
      assertNoNaN(opt)
      assert.equal(opt.series[0].type, 'scatter')
      assert.equal(opt.series[0].markLine.data[0].yAxis, 80)
      assert.equal(opt.series[0].markLine.lineStyle.type, 'dashed')
      const [hi, lo] = opt.series[0].data
      assert.ok(hi.symbolSize > lo.symbolSize, 'more tokens produces larger bubble')
      assert.equal(hi.paneId, 'w1:p1')
      assert.equal(hi.itemStyle.borderColor, getMacPalette(isDark).coral)
    }
    assert.equal(buildContextScatterOption([]), null)
  })

  it('builds rounded macOS tool treemap and returns null when empty', () => {
    const mix = { totals: { read: 48, edit: 21, bash: 19, search: 11, mcp: 6, other: 2 } }
    for (const isDark of [false, true]) {
      const opt = buildToolTreemapOption(mix, isDark)
      assertNoNaN(opt)
      assert.equal(opt.series[0].type, 'treemap')
      assert.equal(opt.series[0].itemStyle.borderRadius, 8)
      assert.equal(opt.series[0].data.length, 6)
    }
    assert.equal(buildToolTreemapOption({ totals: { read: 0, edit: 0 } }), null)
  })
})

describe('buildLatencyHistogramOption & buildHeatmap24hOption', () => {
  it('builds gradient latency histogram with de-collided P50/P90/P99 markLines', () => {
    const stats = {
      p50Ms: 720,
      p90Ms: 2800,
      p99Ms: 9200,
      sampleCount: 40,
      buckets: [
        { label: '<250ms', minMs: 0, maxMs: 250, count: 4 },
        { label: '250-500ms', minMs: 250, maxMs: 500, count: 8 },
        { label: '0.5-1s', minMs: 500, maxMs: 1000, count: 12 },
        { label: '1-2.5s', minMs: 1000, maxMs: 2500, count: 9 },
        { label: '2.5-5s', minMs: 2500, maxMs: 5000, count: 5 },
        { label: '5-10s', minMs: 5000, maxMs: 10000, count: 2 },
      ],
    }
    for (const isDark of [false, true]) {
      const opt = buildLatencyHistogramOption(stats, isDark)
      assertNoNaN(opt)
      assert.equal(opt.series[0].type, 'bar')
      assert.equal(opt.series[0].markLine.data.length, 3)

      // When P50 and P90 land in the exact same bucket, they combine cleanly into one markLine label
      const sameBucket = buildLatencyHistogramOption({ ...stats, p50Ms: 650, p90Ms: 850, p99Ms: 900 }, isDark)
      assertNoNaN(sameBucket)
      assert.equal(sameBucket.series[0].markLine.data.length, 1)
      assert.equal(sameBucket.series[0].markLine.data[0].label.formatter, 'P50·P90·P99')
    }
    assert.equal(buildLatencyHistogramOption({ buckets: [{ label: '<1s', count: 0 }] }), null)
  })

  it('builds 24x3 auto-scaled heatmap with clean light & dark empty cells', () => {
    const heatmap24h = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      label: `${String(hour).padStart(2, '0')}:00`,
      activeSamples: hour === 14 ? 8 : 0,
      events: hour === 14 ? 12 : hour === 15 ? 3 : 0,
      tokens: hour === 14 ? 420_000 : 0,
    }))
    for (const isDark of [false, true]) {
      const opt = buildHeatmap24hOption(heatmap24h, isDark)
      assertNoNaN(opt)
      assert.equal(opt.series[0].type, 'heatmap')
      assert.equal(opt.series[0].data.length, 72)
      assert.equal(opt.visualMap.pieces[0].value, 0)
      assert.equal(opt.visualMap.pieces[0].color, getMacPalette(isDark).emptyCell)
    }
    assertNoNaN(buildHeatmap24hOption([], true))
  })
})

describe('buildInlineTableChartOption & buildMermaidXyOrPieOption (Chat Inline ECharts)', () => {
  it('parses formatted table numbers and builds bar, line, and pie options cleanly', () => {
    assert.equal(parseTableNumericValue('95.5%'), 95.5)
    assert.equal(parseTableNumericValue('12.5K'), 12_500)
    assert.equal(parseTableNumericValue('1,280'), 1280)
    assert.equal(parseTableNumericValue('**42ms**'), 42)
    assert.equal(parseTableNumericValue('—'), null)

    const table = {
      headers: ['模型', '缓存命中率', '吞吐量'],
      rows: [
        ['GPT-6.2-Sol', '88%', '1.2K'],
        ['Gemini 4 Neon', '92%', '1.6K'],
        ['Claude 4', '76%', '980'],
      ],
    }

    for (const isDark of [false, true]) {
      const bar = buildInlineTableChartOption({ ...table, chartType: 'bar', isDark })
      assertNoNaN(bar)
      assert.equal(bar.series.length, 2)
      assert.equal(bar.series[0].type, 'bar')
      assert.deepEqual(bar.series[0].data, [88, 92, 76])
      assert.deepEqual(bar.series[1].data, [1200, 1600, 980])

      const line = buildInlineTableChartOption({ ...table, chartType: 'line', isDark })
      assertNoNaN(line)
      assert.equal(line.series[0].type, 'line')

      const pie = buildInlineTableChartOption({ ...table, chartType: 'pie', isDark })
      assertNoNaN(pie)
      assert.equal(pie.series[0].type, 'pie')
      assert.equal(pie.series[0].data.length, 3)
    }

    // Pure text table returns null
    assert.equal(
      buildInlineTableChartOption({
        headers: ['模块', '负责人'],
        rows: [['前端', 'A'], ['后端', 'B']],
      }),
      null,
    )
  })

  it('builds ECharts options for Mermaid xychart-beta and pie specs', () => {
    const xySpec = {
      type: 'xychart',
      title: '周吞吐统计',
      xAxis: ['Mon', 'Tue', 'Wed', 'Thu'],
      yAxis: { title: 'K Tokens', min: 0 },
      series: [
        { type: 'bar', name: '输入', data: [120, 180, 160, 240] },
        { type: 'line', name: '输出', data: [42, 65, 58, 92] },
      ],
    }
    const pieSpec = {
      type: 'pie',
      title: '工具占比',
      slices: [
        { name: 'Read', value: 45 },
        { name: 'Edit', value: 30 },
        { name: 'Bash', value: 25 },
      ],
    }

    for (const isDark of [false, true]) {
      const xyOpt = buildMermaidXyOrPieOption(xySpec, isDark)
      assertNoNaN(xyOpt)
      assert.equal(xyOpt.title.text, '周吞吐统计')
      assert.equal(xyOpt.series.length, 2)
      assert.equal(xyOpt.series[0].type, 'bar')
      assert.equal(xyOpt.series[1].type, 'line')

      const pieOpt = buildMermaidXyOrPieOption(pieSpec, isDark)
      assertNoNaN(pieOpt)
      assert.equal(pieOpt.series[0].type, 'pie')
      assert.equal(pieOpt.series[0].data.length, 3)
    }

    assert.equal(buildMermaidXyOrPieOption({ type: 'flowchart' }), null)
    assert.equal(buildMermaidXyOrPieOption(null), null)
  })
})

describe('build3DFleetGraphData (3D Orbital Layout)', () => {
  const now = 1_760_000_000_000
  const samplePanes = [
    {
      id: 'w1:p1',
      workspaceId: 'ws-core',
      workspaceLabel: 'dsh-fleet',
      sessionTitle: '构建 3D 星图',
      status: 'working',
      agent: { kind: 'agy', name: 'v8-echarts-three' },
      swarm: { title: 'V8 Launch', state: 'running' },
      metrics: { usage: { totalTokens: 480_000 } },
    },
    {
      id: 'w1:p2',
      workspaceId: 'ws-core',
      workspaceLabel: 'dsh-fleet',
      sessionTitle: '审批阻塞任务',
      status: 'blocked',
      agent: { kind: 'claude', name: 'reviewer' },
      swarm: { title: 'V8 Launch', state: 'running' },
      metrics: { usage: { totalTokens: 120_000 } },
    },
    {
      id: 'w1:shell1',
      workspaceId: 'ws-core',
      workspaceLabel: 'dsh-fleet',
      title: 'zsh',
      status: 'idle',
      agent: null,
    },
    {
      id: 'm:air:w2:p1',
      machine: 'air',
      isRemote: true,
      workspaceId: 'ws-gpu',
      workspaceLabel: 'ml-bench',
      sessionTitle: '远端基准测试',
      status: 'done',
      agent: { kind: 'codex', name: 'gpu-runner' },
      metrics: { usage: { totalTokens: 860_000 } },
    },
  ]

  it('computes deterministic finite 3D orbital coordinates for hosts, workspaces, nodes, and swarm links', () => {
    const a = build3DFleetGraphData({ panes: samplePanes, now })
    const b = build3DFleetGraphData({ panes: samplePanes, now })
    assertNoNaN(a)
    assert.deepEqual(a.hosts, b.hosts)
    assert.deepEqual(a.workspaces, b.workspaces)
    assert.deepEqual(a.edges, b.edges)
    assert.deepEqual(
      a.nodes.map((n) => [n.paneId, n.x, n.y, n.z, n.radius]),
      b.nodes.map((n) => [n.paneId, n.x, n.y, n.z, n.radius]),
    )

    // Local + remote host rings
    assert.equal(a.hosts.length, 2)
    assert.equal(a.hosts[0].key, 'local')
    assert.equal(a.hosts[1].key, 'air')
    assert.ok(a.hosts[1].radius > a.hosts[0].radius, 'remote host orbits outside local ring')

    // Token-scaled orb sizes
    const airNode = a.nodes.find((n) => n.paneId === 'm:air:w2:p1')
    const shellNode = a.nodes.find((n) => n.paneId === 'w1:shell1')
    assert.ok(airNode.radius > shellNode.radius, 'higher token node renders larger 3D orb')

    // Idle shell MUST be calm slate ('shell'), NEVER coral/red!
    assert.equal(shellNode.status, 'shell')
    assert.equal(shellNode.isShell, true)
    assert.equal(shellNode.colorLight, MAC_PALETTE.light.slate)
    assert.equal(shellNode.colorDark, MAC_PALETTE.dark.slate)
    assert.notEqual(shellNode.colorLight, MAC_PALETTE.light.coral)

    // Status colors & pulse flags
    const workingNode = a.nodes.find((n) => n.paneId === 'w1:p1')
    const blockedNode = a.nodes.find((n) => n.paneId === 'w1:p2')
    assert.equal(workingNode.colorDark, MAC_PALETTE.dark.blue)
    assert.equal(workingNode.pulse, true)
    assert.equal(blockedNode.colorDark, MAC_PALETTE.dark.amber)
    assert.equal(blockedNode.pulse, true)
    assert.equal(airNode.colorDark, MAC_PALETTE.dark.emerald)

    // Swarm link connects co-swarming agents
    const swarmEdges = a.edges.filter((e) => e.kind === 'swarm')
    assert.equal(swarmEdges.length, 1)
  })

  it('supports activeMachine filtering cleanly and handles empty input', () => {
    const onlyAir = build3DFleetGraphData({ panes: samplePanes, now, activeMachine: 'air' })
    assertNoNaN(onlyAir)
    assert.equal(onlyAir.hosts.length, 1)
    assert.equal(onlyAir.hosts[0].key, 'air')
    assert.equal(onlyAir.nodes.length, 1)
    assert.equal(onlyAir.nodes[0].paneId, 'm:air:w2:p1')

    const empty = build3DFleetGraphData({})
    assertNoNaN(empty)
    assert.equal(empty.nodes.length, 0)
    assert.equal(empty.stats.nodeCount, 0)
  })
})
