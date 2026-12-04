/**
 * SessionEventMirror: idempotently mirrors ACP live stream events + persisted ACP history
 * and Herdr agent transcripts (`lib/transcripts/index.js`) into standard DSH v4 `SessionEvent`s
 * and live `agent/assistant-stream` frames.
 *
 * Key invariants:
 * - Zero hot-loop polling: ACP uses live `onStreamEvent` + backfill; Herdr triggers only on
 *   reconcile and pane activity.
 * - Persists `mirrorWatermark` per `sessionId` in `bindingStore` so process restarts never
 *   duplicate events.
 * - `blankBit` & empty-shell safety:
 *   - Real history -> mirror turns immediately.
 *   - Brand-new 0-message session -> keep ONLY `turn/start { turn: 0 }` (never `turn/end` so
 *     "已完成，用时 1 秒" never renders!) + `session/title` + optional `model/selection`.
 *   - Existing legacy empty placeholder `fleet-*` session (0 user/assistant messages) -> backfill
 *     real history cleanly reusing turn 0 so no empty placeholder turn is left behind.
 */
import crypto from 'node:crypto'
import * as defaultTranscripts from '../transcripts/index.js'
import { readAcpHistory } from '../fleet/acp-history.js'
import {
  resolveDefaultModelForBinding,
  resolveFleetProviderRoute,
} from '../../shared/contracts/mode-bridge.js'

const MAX_REMEMBERED_FRAME_IDS = 256
const MAX_RECENT_LOCAL_PROMPTS = 32
const MAX_TITLE_CHARS = 120
const MAX_AUTO_TITLE_CHARS = 24

function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

/**
 * Session title provenance, lowest to highest. A higher source always wins, `user` is never overwritten,
 * and an equal-rank `agent` title replaces the previous one (agents retitle as the conversation evolves).
 *   engine         the engine label ("Claude Code (ACP)")
 *   first-message  the first user message, one line, ~24 chars
 *   import         the native title carried by an imported history entry
 *   agent          the agent's own `session_info_update` title
 *   user           a rename done in the DSH sidebar
 */
export const TITLE_SOURCE_RANK = Object.freeze({ engine: 0, 'first-message': 1, import: 2, agent: 3, user: 4 })

export function titleSourceRank(source) {
  return Object.hasOwn(TITLE_SOURCE_RANK, source) ? TITLE_SOURCE_RANK[source] : -1
}

/** First non-empty line of a user prompt, whitespace collapsed, cut at ~24 characters (code points, so CJK is safe). */
export function deriveTitleFromUserText(raw, max = MAX_AUTO_TITLE_CHARS) {
  const lines = String(raw ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const line = (lines[0] ?? '').replace(/\s+/g, ' ').replace(/^[#>*\-\s]+/, '').trim()
  if (!line || line === '[Attachments]') return ''
  const chars = [...line]
  return chars.length > max ? `${chars.slice(0, max).join('').trimEnd()}…` : line
}

/** A title that tells a human nothing: empty, the native session id, a UUID, a long hex id, or `claude (<uuid>)`. */
export function isOpaqueSessionTitle(title, nativeSessionId = '') {
  const clean = text(title, '')
  if (!clean) return true
  const native = text(String(nativeSessionId ?? ''), '')
  if (native && clean.toLowerCase() === native.toLowerCase()) return true
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean)) return true
  if (/^[0-9a-f]{16,}$/i.test(clean)) return true
  if (/^rollout-\d{4}-\d{2}-\d{2}T/i.test(clean)) return true
  return /^[a-z][\w.-]* \([0-9a-f-]{8,}\)$/i.test(clean)
}

/**
 * Pure title arbitration. `current` is `{ title, source }` (the binding), `candidate` the proposed `{ title, source }`.
 * A binding that carries a title but no source is a pre-V26 record; it is treated as `engine` so it can be improved,
 * the caller decides (see `titleSourceOfLegacyBinding`) when it must instead be protected as a probable rename.
 */
export function decideSessionTitle(current, candidate) {
  const nextTitle = text(candidate?.title, '')
  const nextSource = Object.hasOwn(TITLE_SOURCE_RANK, candidate?.source) ? candidate.source : 'engine'
  const curTitle = text(current?.title, '')
  const curSource = curTitle
    ? (Object.hasOwn(TITLE_SOURCE_RANK, current?.source) ? current.source : 'engine')
    : null
  const keep = { title: curTitle, source: curSource, changed: false, titleChanged: false }
  if (!nextTitle || isOpaqueSessionTitle(nextTitle)) return keep
  if (curSource === null) return { title: nextTitle, source: nextSource, changed: true, titleChanged: true }
  if (curSource === 'user') return keep
  const curRank = TITLE_SOURCE_RANK[curSource]
  const nextRank = TITLE_SOURCE_RANK[nextSource]
  const replaces = nextRank > curRank || (nextRank === curRank && nextSource === 'agent' && nextTitle !== curTitle)
  if (!replaces) return keep
  // `changed` is "write the binding"; `titleChanged` is "the visible text differs", i.e. worth a new session/title.
  const titleChanged = nextTitle !== curTitle
  return { title: nextTitle, source: nextSource, changed: titleChanged || nextSource !== curSource, titleChanged }
}

/** A stored title with no source: it is the engine label if it still equals one, otherwise assume a rename. */
export function titleSourceOfLegacyBinding(binding, engineLabel = '') {
  const title = text(binding?.title, '')
  if (!title) return null
  if (Object.hasOwn(TITLE_SOURCE_RANK, binding?.titleSource)) return binding.titleSource
  const label = text(engineLabel, '')
  return label && label.toLowerCase() === title.toLowerCase() ? 'engine' : 'user'
}

function nowMs(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : Date.now()
}

function makeId(prefix) {
  return `${prefix}-${crypto.randomUUID()}`
}

function stripAcpPrefix(id) {
  return String(id ?? '').trim().replace(/^acp:/i, '')
}

function canonicalAcpKey(id) {
  const clean = stripAcpPrefix(id)
  return clean ? clean.toLowerCase() : ''
}

function safeJsonString(value) {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return '{}'
  try {
    return JSON.stringify(value)
  } catch {
    return '{}'
  }
}

/**
 * Emit a DSH agent-scoped event (`agent/status`, `agent/assistant-stream`, `agent/error`)
 * through Cordis `events.dispatch` using the registered agent scope carrier when present,
 * falling back cleanly to `ctx.emit(name, payload)` for lightweight test mocks.
 */
export function emitAgentEvent(ctx, agent, name, payload = {}, { agents = null } = {}) {
  if (!ctx || !agent || !name) return
  const fused = { ...payload, agent }
  let effectiveAgents = agents
  if (!effectiveAgents) {
    try { effectiveAgents = ctx.agents ?? null } catch { effectiveAgents = null }
  }
  let carrier = null
  try {
    carrier = effectiveAgents?.store?.get?.(agent.id)?.carrier ?? null
  } catch {
    carrier = null
  }
  try {
    if (typeof ctx.events?.dispatch === 'function') {
      const args = carrier ? [carrier, name, fused] : [name, fused]
      const callbacks = ctx.events.dispatch('emit', args)
      for (const callback of callbacks) {
        try {
          const returned = callback(...args)
          if (returned != null && typeof returned.then === 'function') {
            void Promise.resolve(returned).catch(() => {})
          }
        } catch { /* isolate observer error */ }
      }
      return
    }
    if (typeof ctx.emit === 'function') {
      ctx.emit(name, fused)
    }
  } catch { /* isolate dispatch error */ }
}

/**
 * Build compact DSH `AssistantStreamRecord[]` corresponding to one assembled assistant message.
 */
export function buildAssistantStreamRecords(content = [], {
  time = Date.now(),
  usage = null,
  stopReason = 'stop',
} = {}) {
  const ts = nowMs(time)
  const records = []
  let hasToolCall = false
  for (let i = 0; i < content.length; i += 1) {
    const block = content[i]
    if (!block || typeof block !== 'object') continue
    if (block.type === 'tool-call') hasToolCall = true
    records.push({
      type: 'chunk',
      time: ts,
      chunk: { type: 'block-start', index: i, blockType: block.type },
    })
    if (block.type === 'reasoning') {
      records.push({
        type: 'chunk',
        time: ts,
        chunk: { type: 'reasoning-delta', index: i, text: String(block.text ?? '') },
      })
    } else if (block.type === 'text') {
      records.push({
        type: 'chunk',
        time: ts,
        chunk: { type: 'text-delta', index: i, text: String(block.text ?? '') },
      })
    } else if (block.type === 'tool-call') {
      records.push({
        type: 'chunk',
        time: ts,
        chunk: {
          type: 'tool-call-delta',
          index: i,
          id: block.id,
          name: block.name,
          argumentsDelta: String(block.arguments ?? '{}'),
        },
      })
    }
    records.push({
      type: 'chunk',
      time: ts,
      chunk: { type: 'block-end', index: i, block },
    })
  }
  if (usage && typeof usage === 'object') {
    records.push({ type: 'chunk', time: ts, chunk: { type: 'usage', usage } })
  }
  const finishKind = stopReason === 'tool-calls' || hasToolCall
    ? 'tool-calls'
    : stopReason === 'max-tokens'
      ? 'max-tokens'
      : 'stop'
  records.push({
    type: 'chunk',
    time: ts,
    chunk: { type: 'finish', reason: { kind: finishKind } },
  })
  return records
}

function inspectSessionEvents(session) {
  let events = []
  try {
    if (typeof session?.snapshotEvents === 'function') {
      const snap = session.snapshotEvents()
      if (Array.isArray(snap)) events = snap
    }
  } catch {
    events = []
  }
  let userCount = 0
  let assistantCount = 0
  let hasTurnStart = false
  let hasTitle = false
  let hasModelSelection = false
  let openTurn = null
  let lastTurn = -1
  let openStep = null
  let lastStep = -1

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue
    if (ev.type === 'user/message') userCount += 1
    else if (ev.type === 'assistant/message') assistantCount += 1
    else if (ev.type === 'session/title') hasTitle = true
    else if (ev.type === 'model/selection') hasModelSelection = true
    else if (ev.type === 'turn/start') {
      hasTurnStart = true
      const t = Number.isInteger(ev.data?.turn) ? ev.data.turn : lastTurn + 1
      openTurn = t
      lastTurn = Math.max(lastTurn, t)
      openStep = null
      lastStep = -1
    } else if (ev.type === 'turn/end') {
      openTurn = null
      openStep = null
    } else if (ev.type === 'step/start') {
      const s = Number.isInteger(ev.data?.step) ? ev.data.step : lastStep + 1
      openStep = s
      lastStep = Math.max(lastStep, s)
    } else if (ev.type === 'step/end') {
      openStep = null
    }
  }

  const seq = typeof session?.seq === 'number' && Number.isFinite(session.seq)
    ? session.seq
    : events.length

  return {
    seq,
    events,
    userCount,
    assistantCount,
    hasMessages: userCount > 0 || assistantCount > 0,
    hasTurnStart,
    hasTitle,
    hasModelSelection,
    openTurn,
    lastTurn,
    openStep,
    lastStep,
  }
}

