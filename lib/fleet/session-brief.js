/**
 * Fleet V6 Session Brief Engine:
 *  - Extracts real, non-invented `sessionTitle`, `taskBrief` (<=140 code points),
 *    up to 3 recent milestones (`recentActions`), and lightweight cached `gitMeta`
 *    (`{ branch, worktree, dirtyCount }`) per pane.
 *  - Incrementally cached by `(paneId, transcriptPath, mtimeMs, size, screenRevision)`
 *    with O(1) hits and synchronous non-blocking `getCachedBrief(paneId)`.
 *  - Transcript reads are strictly confined via `lib/transcripts/locate.js` (`readOnlyFlags`).
 *  - Git probes run with `shell: false`, 2s timeout, deduped per cwd with 15s TTL, and never throw.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import nodeFs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeCacheKey } from '../core/cache-hub.js'
import { locate as defaultLocate, readOnlyFlags } from '../transcripts/locate.js'
import { blocksOf, describeInput, isObject, str, timeOf } from '../transcripts/frames.js'
import { stripAnsi } from './model.js'
import { isFooterChromeLine, parseRuntimeFromFooter } from './runtime-status.js'

const TITLE_MAX = 44
const BRIEF_MAX = 140
const ACTION_LABEL_MAX = 80
const MAX_RECENT_ACTIONS = 3
const HEAD_READ_BYTES = 64 * 1024
const TAIL_READ_BYTES = 256 * 1024
const DEFAULT_GIT_TTL_MS = 15_000
const DEFAULT_GIT_TIMEOUT_MS = 2000
const DEFAULT_MAX_CACHE_ENTRIES = 256
const MAX_GIT_OUTPUT_BYTES = 64 * 1024

const KIND_ALIASES = new Map([
  ['pi', 'pi'],
  ['claude', 'claude'],
  ['claude-code', 'claude'],
  ['claudecode', 'claude'],
  ['codex', 'codex'],
  ['agy', 'agy'],
  ['antigravity', 'agy'],
  ['antigravity-cli', 'agy'],
])

const GENERIC_EXACT = new Set([
  'agy',
  'antigravity',
  'antigravity-cli',
  'claude',
  'claude-code',
  'claude code',
  'claudecode',
  'codex',
  'codex-cli',
  'pi',
  'π',
  'opencode',
  'zsh',
  '-zsh',
  'bash',
  '-bash',
  'sh',
  '-sh',
  'fish',
  '-fish',
  'csh',
  'tcsh',
  'ksh',
  'dash',
  'nu',
  'nushell',
  'pwsh',
  'powershell',
  'cmd',
  'cmd.exe',
  'tmux',
  'herdr',
  'node',
  'bun',
  'python',
  'python3',
  'ssh',
  'vim',
  'nvim',
  'less',
  'man',
  'terminal',
  'shell',
  'agent',
  'default',
  'untitled',
])

const MEANINGLESS_DIR_NAMES = new Set([
  '',
  '/',
  '.',
  '..',
  'tmp',
  'var',
  'private',
  'home',
  'users',
  'root',
  'opt',
  'etc',
  'usr',
])

const CLAUDE_INJECTED = /^\s*<(?:command-name|command-message|command-args|local-command-(?:caveat|stdout|stderr)|system-reminder|bash-input|bash-stdout|bash-stderr|task-notification)\b/
const CODEX_INJECTED = /^\s*(?:<(?:environment_context|user_instructions|turn_aborted|permissions[ _]instructions|collaboration_mode|skills_instructions|user_shell_command)\b|# AGENTS\.md instructions)/
const AGY_SYSTEM_TAG = /^\s*(?:The following is a <SYSTEM_MESSAGE>|<SYSTEM_MESSAGE\b)/i
const AGENT_CLI_CMD_RE = /^(?:agy|antigravity(?:-cli)?|claude(?:-code)?|codex(?:-cli)?|pi|opencode)\s+-{1,2}[a-z0-9]/i
const USER_REQUEST_GLOBAL_RE = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/gi
const PROMPT_BOILERPLATE_BLOCKS_RE = /<(?:ADDITIONAL_METADATA|SKILL|PLAN|CONTEXT_SUMMARY|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|environment_context|user_instructions|permissions[ _]instructions|skills_instructions|system-reminder|command-name|command-message|command-args|local-command-(?:caveat|stdout|stderr)|task-notification)\b[^>]*>[\s\S]*?<\/(?:ADDITIONAL_METADATA|SKILL|PLAN|CONTEXT_SUMMARY|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|environment_context|user_instructions|permissions[ _]instructions|skills_instructions|system-reminder|command-name|command-message|command-args|local-command-(?:caveat|stdout|stderr)|task-notification)>/gi
const UNCLOSED_PROMPT_BOILERPLATE_RE = /<(?:ADDITIONAL_METADATA|SKILL|PLAN|CONTEXT_SUMMARY|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|environment_context|user_instructions|permissions[ _]instructions|skills_instructions|system-reminder)\b[^>]*>[\s\S]*$/i
const COMPACTION_HEADER_RE = /^\s*(?:\[\[compaction\|[^\]]*\]\]|#\s*Resuming from a compaction\b|This session is being continued from a previous conversation\b)/i

const LEADING_STATUS_GLYPHS = /^[\s✳✴✵✶✷✸✹✺✻✼✽✾✿❀❁❂❃❄❅❆❇❈❉❊❋●○◉◎◐◑◒◓◔◕•·▪▫◆◇▶▷▸▹►⏸⏹⏺⏳⌛✓✔✗✘⚡★☆⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣿]+/u
const PI_PREFIX_RE = /^π\s*[-–—·:|]/u
const USER_AT_HOST_RE = /^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+(?::.*|\s+.*)?$/
const BARE_PATH_RE = /^(?:~(?:\/.*)?|\/.*|\.{1,2}[\\/].*|[A-Za-z]:\\.*)$/
const SLASH_CMD_PREFIX_RE = /^(?:(?:\[\/[a-z][a-z0-9_-]*\]|\/[a-z][a-z0-9_-]*)(?:\s+|$))+/i
const URL_RE = /\b(?:https?|file):\/\/[^\s<>)\]]+/gi
const HAS_WORDS_RE = /[\p{L}\p{N}]/u
const BOX_BORDER_CHARS = '│┃║╎┆┊'
const DECORATIVE_LINE_RE = /^[\s─━═┄┈┌┐└┘├┤┬┴┼╭╮╯╰\-_=~*#·•│┃║]+$/
const FOOTER_NOISE_RE = /^(?:esc\b|press\s+enter|ctrl\+|shift\+|alt\+|tab\s+to\b|enter\s+to\b|\?\s*for\s+shortcuts|←\s*for\s+agents|->\s*for\s+agents|f\d{1,2}\s+to\s+view|\u26a0\ufe0f?\s*\d+\s+warnings?|(?:ctx|context)\s*[:=]?\s*\d+(?:\.\d+)?\s*%|\d+(?:\.\d+)?\s*%\s*(?:ctx|context|used|left))/i
const INLINE_FOOTER_CHROME_RE = /(?:\s*[·•|]\s*|\s{2,})(?:←\s*for\s+agents|\?\s*for\s+shortcuts|\u26a0\ufe0f?\s*\d+\s+warnings?|f\d{1,2}\s+to\s+view|(?:ctx|context)\s*[:=]?\s*\d+(?:\.\d+)?\s*%|\d+(?:\.\d+)?\s*%\s*(?:ctx|context|used|left))(?:\s*(?:…|\.{3}))?/gi
const LIVE_SPINNER_LINE_RE = /^[\u2801-\u28ff◐◓◑◒✶✳✢✻✽]\s+.+?(?:\d+(?:\.\d+)?(?:ms|[hms])|\.{3}|…)$/i
const SCREEN_PROMPT_RE = /^(?:❯|›|»|>\s+(?!>)|(?:user|you)\s*:\s*)\s*(.+)$/i
const SCREEN_HEADING_RE = /^#{1,3}\s+(.+)$/
const PICKER_OPTION_RE = /^\d+[.)]\s+(?:yes|no|allow|deny|always|cancel|approve|reject|skip|ok)\b/i
const GENERIC_BRANCH_NAMES = new Set(['main', 'master', 'head', 'develop', 'dev'])
const GENERIC_TAB_LABEL_RE = /^(?:main|default|tab[-_\s]?\d+|window[-_\s]?\d+|pane[-_\s]?\d+)$/i
const PROMPT_NOISE_RE = /^(?:[$%#>❯›➜λ]\s*|[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+[:\s].*[$%#>❯]\s*)$/
const QUESTION_RE = /[?？]\s*(?:[(\[][^)\]]{0,24}[)\]])?$/u

const EDIT_VERB_RE = /(?:edit|write|patch|create_file|replace|str_replace|apply_patch|multi_replace|delete_file|remove_file|rename|notebook)/i
const RUN_VERB_RE = /(?:bash|shell|exec|run_command|command|terminal|sh\b|pytest|cargo|npm|bun|git\b|make|test|build)/i
const READ_VERB_RE = /(?:read|view|open|cat|grep|search|glob|find|ls\b|list|fetch|web|outline|inspect|stat)/i
const APPROVAL_VERB_RE = /(?:approv|ask_user|ask_question|confirm|permission|notify_user)/i

function normalizeKind(kind) {
  if (typeof kind !== 'string') return null
  return KIND_ALIASES.get(kind.trim().toLowerCase()) ?? null
}

function clipCodePoints(value, max) {
  if (typeof value !== 'string' || value === '') return ''
  const limit = Math.max(1, Math.floor(max))
  const points = [...value]
  if (points.length <= limit) return value
  return `${points.slice(0, limit - 1).join('')}…`
}

function cleanOneLine(value) {
  if (typeof value !== 'string') return ''
  return stripAnsi(value).replace(/\s+/g, ' ').trim()
}

function stripLeadingGlyphs(value) {
  return cleanOneLine(value).replace(LEADING_STATUS_GLYPHS, '').trim()
}

function trimBoxBorders(line) {
  let start = 0
  let end = line.length
  while (start < end && (line[start] === ' ' || BOX_BORDER_CHARS.includes(line[start]))) start += 1
  while (end > start && (line[end - 1] === ' ' || BOX_BORDER_CHARS.includes(line[end - 1]))) end -= 1
  return line.slice(start, end)
}

function stripMarkdownInline(text) {
  return text
    .replace(/^(?:>\s*)+/, '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/!?\[([^\]]{0,300})\]\([^)]{0,2000}\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
}

function unwrapPromptText(raw) {
  if (typeof raw !== 'string') return ''
  const requests = []
  for (const match of raw.matchAll(USER_REQUEST_GLOBAL_RE)) {
    const inner = match[1]
      .replace(PROMPT_BOILERPLATE_BLOCKS_RE, '')
      .replace(UNCLOSED_PROMPT_BOILERPLATE_RE, '')
      .trim()
    if (inner !== '') requests.push(inner)
  }
  if (requests.length > 0) return requests.join('\n')
  if (/<USER_REQUEST>/i.test(raw)) return ''
  return raw
    .replace(PROMPT_BOILERPLATE_BLOCKS_RE, '')
    .replace(UNCLOSED_PROMPT_BOILERPLATE_RE, '')
    .replace(/<\/?USER_REQUEST>/gi, '')
}

/**
 * Return true if `raw` is empty, a bare agent/shell name (`agy`, `claude`, `codex`, `pi`, `zsh`, `bash`),
 * a `π - ...` prefix, a `user@host:...` prompt title, a bare path, or punctuation-only noise.
 */
