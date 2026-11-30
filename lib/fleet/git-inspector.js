/**
 * Git workspace inspector for Fleet v2/v6 (GitLens-grade backend).
 * Uses `node:child_process` with `shell: false`, enforces hard timeouts, byte caps,
 * strict ref/SHA allowlisting, and realpath confinement inside the repo root.
 * Read operations never throw on non-git or missing directories.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { GIT_BRANCH_RE, GIT_COMMIT_RE, GIT_WORKSTATION_ACTION_SET } from '../../shared/contracts/git-workstation.js'

const DEFAULT_TIMEOUT_MS = 5000
const DEFAULT_MAX_DIFF_BYTES = 128 * 1024
const DEFAULT_MAX_META_BYTES = 512 * 1024
const DEFAULT_MAX_CONTEXT_FILE_BYTES = 4 * 1024 * 1024
const MAX_CONTEXT_LINES = 200
const MAX_STDERR_BYTES = 8 * 1024
const MAX_HISTORY_LIMIT = 100
const DEFAULT_HISTORY_LIMIT = 20

const NAMED_BASES = new Set(['working', 'staged', 'head1', 'main'])
const SAFE_SHA_RE = /^[0-9a-fA-F]{4,40}$/
const ALLOWED_ACTIONS = new Set(['stage', 'unstage', 'discard', 'stage-all', 'unstage-all'])
const MAIN_REF_CANDIDATES = ['main', 'master', 'origin/main', 'origin/master']

function emptyResult() {
  return {
    ok: true,
    isGit: false,
    branch: null,
    ahead: 0,
    behind: 0,
    clean: true,
    files: [],
    diff: '',
    truncated: false,
  }
}

export function validateGitBase(base) {
  if (base === undefined || base === null || base === '') {
    return { ok: true, base: 'working', kind: 'named' }
  }
  if (typeof base !== 'string') {
    return { ok: false, error: 'invalid-base' }
  }
  const trimmed = base.trim()
  if (trimmed === '' || trimmed.startsWith('-') || /[\s\0]/.test(trimmed)) {
    return { ok: false, error: 'invalid-base' }
  }
  if (NAMED_BASES.has(trimmed)) {
    return { ok: true, base: trimmed, kind: 'named' }
  }
  if (SAFE_SHA_RE.test(trimmed)) {
    return { ok: true, base: trimmed, kind: 'sha' }
  }
  return { ok: false, error: 'invalid-base' }
}

function isInsideDir(root, candidate) {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  return candidate.startsWith(prefix)
}

function runGit(spawnFn, args, { cwd, timeoutMs, maxBytes, input = null }) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawnFn('git', args, { cwd, shell: false, stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    } catch {
      resolve({ ok: false, code: -1, stdout: '', stderr: '', truncated: false })
      return
    }

    const chunks = []
    const errChunks = []
    let bytes = 0
    let errBytes = 0
    let truncated = false
    let settled = false
    let killTimer = null

    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      clearTimeout(killTimer)
      resolve(result)
    }

    const timeoutTimer = setTimeout(() => {
      try { child.kill('SIGTERM') } catch { /* already exited */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* already exited */ }
      }, 1000)
      killTimer.unref?.()
      finish({
        ok: false,
        code: -1,
        stdout: Buffer.concat(chunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        truncated,
      })
    }, timeoutMs)
    timeoutTimer.unref?.()

    if (input !== null && child.stdin) {
      child.stdin.end(typeof input === 'string' || Buffer.isBuffer(input) ? input : String(input))
    }

    child.stdout?.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      if (bytes >= maxBytes) {
        truncated = true
        return
      }
      const remaining = maxBytes - bytes
      if (buf.length > remaining) {
        chunks.push(buf.subarray(0, remaining))
        bytes += remaining
        truncated = true
      } else {
        chunks.push(buf)
        bytes += buf.length
      }
    })

    // Drain stderr (bounded) so the child never blocks on a full pipe.
    child.stderr?.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      if (errBytes >= MAX_STDERR_BYTES) return
      const remaining = MAX_STDERR_BYTES - errBytes
      errChunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf)
      errBytes += Math.min(buf.length, remaining)
    })

    child.once('error', () => {
      finish({ ok: false, code: -1, stdout: '', stderr: '', truncated: false })
    })

    child.once('close', (code) => {
      finish({
        ok: code === 0,
        code: typeof code === 'number' ? code : -1,
        stdout: Buffer.concat(chunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        truncated,
      })
    })
  })
}

async function resolveRepoRoot(spawnFn, cwd, timeoutMs) {
  if (typeof cwd !== 'string' || cwd.trim() === '' || cwd.includes('\0')) {
    return null
  }
  const topRes = await runGit(spawnFn, ['rev-parse', '--show-toplevel'], {
    cwd,
    timeoutMs,
    maxBytes: 4096,
  })
  if (!topRes.ok) return null
  const rawTop = topRes.stdout.trim()
  if (rawTop === '') return null
  try {
    return await fsPromises.realpath(rawTop)
  } catch {
    return null
  }
}

