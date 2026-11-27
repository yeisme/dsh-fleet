import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { AcpProvider } from '../lib/fleet/providers/acp.js'
import { ProviderRegistry } from '../lib/fleet/providers/registry.js'
import { loadContract, validateDef } from '../lib/fleet/schema.js'

const contract = loadContract()

/**
 * Inline mock ACP JSON-RPC 2.0 stdio agent.
 * Exercises: initialize, session/new, session/prompt, streaming session/update
 * (agent_thought_chunk, agent_message_chunk, tool_call, tool_call_update with diff, plan),
 * incoming session/request_permission -> permission response -> completion, and session/cancel.
 */
const MOCK_ACP_AGENT = `
const readline = require('node:readline')

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
let sessionId = 'acp-sess-1'
let activePromptId = null
let pendingPermissionRpcId = null
let nextAgentRpcId = 100

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}

function sendUpdate(update) {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId, update },
  })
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
        agentCapabilities: { loadSession: false },
        agentInfo: { name: 'mock-acp', title: 'Mock ACP Agent', version: '0.1.0' },
      },
    })
    return
  }

  if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { sessionId },
    })
    return
  }

  if (msg.method === 'session/prompt') {
    activePromptId = msg.id
    const text = msg.params?.prompt?.[0]?.text || ''

    if (text.includes('cancel-me')) {
      sendUpdate({
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'Starting long task...' },
      })
      return
    }

    // 1. Stream reasoning chunks (should coalesce)
    sendUpdate({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'Analyzing ' },
    })
    sendUpdate({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'the repository.' },
    })

    // 2. Stream plan checklist
    sendUpdate({
      sessionUpdate: 'plan',
      entries: [
        { content: 'Inspect config', status: 'completed' },
        { content: 'Patch handler', status: 'in_progress' },
        { content: 'Run tests', status: 'pending' },
      ],
    })

    // 3. Stream tool_call + tool_call_update with structured diff
    sendUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-1',
      title: 'Edit src/app.js',
      kind: 'edit',
      status: 'in_progress',
      locations: [{ path: 'src/app.js' }],
    })
    sendUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-1',
      status: 'completed',
      content: [
        {
          type: 'diff',
          path: 'src/app.js',
          oldText: 'const ok = false',
          newText: 'const ok = true',
        },
      ],
    })

    // 4. Stream assistant message chunks (should coalesce into one text frame)
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Patch ready. ' },
    })
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Need permission to run tests.' },
    })

    // 5. Request interactive permission from client
    pendingPermissionRpcId = nextAgentRpcId++
    send({
      jsonrpc: '2.0',
      id: pendingPermissionRpcId,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: {
          toolCallId: 'tc-2',
          title: 'Run npm test',
          kind: 'execute',
          status: 'pending',
        },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      },
    })
    return
  }

  if (msg.method === 'session/cancel') {
    if (activePromptId !== null) {
      const id = activePromptId
      activePromptId = null
      send({
        jsonrpc: '2.0',
        id,
        result: { stopReason: 'cancelled' },
      })
    }
    return
  }

  // Response from client to our session/request_permission
  if (msg.id === pendingPermissionRpcId && msg.result) {
    pendingPermissionRpcId = null
    const outcome = msg.result.outcome
    const chosen = outcome?.outcome === 'selected' ? outcome.optionId : 'cancelled'
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Permission resolved: ' + chosen + '. ' },
    })
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'All tests passed.' },
    })
    if (activePromptId !== null) {
      const id = activePromptId
      activePromptId = null
      send({
        jsonrpc: '2.0',
        id,
        result: { stopReason: 'end_turn' },
      })
    }
  }
})
`

