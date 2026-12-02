import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  DEFAULT_SYNC_PREFS,
  PRESET_TAGS,
  TAG_COLORS,
  batchUpdateWorkspaceSync,
  deleteSyncTag,
  hideWorkspaceSyncItem,
  loadWorkspaceSyncPrefs,
  normalizeSyncPrefs,
  resolveEffectiveTags,
  saveWorkspaceSyncPrefs,
  shouldShowPaneInWorkspace,
  unhideWorkspaceSyncItem,
  updateSessionMeta,
  updateWorkspaceMeta,
  upsertSyncTag,
} from '../lib/fleet/workspace-sync-prefs.js'
import { createApiRouter } from '../lib/api/router.js'
import { registerRoutes as registerWorkspaceSyncRoutes } from '../lib/api/routes/workspace-sync.js'
import { createWorkspaceSyncDomain } from '../src/sdk/domains/workspace-sync.js'
import { FixtureAdapter } from '../src/sdk/adapters/fixture.js'
import {
  acpModeToDshPermission,
  dshPermissionToAcpMode,
} from '../shared/contracts/mode-bridge.js'
import { FleetBridgeLlmAdapter } from '../lib/bridge/fleet-llm-adapter.js'
import { FleetBridgedAgent } from '../lib/bridge/fleet-bridged-agent.js'
import {
  SessionEventMirror,
  normalizeToolResultDiffs,
} from '../lib/bridge/session-event-mirror.js'
import {
  CheckpointEngine,
  parseStructuredGitDiff,
} from '../lib/fleet/checkpoint-engine.js'

const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

async function invokeRoute(router, { method = 'GET', url = '/', body = null } = {}) {
  const rawBody = body !== null ? JSON.stringify(body) : null
  const req = {
    method,
    url,
    headers: rawBody !== null
      ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(rawBody)) }
      : {},
    async *[Symbol.asyncIterator]() {
      if (rawBody !== null) yield Buffer.from(rawBody)
    },
  }
  let status = 200
  let responseBody = ''
  const res = {
    writeHead(code) { status = code },
    end(chunk = '') { responseBody += String(chunk) },
  }
  await router.dispatch(req, res, new URL(url, 'http://localhost').pathname)
  return { status, body: responseBody ? JSON.parse(responseBody) : null }
}

function createEventCtx() {
  const listeners = new Map()
  const emitted = []
  return {
    emitted,
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(fn)
      return () => { listeners.get(name)?.delete(fn) }
    },
    emit(name, ...args) {
      emitted.push({ name, args })
      for (const fn of [...(listeners.get(name) ?? [])]) fn(...args)
    },
  }
}

function createSimpleSession(id, ctx) {
  const events = []
  const session = {
    id,
    get seq() { return events.length },
    snapshotEvents() { return [...events] },
    append(type, data, opts) {
      const ev = { type, seq: events.length, time: Date.now(), data, ...(opts?.surfaceOp ? { surfaceOp: opts.surfaceOp } : {}) }
      events.push(ev)
      ctx.emit('session/event', session, ev)
      return ev.seq
    },
  }
  return session
}

