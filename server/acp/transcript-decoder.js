/**
 * Unified JSONL transcript decoder shared by ACP history import (`server/acp/history.js`)
 * and Herdr native Chat rendering (`server/herdr/transcripts.js`).
 *
 * Handles:
 * - AGY real schema (`USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC`, stripping `<USER_REQUEST>` / `<ADDITIONAL_METADATA>`)
 *   plus legacy `{ role, text }` fallback
 * - Claude Code (`user`, `assistant` with `thinking`, `text`, `tool_use`, `summary`, `last-prompt`)
 * - Codex (`session_meta`, `response_item`, `event_msg`)
 * - Pi (`message` with `text`, `thinking`/`reasoning`, `toolCall`/`tool_use`)
 */

export function cleanTitle(raw, fallback = '未命名对话') {
  const s = String(raw || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, ' ')
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, ' ')
    .replace(/<\/?USER_REQUEST>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s) return fallback
  return s.length > 96 ? `${s.slice(0, 95)}…` : s
}

export function extractUserRequestText(raw) {
  const s = String(raw || '')
  if (!s) return ''
  const reqMatch = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i)
  if (reqMatch && reqMatch[1]) {
    return reqMatch[1].trim()
  }
  const stripped = s
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .trim()
  return stripped
}

export function extractTextFromContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block) continue
    if (typeof block === 'string') parts.push(block)
    else if (block.type === 'text' || block.type === 'input_text' || block.type === 'output_text') {
      if (typeof block.text === 'string') parts.push(block.text)
    }
  }
  return parts.join('\n').trim()
}

function summarizeToolArgs(args) {
  if (!args || typeof args !== 'object') {
    return typeof args === 'string' ? args.slice(0, 80) : ''
  }
  const pick = args.command || args.CommandLine || args.file_path || args.Path || args.path || args.query || args.url || ''
  return pick ? String(pick).slice(0, 80) : ''
}

function normalizeAgyToolCalls(rawCalls) {
  if (!Array.isArray(rawCalls)) return []
  const out = []
  for (const tc of rawCalls) {
    if (!tc || typeof tc !== 'object') continue
    const name = String(tc.name || tc.function?.name || tc.tool || 'tool')
    let args = tc.args ?? tc.arguments ?? tc.input ?? tc.function?.arguments ?? null
    if (typeof args === 'string') {
      try { args = JSON.parse(args) } catch {}
    }
    out.push({
      id: tc.id ? String(tc.id) : undefined,
      name,
      summary: summarizeToolArgs(args),
    })
  }
  return out
}

function parseTimestamp(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (typeof val === 'string' && val) {
    const ms = Date.parse(val)
    if (!Number.isNaN(ms)) return ms
  }
  return null
}

/**
 * Decode a single parsed JSONL object for AGY transcripts.
 * Explicitly skips `GENERIC` records without matching callId so parallel tool results are never misattributed.
 */