function normalizeTurnEndReason(raw) {
  if (raw && typeof raw === 'object' && typeof raw.kind === 'string') {
    if (raw.kind === 'completed') return { kind: 'completed' }
    if (raw.kind === 'aborted') {
      return {
        kind: 'aborted',
        reason: raw.reason && typeof raw.reason === 'object' && typeof raw.reason.kind === 'string'
          ? raw.reason
          : { kind: 'user' },
      }
    }
    if (raw.kind === 'error') {
      return {
        kind: 'error',
        error: raw.error && typeof raw.error === 'object' && typeof raw.error.message === 'string'
          ? { message: raw.error.message, code: text(raw.error.code, 'ACP_ERROR') }
          : { message: text(raw.message, 'Agent turn failed'), code: 'ACP_ERROR' },
      }
    }
  }
  const str = text(typeof raw === 'string' ? raw : raw?.stopReason ?? raw?.reason, '').toLowerCase()
  if (str === 'cancelled' || str === 'canceled' || str === 'aborted' || str === 'interrupted') {
    return { kind: 'aborted', reason: { kind: 'user' } }
  }
  if (str === 'error' || str === 'failed') {
    return { kind: 'error', error: { message: text(raw?.message, 'Agent turn failed'), code: 'ACP_ERROR' } }
  }
  return { kind: 'completed' }
}

function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object') return null
  const inputTokens = Number.isFinite(raw.inputTokens ?? raw.input_tokens ?? raw.promptTokens)
    ? Math.max(0, Math.trunc(raw.inputTokens ?? raw.input_tokens ?? raw.promptTokens))
    : 0
  const outputTokens = Number.isFinite(raw.outputTokens ?? raw.output_tokens ?? raw.completionTokens)
    ? Math.max(0, Math.trunc(raw.outputTokens ?? raw.output_tokens ?? raw.completionTokens))
    : 0
  if (inputTokens === 0 && outputTokens === 0 && !Number.isFinite(raw.totalTokens ?? raw.total_tokens)) {
    return null
  }
  const totalTokens = Number.isFinite(raw.totalTokens ?? raw.total_tokens)
    ? Math.max(0, Math.trunc(raw.totalTokens ?? raw.total_tokens))
    : inputTokens + outputTokens
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(Number.isFinite(raw.cacheReadTokens) ? { cacheReadTokens: Math.max(0, Math.trunc(raw.cacheReadTokens)) } : {}),
    ...(Number.isFinite(raw.cacheWriteTokens) ? { cacheWriteTokens: Math.max(0, Math.trunc(raw.cacheWriteTokens)) } : {}),
    ...(Number.isFinite(raw.reasoningTokens) ? { reasoningTokens: Math.max(0, Math.trunc(raw.reasoningTokens)) } : {}),
  }
}

function stripDiffPrefix(rawPath) {
  const clean = text(rawPath, '')
  if (!clean || clean === '/dev/null') return ''
  return clean.replace(/^[ab]\//, '')
}

function parseUnifiedPatchToDiffHunks(patchText, fallbackPath = '') {
  if (typeof patchText !== 'string' || !patchText.trim()) return []
  const sections = patchText.includes('diff --git ')
    ? patchText.split(/(?=^diff --git )/m).filter((s) => s.trim() !== '')
    : [patchText]
  const out = []
  for (const section of sections) {
    const lines = section.split(/\r?\n/)
    let oldPath = ''
    let newPath = ''
    let isNewFile = false
    let inHunk = false
    let sawHunkHeader = false
    const oldLines = []
    const newLines = []

    for (const line of lines) {
      if (line.startsWith('diff --git ')) {
        const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
        if (m) {
          oldPath = oldPath || m[1]
          newPath = newPath || m[2]
        }
        continue
      }
      if (line.startsWith('--- ')) {
        const p = line.slice(4).split('\t')[0].trim()
        if (p === '/dev/null') isNewFile = true
        else oldPath = stripDiffPrefix(p) || oldPath
        continue
      }
      if (line.startsWith('+++ ')) {
        const p = line.slice(4).split('\t')[0].trim()
        if (p !== '/dev/null') newPath = stripDiffPrefix(p) || newPath
        continue
      }
      if (line.startsWith('@@ ')) {
        inHunk = true
        sawHunkHeader = true
        continue
      }
      if (!inHunk && sawHunkHeader) continue
      if (line.startsWith('\\ No newline at end of file')) continue
      if (line.startsWith('+')) {
        newLines.push(line.slice(1))
      } else if (line.startsWith('-')) {
        oldLines.push(line.slice(1))
      } else if (inHunk && line.startsWith(' ')) {
        const ctx = line.slice(1)
        oldLines.push(ctx)
        newLines.push(ctx)
      }
    }

    const filePath = newPath || oldPath || stripDiffPrefix(fallbackPath) || text(fallbackPath, '')
    if (!filePath && oldLines.length === 0 && newLines.length === 0) continue
    out.push({
      path: filePath || 'file',
      oldText: isNewFile ? null : oldLines.join('\n'),
      newText: newLines.join('\n'),
    })
  }
  return out
}

/**
 * Normalize ACP / tool-result diff payloads into official DSH `DiffHunk[]`
 * (`[{ path, oldText: string | null, newText: string }]`) so native `<DiffBlock>` renders automatically.
 */
export function normalizeToolResultDiffs(rawDiff, fallbackPath = '') {
  if (!rawDiff) return []
  if (Array.isArray(rawDiff)) {
    const out = []
    for (const item of rawDiff) {
      out.push(...normalizeToolResultDiffs(item, fallbackPath))
    }
    return out
  }
  if (typeof rawDiff === 'string') {
    return parseUnifiedPatchToDiffHunks(rawDiff, fallbackPath)
  }
  if (typeof rawDiff === 'object') {
    const p = text(rawDiff.path ?? rawDiff.filePath ?? rawDiff.file ?? rawDiff.newPath ?? fallbackPath, '')
    if (typeof rawDiff.newText === 'string' || typeof rawDiff.oldText === 'string') {
      return [{
        path: p || 'file',
        oldText: typeof rawDiff.oldText === 'string' ? rawDiff.oldText : null,
        newText: typeof rawDiff.newText === 'string' ? rawDiff.newText : '',
      }]
    }
    if (typeof rawDiff.patch === 'string' && rawDiff.patch.trim()) {
      return parseUnifiedPatchToDiffHunks(rawDiff.patch, p || fallbackPath)
    }
    if (typeof rawDiff.diff === 'string' && rawDiff.diff.trim()) {
      return parseUnifiedPatchToDiffHunks(rawDiff.diff, p || fallbackPath)
    }
  }
  return []
}

function normalizeHistoricalAcpFrame(frame, idx) {
  if (!frame || typeof frame !== 'object') return null
  const kind = text(frame.kind ?? frame.type, '').toLowerCase()
  const role = text(frame.role, '').toLowerCase()
  const id = text(frame.id, `acp-hist:${frame.seq ?? idx}`)
  const at = nowMs(frame.at)

  if (kind === 'user' || kind === 'prompt' || (kind === 'text' && role === 'user')) {
    const content = text(frame.text)
    return content ? { id, at, type: 'user', text: content } : null
  }
  if (kind === 'thinking' || kind === 'reasoning' || kind === 'thought') {
    const content = text(frame.text)
    return content ? { id, at, type: 'reasoning', text: content } : null
  }
  if (kind === 'tool_call') {
    return {
      id,
      at,
      type: 'tool-call',
      callId: text(frame.callId ?? frame.toolCallId ?? frame.id, `call-${idx}`),
      name: text(frame.toolName ?? frame.name, 'tool'),
      arguments: safeJsonString(frame.arguments ?? frame.input ?? (frame.path ? { path: frame.path } : {})),
    }
  }
  if (kind === 'tool_result' || kind === 'tool' || kind === 'diff') {
    const isError = ['failed', 'error', 'cancelled'].includes(text(frame.toolStatus, '').toLowerCase())
    const callId = text(frame.callId ?? frame.toolCallId, `call-${idx}`)
    const name = text(frame.toolName ?? frame.name, kind === 'diff' ? 'diff' : 'tool')
    const fallbackPath = text(frame.path ?? frame.diff?.path, '')
    const rawDiff = frame.diffs ?? frame.diff ?? null
    const diffs = normalizeToolResultDiffs(rawDiff, fallbackPath)
    const meta = (fallbackPath || frame.diff || diffs.length > 0)
      ? {
          name,
          callId,
          ...(fallbackPath ? { path: fallbackPath } : {}),
          ...(frame.diff ? { diff: frame.diff } : {}),
          ...(diffs.length > 0 ? { diffs } : {}),
        }
      : null
    return {
      id,
      at,
      type: 'tool-result',
      callId,
      name,
      text: text(frame.text ?? frame.diff?.patch, `${text(frame.toolName, 'tool')}: ${text(frame.toolStatus, 'completed')}`),
      isError,
      meta,
    }
  }
  if (kind === 'plan') {
    const content = text(frame.text)
    return content ? { id, at, type: 'assistant', text: content } : null
  }
  if (kind === 'text' || kind === 'assistant') {
    const content = text(frame.text)
    if (!content) return null
    if (role === 'system') return { id, at, type: 'assistant', text: content }
    return { id, at, type: 'assistant', text: content }
  }
  return null
}

function formatCompactionText(rawText) {
  const trimmed = text(rawText, '')
  if (!trimmed) return '[上下文压缩]'
  const headerMatch = /^\[\[compaction\|([^\]]+)\]\]\s*([\s\S]*)$/i.exec(trimmed)
  if (headerMatch) {
    const metaParts = headerMatch[1].split('|').map((p) => p.trim()).filter(Boolean)
    const kv = {}
    for (const part of metaParts) {
      const eq = part.indexOf('=')
      if (eq > 0) kv[part.slice(0, eq).trim()] = part.slice(eq + 1).trim()
    }
    const stats = []
    if (kv.before) stats.push(`压缩前 ${kv.before} tokens`)
    else if (kv.in) stats.push(`输入 ${kv.in} tokens`)
    if (kv.out) stats.push(`输出 ${kv.out} tokens`)
    const body = text(headerMatch[2], '')
    const head = stats.length > 0 ? `[上下文压缩] ${stats.join(' · ')}` : '[上下文压缩]'
    return body ? `${head}\n${body.slice(0, 600)}` : head
  }
  return trimmed.startsWith('[上下文压缩]') ? trimmed : `[上下文压缩] ${trimmed.slice(0, 600)}`
}

