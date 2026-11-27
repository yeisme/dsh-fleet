import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import {
  PaneMetricsEngine,
  computeMetricsFromRecords,
  estimateContextWindow,
} from '../lib/fleet/pane-metrics.js'
import { createV2Endpoints, V2_PATHS } from '../lib/fleet/v2-http.js'

const DEMO_CWD = '/tmp/demo/projects/v5-metrics'

const temps = []
function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  temps.push(dir)
  return dir
}
after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true })
})

function writeJsonl(filePath, records) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const text = records.map((r) => JSON.stringify(r)).join('\n') + '\n'
  fs.writeFileSync(filePath, text, 'utf8')
  return filePath
}

async function invokeEndpoint(endpoints, reqPath, { method = 'GET', query = '' } = {}) {
  const url = query ? `${reqPath}?${query}` : reqPath
  const entry = endpoints.find((ep) => ep.path === reqPath)
  assert.ok(entry, `endpoint ${reqPath} must be registered`)

  const req = Object.assign(new EventEmitter(), {
    method,
    url,
    headers: { host: '127.0.0.1' },
  })

  let status = 200
  let headers = {}
  let bodyText = ''
  const res = Object.assign(new EventEmitter(), {
    headersSent: false,
    writeHead(code, hdrs = {}) {
      status = code
      headers = hdrs
      this.headersSent = true
    },
    write(chunk) {
      bodyText += String(chunk)
    },
    end(chunk) {
      if (chunk !== undefined) bodyText += String(chunk)
    },
  })

  await entry.handler(req, res)
  return { status, headers, body: bodyText ? JSON.parse(bodyText) : null }
}

describe('estimateContextWindow', () => {
  it('maps known model families accurately and returns null for unknown models', () => {
    assert.equal(estimateContextWindow('claude-sonnet-4-5'), 200_000)
    assert.equal(estimateContextWindow('anthropic/claude-opus-4-6'), 200_000)
    assert.equal(estimateContextWindow('claude-opus-4-6[1m]'), 1_000_000)
    assert.equal(estimateContextWindow('gpt-5.2-codex'), 200_000)
    assert.equal(estimateContextWindow('codex-mini'), 200_000)
    assert.equal(estimateContextWindow('o3'), 200_000)
    assert.equal(estimateContextWindow('o4-mini'), 200_000)
    assert.equal(estimateContextWindow('gemini-2.5-pro'), 1_000_000)
    assert.equal(estimateContextWindow('deepseek-chat'), 128_000)
    assert.equal(estimateContextWindow('deepseek-r1'), 128_000)
    assert.equal(estimateContextWindow('unknown-custom-model'), null)
    assert.equal(estimateContextWindow(''), null)
    assert.equal(estimateContextWindow(null), null)
  })
})

