/**
 * V14 Global Approval Inbox & Cross-Worktree Conflict Radar Drawer (`⌘⇧A` / `Ctrl+Shift+A`).
 *  - 100% opaque solid Apple Light & Quartz Dark surfaces using `.dsh-fleet-root` + `--fleet-*` tokens.
 *  - Pure vector V2 iconography with zero glass blur, native select elements, or emoji chrome.
 *  - Two segmented tabs: `待审批队列 (N)` (Herdr + ACP blocked panes with `j`/`k`/`y`/`n`/`Escape` & safe batch approve)
 *    and `Worktree 冲突雷达 (M)` (cross-worktree same-file collisions with 1-click jump to Diff).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatElapsed } from '../../shared/fleet/attention.js'
import { getPortalRoot } from '../ui/primitives/portal-root.jsx'
import { paneDisplayTitle, paneMachineKey, paneWorkBrief } from './hover-card.jsx'
import {
  AgentGlyph,
  FileTypeIcon,
  IconCheck,
  IconCheckCircle,
  IconClose,
  IconDiff,
  IconExternal,
  IconGitBranch,
  IconGitConflict,
  IconLock,
  IconRefresh,
  IconServer,
  IconShield,
  IconWorktree,
  IconXCircle,
} from './icons.jsx'

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

export function isAcpPane(pane) {
  if (!pane) return false
  const id = String(pane.id ?? '')
  return (
    id.startsWith('acp:')
    || pane.provider === 'acp'
    || pane.engine === 'acp'
    || pane.engineId === 'acp'
    || Boolean(pane.pendingPermission)
  )
}

function extractApprovalPreview(pane) {
  const perm = isObject(pane?.pendingPermission) ? pane.pendingPermission : null
  const command = nonEmpty(perm?.command)
  const permTitle = nonEmpty(perm?.title)
  const permSummary = nonEmpty(perm?.summary)
  if (command && permTitle && !command.includes(permTitle)) {
    return `${permTitle}\n$ ${command}`
  }
  if (command) return `$ ${command}`
  if (permSummary) return permSummary
  if (permTitle) return permTitle
  const brief = paneWorkBrief(pane)
  if (brief) return brief
  const summary = nonEmpty(pane?.summary)
  if (summary) return summary
  const recentApproval = Array.isArray(pane?.recentActions)
    ? pane.recentActions.find((item) => item?.kind === 'approval' && nonEmpty(item?.label))
    : null
  if (recentApproval) return recentApproval.label
  return '等待用户确认当前工具调用或命令执行'
}

/**
 * Pure selector returning normalized `blocked` Herdr/ACP agent panes ordered oldest-waiting first.
 */
export function collectBlockedPanes(panes = []) {
  if (!Array.isArray(panes)) return []
  const out = []
  for (const pane of panes) {
    if (!isObject(pane)) continue
    if (pane.status !== 'blocked') continue
    if (pane.agent === null) continue
    const paneId = nonEmpty(pane.id ?? pane.paneId)
    if (!paneId) continue
    const machine = paneMachineKey(pane)
    const isRemote = Boolean(pane.isRemote || machine !== 'local')
    const agentKind = typeof pane.agent === 'string'
      ? pane.agent
      : (pane.agent?.kind ?? pane.agent?.display ?? pane.agentKind ?? null)
    out.push({
      paneId,
      pane,
      title: paneDisplayTitle(pane),
      branch: nonEmpty(pane.branch ?? pane.gitMeta?.branch),
      worktree: nonEmpty(pane.worktree ?? pane.gitMeta?.worktree),
      agentKind,
      isAcp: isAcpPane(pane),
      isBot: isBotPane(pane),
      isRemote,
      machine,
      preview: extractApprovalPreview(pane),
      writable: pane.writable !== false,
      writableReason: nonEmpty(pane.writableReason),
      revision: typeof pane.revision === 'number' && Number.isFinite(pane.revision) ? pane.revision : 0,
      stateSince: typeof pane.stateSince === 'number' && Number.isFinite(pane.stateSince) ? pane.stateSince : null,
      pendingPermission: isObject(pane.pendingPermission) ? pane.pendingPermission : null,
    })
  }
  out.sort((a, b) => {
    const aSince = a.stateSince ?? Number.MAX_SAFE_INTEGER
    const bSince = b.stateSince ?? Number.MAX_SAFE_INTEGER
    if (aSince !== bSince) return aSince - bSince
    return a.paneId.localeCompare(b.paneId)
  })
  return out
}

