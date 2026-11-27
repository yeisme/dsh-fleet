/**
 * Machine discovery and local preference persistence for Remote Herdr Federation.
 *
 * Security & product invariants:
 *  - Zero shell execution: `herdr machine list --json` and `herdr machine status --json` always run via
 *    `spawn(..., { shell: false })` with strict timeouts and non-interactive SSH environment variables.
 *  - Opt-in by default: discovered machines ALWAYS default to `fleetEnabled: false` (no SSH tunnel is ever
 *    opened until explicitly toggled on or `connect-all` is invoked).
 *  - Labels and SSH targets are strictly validated against CLI flag injection and path traversal.
 *  - Preferences persist atomically (`tmp` + `fsync` + `rename`) to `~/.dsh/fleet/machines.json` (or `configPath`).
 */
import { spawn as nodeSpawn } from 'node:child_process'
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { discoverBinary } from './discover.js'
import { HttpError } from '../security.js'

export const MACHINE_LABEL_RE = /^[a-zA-Z0-9._-]{1,40}$/
export const SSH_TARGET_RE = /^[a-zA-Z0-9._@:[\]-]{1,255}$/
export const SESSION_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/
export const DEFAULT_COMMAND_TIMEOUT_MS = 5000
export const DEFAULT_STATUS_TIMEOUT_MS = 15_000

const MAX_CONFIG_BYTES = 1024 * 1024
const MAX_OUTPUT_BYTES = 512 * 1024
const RESERVED_LABELS = new Set(['local'])

let tempSeq = 0

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export function defaultMachinesConfigPath(home = os.homedir()) {
  return path.join(home, '.dsh', 'fleet', 'machines.json')
}

export function nonInteractiveEnv(baseEnv = process.env) {
  return {
    ...baseEnv,
    SSH_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    GIT_TERMINAL_PROMPT: '0',
    DISPLAY: '',
  }
}

export function isValidMachineLabel(label) {
  if (typeof label !== 'string' || !MACHINE_LABEL_RE.test(label)) return false
  if (label.startsWith('-')) return false
  if (label === '.' || label === '..' || label.includes('..')) return false
  return true
}

export function assertValidMachineLabel(label, { rejectReserved = false } = {}) {
  if (!isValidMachineLabel(label)) {
    throw new HttpError(400, 'invalid-request', 'label must match ^[a-zA-Z0-9._-]{1,40}$ and must not start with "-" or contain "..".')
  }
  if (rejectReserved && RESERVED_LABELS.has(label.toLowerCase())) {
    throw new HttpError(400, 'invalid-request', 'label "local" is reserved.')
  }
  return label
}

export function isValidSshTarget(target) {
  if (typeof target !== 'string') return false
  const trimmed = target.trim()
  if (trimmed === '' || trimmed !== target) return false
  if (trimmed.startsWith('-')) return false
  if (trimmed.includes('..') && trimmed.includes('/')) return false
  return SSH_TARGET_RE.test(trimmed)
}

export function assertValidSshTarget(target) {
  if (!isValidSshTarget(target)) {
    throw new HttpError(400, 'invalid-request', 'target must be a valid SSH host or user@host without leading "-" or whitespace.')
  }
  return target
}

export function isValidSessionName(session) {
  if (session === null || session === undefined || session === '') return true
  if (typeof session !== 'string') return false
  if (session.startsWith('-') || session === '.' || session === '..' || session.includes('..')) return false
  return SESSION_NAME_RE.test(session)
}

export function assertValidSessionName(session) {
  if (session === null || session === undefined || session === '') return null
  if (!isValidSessionName(session)) {
    throw new HttpError(400, 'invalid-request', 'session must match ^[a-zA-Z0-9._-]{1,64}$ and must not start with "-" or contain "..".')
  }
  return session
}

