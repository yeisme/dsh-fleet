import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AcpProvider, buildRuntimePayload } from '../lib/fleet/providers/acp.js'
import { resolveAcpBinary } from '../lib/fleet/acp-discovery.js'
import { createAcpModule } from '../lib/app/modules/acp.js'
import { createApiRouter } from '../lib/api/router.js'
import { registerRoutes as registerAcpRoutes } from '../lib/api/routes/acp.js'
import { loadContract, validateDef } from '../lib/fleet/schema.js'
import { createFleetApiClient, HttpAdapter } from '../src/sdk/fleet-api-client.js'

const contract = loadContract()

/**
 * Mock ACP agent supporting configOptions (flat or grouped), legacy models/modes,
 * set_config_option / set_model / set_mode, and deterministic prompt/config RPC errors.
 */
const MOCK_V17_ACP_AGENT = `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

const variant = process.env.V17_MOCK_VARIANT || 'opencode'
const sessionId = 'v17-sess-' + variant + '-' + process.pid
const calls = []

let configOptions = null
let models = null
let modes = null

if (variant === 'opencode') {
  configOptions = [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'opencode/big-pickle',
      options: [
        { value: 'opencode/big-pickle', name: 'Big Pickle', description: 'Fast default' },
        { value: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', description: 'Balanced reasoning' },
      ],
    },
    {
      id: 'agent',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: 'build',
      options: [
        { value: 'build', name: 'Build', description: 'Edit files and run tools' },
        { value: 'plan', name: 'Plan', description: 'Read-only planning' },
      ],
    },
    {
      id: 'thought_level',
      name: 'Thinking',
      category: 'thought_level',
      type: 'select',
      currentValue: 'medium',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
    },
  ]
} else if (variant === 'dsh') {
  configOptions = [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'claude-sonnet-4-5',
      options: [
        {
          group: 'anthropic',
          name: 'Anthropic',
          options: [
            { value: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', description: 'Balanced' },
            { value: 'claude-opus-4-1', name: 'Claude Opus 4.1', description: 'Deep' },
          ],
        },
        {
          group: 'openai',
          name: 'OpenAI',
          options: [
            { value: 'gpt-5-codex', name: 'GPT-5 Codex', description: 'Coding' },
          ],
        },
      ],
    },
  ]
} else if (variant === 'gemini') {
  models = {
    currentModelId: 'auto-gemini-2.5',
    availableModels: [
      { modelId: 'auto-gemini-2.5', name: 'Auto (Gemini 2.5)', description: 'Automatic routing' },
      { modelId: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', description: 'Flagship reasoning' },
    ],
  }
  modes = {
    currentModeId: 'default',
    availableModes: [
      { id: 'default', name: 'Default', description: 'Ask before edits' },
      { id: 'autoEdit', name: 'Auto Edit', description: 'Auto-approve file edits' },
      { id: 'yolo', name: 'YOLO', description: 'Auto-approve everything' },
      { id: 'plan', name: 'Plan', description: 'Read-only planning' },
    ],
  }
}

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
        agentCapabilities: { loadSession: false },
        agentInfo: { name: 'mock-v17-' + variant, title: 'Mock V17 ' + variant, version: '1.0.0' },
      },
    })
    return
  }

  if (msg.method === 'session/new') {
    const result = { sessionId }
    if (configOptions) result.configOptions = configOptions
    if (models) result.models = models
    if (modes) result.modes = modes
    send({ jsonrpc: '2.0', id: msg.id, result })
    return
  }

  if (msg.method === 'session/set_config_option') {
    calls.push({ method: msg.method, params: msg.params })
    const { configId, value } = msg.params || {}
    if (value === 'trigger-rpc-error') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32602,
          message: 'Model rejected using Bearer secret_cfg_token_12345 and sk-proj-badsecret987654',
        },
      })
      return
    }
    if (Array.isArray(configOptions)) {
      const target = configOptions.find((o) => o.id === configId)
      if (target) target.currentValue = value
    }
    if (process.env.V17_RETURN_EMPTY_RPC === '1') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} })
    } else {
      send({ jsonrpc: '2.0', id: msg.id, result: { configOptions } })
    }
    return
  }

  if (msg.method === 'session/set_model') {
    calls.push({ method: msg.method, params: msg.params })
    const { modelId } = msg.params || {}
    if (modelId === 'trigger-rpc-error') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32000, message: 'Quota exceeded for api_key=super_secret_api_key_777' },
      })
      return
    }
    if (models) models.currentModelId = modelId
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
    return
  }

  if (msg.method === 'session/set_mode') {
    calls.push({ method: msg.method, params: msg.params })
    const { modeId } = msg.params || {}
    if (modes) modes.currentModeId = modeId
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
    return
  }

  if (msg.method === 'session/prompt') {
    const text = msg.params?.prompt?.[0]?.text || ''
    if (text.includes('dump-calls')) {
      sendUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(calls) } })
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      return
    }
    if (text.includes('fail-with-secret')) {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32001,
          message: '\\u001b[31mUpstream auth failed\\u001b[0m: Bearer live_token_abc999 sk-ant-secretkey1234567890 api_key=rawkey_998877',
        },
      })
      return
    }
    if (text.includes('fail-long-error')) {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32603,
          message: 'LONG_RPC_ERR:' + 'z'.repeat(420),
        },
      })
      return
    }
    if (text.includes('fail-with-details')) {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32603,
          message: 'Internal error',
          data: { details: 'Model capacity exhausted for ghp_1234567890abcdefghij' },
        },
      })
      return
    }
    sendUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OK:' + text } })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
    return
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
    baseUrl: `http://127.0.0.1:${port}/plugin/fleet`,
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

