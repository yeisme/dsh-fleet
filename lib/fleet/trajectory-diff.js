/**
 * Pure Dual Trajectory Diff Engine (`lib/fleet/trajectory-diff.js`).
 *
 * Pure ESM with zero external dependencies. Normalizes waterfall tracks or raw
 * session trajectories from any runtime (`dsh-native`, `dsh-subagent`, `acp`,
 * `acp-subagent`, `herdr`), computes KPI deltas, aligns steps sequentially,
 * locates the first divergence point, and compares tool sets.
 */

const TOOL_SPAN_KINDS = new Set(['tool', 'read', 'edit', 'bash', 'search', 'mcp'])

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

function finiteNumber(value, fallback = 0) {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

function nonNegNumber(value, fallback = 0) {
  const num = finiteNumber(value, fallback)
  return num >= 0 ? num : fallback
}

function roundUsd(value) {
  return Number(finiteNumber(value, 0).toFixed(6))
}

function normalizeSpanKind(raw) {
  const k = nonEmpty(raw)?.toLowerCase() ?? 'llm'
  if (k === 'model' || k === 'chat' || k === 'assistant') return 'llm'
  if (k === 'approval' || k === 'wait') return 'wait'
  if (TOOL_SPAN_KINDS.has(k)) return 'tool'
  return k
}

function normalizeSpanStatus(span) {
  const raw = nonEmpty(span?.status ?? span?.outcome)?.toLowerCase()
  if (span?.isError === true || Boolean(span?.error) || raw === 'failed' || raw === 'error') return 'error'
  if (raw === 'blocked' || raw === 'waiting') return 'blocked'
  if (raw === 'aborted' || raw === 'cancelled' || raw === 'canceled') return 'aborted'
  if (raw === 'running' || raw === 'working') return 'running'
  return raw ?? 'ok'
}

function extractSpansFromEvents(events, trackKey) {
  if (!Array.isArray(events) || events.length === 0) return []
  const spans = []
  let idx = 0
  for (const ev of events) {
    if (!isObject(ev)) continue
    const type = nonEmpty(ev.type)
    const data = isObject(ev.data) ? ev.data : {}
    const ts = finiteNumber(ev.time ?? ev.timestamp ?? ev.at, 0)
    if (type === 'tool/call') {
      spans.push({
        id: `${trackKey}:ev:${++idx}`,
        kind: 'tool',
        name: nonEmpty(data.name ?? data.toolName) ?? 'tool',
        status: 'ok',
        durationMs: nonNegNumber(data.durationMs, 0),
        inputTokens: 0,
        outputTokens: 0,
        error: null,
        startedAt: ts,
        endedAt: ts,
      })
    } else if (type === 'tool/result') {
      const isErr = data.isError === true || data.message?.isError === true || Boolean(data.error)
      const dur = nonNegNumber(data.meta?.durationMs ?? data.durationMs, 0)
      const last = spans[spans.length - 1]
      if (last && last.kind === 'tool' && last.durationMs === 0) {
        last.durationMs = dur
        if (isErr) {
          last.status = 'error'
          last.error = nonEmpty(typeof data.error === 'string' ? data.error : data.error?.message) ?? 'tool error'
        }
      } else {
        spans.push({
          id: `${trackKey}:ev:${++idx}`,
          kind: 'tool',
          name: nonEmpty(data.meta?.name ?? data.toolName) ?? 'tool',
          status: isErr ? 'error' : 'ok',
          durationMs: dur,
          inputTokens: 0,
          outputTokens: 0,
          error: isErr ? (nonEmpty(typeof data.error === 'string' ? data.error : data.error?.message) ?? 'tool error') : null,
          startedAt: ts,
          endedAt: ts + dur,
        })
      }
    } else if (type === 'assistant/message') {
      const usage = isObject(data.usage) ? data.usage : (isObject(data.message?.usage) ? data.message.usage : null)
      spans.push({
        id: `${trackKey}:ev:${++idx}`,
        kind: 'llm',
        name: nonEmpty(data.model ?? data.message?.source?.model) ?? 'assistant-step',
        status: data.interrupted ? 'aborted' : 'ok',
        durationMs: nonNegNumber(data.durationMs, 0),
        inputTokens: nonNegNumber(usage?.inputTokens ?? usage?.input_tokens, 0),
        outputTokens: nonNegNumber(usage?.outputTokens ?? usage?.output_tokens, 0),
        error: null,
        startedAt: ts,
        endedAt: ts,
      })
    } else if (type === 'turn/end' && nonEmpty(data.reason?.kind ?? data.reason) === 'error') {
      spans.push({
        id: `${trackKey}:ev:${++idx}`,
        kind: 'llm',
        name: 'turn-error',
        status: 'error',
        durationMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        error: nonEmpty(data.reason?.error?.message ?? data.message) ?? 'turn failed',
        startedAt: ts,
        endedAt: ts,
      })
    }
  }
  return spans
}

/**
 * Normalize either a waterfall track object or a raw trajectory descriptor
 * (`{ sessionId, runtime, label, spans, metrics, anomalies }`) into a canonical form.
 */
export function normalizeTrajectoryTrack(rawTrack, fallbackId = 'track') {
  const track = isObject(rawTrack) ? rawTrack : {}
  const paneId = nonEmpty(track.paneId ?? track.id) ?? null
  const sessionId = nonEmpty(track.sessionId)
    ?? (paneId ? paneId.replace(/^(?:dsh|acp):/i, '') : null)
    ?? fallbackId
  const id = paneId ?? sessionId
  const runtime = nonEmpty(track.runtime) ?? 'unknown'
  const label = nonEmpty(track.label ?? track.title ?? track.name) ?? id
  const model = nonEmpty(track.model ?? track.agent?.model ?? track.metrics?.model) ?? null
  const status = nonEmpty(track.status) ?? 'unknown'

  let rawSpans = Array.isArray(track.spans) ? track.spans.filter(isObject) : []
  if (rawSpans.length === 0 && Array.isArray(track.steps)) {
    rawSpans = track.steps.filter(isObject)
  }
  if (rawSpans.length === 0 && Array.isArray(track.events)) {
    rawSpans = extractSpansFromEvents(track.events, id)
  }

  const spans = rawSpans.map((sp, index) => {
    const kind = normalizeSpanKind(sp.kind ?? sp.type)
    const name = nonEmpty(sp.name ?? sp.toolName ?? sp.label ?? sp.verb) ?? kind
    const spanStatus = normalizeSpanStatus(sp)
    const startedAt = Number.isFinite(Number(sp.startedAt ?? sp.startMs)) ? Math.floor(Number(sp.startedAt ?? sp.startMs)) : null
    const rawEndedAt = Number.isFinite(Number(sp.endedAt ?? sp.endMs)) ? Math.floor(Number(sp.endedAt ?? sp.endMs)) : null
    const explicitDur = Number.isFinite(Number(sp.durationMs ?? sp.ms)) && Number(sp.durationMs ?? sp.ms) >= 0
      ? Math.round(Number(sp.durationMs ?? sp.ms))
      : null
    const durationMs = explicitDur !== null
      ? explicitDur
      : (startedAt !== null && rawEndedAt !== null ? Math.max(0, rawEndedAt - startedAt) : 0)
    const endedAt = rawEndedAt !== null ? rawEndedAt : (startedAt !== null ? startedAt + durationMs : null)
    return {
      id: nonEmpty(sp.id) ?? `${id}:step:${index}`,
      index,
      kind,
      name,
      status: spanStatus,
      durationMs,
      inputTokens: nonNegNumber(sp.inputTokens ?? sp.input_tokens, 0),
      outputTokens: nonNegNumber(sp.outputTokens ?? sp.output_tokens, 0),
      error: nonEmpty(sp.error) ?? null,
      startedAt,
      endedAt,
    }
  })

  const m = isObject(track.metrics) ? track.metrics : {}
  const spanDurationSum = spans.reduce((acc, sp) => acc + sp.durationMs, 0)
  const startedAt = Number.isFinite(Number(track.startedAt)) ? Math.floor(Number(track.startedAt)) : null
  const endedAt = Number.isFinite(Number(track.endedAt)) ? Math.floor(Number(track.endedAt)) : null
  const durationMs = Number.isFinite(Number(track.durationMs)) && Number(track.durationMs) >= 0
    ? Math.round(Number(track.durationMs))
    : (startedAt !== null && endedAt !== null && endedAt >= startedAt
      ? Math.round(endedAt - startedAt)
      : spanDurationSum)

  const spanInputSum = spans.reduce((acc, sp) => acc + sp.inputTokens, 0)
  const spanOutputSum = spans.reduce((acc, sp) => acc + sp.outputTokens, 0)
  const inputTokens = m.inputTokens !== undefined || m.uncachedInputTokens !== undefined
    ? nonNegNumber(m.inputTokens ?? m.uncachedInputTokens, 0)
    : spanInputSum
  const outputTokens = m.outputTokens !== undefined
    ? nonNegNumber(m.outputTokens, 0)
    : spanOutputSum
  const cacheReadTokens = nonNegNumber(m.cacheReadTokens ?? m.cache_read_tokens, 0)
  const cacheWriteTokens = nonNegNumber(m.cacheWriteTokens ?? m.cache_write_tokens, 0)
  const totalTokens = m.totalTokens !== undefined
    ? nonNegNumber(m.totalTokens, 0)
    : (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens)

  const toolSpans = spans.filter((sp) => sp.kind === 'tool')
  const errorSpans = spans.filter((sp) => sp.status === 'error' || Boolean(sp.error))
  const llmSpans = spans.filter((sp) => sp.kind === 'llm')

  const turns = m.turns !== undefined ? nonNegNumber(m.turns, 0) : Math.max(llmSpans.length, spans.length > 0 ? 1 : 0)
  const steps = m.steps !== undefined ? nonNegNumber(m.steps, 0) : spans.length
  const toolCalls = m.toolCalls !== undefined ? nonNegNumber(m.toolCalls, 0) : toolSpans.length
  const errors = m.errorCount !== undefined || m.errors !== undefined
    ? nonNegNumber(m.errorCount ?? m.errors, 0)
    : errorSpans.length
  const anomaliesCount = Array.isArray(track.anomalies)
    ? track.anomalies.length
    : nonNegNumber(m.anomalies ?? track.anomalyCount, 0)
  const costUsd = roundUsd(m.costUsd ?? m.cost_usd ?? track.costUsd ?? 0)

  const toolNames = new Set()
  for (const sp of toolSpans) {
    if (sp.name) toolNames.add(sp.name)
  }

  return {
    id,
    sessionId,
    paneId,
    runtime,
    label,
    model,
    status,
    durationMs,
    metrics: {
      durationMs,
      turns,
      steps,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens,
      costUsd,
      toolCalls,
      errors,
      anomalies: anomaliesCount,
    },
    toolNames: [...toolNames].sort(),
    spans,
  }
}

function normStepKey(name) {
  return String(name ?? '').trim().toLowerCase()
}

function classifyStepPair(leftSpan, rightSpan) {
  if (leftSpan && !rightSpan) {
    return { status: 'only-left', reason: `仅基准轨道包含步骤 ${leftSpan.name}` }
  }
  if (!leftSpan && rightSpan) {
    return { status: 'only-right', reason: `仅对比轨道包含步骤 ${rightSpan.name}` }
  }
  if (leftSpan.kind !== rightSpan.kind) {
    return {
      status: 'diverged',
      reason: `步骤类型分歧 (${leftSpan.kind} -> ${rightSpan.kind})`,
    }
  }
  if (normStepKey(leftSpan.name) !== normStepKey(rightSpan.name)) {
    return {
      status: 'diverged',
      reason: `步骤动作分歧 (${leftSpan.name} -> ${rightSpan.name})`,
    }
  }
  const leftErr = leftSpan.status === 'error' || Boolean(leftSpan.error)
  const rightErr = rightSpan.status === 'error' || Boolean(rightSpan.error)
  if (leftErr !== rightErr || leftSpan.status !== rightSpan.status) {
    return {
      status: 'diverged',
      reason: `步骤状态分歧 (${leftSpan.status} -> ${rightSpan.status})`,
    }
  }
  return { status: 'same', reason: null }
}

/**
 * Compare two normalized or raw agent trajectories and return KPI deltas,
 * sequential step alignment, first divergence info, and tool set diffs.
 */
export function compareTrajectories(leftTrack, rightTrack) {
  const left = normalizeTrajectoryTrack(leftTrack, 'left')
  const right = normalizeTrajectoryTrack(rightTrack, 'right')

  const deltas = {
    durationDeltaMs: right.metrics.durationMs - left.metrics.durationMs,
    turnsDelta: right.metrics.turns - left.metrics.turns,
    stepsDelta: right.metrics.steps - left.metrics.steps,
    tokensDelta: right.metrics.totalTokens - left.metrics.totalTokens,
    cacheReadDelta: right.metrics.cacheReadTokens - left.metrics.cacheReadTokens,
    costDeltaUsd: roundUsd(right.metrics.costUsd - left.metrics.costUsd),
    toolCallsDelta: right.metrics.toolCalls - left.metrics.toolCalls,
    errorsDelta: right.metrics.errors - left.metrics.errors,
    anomaliesDelta: right.metrics.anomalies - left.metrics.anomalies,
  }

  const maxLen = Math.max(left.spans.length, right.spans.length)
  const rows = []
  let firstDivergenceIndex = null
  let firstDivergenceReason = null
  let sameSteps = 0
  let divergedSteps = 0
  let onlyLeftSteps = 0
  let onlyRightSteps = 0

  for (let i = 0; i < maxLen; i += 1) {
    const leftSpan = left.spans[i] ?? null
    const rightSpan = right.spans[i] ?? null
    const { status, reason } = classifyStepPair(leftSpan, rightSpan)

    if (status === 'same') sameSteps += 1
    else if (status === 'diverged') divergedSteps += 1
    else if (status === 'only-left') onlyLeftSteps += 1
    else if (status === 'only-right') onlyRightSteps += 1

    if (firstDivergenceIndex === null && status !== 'same') {
      firstDivergenceIndex = i
      firstDivergenceReason = reason
    }

    rows.push({
      index: i,
      status,
      reason,
      durationDeltaMs: leftSpan && rightSpan ? (rightSpan.durationMs - leftSpan.durationMs) : null,
      left: leftSpan,
      right: rightSpan,
    })
  }

  const leftToolSet = new Set(left.toolNames)
  const rightToolSet = new Set(right.toolNames)
  const sharedTools = left.toolNames.filter((name) => rightToolSet.has(name)).sort()
  const leftOnlyTools = left.toolNames.filter((name) => !rightToolSet.has(name)).sort()
  const rightOnlyTools = right.toolNames.filter((name) => !leftToolSet.has(name)).sort()

  return {
    ok: true,
    left: {
      id: left.id,
      sessionId: left.sessionId,
      paneId: left.paneId,
      runtime: left.runtime,
      label: left.label,
      model: left.model,
      status: left.status,
      durationMs: left.durationMs,
      metrics: left.metrics,
      stepCount: left.spans.length,
    },
    right: {
      id: right.id,
      sessionId: right.sessionId,
      paneId: right.paneId,
      runtime: right.runtime,
      label: right.label,
      model: right.model,
      status: right.status,
      durationMs: right.durationMs,
      metrics: right.metrics,
      stepCount: right.spans.length,
    },
    deltas,
    firstDivergenceIndex,
    firstDivergenceReason,
    sharedTools,
    leftOnlyTools,
    rightOnlyTools,
    steps: rows,
    rows,
    summary: {
      totalRows: rows.length,
      sameSteps,
      divergedSteps,
      onlyLeftSteps,
      onlyRightSteps,
      identical: firstDivergenceIndex === null,
    },
  }
}
