import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  MAX_BLANK_CHECK_NATIVE_SESSIONS,
  allNativeSessionsAreBlankShells,
  bindingSessionId,
  cleanupStaleWorkspaces,
  createBindingStore,
  createBridgedSession,
  reconcileHerdrToDshWorkspaces,
} from '../lib/bridge/dsh-workspace-sync.js'
import {
  mergeAcpSessionsForWorkspaceSync,
  normalizeHerdrAgentKind,
} from '../lib/app/compose.js'
import { DEFAULT_SYNC_PREFS } from '../lib/fleet/workspace-sync-prefs.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PREFLIGHT_SCRIPT = path.join(REPO_ROOT, 'scripts', 'prod-preflight.mjs')

async function makeTempRoot(prefix = 'v17-ws-prod-') {
  const raw = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  return fs.realpathSync(raw)
}

function createStrictHost({ preseededWorkspaces = [], preseededSessions = [], archivedIds = [] } = {}) {
  const workspacesById = new Map()
  const workspacesByPath = new Map()
  const archivedSet = new Set(archivedIds.map(String))
  const sessionsMap = new Map()
  const archiveCalls = []
  const detachCalls = []
  const deleteCalls = []
  let seqCounter = 0

  const makeWorkspace = (record) => ({
    id: record.id,
    path: record.path,
    title: record.title ?? (path.basename(record.path) || record.path),
    sessionIds: [...(record.sessionIds ?? [])],
    async setTitle(nextTitle) { this.title = nextTitle },
    async attachSession(sessionId) {
      const sid = String(sessionId)
      if (!this.sessionIds.includes(sid)) this.sessionIds.push(sid)
    },
    async detachSession(sessionId) {
      const sid = String(sessionId)
      detachCalls.push({ workspaceId: this.id, sessionId: sid })
      this.sessionIds = this.sessionIds.filter((id) => id !== sid)
    },
  })

  for (const seed of preseededWorkspaces) {
    const ws = makeWorkspace(seed)
    workspacesById.set(ws.id, ws)
    workspacesByPath.set(ws.path, ws)
  }

  for (const s of preseededSessions) {
    const log = [...(s.events ?? [])]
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
    get archivedSessionIds() { return [...archivedSet] },
    list() { return [...workspacesById.values()] },
    async create(wsPath, title) {
      const existing = workspacesByPath.get(wsPath)
      if (existing) return existing
      const id = `ws-${++seqCounter}`
      const ws = makeWorkspace({ id, path: wsPath, title })
      workspacesById.set(id, ws)
      workspacesByPath.set(wsPath, ws)
      return ws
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
      archivedSet.delete(String(sessionId))
    },
  }

  const sessions = {
    getCalls: 0,
    async get(id) {
      this.getCalls += 1
      return sessionsMap.get(String(id)) ?? null
    },
    async create(id, options = {}) {
      const sid = String(id)
      const meta = options?.meta ?? {}
      const log = []
      const entity = {
        id: sid,
        header: { cwd: meta.cwd },
        meta,
        get seq() { return log.length },
        async append(type, data) { log.push({ type, data }) },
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
    archivedSet,
    archiveCalls,
    detachCalls,
    deleteCalls,
  }
}

function snapshotTreeWithSha256(rootDir) {
  const entries = []
  const visit = (current) => {
    const names = fs.readdirSync(current).sort()
    for (const name of names) {
      const fullPath = path.join(current, name)
      const rel = path.relative(rootDir, fullPath).split(path.sep).join('/')
      const stat = fs.lstatSync(fullPath)
      if (stat.isDirectory()) {
        entries.push({ path: rel, type: 'dir', sha256: null })
        visit(fullPath)
      } else {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex')
        entries.push({ path: rel, type: 'file', sha256: hash })
      }
    }
  }
  visit(rootDir)
  return entries
}

describe('V17 Pillar 2: ACP double-prefix ID fix & compose normalization', () => {
  it('strips leading acp: prefix in bindingSessionId so ACP IDs never double-prefix', () => {
    assert.equal(
      bindingSessionId('acp', 'acp:opencode-acp-123'),
      'fleet-acp-opencode-acp-123',
    )
    assert.equal(
      bindingSessionId('acp', 'acp:opencode-acp-b3e5a2'),
      'fleet-acp-opencode-acp-b3e5a2',
    )
    assert.equal(
      bindingSessionId('acp', 'ACP:gemini-acp-99'),
      'fleet-acp-gemini-acp-99',
    )
    assert.equal(
      bindingSessionId('acp', 'opencode-acp-123'),
      bindingSessionId('acp', 'acp:opencode-acp-123'),
    )
    // Long IDs (> 64 chars) with or without leading acp: must normalize to identical bounded IDs
    const longBody = 'opencode-acp-' + 'x'.repeat(80)
    const idWithPrefix = bindingSessionId('acp', `acp:${longBody}`)
    const idWithoutPrefix = bindingSessionId('acp', longBody)
    assert.equal(idWithPrefix, idWithoutPrefix)
    assert.ok(idWithPrefix.length <= 64)
    assert.equal(idWithPrefix.startsWith('fleet-acp-acp-'), false)
  })

  it('mergeAcpSessionsForWorkspaceSync tags active vs persisted-stopped and deduplicates across acp: prefix', () => {
    const active = [
      { id: 'acp:opencode-acp-1', cwd: '/repo', status: 'idle', title: 'OpenCode Live' },
    ]
    const persisted = [
      { id: 'opencode-acp-1', cwd: '/repo', status: 'done', updatedAt: 1000 },
      { id: 'acp:gemini-2', cwd: '/repo', status: 'done', updatedAt: 2000, createdAt: 1500 },
      { id: 'gemini-2', cwd: '/repo', status: 'working', updatedAt: 1800 },
      { id: 'codex-3', cwd: '/repo', status: 'working', createdAt: 500 },
    ]

    const merged = mergeAcpSessionsForWorkspaceSync(active, persisted)
    assert.equal(merged.length, 3)

    assert.equal(merged[0].id, 'acp:opencode-acp-1')
    assert.equal(merged[0].running, true)
    assert.equal(merged[0].status, 'idle')

    assert.equal(merged[1].id, 'acp:gemini-2')
    assert.equal(merged[1].running, false)
    assert.equal(merged[1].status, 'stopped')
    assert.equal(merged[1].lastActivityAt, 2000)

    assert.equal(merged[2].id, 'codex-3')
    assert.equal(merged[2].running, false)
    assert.equal(merged[2].status, 'stopped')
    assert.equal(merged[2].lastActivityAt, 500)
  })

  it('normalizeHerdrAgentKind allows claude/codex/agy and defaults to codex; createBridgedSession forwards agentKind', async (t) => {
    assert.equal(normalizeHerdrAgentKind('claude'), 'claude')
    assert.equal(normalizeHerdrAgentKind('CLAUDE'), 'claude')
    assert.equal(normalizeHerdrAgentKind('codex'), 'codex')
    assert.equal(normalizeHerdrAgentKind('agy'), 'agy')
    assert.equal(normalizeHerdrAgentKind('unknown'), 'codex')
    assert.equal(normalizeHerdrAgentKind(''), 'codex')
    assert.equal(normalizeHerdrAgentKind(null), 'codex')

    const root = await makeTempRoot('v17-herdr-kind-')
    const project = path.join(root, 'demo-repo')
    await fsp.mkdir(project, { recursive: true })
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const host = createStrictHost()
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    let receivedOpts = null
    const res = await createBridgedSession({
      engine: 'herdr',
      workspacePath: project,
      agentKind: 'agy',
      prompt: 'check repo',
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
    })

    assert.equal(res.ok, false)
    assert.equal(res.reason, 'herdr-zero-write')

    const acpRes = await createBridgedSession({
      engine: 'acp',
      workspacePath: project,
      agentKind: 'codex',
      prompt: 'check repo',
      acp: {
        async start(opts) {
          receivedOpts = opts
          return { ok: true, id: 'acp-codex-5', kind: 'codex', cwd: opts.cwd }
        },
      },
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
    })
    assert.equal(acpRes.ok, true)
    assert.equal(receivedOpts.kind, 'codex')
    assert.equal(acpRes.sessionId, bindingSessionId('acp', 'acp-codex-5'))
    assert.equal(acpRes.binding.agentKind, 'codex')
    assert.equal(acpRes.binding.running, true)
  })
})

describe('V17 Pillar 2: Stopped persisted ACP lifecycle & legacy ID cleanup', () => {
  it('keeps recent (<=24h) stopped persisted ACP visible with running:false/status:stopped and archives dormant (>24h) ones', async (t) => {
    const root = await makeTempRoot('v17-acp-lifecycle-')
    const project = path.join(root, 'acp-repo')
    await fsp.mkdir(project, { recursive: true })
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const nowMs = 1_760_000_000_000
    const hour = 60 * 60 * 1000
    const host = createStrictHost()
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })

    // Pre-seed a legacy double-prefix binding + a previously visible dormant session
    const dormantSid = bindingSessionId('acp', 'acp:opencode-old')
    const legacyDoublePrefixSid = 'fleet-acp-acp-opencode-recent'
    const ws = await host.workspaceRegistry.create(project, 'acp-repo')
    await ws.attachSession(dormantSid)
    await ws.attachSession(legacyDoublePrefixSid)
    await bindingStore.set({
      sessionId: dormantSid,
      runtime: 'acp',
      paneId: 'acp:opencode-old',
      workspaceId: ws.id,
      workspacePath: project,
      status: 'idle',
      running: true,
      hidden: false,
    })
    await bindingStore.set({
      sessionId: legacyDoublePrefixSid,
      runtime: 'acp',
      paneId: 'acp:opencode-recent',
      workspaceId: ws.id,
      workspacePath: project,
      status: 'idle',
      running: true,
      hidden: false,
    })

    const acpSessions = [
      {
        id: 'acp:opencode-live',
        cwd: project,
        title: 'OpenCode Live',
        agentKind: 'opencode',
        running: true,
        status: 'working',
        lastActivityAt: nowMs - 5 * 60 * 1000,
      },
      {
        id: 'acp:opencode-recent',
        cwd: project,
        title: 'OpenCode Stopped Recent',
        agentKind: 'opencode',
        running: false,
        status: 'stopped',
        updatedAt: nowMs - 3 * hour,
      },
      {
        id: 'acp:opencode-old',
        cwd: project,
        title: 'OpenCode Stopped Dormant',
        agentKind: 'opencode',
        running: false,
        // Even if persisted metadata had stale 'working' or active:true, running:false must respect hideDormantHours!
        status: 'working',
        active: true,
        updatedAt: nowMs - 30 * hour,
      },
    ]

    const res = await reconcileHerdrToDshWorkspaces({
      panes: [],
      acpSessions,
      prefs: { ...DEFAULT_SYNC_PREFS, syncMode: 'active-24h', hideDormantHours: 24 },
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      now: () => nowMs,
    })

    assert.equal(res.ok, true)
    assert.equal(res.syncedSessions, 3, 'V25 R1: ACP reconcile is additive-only; dormant >24h stopped ACP stays visible and is never archived')

    const liveSid = bindingSessionId('acp', 'acp:opencode-live')
    const recentSid = bindingSessionId('acp', 'acp:opencode-recent')
    assert.equal(liveSid, 'fleet-acp-opencode-live')
    assert.equal(recentSid, 'fleet-acp-opencode-recent')

    const liveBinding = await bindingStore.get(liveSid)
    assert.equal(liveBinding.running, true)
    assert.equal(liveBinding.status, 'working')
    assert.equal(liveBinding.hidden, false)
    assert.equal(liveBinding.lastActivityAt, nowMs - 5 * 60 * 1000)

    const recentBinding = await bindingStore.get(recentSid)
    assert.equal(recentBinding.running, false)
    assert.equal(recentBinding.status, 'stopped')
    assert.equal(recentBinding.hidden, false)
    assert.equal(recentBinding.lastActivityAt, nowMs - 3 * hour)

    const dormantBinding = await bindingStore.get(dormantSid)
    assert.equal(dormantBinding.hidden, false, 'V25 R1: dormant >24h stopped ACP must NOT be hidden')
    assert.equal(host.archivedSet.has(dormantSid), false, 'V25 R1: dormant >24h stopped ACP must NOT be archived')

    const legacyBinding = await bindingStore.get(legacyDoublePrefixSid)
    assert.equal(legacyBinding.hidden, false, 'V25 R1: reconcile is additive-only and does not auto-archive ACP bindings')
    assert.equal(host.archivedSet.has(legacyDoublePrefixSid), false)
  })
})

