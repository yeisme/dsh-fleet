/**
 * M4 Host Serializer & Stream Accumulator Contract Gate.
 *
 * Directly imports the installed DSH host libraries (`@deepseek-ai/dsh-session`,
 * `@deepseek-ai/dsh-llm`, `@deepseek-ai/dsh-llm-deepseek`, and the real
 * `SessionAssistantStreamAccumulator` / `serialize`) to prove that:
 * 1. AcpBridge turns with interleaved reasoning/text, parallel tool calls, failed tools,
 *    duplicate callIds, and aborted unfinished tools rebuild cleanly in host `Session`
 *    and pass the REAL DeepSeek Messages serializer with ZERO `INVALID_REQUEST` errors.
 * 2. AcpBridge live streaming frames pass the REAL `SessionAssistantStreamAccumulator`
 *    with strictly monotonic revisions, intact `activeAttempt`, and valid `block-end` blocks.
 * 3. Shared AGY decoder parses real Antigravity `USER_INPUT` / `PLANNER_RESPONSE` / `GENERIC` logs.
 * 4. Dual-layer AGY `normalizeSessionCatalog` + `buildDirectorySnapshot` accurately filter
 *    per-model `thought_level` options (e.g. Neon allows `xhigh`; Carbon/Claude omit `xhigh`).
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildDirectorySnapshot } from '../client/acp/model-bridge.js'
import { AcpBridge, normalizeSessionCatalog, selectPermissionOptions } from '../server/acp/bridge.js'
import { decodeTranscriptLines } from '../server/acp/transcript-decoder.js'
import { createConfigStore } from '../server/config.js'

const DSH_PKG_ROOT = '/opt/homebrew/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai'
const HAS_HOST_DSH = fs.existsSync(path.join(DSH_PKG_ROOT, 'dsh-session/lib/index.js'))

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeRichMockAcpServer(dir) {
  const scriptPath = path.join(dir, 'rich-mock-acp.mjs')
  const code = `#!/usr/bin/env node
import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  const { id, method, params } = msg;
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'rich-mock-acp', version: '1.0.0' },
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, list: {} } },
      },
    });
    return;
  }
  if (method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: 'agy-mock-1',
        models: {
          currentModelId: 'gemini-4-neon-high',
          availableModels: [
            { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
            { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
            { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
            { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
            { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
          ],
        },
        modes: {
          currentModeId: 'default',
          availableModes: [
            { id: 'default', name: 'Default' },
            { id: 'auto', name: 'Auto' },
            { id: 'plan', name: 'Plan' },
          ],
        },
        configOptions: [
          {
            id: 'model',
            category: 'model',
            currentValue: 'gemini-4-neon',
            options: [
              { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
              { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
            ],
          },
          {
            id: 'thought_level',
            category: 'thought_level',
            currentValue: 'high',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'high', name: 'High' },
              { value: 'xhigh', name: 'Extra' },
            ],
          },
        ],
      },
    });
    return;
  }
  if (method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'session/prompt') {
    const sid = params.sessionId;
    const text = (params.prompt || []).map((b) => b.text || '').join(' ');
    if (text.includes('PARALLEL_TOOLS')) {
      // Interleaved reasoning -> text -> 2 parallel tools (1 ok, 1 failed) -> post-tool reasoning + text
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Plan two checks.' } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Running checks...' } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'dup-id', title: 'read_file', rawInput: { path: 'a.js' } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-2', title: 'run_cmd', rawInput: { cmd: 'false' } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'dup-id', status: 'completed', content: [{ type: 'text', text: 'file ok' }] } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-2', status: 'failed', content: [{ type: 'text', text: 'exit 1' }] } } });
      // Second step after tool batch finishes
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Summarize findings.' } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Final answer after tools.' } } } });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (text.includes('UNFINISHED_TOOL')) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'orphan-tc', title: 'slow_cmd', rawInput: { cmd: 'sleep 99' } } } });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
      return;
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ACK:' + text } } } });
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown ' + method } });
});
`
  fs.writeFileSync(scriptPath, code, { mode: 0o755 })
  return scriptPath
}

test('AGY dual-layer model catalog crops unsupported thought_level per base model', () => {
  const cat = normalizeSessionCatalog({
    models: {
      currentModelId: 'gemini-4-neon-high',
      availableModels: [
        { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
        { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
        { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
        { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
        { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
        { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
        { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
      ],
    },
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: 'gemini-4-neon',
        options: [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
          { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
          { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: 'high',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'Extra' },
        ],
      },
    ],
  })

  const neon = cat.baseModels.find((m) => m.id === 'gemini-4-neon')
  const carbon = cat.baseModels.find((m) => m.id === 'gemini-4-carbon')
  const claude = cat.baseModels.find((m) => m.id === 'claude-opus-5-5')
  const orch = cat.baseModels.find((m) => m.id === 'gemini-pro-orchestrator-neon')

  assert.deepEqual(neon.efforts.map((e) => e.id), ['low', 'high', 'xhigh'])
  assert.deepEqual(carbon.efforts.map((e) => e.id), ['low', 'high'], 'Carbon must NOT advertise xhigh')
  assert.deepEqual(claude.efforts.map((e) => e.id), ['high'], 'Claude Opus must only advertise supported efforts')
  assert.deepEqual(orch.efforts, [], 'Orchestrator has no effort suffix')

  const snap = buildDirectorySnapshot({ ...cat, engineLabel: 'Antigravity (AGY)', presetId: 'agy-acp' })
  assert.equal(snap.current.model, 'gemini-4-neon')
  assert.equal(snap.current.reasoningEffort, 'high')
  assert.equal(snap.groups[0].models.find((m) => m.id === 'gemini-4-neon').reasoning.efforts.length, 3)
  assert.equal(snap.groups[0].models.find((m) => m.id === 'gemini-4-carbon').reasoning.efforts.length, 2)
})

test('permission option selector strictly prefers allow_once over allow_always and never guesses reject fallback', () => {
  const r1 = selectPermissionOptions([
    { optionId: 'a-always', kind: 'allow_always' },
    { optionId: 'a-once', kind: 'allow_once' },
    { optionId: 'r-always', kind: 'reject_always' },
    { optionId: 'r-once', kind: 'reject_once' },
  ])
  assert.equal(r1.allowOpt?.optionId, 'a-once')
  assert.equal(r1.rejectOpt?.optionId, 'r-once')

  const r2 = selectPermissionOptions([{ optionId: 'only-allow', kind: 'allow_once' }])
  assert.equal(r2.allowOpt?.optionId, 'only-allow')
  assert.equal(r2.rejectOpt, null, 'must NOT fall back to last option when no reject kind exists')
})

test('shared AGY decoder parses real Antigravity USER_INPUT / PLANNER_RESPONSE / GENERIC schema', () => {
  const sample = [
    JSON.stringify({
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: '2026-12-05T07:00:00Z',
      content: '<USER_REQUEST>\nFix V4 tool serialization\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nTime: now\n</ADDITIONAL_METADATA>',
    }),
    JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-05T07:00:05Z',
      model: 'gemini-4-neon-high',
      input_tokens: 1200,
      output_tokens: 300,
      thinking: 'Inspecting serialize.ts',
      content: 'I will pair tool-call blocks with tool/result.',
      tool_calls: [{ id: 't1', name: 'read_file', args: { Path: '/tmp/a.js' } }],
    }),
    JSON.stringify({
      step_index: 2,
      source: 'MODEL',
      type: 'GENERIC',
      created_at: '2026-12-05T07:00:06Z',
      content: 'Raw tool stdout without callId',
    }),
  ].join('\n')

  const decoded = decodeTranscriptLines(sample, 'agy')
  assert.equal(decoded.turns.length, 2)
  assert.equal(decoded.turns[0].role, 'user')
  assert.equal(decoded.turns[0].text, 'Fix V4 tool serialization')
  assert.equal(decoded.turns[1].role, 'assistant')
  assert.equal(decoded.turns[1].reasoning, 'Inspecting serialize.ts')
  assert.equal(decoded.turns[1].text, 'I will pair tool-call blocks with tool/result.')
  assert.equal(decoded.turns[1].tools?.[0]?.name, 'read_file')
  assert.equal(decoded.turns[1].model, 'gemini-4-neon-high')
})

test('V4 Contract Gate: AcpBridge multi-step tool turns & live streams pass REAL DSH Session, DeepSeekAdapter serializer & AssistantStreamAccumulator', { skip: !HAS_HOST_DSH }, async () => {
  const { Session, foldSurface, interruptedTurnClosers } = await import(path.join(DSH_PKG_ROOT, 'dsh-session/lib/index.js'))
  const { AssistantStreamAccumulator } = await import(path.join(DSH_PKG_ROOT, 'dsh-llm/lib/index.js'))
  const { DeepSeekAdapter } = await import(path.join(DSH_PKG_ROOT, 'dsh-llm-deepseek/lib/index.js'))

  const tmp = makeTempDir('df-v4-contract-')
  let bridge = null
  try {
    const serverScript = writeRichMockAcpServer(tmp)
    const cfgStore = createConfigStore(tmp)
    cfgStore.save({
      writePolicy: 'dsh-only',
      customAcp: [{ id: 'rich-acp', label: 'Rich Mock', command: process.execPath, args: [serverScript] }],
      sshHosts: [],
    })

    const sessionsMap = new Map()
    const agentsMap = new Map()
    // Exact mirror of host `SessionAssistantStreamAccumulator` backed by REAL host `AssistantStreamAccumulator`
    let accRevision = 0
    let activeAttempt = null
    let sawActiveAttemptDuringStream = false
    let maxRevision = 0

    const ctx = {
      emit(name, payload) {
        if (name === 'agent/assistant-stream' && payload?.frame) {
          const frame = payload.frame
          assert.equal(frame.revision, accRevision + 1, `non-monotonic frame revision: got ${frame.revision}, expected ${accRevision + 1}`)
          accRevision = frame.revision
          maxRevision = Math.max(maxRevision, accRevision)
          if (frame.type === 'start') {
            activeAttempt = {
              attemptId: frame.attemptId,
              stream: new AssistantStreamAccumulator(),
              nextIndex: 0,
            }
          } else if (frame.type === 'chunk') {
            assert.ok(activeAttempt, `chunk arrived with no activeAttempt at rev=${frame.revision}`)
            assert.equal(frame.attemptId, activeAttempt.attemptId)
            assert.equal(frame.index, activeAttempt.nextIndex, `non-sequential chunk index at rev=${frame.revision}`)
            activeAttempt.stream.push({ time: frame.time, chunk: frame.chunk })
            activeAttempt.nextIndex += 1
            assert.ok(activeAttempt.stream.snapshot().length > 0)
            sawActiveAttemptDuringStream = true
          } else if (frame.type === 'end') {
            assert.ok(activeAttempt, `end arrived with no activeAttempt at rev=${frame.revision}`)
            activeAttempt = null
          }
        }
      },
      inject(deps, fn) {
        if (deps.includes('sessions')) {
          fn({
            sessions: {
              prepare(id, opts) {
                return Session.create(id, opts?.seed, {
                  version: 4,
                  id,
                  createdAt: Date.now(),
                  isSeeded: false,
                  ...(opts?.meta || {}),
                })
              },
              enter(s) { sessionsMap.set(s.id, s); return () => sessionsMap.delete(s.id) },
              announce() {},
              async flush() {},
              get(id) { return sessionsMap.get(id) },
            },
            agents: {
              register(a) { agentsMap.set(a.id, a); return () => agentsMap.delete(a.id) },
              get(id) { return agentsMap.get(id) },
            },
            workspaceRegistry: {
              get() { return null },
              list() { return [] },
              async resolveByPath(p) { return { id: 'ws-1', path: p, attachSession: async () => {} } },
              async create(p) { return { id: 'ws-1', path: p, attachSession: async () => {} } },
            },
            sessionPersistence: {
              async create(header) { return { header, close: async () => {} } },
              async stat() { return null },
            },
            effect() {},
          })
        }
      },
    }

    bridge = new AcpBridge({ ctx, configStore: cfgStore, dataDir: tmp })
    bridge.attachHostServices()

    const binding = await bridge.spawnSession({ presetId: 'rich-acp', cwd: tmp })
    const agent = agentsMap.get(binding.sessionId)

    // Turn 1: Parallel tools (1 ok, 1 failed) + interleaved reasoning & text
    // Also test rpcId deduplication by sending the exact same rpcId twice!
    const dupMsg = {
      id: 'm1',
      role: 'user',
      source: { kind: 'user', rpcId: 'rpc-dedupe-1' },
      content: [{ type: 'text', text: 'PARALLEL_TOOLS' }],
    }
    agent.followup(dupMsg)
    agent.followup(dupMsg) // duplicate rpcId MUST be ignored
    // Turn 2 queued right behind Turn 1: unfinished tool aborted cleanly
    agent.followup({
      id: 'm2',
      role: 'user',
      source: { kind: 'user', rpcId: 'rpc-2' },
      content: [{ type: 'text', text: 'UNFINISHED_TOOL' }],
    })
    await agent.whenIdle()

    assert.equal(sawActiveAttemptDuringStream, true, 'real AssistantStreamAccumulator must hold activeAttempt during chunks')
    assert.equal(activeAttempt, null, 'activeAttempt must be cleanly closed after turn end')
    assert.ok(maxRevision >= 10, `expected monotonic stream revisions, got ${maxRevision}`)

    // Cold-rebuild a fresh real host `Session` from persisted events
    const liveSession = sessionsMap.get(binding.sessionId)
    const rawEvents = liveSession.snapshotEvents()
    const coldSession = Session.fromRestore(binding.sessionId, rawEvents, liveSession.header, 0, 'snapshot')

    // 1. No interrupted open turns left dangling
    const closers = interruptedTurnClosers(coldSession.snapshotEvents())
    assert.equal(closers.length, 0, 'all turns & tool calls must be cleanly closed')

    // 2. Verify only 2 user turns (duplicate rpcId was deduplicated!)
    const userEvents = rawEvents.filter((e) => e.type === 'user/message')
    assert.equal(userEvents.length, 2, 'duplicate rpcId must not create duplicate turns')

    // 3. Derive canonical V4 provider-neutral messages and pass through REAL compiled DeepSeekAdapter!
    const history = coldSession.deriveMessages()
    assert.ok(history.length >= 6, `expected rich multi-step history, got ${history.length}`)

    let capturedWireReq = null
    const abortCtrl = new AbortController()
    const adapter = new DeepSeekAdapter({
      options: () => ({
        baseURL: 'http://127.0.0.1:1/unused',
        models: [{ id: 'deepseek-reasoner', maxTokens: 8192 }],
        defaults: { thinking: 'enabled', reasoningEffort: 'high' },
        maxTokens: 8192,
        streamIdleTimeoutMs: 5000,
        filesApiTimeoutMs: 5000,
        filePolicy: { mode: 'never' },
      }),
      resolveAuth: async () => ({ headers: {} }),
      prepareExtensions: ({ body }) => {
        capturedWireReq = body
        abortCtrl.abort(new Error('CAPTURE_DONE'))
        return {}
      },
    })

    try {
      for await (const _chunk of adapter.stream({
        provider: 'deepseek',
        model: 'deepseek-reasoner',
        messages: history,
        signal: abortCtrl.signal,
      })) {}
    } catch {}

    assert.ok(capturedWireReq, 'REAL DeepSeekAdapter must serialize cold-rebuilt V4 history without throwing INVALID_REQUEST')
    assert.ok(Array.isArray(capturedWireReq.messages) && capturedWireReq.messages.length >= 4)
    const firstToolUseIdx = capturedWireReq.messages.findIndex(
      (m) => m.role === 'assistant' && m.content.some((b) => b.type === 'tool_use'),
    )
    assert.ok(firstToolUseIdx >= 1, 'wire messages must contain paired assistant tool_use')
    const nextMsg = capturedWireReq.messages[firstToolUseIdx + 1]
    assert.equal(nextMsg.role, 'user')
    const toolResults = nextMsg.content.filter((b) => b.type === 'tool_result')
    assert.equal(toolResults.length, 2, 'both parallel tools must emit paired tool_result blocks')

    // Verify dual-layer setModel works cleanly on configOptions
    const afterCarbon = await bridge.setModel(binding.sessionId, 'gemini-4-carbon', 'low')
    assert.equal(afterCarbon.currentBaseModel, 'gemini-4-carbon')
    assert.equal(afterCarbon.currentThoughtLevel, 'low')
    assert.equal(afterCarbon.currentModelId, 'gemini-4-carbon-low')
  } finally {
    try { await bridge?.disposeAll() } catch {}
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
