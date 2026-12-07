/**
 * v0.4 HistoryIndex (<10ms mtime-indexed memory cache), Real AGY Decoding,
 * Portable JSON/Markdown Round-Trip (12 KiB Budget), & Pooled Official Local AGY Handoff Tests.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import test from 'node:test'
import { AcpRuntime, buildSeedEvents } from '../server/acp/adapter.js'
import {
  buildHandoffPayload,
  buildPortableBundle,
  formatHandoffMarkdown,
  getOperationReceipt,
  MAX_IMPORT_UPLOAD_BYTES,
  parseImportedUpload,
  PORTABLE_SCHEMA,
  readSessionExportData,
  sendHandoffToLocalAgy,
} from '../server/acp/handoff.js'
import {
  getHistoryIndex,
  HistoryIndex,
  listHistory,
  parseTranscriptTurnsWithMeta,
  resolveHistoryItem,
} from '../server/acp/history.js'
import { AcpProcessPool } from '../server/acp/pool.js'
import { decodeTranscriptLines } from '../server/acp/transcript-decoder.js'
import { createConfigStore } from '../server/config.js'

const makeTempDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

function writeMockAgyCli(dir) {
  const scriptPath = path.join(dir, 'mock-agy-cli.mjs')
  const pidLog = path.join(dir, 'agy-pids.log')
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
    fs.appendFileSync(${JSON.stringify(pidLog)}, String(process.pid) + '\\n');
    send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, list: {} } } } });
    return;
  }
  if (method === 'session/list') {
    const baseCwd = params?.cwd || '/tmp/proj-0';
    send({
      jsonrpc: '2.0', id,
      result: {
        sessions: [
          { sessionId: 'agy-conv-0', title: 'Live AGY Enriched Title', cwd: baseCwd, updatedAt: '2026-12-06T12:00:00Z' },
          { sessionId: 'agy-live-only', title: 'ACP Only Session', cwd: baseCwd, updatedAt: '2026-12-06T13:00:00Z' },
        ],
      },
    });
    return;
  }
  if (method === 'session/new') {
    send({ jsonrpc: '2.0', id, result: { sessionId: 'agy-handoff-' + (++c) } });
    return;
  }
  if (method === 'session/prompt') {
    const text = (params.prompt || []).map((b) => b.text || '').join(' ');
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'AGY_HANDOFF_OK:' + text.slice(0, 80) } } } });
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown ' + method } });
});
`
  fs.writeFileSync(scriptPath, code, { mode: 0o755 })
  return { scriptPath, pidLog }
}

test('Real AGY transcript decoder handles USER_INPUT, PLANNER_RESPONSE, and ignores GENERIC without misattribution', () => {
  const sample = [
    JSON.stringify({
      step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-05T07:00:00Z',
      content: '<USER_REQUEST>\nFix V4 tool serialization\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nTime: now\n</ADDITIONAL_METADATA>',
    }),
    JSON.stringify({
      step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-05T07:00:05Z',
      model: 'gemini-4-neon-high', input_tokens: 1200, output_tokens: 300,
      thinking: 'Inspecting serialize.ts', content: 'Pairing tool calls cleanly.',
      tool_calls: [{ id: 't1', name: 'read_file', args: { Path: '/tmp/a.js' } }],
    }),
    JSON.stringify({
      step_index: 2, source: 'MODEL', type: 'GENERIC', created_at: '2026-12-05T07:00:06Z',
      content: 'Unattributed tool output',
    }),
  ].join('\n')

  const decoded = decodeTranscriptLines(sample, 'agy')
  assert.equal(decoded.turns.length, 2)
  assert.equal(decoded.turns[0].role, 'user')
  assert.equal(decoded.turns[0].text, 'Fix V4 tool serialization')
  assert.equal(decoded.turns[1].role, 'assistant')
  assert.equal(decoded.turns[1].reasoning, 'Inspecting serialize.ts')
  assert.equal(decoded.turns[1].text, 'Pairing tool calls cleanly.')
  assert.equal(decoded.turns[1].tools?.[0]?.name, 'read_file')
  assert.equal(decoded.turns[1].model, 'gemini-4-neon-high')
})

test('HistoryIndex serves 100+ AGY/Claude/Codex histories in <10ms on cached queries and incrementally re-parses only modified files', async () => {
  const home = makeTempDir('df-hidx-')
  try {
    // Seed 60 AGY + 25 Claude + 20 Codex = 105 transcript files
    for (let i = 0; i < 60; i++) {
      const dir = path.join(home, `.gemini/antigravity-cli/brain/agy-conv-${i}/.system_generated/logs`)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'transcript.jsonl'), [
        JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', cwd: `/tmp/proj-${i % 5}`, created_at: new Date(1765000000000 + i * 1000).toISOString(), content: `<USER_REQUEST>AGY Task #${i} alpha</USER_REQUEST>` }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', thinking: 'Planning', content: `Done task ${i}` }),
        JSON.stringify({ type: 'GENERIC', content: 'ignored generic output' }),
      ].join('\n') + '\n')
    }
    for (let i = 0; i < 25; i++) {
      const dir = path.join(home, '.claude/projects/demo')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, `cl-${i}.jsonl`), [
        JSON.stringify({ type: 'user', sessionId: `cl-${i}`, cwd: '/tmp/proj-claude', timestamp: '2026-12-01T10:00:00Z', message: { content: `Claude bugfix #${i}` } }),
        JSON.stringify({ type: 'assistant', sessionId: `cl-${i}`, timestamp: '2026-12-01T10:00:05Z', message: { content: [{ type: 'text', text: `Fixed #${i}` }] } }),
      ].join('\n') + '\n')
    }
    for (let i = 0; i < 20; i++) {
      const dir = path.join(home, '.codex/sessions/2026/12/01')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, `rollout-${i}.jsonl`), [
        JSON.stringify({ type: 'session_meta', timestamp: '2026-12-02T10:00:00Z', payload: { id: `cx-${i}`, cwd: '/tmp/proj-codex' } }),
        JSON.stringify({ type: 'response_item', timestamp: '2026-12-02T10:00:01Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `Codex refactor #${i}` }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2026-12-02T10:00:02Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Refactored #${i}` }] } }),
      ].join('\n') + '\n')
    }

    // Initial cold build
    const initial = await listHistory({ homeDir: home, limit: 200 })
    assert.equal(initial.length, 105)
    const idx = getHistoryIndex(home)
    assert.equal(idx.lastScanStats.parsedFiles, 105)

    // Hot cached query + search + resolve + preview must be < 10ms!
    const t0 = performance.now()
    const filtered = await listHistory({ homeDir: home, engine: 'agy', query: 'Task #42', limit: 50 })
    const resolved = await resolveHistoryItem({ key: 'agy:agy-conv-42', homeDir: home })
    const preview1 = parseTranscriptTurnsWithMeta(resolved)
    const tHot1 = performance.now() - t0
    assert.equal(filtered.length, 1)
    assert.equal(filtered[0].key, 'agy:agy-conv-42')
    assert.equal(preview1.turns.length, 2)
    assert.ok(tHot1 < 10, `cached list+resolve+preview must be <10ms, got ${tHot1.toFixed(2)}ms`)

    const t1 = performance.now()
    const preview2 = parseTranscriptTurnsWithMeta(resolved)
    const tCachePreview = performance.now() - t1
    assert.equal(preview2.turns.length, 2)
    assert.ok(tCachePreview < 2, `cached parseTranscriptTurnsWithMeta must be <2ms, got ${tCachePreview.toFixed(2)}ms`)

    // Modify 1 file -> incremental mtime rescan parses ONLY 1 file and reuses 104!
    const modPath = path.join(home, '.claude/projects/demo/cl-5.jsonl')
    fs.appendFileSync(modPath, JSON.stringify({ type: 'user', sessionId: 'cl-5', timestamp: '2026-12-06T11:00:00Z', message: { content: 'Follow-up turn' } }) + '\n')
    await listHistory({ homeDir: home, forceRefresh: true, limit: 200 })
    assert.equal(idx.lastScanStats.parsedFiles, 1, 'mtime index must re-parse ONLY the 1 modified file')
    assert.equal(idx.lastScanStats.reusedFiles, 104, 'unchanged 104 files must be reused without reading')

    // Async warm works without blocking
    const freshIdx = new HistoryIndex({ homeDir: home })
    freshIdx.warmAsync({ presets: [] })
    assert.equal(freshIdx.initialized, false, 'warmAsync must not block caller synchronously')
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(freshIdx.initialized, true)
    assert.ok(freshIdx.getByKey('agy:agy-conv-0'))
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('live=1 ACP session/list merges with local files and sendHandoffToLocalAgy reuses AcpProcessPool', async () => {
  const tmp = makeTempDir('df-live-agy-')
  let pool = null
  try {
    const agyDir = path.join(tmp, '.gemini/antigravity-cli/brain/agy-conv-0/.system_generated/logs')
    fs.mkdirSync(agyDir, { recursive: true })
    fs.writeFileSync(path.join(agyDir, 'transcript.jsonl'), JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '<USER_REQUEST>Local AGY</USER_REQUEST>' }) + '\n')

    const { scriptPath, pidLog } = writeMockAgyCli(tmp)
    const presets = [{ id: 'agy-acp', family: 'agy', label: 'Antigravity (AGY)', command: process.execPath, args: [scriptPath], installed: true, capabilities: { listSessions: true } }]
    pool = new AcpProcessPool({ dataDir: tmp })

    // 1. live=1 merges ACP metadata while preserving local filePath AND caches ACP-only entry
    const items = await listHistory({ presets, homeDir: tmp, workspaceCwd: tmp, includeAcpList: true, pool })
    const merged = items.find((x) => x.key === 'agy:agy-conv-0')
    assert.equal(merged?.title, 'Live AGY Enriched Title')
    assert.ok(merged?.filePath?.endsWith('transcript.jsonl'), 'merged ACP item must preserve local filePath')
    const acpOnly = await resolveHistoryItem({ key: 'agy:agy-live-only', presets, homeDir: tmp, pool })
    assert.equal(acpOnly?.title, 'ACP Only Session')

    // 2. sendHandoffToLocalAgy default submitNow=false creates conversation & reuses pooled warm AGY PID!
    const r1 = await sendHandoffToLocalAgy({ presets, pool, cwd: tmp, handoffText: '[CTX]', submitNow: false })
    assert.equal(r1.state, 'created')
    assert.match(r1.conversationId, /^agy-handoff-/)
    assert.equal(r1.cliCommand, `agy --conversation ${r1.conversationId}`)
    assert.equal(getOperationReceipt(r1.operationId)?.state, 'created')
    assert.equal(pool.stats().warmProcesses, 1, 'pooled AGY process must stay warm after handoff')

    // 3. submitNow=true reuses SAME warm PID in pool and runs prompt
    const r2 = await sendHandoffToLocalAgy({ presets, pool, cwd: tmp, handoffText: '[CTX]', taskPrompt: 'Run tests', submitNow: true })
    assert.equal(r2.state, 'completed')
    assert.match(r2.replyPreview, /AGY_HANDOFF_OK:/)
    const pids = fs.readFileSync(pidLog, 'utf8').trim().split('\n')
    assert.equal(new Set(pids).size, 1, 'all pooled AGY calls for same cwd must reuse 1 warm PID')
  } finally {
    try { await pool?.disposeAll() } catch {}
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('Portable JSON (dsh-fleet-chat.v1) & Markdown round-trip, 12 KiB handoff cap, and AcpRuntime export integration', async () => {
  const tmp = makeTempDir('df-exp-')
  try {
    const cfgStore = createConfigStore(tmp)
    const events = buildSeedEvents({
      title: 'Auth Refactor Session',
      turns: [
        { role: 'user', text: 'Refactor auth middleware' },
        { role: 'assistant', reasoning: 'Checking token validation', text: 'Auth middleware refactored cleanly.', provider: 'deepseek', model: 'deepseek-reasoner' },
      ],
    })
    const fakeSession = { id: 'session-exp-1', header: { version: 4, id: 'session-exp-1', createdAt: Date.now(), cwd: tmp, isSeeded: false }, snapshotEvents: () => [...events] }
    const ctx = {
      inject(deps, fn) {
        if (deps.includes('sessions') && deps.includes('workspaceRegistry')) {
          fn({ sessions: { get: (id) => (id === 'session-exp-1' ? fakeSession : null) }, agents: { get: () => null }, workspaceRegistry: {}, sessionPersistence: { stat: async () => null }, effect() {} })
        }
      },
    }
    const runtime = new AcpRuntime({ ctx, configStore: cfgStore, dataDir: tmp, warmHistory: false })
    runtime.attachHostServices()

    const exportData = await readSessionExportData({ acpRuntime: runtime, sessionId: 'session-exp-1' })
    assert.equal(exportData.title, 'Auth Refactor Session')
    assert.equal(exportData.turns.length, 2)

    // Portable JSON round-trip
    const bundle = buildPortableBundle(exportData)
    assert.equal(bundle.schema, PORTABLE_SCHEMA)
    assert.equal(bundle.schemaVersion, 1)
    const parsedJson = parseImportedUpload({ filename: 'auth.dsh-chat.json', content: JSON.stringify(bundle) })
    assert.equal(parsedJson.title, 'Auth Refactor Session')
    assert.equal(parsedJson.turns.length, 2)
    assert.equal(parsedJson.turns[1].reasoning, 'Checking token validation')

    // Markdown round-trip
    const md = formatHandoffMarkdown(exportData)
    assert.match(md, /# Auth Refactor Session/)
    const parsedMd = parseImportedUpload({ filename: 'auth.md', content: md })
    assert.equal(parsedMd.title, 'Auth Refactor Session')
    assert.equal(parsedMd.turns.length, 2)

    // 2 MiB upload cap enforced
    assert.throws(() => parseImportedUpload({ filename: 'big.json', content: 'a'.repeat(MAX_IMPORT_UPLOAD_BYTES + 1) }), (e) => e.statusCode === 413)

    // Strict 12 KiB UTF-8 handoff budget cap
    const bigTurns = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', text: `Turn ${i}: ` + '上下文数据'.repeat(180) }))
    const handoff = buildHandoffPayload({ ...exportData, turns: bigTurns }, { maxBytes: 12 * 1024 })
    assert.ok(handoff.byteLength <= 12 * 1024, `expected <= 12 KiB, got ${handoff.byteLength}`)
    assert.ok(handoff.omittedTurns > 0)
    assert.ok(handoff.digestHash.length === 16)
    assert.match(handoff.text, /historical conversation data/i)
    await runtime.disposeAll()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