async function resolveConfinedPath(repoRealRoot, relPath, { allowMissing = false } = {}) {
  if (typeof relPath !== 'string') return { ok: false, error: 'invalid-path' }
  const cleaned = relPath.trim()
  if (cleaned === '' || cleaned.includes('\0') || path.isAbsolute(cleaned) || /^[A-Za-z]:[\\/]/.test(cleaned)) {
    return { ok: false, error: 'invalid-path' }
  }

  const candidate = path.resolve(repoRealRoot, cleaned)
  if (!isInsideDir(repoRealRoot, candidate)) {
    return { ok: false, error: 'path-outside-repo' }
  }

  try {
    const realCandidate = await fsPromises.realpath(candidate)
    if (!isInsideDir(repoRealRoot, realCandidate)) {
      return { ok: false, error: 'path-outside-repo' }
    }
    const stat = await fsPromises.stat(realCandidate)
    if (stat.isDirectory()) {
      return { ok: false, error: 'path-is-directory' }
    }
    const repoRelPath = path.relative(repoRealRoot, realCandidate).split(path.sep).join('/')
    if (repoRelPath === '' || repoRelPath.startsWith('..')) {
      return { ok: false, error: 'path-outside-repo' }
    }
    return { ok: true, absPath: realCandidate, repoRelPath }
  } catch (error) {
    if (!allowMissing || error?.code !== 'ENOENT') {
      return { ok: false, error: error?.code === 'ENOENT' ? 'file-not-found' : 'invalid-path' }
    }
    // Walk up to nearest existing ancestor and ensure it stays inside repoRealRoot.
    let probe = path.dirname(candidate)
    while (probe !== repoRealRoot && isInsideDir(repoRealRoot, probe)) {
      try {
        const realAncestor = await fsPromises.realpath(probe)
        if (realAncestor !== repoRealRoot && !isInsideDir(repoRealRoot, realAncestor)) {
          return { ok: false, error: 'path-outside-repo' }
        }
        break
      } catch (ancErr) {
        if (ancErr?.code !== 'ENOENT') return { ok: false, error: 'path-outside-repo' }
        const parent = path.dirname(probe)
        if (parent === probe) return { ok: false, error: 'path-outside-repo' }
        probe = parent
      }
    }
    const repoRelPath = path.relative(repoRealRoot, candidate).split(path.sep).join('/')
    if (repoRelPath === '' || repoRelPath.startsWith('..')) {
      return { ok: false, error: 'path-outside-repo' }
    }
    return { ok: true, absPath: candidate, repoRelPath }
  }
}

function parseStatus(stdout) {
  let ahead = 0
  let behind = 0
  const files = []

  for (const rawLine of stdout.split(/\r?\n/)) {
    if (rawLine === '') continue
    if (rawLine.startsWith('## ')) {
      const aheadMatch = /\bahead (\d+)\b/.exec(rawLine)
      const behindMatch = /\bbehind (\d+)\b/.exec(rawLine)
      if (aheadMatch) ahead = Number(aheadMatch[1])
      if (behindMatch) behind = Number(behindMatch[1])
      continue
    }
    if (rawLine.length < 4) continue
    const x = rawLine[0]
    const y = rawLine[1]
    const rawPath = rawLine.slice(3).trim()
    const renameIdx = rawPath.indexOf(' -> ')
    const filePath = renameIdx !== -1 ? rawPath.slice(renameIdx + 4) : rawPath
    const untracked = x === '?' && y === '?'
    files.push({
      path: filePath,
      status: `${x}${y}`.trim() || 'M',
      staged: !untracked && x !== ' ',
      unstaged: !untracked && y !== ' ',
      untracked,
      added: 0,
      deleted: 0,
    })
  }

  return { ahead, behind, files }
}

function parseNumstat(stdout) {
  const stats = new Map()
  for (const line of stdout.split(/\r?\n/)) {
    if (line === '') continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const [rawAdded, rawDeleted, ...rest] = parts
    const filePath = rest.join('\t')
    const added = rawAdded === '-' ? 0 : (Number.parseInt(rawAdded, 10) || 0)
    const deleted = rawDeleted === '-' ? 0 : (Number.parseInt(rawDeleted, 10) || 0)
    stats.set(filePath, { added, deleted })
  }
  return stats
}

function parseNameStatus(stdout) {
  const statuses = new Map()
  for (const line of stdout.split(/\r?\n/)) {
    if (line === '') continue
    const parts = line.split('\t')
    if (parts.length < 2) continue
    const rawCode = parts[0].trim()
    const code = rawCode.charAt(0) || 'M'
    const filePath = parts.length >= 3 ? parts[2] : parts[1]
    if (filePath) statuses.set(filePath, code)
  }
  return statuses
}

async function resolveMainRef(spawnFn, cwd, timeoutMs) {
  for (const candidate of MAIN_REF_CANDIDATES) {
    const verified = await runGit(spawnFn, ['rev-parse', '--verify', '--quiet', candidate], {
      cwd,
      timeoutMs,
      maxBytes: 1024,
    })
    if (verified.ok && verified.stdout.trim() !== '') {
      const mb = await runGit(spawnFn, ['merge-base', candidate, 'HEAD'], {
        cwd,
        timeoutMs,
        maxBytes: 1024,
      })
      if (mb.ok && SAFE_SHA_RE.test(mb.stdout.trim())) {
        return mb.stdout.trim()
      }
      return candidate
    }
  }
  return null
}

/**
 * Inspect git status, branch, ahead/behind, per-file numstat, and diff for `cwd`.
 * Supports multi-base diff (`working`, `staged`, `head1`, `main`, or safe commit SHA)
 * and `ignoreWhitespace` (`-w`). Never throws on non-git directories.
 */
