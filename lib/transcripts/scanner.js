/**
 * Incremental local transcript scanners & deduplication for Zed-style native ACP history import.
 *
 * Scans local agent session stores using `stat` + bounded head/tail reads (zero subprocess spawns),
 * skipping files whose `file_sig` (`${size}:${mtimeMs}`) is unchanged in `history_index`.
 *
 * Supported local families:
 *  - Claude: `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl`
 *  - Codex:  `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (skips sub-agents with `parent_thread_id`)
 *  - AGY:    read-only `~/.gemini/antigravity-cli/conversation_summaries.db` (filters `parent_conversation_id = ''`)
 *            with fallback to `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`
 *  - Pi:     `~/.pi/agent/sessions/<encoded-cwd>/*.jsonl`
 */
import { createHash } from 'node:crypto'
import nodeFs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { resolveGitProjectRoot } from '../core/fleet-paths.js'
import { readFrames } from './index.js'
import { isInside, readOnlyFlags, transcriptRoot } from './locate.js'
import { mergeHistoryEntries } from '../memory/history-index.js'

const require = createRequire(import.meta.url)

const HEAD_READ_BYTES = 32 * 1024
const CODEX_HEAD_BYTES = 128 * 1024
const TAIL_READ_BYTES = 16 * 1024
const UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i

let cachedDatabaseSync = undefined
function getDatabaseSync() {
  if (cachedDatabaseSync !== undefined) return cachedDatabaseSync
  try {
    cachedDatabaseSync = require('node:sqlite').DatabaseSync ?? null
  } catch {
    cachedDatabaseSync = null
  }
  return cachedDatabaseSync
}

function safeRealpath(fs, target) {
  if (typeof target !== 'string' || target.trim() === '') return null
  const clean = normalizeDirPath(target)
  if (!clean) return null
  try {
    return fs.realpathSync(clean)
  } catch {
    return clean
  }
}

export function normalizeDirPath(raw) {
  if (typeof raw !== 'string') return null
  let trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\0')) return null
  if (/^file:\/\//i.test(trimmed)) {
    try {
      trimmed = decodeURIComponent(new URL(trimmed).pathname)
    } catch {
      trimmed = trimmed.replace(/^file:\/\//i, '')
    }
  }
  trimmed = trimmed.replace(/\/+$/, '') || (trimmed.startsWith('/') ? '/' : '')
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : null
}

export function sameDirectory(a, b, { fs = nodeFs } = {}) {
  const normA = normalizeDirPath(a)
  const normB = normalizeDirPath(b)
  if (!normA || !normB) return false
  if (normA === normB) return true
  return safeRealpath(fs, normA) === safeRealpath(fs, normB)
}

export function resolveProjectRootForCwd(cwd, { fs = nodeFs, cache = null } = {}) {
  const real = safeRealpath(fs, cwd)
  if (!real) return null
  if (cache && cache.has(real)) return cache.get(real)
  const gitRoot = resolveGitProjectRoot(real)?.projectPath || null
  const result = gitRoot ? (safeRealpath(fs, gitRoot) ?? gitRoot) : real
  if (cache) cache.set(real, result)
  return result
}

export function matchesWorkspace(entry, workspacePath, { fs = nodeFs, rootCache = null } = {}) {
  if (!workspacePath) return true
  const targetRoot = resolveProjectRootForCwd(workspacePath, { fs, cache: rootCache })
  if (!targetRoot) return true
  if (entry?.projectRoot && sameDirectory(entry.projectRoot, targetRoot, { fs })) return true
  if (entry?.cwd) {
    if (sameDirectory(entry.cwd, workspacePath, { fs })) return true
    const entryRoot = resolveProjectRootForCwd(entry.cwd, { fs, cache: rootCache })
    if (entryRoot && sameDirectory(entryRoot, targetRoot, { fs })) return true
  }
  return false
}

/**
 * Compute secondary deduplication fingerprint:
 * `sha1(family | realpath(cwd) | firstUser512 | floor(createdAt/120s))`
 */
export function computeHistoryFingerprint({ family, cwd, firstUser = '', createdAt = 0, fs = nodeFs } = {}) {
  const normFamily = String(family ?? '').trim().toLowerCase()
  const normCwd = safeRealpath(fs, cwd) ?? ''
  const normFirst = String(firstUser ?? '').replace(/\s+/g, ' ').trim().slice(0, 512)
  const ts = Number.isFinite(Number(createdAt)) ? Number(createdAt) : 0
  const bucket = Math.floor(ts / 120_000)
  if (!normFamily || (!normCwd && !normFirst)) return null
  return createHash('sha1')
    .update(`${normFamily}|${normCwd}|${normFirst}|${bucket}`)
    .digest('hex')
}

export function makeFileSig(stat) {
  if (!stat) return null
  return `${Number(stat.size ?? 0)}:${Math.trunc(Number(stat.mtimeMs ?? 0))}`
}

function readHeadAndTail(fs, filePath, stat, headBytes = HEAD_READ_BYTES) {
  let fd
  try {
    fd = fs.openSync(filePath, readOnlyFlags(fs))
    const size = Number(stat.size ?? 0)
    if (size <= 0) return { head: '', tail: '' }
    const headLen = Math.min(size, headBytes)
    const headBuf = Buffer.allocUnsafe(headLen)
    const hRead = fs.readSync(fd, headBuf, 0, headLen, 0)
    const head = headBuf.toString('utf8', 0, hRead)
    let tail = ''
    if (size > headLen) {
      const tailLen = Math.min(size - headLen, TAIL_READ_BYTES)
      const tailBuf = Buffer.allocUnsafe(tailLen)
      const tRead = fs.readSync(fd, tailBuf, 0, tailLen, size - tailLen)
      tail = tailBuf.toString('utf8', 0, tRead)
    }
    return { head, tail }
  } catch {
    return { head: '', tail: '' }
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
  }
}

function extractTextContent(content) {
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    const parts = []
    for (const part of content) {
      if (typeof part === 'string') parts.push(part)
      else if (part && typeof part === 'object' && typeof part.text === 'string') parts.push(part.text)
    }
    return parts.join('\n').trim()
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') {
    return content.text.trim()
  }
  return ''
}

