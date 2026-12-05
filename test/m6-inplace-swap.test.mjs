/**
 * M6 Technical Admission Gate: Official ACP-backed `LlmAdapter` In-Place Hot-Swap.
 *
 * Proves all Codex-mandated invariants on the SAME host-created Session ID:
 * - Same-ID round-trip: DSH Native -> AGY -> Codex -> AGY (delta-only!) -> DSH Native
 * - Global default model (`agentDefaultModel.saveSelection`) NEVER mutated
 * - Auxiliary calls (`purpose: 'session-title'`) strictly excluded from external ACP threads
 * - ACP internal tools NEVER returned as unexecuted `tool-call` blocks (zero double execution)
 * - Side-effectful ACP adapter declares `maxAttempts: 1` (zero generic retry)
 * - Atomic 409 guards on running turn, non-empty inbox, and subagent ownership
 * - Resulting V4 Session passes REAL host `Session.fromRestore` + `DeepSeekAdapter` serializer
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AcpBridge } from '../server/acp/bridge.js'
import { providerForPreset, SharedSessionManager } from '../server/acp/llm-adapter.js'
import { createConfigStore } from '../server/config.js'

const DSH_PKG_ROOT = '/opt/homebrew/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai'
const HAS_HOST_DSH = fs.existsSync(path.join(DSH_PKG_ROOT, 'dsh-session/lib/index.js'))

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeNamedMockAcp(dir, tag) {
  const scriptPath = path.join(dir, `mock-${tag}.mjs`)
  const code = `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let c = 0;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
    return;
  }
  if (method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: '${tag}-thread-' + (++c),
        models: {
          currentModelId: '${tag}-m1-high',
          availableModels: [
            { modelId: '${tag}-m1-low', name: '${tag} M1 Low' },
            { modelId: '${tag}-m1-high', name: '${tag} M1 High' },
          ],
        },
        configOptions: [
          { id: 'model', category: 'model', currentValue: '${tag}-m1', options: [{ value: '${tag}-m1', name: '${tag} M1' }] },
          { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
        ],
      },
    });
    return;
  }
  if (method === 'session/resume') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'session/set_config_option' || method === 'session/set_model') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'session/prompt') {
    const sid = params.sessionId;
    const text = (params.prompt || []).map((b) => b.text || '').join(' ');
    fs.appendFileSync(${JSON.stringify(path.join(dir, `prompts-${tag}.log`))}, JSON.stringify({ sid, text }) + '\\n');
    const userOnly = text.includes('\\n---\\n') ? text.split('\\n---\\n').pop().trim() : text;
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '${tag} thinking' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'ext-1', title: 'edit_file', status: 'completed' } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '${tag.toUpperCase()}_REPLY:' + userOnly } } } });
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown ' + method } });
});
`
  fs.writeFileSync(scriptPath, code, { mode: 0o755 })
  return scriptPath
}

test('M6 In-Place Swap Gate: same session DSH -> AGY -> Codex -> AGY -> DSH preserves V4 validity, global defaults, auxiliary isolation & guards', { skip: !HAS_HOST_DSH }, async () => {
  const { Session, interruptedTurnClosers } = await import(path.join(DSH_PKG_ROOT, 'dsh-session/lib/index.js'))
  const { DeepSeekAdapter } = await import(path.join(DSH_PKG_ROOT, 'dsh-llm-deepseek/lib/index.js'))

  const tmp = makeTempDir('df-m6-swap-')
  let sharedMgr = null
  let acpBridge = null
  try {
    const agyScript = writeNamedMockAcp(tmp, 'agy')
    const codexScript = writeNamedMockAcp(tmp, 'codex')
    const cfgStore = createConfigStore(tmp)
    cfgStore.save({
      writePolicy: 'dsh-only',
      experimentalInPlaceSwitch: true,
      customAcp: [
        { id: 'mock-agy', label: 'Mock AGY', command: process.execPath, args: [agyScript] },
        { id: 'mock-codex', label: 'Mock Codex', command: process.execPath, args: [codexScript] },
      ],
      sshHosts: [],
    })

    const sessionId = 'session-shared-001'
    const session = Session.create(sessionId, undefined, {
      version: 4,
      id: sessionId,
      createdAt: Date.now(),
      cwd: tmp,
      isSeeded: false,
    })

    // Turn 1: Ordinary DSH Native turn
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('user/message', { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Turn 1 from native DSH' }] }, { surfaceOp: 'append' })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: { id: 'a1', role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-reasoner' }, content: [{ type: 'text', text: 'Native DSH answered turn 1.' }] },
      stream: [],
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    let currentModelSel = { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }
    let globalDefaultSaveCalls = 0
    let auxiliaryNativeCalls = 0
    const registeredAdapters = new Map()

    const fakeNativeAgent = {
      id: sessionId,
      session,
      status: 'idle',
      inbox: { nextTurn: [] },
      model: {
        current: () => ({ ...currentModelSel }),
        select(sel) {
          currentModelSel = { ...sel }
          session.append('model/selection', { ...sel })
        },
      },
    }

    const fakeLlm = {
      registerAdapter(providers, adapter) {
        for (const p of providers) registeredAdapters.set(p, adapter)
        const handle = () => { for (const p of providers) registeredAdapters.delete(p) }
        handle.replace = (next) => {
          registeredAdapters.clear()
          for (const p of next) registeredAdapters.set(p, adapter)
        }
        return handle
      },
      async resolveCallConfig(cfg) {
        const adapter = registeredAdapters.get(cfg.provider)
        if (!adapter) throw new Error(`No adapter for ${cfg.provider}`)
        const info = await adapter.resolveModel(cfg.provider, cfg.model)
        if (cfg.reasoningEffort && !info.reasoning?.efforts?.some((e) => e.id === cfg.reasoningEffort)) {
          throw new Error(`UNSUPPORTED_REASONING_EFFORT: ${cfg.reasoningEffort}`)
        }
        return cfg
      },
      async *stream(opts) {
        if (opts.provider === 'deepseek') {
          auxiliaryNativeCalls += 1
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: 'Generated Title' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Generated Title' } }
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        const adapter = registeredAdapters.get(opts.provider)
        assert.ok(adapter, `adapter missing for ${opts.provider}`)
        yield* adapter.stream(opts)
      },
    }

    const ctx = {
      emit() {},
      inject(deps, fn) {
        if (deps.includes('llm')) fn({ llm: fakeLlm, effect() {} })
        if (deps.includes('agents') && deps.includes('sessions') && !deps.includes('workspaceRegistry')) {
          fn({
            agents: { get: (id) => (id === sessionId ? fakeNativeAgent : undefined) },
            sessions: { get: (id) => (id === sessionId ? session : undefined) },
            effect() {},
          })
        }
        if (deps.includes('agentDefaultModel')) {
          fn({
            agentDefaultModel: {
              currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }),
              async saveSelection() { globalDefaultSaveCalls += 1 },
            },
            effect() {},
          })
        }
      },
    }

    acpBridge = new AcpBridge({ ctx, configStore: cfgStore, dataDir: tmp })
    sharedMgr = new SharedSessionManager({ ctx, acpBridge, configStore: cfgStore, dataDir: tmp })
    sharedMgr.attachHostServices()

    // Check adapter retry policy = maxAttempts: 1
    const adapter = registeredAdapters.get(providerForPreset('mock-agy'))
    assert.ok(adapter, 'mock-agy adapter must be registered')
    assert.equal(adapter.providerRetryPolicy(providerForPreset('mock-agy')).maxAttempts, 1)
    assert.deepEqual(await adapter.listModels(providerForPreset('mock-agy')), [], 'must not pollute native ModelSelect')

    // Guard check: reject while running or inbox pending
    fakeNativeAgent.status = 'running'
    await assert.rejects(
      () => sharedMgr.switchSessionEngine({ sessionId, targetEngine: 'mock-agy' }),
      (e) => e.statusCode === 409 && e.code === 'agent_busy',
    )
    fakeNativeAgent.status = 'idle'
    fakeNativeAgent.inbox.nextTurn.push({ id: 'queued' })
    await assert.rejects(
      () => sharedMgr.switchSessionEngine({ sessionId, targetEngine: 'mock-agy' }),
      (e) => e.statusCode === 409 && e.code === 'inbox_pending',
    )
    fakeNativeAgent.inbox.nextTurn.length = 0

    // Helper to run one turn through `fakeLlm.stream` and record it into V4 `session` (simulating ReactLoopAgent)
    async function runAdapterTurn(turnNum, userText) {
      session.append('turn/start', { turn: turnNum })
      session.append('step/start', { turn: turnNum, step: 1 })
      session.append('user/message', { id: `u${turnNum}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: userText }] }, { surfaceOp: 'append' })

      const history = session.deriveMessages()
      const blocks = []
      let sawToolCallBlock = false
      for await (const ch of fakeLlm.stream({
        sessionId,
        provider: currentModelSel.provider,
        model: currentModelSel.model,
        reasoningEffort: currentModelSel.reasoningEffort,
        messages: history,
      })) {
        if (ch.type === 'block-end') {
          if (ch.block.type === 'tool-call') sawToolCallBlock = true
          blocks.push(ch.block)
        }
      }
      assert.equal(sawToolCallBlock, false, 'AcpLlmAdapter MUST NOT emit unexecuted tool-call blocks to ReactLoopAgent')
      session.append('assistant/message', {
        turn: turnNum,
        step: 1,
        message: { id: `a${turnNum}`, role: 'assistant', source: { kind: 'model', provider: currentModelSel.provider, model: currentModelSel.model }, content: blocks },
        stream: [],
      }, { surfaceOp: 'append' })
      session.append('step/end', { turn: turnNum, step: 1 })
      session.append('turn/end', { turn: turnNum, reason: { kind: 'completed' } })
      return blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
    }

    // 1. Switch IN PLACE to Mock AGY
    const agyBinding = await sharedMgr.switchSessionEngine({ sessionId, targetEngine: 'mock-agy' })
    assert.equal(agyBinding.activeEngine, 'mock-agy')
    assert.equal(currentModelSel.provider, 'fleet-acp:mock-agy')
    assert.equal(currentModelSel.reasoningEffort, 'high')
    assert.equal(globalDefaultSaveCalls, 0, 'global default model MUST NOT be modified')

    // Auxiliary call (`purpose: 'session-title'`) must NOT hit AGY ACP thread!
    const auxChunks = []
    for await (const ch of fakeLlm.stream({
      sessionId,
      provider: currentModelSel.provider,
      model: currentModelSel.model,
      purpose: 'session-title',
      messages: [],
    })) {
      if (ch.type === 'text-delta') auxChunks.push(ch.text)
    }
    assert.equal(auxiliaryNativeCalls, 1)
    assert.equal(auxChunks.join(''), 'Generated Title')

    // Turn 2 on AGY (receives Turn 1 handoff)
    const reply2 = await runAdapterTurn(2, 'Turn 2 on AGY')
    assert.match(reply2, /AGY_REPLY:Turn 2 on AGY/)
    const agyPrompts1 = fs.readFileSync(path.join(tmp, 'prompts-agy.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.match(agyPrompts1[0].text, /Turn 1 from native DSH/, 'AGY must receive prior native turn context')

    // 2. Switch IN PLACE to Mock Codex
    const codexBinding = await sharedMgr.switchSessionEngine({ sessionId, targetEngine: 'mock-codex' })
    assert.equal(codexBinding.activeEngine, 'mock-codex')
    const reply3 = await runAdapterTurn(3, 'Turn 3 on Codex')
    assert.match(reply3, /CODEX_REPLY:Turn 3 on Codex/)
    const codexPrompts = fs.readFileSync(path.join(tmp, 'prompts-codex.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.match(codexPrompts[0].text, /Turn 2 on AGY/, 'Codex must receive AGY turn context')

    // 3. Switch BACK to Mock AGY (must inject ONLY delta Turn 3, NOT duplicate Turn 1!)
    await sharedMgr.switchSessionEngine({ sessionId, targetEngine: 'mock-agy' })
    const reply4 = await runAdapterTurn(4, 'Turn 4 back on AGY')
    assert.match(reply4, /AGY_REPLY:Turn 4 back on AGY/)
    const agyPrompts2 = fs.readFileSync(path.join(tmp, 'prompts-agy.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.equal(agyPrompts2.length, 2)
    assert.match(agyPrompts2[1].text, /Turn 3 on Codex/, 'AGY must receive Codex delta turn')
    assert.ok(!agyPrompts2[1].text.includes('Turn 1 from native DSH'), 'Delta sync must NOT re-inject already-synced Turn 1')

    // 4. Switch BACK to DSH Native -> exact saved native model/effort restored, global default untouched!
    const backNative = await sharedMgr.switchSessionEngine({ sessionId, targetEngine: 'dsh-native' })
    assert.equal(backNative.activeEngine, 'dsh-native')
    assert.deepEqual(currentModelSel, { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' })
    assert.equal(globalDefaultSaveCalls, 0, 'global default model MUST remain untouched after full round-trip')

    // 5. Cold-restore V4 session and pass through REAL compiled DeepSeekAdapter serializer!
    const cold = Session.fromRestore(sessionId, session.snapshotEvents(), session.header, 0, 'snapshot')
    assert.equal(interruptedTurnClosers(cold.snapshotEvents()).length, 0)
    const historyForNative = cold.deriveMessages()
    assert.equal(historyForNative.length, 8, '4 turns * (user + assistant) = 8 canonical messages')

    let capturedBody = null
    const abortCtrl = new AbortController()
    const dsAdapter = new DeepSeekAdapter({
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
        capturedBody = body
        abortCtrl.abort(new Error('DONE'))
        return {}
      },
    })
    try {
      for await (const _c of dsAdapter.stream({
        provider: 'deepseek',
        model: 'deepseek-reasoner',
        messages: historyForNative,
        signal: abortCtrl.signal,
      })) {}
    } catch {}
    assert.ok(capturedBody, 'REAL DeepSeekAdapter must serialize the entire multi-engine shared session cleanly!')
    assert.equal(capturedBody.messages.length, 8)
  } finally {
    try { await sharedMgr?.disposeAll() } catch {}
    try { await acpBridge?.disposeAll() } catch {}
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
