import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzeToolFrame,
  extractFilePathsFromText,
  extractRelativeFromFileUrl,
  extractRuntimeFooter,
  extractSingleRelativeFilePath,
  mergeRuntimeInfo,
  normalizeSwarmData,
  parseCompactionSystemText,
  parseScreenDigest,
  tokenizeCodeLine,
} from '../src/fleet/screen-digest.js'

describe('extractRuntimeFooter', () => {
  it('parses agy runtime footer with mode, profile, model, and effort', () => {
    const ansi = '\u001b[2mauto · Orchestrator · Gemini 4 Neon · xhigh\u001b[0m'
    const res = extractRuntimeFooter(ansi)
    assert.deepEqual(res.runtime, {
      mode: 'auto',
      profile: 'Orchestrator',
      model: 'Gemini 4 Neon',
      effort: 'xhigh',
      raw: 'auto · Orchestrator · Gemini 4 Neon · xhigh',
    })
    assert.equal(res.swarm, null)
    assert.equal(res.liveActivity, null)
  })

  it('parses esc to cancel + plan mode runtime footer without leaking shortcut chrome', () => {
    const res = extractRuntimeFooter('esc to cancel    plan · Gemini 4 Neon · xhigh')
    assert.deepEqual(res.runtime, {
      mode: 'plan',
      profile: null,
      model: 'Gemini 4 Neon',
      effort: 'xhigh',
      raw: 'esc to cancel    plan · Gemini 4 Neon · xhigh',
    })
  })

  it('parses claude, codex, and pi runtime footers accurately', () => {
    const claude = extractRuntimeFooter('bypass · Claude Opus 4.5')
    assert.equal(claude.runtime.mode, 'bypass')
    assert.equal(claude.runtime.model, 'Claude Opus 4.5')
    assert.equal(claude.runtime.effort, null)

    const claudeSpaced = extractRuntimeFooter('▸▸ bypass permissions on (shift+tab to cycle)   Claude Opus 4.5')
    assert.equal(claudeSpaced.runtime.mode, 'bypass')
    assert.equal(claudeSpaced.runtime.model, 'Claude Opus 4.5')

    const codex = extractRuntimeFooter('gpt-5-codex · high')
    assert.equal(codex.runtime.mode, null)
    assert.equal(codex.runtime.model, 'gpt-5-codex')
    assert.equal(codex.runtime.effort, 'high')

    const pi = extractRuntimeFooter('pi · claude-sonnet')
    assert.equal(pi.runtime.profile, 'pi')
    assert.equal(pi.runtime.model, 'claude-sonnet')
  })

  it('parses Swarm status bar and live spinner / thought activity lines', () => {
    const screen = [
      '已完成所有后端改造，开始验证单测。',
      '○ Thought for 53.1s (verifying diff hunks)',
      '⣯ Running command... 7s',
      '● Swarm(dsh-fleet V6: full stack)  Done · 104 posts · alt+s board · alt+x dismiss',
      'auto · Orchestrator · Gemini 4 Neon · xhigh',
    ].join('\n')

    const res = extractRuntimeFooter(screen)
    assert.deepEqual(res.swarm, {
      title: 'dsh-fleet V6: full stack',
      state: 'Done',
      posts: 104,
      raw: '● Swarm(dsh-fleet V6: full stack)  Done · 104 posts · alt+s board · alt+x dismiss',
    })
    assert.deepEqual(res.liveActivity, {
      label: 'Running command',
      elapsed: '7s',
      raw: '⣯ Running command... 7s',
    })
    assert.equal(res.runtime.mode, 'auto')
    assert.equal(res.runtime.profile, 'Orchestrator')
    assert.equal(res.runtime.model, 'Gemini 4 Neon')
    assert.equal(res.runtime.effort, 'xhigh')

    // Thought activity fallback when no active spinner is present
    const thoughtOnly = extractRuntimeFooter('○ Thought for 53.1s (analyzing screen)\nplan · Gemini 4 Neon · high')
    assert.deepEqual(thoughtOnly.liveActivity, {
      label: 'Thought (analyzing screen)',
      elapsed: '53.1s',
      raw: '○ Thought for 53.1s (analyzing screen)',
    })
  })

  it('parses wide >160-col agy footers with subagents and Claude permission bars', () => {
    const wideAgy = `? for shortcuts${' '.repeat(110)}plan · Gemini 4 Neon · xhigh · 1 subagent(s)`
    const res = extractRuntimeFooter(wideAgy)
    assert.equal(res.runtime?.mode, 'plan')
    assert.equal(res.runtime?.model, 'Gemini 4 Neon')
    assert.equal(res.runtime?.effort, 'xhigh')

    const wideAuto = `? for shortcuts${' '.repeat(112)}auto · Orchestrator · Gemini 4 Neon · xhigh`
    const resAuto = extractRuntimeFooter(wideAuto)
    assert.equal(resAuto.runtime?.mode, 'auto')
    assert.equal(resAuto.runtime?.profile, 'Orchestrator')
    assert.equal(resAuto.runtime?.model, 'Gemini 4 Neon')
    assert.equal(resAuto.runtime?.effort, 'xhigh')

    const claudePerm = extractRuntimeFooter('  ⏵⏵ bypass permissions on')
    assert.equal(claudePerm.runtime?.mode, 'bypass')
  })

  it('does not falsely match ordinary prose containing middle dots', () => {
    const res = extractRuntimeFooter('已完成改动 · 共 3 个文件 · 全部测试通过。')
    assert.equal(res.runtime, null)
    assert.equal(res.swarm, null)
    assert.equal(res.liveActivity, null)
  })
})

