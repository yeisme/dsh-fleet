/**
 * Finds the transcript file behind a herdr agent session, and decides whether it may be read at all.
 *
 * SECURITY. `session.value` is where herdr says the transcript is, and herdr only repeats what the process inside the
 * pane told it (any process can call `pane.report_agent` with an arbitrary `agent_session_path`). So the value is
 * untrusted: left alone it would turn this module into "read any .jsonl the user can read". Every read therefore goes
 * through `confineFile`:
 *
 * - the path is folded (`..`, `.`, repeated slashes) before anything else, and must lie inside the per-kind root
 *   under `home` (compared with a trailing separator, so `sessions-evil` is not `sessions`);
 * - it must name a `.jsonl` file;
 * - it is resolved with `realpath` and the root is checked AGAIN on the resolved path, so a symlink (or a symlinked
 *   directory) cannot lead out of the root;
 * - the target must be a regular file, and the caller opens exactly the resolved path.
 *
 * Whatever fails these checks is reported as "no transcript", without saying which check failed.
 */
import nodeFs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
let sqliteDatabaseSync = undefined
function getDatabaseSync() {
  if (sqliteDatabaseSync !== undefined) return sqliteDatabaseSync
  try {
    sqliteDatabaseSync = require('node:sqlite').DatabaseSync ?? null
  } catch {
    sqliteDatabaseSync = null
  }
  return sqliteDatabaseSync
}

const NO_TRANSCRIPT = Object.freeze({ missing: 'no-transcript' })
const NOT_YET = Object.freeze({ missing: 'not-yet' })
const UNREADABLE = Object.freeze({ missing: 'unreadable' })

/** Rollouts looked at when choosing by cwd, newest-created first; a window, so a huge history costs a bounded scan. */
const ROLLOUT_SCAN = 400
/** Of those, the most recently modified ones whose head is read to learn their cwd. */
const ROLLOUT_HEADS = 40
/** The first line of a rollout (session_meta) is about 27 KB because it embeds the base instructions. */
const HEAD_BYTES = 128 * 1024
const NEWLINE = 0x0a

const metaCache = new Map()

export function transcriptRoot(kind, home) {
  // Resolved so the lexical comparison in confineFile is between two absolute, folded paths.
  const base = path.resolve(home)
  switch (kind) {
    case 'pi': return path.join(base, '.pi', 'agent', 'sessions')
    case 'claude': return path.join(base, '.claude', 'projects')
    case 'codex': return path.join(base, '.codex', 'sessions')
    case 'agy': return path.join(base, '.gemini', 'antigravity-cli', 'brain')
    default: return null
  }
}

/** Strictly inside: the root itself does not count, and the separator keeps `sessions-evil` out of `sessions`. */
export function isInside(root, candidate) {
  return candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
}

/** Flags for opening a transcript: read-only, and never through a symlink at the last path component. */
export function readOnlyFlags(fs) {
  const constants = fs.constants ?? {}
  return (constants.O_RDONLY ?? 0) | (constants.O_NOFOLLOW ?? 0)
}

/**
 * @returns {{ path: string, dev: number, ino: number } | { missing: 'no-transcript' | 'not-yet' | 'unreadable' }}
 *   `path` is the fully resolved file, `dev`/`ino` let the opener notice a swap between this check and the open.
 */
export function confineFile(fs, kind, raw, home) {
  if (typeof raw !== 'string' || raw === '' || raw.includes('\0') || !path.isAbsolute(raw)) return NO_TRANSCRIPT
  const root = transcriptRoot(kind, home)
  if (root === null) return NO_TRANSCRIPT

  const lexical = path.resolve(raw)
  let realRoot = null
  try { realRoot = fs.realpathSync(root) } catch { /* no such root yet */ }
  // A caller may hand over the already resolved form of a symlinked root (a relocated ~/.claude, say).
  if (!isInside(root, lexical) && !(realRoot !== null && isInside(realRoot, lexical))) return NO_TRANSCRIPT
  if (!lexical.endsWith('.jsonl')) return NO_TRANSCRIPT

  let real
  try {
    real = fs.realpathSync(lexical)
  } catch (error) {
    return classify(fs, error, lexical, realRoot)
  }
  if (realRoot === null || !isInside(realRoot, real)) return NO_TRANSCRIPT
  if (!real.endsWith('.jsonl')) return NO_TRANSCRIPT

  let stat
  try { stat = fs.statSync(real) } catch { return UNREADABLE }
  if (!stat.isFile()) return UNREADABLE
  return { path: real, dev: stat.dev, ino: stat.ino }
}

