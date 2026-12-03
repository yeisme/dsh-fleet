import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import {
  MIGRATION_ID,
  readMigrationJournal,
  rollbackV25HerdrPurge,
  runV25HerdrPurge,
} from '../lib/bridge/v25-herdr-purge.js'
import {
  attachDshWorkspaceSync,
  bindingSessionId,
  createBindingStore,
  createBridgedSession,
  reconcileHerdrToDshWorkspaces,
  switchBridgedSessionEngine,
} from '../lib/bridge/dsh-workspace-sync.js'
import { FleetBridgedAgent } from '../lib/bridge/fleet-bridged-agent.js'
import { importTranscriptFrames, normalizeHerdrFrame } from '../lib/bridge/session-event-mirror.js'
import { BUILTIN_PRESETS } from '../lib/fleet/acp-discovery.js'
import { FLEET_LLM_PROVIDERS, resolveFleetProviderRoute } from '../shared/contracts/mode-bridge.js'
import { createApiRouter } from '../lib/api/router.js'
import { collectApiRoutes } from '../lib/api/routes/index.js'
import { registerRoutes as registerWorkspaceSyncRoutes } from '../lib/api/routes/workspace-sync.js'
import { registerRoutes as registerMigrationsRoutes } from '../lib/api/routes/migrations.js'
import { TeamOrchestrator } from '../lib/fleet/team-orchestrator.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function makeTempDir(prefix = 'dsh-v25-p1-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function makeFakeHost(workspacesSpec = [], { archivedIds = [] } = {}) {
  const archivedSet = new Set(archivedIds)
  const sessionsMap = new Map()
  const workspacesById = new Map()
  const calls = {
    createSession: [],
    appendEvent: [],
    archiveSession: [],
    unarchiveSession: [],
    detachSession: [],
    attachSession: [],
    deleteWorkspace: [],
  }

  const makeSessionEntity = (id, meta = {}) => {
    const events = []
    const entity = {
      id,
      meta,
      header: { cwd: meta.cwd ?? '' },
      get seq() { return events.length },
      async append(type, data) {
        calls.appendEvent.push({ id, type, data })
        events.push({ seq: events.length, type, data })
        return events.length - 1
      },
      snapshotEvents() { return [...events] },
    }
    sessionsMap.set(id, entity)
    return entity
  }

  const makeWorkspace = ({ id, path: wsPath, title = path.basename(wsPath), sessionIds = [] }) => {
    const ws = {
      id,
      path: wsPath,
      title,
      sessionIds: [...sessionIds],
      async attachSession(sid) {
        calls.attachSession.push({ workspaceId: id, sessionId: sid })
        if (!ws.sessionIds.includes(sid)) ws.sessionIds.push(sid)
      },
      async detachSession(sid) {
        calls.detachSession.push({ workspaceId: id, sessionId: sid })
        ws.sessionIds = ws.sessionIds.filter((s) => s !== sid)
      },
    }
    workspacesById.set(id, ws)
    return ws
  }

  for (const spec of workspacesSpec) makeWorkspace(spec)

  const workspaceRegistry = {
    get archivedSessionIds() { return [...archivedSet] },
    async list() { return [...workspacesById.values()] },
    async create(wsPath, title) {
      for (const ws of workspacesById.values()) {
        if (ws.path === wsPath) return ws
      }
      return makeWorkspace({ id: `ws-${workspacesById.size + 1}`, path: wsPath, title })
    },
    async archiveSession(sid) {
      calls.archiveSession.push(sid)
      archivedSet.add(sid)
    },
    async unarchiveSession(sid) {
      calls.unarchiveSession.push(sid)
      archivedSet.delete(sid)
    },
    async delete(wsId) {
      calls.deleteWorkspace.push(wsId)
      return workspacesById.delete(wsId)
    },
  }

  const sessions = {
    async get(id) { return sessionsMap.get(id) ?? null },
    async create(id, opts = {}) {
      calls.createSession.push({ id, opts })
      return makeSessionEntity(id, opts.meta ?? opts)
    },
  }

  return { workspaceRegistry, sessions, workspacesById, sessionsMap, archivedSet, calls, makeSessionEntity }
}

