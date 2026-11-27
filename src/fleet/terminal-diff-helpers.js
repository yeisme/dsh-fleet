/**
 * V7 Pure-JS Helpers for Zero-Lag Smooth Cursor Terminal & Pro Git Diff.
 *
 * Strictly zero React / DOM-framework imports so `node --test` can import directly!
 *
 * Exports:
 *  - `CURSOR_STYLE_STORAGE_KEY`, `VALID_CURSOR_STYLES`, `normalizeCursorStyle`
 *  - `splitAnsiLines(rawAnsi)`
 *  - `buildDifferentialAnsiPatch(prevLines, nextLines, opts)`
 *  - `detectTuiCursorState(rawAnsiLines)`
 *  - `createSerialInputQueue(sendFn, opts)`
 *  - `computeDiffOverviewMarks(files, activeFilePath)`
 */
import { stripAnsi } from './ansi.js'

export const CURSOR_STYLE_STORAGE_KEY = 'dsh-fleet:cursor-style'
export const VALID_CURSOR_STYLES = Object.freeze(['bar', 'block', 'underline'])

const VALID_CURSOR_STYLE_SET = new Set(VALID_CURSOR_STYLES)
const SGR_SEQUENCE_RE = /\x1b\[([0-9;]*)m/g
const IMMEDIATE_CONTROL_RE = /[\x00-\x1f\x7f]/
const FULL_REDRAW_CHANGE_RATIO = 0.7
const MAX_OVERVIEW_MARKS = 240

const FOOTER_CHROME_RE = /^(?:(?:auto|plan|bypass|normal|ask|default)\s*·|esc\s+to\s+cancel|\?\s+for\s+shortcuts|└\s*Tip:|●\s*Swarm\(|[─━═╌┄┈┬┴┼╭╮╰╯┌┐└┘]+$)/i
const PROMPT_LINE_RE = /^(\s*(?:[│┃]\s*)?[>❯›])(?:(\s+.*)|(\s*))$/

/**
 * Validate and normalize a terminal cursor style (`'bar' | 'block' | 'underline'`).
 */
export function normalizeCursorStyle(value, fallback = 'bar') {
  const clean = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (VALID_CURSOR_STYLE_SET.has(clean)) return clean
  return VALID_CURSOR_STYLE_SET.has(fallback) ? fallback : 'bar'
}

/**
 * Split raw ANSI screen text into normalized lines without trailing CRs.
 *
 * @param {string | null | undefined} rawAnsi
 * @returns {string[]}
 */
export function splitAnsiLines(rawAnsi) {
  if (typeof rawAnsi !== 'string' || rawAnsi.length === 0) return []
  return rawAnsi.replace(/\r\n/g, '\n').split('\n').map((line) => line.replace(/\r+$/g, ''))
}

/**
 * Build a flicker-free differential ANSI patch wrapped in DEC Mode 2026 Synchronized Output
 * (`\x1b[?2026h` ... `\x1b[?2026l`).
 *
 * - Never emits jarring `\x1b[2J` clear-and-scroll jumps.
 * - Full redraw (`\x1b[H` + row-by-row `\x1b[r;1H\x1b[2K`) when `forceFull`, `!prevLines`,
 *   `prevLines.length === 0`, or >70% rows changed.
 * - Differential update writes ONLY changed rows via `\x1b[r;1H\x1b[2K${line}` and clears any
 *   vanished trailing rows.
 * - Appends `\x1b[?25l` when `hideCursor` is true, or positions `\x1b[row;colH\x1b[?25h` when
 *   `cursorPos` is explicitly known (and `hideCursor` is not explicitly true).
 *
 * @param {string[] | null | undefined} prevLines
 * @param {string[] | null | undefined} nextLines
 * @param {{ forceFull?: boolean, hideCursor?: boolean, cursorPos?: { row: number, col: number } | null }} [opts]
 * @returns {{ payload: string, changedRows: number, fullRedraw: boolean }}
 */
export function buildDifferentialAnsiPatch(
  prevLines,
  nextLines,
  { forceFull = false, hideCursor = undefined, cursorPos = null } = {},
) {
  const prev = Array.isArray(prevLines) ? prevLines : []
  const next = Array.isArray(nextLines) ? nextLines : []

  const hasCursorPos = Boolean(
    cursorPos
    && Number.isInteger(cursorPos.row) && cursorPos.row >= 1
    && Number.isInteger(cursorPos.col) && cursorPos.col >= 1,
  )
  const effectiveHideCursor = typeof hideCursor === 'boolean' ? hideCursor : !hasCursorPos

  const maxRows = Math.max(prev.length, next.length)
  let changedRows = 0
  for (let i = 0; i < maxRows; i += 1) {
    if ((prev[i] ?? null) !== (next[i] ?? null)) {
      changedRows += 1
    }
  }

  if (!forceFull && changedRows === 0) {
    return { payload: '', changedRows: 0, fullRedraw: false }
  }

  const prevEmpty = !Array.isArray(prevLines) || prev.length === 0
  const fullRedraw = Boolean(
    forceFull
    || prevEmpty
    || (maxRows > 0 && (changedRows / maxRows) > FULL_REDRAW_CHANGE_RATIO),
  )

  const parts = ['\x1b[?2026h\x1b[0m']

  if (fullRedraw) {
    parts.push('\x1b[H')
    for (let i = 0; i < next.length; i += 1) {
      parts.push(`\x1b[${i + 1};1H\x1b[2K${next[i]}\x1b[0m`)
    }
    for (let i = next.length; i < prev.length; i += 1) {
      parts.push(`\x1b[${i + 1};1H\x1b[2K`)
    }
    if (forceFull) {
      parts.push(`\x1b[${next.length + 1};1H\x1b[J`)
    }
  } else {
    for (let i = 0; i < next.length; i += 1) {
      if ((prev[i] ?? null) !== next[i]) {
        parts.push(`\x1b[${i + 1};1H\x1b[2K${next[i]}\x1b[0m`)
      }
    }
    for (let i = next.length; i < prev.length; i += 1) {
      parts.push(`\x1b[${i + 1};1H\x1b[2K`)
    }
  }

  if (effectiveHideCursor) {
    parts.push('\x1b[?25l')
  } else if (hasCursorPos) {
    parts.push(`\x1b[${cursorPos.row};${cursorPos.col}H\x1b[?25h`)
  } else {
    parts.push('\x1b[?25h')
  }

  parts.push('\x1b[?2026l')

  return {
    payload: parts.join(''),
    changedRows,
    fullRedraw,
  }
}

function isZeroWidthCodePoint(cp) {
  return (
    cp < 0x20
    || (cp >= 0x7F && cp <= 0x9F)
    || (cp >= 0x0300 && cp <= 0x036F)
    || (cp >= 0x1AB0 && cp <= 0x1AFF)
    || (cp >= 0x1DC0 && cp <= 0x1DFF)
    || (cp >= 0x200B && cp <= 0x200F)
    || cp === 0x2060
    || (cp >= 0x20D0 && cp <= 0x20FF)
    || (cp >= 0xFE00 && cp <= 0xFE0F)
    || (cp >= 0xFE20 && cp <= 0xFE2F)
    || cp === 0xFEFF
  )
}

function isFullwidthCodePoint(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115F)
    || cp === 0x2329
    || cp === 0x232A
    || (cp >= 0x2E80 && cp <= 0x303E)
    || (cp >= 0x3041 && cp <= 0x33FF)
    || (cp >= 0x3400 && cp <= 0x4DBF)
    || (cp >= 0x4E00 && cp <= 0xA4CF)
    || (cp >= 0xA960 && cp <= 0xA97C)
    || (cp >= 0xAC00 && cp <= 0xD7A3)
    || (cp >= 0xF900 && cp <= 0xFAFF)
    || (cp >= 0xFE10 && cp <= 0xFE19)
    || (cp >= 0xFE30 && cp <= 0xFE6F)
    || (cp >= 0xFF01 && cp <= 0xFF60)
    || (cp >= 0xFFE0 && cp <= 0xFFE6)
    || (cp >= 0x1B000 && cp <= 0x1B0FF)
    || (cp >= 0x1F300 && cp <= 0x1FAFF)
    || (cp >= 0x20000 && cp <= 0x2FFFD)
    || (cp >= 0x30000 && cp <= 0x3FFFD)
  )
}

