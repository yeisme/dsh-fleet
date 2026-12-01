/**
 * Fleet V5 Pane Metrics Engine:
 *  - Incrementally parses agent transcript JSONL files (`claude`, `codex`, `pi`, `agy`)
 *    with strict symlink & root confinement via `lib/transcripts/locate.js`.
 *  - Memory-cached by `(paneId, path, mtimeMs, size)` with append-only byte-offset tracking
 *    so repeated polls are O(1) when files are unchanged.
 *  - Computes real activity (turns, steps, toolCalls, llmMs, toolMs, decodeTokPerSec),
 *    token/cache usage (matching DSH `StatsPills.tsx` cacheHitPercent formula), and
 *    latest-turn context footprint (honestly returning `context: null` when no real
 *    prompt token usage exists).
 */
import nodeFs from 'node:fs'
import os from 'node:os'
import { locate as defaultLocate, readOnlyFlags } from '../transcripts/locate.js'
import { blocksOf, clip, count, describeInput, isObject, str, timeOf } from '../transcripts/frames.js'
import {
  createRuntimeAccumulator,
  finalizeRuntimeAccumulator,
  ingestRuntimeRecord,
  readConfinedSwarmPlan,
  resolveConfinedSwarmPlanPath,
} from './runtime-status.js'

const MAX_READ_BYTES = 32 * 1024 * 1024
const READ_CHUNK_BYTES = 512 * 1024
const MAX_CACHE_ENTRIES = 256
const MAX_INFERRED_GAP_MS = 30 * 60 * 1000
const MAX_LATENCY_SAMPLES = 64
const MAX_RECENT_TURNS = 12
const MAX_SPANS_PER_TURN = 32
const SPAN_LABEL_MAX = 48
const IDLE_GAP_THRESHOLD_MS = 500

export const TOOL_MIX_CATEGORIES = Object.freeze(['read', 'edit', 'bash', 'search', 'mcp', 'other'])
export const TRACE_SPAN_KIND_LIST = Object.freeze(['llm', 'read', 'edit', 'bash', 'search', 'mcp', 'approval', 'idle'])
const APPROVAL_SPAN_RE = /(?:approv|ask_user|askuserquestion|ask_question|confirm|permission|notify_user)/i
const LLM_KIND_LABELS = Object.freeze({
  claude: 'Claude',
  codex: 'Codex',
  pi: 'Pi',
  agy: 'AGY',
})

const BASH_TOOLS = new Set([
  'bash',
  'shell',
  'exec',
  'terminal',
  'run_command',
  'run_shell',
  'local_shell',
  'local_shell_call',
  'command_status',
  'send_command_input',
  'bashexecution',
  'powershell',
  'zsh',
  'sh',
  'exec_command',
  'write_stdin',
  'run_terminal',
])

const EDIT_TOOLS = new Set([
  'edit',
  'write',
  'multiedit',
  'notebookedit',
  'apply_patch',
  'patch',
  'str_replace',
  'replace_file_content',
  'multi_replace_file_content',
  'write_to_file',
  'write_file',
  'edit_file',
  'create_file',
  'delete_file',
  'move_file',
  'rename_file',
  'insert_edit',
  'update_file',
])

const SEARCH_TOOLS = new Set([
  'grep',
  'glob',
  'find',
  'search',
  'ripgrep',
  'rg',
  'web_search',
  'websearch',
  'web_search_call',
  'search_web',
  'grep_search',
  'find_by_name',
  'codebase_search',
  'list_dir',
  'ls',
  'listdir',
  'find_files',
  'search_files',
  'read_url',
  'fetch',
  'webfetch',
])

const READ_TOOLS = new Set([
  'read',
  'read_file',
  'view_file',
  'view_file_outline',
  'view_code_item',
  'cat',
  'open_file',
  'get_file',
  'inspect',
  'read_terminal',
  'read_resource',
  'read_notebook',
])

const OTHER_TOOLS = new Set([
  'todowrite',
  'todoread',
  'todo_write',
  'todo_read',
  'task',
  'agent',
  'askuserquestion',
  'ask_question',
  'update_steps',
  'read_board',
  'post_message',
  'swarm',
  'swarm_wait',
])

export function emptyToolMix() {
  return { read: 0, edit: 0, bash: 0, search: 0, mcp: 0, other: 0 }
}

/**
 * Classify a transcript tool name into one of `read | edit | bash | search | mcp | other`.
 */
export function classifyToolName(name) {
  if (typeof name !== 'string') return 'other'
  const raw = name.trim().toLowerCase()
  if (raw === '') return 'other'
  if (raw.startsWith('mcp__') || raw.startsWith('mcp:') || raw.startsWith('mcp_') || raw.startsWith('mcp.') || raw.includes('__mcp__')) {
    return 'mcp'
  }
  const bare = raw.includes(':') ? raw.slice(raw.lastIndexOf(':') + 1) : raw
  if (OTHER_TOOLS.has(bare)) return 'other'
  if (BASH_TOOLS.has(bare)) return 'bash'
  if (EDIT_TOOLS.has(bare)) return 'edit'
  if (SEARCH_TOOLS.has(bare)) return 'search'
  if (READ_TOOLS.has(bare)) return 'read'
  if (/(?:^|_)(?:bash|shell|exec|terminal|command)(?:_|$)/.test(bare)) return 'bash'
  if (/(?:^|_)(?:edit|write_file|write_to_file|patch|replace|create_file|delete_file)(?:_|$)/.test(bare)) return 'edit'
  if (/(?:^|_)(?:grep|glob|search|find|fetch|list_dir)(?:_|$)/.test(bare)) return 'search'
  if (/(?:^|_)(?:read_file|view_file|cat|open_file|inspect)(?:_|$)/.test(bare)) return 'read'
  return 'other'
}

/**
 * Classify a transcript tool name into a trace span kind:
 * `'read' | 'edit' | 'bash' | 'search' | 'mcp' | 'approval'`.
 */
export function classifySpanKind(toolName) {
  const raw = typeof toolName === 'string' ? toolName.trim() : ''
  if (raw !== '' && APPROVAL_SPAN_RE.test(raw)) return 'approval'
  const cat = classifyToolName(raw)
  if (cat === 'read' || cat === 'edit' || cat === 'bash' || cat === 'search' || cat === 'mcp') return cat
  return 'mcp'
}

/**
 * Compute P50 / P90 / P99 latency percentiles (in integer ms) from numeric duration samples.
 */
export function computePercentiles(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return { p50Ms: null, p90Ms: null, p99Ms: null }
  }
  const sorted = samples
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b)
  if (sorted.length === 0) {
    return { p50Ms: null, p90Ms: null, p99Ms: null }
  }
  const at = (p) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
    return Math.round(sorted[idx])
  }
  return {
    p50Ms: at(50),
    p90Ms: at(90),
    p99Ms: at(99),
  }
}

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

const DEFAULT_KIND_WINDOWS = Object.freeze({
  claude: 200_000,
  codex: 200_000,
  pi: 200_000,
  agy: 1_000_000,
})

