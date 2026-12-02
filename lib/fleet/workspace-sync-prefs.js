import fs from 'node:fs/promises'
import path from 'node:path'
import { fleetDataPath } from '../core/fleet-paths.js'

export const TAG_COLORS = Object.freeze([
  'blue',
  'indigo',
  'purple',
  'emerald',
  'amber',
  'rose',
  'teal',
  'slate',
])

const TAG_COLOR_SET = new Set(TAG_COLORS)

export const PRESET_TAGS = Object.freeze([
  Object.freeze({ id: 'core-dev', label: '主力开发', color: 'blue' }),
  Object.freeze({ id: 'research', label: '调研', color: 'purple' }),
  Object.freeze({ id: 'review', label: '审校', color: 'amber' }),
  Object.freeze({ id: 'followup', label: '待跟进', color: 'rose' }),
  Object.freeze({ id: 'archive-ref', label: '归档参考', color: 'slate' }),
])

export const DEFAULT_SYNC_PREFS = Object.freeze({
  enabled: true,
  syncMode: 'active-24h',
  syncAcp: true,
  syncHerdr: true,
  hideShells: true,
  hideDormantHours: 24,
  engineFilter: 'all',
  statusFilter: 'all',
  tagFilter: Object.freeze([]),
  activeOnly: false,
  hiddenWorkspaces: Object.freeze([]),
  hiddenSessions: Object.freeze([]),
  includedWorkspaces: Object.freeze([]),
  tags: PRESET_TAGS,
  tagsInitialized: true,
  workspaceMeta: Object.freeze({}),
  sessionMeta: Object.freeze({}),
})

const SYNC_MODES = new Set(['active-24h', 'whitelist', 'all'])
const ENGINE_FILTERS = new Set(['all', 'dsh', 'herdr', 'acp'])
const STATUS_FILTERS = new Set(['all', 'working', 'blocked', 'pinned'])

export function defaultPrefsPath(options = {}) {
  return fleetDataPath('workspace-sync.json', options)
}

const DEFAULT_PREFS_PATH = defaultPrefsPath()

function listOfStrings(value) {
  return [...new Set((Array.isArray(value) ? value : []).map((item) => String(item ?? '').trim()).filter(Boolean))]
}

function normalizeWorkspacePathKey(raw) {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return ''
  if (trimmed === '/') return '/'
  return trimmed.replace(/\/+$/, '')
}

function slugifyTagId(label) {
  const base = String(label ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return base || `tag-${Date.now().toString(36)}`
}

function normalizeTagEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  const label = String(entry.label ?? entry.name ?? '').trim().slice(0, 40)
  const rawId = String(entry.id ?? '').trim().slice(0, 64)
  const id = rawId || (label ? slugifyTagId(label) : '')
  if (!id) return null
  const color = TAG_COLOR_SET.has(entry.color) ? entry.color : 'blue'
  return {
    id,
    label: label || id,
    color,
  }
}

function normalizeTags(input) {
  const hasExplicitTags = Array.isArray(input.tags)
  const initialized = input.tagsInitialized === true
  if (!hasExplicitTags && !initialized) {
    return {
      tags: PRESET_TAGS.map((t) => ({ id: t.id, label: t.label, color: t.color })),
      tagsInitialized: true,
    }
  }
  const source = hasExplicitTags ? input.tags : []
  const seen = new Set()
  const out = []
  for (const raw of source) {
    const normalized = normalizeTagEntry(raw)
    if (!normalized || seen.has(normalized.id)) continue
    seen.add(normalized.id)
    out.push(normalized)
  }
  return {
    tags: out,
    tagsInitialized: true,
  }
}

