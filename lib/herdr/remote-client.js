/**
 * Remote Herdr transport layer:
 *  - `SshSocketTunnel`: non-interactive SSH Unix domain socket forward (`shell: false`, `BatchMode=yes`,
 *    exponential backoff reconnect 1s..30s, clean local socket cleanup) feeding existing `HerdrClient`;
 *  - `CliMachineClient`: duck-typed `HerdrClient` fallback via `herdr --machine <label> ...` (`shell: false`)
 *    for Windows or environments where Unix socket forwarding is unavailable;
 *  - `createRemoteMachineClient`: tries SSH socket tunnel on POSIX (unless `transportPreference === 'cli'`)
 *    and automatically falls back to `CliMachineClient` on failure.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { discoverBinary } from './discover.js'
import { HerdrClient, HerdrError } from './protocol.js'
import {
  assertValidMachineLabel,
  assertValidSessionName,
  assertValidSshTarget,
  defaultCommandRunner,
  nonInteractiveEnv,
} from './machines.js'

const DEFAULT_CONNECT_TIMEOUT_SEC = 5
const DEFAULT_READY_TIMEOUT_MS = 6000
const DEFAULT_PROBE_TIMEOUT_MS = 5000
const DEFAULT_CLI_TIMEOUT_MS = 8000
const DEFAULT_BACKOFF_INITIAL_MS = 1000
const DEFAULT_BACKOFF_MAX_MS = 30_000
const READY_POLL_INTERVAL_MS = 80

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function safeSocketPath(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '' || !trimmed.startsWith('/')) return null
  if (/[\r\n\0:\s]/.test(trimmed)) return null
  return trimmed
}

function firstLine(text, max = 200) {
  const line = String(text ?? '').split(/\r?\n/).map((s) => s.trim()).find((s) => s !== '') ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function parseJsonSafe(text) {
  if (typeof text !== 'string' || text.trim() === '') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function assertSafeArgValue(value, name) {
  if (typeof value !== 'string' || value === '' || value.includes('\0')) {
    throw new HerdrError(`${name} is required`, { method: 'cli', code: 'invalid_params' })
  }
  return value
}

/**
 * Build exact non-interactive SSH local-forward argument array (always for `shell: false`).
 *
 * @param {{ localSocketPath: string, remoteSocketPath: string, target: string, connectTimeoutSec?: number }} options
 * @returns {string[]}
 */
export function buildSshTunnelArgs({
  localSocketPath,
  remoteSocketPath,
  target,
  connectTimeoutSec = DEFAULT_CONNECT_TIMEOUT_SEC,
}) {
  assertValidSshTarget(target)
  const timeout = Number.isInteger(connectTimeoutSec) && connectTimeoutSec >= 1 ? connectTimeoutSec : DEFAULT_CONNECT_TIMEOUT_SEC
  return [
    '-o', 'BatchMode=yes',
    '-o', `ConnectTimeout=${timeout}`,
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none',
    '-o', 'ControlPersist=no',
    '-N',
    '-L', `${localSocketPath}:${remoteSocketPath}`,
    target,
  ]
}

/**
 * Build non-interactive `herdr --machine <label> ...` argv for `CliMachineClient` (`shell: false`).
 * Note: real `herdr` rejects combining `--machine` with `--session` because saved machines carry
 * their own session, so `--session` is intentionally omitted here.
 *
 * @param {string} label
 * @param {string} method
 * @param {object} [params]
 * @param {string | null} [session]
 * @returns {string[]}
 */