describe('parseScreenDigest V7 zero-leakage filtering', () => {
  it('filters all runtime bars, swarm bars, tips, shortcut chrome, live spinners, and empty prompts', () => {
    const screen = [
      '> /plan 清理底部状态栏泄漏',
      '▸ Thought for 12s',
      '• Read src/fleet/screen-digest.js',
      '… 7 more actions (read_file, grep_search) (ctrl+o to expand) …',
      '已经完成屏幕解析升级。',
      '⣯ Running command... 7s',
      '● Swarm(dsh-fleet V6: full stack)  Done · 104 posts · alt+s board · alt+x dismiss',
      '──────────────────────────',
      '> ',
      '❯',
      '└ Tip: press shift+tab to toggle plan mode',
      'esc to cancel    plan · Gemini 4 Neon · xhigh',
      'auto · Orchestrator · Gemini 4 Neon · xhigh',
      '? for shortcuts',
    ].join('\n')

    const blocks = parseScreenDigest(screen)
    assert.deepEqual(
      blocks.map((b) => ({ kind: b.kind, subkind: b.subkind })),
      [
        { kind: 'prompt', subkind: undefined },
        { kind: 'thought', subkind: undefined },
        { kind: 'tool', subkind: undefined },
        { kind: 'meta', subkind: 'collapsed-actions' },
        { kind: 'text', subkind: undefined },
      ],
    )
    assert.equal(blocks[0].body, '/plan 清理底部状态栏泄漏')
    assert.equal(blocks[3].body, '… 7 more actions (read_file, grep_search)')
    assert.equal(blocks[4].body, '已经完成屏幕解析升级。')

    const joined = blocks.map((b) => `${b.title || ''} ${b.body}`).join('\n')
    assert.equal(joined.includes('Gemini 4 Neon'), false)
    assert.equal(joined.includes('Orchestrator'), false)
    assert.equal(joined.includes('alt+s board'), false)
    assert.equal(joined.includes('esc to cancel'), false)
    assert.equal(joined.includes('Tip:'), false)
    assert.equal(joined.includes('Running command'), false)
  })
})