function normalizeMetaEntry(raw, { allowAlias = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const tags = listOfStrings(raw.tags)
  const pinned = raw.pinned === true
  const alias = allowAlias && typeof raw.alias === 'string' && raw.alias.trim() !== ''
    ? raw.alias.trim().slice(0, 120)
    : undefined
  const note = typeof raw.note === 'string' && raw.note.trim() !== ''
    ? raw.note.trim().slice(0, 400)
    : undefined
  const hiddenAt = typeof raw.hiddenAt === 'number' && Number.isFinite(raw.hiddenAt) && raw.hiddenAt > 0
    ? Math.trunc(raw.hiddenAt)
    : undefined
  if (tags.length === 0 && !pinned && alias === undefined && note === undefined && hiddenAt === undefined) {
    return null
  }
  return {
    tags,
    pinned,
    ...(alias !== undefined ? { alias } : {}),
    ...(note !== undefined ? { note } : {}),
    ...(hiddenAt !== undefined ? { hiddenAt } : {}),
  }
}

function normalizeMetaMap(rawMap, { normalizeKey = (k) => String(k ?? '').trim(), allowAlias = false } = {}) {
  const out = {}
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return out
  for (const [rawKey, rawVal] of Object.entries(rawMap)) {
    const key = normalizeKey(rawKey)
    if (!key) continue
    const normalized = normalizeMetaEntry(rawVal, { allowAlias })
    if (normalized) out[key] = normalized
  }
  return out
}

export function normalizeSyncPrefs(value = {}) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const dormant = Number(input.hideDormantHours)
  const { tags, tagsInitialized } = normalizeTags(input)
  return {
    enabled: input.enabled !== false,
    syncMode: SYNC_MODES.has(input.syncMode) ? input.syncMode : DEFAULT_SYNC_PREFS.syncMode,
    syncAcp: input.syncAcp !== false,
    syncHerdr: input.syncHerdr !== false,
    hideShells: input.hideShells !== false,
    hideDormantHours: Number.isFinite(dormant) && dormant >= 0 ? dormant : DEFAULT_SYNC_PREFS.hideDormantHours,
    engineFilter: ENGINE_FILTERS.has(input.engineFilter) ? input.engineFilter : DEFAULT_SYNC_PREFS.engineFilter,
    statusFilter: STATUS_FILTERS.has(input.statusFilter) ? input.statusFilter : DEFAULT_SYNC_PREFS.statusFilter,
    tagFilter: listOfStrings(input.tagFilter),
    activeOnly: input.activeOnly === true,
    hiddenWorkspaces: listOfStrings(input.hiddenWorkspaces),
    hiddenSessions: listOfStrings(input.hiddenSessions),
    includedWorkspaces: listOfStrings(input.includedWorkspaces),
    tags,
    tagsInitialized,
    workspaceMeta: normalizeMetaMap(input.workspaceMeta, { normalizeKey: normalizeWorkspacePathKey, allowAlias: true }),
    sessionMeta: normalizeMetaMap(input.sessionMeta, { normalizeKey: (k) => String(k ?? '').trim(), allowAlias: false }),
  }
}

function resolvePrefsPath(options) {
  if (typeof options === 'string' && options.trim() !== '') return options.trim()
  if (typeof options?.prefsPath === 'string' && options.prefsPath.trim() !== '') return options.prefsPath.trim()
  return defaultPrefsPath(options && typeof options === 'object' ? options : undefined)
}

export async function loadWorkspaceSyncPrefs(options = {}) {
  const prefsPath = resolvePrefsPath(options)
  try {
    const raw = await fs.readFile(prefsPath, 'utf8')
    return normalizeSyncPrefs(JSON.parse(raw))
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.name !== 'SyntaxError') throw error
    return normalizeSyncPrefs(DEFAULT_SYNC_PREFS)
  }
}

export async function saveWorkspaceSyncPrefs(value, options = {}) {
  const prefsPath = resolvePrefsPath(options)
  const prefs = normalizeSyncPrefs(value)
  await fs.mkdir(path.dirname(prefsPath), { recursive: true })
  await fs.writeFile(prefsPath, JSON.stringify(prefs, null, 2) + '\n', 'utf8')
  return prefs
}

function itemKey(item = {}) {
  return String(item.key ?? item.sessionId ?? item.workspacePath ?? item.id ?? item.path ?? item.workspace ?? item.session ?? '').trim()
}

function isSessionKind(kind) {
  return kind === 'session' || kind === 'pane'
}

function resolveNow(options = {}) {
  if (typeof options?.now === 'function') {
    const v = Number(options.now())
    if (Number.isFinite(v) && v > 0) return Math.trunc(v)
  }
  if (typeof options?.now === 'number' && Number.isFinite(options.now) && options.now > 0) {
    return Math.trunc(options.now)
  }
  return Date.now()
}

export function applyUpsertSyncTag(prefsInput, tag) {
  const prefs = normalizeSyncPrefs(prefsInput)
  const normalized = normalizeTagEntry(tag)
  if (!normalized) return prefs
  const idx = prefs.tags.findIndex((t) => t.id === normalized.id)
  if (idx >= 0) {
    prefs.tags[idx] = normalized
  } else {
    prefs.tags.push(normalized)
  }
  prefs.tagsInitialized = true
  return normalizeSyncPrefs(prefs)
}

