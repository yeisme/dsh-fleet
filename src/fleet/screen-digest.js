/**
 * Structured digest parser, runtime footer extractor, compaction parser, and pure
 * chat-rendering helpers for live terminal screens and Agent transcripts (V7).
 *
 * PURE JS — ZERO React imports (safe to import directly from `node --test`).
 */
import { stripAnsi } from './ansi.js'

const DECORATIVE_LINE_RE = /^[\s─━═┄┈┌┐└┘├┤┬┴┼╭╮╰╯│┃║▀▄█▌▐░▒▓·•*_=~-]+$/

// Terminal chrome & interactive footer hints that should not clutter the Conversation view.
const TERMINAL_CHROME_RE = /^(?:esc\s+to\s+cancel(?:\s+.*)?|ctrl\+[a-z]\s+to\s+\S+(?:\s+.*)?|\?\s+for\s+shortcuts(?:\s+.*)?|shift\+tab\s+to\s+\S+(?:\s+.*)?|alt\+[a-z]\s+\S+(?:\s+.*)?|enter\s+to\s+\S+(?:\s+.*)?|tab\s+to\s+\S+(?:\s+.*)?|press\s+.*to\s+.*|[└╰├│─]+\s*Tip:\s+.*|Tip:\s+(?:use|press|try|run|type|hit|you\s+can)\b.*|>\s*|❯\s*|›\s*)$/i

// Collapsed action summary lines such as `… 7 more actions (ctrl+o to expand)` or `… 7 more actions (...) …`.
const COLLAPSED_ACTIONS_RE = /^(?:[▸▶•●○\s]*)((?:…|\.{3}|\+)\s*\d+\s+(?:more\s+)?(?:actions?|steps?|tool\s+calls?|tools?|events?|items?|messages?|lines?)(?:\s*\([^)]*\))*)(?:\s*(?:…|\.{3}))?$/i

// Inline attachment/expander captions such as `▸ 📎 1 image(s) (201 KB) (ctrl+o to expand)`.
const ATTACHMENT_META_RE = /^(?:[▸▶•●]\s*)?(?:📎\s*)?(\d+\s+(?:image|file|attachment)\(?s?\)?(?:\s*\([^)]*\))?)(?:\s*\(ctrl\+o[^)]*\))?$/i

const THOUGHT_START_RE = /^(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏●•▸▶◆◇○◌⏺\s]*)(Thought\s+for\s+[^\n]+|Thinking(?:\s+for\s+[^\n]+|\.{1,3})?|思考(?:了\s*[^\n]+|过程|中\.{0,3}))$/i

// Active braille/spinner activity line (ephemeral terminal progress bar).
const LIVE_SPINNER_RE = /^([\u2801-\u28ff◐◓◑◒✶✳✢✻✽])\s+(.+)$/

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

const RUNTIME_MODES = new Map([
  ['auto', 'auto'],
  ['plan', 'plan'],
  ['plan mode', 'plan'],
  ['bypass', 'bypass'],
  ['bypass permissions', 'bypass'],
  ['bypass permissions on', 'bypass'],
  ['accept edits', 'accept-edits'],
  ['accept-edits', 'accept-edits'],
  ['accept edits on', 'accept-edits'],
  ['default', 'default'],
  ['ask', 'ask'],
  ['full-auto', 'full-auto'],
  ['full auto', 'full-auto'],
  ['yolo', 'yolo'],
  ['safe', 'safe'],
  ['read-only', 'read-only'],
  ['readonly', 'read-only'],
  ['manual', 'manual'],
  ['suggest', 'suggest'],
  ['agent', 'agent'],
  ['code', 'code'],
  ['edit', 'edit'],
])

const RUNTIME_EFFORTS = new Map([
  ['xhigh', 'xhigh'],
  ['extra-high', 'xhigh'],
  ['extra high', 'xhigh'],
  ['max', 'max'],
  ['high', 'high'],
  ['medium', 'medium'],
  ['med', 'medium'],
  ['low', 'low'],
  ['minimal', 'minimal'],
  ['min', 'minimal'],
  ['none', 'none'],
  ['off', 'off'],
  ['thinking', 'thinking'],
  ['extended', 'extended'],
])

const RUNTIME_PROFILES = new Set([
  'orchestrator',
  'coordinator',
  'worker',
  'planner',
  'architect',
  'reviewer',
  'verifier',
  'monitor',
  'explorer',
  'coder',
  'assistant',
  'default',
  'pi',
  'codex',
  'claude',
  'agy',
  'opencode',
])

const MODEL_NAME_RE = /(?:gemini|claude|gpt|o[134](?:\b|-)|codex|sonnet|opus|haiku|deepseek|qwen|llama|mistral|grok|kimi|glm|minimax|command-r|nova|titan|anthropic\/|openai\/|google\/)/i

const RUNTIME_IGNORED_SEGMENT_RE = /^(?:\d+(?:\.\d+)?%\s*(?:ctx|context)?|(?:ctx|context)\s*\d+(?:\.\d+)?%|\d+\s+subagents?(?:\(s\))?|\?\s+for\s+shortcuts|esc\s+to\s+cancel|(?:ctrl|alt|shift)\+[a-z0-9]+(?:\s+.*)?|enter\s+to\s+.*)$/i

// Ephemeral subagent status bar printed below the Swarm footer (`● Agent(worker: ...) ... · 5m45s`).
const EPHEMERAL_AGENT_BAR_RE = /^[●○◌◉•▸▶\u2800-\u28ff\s]*Agent\([^)]+\)\s+.+(?:·\s*(?:\d+[hms]\s*)+|\d+(?:\.\d+)?s)$/i

const CJK_RE = /[\u4e00-\u9fff]/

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

function cleanInlineChrome(text) {
  return String(text ?? '')
    .replace(/\s*\(ctrl\+o\s+to\s+(?:expand|collapse)\)/gi, '')
    .replace(/\s*\(shift\+tab\s+to\s+[^)]+\)/gi, '')
    .trim()
}