const CLAUDE_INJECTED = /^\s*<(?:command-name|command-message|command-args|local-command-(?:caveat|stdout|stderr)|system-reminder|bash-input|bash-stdout|bash-stderr|task-notification)\b/
const CODEX_INJECTED = /^\s*(?:<(?:environment_context|user_instructions|turn_aborted|permissions[ _]instructions|collaboration_mode|skills_instructions|user_shell_command)\b|# AGENTS\.md instructions)/
const AGY_SYSTEM_TAG = /^\s*(?:The following is a <SYSTEM_MESSAGE>|<SYSTEM_MESSAGE\b)/i
const NON_FINAL_REASONS = new Set(['toolUse', 'tool_use', 'tool_calls', 'TOOL_CALLS', 'FUNCTION_CALL'])

export function normalizeAgentKind(kind) {
  if (typeof kind !== 'string') return null
  return KIND_ALIASES.get(kind.trim().toLowerCase()) ?? null
}

/**
 * Estimate context window size (in tokens) from a model identifier.
 * Returns `null` when the model is absent or unrecognized.
 */
export function estimateContextWindow(model) {
  if (typeof model !== 'string') return null
  const normalized = model.trim().toLowerCase()
  if (normalized === '') return null

  const bare = normalized.includes('/') ? normalized.slice(normalized.lastIndexOf('/') + 1) : normalized

  if (bare.startsWith('claude')) {
    if (/(?:\[1m\]|-1m\b|\b1m\b)/.test(bare)) return 1_000_000
    return 200_000
  }
  if (bare.startsWith('gemini')) {
    if (/\b2m\b|-2m\b/.test(bare)) return 2_000_000
    return 1_000_000
  }
  if (bare.startsWith('gpt-5') || bare.startsWith('codex') || /^o[134](?:$|-|\.)/.test(bare)) {
    return 200_000
  }
  if (bare.startsWith('gpt-4.1')) return 1_000_000
  if (bare.startsWith('gpt-4')) return 128_000
  if (bare.startsWith('deepseek')) return 128_000
  if (bare.startsWith('qwen')) return 128_000
  if (bare.startsWith('llama')) return 128_000
  if (bare.startsWith('grok')) return 131_072
  if (bare.startsWith('kimi') || bare.startsWith('moonshot')) return 128_000
  if (bare.startsWith('glm')) return 128_000
  if (bare.startsWith('minimax')) return 200_000
  return null
}

function unavailableResult(paneId) {
  return {
    ok: true,
    paneId: typeof paneId === 'string' ? paneId : '',
    available: false,
    activity: null,
    usage: null,
    context: null,
  }
}

function positiveInt(value) {
  const n = count(value)
  return n !== null && n > 0 ? n : null
}

function firstCount(...candidates) {
  for (const candidate of candidates) {
    const n = count(candidate)
    if (n !== null) return n
  }
  return null
}

/**
 * Parse a normalized token usage record from Claude, Codex, Pi, OpenAI, or Gemini/Agy shapes.
 * Returns null if no token count fields are present.
 */
function extractUsageObject(obj, { inputIncludesCache = false } = {}) {
  if (!isObject(obj)) return null

  const explicitUncached = firstCount(obj.uncachedInputTokens, obj.uncached_input_tokens)
  const rawInput = firstCount(
    obj.input_tokens,
    obj.inputTokens,
    obj.input,
    obj.prompt_tokens,
    obj.promptTokens,
    obj.promptTokenCount,
    obj.prompt_token_count,
  )
  const cacheRead = firstCount(
    obj.cache_read_input_tokens,
    obj.cacheReadInputTokens,
    obj.cacheReadTokens,
    obj.cache_read_tokens,
    obj.cacheRead,
    obj.cached_input_tokens,
    obj.cachedInputTokens,
    obj.cachedContentTokenCount,
    obj.cached_content_token_count,
    obj.cached_tokens,
    obj.cachedTokens,
    isObject(obj.prompt_tokens_details) ? obj.prompt_tokens_details.cached_tokens : null,
    isObject(obj.input_tokens_details) ? obj.input_tokens_details.cached_tokens : null,
  )
  const cacheWrite = firstCount(
    obj.cache_creation_input_tokens,
    obj.cacheCreationInputTokens,
    obj.cacheWriteTokens,
    obj.cache_write_tokens,
    obj.cacheWrite,
  )
  const baseOutput = firstCount(
    obj.output_tokens,
    obj.outputTokens,
    obj.output,
    obj.completion_tokens,
    obj.completionTokens,
    obj.candidatesTokenCount,
    obj.candidates_token_count,
  )
  const thoughts = firstCount(obj.thoughtsTokenCount, obj.thoughts_token_count)
  const output = baseOutput !== null
    ? baseOutput + (thoughts ?? 0)
    : thoughts !== null
      ? thoughts
      : null
  const reportedTotal = firstCount(obj.total_tokens, obj.totalTokens, obj.totalTokenCount, obj.total_token_count)

  if (
    explicitUncached === null
    && rawInput === null
    && cacheRead === null
    && cacheWrite === null
    && output === null
  ) {
    return null
  }

  const cr = cacheRead ?? 0
  const cw = cacheWrite ?? 0
  const out = output ?? 0

  let uncached = 0
  if (explicitUncached !== null) {
    uncached = explicitUncached
  } else if (rawInput !== null) {
    // OpenAI/Codex `input_tokens` and Gemini `promptTokenCount` include cached tokens inside input.
    // Claude `input_tokens` and Pi `input` exclude cache read/write tokens.
    const geminiShape = obj.promptTokenCount !== undefined || obj.prompt_token_count !== undefined
    const openaiCacheShape = obj.cached_input_tokens !== undefined
      || obj.cachedInputTokens !== undefined
      || isObject(obj.prompt_tokens_details)
      || isObject(obj.input_tokens_details)
      || obj.prompt_tokens !== undefined
    const subsetByTotal = reportedTotal !== null
      && cr > 0
      && rawInput >= cr
      && rawInput + cw + out === reportedTotal
      && rawInput + cr + cw + out !== reportedTotal
    const separateByTotal = reportedTotal !== null
      && cr > 0
      && rawInput + cr + cw + out === reportedTotal

    const treatAsInclusive = !separateByTotal && (
      subsetByTotal
      || ((inputIncludesCache || geminiShape || openaiCacheShape) && rawInput >= cr)
    )
    uncached = treatAsInclusive ? Math.max(0, rawInput - cr) : rawInput
  }

  return {
    uncachedInputTokens: uncached,
    cacheReadTokens: cr,
    cacheWriteTokens: cw,
    outputTokens: out,
  }
}

function createSwarmTracker() {
  return {
    sawSwarm: false,
    goalTitle: null,
    workers: new Map(),
    postCount: 0,
  }
}

function unwrapSwarmArg(value) {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (trimmed === '') return ''
  const first = trimmed[0]
  const last = trimmed[trimmed.length - 1]
  if ((first === '"' && last === '"') || (first === '{' && last === '}') || (first === '[' && last === ']') || /^\d+$/.test(trimmed)) {
    try { return JSON.parse(trimmed) } catch { return value }
  }
  return value
}

function recordSwarmToolCall(acc, toolName, rawArgs) {
  if (acc.kind !== 'agy' && acc.kind !== null) return
  const verb = typeof toolName === 'string' ? toolName.trim().toLowerCase() : ''
  if (verb !== 'swarm' && verb !== 'post_message' && verb !== 'read_board' && verb !== 'swarm_wait') return

  acc.swarm.sawSwarm = true
  let args = rawArgs
  if (typeof args === 'string') {
    const parsed = unwrapSwarmArg(args)
    if (isObject(parsed)) args = parsed
  }

  if (verb === 'post_message') {
    acc.swarm.postCount += 1
    return
  }

  if (verb !== 'swarm' || !isObject(args)) return
  const action = str(unwrapSwarmArg(args.action))?.toLowerCase() ?? ''
  if (action === 'title') {
    const title = str(unwrapSwarmArg(args.title))
    if (title !== null) acc.swarm.goalTitle = title
    return
  }
  if (action === 'add') {
    const baseName = str(unwrapSwarmArg(args.name))
    if (baseName === null) return
    const rawBrief = str(unwrapSwarmArg(args.brief)) ?? ''
    const brief = rawBrief.startsWith('"') && !rawBrief.endsWith('"') ? rawBrief.slice(1).replace(/\\n/g, ' ') : rawBrief
    const summary = clip(brief.replace(/\s+/g, ' ').trim(), 120)
    const tasks = unwrapSwarmArg(args.tasks)
    const countVal = unwrapSwarmArg(args.n)
    if (Array.isArray(tasks) && tasks.length > 0) {
      for (let i = 0; i < tasks.length; i += 1) {
        const name = `${baseName}-${i + 1}`
        const taskDesc = typeof tasks[i] === 'string' && tasks[i].trim() !== '' ? clip(tasks[i].trim(), 120) : summary
        acc.swarm.workers.set(name, { name, status: 'working', task: taskDesc })
      }
    } else if (Number.isInteger(countVal) && countVal > 1) {
      for (let i = 1; i <= countVal; i += 1) {
        const name = `${baseName}-${i}`
        acc.swarm.workers.set(name, { name, status: 'working', task: summary })
      }
    } else {
      acc.swarm.workers.set(baseName, { name: baseName, status: 'working', task: summary })
    }
    return
  }
  if (action === 'kill') {
    const name = str(unwrapSwarmArg(args.name))
    if (name !== null) {
      const existing = acc.swarm.workers.get(name)
      acc.swarm.workers.set(name, { name, status: 'killed', task: existing?.task ?? '' })
    }
  }
}

function createAccumulator(opts = {}) {
  const kind = normalizeAgentKind(opts.kind)
  return {
    kind,
    model: str(opts.model),
    explicitContextWindow: positiveInt(opts.windowTokens),
    recordIndex: 0,
    userTurns: 0,
    finalTurns: 0,
    stepKeys: new Set(),
    codexTokenSteps: 0,
    codexStepSeq: 0,
    toolCallIds: new Set(),
    anonToolCalls: 0,
    toolErrors: 0,
    toolMix: emptyToolMix(),
    stepLatenciesMs: [],
    callStartAt: new Map(),
    agyPendingCalls: [],
    lastInputAt: null,
    explicitLlmMs: 0,
    inferredLlmMs: 0,
    inferredStepKeys: new Set(),
    turnDurationMs: 0,
    toolMs: 0,
    usageEntries: new Map(),
    codexTotalUsage: null,
    codexSeenTotals: new Set(),
    latestPromptTokens: null,
    hasUsage: false,
    turnSeq: 0,
    completedTurns: [],
    currentTurn: null,
    openToolSpans: new Map(),
    llmSpanByStep: new Map(),
    runtime: createRuntimeAccumulator(),
    swarm: createSwarmTracker(),
  }
}

function cleanTurnLabel(raw, fallback = '') {
  if (typeof raw !== 'string') return fallback
  const firstLine = raw
    .replace(/<[^>]+>/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .find((line) => line !== '')
  if (!firstLine) return fallback
  return clip(firstLine, SPAN_LABEL_MAX)
}

function formatToolSpanLabel(toolName, input) {
  const verb = typeof toolName === 'string' && toolName.trim() !== '' ? toolName.trim() : 'tool'
  const detail = input !== undefined && input !== null ? describeInput(input) : ''
  const combined = detail !== '' ? `${verb} ${detail}` : verb
  return clip(combined.replace(/\s+/g, ' ').trim(), SPAN_LABEL_MAX)
}

function closeCurrentTurn(acc, endAt = null, explicitTotalMs = null) {
  const turn = acc.currentTurn
  if (!turn) return
  if (endAt !== null) {
    for (const span of turn.spans) {
      if (span.durationMs === null && span.startMs !== null) {
        const gap = endAt - span.startMs
        if (gap >= 0 && gap <= MAX_INFERRED_GAP_MS) {
          span.durationMs = Math.max(1, Math.round(gap))
        }
      }
    }
    if (turn.lastAt === null || endAt > turn.lastAt) turn.lastAt = endAt
  }
  if (typeof explicitTotalMs === 'number' && Number.isFinite(explicitTotalMs) && explicitTotalMs > 0) {
    turn.explicitTotalMs = Math.round(explicitTotalMs)
  }
  if (turn.spans.length > 0) {
    acc.completedTurns.push(turn)
    if (acc.completedTurns.length > MAX_RECENT_TURNS) {
      acc.completedTurns.splice(0, acc.completedTurns.length - MAX_RECENT_TURNS)
    }
  }
  acc.currentTurn = null
  acc.llmSpanByStep.clear()
}

function startNewTurn(acc, at = null, rawLabel = '') {
  closeCurrentTurn(acc, at)
  acc.turnSeq += 1
  const label = cleanTurnLabel(rawLabel, `Turn ${acc.turnSeq}`)
  acc.currentTurn = {
    id: `turn-${acc.turnSeq}`,
    turnIndex: acc.turnSeq,
    label,
    startedAt: at,
    lastAt: at,
    explicitTotalMs: null,
    spans: [],
  }
  return acc.currentTurn
}

function ensureCurrentTurn(acc, at = null, rawLabel = '') {
  if (!acc.currentTurn) return startNewTurn(acc, at, rawLabel)
  if (at !== null) {
    if (acc.currentTurn.startedAt === null) acc.currentTurn.startedAt = at
    if (acc.currentTurn.lastAt === null || at > acc.currentTurn.lastAt) acc.currentTurn.lastAt = at
  }
  return acc.currentTurn
}

function pushTurnSpan(turn, span) {
  if (turn.spans.length >= MAX_SPANS_PER_TURN) {
    turn.spans.shift()
  }
  turn.spans.push(span)
  return span
}

function recordLlmSpan(acc, { stepKey = null, at = null, explicitDur = null, prevInputAt = null, isThinking = false, tokens = 0 } = {}) {
  const existing = stepKey !== null ? acc.llmSpanByStep.get(stepKey) : null
  if (existing) {
    if (at !== null && existing.startMs !== null && at > existing.startMs) {
      const nextDur = Math.round(at - existing.startMs)
      if (nextDur <= MAX_INFERRED_GAP_MS && (existing.durationMs === null || nextDur > existing.durationMs)) {
        existing.durationMs = Math.max(1, nextDur)
      }
    }
    if (tokens > 0) existing.tokens = Math.max(existing.tokens || 0, Math.round(tokens))
    if (isThinking && !existing.label.includes('思考')) {
      const provider = LLM_KIND_LABELS[acc.kind] || 'LLM'
      existing.label = `${provider} 思考推理`
    }
    if (acc.currentTurn && at !== null && (acc.currentTurn.lastAt === null || at > acc.currentTurn.lastAt)) {
      acc.currentTurn.lastAt = at
    }
    return existing
  }

  let startMs = null
  let durationMs = null
  if (typeof explicitDur === 'number' && Number.isFinite(explicitDur) && explicitDur > 0) {
    durationMs = Math.round(explicitDur)
    startMs = at !== null ? Math.max(0, at - durationMs) : (prevInputAt ?? acc.currentTurn?.lastAt ?? null)
  } else if (prevInputAt !== null && at !== null && at >= prevInputAt && (at - prevInputAt) <= MAX_INFERRED_GAP_MS) {
    startMs = prevInputAt
    durationMs = Math.max(1, Math.round(at - prevInputAt))
  } else if (at !== null) {
    startMs = at
    durationMs = null
  } else {
    return null
  }

  const turn = ensureCurrentTurn(acc, startMs ?? at)
  const prevSpan = turn.spans.at(-1)
  if (
    prevSpan
    && prevSpan.startMs !== null
    && prevSpan.durationMs !== null
    && startMs !== null
  ) {
    const prevEnd = prevSpan.startMs + prevSpan.durationMs
    const idleGap = startMs - prevEnd
    if (idleGap >= IDLE_GAP_THRESHOLD_MS && idleGap <= MAX_INFERRED_GAP_MS) {
      pushTurnSpan(turn, {
        kind: 'idle',
        label: '调度等待',
        startMs: prevEnd,
        durationMs: Math.round(idleGap),
        tokens: 0,
        status: 'ok',
      })
    }
  }

  const provider = LLM_KIND_LABELS[acc.kind] || 'LLM'
  const span = pushTurnSpan(turn, {
    kind: 'llm',
    label: isThinking ? `${provider} 思考推理` : `${provider} 推理`,
    startMs,
    durationMs,
    tokens: tokens > 0 ? Math.round(tokens) : 0,
    status: 'ok',
  })
  if (stepKey !== null) acc.llmSpanByStep.set(stepKey, span)
  if (at !== null && (turn.lastAt === null || at > turn.lastAt)) turn.lastAt = at
  return span
}

function usageTokenSum(usage) {
  if (!usage) return 0
  return (usage.uncachedInputTokens || 0)
    + (usage.cacheReadTokens || 0)
    + (usage.cacheWriteTokens || 0)
    + (usage.outputTokens || 0)
}

function recordLatencySample(acc, ms) {
  if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_INFERRED_GAP_MS) return
  acc.stepLatenciesMs.push(Math.round(ms))
  if (acc.stepLatenciesMs.length > MAX_LATENCY_SAMPLES) {
    acc.stepLatenciesMs.splice(0, acc.stepLatenciesMs.length - MAX_LATENCY_SAMPLES)
  }
}

function recordToolCall(acc, callId, at, toolName = null, toolInput = null) {
  const id = str(callId)
  let added = false
  if (id !== null) {
    if (!acc.toolCallIds.has(id)) {
      acc.toolCallIds.add(id)
      acc.toolMix[classifyToolName(toolName)] += 1
      if (at !== null) acc.callStartAt.set(id, at)
      added = true
    }
  } else {
    acc.anonToolCalls += 1
    acc.toolMix[classifyToolName(toolName)] += 1
    added = true
  }

  if (added) {
    const turn = ensureCurrentTurn(acc, at)
    const spanKind = classifySpanKind(toolName)
    const span = pushTurnSpan(turn, {
      kind: spanKind,
      label: formatToolSpanLabel(toolName || spanKind, toolInput),
      startMs: at ?? turn.lastAt ?? null,
      durationMs: null,
      tokens: 0,
      status: spanKind === 'approval' ? 'blocked' : 'ok',
    })
    if (id !== null) {
      acc.openToolSpans.set(id, { turn, span })
      if (acc.openToolSpans.size > 128) {
        const oldest = acc.openToolSpans.keys().next().value
        acc.openToolSpans.delete(oldest)
      }
    }
  }
}

function recordToolResult(acc, callId, explicitMs, at, { isError = false, updateLastInput = true } = {}) {
  const dur = count(explicitMs)
  const id = str(callId)
  let resolvedDur = null
  if (isError) acc.toolErrors += 1
  if (dur !== null) {
    acc.toolMs += dur
    recordLatencySample(acc, dur)
    resolvedDur = Math.max(1, Math.round(dur))
    if (id !== null) acc.callStartAt.delete(id)
  } else if (id !== null && at !== null && acc.callStartAt.has(id)) {
    const started = acc.callStartAt.get(id)
    acc.callStartAt.delete(id)
    const gap = at - started
    if (gap >= 0 && gap <= MAX_INFERRED_GAP_MS) {
      acc.toolMs += gap
      recordLatencySample(acc, gap)
      resolvedDur = Math.max(1, Math.round(gap))
    }
  }

  if (id !== null && acc.openToolSpans.has(id)) {
    const { turn, span } = acc.openToolSpans.get(id)
    acc.openToolSpans.delete(id)
    if (isError) span.status = 'error'
    else if (span.status === 'blocked') span.status = 'ok'
    if (resolvedDur !== null) {
      span.durationMs = resolvedDur
      if (span.startMs === null && at !== null) {
        span.startMs = Math.max(0, at - resolvedDur)
      }
    } else if (span.startMs !== null && at !== null) {
      const gap = at - span.startMs
      if (gap >= 0 && gap <= MAX_INFERRED_GAP_MS) {
        span.durationMs = Math.max(1, Math.round(gap))
      }
    }
    if (at !== null && (turn.lastAt === null || at > turn.lastAt)) turn.lastAt = at
  }

  if (updateLastInput && at !== null) acc.lastInputAt = at
}

function recordInferredLlmGap(acc, stepKey, at) {
  if (at === null || acc.lastInputAt === null) return
  if (stepKey !== null && acc.inferredStepKeys.has(stepKey)) return
  const gap = at - acc.lastInputAt
  if (gap >= 0 && gap <= MAX_INFERRED_GAP_MS) {
    acc.inferredLlmMs += gap
    recordLatencySample(acc, gap)
    if (stepKey !== null) acc.inferredStepKeys.add(stepKey)
  }
  acc.lastInputAt = null
}

function recordStepUsage(acc, key, usage) {
  if (!usage) return
  acc.hasUsage = true
  const existing = acc.usageEntries.get(key)
  if (!existing) {
    acc.usageEntries.set(key, usage)
  } else {
    // Same message/step written across multiple blocks: retain the latest/highest snapshot.
    const existingTotal = existing.uncachedInputTokens + existing.cacheReadTokens + existing.cacheWriteTokens + existing.outputTokens
    const nextTotal = usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens
    if (nextTotal >= existingTotal) {
      acc.usageEntries.set(key, usage)
    }
  }
  const promptFootprint = usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
  if (promptFootprint > 0) acc.latestPromptTokens = promptFootprint
}

function noteModel(acc, ...candidates) {
  for (const candidate of candidates) {
    const value = str(candidate)
    if (value !== null) {
      acc.model = value
      return
    }
  }
}

function noteExplicitWindow(acc, ...candidates) {
  for (const candidate of candidates) {
    const n = positiveInt(candidate)
    if (n !== null) {
      acc.explicitContextWindow = n
      return
    }
  }
}

function ingestClaude(acc, record, idx) {
  if (record.isSidechain === true) return
  const at = timeOf(record.timestamp)

  if (record.type === 'system') {
    if (record.subtype === 'turn_duration') {
      acc.finalTurns += 1
      const dur = count(record.durationMs ?? record.duration_ms)
      if (dur !== null) acc.turnDurationMs += dur
      closeCurrentTurn(acc, at, dur)
    }
    return
  }

  if (record.type === 'user') {
    if (record.isMeta === true) return
    const msg = record.message
    if (!isObject(msg)) return
    if (typeof msg.content === 'string') {
      if (msg.content.trim() !== '' && !CLAUDE_INJECTED.test(msg.content)) {
        acc.userTurns += 1
        startNewTurn(acc, at, msg.content)
        if (at !== null) acc.lastInputAt = at
      }
      return
    }
    if (!Array.isArray(msg.content)) return
    let hasUserText = false
    let firstUserText = ''
    for (const block of blocksOf(msg.content)) {
      if (block.type === 'tool_result') {
        recordToolResult(acc, block.tool_use_id, block.durationMs ?? block.duration_ms, at, {
          isError: block.is_error === true || block.isError === true,
        })
      } else if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '' && !CLAUDE_INJECTED.test(block.text)) {
        if (!hasUserText) firstUserText = block.text
        hasUserText = true
      }
    }
    if (hasUserText) {
      acc.userTurns += 1
      startNewTurn(acc, at, firstUserText)
      if (at !== null) acc.lastInputAt = at
    }
    return
  }

  if (record.type === 'assistant') {
    if (record.isApiErrorMessage === true) return
    const msg = record.message
    if (!isObject(msg)) return
    noteModel(acc, msg.model, record.model)
    noteExplicitWindow(acc, msg.context_window, record.context_window)

    const stepKey = str(msg.id) ?? str(record.uuid) ?? `claude:${idx}`
    const isNewStep = !acc.stepKeys.has(stepKey)
    acc.stepKeys.add(stepKey)

    const prevInputAt = acc.lastInputAt
    const explicitDur = count(msg.durationMs ?? msg.duration_ms ?? record.durationMs ?? record.duration_ms)
    if (isNewStep) {
      if (explicitDur !== null) {
        acc.explicitLlmMs += explicitDur
        recordLatencySample(acc, explicitDur)
        acc.lastInputAt = null
      } else {
        recordInferredLlmGap(acc, stepKey, at)
      }
    }

    let stepTokens = 0
    if (isObject(msg.usage)) {
      const usage = extractUsageObject(msg.usage, { inputIncludesCache: false })
      recordStepUsage(acc, stepKey, usage)
      stepTokens = usageTokenSum(usage)
    }

    const contentBlocks = blocksOf(msg.content)
    const hasThinking = contentBlocks.some((b) => b.type === 'thinking')
    recordLlmSpan(acc, {
      stepKey,
      at,
      explicitDur: isNewStep ? explicitDur : null,
      prevInputAt: isNewStep ? prevInputAt : null,
      isThinking: hasThinking,
      tokens: stepTokens,
    })

    for (const block of contentBlocks) {
      if (block.type === 'tool_use') {
        recordToolCall(acc, block.id, at, block.name, block.input)
      }
    }
  }
}