async function invokeRoute(router, { method = 'GET', url = '/', body = undefined } = {}) {
  const req = {
    method,
    url,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body), 'utf8')
    },
  }
  const res = {
    statusCode: 200,
    headers: {},
    raw: '',
    writeHead(status, headers = {}) { this.statusCode = status; Object.assign(this.headers, headers) },
    setHeader(k, v) { this.headers[k] = v },
    end(chunk = '') { this.raw += String(chunk) },
  }
  await router.dispatch(req, res, new URL(url, 'http://localhost').pathname)
  return { status: res.statusCode, body: res.raw ? JSON.parse(res.raw) : null }
}

describe('V25 Phase 1A Backend: v25-herdr-purge migration', () => {
  it('purges fleet-herdr-* idempotently (2nd run = 0 changes), preserves fleet-acp-* & native sessions, and protects archived-native workspaces', async (t) => {
    const root = makeTempDir('v25-purge-idem-')
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))

    const dshHome = path.join(root, 'dsh-test')
    const storagesDir = path.join(dshHome, 'storages')
    const fleetDir = path.join(dshHome, 'fleet')
    const repoA = path.join(root, 'repo-a')
    const userArchivedWs = path.join(root, 'user-archived-ws')
    const managedEmptyWs = path.join(root, 'managed-empty-ws')
    for (const dir of [storagesDir, fleetDir, repoA, userArchivedWs, managedEmptyWs]) {
      fs.mkdirSync(dir, { recursive: true })
    }

    const bindingsPath = path.join(fleetDir, 'session-bindings.json')
    const prefsPath = path.join(fleetDir, 'workspace-sync.json')
    const journalPath = path.join(fleetDir, 'migrations', `${MIGRATION_ID}.json`)

    // Pre-seed v1 bindings with herdr + acp + legacy dsh-acp
    fs.writeFileSync(bindingsPath, JSON.stringify({
      bindings: {
        'fleet-herdr-p1': { sessionId: 'fleet-herdr-p1', runtime: 'herdr', paneId: 'w1:p1', workspaceId: 'ws-a', workspacePath: repoA, hidden: false },
        'fleet-acp-c1': { sessionId: 'fleet-acp-c1', runtime: 'acp', paneId: 'acp:c1', workspaceId: 'ws-a', workspacePath: repoA, agentKind: 'claude', hidden: false },
        'fleet-acp-dsh-old': { sessionId: 'fleet-acp-dsh-old', runtime: 'acp', paneId: 'acp:dsh1', workspaceId: 'ws-a', workspacePath: repoA, agentKind: 'dsh', hidden: false },
      },
      managedWorkspaceIds: ['ws-managed-empty', 'ws-user-archived'],
      managedWorkspacePaths: [managedEmptyWs, userArchivedWs],
    }, null, 2))

    // Pre-seed prefs with herdr keys
    fs.writeFileSync(prefsPath, JSON.stringify({
      enabled: true,
      syncHerdr: true,
      engineFilter: 'herdr',
      hiddenSessions: ['fleet-herdr-p1', 'w1:p1', 'fleet-acp-c1'],
      sessionMeta: { 'fleet-herdr-p1': { note: 'old' }, 'fleet-acp-c1': { pinned: true } },
    }, null, 2))

    // Pre-seed raw workspace.json with live+raw herdr refs and an archived native session
    fs.writeFileSync(path.join(storagesDir, 'workspace.json'), JSON.stringify({
      tables: {
        workspaces: {
          'ws-a': { path: repoA, sessionIds: ['fleet-herdr-p1', 'fleet-herdr-raw-orphan', 'fleet-acp-c1', 'native-1'] },
          'ws-user-archived': { path: userArchivedWs, sessionIds: ['native-archived-1'] },
          'ws-managed-empty': { path: managedEmptyWs, sessionIds: ['fleet-herdr-p1'] },
        },
      },
    }, null, 2))

    const host = makeFakeHost([
      { id: 'ws-a', path: repoA, title: 'repo-a', sessionIds: ['fleet-herdr-p1', 'fleet-acp-c1', 'native-1'] },
      { id: 'ws-user-archived', path: userArchivedWs, title: 'user-archived-ws', sessionIds: ['native-archived-1'] },
      { id: 'ws-managed-empty', path: managedEmptyWs, title: 'managed-empty-ws', sessionIds: ['fleet-herdr-p1'] },
    ], { archivedIds: ['native-archived-1'] })
    const nativeEntity = host.makeSessionEntity('native-1', { cwd: repoA })
    await nativeEntity.append('turn/start', { turn: 0 })
    const nativeSeqBefore = nativeEntity.seq

    const bindingStore = createBindingStore({ bindingsPath })
    const releasedAgents = []
    const detachedMirrors = []

    // 1. Dry-run makes ZERO mutations
    const dry = await runV25HerdrPurge({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      prefsPath,
      journalPath,
      env: { DSH_HOME: dshHome },
      dryRun: true,
    })
    assert.equal(dry.ok, true)
    assert.equal(dry.dryRun, true)
    assert.deepEqual(dry.plan.targetSessionIds, ['fleet-herdr-p1', 'fleet-herdr-raw-orphan'])
    assert.equal(host.calls.archiveSession.length, 0)
    assert.equal(fs.existsSync(journalPath), false)

    // 2. Real run (with deleteEmptyWorkspaces: true to verify strict R2 guard on archived native workspace)
    const run1 = await runV25HerdrPurge({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      eventMirror: { detachSession: (sid) => detachedMirrors.push(sid) },
      releaseLiveAgent: (sid) => { releasedAgents.push(sid); return true },
      prefsPath,
      journalPath,
      env: { DSH_HOME: dshHome },
      deleteEmptyWorkspaces: true,
    })
    assert.equal(run1.ok, true)
    assert.equal(run1.state, 'done')
    assert.equal(run1.stats.archivedCount, 2)
    assert.ok(run1.stats.detachedCount >= 2)
    assert.equal(run1.stats.tombstonedCount, 1)
    assert.ok(run1.stats.prefsCleaned > 0)
    assert.equal(run1.stats.removedWorkspacesCount, 1)

    // .v24.bak backups exist
    assert.equal(fs.existsSync(`${bindingsPath}.v24.bak`), true)
    assert.equal(fs.existsSync(`${prefsPath}.v24.bak`), true)

    // Binding tombstone written & schemaVersion 2 backfilled + dsh-acp migrated to archive
    const herdrBinding = await bindingStore.get('fleet-herdr-p1')
    assert.equal(herdrBinding.hidden, true)
    assert.equal(herdrBinding.purgedBy, 'v25')
    assert.ok(Number.isFinite(herdrBinding.purgedAt))

    const acpBinding = await bindingStore.get('fleet-acp-c1')
    assert.equal(acpBinding.hidden, false)
    assert.equal(acpBinding.origin, 'user')
    assert.equal(acpBinding.pinned, true)

    const dshBinding = await bindingStore.get('fleet-acp-dsh-old')
    assert.equal(dshBinding.mode, 'archive')

    // Native session & ACP session untouched; user workspace with archived native session MUST still exist!
    assert.equal(nativeEntity.seq, nativeSeqBefore)
    assert.ok(host.workspacesById.has('ws-a'))
    assert.deepEqual(host.workspacesById.get('ws-a').sessionIds, ['fleet-acp-c1', 'native-1'])
    assert.ok(host.workspacesById.has('ws-user-archived'), 'workspace with only archived native session must NEVER be deleted')
    assert.equal(host.workspacesById.has('ws-managed-empty'), false, 'strictly empty managed workspace is deleted when enabled')

    // Prefs herdr keys cleaned while preserving ACP prefs
    const cleanedPrefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8'))
    assert.equal(Object.prototype.hasOwnProperty.call(cleanedPrefs, 'syncHerdr'), false)
    assert.equal(cleanedPrefs.engineFilter, 'all')
    assert.deepEqual(cleanedPrefs.hiddenSessions, ['fleet-acp-c1'])
    assert.equal(cleanedPrefs.sessionMeta['fleet-herdr-p1'], undefined)
    assert.deepEqual(cleanedPrefs.sessionMeta['fleet-acp-c1'], { pinned: true })

    // 3. Second run (both default and force:true) -> ALL change counts === 0 (idempotent!)
    const run2 = await runV25HerdrPurge({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      prefsPath,
      journalPath,
      env: { DSH_HOME: dshHome },
    })
    assert.equal(run2.ok, true)
    assert.equal(run2.alreadyDone, true)
    assert.equal(run2.stats.archivedCount, 0)
    assert.equal(run2.stats.detachedCount, 0)
    assert.equal(run2.stats.tombstonedCount, 0)
    assert.equal(run2.stats.prefsCleaned, 0)
    assert.equal(run2.stats.removedWorkspacesCount, 0)

    // Update raw workspace.json to match post-detach state and force re-run
    fs.writeFileSync(path.join(storagesDir, 'workspace.json'), JSON.stringify({
      tables: {
        workspaces: {
          'ws-a': { path: repoA, sessionIds: ['fleet-acp-c1', 'native-1'] },
          'ws-user-archived': { path: userArchivedWs, sessionIds: ['native-archived-1'] },
        },
      },
    }))
    const run2Forced = await runV25HerdrPurge({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      prefsPath,
      journalPath,
      env: { DSH_HOME: dshHome },
      force: true,
    })
    assert.equal(run2Forced.ok, true)
    assert.equal(run2Forced.stats.archivedCount, 0)
    assert.equal(run2Forced.stats.detachedCount, 0)
    assert.equal(run2Forced.stats.tombstonedCount, 0)
    assert.equal(run2Forced.stats.prefsCleaned, 0)
    assert.equal(run2Forced.stats.removedWorkspacesCount, 0)

    // 4. Rollback restores unarchived sessions, re-attaches them, and restores bindings
    const rb = await rollbackV25HerdrPurge({
      workspaceRegistry: host.workspaceRegistry,
      bindingStore,
      journalPath,
      prefsPath,
      env: { DSH_HOME: dshHome },
    })
    assert.equal(rb.ok, true)
    assert.equal(rb.state, 'rolled-back')
    assert.equal(rb.unarchivedCount, 2)
    assert.ok(rb.reattachedCount >= 1)
    assert.equal(rb.restoredBindingsCount, 1)
    assert.equal(host.archivedSet.has('fleet-herdr-p1'), false)
    assert.equal(host.workspacesById.get('ws-a').sessionIds.includes('fleet-herdr-p1'), true)
    const restoredBinding = await bindingStore.get('fleet-herdr-p1')
    assert.equal(restoredBinding.hidden, false)
    assert.equal(restoredBinding.purgedBy, null)
  })

  it('recovers cleanly from a crash injected at step k (step 4) and converges to identical done state', async (t) => {
    const root = makeTempDir('v25-purge-crash-')
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))

    const dshHome = path.join(root, 'dsh-test')
    const fleetDir = path.join(dshHome, 'fleet')
    const repoDir = path.join(root, 'repo-crash')
    fs.mkdirSync(fleetDir, { recursive: true })
    fs.mkdirSync(repoDir, { recursive: true })

    const bindingsPath = path.join(fleetDir, 'session-bindings.json')
    const prefsPath = path.join(fleetDir, 'workspace-sync.json')
    const journalPath = path.join(fleetDir, 'migrations', `${MIGRATION_ID}.json`)

    fs.writeFileSync(bindingsPath, JSON.stringify({
      bindings: {
        'fleet-herdr-crash-1': { sessionId: 'fleet-herdr-crash-1', runtime: 'herdr', paneId: 'w1:p9', workspaceId: 'ws-1', workspacePath: repoDir, hidden: false },
      },
    }))
    fs.writeFileSync(prefsPath, JSON.stringify({ syncHerdr: true, engineFilter: 'herdr' }))

    const host = makeFakeHost([
      { id: 'ws-1', path: repoDir, title: 'repo-crash', sessionIds: ['fleet-herdr-crash-1'] },
    ])
    const bindingStore = createBindingStore({ bindingsPath })

    // Crash at step 4 (after step 3 apply mutated host & bindings)
    await assert.rejects(() => runV25HerdrPurge({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      prefsPath,
      journalPath,
      env: { DSH_HOME: dshHome },
      onStep: (stepIndex) => {
        if (stepIndex === 4) throw new Error('SIMULATED_CRASH_STEP_4')
      },
    }), /SIMULATED_CRASH_STEP_4/)

    const midJournal = await readMigrationJournal(journalPath)
    assert.equal(midJournal.state, 'applying')

    // Restart & re-run migration -> completes cleanly to state: 'done'
    const recovered = await runV25HerdrPurge({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore: createBindingStore({ bindingsPath }),
      prefsPath,
      journalPath,
      env: { DSH_HOME: dshHome },
    })
    assert.equal(recovered.ok, true)
    assert.equal(recovered.state, 'done')
    assert.equal(recovered.stats.archivedCount, 0, 'already archived before crash')
    assert.equal(recovered.stats.tombstonedCount, 0, 'already tombstoned before crash')
    assert.ok(recovered.stats.prefsCleaned > 0, 'remaining prefs step completes after crash')

    const finalJournal = await readMigrationJournal(journalPath)
    assert.equal(finalJournal.state, 'done')
    assert.ok(finalJournal.previousBindings['fleet-herdr-crash-1'], 'rollback snapshot preserved across crash')
  })

  it('aborts fail-closed when bindingStore is corrupt or when plan contains non-herdr/acp violation', async (t) => {
    const root = makeTempDir('v25-purge-abort-')
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const repoDir = path.join(root, 'repo')
    fs.mkdirSync(repoDir, { recursive: true })
    const host = makeFakeHost([{ id: 'ws-1', path: repoDir, sessionIds: ['fleet-herdr-1'] }])

    // 1. Corrupt bindingStore -> aborted
    const corruptPath = path.join(root, 'corrupt-bindings.json')
    fs.writeFileSync(corruptPath, '{"bindings": {', 'utf8')
    const corruptRes = await runV25HerdrPurge({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore: createBindingStore({ bindingsPath: corruptPath }),
      journalPath: path.join(root, 'j1.json'),
    })
    assert.equal(corruptRes.ok, false)
    assert.equal(corruptRes.state, 'aborted')
    assert.equal(corruptRes.reason, 'binding-store-corrupt')
    assert.equal(host.calls.archiveSession.length, 0)

    // 2. Plan violation (a binding with runtime:'herdr' pointing to fleet-acp-* ID) -> aborted
    const badBindingsPath = path.join(root, 'bad-bindings.json')
    fs.writeFileSync(badBindingsPath, JSON.stringify({
      bindings: {
        'fleet-acp-poison': { sessionId: 'fleet-acp-poison', runtime: 'herdr', hidden: false },
      },
    }))
    const violationRes = await runV25HerdrPurge({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore: createBindingStore({ bindingsPath: badBindingsPath }),
      journalPath: path.join(root, 'j2.json'),
    })
    assert.equal(violationRes.ok, false)
    assert.equal(violationRes.state, 'aborted')
    assert.equal(violationRes.reason, 'plan-assertion-failed')
    assert.deepEqual(violationRes.violations, ['fleet-acp-poison'])
    assert.equal(host.calls.archiveSession.length, 0)
  })
})

