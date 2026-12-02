/**
 * Interactive Multi-Dimensional Structure & Semantic Topology Center (V19).
 *
 * 4-lens segmented switcher persisted to `localStorage['dsh-fleet:structure-lens']`:
 *   1. 'canvas'    : 2D 语义画布 — Infinite Pan & Zoom dot-grid canvas with crisp opaque cards,
 *                    Team enclosure frames, 3 semantic edge types (solid delegation arrow,
 *                    flowing dashed cyan handoff, dashed crimson write-conflict), and chain highlighting.
 *   2. 'teams'     : 编队委派树 — `TeamDelegationTreeView` (Lead -> Subagents -> writeScopes).
 *   3. 'worktrees' : Worktree 树 — `WorktreeTreeView` (cross-engine isolated worktrees + dirty counts).
 *   4. 'hosts'     : 主机层级树 — `HostHierarchyTree` (local + remote hosts + SSH Mux pool status).
 *
 * UNIFIED TWO-STAGE INTERACTION ACROSS ALL 4 LENSES:
 *   - 1st click on ANY node opens/switches `<NodeDetailSheet />` in-place.
 *   - Double-click on a node OR clicking `打开原生对话` inside `NodeDetailSheet`
 *     calls `openNativeChat(pane)` to jump directly to DSH native chat.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  formatElapsed,
  isUnread,
  sortByAttention,
} from '../../shared/fleet/attention.js'
import {
  WithTaskHover,
  extractRuntimeBadge,
  extractSwarmSummary,
  paneDisplayTitle,
  paneMachineKey,
  paneWorkBrief,
} from './hover-card.jsx'
import {
  AgentGlyph,
  IconActivity,
  IconBot,
  IconCompass,
  IconFit,
  IconFolderOpen,
  IconGitBranch,
  IconListTree,
  IconLock,
  IconNetwork,
  IconPanelRight,
  IconSearch,
  IconServer,
  IconTile,
  IconWorkflow,
  IconWorktree,
  IconZoomIn,
  IconZoomOut,
} from './icons.jsx'
import { NodeDetailSheet } from './node-detail-sheet.jsx'
import { engineMetaFor, isAcpPane, isBotPane, isHerdrPane, isRemotePane } from './pane-helpers.js'
import {
  HostHierarchyTree,
  TeamDelegationTreeView,
  WorktreeTreeView,
} from './structure-views.jsx'
import { FlyPalette } from '../features/topology/flyto/fly-palette.jsx'
import { buildFlyIndex } from '../features/topology/flyto/fly-index.js'
import {
  LENS_STORAGE_KEY,
  TOPOLOGY_LENSES,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP,
  classifyNodeTone,
  computeRelatedNodeIds,
  computeTopologySemanticEdges,
  createCanvasTransform,
  createInspectState,
  detectWriteScopeOverlap,
  fitCanvasTransform,
  normalizeTopologyLens,
  panTransform,
  reduceInspectState,
  zoomAroundPoint,
} from './topology-helpers.js'

const VALID_LENSES = new Set(TOPOLOGY_LENSES)
export const TOPOLOGY_CULL_THRESHOLD = 30

/**
 * Check whether a stage-local node rectangle intersects the transformed viewport
 * expanded by `margin` pixels. Unmeasured rects/viewports default to visible.
 */
export function isRectInViewport(rect, viewport, transform, margin = 160) {
  if (!rect || !viewport || !(viewport.width > 0) || !(viewport.height > 0)) return true
  const scale = Math.max(0.05, Number(transform?.scale) || 1)
  const tx = Number(transform?.x) || 0
  const ty = Number(transform?.y) || 0
  const left = (-tx - margin) / scale
  const top = (-ty - margin) / scale
  const right = (viewport.width - tx + margin) / scale
  const bottom = (viewport.height - ty + margin) / scale
  return (
    rect.x + rect.width >= left
    && rect.x <= right
    && rect.y + rect.height >= top
    && rect.y <= bottom
  )
}

/**
 * Compute off-viewport node IDs to cull on large graphs (> 30 nodes) during pan/zoom.
 * Never culls when total node count <= threshold or for pinned (selected/inspected/hovered) nodes.
 */
export function computeViewportCulledNodes(
  nodeRects,
  viewport,
  transform,
  { threshold = TOPOLOGY_CULL_THRESHOLD, margin = 160, pinnedIds = null } = {},
) {
  const culled = new Set()
  if (!nodeRects || !viewport || !(viewport.width > 0) || !(viewport.height > 0)) return culled
  const entries = nodeRects instanceof Map ? [...nodeRects.entries()] : Object.entries(nodeRects)
  if (entries.length <= threshold) return culled
  const pinned = pinnedIds instanceof Set ? pinnedIds : new Set(Array.isArray(pinnedIds) ? pinnedIds : [])
  for (const [id, rect] of entries) {
    if (pinned.has(id)) continue
    if (!isRectInViewport(rect, viewport, transform, margin)) {
      culled.add(id)
    }
  }
  return culled
}

const LENS_TABS = [
  { key: 'canvas', label: '2D 语义画布', icon: 'canvas' },
  { key: 'teams', label: '编队委派树', icon: 'teams' },
  { key: 'worktrees', label: 'Worktree 树', icon: 'worktrees' },
  { key: 'hosts', label: '主机层级树', icon: 'hosts' },
]

const STATUS_COLORS = {
  working: 'var(--fl-tone-working, var(--fleet-c-working, #0A84FF))',
  blocked: 'var(--fl-tone-blocked, var(--fleet-c-blocked, #FF9F0A))',
  done: 'var(--fl-tone-done, var(--fleet-c-success, #30D158))',
  stalled: 'var(--fl-tone-stalled, var(--fleet-c-error, #FF453A))',
  idle: 'var(--fleet-c-idle, #8e8e93)',
  shell: 'var(--fleet-c-idle, #8e8e93)',
  offline: 'var(--fleet-c-idle, #8e8e93)',
}

const SWARM_STATE_LABELS = {
  working: '运行中',
  running: '运行中',
  waiting: '等待中',
  done: '已完成',
  killed: '已结束',
  stopped: '已暂停',
  idle: '空闲',
}

function loadStoredLens(fallback = 'canvas') {
  try {
    const raw = globalThis.localStorage?.getItem(LENS_STORAGE_KEY)
    if (raw) return normalizeTopologyLens(raw, fallback)
  } catch { /* ignore */ }
  return normalizeTopologyLens(fallback, 'canvas')
}

function saveStoredLens(lens) {
  try {
    globalThis.localStorage?.setItem(LENS_STORAGE_KEY, lens)
  } catch { /* ignore */ }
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
    const m = pane.cwd.match(/\.?worktrees\/([^/]+)/)
    if (m?.[1]) return `wt:${m[1]}`
  }
  return null
}

function edgeStroke(status, highlighted, edgeKind = 'workspace') {
  if (edgeKind === 'conflict') return 'var(--fl-tone-conflict, #ff3b30)'
  if (edgeKind === 'handoff') return 'var(--fl-tone-handoff, #0891b2)'
  if (edgeKind === 'delegation') return highlighted ? 'var(--fl-accent, #007aff)' : 'var(--fl-tone-working, #007aff)'
  if (highlighted) return 'var(--fl-accent, var(--fleet-accent, #007AFF))'
  if (status === 'blocked') return STATUS_COLORS.blocked
  if (status === 'stalled') return STATUS_COLORS.stalled
  if (status === 'working') return STATUS_COLORS.working
  return 'var(--fl-edge-strong, var(--fleet-border-strong, rgba(128, 128, 128, 0.24)))'
}

function bezierPath(x1, y1, x2, y2, sameColumn = false) {
  if (sameColumn) {
    const arc = Math.max(28, Math.min(68, Math.abs(y2 - y1) * 0.35 + 24))
    return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + arc).toFixed(1)} ${y1.toFixed(1)}, ${(x2 + arc).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
  }
  const dx = Math.max(32, Math.abs(x2 - x1) * 0.46)
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
}

function LensIcon({ kind }) {
  if (kind === 'teams') return <IconWorkflow size={13} />
  if (kind === 'worktrees') return <IconWorktree size={13} />
  if (kind === 'hosts') return <IconListTree size={13} />
  return <IconNetwork size={13} />
}

