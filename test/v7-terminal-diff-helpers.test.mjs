import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildDifferentialAnsiPatch,
  computeDiffOverviewMarks,
  createSerialInputQueue,
  CURSOR_STYLE_STORAGE_KEY,
  detectTuiCursorState,
  normalizeCursorStyle,
  splitAnsiLines,
  VALID_CURSOR_STYLES,
} from '../src/fleet/terminal-diff-helpers.js'

const SYNC_START = '\x1b[?2026h'
const SYNC_END = '\x1b[?2026l'

describe('V7 buildDifferentialAnsiPatch', () => {
  it('returns empty payload when frames are identical and forceFull is false', () => {
    const lines = ['line 1', 'line 2', 'line 3']
    const patch = buildDifferentialAnsiPatch(lines, ['line 1', 'line 2', 'line 3'])
    assert.equal(patch.payload, '')
    assert.equal(patch.changedRows, 0)
    assert.equal(patch.fullRedraw, false)
  })

  it('performs full synchronized redraw on initial/empty prevLines without emitting \\x1b[2J', () => {
    const next = ['header', 'body line', 'footer']
    const patch = buildDifferentialAnsiPatch([], next)
    assert.equal(patch.fullRedraw, true)
    assert.equal(patch.changedRows, 3)
    assert.ok(patch.payload.startsWith(SYNC_START))
    assert.ok(patch.payload.endsWith(SYNC_END))
    assert.ok(patch.payload.includes('\x1b[H'))
    assert.ok(patch.payload.includes('\x1b[1;1H\x1b[2Kheader'))
    assert.ok(patch.payload.includes('\x1b[2;1H\x1b[2Kbody line'))
    assert.ok(patch.payload.includes('\x1b[3;1H\x1b[2Kfooter'))
    assert.ok(patch.payload.includes('\x1b[?25l'))
    assert.ok(!patch.payload.includes('\x1b[2J'), 'must never emit jarring full-screen clear \\x1b[2J')

    const fromNull = buildDifferentialAnsiPatch(null, ['hello'])
    assert.equal(fromNull.fullRedraw, true)
    assert.equal(fromNull.changedRows, 1)
    assert.ok(fromNull.payload.includes('\x1b[1;1H\x1b[2Khello'))
  })

  it('patches ONLY changed rows when <= 70% rows change', () => {
    const prev = Array.from({ length: 10 }, (_, i) => `row-${i + 1}`)
    const next = [...prev]
    next[2] = 'row-3-updated'
    next[7] = 'row-8-updated'

    const patch = buildDifferentialAnsiPatch(prev, next)
    assert.equal(patch.fullRedraw, false)
    assert.equal(patch.changedRows, 2)
    assert.ok(patch.payload.startsWith(SYNC_START))
    assert.ok(patch.payload.endsWith(SYNC_END))
    assert.ok(patch.payload.includes('\x1b[3;1H\x1b[2Krow-3-updated'))
    assert.ok(patch.payload.includes('\x1b[8;1H\x1b[2Krow-8-updated'))
    assert.ok(!patch.payload.includes('\x1b[1;1H'), 'unchanged row 1 must not be rewritten')
    assert.ok(!patch.payload.includes('\x1b[2;1H'), 'unchanged row 2 must not be rewritten')
    assert.ok(!patch.payload.includes('\x1b[2J'))
  })

  it('switches to full redraw when > 70% rows change without \\x1b[2J', () => {
    const prev = Array.from({ length: 10 }, (_, i) => `old-${i + 1}`)
    const next = prev.map((line, i) => (i < 8 ? `new-${i + 1}` : line))

    const patch = buildDifferentialAnsiPatch(prev, next)
    assert.equal(patch.changedRows, 8)
    assert.equal(patch.fullRedraw, true)
    assert.ok(patch.payload.includes('\x1b[H'))
    assert.ok(patch.payload.includes('\x1b[10;1H\x1b[2Kold-10'))
    assert.ok(!patch.payload.includes('\x1b[2J'))
  })

  it('clears vanished trailing rows cleanly when next frame is shorter', () => {
    const prev = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']
    const next = ['r1', 'r2', 'r3', 'r4']

    const patch = buildDifferentialAnsiPatch(prev, next)
    assert.equal(patch.fullRedraw, false)
    assert.equal(patch.changedRows, 2)
    assert.ok(patch.payload.includes('\x1b[5;1H\x1b[2K'))
    assert.ok(patch.payload.includes('\x1b[6;1H\x1b[2K'))
    assert.ok(!patch.payload.includes('\x1b[1;1H'))
  })

  it('hides cursor by default or positions cursor explicitly when cursorPos is known', () => {
    const hidden = buildDifferentialAnsiPatch(['a'], ['b'], { hideCursor: true })
    assert.ok(hidden.payload.endsWith(`\x1b[?25l${SYNC_END}`))

    const positioned = buildDifferentialAnsiPatch(['a'], ['b'], {
      hideCursor: false,
      cursorPos: { row: 4, col: 15 },
    })
    assert.ok(positioned.payload.endsWith(`\x1b[4;15H\x1b[?25h${SYNC_END}`))

    // Passing cursorPos without explicit hideCursor shows & positions cursor
    const implicitShow = buildDifferentialAnsiPatch(['a'], ['b'], {
      cursorPos: { row: 2, col: 7 },
    })
    assert.ok(implicitShow.payload.endsWith(`\x1b[2;7H\x1b[?25h${SYNC_END}`))

    // Explicit hideCursor: true overrides cursorPos to prevent double-cursor ghosting
    const explicitHide = buildDifferentialAnsiPatch(['a'], ['b'], {
      hideCursor: true,
      cursorPos: { row: 2, col: 7 },
    })
    assert.ok(explicitHide.payload.endsWith(`\x1b[?25l${SYNC_END}`))
  })

  it('honors forceFull even when line contents are unchanged (e.g. after resize)', () => {
    const lines = ['top', 'bottom']
    const patch = buildDifferentialAnsiPatch(lines, lines, { forceFull: true })
    assert.equal(patch.fullRedraw, true)
    assert.equal(patch.changedRows, 0)
    assert.ok(patch.payload.includes('\x1b[H'))
    assert.ok(patch.payload.includes('\x1b[1;1H\x1b[2Ktop'))
    assert.ok(patch.payload.includes('\x1b[3;1H\x1b[J'))
    assert.ok(!patch.payload.includes('\x1b[2J'))
  })
})

