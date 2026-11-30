import { HttpAdapter } from './adapters/http.js'
import { createStateDomain } from './domains/state.js'
import { createStreamDomain } from './domains/stream.js'
import { createPanesDomain } from './domains/panes.js'
import { createSpawnDomain } from './domains/spawn.js'
import { createPolicyDomain } from './domains/policy.js'
import { createCapabilitiesDomain } from './domains/capabilities.js'
import { createPlanetsDomain } from './domains/planets.js'
import { createTelemetryDomain } from './domains/telemetry.js'
import { createWorktreesDomain } from './domains/worktrees.js'
import { createBatchDomain } from './domains/batch.js'
import { createSessionsDomain } from './domains/sessions.js'
import { createHandoffDomain } from './domains/handoff.js'
import { createPtyDomain } from './domains/pty.js'
import { createFilesDomain } from './domains/files.js'
import { createGitDomain } from './domains/git.js'
import { createGitWorkstationDomain } from './domains/git-workstation.js'
import { createPreviewDomain } from './domains/preview.js'
import { createMachinesDomain } from './domains/machines.js'
import { createBotsDomain } from './domains/bots.js'
import { createAcpDomain } from './domains/acp.js'
import { createNotifyDomain } from './domains/notify.js'
import { createCicdDomain } from './domains/cicd.js'
import { createBlueprintsDomain } from './domains/blueprints.js'
import { createWorkspaceSyncDomain } from './domains/workspace-sync.js'

/** Assemble the headless Fleet client from one adapter and stable domain facades. */
export function createFleetApiClient({ adapter = new HttpAdapter() } = {}) {
  return {
    adapter,
    state: createStateDomain(adapter), stream: createStreamDomain(adapter), panes: createPanesDomain(adapter),
    spawn: createSpawnDomain(adapter), policy: createPolicyDomain(adapter), capabilities: createCapabilitiesDomain(adapter),
    planets: createPlanetsDomain(adapter), telemetry: createTelemetryDomain(adapter), worktrees: createWorktreesDomain(adapter),
    batch: createBatchDomain(adapter), sessions: createSessionsDomain(adapter), handoff: createHandoffDomain(adapter),
    pty: createPtyDomain(adapter), files: createFilesDomain(adapter), git: createGitDomain(adapter), gitWorkstation: createGitWorkstationDomain(adapter), preview: createPreviewDomain(adapter),
    machines: createMachinesDomain(adapter), bots: createBotsDomain(adapter), acp: createAcpDomain(adapter), notify: createNotifyDomain(adapter),
    cicd: createCicdDomain(adapter), blueprints: createBlueprintsDomain(adapter), workspaceSync: createWorkspaceSyncDomain(adapter),
  }
}

export { HttpAdapter } from './adapters/http.js'
export { FixtureAdapter, FixtureTransport, SCENARIO_NAMES, TIME_FIELDS, rebaseTimestamps, validateActShape } from './adapters/fixture.js'
