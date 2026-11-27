import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { loadContract, validateDef } from '../lib/fleet/schema.js'
import { readFrames } from '../lib/transcripts/index.js'
import { cleanAgyUserInput, describeAgyCallObject } from '../lib/transcripts/agy.js'
import {
  extractRuntimeFromRecords,
  formatModelDisplay,
  parseRuntimeFromFooter,
  readConfinedSwarmPlan,
} from '../lib/fleet/runtime-status.js'
import { PaneMetricsEngine, computeMetricsFromRecords } from '../lib/fleet/pane-metrics.js'
import {
  PaneNameStore,
  SessionBriefEngine,
  cleanPromptTitle,
  extractSessionTitle,
  extractTaskBrief,
  isGenericTitle,
} from '../lib/fleet/session-brief.js'
import { DEFAULT_COALESCE_MS, TerminalBridge } from '../lib/fleet/terminal-bridge.js'
import { inspectFileContext, inspectGit, runGitAction } from '../lib/fleet/git-inspector.js'
import { startFakeHerdr } from './helpers/fake-herdr.js'
import { createWorld } from './helpers/wire.js'
import { HerdrClient, HerdrError } from '../lib/herdr/protocol.js'
import { HerdrState } from '../lib/herdr/state.js'
import { FleetStore } from '../lib/fleet/store.js'

const DEMO_CWD = '/tmp/demo/projects/v7-backend'
const contract = loadContract()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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
  fs.writeFileSync(filePath, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
  return filePath
}

function assertContractFrames(result, kind = 'agy') {
  assert.equal(result.status, 'ok')
  for (const frame of result.frames) {
    assert.deepEqual(
      validateDef(contract, 'Frame', frame).errors,
      [],
      `frame ${JSON.stringify(frame).slice(0, 200)} must satisfy contract`,
    )
  }
  const { status, ...rest } = result
  const response = { ok: true, paneId: 'w1:p1', source: 'transcript', reason: null, agentKind: kind, ...rest }
  assert.deepEqual(validateDef(contract, 'FramesResponse', response).errors, [])
}

async function waitFor(predicate, { timeoutMs = 1500, stepMs = 12 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await sleep(stepMs)
  }
  assert.ok(predicate(), 'timed out waiting for condition')
}

/* ============================================================================ 1. runtime-status.js */