function stripRuntimeChromeHints(trimmed) {
  let s = trimmed
    .replace(/^[▸▶⏵•●○◌◉┃│\s]+/, '')
    .replace(/\((?:shift\+tab|ctrl\+[a-z]|alt\+[a-z])\s+to\s+[^)]+\)/gi, '  ')
  // Strip leading or trailing shortcut hints separated by whitespace or pipes
  s = s.replace(/^(?:esc\s+to\s+cancel|\?\s+for\s+shortcuts|shift\+tab\s+to\s+\S+(?:\s+\S+)?|ctrl\+[a-z]\s+to\s+\S+(?:\s+\S+)?)(?:\s{2,}|\s*[·•|]\s*)/i, '')
  s = s.replace(/(?:\s{2,}|\s*[·•|]\s*)(?:esc\s+to\s+cancel|\?\s+for\s+shortcuts|shift\+tab\s+to\s+\S+(?:\s+\S+)?|ctrl\+[a-z]\s+to\s+\S+(?:\s+\S+)?|alt\+[a-z]\s+\S+(?:\s+\S+)?)$/i, '')
  return s.trim()
}

/**
 * Parse a single plain (ANSI-stripped) line as a runtime footer bar.
 * Returns `{ mode, profile, model, effort, raw }` or `null`.
 */
export function parseRuntimeFooterLine(trimmed) {
  if (!trimmed || trimmed.length > 420) return null
  if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) return null
  if (/^\s*[●○◌◉•▸▶\u2800-\u28ff\s]*Swarm\(/i.test(trimmed)) return null

  const cleaned = stripRuntimeChromeHints(trimmed)
  if (!cleaned || cleaned.length > 180) return null

  // Single-item Claude Code permission bar (`⏵⏵ bypass permissions on` / `▸▸ accept edits on`)
  if (/^[▸▶⏵]{1,2}\s+/.test(trimmed) && RUNTIME_MODES.has(cleaned.toLowerCase())) {
    return {
      mode: RUNTIME_MODES.get(cleaned.toLowerCase()),
      profile: null,
      model: null,
      effort: null,
      raw: trimmed,
    }
  }

  const hasDotSep = /[·•|]/.test(cleaned)
  if (!hasDotSep && !/\s{2,}/.test(cleaned)) return null

  const rawParts = (hasDotSep ? cleaned.split(/\s*[·•|]\s*/) : cleaned.split(/\s{2,}/))
    .map((p) => p.trim())
    .filter(Boolean)

  if (rawParts.length < 2 || rawParts.length > 7) return null

  let mode = null
  let profile = null
  let model = null
  let effort = null
  const unknown = []

  for (let idx = 0; idx < rawParts.length; idx += 1) {
    const seg = rawParts[idx]
    if (RUNTIME_IGNORED_SEGMENT_RE.test(seg)) continue
    const lower = seg.toLowerCase()

    if (idx === 0 && RUNTIME_MODES.has(lower)) {
      mode = RUNTIME_MODES.get(lower)
      continue
    }
    if (!effort && RUNTIME_EFFORTS.has(lower)) {
      effort = RUNTIME_EFFORTS.get(lower)
      continue
    }
    if (!mode && RUNTIME_MODES.has(lower) && !MODEL_NAME_RE.test(seg)) {
      mode = RUNTIME_MODES.get(lower)
      continue
    }
    if (!model && MODEL_NAME_RE.test(seg) && !CJK_RE.test(seg)) {
      model = seg
      continue
    }
    if (!profile && RUNTIME_PROFILES.has(lower)) {
      profile = seg
      continue
    }
    unknown.push(seg)
  }

  // Assign remaining short non-CJK identifier to profile/model if slots are clear.
  for (const seg of unknown) {
    if (CJK_RE.test(seg) || seg.length > 42 || /[。！？!?]$/.test(seg)) return null
    if (!model && /[A-Za-z].*\d|[-/]/.test(seg)) {
      model = seg
    } else if (!profile && /^[A-Za-z][A-Za-z0-9 _-]{1,28}$/.test(seg)) {
      profile = seg
    } else {
      return null
    }
  }

  const filledCount = Number(Boolean(mode)) + Number(Boolean(profile)) + Number(Boolean(model)) + Number(Boolean(effort))
  if (filledCount < 2) return null
  if (!model && !(mode && (effort || profile))) return null

  return {
    mode,
    profile,
    model,
    effort,
    raw: trimmed,
  }
}

/**
 * Parse a single plain line as a live Swarm footer status bar.
 * E.g. `● Swarm(dsh-fleet V6: ...)  Done · 104 posts · alt+s board · alt+x dismiss`
 * Returns `{ title, state, posts, raw }` or `null`.
 */
