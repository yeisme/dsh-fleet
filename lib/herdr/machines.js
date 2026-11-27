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
const MAX_SSH_CONFIG_BYTES = 512 * 1024
const MAX_OUTPUT_BYTES = 512 * 1024
const MAX_LATENCY_HISTORY = 12
const DEFAULT_DIAGNOSE_TIMEOUT_MS = 6000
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
  { timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS, env = process.env, cwd, spawn = nodeSpawn, signal = null } = {},
) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, code: null, stdout: '', stderr: '', timedOut: false, error: Object.assign(new Error('command aborted'), { code: 'ABORT_ERR' }) })
      return
    }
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

    const terminateChild = () => {
      try { child.kill('SIGTERM') } catch { /* already exited */ }
      try { child.unref?.() } catch { /* ignore */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* already exited */ }
      }, 1000)
      killTimer.unref?.()
    }

    const onAbort = () => {
      terminateChild()
      finish(null, Object.assign(new Error('command aborted'), { code: 'ABORT_ERR' }))
    }

    const finish = (code, error = null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(killTimer)
      if (signal) signal.removeEventListener('abort', onAbort)
      const stdout = Buffer.concat(outChunks).toString('utf8')
      const stderr = Buffer.concat(errChunks).toString('utf8')
      resolve({ ok: code === 0 && !timedOut && error === null, code, stdout, stderr, timedOut, error })
    }

    if (signal) signal.addEventListener('abort', onAbort, { once: true })

    const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_COMMAND_TIMEOUT_MS
    const timer = setTimeout(() => {
      timedOut = true
      terminateChild()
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

function stripSshComment(line) {
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"') inQuotes = !inQuotes
    else if (ch === '#' && !inQuotes) return line.slice(0, i)
  }
  return line
}

function splitSshTokens(text) {
  const tokens = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (current !== '') {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current !== '') tokens.push(current)
  return tokens
}

function parseSshDirective(rawLine) {
  const cleaned = stripSshComment(rawLine).trim()
  if (cleaned === '') return null
  const match = /^([a-zA-Z][a-zA-Z0-9]*)(?:\s*=\s*|\s+)(.*)$/.exec(cleaned)
  if (!match) return null
  return { key: match[1].toLowerCase(), value: match[2].trim() }
}

function unquoteSshValue(value) {
  const trimmed = value.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

/**
 * Safely parse OpenSSH client config text (`~/.ssh/config`).
 * Handles `Host`, `HostName`, `User`, `Port`, and resets on `Match`.
 * Skips wildcard patterns (`*`, `?`) and negations (`!`).
 *
 * @param {string} text
 * @returns {Array<{ label: string, target: string, hostName: string | null, user: string | null, port: number | null, alreadyManaged: boolean }>}
 */
export function parseSshConfig(text) {
  if (typeof text !== 'string' || text.trim() === '') return []
  const order = []
  const entries = new Map()
  let activeLabels = []

  for (const rawLine of text.split(/\r?\n/)) {
    const directive = parseSshDirective(rawLine)
    if (!directive) continue
    const { key, value } = directive

    if (key === 'match') {
      activeLabels = []
      continue
    }

    if (key === 'host') {
      const patterns = splitSshTokens(value)
      activeLabels = []
      for (const pattern of patterns) {
        if (pattern === '' || pattern.startsWith('!') || pattern.includes('*') || pattern.includes('?')) continue
        if (!isValidMachineLabel(pattern) || RESERVED_LABELS.has(pattern.toLowerCase())) continue
        if (!entries.has(pattern)) {
          entries.set(pattern, {
            label: pattern,
            target: pattern,
            hostName: null,
            user: null,
            port: null,
            alreadyManaged: false,
          })
          order.push(pattern)
        }
        activeLabels.push(pattern)
      }
      continue
    }

    if (activeLabels.length === 0) continue

    if (key === 'hostname') {
      const hostName = unquoteSshValue(value)
      if (hostName !== '' && !hostName.includes('*') && !hostName.includes('?')) {
        for (const label of activeLabels) {
          const entry = entries.get(label)
          if (entry && entry.hostName === null) entry.hostName = hostName
        }
      }
    } else if (key === 'user') {
      const user = unquoteSshValue(value)
      if (user !== '') {
        for (const label of activeLabels) {
          const entry = entries.get(label)
          if (entry && entry.user === null) entry.user = user
        }
      }
    } else if (key === 'port') {
      const portNum = Number.parseInt(unquoteSshValue(value), 10)
      if (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
        for (const label of activeLabels) {
          const entry = entries.get(label)
          if (entry && entry.port === null) entry.port = portNum
        }
      }
    }
  }

  return order.map((label) => ({ ...entries.get(label) }))
}

/**
 * Read and parse concrete SSH hosts from `~/.ssh/config` (never throws on missing/unreadable files).
 *
 * @param {{ sshConfigPath?: string, home?: string, managedLabels?: Set<string> | string[] | null, registry?: { list?: Function } | null }} [opts]
 */
export function listSshConfigHosts({
  sshConfigPath = null,
  home = os.homedir(),
  managedLabels = null,
  registry = null,
} = {}) {
  const filePath = typeof sshConfigPath === 'string' && sshConfigPath.trim() !== ''
    ? sshConfigPath
    : path.join(home, '.ssh', 'config')

  let text = ''
  try {
    const info = statSync(filePath, { throwIfNoEntry: false })
    if (info === undefined || !info.isFile() || info.size > MAX_SSH_CONFIG_BYTES) return []
    text = readFileSync(filePath, 'utf8')
  } catch {
    return []
  }

  const managed = new Set()
  if (managedLabels instanceof Set) {
    for (const label of managedLabels) managed.add(label)
  } else if (Array.isArray(managedLabels)) {
    for (const label of managedLabels) managed.add(label)
  }
  if (typeof registry?.list === 'function') {
    for (const item of registry.list()) {
      if (typeof item?.label === 'string') managed.add(item.label)
    }
  }

  return parseSshConfig(text).map((host) => ({
    ...host,
    alreadyManaged: managed.has(host.label),
  }))
}

function firstDiagLine(text, max = 180) {
  const line = String(text ?? '').split(/\r?\n/).map((s) => s.trim()).find((s) => s !== '') ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function isSshAuthError(text) {
  return /(?:permission denied|publickey|authentication failed|host key verification failed|passphrase|no more authentication methods|too many authentication failures)/i.test(text)
}

/**
 * Run structured 4-step non-interactive diagnostics against a remote Herdr SSH host:
 *  1. `ssh-reach`     - TCP / SSH reachability
 *  2. `ssh-auth`      - Non-interactive SSH key authentication
 *  3. `herdr-probe`   - Remote herdr daemon / socket probe
 *  4. `snapshot-read` - Remote `herdr api snapshot` round-trip latency & pane count
 *
 * All commands run with `shell: false`, `BatchMode=yes`, and strict per-step timeout.
 */
export async function diagnoseMachine(
  label,
  {
    runner = defaultCommandRunner,
    timeoutMs = DEFAULT_DIAGNOSE_TIMEOUT_MS,
    target = null,
    session = null,
    sshBin = 'ssh',
    env = process.env,
    now = Date.now,
    registry = null,
  } = {},
) {
  assertValidMachineLabel(label, { rejectReserved: true })
  const record = typeof registry?.get === 'function' ? registry.get(label) : null
  if (registry && !record && !target) {
    throw new HttpError(404, 'unknown-machine', `Unknown machine "${label}".`)
  }
  const resolvedTarget = assertValidSshTarget(target ?? record?.target ?? label)
  const resolvedSession = assertValidSessionName(session ?? record?.session ?? null)
  const clock = typeof now === 'function' ? now : Date.now
  const stepTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_DIAGNOSE_TIMEOUT_MS
  const connectSec = Math.max(2, Math.min(15, Math.ceil(stepTimeout / 1000)))
  const baseSsh = [
    '-o', 'BatchMode=yes',
    '-o', `ConnectTimeout=${connectSec}`,
    '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none',
    resolvedTarget,
  ]
  const sessionArgs = resolvedSession ? ['--session', resolvedSession] : []
  const startedAt = Math.max(0, Math.floor(Number(clock()) || 0))
  const steps = []

  // Steps 1 & 2: SSH reachability + non-interactive authentication
  const sshStart = Math.max(0, Math.floor(Number(clock()) || 0))
  const sshRes = await invokeRunner(
    runner,
    sshBin,
    [...baseSsh, 'echo', 'dsh-ok'],
    { timeoutMs: stepTimeout, env },
  )
  const sshDur = Math.max(0, Math.floor(Number(clock()) || 0) - sshStart)

  if (sshRes.ok) {
    steps.push({
      id: 'ssh-reach',
      label: 'TCP / SSH 连通性',
      status: 'pass',
      durationMs: sshDur,
      detail: `SSH endpoint ${resolvedTarget} reachable (${sshDur}ms)`,
    })
    steps.push({
      id: 'ssh-auth',
      label: 'SSH 免密鉴权',
      status: 'pass',
      durationMs: sshDur,
      detail: 'BatchMode SSH authentication succeeded',
    })
    registry?.recordLatency?.(label, sshDur)
  } else {
    const errText = firstDiagLine(sshRes.stderr || sshRes.error?.message) || (sshRes.timedOut ? `SSH timed out after ${stepTimeout}ms` : 'SSH connection failed')
    if (isSshAuthError(errText)) {
      const hostKeyIssue = /host key verification failed/i.test(errText)
      steps.push({
        id: 'ssh-reach',
        label: 'TCP / SSH 连通性',
        status: 'pass',
        durationMs: sshDur,
        detail: `SSH endpoint ${resolvedTarget} responded`,
      })
      steps.push({
        id: 'ssh-auth',
        label: 'SSH 免密鉴权',
        status: 'fail',
        durationMs: sshDur,
        detail: errText,
        hint: hostKeyIssue
          ? `Run "ssh ${resolvedTarget}" once to verify and add the host key to known_hosts.`
          : `Verify SSH key authentication (ssh-copy-id ${resolvedTarget}) and ~/.ssh/config IdentityFile.`,
      })
    } else {
      steps.push({
        id: 'ssh-reach',
        label: 'TCP / SSH 连通性',
        status: 'fail',
        durationMs: sshDur,
        detail: errText,
        hint: 'Check host power/network, VPN/Tailscale status, DNS resolution, and SSH port availability.',
      })
      steps.push({
        id: 'ssh-auth',
        label: 'SSH 免密鉴权',
        status: 'skip',
        durationMs: 0,
        detail: 'Skipped because SSH host is unreachable.',
      })
    }
    steps.push({
      id: 'herdr-probe',
      label: '远端 Herdr 探测',
      status: 'skip',
      durationMs: 0,
      detail: 'Skipped until SSH connectivity and authentication succeed.',
    })
    steps.push({
      id: 'snapshot-read',
      label: '快照读取测试',
      status: 'skip',
      durationMs: 0,
      detail: 'Skipped until remote herdr probe succeeds.',
    })
    const durationMs = Math.max(0, Math.floor(Number(clock()) || 0) - startedAt)
    return { ok: false, label, target: resolvedTarget, startedAt, durationMs, steps }
  }

  // Step 3: Remote herdr daemon / socket probe
  const probeStart = Math.max(0, Math.floor(Number(clock()) || 0))
  const quoteRemoteArg = (arg) => `'${String(arg).replace(/'/g, '\'\\\'\'')}'`
  const buildHerdrRemoteArgs = (subArgs, withCommonPath = false) => {
    if (!withCommonPath) return [...baseSsh, 'herdr', ...sessionArgs, ...subArgs]
    // Non-login SSH on macOS/Linux often omits ~/.local/bin and /opt/homebrew/bin from PATH.
    // SSH concatenates remote argv for the remote login shell, so pass a single POSIX-safe command
    // string with every validated argument individually single-quoted.
    const quotedArgs = [...sessionArgs, ...subArgs].map(quoteRemoteArg).join(' ')
    return [
      ...baseSsh,
      `PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH" herdr ${quotedArgs}`,
    ]
  }
  let useCommonPath = false
  let probeRes = await invokeRunner(
    runner,
    sshBin,
    buildHerdrRemoteArgs(['status', '--json'], false),
    { timeoutMs: stepTimeout, env },
  )
  if (!probeRes.ok) {
    const firstErr = firstDiagLine(probeRes.stderr || probeRes.error?.message) || ''
    const looksMissingBin = /command not found|not found|enoent/i.test(firstErr) || probeRes.code === 127
    if (looksMissingBin) {
      const retryRes = await invokeRunner(
        runner,
        sshBin,
        buildHerdrRemoteArgs(['status', '--json'], true),
        { timeoutMs: stepTimeout, env },
      )
      if (retryRes.ok) {
        probeRes = retryRes
        useCommonPath = true
      }
    }
  }
  const probeDur = Math.max(0, Math.floor(Number(clock()) || 0) - probeStart)

  if (!probeRes.ok) {
    const errText = firstDiagLine(probeRes.stderr || probeRes.error?.message) || 'herdr status probe failed'
    const missingBin = /command not found|not found|enoent/i.test(errText) || probeRes.code === 127
    steps.push({
      id: 'herdr-probe',
      label: '远端 Herdr 探测',
      status: 'fail',
      durationMs: probeDur,
      detail: errText,
      hint: missingBin
        ? 'Install herdr on the remote host or ensure ~/.local/bin is on the remote non-interactive PATH.'
        : 'Ensure the herdr daemon is running on the remote host and its socket is accessible.',
    })
    steps.push({
      id: 'snapshot-read',
      label: '快照读取测试',
      status: 'skip',
      durationMs: 0,
      detail: 'Skipped because remote herdr daemon probe failed.',
    })
    const durationMs = Math.max(0, Math.floor(Number(clock()) || 0) - startedAt)
    return { ok: false, label, target: resolvedTarget, startedAt, durationMs, steps }
  }

  const probeJson = parseJsonSafe(probeRes.stdout)
  const version = firstNonEmpty(probeJson?.version, probeJson?.server?.version, probeJson?.client?.version)
  const sock = firstNonEmpty(
    probeJson?.socket_path,
    probeJson?.socketPath,
    probeJson?.socket,
    probeJson?.server?.socket_path,
    probeJson?.server?.socketPath,
    probeJson?.server?.socket,
  )
  const probeDetailParts = []
  if (version) probeDetailParts.push(`herdr ${version}`)
  if (sock) probeDetailParts.push(sock)
  steps.push({
    id: 'herdr-probe',
    label: '远端 Herdr 探测',
    status: 'pass',
    durationMs: probeDur,
    detail: probeDetailParts.length > 0 ? probeDetailParts.join(' · ') : 'Remote herdr daemon active',
  })

  // Step 4: Snapshot read test
  const snapStart = Math.max(0, Math.floor(Number(clock()) || 0))
  const snapRes = await invokeRunner(
    runner,
    sshBin,
    buildHerdrRemoteArgs(['api', 'snapshot'], useCommonPath),
    { timeoutMs: stepTimeout, env },
  )
  const snapDur = Math.max(0, Math.floor(Number(clock()) || 0) - snapStart)

  if (snapRes.ok) {
    const parsed = parseJsonSafe(snapRes.stdout)
    const body = isPlainObject(parsed?.result) ? parsed.result : parsed
    const snapshot = isPlainObject(body?.snapshot) ? body.snapshot : body
    const panes = Array.isArray(snapshot?.panes) ? snapshot.panes : null
    if (panes !== null) {
      steps.push({
        id: 'snapshot-read',
        label: '快照读取测试',
        status: 'pass',
        durationMs: snapDur,
        detail: `Snapshot OK (${panes.length} panes, ${snapDur}ms)`,
      })
      registry?.recordLatency?.(label, snapDur)
    } else {
      steps.push({
        id: 'snapshot-read',
        label: '快照读取测试',
        status: 'fail',
        durationMs: snapDur,
        detail: 'Remote herdr returned malformed snapshot JSON.',
        hint: 'Upgrade remote herdr so `herdr api snapshot` emits valid JSON.',
      })
    }
  } else {
    const errText = firstDiagLine(snapRes.stderr || snapRes.error?.message) || 'herdr snapshot read failed'
    steps.push({
      id: 'snapshot-read',
      label: '快照读取测试',
      status: 'fail',
      durationMs: snapDur,
      detail: errText,
      hint: 'Verify the remote herdr session is active and accepts API snapshot requests.',
    })
  }

  const durationMs = Math.max(0, Math.floor(Number(clock()) || 0) - startedAt)
  const ok = steps.every((s) => s.status === 'pass')
  return { ok, label, target: resolvedTarget, startedAt, durationMs, steps }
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
  #latencyHistory = new Map() // label -> number[] (rolling last 12 samples)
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
  async discover({ checkStatus = true, signal = null } = {}) {
    if (signal?.aborted) return this.list()
    const bin = this.#resolveHerdrBin()
    const runOpts = { timeoutMs: this.#timeoutMs, env: this.#env, ...(signal ? { signal } : {}) }
    const nextDiscovered = new Map()
    this.#lastDiscoveryError = null

    const listRes = await invokeRunner(this.#runner, bin, ['machine', 'list', '--json'], runOpts)
    if (signal?.aborted) return this.list()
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

    if (checkStatus && !signal?.aborted) {
      const statusRes = await invokeRunner(
        this.#runner,
        bin,
        ['machine', 'status', '--json'],
        { timeoutMs: this.#statusTimeoutMs, env: this.#env, ...(signal ? { signal } : {}) },
      )
      if (signal?.aborted) return this.list()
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
    for (const entry of nextDiscovered.values()) {
      if (entry.latencyMs !== null) this.recordLatency(entry.label, entry.latencyMs)
    }
    this.#hasDiscovered = true
    return this.list()
  }

  /** Record a latency measurement (ms) into a machine's rolling 12-sample history. */
  recordLatency(label, latencyMs) {
    if (!isValidMachineLabel(label)) return []
    const sample = finiteNonNeg(latencyMs)
    if (sample === null) return [...(this.#latencyHistory.get(label) ?? [])]
    const list = this.#latencyHistory.get(label) ?? []
    list.push(sample)
    if (list.length > MAX_LATENCY_HISTORY) {
      list.splice(0, list.length - MAX_LATENCY_HISTORY)
    }
    this.#latencyHistory.set(label, list)
    return [...list]
  }

  /** Return the rolling 12-sample latency history for a machine label. */
  getLatencyHistory(label) {
    if (!isValidMachineLabel(label)) return []
    return [...(this.#latencyHistory.get(label) ?? [])]
  }

  /** List concrete hosts from `~/.ssh/config`, annotating `alreadyManaged` against this registry. */
  listSshConfigHosts(opts = {}) {
    return listSshConfigHosts({ ...opts, registry: this })
  }

  /** Run structured 4-step diagnostics for a known machine in this registry. */
  diagnoseMachine(label, opts = {}) {
    return diagnoseMachine(label, {
      runner: opts.runner ?? this.#runner,
      timeoutMs: opts.timeoutMs ?? DEFAULT_DIAGNOSE_TIMEOUT_MS,
      env: opts.env ?? this.#env,
      sshBin: opts.sshBin ?? 'ssh',
      now: opts.now,
      registry: this,
    })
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
      latencyHistory: [...(this.#latencyHistory.get(label) ?? [])],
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