export function TopologyView({
  state,
  telemetry = null,
  conflicts = null,
  diagnostics = null,
  transport = null,
  baseUrl = '',
  seen = {},
  now = Date.now(),
  selectedId = null,
  onSelectPane,
  onOpenNativeChat = null,
  onAct = null,
  onRespondAcpPermission = null,
  onPinPane,
  onPinRight,
  onOpenTerminal,
  onOpenDiff,
  onOpenFile = null,
  onSpawnInWorktree,
  onZoomPane,
  onRenamePane = null,
  worktrees = null,
  machines = null,
  initialLens = null,
}) {
  const viewportRef = useRef(null)
  const stageRef = useRef(null)
  const canvasLayerRef = useRef(null)
  const nodeRefs = useRef(new Map())
  const nodeRefCallbacks = useRef(new Map())
  const panStateRef = useRef({ active: false, pointerId: null, startX: 0, startY: 0, origX: 0, origY: 0, moved: false })
  const transformRef = useRef(createCanvasTransform({ x: 0, y: 0, scale: 1 }))
  const transformFrameRef = useRef(0)
  const transformSyncTimerRef = useRef(0)
  const transitionTimerRef = useRef(0)
  const measureFrameRef = useRef(0)
  const lastMeasureSizeRef = useRef({ width: 0, height: 0 })
  const zoomReadoutRef = useRef(null)
  const graphNowRef = useRef(now)
  graphNowRef.current = now

  const [lens, setLens] = useState(() => (
    initialLens ? normalizeTopologyLens(initialLens, 'canvas') : loadStoredLens('canvas')
  ))
  const [activeWorkspace, setActiveWorkspace] = useState(null)
  const [activeMachine, setActiveMachine] = useState(null)
  const [hoveredNodeId, setHoveredNodeId] = useState(null)
  const [flyOpen, setFlyOpen] = useState(false)
  const [isPanning, setIsPanning] = useState(false)
  const [transform, setTransform] = useState(() => createCanvasTransform({ x: 0, y: 0, scale: 1 }))
  const [focusActiveOverride, setFocusActiveOverride] = useState(null)
  const [measured, setMeasured] = useState({ width: 0, height: 0, edges: [], rects: new Map(), viewport: { width: 0, height: 0 } })

  // Unified two-stage click state machine across ALL 5 lenses
  const [inspectState, dispatchInspect] = useReducer(
    reduceInspectState,
    null,
    () => createInspectState(null),
  )

  const effectivePin = onPinRight || onPinPane

  const switchLens = (nextLens) => {
    const resolved = normalizeTopologyLens(nextLens, 'canvas')
    if (!VALID_LENSES.has(resolved)) return
    setLens(resolved)
    saveStoredLens(resolved)
  }

  const allPanes = useMemo(
    () => (Array.isArray(state?.panes) ? state.panes.filter(Boolean) : []),
    [state],
  )

  const paneById = useMemo(
    () => new Map(allPanes.map((p) => [p.id, p])),
    [allPanes],
  )

  const agentPaneCount = allPanes.filter((pane) => pane && pane.agent !== null).length
  const focusActive = focusActiveOverride ?? agentPaneCount > 24

  const inspectedPaneId = inspectState.inspectedPaneId
  const inspectedPane = inspectedPaneId ? (paneById.get(inspectedPaneId) || null) : null

  // Close sheet automatically if the inspected pane disappears from live state
  useEffect(() => {
    if (!inspectedPaneId) return
    dispatchInspect({ type: 'SYNC_PANES', paneIds: allPanes.map((p) => p.id) })
  }, [allPanes, inspectedPaneId])

  // Stage 1: Inspect in-place (opens/switches NodeDetailSheet, NEVER navigates away)
  const openDetail = useCallback((paneOrId, { toggleSame = true } = {}) => {
    const id = typeof paneOrId === 'string' ? paneOrId : paneOrId?.id
    if (!id) return
    dispatchInspect({ type: 'INSPECT', paneId: id, toggleSame })
  }, [])

  // Stage 2: Open DSH Native Chat (double-click or `打开原生对话`)
  const openNativeChat = useCallback((paneOrId) => {
    const target = typeof paneOrId === 'string' ? (paneById.get(paneOrId) || paneOrId) : paneOrId
    const id = typeof target === 'string' ? target : target?.id
    if (!id) return
    dispatchInspect({ type: 'ENTER', paneId: id })
    if (typeof onOpenNativeChat === 'function') onOpenNativeChat(target)
    else onSelectPane?.(id)
  }, [paneById, onOpenNativeChat, onSelectPane])

  const closeDetail = useCallback(() => {
    dispatchInspect({ type: 'CLOSE' })
  }, [])

  const graph = useMemo(() => {
    const allAgentPanes = sortByAttention(
      allPanes.filter((p) => p && p.agent !== null),
      { now: graphNowRef.current, seen },
    )
    const focusCutoff = graphNowRef.current - 30 * 60 * 1000
    const agentPanes = focusActive
      ? allAgentPanes.filter((pane) => {
        const status = classifyNodeTone(pane, graphNowRef.current).status
        const recent = [pane.outputAt, pane.stateSince].some((value) => typeof value === 'number' && value >= focusCutoff)
        return status === 'working' || status === 'blocked' || isUnread(pane, seen) || recent || pane.id === selectedId || pane.id === inspectedPaneId
      })
      : allAgentPanes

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
      const st = classifyNodeTone(pane, graphNowRef.current).status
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

    const swarmNodes = []
    for (const p of codingAgents) {
      const swarm = extractSwarmSummary(p)
      if (!swarm) continue
      if (swarm.workers.length > 0) {
        for (let idx = 0; idx < swarm.workers.length; idx += 1) {
          const w = swarm.workers[idx]
          const wName = String(w.name || w.id || `worker-${idx + 1}`)
          const rawState = String(w.state || w.status || swarm.state || 'idle').toLowerCase()
          const mappedStatus = rawState === 'working' || rawState === 'running'
            ? 'working'
            : rawState === 'done' || rawState === 'killed'
              ? 'done'
              : rawState === 'blocked'
                ? 'blocked'
                : 'idle'
          swarmNodes.push({
            id: `swarm:${p.id}:${wName}`,
            kind: 'swarm-worker',
            pane: p,
            machine: paneMachineKey(p),
            workerName: wName,
            swarmTitle: swarm.title,
            state: rawState,
            mappedStatus,
            model: w.model || null,
            summary: w.summary || w.role || w.brief || `隶属 ${paneDisplayTitle(p)}`,
            posts: typeof w.posts === 'number' ? w.posts : null,
          })
        }
      } else {
        const rawState = String(swarm.state || 'running').toLowerCase()
        swarmNodes.push({
          id: `swarm:${p.id}:mission`,
          kind: 'swarm-worker',
          pane: p,
          machine: paneMachineKey(p),
          workerName: swarm.title,
          swarmTitle: paneDisplayTitle(p),
          state: rawState,
          mappedStatus: rawState === 'done' ? 'done' : 'working',
          model: null,
          summary: swarm.posts !== null ? `Swarm Board · ${swarm.posts} 帖` : 'Swarm 多代理协同中',
          posts: swarm.posts,
        })
      }
    }

    const tier3Items = [
      ...botAgents.map((p) => ({ id: `node:${p.id}`, kind: 'bot', machine: paneMachineKey(p), pane: p })),
      ...swarmNodes,
    ]

    const edges = []
    for (const ws of workspaces) {
      for (const pane of ws.panes) {
        const st = classifyNodeTone(pane, graphNowRef.current).status
        const targetId = `node:${pane.id}`
        edges.push({
          id: `${ws.id}->${targetId}`,
          edgeKind: 'workspace',
          from: ws.id,
          to: targetId,
          paneId: pane.id,
          wsId: ws.id,
          machine: ws.machine,
          status: st,
          active: st === 'working' || st === 'blocked' || pane.id === inspectedPaneId || pane.id === selectedId,
        })
      }
    }
    for (const sw of swarmNodes) {
      edges.push({
        id: `node:${sw.pane.id}->${sw.id}`,
        edgeKind: 'delegation',
        from: `node:${sw.pane.id}`,
        to: sw.id,
        paneId: sw.pane.id,
        wsId: workspaceIdFor(sw.pane),
        machine: sw.machine,
        status: sw.mappedStatus,
        active: sw.mappedStatus === 'working' || sw.pane.id === inspectedPaneId || sw.pane.id === selectedId,
      })
    }

    const semanticEdges = computeTopologySemanticEdges(agentPanes, conflicts, graphNowRef.current)
    for (const se of semanticEdges) {
      const targetPane = paneById.get(se.paneId)
      edges.push({
        ...se,
        wsId: targetPane ? workspaceIdFor(targetPane) : null,
        machine: targetPane ? paneMachineKey(targetPane) : 'local',
      })
    }

    // Group coding agents by teamId for subtle dashed Team enclosure frames
    const teamGroupMap = new Map()
    const ungroupedCodingAgents = []
    for (const pane of codingAgents) {
      if (pane.teamId) {
        const tKey = String(pane.teamId)
        if (!teamGroupMap.has(tKey)) {
          teamGroupMap.set(tKey, { id: tKey, label: pane.teamName || tKey, panes: [] })
        }
        teamGroupMap.get(tKey).panes.push(pane)
      } else {
        ungroupedCodingAgents.push(pane)
      }
    }
    const teamGroups = Array.from(teamGroupMap.values())

    // Compute per-pane overlapping writeScope warnings
    const writeScopeWarningsByPane = new Map()
    for (let i = 0; i < agentPanes.length; i += 1) {
      const a = agentPanes[i]
      if (!Array.isArray(a.writeScopes) || a.writeScopes.length === 0) continue
      for (let j = i + 1; j < agentPanes.length; j += 1) {
        const b = agentPanes[j]
        if (!Array.isArray(b.writeScopes) || b.writeScopes.length === 0) continue
        const hits = detectWriteScopeOverlap(a.writeScopes, b.writeScopes)
        if (hits.length === 0) continue
        for (const pId of [a.id, b.id]) {
          if (!writeScopeWarningsByPane.has(pId)) writeScopeWarningsByPane.set(pId, new Set())
          for (const h of hits) writeScopeWarningsByPane.get(pId).add(h)
        }
      }
    }

    return {
      agentPanes,
      totalAgentPanes: allAgentPanes.length,
      machines: machineList,
      hasRemoteMachines,
      workspaces,
      codingAgents,
      codingGroups,
      teamGroups,
      ungroupedCodingAgents,
      tier3Items,
      edges,
      writeScopeWarningsByPane,
    }
  }, [allPanes, paneById, state?.machine?.label, seen, selectedId, inspectedPaneId, focusActive, conflicts])

  const focusChainNodeId = hoveredNodeId || (inspectedPaneId ? `node:${inspectedPaneId}` : null)
  const relatedChain = useMemo(
    () => computeRelatedNodeIds(graph.edges, focusChainNodeId),
    [graph.edges, focusChainNodeId],
  )
  const hasChainFocus = Boolean(focusChainNodeId && relatedChain.nodeIds.size > 0)
  const topologyKey = useMemo(
    () => `${lens}|${activeWorkspace || ''}|${activeMachine || ''}|${graph.edges.map((edge) => edge.id).join(',')}`,
    [lens, activeWorkspace, activeMachine, graph.edges],
  )

  const registerNode = useCallback((id) => {
    let cb = nodeRefCallbacks.current.get(id)
    if (!cb) {
      cb = (el) => {
        if (el) nodeRefs.current.set(id, el)
        else nodeRefs.current.delete(id)
      }
      nodeRefCallbacks.current.set(id, cb)
    }
    return cb
  }, [])

  const handleToggleWorkspace = useCallback((wsId) => {
    setActiveWorkspace((cur) => (cur === wsId ? null : wsId))
  }, [])

  const handleHoverStart = useCallback((id) => {
    setHoveredNodeId(id)
  }, [])

  const handleHoverEnd = useCallback((id) => {
    setHoveredNodeId((cur) => (cur === id ? null : cur))
  }, [])

  const measureEdgesNow = useCallback(() => {
    const stage = stageRef.current
    if (!stage) return
    const stageRect = stage.getBoundingClientRect()
    if (!stageRect || stageRect.width <= 0 || stageRect.height <= 0) return

    // Compute unscaled local stage coordinates so SVG scales/pans cleanly with the DOM layer
    const naturalW = stage.offsetWidth || stageRect.width
    const naturalH = stage.offsetHeight || stageRect.height
    const scaleX = naturalW > 0 ? stageRect.width / naturalW : 1
    const scaleY = naturalH > 0 ? stageRect.height / naturalH : 1
    const sx = scaleX > 0.01 ? scaleX : 1
    const sy = scaleY > 0.01 ? scaleY : 1

    const nextRects = new Map()
    for (const [id, el] of nodeRefs.current.entries()) {
      if (!el) continue
      const r = el.getBoundingClientRect()
      nextRects.set(id, {
        x: (r.left - stageRect.left) / sx,
        y: (r.top - stageRect.top) / sy,
        width: r.width / sx,
        height: r.height / sy,
      })
    }

    const nextEdges = []
    for (const edge of graph.edges) {
      const fr = nextRects.get(edge.from)
      const tr = nextRects.get(edge.to)
      if (!fr || !tr) continue
      const sameColumn = Math.abs(fr.x - tr.x) < 48
      const x1 = fr.x + fr.width
      const y1 = fr.y + fr.height / 2
      const x2 = sameColumn ? (tr.x + tr.width) : tr.x
      const y2 = tr.y + tr.height / 2
      nextEdges.push({ ...edge, x1, y1, x2, y2, sameColumn })
    }
    const vp = viewportRef.current
    setMeasured({
      width: naturalW,
      height: naturalH,
      edges: nextEdges,
      rects: nextRects,
      viewport: {
        width: vp?.clientWidth || 0,
        height: vp?.clientHeight || 0,
      },
    })
  }, [graph.edges])

  const measureEdges = useCallback(() => {
    if (measureFrameRef.current) return
    measureFrameRef.current = requestAnimationFrame(() => {
      measureFrameRef.current = 0
      measureEdgesNow()
    })
  }, [measureEdgesNow])

  useLayoutEffect(() => {
    if (lens !== 'canvas') return
    measureEdges()
    return () => {
      if (measureFrameRef.current) cancelAnimationFrame(measureFrameRef.current)
      measureFrameRef.current = 0
    }
  }, [lens, topologyKey, measureEdges])

  useEffect(() => {
    if (lens !== 'canvas') return undefined
    const stage = stageRef.current
    if (!stage || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(() => {
      const width = stage.offsetWidth
      const height = stage.offsetHeight
      const previous = lastMeasureSizeRef.current
      if (width === previous.width && height === previous.height) return
      lastMeasureSizeRef.current = { width, height }
      measureEdges()
    })
    ro.observe(stage)
    if (viewportRef.current) ro.observe(viewportRef.current)
    return () => ro.disconnect()
  }, [lens, measureEdges])

  // Infinite 2D Canvas pan & zoom controls
  const applyTransformDirect = useCallback((next) => {
    transformRef.current = next
    if (transformFrameRef.current) return
    transformFrameRef.current = requestAnimationFrame(() => {
      transformFrameRef.current = 0
      const layer = canvasLayerRef.current
      if (layer) layer.style.transform = `translate3d(${transformRef.current.x}px, ${transformRef.current.y}px, 0) scale(${transformRef.current.scale})`
      if (zoomReadoutRef.current) zoomReadoutRef.current.textContent = `${Math.round(transformRef.current.scale * 100)}%`
    })
  }, [])

  const syncTransformState = useCallback((next, delay = 0) => {
    applyTransformDirect(next)
    if (transformSyncTimerRef.current) clearTimeout(transformSyncTimerRef.current)
    transformSyncTimerRef.current = setTimeout(() => {
      transformSyncTimerRef.current = 0
      setTransform(transformRef.current)
    }, delay)
  }, [applyTransformDirect])

  useEffect(() => () => {
    if (transformFrameRef.current) cancelAnimationFrame(transformFrameRef.current)
    if (transformSyncTimerRef.current) clearTimeout(transformSyncTimerRef.current)
    if (measureFrameRef.current) cancelAnimationFrame(measureFrameRef.current)
    if (transitionTimerRef.current) clearTimeout(transitionTimerRef.current)
  }, [])

  const zoomAtCenter = useCallback((nextScale) => {
    const vp = viewportRef.current
    const cx = vp ? vp.clientWidth / 2 : 420
    const cy = vp ? vp.clientHeight / 2 : 260
    syncTransformState(zoomAroundPoint(transformRef.current, nextScale, cx, cy))
  }, [syncTransformState])

  const handleZoomIn = useCallback(() => {
    const vp = viewportRef.current
    const cx = vp ? vp.clientWidth / 2 : 420
    const cy = vp ? vp.clientHeight / 2 : 260
    syncTransformState(zoomAroundPoint(transformRef.current, transformRef.current.scale + ZOOM_STEP, cx, cy))
  }, [syncTransformState])

  const handleZoomOut = useCallback(() => {
    const vp = viewportRef.current
    const cx = vp ? vp.clientWidth / 2 : 420
    const cy = vp ? vp.clientHeight / 2 : 260
    syncTransformState(zoomAroundPoint(transformRef.current, transformRef.current.scale - ZOOM_STEP, cx, cy))
  }, [syncTransformState])

  const handleResetView = useCallback(() => {
    syncTransformState(createCanvasTransform({ x: 0, y: 0, scale: 1 }))
  }, [syncTransformState])

  const handleFitCanvas = useCallback(() => {
    const vp = viewportRef.current
    const st = stageRef.current
    if (!vp || !st) {
      handleResetView()
      return
    }
    const fitted = fitCanvasTransform(
      { width: st.offsetWidth, height: st.offsetHeight },
      { width: vp.clientWidth, height: vp.clientHeight },
      22,
    )
    const layer = canvasLayerRef.current
    if (layer) {
      layer.style.transition = 'transform 220ms cubic-bezier(0.22, 0.61, 0.36, 1)'
      if (transitionTimerRef.current) clearTimeout(transitionTimerRef.current)
      transitionTimerRef.current = setTimeout(() => {
        transitionTimerRef.current = 0
        if (canvasLayerRef.current) canvasLayerRef.current.style.transition = ''
      }, 240)
    }
    syncTransformState(fitted)
  }, [handleResetView, syncTransformState])

  const handleViewportPointerDown = useCallback((e) => {
    if (e.button !== 0) return
    if (e.target?.closest?.('[data-topology-interactive="true"], button, input, aside')) return
    panStateRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: transformRef.current.x,
      origY: transformRef.current.y,
      moved: false,
    }
    setIsPanning(true)
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
  }, [])

  const handleViewportPointerMove = useCallback((e) => {
    const ps = panStateRef.current
    if (!ps.active) return
    const dx = e.clientX - ps.startX
    const dy = e.clientY - ps.startY
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) ps.moved = true
    applyTransformDirect(createCanvasTransform({
      x: ps.origX + dx,
      y: ps.origY + dy,
      scale: transformRef.current.scale,
    }))
  }, [applyTransformDirect])

  const handleViewportPointerUp = useCallback((e) => {
    const ps = panStateRef.current
    if (!ps.active) return
    const didMove = ps.moved
    panStateRef.current.active = false
    setIsPanning(false)
    syncTransformState(transformRef.current, 0)
    try { e.currentTarget.releasePointerCapture?.(e.pointerId) } catch { /* ignore */ }
    if (!didMove && inspectedPaneId) closeDetail()
  }, [closeDetail, inspectedPaneId, syncTransformState])

  const handleViewportDoubleClick = useCallback((e) => {
    if (e.target?.closest?.('[data-topology-interactive="true"], button, input, aside')) return
    handleFitCanvas()
  }, [handleFitCanvas])

  const handleViewportWheel = useCallback((e) => {
    const vp = viewportRef.current
    if (!vp) return
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) {
      const rect = vp.getBoundingClientRect()
      const cx = e.clientX - rect.left
      const cy = e.clientY - rect.top
      const factor = Math.exp(-e.deltaY * 0.006)
      applyTransformDirect(zoomAroundPoint(transformRef.current, transformRef.current.scale * factor, cx, cy))
      return
    }
    applyTransformDirect(panTransform(transformRef.current, -e.deltaX, -e.deltaY))
    if (transformSyncTimerRef.current) clearTimeout(transformSyncTimerRef.current)
    transformSyncTimerRef.current = setTimeout(() => {
      transformSyncTimerRef.current = 0
      setTransform(transformRef.current)
    }, 120)
  }, [applyTransformDirect])

  useEffect(() => {
    if (lens !== 'canvas') return undefined
    const vp = viewportRef.current
    if (!vp) return undefined
    vp.addEventListener('wheel', handleViewportWheel, { passive: false })
    return () => vp.removeEventListener('wheel', handleViewportWheel)
  }, [lens, handleViewportWheel])

  const fallbackSvg = useMemo(() => {
    const width = 940
    const rowH = 110
    const maxRows = Math.max(
      1,
      graph.workspaces.length,
      graph.codingAgents.length,
      graph.tier3Items.length,
    )
    const height = Math.max(280, maxRows * rowH)

    const wsIdx = new Map(graph.workspaces.map((w, i) => [w.id, i]))
    const agentIdx = new Map(graph.codingAgents.map((p, i) => [`node:${p.id}`, i]))
    const t3Idx = new Map(graph.tier3Items.map((item, i) => [item.id, i]))

    const edges = graph.edges.map((edge) => {
      let x1 = 235
      let y1 = 56
      let x2 = 345
      let y2 = 56
      const sameColumn = agentIdx.has(edge.from) && agentIdx.has(edge.to)
      if (wsIdx.has(edge.from)) {
        x1 = 235
        y1 = wsIdx.get(edge.from) * rowH + 56
      } else if (agentIdx.has(edge.from)) {
        x1 = 610
        y1 = agentIdx.get(edge.from) * rowH + 56
      }
      if (agentIdx.has(edge.to)) {
        x2 = sameColumn ? 610 : 335
        y2 = agentIdx.get(edge.to) * rowH + 56
      } else if (t3Idx.has(edge.to)) {
        x2 = 695
        y2 = t3Idx.get(edge.to) * rowH + 56
      }
      return { ...edge, x1, y1, x2, y2, sameColumn }
    })

    return { width, height, edges }
  }, [graph])

  const svgModel = measured.width > 0 && measured.edges.length > 0 ? measured : fallbackSvg

  const totalCanvasNodes = graph.workspaces.length + graph.codingAgents.length + graph.tier3Items.length
  const culledNodeIds = useMemo(() => {
    if (totalCanvasNodes <= TOPOLOGY_CULL_THRESHOLD) return new Set()
    const pinned = new Set()
    if (selectedId) pinned.add(`node:${selectedId}`)
    if (inspectedPaneId) pinned.add(`node:${inspectedPaneId}`)
    if (activeWorkspace) pinned.add(activeWorkspace)
    if (hoveredNodeId) pinned.add(hoveredNodeId)
    return computeViewportCulledNodes(measured.rects, measured.viewport, transform, {
      threshold: TOPOLOGY_CULL_THRESHOLD,
      margin: 160,
      pinnedIds: pinned,
    })
  }, [totalCanvasNodes, measured.rects, measured.viewport, transform, selectedId, inspectedPaneId, activeWorkspace, hoveredNodeId])

  const isDimmedByFilter = (wsId, machine, nodeId = null) => {
    if (activeWorkspace && wsId !== activeWorkspace) return true
    if (activeMachine && machine !== activeMachine) return true
    if (hasChainFocus && nodeId && !relatedChain.nodeIds.has(nodeId)) return true
    return false
  }

  const flyIndex = useMemo(
    () => buildFlyIndex({ projects: state?.projects || [], panes: allPanes, hosts: state?.hosts || [] }),
    [state?.projects, state?.hosts, allPanes],
  )

  useEffect(() => {
    const onKey = (event) => {
      const target = event.target
      const inInput = target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f' && !inInput) {
        event.preventDefault()
        setFlyOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const showHostFilters = lens === 'canvas' && graph.hasRemoteMachines
  const zoomPercent = Math.round(transform.scale * 100)

  return (
    <div
      className="dsh-fleet-stage-scroll dsh-fleet-topology"
      data-fleet-view="topology"
      data-structure-lens={lens}
      style={{ gap: 12, padding: '14px 16px 22px' }}
    >
      {/* Top Bar: Title + macOS 5-Lens Segmented Switcher + Host Filters */}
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
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <IconTile tone="blue" size={26}>
              <IconNetwork size={14} />
            </IconTile>
            <strong style={{ fontSize: 14.5, fontWeight: 630, letterSpacing: '-0.01em' }}>
              结构与语义拓扑
            </strong>
          </div>

          <div
            className="dsh-fleet-segmented dsh-fleet-lens-switcher"
            role="tablist"
            aria-label="多维结构视角切换"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              padding: 3,
              borderRadius: 'var(--fl-r-md, 8px)',
              border: '1px solid var(--fl-edge, var(--fleet-border))',
              background: 'var(--fl-bg-panel-solid, var(--fleet-bg-elev))',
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
                    padding: '4.5px 10.5px',
                    borderRadius: 'var(--fl-r-sm, 6px)',
                    border: active ? '1px solid var(--fl-edge, var(--fleet-border))' : '1px solid transparent',
                    background: active ? 'var(--fleet-bg)' : 'transparent',
                    color: active ? 'var(--fleet-text)' : 'var(--fleet-text-2)',
                    fontSize: 12,
                    fontWeight: active ? 600 : 480,
                    boxShadow: active ? '0 1px 3px rgba(0, 0, 0, 0.08)' : 'none',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    transition: 'background 140ms ease, color 140ms ease, box-shadow 140ms ease',
                  }}
                >
                  <LensIcon kind={tab.icon} />
                  <span>{tab.label}</span>
                </button>
              )
            })}
          </div>

          <span className="dsh-fleet-pill dsh-fleet-num" style={{ fontSize: 11 }}>
            {graph.machines.length || 1} 主机 · {graph.workspaces.length} 工作区 · {allPanes.length} 面板
          </span>
          {agentPaneCount > 24 && (
            <button
              type="button"
              className={"dsh-fleet-source-pill" + (focusActive ? " dsh-fleet-source-pill--active" : "")}
              onClick={() => setFocusActiveOverride((current) => !(current ?? focusActive))}
              aria-pressed={focusActive}
              title={focusActive ? "显示全部拓扑节点" : "只显示活跃拓扑节点"}
            >
              <IconActivity size={11} />
              <span>{focusActive ? "聚焦活跃 (" + graph.agentPanes.length + ")" : "全部节点 (" + graph.totalAgentPanes + ")"}</span>
            </button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--fleet-text-3)' }}>
          {showHostFilters && (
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

          {(activeWorkspace || activeMachine) && lens === 'canvas' && (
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

          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            onClick={() => setFlyOpen(true)}
            title="快速搜索并定位任意 Agent 或项目 (⌘F)"
          >
            <IconSearch size={12} />
            <span>快速定位 ⌘F</span>
          </button>
        </div>
      </div>

      {/* Shared Body Stage hosting active lens + frosted glass NodeDetailSheet overlay */}
      <div
        className="dsh-fleet-topology-body"
        style={{
          position: 'relative',
          minHeight: 540,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <FlyPalette
          open={flyOpen}
          index={flyIndex}
          onClose={() => setFlyOpen(false)}
          onChoose={(item) => {
            setFlyOpen(false)
            if (item?.id) openDetail(item.id, { toggleSame: false })
          }}
        />

        {/* Lens 2: 编队委派树 (Team Delegation Tree) */}
        {lens === 'teams' && (
          <TeamDelegationTreeView
            panes={allPanes}
            now={now}
            selectedId={selectedId}
            inspectedId={inspectedPaneId}
            onInspectPane={(pane) => openDetail(pane)}
            onEnterPane={openNativeChat}
            onSelectPane={openNativeChat}
          />
        )}

        {/* Lens 3: Worktree 树 */}
        {lens === 'worktrees' && (
          <WorktreeTreeView
            panes={allPanes}
            worktrees={worktrees || state?.worktrees || []}
            now={now}
            selectedId={selectedId}
            inspectedId={inspectedPaneId}
            onInspectPane={(pane) => openDetail(pane)}
            onEnterPane={openNativeChat}
            onSelectPane={openNativeChat}
            onOpenDiff={onOpenDiff}
            onOpenFile={onOpenFile}
            onSpawnInWorktree={onSpawnInWorktree}
            onPinRight={effectivePin}
            onOpenTerminal={onOpenTerminal}
            onRenamePane={onRenamePane}
          />
        )}

        {/* Lens 4: 主机层级树 */}
        {lens === 'hosts' && (
          <HostHierarchyTree
            panes={allPanes}
            machines={machines || state?.machines || []}
            sshMux={diagnostics?.connections?.sshMux || null}
            now={now}
            selectedId={selectedId}
            inspectedId={inspectedPaneId}
            onInspectPane={(pane) => openDetail(pane)}
            onEnterPane={openNativeChat}
            onSelectPane={openNativeChat}
            onPinRight={effectivePin}
            onOpenTerminal={onOpenTerminal}
            onRenamePane={onRenamePane}
          />
        )}

        {/* Lens 1: 2D 语义画布 */}
        {lens === 'canvas' && (
          graph.agentPanes.length === 0 ? (
            <div className="dsh-fleet-empty">
              <strong>暂无语义拓扑节点</strong>
              <div style={{ fontSize: 12, color: 'var(--fleet-text-3)' }}>
                启动编码 Agent、接入远程 Herdr 主机或外部 Bot 后，这里将展示任务语义与 Agent 舰队的实时拓扑连接。
              </div>
            </div>
          ) : (
            <div
              ref={viewportRef}
              className={`dsh-fleet-topology-viewport${isPanning ? ' dsh-fleet-topology-viewport--panning' : ''}`}
              onPointerDown={handleViewportPointerDown}
              onPointerMove={handleViewportPointerMove}
              onPointerUp={handleViewportPointerUp}
              onPointerCancel={handleViewportPointerUp}
              onDoubleClick={handleViewportDoubleClick}
              style={{
                position: 'relative',
                height: 'clamp(560px, calc(100vh - 220px), 780px)',
                minHeight: 540,
                borderRadius: 'var(--fl-r-lg, 12px)',
                border: '1px solid var(--fl-edge, var(--fleet-border))',
                backgroundColor: 'var(--fleet-bg-elev)',
                backgroundImage: 'radial-gradient(color-mix(in srgb, var(--fleet-text-3) 22%, transparent) 1px, transparent 1px)',
                backgroundSize: '22px 22px',
                backgroundPosition: '0 0',
                overflow: 'hidden',
                contain: 'layout paint',
                cursor: isPanning ? 'grabbing' : 'grab',
                userSelect: isPanning ? 'none' : 'auto',
                boxShadow: 'var(--fl-inset-top, none)',
              }}
            >
              {/* Floating Pan & Zoom Toolbar */}
              <div
                className="dsh-fleet-topology-zoombar"
                data-topology-interactive="true"
                role="toolbar"
                aria-label="画布缩放控制"
                style={{
                  position: 'absolute',
                  left: 14,
                  bottom: 14,
                  zIndex: 20,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '4px 6px',
                  borderRadius: 'var(--fl-r-md, 8px)',
                  border: '1px solid var(--fl-edge-strong, var(--fleet-border-strong))',
                  background: 'var(--fl-bg-popover-solid, var(--fleet-bg))',
                  boxShadow: 'var(--fl-inset-top, none), 0 6px 18px rgba(0, 0, 0, 0.12)',
                }}
              >
                <button
                  type="button"
                  className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-topology-zoom-btn"
                  onClick={handleZoomOut}
                  disabled={transform.scale <= ZOOM_MIN}
                  title="缩小画布"
                  aria-label="缩小画布"
                  style={{ padding: '3px 6px' }}
                >
                  <IconZoomOut size={13} />
                </button>
                <button
                  type="button"
                  className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-num dsh-fleet-topology-zoom-readout"
                  onClick={() => zoomAtCenter(1)}
                  title="重置为 100%"
                  style={{ minWidth: 48, justifyContent: 'center', fontSize: 11, fontWeight: 580, padding: '3px 6px' }}
                >
                  <span ref={zoomReadoutRef}>{zoomPercent}%</span>
                </button>
                <button
                  type="button"
                  className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-topology-zoom-btn"
                  onClick={handleZoomIn}
                  disabled={transform.scale >= ZOOM_MAX}
                  title="放大画布"
                  aria-label="放大画布"
                  style={{ padding: '3px 6px' }}
                >
                  <IconZoomIn size={13} />
                </button>
                <span
                  aria-hidden="true"
                  style={{ width: 1, height: 14, background: 'var(--fleet-border)', margin: '0 2px' }}
                />
                <button
                  type="button"
                  className="dsh-fleet-btn dsh-fleet-btn--sm"
                  onClick={handleFitCanvas}
                  title="适配全部节点到画布"
                  style={{ padding: '3px 8px', fontSize: 11 }}
                >
                  <IconFit size={12} />
                  <span>适配</span>
                </button>
                {(transform.x !== 0 || transform.y !== 0 || transform.scale !== 1) && (
                  <button
                    type="button"
                    className="dsh-fleet-btn dsh-fleet-btn--sm"
                    onClick={handleResetView}
                    title="复位画布位置与缩放"
                    aria-label="复位画布"
                    style={{ padding: '3px 6px' }}
                  >
                    <IconCompass size={12} />
                  </button>
                )}
              </div>

              {/* Subtle Canvas Gesture Hint */}
              <div
                aria-hidden="true"
                className="dsh-fleet-topology-canvas-hint"
                style={{
                  position: 'absolute',
                  right: inspectedPane ? 410 : 14,
                  bottom: 16,
                  zIndex: 10,
                  fontSize: 10.5,
                  color: 'var(--fleet-text-3)',
                  pointerEvents: 'none',
                  transition: 'right 180ms ease',
                }}
              >
                拖拽空白处平移 · ⌘/Ctrl+滚轮缩放
              </div>

              {/* Pan & Zoom Transformed 3-Tier Graph Stage */}
              <div
                ref={(el) => {
                  stageRef.current = el
                  canvasLayerRef.current = el
                }}
                className="dsh-fleet-topology-canvas dsh-fleet-topology-stage"
                style={{
                  position: 'relative',
                  display: 'grid',
                  gridTemplateColumns: graph.tier3Items.length > 0
                    ? 'minmax(205px, 0.86fr) minmax(305px, 1.56fr) minmax(215px, 0.96fr)'
                    : 'minmax(220px, 0.88fr) minmax(340px, 1.66fr)',
                  gap: 54,
                  alignItems: 'start',
                  padding: '20px 22px 68px',
                  minWidth: graph.tier3Items.length > 0 ? 860 : 660,
                  minHeight: 540,
                  transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
                  transformOrigin: '0 0',
                  willChange: 'transform',
                }}
              >
                {/* Hairline + Semantic V19 Bézier Connector Overlay */}
                <svg
                  viewBox={`0 0 ${svgModel.width} ${svgModel.height}`}
                  width={measured.width > 0 ? measured.width : '100%'}
                  height={measured.height > 0 ? measured.height : '100%'}
                  aria-hidden="true"
                  className="dsh-fleet-topology-edges"
                  style={{
                    position: 'absolute',
                    inset: 0,
                    pointerEvents: 'none',
                    overflow: 'visible',
                    zIndex: 0,
                  }}
                >
                  <defs>
                    <marker
                      id="fl-topo-arrow"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="context-stroke" />
                    </marker>
                  </defs>
                  {svgModel.edges.map((edge) => {
                    if (culledNodeIds.size > 0 && culledNodeIds.has(edge.from) && culledNodeIds.has(edge.to)) {
                      return null
                    }
                    const filterDimmed = (activeWorkspace && edge.wsId && edge.wsId !== activeWorkspace)
                      || (activeMachine && edge.machine && edge.machine !== activeMachine)
                    const chainHit = hasChainFocus && relatedChain.edgeIds.has(edge.id)
                    const dimmed = Boolean(filterDimmed || (hasChainFocus && !chainHit))
                    const highlighted = !dimmed && (
                      chainHit ||
                      edge.paneId === inspectedPaneId ||
                      edge.paneId === selectedId ||
                      edge.edgeKind === 'conflict' ||
                      (activeWorkspace && edge.wsId === activeWorkspace) ||
                      (activeMachine && edge.machine === activeMachine)
                    )
                    const edgeKind = edge.edgeKind || 'workspace'
                    const stroke = edgeStroke(edge.status, highlighted, edgeKind)
                    const opacity = dimmed ? 0.12 : (highlighted ? 0.92 : (edge.active ? 0.72 : 0.44))
                    const strokeWidth = highlighted ? 1.75 : 1
                    const d = bezierPath(edge.x1, edge.y1, edge.x2, edge.y2, Boolean(edge.sameColumn))
                    const isDelegation = edgeKind === 'delegation'
                    const isHandoff = edgeKind === 'handoff'
                    const isConflict = edgeKind === 'conflict'
                    const isFlowing = !dimmed && (isHandoff || (!isConflict && edge.status === 'working'))
                    const dashArray = isConflict
                      ? '4 3'
                      : isHandoff
                        ? '6 6'
                        : (edge.status === 'blocked' ? '5 4' : undefined)

                    return (
                      <g key={edge.id} data-edge-kind={edgeKind}>
                        <path
                          d={d}
                          fill="none"
                          stroke={stroke}
                          strokeWidth={strokeWidth}
                          strokeOpacity={isFlowing && !isHandoff ? opacity * 0.45 : opacity}
                          strokeDasharray={dashArray}
                          markerEnd={isDelegation ? 'url(#fl-topo-arrow)' : undefined}
                        />
                        {isFlowing && (
                          <path
                            d={d}
                            fill="none"
                            stroke={stroke}
                            strokeWidth={highlighted ? 1.85 : 1.25}
                            strokeOpacity={0.9}
                            strokeDasharray={isHandoff ? '6 6' : '6 9'}
                            strokeLinecap="round"
                            className="dsh-fleet-edge-flow"
                            markerEnd={isDelegation ? 'url(#fl-topo-arrow)' : undefined}
                          />
                        )}
                        <circle cx={edge.x1} cy={edge.y1} r={highlighted ? 2.5 : 1.75} fill={stroke} fillOpacity={opacity} />
                        {!isDelegation && (
                          <circle cx={edge.x2} cy={edge.y2} r={highlighted ? 2.5 : 1.75} fill={stroke} fillOpacity={opacity} />
                        )}
                      </g>
                    )
                  })}
                </svg>

                {/* Tier 1: Workspaces / Projects */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 11, position: 'relative', zIndex: 1 }}>
                  <div style={tierHeaderStyle}>工作区 / 项目</div>
                  {graph.workspaces.map((ws) => (
                    <WorkspaceTopologyCard
                      key={ws.id}
                      refCb={registerNode(ws.id)}
                      ws={ws}
                      selected={activeWorkspace === ws.id}
                      dimmed={isDimmedByFilter(ws.id, ws.machine, ws.id)}
                      culled={culledNodeIds.has(ws.id)}
                      culledHeight={measured.rects?.get?.(ws.id)?.height || 78}
                      onToggle={handleToggleWorkspace}
                      onHoverStart={handleHoverStart}
                      onHoverEnd={handleHoverEnd}
                    />
                  ))}
                </div>

                {/* Tier 2: Coding Agents & Worktrees */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 11, position: 'relative', zIndex: 1 }}>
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
                            gap: 9,
                            padding: '10px 11px',
                            borderRadius: 'var(--fl-r-lg, 12px)',
                            border: '1px dashed var(--fl-edge-strong, var(--fleet-border-strong))',
                            background: 'var(--fl-bg-sheet-solid, var(--fleet-bg-elev))',
                            opacity: groupDimmed ? 0.3 : 1,
                            transition: 'opacity 150ms ease',
                          }}
                        >
                          <div
                            className="dsh-fleet-topology-host-head"
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 6,
                              fontSize: 11.5,
                              fontWeight: 580,
                              color: 'var(--fleet-text-2)',
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <IconTile tone={group.isRemote ? 'blue' : 'teal'} size={20}>
                                <IconServer size={11} />
                              </IconTile>
                              <span>{group.label}</span>
                            </span>
                            <span className="dsh-fleet-num" style={{ color: 'var(--fleet-text-3)', fontSize: 11 }}>
                              {group.panes.length} 节点
                            </span>
                          </div>
                          {group.panes.map((pane) => {
                            const nodeId = `node:${pane.id}`
                            return (
                              <AgentTopologyCard
                                key={pane.id}
                                refCb={registerNode(nodeId)}
                                nodeId={nodeId}
                                pane={pane}
                                now={now}
                                seen={seen}
                                inspected={pane.id === inspectedPaneId}
                                selected={pane.id === selectedId}
                                dimmed={isDimmedByFilter(workspaceIdFor(pane), paneMachineKey(pane), nodeId)}
                                culled={culledNodeIds.has(nodeId)}
                                culledHeight={measured.rects?.get?.(nodeId)?.height || 96}
                                onInspect={openDetail}
                                onEnter={openNativeChat}
                                onPinRight={effectivePin}
                                onOpenTerminal={onOpenTerminal}
                                onHoverStart={handleHoverStart}
                                onHoverEnd={handleHoverEnd}
                              />
                            )
                          })}
                        </div>
                      )
                    })
                  ) : (
                    <>
                      {graph.teamGroups.map((team) => (
                        <div
                          key={team.id}
                          className="dsh-fleet-topology-team-group"
                          data-topology-team-group={team.id}
                        >
                          <div className="dsh-fleet-topology-team-head">
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                              <IconWorkflow size={11} />
                              <span>编队 · {team.label}</span>
                            </span>
                            <span className="dsh-fleet-num">{team.panes.length} 成员</span>
                          </div>
                          {team.panes.map((pane) => {
                            const nodeId = `node:${pane.id}`
                            return (
                              <AgentTopologyCard
                                key={pane.id}
                                refCb={registerNode(nodeId)}
                                nodeId={nodeId}
                                pane={pane}
                                now={now}
                                seen={seen}
                                inspected={pane.id === inspectedPaneId}
                                selected={pane.id === selectedId}
                                dimmed={isDimmedByFilter(workspaceIdFor(pane), paneMachineKey(pane), nodeId)}
                                culled={culledNodeIds.has(nodeId)}
                                culledHeight={measured.rects?.get?.(nodeId)?.height || 96}
                                onInspect={openDetail}
                                onEnter={openNativeChat}
                                onPinRight={effectivePin}
                                onOpenTerminal={onOpenTerminal}
                                onHoverStart={handleHoverStart}
                                onHoverEnd={handleHoverEnd}
                              />
                            )
                          })}
                        </div>
                      ))}
                      {graph.ungroupedCodingAgents.map((pane) => {
                        const nodeId = `node:${pane.id}`
                        return (
                          <AgentTopologyCard
                            key={pane.id}
                            refCb={registerNode(nodeId)}
                            nodeId={nodeId}
                            pane={pane}
                            now={now}
                            seen={seen}
                            inspected={pane.id === inspectedPaneId}
                            selected={pane.id === selectedId}
                            dimmed={isDimmedByFilter(workspaceIdFor(pane), paneMachineKey(pane), nodeId)}
                            culled={culledNodeIds.has(nodeId)}
                            culledHeight={measured.rects?.get?.(nodeId)?.height || 96}
                            onInspect={openDetail}
                            onEnter={openNativeChat}
                            onPinRight={effectivePin}
                            onOpenTerminal={onOpenTerminal}
                            onHoverStart={handleHoverStart}
                            onHoverEnd={handleHoverEnd}
                          />
                        )
                      })}
                    </>
                  )}
                </div>

                {/* Tier 3: External Bots & Swarm Workers */}
                {graph.tier3Items.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 11, position: 'relative', zIndex: 1 }}>
                    <div style={tierHeaderStyle}>外部 Bot 与 Swarm Workers</div>
                    {graph.tier3Items.map((item) => {
                      if (item.kind === 'bot') {
                        return (
                          <AgentTopologyCard
                            key={item.id}
                            refCb={registerNode(item.id)}
                            nodeId={item.id}
                            pane={item.pane}
                            now={now}
                            seen={seen}
                            inspected={item.pane.id === inspectedPaneId}
                            selected={item.pane.id === selectedId}
                            dimmed={isDimmedByFilter(workspaceIdFor(item.pane), item.machine, item.id)}
                            culled={culledNodeIds.has(item.id)}
                            culledHeight={measured.rects?.get?.(item.id)?.height || 96}
                            onInspect={openDetail}
                            onEnter={openNativeChat}
                            onPinRight={effectivePin}
                            onOpenTerminal={onOpenTerminal}
                            onHoverStart={handleHoverStart}
                            onHoverEnd={handleHoverEnd}
                          />
                        )
                      }
                      return (
                        <SwarmWorkerTopologyCard
                          key={item.id}
                          refCb={registerNode(item.id)}
                          item={item}
                          now={now}
                          inspected={item.pane.id === inspectedPaneId}
                          dimmed={isDimmedByFilter(workspaceIdFor(item.pane), item.machine, item.id)}
                          culled={culledNodeIds.has(item.id)}
                          culledHeight={measured.rects?.get?.(item.id)?.height || 86}
                          onInspect={openDetail}
                          onEnter={openNativeChat}
                          onPinRight={effectivePin}
                          onOpenTerminal={onOpenTerminal}
                          onHoverStart={handleHoverStart}
                          onHoverEnd={handleHoverEnd}
                        />
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          )
        )}

        {/* Unified In-Place NodeDetailSheet across ALL 4 Lenses */}
        {inspectedPane && (
          <NodeDetailSheet
            pane={inspectedPane}
            now={now}
            transport={transport}
            baseUrl={baseUrl}
            onClose={closeDetail}
            onOpenNativeChat={openNativeChat}
            onEnterWorkbench={openNativeChat}
            onAct={onAct}
            onRespondAcpPermission={onRespondAcpPermission}
            onOpenTerminal={onOpenTerminal}
            onOpenDiff={onOpenDiff}
            onOpenFile={onOpenFile}
            onPinRight={effectivePin}
            onRenamePane={onRenamePane}
            writeScopeWarnings={Array.from(graph.writeScopeWarningsByPane.get(inspectedPane.id) || [])}
          />
        )}
      </div>
    </div>
  )
}

