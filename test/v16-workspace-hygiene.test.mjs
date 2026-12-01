import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import {
  attachDshWorkspaceSync,
  bindingSessionId,
  cleanupStaleWorkspaces,
  createBindingStore,
  createBridgedSession,
  reconcileHerdrToDshWorkspaces,
} from '../lib/bridge/dsh-workspace-sync.js'
import {
  DEFAULT_SYNC_PREFS,
  loadWorkspaceSyncPrefs,
  saveWorkspaceSyncPrefs,
} from '../lib/fleet/workspace-sync-prefs.js'
import { createApiRouter } from '../lib/api/router.js'
import { registerRoutes as registerWorkspaceSyncRoutes } from '../lib/api/routes/workspace-sync.js'
import { createFleetApiClient } from '../src/sdk/fleet-api-client.js'
import { HttpAdapter } from '../src/sdk/adapters/http.js'
import { FixtureAdapter } from '../src/sdk/adapters/fixture.js'

async function makeTempRoot(prefix = 'v16-ws-hygiene-') {
  const raw = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  return fs.realpathSync(raw)
}

function createStrictHost({ preseededWorkspaces = [], preseededSessions = [], archivedIds = [] } = {}) {
  const workspacesById = new Map()
  const workspacesByPath = new Map()
  const archivedSet = new Set(archivedIds.map(String))
  const sessionsMap = new Map()
  const eventsLog = new Map()
  const archiveCalls = []
  const unarchiveCalls = []
  const detachCalls = []
  const deleteCalls = []
  let seqCounter = 0

  const makeWorkspace = (record) => {
    const ws = {
      id: record.id,
      path: record.path,
      title: record.title ?? (path.basename(record.path) || record.path),
      sessionIds: [...(record.sessionIds ?? [])],
      async setTitle(nextTitle) {
        this.title = nextTitle
      },
      async attachSession(sessionId) {
        const sid = String(sessionId)
        const sess = sessionsMap.get(sid)
        if (!sess) throw new Error(`unknown session: ${sid}`)
        if (sess.header.cwd !== this.path) {
          throw new Error(`cwd mismatch: session.header.cwd=${sess.header.cwd} !== workspace.path=${this.path}`)
        }
        if (!this.sessionIds.includes(sid)) this.sessionIds.push(sid)
      },
      async detachSession(sessionId) {
        const sid = String(sessionId)
        detachCalls.push({ workspaceId: this.id, sessionId: sid })
        this.sessionIds = this.sessionIds.filter((id) => id !== sid)
      },
    }
    return ws
  }

  for (const seed of preseededWorkspaces) {
    const ws = makeWorkspace(seed)
    workspacesById.set(ws.id, ws)
    workspacesByPath.set(ws.path, ws)
  }

  for (const s of preseededSessions) {
    const log = [...(s.events ?? [])]
    eventsLog.set(s.id, log)
    sessionsMap.set(s.id, {
      id: s.id,
      header: { cwd: s.cwd ?? '' },
      meta: { cwd: s.cwd ?? '' },
      get seq() { return typeof s.seq === 'number' ? s.seq : log.length },
      async append(type, data) { log.push({ type, data }) },
      snapshotEvents() { return [...log] },
      deriveMessages() { return [...(s.messages ?? [])] },
    })
  }

  const workspaceRegistry = {
    get archivedSessionIds() {
      return [...archivedSet]
    },
    async create(wsPath, title) {
      const existing = workspacesByPath.get(wsPath)
      if (existing) return existing
      const id = `ws-${++seqCounter}`
      const ws = makeWorkspace({ id, path: wsPath, title })
      workspacesById.set(id, ws)
      workspacesByPath.set(wsPath, ws)
      return ws
    },
    list() {
      return [...workspacesById.values()]
    },
    async delete(id) {
      deleteCalls.push(id)
      const ws = workspacesById.get(id)
      if (!ws) return false
      workspacesById.delete(id)
      workspacesByPath.delete(ws.path)
      return true
    },
    async archiveSession(sessionId) {
      const sid = String(sessionId)
      archiveCalls.push(sid)
      archivedSet.add(sid)
    },
    async unarchiveSession(sessionId) {
      const sid = String(sessionId)
      unarchiveCalls.push(sid)
      archivedSet.delete(sid)
    },
  }

  const sessions = {
    async get(id) {
      return sessionsMap.get(String(id)) ?? null
    },
    async create(id, options = {}) {
      const sid = String(id)
      const meta = options?.meta ?? {}
      const log = []
      eventsLog.set(sid, log)
      const entity = {
        id: sid,
        header: { cwd: meta.cwd },
        meta,
        get seq() { return log.length },
        async append(type, data) {
          log.push({ type, data })
        },
        snapshotEvents() { return [...log] },
        deriveMessages() { return [] },
      }
      sessionsMap.set(sid, entity)
      return entity
    },
  }

  return {
    workspaceRegistry,
    sessions,
    workspacesById,
    workspacesByPath,
    archivedSet,
    sessionsMap,
    eventsLog,
    archiveCalls,
    unarchiveCalls,
    detachCalls,
    deleteCalls,
  }
}

