import { registerDockEntry } from '../../ui/context-dock/index.jsx'
import { NodeDetailSheet } from '../../ui/sheets/node-detail-sheet.jsx'
import { BatchPlanSheet } from './batch/batch-plan-sheet.jsx'
import { HostSummarySheet } from './sheets/host-summary-sheet.jsx'

registerDockEntry('node-detail', NodeDetailSheet)
registerDockEntry('batch-plan', BatchPlanSheet)
registerDockEntry('host-summary', HostSummarySheet)

export const commands = [{ id: 'view-topology', label: '打开拓扑结构', view: 'topology' }]
export { TopologyView } from './topology-view.jsx'
export { topologyScope, useTopologyScope, LENSES } from './scope.js'
export { layoutProjects, projectGroups } from './canvas/layout.js'