export async function inspectGit(cwd, {
  spawn = nodeSpawn,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxDiffBytes = DEFAULT_MAX_DIFF_BYTES,
  base = 'working',
  ignoreWhitespace = false,
} = {}) {
  if (typeof cwd !== 'string' || cwd.trim() === '') return emptyResult()

  const baseCheck = validateGitBase(base)
  if (!baseCheck.ok) {
    return {
      ...emptyResult(),
      ok: false,
      error: baseCheck.error,
    }
  }
  const activeBase = baseCheck.base
  const useIgnoreWs = ignoreWhitespace === true

  const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const safeMaxDiff = Number.isFinite(maxDiffBytes) && maxDiffBytes >= 0 ? Math.floor(maxDiffBytes) : DEFAULT_MAX_DIFF_BYTES

  const probe = await runGit(spawn, ['rev-parse', '--is-inside-work-tree'], {
    cwd,
    timeoutMs: safeTimeout,
    maxBytes: 1024,
  })
  if (!probe.ok || probe.stdout.trim() !== 'true') {
    return emptyResult()
  }

  const wArgs = useIgnoreWs ? ['-w'] : []
  let numstatArgs = ['diff', ...wArgs, '--numstat']
  let diffArgs = ['diff', ...wArgs]
  let nameStatusArgs = null
  let baseRefMissing = false

  if (activeBase === 'staged') {
    numstatArgs = ['diff', '--cached', ...wArgs, '--numstat']
    diffArgs = ['diff', '--cached', ...wArgs]
    nameStatusArgs = ['diff', '--cached', ...wArgs, '--name-status']
  } else if (activeBase === 'head1') {
    numstatArgs = ['diff', ...wArgs, '--numstat', 'HEAD~1']
    diffArgs = ['diff', ...wArgs, 'HEAD~1']
    nameStatusArgs = ['diff', ...wArgs, '--name-status', 'HEAD~1']
  } else if (activeBase === 'main') {
    const mainRef = await resolveMainRef(spawn, cwd, safeTimeout)
    if (mainRef === null) {
      baseRefMissing = true
    } else {
      numstatArgs = ['diff', ...wArgs, '--numstat', mainRef]
      diffArgs = ['diff', ...wArgs, mainRef]
      nameStatusArgs = ['diff', ...wArgs, '--name-status', mainRef]
    }
  } else if (baseCheck.kind === 'sha') {
    numstatArgs = ['diff', ...wArgs, '--numstat', activeBase]
    diffArgs = ['diff', ...wArgs, activeBase]
    nameStatusArgs = ['diff', ...wArgs, '--name-status', activeBase]
  }

  const tasks = [
    runGit(spawn, ['branch', '--show-current'], { cwd, timeoutMs: safeTimeout, maxBytes: 4096 }),
    runGit(spawn, ['status', '--porcelain=v1', '-b'], { cwd, timeoutMs: safeTimeout, maxBytes: DEFAULT_MAX_META_BYTES }),
    baseRefMissing
      ? Promise.resolve({ ok: false, stdout: '', truncated: false })
      : runGit(spawn, numstatArgs, { cwd, timeoutMs: safeTimeout, maxBytes: DEFAULT_MAX_META_BYTES }),
    baseRefMissing
      ? Promise.resolve({ ok: false, stdout: '', truncated: false })
      : runGit(spawn, diffArgs, { cwd, timeoutMs: safeTimeout, maxBytes: safeMaxDiff }),
    !baseRefMissing && nameStatusArgs
      ? runGit(spawn, nameStatusArgs, { cwd, timeoutMs: safeTimeout, maxBytes: DEFAULT_MAX_META_BYTES })
      : Promise.resolve({ ok: false, stdout: '', truncated: false }),
  ]

  const [branchRes, statusRes, numstatRes, diffRes, nameStatusRes] = await Promise.all(tasks)

  const branchName = branchRes.ok ? branchRes.stdout.trim() : ''
  const branch = branchName !== '' ? branchName : null
  const parsedStatus = statusRes.ok ? parseStatus(statusRes.stdout) : { ahead: 0, behind: 0, files: [] }
  const { ahead, behind } = parsedStatus
  const numstat = numstatRes.ok ? parseNumstat(numstatRes.stdout) : new Map()
  const nameStatus = nameStatusRes.ok ? parseNameStatus(nameStatusRes.stdout) : new Map()

  let files
  if (activeBase === 'working') {
    files = parsedStatus.files
    const byPath = new Map(files.map((entry) => [entry.path, entry]))
    for (const [filePath, counts] of numstat) {
      const existing = byPath.get(filePath)
      if (existing) {
        existing.added = counts.added
        existing.deleted = counts.deleted
      } else {
        const added = {
          path: filePath,
          status: 'M',
          staged: false,
          unstaged: true,
          untracked: false,
          added: counts.added,
          deleted: counts.deleted,
        }
        files.push(added)
        byPath.set(filePath, added)
      }
    }
  } else {
    const statusByPath = new Map(parsedStatus.files.map((entry) => [entry.path, entry]))
    files = []
    const allPaths = new Set([...nameStatus.keys(), ...numstat.keys()])
    for (const filePath of allPaths) {
      const counts = numstat.get(filePath) ?? { added: 0, deleted: 0 }
      const st = statusByPath.get(filePath)
      files.push({
        path: filePath,
        status: nameStatus.get(filePath) ?? st?.status ?? 'M',
        staged: activeBase === 'staged' ? true : Boolean(st?.staged),
        unstaged: activeBase === 'staged' ? false : Boolean(st?.unstaged),
        untracked: false,
        added: counts.added,
        deleted: counts.deleted,
      })
    }
  }

  return {
    ok: true,
    isGit: true,
    branch,
    ahead,
    behind,
    clean: files.length === 0,
    files,
    diff: diffRes.ok ? diffRes.stdout : '',
    truncated: diffRes.ok ? diffRes.truncated : false,
    base: activeBase,
    ignoreWhitespace: useIgnoreWs,
  }
}

function parseBlamePorcelain(stdout) {
  const lines = []
  const commitMeta = new Map()
  let currentSha = null
  let currentLine = 0

  for (const rawLine of stdout.split(/\r?\n/)) {
    if (rawLine === '') continue
    if (rawLine.startsWith('\t')) {
      if (currentSha !== null && currentLine > 0) {
        const meta = commitMeta.get(currentSha) ?? { author: '', timeMs: 0, summary: '' }
        lines.push({
          line: currentLine,
          sha: currentSha,
          shortSha: currentSha.slice(0, 7),
          author: meta.author,
          timeMs: meta.timeMs,
          summary: meta.summary,
        })
      }
      currentSha = null
      currentLine = 0
      continue
    }

    const headerMatch = /^([0-9a-fA-F]{40})\s+\d+\s+(\d+)(?:\s+\d+)?$/.exec(rawLine)
    if (headerMatch) {
      currentSha = headerMatch[1]
      currentLine = Number.parseInt(headerMatch[2], 10)
      if (!commitMeta.has(currentSha)) {
        commitMeta.set(currentSha, { author: '', timeMs: 0, summary: '' })
      }
      continue
    }

    if (currentSha !== null) {
      const meta = commitMeta.get(currentSha)
      if (rawLine.startsWith('author ')) {
        meta.author = rawLine.slice('author '.length)
      } else if (rawLine.startsWith('author-time ')) {
        const sec = Number.parseInt(rawLine.slice('author-time '.length), 10)
        if (Number.isFinite(sec)) meta.timeMs = sec * 1000
      } else if (rawLine.startsWith('summary ')) {
        meta.summary = rawLine.slice('summary '.length)
      }
    }
  }

  return lines
}

