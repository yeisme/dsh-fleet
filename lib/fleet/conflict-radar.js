/**
 * Cross-Worktree Conflict Radar (V14 Track C):
 *  - Groups active local panes by shared Git repository root (resolving worktree `.git`
 *    common dir, `gitMeta.repoRoot`, or injectable `resolveRepoKey` for deterministic tests).
 *  - Detects any relative file path modified concurrently across `>= 2` distinct
 *    worktrees/panes belonging to the same Git repository.
 *  - All subprocess git probes strictly use `shell: false`, bounded timeouts, byte caps,
 *    and `GIT_OPTIONAL_LOCKS=0`, and never throw.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import nodeFs from 'node:fs'
import path from 'node:path'

const DEFAULT_GIT_TIMEOUT_MS = 2000
const MAX_GIT_OUTPUT_BYTES = 256 * 1024
const MAX_PTR_BYTES = 4096
const INACTIVE_STATUSES = new Set(['offline', 'stopped', 'closed', 'exited'])
const INACTIVE_SCOPE_STATUSES = new Set(['offline', 'stopped', 'closed', 'exited', 'completed', 'done', 'cancelled', 'canceled'])
const ACTIVE_WRITER_STATUSES = new Set(['working', 'blocked', 'running', 'in_progress'])

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function isThenable(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function'
}

function normalizeFsPath(raw) {
  const clean = nonEmpty(raw)
  if (!clean || clean.includes('\0')) return null
  return clean.replace(/[/\\]+$/, '') || '/'
}

function normalizeRelativeFile(raw) {
  const clean = nonEmpty(raw)
  if (!clean || clean.includes('\0')) return null
  let normalized = clean.replace(/\\/g, '/')
  while (normalized.startsWith('./')) normalized = normalized.slice(2)
  normalized = normalized.replace(/^\/+/, '')
  return normalized || null
}

function shortHash(value) {
  let hash = 2166136261
  const text = String(value ?? '')
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function isLocalActivePane(pane) {
  if (!isObject(pane)) return false
  const id = nonEmpty(pane.id ?? pane.paneId)
  if (!id) return false
  if (pane.isRemote === true || pane.remoteTarget) return false
  if (id.startsWith('m:')) return false
  const machine = nonEmpty(pane.machine)
  if (machine && machine !== 'local') return false
  if (pane.alive === false || pane.running === false) return false
  const status = nonEmpty(pane.status)?.toLowerCase() ?? ''
  if (status && INACTIVE_STATUSES.has(status)) return false
  return true
}

function paneCwdOf(pane) {
  return normalizeFsPath(pane?.foregroundCwd ?? pane?.cwd ?? pane?.workspacePath)
}

function paneAgentKindOf(pane) {
  if (typeof pane?.agent === 'string') return nonEmpty(pane.agent)
  if (isObject(pane?.agent)) {
    return nonEmpty(pane.agent.kind ?? pane.agent.display ?? pane.agent.name)
  }
  return nonEmpty(pane?.agentKind ?? pane?.displayAgent)
}

function paneLabelOf(pane, paneId) {
  return (
    nonEmpty(pane?.sessionTitle)
    ?? nonEmpty(pane?.label)
    ?? nonEmpty(pane?.title)
    ?? nonEmpty(pane?.agent?.name)
    ?? paneId
  )
}

function paneInlineDirtyFiles(pane) {
  const candidates = [
    pane?.changedFiles,
    pane?.dirtyFiles,
    pane?.git?.changedFiles,
    pane?.git?.dirtyFiles,
    pane?.gitMeta?.dirtyFiles,
    pane?.gitMeta?.changedFiles,
  ]
  for (const list of candidates) {
    if (Array.isArray(list)) return list
  }
  return null
}

function readSmallFileSync(fsMod, filePath) {
  try {
    const stat = fsMod.statSync(filePath)
    if (!stat.isFile()) return null
    const raw = fsMod.readFileSync(filePath, 'utf8')
    return raw.length > MAX_PTR_BYTES ? raw.slice(0, MAX_PTR_BYTES) : raw
  } catch {
    return null
  }
}

/**
 * Pure synchronous filesystem resolution of a local directory to its shared Git repository root
 * and worktree root. Handles both normal `.git` directories and linked worktree `.git` pointer
 * files (`gitdir:` + `commondir`). Never spawns subprocesses and never throws.
 */