function ingestCodex(acc, record, idx) {
  const payload = record.payload
  const at = timeOf(record.timestamp)

  if (record.type === 'session_meta' && isObject(payload)) {
    noteModel(acc, payload.model)
    noteExplicitWindow(acc, payload.model_context_window, payload.context_window)
    return
  }

  if (record.type === 'turn_context' && isObject(payload)) {
    noteModel(acc, payload.model)
    noteExplicitWindow(acc, payload.model_context_window, payload.context_window)
    return
  }

  if (record.type === 'response_item' && isObject(payload)) {
    switch (payload.type) {
      case 'message': {
        if (payload.role === 'user') {
          const texts = blocksOf(payload.content)
            .filter((b) => typeof b.text === 'string')
            .map((b) => b.text)
            .join('\n')
          if (texts.trim() !== '' && !CODEX_INJECTED.test(texts)) {
            acc.userTurns += 1
            acc.codexStepSeq += 1
            startNewTurn(acc, at, texts)
            if (at !== null) acc.lastInputAt = at
          }
        } else if (payload.role === 'assistant') {
          const stepKey = `codex:s${acc.codexStepSeq}`
          const prevInputAt = acc.lastInputAt
          acc.stepKeys.add(stepKey)
          recordInferredLlmGap(acc, stepKey, at)
          recordLlmSpan(acc, { stepKey, at, prevInputAt })
        }
        return
      }
      case 'reasoning': {
        const stepKey = `codex:s${acc.codexStepSeq}`
        const prevInputAt = acc.lastInputAt
        recordLlmSpan(acc, { stepKey, at, prevInputAt, isThinking: true })
        return
      }
      case 'function_call':
      case 'custom_tool_call':
      case 'local_shell_call': {
        const stepKey = `codex:s${acc.codexStepSeq}`
        const prevInputAt = acc.lastInputAt
        acc.stepKeys.add(stepKey)
        recordInferredLlmGap(acc, stepKey, at)
        recordLlmSpan(acc, { stepKey, at, prevInputAt })
        const toolName = payload.type === 'local_shell_call' ? 'local_shell_call' : payload.name
        const toolInput = payload.type === 'local_shell_call'
          ? { command: isObject(payload.action) ? payload.action.command : payload.command }
          : (payload.arguments ?? payload.input)
        recordToolCall(acc, payload.call_id ?? `codex:call:${idx}`, at, toolName, toolInput)
        return
      }
      case 'web_search_call': {
        const stepKey = `codex:s${acc.codexStepSeq}`
        const prevInputAt = acc.lastInputAt
        acc.stepKeys.add(stepKey)
        recordInferredLlmGap(acc, stepKey, at)
        recordLlmSpan(acc, { stepKey, at, prevInputAt })
        recordToolCall(acc, `codex:search:${idx}`, at, 'web_search_call', payload.action)
        return
      }
      case 'function_call_output':
      case 'custom_tool_call_output': {
        const isErr = payload.is_error === true
          || payload.isError === true
          || (typeof payload.exit_code === 'number' && payload.exit_code !== 0)
          || (typeof payload.status === 'string' && payload.status.toLowerCase() === 'error')
        recordToolResult(acc, payload.call_id, payload.duration_ms ?? payload.durationMs, at, { isError: isErr })
        acc.codexStepSeq += 1
        return
      }
      default:
        return
    }
  }

  if (record.type === 'event_msg' && isObject(payload)) {
    if (payload.type === 'task_complete' || payload.type === 'turn_aborted') {
      acc.finalTurns += 1
      const dur = count(payload.duration_ms ?? payload.durationMs)
      if (dur !== null) acc.turnDurationMs += dur
      closeCurrentTurn(acc, at, dur)
      return
    }
    if (payload.type === 'token_count' && isObject(payload.info)) {
      const info = payload.info
      noteModel(acc, info.model, payload.model)
      noteExplicitWindow(acc, info.model_context_window, info.context_window)

      const totalRaw = isObject(info.total_token_usage) ? info.total_token_usage : null
      const lastRaw = isObject(info.last_token_usage) ? info.last_token_usage : null
      const totalKey = totalRaw && typeof totalRaw.total_tokens === 'number' ? totalRaw.total_tokens : null

      const isDuplicate = totalKey !== null && acc.codexSeenTotals.has(totalKey)
      if (totalKey !== null) acc.codexSeenTotals.add(totalKey)

      if (!isDuplicate) acc.codexTokenSteps += 1

      // Cumulative session total breakdown when available.
      const parsedTotal = totalRaw ? extractUsageObject(totalRaw, { inputIncludesCache: true }) : null
      if (parsedTotal !== null) {
        acc.hasUsage = true
        acc.codexTotalUsage = parsedTotal
      }

      // Per-call usage: always updates latest prompt footprint for context window, and serves as fallback sum.
      const parsedLast = lastRaw ? extractUsageObject(lastRaw, { inputIncludesCache: true }) : null
      if (parsedLast !== null) {
        acc.hasUsage = true
        const promptFootprint = parsedLast.uncachedInputTokens + parsedLast.cacheReadTokens + parsedLast.cacheWriteTokens
        if (promptFootprint > 0) acc.latestPromptTokens = promptFootprint
        if (!isDuplicate) {
          const entryKey = totalKey !== null ? `codex:t:${totalKey}` : `codex:e:${idx}`
          acc.usageEntries.set(entryKey, parsedLast)
          const lastLlm = acc.currentTurn?.spans.findLast((sp) => sp.kind === 'llm')
          if (lastLlm) lastLlm.tokens = Math.max(lastLlm.tokens || 0, usageTokenSum(parsedLast))
        }
      } else if (parsedTotal !== null && acc.latestPromptTokens === null) {
        const promptFootprint = parsedTotal.uncachedInputTokens + parsedTotal.cacheReadTokens + parsedTotal.cacheWriteTokens
        if (promptFootprint > 0) acc.latestPromptTokens = promptFootprint
      }
    }
    return
  }

  if (record.type === 'token_usage_record' || isObject(record.usage)) {
    const src = isObject(record.usage) ? record.usage : isObject(payload) ? payload : record
    const parsed = extractUsageObject(src, { inputIncludesCache: true })
    if (parsed !== null) recordStepUsage(acc, `codex:u:${idx}`, parsed)
  }
}

