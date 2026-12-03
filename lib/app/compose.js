/** Fleet composition root. Keeps the host legacy thread registration independent. */
import { fleetDataPath } from '../core/fleet-paths.js'
import { discoverSocket } from '../../lib/herdr/discover.js'
import { MachineRegistry } from '../../lib/herdr/machines.js'
import { HerdrClient } from '../../lib/herdr/protocol.js'
import { HerdrState } from '../../lib/herdr/state.js'
import { FleetStore } from '../../lib/fleet/store.js'
import { FleetService } from '../../lib/fleet/service.js'
import { createBotCommand } from '../../lib/fleet/spawn.js'
import { ProviderRegistry } from '../../lib/fleet/providers/registry.js'
import { ExternalBotProvider } from '../../lib/fleet/providers/external-bots.js'
import { RemoteHerdrManager } from '../../lib/fleet/providers/remote-herdr.js'
import { DshNativeProvider } from '../../lib/fleet/providers/dsh-native.js'
import { installBotRoutes } from '../../lib/fleet/bots-http.js'
import { installMachineRoutes } from '../../lib/fleet/machines-http.js'
import { CacheHub } from '../../lib/core/cache-hub.js'
import { ProcessScheduler } from '../../lib/core/process-scheduler.js'
import { PaneMetricsEngine } from '../../lib/fleet/pane-metrics.js'
import { TerminalBridge } from '../../lib/fleet/terminal-bridge.js'
import { PaneNameStore, SessionBriefEngine } from '../../lib/fleet/session-brief.js'
import { PtyBridge } from '../../lib/fleet/pty-bridge.js'
import {
  inspectBlame,
  inspectFileContext,
  inspectGit,
  inspectHistory,
  runGitAction,
} from '../../lib/fleet/git-inspector.js'
import {
  listDirectoryTree,
  readFilePreview,
  resolveFileTarget,
} from '../../lib/fleet/file-preview.js'
import { FleetTelemetry } from '../../lib/fleet/telemetry.js'
import { createTelemetryStore } from '../../lib/memory/telemetry-store.js'
import { installV2Routes } from '../../lib/fleet/v2-http.js'
import { installFleetRoutes } from '../../lib/http.js'
import { createDataPlaneModule } from './modules/data-plane.js'
import { createMemoryModule } from './modules/memory.js'
import { createPlanetsModule } from './modules/planets.js'
import { createAcpModule } from './modules/acp.js'
import { createTeamsModule } from './modules/teams.js'
import { createTimeTravelModule } from './modules/timetravel.js'
import { createGuardEngine } from '../fleet/guard-engine.js'
import { createHandoffEngine } from '../fleet/handoff-engine.js'
import { SshMux } from '../../lib/data-plane/ssh-mux.js'
import { RemoteCache } from '../../lib/data-plane/remote-cache.js'
import { attachDshWorkspaceSync } from '../../lib/bridge/dsh-workspace-sync.js'
import { createAcpHistoryImporter } from '../../lib/bridge/acp-history-import.js'
import { createViewportManager } from '../../lib/fleet/viewports.js'

const ALLOWED_HERDR_AGENT_KINDS = new Set(['claude', 'codex', 'agy'])

function normalizeAcpSyncId(entry) {
  return String(entry?.id ?? entry?.paneId ?? entry?.sessionId ?? '').trim().replace(/^acp:/i, '')
}

export function normalizeHerdrAgentKind(value) {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return ALLOWED_HERDR_AGENT_KINDS.has(normalized) ? normalized : 'codex'
}

export function mergeAcpSessionsForWorkspaceSync(active = [], persisted = []) {
  const seen = new Set()
  const merged = []
  for (const entry of Array.isArray(active) ? active : []) {
    if (!entry || typeof entry !== 'object') continue
    const normId = normalizeAcpSyncId(entry)
    if (!normId || seen.has(normId)) continue
    seen.add(normId)
    merged.push({ ...entry, running: true })
  }
  for (const entry of Array.isArray(persisted) ? persisted : []) {
    if (!entry || typeof entry !== 'object') continue
    const normId = normalizeAcpSyncId(entry)
    if (!normId || seen.has(normId)) continue
    seen.add(normId)
    merged.push({
      ...entry,
      running: false,
      status: 'stopped',
      lastActivityAt: entry.updatedAt ?? entry.createdAt ?? null,
    })
  }
  return merged
}