function measurePlainDisplayWidth(text) {
  let cols = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0)
    if (cp === undefined) continue
    if (cp === 0x09) {
      cols += 8 - (cols % 8)
    } else if (isZeroWidthCodePoint(cp)) {
      continue
    } else if (isFullwidthCodePoint(cp)) {
      cols += 2
    } else {
      cols += 1
    }
  }
  return cols
}

/**
 * Accurately check whether a line contains SGR reverse/inverse video attribute (`7`),
 * skipping `38;5;n` / `48;5;n` (256-color) and `38;2;r;g;b` / `48;2;r;g;b` (truecolor)
 * sub-parameters so color index `7` is never misidentified as an inverse cursor.
 */
function lineHasReverseSgr(line) {
  if (typeof line !== 'string' || !line.includes('\x1b[')) return false
  SGR_SEQUENCE_RE.lastIndex = 0
  let match
  while ((match = SGR_SEQUENCE_RE.exec(line)) !== null) {
    const raw = match[1]
    if (!raw) continue
    const params = raw.split(';')
    for (let i = 0; i < params.length; i += 1) {
      const code = params[i] === '' ? 0 : Number.parseInt(params[i], 10)
      if (!Number.isFinite(code)) continue
      if (code === 38 || code === 48) {
        const mode = Number.parseInt(params[i + 1] ?? '', 10)
        if (mode === 5) {
          i += 2
        } else if (mode === 2) {
          i += 4
        }
        continue
      }
      if (code === 7) return true
    }
  }
  return false
}