export function decodeAgyRecord(obj) {
  if (!obj || typeof obj !== 'object') return null
  const rawType = String(obj.type || obj.kind || '')
  const upperType = rawType.toUpperCase()
  const ts = parseTimestamp(obj.created_at || obj.timestamp)

  // Real Antigravity CLI transcript schema
  if (upperType === 'USER_INPUT') {
    const source = String(obj.source || '').toUpperCase()
    const raw = typeof obj.content === 'string' ? obj.content : extractTextFromContent(obj.content || obj.parts)
    if (source && source !== 'USER_EXPLICIT' && !raw.includes('<USER_REQUEST>')) return null
    const text = extractUserRequestText(raw)
    if (!text) return null
    return {
      role: 'user',
      text,
      ts,
      timestamp: ts,
      stepIndex: Number.isInteger(obj.step_index) ? obj.step_index : null,
      truncated: Boolean(obj.truncated_fields),
    }
  }

  if (upperType === 'PLANNER_RESPONSE' || upperType === 'MODEL_RESPONSE') {
    const text = typeof obj.content === 'string'
      ? obj.content.trim()
      : extractTextFromContent(obj.content || obj.parts)
    const reasoning = typeof obj.thinking === 'string'
      ? obj.thinking.trim()
      : typeof obj.reasoning === 'string'
        ? obj.reasoning.trim()
        : ''
    const tools = normalizeAgyToolCalls(obj.tool_calls)
    if (!text && !reasoning && tools.length === 0) return null
    const usage = (Number.isFinite(obj.input_tokens) || Number.isFinite(obj.output_tokens))
      ? {
          inputTokens: Number(obj.input_tokens) || 0,
          outputTokens: Number(obj.output_tokens) || 0,
          cacheReadTokens: Number(obj.cache_read_tokens) || 0,
        }
      : undefined
    return {
      role: 'assistant',
      text,
      reasoning: reasoning || undefined,
      tools: tools.length > 0 ? tools : undefined,
      model: typeof obj.model === 'string' ? obj.model : undefined,
      usage,
      ts,
      timestamp: ts,
      stepIndex: Number.isInteger(obj.step_index) ? obj.step_index : null,
      truncated: Boolean(obj.truncated_fields),
    }
  }

  if (upperType === 'GENERIC' || upperType === 'SYSTEM' || upperType === 'CHECKPOINT') {
    return null
  }

  // Legacy / simple `{ role, text }` fallback
  const lowerType = rawType.toLowerCase()
  const role = obj.role || (lowerType.includes('user') ? 'user' : (lowerType.includes('model') || lowerType.includes('assistant')) ? 'assistant' : '')
  if (role === 'user' || role === 'assistant') {
    const raw = typeof obj.text === 'string'
      ? obj.text
      : typeof obj.content === 'string'
        ? obj.content
        : extractTextFromContent(obj.content || obj.parts)
    const text = role === 'user' ? extractUserRequestText(raw) : String(raw || '').trim()
    if (!text) return null
    return { role, text, ts, timestamp: ts }
  }

  return null
}