function parseJsonLines(text) {
  if (!text) return []
  const out = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || !trimmed.startsWith('{')) continue
    try {
      out.push(JSON.parse(trimmed))
    } catch { /* partial/truncated line */ }
  }
  return out
}

function parseTimestampMs(raw, fallback) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? Math.trunc(raw) : Math.trunc(raw * 1000)
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function deriveTitle(explicitTitle, firstUser, fallbackId) {
  const cleanTitle = typeof explicitTitle === 'string' ? explicitTitle.replace(/\s+/g, ' ').trim() : ''
  if (cleanTitle) return cleanTitle.slice(0, 200)
  const cleanUser = typeof firstUser === 'string' ? firstUser.replace(/\s+/g, ' ').trim() : ''
  if (cleanUser) return cleanUser.slice(0, 120)
  return String(fallbackId ?? 'Session').slice(0, 120)
}

/* ------------------------------------------------------------------------------------------------ Claude */

export function scanClaudeTranscripts({
  home = os.homedir(),
  fs = nodeFs,
  existingSigs = new Map(),
  rootCache = new Map(),
  maxFiles = 5000,
} = {}) {
  const root = transcriptRoot('claude', home)
  const entries = []
  let skipped = 0
  let scanned = 0
  let projectDirNames
  try {
    projectDirNames = fs.readdirSync(root)
  } catch {
    return { entries, skipped, scanned }
  }

  for (const dirName of projectDirNames) {
    if (scanned + skipped >= maxFiles) break
    const projectDir = path.join(root, dirName)
    let files
    try {
      files = fs.readdirSync(projectDir)
    } catch {
      continue
    }
    for (const fileName of files) {
      if (scanned + skipped >= maxFiles) break
      if (!fileName.endsWith('.jsonl')) continue
      const filePath = path.join(projectDir, fileName)
      let stat
      try {
        stat = fs.statSync(filePath)
      } catch {
        continue
      }
      if (!stat.isFile()) continue
      const fileSig = makeFileSig(stat)
      const prev = existingSigs.get(filePath)
      if (prev && prev.fileSig === fileSig) {
        skipped += 1
        continue
      }
      scanned += 1
      const { head, tail } = readHeadAndTail(fs, filePath, stat, HEAD_READ_BYTES)
      const headRecs = parseJsonLines(head)
      const tailRecs = parseJsonLines(tail)

      const fileUuid = UUID_RE.exec(fileName)?.[1] ?? path.basename(fileName, '.jsonl')
      let sessionId = fileUuid
      let cwd = null
      let title = ''
      let firstUser = ''
      let lastUser = ''
      let lastAssistant = ''
      let createdAt = Math.trunc(stat.birthtimeMs || stat.mtimeMs)
      const updatedAt = Math.trunc(stat.mtimeMs)
      let msgCount = 0

      for (const rec of headRecs) {
        if (!cwd && typeof rec.cwd === 'string' && rec.cwd.trim() !== '') cwd = rec.cwd.trim()
        if (typeof rec.sessionId === 'string' && rec.sessionId.trim() !== '') sessionId = rec.sessionId.trim()
        if (typeof rec.title === 'string' && rec.title.trim() !== '' && !title) title = rec.title.trim()
        if (rec.timestamp) {
          const ts = parseTimestampMs(rec.timestamp, null)
          if (ts && ts < createdAt) createdAt = ts
        }
        const role = rec.type === 'user' || rec.message?.role === 'user'
          ? 'user'
          : (rec.type === 'assistant' || rec.message?.role === 'assistant' ? 'assistant' : null)
        if (role === 'user') {
          msgCount += 1
          const t = extractTextContent(rec.message?.content ?? rec.content ?? rec.text)
          if (t) {
            if (!firstUser) firstUser = t
            lastUser = t
          }
        } else if (role === 'assistant') {
          msgCount += 1
          const t = extractTextContent(rec.message?.content ?? rec.content ?? rec.text)
          if (t) lastAssistant = t
        }
      }

      for (const rec of tailRecs) {
        if (!cwd && typeof rec.cwd === 'string' && rec.cwd.trim() !== '') cwd = rec.cwd.trim()
        const role = rec.type === 'user' || rec.message?.role === 'user'
          ? 'user'
          : (rec.type === 'assistant' || rec.message?.role === 'assistant' ? 'assistant' : null)
        if (role === 'user') {
          const t = extractTextContent(rec.message?.content ?? rec.content ?? rec.text)
          if (t) lastUser = t
        } else if (role === 'assistant') {
          const t = extractTextContent(rec.message?.content ?? rec.content ?? rec.text)
          if (t) lastAssistant = t
        }
      }

      const normCwd = cwd ? (safeRealpath(fs, cwd) ?? cwd) : null
      const projectRoot = normCwd ? resolveProjectRootForCwd(normCwd, { fs, cache: rootCache }) : null
      const fingerprint = computeHistoryFingerprint({ family: 'claude', cwd: normCwd, firstUser, createdAt, fs })

      entries.push({
        key: `claude:${sessionId}`,
        engine: 'claude',
        presetId: 'claude-code-acp',
        nativeSessionId: sessionId,
        cwd: normCwd,
        projectRoot,
        title: deriveTitle(title, firstUser, sessionId),
        createdAt,
        updatedAt,
        messageCount: msgCount,
        lastUser: lastUser.slice(0, 1000),
        lastAssistant: lastAssistant.slice(0, 1000),
        sources: ['transcript'],
        capabilities: { resume: 'summary' },
        transcriptPath: filePath,
        fileSig,
        fingerprint,
      })
    }
  }
  return { entries, skipped, scanned }
}