export function applyDeleteSyncTag(prefsInput, tagId) {
  const prefs = normalizeSyncPrefs(prefsInput)
  const cleanId = String(tagId ?? '').trim()
  if (!cleanId) return prefs
  prefs.tags = prefs.tags.filter((t) => t.id !== cleanId)
  prefs.tagsInitialized = true
  prefs.tagFilter = prefs.tagFilter.filter((id) => id !== cleanId)
  for (const [key, entry] of Object.entries(prefs.workspaceMeta)) {
    if (Array.isArray(entry.tags) && entry.tags.includes(cleanId)) {
      entry.tags = entry.tags.filter((id) => id !== cleanId)
      prefs.workspaceMeta[key] = entry
    }
  }
  for (const [key, entry] of Object.entries(prefs.sessionMeta)) {
    if (Array.isArray(entry.tags) && entry.tags.includes(cleanId)) {
      entry.tags = entry.tags.filter((id) => id !== cleanId)
      prefs.sessionMeta[key] = entry
    }
  }
  return normalizeSyncPrefs(prefs)
}

export function applyWorkspaceMetaPatch(prefsInput, wsKey, patch = {}) {
  const prefs = normalizeSyncPrefs(prefsInput)
  const key = normalizeWorkspacePathKey(wsKey)
  if (!key || !patch || typeof patch !== 'object') return prefs
  const current = prefs.workspaceMeta[key] ?? { tags: [], pinned: false }
  const next = { ...current }
  if (patch.tags !== undefined) next.tags = listOfStrings(patch.tags)
  if (patch.pinned !== undefined) next.pinned = Boolean(patch.pinned)
  if (patch.alias !== undefined) {
    if (patch.alias === null || String(patch.alias).trim() === '') delete next.alias
    else next.alias = String(patch.alias).trim().slice(0, 120)
  }
  if (patch.note !== undefined) {
    if (patch.note === null || String(patch.note).trim() === '') delete next.note
    else next.note = String(patch.note).trim().slice(0, 400)
  }
  if (patch.hiddenAt !== undefined) {
    if (patch.hiddenAt === null || patch.hiddenAt === false) delete next.hiddenAt
    else if (typeof patch.hiddenAt === 'number' && Number.isFinite(patch.hiddenAt) && patch.hiddenAt > 0) {
      next.hiddenAt = Math.trunc(patch.hiddenAt)
    }
  }
  const normalized = normalizeMetaEntry(next, { allowAlias: true })
  if (normalized) prefs.workspaceMeta[key] = normalized
  else delete prefs.workspaceMeta[key]
  return normalizeSyncPrefs(prefs)
}

export function applySessionMetaPatch(prefsInput, sKey, patch = {}) {
  const prefs = normalizeSyncPrefs(prefsInput)
  const key = String(sKey ?? '').trim()
  if (!key || !patch || typeof patch !== 'object') return prefs
  const current = prefs.sessionMeta[key] ?? { tags: [], pinned: false }
  const next = { ...current }
  if (patch.tags !== undefined) next.tags = listOfStrings(patch.tags)
  if (patch.pinned !== undefined) next.pinned = Boolean(patch.pinned)
  if (patch.note !== undefined) {
    if (patch.note === null || String(patch.note).trim() === '') delete next.note
    else next.note = String(patch.note).trim().slice(0, 400)
  }
  if (patch.hiddenAt !== undefined) {
    if (patch.hiddenAt === null || patch.hiddenAt === false) delete next.hiddenAt
    else if (typeof patch.hiddenAt === 'number' && Number.isFinite(patch.hiddenAt) && patch.hiddenAt > 0) {
      next.hiddenAt = Math.trunc(patch.hiddenAt)
    }
  }
  const normalized = normalizeMetaEntry(next, { allowAlias: false })
  if (normalized) prefs.sessionMeta[key] = normalized
  else delete prefs.sessionMeta[key]
  return normalizeSyncPrefs(prefs)
}

