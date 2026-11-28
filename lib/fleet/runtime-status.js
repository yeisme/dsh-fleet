/**
 * Fleet V7 Runtime Status & Confined Swarm Plan Extractor:
 *  - Normalizes raw model IDs into human-readable display names + reasoning effort levels.
 *  - Parses live runtime status footers from agent terminal screens (`auto · Orchestrator · Gemini 4 Neon · xhigh`).
 *  - Incrementally extracts latest runtime metadata (`mode`, `profile`, `model`, `modelId`, `effort`)
 *    from `agy`, `claude`, `codex`, and `pi` transcript records without inventing absent fields.
 *  - Reads `agy` Swarm `plan.json` with strict symlink & root confinement inside
 *    `<home>/.gemini/antigravity-cli/brain/<id>/.system_generated/swarm/plan.json`.
 */
import nodeFs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isInside, readOnlyFlags, transcriptRoot } from '../transcripts/locate.js'
import { isObject, str } from '../transcripts/frames.js'

const MAX_PLAN_BYTES = 512 * 1024
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g

const EFFORT_LEVELS = new Set(['xhigh', 'high', 'medium', 'low', 'minimal', 'max'])
const EFFORT_ALIASES = new Map([
  ['xhigh', 'xhigh'],
  ['extra-high', 'xhigh'],
  ['extra_high', 'xhigh'],
  ['high', 'high'],
  ['medium', 'medium'],
  ['med', 'medium'],
  ['low', 'low'],
  ['minimal', 'minimal'],
  ['min', 'minimal'],
  ['max', 'max'],
])

const MODE_ALIASES = new Map([
  ['auto', 'auto'],
  ['auto-edit', 'auto'],
  ['auto edit', 'auto'],
  ['full-auto', 'auto'],
  ['plan', 'plan'],
  ['planning', 'plan'],
  ['bypass', 'bypass'],
  ['bypass permissions', 'bypass'],
  ['danger-full-access', 'bypass'],
  ['yolo', 'bypass'],
  ['accept edits', 'accept-edits'],
  ['accept-edits', 'accept-edits'],
  ['ask', 'ask'],
  ['manual', 'manual'],
  ['normal', 'normal'],
  ['default', 'default'],
  ['suggest', 'suggest'],
  ['agent', 'agent'],
  ['review', 'review'],
])

const MODEL_FAMILY_RE = /^(?:gemini|claude|gpt|o[134](?:\b|-)|codex|deepseek|qwen|kimi|moonshot|glm|minimax|grok|llama|sonnet|opus|haiku)\b/i
const WARNING_SEGMENT_RE = /(?:\u26a0\ufe0f?|▲)?\s*(\d+)\s+warnings?(?:\s*[·•|]\s*([^·•|]+?))?(?=\s{2,}|\s*[·•|]|$)/i
const CONTEXT_PCT_LEADING_RE = /^(?:ctx|context)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*%$/i
const CONTEXT_PCT_TRAILING_RE = /^(\d+(?:\.\d+)?)\s*%\s*(?:ctx|context|used|left)$/i
const COMMON_BRANCH_NAMES = new Set([
  'main',
  'master',
  'develop',
  'dev',
  'staging',
  'production',
  'prod',
  'canary',
  'release',
  'head',
])
const HINT_NOISE_RE = /(?:^|\s{2,})(?:←\s*for\s+agents(?:\s*[·•|]\s*[^·•|]+)?|esc to cancel|\?\s*for shortcuts|shift\+tab to cycle|ctrl\+[a-z]\b[^·•|]*|alt\+[a-z]\b[^·•|]*|enter to\b[^·•|]*|f\d{1,2}\s+to\s+\S+(?:\s+\S+)?|\u26a0\ufe0f?\s*\d+\s+warnings?(?:\s*[·•|]\s*f\d{1,2}\s+to\s+\S+)?)/gi
const FOOTER_CHROME_ONLY_RE = /^(?:(?:←|->|↑|↓|↔)\s*for\s+\S+(?:\s+\S+)?|\?\s*for\s+shortcuts|esc\s+to\s+cancel|press\s+enter(?:\s+.*)?|(?:ctrl|alt|shift)\+[a-z0-9]+\b.*|tab\s+to\s+.*|enter\s+to\s+.*|f\d{1,2}\s+to\s+\S+(?:\s+\S+)?|\u26a0\ufe0f?\s*\d+\s+warnings?|(?:\d+\s+warnings?)|(?:ctx|context)\s*[:=]?\s*\d+(?:\.\d+)?\s*%|\d+(?:\.\d+)?\s*%\s*(?:ctx|context|used|left))$/i
const SWARM_FOOTER_RE = /^Swarm\s*\([^)]+\).*(?:\b(?:done|running|active|working|waiting|idle|paused|failed|error|stopped|completed)\b|\b\d+\s+posts?\b|\balt\+[a-z]\b)/i
const SETTINGS_MODEL_RE = /changed setting `Model Selection` from [^\n]+? to ([^\n.]+)/i
const EFFORT_PAREN_RE = /\s*\((xhigh|extra[-_ ]high|high|medium|med|low|minimal|min|max)\)\s*$/i
const EFFORT_SUFFIX_RE = /(?:^|[-_\s])(xhigh|high|medium|med|low|minimal|max)$/i
const DATE_SUFFIX_RE = /-(?:20\d{6}|20\d{2}-\d{2}-\d{2})$/
const CONTEXT_TAG_RE = /\[(\d+[km])\]$/i

