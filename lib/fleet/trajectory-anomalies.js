/**
 * Trajectory Anomaly Detection, Multi-Agent Waterfall & OpenTelemetry GenAI Export (V19).
 *
 * Pure ESM with zero external dependencies. Operates uniformly across all agent runtimes
 * (`dsh-native`, `dsh-subagent`, `acp`, `herdr`) regardless of whether input arrives as
 * DSH `SessionEvent[]`, ACP/Herdr `Frame[]`, `PaneMetricsEngine` summaries, or normalized spans.
 */

const DEFAULT_STALL_MS = 120_000
const DEFAULT_TOOL_LOOP_THRESHOLD = 3
const DEFAULT_TOOL_LOOP_WINDOW = 20
const DEFAULT_CONTEXT_SPIKE_DELTA = 35
const DEFAULT_CONTEXT_HIGH_PERCENT = 85
const DEFAULT_RETRY_STORM_THRESHOLD = 3
const DEFAULT_WATERFALL_LIMIT = 50

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

function toTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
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

function fnv1a32(text, seed = 2166136261) {
  let hash = seed >>> 0
  const str = String(text ?? '')
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash >>> 0
}

function deterministicHex(input, bytes = 8) {
  const parts = []
  const words = Math.ceil(bytes / 4)
  for (let i = 0; i < words; i += 1) {
    const seed = (2166136261 ^ Math.imul(i + 1, 2654435761)) >>> 0
    const h = fnv1a32(`${i}:${input}`, seed)
    parts.push(h.toString(16).padStart(8, '0'))
  }
  let hex = parts.join('').slice(0, bytes * 2)
  // OpenTelemetry forbids all-zero traceId / spanId.
  if (/^0+$/.test(hex)) {
    hex = `${hex.slice(0, -1)}1`
  }
  return hex
}

function stableSortValue(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => stableSortValue(item, depth + 1))
  const out = {}
  for (const key of Object.keys(value).sort()) {
    out[key] = stableSortValue(value[key], depth + 1)
  }
  return out
}

function normalizeToolArgs(rawArgs) {
  if (rawArgs === undefined || rawArgs === null) return '{}'
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim()
    if (trimmed === '') return '{}'
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        return JSON.stringify(stableSortValue(JSON.parse(trimmed)))
      } catch { /* treat as plain string */ }
    }
    return trimmed.replace(/\s+/g, ' ')
  }
  if (typeof rawArgs === 'object') {
    try {
      return JSON.stringify(stableSortValue(rawArgs))
    } catch {
      return '{}'
    }
  }
  return String(rawArgs)
}

function inferRuntime(input) {
  const explicit = nonEmpty(input?.runtime)
  if (explicit) return explicit
  const kind = nonEmpty(input?.agent?.kind ?? input?.agentKind)?.toLowerCase() ?? ''
  const source = nonEmpty(input?.agent?.session?.source)?.toLowerCase() ?? ''
  const id = nonEmpty(input?.paneId ?? input?.id ?? input?.sessionId) ?? ''
  if (kind === 'dsh-subagent' || input?.parentSessionId) return 'dsh-subagent'
  if (kind === 'dsh' || source === 'dsh-native' || id.startsWith('dsh:')) return 'dsh-native'
  if (source === 'acp' || id.startsWith('acp:')) return 'acp'
  return 'herdr'
}

function inferIdentity(input) {
  const rawId = nonEmpty(input?.paneId ?? input?.id)
  const rawSid = nonEmpty(input?.sessionId ?? input?.agent?.session?.sessionId)
  const paneId = rawId ?? (rawSid ? rawSid : null)
  const sessionId = rawSid ?? (rawId?.startsWith('dsh:') ? rawId.slice(4) : rawId?.startsWith('acp:') ? rawId.slice(4) : rawId) ?? null
  const runtime = inferRuntime(input)
  const label = nonEmpty(input?.label ?? input?.sessionTitle ?? input?.title ?? input?.agent?.name) ?? paneId ?? sessionId ?? 'session'
  const provider = nonEmpty(input?.provider ?? input?.agent?.provider) ?? null
  const model = nonEmpty(input?.model ?? input?.agent?.model ?? input?.metrics?.model) ?? null
  return { paneId, sessionId, runtime, label, provider, model }
}

function estimateWindowForModel(model, runtime) {
  const key = String(model || '').toLowerCase()
  if (key.includes('gemini')) return 1_000_000
  if (key.includes('claude')) return key.includes('1m') ? 1_000_000 : 200_000
  if (key.includes('gpt') || key.includes('codex') || /^o[134]\b/.test(key)) return 200_000
  if (key.includes('deepseek') || runtime === 'dsh-native' || runtime === 'dsh-subagent') return 128_000
  return 200_000
}

function extractContextPercentFromUsage(usage, model, runtime) {
  if (!isObject(usage)) return null
  if (typeof usage.contextPercent === 'number' && Number.isFinite(usage.contextPercent)) {
    return Math.max(0, Math.min(100, usage.contextPercent))
  }
  if (typeof usage.percent === 'number' && Number.isFinite(usage.percent)) {
    return Math.max(0, Math.min(100, usage.percent))
  }
  const input = Number.isFinite(usage.inputTokens ?? usage.input_tokens ?? usage.uncachedInputTokens)
    ? Math.max(0, usage.inputTokens ?? usage.input_tokens ?? usage.uncachedInputTokens)
    : 0
  const cacheRead = Number.isFinite(usage.cacheReadTokens ?? usage.cache_read_tokens)
    ? Math.max(0, usage.cacheReadTokens ?? usage.cache_read_tokens)
    : 0
  const cacheWrite = Number.isFinite(usage.cacheWriteTokens ?? usage.cache_write_tokens)
    ? Math.max(0, usage.cacheWriteTokens ?? usage.cache_write_tokens)
    : 0
  const used = Number.isFinite(usage.contextTokens ?? usage.usedTokens)
    ? Math.max(0, usage.contextTokens ?? usage.usedTokens)
    : (input + cacheRead + cacheWrite)
  if (used <= 0) return null
  const windowTokens = Number.isFinite(usage.windowTokens) && usage.windowTokens > 0
    ? usage.windowTokens
    : estimateWindowForModel(model, runtime)
  return Math.min(100, Math.round((used / windowTokens) * 1000) / 10)
}

