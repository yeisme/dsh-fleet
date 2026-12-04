/**
 * V26 ACP track: session titles. agent `session_info_update` > imported native title > first user message
 * (one line, ~24 chars) > engine label, and never over a title the user renamed.
 */
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  SessionEventMirror,
  TITLE_SOURCE_RANK,
  decideSessionTitle,
  deriveTitleFromUserText,
  isOpaqueSessionTitle,
  titleSourceOfLegacyBinding,
} from '../lib/bridge/session-event-mirror.js'
import {
  attachDshWorkspaceSync,
  bindingSessionId,
  createBindingStore,
  reconcileHerdrToDshWorkspaces,
} from '../lib/bridge/dsh-workspace-sync.js'
import { AcpHistoryImporter, engineLabelForHistory } from '../lib/bridge/acp-history-import.js'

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

const waitFor = async (predicate, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** The smallest host that the title paths touch: sessions with `session/event` dispatch, a workspace registry, ctx.on. */
function createHost() {
  const listeners = new Map()
  const emit = (name, ...args) => { for (const fn of [...(listeners.get(name) ?? [])]) fn(...args) }
  const sessionsMap = new Map()
  const workspaces = new Map()
  const makeSession = (id, meta = {}) => {
    const events = []
    const session = {
      id,
      meta,
      get seq() { return events.length },
      snapshotEvents() { return [...events] },
      append(type, data) {
        const event = { type, seq: events.length, data }
        events.push(event)
        emit('session/event', session, event)
        return events.length - 1
      },
    }
    return session
  }
  const sessions = {
    get: (id) => sessionsMap.get(String(id)) ?? null,
    create(id, opts = {}) {
      if (!sessionsMap.has(id)) sessionsMap.set(id, makeSession(id, opts.meta ?? {}))
      return sessionsMap.get(id)
    },
  }
  const workspaceRegistry = {
    archivedSessionIds: [],
    list: () => [...workspaces.values()],
    create(wsPath, title) {
      for (const ws of workspaces.values()) if (ws.path === wsPath) return ws
      const ws = {
        id: `ws-${workspaces.size + 1}`,
        path: wsPath,
        title: title || path.basename(wsPath),
        sessionIds: [],
        attachSession(sid) { if (!ws.sessionIds.includes(sid)) ws.sessionIds.push(sid) },
        detachSession(sid) { ws.sessionIds = ws.sessionIds.filter((s) => s !== sid) },
      }
      workspaces.set(ws.id, ws)
      return ws
    },
    archiveSession() {},
    unarchiveSession() {},
  }
  const ctx = {
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(fn)
      return () => listeners.get(name)?.delete(fn)
    },
    emit,
    inject(deps, cb) {
      const scope = { workspaceRegistry, sessions }
      return deps.every((dep) => dep in scope) ? cb(scope) : () => {}
    },
  }
  return { ctx, sessions, workspaceRegistry, makeSession }
}

const titleEvents = (session) => session.snapshotEvents().filter((e) => e.type === 'session/title').map((e) => e.data.title)

