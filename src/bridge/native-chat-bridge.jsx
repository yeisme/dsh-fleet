/**
 * V18 Unified Native Chat Bridge UI.
 *
 * Bridges ACP & Herdr sessions cleanly into DSH's native `对话` view and default Lexical `InputBar`:
 *  - `FleetBridgeInputDock` (`conversation.input.dock`): compact opaque single-line bar above DSH's
 *    native composer for `fleet-*` sessions only (returns `null` for DSH native sessions).
 *  - `FleetHerdrTerminalView` (`conversation.view` id `fleet-terminal`): lightweight 60fps
 *    `InteractiveTui` auxiliary tab strictly for Herdr sessions.
 *
 * Zero duplicate chat tab (`Herdr / ACP`), zero `conversation.composer` takeover, zero 1.8s polling.
 */
import React, { useEffect, useMemo, useState } from 'react'
import { InteractiveTui } from '../fleet/interactive-tui.jsx'
import {
  AgentGlyph,
  IconGitBranch,
  IconMessage,
  IconPin,
  IconRefresh,
  IconSpinner,
  IconTarget,
  IconTerminal,
  IconTrash,
  IconWifiOff,
} from '../ui/primitives/icons.jsx'
import { ensureFleetStyles } from '../ui/styles/index.js'
import {
  extractRuntimeOptions,
  fetchBridgedAcpRuntime,
  getBridgeTransport,
  hideBridgedSession,
  isFleetBridgeSessionId,
  refreshBridgeBindings,
  requestBridgeOpenInFleet,
  requestBridgeOpenSession,
  resumeBridgedSession,
  useBridgePane,
  useBridgeSessionDescriptor,
  useFleetBinding,
} from './fleet-bridge-store.js'

export { extractRuntimeOptions }

export const BRIDGE_HYDRATION_TIMEOUT_MS = 2500

const AGENT_LABELS = Object.freeze({
  opencode: 'OpenCode',
  gemini: 'Gemini',
  dsh: 'DSH ACP',
  claude: 'Claude',
  codex: 'Codex',
  agy: 'AGY',
  pi: 'Pi',
  cursor: 'Cursor',
  aider: 'Aider',
  goose: 'Goose',
  qwen: 'Qwen',
})

export function resolveBridgeGlyphKind(binding) {
  if (!binding || typeof binding !== 'object') return 'acp'
  const engine = String(binding.engine || binding.engineType || '').toLowerCase()
  const raw = String(binding.agentKind || binding.pane?.agent?.kind || binding.pane?.agentKind || '').trim().toLowerCase()
  if (raw && raw !== 'default' && raw !== 'custom') {
    if (raw.includes('opencode') || raw.includes('open-code')) return 'opencode'
    if (raw.includes('gemini')) return 'gemini'
    if (raw === 'dsh' || raw.startsWith('dsh-') || raw.includes('deepseek')) return 'dsh'
    if (raw.includes('claude')) return 'claude'
    if (raw.includes('codex')) return 'codex'
    if (raw.includes('agy')) return 'agy'
    if (raw === 'pi' || raw.startsWith('pi-')) return 'pi'
    if (raw.includes('cursor')) return 'cursor'
    if (raw.includes('aider')) return 'aider'
    if (raw.includes('goose')) return 'goose'
    if (raw.includes('qwen')) return 'qwen'
  }
  const sid = String(binding.sessionId || '').toLowerCase()
  if (sid.includes('opencode')) return 'opencode'
  if (sid.includes('gemini')) return 'gemini'
  if (sid.includes('dsh')) return 'dsh'
  return engine === 'herdr' ? 'herdr' : 'acp'
}