describe('V7 runtime-status.js: model display, footer parsing, record extraction, confined swarm plan', () => {
  it('formatModelDisplay formats raw model IDs and extracts effort levels accurately', () => {
    assert.deepEqual(formatModelDisplay('gemini-4-neon-xhigh'), { model: 'Gemini 4 Neon', effort: 'xhigh' })
    assert.deepEqual(formatModelDisplay('claude-opus-4-5'), { model: 'Claude Opus 4.5', effort: null })
    assert.deepEqual(formatModelDisplay('gpt-5.4-codex-high'), { model: 'GPT-5.4 Codex', effort: 'high' })
    assert.deepEqual(formatModelDisplay('anthropic/claude-sonnet-4-5-20250929'), { model: 'Claude Sonnet 4.5', effort: null })
    assert.deepEqual(formatModelDisplay('claude-opus-4-6[1m]'), { model: 'Claude Opus 4.6 [1M]', effort: null })
    assert.deepEqual(formatModelDisplay('google/gemini-2.5-pro-medium'), { model: 'Gemini 2.5 Pro', effort: 'medium' })
    assert.deepEqual(formatModelDisplay('o4-mini'), { model: 'o4 Mini', effort: null })
    assert.deepEqual(formatModelDisplay('deepseek-r1'), { model: 'DeepSeek R1', effort: null })
    assert.deepEqual(formatModelDisplay('Gemini 4 Neon (Medium)'), { model: 'Gemini 4 Neon', effort: 'medium' })
    assert.deepEqual(formatModelDisplay(''), { model: null, effort: null })
    assert.deepEqual(formatModelDisplay(null), { model: null, effort: null })
  })

  it('parseRuntimeFromFooter parses agy, claude, codex, and pi footers and ignores Swarm/prose chrome', () => {
    const agyAuto = parseRuntimeFromFooter('\u001b[2mauto · Orchestrator · Gemini 4 Neon · xhigh\u001b[0m')
    assert.deepEqual(agyAuto, {
      mode: 'auto',
      profile: 'Orchestrator',
      model: 'Gemini 4 Neon',
      effort: 'xhigh',
      raw: 'auto · Orchestrator · Gemini 4 Neon · xhigh',
    })

    const agyPlanWithHints = parseRuntimeFromFooter([
      '● Swarm(dsh-fleet V7: polish)  Done · 104 posts · alt+s board · alt+x dismiss',
      'esc to cancel    plan · Gemini 4 Neon · xhigh',
    ].join('\n'))
    assert.equal(agyPlanWithHints.mode, 'plan')
    assert.equal(agyPlanWithHints.profile, null)
    assert.equal(agyPlanWithHints.model, 'Gemini 4 Neon')
    assert.equal(agyPlanWithHints.effort, 'xhigh')

    const claudeBypass = parseRuntimeFromFooter('bypass permissions · Claude Opus 4.5 · high')
    assert.equal(claudeBypass.mode, 'bypass')
    assert.equal(claudeBypass.model, 'Claude Opus 4.5')
    assert.equal(claudeBypass.effort, 'high')

    const codexBar = parseRuntimeFromFooter('gpt-5.4-codex · high')
    assert.equal(codexBar.mode, null)
    assert.equal(codexBar.model, 'GPT-5.4 Codex')
    assert.equal(codexBar.effort, 'high')

    const piBar = parseRuntimeFromFooter('pi · claude-sonnet-4-5')
    assert.equal(piBar.profile, 'pi')
    assert.equal(piBar.model, 'Claude Sonnet 4.5')

    // Ordinary prose or Swarm-only line returns null
    assert.equal(parseRuntimeFromFooter('Hello world · just a separator'), null)
    assert.equal(parseRuntimeFromFooter('● Swarm(V7) Done · 104 posts'), null)
  })

  it('extractRuntimeFromRecords reads latest model/mode/profile/effort across all 4 agent kinds', () => {
    const agyRuntime = extractRuntimeFromRecords([
      {
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\n/plan\n</USER_REQUEST>\n<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 4 Neon (Medium).\n</USER_SETTINGS_CHANGE>',
      },
      { type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', mode: 'auto', profile: 'Orchestrator' },
    ], 'agy')
    assert.deepEqual(agyRuntime, {
      mode: 'auto',
      profile: 'Orchestrator',
      model: 'Gemini 4 Neon',
      modelId: 'gemini-4-neon-xhigh',
      effort: 'xhigh',
    })

    const claudeRuntime = extractRuntimeFromRecords([
      { type: 'permission-mode', permissionMode: 'plan' },
      { type: 'assistant', message: { model: 'claude-opus-4-5', content: [] } },
    ], 'claude')
    assert.deepEqual(claudeRuntime, {
      mode: 'plan',
      profile: null,
      model: 'Claude Opus 4.5',
      modelId: 'claude-opus-4-5',
      effort: null,
    })

    const codexRuntime = extractRuntimeFromRecords([
      {
        type: 'turn_context',
        payload: { model: 'gpt-5.4-codex', approval_policy: 'never', reasoning_effort: 'high' },
      },
    ], 'codex')
    assert.deepEqual(codexRuntime, {
      mode: 'bypass',
      profile: null,
      model: 'GPT-5.4 Codex',
      modelId: 'gpt-5.4-codex',
      effort: 'high',
    })

    const piRuntime = extractRuntimeFromRecords([
      { type: 'model_change', modelId: 'deepseek-r1' },
      { type: 'thinking_level_change', thinkingLevel: 'high' },
    ], 'pi')
    assert.deepEqual(piRuntime, {
      mode: null,
      profile: null,
      model: 'DeepSeek R1',
      modelId: 'deepseek-r1',
      effort: 'high',
    })
  })

  it('readConfinedSwarmPlan reads valid plan.json and strictly rejects outside paths & escaping symlinks', () => {
    const home = makeTempDir('v7-swarm-home-')
    const outside = makeTempDir('v7-swarm-outside-')

    const brainA = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'conv-a')
    const transcriptA = writeJsonl(path.join(brainA, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'USER_INPUT', content: 'hi' },
    ])
    const planA = path.join(brainA, '.system_generated', 'swarm', 'plan.json')
    fs.mkdirSync(path.dirname(planA), { recursive: true })
    fs.writeFileSync(planA, JSON.stringify({
      goal: { title: 'Ship V7', line: 'Clean transcripts & fast TUI' },
      tasks: { worker1: 'Backend core', worker2: 'UI polish' },
      threads: [{ id: 't1', title: 'Core', goal: 'Build core', tasks: ['worker1'] }],
    }), 'utf8')

    const parsed = readConfinedSwarmPlan(transcriptA, { home })
    assert.deepEqual(parsed, {
      goal: { title: 'Ship V7', line: 'Clean transcripts & fast TUI' },
      tasks: { worker1: 'Backend core', worker2: 'UI polish' },
      threads: [{ id: 't1', title: 'Core', goal: 'Build core', tasks: ['worker1'] }],
    })

    // Symlinked plan.json pointing outside brain root is refused!
    const secretPlan = path.join(outside, 'plan.json')
    fs.writeFileSync(secretPlan, JSON.stringify({ goal: 'SECRET_OUTSIDE' }), 'utf8')
    const brainB = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'conv-b')
    const transcriptB = writeJsonl(path.join(brainB, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'USER_INPUT', content: 'hi' },
    ])
    const planLinkB = path.join(brainB, '.system_generated', 'swarm', 'plan.json')
    fs.mkdirSync(path.dirname(planLinkB), { recursive: true })
    fs.symlinkSync(secretPlan, planLinkB)
    assert.equal(readConfinedSwarmPlan(transcriptB, { home }), null)

    // Cross-brain symlink (conv-c -> conv-a) is also refused!
    const brainC = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'conv-c')
    const transcriptC = writeJsonl(path.join(brainC, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'USER_INPUT', content: 'hi' },
    ])
    const planLinkC = path.join(brainC, '.system_generated', 'swarm', 'plan.json')
    fs.mkdirSync(path.dirname(planLinkC), { recursive: true })
    fs.symlinkSync(planA, planLinkC)
    assert.equal(readConfinedSwarmPlan(transcriptC, { home }), null)

    // Outside transcript path & traversal are refused!
    assert.equal(readConfinedSwarmPlan(path.join(outside, 'transcript.jsonl'), { home }), null)
    assert.equal(readConfinedSwarmPlan(`${brainA}/../../outside/transcript.jsonl`, { home }), null)
    assert.equal(readConfinedSwarmPlan('relative/path.jsonl', { home }), null)
  })
})

/* ============================================================================ 2. agy & multi-agent transcripts */