export function applyBatchUpdateWorkspaceSync(prefsInput, action, items = [], payload = {}, options = {}) {
  let prefs = normalizeSyncPrefs(prefsInput)
  const cleanAction = String(action ?? '').trim().toLowerCase()
  const list = Array.isArray(items) ? items : []
  if (!cleanAction || list.length === 0) return prefs
  const now = resolveNow(options)
  const tagIds = listOfStrings(
    payload?.tagIds ?? payload?.tags ?? (payload?.tagId ? [payload.tagId] : []),
  )

  for (const item of list) {
    const kind = item?.kind ?? item?.type ?? 'workspace'
    const rawKey = itemKey(item)
    if (!rawKey) continue
    const isSession = isSessionKind(kind)
    const normWsKey = normalizeWorkspacePathKey(rawKey)

    if (cleanAction === 'hide') {
      if (isSession) {
        prefs.hiddenSessions = listOfStrings([...prefs.hiddenSessions, rawKey])
        prefs = applySessionMetaPatch(prefs, rawKey, { hiddenAt: now })
      } else {
        prefs.hiddenWorkspaces = listOfStrings([...prefs.hiddenWorkspaces, rawKey])
        prefs = applyWorkspaceMetaPatch(prefs, normWsKey, { hiddenAt: now })
      }
    } else if (cleanAction === 'unhide') {
      if (isSession) {
        prefs.hiddenSessions = prefs.hiddenSessions.filter((v) => v !== rawKey)
        prefs = applySessionMetaPatch(prefs, rawKey, { hiddenAt: null })
      } else {
        prefs.hiddenWorkspaces = prefs.hiddenWorkspaces.filter((v) => v !== rawKey && normalizeWorkspacePathKey(v) !== normWsKey)
        prefs = applyWorkspaceMetaPatch(prefs, normWsKey, { hiddenAt: null })
      }
    } else if (cleanAction === 'tag') {
      if (tagIds.length === 0) continue
      if (isSession) {
        const cur = prefs.sessionMeta[rawKey]?.tags ?? []
        prefs = applySessionMetaPatch(prefs, rawKey, { tags: [...cur, ...tagIds] })
      } else {
        const cur = prefs.workspaceMeta[normWsKey]?.tags ?? []
        prefs = applyWorkspaceMetaPatch(prefs, normWsKey, { tags: [...cur, ...tagIds] })
      }
    } else if (cleanAction === 'untag') {
      if (tagIds.length === 0) continue
      const removeSet = new Set(tagIds)
      if (isSession) {
        const cur = prefs.sessionMeta[rawKey]?.tags ?? []
        prefs = applySessionMetaPatch(prefs, rawKey, { tags: cur.filter((id) => !removeSet.has(id)) })
      } else {
        const cur = prefs.workspaceMeta[normWsKey]?.tags ?? []
        prefs = applyWorkspaceMetaPatch(prefs, normWsKey, { tags: cur.filter((id) => !removeSet.has(id)) })
      }
    } else if (cleanAction === 'pin') {
      if (isSession) prefs = applySessionMetaPatch(prefs, rawKey, { pinned: true })
      else prefs = applyWorkspaceMetaPatch(prefs, normWsKey, { pinned: true })
    } else if (cleanAction === 'unpin') {
      if (isSession) prefs = applySessionMetaPatch(prefs, rawKey, { pinned: false })
      else prefs = applyWorkspaceMetaPatch(prefs, normWsKey, { pinned: false })
    } else if (cleanAction === 'whitelist-add') {
      const wsTarget = isSession ? normalizeWorkspacePathKey(item?.workspacePath ?? item?.cwd ?? '') : rawKey
      if (wsTarget) prefs.includedWorkspaces = listOfStrings([...prefs.includedWorkspaces, wsTarget])
    } else if (cleanAction === 'whitelist-remove') {
      const wsTarget = isSession ? normalizeWorkspacePathKey(item?.workspacePath ?? item?.cwd ?? '') : normWsKey
      if (wsTarget) {
        prefs.includedWorkspaces = prefs.includedWorkspaces.filter((v) => v !== wsTarget && normalizeWorkspacePathKey(v) !== wsTarget)
      }
    }
  }
  return normalizeSyncPrefs(prefs)
}

export async function upsertSyncTag(tag, options = {}) {
  const prefs = await loadWorkspaceSyncPrefs(options)
  const next = applyUpsertSyncTag(prefs, tag)
  return saveWorkspaceSyncPrefs(next, options)
}

export async function deleteSyncTag(tagId, options = {}) {
  const prefs = await loadWorkspaceSyncPrefs(options)
  const next = applyDeleteSyncTag(prefs, tagId)
  return saveWorkspaceSyncPrefs(next, options)
}

export async function updateWorkspaceMeta(wsKey, patch, options = {}) {
  const prefs = await loadWorkspaceSyncPrefs(options)
  const next = applyWorkspaceMetaPatch(prefs, wsKey, patch)
  return saveWorkspaceSyncPrefs(next, options)
}

