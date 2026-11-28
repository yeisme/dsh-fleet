export const commands = [{ id: 'view-connections', label: '打开连接管理', view: 'connections' }]
export * from './dock.jsx'
export { ConnectionsView, ConnectionsQuickSheet } from './connections-view.jsx'
export { ConnectionsView as ConnectionsHub } from './connections-view.jsx'
export { MachinesDrawer, BotConnectDrawer } from './legacy-drawers.jsx'
