/**
 * Right Sidebar Pane, Tab Title, and Guide Launchpad Card for Fleet:
 *  - `FleetPaneView`: single-column compact Agent/Bot viewer (`dsh-resource://fleet/pane/<paneId>`),
 *    tailored for narrow 360px–520px right sidebar panes instead of cramping the 3-pane Control Room.
 *  - `FleetPaneTitle`: 6px 4-state status dot + truncated name (<= 18 chars) + readonly/bot badge.
 *  - `FleetGuideCard`: real `sidebar.right.tab.guide.entry` card that opens the most urgent pane
 *    or jumps straight to the full Agent 舰队 main page.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isStalled, isUnread, sortByAttention } from '../../lib/fleet/attention.js'
import { IconEye } from './icons.jsx'
import { paneDisplayTitle } from './hover-card.jsx'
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
}) {
  useEffect(() => { ensureFleetStyles() }, [])
  const { state, seen, store } = useFleetStore()
  const transport = store.transport

  const [activeTab, setActiveTab] = useState('transcript')
  const [framesData, setFramesData] = useState(null)
  const [framesLoading, setFramesLoading] = useState(false)
  const [screenData, setScreenData] = useState(null)
  const [screenLoading, setScreenLoading] = useState(false)
  const [toast, setToast] = useState(null)
  const lastFetchedRef = useRef({ paneId: null, revision: null, cursorEnd: null })

  const panes = state?.panes ?? []
  const pane = useMemo(() => panes.find((p) => p.id === paneId) ?? null, [panes, paneId])

  useEffect(() => {
    if (pane?.status === 'done' && pane.completionSeq > 0) {
      store.markSeen(pane.id, pane.completionSeq)
    }
  }, [pane?.id, pane?.status, pane?.completionSeq, store])

  useEffect(() => {
    if (!pane) return
    let cancelled = false
    const samePane = lastFetchedRef.current.paneId === pane.id
    const sameRev = samePane && lastFetchedRef.current.revision === pane.revision
    if (sameRev) return undefined

    const afterCursor = samePane ? lastFetchedRef.current.cursorEnd : undefined
    setFramesLoading(true)
    transport.getFrames(pane.id, afterCursor ? { after: afterCursor } : { limit: 80 })
      .then((res) => {
        if (cancelled) return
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
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setFramesLoading(false) })

    return () => { cancelled = true }
  }, [pane?.id, pane?.revision, transport])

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
      if (pane.agent !== null && pane.status !== 'offline') void refreshScreen()
      return undefined
    }
    void refreshScreen()
    const timer = setInterval(() => { void refreshScreen() }, 3000)
    return () => clearInterval(timer)
  }, [pane?.id, pane?.revision, pane?.status, Boolean(pane?.agent), activeTab, framesData?.source, refreshScreen])

  const handleLoadEarlier = useCallback(async () => {
    if (!pane || !framesData?.cursor?.start || framesLoading) return
    setFramesLoading(true)
    try {
      const res = await transport.getFrames(pane.id, { before: framesData.cursor.start, limit: 80 })
      setFramesData((prev) => ({
        ...res,
        frames: mergeFrames(prev?.frames ?? [], res.frames ?? [], { prepend: true }),
        cursor: {
          start: res.cursor?.start ?? prev?.cursor?.start ?? null,
          end: prev?.cursor?.end ?? res.cursor?.end ?? null,
        },
      }))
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
    } else {
      globalThis.navigator?.clipboard?.writeText(contextText).catch(() => {})
    }
  }, [onHandoffContinue])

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
          <span>{state?.health?.connected === false ? (state.health.error || 'herdr 当前未连接') : `面板 ${paneId} 可能已关闭或尚未上线。`}</span>
          {typeof onOpenMain === 'function' && (
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--primary" onClick={onOpenMain}>
              前往 Agent 舰队主页面
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="dsh-fleet-root dsh-fleet-pane-compact">
      {toast && (
        <div className={`dsh-fleet-toast dsh-fleet-toast--${toast.kind}`} role="status">
          <span>{toast.text}</span>
          <div className="dsh-fleet-toast-actions">
            {toast.targetPaneId && typeof onOpenPane === 'function' && (
              <button
                type="button"
                className="dsh-fleet-btn dsh-fleet-btn--sm"
                onClick={() => {
                  onOpenPane(toast.targetPaneId)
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
        now={Date.now()}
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
        onRenamePane={onRenamePane || (typeof transport?.renamePane === 'function' ? (id, title) => transport.renamePane(id, title) : null)}
        inspectorOpen={false}
        onToggleInspector={null}
        compact={true}
        onOpenMain={onOpenMain}
        onOpenOfficialTerminal={onOpenOfficialTerminal}
        onOpenSshTerminal={onOpenSshTerminal}
        transport={transport}
        baseUrl={(transport?.baseUrl || '').replace(/\/plugin\/fleet\/?$/, '')}
      />
    </div>
  )
}

export function FleetGuideCard({ onOpenMain, onOpenPane }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const { state, seen, summary } = useFleetStore()

  const topAgent = useMemo(() => {
    const agents = (state?.panes ?? []).filter((p) => p?.agent !== null)
    if (agents.length === 0) return null
    return sortByAttention(agents, { now: Date.now(), seen })[0] ?? null
  }, [state, seen])

  const subtitle = summary.blocked > 0
    ? `${summary.blocked} 个等审批 · ${summary.agents} 个在线`
    : summary.agents > 0
      ? `${summary.working} 运行中 · 共 ${summary.agents} 个 Agent/Bot`
      : '打开全宽 Agent 舰队指挥部（派活 / 审批 / 终端 / 外部 Bots）'

  return (
    <div className="dsh-fleet-guide-card">
      <button
        type="button"
        className="dsh-fleet-guide-main"
        onClick={() => (topAgent && typeof onOpenPane === 'function' ? onOpenPane(topAgent.id) : onOpenMain?.())}
      >
        <span className="dsh-fleet-guide-head">
          <span className={`dsh-fleet-dot ${summary.blocked > 0 ? 'dsh-fleet-dot--blocked' : summary.working > 0 ? 'dsh-fleet-dot--working' : 'dsh-fleet-dot--idle'}`} />
          <strong>Agent 舰队</strong>
        </span>
        <span className="dsh-fleet-guide-desc dsh-fleet-num">{subtitle}</span>
      </button>
      <div className="dsh-fleet-guide-actions">
        <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => onOpenMain?.()}>
          全屏指挥部
        </button>
        {topAgent && typeof onOpenPane === 'function' && (
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
            onClick={() => onOpenPane(topAgent.id)}
          >
            钉选 {clipTitle(topAgent.agent?.name || topAgent.id, 10)}
          </button>
        )}
      </div>
    </div>
  )
}
