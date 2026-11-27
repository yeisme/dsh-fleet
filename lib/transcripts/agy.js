/**
 * Antigravity CLI (`agy`) sessions: `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`.
 *
 * Defensively parses both native Antigravity CLI step records (`source`/`type` uppercase, `created_at`, `thinking`,
 * `tool_calls`, `response`/`content`) and message-oriented JSONL records (`user`, `assistant`/`model`, `thinking`/
 * `thought`, `tool_call`/`tool_result`, `turn_end`/`final`) into contract-valid Frames.
 */
import { blocksOf, count, describeInput, isObject, joinText, str, timeOf } from './frames.js'

/** Record types recognized as non-conversational bookkeeping. */
const BOOKKEEPING = new Set([
  'metadata', 'checkpoint', 'status', 'usage', 'token_usage', 'progress', 'heartbeat',
  'CHECKPOINT', 'EPHEMERAL_MESSAGE', 'METADATA', 'STATUS', 'USAGE',
])

const SYSTEM_TAG = /^\s*<SYSTEM_MESSAGE\b/i
const NON_FINAL_REASONS = new Set(['toolUse', 'tool_use', 'tool_calls', 'TOOL_CALLS', 'FUNCTION_CALL'])

/** @returns {boolean} false when the record is not understood (the caller counts it as unknown) */
export function handle(record, builder) {
  noteSessionFrom(record, builder)

  const type = typeof record.type === 'string' ? record.type : ''
  const source = typeof record.source === 'string' ? record.source.toUpperCase() : ''
  const role = typeof record.role === 'string' ? record.role.toLowerCase() : ''
  const at = timeOf(record.created_at, record.timestamp, record.at, isObject(record.message) ? record.message.timestamp : null)

  // Session header records
  if (type === 'session' || type === 'session_meta' || type === 'SESSION' || type === 'SESSION_META') {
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
    if (text !== '' && !SYSTEM_TAG.test(text)) builder.system(text)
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
    // Tool result step in native Antigravity CLI transcripts.
    const callId = str(record.call_id ?? record.tool_call_id ?? record.tool_use_id ?? record.callId)
    if (callId !== null) {
      builder.result({ callId, outcome: outcomeOf(record), ms: record.duration_ms ?? record.durationMs ?? record.ms ?? null, at })
    }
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
    case 'reasoning':
      builder.reasoning(extractThinking(record))
      return true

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
      if (callId !== null) {
        builder.result({ callId, outcome: outcomeOf(record), ms: record.duration_ms ?? record.durationMs ?? record.ms ?? null, at })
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
      builder.final({
        text: typeof record.text === 'string' ? record.text : typeof record.response === 'string' ? record.response : '',
        reason: str(record.reason ?? record.stop_reason ?? record.stopReason ?? record.finish_reason ?? record.finishReason) ?? type.toLowerCase(),
        ms: record.duration_ms ?? record.durationMs ?? record.ms ?? null,
      })
      return true

    case 'system':
      if (record.subtype === 'turn_duration') {
        builder.final({ text: '', reason: 'turn_duration', ms: record.durationMs ?? record.duration_ms ?? null })
      } else if (record.subtype === 'compact_boundary') {
        builder.system('Context compacted')
      } else {
        const text = extractText(record.content ?? record.text)
        if (text !== '' && !SYSTEM_TAG.test(text)) builder.system(text)
      }
      return true

    case 'compaction':
    case 'compacted':
      builder.system('Context compacted')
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
          if (callId !== null) {
            builder.result({ callId, outcome: outcomeOf(record), ms: record.duration_ms ?? record.durationMs ?? record.ms ?? null, at })
          }
          return true
        }
        if (role === 'system') {
          const text = extractText(record.content ?? record.text)
          if (text !== '' && !SYSTEM_TAG.test(text)) builder.system(text)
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
      if (callId !== null) {
        builder.result({ callId, outcome: outcomeOf(m), ms: m.duration_ms ?? m.durationMs ?? m.ms ?? null, at })
      }
      return true
    }
    case 'system':
      return true
    default:
      return false
  }
}

function emitUserContent(content, at, builder) {
  if (typeof content === 'string') {
    if (!SYSTEM_TAG.test(content)) builder.text('user', content, at)
    return
  }
  if (!Array.isArray(content)) return
  for (const block of blocksOf(content)) {
    const btype = typeof block.type === 'string' ? block.type : ''
    if (btype === 'tool_result' || btype === 'toolResult' || btype === 'functionResponse' || isObject(block.functionResponse)) {
      const fr = isObject(block.functionResponse) ? block.functionResponse : block
      const callId = str(fr.tool_use_id ?? fr.toolCallId ?? fr.call_id ?? fr.callId ?? fr.id ?? fr.name)
      if (callId !== null) {
        builder.result({ callId, outcome: outcomeOf(fr), ms: fr.duration_ms ?? fr.durationMs ?? fr.ms ?? null, at })
      }
    } else if (typeof block.text === 'string' && (btype === '' || btype === 'text' || btype === 'input_text')) {
      if (!SYSTEM_TAG.test(block.text)) builder.text('user', block.text, at)
    }
  }
}

