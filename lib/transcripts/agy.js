/**
 * Antigravity CLI (`agy`) sessions: `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`.
 *
 * Defensively parses both native Antigravity CLI step records (`source`/`type` uppercase, `created_at`, `thinking`,
 * `tool_calls`, `response`/`content`, `CHECKPOINT`, `GENERIC`) and message-oriented JSONL records (`user`,
 * `assistant`/`model`, `thinking`/`thought`, `tool_call`/`tool_result`, `turn_end`/`final`) into contract-valid Frames.
 *
 * V7 overhaul:
 * - Unwraps `<USER_REQUEST>` (including multiple blocks), strips `<ADDITIONAL_METADATA>`/`<SKILL>`/`<PLAN>`/
 *   `<USER_SETTINGS_CHANGE>`/`<CONTEXT_SUMMARY>` boilerplate, and emits structured compaction frames for
 *   `<CONTEXT_SUMMARY>` and `CHECKPOINT` records.
 * - Tracks pending `agy` tool calls per `FrameBuilder` instance via WeakMap (stateless & reentrant) so native
 *   `GENERIC` tool results that omit `call_id` pair sequentially with accurate durations and exit-code outcomes.
 * - Formats `swarm`, `post_message`, `read_board`, `swarm_wait`, `invoke_subagent`, `update_steps`, and double-JSON
 *   encoded native `agy` tool arguments into crisp human-readable call objects.
 */
import { blocksOf, clip, count, describeInput, isObject, joinText, str, timeOf } from './frames.js'

/** Record types recognized as non-conversational bookkeeping (CHECKPOINT is parsed, not skipped). */
const BOOKKEEPING = new Set([
  'metadata', 'status', 'usage', 'token_usage', 'progress', 'heartbeat',
  'EPHEMERAL_MESSAGE', 'METADATA', 'STATUS', 'USAGE',
])

const SYSTEM_TAG = /^\s*(?:The following is a <SYSTEM_MESSAGE>|<SYSTEM_MESSAGE\b)/i
const SYSTEM_PREAMBLE_RE = /The following is a <SYSTEM_MESSAGE> not actually sent by the user\.[^\n]*\n*/gi
const NON_FINAL_REASONS = new Set(['toolUse', 'tool_use', 'tool_calls', 'TOOL_CALLS', 'FUNCTION_CALL'])

const USER_REQUEST_GLOBAL_RE = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/gi
const CONTEXT_SUMMARY_GLOBAL_RE = /<CONTEXT_SUMMARY>([\s\S]*?)<\/CONTEXT_SUMMARY>/gi
const BOILERPLATE_BLOCKS_RE = /<(?:ADDITIONAL_METADATA|SKILL|PLAN|CONTEXT_SUMMARY|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE)\b[^>]*>[\s\S]*?<\/(?:ADDITIONAL_METADATA|SKILL|PLAN|CONTEXT_SUMMARY|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE)>/gi
const UNCLOSED_BOILERPLATE_RE = /<(?:ADDITIONAL_METADATA|SKILL|PLAN|CONTEXT_SUMMARY|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE)\b[^>]*>[\s\S]*$/i
const COMPACTION_PREAMBLE_RE = /^\s*#\s*Resuming from a compaction\s*\n+You are continuing work on the task described above[\s\S]*?summary below:\s*\n*/i

