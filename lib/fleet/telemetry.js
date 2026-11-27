/**
 * Fleet v2 Telemetry:
 *  - subscribes to `service.onChange` to record per-pane status transition segments (60m swimlane timeline),
 *    a bounded global event feed (last 120 events), and 30 sparkline buckets (2m each);
 *  - zero external dependencies, deterministic clock injection for tests.
 */

const DEFAULT_WINDOW_MS = 3_600_000
const SPARKLINE_BUCKETS = 30
const MAX_SEGMENTS_PER_PANE = 200
const MAX_EVENTS = 120

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function paneLabel(pane) {
  return pane?.agent?.name || pane?.title || pane?.id || 'pane'
}

export class FleetTelemetry {
  #service
  #now
  #windowMs
  #bucketMs
  #unsubscribe = null
  #stopped = false

  // paneId -> { paneId, label, agent, workspaceId, workspaceLabel, status, segments: [{ status, from, to }] }
  #lanes = new Map()
  // paneId -> { status, stalled, gate }
  #prev = new Map()
  // bucketIndex -> { at, active, blocked, done }
  #buckets = new Map()
  // chronological list of structured events (capped at MAX_EVENTS)
  #events = []
  #eventSeq = 0

  /**
   * @param {object} deps
   * @param {{ state: () => object, onChange: (listener: () => void) => () => void }} deps.service
   * @param {() => number} [deps.now]
   * @param {number} [deps.windowMs]
   */
  constructor({ service, now = Date.now, windowMs = DEFAULT_WINDOW_MS } = {}) {
    if (!isObject(service) || typeof service.state !== 'function' || typeof service.onChange !== 'function') {
      throw new TypeError('FleetTelemetry: service with state() and onChange() is required')
    }
    this.#service = service
    this.#now = typeof now === 'function' ? now : Date.now
    this.#windowMs = Number.isFinite(windowMs) && windowMs >= 60_000 ? Math.floor(windowMs) : DEFAULT_WINDOW_MS
    this.#bucketMs = Math.max(1, Math.floor(this.#windowMs / SPARKLINE_BUCKETS))

    this.#record(true)
    this.#unsubscribe = this.#service.onChange(() => {
      if (this.#stopped) return
      this.#record(false)
    })
  }

  /** Return the current telemetry snapshot: KPIs, 30 sparkline buckets, swimlane lanes, and event feed. */
  snapshot() {
    const now = this.#clock()
    const cutoff = now - this.#windowMs
    const state = this.#service.state()
    const panes = Array.isArray(state?.panes) ? state.panes : []
    const agentPanes = panes.filter((pane) => pane?.agent !== null && pane?.agent !== undefined)

    let working = 0
    let blocked = 0
    let done = 0
    let stalled = 0
    let longestBlockedMs = 0
    let currentGatePassed = 0
    let currentGateFailed = 0
    const liveIds = new Set()

    for (const pane of agentPanes) {
      liveIds.add(pane.id)
      if (pane.status === 'working') working += 1
      else if (pane.status === 'blocked') {
        blocked += 1
        const since = typeof pane.stateSince === 'number' && Number.isFinite(pane.stateSince) ? pane.stateSince : now
        const duration = Math.max(0, now - since)
        if (duration > longestBlockedMs) longestBlockedMs = duration
      } else if (pane.status === 'done') done += 1
      if (pane.stalled === true) stalled += 1
      if (pane.checks?.gate === 'passed') currentGatePassed += 1
      else if (pane.checks?.gate === 'failed') currentGateFailed += 1
    }

    let windowGatePassed = 0
    let windowGateFailed = 0
    for (const ev of this.#events) {
      if (ev.at < cutoff) continue
      if (ev.type === 'gate-passed') windowGatePassed += 1
      else if (ev.type === 'gate-failed') windowGateFailed += 1
    }

    // Build 30 sparkline buckets ending at the current bucket.
    const currentIdx = Math.floor(now / this.#bucketMs)
    const sparkline = []
    for (let i = SPARKLINE_BUCKETS - 1; i >= 0; i -= 1) {
      const idx = currentIdx - i
      const stored = this.#buckets.get(idx)
      if (stored) {
        sparkline.push({
          at: stored.at,
          active: stored.active,
          blocked: stored.blocked,
          done: stored.done,
        })
      } else if (i === 0) {
        sparkline.push({
          at: idx * this.#bucketMs,
          active: working,
          blocked,
          done,
        })
      } else {
        sparkline.push({
          at: idx * this.#bucketMs,
          active: 0,
          blocked: 0,
          done: 0,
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
        status: lane.status,
        segments: projected,
      })
    }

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
        gatePassed: Math.max(currentGatePassed, windowGatePassed),
        gateFailed: Math.max(currentGateFailed, windowGateFailed),
      },
      sparkline,
      lanes,
      events: this.#events.map((ev) => ({ ...ev })),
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

  #pushEvent(event) {
    this.#eventSeq += 1
    this.#events.push({ id: this.#eventSeq, ...event })
    if (this.#events.length > MAX_EVENTS) {
      this.#events.splice(0, this.#events.length - MAX_EVENTS)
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
    const liveIds = new Set()

    for (const pane of agentPanes) {
      liveIds.add(pane.id)
      const status = typeof pane.status === 'string' ? pane.status : 'unknown'
      const gate = pane.checks?.gate ?? 'none'
      const isStalled = pane.stalled === true
      const label = paneLabel(pane)
      const agent = pane.agent?.kind ?? null

      if (status === 'working') working += 1
      else if (status === 'blocked') blocked += 1
      else if (status === 'done') done += 1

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
          status,
          segments: [{ status, from, to: now }],
        }
        this.#lanes.set(pane.id, lane)
      } else {
        lane.label = label
        lane.agent = agent
        lane.workspaceId = pane.workspaceId ?? null
        lane.workspaceLabel = pane.workspaceLabel ?? null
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
      blocked,
      done,
    })
    const minIdx = bucketIdx - SPARKLINE_BUCKETS - 2
    for (const idx of [...this.#buckets.keys()]) {
      if (idx < minIdx) this.#buckets.delete(idx)
    }
  }
}
