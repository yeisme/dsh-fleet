/**
 * Unified JSONL transcript decoder shared by ACP history (`server/acp/history.js`)
 * and Herdr tailer (`server/herdr/tailer.js`).
 * Handles AGY (`USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC`), Claude Code, Codex, and Pi.
 */

export function cleanTitle(raw, fallback = '未命名对话') {
  const s = String(raw || '')
    .replace(/<(system-reminder|ADDITIONAL_METADATA|CONTEXT_SUMMARY)>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?USER_REQUEST>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return !s ? fallback : (s.length > 96 ? `${s.slice(0, 95)}…` : s)
}

export function extractUserRequestText(raw) {
  const s = String(raw || '')
  if (!s) return ''
  const req = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i)
  if (req?.[1]) return req[1].trim()
  return s.replace(/<(ADDITIONAL_METADATA|CONTEXT_SUMMARY|SYSTEM_MESSAGE)>[\s\S]*?<\/\1>/gi, '').trim()
}

export function extractTextFromContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((b) => (typeof b === 'string' ? b : (b && /^(text|input_text|output_text)$/.test(b.type) && typeof b.text === 'string' ? b.text : '')))
    .filter(Boolean).join('\n').trim()
}

function summarizeArgs(args) {
  if (!args || typeof args !== 'object') return typeof args === 'string' ? args.slice(0, 80) : ''
  const pick = args.command || args.CommandLine || args.file_path || args.Path || args.path || args.query || args.url || ''
  return pick ? String(pick).slice(0, 80) : ''
}

function parseTs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (typeof val === 'string' && val) { const ms = Date.parse(val); if (!Number.isNaN(ms)) return ms }
  return null
}

function decodeBlocks(blocks) {
  const texts = [], thoughts = [], tools = []
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (!b) continue
    if (b.type === 'text' && b.text) texts.push(b.text)
    else if ((b.type === 'thinking' || b.type === 'reasoning') && (b.thinking || b.text)) thoughts.push(b.thinking || b.text)
    else if (b.type === 'tool_use' || b.type === 'toolCall') {
      tools.push({ id: b.id, name: b.name || 'tool', summary: summarizeArgs(b.input || b.arguments) })
    }
  }
  return { text: texts.join('\n').trim(), reasoning: thoughts.join('\n').trim(), tools }
}

/** Decode one AGY JSONL object; skips `GENERIC` records without callId so parallel tool results are never misattributed. */
export function decodeAgyRecord(obj) {
  if (!obj || typeof obj !== 'object') return null
  const rawType = String(obj.type || obj.kind || '')
  const upper = rawType.toUpperCase()
  const ts = parseTs(obj.created_at || obj.timestamp)

  if (upper === 'USER_INPUT') {
    const source = String(obj.source || '').toUpperCase()
    const raw = typeof obj.content === 'string' ? obj.content : extractTextFromContent(obj.content || obj.parts)
    if (source && source !== 'USER_EXPLICIT' && !raw.includes('<USER_REQUEST>')) return null
    const text = extractUserRequestText(raw)
    return text ? { role: 'user', text, ts, timestamp: ts, stepIndex: Number.isInteger(obj.step_index) ? obj.step_index : null, truncated: Boolean(obj.truncated_fields) } : null
  }

  if (upper === 'PLANNER_RESPONSE' || upper === 'MODEL_RESPONSE') {
    const text = typeof obj.content === 'string' ? obj.content.trim() : extractTextFromContent(obj.content || obj.parts)
    const reasoning = typeof obj.thinking === 'string' ? obj.thinking.trim() : (typeof obj.reasoning === 'string' ? obj.reasoning.trim() : '')
    const tools = (Array.isArray(obj.tool_calls) ? obj.tool_calls : []).filter((tc) => tc && typeof tc === 'object').map((tc) => {
      let args = tc.args ?? tc.arguments ?? tc.input ?? tc.function?.arguments ?? null
      if (typeof args === 'string') { try { args = JSON.parse(args) } catch {} }
      return { ...(tc.id ? { id: String(tc.id) } : {}), name: String(tc.name || tc.function?.name || tc.tool || 'tool'), summary: summarizeArgs(args) }
    })
    if (!text && !reasoning && !tools.length) return null
    const usage = (Number.isFinite(obj.input_tokens) || Number.isFinite(obj.output_tokens))
      ? { inputTokens: Number(obj.input_tokens) || 0, outputTokens: Number(obj.output_tokens) || 0, cacheReadTokens: Number(obj.cache_read_tokens) || 0 }
      : undefined
    return {
      role: 'assistant', text, ...(reasoning ? { reasoning } : {}), ...(tools.length ? { tools } : {}),
      ...(typeof obj.model === 'string' ? { model: obj.model } : {}), ...(usage ? { usage } : {}),
      ts, timestamp: ts, stepIndex: Number.isInteger(obj.step_index) ? obj.step_index : null, truncated: Boolean(obj.truncated_fields),
    }
  }

  if (upper === 'GENERIC' || upper === 'SYSTEM' || upper === 'CHECKPOINT') return null

  const lower = rawType.toLowerCase()
  const role = obj.role || (lower.includes('user') ? 'user' : (lower.includes('model') || lower.includes('assistant')) ? 'assistant' : '')
  if (role === 'user' || role === 'assistant') {
    const raw = typeof obj.text === 'string' ? obj.text : (typeof obj.content === 'string' ? obj.content : extractTextFromContent(obj.content || obj.parts))
    const text = role === 'user' ? extractUserRequestText(raw) : String(raw || '').trim()
    return text ? { role, text, ts, timestamp: ts } : null
  }
  return null
}

