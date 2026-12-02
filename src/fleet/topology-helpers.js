/**
 * Pure JS Topology & Structure helpers (V19).
 * ZERO React / DOM imports so `node --test` imports and tests directly.
 *
 * Exports:
 *  - Pan & zoom canvas math: `createCanvasTransform`, `clampZoom`, `zoomAroundPoint`,
 *    `panTransform`, `fitCanvasTransform`
 *  - 4 V19 Lenses: `TOPOLOGY_LENSES` (`canvas`, `teams`, `worktrees`, `hosts`), `normalizeTopologyLens`
 *  - Status, Shell & Engine classification: `classifyNodeTone` (idle/raw shells ALWAYS calm `slate`,
 *    plus `dsh-native` / `dsh-subagent` / `acp` / `herdr` / `remote` / `bot` engine metadata)
 *  - Semantic edge & team delegation helpers: `detectWriteScopeOverlap`, `computeTopologySemanticEdges`,
 *    `buildTeamDelegationTrees`
 *  - Two-stage click state machine: `createInspectState`, `reduceInspectState`
 *  - Preview & graph highlight helpers: `extractScreenPreviewLines`, `computeRelatedNodeIds`
 */
import { isStalled } from '../../shared/fleet/attention.js'
import { stripAnsi } from './ansi.js'
import { engineKindOf, engineMetaFor, isShellPane } from './pane-helpers.js'

export const ZOOM_MIN = 0.45
export const ZOOM_MAX = 1.85
export const ZOOM_STEP = 0.15
export const LENS_STORAGE_KEY = 'dsh-fleet:structure-lens'
export const TOPOLOGY_LENSES = Object.freeze([
  'canvas',
  'teams',
  'worktrees',
  'hosts',
])

const VALID_LENS_SET = new Set(TOPOLOGY_LENSES)

export function normalizeTopologyLens(raw, fallback = 'canvas') {
  const key = String(raw ?? '').trim().toLowerCase()
  if (VALID_LENS_SET.has(key)) return key
  if (key === 'graph' || key === '3d') return 'canvas'
  if (key === 'spatial' || key === 'tabs') return 'teams'
  if (key === 'hierarchy') return 'hosts'
  return VALID_LENS_SET.has(fallback) ? fallback : 'canvas'
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

export function clampZoom(scale) {
  if (!finite(scale) || scale <= 0) return 1
  const clamped = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, scale))
  return Math.round(clamped * 1000) / 1000
}

export function createCanvasTransform({ x = 0, y = 0, scale = 1 } = {}) {
  return {
    x: finite(x) ? Math.round(x * 100) / 100 : 0,
    y: finite(y) ? Math.round(y * 100) / 100 : 0,
    scale: clampZoom(scale),
  }
}

export function panTransform(transform, dx = 0, dy = 0) {
  const prev = createCanvasTransform(transform)
  const nextX = prev.x + (finite(dx) ? dx : 0)
  const nextY = prev.y + (finite(dy) ? dy : 0)
  return {
    x: Math.round(nextX * 100) / 100,
    y: Math.round(nextY * 100) / 100,
    scale: prev.scale,
  }
}

export function zoomAroundPoint(transform, nextScale, cx = 0, cy = 0) {
  const prev = createCanvasTransform(transform)
  const targetScale = clampZoom(nextScale)
  if (targetScale === prev.scale) return prev

  const focusX = finite(cx) ? cx : 0
  const focusY = finite(cy) ? cy : 0
  const ratio = targetScale / prev.scale
  const nextX = focusX - (focusX - prev.x) * ratio
  const nextY = focusY - (focusY - prev.y) * ratio

  return {
    x: Math.round(nextX * 100) / 100,
    y: Math.round(nextY * 100) / 100,
    scale: targetScale,
  }
}

export function fitCanvasTransform(content, viewport, padding = 28) {
  const cw = finite(content?.width) && content.width > 0 ? content.width : 0
  const ch = finite(content?.height) && content.height > 0 ? content.height : 0
  const vw = finite(viewport?.width) && viewport.width > 0 ? viewport.width : 0
  const vh = finite(viewport?.height) && viewport.height > 0 ? viewport.height : 0
  if (cw <= 0 || ch <= 0 || vw <= 0 || vh <= 0) {
    return createCanvasTransform({ x: 0, y: 0, scale: 1 })
  }

  const pad = finite(padding) && padding >= 0 ? padding : 28
  const availW = Math.max(120, vw - pad * 2)
  const availH = Math.max(120, vh - pad * 2)
  const rawScale = Math.min(availW / cw, availH / ch, 1.05)
  const scale = clampZoom(rawScale)
  const x = Math.max(pad, (vw - cw * scale) / 2)
  const y = Math.max(pad, Math.min(pad * 1.5, (vh - ch * scale) / 2))

  return createCanvasTransform({ x, y, scale })
}

