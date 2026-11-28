/**
 * Structured digest parser, universal multi-agent runtime footer extractor,
 * compaction parser, recursive inline/block Markdown AST parser, Mermaid spec parser,
 * chartable GFM table detector, and humanized tool-verb classifier (V8).
 *
 * PURE JS — ZERO React imports (safe to import directly from `node --test`).
 */
import { stripAnsi } from './ansi.js'

const DECORATIVE_LINE_RE = /^[\s─━═┄┈┌┐└┘├┤┬┴┼╭╮╰╯│┃║▀▄█▌▐░▒▓·•*_=~-]+$/

// Terminal chrome & interactive footer hints that should not clutter the Conversation view.
const TERMINAL_CHROME_RE = /^(?:esc\s+to\s+cancel(?:\s+.*)?|ctrl\+[a-z]\s+to\s+\S+(?:\s+.*)?|\?\s+for\s+shortcuts(?:\s+.*)?|[←→↑↓◀▶]\s+for\s+\S+(?:\s+.*)?|f\d{1,2}\s+to\s+\S+(?:\s+.*)?|shift\+tab\s+to\s+\S+(?:\s+.*)?|alt\+[a-z]\s+\S+(?:\s+.*)?|enter\s+to\s+\S+(?:\s+.*)?|tab\s+to\s+\S+(?:\s+.*)?|press\s+.*to\s+.*|[└╰├│─]+\s*Tip:\s+.*|Tip:\s+(?:use|press|try|run|type|hit|you\s+can)\b.*|>\s*|❯\s*|›\s*)$/i

// Single segment inside a composite footer hint/warning row (e.g. `← for agents · ? for shortcuts   ⚠ 1 warning · f2 to view`).
const FOOTER_HINT_SEG_RE = /^(?:[←→↑↓◀▶]\s+for\s+\S+(?:\s+\S+){0,3}|\?\s+for\s+shortcuts|esc\s+to\s+cancel|(?:ctrl|alt|shift)\+[a-z0-9]+(?:\s+\S+){0,4}|f\d{1,2}\s+to\s+\S+(?:\s+\S+){0,3}|enter\s+to\s+\S+(?:\s+\S+){0,3}|tab\s+to\s+\S+(?:\s+\S+){0,3}|(?:\u26a0\ufe0f?|!|▲)\s*\d+\s+warnings?|\d+\s+warnings?|(?:ctx|context)\s*:?\s*\d+(?:\.\d+)?%(?:\s*(?:…|\.{3}|left|used))?|\d+(?:\.\d+)?%\s*(?:ctx|context)(?:\s*(?:…|\.{3}|left|used))?|\d+\s+subagents?(?:\(s\))?)$/i

const WARNING_BADGE_RE = /(?:\u26a0\ufe0f?|▲)\s*(\d+)\s+warnings?\b/i
const WARNING_HINT_RE = /\b(f\d{1,2}\s+to\s+\S+(?:\s+\S+)?|(?:ctrl|alt|shift)\+[a-z0-9]+\s+to\s+\S+(?:\s+\S+)?)\b/i
const CONTEXT_PERCENT_SEG_RE = /^(?:(?:ctx|context)\s*:?\s*(\d+(?:\.\d+)?)%|(\d+(?:\.\d+)?)%\s*(?:ctx|context)?)(?:\s*(?:…|\.{3}|used|left))?$/i
const BARE_BRANCH_NAMES = new Set(['main', 'master', 'develop', 'dev', 'staging', 'production', 'prod', 'head', 'canary', 'next'])
const SLASH_BRANCH_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+$/
const WORKSPACE_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,72}$/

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
  s = s.replace(/^(?:esc\s+to\s+cancel|\?\s+for\s+shortcuts|[←→↑↓◀▶]\s+for\s+\S+|shift\+tab\s+to\s+\S+(?:\s+\S+)?|ctrl\+[a-z]\s+to\s+\S+(?:\s+\S+)?)(?:\s{2,}|\s*[·•|]\s*)/i, '')
  s = s.replace(/(?:\s{2,}|\s*[·•|]\s*)(?:esc\s+to\s+cancel|\?\s+for\s+shortcuts|[←→↑↓◀▶]\s+for\s+\S+|f\d{1,2}\s+to\s+\S+(?:\s+\S+)?|shift\+tab\s+to\s+\S+(?:\s+\S+)?|ctrl\+[a-z]\s+to\s+\S+(?:\s+\S+)?|alt\+[a-z]\s+\S+(?:\s+\S+)?)$/i, '')
  return s.trim()
}

function parseFooterWarningsLine(trimmed) {
  if (!trimmed || trimmed.length > 320) return null
  const warnMatch = trimmed.match(WARNING_BADGE_RE)
  if (!warnMatch) return null
  const count = Number.parseInt(warnMatch[1], 10)
  if (!Number.isFinite(count) || count <= 0) return null
  const afterWarn = trimmed.slice((warnMatch.index ?? 0) + warnMatch[0].length)
  const hintMatch = afterWarn.match(WARNING_HINT_RE) || trimmed.match(WARNING_HINT_RE)
  return {
    count,
    hint: hintMatch ? hintMatch[1].trim() : null,
  }
}

