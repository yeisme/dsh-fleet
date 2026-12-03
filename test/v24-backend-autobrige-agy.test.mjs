import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

import { attachDshWorkspaceSync, createBindingStore } from '../lib/bridge/dsh-workspace-sync.js'
import { SessionEventMirror } from '../lib/bridge/session-event-mirror.js'
import { registerRoutes as registerWorkspaceSyncRoutes } from '../lib/api/routes/workspace-sync.js'
import { locate } from '../lib/transcripts/locate.js'
import { createFleetApiClient } from '../src/sdk/fleet-api-client.js'
import { HttpAdapter } from '../src/sdk/adapters/http.js'
import { FixtureAdapter } from '../src/sdk/adapters/fixture.js'

const require = createRequire(import.meta.url)

function makeFakeSession(id, meta = {}) {
  const events = []
  return {
    id,
    meta,
    get seq() { return events.length },
    async append(type, data) {
      const seq = events.length
      events.push({ seq, type, data })
      return seq
    },
    snapshotEvents() {
      return events.slice()
    },
  }
}

function makeFakeHost() {
  const workspacesMap = new Map()
  const sessionsMap = new Map()
  const registeredAgents = new Map()

  const workspaceRegistry = {
    archivedSessionIds: new Set(),
    list() { return [...workspacesMap.values()] },
    create(wsPath, title) {
      const existing = [...workspacesMap.values()].find((w) => w.path === wsPath)
      if (existing) return existing
      const id = `ws-${workspacesMap.size + 1}`
      const sessionIds = []
      const ws = {
        id,
        path: wsPath,
        title: title || path.basename(wsPath),
        get sessionIds() { return sessionIds.slice() },
        async attachSession(sid) {
          if (!sessionIds.includes(sid)) sessionIds.push(sid)
        },
        async detachSession(sid) {
          const idx = sessionIds.indexOf(sid)
          if (idx !== -1) sessionIds.splice(idx, 1)
        },
      }
      workspacesMap.set(id, ws)
      return ws
    },
    unarchiveSession(sid) {
      this.archivedSessionIds.delete(sid)
    },
    archiveSession(sid) {
      this.archivedSessionIds.add(sid)
    },
  }

  const sessions = {
    get(id) { return sessionsMap.get(id) ?? null },
    create(id, opts = {}) {
      if (sessionsMap.has(id)) return sessionsMap.get(id)
      const s = makeFakeSession(id, opts.meta ?? {})
      sessionsMap.set(id, s)
      return s
    },
  }

  const agents = {
    get(id) { return registeredAgents.get(id) ?? null },
    register(agent) {
      registeredAgents.set(agent.id, agent)
      return () => { registeredAgents.delete(agent.id) }
    },
  }

  return { workspaceRegistry, sessions, agents, workspacesMap, sessionsMap, registeredAgents }
}