describe('V17 Pillar 2: O(1) large-workspace native protection (>8 sessions)', () => {
  it('short-circuits allNativeSessionsAreBlankShells in O(1) with 0 sessionQuery calls on blocked path with 20 native sessions', async (t) => {
    assert.equal(MAX_BLANK_CHECK_NATIVE_SESSIONS, 8)

    const root = await makeTempRoot('v17-o1-guard-')
    t.after(() => fsp.rm(root, { recursive: true, force: true }))

    const blockedHome = path.join(root, 'fake-home')
    await fsp.mkdir(blockedHome, { recursive: true })
    const twentyNativeIds = Array.from({ length: 20 }, (_, i) => `native-sess-${i + 1}`)
    let listEventsCalls = 0
    let readSessionCalls = 0
    const sessionQuery = {
      async listEvents() {
        listEventsCalls += 1
        return []
      },
      async readSession() {
        readSessionCalls += 1
        return { events: [] }
      },
    }

    const host = createStrictHost({
      preseededWorkspaces: [
        { id: 'ws-home-20', path: blockedHome, title: 'test', sessionIds: twentyNativeIds },
      ],
    })

    // Direct unit check
    const directBlank = await allNativeSessionsAreBlankShells(twentyNativeIds, host.sessions, sessionQuery)
    assert.equal(directBlank, false)
    assert.equal(listEventsCalls, 0, 'allNativeSessionsAreBlankShells must NOT call sessionQuery.listEvents when length > 8')
    assert.equal(readSessionCalls, 0)
    assert.equal(host.sessions.getCalls, 0, 'allNativeSessionsAreBlankShells must NOT call sessions.get when length > 8')

    // End-to-end cleanupStaleWorkspaces check on blocked home dir
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    const cleanup = await cleanupStaleWorkspaces({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      sessionQuery,
      bindingStore,
      prefs: DEFAULT_SYNC_PREFS,
      home: blockedHome,
      env: { DSH_HOME: path.join(root, 'dsh-env') },
    })

    assert.equal(cleanup.ok, true)
    assert.equal(cleanup.removedCount, 0)
    assert.equal(listEventsCalls, 0, 'cleanupStaleWorkspaces must trigger O(1) short-circuit with 0 sessionQuery.listEvents calls')
    assert.equal(host.sessions.getCalls, 0)
    assert.equal(host.deleteCalls.length, 0)
    assert.ok(host.workspacesById.has('ws-home-20'), 'blocked workspace with 20 native sessions must NOT be deleted')
  })

  it('still inspects <=8 sessions on a blocked path, and short-circuits at 9 sessions', async () => {
    let calls = 0
    const blankQuery = {
      async listEvents() {
        calls += 1
        return [{ type: 'permission/preset', seq: 0 }]
      },
    }
    const eightIds = Array.from({ length: 8 }, (_, i) => `s-${i}`)
    const nineIds = Array.from({ length: 9 }, (_, i) => `s-${i}`)

    assert.equal(await allNativeSessionsAreBlankShells(eightIds, null, blankQuery), true)
    assert.equal(calls, 8)

    calls = 0
    assert.equal(await allNativeSessionsAreBlankShells(nineIds, null, blankQuery), false)
    assert.equal(calls, 0)
  })
})

