/**
 * V26 ACP track, backend half: async import jobs (progress, idempotency, failure) and the in-place upgrade of a
 * read-only copy to a continuable session (recovery ladder, no duplicated events or JSONL).
 */
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AcpProvider } from '../lib/fleet/providers/acp.js'
import { AcpHistoryImporter, deterministicImportSessionId } from '../lib/bridge/acp-history-import.js'
import { createBindingStore } from '../lib/bridge/dsh-workspace-sync.js'
import { SessionEventMirror } from '../lib/bridge/session-event-mirror.js'
import { FleetBridgedAgent, isReadonlyBinding, READONLY_SEND_MESSAGE } from '../lib/bridge/fleet-bridged-agent.js'
import { registerRoutes as registerAcpHistoryRoutes } from '../lib/api/routes/acp-history.js'
import { createApiRouter } from '../lib/api/router.js'
import { createCompliantAcpMockSpec } from './helpers/compliant-acp-mock.mjs'

const tempDirs = []
const disposables = []

const makeTempDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const fn of disposables.splice(0)) {
    try { await fn() } catch { /* best effort */ }
  }
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function createFakeHost(projectDir) {
  const workspaces = new Map()
  const sessions = new Map()
  const ensureWorkspace = (id, wsPath) => {
    const ids = []
    const ws = {
      id,
      path: wsPath,
      title: path.basename(wsPath),
      get sessionIds() { return [...ids] },
      async attachSession(sid) { if (!ids.includes(sid)) ids.push(sid) },
      async detachSession(sid) { const i = ids.indexOf(sid); if (i >= 0) ids.splice(i, 1) },
      async setTitle(next) { ws.title = next },
    }
    workspaces.set(id, ws)
    return ws
  }
  const workspaceRegistry = {
    async list() { return [...workspaces.values()] },
    async create(wsPath) {
      for (const ws of workspaces.values()) if (ws.path === wsPath) return ws
      return ensureWorkspace(`ws-${workspaces.size + 1}`, wsPath)
    },
  }
  const sessionService = {
    async get(id) { return sessions.get(String(id)) ?? null },
    async create(id, opts = {}) {
      const events = []
      const entity = {
        id,
        meta: { ...(opts?.meta ?? {}) },
        get seq() { return events.length },
        snapshotEvents() { return [...events] },
        async append(type, data) {
          const ev = { seq: events.length + 1, type, data }
          events.push(ev)
          return ev
        },
      }
      sessions.set(String(id), entity)
      return entity
    },
  }
  if (projectDir) ensureWorkspace('ws-project', projectDir)
  return { workspaceRegistry, sessions: sessionService }
}

function writeClaudeFixture(homeDir, projectDir, sessionId, { turns = [['Fix auth', 'Fixed auth.']] } = {}) {
  const encoded = projectDir.replace(/[^A-Za-z0-9]/g, '-')
  const dir = path.join(homeDir, '.claude', 'projects', encoded)
  fs.mkdirSync(dir, { recursive: true })
  const ts = new Date().toISOString()
  const lines = []
  for (const [user, assistant] of turns) {
    lines.push(JSON.stringify({ type: 'user', sessionId, cwd: projectDir, timestamp: ts, message: { role: 'user', content: user } }))
    lines.push(JSON.stringify({ type: 'assistant', sessionId, cwd: projectDir, timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text: assistant }] } }))
  }
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), `${lines.join('\n')}\n`, 'utf8')
}

/** A provider stand-in whose connect can be held open, so a test can look at a job while it is genuinely running. */
function createGatedProvider({ resumedVia = 'session/resume', failWith = null } = {}) {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const calls = []
  return {
    calls,
    release,
    provider: {
      async connectSession(cfg) {
        calls.push(cfg)
        await gate
        if (failWith) throw failWith
        return { id: cfg.id }
      },
      _findSession: () => ({ resumedVia, sessionId: 'native', capturedReplayFrames: [] }),
      async disconnectSession() { return true },
    },
  }
}

