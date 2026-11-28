export const ROSTER_TABS = Object.freeze(['live', 'attention', 'history'])
export const ROSTER_TAB_LABELS = Object.freeze({ live: '实时', attention: '关注', history: '历史' })
export const ROSTER_PAGE_SIZE = 50
export const VIRTUALIZER_THRESHOLD = 60
export const VIRTUALIZER_SEED = '@tanstack/react-virtual'

const TOKEN = /(^|\s)(agent|project|host|since):([^\s]+)/gi

export function parseRosterQuery(input = '') {
  const source = String(input ?? '').trim()
  const filters = {}
  const keywords = []
  let match
  TOKEN.lastIndex = 0
  let last = 0
  while ((match = TOKEN.exec(source))) {
    keywords.push(source.slice(last, match.index).trim())
    filters[match[2].toLowerCase()] = match[3]
    last = TOKEN.lastIndex
  }
  keywords.push(source.slice(last).trim())
  const keyword = keywords.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
  const since = filters.since?.match(/^(\d+)([hdw])$/i)
  return { raw: source, keyword, agent: filters.agent ?? '', project: filters.project ?? '', host: filters.host ?? '', since: since ? { amount: Number(since[1]), unit: since[2].toLowerCase() } : null }
}

export function matchesRosterQuery(item, query) {
  const parsed = typeof query === 'string' ? parseRosterQuery(query) : query
  const text = [item?.title, item?.summary, item?.cwd, item?.id, item?.agent, item?.project, item?.host, item?.agent?.kind, item?.agent?.name].filter(Boolean).join(' ').toLocaleLowerCase()
  if (parsed.keyword && !text.includes(parsed.keyword.toLocaleLowerCase())) return false
  if (parsed.agent && !String(item?.agent?.kind ?? item?.agent ?? '').toLocaleLowerCase().includes(parsed.agent.toLocaleLowerCase())) return false
  if (parsed.project && !String(item?.project ?? item?.workspaceLabel ?? '').toLocaleLowerCase().includes(parsed.project.toLocaleLowerCase())) return false
  if (parsed.host && !String(item?.host ?? item?.machine ?? '').toLocaleLowerCase().includes(parsed.host.toLocaleLowerCase())) return false
  if (parsed.since && Number.isFinite(item?.endedAt)) {
    const units = { h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000, w: 7 * 24 * 60 * 60 * 1000 }
    if (item.endedAt < Date.now() - parsed.since.amount * units[parsed.since.unit]) return false
  }
  return true
}

export function highlightParts(value, query = '') {
  const text = String(value ?? '')
  const needle = typeof query === 'string' ? parseRosterQuery(query).keyword : query?.keyword ?? ''
  if (!needle) return [{ text, match: false }]
  const lower = text.toLocaleLowerCase()
  const target = needle.toLocaleLowerCase()
  const parts = []
  let cursor = 0
  let start = lower.indexOf(target, cursor)
  while (start >= 0) {
    if (start > cursor) parts.push({ text: text.slice(cursor, start), match: false })
    parts.push({ text: text.slice(start, start + target.length), match: true })
    cursor = start + target.length
    start = lower.indexOf(target, cursor)
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false })
  return parts.length ? parts : [{ text, match: false }]
}

export function shouldVirtualizeRows(count) { return Number(count) > VIRTUALIZER_THRESHOLD }

export function virtualRows(rows, { start = 0, limit = 30 } = {}) {
  const list = Array.isArray(rows) ? rows : []
  if (!shouldVirtualizeRows(list.length)) return { rows: list, offset: 0, total: list.length, virtualized: false }
  const safeStart = Math.max(0, Math.min(start, list.length))
  return { rows: list.slice(safeStart, safeStart + limit), offset: safeStart, total: list.length, virtualized: true }
}

export function archiveActionPlan(action, session, capabilities = {}) {
  const id = session?.id
  if (!id) return { enabled: false, reason: 'missing-session' }
  if (action === 'resume') {
    if (!session.resume_argv) return { enabled: false, reason: 'resume_argv-missing' }
    if (capabilities['sessions.resume'] !== true) return { enabled: false, reason: 'sessions.resume-unavailable' }
    return { enabled: true, dryRun: { sessionId: id, dryRun: true, confirm: false }, confirm: { sessionId: id, dryRun: false, confirm: true } }
  }
  if (action === 'fork') return { enabled: true, dryRun: { sessionId: id, kind: session.agent || 'claude', cwd: session.cwd || '/workspace/demo', seed: 'summary', worktree: false, dryRun: true, confirm: false }, confirm: { sessionId: id, kind: session.agent || 'claude', cwd: session.cwd || '/workspace/demo', seed: 'summary', worktree: false, dryRun: false, confirm: true } }
  if (action === 'delete') return { enabled: true, confirm: { sessionId: id, confirm: true } }
  return { enabled: false, reason: 'unsupported-action' }
}

export function locateLivePane(session, panes = []) {
  if (!session?.agent_session_id) return null
  return panes.find((pane) => pane?.agent_session_id === session.agent_session_id) ?? null
}
