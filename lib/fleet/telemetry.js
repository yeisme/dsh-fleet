/**
 * Fleet v2/v5/v6/v7 Telemetry:
 *  - subscribes to `service.onChange` to record per-pane status transition segments (60m swimlane timeline),
 *    a bounded global event feed (last 120 events), and 30 sparkline buckets (2m each);
 *  - V5 aggregations: `statusCounts`, `machines`, `usageLeaders` (non-blocking from `metricsEngine`),
 *    and multi-series `{ working, blocked, done, idle }` bucket counts;
 *  - V6 12-chart aggregations: `heatmap24h`, `sankeyFlows`, `radarSeries`, `toolMix`,
 *    `latencyStats`, and `contextMatrix`;
 *  - V7 V13 observability & FinOps aggregations: `cacheStats`, `schedulerStats`, `latencySeries`,
 *    `costWaterfall` (real token counts + reference USD estimate with `isEstimate: true`),
 *    `providerBenchmark`, `codeChurn`, `traceSpans`, `reliabilityFunnel`, plus section slicing
 *    (`all | overview | perf | finops | delivery`) and deterministic `etag`;
 *  - zero external dependencies, deterministic clock injection for tests.
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { listCachedGitChurn } from './git-inspector.js'
import { buildMultiAgentWaterfall, detectSessionAnomalies } from './trajectory-anomalies.js'

const DEFAULT_WINDOW_MS = 3_600_000
const HOUR_MS = 3_600_000
const HEATMAP_HOURS = 24
const SPARKLINE_BUCKETS = 30
const MAX_SEGMENTS_PER_PANE = 200
const MAX_EVENTS = 120
const MAX_USAGE_LEADERS = 12
const MAX_RADAR_AGENTS = 12
const MAX_CODE_CHURN = 12
const MAX_TRACE_SPANS = 60
const DEFAULT_SLO_MS = 2000
const VALID_SECTIONS = new Set(['all', 'overview', 'perf', 'finops', 'delivery'])
const RADAR_AXES = Object.freeze(['速度', '缓存', '余量', '完成度', '流畅'])
const SANKEY_TOKEN_BUCKETS = Object.freeze(['cacheRead', 'uncachedInput', 'output'])
const LATENCY_BUCKET_DEFS = Object.freeze([
  Object.freeze({ label: '<250ms', minMs: 0, maxMs: 250 }),
  Object.freeze({ label: '250-500ms', minMs: 250, maxMs: 500 }),
  Object.freeze({ label: '0.5-1s', minMs: 500, maxMs: 1000 }),
  Object.freeze({ label: '1-2.5s', minMs: 1000, maxMs: 2500 }),
  Object.freeze({ label: '2.5-5s', minMs: 2500, maxMs: 5000 }),
  Object.freeze({ label: '5-10s', minMs: 5000, maxMs: 10000 }),
  Object.freeze({ label: '>10s', minMs: 10000, maxMs: null }),
])

/** Standard public reference rates per 1M tokens (USD) — mirrors `src/fleet/chart-options.js`. */
const REFERENCE_PRICING_PER_1M = Object.freeze({
  claude: Object.freeze({ input: 3.0, cacheRead: 0.3, output: 15.0 }),
  codex: Object.freeze({ input: 2.5, cacheRead: 0.25, output: 10.0 }),
  openai: Object.freeze({ input: 2.5, cacheRead: 0.25, output: 10.0 }),
  gemini: Object.freeze({ input: 1.25, cacheRead: 0.125, output: 10.0 }),
  deepseek: Object.freeze({ input: 0.55, cacheRead: 0.07, output: 2.19 }),
  dsh: Object.freeze({ input: 0.55, cacheRead: 0.07, output: 2.19 }),
  default: Object.freeze({ input: 3.0, cacheRead: 0.3, output: 15.0 }),
})

const PROVIDER_LABELS = Object.freeze({
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  agy: 'AGY',
  opencode: 'OpenCode',
  pi: 'Pi',
  dsh: 'DSH',
  'dsh-native': 'DSH',
  'dsh-subagent': 'DSH Subagent',
  deepseek: 'DSH',
  acp: 'ACP',
  cursor: 'Cursor',
})

const ENGINE_KEYS = Object.freeze(['dsh', 'acp', 'herdr', 'remote', 'bot'])

export function classifyPaneEngine(pane) {
  if (!isObject(pane)) return 'herdr'
  if (remoteMachineOf(pane) !== null || pane.isRemote === true || String(pane.id ?? '').startsWith('m:')) {
    return 'remote'
  }
  const id = String(pane.id ?? '')
  const runtime = String(pane.runtime ?? '').toLowerCase()
  const source = String(pane.agent?.session?.source ?? '').toLowerCase()
  const kind = String(pane.agent?.kind ?? '').toLowerCase()
  if (id.startsWith('bot:') || source === 'external-bot' || runtime === 'bot' || runtime === 'external-bot') {
    return 'bot'
  }
  if (id.startsWith('acp:') || source === 'acp' || runtime === 'acp') {
    return 'acp'
  }
  if (
    id.startsWith('dsh:')
    || runtime === 'dsh-native'
    || runtime === 'dsh-subagent'
    || source === 'dsh-native'
    || kind === 'dsh'
    || kind === 'dsh-subagent'
  ) {
    return 'dsh'
  }
  return 'herdr'
}

function emptyEngineBucket() {
  return {
    total: 0,
    working: 0,
    blocked: 0,
    done: 0,
    idle: 0,
    stalled: 0,
    offline: 0,
    subagents: 0,
    tokens: 0,
    cacheReadTokens: 0,
    costUsd: 0,
    toolCalls: 0,
    errorCount: 0,
    ttftP50Ms: null,
  }
}

function resolveReferencePricing(providerOrModel) {
  const key = String(providerOrModel || '').toLowerCase()
  if (key.includes('claude') || key.includes('sonnet') || key.includes('opus') || key.includes('haiku')) return REFERENCE_PRICING_PER_1M.claude
  if (key.includes('codex') || key.includes('gpt') || key.includes('openai') || /^o[134]\b/.test(key)) return REFERENCE_PRICING_PER_1M.codex
  if (key.includes('gemini') || key.includes('agy') || key.includes('antigravity')) return REFERENCE_PRICING_PER_1M.gemini
  if (key.includes('deepseek') || key.includes('dsh')) return REFERENCE_PRICING_PER_1M.deepseek
  return REFERENCE_PRICING_PER_1M.default
}

function normalizeProviderKey(agentKind, model) {
  const raw = String(agentKind || '').trim().toLowerCase()
  if (raw === 'claude-code' || raw === 'claudecode' || raw === 'claude') return 'claude'
  if (raw === 'codex-cli' || raw === 'codex' || raw === 'openai') return 'codex'
  if (raw === 'gemini') return 'gemini'
  if (raw === 'agy' || raw === 'antigravity' || raw === 'antigravity-cli') return 'agy'
  if (raw === 'opencode') return 'opencode'
  if (raw === 'pi') return 'pi'
  if (raw === 'dsh' || raw === 'dsh-native' || raw === 'dsh-subagent' || raw === 'deepseek') return 'dsh'
  if (raw === 'acp') return 'acp'
  if (raw === 'cursor') return 'cursor'
  if (raw) return raw
  const m = String(model || '').toLowerCase()
  if (m.includes('claude') || m.includes('sonnet') || m.includes('opus')) return 'claude'
  if (m.includes('codex') || m.includes('gpt')) return 'codex'
  if (m.includes('gemini')) return 'gemini'
  if (m.includes('deepseek')) return 'dsh'
  return 'unknown'
}

function normalizeInlinePaneMetrics(pane, now) {
  if (!isObject(pane) || !isObject(pane.metrics) || typeof pane.id !== 'string' || pane.id === '') return null
  const m = pane.metrics
  const u = isObject(m.usage) ? m.usage : m
  const inputRaw = Number.isFinite(u.inputTokens) ? Math.max(0, u.inputTokens) : 0
  const uncachedInputTokens = Number.isFinite(u.uncachedInputTokens) ? Math.max(0, u.uncachedInputTokens) : inputRaw
  const cacheReadTokens = Number.isFinite(u.cacheReadTokens) ? Math.max(0, u.cacheReadTokens) : 0
  const cacheWriteTokens = Number.isFinite(u.cacheWriteTokens) ? Math.max(0, u.cacheWriteTokens) : 0
  const outputTokens = Number.isFinite(u.outputTokens) ? Math.max(0, u.outputTokens) : 0
  const totalTokens = Number.isFinite(u.totalTokens)
    ? Math.max(0, u.totalTokens)
    : (uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens)
  const promptDenom = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
  const cacheHitPercent = typeof u.cacheHitPercent === 'number' && Number.isFinite(u.cacheHitPercent)
    ? u.cacheHitPercent
    : (promptDenom > 0 ? Math.round((cacheReadTokens / promptDenom) * 1000) / 10 : null)

  const turns = Number.isFinite(m.turns ?? m.activity?.turns) ? Math.max(0, Math.floor(m.turns ?? m.activity.turns)) : 0
  const steps = Number.isFinite(m.steps ?? m.activity?.steps) ? Math.max(0, Math.floor(m.steps ?? m.activity.steps)) : 0
  const toolCalls = Number.isFinite(m.toolCalls ?? m.activity?.toolCalls) ? Math.max(0, Math.floor(m.toolCalls ?? m.activity.toolCalls)) : 0
  const errorCount = Number.isFinite(m.errorCount ?? m.toolErrors) ? Math.max(0, Math.floor(m.errorCount ?? m.toolErrors)) : 0
  const ttftMs = typeof m.ttftMs === 'number' && Number.isFinite(m.ttftMs) && m.ttftMs >= 0 ? Math.round(m.ttftMs) : null
  const stepLatenciesMs = Array.isArray(m.stepLatenciesMs) && m.stepLatenciesMs.length > 0
    ? m.stepLatenciesMs.filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    : (ttftMs !== null ? [ttftMs] : [])
  const latencyP50Ms = typeof m.latencyP50Ms === 'number' && Number.isFinite(m.latencyP50Ms) && m.latencyP50Ms >= 0
    ? Math.round(m.latencyP50Ms)
    : ttftMs

  let toolMix = null
  if (isObject(m.toolMix)) {
    toolMix = {
      read: Math.max(0, Number.isFinite(m.toolMix.read) ? Math.floor(m.toolMix.read) : 0),
      edit: Math.max(0, Number.isFinite(m.toolMix.edit) ? Math.floor(m.toolMix.edit) : 0),
      bash: Math.max(0, Number.isFinite(m.toolMix.bash) ? Math.floor(m.toolMix.bash) : 0),
      search: Math.max(0, Number.isFinite(m.toolMix.search) ? Math.floor(m.toolMix.search) : 0),
      mcp: Math.max(0, Number.isFinite(m.toolMix.mcp) ? Math.floor(m.toolMix.mcp) : 0),
      other: Math.max(0, Number.isFinite(m.toolMix.other) ? Math.floor(m.toolMix.other) : 0),
    }
  } else if (toolCalls > 0) {
    toolMix = { read: 0, edit: 0, bash: 0, search: 0, mcp: 0, other: toolCalls }
  }

  const contextPercent = typeof m.contextPercent === 'number' && Number.isFinite(m.contextPercent)
    ? Math.max(0, Math.min(100, m.contextPercent))
    : (typeof m.context?.percent === 'number' && Number.isFinite(m.context.percent) ? Math.max(0, Math.min(100, m.context.percent)) : null)

  const costUsd = typeof m.costUsd === 'number' && Number.isFinite(m.costUsd) && m.costUsd >= 0 ? m.costUsd : null

  return {
    paneId: pane.id,
    label: paneLabel(pane),
    agentKind: pane.agent?.kind ?? pane.runtime ?? 'dsh',
    model: pane.agent?.model ?? m.model ?? null,
    uncachedInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    totalTokens,
    cacheHitPercent,
    ...(costUsd !== null ? { costUsd } : {}),
    ...(ttftMs !== null ? { ttftMs } : {}),
    activity: {
      turns,
      steps,
      toolCalls,
      ...(Number.isFinite(m.activity?.llmMs) ? { llmMs: m.activity.llmMs } : {}),
      ...(Number.isFinite(m.activity?.toolMs) ? { toolMs: m.activity.toolMs } : {}),
      ...(Number.isFinite(m.activity?.decodeTokPerSec) ? { decodeTokPerSec: m.activity.decodeTokPerSec } : {}),
    },
    context: contextPercent !== null ? { ...(isObject(m.context) ? m.context : {}), percent: contextPercent } : null,
    ...(toolMix ? { toolMix } : {}),
    toolErrors: errorCount,
    ...(stepLatenciesMs.length > 0 ? { stepLatenciesMs } : {}),
    ...(latencyP50Ms !== null ? { latencyP50Ms } : {}),
    updatedAt: typeof pane.lastActivityAt === 'number' && Number.isFinite(pane.lastActivityAt)
      ? pane.lastActivityAt
      : (typeof pane.outputAt === 'number' && Number.isFinite(pane.outputAt) ? pane.outputAt : now),
  }
}

