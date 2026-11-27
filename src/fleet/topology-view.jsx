/**
 * Interactive Multi-Dimensional Structure & Semantic Topology View (V6).
 * Provides a clean DSH segmented 4-lens switcher persisted to `localStorage['dsh-fleet:structure-lens']`:
 *   - 'graph'     : Semantic Team & Worktree Topology (3-tier hairline Bézier graph with bold sessionTitle,
 *                   2-line taskBrief, Worktree/Branch/Host/Gate badges, and Portal TaskHoverCard)
 *   - 'worktrees' : WorktreeTreeView (Git Repo -> Main / Worktrees -> Resident Agents)
 *   - 'spatial'   : TabSpatialBlueprint (Proportional split-pane maps from Herdr layouts[])
 *   - 'hierarchy' : HostHierarchyTree (Collapsible Host -> Workspace -> Tab -> Pane tree)
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  formatElapsed,
  isStalled,
  isUnread,
  sortByAttention,
} from '../../lib/fleet/attention.js'
import {
  WithTaskHover,
  paneDisplayTitle,
  paneMachineKey,
  paneWorkBrief,
} from './hover-card.jsx'
import {
  AgentGlyph,
  IconGitBranch,
  IconLayout,
  IconLock,
  IconServer,
  IconShield,
  IconSplit,
  IconWorktree,
} from './icons.jsx'
import {
  HostHierarchyTree,
  TabSpatialBlueprint,
  WorktreeTreeView,
} from './structure-views.jsx'

const LENS_STORAGE_KEY = 'dsh-fleet:structure-lens'
const VALID_LENSES = new Set(['graph', 'worktrees', 'spatial', 'hierarchy'])

const LENS_TABS = [
  { key: 'graph', label: '语义拓扑', icon: 'graph' },
  { key: 'worktrees', label: 'Worktree 树', icon: 'worktrees' },
  { key: 'spatial', label: 'Tab 分屏蓝图', icon: 'spatial' },
  { key: 'hierarchy', label: '主机层级树', icon: 'hierarchy' },
]

const STATUS_COLORS = {
  working: 'var(--dsw-alias-state-business-primary, var(--fleet-c-working, #3964fe))',
  blocked: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, var(--fleet-c-blocked, #ff9f0a)))',
  done: 'var(--dsw-alias-state-success-primary, var(--fleet-c-success, #30d158))',
  stalled: 'var(--dsw-alias-state-error-primary, var(--fleet-c-error, #ff453a))',
  idle: 'var(--fleet-c-idle, #8e8e93)',
  unknown: 'var(--fleet-c-idle, #8e8e93)',
}

const GATE_LABELS = {
  passed: '门禁通过',
  failed: '门禁失败',
  running: '门禁运行中',
  stale: '门禁过期',
}

function loadStoredLens(fallback = 'graph') {
  try {
    const raw = globalThis.localStorage?.getItem(LENS_STORAGE_KEY)
    if (raw && VALID_LENSES.has(raw)) return raw
  } catch { /* ignore */ }
  return VALID_LENSES.has(fallback) ? fallback : 'graph'
}

function saveStoredLens(lens) {
  try {
    globalThis.localStorage?.setItem(LENS_STORAGE_KEY, lens)
  } catch { /* ignore */ }
}

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

function isAcpPane(pane) {
  return Boolean(
    pane && (
      pane.id?.startsWith('acp:') ||
      pane.agent?.kind === 'acp' ||
      pane.agent?.session?.source?.startsWith?.('acp')
    ),
  )
}

function isRemotePane(pane) {
  return Boolean(pane?.isRemote || paneMachineKey(pane) !== 'local')
}

function effectiveStatus(pane, now) {
  if (!pane) return 'idle'
  if (pane.status === 'working' && (pane.stalled === true || isStalled(pane, now))) return 'stalled'
  if (pane.status === 'blocked' || pane.status === 'working' || pane.status === 'done' || pane.status === 'idle') {
    return pane.status
  }
  return 'unknown'
}

function dotClassFor(status) {
  if (status === 'working') return 'dsh-fleet-dot dsh-fleet-dot--working'
  if (status === 'blocked') return 'dsh-fleet-dot dsh-fleet-dot--blocked'
  if (status === 'done') return 'dsh-fleet-dot dsh-fleet-dot--done'
  if (status === 'stalled') return 'dsh-fleet-dot dsh-fleet-dot--stalled'
  if (status === 'idle') return 'dsh-fleet-dot dsh-fleet-dot--idle'
  return 'dsh-fleet-dot dsh-fleet-dot--unknown'
}

