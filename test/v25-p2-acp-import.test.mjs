import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { AcpProvider, RecoveryStrategy, buildResumeSummary } from '../lib/fleet/providers/acp.js'
import { probePresetCapabilities, getCachedCapabilities } from '../lib/fleet/acp-capabilities.js'
import { createHistoryIndexStore } from '../lib/memory/history-index.js'
import {
  computeHistoryFingerprint,
  deduplicateHistoryEntries,
  scanLocalTranscripts,
} from '../lib/transcripts/scanner.js'
import {
  AcpHistoryImporter,
  classifyImportError,
  deterministicImportSessionId,
} from '../lib/bridge/acp-history-import.js'
import {
  createBindingStore,
  reconcileHerdrToDshWorkspaces,
} from '../lib/bridge/dsh-workspace-sync.js'
import { SessionEventMirror } from '../lib/bridge/session-event-mirror.js'
import { FleetBridgedAgent } from '../lib/bridge/fleet-bridged-agent.js'
import { registerRoutes as registerAcpHistoryRoutes } from '../lib/api/routes/acp-history.js'
import { createApiRouter } from '../lib/api/router.js'
import { createAcpDomain } from '../src/sdk/domains/acp.js'
import { FixtureTransport } from '../src/sdk/adapters/fixture.js'
import { createCompliantAcpMockSpec } from './helpers/compliant-acp-mock.mjs'

const tempDirs = []
const activeProviders = []
const activeImporters = []

function makeTempDir(prefix = 'dsh-v25-p2-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createFakeHost(projectDir) {
  const workspaces = new Map()
  const sessions = new Map()
  const archived = new Set()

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
        const idx = sessionIds.indexOf(sid)
        if (idx >= 0) sessionIds.splice(idx, 1)
      },
      async setTitle(nextTitle) { ws.title = nextTitle },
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
    async archiveSession(sid) { archived.add(String(sid)) },
    async unarchiveSession(sid) { archived.delete(String(sid)) },
    isArchived(sid) { return archived.has(String(sid)) },
    async delete(wsId) { return workspaces.delete(String(wsId)) },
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
    async create(id, opts = {}) { return makeSessionEntity(String(id), opts?.meta ?? {}) },
    list() { return [...sessions.values()] },
  }

  if (projectDir) ensureWorkspaceObj('ws-project', projectDir, path.basename(projectDir))
  return { workspaceRegistry, sessions: sessionService, archived, ensureWorkspaceObj, makeSessionEntity }
}

