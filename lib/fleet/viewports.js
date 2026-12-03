/**
 * V25 Herdr Zero-Write Remote & Local Viewport Lease Manager.
 *
 * Manages transient, read-first viewports keyed by `${machine}:${paneId}` with:
 *  - refCounted leases across transcript, screen, diff, and status channels
 *  - local `fs.watch` (250ms debounce, 1s `stat` polling fallback) + incremental `readFrames({ after })`
 *  - remote one-shot Python locate (`confineFile` parity) + SSH `tail -c +<offset+1> -F` (`shell: false`)
 *    parsed locally via `lib/transcripts/reader.js` (per-host cap 4, global cap 16, 2MB initial tail)
 *  - on-demand debounced remote Git diff via `SshDataPlane.git()`
 *  - explicit release + SSE-disconnect / 20s heartbeat GC + PTY grace release
 *  - lightweight takeover guardrails (write policy, expectRevision, key whitelist, 64KB cap, 2 req/s, audit)
 *
 * ZERO-WRITE INVARIANT: This module is strictly decoupled from host session persistence.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import nodeFs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readFrames, supportsKind } from '../transcripts/index.js'
import { locate } from '../transcripts/locate.js'
import { parseLines } from '../transcripts/reader.js'
import * as agy from '../transcripts/agy.js'
import * as claude from '../transcripts/claude.js'
import * as codex from '../transcripts/codex.js'
import * as pi from '../transcripts/pi.js'
import { SshDataPlane } from '../data-plane/ssh.js'
import { assertValidSshTarget } from '../herdr/machines.js'

export const VIEWPORT_CHANNELS = Object.freeze(['transcript', 'screen', 'diff', 'status'])
export const VIEWPORT_KEY_WHITELIST = Object.freeze(['ctrl+c', 'enter', 'escape', 'up', 'down', 'left', 'right'])
export const MAX_ACTION_TEXT_BYTES = 64 * 1024
export const MAX_TAILS_PER_HOST = 4
export const MAX_TAILS_GLOBAL = 16
export const REMOTE_TAIL_INITIAL_WINDOW_BYTES = 2 * 1024 * 1024
export const DEFAULT_WATCH_DEBOUNCE_MS = 250
export const DEFAULT_POLL_INTERVAL_MS = 1000
export const DEFAULT_LEASE_GC_MS = 20_000
export const DEFAULT_PTY_GRACE_MS = 20_000
export const DEFAULT_DIFF_DEBOUNCE_MS = 350
export const ACTION_RATE_LIMIT_PER_SEC = 2

const CHANNEL_SET = new Set(VIEWPORT_CHANNELS)
const ALLOWED_KEY_SET = new Set(VIEWPORT_KEY_WHITELIST)
const ADAPTERS = { pi, claude, codex, agy }
const KIND_ALIASES = new Map([
  ['pi', 'pi'],
  ['claude', 'claude'],
  ['claude-code', 'claude'],
  ['claudecode', 'claude'],
  ['codex', 'codex'],
  ['agy', 'agy'],
  ['antigravity', 'agy'],
  ['antigravity-cli', 'agy'],
])
const NEWLINE = 0x0a
const TAIL_RESET_RE = /file truncated|has been replaced|following end of new file|has become accessible/i
const WRITE_TOOL_RE = /write|edit|patch|bash|shell|exec|create|delete|rm|mv|apply/i
const UNSAFE_TEXT_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/

/**
 * Python 3 remote transcript locator replicating `lib/transcripts/locate.js` `confineFile` security checks:
 *  - lexical path folding + root prefix + os.sep check
 *  - `.jsonl` suffix check
 *  - `os.path.realpath` re-verification inside `real_root + os.sep`
 *  - regular file check (`stat.S_ISREG`)
 *  - returns JSON `{ ok, path, dev, ino, size }` or `{ ok: false, reason }`
 */
