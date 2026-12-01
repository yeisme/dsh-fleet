/**
 * 3-pane Fleet Control Room assembling Roster + Stage + Inspector,
 * offline/stale/empty banners, keyboard navigation, and dev fixture switcher.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ATTENTION_GROUPS,
  attentionGroup,
  formatElapsed,
  sortByAttention,
} from '../../shared/fleet/attention.js'
import {
  IconAlert,
  IconBarChart,
  IconCheck,
  IconClose,
  IconCommand,
  IconCopy,
  IconCpu,
  IconExternal,
  IconGitConflict,
  IconLock,
  IconMessage,
  IconMore,
  IconNetwork,
  IconPanelRight,
  IconPlay,
  IconPlug,
  IconRefresh,
  IconServer,
  IconShield,
  IconSliders,
  IconSplit,
  IconStop,
  IconTerminal,
  IconTerminalSquare,
  IconTile,
  IconUnlock,
  IconWifiOff,
  IconZap,
} from '../fleet/icons.jsx'
import { ApprovalInboxModal } from '../fleet/approval-inbox.jsx'
import { FleetCommandPalette } from '../fleet/command-palette.jsx'
import { ConnectionsHub } from '../fleet/connections-panel.jsx'
import { collectSessionAssets, decideOpenStrategy } from '../fleet/file-link-helpers.js'
import { FilePreviewWorkbench } from '../fleet/file-preview-pane.jsx'
import { paneDisplayTitle, paneWorkBrief } from '../fleet/hover-card.jsx'
import { Inspector } from '../fleet/inspector.jsx'
import { MonitorView } from '../features/monitor/index.js'
import { POLICY_OPTIONS, Roster, machineKeyOf } from '../fleet/roster.jsx'
import { Stage, formatHandoffContext } from '../fleet/stage.jsx'
import { ensureFleetStyles } from '../fleet/styles.js'
import { TopologyView } from '../fleet/topology-view.jsx'
import { ContextDock } from '../ui/context-dock/index.jsx'
import { AppleSelect } from '../ui/primitives/apple-select.jsx'
import { createEntityStore } from '../state/entity-store.js'
import { useAdaptiveInterval } from '../state/selectors.js'
import { FixtureTransport, LiveTransport, SCENARIO_NAMES } from '../fleet/transport.js'

const POLICY_LABEL_MAP = Object.fromEntries(POLICY_OPTIONS.map((o) => [o.value, o.label]))

const SPAWN_UI_KINDS = [
  { value: 'claude', label: 'claude' },
  { value: 'codex', label: 'codex' },
  { value: 'pi', label: 'pi' },
  { value: 'opencode', label: 'opencode' },
]

const ROSTER_W_KEY = 'dsh-fleet:roster-w'
const INSPECTOR_W_KEY = 'dsh-fleet:inspector-w'
const PREVIEW_W_KEY = 'dsh-fleet:preview-w'
const ROSTER_W_DEFAULT = 268
const ROSTER_W_MIN = 220
const ROSTER_W_MAX = 380
const INSPECTOR_W_DEFAULT = 300
const INSPECTOR_W_MIN = 260
const INSPECTOR_W_MAX = 460
const PREVIEW_W_DEFAULT = 480
const PREVIEW_W_MIN = 340
const PREVIEW_W_MAX = 860

function loadStoredWidth(key, fallback, min, max) {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    const parsed = Number(raw)
    if (Number.isFinite(parsed)) return Math.max(min, Math.min(max, Math.round(parsed)))
  } catch { /* ignore */ }
  return fallback
}

function saveStoredWidth(key, value) {
  try {
    globalThis.localStorage?.setItem(key, String(Math.round(value)))
  } catch { /* ignore */ }
}

function machineDotClass(machine) {
  if (!machine) return 'dsh-fleet-dot dsh-fleet-dot--idle'
  if (machine.status === 'connected') return 'dsh-fleet-dot dsh-fleet-dot--success'
  if (machine.status === 'connecting' || machine.status === 'degraded') return 'dsh-fleet-dot dsh-fleet-dot--blocked'
  if (machine.reachable) return 'dsh-fleet-dot dsh-fleet-dot--working'
  return 'dsh-fleet-dot dsh-fleet-dot--idle'
}

function machineStatusLabel(machine) {
  if (machine.status === 'connected') return '已接入'
  if (machine.status === 'connecting') return '连接中'
  if (machine.status === 'degraded') return '降级运行'
  if (machine.reachable === true) return '可达（未接入）'
  if (machine.reachable === false) return '不可达'
  return '未连接'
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
            启动后自动选中新面板，Esc 可随时收起抽屉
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

function saveSeenMap(map) {
  try {
    globalThis.localStorage?.setItem(SEEN_STORAGE_KEY, JSON.stringify(map))
  } catch { /* ignore storage quota errors */ }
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

function PaneContextMenu({
  menu,
  machines = [],
  onClose,
  onFocusChat,
  onPinRight,
  onSplitCompare,
  onOpenTerminal,
  onRenamePane,
  onInterrupt,
  onCopySummary,
}) {
  const menuRef = useRef(null)

  useEffect(() => {
    if (!menu) return undefined
    const doc = globalThis.document
    if (!doc) return undefined
    const handlePointer = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) onClose()
    }
    const handleKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    const handleScroll = () => onClose()
    doc.addEventListener('pointerdown', handlePointer, true)
    doc.addEventListener('keydown', handleKey)
    globalThis.window?.addEventListener('scroll', handleScroll, true)
    return () => {
      doc.removeEventListener('pointerdown', handlePointer, true)
      doc.removeEventListener('keydown', handleKey)
      globalThis.window?.removeEventListener('scroll', handleScroll, true)
    }
  }, [menu, onClose])

  if (!menu?.pane) return null
  const { pane } = menu
  const vw = typeof globalThis.window !== 'undefined' ? globalThis.window.innerWidth : 1280
  const vh = typeof globalThis.window !== 'undefined' ? globalThis.window.innerHeight : 800
  const left = Math.max(8, Math.min(menu.x, vw - 224))
  const top = Math.max(8, Math.min(menu.y, vh - 310))
  const machineKey = machineKeyOf(pane)
  const canInterrupt = Boolean(pane.writable && (pane.status === 'working' || pane.status === 'blocked'))

  return (
    <div
      ref={menuRef}
      className="dsh-fleet-context-menu"
      role="menu"
      aria-label={`面板快捷菜单 ${paneDisplayTitle(pane)}`}
      style={{ left, top }}
    >
      <div className="dsh-fleet-context-menu-head">
        <span className="dsh-fleet-context-menu-title">{paneDisplayTitle(pane)}</span>
      </div>
      <button type="button" role="menuitem" className="dsh-fleet-context-menu-item" onClick={() => { onClose(); onFocusChat(pane) }}>
        <IconMessage size={13} />
        <span>聚焦对话</span>
      </button>
      {typeof onPinRight === 'function' && (
        <button type="button" role="menuitem" className="dsh-fleet-context-menu-item" onClick={() => { onClose(); onPinRight(pane.id) }}>
          <IconExternal size={13} />
          <span>固定到右栏</span>
        </button>
      )}
      <button type="button" role="menuitem" className="dsh-fleet-context-menu-item" onClick={() => { onClose(); onSplitCompare(pane) }}>
        <IconSplit size={13} />
        <span>左右对比</span>
      </button>
      <button type="button" role="menuitem" className="dsh-fleet-context-menu-item" onClick={() => { onClose(); onOpenTerminal(pane) }}>
        <IconTerminal size={13} />
        <span>打开交互终端</span>
      </button>
      <div className="dsh-fleet-context-menu-sep" />
      <button
        type="button"
        role="menuitem"
        className="dsh-fleet-context-menu-item"
        disabled={pane.writable === false && pane.writableReason !== 'not-an-agent'}
        onClick={() => { onClose(); onRenamePane?.(pane) }}
      >
        <IconSliders size={13} />
        <span>重命名会话</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="dsh-fleet-context-menu-item dsh-fleet-context-menu-item--danger"
        disabled={!canInterrupt}
        onClick={() => { onClose(); onInterrupt(pane) }}
      >
        <IconStop size={13} />
        <span>中断</span>
      </button>
      <div className="dsh-fleet-context-menu-sep" />
      <button type="button" role="menuitem" className="dsh-fleet-context-menu-item" onClick={() => { onClose(); onCopySummary(pane) }}>
        <IconCopy size={13} />
        <span>复制标题与摘要</span>
      </button>
    </div>
  )
}