export function parseSwarmFooterLine(trimmed) {
  if (!trimmed || trimmed.length > 260) return null
  const prefixMatch = trimmed.match(/^[●○◌◉•▸▶\u2800-\u28ff◐◓◑◒\s]*Swarm\(/i)
  if (!prefixMatch) return null

  const startIdx = prefixMatch[0].length
  let depth = 1
  let endIdx = -1
  for (let i = startIdx; i < trimmed.length; i += 1) {
    if (trimmed[i] === '(') depth += 1
    else if (trimmed[i] === ')') {
      depth -= 1
      if (depth === 0) {
        endIdx = i
        break
      }
    }
  }
  if (endIdx === -1) return null

  const title = trimmed.slice(startIdx, endIdx).trim()
  const tail = trimmed.slice(endIdx + 1).trim()
  if (!title) return null

  // Confirm it is a Swarm status bar (has state/posts/board hint in tail)
  const hasFooterMarker = /\b(?:done|running|active|working|waiting|idle|paused|failed|error|stopped|completed)\b|\b\d+\s+posts?\b|\balt\+[a-z]\b/i.test(tail)
  if (!hasFooterMarker) return null

  let state = null
  let posts = null
  const tailParts = tail.split(/\s*[·•|]\s*/).map((s) => s.trim()).filter(Boolean)
  for (const part of tailParts) {
    const postsMatch = part.match(/^(\d+)\s+posts?$/i)
    if (postsMatch) {
      posts = Number.parseInt(postsMatch[1], 10)
      continue
    }
    if (/^(?:alt|ctrl|shift)\+/i.test(part)) continue
    if (!state) {
      const stateMatch = part.match(/\b(Done|Running|Active|Working|Waiting|Idle|Paused|Failed|Error|Stopped|Completed)\b/i)
      if (stateMatch) {
        state = stateMatch[1]
      }
    }
  }

  return {
    title,
    state,
    posts,
    raw: trimmed,
  }
}

function parseElapsedToken(text) {
  const m = text.match(/\b((?:\d+h\s*)?(?:\d+m\s*)?\d+(?:\.\d+)?s|\d+ms)\b/i)
  return m ? m[1].trim() : null
}

/**
 * Parse a single plain line as a live working activity indicator.
 * E.g. `⣯ Running command... 7s` or `○ Thought for 53.1s (...)`.
 */
function parseLiveActivityLine(trimmed) {
  if (!trimmed || trimmed.length > 180) return null

  // 1. Active spinner line: `⣯ Running command... 7s`
  const spinMatch = trimmed.match(LIVE_SPINNER_RE)
  if (spinMatch) {
    const body = cleanInlineChrome(spinMatch[2])
    const elapsed = parseElapsedToken(body)
    let label = body
    if (elapsed) {
      label = label.replace(new RegExp(`\\s*${elapsed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`), '')
    }
    label = label.replace(/\.{2,}$|…$/, '').trim()
    if (!label) return null
    return {
      label,
      elapsed,
      raw: trimmed,
      active: true,
    }
  }

  // 2. Thought activity line: `○ Thought for 53.1s (...)`
  const thoughtMatch = trimmed.match(/^(?:[○◌●•▸▶]\s*)?Thought\s+for\s+((?:\d+h\s*)?(?:\d+m\s*)?\d+(?:\.\d+)?s)(?:\s+(.*))?$/i)
  if (thoughtMatch) {
    const elapsed = thoughtMatch[1].trim()
    const rest = cleanInlineChrome(thoughtMatch[2] || '')
    const label = rest ? `Thought ${rest}` : 'Thought'
    return {
      label,
      elapsed,
      raw: trimmed,
      active: false,
    }
  }

  return null
}

/**
 * Extract structured runtime status bar, Swarm footer bar, and live activity indicator
 * from live ANSI terminal output.
 *
 * @param {string} ansiText
 * @returns {{
 *   runtime: { mode: string|null, profile: string|null, model: string|null, effort: string|null, raw: string } | null,
 *   swarm: { title: string, state: string|null, posts: number|null, raw: string } | null,
 *   liveActivity: { label: string, elapsed: string|null, raw: string } | null,
 * }}
 */
export function extractRuntimeFooter(ansiText) {
  const empty = { runtime: null, swarm: null, liveActivity: null }
  if (typeof ansiText !== 'string' || ansiText.trim() === '') return empty

  const plain = stripAnsi(ansiText)
  const nonEmpty = plain
    .split('\n')
    .map((line) => normalizeLine(line).trim())
    .filter((line) => line.length > 0 && !isDecorativeLine(line))

  if (nonEmpty.length === 0) return empty

  let runtime = null
  let swarm = null
  let liveActivity = null
  let fallbackActivity = null

  // Scan from bottom upward so the newest footer/activity wins.
  const tailStart = Math.max(0, nonEmpty.length - 16)
  for (let i = nonEmpty.length - 1; i >= 0; i -= 1) {
    const line = nonEmpty[i]

    if (!swarm) {
      const sw = parseSwarmFooterLine(line)
      if (sw) {
        swarm = sw
        continue
      }
    }

    if (!runtime) {
      const rt = parseRuntimeFooterLine(line)
      if (rt) {
        runtime = rt
        continue
      }
    }

    if (i >= tailStart && !liveActivity) {
      const act = parseLiveActivityLine(line)
      if (act) {
        if (act.active) {
          liveActivity = { label: act.label, elapsed: act.elapsed, raw: act.raw }
        } else if (!fallbackActivity) {
          fallbackActivity = { label: act.label, elapsed: act.elapsed, raw: act.raw }
        }
      }
    }

    if (runtime && swarm && liveActivity) break
  }

  return {
    runtime,
    swarm,
    liveActivity: liveActivity || fallbackActivity,
  }
}

function isNoiseChromeLine(trimmed) {
  if (TERMINAL_CHROME_RE.test(trimmed)) return true
  if (EPHEMERAL_AGENT_BAR_RE.test(trimmed)) return true
  if (parseRuntimeFooterLine(trimmed) !== null) return true
  if (parseSwarmFooterLine(trimmed) !== null) return true
  if (LIVE_SPINNER_RE.test(trimmed)) return true
  return false
}

/**
 * Parse ANSI terminal screen text into structured display blocks.
 * Adjacent prose paragraphs are coalesced into a single `text` block so
 * assistant responses read as a cohesive editorial stream rather than fragmented boxes.
 * Bottom runtime bars, Swarm bars, tips, shortcut hints, and empty prompts are filtered out.
 *
 * @param {string} ansiText
 * @returns {Array<{ kind: 'thought' | 'tool' | 'text' | 'prompt' | 'meta', subkind?: string, title?: string, body: string }>}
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

    // 0a. Collapsed actions summary line (e.g. `… 7 more actions (ctrl+o to expand)`)
    const collapsedMatch = trimmed.match(COLLAPSED_ACTIONS_RE)
    if (collapsedMatch) {
      const cleanBody = cleanInlineChrome(collapsedMatch[1])
      if (cleanBody) {
        blocks.push({
          kind: 'meta',
          subkind: 'collapsed-actions',
          body: cleanBody,
        })
      }
      i += 1
      continue
    }

    // 0b. Attachment / expander meta line (e.g. `1 image(s) (201 KB)`)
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
      let title = cleanInlineChrome(thoughtMatch[1])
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
          || COLLAPSED_ACTIONS_RE.test(nextTrim)
        ) {
          break
        }
        // Handle wrapped parenthetical thought summary continuation lines (e.g. `Thought for 2m (...`)
        if (title.includes('(') && !title.endsWith(')') && detailLines.length === 0) {
          title = cleanInlineChrome(`${title} ${nextTrim}`)
          i += 1
          continue
        }
        if (/^\s{2,}/.test(nextLine) || /^[│┃└├]/.test(nextTrim)) {
          detailLines.push(cleanInlineChrome(nextTrim.replace(/^[│┃└├]\s*/, '')))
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
          || COLLAPSED_ACTIONS_RE.test(nextTrim)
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
      const promptBody = cleanInlineChrome(promptMatch[1])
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
        || COLLAPSED_ACTIONS_RE.test(curTrim)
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