export function formatBridgeRuntimeLabel(binding) {
  if (!binding || typeof binding !== 'object') return ''
  const engine = String(binding.engine || binding.engineType || '').toLowerCase()
  const glyph = resolveBridgeGlyphKind(binding)
  if (engine === 'herdr') {
    if (glyph && glyph !== 'herdr' && glyph !== 'acp' && AGENT_LABELS[glyph]) {
      return `Herdr · ${AGENT_LABELS[glyph]}`
    }
    return 'Herdr'
  }
  if (glyph === 'opencode') return 'OpenCode'
  if (glyph === 'gemini') return 'Gemini'
  if (glyph === 'dsh') return 'DSH ACP'
  if (glyph && AGENT_LABELS[glyph]) return `${AGENT_LABELS[glyph]} ACP`
  return 'ACP'
}

export function formatBridgeBranchBadge(binding) {
  if (!binding || typeof binding !== 'object') return ''
  const branch = String(binding.branch || binding.pane?.branch || binding.pane?.git?.branch || '').trim()
  if (branch) return branch
  const wt = typeof binding.worktree === 'string' ? binding.worktree.trim().replace(/\/+$/, '') : ''
  const cwd = typeof binding.cwd === 'string' ? binding.cwd.trim().replace(/\/+$/, '') : ''
  if (wt && wt !== cwd) {
    const parts = wt.split('/').filter(Boolean)
    return parts[parts.length - 1] || ''
  }
  return ''
}