function emptyCacheStats() {
  return {
    size: 0,
    totalBytes: 0,
    maxTotalBytes: 24 * 1024 * 1024,
    maxEntries: 512,
    maxValueBytes: 524_288,
    inflight: 0,
    hits: 0,
    staleHits: 0,
    misses: 0,
    coalesced: 0,
    errors: 0,
    evictions: 0,
    savedLoads: 0,
    hitRate: 0,
    byNs: {},
  }
}

function normalizeSection(raw) {
  if (typeof raw !== 'string') return 'all'
  const clean = raw.trim().toLowerCase()
  return VALID_SECTIONS.has(clean) ? clean : 'all'
}

function computeDeterministicEtag(section, basis) {
  const digest = crypto
    .createHash('sha1')
    .update(JSON.stringify(basis))
    .digest('hex')
    .slice(0, 16)
  return `"v7-${section}-${digest}"`
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function paneLabel(pane) {
  return pane?.sessionTitle || pane?.agent?.name || pane?.title || pane?.id || 'pane'
}

function clampScore(value) {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

function computeLatencyPercentiles(samples) {
  if (samples.length === 0) return { p50Ms: null, p90Ms: null, p99Ms: null }
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (p) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
    return Math.round(sorted[idx])
  }
  return { p50Ms: at(50), p90Ms: at(90), p99Ms: at(99) }
}

function remoteMachineOf(pane) {
  if (typeof pane?.machine === 'string' && pane.machine !== '' && pane.machine !== 'local') {
    return pane.machine
  }
  if (typeof pane?.id === 'string' && pane.id.startsWith('m:')) {
    const secondColon = pane.id.indexOf(':', 2)
    if (secondColon > 2) return pane.id.slice(2, secondColon)
  }
  return null
}

export class FleetTelemetry {
  #service
  #metricsEngine
  #machineManager
  #sessionBriefEngine
  #cacheHub
  #scheduler
  #getGitChurn
  #getSessionEvents = null
  #detectAnomalies = detectSessionAnomalies
  #buildWaterfall = buildMultiAgentWaterfall
  #telemetryStore = null
  #persistenceStats = {
    enabled: false,
    hydratedBuckets: 0,
    hydratedHours: 0,
    hydratedEvents: 0,
    lastSavedAt: null,
  }
  #now
  #windowMs
  #bucketMs
  #unsubscribe = null
  #stopped = false

  // paneId -> { paneId, label, agent, workspaceId, workspaceLabel, machine, isRemote, status, segments: [{ status, from, to }] }
  #lanes = new Map()
  // paneId -> { status, stalled }
  #prev = new Map()
  // bucketIndex -> { at, active, working, blocked, done, idle }
  #buckets = new Map()
  // bucketIndex -> { at, p50Ms, p90Ms, p99Ms, concurrency }
  #latencyBuckets = new Map()
  // hourIdx -> { activeSamples, events }
  #hourlyBuckets = new Map()
  // chronological list of structured events (capped at MAX_EVENTS)
  #events = []
  #eventSeq = 0

  /**
   * @param {object} deps
   * @param {{ state: () => object, onChange: (listener: () => void) => () => void }} deps.service
   * @param {{ getCachedSummary?: () => object[] }} [deps.metricsEngine]
   * @param {{ listMachines?: () => object[] }} [deps.machineManager]
   * @param {{ getCachedBrief?: (paneId: string) => object | null }} [deps.sessionBriefEngine]
   * @param {{ stats?: () => object }} [deps.cacheHub]
   * @param {{ stats?: () => object }} [deps.scheduler]
   * @param {() => object[]} [deps.getGitChurn]
   * @param {{ load?: () => object, scheduleSave?: (payload: object) => void, flush?: (payload?: object) => boolean, lastSavedAt?: number | null }} [deps.telemetryStore]
   * @param {() => number} [deps.now]
   * @param {number} [deps.windowMs]
   */
  constructor({
    service,
    metricsEngine = null,
    machineManager = null,
    sessionBriefEngine = null,
    cacheHub = null,
    scheduler = null,
    getGitChurn = listCachedGitChurn,
    getSessionEvents = null,
    detectAnomalies = detectSessionAnomalies,
    buildWaterfall = buildMultiAgentWaterfall,
    telemetryStore = null,
    now = Date.now,
    windowMs = DEFAULT_WINDOW_MS,
  } = {}) {
    if (!isObject(service) || typeof service.state !== 'function' || typeof service.onChange !== 'function') {
      throw new TypeError('FleetTelemetry: service with state() and onChange() is required')
    }
    this.#service = service
    this.#metricsEngine = isObject(metricsEngine) ? metricsEngine : null
    this.#machineManager = isObject(machineManager) ? machineManager : null
    this.#sessionBriefEngine = isObject(sessionBriefEngine) ? sessionBriefEngine : null
    this.#cacheHub = typeof cacheHub?.stats === 'function' ? cacheHub : null
    this.#scheduler = typeof scheduler?.stats === 'function' ? scheduler : null
    this.#getGitChurn = typeof getGitChurn === 'function' ? getGitChurn : listCachedGitChurn
    this.#getSessionEvents = typeof getSessionEvents === 'function' ? getSessionEvents : null
    this.#detectAnomalies = typeof detectAnomalies === 'function' ? detectAnomalies : detectSessionAnomalies
    this.#buildWaterfall = typeof buildWaterfall === 'function' ? buildWaterfall : buildMultiAgentWaterfall
    this.#telemetryStore = isObject(telemetryStore) && (
      typeof telemetryStore.load === 'function'
      || typeof telemetryStore.scheduleSave === 'function'
      || typeof telemetryStore.flush === 'function'
    ) ? telemetryStore : null
    this.#persistenceStats.enabled = this.#telemetryStore !== null
    this.#now = typeof now === 'function' ? now : Date.now
    this.#windowMs = Number.isFinite(windowMs) && windowMs >= 60_000 ? Math.floor(windowMs) : DEFAULT_WINDOW_MS
    this.#bucketMs = Math.max(1, Math.floor(this.#windowMs / SPARKLINE_BUCKETS))

    if (this.#telemetryStore) {
      this.#hydrateFromStore()
    }

    this.#record(true)
    this.#unsubscribe = this.#service.onChange(() => {
      if (this.#stopped) return
      this.#record(false)
    })
  }

  /**
   * Return the current telemetry snapshot, optionally sliced by section:
   * `all | overview | perf | finops | delivery`, with a deterministic `etag`.
   */
  snapshot(options = {}) {
    const section = normalizeSection(typeof options === 'string' ? options : options?.section)
    const now = this.#clock()
    const cutoff = now - this.#windowMs
    const state = this.#service.state()
    const panes = Array.isArray(state?.panes) ? state.panes : []
    const agentPanes = panes.filter((pane) => pane?.agent !== null && pane?.agent !== undefined)

    let working = 0
    let workingActive = 0
    let blocked = 0
    let done = 0
    let idle = 0
    let stalled = 0
    let localAgents = 0
    let remoteAgents = 0
    let localWorking = 0
    let remoteWorking = 0
    let longestBlockedMs = 0

    const statusCounts = {
      working: 0,
      blocked: 0,
      done: 0,
      stalled: 0,
      idle: 0,
      offline: 0,
    }

    const liveIds = new Set()
    const paneMap = new Map()

    for (const pane of agentPanes) {
      liveIds.add(pane.id)
      paneMap.set(pane.id, pane)

      const isOffline = pane.status === 'offline' || pane.offline === true
      const isRemote = remoteMachineOf(pane) !== null || pane.isRemote === true
      if (isRemote) remoteAgents += 1
      else localAgents += 1

      if (!isOffline) {
        if (pane.status === 'working') {
          working += 1
          if (pane.stalled !== true) workingActive += 1
          if (isRemote) remoteWorking += 1
          else localWorking += 1
        } else if (pane.status === 'blocked') {
          blocked += 1
          const since = typeof pane.stateSince === 'number' && Number.isFinite(pane.stateSince) ? pane.stateSince : now
          const duration = Math.max(0, now - since)
          if (duration > longestBlockedMs) longestBlockedMs = duration
        } else if (pane.status === 'done') done += 1
        else if (pane.status === 'idle' || pane.status === 'unknown') idle += 1
      }

      if (pane.stalled === true) stalled += 1

      // Mutually-exclusive statusCounts bucket for donut chart partitioning
      // (working + blocked + done + stalled + idle + offline === agentPanes.length).
      if (isOffline) statusCounts.offline += 1
      else if (pane.stalled === true) statusCounts.stalled += 1
      else if (pane.status === 'working') statusCounts.working += 1
      else if (pane.status === 'blocked') statusCounts.blocked += 1
      else if (pane.status === 'done') statusCounts.done += 1
      else statusCounts.idle += 1
    }

    const kpis = {
      agents: agentPanes.length,
      working,
      workingActive,
      blocked,
      done,
      idle,
      stalled,
      localAgents,
      remoteAgents,
      localWorking,
      remoteWorking,
      longestBlockedMs,
    }
    const stableKpis = {
      agents: kpis.agents,
      working: kpis.working,
      workingActive: kpis.workingActive,
      blocked: kpis.blocked,
      done: kpis.done,
      idle: kpis.idle,
      stalled: kpis.stalled,
      localAgents: kpis.localAgents,
      remoteAgents: kpis.remoteAgents,
      localWorking: kpis.localWorking,
      remoteWorking: kpis.remoteWorking,
      longestBlockedBucket: Math.floor(longestBlockedMs / 5000),
    }

    const needAll = section === 'all'
    const needOverview = needAll || section === 'overview'
    const needPerf = needAll || section === 'perf'
    const needFinops = needAll || section === 'finops'
    const needDelivery = needAll || section === 'delivery'

    const rawMetrics = this.#readMetricsSummary(agentPanes, now)
    const byEngine = this.#aggregateByEngine(agentPanes, rawMetrics)
    const cacheStats = (needOverview || needPerf) ? this.#readCacheStats() : null
    const schedulerStats = (needPerf || needDelivery) ? this.#readSchedulerStats() : null

    const payload = {
      ok: true,
      section,
      now,
      windowMs: this.#windowMs,
      kpis,
      statusCounts,
      byEngine,
    }
    const etagBasis = {
      section,
      kpis: stableKpis,
      statusCounts,
      byEngine,
    }

    const optsObj = isObject(options) ? options : {}
    const includeAnomalies = optsObj.includeAnomalies === true
      || (optsObj.includeAnomalies !== false && (needOverview || needDelivery))
    const includeWaterfall = optsObj.includeWaterfall === true
      || (optsObj.includeWaterfall !== false && needDelivery)

    if (needOverview) {
      const sparkline = this.#buildSparkline(now, { working, blocked, done, idle })
      const lanes = this.#projectLanes(cutoff, now, liveIds)
      const machines = this.#aggregateMachines(state, agentPanes)
      const events = this.#events.map((ev) => ({ ...ev }))
      payload.machines = machines
      payload.sparkline = sparkline
      payload.series = sparkline.map((bucket) => ({ ...bucket }))
      payload.lanes = lanes
      payload.events = events
      payload.cacheStats = cacheStats
      etagBasis.machines = machines
      etagBasis.sparkline = sparkline
      etagBasis.lanes = lanes.map((l) => ({
        paneId: l.paneId,
        status: l.status,
        segCount: l.segments.length,
        lastFrom: l.segments.at(-1)?.from ?? 0,
      }))
      etagBasis.eventCount = events.length
      etagBasis.lastEventId = events.at(-1)?.id ?? 0
      etagBasis.cacheSummary = {
        hits: cacheStats.hits,
        staleHits: cacheStats.staleHits,
        misses: cacheStats.misses,
        coalesced: cacheStats.coalesced,
        savedLoads: cacheStats.savedLoads,
      }
    }

    if (needPerf) {
      const machines = payload.machines ?? this.#aggregateMachines(state, agentPanes)
      const latencyStats = this.#aggregateLatencyStats(rawMetrics)
      const latencySeries = this.#aggregateLatencySeries(now, working, rawMetrics, schedulerStats)
      payload.machines = machines
      payload.cacheStats = cacheStats
      payload.schedulerStats = schedulerStats
      payload.latencyStats = latencyStats
      payload.latencySeries = latencySeries
      etagBasis.machines = machines
      etagBasis.cacheStats = cacheStats
      etagBasis.schedulerStats = schedulerStats
      etagBasis.latencyStats = latencyStats
      etagBasis.latencySeries = latencySeries
    }

    if (needFinops) {
      const usageLeaders = this.#aggregateUsageLeaders(paneMap, rawMetrics)
      const sankeyFlows = this.#aggregateSankeyFlows(state, paneMap, rawMetrics)
      const toolMix = this.#aggregateToolMix(paneMap, rawMetrics)
      const contextMatrix = this.#aggregateContextMatrix(agentPanes, paneMap, rawMetrics)
      const costWaterfall = this.#aggregateCostWaterfall(rawMetrics)
      const providerBenchmark = this.#aggregateProviderBenchmark(paneMap, rawMetrics)
      payload.usageLeaders = usageLeaders
      payload.sankeyFlows = sankeyFlows
      payload.toolMix = toolMix
      payload.contextMatrix = contextMatrix
      payload.costWaterfall = costWaterfall
      payload.providerBenchmark = providerBenchmark
      etagBasis.usageLeaders = usageLeaders
      etagBasis.sankeyFlows = sankeyFlows
      etagBasis.toolMix = toolMix
      etagBasis.contextMatrix = contextMatrix
      etagBasis.costWaterfall = costWaterfall
      etagBasis.providerBenchmark = providerBenchmark
    }

    if (needDelivery) {
      const heatmap24h = this.#aggregateHeatmap24h(now, rawMetrics)
      const radarSeries = this.#aggregateRadarSeries(agentPanes, rawMetrics)
      const codeChurn = this.#aggregateCodeChurn(agentPanes)
      const traceSpans = this.#aggregateTraceSpans(now, agentPanes, rawMetrics)
      const reliabilityFunnel = this.#aggregateReliabilityFunnel(now, agentPanes, statusCounts, rawMetrics, schedulerStats)
      const events = payload.events ?? this.#events.map((ev) => ({ ...ev }))
      payload.heatmap24h = heatmap24h
      payload.radarSeries = radarSeries
      payload.codeChurn = codeChurn
      payload.traceSpans = traceSpans
      payload.reliabilityFunnel = reliabilityFunnel
      payload.events = events
      etagBasis.heatmap24h = heatmap24h
      etagBasis.radarSeries = radarSeries
      etagBasis.codeChurn = codeChurn
      etagBasis.traceSpans = traceSpans.map((sp) => ({
        id: sp.id,
        paneId: sp.paneId,
        kind: sp.kind,
        status: sp.status,
        durationBucket: Math.floor(sp.durationMs / 1000),
        tokens: sp.tokens,
      }))
      etagBasis.reliabilityFunnel = {
        ...reliabilityFunnel,
        avgApprovalWaitBucket: reliabilityFunnel.avgApprovalWaitMs === null
          ? null
          : Math.floor(reliabilityFunnel.avgApprovalWaitMs / 5000),
      }
      etagBasis.eventCount = events.length
      etagBasis.lastEventId = events.at(-1)?.id ?? 0
    }

    if (includeAnomalies) {
      const anomalies = this.#computeAnomalies(now, agentPanes, rawMetrics)
      payload.anomalies = anomalies
      etagBasis.anomalies = anomalies.map((a) => ({
        id: a.id,
        kind: a.kind,
        severity: a.severity,
        paneId: a.paneId,
      }))
    }

    if (includeWaterfall) {
      const waterfall = this.#computeWaterfall(now, agentPanes, rawMetrics, optsObj)
      payload.waterfall = waterfall
      etagBasis.waterfallSummary = {
        trackCount: waterfall.tracks.length,
        anomalyCount: waterfall.anomalies.length,
        tracks: waterfall.tracks.map((t) => ({ id: t.id, status: t.status, spanCount: t.spans.length })),
      }
    }

    payload.persistenceStats = this.#readPersistenceStats()
    payload.etag = computeDeterministicEtag(section, etagBasis)
    return payload
  }

  /** Detect current trajectory anomalies across all active agent panes. */
  getAnomalies(options = {}) {
    const now = typeof options?.now === 'number' && Number.isFinite(options.now) ? Math.floor(options.now) : this.#clock()
    const state = this.#service.state()
    const panes = Array.isArray(state?.panes) ? state.panes : []
    const agentPanes = panes.filter((pane) => pane?.agent !== null && pane?.agent !== undefined)
    const rawMetrics = this.#readMetricsSummary(agentPanes, now)
    return this.#computeAnomalies(now, agentPanes, rawMetrics, options)
  }

  /** Build a multi-agent execution waterfall across all active agent panes. */
  getWaterfall(options = {}) {
    const now = typeof options?.now === 'number' && Number.isFinite(options.now) ? Math.floor(options.now) : this.#clock()
    const state = this.#service.state()
    const panes = Array.isArray(state?.panes) ? state.panes : []
    const agentPanes = panes.filter((pane) => pane?.agent !== null && pane?.agent !== undefined)
    const rawMetrics = this.#readMetricsSummary(agentPanes, now)
    return this.#computeWaterfall(now, agentPanes, rawMetrics, options)
  }

  /** Unsubscribe from the service cleanly and flush persisted telemetry history. */
  stop() {
    if (this.#stopped) return
    this.#stopped = true
    if (typeof this.#unsubscribe === 'function') {
      try { this.#unsubscribe() } catch { /* ignore */ }
    }
    this.#unsubscribe = null
    if (this.#telemetryStore && typeof this.#telemetryStore.flush === 'function') {
      try {
        const now = this.#clock()
        const ok = this.#telemetryStore.flush(this.#serializePersistence(now))
        if (ok !== false) {
          this.#persistenceStats.lastSavedAt = typeof this.#telemetryStore.lastSavedAt === 'number'
            ? this.#telemetryStore.lastSavedAt
            : now
        }
      } catch { /* ignore persistence errors on shutdown */ }
    }
  }

  /* ---------------------------------------------------------------------------------------------- internals */

  #buildSparkline(now, { working, blocked, done, idle }) {
    // Build 30 sparkline / multi-series buckets ending at the current bucket.
    // Carry forward the last recorded bucket across quiet intervals (between onChange events)
    // so steady active/blocked fleets render a smooth plateau instead of dropping to zero.
    const currentIdx = Math.floor(now / this.#bucketMs)
    const firstIdx = currentIdx - (SPARKLINE_BUCKETS - 1)
    let carried = null
    let latestPriorIdx = -Infinity
    for (const [bIdx, bVal] of this.#buckets.entries()) {
      if (bIdx < firstIdx && bIdx > latestPriorIdx) {
        latestPriorIdx = bIdx
        carried = bVal
      }
    }
    const sparkline = []
    for (let i = SPARKLINE_BUCKETS - 1; i >= 0; i -= 1) {
      const idx = currentIdx - i
      const stored = this.#buckets.get(idx)
      if (stored) {
        carried = stored
        sparkline.push({
          at: stored.at,
          active: stored.active,
          working: stored.working ?? stored.active,
          blocked: stored.blocked,
          done: stored.done,
          idle: stored.idle ?? 0,
        })
      } else if (i === 0) {
        sparkline.push({
          at: idx * this.#bucketMs,
          active: working,
          working,
          blocked,
          done,
          idle,
        })
      } else if (carried) {
        sparkline.push({
          at: idx * this.#bucketMs,
          active: carried.active,
          working: carried.working ?? carried.active,
          blocked: carried.blocked,
          done: carried.done,
          idle: carried.idle ?? 0,
        })
      } else {
        sparkline.push({
          at: idx * this.#bucketMs,
          active: 0,
          working: 0,
          blocked: 0,
          done: 0,
          idle: 0,
        })
      }
    }
    return sparkline
  }

  #projectLanes(cutoff, now, liveIds) {
    const lanes = []
    for (const lane of this.#lanes.values()) {
      const isLive = liveIds.has(lane.paneId)
      const projected = []
      for (let i = 0; i < lane.segments.length; i += 1) {
        const seg = lane.segments[i]
        const segTo = isLive && i === lane.segments.length - 1 ? Math.max(seg.to, now) : seg.to
        if (segTo < cutoff) continue
        projected.push({
          status: seg.status,
          from: Math.max(seg.from, cutoff),
          to: segTo,
        })
      }
      if (projected.length === 0) continue
      lanes.push({
        paneId: lane.paneId,
        label: lane.label,
        agent: lane.agent,
        workspaceId: lane.workspaceId,
        workspaceLabel: lane.workspaceLabel,
        machine: lane.machine,
        isRemote: lane.isRemote,
        status: lane.status,
        segments: projected,
      })
    }
    return lanes
  }

  #readCacheStats() {
    if (!this.#cacheHub) return emptyCacheStats()
    try {
      const s = this.#cacheHub.stats()
      return isObject(s) ? s : emptyCacheStats()
    } catch {
      return emptyCacheStats()
    }
  }

  #readSchedulerStats() {
    if (!this.#scheduler) return { lanes: {}, openCircuits: [] }
    try {
      const s = this.#scheduler.stats()
      return isObject(s) ? s : { lanes: {}, openCircuits: [] }
    } catch {
      return { lanes: {}, openCircuits: [] }
    }
  }

  #clock() {
    const value = Number(this.#now())
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
  }

  #aggregateMachines(state, agentPanes) {
    const localLabel = typeof state?.machine?.label === 'string' && state.machine.label !== ''
      ? state.machine.label
      : 'local'
    const localConnected = state?.health?.connected !== false
    const localEntry = {
      label: localLabel,
      isLocal: true,
      status: localConnected ? 'connected' : 'offline',
      latencyMs: localConnected ? 0 : null,
      total: 0,
      working: 0,
      blocked: 0,
    }
    const remotes = new Map()

    // Seed from optional machineManager (synchronous, non-blocking).
    if (typeof this.#machineManager?.listMachines === 'function') {
      try {
        const listed = this.#machineManager.listMachines()
        if (Array.isArray(listed)) {
          for (const item of listed) {
            if (!isObject(item)) continue
            const label = typeof item.label === 'string' && item.label !== ''
              ? item.label
              : typeof item.id === 'string' && item.id !== ''
                ? item.id
                : null
            if (!label || label === 'local') continue
            const status = typeof item.status === 'string' && item.status !== ''
              ? item.status
              : item.connected === true
                ? 'connected'
                : item.reachable === true
                  ? 'reachable'
                  : 'offline'
            const latencyMs = typeof item.latencyMs === 'number' && Number.isFinite(item.latencyMs)
              ? Math.max(0, Math.round(item.latencyMs))
              : null
            remotes.set(label, {
              label,
              isLocal: false,
              status,
              latencyMs,
              total: 0,
              working: 0,
              blocked: 0,
            })
          }
        }
      } catch { /* machine manager errors never break telemetry snapshot */ }
    }

    for (const pane of agentPanes) {
      const remoteLabel = remoteMachineOf(pane)
      let target
      if (remoteLabel === null) {
        target = localEntry
      } else {
        target = remotes.get(remoteLabel)
        if (!target) {
          target = {
            label: remoteLabel,
            isLocal: false,
            status: 'connected',
            latencyMs: null,
            total: 0,
            working: 0,
            blocked: 0,
          }
          remotes.set(remoteLabel, target)
        }
      }
      target.total += 1
      if (pane.status === 'offline' || pane.offline === true) continue
      if (pane.status === 'working') target.working += 1
      else if (pane.status === 'blocked') target.blocked += 1
    }

    const remoteList = [...remotes.values()].sort((a, b) => (b.total - a.total) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
    return [localEntry, ...remoteList]
  }

  #readMetricsSummary(agentPanes = [], now = this.#clock()) {
    const out = []
    const seen = new Set()
    if (typeof this.#metricsEngine?.getCachedSummary === 'function') {
      try {
        const raw = this.#metricsEngine.getCachedSummary()
        if (Array.isArray(raw)) {
          for (const item of raw) {
            if (!isObject(item)) continue
            out.push(item)
            if (typeof item.paneId === 'string' && item.paneId !== '') {
              seen.add(item.paneId)
            }
          }
        }
      } catch { /* ignore metrics engine error */ }
    }
    if (Array.isArray(agentPanes)) {
      for (const pane of agentPanes) {
        if (!isObject(pane) || typeof pane.id !== 'string' || seen.has(pane.id)) continue
        const inline = normalizeInlinePaneMetrics(pane, now)
        if (inline) {
          seen.add(pane.id)
          out.push(inline)
        }
      }
    }
    return out
  }

  #aggregateByEngine(agentPanes, rawMetrics) {
    const result = {}
    const ttftByEngine = {}
    for (const key of ENGINE_KEYS) {
      result[key] = emptyEngineBucket()
      ttftByEngine[key] = []
    }

    const metricsByPane = new Map()
    for (const item of rawMetrics) {
      if (isObject(item) && typeof item.paneId === 'string' && item.paneId !== '') {
        metricsByPane.set(item.paneId, item)
      }
    }

    for (const pane of agentPanes) {
      const engine = classifyPaneEngine(pane)
      const bucket = result[engine] ?? result.herdr
      const isOffline = pane.status === 'offline' || pane.offline === true
      bucket.total += 1
      if (pane.runtime === 'dsh-subagent' || pane.agent?.kind === 'dsh-subagent') {
        bucket.subagents += 1
      }
      if (isOffline) bucket.offline += 1
      else if (pane.stalled === true) bucket.stalled += 1
      else if (pane.status === 'working') bucket.working += 1
      else if (pane.status === 'blocked') bucket.blocked += 1
      else if (pane.status === 'done') bucket.done += 1
      else bucket.idle += 1

      const m = metricsByPane.get(pane.id)
      const u = isObject(m?.usage) ? m.usage : m
      const uncached = Number.isFinite(u?.uncachedInputTokens) ? Math.max(0, u.uncachedInputTokens) : 0
      const cacheRead = Number.isFinite(u?.cacheReadTokens) ? Math.max(0, u.cacheReadTokens) : 0
      const cacheWrite = Number.isFinite(u?.cacheWriteTokens) ? Math.max(0, u.cacheWriteTokens) : 0
      const output = Number.isFinite(u?.outputTokens) ? Math.max(0, u.outputTokens) : 0
      const totalTokens = Number.isFinite(u?.totalTokens)
        ? Math.max(0, u.totalTokens)
        : (uncached + cacheRead + cacheWrite + output)

      bucket.tokens += totalTokens
      bucket.cacheReadTokens += cacheRead

      if (typeof m?.costUsd === 'number' && Number.isFinite(m.costUsd) && m.costUsd >= 0) {
        bucket.costUsd += m.costUsd
      } else if (totalTokens > 0) {
        const pricing = resolveReferencePricing(m?.model || m?.agentKind || pane.agent?.model || pane.agent?.kind)
        const est = ((uncached + cacheWrite) / 1_000_000) * pricing.input
          + (cacheRead / 1_000_000) * pricing.cacheRead
          + (output / 1_000_000) * pricing.output
        bucket.costUsd += est
      }

      const act = isObject(m?.activity) ? m.activity : null
      if (Number.isFinite(act?.toolCalls) && act.toolCalls > 0) {
        bucket.toolCalls += Math.floor(act.toolCalls)
      } else if (isObject(m?.toolMix)) {
        for (const v of Object.values(m.toolMix)) {
          if (Number.isFinite(v) && v > 0) bucket.toolCalls += Math.floor(v)
        }
      }
      if (Number.isFinite(m?.toolErrors) && m.toolErrors > 0) {
        bucket.errorCount += Math.floor(m.toolErrors)
      }
      const ttft = typeof m?.ttftMs === 'number' && Number.isFinite(m.ttftMs) && m.ttftMs >= 0
        ? m.ttftMs
        : (typeof pane.metrics?.ttftMs === 'number' && Number.isFinite(pane.metrics.ttftMs) && pane.metrics.ttftMs >= 0
          ? pane.metrics.ttftMs
          : null)
      if (ttft !== null) ttftByEngine[engine].push(ttft)
    }

    for (const key of ENGINE_KEYS) {
      result[key].costUsd = Number(result[key].costUsd.toFixed(6))
      const ttfts = ttftByEngine[key]
      if (ttfts.length > 0) {
        result[key].ttftP50Ms = computeLatencyPercentiles(ttfts).p50Ms
      }
    }
    return result
  }

  #enrichPanesForTrajectory(agentPanes, rawMetrics) {
    const metricsByPane = new Map()
    for (const item of rawMetrics) {
      if (isObject(item) && typeof item.paneId === 'string' && item.paneId !== '') {
        metricsByPane.set(item.paneId, item)
      }
    }
    return agentPanes.map((pane) => {
      const m = metricsByPane.get(pane.id)
      let events = Array.isArray(pane.events) ? pane.events : null
      if (!events && this.#getSessionEvents) {
        try {
          const fetched = this.#getSessionEvents(pane.id)
          if (Array.isArray(fetched) && fetched.length > 0) events = fetched
        } catch { /* ignore */ }
      }
      return {
        ...pane,
        paneId: pane.id,
        label: paneLabel(pane),
        ...(events ? { events } : {}),
        ...(m ? { metrics: { ...(isObject(pane.metrics) ? pane.metrics : {}), ...m } } : {}),
      }
    })
  }

  #computeAnomalies(now, agentPanes, rawMetrics, options = {}) {
    try {
      const enriched = this.#enrichPanesForTrajectory(agentPanes, rawMetrics)
      const res = this.#detectAnomalies(enriched, { ...options, now })
      return Array.isArray(res) ? res : []
    } catch {
      return []
    }
  }

  #computeWaterfall(now, agentPanes, rawMetrics, options = {}) {
    try {
      const enriched = this.#enrichPanesForTrajectory(agentPanes, rawMetrics)
      const res = this.#buildWaterfall(enriched, {
        now,
        ...(options?.teamId ? { teamId: options.teamId } : {}),
        ...(Number.isInteger(options?.limit) ? { limit: options.limit } : {}),
      })
      return isObject(res) ? res : { startedAt: now, endedAt: now, totalDurationMs: 0, tracks: [], anomalies: [] }
    } catch {
      return { startedAt: now, endedAt: now, totalDurationMs: 0, tracks: [], anomalies: [] }
    }
  }

  #aggregateUsageLeaders(paneMap, raw) {
    if (!Array.isArray(raw) || raw.length === 0) return []

    const normalized = []
    for (const item of raw) {
      if (!isObject(item) || typeof item.paneId !== 'string' || item.paneId === '') continue
      const u = isObject(item.usage) ? item.usage : item
      const uncachedInputTokens = Number.isFinite(u?.uncachedInputTokens) ? u.uncachedInputTokens : 0
      const cacheReadTokens = Number.isFinite(u?.cacheReadTokens) ? u.cacheReadTokens : 0
      const cacheWriteTokens = Number.isFinite(u?.cacheWriteTokens) ? u.cacheWriteTokens : 0
      const outputTokens = Number.isFinite(u?.outputTokens) ? u.outputTokens : 0
      const totalTokens = Number.isFinite(u?.totalTokens)
        ? u.totalTokens
        : uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens
      if (totalTokens <= 0) continue

      const pane = paneMap.get(item.paneId)
      const denom = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
      const cacheHitPercent = typeof u?.cacheHitPercent === 'number' && Number.isFinite(u.cacheHitPercent)
        ? u.cacheHitPercent
        : denom > 0
          ? Math.round((cacheReadTokens / denom) * 1000) / 10
          : null

      normalized.push({
        paneId: item.paneId,
        label: item.label || (pane ? paneLabel(pane) : item.paneId),
        agentKind: item.agentKind ?? pane?.agent?.kind ?? null,
        model: item.model ?? null,
        uncachedInputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        outputTokens,
        totalTokens,
        cacheHitPercent,
        usage: {
          uncachedInputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          outputTokens,
          totalTokens,
          cacheHitPercent,
        },
        context: isObject(item.context) ? { ...item.context } : null,
      })
    }

    normalized.sort((a, b) => (b.totalTokens - a.totalTokens) || (a.paneId < b.paneId ? -1 : a.paneId > b.paneId ? 1 : 0))
    return normalized.slice(0, MAX_USAGE_LEADERS)
  }

  #aggregateHeatmap24h(now, rawMetrics) {
    const currentHourIdx = Math.floor(now / HOUR_MS)
    const firstHourIdx = currentHourIdx - (HEATMAP_HOURS - 1)

    const tokensByHour = new Map()
    for (const item of rawMetrics) {
      if (!isObject(item)) continue
      const u = isObject(item.usage) ? item.usage : item
      const total = Number.isFinite(u?.totalTokens)
        ? u.totalTokens
        : (Number.isFinite(u?.uncachedInputTokens) ? u.uncachedInputTokens : 0)
          + (Number.isFinite(u?.cacheReadTokens) ? u.cacheReadTokens : 0)
          + (Number.isFinite(u?.cacheWriteTokens) ? u.cacheWriteTokens : 0)
          + (Number.isFinite(u?.outputTokens) ? u.outputTokens : 0)
      if (total <= 0) continue
      const ts = typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : now
      const hIdx = Math.floor(ts / HOUR_MS)
      if (hIdx >= firstHourIdx && hIdx <= currentHourIdx) {
        tokensByHour.set(hIdx, (tokensByHour.get(hIdx) ?? 0) + Math.round(total))
      }
    }

    const buckets = []
    for (let i = HEATMAP_HOURS - 1; i >= 0; i -= 1) {
      const hIdx = currentHourIdx - i
      const stored = this.#hourlyBuckets.get(hIdx)
      const hour = new Date(hIdx * HOUR_MS).getHours()
      const label = `${String(hour).padStart(2, '0')}:00`
      buckets.push({
        hour,
        label,
        activeSamples: stored?.activeSamples ?? 0,
        events: stored?.events ?? 0,
        tokens: tokensByHour.get(hIdx) ?? 0,
      })
    }
    return buckets
  }

  #aggregateSankeyFlows(state, paneMap, rawMetrics) {
    const localLabel = typeof state?.machine?.label === 'string' && state.machine.label !== ''
      ? state.machine.label
      : 'local'
    const hostAgentFlows = new Map()
    const agentBucketFlows = new Map()
    const hostSet = new Set()
    const agentSet = new Set()

    for (const item of rawMetrics) {
      if (!isObject(item) || typeof item.paneId !== 'string' || item.paneId === '') continue
      const u = isObject(item.usage) ? item.usage : item
      const cacheRead = Math.max(0, Number.isFinite(u?.cacheReadTokens) ? u.cacheReadTokens : 0)
      const uncached = Math.max(0, Number.isFinite(u?.uncachedInputTokens) ? u.uncachedInputTokens : 0)
        + Math.max(0, Number.isFinite(u?.cacheWriteTokens) ? u.cacheWriteTokens : 0)
      const output = Math.max(0, Number.isFinite(u?.outputTokens) ? u.outputTokens : 0)
      const flowTotal = cacheRead + uncached + output
      if (flowTotal <= 0) continue

      const pane = paneMap.get(item.paneId)
      const host = (pane ? remoteMachineOf(pane) : null)
        ?? (typeof item.machine === 'string' && item.machine !== '' ? item.machine : null)
        ?? localLabel
      const agent = item.agentKind || pane?.agent?.kind || 'unknown'

      hostSet.add(host)
      agentSet.add(agent)

      const haKey = `${host}\0${agent}`
      hostAgentFlows.set(haKey, (hostAgentFlows.get(haKey) ?? 0) + flowTotal)

      if (cacheRead > 0) {
        const k = `${agent}\0cacheRead`
        agentBucketFlows.set(k, (agentBucketFlows.get(k) ?? 0) + cacheRead)
      }
      if (uncached > 0) {
        const k = `${agent}\0uncachedInput`
        agentBucketFlows.set(k, (agentBucketFlows.get(k) ?? 0) + uncached)
      }
      if (output > 0) {
        const k = `${agent}\0output`
        agentBucketFlows.set(k, (agentBucketFlows.get(k) ?? 0) + output)
      }
    }

    const links = []
    for (const [key, value] of hostAgentFlows.entries()) {
      const [from, to] = key.split('\0')
      if (value > 0) links.push({ from, to, value, kind: 'host-agent' })
    }
    for (const [key, value] of agentBucketFlows.entries()) {
      const [from, to] = key.split('\0')
      if (value > 0) links.push({ from, to, value, kind: 'agent-token' })
    }

    return {
      hosts: [...hostSet].sort(),
      agents: [...agentSet].sort(),
      tokenBuckets: [...SANKEY_TOKEN_BUCKETS],
      links,
    }
  }

  #aggregateRadarSeries(agentPanes, rawMetrics) {
    const metricsByPane = new Map()
    for (const item of rawMetrics) {
      if (isObject(item) && typeof item.paneId === 'string' && item.paneId !== '') {
        metricsByPane.set(item.paneId, item)
      }
    }

    const stalledEventsByPane = new Map()
    for (const ev of this.#events) {
      if (ev.type === 'stalled' && typeof ev.paneId === 'string') {
        stalledEventsByPane.set(ev.paneId, (stalledEventsByPane.get(ev.paneId) ?? 0) + 1)
      }
    }

    const scored = []
    for (const pane of agentPanes) {
      const m = metricsByPane.get(pane.id)
      const act = isObject(m?.activity) ? m.activity : null
      const u = isObject(m?.usage) ? m.usage : m
      const ctx = isObject(m?.context) ? m.context : null

      // 0: 速度 (Speed)
      let speed = 50
      if (typeof act?.decodeTokPerSec === 'number' && Number.isFinite(act.decodeTokPerSec)) {
        speed = clampScore(Math.min(100, act.decodeTokPerSec))
      } else if (typeof m?.latencyP50Ms === 'number' && Number.isFinite(m.latencyP50Ms)) {
        speed = clampScore(100 - m.latencyP50Ms / 80)
      }

      // 1: 缓存 (Cache Hit)
      const cacheHit = typeof u?.cacheHitPercent === 'number' && Number.isFinite(u.cacheHitPercent)
        ? clampScore(u.cacheHitPercent)
        : 50

      // 2: 余量 (Context Headroom)
      const headroom = typeof ctx?.percent === 'number' && Number.isFinite(ctx.percent)
        ? clampScore(100 - ctx.percent)
        : 80

      // 3: 完成度 (Completion / Non-stalled health)
      let completionScore = 60
      if (pane.status === 'offline' || pane.offline === true) completionScore = 10
      else if (pane.stalled === true) completionScore = 25
      else if (pane.status === 'done') completionScore = 100
      else if (pane.status === 'working') completionScore = 75
      else if (pane.status === 'idle') completionScore = 70
      else if (pane.status === 'blocked') completionScore = 40

      // 4: 流畅 (Flow / Non-stalled)
      let flow = 95
      if (pane.status === 'offline' || pane.offline === true) flow = 10
      else if (pane.stalled === true) flow = 20
      else if (pane.status === 'blocked') flow = 45
      else {
        const stalls = stalledEventsByPane.get(pane.id) ?? 0
        if (stalls > 0) flow = Math.max(30, flow - stalls * 15)
      }

      const totalTokens = Number.isFinite(u?.totalTokens) ? u.totalTokens : 0
      scored.push({
        paneId: pane.id,
        label: paneLabel(pane),
        agentKind: pane.agent?.kind ?? m?.agentKind ?? null,
        values: [speed, cacheHit, headroom, completionScore, clampScore(flow)],
        _rank: (pane.status === 'working' ? 2 : pane.status === 'blocked' ? 1 : 0) * 1e12 + totalTokens,
      })
    }

    scored.sort((a, b) => (b._rank - a._rank) || (a.paneId < b.paneId ? -1 : a.paneId > b.paneId ? 1 : 0))
    const agents = scored.slice(0, MAX_RADAR_AGENTS).map(({ _rank, ...rest }) => rest)

    const baseline = [0, 0, 0, 0, 0]
    if (agents.length > 0) {
      for (const a of agents) {
        for (let i = 0; i < 5; i += 1) baseline[i] += a.values[i]
      }
      for (let i = 0; i < 5; i += 1) baseline[i] = clampScore(baseline[i] / agents.length)
    }

    return {
      axes: [...RADAR_AXES],
      baseline,
      agents,
    }
  }

  #aggregateToolMix(paneMap, rawMetrics) {
    const totals = { read: 0, edit: 0, bash: 0, search: 0, mcp: 0, other: 0 }
    const byAgent = []

    for (const item of rawMetrics) {
      if (!isObject(item) || typeof item.paneId !== 'string' || !isObject(item.toolMix)) continue
      const tm = item.toolMix
      const read = Math.max(0, Number.isFinite(tm.read) ? Math.floor(tm.read) : 0)
      const edit = Math.max(0, Number.isFinite(tm.edit) ? Math.floor(tm.edit) : 0)
      const bash = Math.max(0, Number.isFinite(tm.bash) ? Math.floor(tm.bash) : 0)
      const search = Math.max(0, Number.isFinite(tm.search) ? Math.floor(tm.search) : 0)
      const mcp = Math.max(0, Number.isFinite(tm.mcp) ? Math.floor(tm.mcp) : 0)
      const other = Math.max(0, Number.isFinite(tm.other) ? Math.floor(tm.other) : 0)
      const total = read + edit + bash + search + mcp + other
      if (total <= 0) continue

      totals.read += read
      totals.edit += edit
      totals.bash += bash
      totals.search += search
      totals.mcp += mcp
      totals.other += other

      const pane = paneMap.get(item.paneId)
      byAgent.push({
        paneId: item.paneId,
        label: item.label || (pane ? paneLabel(pane) : item.paneId),
        agentKind: item.agentKind ?? pane?.agent?.kind ?? null,
        read,
        edit,
        bash,
        search,
        mcp,
        other,
        total,
      })
    }

    byAgent.sort((a, b) => (b.total - a.total) || (a.paneId < b.paneId ? -1 : a.paneId > b.paneId ? 1 : 0))
    return {
      totals,
      byAgent: byAgent.slice(0, MAX_USAGE_LEADERS),
    }
  }

  #aggregateLatencyStats(rawMetrics) {
    const samples = []
    const ttftSamples = []
    for (const item of rawMetrics) {
      if (!isObject(item)) continue
      if (typeof item.ttftMs === 'number' && Number.isFinite(item.ttftMs) && item.ttftMs >= 0) {
        ttftSamples.push(item.ttftMs)
      }
      if (Array.isArray(item.stepLatenciesMs) && item.stepLatenciesMs.length > 0) {
        for (const v of item.stepLatenciesMs) {
          if (typeof v === 'number' && Number.isFinite(v) && v >= 0) samples.push(v)
        }
      } else if (typeof item.latencyP50Ms === 'number' && Number.isFinite(item.latencyP50Ms) && item.latencyP50Ms >= 0) {
        samples.push(item.latencyP50Ms)
      }
    }

    const buckets = LATENCY_BUCKET_DEFS.map((def) => ({
      label: def.label,
      minMs: def.minMs,
      maxMs: def.maxMs,
      count: 0,
    }))

    for (const sample of samples) {
      for (const bucket of buckets) {
        if (sample >= bucket.minMs && (bucket.maxMs === null || sample < bucket.maxMs)) {
          bucket.count += 1
          break
        }
      }
    }

    const { p50Ms, p90Ms, p99Ms } = computeLatencyPercentiles(samples)
    const ttftP50Ms = ttftSamples.length > 0 ? computeLatencyPercentiles(ttftSamples).p50Ms : null
    return {
      p50Ms,
      p90Ms,
      p99Ms,
      ttftP50Ms,
      sampleCount: samples.length,
      buckets,
    }
  }

  #aggregateContextMatrix(agentPanes, paneMap, rawMetrics) {
    const metricsByPane = new Map()
    for (const item of rawMetrics) {
      if (isObject(item) && typeof item.paneId === 'string' && item.paneId !== '') {
        metricsByPane.set(item.paneId, item)
      }
    }

    const seen = new Set()
    const rows = []

    const pushRow = (paneId, pane, m) => {
      seen.add(paneId)
      const u = isObject(m?.usage) ? m.usage : m
      const ctx = isObject(m?.context) ? m.context : null
      const act = isObject(m?.activity) ? m.activity : null
      const totalTokens = Number.isFinite(u?.totalTokens)
        ? u.totalTokens
        : (Number.isFinite(u?.uncachedInputTokens) ? u.uncachedInputTokens : 0)
          + (Number.isFinite(u?.cacheReadTokens) ? u.cacheReadTokens : 0)
          + (Number.isFinite(u?.cacheWriteTokens) ? u.cacheWriteTokens : 0)
          + (Number.isFinite(u?.outputTokens) ? u.outputTokens : 0)
      rows.push({
        paneId,
        label: pane ? paneLabel(pane) : (m?.label || paneId),
        agentKind: pane?.agent?.kind ?? m?.agentKind ?? null,
        machine: (pane ? remoteMachineOf(pane) : null) ?? 'local',
        turns: Number.isFinite(act?.turns) ? act.turns : 0,
        contextPercent: typeof ctx?.percent === 'number' && Number.isFinite(ctx.percent) ? ctx.percent : null,
        totalTokens,
        cacheHitPercent: typeof u?.cacheHitPercent === 'number' && Number.isFinite(u.cacheHitPercent) ? u.cacheHitPercent : null,
        status: pane?.status ?? 'unknown',
      })
    }

    for (const pane of agentPanes) {
      pushRow(pane.id, pane, metricsByPane.get(pane.id) ?? null)
    }
    for (const [paneId, m] of metricsByPane.entries()) {
      if (seen.has(paneId)) continue
      pushRow(paneId, paneMap.get(paneId) ?? null, m)
    }

    rows.sort((a, b) => {
      const ca = a.contextPercent ?? -1
      const cb = b.contextPercent ?? -1
      if (cb !== ca) return cb - ca
      if (b.totalTokens !== a.totalTokens) return b.totalTokens - a.totalTokens
      return a.paneId < b.paneId ? -1 : a.paneId > b.paneId ? 1 : 0
    })
    return rows
  }

  #computeCurrentLatencyPoint(now, working, rawMetrics, schedulerStats) {
    const samples = []
    for (const item of rawMetrics) {
      if (!isObject(item)) continue
      if (Array.isArray(item.stepLatenciesMs) && item.stepLatenciesMs.length > 0) {
        for (const v of item.stepLatenciesMs) {
          if (typeof v === 'number' && Number.isFinite(v) && v >= 0) samples.push(v)
        }
      } else if (typeof item.latencyP50Ms === 'number' && Number.isFinite(item.latencyP50Ms) && item.latencyP50Ms >= 0) {
        samples.push(item.latencyP50Ms)
      }
    }

    let { p50Ms, p90Ms, p99Ms } = computeLatencyPercentiles(samples)
    let schedActive = 0
    let schedCompleted = 0
    let schedP50 = 0
    let schedP90 = 0
    let schedP99 = 0

    const lanes = isObject(schedulerStats?.lanes) ? Object.values(schedulerStats.lanes) : []
    for (const lane of lanes) {
      if (!isObject(lane)) continue
      if (Number.isFinite(lane.active) && lane.active > 0) schedActive += lane.active
      if (Number.isFinite(lane.completed) && lane.completed > 0) {
        schedCompleted += lane.completed
        if (Number.isFinite(lane.runP50Ms)) schedP50 = Math.max(schedP50, Math.round(lane.runP50Ms))
        if (Number.isFinite(lane.runP90Ms)) schedP90 = Math.max(schedP90, Math.round(lane.runP90Ms))
        if (Number.isFinite(lane.runP99Ms)) schedP99 = Math.max(schedP99, Math.round(lane.runP99Ms))
      }
    }

    if (p50Ms === null && schedCompleted > 0) {
      p50Ms = schedP50
      p90Ms = Math.max(p50Ms, schedP90)
      p99Ms = Math.max(p90Ms, schedP99)
    }

    if (p50Ms === null) return null
    const bucketIdx = Math.floor(now / this.#bucketMs)
    return {
      bucketIdx,
      at: bucketIdx * this.#bucketMs,
      p50Ms,
      p90Ms: Math.max(p50Ms, p90Ms ?? p50Ms),
      p99Ms: Math.max(p90Ms ?? p50Ms, p99Ms ?? p90Ms ?? p50Ms),
      concurrency: Math.max(0, working + schedActive),
    }
  }

  #aggregateLatencySeries(now, working, rawMetrics, schedulerStats) {
    const currentIdx = Math.floor(now / this.#bucketMs)
    const minIdx = currentIdx - (SPARKLINE_BUCKETS - 1)
    const livePoint = this.#computeCurrentLatencyPoint(now, working, rawMetrics, schedulerStats)
    if (livePoint) {
      this.#latencyBuckets.set(livePoint.bucketIdx, {
        at: livePoint.at,
        p50Ms: livePoint.p50Ms,
        p90Ms: livePoint.p90Ms,
        p99Ms: livePoint.p99Ms,
        concurrency: livePoint.concurrency,
      })
      for (const idx of [...this.#latencyBuckets.keys()]) {
        if (idx < minIdx - 2) this.#latencyBuckets.delete(idx)
      }
    }

    const points = [...this.#latencyBuckets.entries()]
      .filter(([idx]) => idx >= minIdx && idx <= currentIdx)
      .sort((a, b) => a[0] - b[0])
      .map(([, pt]) => ({ ...pt }))

    return {
      sloMs: DEFAULT_SLO_MS,
      points,
    }
  }

  #aggregateCostWaterfall(rawMetrics) {
    let uncachedInputTokens = 0
    let cacheReadTokens = 0
    let cacheWriteTokens = 0
    let outputTokens = 0
    let grossInputUsd = 0
    let cacheSavingsUsd = 0
    let outputUsd = 0

    for (const item of rawMetrics) {
      if (!isObject(item)) continue
      const u = isObject(item.usage) ? item.usage : item
      const uncached = Math.max(0, Number.isFinite(u?.uncachedInputTokens) ? u.uncachedInputTokens : 0)
      const cacheRead = Math.max(0, Number.isFinite(u?.cacheReadTokens) ? u.cacheReadTokens : 0)
      const cacheWrite = Math.max(0, Number.isFinite(u?.cacheWriteTokens) ? u.cacheWriteTokens : 0)
      const output = Math.max(0, Number.isFinite(u?.outputTokens) ? u.outputTokens : 0)
      const itemGrossInput = uncached + cacheRead + cacheWrite
      if (itemGrossInput + output <= 0) continue

      uncachedInputTokens += uncached
      cacheReadTokens += cacheRead
      cacheWriteTokens += cacheWrite
      outputTokens += output

      const pricing = resolveReferencePricing(item.model || item.agentKind)
      const itemGrossUsd = (itemGrossInput / 1_000_000) * pricing.input
      const itemSaveUsd = Math.min(itemGrossUsd, (cacheRead / 1_000_000) * Math.max(0, pricing.input - pricing.cacheRead))
      const itemOutputUsd = (output / 1_000_000) * pricing.output
      grossInputUsd += itemGrossUsd
      cacheSavingsUsd += itemSaveUsd
      outputUsd += itemOutputUsd
    }

    const grossInputTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
    const netEffectiveTokens = Math.max(0, grossInputTokens - cacheReadTokens) + outputTokens
    const netEffectiveUsd = Math.max(0, grossInputUsd - cacheSavingsUsd) + outputUsd
    const grossTotalUsd = grossInputUsd + outputUsd
    const savingsPercent = grossTotalUsd > 0 ? Math.round((cacheSavingsUsd / grossTotalUsd) * 1000) / 10 : 0

    return {
      isEstimate: true,
      pricingBasis: 'reference-public-rates',
      grossInputTokens,
      uncachedInputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      netEffectiveTokens,
      grossInputUsd: Number(grossInputUsd.toFixed(6)),
      cacheSavingsUsd: Number(cacheSavingsUsd.toFixed(6)),
      outputUsd: Number(outputUsd.toFixed(6)),
      netEffectiveUsd: Number(netEffectiveUsd.toFixed(6)),
      savingsPercent,
    }
  }

  #aggregateProviderBenchmark(paneMap, rawMetrics) {
    const groups = new Map()
    for (const item of rawMetrics) {
      if (!isObject(item)) continue
      const pane = typeof item.paneId === 'string' ? paneMap.get(item.paneId) : null
      const provider = normalizeProviderKey(item.agentKind ?? pane?.agent?.kind, item.model)
      let g = groups.get(provider)
      if (!g) {
        g = {
          provider,
          label: PROVIDER_LABELS[provider] || provider,
          speeds: [],
          latencies: [],
          cacheRead: 0,
          promptInput: 0,
          cacheHitPcts: [],
          samples: 0,
          panes: 0,
          totalTokens: 0,
        }
        groups.set(provider, g)
      }

      const u = isObject(item.usage) ? item.usage : item
      const act = isObject(item.activity) ? item.activity : null
      const uncached = Math.max(0, Number.isFinite(u?.uncachedInputTokens) ? u.uncachedInputTokens : 0)
      const cacheRead = Math.max(0, Number.isFinite(u?.cacheReadTokens) ? u.cacheReadTokens : 0)
      const cacheWrite = Math.max(0, Number.isFinite(u?.cacheWriteTokens) ? u.cacheWriteTokens : 0)
      const output = Math.max(0, Number.isFinite(u?.outputTokens) ? u.outputTokens : 0)
      const total = Number.isFinite(u?.totalTokens) ? u.totalTokens : (uncached + cacheRead + cacheWrite + output)

      g.panes += 1
      g.totalTokens += total
      g.cacheRead += cacheRead
      g.promptInput += uncached + cacheRead + cacheWrite
      if (typeof u?.cacheHitPercent === 'number' && Number.isFinite(u.cacheHitPercent)) {
        g.cacheHitPcts.push(u.cacheHitPercent)
      }

      if (typeof act?.decodeTokPerSec === 'number' && Number.isFinite(act.decodeTokPerSec) && act.decodeTokPerSec > 0) {
        g.speeds.push(act.decodeTokPerSec)
      } else if (typeof act?.llmMs === 'number' && Number.isFinite(act.llmMs) && act.llmMs > 0 && output > 0) {
        g.speeds.push(output / (act.llmMs / 1000))
      }

      if (Array.isArray(item.stepLatenciesMs) && item.stepLatenciesMs.length > 0) {
        for (const ms of item.stepLatenciesMs) {
          if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) g.latencies.push(ms)
        }
      } else if (typeof item.latencyP50Ms === 'number' && Number.isFinite(item.latencyP50Ms) && item.latencyP50Ms > 0) {
        g.latencies.push(item.latencyP50Ms)
      } else if (typeof act?.llmMs === 'number' && Number.isFinite(act.llmMs) && act.llmMs > 0) {
        const turns = Math.max(1, Number.isFinite(act?.turns) && act.turns > 0 ? act.turns : 1)
        const totalMs = act.llmMs + (Number.isFinite(act?.toolMs) ? act.toolMs : 0)
        g.latencies.push(totalMs / turns)
      }

      g.samples += Math.max(1, Number.isFinite(act?.turns) && act.turns > 0 ? Math.floor(act.turns) : 1)
    }

    const rows = []
    for (const g of groups.values()) {
      const decodeTokPerSec = g.speeds.length > 0
        ? Number((g.speeds.reduce((a, b) => a + b, 0) / g.speeds.length).toFixed(1))
        : 0
      const cacheHitPercent = g.promptInput > 0
        ? Number(((g.cacheRead / g.promptInput) * 100).toFixed(1))
        : g.cacheHitPcts.length > 0
          ? Number((g.cacheHitPcts.reduce((a, b) => a + b, 0) / g.cacheHitPcts.length).toFixed(1))
          : 0
      const avgTurnLatencyMs = g.latencies.length > 0
        ? Math.round(g.latencies.reduce((a, b) => a + b, 0) / g.latencies.length)
        : 0
      if (decodeTokPerSec <= 0 && cacheHitPercent <= 0 && avgTurnLatencyMs <= 0) continue
      rows.push({
        provider: g.provider,
        label: g.label,
        decodeTokPerSec,
        cacheHitPercent,
        avgTurnLatencyMs,
        samples: g.samples,
        panes: g.panes,
        totalTokens: g.totalTokens,
      })
    }

    rows.sort((a, b) => (b.totalTokens - a.totalTokens) || (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0))
    return rows
  }

  #aggregateCodeChurn(agentPanes) {
    const byKey = new Map()
    let cachedChurn = []
    try {
      const raw = this.#getGitChurn?.()
      if (Array.isArray(raw)) cachedChurn = raw
    } catch {
      cachedChurn = []
    }

    const nonNegInt = (...vals) => {
      for (const v of vals) {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.floor(v)
      }
      return 0
    }

    const matchPaneForRepo = (repoRoot) => {
      if (!repoRoot) return null
      for (const p of agentPanes) {
        const cwd = typeof p?.cwd === 'string' ? p.cwd : ''
        if (!cwd) continue
        if (cwd === repoRoot || cwd.startsWith(repoRoot + path.sep)) return p
      }
      return null
    }

    for (const entry of cachedChurn) {
      if (!isObject(entry) || typeof entry.repoRoot !== 'string' || entry.repoRoot === '') continue
      const pane = matchPaneForRepo(entry.repoRoot)
      const brief = pane ? (this.#sessionBriefEngine?.getCachedBrief?.(pane.id) ?? null) : null
      const cachedGit = this.#sessionBriefEngine?.getCachedGitMeta?.(entry.repoRoot) ?? null
      const additions = Math.max(
        nonNegInt(entry.additions),
        nonNegInt(pane?.diffStat?.additions, pane?.gitMeta?.additions, brief?.gitMeta?.additions, brief?.additions, cachedGit?.additions),
      )
      const deletions = Math.max(
        nonNegInt(entry.deletions),
        nonNegInt(pane?.diffStat?.deletions, pane?.gitMeta?.deletions, brief?.gitMeta?.deletions, brief?.deletions, cachedGit?.deletions),
      )
      const filesChanged = Math.max(
        nonNegInt(entry.filesChanged),
        nonNegInt(pane?.dirtyCount, pane?.gitMeta?.dirtyCount, brief?.dirtyCount, cachedGit?.dirtyCount),
      )
      if (additions === 0 && deletions === 0 && filesChanged === 0) continue
      const worktree = entry.worktree || cachedGit?.worktree || brief?.worktree || path.basename(entry.repoRoot) || entry.repoRoot
      const branch = entry.branch || pane?.branch || pane?.gitMeta?.branch || brief?.branch || cachedGit?.branch || null
      byKey.set(entry.repoRoot, {
        id: pane?.id || entry.repoRoot,
        paneId: pane?.id ?? null,
        repoRoot: entry.repoRoot,
        worktree,
        branch,
        label: branch && branch !== 'main' && branch !== 'master' ? `${worktree} (${branch})` : worktree,
        additions,
        deletions,
        filesChanged,
      })
    }

    for (const pane of agentPanes) {
      if (!pane || typeof pane.id !== 'string') continue
      const cwd = typeof pane.cwd === 'string' ? pane.cwd : ''
      const brief = this.#sessionBriefEngine?.getCachedBrief?.(pane.id) ?? null
      const cachedGit = cwd ? (this.#sessionBriefEngine?.getCachedGitMeta?.(cwd) ?? null) : null

      const dirtyCount = nonNegInt(
        pane.dirtyCount,
        pane.gitMeta?.dirtyCount,
        brief?.dirtyCount,
        brief?.gitMeta?.dirtyCount,
        cachedGit?.dirtyCount,
      )
      const additions = nonNegInt(
        pane.diffStat?.additions,
        pane.gitMeta?.additions,
        pane.additions,
        brief?.gitMeta?.additions,
        brief?.additions,
        cachedGit?.additions,
      )
      const deletions = nonNegInt(
        pane.diffStat?.deletions,
        pane.gitMeta?.deletions,
        pane.deletions,
        brief?.gitMeta?.deletions,
        brief?.deletions,
        cachedGit?.deletions,
      )
      const filesChanged = Math.max(dirtyCount, nonNegInt(pane.diffStat?.filesChanged))

      let coveredKey = null
      if (cwd && byKey.has(cwd)) {
        coveredKey = cwd
      } else if (cwd) {
        for (const root of byKey.keys()) {
          if (cwd === root || cwd.startsWith(root + path.sep)) {
            coveredKey = root
            break
          }
        }
      }
      if (coveredKey !== null) {
        const existing = byKey.get(coveredKey)
        if (existing) {
          if (additions > existing.additions) existing.additions = additions
          if (deletions > existing.deletions) existing.deletions = deletions
          if (filesChanged > existing.filesChanged) existing.filesChanged = filesChanged
        }
        continue
      }

      if (additions === 0 && deletions === 0 && filesChanged === 0) continue

      const key = cwd || pane.id
      const worktree = pane.worktree || brief?.worktree || cachedGit?.worktree || pane.workspaceLabel || (cwd ? path.basename(cwd) : pane.id)
      const branch = pane.branch || pane.gitMeta?.branch || brief?.branch || cachedGit?.branch || null
      byKey.set(key, {
        id: pane.id,
        paneId: pane.id,
        repoRoot: cwd || null,
        worktree,
        branch,
        label: branch && branch !== 'main' && branch !== 'master' ? `${worktree} (${branch})` : worktree,
        additions,
        deletions,
        filesChanged,
      })
    }

    return [...byKey.values()]
      .sort((a, b) => ((b.additions + b.deletions) - (a.additions + a.deletions)) || (b.filesChanged - a.filesChanged) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
      .slice(0, MAX_CODE_CHURN)
  }

  #aggregateTraceSpans(now, agentPanes, rawMetrics) {
    const metricsByPane = new Map()
    for (const item of rawMetrics) {
      if (isObject(item) && typeof item.paneId === 'string' && item.paneId !== '') {
        metricsByPane.set(item.paneId, item)
      }
    }

    const spans = []
    const rankedPanes = [...agentPanes]
      .sort((a, b) => {
        const ma = metricsByPane.get(a.id)
        const mb = metricsByPane.get(b.id)
        const ha = Array.isArray(ma?.recentTurns) && ma.recentTurns.length > 0 ? 1 : 0
        const hb = Array.isArray(mb?.recentTurns) && mb.recentTurns.length > 0 ? 1 : 0
        if (hb !== ha) return hb - ha
        const ra = a.status === 'working' ? 3 : a.status === 'blocked' ? 2 : 1
        const rb = b.status === 'working' ? 3 : b.status === 'blocked' ? 2 : 1
        if (rb !== ra) return rb - ra
        return String(a.id).localeCompare(String(b.id))
      })
      .slice(0, 8)

    const panesWithTurns = rankedPanes.filter((p) => {
      const m = metricsByPane.get(p.id)
      return Array.isArray(m?.recentTurns) && m.recentTurns.length > 0
    }).length
    const perPaneSpanCap = panesWithTurns <= 1 ? 30 : panesWithTurns <= 3 ? 18 : 12

    for (const pane of rankedPanes) {
      const pid = pane.id
      const pLabel = paneLabel(pane)
      const m = metricsByPane.get(pid)
      const lane = this.#lanes.get(pid)
      let addedMetricSpans = false

      if (m && Array.isArray(m.recentTurns) && m.recentTurns.length > 0) {
        const turns = m.recentTurns.filter((t) => isObject(t) && Array.isArray(t.spans) && t.spans.length > 0)
        if (turns.length > 0) {
          const latestTurn = turns[turns.length - 1]
          const latestStart = typeof latestTurn.startedAt === 'number' && Number.isFinite(latestTurn.startedAt)
            ? latestTurn.startedAt
            : 0
          // Include the latest turn plus up to 2 preceding turns within a 5-minute window so spans stay legible.
          const selectedTurns = []
          for (let ti = turns.length - 1; ti >= 0 && selectedTurns.length < 3; ti -= 1) {
            const candidate = turns[ti]
            const cStart = typeof candidate.startedAt === 'number' && Number.isFinite(candidate.startedAt)
              ? candidate.startedAt
              : latestStart
            if (selectedTurns.length > 0 && Math.abs(latestStart - cStart) > 5 * 60_000) break
            selectedTurns.unshift(candidate)
          }

          const paneSpans = []
          for (let ti = 0; ti < selectedTurns.length; ti += 1) {
            const turn = selectedTurns[ti]
            const turnId = typeof turn.id === 'string' && turn.id !== '' ? turn.id : `turn-${ti + 1}`
            const turnIndex = Number.isFinite(turn.turnIndex) ? Math.floor(turn.turnIndex) : ti + 1
            for (let si = 0; si < turn.spans.length; si += 1) {
              const sp = turn.spans[si]
              if (!isObject(sp)) continue
              const startMs = typeof sp.startMs === 'number' && Number.isFinite(sp.startMs) ? sp.startMs : latestStart
              const durationMs = typeof sp.durationMs === 'number' && Number.isFinite(sp.durationMs) && sp.durationMs > 0
                ? Math.round(sp.durationMs)
                : 0
              if (durationMs <= 0) continue
              const isLastOfPane = ti === selectedTurns.length - 1 && si === turn.spans.length - 1
              paneSpans.push({
                id: `${pid}:${turnId}:${si}`,
                paneId: pid,
                paneLabel: pLabel,
                turnId,
                turnIndex,
                kind: typeof sp.kind === 'string' && sp.kind !== '' ? sp.kind : 'llm',
                name: typeof sp.label === 'string' && sp.label !== '' ? sp.label : (sp.name || sp.kind || 'span'),
                status: sp.status || (pane.status === 'working' && isLastOfPane ? 'running' : 'ok'),
                startMs,
                endMs: startMs + durationMs,
                durationMs,
                tokens: typeof sp.tokens === 'number' && Number.isFinite(sp.tokens) && sp.tokens > 0
                  ? Math.round(sp.tokens)
                  : null,
                detail: typeof turn.label === 'string' && turn.label !== '' && turn.label !== sp.label
                  ? turn.label
                  : (typeof m.model === 'string' ? m.model : ''),
              })
            }
          }

          if (paneSpans.length > 0) {
            for (const ps of paneSpans.slice(-perPaneSpanCap)) {
              spans.push(ps)
            }
            addedMetricSpans = true
          }
        }
      }

      if (m && !addedMetricSpans) {
        const act = isObject(m.activity) ? m.activity : null
        const u = isObject(m.usage) ? m.usage : m
        const tm = isObject(m.toolMix) ? m.toolMix : null
        const llmMs = Math.max(0, Number.isFinite(act?.llmMs) ? Math.round(act.llmMs) : 0)
        const toolMs = Math.max(0, Number.isFinite(act?.toolMs) ? Math.round(act.toolMs) : 0)
        const totalTokens = Number.isFinite(u?.totalTokens) && u.totalTokens > 0 ? Math.round(u.totalTokens) : null
        const turns = Number.isFinite(act?.turns) && act.turns > 0 ? Math.floor(act.turns) : 1
        const anchorEnd = typeof m.updatedAt === 'number' && Number.isFinite(m.updatedAt) ? m.updatedAt : now
        const totalSpanMs = llmMs + toolMs

        if (totalSpanMs > 0) {
          let cursor = Math.max(0, anchorEnd - totalSpanMs)
          if (llmMs > 0) {
            const kindName = PROVIDER_LABELS[normalizeProviderKey(m.agentKind ?? pane.agent?.kind, m.model)] || 'LLM'
            spans.push({
              id: `${pid}:llm`,
              paneId: pid,
              paneLabel: pLabel,
              turnIndex: turns,
              kind: 'llm',
              name: `${kindName} 推理`,
              status: pane.status === 'working' ? 'running' : 'ok',
              startMs: cursor,
              endMs: cursor + llmMs,
              durationMs: llmMs,
              tokens: totalTokens,
              detail: typeof m.model === 'string' ? m.model : '',
            })
            cursor += llmMs
            addedMetricSpans = true
          }

          if (toolMs > 0) {
            const toolBuckets = [
              { kind: 'read', label: '代码读取与检索', count: (tm?.read ?? 0) + (tm?.search ?? 0) },
              { kind: 'edit', label: '代码编辑与补丁', count: tm?.edit ?? 0 },
              { kind: 'bash', label: '命令执行', count: tm?.bash ?? 0 },
              { kind: 'mcp', label: 'MCP / 外部工具', count: (tm?.mcp ?? 0) + (tm?.other ?? 0) },
            ].filter((b) => b.count > 0)

            const totalToolCount = toolBuckets.reduce((acc, b) => acc + b.count, 0)
            if (totalToolCount > 0) {
              for (const tb of toolBuckets) {
                const dur = Math.max(1, Math.round((tb.count / totalToolCount) * toolMs))
                spans.push({
                  id: `${pid}:tool:${tb.kind}`,
                  paneId: pid,
                  paneLabel: pLabel,
                  turnIndex: turns,
                  kind: tb.kind,
                  name: tb.label,
                  status: 'ok',
                  startMs: cursor,
                  endMs: cursor + dur,
                  durationMs: dur,
                  tokens: null,
                  detail: `${tb.count} 次调用`,
                })
                cursor += dur
                addedMetricSpans = true
              }
            } else {
              spans.push({
                id: `${pid}:tool:bash`,
                paneId: pid,
                paneLabel: pLabel,
                turnIndex: turns,
                kind: 'bash',
                name: '工具执行',
                status: 'ok',
                startMs: cursor,
                endMs: cursor + toolMs,
                durationMs: toolMs,
                tokens: null,
                detail: '',
              })
              addedMetricSpans = true
            }
          }
        }
      }

      if (lane && Array.isArray(lane.segments)) {
        const recentSegs = lane.segments.slice(-8)
        for (let i = 0; i < recentSegs.length; i += 1) {
          const seg = recentSegs[i]
          const endMs = i === recentSegs.length - 1 ? Math.max(seg.to, now) : seg.to
          const durationMs = Math.max(0, endMs - seg.from)
          if (durationMs <= 0) continue
          if (seg.status === 'blocked') {
            spans.push({
              id: `${pid}:approval:${seg.from}`,
              paneId: pid,
              paneLabel: pLabel,
              turnIndex: null,
              kind: 'approval',
              name: '等待人工审批',
              status: pane.status === 'blocked' && i === recentSegs.length - 1 ? 'blocked' : 'ok',
              startMs: seg.from,
              endMs,
              durationMs,
              tokens: null,
              detail: typeof pane.summary === 'string' ? pane.summary : '',
            })
          } else if (!addedMetricSpans && (seg.status === 'working' || seg.status === 'idle')) {
            spans.push({
              id: `${pid}:seg:${seg.status}:${seg.from}`,
              paneId: pid,
              paneLabel: pLabel,
              turnIndex: null,
              kind: seg.status === 'working' ? 'llm' : 'idle',
              name: seg.status === 'working' ? `${pLabel} 执行中` : '等待输入',
              status: seg.status === 'working' && i === recentSegs.length - 1 ? 'running' : 'ok',
              startMs: seg.from,
              endMs,
              durationMs,
              tokens: null,
              detail: '',
            })
          }
        }
      }
    }

    spans.sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : b.durationMs - a.durationMs))
    return spans.slice(-MAX_TRACE_SPANS)
  }

  #aggregateReliabilityFunnel(now, agentPanes, statusCounts, rawMetrics, schedulerStats) {
    let workingSegs = 0
    let blockedSegs = 0
    let doneSegs = 0
    let totalBlockedWaitMs = 0

    for (const lane of this.#lanes.values()) {
      for (let i = 0; i < lane.segments.length; i += 1) {
        const seg = lane.segments[i]
        const segEnd = i === lane.segments.length - 1 && lane.status === seg.status
          ? Math.max(seg.to, now)
          : seg.to
        if (seg.status === 'working') workingSegs += 1
        else if (seg.status === 'blocked') {
          blockedSegs += 1
          totalBlockedWaitMs += Math.max(0, segEnd - seg.from)
        } else if (seg.status === 'done') doneSegs += 1
      }
    }

    const metricsByPane = new Map()
    let toolCallsTotal = 0
    let toolErrorsTotal = 0
    for (const item of rawMetrics) {
      if (!isObject(item)) continue
      if (typeof item.paneId === 'string' && item.paneId !== '') {
        metricsByPane.set(item.paneId, item)
      }
      const act = isObject(item.activity) ? item.activity : null
      if (Number.isFinite(act?.toolCalls) && act.toolCalls > 0) {
        toolCallsTotal += Math.floor(act.toolCalls)
      } else if (isObject(item.toolMix)) {
        for (const v of Object.values(item.toolMix)) {
          if (Number.isFinite(v) && v > 0) toolCallsTotal += Math.floor(v)
        }
      }
      if (Number.isFinite(item.toolErrors) && item.toolErrors > 0) {
        toolErrorsTotal += Math.floor(item.toolErrors)
      }
    }

    let blockedEvents = 0
    let doneEvents = 0
    let stalledEvents = 0
    for (const ev of this.#events) {
      if (ev.type === 'blocked') blockedEvents += 1
      else if (ev.type === 'done') doneEvents += 1
      else if (ev.type === 'stalled') stalledEvents += 1
    }

    let failedGatePanes = 0
    let totalTasks = 0
    let activeTasks = 0
    let passedChecksTasks = 0
    let completedTasks = 0

    for (const pane of agentPanes) {
      const m = metricsByPane.get(pane.id)
      const act = isObject(m?.activity) ? m.activity : null
      const paneTurns = Number.isFinite(act?.turns) && act.turns > 0 ? Math.floor(act.turns) : 0
      const paneDoneTurns = Number.isFinite(m?.completedTurns) && m.completedTurns > 0
        ? Math.floor(m.completedTurns)
        : 0
      const isOffline = pane.status === 'offline' || pane.offline === true
      const isStalled = pane.stalled === true
      const isBlocked = pane.status === 'blocked'
      const isDone = pane.status === 'done'
      const isWorking = pane.status === 'working'
      const isGateFailed = pane?.checks?.gate === 'failed'
      if (isGateFailed) failedGatePanes += 1

      const paneTotal = Math.max(paneTurns, 1)
      const paneActive = paneTurns > 0
        ? paneTurns
        : (!isOffline && (isWorking || isBlocked || isDone) ? 1 : 0)
      const panePendingOrFailed = (!isOffline && (isBlocked || isStalled || isGateFailed)) ? 1 : 0
      const paneChecked = Math.max(0, paneActive - panePendingOrFailed)

      let paneCompleted = 0
      if (paneTurns > 0) {
        const inFlight = (isWorking || isBlocked || isStalled) ? 1 : 0
        const inferredDone = isDone
          ? paneTurns
          : Math.max(paneDoneTurns, Math.max(0, paneTurns - inFlight))
        paneCompleted = Math.min(paneChecked, inferredDone)
      } else if (isDone && !isGateFailed) {
        paneCompleted = 1
      }

      totalTasks += paneTotal
      activeTasks += paneActive
      passedChecksTasks += paneChecked
      completedTasks += paneCompleted
    }

    let schedFailed = 0
    let schedAborted = 0
    const lanes = isObject(schedulerStats?.lanes) ? Object.values(schedulerStats.lanes) : []
    for (const lane of lanes) {
      if (!isObject(lane)) continue
      if (Number.isFinite(lane.failed) && lane.failed > 0) schedFailed += Math.floor(lane.failed)
      if (Number.isFinite(lane.aborted) && lane.aborted > 0) schedAborted += Math.floor(lane.aborted)
    }

    if (agentPanes.length === 0) {
      const segTotal = workingSegs + doneSegs + blockedSegs
      totalTasks = Math.max(totalTasks, segTotal)
      activeTasks = Math.max(activeTasks, segTotal)
      passedChecksTasks = Math.max(passedChecksTasks, Math.max(0, segTotal - blockedSegs))
      completedTasks = Math.max(completedTasks, doneSegs, doneEvents, statusCounts.done)
    } else {
      completedTasks = Math.max(completedTasks, Math.min(passedChecksTasks, Math.max(doneSegs, doneEvents, statusCounts.done)))
    }

    // Strict monotone conversion funnel invariant:
    // total >= active >= passedChecks >= completed >= 0, and every stage rate in [0, 100].
    const totalCount = Math.max(0, Math.floor(totalTasks))
    const activeCount = Math.max(0, Math.min(totalCount, Math.floor(activeTasks)))
    const checkedCount = Math.max(0, Math.min(activeCount, Math.floor(passedChecksTasks)))
    const completedCount = Math.max(0, Math.min(checkedCount, Math.floor(completedTasks)))

    const rateOf = (count) => (
      totalCount > 0
        ? Math.min(100, Math.max(0, Math.round((count / totalCount) * 1000) / 10))
        : 0
    )

    const stages = totalCount > 0
      ? [
          { key: 'total', name: '总会话/任务', count: totalCount, rate: rateOf(totalCount), tone: 'blue' },
          { key: 'active', name: '活跃执行', count: activeCount, rate: rateOf(activeCount), tone: 'indigo' },
          { key: 'checked', name: '通过工具/审批检查', count: checkedCount, rate: rateOf(checkedCount), tone: 'teal' },
          { key: 'completed', name: '顺利完成', count: completedCount, rate: rateOf(completedCount), tone: 'emerald' },
        ]
      : []

    const approvals = Math.max(blockedSegs, blockedEvents, statusCounts.blocked)
    const errorCount = Math.max(stalledEvents, statusCounts.stalled) + failedGatePanes + schedFailed
    const interruptedCount = statusCounts.offline + schedAborted
    const avgApprovalWaitMs = blockedSegs > 0 ? Math.round(totalBlockedWaitMs / blockedSegs) : null
    const toolSuccessRate = toolCallsTotal > 0
      ? Math.max(0, Math.min(100, Math.round(((toolCallsTotal - Math.min(toolCallsTotal, toolErrorsTotal)) / toolCallsTotal) * 1000) / 10))
      : null

    return {
      stages,
      toolCallsTotal,
      toolSuccessRate,
      errorCount,
      interruptedCount,
      approvals,
      avgApprovalWaitMs,
      dispatched: totalCount,
      active: activeCount,
      passedChecks: checkedCount,
      completed: completedCount,
      errors: errorCount,
      interrupted: interruptedCount,
    }
  }

  #touchHourBucket(at) {
    const hIdx = Math.floor(at / HOUR_MS)
    let bucket = this.#hourlyBuckets.get(hIdx)
    if (!bucket) {
      bucket = { activeSamples: 0, events: 0 }
      this.#hourlyBuckets.set(hIdx, bucket)
    }
    const minHourIdx = hIdx - HEATMAP_HOURS - 2
    for (const idx of [...this.#hourlyBuckets.keys()]) {
      if (idx < minHourIdx) this.#hourlyBuckets.delete(idx)
    }
    return bucket
  }

  #pushEvent(event) {
    this.#eventSeq += 1
    this.#events.push({ id: this.#eventSeq, ...event })
    if (this.#events.length > MAX_EVENTS) {
      this.#events.splice(0, this.#events.length - MAX_EVENTS)
    }
    const at = typeof event.at === 'number' && Number.isFinite(event.at) ? event.at : this.#clock()
    this.#touchHourBucket(at).events += 1
  }

  #readPersistenceStats() {
    const storeSavedAt = typeof this.#telemetryStore?.lastSavedAt === 'number' && Number.isFinite(this.#telemetryStore.lastSavedAt)
      ? this.#telemetryStore.lastSavedAt
      : null
    return {
      enabled: this.#persistenceStats.enabled,
      hydratedBuckets: this.#persistenceStats.hydratedBuckets,
      hydratedHours: this.#persistenceStats.hydratedHours,
      hydratedEvents: this.#persistenceStats.hydratedEvents,
      lastSavedAt: storeSavedAt ?? this.#persistenceStats.lastSavedAt,
    }
  }

  #hydrateFromStore() {
    if (!this.#telemetryStore || typeof this.#telemetryStore.load !== 'function') return
    let restored = null
    try {
      restored = this.#telemetryStore.load()
    } catch {
      return
    }
    if (!isObject(restored)) return

    const now = this.#clock()
    const cutoff60m = now - this.#windowMs
    const cutoff24h = now - HEATMAP_HOURS * HOUR_MS
    const currentBucketIdx = Math.floor(now / this.#bucketMs)
    const minBucketIdx = currentBucketIdx - SPARKLINE_BUCKETS - 2
    const currentHourIdx = Math.floor(now / HOUR_MS)
    const minHourIdx = currentHourIdx - (HEATMAP_HOURS - 1)

    if (typeof restored.savedAt === 'number' && Number.isFinite(restored.savedAt)) {
      this.#persistenceStats.lastSavedAt = Math.floor(restored.savedAt)
    }

    if (Array.isArray(restored.buckets)) {
      for (const item of restored.buckets) {
        if (!isObject(item) || typeof item.at !== 'number' || !Number.isFinite(item.at)) continue
        if (item.at < cutoff60m || item.at > now + this.#bucketMs) continue
        const bIdx = Math.floor(item.at / this.#bucketMs)
        if (bIdx < minBucketIdx || bIdx > currentBucketIdx) continue
        const working = Number.isFinite(item.working) && item.working >= 0
          ? Math.floor(item.working)
          : (Number.isFinite(item.active) && item.active >= 0 ? Math.floor(item.active) : 0)
        const active = Number.isFinite(item.active) && item.active >= 0 ? Math.floor(item.active) : working
        const blocked = Number.isFinite(item.blocked) && item.blocked >= 0 ? Math.floor(item.blocked) : 0
        const done = Number.isFinite(item.done) && item.done >= 0 ? Math.floor(item.done) : 0
        const idle = Number.isFinite(item.idle) && item.idle >= 0 ? Math.floor(item.idle) : 0
        this.#buckets.set(bIdx, {
          at: bIdx * this.#bucketMs,
          active,
          working,
          blocked,
          done,
          idle,
        })
      }
      this.#persistenceStats.hydratedBuckets = this.#buckets.size
    }

    if (Array.isArray(restored.hourlyBuckets)) {
      for (const item of restored.hourlyBuckets) {
        if (!isObject(item)) continue
        let hIdx = typeof item.hourIdx === 'number' && Number.isFinite(item.hourIdx)
          ? Math.floor(item.hourIdx)
          : (typeof item.at === 'number' && Number.isFinite(item.at) ? Math.floor(item.at / HOUR_MS) : null)
        if (hIdx === null || hIdx < minHourIdx || hIdx > currentHourIdx) continue
        const activeSamples = Number.isFinite(item.activeSamples) && item.activeSamples >= 0
          ? Math.floor(item.activeSamples)
          : 0
        const events = Number.isFinite(item.events) && item.events >= 0
          ? Math.floor(item.events)
          : 0
        this.#hourlyBuckets.set(hIdx, { activeSamples, events })
      }
      this.#persistenceStats.hydratedHours = this.#hourlyBuckets.size
    }

    if (Array.isArray(restored.events)) {
      const validEvents = []
      for (const item of restored.events) {
        if (!isObject(item) || typeof item.at !== 'number' || !Number.isFinite(item.at)) continue
        if (item.at < cutoff24h) continue
        validEvents.push({
          ...item,
          at: Math.floor(item.at),
        })
      }
      validEvents.sort((a, b) => (a.at - b.at) || ((a.id ?? 0) - (b.id ?? 0)))
      const bounded = validEvents.slice(-MAX_EVENTS)
      let maxId = 0
      for (const ev of bounded) {
        if (typeof ev.id === 'number' && Number.isFinite(ev.id) && ev.id > 0) {
          ev.id = Math.floor(ev.id)
          if (ev.id > maxId) maxId = ev.id
        } else {
          maxId += 1
          ev.id = maxId
        }
        this.#events.push(ev)
      }
      this.#eventSeq = maxId
      this.#persistenceStats.hydratedEvents = this.#events.length
    }

    if (Array.isArray(restored.latencySamples)) {
      for (const item of restored.latencySamples) {
        if (!isObject(item) || typeof item.at !== 'number' || !Number.isFinite(item.at)) continue
        if (item.at < cutoff60m || item.at > now + this.#bucketMs) continue
        if (typeof item.p50Ms !== 'number' || !Number.isFinite(item.p50Ms) || item.p50Ms < 0) continue
        const bIdx = Math.floor(item.at / this.#bucketMs)
        if (bIdx < minBucketIdx || bIdx > currentBucketIdx) continue
        const p50Ms = Math.round(item.p50Ms)
        const p90Ms = typeof item.p90Ms === 'number' && Number.isFinite(item.p90Ms) && item.p90Ms >= p50Ms
          ? Math.round(item.p90Ms)
          : p50Ms
        const p99Ms = typeof item.p99Ms === 'number' && Number.isFinite(item.p99Ms) && item.p99Ms >= p90Ms
          ? Math.round(item.p99Ms)
          : p90Ms
        const concurrency = Number.isFinite(item.concurrency) && item.concurrency >= 0
          ? Math.floor(item.concurrency)
          : 0
        this.#latencyBuckets.set(bIdx, {
          at: bIdx * this.#bucketMs,
          p50Ms,
          p90Ms,
          p99Ms,
          concurrency,
        })
      }
    }
  }

  #serializePersistence(now) {
    return {
      version: 1,
      savedAt: now,
      buckets: [...this.#buckets.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, b]) => ({
          at: b.at,
          active: b.active,
          working: b.working ?? b.active,
          blocked: b.blocked,
          done: b.done,
          idle: b.idle ?? 0,
        })),
      hourlyBuckets: [...this.#hourlyBuckets.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([hourIdx, b]) => ({
          hourIdx,
          at: hourIdx * HOUR_MS,
          activeSamples: b.activeSamples,
          events: b.events,
        })),
      events: this.#events.slice(-MAX_EVENTS).map((ev) => ({ ...ev })),
      latencySamples: [...this.#latencyBuckets.entries()]
        .sort((a, b) => a[0] - b[0])
        .slice(-128)
        .map(([, pt]) => ({
          at: pt.at,
          p50Ms: pt.p50Ms,
          p90Ms: pt.p90Ms,
          p99Ms: pt.p99Ms,
          concurrency: pt.concurrency,
        })),
    }
  }

  #record(initial) {
    const now = this.#clock()
    const cutoff = now - this.#windowMs
    const state = this.#service.state()
    const panes = Array.isArray(state?.panes) ? state.panes : []
    const agentPanes = panes.filter((pane) => pane?.agent !== null && pane?.agent !== undefined)

    let working = 0
    let blocked = 0
    let done = 0
    let idle = 0
    const liveIds = new Set()

    for (const pane of agentPanes) {
      liveIds.add(pane.id)
      const status = typeof pane.status === 'string' ? pane.status : 'unknown'
      const isStalled = pane.stalled === true
      const label = paneLabel(pane)
      const agent = pane.agent?.kind ?? null
      const remoteLabel = remoteMachineOf(pane)
      const machine = remoteLabel ?? 'local'
      const isRemote = remoteLabel !== null

      if (status === 'offline' || pane.offline === true) idle += 1
      else if (status === 'working') working += 1
      else if (status === 'blocked') blocked += 1
      else if (status === 'done') done += 1
      else idle += 1

      // Update swimlane segments.
      let lane = this.#lanes.get(pane.id)
      if (!lane) {
        const since = typeof pane.stateSince === 'number' && Number.isFinite(pane.stateSince) ? pane.stateSince : now
        const from = Math.min(now, Math.max(cutoff, since))
        lane = {
          paneId: pane.id,
          label,
          agent,
          workspaceId: pane.workspaceId ?? null,
          workspaceLabel: pane.workspaceLabel ?? null,
          machine,
          isRemote,
          status,
          segments: [{ status, from, to: now }],
        }
        this.#lanes.set(pane.id, lane)
      } else {
        lane.label = label
        lane.agent = agent
        lane.workspaceId = pane.workspaceId ?? null
        lane.workspaceLabel = pane.workspaceLabel ?? null
        lane.machine = machine
        lane.isRemote = isRemote
        lane.status = status
        const last = lane.segments[lane.segments.length - 1]
        if (last && last.status === status) {
          last.to = Math.max(last.to, now)
        } else {
          if (last) last.to = Math.max(last.to, now)
          lane.segments.push({ status, from: now, to: now })
        }
        // Trim segments outside windowMs and cap to MAX_SEGMENTS_PER_PANE.
        while (lane.segments.length > 0 && lane.segments[0].to < cutoff) {
          lane.segments.shift()
        }
        if (lane.segments.length > 0 && lane.segments[0].from < cutoff) {
          lane.segments[0].from = cutoff
        }
        if (lane.segments.length > MAX_SEGMENTS_PER_PANE) {
          lane.segments.splice(0, lane.segments.length - MAX_SEGMENTS_PER_PANE)
        }
      }

      // Record structured events on transitions.
      const prev = this.#prev.get(pane.id)
      if (!initial && prev) {
        if (prev.status !== status) {
          const type = status === 'blocked' ? 'blocked' : status === 'done' ? 'done' : 'status-change'
          this.#pushEvent({
            at: now,
            type,
            paneId: pane.id,
            label,
            agent,
            from: prev.status,
            to: status,
            summary: typeof pane.summary === 'string' ? pane.summary : '',
          })
        }
        if (!prev.stalled && isStalled) {
          this.#pushEvent({
            at: now,
            type: 'stalled',
            paneId: pane.id,
            label,
            agent,
            summary: typeof pane.summary === 'string' ? pane.summary : '',
          })
        }
      }

      this.#prev.set(pane.id, { status, stalled: isStalled })
    }

    // Prune vanished panes from `#prev` and expired lanes from `#lanes`.
    for (const id of [...this.#prev.keys()]) {
      if (!liveIds.has(id)) this.#prev.delete(id)
    }
    for (const [id, lane] of [...this.#lanes.entries()]) {
      if (liveIds.has(id)) continue
      while (lane.segments.length > 0 && lane.segments[0].to < cutoff) {
        lane.segments.shift()
      }
      if (lane.segments.length === 0) this.#lanes.delete(id)
    }

    // Update current sparkline bucket and prune old buckets.
    // On initial cold startup before panes connect, avoid clobbering a non-zero hydrated current bucket.
    const bucketIdx = Math.floor(now / this.#bucketMs)
    const existingBucket = this.#buckets.get(bucketIdx)
    const keepHydratedBucket = initial && agentPanes.length === 0 && existingBucket && (
      existingBucket.working > 0 || existingBucket.blocked > 0 || existingBucket.done > 0 || existingBucket.idle > 0
    )
    if (!keepHydratedBucket) {
      this.#buckets.set(bucketIdx, {
        at: bucketIdx * this.#bucketMs,
        active: working,
        working,
        blocked,
        done,
        idle,
      })
    }
    const minIdx = bucketIdx - SPARKLINE_BUCKETS - 2
    for (const idx of [...this.#buckets.keys()]) {
      if (idx < minIdx) this.#buckets.delete(idx)
    }

    // Update rolling 24h heatmap bucket.
    const hourBucket = this.#touchHourBucket(now)
    if (working > 0) hourBucket.activeSamples += working

    // Capture current latency percentile bucket when real latency samples exist.
    const rawMetrics = this.#readMetricsSummary(agentPanes, now)
    const schedulerStats = this.#readSchedulerStats()
    const latPt = this.#computeCurrentLatencyPoint(now, working, rawMetrics, schedulerStats)
    if (latPt) {
      this.#latencyBuckets.set(latPt.bucketIdx, {
        at: latPt.at,
        p50Ms: latPt.p50Ms,
        p90Ms: latPt.p90Ms,
        p99Ms: latPt.p99Ms,
        concurrency: latPt.concurrency,
      })
      for (const idx of [...this.#latencyBuckets.keys()]) {
        if (idx < minIdx) this.#latencyBuckets.delete(idx)
      }
    }

    if (this.#telemetryStore && typeof this.#telemetryStore.scheduleSave === 'function') {
      try {
        this.#telemetryStore.scheduleSave(this.#serializePersistence(now))
      } catch { /* persistence errors never break telemetry recording */ }
    }
  }
}