function extractSignalsFromInput(input, identity) {
  const toolCalls = [] // [{ name, args, signature, at }]
  const outcomes = [] // [{ ok: boolean, error: string | null, at }]
  const contextSeries = [] // [number]
  let maxEventTs = null

  const noteTs = (raw) => {
    const ts = toTimestampMs(raw)
    if (ts !== null && (maxEventTs === null || ts > maxEventTs)) maxEventTs = ts
    return ts
  }

  const pushTool = (name, args, at) => {
    const cleanName = nonEmpty(name)
    if (!cleanName) return
    const normArgs = normalizeToolArgs(args)
    toolCalls.push({
      name: cleanName,
      args: normArgs,
      signature: `${cleanName.toLowerCase()}::${normArgs}`,
      at,
    })
  }

  // 1. Pre-provided `toolCalls` array (optional normalized input).
  if (Array.isArray(input?.toolCalls)) {
    for (const tc of input.toolCalls) {
      if (!isObject(tc)) continue
      const ts = noteTs(tc.at ?? tc.time ?? tc.timestamp)
      pushTool(tc.name ?? tc.toolName ?? tc.verb, tc.arguments ?? tc.args ?? tc.input ?? tc.object, ts)
      if (tc.isError === true || tc.status === 'error' || tc.outcome === 'error') {
        outcomes.push({ ok: false, error: nonEmpty(tc.error) ?? `${tc.name ?? 'tool'} failed`, at: ts })
      } else if (tc.status === 'ok' || tc.outcome === 'ok' || tc.isError === false) {
        outcomes.push({ ok: true, error: null, at: ts })
      }
    }
  }

  // 2. DSH `events` array.
  const seenCallIds = new Set()
  if (Array.isArray(input?.events)) {
    for (const ev of input.events) {
      if (!isObject(ev)) continue
      const type = nonEmpty(ev.type)
      if (!type) continue
      const data = isObject(ev.data) ? ev.data : {}
      const ts = noteTs(ev.time ?? ev.timestamp ?? ev.at ?? data.time ?? data.timestamp ?? data.at)

      if (type === 'tool/call') {
        const callId = nonEmpty(data.callId ?? data.id ?? ev.id)
        if (callId) seenCallIds.add(callId)
        pushTool(data.name ?? data.toolName, data.arguments ?? data.args ?? data.input, ts)
      } else if (type === 'assistant/message') {
        const msg = isObject(data.message) ? data.message : data
        const content = msg.content ?? data.content
        if (Array.isArray(content)) {
          for (const block of content) {
            if (!isObject(block) || (block.type !== 'tool-call' && block.type !== 'tool_use')) continue
            const callId = nonEmpty(block.id ?? block.callId)
            if (callId && seenCallIds.has(callId)) continue
            if (callId) seenCallIds.add(callId)
            pushTool(block.name, block.arguments ?? block.input ?? block.args, ts)
          }
        }
        const pct = typeof data.contextPercent === 'number' && Number.isFinite(data.contextPercent)
          ? data.contextPercent
          : extractContextPercentFromUsage(data.usage ?? msg.usage ?? ev.usage, identity.model, identity.runtime)
        if (pct !== null) contextSeries.push(pct)
      } else if (type === 'tool/result') {
        const isErr = data.isError === true || data.message?.isError === true || Boolean(data.error)
        const errMsg = isErr
          ? (nonEmpty(typeof data.error === 'string' ? data.error : data.error?.message)
            ?? nonEmpty(data.message?.content?.[0]?.text)
            ?? 'tool execution failed')
          : null
        outcomes.push({ ok: !isErr, error: errMsg, at: ts })
      } else if (type === 'turn/end') {
        const kind = nonEmpty(data.reason?.kind ?? data.reason)
        if (kind === 'error') {
          outcomes.push({
            ok: false,
            error: nonEmpty(data.reason?.error?.message ?? data.error?.message ?? data.message) ?? 'turn failed',
            at: ts,
          })
        } else if (kind === 'completed') {
          outcomes.push({ ok: true, error: null, at: ts })
        }
        const pct = typeof data.contextPercent === 'number' && Number.isFinite(data.contextPercent)
          ? data.contextPercent
          : extractContextPercentFromUsage(data.usage, identity.model, identity.runtime)
        if (pct !== null) contextSeries.push(pct)
      } else if (type === 'step/end') {
        const pct = typeof data.contextPercent === 'number' && Number.isFinite(data.contextPercent)
          ? data.contextPercent
          : extractContextPercentFromUsage(data.usage, identity.model, identity.runtime)
        if (pct !== null) contextSeries.push(pct)
      } else if (type === 'agent/error' || type === 'session/error' || type === 'error') {
        outcomes.push({
          ok: false,
          error: nonEmpty(data.message ?? data.error?.message ?? ev.message) ?? 'agent error',
          at: ts,
        })
      } else if (type === 'context/update' || type === 'metrics/context') {
        const pct = extractContextPercentFromUsage(data, identity.model, identity.runtime)
        if (pct !== null) contextSeries.push(pct)
      }
    }
  }

  // 3. ACP / Herdr `frames` array.
  if (Array.isArray(input?.frames)) {
    for (const frame of input.frames) {
      if (!isObject(frame)) continue
      const kind = nonEmpty(frame.kind ?? frame.type)?.toLowerCase() ?? ''
      const ts = noteTs(frame.at ?? frame.time ?? frame.timestamp)

      if (kind === 'tool_call' || kind === 'tool-call') {
        pushTool(frame.toolName ?? frame.name, frame.arguments ?? frame.input ?? frame.args ?? (frame.path ? { path: frame.path } : {}), ts)
      } else if (kind === 'tool_result' || kind === 'tool-result' || kind === 'tool') {
        const toolStatus = nonEmpty(frame.toolStatus ?? frame.status ?? frame.outcome)?.toLowerCase() ?? ''
        const isErr = frame.isError === true || toolStatus === 'failed' || toolStatus === 'error'
        outcomes.push({
          ok: !isErr,
          error: isErr ? (nonEmpty(frame.error ?? frame.text) ?? `${frame.toolName ?? 'tool'} error`) : null,
          at: ts,
        })
      } else if (kind === 'work' && Array.isArray(frame.rows)) {
        for (const row of frame.rows) {
          if (!isObject(row)) continue
          pushTool(row.verb ?? row.name, row.object ?? row.args ?? '', ts)
          if (row.outcome === 'error') {
            outcomes.push({ ok: false, error: nonEmpty(row.object) ? `${row.verb} ${row.object}` : `${row.verb} failed`, at: ts })
          } else if (row.outcome === 'ok') {
            outcomes.push({ ok: true, error: null, at: ts })
          }
        }
      } else if (kind === 'final') {
        const reason = nonEmpty(frame.reason)?.toLowerCase()
        if (reason === 'error' || reason === 'failed') {
          outcomes.push({ ok: false, error: nonEmpty(frame.text) ?? 'turn failed', at: ts })
        } else if (reason === 'completed' || reason === 'end_turn') {
          outcomes.push({ ok: true, error: null, at: ts })
        }
      } else if (kind === 'error') {
        outcomes.push({ ok: false, error: nonEmpty(frame.message ?? frame.text) ?? 'runtime error', at: ts })
      }

      if (typeof frame.contextPercent === 'number' && Number.isFinite(frame.contextPercent)) {
        contextSeries.push(Math.max(0, Math.min(100, frame.contextPercent)))
      } else if (isObject(frame.usage)) {
        const pct = extractContextPercentFromUsage(frame.usage, identity.model, identity.runtime)
        if (pct !== null) contextSeries.push(pct)
      }
    }
  }

  // 4. Explicit `contextHistory` & `metrics` & `spans` fallbacks.
  if (Array.isArray(input?.contextHistory)) {
    for (const entry of input.contextHistory) {
      if (typeof entry === 'number' && Number.isFinite(entry)) {
        contextSeries.push(Math.max(0, Math.min(100, entry)))
      } else if (isObject(entry)) {
        const val = entry.contextPercent ?? entry.percent
        if (typeof val === 'number' && Number.isFinite(val)) {
          contextSeries.push(Math.max(0, Math.min(100, val)))
        }
      }
    }
  }

  const inlineContextPct = [
    input?.contextPercent,
    input?.metrics?.contextPercent,
    input?.metrics?.context?.percent,
    input?.context?.percent,
  ].find((v) => typeof v === 'number' && Number.isFinite(v))
  if (inlineContextPct !== undefined) {
    const clamped = Math.max(0, Math.min(100, inlineContextPct))
    if (contextSeries.length === 0 || contextSeries.at(-1) !== clamped) {
      contextSeries.push(clamped)
    }
  }

  if (outcomes.length === 0 && Array.isArray(input?.spans)) {
    for (const sp of input.spans) {
      if (!isObject(sp)) continue
      const ts = noteTs(sp.endedAt ?? sp.startedAt)
      if (sp.status === 'error' || Boolean(sp.error)) {
        outcomes.push({ ok: false, error: nonEmpty(sp.error) ?? `${sp.name ?? 'span'} error`, at: ts })
      } else if (sp.status === 'ok') {
        outcomes.push({ ok: true, error: null, at: ts })
      }
    }
  }

  return { toolCalls, outcomes, contextSeries, maxEventTs }
}

