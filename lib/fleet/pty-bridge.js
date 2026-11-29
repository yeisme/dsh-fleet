/**
 * Fleet V6 Interactive PTY & SSH Terminal Bridge:
 *  - Supports 4 interactive session modes (`shell`, `herdr-attach`, `ssh-shell`, `ssh-herdr`).
 *  - Dual PTY backend:
 *      1. Preferred: DSH host `ctx.subprocess.spawnTerminal(spec)` (native `node-pty`, process-tree managed);
 *      2. Fallback: zero-dependency POSIX `python3` PTY helper (`shell: false`) with JSON-framed stdin
 *         for lossless raw byte input + `TIOCSWINSZ` resize, plus injectable `spawnPty` for deterministic tests.
 *  - Strict security:
 *      - Fails closed when write policy is `'read-only'` (`{ ok: false, error: 'policy-read-only' }`).
 *      - For `ssh-shell` / `ssh-herdr`: resolves machine via `resolveMachine(label)`, refuses when
 *        `readOnly === true` (`{ ok: false, error: 'machine-read-only' }`), validates target via
 *        `assertValidSshTarget`, and builds a `shell: false` ssh argv array.
 *  - Bounded 128KB UTF-8 ring-buffer scrollback so reconnecting SSE clients get a clean `snapshot`
 *    followed by live `output` events, plus 30-minute idle GC with zero subscribers.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { discoverBinary } from '../herdr/discover.js'
import { parseRemotePaneId } from './providers/remote-herdr.js'
import { shellSingleQuote } from '../core/proc.js'
import {
  assertValidSshTarget,
  isValidMachineLabel,
  isValidSessionName,
  isValidSshTarget,
} from '../herdr/machines.js'

export const PTY_MODES = Object.freeze(['shell', 'herdr-attach', 'ssh-shell', 'ssh-herdr'])

const PTY_MODE_SET = new Set(PTY_MODES)
PTY_MODE_SET.add('attach')
const ALLOWED_WRITE_POLICIES = new Set(['all', 'dsh-only'])
const DEFAULT_COLS = 100
const DEFAULT_ROWS = 30
const MIN_COLS = 20
const MAX_COLS = 400
const MIN_ROWS = 5
const MAX_ROWS = 200
const DEFAULT_SCROLLBACK_BYTES = 128 * 1024
const DEFAULT_MAX_SESSIONS = 16
const DEFAULT_IDLE_TTL_MS = 30 * 60 * 1000
const DEFAULT_GC_INTERVAL_MS = 60 * 1000
const DEFAULT_GRACE_MS = 3000
const MAX_INPUT_BYTES = 64 * 1024
const MAX_ID_CHARS = 64
const SENSITIVE_ENV_RE = /KEY|PASSWORD|SECRET|TOKEN/i
const DSH_ENV_PREFIX = 'DSH_'
const HERDR_CONTEXT_KEYS = new Set(['HERDR_ENV', 'HERDR_PANE_ID', 'HERDR_TAB_ID', 'HERDR_WORKSPACE_ID'])
const PANE_TARGET_RE = /^[A-Za-z0-9:._-]{1,64}$/
const DEFAULT_EXITED_TTL_MS = 60 * 1000
const HERDR_WRAPPER = 'PATH=\"$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH\"; export PATH; command -v herdr >/dev/null 2>&1 || { echo \"dsh-fleet: herdr not found on remote PATH\" >&2; exit 127; }; exec herdr \"$@\"'

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Zero-dep POSIX Python 3 PTY wrapper:
 *  - argv: [cols, rows, program, ...args]
 *  - stdin receives newline-delimited JSON frames:
 *      {"t":"i","d":"<base64>"}  -> raw terminal input bytes
 *      {"t":"r","c":100,"r":30}  -> TIOCSWINSZ resize + SIGWINCH
 *      {"t":"k"}                 -> graceful terminate
 *  - stdout emits raw PTY output bytes directly.
 */
const PY_PTY_SCRIPT = [
  'import base64, errno, fcntl, json, os, pty, select, signal, struct, sys, termios',
  'cols = max(20, min(400, int(sys.argv[1])))',
  'rows = max(5, min(200, int(sys.argv[2])))',
  'cmd = sys.argv[3:]',
  'def set_winsize(fd, r, c):',
  '  try: fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))',
  '  except OSError: pass',
  'pid, master_fd = pty.fork()',
  'if pid == 0:',
  '  os.execvp(cmd[0], cmd)',
  'set_winsize(master_fd, rows, cols)',
  'stdin_fd = sys.stdin.fileno()',
  'stdout_fd = sys.stdout.fileno()',
  'os.set_blocking(master_fd, False)',
  'os.set_blocking(stdin_fd, False)',
  'in_buf = b""',
  'stdin_open = True',
  'exit_code = 0',
  'try:',
  '  while True:',
  '    fds = [master_fd] + ([stdin_fd] if stdin_open else [])',
  '    try: rlist, _, _ = select.select(fds, [], [], 0.25)',
  '    except InterruptedError: continue',
  '    if master_fd in rlist:',
  '      try:',
  '        data = os.read(master_fd, 16384)',
  '        if not data: break',
  '        os.write(stdout_fd, data)',
  '      except OSError as e:',
  '        if e.errno in (errno.EIO, errno.EBADF): break',
  '        if e.errno not in (errno.EAGAIN, errno.EWOULDBLOCK): break',
  '    if stdin_open and stdin_fd in rlist:',
  '      try: chunk = os.read(stdin_fd, 16384)',
  '      except OSError: chunk = b""',
  '      if not chunk:',
  '        stdin_open = False',
  '      else:',
  '        in_buf += chunk',
  '        while b"\\n" in in_buf:',
  '          line, in_buf = in_buf.split(b"\\n", 1)',
  '          if not line: continue',
  '          try: msg = json.loads(line.decode("utf-8"))',
  '          except Exception: continue',
  '          t = msg.get("t")',
  '          if t == "i":',
  '            try: raw = base64.b64decode(msg.get("d", ""))',
  '            except Exception: raw = b""',
  '            if raw:',
  '              try: os.write(master_fd, raw)',
  '              except OSError: pass',
  '          elif t == "r":',
  '            c = max(20, min(400, int(msg.get("c", cols))))',
  '            r = max(5, min(200, int(msg.get("r", rows))))',
  '            set_winsize(master_fd, r, c)',
  '            try: os.kill(pid, signal.SIGWINCH)',
  '            except OSError: pass',
  '          elif t == "k":',
  '            try: os.kill(pid, signal.SIGTERM)',
  '            except OSError: pass',
  '    try:',
  '      wpid, status = os.waitpid(pid, os.WNOHANG)',
  '      if wpid == pid:',
  '        exit_code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (status >> 8)',
  '        while True:',
  '          try:',
  '            rest = os.read(master_fd, 16384)',
  '            if not rest: break',
  '            os.write(stdout_fd, rest)',
  '          except OSError: break',
  '        break',
  '    except ChildProcessError: break',
  'finally:',
  '  try: os.close(master_fd)',
  '  except OSError: pass',
  'sys.exit(exit_code if exit_code >= 0 else 128 - exit_code)',
].join('\n')