export function isGenericTitle(raw) {
  if (typeof raw !== 'string') return true
  const cleaned = stripLeadingGlyphs(raw)
  if (cleaned === '') return true
  if (!HAS_WORDS_RE.test(cleaned)) return true
  const lower = cleaned.toLowerCase()
  if (GENERIC_EXACT.has(lower)) return true
  if (AGENT_CLI_CMD_RE.test(cleaned)) return true
  const prefixedCli = cleaned.replace(/^(?:agy|antigravity(?:-cli)?|claude(?:-code)?|codex(?:-cli)?|pi|opencode)\s*[·•:\-–—]\s*/i, '').trim()
  if (prefixedCli !== cleaned && (prefixedCli === '' || GENERIC_EXACT.has(prefixedCli.toLowerCase()) || AGENT_CLI_CMD_RE.test(prefixedCli))) {
    return true
  }
  if (PI_PREFIX_RE.test(cleaned)) return true
  if (USER_AT_HOST_RE.test(cleaned)) return true
  if (BARE_PATH_RE.test(cleaned)) return true
  return false
}

/**
 * Clean a user prompt or transcript title for compact display:
 * strips leading slash commands (`/plan`, `/swarm`, `/goal`, ...), URLs, markdown noise,
 * and excess whitespace, then clips cleanly to `maxLen` code points (default 44).
 */
export function cleanPromptTitle(raw, maxLen = TITLE_MAX) {
  if (typeof raw !== 'string' || raw.trim() === '') return ''
  if (COMPACTION_HEADER_RE.test(raw)) return ''
  if (
    !/<USER_REQUEST>/i.test(raw)
    && (CLAUDE_INJECTED.test(raw) || CODEX_INJECTED.test(raw) || AGY_SYSTEM_TAG.test(raw))
  ) {
    return ''
  }
  const source = stripAnsi(unwrapPromptText(raw)).trim()
  if (source === '' || COMPACTION_HEADER_RE.test(source)) return ''
  if (CLAUDE_INJECTED.test(source) || CODEX_INJECTED.test(source) || AGY_SYSTEM_TAG.test(source)) {
    return ''
  }

  let candidate = ''
  let inFence = false
  for (const rawLine of source.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence || trimmed === '') continue
    if (/^<\/?[A-Za-z][A-Za-z0-9_-]*(?:\s[^>]*)?>$/.test(trimmed)) continue

    let line = stripMarkdownInline(trimmed)
    line = line.replace(SLASH_CMD_PREFIX_RE, '')
    line = line.replace(URL_RE, ' ')
    line = line.replace(/\s+/g, ' ').trim()
    line = line.replace(/^[:：\-–—·•,，;；\s]+/, '').trim()
    if (line !== '' && HAS_WORDS_RE.test(line)) {
      candidate = line
      break
    }
  }

  if (candidate === '') {
    let fallback = stripMarkdownInline(source.replace(/\s+/g, ' ').trim())
    fallback = fallback.replace(SLASH_CMD_PREFIX_RE, '')
    fallback = fallback.replace(URL_RE, ' ')
    fallback = fallback.replace(/\s+/g, ' ').trim()
    fallback = fallback.replace(/^[:：\-–—·•,，;；\s]+/, '').trim()
    if (fallback !== '' && HAS_WORDS_RE.test(fallback)) {
      candidate = fallback
    }
  }

  return candidate === '' ? '' : clipCodePoints(candidate, maxLen)
}

function repoBasename(cwd) {
  if (typeof cwd !== 'string') return ''
  const trimmed = cwd.trim().replace(/[/\\]+$/, '')
  if (trimmed === '') return ''
  const base = path.basename(trimmed)
  if (MEANINGLESS_DIR_NAMES.has(base.toLowerCase())) return ''
  if (!HAS_WORDS_RE.test(base)) return ''
  return base
}

function isScreenChromeLine(line) {
  if (typeof line !== 'string' || line === '') return true
  if (DECORATIVE_LINE_RE.test(line)) return true
  if (FOOTER_NOISE_RE.test(line)) return true
  if (PROMPT_NOISE_RE.test(line)) return true
  if (LIVE_SPINNER_LINE_RE.test(line)) return true
  if (isFooterChromeLine(line)) return true
  return false
}

function cleanScreenContentLine(rawLine) {
  const bordered = trimBoxBorders(cleanOneLine(rawLine))
  if (bordered === '' || isScreenChromeLine(bordered)) return ''
  const stripped = bordered.replace(INLINE_FOOTER_CHROME_RE, '').replace(/\s+/g, ' ').trim()
  if (stripped === '' || !HAS_WORDS_RE.test(stripped) || isScreenChromeLine(stripped)) return ''
  return stripped
}

function extractScreenTitleCandidate(screenText, maxLen = TITLE_MAX) {
  if (typeof screenText !== 'string' || screenText.trim() === '') return ''
  const lines = stripAnsi(screenText)
    .split(/\r?\n/)
    .map(cleanScreenContentLine)
    .filter(Boolean)
    .slice(-40)

  if (lines.length === 0) return ''

  // Pass 1: prioritize explicit user prompt lines (`> ...`, `❯ ...`, `› ...`) or markdown headings (`# ...`).
  for (const line of lines) {
    const promptMatch = SCREEN_PROMPT_RE.exec(line)
    if (promptMatch) {
      const cleaned = cleanPromptTitle(promptMatch[1], maxLen)
      if (cleaned !== '' && !isGenericTitle(cleaned)) return cleaned
    }
    const headingMatch = SCREEN_HEADING_RE.exec(line)
    if (headingMatch) {
      const cleaned = cleanPromptTitle(headingMatch[1], maxLen)
      if (cleaned !== '' && !isGenericTitle(cleaned)) return cleaned
    }
  }

  // Pass 2: first substantive non-chrome screen line (excluding picker options & trivial tokens).
  for (const line of lines) {
    if (PICKER_OPTION_RE.test(line)) continue
    const cleaned = cleanPromptTitle(line, maxLen)
    if (cleaned !== '' && [...cleaned].length >= 4 && !isGenericTitle(cleaned)) {
      return cleaned
    }
  }
  return ''
}

function remoteMachineOf(pane, input) {
  const explicit = str(input?.machine) ?? str(pane?.machine)
  if (explicit !== null && explicit !== 'local') return explicit
  const id = str(pane?.id) ?? str(input?.paneId)
  if (id !== null && id.startsWith('m:')) {
    const parts = id.split(':')
    if (parts[1]) return parts[1]
  }
  return null
}

