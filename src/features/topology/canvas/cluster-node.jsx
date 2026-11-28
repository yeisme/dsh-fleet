import React from 'react'
export const ClusterNode = React.memo(function ClusterNode({ project, selected, onClick, onDoubleClick, onToggle }) {
  const agents = project?.panes?.length ?? 0
  return <g data-topology-project={project.id} role="button" tabIndex={0} aria-label={project.label + '，' + agents + ' 个 Agent'} onClick={() => onClick?.(project)} onDoubleClick={() => onDoubleClick?.(project)}>
    <rect x={project.x} y={project.y} width={project.width} height={project.height} rx="18" className={'topology-project topology-project--' + (project.tone || 'dormant') + (selected ? ' is-selected' : '')} />
    <text x={project.x + 16} y={project.y + 27} className="topology-project-label">{project.label}</text>
    <text x={project.x + 16} y={project.y + 50} className="topology-project-meta">{agents} 个 Agent · {project.shells?.count || project.shells || 0} 空闲 shell</text>
    <title>{project.label}</title><foreignObject x={project.x + project.width - 30} y={project.y + 8} width="22" height="22"><button type="button" aria-label="展开项目" onClick={(event) => { event.stopPropagation(); onToggle?.(project.id) }}>+</button></foreignObject>
  </g>
})