export async function updateSessionMeta(sKey, patch, options = {}) {
  const prefs = await loadWorkspaceSyncPrefs(options)
  const next = applySessionMetaPatch(prefs, sKey, patch)
  return saveWorkspaceSyncPrefs(next, options)
}

export async function batchUpdateWorkspaceSync(action, items, payload = {}, options = {}) {
  const prefs = await loadWorkspaceSyncPrefs(options)
  const next = applyBatchUpdateWorkspaceSync(prefs, action, items, payload, options)
  return saveWorkspaceSyncPrefs(next, options)
}

export async function hideWorkspaceSyncItem(item, options = {}) {
  const prefs = await loadWorkspaceSyncPrefs(options)
  const kind = item?.kind ?? item?.type
  const key = itemKey(item)
  if (!key) return prefs
  const now = resolveNow(options)
  let next = prefs
  if (isSessionKind(kind)) {
    next.hiddenSessions = listOfStrings([...next.hiddenSessions, key])
    next = applySessionMetaPatch(next, key, { hiddenAt: now })
  } else {
    next.hiddenWorkspaces = listOfStrings([...next.hiddenWorkspaces, key])
    next = applyWorkspaceMetaPatch(next, normalizeWorkspacePathKey(key), { hiddenAt: now })
  }
  return saveWorkspaceSyncPrefs(next, options)
}

export async function unhideWorkspaceSyncItem(item, options = {}) {
  const prefs = await loadWorkspaceSyncPrefs(options)
  const kind = item?.kind ?? item?.type
  const key = itemKey(item)
  if (!key) return prefs
  let next = prefs
  if (isSessionKind(kind)) {
    next.hiddenSessions = next.hiddenSessions.filter((value) => value !== key)
    next = applySessionMetaPatch(next, key, { hiddenAt: null })
  } else {
    const normKey = normalizeWorkspacePathKey(key)
    next.hiddenWorkspaces = next.hiddenWorkspaces.filter((value) => value !== key && normalizeWorkspacePathKey(value) !== normKey)
    next = applyWorkspaceMetaPatch(next, normKey, { hiddenAt: null })
  }
  return saveWorkspaceSyncPrefs(next, options)
}

function firstValue(...values) {
  return values.find((value) => value !== undefined && value !== null && String(value).trim() !== '')
}

function workspaceKey(pane) {
  return String(firstValue(pane?.workspacePath, pane?.workspaceKey, pane?.workspace, pane?.cwd, pane?.path) ?? '').trim()
}

function sessionKey(pane) {
  return String(firstValue(pane?.paneId, pane?.id, pane?.sessionId, pane?.session) ?? '').trim()
}

function sessionMetaForItem(item, prefs) {
  const candidates = [item?.sessionId, item?.paneId, item?.id, item?.session]
    .map((v) => String(v ?? '').trim())
    .filter(Boolean)
  for (const key of candidates) {
    if (prefs.sessionMeta[key]) return prefs.sessionMeta[key]
  }
  return null
}

function workspaceMetaForItem(item, prefs) {
  const raw = workspaceKey(item)
  if (!raw) return null
  const norm = normalizeWorkspacePathKey(raw)
  return prefs.workspaceMeta[norm] ?? prefs.workspaceMeta[raw] ?? null
}

export function resolveEffectiveTags(item = {}, prefs = DEFAULT_SYNC_PREFS) {
  const normalized = normalizeSyncPrefs(prefs)
  const tagMap = new Map(normalized.tags.map((t) => [t.id, t]))
  const isWorkspaceOnly = item?.kind === 'workspace' || item?.type === 'workspace' || !sessionKey(item)
  const wsMeta = workspaceMetaForItem(item, normalized)
  const wsTagIds = Array.isArray(wsMeta?.tags) ? wsMeta.tags : []

  if (isWorkspaceOnly) {
    const out = []
    const seen = new Set()
    for (const id of wsTagIds) {
      if (seen.has(id)) continue
      const def = tagMap.get(id)
      if (!def) continue
      seen.add(id)
      out.push({ id: def.id, label: def.label, color: def.color, inherited: false })
    }
    return out
  }

  const sMeta = sessionMetaForItem(item, normalized)
  const ownTagIds = Array.isArray(sMeta?.tags) ? sMeta.tags : []
  const out = []
  const seen = new Set()

  for (const id of wsTagIds) {
    if (seen.has(id)) continue
    const def = tagMap.get(id)
    if (!def) continue
    seen.add(id)
    out.push({ id: def.id, label: def.label, color: def.color, inherited: true })
  }
  for (const id of ownTagIds) {
    if (seen.has(id)) continue
    const def = tagMap.get(id)
    if (!def) continue
    seen.add(id)
    out.push({ id: def.id, label: def.label, color: def.color, inherited: false })
  }
  return out
}

