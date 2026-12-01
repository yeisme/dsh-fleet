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
const ACTIVE_WRITER_STATUSES = new Set(['working', 'blocked'])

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

function aggregateConflicts(entries) {
  const checkedWorktreesSet = new Set()
  const fileMap = new Map() // `${repoKey}\0${file}` -> { repoKey, repoRoot, repoName, file, worktreeKeys: Set, paneMap: Map }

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
        }
        fileMap.set(key, bucket)
      }
      bucket.worktreeKeys.add(worktreeKey)
      if (!bucket.paneMap.has(paneId)) {
        bucket.paneMap.set(paneId, paneSummary)
      }
    }
  }

  const conflicts = []
  for (const bucket of fileMap.values()) {
    if (bucket.worktreeKeys.size < 2 || bucket.paneMap.size < 2) continue
    const panes = [...bucket.paneMap.values()].sort((a, b) => {
      const aActive = ACTIVE_WRITER_STATUSES.has(a.status) ? 0 : 1
      const bActive = ACTIVE_WRITER_STATUSES.has(b.status) ? 0 : 1
      if (aActive !== bActive) return aActive - bActive
      return a.paneId.localeCompare(b.paneId)
    })
    const activeWriters = panes.filter((p) => ACTIVE_WRITER_STATUSES.has(p.status)).length
    const severity = (activeWriters >= 2 || panes.length >= 3) ? 'high' : 'medium'
    conflicts.push({
      id: `conflict:${shortHash(bucket.repoRoot)}:${bucket.file}`,
      repoRoot: bucket.repoRoot,
      repoName: bucket.repoName,
      file: bucket.file,
      severity,
      panes,
    })
  }

  conflicts.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1
    if (a.panes.length !== b.panes.length) return b.panes.length - a.panes.length
    const repoCmp = a.repoName.localeCompare(b.repoName)
    if (repoCmp !== 0) return repoCmp
    return a.file.localeCompare(b.file)
  })

  return {
    ok: true,
    checkedWorktrees: checkedWorktreesSet.size,
    conflictCount: conflicts.length,
    conflicts,
  }
}

/**
 * Pure (and async-capable) cross-worktree same-file conflict detector.
 * Returns a plain result synchronously when `resolveRepoKey` and `getDirtyFiles` are synchronous
 * (compatible with both `const res = detectWorktreeConflicts(...)` and `await detectWorktreeConflicts(...)`),
 * and returns a Promise when any resolver is asynchronous.
 *
 * @param {object[]} panes
 * @param {object} [options]
 * @param {(pane: object) => (string | object | null | Promise<string | object | null>)} [options.resolveRepoKey]
 * @param {(pane: object, repoInfo: object) => (string[] | Promise<string[]>)} [options.getDirtyFiles]
 * @param {typeof nodeSpawn} [options.spawn]
 * @param {typeof nodeFs} [options.fs]
 * @param {number} [options.timeoutMs]
 * @param {AbortSignal | null} [options.signal]
 */
export function detectWorktreeConflicts(panes = [], options = {}) {
  const list = Array.isArray(panes) ? panes.filter(isLocalActivePane) : []
  const customResolveRepoKey = typeof options?.resolveRepoKey === 'function' ? options.resolveRepoKey : null
  const customGetDirtyFiles = typeof options?.getDirtyFiles === 'function' ? options.getDirtyFiles : null
  const fsMod = options?.fs ?? nodeFs
  const spawnFn = options?.spawn ?? nodeSpawn
  const timeoutMs = options?.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS
  const signal = options?.signal ?? null

  if (list.length === 0) {
    return {
      ok: true,
      checkedWorktrees: 0,
      conflictCount: 0,
      conflicts: [],
    }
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
    return Promise.all(results).then((resolvedEntries) => aggregateConflicts(resolvedEntries))
  }
  return aggregateConflicts(results)
}