function workspaceNameFor(pane) {
  if (pane?.workspaceLabel && pane.workspaceLabel.trim()) return pane.workspaceLabel.trim()
  if (typeof pane?.cwd === 'string' && pane.cwd.trim()) {
    const parts = pane.cwd.trim().replace(/\/+$/, '').split('/').filter(Boolean)
    if (parts.length > 0) return parts[parts.length - 1]
  }
  return pane?.workspaceId || '默认工作区'
}

function workspaceIdFor(pane) {
  const mKey = paneMachineKey(pane)
  return `ws:${mKey}:${workspaceNameFor(pane)}`
}

function worktreeLabelFor(pane) {
  if (typeof pane?.worktree === 'string' && pane.worktree.trim()) return `wt:${pane.worktree.trim()}`
  if (typeof pane?.cwd === 'string') {
    const m = pane.cwd.match(/\.worktrees\/([^/]+)/)
    if (m?.[1]) return `wt:${m[1]}`
  }
  return null
}

function edgeStroke(status, highlighted) {
  if (status === 'blocked') return STATUS_COLORS.blocked
  if (status === 'stalled') return STATUS_COLORS.stalled
  if (highlighted) return 'var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))'
  if (status === 'working') return STATUS_COLORS.working
  if (status === 'done') return STATUS_COLORS.done
  return 'var(--dsw-alias-border-l2, var(--fleet-border-strong, rgba(0, 0, 0, 0.14)))'
}

function bezierPath(x1, y1, x2, y2) {
  const dx = Math.max(28, Math.abs(x2 - x1) * 0.48)
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
}

function LensIcon({ kind }) {
  if (kind === 'worktrees') return <IconWorktree size={12} />
  if (kind === 'spatial') return <IconSplit size={12} />
  if (kind === 'hierarchy') return <IconServer size={12} />
  return <IconLayout size={12} />
}