function isFooterChromeLine(trimmed) {
  if (!trimmed || trimmed.length > 420) return false
  if (TERMINAL_CHROME_RE.test(trimmed)) return true
  const segments = trimmed
    .split(/\s*[·•|]\s*|\s{2,}/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (segments.length === 0) return false
  return segments.every((seg) => FOOTER_HINT_SEG_RE.test(seg))
}

/**
 * Parse a single plain (ANSI-stripped) line as a runtime footer bar.
 * Supports agy, claude, codex (including `GPT-6.2-Sol xhigh · workspace · branch · Context 39% …`),
 * pi, and opencode footers.
 * Returns `{ mode, profile, model, effort, workspaceSlug?, branch?, contextPercent?, warnings?, raw }` or `null`.
 */
export function parseRuntimeFooterLine(trimmed) {
  if (!trimmed || trimmed.length > 420) return null
  if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) return null
  if (/^\s*[●○◌◉•▸▶\u2800-\u28ff\s]*Swarm\(/i.test(trimmed)) return null

  const cleaned = stripRuntimeChromeHints(trimmed)
  if (!cleaned || cleaned.length > 260) return null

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

  const rawParts = (hasDotSep ? cleaned.split(/\s*[·•|]\s*|\s{3,}/) : cleaned.split(/\s{2,}/))
    .map((p) => p.trim())
    .filter(Boolean)

  if (rawParts.length < 2 || rawParts.length > 9) return null

  let mode = null
  let profile = null
  let model = null
  let effort = null
  let workspaceSlug = null
  let branch = null
  let contextPercent = null
  let warnings = parseFooterWarningsLine(trimmed)
  const unknown = []

  for (let idx = 0; idx < rawParts.length; idx += 1) {
    const seg = rawParts[idx].replace(/\s*(?:…|\.{3})$/, '').trim()
    if (!seg) continue

    const ctxMatch = seg.match(CONTEXT_PERCENT_SEG_RE)
    if (ctxMatch) {
      const pctNum = Number(ctxMatch[1] ?? ctxMatch[2])
      if (Number.isFinite(pctNum)) {
        contextPercent = Math.max(0, Math.min(100, Math.round(pctNum * 10) / 10))
      }
      continue
    }

    if (WARNING_BADGE_RE.test(seg) || FOOTER_HINT_SEG_RE.test(seg) || RUNTIME_IGNORED_SEGMENT_RE.test(seg)) {
      continue
    }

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

    // Space-separated `<Model> <Effort>` token such as `GPT-6.2-Sol xhigh` or `Claude Opus 4.5 high`
    if (!model && !CJK_RE.test(seg)) {
      const modelEffortMatch = seg.match(/^(.+?)\s+(xhigh|extra-high|high|medium|med|low|minimal|min|max|thinking|extended)$/i)
      if (modelEffortMatch && MODEL_NAME_RE.test(modelEffortMatch[1])) {
        const candidateModel = modelEffortMatch[1].trim()
        const candidateEffort = RUNTIME_EFFORTS.get(modelEffortMatch[2].toLowerCase())
        if (candidateEffort && !(candidateEffort === 'max' && !/\d/.test(candidateModel))) {
          model = candidateModel
          if (!effort) effort = candidateEffort
          continue
        }
      }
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

  // Assign remaining short non-CJK tokens to branch / workspaceSlug / model / profile.
  const hasSlashBranchAhead = unknown.some((s) => SLASH_BRANCH_RE.test(s) && !s.includes('://') && !MODEL_NAME_RE.test(s))
  for (const seg of unknown) {
    if (CJK_RE.test(seg) || seg.length > 76 || /[。！？!?]$/.test(seg)) return null

    if (!branch && SLASH_BRANCH_RE.test(seg) && !seg.includes('://') && !MODEL_NAME_RE.test(seg)) {
      branch = seg
      continue
    }
    if (!branch && BARE_BRANCH_NAMES.has(seg.toLowerCase()) && (model || workspaceSlug || contextPercent !== null)) {
      branch = seg
      continue
    }
    if (!model && seg.length <= 42 && !SLASH_BRANCH_RE.test(seg) && /[A-Za-z].*\d|[-/]/.test(seg)) {
      model = seg
      continue
    }
    if (
      !workspaceSlug
      && (model || mode || contextPercent !== null)
      && WORKSPACE_SLUG_RE.test(seg)
      && (seg.includes('-') || seg.includes('_') || seg.includes('.') || hasSlashBranchAhead || Boolean(branch) || contextPercent !== null)
    ) {
      workspaceSlug = seg
      continue
    }
    if (!profile && /^[A-Za-z][A-Za-z0-9 _-]{1,28}$/.test(seg)) {
      profile = seg
      continue
    }
    return null
  }

  const coreFilled = Number(Boolean(mode))
    + Number(Boolean(profile))
    + Number(Boolean(model))
    + Number(Boolean(effort))
    + Number(contextPercent !== null)
    + Number(Boolean(branch))
  if (coreFilled < 2) return null
  if (!model && !(mode && (effort || profile || contextPercent !== null))) return null

  const result = {
    mode,
    profile,
    model,
    effort,
    raw: trimmed,
  }
  if (workspaceSlug) result.workspaceSlug = workspaceSlug
  if (branch) result.branch = branch
  if (contextPercent !== null) result.contextPercent = contextPercent
  if (warnings) result.warnings = warnings
  return result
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
  let footerWarnings = null
  let warningsRaw = null

  // Scan from bottom upward so the newest footer/activity wins.
  const tailStart = Math.max(0, nonEmpty.length - 16)
  for (let i = nonEmpty.length - 1; i >= 0; i -= 1) {
    const line = nonEmpty[i]

    if (i >= tailStart && !footerWarnings) {
      const warn = parseFooterWarningsLine(line)
      if (warn) {
        footerWarnings = warn
        warningsRaw = line
      }
    }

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

  if (footerWarnings) {
    if (runtime) {
      if (!runtime.warnings) runtime = { ...runtime, warnings: footerWarnings }
    } else {
      runtime = {
        mode: null,
        profile: null,
        model: null,
        effort: null,
        warnings: footerWarnings,
        raw: warningsRaw,
      }
    }
  }

  return {
    runtime,
    swarm,
    liveActivity: liveActivity || fallbackActivity,
  }
}

function isNoiseChromeLine(trimmed) {
  if (isFooterChromeLine(trimmed)) return true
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
  const workspaceSlug = s?.workspaceSlug || m?.workspaceSlug || null
  const branch = s?.branch || m?.branch || null
  const contextPercent = Number.isFinite(s?.contextPercent)
    ? s.contextPercent
    : Number.isFinite(m?.contextPercent)
      ? m.contextPercent
      : null
  const warnings = s?.warnings && s.warnings.count > 0
    ? s.warnings
    : m?.warnings && m.warnings.count > 0
      ? m.warnings
      : null

  if (!mode && !profile && !model && !modelId && !effort && !workspaceSlug && !branch && contextPercent === null && !warnings) {
    return null
  }

  const merged = {
    mode,
    modeTone: modeToneFor(mode),
    profile,
    model: model || modelId,
    modelId,
    effort,
    raw,
  }
  if (workspaceSlug) merged.workspaceSlug = workspaceSlug
  if (branch) merged.branch = branch
  if (contextPercent !== null) merged.contextPercent = contextPercent
  if (warnings) merged.warnings = warnings
  return merged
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
  'json', 'jsonc', 'jsonl', 'csv', 'tsv', 'css', 'scss', 'less', 'html', 'htm', 'svg',
  'md', 'mdx', 'markdown', 'txt', 'log', 'yml', 'yaml', 'toml', 'ini', 'env',
  'py', 'pyi', 'go', 'rs', 'rb', 'java', 'kt', 'swift', 'c', 'cc', 'cpp', 'h', 'hpp',
  'sh', 'bash', 'zsh', 'sql', 'graphql', 'gql', 'proto', 'dockerfile', 'lock', 'xml',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'avif', 'pdf', 'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm', 'mov',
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


/* ------------------------------------------------------------------- V8 Recursive Inline Markdown Tokenizer */

const MAX_INLINE_DEPTH = 8
const UNICODE_BAR_RE = /^\[?([█▓▒■●▰]+[░▒□○▱]*|[░▒□○▱]+[█▓■●▰]+)\]?(?:\s*(\d+(?:\.\d+)?)%)?/
const FILE_LINE_ANCHOR_RE = /(?:#L(\d+(?:-L?\d+)?)|:(\d+(?:-\d+)?))$/i

function pushTextToken(out, text) {
  if (!text) return
  const prev = out[out.length - 1]
  if (prev && prev.type === 'text') {
    prev.text += text
  } else {
    out.push({ type: 'text', text })
  }
}

function findInlineCodeEnd(src, start) {
  let ticks = 0
  while (start + ticks < src.length && src[start + ticks] === '`') ticks += 1
  if (ticks === 0) return null
  let i = start + ticks
  while (i < src.length) {
    if (src[i] === '`') {
      let run = 0
      while (i + run < src.length && src[i + run] === '`') run += 1
      if (run === ticks) {
        let body = src.slice(start + ticks, i)
        if (ticks > 1 && body.startsWith(' ') && body.endsWith(' ') && body.trim().length > 0) {
          body = body.slice(1, -1)
        }
        return { end: i + run, body }
      }
      i += run
      continue
    }
    i += 1
  }
  return null
}

function findDelimEnd(src, start, delim) {
  const len = delim.length
  let i = start
  while (i <= src.length - len) {
    if (src[i] === '\\' && i + 1 < src.length) {
      i += 2
      continue
    }
    // Skip over inline code spans so delimiters inside backticks do not prematurely close outer formatting!
    if (src[i] === '`') {
      const code = findInlineCodeEnd(src, i)
      if (code) {
        i = code.end
        continue
      }
    }
    if (src.slice(i, i + len) === delim) {
      // Single `*` should not match `**` when closing italic
      if (len === 1 && delim === '*' && src[i + 1] === '*') {
        i += 2
        continue
      }
      return i
    }
    i += 1
  }
  return -1
}

function parseLinkAt(src, start) {
  if (src[start] !== '[') return null
  let i = start + 1
  let bracketDepth = 1
  while (i < src.length && bracketDepth > 0) {
    if (src[i] === '\\' && i + 1 < src.length) {
      i += 2
      continue
    }
    if (src[i] === '`') {
      const code = findInlineCodeEnd(src, i)
      if (code) {
        i = code.end
        continue
      }
    }
    if (src[i] === '[') bracketDepth += 1
    else if (src[i] === ']') bracketDepth -= 1
    i += 1
  }
  if (bracketDepth !== 0 || src[i] !== '(') return null

  const label = src.slice(start + 1, i - 1)
  let j = i + 1
  let parenDepth = 1
  while (j < src.length && parenDepth > 0) {
    if (src[j] === '\\' && j + 1 < src.length) {
      j += 2
      continue
    }
    if (src[j] === '(') parenDepth += 1
    else if (src[j] === ')') parenDepth -= 1
    j += 1
  }
  if (parenDepth !== 0) return null

  const rawHref = src.slice(i + 1, j - 1).trim()
  return { label, rawHref, end: j }
}

function parseFileLinkMeta(rawHref) {
  const trimmed = String(rawHref ?? '').trim()
  if (!trimmed || /^(?:javascript|data|vbscript):/i.test(trimmed)) return null

  let lines = null
  let clean = trimmed
  const anchorMatch = trimmed.match(FILE_LINE_ANCHOR_RE)
  if (anchorMatch) {
    lines = anchorMatch[1] ? `L${anchorMatch[1]}` : `L${anchorMatch[2]}`
    clean = trimmed.slice(0, anchorMatch.index)
  }

  if (/^file:\/\//i.test(clean)) {
    let decoded = clean.slice('file://'.length)
    try {
      decoded = decodeURIComponent(decoded)
    } catch {
      // keep raw path on malformed percent encoding
    }
    if (!decoded) return null
    const relPath = extractRelativeFromFileUrl(trimmed)
    return { path: decoded, relPath: relPath || null, lines }
  }

  const rel = extractSingleRelativeFilePath(clean)
  if (rel) {
    return { path: rel, relPath: rel, lines }
  }
  return null
}

function parseSafeHttpUrl(rawHref) {
  const trimmed = String(rawHref ?? '').trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href
    }
    return null
  } catch {
    return null
  }
}

/**
 * Recursive inline Markdown tokenizer (V8).
 * Handles nested formatting (`**bold `code` bold**`, `***bold italic***`, `*italic*`, `~~strike~~`),
 * safe `http`/`https` links, clickable `file://` file links (`{ type: 'file-link', label, path, relPath, lines }`),
 * atomic inline code spans, and Unicode progress bars (`████░░ 78%` -> `{ type: 'bar', percent, raw }`).
 *
 * @param {string} text
 * @param {number} [depth]
 */
export function parseInlineTokens(text, depth = 0) {
  const src = String(text ?? '')
  if (!src) return []
  if (depth >= MAX_INLINE_DEPTH) return [{ type: 'text', text: src }]

  const out = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]

    // 1. Inline code span (atomic — never recursively parsed)
    if (ch === '`') {
      const code = findInlineCodeEnd(src, i)
      if (code && code.body.length > 0) {
        out.push({ type: 'code', text: code.body })
        i = code.end
        continue
      }
    }

    // 2. Links: `[label](url)` -> `file-link`, `link`, or sanitized fallback text
    if (ch === '[') {
      const link = parseLinkAt(src, i)
      if (link && link.label.length > 0 && link.rawHref.length > 0) {
        const fileMeta = parseFileLinkMeta(link.rawHref)
        if (fileMeta) {
          out.push({
            type: 'file-link',
            label: link.label,
            path: fileMeta.path,
            relPath: fileMeta.relPath,
            lines: fileMeta.lines,
          })
          i = link.end
          continue
        }
        const safeHref = parseSafeHttpUrl(link.rawHref)
        if (safeHref) {
          out.push({
            type: 'link',
            label: link.label,
            href: safeHref,
            children: parseInlineTokens(link.label, depth + 1),
          })
          i = link.end
          continue
        }
        // Unsafe or unrecognized scheme: drop URL, safely render label text only
        const safeChildren = parseInlineTokens(link.label, depth + 1)
        for (const child of safeChildren) {
          if (child.type === 'text') pushTextToken(out, child.text)
          else out.push(child)
        }
        i = link.end
        continue
      }
    }

    // 3. Bold + Italic `***...***`
    if (src.startsWith('***', i) && src[i + 3] && src[i + 3] !== ' ') {
      const end = findDelimEnd(src, i + 3, '***')
      if (end > i + 3) {
        const inner = src.slice(i + 3, end)
        out.push({
          type: 'strong',
          children: [{ type: 'em', children: parseInlineTokens(inner, depth + 1) }],
        })
        i = end + 3
        continue
      }
    }

    // 4. Bold `**...**`
    if (src.startsWith('**', i) && src[i + 2] && src[i + 2] !== ' ') {
      const end = findDelimEnd(src, i + 2, '**')
      if (end > i + 2) {
        const inner = src.slice(i + 2, end)
        out.push({
          type: 'strong',
          children: parseInlineTokens(inner, depth + 1),
        })
        i = end + 2
        continue
      }
    }

    // 5. Strikethrough `~~...~~`
    if (src.startsWith('~~', i) && src[i + 2] && src[i + 2] !== ' ') {
      const end = findDelimEnd(src, i + 2, '~~')
      if (end > i + 2) {
        const inner = src.slice(i + 2, end)
        out.push({
          type: 'del',
          children: parseInlineTokens(inner, depth + 1),
        })
        i = end + 2
        continue
      }
    }

    // 6. Italic `*...*`
    if (ch === '*' && src[i + 1] !== '*' && src[i + 1] && src[i + 1] !== ' ' && src[i + 1] !== '\n') {
      const end = findDelimEnd(src, i + 1, '*')
      if (end > i + 1 && !src.slice(i + 1, end).includes('\n')) {
        const inner = src.slice(i + 1, end)
        out.push({
          type: 'em',
          children: parseInlineTokens(inner, depth + 1),
        })
        i = end + 1
        continue
      }
    }

    // 7. Unicode progress bars (`████░░ 78%`, `[▓▓▓░░░] 50%`, `▰▰▰▱▱`)
    if (ch === '[' || /[█▓▒■●▰░□○▱]/.test(ch)) {
      const slice = src.slice(i)
      const barMatch = slice.match(UNICODE_BAR_RE)
      if (barMatch && barMatch[1].length >= 3) {
        const glyphs = barMatch[1]
        const filledCount = (glyphs.match(/[█▓■●▰]/g) || []).length
        const pct = barMatch[2] !== undefined
          ? Math.max(0, Math.min(100, Number(barMatch[2])))
          : Math.round((filledCount / glyphs.length) * 100)
        out.push({
          type: 'bar',
          percent: Number.isFinite(pct) ? pct : 0,
          raw: barMatch[0],
        })
        i += barMatch[0].length
        continue
      }
    }

    pushTextToken(out, ch)
    i += 1
  }

  return out
}

/* ------------------------------------------------------------------- V8 Chartable GFM Table Detector */

const NUMERIC_CELL_RE = /^([$¥€£])?\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*(%|ms|s|tok\/s|tok|kb|mb|gb|k|m)?$/i

function parseNumericTableCell(raw) {
  const clean = String(raw ?? '').replace(/[*`~]/g, '').trim()
  if (!clean) return null
  const m = clean.match(NUMERIC_CELL_RE)
  if (!m) return null
  const num = Number(m[2].replace(/,/g, ''))
  if (!Number.isFinite(num)) return null
  const unit = (m[3] || '').toLowerCase()
  const isPercent = unit === '%'
  let value = num
  if (unit === 'k') value = num * 1000
  else if (unit === 'm') value = num * 1_000_000
  return { value, isPercent, unit }
}

/**
 * Detect whether a GFM Markdown table has a label column + >= 1 numeric/percent column (>= 2 rows)
 * suitable for 1-click inline ECharts visualization.
 *
 * @param {string[]} header
 * @param {string[][]} rows
 */
export function detectChartableTable(header, rows) {
  if (!Array.isArray(header) || header.length < 2 || !Array.isArray(rows) || rows.length < 2) {
    return { chartable: false, labelCol: 0, valueCols: [], data: [] }
  }

  const colStats = header.map((name, index) => {
    let nonEmpty = 0
    let numericCount = 0
    let percentCount = 0
    const parsedValues = []

    for (const row of rows) {
      const cell = Array.isArray(row) ? (row[index] ?? '') : ''
      const trimmed = String(cell).trim()
      if (trimmed !== '') nonEmpty += 1
      const parsed = parseNumericTableCell(trimmed)
      if (parsed) {
        numericCount += 1
        if (parsed.isPercent) percentCount += 1
        parsedValues.push(parsed.value)
      } else {
        parsedValues.push(null)
      }
    }

    const isNumeric = numericCount >= 2 && nonEmpty > 0 && numericCount / nonEmpty >= 0.7
    return {
      index,
      name: String(name ?? '').replace(/[*`~]/g, '').trim() || `Col ${index + 1}`,
      isNumeric,
      isPercent: isNumeric && percentCount >= numericCount / 2,
      parsedValues,
    }
  })

  const nonNumericCol = colStats.find((c) => !c.isNumeric)
  const labelCol = nonNumericCol ? nonNumericCol.index : 0
  const valueCols = colStats
    .filter((c) => c.index !== labelCol && c.isNumeric)
    .map((c) => ({
      index: c.index,
      name: c.name,
      isPercent: c.isPercent,
    }))

  if (valueCols.length === 0) {
    return { chartable: false, labelCol, valueCols: [], data: [] }
  }

  const data = rows.map((row, ri) => {
    const label = String(Array.isArray(row) ? (row[labelCol] ?? '') : '')
      .replace(/[*`~]/g, '')
      .trim() || `#${ri + 1}`
    const values = valueCols.map((vc) => {
      const val = colStats[vc.index].parsedValues[ri]
      return Number.isFinite(val) ? val : 0
    })
    return { label, values }
  })

  return {
    chartable: true,
    labelCol,
    valueCols,
    data,
  }
}

/* ------------------------------------------------------------------- V8 Full Block Markdown AST Parser */

const MD_ALERT_TITLES = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
}

