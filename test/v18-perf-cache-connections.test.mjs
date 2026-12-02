import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import { Readable } from 'node:stream'
import { accessSync, chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { AcpProvider } from '../lib/fleet/providers/acp.js'
import {
  deletePresetEnv,
  getAcpCatalog,
  getAcpCatalogCacheStats,
  invalidateAcpCatalogCache,
  loadPresetEnv,
  saveAcpProfile,
  savePresetEnv,
} from '../lib/fleet/acp-discovery.js'
import { createAcpModule } from '../lib/app/modules/acp.js'
import { createApiRouter } from '../lib/api/router.js'
import { registerRoutes as registerAcpRoutes } from '../lib/api/routes/acp.js'
import { registerRoutes as registerDiagnosticsRoutes } from '../lib/api/routes/diagnostics.js'
import { createStreamHub } from '../lib/api/stream-hub.js'
import { CacheHub } from '../lib/core/cache-hub.js'
import { HerdrClient } from '../lib/herdr/protocol.js'
import { HerdrState } from '../lib/herdr/state.js'
import { SshMux } from '../lib/data-plane/ssh-mux.js'
import { RemoteCache } from '../lib/data-plane/remote-cache.js'
import { HttpAdapter } from '../src/sdk/adapters/http.js'
import { ClientRequestCache } from '../src/sdk/cache.js'
import { loadContract, validateDef } from '../lib/fleet/schema.js'
import { startFakeHerdr } from './helpers/fake-herdr.js'
import { createWorld } from './helpers/wire.js'

const contract = loadContract()

/**
 * Configurable mock ACP agent supporting:
 * - promptCapabilities: { image, embeddedContext }
 * - sessionCapabilities: { resume, list } and/or loadSession
 * - full streaming lifecycle (thinking, plan, tool_call, tool_call_update+diff, text, mode/config updates, permission, error)
 */
const MOCK_V18_ACP_AGENT = `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

const capsMode = process.env.V18_CAPS_MODE || 'full'
let sessionId = process.env.V18_SESSION_ID || 'v18-sess-1'
let resumedVia = null
let lastPromptBlocks = null
let activePromptId = null
let pendingPermissionRpcId = null
let nextAgentRpcId = 900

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
    let agentCapabilities = {}
    if (capsMode === 'full') {
      agentCapabilities = {
        loadSession: false,
        promptCapabilities: { image: true, embeddedContext: true },
        sessionCapabilities: { resume: {}, list: {} },
      }
    } else if (capsMode === 'load-only') {
      agentCapabilities = {
        loadSession: true,
        promptCapabilities: { image: false, embeddedContext: false },
      }
    } else if (capsMode === 'minimal') {
      agentCapabilities = {
        loadSession: false,
        promptCapabilities: { image: false, embeddedContext: false },
      }
    }
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities,
        agentInfo: { name: 'mock-v18-acp', title: 'Mock V18 ACP', version: '2.2.7' },
      },
    })
    return
  }

  if (msg.method === 'session/list') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessions: [
          { sessionId: 'remote-oc-1', cwd: msg.params?.cwd || process.cwd(), title: 'Refactor auth', updatedAt: '2026-12-01T10:00:00Z' },
          { sessionId: 'remote-oc-2', cwd: msg.params?.cwd || process.cwd(), title: 'Fix SSE reconnect', updatedAt: '2026-12-01T11:00:00Z' },
        ],
        nextCursor: 'cursor-page-2',
      },
    })
    return
  }

  if (msg.method === 'session/resume') {
    resumedVia = 'session/resume'
    sessionId = msg.params?.sessionId || sessionId
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { sessionId },
    })
    return
  }

  if (msg.method === 'session/load') {
    resumedVia = 'session/load'
    sessionId = msg.params?.sessionId || sessionId
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { sessionId },
    })
    return
  }

  if (msg.method === 'session/new') {
    resumedVia = 'session/new'
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId,
        modes: {
          currentModeId: 'build',
          availableModes: [
            { id: 'build', name: 'Build' },
            { id: 'plan', name: 'Plan' },
          ],
        },
      },
    })
    return
  }

  if (msg.method === 'session/prompt') {
    activePromptId = msg.id
    lastPromptBlocks = msg.params?.prompt || []
    const firstText = lastPromptBlocks.find((b) => b.type === 'text')?.text || ''

    if (firstText.includes('echo-blocks')) {
      sendUpdate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: JSON.stringify({ resumedVia, blocks: lastPromptBlocks }) },
      })
      send({ jsonrpc: '2.0', id: activePromptId, result: { stopReason: 'end_turn' } })
      activePromptId = null
      return
    }

    if (firstText.includes('trigger-error')) {
      send({
        jsonrpc: '2.0',
        id: activePromptId,
        error: { code: -32000, message: 'Simulated provider failure' },
      })
      activePromptId = null
      return
    }

    sendUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Think 1. ' } })
    sendUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Think 2.' } })
    sendUpdate({
      sessionUpdate: 'plan',
      entries: [
        { content: 'Read files', status: 'completed' },
        { content: 'Apply fix', status: 'in_progress' },
      ],
    })
    sendUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-v18-1',
      title: 'Edit lib/a.js',
      kind: 'edit',
      status: 'in_progress',
      locations: [{ path: 'lib/a.js' }],
    })
    sendUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-v18-1',
      status: 'completed',
      content: [{ type: 'diff', path: 'lib/a.js', oldText: 'old()', newText: 'new()' }],
    })
    sendUpdate({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' })
    sendUpdate({
      sessionUpdate: 'config_option_update',
      configOptions: [
        { id: 'model', category: 'model', name: 'Model', currentValue: 'gpt-5-codex', options: [{ value: 'gpt-5-codex', name: 'GPT-5 Codex' }] },
      ],
    })
    sendUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' } })
    sendUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world.' } })

    pendingPermissionRpcId = nextAgentRpcId++
    send({
      jsonrpc: '2.0',
      id: pendingPermissionRpcId,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: { toolCallId: 'tc-perm', title: 'Run verification', kind: 'execute', status: 'pending' },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      },
    })
    return
  }

  if (msg.id === pendingPermissionRpcId && msg.result) {
    pendingPermissionRpcId = null
    sendUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done!' } })
    if (activePromptId !== null) {
      const id = activePromptId
      activePromptId = null
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  }
})
`

async function waitFor(predicate, { timeoutMs = 5000, intervalMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = predicate()
    if (val) return val
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error('Timed out waiting for condition')
}

function mockRes(req = null) {
  const res = new EventEmitter()
  res.req = req
  res.statusCode = 200
  res.headers = {}
  res.headersSent = false
  res.chunks = []
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status
    res.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
    res.headersSent = true
    return res
  }
  res.write = (chunk) => {
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk))
    return true
  }
  res.end = (chunk) => {
    if (chunk !== undefined) res.write(chunk)
    res.emit('close')
    return res
  }
  res.json = () => JSON.parse(res.chunks.join(''))
  return res
}