export function decodeTranscriptLines(rawText, family = 'custom', { maxTurns = 80 } = {}) {
  const lines = String(rawText || '').split('\n').filter(Boolean)
  const turns = []
  const f = String(family || '').toLowerCase()
  let truncatedAny = false

  for (const line of lines) {
    let obj
    try { obj = JSON.parse(line) } catch { continue }

    if (f === 'claude') {
      if (obj.isMeta) continue
      const ts = parseTimestamp(obj.timestamp)
      if (obj.type === 'user') {
        const text = extractTextFromContent(obj.message?.content)
        if (text && !text.startsWith('<local-command') && !text.startsWith('<command-name') && !text.startsWith('<task-notification')) {
          turns.push({ role: 'user', text, ts, timestamp: ts })
        }
      } else if (obj.type === 'assistant') {
        const blocks = Array.isArray(obj.message?.content) ? obj.message.content : []
        const texts = []
        const thoughts = []
        const tools = []
        for (const b of blocks) {
          if (b?.type === 'text' && b.text) texts.push(b.text)
          else if (b?.type === 'thinking' && b.thinking) thoughts.push(b.thinking)
          else if (b?.type === 'tool_use') {
            tools.push({ id: b.id, name: b.name || 'tool', summary: summarizeToolArgs(b.input) })
          }
        }
        const text = texts.join('\n').trim()
        const reasoning = thoughts.join('\n').trim()
        if (text || reasoning || tools.length) {
          turns.push({
            role: 'assistant',
            text,
            ...(reasoning ? { reasoning } : {}),
            ...(tools.length ? { tools } : {}),
            ts,
            timestamp: ts,
          })
        }
      }
    } else if (f === 'codex') {
      const ts = parseTimestamp(obj.timestamp)
      if (obj.type === 'response_item' && obj.payload?.type === 'message') {
        const role = obj.payload.role
        const text = extractTextFromContent(obj.payload.content)
        if ((role === 'user' || role === 'assistant') && text) {
          if (role === 'user' && (text.startsWith('# AGENTS.md') || text.startsWith('<environment_context'))) continue
          turns.push({ role, text, ts, timestamp: ts })
        }
      } else if (obj.type === 'event_msg' && obj.payload?.type === 'agent_message' && obj.payload.message) {
        turns.push({ role: 'assistant', text: String(obj.payload.message), ts, timestamp: ts })
      } else if (obj.type === 'response_item' && obj.payload?.type === 'function_call') {
        let parsedArgs = obj.payload.arguments
        if (typeof parsedArgs === 'string') {
          try { parsedArgs = JSON.parse(parsedArgs) } catch {}
        }
        turns.push({
          role: 'assistant',
          text: '',
          tools: [{ id: obj.payload.call_id, name: obj.payload.name || 'tool', summary: summarizeToolArgs(parsedArgs) }],
          ts,
          timestamp: ts,
        })
      }
    } else if (f === 'pi') {
      const msg = obj.message || obj
      const role = msg?.role
      const ts = parseTimestamp(obj.timestamp || msg?.timestamp)
      if (role === 'user' || role === 'assistant') {
        const blocks = Array.isArray(msg.content) ? msg.content : []
        const texts = []
        const thoughts = []
        const tools = []
        if (typeof msg.content === 'string') texts.push(msg.content)
        for (const b of blocks) {
          if (b?.type === 'text' && b.text) texts.push(b.text)
          else if ((b?.type === 'thinking' || b?.type === 'reasoning') && (b.thinking || b.text)) {
            thoughts.push(b.thinking || b.text)
          } else if (b?.type === 'toolCall' || b?.type === 'tool_use') {
            tools.push({ id: b.id, name: b.name || 'tool', summary: summarizeToolArgs(b.arguments || b.input) })
          }
        }
        const text = texts.join('\n').trim()
        const reasoning = thoughts.join('\n').trim()
        if (text || reasoning || tools.length) {
          turns.push({
            role,
            text,
            ...(reasoning ? { reasoning } : {}),
            ...(tools.length ? { tools } : {}),
            ts,
            timestamp: ts,
          })
        }
      }
    } else {
      // AGY or generic JSONL transcript
      const decoded = decodeAgyRecord(obj)
      if (decoded) {
        if (decoded.truncated) truncatedAny = true
        turns.push(decoded)
      }
    }
  }

  // Merge adjacent same-role streaming / tool-step chunks cleanly
  const collapsed = []
  for (const t of turns) {
    const prev = collapsed[collapsed.length - 1]
    if (prev && prev.role === t.role) {
      if (t.text) prev.text = prev.text ? `${prev.text}\n${t.text}` : t.text
      if (t.reasoning) prev.reasoning = prev.reasoning ? `${prev.reasoning}\n${t.reasoning}` : t.reasoning
      if (t.tools?.length) prev.tools = [...(prev.tools || []), ...t.tools]
      if (t.model) prev.model = t.model
      if (t.ts) { prev.ts = t.ts; prev.timestamp = t.ts }
      if (t.truncated) prev.truncated = true
    } else {
      collapsed.push({ ...t })
    }
  }

  const sliced = maxTurns > 0 && collapsed.length > maxTurns ? collapsed.slice(-maxTurns) : collapsed
  return {
    turns: sliced,
    totalTurns: collapsed.length,
    truncated: truncatedAny || collapsed.length > sliced.length,
  }
}

export function scanAgyMetadataFromLines(lines) {
  let title = ''
  let cwd = ''
  let updatedAt = 0
  let messageCount = 0
  let model = ''

  for (const line of lines || []) {
    let obj
    try { obj = JSON.parse(line) } catch { continue }
    const ts = parseTimestamp(obj.created_at || obj.timestamp)
    if (ts) updatedAt = Math.max(updatedAt, ts)
    if (!cwd && typeof obj.cwd === 'string') cwd = obj.cwd
    if (!cwd && typeof obj.workspace === 'string') cwd = obj.workspace
    if (typeof obj.model === 'string' && obj.model) model = obj.model

    const decoded = decodeAgyRecord(obj)
    if (decoded) {
      messageCount += 1
      if (decoded.role === 'user' && !title && decoded.text) {
        title = cleanTitle(decoded.text, '')
      }
    }
  }

  return { title, cwd, updatedAt, messageCount, model }
}
