/**
 * DSH Composer extensions:
 *  - `FleetComposerChip` (`conversation.input.left`): compact "@Bot · 舰队" target selector
 *    with a `document.body` Portal glass popover (per DSH slot-catalog docked composer rules).
 *  - `FleetComposerAlert` (`conversation.input.right`): subtle pulse pill shown only when an
 *    agent is `blocked` (needs approval) or `unread` (just finished).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getPortalRoot } from '../ui/primitives/portal-root.jsx'
import { isStalled, isUnread, sortByAttention } from '../../shared/fleet/attention.js'
import { useFleetStore } from './store-client.js'
import { ensureFleetStyles } from './styles.js'

function dotClassForPane(pane, seen, now) {
  if (!pane) return 'dsh-fleet-dot--idle'
  if (pane.status === 'blocked') return 'dsh-fleet-dot--blocked'
  if (isUnread(pane, seen)) return 'dsh-fleet-dot--success'
  if (isStalled(pane, now)) return 'dsh-fleet-dot--error'
  if (pane.status === 'working') return 'dsh-fleet-dot--working'
  if (pane.status === 'done') return 'dsh-fleet-dot--success'
  return 'dsh-fleet-dot--idle'
}

function paneDisplayName(pane) {
  return pane?.agent?.name || pane?.agent?.display || pane?.title || pane?.id || 'agent'
}

export function FleetComposerChip({ inputActions, useInput, onOpenMain, onOpenPane }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const draft = useInput ? useInput((s) => s.draft) : ''
  const phase = useInput ? useInput((s) => s.phase) : 'plain'
  const { state, seen, summary } = useFleetStore()

  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState({ left: 16, bottom: 80 })
  const btnRef = useRef(null)
  const popoverRef = useRef(null)

  const agents = useMemo(() => {
    const list = (state?.panes ?? []).filter((p) => p?.agent !== null)
    return sortByAttention(list, { now: Date.now(), seen })
  }, [state, seen])

  const updatePosition = useCallback(() => {
    const el = btnRef.current
    if (!el || typeof window === 'undefined') return
    const rect = el.getBoundingClientRect()
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - 332))
    const bottom = Math.max(12, window.innerHeight - rect.top + 8)
    setCoords({ left, bottom })
  }, [])

  useEffect(() => {
    if (!open) return undefined
    updatePosition()
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false)
    }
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

  const { blocked, unread, working, agents: agentCount } = summary
  let label = '@Bot · 舰队'
  let dotCls = 'dsh-fleet-dot--idle'
  if (blocked > 0) {
    label = `${blocked} 等审批`
    dotCls = 'dsh-fleet-dot--blocked'
  } else if (unread > 0) {
    label = `${unread} 已完成`
    dotCls = 'dsh-fleet-dot--success'
  } else if (working > 0) {
    label = `舰队 · ${working} 运行中`
    dotCls = 'dsh-fleet-dot--working'
  } else if (agentCount > 0) {
    label = `@Bot (${agentCount})`
  }

  function insertBotCommand(pane) {
    const target = pane?.agent?.name || pane?.id
    if (!target) return
    const prefix = `/bot ${target} `
    try {
      if (typeof draft === 'string' && draft.trim().length === 0) {
        inputActions?.setDraft?.(prefix)
      } else if (typeof inputActions?.insertText === 'function') {
        inputActions.insertText(` ${prefix}`, inputActions.captureInsertion?.())
      } else {
        inputActions?.setDraft?.(`${draft ?? ''} ${prefix}`.trimStart())
      }
    } catch { /* ignore if draft locked */ }
    setOpen(false)
  }

  const now = Date.now()
  const portalTarget = typeof document !== 'undefined' ? getPortalRoot() : null

  return (
    <span className="dsh-fleet-composer-wrap">
      <button
        ref={btnRef}
        type="button"
        className={`dsh-fleet-composer-chip ${blocked > 0 ? 'dsh-fleet-composer-chip--blocked' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="选择 Agent / Bot 派活或查看审批"
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`dsh-fleet-dot ${dotCls}`} />
        <span className="dsh-fleet-num">{label}</span>
      </button>

      {open && portalTarget && createPortal(
        <div
          ref={popoverRef}
          className="dsh-fleet-popover"
          role="dialog"
          aria-label="选择 Agent 或 Bot"
          style={{ left: `${coords.left}px`, bottom: `${coords.bottom}px` }}
        >
          <div className="dsh-fleet-popover-head">
            <strong>Agent 舰队</strong>
            <span className="dsh-fleet-popover-meta dsh-fleet-num">
              {agentCount > 0 ? `${agentCount} 在线` : state?.health?.connected === false ? '未连接' : '暂无在线'}
            </span>
          </div>

          <div className="dsh-fleet-popover-list" role="listbox">
            {agents.length === 0 ? (
              <div className="dsh-fleet-popover-empty">
                当前没有运行中的 Agent 或外部 Bot。点击下方打开舰队指挥部派活或接入 Bot。
              </div>
            ) : (
              agents.slice(0, 8).map((pane) => {
                const isBot = pane.id.startsWith('bot:') || pane.workspaceId === 'bots'
                return (
                  <div key={pane.id} className="dsh-fleet-popover-row">
                    <button
                      type="button"
                      className="dsh-fleet-popover-item"
                      onClick={() => insertBotCommand(pane)}
                      title={`插入 /bot ${pane.agent?.name || pane.id}`}
                    >
                      <span className={`dsh-fleet-dot ${dotClassForPane(pane, seen, now)}`} />
                      <span className="dsh-fleet-popover-item-main">
                        <span className="dsh-fleet-popover-item-title">
                          {paneDisplayName(pane)}
                          <span className="dsh-fleet-popover-tag">{isBot ? 'Bot' : (pane.agent?.kind || 'agent')}</span>
                        </span>
                        {pane.summary && (
                          <span className="dsh-fleet-popover-item-sub">{pane.summary}</span>
                        )}
                      </span>
                    </button>
                    {pane.status === 'blocked' && typeof onOpenPane === 'function' ? (
                      <button
                        type="button"
                        className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
                        onClick={() => {
                          setOpen(false)
                          onOpenPane(pane.id)
                        }}
                      >
                        去审批
                      </button>
                    ) : typeof onOpenPane === 'function' ? (
                      <button
                        type="button"
                        className="dsh-fleet-btn dsh-fleet-btn--sm"
                        title="在右栏 Pane 打开"
                        onClick={() => {
                          setOpen(false)
                          onOpenPane(pane.id)
                        }}
                      >
                        钉右栏
                      </button>
                    ) : null}
                  </div>
                )
              })
            )}
          </div>

          <div className="dsh-fleet-popover-foot">
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => {
                setOpen(false)
                onOpenMain?.()
              }}
            >
              打开 Agent 舰队主页面
            </button>
          </div>
        </div>,
        portalTarget,
      )}
    </span>
  )
}

export function FleetComposerAlert({ useInput, onJumpNext }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const phase = useInput ? useInput((s) => s.phase) : 'plain'
  const { summary } = useFleetStore()
  if (phase !== 'plain') return null
  if (summary.blocked === 0 && summary.unread === 0) return null

  const isBlocked = summary.blocked > 0
  return (
    <button
      type="button"
      className={`dsh-fleet-composer-alert dsh-fleet-num ${isBlocked ? 'dsh-fleet-composer-alert--blocked' : 'dsh-fleet-composer-alert--success'}`}
      title="点击跳到下一个待处理 Agent (⌘⌥A)"
      onClick={() => onJumpNext?.()}
    >
      <span className={`dsh-fleet-dot ${isBlocked ? 'dsh-fleet-dot--blocked' : 'dsh-fleet-dot--success'}`} />
      <span>{isBlocked ? `${summary.blocked} 等你` : `${summary.unread} 就绪`}</span>
    </button>
  )
}