describe('V7 agy & multi-agent transcript overhaul', () => {
  it('unwraps USER_REQUEST, strips XML boilerplate, emits CONTEXT_SUMMARY & CHECKPOINT compaction frames, pairs GENERIC results sequentially, and formats Swarm calls', async () => {
    const home = makeTempDir('v7-agy-tx-')
    const file = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'sess-v7', '.system_generated', 'logs', 'transcript.jsonl')

    const records = [
      {
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-11-27T04:00:00Z',
        content: [
          '<CONTEXT_SUMMARY>',
          'Previous milestone: V6 landed cleanly with 1004 tests.',
          '</CONTEXT_SUMMARY>',
          '<USER_REQUEST>',
          '/plan Overhaul agy transcript rendering',
          '</USER_REQUEST>',
          '<USER_REQUEST>',
          'Also fix terminal cursor flicker',
          '</USER_REQUEST>',
          '<ADDITIONAL_METADATA>',
          'The current local time is: 2026-11-27T12:00:00+08:00.',
          '<PLAN>Very verbose internal planning instructions...</PLAN>',
          '<SKILL>Very verbose skill docs...</SKILL>',
          '</ADDITIONAL_METADATA>',
          '<USER_SETTINGS_CHANGE>Model changed</USER_SETTINGS_CHANGE>',
        ].join('\n'),
      },
      {
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-27T04:00:01Z',
        model: 'gemini-4-neon-xhigh',
        output_tokens: 180,
        thinking: 'Let us inspect files and spawn a swarm worker.',
        content: 'Starting V7 backend updates.',
        tool_calls: [
          { name: 'read_file', args: { Path: '"/tmp/demo/lib/transcripts/agy.js"' } },
          { name: 'run_command', args: { CommandLine: '"node --test test/transcripts.test.mjs"', WaitMsBeforeAsync: '5000' } },
          { name: 'swarm', args: { action: '"title"', title: '"dsh-fleet V7"' } },
          { name: 'swarm', args: { action: '"add"', name: '"v7-verifier"', workspace: '"share"', brief: '"Verify all changes"' } },
          { name: 'post_message', args: { text: '"@coordinator [done] all green"' } },
          { name: 'read_board', args: { since: '105' } },
          { name: 'swarm_wait', args: { since: '106', mentions_only: 'true' } },
          { name: 'invoke_subagent', args: { name: '"auditor"', prompt: '"check hard rules"' } },
          { name: 'update_steps', args: { steps: '[{"title":"Step 1","status":"done"},{"title":"Step 2","status":"in_progress"},{"title":"Step 3","status":"pending"}]' } },
        ],
      },
      // Native GENERIC results WITHOUT call_id -> paired sequentially!
      {
        step_index: 2,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-11-27T04:00:01.250Z',
        content: 'Created At: 2026-11-27T12:00:01+08:00\nCompleted At: 2026-11-27T12:00:01.320+08:00\nShowing lines 1-50 of 50\n1: // file',
      },
      {
        step_index: 3,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-11-27T04:00:03.500Z',
        content: 'Command exited with code 1.\n\nCommand output:\nAssertionError: failed',
      },
      {
        step_index: 4,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-11-27T04:00:04.000Z',
        content: 'Title updated.',
      },
      {
        step_index: 5,
        source: 'SYSTEM',
        type: 'CHECKPOINT',
        status: 'DONE',
        created_at: '2026-11-27T04:10:00Z',
        input_tokens: 31948,
        cache_read_tokens: 498019,
        output_tokens: 6983,
        content: [
          '# Resuming from a compaction',
          '',
          'You are continuing work on the task described above, but you have lost access to the full conversation history, and need to resume work efficiently using the progress summary below:',
          '',
          'This summary was generated at 2026-11-27T12:10:00+08:00.',
          '# Progress',
          '- Completed parser rewrite.',
        ].join('\n'),
      },
    ]

    writeJsonl(file, records)
    const res = await readFrames({
      kind: 'agy',
      session: { value: file },
      cwd: DEMO_CWD,
      home,
    })
    assertContractFrames(res, 'agy')
    assert.equal(res.unknownFrames, 0)

    // Frame 0: compaction system frame from <CONTEXT_SUMMARY> BEFORE clean user message!
    assert.equal(res.frames[0].kind, 'text')
    assert.equal(res.frames[0].role, 'system')
    assert.ok(res.frames[0].text.startsWith('[[compaction|title=上下文已压缩]]\n'))
    assert.ok(res.frames[0].text.includes('V6 landed cleanly'))

    // Frame 1: clean user message with both USER_REQUEST blocks, preserved /plan, ZERO XML boilerplate!
    assert.equal(res.frames[1].kind, 'text')
    assert.equal(res.frames[1].role, 'user')
    assert.equal(res.frames[1].text, '/plan Overhaul agy transcript rendering\n\nAlso fix terminal cursor flicker')
    assert.ok(!res.frames[1].text.includes('ADDITIONAL_METADATA'))
    assert.ok(!res.frames[1].text.includes('SKILL'))
    assert.ok(!res.frames[1].text.includes('PLAN'))

    // Frame 2: reasoning, Frame 3: assistant text, Frame 4: work with paired GENERIC results & readable Swarm objects
    assert.equal(res.frames[2].kind, 'reasoning')
    assert.equal(res.frames[3].kind, 'text')
    assert.equal(res.frames[3].role, 'assistant')

    const work = res.frames[4]
    assert.equal(work.kind, 'work')
    assert.equal(work.rows.length, 9)

    // Row 0: read_file paired with GENERIC #1 (Created At -> Completed At = 320ms, ok)
    assert.equal(work.rows[0].verb, 'read_file')
    assert.equal(work.rows[0].object, '/tmp/demo/lib/transcripts/agy.js')
    assert.equal(work.rows[0].outcome, 'ok')
    assert.equal(work.rows[0].ms, 320)

    // Row 1: run_command paired with GENERIC #2 (created_at 04:00:03.500 - 04:00:01.000 = 2500ms, exit code 1 -> error)
    assert.equal(work.rows[1].verb, 'run_command')
    assert.equal(work.rows[1].object, 'node --test test/transcripts.test.mjs')
    assert.equal(work.rows[1].outcome, 'error')
    assert.equal(work.rows[1].ms, 2500)

    // Row 2: swarm title paired with GENERIC #3 (ok, 3000ms)
    assert.equal(work.rows[2].verb, 'swarm')
    assert.equal(work.rows[2].object, 'title: dsh-fleet V7')
    assert.equal(work.rows[2].outcome, 'ok')
    assert.equal(work.rows[2].ms, 3000)

    // Rows 3..8: readable Swarm / Subagent / Steps labels (pending outcome null)
    assert.equal(work.rows[3].object, 'add v7-verifier (share)')
    assert.equal(work.rows[4].object, 'post: @coordinator [done] all green')
    assert.equal(work.rows[5].object, 'since #105')
    assert.equal(work.rows[6].object, 'wait mentions (since #106)')
    assert.equal(work.rows[7].object, 'auditor: check hard rules')
    assert.equal(work.rows[8].object, '3 steps updated')
    assert.equal(work.rows[8].outcome, null)

    // Frame 5: CHECKPOINT structured compaction frame with token stats & cleaned summary
    const cp = res.frames[5]
    assert.equal(cp.kind, 'text')
    assert.equal(cp.role, 'system')
    assert.ok(cp.text.startsWith('[[compaction|title=上下文已压缩|in=31948|cache=498019|out=6983]]\n'))
    assert.ok(cp.text.includes('Completed parser rewrite.'))
    assert.ok(!cp.text.includes('# Resuming from a compaction'))
  })

  it('cleanAgyUserInput and describeAgyCallObject handle edge cases cleanly', () => {
    const cleaned = cleanAgyUserInput('<SYSTEM_MESSAGE>ping</SYSTEM_MESSAGE>')
    assert.deepEqual(cleaned, { text: '', summaries: [] })

    const harnessSys = cleanAgyUserInput(
      'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\nReminder: work efficiently.\n</SYSTEM_MESSAGE>',
    )
    assert.deepEqual(harnessSys, { text: '', summaries: [] })

    const truncated = cleanAgyUserInput('Fix bug\n<ADDITIONAL_METADATA>unclosed truncated tail...')
    assert.equal(truncated.text, 'Fix bug')

    assert.equal(describeAgyCallObject('swarm', { action: 'kill', name: 'helper-1' }), 'kill helper-1')
    assert.equal(describeAgyCallObject('swarm', { action: 'model', name: 'w1', model: 'gemini-4' }), 'model w1 → gemini-4')
    assert.equal(describeAgyCallObject('read_board', { status: true }), 'board status')
    assert.equal(describeAgyCallObject('read_board', { seqs: [101, 105] }), 'seqs #101, #105')
  })

  it('emits unified compaction frames for rich claude, codex, and pi compaction records', async () => {
    const home = makeTempDir('v7-multi-compact-')

    // Claude rich compact_boundary + isCompactSummary user record
    const claudeDir = path.join(home, '.claude', 'projects', DEMO_CWD.replace(/[^A-Za-z0-9]/g, '-'))
    const claudeFile = writeJsonl(path.join(claudeDir, '11111111-1111-4111-8111-111111111111.jsonl'), [
      {
        type: 'system',
        subtype: 'compact_boundary',
        timestamp: '2026-11-27T05:00:00Z',
        sessionId: 'c1',
        compactMetadata: { trigger: 'auto', preTokens: 165000 },
        content: 'Conversation compacted',
      },
      {
        type: 'user',
        isCompactSummary: true,
        timestamp: '2026-11-27T05:00:01Z',
        sessionId: 'c1',
        message: { role: 'user', content: 'Summary of earlier refactoring steps.' },
      },
    ])
    const claudeRes = await readFrames({ kind: 'claude', session: { value: claudeFile }, cwd: DEMO_CWD, home })
    assertContractFrames(claudeRes, 'claude')
    assert.equal(claudeRes.frames[0].text, '[[compaction|title=上下文已压缩|before=165000|trigger=auto]]')
    assert.equal(claudeRes.frames[1].text, '[[compaction|title=上下文已压缩]]\nSummary of earlier refactoring steps.')

    // Codex event_msg.context_compacted + top-level compaction
    const codexFile = writeJsonl(
      path.join(home, '.codex', 'sessions', '2026', '11', '27', 'rollout-2026-11-27T05-00-00-22222222-2222-4222-8222-222222222222.jsonl'),
      [
        { timestamp: '2026-11-27T05:00:00Z', type: 'session_meta', payload: { id: 'codex-c', cwd: DEMO_CWD } },
        { timestamp: '2026-11-27T05:00:02Z', type: 'event_msg', payload: { type: 'context_compacted', tokens_before: 180000, tokens_after: 24000, summary: 'Kept key diffs.' } },
        { timestamp: '2026-11-27T05:00:03Z', type: 'compaction', payload: { summary: 'Second compact pass.' } },
      ],
    )
    const codexRes = await readFrames({ kind: 'codex', session: { value: codexFile }, cwd: DEMO_CWD, home })
    assertContractFrames(codexRes, 'codex')
    assert.equal(codexRes.frames[1].text, '[[compaction|title=上下文已压缩|before=180000|after=24000]]\nKept key diffs.')
    assert.equal(codexRes.frames[2].text, '[[compaction|title=上下文已压缩]]\nSecond compact pass.')

    // Pi rich compaction (tokensAfter) & branch_summary
    const piDir = path.join(home, '.pi', 'agent', 'sessions', `--${DEMO_CWD.replace(/^\//, '').replace(/\//g, '-')}--`)
    const piFile = writeJsonl(path.join(piDir, '2026-11-27T05-00-00-000Z_33333333-3333-4333-8333-333333333333.jsonl'), [
      { type: 'session', id: 'pi-c', cwd: DEMO_CWD, timestamp: '2026-11-27T05:00:00Z' },
      { type: 'compaction', id: 'c1', tokensBefore: 90000, tokensAfter: 14000, summary: 'Trimmed tool logs.' },
      { type: 'branch_summary', id: 'b1', summary: 'Branched from main investigation.' },
    ])
    const piRes = await readFrames({ kind: 'pi', session: { value: piFile }, cwd: DEMO_CWD, home })
    assertContractFrames(piRes, 'pi')
    assert.equal(piRes.frames[1].text, '[[compaction|title=上下文已压缩|before=90000|after=14000]]\nTrimmed tool logs.')
    assert.equal(piRes.frames[2].text, '[[compaction|title=上下文已压缩|kind=branch]]\nBranched from main investigation.')
  })
})

