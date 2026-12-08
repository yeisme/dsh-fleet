/**
 * Strong-identity transcript resolver + incremental byte-offset `fs.watch` tailer.
 * Strictly confined via `fs.realpathSync` under `~/.claude`, `~/.codex`, `~/.gemini`, `~/.pi`.
 * NEVER guesses transcript files by `cwd + mtime`, and NEVER touches DSH session storage.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { decodeTranscriptLines } from '../../shared/transcript-decoder.js'

const ALLOWED_ROOT_DIRS = Object.freeze(['.claude', '.codex', '.gemini', '.pi'])
const DEFAULT_MAX_INITIAL_BYTES = 256 * 1024
const DEFAULT_MAX_TURNS = 60

export function parseTranscriptLines(rawText, family = 'custom', maxTurns = DEFAULT_MAX_TURNS) {
  return decodeTranscriptLines(rawText, family, { maxTurns }).turns
}

export function isUnderAllowedTranscriptRoot(filePath, homeDir = os.homedir()) {
  if (!filePath || typeof filePath !== 'string') return false
  try {
    const rp = fs.realpathSync(filePath)
    const home = fs.realpathSync(homeDir)
    return ALLOWED_ROOT_DIRS.some((d) => rp.startsWith(path.join(home, d) + path.sep))
  } catch { return false }
}

export function resolveTranscriptPath(agent, homeDir = os.homedir()) {
  const sess = agent?.agentSession
  if (!sess || typeof sess !== 'object') return null
  if (sess.kind === 'path' && typeof sess.value === 'string' && sess.value.trim()) {
    const raw = sess.value.trim()
    const expanded = raw.startsWith('~/') ? path.join(homeDir, raw.slice(2)) : raw
    return fs.existsSync(expanded) && isUnderAllowedTranscriptRoot(expanded, homeDir) ? fs.realpathSync(expanded) : null
  }
  const sid = String(sess.value || sess.id || '').trim()
  if (!sid || sid.includes('/') || sid.includes('\\') || sid.includes('..')) return null
  if (agent.family === 'claude') {
    const base = path.join(homeDir, '.claude', 'projects')
    if (fs.existsSync(base)) {
      for (const dir of fs.readdirSync(base)) {
        const candidate = path.join(base, dir, `${sid}.jsonl`)
        if (fs.existsSync(candidate) && isUnderAllowedTranscriptRoot(candidate, homeDir)) return fs.realpathSync(candidate)
      }
    }
  } else if (agent.family === 'agy') {
    const candidate = path.join(homeDir, '.gemini', 'antigravity-cli', 'brain', sid, '.system_generated', 'logs', 'transcript.jsonl')
    if (fs.existsSync(candidate) && isUnderAllowedTranscriptRoot(candidate, homeDir)) return fs.realpathSync(candidate)
  }
  return null
}

function mergeTurns(existing, incoming, maxTurns = DEFAULT_MAX_TURNS) {
  if (!incoming?.length) return existing
  const out = existing.map((t) => ({ ...t, ...(t.tools ? { tools: [...t.tools] } : {}) }))
  for (const t of incoming) {
    const prev = out[out.length - 1]
    if (prev && prev.role === t.role) {
      if (t.text) prev.text = prev.text ? `${prev.text}\n${t.text}` : t.text
      if (t.reasoning) prev.reasoning = prev.reasoning ? `${prev.reasoning}\n${t.reasoning}` : t.reasoning
      if (t.tools?.length) prev.tools = [...(prev.tools || []), ...t.tools]
      if (t.model) prev.model = t.model
      if (t.ts) { prev.ts = t.ts; prev.timestamp = t.ts }
      if (t.truncated) prev.truncated = true
    } else out.push({ ...t, ...(t.tools ? { tools: [...t.tools] } : {}) })
  }
  return maxTurns > 0 && out.length > maxTurns ? out.slice(-maxTurns) : out
}

export class TranscriptTailer {
  constructor({ homeDir = os.homedir(), maxInitialBytes = DEFAULT_MAX_INITIAL_BYTES, maxTurns = DEFAULT_MAX_TURNS, debounceMs = 15 } = {}) {
    Object.assign(this, { homeDir, maxInitialBytes, maxTurns, debounceMs, entries: new Map() })
  }

  _createEntry(filePath, family) {
    return { filePath, family, offset: 0, ino: null, partialLine: '', turns: [], refCount: 0, watcher: null, listeners: new Set(), debounceTimer: null, bytesReadTotal: 0, lastBytesRead: 0, readCount: 0, resetCount: 0 }
  }

  _snapshotTurns(entry) {
    const tail = entry.partialLine.trim()
    if (!tail) return entry.turns
    try { JSON.parse(tail); return mergeTurns(entry.turns, decodeTranscriptLines(tail, entry.family, { maxTurns: this.maxTurns }).turns, this.maxTurns) }
    catch { return entry.turns }
  }

  _syncEntry(entry) {
    if (!isUnderAllowedTranscriptRoot(entry.filePath, this.homeDir)) return { changed: false, turns: [] }
    let stat
    try { stat = fs.statSync(entry.filePath) } catch { return { changed: false, turns: this._snapshotTurns(entry) } }
    let changed = false
    if (stat.size < entry.offset || (entry.ino !== null && stat.ino !== entry.ino)) {
      Object.assign(entry, { offset: 0, partialLine: '', turns: [], ino: stat.ino, resetCount: entry.resetCount + 1 })
      changed = true
    }
    if (stat.size > entry.offset) {
      const initialSlice = entry.offset === 0 && stat.size > this.maxInitialBytes
      const start = initialSlice ? stat.size - this.maxInitialBytes : entry.offset
      const len = stat.size - start
      const fd = fs.openSync(entry.filePath, 'r'), buf = Buffer.allocUnsafe(len)
      let bytesRead = 0
      try { bytesRead = fs.readSync(fd, buf, 0, len, start) } finally { fs.closeSync(fd) }
      entry.offset = start + bytesRead; entry.ino = stat.ino
      entry.lastBytesRead = bytesRead; entry.bytesReadTotal += bytesRead; entry.readCount += 1
      let chunk = buf.toString('utf8', 0, bytesRead)
      if (initialSlice) { const nl = chunk.indexOf('\n'); chunk = nl >= 0 ? chunk.slice(nl + 1) : '' }
      const combined = entry.partialLine + chunk, lastNl = combined.lastIndexOf('\n')
      if (lastNl === -1) { entry.partialLine = combined; if (bytesRead > 0) changed = true }
      else {
        const complete = combined.slice(0, lastNl)
        entry.partialLine = combined.slice(lastNl + 1)
        const decoded = complete.trim() ? decodeTranscriptLines(complete, entry.family, { maxTurns: this.maxTurns }).turns : []
        if (decoded.length > 0) { entry.turns = mergeTurns(entry.turns, decoded, this.maxTurns); changed = true }
        else if (entry.partialLine.trim()) changed = true
      }
    }
    return { changed, turns: this._snapshotTurns(entry) }
  }

  _attachWatcher(entry) {
    if (entry.watcher) return
    const flush = () => {
      entry.debounceTimer = null
      if (entry.refCount <= 0) return
      const { changed, turns } = this._syncEntry(entry)
      if (changed) for (const fn of entry.listeners) { try { fn(turns, entry) } catch {} }
    }
    try {
      entry.watcher = fs.watch(entry.filePath, { persistent: false }, (ev) => {
        if (entry.refCount <= 0) return
        if (ev === 'rename') { try { entry.watcher?.close() } catch {}; entry.watcher = null; if (fs.existsSync(entry.filePath)) this._attachWatcher(entry) }
        if (!entry.debounceTimer) { entry.debounceTimer = setTimeout(flush, this.debounceMs); entry.debounceTimer.unref?.() }
      })
      entry.watcher.on('error', () => { try { entry.watcher?.close() } catch {}; entry.watcher = null })
      // One-shot post-bind catchup for macOS FSEvents async registration window (zero steady-state polling)
      const bindCheck = setTimeout(flush, 40)
      bindCheck.unref?.()
    } catch { entry.watcher = null }
  }

  watch(filePath, family = 'custom', onChange = null) {
    if (!isUnderAllowedTranscriptRoot(filePath, this.homeDir)) return () => {}
    const real = fs.realpathSync(filePath)
    let entry = this.entries.get(real)
    if (!entry) { entry = this._createEntry(real, family); this.entries.set(real, entry) }
    else if (family) entry.family = family
    entry.refCount += 1
    if (typeof onChange === 'function') entry.listeners.add(onChange)
    this._syncEntry(entry); this._attachWatcher(entry)
    let released = false
    return () => {
      if (released) return
      released = true
      if (typeof onChange === 'function') entry.listeners.delete(onChange)
      if ((entry.refCount -= 1) <= 0) {
        clearTimeout(entry.debounceTimer); entry.debounceTimer = null
        try { entry.watcher?.close() } catch {}
        entry.watcher = null; this.entries.delete(real)
      }
    }
  }

  readTurns(filePath, family = 'custom') {
    if (!isUnderAllowedTranscriptRoot(filePath, this.homeDir)) return []
    const real = fs.realpathSync(filePath)
    return this._syncEntry(this.entries.get(real) || this._createEntry(real, family)).turns
  }

  getStats(filePath) {
    if (!filePath) return null
    let key = filePath
    try { key = fs.realpathSync(filePath) } catch {}
    const e = this.entries.get(key)
    return e ? { filePath: e.filePath, offset: e.offset, bytesReadTotal: e.bytesReadTotal, lastBytesRead: e.lastBytesRead, readCount: e.readCount, resetCount: e.resetCount, refCount: e.refCount, watching: Boolean(e.watcher) } : null
  }

  getActiveWatcherCount() { let n = 0; for (const e of this.entries.values()) if (e.watcher) n += 1; return n }

  dispose() {
    for (const e of this.entries.values()) { clearTimeout(e.debounceTimer); try { e.watcher?.close() } catch {}; e.watcher = null; e.listeners.clear(); e.refCount = 0 }
    this.entries.clear()
  }
}
