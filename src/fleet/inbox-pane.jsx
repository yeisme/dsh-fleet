/**
 * Agent 收件箱 (V26) — glance and act on agents from ANY DSH conversation.
 *
 *  - `FleetInboxPane`: a right-sidebar page type ("Agent 收件箱" on the right sidebar's guide page). Lists agents that
 *    need you (approval card inline, answered through respondApproval with the screen revision the person saw) and
 *    agents that just finished (查看 opens that agent's own right-pane viewport and marks it read).
 *  - `FleetNeedsYouChip`: a conversation-header action that exists only while some agent needs you (0 DOM otherwise,
 *    so a healthy fleet adds nothing to the chat header). Clicking it opens the inbox in the right sidebar.
 *
 * Reads the shared fleet store and the single seen map, so its counts are the nav badge's counts.
 */
import { useEffect, useMemo, useState } from 'react'
import { isUnread, needsYou, sortByAttention, summarizeAttention } from '../../shared/fleet/attention.js'
import { ApprovalCard } from '../ui/approval/approval-card.jsx'
import { paneDisplayTitle, paneMachineKey } from '../ui/primitives/hover-card.jsx'
import { AgentGlyph } from '../ui/primitives/icons.jsx'
import { formatSince, paneStateLabel } from '../ui/viewport/agent-viewport.jsx'
import { useFleetStore, useSeenMap } from './store-client.js'
import { ensureFleetStyles } from './styles.js'

export const FLEET_INBOX_KIND = 'fleet-inbox'

function machineLabel(pane) {
  const key = paneMachineKey(pane)
  return !key || key === 'local' ? '本机' : key
}

/** The visible screen of one blocked Herdr agent, re-read when its revision moves (ACP panes carry their request). */
function useBlockedScreen(pane, transport) {
  const [screen, setScreen] = useState(null)
  const needsScreen = Boolean(pane && pane.status === 'blocked' && !(pane.pendingPermission && typeof pane.pendingPermission === 'object'))
  useEffect(() => {
    if (!needsScreen || typeof transport?.getScreen !== 'function') {
      setScreen(null)
      return undefined
    }
    let cancelled = false
    transport.getScreen(pane.id).then((res) => { if (!cancelled) setScreen(res?.ok === false ? null : res) }).catch(() => {})
    return () => { cancelled = true }
  }, [needsScreen, pane?.id, pane?.revision, transport])
  return screen
}

function InboxItem({ pane, transport, seen, now, onView }) {
  const screen = useBlockedScreen(pane, transport)
  const state = paneStateLabel(pane, { seen, now })
  const title = paneDisplayTitle(pane)
  const since = Number.isFinite(pane.stateSince) ? formatSince(now - pane.stateSince) : ''
  const meta = [machineLabel(pane), pane.workspaceLabel || null, since || null].filter(Boolean).join(' · ')
  const shownPane = screen && Number.isSafeInteger(screen.revision) ? { ...pane, revision: screen.revision } : pane
  return (
    <article className="fl-inbox-item" data-inbox-item={pane.id} data-state={state.key}>
      <header className="fl-inbox-item-head">
        <span className="fl-state" data-state={state.key}><span className="fl-state-dot" aria-hidden="true" />{state.label}</span>
        <AgentGlyph kind={pane.agent?.kind} isRemote={machineLabel(pane) !== '本机'} size={13} />
        <strong className="fl-inbox-title" title={title}>{title}</strong>
        <button type="button" className="fl-vbtn" data-inbox-action="view" onClick={() => onView(pane)}>查看</button>
      </header>
      <div className="fl-inbox-meta">{meta}</div>
      {state.key === 'needs-you' ? (
        <ApprovalCard pane={shownPane} screenText={screen?.text ?? ''} transport={transport} compact />
      ) : (
        pane.summary ? <p className="fl-inbox-summary">{pane.summary}</p> : null
      )}
    </article>
  )
}

/**
 * @param {{ onViewPane: (paneId: string) => void, onOpenFleet: () => void, fleetStore?: object }} props
 */
