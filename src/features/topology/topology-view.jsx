import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { NodeDetailSheet } from '../../ui/sheets/node-detail-sheet.jsx'
import { useTopologyScope, topologyScope } from './scope.js'
import { SemanticCanvas } from './canvas/semantic-canvas.jsx'
import { PlanetsLens } from './lenses/planets-lens.jsx'
import { WorktreeTreeLens } from './lenses/worktree-tree.jsx'
import { TabBlueprintLens } from './lenses/tab-blueprint.jsx'
import { HostTreeLens } from './lenses/host-tree.jsx'
import { FlyPalette } from './flyto/fly-palette.jsx'
import { buildFlyIndex } from './flyto/fly-index.js'
import { BatchBar } from './batch/batch-bar.jsx'
import { BatchPlanSheet } from './batch/batch-plan-sheet.jsx'
import { dryRunBatch } from './batch/batch-model.js'
import { pop, push } from '../../ui/context-dock/index.js'
const LENS_TABS = Object.freeze([{ key: 'canvas', label: '2D 语义画布' }, { key: 'planets', label: '3D 星图' }, { key: 'worktrees', label: 'Worktree 树' }, { key: 'tabs', label: 'Tab 分屏蓝图' }, { key: 'hosts', label: '主机层级树' }])
const asId = (value) => typeof value === 'string' ? value : value?.id
export function TopologyView({ state, onSelectPane, onOpenTerminal, onOpenDiff, onPinRight, onOpenSsh, metrics = null, transport = null, scene: Scene = null }) {
  const scope = useTopologyScope(); const panes = Array.isArray(state?.panes) ? state.panes.filter(Boolean) : []; const [inspected, setInspected] = useState(null); const [flyOpen, setFlyOpen] = useState(false); const [plan, setPlan] = useState(null)
  const index = useMemo(() => buildFlyIndex({ projects: state?.projects || [], panes, hosts: state?.hosts || [] }), [state?.projects, state?.hosts, panes])
  const inspect = useCallback((item) => { const id = asId(item); const pane = panes.find((entry) => entry.id === id); if (pane) { topologyScope.setSelection([id]); push({ type: 'node-detail', id, props: { pane, metrics, transport, onClose: pop, onEnterWorkbench: () => enter(pane), onOpenTerminal, onOpenDiff, onPinRight, onOpenSsh } }) } else setInspected(item) }, [panes, metrics, transport, onOpenTerminal, onOpenDiff, onPinRight, onOpenSsh])
  const enter = useCallback((item) => { const id = asId(item); if (id) onSelectPane?.(id) }, [onSelectPane])
  useEffect(() => { const onKey = (event) => { const target = event.target; const input = target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName); if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f' && !input) { event.preventDefault(); setFlyOpen(true) } }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey) }, [])
  const batch = (ids, action = 'broadcast') => setPlan(dryRunBatch(panes.filter((pane) => ids.includes(pane.id)), action))
  const content = scope.lens === 'canvas' ? <SemanticCanvas panes={panes} links={state?.links || []} scope={{ ...scope, clearSelection: topologyScope.clearSelection, toggleCollapsed: topologyScope.toggleCollapsed, setViewport: topologyScope.setViewport }} onInspect={inspect} onEnter={enter} onBatch={batch} /> : scope.lens === 'planets' ? <PlanetsLens scene={Scene} projects={state?.projects || []} panes={panes} links={state?.links || []} scope={scope} onInspect={inspect} /> : scope.lens === 'worktrees' ? <WorktreeTreeLens panes={panes} onInspect={inspect} onEnter={enter} /> : scope.lens === 'tabs' ? <TabBlueprintLens panes={panes} onInspect={inspect} onEnter={enter} /> : <HostTreeLens panes={panes} onInspect={inspect} onEnter={enter} />
  return <section className="topology-pro" data-topology-root tabIndex={0}><nav className="topology-lens-tabs" aria-label="拓扑镜头">{LENS_TABS.map((tab) => <button type="button" key={tab.key} aria-pressed={scope.lens === tab.key} onClick={() => topologyScope.setLens(tab.key)}>{tab.label}</button>)}</nav><button type="button" className="topology-fly-trigger" onClick={() => setFlyOpen(true)}>cmd+f 飞跃</button>{content}<BatchBar selection={[...scope.selection]} onAction={(action) => batch([...scope.selection], action)} /><BatchPlanSheet plan={plan} onConfirm={(confirm) => confirm === true && setPlan(null)} onClose={() => setPlan(null)} /><FlyPalette open={flyOpen} index={index} onClose={() => setFlyOpen(false)} onChoose={(item) => { setFlyOpen(false); inspect(item) }} />{inspected && <NodeDetailSheet pane={inspected} metrics={metrics} transport={transport} onClose={() => setInspected(null)} onEnterWorkbench={() => enter(inspected)} onOpenTerminal={onOpenTerminal} onOpenDiff={onOpenDiff} onPinRight={onPinRight} onOpenSsh={onOpenSsh} />}</section>
}
