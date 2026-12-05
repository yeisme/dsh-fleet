import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpBridge } from '../server/acp/bridge.js'
import { AcpClient } from '../server/acp/client.js'
import { discoverPresets } from '../server/acp/discovery.js'
import { buildSummaryContext, listHistory, parseTranscriptTurns } from '../server/acp/history.js'
import { createBindingStore, createConfigStore, readJsonFailClosed, writeJsonAtomic } from '../server/config.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeMockAcpServer(dir, { loadSession = true, resumeSession = false, replayDelayMs = 20 } = {}) {
  const scriptPath = path.join(dir, 'mock-acp.mjs')
  const code = `#!/usr/bin/env node
import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let counter = 0;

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
        agentInfo: { name: 'mock-acp', version: '1.0.0' },
        agentCapabilities: {
          loadSession: ${Boolean(loadSession)},
          sessionCapabilities: { list: true, resume: ${Boolean(resumeSession)} },
        },
      },
    });
    return;
  }
  if (method === 'session/new') {
    const sid = 'acp-sess-' + (++counter);
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: sid,
        models: {
          currentModelId: 'mock-fast',
          availableModels: [
            { modelId: 'mock-fast', name: 'Mock Fast' },
            { modelId: 'mock-pro', name: 'Mock Pro' },
          ],
        },
        modes: {
          currentModeId: 'default',
          availableModes: [{ id: 'default', name: 'Default' }],
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: 'review', description: 'Code review' }],
        },
      },
    });
    return;
  }
  if (method === 'session/load') {
    const sid = params.sessionId;
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, ${Number(replayDelayMs)}));
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: i === 0 ? 'user_message_chunk' : 'agent_message_chunk',
            content: { type: 'text', text: i === 0 ? 'Replayed user prompt' : 'Replayed part ' + i + ' ' },
          },
        },
      });
    }
    send({ jsonrpc: '2.0', id, result: { models: { currentModelId: 'mock-fast', availableModels: [{ modelId: 'mock-fast', name: 'Mock Fast' }] } } });
    return;
  }
  if (method === 'session/prompt') {
    const sid = params.sessionId;
    const text = (params.prompt || []).map((b) => b.text || '').join(' ');
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking...' } } },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'edit_file', rawInput: { path: 'a.js' } } },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-1',
          status: 'completed',
          content: [{ type: 'diff', path: 'a.js', oldText: 'old', newText: 'new' }],
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ECHO:' + text } } },
    });
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }
  if (method === 'session/set_model') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown ' + method } });
});
`
  fs.writeFileSync(scriptPath, code, { mode: 0o755 })
  return scriptPath
}