const CREATED_AT_LINE_RE = /^Created At:\s*(\d{4}-\d{2}-\d{2}T[^\r\n]+)$/m
const COMPLETED_AT_LINE_RE = /^Completed At:\s*(\d{4}-\d{2}-\d{2}T[^\r\n]+)$/m
const EXIT_CODE_RE = /(?:Command exited with code|Exit code:|exited with status|exit status)\s+(-?\d+)/i
const GENERIC_HEADER_STRIP_RE = /^(?:(?:Created At|Completed At):[^\r\n]*\r?\n)+/gm
const GENERIC_OK_PREFIX_RE = /^(?:Showing lines \d|Partial read \(|The search for )/i
const GENERIC_ERROR_PREFIX_RE = /^(?:Error:|ToolError:|Tool error:|Command failed\b|Permission denied\b|Execution failed\b|Failed to (?:read|write|edit|run|execute|open|find|parse|connect)\b|ENOENT:|EACCES:|EPERM:)/i

const AGY_INPUT_KEYS = [
  'CommandLine', 'command', 'cmd',
  'Path', 'TargetFile', 'file_path', 'path',
  'DirectoryPath', 'SearchPath',
  'Query', 'query', 'Url', 'url',
  'toolSummary', 'description', 'prompt', 'task', 'notebook_path',
]

const OBJECT_CAP = 120

/** Per-FrameBuilder queue of pending tool callIds for sequential pairing with ID-less `GENERIC` steps. */
const pendingCallsByBuilder = new WeakMap()

function pendingQueue(builder) {
  let queue = pendingCallsByBuilder.get(builder)
  if (!queue) {
    queue = []
    pendingCallsByBuilder.set(builder, queue)
  }
  return queue
}

function enqueueCall(builder, callId) {
  if (typeof callId !== 'string' || callId === '') return
  pendingQueue(builder).push(callId)
}

function dequeueCallById(builder, callId) {
  const queue = pendingCallsByBuilder.get(builder)
  if (!queue || queue.length === 0) return
  const idx = queue.indexOf(callId)
  if (idx !== -1) queue.splice(idx, 1)
}

function clearPendingCalls(builder) {
  const queue = pendingCallsByBuilder.get(builder)
  if (queue) queue.length = 0
}

/** @returns {boolean} false when the record is not understood (the caller counts it as unknown) */
export function handle(record, builder) {
  noteSessionFrom(record, builder)

  const type = typeof record.type === 'string' ? record.type : ''
  const source = typeof record.source === 'string' ? record.source.toUpperCase() : ''
  const role = typeof record.role === 'string' ? record.role.toLowerCase() : ''
  const at = timeOf(record.created_at, record.timestamp, record.at, isObject(record.message) ? record.message.timestamp : null)

  // Session header records
  if (type === 'session' || type === 'session_meta' || type === 'SESSION' || type === 'SESSION_META') {
    clearPendingCalls(builder)
    const payload = isObject(record.payload) ? record.payload : record
    const sid = str(payload.sessionId ?? payload.session_id ?? payload.id ?? payload.conversation_id ?? record.sessionId ?? record.session_id ?? record.id)
    const cwd = str(payload.cwd ?? payload.workspace ?? payload.workspace_path ?? record.cwd ?? record.workspace)
    if (builder.offset === 0) builder.session(sid, cwd)
    else builder.noteSession(sid)
    return true
  }

  // Native Antigravity CLI step types
  if (type === 'SYSTEM_MESSAGE' || (source === 'SYSTEM' && type === '')) {
    const text = extractText(record.content ?? record.text)
    if (text !== '' && !SYSTEM_TAG.test(text)) {
      clearPendingCalls(builder)
      builder.system(text)
    }
    return true
  }

  if (type === 'ERROR_MESSAGE') {
    const text = str(record.error) ?? extractText(record.content ?? record.text)
    if (text !== null && text.trim() !== '') {
      clearPendingCalls(builder)
      builder.system(text.trim())
    }
    return true
  }

  if (type === 'CHECKPOINT' || type === 'checkpoint') {
    clearPendingCalls(builder)
    emitCheckpointCompaction(record, builder)
    return true
  }

  if (type === 'USER_INPUT' || (source === 'USER' && type === '')) {
    emitUserContent(record.content ?? record.text ?? record.message?.content, at, builder)
    return true
  }

  if (type === 'PLANNER_RESPONSE') {
    emitModelStep(record, at, builder)
    return true
  }

  if (type === 'GENERIC') {
    emitGenericResult(record, at, builder)
    return true
  }

  // Generic / message-oriented record types
  switch (type) {
    case 'user':
      emitUserContent(isObject(record.message) ? record.message.content : (record.content ?? record.parts ?? record.text), at, builder)
      return true

    case 'assistant':
    case 'model':
      emitAssistantRecord(record, at, builder)
      return true

    case 'message':
      return handleMessage(record, at, builder)

    case 'thinking':
    case 'thought':
    case 'reasoning': {
      const thought = extractThinking(record)
      if (thought.trim() !== '') {
        clearPendingCalls(builder)
        builder.reasoning(thought)
      }
      return true
    }

    case 'tool_call':
    case 'toolCall':
    case 'tool_use':
    case 'function_call':
    case 'TOOL_CALL':
      emitSingleCall(record, at, builder)
      return true

    case 'tool_result':
    case 'toolResult':
    case 'function_result':
    case 'function_response':
    case 'TOOL_RESULT': {
      const callId = str(record.call_id ?? record.tool_call_id ?? record.tool_use_id ?? record.callId ?? record.id)
      const outcome = outcomeOfGeneric(record)
      const ms = extractResultMs(record)
      if (callId !== null) {
        builder.result({ callId, outcome, ms, at })
        dequeueCallById(builder, callId)
      } else {
        pairNextPendingResult(builder, { outcome, ms, at })
      }
      return true
    }

    case 'turn_end':
    case 'turn_complete':
    case 'task_complete':
    case 'final':
    case 'done':
    case 'TURN_END':
    case 'TURN_COMPLETE':
      clearPendingCalls(builder)
      builder.final({
        text: typeof record.text === 'string' ? record.text : typeof record.response === 'string' ? record.response : '',
        reason: str(record.reason ?? record.stop_reason ?? record.stopReason ?? record.finish_reason ?? record.finishReason) ?? type.toLowerCase(),
        ms: record.duration_ms ?? record.durationMs ?? record.ms ?? null,
      })
      return true

    case 'system':
      if (record.subtype === 'turn_duration') {
        clearPendingCalls(builder)
        builder.final({ text: '', reason: 'turn_duration', ms: record.durationMs ?? record.duration_ms ?? null })
      } else if (record.subtype === 'compact_boundary') {
        clearPendingCalls(builder)
        emitCheckpointCompaction(record, builder)
      } else {
        const text = extractText(record.content ?? record.text)
        if (text !== '' && !SYSTEM_TAG.test(text)) {
          clearPendingCalls(builder)
          builder.system(text)
        }
      }
      return true

    case 'compaction':
    case 'compacted':
      clearPendingCalls(builder)
      emitCheckpointCompaction(record, builder)
      return true

    default:
      if (BOOKKEEPING.has(type)) return true
      // Role-only records without a `type` field
      if (type === '' && role !== '') {
        if (role === 'user') {
          emitUserContent(record.content ?? record.parts ?? record.text, at, builder)
          return true
        }
        if (role === 'assistant' || role === 'model') {
          emitAssistantRecord(record, at, builder)
          return true
        }
        if (role === 'tool' || role === 'toolresult' || role === 'tool_result') {
          const callId = str(record.call_id ?? record.tool_call_id ?? record.tool_use_id ?? record.callId)
          const outcome = outcomeOfGeneric(record)
          const ms = extractResultMs(record)
          if (callId !== null) {
            builder.result({ callId, outcome, ms, at })
            dequeueCallById(builder, callId)
          } else {
            pairNextPendingResult(builder, { outcome, ms, at })
          }
          return true
        }
        if (role === 'system') {
          const text = extractText(record.content ?? record.text)
          if (text !== '' && !SYSTEM_TAG.test(text)) {
            clearPendingCalls(builder)
            builder.system(text)
          }
          return true
        }
      }
      return false
  }
}

function noteSessionFrom(record, builder) {
  const sid = str(record.sessionId ?? record.session_id ?? record.conversation_id ?? record.conversationId)
  if (sid !== null) builder.noteSession(sid)
}

function handleMessage(record, at, builder) {
  const m = isObject(record.message) ? record.message : record
  const role = typeof m.role === 'string' ? m.role.toLowerCase() : ''
  switch (role) {
    case 'user':
      emitUserContent(m.content ?? m.parts ?? m.text, at, builder)
      return true
    case 'assistant':
    case 'model':
      emitAssistantRecord({ ...record, ...m }, at, builder)
      return true
    case 'tool':
    case 'toolresult':
    case 'tool_result': {
      const callId = str(m.call_id ?? m.tool_call_id ?? m.tool_use_id ?? m.toolCallId ?? m.callId)
      const outcome = outcomeOfGeneric(m)
      const ms = extractResultMs(m)
      if (callId !== null) {
        builder.result({ callId, outcome, ms, at })
        dequeueCallById(builder, callId)
      } else {
        pairNextPendingResult(builder, { outcome, ms, at })
      }
      return true
    }
    case 'system':
      return true
    default:
      return false
  }
}

/* ---------------------------------------------------------------------------- compaction formatting */

function cleanCompactionSummary(raw) {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(COMPACTION_PREAMBLE_RE, '')
    .trim()
}

function formatCompactionSystemText({ inTokens = null, cacheTokens = null, outTokens = null, beforeTokens = null, summary = '' } = {}) {
  const parts = ['compaction', 'title=上下文已压缩']
  if (inTokens !== null) parts.push(`in=${inTokens}`)
  if (cacheTokens !== null) parts.push(`cache=${cacheTokens}`)
  if (outTokens !== null) parts.push(`out=${outTokens}`)
  if (beforeTokens !== null) parts.push(`before=${beforeTokens}`)
  const header = `[[${parts.join('|')}]]`
  const clean = cleanCompactionSummary(summary)
  return clean !== '' ? `${header}\n${clean}` : header
}

function emitCheckpointCompaction(record, builder) {
  const usage = isObject(record.usage) ? record.usage : isObject(record.metadata) ? record.metadata : null
  const inTokens = count(record.input_tokens ?? record.inputTokens ?? usage?.input_tokens ?? usage?.inputTokens)
  const cacheTokens = count(record.cache_read_tokens ?? record.cacheReadTokens ?? usage?.cache_read_tokens ?? usage?.cacheReadTokens)
  const outTokens = count(record.output_tokens ?? record.outputTokens ?? usage?.output_tokens ?? usage?.outputTokens)
  const beforeTokens = count(record.tokensBefore ?? record.tokens_before ?? record.preTokens ?? record.pre_tokens)
  const rawSummary = extractText(record.content ?? record.summary ?? record.text)
  builder.system(formatCompactionSystemText({ inTokens, cacheTokens, outTokens, beforeTokens, summary: rawSummary }))
}

/* ---------------------------------------------------------------------------- user input cleaning */

/**
 * Unwrap `<USER_REQUEST>` blocks, extract any `<CONTEXT_SUMMARY>` compaction summaries,
 * and strip `<ADDITIONAL_METADATA>`, `<SKILL>`, `<PLAN>`, `<USER_SETTINGS_CHANGE>`, and `<SYSTEM_MESSAGE>` boilerplate.
 */
export function cleanAgyUserInput(raw) {
  if (typeof raw !== 'string') return { text: '', summaries: [] }
  if (SYSTEM_TAG.test(raw) && !/<USER_REQUEST>/i.test(raw) && !/<CONTEXT_SUMMARY>/i.test(raw)) {
    return { text: '', summaries: [] }
  }

  const summaries = []
  for (const match of raw.matchAll(CONTEXT_SUMMARY_GLOBAL_RE)) {
    const body = cleanCompactionSummary(match[1])
    if (body !== '') summaries.push(body)
  }

  const requestBlocks = []
  for (const match of raw.matchAll(USER_REQUEST_GLOBAL_RE)) {
    const inner = match[1]
      .replace(BOILERPLATE_BLOCKS_RE, '')
      .replace(UNCLOSED_BOILERPLATE_RE, '')
      .trim()
    if (inner !== '') requestBlocks.push(inner)
  }

  let cleanText
  if (requestBlocks.length > 0) {
    cleanText = requestBlocks.join('\n\n')
  } else {
    cleanText = raw
      .replace(SYSTEM_PREAMBLE_RE, '')
      .replace(BOILERPLATE_BLOCKS_RE, '')
      .replace(UNCLOSED_BOILERPLATE_RE, '')
      .replace(/<\/?USER_REQUEST>/gi, '')
      .trim()
  }

  return { text: cleanText, summaries }
}

function emitCleanUserText(rawText, at, builder) {
  const { text, summaries } = cleanAgyUserInput(rawText)
  for (const summary of summaries) {
    clearPendingCalls(builder)
    builder.system(formatCompactionSystemText({ summary }))
  }
  if (text !== '' && !SYSTEM_TAG.test(text)) {
    clearPendingCalls(builder)
    builder.text('user', text, at)
  }
}

function emitUserContent(content, at, builder) {
  if (typeof content === 'string') {
    emitCleanUserText(content, at, builder)
    return
  }
  if (!Array.isArray(content)) return
  for (const block of blocksOf(content)) {
    const btype = typeof block.type === 'string' ? block.type : ''
    if (btype === 'tool_result' || btype === 'toolResult' || btype === 'functionResponse' || isObject(block.functionResponse)) {
      const fr = isObject(block.functionResponse) ? block.functionResponse : block
      const callId = str(fr.tool_use_id ?? fr.toolCallId ?? fr.call_id ?? fr.callId ?? fr.id ?? fr.name)
      const outcome = outcomeOfGeneric(fr)
      const ms = extractResultMs(fr)
      if (callId !== null) {
        builder.result({ callId, outcome, ms, at })
        dequeueCallById(builder, callId)
      }
    } else if (typeof block.text === 'string' && (btype === '' || btype === 'text' || btype === 'input_text')) {
      emitCleanUserText(block.text, at, builder)
    }
  }
}

/* ---------------------------------------------------------------------------- tool input & result pairing */

function unwrapAgyValue(value) {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (trimmed === '') return ''
  const first = trimmed[0]
  const last = trimmed[trimmed.length - 1]
  if (
    (first === '"' && last === '"')
    || (first === '[' && last === ']')
    || (first === '{' && last === '}')
    || trimmed === 'true'
    || trimmed === 'false'
    || trimmed === 'null'
    || /^-?\d+(?:\.\d+)?$/.test(trimmed)
  ) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return value
    }
  }
  return value
}