export function TopologyView({
  state,
  seen = {},
  now = Date.now(),
  selectedId = null,
  onSelectPane,
  onPinPane,
  onPinRight,
  onOpenTerminal,
  onOpenDiff,
  onSpawnInWorktree,
  onZoomPane,
  worktrees = null,
  machines = null,
  initialLens = null,
}) {
  const containerRef = useRef(null)
  const nodeRefs = useRef(new Map())
  const [lens, setLens] = useState(() => (
    initialLens && VALID_LENSES.has(initialLens) ? initialLens : loadStoredLens('graph')
  ))
  const [activeWorkspace, setActiveWorkspace] = useState(null)
  const [activeMachine, setActiveMachine] = useState(null)
  const [measured, setMeasured] = useState({ width: 0, height: 0, edges: [] })

  const effectivePin = onPinRight || onPinPane

  const switchLens = (nextLens) => {
    if (!VALID_LENSES.has(nextLens)) return
    setLens(nextLens)
    saveStoredLens(nextLens)
  }

  const allPanes = useMemo(
    () => (Array.isArray(state?.panes) ? state.panes.filter(Boolean) : []),
    [state],
  )

  const graph = useMemo(() => {
    const agentPanes = sortByAttention(
      allPanes.filter((p) => p && p.agent !== null),
      { now, seen },
    )

    const machineMap = new Map()
    for (const pane of agentPanes) {
      const key = paneMachineKey(pane)
      if (!machineMap.has(key)) {
        machineMap.set(key, {
          key,
          label: key === 'local' ? (state?.machine?.label || '本机') : key,
          isLocal: key === 'local',
          count: 0,
          readOnly: key !== 'local' && !pane.writable && pane.writableReason === 'machine-read-only',
        })
      }
      const entry = machineMap.get(key)
      entry.count += 1
      if (pane.writable) entry.readOnly = false
    }
    const machineList = Array.from(machineMap.values()).sort((a, b) => {
      if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1
      return a.label.localeCompare(b.label)
    })
    const hasRemoteMachines = machineList.some((m) => !m.isLocal)

    // Tier 1: Workspaces / Projects (scoped per host machine)
    const wsMap = new Map()
    for (const pane of agentPanes) {
      const label = workspaceNameFor(pane)
      const machine = paneMachineKey(pane)
      const wsKey = workspaceIdFor(pane)
      if (!wsMap.has(wsKey)) {
        wsMap.set(wsKey, {
          id: wsKey,
          label,
          machine,
          isRemote: machine !== 'local',
          panes: [],
          working: 0,
          blocked: 0,
          done: 0,
          stalled: 0,
        })
      }
      const ws = wsMap.get(wsKey)
      ws.panes.push(pane)
      const st = effectiveStatus(pane, now)
      if (st === 'working') ws.working += 1
      else if (st === 'blocked') ws.blocked += 1
      else if (st === 'done') ws.done += 1
      else if (st === 'stalled') ws.stalled += 1
    }

    const workspaces = Array.from(wsMap.values())
    const codingAgents = agentPanes.filter((p) => !isBotPane(p))
    const botAgents = agentPanes.filter((p) => isBotPane(p))

    const codingGroupMap = new Map()
    for (const pane of codingAgents) {
      const key = paneMachineKey(pane)
      if (!codingGroupMap.has(key)) {
        codingGroupMap.set(key, {
          key,
          label: key === 'local' ? (state?.machine?.label || '本机') : key,
          isRemote: key !== 'local',
          panes: [],
        })
      }
      codingGroupMap.get(key).panes.push(pane)
    }
    const codingGroups = Array.from(codingGroupMap.values()).sort((a, b) => {
      if (a.isRemote !== b.isRemote) return a.isRemote ? 1 : -1
      return a.label.localeCompare(b.label)
    })

    const gateNodes = codingAgents
      .filter((p) => p.checks?.gate && p.checks.gate !== 'none')
      .map((p) => ({
        id: `gate:${p.id}`,
        kind: 'gate',
        pane: p,
        machine: paneMachineKey(p),
        gate: p.checks.gate,
        title: paneDisplayTitle(p),
        durationMs: p.checks?.durationMs ?? null,
        summary: p.checks?.failure?.message || p.checks?.steps?.[0]?.summary || GATE_LABELS[p.checks.gate] || p.checks.gate,
      }))

    const tier3Items = [
      ...botAgents.map((p) => ({ id: `node:${p.id}`, kind: 'bot', machine: paneMachineKey(p), pane: p })),
      ...gateNodes,
    ]

    const edges = []
    for (const ws of workspaces) {
      for (const pane of ws.panes) {
        const st = effectiveStatus(pane, now)
        const targetId = `node:${pane.id}`
        edges.push({
          id: `${ws.id}->${targetId}`,
          from: ws.id,
          to: targetId,
          paneId: pane.id,
          wsId: ws.id,
          machine: ws.machine,
          status: st,
          active: st === 'working' || st === 'blocked' || pane.id === selectedId,
        })
      }
    }
    for (const g of gateNodes) {
      edges.push({
        id: `node:${g.pane.id}->${g.id}`,
        from: `node:${g.pane.id}`,
        to: g.id,
        paneId: g.pane.id,
        wsId: workspaceIdFor(g.pane),
        machine: g.machine,
        status: g.gate === 'failed' ? 'stalled' : g.gate === 'passed' ? 'done' : 'working',
        active: g.gate === 'running' || g.gate === 'failed' || g.pane.id === selectedId,
      })
    }

    return {
      agentPanes,
      machines: machineList,
      hasRemoteMachines,
      workspaces,
      codingAgents,
      codingGroups,
      tier3Items,
      edges,
    }
  }, [allPanes, state?.machine?.label, now, seen, selectedId])

  const registerNode = (id) => (el) => {
    if (el) nodeRefs.current.set(id, el)
    else nodeRefs.current.delete(id)
  }

  const measureEdges = () => {
    const root = containerRef.current
    if (!root) return
    const rootRect = root.getBoundingClientRect()
    if (!rootRect || rootRect.width <= 0 || rootRect.height <= 0) return

    const nextEdges = []
    for (const edge of graph.edges) {
      const fromEl = nodeRefs.current.get(edge.from)
      const toEl = nodeRefs.current.get(edge.to)
      if (!fromEl || !toEl) continue
      const fr = fromEl.getBoundingClientRect()
      const tr = toEl.getBoundingClientRect()
      const x1 = fr.right - rootRect.left
      const y1 = fr.top - rootRect.top + fr.height / 2
      const x2 = tr.left - rootRect.left
      const y2 = tr.top - rootRect.top + tr.height / 2
      nextEdges.push({ ...edge, x1, y1, x2, y2 })
    }
    setMeasured({
      width: rootRect.width,
      height: rootRect.height,
      edges: nextEdges,
    })
  }

  useLayoutEffect(() => {
    if (lens !== 'graph') return
    measureEdges()
  }, [lens, graph, activeWorkspace, activeMachine, selectedId])

  useEffect(() => {
    if (lens !== 'graph') return undefined
    const root = containerRef.current
    if (!root || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(() => measureEdges())
    ro.observe(root)
    return () => ro.disconnect()
  }, [lens, graph])

  const fallbackSvg = useMemo(() => {
    const width = 900
    const rowH = 104
    const maxRows = Math.max(
      1,
      graph.workspaces.length,
      graph.codingAgents.length,
      graph.tier3Items.length,
    )
    const height = Math.max(240, maxRows * rowH)

    const wsIdx = new Map(graph.workspaces.map((w, i) => [w.id, i]))
    const agentIdx = new Map(graph.codingAgents.map((p, i) => [`node:${p.id}`, i]))
    const t3Idx = new Map(graph.tier3Items.map((item, i) => [item.id, i]))

    const edges = graph.edges.map((edge) => {
      let x1 = 230
      let y1 = 52
      let x2 = 340
      let y2 = 52
      if (wsIdx.has(edge.from)) {
        x1 = 230
        y1 = wsIdx.get(edge.from) * rowH + 52
      } else if (agentIdx.has(edge.from)) {
        x1 = 590
        y1 = agentIdx.get(edge.from) * rowH + 52
      }
      if (agentIdx.has(edge.to)) {
        x2 = 330
        y2 = agentIdx.get(edge.to) * rowH + 52
      } else if (t3Idx.has(edge.to)) {
        x2 = 670
        y2 = t3Idx.get(edge.to) * rowH + 52
      }
      return { ...edge, x1, y1, x2, y2 }
    })

    return { width, height, edges }
  }, [graph])

  const svgModel = measured.width > 0 && measured.edges.length > 0 ? measured : fallbackSvg

  const isDimmedByFilter = (wsId, machine) => {
    if (activeWorkspace && wsId !== activeWorkspace) return true
    if (activeMachine && machine !== activeMachine) return true
    return false
  }

  return (
    <div
      className="dsh-fleet-stage-scroll dsh-fleet-topology"
      data-fleet-view="topology"
      data-structure-lens={lens}
      style={{ gap: 12, padding: '14px 16px 22px' }}
    >
      {/* Top Bar: Title + DSH Segmented 4-Lens Switcher + Host Filters */}
      <div
        className="dsh-fleet-topology-head"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 14, fontWeight: 600 }}>结构与语义拓扑</strong>
          <div
            className="dsh-fleet-segmented dsh-fleet-lens-switcher"
            role="tablist"
            aria-label="多维结构视角切换"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              padding: 3,
              borderRadius: 9,
              border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
              background: 'var(--fleet-bg-elev)',
            }}
          >
            {LENS_TABS.map((tab) => {
              const active = lens === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-lens-tab={tab.key}
                  className={`dsh-fleet-segmented-btn${active ? ' dsh-fleet-segmented-btn--active' : ''}`}
                  onClick={() => switchLens(tab.key)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '4px 10px',
                    borderRadius: 6,
                    border: 'none',
                    background: active ? 'var(--fleet-bg)' : 'transparent',
                    color: active ? 'var(--fleet-text)' : 'var(--fleet-text-2)',
                    fontSize: 12,
                    fontWeight: active ? 580 : 480,
                    boxShadow: active ? '0 1px 3px rgba(0, 0, 0, 0.08)' : 'none',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    transition: 'background 120ms ease, color 120ms ease',
                  }}
                >
                  <LensIcon kind={tab.icon} />
                  <span>{tab.label}</span>
                </button>
              )
            })}
          </div>
          <span className="dsh-fleet-pill dsh-fleet-num">
            {graph.machines.length || 1} 主机 · {graph.workspaces.length} 工作区 · {allPanes.length} 面板
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11, color: 'var(--fleet-text-3)' }}>
          {lens === 'graph' && graph.hasRemoteMachines && (
            <div className="dsh-fleet-source-pills dsh-fleet-topology-machines" role="group" aria-label="按主机筛选拓扑">
              <button
                type="button"
                className={`dsh-fleet-source-pill${activeMachine === null ? ' dsh-fleet-source-pill--active' : ''}`}
                onClick={() => setActiveMachine(null)}
              >
                全部主机
              </button>
              {graph.machines.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  className={`dsh-fleet-source-pill${activeMachine === m.key ? ' dsh-fleet-source-pill--active' : ''}`}
                  onClick={() => setActiveMachine((cur) => (cur === m.key ? null : m.key))}
                >
                  <IconServer size={11} />
                  <span>{m.label}</span>
                  <span className="dsh-fleet-num">{m.count}</span>
                </button>
              ))}
            </div>
          )}
          {lens === 'graph' && (activeWorkspace || activeMachine) && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => {
                setActiveWorkspace(null)
                setActiveMachine(null)
              }}
            >
              清除高亮
            </button>
          )}
          <span>悬停任意节点预览任务详情 · 单击聚焦</span>
        </div>
      </div>

      {/* Lens 2: Worktree Tree */}
      {lens === 'worktrees' && (
        <WorktreeTreeView
          panes={allPanes}
          worktrees={worktrees || state?.worktrees || []}
          now={now}
          selectedId={selectedId}
          onSelectPane={onSelectPane}
          onOpenDiff={onOpenDiff}
          onSpawnInWorktree={onSpawnInWorktree}
          onPinRight={effectivePin}
          onOpenTerminal={onOpenTerminal}
        />
      )}

      {/* Lens 3: Tab Spatial Layout Blueprint */}
      {lens === 'spatial' && (
        <TabSpatialBlueprint
          panes={allPanes}
          layouts={state?.layouts || []}
          workspaces={state?.workspaces || []}
          now={now}
          selectedId={selectedId}
          onSelectPane={onSelectPane}
          onZoomPane={onZoomPane}
          onPinRight={effectivePin}
          onOpenTerminal={onOpenTerminal}
        />
      )}

      {/* Lens 4: 4-Tier Host Hierarchy Tree */}
      {lens === 'hierarchy' && (
        <HostHierarchyTree
          panes={allPanes}
          machines={machines || state?.machines || []}
          now={now}
          selectedId={selectedId}
          onSelectPane={onSelectPane}
          onPinRight={effectivePin}
          onOpenTerminal={onOpenTerminal}
        />
      )}

      {/* Lens 1: Semantic Team & Worktree Topology Graph */}
      {lens === 'graph' && (
        graph.agentPanes.length === 0 ? (
          <div className="dsh-fleet-empty">
            <strong>暂无语义拓扑节点</strong>
            <div style={{ fontSize: 12, color: 'var(--fleet-text-3)' }}>
              启动编码 Agent、接入远程 Herdr 主机或外部 Bot 后，这里将展示任务语义与 Agent 舰队的实时拓扑连接。
            </div>
          </div>
        ) : (
          <div
            ref={containerRef}
            className="dsh-fleet-topology-canvas"
            style={{
              position: 'relative',
              display: 'grid',
              gridTemplateColumns: graph.tier3Items.length > 0
                ? 'minmax(185px, 0.85fr) minmax(280px, 1.55fr) minmax(200px, 0.95fr)'
                : 'minmax(200px, 0.85fr) minmax(320px, 1.65fr)',
              gap: 48,
              alignItems: 'start',
              padding: '16px 14px',
              borderRadius: 12,
              border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
              background: 'var(--fleet-bg-elev)',
              minHeight: 240,
              overflowX: 'auto',
            }}
          >
            {/* Minimal Hairline SVG Bézier Connector Overlay */}
            <svg
              viewBox={`0 0 ${svgModel.width} ${svgModel.height}`}
              width={measured.width > 0 ? measured.width : '100%'}
              height={measured.height > 0 ? measured.height : '100%'}
              aria-hidden="true"
              style={{
                position: 'absolute',
                inset: 0,
                pointerEvents: 'none',
                overflow: 'visible',
                zIndex: 0,
              }}
            >
              {svgModel.edges.map((edge) => {
                const dimmed = isDimmedByFilter(edge.wsId, edge.machine)
                const highlighted = !dimmed && (
                  edge.paneId === selectedId ||
                  (activeWorkspace && edge.wsId === activeWorkspace) ||
                  (activeMachine && edge.machine === activeMachine)
                )
                const stroke = edgeStroke(edge.status, highlighted)
                const opacity = dimmed ? 0.12 : (highlighted ? 0.88 : (edge.active ? 0.68 : 0.42))
                const strokeWidth = highlighted ? 1.75 : (edge.active ? 1.35 : 1.0)
                return (
                  <g key={edge.id}>
                    <path
                      d={bezierPath(edge.x1, edge.y1, edge.x2, edge.y2)}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={strokeWidth}
                      strokeOpacity={opacity}
                      strokeDasharray={edge.status === 'blocked' ? '4 3' : undefined}
                    />
                    <circle cx={edge.x1} cy={edge.y1} r={2} fill={stroke} fillOpacity={opacity} />
                    <circle cx={edge.x2} cy={edge.y2} r={2} fill={stroke} fillOpacity={opacity} />
                  </g>
                )
              })}
            </svg>

            {/* Tier 1: Workspaces / Projects */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, position: 'relative', zIndex: 1 }}>
              <div style={tierHeaderStyle}>工作区 / 项目</div>
              {graph.workspaces.map((ws) => {
                const isSelectedWs = activeWorkspace === ws.id
                const dimmed = Boolean(activeMachine && ws.machine !== activeMachine)
                const hasBlocked = ws.blocked > 0
                return (
                  <button
                    key={ws.id}
                    ref={registerNode(ws.id)}
                    type="button"
                    className={`dsh-fleet-topology-ws${isSelectedWs ? ' dsh-fleet-topology-ws--active' : ''}`}
                    onClick={() => setActiveWorkspace((cur) => (cur === ws.id ? null : ws.id))}
                    data-topology-workspace={ws.label}
                    data-topology-machine={ws.machine}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      width: '100%',
                      padding: '10px 11px',
                      borderRadius: 9,
                      border: `0.5px solid ${
                        isSelectedWs
                          ? 'var(--fleet-border-selected)'
                          : hasBlocked
                            ? `color-mix(in srgb, ${STATUS_COLORS.blocked} 45%, transparent)`
                            : 'var(--dsw-alias-border-l2, var(--fleet-border-strong))'
                      }`,
                      background: isSelectedWs
                        ? 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 8%, var(--fleet-bg))'
                        : 'var(--fleet-bg)',
                      color: 'var(--fleet-text)',
                      textAlign: 'left',
                      cursor: 'pointer',
                      opacity: dimmed ? 0.34 : 1,
                      transition: 'opacity 140ms ease, border-color 140ms ease',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <strong
                        title={ws.label}
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {ws.label}
                      </strong>
                      <span className="dsh-fleet-pill dsh-fleet-num">{ws.panes.length}</span>
                    </div>
                    {ws.isRemote && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <span className="dsh-fleet-pill dsh-fleet-topology-host-pill" style={{ fontSize: 10.5, padding: '0 6px' }}>
                          <IconServer size={11} />
                          <span>{ws.machine}</span>
                        </span>
                      </div>
                    )}
                    <div
                      className="dsh-fleet-num"
                      style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11, color: 'var(--fleet-text-2)' }}
                    >
                      {ws.working > 0 && <span style={{ color: STATUS_COLORS.working }}>运行 {ws.working}</span>}
                      {ws.blocked > 0 && <span style={{ color: STATUS_COLORS.blocked }}>待审 {ws.blocked}</span>}
                      {ws.done > 0 && <span style={{ color: STATUS_COLORS.done }}>完成 {ws.done}</span>}
                      {ws.stalled > 0 && <span style={{ color: STATUS_COLORS.stalled }}>停滞 {ws.stalled}</span>}
                      {ws.working === 0 && ws.blocked === 0 && ws.done === 0 && ws.stalled === 0 && (
                        <span style={{ color: 'var(--fleet-text-3)' }}>空闲</span>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>

            {/* Tier 2: Coding Agents & Worktrees */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, position: 'relative', zIndex: 1 }}>
              <div style={tierHeaderStyle}>编码 Agent 与任务语义</div>
              {graph.codingAgents.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--fleet-text-3)', padding: '12px 8px' }}>
                  暂无本地或远程编码 Agent
                </div>
              ) : graph.hasRemoteMachines ? (
                graph.codingGroups.map((group) => {
                  const groupDimmed = Boolean(activeMachine && group.key !== activeMachine)
                  return (
                    <div
                      key={group.key}
                      className={`dsh-fleet-topology-host-group${group.isRemote ? ' dsh-fleet-topology-host-group--remote' : ''}`}
                      data-topology-host-group={group.key}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        padding: '9px 10px',
                        borderRadius: 10,
                        border: '0.5px dashed var(--dsw-alias-border-l2, var(--fleet-border-strong))',
                        background: 'color-mix(in srgb, var(--fleet-bg) 55%, transparent)',
                        opacity: groupDimmed ? 0.35 : 1,
                        transition: 'opacity 140ms ease',
                      }}
                    >
                      <div
                        className="dsh-fleet-topology-host-head"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          fontSize: 11,
                          fontWeight: 560,
                          color: 'var(--fleet-text-2)',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <IconServer size={12} />
                          <span>{group.label}</span>
                        </span>
                        <span className="dsh-fleet-num" style={{ color: 'var(--fleet-text-3)' }}>
                          {group.panes.length} 节点
                        </span>
                      </div>
                      {group.panes.map((pane) => (
                        <AgentTopologyCard
                          key={pane.id}
                          refCb={registerNode(`node:${pane.id}`)}
                          pane={pane}
                          now={now}
                          seen={seen}
                          selected={pane.id === selectedId}
                          dimmed={isDimmedByFilter(workspaceIdFor(pane), paneMachineKey(pane))}
                          onSelectPane={onSelectPane}
                          onPinRight={effectivePin}
                          onOpenTerminal={onOpenTerminal}
                        />
                      ))}
                    </div>
                  )
                })
              ) : (
                graph.codingAgents.map((pane) => (
                  <AgentTopologyCard
                    key={pane.id}
                    refCb={registerNode(`node:${pane.id}`)}
                    pane={pane}
                    now={now}
                    seen={seen}
                    selected={pane.id === selectedId}
                    dimmed={isDimmedByFilter(workspaceIdFor(pane), paneMachineKey(pane))}
                    onSelectPane={onSelectPane}
                    onPinRight={effectivePin}
                    onOpenTerminal={onOpenTerminal}
                  />
                ))
              )}
            </div>

            {/* Tier 3: External Bots & Gate Verifiers */}
            {graph.tier3Items.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, position: 'relative', zIndex: 1 }}>
                <div style={tierHeaderStyle}>外部 Bot 与门禁验证</div>
                {graph.tier3Items.map((item) => {
                  if (item.kind === 'bot') {
                    return (
                      <AgentTopologyCard
                        key={item.id}
                        refCb={registerNode(item.id)}
                        pane={item.pane}
                        now={now}
                        seen={seen}
                        selected={item.pane.id === selectedId}
                        dimmed={isDimmedByFilter(workspaceIdFor(item.pane), item.machine)}
                        onSelectPane={onSelectPane}
                        onPinRight={effectivePin}
                        onOpenTerminal={onOpenTerminal}
                      />
                    )
                  }
                  const gateColor = item.gate === 'passed'
                    ? STATUS_COLORS.done
                    : item.gate === 'failed'
                      ? STATUS_COLORS.stalled
                      : item.gate === 'running'
                        ? STATUS_COLORS.working
                        : STATUS_COLORS.blocked
                  const dimmed = isDimmedByFilter(workspaceIdFor(item.pane), item.machine)
                  return (
                    <WithTaskHover
                      key={item.id}
                      pane={item.pane}
                      now={now}
                      onSelect={onSelectPane}
                      onPinRight={effectivePin}
                      onOpenTerminal={onOpenTerminal}
                      placement="left"
                    >
                      <button
                        ref={registerNode(item.id)}
                        type="button"
                        className="dsh-fleet-topology-gate"
                        onClick={() => onSelectPane?.(item.pane.id)}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          width: '100%',
                          padding: '9px 10px',
                          borderRadius: 9,
                          border: `0.5px solid color-mix(in srgb, ${gateColor} 42%, var(--fleet-border))`,
                          background: 'var(--fleet-bg)',
                          color: 'var(--fleet-text)',
                          textAlign: 'left',
                          cursor: 'pointer',
                          opacity: dimmed ? 0.34 : 1,
                          transition: 'opacity 140ms ease',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <span className={`dsh-fleet-pill dsh-fleet-pill--${item.gate}`}>
                            <IconShield size={10} />
                            <span>{GATE_LABELS[item.gate] || item.gate}</span>
                          </span>
                          {item.durationMs != null && (
                            <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
                              {formatElapsed(item.durationMs)}
                            </span>
                          )}
                        </div>
                        <div
                          style={{
                            fontSize: 12,
                            fontWeight: 580,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.title}
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: 'var(--fleet-text-2)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.summary}
                        </div>
                      </button>
                    </WithTaskHover>
                  )
                })}
              </div>
            )}
          </div>
        )
      )}
    </div>
  )
}