function makeGitWorktreeFixture(root, repoName, worktreeNames = []) {
  const mainRepo = path.join(root, repoName)
  fs.mkdirSync(path.join(mainRepo, '.git', 'worktrees'), { recursive: true })
  const worktrees = {}
  for (const wtName of worktreeNames) {
    const wtGitDir = path.join(mainRepo, '.git', 'worktrees', wtName)
    const wtDir = path.join(root, '.herdr', 'worktrees', repoName, wtName)
    fs.mkdirSync(wtGitDir, { recursive: true })
    fs.mkdirSync(wtDir, { recursive: true })
    fs.writeFileSync(path.join(wtGitDir, 'commondir'), '../..\n', 'utf8')
    fs.writeFileSync(path.join(wtDir, '.git'), `gitdir: ${wtGitDir}\n`, 'utf8')
    worktrees[wtName] = wtDir
  }
  return { mainRepo, worktrees }
}

function makePane(id, cwd, extra = {}) {
  return {
    id,
    paneId: id,
    cwd,
    status: 'working',
    agent: { kind: 'claude', display: `Claude ${id}` },
    lastActivityAt: 1_760_000_000_000,
    ...extra,
  }
}

function mockReq(method, url, body = null) {
  const payload = body === null ? '' : JSON.stringify(body)
  const stream = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : [])
  stream.method = method
  stream.url = url
  stream.headers = {
    host: '127.0.0.1:3082',
    ...(body !== null ? { 'content-type': 'application/json' } : {}),
  }
  return stream
}

function mockRes() {
  const res = new EventEmitter()
  res.statusCode = 200
  res.headers = {}
  res.headersSent = false
  res.chunks = []
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status
    res.headers = headers
    res.headersSent = true
  }
  res.end = (chunk) => {
    if (chunk !== undefined) res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
    res.emit('finish')
  }
  res.json = () => JSON.parse(Buffer.concat(res.chunks).toString('utf8'))
  return res
}

