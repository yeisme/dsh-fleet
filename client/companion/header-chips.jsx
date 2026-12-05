/**
 * Conversation header light companion actions (`conversation.session.header.actions`).
 *
 * STRICT 0-DOM GUARANTEES:
 * - `FleetNeedsYouChip`: renders strictly `null` (0 DOM) when `needsYou === 0`!
 * - `AcpHeaderBadge`: renders strictly `null` (0 DOM) for non-ACP sessions!
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { summarizeAttention } from '../../shared/attention.js'
import { useAcpState } from '../acp/store.js'
import { useHerdrState } from '../herdr/store.js'
import { ensureStyles, IconEngine } from '../ui/primitives.jsx'

export function createHeaderChipComponents({ acpStore, herdrStore, onOpenAttention }) {
  function FleetNeedsYouChip() {
    const snap = useHerdrState(herdrStore)
    useEffect(() => { ensureStyles() }, [])

    const summary = useMemo(
      () => summarizeAttention(snap.agents, snap.seenMap),
      [snap.agents, snap.seenMap],
    )

    // Strictly 0 DOM when no external agent needs user attention
    if (summary.needsYou === 0) return null

    return (
      <button
        type="button"
        className="df-chip df-chip--warn"
        title="查看需要你确认的外部 Agent"
        onClick={() => onOpenAttention?.()}
      >
        <span className="df-status-dot df-status-dot--needs-you" />
        <span>{summary.needsYou} 个外部 Agent 等待你</span>
      </button>
    )
  }

  function AcpHeaderBadge({ sessionId }) {
    const snap = useAcpState(acpStore)
    const [open, setOpen] = useState(false)
    const [pos, setPos] = useState({ top: 0, left: 0 })
    const btnRef = useRef(null)

    useEffect(() => { ensureStyles() }, [])

    useEffect(() => {
      if (!open) return
      const onDown = (ev) => {
        if (!btnRef.current?.contains(ev.target)) setOpen(false)
      }
      window.addEventListener('mousedown', onDown)
      return () => window.removeEventListener('mousedown', onDown)
    }, [open])

    // Strictly 0 DOM for non-ACP conversations or shared sessions currently on DSH Native
    const binding = sessionId ? snap.bindings.get(sessionId) : null
    if (!binding || binding.activeEngine === 'dsh-native') return null

    function toggleMenu() {
      if (open) { setOpen(false); return }
      const rect = btnRef.current?.getBoundingClientRect()
      if (rect) {
        setPos({ top: rect.bottom + 6, left: Math.min(rect.left, window.innerWidth - 220) })
      }
      setOpen(true)
    }

    const suffix = binding.shared
      ? ' · 原地切换'
      : binding.readonly
        ? ' · 只读'
        : binding.resumedVia === 'summary'
          ? ' · 摘要续聊'
          : binding.status === 'disconnected' || binding.status === 'error'
            ? ' · 已断开'
            : ''

    return (
      <>
        <button
          ref={btnRef}
          type="button"
          className="df-chip"
          title={`ACP 引擎：${binding.engineLabel}`}
          onClick={toggleMenu}
        >
          <IconEngine family={binding.family} size={12} />
          <span>{binding.engineLabel}{suffix}</span>
        </button>
        {open && typeof document !== 'undefined' && document.body && createPortal(
          <div className="df-portal df-engine-submenu" style={{ top: pos.top, left: pos.left, width: 204 }} role="menu">
            <div className="df-menu-group">
              {binding.engineLabel} · {binding.shared ? '原地热切' : (binding.resumedVia || 'new')}
            </div>
            {binding.shared ? (
              <button
                type="button"
                role="menuitem"
                className="df-menu-row"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => {
                  setOpen(false)
                  void acpStore.sdk.switchSessionEngine(sessionId, { targetEngine: 'dsh-native' }).then((r) => {
                    if (r?.binding) acpStore.upsertBinding(r.binding)
                  }).catch(() => {})
                }}
              >
                <span className="df-menu-label">切回 DSH 原生</span>
              </button>
            ) : !binding.readonly && (
              <button
                type="button"
                role="menuitem"
                className="df-menu-row"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => {
                  setOpen(false)
                  void acpStore.sdk.reconnectAcpSession(sessionId).then((r) => {
                    if (r?.binding) acpStore.upsertBinding(r.binding)
                  }).catch(() => {})
                }}
              >
                <span className="df-menu-label">重新连接 ACP 引擎</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="df-menu-row"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => {
                setOpen(false)
                acpStore.openHandoffModal({ sessionId, cwd: binding.cwd || '' })
              }}
            >
              <span className="df-menu-label">交接与便携导出…</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="df-menu-row"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => {
                setOpen(false)
                acpStore.openHistoryPicker({ workspaceId: binding.workspaceId, cwd: binding.cwd || '' })
              }}
            >
              <span className="df-menu-label">导入其他历史对话…</span>
            </button>
          </div>,
          document.body,
        )}
      </>
    )
  }

  return { FleetNeedsYouChip, AcpHeaderBadge }
}