function classify(fs, error, lexical, realRoot) {
  switch (error?.code) {
    case 'ENOENT': {
      // "Not there yet" must not become a way to ask about places outside the root: if the directory the file would be
      // in exists, it has to resolve inside the root too.
      try {
        const parent = fs.realpathSync(path.dirname(lexical))
        if (realRoot === null || (parent !== realRoot && !isInside(realRoot, parent))) return NO_TRANSCRIPT
      } catch { /* the directory is not there yet either */ }
      return NOT_YET
    }
    case 'ENOTDIR':
    case 'ENAMETOOLONG':
    case 'ELOOP':
      return NO_TRANSCRIPT
    default:
      // EACCES and anything else: something is there (or may be) but it cannot be used.
      return UNREADABLE
  }
}

/** A value with a path separator is a path (possibly relative to the pane's cwd); anything else is a session id. */
const isPathLike = (value) => /[\\/]/.test(value)

/**
 * @param {{ kind: 'pi' | 'claude' | 'codex', session: object | null, cwd: string | null, home: string, fs: object }} input
 */
export function locate({ kind, session, cwd, home, fs }) {
  const value = typeof session?.value === 'string' ? session.value : ''
  const directory = normalizeDirectoryPath(cwd)
  if (value === '') return discover(fs, kind, { cwd: directory, home, id: null })
  if (isPathLike(value)) {
    // herdr reports a relative path against the pane's cwd; either way the result is confined below.
    const absolute = path.isAbsolute(value) ? value : directory === null ? null : path.resolve(directory, value)
    return absolute === null ? NO_TRANSCRIPT : confineFile(fs, kind, absolute, home)
  }
  return discover(fs, kind, { cwd: directory, home, id: value })
}

/**
 * Without a path from herdr the file is found by the pane's cwd; with a session id, by the file that carries the id.
 * An id that matches nothing is "no transcript", never "the newest file", which could be another session's.
 */
function discover(fs, kind, { cwd, home, id }) {
  if (cwd === null && id === null) return NO_TRANSCRIPT
  const root = transcriptRoot(kind, home)
  if (root === null) return NO_TRANSCRIPT
  let best = null
  if (kind === 'codex') best = discoverCodex(fs, root, cwd, id, home)
  else if (kind === 'agy') best = discoverAgy(fs, root, cwd, id, home)
  else for (const dir of projectDirs(kind, root, cwd)) best = newer(best, newestJsonl(fs, dir, id))
  if (best === null) return NO_TRANSCRIPT
  return typeof best === 'string' ? confineFile(fs, kind, best, home) : confineFile(fs, kind, best.file, home)
}

const newer = (a, b) => (a === null || (b !== null && (b.mtimeMs > a.mtimeMs || (b.mtimeMs === a.mtimeMs && b.name > a.name))) ? b : a)

/** The directories that can hold this cwd's sessions. The names are encodings of the cwd and contain no separators. */
function projectDirs(kind, root, cwd) {
  if (cwd === null) return []
  if (kind === 'pi') return [path.join(root, `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`)]
  // Claude Code turns every non-alphanumeric into a dash; older builds only did it for separators. Try both.
  return [...new Set([cwd.replace(/[^A-Za-z0-9]/g, '-'), cwd.replace(/[/\\]/g, '-')])].map((name) => path.join(root, name))
}

function newestJsonl(fs, dir, id) {
  let names
  try { names = fs.readdirSync(dir) } catch { return null }
  let best = null
  for (const name of names) {
    if (!name.endsWith('.jsonl') || (id !== null && !name.includes(id))) continue
    const file = path.join(dir, name)
    let stat
    try { stat = fs.statSync(file) } catch { continue }
    if (stat.isFile()) best = newer(best, { file, name, mtimeMs: stat.mtimeMs })
  }
  return best
}

/* ----------------------------------------------------------------------------------------------- Codex */

const sortedNames = (fs, dir, pattern) => {
  try { return fs.readdirSync(dir).filter((name) => pattern.test(name)).sort().reverse() } catch { return [] }
}

