import * as gitRoutes from './git.js'
import * as filesRoutes from './files.js'
import * as previewRoutes from './preview.js'
import * as ptyRoutes from './pty.js'
import * as terminalRoutes from './terminal.js'
import * as machinesRoutes from './machines.js'
import * as herdrSessionsRoutes from './herdr-sessions.js'
import * as acpRoutes from './acp.js'
import * as acpHistoryRoutes from './acp-history.js'
import * as toolchainRoutes from './toolchain.js'
import * as planetsRoutes from './planets.js'
import * as telemetryRoutes from './telemetry.js'
import * as sessionsRoutes from './sessions.js'
import * as botsRoutes from './bots.js'
import * as notifyRoutes from './notify.js'
import * as blueprintsRoutes from './blueprints.js'
import * as batchRoutes from './batch.js'
import * as miscRoutes from './misc.js'
import * as workspaceSyncRoutes from './workspace-sync.js'
import * as diagnosticsRoutes from './diagnostics.js'
import * as conflictsRoutes from './conflicts.js'
import * as teamsRoutes from './teams.js'
import * as timetravelRoutes from './timetravel.js'
import * as guardsRoutes from './guards.js'
import * as migrationsRoutes from './migrations.js'
import * as viewportsRoutes from './viewports.js'

const MODULES = [
  gitRoutes,
  filesRoutes,
  previewRoutes,
  ptyRoutes,
  terminalRoutes,
  machinesRoutes,
  herdrSessionsRoutes,
  acpRoutes,
  acpHistoryRoutes,
  toolchainRoutes,
  sessionsRoutes,
  botsRoutes,
  notifyRoutes,
  blueprintsRoutes,
  batchRoutes,
  miscRoutes,
  workspaceSyncRoutes,
  diagnosticsRoutes,
  conflictsRoutes,
  teamsRoutes,
  timetravelRoutes,
  guardsRoutes,
  migrationsRoutes,
  viewportsRoutes,
]

export function collectApiRoutes(deps = {}) {
  const out = []
  for (const mod of MODULES) {
    if (typeof mod.registerRoutes === 'function') {
      const list = mod.registerRoutes(deps)
      if (Array.isArray(list)) out.push(...list)
    }
  }
  return out
}
