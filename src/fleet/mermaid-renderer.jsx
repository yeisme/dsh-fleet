/**
 * V8 Native Interactive Mermaid Renderer (`MermaidBlock`):
 * - `xychart-beta` & `pie`: delegates directly to `<EChartsMermaidChart />`.
 * - `flowchart` / `graph`: auto topological BFS layers, macOS glass nodes,
 *   dashed subgraph containers, smooth cubic Bezier edges with arrowheads & pill labels.
 * - `sequenceDiagram`: participant cards, dashed lifelines, solid/dashed arrows & notes.
 * - `stateDiagram` / `stateDiagram-v2` & `erDiagram`: crisp state/entity glass boxes + relations.
 * - Graceful source-code fallback on unsupported or malformed syntax.
 * - Light & Quartz Dark native (uses `--fleet-*` CSS custom properties exclusively).
 */
import { useId, useMemo, useState } from 'react'
import { EChartsMermaidChart } from './echarts-suite.jsx'
import {
  IconBarChart,
  IconCheck,
  IconClose,
  IconCodeFile,
  IconCopy,
  IconMaximize,
  IconWorkflow,
} from './icons.jsx'
import { parseMermaidSpec, tokenizeCodeLine } from './screen-digest.js'

const DIAGRAM_BADGE = {
  flowchart: 'Flowchart',
  sequence: 'Sequence',
  state: 'State',
  er: 'ER Diagram',
  xychart: 'XY Chart',
  pie: 'Pie',
}

const NODE_PALETTE = [
  { stroke: 'var(--fleet-accent, #0a84ff)', tint: 'color-mix(in srgb, var(--fleet-accent, #0a84ff) 11%, var(--fleet-surface-elevated, var(--fleet-surface)))' },
  { stroke: 'var(--dsw-alias-chart-system, #5e5ce6)', tint: 'color-mix(in srgb, var(--dsw-alias-chart-system, #5e5ce6) 11%, var(--fleet-surface-elevated, var(--fleet-surface)))' },
  { stroke: 'var(--fleet-c-success, #30d158)', tint: 'color-mix(in srgb, var(--fleet-c-success, #30d158) 11%, var(--fleet-surface-elevated, var(--fleet-surface)))' },
  { stroke: 'var(--fleet-c-blocked, #ff9f0a)', tint: 'color-mix(in srgb, var(--fleet-c-blocked, #ff9f0a) 11%, var(--fleet-surface-elevated, var(--fleet-surface)))' },
]

function measureTextWidth(text, fontSize = 12) {
  let units = 0
  for (const ch of String(text ?? '')) {
    units += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1.75 : 1
  }
  return Math.ceil(units * (fontSize * 0.58))
}

function measureLabelBox(label, minW = 92, maxW = 240) {
  const rawLines = String(label ?? '').split('\n').map((s) => s.trim()).filter(Boolean)
  const lines = rawLines.length > 0 ? rawLines : ['']
  const maxLineW = Math.max(...lines.map((l) => measureTextWidth(l, 12)))
  const width = Math.max(minW, Math.min(maxW, maxLineW + 28))
  const height = Math.max(38, lines.length * 17 + 18)
  return { lines, width, height }
}

function assignTopologicalLayers(nodes, edges) {
  const ids = nodes.map((n) => n.id)
  const idSet = new Set(ids)
  const adj = new Map(ids.map((id) => [id, []]))
  const inDeg = new Map(ids.map((id) => [id, 0]))

  for (const e of edges) {
    if (!idSet.has(e.from) || !idSet.has(e.to) || e.from === e.to) continue
    adj.get(e.from).push(e.to)
    inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1)
  }

  const layer = new Map()
  const queue = []
  for (const id of ids) {
    if ((inDeg.get(id) || 0) === 0) {
      layer.set(id, 0)
      queue.push(id)
    }
  }

  // Handle pure cycles where every node has inDeg > 0
  if (queue.length === 0 && ids.length > 0) {
    layer.set(ids[0], 0)
    queue.push(ids[0])
  }

  const processed = new Set()
  let guard = 0
  const maxOps = Math.max(64, ids.length * (edges.length + 2))
  while (queue.length > 0 && guard < maxOps) {
    guard += 1
    const u = queue.shift()
    if (processed.has(u)) continue
    processed.add(u)
    const uLayer = layer.get(u) ?? 0
    for (const v of adj.get(u) || []) {
      const nextLayer = uLayer + 1
      if (!processed.has(v)) {
        layer.set(v, Math.max(layer.get(v) ?? 0, nextLayer))
      }
      const nextDeg = Math.max(0, (inDeg.get(v) || 1) - 1)
      inDeg.set(v, nextDeg)
      if (nextDeg === 0 && !processed.has(v)) {
        queue.push(v)
      }
    }
    if (queue.length === 0 && processed.size < ids.length) {
      const remaining = ids.find((id) => !processed.has(id))
      if (remaining) {
        if (!layer.has(remaining)) layer.set(remaining, 0)
        queue.push(remaining)
      }
    }
  }

  for (const id of ids) {
    if (!layer.has(id)) layer.set(id, 0)
  }

  const buckets = new Map()
  for (const n of nodes) {
    const lv = layer.get(n.id) ?? 0
    if (!buckets.has(lv)) buckets.set(lv, [])
    buckets.get(lv).push(n)
  }
  const sortedLevels = [...buckets.keys()].sort((a, b) => a - b)
  return sortedLevels.map((lv) => buckets.get(lv))
}