describe('parseCompactionSystemText', () => {
  it('parses structured V7 compaction markers with token and turn stats', () => {
    const structured = [
      '[[compaction|title=上下文已压缩|in=332000|cache=280000|out=32000]]',
      '### 核心进展',
      '- 完成后端协议重构',
    ].join('\n')

    const parsed = parseCompactionSystemText(structured)
    assert.ok(parsed)
    assert.equal(parsed.isCompaction, true)
    assert.equal(parsed.title, '上下文已压缩')
    assert.deepEqual(parsed.stats, ['输入 332K', '缓存 280K', '输出 32K'])
    assert.match(parsed.summary, /完成后端协议重构/)

    const beforeAfter = parseCompactionSystemText('[[compaction|turns=10|before=332000|after=32000]]\nSummary text')
    assert.ok(beforeAfter)
    assert.deepEqual(beforeAfter.stats, ['概括 10 轮历史', '332K → 32K'])
    assert.equal(beforeAfter.summary, 'Summary text')
  })

  it('parses legacy Context compacted and Resuming from a compaction formats', () => {
    const legacyPlain = parseCompactionSystemText('Context compacted')
    assert.ok(legacyPlain)
    assert.equal(legacyPlain.isCompaction, true)
    assert.equal(legacyPlain.title, '上下文已压缩')
    assert.equal(legacyPlain.summary, '')

    const resume = parseCompactionSystemText('# Resuming from a compaction\n\nKept active plan state.')
    assert.ok(resume)
    assert.equal(resume.isCompaction, true)
    assert.equal(resume.summary, 'Kept active plan state.')

    assert.equal(parseCompactionSystemText('Normal system message'), null)
    assert.equal(parseCompactionSystemText(''), null)
  })
})

