import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildExpandedPrompt,
  computeAutoFitMetrics,
  detectMentionTrigger,
  detectSlashTrigger,
  filterSlashCommands,
  formatDurationCompact,
  formatTokensCompact,
  getSlashCommands,
  measureDisplayCols,
  rankMentionFiles,
  shouldFoldPaste,
  summarizePaste,
} from '../src/fleet/composer-helpers.js'

describe('detectSlashTrigger & getSlashCommands', () => {
  it('detects `/` at start of input, after leading whitespace, and at new line starts', () => {
    assert.deepEqual(detectSlashTrigger('/', 1), { start: 0, end: 1, query: '' })
    assert.deepEqual(detectSlashTrigger('/diff', 5), { start: 0, end: 5, query: 'diff' })
    assert.deepEqual(detectSlashTrigger('   /grill-me', 12), { start: 3, end: 12, query: 'grill-me' })
    assert.deepEqual(detectSlashTrigger('first line\n  /tu', 16), { start: 13, end: 16, query: 'tu' })
    assert.deepEqual(detectSlashTrigger('/compact extra', 5), { start: 0, end: 5, query: 'comp' })
  })

  it('ignores mid-line slashes, file paths, double slashes, and trailing spaces', () => {
    assert.equal(detectSlashTrigger('check /diff', 11), null)
    assert.equal(detectSlashTrigger('/src/fleet', 10), null)
    assert.equal(detectSlashTrigger('//comment', 9), null)
    assert.equal(detectSlashTrigger('/diff now', 9), null)
    assert.equal(detectSlashTrigger('', 0), null)
    assert.equal(detectSlashTrigger(null, 0), null)
  })

  it('returns fleet instant commands and agent-kind-specific native commands', () => {
    const agy = getSlashCommands('agy')
    assert.deepEqual(agy.fleet.map((c) => c.label), ['/diff', '/tui', '/checks', '/handoff', '/interrupt', '/compact'])
    assert.deepEqual(agy.native.map((c) => c.label), ['/plan', '/swarm', '/goal', '/grill-me', '/compact'])

    assert.deepEqual(getSlashCommands('antigravity').native.map((c) => c.label), ['/plan', '/swarm', '/goal', '/grill-me', '/compact'])
    assert.deepEqual(getSlashCommands('claude').native.map((c) => c.label), ['/plan', '/compact', '/clear', '/cost', '/review'])
    assert.deepEqual(getSlashCommands('codex').native.map((c) => c.label), ['/review', '/compact', '/model', '/status'])
    assert.deepEqual(getSlashCommands('pi').native.map((c) => c.label), ['/compact', '/model', '/clear'])
    assert.deepEqual(getSlashCommands('unknown').native.map((c) => c.label), ['/compact', '/clear'])
    assert.deepEqual(getSlashCommands(null).native.map((c) => c.label), ['/compact', '/clear'])
  })

  it('filters slash commands across fleet and native groups', () => {
    const filtered = filterSlashCommands('agy', 'gr')
    assert.equal(filtered.fleet.length, 0)
    assert.deepEqual(filtered.native.map((c) => c.cmd), ['grill-me'])
  })
})

