import React, { useMemo, useState } from 'react'
import { useResource } from '../../state/hooks.js'
import { IconBot, IconRadio, IconSlidersHorizontal, IconTerminalSquare, IconTile } from '../../ui/primitives/icons.jsx'
import {
  findBridgeSessionIdByPaneId,
  refreshBridgeBindings,
  requestBridgeOpenSession,
  spawnBridgedSession,
} from '../../bridge/fleet-bridge-store.js'
import { connectionClient, unwrapItems } from './api.js'
import { CONNECTION_SECTIONS } from './model.js'
import { WorkspaceSyncSection, extractCleanupCounts } from './sections/workspace-sync/index.jsx'
import { HerdrSection } from './sections/herdr/index.jsx'
import { AcpSection } from './sections/acp/index.jsx'
import { BotsSection } from './sections/bots/index.jsx'
import { ToolchainSection } from './sections/toolchain/index.jsx'

const SECTION_ICON_META = {
  'workspace-sync': { icon: IconSlidersHorizontal, tone: 'blue' },
  acp: { icon: IconRadio, tone: 'teal' },
  herdr: { icon: IconTerminalSquare, tone: 'blue' },
  bots: { icon: IconBot, tone: 'emerald' },
  toolchain: { icon: IconSlidersHorizontal, tone: 'amber' },
}
function actionResult(result) { return result && typeof result.then === 'function' ? result : Promise.resolve(result) }

function isUsableWorkspacePath(value) {
  const clean = typeof value === 'string' ? value.trim().replace(/\/+$/, '') : ''
  if (!clean.startsWith('/')) return false
  const segs = clean.split('/').filter(Boolean)
  if (segs.length < 3) return false
  if (segs[0] === 'tmp' || (segs[0] === 'private' && segs[1] === 'tmp')) return false
  return true
}

function pickDefaultWorkspaceCwd(state, prefs) {
  for (const ws of Array.isArray(state?.workspaces) ? state.workspaces : []) {
    const candidate = ws?.path || ws?.cwd || ws?.root || ''
    if (isUsableWorkspacePath(candidate)) return String(candidate).trim()
  }
  for (const pane of Array.isArray(state?.panes) ? state.panes : []) {
    const candidate = pane?.cwd || pane?.workspacePath || ''
    if (isUsableWorkspacePath(candidate)) return String(candidate).trim()
  }
  for (const entry of Array.isArray(prefs?.includedWorkspaces) ? prefs.includedWorkspaces : []) {
    if (isUsableWorkspacePath(entry)) return String(entry).trim()
  }
  return ''
}