/**
 * Detect trajectory anomalies for one session/pane input or an array of inputs from any runtime
 * (`dsh-native`, `dsh-subagent`, `acp`, `herdr`).
 *
 * Detects:
 *  - `tool_loop`: same tool name + normalized args repeated >= 3 times within recent calls
 *  - `stalled`: status is `working`/`running` and `now - lastActivityAt > 120_000`
 *  - `context_spike`: single-step context jump > 35 percentage points OR context >= 85%
 *  - `retry_storm`: >= 3 consecutive tool/turn errors
 */
export function detectSessionAnomalies(input, options = {}) {
  if (Array.isArray(input)) {
    const all = []
    for (const item of input) {
      all.push(...detectSessionAnomalies(item, options))
    }
    return all
  }
  if (!isObject(input)) return []

  const now = toTimestampMs(options?.now) ?? Date.now()
  const stallThresholdMs = Number.isFinite(options?.stallThresholdMs) && options.stallThresholdMs > 0
    ? options.stallThresholdMs
    : DEFAULT_STALL_MS
  const toolLoopThreshold = Number.isInteger(options?.toolLoopThreshold) && options.toolLoopThreshold >= 2
    ? options.toolLoopThreshold
    : DEFAULT_TOOL_LOOP_THRESHOLD
  const toolLoopWindow = Number.isInteger(options?.toolLoopWindow) && options.toolLoopWindow >= toolLoopThreshold
    ? options.toolLoopWindow
    : DEFAULT_TOOL_LOOP_WINDOW
  const contextSpikeDelta = Number.isFinite(options?.contextSpikeDelta) && options.contextSpikeDelta > 0
    ? options.contextSpikeDelta
    : DEFAULT_CONTEXT_SPIKE_DELTA
  const contextHighThreshold = Number.isFinite(options?.contextHighThreshold) && options.contextHighThreshold > 0
    ? options.contextHighThreshold
    : DEFAULT_CONTEXT_HIGH_PERCENT
  const retryStormThreshold = Number.isInteger(options?.retryStormThreshold) && options.retryStormThreshold >= 2
    ? options.retryStormThreshold
    : DEFAULT_RETRY_STORM_THRESHOLD

  const identity = inferIdentity(input)
  const { toolCalls, outcomes, contextSeries, maxEventTs } = extractSignalsFromInput(input, identity)
  const anomalies = []
  const keyBase = identity.paneId ?? identity.sessionId ?? 'session'

  // 1. tool_loop: same tool name + normalized args repeated >= 3 times within recent calls.
  if (toolCalls.length >= toolLoopThreshold) {
    const recent = toolCalls.slice(-toolLoopWindow)
    const counts = new Map()
    for (const call of recent) {
      const entry = counts.get(call.signature) ?? { count: 0, name: call.name, args: call.args }
      entry.count += 1
      counts.set(call.signature, entry)
    }
    let worst = null
    for (const entry of counts.values()) {
      if (entry.count >= toolLoopThreshold && (!worst || entry.count > worst.count)) {
        worst = entry
      }
    }
    if (worst) {
      const argPreview = worst.args.length > 80 ? `${worst.args.slice(0, 79)}…` : worst.args
      anomalies.push({
        id: `anom:tool_loop:${keyBase}:${deterministicHex(`${worst.name}:${worst.args}`, 4)}`,
        kind: 'tool_loop',
        severity: worst.count >= 5 ? 'high' : 'medium',
        sessionId: identity.sessionId,
        paneId: identity.paneId,
        runtime: identity.runtime,
        title: `Repeated tool loop: ${worst.name}`,
        detail: `${worst.name} called ${worst.count} times with identical args (${argPreview}) within last ${recent.length} calls.`,
        detectedAt: now,
        metric: {
          toolName: worst.name,
          repeats: worst.count,
          windowSize: recent.length,
          threshold: toolLoopThreshold,
          argsSignature: worst.args,
        },
      })
    }
  }

  // 2. stalled: status is working/running and now - lastActivityAt > 120_000.
  const status = nonEmpty(input.status)?.toLowerCase() ?? ''
  const lastActivityAt = toTimestampMs(input.lastActivityAt ?? input.outputAt) ?? maxEventTs
  if ((status === 'working' || status === 'running') && lastActivityAt !== null) {
    const idleMs = now - lastActivityAt
    if (idleMs > stallThresholdMs) {
      const idleSec = Math.round(idleMs / 1000)
      anomalies.push({
        id: `anom:stalled:${keyBase}`,
        kind: 'stalled',
        severity: idleMs >= stallThresholdMs * 2.5 ? 'high' : 'medium',
        sessionId: identity.sessionId,
        paneId: identity.paneId,
        runtime: identity.runtime,
        title: `Session stalled (${idleSec}s silent)`,
        detail: `${identity.label} has been in "${status}" state with no activity for ${idleSec}s (threshold ${Math.round(stallThresholdMs / 1000)}s).`,
        detectedAt: now,
        metric: {
          idleMs,
          thresholdMs: stallThresholdMs,
          lastActivityAt,
        },
      })
    }
  }

  // 3. context_spike: single-step jump > 35 percentage points OR context >= 85%.
  if (contextSeries.length > 0) {
    let maxDelta = 0
    let fromPercent = null
    let toPercent = null
    for (let i = 1; i < contextSeries.length; i += 1) {
      const delta = Number((contextSeries[i] - contextSeries[i - 1]).toFixed(1))
      if (delta > maxDelta) {
        maxDelta = delta
        fromPercent = contextSeries[i - 1]
        toPercent = contextSeries[i]
      }
    }
    const currentPercent = contextSeries.at(-1)
    const maxPercent = Math.max(...contextSeries)
    const isJump = maxDelta > contextSpikeDelta
    const isHigh = maxPercent >= contextHighThreshold

    if (isJump || isHigh) {
      const detailParts = []
      if (isJump) detailParts.push(`single-step jump +${maxDelta}% (${fromPercent}% -> ${toPercent}%)`)
      if (isHigh) detailParts.push(`context utilization at ${currentPercent}% (>= ${contextHighThreshold}%)`)
      anomalies.push({
        id: `anom:context_spike:${keyBase}`,
        kind: 'context_spike',
        severity: (currentPercent >= 92 || maxDelta >= 50) ? 'high' : 'medium',
        sessionId: identity.sessionId,
        paneId: identity.paneId,
        runtime: identity.runtime,
        title: isHigh ? `High context pressure (${currentPercent}%)` : `Context spike (+${maxDelta}%)`,
        detail: `${identity.label}: ${detailParts.join('; ')}.`,
        detectedAt: now,
        metric: {
          currentPercent,
          maxPercent,
          deltaPercent: maxDelta,
          fromPercent,
          toPercent,
          thresholdDelta: contextSpikeDelta,
          thresholdPercent: contextHighThreshold,
        },
      })
    }
  }

  // 4. retry_storm: >= 3 consecutive tool/turn errors.
  if (outcomes.length >= retryStormThreshold) {
    let curStreak = 0
    let maxStreak = 0
    let lastError = null
    for (const item of outcomes) {
      if (!item.ok) {
        curStreak += 1
        lastError = item.error ?? lastError
        if (curStreak > maxStreak) maxStreak = curStreak
      } else {
        curStreak = 0
      }
    }
    if (maxStreak >= retryStormThreshold) {
      anomalies.push({
        id: `anom:retry_storm:${keyBase}`,
        kind: 'retry_storm',
        severity: maxStreak >= 4 ? 'high' : 'medium',
        sessionId: identity.sessionId,
        paneId: identity.paneId,
        runtime: identity.runtime,
        title: `Retry storm (${maxStreak} consecutive errors)`,
        detail: `${identity.label} hit ${maxStreak} consecutive tool/turn failures${lastError ? ` (latest: ${lastError})` : ''}.`,
        detectedAt: now,
        metric: {
          consecutiveErrors: maxStreak,
          trailingErrors: curStreak,
          threshold: retryStormThreshold,
          lastError,
        },
      })
    }
  }

  return anomalies
}

