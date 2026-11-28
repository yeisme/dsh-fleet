/**
 * DSH-native Portal Task Hover Card (V7).
 * Displays real `sessionTitle`, `taskBrief`, coordinates (Host / Worktree / Workspace · Tab · Pane),
 * live telemetry mini-bar, recent actions trail, compact Runtime & Swarm summary, and quick actions.
 *
 * Uses Portal rendering into `document.body` (SSR-safe), 220ms hover intent delay,
 * 120ms stay grace when moving pointer onto the card, and automatic viewport flip/clamp.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getPortalRoot } from './portal-root.jsx'
import { formatElapsed, isStalled } from '../../../shared/fleet/attention.js'
import {
  AgentGlyph,
  IconActivity,
  IconAlert,
  IconDiff,
  IconFile,
  IconGitBranch,
  IconHistory,
  IconLock,
  IconPlay,
  IconServer,
  IconSliders,
  IconTerminal,
  IconWorktree,
} from './icons.jsx'

const ENTER_DELAY_MS = 220
const LEAVE_GRACE_MS = 120
const VIEWPORT_PAD = 10
const ANCHOR_GAP = 8

const STATUS_META = {
  working: {
    label: '运行中',
    color: 'var(--dsw-alias-state-business-primary, var(--fleet-c-working, #3964fe))',
    dot: 'dsh-fleet-dot dsh-fleet-dot--working',
  },
  blocked: {
    label: '待审批',
    color: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, var(--fleet-c-blocked, #ff9f0a)))',
    dot: 'dsh-fleet-dot dsh-fleet-dot--blocked',
  },
  done: {
    label: '已完成',
    color: 'var(--dsw-alias-state-success-primary, var(--fleet-c-success, #30d158))',
    dot: 'dsh-fleet-dot dsh-fleet-dot--done',
  },
  stalled: {
    label: '停滞',
    color: 'var(--dsw-alias-state-error-primary, var(--fleet-c-error, #ff453a))',
    dot: 'dsh-fleet-dot dsh-fleet-dot--stalled',
  },
  idle: {
    label: '空闲',
    color: 'var(--fleet-c-idle, #8e8e93)',
    dot: 'dsh-fleet-dot dsh-fleet-dot--idle',
  },
  offline: {
    label: '离线',
    color: 'var(--fleet-c-idle, #8e8e93)',
    dot: 'dsh-fleet-dot dsh-fleet-dot--idle',
  },
  unknown: {
    label: '未识别',
    color: 'var(--fleet-c-idle, #8e8e93)',
    dot: 'dsh-fleet-dot dsh-fleet-dot--unknown',
  },
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

const RUNTIME_MODE_COLORS = {
  auto: 'var(--dsw-alias-state-success-primary, var(--fleet-c-success, #30d158))',
  plan: 'var(--dsw-alias-state-business-primary, var(--fleet-c-working, #3964fe))',
  bypass: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, var(--fleet-c-blocked, #ff9f0a)))',
}

/** Extract structured runtime summary (`auto · Gemini 4 Neon · xhigh`) from metrics or pane. */
export function extractRuntimeBadge(pane, metricsProp = null) {
  const src = (metricsProp && typeof metricsProp === 'object' ? metricsProp.runtime : null)
    || (pane?.runtime && typeof pane.runtime === 'object' ? pane.runtime : null)
    || (pane?.metrics?.runtime && typeof pane.metrics.runtime === 'object' ? pane.metrics.runtime : null)
    || null
  if (!src) return null

  const mode = typeof src.mode === 'string' && src.mode.trim() ? src.mode.trim() : null
  const profile = typeof src.profile === 'string' && src.profile.trim() ? src.profile.trim() : null
  const model = typeof src.model === 'string' && src.model.trim()
    ? src.model.trim()
    : (typeof src.modelDisplay === 'string' && src.modelDisplay.trim() ? src.modelDisplay.trim() : null)
  const effort = typeof src.effort === 'string' && src.effort.trim() ? src.effort.trim() : null
  const parts = [mode, profile, model, effort].filter(Boolean)
  const label = parts.length > 0
    ? parts.join(' · ')
    : (typeof src.raw === 'string' && src.raw.trim() ? src.raw.trim() : null)
  if (!label) return null

  const modeKey = (mode || '').toLowerCase()
  const modeColor = RUNTIME_MODE_COLORS[modeKey] || 'var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))'
  return { mode, profile, model, effort, label, raw: src.raw || label, modeColor }
}