export function buildCliArgs(label, method, params = {}, session = null) {
  assertValidMachineLabel(label)
  if (typeof session === 'string' && session !== '') {
    assertValidSessionName(session)
  }
  const prefix = ['--machine', label]

  switch (method) {
    case 'session.snapshot':
      return [...prefix, 'api', 'snapshot']
    case 'ping':
      return [...prefix, 'api', 'ping']
    case 'pane.read': {
      const paneId = assertSafeArgValue(params?.pane_id, 'pane_id')
      const source = params?.source === 'recent_unwrapped'
        ? 'recent-unwrapped'
        : typeof params?.source === 'string' && params.source !== ''
          ? params.source
          : 'visible'
      const format = params?.format === 'ansi' ? 'ansi' : 'text'
      const args = [...prefix, 'api', 'pane.read', '--pane', paneId, '--source', source, '--format', format]
      if (Number.isInteger(params?.lines) && params.lines > 0) args.push('--lines', String(params.lines))
      return args
    }
    case 'pane.get': {
      const paneId = assertSafeArgValue(params?.pane_id, 'pane_id')
      return [...prefix, 'api', 'pane.get', '--pane', paneId]
    }
    case 'pane.send_text': {
      const paneId = assertSafeArgValue(params?.pane_id, 'pane_id')
      const text = typeof params?.text === 'string' ? params.text : ''
      return [...prefix, 'api', 'pane.send_text', '--pane', paneId, '--text', text]
    }
    case 'pane.send_keys': {
      const paneId = assertSafeArgValue(params?.pane_id, 'pane_id')
      const keys = Array.isArray(params?.keys) ? params.keys.map(String) : []
      return [...prefix, 'api', 'pane.send_keys', '--pane', paneId, ...keys]
    }
    case 'pane.scroll': {
      const paneId = assertSafeArgValue(params?.pane_id, 'pane_id')
      const args = [...prefix, 'api', 'pane.scroll', '--pane', paneId]
      if (Number.isInteger(params?.offset_from_bottom)) {
        args.push('--offset-from-bottom', String(params.offset_from_bottom))
      } else if (Number.isInteger(params?.lines)) {
        args.push('--lines', String(params.lines))
      }
      return args
    }
    case 'pane.zoom': {
      const paneId = assertSafeArgValue(params?.pane_id, 'pane_id')
      const mode = typeof params?.mode === 'string' && params.mode !== '' ? params.mode : 'toggle'
      return [...prefix, 'api', 'pane.zoom', '--pane', paneId, '--mode', mode]
    }
    case 'pane.resize': {
      const paneId = assertSafeArgValue(params?.pane_id, 'pane_id')
      const args = [...prefix, 'api', 'pane.resize', '--pane', paneId]
      if (typeof params?.direction === 'string' && params.direction !== '') {
        args.push('--direction', params.direction)
        if (typeof params?.amount === 'number' && Number.isFinite(params.amount)) {
          args.push('--amount', String(params.amount))
        }
      } else {
        if (Number.isInteger(params?.cols)) args.push('--cols', String(params.cols))
        if (Number.isInteger(params?.rows)) args.push('--rows', String(params.rows))
      }
      return args
    }
    case 'pane.layout': {
      const paneId = assertSafeArgValue(params?.pane_id, 'pane_id')
      return [...prefix, 'api', 'pane.layout', '--pane', paneId]
    }
    case 'pane.close': {
      const paneId = assertSafeArgValue(params?.pane_id, 'pane_id')
      return [...prefix, 'api', 'pane.close', '--pane', paneId]
    }
    case 'agent.prompt': {
      const target = assertSafeArgValue(params?.target, 'target')
      const text = typeof params?.text === 'string' ? params.text : ''
      return [...prefix, 'api', 'agent.prompt', '--target', target, '--text', text]
    }
    case 'agent.rename': {
      const target = assertSafeArgValue(params?.target, 'target')
      const name = typeof params?.name === 'string' ? params.name : ''
      return [...prefix, 'api', 'agent.rename', '--target', target, '--name', name]
    }
    case 'agent.start': {
      const args = [...prefix, 'api', 'agent.start']
      if (typeof params?.name === 'string' && params.name !== '') args.push('--name', params.name)
      if (typeof params?.kind === 'string' && params.kind !== '') args.push('--kind', params.kind)
      if (typeof params?.cwd === 'string' && params.cwd !== '') args.push('--cwd', params.cwd)
      if (typeof params?.pane_id === 'string' && params.pane_id !== '') args.push('--pane', params.pane_id)
      return args
    }
    default: {
      const args = [...prefix, 'api', String(method)]
      if (isPlainObject(params) && Object.keys(params).length > 0) {
        args.push('--params', JSON.stringify(params))
      }
      return args
    }
  }
}

/**
 * Manages a non-interactive SSH Unix-socket tunnel (`-L localSock:remoteSock`) feeding a `HerdrClient`.
 */
export class SshSocketTunnel extends EventEmitter {
  #label
  #target
  #session
  #remoteSocketOverride
  #remoteSocketPath = null
  #localSocketPath
  #ownsTempDir = false
  #tempDir = null
  #sshBin
  #connectTimeoutSec
  #readyTimeoutMs
  #probeTimeoutMs
  #backoff
  #nextDelayMs
  #autoReconnect
  #spawn
  #runner
  #clientFactory
  #probeSocket
  #env
  #now

  #child = null
  #client = null
  #status = 'offline'
  #latencyMs = null
  #lastError = null
  #stopped = false
  #reconnectTimer = null
  #epoch = 0