function normalizeTrackSpans(session, identity, now) {
  const trackKey = identity.paneId ?? identity.sessionId ?? 'track'
  const out = []

  // 1. Pre-normalized `spans`
  if (Array.isArray(session?.spans) && session.spans.length > 0) {
    for (let i = 0; i < session.spans.length; i += 1) {
      const sp = session.spans[i]
      if (!isObject(sp)) continue
      const startedAt = toTimestampMs(sp.startedAt ?? sp.startMs) ?? now
      const rawDur = typeof sp.durationMs === 'number' && Number.isFinite(sp.durationMs) && sp.durationMs >= 0 ? Math.round(sp.durationMs) : null
      const endedAt = toTimestampMs(sp.endedAt ?? sp.endMs) ?? (rawDur !== null ? startedAt + rawDur : startedAt)
      const safeEnd = Math.max(startedAt, endedAt)
      out.push({
        id: nonEmpty(sp.id) ?? `${trackKey}:sp:${i}`,
        kind: nonEmpty(sp.kind) ?? 'llm',
        name: nonEmpty(sp.name ?? sp.label) ?? 'span',
        startedAt,
        endedAt: safeEnd,
        durationMs: Math.max(0, safeEnd - startedAt),
        status: nonEmpty(sp.status) ?? (sp.error ? 'error' : 'ok'),
        inputTokens: Number.isFinite(sp.inputTokens) ? Math.max(0, Math.trunc(sp.inputTokens)) : null,
        outputTokens: Number.isFinite(sp.outputTokens) ? Math.max(0, Math.trunc(sp.outputTokens)) : null,
        error: nonEmpty(sp.error) ?? null,
      })
    }
    return out
  }

  // 2. DSH `events`
  if (Array.isArray(session?.events) && session.events.length > 0) {
    let stepStartAt = null
    let turnStartAt = null
    const openTools = new Map()
    const openApprovals = new Map()
    let spanIdx = 0

    for (let i = 0; i < session.events.length; i += 1) {
      const ev = session.events[i]
      if (!isObject(ev)) continue
      const type = nonEmpty(ev.type)
      if (!type) continue
      const data = isObject(ev.data) ? ev.data : {}
      const ts = toTimestampMs(ev.time ?? ev.timestamp ?? ev.at ?? data.time ?? data.timestamp ?? data.at)

      if (type === 'turn/start') {
        turnStartAt = ts ?? turnStartAt ?? now
      } else if (type === 'step/start') {
        stepStartAt = ts ?? stepStartAt ?? turnStartAt ?? now
      } else if (type === 'assistant/message') {
        const endTs = ts ?? (stepStartAt !== null ? stepStartAt + 100 : now)
        const startTs = stepStartAt !== null && stepStartAt <= endTs ? stepStartAt : Math.max(0, endTs - 100)
        const usage = isObject(data.usage) ? data.usage : (isObject(data.message?.usage) ? data.message.usage : null)
        const inTok = usage && Number.isFinite(usage.inputTokens ?? usage.input_tokens)
          ? Math.max(0, Math.trunc(usage.inputTokens ?? usage.input_tokens))
          : null
        const outTok = usage && Number.isFinite(usage.outputTokens ?? usage.output_tokens)
          ? Math.max(0, Math.trunc(usage.outputTokens ?? usage.output_tokens))
          : null
        out.push({
          id: `${trackKey}:llm:${++spanIdx}`,
          kind: 'llm',
          name: identity.model ? `LLM (${identity.model})` : 'LLM inference',
          startedAt: startTs,
          endedAt: endTs,
          durationMs: Math.max(0, endTs - startTs),
          status: data.interrupted ? 'aborted' : 'ok',
          inputTokens: inTok,
          outputTokens: outTok,
          error: null,
        })
        stepStartAt = endTs
      } else if (type === 'tool/call') {
        const callId = nonEmpty(data.callId ?? data.id) ?? `call-${i}`
        const name = nonEmpty(data.name ?? data.toolName) ?? 'tool'
        openTools.set(callId, { callId, name, startedAt: ts ?? stepStartAt ?? now })
      } else if (type === 'tool/result') {
        const callId = nonEmpty(data.callId ?? data.message?.toolCallId ?? data.meta?.callId)
        const opened = callId ? openTools.get(callId) : null
        if (callId) openTools.delete(callId)
        const durHint = typeof data.meta?.durationMs === 'number' && Number.isFinite(data.meta.durationMs) && data.meta.durationMs >= 0
          ? Math.round(data.meta.durationMs)
          : null
        const endTs = ts ?? (opened ? opened.startedAt + (durHint ?? 50) : now)
        const startTs = opened ? opened.startedAt : (durHint !== null ? Math.max(0, endTs - durHint) : endTs)
        const isErr = data.isError === true || data.message?.isError === true || Boolean(data.error)
        const errMsg = isErr
          ? (nonEmpty(typeof data.error === 'string' ? data.error : data.error?.message) ?? 'tool error')
          : null
        out.push({
          id: `${trackKey}:tool:${++spanIdx}`,
          kind: 'tool',
          name: opened?.name ?? nonEmpty(data.meta?.name ?? data.toolName) ?? 'tool',
          startedAt: Math.min(startTs, endTs),
          endedAt: Math.max(startTs, endTs),
          durationMs: Math.max(0, Math.max(startTs, endTs) - Math.min(startTs, endTs)),
          status: isErr ? 'error' : 'ok',
          inputTokens: null,
          outputTokens: null,
          error: errMsg,
        })
      } else if (type === 'approval/asked') {
        const apId = nonEmpty(String(data.id ?? data.requestId ?? `ap-${i}`))
        openApprovals.set(apId, {
          id: apId,
          name: `Approval: ${nonEmpty(data.toolName ?? data.name) ?? 'tool'}`,
          startedAt: ts ?? now,
        })
      } else if (type === 'approval/decided') {
        const apId = nonEmpty(String(data.id ?? data.requestId ?? data.approvalId ?? ''))
        const opened = openApprovals.get(apId)
        if (opened) {
          openApprovals.delete(apId)
          const endTs = ts ?? now
          out.push({
            id: `${trackKey}:approval:${++spanIdx}`,
            kind: 'approval',
            name: opened.name,
            startedAt: Math.min(opened.startedAt, endTs),
            endedAt: Math.max(opened.startedAt, endTs),
            durationMs: Math.max(0, endTs - opened.startedAt),
            status: 'ok',
            inputTokens: null,
            outputTokens: null,
            error: null,
          })
        }
      } else if (type === 'turn/end' && data.reason?.kind === 'error') {
        const endTs = ts ?? now
        const startTs = turnStartAt ?? endTs
        out.push({
          id: `${trackKey}:err:${++spanIdx}`,
          kind: 'llm',
          name: 'Turn error',
          startedAt: Math.min(startTs, endTs),
          endedAt: Math.max(startTs, endTs),
          durationMs: Math.max(0, endTs - startTs),
          status: 'error',
          inputTokens: null,
          outputTokens: null,
          error: nonEmpty(data.reason?.error?.message ?? data.message) ?? 'turn failed',
        })
      }
    }

    // Close still-open tools/approvals up to `now`.
    for (const opened of openTools.values()) {
      const endTs = Math.max(opened.startedAt, now)
      out.push({
        id: `${trackKey}:tool:${++spanIdx}`,
        kind: 'tool',
        name: opened.name,
        startedAt: opened.startedAt,
        endedAt: endTs,
        durationMs: Math.max(0, endTs - opened.startedAt),
        status: 'running',
        inputTokens: null,
        outputTokens: null,
        error: null,
      })
    }
    for (const opened of openApprovals.values()) {
      const endTs = Math.max(opened.startedAt, now)
      out.push({
        id: `${trackKey}:approval:${++spanIdx}`,
        kind: 'approval',
        name: opened.name,
        startedAt: opened.startedAt,
        endedAt: endTs,
        durationMs: Math.max(0, endTs - opened.startedAt),
        status: 'blocked',
        inputTokens: null,
        outputTokens: null,
        error: null,
      })
    }

    if (out.length > 0) return out
  }

  // 3. ACP / Herdr `frames`
  if (Array.isArray(session?.frames) && session.frames.length > 0) {
    let cursor = toTimestampMs(session.startedAt ?? session.stateSince) ?? null
    let lastUserAt = null
    let spanIdx = 0

    for (const frame of session.frames) {
      if (!isObject(frame)) continue
      const kind = nonEmpty(frame.kind ?? frame.type)?.toLowerCase() ?? ''
      const ts = toTimestampMs(frame.at ?? frame.time ?? frame.timestamp)
      if (cursor === null && ts !== null) cursor = ts

      if (kind === 'user' || (kind === 'text' && frame.role === 'user')) {
        lastUserAt = ts ?? cursor ?? now
        cursor = lastUserAt
      } else if (kind === 'assistant' || (kind === 'text' && frame.role === 'assistant')) {
        const endTs = ts ?? (cursor !== null ? cursor + 500 : now)
        const startTs = lastUserAt !== null && lastUserAt <= endTs ? lastUserAt : Math.max(0, endTs - 500)
        const usage = isObject(frame.usage) ? frame.usage : null
        out.push({
          id: `${trackKey}:llm:${++spanIdx}`,
          kind: 'llm',
          name: identity.model ? `LLM (${identity.model})` : 'Assistant response',
          startedAt: startTs,
          endedAt: endTs,
          durationMs: Math.max(0, endTs - startTs),
          status: 'ok',
          inputTokens: usage && Number.isFinite(usage.inputTokens) ? Math.trunc(usage.inputTokens) : null,
          outputTokens: usage && Number.isFinite(usage.outputTokens) ? Math.trunc(usage.outputTokens) : null,
          error: null,
        })
        cursor = endTs
        lastUserAt = null
      } else if (kind === 'tool_call' || kind === 'tool-call' || kind === 'tool_result' || kind === 'tool-result') {
        const endTs = ts ?? (cursor !== null ? cursor + 150 : now)
        const startTs = cursor !== null && cursor <= endTs ? cursor : Math.max(0, endTs - 150)
        const isErr = frame.isError === true || ['failed', 'error'].includes(String(frame.toolStatus ?? '').toLowerCase())
        out.push({
          id: `${trackKey}:tool:${++spanIdx}`,
          kind: 'tool',
          name: nonEmpty(frame.toolName ?? frame.name) ?? 'tool',
          startedAt: startTs,
          endedAt: endTs,
          durationMs: Math.max(0, endTs - startTs),
          status: isErr ? 'error' : 'ok',
          inputTokens: null,
          outputTokens: null,
          error: isErr ? (nonEmpty(frame.error ?? frame.text) ?? 'tool failed') : null,
        })
        cursor = endTs
      } else if (kind === 'work' && Array.isArray(frame.rows)) {
        for (const row of frame.rows) {
          if (!isObject(row)) continue
          const dur = Number.isFinite(row.ms) && row.ms >= 0 ? Math.round(row.ms) : 100
          const startTs = cursor ?? ts ?? Math.max(0, now - dur)
          const endTs = startTs + dur
          const isErr = row.outcome === 'error'
          out.push({
            id: `${trackKey}:tool:${++spanIdx}`,
            kind: 'tool',
            name: nonEmpty(row.verb) ?? 'tool',
            startedAt: startTs,
            endedAt: endTs,
            durationMs: dur,
            status: isErr ? 'error' : 'ok',
            inputTokens: null,
            outputTokens: null,
            error: isErr ? (nonEmpty(row.object) ? `${row.verb} ${row.object}` : 'tool error') : null,
          })
          cursor = endTs
        }
      }
    }
    if (out.length > 0) return out
  }

  // 4. `metrics.recentTurns` (from PaneMetricsEngine)
  if (Array.isArray(session?.metrics?.recentTurns) && session.metrics.recentTurns.length > 0) {
    let spanIdx = 0
    for (const turn of session.metrics.recentTurns) {
      if (!isObject(turn) || !Array.isArray(turn.spans)) continue
      for (const sp of turn.spans) {
        if (!isObject(sp)) continue
        const startTs = toTimestampMs(sp.startMs ?? sp.startedAt ?? turn.startedAt) ?? now
        const dur = Number.isFinite(sp.durationMs) && sp.durationMs >= 0 ? Math.round(sp.durationMs) : 0
        out.push({
          id: `${trackKey}:mt:${++spanIdx}`,
          kind: nonEmpty(sp.kind) === 'llm' ? 'llm' : (nonEmpty(sp.kind) === 'approval' ? 'approval' : 'tool'),
          name: nonEmpty(sp.label ?? sp.name ?? sp.kind) ?? 'span',
          startedAt: startTs,
          endedAt: startTs + dur,
          durationMs: dur,
          status: nonEmpty(sp.status) ?? 'ok',
          inputTokens: null,
          outputTokens: Number.isFinite(sp.tokens) ? Math.trunc(sp.tokens) : null,
          error: null,
        })
      }
    }
    if (out.length > 0) return out
  }

  // 5. Fallback truthful session activity span from pane timestamps.
  const startedAt = toTimestampMs(session?.startedAt ?? session?.stateSince ?? session?.createdAt) ?? Math.max(0, now - 1000)
  const endedAt = Math.max(startedAt, toTimestampMs(session?.endedAt ?? session?.lastActivityAt ?? session?.outputAt) ?? now)
  const status = nonEmpty(session?.status) ?? 'idle'
  out.push({
    id: `${trackKey}:session:1`,
    kind: status === 'blocked' ? 'approval' : 'llm',
    name: identity.label,
    startedAt,
    endedAt,
    durationMs: Math.max(0, endedAt - startedAt),
    status: status === 'working' || status === 'running' ? 'running' : (status === 'blocked' ? 'blocked' : 'ok'),
    inputTokens: Number.isFinite(session?.metrics?.inputTokens) ? Math.trunc(session.metrics.inputTokens) : null,
    outputTokens: Number.isFinite(session?.metrics?.outputTokens) ? Math.trunc(session.metrics.outputTokens) : null,
    error: null,
  })
  return out
}