const TONE_DEFS = Object.freeze({
  shell: Object.freeze({
    status: 'shell',
    tone: 'slate',
    iconTone: 'slate',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--shell dsh-fleet-dot--idle',
    color: 'var(--fleet-c-idle, #8e8e93)',
    label: 'Shell',
    isShell: true,
  }),
  working: Object.freeze({
    status: 'working',
    tone: 'blue',
    iconTone: 'blue',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--working',
    color: 'var(--fl-tone-working, var(--fleet-c-working, #0A84FF))',
    label: '运行中',
    isShell: false,
  }),
  blocked: Object.freeze({
    status: 'blocked',
    tone: 'amber',
    iconTone: 'amber',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--blocked',
    color: 'var(--fl-tone-blocked, var(--fleet-c-blocked, #FF9F0A))',
    label: '待审批',
    isShell: false,
  }),
  done: Object.freeze({
    status: 'done',
    tone: 'emerald',
    iconTone: 'emerald',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--done',
    color: 'var(--fl-tone-done, var(--fleet-c-success, #30D158))',
    label: '已完成',
    isShell: false,
  }),
  stalled: Object.freeze({
    status: 'stalled',
    tone: 'coral',
    iconTone: 'coral',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--stalled',
    color: 'var(--fl-tone-conflict, var(--fleet-c-error, #FF453A))',
    label: '停滞',
    isShell: false,
  }),
  idle: Object.freeze({
    status: 'idle',
    tone: 'slate',
    iconTone: 'slate',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--idle',
    color: 'var(--fleet-c-idle, #8e8e93)',
    label: '空闲',
    isShell: false,
  }),
  offline: Object.freeze({
    status: 'offline',
    tone: 'slate',
    iconTone: 'slate',
    dotClass: 'dsh-fleet-dot dsh-fleet-dot--idle',
    color: 'var(--fleet-c-idle, #8e8e93)',
    label: '离线',
    isShell: false,
  }),
})

/**
 * Classify any pane into its semantic status, tone, dot class, color, and V19 engine metadata.
 * Raw/idle shells ALWAYS resolve to calm `shell` / `slate` — NEVER coral/error.
 */
export function classifyNodeTone(pane, now = Date.now()) {
  if (!pane || typeof pane !== 'object') {
    return { ...TONE_DEFS.idle, engineKind: 'shell', engineLabel: 'Shell', engineTone: 'slate' }
  }
  const engineKind = engineKindOf(pane)
  const engineMeta = engineMetaFor(engineKind)
  let base = TONE_DEFS.idle
  if (isShellPane(pane)) {
    base = TONE_DEFS.shell
  } else if (pane.status === 'working' && (pane.stalled === true || isStalled(pane, now))) {
    base = TONE_DEFS.stalled
  } else if (pane.status === 'stalled') {
    base = TONE_DEFS.stalled
  } else if (pane.status === 'working' || pane.status === 'running') {
    base = TONE_DEFS.working
  } else if (pane.status === 'blocked' || (Array.isArray(pane.pendingApprovals) && pane.pendingApprovals.length > 0)) {
    base = TONE_DEFS.blocked
  } else if (pane.status === 'done') {
    base = TONE_DEFS.done
  } else if (pane.status === 'offline') {
    base = TONE_DEFS.offline
  }
  return {
    ...base,
    engineKind,
    engineLabel: engineMeta.label,
    engineShortLabel: engineMeta.shortLabel,
    engineTone: engineMeta.tone,
  }
}

/* ------------------------------------------------------------------- Write-scope overlap & Semantic edges */

function normalizeScopePattern(raw) {
  const s = String(raw ?? '').trim().replace(/^\.\/+/, '').replace(/\/+$/, '')
  return s.replace(/\*+$/g, '').replace(/\/+$/, '')
}

export function detectWriteScopeOverlap(scopesA = [], scopesB = []) {
  const aList = (Array.isArray(scopesA) ? scopesA : []).map(normalizeScopePattern).filter(Boolean)
  const bList = (Array.isArray(scopesB) ? scopesB : []).map(normalizeScopePattern).filter(Boolean)
  if (aList.length === 0 || bList.length === 0) return []
  const overlaps = []
  for (const a of aList) {
    for (const b of bList) {
      if (a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)) {
        const hit = a.length >= b.length ? a : b
        if (!overlaps.includes(hit)) overlaps.push(hit)
      }
    }
  }
  return overlaps
}