function clampDimension(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const n = Math.floor(value)
  if (n < min) return min
  if (n > max) return max
  return n
}

function scrubEnv(baseEnv = process.env) {
  const out = {}
  if (!isPlainObject(baseEnv)) return out
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value !== 'string') continue
    if (SENSITIVE_ENV_RE.test(key)) continue
    if (key.toUpperCase().startsWith(DSH_ENV_PREFIX) || HERDR_CONTEXT_KEYS.has(key)) continue
    out[key] = value
  }
  out.TERM = 'xterm-256color'
  out.COLORTERM = 'truecolor'
  return out
}

function safeCwd(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') return null
  if (value.includes('\0') || /[\r\n]/.test(value)) return undefined
  return value.trim() || null
}

export function resolveHerdrTarget({ paneId = null, machine = null } = {}) {
  if (paneId === null || paneId === undefined || paneId === '') return { ok: true, rawPaneId: null, label: null }
  if (typeof paneId !== 'string' || !PANE_TARGET_RE.test(paneId) || paneId.startsWith('-')) return { ok: false, error: 'invalid-request', message: 'paneId must be a safe pane target.' }
  const remote = parseRemotePaneId(paneId)
  if (remote && machine && remote.label !== machine) return { ok: false, error: 'invalid-request', message: 'paneId machine label does not match machine.' }
  if (remote) return { ok: true, rawPaneId: remote.rawPaneId, label: remote.label }
  return { ok: true, rawPaneId: paneId, label: null }
}

export function classifyExit({ mode, exitCode, signal, durationMs = 0, tail = '', label = null } = {}) {
  if (exitCode === 0) return { hint: 'normal', message: '进程已结束' }
  if (mode === 'ssh-herdr' && exitCode === 127) return { hint: 'remote-herdr-missing', message: '远端未找到 herdr，可在「连接」里为该主机配置 herdr 路径' }
  if (exitCode === 127 && mode !== 'ssh-herdr') return { hint: 'herdr-not-found', message: '本机未找到 herdr 可执行文件' }
  if (exitCode === 255 && /Permission denied|Host key verification failed/i.test(tail)) return { hint: 'ssh-auth-failed', message: 'SSH 认证失败' }
  if (exitCode === 255 && durationMs < 15000) return { hint: 'ssh-connect-failed', message: label ? '无法连接到 ' + label : '无法建立 SSH 连接' }
  if ((mode === 'herdr-attach' || mode === 'ssh-herdr') && /not found|no such|unknown (agent|pane|target)/i.test(tail)) return { hint: 'herdr-target-missing', message: '该 pane 的 agent 已不存在' }
  if ((mode === 'herdr-attach' || mode === 'ssh-herdr') && /session .*not found|no such session|not running/i.test(tail)) return { hint: 'herdr-session-missing', message: 'herdr session 不存在或未运行' }
  return { hint: 'exited', message: '进程已退出' + (exitCode !== null && exitCode !== undefined ? ' (code ' + exitCode + ')' : signal ? ' (' + signal + ')' : '') }
}

function remoteHerdrCommand(args, remoteHerdrPath = null) {
  const normalized = Array.isArray(args) ? args.map(String) : []
  if (remoteHerdrPath) return ['exec', shellSingleQuote(remoteHerdrPath), ...normalized.map(shellSingleQuote)]
  return ['exec', 'sh', '-c', shellSingleQuote(HERDR_WRAPPER), 'herdr', ...normalized.map(shellSingleQuote)]
}

function remoteShellCommand(cwd) {
  if (!cwd) return []
  return ['exec', 'sh', '-c', shellSingleQuote('cd -- "$1" 2>/dev/null || echo "dsh-fleet: remote cwd unavailable" >&2; exec "${SHELL:-/bin/sh}" -l'), 'sh', shellSingleQuote(cwd)]
}

/**
 * Validate and normalize an interactive PTY open request.
 * Returns `{ ok: true, value }` or `{ ok: false, error: 'invalid-request', message }`.
 */
