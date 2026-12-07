/**
 * Single source of truth for external-agent attention state, sorting, filtering, and counts.
 * Shared across Server, Left Roster, Filter Tabs, Right-Sidebar Inbox, and Header Chip.
 */

const NEEDS_YOU_STATUSES = new Set([
  'waiting',
  'waiting_input',
  'needs_input',
  'approval',
  'permission',
  'blocked',
  'question',
  'attention',
])

const RUNNING_STATUSES = new Set([
  'running',
  'working',
  'thinking',
  'busy',
  'streaming',
  'active',
])

export function normalizeAgentFamily(raw) {
  const s = String(raw || '').toLowerCase()
  if (s.includes('claude')) return 'claude'
  if (s.includes('codex')) return 'codex'
  if (s.includes('opencode')) return 'opencode'
  if (s.includes('agy') || s.includes('antigravity') || s.includes('gemini')) return 'agy'
  if (s === 'pi' || s.includes('pi-')) return 'pi'
  if (s.includes('cursor')) return 'cursor'
  return 'custom'
}

export function classifyAgent(agent, seenMap = {}) {
  if (!agent) return 'idle'
  const st = String(agent.status || agent.agent_status || '').toLowerCase()
  if (agent.hasApprovalPrompt || NEEDS_YOU_STATUSES.has(st)) return 'needs-you'
  if (RUNNING_STATUSES.has(st)) return 'running'
  const seq = Number(agent.completionSeq ?? agent.completion_seq ?? 0)
  const seen = Number(seenMap?.[agent.uid] ?? 0)
  if (seq > 0 && seq > seen && seen > 0) return 'unread-done'
  return 'idle'
}

const PRIORITY_RANK = {
  'needs-you': 0,
  'unread-done': 1,
  running: 2,
  idle: 3,
}

export function sortAgents(agents = [], seenMap = {}) {
  return [...agents].sort((a, b) => {
    const ka = classifyAgent(a, seenMap)
    const kb = classifyAgent(b, seenMap)
    if (PRIORITY_RANK[ka] !== PRIORITY_RANK[kb]) {
      return PRIORITY_RANK[ka] - PRIORITY_RANK[kb]
    }
    if (Boolean(a.remote) !== Boolean(b.remote)) {
      return a.remote ? 1 : -1
    }
    const sa = Number(a.stateChangeSeq ?? a.revision ?? 0)
    const sb = Number(b.stateChangeSeq ?? b.revision ?? 0)
    if (sa !== sb) return sb - sa
    return String(a.uid || '').localeCompare(String(b.uid || ''))
  })
}

export function summarizeAttention(agents = [], seenMap = {}) {
  let needsYou = 0
  let unreadDone = 0
  let running = 0
  let idle = 0
  for (const a of agents) {
    const k = classifyAgent(a, seenMap)
    if (k === 'needs-you') needsYou += 1
    else if (k === 'unread-done') unreadDone += 1
    else if (k === 'running') running += 1
    else idle += 1
  }
  return {
    total: agents.length,
    needsYou,
    unreadDone,
    running,
    idle,
  }
}

export function groupAgentsForRoster(agents = [], seenMap = {}) {
  const sorted = sortAgents(agents, seenMap)
  const needsYou = []
  const local = []
  const remoteByMachine = new Map()

  for (const agent of sorted) {
    const kind = classifyAgent(agent, seenMap)
    if (kind === 'needs-you' || kind === 'unread-done') {
      needsYou.push(agent)
    } else if (!agent.remote) {
      local.push(agent)
    } else {
      const mKey = agent.machineId || 'remote'
      if (!remoteByMachine.has(mKey)) {
        remoteByMachine.set(mKey, {
          id: `remote:${mKey}`,
          label: `SSH · ${agent.machineLabel || mKey}`,
          items: [],
        })
      }
      remoteByMachine.get(mKey).items.push(agent)
    }
  }

  const groups = []
  if (needsYou.length > 0) groups.push({ id: 'needs-you', label: '需要你', items: needsYou })
  if (local.length > 0) groups.push({ id: 'local', label: '本机', items: local })
  for (const g of remoteByMachine.values()) groups.push(g)
  return groups
}
