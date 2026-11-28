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
  const coverage = extras.coverage ?? {
    panes: panes.length,
    withMetrics: panes.filter(p => p?.metrics || p?.contextPercent !== undefined).length,
    remotePanes: panes.filter(p => p?.machine && p.machine !== 'local').length,
    remoteWithMetrics: panes.filter(p => p?.machine && p.machine !== 'local' && (p.metrics || p.contextPercent !== undefined)).length,
  }
  const projects = [...groups.values()].map(group => {
    const id = hash12(group.key)
    const hosts = new Map()
    const satellites = []
    const worktrees = []
    let shells = 0
    let tokenTotal = 0
    let ahead = null
    let behind = null
    let lastActiveAt = null
    for (const { pane, index } of group.panes) {
      const hostKey = text(pane?.machine, 'local')
      const host = hosts.get(hostKey) ?? { hostKey, label: hostKey, isLocal: hostKey === 'local', status: 'connected', readOnly: pane?.writable === false, panes: 0, agents: 0, statusSummary: {}, tokenTotal: 0, tokPerSec: null, rttMs: null, parity: null }
      host.panes += 1
      host.tokenTotal += int(pane?.tokens)
      if (pane?.agent) { host.agents += 1; const status = text(pane.status, 'unknown'); host.statusSummary[status] = (host.statusSummary[status] ?? 0) + 1 } else shells += 1
      hosts.set(hostKey, host)
      tokenTotal += int(pane?.tokens)
      if (Number.isInteger(pane?.ahead)) ahead = Math.max(ahead ?? 0, pane.ahead)
      if (Number.isInteger(pane?.behind)) behind = Math.max(behind ?? 0, pane.behind)
      const active = int(pane?.outputAt)
      if (active > 0) lastActiveAt = Math.max(lastActiveAt ?? 0, active)
      if (pane?.worktree) worktrees.push({ id: text(pane.worktree.id, id + '-wt-' + index), hostKey, path: pane.worktree.path ?? pane.cwd ?? null, branch: pane.worktree.branch ?? pane.branch ?? null, isMain: pane.worktree.isMain === true, dirty: int(pane.worktree.dirty, int(pane.dirtyCount)), ahead: Number.isInteger(pane.worktree.ahead) ? pane.worktree.ahead : pane.ahead ?? null, behind: Number.isInteger(pane.worktree.behind) ? pane.worktree.behind : pane.behind ?? null, paneIds: pane.id ? [pane.id] : [], lastCommitAt: Number.isInteger(pane.worktree.lastCommitAt) ? pane.worktree.lastCommitAt : null, mergeState: ['unknown', 'clean', 'conflict-risk'].includes(pane.worktree.mergeState) ? pane.worktree.mergeState : 'unknown' })
      if (pane?.agent) satellites.push({ paneId: text(pane.id, 'pane-' + index), hostKey, worktreeId: pane.worktree?.id ?? null, kind: ['agy', 'claude', 'codex', 'pi', 'opencode', 'bot'].includes(pane.agent?.kind ?? pane.agent) ? (pane.agent?.kind ?? pane.agent) : 'other', title: text(pane.title, text(pane.sessionTitle)), model: pane.model ?? null, status: ['working', 'blocked', 'stalled', 'done', 'idle', 'unknown', 'offline'].includes(pane.status) ? pane.status : 'unknown', stateSince: int(pane.stateSince, now), outputAt: active || null, contextPercent: Number.isFinite(pane.contextPercent) ? Math.max(0, Math.min(100, pane.contextPercent)) : null, tokPerSec: Number.isFinite(pane.tokPerSec) ? Math.max(0, pane.tokPerSec) : null, tokens: int(pane.tokens), swarmId: pane.swarmId ?? null, writable: pane.writable !== false, remote: hostKey !== 'local', unread: pane.unread === true })
    }
    const statuses = {}
    for (const satellite of satellites) statuses[satellite.status] = (statuses[satellite.status] ?? 0) + 1
    const conflicts = Array.isArray(extras.conflicts) ? extras.conflicts.filter(c => c?.projectId === id || c?.projectKey === group.key).slice(0, 64) : []
    const working = statuses.working ?? 0
    const blocked = statuses.blocked ?? 0
    const projectTone = conflicts.length ? 'conflict' : blocked ? 'blocked' : working ? 'working' : satellites.some(s => s.status === 'stalled') ? 'stalled' : satellites.length ? 'done' : 'dormant'
    return { id, name: text(group.panes[0]?.pane?.workspaceLabel, group.key), kind: group.key === 'ungrouped' ? 'ungrouped' : 'repo', idConfidence: 1, repoRoot: group.key === 'ungrouped' ? null : group.key, hosts: [...hosts.values()], worktrees: worktrees.slice(0, 12), worktreeOverflow: Math.max(0, worktrees.length - 12), satellites: satellites.slice(0, 64), shells: { count: shells, byHost: {}, oldestIdleMs: 0 }, statusSummary: statuses, tone: projectTone, healthScore: satellites.length ? Math.round((satellites.filter(s => s.status !== 'unknown').length / satellites.length) * 100) : 0, tokenTotal, tokens: { windowMs: 30000, estimate: true, uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: tokenTotal, cacheHitPercent: null, tokPerSec: null }, estCostUsd: null, cost: null, conflictCount: conflicts.length, conflicts, changedFiles: group.panes.reduce((sum, { pane }) => sum + int(pane?.dirtyCount), 0), sync: { ahead, behind }, lastActiveAt, coverage, revision: int(state.revision), links: [] }
  })
  const links = Array.isArray(extras.handoffLinks) ? extras.handoffLinks.filter(link => LINK_KINDS.includes(link?.kind === 'worktree' ? 'bridge' : link?.kind)) : []
  return { ok: true, protocol: 1, revision: int(state.revision), now, source: extras.source === 'server' ? 'server' : 'client', stale: state.stale === true, projects, links, hosts: projects.flatMap(project => project.hosts), budget: { daily: null, currency: 'USD', spentToday: null, projectedDay: null, source: null }, coverage: { ...coverage, historyFrom: extras.historyFrom ?? null }, capabilities: extras.capabilities ?? { history: false, 'sessions.fts': false, 'sessions.resume': false, 'git.mergeTree': false, 'git.commit': false, 'pr.gh': false, 'pty.agentAttach': false, blueprints: false } }
}