/**
 * Inspect incoming ANSI frame lines to determine whether the TUI already draws an
 * inverse-video/reverse-attribute cursor (`\x1b[...7m`) or where an active prompt line
 * (`>` / `❯`) sits, so xterm never displays a double cursor or a trailing bottom-right block.
 *
 * @param {string[] | string | null | undefined} rawAnsiLines
 * @returns {{
 *   hasInverseCursor: boolean,
 *   inverseRow: number | null,
 *   promptRow: number | null,
 *   promptCol: number | null,
 *   shouldHideXtermCursor: boolean,
 *   cursorPos: { row: number, col: number } | null,
 * }}
 */
export function detectTuiCursorState(rawAnsiLines) {
  const lines = Array.isArray(rawAnsiLines)
    ? rawAnsiLines
    : splitAnsiLines(rawAnsiLines)

  if (lines.length === 0) {
    return {
      hasInverseCursor: false,
      inverseRow: null,
      promptRow: null,
      promptCol: null,
      shouldHideXtermCursor: true,
      cursorPos: null,
    }
  }

  let hasInverseCursor = false
  let inverseRow = null
  for (let i = 0; i < lines.length; i += 1) {
    if (lineHasReverseSgr(lines[i])) {
      hasInverseCursor = true
      inverseRow = i + 1
    }
  }

  // Locate active prompt line (`>` / `❯` / `›`) scanning bottom-up so the active input
  // prompt takes priority over historical prompts earlier in scrollback.
  let promptRow = null
  let promptCol = null
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const plainRaw = stripAnsi(lines[i] ?? '')
    const withoutRightBorder = plainRaw.replace(/\s*[│┃]\s*$/, '')
    const trimmed = withoutRightBorder.trim()
    if (!trimmed) continue
    if (FOOTER_CHROME_RE.test(trimmed)) continue

    const m = PROMPT_LINE_RE.exec(withoutRightBorder)
    if (m) {
      const prefix = m[1]
      const bodyRaw = m[2] ?? ''
      const bodyTrimmedEnd = bodyRaw.replace(/\s+$/, '')
      const prefixWidth = measurePlainDisplayWidth(prefix)
      promptRow = i + 1
      if (bodyTrimmedEnd.length > 0) {
        promptCol = prefixWidth + measurePlainDisplayWidth(bodyTrimmedEnd) + 1
      } else {
        // Empty prompt (`>` or `> `) -> place cursor one space after prompt glyph
        promptCol = prefixWidth + 2
      }
      break
    }
  }

  const shouldHideXtermCursor = hasInverseCursor || promptRow === null
  const cursorPos = !shouldHideXtermCursor && promptRow !== null && promptCol !== null
    ? { row: promptRow, col: promptCol }
    : null

  return {
    hasInverseCursor,
    inverseRow,
    promptRow,
    promptCol,
    shouldHideXtermCursor,
    cursorPos,
  }
}