export function resolveGitRepoSync(cwd, { fs = nodeFs } = {}) {
  const clean = normalizeFsPath(cwd)
  if (!clean || !path.isAbsolute(clean)) return null

  let realCwd
  try {
    realCwd = fs.realpathSync(clean)
    const st = fs.statSync(realCwd)
    if (!st.isDirectory()) return null
  } catch {
    return null
  }

  let dir = realCwd
  while (true) {
    const dotGit = path.join(dir, '.git')
    try {
      const st = fs.lstatSync(dotGit)
      if (st.isDirectory()) {
        const commonGitDir = fs.realpathSync(dotGit)
        const repoRoot = path.dirname(commonGitDir)
        return {
          repoKey: commonGitDir,
          repoRoot,
          repoName: path.basename(repoRoot) || repoRoot,
          worktreeRoot: dir,
          worktree: path.basename(dir) || dir,
          commonGitDir,
        }
      }
      if (st.isFile()) {
        const ptr = readSmallFileSync(fs, dotGit)
        const match = ptr ? /^gitdir:\s*(.+)$/m.exec(ptr) : null
        if (match && match[1].trim() !== '') {
          const resolvedGitDir = path.resolve(dir, match[1].trim())
          const gitDir = fs.realpathSync(resolvedGitDir)
          let commonGitDir = gitDir
          const commonRaw = readSmallFileSync(fs, path.join(gitDir, 'commondir'))
          if (commonRaw && commonRaw.trim() !== '') {
            try {
              commonGitDir = fs.realpathSync(path.resolve(gitDir, commonRaw.trim()))
            } catch {
              commonGitDir = gitDir
            }
          }
          const repoRoot = path.basename(commonGitDir) === '.git'
            ? path.dirname(commonGitDir)
            : commonGitDir
          return {
            repoKey: commonGitDir,
            repoRoot,
            repoName: path.basename(repoRoot) || repoRoot,
            worktreeRoot: dir,
            worktree: path.basename(dir) || dir,
            commonGitDir,
          }
        }
      }
    } catch {
      /* continue walking up parent directories */
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }

  return null
}

/**
 * Parse `git -c core.quotepath=false status --porcelain=v1` output into normalized relative paths.
 */
export function parsePorcelainDirtyFiles(stdout) {
  if (typeof stdout !== 'string' || stdout.trim() === '') return []
  const out = []
  const seen = new Set()
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (rawLine.length < 4) continue
    if (rawLine.startsWith('## ') || rawLine.startsWith('!! ')) continue
    let body = rawLine.slice(3).trim()
    if (!body) continue
    const renameIdx = body.indexOf(' -> ')
    if (renameIdx !== -1) {
      body = body.slice(renameIdx + 4).trim()
    }
    if (body.startsWith('"') && body.endsWith('"') && body.length >= 2) {
      body = body.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    }
    const rel = normalizeRelativeFile(body)
    if (rel && !seen.has(rel)) {
      seen.add(rel)
      out.push(rel)
    }
  }
  return out
}

/**
 * Probe modified / untracked files for a local Git worktree using `git status --porcelain=v1`
 * with `shell: false`, bounded output cap, and hard timeout. Never throws.
 */
export function probeGitDirtyFiles(cwd, { spawn = nodeSpawn, timeoutMs = DEFAULT_GIT_TIMEOUT_MS, signal = null } = {}) {
  const clean = normalizeFsPath(cwd)
  if (!clean || !path.isAbsolute(clean)) return Promise.resolve([])
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve([])
      return
    }
    let child
    try {
      child = spawn('git', ['-c', 'core.quotepath=false', 'status', '--porcelain=v1'], {
        cwd: clean,
        shell: false,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      resolve([])
      return
    }

    const chunks = []
    let bytes = 0
    let settled = false
    let killTimer = null

    const killChild = () => {
      try { child.kill('SIGTERM') } catch { /* ignore */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
      }, 400)
      killTimer.unref?.()
    }

    const finish = (files) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(killTimer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      resolve(files)
    }

    const onAbort = () => {
      killChild()
      finish([])
    }

    if (signal) signal.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      killChild()
      finish([])
    }, Math.max(200, Number(timeoutMs) || DEFAULT_GIT_TIMEOUT_MS))
    timer.unref?.()

    child.stdout?.on('data', (chunk) => {
      if (bytes >= MAX_GIT_OUTPUT_BYTES) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      const remaining = MAX_GIT_OUTPUT_BYTES - bytes
      chunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf)
      bytes += Math.min(buf.length, remaining)
    })
    child.stderr?.on('data', () => {})
    child.once('error', () => finish([]))
    child.once('close', (code) => {
      if (code !== 0) {
        finish([])
        return
      }
      const stdout = Buffer.concat(chunks).toString('utf8')
      finish(parsePorcelainDirtyFiles(stdout))
    })
  })
}

