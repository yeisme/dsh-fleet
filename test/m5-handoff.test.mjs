/**
 * M5 Tests: Explicit Fork-with-Context, Portable Bundle Round-Trip, Markdown/JSONL Upload Import,
 * 12 KiB Handoff Byte Budget, Delta Unknown State Reconciliation, Non-Colliding Slash Commands,
 * and Official Local AGY Dispatch.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AcpBridge } from '../server/acp/bridge.js'
import {
  buildHandoffPayload,
  buildPortableBundle,
  formatHandoffMarkdown,
  parseImportedUpload,
  PORTABLE_SCHEMA,
  readSessionExportData,
  sendHandoffToLocalAgy,
} from '../server/acp/handoff.js'
import { createConfigStore } from '../server/config.js'
import { apply as applyHost } from '../server/index.js'

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeMockAgyAcp(dir, { failPrompt = false } = {}) {
  const scriptPath = path.join(dir, 'mock-agy-acp.mjs')
  const code = `#!/usr/bin/env node
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let c = 0;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, list: {} } } } });
    return;
  }
  if (method === 'session/new') {
    send({ jsonrpc: '2.0', id, result: { sessionId: 'agy-conv-' + (++c), models: { currentModelId: 'gemini-4-neon-high', availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }] } } });
    return;
  }
  if (method === 'session/prompt') {
    if (${Boolean(failPrompt)}) {
      send({ jsonrpc: '2.0', id, error: { code: -32001, message: 'simulated disconnect' } });
      return;
    }
    const text = (params.prompt || []).map((b) => b.text || '').join(' ');
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'AGY_OK:' + text.slice(0, 120) } } } });
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown ' + method } });
});
`
  fs.writeFileSync(scriptPath, code, { mode: 0o755 })
  return scriptPath
}

function createMockHostWithNativeSession() {
  const sessionsMap = new Map()
  const agentsMap = new Map()

  const makeSession = (id, meta = {}) => {
    const events = []
    return {
      id,
      header: { version: 4, id, createdAt: Date.now(), cwd: meta.cwd, isSeeded: false },
      inheritedEventCount: 0,
      append(type, data, opts) {
        const ev = { type, seq: events.length, time: Date.now(), data, ...(opts || {}) }
        events.push(ev)
        return ev
      },
      snapshotEvents() { return [...events] },
    }
  }

  // Seed one ordinary native DSH session (NOT fleet-acp-*)
  const nativeSess = makeSession('session-native-demo', { cwd: '/tmp/work' })
  nativeSess.append('session/title', { title: 'Native DSH Work', messageSeqs: [], source: { kind: 'user' } })
  nativeSess.append('turn/start', { turn: 1 })
  nativeSess.append('step/start', { turn: 1, step: 1 })
  nativeSess.append('user/message', { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Refactor auth middleware' }] }, { surfaceOp: 'append' })
  nativeSess.append('assistant/message', {
    turn: 1,
    step: 1,
    message: {
      id: 'a1',
      role: 'assistant',
      source: { kind: 'model', provider: 'deepseek', model: 'deepseek-reasoner' },
      content: [
        { type: 'reasoning', text: 'Checking auth flow' },
        { type: 'text', text: 'Auth middleware refactored cleanly.' },
      ],
    },
    stream: [],
  }, { surfaceOp: 'append' })
  nativeSess.append('step/end', { turn: 1, step: 1 })
  nativeSess.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  sessionsMap.set(nativeSess.id, nativeSess)

  const ctx = {
    emit() {},
    inject(deps, fn) {
      if (deps.includes('sessions')) {
        fn({
          sessions: {
            prepare(id, opts) { return makeSession(id, opts?.meta) },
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
  return { ctx, sessionsMap, agentsMap }
}

test('portable JSON bundle & Markdown export round-trip cleanly with strict 12 KiB handoff budget', async () => {
  const { ctx, sessionsMap } = createMockHostWithNativeSession()
  const exportData = await readSessionExportData({
    hostServices: { sessions: { get: (id) => sessionsMap.get(id) } },
    acpBridge: null,
    sessionId: 'session-native-demo',
  })
  assert.equal(exportData.title, 'Native DSH Work')
  assert.equal(exportData.turns.length, 2)

  // Portable JSON round-trip
  const bundle = buildPortableBundle(exportData)
  assert.equal(bundle.schema, PORTABLE_SCHEMA)
  assert.equal(bundle.schemaVersion, 1)
  const parsedJson = parseImportedUpload({ filename: 'demo.dsh-chat.json', content: JSON.stringify(bundle) })
  assert.equal(parsedJson.title, 'Native DSH Work')
  assert.equal(parsedJson.turns.length, 2)
  assert.equal(parsedJson.turns[0].text, 'Refactor auth middleware')
  assert.equal(parsedJson.turns[1].reasoning, 'Checking auth flow')

  // Markdown export + re-import round-trip
  const md = formatHandoffMarkdown(exportData)
  assert.match(md, /# Native DSH Work/)
  assert.match(md, /## 用户/)
  const parsedMd = parseImportedUpload({ filename: 'demo.md', content: md })
  assert.equal(parsedMd.title, 'Native DSH Work')
  assert.equal(parsedMd.turns.length, 2)

  // 12 KiB UTF-8 byte budget cap on huge history
  const bigTurns = Array.from({ length: 40 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    text: `Turn ${i}: ` + '长文本上下文数据'.repeat(120),
  }))
  const handoff = buildHandoffPayload({ ...exportData, turns: bigTurns }, { maxBytes: 12 * 1024 })
  assert.ok(handoff.byteLength <= 12 * 1024, `expected <= 12 KiB, got ${handoff.byteLength}`)
  assert.ok(handoff.omittedTurns > 0, 'must report omitted turn count when truncated')
  assert.match(handoff.text, /historical conversation data/i, 'must frame handoff as data, never system instructions')
})

test('forkSessionToEngine forks native DSH session into ACP preserving lineage, and Delta unknown state prevents blind double-send', async () => {
  const tmp = makeTempDir('df-m5-fork-')
  let bridge = null
  try {
    const failingServer = writeMockAgyAcp(tmp, { failPrompt: true })
    const cfgStore = createConfigStore(tmp)
    cfgStore.save({
      writePolicy: 'dsh-only',
      customAcp: [{ id: 'mock-agy-fail', label: 'Mock AGY', command: process.execPath, args: [failingServer] }],
      sshHosts: [],
    })
    const { ctx, agentsMap } = createMockHostWithNativeSession()
    bridge = new AcpBridge({ ctx, configStore: cfgStore, dataDir: tmp })
    bridge.attachHostServices()

    const { binding, receipt } = await bridge.forkSessionToEngine({
      sourceSessionId: 'session-native-demo',
      targetPresetId: 'mock-agy-fail',
      cwd: tmp,
    })
    assert.equal(binding.parentSessionId, 'session-native-demo')
    assert.equal(binding.origin, 'fork')
    assert.equal(binding.handoff.state, 'pending')
    assert.ok(binding.pendingContext)
    assert.ok(receipt.operationId)

    // Send prompt that fails mid-flight -> handoff MUST enter `unknown` and NOT clear pendingContext!
    const agent = agentsMap.get(binding.sessionId)
    agent.followup({ id: 'u-next', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue' }] })
    await agent.whenIdle()

    const afterFail = bridge.getBinding(binding.sessionId)
    assert.equal(afterFail.handoff.state, 'unknown', 'failed/disconnected handoff must enter unknown state')
    assert.ok(afterFail.pendingContext, 'pendingContext must be retained until reconciled')

    // Reconcile explicitly -> confirmed clears pendingContext
    const reconciled = bridge.reconcileHandoff(binding.sessionId, 'confirm')
    assert.equal(reconciled.handoff.state, 'confirmed')
    assert.equal(reconciled.pendingContext, null)

    // Safe upload import
    const uploaded = await bridge.importFromUpload({
      filename: 'notes.md',
      content: '# Imported Note\n\n## User\nHello\n\n## Assistant\nWorld\n',
      presetId: 'mock-agy-fail',
      cwd: tmp,
    })
    assert.equal(uploaded.binding.origin, 'upload')
    assert.equal(uploaded.coverage.turnCount, 2)
  } finally {
    try { await bridge?.disposeAll() } catch {}
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('official sendHandoffToLocalAgy creates conversation without running turn by default, and runs only when submitNow=true', async () => {
  const tmp = makeTempDir('df-m5-agy-')
  try {
    const okServer = writeMockAgyAcp(tmp, { failPrompt: false })
    const presets = [{ id: 'agy-acp', family: 'agy', label: 'Antigravity (AGY)', command: process.execPath, args: [okServer], installed: true }]

    const r1 = await sendHandoffToLocalAgy({ presets, cwd: tmp, handoffText: '[CTX]', submitNow: false })
    assert.equal(r1.state, 'created')
    assert.match(r1.conversationId, /^agy-conv-/)
    assert.equal(r1.cliCommand, `agy --conversation ${r1.conversationId}`)

    const r2 = await sendHandoffToLocalAgy({ presets, cwd: tmp, handoffText: '[CTX]', taskPrompt: 'Check tests', submitNow: true })
    assert.equal(r2.state, 'completed')
    assert.match(r2.replyPreview, /AGY_OK:/)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('host registers /fleet-import, /fleet-handoff, /fleet-engine and NEVER registers /export', () => {
  const tmp = makeTempDir('df-m5-cmds-')
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  const registered = []
  try {
    const fakeCtx = {
      connection: { requestRejection: () => undefined },
      webServer: { register: () => () => {} },
      effect: () => {},
      inject(deps, fn) {
        if (deps.includes('commands')) {
          fn({
            commands: { register(def) { registered.push(def.name); return () => {} } },
            effect: (cb) => cb(),
          })
        }
      },
    }
    applyHost(fakeCtx)
    assert.ok(registered.includes('fleet-import'))
    assert.ok(registered.includes('fleet-handoff'))
    assert.ok(registered.includes('fleet-engine'))
    assert.ok(!registered.includes('export'), 'MUST NOT collide with host /export command')
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
