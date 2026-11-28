import React, { useMemo, useState } from 'react'
import { ClusterNode } from './cluster-node.jsx'
import { AgentNode } from './agent-node.jsx'
import { EdgeLayer } from './edge-layer.jsx'
import { Minimap } from './minimap.jsx'
import { layoutProjects, projectGroups } from './layout.js'
import { rectFromPoints, selectInRect } from './marquee.js'
import { viewportTransform } from './viewport.js'
export function SemanticCanvas({ panes = [], links = [], scope, onInspect, onEnter, onBatch, reducedMotion = false }) {
  const [drag, setDrag] = useState(null); const groups = useMemo(() => projectGroups(panes), [panes]); const layout = useMemo(() => layoutProjects(groups, scope?.previousLayout), [groups, scope?.previousLayout]); const transform = scope?.viewport?.canvas || { x: 24, y: 24, k: 1 }; const detail = scope?.detail || 'project'
  const visible = detail === 'agent' ? layout.flatMap((project) => project.panes.map((pane, index) => ({ pane, x: project.x + 18 + (index % 3) * 178, y: project.y + 70 + Math.floor(index / 3) * 68 }))) : []
  const finishDrag = () => { if (!drag) return; const ids = selectInRect(visible.map(({ pane, x, y }) => ({ ...pane, x, y, width: 164, height: 54 })), rectFromPoints(drag.start, drag.end)); if (ids.length) onBatch?.(ids); setDrag(null) }
  return <section className="topology-canvas" data-topology-lens="canvas" tabIndex={0} onPointerDown={(event) => { if (event.shiftKey) { const point = { x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY }; setDrag({ start: point, end: point }) } }} onPointerMove={(event) => drag && setDrag({ ...drag, end: { x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY } })} onPointerUp={finishDrag} onKeyDown={(event) => event.key === 'Escape' && scope?.clearSelection?.()}>
    <svg className="topology-canvas-svg" role="application" aria-label="2D 语义画布"><defs><marker id="topology-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L0,6 L7,3 z" fill="currentColor" /></marker></defs><g transform={viewportTransform(transform)}><EdgeLayer links={links} reducedMotion={reducedMotion} /><g>{layout.map((project) => <ClusterNode key={project.id} project={project} selected={scope?.selection?.has(project.id)} onClick={onInspect} onDoubleClick={onEnter} onToggle={scope?.toggleCollapsed} />)}{visible.map(({ pane, x, y }) => <AgentNode key={pane.id} pane={pane} x={x} y={y} selected={scope?.selection?.has(pane.id)} onClick={onInspect} onDoubleClick={onEnter} />)}</g></g></svg><Minimap projects={layout} onViewportChange={scope?.setViewport} />{drag && <div className="topology-marquee" style={{ left: Math.min(drag.start.x, drag.end.x), top: Math.min(drag.start.y, drag.end.y), width: Math.abs(drag.end.x - drag.start.x), height: Math.abs(drag.end.y - drag.start.y) }} />}
  </section>
}