/**
 * Run `git blame --porcelain -- <relPath>` with strict repo-root realpath confinement.
 */
export async function inspectBlame(cwd, relPath, {
  spawn = nodeSpawn,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBytes = DEFAULT_MAX_META_BYTES,
} = {}) {
  const fileLabel = typeof relPath === 'string' ? relPath : ''
  const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const safeMaxBytes = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : DEFAULT_MAX_META_BYTES

  const repoRoot = await resolveRepoRoot(spawn, cwd, safeTimeout)
  if (repoRoot === null) {
    return { ok: false, file: fileLabel, lines: [], error: 'not-a-git-repo' }
  }

  const confined = await resolveConfinedPath(repoRoot, relPath, { allowMissing: false })
  if (!confined.ok) {
    return { ok: false, file: fileLabel, lines: [], error: confined.error }
  }

  const res = await runGit(spawn, ['blame', '--porcelain', '--', confined.repoRelPath], {
    cwd: repoRoot,
    timeoutMs: safeTimeout,
    maxBytes: safeMaxBytes,
  })
  if (!res.ok) {
    return {
      ok: false,
      file: confined.repoRelPath,
      lines: [],
      error: res.stderr.trim() || 'blame-failed',
    }
  }

  return {
    ok: true,
    file: confined.repoRelPath,
    lines: parseBlamePorcelain(res.stdout),
    truncated: res.truncated,
  }
}

function parseHistoryOutput(stdout) {
  const commits = []
  const records = stdout.split('\x1e')
  for (const record of records) {
    if (record === '') continue
    const sepIdx = record.indexOf('\x1f')
    const header = sepIdx === -1 ? record : record.slice(0, sepIdx)
    const statPart = sepIdx === -1 ? '' : record.slice(sepIdx + 1)
    const fields = header.split('\0')
    if (fields.length < 5) continue
    const [sha, shortSha, author, rawTimeSec, subject] = fields
    if (!sha || !SAFE_SHA_RE.test(sha)) continue
    const sec = Number.parseInt(rawTimeSec, 10)
    const timeMs = Number.isFinite(sec) ? sec * 1000 : 0

    let added = 0
    let deleted = 0
    for (const statLine of statPart.split(/\r?\n/)) {
      if (statLine === '') continue
      const cols = statLine.split('\t')
      if (cols.length < 3) continue
      const a = cols[0] === '-' ? 0 : (Number.parseInt(cols[0], 10) || 0)
      const d = cols[1] === '-' ? 0 : (Number.parseInt(cols[1], 10) || 0)
      added += a
      deleted += d
    }

    commits.push({
      sha,
      shortSha: shortSha || sha.slice(0, 7),
      author: author || '',
      timeMs,
      subject: subject || '',
      added,
      deleted,
    })
  }
  return commits
}

/**
 * Inspect commit history for the repository or a confined file (`--follow -- <file>`).
 */
export async function inspectHistory(cwd, { file = null, limit = DEFAULT_HISTORY_LIMIT } = {}, opts = {}) {
  const spawn = opts.spawn ?? nodeSpawn
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_META_BYTES

  const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const safeMaxBytes = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : DEFAULT_MAX_META_BYTES
  const safeLimit = Number.isFinite(Number(limit))
    ? Math.max(1, Math.min(MAX_HISTORY_LIMIT, Math.floor(Number(limit))))
    : DEFAULT_HISTORY_LIMIT

  const repoRoot = await resolveRepoRoot(spawn, cwd, safeTimeout)
  if (repoRoot === null) {
    return { ok: false, file: file || null, commits: [], error: 'not-a-git-repo' }
  }

  let repoRelPath = null
  if (file !== null && file !== undefined && String(file).trim() !== '') {
    const confined = await resolveConfinedPath(repoRoot, file, { allowMissing: true })
    if (!confined.ok) {
      return { ok: false, file: String(file), commits: [], error: confined.error }
    }
    repoRelPath = confined.repoRelPath
  }

  const args = [
    'log',
    '-n',
    String(safeLimit),
    '--numstat',
    '--format=%x1e%H%x00%h%x00%an%x00%at%x00%s%x1f',
  ]
  if (repoRelPath !== null) {
    args.push('--follow', '--', repoRelPath)
  }

  const res = await runGit(spawn, args, {
    cwd: repoRoot,
    timeoutMs: safeTimeout,
    maxBytes: safeMaxBytes,
  })
  if (!res.ok) {
    // Empty repository with no commits yet returns clean empty history.
    if (/does not have any commits yet|unknown revision|ambiguous argument 'HEAD'/i.test(res.stderr)) {
      return { ok: true, file: repoRelPath, commits: [] }
    }
    return { ok: false, file: repoRelPath, commits: [], error: res.stderr.trim() || 'history-failed' }
  }

  return {
    ok: true,
    file: repoRelPath,
    commits: parseHistoryOutput(res.stdout),
  }
}

/**
 * Read a confined slice of source lines (max 200 lines) for diff context expansion.
 * Strictly confines `relPath` via `realpath` inside the git repo root.
 */
