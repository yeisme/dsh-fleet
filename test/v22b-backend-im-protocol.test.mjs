import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TeamOrchestrator, buildAgentDispatchPrompt } from '../lib/fleet/team-orchestrator.js'
import { createTeamRoutes } from '../lib/api/routes/teams.js'
import { ExternalBotProvider } from '../lib/fleet/providers/external-bots.js'
import { registerRoutes as registerBotRoutes } from '../lib/api/routes/bots.js'
import { createApiRouter } from '../lib/api/router.js'
import { loadContract, validateDef } from '../lib/fleet/schema.js'
import { createFleetApiClient } from '../src/sdk/fleet-api-client.js'
import { HttpAdapter } from '../src/sdk/adapters/http.js'
import { FixtureAdapter } from '../src/sdk/adapters/fixture.js'

const contract = loadContract()

function makeReq(method, pathname, body = undefined) {
  const raw = body !== undefined ? JSON.stringify(body) : ''
  return {
    method,
    url: pathname,
    headers: {
      host: '127.0.0.1:3082',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    async *[Symbol.asyncIterator]() {
      if (raw) yield Buffer.from(raw, 'utf8')
    },
  }
}

function makeRes() {
  let statusCode = 200
  const headers = {}
  const chunks = []
  return {
    get statusCode() { return statusCode },
    set statusCode(v) { statusCode = v },
    setHeader(k, v) { headers[String(k).toLowerCase()] = v },
    writeHead(code, hdrs = {}) {
      statusCode = code
      for (const [k, v] of Object.entries(hdrs)) headers[String(k).toLowerCase()] = v
    },
    end(chunk) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
    },
    json() {
      const text = Buffer.concat(chunks).toString('utf8')
      return text ? JSON.parse(text) : null
    },
    text() {
      return Buffer.concat(chunks).toString('utf8')
    },
  }
}

async function dispatch(router, method, pathname, body = undefined) {
  const req = makeReq(method, pathname, body)
  const res = makeRes()
  await router.dispatch(req, res)
  return { status: res.statusCode, body: res.json(), text: res.text() }
}

describe('V22-B buildAgentDispatchPrompt', () => {
  it('returns clean text unchanged when no structured context is provided', () => {
    assert.equal(buildAgentDispatchPrompt('hello team'), 'hello team')
    assert.equal(buildAgentDispatchPrompt('plain msg', { replyTo: null, attachments: [], mentions: [] }), 'plain msg')
  })

  it('appends structured [引用消息], [关联文件], and [关联任务] sections cleanly', () => {
    const prompt = buildAgentDispatchPrompt('请检查这段变更', {
      replyTo: { messageId: 'msg-1', sender: 'lead', excerpt: '之前发现路由冲突', attachmentLabel: 'teams.js' },
      attachments: [
        { kind: 'file', path: 'lib/api/routes/teams.js', title: 'teams.js', added: 42, removed: 3 },
        { kind: 'task', id: 'T-12', title: '修复路由', status: 'in_progress' },
      ],
      mentions: [
        { kind: 'file', id: 'lib/api/routes/teams.js', label: 'teams.js' },
        { kind: 'file', id: 'lib/fleet/team-orchestrator.js', label: 'team-orchestrator.js' },
        { kind: 'checkpoint', id: 'CP-08', label: '安全快照' },
      ],
    })
    assert.ok(prompt.startsWith('请检查这段变更\n\n'))
    assert.ok(prompt.includes('[引用消息]\nlead: 之前发现路由冲突 (teams.js)'))
    assert.ok(prompt.includes('[关联文件]\n- lib/api/routes/teams.js (+42 -3)\n- lib/fleet/team-orchestrator.js'))
    assert.ok(prompt.includes('[关联任务]\n- #T-12 修复路由 [in_progress]\n- #CP-08 安全快照'))
  })
})