export function FleetInboxPane({ onViewPane, onOpenFleet, fleetStore = undefined }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const { state, store } = useFleetStore(fleetStore)
  const { seen, markSeen } = useSeenMap()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (typeof globalThis.setInterval !== 'function') return undefined
    const timer = globalThis.setInterval(() => setNow(Date.now()), 15_000)
    return () => globalThis.clearInterval?.(timer)
  }, [])
  const panes = state?.panes ?? []
  const { needs, unread } = useMemo(() => {
    const sorted = sortByAttention(panes.filter((pane) => pane && pane.agent !== null), { now, seen })
    return {
      needs: sorted.filter((pane) => needsYou(pane)),
      unread: sorted.filter((pane) => !needsYou(pane) && isUnread(pane, seen)),
    }
  }, [panes, now, seen])

  const view = (pane) => {
    if (pane.status === 'done' && Number.isFinite(pane.completionSeq) && pane.completionSeq > 0) markSeen(pane.id, pane.completionSeq)
    onViewPane?.(pane.id)
  }

  const connected = state?.health?.connected !== false
  return (
    <div className="dsh-fleet-root fl-inbox" data-fleet-inbox="">
      <header className="fl-inbox-head">
        <strong>Agent 收件箱</strong>
        <span className="fl-inbox-count">{needs.length > 0 ? `${needs.length} 个需要你` : '没有待处理'}</span>
        {typeof onOpenFleet === 'function' && (
          <button type="button" className="fl-vbtn fl-vbtn--ghost" data-inbox-action="open-fleet" onClick={onOpenFleet}>打开舰队</button>
        )}
      </header>
      <div className="fl-inbox-list">
        {state === null && <div className="fl-viewport-empty"><span>正在连接 Agent 舰队…</span></div>}
        {state !== null && !connected && panes.length === 0 && (
          <div className="fl-viewport-empty"><strong>herdr 未连接</strong><span>{state.health?.error || '启动 herdr 后，这里会出现需要你处理的 Agent。'}</span></div>
        )}
        {needs.map((pane) => (
          <InboxItem key={pane.id} pane={pane} transport={store.transport} seen={seen} now={now} onView={view} />
        ))}
        {unread.length > 0 && <div className="fl-inbox-section">刚完成</div>}
        {unread.map((pane) => (
          <InboxItem key={pane.id} pane={pane} transport={store.transport} seen={seen} now={now} onView={view} />
        ))}
        {state !== null && connected && needs.length === 0 && unread.length === 0 && (
          <div className="fl-viewport-empty">
            <strong>现在没有需要你处理的 Agent</strong>
            <span>有 Agent 等你审批或刚完成任务时，会出现在这里。</span>
          </div>
        )}
      </div>
    </div>
  )
}

export function FleetInboxTitle() {
  const { state } = useFleetStore()
  const { seen } = useSeenMap()
  const count = useMemo(() => summarizeAttention({ panes: state?.panes ?? [], seen }).needsYou, [state, seen])
  return (
    <span className="dsh-fleet-tab-title" data-dsh-fleet-tab-title="">
      <span>Agent 收件箱</span>
      {count > 0 && <span className="fl-inbox-badge">{count}</span>}
    </span>
  )
}

/** Conversation-header chip: rendered only while an agent needs you. */
export function FleetNeedsYouChip({ onOpenInbox }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const { state } = useFleetStore()
  const { seen } = useSeenMap()
  const count = useMemo(() => summarizeAttention({ panes: state?.panes ?? [], seen }).needsYou, [state, seen])
  if (count <= 0) return null
  return (
    <button
      type="button"
      className="dsh-fleet-root fl-needs-chip"
      data-fleet-needs-chip=""
      title="打开 Agent 收件箱"
      onClick={() => onOpenInbox?.()}
    >
      <span className="fl-needs-chip-dot" aria-hidden="true" />
      {count} 个 Agent 需要你
    </button>
  )
}