const WorkspaceTopologyCard = memo(function WorkspaceTopologyCard({
  refCb,
  ws,
  selected,
  dimmed,
  culled = false,
  culledHeight = 78,
  onToggle,
  onHoverStart,
  onHoverEnd,
}) {
  const hasBlocked = ws.blocked > 0
  if (culled) {
    return (
      <div
        ref={refCb}
        data-topology-workspace={ws.label}
        data-topology-machine={ws.machine}
        data-culled="true"
        style={{
          width: '100%',
          minHeight: culledHeight,
          borderRadius: 12,
          border: '0.5px solid var(--fleet-border)',
          background: 'var(--fleet-bg)',
          opacity: dimmed ? 0.28 : 0.72,
        }}
      />
    )
  }
  return (
    <button
      ref={refCb}
      type="button"
      data-topology-interactive="true"
      className={`dsh-fleet-topology-ws dsh-fleet-glass-card${selected ? ' dsh-fleet-topology-ws--active' : ''}`}
      onClick={() => onToggle?.(ws.id)}
      onMouseEnter={() => onHoverStart?.(ws.id)}
      onMouseLeave={() => onHoverEnd?.(ws.id)}
      data-topology-workspace={ws.label}
      data-topology-machine={ws.machine}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 7,
        width: '100%',
        padding: '11px 12px',
        borderRadius: 'var(--fl-r-lg, 12px)',
        border: `1px solid ${
          selected
            ? 'var(--fl-accent, var(--fleet-border-selected))'
            : hasBlocked
              ? `color-mix(in srgb, ${STATUS_COLORS.blocked} 48%, transparent)`
              : 'var(--fl-edge, var(--fleet-border-strong))'
        }`,
        background: selected
          ? 'color-mix(in srgb, var(--fl-accent, #007aff) 8%, var(--fl-bg-panel-solid, var(--fleet-bg)))'
          : 'var(--fl-bg-panel-solid, var(--fleet-bg))',
        boxShadow: 'var(--fl-inset-top, none)',
        color: 'var(--fleet-text)',
        textAlign: 'left',
        cursor: 'pointer',
        opacity: dimmed ? 0.28 : 1,
        transition: 'opacity 150ms ease, border-color 150ms ease, transform 150ms ease',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <IconTile tone={ws.isRemote ? 'teal' : 'blue'} size={24}>
          <IconFolderOpen size={13} />
        </IconTile>
        <strong
          title={ws.label}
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
          {ws.label}
        </strong>
        <span className="dsh-fleet-pill dsh-fleet-num" style={{ flexShrink: 0 }}>
          {ws.panes.length}
        </span>
      </div>
      {ws.isRemote && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span className="dsh-fleet-pill dsh-fleet-topology-host-pill" style={{ fontSize: 10.5, padding: '0 6px' }}>
            <IconServer size={10} />
            <span>{ws.machine}</span>
          </span>
        </div>
      )}
      <div
        className="dsh-fleet-num"
        style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11, color: 'var(--fleet-text-2)' }}
      >
        {ws.working > 0 && <span style={{ color: STATUS_COLORS.working }}>运行 {ws.working}</span>}
        {ws.blocked > 0 && <span style={{ color: STATUS_COLORS.blocked }}>待审批 {ws.blocked}</span>}
        {ws.done > 0 && <span style={{ color: STATUS_COLORS.done }}>完成 {ws.done}</span>}
        {ws.stalled > 0 && <span style={{ color: STATUS_COLORS.stalled }}>停滞 {ws.stalled}</span>}
        {ws.working === 0 && ws.blocked === 0 && ws.done === 0 && ws.stalled === 0 && (
          <span style={{ color: 'var(--fleet-text-3)' }}>空闲</span>
        )}
      </div>
    </button>
  )
})