function defaultResolveRepoKey(pane, { fs = nodeFs } = {}) {
  const explicitRoot = normalizeFsPath(
    pane?.repoRoot
    ?? pane?.gitMeta?.repoRoot
    ?? pane?.git?.repoRoot,
  )
  const cwd = paneCwdOf(pane)
  if (explicitRoot) {
    const common = normalizeFsPath(pane?.gitMeta?.commonGitDir ?? pane?.commonGitDir)
    return {
      repoKey: common ?? explicitRoot,
      repoRoot: explicitRoot,
      repoName: path.basename(explicitRoot) || explicitRoot,
      worktreeRoot: normalizeFsPath(pane?.worktreeRoot) ?? cwd,
      worktree: nonEmpty(pane?.worktree ?? pane?.gitMeta?.worktree) ?? (cwd ? path.basename(cwd) : null),
    }
  }

  if (cwd) {
    const onDisk = resolveGitRepoSync(cwd, { fs })
    if (onDisk) return onDisk

    // Heuristic for synthetic paths like `/repo/.worktrees/<name>` when not on disk
    const wtMatch = /^(.+?)[/\\]\.worktrees[/\\]([^/\\]+)(?:[/\\].*)?$/.exec(cwd)
    if (wtMatch) {
      const parentRepo = normalizeFsPath(wtMatch[1])
      const wtName = wtMatch[2]
      const wtRoot = normalizeFsPath(path.join(parentRepo, '.worktrees', wtName))
      return {
        repoKey: parentRepo,
        repoRoot: parentRepo,
        repoName: path.basename(parentRepo) || parentRepo,
        worktreeRoot: wtRoot,
        worktree: wtName,
      }
    }
  }

  const projectKey = nonEmpty(pane?.gitMeta?.projectKey ?? pane?.projectKey)
  if (projectKey) {
    const fallbackRoot = cwd ?? projectKey
    return {
      repoKey: projectKey,
      repoRoot: fallbackRoot,
      repoName: nonEmpty(pane?.workspaceLabel) ?? (cwd ? path.basename(cwd) : projectKey),
      worktreeRoot: cwd,
      worktree: nonEmpty(pane?.worktree ?? pane?.gitMeta?.worktree) ?? (cwd ? path.basename(cwd) : null),
    }
  }

  return null
}

function normalizeRepoDescriptor(raw, pane) {
  if (typeof raw === 'string') {
    const clean = normalizeFsPath(raw)
    if (!clean) return null
    const repoRoot = path.basename(clean) === '.git' ? path.dirname(clean) : clean
    return {
      repoKey: clean,
      repoRoot,
      repoName: path.basename(repoRoot) || repoRoot,
      worktreeRoot: normalizeFsPath(pane?.worktreeRoot),
      worktree: nonEmpty(pane?.worktree ?? pane?.gitMeta?.worktree),
      branch: nonEmpty(pane?.branch ?? pane?.gitMeta?.branch),
    }
  }
  if (!isObject(raw)) return null
  const rawKey = normalizeFsPath(raw.repoKey ?? raw.commonGitDir ?? raw.repoRoot ?? raw.root)
  const rawRoot = normalizeFsPath(raw.repoRoot ?? raw.root ?? raw.repoKey ?? raw.commonGitDir)
  if (!rawKey && !rawRoot) return null
  const repoRoot = rawRoot && path.basename(rawRoot) === '.git'
    ? path.dirname(rawRoot)
    : (rawRoot ?? rawKey)
  return {
    repoKey: rawKey ?? repoRoot,
    repoRoot,
    repoName: nonEmpty(raw.repoName) ?? (path.basename(repoRoot) || repoRoot),
    worktreeRoot: normalizeFsPath(raw.worktreeRoot ?? pane?.worktreeRoot),
    worktree: nonEmpty(raw.worktree ?? pane?.worktree ?? pane?.gitMeta?.worktree),
    branch: nonEmpty(raw.branch ?? pane?.branch ?? pane?.gitMeta?.branch),
  }
}

function worktreeKeyFor(pane, repoInfo, paneId) {
  return (
    repoInfo.worktreeRoot
    ?? paneCwdOf(pane)
    ?? nonEmpty(repoInfo.worktree ?? pane?.worktree ?? pane?.gitMeta?.worktree)
    ?? nonEmpty(repoInfo.branch ?? pane?.branch ?? pane?.gitMeta?.branch)
    ?? paneId
  )
}