const FENCE_OPEN_RE = /^(\s*)(`{3,}|~{3,})([^\n]*)$/
const UL_ITEM_RE = /^(\s*)([-*+])\s+(.*)$/
const OL_ITEM_RE = /^(\s*)(\d+)[.)]\s+(.*)$/
const TABLE_SEP_RE = /^\s*\|?[\s:-]+\|[\s|:-]*$/

function measureIndent(rawSpaces) {
  return String(rawSpaces || '').replace(/\t/g, '  ').length
}

function splitTableRow(rawRow) {
  const trimmed = String(rawRow ?? '').trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  const cells = []
  let cur = ''
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      cur += '|'
      i += 1
    } else if (trimmed[i] === '|') {
      cells.push(cur.trim())
      cur = ''
    } else {
      cur += trimmed[i]
    }
  }
  cells.push(cur.trim())
  return cells
}

function parseTableAlignments(sepLine) {
  return splitTableRow(sepLine).map((cell) => {
    const s = cell.trim()
    if (s.startsWith(':') && s.endsWith(':')) return 'center'
    if (s.endsWith(':')) return 'right'
    return 'left'
  })
}

function matchListLine(line) {
  const ul = line.match(UL_ITEM_RE)
  if (ul) return { type: 'ul', indent: measureIndent(ul[1]), text: ul[3], num: null }
  const ol = line.match(OL_ITEM_RE)
  if (ol) return { type: 'ol', indent: measureIndent(ol[1]), text: ol[3], num: Number.parseInt(ol[2], 10) }
  return null
}

function parseFencedBlockAt(lines, startIdx) {
  const open = lines[startIdx].match(FENCE_OPEN_RE)
  if (!open) return null
  const indentLen = measureIndent(open[1])
  const fenceChar = open[2][0]
  const fenceLen = open[2].length
  const lang = open[3].trim().split(/\s+/)[0] || ''
  const closeRe = new RegExp(`^\\s*${fenceChar === '`' ? '`' : '~'}{${fenceLen},}\\s*$`)
  const codeLines = []
  let i = startIdx + 1
  while (i < lines.length && !closeRe.test(lines[i])) {
    const raw = lines[i]
    if (indentLen > 0) {
      let stripped = 0
      let pos = 0
      while (pos < raw.length && stripped < indentLen && (raw[pos] === ' ' || raw[pos] === '\t')) {
        stripped += raw[pos] === '\t' ? 2 : 1
        pos += 1
      }
      codeLines.push(raw.slice(pos))
    } else {
      codeLines.push(raw)
    }
    i += 1
  }
  if (i < lines.length) i += 1
  const content = codeLines.join('\n')
  const node = lang.toLowerCase() === 'mermaid'
    ? { type: 'mermaid', lang: 'mermaid', content }
    : { type: 'code', lang, content }
  return { node, nextIdx: i }
}

function parseListBlock(lines, startIdx, baseIndent, listType) {
  const items = []
  let i = startIdx
  let startNum = null

  while (i < lines.length) {
    const line = lines[i]
    if (line.trim() === '') {
      // Look ahead past blank lines to decide whether list continues (loose list)
      let look = i
      while (look < lines.length && lines[look].trim() === '') look += 1
      if (look >= lines.length) break
      const nextList = matchListLine(lines[look])
      if (nextList && nextList.indent >= baseIndent && (nextList.indent > baseIndent || nextList.type === listType)) {
        i = look
        continue
      }
      const nextIndent = measureIndent(lines[look].match(/^(\s*)/)[1])
      if (nextIndent > baseIndent && items.length > 0) {
        i = look
        continue
      }
      break
    }

    const listMatch = matchListLine(line)
    if (listMatch) {
      if (listMatch.indent < baseIndent) break
      if (listMatch.indent === baseIndent) {
        if (listMatch.type !== listType) break
        if (startNum === null && listType === 'ol' && Number.isFinite(listMatch.num)) {
          startNum = listMatch.num
        }
        let text = listMatch.text
        let task = null
        const taskMatch = text.match(/^\[([ xX])\]\s+(.*)$/)
        if (taskMatch) {
          task = { checked: taskMatch[1].toLowerCase() === 'x' }
          text = taskMatch[2]
        }
        items.push({ text, task, children: [] })
        i += 1
        continue
      }
      // Strictly deeper indentation -> recursive nested sub-list attached to current item!
      if (items.length > 0) {
        const sub = parseListBlock(lines, i, listMatch.indent, listMatch.type)
        items[items.length - 1].children.push(sub.node)
        i = sub.nextIdx
        continue
      }
      break
    }

    // Indented fenced code block inside current list item
    const fenceOpen = line.match(FENCE_OPEN_RE)
    if (fenceOpen && items.length > 0 && measureIndent(fenceOpen[1]) > baseIndent) {
      const fenced = parseFencedBlockAt(lines, i)
      if (fenced) {
        items[items.length - 1].children.push(fenced.node)
        i = fenced.nextIdx
        continue
      }
    }

    // Indented continuation line for current list item
    const lineIndent = measureIndent(line.match(/^(\s*)/)[1])
    if (lineIndent > baseIndent && items.length > 0) {
      const cur = items[items.length - 1]
      cur.text = cur.text ? `${cur.text}\n${line.trim()}` : line.trim()
      i += 1
      continue
    }

    break
  }

  const hasTasks = items.some((it) => Boolean(it.task))
  const node = {
    type: listType,
    items,
    ...(hasTasks ? { hasTasks: true } : {}),
    ...(listType === 'ol' && startNum !== null && startNum !== 1 ? { start: startNum } : {}),
  }
  return { node, nextIdx: i }
}

/**
 * Full V8 block Markdown AST parser supporting fenced code blocks, Mermaid blocks,
 * headings (#-####), GitHub Alerts, blockquotes, GFM tables (with column alignments &
 * chartable detection), and true recursive multi-level nested lists & tasklists.
 *
 * @param {string} text
 */
export function parseRichMarkdownAst(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  const out = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    if (line.trim() === '') {
      i += 1
      continue
    }

    // 1. Fenced code block (including ```mermaid)
    const fenceMatch = line.match(FENCE_OPEN_RE)
    if (fenceMatch && measureIndent(fenceMatch[1]) <= 3) {
      const fenced = parseFencedBlockAt(lines, i)
      if (fenced) {
        out.push(fenced.node)
        i = fenced.nextIdx
        continue
      }
    }

    // 2. Headings (#-####, plus #####/###### clamped to 4)
    if (/^#{1,6}\s+/.test(line)) {
      const level = Math.min(4, line.match(/^#+/)[0].length)
      out.push({ type: 'heading', level, content: line.replace(/^#{1,6}\s+/, '') })
      i += 1
      continue
    }

    // 3. Horizontal rule
    if (/^(?:---|\*\*\*|___)\s*$/.test(line)) {
      out.push({ type: 'hr' })
      i += 1
      continue
    }

    // 4. Blockquote / GitHub Alerts (`> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]`)
    if (/^>\s?/.test(line)) {
      const quoteLines = []
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''))
        i += 1
      }
      const firstLine = (quoteLines[0] || '').trim()
      const alertMatch = firstLine.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+(.*))?$/i)
      if (alertMatch) {
        const alertKind = alertMatch[1].toLowerCase()
        const inlineFirst = (alertMatch[2] || '').trim()
        const bodyLines = inlineFirst ? [inlineFirst, ...quoteLines.slice(1)] : quoteLines.slice(1)
        out.push({
          type: 'alert',
          alertKind,
          title: MD_ALERT_TITLES[alertKind] || alertMatch[1],
          content: bodyLines.join('\n').trim(),
        })
      } else {
        out.push({ type: 'quote', content: quoteLines.join('\n') })
      }
      continue
    }

    // 5. GFM Table with column alignments & chartable detection
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const header = splitTableRow(line)
      const alignments = parseTableAlignments(lines[i + 1])
      i += 2
      const rows = []
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]))
        i += 1
      }
      const chartMeta = detectChartableTable(header, rows)
      out.push({
        type: 'table',
        header,
        alignments,
        rows,
        chartable: chartMeta.chartable,
        chartMeta,
      })
      continue
    }

    // 6. True recursive multi-level nested lists (`ul`, `ol`, tasklists)
    const listMatch = matchListLine(line)
    if (listMatch) {
      const parsedList = parseListBlock(lines, i, listMatch.indent, listMatch.type)
      out.push(parsedList.node)
      i = parsedList.nextIdx
      continue
    }

    // 7. Prose paragraph
    const para = []
    while (
      i < lines.length
      && lines[i].trim() !== ''
      && !FENCE_OPEN_RE.test(lines[i])
      && !/^#{1,6}\s+/.test(lines[i])
      && !/^(?:---|\*\*\*|___)\s*$/.test(lines[i])
      && !/^>\s?/.test(lines[i])
      && !matchListLine(lines[i])
      && !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]))
    ) {
      para.push(lines[i])
      i += 1
    }
    out.push({ type: 'p', content: para.join('\n') })
  }

  return out
}