describe('V16 Workspace Hygiene: DSH_HOME environment isolation', () => {
  it('computes default bindings and prefs paths dynamically from process.env.DSH_HOME', async (t) => {
    const root = await makeTempRoot('v16-dsh-home-')
    const prodHome = path.join(root, 'dsh-prod')
    const testHome = path.join(root, 'dsh-test')
    const prevDshHome = process.env.DSH_HOME
    t.after(async () => {
      if (prevDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevDshHome
      await fsp.rm(root, { recursive: true, force: true })
    })

    process.env.DSH_HOME = prodHome
    const prodStore = createBindingStore()
    assert.equal(prodStore.path, path.join(prodHome, 'fleet', 'session-bindings.json'))
    await prodStore.set({ sessionId: 'fleet-herdr-prod', workspacePath: '/work/prod', hidden: false })
    await saveWorkspaceSyncPrefs({ ...DEFAULT_SYNC_PREFS, syncMode: 'all' })

    process.env.DSH_HOME = testHome
    const testStore = createBindingStore()
    assert.equal(testStore.path, path.join(testHome, 'fleet', 'session-bindings.json'))
    assert.deepEqual(await testStore.list(), [])
    assert.equal((await loadWorkspaceSyncPrefs()).syncMode, DEFAULT_SYNC_PREFS.syncMode)

    await testStore.set({ sessionId: 'fleet-herdr-test', workspacePath: '/work/test', hidden: false })
    await saveWorkspaceSyncPrefs({ ...DEFAULT_SYNC_PREFS, syncMode: 'whitelist', includedWorkspaces: ['/work/test'] })

    process.env.DSH_HOME = prodHome
    assert.equal((await loadWorkspaceSyncPrefs()).syncMode, 'all')
    const prodReloaded = createBindingStore()
    assert.deepEqual((await prodReloaded.list()).map((b) => b.sessionId), ['fleet-herdr-prod'])

    process.env.DSH_HOME = testHome
    assert.equal((await loadWorkspaceSyncPrefs()).syncMode, 'whitelist')
    const testReloaded = createBindingStore()
    assert.deepEqual((await testReloaded.list()).map((b) => b.sessionId), ['fleet-herdr-test'])
  })

  it('reads legacy flat bindings JSON and persists managed workspaces in structured format', async (t) => {
    const root = await makeTempRoot('v16-legacy-store-')
    t.after(() => fsp.rm(root, { recursive: true, force: true }))
    const bindingsPath = path.join(root, 'session-bindings.json')
    await fsp.writeFile(bindingsPath, JSON.stringify({
      'fleet-herdr-old': { sessionId: 'fleet-herdr-old', workspacePath: '/work/a', hidden: false },
    }), 'utf8')

    const store = createBindingStore({ bindingsPath })
    assert.equal((await store.get('fleet-herdr-old')).workspacePath, '/work/a')
    await store.trackManagedWorkspace({ id: 'ws-1', path: '/work/a' })

    const reloaded = createBindingStore({ bindingsPath })
    assert.deepEqual(await reloaded.getManagedWorkspaces(), { ids: ['ws-1'], paths: ['/work/a'] })
    assert.equal((await reloaded.get('fleet-herdr-old')).workspacePath, '/work/a')
  })
})

describe('V16 Workspace Hygiene: blocked non-project dirs & tilde expansion', () => {
  it('skips /, /Users, ~, ~/workspace, and /tmp unless explicitly included, while syncing real ~/workspace/<repo>', async (t) => {
    const root = await makeTempRoot('v16-blocked-')
    const fakeHome = path.join(root, 'fake-home')
    const workspaceContainer = path.join(fakeHome, 'workspace')
    const realProject = path.join(workspaceContainer, 'demo-app')
    await fsp.mkdir(realProject, { recursive: true })
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const host = createStrictHost()
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    const panes = [
      makePane('p-root', '/'),
      makePane('p-users', '/Users'),
      makePane('p-tilde', '~'),
      makePane('p-home', fakeHome),
      makePane('p-ws-container', '~/workspace'),
      makePane('p-tmp', '/tmp'),
      makePane('p-real', '~/workspace/demo-app', { workspaceLabel: 'demo-app' }),
    ]

    const res = await reconcileHerdrToDshWorkspaces({
      panes,
      prefs: DEFAULT_SYNC_PREFS,
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      home: fakeHome,
      now: () => 1_760_000_000_000,
    })

    assert.equal(res.ok, true)
    assert.equal(res.syncedWorkspaces, 1)
    assert.equal(res.syncedSessions, 1)
    assert.deepEqual(host.workspaceRegistry.list().map((w) => w.path), [realProject])

    // Explicit inclusion in prefs.includedWorkspaces overrides non-project block
    const resIncluded = await reconcileHerdrToDshWorkspaces({
      panes: [makePane('p-ws-container', '~/workspace'), makePane('p-real', '~/workspace/demo-app')],
      prefs: { ...DEFAULT_SYNC_PREFS, includedWorkspaces: ['~/workspace'] },
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      home: fakeHome,
      now: () => 1_760_000_000_000,
    })
    assert.equal(resIncluded.syncedWorkspaces, 2)
    assert.ok(host.workspacesByPath.has(workspaceContainer))
  })
})

describe('V16 Workspace Hygiene: Git worktree grouping & zero fake turns', () => {
  it('merges multiple Git worktrees into one main-repo workspace, preserves attachSession cwd invariant, and never writes fake turn/start or turn/end', async (t) => {
    const root = await makeTempRoot('v16-git-wt-')
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const { mainRepo, worktrees } = makeGitWorktreeFixture(root, 'noemi-director', ['feat-alpha', 'feat-beta'])
    const subDir = path.join(mainRepo, 'packages', 'ui')
    await fsp.mkdir(subDir, { recursive: true })

    const host = createStrictHost()
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })

    const res = await reconcileHerdrToDshWorkspaces({
      panes: [
        makePane('w1:p1', worktrees['feat-alpha'], { workspaceLabel: 'feat-alpha', branch: 'feat/alpha' }),
        makePane('w2:p2', worktrees['feat-beta'], { workspaceLabel: 'feat-beta', branch: 'feat/beta' }),
      ],
      acpSessions: [
        { id: 'acp-sub', cwd: subDir, title: 'OpenCode UI', agentKind: 'opencode', status: 'working', lastActivityAt: 1_760_000_000_000 },
      ],
      prefs: DEFAULT_SYNC_PREFS,
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      now: () => 1_760_000_000_000,
    })

    assert.equal(res.ok, true)
    assert.equal(res.syncedWorkspaces, 1, 'all worktrees + subdir must merge into ONE main repo workspace')
    assert.equal(res.syncedSessions, 3)

    const workspaces = host.workspaceRegistry.list()
    assert.equal(workspaces.length, 1)
    assert.equal(workspaces[0].path, mainRepo)
    assert.equal(workspaces[0].title, 'noemi-director')
    assert.equal(workspaces[0].sessionIds.length, 3, 'all 3 sessions must pass strict header.cwd === workspace.path attachSession check')

    const bAlpha = await bindingStore.get(bindingSessionId('herdr', 'w1:p1'))
    assert.equal(bAlpha.workspacePath, mainRepo)
    assert.equal(bAlpha.workspaceTitle, 'noemi-director')
    assert.equal(bAlpha.cwd, worktrees['feat-alpha'])
    assert.equal(bAlpha.worktreePath, worktrees['feat-alpha'])
    assert.equal(bAlpha.isWorktree, true)

    const sAlpha = host.sessionsMap.get(bAlpha.sessionId)
    assert.equal(sAlpha.header.cwd, mainRepo)
    assert.equal(sAlpha.meta.originalCwd, worktrees['feat-alpha'])
    assert.equal(sAlpha.meta.fleetBridge, true)
    assert.equal(sAlpha.meta.engine, 'herdr')
    assert.equal(sAlpha.meta.paneId, 'w1:p1')

    // DSH marks sessions `blank: true` until `turn/start` is committed; omit `turn/end` so TurnProcessNodeView never renders "已完成，用时 1 秒".
    for (const [sid, events] of host.eventsLog.entries()) {
      assert.equal(events.some((e) => e.type === 'turn/end'), false, `session ${sid} must NOT contain fake turn/end`)
      assert.equal(events.some((e) => e.type === 'turn/start'), true, `session ${sid} must emit turn/start so DSH sidebar shows it`)
      assert.equal(events.length, 2, `session ${sid} should only seed turn/start + session/title`)
      assert.equal(events[0].type, 'turn/start')
      assert.equal(events[1].type, 'session/title')
      assert.deepEqual(events[1].data.source, { kind: 'user' })
    }

    // Re-reconcile does not duplicate seed events when seq > 0
    await reconcileHerdrToDshWorkspaces({
      panes: [makePane('w1:p1', worktrees['feat-alpha'])],
      prefs: DEFAULT_SYNC_PREFS,
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      now: () => 1_760_000_000_000,
    })
    assert.equal(host.eventsLog.get(bAlpha.sessionId).length, 2)
  })
})

