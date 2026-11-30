import { useEffect, useMemo, useState } from 'react'
import { InteractiveTui } from './interactive-tui.jsx'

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
  const id = firstValue(request.id, request.requestId, request.approvalId, candidate.id, fallbackId)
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

  for (const frame of Array.isArray(frames) ? frames : []) {
    if (!frame || typeof frame !== 'object') continue
    const kind = String(frame.kind || frame.type || '').toLowerCase()
    const permission = kind === 'approval' || kind === 'permissionrequest' || kind === 'permission_request'
    const nested = frame.permissionRequest || frame.approval || frame.request || frame.data || frame.payload
    if (!permission && !frame.permissionRequest && !frame.approval && !frame.request && !nested?.permissionRequest && !nested?.approval) continue
    const candidate = nested?.permissionRequest || nested?.approval || nested || frame
    const acp = approvalFromCandidate(candidate, 'acp', pane?.revision, frame.id || frame.requestId)
    if (acp) return acp
  }
  return null
}

function optionLabel(option) {
  if (option && typeof option === 'object') return String(option.label || option.title || option.id || option.value || '')
  return String(option || '')
}

export function OvisApprovalCard({ approval, busy = false, onApprove, onDeny, onAlwaysAllow }) {
  if (!approval) return null
  const options = Array.isArray(approval.options) ? approval.options : []
  const supportsAlwaysAllow = typeof onAlwaysAllow === 'function' && options.some((option) => /always|始终|永久|allow all/i.test(optionLabel(option)))
  return (
    <section
      className="fl-session-approval-card"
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
        <span style={{ color: 'var(--fleet-text-3)', fontSize: 11 }}>{approval.source === 'acp' ? 'ACP' : 'Herdr'}</span>
      </div>
      {approval.summary && <p style={{ margin: '6px 0 0', color: 'var(--fleet-text-2)' }}>{approval.summary}</p>}
      {approval.command && (
        <pre style={{ margin: '8px 0 0', padding: '8px 10px', overflowX: 'auto', borderRadius: 7, background: 'var(--fleet-bg-subtle)', fontFamily: 'var(--fleet-mono)', fontSize: 12 }}>
          {approval.command}
        </pre>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
        <button type="button" className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm" disabled={busy} onClick={() => onApprove?.(approval)}>允许执行 (y)</button>
        <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" disabled={busy} onClick={() => onDeny?.(approval)}>拒绝 (n)</button>
        {supportsAlwaysAllow && <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" disabled={busy} onClick={() => onAlwaysAllow?.(approval)}>始终允许</button>}
      </div>
    </section>
  )
}

function sourceLabel(pane, frames) {
  const acp = (Array.isArray(frames) ? frames : []).some((frame) => {
    const kind = String(frame?.kind || frame?.type || '').toLowerCase()
    return kind === 'approval' || kind === 'permissionrequest' || kind === 'permission_request'
  })
  const source = acp || pane?.source === 'acp' || pane?.transport === 'acp' ? 'ACP' : 'Herdr'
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
  onOpenFile = null,
  onOpenOfficialTerminal = null,
  onJumpToFleet = null,
  children = null,
  renderTranscript = null,
  renderDiff = null,
  renderComposer = null,
  initialMode = null,
  machines = [],
  sshMachine = null,
  onSourceChange = null,
  onRefresh = null,
  hideTopBar = false,
}) {
  const tab = normalizeSurfaceTab(activeTab)
  const [mountedTabs, setMountedTabs] = useState(() => new Set([tab]))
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

  const changeTab = (next) => onTabChange?.(normalizeSurfaceTab(next))
  const renderContext = { pane, frames, screenData, approval, tab, onSend, onInterrupt, onAnswer, onApprove, onOpenFile }
  const diffCount = pane?.changesCount ?? pane?.changedFiles?.length ?? pane?.diff?.files?.length ?? 0

  return (
    <section className="fl-session-surface" data-host-mode={hostMode} style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      {!hideTopBar && (
        <header className="fl-session-surface-topbar" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderBottom: '1px solid var(--fleet-border)', background: 'var(--fl-bg-panel-solid, var(--fleet-card))' }}>
          <span className="fl-session-surface-engine" style={{ fontSize: 11, color: 'var(--fleet-text-2)' }}>{sourceLabel(pane, frames)}</span>
          {(pane?.branch || pane?.worktree) && <span style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>{pane.branch || pane.worktree}</span>}
          <nav className="fl-session-surface-tabs" role="tablist" aria-label="会话表面" style={{ display: 'flex', gap: 4, marginLeft: 'auto' }}>
            <button type="button" role="tab" aria-selected={tab === 'transcript'} onClick={() => changeTab('transcript')}>对话</button>
            <button type="button" role="tab" aria-selected={tab === 'terminal'} onClick={() => changeTab('terminal')}>真终端 {approval ? '·' : ''}</button>
            <button type="button" role="tab" aria-selected={tab === 'diff'} onClick={() => changeTab('diff')}>Diff {diffCount ? `·${diffCount}` : ''}</button>
          </nav>
          {typeof onJumpToFleet === 'function' && <button type="button" className="dsh-fleet-ghost-btn" onClick={() => onJumpToFleet(pane)}>在舰队中定位</button>}
        </header>
      )}

      <div className="fl-session-surface-body" style={{ minHeight: 0, flex: '1 1 auto' }}>
        {tab === 'transcript' && (
          <div className="fl-session-surface-transcript">
            {approval && <OvisApprovalCard approval={approval} busy={false} onApprove={onApprove} onDeny={onAnswer} onAlwaysAllow={onApprove} />}
            {typeof renderTranscript === 'function' ? renderTranscript(renderContext) : children}
          </div>
        )}
        {mountedTabs.has('terminal') && (
          <div className="fl-session-surface-terminal" style={{ display: tab === 'terminal' ? 'flex' : 'none', flexDirection: 'column', minHeight: 0, height: '100%' }}>
            {approval && <OvisApprovalCard approval={approval} busy={false} onApprove={onApprove} onDeny={onAnswer} onAlwaysAllow={onApprove} />}
            <InteractiveTui
              pane={pane}
              transport={transport}
              baseUrl={baseUrl}
              screenData={screenData}
              machines={machines}
              initialMode={initialMode}
              sshMachine={sshMachine}
              onOpenOfficialTerminal={onOpenOfficialTerminal}
              onOpenFile={onOpenFile}
              onSourceChange={onSourceChange}
              onRefresh={onRefresh}
              visible={tab === 'terminal'}
            />
          </div>
        )}
        {tab === 'diff' && (
          <div className="fl-session-surface-diff">
            {typeof renderDiff === 'function' ? renderDiff(renderContext) : null}
          </div>
        )}
      </div>
      {typeof renderComposer === 'function' && renderComposer(renderContext)}
    </section>
  )
}