describe('V24 On-Demand Auto-Bridge (bridgePane + Route + SDK)', () => {
  it('bridgePane force-bridges an unbridged Herdr AGY pane, backfills transcript, and refreshes on subsequent call', async (t) => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'v24-bridge-pane-'))
    t.after(() => fsp.rm(tmpDir, { recursive: true, force: true }))
    const repoDir = path.join(tmpDir, 'muweave-dsh')
    await fsp.mkdir(repoDir, { recursive: true })
    const realRepoDir = fs.realpathSync(repoDir)

    const host = makeFakeHost()
    const bindingStore = createBindingStore({ bindingsPath: path.join(tmpDir, 'bindings.json') })
    const livePane = {
      id: 'w9:p42',
      workspaceId: 'w9',
      tabId: 'w9:t1',
      workspaceLabel: 'muweave-dsh',
      title: 'AGY 架构分析',
      cwd: realRepoDir,
      status: 'working',
      revision: 12,
      agent: { kind: 'agy', name: 'agy-main', display: 'agy · muweave-dsh', session: null },
    }
    const fleetService = {
      state: () => ({ panes: [livePane] }),
    }

    let readCount = 0
    const fakeTranscripts = {
      supportsKind: () => true,
      async readFrames() {
        readCount += 1
        if (readCount === 1) {
          return {
            status: 'ok',
            frames: [
              { id: 'agy-1', kind: 'text', role: 'user', text: '分析 AGY 渲染链路', at: 1000 },
              { id: 'agy-2', kind: 'reasoning', text: '先检查 locate.js 和 mirror', at: 1100 },
              { id: 'agy-3', kind: 'final', text: '已完成初步分析。', reason: 'completed', at: 1500 },
            ],
            cursor: { start: 'o:0', end: 'o:500' },
          }
        }
        return {
          status: 'ok',
          frames: [
            { id: 'agy-4', kind: 'text', role: 'user', text: '补充单测', at: 2000 },
            { id: 'agy-5', kind: 'final', text: '已补充。', reason: 'completed', at: 2400 },
          ],
          cursor: { start: 'o:500', end: 'o:900' },
        }
      },
    }

    const sync = attachDshWorkspaceSync(null, {
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      agents: host.agents,
      bindingStore,
      fleetService,
      transcripts: fakeTranscripts,
      autoStart: false,
      panes: () => [],
    })
    t.after(() => sync.dispose())

    // Missing pane returns clean pane-not-found
    const missing = await sync.bridgePane('w9:missing')
    assert.equal(missing.ok, false)
    assert.equal(missing.reason, 'pane-not-found')

    // First call: force-bridges the unbridged pane & backfills transcript immediately
    const created = await sync.bridgePane('w9:p42')
    assert.equal(created.ok, true)
    assert.equal(created.alreadyBridged, false)
    assert.equal(created.sessionId, 'fleet-herdr-w9-p42')
    assert.equal(created.binding.paneId, 'w9:p42')
    assert.equal(created.binding.agentKind, 'agy')

    const session = host.sessions.get('fleet-herdr-w9-p42')
    assert.ok(session, 'DSH session should be created')
    assert.equal(session.snapshotEvents().filter((e) => e.type === 'user/message').length, 1)
    assert.equal(session.snapshotEvents().filter((e) => e.type === 'assistant/message').length, 1)
    assert.ok(host.registeredAgents.has('fleet-herdr-w9-p42'), 'FleetBridgedAgent should be attached')

    // Second call: already bridged -> refreshes transcript incrementally
    const refreshed = await sync.bridgePane('w9:p42')
    assert.equal(refreshed.ok, true)
    assert.equal(refreshed.alreadyBridged, true)
    assert.equal(refreshed.sessionId, 'fleet-herdr-w9-p42')
    assert.equal(session.snapshotEvents().filter((e) => e.type === 'user/message').length, 2)
  })

  it('POST /plugin/fleet/workspace-sync/bridge-pane route & SDK bridgePaneToNative work end-to-end', async () => {
    const calls = []
    const routes = registerWorkspaceSyncRoutes({
      workspaceSync: {
        async bridgePane(paneId) {
          calls.push(paneId)
          return {
            ok: true,
            sessionId: `fleet-herdr-${paneId}`,
            binding: { sessionId: `fleet-herdr-${paneId}`, paneId, runtime: 'herdr' },
            alreadyBridged: false,
          }
        },
      },
    })
    const route = routes.find((r) => r.method === 'POST' && r.path === '/plugin/fleet/workspace-sync/bridge-pane')
    assert.ok(route, 'bridge-pane route should be registered')
    const routeRes = await route.handler({ body: { paneId: 'w1:p9' } })
    assert.equal(routeRes.ok, true)
    assert.equal(routeRes.sessionId, 'fleet-herdr-w1:p9')
    assert.deepEqual(calls, ['w1:p9'])

    // HttpAdapter + FleetApiClient + cache invalidation
    const fetchCalls = []
    const httpAdapter = new HttpAdapter({
      baseUrl: 'http://127.0.0.1:9999/plugin/fleet',
      fetchImpl: async (url, init) => {
        fetchCalls.push({ url, method: init?.method || 'GET', body: init?.body })
        if (url.endsWith('/workspace-sync/bindings')) {
          return { status: 200, json: async () => ({ ok: true, bindings: [] }) }
        }
        return {
          status: 200,
          json: async () => ({ ok: true, sessionId: 'fleet-herdr-w1-p9', binding: { sessionId: 'fleet-herdr-w1-p9', paneId: 'w1:p9' }, alreadyBridged: false }),
        }
      },
    })
    const client = createFleetApiClient({ adapter: httpAdapter })
    await client.workspaceSync.getBindings()
    assert.equal(fetchCalls.length, 1)

    const bridgeRes = await client.workspaceSync.bridgePaneToNative('w1:p9')
    assert.equal(bridgeRes.ok, true)
    assert.equal(bridgeRes.sessionId, 'fleet-herdr-w1-p9')
    assert.equal(fetchCalls[1].url, 'http://127.0.0.1:9999/plugin/fleet/workspace-sync/bridge-pane')
    assert.equal(fetchCalls[1].method, 'POST')
    assert.deepEqual(JSON.parse(fetchCalls[1].body), { paneId: 'w1:p9' })

    // Cache should have been invalidated so getBindings hits fetch again
    await client.workspaceSync.getBindings()
    assert.equal(fetchCalls.length, 3)

    // FixtureAdapter parity
    const fixtureClient = createFleetApiClient({ adapter: new FixtureAdapter({ scenario: 'busy', delta: 0 }) })
    const fixRes = await fixtureClient.workspaceSync.bridgePaneToNative('w1:p1')
    assert.equal(fixRes.ok, true)
    assert.equal(fixRes.sessionId, 'fleet-herdr-w1-p1')
    const fixMissing = await fixtureClient.workspaceSync.bridgePaneToNative('no-such-pane')
    assert.equal(fixMissing.ok, false)
    assert.equal(fixMissing.reason, 'pane-not-found')
  })
})