function mockReq(method, url, { headers = {}, body = null } = {}) {
  const payload = body === null ? '' : JSON.stringify(body)
  const stream = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : [])
  stream.method = method
  stream.url = url
  stream.headers = {
    host: '127.0.0.1:4310',
    ...(body !== null ? { 'content-type': 'application/json' } : {}),
    ...headers,
  }
  return stream
}

function parseSseFrames(chunks) {
  const text = chunks.join('')
  return text
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.length > 0 && !block.startsWith(':'))
    .map((block) => {
      const entry = { event: null, id: null, data: null }
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) entry.event = line.slice(6).trim()
        else if (line.startsWith('id:')) entry.id = line.slice(3).trim()
        else if (line.startsWith('data:')) {
          const raw = line.slice(5).trim()
          try { entry.data = JSON.parse(raw) } catch { entry.data = raw }
        }
      }
      return entry
    })
}

const cleanups = []
const tempDirs = []
function makeTmp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    try { await fn() } catch { /* ignore */ }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('V18 ACP Unified Frame Pipeline, onStreamEvent, Multimodal, Resume/List & Discovery SWR', () => {
  it('unifies frames onto a single canonical event list and emits all normalized onStreamEvent events', async () => {
    const root = makeTmp('v18-acp-unified-')
    const acpMod = createAcpModule({
      profilesPath: join(root, 'acp-agents.json'),
      historyDir: join(root, 'history'),
    })
    cleanups.push(() => acpMod.dispose())

    const streamEvents = []
    const unsub = acpMod.onStreamEvent((ev) => streamEvents.push(ev))
    cleanups.push(unsub)

    const pane = await acpMod.start({
      id: 'v18-stream-1',
      command: process.execPath,
      args: ['-e', MOCK_V18_ACP_AGENT],
      cwd: root,
    })

    // Verify single canonical backing store (no parallel openAssistantFrame / openStructuredStream)
    const internalSession = acpMod.provider._findSession(pane.id)
    assert.ok(Array.isArray(internalSession.events), 'session.events should be the canonical backing store')
    assert.equal(Object.hasOwn(internalSession, 'openAssistantFrame'), false)
    assert.equal(Object.hasOwn(internalSession, 'openStructuredStream'), false)

    await acpMod.provider.act({ verb: 'prompt', pane: pane.id, text: 'run full pipeline' })

    await waitFor(() => acpMod.provider.listPanes().find((p) => p.id === pane.id)?.status === 'blocked')
    const permRes = await acpMod.respondPermission(pane.id, { decision: 'allow_once' })
    assert.equal(permRes.ok, true)

    await waitFor(() => acpMod.provider.listPanes().find((p) => p.id === pane.id)?.status === 'done')

    // Trigger an RPC error turn as well to verify 'error' stream event
    await acpMod.provider.act({ verb: 'prompt', pane: pane.id, text: 'trigger-error' })
    await waitFor(() => streamEvents.some((e) => e.type === 'error'))

    // Validate contract frames() projection against contract.schema.json
    const contractFrames = await acpMod.provider.frames(pane.id)
    assert.deepEqual(validateDef(contract, 'FramesResponse', contractFrames).errors, [])
    assert.ok(contractFrames.frames.some((f) => f.kind === 'session'))
    assert.ok(contractFrames.frames.some((f) => f.kind === 'reasoning' && f.text === 'Think 1. Think 2.'))
    assert.ok(contractFrames.frames.some((f) => f.kind === 'work' && f.rows[0]?.outcome === 'ok'))
    assert.ok(contractFrames.frames.some((f) => f.kind === 'text' && f.role === 'assistant' && f.text === 'Hello world.'))

    // Validate structured frames projection from the same canonical store
    const structured = acpMod.getSessionFrames(pane.id)
    assert.ok(structured.some((f) => f.kind === 'thinking' && f.text === 'Think 1. Think 2.'))
    assert.ok(structured.some((f) => f.kind === 'plan'))
    assert.ok(structured.some((f) => f.kind === 'tool_call'))
    assert.ok(structured.some((f) => f.kind === 'tool_result'))
    assert.ok(structured.some((f) => f.kind === 'diff'))
    assert.ok(structured.some((f) => f.kind === 'permission_request'))

    // Verify all expected onStreamEvent types and normalized envelope fields
    const types = new Set(streamEvents.map((e) => e.type))
    for (const expected of [
      'status',
      'turn-start',
      'user-message',
      'reasoning-delta',
      'plan-update',
      'tool-call',
      'tool-result',
      'mode-update',
      'config-update',
      'text-delta',
      'permission-request',
      'turn-end',
      'error',
    ]) {
      assert.ok(types.has(expected), `expected onStreamEvent to emit "${expected}" (got: ${[...types].join(', ')})`)
    }
    for (const ev of streamEvents) {
      assert.equal(ev.sessionId, pane.id)
      assert.equal(typeof ev.rawSessionId, 'string')
      assert.equal(typeof ev.timestamp, 'number')
      assert.ok(ev.data && typeof ev.data === 'object')
    }

    // Verify text-delta and reasoning-delta emit incremental chunks (zero duplication for SessionEventMirror)
    const reasoningConcat = streamEvents.filter((e) => e.type === 'reasoning-delta').map((e) => e.data.text).join('')
    assert.equal(reasoningConcat, 'Think 1. Think 2.')
    const textDeltas = streamEvents.filter((e) => e.type === 'text-delta').map((e) => e.data.text)
    assert.deepEqual(textDeltas, ['Hello ', 'world.', 'Done!'])
  })

  it('emits ACP image & resource blocks when capabilities advertised, and falls back gracefully when unsupported', async () => {
    const root = makeTmp('v18-acp-multimodal-')
    const provider = new AcpProvider()
    cleanups.push(() => provider.stop())

    // 1. Agent supporting image + embeddedContext
    const fullPane = await provider.connectSession({
      id: 'mm-full',
      command: process.execPath,
      args: ['-e', MOCK_V18_ACP_AGENT],
      cwd: root,
      env: { V18_CAPS_MODE: 'full' },
    })

    const attachments = [
      { kind: 'image', base64: 'iVBORw0KGgoAAAANSUhEUg==', mimeType: 'image/png', name: 'shot.png' },
      { kind: 'file', uri: 'file:///repo/app.js', path: '/repo/app.js', text: 'export const x = 1', mimeType: 'text/javascript' },
    ]
    await provider.act({ verb: 'prompt', pane: fullPane.id, text: 'echo-blocks check these', attachments })
    await waitFor(() => provider.listPanes().find((p) => p.id === fullPane.id)?.status === 'done')

    const fullFrames = await provider.frames(fullPane.id)
    const fullReply = JSON.parse(fullFrames.frames.find((f) => f.role === 'assistant').text)
    assert.equal(fullReply.blocks.length, 3)
    assert.deepEqual(fullReply.blocks[0], { type: 'text', text: 'echo-blocks check these' })
    assert.deepEqual(fullReply.blocks[1], { type: 'image', data: 'iVBORw0KGgoAAAANSUhEUg==', mimeType: 'image/png' })
    assert.deepEqual(fullReply.blocks[2], {
      type: 'resource',
      resource: { uri: 'file:///repo/app.js', mimeType: 'text/javascript', text: 'export const x = 1' },
    })

    // 2. Agent NOT supporting image / embeddedContext -> graceful text fallback (never dumps raw base64)
    const minPane = await provider.connectSession({
      id: 'mm-min',
      command: process.execPath,
      args: ['-e', MOCK_V18_ACP_AGENT],
      cwd: root,
      env: { V18_CAPS_MODE: 'minimal' },
    })
    await provider.act({ verb: 'prompt', pane: minPane.id, text: 'echo-blocks fallback', attachments })
    await waitFor(() => provider.listPanes().find((p) => p.id === minPane.id)?.status === 'done')

    const minFrames = await provider.frames(minPane.id)
    const minReply = JSON.parse(minFrames.frames.find((f) => f.role === 'assistant').text)
    assert.equal(minReply.blocks.every((b) => b.type === 'text'), true)
    assert.equal(JSON.stringify(minReply.blocks).includes('iVBORw0KGgoAAAANSUhEUg=='), false)
    assert.ok(minReply.blocks.some((b) => b.text.includes('/repo/app.js')))
  })

  it('supports both session/resume & session/load, plus session/list via GET /plugin/fleet/acp/remote-sessions', async () => {
    const root = makeTmp('v18-acp-resume-list-')
    const acpMod = createAcpModule({
      profilesPath: join(root, 'acp-agents.json'),
      historyDir: join(root, 'history'),
    })
    cleanups.push(() => acpMod.dispose())

    // 1. session/resume capability (OpenCode 2.2.7 & DSH ACP style)
    const paneResume = await acpMod.provider.connectSession({
      id: 'oc-resume',
      command: process.execPath,
      args: ['-e', MOCK_V18_ACP_AGENT],
      cwd: root,
      env: { V18_CAPS_MODE: 'full' },
      resumeSessionId: 'remote-oc-1',
    })
    await acpMod.provider.act({ verb: 'prompt', pane: paneResume.id, text: 'echo-blocks' })
    await waitFor(() => acpMod.provider.listPanes().find((p) => p.id === paneResume.id)?.status === 'done')
    const resumeReply = JSON.parse((await acpMod.provider.frames(paneResume.id)).frames.find((f) => f.role === 'assistant').text)
    assert.equal(resumeReply.resumedVia, 'session/resume')
    assert.equal(acpMod.provider._findSession(paneResume.id).sessionId, 'remote-oc-1')

    // 2. session/load capability fallback
    const paneLoad = await acpMod.provider.connectSession({
      id: 'legacy-load',
      command: process.execPath,
      args: ['-e', MOCK_V18_ACP_AGENT],
      cwd: root,
      env: { V18_CAPS_MODE: 'load-only' },
      resumeSessionId: 'legacy-sess-9',
    })
    await acpMod.provider.act({ verb: 'prompt', pane: paneLoad.id, text: 'echo-blocks' })
    await waitFor(() => acpMod.provider.listPanes().find((p) => p.id === paneLoad.id)?.status === 'done')
    const loadReply = JSON.parse((await acpMod.provider.frames(paneLoad.id)).frames.find((f) => f.role === 'assistant').text)
    assert.equal(loadReply.resumedVia, 'session/load')

    // 3. session/list via profile + GET /plugin/fleet/acp/remote-sessions
    acpMod.saveProfile({
      id: 'v18-list-profile',
      name: 'V18 List Profile',
      argv: [process.execPath, '-e', MOCK_V18_ACP_AGENT],
      env: { V18_CAPS_MODE: 'full' },
    })
    acpMod.saveProfile({
      id: 'v18-nolist-profile',
      name: 'V18 NoList Profile',
      argv: [process.execPath, '-e', MOCK_V18_ACP_AGENT],
      env: { V18_CAPS_MODE: 'minimal' },
    })

    const router = createApiRouter({
      connection: { requestRejection: () => undefined },
      routes: registerAcpRoutes({ acp: acpMod }),
    })

    const listRes = mockRes()
    await router.dispatch(mockReq('GET', `/plugin/fleet/acp/remote-sessions?profileId=v18-list-profile&cwd=${encodeURIComponent(root)}`), listRes)
    assert.equal(listRes.statusCode, 200)
    const listBody = listRes.json()
    assert.equal(listBody.ok, true)
    assert.equal(listBody.supported, true)
    assert.equal(listBody.sessions.length, 2)
    assert.equal(listBody.sessions[0].sessionId, 'remote-oc-1')
    assert.equal(listBody.nextCursor, 'cursor-page-2')

    const noListRes = mockRes()
    await router.dispatch(mockReq('GET', `/plugin/fleet/acp/remote-sessions?profileId=v18-nolist-profile&cwd=${encodeURIComponent(root)}`), noListRes)
    assert.equal(noListRes.statusCode, 200)
    assert.equal(noListRes.json().supported, false)
    assert.deepEqual(noListRes.json().sessions, [])
  })

  it('stores preset env overrides with strict 0o600 permissions, redacts over HTTP, and caches getAcpCatalog with 30s SWR', async () => {
    const root = makeTmp('v18-acp-discovery-')
    const binDir = join(root, 'bin')
    mkdirSync(binDir, { recursive: true })
    const claudeBin = join(binDir, 'claude-agent-acp')
    writeFileSync(claudeBin, '#!/bin/sh\n')
    chmodSync(claudeBin, 0o755)

    const profilesPath = join(root, 'acp-agents.json')
    let clock = 100_000
    const cacheHub = new CacheHub({ now: () => clock })
    const secretValue = 'sk-ant-SUPER_SECRET_CLAUDE_KEY_999888'

    // Save preset env override and verify strict 0o600 mode
    const saved = savePresetEnv('claude-acp', { ANTHROPIC_API_KEY: secretValue }, { profilesPath, cacheHub })
    assert.equal(saved.ok, true)
    assert.equal(saved.configured, true)
    assert.deepEqual(saved.envKeys, ['ANTHROPIC_API_KEY'])
    assert.equal(JSON.stringify(saved).includes(secretValue), false, 'savePresetEnv must never echo secrets')

    const mode = statSync(profilesPath).mode & 0o777
    assert.equal(mode, 0o600, `expected acp-agents.json mode 0o600, got 0o${mode.toString(8)}`)

    // Public API redacts, internal includeSecrets returns raw value for spawn (including legacy alias claude-code-acp)
    const redacted = loadPresetEnv('claude-acp', { profilesPath })
    assert.equal(redacted.configured, true)
    assert.deepEqual(redacted.envKeys, ['ANTHROPIC_API_KEY'])
    assert.equal(JSON.stringify(redacted).includes(secretValue), false)
    assert.equal(loadPresetEnv('claude-code-acp', { profilesPath, includeSecrets: true }).ANTHROPIC_API_KEY, secretValue)

    // Verify HTTP routes NEVER leak raw secret values
    const acpMod = createAcpModule({ profilesPath, historyDir: join(root, 'hist'), cacheHub })
    cleanups.push(() => acpMod.dispose())
    const router = createApiRouter({
      connection: { requestRejection: () => undefined },
      routes: registerAcpRoutes({ acp: acpMod }),
    })

    const envGetRes = mockRes()
    await router.dispatch(mockReq('GET', '/plugin/fleet/acp/presets/claude-acp/env'), envGetRes)
    assert.equal(envGetRes.statusCode, 200)
    assert.equal(envGetRes.json().configured, true)
    assert.deepEqual(envGetRes.json().envKeys, ['ANTHROPIC_API_KEY'])
    assert.equal(envGetRes.chunks.join('').includes(secretValue), false)

    const catHttpRes = mockRes()
    await router.dispatch(mockReq('GET', '/plugin/fleet/acp/catalog'), catHttpRes)
    assert.equal(catHttpRes.statusCode, 200)
    assert.equal(catHttpRes.chunks.join('').includes(secretValue), false)
    assert.equal(catHttpRes.json().presets.find((p) => p.id === 'claude-acp').configured, true)

    // Internal resolveConfig merges secret env for spawn
    const spawnCfg = acpMod.resolveConfig({ presetId: 'claude-acp', path: binDir })
    assert.equal(spawnCfg.env?.ANTHROPIC_API_KEY, secretValue)

    // Verify CacheHub 30s SWR: accessSync called ONCE across repeated getAcpCatalog calls!
    invalidateAcpCatalogCache({ cacheHub })
    let scanCalls = 0
    const spyAccessSync = (target, accessMode) => {
      scanCalls += 1
      return accessSync(target, accessMode)
    }

    const c1 = getAcpCatalog({ path: binDir, profilesPath, cacheHub, accessSyncFn: spyAccessSync })
    assert.equal(c1.presets.find((p) => p.id === 'claude-acp').available, true)
    const callsAfterFirstScan = scanCalls
    assert.ok(callsAfterFirstScan > 0, 'first catalog call should scan PATH')

    // Repeated calls within 30s TTL must hit CacheHub with ZERO additional accessSync calls
    for (let i = 0; i < 5; i += 1) {
      clock += 1000
      const hit = getAcpCatalog({ path: binDir, profilesPath, cacheHub, accessSyncFn: spyAccessSync })
      assert.equal(hit.presets.length, c1.presets.length)
    }
    assert.equal(scanCalls, callsAfterFirstScan, 'repeated getAcpCatalog calls within TTL must not re-scan PATH')

    // Move into SWR window (+35s from initial load): returns stale synchronously, triggers 1 background refresh
    clock += 35_000
    const staleCat = getAcpCatalog({ path: binDir, profilesPath, cacheHub, accessSyncFn: spyAccessSync })
    assert.equal(staleCat.presets.length, c1.presets.length)
    await new Promise((r) => setTimeout(r, 20))
    const callsAfterSwr = scanCalls
    assert.ok(callsAfterSwr > callsAfterFirstScan, 'SWR window should trigger background revalidation')

    // refresh: true bypasses cache immediately
    getAcpCatalog({ path: binDir, profilesPath, cacheHub, refresh: true, accessSyncFn: spyAccessSync })
    assert.ok(scanCalls > callsAfterSwr, 'refresh: true must force fresh PATH scan')

    // Saving profile or preset env invalidates catalog cache
    const callsBeforeMut = scanCalls
    saveAcpProfile({ id: 'custom-v18', name: 'Custom', argv: ['echo', 'hi'] }, { profilesPath, cacheHub })
    getAcpCatalog({ path: binDir, profilesPath, cacheHub, accessSyncFn: spyAccessSync })
    assert.ok(scanCalls > callsBeforeMut, 'saveAcpProfile must invalidate catalog cache')

    const deleted = deletePresetEnv('claude-acp', { profilesPath, cacheHub })
    assert.equal(deleted.deleted, true)
    assert.equal(deleted.configured, false)
    assert.ok(getAcpCatalogCacheStats({ cacheHub }).hits >= 5)
  })
})