function paneEngine(pane) {
  const raw = firstValue(pane?.engine, pane?.engineId, pane?.runtime, pane?.provider, pane?.source, pane?.agent?.engine, pane?.agent?.kind, pane?.kind)
  const value = String(raw ?? '').toLowerCase()
  if (value.includes('acp')) return 'acp'
  if (value.includes('herdr')) return 'herdr'
  if (value.includes('dsh') || value.includes('agent') || value.includes('codex') || value.includes('claude') || value.includes('pi')) return 'dsh'
  return value
}

function isShell(pane) {
  const value = String(firstValue(pane?.engine, pane?.engineId, pane?.kind, pane?.type, pane?.agent?.kind) ?? '').toLowerCase()
  return value === 'shell' || value === 'terminal' || value === 'bash' || value === 'zsh' || value === 'sh' || pane?.isShell === true || pane?.agent === null
}

function activityTime(pane) {
  const value = firstValue(pane?.lastActivityAt, pane?.lastActiveAt, pane?.activityAt, pane?.outputAt, pane?.stateSince, pane?.updatedAt, pane?.lastSeenAt, pane?.createdAt)
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value
  const parsed = Date.parse(String(value ?? ''))
  return Number.isFinite(parsed) ? parsed : null
}

function isActive(pane, now, dormantHours) {
  if (pane?.active === true || pane?.focused === true || pane?.status === 'active' || pane?.status === 'working' || pane?.status === 'running' || pane?.status === 'blocked') return true
  const at = activityTime(pane)
  if (at === null) return null
  return now - at <= dormantHours * 60 * 60 * 1000
}

function matchesStatusFilter(pane, statusFilter, normalizedPrefs) {
  if (statusFilter === 'all') return true
  const st = String(pane?.status ?? '').toLowerCase()
  if (statusFilter === 'working') {
    return pane?.active === true || st === 'working' || st === 'running' || st === 'active'
  }
  if (statusFilter === 'blocked') {
    return st === 'blocked' || st === 'waiting_approval' || pane?.blocked === true || pane?.pendingApproval === true
  }
  if (statusFilter === 'pinned') {
    if (pane?.pinned === true) return true
    const sMeta = sessionMetaForItem(pane, normalizedPrefs)
    if (sMeta?.pinned === true) return true
    const wsMeta = workspaceMetaForItem(pane, normalizedPrefs)
    if (wsMeta?.pinned === true) return true
    return false
  }
  return true
}

export function shouldShowPaneInWorkspace(pane = {}, prefs = DEFAULT_SYNC_PREFS, now = Date.now()) {
  const normalized = normalizeSyncPrefs(prefs)
  if (!normalized.enabled) return false
  const workspace = workspaceKey(pane)
  const normWorkspace = normalizeWorkspacePathKey(workspace)
  const session = sessionKey(pane)
  if (
    normalized.hiddenWorkspaces.some((w) => w === workspace || normalizeWorkspacePathKey(w) === normWorkspace)
    || normalized.hiddenSessions.includes(session)
    || (pane?.sessionId && normalized.hiddenSessions.includes(String(pane.sessionId)))
  ) {
    return false
  }
  if (normalized.hideShells && isShell(pane)) return false
  if (
    normalized.syncMode === 'whitelist'
    && !normalized.includedWorkspaces.some((w) => w === workspace || normalizeWorkspacePathKey(w) === normWorkspace)
  ) {
    return false
  }
  const engine = paneEngine(pane)
  if (engine === 'acp' && normalized.syncAcp === false) return false
  if (engine === 'herdr' && normalized.syncHerdr === false) return false
  if (normalized.engineFilter !== 'all' && engine !== normalized.engineFilter) return false
  if (normalized.tagFilter.length > 0) {
    const effective = resolveEffectiveTags(pane, normalized)
    const filterSet = new Set(normalized.tagFilter)
    if (!effective.some((tag) => filterSet.has(tag.id))) return false
  }
  if (!matchesStatusFilter(pane, normalized.statusFilter, normalized)) return false
  const active = isActive(pane, now, normalized.hideDormantHours)
  if (normalized.activeOnly && active !== true) return false
  if (normalized.syncMode === 'active-24h' && active === false) return false
  return true
}

export { DEFAULT_PREFS_PATH }