function normalizeDirtyFileList(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const rawPath = typeof item === 'string'
      ? item
      : (isObject(item) ? (item.path ?? item.file ?? item.relPath) : null)
    const rel = normalizeRelativeFile(rawPath)
    if (rel && !seen.has(rel)) {
      seen.add(rel)
      out.push(rel)
    }
  }
  return out
}

function normalizeScopePattern(raw) {
  const clean = nonEmpty(raw)
  if (!clean || clean.includes('\0')) return null
  let normalized = clean.replace(/\\/g, '/').replace(/\/+/g, '/')
  while (normalized.startsWith('./')) normalized = normalized.slice(2)
  normalized = normalized.replace(/^\/+/, '')
  if (!normalized) return null
  const isDir = normalized.endsWith('/')
  const trimmed = normalized.replace(/\/+$/, '')
  if (!trimmed) return null
  return { raw: clean, normalized: isDir ? `${trimmed}/` : trimmed, base: trimmed, isDir }
}

function hasGlobMeta(str) {
  return str.includes('*') || str.includes('?')
}

/**
 * Exact intersection of two single-segment glob patterns (`*` and `?`, no `/`) via memoized DP.
 * Returns true iff there exists at least one non-empty filename segment matched by both patterns.
 */
function segmentGlobIntersects(a, b) {
  if (a === b) return true
  if (a === '*' || b === '*') return true
  const m = a.length
  const n = b.length
  const memo = new Int8Array((m + 1) * (n + 1))

  const dp = (i, j) => {
    const idx = i * (n + 1) + j
    if (memo[idx] !== 0) return memo[idx] === 1
    let res = false
    if (i === m && j === n) {
      res = true
    } else if (i < m && a[i] === '*') {
      res = dp(i + 1, j) || (j < n && dp(i, j + 1))
    } else if (j < n && b[j] === '*') {
      res = dp(i, j + 1) || (i < m && dp(i + 1, j))
    } else if (i < m && j < n && (a[i] === '?' || b[j] === '?' || a[i] === b[j])) {
      res = dp(i + 1, j + 1)
    }
    memo[idx] = res ? 1 : -1
    return res
  }

  return dp(0, 0)
}

/**
 * Path-segment intersection of two glob segment arrays (`**` matches 0+ path segments).
 */
function pathSegmentsIntersect(segsA, segsB) {
  const m = segsA.length
  const n = segsB.length
  const memo = new Int8Array((m + 1) * (n + 1))

  const dp = (i, j) => {
    const idx = i * (n + 1) + j
    if (memo[idx] !== 0) return memo[idx] === 1
    let res = false
    if (i === m && j === n) {
      res = true
    } else if (i < m && segsA[i] === '**') {
      res = dp(i + 1, j) || (j < n && dp(i, j + 1))
    } else if (j < n && segsB[j] === '**') {
      res = dp(i, j + 1) || (i < m && dp(i + 1, j))
    } else if (i < m && j < n && segmentGlobIntersects(segsA[i], segsB[j])) {
      res = dp(i + 1, j + 1)
    }
    memo[idx] = res ? 1 : -1
    return res
  }

  return dp(0, 0)
}

/**
 * Pure write-scope overlap predicate supporting:
 *  - exact path match (`src/app.js` vs `./src/app.js`)
 *  - directory prefix overlap (`src/fleet/` vs `src/fleet/monitor.jsx`, `src/fleet` vs `src/fleet/monitor.jsx`)
 *  - single-segment `*` / `?` glob overlap (`src/fleet/*.jsx` vs `src/fleet/monitor.jsx`, `src/fleet/a*.js` vs `src/fleet/*b.js`)
 *  - multi-segment `**` glob overlap (`src/**` vs `src/fleet/monitor.jsx`)
 */