/**
 * Extract the best real `sessionTitle` strictly without inventing text.
 * Priority:
 *  0) explicit user custom override (from PaneNameStore);
 *  1) explicit Herdr `pane.label` (if non-empty and not generic);
 *  2) non-generic `terminal_title_stripped` / `pane.title`;
 *  3) Transcript session title / first real user prompt (cleaned, clipped to 44 code points);
 *  4) Screen footer `workspaceSlug` / feature `branch` (especially helpful for remote panes without local JSONL);
 *  5) First meaningful screen prompt / heading (with runtime footer & shortcut chrome stripped);
 *  6) meaningful repo basename (or workspaceLabel) + agent kind fallback (e.g. `dsh-fleet · agy`);
 *  7) non-generic agentName / remote host + kind fallback (never leaving remote panes all reading bare `"agy"`).
 */
export function extractSessionTitle(input = {}) {
  const pane = isObject(input?.pane) ? input.pane : input
  const maxLen = Number.isInteger(input?.maxLen) && input.maxLen >= 4 ? input.maxLen : TITLE_MAX

  // 0) Explicit user custom override (from PaneNameStore)
  const rawCustom = str(input?.customTitle) ?? str(input?.customName)
  if (rawCustom !== null) {
    const cleaned = cleanOneLine(rawCustom)
    if (cleaned !== '') return clipCodePoints(cleaned, maxLen)
  }

  // 1) Explicit Herdr pane.label
  const rawLabel = str(input?.label) ?? str(pane?.label)
  if (rawLabel !== null && !isGenericTitle(rawLabel)) {
    return clipCodePoints(stripLeadingGlyphs(rawLabel), maxLen)
  }

  // 2) Non-generic terminal_title_stripped / pane.title
  const rawTermTitle = str(input?.terminalTitle)
    ?? str(input?.terminal_title_stripped)
    ?? str(pane?.terminal_title_stripped)
    ?? str(pane?.terminalTitle)
    ?? str(input?.title)
    ?? str(pane?.title)
  if (rawTermTitle !== null && !isGenericTitle(rawTermTitle)) {
    return clipCodePoints(stripLeadingGlyphs(rawTermTitle), maxLen)
  }

  // 3) Transcript session title or first real user prompt
  const rawTranscriptTitle = str(input?.transcriptTitle)
  if (rawTranscriptTitle !== null && !isGenericTitle(rawTranscriptTitle)) {
    const cleaned = cleanPromptTitle(rawTranscriptTitle, maxLen)
    if (cleaned !== '' && !isGenericTitle(cleaned)) return cleaned
  }

  const rawPrompt = str(input?.firstUserPrompt)
  if (rawPrompt !== null) {
    const cleaned = cleanPromptTitle(rawPrompt, maxLen)
    if (cleaned !== '') return cleaned
  }

  // 4) Screen footer workspaceSlug / feature branch (crucial for remote panes without local JSONL)
  const screenText = typeof input?.screenText === 'string'
    ? input.screenText
    : typeof pane?.screenText === 'string'
      ? pane.screenText
      : ''
  const footerMeta = isObject(input?.footerMeta)
    ? input.footerMeta
    : (screenText !== '' ? parseRuntimeFromFooter(screenText) : null)

  const footerSlug = str(input?.workspaceSlug) ?? str(footerMeta?.workspaceSlug)
  if (footerSlug !== null && !isGenericTitle(footerSlug)) {
    return clipCodePoints(footerSlug, maxLen)
  }

  const footerBranch = str(input?.branch) ?? str(footerMeta?.branch)
  if (
    footerBranch !== null
    && !isGenericTitle(footerBranch)
    && !GENERIC_BRANCH_NAMES.has(footerBranch.toLowerCase())
  ) {
    return clipCodePoints(footerBranch, maxLen)
  }

  // 5) First meaningful screen prompt / heading (with footer & shortcut chrome stripped)
  if (screenText !== '') {
    const screenTitle = extractScreenTitleCandidate(screenText, maxLen)
    if (screenTitle !== '') return screenTitle
  }

  // 6) Meaningful repo basename + agent kind fallback
  const cwd = str(input?.cwd) ?? str(pane?.foregroundCwd) ?? str(pane?.cwd) ?? ''
  const base = repoBasename(cwd)
  const agentKind = str(input?.agentKind)
    ?? (typeof pane?.agent === 'string' ? str(pane.agent) : str(pane?.agent?.kind) ?? str(pane?.agent?.display))
    ?? str(pane?.displayAgent)
    ?? ''

  if (base !== '' && agentKind !== '') {
    return clipCodePoints(`${base} · ${agentKind}`, maxLen)
  }
  if (base !== '') {
    return clipCodePoints(base, maxLen)
  }

  const wsLabel = str(input?.workspaceLabel) ?? str(pane?.workspaceLabel)
  if (wsLabel !== null && wsLabel.toLowerCase() !== 'bots' && !isGenericTitle(wsLabel)) {
    return agentKind !== ''
      ? clipCodePoints(`${wsLabel} · ${agentKind}`, maxLen)
      : clipCodePoints(wsLabel, maxLen)
  }

  if (footerBranch !== null && !isGenericTitle(footerBranch)) {
    return agentKind !== ''
      ? clipCodePoints(`${footerBranch} · ${agentKind}`, maxLen)
      : clipCodePoints(footerBranch, maxLen)
  }

  const agentName = str(input?.agentName) ?? str(pane?.agent?.name) ?? str(pane?.agentName)
  if (agentName !== null && !isGenericTitle(agentName)) {
    return clipCodePoints(agentName, maxLen)
  }

  // For remote panes that still have no cwd/screen/label, avoid bare `"agy"` by qualifying with tab or host.
  const remoteMachine = remoteMachineOf(pane, input)
  if (agentKind !== '' && (pane?.isRemote === true || remoteMachine !== null)) {
    const tabLabel = str(pane?.tabLabel)
    if (tabLabel !== null && !GENERIC_TAB_LABEL_RE.test(tabLabel) && !isGenericTitle(tabLabel)) {
      return clipCodePoints(`${tabLabel} · ${agentKind}`, maxLen)
    }
    if (remoteMachine !== null) {
      return clipCodePoints(`${remoteMachine} · ${agentKind}`, maxLen)
    }
  }

  if (agentKind !== '') {
    return clipCodePoints(agentKind, maxLen)
  }
  return ''
}

function extractScreenDigestLine(screenText, status) {
  if (typeof screenText !== 'string' || screenText.trim() === '') return ''
  const lines = stripAnsi(screenText)
    .split(/\r?\n/)
    .map(cleanScreenContentLine)
    .filter(Boolean)
    .slice(-24)

  if (lines.length === 0) return ''
  if (status === 'blocked') {
    const q = lines.findLast((line) => QUESTION_RE.test(line))
    if (q) return q
  }
  return lines.at(-1) ?? ''
}

function combineBriefParts(primary, secondary, maxLen) {
  const a = cleanOneLine(primary)
  const b = cleanOneLine(secondary)
  if (a === '' && b === '') return ''
  if (a === '') return clipCodePoints(b, maxLen)
  if (b === '' || a.toLowerCase() === b.toLowerCase() || a.toLowerCase().includes(b.toLowerCase())) {
    return clipCodePoints(a, maxLen)
  }
  const sep = ' · '
  const joined = `${a}${sep}${b}`
  if ([...joined].length <= maxLen) return joined

  const bBudget = Math.min([...b].length, Math.max(24, Math.floor(maxLen * 0.42)))
  const clippedB = clipCodePoints(b, bBudget)
  const aBudget = Math.max(20, maxLen - [...clippedB].length - sep.length)
  return clipCodePoints(`${clipCodePoints(a, aBudget)}${sep}${clippedB}`, maxLen)
}

/**
 * Extract a concise `taskBrief` (<=140 code points) from real user task/goal, current phase/tool,
 * assistant outcome, or latest real screen digest line. Returns `''` if nothing real exists.
 */
export function extractTaskBrief(input = {}) {
  const maxLen = Number.isInteger(input?.maxLen) && input.maxLen >= 16 ? input.maxLen : BRIEF_MAX
  const status = str(input?.status) ?? ''
  const goal = cleanPromptTitle(str(input?.latestUserPrompt) ?? str(input?.firstUserPrompt) ?? '', maxLen)
  const phase = cleanOneLine(str(input?.currentTool) ?? str(input?.currentPhase) ?? '')
  const assistant = cleanPromptTitle(str(input?.lastAssistantLine) ?? '', maxLen)
  const screen = cleanOneLine(str(input?.screenDigest) ?? extractScreenDigestLine(input?.screenText, status))

  if (status === 'blocked' && screen !== '') {
    return goal !== '' ? combineBriefParts(goal, screen, maxLen) : clipCodePoints(screen, maxLen)
  }
  if (goal !== '' && phase !== '') {
    return combineBriefParts(goal, phase, maxLen)
  }
  if (goal !== '' && status === 'done' && assistant !== '') {
    return combineBriefParts(goal, assistant, maxLen)
  }
  if (goal !== '') {
    return clipCodePoints(goal, maxLen)
  }
  if (phase !== '') {
    return clipCodePoints(phase, maxLen)
  }
  if (assistant !== '') {
    return clipCodePoints(assistant, maxLen)
  }
  if (screen !== '') {
    return clipCodePoints(screen, maxLen)
  }
  return ''
}