export function FleetView({
  transport: externalTransport,
  initialMode = 'live',
  initialSelectedId = null,
  onHandoffContinue,
  onPinToRightPane,
  onOpenOfficialTerminal = null,
  onOpenDshFile = null,
  jumpSignal = 0,
  conflicts: externalConflicts = null,
  onOpenApprovalInbox = null,
}) {
  const [mode, setMode] = useState(externalTransport ? 'custom' : initialMode)
  const [pageView, setPageView] = useState('monitor') // 'monitor' | 'topology' | 'workspace' | 'connections'
  const [monitorPerspective, setMonitorPerspective] = useState('overview') // 'overview' | 'perf' | 'finops' | 'delivery'
  const [telemetry, setTelemetry] = useState(null)
  const [diagnostics, setDiagnostics] = useState(null)
  const [state, setState] = useState(null)
  const [selectedId, setSelectedId] = useState(initialSelectedId)
  const [activeTab, setActiveTab] = useState('transcript')
  const [rightPanelMode, setRightPanelMode] = useState('inspector') // null | 'inspector' | 'preview' | 'assets'
  const [previewExpanded, setPreviewExpanded] = useState(false)
  const [previewByPane, setPreviewByPane] = useState({}) // { [paneId]: { tabs: [], activeId: null } }
  const [stageExternalInsert, setStageExternalInsert] = useState(null)
  const [stageDiffFocusFile, setStageDiffFocusFile] = useState(null)
  const previewInsertSeqRef = useRef(1)
  const [seen, setSeen] = useState(loadSeenMap)
  const [clockTick, setClockTick] = useState(() => Date.now())
  const [framesData, setFramesData] = useState(null)
  const [framesLoading, setFramesLoading] = useState(false)
  const [screenData, setScreenData] = useState(null)
  const [screenLoading, setScreenLoading] = useState(false)
  const [policyUpdating, setPolicyUpdating] = useState(false)
  const [botDrawerOpen, setBotDrawerOpen] = useState(false)
  const [spawnDrawerOpen, setSpawnDrawerOpen] = useState(false)
  const [machinesDrawerOpen, setMachinesDrawerOpen] = useState(false)
  const [topbarMoreOpen, setTopbarMoreOpen] = useState(false)
  const topbarMoreRef = useRef(null)
  const [machines, setMachines] = useState([])
  const [machinesLoading, setMachinesLoading] = useState(false)
  const [rosterWidth, setRosterWidth] = useState(() => loadStoredWidth(ROSTER_W_KEY, ROSTER_W_DEFAULT, ROSTER_W_MIN, ROSTER_W_MAX))
  const [inspectorWidth, setInspectorWidth] = useState(() => loadStoredWidth(INSPECTOR_W_KEY, INSPECTOR_W_DEFAULT, INSPECTOR_W_MIN, INSPECTOR_W_MAX))
  const [previewWidth, setPreviewWidth] = useState(() => loadStoredWidth(PREVIEW_W_KEY, PREVIEW_W_DEFAULT, PREVIEW_W_MIN, PREVIEW_W_MAX))
  const [draggingSplit, setDraggingSplit] = useState(null) // 'roster' | 'inspector' | null
  const [toast, setToast] = useState(null) // { kind: 'success' | 'error' | 'info', text, targetPaneId?, targetLabel? }
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [approvalInboxOpen, setApprovalInboxOpen] = useState(false)
  const [approvalInboxTab, setApprovalInboxTab] = useState(null)
  const [conflictsData, setConflictsData] = useState(null)
  const [conflictsLoading, setConflictsLoading] = useState(false)
  const [contextMenu, setContextMenu] = useState(null) // { x, y, pane }
  const [rosterViewMode, setRosterViewMode] = useState('attention') // 'attention' | 'tree'
  const [renamePaneSignal, setRenamePaneSignal] = useState({ paneId: null, seq: 0 })
  const [selectedMetrics, setSelectedMetrics] = useState(null)
  const [terminalIntent, setTerminalIntent] = useState({ mode: null, seq: 0 })
  const [splitPaneId, setSplitPaneId] = useState(null)
  const [splitTab, setSplitTab] = useState('transcript')
  const [splitFramesData, setSplitFramesData] = useState(null)
  const [splitFramesLoading, setSplitFramesLoading] = useState(false)
  const [splitScreenData, setSplitScreenData] = useState(null)
  const [splitScreenLoading, setSplitScreenLoading] = useState(false)
  const splitLastFetchedRef = useRef({ paneId: null, revision: null, cursorEnd: null })

  const searchInputRef = useRef(null)
  const lastFetchedRef = useRef({ paneId: null, revision: null, cursorEnd: null })
  const toastTimerRef = useRef(null)
  const dragCleanupRef = useRef(null)
  const entityStoreRef = useRef(null)
  const prevSelectedIdRef = useRef(initialSelectedId)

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
    dragCleanupRef.current?.()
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

  const startSplitDrag = useCallback((side, event) => {
    if (event.button !== undefined && event.button !== 0) return
    event.preventDefault()
    dragCleanupRef.current?.()

    const target = event.currentTarget
    const pointerId = event.pointerId
    const startX = event.clientX
    const isPreviewRight = side === 'inspector' && rightPanelMode !== 'inspector'
    const initialW = side === 'roster' ? rosterWidth : (isPreviewRight ? previewWidth : inspectorWidth)
    const minW = side === 'roster' ? ROSTER_W_MIN : (isPreviewRight ? PREVIEW_W_MIN : INSPECTOR_W_MIN)
    const maxW = side === 'roster' ? ROSTER_W_MAX : (isPreviewRight ? PREVIEW_W_MAX : INSPECTOR_W_MAX)
    let latestW = initialW

    setDraggingSplit(side)
    try { target?.setPointerCapture?.(pointerId) } catch { /* ignore */ }
    const docBody = globalThis.document?.body
    const prevSelect = docBody?.style?.userSelect ?? ''
    const prevCursor = docBody?.style?.cursor ?? ''
    if (docBody?.style) {
      docBody.style.userSelect = 'none'
      docBody.style.cursor = 'col-resize'
    }

    const onMove = (ev) => {
      const dx = ev.clientX - startX
      const raw = side === 'roster' ? initialW + dx : initialW - dx
      const clamped = Math.max(minW, Math.min(maxW, Math.round(raw)))
      latestW = clamped
      if (side === 'roster') setRosterWidth(clamped)
      else if (isPreviewRight) setPreviewWidth(clamped)
      else setInspectorWidth(clamped)
    }

    const cleanup = () => {
      setDraggingSplit(null)
      if (docBody?.style) {
        docBody.style.userSelect = prevSelect
        docBody.style.cursor = prevCursor
      }
      try { target?.releasePointerCapture?.(pointerId) } catch { /* ignore */ }
      globalThis.window?.removeEventListener('pointermove', onMove)
      globalThis.window?.removeEventListener('pointerup', onEnd)
      globalThis.window?.removeEventListener('pointercancel', onEnd)
      dragCleanupRef.current = null
    }

    const onEnd = () => {
      saveStoredWidth(side === 'roster' ? ROSTER_W_KEY : (isPreviewRight ? PREVIEW_W_KEY : INSPECTOR_W_KEY), latestW)
      cleanup()
    }

    globalThis.window?.addEventListener('pointermove', onMove)
    globalThis.window?.addEventListener('pointerup', onEnd)
    globalThis.window?.addEventListener('pointercancel', onEnd)
    dragCleanupRef.current = cleanup
  }, [rosterWidth, inspectorWidth, previewWidth, rightPanelMode])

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

  // Visibility-aware clock tick: pauses completely when tab is hidden.
  useAdaptiveInterval(() => setClockTick(Date.now()), 5000, {
    enabled: true,
    pauseWhenHidden: true,
    immediateOnVisible: true,
  })

  // Cancel stale in-flight pane requests immediately when user switches panes.
  useEffect(() => {
    const prevId = prevSelectedIdRef.current
    if (prevId && prevId !== selectedId) {
      transport?.cancelScope?.(`pane:${prevId}`)
    }
    prevSelectedIdRef.current = selectedId
  }, [transport, selectedId])

  const clockOffset = state ? state.now - clockTick : 0
  const now = clockTick + (Math.abs(clockOffset) > 60_000 ? clockOffset : 0)

  const orderedPanes = useMemo(
    () => sortByAttention(state?.panes ?? [], { now, seen }),
    [state?.panes, now, seen],
  )

  // Ensure a valid selection whenever panes arrive or change.
  useEffect(() => {
    const panes = state?.panes ?? []
    if (panes.length === 0) {
      setSelectedId(null)
      return
    }
    if (!selectedId || !panes.some((p) => p.id === selectedId)) {
      const firstAgent = orderedPanes.find((p) => p.agent !== null) ?? orderedPanes[0]
      setSelectedId(firstAgent?.id ?? null)
    }
  }, [state?.panes, selectedId, orderedPanes])

  const selectedPane = useMemo(
    () => (state?.panes ?? []).find((p) => p.id === selectedId) ?? null,
    [state?.panes, selectedId],
  )

  const splitPane = useMemo(
    () => (splitPaneId ? (state?.panes ?? []).find((p) => p.id === splitPaneId) ?? null : null),
    [state?.panes, splitPaneId],
  )

  useEffect(() => {
    if (splitPaneId && !(state?.panes ?? []).some((p) => p.id === splitPaneId)) {
      setSplitPaneId(null)
    }
  }, [state?.panes, splitPaneId])

  const splitHasAgent = Boolean(splitPane?.agent)
  const selectedHasAgent = Boolean(selectedPane?.agent)
  const isWorkspaceActive = pageView === 'workspace'

  // Secondary split-compare stage frames & screen loader when workspace is visible
  useEffect(() => {
    if (!isWorkspaceActive) return undefined
    if (!splitPane || !splitHasAgent) {
      setSplitFramesData(null)
      splitLastFetchedRef.current = { paneId: null, revision: null, cursorEnd: null }
      return undefined
    }
    const prev = splitLastFetchedRef.current
    const samePane = prev.paneId === splitPane.id
    if (samePane && prev.revision === splitPane.revision) return undefined
    let cancelled = false
    setSplitFramesLoading(true)
    const after = samePane ? prev.cursorEnd : undefined
    void transport.getFrames(splitPane.id, after ? { after } : {}).then((res) => {
      if (cancelled) return
      if (res?.ok) {
        setSplitFramesData((cur) => {
          if (!samePane || !cur || res.reset || res.source !== 'transcript') return res
          return {
            ...res,
            frames: mergeFrames(cur.frames ?? [], res.frames ?? [], { reset: res.reset }),
            hasEarlier: cur.hasEarlier,
            cursor: {
              start: cur.cursor?.start ?? res.cursor?.start ?? null,
              end: res.cursor?.end ?? cur.cursor?.end ?? null,
            },
          }
        })
        splitLastFetchedRef.current = {
          paneId: splitPane.id,
          revision: splitPane.revision,
          cursorEnd: res.cursor?.end ?? prev.cursorEnd,
        }
      }
    }).finally(() => {
      if (!cancelled) setSplitFramesLoading(false)
    })
    return () => { cancelled = true }
  }, [transport, isWorkspaceActive, splitPane?.id, splitPane?.revision, splitHasAgent])

  const splitScreenNeeded = Boolean(
    isWorkspaceActive
    && splitPane
    && (splitTab === 'screen' || splitPane.status === 'blocked' || splitFramesData?.source === 'screen'),
  )

  const refreshSplitScreen = useCallback(async () => {
    if (!splitPane) return
    setSplitScreenLoading(true)
    try {
      const res = await transport.getScreen(splitPane.id)
      setSplitScreenData(res)
    } finally {
      setSplitScreenLoading(false)
    }
  }, [transport, splitPane])

  useEffect(() => {
    if (!splitScreenNeeded || !splitPane) {
      setSplitScreenData(null)
      return undefined
    }
    let cancelled = false
    setSplitScreenLoading(true)
    void transport.getScreen(splitPane.id).then((res) => {
      if (!cancelled) setSplitScreenData(res)
    }).finally(() => {
      if (!cancelled) setSplitScreenLoading(false)
    })
    return () => { cancelled = true }
  }, [transport, splitScreenNeeded, splitPane?.id, splitPane?.revision])

  const handleLoadEarlierSplit = useCallback(async (beforeCursor) => {
    if (!splitPane || !beforeCursor) return
    setSplitFramesLoading(true)
    try {
      const res = await transport.getFrames(splitPane.id, { before: beforeCursor })
      if (res?.ok) {
        setSplitFramesData((cur) => {
          if (!cur) return res
          return {
            ...cur,
            frames: mergeFrames(cur.frames ?? [], res.frames ?? [], { prepend: true }),
            hasEarlier: res.hasEarlier,
            cursor: {
              start: res.cursor?.start ?? cur.cursor?.start ?? null,
              end: cur.cursor?.end ?? res.cursor?.end ?? null,
            },
          }
        })
      }
    } finally {
      setSplitFramesLoading(false)
    }
  }, [transport, splitPane])

  // Mark selected completed pane as seen in localStorage.
  useEffect(() => {
    if (!selectedPane || selectedPane.status !== 'done' || selectedPane.completionSeq <= 0) return
    setSeen((prev) => {
      if ((prev[selectedPane.id] ?? 0) >= selectedPane.completionSeq) return prev
      const next = { ...prev, [selectedPane.id]: selectedPane.completionSeq }
      saveSeenMap(next)
      return next
    })
  }, [selectedPane?.id, selectedPane?.status, selectedPane?.completionSeq])

  // Jump to next attention-needing pane (used by ⌘⌥A).
  const jumpNextAttention = useCallback(() => {
    const candidates = orderedPanes.filter((p) => attentionGroup(p, { now, seen }) <= ATTENTION_GROUPS.stalled)
    if (candidates.length === 0) return false
    const idx = candidates.findIndex((p) => p.id === selectedId)
    const next = candidates[(idx + 1) % candidates.length]
    setSelectedId(next.id)
    if (next.status === 'blocked') setActiveTab('transcript')
    return true
  }, [orderedPanes, now, seen, selectedId])

  useEffect(() => {
    if (jumpSignal > 0) jumpNextAttention()
  }, [jumpSignal, jumpNextAttention])

  // On-demand /frames fetch when workspace is active and selected pane or its revision changes.
  useEffect(() => {
    if (!isWorkspaceActive) return undefined
    if (!selectedPane || !selectedHasAgent) {
      setFramesData(null)
      lastFetchedRef.current = { paneId: null, revision: null, cursorEnd: null }
      return undefined
    }
    const prev = lastFetchedRef.current
    const samePane = prev.paneId === selectedPane.id
    if (samePane && prev.revision === selectedPane.revision) return undefined

    let cancelled = false
    setFramesLoading(true)
    const after = samePane ? prev.cursorEnd : undefined
    void transport.getFrames(selectedPane.id, after ? { after } : {}).then((res) => {
      if (cancelled) return
      if (res?.ok) {
        setFramesData((cur) => {
          if (!samePane || !cur || res.reset || res.source !== 'transcript') return res
          return {
            ...res,
            frames: mergeFrames(cur.frames ?? [], res.frames ?? [], { reset: res.reset }),
            hasEarlier: cur.hasEarlier,
            cursor: {
              start: cur.cursor?.start ?? res.cursor?.start ?? null,
              end: res.cursor?.end ?? cur.cursor?.end ?? null,
            },
          }
        })
        lastFetchedRef.current = {
          paneId: selectedPane.id,
          revision: selectedPane.revision,
          cursorEnd: res.cursor?.end ?? prev.cursorEnd,
        }
      }
    }).finally(() => {
      if (!cancelled) setFramesLoading(false)
    })
    return () => { cancelled = true }
  }, [transport, isWorkspaceActive, selectedPane?.id, selectedPane?.revision, selectedHasAgent])

  const handleLoadEarlier = useCallback(async (beforeCursor) => {
    if (!selectedPane || !beforeCursor) return
    setFramesLoading(true)
    try {
      const res = await transport.getFrames(selectedPane.id, { before: beforeCursor })
      if (res?.ok) {
        setFramesData((cur) => {
          if (!cur) return res
          return {
            ...cur,
            frames: mergeFrames(cur.frames ?? [], res.frames ?? [], { prepend: true }),
            hasEarlier: res.hasEarlier,
            cursor: {
              start: res.cursor?.start ?? cur.cursor?.start ?? null,
              end: cur.cursor?.end ?? res.cursor?.end ?? null,
            },
          }
        })
      }
    } finally {
      setFramesLoading(false)
    }
  }, [transport, selectedPane])

  // Visible-only /screen fetch: also fetch once for selected live agent panes when workspace is visible
  // so fixed Runtime Dock & Inspector live mini-screen populate immediately on 对话 tab.
  const screenNeeded = Boolean(
    isWorkspaceActive
    && selectedPane
    && (
      activeTab === 'screen'
      || selectedPane.status === 'blocked'
      || framesData?.source === 'screen'
      || (selectedHasAgent && selectedPane.status !== 'offline')
    ),
  )

  const refreshScreen = useCallback(async () => {
    if (!selectedPane) return
    setScreenLoading(true)
    try {
      const res = await transport.getScreen(selectedPane.id)
      setScreenData(res)
    } finally {
      setScreenLoading(false)
    }
  }, [transport, selectedPane])

  useEffect(() => {
    if (!screenNeeded || !selectedPane) {
      setScreenData(null)
      return
    }
    let cancelled = false
    setScreenLoading(true)
    void transport.getScreen(selectedPane.id).then((res) => {
      if (!cancelled) setScreenData(res)
    }).finally(() => {
      if (!cancelled) setScreenLoading(false)
    })
    return () => { cancelled = true }
  }, [transport, screenNeeded, selectedPane?.id, selectedPane?.revision])

  const effectiveConflicts = externalConflicts ?? conflictsData
  const blockedCount = useMemo(
    () => (state?.panes ?? []).filter((p) => p && p.agent !== null && p.status === 'blocked').length,
    [state?.panes],
  )
  const conflictCount = useMemo(() => {
    if (Array.isArray(effectiveConflicts)) return effectiveConflicts.length
    if (effectiveConflicts && typeof effectiveConflicts === 'object') {
      if (Number.isFinite(effectiveConflicts.conflictCount)) return effectiveConflicts.conflictCount
      if (Array.isArray(effectiveConflicts.conflicts)) return effectiveConflicts.conflicts.length
    }
    return 0
  }, [effectiveConflicts])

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
    setContextMenu(null)
    setPaletteOpen(false)
    setApprovalInboxTab(resolvedTab)
    setApprovalInboxOpen(true)
    onOpenApprovalInbox?.({ tab: resolvedTab, blockedCount, conflictCount })
    if (externalConflicts === null || externalConflicts === undefined) {
      void refreshConflicts({ force: true })
    }
  }, [blockedCount, conflictCount, onOpenApprovalInbox, externalConflicts, refreshConflicts])

  // Global ⌘K / Ctrl+K Command Palette + ⌘⇧A Approval Inbox & Conflict Radar + keyboard navigation.
  useEffect(() => {
    function onKeyDown(e) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && String(e.key || '').toLowerCase() === 'k') {
        e.preventDefault()
        setContextMenu(null)
        setApprovalInboxOpen(false)
        setPaletteOpen((v) => !v)
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && String(e.key || '').toLowerCase() === 'a') {
        e.preventDefault()
        if (approvalInboxOpen) {
          setApprovalInboxOpen(false)
        } else {
          openApprovalInbox()
        }
        return
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === ']') {
        e.preventDefault()
        setRightPanelMode((m) => (m ? null : 'inspector'))
        return
      }
      const tag = e.target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'Escape') {
        if (contextMenu) {
          e.preventDefault()
          setContextMenu(null)
          return
        }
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
        if (botDrawerOpen || spawnDrawerOpen || machinesDrawerOpen) {
          e.preventDefault()
          setBotDrawerOpen(false)
          setSpawnDrawerOpen(false)
          setMachinesDrawerOpen(false)
        }
        return
      }
      if (approvalInboxOpen || paletteOpen) return
      if (e.key === '/') {
        e.preventDefault()
        searchInputRef.current?.focus()
        return
      }
      if (e.key === 'j' || e.key === 'ArrowDown' || e.key === 'k' || e.key === 'ArrowUp') {
        const agents = orderedPanes.filter((p) => p.agent !== null)
        if (agents.length === 0) return
        e.preventDefault()
        const idx = agents.findIndex((p) => p.id === selectedId)
        const dir = (e.key === 'j' || e.key === 'ArrowDown') ? 1 : -1
        const nextIdx = idx < 0 ? 0 : (idx + dir + agents.length) % agents.length
        setSelectedId(agents[nextIdx].id)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [orderedPanes, selectedId, botDrawerOpen, spawnDrawerOpen, machinesDrawerOpen, paletteOpen, approvalInboxOpen, openApprovalInbox, contextMenu])

  const handleOpenPaneTerminal = useCallback((paneOrId) => {
    const id = typeof paneOrId === 'string' ? paneOrId : paneOrId?.id
    if (id) setSelectedId(id)
    setTerminalIntent((prev) => ({ mode: 'herdr-attach', seq: prev.seq + 1 }))
    setPageView('workspace')
    setActiveTab('screen')
  }, [])

  const handleToggleSplitCompare = useCallback((targetPane = null) => {
    if (targetPane?.id) {
      if (targetPane.id === selectedId) {
        const other = (state?.panes ?? []).find((p) => p.id !== selectedId && p.agent !== null)
          ?? (state?.panes ?? []).find((p) => p.id !== selectedId)
        setSplitPaneId(other?.id ?? targetPane.id)
      } else {
        setSplitPaneId(targetPane.id)
      }
      setPageView('workspace')
      setRightPanelMode(null)
      return
    }
    if (splitPaneId) {
      setSplitPaneId(null)
      return
    }
    const panesList = state?.panes ?? []
    const other = panesList.find((p) => p.id !== selectedId && p.agent !== null)
      ?? panesList.find((p) => p.id !== selectedId)
      ?? selectedPane
    if (!other) {
      showToast({ kind: 'info', text: '当前没有可供左右对比的第二个面板' })
      return
    }
    setSplitPaneId(other.id)
    setPageView('workspace')
    setRightPanelMode(null)
  }, [splitPaneId, selectedId, selectedPane, state?.panes, showToast])

  const openPaneContextMenu = useCallback((event, pane) => {
    if (!pane) return
    event.preventDefault()
    event.stopPropagation()
    setContextMenu({ x: event.clientX, y: event.clientY, pane })
  }, [])

  const handleCopyPaneSummary = useCallback((pane) => {
    const title = paneDisplayTitle(pane)
    const brief = paneWorkBrief(pane)
    const text = [title, brief, pane.cwd ? `目录: ${pane.cwd}` : null].filter(Boolean).join('\n')
    globalThis.navigator?.clipboard?.writeText(text).then(() => {
      showToast({ kind: 'success', text: `已复制「${title}」的标题与摘要` })
    }).catch(() => {
      showToast({ kind: 'info', text: '无法访问剪贴板' })
    })
  }, [showToast])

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

  const handleBatchAction = useCallback(async (payload) => {
    const paneIds = Array.isArray(payload?.paneIds) ? payload.paneIds : []
    if (paneIds.length === 0) return { ok: false, reason: 'empty-selection', message: '请先选择至少一个会话' }
    let res = null
    if (typeof transport?.runBatch === 'function') {
      res = await transport.runBatch({ ...payload, confirm: true })
    } else if (typeof transport?.act === 'function') {
      const results = await Promise.all(
        paneIds.map((id) => transport.act({
          verb: payload.action,
          pane: id,
          ...(payload.text ? { text: payload.text } : {}),
        })),
      )
      res = { ok: results.every((item) => item?.ok), results }
    } else {
      res = { ok: false, reason: 'unsupported', message: '当前传输层不支持批量操作' }
    }
    showToast({
      kind: res?.ok ? 'success' : 'error',
      text: res?.ok
        ? (payload.action === 'prompt'
          ? `已向 ${paneIds.length} 个会话广播指令`
          : `已向 ${paneIds.length} 个会话发送中断`)
        : (res?.message || '批量操作部分或全部失败'),
    })
    return res
  }, [transport, showToast])

  const handleBatchHide = useCallback(async (paneIds = []) => {
    const ids = Array.isArray(paneIds) ? paneIds.filter(Boolean) : []
    if (ids.length === 0) return { ok: true, results: [] }
    let res = { ok: true, results: [] }
    if (typeof transport?.hideWorkspaceSyncItem === 'function') {
      const results = await Promise.all(
        ids.map((id) => transport.hideWorkspaceSyncItem({ kind: 'pane', key: id, sessionId: id })),
      )
      res = { ok: results.every((item) => item?.ok !== false), results }
    }
    showToast({
      kind: res.ok ? 'info' : 'error',
      text: res.ok
        ? `已非破坏性隐藏 ${ids.length} 个会话（进程仍在后台运行）`
        : '批量隐藏部分失败',
    })
    return res
  }, [transport, showToast])

  const handleSelectedMetricsChange = useCallback((paneId, nextMetrics) => {
    setSelectedMetrics((prev) => {
      if (!paneId || paneId !== selectedId) return prev
      return nextMetrics
    })
  }, [selectedId])

  useEffect(() => {
    setSelectedMetrics(null)
  }, [selectedId])

  const triggerInlineRename = useCallback((paneOrId = null) => {
    const targetId = typeof paneOrId === 'string'
      ? paneOrId
      : (paneOrId?.id || selectedId)
    if (!targetId) return
    setSelectedId(targetId)
    setPageView('workspace')
    setRenamePaneSignal((prev) => ({ paneId: targetId, seq: prev.seq + 1 }))
  }, [selectedId])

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
      if (typeof transport?.getState === 'function') {
        void transport.getState().then((fresh) => {
          if (fresh?.ok) setState(fresh)
        }).catch(() => {})
      }
    } else {
      showToast({ kind: 'error', text: res?.message || `重命名失败：${res?.reason ?? 'unknown'}` })
    }
    return res
  }, [transport, showToast])

  const handleSetPolicy = useCallback(async (nextPolicy) => {
    if (typeof transport.setPolicy !== 'function') return
    setPolicyUpdating(true)
    try {
      const res = await transport.setPolicy(nextPolicy)
      if (res?.ok) {
        const label = POLICY_LABEL_MAP[nextPolicy] ?? nextPolicy
        showToast({ kind: 'success', text: `安全锁已切换为：${label}` })
      } else {
        showToast({
          kind: 'error',
          text: res?.message || `切换写策略失败：${res?.reason ?? 'unknown'}`,
        })
      }
      return res
    } finally {
      setPolicyUpdating(false)
    }
  }, [transport, showToast])

  const handleAgentHandoff = useCallback(async (targetPaneId, text) => {
    const targetPane = (state?.panes ?? []).find((p) => p.id === targetPaneId)
    const targetLabel = targetPane?.agent?.name
      ? `@${targetPane.agent.name}`
      : (targetPane?.title || targetPaneId)
    const res = await transport.act({ verb: 'prompt', pane: targetPaneId, text })
    if (res?.ok) {
      showToast({
        kind: 'success',
        text: `已将交接上下文发送给 ${targetLabel}`,
        targetPaneId,
        targetLabel,
      }, 7000)
    } else {
      showToast({
        kind: 'error',
        text: res?.message || `交接发送失败：${res?.reason ?? 'unknown'}`,
      })
    }
    return res
  }, [transport, state?.panes, showToast])

  const handleRegisterBot = useCallback(async (bot) => {
    if (typeof transport.registerBot !== 'function') {
      return { ok: false, reason: 'unsupported', message: '当前传输层不支持注册外部 Bot' }
    }
    const res = await transport.registerBot(bot)
    if (res?.ok) {
      const paneId = res.pane?.id || res.bot?.id || `bot:${bot.id}`
      setSelectedId(paneId)
      showToast({
        kind: 'success',
        text: `已接入外部 Bot：${paneId}`,
        targetPaneId: paneId,
        targetLabel: paneId,
      })
    } else {
      showToast({
        kind: 'error',
        text: res?.message || `接入 Bot 失败：${res?.reason ?? 'unknown'}`,
      })
    }
    return res
  }, [transport, showToast])

  const handleSpawn = useCallback(async (spec) => {
    if (typeof transport.spawn !== 'function') {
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

  const handleHandoff = useCallback((pane, frames) => {
    const contextText = formatHandoffContext(pane, frames)
    if (typeof onHandoffContinue === 'function') {
      onHandoffContinue(pane, contextText)
    } else {
      void globalThis.navigator?.clipboard?.writeText(contextText)
    }
  }, [onHandoffContinue])

  const originBase = useMemo(
    () => (transport?.baseUrl || '').replace(/\/plugin\/fleet\/?$/, ''),
    [transport?.baseUrl],
  )

  const refreshMachines = useCallback(async ({ refresh = false } = {}) => {
    if (typeof transport?.getMachines !== 'function') return
    setMachinesLoading(true)
    try {
      const res = await transport.getMachines({ refresh })
      if (res?.ok && Array.isArray(res.machines)) {
        setMachines(res.machines)
      }
    } catch { /* ignore transient machine poll errors */ } finally {
      setMachinesLoading(false)
    }
  }, [transport])

  useEffect(() => {
    void refreshMachines()
  }, [refreshMachines])

  useAdaptiveInterval(() => { void refreshMachines() }, 15_000, {
    enabled: machinesDrawerOpen || pageView === 'connections',
    pauseWhenHidden: true,
    immediateOnVisible: true,
  })

  const handleToggleMachine = useCallback(async (label, patch) => {
    if (typeof transport?.toggleMachine !== 'function') {
      return { ok: false, message: '当前传输层不支持远程主机操作' }
    }
    const res = await transport.toggleMachine(label, patch)
    if (res?.ok) {
      if (Array.isArray(res.machines)) setMachines(res.machines)
      else await refreshMachines()
      showToast({
        kind: 'success',
        text: patch.fleetEnabled === true
          ? `已接入远程主机 ${label}`
          : patch.fleetEnabled === false
            ? `已断开远程主机 ${label}`
            : `已更新远程主机 ${label} 保护策略`,
      })
    } else {
      showToast({ kind: 'error', text: res?.message || `更新远程主机 ${label} 失败` })
    }
    return res
  }, [transport, refreshMachines, showToast])

  const handleReconnectMachine = useCallback(async (label) => {
    if (typeof transport?.reconnectMachine !== 'function') {
      return { ok: false, message: '当前传输层不支持重连远程主机' }
    }
    const res = await transport.reconnectMachine(label)
    if (res?.ok) {
      if (Array.isArray(res.machines)) setMachines(res.machines)
      else await refreshMachines()
      showToast({ kind: 'success', text: `已重连远程主机 ${label}` })
    } else {
      showToast({ kind: 'error', text: res?.message || `重连远程主机 ${label} 失败` })
    }
    return res
  }, [transport, refreshMachines, showToast])

  const handleConnectAllMachines = useCallback(async () => {
    if (typeof transport?.connectAllMachines !== 'function') {
      return { ok: false, message: '当前传输层不支持批量连接' }
    }
    const res = await transport.connectAllMachines()
    if (res?.ok) {
      if (Array.isArray(res.machines)) setMachines(res.machines)
      else await refreshMachines()
      const count = Array.isArray(res.connected) ? res.connected.length : 0
      showToast({ kind: 'success', text: count > 0 ? `已接入 ${count} 台可达远程主机` : '没有新的可达远程主机需要连接' })
    } else {
      showToast({ kind: 'error', text: res?.message || '批量连接远程主机失败' })
    }
    return res
  }, [transport, refreshMachines, showToast])

  const handleAddMachine = useCallback(async (payload) => {
    if (typeof transport?.addMachine !== 'function') {
      return { ok: false, message: '当前传输层不支持添加主机' }
    }
    const res = await transport.addMachine(payload)
    if (res?.ok) {
      if (Array.isArray(res.machines)) setMachines(res.machines)
      else await refreshMachines()
      showToast({ kind: 'success', text: `已添加远程主机 ${payload.label}` })
    } else {
      showToast({ kind: 'error', text: res?.message || '添加远程主机失败' })
    }
    return res
  }, [transport, refreshMachines, showToast])

  const handleRemoveMachine = useCallback(async (label) => {
    if (typeof transport?.removeMachine !== 'function') {
      return { ok: false, message: '当前传输层不支持移除主机' }
    }
    const res = await transport.removeMachine(label)
    if (res?.ok) {
      if (Array.isArray(res.machines)) setMachines(res.machines)
      else await refreshMachines()
      showToast({ kind: 'info', text: `已移除自定义主机 ${label}` })
    } else {
      showToast({ kind: 'error', text: res?.message || `移除远程主机 ${label} 失败` })
    }
    return res
  }, [transport, refreshMachines, showToast])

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

  // Fetch telemetry & diagnostics strictly on the monitor route; cancel stale in-flight requests on leave/switch.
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

  const sessionAssets = useMemo(
    () => collectSessionAssets({ frames: framesData?.frames ?? [], screenText: screenData?.text ?? '' }),
    [framesData?.frames, screenData?.text],
  )

  const currentPanePreview = selectedPane?.id
    ? (previewByPane[selectedPane.id] || { tabs: [], activeId: null })
    : { tabs: [], activeId: null }

  const updatePanePreview = useCallback((paneId, updater) => {
    if (!paneId) return
    setPreviewByPane((prev) => {
      const cur = prev[paneId] || { tabs: [], activeId: null }
      const next = updater(cur)
      return { ...prev, [paneId]: next }
    })
  }, [])

  const loadTabContent = useCallback(async (paneId, tabId, filePath, opts = {}) => {
    if (!paneId || !filePath || typeof transport?.getFilePreview !== 'function') return null
    const res = await transport.getFilePreview(paneId, filePath, opts)
    updatePanePreview(paneId, (cur) => ({
      ...cur,
      tabs: cur.tabs.map((t) => {
        if (t.id !== tabId) return t
        if (!res?.ok) {
          return { ...t, loading: false, loadingMore: false, error: res?.message || '无法读取文件内容' }
        }
        const mergedContent = opts.append && t.content
          ? `${t.content}\n${res.content || ''}`
          : (res.content ?? '')
        return {
          ...t,
          loading: false,
          loadingMore: false,
          error: null,
          meta: opts.append && t.meta
            ? { ...res.meta, start: t.meta.start || 1 }
            : res.meta,
          content: mergedContent,
          entries: res.entries ?? t.entries ?? [],
          hexPreview: res.hexPreview ?? '',
        }
      }),
    }))
    return res
  }, [transport, updatePanePreview])

  const handleSmartOpenFile = useCallback(async (req, explicitPane = null) => {
    const targetPane = explicitPane || selectedPane
    if (!targetPane) return
    if (explicitPane?.id) setSelectedId(explicitPane.id)
    setPageView('workspace')
    setRightPanelMode('preview')
    const rawTarget = typeof req === 'string' ? req : (req?.target || req?.file || '')
    if (!rawTarget) return
    const trigger = typeof req === 'object' && req ? req : { target: rawTarget, source: 'chat-link' }

    if (typeof transport?.resolveFile !== 'function' || typeof transport?.getFilePreview !== 'function') {
      setStageDiffFocusFile(rawTarget)
      setActiveTab('diff')
      return
    }

    const paneId = targetPane.id
    const tempId = `pending:${rawTarget}`
    const title = rawTarget.split('/').pop() || rawTarget
    setRightPanelMode('preview')
    updatePanePreview(paneId, (cur) => {
      const existing = cur.tabs.find((t) => t.rawTarget === rawTarget || t.meta?.relPath === rawTarget || t.meta?.path === rawTarget)
      if (existing) {
        const hl = Number.isInteger(trigger.line)
          ? [trigger.line, Number.isInteger(trigger.endLine) ? trigger.endLine : trigger.line]
          : existing.highlightLines
        return {
          tabs: cur.tabs.map((t) => (t.id === existing.id ? { ...t, highlightLines: hl, ...(trigger.preferMode ? { viewMode: trigger.preferMode } : {}) } : t)),
          activeId: existing.id,
        }
      }
      const nextTabs = [...cur.tabs.slice(-11), {
        id: tempId,
        rawTarget,
        title,
        loading: true,
        error: null,
        viewMode: 'source',
        highlightLines: Number.isInteger(trigger.line) ? [trigger.line, trigger.endLine || trigger.line] : null,
      }]
      return { tabs: nextTabs, activeId: tempId }
    })

    const hints = sessionAssets.slice(0, 25).map((a) => a.path)
    const resolvedRes = await transport.resolveFile(paneId, rawTarget, { hints })
    if (!resolvedRes?.ok || !resolvedRes.resolved) {
      // Graceful fallback when running against an older host before restart (raw 404 without contract error)
      if (resolvedRes?.status === 404 && !resolvedRes?.error) {
        updatePanePreview(paneId, (cur) => ({
          tabs: cur.tabs.filter((t) => t.id !== tempId),
          activeId: cur.tabs.filter((t) => t.id !== tempId).slice(-1)[0]?.id ?? null,
        }))
        setStageDiffFocusFile(rawTarget)
        setActiveTab('diff')
        showToast({ kind: 'info', text: '宿主文件预览接口尚未重启生效，已自动回退到变更 Diff 视图。' })
        return
      }
      updatePanePreview(paneId, (cur) => ({
        ...cur,
        tabs: cur.tabs.map((t) => (t.id === tempId ? { ...t, loading: false, error: resolvedRes?.message || '未找到目标文件' } : t)),
      }))
      return
    }

    const resolved = resolvedRes.resolved
    const strategy = decideOpenStrategy(resolved, trigger)
    const tabId = resolved.path
    const prevRes = await transport.getFilePreview(paneId, resolved.path, {
      rev: resolved.gitFallback || null,
    })

    updatePanePreview(paneId, (cur) => {
      const cleaned = cur.tabs.filter((t) => t.id !== tempId && t.id !== tabId)
      const nextTab = {
        id: tabId,
        rawTarget,
        title: resolved.name || title,
        loading: false,
        loadingMore: false,
        error: prevRes?.ok ? null : (prevRes?.message || '无法读取文件'),
        resolved,
        alternatives: resolvedRes.alternatives || [],
        meta: prevRes?.meta || resolved,
        content: prevRes?.content ?? '',
        entries: prevRes?.entries ?? [],
        hexPreview: prevRes?.hexPreview ?? '',
        viewMode: strategy.viewMode,
        highlightLines: strategy.highlightLines,
      }
      return { tabs: [...cleaned.slice(-11), nextTab], activeId: tabId }
    })
  }, [selectedPane, transport, sessionAssets, updatePanePreview, showToast])

  const handleQuoteToComposer = useCallback((payload) => {
    if (!payload?.file) return
    const rangeLabel = payload.startLine
      ? (payload.endLine && payload.endLine > payload.startLine ? `L${payload.startLine}-L${payload.endLine}` : `L${payload.startLine}`)
      : ''
    const refText = rangeLabel ? `@${payload.file}:${rangeLabel}` : `@${payload.file}`
    setStageExternalInsert({
      id: `pv-quote-${previewInsertSeqRef.current++}`,
      text: payload.code ? `${refText}\n\`\`\`\n${payload.code}\n\`\`\`\n` : `${refText} `,
      focus: true,
    })
    setActiveTab('transcript')
  }, [])

  const inspectorOpen = rightPanelMode !== null
  const isRightOverlay = Boolean(previewExpanded || (splitPane && rightPanelMode !== null))
  const effectiveRightWidth = rightPanelMode === 'inspector' ? inspectorWidth : previewWidth

  const health = state?.health
  const counts = state?.counts
  const isOfflineNeverConnected = state && !health?.connected && !state.stale
  const isStale = state && !health?.connected && state.stale
  const isUnsupportedProtocol = state && state.protocol !== 1
  const isEmpty = state && health?.connected && (counts?.agents ?? 0) === 0
  const isCalm = state && health?.connected && (counts?.agents ?? 0) > 0
    && counts.blocked === 0 && counts.working === 0 && counts.done === 0

  return (
    <div className="dsh-fleet-root" data-dsh-fleet-control-room="">
      {/* Top Bar */}
      <header className="dsh-fleet-topbar">
        <div className="dsh-fleet-topbar-left">
          <span className="dsh-fleet-brand dsh-fleet-brand--iconized">
            <IconTile icon={IconCpu} tone="blue" size={20} />
            <span>Agent 舰队</span>
          </span>
          <nav className="dsh-fleet-tabs dsh-fleet-tabs--topbar" role="tablist" aria-label="舰队视图切换">
            <button
              type="button"
              role="tab"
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
              aria-selected={pageView === 'workspace'}
              className={`dsh-fleet-tab ${pageView === 'workspace' ? 'dsh-fleet-tab--active' : ''}`}
              onClick={() => setPageView('workspace')}
            >
              <IconTerminalSquare size={13} />
              <span>工作台</span>
            </button>
            <button
              type="button"
              role="tab"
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

        <div className="dsh-fleet-topbar-right">
          <button
            type="button"
            className={`dsh-fleet-btn dsh-fleet-btn--sm${approvalInboxOpen ? ' dsh-fleet-btn--active' : ''}`}
            onClick={() => openApprovalInbox()}
            aria-expanded={approvalInboxOpen}
            aria-label="打开全局审批队列与冲突雷达"
            title="全局审批队列与 Worktree 冲突雷达 (⌘⇧A / Ctrl+Shift+A)"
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
              <span className="dsh-fleet-pill dsh-fleet-pill--failed dsh-fleet-num" title={`${conflictCount} 处跨 Worktree 冲突`}>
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
                {pageView === 'workspace' && (state?.panes?.length ?? 0) >= 2 && (
                  <button
                    type="button"
                    role="menuitem"
                    className={`dsh-fleet-topbar-overflow-item${splitPaneId ? ' is-active' : ''}`}
                    onClick={() => {
                      setTopbarMoreOpen(false)
                      handleToggleSplitCompare()
                    }}
                  >
                    <IconSplit size={13} />
                    <span>{splitPaneId ? '退出对比' : '双屏对比'}</span>
                  </button>
                )}
                {selectedPane && typeof onPinToRightPane === 'function' && (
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
                  className={`dsh-fleet-topbar-overflow-item${machinesDrawerOpen ? ' is-active' : ''}`}
                  onClick={() => {
                    setTopbarMoreOpen(false)
                    setBotDrawerOpen(false)
                    setSpawnDrawerOpen(false)
                    setMachinesDrawerOpen((v) => !v)
                  }}
                >
                  <IconServer size={13} />
                  <span>远程主机 ({connectedRemoteCount})</span>
                </button>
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
                  setSelectedId(toast.targetPaneId)
                  setToast(null)
                }}
              >
                跳到 {toast.targetLabel || toast.targetPaneId}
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

      {/* Offline (never connected) empty state */}
      {isOfflineNeverConnected ? (
        <div className="dsh-fleet-empty">
          <strong>herdr 未连接</strong>
          <span>{health?.error || '未能连接到 herdr socket，请先启动 herdr 后重试。'}</span>
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--primary" onClick={() => transport.reconnect?.()}>
            重新连接
          </button>
        </div>
      ) : isEmpty ? (
        <div className="dsh-fleet-empty">
          <strong>还没有运行中的 Agent Bot</strong>
          <span>herdr 已连接，当前仅有 {counts?.shells ?? 0} 个普通终端面板。启动任意 Agent 或接入外部 Bot 后会自动出现在这里。</span>
          <div className="dsh-fleet-handoff-actions">
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--primary"
              onClick={() => {
                setBotDrawerOpen(false)
                setSpawnDrawerOpen(true)
              }}
            >
              新建 Agent
            </button>
            <button
              type="button"
              className="dsh-fleet-btn"
              onClick={() => {
                setSpawnDrawerOpen(false)
                setBotDrawerOpen(true)
              }}
            >
              + 接入外部 Agent Bot
            </button>
          </div>
        </div>
      ) : pageView === 'monitor' ? (
        <div className="dsh-fleet-page-scroll">
          <MonitorView
            state={state}
            telemetry={telemetry}
            machines={machines}
            now={now}
            seen={seen}
            transport={transport}
            baseUrl={originBase}
            onSelectPane={(id) => {
              const pid = typeof id === 'string' ? id : id?.id
              if (pid) setSelectedId(pid)
              setPageView('workspace')
              setActiveTab('transcript')
            }}
            onPinPane={onPinToRightPane}
            onPinRight={onPinToRightPane}
            onOpenTerminal={handleOpenPaneTerminal}
            onOpenDiff={(id, target = null) => {
              const pid = typeof id === 'string' ? id : id?.id
              if (pid) setSelectedId(pid)
              if (typeof target === 'string' && target) setStageDiffFocusFile(target)
              setPageView('workspace')
              setActiveTab('diff')
            }}
            onOpenFile={(req, targetPane) => void handleSmartOpenFile(req, targetPane || selectedPane)}
                onSplitCompare={(pane) => handleToggleSplitCompare(pane)}
            onRenamePane={handleRenamePane}
            onRefreshTelemetry={refreshTelemetry}
            perspective={monitorPerspective}
            onPerspectiveChange={setMonitorPerspective}
            diagnostics={diagnostics}
            onClearCache={handleClearCache}
            onRefreshDiagnostics={refreshDiagnostics}
          />
        </div>
      ) : pageView === 'topology' ? (
        <div className="dsh-fleet-page-scroll">
          <TopologyView
            state={state}
            telemetry={telemetry}
            transport={transport}
            baseUrl={originBase}
            machines={machines}
            seen={seen}
            now={now}
            selectedId={selectedId}
            onSelectPane={(id) => {
              const pid = typeof id === 'string' ? id : id?.id
              if (pid) setSelectedId(pid)
              setPageView('workspace')
              setActiveTab('transcript')
            }}
            onPinPane={onPinToRightPane}
            onPinRight={onPinToRightPane}
            onOpenTerminal={handleOpenPaneTerminal}
            onOpenDiff={(id, target = null) => {
              const pid = typeof id === 'string' ? id : id?.id
              if (pid) setSelectedId(pid)
              if (typeof target === 'string' && target) setStageDiffFocusFile(target)
              setPageView('workspace')
              setActiveTab('diff')
            }}
            onOpenFile={(req, targetPane) => void handleSmartOpenFile(req, targetPane || selectedPane)}
            onSpawnInWorktree={() => {
              setBotDrawerOpen(false)
              setMachinesDrawerOpen(false)
              setSpawnDrawerOpen(true)
            }}
            onSplitCompare={(pane) => handleToggleSplitCompare(pane)}
                onRenamePane={handleRenamePane}
            onZoomPane={handleZoomPane}
          />
        </div>
      ) : pageView === 'connections' ? (
        <div className="dsh-fleet-page-scroll">
          <ConnectionsHub
            state={state}
            machines={machines}
            transport={transport}
            baseUrl={originBase}
            onRefreshMachines={refreshMachines}
            onOpenFleet={() => setPageView('workspace')}
          />
        </div>
      ) : (
        <div
          className={`dsh-fleet-body ${inspectorOpen && selectedPane && !isRightOverlay ? '' : 'dsh-fleet-body--no-inspector'}`}
          style={{
            '--fleet-roster-w': `${rosterWidth}px`,
            '--fleet-inspector-w': `${effectiveRightWidth}px`,
          }}
        >
          <Roster
            state={state}
            machines={machines}
            now={now}
            seen={seen}
            selectedId={selectedId}
            onSelect={setSelectedId}
            searchInputRef={searchInputRef}
            onSetPolicy={handleSetPolicy}
            policyUpdating={policyUpdating}
            viewMode={rosterViewMode}
            onViewModeChange={setRosterViewMode}
            renamePaneSignal={renamePaneSignal}
            onRenamePane={handleRenamePane}
            onPinRight={onPinToRightPane}
            onOpenTerminal={handleOpenPaneTerminal}
            onContextMenu={openPaneContextMenu}
            onBatchAction={handleBatchAction}
            onBatchHide={handleBatchHide}
            onOpenSpawnDrawer={() => {
              setBotDrawerOpen(false)
              setMachinesDrawerOpen(false)
              setSpawnDrawerOpen((v) => !v)
            }}
            onOpenBotDrawer={() => {
              setSpawnDrawerOpen(false)
              setMachinesDrawerOpen(false)
              setBotDrawerOpen((v) => !v)
            }}
          />
          <div
            className="dsh-fleet-split-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整左侧名册宽度"
            data-dragging={draggingSplit === 'roster' ? 'true' : undefined}
            onPointerDown={(e) => startSplitDrag('roster', e)}
            onDoubleClick={() => {
              setRosterWidth(ROSTER_W_DEFAULT)
              saveStoredWidth(ROSTER_W_KEY, ROSTER_W_DEFAULT)
            }}
          />
          {splitPane ? (
            <div className="dsh-fleet-split-compare" data-split-compare="">
              <div className="dsh-fleet-split-compare-pane">
                <Stage
                  pane={selectedPane}
                  panes={state?.panes ?? []}
                  now={now}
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
                  onHandoffContinue={handleHandoff}
                  onRenamePane={handleRenamePane}
                  onMetricsChange={handleSelectedMetricsChange}
                  inspectorOpen={false}
                  onToggleInspector={null}
                  transport={transport}
                  baseUrl={originBase}
                  machines={machines}
                  terminalInitialMode={terminalIntent.mode}
                  onOpenOfficialTerminal={onOpenOfficialTerminal}
                  onOpenMachines={() => setPageView('connections')}
                  onOpenFile={(req) => void handleSmartOpenFile(req, selectedPane)}
                  externalInsertProp={stageExternalInsert}
                  diffFocusFileProp={stageDiffFocusFile}
                />
              </div>
              <div className="dsh-fleet-split-compare-pane dsh-fleet-split-compare-pane--secondary">
                <div className="dsh-fleet-split-compare-bar">
                  <span className="dsh-fleet-split-compare-label">
                    <IconSplit size={12} />
                    <span>对比工作台</span>
                  </span>
                  <AppleSelect className="dsh-fleet-select" value={splitPane.id} onChange={setSplitPaneId} ariaLabel="选择对比面板" options={(state?.panes ?? []).map((p) => ({ value: p.id, label: paneDisplayTitle(p) + ' (' + (p.workspaceLabel || p.id) + ')' }))} />
                  <button
                    type="button"
                    className="dsh-fleet-ghost-btn"
                    onClick={() => setSplitPaneId(null)}
                    aria-label="关闭双屏对比"
                    title="关闭双屏对比"
                  >
                    <IconClose size={12} />
                  </button>
                </div>
                <Stage
                  pane={splitPane}
                  panes={state?.panes ?? []}
                  now={now}
                  seen={seen}
                  activeTab={splitTab}
                  onTabChange={setSplitTab}
                  framesData={splitFramesData}
                  framesLoading={splitFramesLoading}
                  onLoadEarlier={handleLoadEarlierSplit}
                  screenData={splitScreenData}
                  screenLoading={splitScreenLoading}
                  onRefreshScreen={refreshSplitScreen}
                  onAct={handleAct}
                  onHandoff={handleAgentHandoff}
                  onHandoffContinue={handleHandoff}
                  onRenamePane={handleRenamePane}
                  inspectorOpen={false}
                  onToggleInspector={null}
                  transport={transport}
                  baseUrl={originBase}
                  machines={machines}
                  onOpenOfficialTerminal={onOpenOfficialTerminal}
                  onOpenMachines={() => setPageView('connections')}
                  onOpenFile={(req) => void handleSmartOpenFile(req, splitPane)}
                />
              </div>
            </div>
          ) : (
            <Stage
              pane={selectedPane}
              panes={state?.panes ?? []}
              now={now}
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
              onHandoffContinue={handleHandoff}
              onRenamePane={handleRenamePane}
              onMetricsChange={handleSelectedMetricsChange}
              inspectorOpen={rightPanelMode === 'inspector'}
              onToggleInspector={() => setRightPanelMode((m) => (m === 'inspector' ? null : 'inspector'))}
              onOpenAssets={() => setRightPanelMode((m) => (m === 'assets' ? null : 'assets'))}
              assetsOpen={rightPanelMode === 'assets'}
              assetsCount={sessionAssets.length}
              onOpenFile={(req) => void handleSmartOpenFile(req, selectedPane)}
              externalInsertProp={stageExternalInsert}
              diffFocusFileProp={stageDiffFocusFile}
              transport={transport}
              baseUrl={originBase}
              machines={machines}
              terminalInitialMode={terminalIntent.mode}
              onOpenOfficialTerminal={onOpenOfficialTerminal}
              onOpenMachines={() => setPageView('connections')}
            />
          )}
          {rightPanelMode !== null && selectedPane && (
            <>
              {!isRightOverlay && (
                <div
                  className="dsh-fleet-split-handle dsh-fleet-split-handle--inspector"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="调整右侧工作台宽度"
                  data-dragging={draggingSplit === 'inspector' ? 'true' : undefined}
                  onPointerDown={(e) => startSplitDrag('inspector', e)}
                  onDoubleClick={() => {
                    if (rightPanelMode === 'inspector') {
                      setInspectorWidth(INSPECTOR_W_DEFAULT)
                      saveStoredWidth(INSPECTOR_W_KEY, INSPECTOR_W_DEFAULT)
                    } else {
                      setPreviewWidth(PREVIEW_W_DEFAULT)
                      saveStoredWidth(PREVIEW_W_KEY, PREVIEW_W_DEFAULT)
                    }
                  }}
                />
              )}
              <FilePreviewWorkbench
                mode={rightPanelMode}
                onModeChange={(next) => {
                  setRightPanelMode(next)
                  if (next === 'inspector') setPreviewExpanded(false)
                }}
                pane={selectedPane}
                now={now}
                metrics={selectedMetrics}
                tabs={currentPanePreview.tabs}
                activeTabId={currentPanePreview.activeId}
                onSelectTab={(id) => updatePanePreview(selectedPane.id, (cur) => ({ ...cur, activeId: id }))}
                onCloseTab={(id) => {
                  updatePanePreview(selectedPane.id, (cur) => {
                    const nextTabs = cur.tabs.filter((t) => t.id !== id)
                    const nextActive = cur.activeId === id ? (nextTabs[nextTabs.length - 1]?.id ?? null) : cur.activeId
                    return { tabs: nextTabs, activeId: nextActive }
                  })
                }}
                onRefreshTab={(id) => {
                  const tab = currentPanePreview.tabs.find((t) => t.id === id)
                  if (tab?.meta?.path) void loadTabContent(selectedPane.id, id, tab.meta.path, { rev: tab.meta?.gitFallback || null })
                }}
                onSwitchViewMode={(id, nextView) => {
                  updatePanePreview(selectedPane.id, (cur) => ({
                    ...cur,
                    tabs: cur.tabs.map((t) => (t.id === id ? { ...t, viewMode: nextView } : t)),
                  }))
                }}
                onPickAlternative={(id, alt) => {
                  if (!alt?.path) return
                  void handleSmartOpenFile({ target: alt.path, source: 'disambiguate' }, selectedPane)
                  updatePanePreview(selectedPane.id, (cur) => ({
                    ...cur,
                    tabs: cur.tabs.filter((t) => t.id !== id),
                  }))
                }}
                onLoadMoreLines={(id) => {
                  const tab = currentPanePreview.tabs.find((t) => t.id === id)
                  if (!tab?.meta?.path) return
                  const nextStart = (tab.meta.end || 2000) + 1
                  updatePanePreview(selectedPane.id, (cur) => ({
                    ...cur,
                    tabs: cur.tabs.map((t) => (t.id === id ? { ...t, loadingMore: true } : t)),
                  }))
                  void loadTabContent(selectedPane.id, id, tab.meta.path, { start: nextStart, end: nextStart + 1999, append: true })
                }}
                onToggleRevealEnv={(id, reveal) => {
                  const tab = currentPanePreview.tabs.find((t) => t.id === id)
                  if (!tab?.meta?.path) return
                  void loadTabContent(selectedPane.id, id, tab.meta.path, { reveal })
                }}
                sessionAssets={sessionAssets}
                transport={transport}
                originBase={originBase}
                onOpenFile={(req) => void handleSmartOpenFile(req, selectedPane)}
                onOpenInDiff={(file) => {
                  setStageDiffFocusFile(file)
                  setActiveTab('diff')
                  if (previewExpanded) setPreviewExpanded(false)
                }}
                onOpenDshFile={onOpenDshFile}
                onQuoteToComposer={handleQuoteToComposer}
                onAct={handleAct}
                onRenamePane={handleRenamePane}
                expanded={previewExpanded}
                onToggleExpand={() => setPreviewExpanded((v) => !v)}
                overlay={Boolean(splitPane && rightPanelMode !== null)}
                onClose={() => {
                  setPreviewExpanded(false)
                  setRightPanelMode(null)
                }}
                inspectorNode={
                  <Inspector
                    pane={selectedPane}
                    panes={state?.panes ?? []}
                    now={now}
                    metrics={selectedMetrics}
                    screenData={screenData}
                    transport={transport}
                    screenLoading={screenLoading}
                    sessionAssets={sessionAssets}
                    onRefreshScreen={refreshScreen}
                    onAct={handleAct}
                    onRenamePane={handleRenamePane}
                    onHandoff={handleAgentHandoff}
                    onSelectPane={(id) => setSelectedId(id)}
                    onOpenTerminal={handleOpenPaneTerminal}
                      onOpenDiff={(file) => {
                      if (file) setStageDiffFocusFile(file)
                      setActiveTab('diff')
                    }}
                    onOpenFile={(req) => void handleSmartOpenFile(req, selectedPane)}
                    onPinRight={onPinToRightPane}
                    onSplitCompare={handleToggleSplitCompare}
                    onClose={() => setRightPanelMode(null)}
                    embedded
                  />
                }
              />
            </>
          )}
        </div>
      )}
      {pageView !== 'workspace' && <ContextDock className="dsh-fleet-context-dock--shell" />}

      {/* Global ⌘K Command Palette */}
      <FleetCommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        panes={state?.panes ?? []}
        machines={machines}
        pendingApprovals={blockedCount}
        now={now}
        onSelectPane={(id) => {
          setSelectedId(id)
          setPageView('workspace')
        }}
        onSwitchView={(viewKey, perspective) => {
          if (viewKey === 'monitor' || viewKey === 'topology' || viewKey === 'workspace' || viewKey === 'connections') {
            setPageView(viewKey)
            if (viewKey === 'monitor' && perspective) setMonitorPerspective(perspective)
          }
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
        onOpenSsh={(machine) => onOpenSshTerminal?.(machine)}
        onOpenSpawn={() => {
          setBotDrawerOpen(false)
          setMachinesDrawerOpen(false)
          setSpawnDrawerOpen(true)
        }}
        onJumpNextBlocked={() => {
          setPageView('workspace')
          jumpNextAttention()
        }}
        onRenameCurrentPane={() => {
          triggerInlineRename(selectedId)
        }}
        onToggleRosterMode={() => {
          setPageView('workspace')
          setRosterViewMode((m) => (m === 'tree' ? 'attention' : 'tree'))
        }}
        onRunAction={(actionName, item) => {
          if (actionName === 'split' || actionName === 'toggle-split') {
            handleToggleSplitCompare()
          } else if (actionName === 'rename-pane') {
            triggerInlineRename(selectedId)
          } else if (actionName === 'toggle-roster-mode') {
            setPageView('workspace')
            setRosterViewMode((m) => (m === 'tree' ? 'attention' : 'tree'))
          } else if (actionName === 'open-approvals') {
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
          } else if (actionName === 'connect-bot') {
            setSpawnDrawerOpen(false)
            setMachinesDrawerOpen(false)
            setBotDrawerOpen(true)
          }
        }}
      />

      {/* Global ⌘⇧A Approval Inbox & Cross-Worktree Conflict Radar */}
      <ApprovalInboxModal
        open={approvalInboxOpen}
        initialTab={approvalInboxTab}
        onClose={() => setApprovalInboxOpen(false)}
        panes={state?.panes ?? []}
        conflicts={effectiveConflicts}
        conflictsLoading={conflictsLoading}
        now={now}
        onAct={handleAct}
        onRespondAcpPermission={handleRespondAcpPermission}
        onLocatePane={(paneId) => {
          if (paneId) setSelectedId(paneId)
          setPageView('workspace')
          setActiveTab('transcript')
        }}
        onOpenDiff={(paneId, file) => {
          if (paneId) setSelectedId(paneId)
          if (typeof file === 'string' && file) setStageDiffFocusFile(file)
          setPageView('workspace')
          setActiveTab('diff')
        }}
        onRefreshConflicts={refreshConflicts}
      />

      {/* DSH Right-Click Context Menu */}
      <PaneContextMenu
        menu={contextMenu}
        machines={machines}
        onClose={() => setContextMenu(null)}
        onFocusChat={(pane) => {
          setSelectedId(pane.id)
          setPageView('workspace')
          setActiveTab('transcript')
        }}
        onPinRight={onPinToRightPane}
        onSplitCompare={(pane) => handleToggleSplitCompare(pane)}
        onOpenTerminal={handleOpenPaneTerminal}
        onRenamePane={(pane) => triggerInlineRename(pane)}
        onInterrupt={async (pane) => {
          const res = await handleAct({ verb: 'interrupt', pane: pane.id })
          showToast({
            kind: res?.ok ? 'info' : 'error',
            text: res?.ok ? `已向 ${paneDisplayTitle(pane)} 发送中断` : (res?.message || '中断失败'),
          })
        }}
        onCopySummary={handleCopyPaneSummary}
      />

      {/* Compact bottom keyboard hint strip */}
      <footer className="dsh-fleet-hintbar dsh-fleet-num" aria-label="快捷键提示">
        <span>⌘K 命令面板 · ⌘⇧A 审批/冲突 · ⌘] 右侧栏 · j/k 切换 · ⌘⌥A 跳待处理 · 右键菜单 · Esc 关闭</span>
      </footer>
    </div>
  )
}