/**
 * Pure builder for Herdr/ACP approval or denial dispatch requests.
 */
export function buildApprovalAction(pane, decision = 'allow') {
  const allow = decision === 'allow' || decision === 'approve' || decision === 'y'
  const paneId = nonEmpty(pane?.paneId ?? pane?.id) ?? ''
  const revision = typeof pane?.revision === 'number' && Number.isFinite(pane.revision) ? pane.revision : 0
  if (isAcpPane(pane?.pane ?? pane)) {
    const perm = pane?.pendingPermission ?? pane?.pane?.pendingPermission ?? null
    return {
      transport: 'acp',
      paneId,
      requestId: perm?.requestId ?? null,
      decision: allow ? 'allow_once' : 'reject_once',
      fallbackAct: {
        verb: 'answer',
        pane: paneId,
        text: allow ? 'y' : 'n',
        enter: true,
        expectRevision: revision,
      },
    }
  }
  return {
    transport: 'herdr',
    paneId,
    act: {
      verb: 'keys',
      pane: paneId,
      keys: [allow ? 'y' : 'n'],
      expectRevision: revision,
    },
  }
}

function normalizeConflictReport(conflictsProp) {
  if (Array.isArray(conflictsProp)) {
    return {
      ok: true,
      checkedWorktrees: 0,
      conflictCount: conflictsProp.length,
      conflicts: conflictsProp,
      checkedAt: null,
    }
  }
  if (isObject(conflictsProp)) {
    const list = Array.isArray(conflictsProp.conflicts) ? conflictsProp.conflicts : []
    return {
      ok: conflictsProp.ok !== false,
      checkedWorktrees: Number.isFinite(conflictsProp.checkedWorktrees) ? conflictsProp.checkedWorktrees : 0,
      conflictCount: Number.isFinite(conflictsProp.conflictCount) ? conflictsProp.conflictCount : list.length,
      conflicts: list,
      checkedAt: Number.isFinite(conflictsProp.checkedAt) ? conflictsProp.checkedAt : null,
    }
  }
  return { ok: true, checkedWorktrees: 0, conflictCount: 0, conflicts: [], checkedAt: null }
}

const STATUS_DOT = {
  working: 'dsh-fleet-dot dsh-fleet-dot--working',
  blocked: 'dsh-fleet-dot dsh-fleet-dot--blocked',
  done: 'dsh-fleet-dot dsh-fleet-dot--done',
  stalled: 'dsh-fleet-dot dsh-fleet-dot--stalled',
  idle: 'dsh-fleet-dot dsh-fleet-dot--idle',
  unknown: 'dsh-fleet-dot dsh-fleet-dot--unknown',
}