describe('detectMentionTrigger & rankMentionFiles', () => {
  it('detects `@` mentions cleanly while ignoring email addresses', () => {
    assert.deepEqual(detectMentionTrigger('@diff', 5), { start: 0, end: 5, query: 'diff' })
    assert.deepEqual(detectMentionTrigger('please check @src/fl', 20), { start: 13, end: 20, query: 'src/fl' })
    assert.deepEqual(detectMentionTrigger('请看（@git', 7), { start: 3, end: 7, query: 'git' })
    assert.equal(detectMentionTrigger('contact user@example.com', 24), null)
    assert.equal(detectMentionTrigger('@diff more', 10), null)
  })

  it('ranks modified files first, then basename prefix > path prefix > substring > fuzzy match', () => {
    const files = [
      { path: 'docs/c_o_m_p_guide.md', modified: false },
      { path: 'src/other/my-comp-util.js', modified: false },
      { path: 'comp/nested/index.js', modified: false },
      { path: 'src/fleet/composer.jsx', modified: false },
      { path: 'lib/deep/unmodified_fuzzy_cmp.js', modified: true },
      { path: 'src/fleet/composer-dock.jsx', modified: true },
    ]

    const ranked = rankMentionFiles(files, 'comp')
    assert.deepEqual(
      ranked.map((r) => r.path),
      [
        'src/fleet/composer-dock.jsx', // modified + basename prefix
        'src/fleet/composer.jsx', // unmodified + basename prefix
        'comp/nested/index.js', // unmodified + path prefix
        'src/other/my-comp-util.js', // unmodified + substring
        'docs/c_o_m_p_guide.md', // unmodified + fuzzy
      ],
    )
    assert.equal(ranked[0].dir, 'src/fleet')
    assert.equal(ranked[0].name, 'composer-dock.jsx')
    assert.equal(ranked[0].modified, true)
    assert.ok(ranked[0].score > ranked[1].score)
    assert.ok(ranked[1].score > ranked[2].score)
    assert.ok(ranked[2].score > ranked[3].score)
    assert.ok(ranked[3].score > ranked[4].score)

    // Verify modified fuzzy file still outranks unmodified basename prefix
    const rankedCmp = rankMentionFiles(files, 'cmp')
    assert.equal(rankedCmp[0].modified, true)
    assert.equal(rankedCmp[1].modified, true)
    assert.equal(rankedCmp[2].modified, false)

    // Verify empty query lists modified first and handles plain string paths
    const emptyQueryRanked = rankMentionFiles(['z.js', { path: 'a.js', modified: true }, 'b.js'], '')
    assert.deepEqual(emptyQueryRanked.map((r) => r.path), ['a.js', 'b.js', 'z.js'])
    assert.equal(emptyQueryRanked[0].dir, '')
    assert.equal(emptyQueryRanked[0].name, 'a.js')
  })
})

describe('Smart Paste Folding & buildExpandedPrompt', () => {
  it('folds paste when lines >= 8 or length >= 600 and summarizes cleanly', () => {
    const sevenLines = Array.from({ length: 7 }, (_, i) => `line ${i + 1}`).join('\n')
    const eightLines = Array.from({ length: 8 }, (_, i) => `line ${i + 1}`).join('\n')
    const longSingleLine = 'x'.repeat(600)
    const shortSingleLine = 'x'.repeat(599)

    assert.equal(shouldFoldPaste(sevenLines), false)
    assert.equal(shouldFoldPaste(eightLines), true)
    assert.equal(shouldFoldPaste(shortSingleLine), false)
    assert.equal(shouldFoldPaste(longSingleLine), true)
    assert.equal(shouldFoldPaste(''), false)

    const summary = summarizePaste(`\n  first meaningful line   with spaces  \n${eightLines}`)
    assert.equal(summary.lines, 10)
    assert.ok(summary.chars > 50)
    assert.equal(summary.preview, 'first meaningful line with spaces')
  })

  it('expands @file, @agent, @git, @worktree, @checks, @context, and paste chips cleanly', async () => {
    const fakeFetch = async (url) => {
      if (url.includes('/plugin/fleet/git')) {
        return {
          ok: true,
          async json() {
            return {
              ok: true,
              isGit: true,
              branch: 'feat/v5',
              ahead: 2,
              behind: 0,
              commits: [{ sha: 'abc1234567', subject: 'add adaptive tui' }],
              files: [{ status: 'M', path: 'src/fleet/composer.jsx' }],
              diff: '@@ -1 +1 @@\n-old\n+new',
            }
          },
        }
      }
      if (url.includes('/plugin/fleet/worktrees')) {
        return {
          ok: true,
          async json() {
            return {
              ok: true,
              worktrees: [
                { path: '/tmp/demo/repo', branch: 'main', head: '1111111', bare: false },
                { path: '/tmp/demo/repo-wt', branch: 'feat/v5', head: '2222222', bare: false },
              ],
            }
          },
        }
      }
      return { ok: false, async json() { return null } }
    }

    const pane = {
      id: 'w1:p1',
      summary: 'running tests',
      checks: { gate: 'passed', steps: [{ name: 'unit', status: 'passed', summary: 'ok' }] },
    }
    const chips = [
      { id: 'file:src/a.js', kind: 'file', path: 'src/a.js', modified: true },
      { id: 'ctx:git', kind: 'git', label: '@git' },
      { id: 'ctx:worktree', kind: 'worktree', label: '@worktree' },
      { id: 'ctx:checks', kind: 'checks', label: '@checks' },
      { id: 'agent:w1:p2', kind: 'agent', paneId: 'w1:p2', label: '@reviewer', status: 'idle', summary: 'ready' },
      { id: 'paste:1', kind: 'paste', text: 'line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8' },
    ]

    const out = await buildExpandedPrompt('请检查这些改动', chips, { pane, fetchImpl: fakeFetch })
    assert.match(out, /<attached_files>[\s\S]*- src\/a\.js \(modified\)/)
    assert.match(out, /<git branch="feat\/v5" status="dirty \(1 files\)" ahead="2" behind="0">/)
    assert.match(out, /abc1234 add adaptive tui/)
    assert.match(out, /<worktrees count="2">[\s\S]*\/tmp\/demo\/repo-wt \[feat\/v5\] @2222222/)
    assert.match(out, /<checks gate="passed">[\s\S]*- unit: passed/)
    assert.match(out, /<mentioned_agents>[\s\S]*- @reviewer \(pane=w1:p2, status=idle\): ready/)
    assert.match(out, /<pasted_snippet lines="8"/)
    assert.ok(out.endsWith('请检查这些改动'))
  })
})