describe('V22 Workspace Sync Prefs, Tags Inheritance & Filtering', () => {
  it('initializes 5 preset tags and respects explicit empty tags once tagsInitialized is true', () => {
    assert.equal(TAG_COLORS.length, 8)
    assert.equal(PRESET_TAGS.length, 5)
    assert.deepEqual(PRESET_TAGS.map((t) => t.id), ['core-dev', 'research', 'review', 'followup', 'archive-ref'])

    const fresh = normalizeSyncPrefs({})
    assert.equal(fresh.tagsInitialized, true)
    assert.equal(fresh.tags.length, 5)
    assert.equal(fresh.syncAcp, true)
    assert.equal(fresh.syncHerdr, true)
    assert.equal(fresh.statusFilter, 'all')
    assert.deepEqual(fresh.tagFilter, [])

    const intentionallyCleared = normalizeSyncPrefs({ tagsInitialized: true, tags: [] })
    assert.equal(intentionallyCleared.tagsInitialized, true)
    assert.deepEqual(intentionallyCleared.tags, [])
  })

  it('supports tag upsert, workspace inheritance to child sessions, and cascade delete', async (t) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v22-ws-prefs-'))
    t.after(() => fs.rm(tmpDir, { recursive: true, force: true }))
    const prefsPath = path.join(tmpDir, 'workspace-sync.json')
    const opts = { prefsPath }

    let prefs = await upsertSyncTag({ id: 'urgent', label: '紧急修复', color: 'rose' }, opts)
    assert.equal(prefs.tags.some((tag) => tag.id === 'urgent' && tag.color === 'rose'), true)

    await updateWorkspaceMeta('/repo/alpha', { tags: ['core-dev', 'urgent'], pinned: true, alias: 'Alpha 主库', note: '核心服务' }, opts)
    await updateSessionMeta('sess-1', { tags: ['review', 'urgent'], note: 'PR #42' }, opts)
    prefs = await saveWorkspaceSyncPrefs({ ...(await loadWorkspaceSyncPrefs(opts)), tagFilter: ['urgent', 'review'] }, opts)

    const effective = resolveEffectiveTags({ sessionId: 'sess-1', workspacePath: '/repo/alpha' }, prefs)
    assert.deepEqual(effective.map((x) => ({ id: x.id, inherited: x.inherited })), [
      { id: 'core-dev', inherited: true },
      { id: 'urgent', inherited: true },
      { id: 'review', inherited: false },
    ])

    // Cascade delete 'urgent' removes it from tags, workspaceMeta, sessionMeta, and tagFilter
    prefs = await deleteSyncTag('urgent', opts)
    assert.equal(prefs.tags.some((tag) => tag.id === 'urgent'), false)
    assert.deepEqual(prefs.workspaceMeta['/repo/alpha'].tags, ['core-dev'])
    assert.deepEqual(prefs.sessionMeta['sess-1'].tags, ['review'])
    assert.deepEqual(prefs.tagFilter, ['review'])
  })

  it('filters panes by syncAcp/syncHerdr, tagFilter (inherited + own), and statusFilter', () => {
    const now = 1_750_000_000_000
    const acpPane = {
      id: 'acp:codex-1',
      paneId: 'acp:codex-1',
      sessionId: 'fleet-acp-codex-1',
      runtime: 'acp',
      cwd: '/repo/alpha',
      status: 'working',
      lastActivityAt: now,
    }
    const herdrPane = {
      id: 'w1:p2',
      paneId: 'w1:p2',
      sessionId: 'fleet-herdr-w1-p2',
      runtime: 'herdr',
      cwd: '/repo/beta',
      status: 'blocked',
      lastActivityAt: now,
    }

    const basePrefs = normalizeSyncPrefs({
      ...DEFAULT_SYNC_PREFS,
      workspaceMeta: {
        '/repo/alpha': { tags: ['core-dev'], pinned: true },
      },
      sessionMeta: {
        'fleet-herdr-w1-p2': { tags: ['followup'], pinned: false },
      },
    })

    // syncAcp / syncHerdr independent switches
    assert.equal(shouldShowPaneInWorkspace(acpPane, { ...basePrefs, syncAcp: false }, now), false)
    assert.equal(shouldShowPaneInWorkspace(herdrPane, { ...basePrefs, syncAcp: false }, now), true)
    assert.equal(shouldShowPaneInWorkspace(herdrPane, { ...basePrefs, syncHerdr: false }, now), false)
    assert.equal(shouldShowPaneInWorkspace(acpPane, { ...basePrefs, syncHerdr: false }, now), true)

    // tagFilter matches both inherited ('core-dev') and own ('followup')
    assert.equal(shouldShowPaneInWorkspace(acpPane, { ...basePrefs, tagFilter: ['core-dev'] }, now), true)
    assert.equal(shouldShowPaneInWorkspace(herdrPane, { ...basePrefs, tagFilter: ['core-dev'] }, now), false)
    assert.equal(shouldShowPaneInWorkspace(herdrPane, { ...basePrefs, tagFilter: ['followup'] }, now), true)

    // statusFilter: working / blocked / pinned
    assert.equal(shouldShowPaneInWorkspace(acpPane, { ...basePrefs, statusFilter: 'working' }, now), true)
    assert.equal(shouldShowPaneInWorkspace(herdrPane, { ...basePrefs, statusFilter: 'working' }, now), false)
    assert.equal(shouldShowPaneInWorkspace(herdrPane, { ...basePrefs, statusFilter: 'blocked' }, now), true)
    assert.equal(shouldShowPaneInWorkspace(acpPane, { ...basePrefs, statusFilter: 'pinned' }, now), true)
    assert.equal(shouldShowPaneInWorkspace(herdrPane, { ...basePrefs, statusFilter: 'pinned' }, now), false)
  })

  it('stamps and clears hiddenAt on hide/unhide and supports all batch actions', async (t) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v22-ws-batch-'))
    t.after(() => fs.rm(tmpDir, { recursive: true, force: true }))
    const prefsPath = path.join(tmpDir, 'workspace-sync.json')
    const now = 1_750_000_123_000

    let prefs = await hideWorkspaceSyncItem({ kind: 'workspace', key: '/repo/a' }, { prefsPath, now })
    assert.deepEqual(prefs.hiddenWorkspaces, ['/repo/a'])
    assert.equal(prefs.workspaceMeta['/repo/a'].hiddenAt, now)

    prefs = await unhideWorkspaceSyncItem({ kind: 'workspace', key: '/repo/a' }, { prefsPath })
    assert.deepEqual(prefs.hiddenWorkspaces, [])
    assert.equal(prefs.workspaceMeta['/repo/a']?.hiddenAt, undefined)

    prefs = await batchUpdateWorkspaceSync(
      'tag',
      [{ kind: 'workspace', key: '/repo/a' }, { kind: 'session', key: 's-1' }],
      { tagIds: ['core-dev', 'review'] },
      { prefsPath, now },
    )
    assert.deepEqual(prefs.workspaceMeta['/repo/a'].tags, ['core-dev', 'review'])
    assert.deepEqual(prefs.sessionMeta['s-1'].tags, ['core-dev', 'review'])

    prefs = await batchUpdateWorkspaceSync('hide', [{ kind: 'workspace', key: '/repo/a' }], {}, { prefsPath, now })
    assert.equal(prefs.hiddenWorkspaces.includes('/repo/a'), true)
    assert.equal(prefs.workspaceMeta['/repo/a'].hiddenAt, now)

    prefs = await batchUpdateWorkspaceSync('whitelist-add', [{ kind: 'workspace', key: '/repo/a' }], {}, { prefsPath })
    assert.equal(prefs.includedWorkspaces.includes('/repo/a'), true)
  })
})