function ingestPi(acc, record, idx) {
  if (record.type === 'model_change') {
    noteModel(acc, record.modelId, record.model)
    noteExplicitWindow(acc, record.contextWindow, record.context_window)
    return
  }

  if (record.type !== 'message' || !isObject(record.message)) return
  const m = record.message
  const at = timeOf(m.timestamp, record.timestamp)

  if (m.role === 'user') {
    acc.userTurns += 1
    const userText = typeof m.content === 'string'
      ? m.content
      : blocksOf(m.content).filter((b) => typeof b.text === 'string').map((b) => b.text).join('\n')
    startNewTurn(acc, at, userText)
    if (at !== null) acc.lastInputAt = at
    return
  }

  if (m.role === 'assistant') {
    noteModel(acc, m.model, record.model)
    noteExplicitWindow(acc, m.contextWindow, m.context_window)

    const stepKey = str(record.id) ?? `pi:${idx}`
    const prevInputAt = acc.lastInputAt
    acc.stepKeys.add(stepKey)

    const explicitDur = count(m.durationMs ?? m.duration_ms ?? record.durationMs ?? record.duration_ms)
    if (explicitDur !== null) {
      acc.explicitLlmMs += explicitDur
      recordLatencySample(acc, explicitDur)
      acc.lastInputAt = null
    } else {
      recordInferredLlmGap(acc, stepKey, at)
    }

    let stepTokens = 0
    if (isObject(m.usage)) {
      const usage = extractUsageObject(m.usage, { inputIncludesCache: false })
      recordStepUsage(acc, stepKey, usage)
      stepTokens = usageTokenSum(usage)
    }

    const contentBlocks = blocksOf(m.content)
    const hasThinking = contentBlocks.some((b) => b.type === 'thinking')
    recordLlmSpan(acc, {
      stepKey,
      at,
      explicitDur,
      prevInputAt,
      isThinking: hasThinking,
      tokens: stepTokens,
    })

    for (const block of contentBlocks) {
      if (block.type === 'toolCall' || block.type === 'tool_use') {
        recordToolCall(acc, block.id, at, block.name, block.arguments ?? block.input)
      }
    }

    if (typeof m.stopReason === 'string' && m.stopReason !== '' && m.stopReason !== 'toolUse') {
      acc.finalTurns += 1
      closeCurrentTurn(acc, at)
    }
    return
  }

  if (m.role === 'toolResult') {
    recordToolResult(acc, m.toolCallId ?? m.tool_call_id, m.durationMs ?? m.duration_ms, at, {
      isError: m.isError === true || m.is_error === true,
    })
    return
  }

  if (m.role === 'bashExecution') {
    const bashId = `pi:bash:${idx}`
    recordToolCall(acc, bashId, at, 'bash', { command: m.command })
    const dur = count(m.durationMs ?? m.duration_ms)
    if (dur !== null) {
      recordToolResult(acc, bashId, dur, at, {
        isError: typeof m.exitCode === 'number' && m.exitCode !== 0,
        updateLastInput: false,
      })
    }
  }
}