describe('V24 AGY Transcript Locate (file:// URI, trailing slash & realpath symlink)', () => {
  it('matches AGY transcript via conversation_summaries.db across file:// URI, trailing slash, and symlink', async (t) => {
    let DatabaseSync = null
    try {
      DatabaseSync = require('node:sqlite').DatabaseSync
    } catch {
      DatabaseSync = null
    }
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'v24-agy-locate-'))
    t.after(() => fsp.rm(tmpDir, { recursive: true, force: true }))

    const home = path.join(tmpDir, 'home')
    const realProject = path.join(tmpDir, 'real project')
    const symlinkProject = path.join(tmpDir, 'link-project')
    await fsp.mkdir(realProject, { recursive: true })
    await fsp.symlink(realProject, symlinkProject)

    const brainId = 'conv-v24-db-001'
    const logDir = path.join(home, '.gemini', 'antigravity-cli', 'brain', brainId, '.system_generated', 'logs')
    await fsp.mkdir(logDir, { recursive: true })
    const transcriptFile = path.join(logDir, 'transcript.jsonl')
    await fsp.writeFile(transcriptFile, JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>hello</USER_REQUEST>' }) + '\n', 'utf8')

    if (typeof DatabaseSync === 'function') {
      const dbPath = path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db')
      const db = new DatabaseSync(dbPath)
      db.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          parent_conversation_id TEXT,
          workspace_uris TEXT,
          last_modified_time INTEGER
        )
      `)
      const encodedUri = `file://${encodeURI(realProject)}/`
      db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)').run(
        brainId,
        '',
        JSON.stringify([encodedUri]),
        Date.now(),
      )
      db.close()

      // Locate using the symlinked cwd with trailing slash
      const res = locate({ kind: 'agy', session: null, cwd: `${symlinkProject}/`, home, fs })
      assert.equal(res.path, fs.realpathSync(transcriptFile))
    }

    // Fallback head matching when DB doesn't match (e.g. transcript head contains file:// URI in Active Workspaces)
    const headBrainId = 'conv-v24-head-002'
    const headLogDir = path.join(home, '.gemini', 'antigravity-cli', 'brain', headBrainId, '.system_generated', 'logs')
    await fsp.mkdir(headLogDir, { recursive: true })
    const headTranscript = path.join(headLogDir, 'transcript.jsonl')
    const secondReal = path.join(tmpDir, 'second-repo')
    const secondLink = path.join(tmpDir, 'second-link')
    await fsp.mkdir(secondReal, { recursive: true })
    await fsp.symlink(secondReal, secondLink)
    await fsp.writeFile(
      headTranscript,
      JSON.stringify({
        type: 'SYSTEM_MESSAGE',
        content: `Active Workspaces:\n- file://${secondReal}/\nCommand Working Directory: ${secondReal}/`,
      }) + '\n',
      'utf8',
    )

    const headRes = locate({ kind: 'agy', session: null, cwd: secondLink, home, fs })
    assert.equal(headRes.path, fs.realpathSync(headTranscript))
  })
})

