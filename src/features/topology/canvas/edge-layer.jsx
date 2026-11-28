import React from 'react'
import { linkStyle } from '../../../../shared/contracts/link-styles.js'
export const EdgeLayer = React.memo(function EdgeLayer({ links = [], reducedMotion = false, theme = 'light', onHover }) {
  return <g aria-label="语义连线">{links.map((link, index) => { const style = linkStyle(link.kind, theme, reducedMotion); return <path key={link.id || index} d={link.path || ('M ' + (link.x1 || 0) + ' ' + (link.y1 || 0) + ' L ' + (link.x2 || 0) + ' ' + (link.y2 || 0))} className={'topology-edge topology-edge--' + (link.kind || 'bridge')} stroke={style.color} strokeDasharray={style.dash || undefined} markerEnd={style.arrow ? 'url(#topology-arrow)' : undefined} onMouseEnter={() => onHover?.(link)} onMouseLeave={() => onHover?.(null)} /> })}</g>
})