function findAgyUsage(record) {
  const m = isObject(record.message) ? record.message : null
  const meta = isObject(record.metadata) ? record.metadata : null
  const candidates = [
    record.llmUsage,
    record.llm_usage,
    record.usage,
    record.usageMetadata,
    record.usage_metadata,
    record.tokenUsage,
    record.token_usage,
    m?.llmUsage,
    m?.llm_usage,
    m?.usage,
    m?.usageMetadata,
    meta?.llmUsage,
    meta?.llm_usage,
    meta?.usage,
    meta?.usageMetadata,
    meta?.usage_metadata,
    meta?.tokenUsage,
    meta?.token_usage,
    record,
  ]
  for (const candidate of candidates) {
    const parsed = extractUsageObject(candidate, { inputIncludesCache: false })
    if (parsed !== null) return parsed
  }
  return null
}

function ingestAgy(acc, record, idx) {
  const type = typeof record.type === 'string' ? record.type : ''
  const source = typeof record.source === 'string' ? record.source.toUpperCase() : ''
  const role = typeof record.role === 'string' ? record.role.toLowerCase() : ''
  const m = isObject(record.message) ? record.message : null
  const meta = isObject(record.metadata) ? record.metadata : null
  const at = timeOf(record.created_at, record.timestamp, record.at, m?.timestamp, meta?.created_at, meta?.timestamp)

  noteModel(
    acc,
    record.model,
    record.modelId,
    record.model_id,
    m?.model,
    meta?.model,
    meta?.modelName,
    meta?.model_name,
    record.llmUsage?.model,
    record.llm_usage?.model,
  )
  noteExplicitWindow(
    acc,
    record.contextWindow,
    record.context_window,
    record.model_context_window,
    meta?.contextWindow,
    meta?.context_window,
    meta?.modelContextWindow,
    record.llmUsage?.contextWindow,
  )

  if (type === 'USER_INPUT' || type === 'user' || (type === '' && (source === 'USER' || role === 'user')) || (type === 'message' && m?.role === 'user')) {
    const content = m ? m.content : (record.content ?? record.parts ?? record.text)
    let isToolResultOnly = false
    let firstUserText = typeof content === 'string' ? content : ''
    if (Array.isArray(content)) {
      let hasText = false
      for (const block of blocksOf(content)) {
        const btype = typeof block.type === 'string' ? block.type : ''
        if (btype === 'tool_result' || btype === 'toolResult' || btype === 'functionResponse' || isObject(block.functionResponse)) {
          const fr = isObject(block.functionResponse) ? block.functionResponse : block
          recordToolResult(acc, fr.tool_use_id ?? fr.toolCallId ?? fr.call_id ?? fr.callId ?? fr.id, fr.duration_ms ?? fr.durationMs ?? fr.ms, at, {
            isError: fr.is_error === true || fr.isError === true || Boolean(fr.error),
          })
          isToolResultOnly = true
        } else if (typeof block.text === 'string' && block.text.trim() !== '' && !AGY_SYSTEM_TAG.test(block.text)) {
          if (!hasText) firstUserText = block.text
          hasText = true
        }
      }
      if (hasText) isToolResultOnly = false
    } else if (typeof content === 'string' && AGY_SYSTEM_TAG.test(content)) {
      return
    }
    if (!isToolResultOnly) {
      acc.userTurns += 1
      startNewTurn(acc, at, firstUserText)
      if (at !== null) acc.lastInputAt = at
    }
    return
  }

  if (
    type === 'GENERIC'
    || type === 'tool_result'
    || type === 'toolResult'
    || type === 'function_result'
    || type === 'function_response'
    || type === 'TOOL_RESULT'
    || (type === '' && (role === 'tool' || role === 'toolresult' || role === 'tool_result'))
    || (type === 'message' && (m?.role === 'tool' || m?.role === 'toolResult' || m?.role === 'tool_result'))
  ) {
    const src = m ?? record
    let callId = str(src.call_id ?? src.tool_call_id ?? src.tool_use_id ?? src.toolCallId ?? src.callId ?? src.id)
    if (callId !== null) {
      const qIdx = acc.agyPendingCalls.indexOf(callId)
      if (qIdx !== -1) acc.agyPendingCalls.splice(qIdx, 1)
    } else if (acc.agyPendingCalls.length > 0) {
      callId = acc.agyPendingCalls.shift()
    }
    const dur = src.toolMs ?? src.tool_ms ?? src.duration_ms ?? src.durationMs ?? src.ms ?? meta?.durationMs ?? meta?.duration_ms
    const isErr = src.is_error === true || src.isError === true || src.ok === false || Boolean(src.error)
    recordToolResult(acc, callId, dur, at, { isError: isErr })
    return
  }

  if (type === 'tool_call' || type === 'toolCall' || type === 'tool_use' || type === 'function_call' || type === 'TOOL_CALL') {
    const toolName = record.name ?? record.tool_name ?? record.toolName ?? record.function?.name
    const callId = str(record.call_id ?? record.tool_call_id ?? record.callId ?? record.id) ?? `agy:tc:${idx}`
    const args = record.args ?? record.arguments ?? record.input ?? record.function?.arguments
    recordToolCall(acc, callId, at, toolName, args)
    acc.agyPendingCalls.push(callId)
    recordSwarmToolCall(acc, toolName, args)
    return
  }

  if (
    type === 'turn_end'
    || type === 'turn_complete'
    || type === 'task_complete'
    || type === 'final'
    || type === 'done'
    || type === 'TURN_END'
    || type === 'TURN_COMPLETE'
  ) {
    acc.finalTurns += 1
    const dur = count(record.duration_ms ?? record.durationMs ?? record.ms)
    if (dur !== null) acc.turnDurationMs += dur
    const usage = findAgyUsage(record)
    if (usage !== null) recordStepUsage(acc, str(record.id) ?? `agy:end:${idx}`, usage)
    closeCurrentTurn(acc, at, dur)
    return
  }

  if (type === 'usage' || type === 'token_usage' || type === 'USAGE' || type === 'metadata' || type === 'METADATA') {
    const usage = findAgyUsage(record)
    if (usage !== null) {
      const key = str(record.id ?? record.message_id) ?? (record.step_index !== undefined ? `agy:u:${record.step_index}` : `agy:u:${idx}`)
      recordStepUsage(acc, key, usage)
    }
    const llmDur = count(record.llmMs ?? record.llm_ms ?? meta?.llmMs ?? meta?.llm_ms)
    if (llmDur !== null) {
      acc.explicitLlmMs += llmDur
      recordLatencySample(acc, llmDur)
    }
    const toolDur = count(record.toolMs ?? record.tool_ms ?? meta?.toolMs ?? meta?.tool_ms)
    if (toolDur !== null) {
      acc.toolMs += toolDur
      recordLatencySample(acc, toolDur)
    }
    return
  }

  const isModelStep = type === 'PLANNER_RESPONSE'
    || type === 'assistant'
    || type === 'model'
    || (type === '' && (role === 'assistant' || role === 'model' || source === 'MODEL'))
    || (type === 'message' && (m?.role === 'assistant' || m?.role === 'model'))

  if (!isModelStep) return

  const stepKey = str(m?.id ?? record.id ?? record.message_id ?? record.uuid)
    ?? (record.step_index !== undefined ? `agy:step:${record.step_index}` : `agy:${idx}`)
  const isNewStep = !acc.stepKeys.has(stepKey)
  acc.stepKeys.add(stepKey)

  const prevInputAt = acc.lastInputAt
  const llmDur = count(
    record.llmMs ?? record.llm_ms
    ?? meta?.llmMs ?? meta?.llm_ms
    ?? m?.durationMs ?? m?.duration_ms
    ?? record.durationMs ?? record.duration_ms,
  )
  if (isNewStep) {
    if (llmDur !== null) {
      acc.explicitLlmMs += llmDur
      recordLatencySample(acc, llmDur)
      acc.lastInputAt = null
    } else {
      recordInferredLlmGap(acc, stepKey, at)
    }
  }

  const usage = findAgyUsage(record)
  if (usage !== null) recordStepUsage(acc, stepKey, usage)
  const hasThinking = Boolean(record.thinking || record.thought || m?.thinking)
  recordLlmSpan(acc, {
    stepKey,
    at,
    explicitDur: isNewStep ? llmDur : null,
    prevInputAt: isNewStep ? prevInputAt : null,
    isThinking: hasThinking,
    tokens: usageTokenSum(usage),
  })

  const toolCalls = [
    ...(Array.isArray(record.tool_calls) ? record.tool_calls : []),
    ...(Array.isArray(record.toolCalls) ? record.toolCalls : []),
    ...(Array.isArray(m?.tool_calls) ? m.tool_calls : []),
    ...(Array.isArray(m?.toolCalls) ? m.toolCalls : []),
  ]
  for (let i = 0; i < toolCalls.length; i += 1) {
    const tc = toolCalls[i]
    if (!isObject(tc)) continue
    const callId = str(tc.id ?? tc.call_id ?? tc.tool_call_id) ?? `agy:${idx}.${i}`
    const toolName = tc.name ?? tc.tool_name ?? tc.toolName ?? tc.function?.name
    const args = tc.args ?? tc.arguments ?? tc.input ?? tc.function?.arguments
    recordToolCall(acc, callId, at, toolName, args)
    recordSwarmToolCall(acc, toolName, args)
    const tcDur = count(tc.duration_ms ?? tc.durationMs ?? tc.ms)
    if (tcDur !== null) recordToolResult(acc, callId, tcDur, at, { isError: tc.is_error === true || Boolean(tc.error) })
    else acc.agyPendingCalls.push(callId)
  }

  for (const list of [record.parts, record.content, record.response, m?.parts, m?.content]) {
    if (!Array.isArray(list)) continue
    let bIdx = 0
    for (const block of blocksOf(list)) {
      const btype = typeof block.type === 'string' ? block.type : ''
      if (btype === 'tool_use' || btype === 'tool_call' || btype === 'toolCall' || btype === 'functionCall' || isObject(block.functionCall)) {
        const fc = isObject(block.functionCall) ? block.functionCall : block
        const toolName = fc.name ?? fc.tool_name ?? fc.toolName ?? block.name
        const callId = str(fc.id ?? fc.call_id ?? fc.tool_call_id) ?? `agy:blk:${idx}.${bIdx}`
        const args = fc.args ?? fc.arguments ?? fc.input
        recordToolCall(acc, callId, at, toolName, args)
        acc.agyPendingCalls.push(callId)
        recordSwarmToolCall(acc, toolName, args)
      } else if (btype === 'tool_result' || btype === 'toolResult' || btype === 'functionResponse' || isObject(block.functionResponse)) {
        const fr = isObject(block.functionResponse) ? block.functionResponse : block
        recordToolResult(acc, fr.tool_use_id ?? fr.toolCallId ?? fr.call_id ?? fr.callId ?? fr.id, fr.duration_ms ?? fr.durationMs ?? fr.ms, at, {
          isError: fr.is_error === true || fr.isError === true || Boolean(fr.error),
        })
      }
      bIdx += 1
    }
  }

  const stopReason = str(m?.stop_reason ?? m?.stopReason ?? record.stop_reason ?? record.stopReason ?? record.finish_reason ?? record.finishReason)
  if ((stopReason !== null && !NON_FINAL_REASONS.has(stopReason)) || record.final === true) {
    acc.finalTurns += 1
    closeCurrentTurn(acc, at)
  }
}

