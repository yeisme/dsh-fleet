import { useEffect, useMemo, useState } from 'react'
import { AgentTranscript } from './agent-transcript.jsx'
import { InteractiveTui } from './interactive-tui.jsx'
import { RichMarkdown } from './rich-render.jsx'
import { DshMarkdown } from '../ui/dsh-bridge.jsx'

export function normalizeSurfaceTab(tab) {
  const value = String(tab ?? '').trim().toLowerCase()
  if (value === 'terminal' || value === 'tui' || value === 'screen' || value === 'interactive') return 'terminal'
  if (value === 'diff' || value === 'changes' || value === 'change') return 'diff'
  return 'transcript'
}

function firstValue(...values) {
  return values.find((value) => value !== undefined && value !== null && String(value).trim() !== '')
}

function normalizeOptions(value) {
  if (Array.isArray(value)) return value
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).map(([id, option]) => {
    if (option && typeof option === 'object') return { id, ...option }
    return { id, label: String(option) }
  })
}

function approvalFromCandidate(candidate, source, fallbackRevision, fallbackId) {
  if (!candidate || typeof candidate !== 'object') return null
  const request = candidate.request && typeof candidate.request === 'object' ? candidate.request : candidate
  const command = firstValue(
    request.command,
    request.cmd,
    request.commandText,
    request.execution?.command,
    request.action?.command,
  )
  const summary = firstValue(
    request.summary,
    request.reason,
    request.description,
    request.message,
    request.prompt,
    candidate.prompt,
  )
  const title = firstValue(
    request.title,
    request.name,
    request.label,
    source === 'acp' ? 'ACP 权限请求' : '需要批准',
  )
  const id = firstValue(request.requestId, request.id, request.approvalId, candidate.id, fallbackId)
  const revision = firstValue(request.revision, candidate.revision, fallbackRevision)
  const options = normalizeOptions(firstValue(request.options, request.choices, request.actions))
  if (!command && !summary && !request.prompt && !request.title && !request.reason) return null
  return {
    id: String(id || `${source}:approval`),
    title: String(title),
    summary: String(summary || ''),
    command: command === undefined ? '' : String(command),
    options,
    revision: revision === undefined ? null : revision,
    source,
  }
}

export function extractPendingApproval(pane, frames) {
  if (pane?.status === 'blocked') {
    const pending = pane.pendingApproval
    const prompt = pane.approvalPrompt
    const candidate = pending && typeof pending === 'object'
      ? pending
      : typeof prompt === 'object' && prompt !== null
        ? prompt
        : (pending || prompt ? { prompt: String(pending || prompt) } : null)
    const herdr = approvalFromCandidate(candidate, 'herdr', pane.revision, pane.id ? `${pane.id}:approval` : undefined)
    if (herdr) return herdr
  }

  const list = Array.isArray(frames) ? frames : []
  const resolvedRequestIds = new Set()
  for (const frame of list) {
    if (!frame || typeof frame !== 'object') continue
    const decision = frame.permissionDecision
    if (decision && typeof decision === 'object' && decision.resolved === true && decision.requestId !== null && decision.requestId !== undefined) {
      resolvedRequestIds.add(String(decision.requestId))
    }
  }

  for (const frame of list) {
    if (!frame || typeof frame !== 'object') continue
    const kind = String(frame.kind || frame.type || '').toLowerCase()
    const permission = kind === 'approval' || kind === 'permissionrequest' || kind === 'permission_request'
    const nested = frame.permissionRequest || frame.approval || frame.request || frame.data || frame.payload
    if (!permission && !frame.permissionRequest && !frame.approval && !frame.request && !nested?.permissionRequest && !nested?.approval) continue
    const candidate = nested?.permissionRequest || nested?.approval || nested || frame
    const toolStatus = String(frame.toolStatus ?? candidate.status ?? '').toLowerCase()
    const reqKey = firstValue(candidate.requestId, frame.requestId, candidate.id, frame.id)
    if (
      candidate.resolved === true
      || frame.resolved === true
      || toolStatus === 'approved'
      || toolStatus === 'rejected'
      || toolStatus === 'resolved'
      || (reqKey !== undefined && resolvedRequestIds.has(String(reqKey)))
    ) {
      continue
    }
    const acp = approvalFromCandidate(candidate, 'acp', pane?.revision, frame.id || frame.requestId)
    if (acp) return acp
  }
  return null
}

