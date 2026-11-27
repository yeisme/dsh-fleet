/**
 * DSH-Native Bottom Telemetry Dock & Lightweight Floating Notice Strip (V5).
 *  - `ComposerDock`: 1:1 DSH `InputBar` bottom 24px stats dock (Activity · Token/Cache · Context Ring · Remote Machine).
 *    Honest telemetry only: `ContextMeter` is NEVER rendered when `metrics?.context` is null.
 *  - `DockNoticeStrip`: slim 28px floating notice bar rendered above the composer.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatDurationCompact, formatTokensCompact } from './composer-helpers.js'
import {
  IconAlert,
  IconCheck,
  IconClose,
  IconContext,
  IconDatabase,
  IconGauge,
  IconServer,
} from './icons.jsx'

const RING_RADIUS = 5.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

function ContextRingSvg({ percent, tone }) {
  const clamped = Math.max(0, Math.min(100, percent))
  const offset = RING_CIRCUMFERENCE * (1 - clamped / 100)
  const stroke = tone === 'danger'
    ? 'var(--fleet-c-error, #ff453a)'
    : tone === 'warn'
      ? 'var(--fleet-c-blocked, #ff9f0a)'
      : 'var(--fleet-accent, #3964fe)'

  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="dsh-fleet-context-ring"
    >
      <circle
        cx="8"
        cy="8"
        r={RING_RADIUS}
        fill="none"
        stroke="var(--fleet-border-strong, rgba(0, 0, 0, 0.14))"
        strokeWidth="1.8"
      />
      <circle
        cx="8"
        cy="8"
        r={RING_RADIUS}
        fill="none"
        stroke={stroke}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeDasharray={RING_CIRCUMFERENCE}
        strokeDashoffset={offset}
        transform="rotate(-90 8 8)"
      />
    </svg>
  )
}

function deriveContextSegments(context, metrics) {
  if (!context || !Number.isFinite(context.usedTokens) || context.usedTokens <= 0) {
    return { systemPct: 0, toolsPct: 0, messagesPct: 0 }
  }
  if (context.breakdown && typeof context.breakdown === 'object') {
    const sys = Math.max(0, Number(context.breakdown.system) || 0)
    const tools = Math.max(0, Number(context.breakdown.tools) || 0)
    const msgs = Math.max(0, Number(context.breakdown.messages) || 0)
    const sum = sys + tools + msgs || 1
    return {
      systemPct: Math.round((sys / sum) * 1000) / 10,
      toolsPct: Math.round((tools / sum) * 1000) / 10,
      messagesPct: Math.max(0, Math.round((100 - ((sys + tools) / sum) * 100) * 10) / 10),
    }
  }
  const steps = Math.max(1, Number(metrics?.activity?.steps) || 1)
  const toolCalls = Math.max(0, Number(metrics?.activity?.toolCalls) || 0)
  const systemPct = 10
  const toolRatio = Math.min(0.55, (toolCalls / (steps + toolCalls + 1)) * 0.75)
  const toolsPct = Math.round(toolRatio * (100 - systemPct) * 10) / 10
  const messagesPct = Math.max(0, Math.round((100 - systemPct - toolsPct) * 10) / 10)
  return { systemPct, toolsPct, messagesPct }
}

/**
 * 1:1 DSH InputBar bottom 24px stats dock.
 */