/* ------------------------------------------------------------------------------ transcript parser */

function classifyActionKind(verb) {
  const name = typeof verb === 'string' ? verb : ''
  if (APPROVAL_VERB_RE.test(name)) return 'approval'
  if (EDIT_VERB_RE.test(name)) return 'edit'
  if (RUN_VERB_RE.test(name)) return 'run'
  if (READ_VERB_RE.test(name)) return 'read'
  return 'run'
}

function formatToolLabel(verb, input) {
  const cleanVerb = cleanOneLine(verb || 'tool')
  const obj = describeInput(input)
  const raw = obj !== '' ? `${cleanVerb} ${obj}` : cleanVerb
  return clipCodePoints(raw, ACTION_LABEL_MAX)
}

function createTranscriptExtract() {
  return {
    transcriptTitle: null,
    firstUserPrompt: null,
    latestUserPrompt: null,
    lastAssistantLine: null,
    latestTool: null,
    milestones: [],
  }
}

function pushMilestone(out, kind, label, at) {
  const cleanLabel = clipCodePoints(cleanOneLine(label), ACTION_LABEL_MAX)
  if (cleanLabel === '') return
  const prev = out.milestones.at(-1)
  if (prev && prev.kind === kind && prev.label === cleanLabel) {
    if (at !== null) prev.at = at
    return
  }
  out.milestones.push({ kind, label: cleanLabel, at: at ?? null })
  if (out.milestones.length > 24) out.milestones.shift()
}

function noteUserPrompt(out, text, { headOnly = false } = {}) {
  const cleaned = cleanPromptTitle(text, BRIEF_MAX)
  if (cleaned === '') return
  if (out.firstUserPrompt === null) out.firstUserPrompt = cleaned
  if (!headOnly) out.latestUserPrompt = cleaned
}

function noteAssistantLine(out, text) {
  const cleaned = cleanPromptTitle(text, BRIEF_MAX)
  if (cleaned !== '') out.lastAssistantLine = cleaned
}

function noteTitle(out, candidate) {
  const cleaned = cleanOneLine(candidate)
  if (cleaned !== '' && !isGenericTitle(cleaned)) {
    out.transcriptTitle = cleaned
  }
}

function ingestTranscriptRecord(out, kind, record, { headOnly = false } = {}) {
  if (!isObject(record)) return

  if (kind === 'claude') {
    if (record.isSidechain === true) return
    const at = timeOf(record.timestamp)
    if (record.type === 'custom-title' || record.type === 'ai-title') {
      noteTitle(out, record.customTitle ?? record.aiTitle ?? record.title ?? record.name)
      return
    }
    if (record.type === 'user') {
      if (record.isMeta === true || record.isCompactSummary === true) return
      const msg = record.message
      if (!isObject(msg)) return
      if (typeof msg.content === 'string') {
        if (!CLAUDE_INJECTED.test(msg.content)) noteUserPrompt(out, msg.content, { headOnly })
        return
      }
      if (Array.isArray(msg.content)) {
        for (const block of blocksOf(msg.content)) {
          if (block.type === 'text' && typeof block.text === 'string' && !CLAUDE_INJECTED.test(block.text)) {
            noteUserPrompt(out, block.text, { headOnly })
          }
        }
      }
      return
    }
    if (!headOnly && record.type === 'assistant' && record.isApiErrorMessage !== true) {
      const msg = record.message
      if (!isObject(msg)) return
      for (const block of blocksOf(msg.content)) {
        if (block.type === 'tool_use') {
          const label = formatToolLabel(block.name, block.input)
          out.latestTool = label
          pushMilestone(out, classifyActionKind(block.name), label, at)
        } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
          const summary = cleanPromptTitle(block.thinking, ACTION_LABEL_MAX)
          if (summary !== '') pushMilestone(out, 'think', summary, at)
        } else if (block.type === 'text' && typeof block.text === 'string') {
          noteAssistantLine(out, block.text)
        }
      }
    }
    return
  }

  if (kind === 'codex') {
    const payload = record.payload
    const at = timeOf(record.timestamp)
    if (record.type === 'session_meta' && isObject(payload)) {
      noteTitle(out, payload.title ?? payload.name)
      return
    }
    if (record.type === 'response_item' && isObject(payload)) {
      if (payload.type === 'message') {
        if (payload.role === 'user') {
          const text = blocksOf(payload.content)
            .filter((b) => typeof b.text === 'string')
            .map((b) => b.text)
            .join('\n')
          if (text !== '' && !CODEX_INJECTED.test(text)) noteUserPrompt(out, text, { headOnly })
        } else if (!headOnly && payload.role === 'assistant') {
          const text = blocksOf(payload.content)
            .filter((b) => typeof b.text === 'string')
            .map((b) => b.text)
            .join('\n')
          if (text !== '') noteAssistantLine(out, text)
        }
        return
      }
      if (headOnly) return
      if (payload.type === 'reasoning') {
        const text = blocksOf(payload.summary ?? payload.content)
          .filter((b) => typeof b.text === 'string')
          .map((b) => b.text)
          .join(' ')
        const summary = cleanPromptTitle(text, ACTION_LABEL_MAX)
        if (summary !== '') pushMilestone(out, 'think', summary, at)
        return
      }
      if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
        const label = formatToolLabel(payload.name, payload.arguments ?? payload.input)
        out.latestTool = label
        pushMilestone(out, classifyActionKind(payload.name), label, at)
        return
      }
      if (payload.type === 'local_shell_call') {
        const cmd = isObject(payload.action) ? payload.action.command : payload.command
        const label = formatToolLabel('shell', { command: cmd })
        out.latestTool = label
        pushMilestone(out, 'run', label, at)
        return
      }
      if (payload.type === 'web_search_call') {
        const label = formatToolLabel('web_search', payload.action)
        out.latestTool = label
        pushMilestone(out, 'read', label, at)
      }
      return
    }
    if (!headOnly && record.type === 'event_msg' && isObject(payload) && payload.type === 'task_complete') {
      if (typeof payload.last_agent_message === 'string') noteAssistantLine(out, payload.last_agent_message)
    }
    return
  }

  if (kind === 'pi') {
    if (record.type === 'session_info' || record.type === 'session') {
      noteTitle(out, record.name ?? record.title)
      return
    }
    if (record.type !== 'message' || !isObject(record.message)) return
    const m = record.message
    const at = timeOf(m.timestamp, record.timestamp)
    if (m.role === 'user') {
      const text = blocksOf(m.content)
        .filter((b) => typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n')
      if (text !== '') noteUserPrompt(out, text, { headOnly })
      return
    }
    if (headOnly) return
    if (m.role === 'assistant') {
      for (const block of blocksOf(m.content)) {
        if (block.type === 'toolCall' || block.type === 'tool_use') {
          const label = formatToolLabel(block.name, block.arguments ?? block.input)
          out.latestTool = label
          pushMilestone(out, classifyActionKind(block.name), label, at)
        } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
          const summary = cleanPromptTitle(block.thinking, ACTION_LABEL_MAX)
          if (summary !== '') pushMilestone(out, 'think', summary, at)
        } else if (block.type === 'text' && typeof block.text === 'string') {
          noteAssistantLine(out, block.text)
        }
      }
      return
    }
    if (m.role === 'bashExecution') {
      const label = formatToolLabel('bash', { command: m.command })
      out.latestTool = label
      pushMilestone(out, 'run', label, at)
    }
    return
  }

  // agy / generic fallback
  const type = typeof record.type === 'string' ? record.type : ''
  const source = typeof record.source === 'string' ? record.source.toUpperCase() : ''
  const role = typeof record.role === 'string' ? record.role.toLowerCase() : ''
  const m = isObject(record.message) ? record.message : null
  const meta = isObject(record.metadata) ? record.metadata : null
  const at = timeOf(record.created_at, record.timestamp, record.at, m?.timestamp, meta?.created_at, meta?.timestamp)

  if (type === 'session' || type === 'session_meta' || type === 'SESSION' || type === 'SESSION_META' || type === 'metadata' || type === 'METADATA') {
    const payload = isObject(record.payload) ? record.payload : record
    noteTitle(out, payload.title ?? payload.conversation_title ?? payload.name ?? meta?.title)
    return
  }

  if (type === 'CHECKPOINT' || type === 'checkpoint' || type === 'ERROR_MESSAGE' || type === 'SYSTEM_MESSAGE') {
    return
  }

  if (type === 'USER_INPUT' || type === 'user' || (type === '' && (source === 'USER' || role === 'user')) || (type === 'message' && m?.role === 'user')) {
    const content = m ? m.content : (record.content ?? record.parts ?? record.text)
    if (typeof content === 'string') {
      noteUserPrompt(out, content, { headOnly })
    } else if (Array.isArray(content)) {
      for (const block of blocksOf(content)) {
        if (typeof block.text === 'string') {
          noteUserPrompt(out, block.text, { headOnly })
        }
      }
    }
    return
  }

  if (headOnly) return

  if (type === 'tool_call' || type === 'toolCall' || type === 'tool_use' || type === 'function_call' || type === 'TOOL_CALL') {
    const verb = str(record.name ?? record.tool ?? record.function?.name) ?? 'tool'
    const args = record.args ?? record.arguments ?? record.input ?? record.function?.arguments
    const label = formatToolLabel(verb, args)
    out.latestTool = label
    pushMilestone(out, classifyActionKind(verb), label, at)
    return
  }

  if (type === 'thinking' || type === 'thought' || type === 'reasoning') {
    const thought = str(record.thinking) ?? str(record.thought) ?? str(record.text) ?? ''
    const summary = cleanPromptTitle(thought, ACTION_LABEL_MAX)
    if (summary !== '') pushMilestone(out, 'think', summary, at)
    return
  }

  const isModel = type === 'PLANNER_RESPONSE'
    || type === 'assistant'
    || type === 'model'
    || (type === '' && (role === 'assistant' || role === 'model' || source === 'MODEL'))
    || (type === 'message' && (m?.role === 'assistant' || m?.role === 'model'))
  if (!isModel) return

  const thought = str(record.thinking) ?? str(record.thought) ?? str(m?.thinking)
  if (thought) {
    const summary = cleanPromptTitle(thought, ACTION_LABEL_MAX)
    if (summary !== '') pushMilestone(out, 'think', summary, at)
  }

  const toolCalls = [
    ...(Array.isArray(record.tool_calls) ? record.tool_calls : []),
    ...(Array.isArray(record.toolCalls) ? record.toolCalls : []),
    ...(Array.isArray(m?.tool_calls) ? m.tool_calls : []),
    ...(Array.isArray(m?.toolCalls) ? m.toolCalls : []),
  ]
  for (const tc of toolCalls) {
    if (!isObject(tc)) continue
    const verb = str(tc.name ?? tc.tool ?? tc.function?.name) ?? 'tool'
    const args = tc.args ?? tc.arguments ?? tc.input ?? tc.function?.arguments
    const label = formatToolLabel(verb, args)
    out.latestTool = label
    pushMilestone(out, classifyActionKind(verb), label, at)
  }

  const textBody = record.response ?? record.content ?? record.text ?? m?.content ?? m?.text
  if (typeof textBody === 'string') {
    noteAssistantLine(out, textBody)
  }

  for (const list of [record.parts, record.content, record.response, m?.parts, m?.content]) {
    if (!Array.isArray(list)) continue
    for (const block of blocksOf(list)) {
      const btype = typeof block.type === 'string' ? block.type : ''
      if (btype === 'tool_use' || btype === 'tool_call' || btype === 'toolCall' || btype === 'functionCall' || isObject(block.functionCall)) {
        const fc = isObject(block.functionCall) ? block.functionCall : block
        const verb = str(fc.name ?? fc.tool) ?? 'tool'
        const label = formatToolLabel(verb, fc.args ?? fc.arguments ?? fc.input)
        out.latestTool = label
        pushMilestone(out, classifyActionKind(verb), label, at)
      } else if (btype === 'thinking' || btype === 'thought' || btype === 'reasoning' || block.thought === true) {
        const summary = cleanPromptTitle(str(block.thinking) ?? str(block.thought) ?? str(block.text) ?? '', ACTION_LABEL_MAX)
        if (summary !== '') pushMilestone(out, 'think', summary, at)
      } else if (typeof block.text === 'string' && (btype === '' || btype === 'text' || btype === 'output_text')) {
        noteAssistantLine(out, block.text)
      }
    }
  }
}

