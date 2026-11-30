/**
 * Bulkhead Local Process Scheduler & Resilience Engine for dsh-fleet V13.
 *
 * Pure ESM, zero external dependencies, deterministic clock injection.
 * Provides:
 *  - Isolated concurrency lanes (`git-read`, `git-write`, `fs-io`, `probe`) with queue caps
 *  - Dual priority queue: `priority = 0` (interactive) ahead of `priority = 1` (background)
 *  - Per-key mutex serialization (`mutexKey`, e.g. `repo:<root>`) without head-of-line blocking other keys
 *  - Cascading `AbortSignal` support (immediate queue removal + signal forwarding to running `fn(signal)`)
 *  - Per-key Circuit Breaker (`circuitKey`) with exponential cooldown (`15s -> 30s -> 60s`) & half-open probe
 *  - Per-lane latency & queue observability backed by fixed-size `RingBuffer(128)` (P50 / P90 / P99)
 */

export const DEFAULT_LANES = Object.freeze({
  'git-read': Object.freeze({ maxConcurrency: 4, maxQueue: 24 }),
  'git-write': Object.freeze({ maxConcurrency: 2, maxQueue: 16 }),
  'fs-io': Object.freeze({ maxConcurrency: 6, maxQueue: 32 }),
  'probe': Object.freeze({ maxConcurrency: 3, maxQueue: 16 }),
})

export const DEFAULT_CIRCUIT_COOLDOWNS_MS = Object.freeze([15_000, 30_000, 60_000])

export class SchedulerBusyError extends Error {
  constructor(lane, message = `Scheduler lane "${lane}" queue is full`) {
    super(message)
    this.name = 'SchedulerBusyError'
    this.code = 'SCHEDULER_BUSY'
    this.status = 503
    this.lane = lane
  }
}

export class CircuitOpenError extends Error {
  constructor(circuitKey, retryAfterMs, openUntil) {
    super(`Circuit breaker open for "${circuitKey}" (retry after ${retryAfterMs}ms)`)
    this.name = 'CircuitOpenError'
    this.code = 'CIRCUIT_OPEN'
    this.status = 503
    this.circuitKey = circuitKey
    this.retryAfterMs = retryAfterMs
    this.openUntil = openUntil
  }
}

export class SchedulerTimeoutError extends Error {
  constructor(timeoutMs) {
    super(`Scheduled task timed out after ${timeoutMs}ms`)
    this.name = 'SchedulerTimeoutError'
    this.code = 'SCHEDULER_TIMEOUT'
    this.status = 504
    this.timeoutMs = timeoutMs
  }
}

function createAbortError(reason) {
  if (reason instanceof Error && reason.name === 'AbortError') return reason
  const message = typeof reason === 'string' && reason.length > 0
    ? reason
    : reason instanceof Error && reason.message
      ? reason.message
      : 'The operation was aborted'
  return new DOMException(message, 'AbortError')
}

function isAbortError(error) {
  return Boolean(error && typeof error === 'object' && error.name === 'AbortError')
}

/**
 * Fixed-capacity numeric ring buffer with nearest-rank percentile calculation.
 */
export class RingBuffer {
  #capacity
  #values
  #head = 0
  #length = 0

  /**
   * @param {number} [capacity=128]
   */
  constructor(capacity = 128) {
    this.#capacity = Math.max(1, Math.floor(Number(capacity) || 128))
    this.#values = new Float64Array(this.#capacity)
  }

  get capacity() {
    return this.#capacity
  }

  get size() {
    return this.#length
  }

  get length() {
    return this.#length
  }