/* ------------------------------------------------------------------- V8 Mermaid Diagram Spec Parser */

function unquoteMermaid(raw) {
  let s = String(raw ?? '').trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith('\'') && s.endsWith('\''))) {
    s = s.slice(1, -1)
  }
  return s.replace(/\\n/g, '\n').replace(/<br\s*\/?>/gi, '\n').trim()
}

function parseFlowchartNodeExpr(rawExpr) {
  const s = String(rawExpr ?? '').trim().replace(/;$/, '').trim()
  if (!s) return null
  // Strip optional :::className suffix
  const cleaned = s.replace(/:::[A-Za-z0-9_-]+$/, '').trim()
  const idMatch = cleaned.match(/^([A-Za-z0-9_.-]+)\s*(.*)$/)
  if (!idMatch) return null
  const id = idMatch[1]
  const rest = idMatch[2].trim()
  if (!rest) return { id, label: id, shape: 'rect', explicit: false }

  const shapes = [
    { re: /^\(\["?([\s\S]*?)"?\]\)$/, shape: 'stadium' },
    { re: /^\(\("?([\s\S]*?)"?\)\)$/, shape: 'circle' },
    { re: /^\{\{"?([\s\S]*?)"?\}\}$/, shape: 'hex' },
    { re: /^\[\("?([\s\S]*?)"?\)\]$/, shape: 'cylinder' },
    { re: /^\["?([\s\S]*?)"?\]$/, shape: 'rect' },
    { re: /^\("?([\s\S]*?)"?\)$/, shape: 'round' },
    { re: /^\{"?([\s\S]*?)"?\}$/, shape: 'diamond' },
  ]
  for (const { re, shape } of shapes) {
    const m = rest.match(re)
    if (m) {
      return { id, label: unquoteMermaid(m[1]) || id, shape, explicit: true }
    }
  }
  return { id, label: id, shape: 'rect', explicit: false }
}

