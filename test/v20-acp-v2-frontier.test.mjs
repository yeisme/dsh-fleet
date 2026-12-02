import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { AcpProvider, buildRuntimePayload } from '../lib/fleet/providers/acp.js'
import { createAcpModule } from '../lib/app/modules/acp.js'
import { createApiRouter } from '../lib/api/router.js'
import { registerRoutes as registerAcpRoutes } from '../lib/api/routes/acp.js'
import { FleetBridgedAgent } from '../lib/bridge/fleet-bridged-agent.js'
import { SessionEventMirror } from '../lib/bridge/session-event-mirror.js'
import { loadContract, validateDef } from '../lib/fleet/schema.js'
import { computeTopologySemanticEdges } from '../src/fleet/topology-helpers.js'

const contract = loadContract()

const cleanups = []
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    try { await fn() } catch { /* ignore */ }
  }
})

function makeTmp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function waitFor(predicate, { timeoutMs = 4_000, intervalMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = predicate()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error('Timed out waiting for condition')
}

async function startTestServer(routes) {
  const router = createApiRouter({ routes })
  const server = http.createServer(async (req, res) => {
    await router.dispatch(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  cleanups.push(() => new Promise((resolve) => {
    server.closeAllConnections?.()
    server.close(resolve)
  }))
  const baseUrl = `http://127.0.0.1:${port}`
  const request = async (method, path, body) => {
    const resp = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        connection: 'close',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const json = await resp.json()
    return { status: resp.status, body: json }
  }
  return { baseUrl, request }
}

/**
 * Full-featured V20 ACP v2 Frontier JSON-RPC 2.0 stdio mock server exercising:
 * - initialize with normalized authMethods (command, envVars, url)
 * - session/new with model, mode, thought_level, and speed configOptions
 * - session/set_config_option (including speed switching)
 * - session/update: subagent_spawn / subagent_update / subagent_complete / subagents_update
 * - session/update: plan / plan_operation (add / update / complete / remove / replace)
 * - session/update: available_commands_update
 * - incoming JSON-RPC requests: elicitation/create & session/request_elicitation -> response handling
 * - auth-required prompt failure + JSON-RPC authenticate { methodId } recovery
 */
const MOCK_V20_FRONTIER_AGENT = `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

const sessionId = 'v20-frontier-sess-1'
let activePromptId = null
let pendingElicitId = null
let nextAgentRpcId = 500
let authenticated = process.env.V20_REQUIRE_AUTH !== '1'

const configOptions = [
  {
    id: 'model',
    category: 'model',
    type: 'select',
    currentValue: 'claude-sonnet-4-5',
    options: [
      { value: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
      { value: 'gpt-5-codex', name: 'GPT-5 Codex' },
    ],
  },
  {
    id: 'mode',
    category: 'mode',
    type: 'select',
    currentValue: 'build',
    options: [
      { value: 'build', name: 'Build' },
      { value: 'plan', name: 'Plan' },
    ],
  },
  {
    id: 'speed',
    category: 'speed',
    type: 'select',
    currentValue: 'standard',
    options: [
      { value: 'fast', name: 'Fast' },
      { value: 'standard', name: 'Standard' },
      { value: 'thorough', name: 'Thorough' },
    ],
  },
]

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}
function sendUpdate(update) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } })
}

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let msg
  try { msg = JSON.parse(trimmed) } catch { return }

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'frontier-acp', title: 'Frontier ACP v2', version: '2.0.0' },
        agentCapabilities: { loadSession: true },
        authMethods: [
          {
            id: 'oauth-browser',
            name: 'Browser OAuth',
            description: 'Sign in with browser OAuth',
            url: 'https://auth.example.test/login',
          },
          {
            id: 'cli-login',
            name: 'CLI Login',
            description: 'Run terminal login',
            command: 'frontier login',
            envVars: ['FRONTIER_API_KEY'],
          },
        ],
      },
    })
    return
  }

  if (msg.method === 'session/new') {
    if (process.env.V20_FAIL_NEW_AUTH === '1') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32000, message: 'Unauthenticated: login required' },
      })
      return
    }
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { sessionId, configOptions },
    })
    return
  }

  if (msg.method === 'session/set_config_option') {
    const { configId, value } = msg.params || {}
    const target = configOptions.find((o) => o.id === configId)
    if (target) target.currentValue = value
    if (process.env.V20_EMPTY_CONFIG_RESULT === '1') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} })
    } else {
      send({ jsonrpc: '2.0', id: msg.id, result: { configOptions } })
    }
    return
  }

  if (msg.method === 'authenticate') {
    const methodId = msg.params?.methodId
    if (methodId === 'bad-method') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32000, message: 'Invalid auth method' },
      })
      return
    }
    authenticated = true
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { authenticated: true, methodId, hint: 'Authenticated via ' + methodId },
    })
    return
  }

  if (msg.method === 'session/prompt') {
    activePromptId = msg.id
    const text = msg.params?.prompt?.[0]?.text || ''

    if (!authenticated) {
      activePromptId = null
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32000, message: 'Authentication required before prompting' },
      })
      return
    }

    if (text.includes('scenario:commands')) {
      sendUpdate({
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          { name: '/review', description: 'Review current diff', input: { hint: '[scope]' } },
          { name: 'compact', description: 'Compact conversation history' },
        ],
      })
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      activePromptId = null
      return
    }

    if (text.includes('scenario:subagents')) {
      sendUpdate({
        sessionUpdate: 'subagent_spawn',
        subagentId: 'scout-1',
        title: 'Security Scout',
        status: 'working',
        agentKind: 'claude',
        summary: 'Scanning auth routes',
      })
      sendUpdate({
        sessionUpdate: 'subagent_spawn',
        subagentId: 'a-very-long-subagent-identifier-exceeding-sixty-four-characters-for-clamp-testing-123456789',
        title: 'Deep Analyzer',
        status: 'working',
        summary: 'Running static audit',
      })
      sendUpdate({
        sessionUpdate: 'subagent_update',
        subagentId: 'scout-1',
        status: 'working',
        summary: 'Audited 12 endpoints',
      })
      sendUpdate({
        sessionUpdate: 'subagent_complete',
        subagentId: 'scout-1',
        summary: 'Zero vulnerabilities found',
      })
      sendUpdate({
        sessionUpdate: 'subagents_update',
        subagents: [
          { id: 'writer-2', title: 'Test Writer', status: 'working', agentKind: 'codex', summary: 'Drafting tests' },
        ],
      })
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      activePromptId = null
      return
    }

    if (text.includes('scenario:plan-ops')) {
      sendUpdate({
        sessionUpdate: 'plan',
        entries: [
          { id: 't1', title: 'Design schema', status: 'completed', priority: 'high' },
          { id: 't2', title: 'Implement handler', status: 'in_progress', priority: 'high' },
        ],
      })
      sendUpdate({
        sessionUpdate: 'plan_operation',
        op: 'add',
        entry: { id: 't3', title: 'Write E2E tests', status: 'pending', priority: 'medium' },
      })
      sendUpdate({
        sessionUpdate: 'plan_update',
        op: 'update',
        entry: { id: 't3', title: 'Write E2E & bridge tests', status: 'in_progress', priority: 'high' },
      })
      sendUpdate({
        sessionUpdate: 'plan_operation',
        op: 'complete',
        id: 't2',
      })
      sendUpdate({
        sessionUpdate: 'plan_operation',
        op: 'remove',
        id: 't1',
      })
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      activePromptId = null
      return
    }

    if (text.includes('scenario:elicit-create') || text.includes('scenario:elicit-session')) {
      pendingElicitId = nextAgentRpcId++
      const rpcMethod = text.includes('scenario:elicit-session')
        ? 'session/request_elicitation'
        : 'elicitation/create'
      send({
        jsonrpc: '2.0',
        id: pendingElicitId,
        method: rpcMethod,
        params: {
          requestId: 'elicit-req-' + pendingElicitId,
          title: 'Deploy target confirmation',
          message: 'Choose target environment and release tag',
          requestedSchema: {
            type: 'object',
            required: ['env'],
            properties: {
              env: {
                type: 'string',
                title: 'Environment',
                enum: ['staging', 'production'],
                enumNames: ['Staging', 'Production'],
              },
              dryRun: {
                type: 'boolean',
                title: 'Dry run',
                default: true,
              },
            },
          },
        },
      })
      return
    }

    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Reply:' + text },
    })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
    activePromptId = null
    return
  }

  if (msg.id === pendingElicitId && msg.result) {
    pendingElicitId = null
    const summary = 'Elicitation:' + msg.result.action + ':' + JSON.stringify(msg.result.content || {})
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: summary },
    })
    if (activePromptId !== null) {
      const pid = activePromptId
      activePromptId = null
      send({ jsonrpc: '2.0', id: pid, result: { stopReason: 'end_turn' } })
    }
  }
})
`

describe('V20 ACP v2 Frontier Protocol: subagents, plan-operations, elicitation, commands, speed & auth', () => {
  it('auto-builds ACP subagent tree in listPanes(), attaches Topology delegation arrows, clamps long IDs <= 64, and skips subagent history persistence', async () => {
    const tmpDir = makeTmp('v20-subagents-')
    const acpMod = createAcpModule({
      profilesPath: join(tmpDir, 'profiles.json'),
      historyDir: join(tmpDir, 'history'),
    })
    cleanups.push(() => acpMod.dispose())

    const streamEvents = []
    acpMod.onStreamEvent((ev) => streamEvents.push(ev))

    const parentPane = await acpMod.start({
      id: 'lead-acp',
      command: process.execPath,
      args: ['-e', MOCK_V20_FRONTIER_AGENT],
      cwd: process.cwd(),
      kind: 'claude',
    })
    assert.deepEqual(validateDef(contract, 'Pane', parentPane).errors, [])

    await acpMod.provider.act({ pane: parentPane.id, verb: 'prompt', text: 'scenario:subagents' })
    await waitFor(() => acpMod.list().length >= 4)

    const panes = acpMod.list()
    const subPanes = panes.filter((p) => p.runtime === 'acp-subagent')
    assert.equal(subPanes.length, 3)

    // Validate every subagent pane against contract.schema.json + ID length <= 64
    for (const sp of subPanes) {
      assert.ok([...sp.id].length <= 64, `subagent id exceeds 64 chars: ${sp.id}`)
      assert.equal(sp.runtime, 'acp-subagent')
      assert.equal(sp.parentSessionId, parentPane.id)
      assert.equal(sp.rootSessionId, parentPane.id)
      assert.equal(sp.teamId, parentPane.id)
      assert.ok(Array.isArray(sp.subagentPath) && sp.subagentPath[0] === parentPane.id)
      assert.equal(sp.agent.session.kind, 'acp')
      assert.equal(sp.agent.session.source, 'acp')
      assert.equal(sp.agent.session.parentSessionId, parentPane.id)
      assert.deepEqual(validateDef(contract, 'Pane', sp).errors, [])
    }

    const scout = subPanes.find((p) => p.id === 'acp:lead-acp--sub-scout-1')
    assert.ok(scout, 'expected deterministic acp:<parent>--sub-<child> pane id')
    assert.equal(scout.title, 'Security Scout')
    assert.equal(scout.status, 'done')
    assert.equal(scout.summary, 'Zero vulnerabilities found')
    assert.equal(scout.completionSeq, 1)

    const writer = subPanes.find((p) => p.id === 'acp:lead-acp--sub-writer-2')
    assert.ok(writer)
    assert.equal(writer.agent.kind, 'codex')
    assert.equal(writer.status, 'working')

    // Stream events emitted with { subagent, subagents }
    const subEvents = streamEvents.filter((e) => e.type === 'subagent-update')
    assert.ok(subEvents.length >= 4)
    assert.ok(Array.isArray(subEvents.at(-1).data.subagents))
    assert.equal(subEvents.at(-1).data.subagents.length, 3)

    // Topology delegation arrows attach automatically without any manual config
    const edges = computeTopologySemanticEdges(panes)
    const delegationEdges = edges.filter((e) => e.edgeKind === 'delegation')
    assert.equal(delegationEdges.length, 3)
    for (const edge of delegationEdges) {
      assert.equal(edge.sourcePaneId, parentPane.id)
    }

    // Ephemeral subagents must NOT pollute persisted resumable ACP sessions list
    const persisted = acpMod.listPersisted()
    assert.equal(persisted.some((p) => p.id.includes('--sub-')), false)
  })

  it('tracks structured plan-operations (replace, add, update, complete, remove) on both pane.plan and pane.runtime.plan', async () => {
    const provider = new AcpProvider()
    cleanups.push(() => provider.stop())

    const pane = await provider.connectSession({
      id: 'plan-sess',
      command: process.execPath,
      args: ['-e', MOCK_V20_FRONTIER_AGENT],
      cwd: process.cwd(),
      kind: 'claude',
    })

    const planEvents = []
    provider.onStreamEvent((ev) => {
      if (ev.type === 'plan-update') planEvents.push(ev)
    })

    await provider.act({ pane: pane.id, verb: 'prompt', text: 'scenario:plan-ops' })
    await waitFor(() => planEvents.length >= 5)

    const livePane = provider.listPanes().find((p) => p.id === pane.id)
    assert.deepEqual(validateDef(contract, 'Pane', livePane).errors, [])
    assert.ok(livePane.plan && typeof livePane.plan.updatedAt === 'number')
    assert.deepEqual(livePane.plan, livePane.runtime.plan)

    // After replace([t1, t2]) -> add(t3) -> update(t3) -> complete(t2) -> remove(t1)
    assert.equal(livePane.plan.entries.length, 2)
    assert.deepEqual(
      livePane.plan.entries.map(({ id, title, status, priority }) => ({ id, title, status, priority })),
      [
        { id: 't2', title: 'Implement handler', status: 'completed', priority: 'high' },
        { id: 't3', title: 'Write E2E & bridge tests', status: 'in_progress', priority: 'high' },
      ],
    )
  })

  it('handles elicitation/create & session/request_elicitation, validates requestId, resolves over HTTP POST /elicitation, and enforces read-only policy', async () => {
    const tmpDir = makeTmp('v20-elicit-')
    let writePolicy = 'all'
    const acpMod = createAcpModule({
      profilesPath: join(tmpDir, 'profiles.json'),
      historyDir: join(tmpDir, 'history'),
      policy: () => ({ write: writePolicy }),
    })
    cleanups.push(() => acpMod.dispose())

    const { request } = await startTestServer(registerAcpRoutes({
      acp: acpMod,
      policy: () => writePolicy,
    }))

    const pane = await acpMod.start({
      id: 'elicit-sess',
      command: process.execPath,
      args: ['-e', MOCK_V20_FRONTIER_AGENT],
      cwd: process.cwd(),
      kind: 'claude',
    })

    const elicitEvents = []
    acpMod.onStreamEvent((ev) => {
      if (ev.type === 'elicitation-request' || ev.type === 'elicitation-resolved') {
        elicitEvents.push(ev)
      }
    })

    // 1. elicitation/create flow
    await acpMod.provider.act({ pane: pane.id, verb: 'prompt', text: 'scenario:elicit-create' })
    const blocked = await waitFor(() => {
      const p = acpMod.list().find((x) => x.id === pane.id)
      return p?.status === 'blocked' && p?.pendingElicitation ? p : null
    })

    assert.deepEqual(validateDef(contract, 'Pane', blocked).errors, [])
    assert.equal(blocked.pendingElicitation.title, 'Deploy target confirmation')
    assert.equal(blocked.pendingElicitation.message, 'Choose target environment and release tag')
    assert.equal('rpcId' in blocked.pendingElicitation, false, 'must not expose internal rpcId')
    assert.equal(blocked.pendingElicitation.fields.length, 2)
    assert.equal(blocked.pendingElicitation.fields[0].name, 'env')
    assert.equal(blocked.pendingElicitation.fields[0].type, 'select')
    assert.equal(blocked.pendingElicitation.fields[0].required, true)
    assert.equal(blocked.pendingElicitation.fields[0].options.length, 2)

    // Stream event received
    const reqEv = elicitEvents.find((e) => e.type === 'elicitation-request')
    assert.ok(reqEv)
    assert.equal(reqEv.data.requestId, blocked.pendingElicitation.requestId)

    // Mismatched requestId returns 409 elicitation-expired
    const mismatch = await request('POST', `/plugin/fleet/acp/sessions/${encodeURIComponent(pane.id)}/elicitation`, {
      requestId: 'wrong-req-id',
      action: 'accept',
      content: { env: 'staging' },
    })
    assert.equal(mismatch.status, 409)
    assert.equal(mismatch.body.reason, 'elicitation-expired')

    // Read-only policy denies with 403
    writePolicy = 'read-only'
    const denied = await request('POST', `/plugin/fleet/acp/sessions/${encodeURIComponent(pane.id)}/elicitation`, {
      requestId: blocked.pendingElicitation.requestId,
      action: 'accept',
      content: { env: 'staging' },
    })
    assert.equal(denied.status, 403)
    writePolicy = 'all'

    // Valid HTTP POST /elicitation resolves, clears pendingElicitation, and resumes turn to done
    const accepted = await request('POST', `/plugin/fleet/acp/sessions/${encodeURIComponent(pane.id)}/elicitation`, {
      requestId: blocked.pendingElicitation.requestId,
      action: 'accept',
      content: { env: 'staging', dryRun: false },
    })
    assert.equal(accepted.status, 200)
    assert.equal(accepted.body.ok, true)
    assert.equal(accepted.body.resolved, true)
    assert.equal(accepted.body.action, 'accept')

    const donePane = await waitFor(() => {
      const p = acpMod.list().find((x) => x.id === pane.id)
      return p?.status === 'done' ? p : null
    })
    assert.equal(donePane.pendingElicitation, undefined)
    const frames = acpMod.getSessionFrames(pane.id)
    assert.ok(frames.some((f) => typeof f.text === 'string' && f.text.includes('Elicitation:accept:') && f.text.includes('"env":"staging"')))

    // Answering again when nothing pending returns 409 no-pending-elicitation
    const noPending = await request('POST', `/plugin/fleet/acp/sessions/${encodeURIComponent(pane.id)}/elicitation`, {
      requestId: blocked.pendingElicitation.requestId,
      action: 'accept',
      content: {},
    })
    assert.equal(noPending.status, 409)
    assert.equal(noPending.body.reason, 'no-pending-elicitation')

    // 2. session/request_elicitation alias + decline action
    await acpMod.provider.act({ pane: pane.id, verb: 'prompt', text: 'scenario:elicit-session' })
    const blocked2 = await waitFor(() => {
      const p = acpMod.list().find((x) => x.id === pane.id)
      return p?.status === 'blocked' && p?.pendingElicitation ? p : null
    })
    const declined = await acpMod.respondElicitation(pane.id, {
      requestId: blocked2.pendingElicitation.requestId,
      action: 'decline',
      content: {},
    })
    assert.equal(declined.ok, true)
    assert.equal(declined.action, 'decline')
    await waitFor(() => acpMod.list().find((x) => x.id === pane.id)?.status === 'done')
  })

  it('exposes availableCommands, parses and switches speed mode via setSessionConfig & HTTP /config, and handles authMethods + authenticateSession', async () => {
    const tmpDir = makeTmp('v20-cmd-speed-auth-')
    const acpMod = createAcpModule({
      profilesPath: join(tmpDir, 'profiles.json'),
      historyDir: join(tmpDir, 'history'),
    })
    cleanups.push(() => acpMod.dispose())

    const { request } = await startTestServer(registerAcpRoutes({ acp: acpMod }))

    const pane = await acpMod.start({
      id: 'frontier-full',
      command: process.execPath,
      args: ['-e', MOCK_V20_FRONTIER_AGENT],
      env: { V20_REQUIRE_AUTH: '1' },
      cwd: process.cwd(),
      kind: 'claude',
    })

    // 1. authMethods normalized from initialize + speed options parsed
    assert.deepEqual(validateDef(contract, 'Pane', pane).errors, [])
    assert.equal(pane.authMethods.length, 2)
    assert.equal(pane.authMethods[0].id, 'oauth-browser')
    assert.equal(pane.authMethods[0].url, 'https://auth.example.test/login')
    assert.equal(pane.authMethods[1].command, 'frontier login')
    assert.deepEqual(pane.authMethods[1].envVars, ['FRONTIER_API_KEY'])
    assert.equal(pane.authRequired, false)
    assert.equal(pane.runtime.speed, 'Standard')
    assert.equal(pane.runtime.currentSpeed, 'standard')
    assert.equal(pane.runtime.speedConfigId, 'speed')
    assert.equal(pane.runtime.speedOptions.length, 3)

    // 2. Switch speed via provider/module + HTTP POST /config
    const speedRes = await request('POST', `/plugin/fleet/acp/sessions/${encodeURIComponent(pane.id)}/config`, {
      speed: 'fast',
    })
    assert.equal(speedRes.status, 200)
    assert.equal(speedRes.body.ok, true)
    assert.equal(speedRes.body.runtime.speed, 'Fast')
    assert.equal(speedRes.body.runtime.currentSpeed, 'fast')

    const speedRes2 = await acpMod.setSessionConfig(pane.id, { speed: 'thorough' })
    assert.equal(speedRes2.ok, true)
    assert.equal(speedRes2.runtime.speed, 'Thorough')
    assert.equal(speedRes2.runtime.currentSpeed, 'thorough')

    // Pure buildRuntimePayload check for speed
    const pureRt = buildRuntimePayload({
      configOptions: [{
        id: 'speed',
        category: 'speed',
        currentValue: 'fast',
        options: [
          { value: 'fast', name: 'Fast' },
          { value: 'standard', name: 'Standard' },
          { value: 'thorough', name: 'Thorough' },
        ],
      }],
    })
    assert.equal(pureRt.speed, 'Fast')
    assert.equal(pureRt.currentSpeed, 'fast')
    assert.equal(pureRt.speedOptions.length, 3)

    // 3. Prompt fails with auth-required error -> marks session.authRequired = true on pane & runtime
    await acpMod.provider.act({ pane: pane.id, verb: 'prompt', text: 'scenario:commands' })
    const authNeededPane = await waitFor(() => {
      const p = acpMod.list().find((x) => x.id === pane.id)
      return p?.authRequired === true ? p : null
    })
    assert.equal(authNeededPane.authRequired, true)
    assert.equal(authNeededPane.runtime.authRequired, true)

    // Invalid auth method -> 401 auth-failed
    const badAuth = await request('POST', `/plugin/fleet/acp/sessions/${encodeURIComponent(pane.id)}/authenticate`, {
      methodId: 'bad-method',
    })
    assert.equal(badAuth.status, 401)
    assert.equal(badAuth.body.reason, 'auth-failed')

    // Valid HTTP POST /authenticate -> clears authRequired and returns hint
    const goodAuth = await request('POST', `/plugin/fleet/acp/sessions/${encodeURIComponent(pane.id)}/authenticate`, {
      methodId: 'oauth-browser',
    })
    assert.equal(goodAuth.status, 200)
    assert.equal(goodAuth.body.ok, true)
    assert.equal(goodAuth.body.authenticated, true)
    assert.equal(goodAuth.body.methodId, 'oauth-browser')
    assert.equal(goodAuth.body.hint, 'Authenticated via oauth-browser')

    const authedPane = acpMod.list().find((x) => x.id === pane.id)
    assert.equal(authedPane.authRequired, false)
    assert.equal(authedPane.runtime.authRequired, false)

    // 4. Now prompt succeeds and emits available_commands_update
    await acpMod.provider.act({ pane: pane.id, verb: 'prompt', text: 'scenario:commands' })
    const withCmds = await waitFor(() => {
      const p = acpMod.list().find((x) => x.id === pane.id)
      return Array.isArray(p?.availableCommands) && p.availableCommands.length === 2 ? p : null
    })
    assert.deepEqual(validateDef(contract, 'Pane', withCmds).errors, [])
    assert.equal(withCmds.availableCommands[0].name, 'review')
    assert.equal(withCmds.availableCommands[0].description, 'Review current diff')
    assert.equal(withCmds.availableCommands[1].name, 'compact')
    assert.deepEqual(withCmds.runtime.availableCommands, withCmds.availableCommands)
  })

  it('bridges elicitation-request via SessionEventMirror to FleetBridgedAgent ctx.userQuestions.ask with Cordis strict-inject safety & double-answer guard', async () => {
    const streamListeners = new Set()
    const elicitationResponses = []
    const acp = {
      onStreamEvent: (fn) => {
        streamListeners.add(fn)
        return () => streamListeners.delete(fn)
      },
      async respondElicitation(id, payload) {
        elicitationResponses.push({ id, ...payload })
        return { ok: true, resolved: true }
      },
    }

    const events = []
    const session = {
      id: 'fleet-acp-elicit-bridge',
      cwd: '/tmp/repo',
      get seq() { return events.length },
      snapshotEvents: () => [...events],
      append: (type, data) => {
        const seq = events.length
        events.push({ type, seq, time: Date.now(), data })
        return seq
      },
    }

    // 1. Cordis strict-inject proxy that THROWS when reading un-injected ctx.userQuestions
    const strictCtx = new Proxy({ on: () => () => {} }, {
      get(target, prop) {
        if (prop in target) return target[prop]
        throw new Error(`cannot get property "${String(prop)}" without inject`)
      },
    })
    const strictAgent = new FleetBridgedAgent({
      ctx: strictCtx,
      session,
      binding: { sessionId: session.id, runtime: 'acp', paneId: 'elicit-1', cwd: '/tmp/repo', agentKind: 'claude' },
      acp,
    })
    cleanups.push(() => strictAgent.dispose())
    const strictResult = await strictAgent.handleAcpElicitationRequest({
      requestId: 'strict-req-1',
      title: 'Confirm',
      message: 'Proceed?',
    })
    assert.equal(strictResult, null, 'must never throw on Cordis strict-inject when userQuestions is absent')
    assert.equal(elicitationResponses.length, 0)

    // 2. Full bridge via SessionEventMirror + userQuestions.ask (answers once in DSH native Q&A)
    const askCalls = []
    let askHandler = async () => ({ action: 'accept', content: { env: 'production' } })
    const userQuestions = {
      async ask(req) {
        askCalls.push(req)
        return await askHandler(req)
      },
    }
    const ctx = {
      userQuestions,
      on: () => () => {},
      emit: () => {},
    }

    const mirror = new SessionEventMirror({ ctx, acp })
    cleanups.push(() => mirror.dispose())
    const binding = { sessionId: session.id, runtime: 'acp', paneId: 'elicit-1', cwd: '/tmp/repo', agentKind: 'claude' }
    await mirror.ensureSessionMirrored({ session, binding, title: 'Elicit Bridge' })

    const agent = new FleetBridgedAgent({
      ctx,
      session,
      binding,
      acp,
      eventMirror: mirror,
    })
    cleanups.push(() => agent.dispose())
    mirror.attachAgent(session.id, agent)

    // Fire elicitation-request stream event
    for (const fn of streamListeners) {
      fn({
        type: 'elicitation-request',
        sessionId: 'acp:elicit-1',
        rawSessionId: 'elicit-1',
        timestamp: Date.now(),
        data: {
          requestId: 'q-1',
          title: 'Choose deploy env',
          message: 'Staging or Production?',
          fields: [{ name: 'env', label: 'Env', type: 'select', required: true, options: [{ value: 'staging', label: 'Staging' }, { value: 'production', label: 'Production' }] }],
        },
      })
    }

    await waitFor(() => elicitationResponses.length === 1)
    assert.equal(askCalls.length, 1)
    assert.equal(askCalls[0].requestId, 'q-1')
    assert.deepEqual(elicitationResponses[0], {
      id: 'elicit-1',
      requestId: 'q-1',
      action: 'accept',
      content: { env: 'production' },
    })

    // 3. Double-answer guard: Fleet UI resolves q-2 first while DSH userQuestions.ask is still open -> ZERO duplicate respondElicitation
    let resolveDeferredAsk
    let abortedSignal = false
    askHandler = (req) => new Promise((resolve) => {
      req.signal.addEventListener('abort', () => { abortedSignal = true })
      resolveDeferredAsk = resolve
    })

    for (const fn of streamListeners) {
      fn({
        type: 'elicitation-request',
        sessionId: 'acp:elicit-1',
        rawSessionId: 'elicit-1',
        timestamp: Date.now(),
        data: {
          requestId: 'q-2',
          title: 'Enter tag',
          message: 'Release tag?',
        },
      })
    }

    await waitFor(() => askCalls.length === 2)

    // Fleet UI resolves q-2 -> emits elicitation-resolved -> mirror calls agent.markElicitationResolved('q-2')
    for (const fn of streamListeners) {
      fn({
        type: 'elicitation-resolved',
        sessionId: 'acp:elicit-1',
        rawSessionId: 'elicit-1',
        timestamp: Date.now(),
        data: { requestId: 'q-2', action: 'accept' },
      })
    }
    await waitFor(() => abortedSignal === true)

    // Even if native UI later settles the deferred promise, double-answer guard prevents duplicate call
    resolveDeferredAsk({ action: 'accept', content: { tag: 'v2.0.0' } })
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(elicitationResponses.length, 1, 'must NEVER double-answer after Fleet UI resolved q-2')
  })
})