/* ============================================================================ 3. pane-metrics.js V7 */

describe('V7 pane-metrics.js: runtime & swarm enrichment', () => {
  it('enriches agy getPaneMetrics with runtime + confined swarm plan & tool stats, and sets swarm: null for non-agy', async () => {
    const home = makeTempDir('v7-metrics-home-')
    const brainDir = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'brain-v7')
    const agyFile = writeJsonl(path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl'), [
      { step_index: 0, type: 'USER_INPUT', created_at: '2026-11-27T06:00:00Z', content: '<USER_REQUEST>\n/swarm Ship V7\n</USER_REQUEST>' },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-27T06:00:01Z',
        model: 'gemini-4-neon-xhigh',
        mode: 'auto',
        profile: 'Orchestrator',
        input_tokens: 4000,
        cache_read_tokens: 16000,
        output_tokens: 200,
        tool_calls: [
          { name: 'swarm', args: { action: '"title"', title: '"V7 Ship"' } },
          { name: 'swarm', args: { action: '"add"', name: '"worker-a"', workspace: '"share"', brief: '"Backend"' } },
          { name: 'post_message', args: { text: '"@worker-a go"' } },
        ],
      },
      { step_index: 2, type: 'GENERIC', created_at: '2026-11-27T06:00:01.200Z', content: 'ok' },
    ])

    const planPath = path.join(brainDir, '.system_generated', 'swarm', 'plan.json')
    fs.mkdirSync(path.dirname(planPath), { recursive: true })
    fs.writeFileSync(planPath, JSON.stringify({
      goal: { title: 'Ship V7', line: 'All 4 tracks in parallel' },
      tasks: { 'worker-a': 'Backend core', 'worker-b': 'Frontend UI' },
      threads: [{ id: 't1', title: 'Track 1', goal: 'Deliver backend', tasks: ['worker-a'] }],
    }), 'utf8')

    const engine = new PaneMetricsEngine({ home })
    const res = await engine.getPaneMetrics({
      id: 'w1:agy',
      cwd: DEMO_CWD,
      agent: { kind: 'agy', name: 'coordinator' },
      session: { value: agyFile },
    })

    assert.equal(res.available, true)
    assert.deepEqual(res.runtime, {
      mode: 'auto',
      profile: 'Orchestrator',
      model: 'Gemini 4 Neon',
      modelId: 'gemini-4-neon-xhigh',
      effort: 'xhigh',
    })
    assert.deepEqual(res.swarm, {
      goal: { title: 'Ship V7', line: 'All 4 tracks in parallel' },
      tasks: { 'worker-a': 'Backend core', 'worker-b': 'Frontend UI' },
      threads: [{ id: 't1', title: 'Track 1', goal: 'Deliver backend', tasks: ['worker-a'] }],
      workerCount: 2,
      postCount: 1,
      active: true,
    })
    // Sequential GENERIC pairing populated toolMs (200ms)
    assert.equal(res.activity.toolMs, 200)

    // Updating plan.json refreshes swarm on next poll even when transcript.jsonl is unchanged!
    await sleep(15)
    fs.writeFileSync(planPath, JSON.stringify({
      goal: { title: 'Ship V7 Updated', line: 'Wave 2' },
      tasks: { 'worker-a': 'Backend core', 'worker-b': 'Frontend UI', 'worker-c': 'Integrator' },
      threads: [],
    }), 'utf8')
    const updated = await engine.getPaneMetrics({
      id: 'w1:agy',
      cwd: DEMO_CWD,
      agent: { kind: 'agy', name: 'coordinator' },
      session: { value: agyFile },
    })
    assert.equal(updated.swarm.goal.title, 'Ship V7 Updated')
    assert.equal(updated.swarm.workerCount, 3)

    // Non-agy pane returns runtime and swarm: null
    const claudeMetrics = computeMetricsFromRecords([
      { type: 'permission-mode', permissionMode: 'auto' },
      {
        type: 'assistant',
        uuid: 'a1',
        message: { id: 'm1', model: 'claude-opus-4-5', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 100, output_tokens: 20 } },
      },
    ], { kind: 'claude' })
    assert.deepEqual(claudeMetrics.runtime, {
      mode: 'auto',
      profile: null,
      model: 'Claude Opus 4.5',
      modelId: 'claude-opus-4-5',
      effort: null,
    })
    assert.equal(claudeMetrics.swarm, null)
  })
})