describe('Adaptive TUI Auto-Fit & CJK column measurement', () => {
  it('measures ASCII, ANSI-colored, box-drawing, and double-width CJK display columns accurately', () => {
    assert.equal(measureDisplayCols('hello world'), 11)
    assert.equal(measureDisplayCols('\u001b[1;36mhello\u001b[0m'), 5)
    assert.equal(measureDisplayCols('中文测试'), 8) // 4 CJK chars * 2 cols
    assert.equal(measureDisplayCols('│ 状态: 运行中 │'), 16) // 2 box chars(1) + 4 spaces(1) + 1 colon(1) + 5 CJK(2) - wait: │(1) ' '(1) 状(2) 态(2) :(1) ' '(1) 运(2) 行(2) 中(2) ' '(1) │(1) = 16
    assert.equal(measureDisplayCols('short\n这是一个较长的行ABC'), 19) // 8*2 + 3 = 19
  })

  it('scales font smoothly between minFont and maxFont without horizontal clipping', () => {
    // Narrow 420px pane with 100 cols -> clamps at minFont=9.5 and marks clipped=true
    const narrow = computeAutoFitMetrics({ containerWidth: 420, containerHeight: 500, cols: 100, rows: 32 })
    assert.equal(narrow.fontSize, 9.5)
    assert.equal(narrow.clipped, true)
    assert.equal(narrow.cols, 100)
    assert.equal(narrow.rows, 32)

    // Medium 760px pane with 118 cols -> smooth fit with zero horizontal clipping
    const medium = computeAutoFitMetrics({ containerWidth: 760, containerHeight: 620, cols: 118, rows: 38 })
    assert.ok(medium.fontSize >= 9.5 && medium.fontSize <= 14.5)
    assert.equal(medium.clipped, false)
    assert.ok(medium.fontSize * 0.6 * 118 <= 760)

    // Wide 1440px pane with 118 cols -> clamps at maxFont=14.5, clipped=false
    const wide = computeAutoFitMetrics({ containerWidth: 1440, containerHeight: 900, cols: 118, rows: 38 })
    assert.equal(wide.fontSize, 14.5)
    assert.equal(wide.clipped, false)
    assert.ok(wide.scale > 1.15)
  })
})

describe('Compact token & duration formatters', () => {
  it('formats tokens cleanly (`1.4M`, `250K`, `820`, `0`)', () => {
    assert.equal(formatTokensCompact(0), '0')
    assert.equal(formatTokensCompact(-5), '0')
    assert.equal(formatTokensCompact(820), '820')
    assert.equal(formatTokensCompact(1500), '1.5K')
    assert.equal(formatTokensCompact(54_000), '54K')
    assert.equal(formatTokensCompact(250_000), '250K')
    assert.equal(formatTokensCompact(1_400_000), '1.4M')
    assert.equal(formatTokensCompact(2_000_000), '2M')
  })

  it('formats durations cleanly across ms, seconds, minutes, and hours', () => {
    assert.equal(formatDurationCompact(0), '0ms')
    assert.equal(formatDurationCompact(420), '420ms')
    assert.equal(formatDurationCompact(1500), '1.5s')
    assert.equal(formatDurationCompact(12_400), '12s')
    assert.equal(formatDurationCompact(135_000), '2m 15s')
    assert.equal(formatDurationCompact(120_000), '2m')
    assert.equal(formatDurationCompact(3_900_000), '1h 5m')
  })
})