function emitModelStep(record, at, builder) {
  const output = count(record.output_tokens ?? record.usage?.output_tokens ?? record.usage?.output)
  const key = str(record.id ?? record.message_id) ?? (record.step_index !== undefined ? `step:${record.step_index}` : String(builder.offset))
  const usage = output === null ? null : { key, output }

  const thought = extractThinking(record)
  if (thought !== '') builder.reasoning(thought)

  const responseText = record.response ?? record.content ?? record.text
  if (typeof responseText === 'string') {
    builder.text('assistant', responseText, at)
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
      builder.call({ callId, verb, object: describeInput(args), at, usage })
      if (tc.outcome !== undefined || tc.is_error !== undefined || tc.isError !== undefined || tc.result !== undefined) {
        builder.result({ callId, outcome: outcomeOf(tc), ms: tc.duration_ms ?? tc.durationMs ?? tc.ms ?? null, at })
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
  if (thought !== '') builder.reasoning(thought)

  const content = m.content ?? m.parts ?? m.response ?? m.text
  if (typeof content === 'string') {
    builder.text('assistant', content, at)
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
      builder.call({ callId, verb, object: describeInput(args), at, usage })
    }
  }

  emitFinalIfPresent(m, builder)
}

function emitAssistantBlocks(blocks, at, usage, builder) {
  let idx = 0
  for (const block of blocksOf(blocks)) {
    const btype = typeof block.type === 'string' ? block.type : ''
    if (btype === 'thinking' || btype === 'thought' || btype === 'reasoning' || block.thought === true) {
      builder.reasoning(str(block.thinking) ?? str(block.thought) ?? str(block.text) ?? '')
    } else if (btype === 'tool_use' || btype === 'tool_call' || btype === 'toolCall' || btype === 'functionCall' || isObject(block.functionCall)) {
      const fc = isObject(block.functionCall) ? block.functionCall : block
      const callId = str(fc.id ?? fc.call_id ?? fc.tool_call_id) ?? `agy@${builder.offset}.${idx}`
      const verb = str(fc.name ?? fc.tool) ?? 'tool'
      const args = fc.args ?? fc.arguments ?? fc.input
      builder.call({ callId, verb, object: describeInput(args), at, usage })
    } else if (btype === 'tool_result' || btype === 'toolResult' || btype === 'functionResponse' || isObject(block.functionResponse)) {
      const fr = isObject(block.functionResponse) ? block.functionResponse : block
      const callId = str(fr.tool_use_id ?? fr.toolCallId ?? fr.call_id ?? fr.callId ?? fr.id ?? fr.name)
      if (callId !== null) {
        builder.result({ callId, outcome: outcomeOf(fr), ms: fr.duration_ms ?? fr.durationMs ?? fr.ms ?? null, at })
      }
    } else if (typeof block.text === 'string' && (btype === '' || btype === 'text' || btype === 'output_text')) {
      builder.text('assistant', block.text, at)
    }
    idx += 1
  }
}

function emitSingleCall(record, at, builder) {
  const callId = str(record.call_id ?? record.tool_call_id ?? record.callId ?? record.id) ?? `agy@${builder.offset}`
  const verb = str(record.name ?? record.tool ?? record.function?.name) ?? 'tool'
  const args = record.args ?? record.arguments ?? record.input ?? record.function?.arguments
  builder.call({ callId, verb, object: describeInput(args), at })
}

function emitFinalIfPresent(record, builder) {
  const reason = str(record.stop_reason ?? record.stopReason ?? record.finish_reason ?? record.finishReason)
  if (reason !== null && !NON_FINAL_REASONS.has(reason)) {
    const text = reason === 'error' && typeof record.errorMessage === 'string' ? record.errorMessage : ''
    builder.final({ text, reason, ms: record.duration_ms ?? record.durationMs ?? null })
  } else if (record.final === true) {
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
  if (typeof record.status === 'string') {
    const upper = record.status.toUpperCase()
    if (upper === 'ERROR' || upper === 'FAILED' || upper === 'CANCELLED') return 'error'
  }
  if (record.error !== undefined && record.error !== null && record.error !== false && record.error !== '') return 'error'
  return 'ok'
}
