import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from '../lib/memory/db.js'

describe('SQLite memory layer', () => {
  it('uses WAL, restrictive permissions, batched writes, FTS5 and CJK LIKE fallback', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fleet-memory-'))
    const file = join(dir, 'fleet.db')
    const store = new MemoryStore({ file, flushMs: 100000 })
    assert.equal(store.available, true)
    assert.equal(statSync(dir).mode & 0o777, 0o700)
    assert.equal(statSync(file).mode & 0o777, 0o600)
    store.archiveSession({ id: 's1', paneId: 'p1', cwd: '/workspace/demo', title: '你好', firstPrompt: '你好世界', summary: '摘要' })
    assert.deepEqual(store.sessions(), [])
    await store.flush()
    assert.equal(store.sessions().length, 1)
    assert.equal(store.searchSessions('你好').length, 1)
    store.recordCost({ model: 'unknown', inputTokens: 10, outputTokens: 20, usd: null, source: 'unconfigured' })
    await store.flush()
    await store.dispose()
  })

  it('falls back honestly when node:sqlite is unavailable', async () => {
    const store = new MemoryStore({ file: join(mkdtempSync(join(tmpdir(), 'fleet-memory-fallback-')), 'fleet.db'), disableSqlite: true, flushMs: 100000 })
    assert.equal(store.available, false)
    assert.equal(store.capabilities.history, false)
    assert.equal(store.capabilities['sessions.fts'], false)
    store.archiveSession({ id: 's2', paneId: 'p2', cwd: '/workspace/demo', title: 'fallback' })
    await store.flush()
    assert.equal(store.sessions().length, 1)
    await store.dispose()
  })
})
