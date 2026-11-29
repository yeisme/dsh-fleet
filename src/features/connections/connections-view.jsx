import React, { useMemo, useState } from 'react'
import { useResource } from '../../state/hooks.js'
import {
  IconBot,
  IconRadio,
  IconServer,
  IconSlidersHorizontal,
  IconTerminalSquare,
  IconTile,
} from '../../ui/primitives/icons.jsx'
import { connectionClient, unwrapItems } from './api.js'
import { CONNECTION_SECTIONS, summarizeStatus } from './model.js'
import { HerdrSection } from './sections/herdr/index.jsx'
import { SshSection } from './sections/ssh/index.jsx'
import { AcpSection } from './sections/acp/index.jsx'
import { BotsSection } from './sections/bots/index.jsx'
import { ToolchainSection } from './sections/toolchain/index.jsx'

const SECTION_ICON_META = {
  herdr: { icon: IconTerminalSquare, tone: 'blue' },
  ssh: { icon: IconServer, tone: 'indigo' },
  acp: { icon: IconRadio, tone: 'violet' },
  bots: { icon: IconBot, tone: 'emerald' },
  toolchain: { icon: IconSlidersHorizontal, tone: 'amber' },
}

function actionResult(result) { return result && typeof result.then === 'function' ? result : Promise.resolve(result) }

