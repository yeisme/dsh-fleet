import { useEffect, useMemo } from 'react'
import { goBack, navigate } from '../../app/router.js'
import { pop, push } from '../../ui/context-dock/index.jsx'
import { HandoffSheet } from './handoff/handoff-sheet.jsx'
import { RosterWorkbench } from './roster/roster-view.jsx'
import { Stage } from '../../fleet/stage.jsx'
import { ComposerDock } from '../../fleet/composer-dock.jsx'
import { AttachView } from './attach/attach-view.jsx'
import { DeliveryPanel } from './delivery/delivery-panel.jsx'

function Slot({ children, fallback = null }) { return children || fallback }

export function WorkbenchView({ intent = {}, state = null, panes = [], pane = null, now = Date.now(), seen = {}, framesData, framesLoading, onLoadEarlier, screenData, screenLoading, onRefreshScreen, onAct, transport = null, metrics = null, runtimeInfo = null, onSelectPane, sessionsApi, handoffApi }) {
  const returnLabel = intent.returnTo?.view || '来源'
  const selected = pane || panes.find((item) => item?.id === intent.paneId) || null
  const activeTab = intent.tab || 'trace'
  const dock = intent.dock
  useEffect(() => {
    if (dock?.type !== 'handoff') return undefined
    push({ type: 'handoff', id: selected?.id || 'handoff', props: { pane: selected, panes, handoffApi } })
    return () => pop()
  }, [dock?.type, selected, panes, handoffApi])
  const stageProps = { pane: selected, panes, now, seen, onTabChange: (tab) => navigate({ ...intent, tab }), framesData, framesLoading, onLoadEarlier, screenData, screenLoading, onRefreshScreen, onAct, transport }
  const stage = useMemo(() => activeTab === 'attach' ? <AttachView pane={selected} transport={transport} capabilities={state?.capabilities || {}} /> : activeTab === 'delivery' ? <DeliveryPanel capabilities={state?.capabilities || {}} /> : <Stage {...stageProps} activeTab={activeTab === 'trace' ? 'transcript' : activeTab} hideInnerTabs={activeTab === 'trace'} />, [selected, panes, now, seen, activeTab, intent, framesData, framesLoading, onLoadEarlier, screenData, screenLoading, onRefreshScreen, onAct, transport, state?.capabilities])
  return <main className="wb-shell" data-workbench-intent={intent.paneId || ''}><header className="wb-shell-header"><div><h1>工作台</h1><span>{selected?.title || selected?.id || '选择一个会话'}</span></div>{intent.returnTo ? <button type="button" onClick={() => goBack()}>返回{returnLabel}</button> : null}</header><div className="wb-shell-columns"><RosterWorkbench selectedId={selected?.id} panes={panes} sessionsApi={sessionsApi} onSelect={onSelectPane} onNavigate={navigate} capabilities={state?.capabilities} /><section className="wb-stage-column"><div className="wb-stage-toolbar" role="tablist" aria-label="工作台阶段">{[['trace', '轨迹'], ['attach', 'Attach'], ['diff', 'Diff'], ['delivery', '交付']].map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={activeTab === key} className={activeTab === key ? 'is-active' : ''} onClick={() => navigate({ ...intent, tab: key })}>{label}</button>)}</div><div className="wb-stage-slot"><Slot fallback={stage}>{stage}</Slot></div><div className="wb-composer-slot"><ComposerDock pane={selected} metrics={metrics} runtimeInfo={runtimeInfo} /></div></section></div></main>
}

export const ComposerSlot = ComposerDock
export const StageSlot = Stage
export const AttachSlot = ({ children }) => children || null
export const TraceSlot = ({ children }) => children || null
export const PreviewSlot = ({ children }) => children || null
export const DeliverySlot = ({ children }) => children || null
export { push as pushWorkbenchDockEntry }
