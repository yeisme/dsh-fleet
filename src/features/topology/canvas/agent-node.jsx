import React from 'react'
export const AgentNode = React.memo(function AgentNode({ pane, x, y, selected, onClick, onDoubleClick }) {
  return <g data-topology-pane-id={pane.id} role="button" tabIndex={0} aria-label={(pane.title || pane.id) + '，' + (pane.status || 'unknown')} onClick={() => onClick?.(pane)} onDoubleClick={() => onDoubleClick?.(pane)}>
    <rect x={x} y={y} width="164" height="54" rx="10" className={'topology-agent topology-agent--' + (pane.status || 'unknown') + (selected ? ' is-selected' : '')} />
    <text x={x + 12} y={y + 22} className="topology-agent-label">{pane.title || pane.id}</text><text x={x + 12} y={y + 41} className="topology-agent-meta">{pane.agent?.kind || 'agent'} · {pane.status || 'unknown'}</text>
  </g>
})
