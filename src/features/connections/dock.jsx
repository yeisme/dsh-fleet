import React from 'react'
import { registerDockEntry } from '../../ui/context-dock/registry.js'

function DockCard({ title, id, children }) {
  return <div className="connections-dock-card"><strong>{title}</strong><code>{id || '—'}</code>{children}</div>
}

export function MachineDetailDock({ id }) { return <DockCard title="机器详情" id={id}><span>仅显示连接状态、池状态和对等性。</span></DockCard> }
export function BotDetailDock({ id }) { return <DockCard title="Bot 详情" id={id}><span>凭据状态仅显示 hasSecret。</span></DockCard> }
export function RuleEditorDock({ id }) { return <DockCard title="规则编辑" id={id}><span>通知载荷遵循隐私白名单。</span></DockCard> }
export function AcpSessionDock({ id }) { return <DockCard title="ACP 会话" id={id}><span>能力来自 initialize 返回值。</span></DockCard> }
export function BlueprintDetailDock({ id }) { return <DockCard title="蓝图详情" id={id}><span>应用前需要 dryRun 和确认。</span></DockCard> }

export const dockRegistrations = [
  ['machine-detail', MachineDetailDock],
  ['bot-detail', BotDetailDock],
  ['rule-editor', RuleEditorDock],
  ['acp-session', AcpSessionDock],
  ['blueprint-detail', BlueprintDetailDock],
].map(([type, Component]) => registerDockEntry(type, Component))