/* ------------------------------------------------------------------- Compaction Parser (Pure JS) */

function formatCompactCount(raw) {
  if (raw === null || raw === undefined) return ''
  const str = String(raw).trim()
  if (!str) return ''
  if (/[kmg%]$/i.test(str) || str.includes('→')) return str
  const num = Number(str.replace(/,/g, ''))
  if (!Number.isFinite(num) || num < 0) return str
  if (num >= 1_000_000) {
    const val = num / 1_000_000
    return `${val >= 10 ? Math.round(val) : Number(val.toFixed(1))}M`
  }
  if (num >= 1_000) {
    const val = num / 1_000
    return `${val >= 10 ? Math.round(val) : Number(val.toFixed(1))}K`
  }
  return String(Math.round(num))
}

/**
 * Parse a system frame text representing context compaction across `agy`, `claude`, `codex`, `pi`.
 * Supports structured V7 headers (`[[compaction|title=...|...]]\n<summary>`) as well as legacy
 * `'Context compacted'` and `'# Resuming from a compaction'` formats.
 *
 * @param {string} text
 * @returns {{ isCompaction: true, title: string, stats: string[], meta: Record<string, string>, summary: string } | null}
 */
export function parseCompactionSystemText(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed) return null

  // 1. Structured V7 `[[compaction|key=val|...]]` format
  const tagMatch = trimmed.match(/^\[\[compaction(?:\|([^\]]*))?\]\](?:\r?\n([\s\S]*))?$/i)
  if (tagMatch) {
    const rawMeta = tagMatch[1] || ''
    const summary = (tagMatch[2] || '').trim()
    const meta = {}
    for (const part of rawMeta.split('|')) {
      const seg = part.trim()
      if (!seg) continue
      const eqIdx = seg.indexOf('=')
      if (eqIdx === -1) {
        if (!meta.stats) meta.stats = seg
      } else {
        const key = seg.slice(0, eqIdx).trim().toLowerCase()
        const val = seg.slice(eqIdx + 1).trim()
        if (key && val) meta[key] = val
      }
    }

    const title = meta.title || '上下文已压缩'
    const stats = []

    const turns = meta.turns || meta.requests || meta.messages
    if (turns) {
      stats.push(/轮|条|次/.test(turns) ? turns : `概括 ${turns} 轮历史`)
    }

    const before = meta.before || meta.from
    const after = meta.after || meta.to
    if (before && after) {
      stats.push(`${formatCompactCount(before)} → ${formatCompactCount(after)}`)
    } else if (meta.in || meta.out || meta.cache) {
      if (meta.in && meta.out && !meta.cache) {
        stats.push(`${formatCompactCount(meta.in)} → ${formatCompactCount(meta.out)}`)
      } else {
        if (meta.in) stats.push(`输入 ${formatCompactCount(meta.in)}`)
        if (meta.cache) stats.push(`缓存 ${formatCompactCount(meta.cache)}`)
        if (meta.out) stats.push(`输出 ${formatCompactCount(meta.out)}`)
      }
    }

    if (meta.tokens && !before && !meta.in) {
      stats.push(`${formatCompactCount(meta.tokens)} tok`)
    }

    if (meta.stats) {
      for (const s of meta.stats.split(/\s*[·•]\s*/)) {
        const clean = s.trim()
        if (clean && !stats.includes(clean)) stats.push(clean)
      }
    }

    return {
      isCompaction: true,
      title,
      stats,
      meta,
      summary,
    }
  }

  // 2. Legacy `'Context compacted'` / `'Conversation compacted'` / `'Session compacted'`
  const legacyMatch = trimmed.match(/^(?:Context|Conversation|Session)\s+compacted(?:\s*[·:\-—]\s*([^\n]+))?(?:\r?\n([\s\S]*))?$/i)
  if (legacyMatch) {
    const inlineStats = legacyMatch[1] ? legacyMatch[1].trim() : ''
    const summary = (legacyMatch[2] || '').trim()
    return {
      isCompaction: true,
      title: '上下文已压缩',
      stats: inlineStats ? [inlineStats] : [],
      meta: {},
      summary,
    }
  }

  // 3. Legacy `'# Resuming from a compaction'` heading
  const resumeMatch = trimmed.match(/^#{1,3}\s*Resuming\s+from\s+a\s+compaction[^\n]*(?:\r?\n([\s\S]*))?$/i)
  if (resumeMatch) {
    return {
      isCompaction: true,
      title: '上下文已压缩',
      stats: [],
      meta: {},
      summary: (resumeMatch[1] || '').trim(),
    }
  }

  // 4. Raw `<CONTEXT_SUMMARY>...</CONTEXT_SUMMARY>` fallback
  const xmlMatch = trimmed.match(/^<CONTEXT_SUMMARY[^>]*>([\s\S]*?)<\/CONTEXT_SUMMARY>$/i)
  if (xmlMatch) {
    return {
      isCompaction: true,
      title: '上下文已压缩',
      stats: [],
      meta: {},
      summary: xmlMatch[1].trim(),
    }
  }

  return null
}

/* ------------------------------------------------------------------- Runtime Merge & Swarm Normalizer */

function modeToneFor(mode) {
  const m = String(mode || '').trim().toLowerCase()
  if (m === 'auto' || m === 'full-auto') return 'success'
  if (m === 'plan' || m === 'safe' || m === 'read-only') return 'info'
  if (m === 'bypass' || m === 'yolo' || m === 'accept-edits') return 'warn'
  return 'neutral'
}