function resolveParentPane(pane, paneById, paneBySessionId) {
  const parentRef = pane?.parentSessionId
  if (!parentRef) return null
  const key = String(parentRef).trim()
  if (!key) return null
  return (
    paneById.get(key)
    || paneById.get(`dsh:${key}`)
    || paneBySessionId.get(key)
    || null
  )
}

/**
 * Compute V19 semantic edges across panes:
 *  - `delegation`: solid directional arrow (`parentSessionId -> child`)
 *  - `handoff`: flowing dashed cyan line (active team collaboration / handoff link)
 *  - `conflict`: dashed crimson alert line (`writeScopes` overlap or git dirty-file conflict)
 */
export function computeTopologySemanticEdges(panes = [], conflicts = null, now = Date.now()) {
  const list = Array.isArray(panes) ? panes.filter(Boolean) : []
  const paneById = new Map(list.map((p) => [p.id, p]))
  const paneBySessionId = new Map()
  for (const p of list) {
    const sid = p.sessionId || p.agent?.session?.sessionId || (typeof p.id === 'string' && p.id.startsWith('dsh:') ? p.id.slice(4) : null)
    if (sid) paneBySessionId.set(String(sid), p)
  }

  const edges = []
  const seenEdgeIds = new Set()
  const pushEdge = (edge) => {
    if (!edge?.id || seenEdgeIds.has(edge.id)) return
    seenEdgeIds.add(edge.id)
    edges.push(edge)
  }

  // 1. Solid directional delegation edges (parentSessionId -> child subagent / ACP subagent)
  for (const pane of list) {
    const parent = resolveParentPane(pane, paneById, paneBySessionId)
    if (!parent || parent.id === pane.id) continue
    const st = classifyNodeTone(pane, now).status
    pushEdge({
      id: `deleg:${parent.id}->${pane.id}`,
      edgeKind: 'delegation',
      from: `node:${parent.id}`,
      to: `node:${pane.id}`,
      paneId: pane.id,
      sourcePaneId: parent.id,
      teamId: pane.teamId || parent.teamId || null,
      status: st,
      active: st === 'working' || st === 'blocked',
      label: '委派',
    })
  }

  // 2. Flowing dashed cyan handoff / team data-flow edges
  const teamBuckets = new Map()
  for (const pane of list) {
    if (pane.teamId) {
      if (!teamBuckets.has(pane.teamId)) teamBuckets.set(pane.teamId, [])
      teamBuckets.get(pane.teamId).push(pane)
    }
    if (pane.handoffTarget && paneById.has(pane.handoffTarget)) {
      pushEdge({
        id: `handoff:${pane.id}->${pane.handoffTarget}`,
        edgeKind: 'handoff',
        from: `node:${pane.id}`,
        to: `node:${pane.handoffTarget}`,
        paneId: pane.handoffTarget,
        sourcePaneId: pane.id,
        teamId: pane.teamId || null,
        status: 'working',
        active: true,
        label: '交接',
      })
    }
  }
  for (const [teamId, members] of teamBuckets.entries()) {
    if (members.length < 2) continue
    const lead = members.find((m) => m.teamRole === 'lead' || !m.parentSessionId) || members[0]
    for (const member of members) {
      if (member.id === lead.id) continue
      const alreadyDelegated = seenEdgeIds.has(`deleg:${lead.id}->${member.id}`)
      const memberStatus = classifyNodeTone(member, now).status
      if (!alreadyDelegated && (memberStatus === 'working' || memberStatus === 'blocked')) {
        pushEdge({
          id: `handoff:${lead.id}->${member.id}`,
          edgeKind: 'handoff',
          from: `node:${lead.id}`,
          to: `node:${member.id}`,
          paneId: member.id,
          sourcePaneId: lead.id,
          teamId,
          status: memberStatus,
          active: true,
          label: '编队协同',
        })
      }
    }
  }

  // 3. Dashed crimson alert edges (writeScopes overlaps + Git dirty conflicts)
  for (let i = 0; i < list.length; i += 1) {
    const a = list[i]
    const scopesA = Array.isArray(a.writeScopes) ? a.writeScopes : []
    if (scopesA.length === 0) continue
    for (let j = i + 1; j < list.length; j += 1) {
      const b = list[j]
      const scopesB = Array.isArray(b.writeScopes) ? b.writeScopes : []
      if (scopesB.length === 0) continue
      const overlaps = detectWriteScopeOverlap(scopesA, scopesB)
      if (overlaps.length > 0) {
        pushEdge({
          id: `conflict:scope:${a.id}<->${b.id}`,
          edgeKind: 'conflict',
          from: `node:${a.id}`,
          to: `node:${b.id}`,
          paneId: b.id,
          sourcePaneId: a.id,
          teamId: a.teamId || b.teamId || null,
          status: 'stalled',
          active: true,
          paths: overlaps,
          label: `写范围冲突 (${overlaps[0]})`,
        })
      }
    }
  }

  const rawConflicts = Array.isArray(conflicts)
    ? conflicts
    : (Array.isArray(conflicts?.conflicts) ? conflicts.conflicts : [])
  for (const c of rawConflicts) {
    if (!c || typeof c !== 'object') continue
    const rawActors = Array.isArray(c.actors)
      ? c.actors
      : (Array.isArray(c.panes) ? c.panes : (Array.isArray(c.worktrees) ? c.worktrees : []))
    const actorIds = rawActors
      .map((item) => (typeof item === 'string' ? item : (item?.paneId || item?.id || null)))
      .filter((id) => id && paneById.has(id))
    for (let i = 0; i < actorIds.length; i += 1) {
      for (let j = i + 1; j < actorIds.length; j += 1) {
        const aId = actorIds[i]
        const bId = actorIds[j]
        pushEdge({
          id: `conflict:git:${aId}<->${bId}:${c.file || c.path || (Array.isArray(c.paths) ? c.paths[0] : '')}`,
          edgeKind: 'conflict',
          from: `node:${aId}`,
          to: `node:${bId}`,
          paneId: bId,
          sourcePaneId: aId,
          status: 'stalled',
          active: true,
          paths: Array.isArray(c.paths) ? c.paths : (c.file ? [c.file] : []),
          label: '文件写冲突',
        })
      }
    }
  }

  return edges
}