/** Rollout files, newest-created first (the names start with their timestamp, so name order is time order). */
function listRollouts(fs, root, limit) {
  const found = []
  for (const year of sortedNames(fs, root, /^\d{4}$/)) {
    for (const month of sortedNames(fs, path.join(root, year), /^\d{2}$/)) {
      for (const day of sortedNames(fs, path.join(root, year, month), /^\d{2}$/)) {
        const dir = path.join(root, year, month, day)
        for (const name of sortedNames(fs, dir, /^rollout-.*\.jsonl$/)) {
          found.push(path.join(dir, name))
          if (found.length >= limit) return found
        }
      }
    }
  }
  return found
}

/**
 * A rollout does not say where it belongs in its name or directory: the cwd is inside the file, in its first line.
 * So the choice is by that cwd (the orchestrator this was adapted from took the newest rollout of anyone), among the
 * most recently modified rollouts. Rollouts of spawned sub-agents carry the parent's cwd and are not the pane's own.
 */
function discoverCodex(fs, root, cwd, id, home) {
  const files = listRollouts(fs, root, ROLLOUT_SCAN)
  if (id !== null) {
    const hit = files.find((file) => path.basename(file).includes(id))
    return hit ?? null
  }
  const candidates = []
  for (const file of files) {
    try { candidates.push({ file, mtimeMs: fs.statSync(file).mtimeMs }) } catch { /* vanished or dangling */ }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.file < b.file ? 1 : -1))
  for (const candidate of candidates.slice(0, ROLLOUT_HEADS)) {
    // Confine before reading even the head: a symlinked rollout must not be opened just to learn its cwd.
    const confined = confineFile(fs, 'codex', candidate.file, home)
    if (confined.path === undefined) continue
    const meta = sessionMeta(fs, confined.path)
    if (meta !== null && !meta.subAgent && sameDirectory(fs, meta.cwd, cwd)) return confined.path
  }
  return null
}

/** The head of a rollout never changes once written, so one read per (file, size, mtime) is enough. */
function sessionMeta(fs, file) {
  let stat
  try { stat = fs.statSync(file) } catch { return null }
  const key = `${file}\0${stat.size}\0${stat.mtimeMs}`
  if (metaCache.has(key)) return metaCache.get(key)
  let meta = null
  let fd
  try {
    fd = fs.openSync(file, readOnlyFlags(fs))
    const buffer = Buffer.alloc(Math.min(HEAD_BYTES, stat.size))
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0)
    const end = buffer.subarray(0, bytes).indexOf(NEWLINE)
    if (end > 0) {
      const record = JSON.parse(buffer.toString('utf8', 0, end))
      if (record?.type === 'session_meta' && record.payload !== null && typeof record.payload === 'object') {
        meta = { cwd: typeof record.payload.cwd === 'string' ? record.payload.cwd : '', subAgent: typeof record.payload.parent_thread_id === 'string' }
      }
    }
  } catch { /* unreadable or not a rollout: it simply does not match */ } finally {
    if (fd !== undefined) try { fs.closeSync(fd) } catch { /* nothing to do */ }
  }
  if (metaCache.size >= 512) metaCache.clear()
  metaCache.set(key, meta)
  return meta
}

/** Normalize a directory path or `file://` URI, decoding percent-encoding and stripping trailing slashes. */
function normalizeDirectoryPath(raw) {
  if (typeof raw !== 'string') return null
  let trimmed = raw.trim()
  if (trimmed === '' || trimmed.includes('\0')) return null
  if (/^file:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed)
      trimmed = decodeURIComponent(url.pathname)
    } catch {
      const stripped = trimmed.replace(/^file:\/\//i, '')
      try {
        trimmed = decodeURIComponent(stripped)
      } catch {
        trimmed = stripped
      }
    }
  }
  trimmed = trimmed.replace(/\/+$/, '') || (trimmed.startsWith('/') ? '/' : '')
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : null
}

/** cwd strings can differ by spelling (`/tmp` and `/private/tmp`), `file://` prefix, trailing slash, or symlinks. */
function sameDirectory(fs, recorded, cwd) {
  const a = normalizeDirectoryPath(recorded)
  const b = normalizeDirectoryPath(cwd)
  if (a === null || b === null) return false
  if (a === b) return true
  let realA = a
  let realB = b
  try { realA = fs.realpathSync(a) } catch { /* keep lexical */ }
  try { realB = fs.realpathSync(b) } catch { /* keep lexical */ }
  return path.resolve(realA) === path.resolve(realB)
}