export function normalizeHerdrFrame(frame, idx) {
  if (!frame || typeof frame !== 'object') return null
  const kind = text(frame.kind ?? frame.type, '').toLowerCase()
  const id = text(frame.id, `herdr-f:${idx}`)
  const at = nowMs(frame.at)
  if (kind === 'session') return null
  if (kind === 'compaction' || kind === 'checkpoint') {
    const raw = text(frame.text ?? frame.summary ?? frame.content, '')
    return { id, at, type: 'compaction', text: formatCompactionText(raw) }
  }
  if (kind === 'user') {
    const content = text(frame.text)
    return content ? { id, at, type: 'user', text: content } : null
  }
  if (kind === 'assistant') {
    const content = text(frame.text)
    return content ? { id, at, type: 'assistant', text: content } : null
  }
  if (kind === 'text') {
    const content = text(frame.text)
    if (!content) return null
    if (frame.role === 'user') return { id, at, type: 'user', text: content }
    if (frame.role === 'assistant') return { id, at, type: 'assistant', text: content }
    if (frame.role === 'system' && /^\[\[compaction\|/i.test(content)) {
      return { id, at, type: 'compaction', text: formatCompactionText(content) }
    }
    return null
  }
  if (kind === 'reasoning' || kind === 'thinking' || kind === 'thought') {
    const content = text(frame.text)
    return content ? { id, at, type: 'reasoning', text: content } : null
  }
  if (kind === 'work') {
    const rows = Array.isArray(frame.rows) ? frame.rows : []
    return { id, at, type: 'work', rows, summary: text(frame.summary, '') }
  }
  if (kind === 'final') {
    return { id, at, type: 'final', text: text(frame.text, ''), reason: text(frame.reason, 'completed') }
  }
  return null
}

export class SessionEventMirror {
  #ctx
  #sessions
  #agents
  #bindingStore
  #acp
  #transcripts
  #home
  #historyDir
  #logger
  #onPermissionRequest
  #onElicitationRequest
  #onModeOrConfigUpdate

  /** @type {Map<string, object>} sessionId -> mirror state */
  #states = new Map()
  /** @type {Map<string, string>} canonical raw ACP id -> sessionId */
  #acpRawToSessionId = new Map()
  /** @type {Map<string, object>} sessionId -> FleetBridgedAgent */
  #boundAgents = new Map()
  /** @type {Array<() => void>} */
  #unsubscribers = []
  #acpStreamBound = false
  #disposed = false

  constructor({
    ctx = null,
    sessions = null,
    agents = null,
    bindingStore = null,
    acp = null,
    transcripts = defaultTranscripts,
    home,
    historyDir = null,
    logger = null,
    onPermissionRequest = null,
    onElicitationRequest = null,
    onModeOrConfigUpdate = null,
  } = {}) {
    this.#ctx = ctx
    this.#sessions = sessions
    this.#agents = agents
    this.#bindingStore = bindingStore
    this.#acp = acp
    this.#transcripts = transcripts
    this.#home = home
    this.#historyDir = historyDir ?? acp?.historyDir ?? null
    this.#logger = logger
    this.#onPermissionRequest = typeof onPermissionRequest === 'function' ? onPermissionRequest : null
    this.#onElicitationRequest = typeof onElicitationRequest === 'function' ? onElicitationRequest : null
    this.#onModeOrConfigUpdate = typeof onModeOrConfigUpdate === 'function' ? onModeOrConfigUpdate : null
    this.#bindAcpStream()
  }

  /**
   * Update lazily-injected host services.
   */
  setHostServices({ ctx, sessions, agents } = {}) {
    if (ctx !== undefined) this.#ctx = ctx
    if (sessions !== undefined) this.#sessions = sessions
    if (agents !== undefined) this.#agents = agents
  }

  /**
   * Bind a live `FleetBridgedAgent` instance so live stream frames & callbacks route to it.
   */
  attachAgent(sessionId, agent) {
    if (!sessionId) return
    if (agent) this.#boundAgents.set(String(sessionId), agent)
    else this.#boundAgents.delete(String(sessionId))
  }

  detachSession(sessionId) {
    const id = String(sessionId ?? '')
    this.#boundAgents.delete(id)
    const state = this.#states.get(id)
    if (state?.rawKey) {
      this.#acpRawToSessionId.delete(state.rawKey)
    }
    this.#states.delete(id)
  }

  /**
   * Make a session known to the live stream router without seeding or backfilling anything. A read-only copy that is
   * upgraded to a live one needs this: its agent starts answering before the next reconcile would have bound it.
   */
  async bindSession(sessionId, { session = null, binding = null } = {}) {
    if (this.#disposed || !sessionId) return false
    const state = await this.#ensureState(String(sessionId), session, binding)
    if (binding?.runtime === 'acp' && binding.paneId) {
      const key = canonicalAcpKey(binding.paneId)
      if (key) {
        state.rawKey = key
        this.#acpRawToSessionId.set(key, String(sessionId))
      }
    }
    return Boolean(state.session)
  }

  /** Push a binding patch to the live agent (and the cached state) without waiting for the next reconcile. */
  refreshAgentBinding(sessionId, patch = {}) {
    const id = String(sessionId ?? '')
    if (!id || !patch || typeof patch !== 'object') return false
    const state = this.#states.get(id)
    if (state) state.binding = { ...state.binding, ...patch }
    const agent = this.#boundAgents.get(id) ?? this.#agents?.get?.(id) ?? null
    if (typeof agent?.updateBinding !== 'function') return false
    try {
      agent.updateBinding(patch)
      return true
    } catch {
      return false
    }
  }

  /**
   * Apply a session title if it outranks the current one (see `decideSessionTitle`): persist it on the binding first,
   * then append `session/title` so the reverse rename sync sees a title that already equals the binding and does not
   * mistake it for a user rename.
   */
  async applySessionTitle(sessionId, { title, source = 'engine', session = null, binding = null } = {}) {
    const id = String(sessionId ?? '')
    if (this.#disposed || !id) return { applied: false }
    const state = await this.#ensureState(id, session, binding)
    const entity = session ?? state.session
    // The binding store is authoritative: a user rename lands there through the reverse sync, not in `state`.
    let currentBinding = state.binding
    if (typeof this.#bindingStore?.get === 'function') {
      try {
        const stored = await this.#bindingStore.get(id)
        if (stored) currentBinding = { ...state.binding, ...stored }
      } catch { /* fall back to the cached state */ }
    }
    const decision = decideSessionTitle(
      { title: currentBinding?.title, source: currentBinding?.titleSource },
      { title, source },
    )
    if (!decision.changed) return { applied: false, title: decision.title, source: decision.source }
    const nextTitle = decision.title.slice(0, MAX_TITLE_CHARS)
    state.binding = { ...state.binding, title: nextTitle, titleSource: decision.source }
    if (typeof this.#bindingStore?.update === 'function') {
      try {
        await this.#bindingStore.update(id, { title: nextTitle, titleSource: decision.source, updatedAt: Date.now() })
      } catch { /* a title is cosmetic; never fail the turn over it */ }
    }
    const agent = this.#boundAgents.get(id) ?? this.#agents?.get?.(id) ?? null
    try { agent?.updateBinding?.({ title: nextTitle, titleSource: decision.source }) } catch { /* optional */ }
    if (entity && decision.titleChanged) {
      await this.#safeAppend(entity, 'session/title', {
        title: nextTitle,
        messageSeqs: [],
        source: { kind: 'user' },
      })
    }
    return { applied: true, title: nextTitle, source: decision.source }
  }

  /**
   * Record that the ACP process is gone in a way the user should hear about: it exited mid-turn, or the last send
   * failed. An idle exit is deliberately NOT recorded: the next send restarts the agent, so there is nothing to say.
   */
  async markDisconnected(sessionId, { kind = 'exited-while-running', message = '' } = {}) {
    const id = String(sessionId ?? '')
    const state = this.#states.get(id)
    if (this.#disposed || !id || !state) return false
    if (state.binding?.disconnect) return false
    const disconnect = { kind, at: Date.now(), ...(text(message) ? { message: text(message).slice(0, 240) } : {}) }
    state.binding = { ...state.binding, disconnect }
    if (typeof this.#bindingStore?.update === 'function') {
      try { await this.#bindingStore.update(id, { disconnect }) } catch { /* best effort */ }
    }
    this.refreshAgentBinding(id, { disconnect })
    return true
  }

  async clearDisconnected(sessionId) {
    const id = String(sessionId ?? '')
    const state = this.#states.get(id)
    if (this.#disposed || !id || !state?.binding?.disconnect) return false
    state.binding = { ...state.binding, disconnect: null }
    if (typeof this.#bindingStore?.update === 'function') {
      try { await this.#bindingStore.update(id, { disconnect: null }) } catch { /* best effort */ }
    }
    this.refreshAgentBinding(id, { disconnect: null })
    return true
  }

  /** The first user message names a session that still carries only an engine label. */
  async #titleFromFirstUserText(state, userText) {
    const derived = deriveTitleFromUserText(userText)
    if (!derived || !state?.session) return
    try {
      await this.applySessionTitle(state.sessionId, { title: derived, source: 'first-message' })
    } catch { /* cosmetic */ }
  }

  /**
   * Seed an empty bridged session or backfill real history into a brand-new or legacy empty-shell
   * `fleet-*` session. Restores persisted `mirrorWatermark` from `bindingStore` for restart safety.
   */
  async ensureSessionMirrored({
    session,
    binding,
    title = '',
    item = null,
    seedModelSelection = true,
    runtimeMeta = null,
  } = {}) {
    if (this.#disposed || !session || !binding?.sessionId) return { mirroredCount: 0, seededEmpty: false }
    const sessionId = String(binding.sessionId)
    const state = await this.#ensureState(sessionId, session, binding)
    state.session = session
    state.binding = { ...state.binding, ...binding }
    if (binding.runtime === 'acp' && binding.paneId) {
      const key = canonicalAcpKey(binding.paneId)
      if (key) {
        state.rawKey = key
        this.#acpRawToSessionId.set(key, sessionId)
      }
    }

    const inspection = inspectSessionEvents(session)
    const cleanTitle = text(title || binding.title, '')
    const defaultSel = resolveDefaultModelForBinding(binding, runtimeMeta)

    // Ensure session/title and optional model/selection exist without duplicating.
    const ensureMetadataEvents = async () => {
      const current = inspectSessionEvents(session)
      if (cleanTitle && !current.hasTitle) {
        await this.#safeAppend(session, 'session/title', {
          title: cleanTitle.slice(0, MAX_TITLE_CHARS),
          messageSeqs: [],
          source: { kind: 'user' },
        })
      }
      if (seedModelSelection && !current.hasModelSelection && defaultSel.provider && defaultSel.model) {
        await this.#safeAppend(session, 'model/selection', {
          provider: defaultSel.provider,
          model: defaultSel.model,
        })
      }
    }

    // Mirror real ACP history first (V25: Herdr panes never mirror into DSH sessions).
    let mirroredCount = 0
    if (binding.runtime === 'acp') {
      mirroredCount = await this.syncAcpHistory(sessionId, { session, binding })
    }

    const after = inspectSessionEvents(session)
    let seededEmpty = false
    if (!after.hasMessages && !after.hasTurnStart) {
      // Brand-new 0-message bridged session: emit ONLY turn/start { turn: 0 } (NEVER turn/end!).
      await this.#safeAppend(session, 'turn/start', { turn: 0 })
      state.openTurn = 0
      state.turn = 0
      state.placeholderOpenTurn = true
      seededEmpty = true
    } else if (!after.hasMessages && after.openTurn === 0 && after.hasTurnStart) {
      state.openTurn = 0
      state.turn = 0
      state.placeholderOpenTurn = true
    }
    await ensureMetadataEvents()

    return { mirroredCount, seededEmpty }
  }

  /**
   * Commit a local user prompt sent from DSH's default InputBar into the Session log,
   * recording its fingerprint so an immediate ACP/Herdr echo is NOT duplicated.
   */
  async recordLocalUserPrompt(sessionId, userMessage, { openStep = true } = {}) {
    const state = this.#states.get(String(sessionId))
    if (!state?.session) return null
    const session = state.session
    const inspection = inspectSessionEvents(session)

    let turn
    if (state.placeholderOpenTurn && inspection.openTurn === 0 && !inspection.hasMessages) {
      turn = 0
      state.placeholderOpenTurn = false
      state.openTurn = 0
    } else {
      if (inspection.openStep !== null) {
        await this.#safeAppend(session, 'step/end', { turn: inspection.openTurn ?? state.turn, step: inspection.openStep })
      }
      if (inspection.openTurn !== null) {
        await this.#safeAppend(session, 'turn/end', { turn: inspection.openTurn, reason: { kind: 'completed' } })
      }
      turn = Math.max(state.turn + 1, inspection.lastTurn + 1, 0)
      await this.#safeAppend(session, 'turn/start', { turn })
      state.openTurn = turn
      state.turn = turn
    }

    const msg = userMessage && typeof userMessage === 'object'
      ? {
          id: text(userMessage.id, makeId('msg')),
          role: 'user',
          content: Array.isArray(userMessage.content) ? userMessage.content : [{ type: 'text', text: String(userMessage.text ?? '') }],
          source: userMessage.source && typeof userMessage.source === 'object' ? userMessage.source : { kind: 'user' },
        }
      : {
          id: makeId('msg'),
          role: 'user',
          content: [{ type: 'text', text: String(userMessage ?? '') }],
          source: { kind: 'user' },
        }

    const promptText = msg.content
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (promptText) {
      state.recentLocalPrompts.push(promptText)
      if (state.recentLocalPrompts.length > MAX_RECENT_LOCAL_PROMPTS) {
        state.recentLocalPrompts.shift()
      }
    }

    const seq = await this.#safeAppend(session, 'user/message', msg, { surfaceOp: 'append' })
    state.step = 0
    if (openStep) {
      await this.#safeAppend(session, 'step/start', { turn, step: 0 })
      state.openStep = 0
    }
    state.watermark.turn = state.turn
    state.watermark.step = state.step
    await this.#persistWatermark(state)
    // Cosmetic, so never on the prompt's critical path: the agent must not wait for a title.
    if (promptText && inspection.userCount === 0) void this.#titleFromFirstUserText(state, promptText)
    return { turn, step: 0, seq, messageId: msg.id }
  }

  /**
   * Close an open turn cleanly (used on local cancellation or prompt failure).
   */
  async closeOpenTurn(sessionId, reason = { kind: 'completed' }) {
    const state = this.#states.get(String(sessionId))
    if (!state?.session) return
    const session = state.session
    const normalizedReason = normalizeTurnEndReason(reason)

    if (state.activeStream) {
      await this.#finalizeActiveStream(state, {
        interrupted: normalizedReason.kind !== 'completed',
        reason: normalizedReason,
      })
    }

    const inspection = inspectSessionEvents(session)
    if (inspection.openTurn === null) {
      state.openTurn = null
      state.openStep = null
      return
    }
    if (state.placeholderOpenTurn && !inspection.hasMessages) {
      // Never close an empty placeholder turn 0.
      return
    }
    if (inspection.openStep !== null) {
      await this.#safeAppend(session, 'step/end', { turn: inspection.openTurn, step: inspection.openStep })
    }
    await this.#safeAppend(session, 'turn/end', { turn: inspection.openTurn, reason: normalizedReason })
    state.openTurn = null
    state.openStep = null
    state.placeholderOpenTurn = false
    state.watermark.turn = state.turn
    state.watermark.step = state.step
    await this.#persistWatermark(state)
  }

  /**
   * Mirror persisted / buffered ACP history frames for a bridged ACP session idempotently.
   */
  async syncAcpHistory(sessionId, { session = null, binding = null, frames = null } = {}) {
    const state = await this.#ensureState(String(sessionId), session, binding)
    if (!state.session || !state.binding) return 0
    // Never race a live streaming turn: live onStreamEvent is authoritative while a turn is open.
    if (state.activeStream || (state.openTurn !== null && !state.placeholderOpenTurn)) return 0
    const rawFrames = Array.isArray(frames) ? frames : this.#readAcpFramesForState(state)
    if (!Array.isArray(rawFrames) || rawFrames.length === 0) return 0

    const normalized = []
    for (let i = 0; i < rawFrames.length; i += 1) {
      const item = normalizeHistoricalAcpFrame(rawFrames[i], i)
      if (!item) continue
      if (state.seenFrameIds.has(item.id)) continue
      normalized.push(item)
    }
    if (normalized.length === 0) return 0

    const mirrored = await this.#commitHistoricalItems(state, normalized)
    if (mirrored > 0) {
      state.watermark.lastFrameId = normalized[normalized.length - 1].id
      await this.#persistWatermark(state)
    }
    return mirrored
  }

  /**
   * Import normalized transcript or ACP replay frames into a DSH Session idempotently,
   * using an independent `importWatermark`, yielding the event loop every `yieldEvery` (default 50)
   * events, and never inserting fake `turn/start` placeholders.
   */
  async importTranscriptFrames(
    sessionId,
    frames = [],
    {
      session = null,
      binding = null,
      cursorEnd = null,
      persistWatermark = true,
      useImportWatermark = true,
      yieldEvery = 50,
      onProgress = null,
    } = {},
  ) {
    const state = await this.#ensureState(String(sessionId), session, binding)
    if (!state.session || !state.binding) return { mirroredCount: 0, lastFrameId: null, importWatermark: null }
    if (!Array.isArray(frames) || frames.length === 0) {
      return { mirroredCount: 0, lastFrameId: state.importWatermark?.lastFrameId ?? null, importWatermark: state.importWatermark ?? null }
    }

    const items = []
    for (let i = 0; i < frames.length; i += 1) {
      const raw = frames[i]
      const item = normalizeHerdrFrame(raw, i) ?? normalizeHistoricalAcpFrame(raw, i)
      if (!item) continue
      if (state.seenFrameIds.has(item.id)) continue
      items.push(item)
    }

    const chunkSize = Number.isInteger(yieldEvery) && yieldEvery > 0 ? yieldEvery : 50
    // Progress is reported in frames AND in turns: a user sees "120 / 200 turns", not "3,412 frames".
    const turnsTotal = items.reduce((n, item) => n + (item.type === 'user' ? 1 : 0), 0)
    let turnsDone = 0
    let mirroredCount = 0
    for (let offset = 0; offset < items.length; offset += chunkSize) {
      const chunk = items.slice(offset, offset + chunkSize)
      mirroredCount += await this.#commitHistoricalItems(state, chunk)
      turnsDone += chunk.reduce((n, item) => n + (item.type === 'user' ? 1 : 0), 0)
      if (typeof onProgress === 'function') {
        try {
          onProgress({
            processed: Math.min(offset + chunk.length, items.length),
            total: items.length,
            mirroredCount,
            turnsDone,
            turnsTotal,
          })
        } catch { /* ignore progress callback error */ }
      }
      if (offset + chunkSize < items.length) {
        await new Promise((resolve) => setImmediate(resolve))
      }
    }

    const nextCursor = text(cursorEnd, '')
    const lastFrameId = items.length > 0 ? items[items.length - 1].id : (state.importWatermark?.lastFrameId ?? null)
    const nextImportWatermark = {
      lastFrameId: lastFrameId ?? null,
      transcriptCursor: nextCursor || (state.importWatermark?.transcriptCursor ?? null),
      importedCount: (state.importWatermark?.importedCount ?? 0) + mirroredCount,
      mirroredFrameIds: [...state.seenFrameIds].slice(-MAX_REMEMBERED_FRAME_IDS),
      updatedAt: Date.now(),
    }
    state.importWatermark = nextImportWatermark

    let watermarkChanged = mirroredCount > 0
    if (nextCursor && nextCursor !== state.watermark.transcriptCursor) {
      state.watermark.transcriptCursor = nextCursor
      watermarkChanged = true
    }
    if (lastFrameId) {
      state.watermark.lastFrameId = lastFrameId
      watermarkChanged = true
    }
    if (persistWatermark && watermarkChanged) {
      if (useImportWatermark && typeof this.#bindingStore?.update === 'function') {
        try {
          await Promise.resolve(this.#bindingStore.update(state.sessionId, { importWatermark: nextImportWatermark }))
        } catch { /* best-effort importWatermark persistence */ }
      }
      await this.#persistWatermark(state)
    }
    return { mirroredCount, lastFrameId, importWatermark: nextImportWatermark }
  }

  /**
   * Handle one live normalized ACP stream event (from `acp.onStreamEvent(...)`).
   * Public so tests and callers can also feed stream events directly.
   */
  async handleAcpStreamEvent(event) {
    if (this.#disposed || !event || typeof event !== 'object') return
    const type = text(event.type)
    if (!type) return

    const sessionId = this.#resolveSessionIdForAcpEvent(event)
    if (!sessionId) return
    const state = this.#states.get(sessionId)
    if (!state?.session) return

    // Serialize per-session stream events FIFO so fast back-to-back deltas and turn-end never reorder.
    const prev = state.streamQueue ?? Promise.resolve()
    const next = prev.catch(() => {}).then(() => this.#processAcpStreamEvent(state, sessionId, event, type))
    state.streamQueue = next
    return next
  }

  async #processAcpStreamEvent(state, sessionId, event, type) {
    if (this.#disposed || !state?.session) return
    const agent = this.#boundAgents.get(sessionId) ?? this.#agents?.get?.(sessionId) ?? null
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    const ts = nowMs(event.timestamp)

    if (type === 'permission-request') {
      const req = { sessionId, rawSessionId: event.rawSessionId ?? state.binding?.paneId, ...data }
      if (typeof agent?.handleAcpPermissionRequest === 'function') {
        void Promise.resolve(agent.handleAcpPermissionRequest(req)).catch(() => {})
      } else if (this.#onPermissionRequest) {
        void Promise.resolve(this.#onPermissionRequest(req)).catch(() => {})
      }
      return
    }

    if (type === 'elicitation-request') {
      const req = { sessionId, rawSessionId: event.rawSessionId ?? state.binding?.paneId, ...data }
      if (typeof agent?.handleAcpElicitationRequest === 'function') {
        void Promise.resolve(agent.handleAcpElicitationRequest(req)).catch(() => {})
      } else if (this.#onElicitationRequest) {
        void Promise.resolve(this.#onElicitationRequest(req)).catch(() => {})
      }
      return
    }

    if (type === 'elicitation-resolved') {
      if (data.requestId !== undefined && data.requestId !== null && typeof agent?.markElicitationResolved === 'function') {
        try { agent.markElicitationResolved(data.requestId) } catch { /* ignore */ }
      }
      return
    }

    if (type === 'mode-update' || type === 'config-update') {
      const update = { sessionId, rawSessionId: event.rawSessionId ?? state.binding?.paneId, type, ...data }
      if (typeof agent?.handleAcpModeOrConfigUpdate === 'function') {
        void Promise.resolve(agent.handleAcpModeOrConfigUpdate(update)).catch(() => {})
      } else if (this.#onModeOrConfigUpdate) {
        void Promise.resolve(this.#onModeOrConfigUpdate(update)).catch(() => {})
      }
      return
    }

    if (type === 'status') {
      const rawStatus = text(data.status).toLowerCase()
      if (rawStatus === 'working' || rawStatus === 'running') {
        agent?.setStatus?.('running')
      } else if (rawStatus === 'idle' || rawStatus === 'done' || rawStatus === 'stopped') {
        agent?.setStatus?.('idle')
      }
      if (rawStatus === 'stopped') {
        // Quiet idle: a process that exits between turns is simply restarted by the next send, so only an exit
        // that interrupts a running turn is worth telling the user about.
        const previous = text(data.previousStatus).toLowerCase()
        const wasRunning = previous === 'working' || previous === 'running' || previous === 'blocked'
          || (state.openTurn !== null && !state.placeholderOpenTurn)
        if (wasRunning) await this.markDisconnected(sessionId, { kind: 'exited-while-running' })
      } else if (rawStatus) {
        await this.clearDisconnected(sessionId)
      }
      return
    }

    if (type === 'session-info') {
      await this.applySessionTitle(sessionId, { title: data.title, source: 'agent' })
      return
    }

    if (type === 'turn-start') {
      await this.clearDisconnected(sessionId)
      await this.#ensureLiveTurnOpen(state)
      agent?.setStatus?.('running')
      return
    }

    if (type === 'user-message') {
      const contentText = text(data.text)
      if (!contentText) return
      const frameId = text(data.id ?? event.id, '')
      if (frameId && state.seenFrameIds.has(frameId)) return
      const localIdx = state.recentLocalPrompts.indexOf(contentText)
      if (localIdx !== -1) {
        state.recentLocalPrompts.splice(localIdx, 1)
        if (frameId) this.#rememberFrameId(state, frameId)
        return
      }
      const isFirstUserMessage = inspectSessionEvents(state.session).userCount === 0
      await this.#ensureLiveTurnOpen(state, { openStep: false })
      await this.#safeAppend(state.session, 'user/message', {
        id: makeId('msg'),
        role: 'user',
        content: [{ type: 'text', text: contentText }],
        source: { kind: 'user' },
      }, { surfaceOp: 'append' })
      await this.#ensureLiveStepOpen(state)
      if (frameId) {
        this.#rememberFrameId(state, frameId)
        state.watermark.lastFrameId = frameId
      }
      await this.#persistWatermark(state)
      if (isFirstUserMessage) await this.#titleFromFirstUserText(state, contentText)
      return
    }

    if (type === 'reasoning-delta' || type === 'text-delta') {
      const deltaText = typeof data.text === 'string' ? data.text : ''
      if (!deltaText) return
      await this.#ensureLiveTurnOpen(state)
      await this.#ensureLiveStepOpen(state)
      agent?.setStatus?.('running')
      const blockType = type === 'reasoning-delta' ? 'reasoning' : 'text'
      this.#pushLiveDelta(state, agent, blockType, deltaText, ts)
      return
    }

    if (type === 'tool-call') {
      await this.#ensureLiveTurnOpen(state)
      await this.#ensureLiveStepOpen(state)
      agent?.setStatus?.('running')
      const callId = text(data.callId ?? data.toolCallId ?? data.id, makeId('call'))
      const name = text(data.name ?? data.toolName ?? data.title, 'tool')
      const argsJson = safeJsonString(data.arguments ?? data.input ?? data.rawInput ?? (data.path ? { path: data.path } : {}))
      const frameId = text(data.frameId ?? data.id, `acp-tc:${callId}`)
      if (state.seenFrameIds.has(frameId)) return

      // Close any open streaming text/reasoning block before tool call.
      this.#closeCurrentLiveBlock(state, agent, ts)
      if (state.activeStream) {
        const blockIndex = state.activeStream.nextBlockIndex
        state.activeStream.nextBlockIndex += 1
        this.#emitLiveChunk(state, agent, { type: 'block-start', index: blockIndex, blockType: 'tool-call' }, ts)
        this.#emitLiveChunk(state, agent, { type: 'tool-call-delta', index: blockIndex, id: callId, name, argumentsDelta: argsJson }, ts)
        const block = { type: 'tool-call', id: callId, name, arguments: argsJson }
        this.#emitLiveChunk(state, agent, { type: 'block-end', index: blockIndex, block }, ts)
        state.activeStream.blocks.push(block)
      }

      await this.#safeAppend(state.session, 'tool/call', {
        turn: state.openTurn ?? state.turn,
        step: state.openStep ?? state.step,
        callId,
        name,
        arguments: argsJson,
      })
      this.#rememberFrameId(state, frameId)
      state.watermark.lastFrameId = frameId
      await this.#persistWatermark(state)
      return
    }

    if (type === 'tool-result') {
      await this.#ensureLiveTurnOpen(state)
      await this.#ensureLiveStepOpen(state)
      const callId = text(data.callId ?? data.toolCallId ?? data.id, makeId('call'))
      const name = text(data.name ?? data.toolName, 'tool')
      const resultText = text(data.text ?? data.output, `${name}: ${text(data.toolStatus ?? data.status, 'completed')}`)
      const isError = data.isError === true || ['failed', 'error', 'cancelled'].includes(text(data.toolStatus ?? data.status, '').toLowerCase())
      const frameId = text(data.frameId ?? data.id, `acp-tr:${callId}`)
      if (state.seenFrameIds.has(frameId)) return

      const fallbackPath = text(data.path ?? data.meta?.path ?? data.diff?.path, '')
      const rawDiff = data.diffs ?? data.meta?.diffs ?? data.diff ?? data.meta?.diff ?? null
      const diffs = normalizeToolResultDiffs(rawDiff, fallbackPath)
      const baseMeta = data.meta && typeof data.meta === 'object'
        ? { name, callId, ...data.meta }
        : { name, callId, ...(fallbackPath ? { path: fallbackPath } : {}), ...(data.diff ? { diff: data.diff } : {}) }
      const meta = {
        ...baseMeta,
        ...(fallbackPath && !baseMeta.path ? { path: fallbackPath } : {}),
        ...(data.diff && !baseMeta.diff ? { diff: data.diff } : {}),
        ...(diffs.length > 0 ? { diffs } : {}),
      }
      await this.#safeAppend(state.session, 'tool/result', {
        turn: state.openTurn ?? state.turn,
        step: state.openStep ?? state.step,
        message: {
          id: makeId('msg'),
          role: 'tool',
          toolCallId: callId,
          source: { kind: 'tool', callId },
          content: [{ type: 'text', text: resultText }],
          ...(isError ? { isError: true } : {}),
        },
        meta,
      }, { surfaceOp: 'append' })
      this.#rememberFrameId(state, frameId)
      state.watermark.lastFrameId = frameId
      await this.#persistWatermark(state)
      return
    }

    if (type === 'plan-update') {
      const planText = text(data.text)
      if (planText) {
        await this.#ensureLiveTurnOpen(state)
        await this.#ensureLiveStepOpen(state)
        this.#pushLiveDelta(state, agent, 'text', `\n${planText}\n`, ts)
      }
      return
    }

    if (type === 'turn-end') {
      const reason = normalizeTurnEndReason(data.reason ?? data.stopReason ?? data)
      const usage = normalizeUsage(data.usage)
      await this.#finalizeActiveStream(state, {
        agent,
        usage,
        interrupted: reason.kind !== 'completed',
        reason,
        time: ts,
      })
      const inspection = inspectSessionEvents(state.session)
      if (inspection.openStep !== null) {
        await this.#safeAppend(state.session, 'step/end', { turn: inspection.openTurn ?? state.turn, step: inspection.openStep })
      }
      if (inspection.openTurn !== null && !(state.placeholderOpenTurn && !inspection.hasMessages)) {
        await this.#safeAppend(state.session, 'turn/end', { turn: inspection.openTurn, reason })
      }
      state.openTurn = null
      state.openStep = null
      state.placeholderOpenTurn = false
      state.watermark.turn = state.turn
      state.watermark.step = state.step
      this.#markCurrentAcpFramesSeen(state)
      await this.#persistWatermark(state)
      agent?.setStatus?.('idle')
      return
    }

    if (type === 'error') {
      const message = text(data.message ?? data.error, 'ACP execution error')
      const reason = { kind: 'error', error: { message, code: text(data.code, 'ACP_ERROR') } }
      // The pending prompt is rejected with `herdr-offline` when the process dies under it.
      if (text(data.reason).toLowerCase() === 'herdr-offline') {
        await this.markDisconnected(sessionId, { kind: 'exited-while-running', message })
      }
      await this.#finalizeActiveStream(state, { agent, interrupted: true, reason, time: ts })
      const inspection = inspectSessionEvents(state.session)
      if (inspection.openStep !== null) {
        await this.#safeAppend(state.session, 'step/end', { turn: inspection.openTurn ?? state.turn, step: inspection.openStep })
      }
      if (inspection.openTurn !== null && !(state.placeholderOpenTurn && !inspection.hasMessages)) {
        await this.#safeAppend(state.session, 'turn/end', { turn: inspection.openTurn, reason })
      }
      state.openTurn = null
      state.openStep = null
      state.placeholderOpenTurn = false
      this.#markCurrentAcpFramesSeen(state)
      await this.#persistWatermark(state)
      agent?.setStatus?.('idle')
    }
  }

  getWatermark(sessionId) {
    const state = this.#states.get(String(sessionId))
    if (!state) return null
    return {
      ...state.watermark,
      mirroredFrameIds: [...state.seenFrameIds].slice(-MAX_REMEMBERED_FRAME_IDS),
    }
  }

  dispose() {
    this.#disposed = true
    for (const unsub of this.#unsubscribers.splice(0)) {
      try { unsub() } catch { /* ignore */ }
    }
    this.#states.clear()
    this.#acpRawToSessionId.clear()
    this.#boundAgents.clear()
    this.#acpStreamBound = false
  }

  #bindAcpStream() {
    if (this.#acpStreamBound || !this.#acp) return
    const subscribe = typeof this.#acp.onStreamEvent === 'function'
      ? (fn) => this.#acp.onStreamEvent(fn)
      : (typeof this.#acp.provider?.onStreamEvent === 'function'
        ? (fn) => this.#acp.provider.onStreamEvent(fn)
        : null)
    if (!subscribe) return
    try {
      const unsub = subscribe((event) => {
        void this.handleAcpStreamEvent(event).catch((error) => {
          this.#logger?.warn?.('session-event-mirror: stream event error: %s', String(error?.message ?? error))
        })
      })
      if (typeof unsub === 'function') this.#unsubscribers.push(unsub)
      this.#acpStreamBound = true
    } catch { /* optional hook */ }
  }

  #resolveSessionIdForAcpEvent(event) {
    const candidates = [event.sessionId, event.rawSessionId, event.paneId]
    for (const raw of candidates) {
      if (!raw) continue
      const direct = String(raw)
      if (this.#states.has(direct)) return direct
      const key = canonicalAcpKey(direct)
      if (key && this.#acpRawToSessionId.has(key)) {
        return this.#acpRawToSessionId.get(key)
      }
    }
    return null
  }

  async #ensureState(sessionId, session = null, binding = null) {
    let state = this.#states.get(sessionId)
    if (state) {
      if (session) state.session = session
      if (binding) state.binding = { ...state.binding, ...binding }
      return state
    }

    const stored = binding ?? (typeof this.#bindingStore?.get === 'function'
      ? await this.#bindingStore.get(sessionId).catch(() => null)
      : null)
    const savedWm = stored?.mirrorWatermark && typeof stored.mirrorWatermark === 'object'
      ? stored.mirrorWatermark
      : {}
    const savedImportWm = stored?.importWatermark && typeof stored.importWatermark === 'object'
      ? stored.importWatermark
      : null
    const entity = session ?? (typeof this.#sessions?.get === 'function'
      ? await Promise.resolve(this.#sessions.get(sessionId)).catch(() => null)
      : null)
    const inspection = entity ? inspectSessionEvents(entity) : {
      seq: 0,
      hasMessages: false,
      openTurn: null,
      lastTurn: -1,
      openStep: null,
      lastStep: -1,
    }

    const seenFrameIds = new Set([
      ...(Array.isArray(savedWm.mirroredFrameIds) ? savedWm.mirroredFrameIds.map(String) : []),
      ...(Array.isArray(savedImportWm?.mirroredFrameIds) ? savedImportWm.mirroredFrameIds.map(String) : []),
    ])
    const turn = Math.max(
      Number.isInteger(savedWm.turn) ? savedWm.turn : -1,
      inspection.lastTurn,
    )
    const step = Math.max(
      Number.isInteger(savedWm.step) ? savedWm.step : 0,
      inspection.lastStep >= 0 ? inspection.lastStep : 0,
    )

    state = {
      sessionId,
      session: entity,
      binding: stored ? { ...stored } : { sessionId },
      rawKey: stored?.runtime === 'acp' && stored?.paneId ? canonicalAcpKey(stored.paneId) : null,
      turn,
      step,
      openTurn: inspection.openTurn,
      openStep: inspection.openStep,
      placeholderOpenTurn: inspection.openTurn === 0 && !inspection.hasMessages,
      seenFrameIds,
      recentLocalPrompts: [],
      streamRevision: 0,
      activeStream: null,
      importWatermark: savedImportWm ? { ...savedImportWm } : null,
      watermark: {
        lastFrameId: text(savedWm.lastFrameId, null),
        transcriptCursor: text(savedWm.transcriptCursor, null),
        turn,
        step,
        lastMirroredSeq: Number.isInteger(savedWm.lastMirroredSeq) ? savedWm.lastMirroredSeq : inspection.seq,
      },
    }
    this.#states.set(sessionId, state)
    if (state.rawKey) this.#acpRawToSessionId.set(state.rawKey, sessionId)
    return state
  }

  #rememberFrameId(state, id) {
    if (!id) return
    state.seenFrameIds.add(String(id))
    if (state.seenFrameIds.size > MAX_REMEMBERED_FRAME_IDS * 2) {
      const trimmed = [...state.seenFrameIds].slice(-MAX_REMEMBERED_FRAME_IDS)
      state.seenFrameIds = new Set(trimmed)
    }
  }

  #readAcpFramesForState(state) {
    const rawId = state?.binding?.paneId || stripAcpPrefix(state?.sessionId)
    if (!rawId) return []
    try {
      if (typeof this.#acp?.getSessionFrames === 'function') {
        const res = this.#acp.getSessionFrames(rawId, {
          limit: 200,
          ...(this.#historyDir ? { historyDir: this.#historyDir } : {}),
        })
        if (Array.isArray(res)) return res
      }
      if (typeof this.#acp?.provider?.getSessionFrames === 'function') {
        const res = this.#acp.provider.getSessionFrames(rawId, {
          limit: 200,
          ...(this.#historyDir ? { historyDir: this.#historyDir } : {}),
        })
        if (Array.isArray(res)) return res
      }
      if (this.#historyDir) {
        return readAcpHistory(rawId, 200, { historyDir: this.#historyDir })
      }
    } catch { /* ignore history read errors */ }
    return []
  }

  #markCurrentAcpFramesSeen(state) {
    if (!state || state.binding?.runtime !== 'acp') return
    const rawFrames = this.#readAcpFramesForState(state)
    if (!Array.isArray(rawFrames) || rawFrames.length === 0) return
    let lastId = state.watermark.lastFrameId
    for (let i = 0; i < rawFrames.length; i += 1) {
      const item = normalizeHistoricalAcpFrame(rawFrames[i], i)
      if (!item?.id) continue
      this.#rememberFrameId(state, item.id)
      lastId = item.id
    }
    if (lastId) state.watermark.lastFrameId = lastId
  }

  async #persistWatermark(state) {
    if (!this.#bindingStore || typeof this.#bindingStore.update !== 'function') return
    const seq = typeof state.session?.seq === 'number' ? state.session.seq : state.watermark.lastMirroredSeq
    state.watermark.lastMirroredSeq = seq
    const payload = {
      lastFrameId: state.watermark.lastFrameId,
      transcriptCursor: state.watermark.transcriptCursor,
      turn: state.turn,
      step: state.step,
      lastMirroredSeq: seq,
      mirroredFrameIds: [...state.seenFrameIds].slice(-MAX_REMEMBERED_FRAME_IDS),
    }
    try {
      await this.#bindingStore.update(state.sessionId, { mirrorWatermark: payload })
    } catch { /* isolate persistence errors */ }
  }

  #modelSourceFor(state) {
    const agent = this.#boundAgents.get(state.sessionId) ?? this.#agents?.get?.(state.sessionId) ?? null
    const current = agent?.model?.current?.()
    if (current?.provider && current?.model) {
      return { kind: 'model', provider: current.provider, model: current.model }
    }
    const def = resolveDefaultModelForBinding(state.binding)
    return { kind: 'model', provider: def.provider, model: def.model }
  }

  async #ensureLiveTurnOpen(state, { openStep = true } = {}) {
    const inspection = inspectSessionEvents(state.session)
    if (inspection.openTurn !== null) {
      state.openTurn = inspection.openTurn
      if (state.placeholderOpenTurn && inspection.openTurn === 0) {
        state.placeholderOpenTurn = false
      }
      if (openStep) await this.#ensureLiveStepOpen(state)
      return state.openTurn
    }
    const nextTurn = Math.max(state.turn + 1, inspection.lastTurn + 1, 0)
    await this.#safeAppend(state.session, 'turn/start', { turn: nextTurn })
    state.turn = nextTurn
    state.openTurn = nextTurn
    state.step = 0
    state.openStep = null
    state.placeholderOpenTurn = false
    if (openStep) await this.#ensureLiveStepOpen(state)
    return nextTurn
  }

  async #ensureLiveStepOpen(state) {
    const inspection = inspectSessionEvents(state.session)
    if (inspection.openStep !== null) {
      state.openStep = inspection.openStep
      return state.openStep
    }
    const turn = state.openTurn ?? Math.max(state.turn, 0)
    const step = inspection.lastStep >= 0 ? inspection.lastStep + 1 : 0
    await this.#safeAppend(state.session, 'step/start', { turn, step })
    state.step = step
    state.openStep = step
    return step
  }

  #ensureActiveStream(state, agent) {
    if (state.activeStream) return state.activeStream
    const attemptId = makeId('attempt')
    const turn = state.openTurn ?? Math.max(state.turn, 0)
    const step = state.openStep ?? Math.max(state.step, 0)
    state.streamRevision += 1
    const revision = state.streamRevision
    state.activeStream = {
      attemptId,
      turn,
      step,
      nextChunkIndex: 0,
      nextBlockIndex: 0,
      currentBlock: null,
      blocks: [],
      records: [],
    }
    if (agent) {
      emitAgentEvent(this.#ctx, agent, 'agent/assistant-stream', {
        frame: { type: 'start', attemptId, revision, turn, step },
      }, { agents: this.#agents })
    }
    return state.activeStream
  }

  #emitLiveChunk(state, agent, chunk, time) {
    const stream = this.#ensureActiveStream(state, agent)
    const ts = nowMs(time)
    const index = stream.nextChunkIndex
    stream.nextChunkIndex += 1
    stream.records.push({ type: 'chunk', time: ts, chunk })
    state.streamRevision += 1
    if (agent) {
      emitAgentEvent(this.#ctx, agent, 'agent/assistant-stream', {
        frame: {
          type: 'chunk',
          attemptId: stream.attemptId,
          revision: state.streamRevision,
          index,
          time: ts,
          chunk,
        },
      }, { agents: this.#agents })
    }
  }

  #closeCurrentLiveBlock(state, agent, time) {
    const stream = state.activeStream
    if (!stream?.currentBlock) return
    const cur = stream.currentBlock
    stream.currentBlock = null
    const block = { type: cur.type, text: cur.text }
    stream.blocks.push(block)
    this.#emitLiveChunk(state, agent, { type: 'block-end', index: cur.index, block }, time)
  }

  #pushLiveDelta(state, agent, blockType, deltaText, time) {
    const stream = this.#ensureActiveStream(state, agent)
    if (!stream.currentBlock || stream.currentBlock.type !== blockType) {
      this.#closeCurrentLiveBlock(state, agent, time)
      const index = stream.nextBlockIndex
      stream.nextBlockIndex += 1
      stream.currentBlock = { index, type: blockType, text: '' }
      this.#emitLiveChunk(state, agent, { type: 'block-start', index, blockType }, time)
    }
    stream.currentBlock.text += deltaText
    const chunkType = blockType === 'reasoning' ? 'reasoning-delta' : 'text-delta'
    this.#emitLiveChunk(state, agent, { type: chunkType, index: stream.currentBlock.index, text: deltaText }, time)
  }

  async #finalizeActiveStream(state, {
    agent = null,
    usage = null,
    interrupted = false,
    reason = { kind: 'completed' },
    time = Date.now(),
  } = {}) {
    const stream = state.activeStream
    if (!stream) return null
    const resolvedAgent = agent ?? this.#boundAgents.get(state.sessionId) ?? this.#agents?.get?.(state.sessionId) ?? null
    const ts = nowMs(time)
    this.#closeCurrentLiveBlock(state, resolvedAgent, ts)

    if (usage) {
      this.#emitLiveChunk(state, resolvedAgent, { type: 'usage', usage }, ts)
    }

    const hasBlocks = stream.blocks.length > 0
    const finishReason = reason.kind === 'aborted'
      ? { kind: 'aborted', failure: { message: 'Turn aborted', code: 'ABORTED' } }
      : reason.kind === 'error'
        ? { kind: 'error', failure: reason.error ?? { message: 'Turn error', code: 'ACP_ERROR' } }
        : { kind: 'stop' }
    this.#emitLiveChunk(state, resolvedAgent, { type: 'finish', reason: finishReason }, ts)

    state.activeStream = null

    if (!hasBlocks) {
      state.streamRevision += 1
      if (resolvedAgent) {
        emitAgentEvent(this.#ctx, resolvedAgent, 'agent/assistant-stream', {
          frame: {
            type: 'end',
            attemptId: stream.attemptId,
            revision: state.streamRevision,
            index: stream.nextChunkIndex,
            outcome: { kind: 'abandoned' },
          },
        }, { agents: this.#agents })
      }
      return null
    }

    const seq = await this.#safeAppend(state.session, 'assistant/message', {
      turn: stream.turn,
      step: stream.step,
      message: {
        id: makeId('msg'),
        role: 'assistant',
        content: stream.blocks,
        source: this.#modelSourceFor(state),
      },
      stream: stream.records,
      ...(usage ? { usage } : {}),
      ...(interrupted ? { interrupted: true } : {}),
    }, { surfaceOp: 'append' })

    state.streamRevision += 1
    if (resolvedAgent) {
      emitAgentEvent(this.#ctx, resolvedAgent, 'agent/assistant-stream', {
        frame: {
          type: 'end',
          attemptId: stream.attemptId,
          revision: state.streamRevision,
          index: stream.nextChunkIndex,
          outcome: {
            kind: 'committed',
            eventType: 'assistant/message',
            seq: typeof seq === 'number' ? seq : Math.max(0, (state.session?.seq ?? 1) - 1),
          },
        },
      }, { agents: this.#agents })
    }
    return seq
  }

  /**
   * Translate a batch of historical normalized frames (from ACP JSONL or Herdr transcripts)
   * into well-formed DSH v4 turns: `turn/start` -> `user/message` -> `step/start` ->
   * `tool/call` / `tool/result` -> `assistant/message` -> `step/end` -> `turn/end`.
   */
  async #commitHistoricalItems(state, items) {
    const session = state.session
    const inspection = inspectSessionEvents(session)
    let mirrored = 0

    // Group items into turn buckets cleanly.
    let turnOpen = inspection.openTurn !== null
    let currentTurn = inspection.openTurn ?? Math.max(state.turn, inspection.lastTurn)
    let stepOpen = inspection.openStep !== null
    let currentStep = inspection.openStep ?? 0
    let pendingAssistantBlocks = []
    let pendingTimestamp = Date.now()
    let hasUnclosedWork = false
    let reusingPlaceholderTurn = inspection.openTurn === 0 && !inspection.hasMessages

    const openTurn = async () => {
      if (turnOpen) {
        if (reusingPlaceholderTurn) {
          reusingPlaceholderTurn = false
          state.placeholderOpenTurn = false
        }
        return currentTurn
      }
      currentTurn = Math.max(currentTurn + 1, state.turn + 1, 0)
      await this.#safeAppend(session, 'turn/start', { turn: currentTurn })
      state.turn = currentTurn
      turnOpen = true
      stepOpen = false
      currentStep = 0
      return currentTurn
    }

    const openStep = async () => {
      await openTurn()
      if (stepOpen) return currentStep
      await this.#safeAppend(session, 'step/start', { turn: currentTurn, step: currentStep })
      stepOpen = true
      state.step = currentStep
      return currentStep
    }

    const flushAssistantBlocks = async () => {
      if (pendingAssistantBlocks.length === 0) return
      await openStep()
      const blocks = pendingAssistantBlocks
      pendingAssistantBlocks = []
      const stream = buildAssistantStreamRecords(blocks, { time: pendingTimestamp })
      await this.#safeAppend(session, 'assistant/message', {
        turn: currentTurn,
        step: currentStep,
        message: {
          id: makeId('msg'),
          role: 'assistant',
          content: blocks,
          source: this.#modelSourceFor(state),
        },
        stream,
      }, { surfaceOp: 'append' })
      mirrored += 1
    }

    const closeTurn = async (reason = { kind: 'completed' }) => {
      await flushAssistantBlocks()
      if (!turnOpen) return
      if (stepOpen) {
        await this.#safeAppend(session, 'step/end', { turn: currentTurn, step: currentStep })
        stepOpen = false
      }
      await this.#safeAppend(session, 'turn/end', { turn: currentTurn, reason })
      turnOpen = false
      hasUnclosedWork = false
      reusingPlaceholderTurn = false
      state.placeholderOpenTurn = false
    }

    let firstUserText = ''
    for (const item of items) {
      this.#rememberFrameId(state, item.id)
      pendingTimestamp = item.at

      if (item.type === 'user') {
        const localIdx = state.recentLocalPrompts.indexOf(item.text)
        if (localIdx !== -1) {
          state.recentLocalPrompts.splice(localIdx, 1)
          continue
        }
        if (!firstUserText && inspection.userCount === 0) firstUserText = item.text
        if (turnOpen && !reusingPlaceholderTurn) {
          await closeTurn({ kind: 'completed' })
        }
        await openTurn()
        await this.#safeAppend(session, 'user/message', {
          id: makeId('msg'),
          role: 'user',
          content: [{ type: 'text', text: item.text }],
          source: { kind: 'user' },
        }, { surfaceOp: 'append' })
        mirrored += 1
        await openStep()
        hasUnclosedWork = true
        continue
      }

      if (item.type === 'reasoning') {
        await openStep()
        pendingAssistantBlocks.push({ type: 'reasoning', text: item.text })
        hasUnclosedWork = true
        continue
      }

      if (item.type === 'assistant') {
        await openStep()
        pendingAssistantBlocks.push({ type: 'text', text: item.text })
        hasUnclosedWork = true
        continue
      }

      if (item.type === 'tool-call') {
        await openStep()
        await this.#safeAppend(session, 'tool/call', {
          turn: currentTurn,
          step: currentStep,
          callId: item.callId,
          name: item.name,
          arguments: item.arguments,
        })
        mirrored += 1
        hasUnclosedWork = true
        continue
      }

      if (item.type === 'tool-result') {
        await openStep()
        await this.#safeAppend(session, 'tool/result', {
          turn: currentTurn,
          step: currentStep,
          message: {
            id: makeId('msg'),
            role: 'tool',
            toolCallId: item.callId,
            source: { kind: 'tool', callId: item.callId },
            content: [{ type: 'text', text: item.text }],
            ...(item.isError ? { isError: true } : {}),
          },
          ...(item.meta ? { meta: item.meta } : { meta: { name: item.name, callId: item.callId } }),
        }, { surfaceOp: 'append' })
        mirrored += 1
        hasUnclosedWork = true
        continue
      }

      if (item.type === 'compaction') {
        await openStep()
        pendingAssistantBlocks.push({ type: 'text', text: item.text })
        hasUnclosedWork = true
        continue
      }

      if (item.type === 'work') {
        await openStep()
        for (let r = 0; r < item.rows.length; r += 1) {
          const row = item.rows[r]
          if (!row || typeof row !== 'object') continue
          const callId = text(row.callId ?? row.id, `${item.id}:r${r}`)
          const name = text(row.verb ?? row.name, 'tool')
          const targetObj = text(row.object, '')
          const rowPath = text(row.path ?? row.diff?.path, '')
          const argObj = {
            ...(targetObj ? { target: targetObj } : {}),
            ...(rowPath ? { path: rowPath } : {}),
            ...(row.arguments && typeof row.arguments === 'object' ? row.arguments : {}),
          }
          const argsJson = typeof row.arguments === 'string'
            ? row.arguments
            : safeJsonString(argObj)
          await this.#safeAppend(session, 'tool/call', {
            turn: currentTurn,
            step: currentStep,
            callId,
            name,
            arguments: argsJson,
          })
          const hasOutcome = row.outcome !== null && row.outcome !== undefined
          const hasDetail = typeof row.detail === 'string' && row.detail.trim() !== ''
          const rawDiff = row.diffs ?? row.diff ?? null
          const diffs = normalizeToolResultDiffs(rawDiff, rowPath || targetObj)
          if (hasOutcome || hasDetail || diffs.length > 0) {
            const outcomeStr = hasOutcome ? String(row.outcome).trim().toLowerCase() : 'ok'
            const isError = outcomeStr === 'error' || outcomeStr === 'failed' || row.isError === true
            const detailText = text(row.detail, '')
            const durationSuffix = Number.isFinite(row.ms) && row.ms >= 0 ? ` · ${Math.round(row.ms)}ms` : ''
            const summaryLine = targetObj
              ? `${name} ${targetObj} (${outcomeStr}${durationSuffix})`
              : `${name} (${outcomeStr}${durationSuffix})`
            const resultText = detailText || summaryLine
            const meta = {
              name,
              callId,
              ...(rowPath ? { path: rowPath } : {}),
              ...(Number.isFinite(row.ms) && row.ms >= 0 ? { durationMs: Math.round(row.ms) } : {}),
              ...(row.diff ? { diff: row.diff } : {}),
              ...(diffs.length > 0 ? { diffs } : {}),
            }
            await this.#safeAppend(session, 'tool/result', {
              turn: currentTurn,
              step: currentStep,
              message: {
                id: makeId('msg'),
                role: 'tool',
                toolCallId: callId,
                source: { kind: 'tool', callId },
                content: [{ type: 'text', text: resultText }],
                ...(isError ? { isError: true } : {}),
              },
              meta,
            }, { surfaceOp: 'append' })
          }
          mirrored += 1
        }
        hasUnclosedWork = true
        continue
      }

      if (item.type === 'final') {
        if (item.text) {
          await openStep()
          pendingAssistantBlocks.push({ type: 'text', text: item.text })
        }
        await closeTurn(normalizeTurnEndReason(item.reason))
      }
    }

    // Flush trailing historical assistant content & close completed historical turns.
    if (pendingAssistantBlocks.length > 0 || hasUnclosedWork) {
      await closeTurn({ kind: 'completed' })
    }

    state.openTurn = turnOpen ? currentTurn : null
    state.openStep = stepOpen ? currentStep : null
    state.watermark.turn = state.turn
    state.watermark.step = state.step
    if (firstUserText) await this.#titleFromFirstUserText(state, firstUserText)
    return mirrored
  }

  async #safeAppend(session, type, data, opts) {
    if (typeof session?.append !== 'function') return null
    try {
      const result = opts !== undefined
        ? await session.append(type, data, opts)
        : await session.append(type, data)
      if (typeof result === 'number') return result
      if (typeof result?.seq === 'number') return result.seq
      return typeof session.seq === 'number' ? Math.max(0, session.seq - 1) : 0
    } catch (error) {
      this.#logger?.warn?.('session-event-mirror: append(%s) failed: %s', type, String(error?.message ?? error))
      return null
    }
  }
}

export function createSessionEventMirror(options = {}) {
  return new SessionEventMirror(options)
}

/**
 * Standalone transcript-frame import helper for Phase 2 ACP history import pipeline.
 */
export async function importTranscriptFrames({
  mirror = null,
  sessionId,
  session = null,
  binding = null,
  frames = [],
  cursorEnd = null,
  bindingStore = null,
  persistWatermark = true,
  useImportWatermark = true,
  yieldEvery = 50,
  onProgress = null,
  logger = null,
} = {}) {
  const targetMirror = mirror ?? new SessionEventMirror({ bindingStore, logger })
  return await targetMirror.importTranscriptFrames(sessionId, frames, {
    session,
    binding,
    cursorEnd,
    persistWatermark,
    useImportWatermark,
    yieldEvery,
    onProgress,
  })
}