function useEffectiveBridgeState(sessionId, bridgeState) {
  const [timedOut, setTimedOut] = useState(false)

  useEffect(() => {
    setTimedOut(false)
    if (!sessionId || bridgeState !== 'hydrating') return undefined
    void refreshBridgeBindings({ reconcile: false })
    const timer = setTimeout(() => setTimedOut(true), BRIDGE_HYDRATION_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [sessionId, bridgeState])

  if (bridgeState === 'hydrating' && timedOut) return 'offline'
  return bridgeState
}

function statusDotTone(status) {
  const s = String(status || '').trim().toLowerCase()
  if (s === 'working' || s === 'running' || s === 'streaming') return 'working'
  if (s === 'blocked' || s === 'waiting' || s === 'error') return 'blocked'
  return 'idle'
}

export function FleetBridgeInputDock({
  sessionId = '',
  matched = null,
  onOpenInFleet = null,
  onOpenTerminalTab = null,
  onResumeSession = null,
  onHideSession = null,
  onActiveSessionChange = null,
}) {
  const visibleBinding = useFleetBinding(sessionId)
  const descriptor = useBridgeSessionDescriptor(sessionId)
  const livePane = useBridgePane(sessionId)
  const active = matched ?? visibleBinding ?? descriptor
  const isBridged = Boolean(sessionId && (active || isFleetBridgeSessionId(sessionId)))

  const [busyAction, setBusyAction] = useState('')
  const [actionError, setActionError] = useState('')

  useEffect(() => {
    ensureFleetStyles()
  }, [])

  useEffect(() => {
    setActionError('')
    setBusyAction('')
  }, [sessionId])

  useEffect(() => {
    if (typeof onActiveSessionChange === 'function') {
      onActiveSessionChange(sessionId, active)
    }
  }, [sessionId, active?.engine, active?.bridgeState, onActiveSessionChange])

  const effectiveState = useEffectiveBridgeState(
    sessionId,
    active?.bridgeState ?? (active ? 'live' : 'offline'),
  )
  const isAcp = active?.engine === 'acp'
  const isHerdr = active?.engine === 'herdr'
  const pane = active?.pane ?? livePane ?? null

  useEffect(() => {
    if (!isBridged || !isAcp || effectiveState !== 'live') return
    if (pane?.runtime) return
    void fetchBridgedAcpRuntime(sessionId)
  }, [isBridged, isAcp, effectiveState, sessionId, Boolean(pane?.runtime)])

  const runtimeOpts = useMemo(
    () => (isAcp ? extractRuntimeOptions(pane?.runtime) : null),
    [isAcp, pane?.runtime],
  )

  if (!isBridged || !active) return null

  const glyphKind = resolveBridgeGlyphKind(active)
  const runtimeLabel = formatBridgeRuntimeLabel(active)
  const branchBadge = formatBridgeBranchBadge(active)
  const modeBadge = isAcp ? (runtimeOpts?.currentModeLabel || '') : ''
  const dotTone = statusDotTone(active.status ?? pane?.status)

  const handleLocate = () => {
    if (typeof onOpenInFleet === 'function') {
      onOpenInFleet(active)
      return
    }
    requestBridgeOpenInFleet(sessionId)
  }

  const handleResume = async () => {
    if (busyAction) return
    setBusyAction('resume')
    setActionError('')
    try {
      const res = typeof onResumeSession === 'function'
        ? await onResumeSession(sessionId, active)
        : await resumeBridgedSession(sessionId, { descriptor: active })
      if (!res || res.ok === false) {
        setActionError(String(res?.message || res?.reason || '恢复会话失败，请重试'))
        return
      }
      if (res.sessionId && res.sessionId !== sessionId) {
        requestBridgeOpenSession(res.sessionId)
      }
    } catch (error) {
      setActionError(String(error?.message || error || '恢复会话失败'))
    } finally {
      setBusyAction('')
    }
  }

  const handleHide = async () => {
    if (busyAction) return
    setBusyAction('hide')
    setActionError('')
    try {
      if (typeof onHideSession === 'function') {
        await onHideSession(sessionId, active)
      } else {
        await hideBridgedSession(sessionId)
      }
    } finally {
      setBusyAction('')
    }
  }

  if (effectiveState === 'hydrating') {
    return (
      <div
        className="dsh-fleet-root fl-bd fl-bd--hydrating"
        data-fleet-bridge-dock="true"
        data-fleet-bridge-state="hydrating"
        data-fleet-engine={active.engine}
      >
        <div className="fl-bd-left">
          <IconSpinner size={12} className="dsh-fleet-spin" />
          <span className="fl-bd-pill" data-fleet-dock-runtime="true">
            <AgentGlyph kind={glyphKind} size={12} />
            <span>{runtimeLabel}</span>
          </span>
          <span className="fl-bd-note">正在同步会话状态…</span>
        </div>
        <div className="fl-bd-actions">
          <button
            type="button"
            className="fl-bd-icon-btn"
            data-fleet-dock-locate="true"
            title="在 Agent 舰队中定位"
            aria-label="在 Agent 舰队中定位"
            onClick={handleLocate}
          >
            <IconTarget size={13} />
          </button>
        </div>
      </div>
    )
  }

  if (effectiveState === 'offline') {
    return (
      <div
        className="dsh-fleet-root fl-bd fl-bd--offline"
        data-fleet-bridge-dock="true"
        data-fleet-bridge-state="offline"
        data-fleet-engine={active.engine}
      >
        <div className="fl-bd-left">
          <span className="fl-bd-off-badge">
            <IconWifiOff size={12} />
            <AgentGlyph kind={glyphKind} size={12} />
            <span>{runtimeLabel}</span>
          </span>
          <span className="fl-bd-note" role={actionError ? 'alert' : undefined}>
            {actionError || '底层进程已停止 · 直接发消息将自动恢复会话'}
          </span>
        </div>
        <div className="fl-bd-actions">
          <button
            type="button"
            className="fl-bd-btn fl-bd-btn--primary"
            data-fleet-dock-resume="true"
            disabled={Boolean(busyAction)}
            onClick={() => void handleResume()}
          >
            {busyAction === 'resume'
              ? <IconSpinner size={11} className="dsh-fleet-spin" />
              : <IconRefresh size={11} />}
            <span>{busyAction === 'resume' ? '恢复中…' : '立即恢复会话'}</span>
          </button>
          <button
            type="button"
            className="fl-bd-btn"
            data-fleet-dock-hide="true"
            disabled={Boolean(busyAction)}
            onClick={() => void handleHide()}
          >
            <IconTrash size={11} />
            <span>从侧栏移出</span>
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      className="dsh-fleet-root fl-bd fl-bd--live"
      data-fleet-bridge-dock="true"
      data-fleet-bridge-state="live"
      data-fleet-engine={active.engine}
    >
      <div className="fl-bd-left">
        <span className={`fl-bd-dot fl-bd-dot--${dotTone}`} aria-hidden="true" />
        <span className="fl-bd-pill" data-fleet-dock-runtime="true">
          <AgentGlyph kind={glyphKind} size={12} />
          <span>{runtimeLabel}</span>
        </span>
        {branchBadge && (
          <span className="fl-bd-chip" data-fleet-dock-branch="true" title={active.worktree || branchBadge}>
            <IconGitBranch size={11} />
            <span>{branchBadge}</span>
          </span>
        )}
        {modeBadge && (
          <span className="fl-bd-chip fl-bd-chip--mode" data-fleet-dock-mode="true" title={`ACP 模式: ${modeBadge}`}>
            <span>{modeBadge}</span>
          </span>
        )}
      </div>
      <div className="fl-bd-actions">
        {isHerdr && (
          <button
            type="button"
            className="fl-bd-btn"
            data-fleet-dock-terminal="true"
            title="打开 Herdr 交互终端视图"
            onClick={() => onOpenTerminalTab?.(sessionId, active)}
          >
            <IconTerminal size={12} />
            <span>终端</span>
          </button>
        )}
        <button
          type="button"
          className="fl-bd-icon-btn"
          data-fleet-dock-locate="true"
          title="在 Agent 舰队中定位"
          aria-label="在 Agent 舰队中定位"
          onClick={handleLocate}
        >
          <IconTarget size={13} />
        </button>
      </div>
    </div>
  )
}

export function FleetHerdrTerminalView({
  sessionId = '',
  openView = null,
  matched = null,
  onBackToChat = null,
  onPinToRightPane = null,
  onOpenInFleet = null,
  onOpenOfficialTerminal = null,
  onOpenFile = null,
  onResumeSession = null,
  transport = null,
}) {
  const visibleBinding = useFleetBinding(sessionId)
  const descriptor = useBridgeSessionDescriptor(sessionId)
  const livePane = useBridgePane(sessionId)
  const active = matched ?? visibleBinding ?? descriptor
  const pane = active?.pane ?? livePane ?? null
  const [resuming, setResuming] = useState(false)
  const [resumeError, setResumeError] = useState('')

  useEffect(() => {
    ensureFleetStyles()
  }, [])

  const effectiveState = useEffectiveBridgeState(
    sessionId,
    active?.bridgeState ?? (active ? 'live' : 'offline'),
  )

  const handleBackToChat = () => {
    try { openView?.('chat', '') } catch { /* ignore */ }
    onBackToChat?.(sessionId)
  }

  if (!active || active.engine !== 'herdr') {
    return (
      <div
        className="dsh-fleet-root fl-htv fl-htv--empty"
        data-fleet-terminal-view="true"
        data-fleet-terminal-unavailable="true"
      >
        <div className="fl-htv-empty-card">
          <IconTerminal size={18} />
          <div className="fl-htv-empty-title">当前会话无 Herdr 终端</div>
          <div className="fl-htv-empty-sub">交互终端标签仅适用于 Herdr 托管会话。</div>
          <button
            type="button"
            className="fl-bd-btn fl-bd-btn--primary"
            data-fleet-terminal-back="true"
            onClick={handleBackToChat}
          >
            <IconMessage size={12} />
            <span>返回对话</span>
          </button>
        </div>
      </div>
    )
  }

  const paneId = active.paneId || pane?.id || sessionId
  const glyphKind = resolveBridgeGlyphKind(active)
  const runtimeLabel = formatBridgeRuntimeLabel(active)
  const branchBadge = formatBridgeBranchBadge(active)
  const title = String(active.title || pane?.title || paneId)

  const handleResume = async () => {
    if (resuming) return
    setResuming(true)
    setResumeError('')
    try {
      const res = typeof onResumeSession === 'function'
        ? await onResumeSession(sessionId, active)
        : await resumeBridgedSession(sessionId, { descriptor: active })
      if (!res || res.ok === false) {
        setResumeError(String(res?.message || res?.reason || '恢复 Herdr 终端失败'))
        return
      }
      if (res.sessionId && res.sessionId !== sessionId) {
        requestBridgeOpenSession(res.sessionId)
      }
    } catch (error) {
      setResumeError(String(error?.message || error || '恢复 Herdr 终端失败'))
    } finally {
      setResuming(false)
    }
  }

  return (
    <div
      className="dsh-fleet-root fl-htv"
      data-fleet-terminal-view="true"
      data-fleet-bridge-state={effectiveState}
    >
      <div className="fl-htv-bar">
        <div className="fl-bd-left">
          <span className="fl-bd-pill">
            <AgentGlyph kind={glyphKind} size={12} />
            <span>{runtimeLabel}</span>
          </span>
          <span className="fl-htv-title" title={title}>{title}</span>
          {branchBadge && (
            <span className="fl-bd-chip">
              <IconGitBranch size={11} />
              <span>{branchBadge}</span>
            </span>
          )}
        </div>
        <div className="fl-bd-actions">
          <button
            type="button"
            className="fl-bd-btn"
            data-fleet-terminal-back="true"
            onClick={handleBackToChat}
          >
            <IconMessage size={12} />
            <span>返回对话</span>
          </button>
          <button
            type="button"
            className="fl-bd-btn"
            data-fleet-terminal-pin="true"
            onClick={() => onPinToRightPane?.(paneId, active)}
          >
            <IconPin size={12} />
            <span>钉到右栏</span>
          </button>
          <button
            type="button"
            className="fl-bd-icon-btn"
            data-fleet-terminal-locate="true"
            title="在 Agent 舰队中定位"
            aria-label="在 Agent 舰队中定位"
            onClick={() => {
              if (typeof onOpenInFleet === 'function') onOpenInFleet(active)
              else requestBridgeOpenInFleet(sessionId)
            }}
          >
            <IconTarget size={13} />
          </button>
        </div>
      </div>

      {effectiveState === 'offline' ? (
        <div className="fl-htv-empty-card" data-fleet-terminal-offline="true">
          <IconWifiOff size={18} />
          <div className="fl-htv-empty-title">Herdr 终端进程已停止</div>
          <div className="fl-htv-empty-sub" role={resumeError ? 'alert' : undefined}>
            {resumeError || '返回对话直接发送消息，或立即重新拉起 Herdr 会话。'}
          </div>
          <div className="fl-bd-actions">
            <button
              type="button"
              className="fl-bd-btn fl-bd-btn--primary"
              data-fleet-terminal-resume="true"
              disabled={resuming}
              onClick={() => void handleResume()}
            >
              {resuming ? <IconSpinner size={11} className="dsh-fleet-spin" /> : <IconRefresh size={11} />}
              <span>{resuming ? '恢复中…' : '立即恢复会话'}</span>
            </button>
            <button
              type="button"
              className="fl-bd-btn"
              onClick={handleBackToChat}
            >
              <IconMessage size={12} />
              <span>返回对话</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="fl-htv-body">
          <InteractiveTui
            pane={pane ?? { id: paneId, paneId, title, cwd: active.cwd, writable: true }}
            transport={transport ?? getBridgeTransport()}
            onOpenOfficialTerminal={onOpenOfficialTerminal ? () => onOpenOfficialTerminal(active) : null}
            onOpenFile={onOpenFile}
          />
        </div>
      )}
    </div>
  )
}