/**
 * Build a concurrent multi-agent execution waterfall across sessions from any runtime
 * (`dsh-native`, `dsh-subagent`, `acp`, `herdr`), preserving parent -> child hierarchy and
 * collecting trajectory anomalies across all included tracks.
 */
export function buildMultiAgentWaterfall(sessions = [], options = {}) {
  const now = toTimestampMs(options?.now) ?? Date.now()
  const teamIdFilter = nonEmpty(options?.teamId)
  const limit = Number.isInteger(options?.limit) && options.limit > 0 ? options.limit : DEFAULT_WATERFALL_LIMIT

  const rawList = Array.isArray(sessions) ? sessions.filter(isObject) : []
  const filtered = teamIdFilter
    ? rawList.filter((s) => (
      nonEmpty(s.teamId) === teamIdFilter
      || nonEmpty(s.rootSessionId) === teamIdFilter
      || nonEmpty(s.parentSessionId) === teamIdFilter
    ))
    : rawList

  const built = []
  const anomalies = []

  for (let i = 0; i < filtered.length; i += 1) {
    const session = filtered[i]
    const identity = inferIdentity(session)
    const spans = normalizeTrackSpans(session, identity, now)
    spans.sort((a, b) => (a.startedAt - b.startedAt) || (a.endedAt - b.endedAt))

    let trackStart = toTimestampMs(session.startedAt)
    let trackEnd = toTimestampMs(session.endedAt)
    if (Array.isArray(session.events)) {
      for (const ev of session.events) {
        if (!isObject(ev)) continue
        const ts = toTimestampMs(ev.time ?? ev.timestamp ?? ev.at)
        if (ts === null) continue
        if (trackStart === null || ts < trackStart) trackStart = ts
        if (trackEnd === null || ts > trackEnd) trackEnd = ts
      }
    }
    for (const sp of spans) {
      if (trackStart === null || sp.startedAt < trackStart) trackStart = sp.startedAt
      if (trackEnd === null || sp.endedAt > trackEnd) trackEnd = sp.endedAt
    }
    if (trackStart === null) trackStart = toTimestampMs(session.stateSince ?? session.lastActivityAt) ?? now
    if (trackEnd === null) trackEnd = Math.max(trackStart, toTimestampMs(session.lastActivityAt ?? session.outputAt) ?? now)
    if (trackEnd < trackStart) trackEnd = trackStart

    const trackMetrics = isObject(session.metrics) ? { ...session.metrics } : {}
    const trackAnomalies = detectSessionAnomalies(session, { now })
    anomalies.push(...trackAnomalies)

    built.push({
      id: identity.paneId ?? identity.sessionId ?? `track-${i}`,
      sessionId: identity.sessionId,
      paneId: identity.paneId,
      parentSessionId: nonEmpty(session.parentSessionId) ?? null,
      rootSessionId: nonEmpty(session.rootSessionId) ?? null,
      teamId: nonEmpty(session.teamId) ?? null,
      runtime: identity.runtime,
      label: identity.label,
      status: nonEmpty(session.status) ?? 'unknown',
      provider: identity.provider,
      model: identity.model,
      startedAt: trackStart,
      endedAt: trackEnd,
      durationMs: Math.max(0, trackEnd - trackStart),
      metrics: trackMetrics,
      spans,
    })
  }

  // Order tracks hierarchically: root tracks by startedAt, with child subagent tracks immediately beneath their parent.
  const bySessionId = new Map()
  for (const t of built) {
    if (t.sessionId) bySessionId.set(t.sessionId, t)
    if (t.paneId && !bySessionId.has(t.paneId)) bySessionId.set(t.paneId, t)
  }

  const childrenMap = new Map()
  const roots = []
  for (const t of built) {
    const parent = t.parentSessionId ? bySessionId.get(t.parentSessionId) : null
    if (parent && parent !== t) {
      const list = childrenMap.get(parent.id) ?? []
      list.push(t)
      childrenMap.set(parent.id, list)
    } else {
      roots.push(t)
    }
  }

  const byStart = (a, b) => (a.startedAt - b.startedAt) || a.id.localeCompare(b.id)
  roots.sort(byStart)
  const ordered = []
  const visited = new Set()
  const visit = (track) => {
    if (visited.has(track.id)) return
    visited.add(track.id)
    ordered.push(track)
    const kids = childrenMap.get(track.id)
    if (kids) {
      kids.sort(byStart)
      for (const kid of kids) visit(kid)
    }
  }
  for (const root of roots) visit(root)
  for (const t of built) visit(t) // cycle safety

  const tracks = ordered.slice(0, limit)
  const keptIds = new Set(tracks.map((t) => t.paneId ?? t.sessionId ?? t.id))
  const scopedAnomalies = anomalies.filter((a) => keptIds.has(a.paneId ?? a.sessionId))

  let startedAt = null
  let endedAt = null
  for (const t of tracks) {
    if (startedAt === null || t.startedAt < startedAt) startedAt = t.startedAt
    if (endedAt === null || t.endedAt > endedAt) endedAt = t.endedAt
  }
  if (startedAt === null) startedAt = now
  if (endedAt === null) endedAt = startedAt

  return {
    startedAt,
    endedAt,
    totalDurationMs: Math.max(0, endedAt - startedAt),
    tracks,
    anomalies: scopedAnomalies,
  }
}