export function decodeTranscriptLines(rawText, family = 'custom', { maxTurns = 80 } = {}) {
  const turns = []
  const f = String(family || '').toLowerCase()
  let truncatedAny = false

  for (const line of String(rawText || '').split('\n')) {
    if (!line) continue
    let obj
    try { obj = JSON.parse(line) } catch { continue }

    if (f === 'claude') {
      if (obj.isMeta) continue
      const ts = parseTs(obj.timestamp)
      if (obj.type === 'user') {
        const text = extractTextFromContent(obj.message?.content)
        if (text && !/^<(local-command|command-name|task-notification)/.test(text)) turns.push({ role: 'user', text, ts, timestamp: ts })
      } else if (obj.type === 'assistant') {
        const d = decodeBlocks(obj.message?.content)
        if (d.text || d.reasoning || d.tools.length) turns.push({ role: 'assistant', text: d.text, ...(d.reasoning ? { reasoning: d.reasoning } : {}), ...(d.tools.length ? { tools: d.tools } : {}), ts, timestamp: ts })
      }
    } else if (f === 'codex') {
      const ts = parseTs(obj.timestamp)
      if (obj.type === 'response_item' && obj.payload?.type === 'message') {
        const { role, content } = obj.payload
        const text = extractTextFromContent(content)
        if ((role === 'user' || role === 'assistant') && text && !(role === 'user' && (text.startsWith('# AGENTS.md') || text.startsWith('<environment_context')))) {
          turns.push({ role, text, ts, timestamp: ts })
        }
      } else if (obj.type === 'event_msg' && obj.payload?.type === 'agent_message' && obj.payload.message) {
        turns.push({ role: 'assistant', text: String(obj.payload.message), ts, timestamp: ts })
      } else if (obj.type === 'response_item' && obj.payload?.type === 'function_call') {
        let args = obj.payload.arguments
        if (typeof args === 'string') { try { args = JSON.parse(args) } catch {} }
        turns.push({ role: 'assistant', text: '', tools: [{ id: obj.payload.call_id, name: obj.payload.name || 'tool', summary: summarizeArgs(args) }], ts, timestamp: ts })
      }
    } else if (f === 'pi') {
      const msg = obj.message || obj
      const ts = parseTs(obj.timestamp || msg?.timestamp)
      if (msg?.role === 'user' || msg?.role === 'assistant') {
        const d = typeof msg.content === 'string' ? { text: msg.content.trim(), reasoning: '', tools: [] } : decodeBlocks(msg.content)
        if (d.text || d.reasoning || d.tools.length) turns.push({ role: msg.role, text: d.text, ...(d.reasoning ? { reasoning: d.reasoning } : {}), ...(d.tools.length ? { tools: d.tools } : {}), ts, timestamp: ts })
      }
    } else {
      const decoded = decodeAgyRecord(obj)
      if (decoded) { if (decoded.truncated) truncatedAny = true; turns.push(decoded) }
    }
  }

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
  return { turns: sliced, totalTurns: collapsed.length, truncated: truncatedAny || collapsed.length > sliced.length }
}

export function scanAgyMetadataFromLines(lines) {
  let title = '', cwd = '', updatedAt = 0, messageCount = 0, model = ''
  for (const line of lines || []) {
    let obj
    try { obj = JSON.parse(line) } catch { continue }
    const ts = parseTs(obj.created_at || obj.timestamp)
    if (ts) updatedAt = Math.max(updatedAt, ts)
    if (!cwd && typeof obj.cwd === 'string') cwd = obj.cwd
    if (!cwd && typeof obj.workspace === 'string') cwd = obj.workspace
    if (typeof obj.model === 'string' && obj.model) model = obj.model
    const decoded = decodeAgyRecord(obj)
    if (decoded) {
      messageCount += 1
      if (decoded.role === 'user' && !title && decoded.text) title = cleanTitle(decoded.text, '')
    }
  }
  return { title, cwd, updatedAt, messageCount, model }
}