function detectRecordKind(record) {
  if (record.type === 'response_item' || record.type === 'event_msg' || record.type === 'turn_context') return 'codex'
  if (record.type === 'model_change' || (record.type === 'message' && isObject(record.message) && (record.message.role === 'toolResult' || record.message.stopReason !== undefined))) return 'pi'
  if (record.type === 'PLANNER_RESPONSE' || record.type === 'USER_INPUT' || record.type === 'GENERIC' || record.type === 'TURN_END' || record.llmUsage !== undefined || record.llm_usage !== undefined || record.usageMetadata !== undefined) return 'agy'
  if ((record.type === 'assistant' || record.type === 'user') && isObject(record.message) && record.uuid !== undefined) return 'claude'
  if (record.type === 'system' && record.subtype === 'turn_duration') return 'claude'
  if (record.type === 'message' && isObject(record.message)) return 'pi'
  return 'agy'
}

function ingestRecord(acc, record) {
  if (!isObject(record)) return
  const idx = acc.recordIndex
  acc.recordIndex += 1
  const kind = acc.kind ?? detectRecordKind(record)
  ingestRuntimeRecord(acc.runtime, record, kind)
  switch (kind) {
    case 'claude':
      ingestClaude(acc, record, idx)
      break
    case 'codex':
      ingestCodex(acc, record, idx)
      break
    case 'pi':
      ingestPi(acc, record, idx)
      break
    default:
      ingestAgy(acc, record, idx)
      break
  }
}

function buildSwarmSummary(acc, swarmPlan) {
  const plan = isObject(swarmPlan) ? swarmPlan : null
  const tracker = acc.swarm
  if (acc.kind !== 'agy' && !(acc.kind === null && tracker.sawSwarm)) return null
  if (plan === null && !tracker.sawSwarm) return null

  const goal = plan?.goal
    ?? (tracker.goalTitle ? { title: tracker.goalTitle, line: '' } : null)

  const tasks = {}
  const planTasks = isObject(plan?.tasks) ? plan.tasks : null
  const hasPlanTasks = planTasks !== null && Object.keys(planTasks).length > 0
  const hasActiveWorker = [...tracker.workers.values()].some((w) => w.status !== 'killed')
  for (const [name, info] of tracker.workers) {
    if (info.status === 'killed' && (hasPlanTasks || hasActiveWorker) && !(planTasks && Object.hasOwn(planTasks, name))) {
      continue
    }
    tasks[name] = info.task || ''
  }
  if (planTasks !== null) {
    for (const [name, desc] of Object.entries(planTasks)) {
      tasks[name] = desc
    }
  }

  const threads = Array.isArray(plan?.threads)
    ? plan.threads.map((t) => ({ ...t, tasks: Array.isArray(t.tasks) ? [...t.tasks] : [] }))
    : []

  const workerNames = new Set(Object.keys(tasks))
  const workerCount = workerNames.size
  const postCount = tracker.postCount

  let active = false
  if (tracker.workers.size > 0) {
    active = [...tracker.workers.values()].some((w) => w.status !== 'killed')
  } else if (plan !== null && (workerCount > 0 || threads.length > 0)) {
    active = true
  } else if (tracker.goalTitle !== null) {
    active = true
  }

  return {
    goal: goal ? { ...goal } : null,
    tasks,
    threads,
    workerCount,
    postCount,
    active,
  }
}

