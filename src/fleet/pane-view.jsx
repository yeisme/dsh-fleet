/**
 * Right Sidebar Pane, Tab Title, and Guide Launchpad Card for Fleet (V10R2):
 *  - `FleetPaneView`: full-height compact Agent/Bot command pane (`dsh-resource://fleet/pane/<paneId>`),
 *    featuring an attention-sorted Agent quick switcher, compact telemetry bar, inline assets drawer,
 *    quick interrupt & main-chat handoff controls, and full-height Stage with bottom-docked Composer.
 *  - `FleetPaneTitle`: 6px 4-state status dot + truncated name (<= 18 chars) + readonly/bot badge.
 *  - `FleetGuideCard`: macOS Sequoia glass launchpad card with live attention counters & top-3 quick-pin rows.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatElapsed, isStalled, isUnread, sortByAttention } from '../../shared/fleet/attention.js'
import {
  AgentGlyph,
  FileTypeIcon,
  IconActivity,
  IconAt,
  IconChevronDown,
  IconExpand,
  IconEye,
  IconGitBranch,
  IconLayers,
  IconStop,
  IconTerminal,
  IconTile,
  IconTransfer,
  IconZap,
} from './icons.jsx'
import { extractRuntimeBadge, paneDisplayTitle, paneMachineKey } from './hover-card.jsx'
import { collectSessionAssets, decideOpenStrategy } from './file-link-helpers.js'
import { FilePreviewWorkbench } from './file-preview-pane.jsx'
import { Stage, formatHandoffContext } from './stage.jsx'
import { useFleetStore } from './store-client.js'
import { ensureFleetStyles } from './styles.js'

export const FLEET_PANE_PREFIX = 'dsh-resource://fleet/pane/'

export function fleetPaneAddress(paneId) {
  return `${FLEET_PANE_PREFIX}${encodeURIComponent(paneId)}`
}

export function parseFleetPaneAddress(address) {
  if (typeof address !== 'string' || !address.startsWith(FLEET_PANE_PREFIX)) return undefined
  try {
    const raw = decodeURIComponent(address.slice(FLEET_PANE_PREFIX.length))
    return raw.length > 0 ? raw : undefined
  } catch {
    return undefined
  }
}

function clipTitle(text, max = 18) {
  const chars = [...String(text || '')]
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max).join('')}…`
}

function mergeFrames(existing, incoming, { prepend = false, reset = false } = {}) {
  if (reset) return incoming
  const seenIds = new Set()
  const ordered = prepend ? [...incoming, ...existing] : [...existing, ...incoming]
  const deduped = []
  for (const frame of ordered) {
    if (seenIds.has(frame.id)) continue
    seenIds.add(frame.id)
    deduped.push(frame)
  }
  return deduped
}

function statusDotClass(pane, seen, now) {
  if (!pane) return 'dsh-fleet-dot--idle'
  if (pane.agent === null || pane.agent === undefined) return 'dsh-fleet-dot--shell dsh-fleet-dot--idle'
  if (pane.status === 'blocked') return 'dsh-fleet-dot--blocked'
  if (isUnread(pane, seen)) return 'dsh-fleet-dot--success'
  if (isStalled(pane, now)) return 'dsh-fleet-dot--error'
  if (pane.status === 'working') return 'dsh-fleet-dot--working'
  if (pane.status === 'done') return 'dsh-fleet-dot--success'
  return 'dsh-fleet-dot--idle'
}

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

function extractContextPercent(pane, metrics) {
  const finite = (v) => typeof v === 'number' && Number.isFinite(v)
  const ctx = metrics?.context || pane?.context || null
  if (finite(ctx?.percent)) return Math.round(ctx.percent)
  if (finite(ctx?.usedPercent)) return Math.round(ctx.usedPercent)
  if (finite(metrics?.contextPercent)) return Math.round(metrics.contextPercent)
  if (finite(pane?.contextPercent)) return Math.round(pane.contextPercent)
  return null
}

function extractCachePercent(pane, metrics) {
  const finite = (v) => typeof v === 'number' && Number.isFinite(v)
  const usage = metrics?.usage || pane?.usage || null
  if (finite(usage?.cacheHitPercent)) return Math.round(usage.cacheHitPercent)
  if (finite(metrics?.cacheHitPercent)) return Math.round(metrics.cacheHitPercent)
  if (usage) {
    const cr = finite(usage.cacheReadTokens) ? usage.cacheReadTokens : 0
    const uc = finite(usage.uncachedInputTokens) ? usage.uncachedInputTokens : 0
    const cw = finite(usage.cacheWriteTokens) ? usage.cacheWriteTokens : 0
    const denom = cr + uc + cw
    if (denom > 0) return Math.round((cr / denom) * 100)
  }
  return null
}

export function FleetPaneTitle({ paneId }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const { state, seen } = useFleetStore()
  const pane = useMemo(() => (state?.panes ?? []).find((p) => p.id === paneId) ?? null, [state, paneId])
  const label = pane ? paneDisplayTitle(pane) : (paneId || 'Agent 面板')
  const isReadOnly = pane ? pane.writable === false : false

  return (
    <span className="dsh-fleet-tab-title" data-dsh-fleet-tab-title="">
      <span className={`dsh-fleet-dot ${statusDotClass(pane, seen, Date.now())}`} />
      {isReadOnly && <IconEye size={11} style={{ color: 'var(--fleet-text-3)' }} />}
      <span>{clipTitle(label, isReadOnly ? 16 : 18)}</span>
    </span>
  )
}

export function FleetPaneView({
  paneId,
  onOpenMain,
  onOpenPane,
  onHandoffContinue,
  onRenamePane = null,
  onOpenOfficialTerminal = null,
  onOpenSshTerminal = null,
  onOpenDshFile = null,
}) {
  useEffect(() => { ensureFleetStyles() }, [])
  const { state, seen, store } = useFleetStore()
  const transport = store.transport

  const [activePaneId, setActivePaneId] = useState(paneId)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [assetsDrawerOpen, setAssetsDrawerOpen] = useState(false)
  const [paneMetrics, setPaneMetrics] = useState(null)
  const [activeTab, setActiveTab] = useState('transcript')
  const [framesData, setFramesData] = useState(null)
  const [framesLoading, setFramesLoading] = useState(false)
  const [screenData, setScreenData] = useState(null)
  const [screenLoading, setScreenLoading] = useState(false)
  const [toast, setToast] = useState(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewMode, setPreviewMode] = useState('preview')
  const [previewTabs, setPreviewTabs] = useState([])
  const [activePreviewId, setActivePreviewId] = useState(null)
  const [diffFocusFile, setDiffFocusFile] = useState(null)
  const [externalInsert, setExternalInsert] = useState(null)
  const [busyAct, setBusyAct] = useState(false)
  const lastFetchedRef = useRef({ paneId: null, revision: null, cursorEnd: null })
  const insertSeqRef = useRef(1)
  const barRef = useRef(null)

  useEffect(() => {
    setActivePaneId(paneId)
  }, [paneId])

  useEffect(() => {
    if (!switcherOpen) return undefined
    const doc = globalThis.document
    if (!doc) return undefined
    const onPointerDown = (e) => {
      if (barRef.current && !barRef.current.contains(e.target)) setSwitcherOpen(false)
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setSwitcherOpen(false)
    }
    doc.addEventListener('pointerdown', onPointerDown)
    doc.addEventListener('keydown', onKeyDown)
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown)
      doc.removeEventListener('keydown', onKeyDown)
    }
  }, [switcherOpen])

  const now = Date.now()
  const panes = state?.panes ?? []
  const orderedAgents = useMemo(() => {
    const agents = panes.filter((p) => p && p.agent !== null)
    const shells = panes.filter((p) => p && p.agent === null)
    return [...sortByAttention(agents, { now, seen }), ...shells]
  }, [panes, seen])

  const pane = useMemo(
    () => panes.find((p) => p.id === activePaneId) ?? panes.find((p) => p.id === paneId) ?? null,
    [panes, activePaneId, paneId],
  )

  useEffect(() => {
    if (pane?.status === 'done' && pane.completionSeq > 0) {
      store.markSeen(pane.id, pane.completionSeq)
    }
  }, [pane?.id, pane?.status, pane?.completionSeq, store])

  const paneHasAgent = Boolean(pane?.agent)

  useEffect(() => {
    if (!pane || !paneHasAgent) {
      setFramesData(null)
      lastFetchedRef.current = { paneId: null, revision: null, cursorEnd: null }
      return undefined
    }
    let cancelled = false
    const samePane = lastFetchedRef.current.paneId === pane.id
    const sameRev = samePane && lastFetchedRef.current.revision === pane.revision
    if (sameRev) return undefined

    const afterCursor = samePane ? lastFetchedRef.current.cursorEnd : undefined
    setFramesLoading(true)
    transport.getFrames(pane.id, afterCursor ? { after: afterCursor } : { limit: 80 })
      .then((res) => {
        if (cancelled) return
        if (res?.ok) {
          setFramesData((prev) => {
            if (!samePane || !prev || res.reset || res.source !== 'transcript') return res
            return {
              ...res,
              frames: mergeFrames(prev.frames ?? [], res.frames ?? [], { reset: res.reset }),
              cursor: {
                start: prev.cursor?.start ?? res.cursor?.start ?? null,
                end: res.cursor?.end ?? prev.cursor?.end ?? null,
              },
            }
          })
          lastFetchedRef.current = { paneId: pane.id, revision: pane.revision, cursorEnd: res.cursor?.end ?? afterCursor ?? null }
        }
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setFramesLoading(false) })

    return () => { cancelled = true }
  }, [pane?.id, pane?.revision, paneHasAgent, transport])

  const refreshScreen = useCallback(async () => {
    if (!pane) return
    setScreenLoading(true)
    try {
      const res = await transport.getScreen(pane.id)
      setScreenData(res)
    } catch {
      setScreenData(null)
    } finally {
      setScreenLoading(false)
    }
  }, [pane?.id, transport])

  useEffect(() => {
    if (!pane) return undefined
    const shouldPoll = activeTab === 'screen' || pane.status === 'blocked' || framesData?.source === 'screen'
    if (!shouldPoll) {
      if (paneHasAgent && pane.status !== 'offline') void refreshScreen()
      return undefined
    }
    void refreshScreen()
    const timer = setInterval(() => { void refreshScreen() }, 3000)
    return () => clearInterval(timer)
  }, [pane?.id, pane?.revision, pane?.status, paneHasAgent, activeTab, framesData?.source, refreshScreen])

  const handleLoadEarlier = useCallback(async () => {
    if (!pane || !framesData?.cursor?.start || framesLoading) return
    setFramesLoading(true)
    try {
      const res = await transport.getFrames(pane.id, { before: framesData.cursor.start, limit: 80 })
      if (res?.ok) {
        setFramesData((prev) => ({
          ...res,
          frames: mergeFrames(prev?.frames ?? [], res.frames ?? [], { prepend: true }),
          cursor: {
            start: res.cursor?.start ?? prev?.cursor?.start ?? null,
            end: prev?.cursor?.end ?? res.cursor?.end ?? null,
          },
        }))
      }
    } finally {
      setFramesLoading(false)
    }
  }, [pane?.id, framesData?.cursor?.start, framesLoading, transport])

  const handleAct = useCallback(async (request) => {
    const res = await transport.act(request)
    if (res?.ok) {
      if (request.verb === 'answer' || request.verb === 'keys') void refreshScreen()
    }
    return res
  }, [transport, refreshScreen])

  const handleAgentHandoff = useCallback(async (targetPaneId, text) => {
    const res = await transport.act({ verb: 'prompt', pane: targetPaneId, text })
    if (res?.ok) {
      setToast({ kind: 'success', text: `已交接给 ${targetPaneId}`, targetPaneId })
    } else {
      setToast({ kind: 'error', text: res?.message || `交接失败：${res?.reason ?? 'unknown'}` })
    }
    return res
  }, [transport])

  const handleContinue = useCallback((targetPane, frames) => {
    const contextText = formatHandoffContext(targetPane, frames)
    if (typeof onHandoffContinue === 'function') {
      onHandoffContinue(targetPane, contextText)
      setToast({ kind: 'success', text: '已将上下文注入主对话' })
    } else {
      globalThis.navigator?.clipboard?.writeText(contextText).catch(() => {})
      setToast({ kind: 'info', text: '已复制 Agent 上下文摘要到剪贴板' })
    }
  }, [onHandoffContinue])

  const handleSwitchPane = useCallback((nextId) => {
    setSwitcherOpen(false)
    setAssetsDrawerOpen(false)
    setPreviewOpen(false)
    setActivePaneId(nextId)
    if (typeof onOpenPane === 'function') onOpenPane(nextId)
  }, [onOpenPane])

  const handleMetricsChange = useCallback((_, next) => {
    setPaneMetrics(next)
  }, [])

  const sessionAssets = useMemo(
    () => collectSessionAssets({ frames: framesData?.frames ?? [], screenText: screenData?.text ?? '' }),
    [framesData?.frames, screenData?.text],
  )

  const handleSmartOpenFile = useCallback(async (req) => {
    if (!pane) return
    const rawTarget = typeof req === 'string' ? req : (req?.target || req?.file || '')
    if (!rawTarget) return
    const trigger = typeof req === 'object' && req ? req : { target: rawTarget, source: 'chat-link' }
    if (typeof transport?.resolveFile !== 'function' || typeof transport?.getFilePreview !== 'function') {
      setDiffFocusFile(rawTarget)
      setActiveTab('diff')
      return
    }
    const tempId = `compact:${rawTarget}`
    const title = rawTarget.split('/').pop() || rawTarget
    setPreviewOpen(true)
    setPreviewMode('preview')
    setActivePreviewId(tempId)
    setPreviewTabs((prev) => {
      const existing = prev.find((t) => t.id === tempId || t.rawTarget === rawTarget)
      if (existing) return prev
      return [...prev.slice(-7), { id: tempId, rawTarget, title, loading: true, error: null, viewMode: 'source', highlightLines: null }]
    })
    const res = await transport.resolveFile(pane.id, rawTarget, { hints: sessionAssets.slice(0, 20).map((a) => a.path) })
    if (!res?.ok || !res.resolved) {
      if (res?.status === 404 && !res?.error) {
        setPreviewOpen(false)
        setDiffFocusFile(rawTarget)
        setActiveTab('diff')
        return
      }
      setPreviewTabs((prev) => prev.map((t) => (t.id === tempId ? { ...t, loading: false, error: res?.message || '无法解析文件' } : t)))
      return
    }
    const resolved = res.resolved
    const strategy = decideOpenStrategy(resolved, trigger)
    const prevRes = await transport.getFilePreview(pane.id, resolved.path, { rev: resolved.gitFallback || null })
    const tabId = resolved.path
    setActivePreviewId(tabId)
    setPreviewTabs((prev) => {
      const filtered = prev.filter((t) => t.id !== tempId && t.id !== tabId)
      return [...filtered.slice(-7), {
        id: tabId,
        rawTarget,
        title: resolved.name || title,
        loading: false,
        error: prevRes?.ok ? null : (prevRes?.message || '无法读取文件'),
        resolved,
        alternatives: res.alternatives || [],
        meta: prevRes?.meta || resolved,
        content: prevRes?.content ?? '',
        entries: prevRes?.entries ?? [],
        hexPreview: prevRes?.hexPreview ?? '',
        viewMode: strategy.viewMode,
        highlightLines: strategy.highlightLines,
      }]
    })
  }, [pane, transport, sessionAssets])

  const handleQuoteToComposer = useCallback((payload) => {
    if (!payload?.file) return
    const rangeLabel = payload.startLine
      ? (payload.endLine && payload.endLine > payload.startLine ? `L${payload.startLine}-L${payload.endLine}` : `L${payload.startLine}`)
      : ''
    const refText = rangeLabel ? `@${payload.file}:${rangeLabel}` : `@${payload.file}`
    setExternalInsert({
      id: `pv-ins-${insertSeqRef.current++}`,
      text: payload.code ? `${refText}\n\`\`\`\n${payload.code}\n\`\`\`\n` : `${refText} `,
      focus: true,
    })
    setPreviewOpen(false)
    setAssetsDrawerOpen(false)
    setActiveTab('transcript')
  }, [])

  if (!pane) {
    return (
      <div className="dsh-fleet-root dsh-fleet-pane-compact">
        <div className="dsh-fleet-pane-bar">
          <strong>Agent 面板</strong>
          {typeof onOpenMain === 'function' && (
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary" onClick={onOpenMain}>
              打开主页面
            </button>
          )}
        </div>
        <div className="dsh-fleet-empty">
          <strong>{state === null ? '正在连接 Agent 舰队…' : '未找到该 Agent 面板'}</strong>
          <span>{state?.health?.connected === false ? (state.health.error || 'herdr 当前未连接') : `面板 ${activePaneId || paneId} 可能已关闭或尚未上线。`}</span>
          {orderedAgents.length > 0 && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => handleSwitchPane(orderedAgents[0].id)}
            >
              切换到 {clipTitle(paneDisplayTitle(orderedAgents[0]), 16)}
            </button>
          )}
          {typeof onOpenMain === 'function' && (
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--primary" onClick={onOpenMain}>
              前往 Agent 舰队主页面
            </button>
          )}
        </div>
      </div>
    )
  }

  const title = paneDisplayTitle(pane)
  const runtime = extractRuntimeBadge(pane, paneMetrics)
  const contextPct = extractContextPercent(pane, paneMetrics)
  const cachePct = extractCachePercent(pane, paneMetrics)
  const machine = paneMachineKey(pane)
  const isRemote = Boolean(pane.isRemote || machine !== 'local')
  const isBot = isBotPane(pane)
  const canInterrupt = Boolean(pane.writable && (pane.status === 'working' || pane.status === 'blocked'))

  async function handleQuickInterrupt() {
    if (!canInterrupt || busyAct) return
    setBusyAct(true)
    try {
      const res = await handleAct({ verb: 'interrupt', pane: pane.id })
      setToast({
        kind: res?.ok ? 'info' : 'error',
        text: res?.ok ? `已向 ${clipTitle(title, 14)} 发送中断` : (res?.message || '中断失败'),
      })
    } finally {
      setBusyAct(false)
    }
  }

  async function handleQuickCompact() {
    if (!pane.writable || busyAct) return
    setBusyAct(true)
    try {
      const res = await handleAct({ verb: 'prompt', pane: pane.id, text: '/compact' })
      setToast({
        kind: res?.ok ? 'success' : 'error',
        text: res?.ok ? '已发送 /compact 上下文压缩指令' : (res?.message || '发送失败'),
      })
    } finally {
      setBusyAct(false)
    }
  }

  return (
    <div className="dsh-fleet-root dsh-fleet-pane-compact">
      {/* Unified Compact Top Command Strip */}
      <div className="dsh-fleet-pane-bar" ref={barRef}>
        <button
          type="button"
          className="dsh-fleet-pane-switcher"
          onClick={() => setSwitcherOpen((v) => !v)}
          aria-expanded={switcherOpen}
          aria-haspopup="listbox"
          title={`切换监控 Agent（当前：${title}）`}
        >
          <span className={`dsh-fleet-dot ${statusDotClass(pane, seen, now)}`} />
          {pane.agent !== null ? (
            <AgentGlyph kind={pane.agent?.kind} isBot={isBot} isRemote={isRemote} size={14} />
          ) : (
            <IconTerminal size={13} style={{ color: 'var(--fleet-text-3)' }} />
          )}
          <span className="dsh-fleet-pane-switcher-title">{title}</span>
          <IconChevronDown size={11} style={{ color: 'var(--fleet-text-3)', flexShrink: 0 }} />
        </button>

        <div className="dsh-fleet-pane-actions">
          <button
            type="button"
            className={`dsh-fleet-ghost-btn ${assetsDrawerOpen ? 'dsh-fleet-ghost-btn--active' : ''}`}
            onClick={() => setAssetsDrawerOpen((v) => !v)}
            title="本会话文件资产速览"
            aria-label="本会话文件资产速览"
          >
            <IconLayers size={12} />
            {sessionAssets.length > 0 && (
              <span className="dsh-fleet-wb-badge dsh-fleet-num">{sessionAssets.length}</span>
            )}
          </button>
          {canInterrupt && (
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              disabled={busyAct}
              onClick={() => void handleQuickInterrupt()}
              title="中断当前运行 (Ctrl+C)"
              aria-label="中断当前运行"
              style={{ color: 'var(--fleet-c-error)' }}
            >
              <IconStop size={12} />
            </button>
          )}
          <button
            type="button"
            className="dsh-fleet-ghost-btn"
            onClick={() => handleContinue(pane, framesData?.frames ?? [])}
            title="将此 Agent 上下文注入 DSH 主对话"
            aria-label="接入主对话"
          >
            <IconTransfer size={12} />
          </button>
          {typeof onOpenMain === 'function' && (
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              onClick={() => onOpenMain(pane.id)}
              title="在全屏 Agent 舰队指挥部中打开"
              aria-label="打开全屏指挥部"
            >
              <IconExpand size={12} />
            </button>
          )}
        </div>

        {/* Attention-Sorted Agent Quick Switcher Menu */}
        {switcherOpen && (
          <div className="dsh-fleet-pane-menu" role="listbox" aria-label="快速切换 Agent">
            {orderedAgents.slice(0, 24).map((item) => {
              const itemTitle = paneDisplayTitle(item)
              const active = item.id === pane.id
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`dsh-fleet-pane-menu-item${active ? ' dsh-fleet-pane-menu-item--active' : ''}`}
                  onClick={() => handleSwitchPane(item.id)}
                >
                  <span className={`dsh-fleet-dot ${statusDotClass(item, seen, now)}`} />
                  {item.agent !== null ? (
                    <AgentGlyph kind={item.agent?.kind} isBot={isBotPane(item)} isRemote={Boolean(item.isRemote || paneMachineKey(item) !== 'local')} size={13} />
                  ) : (
                    <IconTerminal size={12} />
                  )}
                  <span className="dsh-fleet-pane-switcher-title">{itemTitle}</span>
                  <span className="dsh-fleet-pane-menu-sub dsh-fleet-num">
                    {item.workspaceLabel || formatElapsed(Math.max(0, now - item.stateSince))}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Compact Runtime Telemetry Micro-Strip */}
      <div className="dsh-fleet-pane-tele dsh-fleet-num">
        <span className="dsh-fleet-pane-tele-item" title={runtime?.label || pane.agent?.kind || 'shell'}>
          {runtime?.model || pane.agent?.display || pane.agent?.kind || 'Shell'}
        </span>
        {pane.branch && (
          <span className="dsh-fleet-pane-tele-item" title={`分支 ${pane.branch}`}>
            <IconGitBranch size={10} />
            <span style={{ fontFamily: 'var(--fleet-mono)' }}>{clipTitle(pane.branch, 14)}</span>
          </span>
        )}
        {contextPct !== null && (
          <span className="dsh-fleet-pane-tele-item" style={{ marginLeft: 'auto' }}>
            <span className="dsh-fleet-pane-tele-bar">
              <span
                style={{
                  display: 'block',
                  height: '100%',
                  width: `${Math.max(4, Math.min(100, contextPct))}%`,
                  background: contextPct >= 80
                    ? 'var(--fleet-c-error)'
                    : contextPct >= 65
                      ? 'var(--fleet-c-blocked)'
                      : 'var(--fleet-accent)',
                }}
              />
            </span>
            <span>{contextPct}%</span>
            {contextPct >= 80 && pane.writable && (
              <button
                type="button"
                className="dsh-fleet-ghost-btn"
                disabled={busyAct}
                onClick={() => void handleQuickCompact()}
                title="发送 /compact 压缩上下文"
                style={{ padding: '1px 4px', fontSize: 10 }}
              >
                <IconZap size={10} />
              </button>
            )}
          </span>
        )}
        {cachePct !== null && (
          <span className="dsh-fleet-pane-tele-item" style={{ marginLeft: contextPct === null ? 'auto' : 0 }}>
            缓存 {cachePct}%
          </span>
        )}
      </div>

      {/* Inline Collapsible Assets Quick Drawer */}
      {assetsDrawerOpen && (
        <div className="dsh-fleet-pane-drawer" aria-label="会话文件资产速览">
          <div className="dsh-fleet-ins-card-head">
            <span className="dsh-fleet-ins-card-title">
              <IconLayers size={11} />
              <span>本会话资产 ({sessionAssets.length})</span>
            </span>
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              onClick={() => {
                setAssetsDrawerOpen(false)
                setPreviewMode('assets')
                setPreviewOpen(true)
              }}
            >
              完整文件树
            </button>
          </div>
          {sessionAssets.length === 0 ? (
            <div className="dsh-fleet-ins-hint">暂无关联文件，可点击右侧「完整文件树」浏览工作区。</div>
          ) : (
            <div className="dsh-fleet-ins-git-list">
              {sessionAssets.slice(0, 8).map((item) => (
                <div key={item.path} className="dsh-fleet-asset-row-wrap">
                  <button
                    type="button"
                    className="dsh-fleet-ins-git-open"
                    onClick={() => {
                      setAssetsDrawerOpen(false)
                      void handleSmartOpenFile({ target: item.path, line: item.line, source: 'pane-drawer' })
                    }}
                    title={item.path}
                  >
                    <FileTypeIcon path={item.path} size={12} />
                    <span className="dsh-fleet-ins-git-name">{item.name || item.path}</span>
                    {item.gitStatus && <span className="dsh-fleet-wt-git dsh-fleet-num">{item.gitStatus}</span>}
                  </button>
                  <button
                    type="button"
                    className="dsh-fleet-ghost-btn"
                    onClick={() => handleQuoteToComposer({ file: item.path, startLine: item.line ?? null, endLine: null, code: '' })}
                    title={`引用 @${item.path}`}
                    aria-label={`引用 ${item.name}`}
                  >
                    <IconAt size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {toast && (
        <div className={`dsh-fleet-toast dsh-fleet-toast--${toast.kind}`} role="status">
          <span>{toast.text}</span>
          <div className="dsh-fleet-toast-actions">
            {toast.targetPaneId && typeof onOpenPane === 'function' && (
              <button
                type="button"
                className="dsh-fleet-btn dsh-fleet-btn--sm"
                onClick={() => {
                  handleSwitchPane(toast.targetPaneId)
                  setToast(null)
                }}
              >
                打开目标
              </button>
            )}
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => setToast(null)}>
              关闭
            </button>
          </div>
        </div>
      )}

      <Stage
        pane={pane}
        panes={panes}
        now={now}
        seen={seen}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        framesData={framesData}
        framesLoading={framesLoading}
        onLoadEarlier={handleLoadEarlier}
        screenData={screenData}
        screenLoading={screenLoading}
        onRefreshScreen={refreshScreen}
        onAct={handleAct}
        onHandoff={handleAgentHandoff}
        onHandoffContinue={handleContinue}
        onMetricsChange={handleMetricsChange}
        onRenamePane={onRenamePane || (typeof transport?.renamePane === 'function' ? (id, nextTitle) => transport.renamePane(id, nextTitle) : null)}
        inspectorOpen={false}
        onToggleInspector={null}
        compact={true}
        hideHeader={true}
        onOpenMain={onOpenMain}
        onOpenOfficialTerminal={onOpenOfficialTerminal}
        onOpenSshTerminal={onOpenSshTerminal}
        onOpenFile={handleSmartOpenFile}
        externalInsertProp={externalInsert}
        diffFocusFileProp={diffFocusFile}
        transport={transport}
        baseUrl={(transport?.baseUrl || '').replace(/\/plugin\/fleet\/?$/, '')}
      />

      {previewOpen && (
        <FilePreviewWorkbench
          mode={previewMode}
          onModeChange={setPreviewMode}
          pane={pane}
          now={now}
          tabs={previewTabs}
          activeTabId={activePreviewId}
          onSelectTab={setActivePreviewId}
          onCloseTab={(id) => {
            setPreviewTabs((prev) => {
              const next = prev.filter((t) => t.id !== id)
              if (next.length === 0) setPreviewOpen(false)
              else if (activePreviewId === id) setActivePreviewId(next[next.length - 1].id)
              return next
            })
          }}
          onSwitchViewMode={(id, nextMode) => {
            setPreviewTabs((prev) => prev.map((t) => (t.id === id ? { ...t, viewMode: nextMode } : t)))
          }}
          onRefreshTab={(id) => {
            const tab = previewTabs.find((t) => t.id === id)
            if (tab) void handleSmartOpenFile({ target: tab.meta?.path || tab.rawTarget, source: 'refresh' })
          }}
          sessionAssets={sessionAssets}
          transport={transport}
          originBase={(transport?.baseUrl || '').replace(/\/plugin\/fleet\/?$/, '')}
          onOpenFile={handleSmartOpenFile}
          onOpenInDiff={(file) => {
            setPreviewOpen(false)
            setDiffFocusFile(file)
            setActiveTab('diff')
          }}
          onOpenDshFile={onOpenDshFile}
          onQuoteToComposer={handleQuoteToComposer}
          compact={true}
          overlay={true}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </div>
  )
}

export function FleetGuideCard({ onOpenMain, onOpenPane }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const { state, seen, summary } = useFleetStore()
  const now = Date.now()

  const topAgents = useMemo(() => {
    const agents = (state?.panes ?? []).filter((p) => p?.agent !== null)
    if (agents.length === 0) return []
    return sortByAttention(agents, { now, seen }).slice(0, 3)
  }, [state, seen])

  const topAgent = topAgents[0] ?? null

  return (
    <div className="dsh-fleet-guide-card">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <IconTile icon={IconActivity} tone={summary.blocked > 0 ? 'amber' : 'blue'} size={32} />
        <div style={{ minWidth: 0, flex: '1 1 auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
          <strong style={{ fontSize: 13.5, fontWeight: 640 }}>Agent 舰队</strong>
          <span className="dsh-fleet-ins-hint">在右侧实时监控、审批并调度编码 Agent</span>
        </div>
      </div>

      <div className="dsh-fleet-guide-stats dsh-fleet-num">
        <div className="dsh-fleet-guide-stat">
          <span className="dsh-fleet-ins-stat-k">待审批</span>
          <strong className="dsh-fleet-ins-stat-v" style={{ color: summary.blocked > 0 ? 'var(--fleet-c-blocked)' : undefined }}>
            {summary.blocked}
          </strong>
        </div>
        <div className="dsh-fleet-guide-stat">
          <span className="dsh-fleet-ins-stat-k">运行中</span>
          <strong className="dsh-fleet-ins-stat-v" style={{ color: summary.working > 0 ? 'var(--fleet-c-working)' : undefined }}>
            {summary.working}
          </strong>
        </div>
        <div className="dsh-fleet-guide-stat">
          <span className="dsh-fleet-ins-stat-k">在线</span>
          <strong className="dsh-fleet-ins-stat-v">{summary.agents}</strong>
        </div>
      </div>

      {topAgents.length > 0 && typeof onOpenPane === 'function' && (
        <div className="dsh-fleet-guide-list">
          <span className="dsh-fleet-section-title">快速钉选最需关注 Agent</span>
          {topAgents.map((item) => (
            <button
              key={item.id}
              type="button"
              className="dsh-fleet-guide-row"
              onClick={() => onOpenPane(item.id)}
            >
              <span className={`dsh-fleet-dot ${statusDotClass(item, seen, now)}`} />
              <AgentGlyph kind={item.agent?.kind} isBot={isBotPane(item)} isRemote={Boolean(item.isRemote || paneMachineKey(item) !== 'local')} size={14} />
              <span className="dsh-fleet-pane-switcher-title">{paneDisplayTitle(item)}</span>
              <span className="dsh-fleet-pane-menu-sub dsh-fleet-num">
                {formatElapsed(Math.max(0, now - item.stateSince))}
              </span>
            </button>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm" style={{ flex: 1 }} onClick={() => onOpenMain?.()}>
          打开全屏指挥部
        </button>
        {topAgent && typeof onOpenPane === 'function' && (
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            onClick={() => onOpenPane(topAgent.id)}
          >
            钉选首位
          </button>
        )}
      </div>
    </div>
  )
}