describe('V22 Workspace Sync HTTP Routes & SDK/Fixture Domain', () => {
  it('returns aggregated workspaceCatalog and enforces confirm + read-only policy on new routes', async (t) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v22-ws-routes-'))
    t.after(() => fs.rm(tmpDir, { recursive: true, force: true }))
    const prefsPath = path.join(tmpDir, 'workspace-sync.json')
    let writePolicy = 'all'
    let killedProcesses = 0

    const router = createApiRouter({
      routes: registerWorkspaceSyncRoutes({
        prefsPath,
        policy: () => ({ write: writePolicy }),
        service: {
          state: () => ({
            policy: { write: writePolicy },
            panes: [
              { id: 'w1:p1', paneId: 'w1:p1', sessionId: 'fleet-herdr-w1-p1', cwd: '/repo/alpha', status: 'blocked', agent: { kind: 'claude' }, lastActivityAt: 1_750_000_200_000 },
            ],
          }),
          kill() { killedProcesses += 1 },
        },
        workspaceSync: {
          hostAttached: true,
          async getBindings() {
            return [
              { sessionId: 'fleet-acp-codex-1', paneId: 'acp:codex-1', runtime: 'acp', workspacePath: '/repo/alpha', agentKind: 'codex', currentModelId: 'gpt-5.4', status: 'working', lastActivityAt: 1_750_000_500_000 },
            ]
          },
          async listWorkspaces() {
            return [{ path: '/repo/alpha', title: 'alpha' }]
          },
        },
      }),
    })

    // 1. Upsert tag + update workspace meta
    const tagRes = await invokeRoute(router, {
      method: 'POST',
      url: '/plugin/fleet/workspace-sync/tags',
      body: { action: 'upsert', tag: { id: 'release', label: '发版', color: 'emerald' } },
    })
    assert.equal(tagRes.status, 200)
    assert.equal(tagRes.body.prefs.tags.some((x) => x.id === 'release'), true)

    const metaRes = await invokeRoute(router, {
      method: 'POST',
      url: '/plugin/fleet/workspace-sync/meta',
      body: { kind: 'workspace', key: '/repo/alpha', patch: { tags: ['release'], pinned: true, alias: 'Alpha' } },
    })
    assert.equal(metaRes.status, 200)

    // 2. Batch hide requires confirm: true
    const noConfirm = await invokeRoute(router, {
      method: 'POST',
      url: '/plugin/fleet/workspace-sync/batch',
      body: { action: 'hide', items: [{ kind: 'workspace', key: '/repo/alpha' }] },
    })
    assert.equal(noConfirm.status, 400)

    const batchOk = await invokeRoute(router, {
      method: 'POST',
      url: '/plugin/fleet/workspace-sync/batch',
      body: { confirm: true, action: 'hide', items: [{ kind: 'workspace', key: '/repo/alpha' }] },
    })
    assert.equal(batchOk.status, 200)
    assert.equal(killedProcesses, 0, 'hiding workspace must never kill any process')

    // 3. GET /bindings returns enriched workspaceCatalog
    const bindingsRes = await invokeRoute(router, { method: 'GET', url: '/plugin/fleet/workspace-sync/bindings' })
    assert.equal(bindingsRes.status, 200)
    assert.equal(bindingsRes.body.workspaceCatalog.length, 1)
    const ws = bindingsRes.body.workspaceCatalog[0]
    assert.equal(ws.path, '/repo/alpha')
    assert.equal(ws.alias, 'Alpha')
    assert.equal(ws.pinned, true)
    assert.equal(ws.hidden, true)
    assert.equal(ws.acpCount, 1)
    assert.equal(ws.herdrCount, 1)
    assert.equal(ws.activeCount, 1)
    assert.equal(ws.blockedCount, 1)
    assert.equal(ws.sessions.length, 2)
    assert.equal(ws.sessions[0].effectiveTags.some((tag) => tag.id === 'release' && tag.inherited === true), true)

    // 4. Read-only policy blocks writes with 403
    writePolicy = 'read-only'
    const denied = await invokeRoute(router, {
      method: 'POST',
      url: '/plugin/fleet/workspace-sync/tags',
      body: { action: 'delete', tagId: 'release' },
    })
    assert.equal(denied.status, 403)
  })

  it('exposes new workspace-sync domain methods backed by FixtureAdapter', async () => {
    const adapter = new FixtureAdapter({ scenario: 'busy' })
    const wsDomain = createWorkspaceSyncDomain(adapter)

    const saved = await wsDomain.saveWorkspaceTag({ id: 'qa', label: '验收', color: 'teal' })
    assert.equal(saved.ok, true)
    assert.equal(saved.prefs.tags.some((t) => t.id === 'qa'), true)

    const meta = await wsDomain.updateWorkspaceMeta('workspace', '~/demo/work/dsh-fleet', { tags: ['qa'], pinned: true })
    assert.equal(meta.ok, true)

    const bindings = await wsDomain.getBindings()
    assert.equal(bindings.ok, true)
    assert.ok(Array.isArray(bindings.workspaceCatalog))
    assert.ok(bindings.workspaceCatalog.length >= 1)

    const batched = await wsDomain.batchWorkspaceSync({
      action: 'pin',
      items: [{ kind: 'workspace', key: '~/demo/work/dsh-fleet' }],
    })
    assert.equal(batched.ok, true)

    const deleted = await wsDomain.deleteWorkspaceTag('qa')
    assert.equal(deleted.ok, true)
    assert.equal(deleted.prefs.tags.some((t) => t.id === 'qa'), false)
  })
})

