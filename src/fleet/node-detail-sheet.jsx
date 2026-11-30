/**
 * macOS Sequoia Frosted Glass Node Detail Sheet (V8).
 * Opens in-place on 1st click across all 5 Topology lenses and Monitor charts —
 * NEVER navigates away abruptly! Users inspect full task brief, coordinates, runtime
 * telemetry, warnings, Swarm state, and a read-only 6-line live screen preview, then
 * explicitly click `进入工作台对话` (or double-click a node) to jump to Workbench.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatElapsed } from '../../shared/fleet/attention.js'
import { HttpAdapter, createFleetApiClient } from '../sdk/fleet-api-client.js'
import {
  extractRuntimeBadge,
  extractSwarmSummary,
  paneDisplayTitle,
  paneMachineKey,
  paneWorkBrief,
} from './hover-card.jsx'
import {
  AgentGlyph,
  IconActivity,
  IconAlert,
  IconCheck,
  IconClock,
  IconClose,
  IconCodeFile,
  IconColumns,
  IconCopy,
  IconDiff,
  IconEdit,
  IconFile,
  IconFolderOpen,
  IconGitBranch,
  IconGlobe,
  IconHistory,
  IconLayout,
  IconLock,
  IconMessage,
  IconPanelRight,
  IconPlay,
  IconRefresh,
  IconServer,
  IconSliders,
  IconTerminal,
  IconTile,
  IconWarningTriangle,
  IconWorkflow,
  IconWorktree,
} from './icons.jsx'
import { extractRuntimeFooter, mergeRuntimeInfo } from './screen-digest.js'
import { parseAnsi, spanToReactStyle, stripAnsi } from './ansi.js'
import { RichMarkdown } from './rich-render.jsx'
import { classifyNodeTone, cleanScreenExcerpt, sanitizeWorkBrief } from './topology-helpers.js'

const finite = (v) => typeof v === 'number' && Number.isFinite(v)
const RING_R = 5.5
const RING_C = 2 * Math.PI * RING_R

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

function inferWorktreeName(pane) {
  if (typeof pane?.worktree === 'string' && pane.worktree.trim()) return pane.worktree.trim()
  if (typeof pane?.cwd === 'string') {
    const m = pane.cwd.match(/\.?worktrees\/([^/]+)/)
    if (m?.[1]) return m[1]
  }
  return null
}

function SheetContextRing({ percent }) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)))
  const offset = RING_C * (1 - clamped / 100)
  const stroke = clamped >= 80
    ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error, #FF453A))'
    : clamped >= 65
      ? 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, var(--fleet-c-blocked, #FF9F0A)))'
      : 'var(--dsw-alias-state-business-primary, var(--fleet-accent, #0A84FF))'

  return (
    <svg width={15} height={15} viewBox="0 0 16 16" aria-hidden="true" style={{ flexShrink: 0 }}>
      <circle
        cx="8"
        cy="8"
        r={RING_R}
        fill="none"
        stroke="var(--dsw-alias-border-l2, var(--fleet-border-strong, rgba(128,128,128,0.22)))"
        strokeWidth="1.9"
      />
      <circle
        cx="8"
        cy="8"
        r={RING_R}
        fill="none"
        stroke={stroke}
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeDasharray={RING_C}
        strokeDashoffset={offset}
        transform="rotate(-90 8 8)"
      />
    </svg>
  )
}

function ActionIcon({ kind }) {
  switch (kind) {
    case 'edit':
      return <IconDiff size={11} />
    case 'run':
      return <IconPlay size={11} />
    case 'read':
      return <IconFile size={11} />
    case 'approval':
      return <IconAlert size={11} />
    case 'think':
      return <IconActivity size={11} />
    default:
      return <IconHistory size={11} />
  }
}

function isMarkdownExcerpt(text) {
  return /```|^\s{0,3}#{1,6}\s|^\s*[-*+]\s+|^\s*\d+[.)]\s+|\[[^\]]+\]\([^)]*\)/m.test(text)
}

function ScreenExcerpt({ rawText, maxLines = 18, mode = 'rendered', onOpenFile = null }) {
  const lines = cleanScreenExcerpt(rawText || '', { maxLines })
  if (lines.length === 0) return null
  const text = lines.join('\n')
  if (mode === 'raw') {
    return <pre className="dsh-fleet-screen-raw">{text}</pre>
  }
  const plain = stripAnsi(lines.join('\n'))
  if (!/\x1b\[/.test(text) || isMarkdownExcerpt(plain)) {
    return <RichMarkdown text={plain} onOpenFile={onOpenFile} />
  }
  const parsed = parseAnsi(text)
  return (
    <pre className="dsh-fleet-screen-ansi">
      {parsed.map((line, lineIndex) => (
        <span key={lineIndex}>
          {line.map((span, spanIndex) => (
            <span key={`${lineIndex}-${spanIndex}`} style={spanToReactStyle(span.style)}>{span.text}</span>
          ))}
          {lineIndex < parsed.length - 1 ? '\n' : null}
        </span>
      ))}
    </pre>
  )
}

function resolveMetricsSummary(pane, metrics, footerRuntime) {
  const src = (metrics && typeof metrics === 'object')
    ? metrics
    : (pane?.metrics && typeof pane.metrics === 'object' ? pane.metrics : null)
  const usage = src?.usage || pane?.usage || null
  const context = src?.context || pane?.context || null
  const activity = src?.activity || null

  const turns = finite(activity?.turns)
    ? activity.turns
    : finite(src?.turns)
      ? src.turns
      : finite(usage?.turns)
        ? usage.turns
        : finite(pane?.turns)
          ? pane.turns
          : null

  let cacheHitPercent = null
  if (finite(usage?.cacheHitPercent)) cacheHitPercent = Math.round(usage.cacheHitPercent)
  else if (finite(src?.cacheHitPercent)) cacheHitPercent = Math.round(src.cacheHitPercent)
  else if (usage) {
    const cr = finite(usage.cacheReadTokens) ? usage.cacheReadTokens : 0
    const uc = finite(usage.uncachedInputTokens) ? usage.uncachedInputTokens : 0
    const cw = finite(usage.cacheWriteTokens) ? usage.cacheWriteTokens : 0
    const denom = cr + uc + cw
    if (denom > 0) cacheHitPercent = Math.round((cr / denom) * 100)
  }

  let contextPercent = null
  if (finite(context?.percent)) contextPercent = Math.round(context.percent)
  else if (finite(context?.usedPercent)) contextPercent = Math.round(context.usedPercent)
  else if (finite(src?.contextPercent)) contextPercent = Math.round(src.contextPercent)
  else if (finite(footerRuntime?.contextPercent)) contextPercent = Math.round(footerRuntime.contextPercent)
  else if (finite(pane?.contextPercent)) contextPercent = Math.round(pane.contextPercent)

  return { turns, cacheHitPercent, contextPercent }
}

export function NodeDetailSheet({
  pane,
  now = Date.now(),
  metrics = null,
  transport = null,
  baseUrl = '',
  onClose,
  onEnterWorkbench,
  onOpenTerminal,
  onOpenDiff,
  onOpenFile = null,
  onPinRight,
  onOpenSsh,
  onSplitCompare,
  onRenamePane = null,
  className = '',
  style,
}) {
  const [liveScreenText, setLiveScreenText] = useState(null)
  const [liveMetrics, setLiveMetrics] = useState(null)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [previewUnavailable, setPreviewUnavailable] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const [previewMode, setPreviewMode] = useState('rendered')
  const [copiedCwd, setCopiedCwd] = useState(false)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [titleOverride, setTitleOverride] = useState(null)
  const renameInputRef = useRef(null)
  const copyTimerRef = useRef(null)

  const paneId = pane?.id || null

  // Reset per-pane transient state when switching inspected nodes
  useEffect(() => {
    setEditingTitle(false)
    setTitleOverride(null)
    setCopiedCwd(false)
    setLiveScreenText(null)
    setLiveMetrics(null)
    setPreviewUnavailable(false)
    setPreviewMode('rendered')
  }, [paneId])

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
  }, [])

  // Escape-to-close (defers to inline rename cancel when editing)
  useEffect(() => {
    if (!paneId || typeof window === 'undefined') return undefined
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return
      if (editingTitle) {
        e.preventDefault()
        setEditingTitle(false)
        return
      }
      e.preventDefault()
      onClose?.()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [paneId, editingTitle, onClose])

  // Lazy read-only fetch of live screen + metrics when opened on a live pane
  useEffect(() => {
    if (!paneId) return undefined
    const hasTransportScreen = typeof transport?.getScreen === 'function'
    const hasTransportMetrics = typeof transport?.getMetrics === 'function'
    const canHttpFallback = Boolean(baseUrl && typeof fetch === 'function')
    if (!hasTransportScreen && !hasTransportMetrics && !canHttpFallback) {
      setLoadingPreview(false)
      setPreviewUnavailable(true)
      return undefined
    }

    let cancelled = false
    setLoadingPreview(true)
    setPreviewUnavailable(false)

    const sdk = canHttpFallback ? createFleetApiClient({ adapter: new HttpAdapter({ baseUrl }) }) : null

    const fetchScreen = async () => {
      if (hasTransportScreen) return await transport.getScreen(paneId)
      if (sdk) return await sdk.panes.getScreen(paneId).catch(() => null)
      return null
    }

    const fetchMetrics = async () => {
      if (metrics) return metrics
      if (hasTransportMetrics) return await transport.getMetrics(paneId)
      if (sdk) return await sdk.telemetry.getMetrics(paneId).catch(() => null)
      return null
    }

    void Promise.allSettled([fetchScreen(), fetchMetrics()]).then(([screenRes, metricsRes]) => {
      if (cancelled) return
      let gotScreen = false
      if (screenRes.status === 'fulfilled' && screenRes.value && screenRes.value.ok !== false) {
        const text = typeof screenRes.value.text === 'string'
          ? screenRes.value.text
          : (typeof screenRes.value.screen === 'string' ? screenRes.value.screen : null)
        if (text !== null) {
          setLiveScreenText(text)
          gotScreen = true
        }
      }
      if (metricsRes.status === 'fulfilled' && metricsRes.value && metricsRes.value.ok !== false) {
        setLiveMetrics(metricsRes.value)
      }
      setPreviewUnavailable(!gotScreen)
      setLoadingPreview(false)
    })

    return () => {
      cancelled = true
    }
  }, [paneId, transport, baseUrl, metrics, refreshTick])

  const effectiveMetrics = metrics || liveMetrics
  const screenFooter = useMemo(
    () => (typeof liveScreenText === 'string' ? extractRuntimeFooter(liveScreenText) : null),
    [liveScreenText],
  )
  const previewLines = useMemo(
    () => cleanScreenExcerpt(liveScreenText || '', { maxLines: 18 }),
    [liveScreenText],
  )

  const mergedRuntime = useMemo(() => {
    const baseRuntime = effectiveMetrics?.runtime || pane?.runtime || pane?.metrics?.runtime || null
    const merged = mergeRuntimeInfo(screenFooter?.runtime || null, baseRuntime)
    if (merged) return merged
    return extractRuntimeBadge(pane, effectiveMetrics)
  }, [screenFooter, effectiveMetrics, pane])

  const swarmSummary = useMemo(() => {
    const fromMeta = extractSwarmSummary(pane, effectiveMetrics)
    if (fromMeta) return fromMeta
    if (screenFooter?.swarm) {
      return extractSwarmSummary({ swarm: screenFooter.swarm }, null)
    }
    return null
  }, [pane, effectiveMetrics, screenFooter])

  const handleStartRename = useCallback(() => {
    if (!pane || typeof onRenamePane !== 'function') return
    const current = titleOverride || paneDisplayTitle(pane)
    setTitleDraft(current)
    setEditingTitle(true)
    requestAnimationFrame(() => {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    })
  }, [pane, onRenamePane, titleOverride])

  const handleCommitRename = useCallback(async () => {
    setEditingTitle(false)
    const clean = titleDraft.trim()
    if (!pane || !clean || clean === (titleOverride || paneDisplayTitle(pane))) return
    setTitleOverride(clean)
    if (typeof onRenamePane === 'function') {
      const res = await onRenamePane(pane.id, clean)
      if (res && res.ok === false) setTitleOverride(null)
    }
  }, [pane, titleDraft, titleOverride, onRenamePane])

  const handleCopyCwd = useCallback(() => {
    const cwd = typeof pane?.cwd === 'string' ? pane.cwd.trim() : ''
    if (!cwd) return
    try {
      void globalThis.navigator?.clipboard?.writeText?.(cwd)
    } catch { /* ignore */ }
    setCopiedCwd(true)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopiedCwd(false), 1800)
  }, [pane])

  if (!pane) return null

  const toneInfo = classifyNodeTone(pane, now)
  const isShell = toneInfo.isShell
  const bot = isBotPane(pane)
  const machine = paneMachineKey(pane)
  const isRemote = Boolean(pane.isRemote || machine !== 'local')
  const title = titleOverride || paneDisplayTitle(pane)
  const brief = sanitizeWorkBrief(paneWorkBrief(pane))
  const elapsed = finite(pane.stateSince) ? formatElapsed(Math.max(0, now - pane.stateSince)) : '—'
  const worktree = inferWorktreeName(pane)
  const branch = (typeof pane.branch === 'string' && pane.branch.trim())
    || (typeof mergedRuntime?.branch === 'string' && mergedRuntime.branch.trim())
    || null
  const dirtyCount = finite(pane.dirtyCount) && pane.dirtyCount > 0 ? pane.dirtyCount : 0
  const readOnly = pane.writable === false
  const wsLabel = (typeof pane.workspaceLabel === 'string' && pane.workspaceLabel.trim())
    || pane.workspaceId
    || '默认工作区'
  const tabLabel = (typeof pane.tabLabel === 'string' && pane.tabLabel.trim())
    || pane.tabId
    || '主标签'
  const cwd = typeof pane.cwd === 'string' && pane.cwd.trim() ? pane.cwd.trim() : ''
  const metricsSummary = resolveMetricsSummary(pane, effectiveMetrics, mergedRuntime)
  const warnings = mergedRuntime?.warnings || screenFooter?.runtime?.warnings || null
  const warningCount = finite(warnings?.count) ? warnings.count : 0
  const recentActions = Array.isArray(pane.recentActions) && pane.recentActions.length > 0
    ? pane.recentActions.slice(0, 4)
    : (Array.isArray(effectiveMetrics?.recentActions) ? effectiveMetrics.recentActions.slice(0, 4) : [])

  const headerTileTone = isShell ? 'slate' : (bot ? 'violet' : toneInfo.iconTone)

  return (
    <aside
      role="dialog"
      aria-label={`节点详情：${title}`}
      data-node-detail-sheet={pane.id}
      data-node-tone={toneInfo.tone}
      className={`dsh-fleet-node-sheet dsh-fleet-node-sheet--${toneInfo.tone}${className ? ` ${className}` : ''}`}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        top: 56,
        right: 16,
        bottom: 34,
        width: 388,
        maxWidth: 'calc(100vw - 32px)',
        maxHeight: 'calc(100vh - 90px)',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 16,
        border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border-strong, rgba(128, 128, 128, 0.24)))',
        background: 'var(--fleet-glass-sheet, color-mix(in srgb, var(--dsw-specific-menu, var(--fleet-bg, #ffffff)) 88%, transparent))',
        backdropFilter: 'blur(26px) saturate(180%)',
        WebkitBackdropFilter: 'blur(26px) saturate(180%)',
        boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 20px 52px rgba(0, 0, 0, 0.22), 0 4px 14px rgba(0, 0, 0, 0.10)',
        color: 'var(--dsw-alias-label-primary, var(--fleet-text))',
        overflow: 'hidden',
        zIndex: 980,
        ...style,
      }}
    >
      {/* Top accent specular strip */}
      <div
        aria-hidden="true"
        className="dsh-fleet-node-sheet-accent"
        style={{
          height: 2.5,
          width: '100%',
          flexShrink: 0,
          background: `linear-gradient(90deg, ${toneInfo.color}, color-mix(in srgb, ${toneInfo.color} 22%, transparent))`,
        }}
      />

      {/* Header */}
      <div
        className="dsh-fleet-node-sheet-head"
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: 10,
          padding: '13px 14px 11px',
          borderBottom: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
          flexShrink: 0,
        }}
      >
        <IconTile tone={headerTileTone} size={34}>
          {isShell ? (
            <IconTerminal size={16} />
          ) : (
            <AgentGlyph kind={pane.agent?.kind} isBot={bot} isRemote={isRemote} size={18} />
          )}
        </IconTile>

        <div style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            {editingTitle ? (
              <input
                ref={renameInputRef}
                type="text"
                className="dsh-fleet-node-sheet-rename-input"
                value={titleDraft}
                aria-label="重命名节点标题"
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={handleCommitRename}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleCommitRename()
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    setEditingTitle(false)
                  }
                }}
                style={{
                  flex: '1 1 auto',
                  minWidth: 0,
                  fontSize: 14,
                  fontWeight: 620,
                  padding: '2px 7px',
                  borderRadius: 6,
                  border: '1px solid var(--dsw-alias-state-business-primary, var(--fleet-accent, #0A84FF))',
                  background: 'var(--fleet-bg)',
                  color: 'var(--fleet-text)',
                  outline: 'none',
                }}
              />
            ) : (
              <>
                <strong
                  className="dsh-fleet-node-sheet-title"
                  title={title}
                  style={{
                    flex: '1 1 auto',
                    minWidth: 0,
                    fontSize: 14.5,
                    fontWeight: 640,
                    lineHeight: 1.3,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {title}
                </strong>
                {typeof onRenamePane === 'function' && (
                  <button
                    type="button"
                    className="dsh-fleet-node-sheet-icon-btn"
                    title="重命名会话"
                    aria-label="重命名会话"
                    onClick={handleStartRename}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 24,
                      height: 24,
                      borderRadius: 6,
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--fleet-text-3)',
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    <IconEdit size={12} />
                  </button>
                )}
              </>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span
              className="dsh-fleet-node-sheet-status-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '2px 8px',
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 560,
                color: toneInfo.color,
                border: `0.5px solid color-mix(in srgb, ${toneInfo.color} 38%, transparent)`,
                background: `color-mix(in srgb, ${toneInfo.color} 12%, transparent)`,
              }}
            >
              <span className={toneInfo.dotClass} />
              <span>{toneInfo.label}</span>
            </span>

            <span className="dsh-fleet-pill" style={{ fontSize: 10.5, padding: '1px 7px' }}>
              {isShell ? 'Shell' : (bot ? 'Bot' : (pane.agent?.kind || 'Agent'))}
            </span>

            <span
              className="dsh-fleet-num"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                fontSize: 11,
                color: 'var(--fleet-text-3)',
              }}
            >
              <IconClock size={11} />
              <span>{elapsed}</span>
            </span>
          </div>
        </div>

        <button
          type="button"
          className="dsh-fleet-node-sheet-close"
          aria-label="关闭节点详情"
          title="关闭 (Esc)"
          onClick={() => onClose?.()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 26,
            height: 26,
            borderRadius: 999,
            border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
            background: 'var(--dsw-alias-bg-layer-1, var(--fleet-bg-elev))',
            color: 'var(--fleet-text-2)',
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <IconClose size={13} />
        </button>
      </div>

      {/* Scrollable Body */}
      <div
        className="dsh-fleet-node-sheet-body"
        style={{
          flex: '1 1 auto',
          overflowY: 'auto',
          padding: '12px 14px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        {/* Full Task Brief (never truncated to 1 line) */}
        <section
          className="dsh-fleet-node-sheet-brief-box"
          style={{
            padding: '10px 12px',
            borderRadius: 11,
            border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
            background: 'color-mix(in srgb, var(--fleet-bg-elev) 76%, transparent)',
          }}
        >
          <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--fleet-text-3)', marginBottom: 4 }}>
            任务摘要
          </div>
          <div
            className="dsh-fleet-node-sheet-brief"
            style={{
              fontSize: 12.5,
              lineHeight: 1.56,
              color: brief ? 'var(--fleet-text)' : 'var(--fleet-text-3)',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {brief || (isShell ? '交互式终端 Shell 面板，随时可切入终端执行命令。' : '当前会话暂无详细工作摘要，可查看下方实时屏幕动态或进入工作台对话。')}
          </div>
        </section>

        {/* Runtime Badges (Model / Effort / Branch / Context Ring / Warnings) */}
        {(mergedRuntime || branch || metricsSummary.contextPercent !== null || warningCount > 0) && (
          <section
            className="dsh-fleet-node-sheet-runtime"
            style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}
          >
            {mergedRuntime?.model && (
              <span
                className="dsh-fleet-pill"
                title={mergedRuntime.raw || mergedRuntime.model}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '3px 8px',
                  fontSize: 11,
                  fontFamily: 'var(--fleet-mono)',
                }}
              >
                <IconSliders size={11} />
                <span>{mergedRuntime.model}</span>
                {mergedRuntime.effort && (
                  <span style={{ color: 'var(--fleet-text-3)' }}>· {mergedRuntime.effort}</span>
                )}
              </span>
            )}

            {mergedRuntime?.mode && (
              <span className="dsh-fleet-pill" style={{ fontSize: 11, padding: '3px 8px' }}>
                {mergedRuntime.mode}
              </span>
            )}

            {branch && (
              <span
                className="dsh-fleet-pill"
                title={`Git 分支：${branch}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '3px 8px',
                  fontSize: 11,
                  fontFamily: 'var(--fleet-mono)',
                  maxWidth: 210,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                <IconGitBranch size={11} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{branch}</span>
              </span>
            )}

            {metricsSummary.contextPercent !== null && (
              <span
                className="dsh-fleet-pill dsh-fleet-num"
                title={`上下文占用 ${metricsSummary.contextPercent}%`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '2px 8px',
                  fontSize: 11,
                  fontWeight: 560,
                }}
              >
                <SheetContextRing percent={metricsSummary.contextPercent} />
                <span>Context {metricsSummary.contextPercent}%</span>
              </span>
            )}

            {warningCount > 0 && (
              <button
                type="button"
                className="dsh-fleet-pill dsh-fleet-node-sheet-warning-pill"
                onClick={() => onOpenTerminal?.(pane.id, pane)}
                title={warnings?.hint ? `点击查看终端警告 (${warnings.hint})` : '点击进入终端查看警告'}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '3px 8px',
                  fontSize: 11,
                  fontWeight: 560,
                  color: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, var(--fleet-c-blocked, #FF9F0A)))',
                  border: '0.5px solid color-mix(in srgb, var(--fleet-c-blocked, #FF9F0A) 40%, transparent)',
                  background: 'color-mix(in srgb, var(--fleet-c-blocked, #FF9F0A) 12%, transparent)',
                  cursor: onOpenTerminal ? 'pointer' : 'default',
                }}
              >
                <IconWarningTriangle size={12} />
                <span>{warningCount} warning{warningCount > 1 ? 's' : ''}</span>
              </button>
            )}
          </section>
        )}

        {/* Compact Telemetry Strip */}
        {(metricsSummary.turns !== null || metricsSummary.cacheHitPercent !== null || metricsSummary.contextPercent !== null) && (
          <div
            className="dsh-fleet-node-sheet-metrics dsh-fleet-num"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 8,
              padding: '8px 10px',
              borderRadius: 10,
              border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
              background: 'color-mix(in srgb, var(--fleet-bg-elev) 72%, transparent)',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 10, color: 'var(--fleet-text-3)' }}>对话轮次</span>
              <strong style={{ fontSize: 13, fontWeight: 620 }}>
                {metricsSummary.turns !== null ? metricsSummary.turns : '—'}
              </strong>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 10, color: 'var(--fleet-text-3)' }}>缓存命中</span>
              <strong
                style={{
                  fontSize: 13,
                  fontWeight: 620,
                  color: metricsSummary.cacheHitPercent !== null && metricsSummary.cacheHitPercent >= 70
                    ? 'var(--dsw-alias-state-success-primary, var(--fleet-c-success, #30D158))'
                    : 'var(--fleet-text)',
                }}
              >
                {metricsSummary.cacheHitPercent !== null ? `${metricsSummary.cacheHitPercent}%` : '—'}
              </strong>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 10, color: 'var(--fleet-text-3)' }}>上下文水位</span>
              <strong style={{ fontSize: 13, fontWeight: 620 }}>
                {metricsSummary.contextPercent !== null ? `${metricsSummary.contextPercent}%` : '—'}
              </strong>
            </div>
          </div>
        )}

        {/* Coordinate Metadata Grid */}
        <section
          className="dsh-fleet-node-sheet-coords"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: '10px 11px',
            borderRadius: 11,
            border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
            background: 'color-mix(in srgb, var(--fleet-bg-elev) 68%, transparent)',
          }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: '8px 10px',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 10, color: 'var(--fleet-text-3)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <IconServer size={10} /> 主机
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 560, minWidth: 0 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {isRemote ? machine : '本机'}
                </span>
                {readOnly && (
                  <span className="dsh-fleet-pill" style={{ fontSize: 9.5, padding: '0 5px' }} title={pane.writableReason || '只读'}>
                    <IconLock size={9} /> 只读
                  </span>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 10, color: 'var(--fleet-text-3)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <IconFolderOpen size={10} /> 工作区
              </span>
              <span
                title={wsLabel}
                style={{ fontSize: 12, fontWeight: 560, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {wsLabel}
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 10, color: 'var(--fleet-text-3)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                {worktree ? <IconWorktree size={10} /> : <IconGitBranch size={10} />} Worktree / 分支
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                <span
                  title={worktree || branch || '—'}
                  style={{
                    fontSize: 11.5,
                    fontFamily: 'var(--fleet-mono)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {worktree || branch || '—'}
                </span>
                {dirtyCount > 0 && (
                  <span className="dsh-fleet-pill dsh-fleet-pill--stale dsh-fleet-num" style={{ fontSize: 9.5, padding: '0 5px' }}>
                    +{dirtyCount}
                  </span>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 10, color: 'var(--fleet-text-3)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <IconLayout size={10} /> Tab · Pane
              </span>
              <span
                title={`${tabLabel} · ${pane.id}`}
                style={{
                  fontSize: 11.5,
                  fontFamily: 'var(--fleet-mono)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {tabLabel} · {pane.id}
              </span>
            </div>
          </div>

          {cwd && (
            <div
              className="dsh-fleet-node-sheet-cwd"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                paddingTop: 7,
                borderTop: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
                minWidth: 0,
              }}
            >
              <IconCodeFile size={12} style={{ color: 'var(--fleet-text-3)', flexShrink: 0 }} />
              <span
                title={cwd}
                style={{
                  flex: '1 1 auto',
                  minWidth: 0,
                  fontSize: 11,
                  fontFamily: 'var(--fleet-mono)',
                  color: 'var(--fleet-text-2)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {cwd}
              </span>
              <button
                type="button"
                className="dsh-fleet-btn dsh-fleet-btn--sm"
                onClick={handleCopyCwd}
                title="复制工作目录路径"
                style={{ flexShrink: 0, padding: '2px 7px', fontSize: 10.5 }}
              >
                {copiedCwd ? <IconCheck size={11} /> : <IconCopy size={11} />}
                <span>{copiedCwd ? '已复制' : '复制'}</span>
              </button>
            </div>
          )}
        </section>

        {/* Swarm Status Card */}
        {swarmSummary && (
          <section
            className="dsh-fleet-node-sheet-swarm"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: '9px 11px',
              borderRadius: 11,
              border: '0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, #0A84FF) 30%, var(--fleet-border))',
              background: 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #0A84FF) 7%, transparent)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <IconTile tone="indigo" size={20}>
                  <IconWorkflow size={11} />
                </IconTile>
                <strong
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Swarm · {swarmSummary.title}
                </strong>
              </span>
              <span className="dsh-fleet-pill dsh-fleet-num" style={{ fontSize: 10.5, flexShrink: 0 }}>
                {swarmSummary.totalWorkers > 0
                  ? `${swarmSummary.activeWorkers}/${swarmSummary.totalWorkers} 运行`
                  : swarmSummary.state}
                {swarmSummary.posts !== null ? ` · ${swarmSummary.posts} 帖` : ''}
              </span>
            </div>
            {swarmSummary.workers.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {swarmSummary.workers.slice(0, 6).map((w, idx) => {
                  const st = String(w.state || w.status || '').toLowerCase()
                  const dotCls = st === 'working' || st === 'running'
                    ? 'dsh-fleet-dot dsh-fleet-dot--working'
                    : st === 'done' || st === 'killed'
                      ? 'dsh-fleet-dot dsh-fleet-dot--done'
                      : 'dsh-fleet-dot dsh-fleet-dot--idle'
                  return (
                    <span
                      key={`${w.name || idx}`}
                      className="dsh-fleet-pill"
                      style={{ fontSize: 10.5, padding: '1px 7px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    >
                      <span className={dotCls} />
                      <span>{w.name || `worker-${idx + 1}`}</span>
                    </span>
                  )
                })}
              </div>
            )}
          </section>
        )}

        {/* Recent Actions Trail */}
        {recentActions.length > 0 && (
          <section
            className="dsh-fleet-node-sheet-actions-trail"
            style={{ display: 'flex', flexDirection: 'column', gap: 5 }}
          >
            <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--fleet-text-3)' }}>
              最近动作
            </div>
            {recentActions.map((act, idx) => (
              <div
                key={`${act.kind || 'act'}-${idx}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 11.5,
                  color: 'var(--fleet-text-2)',
                  padding: '4px 8px',
                  borderRadius: 7,
                  background: 'color-mix(in srgb, var(--fleet-bg-elev) 62%, transparent)',
                  minWidth: 0,
                }}
              >
                <span style={{ color: 'var(--fleet-text-3)', display: 'inline-flex', flexShrink: 0 }}>
                  <ActionIcon kind={act.kind} />
                </span>
                <span
                  title={act.label}
                  style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {act.label || act.kind}
                </span>
                {finite(act.at) && (
                  <span className="dsh-fleet-num" style={{ fontSize: 10, color: 'var(--fleet-text-3)', flexShrink: 0 }}>
                    {formatElapsed(Math.max(0, now - act.at))}前
                  </span>
                )}
              </div>
            ))}
          </section>
        )}

        {/* Lazy Read-Only 6-Line Live Screen Preview */}
        <section
          className="dsh-fleet-node-sheet-preview-wrap"
          style={{ display: 'flex', flexDirection: 'column', gap: 5 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--fleet-text-3)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <IconTerminal size={11} />
              <span>实时屏幕摘录（只读）</span>
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <div className="dsh-fleet-screen-toggle" role="group" aria-label="摘录显示模式">
                <button type="button" className={previewMode === 'rendered' ? 'is-active' : ''} onClick={() => setPreviewMode('rendered')}>渲染</button>
                <button type="button" className={previewMode === 'raw' ? 'is-active' : ''} onClick={() => setPreviewMode('raw')}>原文</button>
              </div>
              <button
                type="button"
                className="dsh-fleet-btn dsh-fleet-btn--sm"
                onClick={() => setRefreshTick((n) => n + 1)}
                disabled={loadingPreview}
                title="刷新实时预览"
                style={{ padding: '1px 7px', fontSize: 10.5 }}
              >
                <IconRefresh size={10} className={loadingPreview ? 'dsh-fleet-spin' : undefined} />
                <span>刷新</span>
              </button>
              {typeof onOpenTerminal === 'function' && (
                <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => onOpenTerminal(pane.id, pane)} style={{ padding: '1px 7px', fontSize: 10.5 }}>
                  <IconTerminal size={10} />
                  <span>打开终端</span>
                </button>
              )}
            </div>
          </div>
          <div className="dsh-fleet-node-sheet-preview">
            {loadingPreview
              ? <div className="dsh-fleet-screen-empty">正在读取实时终端画面…</div>
              : previewLines.length > 0
                ? <ScreenExcerpt rawText={liveScreenText} mode={previewMode} maxLines={18} />
                : <div className="dsh-fleet-screen-empty">{previewUnavailable && liveScreenText ? '当前仅检测到终端状态栏，暂无正文输出。' : '屏幕当前为空白。'}</div>}
          </div>
        </section>
      </div>

      {/* Primary macOS Action Bar */}
      <footer
        className="dsh-fleet-node-sheet-footer"
        style={{
          padding: '11px 14px 13px',
          borderTop: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
          background: 'color-mix(in srgb, var(--fleet-bg-elev) 72%, transparent)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-node-sheet-enter-btn"
          data-node-sheet-action="enter-workbench"
          onClick={() => onEnterWorkbench?.(pane.id, pane)}
          style={{
            width: '100%',
            justifyContent: 'center',
            gap: 6,
            padding: '8px 12px',
            borderRadius: 9,
            fontSize: 12.5,
            fontWeight: 600,
          }}
        >
          <IconMessage size={13} />
          <span>进入工作台对话</span>
        </button>

        <div
          className="dsh-fleet-node-sheet-secondary-actions"
          style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}
        >
          {typeof onOpenTerminal === 'function' && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              data-node-sheet-action="open-terminal"
              onClick={() => onOpenTerminal(pane.id, pane)}
              style={{ flex: '1 1 auto', justifyContent: 'center' }}
            >
              <IconTerminal size={11} />
              <span>交互终端</span>
            </button>
          )}
          {typeof onOpenDiff === 'function' && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              data-node-sheet-action="open-diff"
              onClick={() => onOpenDiff(pane.id, pane)}
              style={{ flex: '1 1 auto', justifyContent: 'center' }}
            >
              <IconDiff size={11} />
              <span>变更 Diff</span>
            </button>
          )}
          {typeof onPinRight === 'function' && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              data-node-sheet-action="pin-right"
              onClick={() => onPinRight(pane.id, pane)}
              style={{ flex: '1 1 auto', justifyContent: 'center' }}
            >
              <IconPanelRight size={11} />
              <span>钉到右栏</span>
            </button>
          )}
          {isRemote && typeof onOpenSsh === 'function' && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              data-node-sheet-action="open-ssh"
              onClick={() => onOpenSsh(machine, pane)}
              style={{ flex: '1 1 auto', justifyContent: 'center' }}
            >
              <IconGlobe size={11} />
              <span>SSH 终端</span>
            </button>
          )}
          {typeof onSplitCompare === 'function' && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              data-node-sheet-action="split-compare"
              onClick={() => onSplitCompare(pane)}
              style={{ flex: '1 1 auto', justifyContent: 'center' }}
            >
              <IconColumns size={11} />
              <span>双屏对比</span>
            </button>
          )}
        </div>
      </footer>
    </aside>
  )
}