function splitOutsideDelims(line, splitChar) {
  const parts = []
  let cur = ''
  let quote = null
  let bracket = 0
  let paren = 0
  let brace = 0
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (quote) {
      cur += ch
      if (ch === quote && line[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '[') bracket += 1
    else if (ch === ']') bracket = Math.max(0, bracket - 1)
    else if (ch === '(') paren += 1
    else if (ch === ')') paren = Math.max(0, paren - 1)
    else if (ch === '{') brace += 1
    else if (ch === '}') brace = Math.max(0, brace - 1)
    else if (ch === splitChar && bracket === 0 && paren === 0 && brace === 0) {
      parts.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) parts.push(cur.trim())
  return parts
}

function tokenizeFlowchartEdgeLine(line) {
  // Scan outside quotes/brackets for Mermaid edge operators
  const parts = []
  let cur = ''
  let quote = null
  let bracket = 0
  let paren = 0
  let brace = 0
  let i = 0

  while (i < line.length) {
    const ch = line[i]
    if (quote) {
      cur += ch
      if (ch === quote && line[i - 1] !== '\\') quote = null
      i += 1
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      cur += ch
      i += 1
      continue
    }
    if (ch === '[') { bracket += 1; cur += ch; i += 1; continue }
    if (ch === ']') { bracket = Math.max(0, bracket - 1); cur += ch; i += 1; continue }
    if (ch === '(') { paren += 1; cur += ch; i += 1; continue }
    if (ch === ')') { paren = Math.max(0, paren - 1); cur += ch; i += 1; continue }
    if (ch === '{') { brace += 1; cur += ch; i += 1; continue }
    if (ch === '}') { brace = Math.max(0, brace - 1); cur += ch; i += 1; continue }

    if (bracket === 0 && paren === 0 && brace === 0) {
      const rest = line.slice(i)
      // Match edge operators: `-->|lbl|`, `-.->|lbl|`, `==>|lbl|`, `---|lbl|`, `-- lbl -->`, `-. lbl .->`, `== lbl ==>`, `-->`, `-.->`, `==>`, `---`
      const opMatch = rest.match(
        /^(?:(-\.->|-\.-|==>+|-->+|---+)\s*(?:\|([^|]*)\|)?|--\s+([^->\n]+?)\s+-->|-\.\s+([^.\n]+?)\s+\.->|==\s+([^=\n]+?)\s+==>)/,
      )
      if (opMatch && cur.trim().length > 0) {
        parts.push({ kind: 'nodes', raw: cur.trim() })
        cur = ''
        const full = opMatch[0]
        let style = 'solid'
        let arrow = true
        let label = ''
        if (opMatch[1]) {
          const sym = opMatch[1]
          if (sym.startsWith('-.')) { style = 'dotted'; arrow = sym.endsWith('>') }
          else if (sym.startsWith('==')) { style = 'thick'; arrow = true }
          else if (sym.endsWith('>')) { style = 'solid'; arrow = true }
          else { style = 'solid'; arrow = false }
          label = unquoteMermaid(opMatch[2] || '')
        } else if (opMatch[3]) {
          style = 'solid'; arrow = true; label = unquoteMermaid(opMatch[3])
        } else if (opMatch[4]) {
          style = 'dotted'; arrow = true; label = unquoteMermaid(opMatch[4])
        } else if (opMatch[5]) {
          style = 'thick'; arrow = true; label = unquoteMermaid(opMatch[5])
        }
        parts.push({ kind: 'edge', style, arrow, label })
        i += full.length
        continue
      }
    }

    cur += ch
    i += 1
  }
  if (cur.trim()) parts.push({ kind: 'nodes', raw: cur.trim() })
  return parts
}

function parseMermaidFlowchart(lines, headerMatch) {
  const direction = (headerMatch[1] || 'TD').toUpperCase()
  const nodeMap = new Map()
  const edges = []
  const subgraphs = []
  const subgraphStack = []

  function upsertNode(expr) {
    const parsed = parseFlowchartNodeExpr(expr)
    if (!parsed) return null
    const existing = nodeMap.get(parsed.id)
    const activeSg = subgraphStack.length > 0 ? subgraphStack[subgraphStack.length - 1] : null
    if (!existing) {
      const node = {
        id: parsed.id,
        label: parsed.label,
        shape: parsed.shape,
        subgraph: activeSg ? activeSg.id : null,
      }
      nodeMap.set(parsed.id, node)
      if (activeSg && !activeSg.nodeIds.includes(parsed.id)) {
        activeSg.nodeIds.push(parsed.id)
      }
      return node
    }
    if (parsed.explicit) {
      existing.label = parsed.label
      existing.shape = parsed.shape
    }
    if (activeSg && !existing.subgraph) {
      existing.subgraph = activeSg.id
      if (!activeSg.nodeIds.includes(existing.id)) activeSg.nodeIds.push(existing.id)
    }
    return existing
  }

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^(?:classDef|class|style|linkStyle|click|direction)\b/i.test(line)) continue

    if (/^end$/i.test(line)) {
      if (subgraphStack.length > 0) subgraphStack.pop()
      continue
    }

    const sgMatch = line.match(/^subgraph\s+([A-Za-z0-9_.-]+)?(?:\s*\["([^"]+)"\]|\s*\[([^\]]+)\]|\s+"([^"]+)"|\s+(.+))?$/i)
    if (sgMatch) {
      const sgId = sgMatch[1] || `sg_${subgraphs.length + 1}`
      const sgTitle = unquoteMermaid(sgMatch[2] || sgMatch[3] || sgMatch[4] || sgMatch[5] || sgId)
      const sg = { id: sgId, title: sgTitle, nodeIds: [] }
      subgraphs.push(sg)
      subgraphStack.push(sg)
      continue
    }

    const tokens = tokenizeFlowchartEdgeLine(line)
    if (tokens.length === 1 && tokens[0].kind === 'nodes') {
      for (const expr of splitOutsideDelims(tokens[0].raw, '&')) {
        upsertNode(expr)
      }
      continue
    }

    if (tokens.length >= 3) {
      for (let t = 0; t + 2 < tokens.length; t += 2) {
        const leftPart = tokens[t]
        const edgeOp = tokens[t + 1]
        const rightPart = tokens[t + 2]
        if (leftPart.kind !== 'nodes' || edgeOp.kind !== 'edge' || rightPart.kind !== 'nodes') continue
        const leftNodes = splitOutsideDelims(leftPart.raw, '&').map(upsertNode).filter(Boolean)
        const rightNodes = splitOutsideDelims(rightPart.raw, '&').map(upsertNode).filter(Boolean)
        for (const ln of leftNodes) {
          for (const rn of rightNodes) {
            edges.push({
              from: ln.id,
              to: rn.id,
              label: edgeOp.label,
              style: edgeOp.style,
              arrow: edgeOp.arrow,
            })
          }
        }
      }
    }
  }

  const nodes = [...nodeMap.values()]
  if (nodes.length === 0) return null
  return {
    type: 'flowchart',
    direction,
    nodes,
    edges,
    subgraphs,
  }
}

function parseMermaidSequence(lines) {
  const partMap = new Map()
  const messages = []
  const notes = []

  function ensurePart(id, label = null, kind = 'participant') {
    const cleanId = String(id || '').trim()
    if (!cleanId) return null
    if (!partMap.has(cleanId)) {
      partMap.set(cleanId, { id: cleanId, label: label || cleanId, kind })
    } else if (label) {
      partMap.get(cleanId).label = label
    }
    return partMap.get(cleanId)
  }

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^(?:autonumber|activate|deactivate|loop|alt|else|opt|par|and|critical|break|rect|end)\b/i.test(line)) {
      continue
    }

    const partMatch = line.match(/^(participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i)
    if (partMatch) {
      ensurePart(partMatch[2], partMatch[3] ? unquoteMermaid(partMatch[3]) : partMatch[2], partMatch[1].toLowerCase())
      continue
    }

    const noteMatch = line.match(/^Note\s+(left\s+of|right\s+of|over)\s+([^:]+):\s*(.*)$/i)
    if (noteMatch) {
      const placeRaw = noteMatch[1].toLowerCase()
      const placement = placeRaw.startsWith('left') ? 'left' : placeRaw.startsWith('right') ? 'right' : 'over'
      const pIds = noteMatch[2].split(',').map((s) => s.trim()).filter(Boolean)
      pIds.forEach((pid) => ensurePart(pid))
      notes.push({
        placement,
        participants: pIds,
        text: unquoteMermaid(noteMatch[3]),
        afterIndex: messages.length - 1,
      })
      continue
    }

    const msgMatch = line.match(/^([A-Za-z0-9_.-]+?)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))([+-])?\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/)
    if (msgMatch) {
      const from = msgMatch[1]
      const op = msgMatch[2]
      const to = msgMatch[4]
      const text = unquoteMermaid(msgMatch[5])
      ensurePart(from)
      ensurePart(to)
      const isDashed = op.startsWith('--')
      const isAsync = op.endsWith(')')
      const arrow = isDashed ? (isAsync ? 'dashed-async' : 'dashed') : (isAsync ? 'async' : 'solid')
      messages.push({ from, to, text, arrow })
    }
  }

  const participants = [...partMap.values()]
  if (participants.length === 0 && messages.length === 0) return null
  return {
    type: 'sequence',
    participants,
    messages,
    notes,
  }
}