describe('V16 Workspace Hygiene: automatic empty workspace deletion & cleanupStaleWorkspaces', () => {
  it('archives, detaches, and deletes managed workspace automatically when its last session closes', async (t) => {
    const root = await makeTempRoot('v16-auto-delete-')
    const project = path.join(root, 'ephemeral-app')
    await fsp.mkdir(project)
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const host = createStrictHost()
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })

    const r1 = await reconcileHerdrToDshWorkspaces({
      panes: [makePane('p-close', project)],
      prefs: DEFAULT_SYNC_PREFS,
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      now: () => 1_760_000_000_000,
    })
    assert.equal(r1.syncedWorkspaces, 1)
    assert.equal(host.workspaceRegistry.list().length, 1)
    const wsId = host.workspaceRegistry.list()[0].id
    const sid = bindingSessionId('herdr', 'p-close')

    // Pane closes -> reconcile archives, detaches, and deletes empty managed workspace
    const r2 = await reconcileHerdrToDshWorkspaces({
      panes: [],
      prefs: DEFAULT_SYNC_PREFS,
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      now: () => 1_760_000_005_000,
    })

    assert.equal(r2.hiddenCount, 1)
    assert.deepEqual(host.archiveCalls, [sid], 'must archive once without duplicate calls')
    assert.deepEqual(host.detachCalls, [{ workspaceId: wsId, sessionId: sid }], 'must detach once without duplicate calls')
    assert.deepEqual(host.deleteCalls, [wsId], 'must delete now-empty managed workspace')
    assert.equal(host.workspaceRegistry.list().length, 0)
    assert.equal((await bindingStore.get(sid)).hidden, true)
  })

  it('cleanupStaleWorkspaces removes blocked, fragmented, and empty fleet workspaces while strictly protecting default-workspace, demo-play, and active native workspaces', async (t) => {
    const root = await makeTempRoot('v16-cleanup-safe-')
    const fakeHome = path.join(root, 'fake-home')
    const dshHome = path.join(root, 'dsh-test')
    const wsContainer = path.join(fakeHome, 'workspace')
    const mainRepo = path.join(wsContainer, 'noemi-director')
    const nativeRepo = path.join(wsContainer, 'user-native-app')
    const manualEmpty = path.join(wsContainer, 'manual-empty-folder')
    const emptyFleetRepo = path.join(wsContainer, 'old-fleet-repo')
    const defaultWsPath = path.join(dshHome, 'default-workspace')
    const demoPlayPath = path.join(wsContainer, 'demo-play')
    const wtEmpty = path.join(fakeHome, '.herdr', 'worktrees', 'noemi-director', 'wt-empty')
    const wtBlankNative = path.join(fakeHome, '.herdr', 'worktrees', 'noemi-director', 'wt-blank-native')
    const wtRealNative = path.join(fakeHome, '.herdr', 'worktrees', 'noemi-director', 'wt-real-native')
    const wtColdNative = path.join(fakeHome, '.herdr', 'worktrees', 'noemi-director', 'wt-cold-native')
    const wtMigrated = path.join(fakeHome, '.herdr', 'worktrees', 'noemi-director', 'wt-migrated')

    for (const dir of [
      wsContainer, mainRepo, nativeRepo, manualEmpty, emptyFleetRepo,
      defaultWsPath, demoPlayPath, wtEmpty, wtBlankNative, wtRealNative, wtColdNative, wtMigrated,
    ]) {
      await fsp.mkdir(dir, { recursive: true })
    }
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    await bindingStore.set({
      sessionId: 'fleet-herdr-live',
      workspaceId: 'ws-main',
      workspacePath: mainRepo,
      hidden: false,
    })
    await bindingStore.trackManagedWorkspace({ id: 'ws-empty-fleet', path: emptyFleetRepo })

    const host = createStrictHost({
      archivedIds: ['fleet-herdr-archived'],
      preseededSessions: [
        { id: 'native-active-1', cwd: nativeRepo, seq: 8, messages: [{ role: 'user', content: 'hello' }] },
        { id: 'native-blank-wt', cwd: wtBlankNative, seq: 1, events: [{ type: 'session/title', data: { title: 'Empty' } }], messages: [] },
        { id: 'native-real-wt', cwd: wtRealNative, seq: 12, events: [{ type: 'user/message', data: { text: 'keep me' } }], messages: [{ role: 'user', content: 'keep me' }] },
        // native-cold-wt intentionally NOT in live sessionsMap (uninspectable -> fail-safe keep!)
      ],
      preseededWorkspaces: [
        { id: 'default-workspace', path: defaultWsPath, title: 'default-workspace', sessionIds: ['fleet-herdr-ghost'] },
        { id: 'ws-demo', path: demoPlayPath, title: 'demo-play', sessionIds: [] },
        { id: 'ws-native-active', path: nativeRepo, title: 'user-native-app', sessionIds: ['native-active-1'] },
        { id: 'ws-manual-empty', path: manualEmpty, title: 'manual-empty-folder', sessionIds: [] },
        { id: 'ws-main', path: mainRepo, title: 'noemi-director', sessionIds: ['fleet-herdr-live'] },
        { id: 'ws-blocked-users', path: '/Users', title: 'Users', sessionIds: [] },
        { id: 'ws-blocked-home', path: fakeHome, title: 'fake-home', sessionIds: ['fleet-herdr-stale-home'] },
        { id: 'ws-blocked-container', path: wsContainer, title: 'workspace', sessionIds: ['fleet-herdr-archived'] },
        { id: 'ws-wt-empty', path: wtEmpty, title: 'wt-empty', sessionIds: ['fleet-herdr-wt-stale'] },
        { id: 'ws-wt-blank', path: wtBlankNative, title: 'wt-blank-native', sessionIds: ['native-blank-wt'] },
        { id: 'ws-wt-real', path: wtRealNative, title: 'wt-real-native', sessionIds: ['native-real-wt'] },
        { id: 'ws-wt-cold', path: wtColdNative, title: 'wt-cold-native', sessionIds: ['native-cold-wt'] },
        { id: 'ws-wt-migrated', path: wtMigrated, title: 'wt-migrated', sessionIds: ['fleet-herdr-live'] },
        { id: 'ws-empty-fleet', path: emptyFleetRepo, title: 'old-fleet-repo', sessionIds: ['fleet-herdr-archived'] },
      ],
    })

    const cleanup = await cleanupStaleWorkspaces({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      prefs: DEFAULT_SYNC_PREFS,
      home: fakeHome,
      env: { DSH_HOME: dshHome },
    })

    assert.equal(cleanup.ok, true)
    const remainingIds = new Set(host.workspaceRegistry.list().map((w) => w.id))

    // Protected & native workspaces MUST remain untouched
    assert.ok(remainingIds.has('default-workspace'), 'default-workspace must NEVER be deleted')
    assert.ok(remainingIds.has('ws-demo'), 'demo-play must NEVER be deleted')
    assert.ok(remainingIds.has('ws-native-active'), 'active native workspace must NEVER be deleted')
    assert.ok(remainingIds.has('ws-manual-empty'), 'user manual empty folder must NEVER be deleted')
    assert.ok(remainingIds.has('ws-main'), 'active main repo workspace must remain')
    assert.ok(remainingIds.has('ws-wt-real'), 'fragmented dir with real native conversation must NEVER be deleted')
    assert.ok(remainingIds.has('ws-wt-cold'), 'fragmented dir with uninspectable cold native session must NEVER be deleted')

    // Stale/blocked/fragmented/empty-managed workspaces MUST be deleted
    assert.equal(remainingIds.has('ws-blocked-users'), false)
    assert.equal(remainingIds.has('ws-blocked-home'), false)
    assert.equal(remainingIds.has('ws-blocked-container'), false)
    assert.equal(remainingIds.has('ws-wt-empty'), false)
    assert.equal(remainingIds.has('ws-wt-blank'), false)
    assert.equal(remainingIds.has('ws-wt-migrated'), false)
    assert.equal(remainingIds.has('ws-empty-fleet'), false)
    assert.equal(cleanup.removedCount, 7)

    // Ghost session on default-workspace was archived & detached, while live migrated session was NOT globally archived
    assert.ok(host.archivedSet.has('fleet-herdr-ghost'))
    assert.equal(host.workspacesById.get('default-workspace').sessionIds.includes('fleet-herdr-ghost'), false)
    assert.equal(host.archivedSet.has('fleet-herdr-live'), false, 'live session migrated from worktree must NOT be globally archived')
    assert.deepEqual(host.workspacesById.get('ws-main').sessionIds, ['fleet-herdr-live'])
  })

  it('inspects persisted cold worktree shells via sessionQuery and raw workspace.json fleet history safely', async (t) => {
    const root = await makeTempRoot('v16-cold-query-')
    const fakeHome = path.join(root, 'fake-home')
    const dshHome = path.join(root, 'dsh-test')
    const storagesDir = path.join(dshHome, 'storages')
    const wtColdBlank = path.join(fakeHome, '.herdr', 'worktrees', 'lares', 'wt-cold-blank')
    const wtColdReal = path.join(fakeHome, '.herdr', 'worktrees', 'lares', 'wt-cold-real')
    const emptyRawFleet = path.join(fakeHome, 'workspace', 'solocut')
    const manualEmpty = path.join(fakeHome, 'workspace', 'manual-empty')
    for (const dir of [storagesDir, wtColdBlank, wtColdReal, emptyRawFleet, manualEmpty]) {
      await fsp.mkdir(dir, { recursive: true })
    }
    await fsp.writeFile(path.join(storagesDir, 'workspace.json'), JSON.stringify({
      tables: {
        workspaces: {
          'ws-raw-fleet-empty': { path: emptyRawFleet, sessionIds: ['fleet-herdr-old-gone'] },
          'ws-manual-empty': { path: manualEmpty, sessionIds: [] },
        },
      },
    }), 'utf8')
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const host = createStrictHost({
      preseededWorkspaces: [
        { id: 'ws-wt-cold-blank', path: wtColdBlank, title: 'wt-cold-blank', sessionIds: ['session-cold-blank'] },
        { id: 'ws-wt-cold-real', path: wtColdReal, title: 'wt-cold-real', sessionIds: ['session-cold-real'] },
        { id: 'ws-raw-fleet-empty', path: emptyRawFleet, title: 'solocut', sessionIds: [] },
        { id: 'ws-manual-empty', path: manualEmpty, title: 'manual-empty', sessionIds: [] },
      ],
    })

    const sessionQuery = {
      async listEvents(sid) {
        if (sid === 'session-cold-blank') {
          return [
            { type: 'permission/preset', seq: 0 },
            { type: 'sandbox/mode', seq: 1 },
            { type: 'approval/policy', seq: 2 },
            { type: 'session/end-seed', seq: 3 },
          ]
        }
        if (sid === 'session-cold-real') {
          return [
            { type: 'permission/preset', seq: 0 },
            { type: 'turn/start', seq: 1 },
            { type: 'user/message', seq: 2 },
          ]
        }
        return []
      },
    }

    const res = await cleanupStaleWorkspaces({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      sessionQuery,
      bindingStore: createBindingStore({ bindingsPath: path.join(root, 'bindings.json') }),
      prefs: DEFAULT_SYNC_PREFS,
      home: fakeHome,
      env: { DSH_HOME: dshHome },
    })

    assert.equal(res.ok, true)
    const remaining = new Set(host.workspaceRegistry.list().map((w) => w.id))
    assert.equal(remaining.has('ws-wt-cold-blank'), false, 'cold blank 0-turn worktree shell must be removed when sessionQuery confirms zero turns')
    assert.equal(remaining.has('ws-raw-fleet-empty'), false, 'empty workspace whose raw workspace.json only had fleet-* sessions must be removed')
    assert.equal(remaining.has('ws-wt-cold-real'), true, 'cold worktree with real user/message must NEVER be removed')
    assert.equal(remaining.has('ws-manual-empty'), true, 'manual empty workspace with zero fleet history must NEVER be removed')
  })

  it('detaches a migrated fleet session from its prior worktree even when DSH sessionIds getter hides cwd-mismatched rows', async (t) => {
    const root = await makeTempRoot('v16-raw-detach-')
    const dshHome = path.join(root, 'dsh-test')
    const storagesDir = path.join(dshHome, 'storages')
    await fsp.mkdir(storagesDir, { recursive: true })
    const { mainRepo, worktrees } = makeGitWorktreeFixture(root, 'muweave-frame-studio', ['feat-v12'])
    const wtPath = worktrees['feat-v12']
    const migratedSid = bindingSessionId('herdr', 'w4X:p1')
    await fsp.writeFile(path.join(storagesDir, 'workspace.json'), JSON.stringify({
      tables: {
        workspaces: {
          'ws-wt-old': { path: wtPath, sessionIds: [migratedSid] },
          'ws-main-repo': { path: mainRepo, sessionIds: [] },
        },
      },
    }), 'utf8')
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const host = createStrictHost({
      preseededWorkspaces: [
        // Simulate DSH's filtered `ws.sessionIds` getter hiding `migratedSid` while raw workspace.json still lists it!
        { id: 'ws-wt-old', path: wtPath, title: 'feat-v12', sessionIds: [] },
        { id: 'ws-main-repo', path: mainRepo, title: 'muweave-frame-studio', sessionIds: [] },
      ],
    })
    const eventsOrder = []
    const oldWs = host.workspacesById.get('ws-wt-old')
    const origDetach = oldWs.detachSession
    oldWs.detachSession = async (sid) => {
      eventsOrder.push(`detach:ws-wt-old:${sid}`)
      return origDetach(sid)
    }
    const mainWs = host.workspacesById.get('ws-main-repo')
    const origAttach = mainWs.attachSession
    mainWs.attachSession = async (sid) => {
      eventsOrder.push(`attach:ws-main-repo:${sid}`)
      return origAttach(sid)
    }

    const res = await reconcileHerdrToDshWorkspaces({
      panes: [makePane('w4X:p1', wtPath, { workspaceLabel: 'feat-v12' })],
      prefs: DEFAULT_SYNC_PREFS,
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore: createBindingStore({ bindingsPath: path.join(root, 'bindings.json') }),
      env: { DSH_HOME: dshHome },
      now: () => 1_760_000_000_000,
    })

    assert.equal(res.ok, true)
    assert.deepEqual(eventsOrder, [
      `detach:ws-wt-old:${migratedSid}`,
      `attach:ws-main-repo:${migratedSid}`,
    ])
  })

  it('attachDshWorkspaceSync automatically runs cleanupStaleWorkspaces once on initial reconcile after hostAttached', async (t) => {
    const root = await makeTempRoot('v16-attach-cleanup-')
    const project = path.join(root, 'live-repo')
    const fakeHome = path.join(root, 'fake-home')
    await fsp.mkdir(project, { recursive: true })
    await fsp.mkdir(fakeHome, { recursive: true })
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const host = createStrictHost({
      preseededWorkspaces: [
        { id: 'ws-users', path: '/Users', title: 'Users', sessionIds: [] },
      ],
    })
    const sync = attachDshWorkspaceSync(null, {
      panes: () => [makePane('p1', project)],
      acpSessions: () => [],
      prefs: () => DEFAULT_SYNC_PREFS,
      bindingStore: createBindingStore({ bindingsPath: path.join(root, 'bindings.json') }),
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      home: fakeHome,
      now: () => 1_760_000_000_000,
      autoStart: false,
    })

    try {
      const r1 = await sync.reconcile()
      assert.equal(r1.ok, true)
      assert.equal(r1.cleanup.removedCount, 1)
      assert.deepEqual(host.deleteCalls, ['ws-users'])

      // Re-inject a stale workspace and run force reconcile -> initial auto-cleanup runs only once unless hiddenCount > 0 or manual cleanup
      await host.workspaceRegistry.create('/Users', 'Users')
      const r2 = await sync.reconcile({ force: true })
      assert.equal(r2.cleanup, undefined)

      // Manual controller.cleanupStaleWorkspaces cleans it up on demand
      const manual = await sync.cleanupStaleWorkspaces()
      assert.equal(manual.ok, true)
      assert.equal(manual.removedCount, 1)
    } finally {
      sync.dispose()
    }
  })
})

