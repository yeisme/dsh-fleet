import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { bindingSessionId, createBindingStore, createBridgedSession, reconcileHerdrToDshWorkspaces } from '../lib/bridge/dsh-workspace-sync.js'
import { DEFAULT_SYNC_PREFS } from '../lib/fleet/workspace-sync-prefs.js'

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-workspace-sync-'))
  const project = path.join(root, 'project')
  await fs.mkdir(project)
  const bindingsPath = path.join(root, 'bindings.json')
  const workspaces = new Map()
  const attached = []
  const archived = []
  const workspaceRegistry = {
    async create(projectPath, title) {
      const existing = workspaces.get(projectPath)
      if (existing) return existing
      const workspace = { id: `workspace-${workspaces.size + 1}`, path: projectPath, title, sessionIds: [], async attachSession(id) { this.sessionIds.push(id); attached.push(id) } }
      workspaces.set(projectPath, workspace)
      return workspace
    },
    async list() { return [...workspaces.values()] },
    async archiveSession(id) { archived.push(id) },
  }
  const sessionMap = new Map()
  const sessions = {
    async get(id) { return sessionMap.get(id) ?? null },
    async create(id, meta) { const value = { id, meta }; sessionMap.set(id, value); return value },
  }
  return { root, project, bindingsPath, workspaceRegistry, sessions, workspaces, attached, archived, bindingStore: createBindingStore({ bindingsPath }) }
}

function pane(id, project, extra = {}) {
  return { id, paneId: id, workspaceId: 'herdr-project', tabId: `tab-${id}`, cwd: project, workspaceLabel: 'Project', agent: { kind: 'claude' }, status: 'working', lastActivityAt: 1_700_000_000_000, ...extra }
}

test('binding ids are stable, safe, and bounded', () => {
  const id = bindingSessionId('herdr', 'pane/with spaces?')
  assert.equal(id, bindingSessionId('herdr', 'pane/with spaces?'))
  assert.match(id, /^fleet-herdr-[a-zA-Z0-9_-]+$/)
  assert.ok(id.length <= 64)
})

test('one project maps to one native workspace and each pane attaches idempotently', async (t) => {
  const f = await fixture()
  t.after(() => fs.rm(f.root, { recursive: true, force: true }))
  const panes = [pane('pane-a', f.project), pane('pane-b', f.project, { tabId: 'tab-2' }), pane('shell', f.project, { agent: null, engine: 'shell' }), pane('remote', f.project, { machineId: 'other-machine' }), pane('old', f.project, { status: 'idle', lastActivityAt: 1_600_000_000_000 })]
  const first = await reconcileHerdrToDshWorkspaces({ panes, prefs: DEFAULT_SYNC_PREFS, workspaceRegistry: f.workspaceRegistry, sessions: f.sessions, bindingStore: f.bindingStore, now: () => 1_700_000_000_000 })
  const second = await reconcileHerdrToDshWorkspaces({ panes, prefs: DEFAULT_SYNC_PREFS, workspaceRegistry: f.workspaceRegistry, sessions: f.sessions, bindingStore: f.bindingStore, now: () => 1_700_000_000_000 })
  assert.equal(first.syncedWorkspaces, 1)
  assert.equal(first.syncedSessions, 2)
  assert.equal(second.syncedWorkspaces, 1)
  assert.equal(f.workspaces.size, 1)
  assert.deepEqual(f.attached, [bindingSessionId('herdr', 'pane-a'), bindingSessionId('herdr', 'pane-b')])
  assert.equal((await f.bindingStore.list()).length, 2)
})

test('hidden project archives bindings without killing a process', async (t) => {
  const f = await fixture()
  t.after(() => fs.rm(f.root, { recursive: true, force: true }))
  await reconcileHerdrToDshWorkspaces({ panes: [pane('pane-a', f.project)], prefs: DEFAULT_SYNC_PREFS, workspaceRegistry: f.workspaceRegistry, sessions: f.sessions, bindingStore: f.bindingStore, now: () => 1_700_000_000_000 })
  const result = await reconcileHerdrToDshWorkspaces({ panes: [pane('pane-a', f.project)], prefs: { ...DEFAULT_SYNC_PREFS, hiddenWorkspaces: [f.project] }, workspaceRegistry: f.workspaceRegistry, sessions: f.sessions, bindingStore: f.bindingStore, now: () => 1_700_000_000_000 })
  assert.equal(result.hiddenCount, 1)
  assert.deepEqual(f.archived, [bindingSessionId('herdr', 'pane-a')])
  assert.equal((await f.bindingStore.get(bindingSessionId('herdr', 'pane-a'))).hidden, true)
})

test('ACP spawn creates and mounts a bridged DSH session', async (t) => {
  const f = await fixture()
  t.after(() => fs.rm(f.root, { recursive: true, force: true }))
  let started
  const result = await createBridgedSession({
    engine: 'acp', workspacePath: f.project, agentKind: 'codex', presetId: 'codex', argv: ['codex-acp'], prompt: 'hello', title: 'New agent',
    acp: { async start(options) { started = options; return { id: 'acp-1', cwd: options.cwd, agentKind: 'codex', title: options.title } } },
    workspaceRegistry: f.workspaceRegistry, sessions: f.sessions, bindingStore: f.bindingStore,
  })
  assert.equal(result.ok, true)
  assert.equal(result.sessionId, bindingSessionId('acp', 'acp-1'))
  assert.equal(await fs.realpath(started.cwd), await fs.realpath(f.project))
  assert.deepEqual(f.attached, [result.sessionId])
})

test('missing DSH host services gracefully degrades to binding store mode', async (t) => {
  const f = await fixture()
  t.after(() => fs.rm(f.root, { recursive: true, force: true }))
  const result = await reconcileHerdrToDshWorkspaces({ panes: [pane('pane-a', f.project)], prefs: DEFAULT_SYNC_PREFS, bindingStore: f.bindingStore, now: () => 1_700_000_000_000 })
  assert.equal(result.ok, true)
  assert.equal(result.syncedWorkspaces, 1)
  assert.equal(result.syncedSessions, 1)
})