/* ============================================================================ 4. session-brief.js & PaneNameStore */

describe('V7 session-brief.js: aggressive prompt unwrapping & PaneNameStore', () => {
  it('unwraps agy XML shells, skips bare /plan step 0, strips CONTEXT_SUMMARY, and produces crisp titles', async () => {
    // Bare /plan inside USER_REQUEST + huge ADDITIONAL_METADATA/PLAN yields empty string so step 1 is picked!
    assert.equal(
      cleanPromptTitle('<USER_REQUEST>\n/plan\n</USER_REQUEST>\n<ADDITIONAL_METADATA><PLAN>Huge instructions...</PLAN></ADDITIONAL_METADATA>'),
      '',
    )
    assert.equal(
      cleanPromptTitle('<CONTEXT_SUMMARY>Old summary</CONTEXT_SUMMARY>\n<USER_REQUEST>\n/swarm 设计 V7 极简工作台\n</USER_REQUEST>\n<SKILL>Verbose skill</SKILL>'),
      '设计 V7 极简工作台',
    )
    assert.equal(
      cleanPromptTitle('[[compaction|title=上下文已压缩]]\nLong summary text'),
      '',
    )
    assert.equal(
      extractTaskBrief({
        latestUserPrompt: '<USER_REQUEST>\n/goal 构建低延迟 TUI 桥接\n</USER_REQUEST>\n<ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>',
        currentTool: 'Edit lib/fleet/terminal-bridge.js',
      }),
      '构建低延迟 TUI 桥接 · Edit lib/fleet/terminal-bridge.js',
    )

    // Full SessionBriefEngine test with PaneNameStore priority
    const home = makeTempDir('v7-brief-home-')
    const namesFile = path.join(home, '.dsh', 'fleet', 'pane-names.json')
    const agyFile = writeJsonl(
      path.join(home, '.gemini', 'antigravity-cli', 'brain', 'brief-1', '.system_generated', 'logs', 'transcript.jsonl'),
      [
        {
          type: 'USER_INPUT',
          created_at: '2026-11-27T07:00:00Z',
          content: '<USER_REQUEST>\n/plan\n</USER_REQUEST>\n<ADDITIONAL_METADATA><PLAN>Ignore me</PLAN></ADDITIONAL_METADATA>',
        },
        {
          type: 'USER_INPUT',
          created_at: '2026-11-27T07:00:10Z',
          content: '<USER_REQUEST>\n/plan 打造极速 Agy 会话渲染与终端\n</USER_REQUEST>\n<ADDITIONAL_METADATA>Local time</ADDITIONAL_METADATA>',
        },
        {
          type: 'CHECKPOINT',
          created_at: '2026-11-27T07:05:00Z',
          content: '# Resuming from a compaction\nShould never hijack title',
        },
      ],
    )

    const nameStore = new PaneNameStore({ file: namesFile })
    const engine = new SessionBriefEngine({
      home,
      paneNameStore: nameStore,
      gitRunner: async () => ({ branch: 'main', worktree: 'v7-repo', dirtyCount: 0 }),
    })

    const pane = {
      id: 'w1:p7',
      title: 'agy',
      cwd: DEMO_CWD,
      revision: 1,
      status: 'working',
      agent: { kind: 'agy' },
      agentSession: { value: agyFile },
    }

    const initial = await engine.refreshPane(pane)
    assert.equal(initial.sessionTitle, '打造极速 Agy 会话渲染与终端')

    // Setting custom name in PaneNameStore immediately overrides both getCachedBrief and refreshPane
    nameStore.set('w1:p7', 'V7 后端主控台')
    assert.equal(engine.getCachedBrief('w1:p7').sessionTitle, 'V7 后端主控台')
    const renamed = await engine.refreshPane(pane)
    assert.equal(renamed.sessionTitle, 'V7 后端主控台')

    // Raw agent CLI invocation flags are treated as generic so real transcript titles win
    assert.equal(isGenericTitle('agy --conversation=104bba11-fedb-4073-a636-a2a56b3d484c'), true)
    assert.equal(isGenericTitle('agy --dangerously-skip-permissions'), true)
    assert.equal(isGenericTitle('claude --resume abc123'), true)

    // Custom title beats explicit pane.label in extractSessionTitle
    assert.equal(
      extractSessionTitle({ customTitle: 'My Custom Name', label: 'Herdr Label', firstUserPrompt: 'Prompt' }),
      'My Custom Name',
    )

    // Deleting custom name reverts to transcript title cleanly
    assert.equal(nameStore.delete('w1:p7'), true)
    assert.equal(nameStore.delete('w1:p7'), false)
    assert.equal(engine.getCachedBrief('w1:p7').sessionTitle, '打造极速 Agy 会话渲染与终端')
    const reverted = await engine.refreshPane(pane)
    assert.equal(reverted.sessionTitle, '打造极速 Agy 会话渲染与终端')
  })

  it('PaneNameStore persists atomically, reloads across instances, validates bounds, and survives corrupt JSON', () => {
    const dir = makeTempDir('v7-name-store-')
    const file = path.join(dir, 'pane-names.json')
    const s1 = new PaneNameStore({ file })
    assert.deepEqual(s1.all(), {})
    assert.equal(s1.get('w1:p1'), null)

    assert.equal(s1.set('w1:p1', '  Alpha Agent  '), 'Alpha Agent')
    assert.equal(s1.set('m:air:w2:p3', 'Remote Worker'), 'Remote Worker')
    assert.deepEqual(s1.all(), { 'm:air:w2:p3': 'Remote Worker', 'w1:p1': 'Alpha Agent' })

    // Reload from disk via fresh instance
    const s2 = new PaneNameStore({ file })
    assert.equal(s2.get('w1:p1'), 'Alpha Agent')
    assert.equal(s2.get('m:air:w2:p3'), 'Remote Worker')

    // Rejects invalid paneId / title
    assert.throws(() => s1.set('', 'ok'), TypeError)
    assert.throws(() => s1.set('w1:p1', '   '), TypeError)
    assert.throws(() => s1.set('w1:p1', 'a'.repeat(81)), TypeError)
    assert.throws(() => s1.set('w1:p1', 'bad\nline'), TypeError)

    // Corrupt JSON on disk leaves last good values intact without crashing
    fs.writeFileSync(file, '{not valid json', 'utf8')
    assert.equal(s2.get('w1:p1'), 'Alpha Agent')
  })
})