/**
 * Merge live screen-footer runtime info with transcript-derived `metrics?.runtime`.
 * Live screen footer takes priority for dynamic mode/profile; transcript supplies full `modelId`.
 */
export function mergeRuntimeInfo(screenRuntime = null, metricsRuntime = null) {
  const s = screenRuntime && typeof screenRuntime === 'object' ? screenRuntime : null
  const m = metricsRuntime && typeof metricsRuntime === 'object' ? metricsRuntime : null
  if (!s && !m) return null

  const mode = s?.mode || m?.mode || null
  const profile = s?.profile || m?.profile || null
  const model = s?.model || m?.model || m?.displayModel || null
  const modelId = m?.modelId || m?.rawModel || s?.modelId || null
  const effort = s?.effort || m?.effort || null
  const raw = s?.raw || m?.raw || null

  if (!mode && !profile && !model && !modelId && !effort) return null

  return {
    mode,
    modeTone: modeToneFor(mode),
    profile,
    model: model || modelId,
    modelId,
    effort,
    raw,
  }
}

function normalizeWorkerStatus(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase()
  if (s === 'working' || s === 'running' || s === 'active' || s === 'in_progress' || s === 'in-progress') return 'working'
  if (s === 'done' || s === 'completed' || s === 'finished' || s === 'passed' || s === 'ok') return 'done'
  if (s === 'killed' || s === 'removed' || s === 'cancelled' || s === 'canceled') return 'killed'
  if (s === 'error' || s === 'failed' || s === 'blocked') return 'error'
  return 'waiting'
}

function normalizeSwarmState(rawState, activeFlag, workers) {
  const s = String(rawState || '').trim().toLowerCase()
  if (s === 'done' || s === 'completed' || s === 'finished') return { state: 'done', label: '已完成' }
  if (s === 'error' || s === 'failed') return { state: 'error', label: '异常' }
  if (s === 'running' || s === 'active' || s === 'working') return { state: 'working', label: '运行中' }
  if (s === 'waiting' || s === 'paused' || s === 'idle' || s === 'stopped') return { state: 'waiting', label: '等待中' }
  if (activeFlag === true) return { state: 'working', label: '运行中' }
  if (workers.some((w) => w.status === 'working')) return { state: 'working', label: '运行中' }
  if (workers.length > 0 && workers.every((w) => w.status === 'done' || w.status === 'killed')) {
    return { state: 'done', label: '已完成' }
  }
  if (activeFlag === false) return { state: 'done', label: '已完成' }
  return { state: 'idle', label: '协作中' }
}

/**
 * Normalize Swarm metadata from `metrics.swarm` (`plan.json`), screen-parsed footer `{ title, state, posts }`,
 * or inline swarm tool-call groups into a consistent display model.
 */
export function normalizeSwarmData(swarm) {
  if (!swarm || typeof swarm !== 'object') return null

  const goalText = swarm.goal && typeof swarm.goal === 'object'
    ? String(swarm.goal.title || swarm.goal.line || swarm.goal.name || '').trim()
    : String(swarm.goal || '').trim()
  const title = (goalText || String(swarm.title || swarm.name || '').trim())
  const posts = Number.isFinite(swarm.posts)
    ? swarm.posts
    : Number.isFinite(swarm.postCount)
      ? swarm.postCount
      : null

  const workerMap = new Map()
  const addWorker = (name, status, task = '', model = null) => {
    const cleanName = String(name || '').trim().replace(/^@/, '')
    if (!cleanName) return
    const nextStatus = normalizeWorkerStatus(status)
    const cleanTask = String(task || '').trim().replace(/^"([^"]*)"?$/, '$1')
    const prev = workerMap.get(cleanName)
    if (!prev) {
      workerMap.set(cleanName, {
        name: cleanName,
        status: nextStatus,
        task: cleanTask,
        model: model ? String(model) : null,
      })
    } else {
      if (nextStatus === 'working' || (prev.status === 'waiting' && nextStatus !== 'waiting')) {
        prev.status = nextStatus
      }
      if (!prev.task && cleanTask) prev.task = cleanTask
      if (!prev.model && model) prev.model = String(model)
    }
  }

  const rawWorkers = Array.isArray(swarm.workers)
    ? swarm.workers
    : Array.isArray(swarm.members)
      ? swarm.members
      : Array.isArray(swarm.agents)
        ? swarm.agents
        : []
  for (const w of rawWorkers) {
    if (typeof w === 'string') {
      addWorker(w, 'waiting')
    } else if (w && typeof w === 'object') {
      addWorker(w.name || w.id || w.agent, w.status || w.state, w.task || w.brief || w.summary || w.role, w.model)
    }
  }

  const rawTasks = Array.isArray(swarm.tasks) ? swarm.tasks : []
  for (const t of rawTasks) {
    if (!t || typeof t !== 'object') continue
    const owner = t.owner || t.worker || t.assignee || t.agent
    if (owner) {
      addWorker(owner, t.status || t.state, t.title || t.description || t.summary || t.goal)
    }
  }
  // Support `plan.json` / `metrics.swarm` object-map format: `tasks: { [workerName]: taskDescription }`.
  if (swarm.tasks && !Array.isArray(swarm.tasks) && typeof swarm.tasks === 'object') {
    const defaultTaskStatus = swarm.active === false ? 'done' : 'working'
    for (const [workerName, desc] of Object.entries(swarm.tasks)) {
      if (typeof desc === 'string') {
        addWorker(workerName, defaultTaskStatus, desc)
      } else if (desc && typeof desc === 'object') {
        addWorker(workerName, desc.status || desc.state || defaultTaskStatus, desc.title || desc.description || desc.summary || '')
      }
    }
  }

  const rawThreads = Array.isArray(swarm.threads) ? swarm.threads : []
  const threads = []
  for (const th of rawThreads) {
    if (!th || typeof th !== 'object') continue
    const thTitle = String(th.title || th.topic || th.name || th.id || '').trim()
    const thGoal = String(th.goal || th.description || th.summary || '').trim()
    const thStatus = normalizeWorkerStatus(th.status || th.state || (swarm.active === true ? 'working' : null))
    const owner = th.owner || th.worker || th.assignee || th.agent
    if (owner) addWorker(owner, th.status || th.state, thTitle || thGoal)
    if (Array.isArray(th.workers)) {
      for (const tw of th.workers) {
        if (typeof tw === 'string') addWorker(tw, th.status || th.state, thTitle)
        else if (tw && typeof tw === 'object') addWorker(tw.name || tw.id, tw.status || th.status, tw.task || thTitle)
      }
    }
    if (Array.isArray(th.tasks)) {
      for (const taskWorker of th.tasks) {
        if (typeof taskWorker === 'string') addWorker(taskWorker, th.status || th.state || (swarm.active === true ? 'working' : 'waiting'), thTitle || thGoal)
      }
    }
    if (thTitle || thGoal) {
      threads.push({
        title: thTitle || thGoal,
        goal: thTitle && thGoal && thGoal !== thTitle ? thGoal : '',
        status: thStatus,
        owner: owner ? String(owner) : (Array.isArray(th.tasks) && th.tasks.length > 0 ? String(th.tasks[0]) : null),
      })
    }
  }

  // If no explicit threads, surface tasks as clean thread rows
  if (threads.length === 0 && rawTasks.length > 0) {
    for (const t of rawTasks) {
      if (!t || typeof t !== 'object') continue
      const tTitle = String(t.title || t.summary || t.id || '').trim()
      const tGoal = String(t.description || t.detail || '').trim()
      if (!tTitle && !tGoal) continue
      threads.push({
        title: tTitle || tGoal,
        goal: tTitle && tGoal && tGoal !== tTitle ? tGoal : '',
        status: normalizeWorkerStatus(t.status || t.state),
        owner: t.owner || t.worker || t.assignee || null,
      })
    }
  }

  const rawEvents = Array.isArray(swarm.events)
    ? swarm.events
    : Array.isArray(swarm.timeline)
      ? swarm.timeline
      : []
  const timeline = rawEvents
    .filter((e) => e && typeof e === 'object')
    .map((e) => ({
      seq: e.seq ?? null,
      actor: String(e.actor || e.agent || e.verb || '').trim(),
      text: String(e.text || e.summary || e.object || '').trim(),
      status: normalizeWorkerStatus(e.status || e.outcome),
    }))
    .filter((e) => e.text.length > 0)

  const workers = [...workerMap.values()]
  const workerCount = Number.isFinite(swarm.workerCount) ? Math.max(swarm.workerCount, workers.length) : workers.length
  const { state, label: stateLabel } = normalizeSwarmState(swarm.state || swarm.status, swarm.active, workers)

  if (!title && workers.length === 0 && posts === null && threads.length === 0 && timeline.length === 0) {
    return null
  }

  return {
    title: title || 'Swarm 协作任务',
    state,
    stateLabel,
    posts,
    workerCount,
    workers,
    threads,
    timeline,
  }
}

