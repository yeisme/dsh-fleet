import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import {
  attachDshWorkspaceSync,
  bindingSessionId,
  cleanupStaleWorkspaces,
  createBindingStore,
  rebuildBindingsFromSessions,
  reconcileHerdrToDshWorkspaces,
} from '../lib/bridge/dsh-workspace-sync.js'
import { SessionEventMirror } from '../lib/bridge/session-event-mirror.js'
import {
  buildCapabilityCacheKey,
  getCachedCapabilities,
  invalidateCachedCapabilities,
  loadCapabilityCache,
  setCachedCapabilities,
} from '../lib/fleet/acp-capabilities.js'
import { AcpProvider } from '../lib/fleet/providers/acp.js'
import { registerRoutes as registerDiagnosticsRoutes } from '../lib/api/routes/diagnostics.js'
import { createApiRouter } from '../lib/api/router.js'
import { createCompliantAcpMockSpec } from './helpers/compliant-acp-mock.mjs'

const tempDirs = []
const activeProviders = []

function makeTempDir(prefix = 'dsh-v25-p0-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createFakeHost(projectDir) {
  const workspaces = new Map()
  const sessions = new Map()
  const archived = new Set()
  const calls = {
    archiveSession: [],
    detachSession: [],
    deleteWorkspace: [],
    createSession: [],
  }

  const ensureWorkspaceObj = (id, wsPath, title = '') => {
    const existing = workspaces.get(id)
    if (existing) return existing
    const sessionIds = []
    const ws = {
      id,
      path: wsPath,
      title: title || path.basename(wsPath),
      get sessionIds() { return [...sessionIds] },
      async attachSession(sid) {
        if (!sessionIds.includes(sid)) sessionIds.push(sid)
      },
      async detachSession(sid) {
        calls.detachSession.push({ wsId: id, sessionId: sid })
        const idx = sessionIds.indexOf(sid)
        if (idx >= 0) sessionIds.splice(idx, 1)
      },
      async setTitle(nextTitle) {
        ws.title = nextTitle
      },
    }
    workspaces.set(id, ws)
    return ws
  }

  const workspaceRegistry = {
    async list() { return [...workspaces.values()] },
    async create(wsPath, title) {
      for (const ws of workspaces.values()) {
        if (ws.path === wsPath) return ws
      }
      const id = `ws-${workspaces.size + 1}`
      return ensureWorkspaceObj(id, wsPath, title)
    },
    async archiveSession(sid) {
      calls.archiveSession.push(String(sid))
      archived.add(String(sid))
    },
    async unarchiveSession(sid) {
      archived.delete(String(sid))
    },
    isArchived(sid) {
      return archived.has(String(sid))
    },
    async delete(wsId) {
      calls.deleteWorkspace.push(String(wsId))
      return workspaces.delete(String(wsId))
    },
  }

  const makeSessionEntity = (id, meta = {}) => {
    const events = []
    const entity = {
      id,
      meta: { ...meta },
      get seq() { return events.length },
      snapshotEvents() { return [...events] },
      async append(type, payload) {
        const ev = { seq: events.length + 1, type, payload }
        events.push(ev)
        return ev
      },
    }
    sessions.set(id, entity)
    return entity
  }

  const sessionService = {
    async get(id) { return sessions.get(String(id)) ?? null },
    async create(id, opts = {}) {
      calls.createSession.push(String(id))
      return makeSessionEntity(String(id), opts?.meta ?? {})
    },
    list() { return [...sessions.values()] },
  }

  if (projectDir) {
    ensureWorkspaceObj('ws-project', projectDir, path.basename(projectDir))
  }

  return { workspaceRegistry, sessions: sessionService, archived, calls, ensureWorkspaceObj, makeSessionEntity }
}