export function writeScopesOverlap(patternA, patternB) {
  const a = normalizeScopePattern(patternA)
  const b = normalizeScopePattern(patternB)
  if (!a || !b) return false

  if (a.base === b.base) return true

  // Literal directory prefix containment on segment boundary (`src/fleet` vs `src/fleet/monitor.jsx`).
  if (!hasGlobMeta(a.base) && b.base.startsWith(`${a.base}/`)) return true
  if (!hasGlobMeta(b.base) && a.base.startsWith(`${b.base}/`)) return true

  const segsA = a.base.split('/')
  const segsB = b.base.split('/')
  if (a.isDir && segsA.at(-1) !== '**') segsA.push('**')
  if (b.isDir && segsB.at(-1) !== '**') segsB.push('**')

  if (pathSegmentsIntersect(segsA, segsB)) return true

  // Also check if a literal-or-glob directory without trailing `/` matches a deeper prefix of the other pattern
  // when the shorter pattern ends with a literal directory segment (e.g. `src/fleet` vs `src/fleet/*.jsx`).
  if (!hasGlobMeta(a.base) && segsA.length < segsB.length) {
    if (pathSegmentsIntersect([...segsA, '**'], segsB)) return true
  }
  if (!hasGlobMeta(b.base) && segsB.length < segsA.length) {
    if (pathSegmentsIntersect(segsA, [...segsB, '**'])) return true
  }

  return false
}

function extractWriteScopes(item) {
  if (!isObject(item)) return []
  const rawList = Array.isArray(item.writeScopes)
    ? item.writeScopes
    : (typeof item.writeScopes === 'string'
      ? [item.writeScopes]
      : (Array.isArray(item.writeScope)
        ? item.writeScope
        : (typeof item.writeScope === 'string' ? [item.writeScope] : [])))
  const out = []
  const seen = new Set()
  for (const raw of rawList) {
    const str = typeof raw === 'string' ? raw : (isObject(raw) ? (raw.path ?? raw.glob ?? raw.pattern) : null)
    const norm = normalizeScopePattern(str)
    if (norm && !seen.has(norm.normalized)) {
      seen.add(norm.normalized)
      out.push(norm.normalized)
    }
  }
  return out
}

function normalizeScopeActor(item, idx) {
  if (!isObject(item)) return null
  if (item.alive === false || item.running === false) return null
  const status = nonEmpty(item.status)?.toLowerCase() ?? 'active'
  if (INACTIVE_SCOPE_STATUSES.has(status)) return null

  const writeScopes = extractWriteScopes(item)
  if (writeScopes.length === 0) return null

  const owner = nonEmpty(String(item.ownerId ?? item.owner ?? ''))
  const paneId = nonEmpty(item.paneId ?? (item.taskId ? null : item.id))
  const sessionId = nonEmpty(item.sessionId ?? item.agent?.session?.sessionId)
  const taskId = nonEmpty(item.taskId ?? (item.subject !== undefined ? item.id : null))
  const actorId = owner ?? paneId ?? sessionId ?? taskId ?? `actor-${idx}`
  const label = nonEmpty(item.subject)
    ?? nonEmpty(item.sessionTitle)
    ?? nonEmpty(item.label)
    ?? nonEmpty(item.title)
    ?? owner
    ?? paneId
    ?? actorId

  const teamId = nonEmpty(item.teamId)
  const repoRoot = normalizeFsPath(item.repoRoot ?? item.gitMeta?.repoRoot ?? item.git?.repoRoot)
  const repoName = nonEmpty(item.repoName) ?? (repoRoot ? (path.basename(repoRoot) || repoRoot) : null)
  const branch = nonEmpty(item.branch ?? item.gitMeta?.branch)
  const worktree = nonEmpty(item.worktree ?? item.gitMeta?.worktree)
  const agentKind = paneAgentKindOf(item)
  const runtime = nonEmpty(item.runtime)

  return {
    actorId,
    paneId: paneId ?? actorId,
    sessionId,
    taskId,
    owner,
    label,
    status,
    teamId,
    repoRoot,
    repoName,
    branch,
    worktree,
    agentKind,
    runtime,
    writeScopes,
  }
}

/**
 * Detect overlapping `writeScopes` across tasks and/or panes (`exact match`, `directory prefix`,
 * and `*` / `**` glob overlap). Returns normalized `source: 'write-scope'` conflict entries.
 */