describe('V26 session titles: pure arbitration', () => {
  it('ranks agent > import > first-message > engine and protects user', () => {
    assert.deepEqual(
      Object.keys(TITLE_SOURCE_RANK).sort((a, b) => TITLE_SOURCE_RANK[a] - TITLE_SOURCE_RANK[b]),
      ['engine', 'first-message', 'import', 'agent', 'user'],
    )
    const e = { title: 'OpenCode (ACP)', source: 'engine' }
    const fm = decideSessionTitle(e, { title: 'Fix the login bug', source: 'first-message' })
    assert.deepEqual([fm.title, fm.source, fm.changed], ['Fix the login bug', 'first-message', true])
    const imp = decideSessionTitle(fm, { title: 'Auth rewrite', source: 'import' })
    assert.deepEqual([imp.title, imp.source], ['Auth rewrite', 'import'])
    const agent = decideSessionTitle(imp, { title: 'Refactor auth middleware', source: 'agent' })
    assert.deepEqual([agent.title, agent.source], ['Refactor auth middleware', 'agent'])
    // lower sources never win back
    assert.equal(decideSessionTitle(agent, { title: 'x y z', source: 'import' }).changed, false)
    assert.equal(decideSessionTitle(agent, { title: 'x y z', source: 'first-message' }).changed, false)
    assert.equal(decideSessionTitle(agent, { title: 'OpenCode (ACP)', source: 'engine' }).changed, false)
    // an agent retitling itself replaces its own earlier title
    const retitled = decideSessionTitle(agent, { title: 'Refactor auth, round 2', source: 'agent' })
    assert.equal(retitled.title, 'Refactor auth, round 2')
    assert.equal(retitled.titleChanged, true)
  })

  it('never overwrites a user rename, and ignores empty or opaque candidates', () => {
    const user = { title: 'My own name', source: 'user' }
    for (const source of ['engine', 'first-message', 'import', 'agent', 'user']) {
      const out = decideSessionTitle(user, { title: 'Anything', source })
      assert.equal(out.changed, false, `${source} must not replace a user title`)
      assert.equal(out.title, 'My own name')
    }
    assert.equal(decideSessionTitle({ title: 'Real', source: 'engine' }, { title: '', source: 'agent' }).changed, false)
    assert.equal(decideSessionTitle({ title: 'Real', source: 'engine' }, { title: '1f0c2f4a-1b2c-4d5e-8f90-123456789abc', source: 'agent' }).changed, false)
    assert.equal(decideSessionTitle(null, { title: 'First', source: 'engine' }).title, 'First')
  })

  it('an identical title with a better source updates the source without a new visible title', () => {
    const out = decideSessionTitle({ title: 'Fix auth', source: 'first-message' }, { title: 'Fix auth', source: 'agent' })
    assert.equal(out.changed, true)
    assert.equal(out.titleChanged, false)
    assert.equal(out.source, 'agent')
  })

  it('derives a one-line title of about 24 characters, CJK safe', () => {
    assert.equal(deriveTitleFromUserText('Fix the login bug'), 'Fix the login bug')
    assert.equal(deriveTitleFromUserText('\n\n  Fix   the\tlogin bug please\nsecond line'), 'Fix the login bug please')
    const long = deriveTitleFromUserText('Please refactor the entire authentication middleware and add tests')
    assert.equal([...long].length, 25, '24 characters and an ellipsis')
    assert.ok(long.endsWith('…'))
    const cjk = deriveTitleFromUserText('请帮我把认证中间件整体重构一下并且补充完整的单元测试以及文档说明')
    assert.equal([...cjk].length, 25)
    assert.equal(deriveTitleFromUserText('   '), '')
    assert.equal(deriveTitleFromUserText('[Attachments]'), '')
    assert.equal(deriveTitleFromUserText('# Heading text'), 'Heading text')
  })

  it('recognises opaque titles: empty, native id, uuid, long hex, claude (<uuid>), rollout names', () => {
    for (const bad of ['', '   ', '1f0c2f4a-1b2c-4d5e-8f90-123456789abc', 'abcdef0123456789abcdef', 'claude (1f0c2f4a-1b2c-4d5e-8f90-123456789abc)', 'rollout-2026-12-01T00-00-00-abc']) {
      assert.equal(isOpaqueSessionTitle(bad), true, JSON.stringify(bad))
    }
    assert.equal(isOpaqueSessionTitle('sess-1', 'sess-1'), true)
    for (const good of ['Fix auth', '修复登录', 'v2 migration plan', 'claude code review']) {
      assert.equal(isOpaqueSessionTitle(good), false, good)
    }
  })

  it('classifies a legacy binding: the engine label stays replaceable, anything else is treated as a rename', () => {
    assert.equal(titleSourceOfLegacyBinding({ title: 'OpenCode (ACP)' }, 'OpenCode (ACP)'), 'engine')
    assert.equal(titleSourceOfLegacyBinding({ title: 'My project chat' }, 'OpenCode (ACP)'), 'user')
    assert.equal(titleSourceOfLegacyBinding({ title: 'x', titleSource: 'agent' }, 'OpenCode (ACP)'), 'agent')
    assert.equal(titleSourceOfLegacyBinding({ title: '' }, 'OpenCode (ACP)'), null)
  })
})

