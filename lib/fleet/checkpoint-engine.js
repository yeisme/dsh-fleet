/**
 * Non-invasive Git Checkpoint Engine for V20 Time-Travel (`lib/fleet/checkpoint-engine.js`).
 *
 * Hard invariants:
 *  - STRICTLY `shell: false` on every child process (`spawn`) with direct argv arrays.
 *  - NON-INVASIVE GIT SNAPSHOTS: NEVER mutates user `HEAD`, NEVER touches user `.git/index`,
 *    NEVER touches `git stash`. All tree snapshots use an isolated temp `GIT_INDEX_FILE`
 *    under `os.tmpdir()` that is always deleted in `finally`, and read probes pass
 *    `--no-optional-locks` so Git never rewrites `.git/index` stat caches.
 *  - Atomic catalog persistence (tmp file + rename) capped at `maxEntries` (default 200),
 *    ring-pruned oldest first.
 *  - Fail-closed restore requiring explicit `confirm === true` with automatic pre-restore
 *    safety backup.
 */
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expandTilde, fleetDataPath } from '../core/fleet-paths.js'

const DEFAULT_MAX_ENTRIES = 200
const DEFAULT_MAX_DIFF_BYTES = 64 * 1024
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_META_BYTES = 512 * 1024
const MAX_LABEL_LEN = 200
const SAFE_TREE_SHA_RE = /^[0-9a-f]{40,64}$/i

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

function clone(value) {
  if (value === null || typeof value !== 'object') return value
  return structuredClone(value)
}