describe('V17 Pillar 2: Read-only scripts/prod-preflight.mjs simulation & immutability', () => {
  it('verifies prod-like 3081 fixture passes with 0 native deletions and 100% identical SHA-256 across all files', async (t) => {
    const tmpDshHome = await makeTempRoot('v17-preflight-fixture-')
    t.after(() => fsp.rm(tmpDshHome, { recursive: true, force: true }))

    const storagesDir = path.join(tmpDshHome, 'storages')
    const fleetDir = path.join(tmpDshHome, 'fleet')
    await fsp.mkdir(storagesDir, { recursive: true })
    await fsp.mkdir(fleetDir, { recursive: true })

    const currentHome = os.homedir()
    const yeismeSessions = Array.from({ length: 50 }, (_, i) => `yeisme-native-${i + 1}`)
    const yunwanSessions = Array.from({ length: 100 }, (_, i) => `yunwan-native-${i + 1}`)
    const feishuSessions = Array.from({ length: 10 }, (_, i) => `feishu-native-${i + 1}`)

    await fsp.writeFile(
      path.join(storagesDir, 'workspace.json'),
      JSON.stringify({
        unit: 'workspace',
        global: {
          initialized: true,
          workspaceIds: ['ws-yeisme', 'ws-yunwan', 'ws-feishu', 'ws-junk'],
          archivedSessionIds: [],
          pinnedSessionIds: [],
        },
        tables: {
          workspaces: {
            'ws-yeisme': {
              path: currentHome,
              title: 'yeisme',
              sessionIds: yeismeSessions,
              createdAt: 1_750_000_000_000,
              updatedAt: 1_760_000_000_000,
            },
            'ws-yunwan': {
              path: path.join(currentHome, 'yunwan'),
              title: 'yunwan',
              sessionIds: yunwanSessions,
              createdAt: 1_750_000_000_000,
              updatedAt: 1_760_000_000_000,
            },
            'ws-feishu': {
              path: path.join(currentHome, 'workspace', 'feishu-dsh'),
              title: 'feishu',
              sessionIds: feishuSessions,
              createdAt: 1_750_000_000_000,
              updatedAt: 1_760_000_000_000,
            },
            'ws-junk': {
              path: '/tmp/junk',
              title: 'junk',
              sessionIds: [],
              createdAt: 1_750_000_000_000,
              updatedAt: 1_760_000_000_000,
            },
          },
        },
      }, null, 2) + '\n',
      'utf8',
    )

    await fsp.writeFile(
      path.join(fleetDir, 'workspace-sync.json'),
      JSON.stringify(DEFAULT_SYNC_PREFS, null, 2) + '\n',
      'utf8',
    )

    await fsp.writeFile(
      path.join(fleetDir, 'session-bindings.json'),
      JSON.stringify({
        bindings: {},
        managedWorkspaceIds: ['ws-junk'],
        managedWorkspacePaths: ['/tmp/junk'],
      }, null, 2) + '\n',
      'utf8',
    )

    const beforeSnapshot = snapshotTreeWithSha256(tmpDshHome)

    const stdout = execFileSync(
      process.execPath,
      [PREFLIGHT_SCRIPT, `--dsh-home=${tmpDshHome}`, '--no-herdr', '--json'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        shell: false,
      },
    )

    const afterSnapshot = snapshotTreeWithSha256(tmpDshHome)
    assert.deepEqual(
      afterSnapshot,
      beforeSnapshot,
      'prod-preflight.mjs MUST NOT create, delete, or modify ANY file in --dsh-home (SHA-256 mismatch)',
    )

    const report = JSON.parse(stdout)
    assert.equal(report.readOnly, true)
    assert.equal(report.verdict, 'PASS')
    assert.equal(report.ok, true)
    assert.equal(report.sessionQueryCalls, 0, 'O(1) guard must prevent any sessionQuery reads for 50/100/10 native workspaces')
    assert.equal(report.summary.protectedNativeWorkspaces, 3)
    assert.equal(report.summary.removedRealNativeWorkspaces, 0)
    assert.equal(report.summary.removedWorkspaces, 1)

    const protectedById = new Map(report.protectedNativeWorkspaces.map((w) => [w.id, w]))
    assert.ok(protectedById.has('ws-yeisme'))
    assert.equal(protectedById.get('ws-yeisme').nativeSessionCount, 50)
    assert.match(protectedById.get('ws-yeisme').protectedReason, />8 native O\(1\) short-circuit/)
    assert.ok(protectedById.has('ws-yunwan'))
    assert.equal(protectedById.get('ws-yunwan').nativeSessionCount, 100)
    assert.ok(protectedById.has('ws-feishu'))
    assert.equal(protectedById.get('ws-feishu').nativeSessionCount, 10)

    assert.equal(report.removedWorkspaces.length, 1)
    assert.equal(report.removedWorkspaces[0].id, 'ws-junk')
    assert.equal(report.removedWorkspaces[0].path, '/tmp/junk')
  })
})
