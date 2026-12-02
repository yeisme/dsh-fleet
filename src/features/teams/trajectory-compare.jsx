/**
 * V20 Dual Trajectory Diff & Git Checkpoint Time-Travel Panel.
 *
 * Flat 2-section layout (card nesting <= 2), 100% opaque surfaces, and AppleSelect pickers.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { AppleSelect } from '../../ui/primitives/apple-select.jsx'
import { UnifiedDiffViewer } from '../../ui/primitives/unified-diff-viewer.jsx'
import {
  IconBookmark,
  IconCheck,
  IconClose,
  IconDiff,
  IconExternal,
  IconGitBranch,
  IconHistory,
  IconRefresh,
  IconSpinner,
} from '../../fleet/icons.jsx'

const ALL_SESSIONS = '__all__'
const TOOL_KINDS = new Set(['tool', 'tool_call', 'exec', 'command', 'read', 'edit', 'bash', 'search', 'mcp'])

function num(v, fallback = 0) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function formatDurationMs(ms) {
  if (!Number.isFinite(ms)) return '—'
  const abs = Math.abs(ms)
  if (abs < 1000) return `${Math.round(abs)}ms`
  const sec = abs / 1000
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`
  const min = Math.floor(sec / 60)
  const rem = Math.round(sec % 60)
  return rem ? `${min}m ${rem}s` : `${min}m`
}

function formatSignedDuration(ms) {
  if (!Number.isFinite(ms) || ms === 0) return '0ms'
  return `${ms > 0 ? '+' : '-'}${formatDurationMs(ms)}`
}

function formatSignedInt(n) {
  if (!Number.isFinite(n) || n === 0) return '0'
  const abs = Math.abs(n)
  const compact = abs >= 1000 ? `${(abs / 1000).toFixed(1)}k` : String(Math.round(abs))
  return `${n > 0 ? '+' : '-'}${compact}`
}

function formatSignedUsd(v) {
  if (!Number.isFinite(v) || Math.abs(v) < 0.0001) return '$0.00'
  return `${v > 0 ? '+' : '-'}$${Math.abs(v).toFixed(4).replace(/0+$/, '').replace(/\.$/, '.00')}`
}

function formatTimestamp(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return '刚刚'
  try {
    const d = new Date(ts)
    const pad = (n) => String(n).padStart(2, '0')
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  } catch {
    return '刚刚'
  }
}

function normalizeTrackForDiff(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      sessionId: '',
      label: '未命名轨道',
      runtime: 'herdr',
      durationMs: 0,
      turns: 0,
      tokens: 0,
      cacheRead: 0,
      costUsd: 0,
      toolCalls: 0,
      errors: 0,
      anomalies: 0,
      spans: [],
      tools: new Set(),
    }
  }
  const spans = Array.isArray(raw.spans) ? raw.spans : (Array.isArray(raw.steps) ? raw.steps : [])
  let tokens = num(raw.metrics?.usage?.totalTokens ?? raw.tokens, 0)
  let cacheRead = num(raw.metrics?.usage?.cacheReadTokens ?? raw.cacheReadTokens, 0)
  let toolCalls = num(raw.metrics?.activity?.toolCalls ?? raw.toolCalls, 0)
  let errors = 0
  let spanTokens = 0
  let spanTools = 0
  const tools = new Set()

  const normalizedSpans = spans.map((sp, idx) => {
    const kind = String(sp?.kind || sp?.type || 'llm').toLowerCase()
    const name = String(sp?.name || sp?.title || sp?.toolName || kind || `step-${idx + 1}`).trim()
    const status = String(sp?.status || (sp?.error ? 'error' : 'ok')).toLowerCase()
    const isErr = Boolean(sp?.error || status === 'error' || status === 'failed')
    if (isErr) errors += 1
    if (TOOL_KINDS.has(kind)) {
      spanTools += 1
      tools.add(name)
    }
    const inT = num(sp?.inputTokens, 0)
    const outT = num(sp?.outputTokens, 0)
    spanTokens += inT + outT
    const dur = Number.isFinite(sp?.durationMs)
      ? sp.durationMs
      : (Number.isFinite(sp?.startedAt) && Number.isFinite(sp?.endedAt) ? Math.max(0, sp.endedAt - sp.startedAt) : 0)
    return {
      id: String(sp?.id || `step-${idx}`),
      kind,
      name,
      status: isErr ? 'error' : status,
      error: sp?.error ? String(sp.error) : '',
      durationMs: dur,
      tokens: inT + outT,
    }
  })

  if (tokens === 0 && spanTokens > 0) tokens = spanTokens
  if (toolCalls === 0 && spanTools > 0) toolCalls = spanTools
  const durationMs = Number.isFinite(raw.durationMs)
    ? raw.durationMs
    : (Number.isFinite(raw.startedAt) && Number.isFinite(raw.endedAt)
      ? Math.max(0, raw.endedAt - raw.startedAt)
      : normalizedSpans.reduce((acc, s) => acc + s.durationMs, 0))
  const turns = num(raw.metrics?.activity?.turns ?? raw.turns, Math.max(1, normalizedSpans.length))
  const costUsd = num(raw.metrics?.usage?.costUsd ?? raw.costUsd, 0)
  const anomalies = Array.isArray(raw.anomalies) ? raw.anomalies.length : num(raw.anomalyCount, 0)

  return {
    sessionId: String(raw.sessionId || raw.paneId || raw.id || ''),
    label: String(raw.label || raw.title || raw.sessionId || raw.id || '未命名轨道'),
    runtime: String(raw.runtime || raw.engine || 'herdr'),
    durationMs,
    turns,
    tokens,
    cacheRead,
    costUsd,
    toolCalls,
    errors,
    anomalies,
    spans: normalizedSpans,
    tools,
  }
}

/**
 * Pure client-side trajectory comparator (offline/loading fallback matching lib/fleet/trajectory-diff.js).
 */