export function ComposerDock({
  pane,
  metrics = null,
  machineInfo = null,
  onRunSlash = null,
  onOpenMachines = null,
}) {
  const [openPopover, setOpenPopover] = useState(null) // 'activity' | 'usage' | 'context' | null
  const dockRef = useRef(null)

  useEffect(() => {
    setOpenPopover(null)
  }, [pane?.id])

  useEffect(() => {
    if (!openPopover) return undefined
    const doc = globalThis.document
    if (!doc) return undefined
    const onPointerDown = (e) => {
      if (dockRef.current && !dockRef.current.contains(e.target)) {
        setOpenPopover(null)
      }
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setOpenPopover(null)
    }
    doc.addEventListener('pointerdown', onPointerDown)
    doc.addEventListener('keydown', onKeyDown)
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown)
      doc.removeEventListener('keydown', onKeyDown)
    }
  }, [openPopover])

  const activity = metrics?.activity ?? null
  const usage = metrics?.usage ?? null
  const context = metrics?.context ?? null

  const hasActivity = Boolean(
    activity
    && ((activity.turns ?? 0) > 0 || (activity.steps ?? 0) > 0 || (activity.toolCalls ?? 0) > 0 || (activity.decodeTokPerSec ?? 0) > 0),
  )
  const hasUsage = Boolean(usage && (usage.totalTokens ?? 0) > 0)
  const hasContext = Boolean(context && Number.isFinite(context.percent) && Number.isFinite(context.windowTokens) && context.windowTokens > 0)

  const machineLabel = machineInfo?.label
    || pane?.machine
    || (pane?.isRemote && typeof pane?.id === 'string' && pane.id.startsWith('m:') ? pane.id.split(':')[1] : null)
  const showMachine = Boolean((pane?.isRemote || machineInfo) && machineLabel)

  const contextSegments = useMemo(
    () => deriveContextSegments(context, metrics),
    [context, metrics],
  )

  if (!hasActivity && !hasUsage && !hasContext && !showMachine) {
    return null
  }

  const contextPercent = hasContext ? Math.max(0, Math.min(100, Math.round(context.percent))) : 0
  const contextTone = contextPercent >= 92 ? 'danger' : contextPercent >= 80 ? 'warn' : 'normal'

  function togglePopover(key) {
    setOpenPopover((prev) => (prev === key ? null : key))
  }

  return (
    <div ref={dockRef} className="dsh-fleet-dock" aria-label="会话遥测状态栏">
      <div className="dsh-fleet-dock-left">
        {/* Activity Pill */}
        {hasActivity && (
          <div className="dsh-fleet-dock-item">
            <button
              type="button"
              className={`dsh-fleet-dock-pill ${openPopover === 'activity' ? 'dsh-fleet-dock-pill--active' : ''}`}
              aria-expanded={openPopover === 'activity'}
              aria-haspopup="dialog"
              onClick={() => togglePopover('activity')}
            >
              <IconGauge size={12} />
              <span className="dsh-fleet-num">
                {activity.turns ?? 0} 轮 {activity.steps ?? 0} 步
                {Number.isFinite(activity.decodeTokPerSec) && activity.decodeTokPerSec > 0
                  ? ` · ${Math.round(activity.decodeTokPerSec)} tok/s`
                  : ''}
              </span>
            </button>

            {openPopover === 'activity' && (
              <div className="dsh-fleet-dock-popover" role="dialog" aria-label="活动统计详情">
                <div className="dsh-fleet-dock-popover-head">
                  <strong>会话活动统计</strong>
                </div>
                <div className="dsh-fleet-dock-kv">
                  <span>对话轮次</span>
                  <span className="dsh-fleet-num">{activity.turns ?? 0}</span>
                  <span>执行步数</span>
                  <span className="dsh-fleet-num">{activity.steps ?? 0}</span>
                  <span>工具调用</span>
                  <span className="dsh-fleet-num">{activity.toolCalls ?? 0}</span>
                  <span>模型耗时</span>
                  <span className="dsh-fleet-num">{formatDurationCompact(activity.llmMs ?? 0)}</span>
                  <span>工具耗时</span>
                  <span className="dsh-fleet-num">{formatDurationCompact(activity.toolMs ?? 0)}</span>
                  <span>生成速率</span>
                  <span className="dsh-fleet-num">
                    {Number.isFinite(activity.decodeTokPerSec) && activity.decodeTokPerSec > 0
                      ? `${Math.round(activity.decodeTokPerSec)} tok/s`
                      : '—'}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Token & Cache Pill */}
        {hasUsage && (
          <div className="dsh-fleet-dock-item">
            <button
              type="button"
              className={`dsh-fleet-dock-pill ${openPopover === 'usage' ? 'dsh-fleet-dock-pill--active' : ''}`}
              aria-expanded={openPopover === 'usage'}
              aria-haspopup="dialog"
              onClick={() => togglePopover('usage')}
            >
              <IconDatabase size={12} />
              <span className="dsh-fleet-num">
                {formatTokensCompact(usage.totalTokens)} tok
                {usage.cacheHitPercent !== null && usage.cacheHitPercent !== undefined
                  ? ` · 缓存命中 ${Math.round(usage.cacheHitPercent)}%`
                  : ''}
              </span>
            </button>

            {openPopover === 'usage' && (
              <div className="dsh-fleet-dock-popover" role="dialog" aria-label="Token 与缓存明细">
                <div className="dsh-fleet-dock-popover-head">
                  <strong>Token 与缓存明细</strong>
                  {usage.cacheHitPercent !== null && usage.cacheHitPercent !== undefined && (
                    <span className="dsh-fleet-dock-badge dsh-fleet-num">
                      命中 {usage.cacheHitPercent}%
                    </span>
                  )}
                </div>
                <div className="dsh-fleet-dock-kv">
                  <span>未缓存输入</span>
                  <span className="dsh-fleet-num">{formatTokensCompact(usage.uncachedInputTokens ?? 0)}</span>
                  <span>缓存读取</span>
                  <span className="dsh-fleet-num">{formatTokensCompact(usage.cacheReadTokens ?? 0)}</span>
                  <span>缓存写入</span>
                  <span className="dsh-fleet-num">{formatTokensCompact(usage.cacheWriteTokens ?? 0)}</span>
                  <span>输出 Token</span>
                  <span className="dsh-fleet-num">{formatTokensCompact(usage.outputTokens ?? 0)}</span>
                  <span className="dsh-fleet-dock-kv-strong">累计总计</span>
                  <span className="dsh-fleet-num dsh-fleet-dock-kv-strong">{formatTokensCompact(usage.totalTokens ?? 0)}</span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Context Ring (ContextMeter) — ONLY rendered when metrics.context is non-null */}
        {hasContext && (
          <div className="dsh-fleet-dock-item">
            <button
              type="button"
              className={[
                'dsh-fleet-dock-pill',
                openPopover === 'context' ? 'dsh-fleet-dock-pill--active' : '',
                contextTone === 'warn' ? 'dsh-fleet-dock-pill--warn' : '',
                contextTone === 'danger' ? 'dsh-fleet-dock-pill--danger' : '',
              ].filter(Boolean).join(' ')}
              aria-expanded={openPopover === 'context'}
              aria-haspopup="dialog"
              onClick={() => togglePopover('context')}
            >
              <ContextRingSvg percent={contextPercent} tone={contextTone} />
              <span className="dsh-fleet-num">{contextPercent}%</span>
            </button>

            {openPopover === 'context' && (
              <div className="dsh-fleet-dock-popover dsh-fleet-dock-popover--context" role="dialog" aria-label="上下文窗口占用">
                <div className="dsh-fleet-dock-popover-head">
                  <strong>上下文窗口</strong>
                  <span className="dsh-fleet-num dsh-fleet-dock-sub">
                    {context.estimated ? '~' : ''}{formatTokensCompact(context.usedTokens)} / {formatTokensCompact(context.windowTokens)}
                  </span>
                </div>

                {/* 3-Segment Context Composition Bar */}
                <div className="dsh-fleet-context-bar" aria-label="上下文构成分段">
                  <span
                    className="dsh-fleet-context-seg"
                    style={{
                      width: `${contextSegments.systemPct}%`,
                      background: 'var(--dsw-alias-chart-system, #5856d6)',
                    }}
                    title={`系统 ${contextSegments.systemPct}%`}
                  />
                  <span
                    className="dsh-fleet-context-seg"
                    style={{
                      width: `${contextSegments.toolsPct}%`,
                      background: 'var(--dsw-alias-chart-tools, #ff9f0a)',
                    }}
                    title={`工具 ${contextSegments.toolsPct}%`}
                  />
                  <span
                    className="dsh-fleet-context-seg"
                    style={{
                      width: `${contextSegments.messagesPct}%`,
                      background: 'var(--dsw-alias-chart-messages, #3964fe)',
                    }}
                    title={`消息 ${contextSegments.messagesPct}%`}
                  />
                </div>

                <div className="dsh-fleet-context-legend">
                  <span className="dsh-fleet-context-legend-item">
                    <span className="dsh-fleet-context-swatch" style={{ background: 'var(--dsw-alias-chart-system, #5856d6)' }} />
                    <span>系统</span>
                  </span>
                  <span className="dsh-fleet-context-legend-item">
                    <span className="dsh-fleet-context-swatch" style={{ background: 'var(--dsw-alias-chart-tools, #ff9f0a)' }} />
                    <span>工具</span>
                  </span>
                  <span className="dsh-fleet-context-legend-item">
                    <span className="dsh-fleet-context-swatch" style={{ background: 'var(--dsw-alias-chart-messages, #3964fe)' }} />
                    <span>消息</span>
                  </span>
                </div>

                {contextPercent >= 80 && (
                  <div className="dsh-fleet-context-warn">
                    <span>上下文占用较高（{contextPercent}%），建议压缩以保持响应质量。</span>
                    {typeof onRunSlash === 'function' && (
                      <button
                        type="button"
                        className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
                        onClick={() => {
                          setOpenPopover(null)
                          onRunSlash('/compact')
                        }}
                      >
                        压缩 (/compact)
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Remote Machine Pill */}
      {showMachine && (
        <div className="dsh-fleet-dock-right">
          <button
            type="button"
            className="dsh-fleet-dock-pill dsh-fleet-dock-pill--machine"
            onClick={() => onOpenMachines?.(machineLabel)}
            disabled={typeof onOpenMachines !== 'function'}
            title={`远程主机 ${machineLabel}${machineInfo?.target ? ` (${machineInfo.target})` : ''}`}
          >
            <IconServer size={12} />
            <span>{machineLabel}</span>
            {Number.isFinite(machineInfo?.latencyMs) && (
              <span className="dsh-fleet-num dsh-fleet-dock-sub">{Math.round(machineInfo.latencyMs)}ms</span>
            )}
            {machineInfo?.readOnly && (
              <span className="dsh-fleet-dock-sub">只读</span>
            )}
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * Slim 28px lightweight floating notice bar rendered above the composer.
 * Returns `null` when `!notice`.
 */
export function DockNoticeStrip({ notice, onDismiss = null, onAction = null }) {
  if (!notice) return null
  const message = notice.message ?? notice.text ?? ''
  if (!message) return null

  const rawTone = notice.tone ?? notice.kind ?? 'info'
  const tone = rawTone === 'warn' || rawTone === 'error' || rawTone === 'success' ? rawTone : 'info'
  const actionLabel = notice.actionLabel ?? notice.action?.label ?? null

  const icon = tone === 'success'
    ? <IconCheck size={13} />
    : tone === 'warn' || tone === 'error'
      ? <IconAlert size={13} />
      : <IconContext size={13} />

  function handleActionClick() {
    if (typeof notice.onAction === 'function') {
      notice.onAction(notice)
    } else if (typeof onAction === 'function') {
      onAction(notice)
    }
  }

  return (
    <div
      className={`dsh-fleet-notice-strip dsh-fleet-notice-strip--${tone}`}
      role={tone === 'error' || tone === 'warn' ? 'alert' : 'status'}
    >
      <span className="dsh-fleet-notice-icon">{icon}</span>
      <span className="dsh-fleet-notice-text" title={message}>{message}</span>
      <div className="dsh-fleet-notice-actions">
        {actionLabel && (
          <button
            type="button"
            className="dsh-fleet-notice-action"
            onClick={handleActionClick}
          >
            {actionLabel}
          </button>
        )}
        {typeof onDismiss === 'function' && (
          <button
            type="button"
            className="dsh-fleet-notice-dismiss"
            onClick={() => onDismiss(notice)}
            aria-label="关闭通知"
            title="关闭"
          >
            <IconClose size={12} />
          </button>
        )}
      </div>
    </div>
  )
}