/* ------------------------------------------------------------------------------------------------- Codex */

function listCodexRolloutFiles(fs, root, limit) {
  const found = []
  const readSorted = (dir, re) => {
    try { return fs.readdirSync(dir).filter((n) => re.test(n)).sort().reverse() } catch { return [] }
  }
  for (const year of readSorted(root, /^\d{4}$/)) {
    for (const month of readSorted(path.join(root, year), /^\d{2}$/)) {
      for (const day of readSorted(path.join(root, year, month), /^\d{2}$/)) {
        const dir = path.join(root, year, month, day)
        for (const name of readSorted(dir, /^rollout-.*\.jsonl$/)) {
          found.push(path.join(dir, name))
          if (found.length >= limit) return found
        }
      }
    }
  }
  return found
}

export function scanCodexTranscripts({
  home = os.homedir(),
  fs = nodeFs,
  existingSigs = new Map(),
  rootCache = new Map(),
  maxFiles = 5000,
} = {}) {
  const root = transcriptRoot('codex', home)
  const files = listCodexRolloutFiles(fs, root, maxFiles)
  const entries = []
  let skipped = 0
  let scanned = 0

  for (const filePath of files) {
    let stat
    try { stat = fs.statSync(filePath) } catch { continue }
    if (!stat.isFile()) continue
    const fileSig = makeFileSig(stat)
    const prev = existingSigs.get(filePath)
    if (prev && prev.fileSig === fileSig) {
      skipped += 1
      continue
    }
    scanned += 1
    const { head, tail } = readHeadAndTail(fs, filePath, stat, CODEX_HEAD_BYTES)
    const headRecs = parseJsonLines(head)
    const metaRec = headRecs.find((r) => r?.type === 'session_meta' && r.payload && typeof r.payload === 'object')

    // Skip sub-agents carrying `parent_thread_id`
    if (metaRec?.payload?.parent_thread_id && String(metaRec.payload.parent_thread_id).trim() !== '') {
      continue
    }

    const fileBase = path.basename(filePath, '.jsonl')
    const sessionId = (typeof metaRec?.payload?.id === 'string' && metaRec.payload.id.trim() !== '')
      ? metaRec.payload.id.trim()
      : (UUID_RE.exec(fileBase)?.[1] ?? fileBase)
    const rawCwd = typeof metaRec?.payload?.cwd === 'string' ? metaRec.payload.cwd.trim() : null
    const createdAt = parseTimestampMs(metaRec?.payload?.timestamp ?? metaRec?.timestamp, Math.trunc(stat.birthtimeMs || stat.mtimeMs))
    const updatedAt = Math.trunc(stat.mtimeMs)

    let firstUser = ''
    let lastUser = ''
    let lastAssistant = ''
    let msgCount = 0
    for (const rec of [...headRecs, ...parseJsonLines(tail)]) {
      const payload = rec?.payload
      if (rec?.type === 'response_item' && payload?.type === 'message') {
        const text = extractTextContent(payload.content)
        if (payload.role === 'user') {
          msgCount += 1
          if (text) {
            if (!firstUser) firstUser = text
            lastUser = text
          }
        } else if (payload.role === 'assistant') {
          msgCount += 1
          if (text) lastAssistant = text
        }
      } else if (rec?.type === 'event_msg' && payload?.type === 'user_message') {
        const text = extractTextContent(payload.message ?? payload.text)
        msgCount += 1
        if (text) {
          if (!firstUser) firstUser = text
          lastUser = text
        }
      }
    }

    const normCwd = rawCwd ? (safeRealpath(fs, rawCwd) ?? rawCwd) : null
    const projectRoot = normCwd ? resolveProjectRootForCwd(normCwd, { fs, cache: rootCache }) : null
    const fingerprint = computeHistoryFingerprint({ family: 'codex', cwd: normCwd, firstUser, createdAt, fs })

    entries.push({
      key: `codex:${sessionId}`,
      engine: 'codex',
      presetId: 'codex-acp',
      nativeSessionId: sessionId,
      cwd: normCwd,
      projectRoot,
      title: deriveTitle(metaRec?.payload?.title, firstUser, sessionId),
      createdAt,
      updatedAt,
      messageCount: msgCount,
      lastUser: lastUser.slice(0, 1000),
      lastAssistant: lastAssistant.slice(0, 1000),
      sources: ['transcript'],
      capabilities: { resume: 'summary' },
      transcriptPath: filePath,
      fileSig,
      fingerprint,
    })
  }

  return { entries, skipped, scanned }
}

