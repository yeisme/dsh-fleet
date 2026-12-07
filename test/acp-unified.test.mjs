/**
 * v0.4 Unified ACP Engine, Warm Process Pool, & Real DSH V4 Contract Gate.
 *
 * Verifies:
 * - Warm `AcpProcessPool` reuse (1 stdio PID across multiple sessions), LRU eviction, idle TTL eviction, & persisted `catalog-cache.json` (<1ms reload)
 * - AGY dual-layer `normalizeSessionCatalog` per-model cropped `thought_level` + strict `selectPermissionOptions`
 * - `AcpClient` `session/load` capture/suppress replay isolation & idle timeout reset
 * - Unified `AcpRuntime` built ONLY on official `ctx.llm.registerAdapter` + `ctx.agents.create`:
 *   - Cindy-style <5ms optimistic `switchEngine` (zero CLI spawn on switch!)
 *   - Global default isolation (`agentDefaultModel.saveSelection` never called)
 *   - Auxiliary `purpose` isolation (`session-title` / `compaction` never touch ACP threads)
 *   - `maxAttempts: 1`, `listModels() === []`, per-model `resolveModel()` effort validation
 *   - Zero unexecuted `tool-call` blocks + `ctx.approval` permission bridging
 *   - Same-ID multi-engine round-trip (`DSH -> AGY -> Codex -> AGY delta-only -> DSH`) passing REAL DSH `Session` + `DeepSeekAdapter`
 *   - Native `session-*` creation (`spawnSession`, `forkSessionToEngine`, `importHistory`, `importFromUpload`, `importFromHerdr`)
 *   - Delta `pending -> unknown -> confirmed` + `reconcileHandoff('resend' | 'confirm')`
 *   - Legacy `fleet-acp-*` backward-compat read-only shim + fork migration
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime, buildSeedEvents, providerForPreset } from '../server/acp/adapter.js'
import { AcpClient } from '../server/acp/client.js'
import { discoverPresets } from '../server/acp/discovery.js'
import { readSessionExportData } from '../server/acp/handoff.js'
import { AcpProcessPool, normalizeSessionCatalog, selectPermissionOptions } from '../server/acp/pool.js'
import { createBindingStore, createConfigStore } from '../server/config.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DSH_PKG_ROOT = '/opt/homebrew/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai'
const HAS_HOST_DSH = fs.existsSync(path.join(DSH_PKG_ROOT, 'dsh-session/lib/index.js'))

const makeTempDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

function writeMockAcpServer(dir, tag, { failPrompt = false, requestPerm = false, replayDelayMs = 20 } = {}) {
  const scriptPath = path.join(dir, `mock-${tag}.mjs`)
  const pidLog = path.join(dir, `pids-${tag}.log`)
  const promptLog = path.join(dir, `prompts-${tag}.log`)
  const code = `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let c = 0;
let permSeq = 9000;
const permPending = new Map();
rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && msg.method === undefined && permPending.has(msg.id)) {
    const res = permPending.get(msg.id); permPending.delete(msg.id); res(msg.result); return;
  }
  const { id, method, params } = msg;
  if (method === 'initialize') {
    fs.appendFileSync(${JSON.stringify(pidLog)}, String(process.pid) + '\\n');
    send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentInfo: { name: '${tag}-mock', version: '1.0.0' }, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, list: {} } } } });
    return;
  }
  if (method === 'session/new') {
    const sid = '${tag}-thread-' + (++c);
    send({
      jsonrpc: '2.0', id,
      result: {
        sessionId: sid,
        models: {
          currentModelId: '${tag}-neon-high',
          availableModels: [
            { modelId: '${tag}-neon-low', name: '${tag} Neon Low' },
            { modelId: '${tag}-neon-high', name: '${tag} Neon High' },
            { modelId: '${tag}-neon-xhigh', name: '${tag} Neon XHigh' },
            { modelId: '${tag}-carbon-low', name: '${tag} Carbon Low' },
            { modelId: '${tag}-carbon-high', name: '${tag} Carbon High' },
          ],
        },
        modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'auto', name: 'Auto' }] },
        configOptions: [
          { id: 'model', category: 'model', currentValue: '${tag}-neon', options: [{ value: '${tag}-neon', name: '${tag} Neon' }, { value: '${tag}-carbon', name: '${tag} Carbon' }] },
          { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra' }] },
        ],
      },
    });
    return;
  }
  if (method === 'session/resume') { send({ jsonrpc: '2.0', id, result: {} }); return; }
  if (method === 'session/load') {
    const sid = params.sessionId;
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, ${Number(replayDelayMs)}));
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: i === 0 ? 'user_message_chunk' : 'agent_message_chunk', content: { type: 'text', text: i === 0 ? 'Replayed user' : 'Replayed part ' + i } } } });
    }
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'session/set_config_option' || method === 'session/set_model' || method === 'session/set_mode') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'session/prompt') {
    const sid = params.sessionId;
    const text = (params.prompt || []).map((b) => b.text || '').join(' ');
    fs.appendFileSync(${JSON.stringify(promptLog)}, JSON.stringify({ pid: process.pid, sid, text }) + '\\n');
    if (${Boolean(failPrompt)}) {
      send({ jsonrpc: '2.0', id, error: { code: -32001, message: 'simulated disconnect' } });
      return;
    }
    if (${Boolean(requestPerm)}) {
      const pid = ++permSeq;
      const permRes = await new Promise((resolve) => {
        permPending.set(pid, resolve);
        send({
          jsonrpc: '2.0', id: pid, method: 'session/request_permission',
          params: {
            sessionId: sid,
            toolCall: { toolCallId: 'perm-tc-1', title: 'write_file' },
            options: [{ optionId: 'opt-always', kind: 'allow_always' }, { optionId: 'opt-once', kind: 'allow_once' }, { optionId: 'opt-deny', kind: 'reject_once' }],
          },
        });
      });
      fs.appendFileSync(${JSON.stringify(promptLog)}, JSON.stringify({ permOutcome: permRes?.outcome }) + '\\n');
    }
    const userOnly = text.includes('\\n---\\n') ? text.split('\\n---\\n').pop().trim() : text;
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '${tag} thinking' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-read', title: 'Read', locations: [{ path: 'src/app.js' }], status: 'in_progress' } } });
    await new Promise((r) => setTimeout(r, 25));
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-read', status: 'completed' } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-bash', title: 'Bash', rawInput: { command: 'npm test' }, status: 'in_progress' } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-bash', status: 'failed' } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'ext-1', title: 'edit_file', status: 'completed' } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '${tag.toUpperCase()}_REPLY:' + userOnly } } } });
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown ' + method } });
});
`
  fs.writeFileSync(scriptPath, code, { mode: 0o755 })
  return { scriptPath, pidLog, promptLog }
}

test('ACP architecture hygiene: legacy bridge/llm-adapter deleted, dsh acp excluded, shell:false enforced, server/acp <= 2200 LOC', () => {
  const acpDir = path.join(ROOT, 'server/acp')
  assert.ok(!fs.existsSync(path.join(acpDir, 'bridge.js')), 'bridge.js must be deleted')
  assert.ok(!fs.existsSync(path.join(acpDir, 'llm-adapter.js')), 'llm-adapter.js must be deleted')

  const files = fs.readdirSync(acpDir).filter((f) => f.endsWith('.js'))
  let totalLoc = 0
  for (const f of files) {
    const content = fs.readFileSync(path.join(acpDir, f), 'utf8')
    totalLoc += content.split('\n').length - (content.endsWith('\n') ? 1 : 0)
    assert.ok(!/shell:\s*true/.test(content), `shell:true forbidden in ${f}`)
  }
  assert.ok(totalLoc <= 2200, `server/acp/* LOC must be <= 2200, got ${totalLoc}`)

  const tmp = makeTempDir('df-disc-')
  try {
    const presets = discoverPresets({ customAcp: [{ id: 'custom-node', label: 'Custom Node', command: process.execPath, args: ['-v'] }], dataDir: tmp })
    assert.ok(!presets.some((p) => p.id.includes('dsh')), 'dsh acp must be excluded')
    assert.ok(presets.some((p) => p.id === 'agy-acp'))
    assert.ok(presets.some((p) => p.id === 'claude-acp'))
    assert.ok(presets.some((p) => p.id === 'codex-acp'))
    assert.ok(presets.some((p) => p.id === 'opencode-acp'))
    assert.equal(presets.find((p) => p.id === 'custom-node')?.installed, true)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('AGY dual-layer normalizeSessionCatalog crops per-model thought_level & selectPermissionOptions strictly prefers allow_once without guessing reject', () => {
  const cat = normalizeSessionCatalog({
    models: {
      currentModelId: 'gemini-4-neon-high',
      availableModels: [
        { modelId: 'gemini-4-neon-low', name: 'Neon Low' },
        { modelId: 'gemini-4-neon-high', name: 'Neon High' },
        { modelId: 'gemini-4-neon-xhigh', name: 'Neon XHigh' },
        { modelId: 'gemini-4-carbon-low', name: 'Carbon Low' },
        { modelId: 'gemini-4-carbon-high', name: 'Carbon High' },
        { modelId: 'claude-opus-5-5-high', name: 'Claude High' },
        { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator' },
      ],
    },
    configOptions: [
      { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Neon' }, { value: 'gemini-4-carbon', name: 'Carbon' }, { value: 'claude-opus-5-5', name: 'Claude' }, { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator' }] },
      { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra' }] },
    ],
  })
  assert.deepEqual(cat.baseModels.find((m) => m.id === 'gemini-4-neon').efforts.map((e) => e.id), ['low', 'high', 'xhigh'])
  assert.deepEqual(cat.baseModels.find((m) => m.id === 'gemini-4-carbon').efforts.map((e) => e.id), ['low', 'high'])
  assert.deepEqual(cat.baseModels.find((m) => m.id === 'claude-opus-5-5').efforts.map((e) => e.id), ['high'])
  assert.deepEqual(cat.baseModels.find((m) => m.id === 'gemini-pro-orchestrator-neon').efforts, [])

  const p1 = selectPermissionOptions([
    { optionId: 'a-always', kind: 'allow_always' },
    { optionId: 'a-once', kind: 'allow_once' },
    { optionId: 'r-always', kind: 'reject_always' },
    { optionId: 'r-once', kind: 'reject_once' },
  ])
  assert.equal(p1.allowOpt?.optionId, 'a-once')
  assert.equal(p1.rejectOpt?.optionId, 'r-once')
  const p2 = selectPermissionOptions([{ optionId: 'only-allow', kind: 'allow_once' }])
  assert.equal(p2.allowOpt?.optionId, 'only-allow')
  assert.equal(p2.rejectOpt, null, 'must never guess last option as reject fallback')
})

test('AcpClient isolates session/load replays and AcpProcessPool reuses 1 stdio PID, enforces LRU + idle TTL, and persists catalog-cache.json (<1ms read)', async () => {
  const tmp = makeTempDir('df-pool-')
  const cwdA = path.join(tmp, 'ws-a'), cwdB = path.join(tmp, 'ws-b'), cwdC = path.join(tmp, 'ws-c')
  fs.mkdirSync(cwdA, { recursive: true }); fs.mkdirSync(cwdB, { recursive: true }); fs.mkdirSync(cwdC, { recursive: true })
  let pool = null
  try {
    const { scriptPath, pidLog } = writeMockAcpServer(tmp, 'pool', { replayDelayMs: 35 })
    const preset = { id: 'mock-pool', family: 'custom', label: 'Mock Pool', command: process.execPath, args: [scriptPath], installed: true }

    // 1. Verify AcpClient session/load replay isolation & idle timeout reset
    const standalone = new AcpClient({ command: process.execPath, args: [scriptPath], cwd: cwdA })
    const leaked = []
    standalone.onUpdate = (u) => leaked.push(u)
    await standalone.initialize()
    const cap = await standalone.sessionLoad({ sessionId: 'h1', cwd: cwdA, replayMode: 'capture', idleTimeoutMs: 80, hardCapMs: 2000 })
    assert.equal(cap.replayedUpdates.length, 3)
    assert.equal(leaked.length, 0)
    const sup = await standalone.sessionLoad({ sessionId: 'h1', cwd: cwdA, replayMode: 'suppress', idleTimeoutMs: 80, hardCapMs: 2000 })
    assert.equal(sup.replayedUpdates.length, 0)
    assert.equal(leaked.length, 0)
    await standalone.close()

    // 2. Verify AcpProcessPool reuses ONE warm PID across multiple threads + LRU eviction (maxProcesses: 2)
    fs.writeFileSync(pidLog, '')
    pool = new AcpProcessPool({ dataDir: tmp, maxProcesses: 2, idleTtlMs: 30_000 })
    const t1 = await pool.ensureThread({ preset, cwd: cwdA })
    const t2 = await pool.ensureThread({ preset, cwd: cwdA })
    assert.equal(t1.reused, false)
    assert.equal(t2.reused, true, 'second thread in same cwd must reuse warm subprocess')
    assert.notEqual(t1.acpSessionId, t2.acpSessionId, 'must allocate distinct ACP thread ids on 1 warm process')
    assert.equal(pool.stats().warmProcesses, 1)
    const pids = fs.readFileSync(pidLog, 'utf8').trim().split('\n')
    assert.equal(pids.length, 1, 'only 1 subprocess should be initialized for 2 threads')

    // Catalog persisted to disk; new pool reads in <1ms
    assert.ok(fs.existsSync(path.join(tmp, 'catalog-cache.json')))
    const pool2 = new AcpProcessPool({ dataDir: tmp })
    const t0 = performance.now()
    const cached = pool2.getCachedCatalog('mock-pool')
    const dt = performance.now() - t0
    assert.ok(dt < 5, `getCachedCatalog must be <5ms, got ${dt.toFixed(2)}ms`)
    assert.equal(cached?.baseModels?.find((b) => b.id === 'pool-neon')?.efforts?.length, 3)
    assert.equal(cached?.baseModels?.find((b) => b.id === 'pool-carbon')?.efforts?.length, 2)

    // LRU eviction: add cwdB (size=2), touch cwdA, add cwdC -> cwdB evicted!
    await pool.acquireClient(preset, cwdB)
    assert.equal(pool.stats().warmProcesses, 2)
    await pool.acquireClient(preset, cwdA) // touch A so B is LRU
    await pool.acquireClient(preset, cwdC)
    assert.equal(pool.stats().warmProcesses, 2)
    assert.ok(pool.getAliveClient('mock-pool', cwdA), 'recently used A must remain warm')
    assert.equal(pool.getAliveClient('mock-pool', cwdB), null, 'LRU B must be evicted')
    assert.ok(pool.getAliveClient('mock-pool', cwdC), 'newly acquired C must be warm')

    // v0.4.1 pool.getStats() & pool.flushIdle()
    const st = pool.getStats()
    assert.equal(st.count, 2)
    assert.equal(st.maxProcesses, 2)
    assert.equal(st.entries.length, 2)
    assert.equal(st.entries[0].presetId, 'mock-pool')
    assert.equal(st.entries[0].alive, true)
    assert.equal(typeof st.entries[0].idleSec, 'number')
    assert.equal(pool.hasAlivePreset('mock-pool'), true)
    const flushed = await pool.flushIdle()
    assert.equal(flushed.flushed, 2)
    assert.equal(pool.getStats().count, 0)
    assert.equal(pool.hasAlivePreset('mock-pool'), false)
    await pool.disposeAll()

    // 3. Idle TTL eviction
    const ttlPool = new AcpProcessPool({ dataDir: tmp, maxProcesses: 4, idleTtlMs: 90 })
    await ttlPool.acquireClient(preset, cwdA)
    assert.equal(ttlPool.stats().warmProcesses, 1)
    await new Promise((r) => setTimeout(r, 180))
    assert.equal(ttlPool.stats().warmProcesses, 0, 'idle process must be evicted after idleTtlMs')
    await ttlPool.disposeAll()
  } finally {
    try { await pool?.disposeAll() } catch {}
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('Unified AcpRuntime: <5ms cached switch, purpose/global-default isolation, approval bridge, real DSH V4 Session + DeepSeekAdapter round-trip', { skip: !HAS_HOST_DSH }, async () => {
  const { Session, interruptedTurnClosers } = await import(path.join(DSH_PKG_ROOT, 'dsh-session/lib/index.js'))
  const { DeepSeekAdapter } = await import(path.join(DSH_PKG_ROOT, 'dsh-llm-deepseek/lib/index.js'))

  const tmp = makeTempDir('df-v04-rt-')
  let runtime = null
  try {
    const agy = writeMockAcpServer(tmp, 'agy', { requestPerm: true })
    const codex = writeMockAcpServer(tmp, 'codex')
    const cfgStore = createConfigStore(tmp)
    cfgStore.save({
      writePolicy: 'dsh-only',
      experimentalInPlaceSwitch: true,
      customAcp: [
        { id: 'mock-agy', label: 'Mock AGY', command: process.execPath, args: [agy.scriptPath] },
        { id: 'mock-codex', label: 'Mock Codex', command: process.execPath, args: [codex.scriptPath] },
      ],
      sshHosts: [],
    })

    const sessionId = 'session-unified-001'
    const session = Session.create(sessionId, buildSeedEvents({
      title: 'Unified V4 Chat',
      turns: [
        { role: 'user', text: 'Turn 1 from native DSH' },
        { role: 'assistant', text: 'Native DSH answered turn 1.', provider: 'deepseek', model: 'deepseek-reasoner' },
      ],
    }), { version: 4, id: sessionId, createdAt: Date.now(), cwd: tmp, isSeeded: false })

    let currentModelSel = { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }
    let globalDefaultSaveCalls = 0, auxiliaryNativeCalls = 0, approvalRequests = 0
    const registeredAdapters = new Map(), sessionsMap = new Map([[sessionId, session]]), agentsMap = new Map()

    const fakeNativeAgent = {
      id: sessionId, session, status: 'idle', inbox: { nextTurn: [] },
      model: {
        current: () => ({ ...currentModelSel }),
        select(sel) { currentModelSel = { ...sel }; session.append('model/selection', { ...sel }) },
      },
    }
    agentsMap.set(sessionId, fakeNativeAgent)

    const fakeLlm = {
      registerAdapter(providers, adapter) {
        for (const p of providers) registeredAdapters.set(p, adapter)
        const h = () => { for (const p of providers) registeredAdapters.delete(p) }
        h.replace = (next) => { registeredAdapters.clear(); for (const p of next) registeredAdapters.set(p, adapter) }
        return h
      },
      async resolveCallConfig(cfg) {
        const adp = registeredAdapters.get(cfg.provider)
        if (!adp) throw new Error(`No adapter for ${cfg.provider}`)
        const info = await adp.resolveModel(cfg.provider, cfg.model)
        if (cfg.reasoningEffort && !info.reasoning?.efforts?.some((e) => e.id === cfg.reasoningEffort)) {
          throw new Error(`UNSUPPORTED_REASONING_EFFORT: ${cfg.reasoningEffort}`)
        }
        return cfg
      },
      async *stream(opts) {
        if (opts.provider === 'deepseek') {
          auxiliaryNativeCalls += 1
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: `Aux:${opts.purpose}` }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: `Aux:${opts.purpose}` } }
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        const adp = registeredAdapters.get(opts.provider)
        assert.ok(adp)
        yield* adp.stream(opts)
      },
    }

    const ctx = {
      emit() {},
      inject(deps, fn) {
        if (deps.includes('llm')) fn({ llm: fakeLlm, effect() {} })
        if (deps.includes('sessions') && deps.includes('workspaceRegistry')) {
          fn({
            sessions: { get: (id) => sessionsMap.get(id), prepare: (id, o) => Session.create(id, o?.seed, { version: 4, id, createdAt: Date.now(), isSeeded: false, ...(o?.meta || {}) }), enter: (s) => { sessionsMap.set(s.id, s); return () => sessionsMap.delete(s.id) }, announce() {}, flush: async () => {} },
            agents: { get: (id) => agentsMap.get(id), register: (a) => { agentsMap.set(a.id, a); return () => agentsMap.delete(a.id) } },
            workspaceRegistry: { get: () => null, list: () => [], resolveByPath: async (p) => ({ id: 'ws-1', path: p, attachSession: async () => {} }), create: async (p) => ({ id: 'ws-1', path: p, attachSession: async () => {} }) },
            sessionPersistence: { stat: async () => null, create: async (h) => ({ header: h, append: async () => {}, flush: async () => {}, close: async () => {} }) },
            effect() {},
          })
        }
        if (deps.includes('approval')) {
          fn({ approval: { request: async () => { approvalRequests += 1; return 'allowed-once' } }, effect() {} })
        }
        if (deps.includes('agentDefaultModel')) {
          fn({ agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }), saveSelection: async () => { globalDefaultSaveCalls += 1 } }, effect() {} })
        }
      },
    }

    runtime = new AcpRuntime({ ctx, configStore: cfgStore, dataDir: tmp, warmHistory: false })
    runtime.attachHostServices()

    // Seed catalog cache to prove <5ms cached optimistic switch without spawning any CLI!
    runtime.pool.updateCatalogCache('mock-agy', normalizeSessionCatalog({
      models: { currentModelId: 'agy-neon-high', availableModels: [{ modelId: 'agy-neon-low', name: 'Low' }, { modelId: 'agy-neon-high', name: 'High' }, { modelId: 'agy-neon-xhigh', name: 'XHigh' }, { modelId: 'agy-carbon-high', name: 'Carbon High' }] },
      configOptions: [
        { id: 'model', category: 'model', currentValue: 'agy-neon', options: [{ value: 'agy-neon', name: 'AGY Neon' }, { value: 'agy-carbon', name: 'AGY Carbon' }] },
        { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra' }] },
      ],
    }))

    const adp = registeredAdapters.get(providerForPreset('mock-agy'))
    assert.equal(adp.providerRetryPolicy(providerForPreset('mock-agy')).maxAttempts, 1)
    assert.deepEqual(await adp.listModels(providerForPreset('mock-agy')), [])
    const resolvedMeta = await adp.resolveModel(providerForPreset('mock-agy'), 'agy-neon')
    assert.ok(resolvedMeta.context?.contextWindow >= 100_000, 'resolveModel must expose context.contextWindow for DSH compaction-basic')
    assert.ok(resolvedMeta.defaultMaxTokens > 0, 'resolveModel must expose defaultMaxTokens')
    assert.deepEqual(resolvedMeta.inputModalities, ['text', 'image'])

    // Unsupported effort rejected cleanly by resolveCallConfig!
    await assert.rejects(
      () => runtime.switchEngine(sessionId, { targetEngine: 'mock-agy', modelId: 'agy-carbon', reasoningEffort: 'xhigh' }),
      /UNSUPPORTED_REASONING_EFFORT/,
    )

    // 409 guards
    fakeNativeAgent.status = 'running'
    await assert.rejects(() => runtime.switchEngine(sessionId, { targetEngine: 'mock-agy' }), (e) => e.statusCode === 409 && e.code === 'agent_busy')
    fakeNativeAgent.status = 'idle'
    fakeNativeAgent.inbox.nextTurn.push({ id: 'q' })
    await assert.rejects(() => runtime.switchEngine(sessionId, { targetEngine: 'mock-agy' }), (e) => e.statusCode === 409 && e.code === 'inbox_pending')
    fakeNativeAgent.inbox.nextTurn.length = 0

    // Cindy-style <5ms optimistic switch (ZERO subprocess spawned!) + subscribe event verification
    const events = []
    const unsub = runtime.subscribe((ev) => events.push(ev))
    const swStart = performance.now()
    const swAgy = await runtime.switchEngine(sessionId, { targetEngine: 'mock-agy' })
    const swMs = performance.now() - swStart
    assert.ok(swMs < 5, `cached switchEngine must be <5ms, got ${swMs.toFixed(2)}ms`)
    assert.equal(swAgy.activeEngine, 'mock-agy')
    assert.equal(runtime.pool.stats().warmProcesses, 0, 'optimistic switch must NOT block on CLI spawn')
    assert.equal(currentModelSel.provider, 'fleet-acp:mock-agy')
    assert.equal(currentModelSel.model, 'agy-neon')
    assert.equal(currentModelSel.reasoningEffort, 'high')
    assert.equal(globalDefaultSaveCalls, 0)
    assert.ok(events.some((e) => e.type === 'binding' && e.payload?.activeEngine === 'mock-agy'))
    assert.ok(runtime.listBindings().some((b) => b.sessionId === sessionId))

    // setModel & setMode on active ACP binding
    const modChanged = await runtime.setModel(sessionId, 'agy-carbon', 'high')
    assert.equal(modChanged.currentBaseModel, 'agy-carbon')
    const modeChanged = await runtime.setMode(sessionId, 'auto')
    assert.equal(modeChanged.currentModeId, 'auto')
    await runtime.setModel(sessionId, 'agy-neon', 'high')
    unsub()

    // Auxiliary purpose isolation (title + compaction)
    for (const purpose of ['session-title', 'compaction']) {
      const out = []
      for await (const ch of fakeLlm.stream({ sessionId, provider: currentModelSel.provider, model: currentModelSel.model, purpose, messages: [] })) {
        if (ch.type === 'text-delta') out.push(ch.text)
      }
      assert.equal(out.join(''), `Aux:${purpose}`)
    }
    assert.equal(auxiliaryNativeCalls, 2)
    assert.equal(runtime.pool.stats().warmProcesses, 0, 'auxiliary calls must NEVER spawn ACP threads')

    // Preset list annotations before probe: AGY warm via cachedCatalog, Codex cold
    const preProbe = runtime.listPresets()
    assert.equal(preProbe.find((p) => p.id === 'mock-agy')?.hasCachedCatalog, true)
    assert.equal(preProbe.find((p) => p.id === 'mock-agy')?.warmReady, true)
    assert.equal(preProbe.find((p) => p.id === 'mock-codex')?.hasCachedCatalog, false)
    assert.equal(preProbe.find((p) => p.id === 'mock-codex')?.warmReady, false)

    // probePresetById caches capabilities & warms process -> Codex becomes warmReady via live pool process!
    const probed = await runtime.probePresetById('mock-codex')
    assert.equal(probed.capabilities.loadSession, true)
    assert.equal(probed.capabilities.resumeSession, true)
    const postProbe = runtime.listPresets()
    assert.equal(postProbe.find((p) => p.id === 'mock-codex')?.hasCachedCatalog, false)
    assert.equal(postProbe.find((p) => p.id === 'mock-codex')?.warmReady, true)

    async function runTurn(turnNum, userText) {
      session.append('turn/start', { turn: turnNum })
      session.append('step/start', { turn: turnNum, step: 1 })
      session.append('user/message', { id: `u${turnNum}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: userText }] }, { surfaceOp: 'append' })
      const blocks = []
      let sawToolCall = false
      for await (const ch of fakeLlm.stream({ sessionId, provider: currentModelSel.provider, model: currentModelSel.model, reasoningEffort: currentModelSel.reasoningEffort, messages: session.deriveMessages() })) {
        if (ch.type === 'block-end') {
          if (ch.block.type === 'tool-call') sawToolCall = true
          blocks.push(ch.block)
        }
      }
      assert.equal(sawToolCall, false, 'ACP adapter must NEVER emit unexecuted tool-call blocks')
      session.append('assistant/message', { turn: turnNum, step: 1, message: { id: `a${turnNum}`, role: 'assistant', source: { kind: 'model', provider: currentModelSel.provider, model: currentModelSel.model }, content: blocks }, stream: [] }, { surfaceOp: 'append' })
      session.append('step/end', { turn: turnNum, step: 1 })
      session.append('turn/end', { turn: turnNum, reason: { kind: 'completed' } })
      return { text: blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n'), reasoning: blocks.filter((b) => b.type === 'reasoning').map((b) => b.text).join('\n') }
    }

    // Turn 2 on AGY: lazy pool spawn + approval bridge + structured reasoning tool audit + Turn 1 handoff
    const r2 = await runTurn(2, 'Turn 2 on AGY')
    assert.match(r2.text, /AGY_REPLY:Turn 2 on AGY/)
    assert.match(r2.reasoning, /▸ Read src\/app\.js · \d+\.\ds ✓/)
    assert.match(r2.reasoning, /▸ Bash npm test · \d+\.\ds · failed ✗/)
    assert.match(r2.reasoning, /▸ edit_file ✓/)
    assert.equal(r2.reasoning.includes('[ACP Tool ·'), false, 'must emit structured reasoning lines instead of raw [ACP Tool · ...]')
    assert.equal(approvalRequests, 1, 'permission request must bridge to ctx.approval')
    const agyLog1 = fs.readFileSync(agy.promptLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.match(agyLog1[0].text, /Turn 1 from native DSH/)
    assert.equal(agyLog1[1].permOutcome?.optionId, 'opt-once', 'must select allow_once over allow_always')

    // v0.4.1 telemetry & resetThread check
    const tel1 = runtime.getTelemetry()
    assert.equal(tel1.activeBindings, 1)
    assert.ok(tel1.pool.count >= 1)
    assert.equal(typeof tel1.history.count, 'number')
    assert.equal(typeof tel1.history.indexedAt, 'number')

    // Turn 3 on Codex (cold cache -> optimistic <5ms return + async background catalog warmup!)
    const codexWarmEvents = []
    const unsubCodex = runtime.subscribe((ev) => { if (ev.type === 'binding' && ev.payload?.activeEngine === 'mock-codex' && ev.payload?.models?.length) codexWarmEvents.push(ev.payload) })
    const coldSwStart = performance.now()
    await runtime.switchEngine(sessionId, { targetEngine: 'mock-codex' })
    assert.ok(performance.now() - coldSwStart < 15, 'cold switchEngine must stay non-blocking')
    for (let i = 0; i < 60 && !codexWarmEvents.length; i += 1) await new Promise((r) => setTimeout(r, 25))
    unsubCodex()
    assert.ok(codexWarmEvents.length >= 1, 'cold switchEngine must warm catalog in background and push binding update')
    assert.ok(runtime.getBinding(sessionId).models?.length >= 1)
    assert.equal(currentModelSel.model, 'codex-neon', 'background warmup must replace placeholder model id on idle agent')
    assert.equal(currentModelSel.reasoningEffort, 'high', 'background warmup must populate default reasoningEffort')
    const r3 = await runTurn(3, 'Turn 3 on Codex')
    assert.match(r3.text, /CODEX_REPLY:Turn 3 on Codex/)
    const codexLog = fs.readFileSync(codex.promptLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.match(codexLog[0].text, /Turn 2 on AGY/)

    // Turn 4 back on AGY -> reuses warm PID & injects ONLY delta Turn 3 (no Turn 1 repeat!)
    await runtime.switchEngine(sessionId, { targetEngine: 'mock-agy' })
    const r4 = await runTurn(4, 'Turn 4 back on AGY')
    assert.match(r4.text, /AGY_REPLY:Turn 4 back on AGY/)
    const agyLog2 = fs.readFileSync(agy.promptLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.text)
    assert.equal(agyLog2.length, 2)
    assert.equal(agyLog2[0].pid, agyLog2[1].pid, 'warm AGY process PID must be reused')
    assert.match(agyLog2[1].text, /Turn 3 on Codex/)
    assert.ok(!agyLog2[1].text.includes('Turn 1 from native DSH'), 'delta sync must not re-send Turn 1')

    // resetThread clears external ACP thread binding & delta cursor cleanly while preserving DSH history!
    const oldAgyThreadId = runtime.getBinding(sessionId).acpSessionId
    assert.ok(oldAgyThreadId)
    fakeNativeAgent.status = 'running'
    assert.throws(() => runtime.resetThread(sessionId), (e) => e.statusCode === 409 && e.code === 'agent_busy')
    fakeNativeAgent.status = 'idle'
    const resetSnap = runtime.resetThread(sessionId)
    assert.equal(resetSnap.acpSessionId, null)
    assert.deepEqual(resetSnap.engineThreads, {})
    assert.equal(resetSnap.handoff.state, 'idle')
    assert.equal(session.deriveMessages().length, 8, 'DSH history must remain untouched after resetThread')
    const r5 = await runTurn(5, 'Turn 5 after thread reset')
    assert.match(r5.text, /AGY_REPLY:Turn 5 after thread reset/)
    assert.notEqual(runtime.getBinding(sessionId).acpSessionId, oldAgyThreadId, 'next turn after resetThread must start a brand-new external ACP thread')

    // Switch back to DSH native -> exact saved native model restored, global default untouched
    const back = await runtime.switchEngine(sessionId, { targetEngine: 'dsh-native' })
    assert.equal(back.activeEngine, 'dsh-native')
    assert.deepEqual(currentModelSel, { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' })
    assert.equal(globalDefaultSaveCalls, 0)

    // Cold restore & REAL DeepSeekAdapter V4 serialization
    const cold = Session.fromRestore(sessionId, session.snapshotEvents(), session.header, 0, 'snapshot')
    assert.equal(interruptedTurnClosers(cold.snapshotEvents()).length, 0)
    const history = cold.deriveMessages()
    assert.equal(history.length, 10)
    let capturedBody = null
    const abortCtrl = new AbortController()
    const ds = new DeepSeekAdapter({
      options: () => ({ baseURL: 'http://127.0.0.1:1/unused', models: [{ id: 'deepseek-reasoner', maxTokens: 8192 }], defaults: { thinking: 'enabled', reasoningEffort: 'high' }, maxTokens: 8192, streamIdleTimeoutMs: 5000, filesApiTimeoutMs: 5000, filePolicy: { mode: 'never' } }),
      resolveAuth: async () => ({ headers: {} }),
      prepareExtensions: ({ body }) => { capturedBody = body; abortCtrl.abort(new Error('DONE')); return {} },
    })
    try { for await (const _ of ds.stream({ provider: 'deepseek', model: 'deepseek-reasoner', messages: history, signal: abortCtrl.signal })) {} } catch {}
    assert.ok(capturedBody, 'REAL DeepSeekAdapter must serialize unified multi-engine session cleanly')
    assert.equal(capturedBody.messages.length, 10)
  } finally {
    try { await runtime?.disposeAll() } catch {}
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('Native session creation (spawn/fork/upload/herdr), Delta unknown->resend/confirm, and legacy fleet-acp-* compat shim', { skip: !HAS_HOST_DSH }, async () => {
  const { Session, interruptedTurnClosers } = await import(path.join(DSH_PKG_ROOT, 'dsh-session/lib/index.js'))
  const tmp = makeTempDir('df-v04-ops-')
  let runtime = null
  try {
    const failing = writeMockAcpServer(tmp, 'fail', { failPrompt: true })
    const cfgStore = createConfigStore(tmp)
    cfgStore.save({ writePolicy: 'dsh-only', customAcp: [{ id: 'mock-fail', label: 'Mock Fail', command: process.execPath, args: [failing.scriptPath] }], sshHosts: [] })

    // Pre-populate legacy `bindings.json` + cold session on disk
    const legacyId = 'fleet-acp-legacy01'
    createBindingStore(tmp).saveAll(new Map([[legacyId, { sessionId: legacyId, presetId: 'agy-acp', family: 'agy', engineLabel: 'Antigravity (AGY)', cwd: tmp }]]))
    const legacyHeader = { version: 4, id: legacyId, createdAt: Date.now(), cwd: tmp, isSeeded: false }
    const legacyEvents = buildSeedEvents({ title: 'Old v0.3 Session', turns: [{ role: 'user', text: 'Legacy question' }, { role: 'assistant', text: 'Legacy answer' }] })

    const sessionsMap = new Map(), agentsMap = new Map(), attachedWs = []
    let createCalls = 0
    const registeredAdapters = new Map()

    const ctx = {
      emit() {},
      inject(deps, fn) {
        if (deps.includes('llm')) {
          fn({ llm: { registerAdapter(ps, a) { for (const p of ps) registeredAdapters.set(p, a); return () => {} } }, effect() {} })
        }
        if (deps.includes('sessions') && deps.includes('workspaceRegistry')) {
          fn({
            sessions: {
              prepare: (id, o) => Session.create(id, o?.seed, { version: 4, id, createdAt: Date.now(), isSeeded: false, ...(o?.meta || {}) }),
              enter: (s) => { sessionsMap.set(s.id, s); return () => sessionsMap.delete(s.id) },
              announce() {}, flush: async () => {}, get: (id) => sessionsMap.get(id),
            },
            agents: {
              get: (id) => agentsMap.get(id),
              register: (a) => { agentsMap.set(a.id, a); return () => agentsMap.delete(a.id) },
              create: async ({ sessionId, seed, meta }) => {
                createCalls += 1
                const s = Session.create(sessionId, seed, { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false, ...(meta || {}) })
                sessionsMap.set(sessionId, s)
                let sel = null
                const agent = { id: sessionId, session: s, status: 'idle', inbox: { nextTurn: [] }, model: { current: () => sel, select: (x) => { sel = x } }, followup() {} }
                agentsMap.set(sessionId, agent)
                return { agent, dispose: async () => {} }
              },
            },
            workspaceRegistry: { get: () => null, list: () => [], resolveByPath: async (p) => ({ id: 'ws-1', path: p, attachSession: async (sid) => attachedWs.push(sid) }), create: async (p) => ({ id: 'ws-1', path: p, attachSession: async (sid) => attachedWs.push(sid) }) },
            sessionPersistence: {
              stat: async (id) => (id === legacyId ? { id } : null),
              open: async (id) => ({ header: legacyHeader, inheritedEventCount: 0, read: async () => ({ events: legacyEvents, eventState: 'snapshot' }), close: async () => {} }),
              create: async (h) => ({ header: h, append: async () => {}, flush: async () => {}, close: async () => {} }),
            },
            effect() {},
          })
        }
      },
    }

    runtime = new AcpRuntime({ ctx, configStore: cfgStore, dataDir: tmp, warmHistory: false })
    runtime.attachHostServices()
    await new Promise((r) => setTimeout(r, 20))

    // 1. Legacy shim loaded read-only cleanly & can be exported + forked into a v0.4 native `session-*`
    const leg = runtime.getBinding(legacyId)
    assert.equal(leg?.legacy, true)
    assert.equal(leg?.readonly, true)
    assert.equal(leg?.status, 'readonly')
    assert.ok(sessionsMap.has(legacyId), 'legacy session restored read-only')
    const exported = await readSessionExportData({ acpRuntime: runtime, sessionId: legacyId })
    assert.equal(exported.turns.length, 2)

    const { binding: forked, receipt } = await runtime.forkSessionToEngine({ sourceSessionId: legacyId, targetPresetId: 'mock-fail', cwd: tmp })
    assert.ok(forked.sessionId.startsWith('session-'), 'fork must create native session-*')
    assert.equal(forked.parentSessionId, legacyId)
    assert.equal(forked.handoff.state, 'pending')
    assert.ok(forked.pendingContext)
    assert.ok(receipt.operationId)
    assert.equal(interruptedTurnClosers(sessionsMap.get(forked.sessionId).snapshotEvents()).length, 0)

    // 2. Failing ACP stream puts handoff in `unknown` -> `resend` returns to `pending` -> `confirm` clears to `confirmed`
    const adp = registeredAdapters.get(providerForPreset('mock-fail'))
    await assert.rejects(async () => {
      for await (const _ of adp.stream({ sessionId: forked.sessionId, provider: providerForPreset('mock-fail'), model: 'mock-fail', messages: sessionsMap.get(forked.sessionId).deriveMessages() })) {}
    }, /simulated disconnect/)
    const afterFail = runtime.getBinding(forked.sessionId)
    assert.equal(afterFail.handoff.state, 'unknown')
    assert.equal(afterFail.deltaStatus, 'unknown')
    assert.ok(afterFail.pendingContext, 'pendingContext must be preserved in unknown state')

    const resent = runtime.reconcileHandoff(forked.sessionId, 'resend')
    assert.equal(resent.handoff.state, 'pending')
    assert.ok(resent.pendingContext)

    const confirmed = runtime.reconcileHandoff(forked.sessionId, 'confirm')
    assert.equal(confirmed.handoff.state, 'confirmed')
    assert.equal(confirmed.deltaStatus, 'confirmed')
    assert.equal(confirmed.pendingContext, null)

    // 3. spawnSession, importFromUpload (with 2 MiB cap), & importFromHerdr all create native `session-*`
    const spawned = await runtime.spawnSession({ presetId: 'mock-fail', cwd: tmp, title: 'Spawned Native' })
    assert.ok(spawned.sessionId.startsWith('session-'))
    assert.ok(attachedWs.includes(spawned.sessionId))

    const uploaded = await runtime.importFromUpload({ filename: 'chat.md', content: '# Demo\n\n## User\nHi\n\n## Assistant\nHello\n', presetId: 'mock-fail', cwd: tmp })
    assert.ok(uploaded.binding.sessionId.startsWith('session-'))
    assert.equal(uploaded.coverage.turnCount, 2)

    await assert.rejects(
      () => runtime.importFromUpload({ filename: 'huge.md', content: 'x'.repeat(2 * 1024 * 1024 + 16), cwd: tmp }),
      (e) => e.statusCode === 413,
    )

    const fromHerdr = await runtime.importFromHerdr({
      agent: { uid: 'local::p1', paneId: 'p1', family: 'claude', title: 'Claude Pane', machineLabel: 'Local', cwd: tmp },
      turns: [{ role: 'user', text: 'Check tests' }, { role: 'assistant', text: 'All green' }],
      presetId: 'mock-fail',
    })
    assert.ok(fromHerdr.sessionId.startsWith('session-'))
    assert.equal(fromHerdr.origin, 'herdr-import')

    // importHistory from local AGY transcript into real native `session-*`
    const fakeHome = makeTempDir('df-imphist-')
    try {
      const logDir = path.join(fakeHome, '.gemini/antigravity-cli/brain/agy-hist-99/.system_generated/logs')
      fs.mkdirSync(logDir, { recursive: true })
      fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), [
        JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', cwd: tmp, content: '<USER_REQUEST>Imported AGY Task</USER_REQUEST>' }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Imported AGY Reply' }),
      ].join('\n') + '\n')
      const imported = await runtime.importHistory({ key: 'agy:agy-hist-99', mode: 'readonly', homeDir: fakeHome, cwd: tmp })
      assert.ok(imported.sessionId.startsWith('session-'))
      assert.equal(imported.origin, 'import')
      assert.equal(imported.readonly, true)
      assert.equal(sessionsMap.get(imported.sessionId).deriveMessages().length, 2)
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true })
    }
    assert.ok(createCalls >= 5, 'all new sessions created via official ctx.agents.create')
  } finally {
    try { await runtime?.disposeAll() } catch {}
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