export function detectWriteScopeConflicts(tasksOrPanes = [], options = {}) {
  const list = Array.isArray(tasksOrPanes) ? tasksOrPanes : []
  const includeSameActor = options?.includeSameActor === true
  const actors = []
  for (let i = 0; i < list.length; i += 1) {
    const norm = normalizeScopeActor(list[i], i)
    if (norm) actors.push(norm)
  }
  if (actors.length < 2) return []

  const bucketMap = new Map() // key -> { paths: Set, actorMap: Map, teamIds: Set, repoRoot, repoName }

  for (let i = 0; i < actors.length; i += 1) {
    const a = actors[i]
    for (let j = i + 1; j < actors.length; j += 1) {
      const b = actors[j]
      if (!includeSameActor && a.actorId === b.actorId) continue
      // Isolate distinct repositories unless both actors are explicitly in the same team.
      const sameTeam = Boolean(a.teamId && b.teamId && a.teamId === b.teamId)
      if (!sameTeam && a.repoRoot && b.repoRoot && a.repoRoot !== b.repoRoot) continue

      const overlappingScopes = []
      for (const sa of a.writeScopes) {
        for (const sb of b.writeScopes) {
          if (writeScopesOverlap(sa, sb)) {
            overlappingScopes.push(sa, sb)
          }
        }
      }
      if (overlappingScopes.length === 0) continue

      const uniquePaths = [...new Set(overlappingScopes)].sort()
      const sharedTeamId = sameTeam ? a.teamId : (a.teamId ?? b.teamId ?? null)
      const sharedRepoRoot = a.repoRoot && b.repoRoot && a.repoRoot === b.repoRoot
        ? a.repoRoot
        : (a.repoRoot ?? b.repoRoot ?? null)
      const sharedRepoName = sharedRepoRoot ? (path.basename(sharedRepoRoot) || sharedRepoRoot) : (a.repoName ?? b.repoName ?? null)

      const bucketKey = `${sharedTeamId ?? ''}\0${sharedRepoRoot ?? ''}\0${uniquePaths.join('|')}`
      let bucket = bucketMap.get(bucketKey)
      if (!bucket) {
        bucket = {
          paths: new Set(),
          actorMap: new Map(),
          teamId: sharedTeamId,
          repoRoot: sharedRepoRoot,
          repoName: sharedRepoName,
        }
        bucketMap.set(bucketKey, bucket)
      }
      for (const p of uniquePaths) bucket.paths.add(p)
      if (!bucket.actorMap.has(a.actorId)) bucket.actorMap.set(a.actorId, a)
      if (!bucket.actorMap.has(b.actorId)) bucket.actorMap.set(b.actorId, b)
    }
  }

  const conflicts = []
  for (const bucket of bucketMap.values()) {
    if (bucket.actorMap.size < 2) continue
    const sortedActors = [...bucket.actorMap.values()].sort((x, y) => {
      const xa = ACTIVE_WRITER_STATUSES.has(x.status) ? 0 : 1
      const ya = ACTIVE_WRITER_STATUSES.has(y.status) ? 0 : 1
      if (xa !== ya) return xa - ya
      return x.actorId.localeCompare(y.actorId)
    })
    const activeWriters = sortedActors.filter((x) => ACTIVE_WRITER_STATUSES.has(x.status)).length
    const severity = (activeWriters >= 2 || sortedActors.length >= 3) ? 'high' : 'medium'
    const paths = [...bucket.paths].sort()
    // Prefer the most specific concrete path (longest non-wildcard or longest path) as primary display `file`.
    const primaryFile = [...paths].sort((x, y) => {
      const xWild = hasGlobMeta(x) || x.endsWith('/') ? 1 : 0
      const yWild = hasGlobMeta(y) || y.endsWith('/') ? 1 : 0
      if (xWild !== yWild) return xWild - yWild
      if (y.length !== x.length) return y.length - x.length
      return x.localeCompare(y)
    })[0]

    const actorSummaries = sortedActors.map((x) => ({
      id: x.actorId,
      actorId: x.actorId,
      paneId: x.paneId,
      sessionId: x.sessionId,
      taskId: x.taskId,
      label: x.label,
      status: x.status,
      agentKind: x.agentKind,
      runtime: x.runtime,
      branch: x.branch,
      worktree: x.worktree,
      writeScopes: x.writeScopes,
    }))

    const paneSummaries = sortedActors.map((x) => ({
      paneId: x.paneId,
      label: x.label,
      branch: x.branch,
      worktree: x.worktree,
      status: x.status,
      agentKind: x.agentKind,
    }))

    conflicts.push({
      id: `conflict:scope:${shortHash(`${bucket.teamId ?? ''}:${paths.join('|')}:${sortedActors.map((x) => x.actorId).join(',')}`)}`,
      source: 'write-scope',
      severity,
      file: primaryFile,
      paths,
      actors: actorSummaries,
      panes: paneSummaries,
      teamId: bucket.teamId,
      repoRoot: bucket.repoRoot,
      repoName: bucket.repoName ?? 'workspace',
      detail: `Overlapping writeScopes: ${paths.join(' <-> ')}`,
    })
  }

  conflicts.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1
    if (a.actors.length !== b.actors.length) return b.actors.length - a.actors.length
    return a.file.localeCompare(b.file)
  })

  return conflicts
}