export async function inspectFileContext(cwd, relPath, { start = 1, end = 40 } = {}, opts = {}) {
  const spawn = opts.spawn ?? nodeSpawn
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_CONTEXT_FILE_BYTES
  const fileLabel = typeof relPath === 'string' ? relPath : ''

  const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const safeMaxFileBytes = Number.isFinite(maxFileBytes) && maxFileBytes > 0 ? Math.floor(maxFileBytes) : DEFAULT_MAX_CONTEXT_FILE_BYTES

  const repoRoot = await resolveRepoRoot(spawn, cwd, safeTimeout)
  if (repoRoot === null) {
    return { ok: false, file: fileLabel, start: 1, end: 0, totalLines: 0, lines: [], error: 'not-a-git-repo' }
  }

  const confined = await resolveConfinedPath(repoRoot, relPath, { allowMissing: false })
  if (!confined.ok) {
    return { ok: false, file: fileLabel, start: 1, end: 0, totalLines: 0, lines: [], error: confined.error }
  }

  const reqStart = Number.isFinite(Number(start)) ? Math.max(1, Math.floor(Number(start))) : 1
  const rawEnd = Number.isFinite(Number(end)) ? Math.floor(Number(end)) : reqStart + 39
  const clampedEnd = Math.min(Math.max(reqStart, rawEnd), reqStart + MAX_CONTEXT_LINES - 1)

  let handle = null
  try {
    const flags = (fsConstants.O_RDONLY ?? 0) | (fsConstants.O_NOFOLLOW ?? 0)
    handle = await fsPromises.open(confined.absPath, flags)
    const stat = await handle.stat()
    if (!stat.isFile()) {
      return { ok: false, file: confined.repoRelPath, start: reqStart, end: 0, totalLines: 0, lines: [], error: 'invalid-path' }
    }
    if (stat.size > safeMaxFileBytes) {
      return { ok: false, file: confined.repoRelPath, start: reqStart, end: 0, totalLines: 0, lines: [], error: 'file-too-large' }
    }
    if (stat.size === 0) {
      return { ok: true, file: confined.repoRelPath, start: reqStart, end: 0, totalLines: 0, lines: [] }
    }

    const buf = Buffer.allocUnsafe(stat.size)
    let offset = 0
    while (offset < stat.size) {
      const { bytesRead } = await handle.read(buf, offset, stat.size - offset, offset)
      if (bytesRead <= 0) break
      offset += bytesRead
    }
    const contentBuf = buf.subarray(0, offset)
    if (contentBuf.subarray(0, Math.min(8192, contentBuf.length)).includes(0)) {
      return { ok: false, file: confined.repoRelPath, start: reqStart, end: 0, totalLines: 0, lines: [], error: 'binary-file' }
    }

    let text = contentBuf.toString('utf8')
    if (text.endsWith('\r\n')) text = text.slice(0, -2)
    else if (text.endsWith('\n')) text = text.slice(0, -1)

    const allLines = text.split(/\r?\n/)
    const totalLines = allLines.length
    if (reqStart > totalLines) {
      return { ok: true, file: confined.repoRelPath, start: reqStart, end: totalLines, totalLines, lines: [] }
    }
    const actualEnd = Math.min(clampedEnd, totalLines)
    const lines = []
    for (let lineNo = reqStart; lineNo <= actualEnd; lineNo += 1) {
      lines.push({ line: lineNo, text: allLines[lineNo - 1] })
    }
    return {
      ok: true,
      file: confined.repoRelPath,
      start: reqStart,
      end: actualEnd,
      totalLines,
      lines,
    }
  } catch (error) {
    return {
      ok: false,
      file: confined.repoRelPath,
      start: reqStart,
      end: 0,
      totalLines: 0,
      lines: [],
      error: error?.code === 'ENOENT' ? 'file-not-found' : 'read-failed',
    }
  } finally {
    if (handle !== null) {
      try { await handle.close() } catch { /* ignore */ }
    }
  }
}

/**
 * Execute a confined git action: `stage`, `unstage`, `discard` (requires `confirm === true`),
 * `stage-all` (`git add -A`), or `unstage-all` (`git reset HEAD`).
 */
export async function runGitAction(cwd, { action, file, confirm = false } = {}, opts = {}) {
  const spawn = opts.spawn ?? nodeSpawn
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS

  if (typeof action !== 'string' || !ALLOWED_ACTIONS.has(action)) {
    return { ok: false, action: action ?? null, file: typeof file === 'string' ? file : null, error: 'invalid-action' }
  }

  if (action === 'discard' && confirm !== true) {
    return { ok: false, action, file: typeof file === 'string' ? file : null, error: 'confirm-required' }
  }

  const repoRoot = await resolveRepoRoot(spawn, cwd, safeTimeout)
  if (repoRoot === null) {
    return { ok: false, action, file: typeof file === 'string' ? file : null, error: 'not-a-git-repo' }
  }

  if (action === 'stage-all' || action === 'unstage-all') {
    let res
    if (action === 'stage-all') {
      res = await runGit(spawn, ['add', '-A'], {
        cwd: repoRoot,
        timeoutMs: safeTimeout,
        maxBytes: 16 * 1024,
      })
    } else {
      res = await runGit(spawn, ['reset', 'HEAD'], {
        cwd: repoRoot,
        timeoutMs: safeTimeout,
        maxBytes: 16 * 1024,
      })
      if (!res.ok) {
        const hasHead = await runGit(spawn, ['rev-parse', '--verify', '--quiet', 'HEAD'], {
          cwd: repoRoot,
          timeoutMs: safeTimeout,
          maxBytes: 1024,
        })
        if (!hasHead.ok) {
          res = await runGit(spawn, ['rm', '--cached', '-r', '--', '.'], {
            cwd: repoRoot,
            timeoutMs: safeTimeout,
            maxBytes: 16 * 1024,
          })
        }
      }
    }
    if (!res.ok) {
      return {
        ok: false,
        action,
        file: null,
        error: res.stderr.trim() || 'git-action-failed',
      }
    }
    return { ok: true, action, file: null }
  }

  const confined = await resolveConfinedPath(repoRoot, file, { allowMissing: true })
  if (!confined.ok) {
    return { ok: false, action, file: typeof file === 'string' ? file : null, error: confined.error }
  }

  let res
  if (action === 'stage') {
    res = await runGit(spawn, ['add', '--', confined.repoRelPath], {
      cwd: repoRoot,
      timeoutMs: safeTimeout,
      maxBytes: 16 * 1024,
    })
  } else if (action === 'unstage') {
    res = await runGit(spawn, ['reset', 'HEAD', '--', confined.repoRelPath], {
      cwd: repoRoot,
      timeoutMs: safeTimeout,
      maxBytes: 16 * 1024,
    })
    if (!res.ok) {
      const hasHead = await runGit(spawn, ['rev-parse', '--verify', '--quiet', 'HEAD'], {
        cwd: repoRoot,
        timeoutMs: safeTimeout,
        maxBytes: 1024,
      })
      if (!hasHead.ok) {
        res = await runGit(spawn, ['rm', '--cached', '--', confined.repoRelPath], {
          cwd: repoRoot,
          timeoutMs: safeTimeout,
          maxBytes: 16 * 1024,
        })
      }
    }
  } else {
    res = await runGit(spawn, ['checkout', '--', confined.repoRelPath], {
      cwd: repoRoot,
      timeoutMs: safeTimeout,
      maxBytes: 16 * 1024,
    })
  }

  if (!res.ok) {
    return {
      ok: false,
      action,
      file: confined.repoRelPath,
      error: res.stderr.trim() || 'git-action-failed',
    }
  }

  return {
    ok: true,
    action,
    file: confined.repoRelPath,
  }
}