  /**
   * Append a finite numeric sample, overwriting the oldest entry when full.
   *
   * @param {number} value
   */
  push(value) {
    const n = Number(value)
    if (!Number.isFinite(n)) return
    this.#values[this.#head] = n
    this.#head = (this.#head + 1) % this.#capacity
    if (this.#length < this.#capacity) this.#length++
  }

  /**
   * Return samples in chronological insertion order (oldest to newest).
   *
   * @returns {number[]}
   */
  toArray() {
    if (this.#length === 0) return []
    const out = new Array(this.#length)
    const start = this.#length === this.#capacity ? this.#head : 0
    for (let i = 0; i < this.#length; i++) {
      out[i] = this.#values[(start + i) % this.#capacity]
    }
    return out
  }

  /**
   * Compute nearest-rank percentile `p` (`0..100`, or fractional `0 < p < 1`).
   * Returns `0` when buffer is empty.
   *
   * @param {number} p
   * @returns {number}
   */
  percentile(p) {
    if (this.#length === 0) return 0
    const raw = Number(p)
    if (!Number.isFinite(raw)) return 0
    const pct = raw > 0 && raw < 1 ? raw * 100 : raw
    const clamped = Math.min(100, Math.max(0, pct))
    const sorted = this.toArray().sort((a, b) => a - b)
    if (clamped === 0) return sorted[0]
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((clamped / 100) * sorted.length) - 1))
    return sorted[index]
  }

  clear() {
    this.#head = 0
    this.#length = 0
  }
}

export class ProcessScheduler {
  #now
  #lanes = new Map()
  #lockedMutexes = new Set()
  #circuits = new Map()
  #failureThreshold
  #cooldownsMs
  #ringBufferSize

  /**
   * @param {object} [options]
   * @param {Record<string, { maxConcurrency?: number, maxQueue?: number }>} [options.lanes]
   * @param {() => number} [options.now=Date.now]
   * @param {number} [options.failureThreshold=3]
   * @param {number[]} [options.cooldownsMs=[15000, 30000, 60000]]
   * @param {number} [options.ringBufferSize=128]
   * @param {{ failureThreshold?: number, cooldownsMs?: number[] }} [options.circuit]
   */
  constructor({
    lanes = {},
    now = Date.now,
    failureThreshold,
    cooldownsMs,
    ringBufferSize = 128,
    circuit = {},
  } = {}) {
    this.#now = typeof now === 'function' ? now : Date.now
    this.#ringBufferSize = Math.max(1, Math.floor(Number(ringBufferSize) || 128))
    const resolvedThreshold = failureThreshold ?? circuit?.failureThreshold ?? 3
    this.#failureThreshold = Math.max(1, Math.floor(Number(resolvedThreshold) || 3))
    const rawCooldowns = cooldownsMs ?? circuit?.cooldownsMs ?? DEFAULT_CIRCUIT_COOLDOWNS_MS
    const parsedCooldowns = Array.isArray(rawCooldowns)
      ? rawCooldowns.map((ms) => Math.max(1, Math.floor(Number(ms) || 0))).filter((ms) => Number.isFinite(ms) && ms > 0)
      : []
    this.#cooldownsMs = parsedCooldowns.length > 0 ? parsedCooldowns : [...DEFAULT_CIRCUIT_COOLDOWNS_MS]

    const merged = { ...DEFAULT_LANES, ...(lanes && typeof lanes === 'object' ? lanes : {}) }
    for (const [name, cfg] of Object.entries(merged)) {
      if (!cfg || typeof cfg !== 'object') continue
      const defaults = DEFAULT_LANES[name] ?? { maxConcurrency: 2, maxQueue: 16 }
      const maxConcurrency = Math.max(1, Math.floor(Number(cfg.maxConcurrency ?? defaults.maxConcurrency) || 1))
      const rawMaxQueue = cfg.maxQueue ?? defaults.maxQueue
      const maxQueue = Math.max(0, Math.floor(Number.isFinite(Number(rawMaxQueue)) ? Number(rawMaxQueue) : defaults.maxQueue))
      this.#lanes.set(name, {
        name,
        maxConcurrency,
        maxQueue,
        active: 0,
        queues: [[], []],
        completed: 0,
        rejected: 0,
        aborted: 0,
        failed: 0,
        waitBuffer: new RingBuffer(this.#ringBufferSize),
        runBuffer: new RingBuffer(this.#ringBufferSize),
      })
    }
  }

  #time() {
    const value = Number(this.#now())
    return Number.isFinite(value) ? value : Date.now()
  }

  #cooldownFor(openCount) {
    const idx = Math.min(this.#cooldownsMs.length - 1, Math.max(0, openCount - 1))
    return this.#cooldownsMs[idx]
  }

  #getOrCreateCircuit(circuitKey) {
    let rec = this.#circuits.get(circuitKey)
    if (!rec) {
      rec = {
        key: circuitKey,
        state: 'closed',
        failures: 0,
        openCount: 0,
        openUntil: 0,
        probeInFlight: false,
        lastError: null,
      }
      this.#circuits.set(circuitKey, rec)
    }
    return rec
  }

  #checkCircuitBeforeEnqueue(circuitKey, now) {
    if (!circuitKey) return { allowed: true, isProbe: false }
    const rec = this.#circuits.get(circuitKey)
    if (!rec || rec.state === 'closed') return { allowed: true, isProbe: false }

    if (rec.state === 'open') {
      if (now < rec.openUntil) {
        return {
          allowed: false,
          error: new CircuitOpenError(circuitKey, Math.max(0, rec.openUntil - now), rec.openUntil),
        }
      }
      rec.state = 'half-open'
      rec.probeInFlight = true
      return { allowed: true, isProbe: true }
    }

    // rec.state === 'half-open'
    if (rec.probeInFlight) {
      return {
        allowed: false,
        error: new CircuitOpenError(circuitKey, 0, rec.openUntil),
      }
    }
    rec.probeInFlight = true
    return { allowed: true, isProbe: true }
  }