/* ------------------------------------------------------------------- Tool Coalescing, File Extraction & Syntax Tokenizer */

const READ_ONLY_VERB_RE = /^(?:read|read_file|view|view_file|view_file_outline|view_code_item|cat|open|open_file|ls|list|list_dir|stat|inspect|explored|search|searched|grep|grep_search|rg|find|find_by_name|find_files|glob|codebase_search|read_resource|get_file|search_files)$/i

const SWARM_VERB_RE = /^(?:swarm|post_message|read_board|swarm_wait|invoke_subagent|send_message|define_subagent|update_steps|handoff|delegate)$/i

const KNOWN_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts',
  'json', 'jsonc', 'css', 'scss', 'less', 'html', 'htm', 'svg',
  'md', 'mdx', 'txt', 'yml', 'yaml', 'toml', 'ini', 'env',
  'py', 'pyi', 'go', 'rs', 'rb', 'java', 'kt', 'swift', 'c', 'cc', 'cpp', 'h', 'hpp',
  'sh', 'bash', 'zsh', 'sql', 'graphql', 'gql', 'proto', 'dockerfile', 'lock', 'xml',
])

const KNOWN_BARE_FILES = new Set([
  'makefile', 'dockerfile', 'gemfile', 'rakefile', 'procfile', 'readme', 'license',
])