/**
 * Group panes into Team Delegation Trees (Lead -> Subagents -> Teammates & writeScopes).
 */
export function buildTeamDelegationTrees(panes = [], now = Date.now()) {
  const list = Array.isArray(panes) ? panes.filter((p) => p && !isShellPane(p)) : []
  const paneById = new Map(list.map((p) => [p.id, p]))
  const paneBySessionId = new Map()
  for (const p of list) {
    const sid = p.sessionId || p.agent?.session?.sessionId || (typeof p.id === 'string' && p.id.startsWith('dsh:') ? p.id.slice(4) : null)
    if (sid) paneBySessionId.set(String(sid), p)
  }

  const childrenMap = new Map()
  for (const p of list) {
    const parent = resolveParentPane(p, paneById, paneBySessionId)
    if (parent && parent.id !== p.id) {
      if (!childrenMap.has(parent.id)) childrenMap.set(parent.id, [])
      childrenMap.get(parent.id).push(p)
    }
  }

  const groupsMap = new Map()
  const assigned = new Set()

  for (const p of list) {
    if (!p.teamId) continue
    const key = String(p.teamId)
    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        id: key,
        name: p.teamName || key,
        source: engineKindOf(p) === 'dsh-native' || engineKindOf(p) === 'dsh-subagent' ? 'dsh-native' : 'fleet',
        members: [],
        leads: [],
        writeScopeOverlaps: [],
      })
    }
    groupsMap.get(key).members.push(p)
    assigned.add(p.id)
  }

  // Standalone parent->subagent trees without explicit teamId
  for (const p of list) {
    if (assigned.has(p.id)) continue
    const kids = childrenMap.get(p.id) || []
    if (kids.length === 0) continue
    const key = `tree:${p.id}`
    const treeMembers = [p]
    const queue = [...kids]
    assigned.add(p.id)
    while (queue.length > 0) {
      const cur = queue.shift()
      if (!cur || assigned.has(cur.id)) continue
      assigned.add(cur.id)
      treeMembers.push(cur)
      for (const nextKid of (childrenMap.get(cur.id) || [])) queue.push(nextKid)
    }
    groupsMap.set(key, {
      id: key,
      name: p.sessionTitle || p.title || p.id,
      source: 'subagent-tree',
      members: treeMembers,
      leads: [p],
      writeScopeOverlaps: [],
    })
  }

  const teams = []
  for (const grp of groupsMap.values()) {
    const memberIds = new Set(grp.members.map((m) => m.id))
    const leads = grp.members.filter((m) => {
      if (m.teamRole === 'lead') return true
      const parent = resolveParentPane(m, paneById, paneBySessionId)
      return !parent || !memberIds.has(parent.id)
    })
    const effectiveLeads = leads.length > 0 ? leads : [grp.members[0]]
    const overlaps = []
    for (let i = 0; i < grp.members.length; i += 1) {
      for (let j = i + 1; j < grp.members.length; j += 1) {
        const hit = detectWriteScopeOverlap(grp.members[i].writeScopes, grp.members[j].writeScopes)
        if (hit.length > 0) {
          overlaps.push({ a: grp.members[i].id, b: grp.members[j].id, paths: hit })
        }
      }
    }
    const buildNode = (pane, visited = new Set()) => {
      visited.add(pane.id)
      const directKids = (childrenMap.get(pane.id) || []).filter((k) => memberIds.has(k.id) && !visited.has(k.id))
      return {
        pane,
        tone: classifyNodeTone(pane, now),
        children: directKids.map((k) => buildNode(k, visited)),
      }
    }
    const visited = new Set()
    const roots = effectiveLeads.map((lead) => buildNode(lead, visited))
    const orphans = grp.members.filter((m) => !visited.has(m.id)).map((m) => buildNode(m, visited))
    teams.push({
      ...grp,
      leads: effectiveLeads,
      roots: [...roots, ...orphans],
      writeScopeOverlaps: overlaps,
    })
  }

  const standalone = list.filter((p) => !assigned.has(p.id))
  return { teams, standalone }
}