async function waitFor(predicate, { timeoutMs = 5_000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = predicate()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error('Timed out waiting for condition')
}

describe('AcpProvider: JSON-RPC 2.0 over stdio E2E', () => {
  const providers = []

  afterEach(async () => {
    while (providers.length > 0) {
      const p = providers.pop()
      await p.stop()
    }
  })

  it('connects, streams structured updates, enforces expectRevision on permission answer, and validates against contract.schema.json', async () => {
    const logs = []
    const provider = new AcpProvider({ log: (entry) => logs.push(entry) })
    providers.push(provider)

    let changes = 0
    const unsub = provider.onChange(() => { changes += 1 })

    const pane = await provider.connectSession({
      id: 'codex-acp-1',
      name: 'codex-acp-1',
      command: process.execPath,
      args: ['-e', MOCK_ACP_AGENT],
      cwd: process.cwd(),
    })

    assert.equal(pane.id, 'acp:codex-acp-1')
    assert.equal(pane.agent.kind, 'acp')
    assert.equal(pane.agent.name, 'codex-acp-1')
    assert.equal(pane.status, 'idle')
    assert.equal(pane.writable, true)
    assert.deepEqual(validateDef(contract, 'Pane', pane).errors, [])

    const secretPrompt = 'SECRET_PROMPT_TOKEN_9912 fix the bug'
    const promptRes = await provider.act({ verb: 'prompt', pane: pane.id, text: secretPrompt })
    assert.equal(promptRes.ok, true)
    assert.equal(promptRes.verb, 'prompt')

    // Wait until the mock ACP agent sends session/request_permission and transitions pane to blocked
    const blockedPane = await waitFor(() => {
      const current = provider.listPanes().find((p) => p.id === pane.id)
      return current?.status === 'blocked' ? current : null
    })
    assert.deepEqual(validateDef(contract, 'Pane', blockedPane).errors, [])

    // Screen shows the permission question and options
    const screen = await provider.screen(pane.id)
    assert.deepEqual(validateDef(contract, 'ScreenResponse', screen).errors, [])
    assert.match(screen.text, /Run npm test/)
    assert.match(screen.text, /allow-once/)
    assert.equal(screen.revision, blockedPane.revision)

    // Stale expectRevision MUST fail with 409 screen-changed and never auto-retry
    await assert.rejects(
      () => provider.act({
        verb: 'answer',
        pane: pane.id,
        text: 'allow-once',
        expectRevision: blockedPane.revision - 1,
      }),
      (err) => {
        assert.equal(err.status, 409)
        assert.equal(err.reason, 'screen-changed')
        assert.equal(err.detail?.revision, blockedPane.revision)
        assert.ok(!err.message.includes('allow-once'))
        return true
      },
    )

    // Still blocked after stale refusal
    assert.equal(provider.listPanes()[0].status, 'blocked')

    // Valid expectRevision resolves permission and resumes working -> done
    const answerRes = await provider.act({
      verb: 'answer',
      pane: pane.id,
      text: '1',
      expectRevision: blockedPane.revision,
    })
    assert.equal(answerRes.ok, true)
    assert.equal(answerRes.verb, 'answer')

    const donePane = await waitFor(() => {
      const current = provider.listPanes().find((p) => p.id === pane.id)
      return current?.status === 'done' ? current : null
    })
    assert.equal(donePane.completionSeq, 1)
    assert.deepEqual(validateDef(contract, 'Pane', donePane).errors, [])

    // Validate FramesResponse and every Frame against contract.schema.json
    const framesRes = await provider.frames(pane.id)
    assert.deepEqual(validateDef(contract, 'FramesResponse', framesRes).errors, [])
    assert.equal(framesRes.source, 'transcript')
    assert.equal(framesRes.sessionId, 'acp-sess-1')

    const kinds = framesRes.frames.map((f) => f.kind)
    assert.ok(kinds.includes('session'))
    assert.ok(kinds.includes('reasoning'))
    assert.ok(kinds.includes('work'))
    assert.ok(kinds.includes('text'))

    // Verify reasoning chunks coalesced into one frame
    const reasoningFrames = framesRes.frames.filter((f) => f.kind === 'reasoning')
    assert.equal(reasoningFrames.length, 1)
    assert.equal(reasoningFrames[0].text, 'Analyzing the repository.')

    // Verify plan checklist rendered as system text frame
    const planFrame = framesRes.frames.find((f) => f.kind === 'text' && f.role === 'system' && f.text.includes('### Plan'))
    assert.ok(planFrame)
    assert.match(planFrame.text, /- \[x\] Inspect config/)
    assert.match(planFrame.text, /- \[-\] Patch handler/)
    assert.match(planFrame.text, /- \[ \] Run tests/)

    // Verify tool_call + tool_call_update mapped to work frame + structured diff system frame
    const workFrame = framesRes.frames.find((f) => f.kind === 'work')
    assert.ok(workFrame)
    assert.equal(workFrame.rows.length, 1)
    assert.equal(workFrame.rows[0].verb, 'edit')
    assert.equal(workFrame.rows[0].object, 'Edit src/app.js')
    assert.equal(workFrame.rows[0].outcome, 'ok')
    assert.equal(typeof workFrame.rows[0].ms, 'number')

    const diffFrame = framesRes.frames.find((f) => f.kind === 'text' && f.role === 'system' && f.text.includes('```diff'))
    assert.ok(diffFrame)
    assert.match(diffFrame.text, /-const ok = false/)
    assert.match(diffFrame.text, /\+const ok = true/)

    // Verify assistant message chunks coalesced cleanly
    const assistantFrames = framesRes.frames.filter((f) => f.kind === 'text' && f.role === 'assistant')
    assert.equal(assistantFrames.length, 2)
    assert.equal(assistantFrames[0].text, 'Patch ready. Need permission to run tests.')
    assert.equal(assistantFrames[1].text, 'Permission resolved: allow-once. All tests passed.')

    // Verify prompt/answer text NEVER leaked into logs
    const serializedLogs = JSON.stringify(logs)
    assert.ok(!serializedLogs.includes(secretPrompt))
    assert.ok(!serializedLogs.includes('allow-once'))
    assert.ok(changes > 0)
    unsub()
  })

  it('sends session/cancel on interrupt and integrates cleanly with ProviderRegistry', async () => {
    const provider = new AcpProvider()
    providers.push(provider)

    const registry = new ProviderRegistry()
    registry.register(provider)

    const pane = await provider.connectSession({
      id: 'cancel-bot',
      command: process.execPath,
      args: ['-e', MOCK_ACP_AGENT],
      cwd: process.cwd(),
    })

    const listed = registry.listPanes()
    assert.equal(listed.length, 1)
    assert.equal(listed[0].id, 'acp:cancel-bot')

    await registry.act({ verb: 'prompt', pane: pane.id, text: 'cancel-me' })
    await waitFor(() => registry.listPanes()[0]?.status === 'working')

    const intRes = await registry.act({ verb: 'interrupt', pane: pane.id })
    assert.equal(intRes.ok, true)
    assert.equal(intRes.verb, 'interrupt')

    const idlePane = await waitFor(() => {
      const current = registry.listPanes().find((p) => p.id === pane.id)
      return current?.status === 'idle' ? current : null
    })
    assert.deepEqual(validateDef(contract, 'Pane', idlePane).errors, [])

    const framesRes = await registry.frames(pane.id)
    assert.deepEqual(validateDef(contract, 'FramesResponse', framesRes).errors, [])

    await registry.stop()
    assert.equal(registry.listPanes().length, 0)
  })
})