function normalizeAgyArgs(args) {
  let obj = args
  if (typeof obj === 'string') {
    const parsed = unwrapAgyValue(obj)
    if (isObject(parsed)) obj = parsed
    else return parsed
  }
  if (!isObject(obj)) return obj
  const out = {}
  for (const [k, v] of Object.entries(obj)) {
    out[k] = unwrapAgyValue(v)
  }
  return out
}

function oneLineClip(value, cap = OBJECT_CAP) {
  if (typeof value !== 'string') return ''
  return clip(value.slice(0, cap * 4).replace(/\s+/g, ' ').trim(), cap)
}

/**
 * Format `agy` tool arguments cleanly, with dedicated readable labels for Swarm, Subagent, and Steps tools.
 */
export function describeAgyCallObject(verb, rawArgs) {
  const args = normalizeAgyArgs(rawArgs)
  const lowerVerb = typeof verb === 'string' ? verb.trim().toLowerCase() : ''

  if (lowerVerb === 'swarm' && isObject(args)) {
    const action = str(args.action)?.toLowerCase() ?? ''
    if (action === 'add') {
      const name = str(args.name) ?? 'worker'
      const ws = str(args.workspace)
      const wsTag = ws && ws !== 'inherit' ? ` (${ws})` : ''
      const shards = Array.isArray(args.tasks) && args.tasks.length > 0
        ? ` ×${args.tasks.length}`
        : Number.isInteger(args.n) && args.n > 1
          ? ` ×${args.n}`
          : ''
      return oneLineClip(`add ${name}${shards}${wsTag}`)
    }
    if (action === 'title') {
      const title = str(args.title)
      return title ? oneLineClip(`title: ${title}`) : 'title'
    }
    if (action === 'kill') {
      return oneLineClip(`kill ${str(args.name) ?? 'worker'}`)
    }
    if (action === 'model') {
      const target = str(args.name) ?? 'self'
      const model = str(args.model) ?? 'default'
      return oneLineClip(`model ${target} → ${model}`)
    }
    if (action === 'status') return 'status'
    if (action === 'models') return args.all === true ? 'models (all)' : 'models'
    if (action !== '') return oneLineClip(action)
  }

  if (lowerVerb === 'post_message' && isObject(args)) {
    const text = str(args.text) ?? str(args.message)
    return text ? oneLineClip(`post: ${text}`) : 'post'
  }

  if (lowerVerb === 'read_board' && isObject(args)) {
    if (args.status === true) return 'board status'
    if (Array.isArray(args.seqs) && args.seqs.length > 0) {
      const list = args.seqs.slice(0, 6).map((s) => `#${s}`).join(', ')
      return oneLineClip(`seqs ${list}`)
    }
    if (args.since !== undefined && args.since !== null && args.since !== '') {
      return `since #${args.since}`
    }
    return 'latest'
  }

  if (lowerVerb === 'swarm_wait' && isObject(args)) {
    const since = args.since !== undefined && args.since !== null && args.since !== '' ? `since #${args.since}` : 'latest'
    return args.mentions_only === false ? `wait any (${since})` : `wait mentions (${since})`
  }

  if (lowerVerb === 'invoke_subagent' && isObject(args)) {
    const agent = str(args.name) ?? str(args.agent) ?? str(args.subagent_type) ?? str(args.subagent) ?? 'subagent'
    const goal = str(args.prompt) ?? str(args.task) ?? str(args.brief) ?? str(args.description) ?? ''
    return goal !== '' ? oneLineClip(`${agent}: ${goal}`) : oneLineClip(agent)
  }

  if (lowerVerb === 'update_steps' && isObject(args)) {
    if (Array.isArray(args.steps)) {
      const n = args.steps.length
      return n === 1 ? '1 step updated' : `${n} steps updated`
    }
    return 'steps updated'
  }

  if (isObject(args)) {
    for (const key of AGY_INPUT_KEYS) {
      const val = args[key]
      if (typeof val === 'string' && val.trim() !== '') return oneLineClip(val)
      if (Array.isArray(val) && val.length > 0 && val.every((part) => typeof part === 'string')) {
        return oneLineClip(val.join(' '))
      }
    }
  }

  return describeInput(args)
}