describe('V16 Workspace Hygiene: createBridgedSession tilde expansion & fallback', () => {
  it('expands ~, resolves Git worktree to main repo, emits only session/title, and returns paneId', async (t) => {
    const root = await makeTempRoot('v16-spawn-tilde-')
    const fakeHome = path.join(root, 'home')
    const { mainRepo, worktrees } = makeGitWorktreeFixture(fakeHome, 'fleet-repo', ['feat-acp'])
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const host = createStrictHost()
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    let receivedCwd = null

    const res = await createBridgedSession({
      engine: 'acp',
      workspacePath: '~/.herdr/worktrees/fleet-repo/feat-acp',
      agentKind: 'opencode',
      presetId: 'opencode-acp',
      title: 'OpenCode Worktree',
      acp: {
        async start(opts) {
          receivedCwd = opts.cwd
          return { id: 'opencode-acp-1234', cwd: opts.cwd, title: opts.title, agentKind: 'opencode' }
        },
      },
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      home: fakeHome,
    })

    assert.equal(res.ok, true)
    assert.equal(res.paneId, 'opencode-acp-1234')
    assert.equal(res.sessionId, bindingSessionId('acp', 'opencode-acp-1234'))
    assert.equal(receivedCwd, worktrees['feat-acp'])
    assert.equal(res.binding.workspacePath, mainRepo)
    assert.equal(res.binding.cwd, worktrees['feat-acp'])
    assert.equal(res.binding.worktreePath, worktrees['feat-acp'])
    assert.equal(res.binding.hidden, false)
    assert.deepEqual(host.workspaceRegistry.list().map((w) => w.path), [mainRepo])

    const events = host.eventsLog.get(res.sessionId)
    assert.equal(events.some((e) => e.type === 'turn/end'), false)
    assert.equal(events.some((e) => e.type === 'turn/start'), true)
    assert.equal(events.length, 2)
    assert.equal(events[0].type, 'turn/start')
    assert.equal(events[1].type, 'session/title')
  })

  it('falls back to first non-blocked workspace in registry or process.cwd() when workspacePath is empty or invalid', async (t) => {
    const root = await makeTempRoot('v16-spawn-fallback-')
    const defaultWs = path.join(root, 'default-workspace')
    await fsp.mkdir(defaultWs)
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const hostWithDefault = createStrictHost({
      preseededWorkspaces: [
        { id: 'ws-users', path: '/Users', title: 'Users', sessionIds: [] },
        { id: 'default-workspace', path: defaultWs, title: 'default-workspace', sessionIds: [] },
      ],
    })
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })

    const resEmpty = await createBridgedSession({
      engine: 'acp',
      workspacePath: '',
      acp: { async start(opts) { return { id: 'acp-empty', cwd: opts.cwd } } },
      workspaceRegistry: hostWithDefault.workspaceRegistry,
      sessions: hostWithDefault.sessions,
      bindingStore,
    })
    assert.equal(resEmpty.ok, true)
    assert.equal(resEmpty.binding.cwd, defaultWs)
    assert.equal(resEmpty.binding.workspacePath, defaultWs)

    const resInvalid = await createBridgedSession({
      engine: 'acp',
      workspacePath: '/definitely/missing/dir-v16-test',
      acp: { async start(opts) { return { id: 'acp-invalid', cwd: opts.cwd } } },
      workspaceRegistry: hostWithDefault.workspaceRegistry,
      sessions: hostWithDefault.sessions,
      bindingStore,
    })
    assert.equal(resInvalid.ok, true)
    assert.equal(resInvalid.binding.cwd, defaultWs)

    // No usable workspace in registry -> falls back to process.cwd()
    const emptyHost = createStrictHost()
    const resCwd = await createBridgedSession({
      engine: 'acp',
      workspacePath: '',
      acp: { async start(opts) { return { id: 'acp-cwd', cwd: opts.cwd } } },
      workspaceRegistry: emptyHost.workspaceRegistry,
      sessions: emptyHost.sessions,
      bindingStore,
    })
    assert.equal(resCwd.ok, true)
    assert.equal(resCwd.binding.cwd, fs.realpathSync(process.cwd()))
  })

  it('returns structured failure without creating ghost bindings when runtime start fails', async (t) => {
    const root = await makeTempRoot('v16-spawn-err-')
    const project = path.join(root, 'proj')
    await fsp.mkdir(project)
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const host = createStrictHost()
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })

    const resThrow = await createBridgedSession({
      engine: 'acp',
      workspacePath: project,
      acp: { async start() { throw new Error('binary not found') } },
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
    })
    assert.equal(resThrow.ok, false)
    assert.match(resThrow.message, /binary not found/)
    assert.equal((await bindingStore.list()).length, 0)
    assert.equal(host.workspaceRegistry.list().length, 0)
  })
})

