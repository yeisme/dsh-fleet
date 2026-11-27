/**
 * Structured digest parser for live terminal screen output.
 * Strips ANSI escapes via `stripAnsi` and segments visible terminal output into
 * calm, editorial blocks (`thought`, `tool`, `text`, `prompt`, `meta`) so agents
 * without a disk JSONL transcript still render cleanly in the Conversation tab.
 */
import { stripAnsi } from './ansi.js'

const DECORATIVE_LINE_RE = /^[\s─━═┄┈┌┐└┘├┤┬┴┼╭╮╰╯│┃║▀▄█▌▐░▒▓·•*_=~-]+$/

// Terminal chrome & interactive footer hints that should not clutter the Conversation view.
const TERMINAL_CHROME_RE = /^(?:esc\s+to\s+cancel|ctrl\+[a-z]\s+to\s+\S+|\?\s+for\s+shortcuts|shift\+tab\s+to\s+\S+|enter\s+to\s+\S+|auto\s*[·•]\s*.*|press\s+.*to\s+.*|>\s*|❯\s*)$/i

// Inline attachment/expander captions such as `▸ 📎 1 image(s) (201 KB) (ctrl+o to expand)`.
const ATTACHMENT_META_RE = /^(?:[▸▶•●]\s*)?(?:📎\s*)?(\d+\s+(?:image|file|attachment)\(?s?\)?(?:\s*\([^)]*\))?)(?:\s*\(ctrl\+o[^)]*\))?$/i

const THOUGHT_START_RE = /^(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏●•▸▶◆◇○◌⏺\s]*)(Thought\s+for\s+[^\n]+|Thinking(?:\s+for\s+[^\n]+|\.{1,3})?|思考(?:了\s*[^\n]+|过程|中\.{0,3}))$/i

const TOOL_VERBS = [
  'Used',
  'Agent',
  'MCP',
  'Checked',
  'Edited',
  'Ran',
  'Explored',
  'Read',
  'Bash',
  'Swarm',
  'Write',
  'Wrote',
  'Created',
  'Updated',
  'Deleted',
  'Searched',
  'Search',
  'Grep',
  'Glob',
  'Listed',
  'Viewed',
  'Fetched',
  'Called',
  'Executed',
  'Applied',
  'Patched',
  'Running',
  'Reading',
  'Editing',
  'Searching',
  'Tool',
]

const TOOL_LINE_RE = new RegExp(
  `^(?:[•●▸▶✓✔✗✕⚡⏺○◆◇+-]\\s*)?(${TOOL_VERBS.join('|')})(?:\\s*[:\\(]\\s*|\\s+)(.+)$`,
)

const TOOL_SUBLINE_RE = /^(?:\s{2,}|\s*[└├│┃╰┣])/

const PROMPT_LINE_RE = /^(?:(?:❯|›|»|\$|%|λ)\s+|>\s+(?!>)|(?:user|you)\s*:\s*)(.+)$/i

function normalizeLine(rawLine) {
  if (!rawLine) return ''
  // Terminal spinners/progress bars overwrite via carriage return; keep last non-empty segment.
  if (rawLine.includes('\r')) {
    const parts = rawLine.split('\r').map((p) => p.trimEnd()).filter((p) => p.length > 0)
    return parts.length > 0 ? parts[parts.length - 1] : ''
  }
  return rawLine.trimEnd()
}

function isDecorativeLine(trimmed) {
  if (!trimmed) return true
  if (trimmed.length >= 3 && DECORATIVE_LINE_RE.test(trimmed)) return true
  return false
}

function isNoiseChromeLine(trimmed) {
  return TERMINAL_CHROME_RE.test(trimmed)
}

function cleanInlineChrome(text) {
  return String(text ?? '')
    .replace(/\s*\(ctrl\+o\s+to\s+(?:expand|collapse)\)/gi, '')
    .trim()
}

/**
 * Parse ANSI terminal screen text into structured display blocks.
 * Adjacent prose paragraphs are coalesced into a single `text` block so
 * assistant responses read as a cohesive editorial stream rather than fragmented boxes.
 *
 * @param {string} ansiText
 * @returns {Array<{ kind: 'thought' | 'tool' | 'text' | 'prompt' | 'meta', title?: string, body: string }>}
 */