function extractContentDurationMs(content) {
  if (typeof content !== 'string' || !content.includes('Completed At:')) return null
  const head = content.slice(0, 400)
  const created = CREATED_AT_LINE_RE.exec(head)
  const completed = COMPLETED_AT_LINE_RE.exec(head)
  if (!created || !completed) return null
  const t0 = Date.parse(created[1].trim())
  const t1 = Date.parse(completed[1].trim())
  if (Number.isFinite(t0) && Number.isFinite(t1) && t1 >= t0) {
    return Math.round(t1 - t0)
  }
  return null
}

function extractResultMs(record) {
  const explicit = count(record.duration_ms ?? record.durationMs ?? record.ms)
  if (explicit !== null) return explicit
  if (typeof record.content === 'string') {
    return extractContentDurationMs(record.content)
  }
  return null
}

function pairNextPendingResult(builder, { outcome, ms, at }) {
  const queue = pendingCallsByBuilder.get(builder)
  if (!queue || queue.length === 0) return false
  while (queue.length > 0) {
    const nextCallId = queue.shift()
    if (builder.result({ callId: nextCallId, outcome, ms, at })) {
      return true
    }
  }
  return false
}

function emitGenericResult(record, at, builder) {
  const callId = str(record.call_id ?? record.tool_call_id ?? record.tool_use_id ?? record.callId)
  const outcome = outcomeOfGeneric(record)
  const ms = extractResultMs(record)
  if (callId !== null) {
    builder.result({ callId, outcome, ms, at })
    dequeueCallById(builder, callId)
  } else {
    pairNextPendingResult(builder, { outcome, ms, at })
  }
}

