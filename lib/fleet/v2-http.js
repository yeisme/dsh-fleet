/**
 * Fleet v2/v5 HTTP routes:
 *  - GET  /plugin/fleet/terminal/stream?pane=<id>&source=visible|recent_unwrapped
 *  - POST /plugin/fleet/terminal/input
 *  - POST /plugin/fleet/terminal/resize
 *  - POST /plugin/fleet/terminal/scroll
 *  - POST /plugin/fleet/terminal/layout
 *  - GET  /plugin/fleet/metrics?pane=<id>
 *  - GET  /plugin/fleet/git?pane=<id> (or ?cwd=<path>)
 *  - GET  /plugin/fleet/telemetry
 *  - GET  /plugin/fleet/files?pane=<id>&q=<prefix>
 *  - GET  /plugin/fleet/worktrees?pane=<id>
 *
 * Uses the same transport guards (`lib/security.js`) and contract error shape
 * (`{ ok: false, reason, message, detail? }`) as `lib/http.js`.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { HttpError, guardRequest, readJsonBody, requireJson } from '../security.js'
import { frame as sseFrame } from '../sse.js'
import { FleetError } from './errors.js'
import {
  inspectBlame as defaultInspectBlame,
  inspectFileContext as defaultInspectFileContext,
  inspectGit as defaultInspectGit,
  inspectHistory as defaultInspectHistory,
  runGitAction as defaultRunGitAction,
  validateGitBase,
} from './git-inspector.js'
import {
  DEFAULT_PROTECTED_PATHS,
  GUARDRAIL_PRESETS,
  auditDiffGuardrails as defaultAuditDiffGuardrails,
  discoverProjectRules as defaultDiscoverProjectRules,
} from './guardrails.js'
import {
  fetchFailedCiLogs as defaultFetchFailedCiLogs,
  inspectCiCd as defaultInspectCiCd,
  probeCiTools as defaultProbeCiTools,
  rerunCiWorkflow as defaultRerunCiWorkflow,
} from './cicd.js'
import {
  listDirectoryTree as defaultListDirectoryTree,
  openFileRawStream as defaultOpenFileRawStream,
  readFilePreview as defaultReadFilePreview,
  resolveFileTarget as defaultResolveFileTarget,
} from './file-preview.js'

export const V2_PATHS = Object.freeze({
  terminalStream: '/plugin/fleet/terminal/stream',
  terminalInput: '/plugin/fleet/terminal/input',
  terminalResize: '/plugin/fleet/terminal/resize',
  terminalScroll: '/plugin/fleet/terminal/scroll',
  terminalLayout: '/plugin/fleet/terminal/layout',
  ptyOpen: '/plugin/fleet/pty/open',
  ptyStream: '/plugin/fleet/pty/stream',
  ptyInput: '/plugin/fleet/pty/input',
  ptyResize: '/plugin/fleet/pty/resize',
  ptyClose: '/plugin/fleet/pty/close',
  metrics: '/plugin/fleet/metrics',
  git: '/plugin/fleet/git',
  gitBlame: '/plugin/fleet/git/blame',
  gitContext: '/plugin/fleet/git/context',
  gitHistory: '/plugin/fleet/git/history',
  gitAction: '/plugin/fleet/git/action',
  paneRename: '/plugin/fleet/pane/rename',
  guardrails: '/plugin/fleet/guardrails',
  guardrailsSave: '/plugin/fleet/guardrails/save',
  guardrailsAudit: '/plugin/fleet/guardrails/audit',
  gateRun: '/plugin/fleet/gate/run',
  cicd: '/plugin/fleet/cicd',
  cicdLogs: '/plugin/fleet/cicd/logs',
  cicdRerun: '/plugin/fleet/cicd/rerun',
  cicdTools: '/plugin/fleet/cicd/tools',
  telemetry: '/plugin/fleet/telemetry',
  files: '/plugin/fleet/files',
  worktrees: '/plugin/fleet/worktrees',
  fileResolve: '/plugin/fleet/file/resolve',
  filePreview: '/plugin/fleet/file/preview',
  fileRaw: '/plugin/fleet/file/raw',
  fileTree: '/plugin/fleet/file/tree',
})

const VALID_STREAM_SOURCES = new Set(['visible', 'recent_unwrapped'])
const MAX_ID_CHARS = 64
const MAX_QUERY_CHARS = 256
const MAX_FILES_RESULT = 30
const MAX_FILE_DEPTH = 3
const MAX_SCAN_ENTRIES = 4000
const GIT_CMD_TIMEOUT_MS = 3000
const GIT_CMD_MAX_BYTES = 256 * 1024
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist'])
const DEFAULT_HEARTBEAT_MS = 15_000

const SSE_HEADERS = Object.freeze({
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-store',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
})

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isTyped = (error) => typeof error?.reason === 'string' && Number.isInteger(error?.status)
const bad = (message) => new HttpError(400, 'invalid-request', message)

function json(response, status, payload, headers = {}) {
  const text = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
    ...headers,
  })
  response.end(text)
}

function errorBody(error) {
  const body = { ok: false, reason: error.reason, message: error.message }
  if (error.reason === 'remote-unsupported') body.code = error.reason
  if (error.detail !== undefined) body.detail = error.detail
  return body
}

/** `code @ file:line:col` of the first stack frame; never the error message (may contain request content). */
function where(error) {
  const stackLine = String(error?.stack ?? '').split('\n').find((line) => line.trimStart().startsWith('at '))
  return `${error?.code ?? '-'} @ ${stackLine ? stackLine.trim().replace(/^at /, '') : 'unknown'}`
}

function paneParam(url) {
  const pane = url.searchParams.get('pane')
  if (pane === null || pane === '') throw bad('pane is required')
  if (pane.length > MAX_ID_CHARS) throw bad('pane is too long')
  return pane
}

function paneFromBody(body) {
  if (!isPlainObject(body)) throw bad('request body must be a JSON object')
  const pane = body.pane ?? body.paneId
  if (typeof pane !== 'string' || pane === '') throw bad('pane is required')
  if (pane.length > MAX_ID_CHARS) throw bad('pane is too long')
  return pane
}

function lookupPane(service, paneId) {
  const state = service?.state?.()
  const pane = state?.panes?.find((candidate) => candidate.id === paneId)
  if (!pane) throw new FleetError('unknown-pane', 'There is no pane with this id (it may have been closed).')
  return pane
}

function isInsideDir(root, candidate) {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  return candidate.startsWith(prefix)
}