describe('V24 SessionEventMirror AGY Rich Frame Mirroring', () => {
  it('mirrors AGY user, reasoning, work (tool/call + tool/result + meta.diffs + isError), compaction, and final into DSH SessionEvents', async (t) => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'v24-agy-mirror-'))
    t.after(() => fsp.rm(tmpDir, { recursive: true, force: true }))

    const session = makeFakeSession('fleet-herdr-agy-1')
    const bindingStore = createBindingStore({ bindingsPath: path.join(tmpDir, 'bindings.json') })
    const binding = await bindingStore.set({
      sessionId: session.id,
      runtime: 'herdr',
      paneId: 'w1:agy1',
      agentKind: 'agy',
      cwd: tmpDir,
      workspacePath: tmpDir,
      title: 'AGY Native Session',
      status: 'working',
      running: true,
    })

    const sampleDiff = [
      'diff --git a/src/app.js b/src/app.js',
      '--- a/src/app.js',
      '+++ b/src/app.js',
      '@@ -1,2 +1,2 @@',
      '-const x = 1',
      '+const x = 2',
    ].join('\n')

    const fakeTranscripts = {
      supportsKind: () => true,
      async readFrames() {
        return {
          status: 'ok',
          frames: [
            { id: 'f1', kind: 'text', role: 'user', text: '修复 src/app.js 并跑测试', at: 1000 },
            { id: 'f2', kind: 'reasoning', text: '先编辑 src/app.js，再运行测试检查错误。', at: 1100 },
            {
              id: 'f3',
              kind: 'work',
              summary: 'edit_file · run_command',
              rows: [
                {
                  verb: 'edit_file',
                  object: 'src/app.js',
                  path: 'src/app.js',
                  outcome: 'ok',
                  ms: 42,
                  detail: 'Updated constant x to 2',
                  diff: sampleDiff,
                },
                {
                  verb: 'run_command',
                  object: 'npm test',
                  outcome: 'error',
                  ms: 310,
                },
              ],
              at: 1200,
            },
            {
              id: 'f4',
              kind: 'text',
              role: 'system',
              text: '[[compaction|title=上下文已压缩|in=24000|out=1200]]\n保留了核心编辑上下文。',
              at: 1300,
            },
            {
              id: 'f5',
              kind: 'compaction',
              text: '已归档早期工具输出',
              at: 1350,
            },
            { id: 'f6', kind: 'final', text: '已完成修改并定位测试失败原因。', reason: 'completed', at: 1500 },
          ],
          cursor: { start: 'o:0', end: 'o:1200' },
        }
      },
    }

    const mirror = new SessionEventMirror({
      bindingStore,
      transcripts: fakeTranscripts,
    })
    t.after(() => mirror.dispose())

    await mirror.ensureSessionMirrored({ session, binding, title: 'AGY Native Session' })

    const events = session.snapshotEvents()
    const userEvents = events.filter((e) => e.type === 'user/message')
    const toolCalls = events.filter((e) => e.type === 'tool/call')
    const toolResults = events.filter((e) => e.type === 'tool/result')
    const assistantEvents = events.filter((e) => e.type === 'assistant/message')
    const turnEnds = events.filter((e) => e.type === 'turn/end')

    assert.equal(userEvents.length, 1)
    assert.equal(userEvents[0].data.content[0].text, '修复 src/app.js 并跑测试')

    assert.equal(toolCalls.length, 2)
    assert.equal(toolCalls[0].data.name, 'edit_file')
    assert.equal(toolCalls[1].data.name, 'run_command')

    assert.equal(toolResults.length, 2)
    // First tool result has detail, durationMs, path, and normalized meta.diffs
    assert.equal(toolResults[0].data.message.content[0].text, 'Updated constant x to 2')
    assert.equal(toolResults[0].data.message.isError, undefined)
    assert.equal(toolResults[0].data.meta.durationMs, 42)
    assert.equal(toolResults[0].data.meta.path, 'src/app.js')
    assert.ok(Array.isArray(toolResults[0].data.meta.diffs) && toolResults[0].data.meta.diffs.length === 1)
    assert.equal(toolResults[0].data.meta.diffs[0].path, 'src/app.js')
    assert.equal(toolResults[0].data.meta.diffs[0].oldText, 'const x = 1')
    assert.equal(toolResults[0].data.meta.diffs[0].newText, 'const x = 2')

    // Second tool result has isError: true and clean human-readable result text
    assert.equal(toolResults[1].data.message.isError, true)
    assert.match(toolResults[1].data.message.content[0].text, /run_command npm test \(error · 310ms\)/)

    // Assistant message contains reasoning block, compaction summaries, and final text
    assert.equal(assistantEvents.length, 1)
    const blocks = assistantEvents[0].data.message.content
    assert.ok(blocks.some((b) => b.type === 'reasoning' && b.text.includes('src/app.js')))
    assert.ok(blocks.some((b) => b.type === 'text' && b.text.includes('[上下文压缩]') && b.text.includes('输入 24000 tokens')))
    assert.ok(blocks.some((b) => b.type === 'text' && b.text.includes('[上下文压缩] 已归档早期工具输出')))
    assert.ok(blocks.some((b) => b.type === 'text' && b.text === '已完成修改并定位测试失败原因。'))

    assert.equal(turnEnds.length, 1)
    assert.equal(turnEnds[0].data.reason.kind, 'completed')
  })
})
