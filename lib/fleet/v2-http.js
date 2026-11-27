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
import { inspectGit as defaultInspectGit } from './git-inspector.js'

export const V2_PATHS = Object.freeze({
  terminalStream: '/plugin/fleet/terminal/stream',
  terminalInput: '/plugin/fleet/terminal/input',
  terminalResize: '/plugin/fleet/terminal/resize',
  terminalScroll: '/plugin/fleet/terminal/scroll',
  terminalLayout: '/plugin/fleet/terminal/layout',
  metrics: '/plugin/fleet/metrics',
  git: '/plugin/fleet/git',
  telemetry: '/plugin/fleet/telemetry',
  files: '/plugin/fleet/files',
  worktrees: '/plugin/fleet/worktrees',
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

/**
 * @param {object} deps
 * @param {object} deps.terminalBridge
 * @param {Function} [deps.gitInspector]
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
  gitInspector = defaultInspectGit,
  telemetry,
  service,
  metricsEngine = null,
  client = null,
  connection,
  logger,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
}) {
  const activeStreams = new Set()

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
        let targetCwd = null

        if (paneId !== null && paneId !== '') {
          if (paneId.length > MAX_ID_CHARS) throw bad('pane is too long')
          const state = service?.state?.()
          const pane = state?.panes?.find((candidate) => candidate.id === paneId)
          if (!pane) throw new FleetError('unknown-pane', 'There is no pane with this id (it may have been closed).')
          targetCwd = typeof pane.cwd === 'string' ? pane.cwd : ''
        } else if (cwdParam !== null && cwdParam !== '') {
          targetCwd = cwdParam
        } else {
          throw bad('pane or cwd is required')
        }

        const report = await gitInspector(targetCwd)
        const payload = paneId ? { ...report, paneId } : report
        json(response, 200, payload)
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
export function installV2Routes(ctx, { terminalBridge, gitInspector, telemetry, service, metricsEngine, client, heartbeatMs } = {}) {
  const v2 = createV2Endpoints({
    terminalBridge,
    gitInspector,
    telemetry,
    service,
    metricsEngine,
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