/* --------------------------------------------------------------------------------------------------- AGY */

export function scanAgyTranscripts({
  home = os.homedir(),
  fs = nodeFs,
  existingSigs = new Map(),
  rootCache = new Map(),
  maxFiles = 5000,
} = {}) {
  const root = transcriptRoot('agy', home)
  const entries = []
  let skipped = 0
  let scanned = 0
  const seenIds = new Set()

  // Fast path: read-only `conversation_summaries.db` filtering `COALESCE(parent_conversation_id, '') = ''`
  const DatabaseSync = getDatabaseSync()
  const cliDir = path.dirname(root)
  const dbPath = path.join(cliDir, 'conversation_summaries.db')
  if (typeof DatabaseSync === 'function' && fs === nodeFs) {
    let realCliDir = null
    let realDb = null
    try {
      realCliDir = fs.realpathSync(cliDir)
      realDb = fs.realpathSync(dbPath)
    } catch { /* missing */ }
    if (realCliDir && realDb && isInside(realCliDir, realDb)) {
      let db = null
      try {
        db = new DatabaseSync(realDb, { readOnly: true })
        const cols = db.prepare('PRAGMA table_info(conversation_summaries)').all().map((c) => String(c.name))
        const hasTitle = cols.includes('title')
        const hasSummary = cols.includes('summary')
        const hasCreated = cols.includes('created_time') || cols.includes('created_at')
        const createdCol = cols.includes('created_time') ? 'created_time' : (cols.includes('created_at') ? 'created_at' : null)
        const modifiedCol = cols.includes('last_modified_time') ? 'last_modified_time' : (cols.includes('updated_at') ? 'updated_at' : null)
        const selectCols = [
          'conversation_id',
          'workspace_uris',
          hasTitle ? 'title' : "'' AS title",
          hasSummary ? 'summary' : "'' AS summary",
          createdCol ? `${createdCol} AS created_ts` : 'NULL AS created_ts',
          modifiedCol ? `${modifiedCol} AS modified_ts` : 'NULL AS modified_ts',
        ].join(', ')
        const orderClause = modifiedCol ? `ORDER BY ${modifiedCol} DESC` : ''
        const rows = db.prepare(`
          SELECT ${selectCols}
          FROM conversation_summaries
          WHERE COALESCE(parent_conversation_id, '') = ''
          ${orderClause}
          LIMIT ?
        `).all(maxFiles)

        for (const row of rows) {
          const cid = typeof row?.conversation_id === 'string' ? row.conversation_id.trim() : ''
          if (!cid || seenIds.has(cid)) continue
          seenIds.add(cid)

          let firstCwd = null
          if (typeof row.workspace_uris === 'string' && row.workspace_uris.trim() !== '') {
            try {
              const uris = JSON.parse(row.workspace_uris)
              if (Array.isArray(uris) && uris.length > 0) firstCwd = normalizeDirPath(uris[0])
            } catch {
              firstCwd = normalizeDirPath(row.workspace_uris)
            }
          }
          const transcriptPath = path.join(root, cid, '.system_generated', 'logs', 'transcript.jsonl')
          let stat = null
          try { stat = fs.statSync(transcriptPath) } catch { stat = null }
          const fileSig = stat ? makeFileSig(stat) : `db:${cid}:${row.modified_ts ?? 0}`
          const prev = existingSigs.get(transcriptPath)
          if (prev && prev.fileSig === fileSig) {
            skipped += 1
            continue
          }
          scanned += 1
          const normCwd = firstCwd ? (safeRealpath(fs, firstCwd) ?? firstCwd) : null
          const projectRoot = normCwd ? resolveProjectRootForCwd(normCwd, { fs, cache: rootCache }) : null
          const updatedAt = parseTimestampMs(row.modified_ts, stat ? Math.trunc(stat.mtimeMs) : Date.now())
          const createdAt = parseTimestampMs(row.created_ts, stat ? Math.trunc(stat.birthtimeMs || stat.mtimeMs) : updatedAt)
          const title = deriveTitle(row.title || row.summary, '', cid)
          const fingerprint = computeHistoryFingerprint({ family: 'agy', cwd: normCwd, firstUser: title, createdAt, fs })

          entries.push({
            key: `agy:${cid}`,
            engine: 'agy',
            presetId: null,
            nativeSessionId: cid,
            cwd: normCwd,
            projectRoot,
            title,
            createdAt,
            updatedAt,
            messageCount: 0,
            lastUser: '',
            lastAssistant: typeof row.summary === 'string' ? row.summary.slice(0, 1000) : '',
            sources: ['transcript'],
            capabilities: { resume: 'summary' },
            transcriptPath: stat ? transcriptPath : null,
            fileSig,
            fingerprint,
          })
        }
      } catch { /* fall through to filesystem scan if DB schema differs */ } finally {
        try { db?.close() } catch { /* ignore */ }
      }
    }
  }

  // Fallback / supplement: brain/<id>/.system_generated/logs/transcript.jsonl
  let brainIds
  try { brainIds = fs.readdirSync(root) } catch { brainIds = [] }
  for (const cid of brainIds) {
    if (seenIds.has(cid)) continue
    if (scanned + skipped >= maxFiles) break
    const filePath = path.join(root, cid, '.system_generated', 'logs', 'transcript.jsonl')
    let stat
    try { stat = fs.statSync(filePath) } catch { continue }
    if (!stat.isFile()) continue
    const fileSig = makeFileSig(stat)
    const prev = existingSigs.get(filePath)
    if (prev && prev.fileSig === fileSig) {
      skipped += 1
      continue
    }
    scanned += 1
    const { head } = readHeadAndTail(fs, filePath, stat, HEAD_READ_BYTES)
    const cwdMatch = /(?:Command Working Directory|Active Workspaces):\s*(?:\n-\s*)?((?:file:\/\/|\/)[^\r\n]+)/i.exec(head)
    const normCwd = cwdMatch ? (safeRealpath(fs, cwdMatch[1]) ?? normalizeDirPath(cwdMatch[1])) : null
    const projectRoot = normCwd ? resolveProjectRootForCwd(normCwd, { fs, cache: rootCache }) : null
    const createdAt = Math.trunc(stat.birthtimeMs || stat.mtimeMs)
    const updatedAt = Math.trunc(stat.mtimeMs)
    const fingerprint = computeHistoryFingerprint({ family: 'agy', cwd: normCwd, firstUser: '', createdAt, fs })
    entries.push({
      key: `agy:${cid}`,
      engine: 'agy',
      presetId: null,
      nativeSessionId: cid,
      cwd: normCwd,
      projectRoot,
      title: deriveTitle('', '', cid),
      createdAt,
      updatedAt,
      messageCount: 0,
      lastUser: '',
      lastAssistant: '',
      sources: ['transcript'],
      capabilities: { resume: 'summary' },
      transcriptPath: filePath,
      fileSig,
      fingerprint,
    })
  }

  return { entries, skipped, scanned }
}