describe('V22-B TeamOrchestrator IM Protocol, Multi-Target @Mentions, @Bot Cross-Routing, Pin/Ack, To-Task & Forward', () => {
  it('supports backward-compatible teams.json loading, multi-target @mentions, @bot routing, threading, pin/ack, to-task, and forward', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'v22b-teams-'))
    const teamsPath = join(dir, 'teams.json')
    try {
      // Seed legacy teams.json with an old-format message lacking V22-B fields.
      writeFileSync(teamsPath, JSON.stringify({
        version: 1,
        updatedAt: 1_700_000_000_000,
        teams: [{
          id: 'team-legacy',
          name: 'Legacy Team',
          members: [
            { id: 'm-lead', paneId: 'p-lead', name: 'lead', role: 'lead', runtime: 'herdr' },
            { id: 'm-coder', paneId: 'p-coder', name: 'coder', role: 'teammate', runtime: 'herdr' },
            { id: 'm-rev', paneId: 'p-rev', name: 'reviewer', role: 'teammate', runtime: 'herdr' },
          ],
          tasks: [],
          messages: [{
            id: 'msg-old-1',
            teamId: 'team-legacy',
            sender: 'user',
            targetId: 'all',
            text: 'legacy message',
            at: 1_700_000_000_000,
          }],
        }],
      }))

      const dispatchedActs = []
      const service = {
        state: () => ({ panes: [], policy: { write: 'all' } }),
        async act(req) {
          dispatchedActs.push(req)
          return { ok: true }
        },
      }

      const webhookCalls = []
      const botProvider = new ExternalBotProvider({
        now: () => 1_700_000_010_000,
        fetcher: async (url, init) => {
          webhookCalls.push({ url, body: JSON.parse(init.body) })
          return { ok: true, status: 200 }
        },
      })
      botProvider.register({
        id: 'ci-bot',
        display: 'CI Bot',
        callbackUrl: 'http://127.0.0.1:4999/hook?token=super-secret-xyz',
      })

      const orch = new TeamOrchestrator({
        service,
        botProvider,
        teamsPath,
        claudeTeamsDir: false,
        now: () => 1_700_000_020_000,
      })

      // 1. Legacy message normalized safely with defaults.
      const legacyTeam = orch.getTeam('team-legacy')
      assert.equal(legacyTeam.messages.length, 1)
      assert.deepEqual(legacyTeam.messages[0].mentions, [])
      assert.equal(legacyTeam.messages[0].replyTo, null)
      assert.equal(legacyTeam.messages[0].threadParentId, null)
      assert.deepEqual(legacyTeam.messages[0].attachments, [])
      assert.equal(legacyTeam.messages[0].linkedTaskId, null)
      assert.equal(legacyTeam.messages[0].pinned, false)
      assert.deepEqual(legacyTeam.messages[0].acks, [])

      // 2. Multi-target @member fan-out + @bot cross-routing + replyTo + attachments.
      const sendRes = await orch.sendMessage('team-legacy', {
        text: '@coder @reviewer @bot:ci-bot 请一起看下这个修复',
        sender: 'lead',
        mentions: [
          { kind: 'member', id: 'm-coder', label: 'coder' },
          { kind: 'member', id: 'm-rev', label: 'reviewer' },
          { kind: 'bot', id: 'bot:ci-bot', label: 'CI Bot' },
        ],
        replyTo: { messageId: 'msg-old-1' },
        attachments: [
          { kind: 'file', path: 'lib/fleet/team-orchestrator.js', title: 'team-orchestrator.js', added: 50, removed: 4 },
        ],
      })
      assert.equal(sendRes.ok, true)
      assert.equal(sendRes.message.broadcast, false)
      assert.deepEqual(sendRes.message.targetIds, ['m-coder', 'm-rev', 'bot:ci-bot'])
      assert.equal(sendRes.message.replyTo.excerpt, 'legacy message')
      // Only coder and reviewer received service.act (NOT m-lead!)
      assert.equal(dispatchedActs.length, 2)
      assert.deepEqual(dispatchedActs.map((a) => a.pane), ['p-coder', 'p-rev'])
      assert.ok(dispatchedActs[0].text.includes('[引用消息]'))
      assert.ok(dispatchedActs[0].text.includes('[关联文件]'))
      // Bot received cross-routed message via botProvider
      assert.equal(webhookCalls.length, 1)
      assert.equal(webhookCalls[0].body.verb, 'prompt')
      assert.ok(webhookCalls[0].body.text.includes('lib/fleet/team-orchestrator.js'))
      const botFrames = await botProvider.getBotFrames('ci-bot')
      assert.equal(botFrames.frames.length, 1)
      assert.equal(botFrames.frames[0].role, 'user')

      // 3. Thread reply + @all broadcast.
      const threadRes = await orch.sendMessage('team-legacy', {
        text: '@所有人 补充一下上下文',
        mentions: [{ kind: 'all', id: 'all', label: '所有人' }],
        threadParentId: sendRes.message.id,
      })
      assert.equal(threadRes.ok, true)
      assert.equal(threadRes.message.broadcast, true)
      assert.equal(threadRes.message.threadParentId, sendRes.message.id)
      assert.equal(dispatchedActs.length, 5) // +3 members

      // 4. Pin / Unpin / Ack toggle / Link-task.
      const pinRes = orch.updateMessage('team-legacy', sendRes.message.id, { action: 'pin' })
      assert.equal(pinRes.ok, true)
      assert.equal(pinRes.message.pinned, true)

      const unpinRes = orch.updateMessage('team-legacy', sendRes.message.id, { action: 'unpin' })
      assert.equal(unpinRes.message.pinned, false)

      const ack1 = orch.updateMessage('team-legacy', sendRes.message.id, { action: 'ack', ackKind: 'reviewing', by: 'reviewer' })
      assert.equal(ack1.message.acks.length, 1)
      assert.equal(ack1.message.acks[0].kind, 'reviewing')
      // Toggle off same (kind, by)
      const ack2 = orch.updateMessage('team-legacy', sendRes.message.id, { action: 'ack', ackKind: 'reviewing', by: 'reviewer' })
      assert.equal(ack2.message.acks.length, 0)

      // 5. Convert message to shared task -> sets linkedTaskId and inherits file writeScopes.
      const toTaskRes = await orch.convertMessageToTask('team-legacy', sendRes.message.id, {
        subject: '审校 IM 协议路由',
      })
      assert.equal(toTaskRes.ok, true)
      assert.equal(toTaskRes.task.subject, '审校 IM 协议路由')
      assert.deepEqual(toTaskRes.task.writeScopes, ['lib/fleet/team-orchestrator.js'])
      assert.equal(toTaskRes.task.ownerId, 'm-coder')
      assert.equal(toTaskRes.message.linkedTaskId, toTaskRes.task.id)

      // 6. Forward message to another member & directly to bot.
      const fwdMember = await orch.forwardMessage('team-legacy', sendRes.message.id, {
        targetId: 'm-lead',
        note: '请 Lead 知悉',
      })
      assert.equal(fwdMember.ok, true)
      assert.equal(fwdMember.target, 'team')
      assert.ok(fwdMember.message.text.includes('请 Lead 知悉'))
      assert.equal(fwdMember.message.attachments.length, 1)

      const fwdBot = await orch.forwardMessage('team-legacy', sendRes.message.id, {
        botId: 'bot:ci-bot',
        note: '触发回归',
      })
      assert.equal(fwdBot.ok, true)
      assert.equal(fwdBot.target, 'bot')
      assert.equal(fwdBot.delivery.dispatched, true)
      assert.equal(webhookCalls.length, 2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('V22-B ExternalBotProvider & HTTP Routes (Frames, Cards, Commands, Security)', () => {
  it('supports extended metadata, card frames, local & webhook messaging, card actions, and never echoes secrets', async () => {
    const secretToken = 'sk-top-secret-998877'
    const secretUrl = `http://127.0.0.1:4888/callback?token=${secretToken}`
    const callbackPayloads = []
    let failNextCallback = false

    const provider = new ExternalBotProvider({
      now: () => 1_700_000_000_000,
      fetcher: async (url, init) => {
        callbackPayloads.push({ url, body: JSON.parse(init.body) })
        if (failNextCallback) return { ok: false, status: 500 }
        return { ok: true, status: 200 }
      },
    })

    // Register bot with metadata (commands omitted -> defaults to /ping, /status, /help)
    const pane = provider.register({
      id: 'deploy-bot',
      display: 'Deploy Bot',
      description: '发布与审批机器人',
      avatarTone: 'emerald',
      boundTeamIds: ['team-1'],
      callbackUrl: secretUrl,
    })
    assert.deepEqual(validateDef(contract, 'Pane', pane).errors, [])

    const bots = provider.listBots()
    assert.equal(bots.length, 1)
    assert.equal(bots[0].description, '发布与审批机器人')
    assert.equal(bots[0].avatarTone, 'emerald')
    assert.deepEqual(bots[0].boundTeamIds, ['team-1'])
    assert.deepEqual(bots[0].commands.map((c) => c.name), ['/ping', '/status', '/help'])
    assert.equal(JSON.stringify(bots).includes(secretToken), false)
    assert.equal(JSON.stringify(bots).includes('127.0.0.1:4888'), false)

    // Existing contract frames without optional fields remain 100% contract-schema compliant.
    const plainText = provider.recordEvent('deploy-bot', { kind: 'text', role: 'assistant', text: 'ready' })
    assert.deepEqual(validateDef(contract, 'Frame', plainText).errors, [])
    assert.equal('attachments' in plainText, false)

    // Text frame with attachments + replyTo
    const richText = provider.recordEvent('deploy-bot', {
      kind: 'text',
      role: 'assistant',
      text: '已生成构建报告',
      attachments: [{ kind: 'file', path: 'dist/report.json', title: 'report.json' }],
      replyTo: { messageId: plainText.id, sender: 'assistant', excerpt: 'ready' },
    })
    assert.equal(richText.attachments.length, 1)
    assert.equal(richText.replyTo.messageId, plainText.id)

    // Card frame
    const card = provider.recordEvent('deploy-bot', {
      kind: 'card',
      id: 'card-approve-1',
      tone: 'warning',
      title: '发布审批 #42',
      summary: '确认发布到 staging 3082',
      fields: [{ label: '分支', value: 'v22b-lane1-backend' }],
      actions: [
        { id: 'approve', label: '批准', style: 'primary' },
        { id: 'reject', label: '拒绝', style: 'danger' },
      ],
    })
    assert.equal(card.kind, 'card')
    assert.equal(card.resolvedAction, null)

    // Local-only bot (no callbackUrl) succeeds gracefully on sendUserMessage
    provider.register({ id: 'local-bot', display: 'Local Bot' })
    const localMsg = await provider.sendUserMessage('local-bot', { text: 'hello local', command: '/ping' })
    assert.equal(localMsg.ok, true)
    assert.equal(localMsg.localOnly, true)
    assert.equal(localMsg.dispatched, false)
    assert.equal(localMsg.frame.text, '/ping hello local')

    // HTTP routes via createApiRouter (bots + teams)
    const dir = mkdtempSync(join(tmpdir(), 'v22b-routes-'))
    let writePolicy = 'all'
    try {
      const orch = new TeamOrchestrator({
        botProvider: provider,
        teamsPath: join(dir, 'teams.json'),
        claudeTeamsDir: false,
      })
      const createdTeam = await orch.createTeam({ name: 'Route Test Team' })
      const teamId = createdTeam.team.id
      const sent = await orch.sendMessage(teamId, { text: '测试路由消息' })
      const msgId = sent.message.id

      const deps = {
        botProvider: provider,
        teams: orch,
        policy: () => ({ write: writePolicy }),
      }
      const router = createApiRouter({
        routes: [
          ...registerBotRoutes(deps),
          ...createTeamRoutes(deps),
        ],
      })

      // GET /plugin/fleet/bots/:id/frames
      const framesRes = await dispatch(router, 'GET', '/plugin/fleet/bots/deploy-bot/frames?limit=10')
      assert.equal(framesRes.status, 200)
      assert.equal(framesRes.body.ok, true)
      assert.equal(framesRes.body.id, 'bot:deploy-bot')
      assert.equal(framesRes.body.frames.length, 3)

      // POST /plugin/fleet/bots/:id/message
      const msgRes = await dispatch(router, 'POST', '/plugin/fleet/bots/deploy-bot/message', {
        text: '请检查最新提交',
        attachments: [{ kind: 'file', path: 'lib/api/routes/bots.js', title: 'bots.js' }],
      })
      assert.equal(msgRes.status, 200)
      assert.equal(msgRes.body.ok, true)
      assert.equal(msgRes.body.dispatched, true)
      assert.equal(msgRes.text.includes(secretToken), false)

      // POST /plugin/fleet/bots/:id/card-action
      const cardRes = await dispatch(router, 'POST', '/plugin/fleet/bots/deploy-bot/card-action', {
        frameId: 'card-approve-1',
        actionId: 'approve',
        actor: 'lead',
      })
      assert.equal(cardRes.status, 200)
      assert.equal(cardRes.body.ok, true)
      assert.equal(cardRes.body.frame.resolvedAction.actionId, 'approve')
      assert.equal(cardRes.body.frame.resolvedAction.label, '批准')
      assert.equal(cardRes.body.dispatched, true)
      assert.equal(callbackPayloads.at(-1).body.verb, 'card-action')

      // Failed webhook error must NEVER echo callbackUrl/secretToken
      failNextCallback = true
      const errRes = await dispatch(router, 'POST', '/plugin/fleet/bots/deploy-bot/message', { text: 'trigger fail' })
      assert.equal(errRes.status, 502)
      assert.equal(errRes.text.includes(secretToken), false)
      assert.equal(errRes.text.includes('127.0.0.1:4888'), false)
      failNextCallback = false

      // Teams HTTP routes: PATCH message, POST to-task, POST forward
      const patchMsg = await dispatch(router, 'PATCH', `/plugin/fleet/teams/${teamId}/messages/${msgId}`, { action: 'pin' })
      assert.equal(patchMsg.status, 200)
      assert.equal(patchMsg.body.message.pinned, true)

      const toTask = await dispatch(router, 'POST', `/plugin/fleet/teams/${teamId}/messages/${msgId}/to-task`, { subject: '路由转任务' })
      assert.equal(toTask.status, 200)
      assert.equal(toTask.body.task.subject, '路由转任务')
      assert.equal(toTask.body.message.linkedTaskId, toTask.body.task.id)

      const fwd = await dispatch(router, 'POST', `/plugin/fleet/teams/${teamId}/messages/${msgId}/forward`, { botId: 'bot:local-bot', note: '转交本地 Bot' })
      assert.equal(fwd.status, 200)
      assert.equal(fwd.body.forwarded, true)
      assert.equal(fwd.body.target, 'bot')

      // Read-only policy enforcement on both teams & bots write routes
      writePolicy = 'read-only'
      const roTeam = await dispatch(router, 'PATCH', `/plugin/fleet/teams/${teamId}/messages/${msgId}`, { action: 'unpin' })
      assert.equal(roTeam.status, 403)
      const roBot = await dispatch(router, 'POST', '/plugin/fleet/bots/deploy-bot/message', { text: 'blocked' })
      assert.equal(roBot.status, 403)
      const roCard = await dispatch(router, 'POST', '/plugin/fleet/bots/deploy-bot/card-action', { frameId: 'card-approve-1', actionId: 'reject' })
      assert.equal(roCard.status, 403)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('V22-B SDK Domains & Adapters (HttpAdapter + FixtureAdapter parity)', () => {
  it('supports all new Team IM and Bot IM methods on FixtureAdapter and HttpAdapter', async () => {
    const fixture = createFleetApiClient({ adapter: new FixtureAdapter({ scenario: 'busy', delta: 0 }) })

    // Bots fixture flow
    const botsList = await fixture.bots.listBots()
    assert.equal(botsList.ok, true)
    assert.ok(botsList.bots.length >= 2)
    const botId = botsList.bots[0].id

    const framesRes = await fixture.bots.getBotFrames(botId)
    assert.equal(framesRes.ok, true)
    const cardFrame = framesRes.frames.find((f) => f.kind === 'card')
    assert.ok(cardFrame, 'fixture bot should include an interactive card frame')

    const msgRes = await fixture.bots.sendBotMessage(botId, { text: '/status' })
    assert.equal(msgRes.ok, true)
    assert.equal(msgRes.frame.role, 'user')

    const cardRes = await fixture.bots.triggerBotCardAction(botId, {
      frameId: cardFrame.id,
      actionId: cardFrame.actions[0].id,
      actor: 'tester',
    })
    assert.equal(cardRes.ok, true)
    assert.equal(cardRes.frame.resolvedAction.actionId, cardFrame.actions[0].id)

    // Teams fixture flow
    const teamsSnap = await fixture.teams.getTeams()
    const teamId = teamsSnap.teams[0].id
    const sent = await fixture.teams.sendTeamMessage(teamId, {
      text: 'fixture rich message',
      attachments: [{ kind: 'file', path: 'src/sdk/domains/teams.js', title: 'teams.js' }],
    })
    assert.equal(sent.ok, true)
    const msgId = sent.message.id

    const pinned = await fixture.teams.updateTeamMessage(teamId, msgId, { action: 'pin' })
    assert.equal(pinned.ok, true)
    assert.equal(pinned.message.pinned, true)

    const toTask = await fixture.teams.convertTeamMessageToTask(teamId, msgId, { subject: 'SDK 转任务' })
    assert.equal(toTask.ok, true)
    assert.equal(toTask.message.linkedTaskId, toTask.task.id)

    const fwd = await fixture.teams.forwardTeamMessage(teamId, msgId, { botId })
    assert.equal(fwd.ok, true)
    assert.equal(fwd.forwarded, true)

    // HttpAdapter route literals & HTTP methods check
    const calls = []
    const httpClient = createFleetApiClient({
      adapter: new HttpAdapter({
        baseUrl: 'http://127.0.0.1:3082/plugin/fleet',
        fetchImpl: async (url, init = {}) => {
          calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null })
          return { status: 200, json: async () => ({ ok: true }) }
        },
      }),
    })

    await httpClient.teams.updateTeamMessage('t1', 'm1', { action: 'pin' })
    await httpClient.teams.convertTeamMessageToTask('t1', 'm1', { subject: 'S' })
    await httpClient.teams.forwardTeamMessage('t1', 'm1', { botId: 'bot:ci' })
    await httpClient.bots.getBotFrames('bot:ci', { limit: 20 })
    await httpClient.bots.sendBotMessage('bot:ci', { text: 'hi' })
    await httpClient.bots.triggerBotCardAction('bot:ci', { frameId: 'c1', actionId: 'ok' })

    assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), [
      'PATCH http://127.0.0.1:3082/plugin/fleet/teams/t1/messages/m1',
      'POST http://127.0.0.1:3082/plugin/fleet/teams/t1/messages/m1/to-task',
      'POST http://127.0.0.1:3082/plugin/fleet/teams/t1/messages/m1/forward',
      'GET http://127.0.0.1:3082/plugin/fleet/bots/bot%3Aci/frames?limit=20',
      'POST http://127.0.0.1:3082/plugin/fleet/bots/bot%3Aci/message',
      'POST http://127.0.0.1:3082/plugin/fleet/bots/bot%3Aci/card-action',
    ])
  })
})