/* ---------------------------------------------------------------------------- model / assistant emission */

function emitModelStep(record, at, builder) {
  const output = count(record.output_tokens ?? record.usage?.output_tokens ?? record.usage?.output)
  const key = str(record.id ?? record.message_id) ?? (record.step_index !== undefined ? `step:${record.step_index}` : String(builder.offset))
  const usage = output === null ? null : { key, output }

  const thought = extractThinking(record)
  if (thought.trim() !== '') {
    clearPendingCalls(builder)
    builder.reasoning(thought)
  }

  const responseText = record.response ?? record.content ?? record.text
  if (typeof responseText === 'string') {
    if (responseText.trim() !== '') {
      clearPendingCalls(builder)
      builder.text('assistant', responseText, at)
    }
  } else if (Array.isArray(responseText)) {
    emitAssistantBlocks(responseText, at, usage, builder)
  }
  if (Array.isArray(record.parts)) {
    emitAssistantBlocks(record.parts, at, usage, builder)
  }

  if (Array.isArray(record.tool_calls)) {
    for (let i = 0; i < record.tool_calls.length; i += 1) {
      const tc = record.tool_calls[i]
      if (!isObject(tc)) continue
      const callId = str(tc.id ?? tc.call_id ?? tc.tool_call_id) ?? `agy@${builder.offset}.${i}`
      const verb = str(tc.name ?? tc.tool ?? tc.function?.name) ?? 'tool'
      const args = tc.args ?? tc.arguments ?? tc.input ?? tc.function?.arguments
      builder.call({ callId, verb, object: describeAgyCallObject(verb, args), at, usage })
      if (tc.outcome !== undefined || tc.is_error !== undefined || tc.isError !== undefined || tc.result !== undefined) {
        builder.result({ callId, outcome: outcomeOfGeneric(tc), ms: extractResultMs(tc), at })
      } else {
        enqueueCall(builder, callId)
      }
    }
  }

  emitFinalIfPresent(record, builder)
}