/* ---------------------------------------------------------------------------------------------------- Pi */

export function scanPiTranscripts({
  home = os.homedir(),
  fs = nodeFs,
  existingSigs = new Map(),
  rootCache = new Map(),
  maxFiles = 5000,
} = {}) {
  const root = transcriptRoot('pi', home)
  const entries = []
  let skipped = 0
  let scanned = 0
  let dirNames
  try { dirNames = fs.readdirSync(root) } catch { return { entries, skipped, scanned } }

  for (const dirName of dirNames) {
    if (scanned + skipped >= maxFiles) break
    const subDir = path.join(root, dirName)
    let files
    try { files = fs.readdirSync(subDir) } catch { continue }
    for (const fileName of files) {
      if (scanned + skipped >= maxFiles) break
      if (!fileName.endsWith('.jsonl')) continue
      const filePath = path.join(subDir, fileName)
      let stat
      try { stat = fs.statSync(filePath) } catch { continue }
      if (!stat.isFile()) continue
      const fileSig = makeFileSig(stat)
      const prev = existingSigs.get(filePath)
      if (prev && prev.fileSig === fileSig) {
        skipped += 1
        continue
      }
      scanned += 1
      const { head, tail } = readHeadAndTail(fs, filePath, stat, HEAD_READ_BYTES)
      const headRecs = parseJsonLines(head)
      const sessionRec = headRecs.find((r) => r?.type === 'session')
      const sessionId = (typeof sessionRec?.id === 'string' && sessionRec.id.trim() !== '')
        ? sessionRec.id.trim()
        : (UUID_RE.exec(fileName)?.[1] ?? path.basename(fileName, '.jsonl'))
      const rawCwd = typeof sessionRec?.cwd === 'string' ? sessionRec.cwd.trim() : null
      const createdAt = parseTimestampMs(sessionRec?.timestamp, Math.trunc(stat.birthtimeMs || stat.mtimeMs))
      const updatedAt = Math.trunc(stat.mtimeMs)

      let firstUser = ''
      let lastUser = ''
      let lastAssistant = ''
      let msgCount = 0
      for (const rec of [...headRecs, ...parseJsonLines(tail)]) {
        if (rec?.type === 'message' && rec.message && typeof rec.message === 'object') {
          const text = extractTextContent(rec.message.content)
          if (rec.message.role === 'user') {
            msgCount += 1
            if (text) {
              if (!firstUser) firstUser = text
              lastUser = text
            }
          } else if (rec.message.role === 'assistant') {
            msgCount += 1
            if (text) lastAssistant = text
          }
        }
      }

      const normCwd = rawCwd ? (safeRealpath(fs, rawCwd) ?? rawCwd) : null
      const projectRoot = normCwd ? resolveProjectRootForCwd(normCwd, { fs, cache: rootCache }) : null
      const fingerprint = computeHistoryFingerprint({ family: 'pi', cwd: normCwd, firstUser, createdAt, fs })

      entries.push({
        key: `pi:${sessionId}`,
        engine: 'pi',
        presetId: null,
        nativeSessionId: sessionId,
        cwd: normCwd,
        projectRoot,
        title: deriveTitle(sessionRec?.title, firstUser, sessionId),
        createdAt,
        updatedAt,
        messageCount: msgCount,
        lastUser: lastUser.slice(0, 1000),
        lastAssistant: lastAssistant.slice(0, 1000),
        sources: ['transcript'],
        capabilities: { resume: 'summary' },
        transcriptPath: filePath,
        fileSig,
        fingerprint,
      })
    }
  }

  return { entries, skipped, scanned }
}

