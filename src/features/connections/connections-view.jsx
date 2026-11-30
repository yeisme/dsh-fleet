import React, { useMemo, useState } from 'react'
import { useResource } from '../../state/hooks.js'
import { IconBot, IconRadio, IconSlidersHorizontal, IconTerminalSquare, IconTile } from '../../ui/primitives/icons.jsx'
import { connectionClient, unwrapItems } from './api.js'
import { CONNECTION_SECTIONS } from './model.js'
import { WorkspaceSyncSection } from './sections/workspace-sync/index.jsx'
import { HerdrSection } from './sections/herdr/index.jsx'
import { AcpSection } from './sections/acp/index.jsx'
import { BotsSection } from './sections/bots/index.jsx'
import { ToolchainSection } from './sections/toolchain/index.jsx'

const SECTION_ICON_META = {
  'workspace-sync': { icon: IconSlidersHorizontal, tone: 'blue' },
  acp: { icon: IconRadio, tone: 'violet' },
  herdr: { icon: IconTerminalSquare, tone: 'blue' },
  bots: { icon: IconBot, tone: 'emerald' },
  toolchain: { icon: IconSlidersHorizontal, tone: 'amber' },
}
function actionResult(result) { return result && typeof result.then === 'function' ? result : Promise.resolve(result) }