  constructor({
    label,
    target,
    session = null,
    remoteSocketPath = null,
    localSocketPath = null,
    sshBin = 'ssh',
    connectTimeoutSec = DEFAULT_CONNECT_TIMEOUT_SEC,
    readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
    probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
    backoff = { initialMs: DEFAULT_BACKOFF_INITIAL_MS, maxMs: DEFAULT_BACKOFF_MAX_MS },
    autoReconnect = true,
    spawn = nodeSpawn,
    runner = defaultCommandRunner,
    clientFactory = null,
    probeSocket = null,
    env = process.env,
    now = Date.now,
  } = {}) {
    super()
    this.#label = assertValidMachineLabel(label)
    this.#target = assertValidSshTarget(target)
    this.#session = assertValidSessionName(session)
    this.#remoteSocketOverride = safeSocketPath(remoteSocketPath)
    this.#sshBin = typeof sshBin === 'string' && sshBin !== '' ? sshBin : 'ssh'
    this.#connectTimeoutSec = Number.isInteger(connectTimeoutSec) && connectTimeoutSec >= 1 ? connectTimeoutSec : DEFAULT_CONNECT_TIMEOUT_SEC
    this.#readyTimeoutMs = Number.isFinite(readyTimeoutMs) && readyTimeoutMs > 0 ? Math.floor(readyTimeoutMs) : DEFAULT_READY_TIMEOUT_MS
    this.#probeTimeoutMs = Number.isFinite(probeTimeoutMs) && probeTimeoutMs > 0 ? Math.floor(probeTimeoutMs) : DEFAULT_PROBE_TIMEOUT_MS
    const initialMs = Number.isFinite(backoff?.initialMs) && backoff.initialMs > 0 ? Math.floor(backoff.initialMs) : DEFAULT_BACKOFF_INITIAL_MS
    const maxMs = Math.max(initialMs, Number.isFinite(backoff?.maxMs) && backoff.maxMs > 0 ? Math.floor(backoff.maxMs) : DEFAULT_BACKOFF_MAX_MS)
    this.#backoff = { initialMs, maxMs }
    this.#nextDelayMs = initialMs
    this.#autoReconnect = autoReconnect !== false
    this.#spawn = typeof spawn === 'function' ? spawn : nodeSpawn
    this.#runner = typeof runner === 'function' ? runner : defaultCommandRunner
    this.#clientFactory = typeof clientFactory === 'function' ? clientFactory : (sock) => new HerdrClient({ socketPath: sock })
    this.#probeSocket = typeof probeSocket === 'function' ? probeSocket : null
    this.#env = env
    this.#now = typeof now === 'function' ? now : Date.now

    if (typeof localSocketPath === 'string' && localSocketPath !== '') {
      this.#localSocketPath = localSocketPath
    } else {
      // Short path inside tmpdir so macOS Unix socket sun_path stays well under 104 bytes.
      const suffix = randomBytes(4).toString('hex')
      this.#tempDir = path.join(os.tmpdir(), `dfm-${suffix}`)
      this.#localSocketPath = path.join(this.#tempDir, 'h.sock')
      this.#ownsTempDir = true
    }
  }