export function compareTrajectoriesClient(leftRaw, rightRaw) {
  const left = normalizeTrackForDiff(leftRaw)
  const right = normalizeTrackForDiff(rightRaw)
  const maxLen = Math.max(left.spans.length, right.spans.length)
  const rows = []
  let firstDivergenceIndex = -1
  let firstDivergenceReason = ''

  for (let i = 0; i < maxLen; i += 1) {
    const l = left.spans[i] || null
    const r = right.spans[i] || null
    let status = 'same'
    let reason = ''
    if (l && !r) {
      status = 'only-left'
      reason = '仅基准轨道存在该步骤'
    } else if (!l && r) {
      status = 'only-right'
      reason = '仅对比轨道存在该步骤'
    } else if (l && r) {
      if (l.kind !== r.kind) {
        status = 'diverged'
        reason = `类型变化 (${l.kind} -> ${r.kind})`
      } else if (l.name !== r.name) {
        status = 'diverged'
        reason = `步骤不同 (${l.name} vs ${r.name})`
      } else if ((l.status === 'error') !== (r.status === 'error')) {
        status = 'diverged'
        reason = l.status === 'error' ? '基准报错而对比正常' : '对比轨道出现报错'
      }
    }
    if (status !== 'same' && firstDivergenceIndex === -1) {
      firstDivergenceIndex = i
      firstDivergenceReason = reason
    }
    rows.push({ index: i, status, reason, left: l, right: r })
  }

  const sharedTools = [...left.tools].filter((t) => right.tools.has(t))
  const leftOnlyTools = [...left.tools].filter((t) => !right.tools.has(t))
  const rightOnlyTools = [...right.tools].filter((t) => !left.tools.has(t))

  return {
    source: 'client',
    left: { sessionId: left.sessionId, label: left.label, runtime: left.runtime },
    right: { sessionId: right.sessionId, label: right.label, runtime: right.runtime },
    deltas: {
      durationDeltaMs: right.durationMs - left.durationMs,
      turnsDelta: right.turns - left.turns,
      stepsDelta: right.spans.length - left.spans.length,
      tokensDelta: right.tokens - left.tokens,
      cacheReadDelta: right.cacheRead - left.cacheRead,
      costDeltaUsd: Math.round((right.costUsd - left.costUsd) * 10000) / 10000,
      toolCallsDelta: right.toolCalls - left.toolCalls,
      errorsDelta: right.errors - left.errors,
      anomaliesDelta: right.anomalies - left.anomalies,
    },
    rows,
    firstDivergenceIndex,
    firstDivergenceReason,
    sharedTools,
    leftOnlyTools,
    rightOnlyTools,
  }
}

