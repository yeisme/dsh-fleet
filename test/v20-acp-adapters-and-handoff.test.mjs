import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { build, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'
import {
  BUILTIN_PRESETS,
  discoverAcpPresets,
  resolvePresetById,
} from '../lib/fleet/acp-discovery.js'
import { createAcpModule } from '../lib/app/modules/acp.js'
import { AcpProvider, buildRuntimePayload } from '../lib/fleet/providers/acp.js'
import {
  buildHandoffSummary,
  createBindingStore,
  switchBridgedSessionEngine,
} from '../lib/bridge/dsh-workspace-sync.js'
import { FleetBridgedAgent } from '../lib/bridge/fleet-bridged-agent.js'

const cleanups = []
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    try { await fn() } catch { /* ignore */ }
  }
})

function makeTmp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const MOCK_THOUGHT_AND_AUTH_AGENT = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const variant = process.env.V20_MOCK_VARIANT || 'codex';
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: variant === 'authfail' ? 'codex-acp' : 'Codex ACP', version: '1.0.0' },
        agentCapabilities: { loadSession: true },
        authMethods: [{ id: 'chatgpt', name: 'ChatGPT Login' }, { id: 'api_key', name: 'OPENAI_API_KEY' }],
      },
    });
    return;
  }
  if (msg.method === 'session/new') {
    if (variant === 'authfail') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' } });
      return;
    }
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'sess-codex-1',
        configOptions: [
          {
            id: 'model',
            category: 'model',
            currentValue: 'gpt-5-codex',
            options: [{ value: 'gpt-5-codex', name: 'GPT-5 Codex' }, { value: 'o3', name: 'o3' }],
          },
          {
            id: 'mode',
            category: 'mode',
            currentValue: 'auto',
            options: [
              { value: 'read-only', name: 'Read Only' },
              { value: 'auto', name: 'Auto' },
              { value: 'full-access', name: 'Full Access' },
            ],
          },
          {
            id: 'reasoning_effort',
            category: 'thought_level',
            currentValue: 'medium',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' },
            ],
          },
        ],
      },
    });
    return;
  }
  if (msg.method === 'session/set_config_option') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        configOptions: [
          { id: 'model', category: 'model', currentValue: 'gpt-5-codex', options: [{ value: 'gpt-5-codex', name: 'GPT-5 Codex' }] },
          { id: 'mode', category: 'mode', currentValue: 'auto', options: [{ value: 'auto', name: 'Auto' }] },
          {
            id: 'reasoning_effort',
            category: 'thought_level',
            currentValue: msg.params.value,
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' },
            ],
          },
        ],
      },
    });
    return;
  }
  if (msg.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-codex-1', update: { sessionUpdate: 'session_info_update', title: 'Refactored Auth Flow' } },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-codex-1', update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', kind: 'read', title: 'Read src/app.js', locations: [{ path: 'src/app.js' }] } },
    });
    setTimeout(() => {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'sess-codex-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' } },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'sess-codex-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } },
      });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }, 15);
  }
});
`

describe('V20 ACP Adapters Registry, npx Fallback & Aliases', () => {
  it('removes gemini-acp, promotes claude-acp & codex-acp to builtins, includes 6 templates, and resolves aliases + npx fallback', () => {
    assert.equal(BUILTIN_PRESETS.find((p) => p.id === 'gemini-acp'), undefined)
    assert.equal(BUILTIN_PRESETS.find((p) => p.id === 'dsh-acp'), undefined)
    const builtins = BUILTIN_PRESETS.filter((p) => p.source === 'builtin').map((p) => p.id)
    assert.deepEqual(builtins, ['claude-acp', 'codex-acp', 'opencode-acp'])

    const templates = BUILTIN_PRESETS.filter((p) => p.source === 'template').map((p) => p.id)
    assert.deepEqual(templates, ['cursor-acp', 'pi-acp', 'goose-acp', 'qwen-acp', 'kimi-acp', 'copilot-acp'])

    // Alias resolution
    assert.equal(resolvePresetById('claude-code-acp')?.id, 'claude-acp')
    assert.equal(resolvePresetById('claude-agent-acp')?.id, 'claude-acp')
    assert.equal(resolvePresetById('claude')?.id, 'claude-acp')
    assert.equal(resolvePresetById('codex')?.id, 'codex-acp')
    assert.equal(resolvePresetById('opencode')?.id, 'opencode-acp')

    // npx fallback when local claude-agent-acp / codex-acp binaries are absent but npx is present
    const root = makeTmp('v20-npx-')
    const binDir = join(root, 'bin')
    mkdirSync(binDir, { recursive: true })
    const fakeNpx = join(binDir, 'npx')
    writeFileSync(fakeNpx, '#!/bin/sh\n')
    chmodSync(fakeNpx, 0o755)

    const presets = discoverAcpPresets({
      path: binDir,
      home: root,
      execPath: join(binDir, 'node'),
      profilesPath: join(root, 'acp-agents.json'),
      accessSyncFn: (p) => {
        if (p === fakeNpx) return undefined
        const err = new Error('ENOENT')
        err.code = 'ENOENT'
        throw err
      },
    })
    const claude = presets.find((p) => p.id === 'claude-acp')
    const codex = presets.find((p) => p.id === 'codex-acp')
    const pi = presets.find((p) => p.id === 'pi-acp')
    assert.equal(claude.available, true)
    assert.equal(claude.launchMode, 'npx')
    assert.deepEqual(claude.npxArgv, [fakeNpx, '-y', '@agentclientprotocol/claude-agent-acp'])
    assert.equal(codex.available, true)
    assert.equal(codex.launchMode, 'npx')
    assert.deepEqual(codex.npxArgv, [fakeNpx, '-y', '@agentclientprotocol/codex-acp'])
    // Templates with npxPackage stay folded (available: false) with launchMode: 'npx-template'
    assert.equal(pi.available, false)
    assert.equal(pi.launchMode, 'npx-template')

    // resolveConfig honors alias and npxArgv
    const acpMod = createAcpModule({ profilesPath: join(root, 'acp-agents.json'), historyDir: join(root, 'hist') })
    cleanups.push(() => acpMod.dispose())
    const resolved = acpMod.resolveConfig({ presetId: 'claude-code-acp', path: binDir })
    assert.equal(resolved.presetId, 'claude-acp')
    assert.equal(resolved.kind, 'claude')
  })
})

describe('V20 ACP Protocol: thought_level, auth-required, session_info_update & tool durationMs', () => {
  it('exposes thought_level in buildRuntimePayload, switches thoughtLevel via setSessionConfig, tracks durationMs, and classifies auth-required', async () => {
    const provider = new AcpProvider()
    cleanups.push(() => provider.stop())

    const pane = await provider.connectSession({
      id: 'codex-proto',
      command: process.execPath,
      args: ['-e', MOCK_THOUGHT_AND_AUTH_AGENT],
      env: { V20_MOCK_VARIANT: 'codex' },
      cwd: process.cwd(),
      kind: 'codex',
    })

    assert.equal(pane.runtime.currentThoughtLevel, 'medium')
    assert.equal(pane.runtime.thoughtLevel, 'Medium')
    assert.equal(pane.runtime.thoughtLevelConfigId, 'reasoning_effort')
    assert.equal(pane.runtime.thoughtLevelOptions.length, 3)

    const switched = await provider.setSessionConfig(pane.id, { thoughtLevel: 'high' })
    assert.equal(switched.ok, true)
    assert.equal(switched.runtime.currentThoughtLevel, 'high')
    assert.equal(switched.runtime.thoughtLevel, 'High')

    const streamEvents = []
    provider.onStreamEvent((ev) => streamEvents.push(ev))
    await provider.act({ pane: pane.id, verb: 'prompt', text: 'check auth' })

    const deadline = Date.now() + 2000
    while (Date.now() < deadline && !streamEvents.some((ev) => ev.type === 'tool-result')) {
      await new Promise((r) => setTimeout(r, 15))
    }

    const updatedPane = provider.listPanes().find((p) => p.id === pane.id)
    assert.equal(updatedPane.title, 'Refactored Auth Flow')
    const toolResultEv = streamEvents.find((ev) => ev.type === 'tool-result')
    assert.ok(toolResultEv, 'expected tool-result stream event')
    assert.equal(toolResultEv.data.toolCategory, 'read')
    assert.equal(typeof toolResultEv.data.durationMs, 'number')

    // auth-required classification on -32000
    await assert.rejects(
      () => provider.connectSession({
        id: 'codex-authfail',
        command: process.execPath,
        args: ['-e', MOCK_THOUGHT_AND_AUTH_AGENT],
        env: { V20_MOCK_VARIANT: 'authfail' },
        cwd: process.cwd(),
        kind: 'codex',
      }),
      (err) => err.detail?.authRequired === true && Array.isArray(err.detail?.authMethods) && err.detail.authMethods.length === 2,
    )

    // Pure buildRuntimePayload check
    const rt = buildRuntimePayload({
      configOptions: [{ id: 'thought_level', category: 'thought_level', currentValue: 'low', options: [{ value: 'low', name: 'Low' }] }],
    })
    assert.equal(rt.thoughtLevel, 'Low')
    assert.equal(rt.currentThoughtLevel, 'low')
  })
})

describe('V20 In-Session Agent Switching & One-Shot Handoff Context', () => {
  it('switches engine in-place preserving sessionId, records handoff metadata, and injects pendingHandoffContext once', async () => {
    const root = makeTmp('v20-handoff-')
    const bindingStore = createBindingStore({ bindingsPath: join(root, 'bindings.json') })
    await bindingStore.set({
      sessionId: 'fleet-acp-claude-1',
      paneId: 'acp:claude-1',
      runtime: 'acp',
      engine: 'acp',
      presetId: 'claude-acp',
      agentKind: 'claude',
      cwd: root,
      workspacePath: root,
      title: 'Auth Refactor',
      running: true,
      status: 'idle',
    })

    const dispatchedPrompts = []
    const mockAcp = {
      historyDir: join(root, 'hist'),
      getSessionFrames: () => [
        { role: 'user', text: 'Refactor login middleware' },
        { role: 'assistant', text: 'I updated auth.js and left tests pending.' },
      ],
      start: async (opts) => ({
        id: 'acp:codex-9',
        paneId: 'acp:codex-9',
        agentKind: 'codex',
        kind: 'codex',
        cwd: opts.cwd,
        title: opts.title,
      }),
      act: async (req) => {
        dispatchedPrompts.push(req)
        return { ok: true }
      },
    }

    const res = await switchBridgedSessionEngine({
      sessionId: 'fleet-acp-claude-1',
      engine: 'acp',
      presetId: 'codex-acp',
      mode: 'handoff',
      acp: mockAcp,
      bindingStore,
    })

    assert.equal(res.ok, true)
    assert.equal(res.switched, true)
    assert.equal(res.inPlace, true)
    assert.equal(res.sessionId, 'fleet-acp-claude-1')
    assert.equal(res.paneId, 'acp:codex-9')
    assert.equal(res.handoff.from.label, 'Claude Code')
    assert.equal(res.handoff.to.label, 'Codex')
    assert.equal(res.handoff.contextTurns, 1)
    assert.ok(res.binding.pendingHandoffContext.includes('Refactor login middleware'))

    // Verify FleetBridgedAgent consumes pendingHandoffContext ONCE on first prompt
    const appended = []
    const mockSession = {
      id: 'fleet-acp-claude-1',
      cwd: root,
      append: async (type, data) => { appended.push({ type, data }) },
      snapshotEvents: () => [],
    }
    const agent = new FleetBridgedAgent({
      session: mockSession,
      binding: res.binding,
      acp: mockAcp,
      bindingStore,
    })

    await agent.send({ role: 'user', content: [{ type: 'text', text: '你能不能把活儿续上继续做？' }] })
    await agent.send({ role: 'user', content: [{ type: 'text', text: '下一步跑测试' }] })

    const waitDeadline = Date.now() + 2000
    while (Date.now() < waitDeadline && dispatchedPrompts.length < 2) {
      await new Promise((r) => setTimeout(r, 15))
    }

    assert.equal(dispatchedPrompts.length, 2)
    assert.ok(dispatchedPrompts[0].text.includes('[Agent Handoff Context from Claude Code'))
    assert.ok(dispatchedPrompts[0].text.includes('你能不能把活儿续上继续做？'))
    // Second prompt MUST NOT repeat handoff context
    assert.equal(dispatchedPrompts[1].text.includes('[Agent Handoff Context'), false)
    assert.equal(dispatchedPrompts[1].text, '下一步跑测试')

    // buildHandoffSummary pure check
    const empty = buildHandoffSummary({ frames: [] })
    assert.equal(empty.contextText, '')
    assert.equal(empty.contextTurns, 0)
  })
})

describe('V20 AgentTranscript Pure Helpers', () => {
  it('formats durations, middle-ellipsizes paths, summarizes tool groups, and groups transcript blocks cleanly', async () => {
    const built = build(['--entry', join(ROOT, 'src/fleet/agent-transcript.jsx'), '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    const react = permissiveReact()
    const seeds = {
      react,
      'react/jsx-runtime': { jsx: react.createElement, jsxs: react.createElement, Fragment: react.Fragment },
    }
    const mod = simulateLoader(built.code, seeds, { fileName: 'agent-transcript.js' }).plugin

    assert.equal(mod.formatDurationCompact(15), '15 毫秒')
    assert.equal(mod.formatDurationCompact(4320), '4.3 秒')
    assert.equal(mod.formatDurationCompact(43000), '43 秒')
    assert.equal(mod.compactMiddlePath('/srv/workspace/project/scratchpad/unify/blue-2.md', 36), '.../scratchpad/unify/blue-2.md')

    const summary = mod.summarizeToolGroup([
      { toolCategory: 'read', durationMs: 15 },
      { toolCategory: 'read', durationMs: 11 },
      { toolCategory: 'run', durationMs: 4300 },
    ])
    assert.equal(summary.summary, '查看了 2 个文件，运行了 1 条命令')
    assert.equal(summary.stepCount, 3)
    assert.equal(summary.totalMs, 4326)

    const blocks = mod.groupTranscriptBlocks([
      { kind: 'handoff', from: { kind: 'claude', label: 'Claude Code' }, to: { kind: 'codex', label: 'Codex' }, contextTurns: 2 },
      { role: 'user', text: '继续做' },
      { kind: 'tool_call', toolCallId: 'c1', verb: 'read', path: 'a.js', toolCategory: 'read' },
      { kind: 'tool_result', toolCallId: 'c1', verb: 'read', path: 'a.js', toolCategory: 'read', durationMs: 12 },
      { kind: 'tool_result', toolCallId: 'c2', verb: 'exec', toolName: 'npm test', toolCategory: 'run', durationMs: 2100 },
      { kind: 'plan', plan: [{ content: 'Finish S5a', status: 'in_progress' }, { content: 'Clean worktree', status: 'pending' }] },
      { kind: 'thinking', text: 'Checking files...', durationMs: 3000 },
      { role: 'assistant', text: 'All done.' },
    ])

    assert.deepEqual(
      [...blocks.map((b) => b.type)],
      ['handoff', 'user', 'tool-group', 'steps', 'thinking', 'assistant'],
    )
    assert.equal(blocks[2].steps.length, 2)
    assert.equal(blocks[2].steps[0].durationMs, 12)
    assert.equal(blocks[3].entries.length, 2)
  })
})