const FILE_PATH_TOKEN_RE = /(?:^|[\s(`'"[\],;:])((?:\.{1,2}\/)?(?:[A-Za-z0-9_@.-]+\/)*[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,10})(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)?(?=$|[\s)`'"[\],;:!?])/g

/**
 * Extract deduplicated clean relative file paths from a tool row's object or markdown text.
 * Ignores URLs (`http://`, `https://`), numeric versions (`v1.2.3`), and invalid extensions.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function extractFilePathsFromText(text) {
  if (typeof text !== 'string' || !text.trim()) return []
  // Strip URLs before scanning so domain names (e.g. `example.com/a.js`) never match.
  const scrubbed = text.replace(/https?:\/\/[^\s)'"`]+/gi, ' ')
  const found = []
  const seen = new Set()

  let m
  FILE_PATH_TOKEN_RE.lastIndex = 0
  while ((m = FILE_PATH_TOKEN_RE.exec(scrubbed)) !== null) {
    let candidate = m[1].replace(/^\.\//, '')
    if (!candidate || candidate.startsWith('..') || candidate.startsWith('/')) continue
    // Ignore version numbers like `1.2.3` or `v2.0` or decimal durations like `53.1s`
    if (/^v?\d+(?:\.\d+)+[a-z]*$/i.test(candidate)) continue
    const dotIdx = candidate.lastIndexOf('.')
    const ext = dotIdx >= 0 ? candidate.slice(dotIdx + 1).toLowerCase() : ''
    const base = candidate.slice(candidate.lastIndexOf('/') + 1).toLowerCase()
    if (!KNOWN_EXTENSIONS.has(ext) && !KNOWN_BARE_FILES.has(base)) continue
    if (!seen.has(candidate)) {
      seen.add(candidate)
      found.push(candidate)
    }
  }
  return found
}

/**
 * Check if an entire string (e.g. inline markdown code span) is a single relative file path.
 * Returns normalized relative path or `null`.
 */
export function extractSingleRelativeFilePath(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes('://')) return null
  // Strip optional line/range anchor (`src/a.js:10-20` or `src/a.js#L10`)
  const stripped = trimmed.replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/i, '').replace(/^\.\//, '')
  if (!stripped || stripped.startsWith('/') || stripped.startsWith('..')) return null
  const matches = extractFilePathsFromText(stripped)
  return matches.length === 1 && matches[0] === stripped ? stripped : null
}

/**
 * Extract relative path from a `file://` URL when it clearly points into a project subdir.
 */
export function extractRelativeFromFileUrl(rawHref) {
  if (typeof rawHref !== 'string') return null
  const trimmed = rawHref.trim()
  if (!trimmed) return null
  if (/^(?:javascript|data|vbscript):/i.test(trimmed)) return null

  const clean = trimmed.replace(/(?:#L?\d+(?:-L?\d+)?|:\d+(?:-\d+)?)$/i, '')
  if (clean.startsWith('file://')) {
    const body = clean.slice('file://'.length)
    const relMatch = body.match(/\/((?:src|lib|test|tests|scripts|docs|locale|fixtures|public|packages|apps|cmd|internal)\/[A-Za-z0-9_./@-]+)$/)
    if (relMatch) return extractSingleRelativeFilePath(relMatch[1])
    return null
  }
  return extractSingleRelativeFilePath(clean)
}

export function isReadOnlyToolRow(row) {
  if (!row || typeof row !== 'object') return false
  const verb = String(row.verb || '').trim()
  return READ_ONLY_VERB_RE.test(verb)
}

export function isSwarmToolRow(row) {
  if (!row || typeof row !== 'object') return false
  const verb = String(row.verb || '').trim()
  return SWARM_VERB_RE.test(verb)
}

/**
 * Analyze a `work` frame's rows for smart read-only coalescing and Swarm grouping.
 */
export function analyzeToolFrame(frame) {
  const rows = Array.isArray(frame?.rows) ? frame.rows : []
  if (rows.length === 0) {
    return {
      mode: 'standard',
      summary: frame?.summary || '工具执行',
      files: [],
      swarm: null,
    }
  }

  const allFiles = []
  const seenFiles = new Set()
  for (const r of rows) {
    for (const fp of extractFilePathsFromText(r?.object || '')) {
      if (!seenFiles.has(fp)) {
        seenFiles.add(fp)
        allFiles.push(fp)
      }
    }
  }

  // 1. Swarm orchestration frame detection
  const swarmCount = rows.filter(isSwarmToolRow).length
  if (swarmCount > 0 && swarmCount * 2 >= rows.length) {
    const workerNames = []
    const seenWorkers = new Set()
    const events = []
    for (const r of rows) {
      const obj = String(r?.object || '').trim()
      const addMatch = obj.match(/\b(?:add|spawn|kill|model)\s+([a-z0-9][a-z0-9_-]{1,24})\b/i)
      if (addMatch && !seenWorkers.has(addMatch[1])) {
        seenWorkers.add(addMatch[1])
        workerNames.push({
          name: addMatch[1],
          status: r?.outcome === 'error' ? 'error' : r?.outcome === 'ok' ? 'done' : 'working',
          task: obj,
        })
      }
      events.push({
        actor: r?.verb || 'swarm',
        text: obj || r?.verb || 'swarm',
        status: r?.outcome || 'ok',
      })
    }
    const headline = workerNames.length > 0
      ? `Swarm 协作 · ${workerNames.slice(0, 2).map((w) => w.name).join(', ')}${workerNames.length > 2 ? ` +${workerNames.length - 2}` : ''}`
      : `Swarm 协作 · ${rows.length} 步`
    return {
      mode: 'swarm',
      summary: headline,
      files: allFiles,
      swarm: {
        title: headline,
        workers: workerNames,
        events,
      },
    }
  }

  // 2. Smart read-only exploration coalescing
  const allReadOnly = rows.every(isReadOnlyToolRow)
  if (allReadOnly && rows.length >= 2) {
    const basenames = allFiles.map((f) => f.slice(f.lastIndexOf('/') + 1))
    let summary
    if (basenames.length > 0) {
      const preview = basenames.slice(0, 2).join(', ')
      const extra = basenames.length > 2 ? ` +${basenames.length - 2}` : ''
      summary = `探索 ${basenames.length} 个文件 · ${preview}${extra}`
    } else {
      const firstObj = String(rows[0]?.object || '').trim()
      summary = firstObj
        ? `探索 ${rows.length} 项 · ${firstObj.slice(0, 40)}${firstObj.length > 40 ? '…' : ''}`
        : `探索 ${rows.length} 项上下文`
    }
    return {
      mode: 'explored',
      summary,
      files: allFiles,
      swarm: null,
    }
  }

  return {
    mode: 'standard',
    summary: frame?.summary || '工具执行',
    files: allFiles,
    swarm: null,
  }
}

/* ------------------------------------------------------------------- Zero-Dep Syntax Tokenizer (Matches Diff Palette) */

const CODE_KEYWORDS = {
  js: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete',
    'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function',
    'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null', 'of',
    'package', 'private', 'protected', 'public', 'readonly', 'return', 'static', 'super',
    'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void',
    'while', 'yield', 'as', 'satisfies',
  ]),
  py: new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif',
    'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is',
    'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'True', 'try',
    'while', 'with', 'yield', 'match', 'case',
  ]),
  go: new Set([
    'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough',
    'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range',
    'return', 'select', 'struct', 'switch', 'type', 'var', 'true', 'false', 'nil', 'iota',
  ]),
  rs: new Set([
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
    'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move',
    'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super', 'trait', 'true',
    'type', 'unsafe', 'use', 'where', 'while',
  ]),
  sh: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case',
    'esac', 'function', 'local', 'export', 'return', 'exit', 'set', 'unset', 'readonly', 'true', 'false',
  ]),
  sql: new Set([
    'select', 'from', 'where', 'join', 'left', 'right', 'inner', 'outer', 'on', 'group', 'by',
    'order', 'limit', 'insert', 'into', 'values', 'update', 'set', 'delete', 'create', 'table',
    'drop', 'alter', 'index', 'as', 'and', 'or', 'not', 'null', 'true', 'false', 'distinct', 'having',
  ]),
  json: new Set(['true', 'false', 'null']),
}