/* ---------------------------------------------------------------------------- Deduplication & Orchestrator */

/**
 * Deduplicate and merge history entries by primary key `${family}:${nativeSessionId}`
 * and secondary fingerprint `sha1(family | realpath(cwd) | firstUser512 | floor(createdAt/120s))`.
 */
export function deduplicateHistoryEntries(entries = []) {
  const byKey = new Map()
  const byFingerprint = new Map()

  for (const raw of Array.isArray(entries) ? entries : []) {
    if (!raw || typeof raw !== 'object') continue
    const key = typeof raw.key === 'string' && raw.key.trim() !== ''
      ? raw.key.trim()
      : (raw.engine && raw.nativeSessionId ? `${String(raw.engine).toLowerCase()}:${raw.nativeSessionId}` : null)
    if (!key) continue

    const entry = { ...raw, key }
    let targetKey = null
    if (byKey.has(key)) {
      targetKey = key
    } else if (entry.fingerprint && byFingerprint.has(entry.fingerprint)) {
      targetKey = byFingerprint.get(entry.fingerprint)
    }

    if (targetKey) {
      const merged = mergeHistoryEntries(byKey.get(targetKey), entry)
      byKey.set(targetKey, merged)
      if (merged.fingerprint) byFingerprint.set(merged.fingerprint, targetKey)
    } else {
      byKey.set(key, entry)
      if (entry.fingerprint) byFingerprint.set(entry.fingerprint, key)
    }
  }

  return [...byKey.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.key.localeCompare(b.key))
}