export function ApprovalInboxModal({
  open = false,
  initialTab = null,
  onClose,
  panes = [],
  conflicts = null,
  conflictsLoading = false,
  now = Date.now(),
  onApprovePane = null,
  onDenyPane = null,
  onBatchApprove = null,
  onAct = null,
  onRespondAcpPermission = null,
  onLocatePane = null,
  onOpenDiff = null,
  onRefreshConflicts = null,
}) {
  const blockedItems = useMemo(() => collectBlockedPanes(panes), [panes])
  const conflictReport = useMemo(() => normalizeConflictReport(conflicts), [conflicts])
  const conflictList = conflictReport.conflicts

  const [activeTab, setActiveTab] = useState('approvals') // 'approvals' | 'conflicts'
  const [activeIndex, setActiveIndex] = useState(0)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [batchConfirming, setBatchConfirming] = useState(false)
  const [busyPaneIds, setBusyPaneIds] = useState(() => new Set())
  const [batchBusy, setBatchBusy] = useState(false)
  const [notice, setNotice] = useState(null) // { kind: 'info'|'success'|'error', text }

  const itemRefs = useRef(new Map())
  const wasOpenRef = useRef(false)

  // Synchronize initial tab & reset transient selection when opening
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const nextTab = initialTab === 'conflicts' || initialTab === 'approvals'
        ? initialTab
        : (blockedItems.length === 0 && conflictList.length > 0 ? 'conflicts' : 'approvals')
      setActiveTab(nextTab)
      setActiveIndex(0)
      setBatchConfirming(false)
      setNotice(null)
    }
    wasOpenRef.current = open
  }, [open, initialTab, blockedItems.length, conflictList.length])

  // Prune selectedIds when blocked panes resolve
  useEffect(() => {
    const valid = new Set(blockedItems.filter((item) => item.writable).map((item) => item.paneId))
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev
      let changed = false
      const next = new Set()
      for (const id of prev) {
        if (valid.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [blockedItems])

  const activeListLength = activeTab === 'approvals' ? blockedItems.length : conflictList.length

  useEffect(() => {
    setActiveIndex((prev) => {
      if (activeListLength === 0) return 0
      return Math.min(prev, activeListLength - 1)
    })
  }, [activeListLength])

  useEffect(() => {
    if (!open) return
    const key = activeTab === 'approvals'
      ? blockedItems[activeIndex]?.paneId
      : conflictList[activeIndex]?.id
    if (!key) return
    itemRefs.current.get(key)?.scrollIntoView?.({ block: 'nearest' })
  }, [open, activeTab, activeIndex, blockedItems, conflictList])

  const writableItems = useMemo(
    () => blockedItems.filter((item) => item.writable),
    [blockedItems],
  )

  const selectedItems = useMemo(
    () => writableItems.filter((item) => selectedIds.has(item.paneId)),
    [writableItems, selectedIds],
  )

  const dispatchSingleDecision = useCallback(async (item, decision) => {
    if (!item || busyPaneIds.has(item.paneId)) return { ok: false, reason: 'busy' }
    if (!item.writable) {
      setNotice({ kind: 'error', text: `面板「${item.title}」当前只读，无法执行审批操作` })
      return { ok: false, reason: 'read-only' }
    }
    setBusyPaneIds((prev) => new Set(prev).add(item.paneId))
    setNotice(null)
    try {
      let res = null
      if (decision === 'allow' && typeof onApprovePane === 'function') {
        res = await onApprovePane(item.pane, item)
      } else if (decision === 'deny' && typeof onDenyPane === 'function') {
        res = await onDenyPane(item.pane, item)
      } else {
        const spec = buildApprovalAction(item, decision)
        if (spec.transport === 'acp' && typeof onRespondAcpPermission === 'function') {
          res = await onRespondAcpPermission(spec.paneId, {
            requestId: spec.requestId,
            decision: spec.decision,
          })
          if (!res?.ok && res?.status === 501 && typeof onAct === 'function') {
            res = await onAct(spec.fallbackAct)
          }
        } else if (typeof onAct === 'function') {
          res = await onAct(spec.transport === 'acp' ? spec.fallbackAct : spec.act)
        } else {
          res = { ok: false, reason: 'unsupported', message: '当前传输层不支持审批响应' }
        }
      }

      if (res?.ok) {
        setSelectedIds((prev) => {
          if (!prev.has(item.paneId)) return prev
          const next = new Set(prev)
          next.delete(item.paneId)
          return next
        })
        setNotice({
          kind: 'success',
          text: decision === 'allow'
            ? `已允许「${item.title}」继续执行`
            : `已拒绝「${item.title}」的当前请求`,
        })
      } else {
        setNotice({
          kind: 'error',
          text: res?.message || `审批失败：${res?.reason ?? 'unknown'}`,
        })
      }
      return res
    } finally {
      setBusyPaneIds((prev) => {
        const next = new Set(prev)
        next.delete(item.paneId)
        return next
      })
    }
  }, [busyPaneIds, onApprovePane, onDenyPane, onRespondAcpPermission, onAct])

  const handleConfirmBatchApprove = useCallback(async () => {
    if (batchBusy || selectedItems.length === 0) return
    setBatchBusy(true)
    setBatchConfirming(false)
    setNotice(null)
    try {
      if (typeof onBatchApprove === 'function') {
        const res = await onBatchApprove(selectedItems.map((item) => item.pane), selectedItems)
        if (res?.ok) {
          setSelectedIds(new Set())
          setNotice({ kind: 'success', text: `已批量允许 ${selectedItems.length} 项待审批请求` })
        } else {
          setNotice({ kind: 'error', text: res?.message || '批量审批部分或全部失败' })
        }
        return
      }
      let okCount = 0
      let failCount = 0
      for (const item of selectedItems) {
        const res = await dispatchSingleDecision(item, 'allow')
        if (res?.ok) okCount += 1
        else failCount += 1
      }
      setSelectedIds(new Set())
      setNotice({
        kind: failCount === 0 ? 'success' : 'error',
        text: failCount === 0
          ? `已批量允许 ${okCount} 项待审批请求`
          : `批量审批完成：成功 ${okCount} 项，失败 ${failCount} 项`,
      })
    } finally {
      setBatchBusy(false)
    }
  }, [batchBusy, selectedItems, onBatchApprove, dispatchSingleDecision])

  const toggleSelectId = useCallback((paneId) => {
    setBatchConfirming(false)
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(paneId)) next.delete(paneId)
      else next.add(paneId)
      return next
    })
  }, [])

  const toggleSelectAllWritable = useCallback(() => {
    setBatchConfirming(false)
    setSelectedIds((prev) => {
      if (writableItems.length === 0) return new Set()
      if (prev.size === writableItems.length) return new Set()
      return new Set(writableItems.map((item) => item.paneId))
    })
  }, [writableItems])

  // Keyboard shortcuts while open: j/k (or arrows), y (allow), n (deny), Escape (close)
  useEffect(() => {
    if (!open) return undefined
    const win = globalThis.window
    if (!win?.addEventListener) return undefined
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (batchConfirming) {
          setBatchConfirming(false)
          return
        }
        onClose?.()
        return
      }

      const tag = e.target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return
      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key === '1') {
        e.preventDefault()
        setActiveTab('approvals')
        setActiveIndex(0)
        return
      }
      if (e.key === '2') {
        e.preventDefault()
        setActiveTab('conflicts')
        setActiveIndex(0)
        return
      }

      if (activeListLength === 0) return

      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIndex((idx) => (idx + 1) % activeListLength)
        return
      }
      if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex((idx) => (idx - 1 + activeListLength) % activeListLength)
        return
      }
      if (activeTab === 'approvals') {
        const focused = blockedItems[activeIndex]
        if (!focused) return
        if (e.key === 'y' || e.key === 'Y') {
          e.preventDefault()
          void dispatchSingleDecision(focused, 'allow')
        } else if (e.key === 'n' || e.key === 'N') {
          e.preventDefault()
          void dispatchSingleDecision(focused, 'deny')
        } else if (e.key === 'Enter') {
          e.preventDefault()
          onClose?.()
          onLocatePane?.(focused.paneId)
        }
      } else if (activeTab === 'conflicts' && e.key === 'Enter') {
        const focusedConflict = conflictList[activeIndex]
        const firstPane = focusedConflict?.panes?.[0]
        if (focusedConflict && firstPane) {
          e.preventDefault()
          onClose?.()
          onOpenDiff?.(firstPane.paneId, focusedConflict.file)
        }
      }
    }
    win.addEventListener('keydown', handleKeyDown, true)
    return () => win.removeEventListener('keydown', handleKeyDown, true)
  }, [
    open,
    activeTab,
    activeIndex,
    activeListLength,
    blockedItems,
    conflictList,
    batchConfirming,
    onClose,
    onLocatePane,
    onOpenDiff,
    dispatchSingleDecision,
  ])

  if (!open) return null
  const canPortal = typeof document !== 'undefined' && Boolean(document.body)

  const allWritableSelected = writableItems.length > 0 && selectedIds.size === writableItems.length

  const modal = (
    <div
      className="dsh-fleet-root dsh-fleet-approval-inbox-backdrop"
      data-approval-inbox-modal=""
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.()
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9996,
        pointerEvents: 'auto',
        background: 'rgba(0, 0, 0, 0.42)',
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: '8vh 16px 24px',
        overflow: 'hidden',
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局审批队列与 Worktree 冲突雷达"
        className="dsh-fleet-approval-inbox-surface"
        style={{
          width: '100%',
          maxWidth: 720,
          maxHeight: '78vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 12,
          border: '0.5px solid var(--fleet-border-strong)',
          background: 'var(--fl-bg-popover-solid, var(--fleet-bg))',
          color: 'var(--fleet-text)',
          boxShadow: '0 22px 54px rgba(0, 0, 0, 0.28)',
          overflow: 'hidden',
        }}
      >
        {/* Solid Top Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '12px 14px',
            borderBottom: '0.5px solid var(--fleet-border)',
            background: 'var(--fleet-bg)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <span
              style={{
                width: 24,
                height: 24,
                borderRadius: 7,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: activeTab === 'conflicts'
                  ? 'color-mix(in srgb, var(--fleet-c-error) 14%, var(--fleet-bg-elev))'
                  : 'color-mix(in srgb, var(--fleet-c-blocked) 16%, var(--fleet-bg-elev))',
                color: activeTab === 'conflicts' ? 'var(--fleet-c-error)' : 'var(--fleet-c-blocked)',
                flexShrink: 0,
              }}
            >
              {activeTab === 'conflicts' ? <IconGitConflict size={14} /> : <IconShield size={14} />}
            </span>
            <strong style={{ fontSize: 13.5, fontWeight: 600, letterSpacing: '-0.01em' }}>
              审批队列与冲突雷达
            </strong>
            <kbd
              className="dsh-fleet-num"
              style={{
                padding: '1px 6px',
                borderRadius: 5,
                border: '0.5px solid var(--fleet-border)',
                background: 'var(--fleet-bg-elev)',
                color: 'var(--fleet-text-3)',
                fontSize: 10.5,
                fontFamily: 'var(--fleet-mono)',
              }}
            >
              ⌘⇧A
            </kbd>
          </div>

          <button
            type="button"
            className="dsh-fleet-ghost-btn"
            onClick={() => onClose?.()}
            aria-label="关闭审批与冲突面板"
            title="关闭 (Esc)"
          >
            <IconClose size={14} />
          </button>
        </div>

        {/* Segmented Tab Switcher */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '8px 14px',
            borderBottom: '0.5px solid var(--fleet-border)',
            background: 'var(--fleet-bg-elev)',
            flexShrink: 0,
            flexWrap: 'wrap',
          }}
        >
          <div
            role="tablist"
            aria-label="审批与冲突标签页"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              padding: 3,
              borderRadius: 8,
              border: '0.5px solid var(--fleet-border)',
              background: 'var(--fleet-bg-subtle)',
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'approvals'}
              data-inbox-tab="approvals"
              onClick={() => {
                setActiveTab('approvals')
                setActiveIndex(0)
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 10px',
                borderRadius: 6,
                border: 'none',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: activeTab === 'approvals' ? 600 : 500,
                background: activeTab === 'approvals' ? 'var(--fleet-bg)' : 'transparent',
                color: activeTab === 'approvals' ? 'var(--fleet-text)' : 'var(--fleet-text-2)',
                boxShadow: activeTab === 'approvals' ? '0 1px 2px rgba(0, 0, 0, 0.10)' : 'none',
              }}
            >
              <IconShield size={13} style={{ color: blockedItems.length > 0 ? 'var(--fleet-c-blocked)' : 'inherit' }} />
              <span className="dsh-fleet-num">待审批队列 ({blockedItems.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'conflicts'}
              data-inbox-tab="conflicts"
              onClick={() => {
                setActiveTab('conflicts')
                setActiveIndex(0)
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 10px',
                borderRadius: 6,
                border: 'none',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: activeTab === 'conflicts' ? 600 : 500,
                background: activeTab === 'conflicts' ? 'var(--fleet-bg)' : 'transparent',
                color: activeTab === 'conflicts' ? 'var(--fleet-text)' : 'var(--fleet-text-2)',
                boxShadow: activeTab === 'conflicts' ? '0 1px 2px rgba(0, 0, 0, 0.10)' : 'none',
              }}
            >
              <IconGitConflict size={13} style={{ color: conflictList.length > 0 ? 'var(--fleet-c-error)' : 'inherit' }} />
              <span className="dsh-fleet-num">Worktree 冲突雷达 ({conflictList.length})</span>
            </button>
          </div>

          {activeTab === 'approvals' ? (
            writableItems.length > 0 && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="dsh-fleet-btn dsh-fleet-btn--sm"
                  onClick={toggleSelectAllWritable}
                  disabled={batchBusy}
                >
                  <IconCheck size={11} />
                  <span>{allWritableSelected ? '取消全选' : `全选可写 (${writableItems.length})`}</span>
                </button>
                {selectedItems.length > 0 && !batchConfirming && (
                  <button
                    type="button"
                    className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
                    onClick={() => setBatchConfirming(true)}
                    disabled={batchBusy}
                  >
                    <IconCheckCircle size={12} />
                    <span className="dsh-fleet-num">批量允许 ({selectedItems.length})</span>
                  </button>
                )}
                {selectedItems.length > 0 && batchConfirming && (
                  <>
                    <button
                      type="button"
                      className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
                      onClick={() => void handleConfirmBatchApprove()}
                      disabled={batchBusy}
                    >
                      <IconCheckCircle size={12} />
                      <span className="dsh-fleet-num">{batchBusy ? '审批中…' : `确认允许 ${selectedItems.length} 项`}</span>
                    </button>
                    <button
                      type="button"
                      className="dsh-fleet-btn dsh-fleet-btn--sm"
                      onClick={() => setBatchConfirming(false)}
                      disabled={batchBusy}
                    >
                      取消
                    </button>
                  </>
                )}
              </div>
            )
          ) : (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span className="dsh-fleet-num" style={{ fontSize: 11.5, color: 'var(--fleet-text-3)' }}>
                已扫描 {conflictReport.checkedWorktrees} 个 Worktree
              </span>
              {typeof onRefreshConflicts === 'function' && (
                <button
                  type="button"
                  className="dsh-fleet-btn dsh-fleet-btn--sm"
                  onClick={() => onRefreshConflicts({ force: true })}
                  disabled={conflictsLoading}
                >
                  <IconRefresh size={11} className={conflictsLoading ? 'dsh-fleet-spin' : undefined} />
                  <span>{conflictsLoading ? '扫描中…' : '重新扫描'}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Inline action status banner */}
        {notice && (
          <div
            role="status"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '7px 14px',
              fontSize: 12,
              borderBottom: '0.5px solid var(--fleet-border)',
              background: notice.kind === 'error'
                ? 'color-mix(in srgb, var(--fleet-c-error) 10%, var(--fleet-bg))'
                : notice.kind === 'success'
                  ? 'color-mix(in srgb, var(--fleet-c-success) 10%, var(--fleet-bg))'
                  : 'var(--fleet-bg-elev)',
              color: 'var(--fleet-text)',
              flexShrink: 0,
            }}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              onClick={() => setNotice(null)}
              aria-label="关闭提示"
              style={{ height: 20, padding: '0 4px' }}
            >
              <IconClose size={11} />
            </button>
          </div>
        )}

        {/* Main Scrollable Content */}
        <div
          style={{
            flex: '1 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            padding: '10px 14px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            background: 'var(--fl-bg-popover-solid, var(--fleet-bg))',
          }}
        >
          {activeTab === 'approvals' ? (
            blockedItems.length === 0 ? (
              <div
                style={{
                  padding: '38px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 8,
                  color: 'var(--fleet-text-2)',
                  textAlign: 'center',
                }}
              >
                <IconCheckCircle size={26} style={{ color: 'var(--fleet-c-success)' }} />
                <strong style={{ fontSize: 13.5, color: 'var(--fleet-text)' }}>当前没有待审批请求</strong>
                <span style={{ fontSize: 12, color: 'var(--fleet-text-3)' }}>
                  所有 Herdr 与 ACP Agent 均未阻塞在权限或确认提示上。
                </span>
              </div>
            ) : (
              blockedItems.map((item, idx) => {
                const isFocused = idx === activeIndex
                const isChecked = selectedIds.has(item.paneId)
                const isBusy = busyPaneIds.has(item.paneId) || batchBusy
                const waiting = item.stateSince !== null ? formatElapsed(Math.max(0, now - item.stateSince)) : '—'
                return (
                  <div
                    key={item.paneId}
                    ref={(el) => {
                      if (el) itemRefs.current.set(item.paneId, el)
                      else itemRefs.current.delete(item.paneId)
                    }}
                    data-approval-pane-id={item.paneId}
                    onMouseMove={() => {
                      if (activeIndex !== idx) setActiveIndex(idx)
                    }}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      padding: '10px 12px',
                      borderRadius: 10,
                      border: isFocused
                        ? '1px solid var(--fleet-accent)'
                        : '0.5px solid var(--fleet-border-strong)',
                      background: 'var(--fleet-bg)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 auto' }}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={!item.writable || isBusy}
                          aria-label={`勾选批量审批 ${item.title}`}
                          onChange={() => toggleSelectId(item.paneId)}
                          style={{
                            margin: 0,
                            width: 14,
                            height: 14,
                            accentColor: 'var(--fleet-accent)',
                            cursor: item.writable ? 'pointer' : 'not-allowed',
                            flexShrink: 0,
                          }}
                        />
                        <AgentGlyph
                          kind={item.agentKind}
                          isBot={item.isBot}
                          isRemote={item.isRemote}
                          size={16}
                        />
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color: 'var(--fleet-text)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.title}
                        </span>
                        {item.isAcp && (
                          <span className="dsh-fleet-pill dsh-fleet-pill--running" style={{ fontSize: 10 }}>
                            ACP
                          </span>
                        )}
                        {item.isRemote && (
                          <span className="dsh-fleet-pill" style={{ fontSize: 10 }}>
                            <IconServer size={9} />
                            <span>{item.machine}</span>
                          </span>
                        )}
                        {item.branch ? (
                          <span className="dsh-fleet-pill" style={{ fontSize: 10, fontFamily: 'var(--fleet-mono)' }}>
                            <IconGitBranch size={9} />
                            <span>{item.branch}</span>
                          </span>
                        ) : item.worktree ? (
                          <span className="dsh-fleet-pill" style={{ fontSize: 10, fontFamily: 'var(--fleet-mono)' }}>
                            <IconWorktree size={9} />
                            <span>{item.worktree}</span>
                          </span>
                        ) : null}
                      </div>

                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        {!item.writable && (
                          <span className="dsh-fleet-pill dsh-fleet-pill--stale" title={item.writableReason ?? '只读'}>
                            <IconLock size={9} />
                            <span>只读</span>
                          </span>
                        )}
                        <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
                          等待 {waiting}
                        </span>
                      </div>
                    </div>

                    {/* Pending command / summary preview */}
                    <pre
                      style={{
                        margin: 0,
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: '0.5px solid var(--fleet-border)',
                        background: 'var(--fleet-bg-elev)',
                        color: 'var(--fleet-text)',
                        fontFamily: 'var(--fleet-mono)',
                        fontSize: 11.5,
                        lineHeight: 1.48,
                        maxHeight: 110,
                        overflow: 'auto',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                      }}
                    >
                      {item.preview}
                    </pre>

                    {/* 1-Tap Action Row */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 11, color: 'var(--fleet-text-3)', fontFamily: 'var(--fleet-mono)' }}>
                        {item.paneId}
                      </span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <button
                          type="button"
                          className="dsh-fleet-btn dsh-fleet-btn--sm"
                          disabled={!item.writable || isBusy}
                          onClick={() => void dispatchSingleDecision(item, 'allow')}
                          style={{
                            background: item.writable ? 'var(--fleet-c-success)' : undefined,
                            borderColor: item.writable ? 'var(--fleet-c-success)' : undefined,
                            color: item.writable ? 'var(--fleet-btn-primary-fg)' : undefined,
                          }}
                        >
                          <IconCheckCircle size={12} />
                          <span>允许 (y)</span>
                        </button>
                        <button
                          type="button"
                          className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--danger"
                          disabled={!item.writable || isBusy}
                          onClick={() => void dispatchSingleDecision(item, 'deny')}
                        >
                          <IconXCircle size={12} />
                          <span>拒绝 (n)</span>
                        </button>
                        <button
                          type="button"
                          className="dsh-fleet-btn dsh-fleet-btn--sm"
                          onClick={() => {
                            onClose?.()
                            onLocatePane?.(item.paneId)
                          }}
                        >
                          <IconExternal size={12} />
                          <span>定位会话</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })
            )
          ) : conflictList.length === 0 ? (
            <div
              style={{
                padding: '38px 16px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 8,
                color: 'var(--fleet-text-2)',
                textAlign: 'center',
              }}
            >
              <IconCheckCircle size={26} style={{ color: 'var(--fleet-c-success)' }} />
              <strong style={{ fontSize: 13.5, color: 'var(--fleet-text)' }}>未检测到跨 Worktree 同文件冲突</strong>
              <span style={{ fontSize: 12, color: 'var(--fleet-text-3)' }}>
                所有本地 Git Worktree 当前修改的文件集合相互隔离。
              </span>
            </div>
          ) : (
            conflictList.map((conflict, idx) => {
              const isFocused = idx === activeIndex
              const isHigh = conflict.severity === 'high'
              return (
                <div
                  key={conflict.id}
                  ref={(el) => {
                    if (el) itemRefs.current.set(conflict.id, el)
                    else itemRefs.current.delete(conflict.id)
                  }}
                  data-conflict-id={conflict.id}
                  onMouseMove={() => {
                    if (activeIndex !== idx) setActiveIndex(idx)
                  }}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: isFocused
                      ? '1px solid var(--fleet-accent)'
                      : '0.5px solid var(--fleet-border-strong)',
                    background: 'var(--fleet-bg)',
                  }}
                >
                  {/* Repo + Colliding File Path Header */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0, flex: '1 1 auto' }}>
                      <FileTypeIcon path={conflict.file} size={15} />
                      <span
                        title={conflict.file}
                        style={{
                          fontFamily: 'var(--fleet-mono)',
                          fontSize: 12.5,
                          fontWeight: 600,
                          color: 'var(--fleet-text)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {conflict.file}
                      </span>
                      <span className="dsh-fleet-pill" style={{ fontSize: 10.5 }}>
                        <IconWorktree size={10} />
                        <span>{conflict.repoName}</span>
                      </span>
                    </div>

                    <span
                      className={`dsh-fleet-pill ${isHigh ? 'dsh-fleet-pill--failed' : 'dsh-fleet-pill--stale'}`}
                      style={{ fontSize: 10.5, fontWeight: 600 }}
                    >
                      <IconGitConflict size={10} />
                      <span>{isHigh ? '高风险并发写入' : '潜在合并冲突'}</span>
                    </span>
                  </div>

                  {/* Conflicting Panes with 1-Click Open Diff */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {(conflict.panes ?? []).map((p) => (
                      <div
                        key={p.paneId}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '6px 9px',
                          borderRadius: 8,
                          border: '0.5px solid var(--fleet-border)',
                          background: 'var(--fleet-bg-elev)',
                        }}
                      >
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0, flex: '1 1 auto' }}>
                          <span className={STATUS_DOT[p.status] || STATUS_DOT.idle} />
                          <AgentGlyph kind={p.agentKind} size={14} />
                          <span
                            style={{
                              fontSize: 12,
                              fontWeight: 560,
                              color: 'var(--fleet-text)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {p.label}
                          </span>
                          {p.branch && (
                            <span className="dsh-fleet-pill" style={{ fontSize: 10, fontFamily: 'var(--fleet-mono)' }}>
                              <IconGitBranch size={9} />
                              <span>{p.branch}</span>
                            </span>
                          )}
                          {p.worktree && p.worktree !== p.branch && (
                            <span className="dsh-fleet-pill" style={{ fontSize: 10, fontFamily: 'var(--fleet-mono)' }}>
                              <IconWorktree size={9} />
                              <span>{p.worktree}</span>
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          className="dsh-fleet-btn dsh-fleet-btn--sm"
                          onClick={() => {
                            onClose?.()
                            onOpenDiff?.(p.paneId, conflict.file)
                          }}
                        >
                          <IconDiff size={12} />
                          <span>打开 Diff</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )
            })
          )}
        </div>

        {/* Solid Footer Keyboard Hints */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '7px 14px',
            borderTop: '0.5px solid var(--fleet-border)',
            background: 'var(--fleet-bg-elev)',
            fontSize: 11,
            color: 'var(--fleet-text-3)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span>j / k 切换</span>
            {activeTab === 'approvals' ? (
              <>
                <span>y 允许</span>
                <span>n 拒绝</span>
                <span>Enter 定位会话</span>
              </>
            ) : (
              <span>Enter 打开首个冲突 Diff</span>
            )}
            <span>Esc 关闭</span>
          </div>
          <span className="dsh-fleet-num">
            {activeTab === 'approvals'
              ? `${blockedItems.length} 项待审批`
              : `${conflictList.length} 处文件冲突`}
          </span>
        </div>
      </div>
    </div>
  )

  return canPortal ? createPortal(modal, getPortalRoot()) : modal
}