function runGitCmd(spawnFn, args, { cwd, timeoutMs = GIT_CMD_TIMEOUT_MS, maxBytes = GIT_CMD_MAX_BYTES } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawnFn('git', args, { cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      resolve({ ok: false, stdout: '' })
      return
    }
    const chunks = []
    let bytes = 0
    let settled = false
    let killTimer = null
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(killTimer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM') } catch { /* already exited */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* already exited */ }
      }, 1000)
      killTimer.unref?.()
      finish({ ok: false, stdout: '' })
    }, timeoutMs)
    timer.unref?.()
    child.stdout?.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      if (bytes >= maxBytes) return
      const remaining = maxBytes - bytes
      chunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf)
      bytes += Math.min(buf.length, remaining)
    })
    child.stderr?.on('data', () => {})
    child.once('error', () => finish({ ok: false, stdout: '' }))
    child.once('close', (code) => finish({ ok: code === 0, stdout: Buffer.concat(chunks).toString('utf8') }))
  })
}

async function listWorkspaceFiles(cwd, { q = '', limit = MAX_FILES_RESULT, maxDepth = MAX_FILE_DEPTH, spawn = nodeSpawn } = {}) {
  if (typeof cwd !== 'string' || cwd.trim() === '' || cwd.includes('\0') || !path.isAbsolute(cwd)) return []
  let realCwd
  try {
    realCwd = await fsPromises.realpath(cwd)
    const rootStat = await fsPromises.stat(realCwd)
    if (!rootStat.isDirectory()) return []
  } catch {
    return []
  }

  const needle = q.trim().toLowerCase()
  const matches = (rel) => needle === '' || rel.toLowerCase().includes(needle)

  // 1. Collect git modified / untracked files first, strictly confined inside realCwd.
  const modifiedSet = new Set()
  const gitRes = await runGitCmd(spawn, ['status', '--porcelain'], { cwd: realCwd })
  if (gitRes.ok) {
    for (const rawLine of gitRes.stdout.split(/\r?\n/)) {
      if (rawLine.length < 4) continue
      let rawPath = rawLine.slice(3).trim()
      const renameIdx = rawPath.indexOf(' -> ')
      if (renameIdx !== -1) rawPath = rawPath.slice(renameIdx + 4).trim()
      if (rawPath.startsWith('"') && rawPath.endsWith('"') && rawPath.length >= 2) {
        rawPath = rawPath.slice(1, -1)
      }
      if (rawPath === '' || rawPath.endsWith('/') || rawPath.includes('\0')) continue
      const abs = path.resolve(realCwd, rawPath)
      if (!isInsideDir(realCwd, abs)) continue
      try {
        const real = await fsPromises.realpath(abs)
        if (!isInsideDir(realCwd, real)) continue
        const st = await fsPromises.stat(real)
        if (!st.isFile()) continue
      } catch (error) {
        if (error?.code !== 'ENOENT') continue
        // Deleted tracked file: confirm its parent resolves inside realCwd.
        try {
          const parent = await fsPromises.realpath(path.dirname(abs))
          if (parent !== realCwd && !isInsideDir(realCwd, parent)) continue
        } catch {
          continue
        }
      }
      const rel = path.relative(realCwd, abs).split(path.sep).join('/')
      if (rel !== '' && !rel.startsWith('..')) modifiedSet.add(rel)
    }
  }

  // 2. Shallow readdir walk (depth <= maxDepth), ignoring .git / node_modules / dist and outside symlinks.
  const walked = []
  const visitedDirs = new Set([realCwd])
  let scanned = 0

  async function walk(dir, depth) {
    if (scanned >= MAX_SCAN_ENTRIES) return
    let entries
    try {
      entries = await fsPromises.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (scanned >= MAX_SCAN_ENTRIES) return
      scanned += 1
      if (entry.name === '' || IGNORED_DIRS.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        let target
        try { target = await fsPromises.realpath(full) } catch { continue }
        if (!isInsideDir(realCwd, target)) continue
        let st
        try { st = await fsPromises.stat(target) } catch { continue }
        if (st.isDirectory()) {
          if (depth < maxDepth && !visitedDirs.has(target)) {
            visitedDirs.add(target)
            await walk(full, depth + 1)
          }
        } else if (st.isFile()) {
          const rel = path.relative(realCwd, full).split(path.sep).join('/')
          if (rel !== '' && !rel.startsWith('..')) walked.push(rel)
        }
      } else if (entry.isDirectory()) {
        if (depth < maxDepth) {
          let realDir
          try { realDir = await fsPromises.realpath(full) } catch { continue }
          if (isInsideDir(realCwd, realDir) && !visitedDirs.has(realDir)) {
            visitedDirs.add(realDir)
            await walk(full, depth + 1)
          }
        }
      } else if (entry.isFile()) {
        const rel = path.relative(realCwd, full).split(path.sep).join('/')
        if (rel !== '' && !rel.startsWith('..')) walked.push(rel)
      }
    }
  }

  await walk(realCwd, 0)

  const results = []
  const modifiedList = [...modifiedSet].filter(matches).sort()
  for (const rel of modifiedList) {
    if (results.length >= limit) break
    results.push({ path: rel, modified: true })
  }
  if (results.length < limit) {
    const seen = new Set(modifiedList)
    for (const rel of walked) {
      if (results.length >= limit) break
      if (seen.has(rel) || !matches(rel)) continue
      seen.add(rel)
      results.push({ path: rel, modified: false })
    }
  }
  return results
}

function parseWorktreesPorcelain(stdout) {
  const worktrees = []
  let current = null
  const flush = () => {
    if (current !== null && current.path !== '') worktrees.push(current)
    current = null
  }
  for (const line of stdout.split(/\r?\n/)) {
    if (line === '') {
      flush()
      continue
    }
    if (line.startsWith('worktree ')) {
      flush()
      current = { path: line.slice('worktree '.length).trim(), branch: null, head: null, bare: false }
    } else if (current !== null) {
      if (line.startsWith('HEAD ')) current.head = line.slice('HEAD '.length).trim() || null
      else if (line.startsWith('branch ')) current.branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '') || null
      else if (line === 'bare') current.bare = true
      else if (line === 'detached') current.branch = null
    }
  }
  flush()
  return worktrees
}

