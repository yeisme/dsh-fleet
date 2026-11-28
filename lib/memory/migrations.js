export const LATEST_VERSION = 1

export function migrate(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
  if (version < 1) {
    db.exec('CREATE TABLE IF NOT EXISTS telemetry_buckets (scope TEXT NOT NULL, ts INTEGER NOT NULL, step INTEGER NOT NULL, tokens INTEGER NOT NULL DEFAULT 0, tok_per_sec REAL, status_counts TEXT NOT NULL DEFAULT \'{}\', PRIMARY KEY (scope, ts, step)); CREATE TABLE IF NOT EXISTS project_buckets (project_id TEXT NOT NULL, ts INTEGER NOT NULL, step INTEGER NOT NULL, tokens INTEGER NOT NULL DEFAULT 0, cost REAL, status_summary TEXT NOT NULL DEFAULT \'{}\', PRIMARY KEY (project_id, ts, step)); CREATE TABLE IF NOT EXISTS cost_ledger (ts INTEGER NOT NULL, project_id TEXT, pane_id TEXT, model TEXT, input_tokens INTEGER, cache_read INTEGER, cache_write INTEGER, output_tokens INTEGER, usd REAL, source TEXT NOT NULL); CREATE TABLE IF NOT EXISTS audit_log (ts INTEGER NOT NULL, verb TEXT NOT NULL, pane TEXT, result TEXT NOT NULL, ms INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS session_archive (id TEXT PRIMARY KEY, pane_id TEXT NOT NULL, agent TEXT, cwd TEXT NOT NULL, project_id TEXT, started_at INTEGER, ended_at INTEGER, title TEXT NOT NULL DEFAULT \'\', first_prompt TEXT NOT NULL DEFAULT \'\', summary TEXT NOT NULL DEFAULT \'\', transcript_path TEXT, resume_argv TEXT, status TEXT NOT NULL DEFAULT \'done\'); CREATE VIRTUAL TABLE IF NOT EXISTS session_fts USING fts5(id UNINDEXED, title, first_prompt, summary, tokenize=\'trigram\'); PRAGMA user_version = 1;')
  }
  return LATEST_VERSION
}
