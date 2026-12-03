import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AcpProvider, normalizeAcpEventToFrame } from '../lib/fleet/providers/acp.js'
import { getPersistedAcpSession, getSessionFrames, listPersistedAcpSessions, recordAcpSession } from '../lib/fleet/acp-history.js'
import { createApiRouter } from '../lib/api/router.js'
import { registerRoutes as registerAcpRoutes } from '../lib/api/routes/acp.js'
import { createFleetApiClient, HttpAdapter } from '../src/sdk/fleet-api-client.js'

const MOCK_V14_ACP_AGENT = `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

let sessionId = 'acp-v14-sess-1'
let activePromptId = null
let pendingPermissionRpcId = null
let nextRpcId = 500
let loadedSessionId = null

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
        agentCapabilities: { loadSession: true },
        agentInfo: { name: 'mock-v14-acp', title: 'Mock V14 ACP', version: '1.0.0' },
      },
    })
    return
  }

  if (msg.method === 'session/load') {
    loadedSessionId = msg.params?.sessionId || sessionId
    sessionId = loadedSessionId
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId } })
    return
  }

  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId } })
    return
  }

  if (msg.method === 'session/prompt') {
    activePromptId = msg.id
    const text = msg.params?.prompt?.[0]?.text || ''

    if (text.includes('echo-cwd')) {
      sendUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'cwd=' + process.cwd() + ';loaded=' + String(loadedSessionId) } })
      send({ jsonrpc: '2.0', id: activePromptId, result: { stopReason: 'end_turn' } })
      activePromptId = null
      return
    }

    sendUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Inspecting ' } })
    sendUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'the workspace.' } })
    sendUpdate({
      sessionUpdate: 'plan',
      entries: [
        { content: 'Analyze files', status: 'completed' },
        { content: 'Run verification', status: 'in_progress' },
      ],
    })
    sendUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-edit-1',
      title: 'Edit src/index.js',
      kind: 'edit',
      status: 'in_progress',
      locations: [{ path: 'src/index.js' }],
    })
    sendUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-edit-1',
      status: 'completed',
      content: [{ type: 'diff', path: 'src/index.js', oldText: 'const v = 1', newText: 'const v = 2' }],
    })
    sendUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Ready to run tests.' } })

    pendingPermissionRpcId = nextRpcId++
    send({
      jsonrpc: '2.0',
      id: pendingPermissionRpcId,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: { toolCallId: 'tc-run-1', title: 'Run test suite', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' } },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'allow-always', name: 'Allow always', kind: 'allow_always' },
          { optionId: 'reject-once', name: 'Reject once', kind: 'reject_once' },
        ],
      },
    })
    return
  }

  if (msg.id === pendingPermissionRpcId && msg.result) {
    pendingPermissionRpcId = null
    const outcome = msg.result.outcome
    const choice = outcome?.outcome === 'selected' ? outcome.optionId : 'cancelled'
    sendUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Decision=' + choice } })
    if (activePromptId !== null) {
      const id = activePromptId
      activePromptId = null
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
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

async function startTestServer(routes) {
  const router = createApiRouter({ routes })
  const server = http.createServer((req, res) => { void router.dispatch(req, res) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}/plugin/fleet`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