function makeTempIndexPath() {
  const token = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`
  return path.join(os.tmpdir(), `dsh-fleet-checkpoint-index-${token}`)
}

async function cleanupTempIndex(tmpIndex) {
  if (!tmpIndex) return
  await Promise.allSettled([
    fsp.rm(tmpIndex, { force: true }),
    fsp.rm(`${tmpIndex}.lock`, { force: true }),
  ])
}

function runGit(args, options = {}) {
  if (!Array.isArray(args) || args.some((part) => typeof part !== 'string')) {
    return Promise.resolve({
      ok: false,
      code: null,
      signal: null,
      stdout: '',
      stderr: 'invalid git arguments',
      truncated: false,
      timedOut: false,
    })
  }
  const {
    cwd,
    env = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBytes = DEFAULT_MAX_META_BYTES,
  } = options
  const limit = Number.isFinite(maxBytes) && maxBytes >= 0 ? Math.floor(maxBytes) : DEFAULT_MAX_META_BYTES

  return new Promise((resolve) => {
    let child
    try {
      child = spawn('git', args, {
        cwd,
        env: env ? { ...process.env, ...env } : process.env,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({
        ok: false,
        code: null,
        signal: null,
        stdout: '',
        stderr: String(error?.message ?? error),
        truncated: false,
        timedOut: false,
      })
      return
    }

    const outChunks = []
    const errChunks = []
    let outBytes = 0
    let errBytes = 0
    let truncated = false
    let timedOut = false
    let settled = false
    let killTimer = null

    const append = (chunks, currentBytes, chunk, maxLimit, trackTrunc) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      if (currentBytes >= maxLimit) {
        if (trackTrunc && buf.length > 0) truncated = true
        return currentBytes
      }
      const remaining = maxLimit - currentBytes
      if (buf.length > remaining) {
        if (trackTrunc) truncated = true
        chunks.push(buf.subarray(0, remaining))
        return maxLimit
      }
      chunks.push(buf)
      return currentBytes + buf.length
    }

    const finish = (code, signal) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(killTimer)
      resolve({
        ok: !timedOut && code === 0,
        code: Number.isInteger(code) ? code : null,
        signal: signal ?? null,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        truncated,
        timedOut,
      })
    }

    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGTERM') } catch { /* ignore */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
      }, 1000)
      killTimer.unref?.()
    }, Math.max(100, timeoutMs))
    timer.unref?.()

    child.stdout?.on('data', (chunk) => {
      outBytes = append(outChunks, outBytes, chunk, limit, true)
    })
    child.stderr?.on('data', (chunk) => {
      errBytes = append(errChunks, errBytes, chunk, 16 * 1024, false)
    })
    child.once('error', (error) => {
      errChunks.push(Buffer.from(String(error?.message ?? error)))
      finish(null, null)
    })
    child.once('close', finish)
  })
}

function parsePorcelainDirtyFiles(stdout) {
  if (typeof stdout !== 'string' || stdout === '') return []
  const files = []
  const seen = new Set()
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (rawLine.length < 4) continue
    let entry = rawLine.slice(3).trim()
    if (!entry) continue
    const arrowIdx = entry.indexOf(' -> ')
    if (arrowIdx !== -1) {
      entry = entry.slice(arrowIdx + 4).trim()
    }
    if (entry.startsWith('"') && entry.endsWith('"') && entry.length >= 2) {
      entry = entry.slice(1, -1)
    }
    if (entry && !seen.has(entry)) {
      seen.add(entry)
      files.push(entry)
    }
  }
  return files
}

function parseDiffStat(statText) {
  const files = []
  let filesChanged = 0
  let insertions = 0
  let deletions = 0
  if (typeof statText !== 'string' || !statText.trim()) {
    return { files, filesChanged, insertions, deletions }
  }
  const lines = statText.split(/\r?\n/).filter((l) => l.trim() !== '')
  for (const line of lines) {
    const summaryMatch = /^\s*(\d+)\s+files?\s+changed(?:,\s+(\d+)\s+insertions?\(\+\))?(?:,\s+(\d+)\s+deletions?\(-\))?/.exec(line)
    if (summaryMatch) {
      filesChanged = Number(summaryMatch[1]) || 0
      insertions = Number(summaryMatch[2]) || 0
      deletions = Number(summaryMatch[3]) || 0
      continue
    }
    const barIdx = line.indexOf('|')
    if (barIdx !== -1) {
      const filePath = line.slice(0, barIdx).trim()
      const detail = line.slice(barIdx + 1).trim()
      if (filePath) {
        const numMatch = /^(\d+)/.exec(detail)
        files.push({
          path: filePath,
          changes: numMatch ? Number(numMatch[1]) : 0,
          summary: detail,
        })
      }
    }
  }
  if (filesChanged === 0 && files.length > 0) {
    filesChanged = files.length
  }
  return { files, filesChanged, insertions, deletions }
}

function unquoteGitPath(raw) {
  const trimmed = String(raw ?? '').trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  return trimmed
}

function stripGitDiffPrefix(raw) {
  const clean = unquoteGitPath(raw)
  if (!clean || clean === '/dev/null') return ''
  return clean.replace(/^[ab]\//, '')
}

/**
 * Parse unified `git diff` output into structured per-file hunks and line records
 * for the V22 `UnifiedDiffViewer`.
 */
export function parseStructuredGitDiff(diffText) {
  if (typeof diffText !== 'string' || !diffText.trim()) return []
  const rawSections = diffText.split(/(?=^diff --git )/m).filter((s) => s.trim() !== '')
  const files = []

  for (const section of rawSections) {
    const lines = section.split(/\r?\n/)
    // Drop single trailing empty string produced by trailing newline
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()

    let oldPath = ''
    let newPath = ''
    let status = 'M'
    let isBinary = false
    let added = 0
    let removed = 0
    const hunks = []
    let currentHunk = null
    let oldCursor = 0
    let newCursor = 0

    for (const line of lines) {
      if (line.startsWith('diff --git ')) {
        const m = /^diff --git ("[^"]+"|\S+) ("[^"]+"|\S+)$/.exec(line)
        if (m) {
          oldPath = stripGitDiffPrefix(m[1])
          newPath = stripGitDiffPrefix(m[2])
        }
        continue
      }
      if (!currentHunk) {
        if (line.startsWith('new file mode ')) {
          status = 'A'
          continue
        }
        if (line.startsWith('deleted file mode ')) {
          status = 'D'
          continue
        }
        if (line.startsWith('rename from ')) {
          status = 'R'
          oldPath = unquoteGitPath(line.slice('rename from '.length))
          continue
        }
        if (line.startsWith('rename to ')) {
          status = 'R'
          newPath = unquoteGitPath(line.slice('rename to '.length))
          continue
        }
        if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
          isBinary = true
          continue
        }
        if (line.startsWith('--- ')) {
          const p = line.slice(4).split('\t')[0].trim()
          if (p === '/dev/null') status = 'A'
          else oldPath = stripGitDiffPrefix(p) || oldPath
          continue
        }
        if (line.startsWith('+++ ')) {
          const p = line.slice(4).split('\t')[0].trim()
          if (p === '/dev/null') status = 'D'
          else newPath = stripGitDiffPrefix(p) || newPath
          continue
        }
      }

      if (line.startsWith('@@ ')) {
        const hm = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
        if (hm) {
          const oldStart = Number(hm[1]) || 0
          const oldLines = hm[2] !== undefined ? Number(hm[2]) : 1
          const newStart = Number(hm[3]) || 0
          const newLines = hm[4] !== undefined ? Number(hm[4]) : 1
          currentHunk = {
            header: line,
            oldStart,
            oldLines,
            newStart,
            newLines,
            lines: [],
          }
          hunks.push(currentHunk)
          oldCursor = oldStart
          newCursor = newStart
          continue
        }
      }

      if (!currentHunk) continue

      if (line.startsWith('+')) {
        added += 1
        currentHunk.lines.push({
          type: 'add',
          oldNum: null,
          newNum: newCursor,
          text: line.slice(1),
        })
        newCursor += 1
      } else if (line.startsWith('-')) {
        removed += 1
        currentHunk.lines.push({
          type: 'del',
          oldNum: oldCursor,
          newNum: null,
          text: line.slice(1),
        })
        oldCursor += 1
      } else if (line.startsWith(' ')) {
        currentHunk.lines.push({
          type: 'ctx',
          oldNum: oldCursor,
          newNum: newCursor,
          text: line.slice(1),
        })
        oldCursor += 1
        newCursor += 1
      } else if (line.startsWith('\\')) {
        currentHunk.lines.push({
          type: 'meta',
          oldNum: null,
          newNum: null,
          text: line,
        })
      }
    }

    const filePath = status === 'D' ? (oldPath || newPath) : (newPath || oldPath)
    if (!filePath && hunks.length === 0 && !isBinary) continue
    files.push({
      path: filePath || 'unknown',
      oldPath: status === 'A' ? null : (oldPath || filePath || null),
      newPath: status === 'D' ? null : (newPath || filePath || null),
      status,
      added,
      removed,
      isBinary,
      hunks,
    })
  }

  return files
}

function normalizePathSafe(rawPath, home) {
  const expanded = expandTilde(rawPath, { home })
  if (!expanded || expanded.includes('\0')) return null
  return path.resolve(expanded)
}

function normalizeCheckpointRecord(raw) {
  if (!isObject(raw)) return null
  const id = nonEmpty(raw.id)
  if (!id) return null
  const dirtyFiles = Array.isArray(raw.dirtyFiles)
    ? raw.dirtyFiles.filter((f) => typeof f === 'string' && f.trim() !== '')
    : []
  return {
    id,
    sessionId: nonEmpty(raw.sessionId),
    paneId: nonEmpty(raw.paneId),
    cwd: nonEmpty(raw.cwd) ?? '',
    repoRoot: nonEmpty(raw.repoRoot),
    branch: nonEmpty(raw.branch),
    headSha: nonEmpty(raw.headSha),
    treeSha: nonEmpty(raw.treeSha),
    isGitRepo: raw.isGitRepo === true,
    dirtyFiles,
    fileCount: Number.isInteger(raw.fileCount) && raw.fileCount >= 0 ? raw.fileCount : dirtyFiles.length,
    turn: Number.isInteger(raw.turn) && raw.turn >= 0 ? raw.turn : 0,
    step: Number.isInteger(raw.step) && raw.step >= 0 ? raw.step : 0,
    seq: Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : null,
    label: typeof raw.label === 'string' ? raw.label.slice(0, MAX_LABEL_LEN) : '',
    auto: raw.auto === true,
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? Math.floor(raw.createdAt) : 0,
  }
}

export class CheckpointEngine {
  #checkpointsPath
  #maxEntries
  #maxDiffBytes
  #timeoutMs
  #now
  #home
  #logger
  #entries = null
  #writeQueue = Promise.resolve()

  constructor(options = {}) {
    const opts = isObject(options) ? options : {}
    this.#home = opts.home
    this.#checkpointsPath = nonEmpty(opts.checkpointsPath)
      ?? fleetDataPath('checkpoints.json', { env: opts.env, home: opts.home })
    this.#maxEntries = Number.isInteger(opts.maxEntries) && opts.maxEntries > 0
      ? opts.maxEntries
      : DEFAULT_MAX_ENTRIES
    this.#maxDiffBytes = Number.isInteger(opts.maxDiffBytes) && opts.maxDiffBytes > 0
      ? opts.maxDiffBytes
      : DEFAULT_MAX_DIFF_BYTES
    this.#timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? Math.floor(opts.timeoutMs)
      : DEFAULT_TIMEOUT_MS
    this.#now = typeof opts.now === 'function' ? opts.now : () => Date.now()
    this.#logger = opts.logger ?? null
  }

  get checkpointsPath() {
    return this.#checkpointsPath
  }

  get maxEntries() {
    return this.#maxEntries
  }

  #ensureLoaded() {
    if (this.#entries !== null) return this.#entries
    this.#entries = []
    try {
      const raw = fs.readFileSync(this.#checkpointsPath, 'utf8')
      const parsed = JSON.parse(raw)
      const list = Array.isArray(parsed)
        ? parsed
        : (isObject(parsed) && Array.isArray(parsed.checkpoints) ? parsed.checkpoints : [])
      for (const item of list) {
        const normalized = normalizeCheckpointRecord(item)
        if (normalized) this.#entries.push(normalized)
      }
      if (this.#entries.length > this.#maxEntries) {
        this.#entries = this.#entries.slice(-this.#maxEntries)
      }
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.name !== 'SyntaxError') {
        this.#logger?.warn?.('checkpoint-engine: failed to load catalog: %s', String(error?.message ?? error))
      }
    }
    return this.#entries
  }

  #persistAtomic() {
    const snapshot = clone(this.#ensureLoaded())
    const targetPath = this.#checkpointsPath
    const payload = JSON.stringify({
      version: 1,
      updatedAt: this.#now(),
      checkpoints: snapshot,
    }, null, 2) + '\n'

    this.#writeQueue = this.#writeQueue
      .catch(() => {})
      .then(async () => {
        const dir = path.dirname(targetPath)
        await fsp.mkdir(dir, { recursive: true })
        const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
        try {
          await fsp.writeFile(tmpPath, payload, 'utf8')
          await fsp.rename(tmpPath, targetPath)
        } catch (error) {
          await fsp.rm(tmpPath, { force: true }).catch(() => {})
          throw error
        }
      })
    return this.#writeQueue
  }

  /**
   * Capture an immutable Git tree SHA of the current working tree using a temporary
   * `GIT_INDEX_FILE` (zero mutation to user `.git/index`, `HEAD`, or `git stash`).
   */
  async #captureWorkingTreeSha(repoRoot, hasHead) {
    const tmpIndex = makeTempIndexPath()
    const env = { GIT_INDEX_FILE: tmpIndex }
    try {
      if (hasHead) {
        const readRes = await runGit(['read-tree', 'HEAD'], {
          cwd: repoRoot,
          env,
          timeoutMs: this.#timeoutMs,
        })
        if (!readRes.ok) {
          return { ok: false, treeSha: null, stderr: readRes.stderr }
        }
      }
      const addRes = await runGit(['add', '-A'], {
        cwd: repoRoot,
        env,
        timeoutMs: this.#timeoutMs,
      })
      if (!addRes.ok) {
        return { ok: false, treeSha: null, stderr: addRes.stderr }
      }
      const writeRes = await runGit(['write-tree'], {
        cwd: repoRoot,
        env,
        timeoutMs: this.#timeoutMs,
      })
      const sha = writeRes.stdout.trim()
      if (!writeRes.ok || !SAFE_TREE_SHA_RE.test(sha)) {
        return { ok: false, treeSha: null, stderr: writeRes.stderr || 'git write-tree failed' }
      }
      return { ok: true, treeSha: sha, stderr: '' }
    } finally {
      await cleanupTempIndex(tmpIndex)
    }
  }

  async createCheckpoint({
    sessionId = null,
    paneId = null,
    cwd,
    turn = 0,
    step = 0,
    seq = null,
    label = '',
    auto = false,
    deduplicate = false,
  } = {}) {
    const resolvedCwd = normalizePathSafe(cwd, this.#home)
    if (!resolvedCwd) {
      return { ok: false, status: 400, reason: 'invalid-cwd', message: 'cwd 必须为有效的目录路径' }
    }
    let dirStat
    try {
      dirStat = await fsp.stat(resolvedCwd)
    } catch {
      return { ok: false, status: 400, reason: 'invalid-cwd', message: `目录不存在：${resolvedCwd}` }
    }
    if (!dirStat.isDirectory()) {
      return { ok: false, status: 400, reason: 'invalid-cwd', message: `路径不是目录：${resolvedCwd}` }
    }

    let realCwd = resolvedCwd
    try {
      realCwd = await fsp.realpath(resolvedCwd)
    } catch { /* fall back to resolvedCwd */ }

    let isGitRepo = false
    let repoRoot = null
    let branch = null
    let headSha = null
    let treeSha = null
    let dirtyFiles = []

    const topRes = await runGit(['--no-optional-locks', 'rev-parse', '--show-toplevel'], {
      cwd: realCwd,
      timeoutMs: this.#timeoutMs,
    })
    if (topRes.ok && topRes.stdout.trim()) {
      isGitRepo = true
      const rawRoot = path.resolve(topRes.stdout.trim())
      try {
        repoRoot = await fsp.realpath(rawRoot)
      } catch {
        repoRoot = rawRoot
      }

      const [headRes, branchRes, statusRes] = await Promise.all([
        runGit(['--no-optional-locks', 'rev-parse', 'HEAD'], { cwd: repoRoot, timeoutMs: this.#timeoutMs }),
        runGit(['--no-optional-locks', 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoRoot, timeoutMs: this.#timeoutMs }),
        runGit(['--no-optional-locks', 'status', '--porcelain', '-uall'], { cwd: repoRoot, timeoutMs: this.#timeoutMs }),
      ])

      headSha = headRes.ok && SAFE_TREE_SHA_RE.test(headRes.stdout.trim()) ? headRes.stdout.trim() : null
      branch = branchRes.ok && branchRes.stdout.trim() ? branchRes.stdout.trim() : null
      dirtyFiles = statusRes.ok ? parsePorcelainDirtyFiles(statusRes.stdout) : []

      const captured = await this.#captureWorkingTreeSha(repoRoot, Boolean(headSha))
      if (captured.ok) {
        treeSha = captured.treeSha
      }
    }

    const nowMs = Math.floor(Number(this.#now()) || Date.now())
    const cleanTurn = Number.isFinite(Number(turn)) ? Math.max(0, Math.trunc(Number(turn))) : 0
    const cleanStep = Number.isFinite(Number(step)) ? Math.max(0, Math.trunc(Number(step))) : 0
    const cleanSeq = seq !== undefined && seq !== null && Number.isFinite(Number(seq))
      ? Math.max(0, Math.trunc(Number(seq)))
      : null
    const cleanLabel = typeof label === 'string' ? label.trim().slice(0, MAX_LABEL_LEN) : ''

    const cleanSessionId = nonEmpty(sessionId)
    const entries = this.#ensureLoaded()

    if (deduplicate && isGitRepo && treeSha) {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const prev = entries[i]
        const sameScope = cleanSessionId
          ? (prev.sessionId === cleanSessionId && prev.repoRoot === repoRoot)
          : (prev.repoRoot === repoRoot)
        if (!sameScope) continue
        if (prev.treeSha && prev.treeSha === treeSha) {
          return { ok: true, deduplicated: true, checkpoint: clone(prev) }
        }
        break
      }
    }

    const checkpoint = {
      id: `cp-${nowMs.toString(36)}-${crypto.randomBytes(4).toString('hex')}`,
      sessionId: cleanSessionId,
      paneId: nonEmpty(paneId),
      cwd: realCwd,
      repoRoot,
      branch,
      headSha,
      treeSha,
      isGitRepo,
      dirtyFiles,
      fileCount: dirtyFiles.length,
      turn: cleanTurn,
      step: cleanStep,
      seq: cleanSeq,
      label: cleanLabel,
      auto: auto === true,
      createdAt: nowMs,
    }

    entries.push(checkpoint)
    if (entries.length > this.#maxEntries) {
      entries.splice(0, entries.length - this.#maxEntries)
    }
    await this.#persistAtomic()

    return { ok: true, checkpoint: clone(checkpoint) }
  }

  getCheckpoint(checkpointId) {
    const cleanId = nonEmpty(checkpointId)
    if (!cleanId) return null
    const entries = this.#ensureLoaded()
    const found = entries.find((item) => item.id === cleanId)
    return found ? clone(found) : null
  }

  listCheckpoints({ sessionId = null, paneId = null, cwd = null, limit = 50 } = {}) {
    const entries = this.#ensureLoaded()
    const sidFilter = nonEmpty(sessionId)
    const bareSidFilter = sidFilter ? sidFilter.replace(/^(?:dsh|acp):/i, '') : null
    const paneFilter = nonEmpty(paneId)
    const cwdFilter = cwd ? normalizePathSafe(cwd, this.#home) : null
    let realCwdFilter = cwdFilter
    if (cwdFilter) {
      try { realCwdFilter = fs.realpathSync(cwdFilter) } catch { /* ignore */ }
    }
    const maxLimit = Number.isInteger(Number(limit)) && Number(limit) > 0
      ? Math.min(Number(limit), this.#maxEntries)
      : 50

    const matched = []
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const cp = entries[i]
      if (sidFilter) {
        const cpSid = cp.sessionId ?? ''
        const cpBare = cpSid.replace(/^(?:dsh|acp):/i, '')
        if (cpSid !== sidFilter && cpBare !== bareSidFilter) continue
      }
      if (paneFilter && cp.paneId !== paneFilter) continue
      if (cwdFilter) {
        const matchesCwd = cp.cwd === cwdFilter
          || cp.cwd === realCwdFilter
          || (cp.repoRoot && (cp.repoRoot === cwdFilter || cp.repoRoot === realCwdFilter))
        if (!matchesCwd) continue
      }
      matched.push({ cp, order: i })
    }

    matched.sort((a, b) => (b.cp.createdAt - a.cp.createdAt) || (b.order - a.order))
    return matched.slice(0, maxLimit).map((item) => clone(item.cp))
  }

  async diffCheckpoint(checkpointId, { against = 'working-tree' } = {}) {
    const checkpoint = this.getCheckpoint(checkpointId)
    if (!checkpoint) {
      return {
        ok: false,
        status: 404,
        reason: 'checkpoint-not-found',
        message: `未找到快照：${String(checkpointId ?? '')}`,
      }
    }
    if (!checkpoint.isGitRepo || !checkpoint.treeSha || !checkpoint.repoRoot) {
      return {
        ok: false,
        status: 400,
        reason: 'not-git-checkpoint',
        checkpointId: checkpoint.id,
        message: '该快照不是 Git 仓库快照，无法生成 Diff',
      }
    }
    if (!SAFE_TREE_SHA_RE.test(checkpoint.treeSha)) {
      return {
        ok: false,
        status: 400,
        reason: 'invalid-tree-sha',
        checkpointId: checkpoint.id,
        message: '快照 treeSha 无效',
      }
    }

    const target = nonEmpty(against) ?? 'working-tree'
    let toTreeSha = null
    let diffArgsBase = null

    if (target === 'working-tree') {
      const headCheck = await runGit(['--no-optional-locks', 'rev-parse', 'HEAD'], {
        cwd: checkpoint.repoRoot,
        timeoutMs: this.#timeoutMs,
      })
      const liveCapture = await this.#captureWorkingTreeSha(checkpoint.repoRoot, headCheck.ok)
      if (liveCapture.ok && liveCapture.treeSha) {
        toTreeSha = liveCapture.treeSha
        diffArgsBase = [checkpoint.treeSha, toTreeSha]
      } else {
        diffArgsBase = [checkpoint.treeSha]
      }
    } else if (target === 'HEAD') {
      const headRes = await runGit(['--no-optional-locks', 'rev-parse', 'HEAD'], {
        cwd: checkpoint.repoRoot,
        timeoutMs: this.#timeoutMs,
      })
      if (!headRes.ok || !SAFE_TREE_SHA_RE.test(headRes.stdout.trim())) {
        return {
          ok: false,
          status: 400,
          reason: 'head-unavailable',
          checkpointId: checkpoint.id,
          message: '当前仓库无有效 HEAD 提交',
        }
      }
      toTreeSha = headRes.stdout.trim()
      diffArgsBase = [checkpoint.treeSha, toTreeSha]
    } else {
      const other = this.getCheckpoint(target)
      if (!other) {
        return {
          ok: false,
          status: 404,
          reason: 'target-not-found',
          checkpointId: checkpoint.id,
          against: target,
          message: `未找到对比快照：${target}`,
        }
      }
      if (!other.isGitRepo || !other.treeSha || !SAFE_TREE_SHA_RE.test(other.treeSha)) {
        return {
          ok: false,
          status: 400,
          reason: 'not-git-checkpoint',
          checkpointId: checkpoint.id,
          against: target,
          message: `对比快照 ${target} 不包含有效的 Git treeSha`,
        }
      }
      toTreeSha = other.treeSha
      diffArgsBase = [checkpoint.treeSha, toTreeSha]
    }

    const [statRes, diffRes] = await Promise.all([
      runGit(['--no-optional-locks', 'diff', '--no-ext-diff', '--stat', ...diffArgsBase], {
        cwd: checkpoint.repoRoot,
        timeoutMs: this.#timeoutMs,
        maxBytes: DEFAULT_MAX_META_BYTES,
      }),
      runGit(['--no-optional-locks', 'diff', '--no-ext-diff', ...diffArgsBase], {
        cwd: checkpoint.repoRoot,
        timeoutMs: this.#timeoutMs,
        maxBytes: this.#maxDiffBytes,
      }),
    ])

    if (!diffRes.ok && !diffRes.truncated) {
      return {
        ok: false,
        status: 500,
        reason: 'diff-failed',
        checkpointId: checkpoint.id,
        message: diffRes.stderr.trim() || 'git diff 执行失败',
      }
    }

    const statText = statRes.ok ? statRes.stdout.trimEnd() : ''
    const parsedStat = parseDiffStat(statText)
    const diffText = diffRes.stdout
    const structuredFiles = parseStructuredGitDiff(diffText)
    return {
      ok: true,
      checkpointId: checkpoint.id,
      against: target,
      fromTreeSha: checkpoint.treeSha,
      toTreeSha,
      stat: statText,
      diff: diffText,
      truncated: Boolean(diffRes.truncated),
      bytes: Buffer.byteLength(diffText, 'utf8'),
      maxBytes: this.#maxDiffBytes,
      files: parsedStat.files,
      structuredFiles,
      summary: {
        filesChanged: parsedStat.filesChanged,
        insertions: parsedStat.insertions,
        deletions: parsedStat.deletions,
      },
    }
  }

  async restoreCheckpoint(checkpointId, { confirm = false, createSafetyBackup = true } = {}) {
    if (confirm !== true) {
      return {
        ok: false,
        status: 400,
        reason: 'confirm-required',
        message: '回滚快照需要显式确认（confirm: true）',
      }
    }

    const checkpoint = this.getCheckpoint(checkpointId)
    if (!checkpoint) {
      return {
        ok: false,
        status: 404,
        reason: 'checkpoint-not-found',
        message: `未找到快照：${String(checkpointId ?? '')}`,
      }
    }
    if (!checkpoint.isGitRepo || !checkpoint.treeSha || !checkpoint.repoRoot) {
      return {
        ok: false,
        status: 400,
        reason: 'not-git-checkpoint',
        checkpointId: checkpoint.id,
        message: '该快照不包含 Git 树对象，无法执行文件回滚',
      }
    }
    if (!SAFE_TREE_SHA_RE.test(checkpoint.treeSha)) {
      return {
        ok: false,
        status: 400,
        reason: 'invalid-tree-sha',
        checkpointId: checkpoint.id,
        message: '快照 treeSha 无效',
      }
    }

    let safetyBackup = null
    if (createSafetyBackup !== false) {
      const backupRes = await this.createCheckpoint({
        sessionId: checkpoint.sessionId,
        paneId: checkpoint.paneId,
        cwd: checkpoint.cwd || checkpoint.repoRoot,
        turn: checkpoint.turn,
        step: checkpoint.step,
        seq: checkpoint.seq,
        label: 'pre-restore safety backup',
      })
      if (backupRes.ok) {
        safetyBackup = backupRes.checkpoint
      }
    }

    // Use a temporary GIT_INDEX_FILE so `git checkout <treeSha> -- .` restores files
    // directly into the working tree without mutating user `.git/index` or `HEAD`.
    const tmpIndex = makeTempIndexPath()
    let restoreRes
    try {
      restoreRes = await runGit(['checkout', checkpoint.treeSha, '--', '.'], {
        cwd: checkpoint.repoRoot,
        env: { GIT_INDEX_FILE: tmpIndex },
        timeoutMs: this.#timeoutMs,
      })
    } finally {
      await cleanupTempIndex(tmpIndex)
    }

    if (!restoreRes.ok) {
      return {
        ok: false,
        status: 500,
        reason: 'restore-failed',
        checkpointId: checkpoint.id,
        message: restoreRes.stderr.trim() || 'git checkout 回滚失败',
        safetyBackup,
      }
    }

    return {
      ok: true,
      restored: checkpoint,
      safetyBackup,
    }
  }
}
