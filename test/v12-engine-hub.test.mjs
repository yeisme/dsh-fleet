import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_SYNC_PREFS, hideWorkspaceSyncItem, loadWorkspaceSyncPrefs, normalizeSyncPrefs, saveWorkspaceSyncPrefs, shouldShowPaneInWorkspace, unhideWorkspaceSyncItem } from '../lib/fleet/workspace-sync-prefs.js'

test('workspace sync visibility filters shells, dormant panes, hidden ids, engine and active state', () => {
  const now = Date.parse('2026-11-30T12:00:00Z')
  const base = { workspacePath: '/work/app', paneId: 'pane-1', engine: 'dsh', lastActivityAt: now - 60 * 60 * 1000 }
  assert.equal(shouldShowPaneInWorkspace({ ...base, engine: 'shell' }, DEFAULT_SYNC_PREFS, now), false)
  assert.equal(shouldShowPaneInWorkspace({ ...base, lastActivityAt: now - 25 * 60 * 60 * 1000 }, DEFAULT_SYNC_PREFS, now), false)
  assert.equal(shouldShowPaneInWorkspace(base, { ...DEFAULT_SYNC_PREFS, hiddenWorkspaces: ['/work/app'] }, now), false)
  assert.equal(shouldShowPaneInWorkspace(base, { ...DEFAULT_SYNC_PREFS, hiddenSessions: ['pane-1'] }, now), false)
  assert.equal(shouldShowPaneInWorkspace({ ...base, engine: 'acp' }, { ...DEFAULT_SYNC_PREFS, engineFilter: 'herdr' }, now), false)
  assert.equal(shouldShowPaneInWorkspace({ ...base, lastActivityAt: now - 25 * 60 * 60 * 1000 }, { ...DEFAULT_SYNC_PREFS, syncMode: 'all', activeOnly: true }, now), false)
  assert.equal(shouldShowPaneInWorkspace(base, DEFAULT_SYNC_PREFS, now), true)
})

test('workspace sync preferences persist and hide/unhide round trip', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-sync-'))
  const prefsPath = path.join(dir, 'workspace-sync.json')
  const saved = await saveWorkspaceSyncPrefs({ ...DEFAULT_SYNC_PREFS, syncMode: 'all' }, { prefsPath })
  assert.equal(saved.syncMode, 'all')
  assert.deepEqual((await loadWorkspaceSyncPrefs({ prefsPath })).syncMode, 'all')
  await hideWorkspaceSyncItem({ kind: 'workspace', key: '/work/app' }, { prefsPath })
  await hideWorkspaceSyncItem({ kind: 'session', key: 'pane-1' }, { prefsPath })
  let hidden = await loadWorkspaceSyncPrefs({ prefsPath })
  assert.deepEqual(hidden.hiddenWorkspaces, ['/work/app'])
  assert.deepEqual(hidden.hiddenSessions, ['pane-1'])
  await unhideWorkspaceSyncItem({ kind: 'workspace', key: '/work/app' }, { prefsPath })
  await unhideWorkspaceSyncItem({ kind: 'session', key: 'pane-1' }, { prefsPath })
  hidden = await loadWorkspaceSyncPrefs({ prefsPath })
  assert.deepEqual(hidden.hiddenWorkspaces, [])
  assert.deepEqual(hidden.hiddenSessions, [])
})

test('connections hub and css satisfy v12 product surface and budget', async () => {
  const view = await fs.readFile(new URL('../src/features/connections/connections-view.jsx', import.meta.url), 'utf8')
  const css = await fs.readFile(new URL('../src/ui/styles/13-connections.css', import.meta.url), 'utf8')
  assert.doesNotMatch(view, /SSH 集群|SshSection/)
  assert.match(view, /工作区与标签/)
  assert.match(view, /ACP Agent 引擎/)
  // V26 Nodes rewrite: ~80 inline style blocks moved into the stylesheet, so the per-file cap rose from 7,000 B.
  // The repo-wide cap in css-budget.test.mjs is the binding limit; this one only stops the file from growing unnoticed.
  assert.ok(Buffer.byteLength(css) <= 13_000, `13-connections.css is ${Buffer.byteLength(css)} B (cap 13,000 B)`)
  const files = await fs.readdir(new URL('../src/ui/styles/', import.meta.url))
  const sizes = await Promise.all(files.filter((name) => name.endsWith('.css')).map(async (name) => (await fs.stat(new URL('../src/ui/styles/' + name, import.meta.url))).size))
  assert.ok(sizes.reduce((sum, size) => sum + size, 0) <= 215 * 1024)
})
