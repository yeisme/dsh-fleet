/**
 * DshNativeProvider: Unified Host Data Plane provider for native DSH 0.2.2-rc.5 agents & sessions.
 *
 * Responsibilities:
 *  - Safely discovers live DSH native agents (`ctx.agents`) and recent active non-blank native
 *    sessions (`ctx.sessions`) while strictly adhering to Cordis strict-inject rules (never reads
 *    `ctx.<service>` directly without `safeProp` + `ctx.inject([...], ...)`).
 *  - Enforces ZERO double counting: skips all bridged Fleet sessions (`fleet-*`, `fleet-herdr-*`,
 *    `fleet-acp-*`, or any session carrying `meta?.fleetRuntime`).
 *  - Detects subagent hierarchies (`session.header`, `ctx.subagents`), team membership & writeScopes
 *    (`ctx.agentTeams`, `team/mode`, `team/task/*`), pending approvals (`approval/asked` minus
 *    `approval/decided`), and real per-session metrics from `session.snapshotEvents()`.
 *  - Exposes standard ProviderRegistry surface (`listPanes`, `onChange`, `act`, `frames`, `screen`,
 *    `listApprovals`, `getSessionEvents`, `start`, `stop`, `dispose`).
 *  - Zero external dependencies; never violates `shell: false`.
 */
import path from 'node:path'
import { FleetError } from '../errors.js'
import { isStalled } from '../attention.js'
import { AGENT_NAME, clipText, NO_CHECKS } from '../model.js'
import { POLICIES, writability } from '../writability.js'
import { classifyToolName, emptyToolMix, estimateContextWindow } from '../pane-metrics.js'
import { namespacePaneId } from './registry.js'

const DEFAULT_MAX_RECENT_SESSIONS = 40
const DEFAULT_RECENT_WINDOW_MS = 24 * 60 * 60 * 1000
const DEFAULT_DEBOUNCE_MS = 150
const DEFAULT_LIMIT = 80
const MAX_LIMIT = 200
const ID_MAX = 64
const MAX_EVENT_CACHE = 256

const UNSAFE_TEXT_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/
const SUPPORTED_VERBS = new Set(['prompt', 'interrupt', 'cancel', 'answer'])
const CONTENT_EVENT_TYPES = new Set([
  'user/message',
  'assistant/message',
  'tool/call',
  'tool/result',
  'approval/asked',
])
const INACTIVE_TASK_STATUSES = new Set(['completed', 'done', 'cancelled', 'canceled', 'closed'])

const REFERENCE_PRICING_PER_1M = Object.freeze({
  claude: Object.freeze({ input: 3.0, cacheRead: 0.3, output: 15.0 }),
  codex: Object.freeze({ input: 2.5, cacheRead: 0.25, output: 10.0 }),
  gemini: Object.freeze({ input: 1.25, cacheRead: 0.125, output: 10.0 }),
  deepseek: Object.freeze({ input: 0.55, cacheRead: 0.07, output: 2.19 }),
  default: Object.freeze({ input: 0.55, cacheRead: 0.07, output: 2.19 }),
})

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

/**
 * Cordis strict-inject guard: reading an un-injected property on `ctx` throws
 * `cannot get property "<name>" without inject`. Always read optional properties via `safeProp`.
 */
export function safeProp(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return null
  try {
    const val = obj[key]
    return val === undefined ? null : val
  } catch {
    return null
  }
}

/**
 * Return true if `id` belongs to a Fleet-bridged DSH session (`fleet-*`, `fleet-herdr-*`, `fleet-acp-*`).
 * Used to guarantee ZERO double counting between `DshNativeProvider` and Herdr/ACP providers.
 */
export function isFleetBridgedSessionId(id) {
  if (typeof id !== 'string') return false
  const trimmed = id.trim()
  if (trimmed === '') return false
  const bare = trimmed.startsWith('dsh:') ? trimmed.slice(4) : trimmed
  return bare.toLowerCase().startsWith('fleet-')
}

function isBridgedSessionOrAgent(sessionId, session = null, agent = null) {
  if (isFleetBridgedSessionId(sessionId)) return true
  const meta = safeProp(session, 'meta')
  if (safeProp(meta, 'fleetRuntime')) return true
  const header = safeProp(session, 'header')
  if (safeProp(header, 'fleetRuntime')) return true
  if (agent && agent.constructor?.name === 'FleetBridgedAgent') return true
  return false
}

function toArraySync(value) {
  if (Array.isArray(value)) return value
  if (!value || typeof value === 'string') return []
  if (typeof value[Symbol.iterator] === 'function') {
    try {
      return [...value]
    } catch {
      return []
    }
  }
  return []
}

function isThenable(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function'
}

function toTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    // Convert Unix epoch seconds (~1e9..1e11) to ms, while preserving small synthetic clocks & epoch ms.
    if (value >= 1e9 && value < 1e12) return Math.floor(value * 1000)
    return Math.floor(value)
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value)
    if (Number.isFinite(num) && num >= 0) return toTimestampMs(num)
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed)
  }
  return null
}

function clampId(value, fallback) {
  const clean = nonEmpty(value)
  if (!clean) return fallback
  const points = [...clean]
  return points.length <= ID_MAX ? clean : points.slice(0, ID_MAX).join('')
}

function sanitizeAgentName(raw, fallback) {
  const src = nonEmpty(raw) ?? fallback
  const cleaned = src
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 32)
  return cleaned !== '' && AGENT_NAME.test(cleaned) ? cleaned : fallback
}

function cloneChecks() {
  return { ...NO_CHECKS, steps: [] }
}

function resolvePricing(providerOrModel) {
  const key = String(providerOrModel || '').toLowerCase()
  if (key.includes('claude') || key.includes('sonnet') || key.includes('opus') || key.includes('haiku')) {
    return REFERENCE_PRICING_PER_1M.claude
  }
  if (key.includes('codex') || key.includes('gpt') || key.includes('openai') || /^o[134]\b/.test(key)) {
    return REFERENCE_PRICING_PER_1M.codex
  }
  if (key.includes('gemini')) return REFERENCE_PRICING_PER_1M.gemini
  if (key.includes('deepseek') || key.includes('dsh')) return REFERENCE_PRICING_PER_1M.deepseek
  return REFERENCE_PRICING_PER_1M.default
}

function extractTextFromBlocks(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) {
    if (isObject(content)) {
      if (typeof content.text === 'string') return content.text.trim()
      if (content.content !== undefined) return extractTextFromBlocks(content.content)
    }
    return ''
  }
  const parts = []
  for (const block of content) {
    if (typeof block === 'string') {
      if (block.trim()) parts.push(block.trim())
      continue
    }
    if (!isObject(block)) continue
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text.trim())
    }
  }
  return parts.join('\n').trim()
}

function extractReasoningFromBlocks(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (isObject(block) && (block.type === 'reasoning' || block.type === 'thinking') && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text.trim())
    }
  }
  return parts.join('\n').trim()
}

function tailSummaryLine(text) {
  if (typeof text !== 'string' || text.trim() === '') return ''
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '' && !line.startsWith('```'))
  const picked = lines.at(-1) ?? lines[0] ?? ''
  return picked ? clipText(picked) : ''
}

function readUsageNumbers(raw) {
  if (!isObject(raw)) return null
  const inputRaw = raw.inputTokens ?? raw.input_tokens ?? raw.promptTokens ?? raw.prompt_tokens
  const uncachedRaw = raw.uncachedInputTokens ?? raw.uncached_input_tokens
  const cacheReadRaw = raw.cacheReadTokens ?? raw.cache_read_tokens ?? raw.cachedInputTokens ?? raw.cacheReadInputTokens
  const cacheWriteRaw = raw.cacheWriteTokens ?? raw.cache_write_tokens ?? raw.cacheCreationInputTokens ?? raw.cacheWriteInputTokens
  const outputRaw = raw.outputTokens ?? raw.output_tokens ?? raw.completionTokens ?? raw.completion_tokens
  const costRaw = raw.costUsd ?? raw.cost_usd ?? raw.cost
  const ctxPctRaw = raw.contextPercent ?? raw.context_percent
  const ctxTokRaw = raw.contextTokens ?? raw.context_tokens

  const inputTokens = typeof inputRaw === 'number' && Number.isFinite(inputRaw) && inputRaw >= 0 ? Math.trunc(inputRaw) : 0
  const cacheReadTokens = typeof cacheReadRaw === 'number' && Number.isFinite(cacheReadRaw) && cacheReadRaw >= 0 ? Math.trunc(cacheReadRaw) : 0
  const cacheWriteTokens = typeof cacheWriteRaw === 'number' && Number.isFinite(cacheWriteRaw) && cacheWriteRaw >= 0 ? Math.trunc(cacheWriteRaw) : 0
  const outputTokens = typeof outputRaw === 'number' && Number.isFinite(outputRaw) && outputRaw >= 0 ? Math.trunc(outputRaw) : 0
  const uncachedInputTokens = typeof uncachedRaw === 'number' && Number.isFinite(uncachedRaw) && uncachedRaw >= 0
    ? Math.trunc(uncachedRaw)
    : inputTokens

  const hasAny = inputTokens > 0 || uncachedInputTokens > 0 || cacheReadTokens > 0 || cacheWriteTokens > 0 || outputTokens > 0
    || (typeof costRaw === 'number' && Number.isFinite(costRaw) && costRaw >= 0)
    || (typeof ctxPctRaw === 'number' && Number.isFinite(ctxPctRaw))
  if (!hasAny) return null

  return {
    inputTokens,
    uncachedInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    costUsd: typeof costRaw === 'number' && Number.isFinite(costRaw) && costRaw >= 0 ? costRaw : null,
    contextPercent: typeof ctxPctRaw === 'number' && Number.isFinite(ctxPctRaw) ? Math.max(0, Math.min(100, ctxPctRaw)) : null,
    contextTokens: typeof ctxTokRaw === 'number' && Number.isFinite(ctxTokRaw) && ctxTokRaw >= 0 ? Math.trunc(ctxTokRaw) : null,
  }
}