function parseJsonLines(text, skipFirstPartial, onRecord) {
  let slice = text
  if (skipFirstPartial) {
    const nl = slice.indexOf('\n')
    if (nl === -1) return
    slice = slice.slice(nl + 1)
  }
  const lines = slice.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i]
    if (i === 0 && line.charCodeAt(0) === 0xfeff) line = line.slice(1)
    if (line.trim() === '') continue
    try {
      const parsed = JSON.parse(line)
      if (isObject(parsed)) onRecord(parsed)
    } catch { /* ignore truncated or non-JSON line */ }
  }
}

function readTranscriptSummary(fs, located, kind) {
  let fd
  try {
    fd = fs.openSync(located.path, readOnlyFlags(fs))
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) return null
    if (
      (located.dev !== undefined && stat.dev !== located.dev)
      || (located.ino !== undefined && stat.ino !== located.ino)
    ) {
      return null
    }

    const out = createTranscriptExtract()
    if (stat.size <= TAIL_READ_BYTES) {
      const buf = Buffer.allocUnsafe(stat.size)
      const got = stat.size > 0 ? fs.readSync(fd, buf, 0, stat.size, 0) : 0
      parseJsonLines(buf.toString('utf8', 0, got), false, (rec) => {
        ingestTranscriptRecord(out, kind, rec, { headOnly: false })
      })
    } else {
      // Read head for session title + first user prompt, then tail for current work & recent milestones.
      const headLen = Math.min(HEAD_READ_BYTES, stat.size)
      const headBuf = Buffer.allocUnsafe(headLen)
      const headGot = fs.readSync(fd, headBuf, 0, headLen, 0)
      parseJsonLines(headBuf.toString('utf8', 0, headGot), false, (rec) => {
        ingestTranscriptRecord(out, kind, rec, { headOnly: true })
      })

      const tailStart = Math.max(0, stat.size - TAIL_READ_BYTES)
      const tailLen = stat.size - tailStart
      const tailBuf = Buffer.allocUnsafe(tailLen)
      const tailGot = fs.readSync(fd, tailBuf, 0, tailLen, tailStart)
      parseJsonLines(tailBuf.toString('utf8', 0, tailGot), tailStart > 0, (rec) => {
        ingestTranscriptRecord(out, kind, rec, { headOnly: false })
      })
    }

    return {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      transcriptTitle: out.transcriptTitle,
      firstUserPrompt: out.firstUserPrompt,
      latestUserPrompt: out.latestUserPrompt,
      lastAssistantLine: out.lastAssistantLine,
      latestTool: out.latestTool,
      recentActions: out.milestones.slice(-MAX_RECENT_ACTIONS).reverse(),
    }
  } catch {
    return null
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
  }
}

/* ------------------------------------------------------------------------------ lightweight git meta */

const EMPTY_GIT_META = Object.freeze(
  Object.defineProperties(
    { branch: null, worktree: null, dirtyCount: 0 },
    {
      additions: { value: 0, enumerable: false },
      deletions: { value: 0, enumerable: false },
      projectKey: { value: null, enumerable: false },
      ahead: { value: 0, enumerable: false },
      behind: { value: 0, enumerable: false },
    },
  ),
)

/**
 * Parse `git diff --shortstat` / `git diff --cached --shortstat` output into
 * `{ filesChanged, additions, deletions }` (always non-negative integers).
 */
export function parseGitShortstat(stdout) {
  if (typeof stdout !== 'string' || stdout.trim() === '') {
    return { filesChanged: 0, additions: 0, deletions: 0 }
  }
  const filesMatch = /(\d+)\s+files?\s+changed/.exec(stdout)
  const addMatch = /(\d+)\s+insertions?\(\+\)/.exec(stdout)
  const delMatch = /(\d+)\s+deletions?\(-\)/.exec(stdout)
  return {
    filesChanged: filesMatch ? Number.parseInt(filesMatch[1], 10) || 0 : 0,
    additions: addMatch ? Number.parseInt(addMatch[1], 10) || 0 : 0,
    deletions: delMatch ? Number.parseInt(delMatch[1], 10) || 0 : 0,
  }
}

function runGitSafe(spawnFn, args, { cwd, timeoutMs, signal = null }) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, stdout: '', aborted: true })
      return
    }
    let child
    try {
      child = spawnFn('git', args, {
        cwd,
        shell: false,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      resolve({ ok: false, stdout: '' })
      return
    }
    const chunks = []
    let bytes = 0
    let settled = false
    let killTimer = null

    const killChild = () => {
      try { child.kill('SIGTERM') } catch { /* ignore */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
      }, 500)
      killTimer.unref?.()
    }

    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(killTimer)
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort)
      }
      resolve(result)
    }

    const onAbort = () => {
      killChild()
      finish({ ok: false, stdout: '', aborted: true })
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    const timer = setTimeout(() => {
      killChild()
      finish({ ok: false, stdout: '' })
    }, timeoutMs)
    timer.unref?.()

    child.stdout?.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      if (bytes >= MAX_GIT_OUTPUT_BYTES) return
      const remaining = MAX_GIT_OUTPUT_BYTES - bytes
      chunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf)
      bytes += Math.min(buf.length, remaining)
    })
    child.stderr?.on('data', () => {})
    child.once('error', () => finish({ ok: false, stdout: '' }))
    child.once('close', (code) => finish({ ok: code === 0, stdout: Buffer.concat(chunks).toString('utf8') }))
  })
}