export function validatePtyRequest(request) {
  if (!isPlainObject(request)) {
    return { ok: false, error: 'invalid-request', message: 'Request must be an object.' }
  }
  const mode = request.mode ?? 'shell'
  if (typeof mode !== 'string' || !PTY_MODE_SET.has(mode)) {
    return { ok: false, error: 'invalid-request', message: `mode must be one of: ${PTY_MODES.join(', ')}.` }
  }

  let paneId = null
  if (request.paneId !== undefined && request.paneId !== null && request.paneId !== '') {
    if (typeof request.paneId !== 'string' || request.paneId.length > MAX_ID_CHARS || request.paneId.includes('\0')) {
      return { ok: false, error: 'invalid-request', message: 'paneId must be a valid string <= 64 chars.' }
    }
    paneId = request.paneId
  }

  const cwd = safeCwd(request.cwd)
  if (cwd === undefined) {
    return { ok: false, error: 'invalid-request', message: 'cwd must not contain control or newline characters.' }
  }
  if ((mode === 'shell' || mode === 'herdr-attach') && cwd !== null && !path.isAbsolute(cwd)) {
    return { ok: false, error: 'invalid-request', message: 'Local cwd must be an absolute path.' }
  }

  let machine = null
  if (mode === 'ssh-shell' || mode === 'ssh-herdr') {
    if (!isValidMachineLabel(request.machine) || String(request.machine).toLowerCase() === 'local') {
      return { ok: false, error: 'invalid-request', message: 'A valid remote machine label is required for SSH PTY modes.' }
    }
    machine = request.machine
  } else if (request.machine !== undefined && request.machine !== null && request.machine !== '') {
    if (typeof request.machine !== 'string' || (!isValidMachineLabel(request.machine) && request.machine !== 'local')) {
      return { ok: false, error: 'invalid-request', message: 'Invalid machine label.' }
    }
    machine = request.machine
  }

  let session = null
  if (request.session !== undefined && request.session !== null && request.session !== '') {
    if (!isValidSessionName(request.session)) {
      return { ok: false, error: 'invalid-request', message: 'Invalid session name.' }
    }
    session = request.session
  }

  if (request.cols !== undefined && (typeof request.cols !== 'number' || !Number.isFinite(request.cols) || request.cols < 1)) {
    return { ok: false, error: 'invalid-request', message: 'cols must be a positive number.' }
  }
  if (request.rows !== undefined && (typeof request.rows !== 'number' || !Number.isFinite(request.rows) || request.rows < 1)) {
    return { ok: false, error: 'invalid-request', message: 'rows must be a positive number.' }
  }

  const cols = clampDimension(request.cols, DEFAULT_COLS, MIN_COLS, MAX_COLS)
  const rows = clampDimension(request.rows, DEFAULT_ROWS, MIN_ROWS, MAX_ROWS)

  return {
    ok: true,
    value: { mode, paneId, cwd, machine, session, cols, rows },
  }
}

/**
 * Build a `shell: false` terminal spawn spec matching DSH `SubprocessTerminalSpawnSpec`.
 */
export function buildPtyCommandSpec({
  mode = 'shell', cwd = null, machine = null, target = null, paneId = null, session = null,
  resolvedSession = null, remoteHerdrPath = null, cols = DEFAULT_COLS, rows = DEFAULT_ROWS,
  shell = null, herdrBin = null, sshBin = 'ssh', env = process.env, home = os.homedir(),
  platform = process.platform, mux = null,
} = {}) {
  if (!PTY_MODE_SET.has(mode)) throw new Error('Unsupported PTY mode: ' + String(mode))
  const safeCols = clampDimension(cols, DEFAULT_COLS, MIN_COLS, MAX_COLS)
  const safeRows = clampDimension(rows, DEFAULT_ROWS, MIN_ROWS, MAX_ROWS)
  const localCwd = (mode === 'shell' || mode === 'herdr-attach' || mode === 'attach') && typeof cwd === 'string' && cwd !== '' && path.isAbsolute(cwd) ? path.resolve(cwd) : home
  const termEnv = { TERM: 'xterm-256color', COLORTERM: 'truecolor' }
  if (typeof env?.LANG === 'string' && env.LANG !== '') termEnv.LANG = env.LANG
  let argv
  let title
  if (mode === 'shell') {
    const chosenShell = typeof shell === 'string' && shell.trim() ? shell.trim() : (typeof env?.SHELL === 'string' && env.SHELL.trim() ? env.SHELL.trim() : (platform === 'win32' ? 'powershell.exe' : '/bin/zsh'))
    const shellBase = path.basename(chosenShell).toLowerCase()
    argv = ['zsh', 'bash', 'fish', 'sh'].includes(shellBase) ? [chosenShell, '-l'] : [chosenShell]
    title = path.basename(localCwd) || shellBase
  } else if (mode === 'herdr-attach' || mode === 'attach') {
    const bin = typeof herdrBin === 'string' && herdrBin.trim() ? herdrBin.trim() : (discoverBinary(null, { env, home, platform }).binaryPath ?? 'herdr')
    const resolved = resolveHerdrTarget({ paneId })
    if (!resolved.ok) throw new Error(resolved.message)
    if (resolved.rawPaneId) { argv = [bin, 'agent', 'attach', resolved.rawPaneId, '--takeover']; title = 'herdr · ' + resolved.rawPaneId }
    else {
      const sess = resolvedSession ?? session
      if (sess !== null && sess !== undefined && sess !== '' && !isValidSessionName(sess)) throw new Error('Invalid herdr session name')
      if (!sess) throw new Error('herdr-no-running-session')
      argv = [bin, 'session', 'attach', sess]; title = 'herdr · ' + sess
    }
  } else {
    assertValidSshTarget(target)
    const resolved = resolveHerdrTarget({ paneId, machine })
    if (!resolved.ok) throw new Error(resolved.message)
    const ssh = typeof sshBin === 'string' && sshBin.trim() ? sshBin.trim() : 'ssh'
    const purposeArgs = mux?.args?.(target, 'interactive') ?? ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'ControlMaster=no', '-o', 'ControlPath=none']
    let remoteCmd
    if (mode === 'ssh-herdr') {
      const sess = resolvedSession ?? session ?? null
      if (sess !== null && sess !== '' && !isValidSessionName(sess)) throw new Error('Invalid remote herdr session name')
      const herdrArgs = resolved.rawPaneId ? ['agent', 'attach', resolved.rawPaneId, '--takeover'] : ['session', 'attach', sess || 'default']
      remoteCmd = remoteHerdrCommand(herdrArgs, remoteHerdrPath)
    } else {
      const safeRemoteCwd = typeof cwd === 'string' && cwd.trim() ? cwd.trim() : null
      if (safeRemoteCwd && (safeRemoteCwd.includes('\0') || /[\r\n]/.test(safeRemoteCwd))) throw new Error('Remote cwd contains unsafe control characters')
      remoteCmd = remoteShellCommand(safeRemoteCwd)
    }
    argv = [ssh, '-tt', ...purposeArgs, target, ...(remoteCmd.length ? ['--', ...remoteCmd] : [])]
    const label = machine || target
    title = mode === 'ssh-herdr' ? 'ssh:' + label + (resolved.rawPaneId ? ' · ' + resolved.rawPaneId : ' · herdr') : 'ssh:' + label
  }
  return { mode, command: argv[0], args: argv.slice(1), argv, cwd: localCwd, cols: safeCols, rows: safeRows, terminalType: 'xterm-256color', graceMs: DEFAULT_GRACE_MS, env: termEnv, title, machine: machine ?? null, target: target ?? null, session: resolvedSession ?? session ?? null }
}