function aggregateConflicts(entries, writeScopeConflicts = []) {
  const checkedWorktreesSet = new Set()
  const fileMap = new Map() // `${repoKey}\0${file}` -> { repoKey, repoRoot, repoName, file, worktreeKeys: Set, paneMap: Map, teamIds: Set }

  for (const entry of entries) {
    if (!entry) continue
    const { paneId, pane, repoInfo, worktreeKey, dirtyFiles } = entry
    checkedWorktreesSet.add(`${repoInfo.repoKey}\0${worktreeKey}`)

    if (dirtyFiles.length === 0) continue

    const paneSummary = {
      paneId,
      label: paneLabelOf(pane, paneId),
      branch: nonEmpty(repoInfo.branch ?? pane?.branch ?? pane?.gitMeta?.branch) ?? null,
      worktree: nonEmpty(repoInfo.worktree ?? pane?.worktree ?? pane?.gitMeta?.worktree)
        ?? (worktreeKey.includes('/') ? path.basename(worktreeKey) : worktreeKey),
      status: nonEmpty(pane?.status) ?? 'unknown',
      agentKind: paneAgentKindOf(pane),
    }

    const actorSummary = {
      id: paneId,
      actorId: paneId,
      paneId,
      sessionId: nonEmpty(pane?.sessionId ?? pane?.agent?.session?.sessionId) ?? null,
      taskId: null,
      label: paneSummary.label,
      status: paneSummary.status,
      agentKind: paneSummary.agentKind,
      runtime: nonEmpty(pane?.runtime) ?? null,
      branch: paneSummary.branch,
      worktree: paneSummary.worktree,
      writeScopes: extractWriteScopes(pane),
    }

    const paneTeamId = nonEmpty(pane?.teamId)

    for (const file of dirtyFiles) {
      const key = `${repoInfo.repoKey}\0${file}`
      let bucket = fileMap.get(key)
      if (!bucket) {
        bucket = {
          repoKey: repoInfo.repoKey,
          repoRoot: repoInfo.repoRoot,
          repoName: repoInfo.repoName,
          file,
          worktreeKeys: new Set(),
          paneMap: new Map(),
          actorMap: new Map(),
          teamIds: new Set(),
        }
        fileMap.set(key, bucket)
      }
      bucket.worktreeKeys.add(worktreeKey)
      if (!bucket.paneMap.has(paneId)) {
        bucket.paneMap.set(paneId, paneSummary)
        bucket.actorMap.set(paneId, actorSummary)
      }
      if (paneTeamId) bucket.teamIds.add(paneTeamId)
    }
  }

  const gitConflicts = []
  for (const bucket of fileMap.values()) {
    if (bucket.worktreeKeys.size < 2 || bucket.paneMap.size < 2) continue
    const panes = [...bucket.paneMap.values()].sort((a, b) => {
      const aActive = ACTIVE_WRITER_STATUSES.has(a.status) ? 0 : 1
      const bActive = ACTIVE_WRITER_STATUSES.has(b.status) ? 0 : 1
      if (aActive !== bActive) return aActive - bActive
      return a.paneId.localeCompare(b.paneId)
    })
    const actors = panes.map((p) => bucket.actorMap.get(p.paneId))
    const activeWriters = panes.filter((p) => ACTIVE_WRITER_STATUSES.has(p.status)).length
    const severity = (activeWriters >= 2 || panes.length >= 3) ? 'high' : 'medium'
    const teamId = bucket.teamIds.size === 1 ? [...bucket.teamIds][0] : null
    gitConflicts.push({
      id: `conflict:${shortHash(bucket.repoRoot)}:${bucket.file}`,
      source: 'git-dirty',
      repoRoot: bucket.repoRoot,
      repoName: bucket.repoName,
      file: bucket.file,
      paths: [bucket.file],
      severity,
      panes,
      actors,
      teamId,
    })
  }

  const conflicts = [...gitConflicts, ...(Array.isArray(writeScopeConflicts) ? writeScopeConflicts : [])]
  conflicts.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1
    const aCount = a.actors?.length ?? a.panes?.length ?? 0
    const bCount = b.actors?.length ?? b.panes?.length ?? 0
    if (aCount !== bCount) return bCount - aCount
    const repoCmp = String(a.repoName ?? '').localeCompare(String(b.repoName ?? ''))
    if (repoCmp !== 0) return repoCmp
    const fileCmp = String(a.file ?? '').localeCompare(String(b.file ?? ''))
    if (fileCmp !== 0) return fileCmp
    return String(a.source ?? '').localeCompare(String(b.source ?? ''))
  })

  return {
    ok: true,
    checkedWorktrees: checkedWorktreesSet.size,
    conflictCount: conflicts.length,
    gitConflictCount: gitConflicts.length,
    writeScopeConflictCount: Array.isArray(writeScopeConflicts) ? writeScopeConflicts.length : 0,
    conflicts,
  }
}