describe('V16 Workspace Hygiene: HTTP cleanup route & SDK facade', () => {
  it('wires POST /plugin/fleet/workspace-sync/cleanup with confirm guard and SDK cleanupWorkspaces()', async () => {
    let cleanupCalls = 0
    const router = createApiRouter({
      connection: { requestRejection: () => undefined },
      routes: registerWorkspaceSyncRoutes({
        workspaceSync: {
          async cleanupStaleWorkspaces() {
            cleanupCalls += 1
            return { ok: true, scannedWorkspaces: 5, removedCount: 2, removedWorkspaces: [], archivedCount: 1, archivedSessions: ['fleet-herdr-x'], detachedCount: 1, detachedSessions: ['fleet-herdr-x'] }
          },
        },
      }),
    })

    // Without confirm: true -> 400
    const denied = mockRes()
    await router.dispatch(mockReq('POST', '/plugin/fleet/workspace-sync/cleanup', {}), denied)
    assert.equal(denied.statusCode, 400)
    assert.equal(cleanupCalls, 0)

    // With confirm: true -> 200
    const okRes = mockRes()
    await router.dispatch(mockReq('POST', '/plugin/fleet/workspace-sync/cleanup', { confirm: true }), okRes)
    assert.equal(okRes.statusCode, 200)
    assert.equal(okRes.json().ok, true)
    assert.equal(okRes.json().removedCount, 2)
    assert.equal(cleanupCalls, 1)

    // SDK HttpAdapter + workspaceSync domain facade
    const seenRequests = []
    const httpAdapter = new HttpAdapter({
      baseUrl: 'http://127.0.0.1:3082',
      fetchImpl: async (url, init) => {
        seenRequests.push({ url, method: init?.method, body: JSON.parse(init?.body ?? '{}') })
        return {
          status: 200,
          json: async () => ({ ok: true, removedCount: 3 }),
        }
      },
    })
    const client = createFleetApiClient({ adapter: httpAdapter })
    const sdkResult = await client.workspaceSync.cleanupWorkspaces()
    assert.equal(sdkResult.ok, true)
    assert.equal(sdkResult.removedCount, 3)
    assert.equal(seenRequests.length, 1)
    assert.equal(seenRequests[0].url, 'http://127.0.0.1:3082/plugin/fleet/workspace-sync/cleanup')
    assert.equal(seenRequests[0].method, 'POST')
    assert.deepEqual(seenRequests[0].body, { confirm: true })

    // FixtureAdapter parity check
    const fixtureClient = createFleetApiClient({ adapter: new FixtureAdapter({ scenario: 'busy', delta: 0 }) })
    assert.equal(typeof fixtureClient.workspaceSync.cleanupWorkspaces, 'function')
  })
})
