import React from 'react'
import { ConnectionsQuickSheet } from './connections-view.jsx'

export function MachinesDrawer({ machines = [], onClose, onRefresh, onToggle, onReconnect, onConnectAll, onAdd, onRemove }) {
  return <div className="connections-legacy-sheet" data-legacy-adapter="machines"><ConnectionsQuickSheet section="ssh" machines={machines} compact onRefreshMachines={onRefresh} onToggleMachine={onToggle} onReconnectMachine={onReconnect} onConnectAllMachines={onConnectAll} onAddMachine={onAdd} onRemoveMachine={onRemove} /><button type="button" className="connections-link" onClick={onClose}>关闭</button></div>
}

export function BotConnectDrawer({ onClose, onRegister }) {
  return <div className="connections-legacy-sheet" data-legacy-adapter="bots"><ConnectionsQuickSheet section="bots" compact onRegister={onRegister} /><button type="button" className="connections-link" onClick={onClose}>关闭</button></div>
}
