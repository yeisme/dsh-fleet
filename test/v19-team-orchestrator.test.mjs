import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import {
  TEAM_BLUEPRINTS,
  TeamOrchestrator,
  detectTeamWriteScopeConflicts,
  writeScopesOverlap,
} from '../lib/fleet/team-orchestrator.js'
import { createTeamsModule } from '../lib/app/modules/teams.js'
import { createTeamRoutes, registerRoutes } from '../lib/api/routes/teams.js'
import { createApiRouter } from '../lib/api/router.js'
import { createFleetApiClient } from '../src/sdk/fleet-api-client.js'
import { HttpAdapter } from '../src/sdk/adapters/http.js'
import { FixtureAdapter, FixtureTransport } from '../src/sdk/adapters/fixture.js'
import { LiveTransport, TEAM_TRANSPORT_METHODS, createTeamsDomain } from '../src/fleet/transport.js'

function makeTmpDir(prefix = 'dsh-v19-teams-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function makeMockRequest(method, url, body = null) {
  const chunks = body === null ? [] : [Buffer.from(JSON.stringify(body))]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = {
    host: '127.0.0.1:4310',
    ...(body === null ? {} : { 'content-type': 'application/json' }),
  }
  return req
}

function makeMockResponse() {
  const res = new EventEmitter()
  res.headersSent = false
  res.statusCode = 200
  res.headers = {}
  res.chunks = []
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status
    res.headers = headers
    res.headersSent = true
  }
  res.end = (chunk) => {
    if (chunk !== undefined && chunk !== null) {
      res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    }
    res.emit('finish')
  }
  res.json = () => JSON.parse(Buffer.concat(res.chunks).toString('utf8'))
  return res
}

function makeStrictCordisCtx(serviceMap = {}) {
  const base = {
    logger: { info() {}, warn() {}, error() {} },
    on() { return () => {} },
    emit() {},
  }
  const makeScope = (allowed) => new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && prop in serviceMap) {
        if (!allowed.has(prop)) {
          throw new Error(`cannot get property "${prop}" without inject`)
        }
        return serviceMap[prop]
      }
      if (prop === 'inject') {
        return (deps, cb) => {
          const list = Array.isArray(deps) ? deps : []
          if (list.every((dep) => dep in serviceMap)) {
            return cb(makeScope(new Set([...allowed, ...list])))
          }
          return () => {}
        }
      }
      if (typeof prop === 'string' && !allowed.has(prop)) {
        throw new Error(`cannot get property "${prop}" without inject`)
      }
      return Reflect.get(target, prop, receiver)
    },
  })
  return makeScope(new Set(['inject', 'on', 'emit', 'logger']))
}

function assertMemberShape(member) {
  for (const field of [
    'id',
    'paneId',
    'sessionId',
    'name',
    'role',
    'runtime',
    'engineKind',
    'status',
    'currentTaskId',
    'cwd',
    'branch',
    'contextPercent',
    'costUsd',
  ]) {
    assert.ok(Object.hasOwn(member, field), `member missing required field "${field}"`)
  }
  assert.ok(['lead', 'teammate'].includes(member.role))
  assert.ok(['dsh-native', 'dsh-subagent', 'acp', 'herdr'].includes(member.runtime))
}

describe('V19 writeScopes conflict detection', () => {
  it('detects exact, directory prefix, and glob overlaps without false positives', () => {
    assert.equal(writeScopesOverlap('src/fleet/monitor.jsx', 'src/fleet/monitor.jsx'), true)
    assert.equal(writeScopesOverlap('src/fleet/', 'src/fleet/monitor.jsx'), true)
    assert.equal(writeScopesOverlap('src/fleet', 'src/fleet/status-tray.jsx'), true)
    assert.equal(writeScopesOverlap('src/fleet/*', 'src/fleet/status-tray.jsx'), true)
    assert.equal(writeScopesOverlap('src/**/*.jsx', 'src/features/teams/index.jsx'), true)
    assert.equal(writeScopesOverlap('src/fleet/*.js', 'src/fleet/*'), true)

    assert.equal(writeScopesOverlap('src/foo/', 'src/foobar/index.js'), false)
    assert.equal(writeScopesOverlap('src/fleet/a.js', 'src/fleet/b.js'), false)
    assert.equal(writeScopesOverlap('src/**/*.js', 'src/**/*.css'), false)
    assert.equal(writeScopesOverlap('lib/fleet/', 'src/fleet/'), false)

    const conflicts = detectTeamWriteScopeConflicts([
      { id: 't1', teamId: 'tm1', subject: 'UI', status: 'in_progress', ownerId: 'm1', writeScopes: ['src/fleet/'] },
      { id: 't2', teamId: 'tm1', subject: 'Tray', status: 'in_progress', ownerId: 'm2', writeScopes: ['src/fleet/status-tray.jsx'] },
      { id: 't3', teamId: 'tm1', subject: 'Done task', status: 'completed', ownerId: 'm3', writeScopes: ['src/fleet/'] },
      { id: 't4', teamId: 'tm1', subject: 'Tests', status: 'ready', ownerId: 'm4', writeScopes: ['test/'] },
    ])
    assert.equal(conflicts.length, 1)
    assert.equal(conflicts[0].source, 'write-scope')
    assert.equal(conflicts[0].severity, 'high')
    assert.deepEqual(conflicts[0].taskIds, ['t1', 't2'])
    assert.ok(conflicts[0].paths.includes('src/fleet/'))
    assert.ok(conflicts[0].paths.includes('src/fleet/status-tray.jsx'))
  })
})