describe('V7 detectTuiCursorState & cursor style normalization', () => {
  it('detects inverse-video SGR 7 cursor and hides xterm hardware cursor', () => {
    const lines = [
      'Running task...',
      '> fix bug\x1b[7m \x1b[27m',
      'auto · Orchestrator · Gemini 4 Neon · xhigh',
    ]
    const state = detectTuiCursorState(lines)
    assert.equal(state.hasInverseCursor, true)
    assert.equal(state.inverseRow, 2)
    assert.equal(state.shouldHideXtermCursor, true)
    assert.equal(state.cursorPos, null)
  })

  it('does NOT confuse 256-color index 7 (\\x1b[38;5;7m) with reverse video SGR 7', () => {
    const lines = [
      '\x1b[38;5;7mNormal white text\x1b[0m',
      '> hello',
      'plan · Gemini 4 Neon · xhigh',
    ]
    const state = detectTuiCursorState(lines)
    assert.equal(state.hasInverseCursor, false)
    assert.equal(state.promptRow, 2)
    assert.equal(state.promptCol, 8)
    assert.equal(state.shouldHideXtermCursor, false)
    assert.deepEqual(state.cursorPos, { row: 2, col: 8 })
  })

  it('locates active prompt lines with >, ❯, or box borders and CJK display widths', () => {
    const emptyPrompt = detectTuiCursorState(['output', '❯ ', 'esc to cancel'])
    assert.equal(emptyPrompt.hasInverseCursor, false)
    assert.equal(emptyPrompt.promptRow, 2)
    assert.equal(emptyPrompt.promptCol, 3)
    assert.deepEqual(emptyPrompt.cursorPos, { row: 2, col: 3 })

    const cjkPrompt = detectTuiCursorState(['│ > 你好 │'])
    assert.equal(cjkPrompt.promptRow, 1)
    // "│ > " is 4 cols, "你好" is 4 cols -> next cursor col is 9
    assert.equal(cjkPrompt.promptCol, 9)
    assert.deepEqual(cjkPrompt.cursorPos, { row: 1, col: 9 })
  })

  it('hides xterm cursor when no inverse cursor and no prompt line exist (prevents bottom-right block)', () => {
    const state = detectTuiCursorState([
      'Building bundle...',
      '1004/1004 tests passed',
      'auto · Orchestrator · Gemini 4 Neon · xhigh',
    ])
    assert.equal(state.hasInverseCursor, false)
    assert.equal(state.promptRow, null)
    assert.equal(state.shouldHideXtermCursor, true)
    assert.equal(state.cursorPos, null)
  })

  it('accepts raw ANSI string as well as line arrays and validates cursor styles', () => {
    const state = detectTuiCursorState('line1\r\n> run\r\n')
    assert.equal(state.promptRow, 2)
    assert.deepEqual(splitAnsiLines('a\r\nb\rc\r\n'), ['a', 'b\rc', ''])
    assert.equal(CURSOR_STYLE_STORAGE_KEY, 'dsh-fleet:cursor-style')
    assert.deepEqual(VALID_CURSOR_STYLES, ['bar', 'block', 'underline'])
    assert.equal(normalizeCursorStyle('BLOCK'), 'block')
    assert.equal(normalizeCursorStyle('underline'), 'underline')
    assert.equal(normalizeCursorStyle('invalid'), 'bar')
  })
})