function normalizeServerComparison(res, leftTrack, rightTrack) {
  const payload = res?.comparison && typeof res.comparison === 'object' ? res.comparison : res
  if (!payload || typeof payload !== 'object' || payload.ok === false) return null
  const rawDeltas = payload.deltas ?? payload.summary ?? payload.metrics ?? null
  const rawRows = Array.isArray(payload.rows)
    ? payload.rows
    : (Array.isArray(payload.steps) ? payload.steps : (Array.isArray(payload.aligned) ? payload.aligned : null))
  if (!rawDeltas && !rawRows) return null
  const fallback = compareTrajectoriesClient(leftTrack, rightTrack)
  const deltas = {
    durationDeltaMs: num(rawDeltas?.durationDeltaMs, fallback.deltas.durationDeltaMs),
    turnsDelta: num(rawDeltas?.turnsDelta, fallback.deltas.turnsDelta),
    stepsDelta: num(rawDeltas?.stepsDelta, fallback.deltas.stepsDelta),
    tokensDelta: num(rawDeltas?.tokensDelta, fallback.deltas.tokensDelta),
    cacheReadDelta: num(rawDeltas?.cacheReadDelta, fallback.deltas.cacheReadDelta),
    costDeltaUsd: num(rawDeltas?.costDeltaUsd, fallback.deltas.costDeltaUsd),
    toolCallsDelta: num(rawDeltas?.toolCallsDelta, fallback.deltas.toolCallsDelta),
    errorsDelta: num(rawDeltas?.errorsDelta, fallback.deltas.errorsDelta),
    anomaliesDelta: num(rawDeltas?.anomaliesDelta, fallback.deltas.anomaliesDelta),
  }
  const rows = Array.isArray(rawRows)
    ? rawRows.map((row, idx) => ({
        index: num(row.index, idx),
        status: String(row.status || row.diff || 'same'),
        reason: String(row.reason || ''),
        left: row.left || null,
        right: row.right || null,
      }))
    : fallback.rows
  const firstDiv = Number.isInteger(payload.firstDivergenceIndex)
    ? payload.firstDivergenceIndex
    : (payload.firstDivergenceIndex === null ? -1 : fallback.firstDivergenceIndex)
  return {
    source: 'server',
    left: payload.left || fallback.left,
    right: payload.right || fallback.right,
    deltas,
    rows,
    firstDivergenceIndex: firstDiv,
    firstDivergenceReason: String(payload.firstDivergenceReason ?? fallback.firstDivergenceReason ?? ''),
    sharedTools: Array.isArray(payload.sharedTools) ? payload.sharedTools : fallback.sharedTools,
    leftOnlyTools: Array.isArray(payload.leftOnlyTools) ? payload.leftOnlyTools : fallback.leftOnlyTools,
    rightOnlyTools: Array.isArray(payload.rightOnlyTools) ? payload.rightOnlyTools : fallback.rightOnlyTools,
  }
}

const ROW_STATUS_META = Object.freeze({
  same: { label: '一致', cls: 'fl-team-tag' },
  diverged: { label: '分歧', cls: 'fl-team-tag fl-team-wn' },
  'only-left': { label: '仅基准 A', cls: 'fl-team-tag fl-team-ac' },
  'only-right': { label: '仅对比 B', cls: 'fl-team-tag fl-team-ok' },
})

const DEFAULT_COMPARE_TARGET = 'working-tree'

