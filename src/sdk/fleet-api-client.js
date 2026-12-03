import { HttpAdapter } from './adapters/http.js'
import { domainMethods } from './domains/_factory.js'
import {
  createAcpDomain,
  createBatchDomain,
  createBlueprintsDomain,
  createBotsDomain,
  createCapabilitiesDomain,
  createCicdDomain,
  createConflictsDomain,
  createDiagnosticsDomain,
  createFilesDomain,
  createGitDomain,
  createGitWorkstationDomain,
  createHandoffDomain,
  createMachinesDomain,
  createNotifyDomain,
  createPanesDomain,
  createPlanetsDomain,
  createPolicyDomain,
  createPreviewDomain,
  createPtyDomain,
  createSessionsDomain,
  createSpawnDomain,
  createStateDomain,
  createStreamDomain,
  createTeamsDomain,
  createTelemetryDomain,
  createTimeTravelDomain,
  createViewportsDomain,
  createWorkspaceSyncDomain,
  createWorktreesDomain,
} from './domains/index.js'

/** Assemble the headless Fleet client from one adapter and stable domain facades. */
export function createFleetApiClient({ adapter = new HttpAdapter() } = {}) {
  return {
    adapter,
    state: createStateDomain(adapter), stream: createStreamDomain(adapter), panes: createPanesDomain(adapter),
    spawn: createSpawnDomain(adapter), policy: createPolicyDomain(adapter), capabilities: createCapabilitiesDomain(adapter),
    planets: createPlanetsDomain(adapter), telemetry: createTelemetryDomain(adapter), diagnostics: createDiagnosticsDomain(adapter),
    worktrees: createWorktreesDomain(adapter), batch: createBatchDomain(adapter), sessions: createSessionsDomain(adapter),
    handoff: createHandoffDomain(adapter), pty: createPtyDomain(adapter), files: createFilesDomain(adapter),
    git: createGitDomain(adapter), gitWorkstation: createGitWorkstationDomain(adapter), preview: createPreviewDomain(adapter),
    machines: createMachinesDomain(adapter), bots: createBotsDomain(adapter),
    acp: {
      ...createAcpDomain(adapter),
      ...domainMethods(adapter, ['setAcpSessionConfig', 'respondAcpElicitation', 'authenticateAcpSession']),
    },
    notify: createNotifyDomain(adapter), cicd: createCicdDomain(adapter), blueprints: createBlueprintsDomain(adapter),
    workspaceSync: createWorkspaceSyncDomain(adapter), conflicts: createConflictsDomain(adapter),
    teams: createTeamsDomain(adapter),
    timetravel: createTimeTravelDomain(adapter),
    viewports: createViewportsDomain(adapter),
  }
}

export { HttpAdapter } from './adapters/http.js'
export { ClientRequestCache, cacheResponse, makeClientCacheKey } from './cache.js'
export { FixtureAdapter, FixtureTransport, SCENARIO_NAMES, TIME_FIELDS, rebaseTimestamps, validateActShape } from './adapters/fixture.js'