function safeInteger(value, fallback, min, max) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.floor(number))) : fallback
}

function parseRefs(decoration) {
  if (!decoration) return []
  return decoration.split(',').map((item) => item.trim()).filter(Boolean).map((item) => {
    const name = item.replace(/^HEAD -> /, '')
    return name.startsWith('tag: ') ? { type: 'tag', name: name.slice(5) } : { type: name === 'HEAD' ? 'head' : 'branch', name }
  })
}

export async function inspectGitGraph(cwd, { limit = 40, branch = null } = {}, opts = {}) {
  const spawn = opts.spawn ?? nodeSpawn
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const repoRoot = await resolveRepoRoot(spawn, cwd, timeoutMs)
  if (!repoRoot) return { ok: false, error: 'not-a-git-repo', commits: [], head: null, branch: null }
  const safeLimit = safeInteger(limit, 40, 1, MAX_HISTORY_LIMIT)
  if (branch !== null && (typeof branch !== 'string' || !GIT_BRANCH_RE.test(branch))) return { ok: false, error: 'invalid-branch', commits: [] }
  const current = await runGit(spawn, ['branch', '--show-current'], { cwd: repoRoot, timeoutMs, maxBytes: 4096 })
  const headRes = await runGit(spawn, ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: repoRoot, timeoutMs, maxBytes: 1024 })
  const refRes = await runGit(spawn, ['show-ref', '--head'], { cwd: repoRoot, timeoutMs, maxBytes: DEFAULT_MAX_META_BYTES })
  const refsByHash = new Map()
  if (refRes.ok) for (const line of refRes.stdout.split(/\r?\n/)) {
    const [hash, ...rest] = line.trim().split(' ')
    if (!GIT_COMMIT_RE.test(hash ?? '') || rest.length === 0) continue
    const ref = rest.join(' ')
    const list = refsByHash.get(hash) ?? []
    list.push(ref === 'HEAD' ? { type: 'head', name: 'HEAD' } : ref.startsWith('refs/tags/') ? { type: 'tag', name: ref.slice(10) } : { type: 'branch', name: ref.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\//, '') })
    refsByHash.set(hash, list)
  }
  const args = ['log', '--all', '--topo-order', '-n', String(safeLimit), '--format=%H%x00%h%x00%P%x00%an%x00%aI%x00%D%x00%s%x1e']
  if (branch) args.splice(2, 0, branch)
  const log = await runGit(spawn, args, { cwd: repoRoot, timeoutMs, maxBytes: DEFAULT_MAX_META_BYTES })
  if (!log.ok) return { ok: false, error: log.stderr.trim() || 'graph-failed', commits: [], head: headRes.ok ? headRes.stdout.trim() : null, branch: current.ok ? current.stdout.trim() || null : null }
  const commits = []
  const laneByHash = new Map()
  let nextLane = 0
  for (const [commitIndex, record] of log.stdout.split('\x1e').entries()) {
    const fields = record.trim().split('\0')
    if (fields.length < 7 || !GIT_COMMIT_RE.test(fields[0])) continue
    const [hash, shortHash, rawParents, author, date, decoration, subject] = fields
    const parents = rawParents ? rawParents.split(' ').filter((value) => GIT_COMMIT_RE.test(value)) : []
    const lane = laneByHash.has(hash) ? laneByHash.get(hash) : nextLane++
    parents.forEach((parent, index) => { if (!laneByHash.has(parent)) laneByHash.set(parent, index === 0 ? lane : nextLane++) })
    const edges = parents.map((parent) => {
      const toLane = laneByHash.get(parent) ?? lane
      return { parent, fromLane: lane, toLane, x1: 18 + lane * 26, y1: 22 + commitIndex * 46, x2: 18 + toLane * 26, y2: 22 + (commitIndex + 1) * 46 }
    })
    const rawRefs = [...(refsByHash.get(hash) ?? []), ...parseRefs(decoration)]
    const seenRefs = new Set()
    const dedupedRefs = rawRefs.filter((ref) => {
      const key = `${ref.type}:${ref.name}`
      if (seenRefs.has(key)) return false
      seenRefs.add(key)
      return true
    })
    commits.push({ hash, shortHash, parents, refs: dedupedRefs, subject, author, date, lane, colorIndex: lane % 6, edges })
  }
  return { ok: true, head: headRes.ok ? headRes.stdout.trim() : null, branch: current.ok ? current.stdout.trim() || null : null, commits }
}

export async function inspectGitCommit(cwd, hash, opts = {}) {
  const spawn = opts.spawn ?? nodeSpawn
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (typeof hash !== 'string' || !GIT_COMMIT_RE.test(hash) || hash.startsWith('-')) return { ok: false, error: 'invalid-hash' }
  const repoRoot = await resolveRepoRoot(spawn, cwd, timeoutMs)
  if (!repoRoot) return { ok: false, error: 'not-a-git-repo' }
  const meta = await runGit(spawn, ['show', '-s', '--format=%H%x00%h%x00%an%x00%ae%x00%aI%x00%s', hash], { cwd: repoRoot, timeoutMs, maxBytes: 32 * 1024 })
  if (!meta.ok) return { ok: false, error: meta.stderr.trim() || 'commit-not-found' }
  const fields = meta.stdout.trim().split('\0')
  const filesRes = await runGit(spawn, ['show', '--format=', '--name-status', '--no-renames', hash], { cwd: repoRoot, timeoutMs, maxBytes: DEFAULT_MAX_META_BYTES })
  const diffRes = await runGit(spawn, ['show', '--format=', '--no-ext-diff', '--unified=3', hash], { cwd: repoRoot, timeoutMs, maxBytes: DEFAULT_MAX_DIFF_BYTES })
  const files = filesRes.ok ? filesRes.stdout.split(/\r?\n/).filter(Boolean).map((line) => { const [status, ...pathParts] = line.split('\t'); return { status, path: pathParts.join('\t') } }) : []
  return { ok: true, hash: fields[0], shortHash: fields[1], author: fields[2], email: fields[3], date: fields[4], subject: fields[5], files, diff: diffRes.ok ? diffRes.stdout : '', truncated: diffRes.truncated === true }
}

export async function inspectGitBranches(cwd, opts = {}) {
  const spawn = opts.spawn ?? nodeSpawn
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const repoRoot = await resolveRepoRoot(spawn, cwd, timeoutMs)
  if (!repoRoot) return { ok: false, error: 'not-a-git-repo', branches: [] }
  const currentRes = await runGit(spawn, ['branch', '--show-current'], { cwd: repoRoot, timeoutMs, maxBytes: 4096 })
  const refs = await runGit(spawn, ['for-each-ref', '--format=%(refname:short)%00%(upstream:short)%00%(objectname)%00%(committerdate:iso-strict)', 'refs/heads', 'refs/remotes'], { cwd: repoRoot, timeoutMs, maxBytes: DEFAULT_MAX_META_BYTES })
  const branches = []
  if (refs.ok) for (const line of refs.stdout.split(/\r?\n/)) {
    if (!line) continue
    const [name, upstream, hash, lastCommitDate] = line.split('\0')
    if (!name || name.endsWith('/HEAD') || !GIT_BRANCH_RE.test(name)) continue
    let ahead = 0; let behind = 0
    if (upstream && !name.includes('/')) {
      const counts = await runGit(spawn, ['rev-list', '--left-right', '--count', name + '...' + upstream], { cwd: repoRoot, timeoutMs, maxBytes: 1024 })
      if (counts.ok) [ahead, behind] = counts.stdout.trim().split(/\s+/).map((value) => Number(value) || 0)
    }
    branches.push({ name, current: name === (currentRes.ok ? currentRes.stdout.trim() : ''), upstream: upstream || null, ahead, behind, lastCommitDate: lastCommitDate || null, hash: hash || null, remote: name.includes('/') })
  }
  return { ok: true, branches }
}

export async function inspectGitStashes(cwd, opts = {}) {
  const spawn = opts.spawn ?? nodeSpawn
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const repoRoot = await resolveRepoRoot(spawn, cwd, timeoutMs)
  if (!repoRoot) return { ok: false, error: 'not-a-git-repo', stashes: [] }
  const result = await runGit(spawn, ['stash', 'list', '--format=%gd%x00%gs%x00%ci%x00%H'], { cwd: repoRoot, timeoutMs, maxBytes: DEFAULT_MAX_META_BYTES })
  const stashes = result.ok ? result.stdout.split(/\r?\n/).filter(Boolean).map((line, index) => { const [ref, message, date, hash] = line.split('\0'); const branchMatch = /On ([^:]+):/.exec(message || ''); return { index, ref: ref || 'stash@{' + index + '}', branch: branchMatch?.[1] || null, message: message || '', date: date || null, hash: hash || null } }) : []
  return { ok: result.ok, stashes, error: result.ok ? null : result.stderr.trim() || 'stash-list-failed' }
}

function validMessage(value) { return typeof value === 'string' && value.trim() !== '' && !/[\0]/.test(value) && value.length <= 2000 }

export async function runGitWorkstationAction(cwd, payload = {}, opts = {}) {
  const spawn = opts.spawn ?? nodeSpawn
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const action = payload?.action
  if (!GIT_WORKSTATION_ACTION_SET.has(action)) return { ok: false, error: 'invalid-action', action: action ?? null }
  const repoRoot = await resolveRepoRoot(spawn, cwd, timeoutMs)
  if (!repoRoot) return { ok: false, error: 'not-a-git-repo', action }
  const fail = (result) => ({ ok: false, action, error: result.stderr.trim() || 'git-action-failed' })
  if (action === 'stage-hunk' || action === 'unstage-hunk') {
    const patch = typeof payload.patch === 'string' ? payload.patch : ''
    if (!patch || patch.length > DEFAULT_MAX_DIFF_BYTES || !patch.includes('@@ ') || /(^|\n)\s*\-\-exec\b/.test(patch)) return { ok: false, action, error: 'invalid-patch' }
    const result = await runGit(spawn, ['apply', '--cached', ...(action === 'unstage-hunk' ? ['-R'] : []), '--whitespace=nowarn', '--'], { cwd: repoRoot, timeoutMs, maxBytes: 16 * 1024, input: patch })
    return result.ok ? { ok: true, action } : fail(result)
  }
  if (action === 'commit') {
    if (!validMessage(payload.message)) return { ok: false, action, error: 'invalid-message' }
    const args = ['commit', '-m', payload.message]
    if (payload.amend === true) args.push('--amend')
    const result = await runGit(spawn, args, { cwd: repoRoot, timeoutMs: 120000, maxBytes: DELIVERY_MAX })
    return result.ok ? { ok: true, action, output: result.stdout.slice(0, DELIVERY_MAX) } : fail(result)
  }
  if (action === 'checkout' || action === 'create-branch') {
    const name = payload.branch ?? payload.name
    if (typeof name !== 'string' || !GIT_BRANCH_RE.test(name)) return { ok: false, action, error: 'invalid-branch' }
    const args = action === 'checkout' ? ['switch', name] : ['switch', '-c', name]
    if (action === 'create-branch' && payload.from !== undefined) {
      if (typeof payload.from !== 'string' || !GIT_BRANCH_RE.test(payload.from)) return { ok: false, action, error: 'invalid-from' }
      args.push(payload.from)
    }
    const result = await runGit(spawn, args, { cwd: repoRoot, timeoutMs, maxBytes: 16 * 1024 })
    return result.ok ? { ok: true, action, branch: name } : fail(result)
  }
  if (action === 'stash-push') {
    const args = ['stash', 'push']
    if (payload.message !== undefined) { if (!validMessage(payload.message)) return { ok: false, action, error: 'invalid-message' }; args.push('-m', payload.message) }
    const result = await runGit(spawn, args, { cwd: repoRoot, timeoutMs, maxBytes: 16 * 1024 })
    return result.ok ? { ok: true, action, output: result.stdout.trim() } : fail(result)
  }
  const index = Number(payload.index)
  if (!Number.isInteger(index) || index < 0 || index > 9999) return { ok: false, action, error: 'invalid-index' }
  if (action === 'stash-drop' && payload.confirm !== true) return { ok: false, action, error: 'confirm-required' }
  const ref = 'stash@{' + index + '}'
  const result = await runGit(spawn, ['stash', action === 'stash-pop' ? 'pop' : 'drop', ref], { cwd: repoRoot, timeoutMs, maxBytes: 16 * 1024 })
  return result.ok ? { ok: true, action, index } : fail(result)
}

const DELIVERY_ACTIONS = new Set(['commit', 'stash-list', 'stash-push', 'stash-apply', 'stash-drop', 'preflight', 'push', 'pr-draft', 'worktree-cleanup'])
const DELIVERY_MAX = 8 * 1024
const redactedError = (text) => String(text ?? '').slice(0, DELIVERY_MAX)
export async function runDeliveryAction(cwd, input = {}, opts = {}) {
  const action = input?.action
  if (!DELIVERY_ACTIONS.has(action)) return { ok: false, action: action ?? null, error: 'invalid-action' }
  if (input.confirm !== true && action !== 'stash-list' && action !== 'preflight') return { ok: false, action, error: 'confirm-required' }
  const spawn = opts.spawn ?? nodeSpawn
  const timeoutMs = action === 'commit' ? 120000 : (opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const run = (args, maxBytes = DELIVERY_MAX) => runGit(spawn, args, { cwd, timeoutMs, maxBytes })
  if (action === 'commit') {
    const message = typeof input.message === 'string' && input.message.trim() ? input.message : null
    if (!message || message.includes('\0') || message.includes('\n')) return { ok: false, action, error: 'invalid-message' }
    const result = await run(['commit', '-m', message])
    return result.ok ? { ok: true, action, output: result.stdout.slice(0, DELIVERY_MAX) } : { ok: false, action, error: 'hook-failed', detail: redactedError(result.stderr || result.stdout) }
  }
  if (action === 'stash-list') {
    const result = await run(['stash', 'list', '--format=%H%x00%gs'])
    const stashes = result.ok ? result.stdout.split(/\r?\n/).filter(Boolean).map((line) => { const [sha, message] = line.split('\0'); return { sha, message } }) : []
    return { ok: result.ok, action, stashes, error: result.ok ? null : redactedError(result.stderr) }
  }
  if (action === 'stash-push') { const result = await run(['stash', 'push', ...(input.message ? ['-m', String(input.message)] : [])]); return { ok: result.ok, action, output: result.stdout.slice(0, DELIVERY_MAX), error: result.ok ? null : redactedError(result.stderr) } }
  if (action === 'stash-apply' || action === 'stash-drop') { if (typeof input.sha !== 'string' || !SAFE_SHA_RE.test(input.sha)) return { ok: false, action, error: 'invalid-stash' }; const result = await run(['stash', action === 'stash-apply' ? 'apply' : 'drop', input.sha]); return { ok: result.ok, action, sha: input.sha, error: result.ok ? null : redactedError(result.stderr) } }
  if (action === 'preflight') { const version = await run(['--version'], 4096); const match = /([0-9]+)\.([0-9]+)\.([0-9]+)/.exec(version.stdout); const supports = match ? Number(match[1]) > 2 || (Number(match[1]) === 2 && Number(match[2]) >= 38) : false; if (!supports) return { ok: true, action, git: { mergeTree: false } }; const result = await run(['merge-tree', '--write-tree', 'HEAD', 'HEAD']); return { ok: result.ok, action, git: { mergeTree: true }, tree: result.stdout.trim() || null, error: result.ok ? null : redactedError(result.stderr) } }
  if (action === 'push') { const args = ['push']; if (input.remote) args.push(String(input.remote)); if (input.branch) args.push(String(input.branch)); const result = await run(args); return { ok: result.ok, action, error: result.ok ? null : redactedError(result.stderr) } }
  if (action === 'pr-draft') { const title = typeof input.title === 'string' ? input.title : ''; const body = typeof input.body === 'string' ? input.body : ''; const result = await new Promise((resolve) => { let child; try { child = spawn('gh', ['pr', 'create', '--draft', '--title', title, '--body', body], { cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] }) } catch { resolve({ ok: false, stderr: 'spawn failed' }); return }; let stdout = ''; let stderr = ''; child.stdout?.on('data', (c) => { stdout += String(c).slice(0, DELIVERY_MAX) }); child.stderr?.on('data', (c) => { stderr += String(c).slice(0, DELIVERY_MAX) }); child.once('error', () => resolve({ ok: false, stderr })); child.once('close', (code) => resolve({ ok: code === 0, stdout, stderr })) }); return { ok: result.ok, action, url: result.stdout?.trim() || null, error: result.ok ? null : redactedError(result.stderr) } }
  const branch = typeof input.branch === 'string' ? input.branch : ''; if (!branch || branch.startsWith('-')) return { ok: false, action, error: 'invalid-branch' }; const verify = await run(['worktree', 'list', '--porcelain']); if (!verify.ok) return { ok: false, action, error: redactedError(verify.stderr) }; const result = await run(['worktree', 'remove', branch]); if (!result.ok) return { ok: false, action, error: redactedError(result.stderr) }; const deleted = await run(['branch', '-d', branch]); return { ok: deleted.ok, action, error: deleted.ok ? null : redactedError(deleted.stderr) }
}