/* ------------------------------------------------------------------------------------- Antigravity CLI */

const AGY_HEAD_LINES = 6
const AGY_CWD_LINE = /(?:Command Working Directory|Active Workspaces):\s*(?:\n-\s*)?((?:file:\/\/|\/)[^\r\n]+)/i
const AGY_ACTIVE_WORKSPACES_BLOCK = /Active Workspaces:\s*\n((?:-\s*(?:file:\/\/|\/)[^\r\n]+\r?\n?)+)/i

/**
 * Antigravity CLI sessions live at `<home>/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`.
 * An explicit id matches `<id>` directly (or a brain dir whose name contains `id`); otherwise the newest transcript
 * whose head records a cwd/workspace matching `cwd` is chosen. Every candidate is confined before its head is read.
 */
function discoverAgy(fs, root, cwd, id, home) {
  if (id !== null) {
    if (id === '.' || id === '..' || id.includes('\0')) return null
    const direct = path.join(root, id, '.system_generated', 'logs', 'transcript.jsonl')
    if (confineFile(fs, 'agy', direct, home).path !== undefined) return direct
    let names
    try { names = fs.readdirSync(root) } catch { return null }
    let best = null
    for (const name of names) {
      if (!name.includes(id)) continue
      const file = path.join(root, name, '.system_generated', 'logs', 'transcript.jsonl')
      let stat
      try { stat = fs.statSync(file) } catch { continue }
      if (stat.isFile()) best = newer(best, { file, name, mtimeMs: stat.mtimeMs })
    }
    return best
  }

  // Fast path: Antigravity CLI records top-level conversation_id -> workspace_uris in
  // `<home>/.gemini/antigravity-cli/conversation_summaries.db` (transcript.jsonl itself omits cwd).
  if (cwd !== null && fs === nodeFs) {
    const fromDb = discoverAgyFromDb(fs, root, cwd, home)
    if (fromDb !== null) return fromDb
  }

  let names
  try { names = fs.readdirSync(root) } catch { return null }
  const candidates = []
  for (const name of names) {
    const file = path.join(root, name, '.system_generated', 'logs', 'transcript.jsonl')
    try {
      const stat = fs.statSync(file)
      if (stat.isFile()) candidates.push({ file, mtimeMs: stat.mtimeMs })
    } catch { /* missing or unreadable */ }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.file < b.file ? 1 : -1))
  for (const candidate of candidates.slice(0, ROLLOUT_HEADS)) {
    // Confine before reading even the head: a symlinked transcript must not be opened just to learn its cwd.
    const confined = confineFile(fs, 'agy', candidate.file, home)
    if (confined.path === undefined) continue
    const cwds = agyCwds(fs, confined.path)
    if (cwds.some((recorded) => sameDirectory(fs, recorded, cwd))) return confined.path
  }
  return null
}

function parseWorkspaceUriPath(raw) {
  return normalizeDirectoryPath(raw)
}

/**
 * Look up the newest top-level Antigravity CLI session matching `cwd` from its confined
 * `conversation_summaries.db` index. Returns a confined transcript path or `null`.
 */