const RAW_CLI_TITLE_RE = /^(?:agy|antigravity(?:-cli)?|claude(?:-code)?|codex(?:-cli)?|pi|opencode)\s+-{1,2}[a-z0-9]/i
const AGENT_DISPLAY_PREFIX_RE = /^(?:agy|antigravity(?:-cli)?|claude(?:-code)?|codex(?:-cli)?|pi|opencode)\s*[·•:\-–—]\s*/i
const GENERIC_AGENT_TITLES = new Set([
  'agy',
  'antigravity',
  'antigravity-cli',
  'claude',
  'claude-code',
  'claude code',
  'claudecode',
  'codex',
  'codex-cli',
  'pi',
  'π',
  'opencode',
  'agent',
  'shell',
  'terminal',
  'default',
  'untitled',
])
const GENERIC_TAB_RE = /^(?:\d+|main|default|tab[-_\s]?\d+|window[-_\s]?\d+|pane[-_\s]?\d+)$/i
const MEANINGLESS_BASENAMES = new Set(['', '/', '.', '..', 'users', 'home', 'tmp', 'var', 'root', 'opt', 'etc', 'usr'])

function isGenericOrRawCliTitle(value) {
  if (typeof value !== 'string') return true
  const trimmed = value.trim()
  if (!trimmed) return true
  const lowered = trimmed.toLowerCase()
  if (GENERIC_AGENT_TITLES.has(lowered) || RAW_CLI_TITLE_RE.test(trimmed)) return true
  if (AGENT_DISPLAY_PREFIX_RE.test(trimmed)) {
    const rest = trimmed.replace(AGENT_DISPLAY_PREFIX_RE, '').trim()
    if (!rest || GENERIC_AGENT_TITLES.has(rest.toLowerCase()) || RAW_CLI_TITLE_RE.test(rest)) {
      return true
    }
  }
  return false
}

/** Extract compact Swarm orchestration summary from metrics or pane. */
export function extractSwarmSummary(pane, metricsProp = null) {
  const src = (metricsProp && typeof metricsProp === 'object' ? metricsProp.swarm : null)
    || (pane?.swarm && typeof pane.swarm === 'object' ? pane.swarm : null)
    || (pane?.metrics?.swarm && typeof pane.metrics.swarm === 'object' ? pane.metrics.swarm : null)
    || null
  if (!src) return null

  let workers = Array.isArray(src.workers) ? src.workers.filter(Boolean) : []
  if (workers.length === 0 && src.tasks && !Array.isArray(src.tasks) && typeof src.tasks === 'object') {
    const defaultStatus = src.active === false ? 'done' : 'working'
    workers = Object.entries(src.tasks).map(([name, task]) => ({
      name,
      status: defaultStatus,
      task: typeof task === 'string' ? task : '',
    }))
  }
  const goalTitle = src.goal && typeof src.goal === 'object'
    ? (typeof src.goal.title === 'string' && src.goal.title.trim() ? src.goal.title.trim() : (typeof src.goal.line === 'string' && src.goal.line.trim() ? src.goal.line.trim() : null))
    : (typeof src.goal === 'string' && src.goal.trim() ? src.goal.trim() : null)
  const title = goalTitle || (typeof src.title === 'string' && src.title.trim() ? src.title.trim() : null)
  const state = typeof src.state === 'string' && src.state.trim() ? src.state.trim() : null
  const posts = finite(src.posts) ? src.posts : (finite(src.postCount) ? src.postCount : null)
  const activeWorkers = workers.filter((w) => w.state === 'working' || w.status === 'working').length
  const doneWorkers = workers.filter((w) => w.state === 'done' || w.state === 'killed' || w.status === 'done').length
  if (!title && !state && workers.length === 0 && posts === null) return null

  return {
    title: title || 'Swarm 编排',
    state: state || (activeWorkers > 0 ? 'running' : doneWorkers > 0 ? 'done' : 'active'),
    posts,
    workers,
    totalWorkers: workers.length,
    activeWorkers,
    doneWorkers,
  }
}

