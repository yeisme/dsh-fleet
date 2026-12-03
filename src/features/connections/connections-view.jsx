import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useResource } from '../../state/hooks.js'
import { IconRadio, IconServer, IconSlidersHorizontal, IconTile } from '../../ui/primitives/icons.jsx'
import {
  findBridgeSessionIdByPaneId,
  refreshBridgeBindings,
  requestBridgeOpenSession,
  spawnBridgedSession,
} from '../../bridge/fleet-bridge-store.js'
import { connectionClient, unwrapItems } from './api.js'
import { CONNECTION_SECTIONS, errorText, hasClientMethod, normalizeExtraSections, normalizeSection, normalizeTools, resourceState } from './model.js'
import { summarizeLocalDaemon } from './nodes-model.js'
import { countWorkspaces, normalizeCatalogPayload } from './workspace-model.js'
import { NodesSection } from './sections/nodes/index.jsx'
import { WorkspaceSyncSection } from './sections/workspace-sync/index.jsx'
import { AcpSection } from './sections/acp/index.jsx'
import { ToolchainSection } from './sections/toolchain/index.jsx'
import { InlineError } from './ui.jsx'

const SECTION_ICON_META = {
  nodes: { icon: IconServer, tone: 'blue' },
  acp: { icon: IconRadio, tone: 'teal' },
  'workspace-sync': { icon: IconSlidersHorizontal, tone: 'blue' },
  toolchain: { icon: IconSlidersHorizontal, tone: 'amber' },
}

const EMPTY_LIST = Object.freeze([])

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

/** 追加分区的 render() 同步抛错时只影响这一个分区，其余分区和侧栏保持可用。 */
function renderExtraSection(extra) {
  try {
    return extra.render()
  } catch (caught) {
    return <InlineError message={`「${extra.title}」加载失败：${errorText(caught?.message ?? caught, '渲染异常')}`} attr="data-connections-extra-error" />
  }
}