/* ============================================================================ 5. terminal-bridge.js V7 */

describe('V7 terminal-bridge.js: 16ms coalesce, dual post-input fast refresh, and renamePane', () => {
  async function setupBridgeStack({ policy = 'all' } = {}) {
    const world = createWorld()
    world.addWorkspace({ id: 'ws-1', label: 'demo' })
    world.addTab('ws-1', { id: 'tab-1', label: 'main' })
    world.addPane('tab-1', {
      id: 'pane-agent',
      cwd: DEMO_CWD,
      agent: { kind: 'agy', name: 'worker', status: 'working' },
      screen: 'initial',
      revision: 1,
    })
    world.addPane('tab-1', {
      id: 'pane-shell',
      cwd: DEMO_CWD,
      agent: null,
      screen: '$ ',
      revision: 1,
    })

    const fake = await startFakeHerdr({ world })
    const tmpDir = makeTempDir('v7-bridge-')
    const store = new FleetStore({ file: path.join(tmpDir, 'store.json'), maxStaleMs: 0 })
    store.setPolicy(policy)
    const client = new HerdrClient({ socketPath: fake.socketPath, timeoutMs: 1500 })
    const state = new HerdrState(client, { pollIntervalMs: 60_000, coalesceMs: 10 })
    await state.refresh()

    const cleanup = async () => {
      state.stop()
      client.close()
      await fake.close()
    }
    return { world, fake, store, client, state, agent: world.pane('pane-agent'), shell: world.pane('pane-shell'), cleanup }
  }

  it('uses 16ms default coalesce and triggers dual post-input fast refresh (20ms + 75ms) on writeInput & sendKeys', async () => {
    assert.equal(DEFAULT_COALESCE_MS, 16)

    const stack = await setupBridgeStack()
    // Long poll interval (5000ms) proves the echo arrives via the 20ms+75ms fast pulse, NOT the poll loop!
    const bridge = new TerminalBridge({
      client: stack.client,
      state: stack.state,
      store: stack.store,
      pollIntervalMs: 5000,
    })

    try {
      const frames = []
      const unsub = bridge.subscribeScreen(stack.agent.id, (f) => frames.push(f))
      await waitFor(() => frames.length >= 1)
      assert.equal(frames[0].text, 'initial')

      // Simulate pane updating right after writeInput -> 20ms/75ms pulse catches it well before 5000ms poll!
      const tStart = Date.now()
      await bridge.writeInput(stack.agent.id, 'hello')
      stack.world.setScreen(stack.agent.id, 'echo: hello')
      await waitFor(() => frames.some((f) => f.text === 'echo: hello'), { timeoutMs: 400 })
      const elapsed1 = Date.now() - tStart
      assert.ok(elapsed1 < 400, `expected fast refresh echo, took ${elapsed1}ms`)

      // sendKeys also triggers dual pulse: update screen 35ms later -> caught by the 75ms second pulse!
      const tStart2 = Date.now()
      await bridge.sendKeys(stack.agent.id, ['enter'])
      setTimeout(() => {
        stack.world.setScreen(stack.agent.id, 'after-enter')
      }, 35)
      await waitFor(() => frames.some((f) => f.text === 'after-enter'), { timeoutMs: 400 })
      const elapsed2 = Date.now() - tStart2
      assert.ok(elapsed2 < 400, `expected 75ms follow pulse echo, took ${elapsed2}ms`)

      unsub()
    } finally {
      bridge.stop()
      await stack.cleanup()
    }
  })

  it('renamePane validates title, enforces write policy & remote readOnly, handles Herdr schemas & unknown_method, and never logs title', async () => {
    const stack = await setupBridgeStack()
    const logs = []
    let remoteReadOnly = true
    const remoteCalls = []
    const remoteClient = {
      async request(method, params) {
        remoteCalls.push({ method, params })
        if (method === 'pane.rename' && params.name !== undefined) {
          throw new HerdrError('expected title field', { method, code: 'invalid_params' })
        }
        return { type: 'ok' }
      },
    }

    const bridge = new TerminalBridge({
      client: stack.client,
      state: stack.state,
      store: stack.store,
      log: (entry) => logs.push(entry),
      resolveClient: (paneId) => (
        paneId.startsWith('m:air:')
          ? { client: remoteClient, rawPaneId: paneId.slice('m:air:'.length), readOnly: remoteReadOnly }
          : null
      ),
    })

    try {
      // Validation errors
      await assert.rejects(() => bridge.renamePane(stack.agent.id, ''), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.renamePane(stack.agent.id, '   '), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.renamePane(stack.agent.id, 'x'.repeat(81)), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.renamePane(stack.agent.id, 'line1\nline2'), { reason: 'invalid-request' })

      // Non-agent shell refused
      await assert.rejects(() => bridge.renamePane(stack.shell.id, 'Shell Title'), { reason: 'not-an-agent' })

      // Local Herdr pane.rename succeeds with `{ pane_id, name }`
      stack.fake.handle('pane.rename', (params) => ({ type: 'pane_renamed', pane_id: params.pane_id, name: params.name }))
      const res1 = await bridge.renamePane(stack.agent.id, '  My Secret Pane Title  ')
      assert.deepEqual(res1, { ok: true, paneId: stack.agent.id, title: 'My Secret Pane Title', applied: true })
      assert.deepEqual(stack.fake.requestsOf('pane.rename')[0].params, {
        pane_id: stack.agent.id,
        name: 'My Secret Pane Title',
      })
      // Never log title text
      assert.ok(!JSON.stringify(logs).includes('My Secret Pane Title'))

      // Remote readOnly guard blocks rename
      await assert.rejects(() => bridge.renamePane('m:air:w1:p2', 'Remote Rename'), { reason: 'policy-denied' })
      assert.equal(remoteCalls.length, 0)

      // Remote unlocked: retries `{ pane_id, title }` gracefully after `invalid_params` on `{ pane_id, name }`
      remoteReadOnly = false
      const res2 = await bridge.renamePane('m:air:w1:p2', 'Remote Renamed')
      assert.deepEqual(res2, { ok: true, paneId: 'm:air:w1:p2', title: 'Remote Renamed', applied: true })
      assert.deepEqual(remoteCalls, [
        { method: 'pane.rename', params: { pane_id: 'w1:p2', name: 'Remote Renamed' } },
        { method: 'pane.rename', params: { pane_id: 'w1:p2', title: 'Remote Renamed' } },
      ])

      // Graceful fallback when Herdr doesn't implement pane.rename (unknown_method)
      stack.fake.handle('pane.rename', () => {
        throw new HerdrError('unsupported', { method: 'pane.rename', code: 'unknown_method' })
      })
      const res3 = await bridge.renamePane(stack.agent.id, 'Fallback Title')
      assert.deepEqual(res3, { ok: true, paneId: stack.agent.id, title: 'Fallback Title', applied: false })

      // Local write policy read-only blocks rename
      stack.store.setPolicy('read-only')
      await assert.rejects(() => bridge.renamePane(stack.agent.id, 'Blocked'), { reason: 'policy-denied' })
    } finally {
      bridge.stop()
      await stack.cleanup()
    }
  })
})