function otelAttr(key, value) {
  if (value === undefined || value === null) return null
  if (typeof value === 'boolean') return { key, value: { boolValue: value } }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Number.isInteger(value)) return { key, value: { intValue: value } }
    return { key, value: { doubleValue: value } }
  }
  return { key, value: { stringValue: String(value) } }
}

function msToUnixNanoString(ms) {
  const safeMs = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? Math.floor(ms) : 0
  return String(BigInt(safeMs) * 1_000_000n)
}

function inferGenAiSystem(track) {
  const raw = String(track?.provider || track?.model || track?.runtime || '').toLowerCase()
  if (raw.includes('anthropic') || raw.includes('claude')) return 'anthropic'
  if (raw.includes('openai') || raw.includes('gpt') || raw.includes('codex')) return 'openai'
  if (raw.includes('google') || raw.includes('gemini')) return 'google'
  if (raw.includes('deepseek') || raw.includes('dsh')) return 'deepseek'
  return nonEmpty(track?.provider) ?? 'dsh'
}

function operationNameForSpan(kind) {
  switch (String(kind || '').toLowerCase()) {
    case 'llm':
    case 'model':
      return 'chat'
    case 'tool':
    case 'read':
    case 'edit':
    case 'bash':
    case 'search':
    case 'mcp':
      return 'execute_tool'
    case 'approval':
    case 'wait':
      return 'human_approval'
    default:
      return 'invoke_agent'
  }
}