describe('V22 Protocol: Codex 4-Mode Mapping, Reasoning Sync & Native Chat Diff Unlock', () => {
  it('maps Codex ACP 4 modes 1:1 with official DSH PermissionSelect presets', () => {
    const codex4Modes = [
      { value: 'read-only', label: 'Read-only' },
      { value: 'workspace-access', label: 'Workspace access' },
      { value: 'auto-review', label: 'Auto review' },
      { value: 'full-access', label: 'Full access' },
    ]
    assert.equal(dshPermissionToAcpMode({ preset: 'read-only', providerRoute: 'acp-codex', availableModes: codex4Modes }), 'read-only')
    assert.equal(dshPermissionToAcpMode({ preset: 'workspace-write', providerRoute: 'acp-codex', availableModes: codex4Modes }), 'workspace-access')
    assert.equal(dshPermissionToAcpMode({ preset: 'auto', providerRoute: 'acp-codex', availableModes: codex4Modes }), 'auto-review')
    assert.equal(dshPermissionToAcpMode({ preset: 'danger-full-access', providerRoute: 'acp-codex', availableModes: codex4Modes }), 'full-access')

    assert.deepEqual(acpModeToDshPermission({ modeId: 'read-only' }), { preset: 'read-only', planActive: false })
    assert.deepEqual(acpModeToDshPermission({ modeId: 'workspace-access' }), { preset: 'workspace-write', planActive: false })
    assert.deepEqual(acpModeToDshPermission({ modeId: 'auto-review' }), { preset: 'auto', planActive: false })
    assert.deepEqual(acpModeToDshPermission({ modeId: 'full-access' }), { preset: 'danger-full-access', planActive: false })
    assert.deepEqual(acpModeToDshPermission({ modeLabel: 'Workspace access' }), { preset: 'workspace-write', planActive: false })
    assert.deepEqual(acpModeToDshPermission({ modeLabel: 'Auto review' }), { preset: 'auto', planActive: false })
  })

  it('preserves model reasoning metadata in FleetBridgeLlmAdapter and syncs thoughtLevel <-> reasoningEffort', async () => {
    const ctx = createEventCtx()
    const llmAdapter = new FleetBridgeLlmAdapter({ ctx })
    llmAdapter.noteDiscoveredModels(
      'acp-codex',
      [{
        id: 'gpt-5.4',
        name: 'GPT-5.4',
        reasoning: { defaultEffort: 'high', efforts: ['low', 'medium', 'high', 'xhigh'] },
      }],
      { activeModelId: 'gpt-5.4' },
    )

    const listed = await llmAdapter.listModels('acp-codex')
    assert.deepEqual(listed[0].reasoning, { defaultEffort: 'high', efforts: ['low', 'medium', 'high', 'xhigh'] })
    const resolved = await llmAdapter.resolveModel('acp-codex', 'gpt-5.4')
    assert.deepEqual(resolved.reasoning, { defaultEffort: 'high', efforts: ['low', 'medium', 'high', 'xhigh'] })

    const session = createSimpleSession('fleet-acp-codex-effort', ctx)
    const configCalls = []
    const agent = new FleetBridgedAgent({
      ctx,
      session,
      binding: { sessionId: session.id, runtime: 'acp', paneId: 'codex-effort', agentKind: 'codex', running: true },
      acp: {
        async setSessionConfig(id, payload) {
          configCalls.push({ id, ...payload })
          return { ok: true }
        },
      },
      llmAdapter,
      runtimeMeta: { currentModelId: 'gpt-5.4' },
    })

    agent.model.select({ provider: 'acp-codex', model: 'gpt-5.4', reasoningEffort: 'xhigh' })
    await flushMicrotasks()
    assert.deepEqual(configCalls.at(-1), { id: 'codex-effort', modelId: 'gpt-5.4', thoughtLevel: 'xhigh' })

    const beforeReverse = configCalls.length
    await agent.handleAcpModeOrConfigUpdate({ currentThoughtLevel: 'medium' })
    await flushMicrotasks()
    assert.equal(configCalls.length, beforeReverse)
    assert.equal(agent.model.current().reasoningEffort, 'medium')
    const lastModelEvent = [...session.snapshotEvents()].reverse().find((e) => e.type === 'model/selection')
    assert.equal(lastModelEvent?.data?.reasoningEffort, 'medium')
  })

  it('normalizes tool-result diffs into official DSH meta.diffs on both live and historical events', async () => {
    const fromSingle = normalizeToolResultDiffs({ path: 'src/a.js', oldText: 'const a = 1\n', newText: 'const a = 2\n' })
    assert.deepEqual(fromSingle, [{ path: 'src/a.js', oldText: 'const a = 1\n', newText: 'const a = 2\n' }])

    const fromPatch = normalizeToolResultDiffs(
      '--- a/src/b.js\n+++ b/src/b.js\n@@ -1,2 +1,2 @@\n-old\n+new\n ctx\n',
      'src/b.js',
    )
    assert.deepEqual(fromPatch, [{ path: 'src/b.js', oldText: 'old\nctx', newText: 'new\nctx' }])

    const ctx = createEventCtx()
    const session = createSimpleSession('fleet-acp-diff-unlock', ctx)
    const mirror = new SessionEventMirror({ ctx })
    const binding = { sessionId: session.id, runtime: 'acp', paneId: 'acp:diff-1', agentKind: 'codex' }
    await mirror.ensureSessionMirrored({ session, binding })

    // Live tool-result with diff
    await mirror.handleAcpStreamEvent({
      type: 'tool-result',
      sessionId: session.id,
      data: {
        callId: 'c-live-1',
        name: 'edit_file',
        path: 'src/app.js',
        diff: { path: 'src/app.js', oldText: 'foo', newText: 'bar' },
      },
    })
    const liveTr = session.snapshotEvents().find((e) => e.type === 'tool/result' && e.data?.meta?.callId === 'c-live-1')
    assert.ok(liveTr)
    assert.deepEqual(liveTr.data.meta.diffs, [{ path: 'src/app.js', oldText: 'foo', newText: 'bar' }])
    assert.deepEqual(liveTr.data.meta.diff, { path: 'src/app.js', oldText: 'foo', newText: 'bar' })

    // Historical ACP frame with diff
    const histSession = createSimpleSession('fleet-acp-diff-hist', ctx)
    await mirror.ensureSessionMirrored({ session: histSession, binding: { sessionId: histSession.id, runtime: 'acp', paneId: 'acp:diff-2', agentKind: 'codex' } })
    await mirror.syncAcpHistory(histSession.id, {
      session: histSession,
      frames: [
        { id: 'f-1', kind: 'user', text: 'update file', at: 1000 },
        { id: 'f-2', kind: 'diff', callId: 'c-hist-1', path: 'README.md', diff: { path: 'README.md', oldText: null, newText: '# Hi\n' }, at: 1001 },
      ],
    })
    const histTr = histSession.snapshotEvents().find((e) => e.type === 'tool/result' && e.data?.meta?.callId === 'c-hist-1')
    assert.ok(histTr)
    assert.deepEqual(histTr.data.meta.diffs, [{ path: 'README.md', oldText: null, newText: '# Hi\n' }])
  })
})