function emitAssistantRecord(record, at, builder) {
  const m = isObject(record.message) ? record.message : record
  const usageObj = isObject(m.usage) ? m.usage : isObject(record.usage) ? record.usage : null
  const output = count(m.output_tokens ?? record.output_tokens ?? usageObj?.output_tokens ?? usageObj?.output ?? usageObj?.candidatesTokenCount)
  const key = str(m.id ?? record.id ?? record.uuid) ?? String(builder.offset)
  const usage = output === null ? null : { key, output }

  const thought = extractThinking(m) || extractThinking(record)
  if (thought.trim() !== '') {
    clearPendingCalls(builder)
    builder.reasoning(thought)
  }

  const content = m.content ?? m.parts ?? m.response ?? m.text
  if (typeof content === 'string') {
    if (content.trim() !== '') {
      clearPendingCalls(builder)
      builder.text('assistant', content, at)
    }
  } else if (Array.isArray(content)) {
    emitAssistantBlocks(content, at, usage, builder)
  }

  const toolCalls = Array.isArray(m.tool_calls) ? m.tool_calls : Array.isArray(record.tool_calls) ? record.tool_calls : null
  if (toolCalls !== null) {
    for (let i = 0; i < toolCalls.length; i += 1) {
      const tc = toolCalls[i]
      if (!isObject(tc)) continue
      const callId = str(tc.id ?? tc.call_id ?? tc.tool_call_id) ?? `agy@${builder.offset}.${i}`
      const verb = str(tc.name ?? tc.tool ?? tc.function?.name) ?? 'tool'
      const args = tc.args ?? tc.arguments ?? tc.input ?? tc.function?.arguments
      builder.call({ callId, verb, object: describeAgyCallObject(verb, args), at, usage })
      enqueueCall(builder, callId)
    }
  }

  emitFinalIfPresent(m, builder)
}