/**
 * Default safe command runner: always `shell: false`, non-interactive env, bounded output, strict timeout.
 *
 * @param {string} cmd
 * @param {string[]} [args]
 * @param {{ timeoutMs?: number, env?: object, cwd?: string, spawn?: Function }} [options]
 * @returns {Promise<{ ok: boolean, code: number | null, stdout: string, stderr: string, timedOut: boolean, error: Error | null }>}
 */
export function defaultCommandRunner(
  cmd,
  args = [],
  { timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS, env = process.env, cwd, spawn = nodeSpawn } = {},
) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(cmd, args, {
        cwd,
        env: nonInteractiveEnv(env),
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({ ok: false, code: null, stdout: '', stderr: String(error?.message ?? error), timedOut: false, error })
      return
    }

    const outChunks = []
    const errChunks = []
    let outBytes = 0
    let errBytes = 0
    let settled = false
    let timedOut = false
    let killTimer = null

    const append = (chunks, currentBytes, chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      if (currentBytes >= MAX_OUTPUT_BYTES) return currentBytes
      const remaining = MAX_OUTPUT_BYTES - currentBytes
      chunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf)
      return currentBytes + Math.min(buf.length, remaining)
    }

    const finish = (code, error = null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(killTimer)
      const stdout = Buffer.concat(outChunks).toString('utf8')
      const stderr = Buffer.concat(errChunks).toString('utf8')
      resolve({ ok: code === 0 && !timedOut && error === null, code, stdout, stderr, timedOut, error })
    }

    const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_COMMAND_TIMEOUT_MS
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGTERM') } catch { /* already exited */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* already exited */ }
      }, 1000)
      killTimer.unref?.()
      finish(null, Object.assign(new Error(`command timed out after ${limit}ms`), { code: 'ETIMEDOUT' }))
    }, limit)
    timer.unref?.()

    child.stdout?.on('data', (chunk) => { outBytes = append(outChunks, outBytes, chunk) })
    child.stderr?.on('data', (chunk) => { errBytes = append(errChunks, errBytes, chunk) })
    child.once('error', (error) => finish(null, error))
    child.once('close', (code) => finish(code, null))
  })
}

async function invokeRunner(runner, cmd, args, options) {
  const result = await runner(cmd, args, { ...options, shell: false })
  if (typeof result === 'string') {
    return { ok: true, code: 0, stdout: result, stderr: '', timedOut: false, error: null }
  }
  if (!isPlainObject(result)) {
    return { ok: false, code: 1, stdout: '', stderr: '', timedOut: false, error: null }
  }
  const code = typeof result.code === 'number' ? result.code : (result.ok === true ? 0 : 1)
  const ok = typeof result.ok === 'boolean' ? result.ok : code === 0
  return {
    ok,
    code,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    stderr: typeof result.stderr === 'string' ? result.stderr : '',
    timedOut: result.timedOut === true,
    error: result.error ?? null,
  }
}

function extractListArray(parsed) {
  if (Array.isArray(parsed)) return parsed
  if (!isPlainObject(parsed)) return []
  if (Array.isArray(parsed.machines)) return parsed.machines
  if (Array.isArray(parsed.items)) return parsed.items
  if (Array.isArray(parsed.results)) return parsed.results
  return []
}

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return null
}

function finiteNonNeg(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null
}