/**
 * Create a serialized FIFO input queue for terminal typing:
 *  - Coalesces rapid plain-character typing within `batchMs` into a single ordered write.
 *  - Immediately flushes buffered text followed by any control/escape sequence
 *    (Enter, Backspace, Tab, Esc, Ctrl+*, Arrow keys).
 *  - Serializes async `sendFn` promises strictly in FIFO order so fast typing never drops
 *    or reorders characters.
 *
 * @param {(data: string) => Promise<any> | any} sendFn
 * @param {{ batchMs?: number }} [opts]
 * @returns {{ push: (data: string) => void, flush: () => Promise<void>, dispose: () => void }}
 */
export function createSerialInputQueue(sendFn, { batchMs = 12 } = {}) {
  if (typeof sendFn !== 'function') {
    throw new TypeError('createSerialInputQueue: sendFn must be a function')
  }
  const safeBatchMs = Number.isFinite(batchMs) && batchMs >= 0 ? Math.floor(batchMs) : 12

  let buffer = ''
  let timer = null
  const queue = []
  let draining = false
  let disposed = false
  const idleResolvers = []

  const resolveIdle = () => {
    if (draining || queue.length > 0 || buffer.length > 0 || timer !== null) return
    while (idleResolvers.length > 0) {
      const fn = idleResolvers.shift()
      try { fn() } catch { /* ignore */ }
    }
  }

  const drain = async () => {
    if (draining || disposed) return
    draining = true
    try {
      while (!disposed && queue.length > 0) {
        const chunk = queue.shift()
        if (typeof chunk !== 'string' || chunk.length === 0) continue
        try {
          await sendFn(chunk)
        } catch {
          // Never stall subsequent FIFO writes on a transient transport error
        }
      }
    } finally {
      draining = false
      if (!disposed && queue.length > 0) {
        void drain()
      } else {
        resolveIdle()
      }
    }
  }

  const enqueueBuffer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (buffer.length > 0) {
      queue.push(buffer)
      buffer = ''
    }
  }

  return {
    push(data) {
      if (disposed || typeof data !== 'string' || data.length === 0) return

      if (IMMEDIATE_CONTROL_RE.test(data)) {
        enqueueBuffer()
        queue.push(data)
        void drain()
        return
      }

      buffer += data
      if (safeBatchMs === 0) {
        enqueueBuffer()
        void drain()
        return
      }

      if (timer === null) {
        timer = setTimeout(() => {
          timer = null
          if (disposed) return
          if (buffer.length > 0) {
            queue.push(buffer)
            buffer = ''
            void drain()
          } else {
            resolveIdle()
          }
        }, safeBatchMs)
      }
    },

    flush() {
      if (disposed) return Promise.resolve()
      enqueueBuffer()
      if (queue.length > 0 && !draining) {
        void drain()
      }
      if (!draining && queue.length === 0 && buffer.length === 0 && timer === null) {
        return Promise.resolve()
      }
      return new Promise((resolve) => {
        idleResolvers.push(resolve)
      })
    },

    dispose() {
      disposed = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      buffer = ''
      queue.length = 0
      while (idleResolvers.length > 0) {
        const fn = idleResolvers.shift()
        try { fn() } catch { /* ignore */ }
      }
    },
  }
}