export function composeFleet(ctx) {
  // The Fleet routes are additive: a machine with no herdr still gets the thread routes above, and the Fleet page
  // reports the missing connection honestly. A failure to build the host is logged, never thrown at the host.
  try {
    const { socketPath } = discoverSocket()
    const fleetClient = new HerdrClient({ socketPath })
    const fleetState = new HerdrState(fleetClient, { session: process.env.HERDR_SESSION ?? null })
    const fleetStore = new FleetStore({ file: fleetDataPath('store.json') })
    // V26: every write verb that reaches `/act` is also an audit row (memory store is created later, so the sink is
    // late-bound). A broken audit sink must never turn a write that happened into an error.
    let auditSink = null
    const fleetLog = (entry) => {
      ctx.logger?.info?.('fleet: act %s pane=%s ok=%s reason=%s ms=%d', entry.verb ?? '-', entry.pane ?? '-', entry.ok, entry.reason ?? '-', entry.ms)
      if (typeof auditSink !== 'function' || typeof entry?.verb !== 'string') return
      try {
        auditSink({
          ts: Date.now(),
          verb: `act:${entry.verb}`,
          pane: typeof entry.pane === 'string' ? entry.pane : null,
          result: entry.ok ? 'ok' : (entry.reason ?? 'failed'),
          ms: Number.isFinite(entry.ms) ? entry.ms : 0,
        })
      } catch { /* see above */ }
    }
    const botProvider = new ExternalBotProvider({
      configPath: fleetDataPath('bots.json'),
      policy: () => ({ write: fleetStore.policy, dshPanes: fleetStore.dshPanes }),
      log: fleetLog,
    })
    const fleetRegistry = new ProviderRegistry()
    fleetRegistry.register(botProvider)
    const dshNativeProvider = new DshNativeProvider({ ctx, logger: ctx.logger })
    fleetRegistry.register(dshNativeProvider)
    const cacheHub = new CacheHub({
      maxEntries: 512,
      maxTotalBytes: 24 * 1024 * 1024,
      maxValueBytes: 512 * 1024,
    })
    const scheduler = new ProcessScheduler()
    const gitInspector = (cwd, opts = {}) => inspectGit(cwd, { cacheHub, scheduler, ...opts })
    const gitBlame = (cwd, file, opts = {}) => inspectBlame(cwd, file, { cacheHub, scheduler, ...opts })
    const gitContext = (cwd, file, range = {}, opts = {}) => inspectFileContext(cwd, file, range, { cacheHub, scheduler, ...opts })
    const gitHistory = (cwd, query = {}, opts = {}) => inspectHistory(cwd, query, { cacheHub, scheduler, ...opts })
    const gitAction = (cwd, spec = {}, opts = {}) => runGitAction(cwd, spec, { cacheHub, scheduler, ...opts })
    const fileResolve = (args = {}) => resolveFileTarget({ cacheHub, scheduler, ...args })
    const filePreview = (args = {}) => readFilePreview({ cacheHub, scheduler, ...args })
    const fileTree = (args = {}) => listDirectoryTree({ cacheHub, scheduler, ...args })

    const metricsEngine = new PaneMetricsEngine({ state: fleetState })
    const paneNameStore = new PaneNameStore({
      configPath: fleetDataPath('pane-names.json'),
    })
    const sessionBriefEngine = new SessionBriefEngine({ state: fleetState, paneNameStore, cacheHub, scheduler })
    const machineRegistry = new MachineRegistry({
      configPath: fleetDataPath('machines.json'),
    })
    const sshMux = new SshMux({ controlDir: fleetDataPath('ssh') })
    sshMux.ensureDir()
    const remoteCache = new RemoteCache()
    const remoteManager = new RemoteHerdrManager({
      machineRegistry,
      providerRegistry: fleetRegistry,
      store: fleetStore,
      policy: () => ({ write: fleetStore.policy, dshPanes: fleetStore.dshPanes }),
      log: fleetLog,
    })
    let subprocessService = null
    try {
      subprocessService = ctx.subprocess ?? null
    } catch {
      subprocessService = null
    }
    const ptyBridge = new PtyBridge({
      subprocess: subprocessService,
      resolveMachine: (label) => remoteManager?.getMachineInfo?.(label) ?? machineRegistry.get(label) ?? null,
      store: fleetStore,
      policy: () => ({ write: fleetStore.policy }),
      logger: ctx.logger,
    })
    const fleetService = new FleetService({
      client: fleetClient,
      state: fleetState,
      store: fleetStore,
      registry: fleetRegistry,
      resolveMachineClient: (label) => remoteManager.resolveMachineClient(label),
      sessionBriefEngine,
      log: fleetLog,
    })
    const terminalBridge = new TerminalBridge({
      client: fleetClient,
      state: fleetState,
      store: fleetStore,
      resolveClient: (paneId) => remoteManager.getClientForPane(paneId),
      log: fleetLog,
    })
    const telemetryStore = createTelemetryStore({
      filePath: fleetDataPath('telemetry-history.json'),
    })
    const fleetTelemetry = new FleetTelemetry({
      service: fleetService,
      metricsEngine,
      machineManager: remoteManager,
      sessionBriefEngine,
      getSessionEvents: (sessionId) => dshNativeProvider.getSessionEvents(sessionId),
      cacheHub,
      scheduler,
      telemetryStore,
    })
    const routeDeps = {
      ctx,
      client: fleetClient,
      state: fleetState,
      store: fleetStore,
      service: fleetService,
      registry: fleetRegistry,
      botProvider,
      dshNative: dshNativeProvider,
      machineRegistry,
      remoteManager,
      metricsEngine,
      paneNameStore,
      sessionBriefEngine,
      ptyBridge,
      terminalBridge,
      telemetry: fleetTelemetry,
      cacheHub,
      scheduler,
      gitInspector,
      filePreview,
      log: fleetLog,
      sshMux,
      remoteCache,
    }
    const dataPlaneModule = createDataPlaneModule(routeDeps)
    const memoryModule = createMemoryModule({ ...routeDeps, file: fleetDataPath('fleet.db') })
    const planetsModule = createPlanetsModule({ ...routeDeps, projectsFile: fleetDataPath('projects.json'), memory: memoryModule, dataPlane: dataPlaneModule })
    const acpModule = createAcpModule({
      ...routeDeps,
      dataPlane: dataPlaneModule,
      registry: fleetRegistry,
      profilesPath: fleetDataPath('acp-agents.json'),
      historyDir: fleetDataPath('acp-sessions'),
      policy: () => ({ write: fleetStore.policy, dshPanes: fleetStore.dshPanes }),
    })
    if (acpModule.provider && !fleetRegistry.get(acpModule.provider.id)) {
      fleetRegistry.register(acpModule.provider)
    }
    routeDeps.dataPlane = dataPlaneModule
    routeDeps.memory = memoryModule
    auditSink = (row) => memoryModule?.store?.recordAudit?.(row)
    routeDeps.planets = planetsModule
    routeDeps.acp = acpModule
    let timeTravelModule = null
    const workspaceSync = attachDshWorkspaceSync(ctx, {
      acpSessions: () => mergeAcpSessionsForWorkspaceSync(
        acpModule.list?.() ?? [],
        acpModule.listPersisted?.() ?? [],
      ),
      acp: acpModule,
      fleetService,
      paneNameStore,
      onBeforeTurn: (info) => timeTravelModule?.createAutoCheckpoint?.(info),
      prefsPath: fleetDataPath('workspace-sync.json'),
      bindingsPath: fleetDataPath('session-bindings.json'),
      historyDir: fleetDataPath('acp-sessions'),
      cacheHub,
      scheduler,
      logger: ctx.logger,
    })
    routeDeps.workspaceSync = workspaceSync
    const acpHistoryImporter = createAcpHistoryImporter({
      dbFile: fleetDataPath('fleet.db'),
      acp: acpModule,
      provider: acpModule.provider,
      bindingStore: workspaceSync.bindingStore ?? null,
      sessions: null,
      workspaceRegistry: null,
      eventMirror: workspaceSync.eventMirror ?? null,
      historyDir: fleetDataPath('acp-sessions'),
      capabilitiesPath: fleetDataPath('acp-capabilities.json'),
    })
    try {
      ctx.inject?.(['sessions'], (scope) => {
        acpHistoryImporter.setHostServices({ sessions: scope?.sessions ?? null })
        return () => acpHistoryImporter.setHostServices({ sessions: null })
      })
    } catch { /* host without sessions service */ }
    try {
      ctx.inject?.(['workspaceRegistry'], (scope) => {
        acpHistoryImporter.setHostServices({ workspaceRegistry: scope?.workspaceRegistry ?? null })
        return () => acpHistoryImporter.setHostServices({ workspaceRegistry: null })
      })
    } catch { /* host without workspaceRegistry service */ }
    routeDeps.acpHistoryImporter = acpHistoryImporter
    const teamsModule = createTeamsModule({
      ...routeDeps,
      acp: acpModule,
      workspaceSync,
      dshNative: dshNativeProvider,
      teamsPath: fleetDataPath('teams.json'),
      logger: ctx.logger,
    })
    routeDeps.teams = teamsModule
    timeTravelModule = createTimeTravelModule({
      ...routeDeps,
      ctx,
      service: fleetService,
      dshNative: dshNativeProvider,
      teams: teamsModule,
      telemetry: fleetTelemetry,
      checkpointsPath: fleetDataPath('checkpoints.json'),
      logger: ctx.logger,
    })
    routeDeps.timetravel = timeTravelModule
    const guardEngine = createGuardEngine({
      guardsPath: fleetDataPath('guards.json'),
      logger: ctx.logger,
    })
    routeDeps.guardEngine = guardEngine
    const handoffEngine = createHandoffEngine({
      timetravel: timeTravelModule,
      sessionBrief: sessionBriefEngine,
      logger: ctx.logger,
    })
    routeDeps.handoffEngine = handoffEngine
    // V26: wire the lease manager with the dependency names its constructor actually reads (V25 passed
    // `sshMux`/`dataPlane`/`remoteManager`, which it ignored: no remote tail, no local diff, no read-only lock).
    // Viewports are read-only streams; every write goes through `/act` (locks, policy, revision re-check, audit),
    // so the lease manager's own action path is explicitly unwired instead of silently reporting success.
    const machineRecord = (machine) => {
      if (typeof machine !== 'string' || machine === '' || machine === 'local') return null
      try {
        return remoteManager?.getMachineInfo?.(machine) ?? machineRegistry.get(machine) ?? null
      } catch {
        return null
      }
    }
    const viewportManager = createViewportManager({
      pool: dataPlaneModule.pool ?? null,
      mux: sshMux,
      ptyBridge,
      localDataPlane: dataPlaneModule.resolver?.local ?? null,
      memory: memoryModule?.store ?? null,
      policy: () => ({ write: fleetStore.policy, dshPanes: fleetStore.dshPanes }),
      isDshPane: (paneId) => fleetStore.dshPanes?.has?.(paneId) === true,
      isMachineReadOnly: (machine) => machineRecord(machine)?.readOnly === true,
      resolveTarget: (machine) => {
        const target = machineRecord(machine)?.target
        return typeof target === 'string' && target !== '' ? target : null
      },
      executeAction: async () => ({
        ok: false,
        status: 501,
        error: 'viewport-action-unwired',
        reason: 'viewport-action-unwired',
        message: 'Viewport writes go through /plugin/fleet/act.',
      }),
      logger: ctx.logger,
    })
    routeDeps.viewports = viewportManager

    installFleetRoutes(ctx, { service: fleetService, routeDeps })
    installBotRoutes(ctx, { provider: botProvider })
    installV2Routes(ctx, {
      terminalBridge,
      ptyBridge,
      gitInspector,
      gitBlame,
      gitContext,
      gitHistory,
      gitAction,
      fileResolve,
      filePreview,
      fileTree,
      resolveMachine: (label) => remoteManager?.getMachineInfo?.(label) ?? machineRegistry.get(label) ?? null,
      telemetry: fleetTelemetry,
      service: fleetService,
      metricsEngine,
      paneNameStore,
      sessionBriefEngine,
      cacheHub,
      scheduler,
      client: fleetClient,
      sshMux,
      remoteCache,
    })
    installMachineRoutes(ctx, { manager: remoteManager })
    try {
      ctx.inject?.(['subprocess'], (sub) => {
        ptyBridge.setSubprocess?.(sub?.subprocess ?? null)
        return () => ptyBridge.setSubprocess?.(null)
      })
    } catch { /* host without subprocess service */ }
    ctx.effect(() => ctx.commands.register(createBotCommand(fleetService)), 'fleet: /bot')
    ctx.effect(() => {
      void fleetRegistry.start().catch((error) => {
        ctx.logger?.warn?.('fleet: registry start failed: %s', String(error?.name ?? 'Error'))
      })
      void Promise.resolve(fleetService.start()).then(() => {
        const timer = setTimeout(() => { void workspaceSync.reconcile() }, 1200)
        timer.unref?.()
      }).catch(() => {})
      void remoteManager.start().catch((error) => {
        ctx.logger?.warn?.('fleet: remote manager start failed: %s', String(error?.name ?? 'Error'))
      })
      return () => {
        viewportManager.dispose()
        acpHistoryImporter.dispose()
        workspaceSync.dispose()
        void timeTravelModule?.dispose?.()
        void teamsModule?.dispose?.()
        dshNativeProvider.dispose()
        cacheHub.clear()
        void acpModule?.dispose?.()
        void planetsModule?.dispose?.()
        void memoryModule?.dispose?.()
        void dataPlaneModule?.dispose?.()
        void ptyBridge.closeAll()
        remoteManager.stopAll()
        fleetTelemetry.stop()
        terminalBridge.stop()
        fleetService.stop()
        botProvider.stop()
        void fleetRegistry.stop().catch(() => {})
        fleetClient.close()
      }
    }, 'fleet: service')
  } catch (error) {
    ctx.logger?.warn?.('fleet: routes not registered: %s', String(error?.message ?? error))
  }
}
