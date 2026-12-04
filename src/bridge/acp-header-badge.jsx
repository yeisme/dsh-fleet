/**
 * AcpSessionHeaderBadge (V26 §3.3) — native conversation-header capsule for ACP sessions.
 *
 * - Non-ACP sessions: strictly returns `null` (0 DOM nodes).
 * - ACP sessions: displays `<AgentGlyph> 引擎 · 续聊等级` (已续接 / 摘要续聊 / 只读), clicking opens an opaque
 *   quick-action popover: 重新连接 (or 续聊), 导入历史对话…, and Git 快照.
 */
import React, { useEffect, useRef, useState } from 'react'
import { AgentGlyph, IconChevronDown, IconHistory, IconRefresh, IconShield } from '../ui/primitives/icons.jsx'
import { ensureFleetStyles } from '../fleet/styles.js'
import {
  isAcpBridgeSession,
  isReadonlyBinding,
  resumeBridgedSession,
  useFleetBinding,
} from './fleet-bridge-store.js'
import { openAcpHistoryPicker } from './acp-history-picker.jsx'

const ENGINE_LABELS = Object.freeze({
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  agy: 'AGY',
  pi: 'Pi',
  acp: 'ACP',
})

export function resolveAcpHeaderMeta(binding) {
  if (!binding) return null
  const kind = String(binding.agentKind || binding.family || 'acp').trim().toLowerCase()
  const engineLabel = ENGINE_LABELS[kind] || (binding.agentName || binding.presetName || 'ACP')
  if (isReadonlyBinding(binding)) {
    return { kind, engineLabel, levelKey: 'readonly', levelLabel: '只读' }
  }
  const rec = binding.recovery && typeof binding.recovery === 'object' ? binding.recovery : null
  const level = String(rec?.level || '').toUpperCase()
  const via = String(rec?.resumedVia || '').toLowerCase()
  if (level === 'L3' || via === 'summary') {
    return { kind, engineLabel, levelKey: 'summary', levelLabel: '摘要续聊' }
  }
  if (level === 'L1A' || level === 'L1B' || level === 'L2' || via === 'session/resume' || via === 'session/load' || binding.origin === 'import') {
    return { kind, engineLabel, levelKey: 'resumed', levelLabel: '已续接' }
  }
  return { kind, engineLabel, levelKey: 'live', levelLabel: 'ACP' }
}

export function AcpSessionHeaderBadge({
  sessionId,
  binding: bindingProp = undefined,
  onReconnect = null,
  onImportHistory = null,
  onCreateCheckpoint = null,
}) {
  const storeBinding = useFleetBinding(sessionId)
  const binding = bindingProp !== undefined ? bindingProp : storeBinding
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const rootRef = useRef(null)

  const isAcp = Boolean(binding && (binding.runtime === 'acp' || isAcpBridgeSession(sessionId)))
  useEffect(() => {
    if (isAcp) ensureFleetStyles()
  }, [isAcp])

  useEffect(() => {
    if (!open) return undefined
    const onDocDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false)
    }
    const onDocKey = (event) => {
      if (event.key === 'Escape') setOpen(false)
    }
    globalThis.document?.addEventListener?.('mousedown', onDocDown)
    globalThis.document?.addEventListener?.('keydown', onDocKey)
    return () => {
      globalThis.document?.removeEventListener?.('mousedown', onDocDown)
      globalThis.document?.removeEventListener?.('keydown', onDocKey)
    }
  }, [open])

  if (!isAcp) return null
  const meta = resolveAcpHeaderMeta(binding)
  if (!meta) return null

  const readonly = meta.levelKey === 'readonly'
  const cwd = binding.cwd || binding.workspacePath || ''

  const runAction = async (fn) => {
    setOpen(false)
    if (typeof fn !== 'function' || busy) return
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }

  const handleReconnect = () => runAction(async () => {
    if (typeof onReconnect === 'function') return onReconnect(binding)
    return resumeBridgedSession(sessionId || binding.sessionId)
  })

  const handleImport = () => {
    setOpen(false)
    if (typeof onImportHistory === 'function') onImportHistory(binding)
    else openAcpHistoryPicker({ workspacePath: cwd })
  }

  const handleCheckpoint = () => runAction(async () => {
    if (typeof onCreateCheckpoint === 'function') return onCreateCheckpoint(binding)
    return null
  })

  return (
    <div ref={rootRef} className="dsh-fleet-root fl-acp-head" data-acp-header-badge="" data-acp-level={meta.levelKey}>
      <button
        type="button"
        className="fl-acp-head-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        title={`${meta.engineLabel} · ${meta.levelLabel}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <AgentGlyph kind={meta.kind} size={13} />
        <span className="fl-acp-head-engine">{meta.engineLabel}</span>
        <span className="fl-acp-head-sep" aria-hidden="true">·</span>
        <span className="fl-acp-head-level" data-level={meta.levelKey}>{meta.levelLabel}</span>
        <IconChevronDown size={11} />
      </button>
      {open && (
        <div className="fl-acp-head-menu" role="menu" data-acp-header-menu="">
          <button type="button" className="fl-acp-head-item" role="menuitem" data-acp-header-action="reconnect" onClick={handleReconnect}>
            <IconRefresh size={12} />
            <span>{readonly ? '升级并续聊' : '重新连接'}</span>
          </button>
          <button type="button" className="fl-acp-head-item" role="menuitem" data-acp-header-action="import" onClick={handleImport}>
            <IconHistory size={12} />
            <span>导入历史对话…</span>
          </button>
          <button type="button" className="fl-acp-head-item" role="menuitem" data-acp-header-action="checkpoint" onClick={handleCheckpoint}>
            <IconShield size={12} />
            <span>Git 快照</span>
          </button>
        </div>
      )}
    </div>
  )
}