function normalizeCodeLang(rawLang) {
  const l = String(rawLang || '').trim().toLowerCase()
  if (!l) return 'plain'
  if (['js', 'javascript', 'mjs', 'cjs', 'jsx', 'ts', 'typescript', 'tsx', 'mts', 'cts'].includes(l)) return 'js'
  if (['py', 'python', 'pyi'].includes(l)) return 'py'
  if (['go', 'golang'].includes(l)) return 'go'
  if (['rs', 'rust'].includes(l)) return 'rs'
  if (['sh', 'bash', 'zsh', 'shell', 'yml', 'yaml', 'toml', 'env'].includes(l)) return 'sh'
  if (['json', 'jsonc'].includes(l)) return 'json'
  if (['css', 'scss', 'less'].includes(l)) return 'css'
  if (['sql', 'sqlite', 'postgres', 'mysql'].includes(l)) return 'sql'
  if (['md', 'markdown', 'mdx'].includes(l)) return 'md'
  return 'plain'
}

/**
 * Lightweight zero-dep single-line code syntax tokenizer for Markdown CodeBlocks.
 * Token kinds align with `--fleet-syn-*` tokens: `keyword | string | comment | number | type | attr | heading | plain`.
 *
 * @param {string} text
 * @param {string} [lang]
 * @returns {Array<{ text: string, kind: string }>}
 */
export function tokenizeCodeLine(text, lang = '') {
  const line = typeof text === 'string' ? text : String(text ?? '')
  if (!line || line.length > 600) return line ? [{ text: line, kind: 'plain' }] : []

  const kindLang = normalizeCodeLang(lang)
  if (kindLang === 'plain') return [{ text: line, kind: 'plain' }]

  if (kindLang === 'md') {
    if (/^\s*#{1,6}\s/.test(line)) return [{ text: line, kind: 'heading' }]
    if (/^\s*```/.test(line)) return [{ text: line, kind: 'comment' }]
    const tokens = []
    const mdRe = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g
    let last = 0
    let m
    while ((m = mdRe.exec(line)) !== null) {
      if (m.index > last) tokens.push({ text: line.slice(last, m.index), kind: 'plain' })
      const tok = m[0]
      tokens.push({ text: tok, kind: tok.startsWith('`') ? 'string' : tok.startsWith('**') ? 'keyword' : 'attr' })
      last = m.index + tok.length
    }
    if (last < line.length) tokens.push({ text: line.slice(last), kind: 'plain' })
    return tokens
  }

  if (kindLang === 'css') {
    const tokens = []
    const cssRe = /(\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|var\(--[a-zA-Z0-9_-]+\)|--[a-zA-Z0-9_-]+|#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|ms|s|deg)?\b|@[a-z-]+|[a-z-]+(?=\s*:))/g
    let last = 0
    let m
    while ((m = cssRe.exec(line)) !== null) {
      if (m.index > last) tokens.push({ text: line.slice(last, m.index), kind: 'plain' })
      const tok = m[0]
      let kind = 'plain'
      if (tok.startsWith('/*')) kind = 'comment'
      else if (tok.startsWith('"') || tok.startsWith('\'')) kind = 'string'
      else if (tok.startsWith('@')) kind = 'keyword'
      else if (tok.startsWith('--') || tok.startsWith('var(')) kind = 'type'
      else if (tok.startsWith('#') || /^\d/.test(tok)) kind = 'number'
      else kind = 'attr'
      tokens.push({ text: tok, kind })
      last = m.index + tok.length
    }
    if (last < line.length) tokens.push({ text: line.slice(last), kind: 'plain' })
    return tokens
  }

  if (kindLang === 'json') {
    const tokens = []
    const jsonRe = /("(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g
    let last = 0
    let m
    while ((m = jsonRe.exec(line)) !== null) {
      if (m.index > last) tokens.push({ text: line.slice(last, m.index), kind: 'plain' })
      const tok = m[0]
      let kind = 'plain'
      if (tok.startsWith('"')) {
        const after = line.slice(m.index + tok.length)
        kind = /^\s*:/.test(after) ? 'attr' : 'string'
      } else if (CODE_KEYWORDS.json.has(tok)) {
        kind = 'keyword'
      } else {
        kind = 'number'
      }
      tokens.push({ text: tok, kind })
      last = m.index + tok.length
    }
    if (last < line.length) tokens.push({ text: line.slice(last), kind: 'plain' })
    return tokens
  }

  const kwSet = CODE_KEYWORDS[kindLang] || CODE_KEYWORDS.js
  const hasHashComment = kindLang === 'py' || kindLang === 'sh'
  const isSql = kindLang === 'sql'
  const tokenRe = isSql
    ? /(--.*$|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : hasHashComment
      ? /(#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\$[A-Za-z_][A-Za-z0-9_]*|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
      : /(\/\/.*$|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g

  const tokens = []
  let last = 0
  let m
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) tokens.push({ text: line.slice(last, m.index), kind: 'plain' })
    const tok = m[0]
    let kind = 'plain'
    if (
      tok.startsWith('//')
      || tok.startsWith('/*')
      || (hasHashComment && tok.startsWith('#'))
      || (isSql && tok.startsWith('--'))
    ) {
      kind = 'comment'
    } else if (tok.startsWith('"') || tok.startsWith('\'') || tok.startsWith('`')) {
      kind = 'string'
    } else if (/^\d/.test(tok)) {
      kind = 'number'
    } else if (tok.startsWith('$')) {
      kind = 'attr'
    } else if (kwSet.has(isSql ? tok.toLowerCase() : tok)) {
      kind = 'keyword'
    } else if (!isSql && /^[A-Z][A-Za-z0-9_]*$/.test(tok)) {
      kind = 'type'
    }
    tokens.push({ text: tok, kind })
    last = m.index + tok.length
  }
  if (last < line.length) tokens.push({ text: line.slice(last), kind: 'plain' })
  return tokens
}