/* ============================================================================ 6. git-inspector.js V7 */

describe('V7 git-inspector.js: inspectFileContext & stage-all / unstage-all', () => {
  function initRepo() {
    const repoDir = makeTempDir('v7-git-ctx-')
    const git = (...args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', stdio: 'pipe' })
    git('init', '-b', 'main')
    git('config', 'user.email', 'dev@example.com')
    git('config', 'user.name', 'Dev')
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true })
    const body = Array.from({ length: 260 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
    fs.writeFileSync(path.join(repoDir, 'src', 'long.js'), body, 'utf8')
    fs.writeFileSync(path.join(repoDir, 'src', 'bin.dat'), Buffer.from([0x89, 0x50, 0x00, 0x4e]))
    git('add', 'src/long.js')
    git('commit', '-m', 'init')
    return { repoDir, git }
  }

  it('inspectFileContext reads confined slices, caps at 200 lines, and blocks escaping paths & symlinks', async () => {
    const { repoDir } = initRepo()
    const outsideDir = makeTempDir('v7-git-outside-')
    const secretFile = path.join(outsideDir, 'secret.txt')
    fs.writeFileSync(secretFile, 'TOP_SECRET\n', 'utf8')
    fs.symlinkSync(secretFile, path.join(repoDir, 'escape-link.txt'))

    // Normal slice
    const slice = await inspectFileContext(repoDir, 'src/long.js', { start: 10, end: 15 })
    assert.equal(slice.ok, true)
    assert.equal(slice.file, 'src/long.js')
    assert.equal(slice.start, 10)
    assert.equal(slice.end, 15)
    assert.equal(slice.totalLines, 260)
    assert.deepEqual(slice.lines, [
      { line: 10, text: 'line 10' },
      { line: 11, text: 'line 11' },
      { line: 12, text: 'line 12' },
      { line: 13, text: 'line 13' },
      { line: 14, text: 'line 14' },
      { line: 15, text: 'line 15' },
    ])

    // Cap at 200 lines even when caller asks for 1..500
    const capped = await inspectFileContext(repoDir, 'src/long.js', { start: 1, end: 500 })
    assert.equal(capped.ok, true)
    assert.equal(capped.start, 1)
    assert.equal(capped.end, 200)
    assert.equal(capped.totalLines, 260)
    assert.equal(capped.lines.length, 200)

    // Beyond EOF returns empty lines gracefully
    const beyond = await inspectFileContext(repoDir, 'src/long.js', { start: 300, end: 320 })
    assert.equal(beyond.ok, true)
    assert.deepEqual(beyond.lines, [])

    // Binary file rejected
    const binRes = await inspectFileContext(repoDir, 'src/bin.dat', { start: 1, end: 10 })
    assert.equal(binRes.ok, false)
    assert.equal(binRes.error, 'binary-file')

    // Confinement: traversal, escaping symlink, absolute path, directory, non-git dir
    assert.equal((await inspectFileContext(repoDir, '../secret.txt')).error, 'path-outside-repo')
    assert.equal((await inspectFileContext(repoDir, 'escape-link.txt')).error, 'path-outside-repo')
    assert.equal((await inspectFileContext(repoDir, '/etc/hosts')).error, 'invalid-path')
    assert.equal((await inspectFileContext(repoDir, 'src')).error, 'path-is-directory')
    assert.equal((await inspectFileContext(outsideDir, 'secret.txt')).error, 'not-a-git-repo')
  })

  it('runGitAction supports stage-all and unstage-all (including unborn HEAD)', async () => {
    const { repoDir } = initRepo()
    fs.writeFileSync(path.join(repoDir, 'src', 'long.js'), 'changed\n', 'utf8')
    fs.writeFileSync(path.join(repoDir, 'src', 'new.js'), 'export const x = 1\n', 'utf8')

    // stage-all stages both modified & untracked files
    const stAll = await runGitAction(repoDir, { action: 'stage-all' })
    assert.deepEqual(stAll, { ok: true, action: 'stage-all', file: null })
    const stagedView = await inspectGit(repoDir, { base: 'staged' })
    const stagedPaths = stagedView.files.map((f) => f.path).sort()
    assert.ok(stagedPaths.includes('src/long.js'))
    assert.ok(stagedPaths.includes('src/new.js'))

    // unstage-all unstages everything cleanly
    const unAll = await runGitAction(repoDir, { action: 'unstage-all' })
    assert.deepEqual(unAll, { ok: true, action: 'unstage-all', file: null })
    const afterUnstage = await inspectGit(repoDir, { base: 'staged' })
    assert.equal(afterUnstage.files.length, 0)

    // Unborn HEAD repo: stage-all then unstage-all works without failing on missing HEAD
    const freshRepo = makeTempDir('v7-git-unborn-')
    execFileSync('git', ['init', '-b', 'main'], { cwd: freshRepo, stdio: 'pipe' })
    fs.writeFileSync(path.join(freshRepo, 'hello.txt'), 'hi\n', 'utf8')
    assert.equal((await runGitAction(freshRepo, { action: 'stage-all' })).ok, true)
    assert.equal((await runGitAction(freshRepo, { action: 'unstage-all' })).ok, true)
    const freshStaged = await inspectGit(freshRepo, { base: 'staged' })
    assert.equal(freshStaged.files.length, 0)
  })
})