function AgentTopologyCard({
  refCb,
  pane,
  now,
  seen,
  selected,
  dimmed,
  onSelectPane,
  onPinRight,
  onOpenTerminal,
}) {
  const status = effectiveStatus(pane, now)
  const borderAccent = STATUS_COLORS[status] || STATUS_COLORS.idle
  const title = paneDisplayTitle(pane)
  const brief = paneWorkBrief(pane)
  const elapsed = formatElapsed(now - (pane.stateSince ?? now))
  const gate = pane.checks?.gate
  const bot = isBotPane(pane)
  const acp = isAcpPane(pane)
  const remote = isRemotePane(pane)
  const machine = paneMachineKey(pane)
  const wt = worktreeLabelFor(pane)
  const branch = typeof pane.branch === 'string' && pane.branch.trim() ? pane.branch.trim() : null
  const dirtyCount = typeof pane.dirtyCount === 'number' && pane.dirtyCount > 0 ? pane.dirtyCount : 0
  const unread = isUnread(pane, seen)
  const readOnly = pane.writable === false

  return (
    <WithTaskHover
      pane={pane}
      now={now}
      onSelect={onSelectPane}
      onPinRight={onPinRight}
      onOpenTerminal={onOpenTerminal}
      placement="right"
    >
      <div
        ref={refCb}
        role="button"
        tabIndex={0}
        className={`dsh-fleet-topology-node${selected ? ' dsh-fleet-topology-node--selected' : ''}${remote ? ' dsh-fleet-topology-node--remote' : ''}`}
        onClick={() => onSelectPane?.(pane.id)}
        onDoubleClick={() => onPinRight?.(pane.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onSelectPane?.(pane.id)
          }
        }}
        data-topology-pane-id={pane.id}
        data-topology-machine={machine}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          padding: '10px 12px',
          borderRadius: 10,
          border: selected
            ? '1px solid var(--fleet-border-selected)'
            : `0.5px solid color-mix(in srgb, ${borderAccent} 34%, var(--dsw-alias-border-l2, var(--fleet-border)))`,
          borderLeft: `3px solid ${borderAccent}`,
          boxShadow: 'none',
          background: selected
            ? 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 7%, var(--fleet-bg))'
            : 'var(--fleet-bg)',
          color: 'var(--fleet-text)',
          cursor: 'pointer',
          opacity: dimmed ? 0.34 : 1,
          transition: 'opacity 140ms ease, border-color 140ms ease',
        }}
      >
        {/* Prominent Session Title Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <AgentGlyph kind={pane.agent?.kind} isBot={bot} isRemote={remote} size={16} />
          <strong
            title={title}
            className="dsh-fleet-topology-node-title"
            style={{
              flex: '1 1 auto',
              minWidth: 0,
              fontSize: 13,
              fontWeight: 620,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {title}
          </strong>
          <span className={dotClassFor(status)} title={status} />
          <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)', flexShrink: 0 }}>
            {elapsed}
          </span>
        </div>

        {/* 2-Line Task Brief */}
        {brief && (
          <div
            title={brief}
            className="dsh-fleet-topology-node-brief"
            style={{
              fontSize: 11.5,
              lineHeight: 1.42,
              color: 'var(--fleet-text-2)',
              overflow: 'hidden',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              wordBreak: 'break-word',
            }}
          >
            {brief}
          </div>
        )}

        {/* Metadata Badges: Runtime / Worktree / Branch / Host / Gate */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          {pane.agent?.kind && (
            <span className={`dsh-fleet-pill${bot ? ' dsh-fleet-pill--bot' : ''}`}>
              {bot ? 'Bot' : acp ? 'ACP' : pane.agent.kind}
            </span>
          )}
          {remote && (
            <span className="dsh-fleet-pill dsh-fleet-topology-host-pill" title={`远程主机：${machine}`}>
              <IconServer size={11} />
              <span>{machine}</span>
            </span>
          )}
          {readOnly && remote && (
            <span className="dsh-fleet-pill" title={pane.writableReason || '只读保护'}>
              <IconLock size={10} />
              <span>只读</span>
            </span>
          )}
          {(wt || branch) && (
            <span className="dsh-fleet-pill" style={{ fontFamily: 'var(--fleet-mono)' }}>
              {wt ? <IconWorktree size={11} /> : <IconGitBranch size={11} />}
              <span>{wt || branch}</span>
            </span>
          )}
          {dirtyCount > 0 && (
            <span className="dsh-fleet-pill dsh-fleet-pill--stale dsh-fleet-num">
              +{dirtyCount}
            </span>
          )}
          {gate && gate !== 'none' && (
            <span className={`dsh-fleet-pill dsh-fleet-pill--${gate}`}>
              <IconShield size={10} />
              <span>{GATE_LABELS[gate] || gate}</span>
            </span>
          )}
          {unread && (
            <span className="dsh-fleet-pill dsh-fleet-pill--passed">未读</span>
          )}
          {onPinRight && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              style={{ marginLeft: 'auto' }}
              onClick={(e) => {
                e.stopPropagation()
                onPinRight(pane.id)
              }}
              title="固定到右侧分栏"
            >
              钉右栏
            </button>
          )}
        </div>
      </div>
    </WithTaskHover>
  )
}

const tierHeaderStyle = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--fleet-text-3)',
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
  paddingLeft: 2,
}
