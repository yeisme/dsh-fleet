/**
 * V19 Fleet Control Shell:
 * Strictly 4 top-level views (`监控大盘` | `拓扑结构` | `编队管理` | `连接管理`),
 * global Approval/Conflict modal, ⌘K command palette, Spawn drawer,
 * and direct jump-to-DSH-native-chat (`openNativeChat`) across all views.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ATTENTION_GROUPS,
  attentionGroup,
  formatElapsed,
  sortByAttention,
} from '../../shared/fleet/attention.js'
import {
  findBridgeSessionIdByPaneId,
  requestBridgeOpenSession,
} from '../bridge/fleet-bridge-store.js'
import {
  IconBarChart,
  IconCommand,
  IconCpu,
  IconGitConflict,
  IconMessage,
  IconMore,
  IconNetwork,
  IconPanelRight,
  IconPlug,
  IconPlus,
  IconServer,
  IconShield,
  IconWorkflow,
  IconZap,
} from '../fleet/icons.jsx'
import { ApprovalInboxModal } from '../fleet/approval-inbox.jsx'
import { FleetCommandPalette } from '../fleet/command-palette.jsx'
import { ConnectionsHub } from '../fleet/connections-panel.jsx'
import { paneDisplayTitle } from '../fleet/hover-card.jsx'
import { MonitorView } from '../features/monitor/index.js'
import {
  POLICY_OPTIONS,
  engineMetaFor,
  isHerdrPane,
  resolveNativeSessionIdForPane,
} from '../fleet/pane-helpers.js'
import { ensureFleetStyles } from '../fleet/styles.js'
import { TopologyView } from '../fleet/topology-view.jsx'
import { AppleSelect } from '../ui/primitives/apple-select.jsx'
import { createEntityStore } from '../state/entity-store.js'
import { useAdaptiveInterval } from '../state/selectors.js'
import { FixtureTransport, LiveTransport, SCENARIO_NAMES } from '../fleet/transport.js'
import { TeamsView } from '../features/teams/index.jsx'
import { MultiAgentWaterfall } from '../features/teams/team-waterfall.jsx'

// V19_TEAMS_VIEW_MOUNT
const DEFAULT_TEAMS_VIEW = TeamsView
const DEFAULT_WATERFALL_VIEW = MultiAgentWaterfall

export const FLEET_PAGE_VIEWS = Object.freeze(['monitor', 'topology', 'teams', 'connections'])

const VALID_VIEWS = new Set(FLEET_PAGE_VIEWS)
const POLICY_LABEL_MAP = Object.fromEntries(POLICY_OPTIONS.map((o) => [o.value, o.label]))
const SEEN_STORAGE_KEY = 'dsh-fleet:seen-completions'

const SPAWN_UI_KINDS = [
  { value: 'claude', label: 'claude' },
  { value: 'codex', label: 'codex' },
  { value: 'pi', label: 'pi' },
  { value: 'opencode', label: 'opencode' },
]

export function normalizePageView(raw, fallback = 'monitor') {
  const key = String(raw ?? '').trim().toLowerCase()
  if (VALID_VIEWS.has(key)) return key
  return VALID_VIEWS.has(fallback) ? fallback : 'monitor'
}

function loadSeenMap() {
  try {
    const raw = globalThis.localStorage?.getItem(SEEN_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function SpawnAgentDrawer({ defaultCwd, machines = [], onClose, onSpawn }) {
  const [kind, setKind] = useState('claude')
  const [targetMachine, setTargetMachine] = useState('local')
  const [cwd, setCwd] = useState(() => defaultCwd || '~/workspace')
  const [name, setName] = useState('')
  const [worktree, setWorktree] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState(null)

  const remoteOptions = useMemo(
    () => (machines ?? []).filter((m) => m && m.label && m.label !== 'local'),
    [machines],
  )
  const isRemoteTarget = targetMachine !== 'local'
  const previewName = name.trim() || `dsh-${kind}`
  const cleanCwd = cwd.trim().replace(/\/+$/, '') || '~/workspace'

  async function handleSubmit(e) {
    e.preventDefault()
    const targetCwd = cwd.trim()
    if (!targetCwd || submitting) {
      setFormError('请输入有效的工作目录（cwd）')
      return
    }
    setFormError(null)
    setSubmitting(true)
    try {
      const payload = {
        kind,
        cwd: targetCwd,
        worktree: isRemoteTarget ? false : worktree,
      }
      if (isRemoteTarget) payload.machine = targetMachine
      if (name.trim()) payload.name = name.trim()
      if (prompt.trim()) payload.prompt = prompt.trim()
      const res = await onSpawn(payload)
      if (res?.ok) {
        setName('')
        setPrompt('')
        setWorktree(false)
        setTargetMachine('local')
        onClose()
      } else {
        setFormError(res?.message || `派发失败：${res?.error ?? res?.reason ?? 'unknown'}`)
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="dsh-fleet-spawn-drawer" aria-label="新建 Agent">
      <div className="dsh-fleet-bot-drawer-head">
        <strong>新建 Agent</strong>
        <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={onClose}>
          关闭
        </button>
      </div>
      <form className="dsh-fleet-bot-form" onSubmit={handleSubmit}>
        <div className="dsh-fleet-spawn-grid">
          <label className="dsh-fleet-field">
            <span>Agent 类型</span>
            <AppleSelect className="dsh-fleet-input" value={kind} onChange={setKind} disabled={submitting} ariaLabel="Agent 类型" options={SPAWN_UI_KINDS} />
          </label>
          <label className="dsh-fleet-field">
            <span>目标主机</span>
            <AppleSelect
              className="dsh-fleet-input"
              value={targetMachine}
              onChange={(nextValue) => { setTargetMachine(nextValue); if (nextValue !== 'local') setWorktree(false) }}
              disabled={submitting}
              ariaLabel="目标主机"
              options={[{ value: 'local', label: '本机 (local)' }, ...remoteOptions.map((m) => {
                const usable = m.fleetEnabled && m.status === 'connected' && !m.readOnly
                const suffix = m.readOnly ? '（只读保护）' : m.fleetEnabled && m.status === 'connected' ? '' : '（未连接）'
                return { value: m.label, label: m.label + suffix, disabled: !usable }
              })]}
            />
          </label>
          <label className="dsh-fleet-field">
            <span>工作目录 (cwd) *</span>
            <input
              type="text"
              className="dsh-fleet-input"
              value={cwd}
              onChange={(e) => setCwd(e.target.value)}
              placeholder="~/workspace"
              disabled={submitting}
            />
          </label>
          <label className="dsh-fleet-field">
            <span>名称 (可选)</span>
            <input
              type="text"
              className="dsh-fleet-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如 feat-auth"
              disabled={submitting}
            />
          </label>
        </div>

        <label className="dsh-fleet-spawn-check">
          <input
            type="checkbox"
            checked={!isRemoteTarget && worktree}
            onChange={(e) => setWorktree(e.target.checked)}
            disabled={submitting || isRemoteTarget}
          />
          <span>新建 Git Worktree 隔离</span>
          {isRemoteTarget ? (
            <span className="dsh-fleet-spawn-hint">远程主机派发将直接使用目标路径</span>
          ) : worktree && (
            <span className="dsh-fleet-spawn-hint">
              {cleanCwd}/.worktrees/{previewName}
            </span>
          )}
        </label>

        <label className="dsh-fleet-field">
          <span>初始指令 (可选)</span>
          <textarea
            className="dsh-fleet-spawn-textarea"
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="启动后自动发送给该 Agent 的首条任务指令…"
            disabled={submitting}
          />
        </label>

        {formError && (
          <div className="dsh-fleet-bot-error" role="alert">{formError}</div>
        )}

        <div className="dsh-fleet-bot-form-foot">
          <span className="dsh-fleet-spawn-hint">
            启动后自动同步到舰队列表，Esc 可随时收起抽屉
          </span>
          <button
            type="submit"
            className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm"
            disabled={submitting || !cwd.trim()}
          >
            {submitting ? '启动中…' : '立即派发'}
          </button>
        </div>
      </form>
    </section>
  )
}

function BuiltinTeamsFallback({ panes = [], onOpenNativeChat, onNavigateView, onOpenSpawn }) {
  const grouped = useMemo(() => {
    const map = new Map()
    for (const p of (Array.isArray(panes) ? panes : [])) {
      if (!p || p.agent === null) continue
      const key = p.teamId || p.rootSessionId || p.parentSessionId || null
      if (!key) continue
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(p)
    }
    return [...map.entries()]
  }, [panes])

  return (
    <section
      className="dsh-fleet-monitor-scroll"
      data-fleet-view="teams"
      aria-label="编队管理"
    >
      <div className="dsh-fleet-monitor-card">
        <div className="dsh-fleet-monitor-card-head">
          <div className="dsh-fleet-monitor-card-title-group">
            <strong className="dsh-fleet-monitor-card-title">编队管理</strong>
            <span className="dsh-fleet-monitor-card-meta dsh-fleet-num">
              {grouped.length > 0 ? `${grouped.length} 个活跃编队` : '按团队聚合 DSH 原生、ACP 与 Herdr Agent'}
            </span>
          </div>
          <div className="dsh-fleet-monitor-card-actions" style={{ display: 'inline-flex', gap: 6 }}>
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => onNavigateView?.('topology')}>
              <IconNetwork size={12} />
              <span>查看编队拓扑</span>
            </button>
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm" onClick={onOpenSpawn}>
              <IconPlus size={12} />
              <span>新建 Agent</span>
            </button>
          </div>
        </div>
        {grouped.length === 0 ? (
          <div className="dsh-fleet-session-empty">
            当前暂无检测到编队成员；可前往拓扑结构查看子代理关系，或新建 Agent 开始协作。
          </div>
        ) : (
          <div className="dsh-fleet-session-table">
            {grouped.map(([teamKey, members]) => (
              <div key={teamKey} style={{ padding: '8px 0', borderBottom: '1px solid var(--fl-edge)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong style={{ fontSize: 12.5 }}>编队 · {teamKey}</strong>
                  <span className="dsh-fleet-pill dsh-fleet-num">{members.length} 成员</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {members.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className="dsh-fleet-btn dsh-fleet-btn--sm"
                      onClick={() => onOpenNativeChat?.(m)}
                    >
                      <IconMessage size={11} />
                      <span>{paneDisplayTitle(m)}</span>
                      <span className="dsh-fleet-pill">{engineMetaFor(m).shortLabel}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

export function FleetView({
  transport: externalTransport,
  initialMode = 'live',
  initialView = 'monitor',
  requestedView = null,
  initialSelectedId = null,
  onOpenNativeChat = null,
  onPinToRightPane = null,
  onOpenOfficialTerminal = null,
  onOpenDshFile = null,
  jumpSignal = 0,
  conflicts: externalConflicts = null,
  onOpenApprovalInbox = null,
  TeamsViewComponent = DEFAULT_TEAMS_VIEW,
  WaterfallComponent = DEFAULT_WATERFALL_VIEW,
}) {
  const [mode, setMode] = useState(externalTransport ? 'custom' : initialMode)
  const [pageView, setPageView] = useState(() => normalizePageView(requestedView ?? initialView, 'monitor'))
  const [monitorPerspective, setMonitorPerspective] = useState('overview')
  const [telemetry, setTelemetry] = useState(null)
  const [diagnostics, setDiagnostics] = useState(null)
  const [state, setState] = useState(null)
  const [selectedId, setSelectedId] = useState(initialSelectedId)
  const [seen] = useState(loadSeenMap)
  const [clockTick, setClockTick] = useState(() => Date.now())
  const [spawnDrawerOpen, setSpawnDrawerOpen] = useState(false)
  const [topbarMoreOpen, setTopbarMoreOpen] = useState(false)
  const topbarMoreRef = useRef(null)
  const [machines, setMachines] = useState([])
  const [toast, setToast] = useState(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [approvalInboxOpen, setApprovalInboxOpen] = useState(false)
  const [approvalInboxTab, setApprovalInboxTab] = useState(null)
  const [conflictsData, setConflictsData] = useState(null)
  const [conflictsLoading, setConflictsLoading] = useState(false)

  const toastTimerRef = useRef(null)
  const entityStoreRef = useRef(null)

  useEffect(() => {
    if (requestedView) {
      setPageView(normalizePageView(requestedView, 'monitor'))
    }
  }, [requestedView])

  const showToast = useCallback((nextToast, durationMs = 5000) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToast(nextToast)
    if (durationMs > 0) {
      toastTimerRef.current = setTimeout(() => {
        setToast(null)
        toastTimerRef.current = null
      }, durationMs)
    }
  }, [])

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
  }, [])

  useEffect(() => {
    if (!topbarMoreOpen) return undefined
    const doc = globalThis.document
    if (!doc) return undefined
    const onPointerDown = (e) => {
      if (topbarMoreRef.current?.contains(e.target)) return
      if (e.target?.closest?.('[data-fl-portal]')) return
      setTopbarMoreOpen(false)
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setTopbarMoreOpen(false)
    }
    doc.addEventListener('pointerdown', onPointerDown)
    doc.addEventListener('keydown', onKeyDown)
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown)
      doc.removeEventListener('keydown', onKeyDown)
    }
  }, [topbarMoreOpen])

  useEffect(() => {
    ensureFleetStyles()
  }, [])

  const transport = useMemo(() => {
    if (externalTransport) return externalTransport
    if (mode === 'live') return new LiveTransport()
    return new FixtureTransport({ scenario: SCENARIO_NAMES.includes(mode) ? mode : 'busy' })
  }, [externalTransport, mode])

  useEffect(() => {
    const unsubscribe = transport.subscribe((nextState) => {
      setState(nextState)
      if (!entityStoreRef.current) entityStoreRef.current = createEntityStore(nextState)
      else entityStoreRef.current.applySnapshot(nextState)
      globalThis.__fleetEntityStore = entityStoreRef.current
    })
    return () => {
      unsubscribe()
      if (!externalTransport) transport.close()
    }
  }, [transport, externalTransport])

  useAdaptiveInterval(() => setClockTick(Date.now()), 5000, {
    enabled: true,
    pauseWhenHidden: true,
    immediateOnVisible: true,
  })

  const clockOffset = state ? state.now - clockTick : 0
  const now = clockTick + (Math.abs(clockOffset) > 60_000 ? clockOffset : 0)

  const allPanes = state?.panes ?? []
  const paneById = useMemo(() => new Map(allPanes.filter(Boolean).map((p) => [p.id, p])), [allPanes])

  const orderedPanes = useMemo(
    () => sortByAttention(allPanes, { now, seen }),
    [allPanes, now, seen],
  )

  useEffect(() => {
    if (allPanes.length === 0) {
      setSelectedId(null)
      return
    }
    if (!selectedId || !allPanes.some((p) => p.id === selectedId)) {
      const firstAgent = orderedPanes.find((p) => p.agent !== null) ?? orderedPanes[0]
      setSelectedId(firstAgent?.id ?? null)
    }
  }, [allPanes, selectedId, orderedPanes])

  const selectedPane = useMemo(
    () => (selectedId ? (paneById.get(selectedId) ?? null) : null),
    [paneById, selectedId],
  )

  const handleOpenNativeChat = useCallback((paneOrSessionId) => {
    if (!paneOrSessionId) return false
    const resolvedPane = typeof paneOrSessionId === 'string'
      ? (paneById.get(paneOrSessionId) ?? null)
      : paneOrSessionId
    if (resolvedPane?.id) setSelectedId(resolvedPane.id)
    if (typeof onOpenNativeChat === 'function') {
      onOpenNativeChat(resolvedPane || paneOrSessionId)
      return true
    }
    const targetSessionId = resolveNativeSessionIdForPane(
      resolvedPane || paneOrSessionId,
      findBridgeSessionIdByPaneId,
    )
    if (targetSessionId && requestBridgeOpenSession(targetSessionId)) {
      return true
    }
    if (resolvedPane && isHerdrPane(resolvedPane) && typeof onPinToRightPane === 'function') {
      onPinToRightPane(resolvedPane.id)
      showToast({ kind: 'info', text: `未找到桥接原生会话，已在右栏打开 ${paneDisplayTitle(resolvedPane)}` })
      return true
    }
    showToast({ kind: 'info', text: '当前会话尚未绑定到 DSH 侧栏对话，可在「连接管理」同步工作区。' })
    return false
  }, [paneById, onOpenNativeChat, onPinToRightPane, showToast])

  const effectiveConflicts = externalConflicts ?? conflictsData
  const blockedCount = useMemo(
    () => allPanes.filter((p) => p && p.agent !== null && (p.status === 'blocked' || (Array.isArray(p.pendingApprovals) && p.pendingApprovals.length > 0))).length,
    [allPanes],
  )
  const conflictCount = useMemo(() => {
    if (Array.isArray(effectiveConflicts)) return effectiveConflicts.length
    if (effectiveConflicts && typeof effectiveConflicts === 'object') {
      if (Number.isFinite(effectiveConflicts.conflictCount)) return effectiveConflicts.conflictCount
      if (Array.isArray(effectiveConflicts.conflicts)) return effectiveConflicts.conflicts.length
    }
    return 0
  }, [effectiveConflicts])

  const jumpNextAttention = useCallback(() => {
    const candidates = orderedPanes.filter((p) => attentionGroup(p, { now, seen }) <= ATTENTION_GROUPS.stalled)
    if (candidates.length === 0) return false
    const idx = candidates.findIndex((p) => p.id === selectedId)
    const next = candidates[(idx + 1) % candidates.length]
    setSelectedId(next.id)
    handleOpenNativeChat(next)
    return true
  }, [orderedPanes, now, seen, selectedId, handleOpenNativeChat])

  useEffect(() => {
    if (jumpSignal > 0) jumpNextAttention()
  }, [jumpSignal, jumpNextAttention])

  const refreshConflicts = useCallback(async (opts = undefined) => {
    if (externalConflicts !== null && externalConflicts !== undefined) return externalConflicts
    if (mode !== 'live' && mode !== 'custom') {
      setConflictsData(null)
      return null
    }
    if (typeof transport?.getConflicts !== 'function') return null
    const force = Boolean(opts && typeof opts === 'object' && opts.force === true)
    setConflictsLoading(true)
    try {
      const res = await transport.getConflicts({ force, scope: 'conflicts' })
      if (res?.ok) {
        setConflictsData(res)
        return res
      }
    } catch { /* ignore transient conflict radar errors */ } finally {
      setConflictsLoading(false)
    }
    return null
  }, [externalConflicts, mode, transport])

  useEffect(() => {
    if (externalConflicts !== null && externalConflicts !== undefined) return undefined
    if (mode !== 'live' && mode !== 'custom') return undefined
    void refreshConflicts()
    return () => {
      transport?.cancelScope?.('conflicts')
    }
  }, [externalConflicts, mode, transport, refreshConflicts])

  useAdaptiveInterval(() => { void refreshConflicts() }, 20_000, {
    enabled: (externalConflicts === null || externalConflicts === undefined) && (mode === 'live' || mode === 'custom'),
    pauseWhenHidden: true,
    immediateOnVisible: true,
  })

  const openApprovalInbox = useCallback((preferredTab = null) => {
    const resolvedTab = preferredTab === 'conflicts' || preferredTab === 'approvals'
      ? preferredTab
      : (blockedCount === 0 && conflictCount > 0 ? 'conflicts' : 'approvals')
    setPaletteOpen(false)
    setApprovalInboxTab(resolvedTab)
    setApprovalInboxOpen(true)
    onOpenApprovalInbox?.({ tab: resolvedTab, blockedCount, conflictCount })
    if (externalConflicts === null || externalConflicts === undefined) {
      void refreshConflicts({ force: true })
    }
  }, [blockedCount, conflictCount, onOpenApprovalInbox, externalConflicts, refreshConflicts])

  useEffect(() => {
    function onKeyDown(e) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && String(e.key || '').toLowerCase() === 'k') {
        e.preventDefault()
        setApprovalInboxOpen(false)
        setPaletteOpen((v) => !v)
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && String(e.key || '').toLowerCase() === 'a') {
        e.preventDefault()
        if (approvalInboxOpen) setApprovalInboxOpen(false)
        else openApprovalInbox()
        return
      }
      const tag = e.target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'Escape') {
        if (approvalInboxOpen) {
          e.preventDefault()
          setApprovalInboxOpen(false)
          return
        }
        if (paletteOpen) {
          e.preventDefault()
          setPaletteOpen(false)
          return
        }
        if (spawnDrawerOpen) {
          e.preventDefault()
          setSpawnDrawerOpen(false)
        }
      }
    }
    globalThis.window?.addEventListener('keydown', onKeyDown)
    return () => globalThis.window?.removeEventListener('keydown', onKeyDown)
  }, [spawnDrawerOpen, paletteOpen, approvalInboxOpen, openApprovalInbox])

  const handleOpenPaneTerminal = useCallback((paneOrId) => {
    const target = typeof paneOrId === 'string' ? paneById.get(paneOrId) : paneOrId
    if (!target) return
    if (typeof onOpenOfficialTerminal === 'function') {
      onOpenOfficialTerminal(target)
      return
    }
    if (typeof onPinToRightPane === 'function') {
      onPinToRightPane(target.id)
      return
    }
    handleOpenNativeChat(target)
  }, [paneById, onOpenOfficialTerminal, onPinToRightPane, handleOpenNativeChat])

  const handleOpenDiff = useCallback((paneOrId) => {
    const target = typeof paneOrId === 'string' ? paneById.get(paneOrId) : paneOrId
    if (!target) return
    if (typeof onPinToRightPane === 'function' && isHerdrPane(target)) {
      onPinToRightPane(target.id)
      return
    }
    handleOpenNativeChat(target)
  }, [paneById, onPinToRightPane, handleOpenNativeChat])

  const handleOpenFile = useCallback((req) => {
    const rawTarget = typeof req === 'string' ? req : (req?.target || req?.file || '')
    if (!rawTarget) return
    if (typeof onOpenDshFile === 'function') {
      onOpenDshFile(rawTarget)
    }
  }, [onOpenDshFile])

  const handleZoomPane = useCallback(async (paneId) => {
    if (!paneId) return
    if (typeof transport?.terminalLayout === 'function') {
      const res = await transport.terminalLayout(paneId, { action: 'zoom-toggle' })
      if (res?.ok) showToast({ kind: 'info', text: `已切换面板 ${paneId} 缩放` })
    }
  }, [transport, showToast])

  const handleAct = useCallback((req) => transport.act(req), [transport])

  const handleRespondAcpPermission = useCallback(async (paneId, payload = {}) => {
    if (typeof transport?.respondAcpPermission === 'function') {
      return await transport.respondAcpPermission(paneId, payload)
    }
    return { ok: false, status: 501, reason: 'unsupported', message: 'ACP permission responder unavailable' }
  }, [transport])

  const handleRenamePane = useCallback(async (paneId, newTitle) => {
    const clean = String(newTitle ?? '').trim()
    if (!paneId || !clean) {
      return { ok: false, reason: 'invalid-request', message: '名称不能为空' }
    }
    let res
    if (typeof transport?.renamePane === 'function') {
      res = await transport.renamePane(paneId, clean)
    } else {
      res = { ok: false, reason: 'unsupported', message: '当前传输层不支持重命名' }
    }
    if (res?.ok) {
      setState((prev) => {
        if (!prev || !Array.isArray(prev.panes)) return prev
        return {
          ...prev,
          panes: prev.panes.map((p) => (p.id === paneId ? { ...p, sessionTitle: clean } : p)),
        }
      })
      showToast({ kind: 'success', text: `已将面板重命名为「${clean}」` })
    } else {
      showToast({ kind: 'error', text: res?.message || `重命名失败：${res?.reason ?? 'unknown'}` })
    }
    return res
  }, [transport, showToast])

  const handleSetPolicy = useCallback(async (nextPolicy) => {
    if (typeof transport?.setPolicy !== 'function') return null
    const res = await transport.setPolicy(nextPolicy)
    if (res?.ok) {
      showToast({ kind: 'success', text: `安全锁已切换为：${POLICY_LABEL_MAP[nextPolicy] ?? nextPolicy}` })
    } else {
      showToast({ kind: 'error', text: res?.message || `切换写策略失败：${res?.reason ?? 'unknown'}` })
    }
    return res
  }, [transport, showToast])

  const handleSpawn = useCallback(async (spec) => {
    if (typeof transport?.spawn !== 'function') {
      return { ok: false, reason: 'unsupported', message: '当前传输层不支持派发 Agent' }
    }
    const res = await transport.spawn(spec)
    if (res?.ok) {
      const paneId = typeof res.pane === 'string' ? res.pane : res.pane?.id
      const label = res.name ? `@${res.name}` : (paneId || spec.kind)
      if (paneId) setSelectedId(paneId)
      showToast({
        kind: 'success',
        text: `已派发 ${res.kind || spec.kind} Agent：${label}${res.worktree ? ` · worktree ${res.worktree}` : ''}`,
        targetPaneId: paneId || undefined,
        targetLabel: label,
      })
    } else {
      showToast({
        kind: 'error',
        text: res?.message || `派发 Agent 失败：${res?.reason ?? 'unknown'}`,
      })
    }
    return res
  }, [transport, showToast])

  const originBase = useMemo(
    () => (transport?.baseUrl || '').replace(/\/plugin\/fleet\/?$/, ''),
    [transport?.baseUrl],
  )

  const refreshMachines = useCallback(async ({ refresh = false } = {}) => {
    if (typeof transport?.getMachines !== 'function') return
    try {
      const res = await transport.getMachines({ refresh })
      if (res?.ok && Array.isArray(res.machines)) {
        setMachines(res.machines)
      }
    } catch { /* ignore transient machine poll errors */ }
  }, [transport])

  useEffect(() => {
    void refreshMachines()
  }, [refreshMachines])

  useAdaptiveInterval(() => { void refreshMachines() }, 15_000, {
    enabled: pageView === 'connections',
    pauseWhenHidden: true,
    immediateOnVisible: true,
  })

  const isLiveLikeMode = mode === 'live' || mode === 'custom'

  const refreshTelemetry = useCallback(async (opts = undefined) => {
    if (!isLiveLikeMode) {
      setTelemetry(null)
      return null
    }
    const section = typeof opts === 'string'
      ? opts
      : (typeof opts?.section === 'string' ? opts.section : monitorPerspective)
    const force = Boolean(opts && typeof opts === 'object' && opts.force === true)
    try {
      if (typeof transport?.getTelemetry === 'function') {
        const data = await transport.getTelemetry({ section, force, scope: 'route:monitor' })
        if (data?.ok) setTelemetry(data)
        return data
      }
    } catch { /* fallback telemetry derived from state */ }
    return null
  }, [isLiveLikeMode, transport, monitorPerspective])

  const refreshDiagnostics = useCallback(async (opts = undefined) => {
    if (!isLiveLikeMode) {
      setDiagnostics(null)
      return null
    }
    if (typeof transport?.getDiagnostics !== 'function') return null
    const force = Boolean(opts && typeof opts === 'object' && opts.force === true)
    try {
      const data = await transport.getDiagnostics({ force, scope: 'route:monitor' })
      if (data?.ok) {
        setDiagnostics(data)
        return data
      }
    } catch { /* ignore when diagnostics route unavailable */ }
    return null
  }, [isLiveLikeMode, transport])

  const handleClearCache = useCallback(async (namespace = undefined) => {
    const ns = typeof namespace === 'string' && namespace.trim() ? namespace.trim() : undefined
    transport?.clearClientCache?.(ns)
    let res = null
    if (typeof transport?.clearCache === 'function') {
      try {
        res = await transport.clearCache(ns)
      } catch { res = null }
    }
    await Promise.all([
      refreshDiagnostics({ force: true }),
      refreshTelemetry({ force: true }),
    ])
    showToast({
      kind: res?.ok === false ? 'error' : 'success',
      text: res?.ok === false
        ? (res?.message || '清空缓存失败')
        : (ns ? `已清空 ${ns} 缓存` : '已清空运行缓存并刷新诊断'),
    })
    return res
  }, [transport, refreshDiagnostics, refreshTelemetry, showToast])

  const handleSyncWorkspaces = useCallback(async () => {
    let res = null
    if (typeof transport?.reconcileWorkspaceSync === 'function') {
      try {
        res = await transport.reconcileWorkspaceSync()
      } catch { res = { ok: false, message: '工作区同步服务暂不可用' } }
    }
    showToast({
      kind: res?.ok === false ? 'error' : 'success',
      text: res?.ok === false
        ? (res?.message || '同步 DSH 工作区失败')
        : '已立即同步 DSH 工作区与桥接会话',
    })
    return res
  }, [transport, showToast])

  useEffect(() => {
    if (pageView !== 'monitor') {
      transport?.cancelScope?.('route:monitor')
      return undefined
    }
    void refreshTelemetry()
    if (monitorPerspective === 'perf' || monitorPerspective === 'overview') {
      void refreshDiagnostics()
    }
    return () => {
      transport?.cancelScope?.('route:monitor')
    }
  }, [pageView, monitorPerspective, transport, refreshTelemetry, refreshDiagnostics])

  useAdaptiveInterval(() => { void refreshTelemetry() }, 5000, {
    enabled: pageView === 'monitor' && isLiveLikeMode,
    pauseWhenHidden: true,
    immediateOnVisible: true,
  })

  useAdaptiveInterval(() => { void refreshDiagnostics() }, 5000, {
    enabled: pageView === 'monitor' && monitorPerspective === 'perf' && isLiveLikeMode,
    pauseWhenHidden: true,
    immediateOnVisible: true,
  })

  const connectedRemoteCount = useMemo(
    () => machines.filter((m) => m.fleetEnabled && m.status === 'connected').length,
    [machines],
  )

  const health = state?.health
  const counts = state?.counts
  const isOfflineNeverConnected = state && !health?.connected && !state.stale && allPanes.length === 0
  const isStale = state && !health?.connected && state.stale
  const isUnsupportedProtocol = state && state.protocol !== 1
  const isCalm = state && health?.connected && (counts?.agents ?? 0) > 0
    && counts.blocked === 0 && counts.working === 0 && counts.done === 0

  return (
    <div className="dsh-fleet-root" data-dsh-fleet-control-room="">
      {/* Top Bar — Strictly 4 Tabs */}
      <header className="dsh-fleet-topbar">
        <div className="dsh-fleet-topbar-left">
          <span className="dsh-fleet-brand dsh-fleet-brand--iconized">
            <IconCpu size={15} />
            <span>Agent 舰队</span>
          </span>
          <nav className="dsh-fleet-tabs dsh-fleet-tabs--topbar" role="tablist" aria-label="舰队视图切换">
            <button
              type="button"
              role="tab"
              data-fleet-nav="monitor"
              aria-selected={pageView === 'monitor'}
              className={`dsh-fleet-tab ${pageView === 'monitor' ? 'dsh-fleet-tab--active' : ''}`}
              onClick={() => setPageView('monitor')}
            >
              <IconBarChart size={13} />
              <span>监控大盘</span>
            </button>
            <button
              type="button"
              role="tab"
              data-fleet-nav="topology"
              aria-selected={pageView === 'topology'}
              className={`dsh-fleet-tab ${pageView === 'topology' ? 'dsh-fleet-tab--active' : ''}`}
              onClick={() => setPageView('topology')}
            >
              <IconNetwork size={13} />
              <span>拓扑结构</span>
            </button>
            <button
              type="button"
              role="tab"
              data-fleet-nav="teams"
              aria-selected={pageView === 'teams'}
              className={`dsh-fleet-tab ${pageView === 'teams' ? 'dsh-fleet-tab--active' : ''}`}
              onClick={() => setPageView('teams')}
            >
              <IconWorkflow size={13} />
              <span>编队管理</span>
            </button>
            <button
              type="button"
              role="tab"
              data-fleet-nav="connections"
              aria-selected={pageView === 'connections'}
              className={`dsh-fleet-tab ${pageView === 'connections' ? 'dsh-fleet-tab--active' : ''}`}
              onClick={() => setPageView('connections')}
            >
              <IconPlug size={13} />
              <span>连接管理</span>
              {connectedRemoteCount > 0 && (
                <span className="dsh-fleet-pill dsh-fleet-pill--passed dsh-fleet-num">{connectedRemoteCount}</span>
              )}
            </button>
          </nav>
          {(state?.machine?.label || counts) && (
            <div className="dsh-fleet-stat-strip dsh-fleet-topbar-status dsh-fleet-num" aria-label="实时运行状态">
              {state?.machine?.label && (
                <span className="dsh-fleet-topbar-host">{state.machine.label}</span>
              )}
              {counts && counts.blocked > 0 && (
                <>
                  {state?.machine?.label && <span className="dsh-fleet-topbar-sep" aria-hidden="true">·</span>}
                  <span className="dsh-fleet-stat-item">
                    <span className="dsh-fleet-dot dsh-fleet-dot--blocked" /> {counts.blocked} 待审批
                  </span>
                </>
              )}
              {counts && counts.working > 0 && (
                <>
                  {(state?.machine?.label || counts.blocked > 0) && <span className="dsh-fleet-topbar-sep" aria-hidden="true">·</span>}
                  <span className="dsh-fleet-stat-item">
                    <span className="dsh-fleet-dot dsh-fleet-dot--working" /> {counts.working} 运行
                  </span>
                </>
              )}
              {counts && counts.done > 0 && counts.blocked === 0 && counts.working === 0 && (
                <>
                  {state?.machine?.label && <span className="dsh-fleet-topbar-sep" aria-hidden="true">·</span>}
                  <span className="dsh-fleet-stat-item">
                    <span className="dsh-fleet-dot dsh-fleet-dot--done" /> {counts.done} 已完成
                  </span>
                </>
              )}
              {isCalm && (
                <>
                  {state?.machine?.label && <span className="dsh-fleet-topbar-sep" aria-hidden="true">·</span>}
                  <span className="dsh-fleet-stat-item">空闲</span>
                </>
              )}
            </div>
          )}
        </div>

        {/* Strictly 4 Right-Cluster Controls */}
        <div className="dsh-fleet-topbar-right">
          <button
            type="button"
            className={`dsh-fleet-btn dsh-fleet-btn--sm${approvalInboxOpen ? ' dsh-fleet-btn--active' : ''}`}
            onClick={() => openApprovalInbox()}
            aria-expanded={approvalInboxOpen}
            aria-label="打开全局审批队列与冲突雷达"
            title="全局审批队列与写冲突雷达 (⌘⇧A / Ctrl+Shift+A)"
            data-fleet-approval-inbox-trigger=""
          >
            {conflictCount > 0 && blockedCount === 0 ? (
              <IconGitConflict size={12} style={{ color: 'var(--fleet-c-error)' }} />
            ) : (
              <IconShield size={12} style={{ color: blockedCount > 0 ? 'var(--fleet-c-blocked)' : undefined }} />
            )}
            <span>审批 / 冲突</span>
            {blockedCount > 0 && (
              <span className="dsh-fleet-pill dsh-fleet-pill--stale dsh-fleet-num" title={`${blockedCount} 项待审批`}>
                {blockedCount}
              </span>
            )}
            {conflictCount > 0 && (
              <span className="dsh-fleet-pill dsh-fleet-pill--failed dsh-fleet-num" title={`${conflictCount} 处冲突`}>
                <IconGitConflict size={9} />
                <span>{conflictCount}</span>
              </span>
            )}
          </button>
          <button
            type="button"
            className={`dsh-fleet-btn dsh-fleet-btn--sm${blockedCount > 0 ? ' dsh-fleet-btn--primary' : ''}`}
            onClick={jumpNextAttention}
            title="跳到下一个待处理的 Agent (⌘⌥A)"
          >
            <IconZap size={12} />
            <span>下一个待处理</span>
          </button>
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            onClick={() => setPaletteOpen(true)}
            title="打开全局命令面板 (⌘K / Ctrl+K)"
            aria-label="打开命令面板"
          >
            <IconCommand size={12} />
            <span>⌘K</span>
          </button>
          <div className="dsh-fleet-topbar-more-wrap" ref={topbarMoreRef}>
            <button
              type="button"
              className={`dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-topbar-more-btn${topbarMoreOpen ? ' dsh-fleet-btn--active' : ''}`}
              data-fleet-topbar-more=""
              aria-expanded={topbarMoreOpen}
              aria-haspopup="menu"
              aria-label="更多视图工具"
              title="更多视图工具"
              onClick={() => setTopbarMoreOpen((v) => !v)}
            >
              <IconMore size={14} />
            </button>
            {topbarMoreOpen && (
              <div className="dsh-fleet-topbar-overflow" role="menu" aria-label="视图工具菜单">
                <button
                  type="button"
                  role="menuitem"
                  className="dsh-fleet-topbar-overflow-item"
                  onClick={() => {
                    setTopbarMoreOpen(false)
                    setSpawnDrawerOpen((v) => !v)
                  }}
                >
                  <IconPlus size={13} />
                  <span>新建 Agent</span>
                </button>
                {selectedPane && typeof onPinToRightPane === 'function' && isHerdrPane(selectedPane) && (
                  <button
                    type="button"
                    role="menuitem"
                    className="dsh-fleet-topbar-overflow-item"
                    onClick={() => {
                      setTopbarMoreOpen(false)
                      onPinToRightPane(selectedPane.id)
                    }}
                  >
                    <IconPanelRight size={13} />
                    <span>固定到右栏</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="dsh-fleet-topbar-overflow-item"
                  onClick={() => {
                    setTopbarMoreOpen(false)
                    setPageView('connections')
                  }}
                >
                  <IconServer size={13} />
                  <span>远程主机 ({connectedRemoteCount})</span>
                </button>
                {state?.policy?.write && (
                  <div className="dsh-fleet-topbar-overflow-field">
                    <span className="dsh-fleet-topbar-overflow-label">写策略</span>
                    <AppleSelect
                      className="dsh-fleet-select"
                      value={state.policy.write}
                      onChange={(next) => { void handleSetPolicy(next); setTopbarMoreOpen(false) }}
                      ariaLabel="写策略"
                      options={POLICY_OPTIONS}
                    />
                  </div>
                )}
                {!externalTransport && (
                  <div className="dsh-fleet-topbar-overflow-field">
                    <span className="dsh-fleet-topbar-overflow-label">数据源</span>
                    <AppleSelect
                      className="dsh-fleet-select"
                      value={mode}
                      onChange={(nextMode) => {
                        setMode(nextMode)
                        setTopbarMoreOpen(false)
                      }}
                      ariaLabel="数据源切换"
                      title="切换实时连接或 Fixture 场景"
                      options={[{ value: 'live', label: 'Live' }, ...SCENARIO_NAMES.map((name) => ({ value: name, label: 'Fixture: ' + name }))]}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Protocol mismatch banner */}
      {isUnsupportedProtocol && (
        <div className="dsh-fleet-banner dsh-fleet-banner--error" role="alert">
          <span>不支持的 Fleet 协议版本（protocol={String(state.protocol)}），请升级客户端。</span>
        </div>
      )}

      {/* Stale banner */}
      {isStale && (
        <div className="dsh-fleet-banner dsh-fleet-banner--warn" role="status">
          <span>
            herdr 已断开（已断开 {health?.lastOkAt ? formatElapsed(now - health.lastOkAt) : '—'}）· 当前展示最后已知状态，所有面板只读。
            {health?.error ? ` 原因：${health.error}` : ''}
          </span>
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => transport.reconnect?.()}>
            重新连接
          </button>
        </div>
      )}

      {/* Toast Feedback */}
      {toast && (
        <div className={`dsh-fleet-toast dsh-fleet-toast--${toast.kind}`} role="status">
          <span>{toast.text}</span>
          <div className="dsh-fleet-toast-actions">
            {toast.targetPaneId && (
              <button
                type="button"
                className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
                onClick={() => {
                  handleOpenNativeChat(toast.targetPaneId)
                  setToast(null)
                }}
              >
                打开原生对话
              </button>
            )}
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => setToast(null)}
            >
              关闭
            </button>
          </div>
        </div>
      )}

      {/* Inline Spawn Agent Drawer */}
      {spawnDrawerOpen && (
        <SpawnAgentDrawer
          defaultCwd={selectedPane?.cwd || '~/workspace'}
          machines={machines}
          onClose={() => setSpawnDrawerOpen(false)}
          onSpawn={handleSpawn}
        />
      )}

      {/* Main Content — Strictly 4 Views */}
      {isOfflineNeverConnected && pageView !== 'connections' ? (
        <div className="dsh-fleet-empty">
          <strong>herdr 未连接</strong>
          <span>{health?.error || '未能连接到 herdr socket，请先启动 herdr 或前往连接管理查看引擎状态。'}</span>
          <div className="dsh-fleet-handoff-actions">
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--primary" onClick={() => transport.reconnect?.()}>
              重新连接
            </button>
            <button type="button" className="dsh-fleet-btn" onClick={() => setPageView('connections')}>
              打开连接管理
            </button>
          </div>
        </div>
      ) : pageView === 'monitor' ? (
        <div className="dsh-fleet-page-scroll">
          <MonitorView
            state={state}
            telemetry={telemetry}
            diagnostics={diagnostics}
            conflicts={effectiveConflicts}
            machines={machines}
            now={now}
            seen={seen}
            transport={transport}
            baseUrl={originBase}
            onSelectPane={handleOpenNativeChat}
            onOpenNativeChat={handleOpenNativeChat}
            onPinPane={onPinToRightPane}
            onPinRight={onPinToRightPane}
            onOpenTerminal={handleOpenPaneTerminal}
            onOpenDiff={handleOpenDiff}
            onOpenFile={handleOpenFile}
            onRenamePane={handleRenamePane}
            onAct={handleAct}
            onRespondAcpPermission={handleRespondAcpPermission}
            onRefreshTelemetry={refreshTelemetry}
            perspective={monitorPerspective}
            onPerspectiveChange={setMonitorPerspective}
            onClearCache={handleClearCache}
            onRefreshDiagnostics={refreshDiagnostics}
            WaterfallComponent={WaterfallComponent}
          />
        </div>
      ) : pageView === 'topology' ? (
        <div className="dsh-fleet-page-scroll">
          <TopologyView
            state={state}
            telemetry={telemetry}
            conflicts={effectiveConflicts}
            diagnostics={diagnostics}
            transport={transport}
            baseUrl={originBase}
            machines={machines}
            seen={seen}
            now={now}
            selectedId={selectedId}
            onSelectPane={handleOpenNativeChat}
            onOpenNativeChat={handleOpenNativeChat}
            onAct={handleAct}
            onRespondAcpPermission={handleRespondAcpPermission}
            onPinPane={onPinToRightPane}
            onPinRight={onPinToRightPane}
            onOpenTerminal={handleOpenPaneTerminal}
            onOpenDiff={handleOpenDiff}
            onOpenFile={handleOpenFile}
            onSpawnInWorktree={() => setSpawnDrawerOpen(true)}
            onRenamePane={handleRenamePane}
            onZoomPane={handleZoomPane}
          />
        </div>
      ) : pageView === 'teams' ? (
        <div className="dsh-fleet-page-scroll">
          {(() => {
            const ResolvedTeamsView = TeamsViewComponent || DEFAULT_TEAMS_VIEW
            if (ResolvedTeamsView) {
              return (
                <ResolvedTeamsView
                  transport={transport}
                  panes={allPanes}
                  bindings={[]}
                  onOpenNativeChat={handleOpenNativeChat}
                  onPinRight={onPinToRightPane}
                  onAct={handleAct}
                  onNavigateView={(nextView) => setPageView(normalizePageView(nextView))}
                />
              )
            }
            return (
              <BuiltinTeamsFallback
                panes={allPanes}
                onOpenNativeChat={handleOpenNativeChat}
                onNavigateView={(nextView) => setPageView(normalizePageView(nextView))}
                onOpenSpawn={() => setSpawnDrawerOpen(true)}
              />
            )
          })()}
        </div>
      ) : (
        <div className="dsh-fleet-page-scroll">
          <ConnectionsHub
            state={state}
            machines={machines}
            transport={transport}
            baseUrl={originBase}
            onRefreshMachines={refreshMachines}
            onOpenFleet={() => setPageView('monitor')}
          />
        </div>
      )}

      {/* Global ⌘K Command Palette */}
      <FleetCommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        panes={allPanes}
        machines={machines}
        pendingApprovals={blockedCount}
        now={now}
        onSelectPane={handleOpenNativeChat}
        onOpenNativeChat={handleOpenNativeChat}
        onSwitchView={(viewKey, perspective) => {
          const next = normalizePageView(viewKey, pageView)
          setPageView(next)
          if (next === 'monitor' && perspective) setMonitorPerspective(perspective)
        }}
        onSelectMonitorPerspective={(perspective) => {
          if (perspective) setMonitorPerspective(perspective)
          setPageView('monitor')
        }}
        onOpenApprovals={() => openApprovalInbox()}
        onOpenApprovalInbox={() => openApprovalInbox()}
        onClearCache={() => { void handleClearCache() }}
        onSyncWorkspaces={() => { void handleSyncWorkspaces() }}
        onOpenConnections={() => setPageView('connections')}
        onOpenSpawn={() => setSpawnDrawerOpen(true)}
        onJumpNextBlocked={() => { jumpNextAttention() }}
        onRunAction={(actionName, item) => {
          if (actionName === 'open-approvals') {
            openApprovalInbox()
          } else if (actionName === 'clear-cache') {
            void handleClearCache()
          } else if (actionName === 'sync-workspaces') {
            void handleSyncWorkspaces()
          } else if (actionName === 'monitor-perspective') {
            if (item?.perspective) setMonitorPerspective(item.perspective)
            setPageView('monitor')
          } else if (actionName === 'open-connections') {
            setPageView('connections')
          } else if (actionName === 'refresh') {
            void transport.reconnect?.()
            void refreshTelemetry()
          } else if (actionName === 'refresh-machines') {
            void refreshMachines({ refresh: true })
          } else if (actionName === 'select-session') {
            handleOpenNativeChat(item)
          }
        }}
      />

      {/* Global ⌘⇧A Approval Inbox & Conflict Radar */}
      <ApprovalInboxModal
        open={approvalInboxOpen}
        initialTab={approvalInboxTab}
        onClose={() => setApprovalInboxOpen(false)}
        panes={allPanes}
        conflicts={effectiveConflicts}
        conflictsLoading={conflictsLoading}
        now={now}
        onAct={handleAct}
        onRespondAcpPermission={handleRespondAcpPermission}
        onLocatePane={(paneId) => {
          setApprovalInboxOpen(false)
          if (paneId) handleOpenNativeChat(paneId)
        }}
        onOpenDiff={(paneId) => {
          setApprovalInboxOpen(false)
          if (paneId) handleOpenDiff(paneId)
        }}
        onRefreshConflicts={refreshConflicts}
      />

      {/* Compact bottom keyboard hint strip */}
      <footer className="dsh-fleet-hintbar dsh-fleet-num" aria-label="快捷键提示">
        <span>⌘K 命令面板 · ⌘⇧A 审批/冲突 · ⌘⌥A 跳待处理 · Esc 关闭</span>
      </footer>
    </div>
  )
}
