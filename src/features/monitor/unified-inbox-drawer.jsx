/**
 * V23 Unified Approval & Elicitation Inbox + Guard Policy Drawer (`src/features/monitor/unified-inbox-drawer.jsx`).
 *
 * 100% opaque Apple/DSH surfaces, zero blur filters, zero native select elements, zero UI emoji,
 * zero raw fetch or hardcoded route paths, card nesting <= 2.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { DshSwitch } from '../../ui/dsh-bridge.jsx'
import { UnifiedDiffViewer } from '../../ui/primitives/unified-diff-viewer.jsx'
import {
  IconBot,
  IconCheck,
  IconClock,
  IconClose,
  IconCoins,
  IconGitConflict,
  IconMessage,
  IconRefresh,
  IconShield,
  IconShieldAlert,
  IconSlidersHorizontal,
  IconStop,
  IconWarningTriangle,
} from '../../fleet/icons.jsx'
import { engineKindOf, isAcpPane } from '../../fleet/pane-helpers.js'
import { paneDisplayTitle } from '../../fleet/hover-card.jsx'

export const DEFAULT_LOCAL_GUARD_POLICY = Object.freeze({
  dailyBudgetUsd: 50,
  sessionBudgetUsd: 5,
  teamBudgetUsd: 20,
  autoPauseOnBudget: false,
  contextSpikePct: 85,
  stallThresholdSec: 120,
  toolLoopThreshold: 3,
  trustReadOnlyCommands: true,
  trustedPatterns: ['git status', 'git diff', 'bun test', 'npm test'],
  notifyTeamOnAlert: true,
})

const FILTER_TABS = Object.freeze([
  { key: 'all', label: '全部' },
  { key: 'approval', label: '审批与提问' },
  { key: 'guard', label: '护栏告警' },
  { key: 'conflict', label: '写入冲突' },
])

const SHELL_CHAIN_RE = /(?:&&|\|\||[;|`<>]|\$\()/
const finite = (v) => typeof v === 'number' && Number.isFinite(v)

function isLocalLowRiskCommand(cmd, policy) {
  if (!policy?.trustReadOnlyCommands) return false
  const text = String(cmd ?? '').trim()
  if (!text || SHELL_CHAIN_RE.test(text)) return false
  const lower = text.toLowerCase()
  const patterns = Array.isArray(policy.trustedPatterns) ? policy.trustedPatterns : DEFAULT_LOCAL_GUARD_POLICY.trustedPatterns
  return patterns.some((pat) => {
    const p = String(pat ?? '').trim().toLowerCase()
    return Boolean(p) && (lower === p || lower.startsWith(`${p} `) || lower.includes(p))
  })
}

export function deriveFallbackUnifiedInbox({
  panes = [],
  anomalies = [],
  conflicts = [],
  policy = DEFAULT_LOCAL_GUARD_POLICY,
  dismissedIds = null,
  now = Date.now(),
} = {}) {
  const activePolicy = { ...DEFAULT_LOCAL_GUARD_POLICY, ...(policy || {}) }
  const dismissed = dismissedIds instanceof Set ? dismissedIds : new Set()
  const paneList = Array.isArray(panes) ? panes.filter((p) => p && typeof p === 'object') : []
  const anomalyList = Array.isArray(anomalies) ? anomalies.filter((a) => a && typeof a === 'object') : []
  const conflictList = Array.isArray(conflicts) ? conflicts.filter((c) => c && typeof c === 'object') : []

  const items = []
  const seen = new Set()
  const push = (entry) => {
    if (!entry?.id || seen.has(entry.id) || dismissed.has(entry.id)) return
    seen.add(entry.id)
    items.push(entry)
  }

  let dailySpentUsd = 0
  const overBudgetSessions = []

  for (const pane of paneList) {
    const pid = String(pane.id ?? pane.paneId ?? '').trim()
    if (!pid) continue
    const title = paneDisplayTitle(pane)
    const engine = engineKindOf(pane)
    const cost = finite(pane?.metrics?.costUsd)
      ? pane.metrics.costUsd
      : (finite(pane?.costUsd) ? pane.costUsd : 0)
    if (cost > 0) dailySpentUsd += cost

    if (pane.pendingElicitation && typeof pane.pendingElicitation === 'object') {
      const elic = pane.pendingElicitation
      push({
        id: `inbox:elicitation:${pid}:${elic.id ?? 'default'}`,
        kind: 'approval',
        subtype: 'elicitation',
        isElicitation: true,
        elicitationId: elic.id ?? null,
        priority: 1,
        severity: 'high',
        engine,
        paneId: pid,
        sessionId: pane.sessionId || pid,
        teamId: pane.teamId || null,
        title: `提问待回复 · ${title}`,
        summary: String(elic.prompt ?? elic.question ?? elic.message ?? '代理正在等待你的输入回复'),
        lowRisk: false,
        recommendedAction: 'answer',
        createdAt: finite(elic.createdAt) ? elic.createdAt : (pane.stateSince ?? now),
      })
    }

    const perm = pane.pendingPermission ?? pane.permissionRequest ?? pane.approval ?? null
    if (perm || pane.status === 'blocked') {
      const cmd = String(perm?.command ?? perm?.summary ?? pane.approvalPrompt ?? pane.lastCommand ?? '').trim()
      const lowRisk = cmd ? isLocalLowRiskCommand(cmd, activePolicy) : false
      push({
        id: `inbox:approval:${pid}${perm?.id ? `:${perm.id}` : ''}`,
        kind: 'approval',
        subtype: perm ? 'permission' : 'blocked',
        requestId: perm?.id ?? null,
        priority: 1,
        severity: lowRisk ? 'low' : 'high',
        engine,
        paneId: pid,
        sessionId: pane.sessionId || pid,
        teamId: pane.teamId || null,
        title: `${String(engine).toUpperCase()} 审批请求 · ${title}`,
        summary: cmd || '代理正在等待审批确认',
        command: cmd || null,
        diff: perm?.diff ?? perm?.patch ?? pane.diff ?? null,
        lowRisk,
        recommendedAction: 'approve',
        createdAt: finite(perm?.createdAt) ? perm.createdAt : (pane.stateSince ?? now),
      })
    }

    if (activePolicy.sessionBudgetUsd > 0 && cost >= activePolicy.sessionBudgetUsd) {
      overBudgetSessions.push({ paneId: pid, title, spentUsd: cost, limitUsd: activePolicy.sessionBudgetUsd })
      push({
        id: `guard:budget:session:${pid}`,
        kind: 'guard',
        category: 'budget',
        priority: 3,
        severity: 'high',
        engine,
        paneId: pid,
        sessionId: pane.sessionId || pid,
        teamId: pane.teamId || null,
        title: `单会话预算超限 · ${title}`,
        summary: `当前消费 $${cost.toFixed(2)} 已达单会话上限 $${activePolicy.sessionBudgetUsd.toFixed(2)}`,
        lowRisk: false,
        recommendedAction: activePolicy.autoPauseOnBudget ? 'interrupt' : 'continue',
        createdAt: now,
      })
    }

    const ctxPct = pane?.metrics?.context?.percent ?? pane?.metrics?.contextPercent ?? pane?.contextPercent ?? null
    if (finite(ctxPct) && ctxPct >= activePolicy.contextSpikePct) {
      push({
        id: `guard:context:${pid}`,
        kind: 'guard',
        category: 'context',
        priority: 3,
        severity: ctxPct >= 95 ? 'high' : 'medium',
        engine,
        paneId: pid,
        sessionId: pane.sessionId || pid,
        teamId: pane.teamId || null,
        title: `上下文陡增 ${Math.round(ctxPct)}% · ${title}`,
        summary: `上下文占用已达 ${Math.round(ctxPct)}%（阈值 ${activePolicy.contextSpikePct}%）`,
        lowRisk: false,
        recommendedAction: 'compact',
        createdAt: now,
      })
    }

    const lastAt = finite(pane.outputAt) ? pane.outputAt : (finite(pane.stateSince) ? pane.stateSince : null)
    const elapsedSec = lastAt !== null ? Math.max(0, Math.floor((now - lastAt) / 1000)) : 0
    if (pane.status === 'stalled' || (pane.status === 'working' && lastAt !== null && elapsedSec >= activePolicy.stallThresholdSec)) {
      push({
        id: `guard:stall:${pid}`,
        kind: 'guard',
        category: 'stall',
        priority: 3,
        severity: 'high',
        engine,
        paneId: pid,
        sessionId: pane.sessionId || pid,
        teamId: pane.teamId || null,
        title: `代理长时卡顿 · ${title}`,
        summary: elapsedSec > 0 ? `已无响应 ${elapsedSec}s（阈值 ${activePolicy.stallThresholdSec}s）` : '代理状态停滞',
        lowRisk: false,
        recommendedAction: 'interrupt',
        createdAt: lastAt ?? now,
      })
    }
  }

  for (const anom of anomalyList) {
    const kind = String(anom.kind ?? '').toLowerCase()
    const pid = anom.paneId || anom.sessionId || null
    const category = kind === 'tool_loop' || kind === 'retry_storm'
      ? 'loop'
      : (kind === 'context_spike' ? 'context' : 'stall')
    push({
      id: `guard:${category}:${pid || anom.id}`,
      kind: 'guard',
      category,
      priority: 3,
      severity: anom.severity || 'high',
      engine: anom.runtime || 'agent',
      paneId: pid,
      sessionId: anom.sessionId || pid,
      title: anom.title || (category === 'loop' ? '工具循环告警' : category === 'context' ? '上下文陡增' : '代理长时卡顿'),
      summary: anom.detail || '检测到运行时异常，建议立即检查或中断',
      lowRisk: false,
      recommendedAction: category === 'context' ? 'compact' : 'interrupt',
      createdAt: finite(anom.ts) ? anom.ts : now,
    })
  }

  for (let i = 0; i < conflictList.length; i += 1) {
    const c = conflictList[i]
    const file = String(c.file ?? c.path ?? (Array.isArray(c.paths) ? c.paths[0] : '') ?? '').trim()
    push({
      id: `inbox:conflict:${c.id ?? file ?? i}`,
      kind: 'conflict',
      priority: 4,
      severity: c.severity || 'medium',
      engine: 'git',
      paneId: c.paneId || c.actors?.[0]?.paneId || c.actors?.[0] || null,
      file: file || null,
      title: file ? `写入冲突 · ${file}` : '跨 Worktree 写入冲突',
      summary: c.summary || c.detail || '多个会话同时修改同一文件',
      lowRisk: false,
      recommendedAction: 'continue',
      createdAt: finite(c.detectedAt) ? c.detectedAt : now,
    })
  }

  const counts = {
    total: items.length,
    approval: items.filter((i) => i.kind === 'approval').length,
    botCard: items.filter((i) => i.kind === 'bot-card').length,
    guard: items.filter((i) => i.kind === 'guard').length,
    conflict: items.filter((i) => i.kind === 'conflict').length,
    lowRisk: items.filter((i) => i.lowRisk === true).length,
  }

  return {
    ok: true,
    items,
    counts,
    policy: activePolicy,
    budgetSummary: {
      dailySpentUsd: Math.round(dailySpentUsd * 10000) / 10000,
      dailyBudgetUsd: activePolicy.dailyBudgetUsd,
      overBudgetSessions,
      overBudgetTeams: [],
    },
    updatedAt: now,
  }
}

function FallbackSwitch({ checked, onCheckedChange, ariaLabel }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      aria-label={ariaLabel}
      onClick={() => onCheckedChange?.(!checked)}
      style={{
        width: 36,
        height: 20,
        borderRadius: 999,
        border: '1px solid var(--dsh-fleet-border, #d1d5db)',
        background: checked ? 'var(--dsh-fleet-accent, #007aff)' : 'var(--dsh-fleet-surface-3, #e5e7eb)',
        padding: 2,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: checked ? 'flex-end' : 'flex-start',
        cursor: 'pointer',
      }}
    >
      <span
        style={{
          width: 14,
          height: 14,
          borderRadius: 999,
          background: '#ffffff',
          display: 'block',
        }}
      />
    </button>
  )
}

function GuardSwitch({ checked, onChange, label }) {
  return (
    <DshSwitch
      checked={Boolean(checked)}
      onCheckedChange={onChange}
      aria-label={label}
      fallback={<FallbackSwitch checked={Boolean(checked)} onCheckedChange={onChange} ariaLabel={label} />}
    />
  )
}

function categoryIcon(item) {
  if (item.kind === 'bot-card') return <IconBot size={14} />
  if (item.kind === 'conflict') return <IconGitConflict size={14} />
  if (item.kind === 'guard') {
    if (item.category === 'budget') return <IconCoins size={14} />
    if (item.category === 'stall') return <IconClock size={14} />
    return <IconWarningTriangle size={14} />
  }
  return <IconShieldAlert size={14} />
}

function severityToneColor(severity) {
  if (severity === 'critical' || severity === 'high') return '#dc2626'
  if (severity === 'medium') return '#d97706'
  return '#059669'
}

export function UnifiedInboxDrawer({
  open = true,
  onClose = null,
  transport = null,
  panes = [],
  anomalies = [],
  conflicts = [],
  now = Date.now(),
  onOpenNativeChat = null,
  onAct = null,
  onRespondAcpPermission = null,
}) {
  const [filter, setFilter] = useState('all')
  const [showSettings, setShowSettings] = useState(false)
  const [remoteInbox, setRemoteInbox] = useState(null)
  const [policyDraft, setPolicyDraft] = useState(DEFAULT_LOCAL_GUARD_POLICY)
  const [dismissedIds, setDismissedIds] = useState(() => new Set())
  const [answerDrafts, setAnswerDrafts] = useState({})
  const [busyId, setBusyId] = useState(null)
  const [savingPolicy, setSavingPolicy] = useState(false)
  const [notice, setNotice] = useState(null)

  const refreshInbox = useCallback(async () => {
    if (typeof transport?.getUnifiedInbox === 'function') {
      try {
        const res = await transport.getUnifiedInbox()
        if (res && Array.isArray(res.items)) {
          setRemoteInbox(res)
          if (res.policy) setPolicyDraft((prev) => ({ ...prev, ...res.policy }))
          return
        }
      } catch { /* fall back to local derivation */ }
    }
    if (typeof transport?.getGuardPolicy === 'function') {
      try {
        const res = await transport.getGuardPolicy()
        if (res?.policy) setPolicyDraft((prev) => ({ ...prev, ...res.policy }))
      } catch { /* ignore */ }
    }
  }, [transport])

  useEffect(() => {
    if (!open) return
    refreshInbox()
  }, [open, refreshInbox])

  const fallbackInbox = useMemo(
    () => deriveFallbackUnifiedInbox({
      panes,
      anomalies,
      conflicts,
      policy: policyDraft,
      dismissedIds,
      now,
    }),
    [panes, anomalies, conflicts, policyDraft, dismissedIds, now],
  )

  const inbox = remoteInbox ?? fallbackInbox
  const visibleItems = useMemo(() => {
    const list = Array.isArray(inbox?.items) ? inbox.items.filter((it) => !dismissedIds.has(it.id)) : []
    if (filter === 'all') return list
    if (filter === 'approval') return list.filter((it) => it.kind === 'approval' || it.kind === 'bot-card')
    if (filter === 'guard') return list.filter((it) => it.kind === 'guard')
    if (filter === 'conflict') return list.filter((it) => it.kind === 'conflict')
    return list
  }, [inbox, filter, dismissedIds])

  const lowRiskCount = useMemo(
    () => (Array.isArray(inbox?.items) ? inbox.items.filter((it) => !dismissedIds.has(it.id) && it.lowRisk).length : 0),
    [inbox, dismissedIds],
  )

  const handleResolve = useCallback(async (item, action, extra = {}) => {
    if (!item) return
    setBusyId(item.id)
    setNotice(null)
    try {
      if (action === 'dismiss') {
        if (typeof transport?.resolveInboxItem === 'function') {
          await transport.resolveInboxItem({ id: item.id, item, action: 'dismiss' })
        }
        setDismissedIds((prev) => new Set([...prev, item.id]))
        return
      }
      if (typeof transport?.resolveInboxItem === 'function') {
        await transport.resolveInboxItem({ id: item.id, item, action, ...extra })
        await refreshInbox()
        setNotice(`已执行：${item.title}`)
        return
      }
      // Fallback local dispatch via onRespondAcpPermission / onAct / transport.act
      const pane = panes.find((p) => p && p.id === item.paneId) || null
      if ((action === 'approve' || action === 'reject') && pane && isAcpPane(pane) && typeof onRespondAcpPermission === 'function') {
        await onRespondAcpPermission(item.paneId, { decision: action === 'approve' ? 'allow_once' : 'reject_once' })
      } else if (item.paneId) {
        const req = action === 'interrupt'
          ? { verb: 'interrupt', pane: item.paneId }
          : {
              verb: 'answer',
              pane: item.paneId,
              text: action === 'answer' ? (extra.answer || 'y') : (action === 'reject' ? 'n' : 'y'),
              enter: true,
              expectRevision: pane?.revision,
            }
        if (typeof onAct === 'function') await onAct(req)
        else await transport?.act?.(req)
      }
      setDismissedIds((prev) => new Set([...prev, item.id]))
      setNotice(`已处理：${item.title}`)
    } catch (err) {
      setNotice(err?.message || '操作执行失败')
    } finally {
      setBusyId(null)
    }
  }, [transport, panes, onRespondAcpPermission, onAct, refreshInbox])

  const handleBatchLowRisk = useCallback(async () => {
    setBusyId('__batch__')
    setNotice(null)
    try {
      if (typeof transport?.resolveInboxItem === 'function') {
        const res = await transport.resolveInboxItem({ batchLowRisk: true })
        await refreshInbox()
        setNotice(`已一键放行 ${res?.resolvedCount ?? lowRiskCount} 项低风险审批`)
        return
      }
      const targets = (inbox?.items ?? []).filter((it) => !dismissedIds.has(it.id) && it.lowRisk)
      for (const item of targets) {
        await handleResolve(item, 'approve')
      }
      setNotice(`已一键放行 ${targets.length} 项低风险审批`)
    } catch (err) {
      setNotice(err?.message || '批量放行失败')
    } finally {
      setBusyId(null)
    }
  }, [transport, inbox, dismissedIds, lowRiskCount, refreshInbox, handleResolve])

  const handleSavePolicy = useCallback(async () => {
    setSavingPolicy(true)
    setNotice(null)
    try {
      if (typeof transport?.saveGuardPolicy === 'function') {
        const res = await transport.saveGuardPolicy(policyDraft)
        if (res?.policy) setPolicyDraft(res.policy)
        await refreshInbox()
      }
      setNotice('护栏策略已保存')
    } catch (err) {
      setNotice(err?.message || '保存护栏策略失败')
    } finally {
      setSavingPolicy(false)
    }
  }, [transport, policyDraft, refreshInbox])

  if (!open) return null

  const budget = inbox?.budgetSummary || { dailySpentUsd: 0, dailyBudgetUsd: policyDraft.dailyBudgetUsd }
  const totalCount = (inbox?.items ?? []).filter((it) => !dismissedIds.has(it.id)).length

  return (
    <div
      data-unified-inbox-drawer="root"
      role="dialog"
      aria-label="统一审批与护栏中心"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 90,
        display: 'flex',
        justifyContent: 'flex-end',
        background: 'rgba(15, 23, 42, 0.36)',
      }}
    >
      <aside
        data-unified-inbox-panel="true"
        style={{
          width: 'min(620px, 96vw)',
          height: '100%',
          background: 'var(--dsh-fleet-surface-1, #ffffff)',
          color: 'var(--dsh-fleet-text-1, #111827)',
          borderLeft: '1px solid var(--dsh-fleet-border, #e5e7eb)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <header
          style={{
            padding: '14px 16px',
            borderBottom: '1px solid var(--dsh-fleet-border, #e5e7eb)',
            background: 'var(--dsh-fleet-surface-1, #ffffff)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <IconShield size={16} />
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>统一审批与护栏中心</h2>
            <span
              data-inbox-total-badge="true"
              className="dsh-fleet-num"
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: '2px 7px',
                borderRadius: 999,
                background: 'var(--dsh-fleet-surface-2, #f3f4f6)',
                border: '1px solid var(--dsh-fleet-border, #e5e7eb)',
              }}
            >
              {totalCount}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {lowRiskCount > 0 && (
              <button
                type="button"
                data-inbox-batch-low-risk="true"
                className="dsh-fleet-btn dsh-fleet-btn--sm"
                disabled={busyId === '__batch__'}
                onClick={handleBatchLowRisk}
              >
                <IconCheck size={12} />
                <span>一键放行低风险 ({lowRiskCount})</span>
              </button>
            )}
            <button
              type="button"
              data-inbox-settings-toggle="true"
              aria-pressed={showSettings}
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => setShowSettings((v) => !v)}
            >
              <IconSlidersHorizontal size={12} />
              <span>护栏策略</span>
            </button>
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              aria-label="刷新收件箱"
              onClick={refreshInbox}
            >
              <IconRefresh size={12} />
            </button>
            {onClose && (
              <button
                type="button"
                data-inbox-close="true"
                className="dsh-fleet-btn dsh-fleet-btn--sm"
                aria-label="关闭统一收件箱"
                onClick={onClose}
              >
                <IconClose size={13} />
              </button>
            )}
          </div>
        </header>

        {/* Budget Summary + Filter Tabs */}
        <div
          style={{
            padding: '10px 16px',
            borderBottom: '1px solid var(--dsh-fleet-border, #e5e7eb)',
            background: 'var(--dsh-fleet-surface-2, #f8fafc)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconCoins size={13} />
              <span>今日消费 / 预算：</span>
              <strong className="dsh-fleet-num">
                ${Number(budget.dailySpentUsd || 0).toFixed(2)} / ${Number(budget.dailyBudgetUsd || 0).toFixed(2)}
              </strong>
            </span>
            <span style={{ color: 'var(--dsh-fleet-text-2, #6b7280)' }}>
              上下文阈值 {policyDraft.contextSpikePct}% · 卡顿 {policyDraft.stallThresholdSec}s
            </span>
          </div>

          <nav
            role="tablist"
            aria-label="收件箱分类筛选"
            className="dsh-fleet-mac-segmented dsh-fleet-mac-segmented--sm"
          >
            {FILTER_TABS.map((tab) => {
              const active = filter === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-inbox-filter={tab.key}
                  className={`dsh-fleet-mac-seg-btn ${active ? 'dsh-fleet-mac-seg-btn--active' : ''}`}
                  onClick={() => setFilter(tab.key)}
                >
                  {tab.label}
                </button>
              )
            })}
          </nav>

          {notice && (
            <div
              role="status"
              style={{
                fontSize: 12,
                padding: '6px 10px',
                borderRadius: 6,
                background: 'var(--dsh-fleet-surface-1, #ffffff)',
                border: '1px solid var(--dsh-fleet-border, #e5e7eb)',
              }}
            >
              {notice}
            </div>
          )}
        </div>

        {/* Inline Guard Policy Editor */}
        {showSettings && (
          <section
            data-guard-policy-editor="true"
            aria-label="护栏策略配置"
            style={{
              padding: '12px 16px',
              borderBottom: '1px solid var(--dsh-fleet-border, #e5e7eb)',
              background: 'var(--dsh-fleet-surface-1, #ffffff)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span>日预算上限 (USD)</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={policyDraft.dailyBudgetUsd}
                  onChange={(e) => setPolicyDraft((p) => ({ ...p, dailyBudgetUsd: Number(e.target.value) || 0 }))}
                  style={{
                    padding: '5px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--dsh-fleet-border, #d1d5db)',
                    background: 'var(--dsh-fleet-surface-2, #f9fafb)',
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span>单会话上限 (USD)</span>
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  value={policyDraft.sessionBudgetUsd}
                  onChange={(e) => setPolicyDraft((p) => ({ ...p, sessionBudgetUsd: Number(e.target.value) || 0 }))}
                  style={{
                    padding: '5px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--dsh-fleet-border, #d1d5db)',
                    background: 'var(--dsh-fleet-surface-2, #f9fafb)',
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span>单编队上限 (USD)</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={policyDraft.teamBudgetUsd}
                  onChange={(e) => setPolicyDraft((p) => ({ ...p, teamBudgetUsd: Number(e.target.value) || 0 }))}
                  style={{
                    padding: '5px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--dsh-fleet-border, #d1d5db)',
                    background: 'var(--dsh-fleet-surface-2, #f9fafb)',
                  }}
                />
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span>上下文告警阈值 (%)</span>
                <input
                  type="number"
                  min={50}
                  max={100}
                  value={policyDraft.contextSpikePct}
                  onChange={(e) => setPolicyDraft((p) => ({ ...p, contextSpikePct: Number(e.target.value) || 85 }))}
                  style={{
                    padding: '5px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--dsh-fleet-border, #d1d5db)',
                    background: 'var(--dsh-fleet-surface-2, #f9fafb)',
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span>卡顿检测阈值 (秒)</span>
                <input
                  type="number"
                  min={15}
                  max={7200}
                  value={policyDraft.stallThresholdSec}
                  onChange={(e) => setPolicyDraft((p) => ({ ...p, stallThresholdSec: Number(e.target.value) || 120 }))}
                  style={{
                    padding: '5px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--dsh-fleet-border, #d1d5db)',
                    background: 'var(--dsh-fleet-surface-2, #f9fafb)',
                  }}
                />
              </label>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, fontSize: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <GuardSwitch
                  checked={policyDraft.trustReadOnlyCommands}
                  onChange={(val) => setPolicyDraft((p) => ({ ...p, trustReadOnlyCommands: Boolean(val) }))}
                  label="自动信任只读命令"
                />
                <span>自动信任只读命令</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <GuardSwitch
                  checked={policyDraft.autoPauseOnBudget}
                  onChange={(val) => setPolicyDraft((p) => ({ ...p, autoPauseOnBudget: Boolean(val) }))}
                  label="超预算自动暂停"
                />
                <span>超预算自动暂停</span>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                data-guard-policy-save="true"
                className="dsh-fleet-queue-action dsh-fleet-queue-action--primary"
                disabled={savingPolicy}
                onClick={handleSavePolicy}
              >
                {savingPolicy ? '保存中...' : '保存策略'}
              </button>
            </div>
          </section>
        )}

        {/* Actionable Inbox Cards List (nesting <= 2) */}
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '12px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            background: 'var(--dsh-fleet-surface-2, #f8fafc)',
          }}
        >
          {visibleItems.length === 0 ? (
            <div
              data-inbox-empty="true"
              style={{
                padding: '32px 16px',
                textAlign: 'center',
                fontSize: 13,
                color: 'var(--dsh-fleet-text-2, #6b7280)',
                background: 'var(--dsh-fleet-surface-1, #ffffff)',
                borderRadius: 10,
                border: '1px solid var(--dsh-fleet-border, #e5e7eb)',
              }}
            >
              当前分类下暂无待处理审批或护栏告警
            </div>
          ) : visibleItems.map((item) => {
            const isBusy = busyId === item.id
            const diffText = typeof item.diff === 'string' ? item.diff : (item.diff?.diffText || '')
            const diffFiles = Array.isArray(item.diff?.files) ? item.diff.files : null
            const answerVal = answerDrafts[item.id] ?? ''

            return (
              <article
                key={item.id}
                data-inbox-card={item.kind}
                data-inbox-low-risk={item.lowRisk ? 'true' : 'false'}
                style={{
                  background: 'var(--dsh-fleet-surface-1, #ffffff)',
                  border: '1px solid var(--dsh-fleet-border, #e5e7eb)',
                  borderLeft: `3px solid ${severityToneColor(item.severity)}`,
                  borderRadius: 10,
                  padding: '12px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    {categoryIcon(item)}
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        textTransform: 'uppercase',
                        padding: '1px 6px',
                        borderRadius: 4,
                        background: 'var(--dsh-fleet-surface-2, #f3f4f6)',
                        border: '1px solid var(--dsh-fleet-border, #e5e7eb)',
                      }}
                    >
                      {item.engine || item.kind}
                    </span>
                    <strong style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.title}
                    </strong>
                  </div>
                  {item.lowRisk && (
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: '#059669',
                        padding: '1px 6px',
                        borderRadius: 999,
                        background: '#ecfdf5',
                        flexShrink: 0,
                      }}
                    >
                      低风险只读
                    </span>
                  )}
                </div>

                <div style={{ fontSize: 12, color: 'var(--dsh-fleet-text-2, #4b5563)', lineHeight: 1.5 }}>
                  {item.summary}
                </div>

                {(diffText || diffFiles) && (
                  <UnifiedDiffViewer
                    compact
                    diffText={diffText}
                    files={diffFiles}
                  />
                )}

                {item.isElicitation && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      type="text"
                      placeholder="输入直接回复内容..."
                      value={answerVal}
                      onChange={(e) => setAnswerDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                      style={{
                        flex: 1,
                        padding: '5px 8px',
                        fontSize: 12,
                        borderRadius: 6,
                        border: '1px solid var(--dsh-fleet-border, #d1d5db)',
                        background: 'var(--dsh-fleet-surface-2, #f9fafb)',
                      }}
                    />
                    <button
                      type="button"
                      className="dsh-fleet-queue-action dsh-fleet-queue-action--primary"
                      disabled={isBusy || !answerVal.trim()}
                      onClick={() => handleResolve(item, 'answer', { answer: answerVal.trim() })}
                    >
                      回复
                    </button>
                  </div>
                )}

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  {(item.kind === 'approval' || item.kind === 'bot-card') && !item.isElicitation && (
                    <>
                      <button
                        type="button"
                        className="dsh-fleet-queue-action dsh-fleet-queue-action--primary"
                        disabled={isBusy}
                        onClick={() => handleResolve(item, item.kind === 'bot-card' ? 'resolve-card' : 'approve')}
                      >
                        批准
                      </button>
                      <button
                        type="button"
                        className="dsh-fleet-queue-action"
                        disabled={isBusy}
                        onClick={() => handleResolve(item, 'reject')}
                      >
                        拒绝
                      </button>
                    </>
                  )}
                  {item.recommendedAction === 'pause-team' && item.teamId && (
                    <button
                      type="button"
                      className="dsh-fleet-queue-action dsh-fleet-queue-action--primary"
                      disabled={isBusy}
                      onClick={() => handleResolve(item, 'pause-team')}
                    >
                      暂停编队
                    </button>
                  )}
                  {item.paneId && (
                    <>
                      <button
                        type="button"
                        className="dsh-fleet-queue-action"
                        disabled={isBusy}
                        onClick={() => handleResolve(item, 'interrupt')}
                      >
                        <IconStop size={11} />
                        <span>中断</span>
                      </button>
                      {onOpenNativeChat && (
                        <button
                          type="button"
                          className="dsh-fleet-queue-action"
                          onClick={() => {
                            onOpenNativeChat(item.paneId)
                            onClose?.()
                          }}
                        >
                          <IconMessage size={11} />
                          <span>打开对话</span>
                        </button>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    className="dsh-fleet-queue-action"
                    disabled={isBusy}
                    onClick={() => handleResolve(item, 'dismiss')}
                  >
                    忽略
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      </aside>
    </div>
  )
}
