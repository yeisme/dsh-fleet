/**
 * Interactive Agent Team & Worktree Topology Map for Fleet Control Room.
 * Renders a 3-tier Mission Control graph with zero heavy graph libraries:
 *   - Tier 1: Workspaces / Projects (grouped by workspaceLabel / repo basename)
 *   - Tier 2: Coding Agents & Worktrees (Herdr coding agents + ACP agents)
 *   - Tier 3: External Bots & Gate Verifiers (Bot endpoints + active/verified gates)
 *
 * Smooth curved SVG Bézier connectors link each Workspace to its Agents/Bots
 * and highlight active, blocked, or selected connections.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  formatElapsed,
  isStalled,
  isUnread,
  sortByAttention,
} from '../../lib/fleet/attention.js'

const STATUS_COLORS = {
  working: 'var(--fleet-c-working, #0a84ff)',
  blocked: 'var(--fleet-c-blocked, #ff9f0a)',
  done: 'var(--fleet-c-success, var(--dsw-alias-state-success-primary, #30d158))',
  stalled: 'var(--fleet-c-error, #ff453a)',
  idle: 'var(--fleet-c-idle, #8e8e93)',
  unknown: 'var(--fleet-c-idle, #8e8e93)',
}

const GATE_LABELS = {
  passed: '门禁通过',
  failed: '门禁失败',
  running: '门禁运行中',
  stale: '门禁过期',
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

function effectiveStatus(pane, now) {
  if (!pane) return 'idle'
  if (pane.status === 'working' && isStalled(pane, now)) return 'stalled'
  if (pane.status === 'blocked' || pane.status === 'working' || pane.status === 'done' || pane.status === 'idle') {
    return pane.status
  }
  return 'unknown'
}

function workspaceNameFor(pane) {
  if (pane?.workspaceLabel && pane.workspaceLabel.trim()) return pane.workspaceLabel.trim()
  if (typeof pane?.cwd === 'string' && pane.cwd.trim()) {
    const parts = pane.cwd.trim().replace(/\/+$/, '').split('/').filter(Boolean)
    if (parts.length > 0) return parts[parts.length - 1]
  }
  return pane?.workspaceId || '默认工作区'
}

function worktreeLabelFor(pane) {
  if (typeof pane?.cwd === 'string') {
    const m = pane.cwd.match(/\.worktrees\/([^/]+)/)
    if (m?.[1]) return `wt:${m[1]}`
  }
  if (pane?.tabLabel && pane.tabLabel !== 'main') return pane.tabLabel
  return null
}

function paneTitle(pane) {
  return pane?.title || pane?.agent?.display || pane?.agent?.name || pane?.id || '未命名 Agent'
}

function edgeStroke(status, highlighted) {
  if (status === 'blocked') return STATUS_COLORS.blocked
  if (status === 'stalled') return STATUS_COLORS.stalled
  if (highlighted) return 'var(--fleet-accent, #0a84ff)'
  if (status === 'working') return STATUS_COLORS.working
  if (status === 'done') return STATUS_COLORS.done
  return 'var(--fleet-border-strong, rgba(0,0,0,0.18))'
}

function bezierPath(x1, y1, x2, y2) {
  const dx = Math.max(28, Math.abs(x2 - x1) * 0.48)
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
}

export function TopologyView({
  state,
  seen = {},
  now = Date.now(),
  selectedId = null,
  onSelectPane,
  onPinPane,
}) {
  const containerRef = useRef(null)
  const nodeRefs = useRef(new Map())
  const [activeWorkspace, setActiveWorkspace] = useState(null)
  const [measured, setMeasured] = useState({ width: 0, height: 0, edges: [] })

  const graph = useMemo(() => {
    const panes = Array.isArray(state?.panes) ? state.panes : []
    const agentPanes = sortByAttention(
      panes.filter((p) => p && p.agent !== null),
      { now, seen },
    )

    // Tier 1: Workspaces / Projects
    const wsMap = new Map()
    for (const pane of agentPanes) {
      const label = workspaceNameFor(pane)
      const wsKey = `ws:${label}`
      if (!wsMap.has(wsKey)) {
        wsMap.set(wsKey, {
          id: wsKey,
          label,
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

    // Tier 2: Coding Agents & Worktrees (Herdr + ACP; if all panes are bots, keep bots in Tier 2 too)
    const codingAgents = agentPanes.filter((p) => !isBotPane(p))
    const botAgents = agentPanes.filter((p) => isBotPane(p))

    // Tier 3: External Bots + Gate Verdict Nodes
    const gateNodes = codingAgents
      .filter((p) => p.checks?.gate && p.checks.gate !== 'none')
      .map((p) => ({
        id: `gate:${p.id}`,
        kind: 'gate',
        pane: p,
        gate: p.checks.gate,
        title: paneTitle(p),
        durationMs: p.checks?.durationMs ?? null,
        summary: p.checks?.failure?.message || p.checks?.steps?.[0]?.summary || GATE_LABELS[p.checks.gate] || p.checks.gate,
      }))

    const tier3Items = [
      ...botAgents.map((p) => ({ id: `node:${p.id}`, kind: 'bot', pane: p })),
      ...gateNodes,
    ]

    // Logical edges
    const edges = []
    for (const ws of workspaces) {
      for (const pane of ws.panes) {
        const st = effectiveStatus(pane, now)
        const targetId = isBotPane(pane) ? `node:${pane.id}` : `node:${pane.id}`
        edges.push({
          id: `${ws.id}->${targetId}`,
          from: ws.id,
          to: targetId,
          paneId: pane.id,
          wsId: ws.id,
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
        wsId: `ws:${workspaceNameFor(g.pane)}`,
        status: g.gate === 'failed' ? 'stalled' : g.gate === 'passed' ? 'done' : 'working',
        active: g.gate === 'running' || g.gate === 'failed' || g.pane.id === selectedId,
      })
    }

    return {
      agentPanes,
      workspaces,
      codingAgents,
      tier3Items,
      edges,
    }
  }, [state, now, seen, selectedId])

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
    measureEdges()
  }, [graph, activeWorkspace, selectedId])

  useEffect(() => {
    const root = containerRef.current
    if (!root || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(() => measureEdges())
    ro.observe(root)
    return () => ro.disconnect()
  }, [graph])

  // Deterministic fallback SVG edges for SSR / non-layout environments (e.g. jsdom)
  const fallbackSvg = useMemo(() => {
    const width = 900
    const rowH = 92
    const maxRows = Math.max(
      1,
      graph.workspaces.length,
      graph.codingAgents.length,
      graph.tier3Items.length,
    )
    const height = Math.max(220, maxRows * rowH)

    const wsIdx = new Map(graph.workspaces.map((w, i) => [w.id, i]))
    const agentIdx = new Map(graph.codingAgents.map((p, i) => [`node:${p.id}`, i]))
    const t3Idx = new Map(graph.tier3Items.map((item, i) => [item.id, i]))

    const edges = graph.edges.map((edge) => {
      let x1 = 230
      let y1 = 46
      let x2 = 340
      let y2 = 46
      if (wsIdx.has(edge.from)) {
        x1 = 230
        y1 = wsIdx.get(edge.from) * rowH + 46
      } else if (agentIdx.has(edge.from)) {
        x1 = 590
        y1 = agentIdx.get(edge.from) * rowH + 46
      }
      if (agentIdx.has(edge.to)) {
        x2 = 330
        y2 = agentIdx.get(edge.to) * rowH + 46
      } else if (t3Idx.has(edge.to)) {
        x2 = 670
        y2 = t3Idx.get(edge.to) * rowH + 46
      }
      return { ...edge, x1, y1, x2, y2 }
    })

    return { width, height, edges }
  }, [graph])

  const svgModel = measured.width > 0 && measured.edges.length > 0 ? measured : fallbackSvg

  if (graph.agentPanes.length === 0) {
    return (
      <div className="dsh-fleet-stage-scroll" data-fleet-view="topology">
        <div className="dsh-fleet-empty">
          <strong>暂无拓扑节点</strong>
          <div style={{ fontSize: 12, color: 'var(--fleet-text-3)' }}>
            启动编码 Agent、ACP 会话或接入外部 Bot 后，这里将展示工作区与 Agent 舰队的实时拓扑连接。
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      className="dsh-fleet-stage-scroll"
      data-fleet-view="topology"
      style={{ gap: 12, padding: '14px 16px 20px' }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong style={{ fontSize: 14, fontWeight: 600 }}>Agent 团队与 Worktree 拓扑</strong>
          <span className="dsh-fleet-pill dsh-fleet-num">
            {graph.workspaces.length} 工作区 · {graph.agentPanes.length} 节点
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--fleet-text-3)' }}>
          {activeWorkspace && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => setActiveWorkspace(null)}
            >
              清除高亮
            </button>
          )}
          <span>单击进入交互 · 双击或点按钮钉右栏</span>
        </div>
      </div>

      {/* 3-tier Topology Canvas */}
      <div
        ref={containerRef}
        style={{
          position: 'relative',
          display: 'grid',
          gridTemplateColumns: graph.tier3Items.length > 0
            ? 'minmax(175px, 0.9fr) minmax(240px, 1.4fr) minmax(190px, 1fr)'
            : 'minmax(190px, 0.9fr) minmax(280px, 1.6fr)',
          gap: 48,
          alignItems: 'start',
          padding: '14px 12px',
          borderRadius: 10,
          border: '0.5px solid var(--fleet-border)',
          background: 'var(--fleet-bg-elev)',
          minHeight: 240,
          overflowX: 'auto',
        }}
      >
        {/* Curved SVG Bézier Connector Overlay */}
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
            const isWsMatch = !activeWorkspace || edge.wsId === activeWorkspace
            const highlighted = edge.paneId === selectedId || (activeWorkspace && edge.wsId === activeWorkspace)
            const stroke = edgeStroke(edge.status, highlighted)
            const opacity = !isWsMatch ? 0.14 : (highlighted || edge.active ? 0.92 : 0.45)
            const strokeWidth = highlighted ? 2.2 : (edge.active ? 1.7 : 1.2)
            return (
              <g key={edge.id}>
                <path
                  d={bezierPath(edge.x1, edge.y1, edge.x2, edge.y2)}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeOpacity={opacity}
                  strokeDasharray={edge.status === 'blocked' ? '5 3' : undefined}
                />
                <circle cx={edge.x1} cy={edge.y1} r={2.5} fill={stroke} fillOpacity={opacity} />
                <circle cx={edge.x2} cy={edge.y2} r={2.5} fill={stroke} fillOpacity={opacity} />
              </g>
            )
          })}
        </svg>

        {/* Tier 1: Workspaces / Projects */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, position: 'relative', zIndex: 1 }}>
          <div style={tierHeaderStyle}>工作区 / 项目</div>
          {graph.workspaces.map((ws) => {
            const isSelectedWs = activeWorkspace === ws.id
            const hasBlocked = ws.blocked > 0
            return (
              <button
                key={ws.id}
                ref={registerNode(ws.id)}
                type="button"
                onClick={() => setActiveWorkspace((cur) => (cur === ws.id ? null : ws.id))}
                data-topology-workspace={ws.label}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  width: '100%',
                  padding: '10px 11px',
                  borderRadius: 9,
                  border: `1px solid ${
                    isSelectedWs
                      ? 'var(--fleet-border-selected)'
                      : hasBlocked
                        ? 'color-mix(in srgb, var(--fleet-c-blocked) 50%, transparent)'
                        : 'var(--fleet-border-strong)'
                  }`,
                  background: isSelectedWs
                    ? 'color-mix(in srgb, var(--fleet-accent) 10%, var(--fleet-card))'
                    : 'var(--fleet-card)',
                  color: 'var(--fleet-text)',
                  textAlign: 'left',
                  cursor: 'pointer',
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
                <div
                  className="dsh-fleet-num"
                  style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11, color: 'var(--fleet-text-2)' }}
                >
                  {ws.working > 0 && (
                    <span style={{ color: STATUS_COLORS.working }}>运行 {ws.working}</span>
                  )}
                  {ws.blocked > 0 && (
                    <span style={{ color: STATUS_COLORS.blocked }}>待审 {ws.blocked}</span>
                  )}
                  {ws.done > 0 && (
                    <span style={{ color: STATUS_COLORS.done }}>完成 {ws.done}</span>
                  )}
                  {ws.stalled > 0 && (
                    <span style={{ color: STATUS_COLORS.stalled }}>停滞 {ws.stalled}</span>
                  )}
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
          <div style={tierHeaderStyle}>编码 Agent 与 Worktree</div>
          {graph.codingAgents.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--fleet-text-3)', padding: '12px 8px' }}>
              暂无本地或 ACP 编码 Agent
            </div>
          ) : (
            graph.codingAgents.map((pane) => (
              <AgentTopologyCard
                key={pane.id}
                refCb={registerNode(`node:${pane.id}`)}
                pane={pane}
                now={now}
                seen={seen}
                selected={pane.id === selectedId}
                dimmed={Boolean(activeWorkspace && `ws:${workspaceNameFor(pane)}` !== activeWorkspace)}
                onSelectPane={onSelectPane}
                onPinPane={onPinPane}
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
                    dimmed={Boolean(activeWorkspace && `ws:${workspaceNameFor(item.pane)}` !== activeWorkspace)}
                    onSelectPane={onSelectPane}
                    onPinPane={onPinPane}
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
              const dimmed = Boolean(activeWorkspace && `ws:${workspaceNameFor(item.pane)}` !== activeWorkspace)
              return (
                <button
                  key={item.id}
                  ref={registerNode(item.id)}
                  type="button"
                  onClick={() => onSelectPane?.(item.pane.id)}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    width: '100%',
                    padding: '9px 10px',
                    borderRadius: 9,
                    border: `1px solid color-mix(in srgb, ${gateColor} 45%, transparent)`,
                    background: 'var(--fleet-card)',
                    color: 'var(--fleet-text)',
                    textAlign: 'left',
                    cursor: 'pointer',
                    opacity: dimmed ? 0.35 : 1,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span className={`dsh-fleet-pill dsh-fleet-pill--${item.gate}`}>
                      {GATE_LABELS[item.gate] || item.gate}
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
                      fontWeight: 540,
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
              )
            })}
          </div>
        )}
      </div>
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
  onPinPane,
}) {
  const status = effectiveStatus(pane, now)
  const ringColor = STATUS_COLORS[status] || STATUS_COLORS.idle
  const title = paneTitle(pane)
  const elapsed = formatElapsed(now - (pane.stateSince ?? now))
  const gate = pane.checks?.gate
  const bot = isBotPane(pane)
  const acp = isAcpPane(pane)
  const wt = worktreeLabelFor(pane)
  const unread = isUnread(pane, seen)

  return (
    <div
      ref={refCb}
      role="button"
      tabIndex={0}
      onClick={() => onSelectPane?.(pane.id)}
      onDoubleClick={() => onPinPane?.(pane.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelectPane?.(pane.id)
        }
      }}
      data-topology-pane-id={pane.id}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
        padding: '9px 11px',
        borderRadius: 9,
        border: selected
          ? '1.5px solid var(--fleet-border-selected)'
          : `1px solid color-mix(in srgb, ${ringColor} 42%, var(--fleet-border))`,
        boxShadow: status === 'working' || status === 'blocked'
          ? `0 0 0 2px color-mix(in srgb, ${ringColor} 14%, transparent)`
          : 'none',
        background: selected
          ? 'color-mix(in srgb, var(--fleet-accent) 9%, var(--fleet-card))'
          : 'var(--fleet-card)',
        color: 'var(--fleet-text)',
        cursor: 'pointer',
        opacity: dimmed ? 0.35 : 1,
        transition: 'opacity 140ms ease, border-color 140ms ease',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        {/* Live status ring */}
        <span
          style={{
            width: 9,
            height: 9,
            borderRadius: '50%',
            background: ringColor,
            boxShadow: `0 0 0 2.5px color-mix(in srgb, ${ringColor} 22%, transparent)`,
            flexShrink: 0,
          }}
        />
        <span
          title={title}
          style={{
            flex: '1 1 auto',
            minWidth: 0,
            fontSize: 12.5,
            fontWeight: 560,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {title}
        </span>
        <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)', flexShrink: 0 }}>
          {elapsed}
        </span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
        {pane.agent?.kind && (
          <span className={`dsh-fleet-pill${bot ? ' dsh-fleet-pill--bot' : ''}`}>
            {bot ? 'Bot' : acp ? 'ACP' : pane.agent.kind}
          </span>
        )}
        {wt && (
          <span className="dsh-fleet-pill" style={{ fontFamily: 'var(--fleet-mono)' }}>
            {wt}
          </span>
        )}
        {gate && gate !== 'none' && (
          <span className={`dsh-fleet-pill dsh-fleet-pill--${gate}`}>
            {GATE_LABELS[gate] || gate}
          </span>
        )}
        {unread && (
          <span className="dsh-fleet-pill dsh-fleet-pill--passed">未读</span>
        )}
        {onPinPane && (
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            style={{ marginLeft: 'auto' }}
            onClick={(e) => {
              e.stopPropagation()
              onPinPane(pane.id)
            }}
            title="固定到右侧分栏"
          >
            钉右栏
          </button>
        )}
      </div>

      {pane.summary && (
        <div
          title={pane.summary}
          style={{
            fontSize: 11.5,
            color: 'var(--fleet-text-2)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {pane.summary}
        </div>
      )}
    </div>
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