function setup({ turns, provider = null, realProvider = false, mockOptions = null, prefix = 'v26-jobs-' } = {}) {
  const root = makeTempDir(prefix)
  const projectDir = path.join(root, 'repo')
  fs.mkdirSync(projectDir, { recursive: true })
  const historyDir = path.join(root, 'acp-sessions')
  fs.mkdirSync(historyDir, { recursive: true })
  writeClaudeFixture(root, projectDir, 'sess-1', turns ? { turns } : {})

  const spec = mockOptions ? createCompliantAcpMockSpec(mockOptions) : null
  let acpProvider = provider
  if (!acpProvider && realProvider) {
    acpProvider = new AcpProvider({ historyDir })
    disposables.push(() => acpProvider.stop())
  }
  const host = createFakeHost(projectDir)
  const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
  const eventMirror = new SessionEventMirror({ bindingStore, sessions: host.sessions })
  disposables.push(() => eventMirror.dispose())
  const importer = new AcpHistoryImporter({
    dbFile: path.join(root, 'fleet.db'),
    provider: acpProvider,
    bindingStore,
    sessions: host.sessions,
    workspaceRegistry: host.workspaceRegistry,
    eventMirror,
    home: root,
  })
  disposables.push(() => importer.dispose())
  importer.scanLocal({ engines: ['claude'] })
  return { root, projectDir, historyDir, spec, host, bindingStore, eventMirror, importer, provider: acpProvider }
}