/* ------------------------------------------------------------------- Two-stage click state machine */

export function createInspectState(initialPaneId = null) {
  const cleanId = typeof initialPaneId === 'string' && initialPaneId.trim() ? initialPaneId.trim() : null
  return {
    inspectedPaneId: cleanId,
    sheetOpen: Boolean(cleanId),
    navigatePaneId: null,
    lastInteraction: cleanId ? 'inspect' : null,
  }
}

export function reduceInspectState(state, action) {
  const prev = state && typeof state === 'object' ? state : createInspectState(null)
  if (!action || typeof action !== 'object') return prev

  switch (action.type) {
    case 'INSPECT': {
      const nextId = typeof action.paneId === 'string' && action.paneId.trim()
        ? action.paneId.trim()
        : null
      if (!nextId) {
        return { inspectedPaneId: null, sheetOpen: false, navigatePaneId: null, lastInteraction: 'dismiss' }
      }
      const toggleSame = action.toggleSame !== false
      if (toggleSame && prev.sheetOpen && prev.inspectedPaneId === nextId) {
        return { inspectedPaneId: null, sheetOpen: false, navigatePaneId: null, lastInteraction: 'dismiss' }
      }
      return { inspectedPaneId: nextId, sheetOpen: true, navigatePaneId: null, lastInteraction: 'inspect' }
    }

    case 'CLOSE':
      return { inspectedPaneId: null, sheetOpen: false, navigatePaneId: null, lastInteraction: 'dismiss' }

    case 'ENTER': {
      const targetId = (typeof action.paneId === 'string' && action.paneId.trim())
        ? action.paneId.trim()
        : prev.inspectedPaneId
      if (!targetId) return prev
      return { inspectedPaneId: null, sheetOpen: false, navigatePaneId: targetId, lastInteraction: 'enter' }
    }

    case 'CONSUME_NAVIGATION':
      if (!prev.navigatePaneId) return prev
      return { ...prev, navigatePaneId: null }

    case 'SYNC_PANES': {
      if (!prev.inspectedPaneId) return prev
      const ids = Array.isArray(action.paneIds)
        ? new Set(action.paneIds)
        : (action.paneIds instanceof Set ? action.paneIds : null)
      if (!ids || ids.has(prev.inspectedPaneId)) return prev
      return { inspectedPaneId: null, sheetOpen: false, navigatePaneId: null, lastInteraction: 'dismiss' }
    }

    default:
      return prev
  }
}

/* ------------------------------------------------------------------- Screen excerpt & chain highlight */