/** Compute human-readable task title with V6/V8 sessionTitle priority and generic-title enrichment. */
export function paneDisplayTitle(pane) {
  if (!pane) return '未命名会话'
  const candidates = [
    pane.sessionTitle,
    pane.label,
    pane.title,
    pane.agent?.name,
    pane.agent?.display,
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() && !isGenericOrRawCliTitle(c)) return c.trim()
  }

  const kind = typeof pane.agent?.kind === 'string' && pane.agent.kind.trim()
    ? pane.agent.kind.trim()
    : null

  const tabLabel = typeof pane.tabLabel === 'string' ? pane.tabLabel.trim() : ''
  if (tabLabel && !GENERIC_TAB_RE.test(tabLabel) && !isGenericOrRawCliTitle(tabLabel)) {
    return kind ? `${tabLabel} · ${kind}` : tabLabel
  }

  if (typeof pane.cwd === 'string' && pane.cwd.trim()) {
    const base = pane.cwd.trim().replace(/[/\\]+$/, '').split(/[/\\]/).pop() || ''
    if (base && !MEANINGLESS_BASENAMES.has(base.toLowerCase())) {
      return kind ? `${base} · ${kind}` : base
    }
  }

  const wsLabel = typeof pane.workspaceLabel === 'string' ? pane.workspaceLabel.trim() : ''
  if (wsLabel && wsLabel.toLowerCase() !== 'bots' && !isGenericOrRawCliTitle(wsLabel)) {
    return kind ? `${wsLabel} · ${kind}` : wsLabel
  }

  const machine = paneMachineKey(pane)
  if (kind && machine !== 'local') {
    return `${machine} · ${kind}`
  }

  return pane.title || pane.agent?.display || pane.id || '未命名会话'
}

/** Compute real task work description with V6 taskBrief priority. */
export function paneWorkBrief(pane) {
  if (!pane) return ''
  if (typeof pane.taskBrief === 'string' && pane.taskBrief.trim()) return pane.taskBrief.trim()
  if (typeof pane.summary === 'string' && pane.summary.trim()) return pane.summary.trim()
  return ''
}

export function paneMachineKey(pane) {
  if (!pane) return 'local'
  if (typeof pane.machine === 'string' && pane.machine.trim() && pane.machine !== 'local') {
    return pane.machine.trim()
  }
  if (typeof pane.id === 'string' && pane.id.startsWith('m:')) {
    const parts = pane.id.split(':')
    if (parts[1]) return parts[1]
  }
  return 'local'
}

export function paneEffectiveStatus(pane, now = Date.now()) {
  if (!pane) return 'idle'
  if (pane.status === 'working' && (pane.stalled === true || isStalled(pane, now))) return 'stalled'
  if (
    pane.status === 'blocked' ||
    pane.status === 'working' ||
    pane.status === 'done' ||
    pane.status === 'idle' ||
    pane.status === 'offline'
  ) {
    return pane.status
  }
  return 'unknown'
}

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

function inferWorktreeFromCwd(pane) {
  if (typeof pane?.worktree === 'string' && pane.worktree.trim()) return pane.worktree.trim()
  if (typeof pane?.cwd === 'string') {
    const m = pane.cwd.match(/\.worktrees\/([^/]+)/)
    if (m?.[1]) return m[1]
  }
  return null
}

function shortPaneId(id) {
  if (typeof id !== 'string') return ''
  if (id.length <= 16) return id
  const parts = id.split(':')
  return parts[parts.length - 1] || id.slice(-12)
}