const waitFor = async (predicate, timeoutMs = 4000) => {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const settle = async (importer, importId) => {
  await waitFor(() => importer.getImport(importId)?.status !== 'running')
  return importer.getImport(importId)
}

const jsonlLines = (historyDir) => {
  const files = fs.readdirSync(historyDir).filter((f) => f.endsWith('.jsonl'))
  return files.reduce((n, f) => n + fs.readFileSync(path.join(historyDir, f), 'utf8').trim().split('\n').filter(Boolean).length, 0)
}

describe('V26 async import jobs', () => {
  it('async:true answers at once with a running job, then settles with phase/done/total, resumedVia and the binding', async () => {
    const { importer, spec, host, root } = setup({
      turns: [['Fix auth', 'Fixed auth.'], ['Add tests', 'Added tests.'], ['Ship it', 'Shipped.']],
      realProvider: true,
      mockOptions: { loadSession: true, supportsList: true, supportsResume: true },
    })
    const first = await importer.importHistory({ key: 'claude:sess-1', mode: 'continue', async: true, command: spec.command, args: spec.args, env: spec.env })
    assert.equal(first.ok, true)
    assert.equal(first.status, 'running')
    assert.ok(/^imp-/.test(first.importId))
    assert.equal(first.key, 'claude:sess-1')
    assert.equal(first.sessionId, deterministicImportSessionId('claude', 'sess-1'))
    // Nothing has been created yet when the caller gets control back.
    assert.equal(await host.sessions.get(first.sessionId), null, 'background work starts after the 202')

    const job = await settle(importer, first.importId)
    assert.equal(job.status, 'done')
    assert.equal(job.phase, 'done')
    assert.equal(job.state, 'live')
    assert.equal(job.total, 3, 'progress is counted in turns: three user messages')
    assert.equal(job.done, 3)
    assert.equal(job.unit, 'turn')
    assert.equal(job.resumedVia, 'session/resume')
    assert.equal(job.recovery.level, 'L1a')
    assert.equal(job.historyState, 'full')
    assert.equal(job.error, null)
    assert.equal(job.binding.sessionId, first.sessionId)
    assert.equal(job.binding.mode, 'live')
    assert.equal(job.binding.family, 'claude')
    assert.equal(job.binding.nativeSessionId, 'sess-1')
    assert.equal('importWatermark' in job.binding, false, 'watermarks stay server-side')
    assert.equal('pendingHandoffContext' in job.binding, false)
    assert.ok(root)
  })

  it('reports progress while it runs: queued -> backfill -> resolving, via getImport and the SSE channel', async () => {
    const gated = createGatedProvider()
    const { importer } = setup({ provider: gated.provider, turns: [['One', 'a'], ['Two', 'b']] })
    const events = []
    const off = importer.onEvent((ev) => { if (ev.event === 'import-progress') events.push(ev.data) })
    disposables.push(off)

    const started = await importer.importHistory({ key: 'claude:sess-1', async: true, command: 'node', args: [] })
    assert.equal(started.status, 'running')
    await waitFor(() => importer.getImport(started.importId)?.phase === 'resolving')
    const mid = importer.getImport(started.importId)
    assert.equal(mid.status, 'running')
    assert.equal(mid.total, 2)
    assert.equal(mid.done, 2, 'the backfill is finished while the engine is still being resolved')
    assert.ok(events.some((e) => e.phase === 'backfill'))
    assert.ok(events.some((e) => e.phase === 'resolving'))
    assert.ok(events.some((e) => e.done === 2 && e.total === 2 && e.unit === 'turn'))

    gated.release()
    const done = await settle(importer, started.importId)
    assert.equal(done.status, 'done')
    assert.equal(done.resumedVia, 'session/resume')
  })

  it('a second async import of the same key while it runs returns the same importId and starts no second job', async () => {
    const gated = createGatedProvider()
    const { importer } = setup({ provider: gated.provider })
    const a = await importer.importHistory({ key: 'claude:sess-1', async: true, command: 'node', args: [] })
    await waitFor(() => importer.getImport(a.importId)?.phase === 'resolving')
    const b = await importer.importHistory({ key: 'claude:sess-1', async: true, command: 'node', args: [] })
    assert.equal(b.ok, true)
    assert.equal(b.importId, a.importId)
    assert.equal(b.status, 'running')
    assert.equal(b.joined, true)
    assert.equal(gated.calls.length, 1, 'the engine is connected exactly once')

    gated.release()
    await settle(importer, a.importId)
    // After it finished, the same key is simply "already imported".
    const c = await importer.importHistory({ key: 'claude:sess-1', async: true })
    assert.equal(c.reused, true)
    assert.equal(c.status, 'done')
  })

  it('a sync import that arrives while an async one runs waits for it and reuses the result', async () => {
    const gated = createGatedProvider()
    const { importer, host } = setup({ provider: gated.provider })
    const a = await importer.importHistory({ key: 'claude:sess-1', async: true, command: 'node', args: [] })
    await waitFor(() => importer.getImport(a.importId)?.phase === 'resolving')
    const syncCall = importer.importHistory({ key: 'claude:sess-1', command: 'node', args: [] })
    gated.release()
    const res = await syncCall
    assert.equal(res.ok, true)
    assert.equal(res.reused, true)
    assert.equal(res.sessionId, a.sessionId)
    const events = (await host.sessions.get(a.sessionId)).snapshotEvents().filter((e) => e.type === 'user/message')
    assert.equal(events.length, 1, 'imported once')
  })

  it('failures land in the job, never as an unhandled rejection: auth-required becomes needs-auth with its methods', async () => {
    const authError = Object.assign(new Error('Authentication required'), {
      detail: { code: '-32000', authRequired: true, authMethods: [{ id: 'oauth', name: 'Login' }] },
    })
    const gated = createGatedProvider({ failWith: authError })
    const { importer } = setup({ provider: gated.provider })
    gated.release()
    const started = await importer.importHistory({ key: 'claude:sess-1', async: true, command: 'node', args: [] })
    const job = await settle(importer, started.importId)
    assert.equal(job.status, 'failed')
    assert.equal(job.phase, 'needs-auth')
    assert.equal(job.state, 'needs-auth')
    assert.equal(job.error.reason, 'auth-required')
    assert.deepEqual(job.error.authMethods, [{ id: 'oauth', name: 'Login' }])
  })

  it('an unknown key fails at once even in async mode, and an empty key is rejected', async () => {
    const { importer } = setup({})
    const missing = await importer.importHistory({ key: 'claude:nope', async: true })
    assert.equal(missing.ok, false)
    assert.equal(missing.reason, 'not-found')
    const invalid = await importer.importHistory({ key: '  ', async: true })
    assert.equal(invalid.ok, false)
    assert.equal(invalid.reason, 'invalid-request')
  })

  it('without async the call still resolves with the finished result (status/phase are additive)', async () => {
    const { importer, spec } = setup({ realProvider: true, mockOptions: { loadSession: true, supportsList: true, supportsResume: true } })
    const res = await importer.importHistory({ key: 'claude:sess-1', mode: 'continue', command: spec.command, args: spec.args, env: spec.env })
    assert.equal(res.ok, true)
    assert.equal(res.state, 'live')
    assert.equal(res.reused, false)
    assert.equal(res.recovery.resumedVia, 'session/resume')
    assert.equal(res.status, 'done')
    assert.equal(res.phase, 'done')
    assert.equal(importer.getImport(res.importId).status, 'done')
  })

  it('serves the job over the existing routes: POST async answers 202 {ok, importId, status:running}, GET follows it', async () => {
    const { importer, spec } = setup({ realProvider: true, mockOptions: { loadSession: true, supportsList: true, supportsResume: true } })
    const router = createApiRouter({ routes: registerAcpHistoryRoutes({ acpHistoryImporter: importer }) })
    const call = async (method, url, body = null) => {
      let status = 200
      let payload = null
      const req = {
        method,
        url,
        headers: body ? { 'content-type': 'application/json' } : {},
        async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)) },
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

    const post = await call('POST', '/plugin/fleet/acp/history/import', {
      key: 'claude:sess-1', mode: 'continue', async: true, command: spec.command, args: spec.args,
    })
    assert.equal(post.status, 202)
    assert.equal(post.payload.ok, true)
    assert.equal(post.payload.status, 'running')
    assert.ok(post.payload.importId)

    let job
    await waitFor(async () => {
      job = await call('GET', `/plugin/fleet/acp/history/imports/${post.payload.importId}`)
      return job.payload?.status === 'done' || job.payload?.status === 'failed'
    })
    assert.equal(job.status, 200)
    assert.equal(job.payload.status, 'done')
    assert.equal(job.payload.sessionId, post.payload.sessionId)

    // Joining the same key later is a plain reuse (200), still the same session.
    const again = await call('POST', '/plugin/fleet/acp/history/import', { key: 'claude:sess-1', async: true })
    assert.equal(again.status, 200)
    assert.equal(again.payload.reused, true)

    const unknown = await call('GET', '/plugin/fleet/acp/history/imports/imp-nope')
    assert.equal(unknown.status, 404)
    const missingKey = await call('POST', '/plugin/fleet/acp/history/import', { key: 'claude:nope', async: true })
    assert.equal(missingKey.status, 404)
  })

  it('a still-running async job joined over HTTP also answers 202 with the same importId', async () => {
    const gated = createGatedProvider()
    const { importer } = setup({ provider: gated.provider })
    const router = createApiRouter({ routes: registerAcpHistoryRoutes({ acpHistoryImporter: importer }) })
    const call = async (body) => {
      let status = 200
      let payload = null
      const req = {
        method: 'POST',
        url: '/plugin/fleet/acp/history/import',
        headers: { 'content-type': 'application/json' },
        async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) },
      }
      const res = { headersSent: false, writeHead(code) { status = code }, setHeader() {}, end(data) { payload = JSON.parse(String(data)) } }
      await router.dispatch(req, res)
      return { status, payload }
    }
    const first = await call({ key: 'claude:sess-1', async: true, command: 'node' })
    await waitFor(() => importer.getImport(first.payload.importId)?.phase === 'resolving')
    const second = await call({ key: 'claude:sess-1', async: true, command: 'node' })
    assert.equal(second.status, 202)
    assert.equal(second.payload.importId, first.payload.importId)
    gated.release()
    await settle(importer, first.payload.importId)
  })
})