export function ConnectionsView({ state = null, machines = null, bots = null, transport = null, baseUrl = '', compact = false, policy = 'all', onRefreshMachines = null, onRegister = null, onReconnectMachine = null, initialSection = 'workspace-sync' }) {
  const client = useMemo(() => connectionClient({ transport, baseUrl }), [transport, baseUrl])
  const [section, setSection] = useState(initialSection === 'ssh' ? 'herdr' : initialSection)
  const [feedback, setFeedback] = useState(null)
  const machineResource = useResource(() => onRefreshMachines ? onRefreshMachines({ refresh: false }) : client.machines.getMachines({ refresh: false }), { refreshMs: 5000, initialData: machines ? { ok: true, machines } : null })
  const syncResource = useResource(() => client.workspaceSync.getPrefs(), { refreshMs: 5000, initialData: { ok: true, prefs: null } })
  const acpResource = useResource(() => client.acp.listAcp(), { refreshMs: 5000, initialData: { ok: true, enabled: true, sessions: [], presets: [], available: [] } })
  const botResource = useResource(() => client.bots.listBots(), { refreshMs: 5000, initialData: bots ? { ok: true, bots } : null })
  const toolResource = useResource(() => client.cicd.getCiCdTools({ refresh: false }), { initialData: null })
  const blueprintResource = useResource(() => client.blueprints.getBlueprints(), { initialData: null })
  const machineList = Array.isArray(machines) ? machines : unwrapItems(machineResource.data, ['machines'])
  const botList = Array.isArray(bots) ? bots : unwrapItems(botResource.data, ['bots'])
  const health = state?.health || {}
  const capabilities = state?.capabilities || {}
  const fallbackSessions = unwrapItems(machineResource.data, ['sessions']).length ? unwrapItems(machineResource.data, ['sessions']) : (state?.health ? [{ key: 'local:default', label: '本机 default', status: health.connected ? 'ready' : 'offline', version: health.version, protocol: health.protocol, socket: health.socket, workspaceCount: state?.workspaces?.length || 0, paneCount: state?.panes?.length || 0, agentCount: state?.counts?.agents || 0, included: true, capabilities: ['snapshot'] }] : [])
  const sectionCount = { 'workspace-sync': (syncResource.data?.prefs?.hiddenWorkspaces?.length || 0) + (syncResource.data?.prefs?.hiddenSessions?.length || 0), herdr: fallbackSessions.length, acp: unwrapItems(acpResource.data, ['sessions']).length, bots: botList.length, toolchain: unwrapItems(toolResource.data, ['tools']).length }
  const notifyActions = {
    register: (payload) => actionResult(onRegister ? onRegister(payload) : client.bots.registerBot(payload)).then((result) => { setFeedback(result?.ok === false ? result.message || 'Bot 注册失败' : 'Bot 已注册'); return result }),
    saveRule: (payload) => actionResult(client.notify.saveNotifyRule(payload)).then((result) => { setFeedback(result?.ok === false ? result.message || '规则保存失败' : '规则已保存'); return result }),
    test: (payload) => payload?.confirm === true ? actionResult(client.notify.sendTestNotification(payload)).then((result) => { setFeedback(result?.ok === false ? result.message || '测试通知失败' : 'Fleet 测试通知已发送'); return result }) : Promise.resolve({ ok: false, reason: 'confirm-required' }),
  }
  return <div className={'connections-hub ' + (compact ? 'connections-hub--compact' : '')} data-connections-hub="2.0">
    <aside className="connections-sidebar" aria-label="引擎与同步分区"><div className="connections-sidebar-title"><div className="connections-sidebar-brand"><IconTile icon={IconSlidersHorizontal} tone="blue" size={26} /><div><span className="connections-eyebrow">SYSTEM SETTINGS</span><strong>引擎与同步中心</strong></div></div></div>
      {CONNECTION_SECTIONS.map((item) => { const meta = SECTION_ICON_META[item.id] || { icon: IconSlidersHorizontal, tone: 'slate' }; const active = section === item.id; return <button key={item.id} type="button" className={'connections-sidebar-item' + (active ? ' connections-sidebar-item--active' : '')} onClick={() => setSection(item.id)}><IconTile icon={meta.icon} tone={active ? meta.tone : 'slate'} size={22} /><span className="connections-sidebar-label">{item.label}</span><b>{sectionCount[item.id] || 0}</b></button> })}
    </aside>
    <main className="connections-main">{feedback && <div className="connections-feedback" role="status">{feedback}</div>}
      {section === 'workspace-sync' && <div aria-label="工作区同步与隐藏"><WorkspaceSyncSection prefs={syncResource.data?.prefs} onLoad={() => syncResource.refresh()} onSave={(prefs) => client.workspaceSync.savePrefs(prefs).then(() => syncResource.refresh())} onUnhide={(item) => client.workspaceSync.unhideItem(item).then(() => syncResource.refresh())} /></div>}
      {section === 'herdr' && <HerdrSection sessions={fallbackSessions} onAction={(action, session) => actionResult(action === 'reconnect' ? (onReconnectMachine ? onReconnectMachine(session.key) : client.machines.reconnectMachine({ label: session.key, confirm: true })) : client.machines.setHerdrSessionIncluded({ key: session.key, included: action === 'include', confirm: true }))} />}
      {section === 'acp' && <div aria-label="ACP Agent 引擎"><AcpSection enabled={acpResource.data?.enabled !== false} sessions={unwrapItems(acpResource.data, ['sessions'])} presets={unwrapItems(acpResource.data, ['presets'])} available={unwrapItems(acpResource.data, ['available', 'commands', 'cli'])} onToggle={(enabled) => client.acp.connectAcp({ enabled, confirm: true })} onConnect={(payload) => client.acp.connectAcp(payload).then((result) => setFeedback(result?.ok === false ? result.message || 'ACP 连接失败' : 'ACP 已连接'))} /></div>}
      {section === 'bots' && <BotsSection bots={botList} onRegister={notifyActions.register} onSaveRule={notifyActions.saveRule} onTestNotification={notifyActions.test} />}
      {section === 'toolchain' && <ToolchainSection tools={unwrapItems(toolResource.data, ['tools'])} capabilities={capabilities} blueprints={unwrapItems(blueprintResource.data, ['blueprints'])} onProbe={(payload) => client.cicd.probeToolchain(payload).then(() => toolResource.refresh())} onApply={(payload) => payload?.dryRun ? setFeedback('蓝图预演已生成，请确认后应用') : client.blueprints.applyBlueprint({ ...payload, confirm: true })} />}
    </main>
  </div>
}

export function ConnectionsQuickSheet({ section = 'workspace-sync', ...props }) { const normalizedSection = section === 'ssh' ? 'herdr' : section; return <div className="connections-quick-sheet" data-section={normalizedSection}><ConnectionsView {...props} compact initialSection={normalizedSection} onRegister={props.onRegister} /></div> }