describe('V17 Pillar 1: ACP dual model/mode switching, prompt error transparency & SDK/route wiring', () => {
  const cleanups = []
  const tempDirs = []

  const makeTmp = (prefix) => {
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

  it('buildRuntimePayload normalizes opencode flat configOptions, dsh grouped configOptions, and gemini models+modes', () => {
    assert.equal(buildRuntimePayload(null), null)
    assert.equal(buildRuntimePayload(undefined), null)

    // 1. opencode flat configOptions
    const opencodeRuntime = buildRuntimePayload({
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'opencode/big-pickle',
          options: [
            { value: 'opencode/big-pickle', name: 'Big Pickle', description: 'Fast default' },
            { value: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', description: 'Balanced' },
          ],
        },
        {
          id: 'agent',
          name: 'Mode',
          category: 'mode',
          type: 'select',
          currentValue: 'build',
          options: [
            { value: 'build', name: 'Build', description: 'Standard' },
            { value: 'plan', name: 'Plan', description: 'Read-only' },
          ],
        },
      ],
    })
    assert.equal(opencodeRuntime.model, 'Big Pickle')
    assert.equal(opencodeRuntime.mode, 'Build')
    assert.equal(opencodeRuntime.currentModelId, 'opencode/big-pickle')
    assert.equal(opencodeRuntime.currentModeId, 'build')
    assert.equal(opencodeRuntime.modelConfigId, 'model')
    assert.equal(opencodeRuntime.modeConfigId, 'agent')
    assert.deepEqual(opencodeRuntime.modelOptions, [
      { value: 'opencode/big-pickle', label: 'Big Pickle', description: 'Fast default', group: null },
      { value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', description: 'Balanced', group: null },
    ])
    assert.deepEqual(opencodeRuntime.modeOptions, [
      { value: 'build', label: 'Build', description: 'Standard', group: null },
      { value: 'plan', label: 'Plan', description: 'Read-only', group: null },
    ])
    assert.ok(Array.isArray(opencodeRuntime.configOptions))

    // 2. dsh grouped configOptions
    const dshRuntime = buildRuntimePayload({
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'claude-opus-4-1',
          options: [
            {
              group: 'anthropic',
              name: 'Anthropic',
              options: [
                { value: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', description: 'Balanced' },
                { value: 'claude-opus-4-1', name: 'Claude Opus 4.1' },
              ],
            },
            {
              group: 'openai',
              name: 'OpenAI',
              options: [
                { value: 'gpt-5-codex', name: 'GPT-5 Codex', description: 'Coding' },
              ],
            },
          ],
        },
      ],
    })
    assert.equal(dshRuntime.model, 'Claude Opus 4.1')
    assert.equal(dshRuntime.mode, null)
    assert.equal(dshRuntime.currentModelId, 'claude-opus-4-1')
    assert.equal(dshRuntime.currentModeId, null)
    assert.equal(dshRuntime.modelConfigId, 'model')
    assert.equal(dshRuntime.modeConfigId, null)
    assert.deepEqual(dshRuntime.modelOptions, [
      { value: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', description: 'Balanced', group: 'Anthropic' },
      { value: 'claude-opus-4-1', label: 'Claude Opus 4.1', description: null, group: 'Anthropic' },
      { value: 'gpt-5-codex', label: 'GPT-5 Codex', description: 'Coding', group: 'OpenAI' },
    ])
    assert.deepEqual(dshRuntime.modeOptions, [])

    // 3. gemini models + modes (no configOptions)
    const geminiRuntime = buildRuntimePayload({
      models: {
        currentModelId: 'auto-gemini-2.5',
        availableModels: [
          { modelId: 'auto-gemini-2.5', name: 'Auto (Gemini 2.5)', description: 'Automatic' },
          { modelId: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', description: 'Flagship' },
        ],
      },
      modes: {
        currentModeId: 'default',
        availableModes: [
          { id: 'default', name: 'Default', description: 'Prompt before tools' },
          { id: 'plan', name: 'Plan', description: 'Read-only planning' },
        ],
      },
    })
    assert.equal(geminiRuntime.model, 'Auto (Gemini 2.5)')
    assert.equal(geminiRuntime.mode, 'Default')
    assert.equal(geminiRuntime.currentModelId, 'auto-gemini-2.5')
    assert.equal(geminiRuntime.currentModeId, 'default')
    assert.equal(geminiRuntime.modelConfigId, null)
    assert.equal(geminiRuntime.modeConfigId, null)
    assert.deepEqual(geminiRuntime.modelOptions, [
      { value: 'auto-gemini-2.5', label: 'Auto (Gemini 2.5)', description: 'Automatic', group: null },
      { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', description: 'Flagship', group: null },
    ])
    assert.deepEqual(geminiRuntime.modeOptions, [
      { value: 'default', label: 'Default', description: 'Prompt before tools', group: null },
      { value: 'plan', label: 'Plan', description: 'Read-only planning', group: null },
    ])
    assert.equal(geminiRuntime.models.currentModelId, 'auto-gemini-2.5')
    assert.equal(geminiRuntime.modes.currentModeId, 'default')
    assert.equal(geminiRuntime.configOptions, null)
  })

  it('setSessionConfig routes dual protocols (set_config_option / set_model / set_mode), patches in-place, bumps revision, and enforces policy', async () => {
    const root = makeTmp('dsh-v17-acp-cfg-')
    let writePolicy = 'all'
    const dshPanes = new Set()
    const logs = []
    const provider = new AcpProvider({
      historyDir: join(root, 'history'),
      policy: () => ({ write: writePolicy, dshPanes }),
      log: (entry) => logs.push(entry),
    })
    cleanups.push(() => provider.stop())

    let changeCount = 0
    provider.onChange(() => { changeCount += 1 })

    // A. OpenCode-style configOptions (with category:'mode' under id:'agent')
    const opencodePane = await provider.connectSession({
      id: 'oc-cfg',
      command: process.execPath,
      args: ['-e', MOCK_V17_ACP_AGENT],
      cwd: root,
      env: { V17_MOCK_VARIANT: 'opencode' },
      kind: 'opencode',
    })
    assert.equal(opencodePane.runtime.currentModelId, 'opencode/big-pickle')
    assert.equal(opencodePane.runtime.currentModeId, 'build')
    assert.equal(opencodePane.runtime.modelConfigId, 'model')
    assert.equal(opencodePane.runtime.modeConfigId, 'agent')

    const revBeforeModel = opencodePane.revision
    const changesBefore = changeCount
    const modelRes = await provider.setSessionConfig(opencodePane.id, { modelId: 'anthropic/claude-sonnet-4' })
    assert.equal(modelRes.ok, true)
    assert.equal(modelRes.sessionId, opencodePane.id)
    assert.equal(modelRes.revision, revBeforeModel + 1)
    assert.equal(modelRes.runtime.model, 'Claude Sonnet 4')
    assert.equal(modelRes.runtime.currentModelId, 'anthropic/claude-sonnet-4')
    assert.ok(changeCount > changesBefore, 'setSessionConfig must trigger onChange')

    const modeRes = await provider.setSessionConfig(opencodePane.id, { modeId: 'plan' })
    assert.equal(modeRes.ok, true)
    assert.equal(modeRes.runtime.mode, 'Plan')
    assert.equal(modeRes.runtime.currentModeId, 'plan')

    const explicitRes = await provider.setSessionConfig(opencodePane.id, { configId: 'thought_level', value: 'high' })
    assert.equal(explicitRes.ok, true)
    assert.equal(explicitRes.runtime.configOptions.find((o) => o.id === 'thought_level')?.currentValue, 'high')

    // Verify the exact JSON-RPC methods sent to opencode mock
    await provider.act({ pane: opencodePane.id, verb: 'prompt', text: 'dump-calls' })
    await waitFor(() => provider.listPanes().find((p) => p.id === opencodePane.id)?.status === 'done')
    const ocFrames = await provider.frames(opencodePane.id)
    const ocCallsText = ocFrames.frames.find((f) => f.role === 'assistant')?.text
    const ocCalls = JSON.parse(ocCallsText)
    assert.equal(ocCalls.length, 3)
    assert.equal(ocCalls[0].method, 'session/set_config_option')
    assert.equal(ocCalls[0].params.configId, 'model')
    assert.equal(ocCalls[0].params.value, 'anthropic/claude-sonnet-4')
    assert.equal(ocCalls[1].method, 'session/set_config_option')
    assert.equal(ocCalls[1].params.configId, 'agent')
    assert.equal(ocCalls[1].params.value, 'plan')
    assert.equal(ocCalls[2].method, 'session/set_config_option')
    assert.equal(ocCalls[2].params.configId, 'thought_level')
    assert.equal(ocCalls[2].params.value, 'high')

    // B. DSH-style grouped configOptions with empty `{}` RPC result (verifies in-place patch!)
    const dshPane = await provider.connectSession({
      id: 'dsh-cfg',
      command: process.execPath,
      args: ['-e', MOCK_V17_ACP_AGENT],
      cwd: root,
      env: { V17_MOCK_VARIANT: 'dsh', V17_RETURN_EMPTY_RPC: '1' },
      kind: 'dsh',
    })
    assert.equal(dshPane.runtime.modelOptions.length, 3)
    assert.equal(dshPane.runtime.modelOptions[2].group, 'OpenAI')
    const dshSwitch = await provider.setSessionConfig(dshPane.id, { modelId: 'gpt-5-codex' })
    assert.equal(dshSwitch.ok, true)
    assert.equal(dshSwitch.runtime.model, 'GPT-5 Codex')
    assert.equal(dshSwitch.runtime.currentModelId, 'gpt-5-codex')

    // C. Gemini-style models + modes (routes to session/set_model and session/set_mode)
    const geminiPane = await provider.connectSession({
      id: 'gem-cfg',
      command: process.execPath,
      args: ['-e', MOCK_V17_ACP_AGENT],
      cwd: root,
      env: { V17_MOCK_VARIANT: 'gemini' },
      kind: 'gemini',
    })
    assert.equal(geminiPane.runtime.modelConfigId, null)
    assert.equal(geminiPane.runtime.modeConfigId, null)
    assert.equal(geminiPane.runtime.currentModelId, 'auto-gemini-2.5')
    assert.equal(geminiPane.runtime.currentModeId, 'default')

    const gemModel = await provider.setSessionConfig(geminiPane.id, { modelId: 'gemini-2.5-pro' })
    assert.equal(gemModel.ok, true)
    assert.equal(gemModel.runtime.model, 'Gemini 2.5 Pro')
    assert.equal(gemModel.runtime.currentModelId, 'gemini-2.5-pro')

    const gemMode = await provider.setSessionConfig(geminiPane.id, { modeId: 'plan' })
    assert.equal(gemMode.ok, true)
    assert.equal(gemMode.runtime.mode, 'Plan')
    assert.equal(gemMode.runtime.currentModeId, 'plan')

    await provider.act({ pane: geminiPane.id, verb: 'prompt', text: 'dump-calls' })
    await waitFor(() => provider.listPanes().find((p) => p.id === geminiPane.id)?.status === 'done')
    const gemFrames = await provider.frames(geminiPane.id)
    const gemCalls = JSON.parse(gemFrames.frames.find((f) => f.role === 'assistant')?.text)
    assert.equal(gemCalls[0].method, 'session/set_model')
    assert.equal(gemCalls[0].params.modelId, 'gemini-2.5-pro')
    assert.equal(gemCalls[1].method, 'session/set_mode')
    assert.equal(gemCalls[1].params.modeId, 'plan')

    // D. Policy, validation, unknown-session, and sanitized RPC error handling
    const missingRes = await provider.setSessionConfig('acp:no-such-session', { modelId: 'x' })
    assert.equal(missingRes.ok, false)
    assert.equal(missingRes.reason, 'unknown-session')

    const invalidRes = await provider.setSessionConfig(opencodePane.id, { configId: 'model' })
    assert.equal(invalidRes.ok, false)
    assert.equal(invalidRes.reason, 'invalid-request')

    writePolicy = 'read-only'
    const roRes = await provider.setSessionConfig(opencodePane.id, { modelId: 'opencode/big-pickle' })
    assert.equal(roRes.ok, false)
    assert.equal(roRes.reason, 'policy-denied')

    writePolicy = 'dsh-only'
    const dshOnlyDenied = await provider.setSessionConfig(opencodePane.id, { modelId: 'opencode/big-pickle' })
    assert.equal(dshOnlyDenied.ok, false)
    assert.equal(dshOnlyDenied.reason, 'policy-denied')

    dshPanes.add(opencodePane.id)
    const dshOnlyAllowed = await provider.setSessionConfig(opencodePane.id, { modelId: 'opencode/big-pickle' })
    assert.equal(dshOnlyAllowed.ok, true)
    assert.equal(dshOnlyAllowed.runtime.currentModelId, 'opencode/big-pickle')

    // Agent RPC error redacts secrets even when session.connected === true
    writePolicy = 'all'
    const rpcErr = await provider.setSessionConfig(opencodePane.id, { modelId: 'trigger-rpc-error' })
    assert.equal(rpcErr.ok, false)
    assert.equal(rpcErr.reason, 'herdr-error')
    assert.match(rpcErr.message, /Bearer \[REDACTED\]/)
    assert.equal(rpcErr.message.includes('secret_cfg_token_12345'), false)
    assert.equal(rpcErr.message.includes('sk-proj-badsecret987654'), false)

    // Offline session returns session-offline
    const liveSess = provider._findSession(opencodePane.id)
    liveSess.connected = false
    const offlineRes = await provider.setSessionConfig(opencodePane.id, { modelId: 'opencode/big-pickle' })
    assert.equal(offlineRes.ok, false)
    assert.equal(offlineRes.reason, 'session-offline')
    liveSess.connected = true
  })

  it('POST /plugin/fleet/acp/sessions/:id/config, DELETE /sessions/:id, and HttpAdapter.setAcpConfig wire cleanly', async () => {
    const root = makeTmp('dsh-v17-acp-http-')
    let writePolicy = 'all'
    let reconcileCalls = 0

    const acpModule = createAcpModule({
      profilesPath: join(root, 'acp-agents.json'),
      historyDir: join(root, 'acp-sessions'),
      policy: () => ({ write: writePolicy, dshPanes: new Set() }),
    })
    cleanups.push(() => acpModule.dispose())

    assert.equal(typeof acpModule.setSessionConfig, 'function')
    assert.equal(typeof acpModule.disconnectSession, 'function')

    const routes = registerAcpRoutes({
      acp: acpModule,
      service: { state: () => ({ policy: { write: writePolicy } }) },
      workspaceSync: {
        reconcile: async () => { reconcileCalls += 1 },
      },
    })
    const srv = await startTestServer(routes)
    cleanups.push(() => srv.close())

    const adapter = new HttpAdapter({ baseUrl: srv.baseUrl })
    const client = createFleetApiClient({ adapter })

    const session = await acpModule.start({
      id: 'http-gemini',
      command: process.execPath,
      args: ['-e', MOCK_V17_ACP_AGENT],
      cwd: root,
      env: { V17_MOCK_VARIANT: 'gemini' },
      kind: 'gemini',
    })

    // Seed pane read cache and telemetry cache to verify invalidation on setAcpConfig success
    adapter.cache.set('frames:test', { ok: true }, { ns: 'frames', tags: ['frames', `pane:${session.id}`], ttlMs: 10_000 })
    adapter.cache.set('telemetry:all', { ok: true }, { ns: 'telemetry', tags: ['telemetry'], ttlMs: 10_000 })
    assert.ok(adapter.cache.peek('frames:test'))
    assert.ok(adapter.cache.peek('telemetry:all'))

    // 1. Valid SDK setAcpConfig call (mode switch)
    const modeRes = await client.acp.setAcpConfig(session.id, { modeId: 'plan' })
    assert.equal(modeRes.ok, true)
    assert.equal(modeRes.status, 200)
    assert.equal(modeRes.sessionId, session.id)
    assert.equal(modeRes.runtime.mode, 'Plan')
    assert.equal(modeRes.runtime.currentModeId, 'plan')
    assert.equal(adapter.cache.peek('frames:test'), null, 'pane cache must be invalidated after setAcpConfig')
    assert.equal(adapter.cache.peek('telemetry:all'), null, 'telemetry cache must be invalidated after setAcpConfig')

    // 2. Invalid request body -> 400
    const badRes = await client.acp.setAcpConfig(session.id, {})
    assert.equal(badRes.ok, false)
    assert.equal(badRes.status, 400)
    assert.equal(badRes.reason, 'invalid-request')

    const missingValRes = await client.acp.setAcpConfig(session.id, { configId: 'model' })
    assert.equal(missingValRes.ok, false)
    assert.equal(missingValRes.status, 400)

    // 3. Read-only policy -> 403 policy-denied
    writePolicy = 'read-only'
    const deniedRes = await client.acp.setAcpConfig(session.id, { modelId: 'gemini-2.5-pro' })
    assert.equal(deniedRes.ok, false)
    assert.equal(deniedRes.status, 403)
    assert.equal(deniedRes.reason, 'policy-denied')

    // 4. Unknown session -> 404 unknown-session
    writePolicy = 'all'
    const notFoundRes = await client.acp.setAcpConfig('acp:does-not-exist', { modelId: 'gemini-2.5-pro' })
    assert.equal(notFoundRes.ok, false)
    assert.equal(notFoundRes.status, 404)
    assert.equal(notFoundRes.reason, 'unknown-session')

    // 5. Upstream RPC error -> 502 herdr-error with redacted secret
    const rpcErrRes = await client.acp.setAcpConfig(session.id, { modelId: 'trigger-rpc-error' })
    assert.equal(rpcErrRes.ok, false)
    assert.equal(rpcErrRes.status, 502)
    assert.equal(rpcErrRes.reason, 'herdr-error')
    assert.match(rpcErrRes.message, /api_key=\[REDACTED\]/)
    assert.equal(rpcErrRes.message.includes('super_secret_api_key_777'), false)

    // 6. DELETE /plugin/fleet/acp/sessions/:id returns { ok, disconnected, sessionId } and triggers workspaceSync.reconcile
    const delRes = await client.acp.disconnectAcp(session.id)
    assert.equal(delRes.status, 200)
    assert.equal(delRes.ok, true)
    assert.equal(delRes.disconnected, true)
    assert.equal(delRes.sessionId, session.id)
    await waitFor(() => reconcileCalls === 1)

    // Second DELETE on already-disconnected session returns ok: false, disconnected: false
    const delAgain = await client.acp.disconnectAcp(session.id)
    assert.equal(delAgain.status, 200)
    assert.equal(delAgain.ok, false)
    assert.equal(delAgain.disconnected, false)
    assert.equal(delAgain.sessionId, session.id)
  })

  it('session/prompt RPC failure emits a sanitized, persisted system error frame instead of silently swallowing', async () => {
    const root = makeTmp('dsh-v17-acp-err-')
    const historyDir = join(root, 'acp-sessions')
    mkdirSync(historyDir, { recursive: true })
    const logs = []

    const provider = new AcpProvider({
      historyDir,
      log: (entry) => logs.push(entry),
    })
    cleanups.push(() => provider.stop())

    const pane = await provider.connectSession({
      id: 'err-transparency',
      command: process.execPath,
      args: ['-e', MOCK_V17_ACP_AGENT],
      cwd: root,
      env: { V17_MOCK_VARIANT: 'opencode' },
      kind: 'opencode',
    })

    let changes = 0
    provider.onChange(() => { changes += 1 })

    const secretPrompt = 'PROMPT_ONLY_SECRET_5544 fail-with-secret'
    const revBefore = pane.revision
    await provider.act({ pane: pane.id, verb: 'prompt', text: secretPrompt })

    const donePane = await waitFor(() => {
      const current = provider.listPanes().find((p) => p.id === pane.id)
      return current?.status === 'done' ? current : null
    })
    assert.ok(donePane.revision > revBefore, 'revision must increment on prompt error')
    assert.ok(changes > 0, 'onChange must fire on prompt error')
    assert.match(donePane.summary, /^ACP 执行失败：/)
    assert.match(donePane.summary, /Upstream auth failed/)
    assert.match(donePane.summary, /Bearer \[REDACTED\]/)
    assert.equal(donePane.summarySource, 'transcript')
    assert.equal(donePane.summary.includes('live_token_abc999'), false)
    assert.equal(donePane.summary.includes('sk-ant-secretkey1234567890'), false)
    assert.equal(donePane.summary.includes('rawkey_998877'), false)
    assert.equal(donePane.summary.includes('\u001b['), false, 'ANSI escape codes must be stripped')

    // 1. Live provider.frames() contains contract-valid system error frame
    const framesRes = await provider.frames(pane.id)
    assert.deepEqual(validateDef(contract, 'FramesResponse', framesRes).errors, [])
    const sysErrFrame = framesRes.frames.find((f) => f.kind === 'text' && f.role === 'system' && f.text.startsWith('ACP 执行失败：'))
    assert.ok(sysErrFrame, 'session.frames must record system error frame')
    assert.match(sysErrFrame.text, /Upstream auth failed/)
    assert.match(sysErrFrame.text, /Bearer \[REDACTED\]/)
    assert.equal(sysErrFrame.text.includes('live_token_abc999'), false)
    assert.equal(sysErrFrame.text.includes('sk-ant-secretkey1234567890'), false)
    assert.equal(sysErrFrame.text.includes('rawkey_998877'), false)

    // 2. Structured frames AND durable JSONL history on disk contain the system error frame
    const structured = provider.getSessionFrames(pane.id)
    const structErr = structured.find((f) => f.kind === 'text' && f.role === 'system' && f.text.startsWith('ACP 执行失败：'))
    assert.ok(structErr, 'session.structuredFrames must record system error frame')
    assert.equal(structErr.text, sysErrFrame.text)

    const jsonl = readFileSync(join(historyDir, 'err-transparency.jsonl'), 'utf8')
    assert.match(jsonl, /ACP 执行失败：/)
    assert.equal(jsonl.includes('live_token_abc999'), false)
    assert.equal(jsonl.includes('sk-ant-secretkey1234567890'), false)

    // 3. Overlong RPC error is clamped to MAX_STDERR_DIAG_CHARS (240)
    await provider.act({ pane: pane.id, verb: 'prompt', text: 'fail-long-error' })
    await waitFor(() => {
      const fr = provider.getSessionFrames(pane.id)
      return fr.find((f) => f.role === 'system' && f.text.includes('LONG_RPC_ERR:'))
    })
    const longErrFrame = provider.getSessionFrames(pane.id).find((f) => f.role === 'system' && f.text.includes('LONG_RPC_ERR:'))
    assert.ok(longErrFrame.text.length <= 'ACP 执行失败：'.length + 240, `expected clamped error text, got length ${longErrFrame.text.length}`)

    // 4. Error data.details is surfaced and secrets redacted
    await provider.act({ pane: pane.id, verb: 'prompt', text: 'fail-with-details' })
    const detailFrame = await waitFor(() => {
      const fr = provider.getSessionFrames(pane.id)
      return fr.find((f) => f.role === 'system' && f.text.includes('Model capacity exhausted'))
    })
    assert.match(detailFrame.text, /\[REDACTED\]/)
    assert.equal(detailFrame.text.includes('ghp_1234567890abcdefghij'), false)

    // 5. Prompt text NEVER leaked into provider logs
    assert.equal(JSON.stringify(logs).includes('PROMPT_ONLY_SECRET_5544'), false)
  })

  it('live smoke (optional): real local opencode acp session/new -> normalized options -> setSessionConfig -> disconnect', async (t) => {
    const opencodeBin = existsSync('/opt/homebrew/bin/opencode')
      ? '/opt/homebrew/bin/opencode'
      : resolveAcpBinary('opencode')
    if (!opencodeBin) {
      t.skip('opencode CLI is not installed in this environment')
      return
    }

    const provider = new AcpProvider({ rpcTimeoutMs: 20_000 })
    cleanups.push(() => provider.stop())

    const pane = await provider.connectSession({
      id: 'v17-live-opencode',
      kind: 'opencode',
      command: opencodeBin,
      args: ['acp'],
      cwd: process.cwd(),
    })

    assert.ok(pane.runtime, 'opencode acp must expose runtime metadata')
    assert.ok(Array.isArray(pane.runtime.modelOptions) && pane.runtime.modelOptions.length > 0, 'opencode must expose normalized modelOptions')
    assert.ok(Array.isArray(pane.runtime.modeOptions) && pane.runtime.modeOptions.length > 0, 'opencode must expose normalized modeOptions')

    // Attempt a real live mode switch and model switch
    if (pane.runtime.modeOptions.length > 1) {
      const altMode = pane.runtime.modeOptions.find((m) => m.value !== pane.runtime.currentModeId) ?? pane.runtime.modeOptions[0]
      const res = await provider.setSessionConfig(pane.id, { modeId: altMode.value })
      assert.equal(res.ok, true, `opencode live mode switch failed: ${res.message ?? res.reason}`)
      assert.equal(res.runtime.currentModeId, altMode.value)
    }
    if (pane.runtime.modelOptions.length > 1) {
      const altModel = pane.runtime.modelOptions.find((m) => m.value !== pane.runtime.currentModelId) ?? pane.runtime.modelOptions[0]
      const res = await provider.setSessionConfig(pane.id, { modelId: altModel.value })
      assert.equal(res.ok, true, `opencode live model switch failed: ${res.message ?? res.reason}`)
      assert.equal(res.runtime.currentModelId, altModel.value)
    }

    const disconnected = await provider.disconnectSession(pane.id)
    assert.equal(disconnected, true)
    assert.equal(provider.listPanes().length, 0)
  })

  it('live smoke (optional): real local gemini --acp session/new -> normalized options -> setSessionConfig default -> plan -> disconnect', async (t) => {
    const geminiBin = existsSync('/opt/homebrew/bin/gemini')
      ? '/opt/homebrew/bin/gemini'
      : resolveAcpBinary('gemini')
    if (!geminiBin) {
      t.skip('gemini CLI is not installed in this environment')
      return
    }

    const provider = new AcpProvider({ rpcTimeoutMs: 25_000 })
    cleanups.push(() => provider.stop())

    const pane = await provider.connectSession({
      id: 'v17-live-gemini',
      kind: 'gemini',
      command: geminiBin,
      args: ['--acp'],
      cwd: process.cwd(),
    })

    assert.ok(pane.runtime, 'gemini --acp must expose runtime metadata')
    assert.ok(Array.isArray(pane.runtime.modelOptions), 'runtime.modelOptions must be an array')
    assert.ok(Array.isArray(pane.runtime.modeOptions), 'runtime.modeOptions must be an array')
    assert.ok(pane.runtime.modeOptions.length > 0, 'gemini --acp should expose available modes')

    const planOpt = pane.runtime.modeOptions.find((m) => m.value === 'plan')
      ?? pane.runtime.modeOptions.find((m) => m.value !== pane.runtime.currentModeId)
      ?? pane.runtime.modeOptions[0]

    const switchRes = await provider.setSessionConfig(pane.id, { modeId: planOpt.value })
    assert.equal(switchRes.ok, true, `gemini live mode switch failed: ${switchRes.message ?? switchRes.reason}`)
    assert.equal(switchRes.runtime.currentModeId, planOpt.value)

    const disconnected = await provider.disconnectSession(pane.id)
    assert.equal(disconnected, true)
    assert.equal(provider.listPanes().length, 0)
  })
})