function normalizeDiscoveredEntry(raw) {
  if (!isPlainObject(raw)) return null
  const label = firstNonEmpty(raw.label, raw.name, raw.id)
  if (!label || !isValidMachineLabel(label) || RESERVED_LABELS.has(label.toLowerCase())) return null
  const id = firstNonEmpty(raw.id, label) ?? label
  const target = firstNonEmpty(raw.target, raw.ssh_target, raw.sshTarget, raw.destination, raw.host, raw.address) ?? label
  const sessionRaw = firstNonEmpty(raw.session, raw.session_name, raw.sessionName)
  const session = sessionRaw && isValidSessionName(sessionRaw) ? sessionRaw : null
  const platform = firstNonEmpty(raw.platform, raw.os, raw.remote_os, raw.remoteOs)
  const socketPath = firstNonEmpty(raw.socket_path, raw.socketPath, raw.remote_socket, raw.remoteSocket)
  const reachable = typeof raw.reachable === 'boolean'
    ? raw.reachable
    : typeof raw.online === 'boolean'
      ? raw.online
      : typeof raw.connected === 'boolean'
        ? raw.connected
        : typeof raw.ok === 'boolean'
          ? raw.ok
          : null
  const latencyMs = finiteNonNeg(raw.latency_ms ?? raw.latencyMs ?? raw.rtt_ms ?? raw.rttMs)
  const lastError = firstNonEmpty(raw.error, raw.last_error, raw.lastError, raw.reason)

  return {
    id,
    label,
    target,
    session,
    platform,
    socketPath,
    reachable,
    latencyMs,
    lastError,
  }
}

function normalizeStatusEntry(raw) {
  if (!isPlainObject(raw)) return null
  const label = firstNonEmpty(raw.label, raw.name, raw.id)
  const id = firstNonEmpty(raw.id, label)
  if (!label && !id) return null
  const reachable = typeof raw.reachable === 'boolean'
    ? raw.reachable
    : typeof raw.online === 'boolean'
      ? raw.online
      : typeof raw.connected === 'boolean'
        ? raw.connected
        : typeof raw.ok === 'boolean'
          ? raw.ok
          : raw.status === 'ok' || raw.status === 'reachable' || raw.status === 'connected' || raw.status === 'online'
            ? true
            : raw.status === 'offline' || raw.status === 'unreachable' || raw.status === 'error'
              ? false
              : null
  const latencyMs = finiteNonNeg(raw.latency_ms ?? raw.latencyMs ?? raw.rtt_ms ?? raw.rttMs)
  const lastError = reachable === true ? null : firstNonEmpty(raw.error, raw.last_error, raw.lastError, raw.message, raw.reason)
  const socketPath = firstNonEmpty(raw.socket_path, raw.socketPath, raw.server?.socket_path, raw.server?.socketPath)
  const platform = firstNonEmpty(raw.platform, raw.os, raw.remote_os, raw.remoteOs)
  const target = firstNonEmpty(raw.target, raw.ssh_target, raw.sshTarget, raw.destination, raw.host)
  const sessionRaw = firstNonEmpty(raw.session, raw.session_name, raw.sessionName)
  const session = sessionRaw && isValidSessionName(sessionRaw) ? sessionRaw : null
  return { id, label, target, session, reachable, latencyMs, lastError, socketPath, platform }
}

