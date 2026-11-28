import React from 'react'
export function TabBlueprintLens({ panes = [], onInspect, onEnter }) { return <div className="topology-blueprint" data-topology-lens="tabs">{panes.map((pane) => <button type="button" key={pane.id} onClick={() => onInspect?.(pane)} onDoubleClick={() => onEnter?.(pane)}>{pane.tabLabel || pane.tabId || 'Tab'} · {pane.title || pane.id}</button>)}</div> }