/**
 * 节点与引擎：四个分区依次是 节点 / ACP 引擎 / 工作区与标签 / 工具链与蓝图。
 * 每个分区都有自己的骨架、空态和内联错误；结果与错误显示在触发它的分区里，不再另设全局横幅。
 *
 * extraSections：调用方追加的分区 [{ id, title, icon?, badge?, render }]，排在内置分区之后，
 * 样式与内置分区一致；只有被选中时才调用 render()。initialSection 可以是内置分区或追加分区的 id，用来深链。
 */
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
  initialSection = 'nodes',
  extraSections = null,
}) {
  const client = useMemo(() => connectionClient({ transport, baseUrl }), [transport, baseUrl])
  const extras = useMemo(() => normalizeExtraSections(extraSections), [extraSections])
  const extraIds = useMemo(() => extras.map((item) => item.id), [extras])
  const [section, setSection] = useState(() => normalizeSection(initialSection, 'nodes', extraIds))
  // 页面已经挂载后，调用方再改 initialSection（例如从别处深链到「诊断与用量」）也要跟着切过去。
  const seenInitial = useRef(initialSection)
  useEffect(() => {
    if (seenInitial.current === initialSection) return
    seenInitial.current = initialSection
    setSection(normalizeSection(initialSection, 'nodes', extraIds))
  }, [initialSection, extraIds])
  // 当前选中的追加分区被调用方移除时，回到第一个内置分区。
  const activeExtra = extras.find((item) => item.id === section) ?? null
  const activeBuiltin = CONNECTION_SECTIONS.some((item) => item.id === section)
  const current = activeExtra || activeBuiltin ? section : 'nodes'
  // 正在看的分区 5 秒刷新一次，其余分区只为侧栏角标保持 30 秒一次的低频刷新。
  const cadence = (id, ms = 5000) => (current === id ? ms : 30000)

  const machineResource = useResource(
    () => (onRefreshMachines ? onRefreshMachines({ refresh: false }) : client.machines.getMachines({ refresh: false })),
    { refreshMs: cadence('nodes'), initialData: machines ? { ok: true, machines } : null },
  )
  const syncResource = useResource(() => client.workspaceSync.getPrefs(), { refreshMs: cadence('workspace-sync'), initialData: { ok: true, prefs: null } })
  const bindingsResource = useResource(() => client.workspaceSync.getBindings(), { refreshMs: cadence('workspace-sync', 8000), initialData: null })
  const acpResource = useResource(() => client.acp.listAcp(), { refreshMs: cadence('acp'), initialData: { ok: true, enabled: true, sessions: [], persisted: [], presets: [], available: [] } })
  const toolResource = useResource(() => client.cicd.getCiCdTools({ refresh: false }), { initialData: null })
  const blueprintSupport = useMemo(() => ({
    list: hasClientMethod(client, 'blueprints', 'getBlueprints'),
    apply: hasClientMethod(client, 'blueprints', 'applyBlueprint'),
  }), [client])
  const blueprintResource = useResource(
    () => (blueprintSupport.list ? client.blueprints.getBlueprints() : Promise.resolve({ ok: true, blueprints: [] })),
    { initialData: null },
  )

  const capabilities = state?.capabilities || {}
  const defaultWorkspaceCwd = useMemo(() => pickDefaultWorkspaceCwd(state, syncResource.data?.prefs), [state, syncResource.data?.prefs])

  // 节点：/machines 返回 machines 数组；宿主页面自己维护的列表（machines prop）作为没有读到数据时的来源。
  const machineData = machineResource.data
  const machineList = useMemo(() => {
    if (machineData && Array.isArray(machineData.machines)) return machineData.machines
    return Array.isArray(machines) ? machines : EMPTY_LIST
  }, [machineData, machines])
  const machineStatus = resourceState(machineResource)
  const daemon = useMemo(() => summarizeLocalDaemon(state), [state])

  const canRefreshNodes = Boolean(onRefreshMachines) || hasClientMethod(client, 'machines', 'getMachines')
  const refreshNodes = useCallback(async ({ probe = false } = {}) => {
    if (!probe) {
      await machineResource.refresh()
      return undefined
    }
    const res = onRefreshMachines ? await onRefreshMachines({ refresh: true }) : await client.machines.getMachines({ refresh: true })
    void machineResource.refresh()
    return res && typeof res === 'object' ? res : undefined
  }, [client, machineResource.refresh, onRefreshMachines])

  const catalogData = useMemo(() => normalizeCatalogPayload(bindingsResource.data), [bindingsResource.data])
  const catalogStatus = resourceState(bindingsResource)
  const acpStatus = resourceState(acpResource)
  const toolStatus = resourceState(toolResource)
  const blueprintStatus = resourceState(blueprintResource)
  const tools = useMemo(() => normalizeTools(toolResource.data), [toolResource.data])
  const acpSessions = unwrapItems(acpResource.data, ['sessions'])

  const sectionCount = {
    nodes: machineList.length,
    acp: acpSessions.length,
    'workspace-sync': countWorkspaces(catalogData, syncResource.data?.prefs),
    toolchain: tools.length,
  }

  const handleCleanupWorkspaces = async () => {
    if (typeof client?.workspaceSync?.cleanupWorkspaces !== 'function') {
      return { ok: false, reason: 'unsupported', message: '工作区清理接口暂不可用' }
    }
    const res = await client.workspaceSync.cleanupWorkspaces()
    if (res && res.ok !== false) {
      void syncResource.refresh()
      void bindingsResource.refresh()
      void refreshBridgeBindings({ reconcile: false })
    }
    return res
  }

  const handleConnectAcp = async (payload) => {
    const result = await spawnBridgedSession({ ...payload, engine: 'acp' }, { client })
    if (result && result.ok !== false) void acpResource.refresh()
    return result
  }

  const handleToggleAcp = async (enabled) => {
    const res = await client.acp.connectAcp({ enabled, confirm: true })
    void acpResource.refresh()
    return res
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

  const handleProbeToolchain = async (payload) => {
    const res = hasClientMethod(client, 'cicd', 'probeToolchain')
      ? await client.cicd.probeToolchain(payload)
      : await client.cicd.getCiCdTools({ refresh: true })
    if (!res || res.ok !== false) void toolResource.refresh()
    return res
  }

  const handleApplyBlueprint = async (payload) => {
    const res = await client.blueprints.applyBlueprint({ ...payload, confirm: true })
    if (res && res.ok !== false) void blueprintResource.refresh()
    return res
  }

  return <div className={'connections-hub ' + (compact ? 'connections-hub--compact' : '')} data-connections-hub="2.0" data-fleet-view="nodes">
    <aside className="connections-sidebar" aria-label="节点与引擎分区">
      <div className="connections-sidebar-title">
        <div className="connections-sidebar-brand"><IconTile icon={IconSlidersHorizontal} tone="blue" size={26} /><strong>节点与引擎</strong></div>
      </div>
      {CONNECTION_SECTIONS.map((item) => {
        const meta = SECTION_ICON_META[item.id] || { icon: IconSlidersHorizontal, tone: 'slate' }
        const active = current === item.id
        return (
          <button
            key={item.id}
            type="button"
            className={'connections-sidebar-item' + (active ? ' connections-sidebar-item--active' : '')}
            data-connections-section={item.id}
            aria-current={active ? 'page' : undefined}
            onClick={() => setSection(item.id)}
          >
            <IconTile icon={meta.icon} tone={active ? meta.tone : 'slate'} size={22} />
            <span className="connections-sidebar-label">{item.label}</span>
            <b>{sectionCount[item.id] || 0}</b>
          </button>
        )
      })}
      {extras.map((item) => {
        const active = current === item.id
        return (
          <button
            key={item.id}
            type="button"
            className={'connections-sidebar-item' + (active ? ' connections-sidebar-item--active' : '')}
            data-connections-section={item.id}
            data-connections-extra="true"
            aria-current={active ? 'page' : undefined}
            onClick={() => setSection(item.id)}
          >
            <IconTile icon={item.icon || IconSlidersHorizontal} tone={active ? 'blue' : 'slate'} size={22} />
            <span className="connections-sidebar-label">{item.title}</span>
            {item.badge !== null ? <b>{item.badge}</b> : null}
          </button>
        )
      })}
    </aside>
    <main className="connections-main">
      {current === 'nodes' && (
        <NodesSection
          machines={machineList}
          daemon={daemon}
          loading={machineStatus.loading}
          error={machineStatus.error}
          api={client}
          onRefresh={canRefreshNodes ? refreshNodes : null}
          onReconnect={onReconnectMachine ? (label) => onReconnectMachine(label) : null}
        />
      )}
      {current === 'acp' && (
        <div aria-label="ACP Agent 引擎">
          <AcpSection
            enabled={acpResource.data?.enabled !== false}
            loading={acpStatus.loading}
            error={acpStatus.error}
            sessions={acpSessions}
            persisted={unwrapItems(acpResource.data, ['persisted'])}
            presets={unwrapItems(acpResource.data, ['presets'])}
            available={unwrapItems(acpResource.data, ['available', 'commands', 'cli'])}
            defaultCwd={defaultWorkspaceCwd}
            api={client}
            transport={transport}
            baseUrl={baseUrl}
            onToggle={handleToggleAcp}
            onConnect={handleConnectAcp}
            onSelectPane={onSelectPane}
            onOpenSession={handleOpenAcpSession}
            onRefresh={() => { void acpResource.refresh(); void refreshBridgeBindings({ reconcile: false }) }}
          />
        </div>
      )}
      {current === 'workspace-sync' && (
        <div aria-label="工作区与标签">
          <WorkspaceSyncSection
            prefs={syncResource.data?.prefs}
            catalog={bindingsResource.data ?? null}
            catalogLoading={catalogStatus.loading}
            catalogError={catalogStatus.error}
            onReloadCatalog={() => bindingsResource.refresh()}
            api={client}
            transport={transport}
            baseUrl={baseUrl}
            onLoad={() => syncResource.refresh()}
            onSave={(prefs) => client.workspaceSync.savePrefs(prefs).then((res) => { void syncResource.refresh(); return res })}
            onUnhide={(item) => client.workspaceSync.unhideItem(item).then(() => { void syncResource.refresh(); void bindingsResource.refresh() })}
            onCleanup={handleCleanupWorkspaces}
          />
        </div>
      )}
      {current === 'toolchain' && (
        <ToolchainSection
          tools={tools}
          capabilities={capabilities}
          blueprints={blueprintSupport.apply ? unwrapItems(blueprintResource.data, ['blueprints']) : EMPTY_LIST}
          loading={toolStatus.loading}
          error={toolStatus.error}
          blueprintError={blueprintSupport.apply ? blueprintStatus.error : null}
          blueprintSupport={blueprintSupport}
          onRetry={() => { void toolResource.refresh(); void blueprintResource.refresh() }}
          onProbe={handleProbeToolchain}
          onApply={handleApplyBlueprint}
        />
      )}
      {activeExtra && (
        <div className="connections-extra" data-connections-extra-content={activeExtra.id}>{renderExtraSection(activeExtra)}</div>
      )}
    </main>
  </div>
}

export function ConnectionsQuickSheet({ section = 'nodes', ...props }) {
  const normalizedSection = normalizeSection(section, 'nodes', normalizeExtraSections(props.extraSections).map((item) => item.id))
  return <div className="connections-quick-sheet" data-section={normalizedSection}><ConnectionsView {...props} compact initialSection={normalizedSection} onRegister={props.onRegister} /></div>
}