export function ConnectionsView({
  state = null,
  machines = null,
  bots = null,
  transport = null,
  baseUrl = '',
  compact = false,
  policy = 'all',
  onRefreshMachines = null,
  onRegister = null,
  onReconnectMachine = null,
  onOpenFleet = null,
  onOpenSession = null,
  onSelectPane = null,
  initialSection = 'workspace-sync',
}) {
  const client = useMemo(() => connectionClient({ transport, baseUrl }), [transport, baseUrl])
  const [section, setSection] = useState(initialSection === 'ssh' ? 'herdr' : initialSection)
  const [feedback, setFeedback] = useState(null)
  const machineResource = useResource(() => onRefreshMachines ? onRefreshMachines({ refresh: false }) : client.machines.getMachines({ refresh: false }), { refreshMs: 5000, initialData: machines ? { ok: true, machines } : null })
  const syncResource = useResource(() => client.workspaceSync.getPrefs(), { refreshMs: 5000, initialData: { ok: true, prefs: null } })
  const acpResource = useResource(() => client.acp.listAcp(), { refreshMs: 5000, initialData: { ok: true, enabled: true, sessions: [], persisted: [], presets: [], available: [] } })
  const botResource = useResource(() => client.bots.listBots(), { refreshMs: 5000, initialData: bots ? { ok: true, bots } : null })
  const toolResource = useResource(() => client.cicd.getCiCdTools({ refresh: false }), { initialData: null })
  const blueprintResource = useResource(() => client.blueprints.getBlueprints(), { initialData: null })
  const machineList = Array.isArray(machines) ? machines : unwrapItems(machineResource.data, ['machines'])
  const botList = Array.isArray(bots) ? bots : unwrapItems(botResource.data, ['bots'])
  const health = state?.health || {}
  const capabilities = state?.capabilities || {}
  const defaultWorkspaceCwd = useMemo(() => pickDefaultWorkspaceCwd(state, syncResource.data?.prefs), [state, syncResource.data?.prefs])
  const fallbackSessions = unwrapItems(machineResource.data, ['sessions']).length ? unwrapItems(machineResource.data, ['sessions']) : (state?.health ? [{ key: 'local:default', label: '本机 default', status: health.connected ? 'ready' : 'offline', version: health.version, protocol: health.protocol, socket: health.socket, workspaceCount: state?.workspaces?.length || 0, paneCount: state?.panes?.length || 0, agentCount: state?.counts?.agents || 0, included: true, capabilities: ['snapshot'] }] : [])
  const sectionCount = { 'workspace-sync': (syncResource.data?.prefs?.hiddenWorkspaces?.length || 0) + (syncResource.data?.prefs?.hiddenSessions?.length || 0), herdr: fallbackSessions.length, acp: unwrapItems(acpResource.data, ['sessions']).length, bots: botList.length, toolchain: unwrapItems(toolResource.data, ['tools']).length }
  const notifyActions = {
    register: (payload) => actionResult(onRegister ? onRegister(payload) : client.bots.registerBot(payload)).then((result) => { setFeedback(result?.ok === false ? result.message || 'Bot 注册失败' : 'Bot 已注册'); return result }),
    saveRule: (payload) => actionResult(client.notify.saveNotifyRule(payload)).then((result) => { setFeedback(result?.ok === false ? result.message || '规则保存失败' : '规则已保存'); return result }),
    test: (payload) => payload?.confirm === true ? actionResult(client.notify.sendTestNotification(payload)).then((result) => { setFeedback(result?.ok === false ? result.message || '测试通知失败' : 'Fleet 测试通知已发送'); return result }) : Promise.resolve({ ok: false, reason: 'confirm-required' }),
  }

  const handleCleanupWorkspaces = async () => {
    if (typeof client?.workspaceSync?.cleanupWorkspaces !== 'function') {
      const res = { ok: false, reason: 'unsupported', message: '工作区清理接口暂不可用' }
      setFeedback(res.message)
      return res
    }
    const res = await client.workspaceSync.cleanupWorkspaces()
    if (!res || res.ok === false) {
      setFeedback(res?.message || res?.reason || '清理工作区失败')
      return res
    }
    const { deletedWorkspaces: deletedWs, archivedSessions: archivedSess } = extractCleanupCounts(res)
    setFeedback(`已清理 ${deletedWs} 个空工作区，归档 ${archivedSess} 个失效会话`)
    void syncResource.refresh()
    void refreshBridgeBindings({ reconcile: false })
    return res
  }

  const handleConnectAcp = async (payload) => {
    const result = await spawnBridgedSession({ ...payload, engine: 'acp' }, { client })
    if (!result || result.ok === false) {
      setFeedback(result?.message || result?.reason || 'ACP 连接失败')
      return result
    }
    setFeedback('ACP 会话已启动')
    void acpResource.refresh()
    return result
  }

  const handleOpenAcpSession = (target, result) => {
    if (typeof onOpenSession === 'function') {
      onOpenSession(target, result)
      return
    }
    const directId = result?.sessionId || result?.binding?.sessionId || target?.sessionId || ''
    const paneCandidate = result?.paneId || target?.paneId || target?.id || ''
    const resolvedBridgeId = directId && directId.startsWith('fleet-')
      ? directId
      : (findBridgeSessionIdByPaneId(paneCandidate || directId) || (directId.startsWith('fleet-') ? directId : ''))
    if (resolvedBridgeId && requestBridgeOpenSession(resolvedBridgeId)) {
      return
    }
    if (typeof onOpenFleet === 'function') {
      onOpenFleet(paneCandidate || resolvedBridgeId || '')
    }
  }

  return <div className={'connections-hub ' + (compact ? 'connections-hub--compact' : '')} data-connections-hub="2.0">
    <aside className="connections-sidebar" aria-label="引擎与同步分区"><div className="connections-sidebar-title"><div className="connections-sidebar-brand"><IconTile icon={IconSlidersHorizontal} tone="blue" size={26} /><strong>引擎与同步</strong></div></div>
      {CONNECTION_SECTIONS.map((item) => { const meta = SECTION_ICON_META[item.id] || { icon: IconSlidersHorizontal, tone: 'slate' }; const active = section === item.id; return <button key={item.id} type="button" className={'connections-sidebar-item' + (active ? ' connections-sidebar-item--active' : '')} onClick={() => setSection(item.id)}><IconTile icon={meta.icon} tone={active ? meta.tone : 'slate'} size={22} /><span className="connections-sidebar-label">{item.label}</span><b>{sectionCount[item.id] || 0}</b></button> })}
    </aside>
    <main className="connections-main">{feedback && <div className="connections-feedback" role="status">{feedback}</div>}
      {section === 'workspace-sync' && <div aria-label="工作区同步与隐藏"><WorkspaceSyncSection prefs={syncResource.data?.prefs} api={client} transport={transport} baseUrl={baseUrl} onLoad={() => syncResource.refresh()} onSave={(prefs) => client.workspaceSync.savePrefs(prefs).then(() => syncResource.refresh())} onUnhide={(item) => client.workspaceSync.unhideItem(item).then(() => syncResource.refresh())} onCleanup={handleCleanupWorkspaces} /></div>}
      {section === 'herdr' && <HerdrSection sessions={fallbackSessions} onAction={(action, session) => actionResult(action === 'reconnect' ? (onReconnectMachine ? onReconnectMachine(session.key) : client.machines.reconnectMachine({ label: session.key, confirm: true })) : client.machines.setHerdrSessionIncluded({ key: session.key, included: action === 'include', confirm: true }))} />}
      {section === 'acp' && <div aria-label="ACP Agent 引擎"><AcpSection enabled={acpResource.data?.enabled !== false} sessions={unwrapItems(acpResource.data, ['sessions'])} persisted={unwrapItems(acpResource.data, ['persisted'])} presets={unwrapItems(acpResource.data, ['presets'])} available={unwrapItems(acpResource.data, ['available', 'commands', 'cli'])} defaultCwd={defaultWorkspaceCwd} api={client} transport={transport} baseUrl={baseUrl} onToggle={(enabled) => client.acp.connectAcp({ enabled, confirm: true })} onConnect={handleConnectAcp} onSelectPane={onSelectPane} onOpenSession={handleOpenAcpSession} onRefresh={() => { void acpResource.refresh(); void refreshBridgeBindings({ reconcile: false }) }} /></div>}
      {section === 'bots' && <BotsSection bots={botList} onRegister={notifyActions.register} onSaveRule={notifyActions.saveRule} onTestNotification={notifyActions.test} />}
      {section === 'toolchain' && <ToolchainSection tools={unwrapItems(toolResource.data, ['tools'])} capabilities={capabilities} blueprints={unwrapItems(blueprintResource.data, ['blueprints'])} onProbe={(payload) => client.cicd.probeToolchain(payload).then(() => toolResource.refresh())} onApply={(payload) => payload?.dryRun ? setFeedback('蓝图预演已生成，请确认后应用') : client.blueprints.applyBlueprint({ ...payload, confirm: true })} />}
    </main>
  </div>
}

export function ConnectionsQuickSheet({ section = 'workspace-sync', ...props }) { const normalizedSection = section === 'ssh' ? 'herdr' : section; return <div className="connections-quick-sheet" data-section={normalizedSection}><ConnectionsView {...props} compact initialSection={normalizedSection} onRegister={props.onRegister} /></div> }
