import React, { useEffect, useRef } from 'react'
export function Minimap({ projects = [], onViewportChange }) {
  const ref = useRef(null)
  const drag = useRef(false)
  useEffect(() => { const canvas = ref.current; if (!canvas || projects.length <= 3) return; const dpr = globalThis.devicePixelRatio || 1; canvas.width = 200 * dpr; canvas.height = 140 * dpr; const ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, 200, 140); const maxX = Math.max(1, ...projects.map((p) => (p.x || 0) + (p.width || 0))); const maxY = Math.max(1, ...projects.map((p) => (p.y || 0) + (p.height || 0))); for (const project of projects) { ctx.fillStyle = project.tone === 'conflict' ? '#ff453a' : '#0a84ff'; ctx.globalAlpha = 0.55; ctx.fillRect((project.x || 0) / maxX * 190 + 5, (project.y || 0) / maxY * 130 + 5, Math.max(4, (project.width || 20) / maxX * 190), Math.max(4, (project.height || 20) / maxY * 130)) } ctx.globalAlpha = 1 }, [projects])
  if (projects.length <= 3) return null
  const move = (event) => { if (!drag.current) return; onViewportChange?.({ x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY }) }
  return <canvas ref={ref} width="200" height="140" role="img" aria-label={'小地图：' + projects.length + ' 个项目'} className="topology-minimap" onPointerDown={() => { drag.current = true }} onPointerMove={move} onPointerUp={() => { drag.current = false }} onPointerLeave={() => { drag.current = false }} onClick={(event) => onViewportChange?.({ x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY })} onWheel={(event) => { event.preventDefault(); onViewportChange?.({ k: event.deltaY > 0 ? 0.9 : 1.1 }) }} />
}