function normalizeWriteScopes(raw) {
  if (typeof raw === 'string') {
    const clean = raw.trim()
    return clean ? [clean] : []
  }
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const clean = nonEmpty(typeof item === 'string' ? item : item?.path ?? item?.glob ?? item?.pattern)
    if (clean && !seen.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  return out
}

function parseCursor(cursor) {
  if (cursor === undefined || cursor === null) return null
  if (typeof cursor !== 'string' || !/^seq:\d+$/.test(cursor)) {
    throw new FleetError('invalid-request', 'Invalid frames cursor.')
  }
  return Number(cursor.slice(4))
}

function normalizeApprovalDecision(rawDecision, rawText) {
  const candidate = nonEmpty(rawDecision) ?? nonEmpty(rawText) ?? ''
  const lower = candidate.toLowerCase()
  if (['allow_always', 'always', 'allow-always'].includes(lower)) return 'allow_always'
  if (['y', 'yes', 'allow', 'approve', 'approved', 'allow_once', 'allow-once', 'ok', '1'].includes(lower)) return 'allow'
  if (['n', 'no', 'deny', 'denied', 'reject', 'rejected', 'cancel', 'cancelled', '2'].includes(lower)) return 'deny'
  return null
}

/**
 * Pure event-log analyzer for a native DSH session's `snapshotEvents()`.
 * Extracts real metrics, titles, summaries, pending approvals, and team signals in one linear pass.
 */
export function analyzeDshSessionEvents(events = [], {
  sessionId = '',
  paneId = '',
  modelHint = null,
  providerHint = null,
} = {}) {
  const list = Array.isArray(events) ? events : []
  let hasContent = false
  let turns = 0
  let steps = 0
  let userMessages = 0
  let assistantMessages = 0
  let inputTokens = 0
  let uncachedInputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let outputTokens = 0
  let explicitCostUsd = 0
  let hasExplicitCost = false
  let explicitContextPercent = null
  let latestPromptTokens = 0
  let toolCalls = 0
  let errorCount = 0
  let completionSeq = 0
  let lastTitle = null
  let lastSummary = ''
  let lastAssistantText = ''
  let lastUserText = ''
  let model = nonEmpty(modelHint)
  let provider = nonEmpty(providerHint)
  let lastTurnEndKind = null
  let hasOpenTurn = false
  let firstActivityAt = null
  let lastActivityAt = null
  let lastOutputAt = null

  let currentStepStartAt = null
  let currentTurnStartAt = null
  let latestTtftMs = null
  const ttftSamples = []
  const stepLatenciesMs = []
  const toolMix = emptyToolMix()
  const seenToolCallIds = new Set()
  const pendingApprovalMap = new Map()

  let teamEnabledFromEvents = false
  let teamIdFromEvents = null
  let teamRoleFromEvents = null
  const eventTasks = new Map()

  for (let i = 0; i < list.length; i += 1) {
    const ev = list[i]
    if (!isObject(ev)) continue
    const type = nonEmpty(ev.type)
    if (!type) continue
    const data = isObject(ev.data) ? ev.data : {}
    const ts = toTimestampMs(ev.time ?? ev.timestamp ?? ev.at ?? ev.createdAt ?? data.time ?? data.timestamp ?? data.at)
    if (ts !== null) {
      if (firstActivityAt === null || ts < firstActivityAt) firstActivityAt = ts
      if (lastActivityAt === null || ts > lastActivityAt) lastActivityAt = ts
    }

    if (CONTENT_EVENT_TYPES.has(type)) hasContent = true

    if (type === 'session/title') {
      const title = nonEmpty(data.title)
      if (title) lastTitle = title
      continue
    }

    if (type === 'model/selection') {
      const p = nonEmpty(data.provider)
      const m = nonEmpty(data.model)
      if (p) provider = p
      if (m) model = m
      continue
    }

    if (type === 'turn/start') {
      turns += 1
      hasOpenTurn = true
      if (ts !== null) currentTurnStartAt = ts
      continue
    }

    if (type === 'turn/end') {
      hasOpenTurn = false
      const reasonKind = nonEmpty(data.reason?.kind ?? data.reason) ?? 'completed'
      lastTurnEndKind = reasonKind
      if (reasonKind === 'completed') completionSeq += 1
      if (reasonKind === 'error') errorCount += 1
      const usage = readUsageNumbers(data.usage)
      if (usage) {
        inputTokens += usage.inputTokens
        uncachedInputTokens += usage.uncachedInputTokens
        cacheReadTokens += usage.cacheReadTokens
        cacheWriteTokens += usage.cacheWriteTokens
        outputTokens += usage.outputTokens
        if (usage.costUsd !== null) {
          explicitCostUsd += usage.costUsd
          hasExplicitCost = true
        }
        if (usage.contextPercent !== null) explicitContextPercent = usage.contextPercent
        const promptFootprint = usage.contextTokens ?? (usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens)
        if (promptFootprint > 0) latestPromptTokens = promptFootprint
      }
      if (typeof data.ttftMs === 'number' && Number.isFinite(data.ttftMs) && data.ttftMs >= 0) {
        latestTtftMs = Math.round(data.ttftMs)
        ttftSamples.push(latestTtftMs)
      }
      currentTurnStartAt = null
      currentStepStartAt = null
      continue
    }

    if (type === 'step/start') {
      steps += 1
      if (ts !== null) currentStepStartAt = ts
      continue
    }

    if (type === 'step/end') {
      if (ts !== null && currentStepStartAt !== null && ts >= currentStepStartAt) {
        const dur = ts - currentStepStartAt
        if (dur >= 0 && dur <= 30 * 60 * 1000) stepLatenciesMs.push(Math.round(dur))
      }
      const usage = readUsageNumbers(data.usage)
      if (usage) {
        inputTokens += usage.inputTokens
        uncachedInputTokens += usage.uncachedInputTokens
        cacheReadTokens += usage.cacheReadTokens
        cacheWriteTokens += usage.cacheWriteTokens
        outputTokens += usage.outputTokens
        if (usage.costUsd !== null) {
          explicitCostUsd += usage.costUsd
          hasExplicitCost = true
        }
        if (usage.contextPercent !== null) explicitContextPercent = usage.contextPercent
        const promptFootprint = usage.contextTokens ?? (usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens)
        if (promptFootprint > 0) latestPromptTokens = promptFootprint
      }
      if (typeof data.ttftMs === 'number' && Number.isFinite(data.ttftMs) && data.ttftMs >= 0) {
        latestTtftMs = Math.round(data.ttftMs)
        ttftSamples.push(latestTtftMs)
      }
      currentStepStartAt = null
      continue
    }

    if (type === 'user/message') {
      userMessages += 1
      const msgText = extractTextFromBlocks(data.content ?? data.message?.content ?? data.text)
      if (msgText) lastUserText = msgText
      if (ts !== null) {
        currentTurnStartAt = currentTurnStartAt ?? ts
        if (lastOutputAt === null || ts > lastOutputAt) lastOutputAt = ts
      }
      continue
    }

    if (type === 'assistant/message') {
      assistantMessages += 1
      if (ts !== null && (lastOutputAt === null || ts > lastOutputAt)) lastOutputAt = ts
      const message = isObject(data.message) ? data.message : data
      const content = message.content ?? data.content
      const assistantText = extractTextFromBlocks(content)
      if (assistantText) lastAssistantText = assistantText

      // Extract embedded tool-call blocks if not already counted via `tool/call`.
      if (Array.isArray(content)) {
        for (const block of content) {
          if (!isObject(block) || (block.type !== 'tool-call' && block.type !== 'tool_use')) continue
          const callId = nonEmpty(block.id ?? block.callId)
          if (callId && seenToolCallIds.has(callId)) continue
          if (callId) seenToolCallIds.add(callId)
          toolCalls += 1
          const cat = classifyToolName(block.name ?? '')
          toolMix[cat] = (toolMix[cat] ?? 0) + 1
        }
      }

      // Extract model/provider from message source if present.
      const src = isObject(message.source) ? message.source : null
      if (src) {
        if (nonEmpty(src.provider)) provider = nonEmpty(src.provider)
        if (nonEmpty(src.model)) model = nonEmpty(src.model)
      }

      // TTFT extraction: explicit, or stream first chunk vs step/turn start, or message ts vs step start.
      if (typeof data.ttftMs === 'number' && Number.isFinite(data.ttftMs) && data.ttftMs >= 0) {
        latestTtftMs = Math.round(data.ttftMs)
        ttftSamples.push(latestTtftMs)
      } else {
        const baseStart = currentStepStartAt ?? currentTurnStartAt
        let firstTokenTs = null
        if (Array.isArray(data.stream)) {
          for (const rec of data.stream) {
            const cType = rec?.chunk?.type
            if (cType === 'text-delta' || cType === 'reasoning-delta' || cType === 'tool-call-delta') {
              firstTokenTs = toTimestampMs(rec.time ?? rec.timestamp)
              if (firstTokenTs !== null) break
            }
          }
        }
        const effectiveFirst = firstTokenTs ?? ts
        if (baseStart !== null && effectiveFirst !== null && effectiveFirst >= baseStart) {
          const ttft = effectiveFirst - baseStart
          if (ttft <= 10 * 60 * 1000) {
            latestTtftMs = Math.round(ttft)
            ttftSamples.push(latestTtftMs)
          }
        }
      }

      const usage = readUsageNumbers(data.usage ?? message.usage ?? ev.usage)
      if (usage) {
        inputTokens += usage.inputTokens
        uncachedInputTokens += usage.uncachedInputTokens
        cacheReadTokens += usage.cacheReadTokens
        cacheWriteTokens += usage.cacheWriteTokens
        outputTokens += usage.outputTokens
        if (usage.costUsd !== null) {
          explicitCostUsd += usage.costUsd
          hasExplicitCost = true
        }
        if (usage.contextPercent !== null) explicitContextPercent = usage.contextPercent
        const promptFootprint = usage.contextTokens ?? (usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens)
        if (promptFootprint > 0) latestPromptTokens = promptFootprint
      }
      if (typeof data.contextPercent === 'number' && Number.isFinite(data.contextPercent)) {
        explicitContextPercent = Math.max(0, Math.min(100, data.contextPercent))
      }
      continue
    }

    if (type === 'tool/call') {
      const callId = nonEmpty(data.callId ?? data.id ?? ev.id)
      if (!callId || !seenToolCallIds.has(callId)) {
        if (callId) seenToolCallIds.add(callId)
        toolCalls += 1
        const cat = classifyToolName(data.name ?? data.toolName ?? '')
        toolMix[cat] = (toolMix[cat] ?? 0) + 1
      }
      if (ts !== null && (lastOutputAt === null || ts > lastOutputAt)) lastOutputAt = ts
      continue
    }

    if (type === 'tool/result') {
      if (ts !== null && (lastOutputAt === null || ts > lastOutputAt)) lastOutputAt = ts
      const isErr = data.isError === true || data.message?.isError === true || Boolean(data.error)
      if (isErr) errorCount += 1
      if (typeof data.meta?.durationMs === 'number' && Number.isFinite(data.meta.durationMs) && data.meta.durationMs >= 0) {
        stepLatenciesMs.push(Math.round(data.meta.durationMs))
      }
      continue
    }

    if (type === 'approval/asked') {
      const approvalId = nonEmpty(String(data.id ?? data.requestId ?? ev.id ?? `approval-${i}`))
      if (approvalId) {
        pendingApprovalMap.set(approvalId, {
          id: approvalId,
          requestId: approvalId,
          sessionId,
          paneId,
          toolName: nonEmpty(data.toolName ?? data.tool ?? data.name) ?? 'tool',
          callId: nonEmpty(data.callId ?? data.toolCallId) ?? null,
          reason: nonEmpty(data.reason ?? data.message ?? data.summary ?? data.command) ?? null,
          askedAt: ts ?? lastActivityAt ?? null,
        })
      }
      if (ts !== null && (lastOutputAt === null || ts > lastOutputAt)) lastOutputAt = ts
      continue
    }

    if (type === 'approval/decided') {
      const approvalId = nonEmpty(String(data.id ?? data.requestId ?? data.approvalId ?? ''))
      if (approvalId) pendingApprovalMap.delete(approvalId)
      if (ts !== null && (lastOutputAt === null || ts > lastOutputAt)) lastOutputAt = ts
      continue
    }

    if (type === 'agent/error' || type === 'session/error' || type === 'error') {
      errorCount += 1
      continue
    }

    if (type === 'team/mode') {
      teamEnabledFromEvents = data.enabled !== false
      if (nonEmpty(data.teamId)) teamIdFromEvents = nonEmpty(data.teamId)
      if (nonEmpty(data.role)) teamRoleFromEvents = nonEmpty(data.role)
      continue
    }

    if (type.startsWith('team/task/')) {
      teamEnabledFromEvents = true
      if (nonEmpty(data.teamId)) teamIdFromEvents = nonEmpty(data.teamId)
      const taskObj = isObject(data.task) ? data.task : data
      const taskId = nonEmpty(String(taskObj.id ?? taskObj.taskId ?? ''))
      if (taskId) {
        const prev = eventTasks.get(taskId) ?? { id: taskId }
        const merged = {
          ...prev,
          ...taskObj,
          id: taskId,
          ...(type === 'team/task/completed' ? { status: 'completed' } : {}),
        }
        eventTasks.set(taskId, merged)
      }
    }
  }

  const effectiveTurns = turns > 0 ? turns : userMessages
  const effectiveSteps = steps > 0 ? steps : assistantMessages
  const totalTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens
  const promptDenom = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
  const cacheHitPercent = promptDenom > 0
    ? Math.round((cacheReadTokens / promptDenom) * 1000) / 10
    : null

  let costUsd = explicitCostUsd
  if (!hasExplicitCost && totalTokens > 0) {
    const pricing = resolvePricing(model || provider || 'deepseek')
    const grossInput = (uncachedInputTokens + cacheWriteTokens) / 1_000_000 * pricing.input
    const cachedInput = (cacheReadTokens / 1_000_000) * pricing.cacheRead
    const outCost = (outputTokens / 1_000_000) * pricing.output
    costUsd = grossInput + cachedInput + outCost
  }
  costUsd = Number(Math.max(0, costUsd).toFixed(6))

  let contextPercent = explicitContextPercent
  if (contextPercent === null && latestPromptTokens > 0) {
    const windowTokens = estimateContextWindow(model ?? '') ?? 128_000
    contextPercent = Math.min(100, Math.round((latestPromptTokens / windowTokens) * 1000) / 10)
  }

  const pendingApprovals = [...pendingApprovalMap.values()]
  const summaryCandidate = lastAssistantText || lastUserText
  lastSummary = tailSummaryLine(summaryCandidate)

  const latencySamples = stepLatenciesMs.length > 0 ? stepLatenciesMs : ttftSamples
  let latencyP50Ms = null
  if (latencySamples.length > 0) {
    const sorted = [...latencySamples].sort((a, b) => a - b)
    latencyP50Ms = sorted[Math.floor((sorted.length - 1) * 0.5)]
  }

  return {
    hasContent,
    lastTitle,
    lastSummary,
    provider,
    model,
    completionSeq,
    lastTurnEndKind,
    hasOpenTurn,
    firstActivityAt,
    lastActivityAt,
    lastOutputAt,
    pendingApprovals,
    teamEnabledFromEvents,
    teamIdFromEvents,
    teamRoleFromEvents,
    eventTasks: [...eventTasks.values()],
    metrics: {
      turns: effectiveTurns,
      steps: effectiveSteps,
      inputTokens,
      uncachedInputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens,
      cacheHitPercent,
      costUsd,
      contextPercent,
      ttftMs: latestTtftMs,
      toolCalls,
      errorCount,
      toolMix,
      stepLatenciesMs: latencySamples.slice(-64),
      latencyP50Ms,
    },
  }
}

function projectEventsToFrames(events, sessionId, cwd) {
  const entries = []
  let seq = 0
  entries.push({
    seq: ++seq,
    frame: {
      kind: 'session',
      id: clampId(`dsh-sess-${sessionId}`, 'dsh-sess'),
      sessionId: String(sessionId),
      cwd: String(cwd || ''),
    },
  })

  const pendingWorkRows = []
  const flushWork = () => {
    if (pendingWorkRows.length === 0) return
    const rows = pendingWorkRows.splice(0, pendingWorkRows.length)
    entries.push({
      seq: ++seq,
      frame: {
        kind: 'work',
        id: `dsh-work-${seq}`,
        summary: rows.map((r) => `${r.verb}${r.object ? ` ${r.object}` : ''}`).slice(-2).join(' · '),
        rows,
        tokens: null,
      },
    })
  }

  const callsById = new Map()
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]
    if (!isObject(ev)) continue
    const type = nonEmpty(ev.type)
    const data = isObject(ev.data) ? ev.data : {}
    const at = toTimestampMs(ev.time ?? ev.timestamp ?? ev.at)

    if (type === 'user/message') {
      flushWork()
      const text = extractTextFromBlocks(data.content ?? data.message?.content ?? data.text)
      if (text) {
        entries.push({
          seq: ++seq,
          frame: { kind: 'text', id: `dsh-u-${seq}`, role: 'user', text, at },
        })
      }
      continue
    }

    if (type === 'tool/call') {
      const callId = nonEmpty(data.callId ?? data.id) ?? `call-${i}`
      const verb = nonEmpty(data.name ?? data.toolName) ?? 'tool'
      const obj = typeof data.arguments === 'string'
        ? clipText(data.arguments, 120)
        : (isObject(data.arguments) ? clipText(JSON.stringify(data.arguments), 120) : '')
      const row = { verb, object: obj, outcome: null, ms: null }
      callsById.set(callId, row)
      pendingWorkRows.push(row)
      continue
    }

    if (type === 'tool/result') {
      const callId = nonEmpty(data.callId ?? data.message?.toolCallId ?? data.meta?.callId)
      const isErr = data.isError === true || data.message?.isError === true || Boolean(data.error)
      const outcome = isErr ? 'error' : 'ok'
      const ms = typeof data.meta?.durationMs === 'number' && Number.isFinite(data.meta.durationMs) && data.meta.durationMs >= 0
        ? Math.round(data.meta.durationMs)
        : null
      const existing = callId ? callsById.get(callId) : null
      if (existing) {
        existing.outcome = outcome
        existing.ms = ms
      } else {
        pendingWorkRows.push({
          verb: nonEmpty(data.meta?.name ?? data.toolName) ?? 'tool',
          object: '',
          outcome,
          ms,
        })
      }
      continue
    }

    if (type === 'assistant/message') {
      flushWork()
      const message = isObject(data.message) ? data.message : data
      const content = message.content ?? data.content
      const reasoning = extractReasoningFromBlocks(content)
      if (reasoning) {
        entries.push({
          seq: ++seq,
          frame: { kind: 'reasoning', id: `dsh-r-${seq}`, text: reasoning },
        })
      }
      const text = extractTextFromBlocks(content)
      if (text) {
        entries.push({
          seq: ++seq,
          frame: { kind: 'text', id: `dsh-a-${seq}`, role: 'assistant', text, at },
        })
      }
      continue
    }

    if (type === 'turn/end') {
      flushWork()
      const reasonKind = nonEmpty(data.reason?.kind ?? data.reason) ?? 'completed'
      entries.push({
        seq: ++seq,
        frame: { kind: 'final', id: `dsh-f-${seq}`, text: '', reason: reasonKind },
      })
    }
  }
  flushWork()
  return entries
}

