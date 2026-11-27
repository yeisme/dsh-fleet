/**
 * Fleet v2/v5/v6 Telemetry:
 *  - subscribes to `service.onChange` to record per-pane status transition segments (60m swimlane timeline),
 *    a bounded global event feed (last 120 events), and 30 sparkline buckets (2m each);
 *  - V5 aggregations: `statusCounts`, `machines`, `usageLeaders` (non-blocking from `metricsEngine`),
 *    `gateStats`, and multi-series `{ working, blocked, done, idle }` bucket counts;
 *  - V6 12-chart aggregations: `heatmap24h`, `sankeyFlows`, `radarSeries`, `toolMix`,
 *    `latencyStats`, and `contextMatrix`;
 *  - zero external dependencies, deterministic clock injection for tests.
 */

const DEFAULT_WINDOW_MS = 3_600_000
const HOUR_MS = 3_600_000
const HEATMAP_HOURS = 24
const SPARKLINE_BUCKETS = 30
const MAX_SEGMENTS_PER_PANE = 200
const MAX_EVENTS = 120
const MAX_USAGE_LEADERS = 12
const MAX_RADAR_AGENTS = 12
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
  #now
  #windowMs
  #bucketMs
  #unsubscribe = null
  #stopped = false

  // paneId -> { paneId, label, agent, workspaceId, workspaceLabel, machine, isRemote, status, segments: [{ status, from, to }] }
  #lanes = new Map()
  // paneId -> { status, stalled, gate }
  #prev = new Map()
  // bucketIndex -> { at, active, working, blocked, done, idle }
  #buckets = new Map()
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
   * @param {() => number} [deps.now]
   * @param {number} [deps.windowMs]
   */
  constructor({
    service,
    metricsEngine = null,
    machineManager = null,
    now = Date.now,
    windowMs = DEFAULT_WINDOW_MS,
  } = {}) {
    if (!isObject(service) || typeof service.state !== 'function' || typeof service.onChange !== 'function') {
      throw new TypeError('FleetTelemetry: service with state() and onChange() is required')
    }
    this.#service = service
    this.#metricsEngine = isObject(metricsEngine) ? metricsEngine : null
    this.#machineManager = isObject(machineManager) ? machineManager : null
    this.#now = typeof now === 'function' ? now : Date.now
    this.#windowMs = Number.isFinite(windowMs) && windowMs >= 60_000 ? Math.floor(windowMs) : DEFAULT_WINDOW_MS
    this.#bucketMs = Math.max(1, Math.floor(this.#windowMs / SPARKLINE_BUCKETS))

    this.#record(true)
    this.#unsubscribe = this.#service.onChange(() => {
      if (this.#stopped) return
      this.#record(false)
    })
  }

  /** Return the current telemetry snapshot: KPIs, V5 aggregates, 30 multi-series buckets, swimlane lanes, and event feed. */
  snapshot() {
    const now = this.#clock()
    const cutoff = now - this.#windowMs
    const state = this.#service.state()
    const panes = Array.isArray(state?.panes) ? state.panes : []
    const agentPanes = panes.filter((pane) => pane?.agent !== null && pane?.agent !== undefined)

    let working = 0
    let blocked = 0
    let done = 0
    let idle = 0
    let stalled = 0
    let longestBlockedMs = 0
    let currentGatePassed = 0
    let currentGateFailed = 0
    let currentGateRunning = 0
    let currentGateUnknown = 0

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

      if (pane.status === 'working') working += 1
      else if (pane.status === 'blocked') {
        blocked += 1
        const since = typeof pane.stateSince === 'number' && Number.isFinite(pane.stateSince) ? pane.stateSince : now
        const duration = Math.max(0, now - since)
        if (duration > longestBlockedMs) longestBlockedMs = duration
      } else if (pane.status === 'done') done += 1
      else if (pane.status === 'idle' || pane.status === 'unknown') idle += 1

      if (pane.stalled === true) stalled += 1

      // Mutually-exclusive statusCounts bucket for donut chart partitioning.
      if (pane.status === 'offline' || pane.offline === true) statusCounts.offline += 1
      else if (pane.stalled === true) statusCounts.stalled += 1
      else if (pane.status === 'working') statusCounts.working += 1
      else if (pane.status === 'blocked') statusCounts.blocked += 1
      else if (pane.status === 'done') statusCounts.done += 1
      else statusCounts.idle += 1

      const gate = pane.checks?.gate
      if (gate === 'passed') currentGatePassed += 1
      else if (gate === 'failed') currentGateFailed += 1
      else if (gate === 'running') currentGateRunning += 1
      else currentGateUnknown += 1
    }

    let windowGatePassed = 0
    let windowGateFailed = 0
    for (const ev of this.#events) {
      if (ev.at < cutoff) continue
      if (ev.type === 'gate-passed') windowGatePassed += 1
      else if (ev.type === 'gate-failed') windowGateFailed += 1
    }

    const gatePassed = Math.max(currentGatePassed, windowGatePassed)
    const gateFailed = Math.max(currentGateFailed, windowGateFailed)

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

    // Project swimlane segments clipped to [cutoff, now].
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

    const machines = this.#aggregateMachines(state, agentPanes)
    const rawMetrics = this.#readMetricsSummary()
    const usageLeaders = this.#aggregateUsageLeaders(paneMap, rawMetrics)
    const gateStats = {
      passed: gatePassed,
      failed: gateFailed,
      running: currentGateRunning,
      unknown: currentGateUnknown,
      maxApprovalWaitSec: Math.round(longestBlockedMs / 1000),
    }

    // V6 6-chart analytical datasets.
    const heatmap24h = this.#aggregateHeatmap24h(now, rawMetrics)
    const sankeyFlows = this.#aggregateSankeyFlows(state, paneMap, rawMetrics)
    const radarSeries = this.#aggregateRadarSeries(agentPanes, rawMetrics)
    const toolMix = this.#aggregateToolMix(paneMap, rawMetrics)
    const latencyStats = this.#aggregateLatencyStats(rawMetrics)
    const contextMatrix = this.#aggregateContextMatrix(agentPanes, paneMap, rawMetrics)

    return {
      ok: true,
      now,
      windowMs: this.#windowMs,
      kpis: {
        agents: agentPanes.length,
        working,
        blocked,
        done,
        stalled,
        longestBlockedMs,
        gatePassed,
        gateFailed,
      },
      statusCounts,
      machines,
      usageLeaders,
      gateStats,
      sparkline,
      series: sparkline.map((bucket) => ({ ...bucket })),
      lanes,
      events: this.#events.map((ev) => ({ ...ev })),
      heatmap24h,
      sankeyFlows,
      radarSeries,
      toolMix,
      latencyStats,
      contextMatrix,
    }
  }

  /** Unsubscribe from the service cleanly. */
  stop() {
    if (this.#stopped) return
    this.#stopped = true
    if (typeof this.#unsubscribe === 'function') {
      try { this.#unsubscribe() } catch { /* ignore */ }
    }
    this.#unsubscribe = null
  }

  /* ---------------------------------------------------------------------------------------------- internals */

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
      if (pane.status === 'working') target.working += 1
      else if (pane.status === 'blocked') target.blocked += 1
    }

    const remoteList = [...remotes.values()].sort((a, b) => (b.total - a.total) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
    return [localEntry, ...remoteList]
  }

  #readMetricsSummary() {
    if (typeof this.#metricsEngine?.getCachedSummary !== 'function') return []
    try {
      const raw = this.#metricsEngine.getCachedSummary()
      return Array.isArray(raw) ? raw : []
    } catch {
      return []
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
    return {
      p50Ms,
      p90Ms,
      p99Ms,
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
      const gate = pane.checks?.gate ?? 'none'
      const isStalled = pane.stalled === true
      const label = paneLabel(pane)
      const agent = pane.agent?.kind ?? null
      const remoteLabel = remoteMachineOf(pane)
      const machine = remoteLabel ?? 'local'
      const isRemote = remoteLabel !== null

      if (status === 'working') working += 1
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
        if (prev.gate !== gate) {
          if (gate === 'passed') {
            this.#pushEvent({
              at: now,
              type: 'gate-passed',
              paneId: pane.id,
              label,
              agent,
              summary: '',
            })
          } else if (gate === 'failed') {
            this.#pushEvent({
              at: now,
              type: 'gate-failed',
              paneId: pane.id,
              label,
              agent,
              summary: typeof pane.checks?.failure?.step === 'string' ? pane.checks.failure.step : '',
            })
          }
        }
      }

      this.#prev.set(pane.id, { status, stalled: isStalled, gate })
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
    const bucketIdx = Math.floor(now / this.#bucketMs)
    this.#buckets.set(bucketIdx, {
      at: bucketIdx * this.#bucketMs,
      active: working,
      working,
      blocked,
      done,
      idle,
    })
    const minIdx = bucketIdx - SPARKLINE_BUCKETS - 2
    for (const idx of [...this.#buckets.keys()]) {
      if (idx < minIdx) this.#buckets.delete(idx)
    }

    // Update rolling 24h heatmap bucket.
    const hourBucket = this.#touchHourBucket(now)
    if (working > 0) hourBucket.activeSamples += working
  }
}