function parseMermaidState(lines) {
  const stateMap = new Map()
  const transitions = []

  function ensureState(rawId, isTarget = false) {
    if (rawId === '[*]') {
      const id = isTarget ? '__end__' : '__start__'
      if (!stateMap.has(id)) {
        stateMap.set(id, { id, label: '', isStart: !isTarget, isEnd: isTarget })
      }
      return id
    }
    const id = String(rawId || '').trim()
    if (!id) return null
    if (!stateMap.has(id)) {
      stateMap.set(id, { id, label: id, isStart: false, isEnd: false })
    }
    return id
  }

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^(?:direction|note|end\s+note|\{|\})/i.test(line)) continue

    const aliasMatch = line.match(/^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/i)
    if (aliasMatch) {
      const id = ensureState(aliasMatch[2], false)
      if (id) stateMap.get(id).label = unquoteMermaid(aliasMatch[1])
      continue
    }

    const transMatch = line.match(/^(\[\*\]|[A-Za-z0-9_.-]+?)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.*))?$/)
    if (transMatch) {
      const from = ensureState(transMatch[1], false)
      const to = ensureState(transMatch[2], true)
      if (from && to) {
        transitions.push({ from, to, label: unquoteMermaid(transMatch[3] || '') })
      }
      continue
    }

    const descMatch = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/)
    if (descMatch) {
      const id = ensureState(descMatch[1], false)
      if (id) stateMap.get(id).label = unquoteMermaid(descMatch[2])
    }
  }

  const states = [...stateMap.values()]
  if (states.length === 0) return null
  return {
    type: 'state',
    states,
    transitions,
  }
}