function normalizeWorktreeEntry(item) {
  if (!isPlainObject(item) || typeof item.path !== 'string' || item.path === '') return null
  const rawBranch = typeof item.branch === 'string' && item.branch !== '' ? item.branch.replace(/^refs\/heads\//, '') : null
  const head = typeof item.head === 'string' && item.head !== '' ? item.head : null
  return { path: item.path, branch: rawBranch, head, bare: item.bare === true }
}

async function listWorktrees({ paneId, cwd, client = null, spawn = nodeSpawn } = {}) {
  if (typeof client?.request === 'function') {
    try {
      const reply = await client.request('worktree.list', { pane_id: paneId, cwd })
      const raw = Array.isArray(reply?.worktrees) ? reply.worktrees : Array.isArray(reply) ? reply : null
      if (raw !== null) {
        return raw.map(normalizeWorktreeEntry).filter((entry) => entry !== null)
      }
    } catch {
      /* fall through to git worktree list */
    }
  }
  if (typeof cwd !== 'string' || cwd.trim() === '' || cwd.includes('\0') || !path.isAbsolute(cwd)) return []
  const res = await runGitCmd(spawn, ['worktree', 'list', '--porcelain'], { cwd })
  if (!res.ok) return []
  return parseWorktreesPorcelain(res.stdout)
}

function ptyStatusForError(errorCode) {
  switch (errorCode) {
    case 'policy-read-only':
    case 'machine-read-only':
      return 403
    case 'unknown-machine':
    case 'unknown-session':
      return 404
    case 'session-closed':
      return 409
    case 'payload-too-large':
      return 413
    case 'too-many-sessions':
      return 429
    case 'invalid-request':
      return 400
    case 'bridge-closed':
      return 503
    default:
      return 500
  }
}

function sessionIdFromBody(body) {
  if (!isPlainObject(body)) throw bad('request body must be a JSON object')
  const id = body.id ?? body.sessionId
  if (typeof id !== 'string' || id.trim() === '' || id.length > MAX_ID_CHARS) {
    throw bad('session id is required')
  }
  return id.trim()
}

function assertWriteAllowed(service, paneId = null) {
  const state = service?.state?.()
  const writePolicy = state?.policy?.write
  if (writePolicy === 'read-only') {
    throw new FleetError('policy-denied', 'The write policy (read-only) does not allow this action.', { policy: 'read-only' })
  }
  if (paneId) {
    const pane = lookupPane(service, paneId)
    if (pane.writable === false) {
      throw new FleetError(
        'policy-denied',
        'This pane is read-only under the current write policy.',
        { policy: writePolicy ?? 'read-only', reason: pane.writableReason ?? 'read-only' },
      )
    }
    return pane
  }
  return null
}

function isRemotePane(pane) {
  if (!pane) return false
  if (pane.isRemote === true) return true
  if (typeof pane.machine === 'string' && pane.machine !== '' && pane.machine !== 'local') return true
  if (typeof pane.machineLabel === 'string' && pane.machineLabel !== '' && pane.machineLabel !== 'local') return true
  return typeof pane.id === 'string' && pane.id.startsWith('m:')
}

function resolveTargetCwd(service, { paneId = null, cwd = null, optional = false, localOnly = false } = {}) {
  if (paneId !== null && paneId !== '') {
    if (paneId.length > MAX_ID_CHARS) throw bad('pane is too long')
    const pane = lookupPane(service, paneId)
    if (localOnly && isRemotePane(pane)) {
      throw new HttpError(409, 'remote-unsupported', 'This operation is not supported for remote panes.')
    }
    return { paneId, pane, cwd: typeof pane.cwd === 'string' ? pane.cwd : '' }
  }
  if (cwd !== null && cwd !== '') {
    if (typeof cwd !== 'string' || cwd.includes('\0')) throw bad('invalid cwd')
    return { paneId: null, pane: null, cwd }
  }
  if (optional) return { paneId: null, pane: null, cwd: '' }
  throw bad('pane or cwd is required')
}

function createMemoryGuardrailStore() {
  let cfg = {
    version: 1,
    enabledPresets: GUARDRAIL_PRESETS.filter((p) => p.enabledByDefault).map((p) => p.id),
    customRules: [],
    protectedPaths: [...DEFAULT_PROTECTED_PATHS],
    autoGateOnDone: false,
    updatedAt: null,
  }
  return {
    get() {
      return {
        ...cfg,
        enabledPresets: [...cfg.enabledPresets],
        customRules: [...cfg.customRules],
        protectedPaths: [...cfg.protectedPaths],
      }
    },
    save(patch = {}) {
      if (isPlainObject(patch)) {
        cfg = {
          ...cfg,
          ...(Array.isArray(patch.enabledPresets) ? { enabledPresets: [...patch.enabledPresets] } : {}),
          ...(Array.isArray(patch.customRules) ? { customRules: [...patch.customRules] } : {}),
          ...(Array.isArray(patch.protectedPaths) ? { protectedPaths: [...patch.protectedPaths] } : {}),
          ...(typeof patch.autoGateOnDone === 'boolean' ? { autoGateOnDone: patch.autoGateOnDone } : {}),
          updatedAt: Date.now(),
        }
      }
      return this.get()
    },
  }
}

/**
 * @param {object} deps
 * @param {object} deps.terminalBridge
 * @param {object | null} [deps.ptyBridge]
 * @param {Function} [deps.gitInspector]
 * @param {Function} [deps.gitBlame]
 * @param {Function} [deps.gitHistory]
 * @param {Function} [deps.gitAction]
 * @param {object | null} [deps.guardrailStore]
 * @param {Function} [deps.discoverProjectRules]
 * @param {Function} [deps.auditDiffGuardrails]
 * @param {Function} [deps.cicdInspect]
 * @param {Function} [deps.cicdLogs]
 * @param {Function} [deps.cicdRerun]
 * @param {Function} [deps.cicdTools]
 * @param {object} deps.telemetry
 * @param {object} deps.service
 * @param {{ getPaneMetrics?: Function } | null} [deps.metricsEngine]
 * @param {{ request?: Function } | null} [deps.client]
 * @param {{ requestRejection: Function }} deps.connection
 * @param {{ warn?: Function }} [deps.logger]
 * @param {number} [deps.heartbeatMs]
 */
export function createV2Endpoints({
  terminalBridge,
  ptyBridge = null,
  gitInspector = defaultInspectGit,
  gitBlame = defaultInspectBlame,
  gitContext = defaultInspectFileContext,
  gitHistory = defaultInspectHistory,
  gitAction = defaultRunGitAction,
  guardrailStore = null,
  discoverProjectRules = defaultDiscoverProjectRules,
  auditDiffGuardrails = defaultAuditDiffGuardrails,
  cicdInspect = defaultInspectCiCd,
  cicdLogs = defaultFetchFailedCiLogs,
  cicdRerun = defaultRerunCiWorkflow,
  cicdTools = defaultProbeCiTools,
  fileResolve = defaultResolveFileTarget,
  filePreview = defaultReadFilePreview,
  fileRaw = defaultOpenFileRawStream,
  fileTree = defaultListDirectoryTree,
  resolveMachine = null,
  telemetry,
  service,
  metricsEngine = null,
  paneNameStore = null,
  sessionBriefEngine = null,
  client = null,
  connection,
  logger,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
}) {
  const activeStreams = new Set()
  const activeGuardrailStore = guardrailStore ?? createMemoryGuardrailStore()

  const resolveRemoteMachineForPane = (pane) => {
    if (!pane) return null
    let label = null
    if (typeof pane.machine === 'string' && pane.machine !== '' && pane.machine !== 'local') {
      label = pane.machine
    } else if (typeof pane.machineLabel === 'string' && pane.machineLabel !== '' && pane.machineLabel !== 'local') {
      label = pane.machineLabel
    } else if (typeof pane.id === 'string' && pane.id.startsWith('m:')) {
      const idx = pane.id.indexOf(':', 2)
      if (idx > 2) label = pane.id.slice(2, idx)
    }
    if (!label && !pane.isRemote) return null
    const info = label && typeof resolveMachine === 'function' ? resolveMachine(label) : null
    if (info && info.target) return { label: info.label || label, target: info.target }
    if (pane.remoteTarget) return { label: label || 'remote', target: pane.remoteTarget }
    return null
  }

  const routes = {
    [V2_PATHS.terminalStream]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = paneParam(url)
        const rawSource = url.searchParams.get('source')
        const source = rawSource === null || rawSource === '' ? 'visible' : rawSource
        if (!VALID_STREAM_SOURCES.has(source)) {
          throw bad('source must be visible or recent_unwrapped')
        }
        response.writeHead(200, SSE_HEADERS)

        let closed = false
        let unsub = null
        const pingTimer = setInterval(() => {
          if (closed) return
          try { response.write(': ping\n\n') } catch { cleanup() }
        }, heartbeatMs)
        pingTimer.unref?.()

        const cleanup = () => {
          if (closed) return
          closed = true
          clearInterval(pingTimer)
          if (typeof unsub === 'function') {
            try { unsub() } catch { /* ignore */ }
            unsub = null
          }
          activeStreams.delete(cleanup)
          try { response.end() } catch { /* already closed */ }
        }

        activeStreams.add(cleanup)
        response.once('close', cleanup)
        response.once('error', cleanup)

        unsub = terminalBridge.subscribeScreen(paneId, (screen) => {
          if (closed) return
          try {
            response.write(sseFrame({ event: 'screen', id: screen.revision, data: screen }))
          } catch {
            cleanup()
          }
        }, { source })
      },
    },

    [V2_PATHS.terminalInput]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        const pane = paneFromBody(body)
        const result = await terminalBridge.sendInput(pane, { text: body.text, keys: body.keys })
        json(response, 200, result)
      },
    },

    [V2_PATHS.terminalResize]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        const pane = paneFromBody(body)
        const result = await terminalBridge.resize(pane, { cols: body.cols, rows: body.rows })
        json(response, 200, result)
      },
    },

    [V2_PATHS.terminalScroll]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        const pane = paneFromBody(body)
        const result = await terminalBridge.scroll(pane, {
          deltaLines: body.deltaLines,
          lines: body.lines,
          offsetFromBottom: body.offsetFromBottom,
        })
        json(response, 200, result)
      },
    },

    [V2_PATHS.terminalLayout]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        const pane = paneFromBody(body)
        const result = await terminalBridge.layoutAction(pane, {
          action: body.action,
          direction: body.direction,
          amount: body.amount,
        })
        json(response, 200, result)
      },
    },

    [V2_PATHS.ptyOpen]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        if (!isPlainObject(body)) throw bad('request body must be a JSON object')
        if (!ptyBridge || typeof ptyBridge.open !== 'function') {
          json(response, 503, { ok: false, reason: 'pty-unavailable', error: 'pty-unavailable', message: 'PTY bridge is not available.' })
          return
        }
        const writePolicy = service?.state?.()?.policy?.write
        const openOpts = {
          mode: body.mode,
          paneId: body.paneId ?? body.pane ?? null,
          cwd: body.cwd ?? null,
          machine: body.machine ?? null,
          session: body.session ?? null,
          cols: body.cols,
          rows: body.rows,
          ...(typeof writePolicy === 'string' ? { policy: writePolicy } : {}),
        }
        const result = await ptyBridge.open(openOpts)
        if (!result?.ok) {
          const code = result?.error ?? 'pty-open-failed'
          json(response, ptyStatusForError(code), {
            ok: false,
            reason: code,
            error: code,
            message: result?.message || 'Failed to open PTY session.',
          })
          return
        }
        json(response, 200, result)
      },
    },

    [V2_PATHS.ptyStream]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const id = url.searchParams.get('id') ?? url.searchParams.get('sessionId') ?? ''
        if (!id || id.length > MAX_ID_CHARS) throw bad('id is required')
        if (!ptyBridge || typeof ptyBridge.subscribe !== 'function') {
          json(response, 503, { ok: false, reason: 'pty-unavailable', error: 'pty-unavailable', message: 'PTY bridge is not available.' })
          return
        }
        if (typeof ptyBridge.get === 'function' && !ptyBridge.get(id)) {
          json(response, 404, { ok: false, reason: 'unknown-session', error: 'unknown-session', message: 'PTY session not found.' })
          return
        }
        response.writeHead(200, SSE_HEADERS)

        let closed = false
        let unsub = null
        const pingTimer = setInterval(() => {
          if (closed) return
          try { response.write(': ping\n\n') } catch { cleanup() }
        }, heartbeatMs)
        pingTimer.unref?.()

        const cleanup = () => {
          if (closed) return
          closed = true
          clearInterval(pingTimer)
          if (typeof unsub === 'function') {
            try { unsub() } catch { /* ignore */ }
            unsub = null
          }
          activeStreams.delete(cleanup)
          try { response.end() } catch { /* already closed */ }
        }

        activeStreams.add(cleanup)
        response.once('close', cleanup)
        response.once('error', cleanup)

        unsub = ptyBridge.subscribe(id, (ev) => {
          if (closed) return
          try {
            const eventName = ev?.type === 'snapshot' || ev?.type === 'output' || ev?.type === 'exit'
              ? ev.type
              : 'output'
            response.write(sseFrame({ event: eventName, data: ev }))
            if (eventName === 'exit') cleanup()
          } catch {
            cleanup()
          }
        })
        if (unsub === null) cleanup()
      },
    },

    [V2_PATHS.ptyInput]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        const id = sessionIdFromBody(body)
        assertWriteAllowed(service)
        if (!ptyBridge || typeof ptyBridge.write !== 'function') {
          json(response, 503, { ok: false, reason: 'pty-unavailable', error: 'pty-unavailable', message: 'PTY bridge is not available.' })
          return
        }
        const result = await ptyBridge.write(id, body.data)
        if (!result?.ok) {
          const code = result?.error ?? 'pty-write-failed'
          json(response, ptyStatusForError(code), { ok: false, reason: code, error: code, message: result?.message || 'PTY input failed.' })
          return
        }
        json(response, 200, result)
      },
    },

    [V2_PATHS.ptyResize]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        const id = sessionIdFromBody(body)
        if (!ptyBridge || typeof ptyBridge.resize !== 'function') {
          json(response, 503, { ok: false, reason: 'pty-unavailable', error: 'pty-unavailable', message: 'PTY bridge is not available.' })
          return
        }
        const result = await ptyBridge.resize(id, body.cols, body.rows)
        if (!result?.ok) {
          const code = result?.error ?? 'pty-resize-failed'
          json(response, ptyStatusForError(code), { ok: false, reason: code, error: code, message: result?.message || 'PTY resize failed.' })
          return
        }
        json(response, 200, result)
      },
    },

    [V2_PATHS.ptyClose]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        const id = sessionIdFromBody(body)
        if (!ptyBridge || typeof ptyBridge.close !== 'function') {
          json(response, 503, { ok: false, reason: 'pty-unavailable', error: 'pty-unavailable', message: 'PTY bridge is not available.' })
          return
        }
        const result = await ptyBridge.close(id)
        if (!result?.ok) {
          const code = result?.error ?? 'pty-close-failed'
          json(response, ptyStatusForError(code), { ok: false, reason: code, error: code, message: result?.message || 'PTY close failed.' })
          return
        }
        json(response, 200, result)
      },
    },

    [V2_PATHS.metrics]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = paneParam(url)
        if (!metricsEngine || typeof metricsEngine.getPaneMetrics !== 'function') {
          json(response, 200, { ok: true, paneId, available: false, activity: null, usage: null, context: null })
          return
        }
        const state = service?.state?.()
        const pane = state?.panes?.find((candidate) => candidate.id === paneId) ?? { id: paneId }
        const metrics = await metricsEngine.getPaneMetrics(pane)
        json(response, 200, metrics)
      },
    },

    [V2_PATHS.git]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = url.searchParams.get('pane')
        const cwdParam = url.searchParams.get('cwd')
        const rawBase = url.searchParams.get('base')
        const rawIgnoreWs = url.searchParams.get('ignoreWhitespace')
        const { cwd: targetCwd } = resolveTargetCwd(service, { paneId, cwd: cwdParam, localOnly: true })

        const opts = {}
        let hasOpts = false
        if (rawBase !== null && rawBase !== '') {
          const baseCheck = validateGitBase(rawBase)
          if (!baseCheck.ok) throw bad('invalid git base reference')
          opts.base = baseCheck.base
          hasOpts = true
        }
        if (rawIgnoreWs !== null && rawIgnoreWs !== '') {
          opts.ignoreWhitespace = rawIgnoreWs === '1' || rawIgnoreWs === 'true'
          hasOpts = true
        }

        const report = hasOpts ? await gitInspector(targetCwd, opts) : await gitInspector(targetCwd)
        const payload = paneId ? { ...report, paneId } : report
        json(response, 200, payload)
      },
    },

    [V2_PATHS.gitBlame]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = url.searchParams.get('pane')
        const cwdParam = url.searchParams.get('cwd')
        const file = url.searchParams.get('file')
        if (typeof file !== 'string' || file.trim() === '' || file.includes('\0')) {
          throw bad('file is required')
        }
        const { cwd: targetCwd } = resolveTargetCwd(service, { paneId, cwd: cwdParam, localOnly: true })
        const result = await gitBlame(targetCwd, file)
        json(response, result?.ok ? 200 : 400, paneId ? { ...result, paneId } : result)
      },
    },

    [V2_PATHS.gitContext]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = url.searchParams.get('pane')
        const cwdParam = url.searchParams.get('cwd')
        const file = url.searchParams.get('file')
        if (typeof file !== 'string' || file.trim() === '' || file.includes('\0')) {
          throw bad('file is required')
        }
        const rawStart = url.searchParams.get('start')
        const rawEnd = url.searchParams.get('end')
        const start = rawStart !== null && rawStart !== '' ? Number.parseInt(rawStart, 10) : 1
        if (!Number.isInteger(start) || start < 1) {
          throw bad('start must be a positive integer')
        }
        const end = rawEnd !== null && rawEnd !== '' ? Number.parseInt(rawEnd, 10) : start + 39
        if (!Number.isInteger(end) || end < start) {
          throw bad('end must be an integer >= start')
        }
        const { cwd: targetCwd } = resolveTargetCwd(service, { paneId, cwd: cwdParam, localOnly: true })
        const result = await gitContext(targetCwd, file, { start, end })
        const status = result?.ok ? 200 : (result?.error === 'path-outside-repo' ? 403 : 400)
        json(response, status, paneId ? { ...result, paneId } : result)
      },
    },

    [V2_PATHS.gitHistory]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = url.searchParams.get('pane')
        const cwdParam = url.searchParams.get('cwd')
        const file = url.searchParams.get('file')
        const rawLimit = url.searchParams.get('limit')
        const limit = rawLimit !== null && rawLimit !== '' ? Number.parseInt(rawLimit, 10) : 20
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw bad('limit must be an integer between 1 and 100')
        }
        const { cwd: targetCwd } = resolveTargetCwd(service, { paneId, cwd: cwdParam, localOnly: true })
        const result = await gitHistory(targetCwd, { file: file && file.trim() !== '' ? file : null, limit })
        json(response, result?.ok ? 200 : 400, paneId ? { ...result, paneId } : result)
      },
    },

    [V2_PATHS.gitAction]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        if (!isPlainObject(body)) throw bad('request body must be a JSON object')
        const paneId = typeof (body.pane ?? body.paneId) === 'string' && (body.pane ?? body.paneId) !== ''
          ? (body.pane ?? body.paneId)
          : null
        const pane = paneId ? assertWriteAllowed(service, paneId) : (assertWriteAllowed(service), null)
        if (paneId && isRemotePane(pane)) {
          throw new HttpError(409, 'remote-unsupported', 'This operation is not supported for remote panes.')
        }
        const targetCwd = pane ? (typeof pane.cwd === 'string' ? pane.cwd : '') : (typeof body.cwd === 'string' ? body.cwd : '')
        if (!targetCwd) throw bad('pane or cwd is required')
        const action = typeof body.action === 'string' ? body.action.trim() : ''
        const file = typeof body.file === 'string' ? body.file.trim() : ''
        const isBatchAction = action === 'stage-all' || action === 'unstage-all'
        if (!action || (!isBatchAction && !file)) {
          throw bad(isBatchAction ? 'action is required' : 'action and file are required')
        }
        if (action === 'discard' && body.confirm !== true) {
          throw new FleetError('confirm-required', 'discard requires confirm: true.')
        }
        const result = await gitAction(targetCwd, { action, ...(file ? { file } : {}), confirm: body.confirm === true })
        if (!result?.ok) {
          const reason = result?.error ?? 'git-action-failed'
          const status = reason === 'confirm-required' ? 400 : reason === 'path-outside-repo' ? 403 : 400
          json(response, status, { ok: false, reason, error: reason, message: result?.error || 'Git action failed.' })
          return
        }
        json(response, 200, paneId ? { ...result, paneId } : result)
      },
    },

    [V2_PATHS.paneRename]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        const paneId = paneFromBody(body)
        if (typeof body.title !== 'string') {
          throw bad('title must be a non-empty string of 1..80 characters')
        }
        const title = body.title.trim()
        if (title.length === 0 || [...title].length > 80 || /[\u0000-\u001F\u007F-\u009F]/.test(title)) {
          throw bad('title must be a non-empty single-line string of 1..80 characters')
        }
        const state = service?.state?.()
        const writePolicy = state?.policy?.write
        if (writePolicy === 'read-only') {
          throw new FleetError('policy-denied', 'The write policy (read-only) does not allow renaming panes.', { policy: 'read-only' })
        }
        const pane = lookupPane(service, paneId)
        if (pane.writable === false && pane.writableReason !== 'not-an-agent') {
          throw new FleetError(
            'policy-denied',
            'This pane is read-only under the current write policy.',
            { policy: writePolicy ?? 'read-only', reason: pane.writableReason ?? 'read-only' },
          )
        }
        let applied = false
        if (typeof terminalBridge?.renamePane === 'function') {
          try {
            const bridgeRes = await terminalBridge.renamePane(paneId, title)
            applied = bridgeRes?.applied === true
          } catch (error) {
            if (error?.reason === 'policy-denied') throw error
            applied = false
          }
        }
        if (paneNameStore && typeof paneNameStore.set === 'function') {
          paneNameStore.set(paneId, title)
        }
        if (sessionBriefEngine && typeof sessionBriefEngine.refreshPane === 'function') {
          try {
            await sessionBriefEngine.refreshPane(pane, { force: true })
          } catch { /* best-effort */ }
        }
        if (typeof service?.refreshPaneBrief === 'function') {
          try {
            await service.refreshPaneBrief(paneId)
          } catch { /* best-effort */ }
        }
        json(response, 200, { ok: true, pane: paneId, title, applied })
      },
    },

    [V2_PATHS.guardrails]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = url.searchParams.get('pane')
        const cwdParam = url.searchParams.get('cwd')
        let targetCwd = ''
        if (paneId || cwdParam) {
          try {
            targetCwd = resolveTargetCwd(service, { paneId, cwd: cwdParam, optional: true }).cwd
          } catch {
            targetCwd = ''
          }
        }
        const config = activeGuardrailStore.get()
        const projectRules = targetCwd ? discoverProjectRules(targetCwd) : { files: [] }
        json(response, 200, {
          ok: true,
          presets: GUARDRAIL_PRESETS,
          config,
          selectedPresetIds: config.enabledPresets,
          enabledPresets: config.enabledPresets,
          customRules: config.customRules,
          protectedPaths: config.protectedPaths,
          autoGateOnDone: config.autoGateOnDone,
          projectRules,
          projectFiles: projectRules.files,
        })
      },
    },

    [V2_PATHS.guardrailsSave]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        if (!isPlainObject(body)) throw bad('request body must be a JSON object')
        const patch = {}
        if (Array.isArray(body.enabledPresets)) patch.enabledPresets = body.enabledPresets
        else if (Array.isArray(body.selectedPresetIds)) patch.enabledPresets = body.selectedPresetIds
        if (Array.isArray(body.customRules)) patch.customRules = body.customRules
        if (Array.isArray(body.protectedPaths)) patch.protectedPaths = body.protectedPaths
        if (typeof body.autoGateOnDone === 'boolean') patch.autoGateOnDone = body.autoGateOnDone
        const saved = activeGuardrailStore.save(patch)
        json(response, 200, {
          ok: true,
          config: saved,
          selectedPresetIds: saved.enabledPresets,
          enabledPresets: saved.enabledPresets,
          customRules: saved.customRules,
          protectedPaths: saved.protectedPaths,
          autoGateOnDone: saved.autoGateOnDone,
        })
      },
    },

    [V2_PATHS.guardrailsAudit]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        if (!isPlainObject(body)) throw bad('request body must be a JSON object')
        const paneId = typeof (body.pane ?? body.paneId) === 'string' && (body.pane ?? body.paneId) !== ''
          ? (body.pane ?? body.paneId)
          : null
        const { cwd: targetCwd } = resolveTargetCwd(service, { paneId, cwd: body.cwd ?? null })
        let diff = typeof body.diff === 'string' ? body.diff : null
        let files = Array.isArray(body.files) ? body.files : null
        if (diff === null) {
          const baseCheck = validateGitBase(body.base)
          if (!baseCheck.ok) throw bad('invalid git base reference')
          const report = await gitInspector(targetCwd, { base: baseCheck.base })
          diff = report?.diff ?? ''
          files = Array.isArray(report?.files) ? report.files : []
        }
        const cfg = activeGuardrailStore.get()
        const rules = Array.isArray(body.customRules) ? body.customRules : cfg.customRules
        const protectedPaths = Array.isArray(body.protectedPaths) ? body.protectedPaths : cfg.protectedPaths
        const audit = auditDiffGuardrails({ cwd: targetCwd, diff, files: files ?? [], rules, protectedPaths })
        json(response, 200, paneId ? { ...audit, paneId } : audit)
      },
    },

    [V2_PATHS.gateRun]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        const paneId = paneFromBody(body)
        assertWriteAllowed(service, paneId)
        if (typeof service?.runGate !== 'function') {
          throw new HttpError(501, 'unsupported', 'Manual gate execution is not supported.')
        }
        const result = await service.runGate(paneId)
        json(response, 200, result)
      },
    },

    [V2_PATHS.cicd]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = url.searchParams.get('pane')
        const cwdParam = url.searchParams.get('cwd')
        const { cwd: targetCwd } = resolveTargetCwd(service, { paneId, cwd: cwdParam })
        const result = await cicdInspect(targetCwd)
        json(response, 200, paneId ? { ...result, paneId } : result)
      },
    },

    [V2_PATHS.cicdLogs]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = url.searchParams.get('pane')
        const cwdParam = url.searchParams.get('cwd')
        const runId = url.searchParams.get('runId') ?? url.searchParams.get('id')
        if (!runId) throw bad('runId is required')
        const { cwd: targetCwd } = resolveTargetCwd(service, { paneId, cwd: cwdParam })
        const result = await cicdLogs(targetCwd, runId)
        json(response, result?.ok ? 200 : 400, paneId ? { ...result, paneId } : result)
      },
    },

    [V2_PATHS.cicdRerun]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        if (!isPlainObject(body)) throw bad('request body must be a JSON object')
        if (body.confirm !== true) {
          throw new FleetError('confirm-required', 'CI rerun requires confirm: true.')
        }
        const paneId = typeof (body.pane ?? body.paneId) === 'string' && (body.pane ?? body.paneId) !== ''
          ? (body.pane ?? body.paneId)
          : null
        const pane = paneId ? assertWriteAllowed(service, paneId) : (assertWriteAllowed(service), null)
        const targetCwd = pane ? (typeof pane.cwd === 'string' ? pane.cwd : '') : (typeof body.cwd === 'string' ? body.cwd : '')
        if (!targetCwd) throw bad('pane or cwd is required')
        const runId = body.runId ?? body.id
        if (!runId) throw bad('runId is required')
        const result = await cicdRerun(targetCwd, runId)
        if (!result?.ok) {
          json(response, 400, { ok: false, reason: result?.error ?? 'rerun-failed', error: result?.error ?? 'rerun-failed', message: result?.error || 'CI rerun failed.' })
          return
        }
        json(response, 200, paneId ? { ...result, paneId } : result)
      },
    },

    [V2_PATHS.cicdTools]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const force = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true'
        const result = await cicdTools({ force })
        json(response, 200, result)
      },
    },

    [V2_PATHS.telemetry]: {
      GET: async (_request, response) => {
        if (metricsEngine && typeof metricsEngine.getPaneMetrics === 'function') {
          const state = service?.state?.()
          const panes = Array.isArray(state?.panes) ? state.panes : []
          const localAgentPanes = panes.filter((p) => p && p.agent !== null && !p.isRemote && !String(p.id ?? '').startsWith('bot:'))
          const cached = typeof metricsEngine.getCachedSummary === 'function' ? metricsEngine.getCachedSummary() : []
          if (localAgentPanes.length > 0 && cached.length === 0) {
            const warmAll = Promise.allSettled(localAgentPanes.slice(0, 12).map((p) => metricsEngine.getPaneMetrics(p)))
            let timer = null
            await Promise.race([
              warmAll,
              new Promise((resolve) => {
                timer = setTimeout(resolve, 400)
                timer.unref?.()
              }),
            ])
            clearTimeout(timer)
          }
        }
        json(response, 200, telemetry.snapshot())
      },
    },

    [V2_PATHS.files]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = paneParam(url)
        const q = url.searchParams.get('q') ?? ''
        if (q.length > MAX_QUERY_CHARS) throw bad('q is too long')
        const pane = lookupPane(service, paneId)
        const cwd = typeof pane.cwd === 'string' ? pane.cwd : ''
        const files = await listWorkspaceFiles(cwd, { q })
        json(response, 200, { ok: true, paneId, cwd, files })
      },
    },

    [V2_PATHS.worktrees]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = paneParam(url)
        const pane = lookupPane(service, paneId)
        const cwd = typeof pane.cwd === 'string' ? pane.cwd : ''
        const worktrees = await listWorktrees({ paneId, cwd, client })
        json(response, 200, { ok: true, worktrees })
      },
    },

    [V2_PATHS.fileResolve]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = url.searchParams.get('pane')
        const cwdParam = url.searchParams.get('cwd')
        const target = url.searchParams.get('target') ?? url.searchParams.get('path') ?? ''
        if (!target || target.trim() === '' || target.includes('\0') || target.length > 1024) {
          throw bad('target is required')
        }
        const rawHints = url.searchParams.get('hints') ?? ''
        const hints = rawHints ? rawHints.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 40) : []
        const { pane, cwd: targetCwd } = resolveTargetCwd(service, { paneId, cwd: cwdParam })
        const remoteMachine = resolveRemoteMachineForPane(pane)
        const result = await fileResolve({ cwd: targetCwd, raw: target, hints, remoteMachine })
        const status = result?.ok
          ? 200
          : (result?.error === 'sensitive-path' || result?.error === 'path-outside-allowed' ? 403 : result?.error === 'file-not-found' ? 404 : 400)
        json(response, status, paneId ? { ...result, paneId } : result)
      },
    },

    [V2_PATHS.filePreview]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = url.searchParams.get('pane')
        const cwdParam = url.searchParams.get('cwd')
        const filePath = url.searchParams.get('path') ?? url.searchParams.get('file') ?? ''
        if (!filePath || filePath.trim() === '' || filePath.includes('\0') || filePath.length > 1024) {
          throw bad('path is required')
        }
        const rawStart = url.searchParams.get('start')
        const rawEnd = url.searchParams.get('end')
        const start = rawStart !== null && rawStart !== '' ? Number.parseInt(rawStart, 10) : null
        const end = rawEnd !== null && rawEnd !== '' ? Number.parseInt(rawEnd, 10) : null
        if (start !== null && (!Number.isInteger(start) || start < 1)) throw bad('start must be a positive integer')
        if (end !== null && (!Number.isInteger(end) || (start !== null && end < start))) throw bad('end must be >= start')
        const rev = url.searchParams.get('rev') === 'HEAD' ? 'HEAD' : null
        const reveal = url.searchParams.get('reveal') === '1' || url.searchParams.get('reveal') === 'true'
        const { pane, cwd: targetCwd } = resolveTargetCwd(service, { paneId, cwd: cwdParam })
        const remoteMachine = resolveRemoteMachineForPane(pane)
        const result = await filePreview({ cwd: targetCwd, filePath, start, end, rev, reveal, remoteMachine })
        const status = result?.ok
          ? 200
          : (result?.error === 'sensitive-path' || result?.error === 'path-outside-allowed' ? 403 : result?.error === 'file-not-found' ? 404 : 400)
        json(response, status, paneId ? { ...result, paneId } : result)
      },
    },

    [V2_PATHS.fileRaw]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = url.searchParams.get('pane')
        const cwdParam = url.searchParams.get('cwd')
        const filePath = url.searchParams.get('path') ?? url.searchParams.get('file') ?? ''
        if (!filePath || filePath.trim() === '' || filePath.includes('\0') || filePath.length > 1024) {
          throw bad('path is required')
        }
        const download = url.searchParams.get('download') === '1' || url.searchParams.get('download') === 'true'
        const rangeHeader = typeof request.headers?.range === 'string' ? request.headers.range : ''
        const { pane, cwd: targetCwd } = resolveTargetCwd(service, { paneId, cwd: cwdParam })
        const remoteMachine = resolveRemoteMachineForPane(pane)
        const result = await fileRaw({ cwd: targetCwd, filePath, rangeHeader, download, remoteMachine })
        if (!result?.ok) {
          json(response, result?.status ?? 404, {
            ok: false,
            reason: result?.error ?? 'file-not-found',
            message: result?.message || 'Unable to stream file.',
          }, result?.headers ?? {})
          return
        }
        response.writeHead(result.status ?? 200, result.headers ?? {})
        if (result.buffer) {
          response.end(result.buffer)
          return
        }
        if (result.stream) {
          await new Promise((resolve) => {
            result.stream.once('error', () => {
              try { response.end() } catch { /* ignore */ }
              resolve()
            })
            response.once('close', () => {
              try { result.stream.destroy?.() } catch { /* ignore */ }
              resolve()
            })
            result.stream.once('end', resolve)
            result.stream.pipe(response)
          })
          return
        }
        response.end()
      },
    },

    [V2_PATHS.fileTree]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const paneId = url.searchParams.get('pane')
        const cwdParam = url.searchParams.get('cwd')
        const dir = url.searchParams.get('dir') ?? ''
        if (dir.includes('\0') || dir.length > 1024) throw bad('invalid dir')
        const showHidden = url.searchParams.get('showHidden') === '1' || url.searchParams.get('showHidden') === 'true'
        const { pane, cwd: targetCwd } = resolveTargetCwd(service, { paneId, cwd: cwdParam })
        const remoteMachine = resolveRemoteMachineForPane(pane)
        const result = await fileTree({ cwd: targetCwd, dir, showHidden, remoteMachine })
        const status = result?.ok
          ? 200
          : (result?.error === 'sensitive-path' || result?.error === 'path-outside-allowed' ? 403 : 400)
        json(response, status, paneId ? { ...result, paneId } : result)
      },
    },
  }

  const endpoints = Object.entries(routes).map(([path, handlers]) => ({
    path,
    async handler(request, response) {
      try {
        guardRequest(connection, request)
        const handle = handlers[String(request.method ?? 'GET').toUpperCase()]
        if (handle === undefined) {
          throw Object.assign(new HttpError(405, 'method-not-allowed', 'method not allowed'), { allow: Object.keys(handlers).join(', ') })
        }
        await handle(request, response)
      } catch (error) {
        if (response.headersSent) {
          try { response.end() } catch { /* already closed */ }
          return
        }
        const headers = error?.allow ? { allow: error.allow } : {}
        if (error?.status === 413) headers.connection = 'close'
        if (isTyped(error)) {
          json(response, error.status, errorBody(error), headers)
          return
        }
        logger?.warn?.('fleet-v2: %s failed: %s %s', path, String(error?.name ?? 'Error'), where(error))
        json(response, 500, { ok: false, reason: 'internal', message: 'internal error' })
      }
    },
  }))

  return {
    endpoints,
    dispose() {
      for (const cleanup of [...activeStreams]) cleanup()
      activeStreams.clear()
    },
  }
}