const BRAND_WORDS = new Map([
  ['gpt', 'GPT'],
  ['deepseek', 'DeepSeek'],
  ['minimax', 'MiniMax'],
  ['glm', 'GLM'],
  ['qwen', 'Qwen'],
  ['kimi', 'Kimi'],
  ['gemini', 'Gemini'],
  ['claude', 'Claude'],
  ['codex', 'Codex'],
  ['opus', 'Opus'],
  ['sonnet', 'Sonnet'],
  ['haiku', 'Haiku'],
  ['neon', 'Neon'],
  ['pro', 'Pro'],
  ['flash', 'Flash'],
  ['lite', 'Lite'],
  ['mini', 'Mini'],
  ['nano', 'Nano'],
  ['ultra', 'Ultra'],
  ['max', 'Max'],
  ['turbo', 'Turbo'],
  ['preview', 'Preview'],
  ['thinking', 'Thinking'],
  ['coder', 'Coder'],
  ['chat', 'Chat'],
  ['reasoner', 'Reasoner'],
  ['grok', 'Grok'],
  ['llama', 'Llama'],
])

function normalizeEffort(raw) {
  if (typeof raw !== 'string') return null
  const key = raw.trim().toLowerCase()
  return EFFORT_ALIASES.get(key) ?? null
}

function normalizeMode(raw) {
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, ' ')
  if (cleaned === '') return null
  return MODE_ALIASES.get(cleaned) ?? null
}

function formatBrandToken(token) {
  if (token === '') return ''
  const lower = token.toLowerCase()
  if (BRAND_WORDS.has(lower)) return BRAND_WORDS.get(lower)
  if (/^o[134]$/.test(lower)) return lower
  if (/^[rv]\d+(?:\.\d+)?$/i.test(token)) return token.toUpperCase()
  if (/^k\d+(?:\.\d+)?$/i.test(token)) return token.toUpperCase()
  if (/^m\d+(?:\.\d+)?$/i.test(token)) return token.toUpperCase()
  if (/^\d+(?:\.\d+)?[a-z]?$/i.test(token)) return token
  if (/^qwen\d/i.test(lower)) return `Qwen${token.slice(4)}`
  return token[0].toUpperCase() + token.slice(1)
}

/**
 * Format a raw model identifier into `{ model, effort }`.
 *
 * Examples:
 *  - `'gemini-4-neon-xhigh'` -> `{ model: 'Gemini 4 Neon', effort: 'xhigh' }`
 *  - `'claude-opus-4-5'` -> `{ model: 'Claude Opus 4.5', effort: null }`
 *  - `'gpt-5.4-codex-high'` -> `{ model: 'GPT-5.4 Codex', effort: 'high' }`
 */