function emitAssistantBlocks(blocks, at, usage, builder) {
  let idx = 0
  for (const block of blocksOf(blocks)) {
    const btype = typeof block.type === 'string' ? block.type : ''
    if (btype === 'thinking' || btype === 'thought' || btype === 'reasoning' || block.thought === true) {
      const thought = str(block.thinking) ?? str(block.thought) ?? str(block.text) ?? ''
      if (thought.trim() !== '') {
        clearPendingCalls(builder)
        builder.reasoning(thought)
      }
    } else if (btype === 'tool_use' || btype === 'tool_call' || btype === 'toolCall' || btype === 'functionCall' || isObject(block.functionCall)) {
      const fc = isObject(block.functionCall) ? block.functionCall : block
      const callId = str(fc.id ?? fc.call_id ?? fc.tool_call_id) ?? `agy@${builder.offset}.${idx}`
      const verb = str(fc.name ?? fc.tool) ?? 'tool'
      const args = fc.args ?? fc.arguments ?? fc.input
      builder.call({ callId, verb, object: describeAgyCallObject(verb, args), at, usage })
      enqueueCall(builder, callId)
    } else if (btype === 'tool_result' || btype === 'toolResult' || btype === 'functionResponse' || isObject(block.functionResponse)) {
      const fr = isObject(block.functionResponse) ? block.functionResponse : block
      const callId = str(fr.tool_use_id ?? fr.toolCallId ?? fr.call_id ?? fr.callId ?? fr.id ?? fr.name)
      const outcome = outcomeOfGeneric(fr)
      const ms = extractResultMs(fr)
      if (callId !== null) {
        builder.result({ callId, outcome, ms, at })
        dequeueCallById(builder, callId)
      }
    } else if (typeof block.text === 'string' && (btype === '' || btype === 'text' || btype === 'output_text')) {
      if (block.text.trim() !== '') {
        clearPendingCalls(builder)
        builder.text('assistant', block.text, at)
      }
    }
    idx += 1
  }
}