describe('V7 chat rendering helpers (runtime merge, swarm normalizer, tool coalescing, file links, syntax)', () => {
  it('merges live screen footer runtime info with transcript metadata', () => {
    const merged = mergeRuntimeInfo(
      { mode: 'plan', profile: 'Orchestrator', model: 'Gemini 4 Neon', effort: 'xhigh', raw: 'plan · Orchestrator · Gemini 4 Neon · xhigh' },
      { mode: 'auto', model: 'Gemini 4 Neon', modelId: 'gemini-4-neon-xhigh', effort: 'high' },
    )
    assert.deepEqual(merged, {
      mode: 'plan',
      modeTone: 'info',
      profile: 'Orchestrator',
      model: 'Gemini 4 Neon',
      modelId: 'gemini-4-neon-xhigh',
      effort: 'xhigh',
      raw: 'plan · Orchestrator · Gemini 4 Neon · xhigh',
    })

    const autoTone = mergeRuntimeInfo({ mode: 'auto', model: 'Claude Opus 4.5' }, null)
    assert.equal(autoTone.modeTone, 'success')
    const bypassTone = mergeRuntimeInfo({ mode: 'bypass', model: 'Claude Opus 4.5' }, null)
    assert.equal(bypassTone.modeTone, 'warn')
    assert.equal(mergeRuntimeInfo(null, null), null)
  })

  it('normalizes Swarm plan.json and screen-parsed Swarm objects into a unified structure', () => {
    const fromPlan = normalizeSwarmData({
      goal: 'dsh-fleet V7 Overhaul',
      active: true,
      postCount: 24,
      tasks: [
        { title: 'Backend core', owner: 'v7-backend', status: 'done' },
        { title: 'Chat UI', owner: 'v7-ui-chat', status: 'working' },
      ],
      threads: [
        { title: 'Wave 1', goal: 'Parallel build', status: 'working', owner: 'coordinator' },
      ],
    })
    assert.equal(fromPlan.title, 'dsh-fleet V7 Overhaul')
    assert.equal(fromPlan.state, 'working')
    assert.equal(fromPlan.posts, 24)
    assert.equal(fromPlan.workers.length, 3)
    assert.equal(fromPlan.threads.length, 1)

    const fromScreen = normalizeSwarmData({
      title: 'dsh-fleet V6',
      state: 'Done',
      posts: 104,
    })
    assert.equal(fromScreen.state, 'done')
    assert.equal(fromScreen.stateLabel, '已完成')
    assert.equal(fromScreen.posts, 104)

    // Real metrics.swarm / plan.json shape: object goal + object-map tasks + string[] thread tasks
    const fromRealMetrics = normalizeSwarmData({
      goal: { title: 'Ship dsh-fleet V7 polish & cleanup', line: 'Agy render + fixed dock' },
      tasks: { monitor: 'Stall monitor', 'v7-verifier': 'Live 3082 QA' },
      threads: [{ id: 't-verify', title: 'Live QA', goal: 'Dual-theme QA', tasks: ['v7-verifier'] }],
      workerCount: 2,
      postCount: 20,
      active: true,
    })
    assert.equal(fromRealMetrics.title, 'Ship dsh-fleet V7 polish & cleanup')
    assert.equal(fromRealMetrics.state, 'working')
    assert.equal(fromRealMetrics.posts, 20)
    assert.deepEqual(fromRealMetrics.workers.map((w) => w.name), ['monitor', 'v7-verifier'])
    assert.equal(fromRealMetrics.threads.length, 1)
  })

  it('coalesces consecutive read-only tool steps, detects Swarm frames, and extracts relative file paths', () => {
    const readFrame = {
      summary: 'Read ×4',
      rows: [
        { verb: 'read_file', object: 'lib/transcripts/agy.js', outcome: 'ok', ms: 12 },
        { verb: 'read_file', object: 'src/fleet/styles.js', outcome: 'ok', ms: 18 },
        { verb: 'grep_search', object: 'src/fleet/stage.jsx', outcome: 'ok', ms: 25 },
        { verb: 'read_file', object: 'src/fleet/rich-render.jsx', outcome: 'ok', ms: 14 },
        { verb: 'read_file', object: 'src/fleet/composer-dock.jsx', outcome: 'ok', ms: 11 },
      ],
    }
    const readAnalysis = analyzeToolFrame(readFrame)
    assert.equal(readAnalysis.mode, 'explored')
    assert.equal(readAnalysis.summary, '探索 5 个文件 · agy.js, styles.js +3')
    assert.equal(readAnalysis.files.length, 5)

    const swarmFrame = {
      summary: 'swarm ×2 · post_message',
      rows: [
        { verb: 'swarm', object: 'add v6-verifier (share)', outcome: 'ok', ms: 40 },
        { verb: 'post_message', object: '@v6-verifier please verify #102', outcome: 'ok', ms: 15 },
      ],
    }
    const swarmAnalysis = analyzeToolFrame(swarmFrame)
    assert.equal(swarmAnalysis.mode, 'swarm')
    assert.match(swarmAnalysis.summary, /Swarm 协作/)
    assert.equal(swarmAnalysis.swarm.workers[0].name, 'v6-verifier')

    assert.deepEqual(
      extractFilePathsFromText('Edited src/fleet/rich-render.jsx (+42/-8) see https://example.com/a.js'),
      ['src/fleet/rich-render.jsx'],
    )
    assert.equal(extractSingleRelativeFilePath('src/fleet/stage.jsx:10-24'), 'src/fleet/stage.jsx')
    assert.equal(extractSingleRelativeFilePath('https://example.com/stage.jsx'), null)
    assert.equal(extractRelativeFromFileUrl('file:///repo/workspace/src/fleet/stage.jsx#L12-L30'), 'src/fleet/stage.jsx')
    assert.equal(extractRelativeFromFileUrl('javascript:alert(1)'), null)
  })

  it('tokenizes syntax highlights across JS, Python, JSON, CSS, and Bash', () => {
    const jsTokens = tokenizeCodeLine('export const count = 42 // items', 'js')
    assert.ok(jsTokens.some((t) => t.text === 'export' && t.kind === 'keyword'))
    assert.ok(jsTokens.some((t) => t.text === '42' && t.kind === 'number'))
    assert.ok(jsTokens.some((t) => t.text === '// items' && t.kind === 'comment'))

    const pyTokens = tokenizeCodeLine('def render(name: str): # ok', 'python')
    assert.ok(pyTokens.some((t) => t.text === 'def' && t.kind === 'keyword'))
    assert.ok(pyTokens.some((t) => t.text === '# ok' && t.kind === 'comment'))

    const jsonTokens = tokenizeCodeLine('  "model": "gemini-4-neon",', 'json')
    assert.ok(jsonTokens.some((t) => t.text === '"model"' && t.kind === 'attr'))
    assert.ok(jsonTokens.some((t) => t.text === '"gemini-4-neon"' && t.kind === 'string'))
  })
})