export function formatModelDisplay(rawModelId) {
  if (typeof rawModelId !== 'string') return { model: null, effort: null }
  let text = rawModelId.replace(ANSI_RE, '').trim()
  if (text === '') return { model: null, effort: null }

  // Strip provider prefix (`anthropic/claude-opus-4-5`, `openai/gpt-5.4-codex-high`).
  if (text.includes('/')) {
    const tail = text.slice(text.lastIndexOf('/') + 1).trim()
    if (tail !== '') text = tail
  }

  let effort = null
  const parenEffort = EFFORT_PAREN_RE.exec(text)
  if (parenEffort) {
    effort = normalizeEffort(parenEffort[1])
    text = text.slice(0, parenEffort.index).trim()
  }

  let contextTag = ''
  const ctxMatch = CONTEXT_TAG_RE.exec(text)
  if (ctxMatch) {
    contextTag = ` [${ctxMatch[1].toUpperCase()}]`
    text = text.slice(0, ctxMatch.index).trim()
  }

  text = text.replace(DATE_SUFFIX_RE, '').trim()

  if (effort === null) {
    const suffixMatch = EFFORT_SUFFIX_RE.exec(text)
    if (suffixMatch && suffixMatch.index > 0) {
      const candidateEffort = normalizeEffort(suffixMatch[1])
      const remainder = text.slice(0, suffixMatch.index).trim()
      // Avoid stripping `max` from a bare model name like `qwen-max` when no version/family suffix precedes it.
      const keepMaxAsModel = suffixMatch[1].toLowerCase() === 'max' && !/\d/.test(remainder)
      if (candidateEffort !== null && remainder !== '' && !keepMaxAsModel) {
        effort = candidateEffort
        text = remainder
      }
    }
  }

  if (text === '') return { model: null, effort }

  // Preserve already human-formatted display strings (`Gemini 4 Neon`, `GPT-5.4 Codex`, `Claude Opus 4.5`, `GPT-6.2-Sol`).
  const alreadyFormatted = /[A-Z]/.test(text) && !/^[A-Z0-9._-]+$/.test(text)
  if (alreadyFormatted) {
    const clean = text.replace(/\s+/g, ' ').trim() + contextTag
    return { model: clean, effort }
  }

  const rawTokens = text.split(/[-_\s]+/).filter(Boolean)
  if (rawTokens.length === 0) return { model: null, effort }

  const out = []
  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i]
    const lower = tok.toLowerCase()

    // `gpt-5.4`, `gpt-4.1`, `gpt-4o`, `glm-4.5` keep hyphenated prefix (`GPT-5.4`, `GLM-4.5`).
    if ((lower === 'gpt' || lower === 'glm') && i + 1 < rawTokens.length && /^\d/.test(rawTokens[i + 1])) {
      let ver = rawTokens[i + 1]
      i += 1
      if (
        /^\d+$/.test(ver)
        && i + 1 < rawTokens.length
        && /^\d+$/.test(rawTokens[i + 1])
        && rawTokens[i + 1].length <= 2
      ) {
        ver = `${ver}.${rawTokens[i + 1]}`
        i += 1
      }
      out.push(`${formatBrandToken(lower)}-${ver}`)
      continue
    }

    // Merge consecutive short integer version tokens (`4`, `5` -> `4.5`, `3`, `7` -> `3.7`).
    if (
      /^\d{1,2}$/.test(tok)
      && i + 1 < rawTokens.length
      && /^\d{1,2}$/.test(rawTokens[i + 1])
    ) {
      out.push(`${tok}.${rawTokens[i + 1]}`)
      i += 1
      continue
    }

    out.push(formatBrandToken(tok))
  }

  const model = `${out.join(' ').trim()}${contextTag}`
  return { model: model || null, effort }
}

function stripLeadingStatusDecor(line) {
  return line
    .replace(/^[\s│┃║─━═┌┐└┘├┤┬┴┼╭╮╯╰●○◉◎◐◑◒◓◔◕•·▪▫◆◇▶▷▸▹►✳✴✵✶✷✸✹✺✻✼✽✾✿❀❁❂❃❄❅❆❇❈❉❊❋⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]+/u, '')
    .replace(/[\s│┃║─━═┌┐└┘├┤┬┴┼╭╮╯╰]+$/u, '')
    .trim()
}

function stripTrailingEllipsis(value) {
  return String(value ?? '').replace(/(?:\s*(?:…|\.{3}))+$/u, '').trim()
}

function parseContextPercentSegment(seg) {
  const clean = stripTrailingEllipsis(seg)
  if (clean === '') return null
  const m = CONTEXT_PCT_LEADING_RE.exec(clean) ?? CONTEXT_PCT_TRAILING_RE.exec(clean)
  if (!m) return null
  const num = Number(m[1])
  if (!Number.isFinite(num)) return null
  return Math.max(0, Math.min(100, Math.round(num)))
}