export const REMOTE_LOCATE_PY = [
  'import json, os, re, stat, sys',
  'kind = (sys.argv[1] if len(sys.argv) > 1 else "").strip().lower()',
  'cwd = (sys.argv[2] if len(sys.argv) > 2 else "").strip()',
  'session_val = (sys.argv[3] if len(sys.argv) > 3 else "").strip()',
  'ALIASES = {"pi":"pi","claude":"claude","claude-code":"claude","claudecode":"claude","codex":"codex","agy":"agy","antigravity":"agy","antigravity-cli":"agy"}',
  'kind = ALIASES.get(kind, "")',
  'home = os.path.abspath(os.path.expanduser("~"))',
  'ROOTS = {',
  '  "pi": os.path.join(home, ".pi", "agent", "sessions"),',
  '  "claude": os.path.join(home, ".claude", "projects"),',
  '  "codex": os.path.join(home, ".codex", "sessions"),',
  '  "agy": os.path.join(home, ".gemini", "antigravity-cli", "brain"),',
  '}',
  'def out(obj):',
  '  sys.stdout.write(json.dumps(obj) + "\\n")',
  '  sys.exit(0)',
  'root = ROOTS.get(kind)',
  'if not root:',
  '  out({"ok": False, "reason": "unsupported-agent"})',
  'sep = os.sep',
  'def is_inside(base, cand):',
  '  prefix = base if base.endswith(sep) else base + sep',
  '  return cand.startswith(prefix)',
  'def confine(raw):',
  '  if not isinstance(raw, str) or not raw or "\\x00" in raw or not os.path.isabs(raw):',
  '    return {"ok": False, "reason": "no-transcript"}',
  '  lexical = os.path.abspath(raw)',
  '  try: real_root = os.path.realpath(root)',
  '  except OSError: real_root = None',
  '  if not is_inside(root, lexical) and not (real_root and is_inside(real_root, lexical)):',
  '    return {"ok": False, "reason": "no-transcript"}',
  '  if not lexical.endswith(".jsonl"):',
  '    return {"ok": False, "reason": "no-transcript"}',
  '  if not os.path.exists(lexical):',
  '    return {"ok": False, "reason": "not-yet"}',
  '  try: real = os.path.realpath(lexical)',
  '  except OSError: return {"ok": False, "reason": "no-transcript"}',
  '  if not real_root or not is_inside(real_root, real) or not real.endswith(".jsonl"):',
  '    return {"ok": False, "reason": "no-transcript"}',
  '  try: st = os.stat(real)',
  '  except OSError: return {"ok": False, "reason": "unreadable"}',
  '  if not stat.S_ISREG(st.st_mode):',
  '    return {"ok": False, "reason": "unreadable"}',
  '  return {"ok": True, "path": real, "dev": st.st_dev, "ino": st.st_ino, "size": st.st_size}',
  'if session_val and ("/" in session_val or "\\\\" in session_val):',
  '  cand = session_val if os.path.isabs(session_val) else (os.path.abspath(os.path.join(cwd, session_val)) if cwd else "")',
  '  out(confine(cand))',
  'def newest_jsonl(d, sid):',
  '  best = None',
  '  try: names = os.listdir(d)',
  '  except OSError: return None',
  '  for n in names:',
  '    if not n.endswith(".jsonl") or (sid and sid not in n): continue',
  '    f = os.path.join(d, n)',
  '    try: st = os.stat(f)',
  '    except OSError: continue',
  '    if stat.S_ISREG(st.st_mode):',
  '      key = (st.st_mtime, n)',
  '      if best is None or key > best[0]: best = (key, f)',
  '  return best[1] if best else None',
  'best_path = None',
  'if kind in ("claude", "pi") and cwd:',
  '  dirs = [os.path.join(root, "--" + re.sub(r"[/\\\\:]", "-", cwd.lstrip("/\\\\")) + "--")] if kind == "pi" else list(dict.fromkeys([os.path.join(root, re.sub(r"[^A-Za-z0-9]", "-", cwd)), os.path.join(root, re.sub(r"[/\\\\]", "-", cwd))]))',
  '  best = None',
  '  for d in dirs:',
  '    f = newest_jsonl(d, session_val)',
  '    if f:',
  '      try: m = os.stat(f).st_mtime',
  '      except OSError: m = 0',
  '      if best is None or m > best[0]: best = (m, f)',
  '  best_path = best[1] if best else None',
  'elif kind == "codex":',
  '  cands = []',
  '  for dirpath, _, filenames in os.walk(root):',
  '    for n in filenames:',
  '      if n.startswith("rollout-") and n.endswith(".jsonl"):',
  '        f = os.path.join(dirpath, n)',
  '        if session_val and session_val in n:',
  '          best_path = f',
  '          break',
  '        try: cands.append((os.stat(f).st_mtime, f))',
  '        except OSError: pass',
  '    if best_path: break',
  '  if not best_path and not session_val and cwd:',
  '    cands.sort(reverse=True)',
  '    norm_cwd = os.path.realpath(cwd) if os.path.exists(cwd) else os.path.abspath(cwd)',
  '    for _, f in cands[:40]:',
  '      chk = confine(f)',
  '      if not chk.get("ok"): continue',
  '      try:',
  '        with open(chk["path"], "r", encoding="utf-8", errors="ignore") as fh:',
  '          first = fh.readline(131072)',
  '        rec = json.loads(first)',
  '        p = rec.get("payload") if isinstance(rec, dict) else None',
  '        if isinstance(p, dict) and not p.get("parent_thread_id"):',
  '          rcwd = p.get("cwd") or ""',
  '          rcwd_n = os.path.realpath(rcwd) if rcwd and os.path.exists(rcwd) else (os.path.abspath(rcwd) if rcwd else "")',
  '          if rcwd_n == norm_cwd:',
  '            best_path = chk["path"]',
  '            break',
  '      except Exception: pass',
  'elif kind == "agy":',
  '  if session_val and session_val not in (".", ".."):',
  '    direct = os.path.join(root, session_val, ".system_generated", "logs", "transcript.jsonl")',
  '    if confine(direct).get("ok"): best_path = direct',
  'if not best_path:',
  '  out({"ok": False, "reason": "no-transcript"})',
  'out(confine(best_path))',
].join('\n')

function normalizeKind(kind) {
  return typeof kind === 'string' ? (KIND_ALIASES.get(kind.trim().toLowerCase()) ?? null) : null
}

function normalizeMachine(machine) {
  if (typeof machine !== 'string' || machine.trim() === '') return 'local'
  return machine.trim()
}

function normalizeChannels(channels) {
  const list = Array.isArray(channels) && channels.length > 0 ? channels : ['transcript', 'status']
  const set = new Set()
  for (const ch of list) {
    if (typeof ch === 'string' && CHANNEL_SET.has(ch.trim())) {
      set.add(ch.trim())
    }
  }
  if (set.size === 0) {
    set.add('transcript')
    set.add('status')
  }
  return set
}

function makeViewportKey(machine, paneId) {
  return `${normalizeMachine(machine)}:${String(paneId ?? '').trim()}`
}

function isSafeRemotePath(value) {
  return typeof value === 'string' && value.startsWith('/') && !value.includes('\0') && !/[\r\n]/.test(value)
}

function frameHasWriteToolResult(frame) {
  if (!frame || typeof frame !== 'object') return false
  if (frame.kind === 'work' && frame.done === true) return true
  if (Array.isArray(frame.tools)) {
    return frame.tools.some((t) => WRITE_TOOL_RE.test(String(t?.name ?? t ?? '')))
  }
  if (typeof frame.tool === 'string' && WRITE_TOOL_RE.test(frame.tool)) return true
  return false
}

/**
 * Locate a remote transcript file via `RemoteExecPool.runScript('python3', REMOTE_LOCATE_PY, ...)`.
 * Degrades cleanly when remote lacks `python3`.
 */