function parseJsonSafe(text) {
  if (typeof text !== 'string' || text.trim() === '') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function sanitizePreferenceEntry(raw) {
  if (!isPlainObject(raw)) return null
  const entry = {
    fleetEnabled: raw.fleetEnabled === true,
    readOnly: raw.readOnly === true,
  }
  if (typeof raw.customTarget === 'string' && isValidSshTarget(raw.customTarget)) {
    entry.customTarget = raw.customTarget
  }
  if (typeof raw.session === 'string' && raw.session !== '' && isValidSessionName(raw.session)) {
    entry.session = raw.session
  }
  return entry
}

function atomicWriteFileSync(filePath, content) {
  const tempPath = `${filePath}.tmp-${process.pid}-${(tempSeq += 1)}`
  let fd = null
  try {
    mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
    fd = openSync(tempPath, 'wx', 0o600)
    writeSync(fd, content)
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    renameSync(tempPath, filePath)
  } catch (error) {
    if (fd !== null) {
      try { closeSync(fd) } catch { /* ignore */ }
    }
    try { rmSync(tempPath, { force: true }) } catch { /* ignore */ }
    throw new Error(`could not save ${path.basename(filePath)} (${error?.code ?? 'error'})`)
  }
}

export class MachineRegistry {
  #configPath
  #runner
  #herdrBin
  #timeoutMs
  #statusTimeoutMs
  #env
  #preferences = new Map() // label -> { fleetEnabled, readOnly, customTarget?, session? }
  #discovered = new Map()  // label -> discovered entry
  #hasDiscovered = false
  #lastDiscoveryError = null

  /**
   * @param {object} [options]
   * @param {string} [options.configPath] path to `machines.json` (defaults to `~/.dsh/fleet/machines.json`)
   * @param {Function} [options.runner] injectable `(cmd, args, opts) => Promise<{ code, stdout, stderr }>`
   * @param {string} [options.herdrBin] explicit herdr binary path
   * @param {number} [options.timeoutMs=5000] strict per-command timeout in ms
   * @param {number} [options.statusTimeoutMs] timeout in ms for `herdr machine status --json`
   * @param {object} [options.env] environment variables passed to runner
   */
  constructor({
    configPath = defaultMachinesConfigPath(),
    runner = defaultCommandRunner,
    herdrBin = null,
    timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
    statusTimeoutMs = null,
    env = process.env,
  } = {}) {
    this.#configPath = configPath
    this.#runner = typeof runner === 'function' ? runner : defaultCommandRunner
    this.#herdrBin = herdrBin
    this.#timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_COMMAND_TIMEOUT_MS
    this.#statusTimeoutMs = Number.isFinite(statusTimeoutMs) && statusTimeoutMs > 0
      ? Math.floor(statusTimeoutMs)
      : (timeoutMs === DEFAULT_COMMAND_TIMEOUT_MS ? DEFAULT_STATUS_TIMEOUT_MS : this.#timeoutMs)
    this.#env = env
    this.loadPreferences()
  }

  get configPath() { return this.#configPath }
  get hasDiscovered() { return this.#hasDiscovered }
  get lastDiscoveryError() { return this.#lastDiscoveryError }

  #resolveHerdrBin() {
    if (typeof this.#herdrBin === 'string' && this.#herdrBin !== '') return this.#herdrBin
    const found = discoverBinary(null, { env: this.#env })
    return found.binaryPath ?? 'herdr'
  }

  /** Load preferences from `configPath`. Missing or corrupt files fail safe to an empty preference map. */
  loadPreferences() {
    this.#preferences.clear()
    let rawText
    try {
      const info = statSync(this.#configPath, { throwIfNoEntry: false })
      if (info === undefined || !info.isFile() || info.size > MAX_CONFIG_BYTES) return this.getPreferencesSnapshot()
      rawText = readFileSync(this.#configPath, 'utf8')
    } catch {
      return this.getPreferencesSnapshot()
    }
    const parsed = parseJsonSafe(rawText)
    const table = isPlainObject(parsed?.machines) ? parsed.machines : null
    if (!table) return this.getPreferencesSnapshot()
    for (const [label, value] of Object.entries(table)) {
      if (!isValidMachineLabel(label) || RESERVED_LABELS.has(label.toLowerCase())) continue
      const clean = sanitizePreferenceEntry(value)
      if (clean) this.#preferences.set(label, clean)
    }
    return this.getPreferencesSnapshot()
  }

  getPreferencesSnapshot() {
    const machines = {}
    for (const label of [...this.#preferences.keys()].sort()) {
      const entry = this.#preferences.get(label)
      const out = {
        fleetEnabled: entry.fleetEnabled === true,
        readOnly: entry.readOnly === true,
      }
      if (entry.customTarget !== undefined) out.customTarget = entry.customTarget
      if (entry.session !== undefined) out.session = entry.session
      machines[label] = out
    }
    return { machines }
  }

  /** Atomically write preferences to disk (`tmp` + `fsync` + `rename`). */
  savePreferences() {
    const body = `${JSON.stringify(this.getPreferencesSnapshot(), null, 2)}\n`
    atomicWriteFileSync(this.#configPath, body)
  }

  /**
   * Discover saved SSH machines from `herdr machine list --json` and optionally probe reachability via
   * `herdr machine status --json` (non-interactive, `shell: false`, strict timeout).
   * Newly discovered machines ALWAYS default to `fleetEnabled: false`.
   */
  async discover({ checkStatus = true } = {}) {
    const bin = this.#resolveHerdrBin()
    const runOpts = { timeoutMs: this.#timeoutMs, env: this.#env }
    const nextDiscovered = new Map()
    this.#lastDiscoveryError = null

    const listRes = await invokeRunner(this.#runner, bin, ['machine', 'list', '--json'], runOpts)
    if (listRes.ok) {
      const parsed = parseJsonSafe(listRes.stdout)
      for (const raw of extractListArray(parsed)) {
        const entry = normalizeDiscoveredEntry(raw)
        if (entry) nextDiscovered.set(entry.label, entry)
      }
      // Publish discovered machines immediately so callers do not see an empty list while slow SSH status probes run.
      this.#discovered = new Map(nextDiscovered)
      this.#hasDiscovered = true
    } else {
      const reason = firstNonEmpty(listRes.stderr.split('\n')[0], listRes.error?.message) ?? 'herdr machine list failed'
      this.#lastDiscoveryError = reason
    }

    if (checkStatus) {
      const statusRes = await invokeRunner(
        this.#runner,
        bin,
        ['machine', 'status', '--json'],
        { timeoutMs: this.#statusTimeoutMs, env: this.#env },
      )
      if (statusRes.ok) {
        const parsed = parseJsonSafe(statusRes.stdout)
        for (const raw of extractListArray(parsed)) {
          const st = normalizeStatusEntry(raw)
          if (!st) continue
          let match = st.label ? nextDiscovered.get(st.label) : null
          if (!match && st.id) {
            for (const candidate of nextDiscovered.values()) {
              if (candidate.id === st.id) { match = candidate; break }
            }
          }
          if (match) {
            if (st.reachable !== null) match.reachable = st.reachable
            if (st.latencyMs !== null) match.latencyMs = st.latencyMs
            if (st.lastError !== null || st.reachable === true) match.lastError = st.lastError
            if (st.socketPath !== null) match.socketPath = st.socketPath
            if (st.platform !== null) match.platform = st.platform
          } else if (st.label && isValidMachineLabel(st.label) && !RESERVED_LABELS.has(st.label.toLowerCase())) {
            nextDiscovered.set(st.label, {
              id: st.id ?? st.label,
              label: st.label,
              target: st.target ?? st.label,
              session: st.session,
              platform: st.platform,
              socketPath: st.socketPath,
              reachable: st.reachable,
              latencyMs: st.latencyMs,
              lastError: st.lastError,
            })
          }
        }
      } else if (!this.#lastDiscoveryError && statusRes.timedOut) {
        this.#lastDiscoveryError = 'herdr machine status timed out'
      }
    }

    this.#discovered = nextDiscovered
    this.#hasDiscovered = true
    return this.list()
  }

  #buildRecord(label, discoveredEntry, prefEntry) {
    const discovered = discoveredEntry !== null
    const id = discoveredEntry?.id ?? label
    const target = prefEntry?.customTarget ?? discoveredEntry?.target ?? label
    const session = prefEntry?.session ?? discoveredEntry?.session ?? null
    return {
      id,
      label,
      target,
      session,
      discovered,
      reachable: discoveredEntry?.reachable ?? null,
      latencyMs: discoveredEntry?.latencyMs ?? null,
      fleetEnabled: prefEntry?.fleetEnabled === true,
      readOnly: prefEntry?.readOnly === true,
      platform: discoveredEntry?.platform ?? null,
      socketPath: discoveredEntry?.socketPath ?? null,
      lastError: discoveredEntry?.lastError ?? null,
    }
  }

  /** Return all merged machines (discovered + custom), deterministically ordered. */
  list() {
    const labels = new Set([...this.#discovered.keys(), ...this.#preferences.keys()])
    const out = []
    for (const label of labels) {
      const discoveredEntry = this.#discovered.get(label) ?? null
      const prefEntry = this.#preferences.get(label) ?? null
      if (!discoveredEntry && !prefEntry?.customTarget) continue
      out.push(this.#buildRecord(label, discoveredEntry, prefEntry))
    }
    return out
  }

  /** Get one merged machine record by label, or null if unknown. */
  get(label) {
    if (!isValidMachineLabel(label)) return null
    const discoveredEntry = this.#discovered.get(label) ?? null
    const prefEntry = this.#preferences.get(label) ?? null
    if (!discoveredEntry && !prefEntry?.customTarget) return null
    return this.#buildRecord(label, discoveredEntry, prefEntry)
  }

  /** Toggle `fleetEnabled` and/or `readOnly` for an existing discovered or custom machine and persist atomically. */
  toggle(label, { fleetEnabled, readOnly } = {}) {
    assertValidMachineLabel(label, { rejectReserved: true })
    const existing = this.get(label)
    if (!existing) {
      throw new HttpError(404, 'unknown-machine', `Unknown machine "${label}".`)
    }
    if (fleetEnabled !== undefined && typeof fleetEnabled !== 'boolean') {
      throw new HttpError(400, 'invalid-request', 'fleetEnabled must be a boolean.')
    }
    if (readOnly !== undefined && typeof readOnly !== 'boolean') {
      throw new HttpError(400, 'invalid-request', 'readOnly must be a boolean.')
    }
    const prev = this.#preferences.get(label) ?? { fleetEnabled: false, readOnly: false }
    const next = {
      ...prev,
      fleetEnabled: fleetEnabled !== undefined ? fleetEnabled : prev.fleetEnabled === true,
      readOnly: readOnly !== undefined ? readOnly : prev.readOnly === true,
    }
    this.#preferences.set(label, next)
    this.savePreferences()
    return this.get(label)
  }

  /** Add a custom SSH machine, persist atomically, and return its record. Defaults to `fleetEnabled: false`. */
  addMachine({ label, target, session = null, readOnly = false, fleetEnabled = false } = {}) {
    assertValidMachineLabel(label, { rejectReserved: true })
    assertValidSshTarget(target)
    const cleanSession = assertValidSessionName(session)
    if (typeof readOnly !== 'boolean') {
      throw new HttpError(400, 'invalid-request', 'readOnly must be a boolean.')
    }
    if (typeof fleetEnabled !== 'boolean') {
      throw new HttpError(400, 'invalid-request', 'fleetEnabled must be a boolean.')
    }
    if (this.get(label) !== null) {
      throw new HttpError(409, 'machine-exists', `Machine "${label}" already exists.`)
    }
    const entry = {
      fleetEnabled,
      readOnly,
      customTarget: target,
    }
    if (cleanSession !== null) entry.session = cleanSession
    this.#preferences.set(label, entry)
    this.savePreferences()
    return this.get(label)
  }

  /** Remove a custom SSH machine and persist atomically. Discovered machines cannot be deleted here. */
  removeMachine(label) {
    assertValidMachineLabel(label, { rejectReserved: true })
    const discoveredEntry = this.#discovered.get(label) ?? null
    const prefEntry = this.#preferences.get(label) ?? null
    if (!discoveredEntry && !prefEntry?.customTarget) {
      throw new HttpError(404, 'unknown-machine', `Unknown machine "${label}".`)
    }
    if (discoveredEntry && !prefEntry?.customTarget) {
      throw new HttpError(400, 'invalid-request', 'Discovered herdr machines cannot be removed; toggle fleetEnabled off instead.')
    }
    this.#preferences.delete(label)
    this.savePreferences()
    return { ok: true, label, removed: true }
  }
}
