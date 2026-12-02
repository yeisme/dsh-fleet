/**
 * Reusable Multi-Agent Concurrent Trajectory Waterfall & Anomaly Strip.
 * Shared by TeamsView (`编队轨迹瀑布`) and MonitorView (`轨迹异常`).
 */
import { useMemo, useState } from 'react'
import {
  IconActivity,
  IconBookmark,
  IconClockAlert,
  IconDownload,
  IconExternal,
  IconGitBranch,
  IconRefresh,
  IconWarningTriangle,
  IconWaterfall,
} from '../../fleet/icons.jsx'

const ANOMALY_META = Object.freeze({
  tool_loop: { label: '工具循环', tone: 'fl-team-er' },
  stalled: { label: '长时卡顿', tone: 'fl-team-wn' },
  context_spike: { label: '上下文陡增', tone: 'fl-team-wn' },
  retry_storm: { label: '连续失败', tone: 'fl-team-er' },
})

const RUNTIME_BADGE = Object.freeze({
  'dsh-native': { label: 'DSH', tone: 'fl-team-ac' },
  dsh: { label: 'DSH', tone: 'fl-team-ac' },
  'dsh-subagent': { label: 'Subagent', tone: 'fl-team-cy' },
  subagent: { label: 'Subagent', tone: 'fl-team-cy' },
  acp: { label: 'ACP', tone: 'fl-team-tl' },
  herdr: { label: 'Herdr', tone: 'fl-team-ok' },
  bot: { label: 'Bot', tone: 'fl-team-ok' },
})

function resolveRuntimeMeta(track) {
  const raw = String(track?.runtime || track?.agent?.kind || '').toLowerCase()
  if (RUNTIME_BADGE[raw]) return RUNTIME_BADGE[raw]
  const id = String(track?.paneId || track?.id || '')
  if (id.startsWith('dsh:')) return track?.parentSessionId ? RUNTIME_BADGE['dsh-subagent'] : RUNTIME_BADGE['dsh-native']
  if (id.startsWith('acp:')) return RUNTIME_BADGE.acp
  if (id.startsWith('bot:')) return RUNTIME_BADGE.bot
  return RUNTIME_BADGE.herdr
}

function spanToneClass(span) {
  const kind = String(span?.kind || '').toLowerCase()
  const status = String(span?.status || '').toLowerCase()
  if (span?.error || status === 'error' || status === 'failed' || kind === 'error') return 'fl-team-er'
  if (kind === 'wait' || kind === 'blocked' || kind === 'approval' || status === 'blocked') return 'fl-team-wn'
  if (kind === 'tool' || kind === 'tool_call' || kind === 'exec' || kind === 'command') return 'fl-team-cy'
  return 'fl-team-ac'
}

function dotToneForStatus(status) {
  const s = String(status || '').toLowerCase()
  if (s === 'blocked') return 'blocked'
  if (s === 'error' || s === 'failed' || s === 'stalled') return 'error'
  if (s === 'working' || s === 'running' || s === 'in_progress') return 'working'
  if (s === 'done' || s === 'completed' || s === 'success') return 'success'
  return 'idle'
}

function formatDurationMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const sec = ms / 1000
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`
  const min = Math.floor(sec / 60)
  const rem = Math.round(sec % 60)
  return rem ? `${min}m ${rem}s` : `${min}m`
}

function formatTokens(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n))
}

export function orderTracksByHierarchy(tracks = []) {
  if (!Array.isArray(tracks) || tracks.length === 0) return []
  const byKey = new Map()
  for (const t of tracks) {
    if (!t || typeof t !== 'object') continue
    if (t.sessionId) byKey.set(String(t.sessionId), t)
    if (t.id) byKey.set(String(t.id), t)
    if (t.paneId) byKey.set(String(t.paneId), t)
  }
  const childrenMap = new Map()
  const roots = []
  for (const t of tracks) {
    if (!t || typeof t !== 'object') continue
    const parent = t.parentSessionId ? byKey.get(String(t.parentSessionId)) : null
    if (parent && parent !== t) {
      const list = childrenMap.get(parent) || []
      list.push(t)
      childrenMap.set(parent, list)
    } else {
      roots.push(t)
    }
  }
  const byStart = (a, b) => (Number(a.startedAt) || 0) - (Number(b.startedAt) || 0)
  roots.sort(byStart)
  const ordered = []
  const visited = new Set()
  const visit = (node, depth) => {
    if (visited.has(node)) return
    visited.add(node)
    ordered.push({ track: node, depth: Math.min(depth, 3) })
    const kids = childrenMap.get(node)
    if (kids?.length) {
      kids.sort(byStart)
      for (const child of kids) visit(child, depth + 1)
    }
  }
  for (const root of roots) visit(root, 0)
  for (const t of tracks) if (t && typeof t === 'object' && !visited.has(t)) visit(t, 0)
  return ordered
}

export function buildClientOtelFallback(waterfall) {
  const tracks = Array.isArray(waterfall?.tracks) ? waterfall.tracks : []
  const spans = []
  for (const track of tracks) {
    const trackSpans = Array.isArray(track?.spans) && track.spans.length > 0
      ? track.spans
      : [{
          id: `${track.id || track.sessionId || 'track'}-root`,
          kind: 'llm',
          name: track.label || track.sessionId || 'agent.session',
          startedAt: track.startedAt || waterfall?.startedAt || Date.now(),
          endedAt: track.endedAt || waterfall?.endedAt || Date.now(),
          status: track.status || 'ok',
        }]
    for (const sp of trackSpans) {
      const startMs = Number(sp.startedAt) || Number(track.startedAt) || Date.now()
      const endMs = Math.max(startMs, Number(sp.endedAt) || startMs + (Number(sp.durationMs) || 0))
      spans.push({
        traceId: String(track.rootSessionId || track.teamId || track.sessionId || 'fleet-trace'),
        spanId: String(sp.id || `${track.id}-${spans.length}`),
        parentSpanId: track.parentSessionId ? String(track.parentSessionId) : undefined,
        name: String(sp.name || sp.kind || 'span'),
        startTimeUnixNano: String(Math.round(startMs) * 1_000_000),
        endTimeUnixNano: String(Math.round(endMs) * 1_000_000),
        attributes: [
          { key: 'gen_ai.operation.name', value: { stringValue: String(sp.kind || 'chat') } },
          { key: 'dsh.session.id', value: { stringValue: String(track.sessionId || track.id || '') } },
          { key: 'dsh.runtime', value: { stringValue: String(track.runtime || 'herdr') } },
          ...(track.teamId ? [{ key: 'dsh.team.id', value: { stringValue: String(track.teamId) } }] : []),
          ...(Number.isFinite(sp.inputTokens) ? [{ key: 'gen_ai.usage.input_tokens', value: { intValue: String(sp.inputTokens) } }] : []),
          ...(Number.isFinite(sp.outputTokens) ? [{ key: 'gen_ai.usage.output_tokens', value: { intValue: String(sp.outputTokens) } }] : []),
        ],
        status: { code: sp.error || sp.status === 'error' ? 2 : 1, message: sp.error ? String(sp.error) : '' },
      })
    }
  }
  return {
    resourceSpans: [{
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'dsh-fleet' } }] },
      scopeSpans: [{ scope: { name: 'dsh-fleet', version: '19.0.0' }, spans }],
    }],
  }
}

function triggerJsonDownload(payload, filename = 'fleet-otel-trace.json') {
  const json = JSON.stringify(payload, null, 2)
  try {
    if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL?.createObjectURL === 'function') {
      const blob = new Blob([json], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => { try { URL.revokeObjectURL(url) } catch { /* ignore */ } }, 1500)
      return 'downloaded'
    }
  } catch { /* fall through to clipboard */ }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(json)
      return 'copied'
    }
  } catch { /* ignore */ }
  return 'ready'
}

export function MultiAgentWaterfall({
  waterfall = null,
  anomalies = [],
  loading = false,
  onOpenNativeChat,
  onExportOtel,
  onRefresh,
  onCheckpoint = null,
  onFork = null,
  compact = false,
}) {
  const [hoveredSpan, setHoveredSpan] = useState(null)
  const [exportNote, setExportNote] = useState('')
  const [exporting, setExporting] = useState(false)

  const orderedTracks = useMemo(() => orderTracksByHierarchy(waterfall?.tracks ?? []), [waterfall])

  const mergedAnomalies = useMemo(() => {
    const out = []
    const seen = new Set()
    for (const list of [anomalies, waterfall?.anomalies]) {
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (!item || typeof item !== 'object') continue
        const key = item.id || `${item.kind}:${item.sessionId || item.paneId || ''}:${item.title || ''}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push(item)
      }
    }
    return out
  }, [anomalies, waterfall])

  const bounds = useMemo(() => {
    let minStart = Number.isFinite(waterfall?.startedAt) ? waterfall.startedAt : Infinity
    let maxEnd = Number.isFinite(waterfall?.endedAt) ? waterfall.endedAt : -Infinity
    for (const { track } of orderedTracks) {
      if (Number.isFinite(track.startedAt)) minStart = Math.min(minStart, track.startedAt)
      if (Number.isFinite(track.endedAt)) maxEnd = Math.max(maxEnd, track.endedAt)
      for (const sp of track.spans ?? []) {
        if (Number.isFinite(sp.startedAt)) minStart = Math.min(minStart, sp.startedAt)
        if (Number.isFinite(sp.endedAt)) maxEnd = Math.max(maxEnd, sp.endedAt)
      }
    }
    if (!Number.isFinite(minStart) || !Number.isFinite(maxEnd) || maxEnd <= minStart) {
      const base = Number.isFinite(minStart) ? minStart : Date.now()
      const dur = Math.max(1000, Number(waterfall?.totalDurationMs) || 1000)
      return { minStart: base, maxEnd: base + dur, totalMs: dur }
    }
    return { minStart, maxEnd, totalMs: Math.max(1, maxEnd - minStart) }
  }, [waterfall, orderedTracks])

  async function handleExport() {
    if (exporting) return
    setExporting(true)
    setExportNote('')
    try {
      let payload = null
      if (typeof onExportOtel === 'function') {
        const result = await onExportOtel()
        if (result && typeof result === 'object') payload = result.trace ?? result.otel ?? result
        else if (result === true) { setExportNote('已导出'); return }
      }
      const outcome = triggerJsonDownload(payload || buildClientOtelFallback(waterfall))
      setExportNote(outcome === 'copied' ? '已复制 JSON' : '已导出 OTel')
    } catch {
      setExportNote('导出失败')
    } finally {
      setExporting(false)
      setTimeout(() => setExportNote(''), 2600)
    }
  }

  return (
    <section className={`fl-wf${compact ? ' fl-wf--compact' : ''}`} aria-label="多代理轨迹瀑布">
      <header className="fl-team-b">
        <div className="fl-team-r">
          <IconWaterfall size={14} />
          <strong>多代理轨迹瀑布</strong>
          <span className="fl-team-d dsh-fleet-num">
            {orderedTracks.length} 条轨道 · {formatDurationMs(bounds.totalMs)}
          </span>
        </div>
        <div className="fl-team-r">
          <span className="fl-team-r fl-team-d" aria-label="阶段图例">
            <span className="fl-team-r"><i className="fl-wf-sw fl-team-ac" />模型</span>
            <span className="fl-team-r"><i className="fl-wf-sw fl-team-cy" />工具</span>
            <span className="fl-team-r"><i className="fl-wf-sw fl-team-wn" />等待</span>
            <span className="fl-team-r"><i className="fl-wf-sw fl-team-er" />错误</span>
          </span>
          {typeof onRefresh === 'function' && (
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={onRefresh} disabled={loading} title="刷新轨迹">
              <IconRefresh size={12} />
            </button>
          )}
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            onClick={handleExport}
            disabled={exporting || (orderedTracks.length === 0 && typeof onExportOtel !== 'function')}
          >
            <IconDownload size={12} />
            <span>{exportNote || '导出 OTel JSON'}</span>
          </button>
        </div>
      </header>

      {mergedAnomalies.length > 0 && (
        <div className="fl-wf-anoms fl-team-c" role="region" aria-label="轨迹异常提醒">
          {mergedAnomalies.map((item, idx) => {
            const meta = ANOMALY_META[item.kind] || { label: item.kind || '异常', tone: 'fl-team-wn' }
            const sev = String(item.severity || '').toLowerCase()
            const tone = sev === 'high' || sev === 'critical' || sev === 'error'
              ? 'fl-team-er'
              : sev === 'low' || sev === 'info' ? 'fl-team-ac' : meta.tone
            return (
              <div key={item.id || `${item.kind}-${idx}`} className={`fl-wf-anom fl-team-b ${tone}`}>
                <span className="fl-team-r">
                  {item.kind === 'stalled' ? <IconClockAlert size={12} /> : item.kind === 'context_spike' ? <IconActivity size={12} /> : <IconWarningTriangle size={12} />}
                  <strong>{meta.label}</strong>
                  <span className="fl-team-m fl-team-t">{item.title || item.detail || item.sessionId || item.paneId}</span>
                </span>
                {typeof onOpenNativeChat === 'function' && (item.sessionId || item.paneId) && (
                  <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => onOpenNativeChat(item)}>
                    <span>打开对话</span>
                    <IconExternal size={11} />
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

      {loading && orderedTracks.length === 0 ? (
        <div className="fl-team-d fl-team-e">正在加载多代理轨迹...</div>
      ) : orderedTracks.length === 0 ? (
        <div className="fl-team-d fl-team-e">当前暂无跨代理并发轨迹记录。</div>
      ) : (
        <div>
          <div className="fl-wf-axis fl-team-d">
            <span>代理轨道</span>
            <div className="fl-team-b dsh-fleet-num">
              <span>0s</span>
              <span>{formatDurationMs(bounds.totalMs / 2)}</span>
              <span>{formatDurationMs(bounds.totalMs)}</span>
            </div>
          </div>

          {orderedTracks.map(({ track, depth }, rowIdx) => {
            const rt = resolveRuntimeMeta(track)
            const spans = Array.isArray(track.spans) && track.spans.length > 0
              ? track.spans
              : [{
                  id: `${track.id || rowIdx}-whole`,
                  kind: track.status === 'blocked' ? 'wait' : track.status === 'error' ? 'error' : 'llm',
                  name: track.label || '会话执行',
                  startedAt: track.startedAt ?? bounds.minStart,
                  endedAt: track.endedAt ?? bounds.maxEnd,
                  durationMs: track.durationMs ?? bounds.totalMs,
                  status: track.status,
                }]
            const trackDur = Number.isFinite(track.durationMs)
              ? track.durationMs
              : (Number.isFinite(track.startedAt) && Number.isFinite(track.endedAt) ? track.endedAt - track.startedAt : null)

            return (
              <div key={track.id || track.sessionId || rowIdx} className="fl-wf-row">
                <div className="fl-team-r" style={{ paddingLeft: `${depth * 14}px` }}>
                  {depth > 0 && <span className="fl-wf-br" aria-hidden="true" />}
                  <span className={`dsh-fleet-dot dsh-fleet-dot--${dotToneForStatus(track.status)}`} />
                  <span className={`fl-team-tag ${rt.tone}`}>{rt.label}</span>
                  {typeof onOpenNativeChat === 'function' ? (
                    <button
                      type="button"
                      className="fl-wf-lbl fl-team-t"
                      title={`打开对话：${track.label || track.sessionId || track.paneId}`}
                      onClick={() => onOpenNativeChat(track)}
                    >
                      {track.label || track.sessionId || track.paneId || '未命名会话'}
                    </button>
                  ) : (
                    <span className="fl-wf-lbl fl-team-t">{track.label || track.sessionId || track.paneId || '未命名会话'}</span>
                  )}
                  <span className="fl-team-d dsh-fleet-num">{formatDurationMs(trackDur)}</span>
                  {(typeof onCheckpoint === 'function' || typeof onFork === 'function') && (
                    <span className="fl-wf-acts">
                      {typeof onCheckpoint === 'function' && (
                        <button
                          type="button"
                          className="fl-wf-act"
                          data-wf-checkpoint={track.sessionId || track.paneId || track.id}
                          title="为此轨道创建 Git 快照"
                          onClick={(e) => { e.stopPropagation(); void onCheckpoint(track) }}
                        >
                          <IconBookmark size={10} />
                          <span>快照</span>
                        </button>
                      )}
                      {typeof onFork === 'function' && (
                        <button
                          type="button"
                          className="fl-wf-act"
                          data-wf-fork={track.sessionId || track.paneId || track.id}
                          title="从此轨道最新步骤 Fork 新会话"
                          onClick={(e) => { e.stopPropagation(); void onFork(track) }}
                        >
                          <IconGitBranch size={10} />
                          <span>Fork</span>
                        </button>
                      )}
                    </span>
                  )}
                </div>

                <div className="fl-wf-bar">
                  {spans.map((sp, spIdx) => {
                    const sStart = Number.isFinite(sp.startedAt) ? sp.startedAt : bounds.minStart
                    const sEnd = Number.isFinite(sp.endedAt) ? sp.endedAt : sStart + (Number(sp.durationMs) || 0)
                    const leftPct = Math.max(0, Math.min(99, ((sStart - bounds.minStart) / bounds.totalMs) * 100))
                    const widthPct = Math.max(1.2, Math.min(100 - leftPct, ((Math.max(sEnd, sStart) - sStart) / bounds.totalMs) * 100))
                    const tone = spanToneClass(sp)
                    const durMs = Number.isFinite(sp.durationMs) ? sp.durationMs : Math.max(0, sEnd - sStart)
                    const inTok = formatTokens(sp.inputTokens)
                    const outTok = formatTokens(sp.outputTokens)
                    const tokText = inTok || outTok ? ` · ${inTok ?? 0}↑ / ${outTok ?? 0}↓ tok` : ''
                    const tip = `${sp.name || sp.kind || 'span'} (${formatDurationMs(durMs)}${tokText})${sp.error ? ` · 错误: ${sp.error}` : ''}`
                    return (
                      <span
                        key={sp.id || `${rowIdx}-${spIdx}`}
                        className={`fl-wf-sp ${tone}`}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        title={tip}
                        onMouseEnter={() => setHoveredSpan({ trackLabel: track.label || track.sessionId, span: sp, durMs, tokText })}
                        onMouseLeave={() => setHoveredSpan((cur) => (cur?.span === sp ? null : cur))}
                      />
                    )
                  })}
                </div>
              </div>
            )
          })}

          {hoveredSpan && (
            <div className="fl-wf-out fl-team-r fl-team-w fl-team-m dsh-fleet-num">
              <strong>{hoveredSpan.trackLabel}</strong>
              <span>{hoveredSpan.span.name || hoveredSpan.span.kind}</span>
              <span>耗时 {formatDurationMs(hoveredSpan.durMs)}{hoveredSpan.tokText}</span>
              {hoveredSpan.span.error && <span className="fl-team-tag fl-team-er">{String(hoveredSpan.span.error)}</span>}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export default MultiAgentWaterfall