function discoverAgyFromDb(fs, root, cwd, home) {
  const DatabaseSync = getDatabaseSync()
  if (typeof DatabaseSync !== 'function') return null

  const cliDir = path.dirname(root)
  const dbCandidate = path.join(cliDir, 'conversation_summaries.db')
  let realCliDir
  let realDb
  try {
    realCliDir = fs.realpathSync(cliDir)
    realDb = fs.realpathSync(dbCandidate)
  } catch {
    return null
  }
  if (!isInside(realCliDir, realDb)) return null

  let dbStat
  try { dbStat = fs.statSync(realDb) } catch { return null }
  if (!dbStat.isFile()) return null

  let walSig = ''
  try {
    const walStat = fs.statSync(`${realDb}-wal`)
    if (walStat.isFile()) walSig = `${walStat.size}:${walStat.mtimeMs}`
  } catch { /* no wal file */ }

  const cacheKey = `agydb\0${realDb}\0${dbStat.size}\0${dbStat.mtimeMs}\0${walSig}`
  let entries = metaCache.get(cacheKey)
  if (entries === undefined) {
    entries = []
    let db = null
    try {
      db = new DatabaseSync(realDb, { readOnly: true })
      const rows = db.prepare(`
        SELECT conversation_id, workspace_uris
        FROM conversation_summaries
        WHERE COALESCE(parent_conversation_id, '') = ''
          AND workspace_uris IS NOT NULL
          AND workspace_uris != ''
        ORDER BY last_modified_time DESC
        LIMIT 200
      `).all()
      for (const row of rows) {
        const cid = typeof row?.conversation_id === 'string' ? row.conversation_id.trim() : ''
        if (!cid || cid === '.' || cid === '..' || cid.includes('/') || cid.includes('\\') || cid.includes('\0')) continue
        let uris
        try { uris = JSON.parse(row.workspace_uris) } catch {
          uris = typeof row.workspace_uris === 'string' && row.workspace_uris.trim() ? [row.workspace_uris.trim()] : null
        }
        const uriList = Array.isArray(uris) ? uris : (typeof uris === 'string' ? [uris] : [])
        if (uriList.length === 0) continue
        const paths = uriList.map(parseWorkspaceUriPath).filter(Boolean)
        if (paths.length > 0) entries.push({ id: cid, paths })
      }
    } catch {
      entries = []
    } finally {
      if (db !== null) {
        try { db.close() } catch { /* ignore */ }
      }
    }
    if (metaCache.size >= 512) metaCache.clear()
    metaCache.set(cacheKey, entries)
  }

  for (const entry of entries) {
    if (!entry.paths.some((recorded) => sameDirectory(fs, recorded, cwd))) continue
    const candidate = path.join(root, entry.id, '.system_generated', 'logs', 'transcript.jsonl')
    const confined = confineFile(fs, 'agy', candidate, home)
    if (confined.path !== undefined) return confined.path
  }
  return null
}

/** Extract candidate cwd/workspace paths from the head of an Antigravity CLI transcript. */
function agyCwds(fs, file) {
  let stat
  try { stat = fs.statSync(file) } catch { return [] }
  const key = `agy\0${file}\0${stat.size}\0${stat.mtimeMs}`
  if (metaCache.has(key)) return metaCache.get(key)
  const found = []
  let fd
  try {
    fd = fs.openSync(file, readOnlyFlags(fs))
    const buffer = Buffer.alloc(Math.min(HEAD_BYTES, stat.size))
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0)
    const lines = buffer.toString('utf8', 0, bytes).split(/\r?\n/).slice(0, AGY_HEAD_LINES)
    for (const line of lines) {
      if (line.trim() === '') continue
      let record
      try { record = JSON.parse(line) } catch { continue }
      if (record === null || typeof record !== 'object') continue
      const payload = record.payload !== null && typeof record.payload === 'object' ? record.payload : null
      const meta = record.metadata !== null && typeof record.metadata === 'object' ? record.metadata : null
      for (const value of [
        record.cwd, record.workspace, record.workspace_path,
        payload?.cwd, payload?.workspace, payload?.workspace_path,
        meta?.cwd, meta?.workspace, meta?.workspace_path,
      ]) {
        const normalized = normalizeDirectoryPath(value)
        if (normalized !== null && !found.includes(normalized)) found.push(normalized)
      }
      if (typeof record.content === 'string') {
        const match = AGY_CWD_LINE.exec(record.content)
        if (match) {
          const normalized = normalizeDirectoryPath(match[1])
          if (normalized !== null && !found.includes(normalized)) found.push(normalized)
        }
        const wsBlock = AGY_ACTIVE_WORKSPACES_BLOCK.exec(record.content)
        if (wsBlock) {
          for (const lineItem of wsBlock[1].split(/\r?\n/)) {
            const itemMatch = /^-\s*(\S.*)$/.exec(lineItem.trim())
            if (itemMatch) {
              const normalized = normalizeDirectoryPath(itemMatch[1])
              if (normalized !== null && !found.includes(normalized)) found.push(normalized)
            }
          }
        }
      }
      if (found.length > 0) break
    }
  } catch { /* unreadable: does not match */ } finally {
    if (fd !== undefined) try { fs.closeSync(fd) } catch { /* nothing to do */ }
  }
  if (metaCache.size >= 512) metaCache.clear()
  metaCache.set(key, found)
  return found
}