export async function locateRemoteTranscript({
  pool,
  target,
  kind,
  cwd = null,
  session = null,
  timeoutMs = 8000,
} = {}) {
  const adapterKind = normalizeKind(kind)
  if (!adapterKind) return { ok: false, reason: 'unsupported-agent' }
  if (!pool || typeof pool.runScript !== 'function' || !target) {
    return { ok: false, reason: 'remote-unavailable' }
  }
  try {
    if (typeof pool.capabilities === 'function') {
      const caps = await pool.capabilities(target)
      if (caps && caps.python3 === false) {
        return { ok: false, reason: 'python3-unavailable', fallback: 'pty' }
      }
    }
  } catch { /* proceed to attempt runScript */ }

  const sessionVal = typeof session === 'string'
    ? session
    : (typeof session?.value === 'string' ? session.value : '')
  const res = await pool.runScript(
    target,
    'python3',
    REMOTE_LOCATE_PY,
    [adapterKind, typeof cwd === 'string' ? cwd : '', sessionVal],
    { timeoutMs, retries: 1 },
  )
  if (!res?.ok) {
    const stderr = String(res?.stderr ?? '')
    if (res?.code === 127 || /python3.*not found|command not found/i.test(stderr)) {
      return { ok: false, reason: 'python3-unavailable', fallback: 'pty' }
    }
    return { ok: false, reason: 'no-transcript' }
  }
  let parsed = null
  try {
    parsed = JSON.parse(String(res.stdout ?? '').trim())
  } catch {
    return { ok: false, reason: 'no-transcript' }
  }
  if (!parsed || parsed.ok !== true || !isSafeRemotePath(parsed.path)) {
    return { ok: false, reason: typeof parsed?.reason === 'string' ? parsed.reason : 'no-transcript' }
  }
  return {
    ok: true,
    path: parsed.path,
    dev: Number(parsed.dev) || 0,
    ino: Number(parsed.ino) || 0,
    size: Number.isFinite(Number(parsed.size)) && Number(parsed.size) >= 0 ? Math.floor(Number(parsed.size)) : 0,
  }
}

export class ViewportLeaseManager {
  #fs
  #home
  #spawn
  #sshBin
  #pool
  #mux
  #ptyBridge
  #localDataPlane
  #memory
  #policy
  #isDshPane
  #isMachineReadOnly
  #resolveTarget
  #getScreenRevision
  #executeAction
  #watchDebounceMs
  #pollIntervalMs
  #leaseGcMs
  #ptyGraceMs
  #diffDebounceMs
  #maxTailsPerHost
  #maxTailsGlobal
  #initialTailWindowBytes
  #now
  #logger

  #viewports = new Map() // key -> viewport record
  #leaseToKey = new Map() // leaseId -> key
  #locateCache = new Map() // `${target}\0${paneId}\0${sessionVal}` -> located result
  #actionWindows = new Map() // key -> number[] timestamps
  #hostTailCounts = new Map() // target -> count
  #globalTailCount = 0
  #activeWatchers = 0
  #activeSseClients = 0
  #gcTimer = null
  #disposed = false

