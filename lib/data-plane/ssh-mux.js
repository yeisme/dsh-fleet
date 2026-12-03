import os from 'node:os'
import nodeFs from 'node:fs'
import path from 'node:path'
import { runProcess } from '../core/proc.js'
import { fleetDataPath } from '../core/fleet-paths.js'

const DEFAULT_PERSIST_SEC = 300
const DEFAULT_DIR_MODE = 0o700
const DEFAULT_KEEPALIVE_INTERVAL_MS = 60_000
const DEFAULT_MIN_REWARM_INTERVAL_MS = 30_000
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 3
const DEFAULT_MAX_TARGETS_PER_TICK = 8

function resultOk(result) { return result?.ok === true || result?.code === 0 }

export class SshMux {
  #home
  #platform
  #run
  #sshBin
  #persistSec
  #fs
  #uid
  #now
  #dir
  #enabled = true
  #reason = null
  #masters = new Map()
  #metrics = {
    checks: 0,
    hits: 0,
    misses: 0,
    rewarms: 0,
  }
  #keepaliveTimer = null
  #keepaliveRunning = false
  #keepaliveOpts = null
  #keepaliveBackoff = new Map()

  constructor(options = {}) {
    const {
      home = os.homedir(),
      controlDir = null,
      env = process.env,
      platform = process.platform,
      run = runProcess,
      sshBin = 'ssh',
      persistSec = DEFAULT_PERSIST_SEC,
      fs = nodeFs,
      uid = process.getuid?.(),
      now = Date.now,
    } = options ?? {}
    this.#home = typeof home === 'string' && home ? home : os.homedir()
    this.#platform = platform
    this.#run = typeof run === 'function' ? run : runProcess
    this.#sshBin = typeof sshBin === 'string' && sshBin ? sshBin : 'ssh'
    this.#persistSec = Number.isFinite(persistSec) && persistSec > 0 ? Math.floor(persistSec) : DEFAULT_PERSIST_SEC
    this.#fs = fs ?? nodeFs
    this.#uid = Number.isInteger(uid) ? uid : process.getuid?.()
    this.#now = typeof now === 'function' ? now : Date.now
    this.#dir = typeof controlDir === 'string' && controlDir.trim()
      ? path.resolve(controlDir.trim())
      : fleetDataPath('ssh', {
        env: options?.home !== undefined && options?.env === undefined ? {} : env,
        home: this.#home,
      })
  }

  #time() {
    const value = Number(this.#now())
    return Number.isFinite(value) ? value : Date.now()
  }

  ensureDir() {
    if (this.#platform === 'win32') { this.#enabled = false; this.#reason = 'unsupported-platform'; return false }
    try {
      this.#fs.mkdirSync(this.#dir, { recursive: true, mode: DEFAULT_DIR_MODE })
      this.#fs.chmodSync(this.#dir, DEFAULT_DIR_MODE)
      const stat = this.#fs.lstatSync(this.#dir)
      if (!stat.isDirectory() || (this.#uid !== undefined && this.#uid !== null && stat.uid !== this.#uid)) {
        this.#enabled = false; this.#reason = 'control-dir-unsafe'; return false
      }
      this.#enabled = true
      this.#reason = null
      return true
    } catch {
      this.#enabled = false
      this.#reason = 'control-dir-unsafe'
      return false
    }
  }

  controlPath() {
    if (!this.#enabled || this.#platform === 'win32') return null
    const value = path.join(this.#dir, '%C')
    if (Buffer.byteLength(value) > 100) return null
    return value
  }

  args(target, purpose = 'exec') {
    if (typeof target !== 'string' || target.length === 0) throw new TypeError('target is required')
    const p = String(purpose)
    const control = this.controlPath()
    if (p === 'probe' || p === 'tunnel' || !control) {
      if (p === 'interactive') return ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'ControlMaster=no', '-o', `ControlPath=${control ?? 'none'}`]
      return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ControlMaster=no', '-o', 'ControlPath=none']
    }
    if (p === 'interactive') return ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'ControlMaster=no', '-o', `ControlPath=${control}`]
    return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'ControlMaster=auto', '-o', `ControlPath=${control}`, '-o', `ControlPersist=${this.#persistSec}s`]
  }

  async check(target) {
    const control = this.controlPath()
    if (!control) return { alive: false, pid: null }
    this.#metrics.checks += 1
    const result = await this.#run([this.#sshBin, '-O', 'check', '-o', `ControlPath=${control}`, target], { shell: false, timeoutMs: 5000 })
    const text = `${result?.stdout ?? ''} ${result?.stderr ?? ''}`
    const pid = Number(text.match(/pid[= ](\d+)/i)?.[1] ?? text.match(/master running (pid (\d+))/i)?.[1] ?? NaN)
    const alive = resultOk(result)
    if (alive) this.#metrics.hits += 1
    else this.#metrics.misses += 1
    const state = { alive, pid: Number.isInteger(pid) ? pid : null, checkedAt: this.#time(), target }
    this.#masters.set(target, state)
    return { alive: state.alive, pid: state.pid }
  }

  async #spawnMaster(target, control, timeoutMs) {
    this.#metrics.rewarms += 1
    const result = await this.#run(
      [this.#sshBin, '-o', 'ControlMaster=yes', '-o', `ControlPersist=${this.#persistSec}s`, '-o', 'BatchMode=yes', '-o', `ControlPath=${control}`, '-fN', target],
      { shell: false, timeoutMs },
    )
    const checked = await this.check(target)
    return { ok: resultOk(result) && checked.alive, alive: checked.alive, reused: false, pid: checked.pid, code: result?.code ?? null }
  }

  async warm(target, { timeoutMs = 4000 } = {}) {
    const control = this.controlPath()
    if (!control) return { ok: false, alive: false, reused: false, reason: this.#reason ?? 'control-disabled' } // hard-rule-ignore
    const current = await this.check(target)
    if (current.alive) {
      this.#keepaliveBackoff.delete(target)
      return { ok: true, alive: true, reused: true, pid: current.pid }
    }
    const outcome = await this.#spawnMaster(target, control, timeoutMs)
    if (outcome.alive) this.#keepaliveBackoff.delete(target)
    return outcome
  }

  async exit(target) {
    const control = this.controlPath()
    if (!control) return { ok: false, closed: false }
    const result = await this.#run([this.#sshBin, '-O', 'exit', '-o', `ControlPath=${control}`, target], { shell: false, timeoutMs: 5000 })
    this.#masters.delete(target)
    this.#keepaliveBackoff.delete(target)
    return { ok: resultOk(result), closed: resultOk(result), code: result?.code ?? null }
  }

  /**
   * Execute one bounded, rate-limited keepalive & re-warm sweep across tracked/configured SSH targets.
   * Unreachable hosts back off exponentially so they never trigger connection storms.
   */
  async runKeepaliveTick(opts = {}) {
    if (this.#keepaliveRunning) return { skipped: true, checked: 0, rewarmed: 0 }
    const control = this.controlPath()
    if (!control) return { skipped: true, checked: 0, rewarmed: 0 }

    const effective = { ...(this.#keepaliveOpts ?? {}), ...opts }
    const minRewarmIntervalMs = Number.isFinite(effective.minRewarmIntervalMs) && effective.minRewarmIntervalMs >= 0
      ? effective.minRewarmIntervalMs
      : DEFAULT_MIN_REWARM_INTERVAL_MS
    const maxConsecutiveFailures = Number.isInteger(effective.maxConsecutiveFailures) && effective.maxConsecutiveFailures >= 1
      ? effective.maxConsecutiveFailures
      : DEFAULT_MAX_CONSECUTIVE_FAILURES
    const maxTargetsPerTick = Number.isInteger(effective.maxTargetsPerTick) && effective.maxTargetsPerTick >= 1
      ? effective.maxTargetsPerTick
      : DEFAULT_MAX_TARGETS_PER_TICK
    const timeoutMs = Number.isFinite(effective.timeoutMs) && effective.timeoutMs > 0 ? effective.timeoutMs : 4000

    const rawTargets = typeof effective.targets === 'function'
      ? effective.targets()
      : (Array.isArray(effective.targets) ? effective.targets : [...this.#masters.keys()])
    const uniqueTargets = [...new Set((Array.isArray(rawTargets) ? rawTargets : []).filter((t) => typeof t === 'string' && t.trim() !== ''))]
      .slice(0, maxTargetsPerTick)

    this.#keepaliveRunning = true
    let checked = 0
    let rewarmed = 0
    try {
      for (const target of uniqueTargets) {
        const now = this.#time()
        const state = this.#keepaliveBackoff.get(target) ?? { consecutiveFailures: 0, nextEligibleAt: 0, lastRewarmAt: 0 }
        if (now < state.nextEligibleAt) continue

        checked += 1
        const status = await this.check(target)
        if (status.alive) {
          this.#keepaliveBackoff.delete(target)
          continue
        }

        const withinRateLimit = state.lastRewarmAt === 0 || (now - state.lastRewarmAt >= minRewarmIntervalMs)
        if (withinRateLimit && state.consecutiveFailures < maxConsecutiveFailures) {
          rewarmed += 1
          const res = await this.#spawnMaster(target, control, timeoutMs)
          if (res.alive) {
            this.#keepaliveBackoff.delete(target)
            continue
          }
          const failures = state.consecutiveFailures + 1
          const cooldown = minRewarmIntervalMs * (2 ** Math.min(failures, 5))
          this.#keepaliveBackoff.set(target, {
            consecutiveFailures: failures,
            lastRewarmAt: now,
            nextEligibleAt: now + cooldown,
          })
        } else {
          const failures = state.consecutiveFailures + 1
          const cooldown = minRewarmIntervalMs * (2 ** Math.min(failures, 5))
          this.#keepaliveBackoff.set(target, {
            consecutiveFailures: failures,
            lastRewarmAt: state.lastRewarmAt,
            nextEligibleAt: now + cooldown,
          })
        }
      }
      return { skipped: false, checked, rewarmed }
    } finally {
      this.#keepaliveRunning = false
    }
  }

  /**
   * Start bounded periodic ControlMaster keepalive/re-warm timer (unref'd so it never holds Node open).
   */
  startKeepalive({
    targets = null,
    intervalMs = DEFAULT_KEEPALIVE_INTERVAL_MS,
    minRewarmIntervalMs = DEFAULT_MIN_REWARM_INTERVAL_MS,
    maxConsecutiveFailures = DEFAULT_MAX_CONSECUTIVE_FAILURES,
    maxTargetsPerTick = DEFAULT_MAX_TARGETS_PER_TICK,
    timeoutMs = 4000,
    immediate = false,
  } = {}) {
    this.stopKeepalive()
    const effectiveInterval = Number.isFinite(intervalMs) && intervalMs >= 10 ? Math.floor(intervalMs) : DEFAULT_KEEPALIVE_INTERVAL_MS
    this.#keepaliveOpts = {
      targets,
      minRewarmIntervalMs,
      maxConsecutiveFailures,
      maxTargetsPerTick,
      timeoutMs,
    }
    this.#keepaliveTimer = setInterval(() => {
      void this.runKeepaliveTick().catch(() => {})
    }, effectiveInterval)
    this.#keepaliveTimer.unref?.()
    if (immediate) {
      void this.runKeepaliveTick().catch(() => {})
    }
    return true
  }

  stopKeepalive() {
    if (this.#keepaliveTimer !== null) {
      clearInterval(this.#keepaliveTimer)
      this.#keepaliveTimer = null
    }
    this.#keepaliveOpts = null
  }

  getStats() {
    const masters = [...this.#masters.entries()].map(([target, value]) => ({
      label: target,
      target,
      alive: value.alive,
      pid: value.pid,
      checkedAt: value.checkedAt,
    }))
    const activeControls = masters.filter((entry) => entry.alive).length
    return {
      enabled: this.#enabled && this.controlPath() !== null,
      dir: '~/.dsh/fleet/ssh',
      persistSec: this.#persistSec,
      ...(this.#reason ? { reason: this.#reason } : {}),
      checks: this.#metrics.checks,
      hits: this.#metrics.hits,
      misses: this.#metrics.misses,
      rewarms: this.#metrics.rewarms,
      activeControls,
      keepaliveActive: this.#keepaliveTimer !== null,
      masters,
    }
  }

  stats() {
    return this.getStats()
  }
}