describe('V18 Long-Connection SSE Ring Buffer, HttpAdapter Backoff & SWR Caching', () => {
  it('assigns monotone integer SSE ids, replays missed deltas via Last-Event-ID / ?lastEventId=, and falls back on ring overflow', async () => {
    const hub = createStreamHub({ throttleMs: 5, maxBufferSize: 64 })
    cleanups.push(() => hub.close())

    const res1 = mockRes()
    let prev = { revision: 1, panes: [{ id: 'p1', revision: 1 }] }
    hub.add(res1, { state: prev, delta: true })

    const initialFrames = parseSseFrames(res1.chunks)
    assert.equal(initialFrames.length, 1)
    assert.equal(initialFrames[0].event, 'state')
    const firstId = Number(initialFrames[0].id)
    assert.equal(firstId, 1)

    // Emit 3 sequential deltas
    for (let rev = 2; rev <= 4; rev += 1) {
      const next = { revision: rev, panes: [{ id: 'p1', revision: rev }] }
      hub.broadcast({ state: next, previous: prev })
      prev = next
      await new Promise((r) => setTimeout(r, 15))
    }

    const client1Frames = parseSseFrames(res1.chunks)
    const ids = client1Frames.map((f) => Number(f.id))
    assert.deepEqual(ids, [1, 2, 3, 4], 'SSE frame ids must be strictly monotone integers')

    // Reconnect with Last-Event-ID header = 2 -> replays ONLY deltas 3 and 4 in order (no full state snapshot)
    const resReplayHeader = mockRes({ headers: { 'last-event-id': '2' }, url: '/plugin/fleet/stream?delta=1' })
    hub.add(resReplayHeader, { state: prev, delta: true })
    const replayedHeaderFrames = parseSseFrames(resReplayHeader.chunks)
    assert.deepEqual(replayedHeaderFrames.map((f) => f.event), ['delta', 'delta'])
    assert.deepEqual(replayedHeaderFrames.map((f) => Number(f.id)), [3, 4])

    // Reconnect with ?lastEventId=3 query param -> replays ONLY delta 4
    const resReplayQuery = mockRes({ headers: {}, url: '/plugin/fleet/stream?delta=1&lastEventId=3' })
    hub.add(resReplayQuery, { state: prev, delta: true })
    const replayedQueryFrames = parseSseFrames(resReplayQuery.chunks)
    assert.deepEqual(replayedQueryFrames.map((f) => f.event), ['delta'])
    assert.deepEqual(replayedQueryFrames.map((f) => Number(f.id)), [4])

    // Overflow the 64-entry ring buffer by pushing 70 more deltas
    const smallHub = createStreamHub({ throttleMs: 1, maxBufferSize: 4 })
    cleanups.push(() => smallHub.close())
    let sPrev = { revision: 1, panes: [] }
    const sRes1 = mockRes()
    smallHub.add(sRes1, { state: sPrev, delta: true })
    for (let r = 2; r <= 8; r += 1) {
      const sNext = { revision: r, panes: [{ id: 'p', revision: r }] }
      smallHub.broadcast({ state: sNext, previous: sPrev })
      sPrev = sNext
      await new Promise((resolve) => setTimeout(resolve, 6))
    }
    assert.equal(smallHub.getStats().bufferedDeltas, 4)

    // Reconnect with evicted id=1 -> must fall back to full `state` snapshot!
    const sResOverflow = mockRes({ headers: { 'last-event-id': '1' }, url: '/plugin/fleet/stream?delta=1' })
    smallHub.add(sResOverflow, { state: sPrev, delta: true })
    const overflowFrames = parseSseFrames(sResOverflow.chunks)
    assert.equal(overflowFrames.length, 1)
    assert.equal(overflowFrames[0].event, 'state')
    assert.equal(overflowFrames[0].data.revision, 8)

    const stats = hub.getStats()
    assert.equal(stats.activeClients, 3)
    assert.equal(stats.totalConnections, 3)
    assert.equal(stats.deltaReplays, 2)
    assert.equal(stats.fullResyncs, 0)
    assert.equal(stats.bufferedDeltas, 3)
    assert.equal(smallHub.getStats().fullResyncs, 1)
  })

  it('HttpAdapter performs exponential backoff reconnect with lastEventId, visibilitychange refresh, clean dispose, and SWR caching', async () => {
    const openedUrls = []
    const instances = []
    class FakeEventSource {
      constructor(url) {
        this.url = url
        this.readyState = 1
        this.closed = false
        this.listeners = new Map()
        openedUrls.push(url)
        instances.push(this)
      }
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set())
        this.listeners.get(type).add(fn)
      }
      emit(type, event) {
        if (type === 'error') this.onerror?.(event)
        else if (type === 'open') this.onopen?.(event)
        for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event)
      }
      close() {
        this.closed = true
        this.readyState = 2
      }
    }

    const scheduledTimers = []
    let nextTimerId = 1
    const setTimeoutImpl = (fn, ms) => {
      const rec = { id: nextTimerId++, fn, ms, cleared: false }
      scheduledTimers.push(rec)
      return rec.id
    }
    const clearTimeoutImpl = (id) => {
      const rec = scheduledTimers.find((t) => t.id === id)
      if (rec) rec.cleared = true
    }

    const docListeners = new Map()
    const fakeDoc = {
      visibilityState: 'visible',
      hidden: false,
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, new Set())
        docListeners.get(type).add(fn)
      },
      removeEventListener(type, fn) {
        docListeners.get(type)?.delete(fn)
      },
      setVisibility(next) {
        this.visibilityState = next
        this.hidden = next === 'hidden'
        for (const fn of [...(docListeners.get('visibilitychange') ?? [])]) fn({ type: 'visibilitychange' })
      },
    }

    let clock = 10_000
    const cache = new ClientRequestCache({ now: () => clock })
    let stateCalls = 0
    let catalogCalls = 0
    let bindingsCalls = 0
    const fetchImpl = async (url, init = {}) => {
      if (url.endsWith('/state')) {
        stateCalls += 1
        return { status: 200, headers: new Headers(), json: async () => ({ ok: true, revision: stateCalls, panes: [] }) }
      }
      if (url.includes('/acp/catalog')) {
        catalogCalls += 1
        return { status: 200, headers: new Headers(), json: async () => ({ ok: true, v: catalogCalls, presets: [] }) }
      }
      if (url.includes('/workspace-sync/bindings')) {
        bindingsCalls += 1
        return { status: 200, headers: new Headers(), json: async () => ({ ok: true, v: bindingsCalls, bindings: [] }) }
      }
      return { status: 200, headers: new Headers(), json: async () => ({ ok: true, method: init.method || 'GET' }) }
    }

    const adapter = new HttpAdapter({
      baseUrl: '/plugin/fleet',
      fetchImpl,
      EventSourceImpl: FakeEventSource,
      documentImpl: fakeDoc,
      random: () => 0.4, // jitter = floor(0.4 * 250) = 100ms
      setTimeoutImpl,
      clearTimeoutImpl,
      cache,
    })

    const receivedStates = []
    adapter.subscribe((s) => receivedStates.push(s))
    assert.equal(instances.length, 1)
    assert.equal(docListeners.get('visibilitychange')?.size, 1)

    // Deliver initial state with lastEventId = "42"
    instances[0].emit('state', { lastEventId: '42', data: JSON.stringify({ ok: true, revision: 10, panes: [] }) })

    // Trigger 7 consecutive errors -> verify backoff 500 -> 1000 -> 2000 -> 4000 -> 8000 -> 15000 -> 15000 (+100ms jitter)
    const expectedDelays = [600, 1100, 2100, 4100, 8100, 15100, 15100]
    for (let i = 0; i < expectedDelays.length; i += 1) {
      const current = instances.at(-1)
      current.emit('error', new Error('network drop'))
      assert.equal(current.closed, true)
      const timer = scheduledTimers.at(-1)
      assert.equal(timer.ms, expectedDelays[i], `attempt ${i} delay should be ${expectedDelays[i]}ms`)
      // Fire timer -> reconnects with lastEventId=42
      timer.fn()
      assert.ok(openedUrls.at(-1).includes('lastEventId=42'), `reconnect URL should pass lastEventId=42: ${openedUrls.at(-1)}`)
    }

    // Simulate background sleep -> visibilitychange to visible refreshes state & reopens stream if closed
    instances.at(-1).emit('error', new Error('sleep drop'))
    const pendingBeforeWake = scheduledTimers.at(-1)
    const stateCallsBeforeWake = stateCalls
    fakeDoc.setVisibility('hidden')
    fakeDoc.setVisibility('visible')
    await Promise.resolve()
    assert.equal(pendingBeforeWake.cleared, true, 'waking tab cancels delayed backoff timer')
    assert.ok(stateCalls > stateCallsBeforeWake, 'visibilitychange->visible recalibrates state')
    assert.equal(instances.at(-1).closed, false, 'stream re-opened immediately on visible')

    // SWR caching for /acp/catalog (TTL 15s / SWR 60s) & /workspace-sync/bindings (TTL 5s / SWR 30s)
    const cat1 = await adapter.getAcpCatalog()
    const cat2 = await adapter.getAcpCatalog()
    assert.equal(cat1.v, 1)
    assert.equal(cat2.v, 1)
    assert.equal(catalogCalls, 1)
    // Mutation invalidates catalog cache
    await adapter.saveAcpProfile({ id: 'p', argv: ['echo'] })
    const cat3 = await adapter.getAcpCatalog()
    assert.equal(cat3.v, 2)
    assert.equal(catalogCalls, 2)

    const bind1 = await adapter.getWorkspaceSyncBindings()
    const bind2 = await adapter.getWorkspaceSyncBindings()
    assert.equal(bind1.v, 1)
    assert.equal(bind2.v, 1)
    assert.equal(bindingsCalls, 1)
    // Mutation invalidates bindings cache
    await adapter.reconcileWorkspaceSync()
    const bind3 = await adapter.getWorkspaceSyncBindings()
    assert.equal(bind3.v, 2)
    assert.equal(bindingsCalls, 2)

    // Clean teardown on dispose()
    const activeStream = instances.at(-1)
    adapter.dispose()
    assert.equal(activeStream.closed, true)
    assert.equal(docListeners.get('visibilitychange')?.size, 0, 'dispose must detach visibilitychange listener')
  })
})