/**
 * Pure (and async-capable) unified cross-worktree Git dirty-file + write-scope conflict detector.
 * Returns a plain result synchronously when `resolveRepoKey` and `getDirtyFiles` are synchronous
 * (compatible with both `const res = detectWorktreeConflicts(...)` and `await detectWorktreeConflicts(...)`),
 * and returns a Promise when any resolver is asynchronous.
 *
 * @param {object[]} panes
 * @param {object} [options]
 * @param {object[]} [options.tasks] optional team tasks carrying `writeScopes` to fuse with panes
 * @param {(pane: object) => (string | object | null | Promise<string | object | null>)} [options.resolveRepoKey]
 * @param {(pane: object, repoInfo: object) => (string[] | Promise<string[]>)} [options.getDirtyFiles]
 * @param {typeof nodeSpawn} [options.spawn]
 * @param {typeof nodeFs} [options.fs]
 * @param {number} [options.timeoutMs]
 * @param {AbortSignal | null} [options.signal]
 */
export function detectWorktreeConflicts(panes = [], options = {}) {
  const rawPanes = Array.isArray(panes) ? panes : []
  const list = rawPanes.filter(isLocalActivePane)
  const extraTasks = Array.isArray(options?.tasks) ? options.tasks : []
  const writeScopeConflicts = detectWriteScopeConflicts([...list, ...extraTasks], options)

  const customResolveRepoKey = typeof options?.resolveRepoKey === 'function' ? options.resolveRepoKey : null
  const customGetDirtyFiles = typeof options?.getDirtyFiles === 'function' ? options.getDirtyFiles : null
  const fsMod = options?.fs ?? nodeFs
  const spawnFn = options?.spawn ?? nodeSpawn
  const timeoutMs = options?.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS
  const signal = options?.signal ?? null

  if (list.length === 0) {
    return aggregateConflicts([], writeScopeConflicts)
  }

  // Dedupe default git probes per worktree directory within a single scan
  const defaultDirtyProbeCache = new Map()

  const resolvePane = (pane) => {
    const paneId = nonEmpty(pane.id ?? pane.paneId)
    const rawRepo = customResolveRepoKey
      ? customResolveRepoKey(pane)
      : defaultResolveRepoKey(pane, { fs: fsMod })

    const afterRepo = (resolvedRaw) => {
      const repoInfo = normalizeRepoDescriptor(resolvedRaw, pane)
      if (!repoInfo) return null
      const worktreeKey = worktreeKeyFor(pane, repoInfo, paneId)

      let rawDirty
      if (customGetDirtyFiles) {
        rawDirty = customGetDirtyFiles(pane, repoInfo)
      } else {
        const inline = paneInlineDirtyFiles(pane)
        if (inline !== null) {
          rawDirty = inline
        } else {
          const probeDir = repoInfo.worktreeRoot ?? paneCwdOf(pane)
          if (probeDir && path.isAbsolute(probeDir)) {
            if (!defaultDirtyProbeCache.has(probeDir)) {
              defaultDirtyProbeCache.set(
                probeDir,
                probeGitDirtyFiles(probeDir, { spawn: spawnFn, timeoutMs, signal }),
              )
            }
            rawDirty = defaultDirtyProbeCache.get(probeDir)
          } else {
            rawDirty = []
          }
        }
      }

      if (isThenable(rawDirty)) {
        return rawDirty.then((files) => ({
          paneId,
          pane,
          repoInfo,
          worktreeKey,
          dirtyFiles: normalizeDirtyFileList(files),
        }))
      }
      return {
        paneId,
        pane,
        repoInfo,
        worktreeKey,
        dirtyFiles: normalizeDirtyFileList(rawDirty),
      }
    }

    return isThenable(rawRepo) ? rawRepo.then(afterRepo) : afterRepo(rawRepo)
  }

  const results = list.map(resolvePane)
  if (results.some(isThenable)) {
    return Promise.all(results).then((resolvedEntries) => aggregateConflicts(resolvedEntries, writeScopeConflicts))
  }
  return aggregateConflicts(results, writeScopeConflicts)
}
