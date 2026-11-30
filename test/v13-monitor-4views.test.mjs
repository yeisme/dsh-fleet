import { before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'

const MONITOR_PATH = join(ROOT, 'src/fleet/monitor-view.jsx')
const SYNC_PATH = join(ROOT, 'src/features/connections/sections/workspace-sync/index.jsx')
const MONITOR_CSS_PATH = join(ROOT, 'src/ui/styles/10-monitor.css')
const STYLES_DIR = join(ROOT, 'src/ui/styles')

const EMOJI_RE = /[\u{1F000}-\u{1FAFF}]/u

/** Collect element tags, text strings, and props from a rendered React tree. */
function collectTree(node, out = { tags: [], texts: [], props: [] }) {
  if (node == null || typeof node === 'boolean') return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.texts.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) collectTree(child, out)
    return out
  }
  if (typeof node === 'object' && node.type) {
    if (typeof node.type === 'string') out.tags.push(node.type)
    if (node.props) {
      out.props.push({ type: node.type, props: node.props })
      collectTree(node.props.children, out)
    }
  }
  return out
}

/** Recursively expand React functional components to inspect the complete rendered DOM tree. */
function renderTree(element, depth = 0) {
  if (depth > 20 || element == null || typeof element === 'boolean') return element
  if (typeof element === 'string' || typeof element === 'number') return element
  if (Array.isArray(element)) return element.map((c) => renderTree(c, depth + 1))
  if (typeof element === 'object' && element.type) {
    if (typeof element.type === 'function') {
      return renderTree(element.type(element.props || {}), depth + 1)
    }
    if (element.props && 'children' in element.props) {
      return {
        ...element,
        props: {
          ...element.props,
          children: renderTree(element.props.children, depth + 1),
        },
      }
    }
  }
  return element
}

