import React from 'react'
const ACTIONS = ['broadcast', 'interrupt', 'compact', 'handoff', 'compare', 'save-blueprint-draft']
export function BatchBar({ selection = [], onAction }) { if (!selection.length) return null; return <div className="topology-batch-bar" role="toolbar" aria-label={'已选 ' + selection.length}>{ACTIONS.filter((action) => action !== 'compare' || selection.length === 2).map((action) => <button type="button" key={action} onClick={() => onAction?.(action)}>{action}</button>)}</div> }
