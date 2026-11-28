import { createRequire } from 'node:module'
import { mkdirSync, chmodSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { migrate } from './migrations.js'

const require = createRequire(import.meta.url)
const ring = { telemetry: [], projects: [], costs: [], audit: [], sessions: [] }
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const safeText = (value, max) => typeof value === 'string' ? value.slice(0, max) : ''

export class MemoryStore {
  #db = null
  #timer
  #queue = []
  #closed = false
  constructor({ file = join(homedir(), '.dsh', 'fleet', 'fleet.db'), flushMs = 5000, now = Date.now, disableSqlite = false } = {}) {
    this.file = file; this.now = now; this.flushMs = Number.isFinite(flushMs) && flushMs > 0 ? flushMs : 5000
    try {
      if (disableSqlite) throw new Error('sqlite disabled')
      const sqlite = require('node:sqlite')
      if (sqlite?.DatabaseSync) {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); chmodSync(dirname(file), 0o700)
        this.#db = new sqlite.DatabaseSync(file); chmodSync(file, 0o600)
        this.#db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=2000;'); migrate(this.#db)
      }
    } catch { try { this.#db?.close() } catch {}; this.#db = null }
    this.#timer = setInterval(() => { void this.flush() }, this.flushMs); this.#timer.unref?.()
  }
  get available() { return this.#db !== null }
  get capabilities() { return { history: this.available, 'sessions.fts': this.available, 'sessions.resume': true } }
  enqueue(kind, value) { if (!this.#closed) this.#queue.push({ kind, value: object(value) ? value : {} }) }
  recordTelemetry(v) { this.enqueue('telemetry', v) }
  recordProject(v) { this.enqueue('project', v) }
  recordCost(v) { this.enqueue('cost', v) }
  recordAudit(v) { this.enqueue('audit', v) }
  archiveSession(v) { this.enqueue('session', v) }
  async flush() {
    if (this.#closed || this.#queue.length === 0) return
    const items = this.#queue.splice(0)
    if (!this.#db) { for (const item of items) { const key = item.kind === 'project' ? 'projects' : item.kind + 's'; const list = ring[key] || ring.telemetry; list.push(item.value); if (list.length > 5000) list.splice(0, list.length - 5000) }; return }
    this.#db.exec('BEGIN')
    try {
      const d = this.#db
      const t = d.prepare('INSERT OR REPLACE INTO telemetry_buckets(scope,ts,step,tokens,tok_per_sec,status_counts) VALUES(?,?,?,?,?,?)')
      const p = d.prepare('INSERT OR REPLACE INTO project_buckets(project_id,ts,step,tokens,cost,status_summary) VALUES(?,?,?,?,?,?)')
      const c = d.prepare('INSERT INTO cost_ledger(ts,project_id,pane_id,model,input_tokens,cache_read,cache_write,output_tokens,usd,source) VALUES(?,?,?,?,?,?,?,?,?,?)')
      const a = d.prepare('INSERT INTO audit_log(ts,verb,pane,result,ms) VALUES(?,?,?,?,?)')
      const s = d.prepare('INSERT OR REPLACE INTO session_archive(id,pane_id,agent,cwd,project_id,started_at,ended_at,title,first_prompt,summary,transcript_path,resume_argv,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      const fd = d.prepare('DELETE FROM session_fts WHERE id=?'); const fi = d.prepare('INSERT INTO session_fts(id,title,first_prompt,summary) VALUES(?,?,?,?)')
      for (const item of items) { const v = item.value
        if (item.kind === 'telemetry') t.run(v.scope || 'all', v.ts || this.now(), v.step || 30, v.tokens || 0, v.tokPerSec ?? null, JSON.stringify(v.statusCounts || {}))
        else if (item.kind === 'project') p.run(v.projectId || '', v.ts || this.now(), v.step || 300, v.tokens || 0, v.cost ?? null, JSON.stringify(v.statusSummary || {}))
        else if (item.kind === 'cost') c.run(v.ts || this.now(), v.projectId ?? null, v.paneId ?? null, v.model ?? null, v.inputTokens ?? null, v.cacheRead ?? null, v.cacheWrite ?? null, v.outputTokens ?? null, v.usd ?? null, v.source || 'unknown')
        else if (item.kind === 'audit') a.run(v.ts || this.now(), safeText(v.verb, 80), v.pane ?? null, safeText(v.result, 80), Number.isFinite(v.ms) ? v.ms : 0)
        else if (item.kind === 'session' && v.id) { const row = { ...v, title: safeText(v.title, 240), firstPrompt: safeText(v.firstPrompt, 2000), summary: safeText(v.summary, 2000) }; s.run(row.id, row.paneId || '', row.agent ?? null, row.cwd || '', row.projectId ?? null, row.startedAt ?? null, row.endedAt ?? null, row.title, row.firstPrompt, row.summary, row.transcriptPath ?? null, row.resumeArgv ? JSON.stringify(row.resumeArgv) : null, row.status || 'done'); fd.run(row.id); fi.run(row.id, row.title, row.firstPrompt, row.summary) }
      }
      d.exec('COMMIT')
    } catch (error) { try { this.#db.exec('ROLLBACK') } catch {}; this.#queue.unshift(...items); throw error }
  }
  telemetry({ scope = 'all', from = 0, to = this.now(), step = 30 } = {}) { if (!this.#db) return ring.telemetry.filter(v => v.scope === scope && v.ts >= from && v.ts <= to); return this.#db.prepare('SELECT scope,ts,step,tokens,tok_per_sec AS tokPerSec,status_counts AS statusCounts FROM telemetry_buckets WHERE scope=? AND ts BETWEEN ? AND ? AND step=? ORDER BY ts').all(scope, from, to, step) }
  projectHistory({ projectId = '', from = 0, to = this.now(), step = 300 } = {}) { if (!this.#db) return ring.projects.filter(v => v.projectId === projectId && v.ts >= from && v.ts <= to); return this.#db.prepare('SELECT project_id AS projectId,ts,step,tokens,cost,status_summary AS statusSummary FROM project_buckets WHERE project_id=? AND ts BETWEEN ? AND ? AND step=? ORDER BY ts').all(projectId, from, to, step) }
  sessions(limit = 50) { if (!this.#db) return ring.sessions.slice(-Math.min(200, limit)).reverse(); return this.#db.prepare('SELECT id,pane_id AS paneId,agent,title,cwd,started_at AS startedAt,ended_at AS endedAt,status,summary FROM session_archive ORDER BY COALESCE(ended_at,started_at) DESC LIMIT ?').all(Math.min(200, Math.max(1, limit))) }
  searchSessions(query, limit = 20) { const q = typeof query === 'string' ? query.trim().slice(0, 200) : ''; if (!q) return []; if (!this.#db) return ring.sessions.filter(s => String(s.title || '').includes(q) || String(s.firstPrompt || '').includes(q) || String(s.summary || '').includes(q)).slice(0, limit); let rows = []; const cjkShort = [...q].length < 3 && /[\u3400-\u9fff]/u.test(q); try { if (!cjkShort) rows = this.#db.prepare('SELECT a.id,a.title,a.summary AS snippet FROM session_fts f JOIN session_archive a ON a.id=f.id WHERE f.session_fts MATCH ? LIMIT ?').all(q, Math.min(100, limit)) } catch {} if (rows.length === 0 && cjkShort && /[\u3400-\u9fff]/u.test(q)) rows = this.#db.prepare('SELECT id,title,summary AS snippet FROM session_archive WHERE title LIKE ? OR first_prompt LIKE ? OR summary LIKE ? LIMIT ?').all('%' + q + '%', '%' + q + '%', '%' + q + '%', Math.min(100, limit)); return rows.map(row => ({ ...row, highlight: [] })) }
  async dispose() { if (this.#closed) return; await this.flush(); this.#closed = true; clearInterval(this.#timer); try { this.#db?.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch {}; try { this.#db?.close() } catch {} }
}
export function createMemoryStore(options = {}) { return new MemoryStore(options) }