describe('V26 session titles: the mirror', () => {
  const setup = async ({ title = 'OpenCode (ACP)', titleSource = 'engine' } = {}) => {
    const root = makeTempDir('v26-title-mirror-')
    const host = createHost()
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    const mirror = new SessionEventMirror({ ctx: host.ctx, sessions: host.sessions, bindingStore })
    disposables.push(() => mirror.dispose())
    const sessionId = 'fleet-acp-opencode-1'
    const session = host.sessions.create(sessionId, { cwd: root })
    const binding = await bindingStore.set({
      sessionId, runtime: 'acp', paneId: 'opencode-1', cwd: root, agentKind: 'opencode', title, titleSource, mode: 'live',
    })
    await mirror.ensureSessionMirrored({ session, binding, title })
    return { host, bindingStore, mirror, sessionId, session, root }
  }

  it('seeds the engine label, then an agent session_info_update retitles the session (binding and DSH)', async () => {
    const { mirror, bindingStore, sessionId, session } = await setup()
    assert.deepEqual(titleEvents(session), ['OpenCode (ACP)'])

    await mirror.handleAcpStreamEvent({ sessionId, type: 'session-info', data: { title: 'Fix the login redirect loop' } })
    const binding = await bindingStore.get(sessionId)
    assert.equal(binding.title, 'Fix the login redirect loop')
    assert.equal(binding.titleSource, 'agent')
    assert.deepEqual(titleEvents(session), ['OpenCode (ACP)', 'Fix the login redirect loop'])

    // the same title again is a no-op (no duplicate session/title)
    await mirror.handleAcpStreamEvent({ sessionId, type: 'session-info', data: { title: 'Fix the login redirect loop' } })
    assert.equal(titleEvents(session).length, 2)
    // a newer agent title replaces it
    await mirror.handleAcpStreamEvent({ sessionId, type: 'session-info', data: { title: 'Fix login, then add tests' } })
    assert.equal((await bindingStore.get(sessionId)).title, 'Fix login, then add tests')
  })

  it('never overwrites a title the user renamed, whatever the agent says', async () => {
    const { mirror, bindingStore, sessionId, session } = await setup({ title: 'My name', titleSource: 'user' })
    await mirror.handleAcpStreamEvent({ sessionId, type: 'session-info', data: { title: 'Agent wants this' } })
    const binding = await bindingStore.get(sessionId)
    assert.equal(binding.title, 'My name')
    assert.equal(binding.titleSource, 'user')
    assert.equal(titleEvents(session).includes('Agent wants this'), false)
  })

  it('reads the binding store, not its cache: a rename that landed there (reverse sync) is still protected', async () => {
    const { mirror, bindingStore, sessionId, session } = await setup()
    await bindingStore.update(sessionId, { title: 'Renamed in the sidebar', titleSource: 'user' })
    await mirror.handleAcpStreamEvent({ sessionId, type: 'session-info', data: { title: 'Agent wants this' } })
    assert.equal((await bindingStore.get(sessionId)).title, 'Renamed in the sidebar')
    assert.equal(titleEvents(session).includes('Agent wants this'), false)
  })

  it('the first user message names a session that only has an engine label; the second does not retitle it', async () => {
    const { mirror, bindingStore, sessionId } = await setup()
    await mirror.recordLocalUserPrompt(sessionId, {
      id: 'm1', role: 'user', content: [{ type: 'text', text: 'Please refactor the entire authentication middleware\nand add tests' }], source: { kind: 'user' },
    })
    await waitFor(async () => (await bindingStore.get(sessionId)).titleSource === 'first-message')
    const named = await bindingStore.get(sessionId)
    assert.equal(named.title, 'Please refactor the enti…')
    assert.equal([...named.title].length, 25)

    await mirror.recordLocalUserPrompt(sessionId, {
      id: 'm2', role: 'user', content: [{ type: 'text', text: 'Now something completely different' }], source: { kind: 'user' },
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal((await bindingStore.get(sessionId)).title, named.title)
  })

  it('an agent title outranks the first-message title that came before it', async () => {
    const { mirror, bindingStore, sessionId } = await setup()
    await mirror.recordLocalUserPrompt(sessionId, {
      id: 'm1', role: 'user', content: [{ type: 'text', text: 'help me with auth' }], source: { kind: 'user' },
    })
    await waitFor(async () => (await bindingStore.get(sessionId)).titleSource === 'first-message')
    await mirror.handleAcpStreamEvent({ sessionId, type: 'session-info', data: { title: 'Auth hardening' } })
    const binding = await bindingStore.get(sessionId)
    assert.equal(binding.title, 'Auth hardening')
    assert.equal(binding.titleSource, 'agent')
  })
})

describe('V26 session titles: reconcile and reverse rename sync', () => {
  const makeAcpItem = (root, over = {}) => ({
    id: 'opencode-xyz',
    cwd: root,
    status: 'idle',
    running: true,
    agentKind: 'opencode',
    title: 'OpenCode (ACP)',
    agent: { kind: 'opencode', display: 'OpenCode (ACP)' },
    lastActivityAt: Date.now(),
    ...over,
  })

  const setup = (acpSessions) => {
    const root = makeTempDir('v26-title-sync-')
    const repo = path.join(root, 'my-project')
    fs.mkdirSync(repo, { recursive: true })
    const host = createHost()
    let items = acpSessions(repo)
    const sync = attachDshWorkspaceSync(host.ctx, {
      acpSessions: () => items,
      bindingsPath: path.join(root, 'bindings.json'),
      prefsPath: path.join(root, 'prefs.json'),
      migrationJournalPath: path.join(root, 'migration.json'),
      historyDir: path.join(root, 'acp-history'),
      autoStart: false,
      seedModelSelection: true,
      home: root,
    })
    disposables.push(() => sync.dispose())
    return { root, repo, host, sync, setItems: (next) => { items = next }, sessionId: bindingSessionId('acp', 'opencode-xyz') }
  }

  it('prefers the agent title over the engine label from the very first reconcile', async () => {
    const t = setup((repo) => [makeAcpItem(repo, { title: 'Fix login redirect loop' })])
    await t.sync.reconcile({ force: true })
    const binding = await t.sync.bindingStore.get(t.sessionId)
    assert.equal(binding.title, 'Fix login redirect loop')
    assert.equal(binding.titleSource, 'agent')
    assert.deepEqual(titleEvents(t.host.sessions.get(t.sessionId)), ['Fix login redirect loop'])
  })

  it('titles stay stable across reconciles, an agent retitle reaches the DSH session once, and the engine label never wins back', async () => {
    const t = setup((repo) => [makeAcpItem(repo)])
    await t.sync.reconcile({ force: true })
    const session = t.host.sessions.get(t.sessionId)
    assert.deepEqual(titleEvents(session), ['OpenCode (ACP)'])
    assert.equal((await t.sync.bindingStore.get(t.sessionId)).titleSource, 'engine')

    t.setItems([makeAcpItem(t.repo, { title: 'Port the importer to async jobs' })])
    await t.sync.reconcile({ force: true })
    assert.deepEqual(titleEvents(session), ['OpenCode (ACP)', 'Port the importer to async jobs'])
    await t.sync.reconcile({ force: true })
    assert.equal(titleEvents(session).length, 2, 'a stable title costs no new session/title')

    // the pane falls back to its engine label: the agent title is kept
    t.setItems([makeAcpItem(t.repo)])
    await t.sync.reconcile({ force: true })
    assert.equal((await t.sync.bindingStore.get(t.sessionId)).title, 'Port the importer to async jobs')
    assert.equal(titleEvents(session).length, 2)
  })

  it('a rename done in the DSH sidebar is protected from every later reconcile', async () => {
    const t = setup((repo) => [makeAcpItem(repo)])
    await t.sync.reconcile({ force: true })
    const session = t.host.sessions.get(t.sessionId)

    session.append('session/title', { title: 'My own name', messageSeqs: [], source: { kind: 'user' } })
    await waitFor(async () => (await t.sync.bindingStore.get(t.sessionId)).titleSource === 'user')
    assert.equal((await t.sync.bindingStore.get(t.sessionId)).title, 'My own name')

    t.setItems([makeAcpItem(t.repo, { title: 'Agent suggests something else' })])
    await t.sync.reconcile({ force: true })
    const binding = await t.sync.bindingStore.get(t.sessionId)
    assert.equal(binding.title, 'My own name')
    assert.equal(binding.titleSource, 'user')
    assert.equal(titleEvents(session).includes('Agent suggests something else'), false)
  })

  it('our own title writes are not mistaken for renames by the reverse sync', async () => {
    const t = setup((repo) => [makeAcpItem(repo)])
    await t.sync.reconcile({ force: true })
    t.setItems([makeAcpItem(t.repo, { title: 'Agent title' })])
    await t.sync.reconcile({ force: true })
    await new Promise((resolve) => setTimeout(resolve, 40))
    const binding = await t.sync.bindingStore.get(t.sessionId)
    assert.equal(binding.title, 'Agent title')
    assert.equal(binding.titleSource, 'agent', 'still an agent title, not a user rename')
  })

  it('classifies pre-V26 bindings once: the engine label stays improvable, a custom title is protected', async () => {
    const root = makeTempDir('v26-title-legacy-')
    const repo = path.join(root, 'proj')
    fs.mkdirSync(repo, { recursive: true })
    const host = createHost()
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    const idA = bindingSessionId('acp', 'legacy-a')
    const idB = bindingSessionId('acp', 'legacy-b')
    for (const [id, raw, title] of [[idA, 'legacy-a', 'OpenCode (ACP)'], [idB, 'legacy-b', 'Hand-written name']]) {
      await bindingStore.set({ sessionId: id, runtime: 'acp', paneId: raw, origin: 'user', pinned: true, title, mode: 'live', cwd: repo, workspacePath: repo })
    }
    const item = (raw, title) => ({
      id: raw, cwd: repo, status: 'idle', running: true, agentKind: 'opencode', title, agent: { kind: 'opencode', display: 'OpenCode (ACP)' }, lastActivityAt: Date.now(),
    })
    await reconcileHerdrToDshWorkspaces({
      acpSessions: [item('legacy-a', 'Agent made this'), item('legacy-b', 'Agent made that')],
      prefs: {},
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      home: root,
    })
    const a = await bindingStore.get(idA)
    const b = await bindingStore.get(idB)
    assert.equal(a.title, 'Agent made this', 'a legacy engine-label title is improvable')
    assert.equal(a.titleSource, 'agent')
    assert.equal(b.title, 'Hand-written name', 'a legacy custom title is assumed to be a rename')
    assert.equal(b.titleSource, 'user')
  })
})

describe('V26 session titles: imported conversations', () => {
  const makeImporter = (entries) => {
    const root = makeTempDir('v26-title-import-')
    const host = createHost()
    const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
    const eventMirror = new SessionEventMirror({ ctx: host.ctx, sessions: host.sessions, bindingStore })
    disposables.push(() => eventMirror.dispose())
    const importer = new AcpHistoryImporter({
      disableSqlite: true, bindingStore, sessions: host.sessions, workspaceRegistry: host.workspaceRegistry, eventMirror, home: root,
    })
    disposables.push(() => importer.dispose())
    importer.historyIndex.upsertBatch(entries.map((e) => ({ engine: 'codex', cwd: root, projectRoot: root, ...e, key: `codex:${e.nativeSessionId}` })))
    return { root, host, bindingStore, importer }
  }

  it('uses the native title when it is meaningful and writes it as the session title', async () => {
    const { importer, host, bindingStore } = makeImporter([{ nativeSessionId: 'a1', title: 'Migrate billing to v2', lastUser: 'unrelated' }])
    const res = await importer.importHistory({ key: 'codex:a1', mode: 'readonly' })
    const binding = await bindingStore.get(res.sessionId)
    assert.equal(binding.title, 'Migrate billing to v2')
    assert.equal(binding.titleSource, 'import')
    assert.deepEqual(titleEvents(host.sessions.get(res.sessionId)), ['Migrate billing to v2'])
  })

  it('humanises a UUID title with the first user message, and falls back to the engine label', async () => {
    const { importer, host, bindingStore } = makeImporter([
      { nativeSessionId: 'b2', title: '1f0c2f4a-1b2c-4d5e-8f90-123456789abc', lastUser: 'Build flaky on CI?\nSecond line' },
      { nativeSessionId: 'c3', title: 'c3', lastUser: '' },
    ])
    const a = await importer.importHistory({ key: 'codex:b2', mode: 'readonly' })
    const b = await bindingStore.get(a.sessionId)
    assert.equal(b.title, 'Build flaky on CI?')
    assert.equal(b.titleSource, 'first-message')
    assert.deepEqual(titleEvents(host.sessions.get(a.sessionId)), ['Build flaky on CI?'])

    const c = await importer.importHistory({ key: 'codex:c3', mode: 'readonly' })
    const bc = await bindingStore.get(c.sessionId)
    assert.equal(bc.title, 'Codex')
    assert.equal(bc.titleSource, 'engine')
  })

  it('names the engine for the last-resort title', () => {
    assert.equal(engineLabelForHistory('claude'), 'Claude Code')
    assert.equal(engineLabelForHistory('codex'), 'Codex')
    assert.equal(engineLabelForHistory('weird'), 'Weird')
  })
})