function emitSingleCall(record, at, builder) {
  const callId = str(record.call_id ?? record.tool_call_id ?? record.callId ?? record.id) ?? `agy@${builder.offset}`
  const verb = str(record.name ?? record.tool ?? record.function?.name) ?? 'tool'
  const args = record.args ?? record.arguments ?? record.input ?? record.function?.arguments
  builder.call({ callId, verb, object: describeAgyCallObject(verb, args), at })
  enqueueCall(builder, callId)
}

function emitFinalIfPresent(record, builder) {
  const reason = str(record.stop_reason ?? record.stopReason ?? record.finish_reason ?? record.finishReason)
  if (reason !== null && !NON_FINAL_REASONS.has(reason)) {
    clearPendingCalls(builder)
    const text = reason === 'error' && typeof record.errorMessage === 'string' ? record.errorMessage : ''
    builder.final({ text, reason, ms: record.duration_ms ?? record.durationMs ?? null })
  } else if (record.final === true) {
    clearPendingCalls(builder)
    builder.final({ text: '', reason: 'final', ms: record.duration_ms ?? record.durationMs ?? null })
  }
}

function extractThinking(record) {
  if (!isObject(record)) return ''
  if (typeof record.thinking === 'string') return record.thinking
  if (typeof record.thought === 'string') return record.thought
  if (typeof record.reasoning === 'string') return record.reasoning
  if (typeof record.text === 'string' && (record.type === 'thinking' || record.type === 'thought' || record.type === 'reasoning')) {
    return record.text
  }
  return ''
}

function extractText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return joinText(content, ['text', 'input_text', 'output_text'])
  return ''
}

function outcomeOf(record) {
  if (!isObject(record)) return 'ok'
  if (record.outcome === 'error') return 'error'
  if (record.is_error === true || record.isError === true || record.success === false) return 'error'
  if (typeof record.exit_code === 'number' && record.exit_code !== 0) return 'error'
  if (typeof record.exitCode === 'number' && record.exitCode !== 0) return 'error'
  if (typeof record.status === 'string') {
    const upper = record.status.toUpperCase()
    if (upper === 'ERROR' || upper === 'FAILED' || upper === 'CANCELLED') return 'error'
  }
  if (record.error !== undefined && record.error !== null && record.error !== false && record.error !== '') return 'error'
  return 'ok'
}

function outcomeOfGeneric(record) {
  if (outcomeOf(record) === 'error') return 'error'
  if (!isObject(record)) return 'ok'

  const rawText = extractText(record.content ?? record.output ?? record.result)
  if (rawText === '') return 'ok'

  const head = rawText.slice(0, 600)
  const exitMatch = EXIT_CODE_RE.exec(head)
  if (exitMatch) {
    return Number.parseInt(exitMatch[1], 10) === 0 ? 'ok' : 'error'
  }

  const strippedHead = head.replace(GENERIC_HEADER_STRIP_RE, '').trimStart()
  if (GENERIC_OK_PREFIX_RE.test(strippedHead)) return 'ok'
  if (GENERIC_ERROR_PREFIX_RE.test(strippedHead)) return 'error'

  // Check tail for trailing exit code in long command output.
  if (rawText.length > 600) {
    const tailExit = EXIT_CODE_RE.exec(rawText.slice(-300))
    if (tailExit) {
      return Number.parseInt(tailExit[1], 10) === 0 ? 'ok' : 'error'
    }
  }
  return 'ok'
}