export const PREVIEW_CHROME_PATTERNS = Object.freeze([
  /^[\u2500-\u257f=\-_~\s]+$/,
  /^\s*\?\s+for shortcuts\b/i,
  /\bfor agents\b.*\bfor shortcuts\b/i,
  /\bf2 to view\b/i,
  /^\s*esc to (?:cancel|interrupt|close)\b/i,
  /\bContext\s+\d{1,3}%/i,
  /\b\d{1,3}%\s+context\b/i,
  /^\s*(?:auto|plan|bypass)\s*[·•→>-]/i,
  /\bpi-lens\b/i,
  /\bPyright:report\w+/i,
  /[●•!]\s*\d+E\b/i,
  /!\d+W\b/i,
  /[●•]\s*L\d+\s+(?:Pyright|TS|TypeScript|ESLint|Ruff|Clippy):/i,
  /\.py\s+\d+E(?:\d+W)?\b/i,
  /\bauto\s*(?:→|->)\s*\w+/i,
  /\bthink:\s*\w+/i,
  /\btotal:\s*[\d.]+[smhd]\b/i,
  /\bAC\s+LSP\b/i,
  /\bLSP\s+(?:Inactive|Active|Ready|Off)\b/i,
  /\$\d+(?:\.\d+)?\s*\|\s*[\d.]+[kKmM]\/\s*[\d.]+[kKmM]/i,
  /\besc to interrupt\b/i,
  /\bshift\+tab to cycle\b/i,
  /\bctrl\+[a-z] to /i,
  /\btip:\s/i,
  /^[›❯>$]\s*$/,
])

export function isTuiChromeLine(line) {
  if (typeof line !== 'string') return true
  const plain = stripAnsi(line).replace(/\r/g, '').trim()
  if (!plain) return true
  return PREVIEW_CHROME_PATTERNS.some((pattern) => pattern.test(plain))
}

export function cleanScreenExcerpt(rawScreenText, { maxLines = 18 } = {}) {
  if (typeof rawScreenText !== 'string' || !rawScreenText) return []
  const limit = finite(maxLines) && maxLines > 0 ? Math.floor(maxLines) : 18
  const useful = []
  for (const rawLine of rawScreenText.replace(/\r\n?/g, '\n').split('\n')) {
    if (isTuiChromeLine(rawLine)) continue
    useful.push(rawLine.trimEnd())
  }
  return useful.length <= limit ? useful : useful.slice(-limit)
}

export function sanitizeWorkBrief(text) {
  if (typeof text !== 'string') return ''
  const chromeMarker = /\bpi-lens\b|\bPyright:|\bauto\s*(?:→|->)\s*\w+|\bthink:\s*\w+|\btotal:\s*[\d.]+[smhd]|\bAC\s+LSP\b|\bLSP\s+(?:Inactive|Active|Ready|Off)\b/i
  return text
    .split(/\r?\n/)[0]
    .replace(/\b(?:CommandLine|NotificationTimeoutSeconds|WaitMsBeforeAsync)\s*[:=]\s*[^,}\s]+[,}]?/gi, '')
    .replace(chromeMarker, '\u0000')
    .split('\u0000', 1)[0]
    .replace(/\s*[|·]+\s*/g, ' · ')
    .replace(/(?:^\s*[·|]+|[·|]+\s*$)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export function extractScreenPreviewLines(rawScreenText, maxLines = 6) {
  return cleanScreenExcerpt(rawScreenText, { maxLines }).map((line) => stripAnsi(line))
}

export function computeRelatedNodeIds(edges, focusNodeId) {
  const nodeIds = new Set()
  const edgeIds = new Set()
  if (!focusNodeId || !Array.isArray(edges) || edges.length === 0) {
    return { nodeIds, edgeIds }
  }

  nodeIds.add(focusNodeId)

  const upQueue = [focusNodeId]
  const upVisited = new Set([focusNodeId])
  while (upQueue.length > 0) {
    const cur = upQueue.shift()
    for (const edge of edges) {
      if (!edge || edge.to !== cur) continue
      edgeIds.add(edge.id)
      nodeIds.add(edge.from)
      if (!upVisited.has(edge.from)) {
        upVisited.add(edge.from)
        upQueue.push(edge.from)
      }
    }
  }

  const downQueue = [focusNodeId]
  const downVisited = new Set([focusNodeId])
  while (downQueue.length > 0) {
    const cur = downQueue.shift()
    for (const edge of edges) {
      if (!edge || edge.from !== cur) continue
      edgeIds.add(edge.id)
      nodeIds.add(edge.to)
      if (!downVisited.has(edge.to)) {
        downVisited.add(edge.to)
        downQueue.push(edge.to)
      }
    }
  }

  return { nodeIds, edgeIds }
}