  constructor({
    fs = nodeFs,
    home = os.homedir(),
    spawn = nodeSpawn,
    sshBin = 'ssh',
    pool = null,
    mux = null,
    ptyBridge = null,
    localDataPlane = null,
    memory = null,
    policy = 'all',
    isDshPane = null,
    isMachineReadOnly = null,
    resolveTarget = null,
    getScreenRevision = null,
    executeAction = null,
    watchDebounceMs = DEFAULT_WATCH_DEBOUNCE_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    leaseGcMs = DEFAULT_LEASE_GC_MS,
    ptyGraceMs = DEFAULT_PTY_GRACE_MS,
    diffDebounceMs = DEFAULT_DIFF_DEBOUNCE_MS,
    gcIntervalMs = 5000,
    maxTailsPerHost = MAX_TAILS_PER_HOST,
    maxTailsGlobal = MAX_TAILS_GLOBAL,
    initialTailWindowBytes = REMOTE_TAIL_INITIAL_WINDOW_BYTES,
    now = Date.now,
    logger = null,
  } = {}) {
    this.#fs = fs
    this.#home = home
    this.#spawn = typeof spawn === 'function' ? spawn : nodeSpawn
    this.#sshBin = typeof sshBin === 'string' && sshBin ? sshBin : 'ssh'
    this.#pool = pool
    this.#mux = mux ?? pool?.mux ?? null
    this.#ptyBridge = ptyBridge
    this.#localDataPlane = localDataPlane
    this.#memory = memory
    this.#policy = policy
    this.#isDshPane = typeof isDshPane === 'function' ? isDshPane : null
    this.#isMachineReadOnly = typeof isMachineReadOnly === 'function' ? isMachineReadOnly : null
    this.#resolveTarget = typeof resolveTarget === 'function' ? resolveTarget : null
    this.#getScreenRevision = typeof getScreenRevision === 'function' ? getScreenRevision : null
    this.#executeAction = typeof executeAction === 'function' ? executeAction : null
    this.#watchDebounceMs = Number.isFinite(watchDebounceMs) && watchDebounceMs >= 0 ? Math.floor(watchDebounceMs) : DEFAULT_WATCH_DEBOUNCE_MS
    this.#pollIntervalMs = Number.isFinite(pollIntervalMs) && pollIntervalMs >= 10 ? Math.floor(pollIntervalMs) : DEFAULT_POLL_INTERVAL_MS
    this.#leaseGcMs = Number.isFinite(leaseGcMs) && leaseGcMs >= 50 ? Math.floor(leaseGcMs) : DEFAULT_LEASE_GC_MS
    this.#ptyGraceMs = Number.isFinite(ptyGraceMs) && ptyGraceMs >= 0 ? Math.floor(ptyGraceMs) : DEFAULT_PTY_GRACE_MS
    this.#diffDebounceMs = Number.isFinite(diffDebounceMs) && diffDebounceMs >= 0 ? Math.floor(diffDebounceMs) : DEFAULT_DIFF_DEBOUNCE_MS
    this.#maxTailsPerHost = Number.isInteger(maxTailsPerHost) && maxTailsPerHost >= 1 ? maxTailsPerHost : MAX_TAILS_PER_HOST
    this.#maxTailsGlobal = Number.isInteger(maxTailsGlobal) && maxTailsGlobal >= 1 ? maxTailsGlobal : MAX_TAILS_GLOBAL
    this.#initialTailWindowBytes = Number.isInteger(initialTailWindowBytes) && initialTailWindowBytes >= 1024
      ? initialTailWindowBytes
      : REMOTE_TAIL_INITIAL_WINDOW_BYTES
    this.#now = typeof now === 'function' ? now : Date.now
    this.#logger = logger

    const interval = Number.isFinite(gcIntervalMs) && gcIntervalMs >= 25 ? Math.floor(gcIntervalMs) : 5000
    this.#gcTimer = setInterval(() => {
      this.sweepExpired()
    }, interval)
    this.#gcTimer.unref?.()
  }

  #clock() {
    const n = Number(this.#now())
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : Date.now()
  }

  #resolveWritePolicy() {
    const raw = typeof this.#policy === 'function' ? this.#policy() : this.#policy
    if (typeof raw === 'string') return raw
    if (raw && typeof raw === 'object' && typeof raw.write === 'string') return raw.write
    return 'read-only'
  }

  /**
   * Open or ref-count-attach a viewport lease for `${machine}:${paneId}`.
   */
  async open({
    machine = 'local',
    paneId,
    kind = null,
    cwd = null,
    session = null,
    target = null,
    channels = ['transcript', 'status'],
    pinned = false,
  } = {}) {
    if (this.#disposed) {
      return { ok: false, status: 503, error: 'manager-disposed', reason: 'manager-disposed' }
    }
    if (typeof paneId !== 'string' || paneId.trim() === '') {
      return { ok: false, status: 400, error: 'invalid-request', reason: 'invalid-request', message: 'paneId is required.' }
    }
    const cleanMachine = normalizeMachine(machine)
    const cleanPaneId = paneId.trim()
    const key = makeViewportKey(cleanMachine, cleanPaneId)
    const channelSet = normalizeChannels(channels)
    const leaseId = `vp-${randomBytes(6).toString('hex')}`
    const now = this.#clock()

    let vp = this.#viewports.get(key)
    const isNew = !vp
    if (!vp) {
      const resolvedTarget = cleanMachine === 'local'
        ? null
        : (target ?? this.#resolveTarget?.(cleanMachine) ?? cleanMachine)
      vp = {
        key,
        machine: cleanMachine,
        paneId: cleanPaneId,
        isRemote: cleanMachine !== 'local',
        target: resolvedTarget,
        kind: normalizeKind(kind),
        rawKind: kind,
        cwd: typeof cwd === 'string' && cwd.trim() ? cwd.trim() : null,
        session: session ?? null,
        channels: new Set(channelSet),
        leases: new Map(), // leaseId -> { leaseId, createdAt, lastHeartbeatAt, disconnectedAt, pinned, subscribers }
        createdAt: now,
        lastHeartbeatAt: now,
        // Local watch state
        watcher: null,
        watcherActive: false,
        pollTimer: null,
        debounceTimer: null,
        lastStatKey: null,
        cursorEnd: null,
        locatedPath: null,
        // Remote tail state
        tailChild: null,
        tailActive: false,
        tailTarget: null,
        tailBuffer: Buffer.alloc(0),
        tailOffset: 0,
        tailBytesRead: 0,
        tailMode: 'idle', // 'idle' | 'local' | 'remote-tail' | 'pty-fallback' | 'none'
        // Diff state
        diffTimer: null,
        lastDiff: null,
        // Cached frames & status
        frames: [],
        status: { mode: 'init', connected: true },
        closing: false,
      }
      this.#viewports.set(key, vp)
    } else {
      for (const ch of channelSet) vp.channels.add(ch)
      if (kind && !vp.kind) vp.kind = normalizeKind(kind)
      if (cwd && !vp.cwd) vp.cwd = cwd.trim()
      if (session && !vp.session) vp.session = session
      vp.lastHeartbeatAt = now
    }

    vp.leases.set(leaseId, {
      leaseId,
      createdAt: now,
      lastHeartbeatAt: now,
      disconnectedAt: null,
      pinned: pinned === true,
      subscribers: new Set(),
    })
    this.#leaseToKey.set(leaseId, key)

    if (isNew) {
      if (vp.channels.has('transcript')) {
        if (vp.isRemote) {
          await this.#startRemoteTranscript(vp)
        } else {
          await this.#startLocalTranscript(vp)
        }
      }
      if (vp.channels.has('diff') && vp.cwd) {
        this.#scheduleDiff(vp, 0)
      }
    } else {
      if (vp.channels.has('diff') && vp.cwd && !vp.lastDiff) {
        this.#scheduleDiff(vp, 0)
      }
    }

    return {
      ok: true,
      leaseId,
      key,
      machine: vp.machine,
      paneId: vp.paneId,
      isRemote: vp.isRemote,
      channels: [...vp.channels],
      refCount: vp.leases.size,
      mode: vp.tailMode,
      createdAt: now,
    }
  }

  #resolveViewport(leaseIdOrKey) {
    const key = this.#leaseToKey.get(leaseIdOrKey) ?? leaseIdOrKey
    const vp = this.#viewports.get(key)
    if (!vp) return null
    const lease = vp.leases.get(leaseIdOrKey) ?? null
    return { vp, lease }
  }

  /** Record a client heartbeat for a lease. */
  heartbeat(leaseId) {
    const resolved = this.#resolveViewport(leaseId)
    if (!resolved) {
      return { ok: false, status: 404, error: 'viewport-not-found', reason: 'viewport-not-found' }
    }
    const now = this.#clock()
    resolved.vp.lastHeartbeatAt = now
    if (resolved.lease) {
      resolved.lease.lastHeartbeatAt = now
      resolved.lease.disconnectedAt = null
    }
    return { ok: true, leaseId, key: resolved.vp.key, at: now, refCount: resolved.vp.leases.size }
  }

  /** Subscribe an SSE or in-process listener to a viewport lease. */
  subscribe(leaseId, listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('ViewportLeaseManager.subscribe: listener must be a function')
    }
    const resolved = this.#resolveViewport(leaseId)
    if (!resolved) return null
    const { vp, lease } = resolved
    const targetLease = lease ?? vp.leases.values().next().value
    if (!targetLease) return null

    targetLease.subscribers.add(listener)
    targetLease.disconnectedAt = null
    targetLease.lastHeartbeatAt = this.#clock()
    this.#activeSseClients += 1

    // Replay current state immediately
    try {
      listener({
        type: 'status',
        key: vp.key,
        leaseId: targetLease.leaseId,
        mode: vp.tailMode,
        channels: [...vp.channels],
        ...vp.status,
      })
      if (vp.frames.length > 0) {
        listener({
          type: 'transcript',
          key: vp.key,
          reset: true,
          frames: vp.frames.slice(-80),
          cursor: { end: vp.cursorEnd },
        })
      }
      if (vp.lastDiff) {
        listener({
          type: 'diff',
          key: vp.key,
          ...vp.lastDiff,
        })
      }
    } catch { /* ignore broken listener */ }

    let active = true
    return () => {
      if (!active) return
      active = false
      if (targetLease.subscribers.delete(listener)) {
        this.#activeSseClients = Math.max(0, this.#activeSseClients - 1)
      }
      if (targetLease.subscribers.size === 0) {
        targetLease.disconnectedAt = this.#clock()
      }
    }
  }

  #emit(vp, event) {
    if (vp.closing) return
    for (const lease of vp.leases.values()) {
      for (const listener of [...lease.subscribers]) {
        try {
          listener(event)
        } catch { /* broken subscriber must not break viewport */ }
      }
    }
  }

  /* -------------------------------------------------------------------------- Local Transcript */

  async #startLocalTranscript(vp) {
    vp.tailMode = 'local'
    if (!vp.kind || !supportsKind(vp.kind)) {
      vp.tailMode = 'none'
      vp.status = { mode: 'none', reason: 'unsupported-agent' }
      return
    }

    const located = locate({
      kind: vp.kind,
      session: vp.session,
      cwd: vp.cwd,
      home: this.#home,
      fs: this.#fs,
    })
    if (located.path === undefined) {
      vp.status = { mode: 'local', reason: located.missing ?? 'no-transcript' }
      return
    }
    vp.locatedPath = located.path

    // Initial tail read
    await this.#readLocalIncremental(vp, { initial: true })

    // Prefer fs.watch with 250ms debounce; fall back to 1s stat polling
    let watched = false
    if (typeof this.#fs.watch === 'function') {
      try {
        const watcher = this.#fs.watch(located.path, () => {
          this.#scheduleLocalRead(vp)
        })
        watcher.on?.('error', () => {
          this.#stopLocalWatcher(vp)
          this.#startLocalPollFallback(vp)
        })
        vp.watcher = watcher
        vp.watcherActive = true
        this.#activeWatchers += 1
        watched = true
      } catch {
        watched = false
      }
    }
    if (!watched) {
      this.#startLocalPollFallback(vp)
    }
  }

  #scheduleLocalRead(vp) {
    if (vp.closing) return
    if (vp.debounceTimer !== null) clearTimeout(vp.debounceTimer)
    vp.debounceTimer = setTimeout(() => {
      vp.debounceTimer = null
      void this.#readLocalIncremental(vp, { initial: false })
    }, this.#watchDebounceMs)
    vp.debounceTimer.unref?.()
  }

  #startLocalPollFallback(vp) {
    if (vp.closing || vp.pollTimer !== null || !vp.locatedPath) return
    vp.pollTimer = setInterval(() => {
      if (vp.closing) return
      try {
        const st = this.#fs.statSync(vp.locatedPath)
        const sig = `${st.dev}:${st.ino}:${st.size}:${Math.round(st.mtimeMs)}`
        if (sig !== vp.lastStatKey) {
          vp.lastStatKey = sig
          void this.#readLocalIncremental(vp, { initial: false })
        }
      } catch { /* file vanished or unreadable */ }
    }, this.#pollIntervalMs)
    vp.pollTimer.unref?.()
  }

  #stopLocalWatcher(vp) {
    if (vp.watcher !== null) {
      try { vp.watcher.close?.() } catch { /* ignore */ }
      vp.watcher = null
    }
    if (vp.watcherActive) {
      vp.watcherActive = false
      this.#activeWatchers = Math.max(0, this.#activeWatchers - 1)
    }
  }

  async #readLocalIncremental(vp, { initial = false } = {}) {
    if (vp.closing) return
    const opts = {
      kind: vp.kind,
      session: vp.session,
      cwd: vp.cwd,
      home: this.#home,
      fs: this.#fs,
    }
    if (!initial && vp.cursorEnd) {
      opts.after = vp.cursorEnd
    }
    let result
    try {
      result = await readFrames(opts)
    } catch {
      return
    }
    if (vp.closing) return
    if (result?.status !== 'ok') {
      vp.status = { mode: 'local', reason: result?.reason ?? 'no-transcript' }
      return
    }

    const nextCursor = result.cursor?.end ?? vp.cursorEnd
    vp.cursorEnd = nextCursor
    if (result.reset || initial) {
      vp.frames = Array.isArray(result.frames) ? result.frames.slice(-200) : []
    } else if (Array.isArray(result.frames) && result.frames.length > 0) {
      vp.frames = vp.frames.concat(result.frames).slice(-200)
    }

    if (initial || result.reset || (Array.isArray(result.frames) && result.frames.length > 0)) {
      this.#emit(vp, {
        type: 'transcript',
        key: vp.key,
        reset: initial || result.reset === true,
        frames: result.frames ?? [],
        cursor: result.cursor ?? { start: null, end: vp.cursorEnd },
        hasEarlier: result.hasEarlier === true,
      })
      if (!initial && vp.channels.has('diff') && (result.frames ?? []).some(frameHasWriteToolResult)) {
        this.#scheduleDiff(vp)
      }
    }
  }

  /* -------------------------------------------------------------------------- Remote Transcript */

  async #startRemoteTranscript(vp) {
    if (!vp.kind || !supportsKind(vp.kind)) {
      vp.tailMode = 'none'
      vp.status = { mode: 'none', reason: 'unsupported-agent' }
      return
    }
    if (!this.#pool || !vp.target) {
      vp.tailMode = 'pty-fallback'
      vp.status = { mode: 'pty-fallback', reason: 'remote-unavailable' }
      return
    }

    const sessionVal = typeof vp.session === 'string'
      ? vp.session
      : (typeof vp.session?.value === 'string' ? vp.session.value : '')
    const cacheKey = `${vp.target}\0${vp.paneId}\0${sessionVal}`
    let located = this.#locateCache.get(cacheKey)
    if (!located) {
      located = await locateRemoteTranscript({
        pool: this.#pool,
        target: vp.target,
        kind: vp.kind,
        cwd: vp.cwd,
        session: vp.session,
      })
      if (located.ok) {
        this.#locateCache.set(cacheKey, located)
      }
    }
    if (vp.closing) return

    if (!located.ok) {
      vp.tailMode = located.reason === 'python3-unavailable' ? 'pty-fallback' : 'none'
      vp.status = { mode: vp.tailMode, reason: located.reason }
      this.#emit(vp, { type: 'status', key: vp.key, mode: vp.tailMode, reason: located.reason })
      return
    }

    // Enforce per-host (4) and global (16) tail caps independently of RemoteExecPool slots
    const hostCount = this.#hostTailCounts.get(vp.target) ?? 0
    if (hostCount >= this.#maxTailsPerHost || this.#globalTailCount >= this.#maxTailsGlobal) {
      vp.tailMode = 'pty-fallback'
      vp.status = { mode: 'pty-fallback', reason: 'tail-cap-exceeded' }
      this.#emit(vp, { type: 'status', key: vp.key, mode: 'pty-fallback', reason: 'tail-cap-exceeded' })
      return
    }

    try {
      assertValidSshTarget(vp.target)
    } catch {
      vp.tailMode = 'pty-fallback'
      vp.status = { mode: 'pty-fallback', reason: 'invalid-target' }
      return
    }

    const startOffset = Math.max(0, located.size - this.#initialTailWindowBytes)
    const muxArgs = this.#mux && typeof this.#mux.args === 'function'
      ? this.#mux.args(vp.target, 'exec')
      : ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5']
    const sshArgv = [
      ...muxArgs,
      '--',
      vp.target,
      'tail',
      '-c',
      `+${startOffset + 1}`,
      '-F',
      '--',
      located.path,
    ]

    let child
    try {
      child = this.#spawn(this.#sshBin, sshArgv, {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      vp.tailMode = 'pty-fallback'
      vp.status = { mode: 'pty-fallback', reason: 'tail-spawn-failed' }
      return
    }

    vp.locatedPath = located.path
    vp.tailChild = child
    vp.tailActive = true
    vp.tailTarget = vp.target
    vp.tailOffset = startOffset
    vp.tailBuffer = Buffer.alloc(0)
    vp.tailMode = 'remote-tail'
    vp.status = { mode: 'remote-tail', path: located.path, ino: located.ino }

    this.#hostTailCounts.set(vp.target, hostCount + 1)
    this.#globalTailCount += 1

    const adapter = ADAPTERS[vp.kind]
    let dropFirstPartialLine = startOffset > 0
    let pendingReset = false

    child.stdout?.on('data', (chunk) => {
      if (vp.closing) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      if (buf.length === 0) return
      vp.tailBytesRead += buf.length
      vp.tailBuffer = vp.tailBuffer.length === 0 ? buf : Buffer.concat([vp.tailBuffer, buf])

      if (dropFirstPartialLine) {
        const firstNl = vp.tailBuffer.indexOf(NEWLINE)
        if (firstNl < 0) return
        vp.tailOffset += firstNl + 1
        vp.tailBuffer = vp.tailBuffer.subarray(firstNl + 1)
        dropFirstPartialLine = false
      }

      const lines = []
      let at = 0
      while (at < vp.tailBuffer.length) {
        const nl = vp.tailBuffer.indexOf(NEWLINE, at)
        if (nl < 0) break
        lines.push({
          offset: vp.tailOffset + at,
          end: vp.tailOffset + nl + 1,
          from: at,
          to: nl,
        })
        at = nl + 1
      }
      if (lines.length === 0) return

      const consumedBuf = vp.tailBuffer.subarray(0, at)
      vp.tailBuffer = vp.tailBuffer.subarray(at)
      const parsed = parseLines(adapter, { lines, buffer: consumedBuf })
      vp.tailOffset += at
      const newFrames = parsed.entries.map((entry) => entry.frame)

      if (pendingReset) {
        vp.frames = newFrames.slice(-200)
        pendingReset = false
        this.#emit(vp, {
          type: 'transcript',
          key: vp.key,
          reset: true,
          frames: newFrames,
          offset: vp.tailOffset,
        })
      } else if (newFrames.length > 0) {
        vp.frames = vp.frames.concat(newFrames).slice(-200)
        this.#emit(vp, {
          type: 'transcript',
          key: vp.key,
          reset: false,
          frames: newFrames,
          offset: vp.tailOffset,
        })
        if (vp.channels.has('diff') && newFrames.some(frameHasWriteToolResult)) {
          this.#scheduleDiff(vp)
        }
      }
    })

    child.stderr?.on('data', (chunk) => {
      if (vp.closing) return
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '')
      if (TAIL_RESET_RE.test(text)) {
        vp.tailBuffer = Buffer.alloc(0)
        vp.tailOffset = 0
        dropFirstPartialLine = false
        pendingReset = true
        this.#emit(vp, {
          type: 'transcript',
          key: vp.key,
          reset: true,
          frames: [],
          reason: 'file-rotated-or-truncated',
        })
      }
    })

    const onExit = () => {
      this.#releaseTailCount(vp)
    }
    child.once?.('close', onExit)
    child.once?.('error', onExit)
  }

  #releaseTailCount(vp) {
    if (!vp.tailActive) return
    vp.tailActive = false
    const target = vp.tailTarget
    vp.tailTarget = null
    if (target) {
      const prev = this.#hostTailCounts.get(target) ?? 0
      if (prev <= 1) this.#hostTailCounts.delete(target)
      else this.#hostTailCounts.set(target, prev - 1)
    }
    this.#globalTailCount = Math.max(0, this.#globalTailCount - 1)
  }

  #stopRemoteTail(vp) {
    if (vp.tailChild) {
      try { vp.tailChild.kill?.('SIGTERM') } catch { /* ignore */ }
      vp.tailChild = null
    }
    this.#releaseTailCount(vp)
  }

  /* -------------------------------------------------------------------------- Diff Channel */

  #scheduleDiff(vp, delayMs = this.#diffDebounceMs) {
    if (vp.closing || !vp.channels.has('diff') || !vp.cwd) return
    if (vp.diffTimer !== null) clearTimeout(vp.diffTimer)
    vp.diffTimer = setTimeout(() => {
      vp.diffTimer = null
      void this.#computeDiff(vp, { force: false })
    }, delayMs)
    vp.diffTimer.unref?.()
  }

  async #computeDiff(vp, { file = null, force = false } = {}) {
    if (vp.closing || !vp.cwd) return { ok: false, error: 'no-cwd' }
    let report
    if (vp.isRemote) {
      const plane = new SshDataPlane({ target: vp.target, pool: this.#pool })
      report = await plane.git({ cwd: vp.cwd, file, force })
    } else if (this.#localDataPlane && typeof this.#localDataPlane.git === 'function') {
      report = await this.#localDataPlane.git(vp.cwd, { file, force })
    } else {
      report = { ok: false, error: 'git-unavailable' }
    }
    if (vp.closing) return report
    if (!file && report?.ok) {
      vp.lastDiff = report
    }
    this.#emit(vp, {
      type: 'diff',
      key: vp.key,
      ...(file ? { file } : {}),
      ...report,
    })
    return report
  }

  /** Manually trigger diff refresh (or fetch single-file patch) on an active viewport. */
  async refreshDiff(leaseId, { file = null, force = true } = {}) {
    const resolved = this.#resolveViewport(leaseId)
    if (!resolved) {
      return { ok: false, status: 404, error: 'viewport-not-found', reason: 'viewport-not-found' }
    }
    resolved.vp.channels.add('diff')
    return this.#computeDiff(resolved.vp, { file, force })
  }

  /* -------------------------------------------------------------------------- Lightweight Takeover Actions */

  /**
   * Execute a guarded takeover action (`send` / `approve` / `key`) on a viewport.
   * Enforces write policy, `expectRevision`, key whitelist, 64KB cap, 2 req/s rate limit, and audit logging.
   */
  async action(leaseId, payload = {}) {
    const startMs = this.#clock()
    const resolved = this.#resolveViewport(leaseId)
    if (!resolved) {
      return { ok: false, status: 404, error: 'viewport-not-found', reason: 'viewport-not-found' }
    }
    const { vp } = resolved
    const verb = typeof payload?.action === 'string'
      ? payload.action.trim().toLowerCase()
      : (typeof payload?.verb === 'string' ? payload.verb.trim().toLowerCase() : '')

    const audit = (result) => {
      const elapsed = Math.max(0, this.#clock() - startMs)
      try {
        this.#memory?.recordAudit?.({
          ts: this.#clock(),
          verb: `viewport:${verb || 'unknown'}`,
          pane: vp.paneId,
          result,
          ms: elapsed,
        })
      } catch { /* audit failure must not break action response */ }
    }

    // 1. Validate verb
    if (!['send', 'approve', 'key'].includes(verb)) {
      audit('invalid-request')
      return { ok: false, status: 400, error: 'invalid-request', reason: 'invalid-request', message: 'action must be send, approve, or key.' }
    }

    // 2. Policy enforcement
    const writePolicy = this.#resolveWritePolicy()
    if (writePolicy === 'read-only') {
      audit('policy-read-only')
      return { ok: false, status: 403, error: 'policy-read-only', reason: 'policy-read-only', message: 'Writes are blocked under read-only policy.' }
    }
    if (vp.isRemote) {
      if (writePolicy !== 'all') {
        audit('policy-remote-requires-all')
        return { ok: false, status: 403, error: 'policy-remote-requires-all', reason: 'policy-remote-requires-all', message: 'Remote writes require policy "all".' }
      }
      if (this.#isMachineReadOnly?.(vp.machine) === true) {
        audit('machine-read-only')
        return { ok: false, status: 403, error: 'machine-read-only', reason: 'machine-read-only', message: 'This remote machine is locked read-only.' }
      }
    } else if (writePolicy === 'dsh-only' && this.#isDshPane && !this.#isDshPane(vp.paneId)) {
      audit('policy-dsh-only')
      return { ok: false, status: 403, error: 'policy-dsh-only', reason: 'policy-dsh-only', message: 'Writes under dsh-only policy require a DSH-owned pane.' }
    }

    // 3. Per-pane rate limit: 2 req/s
    const now = this.#clock()
    const timestamps = (this.#actionWindows.get(vp.key) ?? []).filter((ts) => now - ts < 1000)
    if (timestamps.length >= ACTION_RATE_LIMIT_PER_SEC) {
      this.#actionWindows.set(vp.key, timestamps)
      audit('rate-limited')
      return { ok: false, status: 429, error: 'rate-limited', reason: 'rate-limited', message: 'Rate limit exceeded (max 2 actions/sec per pane).' }
    }
    timestamps.push(now)
    this.#actionWindows.set(vp.key, timestamps)

    // 4. Verb-specific guardrails
    if (verb === 'send') {
      const text = payload.text
      if (typeof text !== 'string' || text.length === 0) {
        audit('invalid-request')
        return { ok: false, status: 400, error: 'invalid-request', reason: 'invalid-request', message: 'text must be a non-empty string.' }
      }
      if (Buffer.byteLength(text, 'utf8') > MAX_ACTION_TEXT_BYTES) {
        audit('payload-too-large')
        return { ok: false, status: 413, error: 'payload-too-large', reason: 'payload-too-large', message: 'Text exceeds 64KB limit.' }
      }
      if (UNSAFE_TEXT_RE.test(text)) {
        audit('invalid-request')
        return { ok: false, status: 400, error: 'invalid-request', reason: 'invalid-request', message: 'Text contains disallowed control characters.' }
      }
    } else if (verb === 'approve') {
      const expectRevision = payload.expectRevision
      if (!Number.isSafeInteger(expectRevision) || expectRevision < 0) {
        audit('expect-revision-required')
        return { ok: false, status: 400, error: 'expect-revision-required', reason: 'expect-revision-required', message: 'approve requires integer expectRevision.' }
      }
      if (typeof payload.text === 'string' && Buffer.byteLength(payload.text, 'utf8') > MAX_ACTION_TEXT_BYTES) {
        audit('payload-too-large')
        return { ok: false, status: 413, error: 'payload-too-large', reason: 'payload-too-large', message: 'Text exceeds 64KB limit.' }
      }
      if (this.#getScreenRevision) {
        const actual = await this.#getScreenRevision({ machine: vp.machine, paneId: vp.paneId })
        if (actual !== expectRevision) {
          audit('screen-changed')
          return { ok: false, status: 409, error: 'screen-changed', reason: 'screen-changed', revision: actual, message: 'Screen revision changed before approval.' }
        }
      }
    } else if (verb === 'key') {
      const keys = Array.isArray(payload.keys)
        ? payload.keys
        : (typeof payload.key === 'string' ? [payload.key] : [])
      if (keys.length === 0 || keys.some((k) => typeof k !== 'string' || k.trim() === '')) {
        audit('invalid-request')
        return { ok: false, status: 400, error: 'invalid-request', reason: 'invalid-request', message: 'key or keys[] is required.' }
      }
      const ptyTakeover = payload.ptyTakeover === true
      if (!ptyTakeover) {
        const bad = keys.find((k) => !ALLOWED_KEY_SET.has(k.trim().toLowerCase()))
        if (bad !== undefined) {
          audit('key-not-allowed')
          return { ok: false, status: 400, error: 'key-not-allowed', reason: 'key-not-allowed', message: 'Key is not on the allowed list.' }
        }
      }
    }

    // 5. Delegate execution
    if (this.#executeAction) {
      const outcome = await this.#executeAction({
        machine: vp.machine,
        paneId: vp.paneId,
        isRemote: vp.isRemote,
        action: verb,
        payload,
      })
      audit(outcome?.ok === false ? (outcome.error ?? 'failed') : 'ok')
      return outcome
    }

    audit('ok')
    return { ok: true, leaseId, key: vp.key, action: verb }
  }

  /* -------------------------------------------------------------------------- Release & GC */

  /**
   * Release one lease immediately. When refCount reaches 0, tears down tail, watcher, timers,
   * and schedules PTY grace release (unless pinned).
   */
  release(leaseId) {
    const resolved = this.#resolveViewport(leaseId)
    if (!resolved) {
      return { ok: false, status: 404, error: 'viewport-not-found', reason: 'viewport-not-found' }
    }
    const { vp, lease } = resolved
    if (lease) {
      if (lease.subscribers.size > 0) {
        this.#activeSseClients = Math.max(0, this.#activeSseClients - lease.subscribers.size)
        lease.subscribers.clear()
      }
      vp.leases.delete(lease.leaseId)
      this.#leaseToKey.delete(lease.leaseId)
    } else {
      // Released by viewport key directly
      for (const item of vp.leases.values()) {
        if (item.subscribers.size > 0) {
          this.#activeSseClients = Math.max(0, this.#activeSseClients - item.subscribers.size)
          item.subscribers.clear()
        }
        this.#leaseToKey.delete(item.leaseId)
      }
      vp.leases.clear()
    }

    const pinned = lease?.pinned === true
    if (vp.leases.size === 0) {
      this.#teardownViewport(vp, { pinned })
      return { ok: true, leaseId, key: vp.key, released: true, refCount: 0 }
    }
    return { ok: true, leaseId, key: vp.key, released: true, refCount: vp.leases.size }
  }

  #teardownViewport(vp, { pinned = false } = {}) {
    if (vp.closing) return
    vp.closing = true
    if (vp.debounceTimer !== null) {
      clearTimeout(vp.debounceTimer)
      vp.debounceTimer = null
    }
    if (vp.pollTimer !== null) {
      clearInterval(vp.pollTimer)
      vp.pollTimer = null
    }
    if (vp.diffTimer !== null) {
      clearTimeout(vp.diffTimer)
      vp.diffTimer = null
    }
    this.#stopLocalWatcher(vp)
    this.#stopRemoteTail(vp)
    for (const item of vp.leases.values()) {
      if (item.subscribers.size > 0) {
        this.#activeSseClients = Math.max(0, this.#activeSseClients - item.subscribers.size)
        item.subscribers.clear()
      }
      this.#leaseToKey.delete(item.leaseId)
    }
    vp.leases.clear()
    this.#viewports.delete(vp.key)
    this.#actionWindows.delete(vp.key)

    if (this.#ptyBridge && typeof this.#ptyBridge.releaseWithGrace === 'function') {
      try {
        this.#ptyBridge.releaseWithGrace(vp.paneId, this.#ptyGraceMs, { pinned })
      } catch { /* ignore */ }
    }
  }

  /**
   * Reap leases with zero SSE clients and no heartbeat for `leaseGcMs` (default 20s).
   */
  sweepExpired() {
    const now = this.#clock()
    const reaped = []
    for (const vp of [...this.#viewports.values()]) {
      for (const lease of [...vp.leases.values()]) {
        if (lease.subscribers.size > 0) continue
        const refTime = lease.disconnectedAt !== null
          ? Math.max(lease.lastHeartbeatAt, lease.disconnectedAt)
          : lease.lastHeartbeatAt
        if (now - refTime >= this.#leaseGcMs) {
          this.release(lease.leaseId)
          reaped.push(lease.leaseId)
        }
      }
    }
    return reaped
  }

  /** Get one viewport's current state summary by leaseId or key. */
  get(leaseIdOrKey) {
    const resolved = this.#resolveViewport(leaseIdOrKey)
    if (!resolved) return null
    const { vp } = resolved
    return {
      key: vp.key,
      machine: vp.machine,
      paneId: vp.paneId,
      isRemote: vp.isRemote,
      mode: vp.tailMode,
      channels: [...vp.channels],
      refCount: vp.leases.size,
      tailBytesRead: vp.tailBytesRead,
      framesCount: vp.frames.length,
      lastHeartbeatAt: vp.lastHeartbeatAt,
    }
  }

  /** Return live resource counters for diagnostics & leak verification. */
  getDiagnostics() {
    let ptys = 0
    if (this.#ptyBridge) {
      if (typeof this.#ptyBridge.getStats === 'function') {
        ptys = this.#ptyBridge.getStats().active ?? 0
      } else if (typeof this.#ptyBridge.list === 'function') {
        ptys = this.#ptyBridge.list().filter((item) => item?.alive !== false && item?.exited !== true).length
      }
    }
    return {
      viewports: this.#viewports.size,
      active: this.#viewports.size,
      tails: this.#globalTailCount,
      watchers: this.#activeWatchers,
      ptys,
      sseClients: this.#activeSseClients,
    }
  }

  getStats() { return this.getDiagnostics() }
  stats() { return this.getDiagnostics() }

  /** Immediately release all viewports and stop GC timer. */
  dispose() {
    this.#disposed = true
    if (this.#gcTimer !== null) {
      clearInterval(this.#gcTimer)
      this.#gcTimer = null
    }
    for (const vp of [...this.#viewports.values()]) {
      this.#teardownViewport(vp, { pinned: false })
    }
    this.#locateCache.clear()
    this.#actionWindows.clear()
  }
}

export function createViewportManager(options = {}) {
  return new ViewportLeaseManager(options)
}