describe('V13 Monitor 4-Views & Sync Diagnostics Static Gates', () => {
  const monitorSrc = readFileSync(MONITOR_PATH, 'utf8')
  const syncSrc = readFileSync(SYNC_PATH, 'utf8')
  const monitorCss = readFileSync(MONITOR_CSS_PATH, 'utf8')

  it('wires all 4 segmented perspectives, all V13 charts, and all required V2 industry icons', () => {
    for (const perspective of [
      "key: 'overview', label: '总览'",
      "key: 'perf', label: '性能与缓存'",
      "key: 'finops', label: '成本与效能'",
      "key: 'delivery', label: '交付与追踪'",
    ]) {
      assert.ok(monitorSrc.includes(perspective), `missing perspective definition: ${perspective}`)
    }

    for (const chart of [
      'KpiSparkCard',
      'EChartsStatusDonut',
      'EChartsActivityArea',
      'FleetSwimlaneChart',
      'FleetVelocityStrip',
      'EChartsCacheEfficiencyChart',
      'EChartsPercentileBandChart',
      'EChartsBulkheadSaturation',
      'MachineLoadChart',
      'EChartsCostWaterfall',
      'EChartsProviderBenchmark',
      'EChartsTokenSankey',
      'EChartsTokenCacheBar',
      'EChartsContextScatter',
      'EChartsToolTreemap',
      'AgentTraceWaterfall',
      'EChartsCodeChurnChart',
      'EChartsReliabilityFunnel',
      'EChartsActivityHeatmap',
      'EChartsAgentRadar',
      'AppleSelect',
    ]) {
      assert.match(monitorSrc, new RegExp(`\\b${chart}\\b`), `monitor-view.jsx must wire ${chart}`)
    }

    for (const icon of [
      'IconGauge',
      'IconCpu',
      'IconCacheHit',
      'IconCoins',
      'IconWaterfall',
      'IconGitMerge',
      'IconPulse',
      'IconFlame',
      'IconBolt',
      'IconTimer',
      'IconCircuit',
      'IconQueue',
      'IconMemory',
    ]) {
      assert.match(monitorSrc, new RegExp(`\\b${icon}\\b`), `monitor-view.jsx must use V2 icon ${icon}`)
    }

    assert.match(monitorSrc, /估算参考/, 'FinOps Cost Waterfall must show explicit 估算参考 badge')
    assert.match(monitorSrc, /清空缓存/, 'Perf perspective must expose 1-click 清空缓存 button')
    assert.match(monitorSrc, /刷新诊断/, 'Perf perspective must expose 刷新诊断 button')
  })

  it('wires Runtime Self-Observability & Cache Diagnostics card in Engine & Sync Hub safely', () => {
    assert.match(syncSrc, /运行时自观测与缓存诊断/)
    assert.match(syncSrc, /缓存命中率/)
    assert.match(syncSrc, /节省子进程/)
    assert.match(syncSrc, /活跃并发车道/)
    assert.match(syncSrc, /清空缓存/)
    assert.match(syncSrc, /api\?\.diagnostics/)
    assert.match(syncSrc, /IconCacheHit/)
    assert.match(syncSrc, /IconBolt/)
    assert.match(syncSrc, /IconQueue/)
  })

  it('enforces zero <select>, zero backdrop-filter, zero UI emoji, zero bare fetch/routes, zero --dsw-* in 10-monitor.css', () => {
    const forbiddenStateDone = ['state', 'done'].join('-')
    for (const [label, src] of [
      ['src/fleet/monitor-view.jsx', monitorSrc],
      ['src/features/connections/sections/workspace-sync/index.jsx', syncSrc],
      ['src/ui/styles/10-monitor.css', monitorCss],
    ]) {
      assert.equal(/<select\b/i.test(src), false, `${label} must contain zero native <select>`)
      assert.equal(/backdrop-?filter/i.test(src), false, `${label} must contain zero backdrop-filter`)
      assert.equal(EMOJI_RE.test(src), false, `${label} must contain zero UI emoji`)
      assert.equal(/(?<!\.)\bfetch\s*\(/.test(src), false, `${label} must contain zero bare fetch()`)
      assert.equal(/\bEventSource\b/.test(src), false, `${label} must contain zero bare EventSource`)
      assert.equal(src.includes('/plugin/fleet/'), false, `${label} must contain zero route literals`)
      assert.equal(src.includes(forbiddenStateDone), false, `${label} must contain zero ${forbiddenStateDone}-* tokens`)
    }
    assert.equal(monitorCss.includes('--dsw-'), false, '10-monitor.css must contain zero --dsw-* tokens')
  })

  it('stays strictly within V13 200,000 B total CSS budget and V11 6,200 B 10-monitor.css budget', () => {
    const cssFiles = readdirSync(STYLES_DIR).filter((f) => f.endsWith('.css')).sort()
    assert.equal(cssFiles.length, 14, `expected 14 CSS files, found ${cssFiles.length}`)
    const totalBytes = cssFiles.reduce((sum, f) => sum + statSync(join(STYLES_DIR, f)).size, 0)
    const monitorBytes = Buffer.byteLength(monitorCss)
    assert.ok(monitorBytes <= 6200, `10-monitor.css (${monitorBytes} B) must stay <= 6,200 B`)
    assert.ok(totalBytes <= 200_000, `total 14 CSS files (${totalBytes} B) must stay <= 200,000 B`)
  })
})

describe('V13 Monitor 4-Views & Sync Diagnostics Runtime Rendering', { skip: !hasBun }, () => {
  let monitorMod
  let syncMod

  const now = Date.parse('2026-11-30T14:00:00Z')
  const sampleState = {
    machine: { label: '本机' },
    health: { connected: true },
    panes: [
      {
        id: 'p1',
        sessionTitle: 'Claude API 重构',
        workspaceId: 'ws-core',
        workspaceLabel: 'core-engine',
        branch: 'feat/v13-cache',
        status: 'working',
        stateSince: now - 120_000,
        outputAt: now - 5_000,
        agent: { kind: 'claude', display: 'Claude' },
        metrics: {
          usage: {
            totalTokens: 120_000,
            cacheReadTokens: 84_000,
            uncachedInputTokens: 16_000,
            cacheWriteTokens: 4_000,
            outputTokens: 16_000,
            cacheHitPercent: 80.8,
          },
          activity: { decodeTokPerSec: 68 },
          latencyP50Ms: 920,
          git: { additions: 240, deletions: 85, filesChanged: 6 },
        },
      },
      {
        id: 'p2',
        sessionTitle: 'Codex 测试修复',
        workspaceId: 'ws-core',
        workspaceLabel: 'core-engine',
        status: 'blocked',
        stateSince: now - 45_000,
        outputAt: now - 12_000,
        agent: { kind: 'codex', display: 'Codex' },
        metrics: {
          usage: {
            totalTokens: 45_000,
            cacheReadTokens: 25_000,
            uncachedInputTokens: 12_000,
            outputTokens: 8_000,
            cacheHitPercent: 67.6,
          },
          activity: { decodeTokPerSec: 82 },
          latencyP50Ms: 640,
        },
      },
    ],
  }

  const sampleDiagnostics = {
    cacheStats: {
      hits: 140,
      staleHits: 20,
      coalesced: 15,
      misses: 25,
      savedLoads: 175,
      hitRate: 0.875,
      totalBytes: 2_621_440,
      maxTotalBytes: 25_165_824,
      byNs: {
        'git:status': { hits: 80, staleHits: 10, coalesced: 8, misses: 12 },
        'fs:preview': { hits: 60, staleHits: 10, coalesced: 7, misses: 13 },
      },
    },
    schedulerStats: {
      lanes: {
        'git-read': { active: 2, queued: 1, maxConcurrency: 4, completed: 42 },
        'git-write': { active: 0, queued: 0, maxConcurrency: 2, completed: 5 },
        'fs-io': { active: 1, queued: 0, maxConcurrency: 6, completed: 28 },
        probe: { active: 0, queued: 0, maxConcurrency: 3, completed: 19 },
      },
      openCircuits: [],
    },
    memory: { rss: 134_217_728 },
  }

  const sampleTelemetry = {
    ok: true,
    windowMs: 3_600_000,
    cacheStats: sampleDiagnostics.cacheStats,
    schedulerStats: sampleDiagnostics.schedulerStats,
    latencySeries: {
      sloMs: 2000,
      points: [
        { at: now - 60_000, label: '13:59', p50Ms: 420, p90Ms: 1120, p99Ms: 1840, concurrency: 2 },
        { at: now, label: '14:00', p50Ms: 380, p90Ms: 960, p99Ms: 1590, concurrency: 3 },
      ],
    },
    traceSpans: [
      { id: 'sp-1', paneId: 'p1', kind: 'llm', name: 'Claude 推理', startMs: now - 4000, durationMs: 1800, tokens: 4200 },
      { id: 'sp-2', paneId: 'p2', kind: 'bash', name: 'bun test', startMs: now - 2200, durationMs: 950 },
    ],
  }

  before(() => {
    const react = {
      ...permissiveReact(),
      useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
      useMemo: (fn) => fn(),
      useCallback: (fn) => fn,
      useRef: (v) => ({ current: v }),
      useEffect: () => {},
      useId: () => 'v13-id',
      memo: (c) => c,
      forwardRef: (render) => (props) => render(props, null),
    }
    const jsx = (type, props, key) => ({ $$: 'element', type, props: props || {}, key })
    const seeds = {
      react,
      'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: react.Fragment },
      'react-dom': { createPortal: (children) => children },
      '@deepseek-ai/dsh-client-ui-primitives': {},
    }

    const monOut = build(['--entry', MONITOR_PATH, '--no-legacy'])
    assert.equal(monOut.status, 0, monOut.stderr)
    monitorMod = simulateLoader(monOut.code, seeds).plugin

    const syncOut = build(['--entry', SYNC_PATH, '--no-legacy'])
    assert.equal(syncOut.status, 0, syncOut.stderr)
    syncMod = simulateLoader(syncOut.code, seeds).plugin
  })

  it('normalizes V13 perspectives and preserves backward-compatible legacy section mappings', () => {
    const { MONITOR_PERSPECTIVES, normalizeMonitorPerspective } = monitorMod
    assert.deepEqual(
      Array.from(MONITOR_PERSPECTIVES, (p) => p.key),
      ['overview', 'perf', 'finops', 'delivery'],
    )
    assert.equal(normalizeMonitorPerspective('overview'), 'overview')
    assert.equal(normalizeMonitorPerspective('perf'), 'perf')
    assert.equal(normalizeMonitorPerspective('finops'), 'finops')
    assert.equal(normalizeMonitorPerspective('delivery'), 'delivery')
    assert.equal(normalizeMonitorPerspective('efficiency'), 'finops')
    assert.equal(normalizeMonitorPerspective('tools'), 'delivery')
    assert.equal(normalizeMonitorPerspective('all'), 'overview')
    assert.equal(normalizeMonitorPerspective(''), 'overview')
  })

  it('summarizes diagnostics from diagnostics prop and gracefully falls back to telemetry', () => {
    const { summarizeDiagnostics, filterTraceSpansByPane } = monitorMod

    const fromProp = summarizeDiagnostics(sampleDiagnostics, null)
    assert.equal(fromProp.hitRatePct, 87.5)
    assert.equal(fromProp.savedSpawns, 175)
    assert.equal(fromProp.memoryRssMb, 128)
    assert.equal(fromProp.activeSlots, 3)
    assert.equal(fromProp.capacitySlots, 15)
    assert.equal(fromProp.laneCount, 4)

    const fromTelemetryFallback = summarizeDiagnostics(null, sampleTelemetry)
    assert.equal(fromTelemetryFallback.hitRatePct, 87.5)
    assert.equal(fromTelemetryFallback.savedSpawns, 175)
    assert.equal(fromTelemetryFallback.activeSlots, 3)
    assert.equal(fromTelemetryFallback.capacitySlots, 15)

    const empty = summarizeDiagnostics(null, null)
    assert.equal(empty.hitRatePct, null)
    assert.equal(empty.savedSpawns, 0)
    assert.equal(empty.memoryRssMb, null)

    assert.equal(filterTraceSpansByPane(sampleTelemetry.traceSpans, '__all__').length, 2)
    assert.equal(filterTraceSpansByPane(sampleTelemetry.traceSpans, 'p1').length, 1)
    assert.equal(filterTraceSpansByPane(sampleTelemetry.traceSpans, 'p99'), null)
  })

  it('renders all 4 perspectives cleanly end-to-end with expected V13 charts and zero native <select>', () => {
    const { MonitorView } = monitorMod
    const ariaLabels = (tree) => tree.props.map((n) => n.props?.['aria-label']).filter(Boolean)

    // 1. Overview
    const overviewEl = renderTree(
      MonitorView({ state: sampleState, telemetry: sampleTelemetry, diagnostics: sampleDiagnostics, now, perspective: 'overview' }),
    )
    const overview = collectTree(overviewEl)
    const overviewAria = ariaLabels(overview).join(' | ')
    assert.equal(overviewEl.props['data-monitor-perspective'], 'overview')
    assert.equal(
      overview.props.filter((n) => typeof n.props?.className === 'string' && n.props.className.includes('dsh-fleet-kpi-card ')).length,
      4,
      'overview must render 4 executive KpiSparkCards',
    )
    assert.ok(overviewAria.includes('最近 60 分钟舰队多序列活跃面积图'))
    assert.ok(overviewAria.includes('舰队吞吐与完成健康'))
    assert.ok(overview.texts.join(' ').includes('60 分钟实时泳道'))
    assert.ok(overview.texts.join(' ').includes('待处理'))
    assert.equal(overview.tags.includes('select'), false)

    // 2. Perf (also verifies diagnostics fallback when diagnostics prop is omitted)
    const perfEl = renderTree(
      MonitorView({ state: sampleState, telemetry: sampleTelemetry, now, perspective: 'perf' }),
    )
    const perf = collectTree(perfEl)
    const perfAria = ariaLabels(perf).join(' | ')
    assert.equal(perfEl.props['data-monitor-perspective'], 'perf')
    assert.ok(perfAria.includes('多级缓存命中与请求合并效率图'))
    assert.ok(perfAria.includes('P50/P90/P99 分位延迟带与并发叠加图'))
    assert.ok(perfAria.includes('并发舱壁车道饱和度与熔断状态图'))
    assert.ok(perf.texts.join(' ').includes('清空缓存'))
    assert.ok(perf.texts.join(' ').includes('刷新诊断'))
    assert.ok(perf.texts.join(' ').includes('87.5%'))
    assert.ok(perf.texts.join(' ').includes('175 次'))
    assert.ok(perf.texts.join(' ').includes('3 / 15'))
    assert.equal(perf.tags.includes('select'), false)

    // 3. FinOps (also verifies legacy section="efficiency" mapping)
    const finopsEl = renderTree(
      MonitorView({ state: sampleState, telemetry: sampleTelemetry, now, section: 'efficiency' }),
    )
    const finops = collectTree(finopsEl)
    const finopsAria = ariaLabels(finops).join(' | ')
    assert.equal(finopsEl.props['data-monitor-perspective'], 'finops')
    assert.ok(finopsAria.includes('FinOps Token 成本与 Prompt Cache 省费瀑布图'))
    assert.ok(finopsAria.includes('多引擎效能对比图'))
    assert.ok(finopsAria.includes('Token 成本流向桑基图'))
    assert.ok(finopsAria.includes('Token 消耗与缓存构成堆叠柱状图'))
    assert.ok(finopsAria.includes('上下文水位气泡散点矩阵'))
    assert.ok(finopsAria.includes('工具调用分布矩形树图'))
    assert.ok(finops.texts.includes('估算参考'))
    assert.equal(finops.tags.includes('select'), false)

    // 4. Delivery (verifies AgentTraceWaterfall + AppleSelect pane selector & zero <select>)
    const deliveryEl = renderTree(
      MonitorView({ state: sampleState, telemetry: sampleTelemetry, now, perspective: 'delivery' }),
    )
    const delivery = collectTree(deliveryEl)
    const deliveryAria = ariaLabels(delivery).join(' | ')
    assert.equal(deliveryEl.props['data-monitor-perspective'], 'delivery')
    assert.ok(deliveryAria.includes('OpenTelemetry Agent Turn 耗时瀑布流'))
    assert.ok(deliveryAria.includes('选择追踪瀑布流会话'))
    assert.ok(deliveryAria.includes('多 Worktree 代码增删变动双向柱状图'))
    assert.ok(deliveryAria.includes('任务生命周期与审批流转漏斗图'))
    assert.ok(deliveryAria.includes('24 小时活跃强度热力图'))
    assert.ok(deliveryAria.includes('五维效能雷达罗盘'))
    assert.equal(delivery.tags.includes('select'), false)
  })

  it('invokes controlled onPerspectiveChange when switching segmented tabs', () => {
    const { MonitorView } = monitorMod
    const changes = []
    const el = MonitorView({
      state: sampleState,
      telemetry: sampleTelemetry,
      now,
      perspective: 'overview',
      onPerspectiveChange: (next) => changes.push(next),
    })
    const tree = collectTree(el)
    const perfTab = tree.props.find((n) => n.props?.['data-monitor-tab'] === 'perf')
    assert.ok(perfTab, 'perf segmented tab must exist')
    perfTab.props.onClick()
    assert.deepEqual(changes, ['perf'])
  })

  it('renders Engine & Sync Hub Runtime Diagnostics card with live stats and graceful fallback', () => {
    const { WorkspaceSyncSection, summarizeSyncDiagnostics } = syncMod

    const sum = summarizeSyncDiagnostics(sampleDiagnostics)
    assert.equal(sum.hitRatePct, 87.5)
    assert.equal(sum.savedSpawns, 175)
    assert.equal(sum.activeSlots, 3)
    assert.equal(sum.capacitySlots, 15)

    // With diagnostics provided
    const elWithDiag = WorkspaceSyncSection({
      prefs: null,
      diagnostics: sampleDiagnostics,
      api: {}, // no diagnostics domain -> must fall back gracefully without throwing
    })
    const withDiag = collectTree(elWithDiag)
    const joined = withDiag.texts.join(' ')
    assert.ok(joined.includes('运行时自观测与缓存诊断'))
    assert.ok(joined.includes('87.5%'))
    assert.ok(joined.includes('175'))
    assert.ok(joined.includes('3 / 15'))
    assert.ok(joined.includes('清空缓存'))
    assert.equal(withDiag.tags.includes('select'), false)

    // Without diagnostics and without api.diagnostics -> graceful empty state
    const elFallback = WorkspaceSyncSection({ prefs: null, api: {} })
    const fallbackTree = collectTree(elFallback)
    assert.ok(fallbackTree.texts.join(' ').includes('运行时自观测与缓存诊断'))
    assert.ok(fallbackTree.texts.includes('—'))
  })
})