function extractMetricsRow(pane, metricsProp) {
  const src = metricsProp && typeof metricsProp === 'object'
    ? metricsProp
    : (pane?.metrics && typeof pane.metrics === 'object' ? pane.metrics : null)
  const usage = src?.usage || pane?.usage || null
  const context = src?.context || pane?.context || null

  const turns = finite(src?.turns)
    ? src.turns
    : finite(usage?.turns)
      ? usage.turns
      : finite(pane?.turns)
        ? pane.turns
        : null

  let cacheHitPercent = null
  if (finite(usage?.cacheHitPercent)) {
    cacheHitPercent = Math.round(usage.cacheHitPercent)
  } else if (finite(src?.cacheHitPercent)) {
    cacheHitPercent = Math.round(src.cacheHitPercent)
  } else if (usage) {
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
  else if (finite(pane?.contextPercent)) contextPercent = Math.round(pane.contextPercent)

  if (turns === null && cacheHitPercent === null && contextPercent === null) return null
  return { turns, cacheHitPercent, contextPercent }
}

function ActionKindIcon({ kind }) {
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

/**
 * Pure position calculator with automatic viewport flip & clamp so the floating card
 * never clips off-screen on any edge.
 */
export function computeHoverPosition(anchorRect, cardRect, preferred = 'right', viewport = null) {
  const vw = viewport?.width ?? (typeof window !== 'undefined' ? window.innerWidth : 1440)
  const vh = viewport?.height ?? (typeof window !== 'undefined' ? window.innerHeight : 900)
  const cw = cardRect?.width > 0 ? cardRect.width : 336
  const ch = cardRect?.height > 0 ? cardRect.height : 260

  const orderMap = {
    right: ['right', 'left', 'bottom', 'top'],
    left: ['left', 'right', 'bottom', 'top'],
    bottom: ['bottom', 'top', 'right', 'left'],
    top: ['top', 'bottom', 'right', 'left'],
  }
  const candidates = orderMap[preferred] || orderMap.right

  const fits = (side) => {
    if (side === 'right') return anchorRect.right + ANCHOR_GAP + cw <= vw - VIEWPORT_PAD
    if (side === 'left') return anchorRect.left - ANCHOR_GAP - cw >= VIEWPORT_PAD
    if (side === 'bottom') return anchorRect.bottom + ANCHOR_GAP + ch <= vh - VIEWPORT_PAD
    if (side === 'top') return anchorRect.top - ANCHOR_GAP - ch >= VIEWPORT_PAD
    return false
  }

  const chosen = candidates.find(fits) || preferred
  let left = anchorRect.right + ANCHOR_GAP
  let top = anchorRect.top

  if (chosen === 'right') {
    left = anchorRect.right + ANCHOR_GAP
    top = anchorRect.top - 4
  } else if (chosen === 'left') {
    left = anchorRect.left - ANCHOR_GAP - cw
    top = anchorRect.top - 4
  } else if (chosen === 'bottom') {
    left = anchorRect.left
    top = anchorRect.bottom + ANCHOR_GAP
  } else {
    left = anchorRect.left
    top = anchorRect.top - ANCHOR_GAP - ch
  }

  left = Math.max(VIEWPORT_PAD, Math.min(vw - cw - VIEWPORT_PAD, left))
  top = Math.max(VIEWPORT_PAD, Math.min(vh - ch - VIEWPORT_PAD, top))

  return { left: Math.round(left), top: Math.round(top), placement: chosen }
}

export function TaskHoverCard({
  pane,
  now = Date.now(),
  metrics = null,
  style,
  cardRef,
  onMouseEnter,
  onMouseLeave,
  onSelect,
  onPinRight,
  onOpenTerminal,
  onDismiss,
}) {
  if (!pane) return null

  const status = paneEffectiveStatus(pane, now)
  const stMeta = STATUS_META[status] || STATUS_META.unknown
  const title = paneDisplayTitle(pane)
  const brief = paneWorkBrief(pane)
  const isShell = pane.agent === null
  const bot = isBotPane(pane)
  const machine = paneMachineKey(pane)
  const isRemote = Boolean(pane.isRemote || machine !== 'local')
  const elapsed = finite(pane.stateSince) ? formatElapsed(Math.max(0, now - pane.stateSince)) : '—'
  const worktree = inferWorktreeFromCwd(pane)
  const branch = typeof pane.branch === 'string' && pane.branch.trim() ? pane.branch.trim() : null
  const dirtyCount = finite(pane.dirtyCount) && pane.dirtyCount > 0 ? pane.dirtyCount : 0
  const readOnly = pane.writable === false

  const wsLabel = (typeof pane.workspaceLabel === 'string' && pane.workspaceLabel.trim())
    || pane.workspaceId
    || ''
  const tabLabel = (typeof pane.tabLabel === 'string' && pane.tabLabel.trim())
    || pane.tabId
    || ''
  const coords = [wsLabel, tabLabel, shortPaneId(pane.id)].filter(Boolean).join(' · ')

  const metricsRow = extractMetricsRow(pane, metrics)
  const runtimeBadge = extractRuntimeBadge(pane, metrics)
  const swarmSummary = extractSwarmSummary(pane, metrics)
  const recentActions = Array.isArray(pane.recentActions) ? pane.recentActions.slice(0, 3) : []
  const hasActions = Boolean(onSelect || onPinRight || onOpenTerminal)

  const handleAction = (fn) => (e) => {
    e.stopPropagation()
    onDismiss?.()
    fn?.(pane.id, pane)
  }

  return (
    <div
      ref={cardRef}
      role="tooltip"
      className="dsh-fleet-hover-card"
      data-hover-pane-id={pane.id}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{
        width: 340,
        maxWidth: 'calc(100vw - 20px)',
        padding: '12px 13px 11px',
        borderRadius: 11,
        border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border-strong, rgba(0, 0, 0, 0.14)))',
        background: 'var(--dsw-specific-menu, var(--fleet-menu-bg, var(--fleet-card, #ffffff)))',
        color: 'var(--dsw-alias-label-primary, var(--fleet-text, #1d1d1f))',
        boxShadow: 'var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.16), 0 2px 6px rgba(0, 0, 0, 0.08))',
        display: 'flex',
        flexDirection: 'column',
        gap: 9,
        fontSize: 12,
        lineHeight: 1.45,
        zIndex: 9990,
        ...style,
      }}
    >
      {/* Header: Glyph + Session Title + Status Pill + Elapsed */}
      <div className="dsh-fleet-hover-card-head" style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <span style={{ paddingTop: 2, flexShrink: 0 }}>
          {isShell ? (
            <IconTerminal size={16} style={{ color: 'var(--fleet-text-2)' }} />
          ) : (
            <AgentGlyph kind={pane.agent?.kind} isBot={bot} isRemote={isRemote} size={17} />
          )}
        </span>
        <div style={{ flex: '1 1 auto', minWidth: 0 }}>
          <div
            className="dsh-fleet-hover-card-title"
            title={title}
            style={{
              fontSize: 13,
              fontWeight: 620,
              color: 'var(--dsw-alias-label-primary, var(--fleet-text))',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              lineHeight: 1.32,
            }}
          >
            {title}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, flexWrap: 'wrap' }}>
            <span
              className="dsh-fleet-hover-card-status"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '1px 7px',
                borderRadius: 999,
                fontSize: 10.5,
                fontWeight: 540,
                color: stMeta.color,
                border: `0.5px solid color-mix(in srgb, ${stMeta.color} 36%, transparent)`,
                background: `color-mix(in srgb, ${stMeta.color} 10%, transparent)`,
              }}
            >
              <span className={stMeta.dot} />
              <span>{stMeta.label}</span>
            </span>
            <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
              {elapsed}
            </span>
            {pane.agent?.kind && (
              <span className="dsh-fleet-pill" style={{ fontSize: 10, padding: '0 6px' }}>
                {bot ? 'Bot' : pane.agent.kind}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 2-3 Line Task Brief */}
      {brief ? (
        <div
          className="dsh-fleet-hover-card-brief"
          style={{
            fontSize: 12,
            color: 'var(--dsw-alias-label-secondary, var(--fleet-text-2))',
            lineHeight: 1.48,
            overflow: 'hidden',
            display: '-webkit-box',
            WebkitLineClamp: 3,
            WebkitBoxOrient: 'vertical',
            wordBreak: 'break-word',
          }}
        >
          {brief}
        </div>
      ) : (
        <div className="dsh-fleet-hover-card-brief dsh-fleet-hover-card-brief--empty" style={{ fontSize: 11.5, color: 'var(--fleet-text-3)' }}>
          {isShell ? '交互 Shell 面板' : '当前暂无任务工作摘要'}
        </div>
      )}

      {/* Compact Metadata Chips */}
      <div
        className="dsh-fleet-hover-card-chips"
        style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}
      >
        <span className="dsh-fleet-pill dsh-fleet-hover-chip" title={`主机：${isRemote ? machine : '本机'}`}>
          <IconServer size={11} />
          <span>{isRemote ? machine : '本机'}</span>
        </span>
        {readOnly && (
          <span className="dsh-fleet-pill dsh-fleet-hover-chip" title={pane.writableReason || '只读模式'}>
            <IconLock size={10} />
            <span>只读</span>
          </span>
        )}
        {(worktree || branch) && (
          <span
            className="dsh-fleet-pill dsh-fleet-hover-chip"
            style={{ fontFamily: 'var(--fleet-mono)', maxWidth: 185, overflow: 'hidden', textOverflow: 'ellipsis' }}
            title={[worktree && `worktree: ${worktree}`, branch && `branch: ${branch}`].filter(Boolean).join(' · ')}
          >
            {worktree ? <IconWorktree size={11} /> : <IconGitBranch size={11} />}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{branch || worktree}</span>
          </span>
        )}
        {dirtyCount > 0 && (
          <span
            className="dsh-fleet-pill dsh-fleet-pill--stale dsh-fleet-num"
            title={`${dirtyCount} 个未提交变更文件`}
          >
            +{dirtyCount} 改动
          </span>
        )}
        {coords && (
          <span
            className="dsh-fleet-pill dsh-fleet-hover-chip"
            style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 10.5 }}
            title={coords}
          >
            {coords}
          </span>
        )}
      </div>

      {/* Metrics Mini-Row (Turns / CacheHit% / Context%) */}
      {metricsRow && (
        <div
          className="dsh-fleet-hover-card-metrics dsh-fleet-num"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: 6,
            padding: '7px 8px',
            borderRadius: 8,
            background: 'var(--dsw-alias-bg-layer-1, var(--fleet-bg-elev, rgba(0, 0, 0, 0.03)))',
            border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <span style={{ fontSize: 10, color: 'var(--fleet-text-3)' }}>轮次</span>
            <strong style={{ fontSize: 12, fontWeight: 600 }}>
              {metricsRow.turns !== null ? metricsRow.turns : '—'}
            </strong>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <span style={{ fontSize: 10, color: 'var(--fleet-text-3)' }}>缓存命中</span>
            <strong
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: metricsRow.cacheHitPercent !== null && metricsRow.cacheHitPercent >= 70
                  ? 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))'
                  : 'var(--fleet-text)',
              }}
            >
              {metricsRow.cacheHitPercent !== null ? `${metricsRow.cacheHitPercent}%` : '—'}
            </strong>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 10, color: 'var(--fleet-text-3)' }}>上下文</span>
            <strong
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: metricsRow.contextPercent !== null && metricsRow.contextPercent >= 80
                  ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))'
                  : metricsRow.contextPercent !== null && metricsRow.contextPercent >= 65
                    ? 'var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked))'
                    : 'var(--fleet-text)',
              }}
            >
              {metricsRow.contextPercent !== null ? `${metricsRow.contextPercent}%` : '—'}
            </strong>
            {metricsRow.contextPercent !== null && (
              <div
                style={{
                  height: 3,
                  borderRadius: 999,
                  background: 'var(--fleet-border)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    height: '100%',
                    width: `${Math.max(2, Math.min(100, metricsRow.contextPercent))}%`,
                    background: metricsRow.contextPercent >= 80
                      ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))'
                      : metricsRow.contextPercent >= 65
                        ? 'var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked))'
                        : 'var(--dsw-alias-state-business-primary, var(--fleet-accent))',
                  }}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Recent Actions Trail (up to 3) */}
      {recentActions.length > 0 && (
        <div
          className="dsh-fleet-hover-card-actions-list"
          style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
        >
          <div style={{ fontSize: 10.5, fontWeight: 560, color: 'var(--fleet-text-3)' }}>
            最近动作
          </div>
          {recentActions.map((act, idx) => (
            <div
              key={`${act.kind || 'act'}-${idx}`}
              className="dsh-fleet-hover-card-action-item"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 11.5,
                color: 'var(--fleet-text-2)',
                minWidth: 0,
              }}
            >
              <span style={{ color: 'var(--fleet-text-3)', display: 'inline-flex', flexShrink: 0 }}>
                <ActionKindIcon kind={act.kind} />
              </span>
              <span
                title={act.label}
                style={{
                  flex: '1 1 auto',
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {act.label || act.kind}
              </span>
              {finite(act.at) && (
                <span className="dsh-fleet-num" style={{ fontSize: 10.5, color: 'var(--fleet-text-3)', flexShrink: 0 }}>
                  {formatElapsed(Math.max(0, now - act.at))}前
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Compact Runtime & Swarm Summary */}
      {(runtimeBadge || swarmSummary) && (
        <div
          className="dsh-fleet-hover-card-runtime-wrap"
          style={{ display: 'flex', flexDirection: 'column', gap: 5 }}
        >
          {runtimeBadge && (
            <div
              className="dsh-fleet-hover-card-runtime"
              title={runtimeBadge.raw}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 8px',
                borderRadius: 7,
                border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
                background: 'var(--dsw-alias-bg-layer-1, var(--fleet-bg-elev, rgba(0, 0, 0, 0.03)))',
                fontSize: 11,
                color: 'var(--fleet-text-2)',
                minWidth: 0,
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: runtimeBadge.modeColor,
                  flexShrink: 0,
                }}
              />
              <IconSliders size={11} style={{ color: 'var(--fleet-text-3)', flexShrink: 0 }} />
              <span
                style={{
                  fontFamily: 'var(--fleet-mono)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {runtimeBadge.label}
              </span>
            </div>
          )}

          {swarmSummary && (
            <div
              className="dsh-fleet-hover-card-swarm dsh-fleet-num"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '4px 8px',
                borderRadius: 7,
                border: '0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 28%, var(--fleet-border))',
                background: 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 6%, transparent)',
                fontSize: 11,
                color: 'var(--fleet-text-2)',
                minWidth: 0,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                <span
                  className={
                    swarmSummary.state === 'done'
                      ? 'dsh-fleet-dot dsh-fleet-dot--done'
                      : 'dsh-fleet-dot dsh-fleet-dot--working'
                  }
                />
                <strong
                  style={{
                    fontWeight: 580,
                    color: 'var(--fleet-text)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Swarm · {swarmSummary.title}
                </strong>
              </span>
              <span style={{ color: 'var(--fleet-text-3)', flexShrink: 0 }}>
                {swarmSummary.totalWorkers > 0
                  ? `${swarmSummary.activeWorkers > 0 ? `${swarmSummary.activeWorkers} 运行 / ` : ''}${swarmSummary.totalWorkers} 成员`
                  : swarmSummary.state}
                {swarmSummary.posts !== null ? ` · ${swarmSummary.posts} 帖` : ''}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Subtle Quick Action Footer */}
      {hasActions && (
        <div
          className="dsh-fleet-hover-card-footer"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            paddingTop: 7,
            borderTop: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
          }}
        >
          {onSelect && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
              onClick={handleAction(onSelect)}
            >
              聚焦
            </button>
          )}
          {onPinRight && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={handleAction(onPinRight)}
            >
              钉到右栏
            </button>
          )}
          {onOpenTerminal && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={handleAction(onOpenTerminal)}
              style={{ marginLeft: 'auto' }}
            >
              <IconTerminal size={11} />
              <span>终端</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function WithTaskHover({
  pane,
  now = Date.now(),
  metrics = null,
  onSelect,
  onPinRight,
  onOpenTerminal,
  placement = 'right',
  disabled = false,
  className = '',
  style,
  children,
}) {
  const anchorRef = useRef(null)
  const cardRef = useRef(null)
  const enterTimerRef = useRef(null)
  const leaveTimerRef = useRef(null)
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState(null)

  const clearTimers = useCallback(() => {
    if (enterTimerRef.current) {
      clearTimeout(enterTimerRef.current)
      enterTimerRef.current = null
    }
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current)
      leaveTimerRef.current = null
    }
  }, [])

  useEffect(() => () => clearTimers(), [clearTimers])

  useEffect(() => {
    if (disabled && open) {
      clearTimers()
      setOpen(false)
    }
  }, [disabled, open, clearTimers])

  const measureAndPlace = useCallback(() => {
    const anchor = anchorRef.current
    if (!anchor || typeof window === 'undefined') return
    let rect = anchor.getBoundingClientRect()
    if ((rect.width === 0 && rect.height === 0) && anchor.firstElementChild) {
      rect = anchor.firstElementChild.getBoundingClientRect()
    }
    if (!rect || (rect.width === 0 && rect.height === 0)) return
    const cardRect = cardRef.current?.getBoundingClientRect() || { width: 340, height: 250 }
    setCoords(computeHoverPosition(rect, cardRect, placement))
  }, [placement])

  useLayoutEffect(() => {
    if (!open) return undefined
    measureAndPlace()
  }, [open, measureAndPlace, pane?.id])

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined
    const handleDismiss = () => {
      clearTimers()
      setOpen(false)
    }
    const handleKey = (e) => {
      if (e.key === 'Escape') handleDismiss()
    }
    window.addEventListener('keydown', handleKey)
    window.addEventListener('resize', measureAndPlace)
    window.addEventListener('scroll', handleDismiss, true)
    return () => {
      window.removeEventListener('keydown', handleKey)
      window.removeEventListener('resize', measureAndPlace)
      window.removeEventListener('scroll', handleDismiss, true)
    }
  }, [open, clearTimers, measureAndPlace])

  const handleAnchorEnter = useCallback(() => {
    if (disabled || !pane) return
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current)
      leaveTimerRef.current = null
    }
    if (open) return
    if (enterTimerRef.current) clearTimeout(enterTimerRef.current)
    enterTimerRef.current = setTimeout(() => {
      enterTimerRef.current = null
      setOpen(true)
    }, ENTER_DELAY_MS)
  }, [disabled, pane, open])

  const handleAnchorLeave = useCallback(() => {
    if (enterTimerRef.current) {
      clearTimeout(enterTimerRef.current)
      enterTimerRef.current = null
    }
    if (!open) return
    if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current)
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null
      setOpen(false)
    }, LEAVE_GRACE_MS)
  }, [open])

  const handleCardEnter = useCallback(() => {
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current)
      leaveTimerRef.current = null
    }
  }, [])

  const handleCardLeave = useCallback(() => {
    if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current)
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null
      setOpen(false)
    }, LEAVE_GRACE_MS)
  }, [])

  const dismissNow = useCallback(() => {
    clearTimers()
    setOpen(false)
  }, [clearTimers])

  const canPortal = typeof document !== 'undefined' && Boolean(document.body)

  return (
    <>
      <div
        ref={anchorRef}
        className={`dsh-fleet-hover-anchor${className ? ` ${className}` : ''}`}
        onMouseEnter={handleAnchorEnter}
        onMouseLeave={handleAnchorLeave}
        style={{ minWidth: 0, ...style }}
      >
        {children}
      </div>
      {open && !disabled && pane && canPortal && createPortal(
        <TaskHoverCard
          pane={pane}
          now={now}
          metrics={metrics}
          cardRef={cardRef}
          onMouseEnter={handleCardEnter}
          onMouseLeave={handleCardLeave}
          onSelect={onSelect}
          onPinRight={onPinRight}
          onOpenTerminal={onOpenTerminal}
          onDismiss={dismissNow}
          style={{
            position: 'fixed',
            left: coords ? coords.left : -9999,
            top: coords ? coords.top : -9999,
            opacity: coords ? 1 : 0,
            transition: 'opacity 110ms ease-out',
          }}
        />,
        getPortalRoot(),
      )}
    </>
  )
}