describe('V19 TeamOrchestrator — DSH Native Teams (Cordis strict-inject safe)', () => {
  it('reads DSH native teams & subagent trees through strict-inject Proxy and delegates mutations', async () => {
    const tmpDir = makeTmpDir()
    const delegatedCalls = {
      setEnabled: [],
      createTask: [],
      updateTask: [],
      subagentMessages: [],
      leadFollowups: [],
      cancellations: [],
    }

    const nativeTasks = [
      { id: 'nt-1', subject: '采集原生指标', status: 'in_progress', owner: 'dsh:sub-alpha', blockedBy: [], writeScopes: ['lib/fleet/providers/'] },
      { id: 'nt-2', subject: '汇总冲突报告', status: 'pending', owner: 'dsh:lead-root', blockedBy: ['nt-1'], writeScopes: ['lib/fleet/providers/dsh-native.js'] },
    ]
    let teamModeEnabled = true

    const rootSession = {
      id: 'lead-root',
      header: { cwd: '/repo/dsh-fleet', origin: 'user', createdAt: 1_800_000_000_000 },
      meta: { title: 'V19 原生主导会话' },
      snapshotEvents: () => [
        { type: 'team/mode', at: 1_800_000_001_000, data: { enabled: teamModeEnabled } },
        { type: 'usage', at: 1_800_000_005_000, data: { costUsd: 0.12, contextPercent: 31.5 } },
      ],
    }
    const subSession = {
      id: 'sub-alpha',
      header: { cwd: '/repo/dsh-fleet', origin: 'subagent', parentSessionId: 'lead-root', subagentPath: ['lead-root', 'sub-alpha'], createdAt: 1_800_000_002_000 },
      meta: { title: '子代理 Alpha' },
      snapshotEvents: () => [
        { type: 'usage', at: 1_800_000_006_000, data: { costUsd: 0.05, contextPercent: 18.2 } },
      ],
    }
    // Must be skipped (zero double-counting of fleet-bridged sessions!)
    const bridgedSession = {
      id: 'fleet-acp-opencode-1',
      header: { cwd: '/repo/dsh-fleet', origin: 'user', createdAt: 1_800_000_000_000 },
      meta: { fleetRuntime: 'acp', title: 'Bridged ACP' },
      snapshotEvents: () => [{ type: 'team/mode', data: { enabled: true } }],
    }

    const leadAgent = {
      id: 'lead-root',
      session: rootSession,
      status: 'running',
      followup: async (text) => { delegatedCalls.leadFollowups.push(text) },
      cancel: async (cause) => { delegatedCalls.cancellations.push({ id: 'lead-root', cause }) },
    }
    const subAgent = {
      id: 'sub-alpha',
      session: subSession,
      status: 'running',
      followup: async () => {},
      cancel: async (cause) => { delegatedCalls.cancellations.push({ id: 'sub-alpha', cause }) },
    }

    const strictCtx = makeStrictCordisCtx({
      sessions: {
        list: () => [rootSession, subSession, bridgedSession],
        get: (id) => [rootSession, subSession, bridgedSession].find((s) => s.id === id) ?? null,
      },
      agents: {
        list: () => [leadAgent, subAgent],
        get: (id) => [leadAgent, subAgent].find((a) => a.id === id) ?? null,
      },
      subagents: {
        rootOf: (caller) => (caller?.id === 'sub-alpha' ? rootSession : null),
        listDescendants: (rootId) => (rootId === 'lead-root' ? [subSession] : []),
        sendMessage: async (sender, targetId, content, options) => {
          delegatedCalls.subagentMessages.push({ sender: sender?.id ?? sender, targetId, content, options })
          return { ok: true }
        },
      },
      agentTeams: {
        isEnabled: (caller) => caller?.id === 'lead-root' && teamModeEnabled,
        projection: {
          stateOf: (session) => (session?.id === 'lead-root' ? { enabled: teamModeEnabled, tasks: nativeTasks } : null),
        },
        listTasks: () => nativeTasks,
        setEnabled: async (caller, enabled) => {
          teamModeEnabled = enabled
          delegatedCalls.setEnabled.push({ caller: caller?.id, enabled })
        },
        createTask: async (caller, payload) => {
          delegatedCalls.createTask.push({ caller: caller?.id, payload })
          const created = { id: 'nt-3', status: 'ready', ...payload }
          nativeTasks.push(created)
          return created
        },
        updateTask: async (caller, taskId, patch) => {
          delegatedCalls.updateTask.push({ caller: caller?.id, taskId, patch })
          const found = nativeTasks.find((t) => t.id === taskId)
          if (found) Object.assign(found, patch)
          return found
        },
      },
    })

    // Confirm strictCtx genuinely throws on direct uninjected access!
    assert.throws(() => strictCtx.agentTeams, /without inject/)

    const orchestrator = new TeamOrchestrator({
      ctx: strictCtx,
      teamsPath: path.join(tmpDir, 'teams.json'),
      claudeTeamsDir: false,
    })

    const snap = orchestrator.snapshot()
    assert.equal(snap.ok, true)
    assert.equal(snap.teams.length, 1, 'bridged fleet-* session must be skipped')
    const dshTeam = snap.teams[0]
    assert.equal(dshTeam.id, 'dsh-team:lead-root')
    assert.equal(dshTeam.source, 'dsh-native')
    assert.equal(dshTeam.enabled, true)
    assert.equal(dshTeam.members.length, 2)
    dshTeam.members.forEach(assertMemberShape)
    assert.equal(dshTeam.members[0].role, 'lead')
    assert.equal(dshTeam.members[0].runtime, 'dsh-native')
    assert.equal(dshTeam.members[1].role, 'teammate')
    assert.equal(dshTeam.members[1].runtime, 'dsh-subagent')
    // Overlapping writeScopes between nt-1 (`lib/fleet/providers/`) and nt-2 (`lib/fleet/providers/dsh-native.js`)
    assert.equal(dshTeam.writeScopeConflicts.length, 1)
    assert.ok(dshTeam.tasks[0].warnings.length > 0)

    // Delegated task creation & update
    const created = await orchestrator.createTask(dshTeam.id, { subject: '补齐测试', ownerId: 'dsh:sub-alpha' })
    assert.equal(created.ok, true)
    assert.equal(created.delegated, true)
    assert.equal(delegatedCalls.createTask.length, 1)

    const updated = await orchestrator.updateTask(dshTeam.id, 'nt-1', { status: 'completed' })
    assert.equal(updated.ok, true)
    assert.equal(updated.delegated, true)
    assert.equal(delegatedCalls.updateTask.length, 1)

    // Delegated direct message to subagent -> ctx.subagents.sendMessage
    const subMsg = await orchestrator.sendMessage(dshTeam.id, { targetId: 'dsh:sub-alpha', text: '同步进度', sender: 'lead-root' })
    assert.equal(subMsg.ok, true)
    assert.equal(delegatedCalls.subagentMessages.length, 1)
    assert.equal(delegatedCalls.subagentMessages[0].targetId, 'sub-alpha')
    assert.equal(subMsg.deliveries[0].method, 'dsh-subagents')

    // Delegated broadcast -> hits Lead followup + Subagent sendMessage
    const bc = await orchestrator.sendMessage(dshTeam.id, { targetId: 'all', text: '准备收口' })
    assert.equal(bc.ok, true)
    assert.equal(bc.deliveries.length, 2)
    assert.equal(delegatedCalls.leadFollowups.length, 1)
    assert.equal(delegatedCalls.subagentMessages.length, 2)

    // Delegated setTeamState (disable + pause)
    const disabled = await orchestrator.setTeamState(dshTeam.id, { action: 'disable' })
    assert.equal(disabled.ok, true)
    assert.equal(delegatedCalls.setEnabled.length, 1)
    assert.equal(delegatedCalls.setEnabled[0].enabled, false)

    const paused = await orchestrator.setTeamState(dshTeam.id, { action: 'pause' })
    assert.equal(paused.ok, true)
    assert.equal(delegatedCalls.cancellations.length, 2)

    orchestrator.dispose()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
})

describe('V19 TeamOrchestrator — Swarm Team Aggregation', () => {
  it('aggregates ~/.claude/teams/ configs, metricsEngine swarm summaries, and active swarm/ACP panes', () => {
    const tmpDir = makeTmpDir()
    const claudeTeamsDir = path.join(tmpDir, 'claude-teams')
    const teamDir = path.join(claudeTeamsDir, 'alpha-squad')
    fs.mkdirSync(teamDir, { recursive: true })
    fs.writeFileSync(path.join(teamDir, 'config.json'), JSON.stringify({
      name: 'Claude Alpha 编队',
      description: '外部 Claude Code 编队配置',
      members: [
        { name: 'alpha-lead', agentId: 'al-1', agentType: 'team-lead', cwd: '/repo/app' },
        { name: 'alpha-worker', agentId: 'aw-2', agentType: 'claude', cwd: '/repo/app' },
      ],
    }))
    fs.writeFileSync(path.join(teamDir, 'tasks.json'), JSON.stringify({
      tasks: [
        { id: 'ct-1', subject: '梳理架构', status: 'in_progress', ownerId: 'al-1', writeScopes: ['docs/arch.md'] },
      ],
    }))
    // Also place a corrupt team dir to verify safe guard never throws
    const corruptDir = path.join(claudeTeamsDir, 'broken-team')
    fs.mkdirSync(corruptDir, { recursive: true })
    fs.writeFileSync(path.join(corruptDir, 'config.json'), '{not-valid-json')

    const service = {
      state: () => ({
        policy: { write: 'all' },
        panes: [
          { id: 'w1:p10', title: 'Alpha Worker', cwd: '/repo/app', branch: 'feat/alpha', status: 'working', agent: { kind: 'claude', name: 'alpha-worker' } },
          { id: 'w1:p20', title: 'AGY Coordinator', cwd: '/repo/app', status: 'working', agent: { kind: 'agy', name: 'agy-coord' } },
          { id: 'acp:sub-1', title: 'ACP Sub 1', cwd: '/repo/app', status: 'working', parentSessionId: 'root-acp', agent: { kind: 'opencode', name: 'oc-sub-1', session: { source: 'acp', sessionId: 'sub-1' } } },
        ],
      }),
    }
    const metricsEngine = {
      getCachedSummary: () => [
        {
          paneId: 'w1:p10',
          context: { percent: 44.5 },
          usage: { costUsd: 0.23 },
        },
        {
          paneId: 'w1:p20',
          label: 'AGY Coordinator',
          agentKind: 'agy',
          context: { percent: 52.0 },
          usage: { costUsd: 0.31 },
          swarm: {
            active: true,
            goal: { title: 'V19 并行交付 Swarm', line: '3 workers' },
            tasks: { 'worker-backend': '实现后端编队', 'worker-ui': '实现编队前端' },
            workerCount: 2,
            postCount: 8,
          },
        },
      ],
    }

    const orchestrator = new TeamOrchestrator({
      service,
      metricsEngine,
      teamsPath: path.join(tmpDir, 'teams.json'),
      claudeTeamsDir,
    })

    const snap = orchestrator.snapshot()
    const swarmTeams = snap.teams.filter((t) => t.source === 'swarm')
    assert.equal(swarmTeams.length, 3, 'should discover claude config + metricsEngine swarm + ACP subagent group')

    const claudeTeam = swarmTeams.find((t) => t.id === 'swarm:alpha-squad')
    assert.ok(claudeTeam)
    assert.equal(claudeTeam.name, 'Claude Alpha 编队')
    assert.equal(claudeTeam.members.length, 2)
    claudeTeam.members.forEach(assertMemberShape)
    const matchedWorker = claudeTeam.members.find((m) => m.name === 'alpha-worker')
    assert.equal(matchedWorker.paneId, 'w1:p10')
    assert.equal(matchedWorker.status, 'working')
    assert.equal(matchedWorker.contextPercent, 44.5)
    assert.equal(matchedWorker.costUsd, 0.23)

    const agySwarm = swarmTeams.find((t) => t.id === 'swarm:pane:w1:p20')
    assert.ok(agySwarm)
    assert.equal(agySwarm.name, 'V19 并行交付 Swarm')
    assert.equal(agySwarm.members.length, 3) // lead + 2 workers
    assert.equal(agySwarm.tasks.length, 2)

    const acpGroup = swarmTeams.find((t) => t.id === 'swarm:acp-group:root-acp')
    assert.ok(acpGroup)
    assert.equal(acpGroup.members[0].runtime, 'acp')

    orchestrator.dispose()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
})

describe('V19 TeamOrchestrator — Fleet-Managed CRUD, Blueprints, DAG, Persistence & Ring Buffer', () => {
  it('supports blueprint launch, atomic persistence, DAG pending->ready auto-unlock, conflicts, messaging (cap 100), and lifecycle states', async () => {
    const tmpDir = makeTmpDir()
    const teamsPath = path.join(tmpDir, 'nested', 'teams.json')
    const actCalls = []
    const spawnCalls = []

    const service = {
      state: () => ({ policy: { write: 'all' }, panes: [] }),
      act: async (req) => {
        actCalls.push(req)
        return { ok: true }
      },
    }

    assert.ok(TEAM_BLUEPRINTS.length >= 3)
    assert.ok(TEAM_BLUEPRINTS.some((b) => b.id === 'fullstack-squad' && b.name === '全栈混编小队'))
    assert.ok(TEAM_BLUEPRINTS.some((b) => b.id === 'code-review-pair' && b.name === '代码审校双人组'))
    assert.ok(TEAM_BLUEPRINTS.some((b) => b.id === 'parallel-research' && b.name === '并行调研编队'))

    const orchestrator = new TeamOrchestrator({
      service,
      teamsPath,
      claudeTeamsDir: false,
      spawnSession: async ({ teamId, member, cwd, worktree }) => {
        spawnCalls.push({ teamId, member: member.name, runtime: member.runtime, cwd, worktree })
        return {
          ok: true,
          paneId: `${member.runtime === 'acp' ? 'acp' : 'w1'}:${member.name}`,
          sessionId: `sess-${member.name}`,
          status: 'working',
        }
      },
    })

    // Create team from blueprint with spawn: true
    const created = await orchestrator.createTeam({
      name: 'V19 交付编队',
      blueprintId: 'fullstack-squad',
      cwd: '/repo/dsh-fleet',
      worktree: true,
      spawn: true,
    })
    assert.equal(created.ok, true)
    assert.equal(created.team.source, 'fleet-managed')
    assert.equal(created.team.members.length, 4)
    assert.equal(spawnCalls.length, 4)
    created.team.members.forEach(assertMemberShape)

    // Verify atomic persistence file exists and no leftover .tmp files
    assert.equal(fs.existsSync(teamsPath), true)
    const dirFiles = fs.readdirSync(path.dirname(teamsPath))
    assert.deepEqual(dirFiles, ['teams.json'])

    const teamId = created.team.id
    const coderId = created.team.members.find((m) => m.name === 'coder').id
    const reviewerId = created.team.members.find((m) => m.name === 'reviewer').id

    // Create task DAG: t1 (ready) -> t2 (blockedBy t1, pending) -> t3 (blockedBy t1 & t2, pending)
    const t1Res = await orchestrator.createTask(teamId, {
      id: 't1',
      subject: '编写编队后端',
      ownerId: coderId,
      writeScopes: ['lib/fleet/'],
    })
    assert.equal(t1Res.ok, true)
    assert.equal(t1Res.task.status, 'ready')

    const t2Res = await orchestrator.createTask(teamId, {
      id: 't2',
      subject: '审校编队后端',
      ownerId: reviewerId,
      blockedBy: ['t1'],
      writeScopes: ['lib/fleet/team-orchestrator.js'],
    })
    assert.equal(t2Res.ok, true)
    assert.equal(t2Res.task.status, 'pending')
    // Overlap between t1 (`lib/fleet/`) and t2 (`lib/fleet/team-orchestrator.js`)!
    assert.equal(t2Res.writeScopeConflicts.length, 1)
    assert.ok(t2Res.task.warnings.length > 0)

    const t3Res = await orchestrator.createTask(teamId, {
      id: 't3',
      subject: '集成回归验证',
      blockedBy: ['t1', 't2'],
      writeScopes: ['test/v19-team-orchestrator.test.mjs'],
    })
    assert.equal(t3Res.ok, true)
    assert.equal(t3Res.task.status, 'pending')

    // Move t1 -> in_progress -> completed: t2 auto-unlocks to `ready`, t3 stays `pending`, conflict clears!
    const t1InProg = await orchestrator.updateTask(teamId, 't1', { status: 'in_progress' })
    assert.equal(t1InProg.ok, true)
    assert.equal(t1InProg.task.revision, 2)

    const t1Done = await orchestrator.updateTask(teamId, 't1', { status: 'completed' })
    assert.equal(t1Done.ok, true)
    assert.equal(t1Done.task.revision, 3)
    assert.deepEqual(t1Done.unlockedTaskIds, ['t2'])
    assert.equal(t1Done.writeScopeConflicts.length, 0, 'completed task no longer conflicts with t2')

    const afterT1 = orchestrator.getTeam(teamId)
    assert.equal(afterT1.tasks.find((t) => t.id === 't2').status, 'ready')
    assert.equal(afterT1.tasks.find((t) => t.id === 't3').status, 'pending')

    // Complete t2 -> t3 auto-unlocks to `ready`
    const t2Done = await orchestrator.updateTask(teamId, 't2', { status: 'completed' })
    assert.equal(t2Done.ok, true)
    assert.deepEqual(t2Done.unlockedTaskIds, ['t3'])
    assert.equal(orchestrator.getTeam(teamId).tasks.find((t) => t.id === 't3').status, 'ready')

    // Direct message + broadcast + ring buffer max 100
    const directRes = await orchestrator.sendMessage(teamId, { targetId: coderId, text: '先跑单测', sender: 'lead' })
    assert.equal(directRes.ok, true)
    assert.equal(directRes.deliveries.length, 1)
    assert.equal(directRes.deliveries[0].dispatched, true)
    assert.equal(actCalls.length, 1)

    const broadcastRes = await orchestrator.sendMessage(teamId, { targetId: 'all', text: '全员同步', sender: 'lead' })
    assert.equal(broadcastRes.ok, true)
    assert.equal(broadcastRes.deliveries.length, 4)
    assert.equal(actCalls.length, 5)

    for (let i = 0; i < 105; i += 1) {
      await orchestrator.sendMessage(teamId, { targetId: coderId, text: `msg-${i}` })
    }
    const afterBurst = orchestrator.getTeam(teamId)
    assert.equal(afterBurst.messages.length, 100)
    assert.equal(afterBurst.messages[99].text, 'msg-104')
    assert.equal(afterBurst.messages[0].text, 'msg-5')

    // Reload fresh TeamOrchestrator from persisted `teamsPath` to verify atomic persistence
    const reloaded = new TeamOrchestrator({ teamsPath, claudeTeamsDir: false })
    const restoredTeam = reloaded.getTeam(teamId)
    assert.ok(restoredTeam)
    assert.equal(restoredTeam.name, 'V19 交付编队')
    assert.equal(restoredTeam.tasks.length, 3)
    assert.equal(restoredTeam.messages.length, 100)
    assert.equal(restoredTeam.tasks.find((t) => t.id === 't3').status, 'ready')

    // Lifecycle transitions: pause -> resume -> disable -> enable -> disband
    assert.equal((await reloaded.setTeamState(teamId, { action: 'pause' })).status, 'paused')
    assert.equal((await reloaded.setTeamState(teamId, { action: 'resume' })).status, 'active')
    assert.equal((await reloaded.setTeamState(teamId, { action: 'disable' })).status, 'disabled')
    assert.equal((await reloaded.setTeamState(teamId, { action: 'enable' })).status, 'active')
    const disbanded = await reloaded.setTeamState(teamId, { action: 'disband' })
    assert.equal(disbanded.ok, true)
    assert.equal(disbanded.status, 'disbanded')
    assert.equal(reloaded.getTeam(teamId), null)

    // Verify disband persisted
    const reloadedAfterDisband = new TeamOrchestrator({ teamsPath, claudeTeamsDir: false })
    assert.equal(reloadedAfterDisband.snapshot().teams.length, 0)

    orchestrator.dispose()
    reloaded.dispose()
    reloadedAfterDisband.dispose()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
})

describe('V19 Teams App Module & HTTP Routes', () => {
  it('handles all 8 HTTP routes via createApiRouter and enforces read-only policy', async () => {
    const tmpDir = makeTmpDir()
    let writePolicy = 'all'
    const panes = [
      {
        id: 'dsh:lead-1',
        sessionId: 'lead-1',
        runtime: 'dsh-native',
        teamId: 'team-demo',
        title: 'DSH Lead',
        status: 'working',
        stateSince: 1_800_000_000_000,
        outputAt: 1_800_000_060_000,
        agent: { kind: 'dsh', name: 'lead', model: 'deepseek-reasoner' },
        metrics: { inputTokens: 4000, outputTokens: 1200, costUsd: 0.05, contextPercent: 25 },
      },
      {
        id: 'dsh:sub-1',
        sessionId: 'sub-1',
        parentSessionId: 'lead-1',
        rootSessionId: 'lead-1',
        runtime: 'dsh-subagent',
        teamId: 'team-demo',
        title: 'DSH Sub',
        status: 'working',
        stateSince: 1_800_000_010_000,
        outputAt: 1_800_000_055_000,
        agent: { kind: 'dsh-subagent', name: 'sub', model: 'deepseek-chat' },
        metrics: { inputTokens: 2000, outputTokens: 600, costUsd: 0.02, contextPercent: 90 },
      },
    ]
    const service = {
      state: () => ({ policy: { write: writePolicy }, panes }),
      act: async () => ({ ok: true }),
    }
    const teamsModule = createTeamsModule({
      service,
      teamsPath: path.join(tmpDir, 'teams.json'),
      claudeTeamsDir: false,
      now: () => 1_800_000_100_000,
    })

    const routes = createTeamRoutes({ teams: teamsModule, service })
    assert.equal(routes.length, 11)
    assert.equal(registerRoutes({ teams: teamsModule, service }).length, 11)

    const router = createApiRouter({ routes })

    const callRoute = async (method, url, body = null) => {
      const req = makeMockRequest(method, url, body)
      const res = makeMockResponse()
      await router.dispatch(req, res)
      return { status: res.statusCode, body: res.json() }
    }

    // 1. GET /plugin/fleet/teams
    const listRes = await callRoute('GET', '/plugin/fleet/teams')
    assert.equal(listRes.status, 200)
    assert.equal(listRes.body.ok, true)
    assert.ok(Array.isArray(listRes.body.blueprints))
    assert.ok(listRes.body.blueprints.length >= 3)

    // 2. POST /plugin/fleet/teams
    const createRes = await callRoute('POST', '/plugin/fleet/teams', {
      name: '路由测试小队',
      blueprintId: 'code-review-pair',
      cwd: '/repo/dsh-fleet',
    })
    assert.equal(createRes.status, 200)
    assert.equal(createRes.body.ok, true)
    const tid = createRes.body.team.id

    // 3. POST /plugin/fleet/teams/:id/tasks
    const taskRes = await callRoute('POST', `/plugin/fleet/teams/${encodeURIComponent(tid)}/tasks`, {
      subject: '修复路由鉴权',
      writeScopes: ['lib/api/routes/teams.js'],
    })
    assert.equal(taskRes.status, 200)
    assert.equal(taskRes.body.ok, true)
    const taskId = taskRes.body.task.id

    // 4. PATCH /plugin/fleet/teams/:id/tasks/:taskId
    const patchRes = await callRoute('PATCH', `/plugin/fleet/teams/${encodeURIComponent(tid)}/tasks/${encodeURIComponent(taskId)}`, {
      status: 'completed',
      description: '已完成全部路由',
    })
    assert.equal(patchRes.status, 200)
    assert.equal(patchRes.body.task.status, 'completed')
    assert.equal(patchRes.body.task.revision, 2)

    // 5. POST /plugin/fleet/teams/:id/message
    const msgRes = await callRoute('POST', `/plugin/fleet/teams/${encodeURIComponent(tid)}/message`, {
      targetId: 'all',
      text: '所有路由已就绪',
    })
    assert.equal(msgRes.status, 200)
    assert.equal(msgRes.body.ok, true)
    assert.equal(msgRes.body.message.broadcast, true)

    // 6. POST /plugin/fleet/teams/:id/state
    const stateRes = await callRoute('POST', `/plugin/fleet/teams/${encodeURIComponent(tid)}/state`, {
      action: 'pause',
    })
    assert.equal(stateRes.status, 200)
    assert.equal(stateRes.body.status, 'paused')

    // 7. GET /plugin/fleet/trajectories/waterfall
    const wfRes = await callRoute('GET', '/plugin/fleet/trajectories/waterfall?teamId=team-demo')
    assert.equal(wfRes.status, 200)
    assert.equal(wfRes.body.ok, true)
    assert.equal(wfRes.body.tracks.length, 2)
    assert.equal(wfRes.body.tracks[1].parentSessionId, 'lead-1')
    assert.ok(wfRes.body.anomalies.some((a) => a.kind === 'context_spike'))

    // 8. GET /plugin/fleet/trajectories/otel
    const otelRes = await callRoute('GET', '/plugin/fleet/trajectories/otel?teamId=team-demo&serviceName=dsh-fleet-test')
    assert.equal(otelRes.status, 200)
    assert.equal(otelRes.body.ok, true)
    assert.ok(Array.isArray(otelRes.body.resourceSpans))
    assert.equal(otelRes.body.resourceSpans.length, 1)
    const otelSpans = otelRes.body.resourceSpans[0].scopeSpans[0].spans
    assert.ok(otelSpans.length >= 2)
    const attrKeys = new Set(otelSpans[0].attributes.map((a) => a.key))
    for (const key of [
      'gen_ai.system',
      'gen_ai.request.model',
      'gen_ai.operation.name',
      'gen_ai.usage.input_tokens',
      'gen_ai.usage.output_tokens',
      'dsh.session.id',
      'dsh.runtime',
      'dsh.team.id',
    ]) {
      assert.ok(attrKeys.has(key), `missing OTel GenAI attribute "${key}"`)
    }

    // Fallback test when `deps.teams` is omitted (only `deps.dshNative` mocked)
    const fallbackRouter = createApiRouter({
      routes: createTeamRoutes({ dshNative: { listPanes: () => panes } }),
    })
    const fbReq = makeMockRequest('GET', '/plugin/fleet/trajectories/waterfall')
    const fbRes = makeMockResponse()
    await fallbackRouter.dispatch(fbReq, fbRes)
    assert.equal(fbRes.statusCode, 200)
    assert.equal(fbRes.json().tracks.length, 2)

    // Read-only policy blocks writes with 403
    writePolicy = 'read-only'
    const roRes = await callRoute('POST', '/plugin/fleet/teams', { name: 'Should Fail' })
    assert.equal(roRes.status, 403)
    assert.equal(roRes.body.reason, 'policy-denied')

    // Unknown team returns 404
    writePolicy = 'all'
    const notFound = await callRoute('POST', '/plugin/fleet/teams/no-such-team/tasks', { subject: 'x' })
    assert.equal(notFound.status, 404)
    assert.equal(notFound.body.reason, 'unknown-team')

    teamsModule.dispose()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
})

describe('V19 SDK & Transport Parity (HttpAdapter / LiveTransport & FixtureTransport)', () => {
  it('exposes full teams domain parity across HttpAdapter, FixtureAdapter, and transport.js', async () => {
    const fetchLog = []
    const http = new HttpAdapter({
      baseUrl: '/plugin/fleet',
      fetchImpl: async (url, init = {}) => {
        fetchLog.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null })
        return { status: 200, json: async () => ({ ok: true }) }
      },
    })
    const fixture = new FixtureTransport({ scenario: 'busy', delta: 0 })

    // Parity check via createFleetApiClient and transport.js
    const httpClient = createFleetApiClient({ adapter: http })
    const fixtureClient = createFleetApiClient({ adapter: fixture })
    const expectedMethods = [...TEAM_TRANSPORT_METHODS, 'updateTeamMessage', 'convertTeamMessageToTask', 'forwardTeamMessage'].sort()
    assert.deepEqual(Object.keys(httpClient.teams).sort(), expectedMethods)
    assert.deepEqual(Object.keys(fixtureClient.teams).sort(), expectedMethods)
    assert.equal(LiveTransport, HttpAdapter)
    assert.equal(FixtureAdapter, FixtureTransport)
    assert.deepEqual(Object.keys(createTeamsDomain(fixture)).sort(), expectedMethods)

    // Verify HttpAdapter routes & methods
    await httpClient.teams.getTeams()
    await httpClient.teams.createTeam({ name: 'T', blueprintId: 'fullstack-squad' })
    await httpClient.teams.createTeamTask('team-1', { subject: 'S1' })
    await httpClient.teams.updateTeamTask('team-1', 'task-1', { status: 'completed' })
    await httpClient.teams.sendTeamMessage('team-1', { targetId: 'all', text: 'hi' })
    await httpClient.teams.setTeamState('team-1', { action: 'pause' })
    await httpClient.teams.getTrajectoryWaterfall({ teamId: 'team-1', limit: 20 })
    await httpClient.teams.exportOtelTrace({ teamId: 'team-1', serviceName: 'dsh-fleet' })

    assert.deepEqual(fetchLog.map((e) => `${e.method} ${e.url}`), [
      'GET /plugin/fleet/teams',
      'POST /plugin/fleet/teams',
      'POST /plugin/fleet/teams/team-1/tasks',
      'PATCH /plugin/fleet/teams/team-1/tasks/task-1',
      'POST /plugin/fleet/teams/team-1/message',
      'POST /plugin/fleet/teams/team-1/state',
      'GET /plugin/fleet/trajectories/waterfall?teamId=team-1&limit=20',
      'GET /plugin/fleet/trajectories/otel?teamId=team-1&serviceName=dsh-fleet',
    ])

    // Verify enriched FixtureTransport panes (preserving existing w1:p1..p5!)
    const state = await fixture.getState()
    const paneIds = new Set(state.panes.map((p) => p.id))
    for (const preserved of ['w1:p1', 'w1:p2', 'w1:p3', 'w1:p4', 'w1:p5']) {
      assert.ok(paneIds.has(preserved), `FixtureTransport must preserve existing pane ${preserved}`)
    }
    const leadPane = state.panes.find((p) => p.id === 'dsh:lead-1')
    const subPane = state.panes.find((p) => p.id === 'dsh:sub-1')
    const acpPane = state.panes.find((p) => p.id === 'acp:opencode-1')
    assert.ok(leadPane && leadPane.runtime === 'dsh-native')
    assert.ok(subPane && subPane.runtime === 'dsh-subagent' && subPane.parentSessionId === 'lead-1' && subPane.teamId === 'team-dsh-1')
    assert.ok(acpPane && acpPane.runtime === 'acp')

    // Verify FixtureTransport teams fixture + conflict + DAG auto-unlock + waterfall + OTel
    const teamsSnap = await fixtureClient.teams.getTeams()
    assert.equal(teamsSnap.ok, true)
    assert.ok(teamsSnap.teams.some((t) => t.source === 'dsh-native' && t.id === 'team-dsh-1'))
    assert.ok(teamsSnap.teams.some((t) => t.source === 'fleet-managed' && t.id === 'team-fleet-1'))
    assert.ok(teamsSnap.writeScopeConflicts.length >= 1, 'fixture teams must include a writeScopes overlap conflict')

    // Complete t-fl-1 and t-fl-2 in team-fleet-1 -> unlocks t-fl-3 and clears conflict
    await fixtureClient.teams.updateTeamTask('team-fleet-1', 't-fl-1', { status: 'completed' })
    const unlockRes = await fixtureClient.teams.updateTeamTask('team-fleet-1', 't-fl-2', { status: 'completed' })
    assert.equal(unlockRes.ok, true)
    assert.deepEqual(unlockRes.unlockedTaskIds, ['t-fl-3'])
    assert.equal(unlockRes.writeScopeConflicts.length, 0)

    // Create team, create task, send message, pause/disband in FixtureTransport
    const newTeam = await fixtureClient.teams.createTeam({ name: '演示调研组', blueprintId: 'parallel-research' })
    assert.equal(newTeam.ok, true)
    const msgRes = await fixtureClient.teams.sendTeamMessage(newTeam.team.id, { targetId: 'all', text: '启动调研' })
    assert.equal(msgRes.ok, true)
    const disbandRes = await fixtureClient.teams.setTeamState(newTeam.team.id, { action: 'disband' })
    assert.equal(disbandRes.ok, true)

    // Waterfall & OTel from FixtureTransport
    const wf = await fixtureClient.teams.getTrajectoryWaterfall()
    assert.equal(wf.ok, true)
    assert.ok(wf.tracks.length >= 4)
    assert.ok(wf.tracks.some((t) => t.paneId === 'dsh:sub-1' && t.parentSessionId === 'lead-1'))
    const otel = await fixtureClient.teams.exportOtelTrace()
    assert.equal(otel.ok, true)
    assert.ok(Array.isArray(otel.resourceSpans) && otel.resourceSpans.length === 1)

    // Enforce hard rule: zero raw fetch / /plugin/fleet/ outside src/sdk/adapters/http.js
    for (const rel of ['src/sdk/domains/teams.js', 'src/fleet/transport.js']) {
      const src = fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
      assert.equal(/\bfetch\s*\(/.test(src), false, `${rel} must not contain raw fetch`)
      assert.equal(/\/plugin\/fleet\//.test(src), false, `${rel} must not contain /plugin/fleet/ literal`)
    }
  })
})