describe('V7 createSerialInputQueue', () => {
  it('coalesces rapid plain characters within batchMs into a single ordered write', async () => {
    const sent = []
    const q = createSerialInputQueue(async (chunk) => {
      sent.push(chunk)
    }, { batchMs: 15 })

    q.push('h')
    q.push('e')
    q.push('l')
    q.push('l')
    q.push('o')

    assert.deepEqual(sent, [], 'plain typing should wait for batch window')
    await q.flush()
    assert.deepEqual(sent, ['hello'])
    q.dispose()
  })

  it('immediately flushes buffered plain chars before control/escape sequences in order', async () => {
    const sent = []
    const q = createSerialInputQueue(async (chunk) => {
      sent.push(chunk)
    }, { batchMs: 50 })

    q.push('l')
    q.push('s')
    q.push('\r')       // Enter -> flush 'ls', then '\r'
    q.push('\x1b[A')   // ArrowUp -> immediate
    q.push('\x03')     // Ctrl+C -> immediate
    q.push('\x7f')     // Backspace -> immediate

    await q.flush()
    assert.deepEqual(sent, ['ls', '\r', '\x1b[A', '\x03', '\x7f'])
    q.dispose()
  })

  it('strictly serializes async sendFn promises FIFO even when earlier writes are slower', async () => {
    const started = []
    const completed = []
    let activeCount = 0
    let maxConcurrent = 0

    const delays = { first: 35, '\r': 5, second: 20, '\t': 2 }
    const q = createSerialInputQueue(async (chunk) => {
      activeCount += 1
      maxConcurrent = Math.max(maxConcurrent, activeCount)
      started.push(chunk)
      await new Promise((r) => setTimeout(r, delays[chunk] ?? 5))
      completed.push(chunk)
      activeCount -= 1
    }, { batchMs: 10 })

    q.push('first')
    q.push('\r')
    q.push('second')
    q.push('\t')

    await q.flush()
    assert.equal(maxConcurrent, 1, 'must never run concurrent sendFn calls')
    assert.deepEqual(started, ['first', '\r', 'second', '\t'])
    assert.deepEqual(completed, ['first', '\r', 'second', '\t'])
    q.dispose()
  })

  it('recovers cleanly if one sendFn rejects and cancels pending writes on dispose()', async () => {
    const sent = []
    let failOnce = true
    const q = createSerialInputQueue(async (chunk) => {
      if (failOnce) {
        failOnce = false
        throw new Error('transient')
      }
      sent.push(chunk)
    }, { batchMs: 10 })

    q.push('\r')
    q.push('\x03')
    await q.flush()
    assert.deepEqual(sent, ['\x03'])

    q.push('dropped-after-dispose')
    q.dispose()
    await new Promise((r) => setTimeout(r, 25))
    assert.deepEqual(sent, ['\x03'])
  })
})

describe('V7 computeDiffOverviewMarks', () => {
  const sampleFiles = [
    {
      path: 'src/alpha.js',
      hunks: [
        {
          lines: [
            { type: 'ctx', oldNum: 1, newNum: 1, text: 'a' },
            { type: 'del', oldNum: 2, newNum: null, text: 'old1' },
            { type: 'del', oldNum: 3, newNum: null, text: 'old2' },
            { type: 'add', oldNum: null, newNum: 2, text: 'new1' },
            { type: 'ctx', oldNum: 4, newNum: 3, text: 'b' },
          ],
        },
      ],
    },
    {
      path: 'src/beta.js',
      hunks: [
        {
          lines: [
            { type: 'ctx', oldNum: 10, newNum: 10, text: 'x' },
            { type: 'add', oldNum: null, newNum: 11, text: 'added' },
          ],
        },
      ],
    },
  ]

  it('returns empty list for empty files or diffs with no changes', () => {
    assert.deepEqual(computeDiffOverviewMarks([]), [])
    assert.deepEqual(computeDiffOverviewMarks(null), [])
    assert.deepEqual(
      computeDiffOverviewMarks([{ path: 'a.js', hunks: [{ lines: [{ type: 'ctx', text: 'x' }] }] }]),
      [],
    )
  })

  it('computes normalized [0..1] marks across all files and coalesces contiguous runs', () => {
    const marks = computeDiffOverviewMarks(sampleFiles)
    assert.equal(marks.length, 3)
    assert.equal(marks[0].kind, 'del')
    assert.equal(marks[0].lineCount, 2)
    assert.equal(marks[0].filePath, 'src/alpha.js')
    assert.equal(marks[1].kind, 'add')
    assert.equal(marks[1].lineCount, 1)
    assert.equal(marks[2].kind, 'add')
    assert.equal(marks[2].filePath, 'src/beta.js')

    for (const m of marks) {
      assert.ok(m.position >= 0 && m.position <= 1, `position out of bounds: ${m.position}`)
      assert.ok(m.height > 0 && m.position + m.height <= 1.0001, `height out of bounds: ${m.height}`)
    }
    assert.ok(marks[0].position < marks[1].position)
    assert.ok(marks[1].position < marks[2].position)
  })

  it('scopes marks strictly to activeFilePath when matched', () => {
    const marks = computeDiffOverviewMarks(sampleFiles, 'src/beta.js')
    assert.equal(marks.length, 1)
    assert.equal(marks[0].filePath, 'src/beta.js')
    assert.equal(marks[0].kind, 'add')
    assert.equal(marks[0].lineNo, 11)
  })
})