describe('V18 Herdr Singleflight, HerdrState Self-Heal, SSH Mux, RemoteCache LRU & Diagnostics Connections', () => {
  it('HerdrClient coalesces concurrent identical read-only requests into 1 socket call and tracks getStats()', async () => {
    const world = createWorld({
      workspaces: [{ id: 'w1', label: 'demo', tabs: [{ id: 'w1:t1', label: 'main', panes: [{ id: 'w1:p1', title: 'agent', agent: { kind: 'claude', status: 'idle' } }] }] }],
    })
    const fake = await startFakeHerdr({ world })
    const client = new HerdrClient({ socketPath: fake.socketPath, timeoutMs: 2000 })
    cleanups.push(async () => { client.close(); await fake.close() })

    let snapshotSocketCalls = 0
    fake.handle('session.snapshot', async () => {
      snapshotSocketCalls += 1
      await new Promise((r) => setTimeout(r, 30))
      return { type: 'session_snapshot', snapshot: fake.world.snapshot() }
    })

    let screenSocketCalls = 0
    fake.handle('pane.screen', async (params) => {
      screenSocketCalls += 1
      await new Promise((r) => setTimeout(r, 30))
      return { pane_id: params.pane_id, text: 'hello screen' }
    })

    // 4 concurrent session.snapshot calls -> 1 socket call!
    const snaps = await Promise.all([
      client.request('session.snapshot', {}),
      client.request('session.snapshot', {}),
      client.request('session.snapshot', {}),
      client.request('session.snapshot', {}),
    ])
    assert.equal(snapshotSocketCalls, 1, 'concurrent identical session.snapshot calls must coalesce to 1 socket call')
    assert.equal(snaps.length, 4)

    // 2 concurrent pane.screen calls with equivalent keys in different order -> 1 socket call!
    const [sc1, sc2] = await Promise.all([
      client.request('pane.screen', { pane_id: 'w1:p1', lines: 50 }),
      client.request('pane.screen', { lines: 50, pane_id: 'w1:p1' }),
    ])
    assert.equal(screenSocketCalls, 1, 'canonicalJson key must coalesce equivalent param objects')
    assert.equal(sc1.text, 'hello screen')
    assert.equal(sc2.text, 'hello screen')

    const stats = client.getStats()
    assert.equal(stats.totalRequests, 6)
    assert.equal(stats.coalescedHits, 4)
    assert.equal(stats.inFlightCount, 0)
  })

  it('HerdrState throttles events_lost bursts without snapshot storms and self-heals on idle probe failure', async () => {
    const world = createWorld({
      workspaces: [{ id: 'w1', label: 'demo', tabs: [{ id: 'w1:t1', label: 'main', panes: [{ id: 'w1:p1', title: 'agent', agent: { kind: 'claude', status: 'idle' } }] }] }],
    })
    const fake = await startFakeHerdr({ world })
    const client = new HerdrClient({ socketPath: fake.socketPath, timeoutMs: 1000 })

    let clock = 1_000_000
    const state = new HerdrState(client, {
      pollIntervalMs: 3_600_000,
      coalesceMs: 10,
      reconnect: { initialMs: 15, maxMs: 60 },
      idleWatchMs: 25,
      idleTimeoutMs: 50,
      eventsLostThrottleMs: 150,
      now: () => clock,
    })
    cleanups.push(async () => { state.stop(); client.close(); await fake.close() })

    await state.start()
    const snapsBeforeBurst = fake.requestsOf('session.snapshot').length

    // Fire burst of 12 events_lost frames synchronously -> must NOT trigger 12 snapshots!
    for (let i = 0; i < 12; i += 1) {
      fake.push('events_lost', { dropped: 5 })
    }
    await new Promise((r) => setTimeout(r, 60))
    const snapsDuringWindow = fake.requestsOf('session.snapshot').length - snapsBeforeBurst
    assert.equal(snapsDuringWindow, 1, 'burst of 12 events_lost frames must throttle to 1 leading snapshot in window')
    assert.equal(state.getStats().eventsLostCount, 12)

    // Idle watch: advance clock past idleTimeoutMs and fail next ping -> self-heals subscription!
    fake.failNext('ping', { code: 'timeout', message: 'simulated ping stall' })
    clock += 1000
    await waitFor(() => state.getStats().idleProbesFailed >= 1, { timeoutMs: 2000 })
    await waitFor(() => state.getStats().reconnectAttempts >= 1 && state.getStats().subscribed === true, { timeoutMs: 2000 })
  })

  it('SshMux tracks checks/hits/misses/rewarms/activeControls and rate-limits unreachable keepalive hosts', async () => {
    const tmpHome = makeTmp('v18-ssh-mux-')
    let clock = 50_000
    let unreachableChecks = 0
    let unreachableRewarms = 0
    let okAlive = true

    const mux = new SshMux({
      home: tmpHome,
      platform: 'darwin',
      now: () => clock,
      run: async (argv) => {
        const target = argv.at(-1)
        const isCheck = argv.includes('-O') && argv.includes('check')
        const isWarm = argv.includes('-fN')
        if (target === 'dead@host') {
          if (isCheck) unreachableChecks += 1
          if (isWarm) unreachableRewarms += 1
          return { ok: false, code: 255, stdout: '', stderr: 'Connection refused' }
        }
        if (isCheck) {
          return okAlive
            ? { ok: true, code: 0, stdout: 'Master running (pid=1234)', stderr: '' }
            : { ok: false, code: 255, stdout: '', stderr: 'not running' }
        }
        if (isWarm) {
          okAlive = true
          return { ok: true, code: 0, stdout: '', stderr: '' }
        }
        return { ok: true, code: 0, stdout: '', stderr: '' }
      },
    })
    assert.equal(mux.ensureDir(), true)

    await mux.check('alive@host')
    okAlive = false
    await mux.warm('alive@host') // miss -> rewarm -> check hit

    // Keepalive against unreachable host: first tick tries once, immediate next ticks are rate-limited!
    mux.startKeepalive({
      targets: ['alive@host', 'dead@host'],
      intervalMs: 60_000,
      minRewarmIntervalMs: 10_000,
      maxConsecutiveFailures: 2,
    })
    cleanups.push(() => mux.stopKeepalive())

    await mux.runKeepaliveTick()
    const rewarmsAfter1 = unreachableRewarms
    assert.equal(rewarmsAfter1, 1)

    // Repeat ticks immediately within cooldown -> ZERO extra rewarms or checks on dead@host
    await mux.runKeepaliveTick()
    await mux.runKeepaliveTick()
    assert.equal(unreachableRewarms, 1, 'unreachable host must be rate-limited during backoff cooldown')

    const stats = mux.getStats()
    assert.ok(stats.checks >= 4)
    assert.ok(stats.hits >= 2)
    assert.ok(stats.misses >= 2)
    assert.ok(stats.rewarms >= 2)
    assert.equal(stats.activeControls, 1)
    assert.equal(stats.keepaliveActive, true)
    mux.stopKeepalive()
    assert.equal(mux.getStats().keepaliveActive, false)
  })

  it('RemoteCache enforces bounded maxEntries LRU eviction with get promotion, sweepExpired, and getStats()', async () => {
    let clock = 10_000
    const defaultCache = new RemoteCache()
    assert.equal(defaultCache.getStats().maxEntries, 512)

    const cache = new RemoteCache({ now: () => clock, maxEntries: 3 })
    cache.set('k1', 'v1', { ttlMs: 1000 })
    cache.set('k2', 'v2', { ttlMs: 1000 })
    cache.set('k3', 'v3', { ttlMs: 5000 })

    // Promote k1 via get() so k2 becomes the LRU entry
    assert.equal(await cache.get('k1'), 'v1')
    cache.set('k4', 'v4', { ttlMs: 5000 })

    assert.equal(cache.peek('k2'), null, 'LRU entry k2 must be evicted when maxEntries exceeded')
    assert.equal(cache.peek('k1')?.value, 'v1')
    assert.equal(cache.peek('k3')?.value, 'v3')
    assert.equal(cache.peek('k4')?.value, 'v4')

    const statsMid = cache.getStats()
    assert.equal(statsMid.size, 3)
    assert.equal(statsMid.hits, 1)
    assert.equal(statsMid.evictions, 1)

    // Advance clock past k1 TTL (1000ms) while k3/k4 (5000ms) remain fresh
    clock += 2000
    const swept = cache.sweepExpired()
    assert.equal(swept, 1)
    assert.equal(cache.getStats().size, 2)
    assert.equal(await cache.get('missing'), undefined)
    assert.equal(cache.getStats().misses, 1)
  })

  it('GET /plugin/fleet/diagnostics exposes live connections stats for streamHub, client, sshMux, remoteCache, and acp', async () => {
    const root = makeTmp('v18-diag-conn-')
    const cacheHub = new CacheHub()
    const streamHub = createStreamHub({ throttleMs: 10 })
    cleanups.push(() => streamHub.close())
    const sshMux = new SshMux({ home: root, platform: 'darwin', run: async () => ({ ok: true, code: 0, stdout: 'Master running (pid=77)', stderr: '' }) })
    sshMux.ensureDir()
    await sshMux.check('dev@box')
    const remoteCache = new RemoteCache({ maxEntries: 32 })
    remoteCache.set('box:ls', ['a', 'b'], { ttlMs: 10_000 })

    const acpMod = createAcpModule({ profilesPath: join(root, 'acp-agents.json'), historyDir: join(root, 'hist'), cacheHub })
    cleanups.push(() => acpMod.dispose())
    acpMod.catalog()

    const fakeClient = {
      getStats: () => ({ totalRequests: 10, coalescedHits: 4, inFlightCount: 0, connected: true, subscribed: true, lastOkAt: Date.now() }),
    }

    const res = mockRes()
    streamHub.add(res, { state: { revision: 1, panes: [] }, delta: true })

    const router = createApiRouter({
      connection: { requestRejection: () => undefined },
      routes: registerDiagnosticsRoutes({
        cacheHub,
        streamHub,
        client: fakeClient,
        sshMux,
        remoteCache,
        acp: acpMod,
      }),
    })

    const diagRes = mockRes()
    await router.dispatch(mockReq('GET', '/plugin/fleet/diagnostics'), diagRes)
    assert.equal(diagRes.statusCode, 200)
    const body = diagRes.json()

    assert.equal(body.ok, true)
    assert.ok(body.connections && typeof body.connections === 'object')
    assert.equal(body.connections.streamHub.activeClients, 1)
    assert.equal(body.connections.streamHub.totalConnections, 1)
    assert.equal(body.connections.client.totalRequests, 10)
    assert.equal(body.connections.client.coalescedHits, 4)
    assert.equal(body.connections.sshMux.checks, 1)
    assert.equal(body.connections.sshMux.activeControls, 1)
    assert.equal(body.connections.remoteCache.size, 1)
    assert.equal(body.connections.acp.enabled, true)
    assert.equal(body.connections.acp.liveSessions, 0)
    assert.ok(body.connections.acp.catalogCache)
  })
})
