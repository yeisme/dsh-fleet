/**
 * macOS Sequoia Frosted Fixed Bottom Runtime Status + Telemetry Dock & Floating Notice Strip (V8).
 *  - `ComposerDock`: pinned bottom bar across Stage (`.dsh-fleet-dock--fixed`):
 *    - Left cluster: Activity pill, Token & Cache pill, 14px SVG ContextMeter ring
 *      (shows exact transcript `metrics?.context` OR honest live terminal footer `runtimeInfo?.contextPercent`
 *      marked「来自终端状态栏」in popover), compact Git Branch chip, clickable Amber Warnings badge
 *      (`1 warning`), and Remote Machine pill.
 *    - Right cluster: Pinned Runtime Status Bar (`.dsh-fleet-runtime-bar`) merging live
 *      screen footer (`runtimeInfo`) + transcript metadata (`metrics?.runtime`) with an
 *      anchored Portal popover showing full model ID, mode, profile, effort, git branch,
 *      workspace slug, context%, warnings, working directory, and active Swarm status.
 *  - `DockNoticeStrip`: slim 28px floating notice bar rendered above the composer.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getPortalRoot } from '../ui/primitives/portal-root.jsx'
import { formatDurationCompact, formatTokensCompact } from './composer-helpers.js'
import {
  AgentGlyph,
  IconCheck,
  IconClose,
  IconDatabase,
  IconFolder,
  IconGauge,
  IconGitBranch,
  IconInfoCircle,
  IconMessage,
  IconServer,
  IconTerminal,
  IconWarningTriangle,
  IconWorktree,
} from './icons.jsx'
import { mergeRuntimeInfo, normalizeSwarmData } from './screen-digest.js'

const RING_RADIUS = 5.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

function ContextRingSvg({ percent, tone }) {
  const clamped = Math.max(0, Math.min(100, percent))
  const offset = RING_CIRCUMFERENCE * (1 - clamped / 100)
  const stroke = tone === 'danger'
    ? 'var(--fleet-c-error, #ff453a)'
    : tone === 'warn'
      ? 'var(--fleet-c-blocked, #ff9f0a)'
      : 'var(--fleet-accent, #0a84ff)'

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

function effortToneFor(effort) {
  const e = String(effort || '').trim().toLowerCase()
  if (e === 'xhigh' || e === 'max') return 'high'
  if (e === 'high' || e === 'extended' || e === 'thinking') return 'mid'
  return 'low'
}

/**
 * Fixed bottom telemetry + runtime status dock for Stage.
 */