export function ConnectionsView({ state = null, machines = null, bots = null, transport = null, baseUrl = '', compact = false, policy = 'all', onRefreshMachines = null, onRegister = null, onAddMachine = null, onToggleMachine = null, onReconnectMachine = null, onConnectAllMachines = null, onRemoveMachine = null, initialSection = 'herdr' }) {
  const client = useMemo(() => connectionClient({ transport, baseUrl }), [transport, baseUrl])
  const [section, setSection] = useState(initialSection)
  const [feedback, setFeedback] = useState(null)
  const [diagnose, setDiagnose] = useState(null)
  const machineResource = useResource(() => onRefreshMachines ? onRefreshMachines({ refresh: false }) : client.machines.getMachines({ refresh: false }), { refreshMs: 5000, initialData: machines ? { ok: true, machines } : null })
  const acpResource = useResource(() => client.acp.listAcp(), { refreshMs: 5000, initialData: { ok: true, enabled: false, sessions: [], presets: [] } })
  const botResource = useResource(() => client.bots.listBots(), { refreshMs: 5000, initialData: bots ? { ok: true, bots } : null })
  const toolResource = useResource(() => client.cicd.getCiCdTools({ refresh: false }), { initialData: null })
  const blueprintResource = useResource(() => client.blueprints.getBlueprints(), { initialData: null })
  const machineList = Array.isArray(machines) ? machines : unwrapItems(machineResource.data, ['machines'])
  const botList = Array.isArray(bots) ? bots : unwrapItems(botResource.data, ['bots'])
  const sessions = unwrapItems(machineResource.data, ['sessions'])
  const status = summarizeStatus(machineList)
  const health = state?.health || {}
  const capabilities = state?.capabilities || {}
  const fallbackSessions = sessions.length ? sessions : (state?.health ? [{ key: 'local:default', label: '本机 default', status: health.connected ? 'ready' : 'offline', version: health.version, protocol: health.protocol, socket: health.socket, workspaceCount: state?.workspaces?.length || 0, paneCount: state?.panes?.length || 0, agentCount: state?.counts?.agents || 0, included: true, capabilities: ['snapshot'] }] : [])
  const sectionCount = { herdr: fallbackSessions.length, ssh: machineList.length, acp: unwrapItems(acpResource.data, ['sessions']).length, bots: botList.length, toolchain: unwrapItems(toolResource.data, ['tools']).length }
  const notifyActions = {
    register: (payload) => actionResult(onRegister ? onRegister(payload) : client.bots.registerBot(payload)).then((result) => { setFeedback(result?.ok === false ? result.message || 'Bot 注册失败' : 'Bot 已注册'); return result }),
    saveRule: (payload) => actionResult(client.notify.saveNotifyRule(payload)).then((result) => { setFeedback(result?.ok === false ? result.message || '规则保存失败' : '规则已保存'); return result }),
    test: (payload) => payload?.confirm === true ? actionResult(client.notify.sendTestNotification(payload)).then((result) => { setFeedback(result?.ok === false ? result.message || '测试通知失败' : 'Fleet 测试通知已发送'); return result }) : Promise.resolve({ ok: false, reason: 'confirm-required' }),
  }
  const onMachine = {
    add: (payload) => actionResult(onAddMachine ? onAddMachine(payload) : client.machines.addMachine({ ...payload, confirm: true })).then((result) => { setFeedback(result?.ok === false ? result.message || '添加主机失败' : '主机已添加'); void machineResource.refresh(); return result }),
    toggle: (machine, enabled) => actionResult(onToggleMachine ? onToggleMachine(machine.label || machine.id, { fleetEnabled: enabled, confirm: true }) : client.machines.toggleMachine(machine.label || machine.id, { fleetEnabled: enabled, confirm: true })).then((result) => { void machineResource.refresh(); return result }),
    reconnect: (machine) => actionResult(onReconnectMachine ? onReconnectMachine(machine.label || machine.id) : client.machines.reconnectMachine({ label: machine.label || machine.id, confirm: true })).then((result) => { void machineResource.refresh(); return result }),
    diagnose: (machine) => actionResult(client.machines.diagnoseMachine(machine.label || machine.id, { confirm: true })).then((result) => { setDiagnose(result); return result }),
    resetPool: (machine) => actionResult(client.machines.resetMachinePool({ label: machine.label || machine.id, confirm: true })).then((result) => { void machineResource.refresh(); return result }),
  }
  return (
    <div className={`connections-hub ${compact ? 'connections-hub--compact' : ''}`} data-connections-hub="2.0">
      <aside className="connections-sidebar" aria-label="连接分区">
        <div className="connections-sidebar-title">
          <div className="connections-sidebar-brand">
            <IconTile icon={IconSlidersHorizontal} tone="blue" size={26} />
            <div>
              <span className="connections-eyebrow">SYSTEM SETTINGS</span>
              <strong>连接管理</strong>
            </div>
          </div>
        </div>
        {CONNECTION_SECTIONS.map((item) => {
          const meta = SECTION_ICON_META[item.id] || { icon: IconServer, tone: 'slate' }
          const active = section === item.id
          return (
            <button
              key={item.id}
              type="button"
              className={`connections-sidebar-item${active ? ' connections-sidebar-item--active' : ''}`}
              onClick={() => setSection(item.id)}
            >
              <IconTile icon={meta.icon} tone={active ? meta.tone : 'slate'} size={22} />
              <span className="connections-sidebar-label">{item.label}</span>
              <b className={item.id === 'ssh' && status.offline > 0 ? 'connections-sidebar-badge--warn' : ''}>
                {item.id === 'ssh' && status.offline > 0 ? `${sectionCount[item.id]} · ${status.offline} 离线` : sectionCount[item.id]}
              </b>
            </button>
          )
        })}
      </aside>
      <main className="connections-main">
        {feedback && <div className="connections-feedback" role="status">{feedback}</div>}
        {section === 'herdr' && (
          <HerdrSection
            sessions={fallbackSessions}
            onAction={(action, session) => actionResult(action === 'reconnect' ? (onReconnectMachine ? onReconnectMachine(session.key) : client.machines.reconnectMachine({ label: session.key, confirm: true })) : client.machines.setHerdrSessionIncluded({ key: session.key, included: action === 'include', confirm: true }))}
          />
        )}
        {section === 'ssh' && (
          <SshSection
            machines={machineList}
            onAdd={onMachine.add}
            onToggle={onMachine.toggle}
            onReconnect={onMachine.reconnect}
            onDiagnose={onMachine.diagnose}
            onResetPool={onMachine.resetPool}
            policy={policy}
            diagnose={diagnose}
          />
        )}
        {section === 'acp' && (
          <AcpSection
            enabled={acpResource.data?.enabled === true}
            sessions={unwrapItems(acpResource.data, ['sessions'])}
            presets={unwrapItems(acpResource.data, ['presets'])}
            onToggle={(enabled) => client.acp.connectAcp({ enabled, confirm: true })}
            onConnect={(payload) => client.acp.connectAcp(payload).then((result) => setFeedback(result?.ok === false ? result.message || 'ACP 连接失败' : 'ACP 已连接'))}
          />
        )}
        {section === 'bots' && (
          <BotsSection
            bots={botList}
            onRegister={notifyActions.register}
            onSaveRule={notifyActions.saveRule}
            onTestNotification={notifyActions.test}
          />
        )}
        {section === 'toolchain' && (
          <ToolchainSection
            tools={unwrapItems(toolResource.data, ['tools'])}
            capabilities={capabilities}
            blueprints={unwrapItems(blueprintResource.data, ['blueprints'])}
            onProbe={(payload) => client.cicd.probeToolchain(payload).then(() => toolResource.refresh())}
            onApply={(payload) => payload?.dryRun ? setFeedback('蓝图预演已生成，请确认后应用') : client.blueprints.applyBlueprint({ ...payload, confirm: true })}
          />
        )}
      </main>
    </div>
  )
}

export function ConnectionsQuickSheet({ section = 'ssh', ...props }) { return <div className="connections-quick-sheet" data-section={section}><ConnectionsView {...props} compact initialSection={section} onRegister={props.onRegister} /></div> }