/**
 * Export a multi-agent waterfall into an OpenTelemetry OTLP/JSON trace following
 * OpenTelemetry GenAI semantic conventions (`gen_ai.*` + `dsh.*`).
 */
export function exportOtelGenAiTrace(waterfall, options = {}) {
  const serviceName = nonEmpty(options?.serviceName) ?? 'dsh-fleet'
  const serviceVersion = nonEmpty(options?.serviceVersion) ?? '19.0.0'
  const tracks = Array.isArray(waterfall?.tracks) ? waterfall.tracks : []

  const traceSeed = tracks.map((t) => t.sessionId ?? t.id).join('|') || `${waterfall?.startedAt ?? 0}:${serviceName}`
  const traceId = deterministicHex(`trace:${traceSeed}`, 16)

  // Map sessionId & paneId -> deterministic track spanId so child subagents link parentSpanId cleanly.
  const trackSpanIdByKey = new Map()
  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i]
    const spanId = deterministicHex(`track:${traceId}:${track.id ?? i}`, 8)
    trackSpanIdByKey.set(track.id, spanId)
    if (track.sessionId) trackSpanIdByKey.set(track.sessionId, spanId)
    if (track.paneId) trackSpanIdByKey.set(track.paneId, spanId)
  }

  const otelSpans = []
  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i]
    const trackSpanId = trackSpanIdByKey.get(track.id)
    const parentTrackSpanId = track.parentSessionId ? (trackSpanIdByKey.get(track.parentSessionId) ?? null) : null
    const system = inferGenAiSystem(track)
    const model = nonEmpty(track.model ?? track.metrics?.model) ?? 'unknown'
    const sessionId = track.sessionId ?? track.paneId ?? track.id
    const runtime = nonEmpty(track.runtime) ?? 'unknown'
    const teamId = nonEmpty(track.teamId) ?? ''

    const trackInputTokens = Number.isFinite(track.metrics?.inputTokens)
      ? Math.max(0, Math.trunc(track.metrics.inputTokens))
      : (Array.isArray(track.spans)
        ? track.spans.reduce((acc, sp) => acc + (Number.isFinite(sp?.inputTokens) ? Math.max(0, Math.trunc(sp.inputTokens)) : 0), 0)
        : 0)
    const trackOutputTokens = Number.isFinite(track.metrics?.outputTokens)
      ? Math.max(0, Math.trunc(track.metrics.outputTokens))
      : (Array.isArray(track.spans)
        ? track.spans.reduce((acc, sp) => acc + (Number.isFinite(sp?.outputTokens) ? Math.max(0, Math.trunc(sp.outputTokens)) : 0), 0)
        : 0)

    const trackAttrs = [
      otelAttr('gen_ai.system', system),
      otelAttr('gen_ai.request.model', model),
      otelAttr('gen_ai.operation.name', 'invoke_agent'),
      otelAttr('gen_ai.usage.input_tokens', trackInputTokens),
      otelAttr('gen_ai.usage.output_tokens', trackOutputTokens),
      otelAttr('dsh.session.id', sessionId),
      otelAttr('dsh.runtime', runtime),
      otelAttr('dsh.team.id', teamId),
      ...(track.parentSessionId ? [otelAttr('dsh.parent.session.id', track.parentSessionId)] : []),
    ].filter(Boolean)

    const trackStart = track.startedAt ?? waterfall?.startedAt ?? 0
    const trackEnd = Math.max(trackStart, track.endedAt ?? trackStart)
    const trackHasError = track.status === 'error' || (Array.isArray(track.spans) && track.spans.some((sp) => sp?.status === 'error'))

    otelSpans.push({
      traceId,
      spanId: trackSpanId,
      ...(parentTrackSpanId ? { parentSpanId: parentTrackSpanId } : {}),
      name: `invoke_agent ${track.label || sessionId}`,
      kind: 1, // SPAN_KIND_INTERNAL
      startTimeUnixNano: msToUnixNanoString(trackStart),
      endTimeUnixNano: msToUnixNanoString(trackEnd),
      attributes: trackAttrs,
      status: { code: trackHasError ? 2 : 1 },
    })

    const childSpans = Array.isArray(track.spans) ? track.spans : []
    for (let j = 0; j < childSpans.length; j += 1) {
      const sp = childSpans[j]
      if (!isObject(sp)) continue
      const childSpanId = deterministicHex(`span:${traceId}:${track.id ?? i}:${sp.id ?? j}:${j}`, 8)
      const opName = operationNameForSpan(sp.kind)
      const spStart = sp.startedAt ?? trackStart
      const spEnd = Math.max(spStart, sp.endedAt ?? spStart)
      const spAttrs = [
        otelAttr('gen_ai.system', system),
        otelAttr('gen_ai.request.model', model),
        otelAttr('gen_ai.operation.name', opName),
        ...(Number.isFinite(sp.inputTokens) ? [otelAttr('gen_ai.usage.input_tokens', Math.max(0, Math.trunc(sp.inputTokens)))] : []),
        ...(Number.isFinite(sp.outputTokens) ? [otelAttr('gen_ai.usage.output_tokens', Math.max(0, Math.trunc(sp.outputTokens)))] : []),
        otelAttr('dsh.session.id', sessionId),
        otelAttr('dsh.runtime', runtime),
        otelAttr('dsh.team.id', teamId),
        otelAttr('dsh.span.kind', nonEmpty(sp.kind) ?? 'llm'),
      ].filter(Boolean)

      const isErr = sp.status === 'error' || Boolean(sp.error)
      otelSpans.push({
        traceId,
        spanId: childSpanId,
        parentSpanId: trackSpanId,
        name: nonEmpty(sp.name) ?? opName,
        kind: 3, // SPAN_KIND_CLIENT
        startTimeUnixNano: msToUnixNanoString(spStart),
        endTimeUnixNano: msToUnixNanoString(spEnd),
        attributes: spAttrs,
        status: isErr
          ? { code: 2, ...(sp.error ? { message: String(sp.error) } : {}) }
          : { code: 1 },
      })
    }
  }

  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            otelAttr('service.name', serviceName),
            otelAttr('service.version', serviceVersion),
          ],
        },
        scopeSpans: [
          {
            scope: {
              name: 'dsh-fleet',
              version: '19.0.0',
            },
            spans: otelSpans,
          },
        ],
      },
    ],
  }
}