function finalizeRecentTurns(acc) {
  const candidates = [...acc.completedTurns]
  if (acc.currentTurn && acc.currentTurn.spans.length > 0) {
    candidates.push(acc.currentTurn)
  }
  if (candidates.length === 0) return []

  const recent = candidates.slice(-MAX_RECENT_TURNS)
  const out = []

  for (const turn of recent) {
    const rawSpans = turn.spans
    const finalizedSpans = []
    let cursor = typeof turn.startedAt === 'number' && Number.isFinite(turn.startedAt) ? turn.startedAt : 0

    for (let i = 0; i < rawSpans.length; i += 1) {
      const sp = rawSpans[i]
      let startMs = typeof sp.startMs === 'number' && Number.isFinite(sp.startMs) ? sp.startMs : null
      let durationMs = typeof sp.durationMs === 'number' && Number.isFinite(sp.durationMs) && sp.durationMs > 0
        ? Math.round(sp.durationMs)
        : null

      if (durationMs === null && startMs !== null) {
        // Infer pending span duration from next timestamped span in the turn, or turn.lastAt.
        let nextAt = null
        for (let j = i + 1; j < rawSpans.length; j += 1) {
          const ns = rawSpans[j]?.startMs
          if (typeof ns === 'number' && Number.isFinite(ns) && ns > startMs) {
            nextAt = ns
            break
          }
        }
        if (nextAt === null && typeof turn.lastAt === 'number' && Number.isFinite(turn.lastAt) && turn.lastAt > startMs) {
          nextAt = turn.lastAt
        }
        if (nextAt !== null) {
          const gap = nextAt - startMs
          if (gap > 0 && gap <= MAX_INFERRED_GAP_MS) {
            durationMs = Math.max(1, Math.round(gap))
          }
        }
      }

      if (durationMs === null || durationMs <= 0) continue
      if (startMs === null) {
        startMs = cursor
      }
      cursor = Math.max(cursor, startMs + durationMs)

      const item = {
        kind: sp.kind,
        label: sp.label,
        startMs,
        durationMs,
      }
      if (typeof sp.tokens === 'number' && sp.tokens > 0) item.tokens = sp.tokens
      if (sp.status && sp.status !== 'ok') item.status = sp.status
      finalizedSpans.push(item)
    }

    if (finalizedSpans.length === 0) continue

    const startedAt = finalizedSpans.reduce((min, s) => Math.min(min, s.startMs), finalizedSpans[0].startMs)
    const endAt = finalizedSpans.reduce((max, s) => Math.max(max, s.startMs + s.durationMs), finalizedSpans[0].startMs + finalizedSpans[0].durationMs)
    const spanTotalMs = Math.max(1, endAt - startedAt)
    const totalMs = Math.max(
      spanTotalMs,
      typeof turn.explicitTotalMs === 'number' && Number.isFinite(turn.explicitTotalMs) ? turn.explicitTotalMs : 0,
    )

    out.push({
      id: turn.id,
      turnIndex: turn.turnIndex,
      label: turn.label,
      startedAt,
      totalMs,
      spans: finalizedSpans,
    })
  }

  return out
}

function cloneRecentTurns(turns) {
  if (!Array.isArray(turns) || turns.length === 0) return []
  return turns.map((turn) => ({
    ...turn,
    spans: Array.isArray(turn.spans) ? turn.spans.map((sp) => ({ ...sp })) : [],
  }))
}

function finalizeMetrics(acc, { swarmPlan = null } = {}) {
  let uncachedInputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let outputTokens = 0

  if (acc.codexTotalUsage !== null) {
    uncachedInputTokens = acc.codexTotalUsage.uncachedInputTokens
    cacheReadTokens = acc.codexTotalUsage.cacheReadTokens
    cacheWriteTokens = acc.codexTotalUsage.cacheWriteTokens
    outputTokens = acc.codexTotalUsage.outputTokens
  } else {
    for (const entry of acc.usageEntries.values()) {
      uncachedInputTokens += entry.uncachedInputTokens
      cacheReadTokens += entry.cacheReadTokens
      cacheWriteTokens += entry.cacheWriteTokens
      outputTokens += entry.outputTokens
    }
  }

  const totalTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens
  let usage = null
  if (acc.hasUsage) {
    const denom = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
    const cacheHitPercent = denom > 0 ? Math.round((cacheReadTokens / denom) * 1000) / 10 : null
    usage = {
      uncachedInputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      totalTokens,
      cacheHitPercent,
    }
  }

  const steps = Math.max(acc.stepKeys.size, acc.codexTokenSteps)
  const turns = Math.max(acc.userTurns, acc.finalTurns, steps > 0 ? 1 : 0)
  const toolCalls = acc.toolCallIds.size + acc.anonToolCalls

  let llmMs = acc.explicitLlmMs + acc.inferredLlmMs
  if (llmMs === 0 && acc.turnDurationMs > 0) {
    llmMs = Math.max(0, acc.turnDurationMs - acc.toolMs)
  }
  const toolMs = acc.toolMs
  const decodeTokPerSec = outputTokens > 0 && llmMs > 0
    ? Math.round((outputTokens / (llmMs / 1000)) * 10) / 10
    : null

  const hasActivity = turns > 0 || steps > 0 || toolCalls > 0 || llmMs > 0 || toolMs > 0
  const activity = hasActivity
    ? { turns, steps, toolCalls, llmMs, toolMs, decodeTokPerSec }
    : null

  let context = null
  if (acc.latestPromptTokens !== null && acc.latestPromptTokens > 0) {
    let windowTokens = null
    let estimated = true
    if (acc.explicitContextWindow !== null) {
      windowTokens = acc.explicitContextWindow
      estimated = false
    } else {
      const fromModel = estimateContextWindow(acc.model)
      if (fromModel !== null) {
        windowTokens = fromModel
        estimated = true
      } else if (acc.kind !== null && Object.hasOwn(DEFAULT_KIND_WINDOWS, acc.kind)) {
        windowTokens = DEFAULT_KIND_WINDOWS[acc.kind]
        estimated = true
      }
    }
    if (windowTokens !== null && windowTokens > 0) {
      const percent = Math.min(100, Math.round((acc.latestPromptTokens / windowTokens) * 1000) / 10)
      context = {
        usedTokens: acc.latestPromptTokens,
        windowTokens,
        percent,
        estimated,
      }
    }
  }

  const available = Boolean(activity !== null || usage !== null || context !== null)
  const { p50Ms: latencyP50Ms, p90Ms: latencyP90Ms, p99Ms: latencyP99Ms } = computePercentiles(acc.stepLatenciesMs)
  const rawRuntime = finalizeRuntimeAccumulator(acc.runtime, { fallbackModelId: acc.model })
  const hasRuntime = Boolean(
    rawRuntime.mode !== null
    || rawRuntime.profile !== null
    || rawRuntime.model !== null
    || rawRuntime.modelId !== null
    || rawRuntime.effort !== null,
  )
  const runtime = hasRuntime ? rawRuntime : null
  const swarm = buildSwarmSummary(acc, swarmPlan)
  const recentTurns = finalizeRecentTurns(acc)
  return {
    available,
    model: acc.model,
    runtime,
    swarm,
    activity,
    usage,
    context,
    toolMix: { ...acc.toolMix },
    toolErrors: acc.toolErrors,
    completedTurns: acc.finalTurns,
    recentTurns,
    stepLatenciesMs: [...acc.stepLatenciesMs],
    latencyP50Ms,
    latencyP90Ms,
    latencyP99Ms,
  }
}

/**
 * Pure helper: compute activity, token/cache usage, and context footprint from parsed JSONL records.
 *
 * @param {object[]} records
 * @param {{ kind?: string, model?: string, windowTokens?: number }} [opts]
 */
export function computeMetricsFromRecords(records, opts = {}) {
  const acc = createAccumulator(opts)
  if (Array.isArray(records)) {
    for (const record of records) ingestRecord(acc, record)
  }
  return finalizeMetrics(acc)
}

function ingestBufferLines(acc, text, carry) {
  const combined = carry + text
  const parts = combined.split(/\r?\n/)
  const nextCarry = parts.pop() ?? ''
  for (let line of parts) {
    if (acc.recordIndex === 0 && line.charCodeAt(0) === 0xfeff) line = line.slice(1)
    if (line.trim() === '') continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    ingestRecord(acc, record)
  }
  return nextCarry
}

export class PaneMetricsEngine {
  #fs
  #home
  #locate
  #state
  #maxBytes
  #now
  // paneId -> { paneId, label, agentKind, path, dev, ino, mtimeMs, size, byteOffset, carry, acc, metrics, updatedAt }
  #cache = new Map()