function looksLikeGitBranch(token) {
  if (typeof token !== 'string' || token === '') return false
  if (/^[⎇⌥]\s*/u.test(token)) return true
  if (COMMON_BRANCH_NAMES.has(token.toLowerCase())) return true
  if (token.includes('/') && !token.startsWith('/') && !token.startsWith('~/') && !token.startsWith('./') && !token.startsWith('../')) {
    return /^[A-Za-z0-9._-]+\/[A-Za-z0-9._/@+-]+$/.test(token)
  }
  return false
}

function isSlugOrBranchCandidate(token) {
  if (typeof token !== 'string') return false
  const clean = token.replace(/^[⎇⌥]\s*/u, '').trim()
  if (clean === '' || clean.length > 120) return false
  if (/\s/.test(clean)) return false
  return /^[A-Za-z0-9._/@~+-]+$/.test(clean) && /[A-Za-z0-9]/.test(clean)
}

/**
 * Parse warning badge metadata (`{ count, hint }`) from a terminal footer / shortcut line.
 * E.g. `← for agents · ? for shortcuts   ⚠ 1 warning · f2 to view` -> `{ count: 1, hint: 'f2 to view' }`.
 */
export function parseWarningsFromFooterLine(rawLine) {
  if (typeof rawLine !== 'string' || rawLine.trim() === '') return null
  const plain = stripLeadingStatusDecor(rawLine.replace(ANSI_RE, ''))
  if (plain === '' || plain.length > 420) return null
  const m = WARNING_SEGMENT_RE.exec(plain)
  if (!m) return null
  const count = Number.parseInt(m[1], 10)
  if (!Number.isFinite(count) || count <= 0) return null
  let hint = m[2] ? stripTrailingEllipsis(m[2]) : null
  if (hint !== null) {
    if (
      hint === ''
      || parseContextPercentSegment(hint) !== null
      || MODEL_FAMILY_RE.test(hint)
      || hint.length > 48
    ) {
      hint = null
    }
  }
  return { count, hint }
}