describe('V26 read-only copy -> 续聊 upgrade', () => {
  const importReadonly = async (ctx) => {
    const ro = await ctx.importer.importHistory({ key: 'claude:sess-1', mode: 'readonly' })
    assert.equal(ro.ok, true)
    assert.equal(ro.state, 'imported')
    const binding = await ctx.bindingStore.get(ro.sessionId)
    assert.equal(binding.mode, 'archive')
    assert.equal(isReadonlyBinding(binding), true)
    return { ro, binding, entity: await ctx.host.sessions.get(ro.sessionId) }
  }

  it('upgrades in place through session/resume (L1a): same sessionId, no new events, binding becomes live', async () => {
    const ctx = setup({ realProvider: true, mockOptions: { loadSession: true, supportsList: true, supportsResume: true } })
    const { ro, binding, entity } = await importReadonly(ctx)
    const eventsBefore = entity.snapshotEvents().length
    const linesBefore = jsonlLines(ctx.historyDir)
    assert.ok(eventsBefore > 0)
    assert.equal(typeof binding.forkContext, 'string')
    assert.ok(binding.forkContext.includes('Fix auth'), 'the fork context is the handoff summary of the copy')
    assert.ok(binding.forkContext.includes('Agent Handoff Context'))

    const res = await ctx.importer.importHistory({ key: 'claude:sess-1', mode: 'continue', command: ctx.spec.command, args: ctx.spec.args, env: ctx.spec.env })
    assert.equal(res.ok, true)
    assert.equal(res.sessionId, ro.sessionId)
    assert.equal(res.reused, true)
    assert.equal(res.upgraded, true)
    assert.equal(res.state, 'live')
    assert.equal(res.recovery.level, 'L1a')
    assert.equal(res.recovery.resumedVia, 'session/resume')
    assert.equal(res.resumedVia, 'session/resume')
    assert.equal(res.mode, 'continue')

    const upgraded = await ctx.bindingStore.get(ro.sessionId)
    assert.equal(upgraded.mode, 'live')
    assert.equal(upgraded.recovery.resumedVia, 'session/resume')
    assert.equal(upgraded.disconnect, null)
    assert.equal(isReadonlyBinding(upgraded), false)
    assert.equal(entity.snapshotEvents().length, eventsBefore, 'the upgrade must not duplicate mirrored events')
    assert.equal(jsonlLines(ctx.historyDir), linesBefore, 'nor JSONL lines')
    assert.equal(ctx.provider.listPanes().length, 1, 'a live ACP process now exists')
    assert.equal(ctx.importer.getImport(res.importId).binding.mode, 'live')

    // Asking again is a plain reuse: it is live now.
    const again = await ctx.importer.importHistory({ key: 'claude:sess-1', mode: 'continue' })
    assert.equal(again.reused, true)
    assert.equal(again.upgraded, undefined)
    assert.equal(entity.snapshotEvents().length, eventsBefore)
  })

  it('falls to session/load (L1b) when the engine cannot resume, still without duplicating anything', async () => {
    const ctx = setup({ realProvider: true, mockOptions: { loadSession: true, supportsList: true, supportsResume: false } })
    const { ro, entity } = await importReadonly(ctx)
    const eventsBefore = entity.snapshotEvents().length
    const linesBefore = jsonlLines(ctx.historyDir)

    const res = await ctx.importer.importHistory({ key: 'claude:sess-1', mode: 'continue', command: ctx.spec.command, args: ctx.spec.args, env: ctx.spec.env })
    assert.equal(res.ok, true)
    assert.equal(res.recovery.level, 'L1b')
    assert.equal(res.resumedVia, 'session/load')
    assert.equal(res.state, 'live')
    assert.equal(entity.snapshotEvents().length, eventsBefore, 'the replay that load emits is suppressed')
    assert.equal(jsonlLines(ctx.historyDir), linesBefore)
    assert.equal((await ctx.bindingStore.get(ro.sessionId)).mode, 'live')
  })

  it('degrades to a summary handoff (L3) when the engine can neither resume nor load', async () => {
    const ctx = setup({
      turns: [['Audit payment.js for races', 'Found a missing mutex in payment.js.']],
      realProvider: true,
      mockOptions: { loadSession: false, supportsList: false, supportsResume: false },
    })
    const { ro, entity } = await importReadonly(ctx)
    const eventsBefore = entity.snapshotEvents().length

    const res = await ctx.importer.importHistory({ key: 'claude:sess-1', mode: 'continue', command: ctx.spec.command, args: ctx.spec.args, env: ctx.spec.env })
    assert.equal(res.ok, true)
    assert.equal(res.state, 'degraded')
    assert.equal(res.recovery.level, 'L3')
    assert.equal(res.resumedVia, 'summary')
    assert.ok(res.pendingHandoffContext.includes('Audit payment.js'))
    const stored = await ctx.bindingStore.get(ro.sessionId)
    assert.equal(stored.mode, 'live')
    assert.ok(stored.pendingHandoffContext.includes('Audit payment.js'), 'injected once, on the first prompt')
    assert.equal(entity.snapshotEvents().length, eventsBefore)
  })

  it('a copy that never had a transcript captures the engine replay once on upgrade, and never again', async () => {
    const root = makeTempDir('v26-capture-')
    const projectDir = path.join(root, 'repo')
    fs.mkdirSync(projectDir, { recursive: true })
    const historyDir = path.join(root, 'acp-sessions')
    fs.mkdirSync(historyDir, { recursive: true })
    const spec = createCompliantAcpMockSpec({ loadSession: true, supportsList: true, supportsResume: false })
    const provider = new AcpProvider({ historyDir })
    disposables.push(() => provider.stop())
    const host = createFakeHost(projectDir)
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    const eventMirror = new SessionEventMirror({ bindingStore, sessions: host.sessions })
    disposables.push(() => eventMirror.dispose())
    const importer = new AcpHistoryImporter({
      dbFile: path.join(root, 'fleet.db'), provider, bindingStore, sessions: host.sessions,
      workspaceRegistry: host.workspaceRegistry, eventMirror, home: root,
    })
    disposables.push(() => importer.dispose())
    importer.mergeRemoteSessions({
      engine: 'claude',
      sessions: [{ sessionId: 'remote-1', cwd: projectDir, title: 'Remote Only' }],
      capabilities: { loadSession: true, resume: false },
    })

    const ro = await importer.importHistory({ key: 'claude:remote-1', mode: 'readonly' })
    const entity = await host.sessions.get(ro.sessionId)
    assert.equal(entity.snapshotEvents().filter((e) => e.type === 'user/message').length, 0, 'nothing to mirror from a list-only entry')

    const res = await importer.importHistory({ key: 'claude:remote-1', mode: 'continue', command: spec.command, args: spec.args, env: spec.env })
    assert.equal(res.ok, true)
    assert.equal(res.upgraded, true)
    assert.equal(res.resumedVia, 'session/load')
    assert.ok(res.importedEvents > 0, 'replay captured on upgrade')
    const userMessages = entity.snapshotEvents().filter((e) => e.type === 'user/message').length
    assert.equal(userMessages, 1)
    assert.equal(jsonlLines(historyDir), 3)

    await importer.importHistory({ key: 'claude:remote-1', mode: 'continue' })
    assert.equal(entity.snapshotEvents().filter((e) => e.type === 'user/message').length, userMessages)
    assert.equal(jsonlLines(historyDir), 3)
  })

  it('a failed upgrade leaves the read-only copy exactly as it was', async () => {
    const ctx = setup({ realProvider: true })
    const { ro, entity } = await importReadonly(ctx)
    const eventsBefore = entity.snapshotEvents().length
    const res = await ctx.importer.importHistory({
      key: 'claude:sess-1', mode: 'continue', command: '/definitely/not/a/real/acp-binary', args: [],
    })
    assert.equal(res.ok, false)
    assert.equal(res.state, 'failed')
    assert.equal(res.status, 'failed')
    const stored = await ctx.bindingStore.get(ro.sessionId)
    assert.equal(stored.mode, 'archive', 'still read-only: nothing was upgraded')
    assert.equal(entity.snapshotEvents().length, eventsBefore)
  })

  it('works as an async job (upgraded:true in the job)', async () => {
    const ctx = setup({ realProvider: true, mockOptions: { loadSession: true, supportsList: true, supportsResume: true } })
    const { ro } = await importReadonly(ctx)
    const started = await ctx.importer.importHistory({ key: 'claude:sess-1', mode: 'continue', async: true, command: ctx.spec.command, args: ctx.spec.args, env: ctx.spec.env })
    assert.equal(started.status, 'running')
    assert.equal(started.upgraded, true)
    const job = await settle(ctx.importer, started.importId)
    assert.equal(job.status, 'done')
    assert.equal(job.upgraded, true)
    assert.equal(job.sessionId, ro.sessionId)
    assert.equal(job.resumedVia, 'session/resume')
    assert.equal(job.binding.mode, 'live')
  })

  it('the binding alone is enough to continue when the history index has forgotten the entry', async () => {
    const ctx = setup({ realProvider: true, mockOptions: { loadSession: true, supportsList: true, supportsResume: true } })
    const { ro, entity } = await importReadonly(ctx)
    const eventsBefore = entity.snapshotEvents().length
    // A second importer over the same stores but an EMPTY index: it has never heard of claude:sess-1.
    const amnesiac = new AcpHistoryImporter({
      disableSqlite: true,
      provider: ctx.provider,
      bindingStore: ctx.bindingStore,
      sessions: ctx.host.sessions,
      workspaceRegistry: ctx.host.workspaceRegistry,
      eventMirror: ctx.eventMirror,
      home: ctx.root,
    })
    disposables.push(() => amnesiac.dispose())
    assert.equal(amnesiac.historyIndex.get('claude:sess-1'), null)

    const res = await amnesiac.importHistory({ key: 'claude:sess-1', mode: 'continue', command: ctx.spec.command, args: ctx.spec.args, env: ctx.spec.env })
    assert.equal(res.ok, true)
    assert.equal(res.sessionId, ro.sessionId)
    assert.equal(res.upgraded, true)
    assert.equal(res.resumedVia, 'session/resume')
    assert.equal((await ctx.bindingStore.get(ro.sessionId)).mode, 'live')
    assert.equal(entity.snapshotEvents().length, eventsBefore)

    const unknown = await amnesiac.importHistory({ key: 'claude:never-seen', mode: 'continue' })
    assert.equal(unknown.reason, 'not-found')
  })

  it('refuses to send to a read-only copy, and once upgraded the live agent sends without waiting for a reconcile', async () => {
    const ctx = setup({ realProvider: true, mockOptions: { loadSession: true, supportsList: true, supportsResume: true } })
    const { ro, binding, entity } = await importReadonly(ctx)
    const sent = []
    const errors = []
    const acp = { list: () => [{ id: binding.paneId, status: 'idle' }], act: async (req) => { sent.push(req.text); return { ok: true } } }
    const ctxStub = {
      emit: (name, payload) => { if (name === 'agent/error') errors.push(payload.error) },
    }
    const agent = new FleetBridgedAgent({ ctx: ctxStub, session: entity, binding, bindingStore: ctx.bindingStore, eventMirror: ctx.eventMirror, acp })
    ctx.eventMirror.attachAgent(ro.sessionId, agent)
    const eventsBefore = entity.snapshotEvents().length

    agent.send('hello?')
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(sent, [], 'nothing reaches an agent')
    assert.equal(entity.snapshotEvents().length, eventsBefore, 'and nothing is written into the transcript')
    assert.equal(errors.length, 1)
    assert.equal(errors[0].message, READONLY_SEND_MESSAGE)
    assert.equal(errors[0].code, 'READONLY_COPY')
    assert.equal(agent.inbox.nextTurn.length, 0)

    const res = await ctx.importer.importHistory({ key: 'claude:sess-1', mode: 'continue', command: ctx.spec.command, args: ctx.spec.args, env: ctx.spec.env })
    assert.equal(res.ok, true)
    assert.equal(agent.binding.mode, 'live', 'the registered agent learned about the upgrade immediately')

    agent.send('now it works')
    await waitFor(() => sent.length === 1)
    assert.ok(sent[0].includes('now it works'))
    agent.dispose()
  })
})