afterEach(async () => {
  for (const provider of activeProviders.splice(0)) {
    try { await provider.stop() } catch { /* ignore */ }
  }
  for (const dir of tempDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('V25 Phase 0: Safety Net & Characterization', () => {
  it('1. Fail-closed on truncated/invalid session-bindings.json: 0 archiveSession/detach/delete calls and creates .corrupt backup', async () => {
    const root = makeTempDir()
    const projectDir = path.join(root, 'repo-alpha')
    fs.mkdirSync(projectDir, { recursive: true })
    const bindingsPath = path.join(root, 'session-bindings.json')
    fs.writeFileSync(bindingsPath, '{"bindings":{"fleet-acp-1":{"sessionId":"fleet-acp-1"', 'utf8')

    const host = createFakeHost(projectDir)
    const ws = (await host.workspaceRegistry.list())[0]
    host.makeSessionEntity('fleet-acp-1', { cwd: projectDir, fleetBridge: true, engine: 'acp', paneId: 'acp:1' })
    host.makeSessionEntity('fleet-herdr-1', { cwd: projectDir, fleetBridge: true, engine: 'herdr', paneId: '%1' })
    await ws.attachSession('fleet-acp-1')
    await ws.attachSession('fleet-herdr-1')

    const bindingStore = createBindingStore({ bindingsPath })
    const reconcileRes = await reconcileHerdrToDshWorkspaces({
      panes: [],
      acpSessions: [],
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      home: root,
    })

    assert.equal(reconcileRes.ok, false)
    assert.equal(reconcileRes.reason, 'binding-store-corrupt')
    assert.equal(bindingStore.isCorrupt(), true)
    const backupPath = bindingStore.getCorruptBackupPath()
    assert.ok(backupPath && backupPath.includes('.corrupt.'), 'expected .corrupt backup path')
    assert.equal(fs.existsSync(backupPath), true)
    assert.equal(
      fs.readFileSync(backupPath, 'utf8'),
      '{"bindings":{"fleet-acp-1":{"sessionId":"fleet-acp-1"',
    )

    const cleanupRes = await cleanupStaleWorkspaces({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      home: root,
    })
    assert.equal(cleanupRes.ok, false)
    assert.equal(cleanupRes.reason, 'binding-store-corrupt')

    assert.equal(host.calls.archiveSession.length, 0)
    assert.equal(host.calls.detachSession.length, 0)
    assert.equal(host.calls.deleteWorkspace.length, 0)

    // Verify self-healing helper reconstructs ACP bindings from host session meta
    const rebuilt = rebuildBindingsFromSessions(host.sessions.list())
    assert.equal(rebuilt.length, 1)
    assert.equal(rebuilt[0].sessionId, 'fleet-acp-1')
    assert.equal(rebuilt[0].runtime, 'acp')
    assert.equal(rebuilt[0].paneId, 'acp:1')
    assert.equal(rebuilt[0].workspacePath, projectDir)
    assert.equal(rebuilt[0].rebuiltFromSessionMeta, true)
  })

  it('2. Static T10 check: zero hardcoded homedir(), ".dsh" in lib/ outside lib/core/fleet-paths.js', () => {
    const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
    const libDir = path.join(repoRoot, 'lib')
    const offenders = []
    const pattern = /homedir\(\)\s*,\s*['"]\.dsh['"]/

    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full)
          continue
        }
        if (!entry.name.endsWith('.js') && !entry.name.endsWith('.mjs')) continue
        const rel = path.relative(repoRoot, full)
        if (rel === 'lib/core/fleet-paths.js') continue
        const content = fs.readFileSync(full, 'utf8')
        if (pattern.test(content)) {
          offenders.push(rel)
        }
      }
    }
    walk(libDir)
    assert.deepEqual(offenders, [], `Found hardcoded homedir(), '.dsh' in: ${offenders.join(', ')}`)
  })

  it('3. herdrBridge: false -> 10 consecutive reconciles create 0 new fleet-herdr-* bindings and perform 0 cleanup', async () => {
    const root = makeTempDir()
    const projectDir = path.join(root, 'repo-beta')
    fs.mkdirSync(projectDir, { recursive: true })
    const bindingsPath = path.join(root, 'session-bindings.json')
    const host = createFakeHost(projectDir)

    const sync = attachDshWorkspaceSync(null, {
      herdrBridge: false,
      autoStart: false,
      bindingsPath,
      home: root,
      panes: () => [
        { id: '%11', paneId: '%11', cwd: projectDir, status: 'working', title: 'Herdr Pane 11' },
        { id: '%12', paneId: '%12', cwd: projectDir, status: 'idle', title: 'Herdr Pane 12' },
      ],
      acpSessions: () => [],
    })
    // Attach host manually via reconcileHerdrToDshWorkspaces AND via sync controller
    sync.dispose()

    const bindingStore = createBindingStore({ bindingsPath })
    for (let i = 0; i < 10; i += 1) {
      const res = await reconcileHerdrToDshWorkspaces({
        herdrBridge: false,
        panes: [
          { id: `%${i + 1}`, paneId: `%${i + 1}`, cwd: projectDir, status: 'working', title: `Pane ${i + 1}` },
        ],
        acpSessions: [],
        workspaceRegistry: host.workspaceRegistry,
        sessions: host.sessions,
        bindingStore,
        home: root,
      })
      assert.equal(res.ok, true)
      assert.equal(res.syncedSessions, 0)
    }

    const allBindings = await bindingStore.list()
    const herdrBindings = allBindings.filter((b) => String(b.sessionId).startsWith('fleet-herdr-'))
    assert.equal(herdrBindings.length, 0)
    assert.equal(host.calls.archiveSession.length, 0)
    assert.equal(host.calls.deleteWorkspace.length, 0)
  })

  it('4. V24 ACP characterization: native + fleet-acp-* + fleet-herdr-* fixture preserves ACP bindings, mirroring, and bindingSessionId invariants', async () => {
    const root = makeTempDir()
    const projectDir = path.join(root, 'repo-char')
    fs.mkdirSync(projectDir, { recursive: true })
    const bindingsPath = path.join(root, 'session-bindings.json')
    const host = createFakeHost(projectDir)
    const ws = (await host.workspaceRegistry.list())[0]

    // Pre-existing native DSH session must remain untouched
    const nativeSession = host.makeSessionEntity('native-sess-1', { cwd: projectDir })
    await nativeSession.append('turn/start', { turn: 0 })
    await ws.attachSession('native-sess-1')
    const nativeSeqBefore = nativeSession.seq

    // Deterministic bindingSessionId('acp', ...) invariants
    assert.equal(bindingSessionId('acp', 'acp:claude-42'), 'fleet-acp-claude-42')
    assert.equal(bindingSessionId('acp', 'claude-42'), 'fleet-acp-claude-42')
    assert.equal(bindingSessionId('acp', 'ACP:claude-42'), 'fleet-acp-claude-42')
    assert.ok(bindingSessionId('acp', 'a'.repeat(120)).length <= 64)

    const bindingStore = createBindingStore({ bindingsPath })
    const eventMirror = new SessionEventMirror({ bindingStore })
    const res = await reconcileHerdrToDshWorkspaces({
      panes: [
        { id: '%21', paneId: '%21', cwd: projectDir, status: 'working', title: 'Herdr Worker' },
      ],
      acpSessions: [
        {
          id: 'acp:claude-42',
          sessionId: 'acp:claude-42',
          cwd: projectDir,
          status: 'idle',
          running: true,
          agentKind: 'claude',
          title: 'Claude Refactor',
        },
      ],
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      eventMirror,
      home: root,
    })

    assert.equal(res.ok, true)
    // V25 dual-track: only the ACP session is synced; Herdr pane is never written to DSH
    assert.equal(res.syncedSessions, 1)
    assert.equal(nativeSession.seq, nativeSeqBefore)

    const acpBinding = await bindingStore.get('fleet-acp-claude-42')
    assert.ok(acpBinding)
    assert.equal(acpBinding.runtime, 'acp')
    assert.equal(acpBinding.agentKind, 'claude')
    assert.equal(acpBinding.workspacePath, fs.realpathSync(projectDir))
    assert.equal(acpBinding.hidden, false)

    // Verify ACP event mirroring appends user + assistant events cleanly and updates mirrorWatermark
    const acpEntity = await host.sessions.get('fleet-acp-claude-42')
    assert.ok(acpEntity)
    await eventMirror.ensureSessionMirrored({
      session: acpEntity,
      binding: acpBinding,
      title: 'Claude Refactor',
    })
    await eventMirror.syncAcpHistory('fleet-acp-claude-42', {
      session: acpEntity,
      binding: acpBinding,
      frames: [
        { id: 'acp-f:1', kind: 'user', text: 'Check auth module', at: 1_700_000_000_001 },
        { id: 'acp-f:2', kind: 'assistant', text: 'Auth module looks clean.', at: 1_700_000_000_002 },
      ],
    })
    const mirroredTypes = acpEntity.snapshotEvents().map((e) => e.type)
    assert.ok(mirroredTypes.includes('user/message'))
    assert.ok(mirroredTypes.includes('assistant/message'))
    const watermark = eventMirror.getWatermark('fleet-acp-claude-42')
    assert.equal(watermark?.lastFrameId, 'acp-f:2')
    eventMirror.dispose()
  })

  it('5. ACP capability cache roundtrip, mtime invalidation, and TTL expiration', () => {
    const root = makeTempDir()
    const fakeBin = path.join(root, 'fake-acp-bin')
    fs.writeFileSync(fakeBin, '#!/bin/sh\n', 'utf8')
    const filePath = path.join(root, 'acp-capabilities.json')

    let clock = 1_700_000_000_000
    const now = () => clock
    const key1 = buildCapabilityCacheKey({ binPath: fakeBin, argv: ['--acp'] })
    assert.ok(key1.includes('|["--acp"]'))

    const saved = setCachedCapabilities(
      { binPath: fakeBin, argv: ['--acp'] },
      { loadSession: true, sessionCapabilities: { list: {}, resume: {} } },
      { filePath, now, agentInfo: { name: 'claude-acp', version: '1.0.0' } },
    )
    assert.equal(saved.capabilities.loadSession, true)

    const hit = getCachedCapabilities({ binPath: fakeBin, argv: ['--acp'] }, { filePath, now })
    assert.ok(hit)
    assert.equal(hit.capabilities.loadSession, true)
    assert.equal(hit.agentInfo.name, 'claude-acp')

    // Touch binary mtime -> cache key changes -> miss!
    const nextSec = Math.floor(Date.now() / 1000) + 120
    fs.utimesSync(fakeBin, nextSec, nextSec)
    const key2 = buildCapabilityCacheKey({ binPath: fakeBin, argv: ['--acp'] })
    assert.notEqual(key2, key1)
    assert.equal(getCachedCapabilities({ binPath: fakeBin, argv: ['--acp'] }, { filePath, now }), null)

    // TTL expiration (24h + 1ms)
    clock += 24 * 60 * 60 * 1000 + 1
    assert.equal(getCachedCapabilities(key1, { filePath, now }), null)

    // Explicit invalidation
    assert.equal(invalidateCachedCapabilities(key1, { filePath }), true)
    assert.deepEqual(loadCapabilityCache({ filePath }).entries, {})
  })

  it('6. Diagnostics exposes resources counters (viewports, tails, ptys, watchers, sseClients)', async () => {
    const router = createApiRouter({
      routes: registerDiagnosticsRoutes({
        ptyBridge: {
          list: () => [
            { id: 'pty-1', exited: false },
            { id: 'pty-2', exited: true },
            { id: 'pty-3', exited: false },
          ],
        },
        streamHub: { size: 3 },
      }),
    })
    let payload = null
    const res = {
      statusCode: 200,
      headers: {},
      writeHead(code, hdrs = {}) {
        this.statusCode = code
        Object.assign(this.headers, hdrs)
      },
      setHeader(k, v) { this.headers[k] = v },
      end(body) { payload = JSON.parse(String(body)) },
    }
    await router.dispatch({ method: 'GET', url: '/plugin/fleet/diagnostics', headers: {} }, res)
    assert.equal(payload.ok, true)
    assert.deepEqual(payload.resources, {
      viewports: 0,
      tails: 0,
      ptys: 2,
      watchers: 0,
      sseClients: 3,
    })
  })

  it('7. Compliant ACP mock emits session/update replay BEFORE responding to session/load and supports session/list + session/resume', async () => {
    const spec = createCompliantAcpMockSpec({
      loadSession: true,
      supportsList: true,
      supportsResume: true,
      pageSize: 1,
    })

    // Part A: Raw wire-order assertion — session/update notifications MUST arrive before session/load response
    const child = spawn(spec.command, spec.args, {
      env: { ...process.env, ...spec.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    })
    const received = []
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
    const waitForId = (targetId) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for rpc id ${targetId}`)), 5000)
      const onLine = (line) => {
        const msg = JSON.parse(line)
        received.push(msg)
        if (msg.id === targetId) {
          clearTimeout(timer)
          rl.off('line', onLine)
          resolve(msg)
        }
      }
      rl.on('line', onLine)
    })

    try {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n')
      const initRes = await waitForId(1)
      assert.equal(initRes.result.agentCapabilities.loadSession, true)
      assert.ok(initRes.result.agentCapabilities.sessionCapabilities.list)
      assert.ok(initRes.result.agentCapabilities.sessionCapabilities.resume)

      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/list', params: { cwd: '/tmp/project-alpha' } }) + '\n')
      const listRes = await waitForId(2)
      assert.equal(listRes.result.sessions.length, 1)
      assert.equal(listRes.result.nextCursor, '1')

      received.length = 0
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'session/load', params: { sessionId: 'remote-sess-1', cwd: '/tmp/project-alpha', mcpServers: [] } }) + '\n')
      const loadRes = await waitForId(3)
      assert.equal(loadRes.result.sessionId, 'remote-sess-1')

      const loadIndex = received.findIndex((m) => m.id === 3)
      const replayNotifications = received.slice(0, loadIndex).filter((m) => m.method === 'session/update')
      assert.equal(replayNotifications.length, 3, 'session/load must emit all replay session/update notifications before responding')
    } finally {
      rl.close()
      child.kill('SIGTERM')
    }

    // Part B: Verify AcpProvider connects via session/resume and supports session/list
    const historyDir = makeTempDir('dsh-acp-hist-')
    const provider = new AcpProvider({ historyDir })
    activeProviders.push(provider)
    const statusEvents = []
    provider.onStreamEvent((ev) => {
      if (ev?.type === 'status') statusEvents.push(ev.data)
    })
    const pane = await provider.connectSession({
      id: 'mock-resume-1',
      command: spec.command,
      args: spec.args,
      env: spec.env,
      cwd: historyDir,
      resumeSessionId: 'remote-sess-1',
    })
    assert.equal(pane.id, 'acp:mock-resume-1')
    assert.equal(statusEvents.some((s) => s?.resumedVia === 'session/resume'), true)

    const remoteList = await provider.listRemoteSessions({ sessionId: pane.id, cwd: historyDir })
    assert.equal(remoteList.ok, true)
    assert.equal(remoteList.supported, true)
    assert.equal(remoteList.sessions.length, 1)
    assert.equal(remoteList.nextCursor, '1')
  })

  it('T5 (Phase 2): session/load reconnect with replayMode:"suppress" must not duplicate historical frames in JSONL or live stream', async () => {
    const root = makeTempDir('dsh-v25-t5-')
    const historyDir = path.join(root, 'acp-sessions')
    fs.mkdirSync(historyDir, { recursive: true })
    const spec = createCompliantAcpMockSpec({
      loadSession: true,
      supportsList: true,
      supportsResume: false,
    })

    const provider = new AcpProvider({ historyDir })
    activeProviders.push(provider)

    const liveDeltas = []
    provider.onStreamEvent((ev) => {
      if (ev?.type === 'text-delta' || ev?.type === 'reasoning-delta' || ev?.type === 'user-message') {
        liveDeltas.push(ev)
      }
    })

    // Initial connect via session/load with replayMode: 'capture'
    const pane1 = await provider.connectSession({
      id: 't5-load-1',
      command: spec.command,
      args: spec.args,
      env: spec.env,
      cwd: root,
      resumeSessionId: 'remote-sess-1',
      replayMode: 'capture',
    })
    assert.equal(pane1.resumedVia, 'session/load')
    assert.equal(liveDeltas.length, 0, 'capture mode must not emit live text-delta/user-message during replay')

    const jsonlFiles = fs.readdirSync(historyDir).filter((f) => f.endsWith('.jsonl'))
    assert.equal(jsonlFiles.length, 1)
    const jsonlPath = path.join(historyDir, jsonlFiles[0])
    const linesAfterInitial = fs.readFileSync(jsonlPath, 'utf8').trim().split('\n').filter(Boolean)
    assert.equal(linesAfterInitial.length, 3, 'initial capture must persist 3 replayed frames once')

    // Disconnect and reconnect with replayMode: 'suppress'
    await provider.disconnectSession(pane1.id)
    liveDeltas.length = 0

    const pane2 = await provider.connectSession({
      id: 't5-load-1',
      command: spec.command,
      args: spec.args,
      env: spec.env,
      cwd: root,
      resumeSessionId: 'remote-sess-1',
      replayMode: 'suppress',
    })
    assert.equal(pane2.resumedVia, 'session/load')
    assert.equal(liveDeltas.length, 0, 'suppress mode must emit 0 live stream events during replay')

    const linesAfterReconnect = fs.readFileSync(jsonlPath, 'utf8').trim().split('\n').filter(Boolean)
    assert.equal(linesAfterReconnect.length, linesAfterInitial.length, 'reconnect with replayMode:"suppress" must add 0 JSONL lines')
  })
})
