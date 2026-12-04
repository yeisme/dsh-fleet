/**
 * Live 指挥台 roster model (pure): who needs you first, then everyone else grouped by machine → workspace.
 *
 * Sections, in order:
 *   needs-you  需要你      blocked, or carrying an ACP permission request
 *   unread     刚完成      finished and not yet looked at
 *   machine:*  本机 / s101  everything else, grouped by workspace, attention-sorted inside
 *   stalled    可能卡住    working but silent > 3 min — folded by default (V25 painted each one as a red alarm)
 * Plain shells are not agents: counted, never listed.
 */
import { isStalled, isUnread, needsYou, sortByAttention } from '../../../shared/fleet/attention.js'

export const ROSTER_FILTERS = Object.freeze(['needs', 'working', 'all'])

function machineKeyOf(pane) {
  const raw = pane?.machine?.label ?? pane?.machine ?? pane?.machineLabel ?? null
  const label = typeof raw === 'string' && raw.trim() ? raw.trim() : null
  if (pane?.isRemote && label) return label
  return label && label !== 'local' ? label : 'local'
}

export function machineName(key) {
  return key === 'local' ? '本机' : key
}

function workspaceOf(pane) {
  return String(pane?.workspaceLabel || pane?.projectKey || pane?.workspaceId || '其他').trim() || '其他'
}

function matchesQuery(pane, query) {
  if (!query) return true
  const hay = [pane.title, pane.sessionTitle, pane.taskBrief, pane.summary, pane.workspaceLabel, pane.branch, pane.cwd, pane.agent?.kind, pane.agent?.display, pane.id]
    .filter((value) => typeof value === 'string')
    .join('\n')
    .toLowerCase()
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((part) => hay.includes(part))
}

/**
 * @param {{ panes: object[], seen?: object, now?: number, filter?: 'needs'|'working'|'all', query?: string }} input
 * @returns {{ sections: object[], counts: object, shells: number, order: string[] }}
 *   order = the visible pane ids top-to-bottom (j/k navigation)
 */
export function buildRoster({ panes = [], seen = {}, now = Date.now(), filter = 'all', query = '' } = {}) {
  const agents = (Array.isArray(panes) ? panes : []).filter((pane) => pane && typeof pane === 'object' && pane.agent !== null && pane.agent !== undefined)
  const shells = (Array.isArray(panes) ? panes : []).filter((pane) => pane && pane.agent === null).length
  const sorted = sortByAttention(agents, { now, seen })
  const counts = { needs: 0, unread: 0, working: 0, stalled: 0, all: agents.length }
  const needs = []
  const unread = []
  const stalled = []
  const rest = []
  for (const pane of sorted) {
    if (needsYou(pane)) { counts.needs += 1; needs.push(pane); continue }
    if (isUnread(pane, seen)) { counts.unread += 1; unread.push(pane); continue }
    if (pane.status === 'working' && isStalled(pane, now)) { counts.stalled += 1; stalled.push(pane); continue }
    if (pane.status === 'working') counts.working += 1
    rest.push(pane)
  }
  const keep = (pane) => {
    if (!matchesQuery(pane, query)) return false
    if (filter === 'needs') return needsYou(pane) || isUnread(pane, seen)
    if (filter === 'working') return pane.status === 'working' || needsYou(pane)
    return true
  }

  const sections = []
  const needsShown = needs.filter(keep)
  if (needsShown.length > 0) sections.push({ id: 'needs-you', title: '需要你', tone: 'needs-you', panes: needsShown, collapsible: false })
  const unreadShown = unread.filter(keep)
  if (unreadShown.length > 0) sections.push({ id: 'unread', title: '刚完成', tone: 'unread', panes: unreadShown, collapsible: false })

  const byMachine = new Map()
  for (const pane of rest.filter(keep)) {
    const key = machineKeyOf(pane)
    if (!byMachine.has(key)) byMachine.set(key, new Map())
    const groups = byMachine.get(key)
    const ws = workspaceOf(pane)
    if (!groups.has(ws)) groups.set(ws, [])
    groups.get(ws).push(pane)
  }
  const machineKeys = [...byMachine.keys()].sort((a, b) => (a === 'local' ? -1 : b === 'local' ? 1 : a.localeCompare(b)))
  for (const key of machineKeys) {
    const groups = [...byMachine.get(key).entries()].map(([name, list]) => ({ name, panes: list }))
    groups.sort((a, b) => {
      const aw = a.panes.some((p) => p.status === 'working') ? 0 : 1
      const bw = b.panes.some((p) => p.status === 'working') ? 0 : 1
      return aw - bw || a.name.localeCompare(b.name)
    })
    sections.push({
      id: `machine:${key}`,
      title: machineName(key),
      tone: 'machine',
      groups,
      panes: groups.flatMap((group) => group.panes),
      collapsible: true,
    })
  }

  const stalledShown = filter === 'needs' ? [] : stalled.filter(keep)
  if (stalledShown.length > 0) sections.push({ id: 'stalled', title: '可能卡住', tone: 'stalled', panes: stalledShown, collapsible: true, defaultCollapsed: true })

  return { sections, counts, shells, order: sections.flatMap((section) => section.panes.map((pane) => pane.id)) }
}

/** The visible pane ids, honoring collapsed sections/groups, for j/k navigation. */
export function visibleOrder(roster, collapsed = {}) {
  const out = []
  for (const section of roster.sections) {
    const sectionCollapsed = collapsed[section.id] ?? section.defaultCollapsed === true
    if (sectionCollapsed) continue
    if (Array.isArray(section.groups)) {
      for (const group of section.groups) {
        if (collapsed[`${section.id}/${group.name}`]) continue
        for (const pane of group.panes) out.push(pane.id)
      }
    } else {
      for (const pane of section.panes) out.push(pane.id)
    }
  }
  return out
}

/**
 * Swimlane segments for one pane, as fractions of the window (pure).
 * @param {{ segments?: {status:string, from:number, to:number}[] } | null} lane  telemetry lane for the pane
 * @returns {{ status: string, left: number, width: number, from: number, to: number }[]}
 */
export function laneSegments(lane, { now = Date.now(), windowMs = 3_600_000 } = {}) {
  const segments = Array.isArray(lane?.segments) ? lane.segments : []
  const start = now - windowMs
  const out = []
  for (const segment of segments) {
    const from = Math.max(Number(segment?.from) || 0, start)
    const to = Math.min(Number(segment?.to) || 0, now)
    if (!(to > from)) continue
    out.push({
      status: String(segment.status || 'idle'),
      left: (from - start) / windowMs,
      width: (to - from) / windowMs,
      from,
      to,
    })
  }
  return out
}
