/**
 * V19 Global Fleet Status Tray (`全局状态托盘`) & Alert Pill for DSH's native chat bar.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getPortalRoot } from '../ui/primitives/portal-root.jsx'
import { isStalled, isUnread, sortByAttention } from '../../shared/fleet/attention.js'
import {
  findBridgeSessionIdByPaneId,
  requestBridgeOpenSession,
} from '../bridge/fleet-bridge-store.js'
import { useFleetStore } from './store-client.js'
import { ensureFleetStyles } from './styles.js'
import {
  IconActivity,
  IconCheck,
  IconClose,
  IconExternal,
  IconNetwork,
  IconPanelRight,
  IconShieldAlert,
  IconStop,
  IconWorkflow,
} from './icons.jsx'

const ENGINE_FILTERS = Object.freeze([
  { id: 'all', label: '全部' },
  { id: 'dsh', label: 'DSH' },
  { id: 'acp', label: 'ACP' },
  { id: 'herdr', label: 'Herdr' },
])

export const STATUS_TRAY_OPEN_EVENT = 'dsh-fleet:open-status-tray'

function resolveEngineInfo(pane) {
  const id = String(pane?.id || '')
  const rt = String(pane?.runtime || '').toLowerCase()
  const kind = String(pane?.agent?.kind || '').toLowerCase()
  if (rt === 'dsh-subagent' || kind === 'dsh-subagent') return { group: 'dsh', badge: 'Sub', tone: 'fl-team-cy', isHerdr: false }
  if (rt === 'dsh-native' || id.startsWith('dsh:') || kind === 'dsh') {
    return { group: 'dsh', badge: pane?.parentSessionId ? 'Sub' : 'DSH', tone: pane?.parentSessionId ? 'fl-team-cy' : 'fl-team-ac', isHerdr: false }
  }
  if (rt === 'acp' || id.startsWith('acp:') || pane?.provider === 'acp' || pane?.engine === 'acp') {
    return { group: 'acp', badge: 'ACP', tone: 'fl-team-tl', isHerdr: false }
  }
  if (id.startsWith('bot:') || pane?.workspaceId === 'bots') return { group: 'herdr', badge: 'Bot', tone: 'fl-team-ok', isHerdr: false }
  return { group: 'herdr', badge: 'Herdr', tone: 'fl-team-ok', isHerdr: true }
}

function isPanePendingElicitation(pane) {
  if (!pane) return false
  const elicit = pane.pendingElicitation ?? pane.runtime?.pendingElicitation ?? null
  return Boolean(elicit && typeof elicit === 'object')
}

function isPanePendingApproval(pane) {
  if (!pane) return false
  if (isPanePendingElicitation(pane)) return false
  return pane.status === 'blocked'
    || (Array.isArray(pane.pendingApprovals) && pane.pendingApprovals.length > 0)
    || Boolean(pane.pendingPermission && typeof pane.pendingPermission === 'object')
}

function planProgressOf(pane) {
  const entries = Array.isArray(pane?.plan?.entries)
    ? pane.plan.entries
    : (Array.isArray(pane?.runtime?.plan?.entries) ? pane.runtime.plan.entries : [])
  if (entries.length === 0) return null
  const done = entries.filter((e) => String(e?.status || '').toLowerCase() === 'completed').length
  return { done, total: entries.length }
}

function approvalReason(pane) {
  const first = Array.isArray(pane?.pendingApprovals) ? pane.pendingApprovals[0] : null
  if (first) return first.summary || first.title || first.command || first.tool || first.reason || '等待审批确认'
  const perm = pane?.pendingPermission
  if (perm && typeof perm === 'object') return perm.summary || perm.title || perm.command || '等待 ACP 权限确认'
  return pane?.summary || '等待确认当前操作'
}

function elicitationPromptOf(pane) {
  const elicit = pane?.pendingElicitation ?? pane?.runtime?.pendingElicitation ?? null
  if (!elicit || typeof elicit !== 'object') return '等待补充输入'
  return elicit.message || elicit.prompt || elicit.title || '等待补充回答'
}

function paneDisplayName(pane) {
  const id = String(pane?.id || '')
  const rawName = String(pane?.agent?.name || '').trim()
  const title = String(pane?.title || '').trim()
  const isDsh = id.startsWith('dsh:') || pane?.runtime === 'dsh-native' || pane?.runtime === 'dsh-subagent'
  if (isDsh && title && !/^DSH session-?$/i.test(title)) return title
  if (rawName && !/^session-[0-9a-f-]{8,}/i.test(rawName)) return rawName
  return title || pane?.agent?.display || rawName || id || 'agent'
}

function dotClassForPane(pane, seen, now) {
  if (!pane) return 'dsh-fleet-dot--idle'
  if (isPanePendingApproval(pane)) return 'dsh-fleet-dot--blocked'
  if (isUnread(pane, seen)) return 'dsh-fleet-dot--success'
  if (pane.stalled || isStalled(pane, now)) return 'dsh-fleet-dot--error'
  if (pane.status === 'working' || pane.status === 'running') return 'dsh-fleet-dot--working'
  if (pane.status === 'done') return 'dsh-fleet-dot--success'
  return 'dsh-fleet-dot--idle'
}

function buildInlineAct(pane, kind) {
  const paneId = String(pane?.id || '')
  const revision = typeof pane?.revision === 'number' && Number.isFinite(pane.revision) ? pane.revision : 0
  if (kind === 'interrupt') return { transport: 'act', req: { pane: paneId, verb: 'interrupt' } }
  const allow = kind === 'approve'
  const engine = resolveEngineInfo(pane)
  if (engine.group === 'acp') {
    const reqId = pane?.pendingPermission?.requestId ?? null
    return {
      transport: reqId ? 'acp' : 'act',
      paneId,
      requestId: reqId,
      decision: allow ? 'allow_once' : 'reject_once',
      req: { pane: paneId, verb: 'answer', text: allow ? 'y' : 'n', enter: true, decision: allow ? 'allow_once' : 'reject_once', requestId: reqId, expectRevision: revision },
    }
  }
  if (engine.group === 'dsh') {
    const approvalId = Array.isArray(pane?.pendingApprovals) ? (pane.pendingApprovals[0]?.id ?? null) : null
    return { transport: 'act', req: { pane: paneId, verb: 'answer', text: allow ? 'y' : 'n', approve: allow, approvalId, expectRevision: revision } }
  }
  return { transport: 'act', req: { pane: paneId, verb: 'keys', keys: [allow ? 'y' : 'n'], expectRevision: revision } }
}

export function FleetStatusTray({
  inputActions,
  useInput,
  onOpenMain,
  onOpenPane,
  onOpenNativeChat,
  onJumpNext,
  onAct,
}) {
  useEffect(() => { ensureFleetStyles() }, [])
  const draft = useInput ? useInput((s) => s.draft) : ''
  const phase = useInput ? useInput((s) => s.phase) : 'plain'
  const { state, seen, store } = useFleetStore()

  const [open, setOpen] = useState(false)
  const [engineFilter, setEngineFilter] = useState('all')
  const [coords, setCoords] = useState({ left: 16, bottom: 80 })
  const [busyId, setBusyId] = useState(null)
  const [actionNote, setActionNote] = useState('')
  const btnRef = useRef(null)
  const popoverRef = useRef(null)

  const now = Date.now()
  const allAgents = useMemo(
    () => sortByAttention((state?.panes ?? []).filter((p) => p && p.agent !== null), { now, seen }),
    [state, seen],
  )

  const stats = useMemo(() => {
    let blocked = 0; let elicitations = 0; let stalled = 0; let unread = 0; let working = 0
    const pendingList = []
    const elicitationList = []
    for (const pane of allAgents) {
      if (isPanePendingElicitation(pane)) { elicitations += 1; elicitationList.push(pane) }
      else if (isPanePendingApproval(pane)) { blocked += 1; pendingList.push(pane) }
      if (pane.stalled || isStalled(pane, now)) stalled += 1
      if (isUnread(pane, seen)) unread += 1
      if (pane.status === 'working' || pane.status === 'running') working += 1
    }
    const conflicts = (Array.isArray(state?.conflicts) ? state.conflicts.length : 0)
      + (Array.isArray(state?.writeScopeConflicts) ? state.writeScopeConflicts.length : 0)
    return { blocked, elicitations, stalled, unread, working, conflicts, total: allAgents.length, pendingList, elicitationList }
  }, [allAgents, seen, state])

  const filteredAgents = useMemo(
    () => (engineFilter === 'all' ? allAgents : allAgents.filter((p) => resolveEngineInfo(p).group === engineFilter)),
    [allAgents, engineFilter],
  )

  const updatePosition = useCallback(() => {
    const el = btnRef.current
    if (!el || typeof window === 'undefined') return
    const rect = el.getBoundingClientRect()
    setCoords({
      left: Math.max(12, Math.min(rect.left, window.innerWidth - 372)),
      bottom: Math.max(12, window.innerHeight - rect.top + 8),
    })
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onExternalOpen = () => setOpen(true)
    window.addEventListener(STATUS_TRAY_OPEN_EVENT, onExternalOpen)
    return () => window.removeEventListener(STATUS_TRAY_OPEN_EVENT, onExternalOpen)
  }, [])

  useEffect(() => {
    if (!open) return undefined
    updatePosition()
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    const onPointerDown = (e) => {
      if (btnRef.current?.contains(e.target) || popoverRef.current?.contains(e.target)) return
      setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('resize', updatePosition)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('resize', updatePosition)
    }
  }, [open, updatePosition])

  if (phase !== 'plain') return null

  let triggerLabel = stats.working > 0 ? `舰队 · ${stats.working} 活跃` : '舰队 · 待命'
  let triggerTone = ''
  let dotCls = stats.working > 0 ? 'dsh-fleet-dot--working' : 'dsh-fleet-dot--idle'
  if (stats.blocked > 0) {
    triggerLabel = `${stats.blocked} 待审批`
    triggerTone = ' dsh-fleet-composer-chip--blocked'
    dotCls = 'dsh-fleet-dot--blocked'
  } else if (stats.elicitations > 0) {
    triggerLabel = `${stats.elicitations} 待回答`
    triggerTone = ' dsh-fleet-composer-chip--blocked'
    dotCls = 'dsh-fleet-dot--blocked'
  } else if (stats.stalled > 0 || stats.conflicts > 0) {
    triggerLabel = stats.stalled > 0 ? `${stats.stalled} 卡顿` : `${stats.conflicts} 冲突`
    triggerTone = ' fl-team-er'
    dotCls = 'dsh-fleet-dot--error'
  } else if (stats.unread > 0) {
    triggerLabel = `${stats.unread} 已完成`
    triggerTone = ' fl-team-ok'
    dotCls = 'dsh-fleet-dot--success'
  }

  function insertBotCommand(pane) {
    const target = pane?.agent?.name || pane?.id
    if (!target) return
    const prefix = `/bot ${target} `
    try {
      if (typeof draft === 'string' && draft.trim().length === 0) inputActions?.setDraft?.(prefix)
      else if (typeof inputActions?.insertText === 'function') inputActions.insertText(` ${prefix}`, inputActions.captureInsertion?.())
      else inputActions?.setDraft?.(`${draft ?? ''} ${prefix}`.trimStart())
    } catch { /* ignore */ }
    setOpen(false)
  }

  function handleOpenNative(pane) {
    setOpen(false)
    if (typeof onOpenNativeChat === 'function') { onOpenNativeChat(pane); return }
    const sid = pane?.sessionId || pane?.agent?.session?.sessionId || findBridgeSessionIdByPaneId(pane?.id)
    if (sid && requestBridgeOpenSession(sid)) return
    if (typeof onOpenPane === 'function' && pane?.id) { onOpenPane(pane.id); return }
    onOpenMain?.('monitor', pane?.id)
  }

  async function handleInlineDecision(pane, kind) {
    if (!pane?.id || busyId) return
    setBusyId(`${pane.id}:${kind}`)
    setActionNote('')
    try {
      const plan = buildInlineAct(pane, kind)
      if (typeof onAct === 'function') await onAct(plan.req)
      else if (plan.transport === 'acp' && plan.requestId && typeof store?.transport?.resolveAcpPermission === 'function') {
        await store.transport.resolveAcpPermission(plan.paneId, plan.requestId, plan.decision)
      } else if (typeof store?.transport?.act === 'function') {
        await store.transport.act(plan.req)
      }
      setActionNote(`${kind === 'approve' ? '已批准' : kind === 'reject' ? '已拒绝' : '已中断'} ${paneDisplayName(pane)}`)
      void store?.refresh?.()
    } catch {
      setActionNote('操作发送失败')
    } finally {
      setBusyId(null)
      setTimeout(() => setActionNote(''), 2400)
    }
  }

  function jumpToMain(view) {
    setOpen(false)
    if (typeof onOpenMain === 'function') onOpenMain(view)
    else if (typeof onJumpNext === 'function') onJumpNext()
  }

  const portalTarget = typeof document !== 'undefined' ? getPortalRoot() : null
  const canInsertBot = Boolean(inputActions && (typeof inputActions.setDraft === 'function' || typeof inputActions.insertText === 'function'))

  return (
    <span className="dsh-fleet-composer-wrap">
      <button
        ref={btnRef}
        type="button"
        className={`dsh-fleet-composer-chip fl-tray-trg${triggerTone}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="打开 Agent 舰队全局状态托盘"
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`dsh-fleet-dot ${dotCls}`} />
        <span className="dsh-fleet-num">{triggerLabel}</span>
      </button>

      {open && portalTarget && createPortal(
        <div
          ref={popoverRef}
          className="fl-tray-pop fl-team-c"
          data-fleet-status-tray="open"
          role="dialog"
          aria-label="Agent 舰队全局托盘"
          style={{ left: `${coords.left}px`, bottom: `${coords.bottom}px` }}
        >
          <header className="fl-team-c">
            <div className="fl-team-b">
              <strong>Agent 舰队全局托盘</strong>
              <span className="fl-team-d dsh-fleet-num">
                {state?.health?.connected === false ? '未连接' : `${stats.working} 活跃 · ${stats.total} 在线`}
              </span>
            </div>
            <div className="fl-team-r" role="tablist" aria-label="按引擎筛选">
              {ENGINE_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={engineFilter === f.id}
                  className={`fl-tray-flt${engineFilter === f.id ? ' is-active' : ''}`}
                  onClick={() => setEngineFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </header>

          {actionNote && <div className="fl-team-note fl-team-ac" role="status">{actionNote}</div>}

          {stats.pendingList.length > 0 && (
            <section className="fl-tray-apprs fl-team-c" aria-label="待审批与告警">
              <strong className="fl-team-r fl-team-wn" style={{ background: 'none', fontSize: '11px' }}>
                <IconShieldAlert size={12} />
                <span>待审批处理 ({stats.pendingList.length})</span>
              </strong>
              {stats.pendingList.slice(0, 4).map((pane) => {
                const eng = resolveEngineInfo(pane)
                const isBusy = busyId?.startsWith(`${pane.id}:`)
                return (
                  <div key={pane.id} className="fl-tray-appr fl-team-c">
                    <div className="fl-team-r">
                      <strong className="fl-team-t">{paneDisplayName(pane)}</strong>
                      <span className={`fl-team-tag ${eng.tone}`}>{eng.badge}</span>
                    </div>
                    <div className="fl-team-m fl-team-t">{approvalReason(pane)}</div>
                    <div className="fl-team-r">
                      <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary" disabled={Boolean(isBusy)} onClick={() => void handleInlineDecision(pane, 'approve')}>
                        <IconCheck size={11} /><span>批准</span>
                      </button>
                      <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" disabled={Boolean(isBusy)} onClick={() => void handleInlineDecision(pane, 'reject')}>
                        <IconClose size={11} /><span>拒绝</span>
                      </button>
                      <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--danger" disabled={Boolean(isBusy)} onClick={() => void handleInlineDecision(pane, 'interrupt')}>
                        <IconStop size={11} /><span>中断</span>
                      </button>
                    </div>
                  </div>
                )
              })}
            </section>
          )}

          {stats.elicitationList.length > 0 && (
            <section className="fl-tray-apprs fl-team-c" aria-label="ACP 待回答问题" data-fleet-tray-elicitations="true">
              <strong className="fl-team-r fl-team-ac" style={{ background: 'none', fontSize: '11px' }}>
                <IconShieldAlert size={12} />
                <span>待回答问题 ({stats.elicitationList.length})</span>
              </strong>
              {stats.elicitationList.slice(0, 3).map((pane) => {
                const eng = resolveEngineInfo(pane)
                return (
                  <div key={pane.id} className="fl-tray-appr fl-team-c">
                    <div className="fl-team-r">
                      <strong className="fl-team-t">{paneDisplayName(pane)}</strong>
                      <span className={`fl-team-tag ${eng.tone}`}>{eng.badge}</span>
                    </div>
                    <div className="fl-team-m fl-team-t">{elicitationPromptOf(pane)}</div>
                    <div className="fl-team-r">
                      <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary" onClick={() => handleOpenNative(pane)}>
                        <IconExternal size={11} /><span>去回答</span>
                      </button>
                    </div>
                  </div>
                )
              })}
            </section>
          )}

          <div className="fl-tray-list fl-team-c" role="list">
            {filteredAgents.length === 0 ? (
              <div className="fl-team-d fl-team-e">当前筛选下暂无在线 Agent。可通过下方入口打开舰队大盘或编队管理。</div>
            ) : filteredAgents.slice(0, 10).map((pane) => {
              const eng = resolveEngineInfo(pane)
              const planProg = planProgressOf(pane)
              return (
                <div key={pane.id} className="fl-tray-row fl-team-r" role="listitem">
                  <button type="button" className="fl-tray-rbtn" title={`切换原生对话：${paneDisplayName(pane)}`} onClick={() => handleOpenNative(pane)}>
                    <span className={`dsh-fleet-dot ${dotClassForPane(pane, seen, now)}`} />
                    <span className="fl-team-c fl-team-f1">
                      <span className="fl-team-r">
                        <strong className="fl-team-t">{paneDisplayName(pane)}</strong>
                        <span className={`fl-team-tag ${eng.tone}`}>{eng.badge}</span>
                        {planProg && (
                          <span className="fl-team-tag fl-team-ac" data-fleet-tray-plan="true">{`计划 ${planProg.done}/${planProg.total}`}</span>
                        )}
                      </span>
                      {pane.summary && <span className="fl-team-d fl-team-t">{pane.summary}</span>}
                    </span>
                  </button>

                  <div className="fl-team-r">
                    {canInsertBot && (
                      <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" title={`向草稿插入 /bot ${pane.agent?.name || pane.id}`} onClick={() => insertBotCommand(pane)}>/bot</button>
                    )}
                    {eng.isHerdr && typeof onOpenPane === 'function' && (
                      <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" title="在右侧栏打开" onClick={() => { setOpen(false); onOpenPane(pane.id) }}>
                        <IconPanelRight size={11} /><span>钉右栏</span>
                      </button>
                    )}
                    {!canInsertBot && (!eng.isHerdr || typeof onOpenPane !== 'function') && (
                      <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" title="切换原生对话" onClick={() => handleOpenNative(pane)}>
                        <IconExternal size={11} />
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>

          <footer>
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => jumpToMain('monitor')}>
              <IconActivity size={12} /><span>监控大盘</span>
            </button>
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => jumpToMain('topology')}>
              <IconWorkflow size={12} /><span>拓扑结构</span>
            </button>
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => jumpToMain('teams')}>
              <IconNetwork size={12} /><span>编队管理</span>
            </button>
          </footer>
        </div>,
        portalTarget,
      )}
    </span>
  )
}

export function FleetTrayAlert({ useInput, onJumpNext, onOpenTray }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const phase = useInput ? useInput((s) => s.phase) : 'plain'
  const { state, summary } = useFleetStore()
  if (phase !== 'plain') return null

  const panes = (state?.panes ?? []).filter((p) => p && p.agent !== null)
  const elicitations = panes.filter((p) => isPanePendingElicitation(p)).length
  const blocked = panes.filter((p) => isPanePendingApproval(p)).length || (elicitations === 0 ? summary.blocked : 0)

  // Right-side composer alert is strictly reserved for urgent human-actionable approvals/elicitations
  // so it never duplicates the left-side Global Status Tray pill for stalled/unread counts.
  if (blocked === 0 && elicitations === 0) return null

  const mode = blocked > 0 ? 'blocked' : 'elicitation'
  const text = mode === 'blocked' ? `${blocked} 待审批` : `${elicitations} 待回答`
  const cls = 'dsh-fleet-composer-alert--blocked'
  const dot = 'dsh-fleet-dot--blocked'

  function handleClick() {
    if (typeof onOpenTray === 'function') { onOpenTray(); return }
    if (typeof onJumpNext === 'function') { onJumpNext(); return }
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(STATUS_TRAY_OPEN_EVENT))
    }
  }

  return (
    <button type="button" className={`dsh-fleet-composer-alert dsh-fleet-num ${cls}`} title={mode === 'blocked' ? '点击处理待审批 Agent' : '点击回答 ACP 问题'} onClick={handleClick}>
      <span className={`dsh-fleet-dot ${dot}`} />
      <span>{text}</span>
    </button>
  )
}

export default FleetStatusTray