  get label() { return this.#label }
  get target() { return this.#target }
  get session() { return this.#session }
  get localSocketPath() { return this.#localSocketPath }
  get remoteSocketPath() { return this.#remoteSocketPath }
  get status() { return this.#status }
  get latencyMs() { return this.#latencyMs }
  get lastError() { return this.#lastError }
  get client() { return this.#client }

  getClient() {
    return this.#client
  }

  #setStatus(status, error = undefined) {
    if (error !== undefined) this.#lastError = error
    const changed = this.#status !== status || error !== undefined
    this.#status = status
    if (changed) {
      this.emit('status', { status: this.#status, latencyMs: this.#latencyMs, lastError: this.#lastError })
    }
  }

  /** Discover remote herdr socket via non-interactive SSH, falling back to `/tmp/herdr-<session>.sock`. */
  async discoverRemoteSocket() {
    if (this.#remoteSocketOverride) {
      this.#remoteSocketPath = this.#remoteSocketOverride
      return this.#remoteSocketPath
    }

    const baseSsh = [
      '-o', 'BatchMode=yes',
      '-o', `ConnectTimeout=${this.#connectTimeoutSec}`,
      this.#target,
    ]
    const sessionArgs = this.#session ? ['--session', this.#session] : []

    // 1. Try `herdr status --json`
    const statusRes = await this.#runner(
      this.#sshBin,
      [...baseSsh, 'herdr', ...sessionArgs, 'status', '--json'],
      { timeoutMs: this.#probeTimeoutMs, env: this.#env, shell: false },
    )
    if (statusRes && (statusRes.ok === true || statusRes.code === 0)) {
      const parsed = parseJsonSafe(statusRes.stdout)
      const found = safeSocketPath(
        parsed?.socket_path
        ?? parsed?.socketPath
        ?? parsed?.socket
        ?? parsed?.server?.socket_path
        ?? parsed?.server?.socketPath
        ?? parsed?.server?.socket,
      )
      if (found) {
        this.#remoteSocketPath = found
        return found
      }
    }

    // 2. Try `herdr socket-path`
    const sockRes = await this.#runner(
      this.#sshBin,
      [...baseSsh, 'herdr', ...sessionArgs, 'socket-path'],
      { timeoutMs: this.#probeTimeoutMs, env: this.#env, shell: false },
    )
    if (sockRes && (sockRes.ok === true || sockRes.code === 0)) {
      const found = safeSocketPath(firstLine(sockRes.stdout, 512))
      if (found) {
        this.#remoteSocketPath = found
        return found
      }
    }

    // 3. Non-login SSH often lacks ~/.local/bin in PATH; probe remote $HOME for standard ~/.config/herdr socket.
    const homeRes = await this.#runner(
      this.#sshBin,
      [...baseSsh, 'printenv', 'HOME'],
      { timeoutMs: this.#probeTimeoutMs, env: this.#env, shell: false },
    )
    if (homeRes && (homeRes.ok === true || homeRes.code === 0)) {
      const remoteHome = safeSocketPath(firstLine(homeRes.stdout, 512))
      if (remoteHome) {
        const cleanHome = remoteHome.replace(/\/+$/, '')
        const candidate = this.#session && this.#session !== 'default'
          ? `${cleanHome}/.config/herdr/sessions/${this.#session}/herdr.sock`
          : `${cleanHome}/.config/herdr/herdr.sock`
        this.#remoteSocketPath = candidate
        return candidate
      }
    }

    // 4. Fallback path
    const fallback = `/tmp/herdr-${this.#session || 'default'}.sock`
    this.#remoteSocketPath = fallback
    return fallback
  }

  async #verifyLocalSocketReady(epoch, signalChildExited) {
    const started = this.#now()
    const deadline = started + this.#readyTimeoutMs
    const client = this.#client ?? this.#clientFactory(this.#localSocketPath)
    this.#client = client

    while (this.#now() < deadline) {
      if (this.#stopped || this.#epoch !== epoch) {
        throw new Error('tunnel stopped')
      }
      if (signalChildExited.exited) {
        throw new Error(signalChildExited.reason || 'ssh tunnel exited before becoming ready')
      }
      try {
        const probeStart = this.#now()
        if (this.#probeSocket) {
          const ok = await this.#probeSocket(this.#localSocketPath, client)
          if (ok) {
            this.#latencyMs = Math.max(0, Math.round(this.#now() - probeStart))
            return client
          }
        } else if (existsSync(this.#localSocketPath)) {
          await client.request('ping', {}, { timeoutMs: Math.min(2000, Math.max(200, deadline - this.#now())) })
          this.#latencyMs = Math.max(0, Math.round(this.#now() - probeStart))
          return client
        }
      } catch {
        // Socket may not be accepting connections yet; retry until deadline.
      }
      await new Promise((resolve) => {
        const t = setTimeout(resolve, READY_POLL_INTERVAL_MS)
        t.unref?.()
      })
    }
    throw new Error(`ssh tunnel did not become ready within ${this.#readyTimeoutMs}ms`)
  }

  #cleanupLocalSocket({ removeDir = false } = {}) {
    try { rmSync(this.#localSocketPath, { force: true }) } catch { /* ignore */ }
    if (removeDir && this.#ownsTempDir && this.#tempDir) {
      try { rmSync(this.#tempDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }

  #terminateChild(child) {
    if (!child) return
    try { child.kill('SIGTERM') } catch { /* already exited */ }
    const killTimer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* already exited */ }
    }, 1000)
    killTimer.unref?.()
    child.once?.('exit', () => clearTimeout(killTimer))
  }

  async #openOnce(epoch) {
    if (this.#stopped || this.#epoch !== epoch) throw new Error('tunnel stopped')
    this.#setStatus('connecting')

    const remoteSock = await this.discoverRemoteSocket()
    if (this.#stopped || this.#epoch !== epoch) throw new Error('tunnel stopped')

    mkdirSync(path.dirname(this.#localSocketPath), { recursive: true, mode: 0o700 })
    this.#cleanupLocalSocket({ removeDir: false })

    const args = buildSshTunnelArgs({
      localSocketPath: this.#localSocketPath,
      remoteSocketPath: remoteSock,
      target: this.#target,
      connectTimeoutSec: this.#connectTimeoutSec,
    })

    let child
    try {
      child = this.#spawn(this.#sshBin, args, {
        shell: false,
        env: nonInteractiveEnv(this.#env),
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      const msg = firstLine(error?.message ?? error) || 'failed to spawn ssh'
      this.#setStatus('offline', msg)
      throw error
    }

    this.#child = child
    let stderrTail = ''
    const exitState = { exited: false, reason: '' }

    child.stderr?.on?.('data', (chunk) => {
      stderrTail = (stderrTail + String(chunk)).slice(-1024)
    })

    const onDrop = (reason) => {
      if (exitState.exited) return
      exitState.exited = true
      exitState.reason = reason
      if (this.#child === child) this.#child = null
      this.#cleanupLocalSocket({ removeDir: false })
      if (this.#stopped || this.#epoch !== epoch) return
      if (this.#status === 'connected' || this.#status === 'degraded') {
        this.#setStatus('degraded', reason)
        if (this.#autoReconnect) this.#scheduleReconnect(epoch)
      }
    }

    child.once?.('error', (error) => {
      onDrop(firstLine(error?.message ?? error) || 'ssh process error')
    })
    child.once?.('close', (code, signal) => {
      const detail = firstLine(stderrTail) || (signal ? `ssh killed by ${signal}` : `ssh exited with code ${code}`)
      onDrop(detail)
    })

    try {
      const client = await this.#verifyLocalSocketReady(epoch, exitState)
      if (this.#stopped || this.#epoch !== epoch) {
        this.#terminateChild(child)
        throw new Error('tunnel stopped')
      }
      this.#nextDelayMs = this.#backoff.initialMs
      this.#setStatus('connected', null)
      return client
    } catch (error) {
      const reason = firstLine(exitState.reason || stderrTail || error?.message || error) || 'ssh tunnel failed'
      if (this.#child === child) this.#child = null
      this.#terminateChild(child)
      this.#cleanupLocalSocket({ removeDir: false })
      if (!this.#stopped) this.#setStatus('offline', reason)
      throw new Error(reason)
    }
  }

  #scheduleReconnect(epoch) {
    if (this.#stopped || this.#epoch !== epoch || this.#reconnectTimer !== null) return
    const delay = this.#nextDelayMs
    this.#nextDelayMs = Math.min(delay * 2, this.#backoff.maxMs)
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null
      if (this.#stopped || this.#epoch !== epoch) return
      void this.#openOnce(epoch).catch(() => {
        if (!this.#stopped && this.#epoch === epoch && this.#autoReconnect) {
          this.#scheduleReconnect(epoch)
        }
      })
    }, delay)
    this.#reconnectTimer.unref?.()
  }

  async start() {
    this.#stopped = false
    clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = null
    this.#epoch += 1
    return await this.#openOnce(this.#epoch)
  }

  async reconnect() {
    this.#stopInternal({ keepStopped: false, removeDir: false })
    this.#nextDelayMs = this.#backoff.initialMs
    return await this.start()
  }

  #stopInternal({ keepStopped, removeDir }) {
    this.#stopped = keepStopped
    this.#epoch += 1
    clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = null
    const child = this.#child
    this.#child = null
    this.#terminateChild(child)
    if (this.#client) {
      try { this.#client.close?.() } catch { /* ignore */ }
      this.#client = null
    }
    this.#cleanupLocalSocket({ removeDir })
    this.#setStatus('offline')
  }

  stop() {
    this.#stopInternal({ keepStopped: true, removeDir: true })
  }
}

/**
 * Duck-typed subset of `HerdrClient` backed by `herdr --machine <label> api <method> ...` (`shell: false`).
 * Used on Windows or when SSH Unix socket forwarding fails/is unavailable.
 */
export class CliMachineClient {
  #label
  #session
  #herdrBin
  #runner
  #timeoutMs
  #env
  #now
  #closed = false
  #lastOkAt = 0
  #lastError = null
  #lastLatencyMs = null
  #subscription = null

  constructor({
    label,
    session = null,
    herdrBin = null,
    runner = defaultCommandRunner,
    timeoutMs = DEFAULT_CLI_TIMEOUT_MS,
    env = process.env,
    now = Date.now,
  } = {}) {
    this.#label = assertValidMachineLabel(label)
    this.#session = assertValidSessionName(session)
    this.#herdrBin = herdrBin
    this.#runner = typeof runner === 'function' ? runner : defaultCommandRunner
    this.#timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_CLI_TIMEOUT_MS
    this.#env = env
    this.#now = typeof now === 'function' ? now : Date.now
  }

  get label() { return this.#label }
  get session() { return this.#session }
  get socketPath() { return `cli:${this.#label}` }
  get lastOkAt() { return this.#lastOkAt }
  get lastError() { return this.#lastError }
  get latencyMs() { return this.#lastLatencyMs }
  get connected() { return this.#lastOkAt > 0 && this.#now() - this.#lastOkAt < 30_000 }
  get subscribed() { return this.#subscription !== null }

  #resolveHerdrBin() {
    if (typeof this.#herdrBin === 'string' && this.#herdrBin !== '') return this.#herdrBin
    const found = discoverBinary(null, { env: this.#env })
    return found.binaryPath ?? 'herdr'
  }

  async request(method, params = {}, { timeoutMs = this.#timeoutMs, signal } = {}) {
    if (this.#closed) {
      throw new HerdrError('herdr cli client is closed', { method, code: 'client_closed' })
    }
    if (signal?.aborted) {
      throw new HerdrError(`herdr ${method} was cancelled`, { method, code: 'aborted' })
    }

    const bin = this.#resolveHerdrBin()
    const args = buildCliArgs(this.#label, method, params, this.#session)
    const started = this.#now()
    const res = await this.#runner(bin, args, {
      timeoutMs,
      env: this.#env,
      shell: false,
    })

    if (signal?.aborted) {
      throw new HerdrError(`herdr ${method} was cancelled`, { method, code: 'aborted' })
    }

    const ok = res?.ok === true || res?.code === 0
    if (!ok) {
      const msg = firstLine(res?.stderr || res?.error?.message) || `herdr ${method} failed`
      this.#lastError = msg
      if (res?.timedOut || res?.error?.code === 'ETIMEDOUT') {
        throw new HerdrError(`herdr ${method} timed out`, { method, code: 'timeout' })
      }
      if (res?.error?.code === 'ENOENT') {
        throw new HerdrError('herdr binary not found', { method, code: 'ENOENT' })
      }
      const lower = msg.toLowerCase()
      if (lower.includes('agent_blocked') || lower.includes('answer the question on screen first')) {
        throw new HerdrError('agent is waiting on a question: answer the question on screen first', { method, code: 'agent_blocked' })
      }
      if (lower.includes('unknown pane') || lower.includes('unknown agent') || lower.includes('pane_not_found')) {
        throw new HerdrError('unknown agent or pane', { method, code: 'pane_not_found' })
      }
      if (lower.includes('connection refused') || lower.includes('unreachable') || lower.includes('offline') || lower.includes('not running')) {
        throw new HerdrError('remote herdr is not reachable', { method, code: 'ECONNREFUSED' })
      }
      throw new HerdrError(msg, { method, code: 'cli_error' })
    }

    this.#lastOkAt = this.#now()
    this.#lastLatencyMs = Math.max(0, Math.round(this.#lastOkAt - started))
    this.#lastError = null

    const parsed = parseJsonSafe(res?.stdout)
    return this.#normalizeResult(method, params, parsed, res?.stdout ?? '')
  }

  #normalizeResult(method, params, parsed, rawStdout) {
    // Real `herdr --machine <label> api <cmd>` wraps payloads as `{ id, result: { ... } }`.
    const body = isPlainObject(parsed?.result) ? parsed.result : parsed
    if (method === 'session.snapshot') {
      if (isPlainObject(body?.snapshot)) return body
      if (isPlainObject(body) && Array.isArray(body.panes)) {
        return { type: 'session_snapshot', snapshot: body }
      }
      throw new HerdrError('herdr returned malformed snapshot', { method, code: 'malformed' })
    }
    if (method === 'ping') {
      if (isPlainObject(body)) {
        return {
          type: 'pong',
          version: body.version ?? body.server?.version ?? null,
          protocol: body.protocol ?? body.server?.protocol ?? null,
          capabilities: body.capabilities ?? {},
        }
      }
      return { type: 'pong', version: null, protocol: null, capabilities: {} }
    }
    if (method === 'pane.read') {
      if (isPlainObject(body?.read)) return body
      if (isPlainObject(body) && typeof body.text === 'string') {
        return { type: 'pane_read', read: body }
      }
      return {
        type: 'pane_read',
        read: {
          pane_id: params?.pane_id ?? null,
          source: params?.source ?? 'visible',
          format: params?.format ?? 'text',
          text: typeof rawStdout === 'string' ? rawStdout : '',
          revision: 0,
        },
      }
    }
    if (method === 'pane.get') {
      if (isPlainObject(body?.pane)) return body
      if (isPlainObject(body)) return { type: 'pane_info', pane: body }
    }
    if (body !== null) return body
    return { type: 'ok' }
  }

  /**
   * CLI transport uses HerdrState's safety poll rather than a persistent event socket.
   * Returning a passive resolved handle avoids tight reconnect loops in HerdrState.
   */
  subscribe(_subscriptions, { onAck } = {}) {
    onAck?.()
    return {
      ready: Promise.resolve(),
      close: () => {},
    }
  }

  setSubscription(handle) {
    this.#subscription = handle ?? null
  }

  close() {
    this.#closed = true
    this.#subscription = null
  }

  /* -------------------------------------------------------------------- convenience helpers */

  snapshot() {
    return this.request('session.snapshot', {})
  }

  paneRead(paneId, { source = 'visible', format = 'ansi', lines } = {}) {
    const params = { pane_id: paneId, source, format }
    if (Number.isInteger(lines) && lines > 0) params.lines = lines
    return this.request('pane.read', params)
  }

  paneSend(paneId, text) {
    return this.request('pane.send_text', { pane_id: paneId, text })
  }

  paneKeys(paneId, keys) {
    return this.request('pane.send_keys', { pane_id: paneId, keys })
  }

  paneInterrupt(paneId) {
    return this.request('pane.send_keys', { pane_id: paneId, keys: ['ctrl+c'] })
  }

  paneScroll(paneId, { offsetFromBottom, offset_from_bottom, lines } = {}) {
    const params = { pane_id: paneId }
    const offset = offset_from_bottom ?? offsetFromBottom
    if (Number.isInteger(offset)) params.offset_from_bottom = offset
    else if (Number.isInteger(lines)) params.lines = lines
    return this.request('pane.scroll', params)
  }

  paneZoom(paneId, { mode = 'toggle' } = {}) {
    return this.request('pane.zoom', { pane_id: paneId, mode })
  }

  paneResize(paneId, { direction, amount, cols, rows } = {}) {
    const params = { pane_id: paneId }
    if (direction !== undefined) params.direction = direction
    if (amount !== undefined) params.amount = amount
    if (cols !== undefined) params.cols = cols
    if (rows !== undefined) params.rows = rows
    return this.request('pane.resize', params)
  }

  paneLayout(paneId) {
    return this.request('pane.layout', { pane_id: paneId })
  }

  paneSpawn(params = {}) {
    return this.request('agent.start', params)
  }
}

/**
 * Create a unified remote machine client controller:
 *  - On POSIX (unless `transportPreference === 'cli'` or remote is Windows), tries `SshSocketTunnel` first;
 *  - On SSH tunnel failure (when `transportPreference !== 'ssh-tunnel'`), falls back seamlessly to `CliMachineClient`;
 *  - Exposes `status` (`connected|connecting|degraded|offline`), `transport` (`ssh-tunnel|cli`),
 *    `latencyMs`, `lastError`, `getClient()`, `connect()`, `reconnect()`, `stop()`, and `onStatus(fn)`.
 */
export function createRemoteMachineClient({
  label,
  target = null,
  session = null,
  platform = process.platform,
  remotePlatform = null,
  transportPreference = 'auto',
  remoteSocketPath = null,
  localSocketPath = null,
  sshBin = 'ssh',
  herdrBin = null,
  connectTimeoutSec = DEFAULT_CONNECT_TIMEOUT_SEC,
  readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
  probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  cliTimeoutMs = DEFAULT_CLI_TIMEOUT_MS,
  backoff = { initialMs: DEFAULT_BACKOFF_INITIAL_MS, maxMs: DEFAULT_BACKOFF_MAX_MS },
  spawn = nodeSpawn,
  runner = defaultCommandRunner,
  clientFactory = null,
  probeSocket = null,
  env = process.env,
  now = Date.now,
} = {}) {
  assertValidMachineLabel(label)
  if (target !== null && target !== undefined && target !== '') assertValidSshTarget(target)
  const cleanSession = assertValidSessionName(session)

  const listeners = new Set()
  let status = 'offline'
  let transport = null
  let latencyMs = null
  let lastError = null
  let tunnel = null
  let cliClient = null
  let activeClient = null
  let stopped = false

  const emitStatus = () => {
    const payload = { status, transport, latencyMs, lastError }
    for (const listener of [...listeners]) {
      try { listener(payload) } catch { /* ignore listener errors */ }
    }
  }

  const setState = (next) => {
    if (next.status !== undefined) status = next.status
    if (next.transport !== undefined) transport = next.transport
    if (next.latencyMs !== undefined) latencyMs = next.latencyMs
    if (next.lastError !== undefined) lastError = next.lastError
    emitStatus()
  }

  const teardown = () => {
    if (tunnel) {
      tunnel.removeAllListeners('status')
      tunnel.stop()
      tunnel = null
    }
    if (cliClient) {
      cliClient.close()
      cliClient = null
    }
    activeClient = null
  }

  const shouldTryTunnel = () => {
    if (transportPreference === 'cli') return false
    if (platform === 'win32') return false
    if (typeof remotePlatform === 'string' && remotePlatform.toLowerCase().includes('win')) return false
    return typeof target === 'string' && target !== ''
  }

  const connectViaCli = async (fallbackNote = null) => {
    if (stopped) return { ok: false, status: 'offline', transport: null, latencyMs: null, lastError: 'stopped' }
    const client = new CliMachineClient({
      label,
      session: cleanSession,
      herdrBin,
      runner,
      timeoutMs: cliTimeoutMs,
      env,
      now,
    })
    cliClient = client
    activeClient = client
    transport = 'cli'

    const started = now()
    try {
      await client.request('session.snapshot', {})
      if (stopped) {
        teardown()
        return { ok: false, status: 'offline', transport: null, latencyMs: null, lastError: 'stopped' }
      }
      const rtt = client.latencyMs ?? Math.max(0, Math.round(now() - started))
      setState({ status: 'connected', transport: 'cli', latencyMs: rtt, lastError: null })
      return { ok: true, status, transport, latencyMs, lastError }
    } catch (error) {
      const cliErr = firstLine(error?.message ?? error) || 'cli transport failed'
      const combined = fallbackNote ? `${fallbackNote}; cli fallback failed: ${cliErr}` : cliErr
      setState({ status: 'offline', transport: 'cli', latencyMs: null, lastError: combined })
      return { ok: false, status, transport, latencyMs, lastError }
    }
  }

  const connect = async () => {
    stopped = false
    teardown()
    setState({ status: 'connecting', lastError: null })

    if (shouldTryTunnel()) {
      const candidate = new SshSocketTunnel({
        label,
        target,
        session: cleanSession,
        remoteSocketPath,
        localSocketPath,
        sshBin,
        connectTimeoutSec,
        readyTimeoutMs,
        probeTimeoutMs,
        backoff,
        autoReconnect: true,
        spawn,
        runner,
        clientFactory,
        probeSocket,
        env,
        now,
      })
      tunnel = candidate
      candidate.on('status', (ev) => {
        if (tunnel !== candidate || stopped) return
        setState({
          status: ev.status,
          transport: 'ssh-tunnel',
          latencyMs: ev.latencyMs ?? latencyMs,
          lastError: ev.lastError,
        })
      })

      try {
        const client = await candidate.start()
        if (stopped) {
          teardown()
          return { ok: false, status: 'offline', transport: null, latencyMs: null, lastError: 'stopped' }
        }
        activeClient = client
        setState({
          status: 'connected',
          transport: 'ssh-tunnel',
          latencyMs: candidate.latencyMs,
          lastError: null,
        })
        return { ok: true, status, transport, latencyMs, lastError }
      } catch (error) {
        const tunnelErr = firstLine(error?.message ?? error) || 'ssh tunnel failed'
        candidate.removeAllListeners('status')
        candidate.stop()
        if (tunnel === candidate) tunnel = null
        activeClient = null

        if (transportPreference === 'ssh-tunnel') {
          setState({ status: 'offline', transport: 'ssh-tunnel', latencyMs: null, lastError: tunnelErr })
          return { ok: false, status, transport, latencyMs, lastError }
        }
        // Automatically fall back to CliMachineClient when SSH socket forwarding fails.
        return await connectViaCli(tunnelErr)
      }
    }

    return await connectViaCli(null)
  }

  const reconnect = async () => {
    return await connect()
  }

  const stop = () => {
    stopped = true
    teardown()
    setState({ status: 'offline', latencyMs: null })
  }

  return {
    label,
    target,
    session: cleanSession,
    get status() { return status },
    get transport() { return transport },
    get latencyMs() { return latencyMs },
    get lastError() { return lastError },
    getClient() { return activeClient },
    connect,
    reconnect,
    stop,
    onStatus(listener) {
      if (typeof listener !== 'function') throw new TypeError('onStatus: listener must be a function')
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