function createMockHost() {
  const sessionsMap = new Map()
  const agentsMap = new Map()
  const emitted = []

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

  const ctx = {
    emit(name, payload) { emitted.push({ name, payload }) },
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
  return { ctx, sessionsMap, agentsMap, emitted }
}

test('config & binding stores write atomically and fail closed with backup on corruption', () => {
  const tmp = makeTempDir('df-cfg-')
  try {
    const cfgStore = createConfigStore(tmp)
    assert.equal(cfgStore.load().writePolicy, 'dsh-only')
    cfgStore.update({ writePolicy: 'read-only', customAcp: [{ id: 'my-agent', label: 'My Agent', command: '/bin/echo', args: ['hi'] }] })
    assert.equal(cfgStore.load().writePolicy, 'read-only')
    assert.equal(cfgStore.load().customAcp.length, 1)

    const corruptPath = path.join(tmp, 'corrupt.json')
    fs.writeFileSync(corruptPath, '{bad json', 'utf8')
    const res = readJsonFailClosed(corruptPath, { ok: true })
    assert.equal(res.ok, false)
    assert.ok(fs.existsSync(res.backupPath))

    const bStore = createBindingStore(tmp)
    const map = new Map([
      ['fleet-acp-1', { sessionId: 'fleet-acp-1', presetId: 'claude-acp' }],
      ['herdr-not-allowed', { sessionId: 'herdr-not-allowed' }],
    ])
    bStore.saveAll(map)
    const loaded = bStore.loadAll()
    assert.equal(loaded.size, 1)
    assert.ok(loaded.has('fleet-acp-1'))
    assert.ok(!loaded.has('herdr-not-allowed'))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('ACP discovery excludes dsh acp and surfaces installed/custom presets', () => {
  const tmp = makeTempDir('df-disc-')
  try {
    const presets = discoverPresets({
      customAcp: [{ id: 'custom-node', label: 'Custom Node', command: process.execPath, args: ['-v'] }],
      dataDir: tmp,
    })
    assert.ok(!presets.some((p) => p.id.includes('dsh')))
    assert.ok(presets.some((p) => p.id === 'agy-acp'))
    assert.ok(presets.some((p) => p.id === 'claude-acp'))
    assert.ok(presets.some((p) => p.id === 'codex-acp'))
    assert.ok(presets.some((p) => p.id === 'opencode-acp'))
    const custom = presets.find((p) => p.id === 'custom-node')
    assert.equal(custom?.installed, true)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('AcpClient isolates session/load replays (capture vs suppress) and resets idle timeout on updates', async () => {
  const tmp = makeTempDir('df-acp-client-')
  try {
    const serverScript = writeMockAcpServer(tmp, { loadSession: true, replayDelayMs: 45 })
    const client = new AcpClient({ command: process.execPath, args: [serverScript], cwd: tmp })
    const liveUpdates = []
    client.onUpdate = (u) => liveUpdates.push(u)

    const init = await client.initialize()
    assert.equal(init.agentCapabilities.loadSession, true)

    // 3 updates * 45ms = 135ms total, > 90ms idleTimeout, must succeed thanks to progress reset!
    const captured = await client.sessionLoad({
      sessionId: 'hist-1',
      cwd: tmp,
      replayMode: 'capture',
      idleTimeoutMs: 90,
      hardCapMs: 2000,
    })
    assert.equal(captured.replayedUpdates.length, 3)
    assert.equal(liveUpdates.length, 0, 'capture mode must never leak replays into live onUpdate')

    const suppressed = await client.sessionLoad({
      sessionId: 'hist-1',
      cwd: tmp,
      replayMode: 'suppress',
      idleTimeoutMs: 90,
      hardCapMs: 2000,
    })
    assert.equal(suppressed.replayedUpdates.length, 0)
    assert.equal(liveUpdates.length, 0, 'suppress mode must discard all replays')

    await client.close()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('local history scanner parses Claude, Codex, and AGY transcripts cleanly', async () => {
  const home = makeTempDir('df-hist-')
  try {
    const claudeDir = path.join(home, '.claude/projects/demo')
    fs.mkdirSync(claudeDir, { recursive: true })
    fs.writeFileSync(path.join(claudeDir, 'c-123.jsonl'), [
      JSON.stringify({ type: 'user', sessionId: 'c-123', cwd: '/tmp/proj-a', timestamp: '2026-12-01T10:00:00Z', message: { content: 'Fix login bug' } }),
      JSON.stringify({ type: 'assistant', sessionId: 'c-123', timestamp: '2026-12-01T10:00:05Z', message: { content: [{ type: 'text', text: 'Login bug fixed.' }] } }),
    ].join('\n') + '\n')

    const codexDir = path.join(home, '.codex/sessions/2026/12/01')
    fs.mkdirSync(codexDir, { recursive: true })
    fs.writeFileSync(path.join(codexDir, 'rollout-x.jsonl'), [
      JSON.stringify({ type: 'session_meta', timestamp: '2026-12-02T10:00:00Z', payload: { id: 'x-456', cwd: '/tmp/proj-b' } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-02T10:00:01Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Refactor router' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-02T10:00:02Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Router refactored.' }] } }),
    ].join('\n') + '\n')

    const agyDir = path.join(home, '.gemini/antigravity-cli/brain/agy-789/.system_generated/logs')
    fs.mkdirSync(agyDir, { recursive: true })
    fs.writeFileSync(path.join(agyDir, 'transcript.jsonl'), [
      JSON.stringify({ role: 'user', cwd: '/tmp/proj-a', text: 'Design clean v2' }),
      JSON.stringify({ role: 'assistant', text: 'Here is the clean v2 plan.' }),
    ].join('\n') + '\n')

    const items = await listHistory({ homeDir: home })
    assert.equal(items.length, 3)
    const claude = items.find((i) => i.key === 'claude:c-123')
    const codex = items.find((i) => i.key === 'codex:x-456')
    const agy = items.find((i) => i.key === 'agy:agy-789')
    assert.equal(claude?.title, 'Fix login bug')
    assert.equal(codex?.title, 'Refactor router')
    assert.equal(agy?.resumable, false)

    const turns = parseTranscriptTurns(claude)
    assert.equal(turns.length, 2)
    assert.equal(turns[1].text, 'Login bug fixed.')
    const summary = buildSummaryContext(turns, claude)
    assert.match(summary, /Fix login bug/)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('AcpBridge spawns session, streams turn with tool diff, and handles L3 summary without synthetic turn', async () => {
  const tmp = makeTempDir('df-bridge-')
  try {
    const serverScript = writeMockAcpServer(tmp, { loadSession: false, resumeSession: false })
    const cfgStore = createConfigStore(tmp)
    cfgStore.save({
      writePolicy: 'dsh-only',
      customAcp: [{ id: 'mock-acp', label: 'Mock ACP', command: process.execPath, args: [serverScript] }],
      sshHosts: [],
    })

    const { ctx, sessionsMap, agentsMap, emitted } = createMockHost()
    const bridge = new AcpBridge({ ctx, configStore: cfgStore, dataDir: tmp })
    bridge.attachHostServices()

    const binding = await bridge.spawnSession({ presetId: 'mock-acp', cwd: tmp })
    assert.ok(binding.sessionId.startsWith('fleet-acp-'))
    assert.equal(binding.status, 'ready')
    assert.equal(binding.models.length, 2)
    assert.equal(binding.currentModelId, 'mock-fast')

    const agent = agentsMap.get(binding.sessionId)
    assert.ok(agent, 'live AcpAgent registered in ctx.agents')

    // Send a prompt turn and wait until idle
    agent.followup({ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hello world' }] })
    await agent.whenIdle()

    const events = sessionsMap.get(binding.sessionId).snapshotEvents()
    const titleEv = events.find((e) => e.type === 'session/title')
    assert.deepEqual(titleEv?.data?.source, { kind: 'user' }, 'V4 requires source.kind=user when messageSeqs is empty')
    assert.ok(events.some((e) => e.type === 'user/message'))
    assert.ok(events.some((e) => e.type === 'tool/call' && e.data.name === 'edit_file'))
    const toolRes = events.find((e) => e.type === 'tool/result')
    assert.equal(toolRes?.data?.meta?.diffs?.[0]?.path, 'a.js')
    const asst = events.filter((e) => e.type === 'assistant/message')
    assert.ok(asst.some((e) => e.data?.message?.content?.some((b) => b.type === 'tool-call' && b.id === 'tc-1')))
    assert.ok(asst.some((e) => /ECHO:hello world/.test(e.data?.message?.content?.find((b) => b.type === 'text')?.text || '')))
    assert.ok(emitted.some((e) => e.name === 'agent/assistant-stream'))

    // Model switch
    const switched = await bridge.setModel(binding.sessionId, 'mock-pro')
    assert.equal(switched.currentModelId, 'mock-pro')

    // L3 summary continuation: pendingContext must prepend ONLY on user's first message (no synthetic turn)
    const rt = bridge.runtimes.get(binding.sessionId)
    rt.binding.pendingContext = '[PRIOR CONTEXT]'
    agent.followup({ id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'next step' }] })
    await agent.whenIdle()
    const allAsst = sessionsMap.get(binding.sessionId).snapshotEvents().filter((e) => e.type === 'assistant/message')
    const lastText = allAsst[allAsst.length - 1].data.message.content.find((b) => b.type === 'text').text
    assert.match(lastText, /\[PRIOR CONTEXT\]/)
    assert.match(lastText, /next step/)
    assert.equal(rt.binding.pendingContext, null)

    await bridge.disposeAll()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('static client hygiene: zero raw fetch outside client/sdk, zero <select>, zero backdrop-filter', () => {
  const walk = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(full, out)
      else out.push(full)
    }
    return out
  }
  const files = walk(path.join(ROOT, 'client'))
  for (const f of files) {
    const content = fs.readFileSync(f, 'utf8')
    const rel = path.relative(ROOT, f)
    assert.ok(!content.includes('backdrop-filter'), `forbidden backdrop-filter in ${rel}`)
    assert.ok(!/<select[\s>]/i.test(content), `forbidden native <select> in ${rel}`)
    if (!rel.startsWith('client/sdk/')) {
      assert.ok(!/\bfetch\s*\(/.test(content), `forbidden raw fetch() outside client/sdk in ${rel}`)
      assert.ok(!/\bnew\s+EventSource\b/.test(content), `forbidden EventSource outside client/sdk in ${rel}`)
    }
  }
})