export function ComposerDock({
  pane,
  metrics = null,
  runtimeInfo = null,
  swarmInfo = null,
  machineInfo = null,
  onRunSlash = null,
  onOpenMachines = null,
  onInspectWarning = null,
  compact = false,
}) {
  const [openPopover, setOpenPopover] = useState(null) // 'activity' | 'usage' | 'context' | 'warnings' | 'runtime' | null
  const [runtimeCoords, setRuntimeCoords] = useState({ right: 16, bottom: 44 })
  const dockRef = useRef(null)
  const runtimeBtnRef = useRef(null)
  const runtimePortalRef = useRef(null)

  useEffect(() => {
    setOpenPopover(null)
  }, [pane?.id])

  const updateRuntimePosition = useCallback(() => {
    const el = runtimeBtnRef.current
    const win = globalThis.window
    if (!el || !win) return
    const rect = el.getBoundingClientRect()
    const popoverWidth = 304
    const rawRight = Math.max(12, win.innerWidth - rect.right)
    const maxRight = Math.max(12, win.innerWidth - popoverWidth - 12)
    const right = Math.min(rawRight, maxRight)
    const bottom = Math.max(12, win.innerHeight - rect.top + 8)
    setRuntimeCoords({ right, bottom })
  }, [])

  useEffect(() => {
    if (!openPopover) return undefined
    if (openPopover === 'runtime') updateRuntimePosition()
    const doc = globalThis.document
    const win = globalThis.window
    if (!doc) return undefined
    const onPointerDown = (e) => {
      if (dockRef.current?.contains(e.target)) return
      if (runtimePortalRef.current?.contains(e.target)) return
      setOpenPopover(null)
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setOpenPopover(null)
    }
    doc.addEventListener('pointerdown', onPointerDown)
    doc.addEventListener('keydown', onKeyDown)
    if (openPopover === 'runtime' && win) {
      win.addEventListener('resize', updateRuntimePosition)
    }
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown)
      doc.removeEventListener('keydown', onKeyDown)
      if (win) win.removeEventListener('resize', updateRuntimePosition)
    }
  }, [openPopover, updateRuntimePosition])

  const activity = metrics?.activity ?? null
  const usage = metrics?.usage ?? null
  const context = metrics?.context ?? null

  const mergedRuntime = useMemo(
    () => mergeRuntimeInfo(runtimeInfo, metrics?.runtime ?? pane?.runtime ?? null),
    [runtimeInfo, metrics?.runtime, pane?.runtime],
  )

  const mergedSwarm = useMemo(() => {
    const liveNorm = normalizeSwarmData(swarmInfo)
    if (metrics?.swarm) {
      const base = normalizeSwarmData(metrics.swarm)
      if (base) {
        if (liveNorm?.posts !== null && liveNorm?.posts !== undefined) {
          base.posts = base.posts === null ? liveNorm.posts : Math.max(base.posts, liveNorm.posts)
        }
        if (swarmInfo?.state && liveNorm) {
          base.state = liveNorm.state
          base.stateLabel = liveNorm.stateLabel
        }
        return base
      }
    }
    return liveNorm
  }, [metrics?.swarm, swarmInfo])

  const hasActivity = Boolean(
    activity
    && ((activity.turns ?? 0) > 0 || (activity.steps ?? 0) > 0 || (activity.toolCalls ?? 0) > 0 || (activity.decodeTokPerSec ?? 0) > 0),
  )
  const hasUsage = Boolean(usage && (usage.totalTokens ?? 0) > 0)
  const hasMetricsContext = Boolean(context && Number.isFinite(context.percent) && Number.isFinite(context.windowTokens) && context.windowTokens > 0)
  const hasFooterContext = !hasMetricsContext && Number.isFinite(mergedRuntime?.contextPercent)
  const hasContext = hasMetricsContext || hasFooterContext

  const activeBranch = mergedRuntime?.branch || pane?.branch || null
  const warningInfo = mergedRuntime?.warnings && mergedRuntime.warnings.count > 0 ? mergedRuntime.warnings : null

  const machineLabel = machineInfo?.label
    || pane?.machine
    || (pane?.isRemote && typeof pane?.id === 'string' && pane.id.startsWith('m:') ? pane.id.split(':')[1] : null)
  const showMachine = Boolean((pane?.isRemote || machineInfo) && machineLabel)

  const hasRuntime = Boolean(mergedRuntime && (mergedRuntime.mode || mergedRuntime.profile || mergedRuntime.model || mergedRuntime.effort))
  const hasSwarm = Boolean(mergedSwarm)

  const contextSegments = useMemo(
    () => deriveContextSegments(context, metrics),
    [context, metrics],
  )

  const dockVisible = Boolean(pane || hasActivity || hasUsage || hasContext || showMachine || hasRuntime || hasSwarm || activeBranch || warningInfo)

  const contextPercent = hasMetricsContext
    ? Math.max(0, Math.min(100, Math.round(context.percent)))
    : hasFooterContext
      ? Math.max(0, Math.min(100, Math.round(mergedRuntime.contextPercent)))
      : 0
  const contextTone = contextPercent >= 92 ? 'danger' : contextPercent >= 80 ? 'warn' : 'normal'
  const portalTarget = typeof globalThis.document !== 'undefined' ? getPortalRoot() : null

  function togglePopover(key) {
    setOpenPopover((prev) => (prev === key ? null : key))
  }

  function handleWarningBadgeClick() {
    if (typeof onInspectWarning === 'function') {
      onInspectWarning(warningInfo)
      return
    }
    togglePopover('warnings')
  }

  return (
    <div
      ref={dockRef}
      className={[
        'dsh-fleet-dock',
        'dsh-fleet-dock--fixed',
        'dsh-fleet-dock--frosted',
        compact ? 'dsh-fleet-dock--compact' : '',
      ].filter(Boolean).join(' ')}
      aria-label="会话遥测与运行时状态栏"
      data-dock-empty={!dockVisible ? '' : undefined}
    >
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
                {!compact && Number.isFinite(activity.decodeTokPerSec) && activity.decodeTokPerSec > 0 && (
                  <span className="dsh-fleet-dock-verbose"> · {Math.round(activity.decodeTokPerSec)} tok/s</span>
                )}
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
        {pane?.agent?.kind && (
          <span className="dsh-fleet-dock-pill" title="当前 Agent 类型">
            <AgentGlyph kind={pane.agent.kind} isBot={pane?.isBot} isRemote={pane?.isRemote} size={12} />
            <span>{pane.agent.kind}</span>
          </span>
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
                {!compact && usage.cacheHitPercent !== null && usage.cacheHitPercent !== undefined && (
                  <span className="dsh-fleet-dock-verbose"> · 缓存命中 {Math.round(usage.cacheHitPercent)}%</span>
                )}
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

        {/* Context Ring (ContextMeter) — exact transcript metrics OR honest live terminal footer percentage */}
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
              title={hasFooterContext ? `上下文占用 ${contextPercent}%（来自终端状态栏）` : `上下文占用 ${contextPercent}%`}
            >
              <ContextRingSvg percent={contextPercent} tone={contextTone} />
              <span className="dsh-fleet-num">{contextPercent}%</span>
            </button>

            {openPopover === 'context' && (
              <div className="dsh-fleet-dock-popover dsh-fleet-dock-popover--context" role="dialog" aria-label="上下文窗口占用">
                <div className="dsh-fleet-dock-popover-head">
                  <strong>上下文窗口</strong>
                  {hasMetricsContext ? (
                    <span className="dsh-fleet-num dsh-fleet-dock-sub">
                      {context.estimated ? '~' : ''}{formatTokensCompact(context.usedTokens)} / {formatTokensCompact(context.windowTokens)}
                    </span>
                  ) : (
                    <span className="dsh-fleet-dock-badge dsh-fleet-dock-badge--source">
                      来自终端状态栏
                    </span>
                  )}
                </div>

                {hasMetricsContext ? (
                  <>
                    <div className="dsh-fleet-context-bar" aria-label="上下文构成分段">
                      <span
                        className="dsh-fleet-context-seg"
                        style={{
                          width: `${contextSegments.systemPct}%`,
                          background: 'var(--fleet-chart-sys, #475569)',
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
                        <span className="dsh-fleet-context-swatch" style={{ background: 'var(--fleet-chart-sys, #475569)' }} />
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
                  </>
                ) : (
                  <div className="dsh-fleet-context-footer-summary">
                    <div className="dsh-fleet-context-bar" aria-label="终端状态栏上下文占用">
                      <span
                        className="dsh-fleet-context-seg"
                        style={{
                          width: `${contextPercent}%`,
                          background: contextTone === 'danger'
                            ? 'var(--fleet-c-error, #ff453a)'
                            : contextTone === 'warn'
                              ? 'var(--fleet-c-blocked, #ff9f0a)'
                              : 'var(--fleet-accent, #0a84ff)',
                        }}
                      />
                    </div>
                    <div className="dsh-fleet-dock-source-note">
                      <span>已占用 <strong className="dsh-fleet-num">{contextPercent}%</strong> · 实时解析自 Agent 终端状态栏</span>
                    </div>
                  </div>
                )}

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

        {/* Compact Git Branch Chip */}
        {activeBranch && !compact && (
          <div className="dsh-fleet-dock-item dsh-fleet-dock-item--branch">
            <span
              className="dsh-fleet-dock-pill dsh-fleet-dock-pill--branch"
              title={`Git 分支: ${activeBranch}${mergedRuntime?.workspaceSlug ? ` · ${mergedRuntime.workspaceSlug}` : ''}`}
            >
              <IconGitBranch size={11} />
              <span className="dsh-fleet-dock-branch-name">{activeBranch}</span>
            </span>
          </div>
        )}

        {/* Clickable Amber Warnings Badge */}
        {warningInfo && (
          <div className="dsh-fleet-dock-item">
            <button
              type="button"
              className={[
                'dsh-fleet-dock-pill',
                'dsh-fleet-dock-pill--warning',
                openPopover === 'warnings' ? 'dsh-fleet-dock-pill--active' : '',
              ].filter(Boolean).join(' ')}
              aria-expanded={openPopover === 'warnings'}
              aria-haspopup={typeof onInspectWarning === 'function' ? undefined : 'dialog'}
              onClick={handleWarningBadgeClick}
              title={warningInfo.hint
                ? `${warningInfo.count} 条终端警告 (${warningInfo.hint}) — 点击查看`
                : `${warningInfo.count} 条终端警告 — 点击查看`}
            >
              <IconWarningTriangle size={12} />
              <span className="dsh-fleet-num">
                {warningInfo.count} {warningInfo.count === 1 ? 'warning' : 'warnings'}
              </span>
            </button>

            {openPopover === 'warnings' && (
              <div className="dsh-fleet-dock-popover dsh-fleet-dock-popover--warning" role="dialog" aria-label="终端警告详情">
                <div className="dsh-fleet-dock-popover-head">
                  <span className="dsh-fleet-runtime-kv-icon">
                    <IconWarningTriangle size={13} />
                    <strong>终端告警提示</strong>
                  </span>
                  <span className="dsh-fleet-dock-badge dsh-fleet-dock-badge--warn dsh-fleet-num">
                    {warningInfo.count} {warningInfo.count === 1 ? 'warning' : 'warnings'}
                  </span>
                </div>
                <div className="dsh-fleet-dock-source-note">
                  <span>检测到 Agent 终端底部存在 {warningInfo.count} 条告警。</span>
                  {warningInfo.hint && (
                    <span className="dsh-fleet-dock-hint-kbd">快捷键: <code>{warningInfo.hint}</code></span>
                  )}
                </div>
                {typeof onInspectWarning === 'function' && (
                  <button
                    type="button"
                    className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
                    onClick={() => {
                      setOpenPopover(null)
                      onInspectWarning(warningInfo)
                    }}
                  >
                    <IconTerminal size={12} />
                    <span>切到交互终端查看</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Remote Machine Pill */}
        {showMachine && (
          <div className="dsh-fleet-dock-item">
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

      {/* Right Cluster: Pinned Runtime Status Bar (`auto · Orchestrator · Gemini 4 Neon · xhigh` / `GPT-6.2-Sol · xhigh`) */}
      {(hasRuntime || hasSwarm) && (
        <div className="dsh-fleet-dock-right">
          <div className="dsh-fleet-runtime-bar">
            <button
              ref={runtimeBtnRef}
              type="button"
              className={`dsh-fleet-runtime-trigger ${openPopover === 'runtime' ? 'dsh-fleet-runtime-trigger--active' : ''}`}
              aria-expanded={openPopover === 'runtime'}
              aria-haspopup="dialog"
              aria-label="运行时配置与环境详情"
              title={mergedRuntime?.raw || mergedRuntime?.modelId || '查看运行时状态详情'}
              onClick={() => togglePopover('runtime')}
            >
              {hasRuntime ? (
                <>
                  {mergedRuntime.mode && (
                    <span className={`dsh-fleet-runtime-seg dsh-fleet-runtime-mode dsh-fleet-runtime-mode--${mergedRuntime.modeTone} dsh-fleet-runtime-verbose`}>
                      <span className={`dsh-fleet-runtime-dot dsh-fleet-runtime-dot--${mergedRuntime.modeTone}`} />
                      <span>{mergedRuntime.mode}</span>
                    </span>
                  )}

                  {!compact && mergedRuntime.profile && (
                    <>
                      {mergedRuntime.mode && <span className="dsh-fleet-runtime-sep dsh-fleet-runtime-verbose" aria-hidden="true">·</span>}
                      <span className="dsh-fleet-runtime-seg dsh-fleet-runtime-profile dsh-fleet-runtime-verbose">
                        {mergedRuntime.profile}
                      </span>
                    </>
                  )}

                  {mergedRuntime.model && (
                    <>
                      {(mergedRuntime.mode || (!compact && mergedRuntime.profile)) && (
                        <span className="dsh-fleet-runtime-sep dsh-fleet-runtime-verbose" aria-hidden="true">·</span>
                      )}
                      <span className="dsh-fleet-runtime-seg dsh-fleet-runtime-model">
                        {mergedRuntime.model}
                      </span>
                    </>
                  )}

                  {mergedRuntime.effort && (
                    <span className={`dsh-fleet-runtime-effort dsh-fleet-runtime-effort--${effortToneFor(mergedRuntime.effort)}`}>
                      {mergedRuntime.effort}
                    </span>
                  )}
                </>
              ) : mergedSwarm ? (
                <span className="dsh-fleet-runtime-seg dsh-fleet-runtime-swarm-inline">
                  <IconWorktree size={11} />
                  <span>Swarm</span>
                  {mergedSwarm.posts !== null && (
                    <span className="dsh-fleet-num">{mergedSwarm.posts} posts</span>
                  )}
                </span>
              ) : null}

              {hasRuntime && mergedSwarm && !compact && (
                <span
                  className={`dsh-fleet-runtime-swarm-chip dsh-fleet-runtime-swarm-chip--${mergedSwarm.state}`}
                  title={`Swarm: ${mergedSwarm.title}`}
                >
                  <IconWorktree size={10} />
                  {mergedSwarm.posts !== null && <span className="dsh-fleet-num">{mergedSwarm.posts}</span>}
                </span>
              )}
            </button>

            {openPopover === 'runtime' && portalTarget && createPortal(
              <div
                ref={runtimePortalRef}
                className="dsh-fleet-dock-portal-popover"
                role="dialog"
                aria-label="运行时配置详情"
                style={{ right: `${runtimeCoords.right}px`, bottom: `${runtimeCoords.bottom}px` }}
              >
                <div className="dsh-fleet-dock-popover-head">
                  <span className="dsh-fleet-runtime-popover-title">
                    {pane?.agent?.kind && <AgentGlyph kind={pane.agent.kind} size={14} />}
                    <strong>运行时配置</strong>
                  </span>
                  {mergedRuntime?.mode && (
                    <span className={`dsh-fleet-runtime-badge dsh-fleet-runtime-badge--${mergedRuntime.modeTone}`}>
                      <span className={`dsh-fleet-runtime-dot dsh-fleet-runtime-dot--${mergedRuntime.modeTone}`} />
                      <span>{mergedRuntime.mode}</span>
                    </span>
                  )}
                </div>

                <div className="dsh-fleet-dock-kv">
                  {mergedRuntime?.profile && (
                    <>
                      <span>运行角色</span>
                      <span>{mergedRuntime.profile}</span>
                    </>
                  )}
                  {mergedRuntime?.model && (
                    <>
                      <span>当前模型</span>
                      <span>{mergedRuntime.model}</span>
                    </>
                  )}
                  {mergedRuntime?.modelId && (
                    <>
                      <span>模型标识</span>
                      <span className="dsh-fleet-runtime-mono" title={mergedRuntime.modelId}>
                        {mergedRuntime.modelId}
                      </span>
                    </>
                  )}
                  {mergedRuntime?.effort && (
                    <>
                      <span>推理强度</span>
                      <span className="dsh-fleet-runtime-mono">{mergedRuntime.effort}</span>
                    </>
                  )}
                  {hasContext && (
                    <>
                      <span>上下文占用</span>
                      <span className="dsh-fleet-num">
                        {contextPercent}%{hasFooterContext ? ' (状态栏)' : ''}
                      </span>
                    </>
                  )}
                  {activeBranch && (
                    <>
                      <span>Git 分支</span>
                      <span className="dsh-fleet-runtime-kv-icon" title={activeBranch}>
                        <IconGitBranch size={11} />
                        <span>{activeBranch}</span>
                      </span>
                    </>
                  )}
                  {mergedRuntime?.workspaceSlug && (
                    <>
                      <span>工作区标识</span>
                      <span className="dsh-fleet-runtime-mono" title={mergedRuntime.workspaceSlug}>
                        {mergedRuntime.workspaceSlug}
                      </span>
                    </>
                  )}
                  {warningInfo && (
                    <>
                      <span>终端告警</span>
                      <span className="dsh-fleet-runtime-kv-icon dsh-fleet-runtime-warn-text">
                        <IconWarningTriangle size={11} />
                        <span className="dsh-fleet-num">
                          {warningInfo.count} {warningInfo.count === 1 ? 'warning' : 'warnings'}
                          {warningInfo.hint ? ` · ${warningInfo.hint}` : ''}
                        </span>
                      </span>
                    </>
                  )}
                  {pane?.cwd && (
                    <>
                      <span>工作目录</span>
                      <span className="dsh-fleet-runtime-mono dsh-fleet-runtime-cwd" title={pane.cwd}>
                        <IconFolder size={11} />
                        <span>{pane.cwd}</span>
                      </span>
                    </>
                  )}
                </div>

                {mergedSwarm && (
                  <div className="dsh-fleet-runtime-swarm-box">
                    <div className="dsh-fleet-runtime-swarm-box-head">
                      <span className="dsh-fleet-runtime-kv-icon">
                        <IconWorktree size={12} />
                        <strong>Swarm 编排</strong>
                      </span>
                      <span className={`dsh-fleet-swarm-state dsh-fleet-swarm-state--${mergedSwarm.state}`}>
                        {mergedSwarm.stateLabel}
                      </span>
                    </div>
                    <div className="dsh-fleet-runtime-swarm-box-title" title={mergedSwarm.title}>
                      {mergedSwarm.title}
                    </div>
                    <div className="dsh-fleet-runtime-swarm-box-meta dsh-fleet-num">
                      {mergedSwarm.workerCount > 0 && <span>{mergedSwarm.workerCount} 成员</span>}
                      {mergedSwarm.posts !== null && (
                        <span className="dsh-fleet-runtime-kv-icon">
                          <IconMessage size={10} />
                          <span>{mergedSwarm.posts} posts</span>
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>,
              portalTarget,
            )}
          </div>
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
      ? <IconWarningTriangle size={13} />
      : <IconInfoCircle size={13} />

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