const SwarmWorkerTopologyCard = memo(function SwarmWorkerTopologyCard({
  refCb,
  item,
  now,
  inspected,
  dimmed,
  culled = false,
  culledHeight = 86,
  onInspect,
  onEnter,
  onPinRight,
  onOpenTerminal,
  onHoverStart,
  onHoverEnd,
}) {
  const swColor = STATUS_COLORS[item.mappedStatus] || STATUS_COLORS.idle
  if (culled) {
    return (
      <div
        ref={refCb}
        data-culled="true"
        style={{
          width: '100%',
          minHeight: culledHeight,
          borderRadius: 12,
          border: '0.5px solid var(--fleet-border)',
          borderLeft: `3px solid ${swColor}`,
          background: 'var(--fleet-bg)',
          opacity: dimmed ? 0.28 : 0.72,
        }}
      />
    )
  }
  const swTone = item.mappedStatus === 'working'
    ? 'blue'
    : item.mappedStatus === 'done'
      ? 'emerald'
      : item.mappedStatus === 'blocked'
        ? 'amber'
        : 'slate'
  return (
    <WithTaskHover
      pane={item.pane}
      now={now}
      disabled={inspected}
      onSelect={onEnter}
      onPinRight={onPinRight}
      onOpenTerminal={onOpenTerminal}
      placement="left"
    >
      <button
        ref={refCb}
        type="button"
        data-topology-interactive="true"
        className={`dsh-fleet-topology-swarm-node dsh-fleet-glass-card${inspected ? ' dsh-fleet-topology-node--inspected' : ''}`}
        onClick={() => onInspect?.(item.pane)}
        onDoubleClick={(e) => {
          e.stopPropagation()
          onEnter?.(item.pane.id)
        }}
        onMouseEnter={() => onHoverStart?.(item.id)}
        onMouseLeave={() => onHoverEnd?.(item.id)}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
          width: '100%',
          padding: '10px 11px',
          borderRadius: 'var(--fl-r-lg, 12px)',
          border: inspected
            ? '1px solid var(--fl-accent, var(--fleet-border-selected))'
            : '1px solid var(--fl-edge, var(--fleet-border))',
          borderLeft: `3px solid ${swColor}`,
          background: 'var(--fl-bg-panel-solid, var(--fleet-bg))',
          boxShadow: 'var(--fl-inset-top, none)',
          color: 'var(--fleet-text)',
          textAlign: 'left',
          cursor: 'pointer',
          opacity: dimmed ? 0.28 : 1,
          transition: 'opacity 150ms ease, border-color 150ms ease',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: swColor, fontWeight: 580 }}>
            <IconTile tone={swTone} size={20}>
              <IconWorkflow size={11} />
            </IconTile>
            <IconActivity size={11} />
            <span>{SWARM_STATE_LABELS[item.state] || item.state}</span>
          </span>
          <span className="dsh-fleet-pill" style={{ fontSize: 10 }}>
            Swarm
          </span>
        </div>
        <div
          style={{
            fontSize: 12.5,
            fontWeight: 600,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {item.workerName}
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
})

function areAgentTopologyCardPropsEqual(prev, next) {
  if (prev.inspected !== next.inspected) return false
  if (prev.selected !== next.selected) return false
  if (prev.dimmed !== next.dimmed) return false
  if (prev.culled !== next.culled) return false
  if (prev.culled && next.culled && prev.culledHeight === next.culledHeight) return true
  const p = prev.pane
  const n = next.pane
  if (p !== n) {
    if (!p || !n) return false
    if (p.id !== n.id) return false
    if (p.status !== n.status) return false
    if (p.revision !== n.revision) return false
    if (p.title !== n.title) return false
    if (p.sessionTitle !== n.sessionTitle) return false
    if (p.taskBrief !== n.taskBrief) return false
    if (p.summary !== n.summary) return false
    if (p.stalled !== n.stalled) return false
    if (p.branch !== n.branch) return false
    if (p.worktree !== n.worktree) return false
    if (p.dirtyCount !== n.dirtyCount) return false
    if (p.writable !== n.writable) return false
    if (p.stateSince !== n.stateSince) return false
    if (p.completionSeq !== n.completionSeq) return false
  }
  if (isUnread(p, prev.seen) !== isUnread(n, next.seen)) return false
  if (formatElapsed(prev.now - (p?.stateSince ?? prev.now)) !== formatElapsed(next.now - (n?.stateSince ?? next.now))) return false
  return true
}

const AgentTopologyCard = memo(function AgentTopologyCard({
  refCb,
  nodeId = null,
  pane,
  now,
  seen,
  inspected,
  selected,
  dimmed,
  culled = false,
  culledHeight = 96,
  onInspect,
  onEnter,
  onPinRight,
  onOpenTerminal,
  onHoverStart,
  onHoverEnd,
}) {
  const toneInfo = classifyNodeTone(pane, now)
  const borderAccent = toneInfo.color
  const machine = paneMachineKey(pane)
  const effectiveNodeId = nodeId || `node:${pane.id}`

  if (culled) {
    return (
      <div
        ref={refCb}
        data-topology-pane-id={pane.id}
        data-topology-machine={machine}
        data-node-tone={toneInfo.tone}
        data-culled="true"
        style={{
          minHeight: culledHeight,
          borderRadius: 12,
          border: '0.5px solid var(--fleet-border)',
          borderLeft: `3px solid ${borderAccent}`,
          background: 'var(--fleet-bg)',
          opacity: dimmed ? 0.28 : 0.72,
        }}
      />
    )
  }

  const title = paneDisplayTitle(pane)
  const brief = paneWorkBrief(pane)
  const elapsed = formatElapsed(now - (pane.stateSince ?? now))
  const runtime = extractRuntimeBadge(pane)
  const swarm = extractSwarmSummary(pane)
  const bot = isBotPane(pane)
  const acp = isAcpPane(pane)
  const remote = isRemotePane(pane)
  const herdr = isHerdrPane(pane)
  const engineMeta = engineMetaFor(pane)
  const wt = worktreeLabelFor(pane)
  const branch = typeof pane.branch === 'string' && pane.branch.trim() ? pane.branch.trim() : null
  const dirtyCount = typeof pane.dirtyCount === 'number' && pane.dirtyCount > 0 ? pane.dirtyCount : 0
  const unread = isUnread(pane, seen)
  const readOnly = pane.writable === false
  const highlighted = inspected || selected
  const tileTone = bot ? 'teal' : toneInfo.iconTone

  return (
    <WithTaskHover
      pane={pane}
      now={now}
      disabled={inspected}
      onSelect={onEnter}
      onPinRight={herdr ? onPinRight : null}
      onOpenTerminal={onOpenTerminal}
      placement="right"
    >
      <div
        ref={refCb}
        role="button"
        tabIndex={0}
        data-topology-interactive="true"
        data-engine-kind={engineMeta.kind}
        className={`dsh-fleet-topology-node dsh-fleet-glass-card${inspected ? ' dsh-fleet-topology-node--inspected' : ''}${selected ? ' dsh-fleet-topology-node--selected' : ''}${remote ? ' dsh-fleet-topology-node--remote' : ''}`}
        onClick={(e) => {
          e.stopPropagation()
          onInspect?.(pane)
        }}
        onDoubleClick={(e) => {
          e.stopPropagation()
          onEnter?.(pane.id)
        }}
        onMouseEnter={() => onHoverStart?.(effectiveNodeId)}
        onMouseLeave={() => onHoverEnd?.(effectiveNodeId)}
        onKeyDown={(e) => {
          if (e.key === ' ') {
            e.preventDefault()
            onInspect?.(pane)
          } else if (e.key === 'Enter') {
            e.preventDefault()
            if (inspected) onEnter?.(pane.id)
            else onInspect?.(pane)
          }
        }}
        data-topology-pane-id={pane.id}
        data-topology-machine={machine}
        data-node-tone={toneInfo.tone}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
          padding: '11px 12px',
          borderRadius: 'var(--fl-r-lg, 12px)',
          border: highlighted
            ? '1px solid var(--fl-accent, var(--fleet-border-selected))'
            : '1px solid var(--fl-edge, var(--fleet-border))',
          borderLeft: `3px solid ${borderAccent}`,
          background: inspected
            ? 'color-mix(in srgb, var(--fl-accent, #007aff) 8%, var(--fl-bg-panel-solid, var(--fleet-bg)))'
            : selected
              ? 'color-mix(in srgb, var(--fl-accent, #007aff) 4%, var(--fl-bg-panel-solid, var(--fleet-bg)))'
              : 'var(--fl-bg-panel-solid, var(--fleet-bg))',
          boxShadow: inspected
            ? 'var(--fl-inset-top, none), 0 0 0 2px color-mix(in srgb, var(--fl-accent, #007aff) 22%, transparent)'
            : 'var(--fl-inset-top, none)',
          color: 'var(--fleet-text)',
          cursor: 'pointer',
          opacity: dimmed ? 0.28 : 1,
          transition: 'opacity 150ms ease, border-color 150ms ease, box-shadow 150ms ease',
        }}
      >
        {/* Prominent Session Title Header with macOS Tinted IconTile */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <IconTile tone={tileTone} size={26}>
            {bot ? (
              <IconBot size={14} />
            ) : (
              <AgentGlyph kind={pane.agent?.kind} isBot={bot} isRemote={remote} size={15} />
            )}
          </IconTile>
          <strong
            title={title}
            className="dsh-fleet-topology-node-title"
            style={{
              flex: '1 1 auto',
              minWidth: 0,
              fontSize: 13,
              fontWeight: 630,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {title}
          </strong>
          <span className={toneInfo.dotClass} title={toneInfo.label} />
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
              lineHeight: 1.44,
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

        {/* Metadata Badges: Engine / Runtime / Worktree / Branch / Host / Swarm */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          <span className={`dsh-fleet-pill${bot ? ' dsh-fleet-pill--bot' : ''}`} data-engine-badge={engineMeta.kind}>
            {engineMeta.label}
          </span>
          {pane.teamRole && (
            <span className="dsh-fleet-pill">
              {pane.teamRole === 'lead' ? 'Lead' : '子代理'}
            </span>
          )}
          {pane.agent?.kind && !acp && !bot && engineMeta.kind === 'herdr' && (
            <span className="dsh-fleet-pill">
              {pane.agent.kind}
            </span>
          )}
          {runtime?.model && (
            <span className="dsh-fleet-pill" style={{ fontFamily: 'var(--fleet-mono)' }} title={runtime.label}>
              {runtime.model}
            </span>
          )}
          {remote && (
            <span className="dsh-fleet-pill dsh-fleet-topology-host-pill" title={`远程主机：${machine}`}>
              <IconServer size={10} />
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
              {wt ? <IconWorktree size={10} /> : <IconGitBranch size={10} />}
              <span>{wt || branch}</span>
            </span>
          )}
          {dirtyCount > 0 && (
            <span className="dsh-fleet-pill dsh-fleet-pill--stale dsh-fleet-num">
              +{dirtyCount}
            </span>
          )}
          {Array.isArray(pane.writeScopes) && pane.writeScopes.length > 0 && (
            <span className="dsh-fleet-pill dsh-fleet-num" title={pane.writeScopes.join(', ')}>
              写范围 {pane.writeScopes.length}
            </span>
          )}
          {swarm && (
            <span className="dsh-fleet-pill dsh-fleet-pill--running">
              Swarm{swarm.totalWorkers > 0 ? ` · ${swarm.totalWorkers}` : ''}
            </span>
          )}
          {unread && (
            <span className="dsh-fleet-pill dsh-fleet-pill--passed">未读</span>
          )}
          {onPinRight && herdr && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              style={{ marginLeft: 'auto', padding: '1px 7px', fontSize: 10.5 }}
              onClick={(e) => {
                e.stopPropagation()
                onPinRight(pane.id)
              }}
              title="固定到右侧分栏"
            >
              <IconPanelRight size={10} />
              <span>钉右栏</span>
            </button>
          )}
        </div>
      </div>
    </WithTaskHover>
  )
}, areAgentTopologyCardPropsEqual)

const tierHeaderStyle = {
  fontSize: 11,
  fontWeight: 620,
  color: 'var(--fleet-text-3)',
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  paddingLeft: 4,
}
