/**
 * SQLite-backed `history_index` store for Zed-style native ACP history discovery & import.
 *
 * Uses `fleet.db` (`user_version = 2`) with trigram FTS5 search (`history_index_fts`),
 * and gracefully falls back to an in-memory Map index when `node:sqlite` is unavailable
 * or `disableSqlite: true` is passed.
 */
import { createRequire } from 'node:module'
import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { fleetDataPath, resolveGitProjectRoot } from '../core/fleet-paths.js'
import { migrate } from './migrations.js'

const require = createRequire(import.meta.url)

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v, fallback = '') => (typeof v === 'string' ? v : fallback)
const optStr = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)
const intOrNull = (v) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : null)

function safeParseJson(raw, fallback) {
  if (typeof raw !== 'string' || raw === '') return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function mergeSources(a, b) {
  const out = new Set()
  for (const list of [a, b]) {
    if (Array.isArray(list)) {
      for (const item of list) {
        if (typeof item === 'string' && item.trim() !== '') out.add(item.trim())
      }
    }
  }
  return [...out]
}

function mergeCapabilities(a, b) {
  const ca = isPlainObject(a) ? a : {}
  const cb = isPlainObject(b) ? b : {}
  const merged = { ...ca, ...cb }
  const rank = { 'acp-resume': 5, 'acp-load': 4, 'adapter-hook': 3, summary: 2, none: 1 }
  const ra = rank[ca.resume] ?? 0
  const rb = rank[cb.resume] ?? 0
  if (ra > rb) merged.resume = ca.resume
  else if (rb > 0) merged.resume = cb.resume
  else if (!merged.resume) merged.resume = 'summary'
  return merged
}

function normalizeEntry(raw) {
  if (!isPlainObject(raw)) return null
  const engine = optStr(raw.engine)?.toLowerCase() ?? null
  const nativeSessionId = optStr(raw.nativeSessionId ?? raw.native_session_id)
  const key = optStr(raw.key) ?? (engine && nativeSessionId ? `${engine}:${nativeSessionId}` : null)
  if (!key || !engine || !nativeSessionId) return null
  const cwd = optStr(raw.cwd)
  const resolvedRoot = cwd ? optStr(resolveGitProjectRoot(cwd)?.projectPath) : null
  const projectRoot = optStr(raw.projectRoot ?? raw.project_root)
    ?? resolvedRoot
    ?? cwd
  const createdAt = intOrNull(raw.createdAt ?? raw.created_at) ?? intOrNull(raw.updatedAt ?? raw.updated_at) ?? Date.now()
  const updatedAt = intOrNull(raw.updatedAt ?? raw.updated_at) ?? createdAt
  return {
    key,
    engine,
    presetId: optStr(raw.presetId ?? raw.preset_id),
    nativeSessionId,
    cwd,
    projectRoot,
    title: str(raw.title).slice(0, 240),
    createdAt,
    updatedAt,
    messageCount: Math.max(0, intOrNull(raw.messageCount ?? raw.message_count) ?? 0),
    lastUser: str(raw.lastUser ?? raw.last_user).slice(0, 1000),
    lastAssistant: str(raw.lastAssistant ?? raw.last_assistant).slice(0, 1000),
    sources: mergeSources(raw.sources, []),
    capabilities: mergeCapabilities(raw.capabilities, {}),
    transcriptPath: optStr(raw.transcriptPath ?? raw.transcript_path),
    fileSig: optStr(raw.fileSig ?? raw.file_sig),
    fingerprint: optStr(raw.fingerprint),
    importedSessionId: optStr(raw.importedSessionId ?? raw.imported_session_id),
    importMode: optStr(raw.importMode ?? raw.import_mode),
  }
}

function rowToEntry(row) {
  if (!row) return null
  return {
    key: row.key,
    engine: row.engine,
    presetId: row.preset_id ?? null,
    nativeSessionId: row.native_session_id,
    cwd: row.cwd ?? null,
    projectRoot: row.project_root ?? null,
    title: row.title ?? '',
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
    messageCount: row.message_count ?? 0,
    lastUser: row.last_user ?? '',
    lastAssistant: row.last_assistant ?? '',
    sources: safeParseJson(row.sources, []),
    capabilities: safeParseJson(row.capabilities, { resume: 'summary' }),
    transcriptPath: row.transcript_path ?? null,
    fileSig: row.file_sig ?? null,
    fingerprint: row.fingerprint ?? null,
    importedSessionId: row.imported_session_id ?? null,
    importMode: row.import_mode ?? null,
  }
}

export function mergeHistoryEntries(existing, incoming) {
  if (!existing) return incoming
  if (!incoming) return existing
  const pickNewer = (incoming.updatedAt ?? 0) >= (existing.updatedAt ?? 0)
  return {
    key: existing.key,
    engine: existing.engine || incoming.engine,
    presetId: incoming.presetId ?? existing.presetId ?? null,
    nativeSessionId: existing.nativeSessionId || incoming.nativeSessionId,
    cwd: incoming.cwd ?? existing.cwd ?? null,
    projectRoot: incoming.projectRoot ?? existing.projectRoot ?? null,
    title: (pickNewer ? incoming.title : existing.title) || existing.title || incoming.title || '',
    createdAt: Math.min(existing.createdAt ?? Infinity, incoming.createdAt ?? Infinity) || existing.createdAt || incoming.createdAt,
    updatedAt: Math.max(existing.updatedAt ?? 0, incoming.updatedAt ?? 0) || existing.updatedAt || incoming.updatedAt,
    messageCount: Math.max(existing.messageCount ?? 0, incoming.messageCount ?? 0),
    lastUser: (pickNewer ? incoming.lastUser : existing.lastUser) || existing.lastUser || incoming.lastUser || '',
    lastAssistant: (pickNewer ? incoming.lastAssistant : existing.lastAssistant) || existing.lastAssistant || incoming.lastAssistant || '',
    sources: mergeSources(existing.sources, incoming.sources),
    capabilities: mergeCapabilities(existing.capabilities, incoming.capabilities),
    transcriptPath: existing.transcriptPath ?? incoming.transcriptPath ?? null,
    fileSig: incoming.fileSig ?? existing.fileSig ?? null,
    fingerprint: existing.fingerprint ?? incoming.fingerprint ?? null,
    importedSessionId: incoming.importedSessionId ?? existing.importedSessionId ?? null,
    importMode: incoming.importMode ?? existing.importMode ?? null,
  }
}

export class HistoryIndexStore {
  #db = null
  #ownsDb = false
  #memory = new Map()
  #fingerprintToKey = new Map()
  #closed = false

  constructor({ file = fleetDataPath('fleet.db'), db = null, disableSqlite = false } = {}) {
    this.file = file
    if (db) {
      this.#db = db
      this.#ownsDb = false
      migrate(this.#db)
    } else if (!disableSqlite) {
      try {
        const sqlite = require('node:sqlite')
        if (sqlite?.DatabaseSync) {
          mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
          try { chmodSync(dirname(file), 0o700) } catch { /* ignore */ }
          this.#db = new sqlite.DatabaseSync(file)
          try { chmodSync(file, 0o600) } catch { /* ignore */ }
          this.#db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=2000;')
          migrate(this.#db)
          this.#ownsDb = true
        }
      } catch {
        try { this.#db?.close() } catch { /* ignore */ }
        this.#db = null
      }
    }
  }

  get available() {
    return this.#db !== null
  }

  get mode() {
    return this.#db !== null ? 'sqlite' : 'memory'
  }

  get(key) {
    const cleanKey = optStr(key)
    if (!cleanKey) return null
    if (!this.#db) {
      const hit = this.#memory.get(cleanKey)
      return hit ? { ...hit } : null
    }
    const row = this.#db.prepare('SELECT * FROM history_index WHERE key = ?').get(cleanKey)
    return rowToEntry(row)
  }

  findByFingerprint(fingerprint) {
    const fp = optStr(fingerprint)
    if (!fp) return null
    if (!this.#db) {
      const key = this.#fingerprintToKey.get(fp)
      return key ? this.get(key) : null
    }
    const row = this.#db.prepare('SELECT * FROM history_index WHERE fingerprint = ? LIMIT 1').get(fp)
    return rowToEntry(row)
  }

  getFileSigMap(engine = null) {
    const map = new Map()
    if (!this.#db) {
      for (const entry of this.#memory.values()) {
        if (engine && entry.engine !== engine) continue
        if (entry.transcriptPath && entry.fileSig) {
          map.set(entry.transcriptPath, { key: entry.key, fileSig: entry.fileSig })
        }
      }
      return map
    }
    const rows = engine
      ? this.#db.prepare('SELECT key, transcript_path, file_sig FROM history_index WHERE engine = ? AND transcript_path IS NOT NULL AND file_sig IS NOT NULL').all(engine)
      : this.#db.prepare('SELECT key, transcript_path, file_sig FROM history_index WHERE transcript_path IS NOT NULL AND file_sig IS NOT NULL').all()
    for (const row of rows) {
      map.set(row.transcript_path, { key: row.key, fileSig: row.file_sig })
    }
    return map
  }

  upsert(rawEntry) {
    const normalized = normalizeEntry(rawEntry)
    if (!normalized) return null
    let existing = this.get(normalized.key)
    if (!existing && normalized.fingerprint) {
      existing = this.findByFingerprint(normalized.fingerprint)
    }
    const merged = mergeHistoryEntries(existing, normalized)
    this.#writeOne(merged)
    return merged
  }

  upsertBatch(rawEntries = []) {
    if (!Array.isArray(rawEntries) || rawEntries.length === 0) return []
    const results = []
    if (!this.#db) {
      for (const raw of rawEntries) {
        const res = this.upsert(raw)
        if (res) results.push(res)
      }
      return results
    }
    this.#db.exec('BEGIN')
    try {
      for (const raw of rawEntries) {
        const res = this.upsert(raw)
        if (res) results.push(res)
      }
      this.#db.exec('COMMIT')
      return results
    } catch (error) {
      try { this.#db.exec('ROLLBACK') } catch { /* ignore */ }
      throw error
    }
  }

  #writeOne(entry) {
    if (!this.#db) {
      this.#memory.set(entry.key, { ...entry })
      if (entry.fingerprint) this.#fingerprintToKey.set(entry.fingerprint, entry.key)
      return
    }
    this.#db.prepare(`
      INSERT OR REPLACE INTO history_index (
        key, engine, preset_id, native_session_id, cwd, project_root, title,
        created_at, updated_at, message_count, last_user, last_assistant,
        sources, capabilities, transcript_path, file_sig, fingerprint,
        imported_session_id, import_mode
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.key,
      entry.engine,
      entry.presetId,
      entry.nativeSessionId,
      entry.cwd,
      entry.projectRoot,
      entry.title,
      entry.createdAt,
      entry.updatedAt,
      entry.messageCount,
      entry.lastUser,
      entry.lastAssistant,
      JSON.stringify(entry.sources ?? []),
      JSON.stringify(entry.capabilities ?? {}),
      entry.transcriptPath,
      entry.fileSig,
      entry.fingerprint,
      entry.importedSessionId,
      entry.importMode,
    )
    try {
      this.#db.prepare('DELETE FROM history_index_fts WHERE key = ?').run(entry.key)
      this.#db.prepare('INSERT INTO history_index_fts (key, title, last_user, last_assistant, cwd) VALUES (?, ?, ?, ?, ?)')
        .run(entry.key, entry.title ?? '', entry.lastUser ?? '', entry.lastAssistant ?? '', entry.cwd ?? '')
    } catch { /* FTS best-effort */ }
  }

  markImported(key, { importedSessionId, importMode = 'continue' } = {}) {
    const existing = this.get(key)
    if (!existing) return null
    const updated = {
      ...existing,
      importedSessionId: optStr(importedSessionId) ?? existing.importedSessionId,
      importMode: optStr(importMode) ?? existing.importMode,
    }
    this.#writeOne(updated)
    return updated
  }

  count() {
    if (!this.#db) return this.#memory.size
    return Number(this.#db.prepare('SELECT COUNT(*) AS c FROM history_index').get()?.c ?? 0)
  }

  /**
   * Query indexed history items with workspace/projectRoot pre-filtering, engine filter,
   * trigram FTS keyword search, and cursor pagination.
   */
  query({
    workspacePath = null,
    projectRoot = null,
    engine = null,
    q = null,
    cursor = null,
    limit = 50,
  } = {}) {
    const safeLimit = Math.min(200, Math.max(1, Number.isInteger(Number(limit)) ? Number(limit) : 50))
    const offset = Number.isInteger(Number(cursor)) && Number(cursor) >= 0 ? Number(cursor) : 0
    const cleanEngine = optStr(engine)?.toLowerCase() ?? null
    const cleanQuery = optStr(q)?.slice(0, 200) ?? null
    const cleanWs = optStr(workspacePath)
    const effectiveRoot = optStr(projectRoot)
      ?? (cleanWs ? (optStr(resolveGitProjectRoot(cleanWs)?.projectPath) ?? cleanWs) : null)

    if (!this.#db) {
      let items = [...this.#memory.values()]
      if (cleanEngine && cleanEngine !== 'all') {
        items = items.filter((item) => item.engine === cleanEngine)
      }
      if (effectiveRoot) {
        items = items.filter((item) => item.projectRoot === effectiveRoot || item.cwd === cleanWs || item.cwd === effectiveRoot)
      }
      if (cleanQuery) {
        const lower = cleanQuery.toLowerCase()
        items = items.filter((item) => (
          (item.title || '').toLowerCase().includes(lower)
          || (item.lastUser || '').toLowerCase().includes(lower)
          || (item.lastAssistant || '').toLowerCase().includes(lower)
          || (item.cwd || '').toLowerCase().includes(lower)
          || (item.nativeSessionId || '').toLowerCase().includes(lower)
        ))
      }
      items.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.key.localeCompare(b.key))
      const total = items.length
      const page = items.slice(offset, offset + safeLimit)
      const nextCursor = offset + page.length < total ? String(offset + page.length) : null
      return { items: page, total, nextCursor }
    }

    const where = []
    const params = []
    if (cleanEngine && cleanEngine !== 'all') {
      where.push('h.engine = ?')
      params.push(cleanEngine)
    }
    if (effectiveRoot) {
      if (cleanWs && cleanWs !== effectiveRoot) {
        where.push('(h.project_root = ? OR h.cwd = ? OR h.cwd = ?)')
        params.push(effectiveRoot, cleanWs, effectiveRoot)
      } else {
        where.push('(h.project_root = ? OR h.cwd = ?)')
        params.push(effectiveRoot, effectiveRoot)
      }
    }

    let useFts = false
    if (cleanQuery) {
      const charLen = [...cleanQuery].length
      if (charLen >= 3) {
        useFts = true
      } else {
        where.push('(h.title LIKE ? OR h.last_user LIKE ? OR h.last_assistant LIKE ? OR h.cwd LIKE ? OR h.native_session_id LIKE ?)')
        const like = `%${cleanQuery}%`
        params.push(like, like, like, like, like)
      }
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''

    if (useFts) {
      const ftsQuery = `"${cleanQuery.replace(/"/g, '""')}"`
      try {
        const ftsWhere = where.length > 0 ? `WHERE f.history_index_fts MATCH ? AND ${where.join(' AND ')}` : 'WHERE f.history_index_fts MATCH ?'
        const rows = this.#db.prepare(`
          SELECT h.* FROM history_index_fts f
          JOIN history_index h ON h.key = f.key
          ${ftsWhere}
          ORDER BY COALESCE(h.updated_at, h.created_at, 0) DESC, h.key ASC
          LIMIT ? OFFSET ?
        `).all(ftsQuery, ...params, safeLimit + 1, offset)
        const hasMore = rows.length > safeLimit
        const slice = hasMore ? rows.slice(0, safeLimit) : rows
        return {
          items: slice.map(rowToEntry),
          total: null,
          nextCursor: hasMore ? String(offset + slice.length) : null,
        }
      } catch {
        // Fallback to LIKE if FTS syntax rejects the query
        where.push('(h.title LIKE ? OR h.last_user LIKE ? OR h.last_assistant LIKE ? OR h.cwd LIKE ? OR h.native_session_id LIKE ?)')
        const like = `%${cleanQuery}%`
        params.push(like, like, like, like, like)
      }
    }

    const finalWhere = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
    const rows = this.#db.prepare(`
      SELECT h.* FROM history_index h
      ${finalWhere}
      ORDER BY COALESCE(h.updated_at, h.created_at, 0) DESC, h.key ASC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit + 1, offset)
    const hasMore = rows.length > safeLimit
    const slice = hasMore ? rows.slice(0, safeLimit) : rows
    return {
      items: slice.map(rowToEntry),
      total: null,
      nextCursor: hasMore ? String(offset + slice.length) : null,
    }
  }

  close() {
    if (this.#closed) return
    this.#closed = true
    if (this.#ownsDb && this.#db) {
      try { this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* ignore */ }
      try { this.#db.close() } catch { /* ignore */ }
    }
    this.#db = null
  }
}

export function createHistoryIndexStore(options = {}) {
  return new HistoryIndexStore(options)
}
