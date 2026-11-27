/**
 * Structured digest parser for live terminal screen output.
 * Strips ANSI escapes via `stripAnsi` and segments visible terminal output into
 * readable blocks (`thought`, `tool`, `text`, `prompt`) so agents without a disk
 * JSONL transcript still render cleanly in the Conversation tab.
 */
import { stripAnsi } from './ansi.js'

const DECORATIVE_LINE_RE = /^[\s─━═┄┈┌┐└┘├┤┬┴┼╭╮╰╯│┃║▀▄█▌▐░▒▓·•*_=~-]+$/

const THOUGHT_START_RE = /^(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏●•▸▶◆◇○◌⏺\s]*)(Thought\s+for\s+[^\n]+|Thinking(?:\s+for\s+[^\n]+|\.{1,3})?|思考(?:了\s*[^\n]+|过程|中\.{0,3}))$/i

const TOOL_VERBS = [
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

/**
 * Parse ANSI terminal screen text into structured display blocks.
 *
 * @param {string} ansiText
 * @returns {Array<{ kind: 'thought' | 'tool' | 'text' | 'prompt', title?: string, body: string }>}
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

    if (isDecorativeLine(trimmed)) {
      i += 1
      continue
    }

    // 1. Thought blocks (`Thought for ...`, `Thinking...`, etc.)
    const thoughtMatch = trimmed.match(THOUGHT_START_RE)
    if (thoughtMatch) {
      const title = thoughtMatch[1].trim()
      const detailLines = []
      i += 1
      while (i < rawLines.length) {
        const nextLine = rawLines[i]
        const nextTrim = nextLine.trim()
        if (!nextTrim) {
          i += 1
          break
        }
        if (isDecorativeLine(nextTrim)) {
          i += 1
          break
        }
        if (
          THOUGHT_START_RE.test(nextTrim)
          || TOOL_LINE_RE.test(nextTrim)
          || PROMPT_LINE_RE.test(nextTrim)
        ) {
          break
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
      const headDetail = toolMatch[2].trim()
      const subLines = []
      i += 1
      while (i < rawLines.length) {
        const nextLine = rawLines[i]
        const nextTrim = nextLine.trim()
        if (!nextTrim || isDecorativeLine(nextTrim)) break
        if (
          THOUGHT_START_RE.test(nextTrim)
          || TOOL_LINE_RE.test(nextTrim)
          || PROMPT_LINE_RE.test(nextTrim)
        ) {
          break
        }
        if (TOOL_SUBLINE_RE.test(nextLine)) {
          subLines.push(nextTrim.replace(/^[└├│┃╰┣─\s]+/, '').trim())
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
          title: '输入提示',
          body: promptBody,
        })
      }
      continue
    }

    // 4. Prose paragraphs
    const paraLines = []
    while (i < rawLines.length) {
      const curLine = rawLines[i]
      const curTrim = curLine.trim()
      if (!curTrim || isDecorativeLine(curTrim)) break
      if (
        THOUGHT_START_RE.test(curTrim)
        || TOOL_LINE_RE.test(curTrim)
        || PROMPT_LINE_RE.test(curTrim)
      ) {
        break
      }
      paraLines.push(curTrim)
      i += 1
    }
    if (paraLines.length > 0) {
      blocks.push({
        kind: 'text',
        body: paraLines.join('\n'),
      })
    }
  }

  return blocks
}