  /**
   * @param {object} [opts]
   * @param {object} [opts.fs] node:fs surface
   * @param {string} [opts.home] user home directory for transcript confinement
   * @param {Function} [opts.locateTranscript] injectable transcript locator
   * @param {{ snapshot?: { panes?: object[] } }} [opts.state] optional raw HerdrState to recover agentSession.value
   * @param {number} [opts.maxBytes] max bytes read per transcript
   * @param {() => number} [opts.now]
   */
  constructor({
    fs = nodeFs,
    home = os.homedir(),
    locateTranscript = defaultLocate,
    state = null,
    maxBytes = MAX_READ_BYTES,
    now = Date.now,
  } = {}) {
    this.#fs = fs
    this.#home = home
    this.#locate = typeof locateTranscript === 'function' ? locateTranscript : defaultLocate
    this.#state = isObject(state) ? state : null
    this.#maxBytes = Number.isInteger(maxBytes) && maxBytes >= 1024 ? maxBytes : MAX_READ_BYTES
    this.#now = typeof now === 'function' ? now : Date.now
  }

  /**
   * Read (or return incrementally cached) metrics for a pane.
   * Never throws on missing/unreadable transcripts: returns `{ ok: true, paneId, available: false, activity: null, usage: null, context: null }`.
   */
  async getPaneMetrics(pane) {
    const paneId = typeof pane === 'string' ? pane : str(pane?.id ?? pane?.paneId)
    if (!paneId) return unavailableResult('')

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

    const kind = normalizeAgentKind(rawKind)
    if (kind === null) return unavailableResult(paneId)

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
      ?? null

    const label = str(pane?.agent?.name)
      ?? str(pane?.title)
      ?? str(rawPane?.agentName)
      ?? str(rawPane?.title)
      ?? paneId

    let located
    try {
      located = this.#locate({ kind, session, cwd, home: this.#home, fs: this.#fs })
    } catch {
      return unavailableResult(paneId)
    }

    if (!isObject(located) || typeof located.path !== 'string' || located.path === '') {
      return unavailableResult(paneId)
    }

    const filePath = located.path
    let stat
    try {
      stat = this.#fs.statSync(filePath)
    } catch {
      return unavailableResult(paneId)
    }
    if (!stat.isFile()) return unavailableResult(paneId)

    const cached = this.#cache.get(paneId)
    if (
      cached
      && cached.path === filePath
      && cached.mtimeMs === stat.mtimeMs
      && cached.size === stat.size
    ) {
      cached.label = label
      if (kind === 'agy') {
        const planSig = this.#statSwarmPlan(filePath)
        if (planSig.key !== cached.planKey) {
          const swarmPlan = planSig.path !== null ? readConfinedSwarmPlan(filePath, { home: this.#home, fs: this.#fs }) : null
          cached.planKey = planSig.key
          cached.metrics = {
            ...cached.metrics,
            swarm: buildSwarmSummary(cached.acc, swarmPlan),
          }
        }
      }
      return {
        ok: true,
        paneId,
        ...cached.metrics,
      }
    }

    let fd
    try {
      fd = this.#fs.openSync(filePath, readOnlyFlags(this.#fs))
      const fdStat = this.#fs.fstatSync(fd)
      if (!fdStat.isFile()) return unavailableResult(paneId)
      if (
        (located.dev !== undefined && fdStat.dev !== located.dev)
        || (located.ino !== undefined && fdStat.ino !== located.ino)
      ) {
        return unavailableResult(paneId)
      }

      const canAppend = Boolean(
        cached
        && cached.path === filePath
        && cached.dev === fdStat.dev
        && cached.ino === fdStat.ino
        && fdStat.size >= cached.byteOffset
        && fdStat.size <= this.#maxBytes,
      )

      const acc = canAppend ? cached.acc : createAccumulator({ kind })
      let offset = canAppend ? cached.byteOffset : Math.max(0, fdStat.size - this.#maxBytes)
      let carry = canAppend ? cached.carry : ''

      // If starting mid-file due to maxBytes cap, skip the first partial line.
      let skipFirstPartial = !canAppend && offset > 0

      const targetEnd = fdStat.size
      const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, Math.max(1, targetEnd - offset)))

      while (offset < targetEnd) {
        const want = Math.min(buf.length, targetEnd - offset)
        const got = this.#fs.readSync(fd, buf, 0, want, offset)
        if (got <= 0) break
        offset += got
        let chunkText = buf.toString('utf8', 0, got)
        if (skipFirstPartial) {
          const nl = chunkText.indexOf('\n')
          if (nl === -1) continue
          chunkText = chunkText.slice(nl + 1)
          skipFirstPartial = false
        }
        carry = ingestBufferLines(acc, chunkText, carry)
      }

      let planKey = ''
      let swarmPlan = null
      if (kind === 'agy') {
        const planSig = this.#statSwarmPlan(filePath)
        planKey = planSig.key
        if (planSig.path !== null) {
          swarmPlan = readConfinedSwarmPlan(filePath, { home: this.#home, fs: this.#fs })
        }
      }

      // Compute final metrics (including any valid trailing JSON line without newline, without mutating carry).
      let metrics
      if (carry.trim() !== '') {
        // Check if trailing line is valid JSON without permanently double-ingesting it on next append.
        const savedSize = acc.usageEntries.size
        const trailingObj = tryParseJsonObject(carry)
        if (trailingObj !== null) {
          // Consume it cleanly and advance carry to empty only if complete JSON; keep byteOffset before carry if incomplete.
          ingestRecord(acc, trailingObj)
          carry = ''
        }
        void savedSize
        metrics = finalizeMetrics(acc, { swarmPlan })
      } else {
        metrics = finalizeMetrics(acc, { swarmPlan })
      }

      const entry = {
        paneId,
        label,
        agentKind: kind,
        path: filePath,
        dev: fdStat.dev,
        ino: fdStat.ino,
        mtimeMs: fdStat.mtimeMs,
        size: fdStat.size,
        planKey,
        byteOffset: offset,
        carry,
        acc,
        metrics,
        updatedAt: this.#clock(),
      }
      this.#setCache(paneId, entry)

      return {
        ok: true,
        paneId,
        ...metrics,
      }
    } catch {
      return unavailableResult(paneId)
    } finally {
      if (fd !== undefined) {
        try { this.#fs.closeSync(fd) } catch { /* ignore */ }
      }
    }
  }

  /**
   * Synchronous, non-blocking snapshot of cached pane metrics for `FleetTelemetry.snapshot()`.
   */
  getCachedSummary() {
    const out = []
    for (const entry of this.#cache.values()) {
      if (!entry.metrics?.available) continue
      const u = entry.metrics.usage
      out.push({
        paneId: entry.paneId,
        label: entry.label,
        agentKind: entry.agentKind,
        model: entry.metrics.model ?? null,
        runtime: entry.metrics.runtime ? { ...entry.metrics.runtime } : null,
        swarm: entry.metrics.swarm ? { ...entry.metrics.swarm } : null,
        uncachedInputTokens: u?.uncachedInputTokens ?? 0,
        cacheReadTokens: u?.cacheReadTokens ?? 0,
        cacheWriteTokens: u?.cacheWriteTokens ?? 0,
        outputTokens: u?.outputTokens ?? 0,
        totalTokens: u?.totalTokens ?? 0,
        cacheHitPercent: u?.cacheHitPercent ?? null,
        usage: u ? { ...u } : null,
        context: entry.metrics.context ? { ...entry.metrics.context } : null,
        activity: entry.metrics.activity ? { ...entry.metrics.activity } : null,
        toolMix: entry.metrics.toolMix ? { ...entry.metrics.toolMix } : emptyToolMix(),
        toolErrors: Number.isFinite(entry.metrics.toolErrors) ? entry.metrics.toolErrors : 0,
        completedTurns: Number.isFinite(entry.metrics.completedTurns) ? entry.metrics.completedTurns : 0,
        recentTurns: cloneRecentTurns(entry.metrics.recentTurns),
        stepLatenciesMs: Array.isArray(entry.metrics.stepLatenciesMs) ? [...entry.metrics.stepLatenciesMs] : [],
        latencyP50Ms: entry.metrics.latencyP50Ms ?? null,
        latencyP90Ms: entry.metrics.latencyP90Ms ?? null,
        latencyP99Ms: entry.metrics.latencyP99Ms ?? null,
        updatedAt: entry.updatedAt,
      })
    }
    return out
  }

  /** Clear cached entries (optionally for a single paneId). */
  clear(paneId) {
    if (paneId !== undefined) this.#cache.delete(paneId)
    else this.#cache.clear()
  }

  #statSwarmPlan(transcriptPath) {
    const planPath = resolveConfinedSwarmPlanPath(transcriptPath, { home: this.#home, fs: this.#fs })
    if (planPath === null) return { path: null, key: '' }
    try {
      const st = this.#fs.statSync(planPath)
      if (!st.isFile()) return { path: null, key: '' }
      return { path: planPath, key: `${planPath}\0${st.mtimeMs}\0${st.size}` }
    } catch {
      return { path: null, key: '' }
    }
  }

  #findRawPane(paneId) {
    const panes = this.#state?.snapshot?.panes
    if (!Array.isArray(panes)) return null
    return panes.find((candidate) => candidate?.id === paneId) ?? null
  }

  #setCache(paneId, entry) {
    if (this.#cache.has(paneId)) this.#cache.delete(paneId)
    this.#cache.set(paneId, entry)
    while (this.#cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.#cache.keys().next().value
      this.#cache.delete(oldest)
    }
  }

  #clock() {
    const value = Number(this.#now())
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
  }
}

function tryParseJsonObject(text) {
  try {
    const parsed = JSON.parse(text.trim())
    return isObject(parsed) ? parsed : null
  } catch {
    return null
  }
}