describe('V25 Phase 1A Backend: Dual-Track Decoupling, Routes, Teams & dsh-acp Removal', () => {
  it('has ZERO bindingSessionId(\'herdr\') occurrences in lib/ and throws at runtime for non-acp', () => {
    let matches = ''
    try {
      matches = execFileSync('rg', ["bindingSessionId\\('herdr'", 'lib'], { cwd: REPO_ROOT, encoding: 'utf8' })
    } catch (error) {
      // rg exits 1 when 0 matches
      assert.equal(error.status, 1)
      matches = ''
    }
    assert.equal(matches.trim(), '')
    assert.throws(() => bindingSessionId('herdr', 'w1:p1'), /only supports runtime="acp"/)
    assert.equal(bindingSessionId('acp', 'acp:ok-1'), 'fleet-acp-ok-1')
  })

  it('100 active Herdr panes x 10 reconciles calls sessions.create and sessions.append 0 times', async (t) => {
    const root = makeTempDir('v25-zero-write-100-')
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const repoDir = path.join(root, 'repo')
    fs.mkdirSync(repoDir, { recursive: true })
    const host = makeFakeHost([{ id: 'ws-1', path: repoDir, sessionIds: [] }])
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })

    const hundredHerdrPanes = Array.from({ length: 100 }, (_, i) => ({
      id: `w1:p${i + 1}`,
      paneId: `w1:p${i + 1}`,
      cwd: repoDir,
      status: 'working',
      title: `Herdr Pane ${i + 1}`,
      agent: { kind: 'claude' },
      lastActivityAt: Date.now(),
    }))

    for (let round = 0; round < 10; round += 1) {
      const res = await reconcileHerdrToDshWorkspaces({
        panes: hundredHerdrPanes,
        acpSessions: [],
        workspaceRegistry: host.workspaceRegistry,
        sessions: host.sessions,
        bindingStore,
      })
      assert.equal(res.ok, true)
      assert.equal(res.syncedSessions, 0)
    }

    assert.equal(host.calls.createSession.length, 0)
    assert.equal(host.calls.appendEvent.length, 0)
    assert.equal((await bindingStore.list()).length, 0)
  })

  it('Teams ACP member (origin: "team") NEVER enters DSH sidebar; Teams Herdr member spawns via fleetService.spawn', async (t) => {
    const root = makeTempDir('v25-teams-origin-')
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const repoDir = path.join(root, 'repo')
    fs.mkdirSync(repoDir, { recursive: true })
    const host = makeFakeHost([{ id: 'ws-1', path: repoDir, sessionIds: [] }])
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })

    // 1. Direct createBridgedSession with origin: 'team' -> starts ACP but does NOT create DSH session or attach workspace
    const teamSpawn = await createBridgedSession({
      engine: 'acp',
      origin: 'team',
      workspacePath: repoDir,
      agentKind: 'codex',
      acp: { async start(opts) { return { id: 'acp-team-worker-1', cwd: opts.cwd, agentKind: 'codex', origin: opts.origin } } },
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
    })
    assert.equal(teamSpawn.ok, true)
    assert.equal(teamSpawn.binding.origin, 'team')
    assert.equal(host.calls.createSession.length, 0)
    assert.equal(host.calls.attachSession.length, 0)

    // 2. Subsequent reconcile with the team ACP session still keeps it OUT of DSH sidebar
    const rec = await reconcileHerdrToDshWorkspaces({
      acpSessions: [{ id: 'acp-team-worker-1', cwd: repoDir, origin: 'team', running: true, status: 'working' }],
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
    })
    assert.equal(rec.syncedSessions, 0)
    assert.equal(host.calls.createSession.length, 0)

    // 3. TeamOrchestrator routes herdr -> fleetService.spawn and acp -> workspaceSync.spawnSession({ engine: 'acp', origin: 'team' })
    const wsSpawnCalls = []
    const herdrSpawnCalls = []
    const orchestrator = new TeamOrchestrator({
      teamsPath: path.join(root, 'teams.json'),
      service: {
        state: () => ({ panes: [] }),
        async spawn(opts) { herdrSpawnCalls.push(opts); return { ok: true, pane: { id: 'w1:p-team' } } },
      },
      workspaceSync: {
        async spawnSession(opts) { wsSpawnCalls.push(opts); return { ok: true, paneId: 'acp:t1', sessionId: 'fleet-acp-t1' } },
      },
    })
    const created = await orchestrator.createTeam({
      name: 'V25 Split Team',
      cwd: repoDir,
      spawn: true,
      members: [
        { name: 'herdr-lead', role: 'lead', runtime: 'herdr', engineKind: 'claude', spawn: true },
        { name: 'acp-worker', role: 'worker', runtime: 'acp', engineKind: 'codex', spawn: true },
      ],
    })
    assert.equal(created.ok, true)
    assert.equal(herdrSpawnCalls.length, 1)
    assert.equal(wsSpawnCalls.length, 1)
    assert.equal(wsSpawnCalls[0].engine, 'acp')
    assert.equal(wsSpawnCalls[0].origin, 'team')
    orchestrator.dispose()
  })

  it('bridgePane, spawn, switch-engine return 409 herdr-zero-write for herdr, and migrations routes are registered', async (t) => {
    const root = makeTempDir('v25-routes-409-')
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const repoDir = path.join(root, 'repo')
    fs.mkdirSync(repoDir, { recursive: true })
    const host = makeFakeHost([{ id: 'ws-1', path: repoDir, sessionIds: [] }])

    const sync = attachDshWorkspaceSync(null, {
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingsPath: path.join(root, 'bindings.json'),
      prefsPath: path.join(root, 'prefs.json'),
      migrationJournalPath: path.join(root, 'migration.json'),
      fleetService: { state: () => ({ panes: [{ id: 'w1:p7', cwd: repoDir, agent: { kind: 'claude' } }] }) },
      autoStart: false,
    })
    t.after(() => sync.dispose())
    await sync.migrationReady

    assert.equal((await sync.bridgePane('w1:p7')).reason, 'herdr-zero-write')
    assert.equal((await switchBridgedSessionEngine({ engine: 'herdr', sessionId: 's1' })).reason, 'herdr-zero-write')

    const router = createApiRouter({
      routes: [
        ...registerWorkspaceSyncRoutes({ workspaceSync: sync, prefsPath: path.join(root, 'prefs.json') }),
        ...registerMigrationsRoutes({ workspaceSync: sync }),
      ],
    })

    const spawnRes = await invokeRoute(router, { method: 'POST', url: '/plugin/fleet/workspace-sync/spawn', body: { confirm: true, engine: 'herdr', workspacePath: repoDir } })
    assert.equal(spawnRes.status, 409)
    assert.equal(spawnRes.body.ok, false)
    assert.equal(spawnRes.body.reason, 'herdr-zero-write')

    const bridgeRes = await invokeRoute(router, { method: 'POST', url: '/plugin/fleet/workspace-sync/bridge-pane', body: { paneId: 'w1:p7' } })
    assert.equal(bridgeRes.status, 409)
    assert.equal(bridgeRes.body.ok, false)
    assert.equal(bridgeRes.body.reason, 'herdr-zero-write')

    const switchRes = await invokeRoute(router, { method: 'POST', url: '/plugin/fleet/workspace-sync/switch-engine', body: { confirm: true, engine: 'herdr', sessionId: 's1' } })
    assert.equal(switchRes.status, 409)
    assert.equal(switchRes.body.ok, false)
    assert.equal(switchRes.body.reason, 'herdr-zero-write')

    // GET /plugin/fleet/migrations & ?dryRun=1 & POST rollback
    const migStatus = await invokeRoute(router, { method: 'GET', url: '/plugin/fleet/migrations' })
    assert.equal(migStatus.status, 200)
    assert.equal(migStatus.body.ok, true)
    assert.equal(migStatus.body.migrations[MIGRATION_ID].state, 'done')

    const migDry = await invokeRoute(router, { method: 'GET', url: '/plugin/fleet/migrations?dryRun=1' })
    assert.equal(migDry.status, 200)
    assert.equal(migDry.body.dryRun, true)
    assert.equal(migDry.body.migrations[MIGRATION_ID].preview.dryRun, true)

    const rbRes = await invokeRoute(router, { method: 'POST', url: '/plugin/fleet/migrations/v25-herdr-purge/rollback', body: { confirm: true } })
    assert.equal(rbRes.status, 200)
    assert.equal(rbRes.body.ok, true)
    assert.equal(rbRes.body.state, 'rolled-back')

    // Verify migrations routes are registered in collectApiRoutes()
    const allRoutes = collectApiRoutes({ workspaceSync: sync })
    assert.ok(allRoutes.some((r) => r.method === 'GET' && r.path === '/plugin/fleet/migrations'))
    assert.ok(allRoutes.some((r) => r.method === 'POST' && r.path === '/plugin/fleet/migrations/v25-herdr-purge/rollback'))
  })

  it('removes dsh-acp from BUILTIN_PRESETS, removes fleet-herdr & acp-dsh providers, fail-closes FleetBridgedAgent, and exports importTranscriptFrames', async () => {
    assert.equal(BUILTIN_PRESETS.some((p) => p.id === 'dsh-acp' || p.kind === 'dsh'), false)
    assert.equal(FLEET_LLM_PROVIDERS.includes('fleet-herdr'), false)
    assert.equal(FLEET_LLM_PROVIDERS.includes('acp-dsh'), false)
    assert.equal(resolveFleetProviderRoute({ runtime: 'acp', agentKind: 'claude' }), 'acp-claude')
    assert.equal(resolveFleetProviderRoute({ runtime: 'acp', agentKind: 'custom' }), 'acp-custom')

    assert.throws(() => new FleetBridgedAgent({
      session: { id: 'fleet-herdr-bad' },
      binding: { sessionId: 'fleet-herdr-bad', runtime: 'herdr' },
    }), /only supports runtime="acp"/)

    assert.equal(typeof normalizeHerdrFrame, 'function')
    assert.equal(typeof importTranscriptFrames, 'function')
    const events = []
    const fakeSession = {
      id: 'fleet-acp-import-test',
      get seq() { return events.length },
      async append(type, data) { events.push({ seq: events.length, type, data }); return events.length - 1 },
      snapshotEvents() { return [...events] },
    }
    const res = await importTranscriptFrames({
      sessionId: fakeSession.id,
      session: fakeSession,
      binding: { sessionId: fakeSession.id, runtime: 'acp', paneId: 'acp:imp1' },
      frames: [
        { id: 'imp-1', kind: 'text', role: 'user', text: 'Hello import', at: 1000 },
        { id: 'imp-2', kind: 'final', text: 'Imported reply', at: 1100 },
      ],
      persistWatermark: false,
    })
    assert.equal(res.mirroredCount, 2)
    assert.equal(events.some((e) => e.type === 'user/message'), true)
    assert.equal(events.some((e) => e.type === 'assistant/message'), true)
  })
})