function parseBranchFromStatusHeader(headerLine) {
  if (typeof headerLine !== 'string' || !headerLine.startsWith('## ')) return null
  const body = headerLine.slice(3).trim()
  if (body === '' || body.startsWith('HEAD (no branch)')) return 'HEAD'
  const unborn = /^No commits yet on (.+)$/.exec(body) ?? /^Initial commit on (.+)$/.exec(body)
  if (unborn) return unborn[1].trim() || null
  const dots = body.indexOf('...')
  const raw = dots !== -1 ? body.slice(0, dots) : body.split(/\s+/)[0]
  return raw ? raw.trim() : null
}

function cloneGitMeta(meta) {
  const out = {
    branch: meta?.branch ?? null,
    worktree: meta?.worktree ?? null,
    dirtyCount: Number.isInteger(meta?.dirtyCount) && meta.dirtyCount >= 0 ? meta.dirtyCount : 0,
  }
  Object.defineProperties(out, {
    additions: { value: Number.isInteger(meta?.additions) && meta.additions >= 0 ? meta.additions : 0, enumerable: false },
    deletions: { value: Number.isInteger(meta?.deletions) && meta.deletions >= 0 ? meta.deletions : 0, enumerable: false },
    projectKey: { value: meta?.projectKey ?? null, enumerable: false },
    ahead: { value: meta?.ahead ?? 0, enumerable: false },
    behind: { value: meta?.behind ?? 0, enumerable: false },
  })
  return out
}
function parseAheadBehind(headerLine) {
  const ahead = /\[ahead (\d+)\]/.exec(String(headerLine))?.[1]
  const behind = /\[behind (\d+)\]/.exec(String(headerLine))?.[1]
  return { ahead: ahead ? Number(ahead) : 0, behind: behind ? Number(behind) : 0 }
}
function projectKey(value) {
  if (typeof value !== 'string' || value === '') return null
  let hash = 2166136261
  for (const byte of new TextEncoder().encode(value)) { hash ^= byte; hash = Math.imul(hash, 16777619) >>> 0 }
  return (hash.toString(16).padStart(8, '0') + Math.imul(hash ^ 0x9e3779b9, 2246822519).toString(16).padStart(8, '0')).slice(0, 12)
}

async function defaultProbeGitMeta(cwd, { spawn = nodeSpawn, timeoutMs = DEFAULT_GIT_TIMEOUT_MS, signal = null } = {}) {
  if (typeof cwd !== 'string' || cwd.trim() === '' || cwd.includes('\0') || !path.isAbsolute(cwd)) {
    return cloneGitMeta(EMPTY_GIT_META)
  }
  const [revRes, statusRes] = await Promise.all([
    runGitSafe(spawn, ['rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir'], { cwd, timeoutMs, signal }),
    runGitSafe(spawn, ['status', '--porcelain=v1', '-b'], { cwd, timeoutMs, signal }),
  ])
  if (!revRes.ok && !statusRes.ok) {
    return cloneGitMeta(EMPTY_GIT_META)
  }

  let worktree = null
  let commonDir = null
  if (revRes.ok) {
    const lines = revRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    if (lines.length > 0) {
      worktree = path.basename(lines[0].replace(/[/\\]+$/, '')) || null
      commonDir = lines[2] ?? null
      if (commonDir && !path.isAbsolute(commonDir)) commonDir = path.resolve(cwd, commonDir)
    }
  }

  let branch = null
  let dirtyCount = 0
  let ahead = 0
  let behind = 0
  let hasStaged = false
  let hasUnstaged = false
  if (statusRes.ok) {
    for (const line of statusRes.stdout.split(/\r?\n/)) {
      if (line === '') continue
      if (line.startsWith('## ')) {
        branch = parseBranchFromStatusHeader(line)
        ;({ ahead, behind } = parseAheadBehind(line))
      } else if (line.length >= 3) {
        dirtyCount += 1
        const x = line[0]
        const y = line[1]
        if (x !== '?' && x !== '!') {
          if (x !== ' ') hasStaged = true
          if (y !== ' ') hasUnstaged = true
        }
      }
    }
    if (worktree === null) worktree = repoBasename(cwd) || null
  }

  let additions = 0
  let deletions = 0
  if (dirtyCount > 0 && (hasUnstaged || hasStaged)) {
    const diffJobs = []
    if (hasUnstaged) {
      diffJobs.push(runGitSafe(spawn, ['diff', '--shortstat'], { cwd, timeoutMs, signal }))
    }
    if (hasStaged) {
      diffJobs.push(runGitSafe(spawn, ['diff', '--cached', '--shortstat'], { cwd, timeoutMs, signal }))
    }
    const diffResults = await Promise.all(diffJobs)
    for (const res of diffResults) {
      if (!res?.ok) continue
      const stat = parseGitShortstat(res.stdout)
      additions += stat.additions
      deletions += stat.deletions
    }
  }

  const result = { branch, worktree, dirtyCount }
  Object.defineProperties(result, {
    additions: { value: additions, enumerable: false },
    deletions: { value: deletions, enumerable: false },
    projectKey: { value: projectKey(commonDir), enumerable: false },
    ahead: { value: ahead, enumerable: false },
    behind: { value: behind, enumerable: false },
  })
  return result
}

/* ------------------------------------------------------------------------------ PaneNameStore */

const MAX_PANE_NAME_BYTES = 1024 * 1024
const MAX_PANE_ID_LEN = 64
const MAX_CUSTOM_TITLE_LEN = 80
const UNSAFE_TITLE_CHARS_RE = /[\u0000-\u001F\u007F-\u009F]/
let paneNameTempSeq = 0

function normalizeCustomTitle(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '' || UNSAFE_TITLE_CHARS_RE.test(trimmed)) return null
  if ([...trimmed].length > MAX_CUSTOM_TITLE_LEN) return null
  return trimmed
}

function isValidPaneId(paneId) {
  return typeof paneId === 'string' && paneId.length >= 1 && paneId.length <= MAX_PANE_ID_LEN && !paneId.includes('\0')
}

function parsePaneNamesDocument(text) {
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObject(raw)) return null
  const source = isObject(raw.names) ? raw.names : raw
  const map = new Map()
  for (const [key, value] of Object.entries(source)) {
    if (!isValidPaneId(key)) continue
    const title = normalizeCustomTitle(value)
    if (title !== null) map.set(key, title)
  }
  return map
}

/**
 * Atomic JSON store for explicit user-renamed pane titles (`~/.dsh/fleet/pane-names.json` by default).
 * Uses temp-file + fsync + rename writes so concurrent readers never observe partial JSON.
 */
export class PaneNameStore {
  #file
  #fs
  #names = new Map()
  #raw = null

  constructor({ file, configPath, home = os.homedir(), fs = nodeFs } = {}) {
    const resolved = str(file) ?? str(configPath) ?? path.join(path.resolve(home), '.dsh', 'fleet', 'pane-names.json')
    this.#file = resolved
    this.#fs = fs
    this.#load()
  }