export function parseScreenDigest(ansiText) {
  if (typeof ansiText !== 'string' || ansiText.trim() === '') return []

  const plain = stripAnsi(ansiText)
  const rawLines = plain.split('\n').map(normalizeLine)
  const blocks = []
  let i = 0

  while (i < rawLines.length) {
    const line = rawLines[i]
    const trimmed = line.trim()

    if (isDecorativeLine(trimmed) || isNoiseChromeLine(trimmed)) {
      i += 1
      continue
    }

    // 0. Attachment / expander meta line (e.g. `1 image(s) (201 KB)`)
    const metaMatch = trimmed.match(ATTACHMENT_META_RE)
    if (metaMatch) {
      blocks.push({
        kind: 'meta',
        body: metaMatch[1].trim(),
      })
      i += 1
      continue
    }

    // 1. Thought blocks (`Thought for ...`, `Thinking...`, etc.)
    const thoughtMatch = trimmed.match(THOUGHT_START_RE)
    if (thoughtMatch) {
      let title = thoughtMatch[1].trim()
      const detailLines = []
      i += 1
      while (i < rawLines.length) {
        const nextLine = rawLines[i]
        const nextTrim = nextLine.trim()
        if (!nextTrim || isDecorativeLine(nextTrim) || isNoiseChromeLine(nextTrim)) {
          i += 1
          break
        }
        if (
          THOUGHT_START_RE.test(nextTrim)
          || TOOL_LINE_RE.test(nextTrim)
          || PROMPT_LINE_RE.test(nextTrim)
          || ATTACHMENT_META_RE.test(nextTrim)
        ) {
          break
        }
        // Handle wrapped parenthetical thought summary continuation lines (e.g. `Thought for 2m (...`)
        if (title.includes('(') && !title.endsWith(')') && detailLines.length === 0) {
          title = `${title} ${nextTrim}`.trim()
          i += 1
          continue
        }
        if (/^\s{2,}/.test(nextLine) || /^[│┃└├]/.test(nextTrim)) {
          detailLines.push(nextTrim.replace(/^[│┃└├]\s*/, ''))
          i += 1
        } else {
          break
        }
      }
      blocks.push({
        kind: 'thought',
        title,
        body: detailLines.length > 0 ? detailLines.join('\n') : title,
      })
      continue
    }

    // 2. Bullet tool lines (`Checked`, `Edited`, `Ran`, `Explored`, `Read`, `Bash`, `Swarm`, ...)
    const toolMatch = trimmed.match(TOOL_LINE_RE)
    if (toolMatch) {
      const verb = toolMatch[1]
      const headDetail = cleanInlineChrome(toolMatch[2])
      const subLines = []
      i += 1
      while (i < rawLines.length) {
        const nextLine = rawLines[i]
        const nextTrim = nextLine.trim()
        if (!nextTrim || isDecorativeLine(nextTrim) || isNoiseChromeLine(nextTrim)) break
        if (
          THOUGHT_START_RE.test(nextTrim)
          || TOOL_LINE_RE.test(nextTrim)
          || PROMPT_LINE_RE.test(nextTrim)
          || ATTACHMENT_META_RE.test(nextTrim)
        ) {
          break
        }
        if (TOOL_SUBLINE_RE.test(nextLine)) {
          subLines.push(cleanInlineChrome(nextTrim.replace(/^[└├│┃╰┣─\s]+/, '')))
          i += 1
        } else {
          break
        }
      }
      const cleanSubs = subLines.filter(Boolean)
      blocks.push({
        kind: 'tool',
        title: verb,
        body: cleanSubs.length > 0 ? `${headDetail}\n${cleanSubs.join('\n')}` : headDetail,
      })
      continue
    }

    // 3. Prompt lines (`❯ ...`, `> ...`, `$ ...`, `user: ...`)
    const promptMatch = trimmed.match(PROMPT_LINE_RE)
    if (promptMatch) {
      const promptBody = promptMatch[1].trim()
      i += 1
      if (promptBody) {
        blocks.push({
          kind: 'prompt',
          body: promptBody,
        })
      }
      continue
    }

    // 4. Prose paragraphs — coalesce consecutive paragraphs into a unified assistant response
    const paraLines = []
    while (i < rawLines.length) {
      const curLine = rawLines[i]
      const curTrim = curLine.trim()
      if (!curTrim || isDecorativeLine(curTrim) || isNoiseChromeLine(curTrim)) break
      if (
        THOUGHT_START_RE.test(curTrim)
        || TOOL_LINE_RE.test(curTrim)
        || PROMPT_LINE_RE.test(curTrim)
        || ATTACHMENT_META_RE.test(curTrim)
      ) {
        break
      }
      paraLines.push(cleanInlineChrome(curTrim))
      i += 1
    }
    const cleanPara = paraLines.filter(Boolean).join('\n')
    if (cleanPara) {
      const prev = blocks[blocks.length - 1]
      if (prev && prev.kind === 'text') {
        prev.body = `${prev.body}\n\n${cleanPara}`
      } else {
        blocks.push({
          kind: 'text',
          body: cleanPara,
        })
      }
    }
  }

  return blocks
}