/**
 * Run incremental local scan across Claude, Codex, AGY, and Pi transcripts and upsert into `historyIndex`.
 */
export function scanLocalTranscripts({
  home = os.homedir(),
  fs = nodeFs,
  engines = ['claude', 'codex', 'agy', 'pi'],
  historyIndex = null,
  maxFilesPerEngine = 5000,
} = {}) {
  const rootCache = new Map()
  const existingSigs = historyIndex ? historyIndex.getFileSigMap() : new Map()
  const allEntries = []
  let totalSkipped = 0
  let totalScanned = 0

  const scanners = {
    claude: scanClaudeTranscripts,
    codex: scanCodexTranscripts,
    agy: scanAgyTranscripts,
    pi: scanPiTranscripts,
  }

  for (const eng of engines) {
    const fn = scanners[String(eng).toLowerCase()]
    if (!fn) continue
    const res = fn({ home, fs, existingSigs, rootCache, maxFiles: maxFilesPerEngine })
    allEntries.push(...res.entries)
    totalSkipped += res.skipped
    totalScanned += res.scanned
  }

  const deduped = deduplicateHistoryEntries(allEntries)
  if (historyIndex && deduped.length > 0) {
    historyIndex.upsertBatch(deduped)
  }
  return {
    entries: deduped,
    scanned: totalScanned,
    skipped: totalSkipped,
  }
}

