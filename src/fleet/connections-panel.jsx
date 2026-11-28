export { ConnectionsView as ConnectionsHub, ConnectionsQuickSheet } from '../features/connections/connections-view.jsx'

export function LatencySparkline({ samples = [], width = 58, height = 18 }) {
  const clean = (Array.isArray(samples) ? samples : []).filter((value) => Number.isFinite(value)).slice(-12)
  if (!clean.length) return null
  const min = Math.min(...clean)
  const max = Math.max(...clean)
  const span = Math.max(1, max - min)
  const points = clean.map((value, index) => `${clean.length === 1 ? width / 2 : 2 + index / (clean.length - 1) * (width - 4)},${2 + (height - 4) - ((value - min) / span) * (height - 4)}`).join(' ')
  return <span className="connections-sparkline" title={`延迟 ${Math.round(clean.at(-1))}ms`}><svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true"><polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.4" /></svg></span>
}
