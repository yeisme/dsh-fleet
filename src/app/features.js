import { commands as monitorCommands } from '../features/monitor/index.js'
import { commands as topologyCommands } from '../features/topology/index.js'
import { commands as workbenchCommands } from '../features/workbench/index.js'
import { commands as connectionsCommands } from '../features/connections/index.js'
export const features = [
  { id: 'monitor', title: '监控大盘', commands: monitorCommands },
  { id: 'topology', title: '拓扑结构', commands: topologyCommands },
  { id: 'workbench', title: '工作台', commands: workbenchCommands },
  { id: 'connections', title: '连接管理', commands: connectionsCommands },
]
export const commands = features.flatMap((feature) => feature.commands || [])
export function getFeature(id) { return features.find((feature) => feature.id === id) || null }