  get file() { return this.#file }

  get(paneId) {
    if (!isValidPaneId(paneId)) return null
    this.#load()
    return this.#names.get(paneId) ?? null
  }

  set(paneId, title) {
    if (!isValidPaneId(paneId)) {
      throw new TypeError(`PaneNameStore.set: paneId must be 1..${MAX_PANE_ID_LEN} chars`)
    }
    const clean = normalizeCustomTitle(title)
    if (clean === null) {
      throw new TypeError(`PaneNameStore.set: title must be a non-empty single-line string of at most ${MAX_CUSTOM_TITLE_LEN} chars`)
    }
    this.#load()
    const next = new Map(this.#names)
    next.set(paneId, clean)
    this.#save(next)
    this.#names = next
    return clean
  }

  delete(paneId) {
    if (!isValidPaneId(paneId)) return false
    this.#load()
    if (!this.#names.has(paneId)) return false
    const next = new Map(this.#names)
    next.delete(paneId)
    this.#save(next)
    this.#names = next
    return true
  }

  all() {
    this.#load()
    return Object.fromEntries(this.#names)
  }

  #load() {
    let text
    try {
      const info = this.#fs.statSync(this.#file, { throwIfNoEntry: false })
      if (info === undefined) {
        this.#raw = null
        return
      }
      if (!info.isFile() || info.size > MAX_PANE_NAME_BYTES) return
      text = this.#fs.readFileSync(this.#file, 'utf8')
    } catch {
      return
    }
    if (text === this.#raw) return
    const parsed = parsePaneNamesDocument(text)
    if (parsed === null) return
    this.#raw = text
    this.#names = parsed
  }

  #save(nextMap) {
    const sorted = {}
    for (const key of [...nextMap.keys()].sort()) {
      sorted[key] = nextMap.get(key)
    }
    const body = `${JSON.stringify({ version: 1, names: sorted }, null, 2)}\n`
    const temp = `${this.#file}.tmp-${process.pid}-${(paneNameTempSeq += 1)}`
    let fd = null
    try {
      this.#fs.mkdirSync(path.dirname(this.#file), { recursive: true, mode: 0o700 })
      fd = this.#fs.openSync(temp, 'wx', 0o600)
      this.#fs.writeSync(fd, body)
      this.#fs.fsyncSync(fd)
      this.#fs.closeSync(fd)
      fd = null
      this.#fs.renameSync(temp, this.#file)
      this.#raw = body
    } catch (error) {
      if (fd !== null) {
        try { this.#fs.closeSync(fd) } catch { /* ignore */ }
      }
      try { this.#fs.rmSync(temp, { force: true }) } catch { /* ignore */ }
      throw new Error(`could not save ${path.basename(this.#file)} (${error?.code ?? 'error'})`)
    }
  }
}

/* ------------------------------------------------------------------------------ SessionBriefEngine */

export class SessionBriefEngine {
  #fs
  #home
  #locate
  #state
  #spawn
  #gitRunner
  #gitTtlMs
  #gitTimeoutMs
  #maxCacheEntries
  #paneNameStore
  #cacheHub
  #scheduler
  #now

  // paneId -> { key, transcriptPath, mtimeMs, size, screenRevision, transcriptData, baseSessionTitle, brief, updatedAt }
  #cache = new Map()
  // cwd -> { meta, fetchedAt }
  #gitCache = new Map()
  // cwd -> Promise<{ branch, worktree, dirtyCount }>
  #gitInflight = new Map()

  /**
   * @param {object} [opts]
   * @param {object} [opts.fs] node:fs surface
   * @param {string} [opts.home] user home directory for transcript confinement
   * @param {Function} [opts.locateTranscript] injectable transcript locator
   * @param {{ snapshot?: { panes?: object[] } }} [opts.state] optional raw HerdrState
   * @param {Function} [opts.spawn] injectable child_process.spawn for git probes
   * @param {(cwd: string, opts: { timeoutMs: number }) => Promise<{ branch: string | null, worktree: string | null, dirtyCount: number }>} [opts.gitRunner]
   * @param {number} [opts.gitTtlMs=15000]
   * @param {number} [opts.gitTimeoutMs=2000]
   * @param {number} [opts.maxCacheEntries=256]
   * @param {{ get: Function } | null} [opts.paneNameStore]
   * @param {{ get: Function } | null} [opts.cacheHub]
   * @param {{ schedule: Function } | null} [opts.scheduler]
   * @param {() => number} [opts.now]
   */
  constructor({
    fs = nodeFs,
    home = os.homedir(),
    locateTranscript = defaultLocate,
    state = null,
    spawn = nodeSpawn,
    gitRunner = null,
    gitTtlMs = DEFAULT_GIT_TTL_MS,
    gitTimeoutMs = DEFAULT_GIT_TIMEOUT_MS,
    maxCacheEntries = DEFAULT_MAX_CACHE_ENTRIES,
    paneNameStore = null,
    cacheHub = null,
    scheduler = null,
    now = Date.now,
  } = {}) {
    this.#fs = fs
    this.#home = home
    this.#locate = typeof locateTranscript === 'function' ? locateTranscript : defaultLocate
    this.#state = isObject(state) ? state : null
    this.#spawn = typeof spawn === 'function' ? spawn : nodeSpawn
    this.#gitRunner = typeof gitRunner === 'function' ? gitRunner : null
    this.#gitTtlMs = Number.isFinite(gitTtlMs) && gitTtlMs >= 0 ? Math.floor(gitTtlMs) : DEFAULT_GIT_TTL_MS
    this.#gitTimeoutMs = Number.isFinite(gitTimeoutMs) && gitTimeoutMs > 0 ? Math.floor(gitTimeoutMs) : DEFAULT_GIT_TIMEOUT_MS
    this.#maxCacheEntries = Number.isInteger(maxCacheEntries) && maxCacheEntries >= 1 ? maxCacheEntries : DEFAULT_MAX_CACHE_ENTRIES
    this.#paneNameStore = typeof paneNameStore?.get === 'function' ? paneNameStore : null
    this.#cacheHub = typeof cacheHub?.get === 'function' ? cacheHub : null
    this.#scheduler = typeof scheduler?.schedule === 'function' ? scheduler : null
    this.#now = typeof now === 'function' ? now : Date.now
  }

  /**
   * Synchronous O(1) non-blocking read of the last cached brief for `paneId`, or `null`.
   */
  getCachedBrief(paneId) {
    if (typeof paneId !== 'string' || paneId === '') return null
    const entry = this.#cache.get(paneId)
    if (!entry) return null
    const cloned = cloneBrief(entry.brief)
    if (this.#paneNameStore !== null) {
      const custom = this.#paneNameStore.get(paneId)
      if (custom !== null) cloned.sessionTitle = clipCodePoints(cleanOneLine(custom), TITLE_MAX)
      else if (typeof entry.baseSessionTitle === 'string') cloned.sessionTitle = entry.baseSessionTitle
    }
    return cloned
  }

  /**
   * Synchronous O(1) read of cached git metadata `{ branch, worktree, dirtyCount, additions, deletions }`
   * for `cwd`, or `null` if not yet cached.
   */
  getCachedGitMeta(cwd) {
    if (typeof cwd !== 'string' || cwd.trim() === '' || cwd.includes('\0') || !path.isAbsolute(cwd)) {
      return null
    }
    const cached = this.#gitCache.get(path.resolve(cwd))
    return cached ? cloneGitMeta(cached.meta) : null
  }

  /**
   * Cached lightweight git metadata `{ branch, worktree, dirtyCount, additions, deletions }` per cwd
   * (15s TTL, deduped in-flight, never throws).
   * Routes background git metadata fetches through `scheduler` (`git-read`, `priority: 1`) when provided.
   */
  async getGitMeta(cwd, { force = false, signal = null } = {}) {
    if (typeof cwd !== 'string' || cwd.trim() === '' || cwd.includes('\0') || !path.isAbsolute(cwd)) {
      return cloneGitMeta(EMPTY_GIT_META)
    }
    const normalized = path.resolve(cwd)
    const now = this.#clock()
    const cached = this.#gitCache.get(normalized)
    if (!force && cached && now - cached.fetchedAt < this.#gitTtlMs) {
      return cloneGitMeta(cached.meta)
    }
    if (!force && this.#gitInflight.has(normalized)) {
      const pending = await this.#gitInflight.get(normalized)
      return cloneGitMeta(pending)
    }

    const runProbe = async (activeSignal) => {
      const res = this.#gitRunner
        ? await this.#gitRunner(normalized, { timeoutMs: this.#gitTimeoutMs, signal: activeSignal })
        : await defaultProbeGitMeta(normalized, { spawn: this.#spawn, timeoutMs: this.#gitTimeoutMs, signal: activeSignal })
      const meta = {
        branch: str(res?.branch),
        worktree: str(res?.worktree),
        dirtyCount: Number.isInteger(res?.dirtyCount) && res.dirtyCount >= 0 ? res.dirtyCount : 0,
      }
      Object.defineProperties(meta, {
        additions: { value: Number.isInteger(res?.additions) && res.additions >= 0 ? res.additions : 0, enumerable: false },
        deletions: { value: Number.isInteger(res?.deletions) && res.deletions >= 0 ? res.deletions : 0, enumerable: false },
        projectKey: { value: res?.projectKey ?? null, enumerable: false },
        ahead: { value: res?.ahead ?? 0, enumerable: false },
        behind: { value: res?.behind ?? 0, enumerable: false },
      })
      return meta
    }

    const runScheduled = () => (this.#scheduler
      ? this.#scheduler.schedule('git-read', (schedSignal) => runProbe(schedSignal), {
          priority: 1,
          signal,
          circuitKey: normalized,
        })
      : runProbe(signal))

    const job = (async () => {
      try {
        const meta = this.#cacheHub
          ? await this.#cacheHub.get(makeCacheKey('git', 'status', 'brief', normalized), runScheduled, {
              ns: 'git:status',
              ttlMs: this.#gitTtlMs,
              swrMs: this.#gitTtlMs * 2,
              errorTtlMs: 0,
              tags: [`repo:${normalized}`],
              force,
            })
          : await runScheduled()
        this.#setGitCache(normalized, meta, this.#clock())
        return meta
      } catch (error) {
        if (error?.name === 'AbortError' || error?.code === 'SCHEDULER_BUSY' || error?.code === 'CIRCUIT_OPEN') {
          return cached ? cached.meta : { ...EMPTY_GIT_META }
        }
        const fallback = { ...EMPTY_GIT_META }
        this.#setGitCache(normalized, fallback, this.#clock())
        return fallback
      } finally {
        this.#gitInflight.delete(normalized)
      }
    })()

    this.#gitInflight.set(normalized, job)
    const result = await job
    return cloneGitMeta(result)
  }

  /**
   * Refresh (or return O(1) cached) session brief for one pane. Never throws.
   *
   * @param {object} pane
   * @param {{ screenText?: string, screenRevision?: number, includeGit?: boolean, force?: boolean }} [opts]
   */
  async refreshPane(pane, opts = {}) {
    const paneId = typeof pane === 'string' ? pane : str(pane?.id ?? pane?.paneId)
    if (!paneId) return null

    const rawPane = this.#findRawPane(paneId)
    const rawKind = typeof pane?.agent === 'string'
      ? pane.agent
      : typeof pane?.agent?.kind === 'string'
        ? pane.agent.kind
        : typeof pane?.kind === 'string'
          ? pane.kind
          : typeof rawPane?.agent === 'string'
            ? rawPane.agent
            : null
    const kind = normalizeKind(rawKind)

    const session = pane?.session?.value !== undefined
      ? pane.session
      : pane?.agentSession?.value !== undefined
        ? pane.agentSession
        : pane?.agent?.session?.value !== undefined
          ? pane.agent.session
          : rawPane?.agentSession ?? null

    const cwd = str(pane?.foregroundCwd)
      ?? str(pane?.cwd)
      ?? str(rawPane?.foregroundCwd)
      ?? str(rawPane?.cwd)
      ?? ''

    const paneLabel = str(pane?.label) ?? str(rawPane?.label) ?? ''
    const paneTitle = str(pane?.terminal_title_stripped)
      ?? str(pane?.terminalTitle)
      ?? str(pane?.title)
      ?? str(rawPane?.title)
      ?? ''
    const status = str(pane?.status) ?? str(pane?.agentStatus) ?? str(rawPane?.agentStatus) ?? ''
    const screenRevision = Number.isInteger(opts?.screenRevision)
      ? opts.screenRevision
      : Number.isInteger(pane?.revision)
        ? pane.revision
        : Number.isInteger(rawPane?.revision)
          ? rawPane.revision
          : 0
    const screenText = typeof opts?.screenText === 'string'
      ? opts.screenText
      : typeof pane?.screenText === 'string'
        ? pane.screenText
        : ''
    const includeGit = opts?.includeGit !== false && pane?.isRemote !== true

    let located = null
    let transcriptPath = ''
    let mtimeMs = 0
    let size = 0

    if (kind !== null && pane?.isRemote !== true) {
      try {
        const found = this.#locate({ kind, session, cwd: cwd || null, home: this.#home, fs: this.#fs })
        if (isObject(found) && typeof found.path === 'string' && found.path !== '') {
          const stat = this.#fs.statSync(found.path)
          if (stat.isFile()) {
            located = found
            transcriptPath = found.path
            mtimeMs = stat.mtimeMs
            size = stat.size
          }
        }
      } catch {
        located = null
      }
    }

    const customTitle = this.#paneNameStore?.get(paneId) ?? null
    const screenFingerprint = screenText !== '' ? `${screenText.length}:${screenText.slice(-64)}` : ''
    const cacheKey = `${paneId}\0${transcriptPath}\0${mtimeMs}\0${size}\0${screenRevision}\0${screenFingerprint}\0${paneLabel}\0${paneTitle}\0${cwd}\0${status}\0${customTitle ?? ''}`
    const cached = this.#cache.get(paneId)

    // O(1) cache hit when transcript metadata, screen revision, pane fields, and git TTL are all unchanged.
    if (!opts?.force && cached && cached.key === cacheKey) {
      if (!includeGit || cwd === '' || this.#isGitFresh(cwd)) {
        return cloneBrief(cached.brief)
      }
    }

    let transcriptData = null
    if (located !== null) {
      if (
        !opts?.force
        && cached
        && cached.transcriptPath === transcriptPath
        && cached.mtimeMs === mtimeMs
        && cached.size === size
        && cached.transcriptData !== null
      ) {
        transcriptData = cached.transcriptData
      } else {
        transcriptData = readTranscriptSummary(this.#fs, located, kind)
      }
    }

    const gitMeta = includeGit && cwd !== ''
      ? await this.getGitMeta(cwd, { force: opts?.force === true })
      : { ...EMPTY_GIT_META }

    const footerMeta = screenText !== '' ? parseRuntimeFromFooter(screenText) : null
    const effectiveGitMeta = {
      branch: gitMeta.branch ?? footerMeta?.branch ?? null,
      worktree: gitMeta.worktree ?? footerMeta?.workspaceSlug ?? null,
      dirtyCount: gitMeta.dirtyCount,
      additions: gitMeta.additions ?? 0,
      deletions: gitMeta.deletions ?? 0,
      projectKey: gitMeta.projectKey ?? null,
      ahead: gitMeta.ahead ?? 0,
      behind: gitMeta.behind ?? 0,
    }

    const titleInput = {
      pane: isObject(pane) ? pane : rawPane ?? {},
      label: paneLabel || null,
      terminalTitle: paneTitle || null,
      transcriptTitle: transcriptData?.transcriptTitle ?? null,
      firstUserPrompt: transcriptData?.firstUserPrompt ?? null,
      screenText,
      footerMeta,
      cwd,
      agentKind: rawKind ?? (typeof pane?.agent === 'object' ? pane.agent?.display ?? pane.agent?.kind : null),
      agentName: str(pane?.agent?.name) ?? str(rawPane?.agentName),
    }
    const baseSessionTitle = extractSessionTitle(titleInput)
    const sessionTitle = customTitle !== null
      ? extractSessionTitle({ ...titleInput, customTitle })
      : baseSessionTitle

    const taskBrief = extractTaskBrief({
      latestUserPrompt: transcriptData?.latestUserPrompt ?? null,
      firstUserPrompt: transcriptData?.firstUserPrompt ?? null,
      currentTool: transcriptData?.latestTool ?? null,
      lastAssistantLine: transcriptData?.lastAssistantLine ?? null,
      screenText,
      status,
    })

    const recentActions = Array.isArray(transcriptData?.recentActions)
      ? transcriptData.recentActions.slice(0, MAX_RECENT_ACTIONS).map((item) => ({ ...item }))
      : []

    if (status === 'blocked' && screenText !== '') {
      const approvalLine = extractScreenDigestLine(screenText, 'blocked')
      if (approvalLine !== '' && !recentActions.some((a) => a.kind === 'approval' && a.label === approvalLine)) {
        recentActions.unshift({
          kind: 'approval',
          label: clipCodePoints(approvalLine, ACTION_LABEL_MAX),
          at: this.#clock(),
        })
        if (recentActions.length > MAX_RECENT_ACTIONS) recentActions.length = MAX_RECENT_ACTIONS
      }
    }

    const updatedAt = this.#clock()
    const brief = {
      paneId,
      sessionTitle,
      taskBrief,
      recentActions,
      gitMeta: cloneGitMeta(effectiveGitMeta),
      branch: effectiveGitMeta.branch,
      worktree: effectiveGitMeta.worktree,
      dirtyCount: effectiveGitMeta.dirtyCount,
      additions: effectiveGitMeta.additions,
      deletions: effectiveGitMeta.deletions,
      projectKey: effectiveGitMeta.projectKey ?? null,
      ahead: effectiveGitMeta.ahead ?? 0,
      behind: effectiveGitMeta.behind ?? 0,
      updatedAt,
    }

    this.#setCache(paneId, {
      key: cacheKey,
      transcriptPath,
      mtimeMs,
      size,
      screenRevision,
      transcriptData,
      baseSessionTitle,
      brief,
      updatedAt,
    })

    return cloneBrief(brief)
  }

  clear(paneId) {
    if (paneId !== undefined) {
      this.#cache.delete(paneId)
    } else {
      this.#cache.clear()
      this.#gitCache.clear()
    }
  }

  prune(livePaneIds) {
    const keep = livePaneIds instanceof Set ? livePaneIds : new Set(Array.isArray(livePaneIds) ? livePaneIds : [])
    for (const id of [...this.#cache.keys()]) {
      if (!keep.has(id)) this.#cache.delete(id)
    }
  }

  #findRawPane(paneId) {
    const panes = this.#state?.snapshot?.panes
    if (!Array.isArray(panes)) return null
    return panes.find((candidate) => candidate?.id === paneId) ?? null
  }

  #isGitFresh(cwd) {
    if (!path.isAbsolute(cwd)) return true
    const cached = this.#gitCache.get(path.resolve(cwd))
    if (!cached) return false
    return this.#clock() - cached.fetchedAt < this.#gitTtlMs
  }

  #setCache(paneId, entry) {
    if (this.#cache.has(paneId)) this.#cache.delete(paneId)
    this.#cache.set(paneId, entry)
    while (this.#cache.size > this.#maxCacheEntries) {
      const oldest = this.#cache.keys().next().value
      this.#cache.delete(oldest)
    }
  }

  #setGitCache(cwd, meta, fetchedAt) {
    if (this.#gitCache.has(cwd)) this.#gitCache.delete(cwd)
    this.#gitCache.set(cwd, { meta, fetchedAt })
    while (this.#gitCache.size > this.#maxCacheEntries) {
      const oldest = this.#gitCache.keys().next().value
      this.#gitCache.delete(oldest)
    }
  }

  #clock() {
    const value = Number(this.#now())
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
  }
}

function cloneBrief(brief) {
  return {
    ...brief,
    recentActions: brief.recentActions.map((item) => ({ ...item })),
    gitMeta: cloneGitMeta(brief.gitMeta),
  }
}