/**
 * Compute normalized `[0..1]` marker positions & kinds (`'add' | 'del'`) for the right-edge
 * Diff Overview Minimap Rail.
 *
 * - If `activeFilePath` matches a file in `files`, computes marks strictly for that file;
 *   otherwise spans all provided `files` in order.
 * - Coalesces contiguous runs of the same kind within each hunk and caps total marks cleanly
 *   for smooth rendering on huge diffs.
 *
 * @param {Array<{ path?: string, hunks?: Array<{ lines?: Array<any>, unifiedLines?: Array<any>, rawLines?: Array<any> }> }>} files
 * @param {string | null | undefined} [activeFilePath]
 * @returns {Array<{ position: number, height: number, kind: 'add' | 'del', filePath: string, hunkIndex: number, lineCount: number, lineNo: number | null }>}
 */
export function computeDiffOverviewMarks(files, activeFilePath = null) {
  if (!Array.isArray(files) || files.length === 0) return []

  let targetFiles = files
  if (typeof activeFilePath === 'string' && activeFilePath.trim() !== '') {
    const matched = files.filter((f) => f && f.path === activeFilePath)
    if (matched.length > 0) targetFiles = matched
  }

  const rawRuns = []
  let slot = 0
  const multiFile = targetFiles.length > 1

  for (const file of targetFiles) {
    if (!file) continue
    const filePath = String(file.path || '')
    const hunks = Array.isArray(file.hunks) ? file.hunks : []
    if (multiFile) slot += 1 // File header weight

    for (let hi = 0; hi < hunks.length; hi += 1) {
      const hunk = hunks[hi]
      const lines = Array.isArray(hunk?.unifiedLines)
        ? hunk.unifiedLines
        : Array.isArray(hunk?.rawLines)
          ? hunk.rawLines
          : Array.isArray(hunk?.lines)
            ? hunk.lines
            : []

      slot += 1 // Hunk header weight

      let activeRun = null
      for (let li = 0; li < lines.length; li += 1) {
        const row = lines[li]
        const type = row?.type
        if (type === 'add' || type === 'del') {
          if (activeRun && activeRun.kind === type) {
            activeRun.endSlot = slot
            activeRun.lineCount += 1
          } else {
            if (activeRun) rawRuns.push(activeRun)
            activeRun = {
              startSlot: slot,
              endSlot: slot,
              kind: type,
              filePath,
              hunkIndex: hi,
              lineCount: 1,
              lineNo: row.newNum ?? row.oldNum ?? null,
            }
          }
        } else if (activeRun) {
          rawRuns.push(activeRun)
          activeRun = null
        }
        slot += 1
      }
      if (activeRun) rawRuns.push(activeRun)
    }
  }

  if (rawRuns.length === 0 || slot <= 0) return []

  const totalSlots = Math.max(1, slot)
  const marks = rawRuns.map((run) => {
    const position = Math.min(1, Math.max(0, run.startSlot / totalSlots))
    const rawHeight = (run.endSlot - run.startSlot + 1) / totalSlots
    const height = Math.min(1 - position, Math.max(1 / totalSlots, rawHeight))
    return {
      position,
      height,
      kind: run.kind,
      filePath: run.filePath,
      hunkIndex: run.hunkIndex,
      lineCount: run.lineCount,
      lineNo: run.lineNo,
    }
  })

  if (marks.length <= MAX_OVERVIEW_MARKS) return marks

  // Downsample deterministically for very large diffs while preserving add/del coverage
  const stride = marks.length / MAX_OVERVIEW_MARKS
  const sampled = []
  for (let i = 0; i < MAX_OVERVIEW_MARKS; i += 1) {
    const idx = Math.min(marks.length - 1, Math.floor(i * stride))
    sampled.push(marks[idx])
  }
  return sampled
}