describe('V14 ACP Live & Resumable Session Engine', () => {
  const cleanups = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      try { await fn() } catch { /* ignore */ }
    }
  })

  it('normalizeAcpEventToFrame converts all 8 ACP JSON-RPC event kinds cleanly', () => {
    const at = 1_760_000_000_000

    const thinking = normalizeAcpEventToFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Step 1' } } },
    }, { seq: 1, at })
    assert.equal(thinking.kind, 'thinking')
    assert.equal(thinking.role, 'assistant')
    assert.equal(thinking.text, 'Step 1')
    assert.equal(thinking.seq, 1)
    assert.equal(thinking.at, at)

    const message = normalizeAcpEventToFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done!' } } },
    }, { seq: 2, at })
    assert.equal(message.kind, 'text')
    assert.equal(message.role, 'assistant')
    assert.equal(message.text, 'Done!')

    const toolCall = normalizeAcpEventToFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-1',
          title: 'Read package.json',
          kind: 'read',
          status: 'in_progress',
          locations: [{ path: 'package.json' }],
        },
      },
    }, { seq: 3, at })
    assert.equal(toolCall.kind, 'tool_call')
    assert.equal(toolCall.toolName, 'Read package.json')
    assert.equal(toolCall.toolStatus, 'in_progress')
    assert.equal(toolCall.path, 'package.json')

    const toolUpdate = normalizeAcpEventToFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-1',
          status: 'completed',
          content: [{ type: 'diff', path: 'src/a.js', oldText: 'a', newText: 'b' }],
        },
      },
    }, { seq: 4, at, toolName: 'Edit src/a.js' })
    assert.equal(toolUpdate.kind, 'tool_result')
    assert.equal(toolUpdate.role, 'tool')
    assert.equal(toolUpdate.toolName, 'Edit src/a.js')
    assert.equal(toolUpdate.toolStatus, 'completed')
    assert.equal(toolUpdate.path, 'src/a.js')
    assert.equal(toolUpdate.diff.oldText, 'a')
    assert.equal(toolUpdate.diff.newText, 'b')

    const plan = normalizeAcpEventToFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: {
          sessionUpdate: 'plan',
          entries: [{ content: 'Run tests', status: 'completed', priority: 'high' }],
        },
      },
    }, { seq: 5, at })
    assert.equal(plan.kind, 'plan')
    assert.equal(plan.plan.length, 1)
    assert.equal(plan.plan[0].content, 'Run tests')
    assert.equal(plan.plan[0].status, 'completed')
    assert.match(plan.text, /- \[x\] Run tests/)

    const diff = normalizeAcpEventToFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: { sessionUpdate: 'diff', path: 'lib/x.js', oldText: 'old', newText: 'new' },
      },
    }, { seq: 6, at })
    assert.equal(diff.kind, 'diff')
    assert.equal(diff.path, 'lib/x.js')
    assert.equal(diff.diff.path, 'lib/x.js')
    assert.match(diff.diff.patch, /-old/)
    assert.match(diff.diff.patch, /\+new/)

    const permission = normalizeAcpEventToFrame({
      jsonrpc: '2.0',
      id: 77,
      method: 'session/request_permission',
      params: {
        sessionId: 's1',
        toolCall: { toolCallId: 'tc-9', title: 'Run git status', kind: 'execute', rawInput: { command: 'git status' } },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      },
    }, { seq: 7, at })
    assert.equal(permission.kind, 'permission_request')
    assert.equal(permission.role, 'system')
    assert.equal(permission.permissionRequest.requestId, 77)
    assert.equal(permission.permissionRequest.command, 'git status')
    assert.equal(permission.permissionRequest.options.length, 2)
    assert.equal(permission.permissionRequest.resolved, false)

    const userMsg = normalizeAcpEventToFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's1', update: { sessionUpdate: 'user_message', content: { type: 'text', text: 'Please fix tests' } } },
    }, { seq: 8, at })
    assert.equal(userMsg.kind, 'user')
    assert.equal(userMsg.role, 'user')
    assert.equal(userMsg.text, 'Please fix tests')

    assert.equal(normalizeAcpEventToFrame(null), null)
    assert.equal(normalizeAcpEventToFrame({}), null)
  })

  it('persists normalized frames to JSONL, resolves permissions (allow_once / allow_always / reject_once), and resumes in original cwd', async () => {
    const historyDir = mkdtempSync(join(tmpdir(), 'dsh-v14-acp-history-'))
    const workDir = mkdtempSync(join(tmpdir(), 'dsh-v14-acp-cwd-'))

    const provider1 = new AcpProvider({ historyDir })
    cleanups.push(() => provider1.stop())

    const pane = await provider1.connectSession({
      id: 'v14-opencode',
      name: 'v14-opencode',
      kind: 'opencode',
      presetId: 'opencode-acp',
      command: process.execPath,
      args: ['-e', MOCK_V14_ACP_AGENT],
      cwd: workDir,
    })

    await provider1.act({ verb: 'prompt', pane: pane.id, text: 'Run checks' })
    await waitFor(() => provider1.listPanes().find((p) => p.id === pane.id)?.status === 'blocked')

    const pending = provider1.getPendingPermission(pane.id)
    assert.ok(pending)
    assert.equal(pending.options.length, 3)

    // Unknown session & mismatched requestId fail cleanly
    const unknownRes = await provider1.respondPermission('acp:missing', { decision: 'allow_once' })
    assert.equal(unknownRes.ok, false)
    assert.equal(unknownRes.reason, 'unknown-session')

    const staleReqRes = await provider1.respondPermission(pane.id, { requestId: '999999', decision: 'allow_once' })
    assert.equal(staleReqRes.ok, false)
    assert.equal(staleReqRes.reason, 'permission-expired')

    // Valid permission decision (allow_always) resolves and logs decision frame
    const resolved = await provider1.respondPermission(pane.id, {
      requestId: pending.requestId,
      decision: 'allow_always',
    })
    assert.equal(resolved.ok, true)
    assert.equal(resolved.resolved, true)
    assert.equal(resolved.optionId, 'allow-always')

    // Second response to already-resolved permission returns clean no-pending-permission
    const duplicate = await provider1.respondPermission(pane.id, { requestId: pending.requestId, decision: 'allow_once' })
    assert.equal(duplicate.ok, false)
    assert.equal(duplicate.reason, 'no-pending-permission')

    await waitFor(() => provider1.listPanes().find((p) => p.id === pane.id)?.status === 'done')

    const liveFrames = provider1.getSessionFrames(pane.id, { limit: 50 })
    const liveKinds = new Set(liveFrames.map((f) => f.kind))
    assert.ok(liveKinds.has('user'))
    assert.ok(liveKinds.has('thinking'))
    assert.ok(liveKinds.has('plan'))
    assert.ok(liveKinds.has('tool_call'))
    assert.ok(liveKinds.has('tool_result'))
    assert.ok(liveKinds.has('diff'))
    assert.ok(liveKinds.has('permission_request'))
    assert.ok(liveKinds.has('text'))
    assert.ok(liveFrames.some((f) => f.text.includes('Decision=allow-always')))
    assert.ok(liveFrames.some((f) => f.text.includes('Permission allow_always')))

    // Stop first provider completely and verify durable JSONL exists on disk
    await provider1.stop()
    const rawJsonl = readFileSync(join(historyDir, 'v14-opencode.jsonl'), 'utf8')
    assert.match(rawJsonl, /"kind":"thinking"/)
    assert.match(rawJsonl, /"kind":"permission_request"/)
    assert.match(rawJsonl, /Decision=allow-always/)
    const persistedMeta = getPersistedAcpSession('acp:v14-opencode', { historyDir })
    assert.ok(persistedMeta)
    assert.equal(persistedMeta.cwd, workDir)
    assert.ok(persistedMeta.frameCount >= 8)
    assert.ok(persistedMeta.turnCount >= 1)

    // Fresh provider reads durable JSONL offline AND resumes in original cwd with session/load
    const provider2 = new AcpProvider({ historyDir })
    cleanups.push(() => provider2.stop())

    const offlineFrames = getSessionFrames('acp:v14-opencode', { historyDir, limit: 50, normalize: normalizeAcpEventToFrame })
    assert.ok(offlineFrames.length >= 8)

    const resumed = await provider2.resumeSession('acp:v14-opencode')
    assert.equal(resumed.ok, true)
    assert.equal(resumed.resumed, true)
    assert.equal(resumed.session.id, 'acp:v14-opencode')
    assert.equal(resumed.session.cwd, workDir)
    assert.equal(resumed.contextSeeded, true)
    assert.ok(resumed.frames.length >= 8)

    // Verify resumed process is truly live in original cwd and loaded prior sessionId
    await provider2.act({ verb: 'prompt', pane: resumed.session.id, text: 'echo-cwd' })
    await waitFor(() => provider2.listPanes().find((p) => p.id === resumed.session.id)?.status === 'done')
    const afterResumeFrames = provider2.getSessionFrames(resumed.session.id, { limit: 50 })
    const echoFrame = afterResumeFrames.find((f) => f.kind === 'text' && f.text.includes('loaded=acp-v14-sess-1'))
    assert.ok(echoFrame, 'expected resumed ACP CLI to run in original cwd with loaded sessionId')
    assert.ok(echoFrame.text.includes(workDir.replace(/^\/private/, '')) || echoFrame.text.includes(workDir))

    // Verify missing CLI binary returns honest cli-not-found error
    recordAcpSession({
      id: 'acp:missing-cli',
      name: 'Missing CLI',
      agentKind: 'custom',
      argv: ['definitely-nonexistent-acp-cli-v14'],
      cwd: workDir,
      status: 'stopped',
    }, { historyDir })
    const missingRes = await provider2.resumeSession('acp:missing-cli')
    assert.equal(missingRes.ok, false)
    assert.equal(missingRes.resumed, false)
    assert.equal(missingRes.reason, 'cli-not-found')
    assert.match(missingRes.message, /definitely-nonexistent-acp-cli-v14/)
  })

  it('HTTP routes (frames, permission, resume) + Fleet SDK enforce validation, policy, and confirm:true', async () => {
    const historyDir = mkdtempSync(join(tmpdir(), 'dsh-v14-acp-http-'))
    const workDir = mkdtempSync(join(tmpdir(), 'dsh-v14-acp-http-cwd-'))
    let writePolicy = 'all'

    const provider = new AcpProvider({ historyDir, policy: () => ({ write: writePolicy, dshPanes: new Set() }) })
    cleanups.push(() => provider.stop())

    const acpAdapter = {
      enabled: true,
      historyDir,
      provider,
      list: () => provider.listPanes(),
      listPersisted: () => listPersistedAcpSessions({ historyDir }),
      catalog: () => ({ catalog: [], presets: [], profiles: [] }),
    }
    const routes = registerAcpRoutes({
      acp: acpAdapter,
      service: { state: () => ({ policy: { write: writePolicy } }) },
    })
    const srv = await startTestServer(routes)
    cleanups.push(() => srv.close())

    const client = createFleetApiClient({ adapter: new HttpAdapter({ baseUrl: srv.baseUrl }) })

    const pane = await provider.connectSession({
      id: 'http-sess-1',
      name: 'http-sess-1',
      kind: 'gemini',
      command: process.execPath,
      args: ['-e', MOCK_V14_ACP_AGENT],
      cwd: workDir,
    })

    await provider.act({ verb: 'prompt', pane: pane.id, text: 'Trigger permission' })
    await waitFor(() => provider.listPanes().find((p) => p.id === pane.id)?.status === 'blocked')

    // 1. GET /acp/sessions/:id/frames via SDK
    const framesRes = await client.acp.getAcpFrames(pane.id, { limit: 40 })
    assert.equal(framesRes.ok, true)
    assert.equal(framesRes.status, 200)
    assert.ok(Array.isArray(framesRes.frames))
    assert.ok(framesRes.frames.some((f) => f.kind === 'permission_request'))
    assert.ok(framesRes.pendingPermission?.requestId)

    // 2. POST /acp/sessions/:id/permission policy check (read-only -> 403)
    writePolicy = 'read-only'
    const deniedRes = await client.acp.respondAcpPermission(pane.id, {
      requestId: framesRes.pendingPermission.requestId,
      decision: 'reject_once',
    })
    assert.equal(deniedRes.ok, false)
    assert.equal(deniedRes.status, 403)
    assert.equal(deniedRes.reason, 'policy-denied')

    // 3. Invalid permission body -> 400
    writePolicy = 'all'
    const badPerm = await client.acp.respondAcpPermission(pane.id, {})
    assert.equal(badPerm.ok, false)
    assert.equal(badPerm.status, 400)

    // 4. Valid permission response (reject_once) via SDK -> 200 resolved: true
    const okPerm = await client.acp.respondAcpPermission(pane.id, {
      requestId: framesRes.pendingPermission.requestId,
      decision: 'reject_once',
    })
    assert.equal(okPerm.ok, true)
    assert.equal(okPerm.resolved, true)
    assert.equal(okPerm.optionId, 'reject-once')

    await waitFor(() => provider.listPanes().find((p) => p.id === pane.id)?.status === 'done')
    await provider.disconnectSession(pane.id)

    // 5. GET /acp/sessions merges persisted stopped sessions cleanly
    const listed = await client.acp.listAcp()
    assert.equal(listed.ok, true)
    const stoppedEntry = listed.sessions.find((s) => s.id === 'acp:http-sess-1')
    assert.ok(stoppedEntry)
    assert.equal(stoppedEntry.running, false)
    assert.ok(stoppedEntry.frameCount > 0)

    // 6. Raw POST /acp/sessions/:id/resume without confirm: true -> 400 confirm-required
    const unconfirmed = await fetch(`${srv.baseUrl}/acp/sessions/${encodeURIComponent(pane.id)}/resume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(unconfirmed.status, 400)
    const unconfirmedBody = await unconfirmed.json()
    assert.equal(unconfirmedBody.reason, 'confirm-required')

    // 7. SDK resumeAcpSession sends confirm: true and reloads durable history
    const resumed = await client.acp.resumeAcpSession(pane.id)
    assert.equal(resumed.ok, true)
    assert.equal(resumed.resumed, true)
    assert.equal(resumed.session.id, pane.id)
    assert.ok(Array.isArray(resumed.frames))
    assert.ok(resumed.frames.some((f) => f.text.includes('Decision=reject-once')))
  })

  it('AcpSection wires the history card (no resume wall), AgentGlyph V2, opaque surfaces, and zero bare fetch/select/emoji', () => {
    const acpUiSrc = readFileSync(new URL('../src/features/connections/sections/acp/index.jsx', import.meta.url), 'utf8')
    const acpDomainSrc = readFileSync(new URL('../src/sdk/domains/acp.js', import.meta.url), 'utf8')
    const httpAdapterSrc = readFileSync(new URL('../src/sdk/adapters/http.js', import.meta.url), 'utf8')

    // SDK surface checks
    assert.match(acpDomainSrc, /getAcpFrames/)
    assert.match(acpDomainSrc, /respondAcpPermission/)
    assert.match(acpDomainSrc, /resumeAcpSession/)
    assert.match(httpAdapterSrc, /\/acp\/sessions\/.*\/frames/)
    assert.match(httpAdapterSrc, /\/acp\/sessions\/.*\/permission/)
    assert.match(httpAdapterSrc, /\/acp\/sessions\/.*\/resume/)

    // AcpSection UI wiring checks
    assert.match(acpUiSrc, /AgentGlyph/)
    // V26: the duplicate 「历史会话」 list and its wall of 恢复会话 buttons are replaced by one 「历史对话」 card
    // whose single primary button opens the shared import picker; resuming happens from that picker.
    assert.match(acpUiSrc, /历史对话/)
    assert.doesNotMatch(acpUiSrc, /历史会话|恢复会话|data-acp-resume-btn/)
    assert.match(acpUiSrc, /查看会话/)
    assert.match(acpUiSrc, /openAcpHistoryPicker/)
    assert.match(acpUiSrc, /onSelectPane/)
    assert.match(acpUiSrc, /onOpenSession/)
    assert.match(acpUiSrc, /role="alert"/)
    assert.match(acpUiSrc, /formatShortCwd/)

    // Hard rules on AcpSection
    assert.doesNotMatch(acpUiSrc, /\bfetch\s*\(/)
    assert.doesNotMatch(acpUiSrc, /\bEventSource\b/)
    assert.doesNotMatch(acpUiSrc, /<select\b/i)
    assert.doesNotMatch(acpUiSrc, /backdrop-filter/i)
    assert.doesNotMatch(acpUiSrc, /state-done/)
    assert.doesNotMatch(acpUiSrc, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u)
  })
})