describe('computeMetricsFromRecords across Claude, Codex, Pi, and Agy', () => {
  it('parses Claude JSONL, deduplicates repeated message.id blocks, and matches DSH cacheHitPercent formula', () => {
    const t0 = Date.UTC(2026, 2, 10, 12, 0, 0)
    const iso = (offsetMs) => new Date(t0 + offsetMs).toISOString()

    const records = [
      {
        type: 'user',
        uuid: 'u1',
        timestamp: iso(0),
        message: { role: 'user', content: 'Inspect package.json' },
      },
      // Two blocks sharing msg_1 with identical usage -> must be counted once!
      {
        type: 'assistant',
        uuid: 'a1-think',
        timestamp: iso(1000),
        message: {
          id: 'msg_1',
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          content: [{ type: 'thinking', thinking: 'Reading file...' }],
          usage: {
            input_tokens: 1000,
            cache_read_input_tokens: 8000,
            cache_creation_input_tokens: 1000,
            output_tokens: 100,
          },
        },
      },
      {
        type: 'assistant',
        uuid: 'a1-tool',
        timestamp: iso(1100),
        message: {
          id: 'msg_1',
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: '/tmp/demo/package.json' } }],
          usage: {
            input_tokens: 1000,
            cache_read_input_tokens: 8000,
            cache_creation_input_tokens: 1000,
            output_tokens: 150,
          },
        },
      },
      {
        type: 'user',
        uuid: 'tr1',
        timestamp: iso(1400),
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: '{}' }],
        },
      },
      {
        type: 'assistant',
        uuid: 'a2',
        timestamp: iso(2400),
        message: {
          id: 'msg_2',
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          content: [{ type: 'text', text: 'Done inspecting.' }],
          usage: {
            input_tokens: 500,
            cache_read_input_tokens: 9500,
            cache_creation_input_tokens: 500,
            output_tokens: 250,
          },
        },
      },
      { type: 'system', subtype: 'turn_duration', durationMs: 2400, timestamp: iso(2400) },
      // Sidechain sub-agent records must be ignored.
      {
        type: 'assistant',
        isSidechain: true,
        uuid: 'side1',
        timestamp: iso(2500),
        message: {
          id: 'msg_side',
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          content: [{ type: 'text', text: 'sidechain' }],
          usage: { input_tokens: 99999, output_tokens: 99999 },
        },
      },
    ]

    const res = computeMetricsFromRecords(records, { kind: 'claude' })
    assert.equal(res.available, true)
    assert.equal(res.model, 'claude-sonnet-4-5')

    assert.deepEqual(res.activity, {
      turns: 1,
      steps: 2,
      toolCalls: 1,
      llmMs: 2000,
      toolMs: 300,
      decodeTokPerSec: 200,
    })

    // uncached = 1000 + 500 = 1500
    // cacheRead = 8000 + 9500 = 17500
    // cacheWrite = 1000 + 500 = 1500
    // output = 150 + 250 = 400
    // denom = 1500 + 17500 + 1500 = 20500
    // cacheHitPercent = Math.round((17500 / 20500) * 1000) / 10 = 85.4
    assert.deepEqual(res.usage, {
      uncachedInputTokens: 1500,
      cacheReadTokens: 17500,
      cacheWriteTokens: 1500,
      outputTokens: 400,
      totalTokens: 20900,
      cacheHitPercent: 85.4,
    })

    // Latest turn prompt footprint = 500 + 9500 + 500 = 10500 / 200000 = 5.3%
    assert.deepEqual(res.context, {
      usedTokens: 10500,
      windowTokens: 200_000,
      percent: 5.3,
      estimated: true,
    })
  })

  it('parses Codex token_count (cumulative total + latest context footprint + inclusive cached_input_tokens)', () => {
    const t0 = Date.UTC(2026, 2, 10, 13, 0, 0)
    const iso = (offsetMs) => new Date(t0 + offsetMs).toISOString()

    const records = [
      { type: 'session_meta', timestamp: iso(0), payload: { id: 'sess-1', cwd: DEMO_CWD } },
      { type: 'turn_context', timestamp: iso(10), payload: { cwd: DEMO_CWD, model: 'gpt-5.2-codex' } },
      { type: 'response_item', timestamp: iso(100), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Run checks' }] } },
      { type: 'response_item', timestamp: iso(1100), payload: { type: 'function_call', call_id: 'call-1', name: 'shell', arguments: '{"cmd":"ls"}' } },
      {
        type: 'event_msg',
        timestamp: iso(1110),
        payload: {
          type: 'token_count',
          info: {
            model_context_window: 200_000,
            total_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 100, total_tokens: 10100 },
            last_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 100, total_tokens: 10100 },
          },
        },
      },
      // Duplicate rate-limit token_count with same total_tokens -> must not double count steps.
      {
        type: 'event_msg',
        timestamp: iso(1120),
        payload: {
          type: 'token_count',
          info: {
            model_context_window: 200_000,
            total_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 100, total_tokens: 10100 },
            last_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 100, total_tokens: 10100 },
          },
        },
      },
      { type: 'response_item', timestamp: iso(1600), payload: { type: 'function_call_output', call_id: 'call-1', output: 'Exit code: 0' } },
      { type: 'response_item', timestamp: iso(2600), payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'All good.' }] } },
      {
        type: 'event_msg',
        timestamp: iso(2610),
        payload: {
          type: 'token_count',
          info: {
            model_context_window: 200_000,
            total_token_usage: { input_tokens: 22000, cached_input_tokens: 19000, output_tokens: 300, total_tokens: 22300 },
            last_token_usage: { input_tokens: 12000, cached_input_tokens: 11000, output_tokens: 200, total_tokens: 12200 },
          },
        },
      },
      { type: 'event_msg', timestamp: iso(2620), payload: { type: 'task_complete', duration_ms: 2520 } },
    ]

    const res = computeMetricsFromRecords(records, { kind: 'codex' })
    assert.equal(res.available, true)
    assert.equal(res.model, 'gpt-5.2-codex')
    assert.deepEqual(res.activity, {
      turns: 1,
      steps: 2,
      toolCalls: 1,
      llmMs: 2000,
      toolMs: 500,
      decodeTokPerSec: 150,
    })
    // total_token_usage: input 22000 includes 19000 cached -> uncached 3000, cacheRead 19000, output 300.
    // cacheHitPercent = Math.round((19000 / 22000) * 1000) / 10 = 86.4
    assert.deepEqual(res.usage, {
      uncachedInputTokens: 3000,
      cacheReadTokens: 19000,
      cacheWriteTokens: 0,
      outputTokens: 300,
      totalTokens: 22300,
      cacheHitPercent: 86.4,
    })
    // Latest turn prompt footprint = last_token_usage (1000 uncached + 11000 cacheRead = 12000), explicit window 200000
    assert.deepEqual(res.context, {
      usedTokens: 12000,
      windowTokens: 200_000,
      percent: 6,
      estimated: false,
    })
  })

  it('parses Pi JSONL usage, explicit durationMs, toolCall/toolResult, and model_change', () => {
    const t0 = Date.UTC(2026, 2, 10, 14, 0, 0)
    const iso = (offsetMs) => new Date(t0 + offsetMs).toISOString()

    const records = [
      { type: 'session', id: 'pi-1', cwd: DEMO_CWD, timestamp: iso(0) },
      { type: 'model_change', id: 'mc1', timestamp: iso(5), modelId: 'deepseek-chat' },
      { type: 'message', id: 'u1', timestamp: iso(10), message: { role: 'user', timestamp: t0 + 10, content: [{ type: 'text', text: 'Check logs' }] } },
      {
        type: 'message',
        id: 'a1',
        timestamp: iso(1010),
        message: {
          role: 'assistant',
          timestamp: t0 + 1010,
          durationMs: 1000,
          stopReason: 'toolUse',
          content: [{ type: 'toolCall', id: 'tc1', name: 'Read', arguments: { path: '/tmp/demo/a.log' } }],
          usage: { input: 1000, cacheRead: 9000, cacheWrite: 0, output: 100, totalTokens: 10100 },
        },
      },
      {
        type: 'message',
        id: 'r1',
        timestamp: iso(1200),
        message: { role: 'toolResult', timestamp: t0 + 1200, toolCallId: 'tc1', isError: false, durationMs: 190 },
      },
      {
        type: 'message',
        id: 'a2',
        timestamp: iso(2200),
        message: {
          role: 'assistant',
          timestamp: t0 + 2200,
          durationMs: 1000,
          stopReason: 'stop',
          content: [{ type: 'text', text: 'Logs look clean.' }],
          usage: { input: 600, cacheRead: 11400, cacheWrite: 0, output: 200, totalTokens: 12200 },
        },
      },
    ]

    const res = computeMetricsFromRecords(records, { kind: 'pi' })
    assert.equal(res.available, true)
    assert.equal(res.model, 'deepseek-chat')
    assert.deepEqual(res.activity, {
      turns: 1,
      steps: 2,
      toolCalls: 1,
      llmMs: 2000,
      toolMs: 190,
      decodeTokPerSec: 150,
    })
    // denom = (1000+600) + (9000+11400) = 1600 + 20400 = 22000
    // cacheHitPercent = Math.round((20400 / 22000) * 1000) / 10 = 92.7
    assert.deepEqual(res.usage, {
      uncachedInputTokens: 1600,
      cacheReadTokens: 20400,
      cacheWriteTokens: 0,
      outputTokens: 300,
      totalTokens: 22300,
      cacheHitPercent: 92.7,
    })
    // Latest prompt footprint = 600 + 11400 = 12000 / 128000 = 9.4%
    assert.deepEqual(res.context, {
      usedTokens: 12000,
      windowTokens: 128_000,
      percent: 9.4,
      estimated: true,
    })
  })

  it('parses Agy PLANNER_RESPONSE with Gemini usageMetadata / llmUsage, tool_calls, and timestamps', () => {
    const t0 = Date.UTC(2026, 2, 10, 15, 0, 0)
    const iso = (offsetMs) => new Date(t0 + offsetMs).toISOString()

    const records = [
      { type: 'session', id: 'agy-1', cwd: DEMO_CWD, created_at: iso(0) },
      { step_index: 1, source: 'USER', type: 'USER_INPUT', created_at: iso(100), content: 'Refactor parser' },
      {
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: iso(1100),
        metadata: {
          model: 'gemini-2.5-pro',
          usageMetadata: {
            promptTokenCount: 50_000,
            cachedContentTokenCount: 40_000,
            candidatesTokenCount: 250,
            thoughtsTokenCount: 50,
            totalTokenCount: 50_300,
          },
        },
        tool_calls: [{ id: 'agy-tc-1', name: 'read_file', args: { path: '/tmp/demo/p.js' } }],
      },
      { step_index: 3, source: 'MODEL', type: 'GENERIC', call_id: 'agy-tc-1', created_at: iso(1350), content: 'ok' },
      {
        step_index: 4,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: iso(2350),
        llmUsage: {
          uncachedInputTokens: 5_000,
          cacheReadTokens: 55_000,
          cacheWriteTokens: 0,
          outputTokens: 300,
        },
        response: 'Parser refactored.',
      },
      { type: 'TURN_END', reason: 'complete', duration_ms: 2250 },
    ]

    const res = computeMetricsFromRecords(records, { kind: 'agy' })
    assert.equal(res.available, true)
    assert.equal(res.model, 'gemini-2.5-pro')
    assert.deepEqual(res.activity, {
      turns: 1,
      steps: 2,
      toolCalls: 1,
      llmMs: 2000,
      toolMs: 250,
      decodeTokPerSec: 300,
    })
    // step 2: uncached 10000, cacheRead 40000, output 300 (250+50)
    // step 4: uncached 5000, cacheRead 55000, output 300
    // total: uncached 15000, cacheRead 95000, cacheWrite 0, output 600, totalTokens 110600
    // cacheHitPercent = Math.round((95000 / 110000) * 1000) / 10 = 86.4
    assert.deepEqual(res.usage, {
      uncachedInputTokens: 15_000,
      cacheReadTokens: 95_000,
      cacheWriteTokens: 0,
      outputTokens: 600,
      totalTokens: 110_600,
      cacheHitPercent: 86.4,
    })
    // Latest turn prompt footprint = 5000 + 55000 = 60000 / 1000000 = 6%
    assert.deepEqual(res.context, {
      usedTokens: 60_000,
      windowTokens: 1_000_000,
      percent: 6,
      estimated: true,
    })
  })

  it('honestly returns context: null when no real prompt token usage exists (never fakes 0%)', () => {
    const empty = computeMetricsFromRecords([], { kind: 'claude' })
    assert.equal(empty.available, false)
    assert.equal(empty.activity, null)
    assert.equal(empty.usage, null)
    assert.equal(empty.context, null)

    const outputOnly = computeMetricsFromRecords([
      {
        type: 'assistant',
        uuid: 'a1',
        message: {
          id: 'm1',
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          content: [{ type: 'text', text: 'Hello' }],
          usage: { output_tokens: 42 },
        },
      },
    ], { kind: 'claude' })
    assert.equal(outputOnly.available, true)
    assert.equal(outputOnly.usage.outputTokens, 42)
    assert.equal(outputOnly.usage.cacheHitPercent, null)
    assert.equal(outputOnly.context, null, 'must never fake 0% context when prompt tokens are absent')
  })
})