function parseFooterLine(rawLine) {
  const cleanedLine = stripLeadingStatusDecor(rawLine)
  if (cleanedLine === '' || cleanedLine.length > 420) return null
  if (/^Swarm\s*\(/i.test(cleanedLine)) return null

  const inlineWarnings = parseWarningsFromFooterLine(cleanedLine)

  const withoutHints = cleanedLine
    .replace(HINT_NOISE_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (withoutHints === '' || withoutHints.length > 320) return null

  const segments = withoutHints
    .split(/\s*[·•|]\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (segments.length < 2) return null

  let mode = null
  let profile = null
  let model = null
  let effort = null
  let contextPercent = null
  const postModelTokens = []

  for (let i = 0; i < segments.length; i += 1) {
    const rawSeg = segments[i]
    const seg = stripTrailingEllipsis(rawSeg)
    if (seg === '') continue
    const segLower = seg.toLowerCase()

    // Skip leftover shortcut/status hints inside a segment.
    if (
      /^(?:esc\b|ctrl\+|alt\+|shift\+|tab\b|\?\s*for\b|←\s*for\b|->\s*for\b|f\d{1,2}\s+to\b|\u26a0\ufe0f?\s*\d+\s+warnings?\b|\d+\s+warnings?\b|\d+\s+posts?\b|\d+\s+subagents?(?:\(s\))?\b|board\b|dismiss\b)/i.test(seg)
    ) {
      continue
    }

    // Context usage percentage (`Context 39%`, `45% context`, `ctx 82%`).
    const parsedCtx = parseContextPercentSegment(seg)
    if (parsedCtx !== null) {
      contextPercent = parsedCtx
      continue
    }

    // Effort token (`xhigh`, `high`, `medium`, `low`, `reasoning: high`).
    const reasoningMatch = /^(?:reasoning|effort)\s*[:=]?\s*([a-z_-]+)$/i.exec(seg)
    if (reasoningMatch) {
      const parsedEff = normalizeEffort(reasoningMatch[1])
      if (parsedEff !== null) {
        effort = parsedEff
        continue
      }
    }
    const directEffort = normalizeEffort(segLower)
    if (directEffort !== null && (i === segments.length - 1 || model !== null)) {
      effort = directEffort
      continue
    }

    // Mode token (typically at the start of the footer, before the model).
    if (mode === null && model === null) {
      const parsedMode = normalizeMode(segLower)
      if (parsedMode !== null) {
        mode = parsedMode
        continue
      }
    }

    // Model token (known model family name or raw model id, including space-separated `GPT-6.2-Sol xhigh`).
    if (model === null && MODEL_FAMILY_RE.test(seg)) {
      const formatted = formatModelDisplay(seg)
      if (formatted.model !== null) {
        model = formatted.model
        if (formatted.effort !== null && effort === null) effort = formatted.effort
        continue
      }
    }

    // Profile / persona name (e.g. `Orchestrator`, `pi`, `Architect`), short clean label before model.
    if (profile === null && model === null && seg.length <= 36 && /^[A-Za-z\p{L}][A-Za-z0-9\p{L}_ .-]*$/u.test(seg)) {
      profile = seg
      continue
    }

    // Workspace slug / git branch tokens appearing after model (e.g. `seedance-settle-recovery-20261128 · fix/settlement-recovery-20261128`).
    if (model !== null && isSlugOrBranchCandidate(seg)) {
      postModelTokens.push(seg)
    }
  }

  if (model === null && !(mode !== null && (profile !== null || effort !== null))) {
    return null
  }

  let workspaceSlug = null
  let branch = null
  if (postModelTokens.length >= 2) {
    const clean0 = postModelTokens[0].replace(/^[⎇⌥]\s*/u, '')
    const clean1 = postModelTokens[1].replace(/^[⎇⌥]\s*/u, '')
    if (looksLikeGitBranch(postModelTokens[0]) && !looksLikeGitBranch(postModelTokens[1])) {
      branch = clean0
      workspaceSlug = clean1
    } else {
      workspaceSlug = clean0
      branch = clean1
    }
  } else if (postModelTokens.length === 1) {
    const clean0 = postModelTokens[0].replace(/^[⎇⌥]\s*/u, '')
    if (looksLikeGitBranch(postModelTokens[0])) {
      branch = clean0
    } else {
      workspaceSlug = clean0
    }
  }

  return {
    mode,
    profile,
    model,
    effort,
    workspaceSlug,
    branch,
    contextPercent,
    warnings: inlineWarnings,
    raw: withoutHints,
  }
}

/**
 * Return `true` when a terminal line is pure agent footer/shortcut/warning chrome
 * that should be excluded from conversation digests, titles, and task briefs.
 */
export function isFooterChromeLine(rawLine) {
  if (typeof rawLine !== 'string') return false
  const cleaned = stripLeadingStatusDecor(rawLine.replace(ANSI_RE, ''))
  if (cleaned === '') return false
  if (SWARM_FOOTER_RE.test(cleaned)) return true
  if (parseFooterLine(cleaned) !== null) return true

  const parts = cleaned
    .split(/\s*(?:[·•|]|\s{2,})\s*/)
    .map((p) => stripTrailingEllipsis(p))
    .filter(Boolean)
  if (parts.length === 0) return false
  if (parts.every((part) => FOOTER_CHROME_ONLY_RE.test(part))) return true
  return false
}

/**
 * Parse runtime status from terminal footer text (single line or full ANSI screen capture).
 * Returns `{ mode, profile, model, effort, workspaceSlug, branch, contextPercent, warnings, raw }`
 * (with V8 extended fields non-enumerable when all absent for strict V7 deepEqual compatibility),
 * or `null` when no footer bar is present.
 */
export function parseRuntimeFromFooter(text) {
  if (typeof text !== 'string' || text.trim() === '') return null
  const plain = text.replace(ANSI_RE, '')
  const lines = plain
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) return null

  const tail = lines.slice(-14)
  let footerWarnings = null
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const parsed = parseFooterLine(tail[i])
    if (parsed !== null) {
      let warnings = parsed.warnings ?? footerWarnings
      if (warnings === null) {
        for (const offset of [1, 2, -1]) {
          const neighbor = tail[i + offset]
          if (neighbor !== undefined) {
            const w = parseWarningsFromFooterLine(neighbor)
            if (w !== null) {
              warnings = w
              break
            }
          }
        }
      }

      const hasExtended = parsed.workspaceSlug !== null
        || parsed.branch !== null
        || parsed.contextPercent !== null
        || warnings !== null

      if (hasExtended) {
        return {
          mode: parsed.mode,
          profile: parsed.profile,
          model: parsed.model,
          effort: parsed.effort,
          workspaceSlug: parsed.workspaceSlug,
          branch: parsed.branch,
          contextPercent: parsed.contextPercent,
          warnings,
          raw: parsed.raw,
        }
      }

      const base = {
        mode: parsed.mode,
        profile: parsed.profile,
        model: parsed.model,
        effort: parsed.effort,
        raw: parsed.raw,
      }
      Object.defineProperties(base, {
        workspaceSlug: { value: null, enumerable: false, configurable: true, writable: true },
        branch: { value: null, enumerable: false, configurable: true, writable: true },
        contextPercent: { value: null, enumerable: false, configurable: true, writable: true },
        warnings: { value: null, enumerable: false, configurable: true, writable: true },
      })
      return base
    }

    if (footerWarnings === null && isFooterChromeLine(tail[i])) {
      const w = parseWarningsFromFooterLine(tail[i])
      if (w !== null) footerWarnings = w
    }
  }
  return null
}

/** Create an incremental runtime accumulator for streaming transcript ingestion. */
export function createRuntimeAccumulator() {
  return {
    modelId: null,
    displayModel: null,
    mode: null,
    profile: null,
    effort: null,
  }
}

function noteRuntimeModel(state, ...candidates) {
  for (const candidate of candidates) {
    const value = str(candidate)
    if (value !== null) {
      state.modelId = value
      state.displayModel = null
      const formatted = formatModelDisplay(value)
      if (formatted.effort !== null) state.effort = formatted.effort
      return
    }
  }
}

function noteRuntimeEffort(state, ...candidates) {
  for (const candidate of candidates) {
    const value = normalizeEffort(candidate)
    if (value !== null) {
      state.effort = value
      return
    }
  }
}

function noteRuntimeMode(state, ...candidates) {
  for (const candidate of candidates) {
    const raw = str(candidate)
    if (raw === null) continue
    const normalized = normalizeMode(raw)
    state.mode = normalized ?? raw.toLowerCase()
    return
  }
}

function noteRuntimeProfile(state, ...candidates) {
  for (const candidate of candidates) {
    const value = str(candidate)
    if (value !== null) {
      state.profile = value
      return
    }
  }
}

function detectKindForRuntime(record) {
  if (record.type === 'turn_context' || record.type === 'response_item' || record.type === 'event_msg') return 'codex'
  if (record.type === 'model_change' || record.type === 'thinking_level_change') return 'pi'
  if (record.type === 'PLANNER_RESPONSE' || record.type === 'USER_INPUT' || record.type === 'CHECKPOINT') return 'agy'
  if (record.type === 'permission-mode' || record.type === 'mode') return 'claude'
  if ((record.type === 'assistant' || record.type === 'user') && isObject(record.message)) return 'claude'
  if (record.type === 'message' && isObject(record.message)) return 'pi'
  return 'agy'
}

/**
 * Ingest a single parsed transcript JSONL record into an incremental runtime accumulator.
 */
export function ingestRuntimeRecord(state, record, kind = null) {
  if (!isObject(state) || !isObject(record)) return
  const effectiveKind = kind ?? detectKindForRuntime(record)
  const payload = isObject(record.payload) ? record.payload : null
  const msg = isObject(record.message) ? record.message : null
  const meta = isObject(record.metadata) ? record.metadata : null

  if (effectiveKind === 'claude') {
    if (record.isSidechain === true) return
    if (record.type === 'permission-mode' || record.type === 'mode') {
      noteRuntimeMode(state, record.permissionMode, record.permission_mode, record.mode, record.value)
    }
    noteRuntimeMode(state, record.permissionMode, record.permission_mode)
    noteRuntimeEffort(state, record.effort, record.thinkingLevel, record.thinking_level, msg?.effort)
    noteRuntimeProfile(state, record.profile, record.agentName, record.agent_name)
    if (record.type === 'assistant' && record.isApiErrorMessage !== true) {
      noteRuntimeModel(state, msg?.model, record.model)
    }
    return
  }

  if (effectiveKind === 'codex') {
    if (record.type === 'session_meta' && payload) {
      noteRuntimeModel(state, payload.model)
      noteRuntimeEffort(state, payload.effort, payload.reasoning_effort, payload.model_reasoning_effort)
      return
    }
    if (record.type === 'turn_context' && payload) {
      noteRuntimeModel(state, payload.model)
      noteRuntimeEffort(state, payload.effort, payload.reasoning_effort, payload.model_reasoning_effort)
      const collabMode = isObject(payload.collaboration_mode) ? payload.collaboration_mode.mode : payload.collaboration_mode
      if (str(collabMode) !== null) {
        noteRuntimeMode(state, collabMode)
      } else if (payload.approval_policy === 'never' || payload.sandbox_policy?.mode === 'danger-full-access') {
        state.mode = 'bypass'
      } else if (payload.approval_policy === 'on-request' || payload.approval_policy === 'on-failure') {
        state.mode = 'auto'
      } else if (str(payload.approval_policy) !== null) {
        noteRuntimeMode(state, payload.approval_policy)
      }
      noteRuntimeProfile(state, payload.profile)
      return
    }
    if (record.type === 'event_msg' && payload?.type === 'token_count' && isObject(payload.info)) {
      noteRuntimeModel(state, payload.info.model, payload.model)
    }
    return
  }

  if (effectiveKind === 'pi') {
    if (record.type === 'model_change') {
      noteRuntimeModel(state, record.modelId, record.model)
      return
    }
    if (record.type === 'thinking_level_change') {
      noteRuntimeEffort(state, record.thinkingLevel, record.thinking_level, record.level)
      return
    }
    if (record.type === 'message' && msg?.role === 'assistant') {
      noteRuntimeModel(state, msg.model, record.model)
      noteRuntimeEffort(state, msg.thinkingLevel, record.thinkingLevel)
    }
    return
  }

  // agy / generic
  noteRuntimeModel(
    state,
    record.model,
    record.modelId,
    record.model_id,
    msg?.model,
    meta?.model,
    meta?.modelName,
    meta?.model_name,
    record.llmUsage?.model,
    record.llm_usage?.model,
  )
  noteRuntimeMode(
    state,
    record.mode,
    record.permission_mode,
    record.permissionMode,
    meta?.mode,
    meta?.permission_mode,
    meta?.permissionMode,
  )
  noteRuntimeProfile(
    state,
    record.profile,
    record.agent_profile,
    record.agentProfile,
    meta?.profile,
    meta?.agent_profile,
  )
  noteRuntimeEffort(
    state,
    record.effort,
    record.reasoning_effort,
    record.reasoningEffort,
    record.thinking_level,
    record.thinkingLevel,
    meta?.effort,
    meta?.reasoning_effort,
  )

  if (record.type === 'USER_INPUT' && typeof record.content === 'string' && record.content.includes('USER_SETTINGS_CHANGE')) {
    const m = SETTINGS_MODEL_RE.exec(record.content)
    if (m) {
      const parsed = formatModelDisplay(m[1])
      if (state.modelId === null && parsed.model !== null) state.displayModel = parsed.model
      if (parsed.effort !== null) state.effort = parsed.effort
    }
  }
}

/** Finalize an incremental runtime accumulator into `{ mode, profile, model, modelId, effort }`. */
export function finalizeRuntimeAccumulator(state, { fallbackModelId = null } = {}) {
  const modelId = str(state?.modelId) ?? str(fallbackModelId) ?? null
  const formatted = modelId !== null ? formatModelDisplay(modelId) : { model: null, effort: null }
  const model = formatted.model ?? str(state?.displayModel) ?? null
  const effort = state?.effort ?? formatted.effort ?? null
  const mode = state?.mode ?? null
  const profile = state?.profile ?? null
  return { mode, profile, model, modelId, effort }
}

/**
 * Extract latest runtime configuration (`{ mode, profile, model, modelId, effort }`)
 * from an array of transcript records.
 */
export function extractRuntimeFromRecords(records, kind = null) {
  const acc = createRuntimeAccumulator()
  if (Array.isArray(records)) {
    for (const record of records) ingestRuntimeRecord(acc, record, kind)
  }
  return finalizeRuntimeAccumulator(acc)
}

/**
 * Resolve the confined `<home>/.gemini/antigravity-cli/brain/<id>/.system_generated/swarm/plan.json`
 * path for an `agy` transcript path, returning `{ realPlan }` or `null` if outside root or missing.
 */
export function resolveConfinedSwarmPlanPath(transcriptPath, { home = os.homedir(), fs = nodeFs } = {}) {
  if (typeof transcriptPath !== 'string' || transcriptPath === '' || transcriptPath.includes('\0') || !path.isAbsolute(transcriptPath)) {
    return null
  }
  const brainRoot = transcriptRoot('agy', home)
  if (brainRoot === null) return null

  let realRoot
  try {
    realRoot = fs.realpathSync(brainRoot)
  } catch {
    return null
  }

  const lexicalTranscript = path.resolve(transcriptPath)
  if (!isInside(brainRoot, lexicalTranscript) && !isInside(realRoot, lexicalTranscript)) {
    return null
  }

  let realTranscript
  try {
    realTranscript = fs.realpathSync(lexicalTranscript)
  } catch {
    return null
  }
  if (!isInside(realRoot, realTranscript)) return null

  const rel = path.relative(realRoot, realTranscript)
  const segments = rel.split(path.sep).filter(Boolean)
  if (segments.length < 2) return null
  const brainId = segments[0]
  if (brainId === '.' || brainId === '..' || brainId.includes('\0')) return null

  const brainDir = path.join(realRoot, brainId)
  const planCandidate = path.join(brainDir, '.system_generated', 'swarm', 'plan.json')

  let realPlan
  try {
    realPlan = fs.realpathSync(planCandidate)
  } catch {
    return null
  }

  if (!isInside(realRoot, realPlan) || !isInside(brainDir, realPlan)) return null
  if (path.basename(realPlan) !== 'plan.json') return null
  return realPlan
}

function normalizeSwarmPlan(raw) {
  if (!isObject(raw)) return null

  let goal = null
  if (isObject(raw.goal)) {
    const title = str(raw.goal.title) ?? str(raw.goal.name) ?? ''
    const line = str(raw.goal.line) ?? str(raw.goal.summary) ?? str(raw.goal.description) ?? ''
    if (title !== '' || line !== '') goal = { title, line }
  } else if (typeof raw.goal === 'string' && raw.goal.trim() !== '') {
    goal = { title: raw.goal.trim(), line: '' }
  }

  const tasks = {}
  if (isObject(raw.tasks)) {
    for (const [key, value] of Object.entries(raw.tasks)) {
      const name = str(key)
      if (name === null) continue
      if (typeof value === 'string') {
        tasks[name] = value
      } else if (isObject(value)) {
        tasks[name] = str(value.title) ?? str(value.description) ?? str(value.summary) ?? ''
      }
    }
  }

  const threads = []
  if (Array.isArray(raw.threads)) {
    for (const entry of raw.threads) {
      if (!isObject(entry)) continue
      const id = str(entry.id) ?? ''
      const title = str(entry.title) ?? str(entry.name) ?? ''
      const threadGoal = str(entry.goal) ?? str(entry.summary) ?? ''
      const threadTasks = Array.isArray(entry.tasks)
        ? entry.tasks.filter((t) => typeof t === 'string' && t.trim() !== '')
        : []
      if (id !== '' || title !== '' || threadGoal !== '' || threadTasks.length > 0) {
        threads.push({ id, title, goal: threadGoal, tasks: threadTasks })
      }
    }
  }

  if (goal === null && Object.keys(tasks).length === 0 && threads.length === 0) {
    return null
  }

  return { goal, tasks, threads }
}

/**
 * Read and normalize `<home>/.gemini/antigravity-cli/brain/<id>/.system_generated/swarm/plan.json`
 * for an `agy` transcript path. Strictly confines all symlink resolutions inside the `agy` brain root.
 * Returns `{ goal, tasks, threads }` or `null`. Never leaks paths outside root.
 */
export function readConfinedSwarmPlan(transcriptPath, { home = os.homedir(), fs = nodeFs } = {}) {
  const realPlan = resolveConfinedSwarmPlanPath(transcriptPath, { home, fs })
  if (realPlan === null) return null

  let fd
  try {
    fd = fs.openSync(realPlan, readOnlyFlags(fs))
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_PLAN_BYTES) return null
    const buf = Buffer.allocUnsafe(stat.size)
    let offset = 0
    while (offset < stat.size) {
      const got = fs.readSync(fd, buf, offset, stat.size - offset, offset)
      if (got <= 0) break
      offset += got
    }
    const parsed = JSON.parse(buf.toString('utf8', 0, offset))
    return normalizeSwarmPlan(parsed)
  } catch {
    return null
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
  }
}