/**
 * Register Fleet v2/v5 routes on the DSH web server with `ctx.effect` lifecycle cleanup.
 * @param ctx host root context (`ctx.webServer`, `ctx.connection`, `ctx.effect`, `ctx.logger`)
 */
export function installV2Routes(ctx, {
  terminalBridge,
  ptyBridge,
  gitInspector,
  gitBlame,
  gitContext,
  gitHistory,
  gitAction,
  guardrailStore,
  discoverProjectRules,
  auditDiffGuardrails,
  cicdInspect,
  cicdLogs,
  cicdRerun,
  cicdTools,
  fileResolve,
  filePreview,
  fileRaw,
  fileTree,
  resolveMachine,
  telemetry,
  service,
  metricsEngine,
  paneNameStore,
  sessionBriefEngine,
  client,
  heartbeatMs,
} = {}) {
  const v2 = createV2Endpoints({
    terminalBridge,
    ptyBridge,
    gitInspector,
    gitBlame,
    gitContext,
    gitHistory,
    gitAction,
    guardrailStore,
    discoverProjectRules,
    auditDiffGuardrails,
    cicdInspect,
    cicdLogs,
    cicdRerun,
    cicdTools,
    fileResolve,
    filePreview,
    fileRaw,
    fileTree,
    resolveMachine,
    telemetry,
    service,
    metricsEngine,
    paneNameStore,
    sessionBriefEngine,
    client,
    connection: ctx.connection,
    logger: ctx.logger,
    heartbeatMs,
  })
  for (const { path, handler } of v2.endpoints) {
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path, handler }), `fleet-v2: ${path}`)
  }
  ctx.effect(() => () => v2.dispose(), 'fleet-v2: streams')
  return v2
}