function formatErCard(raw) {
  if (raw === '||') return '1'
  if (raw === '|o' || raw === 'o|') return '0..1'
  if (raw === '}|' || raw === '|{') return '1..*'
  if (raw === '}o' || raw === 'o{') return '0..*'
  return raw
}

function parseMermaidEr(lines) {
  const entityMap = new Map()
  const relations = []
  let activeEntity = null

  function ensureEntity(id) {
    const clean = String(id || '').trim()
    if (!clean) return null
    if (!entityMap.has(clean)) {
      entityMap.set(clean, { id: clean, attributes: [] })
    }
    return entityMap.get(clean)
  }

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (activeEntity) {
      if (line === '}') {
        activeEntity = null
        continue
      }
      const attrMatch = line.match(/^([A-Za-z0-9_<>()[\]-]+)\s+([A-Za-z0-9_-]+)(?:\s+(PK|FK|UK))?/i)
      if (attrMatch) {
        activeEntity.attributes.push({
          type: attrMatch[1],
          name: attrMatch[2],
          key: attrMatch[3] ? attrMatch[3].toUpperCase() : null,
        })
      }
      continue
    }

    const entOpen = line.match(/^([A-Za-z0-9_-]+)\s*\{$/)
    if (entOpen) {
      activeEntity = ensureEntity(entOpen[1])
      continue
    }

    const relMatch = line.match(/^([A-Za-z0-9_-]+)\s+(\|\||\|o|o\||\}\||\|\{|\}o|o\{)(--|\.\.)(\|\||\|o|o\||\}\||\|\{|\}o|o\{)\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/)
    if (relMatch) {
      const from = relMatch[1]
      const to = relMatch[5]
      ensureEntity(from)
      ensureEntity(to)
      relations.push({
        from,
        to,
        leftCard: formatErCard(relMatch[2]),
        rightCard: formatErCard(relMatch[4]),
        identifying: relMatch[3] === '--',
        label: unquoteMermaid(relMatch[6]),
      })
    }
  }

  const entities = [...entityMap.values()]
  if (entities.length === 0) return null
  return {
    type: 'er',
    entities,
    relations,
  }
}

function parseMermaidListArray(rawBracket) {
  const inner = String(rawBracket ?? '').trim().replace(/^\[/, '').replace(/\]$/, '')
  if (!inner) return []
  return splitOutsideDelims(inner, ',').map((item) => unquoteMermaid(item))
}