function optionLabel(option) {
  if (option && typeof option === 'object') return String(option.label || option.title || option.name || option.id || option.optionId || option.value || '')
  return String(option || '')
}

function optionMatchesAlwaysAllow(option) {
  if (!option) return false
  if (typeof option === 'object') {
    const kind = String(option.kind || option.optionId || option.id || '').toLowerCase()
    if (kind === 'allow_always' || kind.includes('always')) return true
  }
  return /always|始终|永久|allow[_ -]?all/i.test(optionLabel(option))
}

export function OvisApprovalCard({ approval, busy = false, onApprove, onDeny, onAlwaysAllow }) {
  if (!approval) return null
  const options = Array.isArray(approval.options) ? approval.options : []
  const isAcp = approval.source === 'acp'
  const supportsAlwaysAllow = typeof onAlwaysAllow === 'function' && (
    (isAcp && options.length === 0)
    || options.some((option) => optionMatchesAlwaysAllow(option))
  )
  return (
    <section
      className="fl-session-approval-card"
      data-approval-source={isAcp ? 'acp' : 'herdr'}
      aria-label="待审批请求"
      style={{
        background: 'var(--fl-bg-panel-solid, var(--fleet-card))',
        border: '1px solid var(--fl-tone-blocked)',
        borderRadius: 10,
        padding: '12px 14px',
        margin: '8px 0',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <strong>{approval.title || '需要批准'}</strong>
        <span style={{ color: 'var(--fleet-text-3)', fontSize: 11 }}>{isAcp ? 'ACP' : 'Herdr'}</span>
      </div>
      {approval.summary && <p style={{ margin: '6px 0 0', color: 'var(--fleet-text-2)' }}>{approval.summary}</p>}
      {approval.command && (
        <pre style={{ margin: '8px 0 0', padding: '8px 10px', overflowX: 'auto', borderRadius: 7, background: 'var(--fleet-bg-subtle)', fontFamily: 'var(--fleet-mono)', fontSize: 12 }}>
          {approval.command}
        </pre>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
        <button
          type="button"
          data-approval-action="approve"
          className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm"
          disabled={busy}
          title={isAcp ? 'ACP allow_once' : '发送 y 允许执行'}
          onClick={() => onApprove?.(approval)}
        >
          允许执行 (y)
        </button>
        <button
          type="button"
          data-approval-action="deny"
          className="dsh-fleet-btn dsh-fleet-btn--sm"
          disabled={busy}
          title={isAcp ? 'ACP reject_once' : '发送 n 拒绝执行'}
          onClick={() => onDeny?.(approval)}
        >
          拒绝 (n)
        </button>
        {supportsAlwaysAllow && (
          <button
            type="button"
            data-approval-action="always-allow"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            disabled={busy}
            title={isAcp ? 'ACP allow_always' : '始终允许此类操作'}
            onClick={() => onAlwaysAllow?.(approval)}
          >
            始终允许
          </button>
        )}
      </div>
    </section>
  )
}

export function isAcpSurfacePane(pane) {
  if (!pane || typeof pane !== 'object') return false
  return (
    pane.source === 'acp'
    || pane.engine === 'acp'
    || pane.transport === 'acp'
    || pane.agent?.session?.source === 'acp'
    || String(pane.id ?? '').startsWith('acp:')
  )
}

function sourceLabel(pane, frames) {
  const acp = (Array.isArray(frames) ? frames : []).some((frame) => {
    const kind = String(frame?.kind || frame?.type || '').toLowerCase()
    return kind === 'approval' || kind === 'permissionrequest' || kind === 'permission_request'
  })
  const source = acp || isAcpSurfacePane(pane)
    ? 'ACP'
    : 'Herdr'
  const kind = pane?.agent?.kind || pane?.kind || pane?.agentKind || 'session'
  return `${source} · ${kind}`
}

export function SessionSurface({
  pane,
  frames = [],
  screenData = null,
  transport = null,
  baseUrl = '',
  activeTab = 'transcript',
  onTabChange,
  hostMode = 'fleet',
  onSend = null,
  onInterrupt = null,
  onAnswer = null,
  onApprove = null,
  onDeny = null,
  onAlwaysAllow = null,
  approvalBusy = false,
  onOpenFile = null,
  onOpenOfficialTerminal = null,
  onJumpToFleet = null,
  children = null,
  renderTranscript = null,
  renderDiff = null,
  renderComposer = null,
  renderApproval = null,
  initialMode = null,
  machines = [],
  sshMachine = null,
  onSourceChange = null,
  onRefresh = null,
  hideTopBar = false,
}) {
  const isAcpSession = isAcpSurfacePane(pane)
  const rawTab = normalizeSurfaceTab(activeTab)
  const tab = isAcpSession && rawTab === 'terminal' ? 'transcript' : rawTab
  const [mountedTabs, setMountedTabs] = useState(() => new Set([tab]))
  const [approvalSubmitting, setApprovalSubmitting] = useState(false)
  const approval = useMemo(() => extractPendingApproval(pane, frames), [pane, frames])

  useEffect(() => {
    setMountedTabs(new Set([tab]))
  }, [pane?.id])

  useEffect(() => {
    setMountedTabs((previous) => {
      if (previous.has(tab)) return previous
      return new Set([...previous, tab])
    })
  }, [tab])

  const runApproval = async (handler) => {
    if (typeof handler !== 'function' || approvalSubmitting || approvalBusy) return
    setApprovalSubmitting(true)
    try {
      await handler()
    } finally {
      setApprovalSubmitting(false)
    }
  }

  const handleApprove = (item) => runApproval(() => {
    if (typeof onApprove === 'function') return onApprove(item)
    if (typeof onAnswer === 'function') return onAnswer(item, item?.source === 'acp' ? 'allow_once' : 'y')
    return undefined
  })

  const handleDeny = (item) => runApproval(() => {
    if (typeof onDeny === 'function') return onDeny(item)
    if (typeof onAnswer === 'function') return onAnswer(item, item?.source === 'acp' ? 'reject_once' : 'n')
    return undefined
  })

  const handleAlwaysAllow = typeof onAlwaysAllow === 'function'
    ? (item) => runApproval(() => onAlwaysAllow(item))
    : (typeof onAnswer === 'function' && approval?.source === 'acp'
      ? (item) => runApproval(() => onAnswer(item, 'allow_always'))
      : undefined)

  const isApprovalBusy = Boolean(approvalBusy || approvalSubmitting)
  const changeTab = (next) => {
    const normalized = normalizeSurfaceTab(next)
    onTabChange?.(isAcpSession && normalized === 'terminal' ? 'transcript' : normalized)
  }
  const acpRuntimeLabel = isAcpSession
    ? [pane?.runtime?.model, pane?.runtime?.mode].filter((part) => typeof part === 'string' && part.trim() !== '').join(' · ')
    : ''
  const renderContext = {
    pane,
    frames,
    screenData,
    approval,
    tab,
    onSend,
    onInterrupt,
    onAnswer,
    onApprove: handleApprove,
    onDeny: handleDeny,
    onAlwaysAllow: handleAlwaysAllow,
    onOpenFile,
  }
  const diffCount = pane?.changesCount ?? pane?.changedFiles?.length ?? pane?.diff?.files?.length ?? 0
  // V26: a host may render its own approval card (the unified ApprovalCard, which also understands Herdr menus read
  // off the screen); without one, the legacy OvisApprovalCard keeps working for ACP permission frames.
  const approvalNode = typeof renderApproval === 'function'
    ? renderApproval(renderContext)
    : (approval ? (
      <OvisApprovalCard
        approval={approval}
        busy={isApprovalBusy}
        onApprove={handleApprove}
        onDeny={handleDeny}
        onAlwaysAllow={handleAlwaysAllow}
      />
    ) : null)

  const tabBtnStyle = (selected) => ({
    border: 'none',
    borderRadius: 7,
    padding: '4px 11px',
    fontSize: 12,
    fontWeight: selected ? 600 : 500,
    cursor: 'pointer',
    background: selected ? 'var(--fleet-card)' : 'transparent',
    color: selected ? 'var(--fleet-text)' : 'var(--fleet-text-2)',
    boxShadow: selected ? '0 1px 2px rgba(0, 0, 0, 0.14)' : 'none',
  })

  return (
    <section className="fl-session-surface" data-host-mode={hostMode} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', flex: '1 1 auto' }}>
      {!hideTopBar && (
        <header className="fl-session-surface-topbar" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px', borderBottom: '1px solid var(--fleet-border)', background: 'var(--fleet-bg)', flex: '0 0 auto' }}>
          <span className="fl-session-surface-engine" style={{ fontSize: 12, fontWeight: 600, color: 'var(--fleet-text)' }}>{sourceLabel(pane, frames)}</span>
          {acpRuntimeLabel && (
            <span
              className="fl-session-surface-runtime"
              data-session-runtime-badge="true"
              title={acpRuntimeLabel}
              style={{
                fontSize: 11,
                padding: '2px 7px',
                borderRadius: 6,
                background: 'var(--fleet-bg-subtle)',
                color: 'var(--fleet-text-2)',
                maxWidth: 260,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {acpRuntimeLabel}
            </span>
          )}
          {(pane?.branch || pane?.worktree) && <span style={{ fontSize: 11, padding: '2px 7px', borderRadius: 6, background: 'var(--fleet-bg-subtle)', color: 'var(--fleet-text-2)' }}>{pane.branch || pane.worktree}</span>}
          <nav className="fl-session-surface-tabs" role="tablist" aria-label="会话表面" style={{ display: 'inline-flex', alignItems: 'center', gap: 2, padding: 2, borderRadius: 9, background: 'var(--fleet-bg-subtle)', marginLeft: 'auto' }}>
            <button type="button" role="tab" aria-selected={tab === 'transcript'} style={tabBtnStyle(tab === 'transcript')} onClick={() => changeTab('transcript')}>对话</button>
            {!isAcpSession && (
              <button type="button" role="tab" aria-selected={tab === 'terminal'} style={tabBtnStyle(tab === 'terminal')} onClick={() => changeTab('terminal')}>真终端 {approval ? '·' : ''}</button>
            )}
            <button type="button" role="tab" aria-selected={tab === 'diff'} style={tabBtnStyle(tab === 'diff')} onClick={() => changeTab('diff')}>Diff {diffCount ? `·${diffCount}` : ''}</button>
          </nav>
          {typeof onJumpToFleet === 'function' && <button type="button" className="dsh-fleet-ghost-btn" onClick={() => onJumpToFleet(pane)}>在舰队中定位</button>}
        </header>
      )}

      <div className="fl-session-surface-body" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto', overflow: 'hidden' }}>
        {tab === 'transcript' && (
          <div className="fl-session-surface-transcript" style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }}>
            {approvalNode && (
              <div style={{ maxWidth: 880, margin: '0 auto', padding: '4px 20px 0' }}>
                {approvalNode}
              </div>
            )}
            {typeof renderTranscript === 'function'
              ? renderTranscript(renderContext)
              : (children ?? (
                <AgentTranscript
                  frames={frames}
                  status={pane?.status}
                  workingSince={pane?.stateSince ?? null}
                  onOpenFile={onOpenFile}
                  renderMarkdown={(text) => (
                    <DshMarkdown
                      text={text}
                      openFile={onOpenFile}
                      fallback={<RichMarkdown text={text} onOpenFile={onOpenFile} />}
                    />
                  )}
                />
              ))}
          </div>
        )}
        {!isAcpSession && mountedTabs.has('terminal') && (
          <div className="fl-session-surface-terminal" style={{ display: tab === 'terminal' ? 'flex' : 'none', flexDirection: 'column', minHeight: 0, flex: '1 1 auto', height: '100%' }}>
            {approvalNode && (
              <div style={{ padding: '4px 12px 0' }}>
                {approvalNode}
              </div>
            )}
            <InteractiveTui
              pane={pane}
              transport={transport}
              baseUrl={baseUrl}
              screenData={screenData}
              machines={machines}
              initialMode={initialMode}
              sshMachine={sshMachine}
              compact={hostMode === 'compact'}
              onOpenOfficialTerminal={onOpenOfficialTerminal}
              onOpenFile={onOpenFile}
              onSourceChange={onSourceChange}
              onRefresh={onRefresh}
              visible={tab === 'terminal'}
            />
          </div>
        )}
        {tab === 'diff' && (
          <div className="fl-session-surface-diff" style={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, overflow: 'hidden' }}>
            {typeof renderDiff === 'function' ? renderDiff(renderContext) : null}
          </div>
        )}
      </div>
      {typeof renderComposer === 'function' && renderComposer(renderContext)}
    </section>
  )
}