export class DshNativeProvider {
  #ctx = null
  #host = {
    sessions: null,
    sessionQuery: null,
    agents: null,
    subagents: null,
    agentTeams: null,
    workspaceRegistry: null,
    approval: null,
  }
  #directServices = {}
  #injectDisposers = []
  #eventUnsubscribers = []
  #listeners = new Set()
  #eventCache = new Map() // sid -> { seq, len, modelHint, providerHint, analysis }
  #paneIdToSessionId = new Map() // publicPaneId -> sid
  #cachedSessions = []
  #cachedPersistedSessions = []
  #persistedRefreshedAt = 0
  #persistedRefreshInflight = null
  #cachedWorkspaces = []
  #cachedDescendants = new Map() // rootSid -> array of descendant descriptors
  #cachedTeamTasks = new Map() // sid -> tasks array
  #debounceTimer = null
  #debounceMs
  #maxRecentSessions
  #recentWindowMs
  #policy
  #now
  #logger
  #started = false
  #disposed = false
  #hostAttached = false

  constructor(options = {}) {
    // Support both `new DshNativeProvider({ ctx, ... })` and `new DshNativeProvider(ctx)`.
    const isDirectCtx = isObject(options)
      && options.ctx === undefined
      && (typeof options.inject === 'function' || typeof options.on === 'function')
    const opts = isDirectCtx ? { ctx: options } : (isObject(options) ? options : {})

    this.id = nonEmpty(opts.id) ?? 'dsh-native'
    this.kind = 'dsh-native'
    this.idPrefix = 'dsh:'

    this.#ctx = opts.ctx ?? null
    this.#maxRecentSessions = Number.isInteger(opts.maxRecentSessions) && opts.maxRecentSessions > 0
      ? opts.maxRecentSessions
      : DEFAULT_MAX_RECENT_SESSIONS
    this.#recentWindowMs = Number.isFinite(opts.recentWindowMs) && opts.recentWindowMs > 0
      ? Math.floor(opts.recentWindowMs)
      : DEFAULT_RECENT_WINDOW_MS
    this.#debounceMs = Number.isFinite(opts.debounceMs) && opts.debounceMs >= 0
      ? Math.floor(opts.debounceMs)
      : DEFAULT_DEBOUNCE_MS
    this.#policy = opts.policy ?? 'all'
    this.#now = typeof opts.now === 'function' ? opts.now : Date.now
    this.#logger = opts.logger ?? safeProp(this.#ctx, 'logger')

    for (const name of ['sessions', 'sessionQuery', 'agents', 'subagents', 'agentTeams', 'workspaceRegistry', 'approval']) {
      if (opts[name]) {
        this.#directServices[name] = opts[name]
        this.#host[name] = opts[name]
      }
    }

    this.#attachHostServices()
    this.#attachHostEvents()
  }

  /** Subscribe to debounced provider updates. Returns an unsubscribe function. */
  onChange(cb) {
    if (typeof cb !== 'function') throw new TypeError('DshNativeProvider.onChange: listener must be a function')
    this.#listeners.add(cb)
    return () => { this.#listeners.delete(cb) }
  }

  /** Update host write policy (called by FleetService.setPolicy). */
  setPolicy(policy) {
    if (typeof policy === 'string' && POLICIES.includes(policy)) {
      this.#policy = policy
      this._notify()
    }
  }

  start() {
    if (this.#disposed) return
    this.#started = true
    this.#attachHostServices()
    this.#attachHostEvents()
  }

  stop() {
    this.#started = false
    if (this.#debounceTimer) {
      clearTimeout(this.#debounceTimer)
      this.#debounceTimer = null
    }
    for (const unsub of this.#eventUnsubscribers.splice(0)) {
      try { unsub() } catch { /* ignore */ }
    }
  }

  dispose() {
    if (this.#disposed) return
    this.#disposed = true
    this.stop()
    for (const disposer of this.#injectDisposers.splice(0)) {
      try { disposer() } catch { /* ignore */ }
    }
    this.#host = {
      sessions: null,
      sessionQuery: null,
      agents: null,
      subagents: null,
      agentTeams: null,
      workspaceRegistry: null,
      approval: null,
    }
    this.#eventCache.clear()
    this.#paneIdToSessionId.clear()
    this.#cachedSessions = []
    this.#cachedPersistedSessions = []
    this.#persistedRefreshedAt = 0
    this.#persistedRefreshInflight = null
    this.#cachedWorkspaces = []
    this.#cachedDescendants.clear()
    this.#cachedTeamTasks.clear()
    this.#listeners.clear()
  }

  _notify() {
    if (this.#disposed) return
    if (this.#debounceMs <= 0) {
      this.#flushNotify()
      return
    }
    if (this.#debounceTimer) return
    this.#debounceTimer = setTimeout(() => {
      this.#debounceTimer = null
      this.#flushNotify()
    }, this.#debounceMs)
    this.#debounceTimer.unref?.()
  }

  /**
   * Synchronously list all live native DSH agents + recent active non-blank native sessions
   * in unified Fleet pane schema (strictly excluding `fleet-*` bridged sessions).
   */
  listPanes(options = {}) {
    const at = toTimestampMs(options?.now) ?? this.#clock()
    const policyState = this.#resolvePolicy(options?.policy)

    const liveAgents = this.#readAgentsSync()
    const allSessions = this.#readSessionsSync()
    const workspaceBySid = this.#buildWorkspaceIndex()
    const archivedSet = this.#readArchivedSessionIds()

    const liveAgentBySid = new Map()
    const sessionBySid = new Map()

    for (const agent of liveAgents) {
      if (!isObject(agent)) continue
      const session = safeProp(agent, 'session')
      const sid = nonEmpty(String(safeProp(session, 'id') ?? safeProp(agent, 'id') ?? ''))
      if (!sid) continue
      if (isBridgedSessionOrAgent(sid, session, agent)) continue
      liveAgentBySid.set(sid, agent)
      if (isObject(session)) sessionBySid.set(sid, session)
    }

    for (const session of allSessions) {
      if (!isObject(session)) continue
      const sid = nonEmpty(String(safeProp(session, 'id') ?? ''))
      if (!sid) continue
      if (isBridgedSessionOrAgent(sid, session, liveAgentBySid.get(sid) ?? null)) continue
      if (!sessionBySid.has(sid)) sessionBySid.set(sid, session)
    }

    // Merge recent persisted native DSH sessions from `ctx.sessionQuery` (cold-restart visibility!).
    this.#maybeTriggerPersistedRefresh(at)
    for (const persistedSession of this.#cachedPersistedSessions) {
      if (!isObject(persistedSession)) continue
      const sid = nonEmpty(String(safeProp(persistedSession, 'id') ?? ''))
      if (!sid || sessionBySid.has(sid)) continue
      if (isBridgedSessionOrAgent(sid, persistedSession, null)) continue
      sessionBySid.set(sid, persistedSession)
    }

    // Also hydrate sessions directly via `sessions.get(sid)` if a live agent didn't carry full session methods.
    for (const [sid, agent] of liveAgentBySid.entries()) {
      if (!sessionBySid.has(sid) && typeof this.#host.sessions?.get === 'function') {
        try {
          const got = this.#host.sessions.get(sid)
          if (got && !isThenable(got) && !isBridgedSessionOrAgent(sid, got, agent)) {
            sessionBySid.set(sid, got)
          }
        } catch { /* ignore */ }
      }
    }

    // Pre-bound candidate non-live sessions when session history is very large so `listPanes()` stays fast.
    const candidateEntries = []
    const nonLiveCandidates = []
    for (const [sid, session] of sessionBySid.entries()) {
      if (liveAgentBySid.has(sid)) {
        candidateEntries.push({ sid, session, agent: liveAgentBySid.get(sid), isLive: true, hintAt: at })
      } else {
        if (archivedSet.has(sid)) continue
        const header = safeProp(session, 'header')
        const meta = safeProp(session, 'meta')
        const hintAt = toTimestampMs(
          safeProp(session, 'updatedAt')
          ?? safeProp(session, 'lastActivityAt')
          ?? safeProp(meta, 'updatedAt')
          ?? safeProp(header, 'createdAt'),
        ) ?? at
        nonLiveCandidates.push({ sid, session, agent: null, isLive: false, hintAt })
      }
    }

    // Sort non-live candidates newest first and cap scan window to avoid scanning thousands of historical logs.
    nonLiveCandidates.sort((a, b) => b.hintAt - a.hintAt)
    const scanCap = Math.max(this.#maxRecentSessions * 3, 60)
    const scannedNonLive = nonLiveCandidates.slice(0, scanCap)

    // Analyze live + recent non-live sessions, filtering out blank or stale (> recentWindowMs) non-live shells.
    const kept = []
    const analysisBySid = new Map()

    for (const entry of candidateEntries) {
      const analysis = this.#analyzeSession(entry.sid, entry.session, entry.agent)
      analysisBySid.set(entry.sid, analysis)
      kept.push({ ...entry, analysis })
    }

    let keptNonLive = 0
    for (const entry of scannedNonLive) {
      if (keptNonLive >= this.#maxRecentSessions) break
      const analysis = this.#analyzeSession(entry.sid, entry.session, null)
      if (!analysis.hasContent && !this.#hasDerivedMessages(entry.session)) continue
      const header = safeProp(entry.session, 'header')
      const createdAt = toTimestampMs(safeProp(header, 'createdAt'))
      const effectiveActivity = analysis.lastActivityAt ?? createdAt
      if (effectiveActivity !== null && at - effectiveActivity > this.#recentWindowMs) continue
      analysisBySid.set(entry.sid, analysis)
      kept.push({ ...entry, analysis })
      keptNonLive += 1
    }

    // Build parent/root hierarchy map from headers + `ctx.subagents`.
    const hierarchyBySid = this.#buildHierarchyIndex(kept, sessionBySid, liveAgentBySid)

    // Build team & writeScopes index from `ctx.agentTeams` + session events.
    const teamIndex = this.#buildTeamIndex(kept, hierarchyBySid, sessionBySid, liveAgentBySid)

    // Materialize unified Fleet panes.
    const panes = []
    for (const item of kept) {
      const { sid, session, agent, analysis } = item
      const paneId = namespacePaneId(sid, this.idPrefix)
      this.#paneIdToSessionId.set(paneId, sid)

      const header = safeProp(session, 'header')
      const meta = safeProp(session, 'meta')
      const wsInfo = workspaceBySid.get(sid) ?? null
      const cwd = nonEmpty(safeProp(header, 'cwd')) ?? nonEmpty(safeProp(meta, 'cwd')) ?? nonEmpty(wsInfo?.path) ?? ''
      const workspaceId = clampId(
        nonEmpty(wsInfo?.id) ?? (cwd ? `dsh-ws-${path.basename(cwd)}` : 'dsh-native'),
        'dsh-native',
      )
      const workspaceLabel = nonEmpty(wsInfo?.title) ?? (cwd ? path.basename(cwd) : 'DSH')

      const hier = hierarchyBySid.get(sid) ?? {
        isSubagent: false,
        parentSessionId: null,
        rootSessionId: null,
        subagentPath: null,
      }
      const teamInfo = teamIndex.get(sid) ?? {
        teamId: null,
        teamRole: null,
        writeScopes: [],
      }

      const modelSelection = this.#readAgentModel(agent)
      const provider = nonEmpty(modelSelection?.provider) ?? analysis.provider ?? 'deepseek'
      const model = nonEmpty(modelSelection?.model) ?? analysis.model ?? null

      const pendingApprovals = analysis.pendingApprovals.map((ap) => ({
        ...ap,
        sessionId: sid,
        paneId,
      }))

      const agentStatusRaw = nonEmpty(safeProp(agent, 'status'))?.toLowerCase() ?? null
      let status
      if (pendingApprovals.length > 0) {
        status = 'blocked'
      } else if (agentStatusRaw === 'running' || agentStatusRaw === 'working') {
        status = 'working'
      } else if (agentStatusRaw === 'idle') {
        status = 'idle'
      } else if (analysis.lastTurnEndKind === 'completed') {
        status = 'done'
      } else {
        status = 'idle'
      }

      const createdAt = toTimestampMs(safeProp(header, 'createdAt')) ?? at
      const outputAt = analysis.lastOutputAt ?? analysis.lastActivityAt ?? null
      const lastActivityAt = analysis.lastActivityAt ?? outputAt ?? createdAt
      const stateSince = lastActivityAt ?? createdAt ?? at
      const stalled = isStalled({ status, outputAt: outputAt ?? lastActivityAt }, at)

      const shortSid = sid.replace(/^session-/i, '').slice(0, 8)
      const title = clipText(
        analysis.lastTitle
          ?? nonEmpty(safeProp(meta, 'title'))
          ?? nonEmpty(safeProp(header, 'title'))
          ?? (hier.isSubagent ? `子代理 ${shortSid}` : `新会话 ${shortSid}`),
        120,
      )

      const blockedReason = pendingApprovals.length > 0
        ? (pendingApprovals[0].reason || `等待审批：${pendingApprovals[0].toolName}`)
        : ''
      const summary = clipText(blockedReason || analysis.lastSummary || '')

      const runtime = hier.isSubagent ? 'dsh-subagent' : 'dsh-native'
      const agentKind = hier.isSubagent ? 'dsh-subagent' : 'dsh'
      const agentName = sanitizeAgentName(
        nonEmpty(safeProp(meta, 'agentName')) ?? nonEmpty(safeProp(header, 'name')) ?? sid,
        hier.isSubagent ? 'dsh-subagent' : 'dsh-native',
      )
      const display = hier.isSubagent ? 'DSH Subagent' : 'DSH'

      const decision = writability(
        { id: paneId, isAgent: true },
        { policy: policyState.write, dshPanes: policyState.dshPanes, connected: true, stale: false },
      )
      // DSH native panes are owned by DSH itself, so `dsh-only` policy still permits writing.
      const writable = policyState.write === 'read-only' ? false : (policyState.write === 'dsh-only' ? true : decision.writable)
      const writableReason = writable ? null : decision.reason

      const seqVal = safeProp(session, 'seq')
      const revision = Number.isInteger(seqVal) && seqVal >= 0 ? seqVal : Math.max(0, analysis.metrics.steps)

      panes.push({
        id: paneId,
        sessionId: sid,
        runtime,
        parentSessionId: hier.parentSessionId,
        rootSessionId: hier.rootSessionId,
        subagentPath: hier.subagentPath,
        teamId: teamInfo.teamId,
        teamRole: teamInfo.teamRole,
        writeScopes: teamInfo.writeScopes,
        workspaceId,
        workspaceLabel,
        tabId: paneId,
        tabLabel: title,
        title,
        sessionTitle: title,
        cwd,
        branch: nonEmpty(safeProp(meta, 'branch')) ?? null,
        focused: false,
        agent: {
          kind: agentKind,
          name: agentName,
          display,
          provider,
          model,
          session: {
            kind: 'dsh',
            source: 'dsh-native',
            sessionId: sid,
          },
          interactiveReady: Boolean(agent),
        },
        status,
        stalled,
        completionSeq: analysis.completionSeq,
        stateChangeSeq: revision,
        stateSince,
        revision,
        outputAt,
        lastActivityAt,
        summary,
        summarySource: summary ? 'transcript' : 'none',
        metrics: { ...analysis.metrics, toolMix: { ...analysis.metrics.toolMix } },
        pendingApprovals,
        writable,
        writableReason,
        checks: cloneChecks(),
        capabilities: {
          prompt: true,
          cancel: true,
          interrupt: true,
          terminal: false,
          team: true,
        },
      })
    }

    // Sort: active live running/blocked first, then newest activity, then deterministic id.
    panes.sort((a, b) => {
      const rank = (p) => (p.status === 'blocked' ? 0 : p.status === 'working' ? 1 : p.status === 'idle' ? 2 : 3)
      const rd = rank(a) - rank(b)
      if (rd !== 0) return rd
      const td = (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
      if (td !== 0) return td
      return a.id.localeCompare(b.id)
    })

    return panes
  }

  /**
   * Execute an action against a native DSH agent/session (`prompt`, `interrupt`, `cancel`, `answer`).
   * Never leaks prompt/answer text in logs or errors.
   */
  async act(request, ctxOpts = {}) {
    if (!isObject(request)) {
      throw new FleetError('invalid-request', 'Action request must be an object.')
    }
    const verb = nonEmpty(request.verb)?.toLowerCase() ?? null
    if (!verb || !SUPPORTED_VERBS.has(verb)) {
      throw new FleetError('unknown-verb', `Unsupported DSH native verb. Supported: ${[...SUPPORTED_VERBS].join(', ')}.`)
    }
    const rawPane = nonEmpty(request.pane ?? request.paneId ?? request.sessionId)
    if (!rawPane) {
      throw new FleetError('invalid-request', 'pane is required.')
    }

    const policyState = this.#resolvePolicy(ctxOpts?.policy)
    if (policyState.write === 'read-only') {
      throw new FleetError('policy-denied', 'The write policy (read-only) does not allow this.', { policy: 'read-only' })
    }

    const sid = this.#resolveSessionId(rawPane)
    if (!sid || isFleetBridgedSessionId(sid)) {
      throw new FleetError('unknown-pane', 'There is no native DSH session with this id.')
    }

    const { session, agent } = this.#findSessionAndAgent(sid)
    if (!session && !agent) {
      throw new FleetError('unknown-pane', 'There is no native DSH session with this id.')
    }
    if (isBridgedSessionOrAgent(sid, session, agent)) {
      throw new FleetError('unknown-pane', 'There is no native DSH session with this id.')
    }

    const publicPaneId = namespacePaneId(sid, this.idPrefix)
    const seqVal = safeProp(session, 'seq')
    const revision = Number.isInteger(seqVal) && seqVal >= 0 ? seqVal : 0

    if (verb === 'prompt') {
      const text = typeof request.text === 'string' ? request.text : ''
      if (text.trim() === '') {
        throw new FleetError('invalid-request', 'Invalid prompt request: text must be a non-empty string.')
      }
      if (UNSAFE_TEXT_RE.test(text)) {
        throw new FleetError('invalid-request', 'Invalid prompt request: text must not contain unsafe control characters.')
      }
      if (typeof agent?.followup === 'function') {
        await agent.followup(text)
      } else if (typeof agent?.send === 'function') {
        await agent.send(text, 'next-turn', true)
      } else {
        throw new FleetError('herdr-offline', 'DSH native agent is not currently active for this session.')
      }
      this._notify()
      return { ok: true, verb: 'prompt', pane: publicPaneId, sessionId: sid, revision }
    }

    if (verb === 'interrupt' || verb === 'cancel') {
      if (typeof agent?.cancel === 'function') {
        await agent.cancel({ kind: 'user' })
      }
      this._notify()
      return { ok: true, verb, pane: publicPaneId, sessionId: sid, revision }
    }

    if (verb === 'answer') {
      const answerText = typeof request.text === 'string' ? request.text : ''
      if (answerText && UNSAFE_TEXT_RE.test(answerText)) {
        throw new FleetError('invalid-request', 'Invalid answer request: text must not contain unsafe control characters.')
      }
      const analysis = session ? this.#analyzeSession(sid, session, agent) : null
      const pendingList = analysis?.pendingApprovals ?? []
      const requestedApprovalId = nonEmpty(String(request.approvalId ?? request.requestId ?? ''))
      const targetApproval = requestedApprovalId
        ? pendingList.find((ap) => ap.id === requestedApprovalId) ?? null
        : pendingList[0] ?? null

      const decision = normalizeApprovalDecision(request.decision, answerText)
      if (targetApproval && decision) {
        const approvalSvc = this.#host.approval
        const outcome = decision === 'deny'
          ? { kind: 'denied' }
          : decision === 'allow_always'
            ? { kind: 'approved', scope: 'always' }
            : { kind: 'approved', scope: 'once' }

        let dispatched = false
        if (typeof approvalSvc?.decide === 'function') {
          await approvalSvc.decide({
            id: targetApproval.id,
            requestId: targetApproval.id,
            sessionId: sid,
            decision,
            allow: decision !== 'deny',
            outcome,
          })
          dispatched = true
        } else if (typeof approvalSvc?.respond === 'function') {
          await approvalSvc.respond(targetApproval.id, { decision, allow: decision !== 'deny', outcome, sessionId: sid })
          dispatched = true
        } else if (typeof approvalSvc?.resolve === 'function') {
          await approvalSvc.resolve(targetApproval.id, outcome)
          dispatched = true
        } else if (typeof session?.append === 'function') {
          await session.append('approval/decided', {
            id: targetApproval.id,
            decision,
            outcome,
          })
          dispatched = true
        }

        if (dispatched) {
          this.#eventCache.delete(sid)
          this._notify()
          return {
            ok: true,
            verb: 'answer',
            mode: 'approval',
            approvalId: targetApproval.id,
            decision,
            pane: publicPaneId,
            sessionId: sid,
            revision,
          }
        }
      }

      if (answerText.trim() !== '' && typeof agent?.followup === 'function') {
        await agent.followup(answerText)
        this._notify()
        return { ok: true, verb: 'answer', mode: 'prompt', pane: publicPaneId, sessionId: sid, revision }
      }

      if (targetApproval) {
        throw new FleetError('invalid-request', 'Invalid approval decision for pending DSH approval.')
      }
      throw new FleetError('not-blocked', 'Session has no pending approval and no active agent to answer.')
    }

    throw new FleetError('unknown-verb', 'Unsupported verb.')
  }

  /**
   * Project DSH native session events into contract-valid Fleet conversation `Frame[]`.
   */
  async frames(id, query = {}) {
    const sid = this.#resolveSessionId(id)
    if (!sid || isFleetBridgedSessionId(sid)) {
      throw new FleetError('unknown-pane', 'There is no native DSH session with this id.')
    }
    const { session, agent } = this.#findSessionAndAgent(sid)
    if (!session && !agent) {
      throw new FleetError('unknown-pane', 'There is no native DSH session with this id.')
    }
    if (isBridgedSessionOrAgent(sid, session, agent)) {
      throw new FleetError('unknown-pane', 'There is no native DSH session with this id.')
    }

    const { before, after, limit = DEFAULT_LIMIT } = isObject(query) ? query : {}
    if (before !== undefined && after !== undefined) {
      throw new FleetError('invalid-request', 'before and after are mutually exclusive.')
    }
    const clampedLimit = Number.isInteger(limit) && limit >= 1 && limit <= MAX_LIMIT ? limit : DEFAULT_LIMIT
    const beforeSeq = parseCursor(before)
    const afterSeq = parseCursor(after)

    const paneId = namespacePaneId(sid, this.idPrefix)
    const header = safeProp(session, 'header')
    const cwd = nonEmpty(safeProp(header, 'cwd')) ?? ''
    const isSubagent = safeProp(header, 'origin') === 'subagent' || Boolean(safeProp(header, 'parentSessionId'))
    const events = this.#snapshotEventsSafe(session)
    const entries = projectEventsToFrames(events, sid, cwd)

    if (entries.length === 0) {
      return {
        ok: true,
        paneId,
        source: 'none',
        reason: 'not-yet',
        agentKind: isSubagent ? 'dsh-subagent' : 'dsh',
        sessionId: sid,
        frames: [],
        hasEarlier: false,
        partial: false,
        reset: false,
        unknownFrames: 0,
        cursor: { start: null, end: null },
      }
    }

    const oldestSeq = entries[0].seq
    let slice
    let hasEarlier = false
    let reset = false

    if (afterSeq !== null) {
      if (afterSeq < oldestSeq - 1) {
        reset = true
        slice = entries.slice(-clampedLimit)
        hasEarlier = entries.length > slice.length
      } else {
        const newer = entries.filter((entry) => entry.seq > afterSeq)
        slice = newer.slice(-clampedLimit)
        hasEarlier = false
      }
    } else if (beforeSeq !== null) {
      const earlier = entries.filter((entry) => entry.seq < beforeSeq)
      slice = earlier.slice(-clampedLimit)
      hasEarlier = earlier.length > slice.length
    } else {
      slice = entries.slice(-clampedLimit)
      hasEarlier = entries.length > slice.length
    }

    return {
      ok: true,
      paneId,
      source: 'transcript',
      reason: null,
      agentKind: isSubagent ? 'dsh-subagent' : 'dsh',
      sessionId: sid,
      frames: slice.map((entry) => entry.frame),
      hasEarlier,
      partial: false,
      reset,
      unknownFrames: 0,
      cursor: slice.length > 0
        ? { start: `seq:${slice[0].seq}`, end: `seq:${slice.at(-1).seq}` }
        : { start: null, end: null },
    }
  }

  /**
   * Return a clean text representation of the native DSH session (approval prompt or latest turns).
   */
  async screen(id) {
    const sid = this.#resolveSessionId(id)
    if (!sid || isFleetBridgedSessionId(sid)) {
      throw new FleetError('unknown-pane', 'There is no native DSH session with this id.')
    }
    const { session, agent } = this.#findSessionAndAgent(sid)
    if (!session && !agent) {
      throw new FleetError('unknown-pane', 'There is no native DSH session with this id.')
    }
    if (isBridgedSessionOrAgent(sid, session, agent)) {
      throw new FleetError('unknown-pane', 'There is no native DSH session with this id.')
    }

    const paneId = namespacePaneId(sid, this.idPrefix)
    const analysis = session ? this.#analyzeSession(sid, session, agent) : null
    const seqVal = safeProp(session, 'seq')
    const revision = Number.isInteger(seqVal) && seqVal >= 0 ? seqVal : 0

    let text = ''
    if (analysis && analysis.pendingApprovals.length > 0) {
      const ap = analysis.pendingApprovals[0]
      text = [
        `Approval requested: ${ap.toolName}`,
        ap.reason ? ap.reason : null,
        `id: ${ap.id}`,
      ].filter(Boolean).join('\n')
    } else if (analysis?.lastSummary) {
      text = analysis.lastSummary
    }

    return {
      ok: true,
      paneId,
      revision,
      format: 'text',
      text,
      cols: null,
      rows: null,
      at: this.#clock(),
    }
  }

  /**
   * Return all pending approvals across active native DSH sessions (`approval/asked` minus `approval/decided`).
   */
  listApprovals() {
    const panes = this.listPanes()
    const approvals = []
    for (const pane of panes) {
      if (!Array.isArray(pane.pendingApprovals) || pane.pendingApprovals.length === 0) continue
      const { session } = this.#findSessionAndAgent(pane.sessionId)
      let effectivePolicy = null
      if (session && typeof this.#host.approval?.effectivePolicy === 'function') {
        try {
          effectivePolicy = this.#host.approval.effectivePolicy(session) ?? null
        } catch {
          effectivePolicy = null
        }
      }
      for (const ap of pane.pendingApprovals) {
        approvals.push({
          ...ap,
          paneId: pane.id,
          sessionId: pane.sessionId,
          runtime: pane.runtime,
          title: pane.title,
          cwd: pane.cwd,
          teamId: pane.teamId,
          effectivePolicy,
        })
      }
    }
    approvals.sort((a, b) => (a.askedAt ?? Infinity) - (b.askedAt ?? Infinity))
    return approvals
  }

  /**
   * Return raw `SessionEvent[]` for a native DSH session (empty array for unknown or bridged sessions).
   */
  getSessionEvents(id) {
    const sid = this.#resolveSessionId(id)
    if (!sid || isFleetBridgedSessionId(sid)) return []
    const { session, agent } = this.#findSessionAndAgent(sid)
    if (!session || isBridgedSessionOrAgent(sid, session, agent)) return []
    return this.#snapshotEventsSafe(session).map((ev) => (isObject(ev) ? { ...ev } : ev))
  }

  /* ---------------------------------------------------------------------------------------------- internals */

  #clock() {
    const value = Number(this.#now())
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : Date.now()
  }

  #flushNotify() {
    if (this.#disposed) return
    for (const listener of [...this.#listeners]) {
      try {
        listener()
      } catch { /* broken listener must never break provider */ }
    }
  }

  #attachHostServices() {
    if (this.#hostAttached || !this.#ctx) return
    this.#hostAttached = true
    const serviceNames = ['sessions', 'sessionQuery', 'agents', 'subagents', 'agentTeams', 'workspaceRegistry', 'approval']

    if (typeof this.#ctx.inject === 'function') {
      for (const name of serviceNames) {
        if (this.#directServices[name]) continue
        try {
          const disposer = this.#ctx.inject([name], (scope) => {
            const svc = safeProp(scope, name)
            if (svc) {
              this.#host[name] = svc
              if (name === 'sessionQuery') this.#maybeTriggerPersistedRefresh(this.#clock(), { force: true })
              this._notify()
            }
            return () => {
              if (!this.#directServices[name]) {
                this.#host[name] = null
                this._notify()
              }
            }
          })
          if (typeof disposer === 'function') {
            this.#injectDisposers.push(disposer)
          } else if (typeof disposer?.dispose === 'function') {
            this.#injectDisposers.push(() => disposer.dispose())
          }
        } catch { /* optional Cordis service may not exist in minimal host */ }
      }
    } else {
      // Non-Cordis lightweight mock ctx: still guard every read through `safeProp`.
      for (const name of serviceNames) {
        if (this.#directServices[name]) continue
        const svc = safeProp(this.#ctx, name)
        if (svc) this.#host[name] = svc
      }
      if (this.#host.sessionQuery) this.#maybeTriggerPersistedRefresh(this.#clock(), { force: true })
    }
  }

  #maybeTriggerPersistedRefresh(nowMs, { force = false } = {}) {
    if (this.#disposed) return
    const querySvc = this.#host.sessionQuery
    if (!querySvc || typeof querySvc.listSessions !== 'function') return
    if (this.#persistedRefreshInflight) return
    if (!force && this.#persistedRefreshedAt > 0 && nowMs - this.#persistedRefreshedAt < 20_000) return

    const job = (async () => {
      try {
        const listed = await querySvc.listSessions()
        if (!Array.isArray(listed) || this.#disposed) return
        const archivedSet = this.#readArchivedSessionIds()
        const candidates = []
        for (const rec of listed) {
          const header = isObject(rec?.header) ? rec.header : null
          const sid = nonEmpty(String(header?.id ?? rec?.id ?? ''))
          if (!sid || isFleetBridgedSessionId(sid) || archivedSet.has(sid)) continue
          candidates.push({ sid, header: header ?? { id: sid }, live: rec?.live === true })
          if (candidates.length >= 16) break
        }
        const hydrated = []
        for (const item of candidates) {
          if (this.#disposed) return
          let events = []
          let header = item.header
          try {
            if (typeof querySvc.readSession === 'function') {
              const full = await querySvc.readSession(item.sid)
              if (Array.isArray(full?.events)) events = full.events
              if (isObject(full?.session)) header = full.session
            } else if (typeof querySvc.listEvents === 'function') {
              const evs = await querySvc.listEvents(item.sid)
              if (Array.isArray(evs)) events = evs
            }
          } catch { /* isolate per-session read error */ }
          if (events.length === 0) continue
          const lastEv = events[events.length - 1]
          const lastTs = toTimestampMs(lastEv?.time ?? lastEv?.timestamp ?? header?.createdAt) ?? nowMs
          hydrated.push({
            id: item.sid,
            header,
            meta: { cwd: header?.cwd },
            seq: events.length,
            updatedAt: lastTs,
            lastActivityAt: lastTs,
            snapshotEvents: () => events,
          })
        }
        if (!this.#disposed) {
          this.#cachedPersistedSessions = hydrated
          this.#persistedRefreshedAt = this.#clock()
          this._notify()
        }
      } catch { /* isolate optional sessionQuery failure */ }
    })().finally(() => {
      if (this.#persistedRefreshInflight === job) this.#persistedRefreshInflight = null
    })
    this.#persistedRefreshInflight = job
  }

  #attachHostEvents() {
    if (this.#disposed || !this.#ctx || this.#eventUnsubscribers.length > 0) return
    const subscribe = (eventName, handler) => {
      try {
        if (typeof this.#ctx.on === 'function') {
          const unsub = this.#ctx.on(eventName, handler)
          if (typeof unsub === 'function') this.#eventUnsubscribers.push(unsub)
          return
        }
        if (typeof this.#ctx.events?.on === 'function') {
          const unsub = this.#ctx.events.on(eventName, handler)
          if (typeof unsub === 'function') this.#eventUnsubscribers.push(unsub)
        }
      } catch { /* optional event bus */ }
    }

    subscribe('agent/status', (payload) => {
      const sid = nonEmpty(String(safeProp(payload?.agent?.session, 'id') ?? safeProp(payload?.agent, 'id') ?? safeProp(payload, 'sessionId') ?? ''))
      if (sid && isFleetBridgedSessionId(sid)) return
      if (sid) this.#eventCache.delete(sid)
      this._notify()
    })

    subscribe('agent/created', (payload) => {
      const sid = nonEmpty(String(safeProp(payload?.agent?.session, 'id') ?? safeProp(payload?.agent, 'id') ?? safeProp(payload, 'sessionId') ?? ''))
      if (sid && isFleetBridgedSessionId(sid)) return
      this._notify()
    })

    subscribe('session/event', (sessionOrPayload, maybeEvent) => {
      const sid = nonEmpty(String(
        safeProp(sessionOrPayload, 'id')
        ?? safeProp(sessionOrPayload?.session, 'id')
        ?? safeProp(sessionOrPayload, 'sessionId')
        ?? '',
      ))
      if (sid && isFleetBridgedSessionId(sid)) return
      if (sid) this.#eventCache.delete(sid)
      void maybeEvent
      this._notify()
    })
  }

  #resolvePolicy(overridePolicy) {
    const raw = overridePolicy !== undefined ? overridePolicy : (typeof this.#policy === 'function' ? this.#policy() : this.#policy)
    if (typeof raw === 'string') {
      return { write: POLICIES.includes(raw) ? raw : 'read-only', dshPanes: new Set() }
    }
    if (isObject(raw)) {
      const write = POLICIES.includes(raw.write) ? raw.write : 'read-only'
      const dshPanes = raw.dshPanes instanceof Set
        ? raw.dshPanes
        : new Set(Array.isArray(raw.dshPanes) ? raw.dshPanes : [])
      return { write, dshPanes }
    }
    return { write: 'all', dshPanes: new Set() }
  }

  #readAgentsSync() {
    const agentsSvc = this.#host.agents
    if (!agentsSvc || typeof agentsSvc.list !== 'function') return []
    try {
      const raw = agentsSvc.list()
      if (isThenable(raw)) return []
      return toArraySync(raw)
    } catch {
      return []
    }
  }

  #readSessionsSync() {
    const sessionsSvc = this.#host.sessions
    if (!sessionsSvc || typeof sessionsSvc.list !== 'function') return this.#cachedSessions
    try {
      const raw = sessionsSvc.list()
      if (isThenable(raw)) {
        void raw.then((resolved) => {
          this.#cachedSessions = toArraySync(resolved)
          this._notify()
        }).catch(() => {})
        return this.#cachedSessions
      }
      const list = toArraySync(raw)
      this.#cachedSessions = list
      return list
    } catch {
      return this.#cachedSessions
    }
  }

  #buildWorkspaceIndex() {
    const wsSvc = this.#host.workspaceRegistry
    const map = new Map()
    let workspaces = this.#cachedWorkspaces
    if (wsSvc && typeof wsSvc.list === 'function') {
      try {
        const raw = wsSvc.list()
        if (isThenable(raw)) {
          void raw.then((resolved) => {
            this.#cachedWorkspaces = toArraySync(resolved)
            this._notify()
          }).catch(() => {})
        } else {
          workspaces = toArraySync(raw)
          this.#cachedWorkspaces = workspaces
        }
      } catch { /* ignore */ }
    }
    for (const ws of workspaces) {
      if (!isObject(ws)) continue
      const wsId = nonEmpty(ws.id)
      const wsPath = nonEmpty(ws.path)
      const wsTitle = nonEmpty(ws.title) ?? (wsPath ? path.basename(wsPath) : wsId)
      const sids = Array.isArray(ws.sessionIds) ? ws.sessionIds : []
      for (const sid of sids) {
        const cleanSid = nonEmpty(String(sid ?? ''))
        if (cleanSid && !map.has(cleanSid)) {
          map.set(cleanSid, { id: wsId, path: wsPath, title: wsTitle })
        }
      }
    }
    return map
  }

  #readArchivedSessionIds() {
    const out = new Set()
    const raw = safeProp(this.#host.workspaceRegistry, 'archivedSessionIds')
    if (raw && typeof raw !== 'string' && typeof raw[Symbol.iterator] === 'function') {
      try {
        for (const sid of raw) {
          const clean = nonEmpty(String(sid ?? ''))
          if (clean) out.add(clean)
        }
      } catch { /* ignore */ }
    }
    return out
  }

  #readAgentModel(agent) {
    if (!agent) return null
    try {
      const cur = agent.model?.current?.()
      if (isObject(cur)) {
        return {
          provider: nonEmpty(cur.provider),
          model: nonEmpty(cur.model),
        }
      }
    } catch { /* ignore */ }
    return null
  }

  #snapshotEventsSafe(session) {
    if (!session || typeof session.snapshotEvents !== 'function') return []
    try {
      const snap = session.snapshotEvents()
      return Array.isArray(snap) ? snap : []
    } catch {
      return []
    }
  }

  #hasDerivedMessages(session) {
    if (!session || typeof session.deriveMessages !== 'function') return false
    try {
      const msgs = session.deriveMessages()
      return Array.isArray(msgs) && msgs.length > 0
    } catch {
      return false
    }
  }

  #analyzeSession(sid, session, agent) {
    const modelSel = this.#readAgentModel(agent)
    const seqVal = safeProp(session, 'seq')
    const events = this.#snapshotEventsSafe(session)
    const seqKey = Number.isInteger(seqVal) ? seqVal : events.length

    const cached = this.#eventCache.get(sid)
    if (
      cached
      && cached.seq === seqKey
      && cached.len === events.length
      && cached.modelHint === (modelSel?.model ?? null)
      && cached.providerHint === (modelSel?.provider ?? null)
    ) {
      return cached.analysis
    }

    const paneId = namespacePaneId(sid, this.idPrefix)
    const analysis = analyzeDshSessionEvents(events, {
      sessionId: sid,
      paneId,
      modelHint: modelSel?.model ?? null,
      providerHint: modelSel?.provider ?? null,
    })

    if (this.#eventCache.size >= MAX_EVENT_CACHE) {
      const firstKey = this.#eventCache.keys().next().value
      if (firstKey !== undefined) this.#eventCache.delete(firstKey)
    }
    this.#eventCache.set(sid, {
      seq: seqKey,
      len: events.length,
      modelHint: modelSel?.model ?? null,
      providerHint: modelSel?.provider ?? null,
      analysis,
    })
    return analysis
  }

  #buildHierarchyIndex(kept, sessionBySid, liveAgentBySid) {
    const hier = new Map()
    const subagentsSvc = this.#host.subagents

    // Pass 1: Read direct header/meta/subagents.rootOf signals.
    for (const item of kept) {
      const { sid, session, agent } = item
      const header = safeProp(session, 'header')
      const meta = safeProp(session, 'meta')
      const origin = nonEmpty(safeProp(header, 'origin')) ?? nonEmpty(safeProp(meta, 'origin'))
      const parentSessionId = nonEmpty(safeProp(header, 'parentSessionId')) ?? nonEmpty(safeProp(meta, 'parentSessionId'))
      let rootSessionId = nonEmpty(safeProp(header, 'rootSessionId')) ?? nonEmpty(safeProp(meta, 'rootSessionId'))
      const rawPath = safeProp(header, 'subagentPath') ?? safeProp(meta, 'subagentPath')
      const subagentPath = Array.isArray(rawPath)
        ? rawPath.map(String)
        : (nonEmpty(rawPath) ?? null)

      if (!rootSessionId && subagentsSvc && typeof subagentsSvc.rootOf === 'function') {
        try {
          const caller = agent ?? session
          const rootRes = caller ? subagentsSvc.rootOf(caller) : null
          const resolvedRoot = typeof rootRes === 'string'
            ? nonEmpty(rootRes)
            : nonEmpty(String(safeProp(rootRes, 'id') ?? safeProp(rootRes, 'sessionId') ?? ''))
          if (resolvedRoot && resolvedRoot !== sid) {
            rootSessionId = resolvedRoot
          }
        } catch { /* guarded optional service */ }
      }

      const isSubagent = Boolean(
        origin === 'subagent'
        || parentSessionId
        || (Array.isArray(subagentPath) && subagentPath.length > 0)
        || (typeof subagentPath === 'string' && subagentPath !== '')
        || (rootSessionId && rootSessionId !== sid),
      )

      hier.set(sid, {
        isSubagent,
        parentSessionId: parentSessionId ?? null,
        rootSessionId: rootSessionId ?? null,
        subagentPath,
      })
    }

    // Pass 2: Probe `ctx.subagents.listDescendants` for non-subagent roots (sync or cached async).
    if (subagentsSvc && typeof subagentsSvc.listDescendants === 'function') {
      for (const item of kept) {
        const entry = hier.get(item.sid)
        if (!entry || entry.isSubagent) continue
        let descendants = this.#cachedDescendants.get(item.sid) ?? null
        try {
          const raw = subagentsSvc.listDescendants(item.sid)
          if (isThenable(raw)) {
            void raw.then((resolved) => {
              this.#cachedDescendants.set(item.sid, toArraySync(resolved))
              this._notify()
            }).catch(() => {})
          } else {
            descendants = toArraySync(raw)
            this.#cachedDescendants.set(item.sid, descendants)
          }
        } catch { /* guarded optional service */ }

        if (Array.isArray(descendants) && descendants.length > 0) {
          if (!entry.rootSessionId) entry.rootSessionId = item.sid
          for (const desc of descendants) {
            const descSid = typeof desc === 'string'
              ? nonEmpty(desc)
              : nonEmpty(String(safeProp(desc, 'sessionId') ?? safeProp(desc, 'id') ?? ''))
            if (!descSid || descSid === item.sid) continue
            const childEntry = hier.get(descSid)
            if (childEntry) {
              childEntry.isSubagent = true
              if (!childEntry.rootSessionId) childEntry.rootSessionId = item.sid
              if (!childEntry.parentSessionId) {
                childEntry.parentSessionId = nonEmpty(safeProp(desc, 'parentSessionId')) ?? item.sid
              }
            }
          }
        }
      }
    }

    // Pass 3: Resolve transitive `rootSessionId` by walking `parentSessionId` links.
    const resolveRoot = (sid) => {
      const visited = new Set([sid])
      let cur = hier.get(sid)?.parentSessionId ?? null
      let last = null
      while (cur && !visited.has(cur)) {
        visited.add(cur)
        last = cur
        const parentHier = hier.get(cur)
        if (parentHier?.rootSessionId && parentHier.rootSessionId !== cur) {
          return parentHier.rootSessionId
        }
        const parentSession = sessionBySid.get(cur)
        const nextParent = parentHier?.parentSessionId
          ?? nonEmpty(safeProp(safeProp(parentSession, 'header'), 'parentSessionId'))
          ?? null
        if (!nextParent) break
        cur = nextParent
      }
      return last
    }

    const rootsWithChildren = new Set()
    for (const [sid, entry] of hier.entries()) {
      if (entry.isSubagent && !entry.rootSessionId) {
        entry.rootSessionId = resolveRoot(sid)
          ?? (Array.isArray(entry.subagentPath) && entry.subagentPath.length > 0 ? nonEmpty(String(entry.subagentPath[0])) : null)
          ?? entry.parentSessionId
      }
      if (entry.isSubagent && entry.rootSessionId) {
        rootsWithChildren.add(entry.rootSessionId)
      }
      if (entry.isSubagent && entry.parentSessionId) {
        rootsWithChildren.add(entry.parentSessionId)
      }
    }

    for (const rootSid of rootsWithChildren) {
      const rootEntry = hier.get(rootSid)
      if (rootEntry && !rootEntry.isSubagent && !rootEntry.rootSessionId) {
        rootEntry.rootSessionId = rootSid
      }
    }

    void liveAgentBySid
    return hier
  }

  #buildTeamIndex(kept, hierarchyBySid, sessionBySid, liveAgentBySid) {
    const teamsSvc = this.#host.agentTeams
    const teamStateByRoot = new Map() // rootSid -> { enabled, teamId, tasks }

    const inspectTeamForRoot = (rootSid) => {
      if (teamStateByRoot.has(rootSid)) return teamStateByRoot.get(rootSid)
      const session = sessionBySid.get(rootSid) ?? null
      const agent = liveAgentBySid.get(rootSid) ?? null
      const caller = agent ?? session
      let enabled = false
      let teamId = null
      const tasks = []

      if (teamsSvc) {
        if (typeof teamsSvc.isEnabled === 'function' && caller) {
          try {
            if (teamsSvc.isEnabled(caller) === true) enabled = true
          } catch { /* guarded optional service */ }
        }
        if (typeof teamsSvc.projection?.stateOf === 'function' && session) {
          try {
            const proj = teamsSvc.projection.stateOf(session)
            if (isObject(proj)) {
              if (proj.enabled === true) enabled = true
              if (nonEmpty(proj.teamId)) teamId = nonEmpty(proj.teamId)
              if (Array.isArray(proj.tasks)) tasks.push(...proj.tasks)
            }
          } catch { /* guarded optional service */ }
        }
        if (typeof teamsSvc.listTasks === 'function' && caller) {
          try {
            const raw = teamsSvc.listTasks(caller)
            if (isThenable(raw)) {
              void raw.then((resolved) => {
                this.#cachedTeamTasks.set(rootSid, toArraySync(resolved))
                this._notify()
              }).catch(() => {})
              const cached = this.#cachedTeamTasks.get(rootSid)
              if (Array.isArray(cached) && tasks.length === 0) tasks.push(...cached)
            } else {
              const list = toArraySync(raw)
              this.#cachedTeamTasks.set(rootSid, list)
              if (list.length > 0 && tasks.length === 0) tasks.push(...list)
            }
          } catch { /* guarded optional service */ }
        }
      }

      const item = kept.find((entry) => entry.sid === rootSid)
      if (item?.analysis?.teamEnabledFromEvents) enabled = true
      if (!teamId && item?.analysis?.teamIdFromEvents) teamId = item.analysis.teamIdFromEvents
      if (item?.analysis?.eventTasks?.length > 0 && tasks.length === 0) {
        tasks.push(...item.analysis.eventTasks)
      }

      if (tasks.length > 0) enabled = true
      if (enabled && !teamId) teamId = `dsh-team:${rootSid}`

      const result = { enabled, teamId, tasks }
      teamStateByRoot.set(rootSid, result)
      return result
    }

    const out = new Map()
    for (const item of kept) {
      const { sid, session, analysis } = item
      const hier = hierarchyBySid.get(sid)
      const meta = safeProp(session, 'meta')
      const header = safeProp(session, 'header')
      const rootSid = hier?.rootSessionId ?? sid
      const rootTeam = inspectTeamForRoot(rootSid)

      const explicitTeamId = nonEmpty(safeProp(meta, 'teamId')) ?? nonEmpty(safeProp(header, 'teamId')) ?? analysis.teamIdFromEvents
      const inTeam = Boolean(rootTeam.enabled || analysis.teamEnabledFromEvents || explicitTeamId)
      const teamId = inTeam ? (explicitTeamId ?? rootTeam.teamId ?? `dsh-team:${rootSid}`) : null
      const teamRole = inTeam
        ? (nonEmpty(safeProp(meta, 'teamRole')) ?? nonEmpty(safeProp(header, 'teamRole')) ?? analysis.teamRoleFromEvents ?? (hier?.isSubagent ? 'teammate' : 'lead'))
        : null

      const writeScopeSet = new Set([
        ...normalizeWriteScopes(safeProp(meta, 'writeScopes')),
        ...normalizeWriteScopes(safeProp(header, 'writeScopes')),
      ])

      const paneId = namespacePaneId(sid, this.idPrefix)
      const candidateOwnerKeys = new Set([
        sid,
        paneId,
        nonEmpty(safeProp(meta, 'agentName')),
        nonEmpty(safeProp(header, 'name')),
      ].filter(Boolean))

      const combinedTasks = rootTeam.tasks.length > 0 ? rootTeam.tasks : analysis.eventTasks
      for (const task of combinedTasks) {
        if (!isObject(task)) continue
        const tStatus = nonEmpty(task.status)?.toLowerCase() ?? ''
        if (INACTIVE_TASK_STATUSES.has(tStatus)) continue
        const owner = nonEmpty(String(task.owner ?? task.ownerId ?? ''))
        if (owner && candidateOwnerKeys.has(owner)) {
          for (const scope of normalizeWriteScopes(task.writeScopes ?? task.writeScope)) {
            writeScopeSet.add(scope)
          }
        }
      }

      out.set(sid, {
        teamId,
        teamRole,
        writeScopes: [...writeScopeSet],
      })
    }

    return out
  }

  #resolveSessionId(rawId) {
    const clean = nonEmpty(rawId)
    if (!clean) return null
    if (this.#paneIdToSessionId.has(clean)) return this.#paneIdToSessionId.get(clean)
    return clean.startsWith(this.idPrefix) ? clean.slice(this.idPrefix.length) : clean
  }

  #findSessionAndAgent(sid) {
    let agent = null
    if (this.#host.agents) {
      if (typeof this.#host.agents.get === 'function') {
        try {
          agent = this.#host.agents.get(sid) ?? null
        } catch {
          agent = null
        }
      }
      if (!agent) {
        for (const candidate of this.#readAgentsSync()) {
          const cSid = nonEmpty(String(safeProp(candidate?.session, 'id') ?? safeProp(candidate, 'id') ?? ''))
          if (cSid === sid) {
            agent = candidate
            break
          }
        }
      }
    }

    let session = safeProp(agent, 'session')
    if (!session && this.#host.sessions) {
      if (typeof this.#host.sessions.get === 'function') {
        try {
          const got = this.#host.sessions.get(sid)
          if (got && !isThenable(got)) session = got
        } catch {
          session = null
        }
      }
      if (!session) {
        for (const candidate of this.#readSessionsSync()) {
          if (nonEmpty(String(safeProp(candidate, 'id') ?? '')) === sid) {
            session = candidate
            break
          }
        }
      }
    }
    if (!session) {
      for (const candidate of this.#cachedPersistedSessions) {
        if (nonEmpty(String(safeProp(candidate, 'id') ?? '')) === sid) {
          session = candidate
          break
        }
      }
    }
    return { session, agent }
  }
}