function parseMermaidXyChart(lines) {
  let title = ''
  let xAxis = []
  let yAxis = ''
  let yRange = null
  const series = []

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    const titleMatch = line.match(/^title\s+(.+)$/i)
    if (titleMatch) {
      title = unquoteMermaid(titleMatch[1])
      continue
    }

    const xMatch = line.match(/^x-axis\s+(?:"[^"]+"\s+)?(\[[^\]]+\])$/i)
    if (xMatch) {
      xAxis = parseMermaidListArray(xMatch[1])
      continue
    }

    const yMatch = line.match(/^y-axis\s+(?:"([^"]+)"\s*)?(?:(-?\d+(?:\.\d+)?)\s*-->\s*(-?\d+(?:\.\d+)?))?$/i)
    if (yMatch && (yMatch[1] || yMatch[2] !== undefined)) {
      if (yMatch[1]) yAxis = yMatch[1].trim()
      if (yMatch[2] !== undefined && yMatch[3] !== undefined) {
        yRange = { min: Number(yMatch[2]), max: Number(yMatch[3]) }
      }
      continue
    }

    const serMatch = line.match(/^(bar|line)\s+(?:"([^"]+)"\s+)?(\[[^\]]+\])$/i)
    if (serMatch) {
      const sType = serMatch[1].toLowerCase()
      const sName = serMatch[2] ? serMatch[2].trim() : (sType === 'bar' ? 'Bar' : 'Line')
      const data = parseMermaidListArray(serMatch[3])
        .map((v) => Number(v))
        .filter((n) => Number.isFinite(n))
      if (data.length > 0) {
        series.push({ type: sType, name: sName, data })
      }
    }
  }

  if (series.length === 0) return null
  if (xAxis.length === 0) {
    const maxLen = Math.max(...series.map((s) => s.data.length))
    xAxis = Array.from({ length: maxLen }, (_, idx) => `#${idx + 1}`)
  }

  return {
    type: 'xychart',
    title,
    xAxis,
    yAxis,
    ...(yRange ? { yRange } : {}),
    series,
  }
}

function parseMermaidPie(lines) {
  let title = ''
  const slices = []

  // Handle inline title on header line (`pie title Tool Mix`)
  const headerTitle = lines[0].match(/\btitle\s+(.+)$/i)
  if (headerTitle) title = unquoteMermaid(headerTitle[1])

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    const titleMatch = line.match(/^title\s+(.+)$/i)
    if (titleMatch) {
      title = unquoteMermaid(titleMatch[1])
      continue
    }
    const sliceMatch = line.match(/^(?:"([^"]+)"|([^:]+?))\s*:\s*(-?\d+(?:\.\d+)?)$/)
    if (sliceMatch) {
      const name = (sliceMatch[1] ?? sliceMatch[2] ?? '').trim()
      const value = Number(sliceMatch[3])
      if (name && Number.isFinite(value) && value >= 0) {
        slices.push({ name, value })
      }
    }
  }

  if (slices.length === 0) return null
  return {
    type: 'pie',
    title,
    slices,
  }
}

/**
 * Parse a Mermaid code block into a structured diagram spec supporting:
 * `flowchart`/`graph`, `sequenceDiagram`, `stateDiagram`/`stateDiagram-v2`,
 * `erDiagram`, `xychart-beta`, and `pie`. Returns `null` on unsupported/malformed input.
 *
 * @param {string} code
 */
export function parseMermaidSpec(code) {
  if (typeof code !== 'string' || !code.trim()) return null
  const lines = code
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/%%.*$/, '').trim())
    .filter((l) => l.length > 0)

  if (lines.length === 0) return null
  const header = lines[0]

  const flowMatch = header.match(/^(?:flowchart|graph)(?:\s+(TD|TB|LR|RL|BT))?\b/i)
  if (flowMatch) return parseMermaidFlowchart(lines, flowMatch)

  if (/^sequenceDiagram\b/i.test(header)) return parseMermaidSequence(lines)
  if (/^stateDiagram(?:-v2)?\b/i.test(header)) return parseMermaidState(lines)
  if (/^erDiagram\b/i.test(header)) return parseMermaidEr(lines)
  if (/^xychart(?:-beta)?\b/i.test(header)) return parseMermaidXyChart(lines)
  if (/^pie\b/i.test(header)) return parseMermaidPie(lines)

  return null
}

/* ------------------------------------------------------------------- V8 Humanized Tool Verb Classifier */

const TOOL_VERB_RULES = [
  {
    re: /^(?:run_command|bash|exec|execute|shell|cmd|sh|ran|running|terminal|command_status|send_command_input|run_workflow)$/i,
    label: '运行命令',
    tone: 'slate',
    kind: 'bash',
  },
  {
    re: /^(?:read_file|view_file|view_file_outline|view_code_item|read|reading|view|viewed|cat|open|open_file|read_resource|get_file)$/i,
    label: '读取文件',
    tone: 'blue',
    kind: 'read',
  },
  {
    re: /^(?:edit_file|replace_file_content|multi_replace_file_content|edit|edited|editing|patch|patched|apply|applied|update|updated|multiedit)$/i,
    label: '编辑代码',
    tone: 'amber',
    kind: 'edit',
  },
  {
    re: /^(?:write_file|write_to_file|write|wrote|create|created)$/i,
    label: '写入文件',
    tone: 'emerald',
    kind: 'write',
  },
  {
    re: /^(?:delete|deleted|delete_file|rm|remove)$/i,
    label: '删除文件',
    tone: 'coral',
    kind: 'delete',
  },
  {
    re: /^(?:search_web|web_search|fetch|fetched|read_url_content|firecrawl|browser|agent_browser|web_fetch)$/i,
    label: '联网检索',
    tone: 'teal',
    kind: 'web',
  },
  {
    re: /^(?:grep_search|grep|rg|find_by_name|find|find_files|glob|codebase_search|search|searched|searching|search_files|list_dir|listed|ls|explored|inspect|checked)$/i,
    label: '检索代码',
    tone: 'indigo',
    kind: 'search',
  },
  {
    re: /^(?:swarm|post_message|read_board|swarm_wait|invoke_subagent|send_message|define_subagent|update_steps|agent|handoff|delegate|spawn)$/i,
    label: 'Swarm 编排',
    tone: 'violet',
    kind: 'swarm',
  },
  {
    re: /^mcp(?:$|[_:-])/i,
    label: 'MCP 工具',
    tone: 'indigo',
    kind: 'mcp',
  },
]

/**
 * Map technical tool call verbs (`run_command`, `read_file`, `edit_file`, `write_file`,
 * `search_web`, `swarm`, `post_message`, ...) to humanized Chinese labels and macOS tones.
 *
 * @param {string} rawVerb
 * @returns {{ label: string, tone: string, kind: string }}
 */
export function humanizeToolVerb(rawVerb) {
  const v = String(rawVerb ?? '').trim()
  if (!v) return { label: '工具调用', tone: 'slate', kind: 'other' }
  for (const rule of TOOL_VERB_RULES) {
    if (rule.re.test(v)) {
      return { label: rule.label, tone: rule.tone, kind: rule.kind }
    }
  }
  return { label: v, tone: 'slate', kind: 'other' }
}