export function TrajectoryComparePanel({
  transport = null,
  tracks = [],
  panes = [],
  onOpenNativeChat = null,
  initialCheckpoints = null,
}) {
  const candidateTracks = useMemo(() => {
    const out = []
    const seen = new Set()
    for (const t of Array.isArray(tracks) ? tracks : []) {
      if (!t || typeof t !== 'object') continue
      const id = String(t.sessionId || t.paneId || t.id || '').trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({ ...t, _key: id, _label: String(t.label || t.title || id) })
    }
    for (const p of Array.isArray(panes) ? panes : []) {
      if (!p || typeof p !== 'object' || p.agent === null) continue
      const id = String(p.sessionId || p.id || '').trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({
        id: p.id,
        paneId: p.id,
        sessionId: id,
        runtime: p.runtime || p.engine || 'herdr',
        label: p.sessionTitle || p.title || p.agent?.display || p.agent?.name || id,
        cwd: p.cwd || '',
        status: p.status || 'idle',
        metrics: p.metrics || null,
        spans: Array.isArray(p.spans) ? p.spans : [],
        _key: id,
        _label: String(p.sessionTitle || p.title || p.agent?.display || p.agent?.name || id),
      })
    }
    return out
  }, [tracks, panes])

  const paneByKey = useMemo(() => {
    const map = new Map()
    for (const p of Array.isArray(panes) ? panes : []) {
      if (!p) continue
      if (p.id) map.set(String(p.id), p)
      if (p.sessionId) map.set(String(p.sessionId), p)
    }
    return map
  }, [panes])

  const [sessionFilter, setSessionFilter] = useState(ALL_SESSIONS)
  const [checkpoints, setCheckpoints] = useState(() => (Array.isArray(initialCheckpoints) ? initialCheckpoints : []))
  const [cpLoading, setCpLoading] = useState(false)
  const [cpBusyKey, setCpBusyKey] = useState('')
  const [cpNotice, setCpNotice] = useState('')
  const [cpError, setCpError] = useState('')
  const [diffById, setDiffById] = useState({})
  const [diffTargetById, setDiffTargetById] = useState({})
  const [openDiffId, setOpenDiffId] = useState('')
  const [confirmRestoreId, setConfirmRestoreId] = useState('')

  const [leftId, setLeftId] = useState(() => candidateTracks[0]?._key || '')
  const [rightId, setRightId] = useState(() => candidateTracks[1]?._key || candidateTracks[0]?._key || '')
  const [serverCompare, setServerCompare] = useState(null)
  const [compareLoading, setCompareLoading] = useState(false)

  useEffect(() => {
    if (candidateTracks.length === 0) return
    if (!leftId || !candidateTracks.some((t) => t._key === leftId)) {
      setLeftId(candidateTracks[0]._key)
    }
    if (!rightId || !candidateTracks.some((t) => t._key === rightId)) {
      setRightId(candidateTracks[1]?._key || candidateTracks[0]._key)
    }
  }, [candidateTracks, leftId, rightId])

  const loadCheckpoints = useCallback(async () => {
    if (typeof transport?.listCheckpoints !== 'function') return
    setCpLoading(true)
    setCpError('')
    try {
      const q = sessionFilter !== ALL_SESSIONS ? { sessionId: sessionFilter } : {}
      const res = await transport.listCheckpoints(q)
      if (res && res.ok === false) {
        setCpError(String(res.message || res.reason || '加载快照列表失败'))
        return
      }
      const list = Array.isArray(res?.checkpoints) ? res.checkpoints : (Array.isArray(res) ? res : [])
      setCheckpoints(list)
    } catch (error) {
      setCpError(String(error?.message || error || '加载快照列表失败'))
    } finally {
      setCpLoading(false)
    }
  }, [transport, sessionFilter])

  useEffect(() => {
    void loadCheckpoints()
  }, [loadCheckpoints])

  const sessionOptions = useMemo(() => {
    const opts = [{ value: ALL_SESSIONS, label: '全部会话' }]
    for (const t of candidateTracks) {
      opts.push({ value: t._key, label: t._label })
    }
    return opts
  }, [candidateTracks])

  const trackPickerOptions = useMemo(
    () => candidateTracks.map((t) => ({ value: t._key, label: t._label, badge: t.runtime || '' })),
    [candidateTracks],
  )

  const filteredCheckpoints = useMemo(() => {
    if (sessionFilter === ALL_SESSIONS) return checkpoints
    return checkpoints.filter((cp) => (
      String(cp?.sessionId || '') === sessionFilter || String(cp?.paneId || '') === sessionFilter
    ))
  }, [checkpoints, sessionFilter])

  const leftTrack = useMemo(() => candidateTracks.find((t) => t._key === leftId) || null, [candidateTracks, leftId])
  const rightTrack = useMemo(() => candidateTracks.find((t) => t._key === rightId) || null, [candidateTracks, rightId])

  useEffect(() => {
    setServerCompare(null)
    if (!leftId || !rightId || typeof transport?.compareTrajectories !== 'function') return undefined
    let cancelled = false
    setCompareLoading(true)
    Promise.resolve(transport.compareTrajectories(leftId, rightId))
      .then((res) => {
        if (cancelled) return
        const norm = normalizeServerComparison(res, leftTrack, rightTrack)
        if (norm) setServerCompare(norm)
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setCompareLoading(false) })
    return () => { cancelled = true }
  }, [transport, leftId, rightId, leftTrack, rightTrack])

  const comparison = useMemo(() => {
    if (serverCompare) return serverCompare
    if (!leftTrack && !rightTrack) return null
    return compareTrajectoriesClient(leftTrack, rightTrack)
  }, [serverCompare, leftTrack, rightTrack])

  const handleCreateCheckpoint = async () => {
    if (cpBusyKey || typeof transport?.createCheckpoint !== 'function') {
      if (typeof transport?.createCheckpoint !== 'function') setCpError('当前传输层未挂载快照接口')
      return
    }
    const targetKey = sessionFilter !== ALL_SESSIONS ? sessionFilter : (candidateTracks[0]?._key || '')
    const pane = paneByKey.get(targetKey) || panes[0] || null
    setCpBusyKey('create')
    setCpError('')
    setCpNotice('')
    try {
      const res = await transport.createCheckpoint({
        sessionId: targetKey || pane?.sessionId || pane?.id || 'workspace',
        paneId: pane?.id || targetKey || '',
        cwd: pane?.cwd || candidateTracks.find((t) => t._key === targetKey)?.cwd || '',
      })
      if (!res || res.ok === false) {
        setCpError(String(res?.message || res?.reason || '创建快照失败'))
        return
      }
      if (res.checkpoint) {
        setCheckpoints((prev) => [res.checkpoint, ...prev.filter((c) => c.id !== res.checkpoint.id)])
      } else {
        await loadCheckpoints()
      }
      setCpNotice('已创建 Git 快照')
    } catch (error) {
      setCpError(String(error?.message || error || '创建快照失败'))
    } finally {
      setCpBusyKey('')
    }
  }

  const loadCheckpointDiff = async (id, against = DEFAULT_COMPARE_TARGET) => {
    const cacheKey = `${id}::${against}`
    if (diffById[cacheKey]) return
    if (typeof transport?.diffCheckpoint !== 'function') {
      setDiffById((prev) => ({ ...prev, [cacheKey]: { stat: '', diff: '当前离线模式暂无 Diff 数据', structuredFiles: null, truncated: false } }))
      return
    }
    setCpBusyKey(`diff:${id}`)
    setCpError('')
    try {
      const res = against === DEFAULT_COMPARE_TARGET
        ? await transport.diffCheckpoint(id)
        : await transport.diffCheckpoint(id, { against })
      if (!res || res.ok === false) {
        setDiffById((prev) => ({
          ...prev,
          [cacheKey]: { stat: '', diff: String(res?.message || res?.reason || '获取 Diff 失败'), structuredFiles: null, truncated: false },
        }))
        return
      }
      setDiffById((prev) => ({
        ...prev,
        [cacheKey]: {
          stat: String(res.stat || ''),
          diff: String(res.diff || '工作区与该快照无差异'),
          structuredFiles: Array.isArray(res.structuredFiles) ? res.structuredFiles : null,
          truncated: Boolean(res.truncated),
        },
      }))
    } catch (error) {
      setDiffById((prev) => ({
        ...prev,
        [cacheKey]: { stat: '', diff: String(error?.message || error || '获取 Diff 失败'), structuredFiles: null, truncated: false },
      }))
    } finally {
      setCpBusyKey('')
    }
  }

  const handleToggleDiff = async (cp) => {
    const id = String(cp?.id || '')
    if (!id) return
    if (openDiffId === id) {
      setOpenDiffId('')
      return
    }
    setOpenDiffId(id)
    const against = diffTargetById[id] || DEFAULT_COMPARE_TARGET
    await loadCheckpointDiff(id, against)
  }

  const handleChangeDiffTarget = async (cp, nextTarget) => {
    const id = String(cp?.id || '')
    const against = String(nextTarget || DEFAULT_COMPARE_TARGET)
    if (!id) return
    setDiffTargetById((prev) => ({ ...prev, [id]: against }))
    await loadCheckpointDiff(id, against)
  }

  const handleForkFromCheckpoint = async (cp) => {
    const id = String(cp?.id || '')
    if (!id || cpBusyKey) return
    if (typeof transport?.forkSessionAtStep !== 'function') {
      setCpError('当前传输层未挂载会话分叉接口')
      return
    }
    setCpBusyKey(`fork:${id}`)
    setCpError('')
    setCpNotice('')
    try {
      const res = await transport.forkSessionAtStep({
        sessionId: cp.sessionId || cp.paneId,
        boundarySeq: cp.seq ?? cp.step ?? 0,
        label: cp.label || `Fork @ ${cp.branch || id.slice(0, 8)}`,
      })
      if (!res || res.ok === false) {
        setCpError(String(res?.message || res?.reason || '分叉会话失败'))
        return
      }
      const childId = res.childSessionId || res.sessionId
      setCpNotice(childId ? `已分叉会话 ${childId}` : '已创建分叉会话')
      if (childId && typeof onOpenNativeChat === 'function') {
        onOpenNativeChat(childId)
      }
    } catch (error) {
      setCpError(String(error?.message || error || '分叉会话失败'))
    } finally {
      setCpBusyKey('')
    }
  }

  const handleConfirmRestore = async (cp) => {
    const id = String(cp?.id || '')
    if (!id || cpBusyKey) return
    if (typeof transport?.restoreCheckpoint !== 'function') {
      setCpError('当前传输层未挂载回滚接口')
      return
    }
    setCpBusyKey(`restore:${id}`)
    setCpError('')
    setCpNotice('')
    try {
      const res = await transport.restoreCheckpoint(id, { confirm: true })
      if (!res || res.ok === false) {
        setCpError(String(res?.message || res?.reason || '回滚快照失败'))
        return
      }
      setConfirmRestoreId('')
      setCpNotice(res.safetyBackup?.id ? `已回滚至快照（自动安全备份 ${res.safetyBackup.id.slice(0, 8)}）` : '已回滚至所选快照')
      await loadCheckpoints()
    } catch (error) {
      setCpError(String(error?.message || error || '回滚快照失败'))
    } finally {
      setCpBusyKey('')
    }
  }

  return (
    <div className="fl-tt" data-trajectory-compare-panel="true">
      {/* Section A: Git Checkpoint 时间旅行 */}
      <section className="fl-tt-sec" data-timetravel-section="checkpoints" aria-label="Git Checkpoint 时间旅行">
        <header className="fl-tt-head">
          <div className="fl-team-r">
            <IconHistory size={14} />
            <strong>Git Checkpoint 时间旅行</strong>
            <span className="fl-team-d dsh-fleet-num">{filteredCheckpoints.length} 个快照</span>
          </div>
          <div className="fl-team-r fl-team-w">
            <AppleSelect
              size="compact"
              value={sessionFilter}
              options={sessionOptions}
              ariaLabel="按会话筛选快照"
              onChange={setSessionFilter}
            />
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm"
              data-tt-create-cp="true"
              disabled={Boolean(cpBusyKey)}
              onClick={() => void handleCreateCheckpoint()}
            >
              {cpBusyKey === 'create' ? <IconSpinner size={11} className="dsh-fleet-spin" /> : <IconBookmark size={11} />}
              <span>新建快照</span>
            </button>
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              data-tt-refresh-cp="true"
              disabled={cpLoading}
              title="刷新快照列表"
              onClick={() => void loadCheckpoints()}
            >
              <IconRefresh size={11} />
            </button>
          </div>
        </header>

        {(cpError || cpNotice) && (
          <div className={`fl-team-note ${cpError ? 'fl-team-er' : 'fl-team-ok'}`} role={cpError ? 'alert' : 'status'}>
            {cpError || cpNotice}
          </div>
        )}

        {cpLoading && filteredCheckpoints.length === 0 ? (
          <div className="fl-team-d fl-team-e">正在加载 Git 快照…</div>
        ) : filteredCheckpoints.length === 0 ? (
          <div className="fl-team-d fl-team-e">暂无 Git 快照，点击右上角「新建快照」即可在不动 HEAD 与暂存区的前提下保存工作树状态。</div>
        ) : (
          <div className="fl-tt-list">
            {filteredCheckpoints.map((cp) => {
              const id = String(cp.id || '')
              const fileCount = Number.isFinite(cp.fileCount) ? cp.fileCount : (Array.isArray(cp.dirtyFiles) ? cp.dirtyFiles.length : 0)
              const isConfirming = confirmRestoreId === id
              const isDiffOpen = openDiffId === id
              const compareTarget = diffTargetById[id] || DEFAULT_COMPARE_TARGET
              const diffObj = diffById[`${id}::${compareTarget}`]
              const targetOptions = [
                { value: DEFAULT_COMPARE_TARGET, label: '当前工作区' },
                { value: 'HEAD', label: 'HEAD' },
                ...checkpoints
                  .filter((other) => {
                    const oid = String(other?.id || '')
                    if (!oid || oid === id) return false
                    if (cp.cwd && other.cwd && cp.cwd !== other.cwd) return false
                    return true
                  })
                  .map((other) => ({
                    value: String(other.id),
                    label: `${other.label || other.branch || String(other.id).slice(0, 8)} · ${formatTimestamp(other.createdAt)}`,
                  })),
              ]
              return (
                <div key={id} className="fl-tt-item" data-tt-cp-id={id}>
                  <div className="fl-tt-row">
                    <div className="fl-team-r fl-team-w" style={{ flex: 1 }}>
                      <span className="fl-team-tag fl-team-ac">
                        <IconGitBranch size={10} />
                        <span>{cp.branch || '工作区'}</span>
                      </span>
                      <span className="fl-team-tag dsh-fleet-num">{fileCount} 变更文件</span>
                      <span className="fl-team-d dsh-fleet-num">
                        轮次 {cp.turn ?? 0} · 步骤 {cp.step ?? cp.seq ?? 0}
                      </span>
                      {cp.label && <span className="fl-team-m fl-team-t">{cp.label}</span>}
                      <span className="fl-team-d dsh-fleet-num">{formatTimestamp(cp.createdAt)}</span>
                    </div>
                    <div className="fl-team-r">
                      <button
                        type="button"
                        className={'dsh-fleet-btn dsh-fleet-btn--sm' + (isDiffOpen ? ' dsh-fleet-btn--active' : '')}
                        data-tt-cp-diff={id}
                        disabled={cpBusyKey === `diff:${id}`}
                        onClick={() => void handleToggleDiff(cp)}
                      >
                        <IconDiff size={11} />
                        <span>查看 Diff</span>
                      </button>
                      <button
                        type="button"
                        className="dsh-fleet-btn dsh-fleet-btn--sm"
                        data-tt-cp-fork={id}
                        disabled={Boolean(cpBusyKey)}
                        onClick={() => void handleForkFromCheckpoint(cp)}
                      >
                        {cpBusyKey === `fork:${id}` ? <IconSpinner size={11} className="dsh-fleet-spin" /> : <IconExternal size={11} />}
                        <span>从此步 Fork</span>
                      </button>
                      {isConfirming ? (
                        <>
                          <button
                            type="button"
                            className="dsh-fleet-btn dsh-fleet-btn--danger dsh-fleet-btn--sm"
                            data-tt-cp-restore-confirm={id}
                            disabled={Boolean(cpBusyKey)}
                            onClick={() => void handleConfirmRestore(cp)}
                          >
                            {cpBusyKey === `restore:${id}` ? <IconSpinner size={11} className="dsh-fleet-spin" /> : <IconCheck size={11} />}
                            <span>确认回滚</span>
                          </button>
                          <button
                            type="button"
                            className="dsh-fleet-btn dsh-fleet-btn--sm"
                            data-tt-cp-restore-cancel={id}
                            disabled={Boolean(cpBusyKey)}
                            onClick={() => setConfirmRestoreId('')}
                          >
                            <IconClose size={11} />
                            <span>取消</span>
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="dsh-fleet-btn dsh-fleet-btn--sm"
                          data-tt-cp-restore={id}
                          disabled={Boolean(cpBusyKey)}
                          onClick={() => setConfirmRestoreId(id)}
                        >
                          <IconHistory size={11} />
                          <span>回滚</span>
                        </button>
                      )}
                    </div>
                  </div>
                  {isDiffOpen && (
                    <div className="fl-tt-diff" data-tt-diff-viewer={id}>
                      <UnifiedDiffViewer
                        compact
                        files={diffObj?.structuredFiles || null}
                        diffText={diffObj?.diff || ''}
                        stat={diffObj?.stat || ''}
                        truncated={Boolean(diffObj?.truncated)}
                        loading={cpBusyKey === `diff:${id}`}
                        headerExtra={(
                          <span className="fl-tt-target-picker" data-tt-compare-target={id}>
                            <span className="fl-team-d">对比目标</span>
                            <AppleSelect
                              size="compact"
                              value={compareTarget}
                              options={targetOptions}
                              ariaLabel="选择快照对比目标"
                              onChange={(val) => void handleChangeDiffTarget(cp, val)}
                            />
                          </span>
                        )}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Section B: 双轨迹 Diff 对比 */}
      <section className="fl-tt-sec" data-timetravel-section="compare" aria-label="双轨迹 Diff 对比">
        <header className="fl-tt-head">
          <div className="fl-team-r">
            <IconDiff size={14} />
            <strong>双轨迹 Diff 对比</strong>
            {compareLoading && <IconSpinner size={11} className="dsh-fleet-spin" />}
          </div>
          <div className="fl-team-r fl-team-w">
            <span className="fl-team-d">基准轨道 A</span>
            <AppleSelect
              size="compact"
              value={leftId}
              options={trackPickerOptions}
              placeholder="选择基准轨道 A"
              ariaLabel="选择基准轨道 A"
              onChange={setLeftId}
            />
            <span className="fl-team-d">vs 对比轨道 B</span>
            <AppleSelect
              size="compact"
              value={rightId}
              options={trackPickerOptions}
              placeholder="选择对比轨道 B"
              ariaLabel="选择对比轨道 B"
              onChange={setRightId}
            />
          </div>
        </header>

        {!comparison ? (
          <div className="fl-team-d fl-team-e">暂无可对比的代理轨迹，请先运行至少一条会话。</div>
        ) : (
          <>
            <div className="fl-tt-kpis dsh-fleet-num" data-tt-kpi-strip="true">
              <div className="fl-tt-kpi">
                <span className="fl-team-d">耗时差</span>
                <strong>{formatSignedDuration(comparison.deltas.durationDeltaMs)}</strong>
              </div>
              <div className="fl-tt-kpi">
                <span className="fl-team-d">Token 差</span>
                <strong>{formatSignedInt(comparison.deltas.tokensDelta)}</strong>
              </div>
              <div className="fl-tt-kpi">
                <span className="fl-team-d">费用差</span>
                <strong>{formatSignedUsd(comparison.deltas.costDeltaUsd)}</strong>
              </div>
              <div className="fl-tt-kpi">
                <span className="fl-team-d">工具调用差</span>
                <strong>{formatSignedInt(comparison.deltas.toolCallsDelta)}</strong>
              </div>
              <div className="fl-tt-kpi">
                <span className="fl-team-d">首个分歧点</span>
                <strong title={comparison.firstDivergenceReason || '无分歧'}>
                  {comparison.firstDivergenceIndex >= 0
                    ? `第 ${comparison.firstDivergenceIndex + 1} 步`
                    : '无分歧'}
                </strong>
              </div>
            </div>

            {comparison.rows.length === 0 ? (
              <div className="fl-team-d fl-team-e">两条轨道均暂无步骤详情。</div>
            ) : (
              <div className="fl-tt-tbl" role="table" aria-label="步骤对齐对比表" data-tt-compare-table="true">
                <div className="fl-tt-tr fl-tt-tr--head" role="row">
                  <span role="columnheader">#</span>
                  <span role="columnheader">基准轨道 A ({comparison.left?.label || leftId})</span>
                  <span role="columnheader">对齐状态</span>
                  <span role="columnheader">对比轨道 B ({comparison.right?.label || rightId})</span>
                </div>
                {comparison.rows.map((row) => {
                  const meta = ROW_STATUS_META[row.status] || ROW_STATUS_META.same
                  return (
                    <div
                      key={row.index}
                      role="row"
                      className={`fl-tt-tr is-${row.status}`}
                      data-tt-row-status={row.status}
                    >
                      <span className="fl-team-d dsh-fleet-num">{row.index + 1}</span>
                      <span className="fl-tt-cell">
                        {row.left ? (
                          <>
                            <span className="fl-team-tag">{row.left.kind || 'step'}</span>
                            <span className="fl-team-t">{row.left.name}</span>
                            {Number.isFinite(row.left.durationMs) && row.left.durationMs > 0 && (
                              <span className="fl-team-d dsh-fleet-num">{formatDurationMs(row.left.durationMs)}</span>
                            )}
                          </>
                        ) : <span className="fl-team-d">—</span>}
                      </span>
                      <span>
                        <span className={meta.cls} title={row.reason || meta.label}>{meta.label}</span>
                      </span>
                      <span className="fl-tt-cell">
                        {row.right ? (
                          <>
                            <span className="fl-team-tag">{row.right.kind || 'step'}</span>
                            <span className="fl-team-t">{row.right.name}</span>
                            {Number.isFinite(row.right.durationMs) && row.right.durationMs > 0 && (
                              <span className="fl-team-d dsh-fleet-num">{formatDurationMs(row.right.durationMs)}</span>
                            )}
                          </>
                        ) : <span className="fl-team-d">—</span>}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  )
}

export default TrajectoryComparePanel