describe('PaneMetricsEngine incremental caching, confinement, and GET /plugin/fleet/metrics', () => {
  it('caches by (paneId, path, mtimeMs, size) without re-parsing unchanged files, updates incrementally on append, and serves GET /plugin/fleet/metrics', async () => {
    const home = makeTempDir('dsh-v5-metrics-home-')
    const claudeDir = path.join(home, '.claude', 'projects', DEMO_CWD.replace(/[^A-Za-z0-9]/g, '-'))
    const file = path.join(claudeDir, '11111111-2222-3333-4444-555555555555.jsonl')

    const t0 = Date.UTC(2026, 2, 10, 16, 0, 0)
    writeJsonl(file, [
      { type: 'user', uuid: 'u1', timestamp: new Date(t0).toISOString(), message: { role: 'user', content: 'Hi' } },
      {
        type: 'assistant',
        uuid: 'a1',
        timestamp: new Date(t0 + 1000).toISOString(),
        message: {
          id: 'm1',
          model: 'claude-sonnet-4-5',
          content: [{ type: 'text', text: 'Hello' }],
          usage: { input_tokens: 2000, cache_read_input_tokens: 18000, cache_creation_input_tokens: 0, output_tokens: 200 },
        },
      },
    ])

    let openCalls = 0
    let bytesReadTotal = 0
    const spyFs = {
      ...fs,
      openSync(...args) {
        openCalls += 1
        return fs.openSync(...args)
      },
      readSync(fd, buffer, offset, length, position) {
        const n = fs.readSync(fd, buffer, offset, length, position)
        bytesReadTotal += n
        return n
      },
    }

    const engine = new PaneMetricsEngine({ fs: spyFs, home })
    const pane = {
      id: 'w1:p1',
      title: 'builder',
      cwd: DEMO_CWD,
      agent: { kind: 'claude', name: 'builder' },
      session: { value: file },
    }

    // 1. Initial read parses the file once.
    const first = await engine.getPaneMetrics(pane)
    assert.equal(first.ok, true)
    assert.equal(first.available, true)
    assert.equal(first.usage.totalTokens, 20200)
    assert.equal(first.usage.cacheHitPercent, 90)
    assert.equal(first.context.percent, 10)
    assert.equal(openCalls, 1)
    const bytesAfterFirst = bytesReadTotal

    // 2. Repeated poll on unchanged file is O(1): 0 additional openSync/readSync calls!
    const second = await engine.getPaneMetrics(pane)
    assert.deepEqual(second, first)
    assert.equal(openCalls, 1, 'must not reopen unchanged file')
    assert.equal(bytesReadTotal, bytesAfterFirst, 'must not re-read unchanged file')

    // 3. Append a new turn -> incremental read only reads the appended tail!
    const appendedLine = JSON.stringify({
      type: 'assistant',
      uuid: 'a2',
      timestamp: new Date(t0 + 2500).toISOString(),
      message: {
        id: 'm2',
        model: 'claude-sonnet-4-5',
        content: [{ type: 'text', text: 'Second reply' }],
        usage: { input_tokens: 1000, cache_read_input_tokens: 29000, cache_creation_input_tokens: 0, output_tokens: 300 },
      },
    }) + '\n'
    fs.appendFileSync(file, appendedLine, 'utf8')

    const third = await engine.getPaneMetrics(pane)
    assert.equal(third.usage.totalTokens, 50500)
    assert.equal(third.usage.outputTokens, 500)
    assert.equal(third.context.usedTokens, 30000)
    assert.equal(third.context.percent, 15)
    assert.equal(openCalls, 2)
    assert.equal(bytesReadTotal - bytesAfterFirst, Buffer.byteLength(appendedLine, 'utf8'), 'incremental read must only read newly appended bytes')

    // 4. getCachedSummary() returns synchronous summary for telemetry.
    const summary = engine.getCachedSummary()
    assert.equal(summary.length, 1)
    assert.equal(summary[0].paneId, 'w1:p1')
    assert.equal(summary[0].totalTokens, 50500)
    assert.equal(summary[0].cacheHitPercent, 94)

    // 5. Wire into GET /plugin/fleet/metrics via createV2Endpoints.
    const service = {
      state: () => ({
        ok: true,
        panes: [
          { id: 'w1:p1', title: 'builder', cwd: DEMO_CWD, agent: { kind: 'claude', name: 'builder' } },
          { id: 'w1:p2', title: 'shell', cwd: DEMO_CWD, agent: null },
        ],
      }),
    }
    const v2 = createV2Endpoints({
      terminalBridge: { subscribeScreen: () => () => {} },
      telemetry: { snapshot: () => ({ ok: true }) },
      service,
      metricsEngine: engine,
      connection: { requestRejection: () => undefined },
    })

    const okRes = await invokeEndpoint(v2.endpoints, V2_PATHS.metrics, { query: 'pane=w1:p1' })
    assert.equal(okRes.status, 200)
    assert.equal(okRes.body.ok, true)
    assert.equal(okRes.body.available, true)
    assert.equal(okRes.body.paneId, 'w1:p1')
    assert.equal(okRes.body.usage.totalTokens, 50500)

    const shellRes = await invokeEndpoint(v2.endpoints, V2_PATHS.metrics, { query: 'pane=w1:p2' })
    assert.equal(shellRes.status, 200)
    assert.deepEqual(shellRes.body, {
      ok: true,
      paneId: 'w1:p2',
      available: false,
      activity: null,
      usage: null,
      context: null,
    })

    const badRes = await invokeEndpoint(v2.endpoints, V2_PATHS.metrics, { query: '' })
    assert.equal(badRes.status, 400)
    assert.equal(badRes.body.reason, 'invalid-request')

    v2.dispose()

    // 6. Graceful fallback when metricsEngine is omitted.
    const v2NoEngine = createV2Endpoints({
      terminalBridge: { subscribeScreen: () => () => {} },
      telemetry: { snapshot: () => ({ ok: true }) },
      service,
      connection: { requestRejection: () => undefined },
    })
    const fallbackRes = await invokeEndpoint(v2NoEngine.endpoints, V2_PATHS.metrics, { query: 'pane=w1:p1' })
    assert.equal(fallbackRes.status, 200)
    assert.deepEqual(fallbackRes.body, {
      ok: true,
      paneId: 'w1:p1',
      available: false,
      activity: null,
      usage: null,
      context: null,
    })
    v2NoEngine.dispose()
  })

  it('strictly rejects symlinks and paths outside transcript roots, and resolves raw agentSession from state', async () => {
    const home = makeTempDir('dsh-v5-metrics-confine-home-')
    const outside = makeTempDir('dsh-v5-metrics-confine-outside-')
    const claudeDir = path.join(home, '.claude', 'projects', DEMO_CWD.replace(/[^A-Za-z0-9]/g, '-'))
    const legitFile = path.join(claudeDir, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl')
    writeJsonl(legitFile, [
      {
        type: 'assistant',
        uuid: 'a1',
        message: {
          id: 'm1',
          model: 'claude-sonnet-4-5',
          content: [{ type: 'text', text: 'Legit' }],
          usage: { input_tokens: 1000, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0, output_tokens: 50 },
        },
      },
    ])

    const secretFile = path.join(outside, 'secret.jsonl')
    writeJsonl(secretFile, [{ type: 'assistant', message: { id: 'x', usage: { input_tokens: 100, output_tokens: 50 } } }])
    const escapeLink = path.join(claudeDir, 'escape.jsonl')
    fs.symlinkSync(secretFile, escapeLink)

    const engine = new PaneMetricsEngine({
      home,
      state: {
        snapshot: {
          panes: [{ id: 'w1:p-state', agent: 'claude', cwd: DEMO_CWD, agentSession: { value: legitFile } }],
        },
      },
    })

    // Symlink escape is refused.
    const escaped = await engine.getPaneMetrics({
      id: 'w1:p-esc',
      cwd: DEMO_CWD,
      agent: { kind: 'claude' },
      session: { value: escapeLink },
    })
    assert.deepEqual(escaped, {
      ok: true,
      paneId: 'w1:p-esc',
      available: false,
      activity: null,
      usage: null,
      context: null,
    })

    // Direct outside path is refused.
    const directOutside = await engine.getPaneMetrics({
      id: 'w1:p-out',
      cwd: DEMO_CWD,
      agent: { kind: 'claude' },
      session: { value: secretFile },
    })
    assert.equal(directOutside.available, false)

    // Public State pane (without session.value) recovers agentSession.value from raw HerdrState.
    const viaState = await engine.getPaneMetrics({
      id: 'w1:p-state',
      cwd: DEMO_CWD,
      agent: { kind: 'claude', name: 'state-worker', session: { kind: 'path', source: 'herdr:claude' } },
    })
    assert.equal(viaState.ok, true)
    assert.equal(viaState.available, true)
    assert.equal(viaState.usage.totalTokens, 5050)
    assert.equal(viaState.usage.cacheHitPercent, 80)
  })
})