/* ------------------------------------------------------------------------------ UTF-8 ring buffer */

class ScrollbackRing {
  #maxBytes
  #chunks = []
  #totalBytes = 0
  #baseOffset = 0
  #endOffset = 0

  constructor(maxBytes = DEFAULT_SCROLLBACK_BYTES) {
    this.#maxBytes = Number.isInteger(maxBytes) && maxBytes >= 1024 ? maxBytes : DEFAULT_SCROLLBACK_BYTES
  }

  get bytes() { return this.#totalBytes }
  get baseOffset() { return this.#baseOffset }
  get endOffset() { return this.#endOffset }

  push(data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8')
    if (buf.length === 0) return
    this.#endOffset += buf.length
    if (buf.length >= this.#maxBytes) {
      const tail = sliceUtf8Tail(buf, this.#maxBytes)
      this.#chunks = [tail]
      this.#totalBytes = tail.length
      this.#baseOffset = this.#endOffset - tail.length
      return
    }
    this.#chunks.push(buf)
    this.#totalBytes += buf.length
    while (this.#totalBytes > this.#maxBytes && this.#chunks.length > 0) {
      const overflow = this.#totalBytes - this.#maxBytes
      const first = this.#chunks[0]
      if (first.length <= overflow) {
        this.#chunks.shift()
        this.#totalBytes -= first.length
        this.#baseOffset += first.length
      } else {
        const trimmed = trimUtf8Lead(first.subarray(overflow))
        this.#chunks[0] = trimmed
        this.#totalBytes -= (first.length - trimmed.length)
        this.#baseOffset += first.length - trimmed.length
        break
      }
    }
  }

  snapshot() {
    if (this.#chunks.length === 0) return ''
    return Buffer.concat(this.#chunks, this.#totalBytes).toString('utf8')
  }

  from(offset) {
    const start = Math.max(this.#baseOffset, Number.isFinite(offset) ? Math.floor(offset) : this.#baseOffset)
    if (start >= this.#endOffset) return ''
    const all = Buffer.concat(this.#chunks, this.#totalBytes)
    return all.subarray(start - this.#baseOffset).toString('utf8')
  }

  clear() {
    this.#chunks = []
    this.#totalBytes = 0
    this.#baseOffset = this.#endOffset
  }
}

function trimUtf8Lead(buf) {
  let offset = 0
  while (offset < buf.length && (buf[offset] & 0xc0) === 0x80) offset += 1
  return offset === 0 ? buf : buf.subarray(offset)
}

function sliceUtf8Tail(buf, maxBytes) {
  if (buf.length <= maxBytes) return buf
  return trimUtf8Lead(buf.subarray(buf.length - maxBytes))
}

/* ------------------------------------------------------------------------------ backend adapters */

function wrapTerminalHandle(handle, backend) {
  const dataListeners = new Set()
  const exitListeners = new Set()
  let exited = false
  let exitInfo = null
  const decoder = new StringDecoder('utf8')

  const emitData = (chunk) => {
    const text = Buffer.isBuffer(chunk) ? decoder.write(chunk) : String(chunk ?? '')
    if (text === '') return
    for (const fn of [...dataListeners]) {
      try { fn(text) } catch { /* ignore */ }
    }
  }

  const emitExit = (info) => {
    if (exited) return
    exited = true
    exitInfo = {
      exitCode: typeof info?.exitCode === 'number' ? info.exitCode : (typeof info?.code === 'number' ? info.code : null),
      signal: typeof info?.signal === 'string' ? info.signal : null,
    }
    for (const fn of [...exitListeners]) {
      try { fn(exitInfo) } catch { /* ignore */ }
    }
  }

  // Shape A: DSH SubprocessTerminalHandle (`output: Readable`, `done: Promise<SubprocessOutcome>`)
  if (handle.output && typeof handle.output.on === 'function') {
    handle.output.on('data', emitData)
    handle.output.on('error', () => {})
  } else if (typeof handle.onData === 'function') {
    handle.onData(emitData)
  }

  if (handle.done && typeof handle.done.then === 'function') {
    handle.done.then(
      (outcome) => emitExit(outcome ?? { exitCode: 0, signal: null }),
      () => emitExit({ exitCode: 1, signal: null }),
    )
  } else if (typeof handle.onExit === 'function') {
    handle.onExit(emitExit)
  }

  return {
    backend,
    pid: Number.isInteger(handle.pid) ? handle.pid : null,
    onData(fn) {
      dataListeners.add(fn)
      return () => { dataListeners.delete(fn) }
    },
    onExit(fn) {
      if (exited) {
        queueMicrotask(() => fn(exitInfo))
        return () => {}
      }
      exitListeners.add(fn)
      return () => { exitListeners.delete(fn) }
    },
    async write(data) {
      if (exited) return
      await handle.write?.(data)
    },
    async resize(cols, rows) {
      if (exited) return
      await handle.resize?.(cols, rows)
    },
    async terminate() {
      if (typeof handle.terminate === 'function') {
        await handle.terminate()
      } else if (typeof handle.close === 'function') {
        await handle.close()
      } else if (typeof handle.kill === 'function') {
        await handle.kill('SIGTERM')
      }
      emitExit({ exitCode: null, signal: 'SIGTERM' })
    },
  }
}

function spawnPythonPty(spec, { spawn = nodeSpawn, baseEnv = process.env, pythonBin = 'python3' } = {}) {
  const child = spawn(
    pythonBin,
    ['-u', '-c', PY_PTY_SCRIPT, String(spec.cols), String(spec.rows), ...spec.argv],
    {
      cwd: spec.cwd,
      env: { ...scrubEnv(baseEnv), ...spec.env },
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )

  const dataListeners = new Set()
  const exitListeners = new Set()
  let exited = false
  let exitInfo = null
  const decoder = new StringDecoder('utf8')

  const emitData = (chunk) => {
    const text = Buffer.isBuffer(chunk) ? decoder.write(chunk) : String(chunk ?? '')
    if (text === '') return
    for (const fn of [...dataListeners]) {
      try { fn(text) } catch { /* ignore */ }
    }
  }

  const emitExit = (code, signal) => {
    if (exited) return
    exited = true
    exitInfo = {
      exitCode: typeof code === 'number' ? code : null,
      signal: typeof signal === 'string' ? signal : null,
    }
    for (const fn of [...exitListeners]) {
      try { fn(exitInfo) } catch { /* ignore */ }
    }
  }

  child.stdout?.on('data', emitData)
  child.stderr?.on('data', emitData)
  child.once('error', () => emitExit(1, null))
  child.once('close', (code, signal) => emitExit(code, signal))

  const sendControl = (payload) => {
    if (exited || !child.stdin || child.stdin.destroyed || !child.stdin.writable) return
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`)
    } catch { /* pipe already closed */ }
  }

  return {
    backend: 'python-pty',
    pid: Number.isInteger(child.pid) ? child.pid : null,
    onData(fn) {
      dataListeners.add(fn)
      return () => { dataListeners.delete(fn) }
    },
    onExit(fn) {
      if (exited) {
        queueMicrotask(() => fn(exitInfo))
        return () => {}
      }
      exitListeners.add(fn)
      return () => { exitListeners.delete(fn) }
    },
    async write(data) {
      if (exited) return
      const encoded = Buffer.from(String(data), 'utf8').toString('base64')
      sendControl({ t: 'i', d: encoded })
    },
    async resize(cols, rows) {
      if (exited) return
      sendControl({ t: 'r', c: cols, r: rows })
    },
    async terminate() {
      if (exited) return
      sendControl({ t: 'k' })
      try { child.stdin?.end?.() } catch { /* ignore */ }
      try { child.kill?.('SIGTERM') } catch { /* ignore */ }
      const killTimer = setTimeout(() => {
        if (!exited) {
          try { child.kill?.('SIGKILL') } catch { /* ignore */ }
        }
      }, 1000)
      killTimer.unref?.()
      await new Promise((resolve) => {
        if (exited) {
          clearTimeout(killTimer)
          resolve()
          return
        }
        const done = () => {
          clearTimeout(killTimer)
          resolve()
        }
        exitListeners.add(done)
        const waitCap = setTimeout(done, 1500)
        waitCap.unref?.()
      })
    },
  }
}

/* ------------------------------------------------------------------------------ PtyBridge */

export class PtyBridge {
  #subprocess
  #spawnPty
  #spawn
  #resolveMachine
  #store
  #policy
  #env
  #home
  #platform
  #herdrBin
  #sshBin
  #pythonBin
  #maxScrollbackBytes
  #maxSessions
  #idleTtlMs
  #exitedTtlMs
  #now
  #logger
  #mux

  #sessions = new Map()
  #gcTimer = null
  #closed = false

  /**
   * @param {object} [opts]
   * @param {{ spawnTerminal?: Function }} [opts.subprocess] DSH official `ctx.subprocess`
   * @param {(spec: object) => Promise<object> | object} [opts.spawnPty] injectable PTY factory for tests
   * @param {Function} [opts.spawn] injectable child_process.spawn for python3 fallback
   * @param {(label: string) => object | Promise<object | null>} [opts.resolveMachine]
   * @param {{ policy?: string }} [opts.store]
   * @param {string | { write?: string } | (() => string | { write?: string })} [opts.policy]
   * @param {object} [opts.env]
   * @param {string} [opts.home]
   * @param {string} [opts.platform]
   * @param {string | null} [opts.herdrBin]
   * @param {string} [opts.sshBin='ssh']
   * @param {string} [opts.pythonBin='python3']
   * @param {number} [opts.maxScrollbackBytes=131072]
   * @param {number} [opts.maxSessions=16]
   * @param {number} [opts.idleTtlMs=1800000]
   * @param {number} [opts.gcIntervalMs=60000]
   * @param {() => number} [opts.now]
   * @param {{ warn?: Function }} [opts.logger]
   */
  constructor({
    subprocess = null,
    spawnPty = null,
    spawn = nodeSpawn,
    resolveMachine = null,
    store = null,
    policy = null,
    env = process.env,
    home = os.homedir(),
    platform = process.platform,
    herdrBin = null,
    sshBin = 'ssh',
    pythonBin = 'python3',
    maxScrollbackBytes = DEFAULT_SCROLLBACK_BYTES,
    maxSessions = DEFAULT_MAX_SESSIONS,
    idleTtlMs = DEFAULT_IDLE_TTL_MS,
    exitedTtlMs = DEFAULT_EXITED_TTL_MS,
    gcIntervalMs = DEFAULT_GC_INTERVAL_MS,
    now = Date.now,
    logger = null,
    mux = null,
  } = {}) {
    this.#subprocess = subprocess && typeof subprocess.spawnTerminal === 'function' ? subprocess : null
    this.#spawnPty = typeof spawnPty === 'function' ? spawnPty : null
    this.#spawn = typeof spawn === 'function' ? spawn : nodeSpawn
    this.#resolveMachine = typeof resolveMachine === 'function' ? resolveMachine : null
    this.#store = isPlainObject(store) ? store : null
    this.#policy = policy
    this.#env = env
    this.#home = home
    this.#platform = platform
    this.#herdrBin = herdrBin
    this.#sshBin = sshBin
    this.#pythonBin = pythonBin
    this.#maxScrollbackBytes = Number.isInteger(maxScrollbackBytes) && maxScrollbackBytes >= 1024
      ? maxScrollbackBytes
      : DEFAULT_SCROLLBACK_BYTES
    this.#maxSessions = Number.isInteger(maxSessions) && maxSessions >= 1 ? maxSessions : DEFAULT_MAX_SESSIONS
    this.#idleTtlMs = Number.isFinite(idleTtlMs) && idleTtlMs > 0 ? Math.floor(idleTtlMs) : DEFAULT_IDLE_TTL_MS
    this.#exitedTtlMs = Number.isFinite(exitedTtlMs) && exitedTtlMs > 0 ? Math.floor(exitedTtlMs) : DEFAULT_EXITED_TTL_MS
    this.#now = typeof now === 'function' ? now : Date.now
    this.#logger = logger
    this.#mux = mux

    const interval = Number.isFinite(gcIntervalMs) && gcIntervalMs >= 1000 ? Math.floor(gcIntervalMs) : DEFAULT_GC_INTERVAL_MS
    this.#gcTimer = setInterval(() => {
      void this.sweepIdle()
    }, interval)
    this.#gcTimer.unref?.()
  }

  /**
   * Open an interactive PTY session (`shell`, `herdr-attach`, `ssh-shell`, or `ssh-herdr`).
   */
  async open({
    mode = 'shell',
    paneId = null,
    cwd = null,
    machine = null,
    session = null,
    cols = DEFAULT_COLS,
    rows = DEFAULT_ROWS,
    policy,
  } = {}) {
    if (this.#closed) {
      return { ok: false, error: 'bridge-closed', message: 'PTY bridge is closed.' }
    }

    const writePolicy = this.#resolveWritePolicy(policy)
    if (!ALLOWED_WRITE_POLICIES.has(writePolicy)) {
      return {
        ok: false,
        error: 'policy-read-only',
        message: 'Interactive terminal sessions are blocked under read-only policy.',
      }
    }

    const validated = validatePtyRequest({ mode, paneId, cwd, machine, session, cols, rows })
    if (!validated.ok) {
      return validated
    }
    const req = validated.value
    const targetCheck = resolveHerdrTarget({ paneId: req.paneId, machine: req.machine })
    if (!targetCheck.ok) return targetCheck

    if (this.#sessions.size >= this.#maxSessions) {
      await this.sweepIdle()
      if (this.#sessions.size >= this.#maxSessions) {
        return {
          ok: false,
          error: 'too-many-sessions',
          message: `Maximum concurrent PTY sessions (${this.#maxSessions}) reached.`,
        }
      }
    }

    let resolvedTarget = null
    let resolvedSession = req.session
    if (req.mode === 'ssh-shell' || req.mode === 'ssh-herdr') {
      if (!this.#resolveMachine) {
        return { ok: false, error: 'unknown-machine', message: `Machine "${req.machine}" could not be resolved.` }
      }
      const record = await this.#resolveMachine(req.machine)
      if (!isPlainObject(record)) {
        return { ok: false, error: 'unknown-machine', message: `Unknown machine "${req.machine}".` }
      }
      if (record.readOnly === true) {
        return {
          ok: false,
          error: 'machine-read-only',
          message: 'This remote machine is locked read-only.',
        }
      }
      const rawTarget = typeof record.target === 'string' ? record.target : ''
      if (!isValidSshTarget(rawTarget)) {
        return { ok: false, error: 'invalid-request', message: 'Machine has an invalid SSH target.' }
      }
      assertValidSshTarget(rawTarget)
      resolvedTarget = rawTarget
      if (resolvedSession === null && typeof record.session === 'string' && isValidSessionName(record.session)) {
        resolvedSession = record.session
      }
      if (req.mode.startsWith('ssh-')) await this.#mux?.warm?.(resolvedTarget, { timeoutMs: 1500 }).catch(() => {})
    }

    let spec
    try {
      spec = buildPtyCommandSpec({
        mode: req.mode,
        cwd: req.cwd,
        machine: req.machine,
        target: resolvedTarget,
        session: resolvedSession,
        paneId: req.paneId,
        mux: this.#mux,
        cols: req.cols,
        rows: req.rows,
        herdrBin: this.#herdrBin,
        sshBin: this.#sshBin,
        env: this.#env,
        home: this.#home,
        platform: this.#platform,
      })
    } catch (error) {
      return { ok: false, error: 'invalid-request', message: String(error?.message ?? 'Invalid PTY command spec.') }
    }

    let adapter
    try {
      adapter = await this.#spawnBackend(spec)
    } catch (error) {
      this.#logger?.warn?.('fleet-pty: spawn failed: %s', String(error?.code ?? error?.name ?? 'Error'))
      return { ok: false, error: 'spawn-failed', message: String(error?.message ?? 'Failed to start PTY session.') }
    }

    const now = this.#clock()
    const id = `pty-${randomBytes(6).toString('hex')}`
    const scrollback = new ScrollbackRing(this.#maxScrollbackBytes)

    const entry = {
      id,
      mode: req.mode,
      paneId: req.paneId,
      cwd: req.cwd ?? spec.cwd,
      machine: req.machine,
      target: resolvedTarget,
      session: resolvedSession,
      cols: spec.cols,
      rows: spec.rows,
      title: spec.title,
      backend: adapter.backend,
      pid: adapter.pid,
      adapter,
      scrollback,
      subscribers: new Set(),
      alive: true,
      exitCode: null,
      signal: null,
      createdAt: now,
      lastActivityAt: now,
      idleSince: now,
      state: 'running',
      exitedAt: null,
      hint: null,
      durationMs: null,
    }

    adapter.onData((chunk) => {
      entry.lastActivityAt = this.#clock()
      entry.scrollback.push(chunk)
      for (const listener of [...entry.subscribers]) {
        try {
          listener({ type: 'output', sessionId: id, data: chunk, offset: entry.scrollback.endOffset })
        } catch { /* broken listener must not break session */ }
      }
    })

    adapter.onExit((info) => {
      if (!entry.alive) return
      entry.alive = false
      entry.state = 'exited'
      entry.exitCode = info?.exitCode ?? null
      entry.signal = info?.signal ?? null
      entry.lastActivityAt = this.#clock()
      entry.exitedAt = entry.lastActivityAt
      entry.durationMs = entry.exitedAt - entry.createdAt
      const classified = classifyExit({ mode: entry.mode, exitCode: entry.exitCode, signal: entry.signal, durationMs: entry.durationMs, tail: entry.scrollback.snapshot().slice(-2048), label: entry.machine })
      entry.hint = classified.hint
      if (entry.subscribers.size === 0) entry.idleSince = entry.lastActivityAt
      for (const listener of [...entry.subscribers]) {
        try {
          listener({ type: 'exit', sessionId: id, exitCode: entry.exitCode, signal: entry.signal, hint: entry.hint, durationMs: entry.durationMs })
        } catch { /* ignore */ }
      }
    })

    this.#sessions.set(id, entry)

    return {
      ok: true,
      id,
      sessionId: id,
      mode: entry.mode,
      paneId: entry.paneId,
      cwd: entry.cwd,
      machine: entry.machine,
      session: entry.session,
      cols: entry.cols,
      rows: entry.rows,
      title: entry.title,
      backend: entry.backend,
      pid: entry.pid,
      createdAt: entry.createdAt,
    }
  }

  /**
   * Subscribe to a PTY session stream. Immediately delivers a `snapshot` frame with bounded scrollback
   * (plus `exit` if already exited), followed by live `output` / `exit` frames.
   * Returns an unsubscribe function, or `null` if `id` does not exist.
   */
  subscribe(id, listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('PtyBridge.subscribe: listener must be a function')
    }
    const entry = this.#sessions.get(id)
    if (!entry) return null

    entry.subscribers.add(listener)
    entry.idleSince = null

    try {
      listener({
        type: 'snapshot',
        sessionId: entry.id,
        data: entry.scrollback.snapshot(),
        cols: entry.cols,
        rows: entry.rows,
        mode: entry.mode,
        machine: entry.machine,
        title: entry.title,
        alive: entry.alive,
        exitCode: entry.exitCode,
        signal: entry.signal,
        resume: false,
        offset: entry.scrollback.endOffset,
      })
      if (!entry.alive) {
        listener({
          type: 'exit',
          sessionId: entry.id,
          exitCode: entry.exitCode,
          signal: entry.signal,
          hint: entry.hint,
          durationMs: entry.durationMs,
        })
      }
    } catch { /* ignore */ }

    let active = true
    return () => {
      if (!active) return
      active = false
      entry.subscribers.delete(listener)
      if (entry.subscribers.size === 0) {
        entry.idleSince = this.#clock()
      }
    }
  }

  /** Write raw input data to a live PTY session. */
  async write(id, data) {
    const entry = this.#sessions.get(id)
    if (!entry) return { ok: false, error: 'unknown-session', message: 'PTY session not found.' }
    if (!entry.alive) return { ok: false, error: 'session-closed', message: 'PTY session has already exited.' }
    if (typeof data !== 'string') return { ok: false, error: 'invalid-request', message: 'data must be a string.' }
    if (Buffer.byteLength(data, 'utf8') > MAX_INPUT_BYTES) {
      return { ok: false, error: 'payload-too-large', message: 'PTY input chunk is too large.' }
    }
    entry.lastActivityAt = this.#clock()
    await entry.adapter.write(data)
    return { ok: true, sessionId: id }
  }

  /** Resize a live PTY session (`cols` x `rows`). */
  async resize(id, cols, rows) {
    const entry = this.#sessions.get(id)
    if (!entry) return { ok: false, error: 'unknown-session', message: 'PTY session not found.' }
    if (!entry.alive) return { ok: false, error: 'session-closed', message: 'PTY session has already exited.' }
    if (typeof cols !== 'number' || !Number.isFinite(cols) || typeof rows !== 'number' || !Number.isFinite(rows)) {
      return { ok: false, error: 'invalid-request', message: 'cols and rows must be finite numbers.' }
    }
    const nextCols = clampDimension(cols, entry.cols, MIN_COLS, MAX_COLS)
    const nextRows = clampDimension(rows, entry.rows, MIN_ROWS, MAX_ROWS)
    entry.cols = nextCols
    entry.rows = nextRows
    entry.lastActivityAt = this.#clock()
    await entry.adapter.resize(nextCols, nextRows)
    return { ok: true, sessionId: id, cols: nextCols, rows: nextRows }
  }

  /** Gracefully terminate and remove one PTY session. */
  async close(id) {
    const entry = this.#sessions.get(id)
    if (!entry) return { ok: false, error: 'unknown-session', message: 'PTY session not found.' }
    this.#sessions.delete(id)
    try {
      await entry.adapter.terminate()
    } catch { /* already terminated */ }
    entry.subscribers.clear()
    entry.scrollback.clear()
    return { ok: true, sessionId: id, closed: true }
  }

  /** Get one session summary by id, or null. */
  get(id) {
    const entry = this.#sessions.get(id)
    return entry ? this.#summarize(entry) : null
  }

  /** List all tracked PTY sessions. */
  list() {
    return [...this.#sessions.values()].map((entry) => this.#summarize(entry))
  }

  /** Close idle sessions with zero subscribers past `idleTtlMs`. */
  async sweepIdle() {
    const now = this.#clock()
    const expired = []
    for (const entry of this.#sessions.values()) {
      const ttl = entry.state === 'exited' ? this.#exitedTtlMs : this.#idleTtlMs
      if (entry.subscribers.size === 0 && entry.idleSince !== null && now - entry.idleSince >= ttl) {
        expired.push(entry.id)
      }
    }
    for (const id of expired) {
      await this.close(id)
    }
    return expired
  }

  /** Terminate all active PTY sessions and stop idle GC timer. */
  async closeAll() {
    this.#closed = true
    if (this.#gcTimer !== null) {
      clearInterval(this.#gcTimer)
      this.#gcTimer = null
    }
    const ids = [...this.#sessions.keys()]
    await Promise.allSettled(ids.map((id) => this.close(id)))
  }

  async #spawnBackend(spec) {
    if (this.#spawnPty) {
      const handle = await this.#spawnPty(spec)
      return wrapTerminalHandle(handle, 'custom')
    }
    if (this.#subprocess) {
      const handle = await this.#subprocess.spawnTerminal({
        argv: spec.argv,
        cwd: spec.cwd,
        env: spec.env,
        rows: spec.rows,
        cols: spec.cols,
        terminalType: spec.terminalType,
        graceMs: spec.graceMs,
      })
      return wrapTerminalHandle(handle, 'dsh-subprocess')
    }
    return spawnPythonPty(spec, {
      spawn: this.#spawn,
      baseEnv: this.#env,
      pythonBin: this.#pythonBin,
    })
  }

  setSubprocess(subprocess) {
    this.#subprocess = subprocess && typeof subprocess.spawnTerminal === 'function' ? subprocess : null
  }

  #resolveWritePolicy(overridePolicy) {
    if (typeof overridePolicy === 'string') return overridePolicy
    if (isPlainObject(overridePolicy) && typeof overridePolicy.write === 'string') return overridePolicy.write
    if (this.#store && typeof this.#store.policy === 'string') return this.#store.policy
    const configured = typeof this.#policy === 'function' ? this.#policy() : this.#policy
    if (typeof configured === 'string') return configured
    if (isPlainObject(configured) && typeof configured.write === 'string') return configured.write
    return 'read-only'
  }

  #summarize(entry) {
    return {
      id: entry.id,
      sessionId: entry.id,
      mode: entry.mode,
      paneId: entry.paneId,
      cwd: entry.cwd,
      machine: entry.machine,
      session: entry.session,
      cols: entry.cols,
      rows: entry.rows,
      title: entry.title,
      backend: entry.backend,
      pid: entry.pid,
      alive: entry.alive,
      state: entry.state,
      exitCode: entry.exitCode,
      signal: entry.signal,
      hint: entry.hint,
      subscribers: entry.subscribers.size,
      scrollbackBytes: entry.scrollback.bytes,
      createdAt: entry.createdAt,
      lastActivityAt: entry.lastActivityAt,
    }
  }

  #clock() {
    const value = Number(this.#now())
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
  }
}