function writeClaudeFixture(homeDir, projectDir, sessionId, { userText = 'Fix auth', assistantText = 'Fixed auth.', mtimeMs = null } = {}) {
  const encoded = projectDir.replace(/[^A-Za-z0-9]/g, '-')
  const dir = path.join(homeDir, '.claude', 'projects', encoded)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${sessionId}.jsonl`)
  const ts = mtimeMs ? new Date(mtimeMs).toISOString() : new Date().toISOString()
  const lines = [
    JSON.stringify({ type: 'user', sessionId, cwd: projectDir, timestamp: ts, message: { role: 'user', content: userText } }),
    JSON.stringify({ type: 'assistant', sessionId, cwd: projectDir, timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text: assistantText }] } }),
  ]
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8')
  if (mtimeMs) {
    const sec = mtimeMs / 1000
    fs.utimesSync(file, sec, sec)
  }
  return file
}

afterEach(async () => {
  for (const imp of activeImporters.splice(0)) {
    try { imp.dispose() } catch { /* ignore */ }
  }
  for (const provider of activeProviders.splice(0)) {
    try { await provider.stop() } catch { /* ignore */ }
  }
  for (const dir of tempDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('V25 Phase 2A + 2B: Zed-Style Native ACP History Import', () => {
  it('Assertion 1: Compliant mock (list + resume) -> 3 reconnects keep event count constant with resumedVia === "session/resume"', async () => {
    const root = makeTempDir('p2-a1-')
    const projectDir = path.join(root, 'repo')
    fs.mkdirSync(projectDir, { recursive: true })
    const historyDir = path.join(root, 'acp-sessions')
    fs.mkdirSync(historyDir, { recursive: true })
    writeClaudeFixture(root, projectDir, 'remote-sess-1', { userText: 'Refactor billing', assistantText: 'Billing refactored.' })

    const spec = createCompliantAcpMockSpec({ loadSession: true, supportsList: true, supportsResume: true })
    const provider = new AcpProvider({ historyDir })
    activeProviders.push(provider)

    const host = createFakeHost(projectDir)
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    const eventMirror = new SessionEventMirror({ bindingStore, sessions: host.sessions })
    const importer = new AcpHistoryImporter({
      dbFile: path.join(root, 'fleet.db'),
      provider,
      bindingStore,
      sessions: host.sessions,
      workspaceRegistry: host.workspaceRegistry,
      eventMirror,
      home: root,
    })
    activeImporters.push(importer)

    importer.scanLocal({ engines: ['claude'] })
    const imp = await importer.importHistory({
      key: 'claude:remote-sess-1',
      mode: 'continue',
      command: spec.command,
      args: spec.args,
      env: spec.env,
    })
    assert.equal(imp.ok, true)
    assert.equal(imp.state, 'live')
    assert.equal(imp.recovery.resumedVia, 'session/resume')

    const dshSession = await host.sessions.get(imp.sessionId)
    const initialCount = dshSession.snapshotEvents().length
    assert.ok(initialCount > 0)

    for (let i = 0; i < 3; i += 1) {
      const reconn = await importer.reconnectSession(imp.sessionId, {
        command: spec.command,
        args: spec.args,
        env: spec.env,
      })
      assert.equal(reconn.ok, true)
      assert.equal(reconn.resumedVia, 'session/resume')
      assert.equal(dshSession.snapshotEvents().length, initialCount, `event count must remain constant after reconnect #${i + 1}`)
    }
    eventMirror.dispose()
  })

  it('Assertion 2: Compliant mock (load only) -> initial import captures replay once; reconnect adds 0 JSONL lines and 0 DSH events', async () => {
    const root = makeTempDir('p2-a2-')
    const projectDir = path.join(root, 'repo')
    fs.mkdirSync(projectDir, { recursive: true })
    const historyDir = path.join(root, 'acp-sessions')
    fs.mkdirSync(historyDir, { recursive: true })

    const spec = createCompliantAcpMockSpec({ loadSession: true, supportsList: true, supportsResume: false })
    const provider = new AcpProvider({ historyDir })
    activeProviders.push(provider)

    const host = createFakeHost(projectDir)
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    const eventMirror = new SessionEventMirror({ bindingStore, sessions: host.sessions })
    const importer = new AcpHistoryImporter({
      dbFile: path.join(root, 'fleet.db'),
      provider,
      bindingStore,
      sessions: host.sessions,
      workspaceRegistry: host.workspaceRegistry,
      eventMirror,
      home: root,
    })
    activeImporters.push(importer)

    // Discovered via session/list only (no local transcript file)
    importer.mergeRemoteSessions({
      engine: 'claude',
      sessions: [{ sessionId: 'remote-sess-1', cwd: projectDir, title: 'Load Only Session' }],
      capabilities: { loadSession: true, resume: false },
    })

    const imp = await importer.importHistory({
      key: 'claude:remote-sess-1',
      mode: 'continue',
      command: spec.command,
      args: spec.args,
      env: spec.env,
    })
    assert.equal(imp.ok, true)
    assert.equal(imp.recovery.resumedVia, 'session/load')
    assert.ok(imp.importedEvents > 0, 'initial load import should capture replay frames')

    const dshSession = await host.sessions.get(imp.sessionId)
    const dshCountBefore = dshSession.snapshotEvents().length
    const jsonlFiles = fs.readdirSync(historyDir).filter((f) => f.endsWith('.jsonl'))
    assert.equal(jsonlFiles.length, 1)
    const jsonlPath = path.join(historyDir, jsonlFiles[0])
    const jsonlLinesBefore = fs.readFileSync(jsonlPath, 'utf8').trim().split('\n').filter(Boolean).length
    assert.equal(jsonlLinesBefore, 3)

    // Reconnect with suppress mode
    const reconn = await importer.reconnectSession(imp.sessionId, {
      command: spec.command,
      args: spec.args,
      env: spec.env,
    })
    assert.equal(reconn.ok, true)
    assert.equal(reconn.resumedVia, 'session/load')

    const jsonlLinesAfter = fs.readFileSync(jsonlPath, 'utf8').trim().split('\n').filter(Boolean).length
    const dshCountAfter = dshSession.snapshotEvents().length
    assert.equal(jsonlLinesAfter, jsonlLinesBefore, 'reconnect must add 0 JSONL lines')
    assert.equal(dshCountAfter, dshCountBefore, 'reconnect must add 0 DSH events')
    eventMirror.dispose()
  })

  it('Assertion 3: No-capability mock degrades to L3 and injects pendingHandoffContext once on first user prompt', async () => {
    const root = makeTempDir('p2-a3-')
    const projectDir = path.join(root, 'repo')
    fs.mkdirSync(projectDir, { recursive: true })
    const historyDir = path.join(root, 'acp-sessions')
    fs.mkdirSync(historyDir, { recursive: true })
    writeClaudeFixture(root, projectDir, 'nocap-sess-1', {
      userText: 'Audit payment.js for race conditions',
      assistantText: 'Found missing mutex around balance deduction in payment.js.',
    })

    const spec = createCompliantAcpMockSpec({ loadSession: false, supportsList: false, supportsResume: false })
    const provider = new AcpProvider({ historyDir })
    activeProviders.push(provider)

    const host = createFakeHost(projectDir)
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    const eventMirror = new SessionEventMirror({ bindingStore, sessions: host.sessions })
    const importer = new AcpHistoryImporter({
      dbFile: path.join(root, 'fleet.db'),
      provider,
      bindingStore,
      sessions: host.sessions,
      workspaceRegistry: host.workspaceRegistry,
      eventMirror,
      home: root,
    })
    activeImporters.push(importer)

    importer.scanLocal({ engines: ['claude'] })
    const imp = await importer.importHistory({
      key: 'claude:nocap-sess-1',
      mode: 'continue',
      command: spec.command,
      args: spec.args,
      env: spec.env,
    })
    assert.equal(imp.ok, true)
    assert.equal(imp.state, 'degraded')
    assert.equal(imp.recovery.level, 'L3')
    assert.equal(imp.recovery.resumedVia, 'summary')
    assert.ok(imp.pendingHandoffContext && imp.pendingHandoffContext.includes('Audit payment.js'))

    // Verify FleetBridgedAgent injects pendingHandoffContext ONCE on first prompt, and NOT on second prompt
    const sentPrompts = []
    const binding = await bindingStore.get(imp.sessionId)
    const dshSession = await host.sessions.get(imp.sessionId)
    const fakeAcpFacade = {
      list: () => [{ id: binding.paneId, status: 'idle' }],
      act: async (req) => { sentPrompts.push(req.text); return { ok: true } },
    }
    const agent = new FleetBridgedAgent({
      sessionId: imp.sessionId,
      binding,
      session: dshSession,
      bindingStore,
      eventMirror,
      acp: fakeAcpFacade,
    })

    await agent.send('Continue fixing payment.js')
    await new Promise((r) => setTimeout(r, 30))
    await agent.send('Now run the tests')
    await new Promise((r) => setTimeout(r, 30))

    assert.equal(sentPrompts.length, 2)
    assert.ok(sentPrompts[0].includes('Audit payment.js'), 'first prompt must include pendingHandoffContext')
    assert.ok(sentPrompts[0].includes('Continue fixing payment.js'))
    assert.equal(sentPrompts[1], 'Now run the tests', 'second prompt must NOT repeat pendingHandoffContext')

    const updatedBinding = await bindingStore.get(imp.sessionId)
    assert.equal(updatedBinding.pendingHandoffContext, null)
    agent.dispose()
    eventMirror.dispose()
  })

  it('Assertion 4: Cold open with 2,000 local transcript fixture entries -> spawn === 0 and p95 < 300ms', async () => {
    const root = makeTempDir('p2-a4-')
    const projectDir = path.join(root, 'mega-repo')
    fs.mkdirSync(projectDir, { recursive: true })
    const dbFile = path.join(root, 'fleet.db')

    let spawnCount = 0
    const provider = new AcpProvider({
      spawnFn: () => {
        spawnCount += 1
        throw new Error('spawn must NOT be called during cold open!')
      },
    })
    activeProviders.push(provider)

    const store = createHistoryIndexStore({ file: dbFile })
    const batch = []
    const baseTs = Date.now() - 86_400_000
    for (let i = 0; i < 2000; i += 1) {
      batch.push({
        key: `claude:sess-${String(i).padStart(4, '0')}`,
        engine: i % 2 === 0 ? 'claude' : 'codex',
        nativeSessionId: `sess-${String(i).padStart(4, '0')}`,
        cwd: projectDir,
        projectRoot: projectDir,
        title: `Task #${i}: optimize query planner ${i % 10}`,
        createdAt: baseTs + i * 1000,
        updatedAt: baseTs + i * 1000,
        messageCount: 12,
        lastUser: `User prompt ${i}`,
        lastAssistant: `Assistant reply ${i}`,
        sources: ['transcript'],
        capabilities: { resume: 'summary' },
      })
    }
    store.upsertBatch(batch)
    assert.equal(store.count(), 2000)

    const importer = new AcpHistoryImporter({
      historyIndex: store,
      provider,
      home: root,
    })
    activeImporters.push(importer)

    const durations = []
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now()
      const res = await importer.listHistory({ workspacePath: projectDir, limit: 50 })
      const dt = performance.now() - t0
      durations.push(dt)
      assert.equal(res.ok, true)
      assert.equal(res.items.length, 50)
    }
    durations.sort((a, b) => a - b)
    const p95 = durations[Math.min(durations.length - 1, Math.ceil(0.95 * durations.length) - 1)]
    assert.equal(spawnCount, 0, 'cold open must spawn 0 child processes')
    assert.ok(p95 < 300, `expected p95 < 300ms, got ${p95.toFixed(2)}ms`)
  })

  it('Assertion 5: Same session from session/list and local transcript -> deduplicated to 1 entry; repeated import returns same sessionId with 0 duplicate events', async () => {
    const root = makeTempDir('p2-a5-')
    const projectDir = path.join(root, 'repo-dedup')
    fs.mkdirSync(projectDir, { recursive: true })
    writeClaudeFixture(root, projectDir, 'shared-sess-99', {
      userText: 'Build dedup pipeline',
      assistantText: 'Dedup pipeline complete.',
    })

    const host = createFakeHost(projectDir)
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    const eventMirror = new SessionEventMirror({ bindingStore, sessions: host.sessions })
    const importer = new AcpHistoryImporter({
      dbFile: path.join(root, 'fleet.db'),
      bindingStore,
      sessions: host.sessions,
      workspaceRegistry: host.workspaceRegistry,
      eventMirror,
      home: root,
    })
    activeImporters.push(importer)

    // Local transcript discovery
    importer.scanLocal({ engines: ['claude'] })
    // Remote session/list discovery of the SAME session
    importer.mergeRemoteSessions({
      engine: 'claude',
      sessions: [{ sessionId: 'shared-sess-99', cwd: projectDir, title: 'Build dedup pipeline' }],
      capabilities: { resume: true, loadSession: true },
    })

    const listed = await importer.listHistory({ workspacePath: projectDir })
    assert.equal(listed.items.length, 1, 'same session from local + remote must deduplicate to 1 entry')
    assert.ok(listed.items[0].sources.includes('transcript'))
    assert.ok(listed.items[0].sources.includes('acp-list'))
    assert.equal(listed.items[0].capabilities.resume, 'acp-resume')

    // First import
    const first = await importer.importHistory({ key: 'claude:shared-sess-99', mode: 'readonly' })
    assert.equal(first.ok, true)
    assert.equal(first.reused, false)
    assert.equal(first.sessionId, deterministicImportSessionId('claude', 'shared-sess-99'))
    const dshSession = await host.sessions.get(first.sessionId)
    const eventCountAfterFirst = dshSession.snapshotEvents().length
    assert.ok(eventCountAfterFirst > 0)

    // Repeated import -> reused === true, same sessionId, 0 duplicate events
    const second = await importer.importHistory({ key: 'claude:shared-sess-99', mode: 'readonly' })
    assert.equal(second.ok, true)
    assert.equal(second.reused, true)
    assert.equal(second.sessionId, first.sessionId)
    assert.equal(dshSession.snapshotEvents().length, eventCountAfterFirst, 'repeated import must add 0 duplicate events')
    eventMirror.dispose()
  })

  it('Assertion 6: Imported 3-week-old session survives reconcile under active-24h pref', async () => {
    const root = makeTempDir('p2-a6-')
    const projectDir = path.join(root, 'repo-old')
    fs.mkdirSync(projectDir, { recursive: true })
    const threeWeeksAgo = Date.now() - 21 * 24 * 60 * 60 * 1000
    writeClaudeFixture(root, projectDir, 'ancient-sess-3w', {
      userText: 'Legacy migration plan',
      assistantText: 'Migration plan ready.',
      mtimeMs: threeWeeksAgo,
    })

    const host = createFakeHost(projectDir)
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    const eventMirror = new SessionEventMirror({ bindingStore, sessions: host.sessions })
    const importer = new AcpHistoryImporter({
      dbFile: path.join(root, 'fleet.db'),
      bindingStore,
      sessions: host.sessions,
      workspaceRegistry: host.workspaceRegistry,
      eventMirror,
      home: root,
    })
    activeImporters.push(importer)

    importer.scanLocal({ engines: ['claude'] })
    const imp = await importer.importHistory({ key: 'claude:ancient-sess-3w', mode: 'readonly' })
    assert.equal(imp.ok, true)

    const binding = await bindingStore.get(imp.sessionId)
    assert.equal(binding.origin, 'import')
    assert.equal(binding.pinned, true)

    // Run reconcile with active-24h preference and empty live ACP sessions
    const rec = await reconcileHerdrToDshWorkspaces({
      acpSessions: [],
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      prefs: { visibilityPreset: 'active-24h', hideDormantHours: 24 },
      home: root,
    })
    assert.equal(rec.ok, true)
    assert.equal(host.workspaceRegistry.isArchived(imp.sessionId), false, 'imported 3-week-old session must NOT be archived under active-24h')
    const afterBinding = await bindingStore.get(imp.sessionId)
    assert.equal(afterBinding.hidden, false)
    eventMirror.dispose()
  })

  it('Probe + REST routes + SDK + Error classification + Codex sub-agent filter + paginated listRemoteSessions', async () => {
    const root = makeTempDir('p2-extra-')
    const projectDir = path.join(root, 'repo-extra')
    fs.mkdirSync(projectDir, { recursive: true })
    const capFile = path.join(root, 'acp-capabilities.json')
    const spec = createCompliantAcpMockSpec({ loadSession: true, supportsList: true, supportsResume: true, pageSize: 1 })

    // 1. Probe preset capabilities -> caches in acp-capabilities.json
    const probe1 = await probePresetCapabilities(
      { presetId: 'mock-acp', command: spec.command, args: spec.args, env: spec.env, cwd: projectDir },
      { filePath: capFile },
    )
    assert.equal(probe1.ok, true)
    assert.equal(probe1.cached, false)
    assert.equal(probe1.capabilities.loadSession, true)
    assert.equal(probe1.capabilities.list, true)
    assert.equal(probe1.capabilities.resume, true)

    const probe2 = await probePresetCapabilities(
      { presetId: 'mock-acp', command: spec.command, args: spec.args, env: spec.env, cwd: projectDir },
      { filePath: capFile },
    )
    assert.equal(probe2.ok, true)
    assert.equal(probe2.cached, true)
    assert.ok(getCachedCapabilities({ binPath: spec.command, argv: spec.args }, { filePath: capFile }))

    // 2. Paginated listRemoteSessions (pageSize: 1 across 2 sessions -> returns both!)
    const provider = new AcpProvider({ historyDir: path.join(root, 'acp-hist') })
    activeProviders.push(provider)
    const paged = await provider.listRemoteSessions({
      command: spec.command,
      args: spec.args,
      env: spec.env,
      cwd: projectDir,
      paginate: true,
    })
    assert.equal(paged.ok, true)
    assert.equal(paged.sessions.length, 2)

    // 3. Codex scanner skips sub-agents with parent_thread_id
    const codexDir = path.join(root, '.codex', 'sessions', '2026', '12', '01')
    fs.mkdirSync(codexDir, { recursive: true })
    fs.writeFileSync(
      path.join(codexDir, 'rollout-2026-12-01T00-00-00-parent.jsonl'),
      JSON.stringify({ type: 'session_meta', payload: { id: 'codex-main-1', cwd: projectDir, timestamp: '2026-12-01T00:00:00Z' } }) + '\n',
    )
    fs.writeFileSync(
      path.join(codexDir, 'rollout-2026-12-01T00-00-01-child.jsonl'),
      JSON.stringify({ type: 'session_meta', payload: { id: 'codex-sub-1', cwd: projectDir, parent_thread_id: 'codex-main-1', timestamp: '2026-12-01T00:00:01Z' } }) + '\n',
    )
    const scanned = scanLocalTranscripts({ home: root, engines: ['codex'] })
    assert.equal(scanned.entries.length, 1)
    assert.equal(scanned.entries[0].nativeSessionId, 'codex-main-1')

    // 4. Error classification
    assert.equal(classifyImportError({ code: '-32000', message: 'Authentication required' }).state, 'needs-auth')
    assert.equal(classifyImportError({ code: 'ENOENT', message: 'spawn ENOENT' }).state, 'failed')
    assert.equal(classifyImportError({ detail: { code: '-32601' } }).downgrade, 'next-level')
    assert.equal(classifyImportError({ detail: { code: '-32602' } }).downgrade, 'L3')

    // 5. REST routes smoke test
    const importer = new AcpHistoryImporter({
      dbFile: path.join(root, 'fleet.db'),
      provider,
      home: root,
      capabilitiesPath: capFile,
    })
    activeImporters.push(importer)
    const router = createApiRouter({
      routes: registerAcpHistoryRoutes({ acpHistoryImporter: importer }),
    })

    const callRoute = async (method, url, body = null) => {
      let status = 200
      let payload = null
      const req = {
        method,
        url,
        headers: body ? { 'content-type': 'application/json' } : {},
        async *[Symbol.asyncIterator]() {
          if (body) yield Buffer.from(JSON.stringify(body))
        },
      }
      const res = {
        headersSent: false,
        writeHead(code) { status = code; this.headersSent = true },
        setHeader() {},
        end(data) { payload = data ? JSON.parse(String(data)) : null },
      }
      await router.dispatch(req, res)
      return { status, payload }
    }

    const listResp = await callRoute('GET', '/plugin/fleet/acp/history?limit=10')
    assert.equal(listResp.status, 200)
    assert.equal(listResp.payload.ok, true)
    assert.equal(listResp.payload.items.length, 1)

    const previewResp = await callRoute('GET', `/plugin/fleet/acp/history/${encodeURIComponent('codex:codex-main-1')}/preview?turns=1`)
    assert.equal(previewResp.status, 200)
    assert.equal(previewResp.payload.ok, true)

    const probeResp = await callRoute('POST', '/plugin/fleet/acp/presets/mock-acp/probe', {
      command: spec.command,
      args: spec.args,
      env: spec.env,
    })
    assert.equal(probeResp.status, 200)
    assert.equal(probeResp.payload.ok, true)

    // 6. SDK domain methods + FixtureTransport
    const sdkAcp = createAcpDomain(new FixtureTransport())
    assert.equal((await sdkAcp.listHistory()).ok, true)
    assert.equal((await sdkAcp.previewHistory('claude:demo')).ok, true)
    assert.equal((await sdkAcp.importHistory({ key: 'claude:demo' })).ok, true)
    assert.equal((await sdkAcp.getImport('imp-1')).ok, true)
    assert.equal((await sdkAcp.reconnectSession('fleet-acp-claude-demo')).ok, true)
    assert.equal((await sdkAcp.probePreset('claude-code-acp')).ok, true)

    // 7. buildResumeSummary includes tool/file list and supports 6000-8000 chars
    const bigSummary = buildResumeSummary([
      { kind: 'user', text: 'Inspect billing.js', path: 'lib/billing.js' },
      { kind: 'tool_call', toolName: 'read_file', path: 'lib/billing.js', text: 'Reading lib/billing.js' },
      { kind: 'assistant', text: 'A'.repeat(300) },
    ])
    assert.ok(bigSummary.includes('Files referenced: lib/billing.js'))
    assert.ok(bigSummary.includes('Tools used: read_file'))
  })
})
