import { derivePlanets } from '../../../shared/contracts/planet-kernel.js'
import { detectConflicts, conflictLinks } from '../../core/conflicts.js'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

function loadProjects(file) { try { const value = JSON.parse(readFileSync(file, 'utf8')); return value && typeof value === 'object' ? value : {} } catch { return {} } }
export function createPlanetsModule(options = {}) {
  const memory = options.memory?.store ?? options.memory
  const projectsFile = options.projectsFile ?? join(homedir(), '.dsh', 'fleet', 'projects.json')
  let aliases = loadProjects(projectsFile)
  const state = () => options.service?.state?.() ?? options.state?.snapshot ?? {}
  const coverage = (panes, engine) => { const all = Array.isArray(panes) ? panes : []; const remote = all.filter(p => p.machine && p.machine !== 'local'); const withMetrics = all.filter(p => p.metrics || p.contextPercent !== undefined || engine?.get?.(p.id)); const remoteWithMetrics = remote.filter(p => p.metrics || p.contextPercent !== undefined || engine?.get?.(p.id)); return { panes: all.length, withMetrics: withMetrics.length, remotePanes: remote.length, remoteWithMetrics: remoteWithMetrics.length } }
  const snapshot = () => { const current = state(); const conflicts = detectConflicts(current.panes, current.now).map(conflict => ({ ...conflict, projectKey: current.panes.find(pane => conflict.paneIds.includes(pane.id))?.workspaceId ?? 'ungrouped' })); const result = derivePlanets(current, { source: 'server', conflicts, coverage: coverage(current.panes, options.metricsEngine), handoffLinks: options.handoffLinks ?? [], capabilities: { ...(memory?.capabilities ?? {}), blueprints: true } }); result.projects = result.projects.map(project => ({ ...project, name: aliases[project.id]?.name ?? project.name, pinned: aliases[project.id]?.pinned === true })); result.links = [...result.links, ...conflictLinks(conflicts)]; return result }
  const history = ({ window = '1h', step = 30 } = {}) => { const now = Date.now(); const duration = window === '24h' ? 86400000 : 3600000; return memory?.projectHistory ? memory.projectHistory({ from: now - duration, to: now, step: Number(step) === 300 ? 300 : 30 }) : [] }
  const telemetry = ({ scope = 'all' } = {}) => { const now = Date.now(); return memory?.telemetry ? memory.telemetry({ scope, from: now - 86400000, to: now, step: 30 }) : [] }
  const saveProjects = () => { mkdirSync(dirname(projectsFile), { recursive: true, mode: 0o700 }); const temp = projectsFile + '.tmp-' + process.pid; writeFileSync(temp, JSON.stringify(aliases)); renameSync(temp, projectsFile) }
  return Object.freeze({ name: 'planets', ...options, snapshot, history, telemetry, coverage, aliases: () => ({ ...aliases }), setAlias(id, value) { aliases[id] = { ...aliases[id], ...value }; saveProjects(); return aliases[id] }, dispose() {} })
}
