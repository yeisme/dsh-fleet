import { LINK_KINDS } from './link-styles.js'
const text = (v, fallback = '') => typeof v === 'string' ? v : fallback
const int = (v, fallback = 0) => Number.isInteger(v) && v >= 0 ? v : fallback
function hash12(value) { let h = 2166136261; for (const ch of String(value)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0 } return (h.toString(16).padStart(8, '0') + (Math.imul(h ^ 0x9e3779b9, 2246822519) >>> 0).toString(16).padStart(8, '0')).slice(0, 12) }
function paneId(pane, index) { return text(pane?.id, 'pane-' + index) }
function tone(pane) { if (pane?.status === 'blocked') return 'blocked'; if (pane?.status === 'working' && pane?.stalled) return 'stalled'; if (pane?.status === 'working') return 'working'; if (pane?.status === 'done') return 'done'; return 'dormant' }
export function derivePlanets(state = {}, extras = {}) {
  const now = int(extras.now, int(state.now, Date.now()))
  const panes = Array.isArray(state.panes) ? state.panes : []
  const groups = new Map()
  for (const [index, pane] of panes.entries()) {
    const key = text(pane?.projectKey, text(pane?.repoRoot, text(pane?.workspaceId, 'ungrouped')))
    const group = groups.get(key) ?? { key, panes: [] }
    group.panes.push({ pane, index })
    groups.set(key, group)
  }
  const projects = [...groups.values()].map((group, index) => {
    const id = hash12(group.key)
    const hosts = new Map()
    const satellites = []
    let shells = 0
    let tokenTotal = 0
    let ahead = 0
    let behind = 0
    let lastActiveAt = null
    for (const item of group.panes) {
      const pane = item.pane
      const hostKey = text(pane?.machine, 'local')
      const host = hosts.get(hostKey) ?? { hostKey, paneCount: 0, agentCount: 0 }
      host.paneCount += 1
      if (pane?.agent) host.agentCount += 1
      else shells += 1
      hosts.set(hostKey, host)
      tokenTotal += int(pane?.tokens, 0)
      ahead = Math.max(ahead, int(pane?.ahead, 0)); behind = Math.max(behind, int(pane?.behind, 0))
      const active = int(pane?.outputAt, 0); if (active > 0) lastActiveAt = lastActiveAt === null ? active : Math.max(lastActiveAt, active)
      if (pane?.agent) satellites.push({ id: hash12(id + ':' + paneId(pane, item.index)), paneId: paneId(pane, item.index), hostKey, agent: text(pane.agent?.kind, text(pane.agent, null)), status: text(pane.status, 'unknown'), tone: tone(pane), contextPercent: Number.isFinite(pane?.contextPercent) ? pane.contextPercent : null, lastActiveAt: active || null, tokens: int(pane?.tokens, 0), cost: null })
    }
    const statuses = Object.create(null); for (const satellite of satellites) statuses[satellite.status] = (statuses[satellite.status] ?? 0) + 1
    const conflicts = Array.isArray(extras.conflicts) ? extras.conflicts.filter((c) => c?.projectId === id || c?.projectKey === group.key).slice(0, 64) : []
    const worktrees = group.panes.filter(({ pane }) => pane?.worktree).slice(0, 12).map(({ pane }, i) => ({ id: text(pane.worktree?.id, id + '-wt-' + i), path: text(pane.worktree?.path, text(pane.cwd)), branch: pane.worktree?.branch ?? pane.branch ?? null, ahead: int(pane.worktree?.ahead, int(pane.ahead)), behind: int(pane.worktree?.behind, int(pane.behind)), changedFiles: int(pane.worktree?.changedFiles, int(pane.dirtyCount)), hostKey: text(pane.machine, 'local') }))
    const working = satellites.filter((s) => s.status === 'working').length
    const blocked = satellites.filter((s) => s.status === 'blocked').length
    const projectTone = conflicts.length ? 'conflict' : blocked ? 'blocked' : working ? 'working' : satellites.some((s) => s.tone === 'stalled') ? 'stalled' : satellites.length ? 'done' : 'dormant'
    return { id, name: text(group.panes[0]?.pane?.workspaceLabel, group.key), kind: group.key === 'ungrouped' ? 'ungrouped' : 'repo', idConfidence: 'gitCommonDir', repoRoot: group.key === 'ungrouped' ? null : group.key, hosts: [...hosts.values()], worktrees, worktreeOverflow: Math.max(0, group.panes.filter(({ pane }) => pane?.worktree).length - worktrees.length), satellites: satellites.slice(0, 64), shells: { count: shells, byHost: {}, oldestIdleMs: null }, statusSummary: statuses, tone: projectTone, healthScore: satellites.length ? Math.round((satellites.filter((s) => s.status !== 'unknown').length / satellites.length) * 100) : 0, tokenTotal, tokens: tokenTotal, estCostUsd: null, cost: null, conflictCount: conflicts.length, conflicts, changedFiles: group.panes.reduce((sum, { pane }) => sum + int(pane?.dirtyCount), 0), sync: { ahead, behind }, lastActiveAt, coverage: { covered: satellites.length, total: group.panes.length }, revision: int(state.revision), links: [] }
  })
  const links = Array.isArray(extras.handoffLinks) ? extras.handoffLinks.filter((link) => LINK_KINDS.includes(link?.kind)) : []
  return { ok: true, protocol: 1, revision: int(state.revision), now, source: extras.source === 'server' ? 'server' : 'client', stale: state.stale === true, projects, links, hosts: projects.flatMap((project) => project.hosts), budget: { tokenTotal: projects.reduce((sum, project) => sum + project.tokenTotal, 0), estCostUsd: null, cost: null }, coverage: { covered: projects.reduce((sum, project) => sum + project.coverage.covered, 0), total: panes.length }, capabilities: extras.capabilities ?? { history: false, 'sessions.fts': false, 'sessions.resume': false, 'git.mergeTree': false, 'git.commit': false, 'pr.gh': false, 'pty.agentAttach': false, blueprints: false } }
}