describe('V22 Structured Checkpoint Diff', () => {
  it('parses unified git diff into structuredFiles with hunks, line numbers, statuses, and binary flag', () => {
    const sample = [
      'diff --git a/src/hello.js b/src/hello.js',
      'index 1111111..2222222 100644',
      '--- a/src/hello.js',
      '+++ b/src/hello.js',
      '@@ -1,3 +1,3 @@',
      ' const a = 1',
      '-const b = 2',
      '+const b = 3',
      ' export { a, b }',
      'diff --git a/assets/logo.png b/assets/logo.png',
      'new file mode 100644',
      'Binary files /dev/null and b/assets/logo.png differ',
      '',
    ].join('\n')

    const parsed = parseStructuredGitDiff(sample)
    assert.equal(parsed.length, 2)
    assert.equal(parsed[0].path, 'src/hello.js')
    assert.equal(parsed[0].status, 'M')
    assert.equal(parsed[0].added, 1)
    assert.equal(parsed[0].removed, 1)
    assert.equal(parsed[0].isBinary, false)
    assert.equal(parsed[0].hunks.length, 1)
    assert.deepEqual(parsed[0].hunks[0].lines, [
      { type: 'ctx', oldNum: 1, newNum: 1, text: 'const a = 1' },
      { type: 'del', oldNum: 2, newNum: null, text: 'const b = 2' },
      { type: 'add', oldNum: null, newNum: 2, text: 'const b = 3' },
      { type: 'ctx', oldNum: 3, newNum: 3, text: 'export { a, b }' },
    ])

    assert.equal(parsed[1].path, 'assets/logo.png')
    assert.equal(parsed[1].status, 'A')
    assert.equal(parsed[1].isBinary, true)
  })

  it('returns structuredFiles from CheckpointEngine.diffCheckpoint against working-tree and another checkpoint', async (t) => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'v22-cp-diff-'))
    const repoDir = path.join(tmpRoot, 'repo')
    await fs.mkdir(repoDir, { recursive: true })
    t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }))
    const git = (args) => execFileSync('git', args, { cwd: repoDir, stdio: 'pipe' })
    git(['init'])
    git(['config', 'user.email', 'test@example.com'])
    git(['config', 'user.name', 'Test'])
    await fs.writeFile(path.join(repoDir, 'app.js'), 'line1\nline2\n', 'utf8')
    git(['add', 'app.js'])
    git(['commit', '-m', 'init'])

    const engine = new CheckpointEngine({ checkpointsPath: path.join(tmpRoot, 'checkpoints.json') })
    const cp1 = await engine.createCheckpoint({ cwd: repoDir, label: 'base' })
    assert.equal(cp1.ok, true)

    await fs.writeFile(path.join(repoDir, 'app.js'), 'line1\nline2-changed\nline3\n', 'utf8')
    const cp2 = await engine.createCheckpoint({ cwd: repoDir, label: 'after-edit' })
    assert.equal(cp2.ok, true)

    const diffVsCp2 = await engine.diffCheckpoint(cp1.checkpoint.id, { against: cp2.checkpoint.id })
    assert.equal(diffVsCp2.ok, true)
    assert.ok(Array.isArray(diffVsCp2.structuredFiles))
    assert.equal(diffVsCp2.structuredFiles.length, 1)
    assert.equal(diffVsCp2.structuredFiles[0].path, 'app.js')
    assert.equal(diffVsCp2.structuredFiles[0].added, 2)
    assert.equal(diffVsCp2.structuredFiles[0].removed, 1)

    const diffVsWorking = await engine.diffCheckpoint(cp1.checkpoint.id, { against: 'working-tree' })
    assert.equal(diffVsWorking.ok, true)
    assert.equal(diffVsWorking.structuredFiles.length, 1)
    assert.equal(diffVsWorking.structuredFiles[0].path, 'app.js')
  })
})