/* ------------------------------------------------------------------- Flowchart / Graph SVG */

function FlowchartSvg({ spec, markerId }) {
  const layout = useMemo(() => {
    const dir = (spec.direction || 'TD').toUpperCase()
    const horizontal = dir === 'LR' || dir === 'RL'
    const reversed = dir === 'BT' || dir === 'RL'

    const layers = assignTopologicalLayers(spec.nodes, spec.edges)
    if (reversed) layers.reverse()

    const nodeMeta = new Map()
    for (const n of spec.nodes) {
      const box = measureLabelBox(n.label || n.id, n.shape === 'circle' ? 54 : 96, 236)
      const w = n.shape === 'diamond' ? Math.max(box.width + 24, 112) : n.shape === 'circle' ? Math.max(box.width, box.height) : box.width
      const h = n.shape === 'diamond' ? Math.max(box.height + 18, 56) : n.shape === 'circle' ? w : box.height
      nodeMeta.set(n.id, { ...n, lines: box.lines, w, h })
    }

    const padX = 28
    const padY = 28
    const layerGap = horizontal ? 64 : 52
    const siblingGap = horizontal ? 24 : 26

    // Calculate primary & cross sizes per layer
    const layerSizes = layers.map((group) => {
      const primary = Math.max(...group.map((n) => (horizontal ? nodeMeta.get(n.id).w : nodeMeta.get(n.id).h)), 40)
      const cross = group.reduce(
        (acc, n, idx) => acc + (horizontal ? nodeMeta.get(n.id).h : nodeMeta.get(n.id).w) + (idx > 0 ? siblingGap : 0),
        0,
      )
      return { primary, cross }
    })

    const maxCross = Math.max(...layerSizes.map((s) => s.cross), 140)
    const totalPrimary = layerSizes.reduce((acc, s, idx) => acc + s.primary + (idx > 0 ? layerGap : 0), 0)

    const width = Math.max(320, (horizontal ? totalPrimary : maxCross) + padX * 2)
    const height = Math.max(140, (horizontal ? maxCross : totalPrimary) + padY * 2)

    const positioned = new Map()
    let cursorPrimary = horizontal ? padX : padY
    layers.forEach((group, li) => {
      const { primary, cross } = layerSizes[li]
      let cursorCross = ((horizontal ? height : width) - cross) / 2
      group.forEach((n, ni) => {
        const m = nodeMeta.get(n.id)
        const x = horizontal ? cursorPrimary + (primary - m.w) / 2 : cursorCross
        const y = horizontal ? cursorCross : cursorPrimary + (primary - m.h) / 2
        positioned.set(n.id, {
          ...m,
          x,
          y,
          cx: x + m.w / 2,
          cy: y + m.h / 2,
          palette: NODE_PALETTE[(li + ni) % NODE_PALETTE.length],
        })
        cursorCross += (horizontal ? m.h : m.w) + siblingGap
      })
      cursorPrimary += primary + layerGap
    })

    // Compute subgraph bounding boxes around their member nodes
    const subBoxes = (spec.subgraphs || [])
      .map((sg) => {
        const members = sg.nodeIds.map((id) => positioned.get(id)).filter(Boolean)
        if (members.length === 0) return null
        const minX = Math.min(...members.map((m) => m.x)) - 14
        const minY = Math.min(...members.map((m) => m.y)) - 26
        const maxX = Math.max(...members.map((m) => m.x + m.w)) + 14
        const maxY = Math.max(...members.map((m) => m.y + m.h)) + 14
        return { id: sg.id, title: sg.title || sg.id, x: minX, y: minY, w: maxX - minX, h: maxY - minY }
      })
      .filter(Boolean)

    // Expand canvas if subgraph boxes protrude into top/left padding
    const minSubX = subBoxes.length > 0 ? Math.min(0, ...subBoxes.map((s) => s.x - 10)) : 0
    const minSubY = subBoxes.length > 0 ? Math.min(0, ...subBoxes.map((s) => s.y - 10)) : 0
    const shiftX = minSubX < 0 ? -minSubX : 0
    const shiftY = minSubY < 0 ? -minSubY : 0

    if (shiftX > 0 || shiftY > 0) {
      for (const m of positioned.values()) {
        m.x += shiftX
        m.y += shiftY
        m.cx += shiftX
        m.cy += shiftY
      }
      for (const sb of subBoxes) {
        sb.x += shiftX
        sb.y += shiftY
      }
    }

    const finalW = Math.max(width + shiftX, ...subBoxes.map((s) => s.x + s.w + 16), 320)
    const finalH = Math.max(height + shiftY, ...subBoxes.map((s) => s.y + s.h + 16), 140)

    const edgePaths = spec.edges
      .map((e, idx) => {
        const a = positioned.get(e.from)
        const b = positioned.get(e.to)
        if (!a || !b) return null
        if (a.id === b.id) {
          const d = `M ${a.x + a.w} ${a.cy - 6} C ${a.x + a.w + 34} ${a.cy - 28}, ${a.x + a.w + 34} ${a.cy + 28}, ${a.x + a.w} ${a.cy + 6}`
          return { ...e, key: idx, d, lx: a.x + a.w + 28, ly: a.cy }
        }
        let x1
        let y1
        let x2
        let y2
        let d
        if (horizontal) {
          const forward = b.cx >= a.cx
          x1 = forward ? a.x + a.w : a.x
          y1 = a.cy
          x2 = forward ? b.x : b.x + b.w
          y2 = b.cy
          const dx = Math.max(24, Math.abs(x2 - x1) * 0.45)
          const c1x = forward ? x1 + dx : x1 - dx
          const c2x = forward ? x2 - dx : x2 + dx
          d = `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`
        } else {
          const forward = b.cy >= a.cy
          x1 = a.cx
          y1 = forward ? a.y + a.h : a.y
          x2 = b.cx
          y2 = forward ? b.y : b.y + b.h
          const dy = Math.max(22, Math.abs(y2 - y1) * 0.48)
          const c1y = forward ? y1 + dy : y1 - dy
          const c2y = forward ? y2 - dy : y2 + dy
          d = `M ${x1} ${y1} C ${x1} ${c1y}, ${x2} ${c2y}, ${x2} ${y2}`
        }
        return {
          ...e,
          key: idx,
          d,
          lx: (x1 + x2) / 2,
          ly: (y1 + y2) / 2,
        }
      })
      .filter(Boolean)

    return {
      width: Math.ceil(finalW),
      height: Math.ceil(finalH),
      nodes: [...positioned.values()],
      subBoxes,
      edgePaths,
    }
  }, [spec])

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="dsh-fleet-mermaid-svg"
      style={{ width: '100%', maxWidth: layout.width, height: 'auto', display: 'block', margin: '0 auto' }}
      role="img"
      aria-label="Mermaid 流程图"
    >
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--fleet-accent, #0a84ff)" />
        </marker>
      </defs>

      {/* Subgraph dashed glass containers */}
      {layout.subBoxes.map((sb) => (
        <g key={sb.id} className="dsh-fleet-mermaid-subgraph">
          <rect
            x={sb.x}
            y={sb.y}
            width={sb.w}
            height={sb.h}
            rx="12"
            fill="color-mix(in srgb, var(--fleet-accent, #0a84ff) 4%, transparent)"
            stroke="var(--fleet-border-strong, rgba(128,128,128,0.28))"
            strokeWidth="1.15"
            strokeDasharray="5 4"
          />
          <text
            x={sb.x + 12}
            y={sb.y + 16}
            fontSize="10.5"
            fontWeight="600"
            fill="var(--fleet-text-2, #666)"
          >
            {sb.title}
          </text>
        </g>
      ))}

      {/* Edges */}
      {layout.edgePaths.map((e) => {
        const labelW = e.label ? measureTextWidth(e.label, 10.5) + 14 : 0
        return (
          <g key={e.key} className="dsh-fleet-mermaid-edge">
            <path
              d={e.d}
              fill="none"
              stroke="color-mix(in srgb, var(--fleet-accent, #0a84ff) 72%, var(--fleet-text-3, #888))"
              strokeWidth={e.style === 'thick' ? 2.2 : 1.45}
              strokeDasharray={e.style === 'dotted' ? '5 4' : undefined}
              markerEnd={e.arrow ? `url(#${markerId})` : undefined}
            />
            {e.label && (
              <g>
                <rect
                  x={e.lx - labelW / 2}
                  y={e.ly - 10}
                  width={labelW}
                  height={20}
                  rx="9"
                  fill="var(--fleet-surface-elevated, var(--fleet-bg))"
                  stroke="var(--fleet-border, rgba(128,128,128,0.25))"
                  strokeWidth="1"
                />
                <text
                  x={e.lx}
                  y={e.ly + 3.5}
                  textAnchor="middle"
                  fontSize="10.5"
                  fill="var(--fleet-text-2, #555)"
                >
                  {e.label}
                </text>
              </g>
            )}
          </g>
        )
      })}

      {/* Nodes */}
      {layout.nodes.map((n) => {
        const lineHeight = 16
        const textStartY = n.cy - ((n.lines.length - 1) * lineHeight) / 2 + 4
        return (
          <g key={n.id} className="dsh-fleet-mermaid-node">
            {n.shape === 'diamond' ? (
              <polygon
                points={`${n.cx},${n.y} ${n.x + n.w},${n.cy} ${n.cx},${n.y + n.h} ${n.x},${n.cy}`}
                fill={n.palette.tint}
                stroke={n.palette.stroke}
                strokeWidth="1.35"
              />
            ) : n.shape === 'circle' ? (
              <circle
                cx={n.cx}
                cy={n.cy}
                r={n.w / 2}
                fill={n.palette.tint}
                stroke={n.palette.stroke}
                strokeWidth="1.35"
              />
            ) : n.shape === 'hex' ? (
              <polygon
                points={`${n.x + 12},${n.y} ${n.x + n.w - 12},${n.y} ${n.x + n.w},${n.cy} ${n.x + n.w - 12},${n.y + n.h} ${n.x + 12},${n.y + n.h} ${n.x},${n.cy}`}
                fill={n.palette.tint}
                stroke={n.palette.stroke}
                strokeWidth="1.35"
              />
            ) : (
              <rect
                x={n.x}
                y={n.y}
                width={n.w}
                height={n.h}
                rx={n.shape === 'stadium' ? n.h / 2 : n.shape === 'round' ? 12 : 9}
                fill={n.palette.tint}
                stroke={n.palette.stroke}
                strokeWidth="1.35"
              />
            )}
            <text
              x={n.cx}
              y={textStartY}
              textAnchor="middle"
              fontSize="12"
              fontWeight="500"
              fill="var(--fleet-text, currentColor)"
            >
              {n.lines.map((line, li) => (
                <tspan key={li} x={n.cx} dy={li === 0 ? 0 : lineHeight}>
                  {line}
                </tspan>
              ))}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

/* ------------------------------------------------------------------- Sequence Diagram SVG */

function SequenceSvg({ spec, markerId }) {
  const layout = useMemo(() => {
    const parts = spec.participants || []
    const msgs = spec.messages || []
    const notes = spec.notes || []
    const colGap = 160
    const padX = 28
    const topY = 20
    const boxH = 34
    const rowH = 44

    const partPos = new Map()
    parts.forEach((p, idx) => {
      const w = Math.max(96, Math.min(148, measureTextWidth(p.label, 12) + 26))
      const cx = padX + idx * colGap + 74
      partPos.set(p.id, { ...p, cx, w, x: cx - w / 2, y: topY, h: boxH })
    })

    // Interleave messages and notes by timeline order
    const items = []
    for (let i = 0; i < msgs.length; i += 1) {
      items.push({ kind: 'msg', data: msgs[i] })
      for (const note of notes) {
        if (note.afterIndex === i) items.push({ kind: 'note', data: note })
      }
    }
    for (const note of notes) {
      if (note.afterIndex < 0 || note.afterIndex >= msgs.length) {
        items.push({ kind: 'note', data: note })
      }
    }

    const startY = topY + boxH + 26
    const endY = startY + Math.max(1, items.length) * rowH + 18
    const width = Math.max(320, padX * 2 + Math.max(1, parts.length - 1) * colGap + 148)
    const height = endY + 22

    return { width, height, topY, boxH, startY, endY, rowH, parts: [...partPos.values()], partPos, items }
  }, [spec])

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="dsh-fleet-mermaid-svg"
      style={{ width: '100%', maxWidth: layout.width, height: 'auto', display: 'block', margin: '0 auto' }}
      role="img"
      aria-label="Mermaid 时序图"
    >
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--fleet-accent, #0a84ff)" />
        </marker>
      </defs>

      {/* Vertical lifelines + participant header cards */}
      {layout.parts.map((p, idx) => {
        const pal = NODE_PALETTE[idx % NODE_PALETTE.length]
        return (
          <g key={p.id}>
            <line
              x1={p.cx}
              y1={p.y + p.h}
              x2={p.cx}
              y2={layout.endY}
              stroke="var(--fleet-border-strong, rgba(128,128,128,0.28))"
              strokeWidth="1.2"
              strokeDasharray="4 4"
            />
            <rect
              x={p.x}
              y={p.y}
              width={p.w}
              height={p.h}
              rx={p.kind === 'actor' ? 17 : 9}
              fill={pal.tint}
              stroke={pal.stroke}
              strokeWidth="1.35"
            />
            <text
              x={p.cx}
              y={p.y + p.h / 2 + 4}
              textAnchor="middle"
              fontSize="12"
              fontWeight="600"
              fill="var(--fleet-text, currentColor)"
            >
              {p.label}
            </text>
          </g>
        )
      })}

      {/* Messages and Notes */}
      {layout.items.map((item, idx) => {
        const y = layout.startY + idx * layout.rowH
        if (item.kind === 'note') {
          const targets = (item.data.participants || []).map((id) => layout.partPos.get(id)).filter(Boolean)
          const cx = targets.length > 0
            ? targets.reduce((sum, t) => sum + t.cx, 0) / targets.length
            : layout.width / 2
          const nw = Math.max(96, Math.min(240, measureTextWidth(item.data.text, 11) + 22))
          const nx = item.data.placement === 'right'
            ? cx + 14
            : item.data.placement === 'left'
              ? cx - nw - 14
              : cx - nw / 2
          return (
            <g key={`n-${idx}`}>
              <rect
                x={Math.max(8, Math.min(layout.width - nw - 8, nx))}
                y={y - 13}
                width={nw}
                height={26}
                rx="7"
                fill="color-mix(in srgb, var(--fleet-c-blocked, #ff9f0a) 13%, var(--fleet-surface-elevated, var(--fleet-bg)))"
                stroke="var(--fleet-c-blocked, #ff9f0a)"
                strokeWidth="1"
              />
              <text
                x={Math.max(8, Math.min(layout.width - nw - 8, nx)) + nw / 2}
                y={y + 4}
                textAnchor="middle"
                fontSize="11"
                fill="var(--fleet-text, currentColor)"
              >
                {item.data.text}
              </text>
            </g>
          )
        }

        const fromP = layout.partPos.get(item.data.from)
        const toP = layout.partPos.get(item.data.to)
        if (!fromP || !toP) return null
        const isDashed = item.data.arrow === 'dashed' || item.data.arrow === 'dashed-async'

        if (fromP.id === toP.id) {
          const d = `M ${fromP.cx} ${y - 6} C ${fromP.cx + 46} ${y - 6}, ${fromP.cx + 46} ${y + 14}, ${fromP.cx + 4} ${y + 14}`
          return (
            <g key={`m-${idx}`}>
              <path
                d={d}
                fill="none"
                stroke="var(--fleet-accent, #0a84ff)"
                strokeWidth="1.4"
                strokeDasharray={isDashed ? '5 4' : undefined}
                markerEnd={`url(#${markerId})`}
              />
              {item.data.text && (
                <text x={fromP.cx + 50} y={y + 6} fontSize="11" fill="var(--fleet-text-2, #555)">
                  {item.data.text}
                </text>
              )}
            </g>
          )
        }

        const dir = toP.cx > fromP.cx ? 1 : -1
        const x1 = fromP.cx + dir * 4
        const x2 = toP.cx - dir * 6
        const midX = (x1 + x2) / 2
        return (
          <g key={`m-${idx}`}>
            <line
              x1={x1}
              y1={y + 4}
              x2={x2}
              y2={y + 4}
              stroke="var(--fleet-accent, #0a84ff)"
              strokeWidth="1.45"
              strokeDasharray={isDashed ? '5 4' : undefined}
              markerEnd={`url(#${markerId})`}
            />
            {item.data.text && (
              <text
                x={midX}
                y={y - 4}
                textAnchor="middle"
                fontSize="11"
                fill="var(--fleet-text, currentColor)"
              >
                {item.data.text}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

/* ------------------------------------------------------------------- State Diagram SVG */

function StateSvg({ spec, markerId }) {
  const flowSpec = useMemo(() => ({
    direction: 'LR',
    nodes: (spec.states || []).map((st) => ({
      id: st.id,
      label: st.isStart || st.isEnd ? '' : st.label,
      shape: st.isStart || st.isEnd ? 'circle' : 'round',
      isStart: st.isStart,
      isEnd: st.isEnd,
    })),
    edges: (spec.transitions || []).map((tr) => ({
      from: tr.from,
      to: tr.to,
      label: tr.label || '',
      style: 'solid',
      arrow: true,
    })),
    subgraphs: [],
  }), [spec])

  const layout = useMemo(() => {
    const layers = assignTopologicalLayers(flowSpec.nodes, flowSpec.edges)
    const padX = 28
    const padY = 26
    const layerGap = 72
    const siblingGap = 28

    const meta = new Map()
    for (const n of flowSpec.nodes) {
      if (n.isStart || n.isEnd) {
        meta.set(n.id, { ...n, lines: [], w: 22, h: 22 })
      } else {
        const box = measureLabelBox(n.label || n.id, 88, 190)
        meta.set(n.id, { ...n, lines: box.lines, w: box.width, h: box.height })
      }
    }

    const layerSizes = layers.map((grp) => ({
      w: Math.max(...grp.map((n) => meta.get(n.id).w), 24),
      h: grp.reduce((acc, n, i) => acc + meta.get(n.id).h + (i > 0 ? siblingGap : 0), 0),
    }))
    const maxH = Math.max(...layerSizes.map((s) => s.h), 100)
    const totalW = layerSizes.reduce((acc, s, i) => acc + s.w + (i > 0 ? layerGap : 0), 0)
    const width = Math.max(300, totalW + padX * 2)
    const height = Math.max(130, maxH + padY * 2)

    const positioned = new Map()
    let cx = padX
    layers.forEach((grp, li) => {
      const { w, h } = layerSizes[li]
      let cy = (height - h) / 2
      grp.forEach((n, ni) => {
        const m = meta.get(n.id)
        const x = cx + (w - m.w) / 2
        const y = cy
        positioned.set(n.id, {
          ...m,
          x,
          y,
          cx: x + m.w / 2,
          cy: y + m.h / 2,
          palette: NODE_PALETTE[(li + ni) % NODE_PALETTE.length],
        })
        cy += m.h + siblingGap
      })
      cx += w + layerGap
    })

    const edgePaths = flowSpec.edges
      .map((e, idx) => {
        const a = positioned.get(e.from)
        const b = positioned.get(e.to)
        if (!a || !b) return null
        const forward = b.cx >= a.cx
        const x1 = forward ? a.x + a.w : a.x
        const y1 = a.cy
        const x2 = forward ? b.x : b.x + b.w
        const y2 = b.cy
        const dx = Math.max(24, Math.abs(x2 - x1) * 0.45)
        const d = `M ${x1} ${y1} C ${forward ? x1 + dx : x1 - dx} ${y1}, ${forward ? x2 - dx : x2 + dx} ${y2}, ${x2} ${y2}`
        return { ...e, key: idx, d, lx: (x1 + x2) / 2, ly: (y1 + y2) / 2 - (forward ? 6 : -10) }
      })
      .filter(Boolean)

    return { width, height, nodes: [...positioned.values()], edgePaths }
  }, [flowSpec])

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="dsh-fleet-mermaid-svg"
      style={{ width: '100%', maxWidth: layout.width, height: 'auto', display: 'block', margin: '0 auto' }}
      role="img"
      aria-label="Mermaid 状态图"
    >
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--fleet-accent, #0a84ff)" />
        </marker>
      </defs>

      {layout.edgePaths.map((e) => {
        const lw = e.label ? measureTextWidth(e.label, 10.5) + 12 : 0
        return (
          <g key={e.key}>
            <path
              d={e.d}
              fill="none"
              stroke="color-mix(in srgb, var(--fleet-accent, #0a84ff) 75%, var(--fleet-text-3, #888))"
              strokeWidth="1.45"
              markerEnd={`url(#${markerId})`}
            />
            {e.label && (
              <g>
                <rect
                  x={e.lx - lw / 2}
                  y={e.ly - 10}
                  width={lw}
                  height={19}
                  rx="8"
                  fill="var(--fleet-surface-elevated, var(--fleet-bg))"
                  stroke="var(--fleet-border, rgba(128,128,128,0.25))"
                />
                <text x={e.lx} y={e.ly + 3.5} textAnchor="middle" fontSize="10.5" fill="var(--fleet-text-2, #555)">
                  {e.label}
                </text>
              </g>
            )}
          </g>
        )
      })}

      {layout.nodes.map((n) => {
        if (n.isStart) {
          return (
            <circle
              key={n.id}
              cx={n.cx}
              cy={n.cy}
              r="8"
              fill="var(--fleet-accent, #0a84ff)"
            />
          )
        }
        if (n.isEnd) {
          return (
            <g key={n.id}>
              <circle cx={n.cx} cy={n.cy} r="10" fill="none" stroke="var(--fleet-accent, #0a84ff)" strokeWidth="1.8" />
              <circle cx={n.cx} cy={n.cy} r="5.5" fill="var(--fleet-accent, #0a84ff)" />
            </g>
          )
        }
        return (
          <g key={n.id}>
            <rect
              x={n.x}
              y={n.y}
              width={n.w}
              height={n.h}
              rx="14"
              fill={n.palette.tint}
              stroke={n.palette.stroke}
              strokeWidth="1.35"
            />
            <text
              x={n.cx}
              y={n.cy + 4}
              textAnchor="middle"
              fontSize="12"
              fontWeight="500"
              fill="var(--fleet-text, currentColor)"
            >
              {n.lines[0] || n.id}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

/* ------------------------------------------------------------------- ER Diagram SVG */

function ErSvg({ spec }) {
  const layout = useMemo(() => {
    const entities = spec.entities || []
    const relations = spec.relations || []
    const cols = Math.min(3, Math.max(1, entities.length))
    const cardW = 176
    const gapX = 76
    const gapY = 48
    const pad = 24

    const positioned = new Map()
    const rowHeights = []
    entities.forEach((ent, idx) => {
      const row = Math.floor(idx / cols)
      const h = 34 + Math.max(1, ent.attributes.length) * 20 + 8
      rowHeights[row] = Math.max(rowHeights[row] || 0, h)
    })

    entities.forEach((ent, idx) => {
      const col = idx % cols
      const row = Math.floor(idx / cols)
      const x = pad + col * (cardW + gapX)
      const y = pad + rowHeights.slice(0, row).reduce((a, b) => a + b + gapY, 0)
      const h = 34 + Math.max(1, ent.attributes.length) * 20 + 8
      positioned.set(ent.id, {
        ...ent,
        x,
        y,
        w: cardW,
        h,
        cx: x + cardW / 2,
        cy: y + h / 2,
        palette: NODE_PALETTE[idx % NODE_PALETTE.length],
      })
    })

    const width = Math.max(320, pad * 2 + cols * cardW + Math.max(0, cols - 1) * gapX)
    const height = Math.max(140, pad * 2 + rowHeights.reduce((a, b) => a + b, 0) + Math.max(0, rowHeights.length - 1) * gapY)

    const relPaths = relations
      .map((r, idx) => {
        const a = positioned.get(r.from)
        const b = positioned.get(r.to)
        if (!a || !b) return null
        const sameRow = Math.abs(a.cy - b.cy) < 40
        const x1 = sameRow ? (b.cx >= a.cx ? a.x + a.w : a.x) : a.cx
        const y1 = sameRow ? a.cy : (b.cy >= a.cy ? a.y + a.h : a.y)
        const x2 = sameRow ? (b.cx >= a.cx ? b.x : b.x + b.w) : b.cx
        const y2 = sameRow ? b.cy : (b.cy >= a.cy ? b.y : b.y + b.h)
        const d = `M ${x1} ${y1} L ${x2} ${y2}`
        return { ...r, key: idx, d, lx: (x1 + x2) / 2, ly: (y1 + y2) / 2 }
      })
      .filter(Boolean)

    return { width, height, entities: [...positioned.values()], relPaths }
  }, [spec])

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="dsh-fleet-mermaid-svg"
      style={{ width: '100%', maxWidth: layout.width, height: 'auto', display: 'block', margin: '0 auto' }}
      role="img"
      aria-label="Mermaid 实体关系图"
    >
      {layout.relPaths.map((r) => {
        const label = [r.leftCard, r.label, r.rightCard].filter(Boolean).join(' ')
        const lw = label ? measureTextWidth(label, 10) + 14 : 0
        return (
          <g key={r.key}>
            <path
              d={r.d}
              fill="none"
              stroke="var(--fleet-accent, #0a84ff)"
              strokeWidth="1.4"
              strokeDasharray={r.identifying ? undefined : '5 4'}
            />
            {label && (
              <g>
                <rect
                  x={r.lx - lw / 2}
                  y={r.ly - 10}
                  width={lw}
                  height={20}
                  rx="8"
                  fill="var(--fleet-surface-elevated, var(--fleet-bg))"
                  stroke="var(--fleet-border, rgba(128,128,128,0.28))"
                />
                <text x={r.lx} y={r.ly + 3.5} textAnchor="middle" fontSize="10" fill="var(--fleet-text-2, #555)">
                  {label}
                </text>
              </g>
            )}
          </g>
        )
      })}

      {layout.entities.map((ent) => (
        <g key={ent.id}>
          <rect
            x={ent.x}
            y={ent.y}
            width={ent.w}
            height={ent.h}
            rx="10"
            fill="var(--fleet-surface-elevated, var(--fleet-surface))"
            stroke={ent.palette.stroke}
            strokeWidth="1.35"
          />
          <rect
            x={ent.x}
            y={ent.y}
            width={ent.w}
            height={30}
            rx="10"
            fill={ent.palette.tint}
          />
          <line
            x1={ent.x}
            y1={ent.y + 30}
            x2={ent.x + ent.w}
            y2={ent.y + 30}
            stroke="var(--fleet-border, rgba(128,128,128,0.2))"
          />
          <text
            x={ent.x + ent.w / 2}
            y={ent.y + 19}
            textAnchor="middle"
            fontSize="12"
            fontWeight="600"
            fill="var(--fleet-text, currentColor)"
          >
            {ent.id}
          </text>
          {ent.attributes.length === 0 ? (
            <text x={ent.x + 12} y={ent.y + 48} fontSize="10.5" fill="var(--fleet-text-3, #888)">
              entity
            </text>
          ) : (
            ent.attributes.map((attr, ai) => (
              <g key={ai}>
                <text x={ent.x + 10} y={ent.y + 48 + ai * 20} fontSize="10.5" fill="var(--fleet-text-3, #888)">
                  {attr.type}
                </text>
                <text x={ent.x + 62} y={ent.y + 48 + ai * 20} fontSize="10.5" fontWeight="500" fill="var(--fleet-text, currentColor)">
                  {attr.name}
                </text>
                {attr.key && (
                  <text x={ent.x + ent.w - 10} y={ent.y + 48 + ai * 20} textAnchor="end" fontSize="9.5" fontWeight="600" fill={ent.palette.stroke}>
                    {attr.key}
                  </text>
                )}
              </g>
            ))
          )}
        </g>
      ))}
    </svg>
  )
}

/* ------------------------------------------------------------------- Highlighted Source Fallback */

function MermaidSourceCode({ code }) {
  const lines = useMemo(() => {
    const raw = String(code ?? '').split('\n')
    return raw.map((line) => tokenizeCodeLine(line, 'sh'))
  }, [code])

  return (
    <pre className="dsh-fleet-codeblock-pre dsh-fleet-mermaid-source">
      <code>
        {lines.map((tokens, idx) => (
          <span key={idx} className="dsh-fleet-codeblock-line">
            {tokens.map((tok, ti) => (
              <span key={ti} className={tok.kind === 'plain' ? undefined : `dsh-fleet-syn-${tok.kind}`}>
                {tok.text}
              </span>
            ))}
            {idx < lines.length - 1 ? '\n' : ''}
          </span>
        ))}
      </code>
    </pre>
  )
}

/* ------------------------------------------------------------------- Public MermaidBlock Component */

export function MermaidBlock({ code, onCopy = null }) {
  const spec = useMemo(() => parseMermaidSpec(code), [code])
  const [view, setView] = useState('diagram') // 'diagram' | 'source'
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const rawUid = useId()
  const markerId = `fleet-mmd-${String(rawUid).replace(/[^a-zA-Z0-9_-]/g, '')}`

  const isEChartsDiagram = spec && (spec.type === 'xychart' || spec.type === 'pie')
  const showDiagram = Boolean(spec) && view === 'diagram'
  const badgeLabel = spec ? (DIAGRAM_BADGE[spec.type] || 'Mermaid') : 'Mermaid'

  async function handleCopy() {
    try {
      await globalThis.navigator?.clipboard?.writeText(String(code ?? ''))
      onCopy?.(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      onCopy?.(code)
    }
  }

  function renderDiagramBody(isModal = false) {
    if (!spec) return <MermaidSourceCode code={code} />
    if (isEChartsDiagram) {
      return (
        <div className="dsh-fleet-mermaid-echarts">
          <EChartsMermaidChart spec={spec} height={isModal ? 380 : 250} />
        </div>
      )
    }
    if (spec.type === 'flowchart') return <FlowchartSvg spec={spec} markerId={`${markerId}${isModal ? '-lg' : ''}`} />
    if (spec.type === 'sequence') return <SequenceSvg spec={spec} markerId={`${markerId}${isModal ? '-lg' : ''}`} />
    if (spec.type === 'state') return <StateSvg spec={spec} markerId={`${markerId}${isModal ? '-lg' : ''}`} />
    if (spec.type === 'er') return <ErSvg spec={spec} />
    return <MermaidSourceCode code={code} />
  }

  return (
    <>
      <div className="dsh-fleet-mermaid-card">
        <div className="dsh-fleet-mermaid-head">
          <span className="dsh-fleet-mermaid-title">
            {isEChartsDiagram ? <IconBarChart size={13} /> : <IconWorkflow size={13} />}
            <span className="dsh-fleet-mermaid-badge">{badgeLabel}</span>
            {!spec && <span className="dsh-fleet-mermaid-fallback-tag">源码</span>}
          </span>

          <div className="dsh-fleet-mermaid-actions">
            {spec && (
              <div className="dsh-fleet-mermaid-seg" role="tablist" aria-label="Mermaid 视图切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === 'diagram'}
                  className={`dsh-fleet-mermaid-seg-btn ${view === 'diagram' ? 'dsh-fleet-mermaid-seg-btn--active' : ''}`}
                  onClick={() => setView('diagram')}
                >
                  图示
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === 'source'}
                  className={`dsh-fleet-mermaid-seg-btn ${view === 'source' ? 'dsh-fleet-mermaid-seg-btn--active' : ''}`}
                  onClick={() => setView('source')}
                >
                  <IconCodeFile size={11} />
                  <span>源码</span>
                </button>
              </div>
            )}

            {showDiagram && (
              <button
                type="button"
                className="dsh-fleet-ghost-btn"
                onClick={() => setExpanded(true)}
                title="放大预览图表"
                aria-label="放大预览图表"
              >
                <IconMaximize size={12} />
              </button>
            )}

            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              onClick={() => void handleCopy()}
              title="复制 Mermaid 源码"
            >
              {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
          </div>
        </div>

        <div className={showDiagram ? 'dsh-fleet-mermaid-canvas' : 'dsh-fleet-mermaid-code-wrap'}>
          {showDiagram ? renderDiagramBody(false) : <MermaidSourceCode code={code} />}
        </div>
      </div>

      {expanded && showDiagram && (
        <div
          className="dsh-fleet-mermaid-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Mermaid ${badgeLabel} 放大预览`}
          onClick={() => setExpanded(false)}
        >
          <div className="dsh-fleet-mermaid-modal" onClick={(e) => e.stopPropagation()}>
            <div className="dsh-fleet-mermaid-head">
              <span className="dsh-fleet-mermaid-title">
                {isEChartsDiagram ? <IconBarChart size={14} /> : <IconWorkflow size={14} />}
                <span className="dsh-fleet-mermaid-badge">{badgeLabel}</span>
              </span>
              <div className="dsh-fleet-mermaid-actions">
                <button
                  type="button"
                  className="dsh-fleet-ghost-btn"
                  onClick={() => void handleCopy()}
                >
                  {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
                  <span>{copied ? '已复制' : '复制源码'}</span>
                </button>
                <button
                  type="button"
                  className="dsh-fleet-ghost-btn"
                  onClick={() => setExpanded(false)}
                  aria-label="关闭放大预览"
                >
                  <IconClose size={13} />
                </button>
              </div>
            </div>
            <div className="dsh-fleet-mermaid-modal-body">
              {renderDiagramBody(true)}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