  #rollbackCircuitProbe(circuitKey) {
    if (!circuitKey) return
    const rec = this.#circuits.get(circuitKey)
    if (!rec) return
    if (rec.state === 'half-open' && rec.probeInFlight) {
      rec.probeInFlight = false
      rec.state = 'open'
    }
  }

  #recordCircuitSuccess(circuitKey) {
    if (!circuitKey) return
    const rec = this.#circuits.get(circuitKey)
    if (!rec) return
    rec.state = 'closed'
    rec.failures = 0
    rec.openCount = 0
    rec.openUntil = 0
    rec.probeInFlight = false
    rec.lastError = null
  }

  #recordCircuitFailure(circuitKey, error, now) {
    if (!circuitKey) return
    const rec = this.#getOrCreateCircuit(circuitKey)
    rec.lastError = error instanceof Error ? error.message : String(error ?? 'failure')
    if (rec.state === 'half-open') {
      rec.probeInFlight = false
      rec.failures += 1
      rec.openCount += 1
      rec.state = 'open'
      rec.openUntil = now + this.#cooldownFor(rec.openCount)
      return
    }
    if (rec.state === 'open') {
      rec.failures += 1
      return
    }
    rec.failures += 1
    if (rec.failures >= this.#failureThreshold) {
      rec.openCount = Math.max(1, rec.openCount + 1)
      rec.state = 'open'
      rec.openUntil = now + this.#cooldownFor(rec.openCount)
    }
  }

  /**
   * Schedule an async or sync function onto a bulkhead lane.
   *
   * Supports both `schedule(lane, fn, options)` and `schedule({ lane, fn, ...options })`.
   *
   * @template T
   * @param {string | object} laneOrConfig
   * @param {(signal: AbortSignal) => Promise<T> | T} [fnArg]
   * @param {object} [optionsArg]
   * @param {0 | 1} [optionsArg.priority=0]
   * @param {string | null} [optionsArg.mutexKey=null]
   * @param {string | null} [optionsArg.circuitKey=null]
   * @param {AbortSignal | null} [optionsArg.signal=null]
   * @param {number} [optionsArg.timeoutMs=0]
   * @param {(result: T) => boolean} [optionsArg.isFailure=null]
   * @returns {Promise<T>}
   */
  schedule(laneOrConfig, fnArg, optionsArg = {}) {
    let laneName
    let fn
    let options
    if (laneOrConfig && typeof laneOrConfig === 'object') {
      laneName = laneOrConfig.lane
      fn = laneOrConfig.fn
      options = laneOrConfig
    } else {
      laneName = laneOrConfig
      fn = fnArg
      options = optionsArg ?? {}
    }

    const lane = this.#lanes.get(laneName)
    if (!lane) return Promise.reject(new RangeError(`Unknown scheduler lane: ${String(laneName)}`))
    if (typeof fn !== 'function') return Promise.reject(new TypeError('fn must be a function'))

    const priority = Number(options.priority ?? 0) <= 0 ? 0 : 1
    const mutexKey = typeof options.mutexKey === 'string' && options.mutexKey.length > 0 ? options.mutexKey : null
    const circuitKey = typeof options.circuitKey === 'string' && options.circuitKey.length > 0 ? options.circuitKey : null
    const signal = options.signal ?? null
    const timeoutMs = Math.max(0, Number(options.timeoutMs) || 0)
    const isFailure = typeof options.isFailure === 'function' ? options.isFailure : null

    if (signal?.aborted) {
      lane.aborted++
      return Promise.reject(createAbortError(signal.reason))
    }

    const now = this.#time()
    const circuitCheck = this.#checkCircuitBeforeEnqueue(circuitKey, now)
    if (!circuitCheck.allowed) {
      lane.rejected++
      return Promise.reject(circuitCheck.error)
    }

    const canStartImmediately =
      lane.active < lane.maxConcurrency &&
      (!mutexKey || !this.#lockedMutexes.has(mutexKey))

    if (!canStartImmediately) {
      const queuedCount = lane.queues[0].length + lane.queues[1].length
      if (queuedCount >= lane.maxQueue) {
        if (circuitCheck.isProbe) this.#rollbackCircuitProbe(circuitKey)
        lane.rejected++
        return Promise.reject(new SchedulerBusyError(lane.name))
      }
    }

    return new Promise((resolve, reject) => {
      const task = {
        fn,
        priority,
        mutexKey,
        circuitKey,
        isCircuitProbe: circuitCheck.isProbe,
        signal,
        timeoutMs,
        isFailure,
        enqueuedAt: now,
        resolve,
        reject,
        onQueuedAbort: null,
      }

      if (canStartImmediately) {
        this.#startTask(lane, task)
        return
      }

      if (signal) {
        task.onQueuedAbort = () => {
          const queue = lane.queues[task.priority]
          const index = queue.indexOf(task)
          if (index === -1) return
          queue.splice(index, 1)
          task.onQueuedAbort = null
          if (task.isCircuitProbe) this.#rollbackCircuitProbe(task.circuitKey)
          lane.aborted++
          task.reject(createAbortError(signal.reason))
          this.#drain(lane)
        }
        signal.addEventListener('abort', task.onQueuedAbort, { once: true })
      }

      lane.queues[priority].push(task)
    })
  }

  /**
   * Convenience alias for `schedule`.
   */
  run(laneOrConfig, fnArg, optionsArg) {
    return this.schedule(laneOrConfig, fnArg, optionsArg)
  }

  #findNextRunnableTask(lane) {
    for (let prio = 0; prio <= 1; prio++) {
      const queue = lane.queues[prio]
      for (let i = 0; i < queue.length; i++) {
        const candidate = queue[i]
        if (!candidate.mutexKey || !this.#lockedMutexes.has(candidate.mutexKey)) {
          queue.splice(i, 1)
          if (candidate.signal && candidate.onQueuedAbort) {
            candidate.signal.removeEventListener('abort', candidate.onQueuedAbort)
            candidate.onQueuedAbort = null
          }
          return candidate
        }
      }
    }
    return null
  }

  #drain(lane) {
    while (lane.active < lane.maxConcurrency) {
      const next = this.#findNextRunnableTask(lane)
      if (!next) break
      this.#startTask(lane, next)
    }
  }

  #drainAllWaitingLanes(excludeLane) {
    for (const other of this.#lanes.values()) {
      if (other === excludeLane) continue
      if (other.queues[0].length > 0 || other.queues[1].length > 0) {
        this.#drain(other)
      }
    }
  }

  #startTask(lane, task) {
    lane.active++
    if (task.mutexKey) {
      this.#lockedMutexes.add(task.mutexKey)
    }

    const startedAt = this.#time()
    const waitMs = Math.max(0, startedAt - task.enqueuedAt)
    lane.waitBuffer.push(waitMs)

    const controller = new AbortController()
    let abortedByCaller = false
    let timedOut = false
    let timeoutTimer = null
    let settled = false

    const onRunAbort = () => {
      abortedByCaller = true
      controller.abort(createAbortError(task.signal.reason))
    }

    if (task.signal) {
      if (task.signal.aborted) {
        onRunAbort()
      } else {
        task.signal.addEventListener('abort', onRunAbort, { once: true })
      }
    }

    const finalize = (outcome, payload) => {
      if (settled) return
      settled = true
      if (timeoutTimer !== null) {
        clearTimeout(timeoutTimer)
        timeoutTimer = null
      }
      if (task.signal) {
        task.signal.removeEventListener('abort', onRunAbort)
      }

      const finishedAt = this.#time()
      const runMs = Math.max(0, finishedAt - startedAt)
      lane.runBuffer.push(runMs)

      lane.active = Math.max(0, lane.active - 1)
      const releasedMutex = task.mutexKey
      if (releasedMutex) {
        this.#lockedMutexes.delete(releasedMutex)
      }

      if (outcome === 'resolved') {
        const treatedAsFailure = task.isFailure ? Boolean(task.isFailure(payload)) : false
        if (treatedAsFailure) {
          lane.failed++
          this.#recordCircuitFailure(task.circuitKey, new Error('Task reported failure'), finishedAt)
        } else {
          lane.completed++
          this.#recordCircuitSuccess(task.circuitKey)
        }
        this.#drain(lane)
        if (releasedMutex) this.#drainAllWaitingLanes(lane)
        task.resolve(payload)
        return
      }

      // outcome === 'rejected'
      const err = payload
      if (timedOut) {
        lane.failed++
        this.#recordCircuitFailure(task.circuitKey, err, finishedAt)
      } else if (abortedByCaller || isAbortError(err)) {
        lane.aborted++
        if (task.isCircuitProbe) this.#rollbackCircuitProbe(task.circuitKey)
      } else {
        lane.failed++
        this.#recordCircuitFailure(task.circuitKey, err, finishedAt)
      }

      this.#drain(lane)
      if (releasedMutex) this.#drainAllWaitingLanes(lane)
      task.reject(err)
    }

    if (task.timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true
        const timeoutErr = new SchedulerTimeoutError(task.timeoutMs)
        controller.abort(timeoutErr)
        finalize('rejected', timeoutErr)
      }, task.timeoutMs)
      timeoutTimer.unref?.()
    }

    Promise.resolve()
      .then(() => task.fn(controller.signal))
      .then(
        (value) => finalize('resolved', value),
        (error) => finalize('rejected', error),
      )
  }

  /**
   * Inspect circuit breaker state for a given key.
   *
   * @param {string} circuitKey
   */
  getCircuitState(circuitKey) {
    const rec = this.#circuits.get(circuitKey)
    const now = this.#time()
    if (!rec) {
      return {
        key: circuitKey,
        state: 'closed',
        failures: 0,
        openCount: 0,
        openUntil: 0,
        retryAfterMs: 0,
        lastError: null,
      }
    }
    const effectiveState = rec.state === 'open' && now >= rec.openUntil ? 'half-open' : rec.state
    const retryAfterMs = rec.state === 'open' ? Math.max(0, rec.openUntil - now) : 0
    return {
      key: rec.key,
      state: effectiveState,
      failures: rec.failures,
      openCount: rec.openCount,
      openUntil: rec.openUntil,
      retryAfterMs,
      lastError: rec.lastError,
    }
  }

  /**
   * Reset a specific circuit breaker key, or all circuits when omitted.
   *
   * @param {string} [circuitKey]
   */
  resetCircuit(circuitKey) {
    if (typeof circuitKey === 'string' && circuitKey.length > 0) {
      this.#circuits.delete(circuitKey)
      return
    }
    this.#circuits.clear()
  }

  /**
   * Snapshot per-lane concurrency, queue, error, latency percentiles, and active open/half-open circuits.
   */
  stats() {
    const now = this.#time()
    const lanes = {}
    for (const [name, lane] of this.#lanes) {
      lanes[name] = {
        active: lane.active,
        queued: lane.queues[0].length + lane.queues[1].length,
        maxConcurrency: lane.maxConcurrency,
        maxQueue: lane.maxQueue,
        completed: lane.completed,
        rejected: lane.rejected,
        aborted: lane.aborted,
        failed: lane.failed,
        waitP50Ms: lane.waitBuffer.percentile(50),
        waitP90Ms: lane.waitBuffer.percentile(90),
        waitP99Ms: lane.waitBuffer.percentile(99),
        runP50Ms: lane.runBuffer.percentile(50),
        runP90Ms: lane.runBuffer.percentile(90),
        runP99Ms: lane.runBuffer.percentile(99),
      }
    }

    const openCircuits = []
    for (const rec of this.#circuits.values()) {
      if (rec.state === 'closed') continue
      const effectiveState = rec.state === 'open' && now >= rec.openUntil ? 'half-open' : rec.state
      const retryAfterMs = rec.state === 'open' ? Math.max(0, rec.openUntil - now) : 0
      openCircuits.push({
        key: rec.key,
        state: effectiveState,
        failures: rec.failures,
        openCount: rec.openCount,
        openUntil: rec.openUntil,
        retryAfterMs,
        lastError: rec.lastError,
      })
    }

    return { lanes, openCircuits }
  }
}