/**
 * Read recent turns from a local transcript for preview (`GET /plugin/fleet/acp/history/:key/preview`).
 */
export async function readTranscriptPreview(entry, { turns = 1, home = os.homedir(), fs = nodeFs } = {}) {
  const safeTurns = Math.min(20, Math.max(1, Number.isInteger(Number(turns)) ? Number(turns) : 1))
  if (!entry || !entry.transcriptPath) {
    return {
      ok: true,
      turns: safeTurns,
      frames: [],
      lastUser: entry?.lastUser ?? '',
      lastAssistant: entry?.lastAssistant ?? '',
    }
  }
  const result = await readFrames({
    kind: entry.engine,
    session: { value: entry.transcriptPath },
    cwd: entry.cwd ?? null,
    home,
    fs,
    limit: Math.min(200, safeTurns * 8),
  })
  if (result.status !== 'ok') {
    return {
      ok: true,
      turns: safeTurns,
      frames: [],
      lastUser: entry?.lastUser ?? '',
      lastAssistant: entry?.lastAssistant ?? '',
    }
  }
  const frames = Array.isArray(result.frames) ? result.frames : []
  // Slice the last `safeTurns` user-anchored turns
  const userIndices = []
  for (let i = 0; i < frames.length; i += 1) {
    if (frames[i]?.kind === 'prompt' || frames[i]?.kind === 'user' || frames[i]?.role === 'user') {
      userIndices.push(i)
    }
  }
  const startIdx = userIndices.length >= safeTurns
    ? userIndices[userIndices.length - safeTurns]
    : 0
  const selected = frames.slice(startIdx)
  return {
    ok: true,
    turns: safeTurns,
    frames: selected,
    hasEarlier: startIdx > 0 || result.hasEarlier,
    lastUser: entry.lastUser ?? '',
    lastAssistant: entry.lastAssistant ?? '',
  }
}

/**
 * Read bounded frames from a local transcript for import (default 200 turns cap, older turns collapsed).
 */
export async function readTranscriptFramesForImport(entry, { historyTurns = 200, home = os.homedir(), fs = nodeFs } = {}) {
  const maxTurns = Math.min(500, Math.max(1, Number.isInteger(Number(historyTurns)) ? Number(historyTurns) : 200))
  if (!entry || !entry.transcriptPath) {
    return { frames: [], historyState: 'full', truncatedTurns: 0, cursorEnd: null }
  }

  const allFrames = []
  let before = undefined
  let cursorEnd = null
  let hasEarlier = false
  let pages = 0
  const maxPages = 10

  while (pages < maxPages) {
    pages += 1
    const res = await readFrames({
      kind: entry.engine,
      session: { value: entry.transcriptPath },
      cwd: entry.cwd ?? null,
      home,
      fs,
      before,
      limit: 200,
    })
    if (res.status !== 'ok') break
    if (pages === 1) cursorEnd = res.cursor?.end ?? null
    if (res.frames.length > 0) {
      allFrames.unshift(...res.frames)
    }
    hasEarlier = Boolean(res.hasEarlier)
    const userCount = allFrames.filter((f) => f?.kind === 'prompt' || f?.kind === 'user' || f?.role === 'user').length
    if (!hasEarlier || !res.cursor?.start || userCount > maxTurns) break
    before = res.cursor.start
  }

  const userIndices = []
  for (let i = 0; i < allFrames.length; i += 1) {
    if (allFrames[i]?.kind === 'prompt' || allFrames[i]?.kind === 'user' || allFrames[i]?.role === 'user') {
      userIndices.push(i)
    }
  }

  let truncatedTurns = 0
  let selected = allFrames
  if (userIndices.length > maxTurns) {
    const cutIdx = userIndices[userIndices.length - maxTurns]
    truncatedTurns = userIndices.length - maxTurns
    selected = allFrames.slice(cutIdx)
    hasEarlier = true
  }

  return {
    frames: selected,
    historyState: hasEarlier || truncatedTurns > 0 ? 'partial' : 'full',
    truncatedTurns,
    cursorEnd,
  }
}
