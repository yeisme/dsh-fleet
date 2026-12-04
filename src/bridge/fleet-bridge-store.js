import { useSyncExternalStore } from 'react'
import { createFleetApiClient } from '../sdk/fleet-api-client.js'
import { getSharedFleetStore } from '../fleet/store-client.js'

const FILTERS = new Set(['all', 'dsh', 'herdr', 'acp'])
const STATUS_FILTERS = new Set(['all', 'working', 'blocked', 'pinned'])
export const TAG_COLORS = Object.freeze(['blue', 'indigo', 'purple', 'emerald', 'amber', 'rose', 'teal', 'slate'])
export const PRESET_TAGS = Object.freeze([
  Object.freeze({ id: 'main-dev', label: '主力开发', color: 'blue' }),
  Object.freeze({ id: 'research', label: '调研', color: 'purple' }),
  Object.freeze({ id: 'review', label: '审校', color: 'amber' }),
  Object.freeze({ id: 'followup', label: '待跟进', color: 'rose' }),
  Object.freeze({ id: 'archive-ref', label: '归档参考', color: 'slate' }),
])
const DEFAULT_FILTER = Object.freeze({
  engineFilter: 'all',
  activeOnly: false,
  hideShells: false,
  statusFilter: 'all',
  tagFilter: Object.freeze([]),
  syncAcp: true,
  syncHerdr: true,
})
const FLEET_BRIDGE_ID_RE = /^fleet-(herdr|acp)-/i
const FRESH_SPAWN_GRACE_MS = 8000
const api = createFleetApiClient()
const serverBindings = new Map()
const bindings = new Map()
const archivedBindings = new Map()
const knownBindings = new Map()
const descriptorCache = new Map()
const sessionTagsCache = new Map()
const workspaceMetaCache = new Map()
const panes = new Map()
const freshSpawns = new Map()
const hiddenSessions = new Set()
const hiddenWorkspaces = new Set()
const sessionTabs = new Map()
const sessionRefreshSeqs = new Map()
const sessionHandlers = new Map()
const listeners = new Set()
const dismissedNotices = new Set()
let activePanesSnapshot = Object.freeze([])
let workspaceCatalogSnapshot = Object.freeze([])
let sidebarCountsSnapshot = Object.freeze({
  acp: 0,
  herdr: 0,
  dsh: 0,
  total: 0,
  working: 0,
  blocked: 0,
  pinned: 0,
  hiddenWorkspaces: 0,
  hiddenSessions: 0,
  hidden: 0,
})
let filterState = { ...DEFAULT_FILTER, tagFilter: [] }
let workspaceSyncPrefs = createDefaultWorkspaceSyncPrefs()
let sharedUnsubscribe = null
let sharedSnapshot = null
let serverLoadPending = null
let serverLoadInitiated = false
let serverBindingsLoaded = false
let bridgeNavigator = null
let bridgeNativeDshStarter = null

function normalizeTagColor(color) {
  const c = String(color ?? '').trim().toLowerCase()
  return TAG_COLORS.includes(c) ? c : 'blue'
}

function normalizeTagList(rawTags, tagsInitialized = false) {
  if (!Array.isArray(rawTags)) {
    return tagsInitialized ? [] : PRESET_TAGS.map((t) => ({ ...t }))
  }
  const seen = new Set()
  const out = []
  for (const item of rawTags) {
    if (!item || typeof item !== 'object') continue
    const id = String(item.id ?? '').trim()
    const label = String(item.label ?? '').trim()
    if (!id || !label || seen.has(id)) continue
    seen.add(id)
    out.push({ id, label, color: normalizeTagColor(item.color) })
  }
  if (out.length === 0 && !tagsInitialized) {
    return PRESET_TAGS.map((t) => ({ ...t }))
  }
  return out
}

function normalizeStringArray(arr) {
  if (!Array.isArray(arr)) return []
  const out = []
  const seen = new Set()
  for (const v of arr) {
    const s = String(v ?? '').trim()
    if (!s || seen.has(s)) continue
    seen.add(s)
    out.push(s)
  }
  return out
}

function normalizeMetaMap(raw, isWorkspace = false) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k ?? '').trim()
    if (!key || !v || typeof v !== 'object') continue
    out[key] = {
      tags: normalizeStringArray(v.tags),
      pinned: v.pinned === true,
      ...(isWorkspace && typeof v.alias === 'string' && v.alias.trim() ? { alias: v.alias.trim() } : {}),
      ...(typeof v.note === 'string' && v.note.trim() ? { note: v.note.trim() } : {}),
      ...(Number.isFinite(Number(v.hiddenAt)) && Number(v.hiddenAt) > 0 ? { hiddenAt: Number(v.hiddenAt) } : {}),
    }
  }
  return out
}

function createDefaultWorkspaceSyncPrefs() {
  return Object.freeze({
    enabled: true,
    syncMode: 'active-24h',
    hideShells: true,
    hideDormantHours: 24,
    engineFilter: 'all',
    activeOnly: false,
    statusFilter: 'all',
    tagFilter: [],
    syncAcp: true,
    syncHerdr: true,
    tags: PRESET_TAGS.map((t) => ({ ...t })),
    tagsInitialized: false,
    workspaceMeta: {},
    sessionMeta: {},
    hiddenWorkspaces: [],
    hiddenSessions: [],
    includedWorkspaces: [],
  })
}

function normalizeWorkspaceSyncPrefs(raw, fallback = workspaceSyncPrefs) {
  const base = fallback && typeof fallback === 'object' ? fallback : createDefaultWorkspaceSyncPrefs()
  if (!raw || typeof raw !== 'object') return base
  const tagsInitialized = typeof raw.tagsInitialized === 'boolean'
    ? raw.tagsInitialized
    : (Array.isArray(raw.tags) && raw.tags.length > 0 ? true : base.tagsInitialized === true)
  const tags = Array.isArray(raw.tags)
    ? normalizeTagList(raw.tags, tagsInitialized)
    : (Array.isArray(base.tags) ? base.tags : PRESET_TAGS.map((t) => ({ ...t })))
  return Object.freeze({
    ...base,
    enabled: raw.enabled === undefined ? base.enabled !== false : raw.enabled !== false,
    syncMode: typeof raw.syncMode === 'string' && raw.syncMode.trim() ? raw.syncMode.trim() : base.syncMode,
    hideShells: typeof raw.hideShells === 'boolean' ? raw.hideShells : base.hideShells,
    hideDormantHours: Number.isFinite(Number(raw.hideDormantHours)) ? Number(raw.hideDormantHours) : base.hideDormantHours,
    engineFilter: FILTERS.has(raw.engineFilter) ? raw.engineFilter : base.engineFilter,
    activeOnly: typeof raw.activeOnly === 'boolean' ? raw.activeOnly : base.activeOnly,
    statusFilter: STATUS_FILTERS.has(raw.statusFilter) ? raw.statusFilter : base.statusFilter,
    tagFilter: Array.isArray(raw.tagFilter) ? normalizeStringArray(raw.tagFilter) : (base.tagFilter || []),
    syncAcp: typeof raw.syncAcp === 'boolean' ? raw.syncAcp : base.syncAcp !== false,
    syncHerdr: typeof raw.syncHerdr === 'boolean' ? raw.syncHerdr : base.syncHerdr !== false,
    tags,
    tagsInitialized,
    workspaceMeta: raw.workspaceMeta && typeof raw.workspaceMeta === 'object'
      ? normalizeMetaMap(raw.workspaceMeta, true)
      : (base.workspaceMeta || {}),
    sessionMeta: raw.sessionMeta && typeof raw.sessionMeta === 'object'
      ? normalizeMetaMap(raw.sessionMeta, false)
      : (base.sessionMeta || {}),
    hiddenWorkspaces: Array.isArray(raw.hiddenWorkspaces) ? normalizeStringArray(raw.hiddenWorkspaces) : (base.hiddenWorkspaces || []),
    hiddenSessions: Array.isArray(raw.hiddenSessions) ? normalizeStringArray(raw.hiddenSessions) : (base.hiddenSessions || []),
    includedWorkspaces: Array.isArray(raw.includedWorkspaces) ? normalizeStringArray(raw.includedWorkspaces) : (base.includedWorkspaces || []),
  })
}

function invalidateDerivedCaches() {
  descriptorCache.clear()
  sessionTagsCache.clear()
  workspaceMetaCache.clear()
  rebuildSidebarCounts()
}

function isBindingPinned(binding) {
  if (!binding) return false
  const sid = String(binding.sessionId ?? '').trim()
  if (sid && workspaceSyncPrefs.sessionMeta?.[sid]?.pinned === true) return true
  const wsPath = String(binding.workspacePath || binding.cwd || binding.worktree || '').trim()
  if (wsPath && workspaceSyncPrefs.workspaceMeta?.[wsPath]?.pinned === true) return true
  return false
}

function rebuildSidebarCounts() {
  let acp = 0
  let herdr = 0
  let working = 0
  let blocked = 0
  let pinned = 0
  for (const b of bindings.values()) {
    if (!b) continue
    if (hiddenSessions.has(String(b.sessionId))) continue
    const wsKey = String(b.workspacePath || b.cwd || b.worktree || '').trim()
    if (wsKey && hiddenWorkspaces.has(wsKey)) continue
    if (b.engine === 'acp') acp += 1
    else if (b.engine === 'herdr') herdr += 1
    const st = String(b.status ?? 'idle').toLowerCase()
    if (st === 'working' || st === 'running') working += 1
    if (st === 'blocked') blocked += 1
    if (isBindingPinned(b)) pinned += 1
  }
  let dsh = 0
  for (const ws of workspaceCatalogSnapshot) {
    if (Number.isFinite(Number(ws?.dshCount))) dsh += Number(ws.dshCount)
  }
  sidebarCountsSnapshot = Object.freeze({
    acp,
    herdr,
    dsh,
    total: acp + herdr,
    working,
    blocked,
    pinned,
    hiddenWorkspaces: hiddenWorkspaces.size,
    hiddenSessions: hiddenSessions.size,
    hidden: hiddenWorkspaces.size + hiddenSessions.size,
  })
}

function markFreshSpawn(sessionId, paneId = null, pane = null, ttlMs = FRESH_SPAWN_GRACE_MS) {
  const id = String(sessionId ?? '').trim()
  if (!id) return
  freshSpawns.set(id, {
    expiresAt: Date.now() + Math.max(0, Number(ttlMs) || FRESH_SPAWN_GRACE_MS),
    paneId: paneId ? String(paneId) : null,
    pane: pane && typeof pane === 'object' ? pane : null,
  })
}

function isFreshSpawnSession(sessionId, now = Date.now()) {
  const id = String(sessionId ?? '').trim()
  if (!id) return false
  const entry = freshSpawns.get(id)
  if (!entry) return false
  if (now > entry.expiresAt) {
    freshSpawns.delete(id)
    return false
  }
  return true
}

function hasLoadedLiveSnapshot() {
  return Boolean(sharedSnapshot && (Array.isArray(sharedSnapshot?.state?.panes) || Array.isArray(sharedSnapshot?.panes)))
}

export function isFleetBridgeSessionId(sessionId) {
  return typeof sessionId === 'string' && FLEET_BRIDGE_ID_RE.test(sessionId.trim())
}

export function isHerdrBridgeSession(sessionId) {
  const id = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!id) return false
  if (/^fleet-herdr-/i.test(id)) return true
  if (/^fleet-acp-/i.test(id)) return false
  const hit = bindings.get(id) ?? archivedBindings.get(id) ?? knownBindings.get(id) ?? null
  return hit?.engine === 'herdr'
}

export function isAcpBridgeSession(sessionId) {
  const id = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!id) return false
  if (/^fleet-acp-/i.test(id)) return true
  if (/^fleet-herdr-/i.test(id)) return false
  const hit = bindings.get(id) ?? archivedBindings.get(id) ?? knownBindings.get(id) ?? null
  return hit?.engine === 'acp'
}

function normalizeFlatOptions(rawList, defaultGroup = '') {
  const out = []
  const seen = new Set()
  const walk = (items, currentGroup) => {
    if (!Array.isArray(items)) return
    for (const entry of items) {
      if (!entry || typeof entry !== 'object') continue
      if (Array.isArray(entry.options)) {
        const nextGroup = String(entry.name ?? entry.label ?? entry.group ?? '').trim() || currentGroup
        walk(entry.options, nextGroup)
        continue
      }
      const value = String(entry.value ?? entry.modelId ?? entry.modeId ?? entry.id ?? '').trim()
      if (!value || seen.has(value)) continue
      seen.add(value)
      const label = String(entry.label ?? entry.name ?? value).trim() || value
      const description = typeof entry.description === 'string' ? entry.description.trim() : ''
      const group = String(entry.group ?? currentGroup ?? '').trim()
      out.push({
        value,
        label,
        ...(description ? { description } : {}),
        ...(group ? { group } : {}),
      })
    }
  }
  walk(rawList, defaultGroup)
  return out
}

export function extractRuntimeOptions(runtime) {
  if (!runtime || typeof runtime !== 'object') {
    return {
      currentModelId: '',
      currentModelLabel: '',
      currentModeId: '',
      currentModeLabel: '',
      currentThoughtLevel: '',
      currentThoughtLabel: '',
      modelConfigId: null,
      modeConfigId: null,
      thoughtLevelConfigId: null,
      modelOptions: [],
      modeOptions: [],
      thoughtLevelOptions: [],
    }
  }

  const configOptions = Array.isArray(runtime.configOptions) ? runtime.configOptions : []
  const rawModelCfg = configOptions.find((o) => o && typeof o === 'object' && (o.category === 'model' || o.id === 'model')) || null
  const rawModeCfg = configOptions.find((o) => o && typeof o === 'object' && (o.category === 'mode' || o.id === 'mode')) || null
  const rawThoughtCfg = configOptions.find((o) => o && typeof o === 'object' && (o.category === 'thought_level' || ['thought_level', 'reasoning_effort', 'reasoning', 'effort'].includes(String(o.id ?? '').toLowerCase()))) || null

  const modelConfigId = runtime.modelConfigId
    ? String(runtime.modelConfigId)
    : (rawModelCfg?.id ? String(rawModelCfg.id) : null)
  const modeConfigId = runtime.modeConfigId
    ? String(runtime.modeConfigId)
    : (rawModeCfg?.id ? String(rawModeCfg.id) : null)
  const thoughtLevelConfigId = runtime.thoughtLevelConfigId
    ? String(runtime.thoughtLevelConfigId)
    : (rawThoughtCfg?.id ? String(rawThoughtCfg.id) : null)

  let modelOptions = []
  if (Array.isArray(runtime.modelOptions) && runtime.modelOptions.length > 0) {
    modelOptions = normalizeFlatOptions(runtime.modelOptions)
  } else if (rawModelCfg && Array.isArray(rawModelCfg.options) && rawModelCfg.options.length > 0) {
    modelOptions = normalizeFlatOptions(rawModelCfg.options)
  } else if (runtime.models) {
    const rawModels = Array.isArray(runtime.models)
      ? runtime.models
      : (Array.isArray(runtime.models.availableModels) ? runtime.models.availableModels : [])
    modelOptions = normalizeFlatOptions(rawModels)
  }

  let modeOptions = []
  if (Array.isArray(runtime.modeOptions) && runtime.modeOptions.length > 0) {
    modeOptions = normalizeFlatOptions(runtime.modeOptions)
  } else if (rawModeCfg && Array.isArray(rawModeCfg.options) && rawModeCfg.options.length > 0) {
    modeOptions = normalizeFlatOptions(rawModeCfg.options)
  } else if (runtime.modes) {
    const rawModes = Array.isArray(runtime.modes)
      ? runtime.modes
      : (Array.isArray(runtime.modes.availableModes) ? runtime.modes.availableModes : [])
    modeOptions = normalizeFlatOptions(rawModes)
  }

  const currentModelId = String(
    runtime.currentModelId
    ?? rawModelCfg?.currentValue
    ?? runtime.models?.currentModelId
    ?? runtime.models?.current
    ?? runtime.models?.modelId
    ?? '',
  ).trim()

  const currentModeId = String(
    runtime.currentModeId
    ?? rawModeCfg?.currentValue
    ?? runtime.modes?.currentModeId
    ?? runtime.modes?.current
    ?? runtime.modes?.modeId
    ?? '',
  ).trim()

  let thoughtLevelOptions = []
  if (Array.isArray(runtime.thoughtLevelOptions) && runtime.thoughtLevelOptions.length > 0) {
    thoughtLevelOptions = normalizeFlatOptions(runtime.thoughtLevelOptions)
  } else if (rawThoughtCfg && Array.isArray(rawThoughtCfg.options) && rawThoughtCfg.options.length > 0) {
    thoughtLevelOptions = normalizeFlatOptions(rawThoughtCfg.options)
  }

  const currentThoughtLevel = String(
    runtime.currentThoughtLevel
    ?? rawThoughtCfg?.currentValue
    ?? '',
  ).trim()

  const matchedModel = currentModelId ? modelOptions.find((opt) => opt.value === currentModelId) : null
  const matchedMode = currentModeId ? modeOptions.find((opt) => opt.value === currentModeId) : null
  const matchedThought = currentThoughtLevel ? thoughtLevelOptions.find((opt) => opt.value === currentThoughtLevel) : null

  const currentModelLabel = String(matchedModel?.label ?? runtime.model ?? currentModelId ?? '').trim()
  const currentModeLabel = String(matchedMode?.label ?? runtime.mode ?? currentModeId ?? '').trim()
  const currentThoughtLabel = String(matchedThought?.label ?? runtime.thoughtLevel ?? currentThoughtLevel ?? '').trim()

  return {
    currentModelId,
    currentModelLabel,
    currentModeId,
    currentModeLabel,
    currentThoughtLevel,
    currentThoughtLabel,
    modelConfigId,
    modeConfigId,
    thoughtLevelConfigId,
    modelOptions,
    modeOptions,
    thoughtLevelOptions,
  }
}

function inferEngineFromSessionId(sessionId) {
  return /^fleet-acp-/i.test(String(sessionId ?? '').trim()) ? 'acp' : 'herdr'
}

function inferFallbackAgentKind(sessionId, engine) {
  const lower = String(sessionId ?? '').toLowerCase()
  if (engine === 'acp') {
    if (lower.includes('opencode')) return 'opencode'
    if (lower.includes('gemini')) return 'gemini'
    if (lower.includes('dsh')) return 'dsh'
    if (lower.includes('claude')) return 'claude'
    if (lower.includes('codex')) return 'codex'
    return 'acp'
  }
  return 'herdr'
}

function inferFallbackTitle(sessionId, engine) {
  const suffix = String(sessionId ?? '').trim().replace(FLEET_BRIDGE_ID_RE, '').trim()
  if (suffix) return suffix
  return engine === 'acp' ? 'ACP 会话' : 'Herdr 会话'
}

function isOfflineStatus(status) {
  const s = String(status ?? '').trim().toLowerCase()
  return s === 'stopped' || s === 'offline' || s === 'disconnected'
}

export function normalizeBridgeTab(tab) {
  const value = String(tab ?? '').trim().toLowerCase()
  if (value === 'terminal' || value === 'tui' || value === 'screen' || value === 'interactive') return 'terminal'
  if (value === 'diff' || value === 'changes' || value === 'change') return 'diff'
  return 'transcript'
}

function emit() {
  for (const listener of listeners) {
    try { listener() } catch { /* isolate a stale host subscriber */ }
  }
}

function setFilterAttribute(next) {
  try {
    const docEl = globalThis.document?.documentElement
    if (!docEl?.setAttribute) return
    const value = next.engineFilter === 'all' && !next.activeOnly
      ? 'all'
      : next.engineFilter + ':' + (next.activeOnly ? 'active' : 'all')
    docEl.setAttribute('data-fl-ws-filter', value)
    docEl.setAttribute('data-fl-ws-status', STATUS_FILTERS.has(next.statusFilter) ? next.statusFilter : 'all')
    const tags = Array.isArray(next.tagFilter) ? next.tagFilter : []
    docEl.setAttribute('data-fl-ws-tag-active', tags.length > 0 ? 'true' : 'false')
    docEl.setAttribute('data-fl-ws-tags', tags.join(','))
  } catch { /* document is unavailable during SSR and tests */ }
}

function normalizeEngine(pane = {}, source = '') {
  const raw = String(
    pane.engine
    ?? pane.engineType
    ?? pane.bridge?.engine
    ?? pane.source
    ?? pane.transport
    ?? pane.agent?.session?.source
    ?? pane.agent?.session?.kind
    ?? source
    ?? '',
  ).trim().toLowerCase()
  if (raw.includes('acp')) return 'acp'
  if (raw.includes('herdr') || pane.bridge === true || pane.bridge?.kind === 'herdr') return 'herdr'
  if (raw === 'dsh' || raw.includes('deepseek')) return 'dsh'
  return raw || (pane.agent?.session ? 'herdr' : '')
}

function isBridgePane(pane = {}) {
  if (!pane || typeof pane !== 'object') return false
  if (pane.bridge === false || pane.bridged === false) return false
  const engine = normalizeEngine(pane)
  const explicit = pane.bridge === true || pane.bridged === true || pane.sessionSurface === 'fleet'
    || pane.sessionId || pane.bridge?.sessionId || pane.acpSessionId
    || pane.agent?.session?.source
  const source = String(pane.source ?? pane.transport ?? pane.kind ?? pane.agent?.session?.source ?? '').toLowerCase()
  return Boolean(explicit && (engine === 'herdr' || engine === 'acp' || source.includes('herdr') || source.includes('acp')))
}

function paneSessionId(pane) {
  const id = pane?.sessionId ?? pane?.bridge?.sessionId ?? pane?.acpSessionId ?? pane?.agent?.session?.id ?? pane?.id
  return id === undefined || id === null || String(id).trim() === '' ? null : String(id)
}

function normalizeBinding(pane, sessionId = paneSessionId(pane)) {
  if (!sessionId || !isBridgePane(pane)) return null
  const engine = normalizeEngine(pane)
  const agent = pane.agent && typeof pane.agent === 'object' ? pane.agent : {}
  return {
    ...pane.bridge,
    sessionId,
    paneId: String(pane.id ?? sessionId),
    engine,
    engineType: engine,
    agentKind: pane.agentKind ?? agent.kind ?? agent.name ?? (engine === 'acp' ? 'opencode' : 'default'),
    status: pane.status ?? 'idle',
    active: pane.status === 'working' || pane.status === 'blocked' || pane.active === true,
    branch: pane.branch ?? pane.git?.branch ?? pane.worktree?.branch ?? null,
    worktree: typeof pane.worktree === 'string' ? pane.worktree : pane.worktree?.path ?? pane.cwd ?? null,
    summary: pane.summary ?? pane.title ?? pane.lastOutput ?? '',
    isShell: pane.agent === null || pane.kind === 'shell' || pane.type === 'shell',
    pane,
  }
}

function normalizeServerBinding(raw) {
  const sessionId = raw?.sessionId ? String(raw.sessionId).trim() : ''
  if (!sessionId) return null
  const paneId = String(raw.paneId ?? sessionId)
  const livePane = panes.get(paneId) ?? null
  const engine = raw.runtime === 'acp' || raw.engine === 'acp' || /^fleet-acp-/i.test(sessionId) ? 'acp' : 'herdr'
  const status = livePane?.status ?? raw.status ?? 'idle'
  const agent = livePane?.agent && typeof livePane.agent === 'object' ? livePane.agent : {}
  const tabBadge = livePane?.tabLabel || raw.tabId || ''
  const cwd = livePane?.cwd ?? raw.cwd ?? raw.workspacePath ?? ''
  return {
    ...raw,
    sessionId,
    paneId,
    engine,
    engineType: engine,
    agentKind: livePane?.agentKind ?? agent.kind ?? raw.agentKind ?? (engine === 'acp' ? 'opencode' : 'default'),
    tabLabel: tabBadge,
    title: livePane?.agent?.display || livePane?.title || raw.title || paneId,
    status,
    active: status === 'working' || status === 'blocked' || livePane?.active === true,
    cwd,
    workspacePath: raw.workspacePath ?? cwd,
    branch: livePane?.branch ?? livePane?.git?.branch ?? raw.branch ?? null,
    worktree: (typeof livePane?.worktree === 'string' ? livePane.worktree : livePane?.worktree?.path) ?? livePane?.cwd ?? raw.cwd ?? raw.workspacePath ?? raw.worktree ?? null,
    summary: livePane?.summary ?? livePane?.title ?? raw.title ?? '',
    isShell: livePane ? (livePane.agent === null || livePane.kind === 'shell') : false,
    hidden: raw.hidden === true,
    pane: livePane
      ? (livePane.runtime || !raw.runtimeMeta ? livePane : { ...livePane, runtime: raw.runtimeMeta })
      : {
          id: paneId,
          paneId,
          source: engine,
          engine,
          cwd,
          workspaceLabel: raw.workspaceTitle ?? '',
          title: raw.title ?? paneId,
          status,
          agent: { kind: raw.agentKind || engine, name: raw.title || paneId, display: raw.title || paneId },
          ...(raw.runtimeMeta && typeof raw.runtimeMeta === 'object' ? { runtime: raw.runtimeMeta } : {}),
          writable: raw.hidden !== true && raw.running !== false && !isOfflineStatus(status),
        },
  }
}

function rebuildActivePanesSnapshot() {
  const byId = new Map()
  for (const pane of panes.values()) {
    if (!pane || pane.id === undefined || pane.id === null) continue
    byId.set(String(pane.id), pane)
  }
  for (const binding of bindings.values()) {
    if (!binding?.pane) continue
    const id = String(binding.pane.id ?? binding.paneId ?? binding.sessionId)
    if (!byId.has(id)) byId.set(id, binding.pane)
  }
  activePanesSnapshot = Object.freeze([...byId.values()])
}

function rebuildBindings() {
  bindings.clear()
  archivedBindings.clear()
  const now = Date.now()
  const snapshotLoaded = hasLoadedLiveSnapshot()
  for (const [id, raw] of serverBindings) {
    const merged = normalizeServerBinding(raw)
    if (!merged) continue
    knownBindings.set(id, merged)
    const hasLivePane = panes.has(merged.paneId)
    const isFreshSpawn = isFreshSpawnSession(id, now)
    const isHidden = raw?.hidden === true || hiddenSessions.has(id)
    const isOfflineServerBinding = !hasLivePane && !isFreshSpawn && (
      raw?.running === false
      || isOfflineStatus(raw?.status)
      || (snapshotLoaded && merged.engine === 'acp')
    )
    if (isHidden || isOfflineServerBinding) {
      archivedBindings.set(id, {
        ...merged,
        hidden: isHidden,
        active: false,
        bridgeState: 'offline',
        pane: merged.pane ? { ...merged.pane, writable: false } : merged.pane,
      })
      continue
    }
    bindings.set(id, { ...merged, bridgeState: 'live' })
  }
  for (const pane of panes.values()) {
    const sessionId = paneSessionId(pane)
    if (!sessionId || bindings.has(sessionId)) continue
    const binding = normalizeBinding(pane, sessionId)
    if (!binding) continue
    knownBindings.set(sessionId, binding)
    if (hiddenSessions.has(sessionId)) {
      if (!archivedBindings.has(sessionId)) {
        archivedBindings.set(sessionId, { ...binding, hidden: true, bridgeState: 'offline' })
      }
      continue
    }
    bindings.set(sessionId, { ...binding, bridgeState: 'live' })
  }
  rebuildActivePanesSnapshot()
  invalidateDerivedCaches()
  emit()
}

export function applyServerBindingsPayload(payload) {
  if (!payload || payload.ok === false) return
  serverBindingsLoaded = true
  if (Array.isArray(payload.bindings)) {
    serverBindings.clear()
    for (const item of payload.bindings) {
      if (item?.sessionId) serverBindings.set(String(item.sessionId), item)
    }
  }
  if (Array.isArray(payload.workspaceCatalog)) {
    workspaceCatalogSnapshot = Object.freeze(payload.workspaceCatalog.map((entry) => ({ ...entry })))
  }
  if (payload.prefs && typeof payload.prefs === 'object') {
    workspaceSyncPrefs = normalizeWorkspaceSyncPrefs(payload.prefs, workspaceSyncPrefs)
    hiddenSessions.clear()
    for (const key of workspaceSyncPrefs.hiddenSessions) hiddenSessions.add(String(key))
    hiddenWorkspaces.clear()
    for (const key of workspaceSyncPrefs.hiddenWorkspaces) hiddenWorkspaces.add(String(key))
    const nextFilter = {
      engineFilter: FILTERS.has(workspaceSyncPrefs.engineFilter) ? workspaceSyncPrefs.engineFilter : filterState.engineFilter,
      activeOnly: typeof workspaceSyncPrefs.activeOnly === 'boolean' ? workspaceSyncPrefs.activeOnly : filterState.activeOnly,
      hideShells: typeof workspaceSyncPrefs.hideShells === 'boolean' ? workspaceSyncPrefs.hideShells : filterState.hideShells,
      statusFilter: STATUS_FILTERS.has(workspaceSyncPrefs.statusFilter) ? workspaceSyncPrefs.statusFilter : filterState.statusFilter,
      tagFilter: Array.isArray(workspaceSyncPrefs.tagFilter) ? [...workspaceSyncPrefs.tagFilter] : [...(filterState.tagFilter || [])],
      syncAcp: typeof workspaceSyncPrefs.syncAcp === 'boolean' ? workspaceSyncPrefs.syncAcp : filterState.syncAcp !== false,
      syncHerdr: typeof workspaceSyncPrefs.syncHerdr === 'boolean' ? workspaceSyncPrefs.syncHerdr : filterState.syncHerdr !== false,
    }
    filterState = nextFilter
    setFilterAttribute(filterState)
  }
  rebuildBindings()
}

function loadServerBindings({ reconcile = false } = {}) {
  if (typeof globalThis.window === 'undefined') return Promise.resolve()
  if (serverLoadPending && !reconcile) return serverLoadPending
  serverLoadInitiated = true
  const run = async () => {
    try {
      if (reconcile && typeof api.workspaceSync?.reconcile === 'function') {
        await api.workspaceSync.reconcile().catch(() => null)
      }
      if (typeof api.workspaceSync?.getBindings === 'function') {
        const res = await api.workspaceSync.getBindings()
        applyServerBindingsPayload(res)
      }
    } catch { /* ignore when running offline or in pure fixture tests */ }
  }
  const p = run().finally(() => {
    if (serverLoadPending === p) serverLoadPending = null
    if (!serverBindingsLoaded) {
      serverBindingsLoaded = true
      descriptorCache.clear()
      emit()
    }
  })
  serverLoadPending = p
  return p
}

function applySnapshot(snapshot) {
  sharedSnapshot = snapshot ?? null
  panes.clear()
  const list = Array.isArray(snapshot?.state?.panes)
    ? snapshot.state.panes
    : Array.isArray(snapshot?.panes) ? snapshot.panes : []
  for (const pane of list) {
    const paneId = pane?.id === undefined || pane?.id === null ? null : String(pane.id)
    if (paneId) panes.set(paneId, pane)
  }
  const now = Date.now()
  for (const [sid, entry] of freshSpawns) {
    if (!entry || now > entry.expiresAt) {
      freshSpawns.delete(sid)
      continue
    }
    if (entry.paneId && panes.has(entry.paneId)) {
      freshSpawns.delete(sid)
    } else if (entry.paneId && entry.pane) {
      panes.set(entry.paneId, entry.pane)
    }
  }
  rebuildBindings()
}

export function applySharedSnapshotForTest(snapshot) {
  applySnapshot(snapshot)
}

function ensureSharedSubscription() {
  if (sharedUnsubscribe) return
  try {
    const shared = getSharedFleetStore()
    sharedUnsubscribe = shared.subscribe(() => applySnapshot(shared.getSnapshot?.() ?? null))
    applySnapshot(shared.getSnapshot?.() ?? null)
  } catch {
    sharedUnsubscribe = () => {}
  }
  if (!serverLoadInitiated) {
    serverLoadInitiated = true
    void loadServerBindings()
  }
}

function subscribe(listener) {
  ensureSharedSubscription()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function filterVisible(binding) {
  if (!binding) return false
  if (hiddenSessions.has(String(binding.sessionId))) return false
  const wsKey = String(binding.workspacePath || binding.worktree || binding.cwd || '').trim()
  if (wsKey && hiddenWorkspaces.has(wsKey)) return false
  if (filterState.syncAcp === false && binding.engine === 'acp') return false
  if (filterState.syncHerdr === false && binding.engine === 'herdr') return false
  if (filterState.engineFilter !== 'all' && binding.engine !== filterState.engineFilter) return false
  if (filterState.activeOnly && !binding.active) return false
  if (filterState.hideShells && binding.isShell) return false
  return true
}

export function getBindingForSession(sessionId) {
  ensureSharedSubscription()
  const id = sessionId === undefined || sessionId === null ? '' : String(sessionId)
  return bindings.get(id) ?? null
}

export function getArchivedBindingForSession(sessionId) {
  ensureSharedSubscription()
  const id = sessionId === undefined || sessionId === null ? '' : String(sessionId)
  return archivedBindings.get(id) ?? null
}

export function getBridgeSessionDescriptor(sessionId) {
  ensureSharedSubscription()
  const id = sessionId === undefined || sessionId === null ? '' : String(sessionId).trim()
  if (!id) return null
  if (descriptorCache.has(id)) return descriptorCache.get(id)

  const live = bindings.get(id)
  if (live) {
    const desc = live.bridgeState === 'live' ? live : { ...live, bridgeState: 'live' }
    descriptorCache.set(id, desc)
    return desc
  }

  const archived = archivedBindings.get(id)
  if (archived) {
    const desc = archived.bridgeState === 'offline' ? archived : { ...archived, bridgeState: 'offline' }
    descriptorCache.set(id, desc)
    return desc
  }

  if (!isFleetBridgeSessionId(id)) return null

  if (!serverBindingsLoaded && !serverLoadPending) {
    void loadServerBindings()
  }

  const known = knownBindings.get(id)
  const engine = known?.engine ?? inferEngineFromSessionId(id)
  const bridgeState = serverBindingsLoaded ? 'offline' : 'hydrating'
  const agentKind = known?.agentKind ?? inferFallbackAgentKind(id, engine)
  const title = known?.title ?? inferFallbackTitle(id, engine)
  const paneId = known?.paneId ?? id
  const cwd = known?.cwd ?? known?.worktree ?? known?.workspacePath ?? ''
  const desc = {
    ...(known || {}),
    sessionId: id,
    paneId,
    engine,
    engineType: engine,
    agentKind,
    title,
    cwd,
    workspacePath: known?.workspacePath ?? cwd,
    worktree: known?.worktree ?? (cwd || null),
    status: bridgeState === 'hydrating' ? 'idle' : 'offline',
    active: false,
    hidden: bridgeState === 'offline',
    summary: known?.summary ?? '',
    isShell: false,
    bridgeState,
    pane: known?.pane ?? {
      id: paneId,
      paneId,
      source: engine,
      engine,
      cwd,
      title,
      status: bridgeState === 'hydrating' ? 'idle' : 'offline',
      agent: { kind: agentKind, name: title, display: title },
      writable: false,
    },
  }
  descriptorCache.set(id, desc)
  return desc
}

export function useBridgeSessionDescriptor(sessionId) {
  return useSyncExternalStore(
    subscribe,
    () => getBridgeSessionDescriptor(sessionId),
    () => getBridgeSessionDescriptor(sessionId),
  )
}

export function findBridgeSessionIdByPaneId(paneId) {
  ensureSharedSubscription()
  const needle = String(paneId ?? '').trim()
  if (!needle) return null
  if (isFleetBridgeSessionId(needle)) return needle
  const stripped = needle.startsWith('acp:') ? needle.slice(4) : needle
  for (const map of [bindings, archivedBindings, knownBindings]) {
    for (const [sid, item] of map) {
      const pid = String(item?.paneId ?? '').trim()
      if (!pid) continue
      if (pid === needle || pid === stripped || (pid.startsWith('acp:') && pid.slice(4) === stripped)) {
        return sid
      }
    }
  }
  return null
}

export function registerBridgeNavigator(navigatorFn) {
  bridgeNavigator = typeof navigatorFn === 'function' ? navigatorFn : null
  return () => {
    if (bridgeNavigator === navigatorFn) bridgeNavigator = null
  }
}

export function requestBridgeOpenSession(sessionId) {
  const id = String(sessionId ?? '').trim()
  if (!id || typeof bridgeNavigator !== 'function') return false
  try {
    void bridgeNavigator(id)
    return true
  } catch {
    return false
  }
}

export const openBridgedSession = requestBridgeOpenSession

export function registerBridgeNativeDshStarter(starterFn) {
  bridgeNativeDshStarter = typeof starterFn === 'function' ? starterFn : null
  return () => {
    if (bridgeNativeDshStarter === starterFn) bridgeNativeDshStarter = null
  }
}

export function requestBridgeStartNativeDsh(cwd = '') {
  if (typeof bridgeNativeDshStarter !== 'function') return false
  try {
    const clean = typeof cwd === 'string' ? cwd.trim() : ''
    void bridgeNativeDshStarter(clean)
    return true
  } catch {
    return false
  }
}

export function getVisibleBindingForSession(sessionId) {
  const binding = getBindingForSession(sessionId)
  return filterVisible(binding) ? binding : null
}

export function getRawBindingForSession(sessionId) {
  ensureSharedSubscription()
  const id = String(sessionId ?? '')
  return bindings.get(id) ?? null
}

export function getBridgePane(sessionId) {
  const binding = getRawBindingForSession(sessionId) ?? getBridgeSessionDescriptor(sessionId)
  return binding?.pane ?? panes.get(String(sessionId ?? '')) ?? null
}

export function getBridgePanes() {
  ensureSharedSubscription()
  return [...bindings.values()]
}

export function getBridgeActivePanes() {
  ensureSharedSubscription()
  return activePanesSnapshot
}

export function useBridgeActivePanes() {
  return useSyncExternalStore(subscribe, () => getBridgeActivePanes(), () => getBridgeActivePanes())
}

export function getBridgeActiveTab(sessionId) {
  const key = String(sessionId ?? '').trim()
  if (!key) return 'transcript'
  return sessionTabs.get(key) ?? 'transcript'
}

export function setBridgeActiveTab(sessionId, tab) {
  const key = String(sessionId ?? '').trim()
  const next = normalizeBridgeTab(tab)
  if (!key) return next
  if (sessionTabs.get(key) === next) return next
  sessionTabs.set(key, next)
  emit()
  return next
}

export function useBridgeActiveTab(sessionId) {
  return useSyncExternalStore(subscribe, () => getBridgeActiveTab(sessionId), () => getBridgeActiveTab(sessionId))
}

export function notifyBridgeSessionUpdated(sessionId) {
  const key = String(sessionId ?? '').trim()
  if (!key) return 0
  const next = (sessionRefreshSeqs.get(key) ?? 0) + 1
  sessionRefreshSeqs.set(key, next)
  emit()
  return next
}

export function getBridgeSessionRefreshSeq(sessionId) {
  const key = String(sessionId ?? '').trim()
  return key ? (sessionRefreshSeqs.get(key) ?? 0) : 0
}

export function useBridgeSessionRefreshSeq(sessionId) {
  return useSyncExternalStore(subscribe, () => getBridgeSessionRefreshSeq(sessionId), () => getBridgeSessionRefreshSeq(sessionId))
}

export function registerBridgeSessionHandlers(sessionId, handlers = {}) {
  const key = String(sessionId ?? '').trim()
  if (!key) return () => {}
  const prev = sessionHandlers.get(key) || {}
  const merged = { ...prev, ...handlers }
  sessionHandlers.set(key, merged)
  return () => {
    if (sessionHandlers.get(key) === merged) sessionHandlers.delete(key)
  }
}

export function requestBridgeOpenInFleet(sessionId) {
  const key = String(sessionId ?? '').trim()
  const binding = key ? getRawBindingForSession(key) : null
  const registered = key ? sessionHandlers.get(key) : null
  if (typeof registered?.onOpenInFleet === 'function') {
    registered.onOpenInFleet(binding ?? { sessionId: key, paneId: key })
    return true
  }
  try {
    const doc = globalThis.document
    const btn = doc?.querySelector?.('[data-panel-id="fleet"], button[aria-label="Agent 舰队"], button[title="Agent 舰队"]')
    if (btn && typeof btn.click === 'function') {
      btn.click()
      return true
    }
  } catch { /* ignore when no host document */ }
  return false
}

/**
 * A read-only copy is an imported transcript with no engine behind it (`mode: 'archive'`). It must not be written to:
 * the composer is blocked and the inline bar offers 续聊 / Fork instead.
 */
export function isReadonlyBinding(binding) {
  if (!binding || typeof binding !== 'object') return false
  return binding.mode === 'archive'
    || binding.readonly === true
    || binding.importMode === 'readonly'
    || binding.recovery?.level === 'readonly'
}

/**
 * Quiet idle: an ACP session whose process is simply not running is NOT disconnected, because sending restarts it.
 * Only a recorded failure counts: the last send failed, or the process exited while a turn was running.
 */
export function hasBridgeDisconnect(binding) {
  return Boolean(binding && typeof binding === 'object' && binding.disconnect && typeof binding.disconnect === 'object')
}

/** Non-React subscription to the bridge store (e.g. the composer-block helper). Returns the unsubscribe function. */
export function subscribeBridgeStore(listener) {
  if (typeof listener !== 'function') return () => {}
  return subscribe(listener)
}

/** Every bridged session the server currently knows (live and archived/offline), hidden ones included and flagged. */
export function listBridgeBindings() {
  ensureSharedSubscription()
  return [...bindings.values(), ...archivedBindings.values()]
}

const noticeKey = (sessionId, kind) => `${String(sessionId ?? '').trim()}\u0000${String(kind ?? '')}`

/** A dismissed inline notice stays dismissed for the page lifetime, across session switches. */
export function dismissBridgeNotice(sessionId, kind) {
  const key = noticeKey(sessionId, kind)
  if (!String(sessionId ?? '').trim() || dismissedNotices.has(key)) return false
  dismissedNotices.add(key)
  emit()
  return true
}

export function isBridgeNoticeDismissed(sessionId, kind) {
  return dismissedNotices.has(noticeKey(sessionId, kind))
}

export function useBridgeNoticeDismissed(sessionId, kind) {
  return useSyncExternalStore(
    subscribe,
    () => isBridgeNoticeDismissed(sessionId, kind),
    () => isBridgeNoticeDismissed(sessionId, kind),
  )
}

/**
 * Merge a server-side binding patch into the local view at once. The bindings read is cached by the SDK (a few
 * seconds fresh, tens of seconds stale-while-revalidate), so after an import or a reconnect the store seeds itself with
 * what the server just told us instead of waiting for that cache to expire.
 */
export function patchBridgeBinding(sessionId, patch = {}) {
  const id = String(sessionId ?? '').trim()
  if (!id || !patch || typeof patch !== 'object') return false
  const prev = serverBindings.get(id) ?? {}
  serverBindings.set(id, {
    ...prev,
    ...patch,
    sessionId: id,
    hidden: patch.hidden === undefined ? prev.hidden === true : patch.hidden === true,
  })
  rebuildBindings()
  return true
}

export function useFleetBinding(sessionId) {
  return useSyncExternalStore(subscribe, () => getVisibleBindingForSession(sessionId), () => getVisibleBindingForSession(sessionId))
}

export function useBridgePane(sessionId) {
  return useSyncExternalStore(subscribe, () => getBridgePane(sessionId), () => getBridgePane(sessionId))
}

export function useBridgeFilterState() {
  return useSyncExternalStore(subscribe, () => filterState, () => filterState)
}

export function getWorkspaceSyncPrefs() {
  ensureSharedSubscription()
  return workspaceSyncPrefs
}

export function useWorkspaceSyncPrefs() {
  return useSyncExternalStore(subscribe, () => getWorkspaceSyncPrefs(), () => getWorkspaceSyncPrefs())
}

export function getWorkspaceCatalog() {
  ensureSharedSubscription()
  return workspaceCatalogSnapshot
}

export function useWorkspaceCatalog() {
  return useSyncExternalStore(subscribe, () => getWorkspaceCatalog(), () => getWorkspaceCatalog())
}

export function getSidebarCounts() {
  ensureSharedSubscription()
  return sidebarCountsSnapshot
}

export function useSidebarCounts() {
  return useSyncExternalStore(subscribe, () => getSidebarCounts(), () => getSidebarCounts())
}

export function getSessionTags(sessionId) {
  ensureSharedSubscription()
  const id = String(sessionId ?? '').trim()
  if (!id) return EMPTY_TAG_LIST
  if (sessionTagsCache.has(id)) return sessionTagsCache.get(id)
  const binding = bindings.get(id) ?? archivedBindings.get(id) ?? knownBindings.get(id) ?? null
  const wsPath = String(binding?.workspacePath || binding?.cwd || binding?.worktree || '').trim()
  const wsTagIds = wsPath && Array.isArray(workspaceSyncPrefs.workspaceMeta?.[wsPath]?.tags)
    ? workspaceSyncPrefs.workspaceMeta[wsPath].tags
    : []
  const ownTagIds = Array.isArray(workspaceSyncPrefs.sessionMeta?.[id]?.tags)
    ? workspaceSyncPrefs.sessionMeta[id].tags
    : []
  const catalogById = new Map()
  for (const tag of Array.isArray(workspaceSyncPrefs.tags) ? workspaceSyncPrefs.tags : []) {
    if (tag?.id) catalogById.set(tag.id, tag)
  }
  const ownSet = new Set(ownTagIds)
  const wsSet = new Set(wsTagIds)
  const merged = []
  const seen = new Set()
  for (const tagId of wsTagIds) {
    const def = catalogById.get(tagId)
    if (!def || seen.has(tagId)) continue
    seen.add(tagId)
    merged.push(Object.freeze({ ...def, inherited: true, own: ownSet.has(tagId) }))
  }
  for (const tagId of ownTagIds) {
    const def = catalogById.get(tagId)
    if (!def || seen.has(tagId)) continue
    seen.add(tagId)
    merged.push(Object.freeze({ ...def, inherited: wsSet.has(tagId), own: true }))
  }
  if (merged.length === 0 && Array.isArray(binding?.effectiveTags) && binding.effectiveTags.length > 0) {
    for (const entry of binding.effectiveTags) {
      if (!entry?.id || seen.has(entry.id)) continue
      seen.add(entry.id)
      merged.push(Object.freeze({
        id: String(entry.id),
        label: String(entry.label ?? entry.id),
        color: normalizeTagColor(entry.color),
        inherited: entry.inherited === true,
        own: entry.inherited !== true,
      }))
    }
  }
  const frozen = Object.freeze(merged)
  sessionTagsCache.set(id, frozen)
  return frozen
}

const EMPTY_TAG_LIST = Object.freeze([])

export function useSessionTags(sessionId) {
  return useSyncExternalStore(subscribe, () => getSessionTags(sessionId), () => getSessionTags(sessionId))
}

export function getWorkspaceMeta(workspacePath) {
  ensureSharedSubscription()
  const key = String(workspacePath ?? '').trim()
  if (workspaceMetaCache.has(key)) return workspaceMetaCache.get(key)
  const raw = key ? (workspaceSyncPrefs.workspaceMeta?.[key] || null) : null
  const catalogById = new Map()
  for (const tag of Array.isArray(workspaceSyncPrefs.tags) ? workspaceSyncPrefs.tags : []) {
    if (tag?.id) catalogById.set(tag.id, tag)
  }
  const tagIds = Array.isArray(raw?.tags) ? raw.tags : []
  const resolvedTags = Object.freeze(
    tagIds.map((tid) => catalogById.get(tid)).filter(Boolean).map((t) => Object.freeze({ ...t })),
  )
  const meta = Object.freeze({
    path: key,
    tagIds: Object.freeze([...tagIds]),
    tags: resolvedTags,
    pinned: raw?.pinned === true,
    alias: typeof raw?.alias === 'string' ? raw.alias : '',
    note: typeof raw?.note === 'string' ? raw.note : '',
    hidden: key ? hiddenWorkspaces.has(key) : false,
    hiddenAt: Number.isFinite(Number(raw?.hiddenAt)) ? Number(raw.hiddenAt) : null,
    whitelisted: key ? (workspaceSyncPrefs.includedWorkspaces || []).includes(key) : false,
  })
  workspaceMetaCache.set(key, meta)
  return meta
}

export function useWorkspaceMeta(workspacePath) {
  return useSyncExternalStore(subscribe, () => getWorkspaceMeta(workspacePath), () => getWorkspaceMeta(workspacePath))
}

export function isSessionPinned(sessionId) {
  ensureSharedSubscription()
  const id = String(sessionId ?? '').trim()
  if (!id) return false
  if (workspaceSyncPrefs.sessionMeta?.[id]?.pinned === true) return true
  const binding = bindings.get(id) ?? archivedBindings.get(id) ?? knownBindings.get(id) ?? null
  const wsPath = String(binding?.workspacePath || binding?.cwd || binding?.worktree || '').trim()
  return Boolean(wsPath && workspaceSyncPrefs.workspaceMeta?.[wsPath]?.pinned === true)
}

export function doesSessionMatchFilters(sessionId, filters = filterState) {
  const id = String(sessionId ?? '').trim()
  if (!id) return { matchStatus: true, matchTags: true, pinned: false }
  const binding = bindings.get(id) ?? archivedBindings.get(id) ?? knownBindings.get(id) ?? getBridgeSessionDescriptor(id)
  const pinned = isSessionPinned(id)
  const st = String(binding?.status ?? 'idle').toLowerCase()
  const statusFilter = STATUS_FILTERS.has(filters?.statusFilter) ? filters.statusFilter : 'all'
  let matchStatus = true
  if (statusFilter === 'working') matchStatus = st === 'working' || st === 'running'
  else if (statusFilter === 'blocked') matchStatus = st === 'blocked'
  else if (statusFilter === 'pinned') matchStatus = pinned

  const activeTags = Array.isArray(filters?.tagFilter) ? filters.tagFilter : []
  let matchTags = true
  if (activeTags.length > 0) {
    const effective = getSessionTags(id)
    const effectiveIds = new Set(effective.map((t) => t.id))
    matchTags = activeTags.some((tid) => effectiveIds.has(tid))
  }
  return { matchStatus, matchTags, pinned }
}

function updateWorkspaceSyncPrefsCache(updater) {
  const nextRaw = typeof updater === 'function' ? updater(workspaceSyncPrefs) : updater
  workspaceSyncPrefs = normalizeWorkspaceSyncPrefs(nextRaw, workspaceSyncPrefs)
  invalidateDerivedCaches()
}

function sameStringArray(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function setBridgeFilterState(patch = {}, { persist = false } = {}) {
  const next = {
    engineFilter: FILTERS.has(patch.engineFilter) ? patch.engineFilter : filterState.engineFilter,
    activeOnly: patch.activeOnly === undefined ? filterState.activeOnly : Boolean(patch.activeOnly),
    hideShells: patch.hideShells === undefined ? filterState.hideShells : Boolean(patch.hideShells),
    statusFilter: STATUS_FILTERS.has(patch.statusFilter) ? patch.statusFilter : filterState.statusFilter,
    tagFilter: Array.isArray(patch.tagFilter) ? normalizeStringArray(patch.tagFilter) : [...(filterState.tagFilter || [])],
    syncAcp: patch.syncAcp === undefined ? filterState.syncAcp !== false : Boolean(patch.syncAcp),
    syncHerdr: patch.syncHerdr === undefined ? filterState.syncHerdr !== false : Boolean(patch.syncHerdr),
  }
  if (
    next.engineFilter === filterState.engineFilter
    && next.activeOnly === filterState.activeOnly
    && next.hideShells === filterState.hideShells
    && next.statusFilter === filterState.statusFilter
    && sameStringArray(next.tagFilter, filterState.tagFilter)
    && next.syncAcp === filterState.syncAcp
    && next.syncHerdr === filterState.syncHerdr
  ) return filterState
  filterState = next
  updateWorkspaceSyncPrefsCache({
    ...workspaceSyncPrefs,
    engineFilter: next.engineFilter,
    activeOnly: next.activeOnly,
    hideShells: next.hideShells,
    statusFilter: next.statusFilter,
    tagFilter: next.tagFilter,
    syncAcp: next.syncAcp,
    syncHerdr: next.syncHerdr,
  })
  setFilterAttribute(filterState)
  emit()
  if (persist && typeof globalThis.window !== 'undefined' && typeof api.workspaceSync?.savePrefs === 'function') {
    void api.workspaceSync.savePrefs(next).then(() => loadServerBindings()).catch(() => {})
  }
  return filterState
}

export function setTagFilter(tagIds = [], options = { persist: true }) {
  return setBridgeFilterState({ tagFilter: normalizeStringArray(tagIds) }, options)
}

export function toggleTagFilter(tagId, options = { persist: true }) {
  const clean = String(tagId ?? '').trim()
  if (!clean) return filterState
  const current = Array.isArray(filterState.tagFilter) ? filterState.tagFilter : []
  const next = current.includes(clean)
    ? current.filter((id) => id !== clean)
    : [...current, clean]
  return setBridgeFilterState({ tagFilter: next }, options)
}

export function setStatusFilter(status = 'all', options = { persist: true }) {
  const clean = STATUS_FILTERS.has(status) ? status : 'all'
  return setBridgeFilterState({ statusFilter: clean }, options)
}

export function setEngineSyncToggle(engine, enabled, options = { persist: true }) {
  const key = String(engine ?? '').trim().toLowerCase()
  if (key === 'acp') return setBridgeFilterState({ syncAcp: Boolean(enabled) }, options)
  if (key === 'herdr') return setBridgeFilterState({ syncHerdr: Boolean(enabled) }, options)
  return filterState
}

export function refreshBridgeBindings({ reconcile = true } = {}) {
  ensureSharedSubscription()
  const shared = getSharedFleetStore()
  try { applySnapshot(shared.getSnapshot?.() ?? null) } catch { /* keep the last good snapshot */ }
  const serverTask = loadServerBindings({ reconcile })
  try {
    const result = shared.refresh?.()
    return Promise.all([Promise.resolve(result).catch(() => null), serverTask]).then(() => {
      applySnapshot(shared.getSnapshot?.() ?? sharedSnapshot)
      return getBridgePanes()
    }).catch(() => getBridgePanes())
  } catch {
    return serverTask.then(() => getBridgePanes()).catch(() => getBridgePanes())
  }
}

export function hideBridgedSession(sessionId, { client = api } = {}) {
  const id = String(sessionId ?? '').trim()
  if (!id) return Promise.resolve({ ok: false, reason: 'invalid-session' })
  hiddenSessions.add(id)
  if (serverBindings.has(id)) {
    serverBindings.set(id, { ...serverBindings.get(id), hidden: true })
  }
  updateWorkspaceSyncPrefsCache((cur) => ({
    ...cur,
    hiddenSessions: normalizeStringArray([...(cur.hiddenSessions || []), id]),
    sessionMeta: {
      ...(cur.sessionMeta || {}),
      [id]: { tags: [], pinned: false, ...(cur.sessionMeta?.[id] || {}), hiddenAt: Date.now() },
    },
  }))
  rebuildBindings()
  return Promise.resolve(client?.workspaceSync?.hideItem?.({ kind: 'session', key: id, sessionId: id })).then((res) => {
    if (client === api) void loadServerBindings()
    return res ?? { ok: true }
  }).catch(() => ({ ok: false, reason: 'workspace-sync-failed' }))
}

export function hideBridgedWorkspace(path, { client = api } = {}) {
  const value = String(path ?? '').trim()
  if (!value) return Promise.resolve({ ok: false, reason: 'invalid-workspace' })
  hiddenWorkspaces.add(value)
  updateWorkspaceSyncPrefsCache((cur) => ({
    ...cur,
    hiddenWorkspaces: normalizeStringArray([...(cur.hiddenWorkspaces || []), value]),
    workspaceMeta: {
      ...(cur.workspaceMeta || {}),
      [value]: { tags: [], pinned: false, ...(cur.workspaceMeta?.[value] || {}), hiddenAt: Date.now() },
    },
  }))
  rebuildBindings()
  return Promise.resolve(client?.workspaceSync?.hideItem?.({ kind: 'workspace', key: value, path: value })).then((res) => {
    if (client === api) void loadServerBindings()
    return res ?? { ok: true }
  }).catch(() => ({ ok: false, reason: 'workspace-sync-failed' }))
}

export function unhideBridgedItem(kind, key, { client = api } = {}) {
  const cleanKind = kind === 'session' ? 'session' : 'workspace'
  const cleanKey = String(key ?? '').trim()
  if (!cleanKey) return Promise.resolve({ ok: false, reason: 'invalid-item' })
  if (cleanKind === 'session') {
    hiddenSessions.delete(cleanKey)
    if (serverBindings.has(cleanKey)) {
      serverBindings.set(cleanKey, { ...serverBindings.get(cleanKey), hidden: false })
    }
    updateWorkspaceSyncPrefsCache((cur) => {
      const prevMeta = cur.sessionMeta?.[cleanKey]
      const nextSessionMeta = { ...(cur.sessionMeta || {}) }
      if (prevMeta) {
        const { hiddenAt: _removed, ...rest } = prevMeta
        nextSessionMeta[cleanKey] = rest
      }
      return {
        ...cur,
        hiddenSessions: (cur.hiddenSessions || []).filter((k) => k !== cleanKey),
        sessionMeta: nextSessionMeta,
      }
    })
  } else {
    hiddenWorkspaces.delete(cleanKey)
    updateWorkspaceSyncPrefsCache((cur) => {
      const prevMeta = cur.workspaceMeta?.[cleanKey]
      const nextWsMeta = { ...(cur.workspaceMeta || {}) }
      if (prevMeta) {
        const { hiddenAt: _removed, ...rest } = prevMeta
        nextWsMeta[cleanKey] = rest
      }
      return {
        ...cur,
        hiddenWorkspaces: (cur.hiddenWorkspaces || []).filter((k) => k !== cleanKey),
        workspaceMeta: nextWsMeta,
      }
    })
  }
  rebuildBindings()
  const payload = cleanKind === 'session'
    ? { kind: 'session', key: cleanKey, sessionId: cleanKey }
    : { kind: 'workspace', key: cleanKey, path: cleanKey }
  return Promise.resolve(client?.workspaceSync?.unhideItem?.(payload)).then((res) => {
    if (client === api) void loadServerBindings()
    return res ?? { ok: true }
  }).catch(() => ({ ok: false, reason: 'workspace-sync-failed' }))
}

export function updateWorkspaceMetaAction(kind, key, patch = {}, { client = api } = {}) {
  const cleanKind = kind === 'session' ? 'session' : 'workspace'
  const cleanKey = String(key ?? '').trim()
  if (!cleanKey) return Promise.resolve({ ok: false, reason: 'invalid-key' })
  const metaField = cleanKind === 'session' ? 'sessionMeta' : 'workspaceMeta'
  let mergedEntry = null
  updateWorkspaceSyncPrefsCache((cur) => {
    const prev = cur[metaField]?.[cleanKey] || { tags: [], pinned: false }
    const nextEntry = {
      ...prev,
      ...(Array.isArray(patch.tags) ? { tags: normalizeStringArray(patch.tags) } : {}),
      ...(patch.pinned !== undefined ? { pinned: Boolean(patch.pinned) } : {}),
      ...(cleanKind === 'workspace' && patch.alias !== undefined ? { alias: String(patch.alias ?? '').trim() } : {}),
      ...(patch.note !== undefined ? { note: String(patch.note ?? '').trim() } : {}),
    }
    mergedEntry = nextEntry
    return {
      ...cur,
      [metaField]: {
        ...(cur[metaField] || {}),
        [cleanKey]: nextEntry,
      },
    }
  })
  emit()
  return Promise.resolve(client?.workspaceSync?.updateWorkspaceMeta?.({ kind: cleanKind, key: cleanKey, patch }))
    .then((res) => {
      if (client === api && res?.prefs) applyServerBindingsPayload({ prefs: res.prefs })
      return res ?? { ok: true, entry: mergedEntry }
    })
    .catch(() => ({ ok: false, reason: 'workspace-meta-failed', entry: mergedEntry }))
}

export function toggleSessionTag(sessionId, tagId, options = {}) {
  const id = String(sessionId ?? '').trim()
  const tid = String(tagId ?? '').trim()
  if (!id || !tid) return Promise.resolve({ ok: false, reason: 'invalid-args' })
  const current = Array.isArray(workspaceSyncPrefs.sessionMeta?.[id]?.tags)
    ? workspaceSyncPrefs.sessionMeta[id].tags
    : []
  const nextTags = current.includes(tid) ? current.filter((t) => t !== tid) : [...current, tid]
  return updateWorkspaceMetaAction('session', id, { tags: nextTags }, options)
}

export function toggleWorkspaceTag(workspacePath, tagId, options = {}) {
  const key = String(workspacePath ?? '').trim()
  const tid = String(tagId ?? '').trim()
  if (!key || !tid) return Promise.resolve({ ok: false, reason: 'invalid-args' })
  const current = Array.isArray(workspaceSyncPrefs.workspaceMeta?.[key]?.tags)
    ? workspaceSyncPrefs.workspaceMeta[key].tags
    : []
  const nextTags = current.includes(tid) ? current.filter((t) => t !== tid) : [...current, tid]
  return updateWorkspaceMetaAction('workspace', key, { tags: nextTags }, options)
}

export function toggleSessionPin(sessionId, options = {}) {
  const id = String(sessionId ?? '').trim()
  if (!id) return Promise.resolve({ ok: false, reason: 'invalid-session' })
  const nextPinned = workspaceSyncPrefs.sessionMeta?.[id]?.pinned !== true
  return updateWorkspaceMetaAction('session', id, { pinned: nextPinned }, options)
}

export function toggleWorkspacePin(workspacePath, options = {}) {
  const key = String(workspacePath ?? '').trim()
  if (!key) return Promise.resolve({ ok: false, reason: 'invalid-workspace' })
  const nextPinned = workspaceSyncPrefs.workspaceMeta?.[key]?.pinned !== true
  return updateWorkspaceMetaAction('workspace', key, { pinned: nextPinned }, options)
}

function makeTagId(label) {
  const slug = String(label ?? '').trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '')
  return `tag-${slug || 'custom'}-${Date.now().toString(36).slice(-4)}`
}

export function createSyncTag(tagInput = {}, { client = api } = {}) {
  const label = String(tagInput?.label ?? '').trim()
  if (!label) return Promise.resolve({ ok: false, reason: 'empty-label' })
  const id = String(tagInput?.id ?? '').trim() || makeTagId(label)
  const color = normalizeTagColor(tagInput?.color)
  const tag = { id, label, color }
  updateWorkspaceSyncPrefsCache((cur) => {
    const existing = Array.isArray(cur.tags) ? cur.tags : []
    const idx = existing.findIndex((t) => t.id === id)
    const nextTags = idx >= 0
      ? existing.map((t, i) => (i === idx ? tag : t))
      : [...existing, tag]
    return { ...cur, tags: nextTags, tagsInitialized: true }
  })
  emit()
  return Promise.resolve(client?.workspaceSync?.saveWorkspaceTag?.(tag))
    .then((res) => {
      if (client === api && res?.prefs) applyServerBindingsPayload({ prefs: res.prefs })
      return res ? { ...res, tag: res.tag || tag } : { ok: true, tag }
    })
    .catch(() => ({ ok: true, tag, localOnly: true }))
}

export function deleteSyncTag(tagId, { client = api } = {}) {
  const id = String(tagId ?? '').trim()
  if (!id) return Promise.resolve({ ok: false, reason: 'invalid-tag' })
  updateWorkspaceSyncPrefsCache((cur) => {
    const stripTags = (map) => {
      const next = {}
      for (const [k, v] of Object.entries(map || {})) {
        next[k] = { ...v, tags: (v.tags || []).filter((t) => t !== id) }
      }
      return next
    }
    return {
      ...cur,
      tags: (cur.tags || []).filter((t) => t.id !== id),
      tagsInitialized: true,
      tagFilter: (cur.tagFilter || []).filter((t) => t !== id),
      workspaceMeta: stripTags(cur.workspaceMeta),
      sessionMeta: stripTags(cur.sessionMeta),
    }
  })
  if (filterState.tagFilter.includes(id)) {
    filterState = { ...filterState, tagFilter: filterState.tagFilter.filter((t) => t !== id) }
    setFilterAttribute(filterState)
  }
  emit()
  return Promise.resolve(client?.workspaceSync?.deleteWorkspaceTag?.(id))
    .then((res) => {
      if (client === api && res?.prefs) applyServerBindingsPayload({ prefs: res.prefs })
      return res ?? { ok: true, deletedId: id }
    })
    .catch(() => ({ ok: true, deletedId: id, localOnly: true }))
}

export function batchWorkspaceAction(action, items = [], payload = {}, { client = api } = {}) {
  const cleanAction = String(action ?? '').trim().toLowerCase()
  const list = Array.isArray(items)
    ? items
        .map((item) => ({
          kind: item?.kind === 'session' ? 'session' : 'workspace',
          key: String(item?.key ?? item?.path ?? item?.sessionId ?? '').trim(),
        }))
        .filter((item) => item.key)
    : []
  if (!cleanAction || list.length === 0) return Promise.resolve({ ok: false, reason: 'invalid-batch' })
  const tagIds = normalizeStringArray(payload?.tagIds || (payload?.tagId ? [payload.tagId] : []))
  const now = Date.now()

  updateWorkspaceSyncPrefsCache((cur) => {
    const nextWsMeta = { ...(cur.workspaceMeta || {}) }
    const nextSessMeta = { ...(cur.sessionMeta || {}) }
    const nextHiddenWs = new Set(cur.hiddenWorkspaces || [])
    const nextHiddenSess = new Set(cur.hiddenSessions || [])
    const nextIncludedWs = new Set(cur.includedWorkspaces || [])

    for (const item of list) {
      const targetMeta = item.kind === 'session' ? nextSessMeta : nextWsMeta
      const prev = targetMeta[item.key] || { tags: [], pinned: false }
      if (cleanAction === 'hide') {
        if (item.kind === 'session') {
          hiddenSessions.add(item.key)
          nextHiddenSess.add(item.key)
          if (serverBindings.has(item.key)) serverBindings.set(item.key, { ...serverBindings.get(item.key), hidden: true })
        } else {
          hiddenWorkspaces.add(item.key)
          nextHiddenWs.add(item.key)
        }
        targetMeta[item.key] = { ...prev, hiddenAt: now }
      } else if (cleanAction === 'unhide') {
        if (item.kind === 'session') {
          hiddenSessions.delete(item.key)
          nextHiddenSess.delete(item.key)
          if (serverBindings.has(item.key)) serverBindings.set(item.key, { ...serverBindings.get(item.key), hidden: false })
        } else {
          hiddenWorkspaces.delete(item.key)
          nextHiddenWs.delete(item.key)
        }
        const { hiddenAt: _removed, ...rest } = prev
        targetMeta[item.key] = rest
      } else if (cleanAction === 'tag' && tagIds.length > 0) {
        targetMeta[item.key] = { ...prev, tags: normalizeStringArray([...(prev.tags || []), ...tagIds]) }
      } else if (cleanAction === 'untag' && tagIds.length > 0) {
        const drop = new Set(tagIds)
        targetMeta[item.key] = { ...prev, tags: (prev.tags || []).filter((t) => !drop.has(t)) }
      } else if (cleanAction === 'pin') {
        targetMeta[item.key] = { ...prev, pinned: true }
      } else if (cleanAction === 'unpin') {
        targetMeta[item.key] = { ...prev, pinned: false }
      } else if (cleanAction === 'whitelist-add' && item.kind === 'workspace') {
        nextIncludedWs.add(item.key)
      } else if (cleanAction === 'whitelist-remove' && item.kind === 'workspace') {
        nextIncludedWs.delete(item.key)
      }
    }

    return {
      ...cur,
      hiddenWorkspaces: [...nextHiddenWs],
      hiddenSessions: [...nextHiddenSess],
      includedWorkspaces: [...nextIncludedWs],
      workspaceMeta: nextWsMeta,
      sessionMeta: nextSessMeta,
    }
  })

  rebuildBindings()
  return Promise.resolve(client?.workspaceSync?.batchWorkspaceSync?.({ action: cleanAction, items: list, ...payload }))
    .then((res) => {
      if (client === api && res?.prefs) applyServerBindingsPayload({ prefs: res.prefs })
      if (client === api) void loadServerBindings()
      return res ?? { ok: true, count: list.length }
    })
    .catch(() => ({ ok: true, count: list.length, localOnly: true }))
}

function responseSessionId(response) {
  return response?.sessionId ?? response?.binding?.sessionId ?? response?.id ?? response?.pane?.sessionId ?? response?.pane?.id ?? response?.session?.id ?? response?.paneId ?? null
}

export async function spawnBridgedSession(opts = {}, { client = api } = {}) {
  const engine = String(opts.engine ?? opts.engineType ?? 'acp').toLowerCase()
  if (engine === 'herdr') {
    return { ok: false, reason: 'herdr-zero-write', message: 'Herdr 视口已解耦，不再写入 DSH 原生会话' }
  }
  const rawWorkspacePath = opts.workspacePath || opts.cwd || ''
  const workspacePath = typeof rawWorkspacePath === 'string' ? rawWorkspacePath.trim() : ''
  let response
  try {
    if (typeof client?.workspaceSync?.spawnSession === 'function') {
      response = await client.workspaceSync.spawnSession({
        ...opts,
        engine: 'acp',
        ...(workspacePath ? { workspacePath } : {}),
        confirm: true,
      })
      if (response?.ok === false && (response.reason === 'unsupported' || response.reason === 'host-unavailable')) {
        response = await client.acp?.connectAcp?.({ ...opts, engine: 'acp', confirm: true })
      }
    } else {
      response = await client.acp?.connectAcp?.({ ...opts, engine: 'acp', confirm: true })
    }
  } catch (error) {
    return { ok: false, reason: 'bridge-unavailable', message: String(error?.message ?? error) }
  }
  const sessionId = responseSessionId(response)
  if (response?.ok !== false && sessionId !== null && sessionId !== undefined) {
    const id = String(sessionId)
    hiddenSessions.delete(id)
    const livePaneCandidate = response?.pane && typeof response.pane === 'object'
      ? response.pane
      : (response?.session && typeof response.session === 'object' && (response.session.agent || response.session.runtime || response.session.paneId)
        ? response.session
        : null)
    const paneId = String(response?.binding?.paneId ?? livePaneCandidate?.id ?? response?.session?.id ?? response?.paneId ?? id)
    if (livePaneCandidate) {
      const normalizedPane = { ...livePaneCandidate, id: paneId, paneId }
      panes.set(paneId, normalizedPane)
      markFreshSpawn(id, paneId, normalizedPane)
    } else {
      markFreshSpawn(id, paneId, null)
    }
    if (response?.binding) {
      serverBindings.set(id, {
        ...response.binding,
        running: true,
        hidden: false,
        ...(livePaneCandidate?.runtime ? { runtimeMeta: livePaneCandidate.runtime } : {}),
      })
      rebuildBindings()
    } else {
      serverBindings.set(id, {
        sessionId: id,
        paneId,
        runtime: engine,
        engine,
        cwd: response?.session?.cwd ?? response?.pane?.cwd ?? workspacePath,
        workspacePath: response?.workspacePath ?? workspacePath,
        title: response?.title ?? response?.session?.title ?? response?.pane?.title ?? opts.title ?? opts.presetId ?? paneId,
        agentKind: response?.agentKind ?? response?.session?.agentKind ?? response?.pane?.agentKind ?? opts.agentKind ?? opts.presetId ?? engine,
        status: response?.status ?? response?.session?.status ?? response?.pane?.status ?? 'idle',
        running: true,
        hidden: false,
        ...(livePaneCandidate?.runtime ? { runtimeMeta: livePaneCandidate.runtime } : {}),
      })
      rebuildBindings()
    }
    if (client === api) {
      void loadServerBindings({ reconcile: false })
      try { void getSharedFleetStore().refresh?.() } catch { /* ignore */ }
    }
  }
  return { ...response, sessionId: sessionId === null || sessionId === undefined ? null : String(sessionId) }
}

export async function switchBridgedSessionEngine(opts = {}, { client = api } = {}) {
  const engine = String(opts.engine ?? opts.engineType ?? 'acp').toLowerCase()
  if (engine === 'herdr') {
    return { ok: false, reason: 'herdr-zero-write', message: 'Herdr 视口已解耦，不再写入 DSH 原生会话' }
  }
  const mode = opts.mode === 'fresh' ? 'fresh' : 'handoff'
  let response
  try {
    if (typeof client?.workspaceSync?.switchEngine === 'function') {
      response = await client.workspaceSync.switchEngine({
        ...opts,
        engine,
        mode,
        confirm: true,
      })
      if (response?.ok === false && (response.reason === 'unsupported' || response.reason === 'host-unavailable')) {
        return await spawnBridgedSession(opts, { client })
      }
    } else {
      return await spawnBridgedSession(opts, { client })
    }
  } catch (error) {
    return { ok: false, reason: 'switch-failed', message: String(error?.message ?? error) }
  }
  const sessionId = responseSessionId(response) ?? (opts.sessionId ? String(opts.sessionId) : null)
  if (response?.ok !== false && sessionId) {
    hiddenSessions.delete(sessionId)
    if (response?.binding) {
      serverBindings.set(sessionId, {
        ...response.binding,
        running: true,
        hidden: false,
      })
      rebuildBindings()
    }
    if (client === api) {
      void loadServerBindings({ reconcile: false })
      try { void getSharedFleetStore().refresh?.() } catch { /* ignore */ }
    }
  }
  return { ...response, sessionId }
}

export async function resumeBridgedSession(sessionId, { descriptor = null, client = api } = {}) {
  const id = String(sessionId ?? '').trim()
  const desc = descriptor ?? (id ? getBridgeSessionDescriptor(id) : null)
  if (!id || !desc) return { ok: false, reason: 'unknown-session', message: '未找到可恢复的桥接会话信息' }

  if (desc.engine === 'acp') {
    const targetId = desc.paneId || id
    if (typeof client?.acp?.resumeAcpSession !== 'function') {
      return { ok: false, reason: 'acp-unavailable', message: 'ACP 恢复接口当前不可用' }
    }
    try {
      const res = await client.acp.resumeAcpSession(targetId, { confirm: true })
      if (!res || res.ok === false) {
        return {
          ok: false,
          reason: res?.reason || 'resume-failed',
          message: res?.message || res?.error || '恢复 ACP 会话失败',
        }
      }
      hiddenSessions.delete(id)
      const resumedPaneId = String(res.pane?.id || res.session?.id || desc.paneId || targetId)
      const livePane = res.pane && typeof res.pane === 'object'
        ? { ...res.pane, id: resumedPaneId, paneId: resumedPaneId }
        : (res.session && typeof res.session === 'object'
          ? {
              ...res.session,
              id: resumedPaneId,
              paneId: resumedPaneId,
              source: 'acp',
              engine: 'acp',
              cwd: res.session.cwd || desc.cwd || desc.workspacePath || '',
              title: res.session.title || desc.title || id,
              status: res.session.status || 'idle',
              agent: res.session.agent || {
                kind: res.session.agentKind || desc.agentKind || 'acp',
                name: res.session.title || desc.title || id,
                display: res.session.title || desc.title || id,
                session: { kind: res.session.agentKind || desc.agentKind || 'acp', source: 'acp' },
              },
              writable: true,
            }
          : null)
      if (livePane) {
        panes.set(resumedPaneId, livePane)
      }
      markFreshSpawn(id, resumedPaneId, livePane)
      const prev = serverBindings.get(id) || {}
      serverBindings.set(id, {
        ...prev,
        sessionId: id,
        paneId: resumedPaneId,
        runtime: 'acp',
        engine: 'acp',
        cwd: res.session?.cwd || desc.cwd || desc.workspacePath || '',
        workspacePath: desc.workspacePath || res.session?.cwd || '',
        title: res.session?.title || desc.title || id,
        agentKind: res.session?.agentKind || desc.agentKind || 'acp',
        status: res.session?.status || 'idle',
        running: true,
        hidden: false,
        disconnect: null,
        ...(livePane?.runtime ? { runtimeMeta: livePane.runtime } : {}),
      })
      rebuildBindings()
      notifyBridgeSessionUpdated(id)
      if (client === api) {
        void loadServerBindings({ reconcile: true })
        try { void getSharedFleetStore().refresh?.() } catch { /* ignore */ }
      }
      return { ...res, ok: true, resumed: true, sessionId: id }
    } catch (error) {
      return { ok: false, reason: 'resume-failed', message: String(error?.message ?? error) }
    }
  }

  return {
    ok: false,
    reason: 'herdr-zero-write',
    message: '仅支持恢复 ACP 桥接会话',
  }
}

function patchOptimisticRuntime(prevRuntime, payload, nextRuntime) {
  if (nextRuntime && typeof nextRuntime === 'object') {
    return { ...(prevRuntime && typeof prevRuntime === 'object' ? prevRuntime : {}), ...nextRuntime }
  }
  const base = prevRuntime && typeof prevRuntime === 'object' ? { ...prevRuntime } : {}
  if (payload?.modelId) {
    base.currentModelId = String(payload.modelId)
    if (base.models && typeof base.models === 'object' && !Array.isArray(base.models)) {
      base.models = { ...base.models, currentModelId: String(payload.modelId) }
    }
  }
  if (payload?.modeId) {
    base.currentModeId = String(payload.modeId)
    if (base.modes && typeof base.modes === 'object' && !Array.isArray(base.modes)) {
      base.modes = { ...base.modes, currentModeId: String(payload.modeId) }
    }
  }
  if (payload?.configId && payload?.value !== undefined) {
    if (Array.isArray(base.configOptions)) {
      base.configOptions = base.configOptions.map((opt) => (
        opt && opt.id === payload.configId ? { ...opt, currentValue: payload.value } : opt
      ))
    }
    if (payload.configId === base.modelConfigId || payload.configId === 'model') {
      base.currentModelId = String(payload.value)
    } else if (payload.configId === base.modeConfigId || payload.configId === 'mode') {
      base.currentModeId = String(payload.value)
    }
  }
  return base
}

export async function fetchBridgedAcpRuntime(sessionId, { client = api, force = false } = {}) {
  const id = String(sessionId ?? '').trim()
  const binding = getRawBindingForSession(id) ?? getBridgeSessionDescriptor(id)
  if (!id || !binding || binding.engine !== 'acp') return null
  const targetId = binding.paneId || id
  const existing = panes.get(targetId)?.runtime ?? binding.pane?.runtime ?? serverBindings.get(id)?.runtimeMeta ?? null
  if (!force && existing && (
    (Array.isArray(existing.modelOptions) && existing.modelOptions.length > 0)
    || (Array.isArray(existing.modeOptions) && existing.modeOptions.length > 0)
    || (Array.isArray(existing.configOptions) && existing.configOptions.length > 0)
    || existing.models
    || existing.modes
  )) {
    return existing
  }
  const fetchList = client?.acp?.listAcp ?? client?.acp?.getAcp
  if (typeof fetchList !== 'function') return existing
  try {
    const res = await fetchList()
    const sessions = Array.isArray(res?.sessions) ? res.sessions : []
    const stripped = targetId.startsWith('acp:') ? targetId.slice(4) : targetId
    const matched = sessions.find((s) => {
      if (!s || typeof s !== 'object') return false
      const sid = String(s.id ?? s.sessionId ?? '').trim()
      return sid === targetId || sid === stripped || `acp:${sid}` === targetId || sid === id
    })
    const nextRuntime = matched?.runtime && typeof matched.runtime === 'object' ? matched.runtime : null
    if (nextRuntime) {
      const prevPane = panes.get(targetId) ?? binding.pane
      if (prevPane) {
        panes.set(targetId, { ...prevPane, runtime: nextRuntime })
      }
      if (serverBindings.has(id)) {
        serverBindings.set(id, { ...serverBindings.get(id), runtimeMeta: nextRuntime })
      }
      rebuildBindings()
      return nextRuntime
    }
  } catch { /* ignore transient runtime fetch errors */ }
  return existing
}

export async function setBridgedAcpConfig(sessionId, payload = {}, { client = api } = {}) {
  const id = String(sessionId ?? '').trim()
  const binding = getRawBindingForSession(id) ?? getBridgeSessionDescriptor(id)
  if (!id || !binding) {
    return { ok: false, reason: 'unknown-session', message: '未找到对应的 ACP 会话' }
  }
  if (typeof client?.acp?.setAcpConfig !== 'function') {
    return { ok: false, reason: 'unsupported', message: '当前后端暂不支持切换 ACP 配置' }
  }
  const targetId = binding.paneId || binding.sessionId
  try {
    const res = await client.acp.setAcpConfig(targetId, payload)
    if (!res || res.ok === false) {
      return {
        ...(res && typeof res === 'object' ? res : {}),
        ok: false,
        reason: res?.reason || 'config-update-failed',
        message: res?.message || res?.error?.message || (typeof res?.error === 'string' ? res.error : '') || res?.reason || '切换 ACP 配置失败',
      }
    }
    const existingPane = panes.get(targetId) ?? binding.pane
    const mergedRuntime = patchOptimisticRuntime(existingPane?.runtime, payload, res.runtime)
    if (existingPane) {
      const updatedPane = {
        ...existingPane,
        runtime: mergedRuntime,
        ...(Number.isFinite(res.revision) ? { revision: res.revision } : {}),
      }
      panes.set(targetId, updatedPane)
      const fresh = freshSpawns.get(id)
      if (fresh) fresh.pane = updatedPane
    }
    if (serverBindings.has(id)) {
      serverBindings.set(id, { ...serverBindings.get(id), runtimeMeta: mergedRuntime })
    }
    rebuildBindings()
    notifyBridgeSessionUpdated(id)
    if (client === api) {
      try { void getSharedFleetStore().refresh?.() } catch { /* ignore */ }
    }
    return { ...res, ok: true, runtime: mergedRuntime }
  } catch (error) {
    return {
      ok: false,
      reason: error?.reason || error?.code || 'bridge-unavailable',
      message: String(error?.message || error || '切换 ACP 配置失败'),
    }
  }
}

export async function stopBridgedAcpSession(sessionId, { client = api } = {}) {
  const id = String(sessionId ?? '').trim()
  const binding = getRawBindingForSession(id) ?? getBridgeSessionDescriptor(id)
  if (!id || !binding) {
    return { ok: false, reason: 'unknown-session', message: '未找到对应的 ACP 会话' }
  }
  if (typeof client?.acp?.disconnectAcp !== 'function') {
    return { ok: false, reason: 'unsupported', message: '当前后端暂不支持停止 ACP 会话' }
  }
  const targetId = binding.paneId || binding.sessionId
  try {
    const res = await client.acp.disconnectAcp(targetId)
    if (!res || res.ok === false) {
      return {
        ...(res && typeof res === 'object' ? res : {}),
        ok: false,
        reason: res?.reason || 'disconnect-failed',
        message: res?.message || res?.error?.message || (typeof res?.error === 'string' ? res.error : '') || res?.reason || '停止 ACP 会话失败',
      }
    }
    freshSpawns.delete(id)
    panes.delete(targetId)
    const prev = serverBindings.get(id) || {
      sessionId: id,
      paneId: targetId,
      runtime: 'acp',
      engine: 'acp',
      title: binding.title,
      cwd: binding.cwd,
      workspacePath: binding.workspacePath,
      agentKind: binding.agentKind,
    }
    serverBindings.set(id, {
      ...prev,
      running: false,
      status: 'stopped',
      hidden: prev.hidden === true,
    })
    rebuildBindings()
    notifyBridgeSessionUpdated(id)
    if (client === api) {
      void loadServerBindings({ reconcile: false })
      try { void getSharedFleetStore().refresh?.() } catch { /* ignore */ }
    }
    return { ...res, ok: true, disconnected: res.disconnected !== false, sessionId: id }
  } catch (error) {
    return {
      ok: false,
      reason: error?.reason || error?.code || 'bridge-unavailable',
      message: String(error?.message || error || '停止 ACP 会话失败'),
    }
  }
}

export function sendBridgedPrompt(sessionId, text, { client = api } = {}) {
  const binding = getRawBindingForSession(sessionId)
  if (!binding || !String(text ?? '').trim()) {
    return Promise.resolve({
      ok: false,
      reason: !binding ? 'unknown-session' : 'empty-prompt',
      message: !binding ? '当前桥接会话已离线或不可用' : '请输入要发送的内容',
    })
  }
  if (typeof client?.panes?.act !== 'function') {
    return Promise.resolve({ ok: false, reason: 'bridge-unavailable', message: '发送通道当前不可用' })
  }
  return Promise.resolve(client.panes.act({ pane: binding.paneId, verb: 'prompt', text: String(text) }))
    .then((res) => {
      if (res && res.ok === false) {
        const failure = {
          ...res,
          ok: false,
          reason: res.reason || 'send-failed',
          message: res.message || res.error?.message || (typeof res.error === 'string' ? res.error : '') || res.reason || '发送失败，请重试',
        }
        noteBridgeSendOutcome(sessionId, failure)
        return failure
      }
      noteBridgeSendOutcome(sessionId, null)
      notifyBridgeSessionUpdated(sessionId)
      return res ?? { ok: true }
    })
    .catch((err) => {
      const failure = {
        ok: false,
        reason: err?.reason || err?.code || 'bridge-unavailable',
        message: String(err?.message || err || '发送失败，请重试'),
      }
      noteBridgeSendOutcome(sessionId, failure)
      return failure
    })
}

const UNREACHABLE_SEND_REASONS = new Set(['herdr-offline', 'session-offline', 'unknown-pane', 'bridge-unavailable', 'acp-disabled'])

/**
 * The last send failing because the agent is unreachable is one of the two things that earns the 已断开 bar (the other,
 * a crash mid-turn, is recorded by the host). Refusals (policy, a pending permission) are not disconnects. A send that
 * went through clears it.
 */
function noteBridgeSendOutcome(sessionId, failure) {
  const id = String(sessionId ?? '').trim()
  const current = serverBindings.get(id)
  if (!id || !current) return
  if (!failure) {
    if (current.disconnect) patchBridgeBinding(id, { disconnect: null })
    return
  }
  if (!UNREACHABLE_SEND_REASONS.has(String(failure.reason))) return
  patchBridgeBinding(id, { disconnect: { kind: 'send-failed', at: Date.now(), message: String(failure.message ?? '') } })
}

/**
 * The words and the bar for an import job, shared by the picker and the inline 续聊 button: "回填 120 / 200 轮" while the
 * transcript is mirrored (determinate), then an indeterminate "正在恢复 ACP 会话…" while the engine is brought back.
 */
export function describeImportJob(job) {
  if (!job || typeof job !== 'object') return { label: '', ratio: null }
  const total = Number(job.total) > 0 ? Number(job.total) : 0
  const done = Math.max(0, Math.min(Number(job.done) || 0, total || Number.MAX_SAFE_INTEGER))
  if (job.phase === 'resolving') return { label: '正在恢复 ACP 会话…', ratio: null }
  if (job.phase === 'done') return { label: total > 0 ? `回填 ${total} / ${total} 轮` : '已完成', ratio: 1 }
  if (total > 0) return { label: `回填 ${done} / ${total} 轮`, ratio: done / total }
  return { label: '正在回填历史…', ratio: null }
}

const RUNNING_IMPORT_STATES = new Set(['discovered', 'importing', 'resolving'])
const isImportRunning = (job) => Boolean(job) && (job.status === 'running' || (job.status === undefined && RUNNING_IMPORT_STATES.has(job.state)))
const defaultSleep = (ms) => new Promise((resolve) => {
  if (typeof setTimeout === 'function') setTimeout(resolve, ms)
  else resolve()
})

/**
 * Import (or upgrade) a history entry and follow it to the end. Asks for a background job (`async: true`), polls it
 * (250 ms, backing off to 1 s), reports every poll through `onProgress(job)`, and settles to the final job: `ok: true`,
 * or `ok: false` with `state: 'needs-auth'` / `'failed'`. A server that answers synchronously (an older backend, the
 * fixture adapter, or a plain reuse) is handled the same way: its answer is simply already final.
 * The binding the server returns is merged into the local store so the UI does not wait for the cached bindings read.
 */
export async function runBridgedHistoryImport(body, {
  client = api,
  acp = null,
  onProgress = null,
  isCancelled = null,
  intervalMs = 250,
  maxIntervalMs = 1000,
  maxWaitMs = 120_000,
  maxPolls = 600,
  sleep = defaultSleep,
} = {}) {
  const acpApi = acp ?? client?.acp ?? null
  if (typeof acpApi?.importHistory !== 'function') {
    return { ok: false, reason: 'unsupported', message: '当前后端暂不支持 ACP 历史导入接口' }
  }
  let job = await acpApi.importHistory({ ...(body ?? {}), async: true })
  if (!job || (job.ok === false && job.state !== 'needs-auth')) {
    return { ...(job ?? {}), ok: false, reason: job?.reason || 'import-failed', message: job?.message || job?.error?.message || '导入历史对话失败' }
  }
  if (isImportRunning(job) && job.importId && typeof acpApi.getImport === 'function') {
    onProgress?.(job)
    const startedAt = Date.now()
    let delay = intervalMs
    let failedPolls = 0
    for (let poll = 0; isImportRunning(job) && poll < maxPolls; poll += 1) {
      if (isCancelled?.()) return { ...job, ok: false, cancelled: true }
      if (Date.now() - startedAt > maxWaitMs) return { ...job, ok: false, timedOut: true, reason: 'timeout', message: '导入仍在后台进行，稍后可在侧栏查看' }
      await sleep(delay)
      delay = Math.min(maxIntervalMs, Math.round(delay * 1.5))
      if (isCancelled?.()) return { ...job, ok: false, cancelled: true }
      let next = null
      try { next = await acpApi.getImport(job.importId) } catch { next = null }
      if (!next || next.ok === false) {
        failedPolls += 1
        if (failedPolls >= 3) return { ...job, ok: false, reason: 'poll-failed', message: next?.message || '无法获取导入进度' }
        continue
      }
      failedPolls = 0
      job = { ...job, ...next }
      onProgress?.(job)
    }
  }
  const failed = job.status === 'failed' || job.state === 'failed' || job.state === 'needs-auth'
  if (job.binding && job.sessionId) patchBridgeBinding(job.sessionId, job.binding)
  void refreshBridgeBindings({ reconcile: false })
  if (failed) {
    return {
      ...job,
      ok: false,
      reason: job.error?.reason || job.reason || job.state || 'import-failed',
      message: job.error?.message || job.message || '导入历史对话失败',
    }
  }
  return { ...job, ok: true }
}

/**
 * The ACP `authenticate` call, shared by the inline 认证 button and the picker's 去认证. An injected `onAuthenticate`
 * wins, then the client the caller handed in, then the bridge transport, then a default SDK client. (In the product the
 * client and the transport sit on the same adapter; the order only matters to whoever injects one.)
 */
export async function authenticateBridgedAcp(rawId, { methodId = '', client = null, transport = null, onAuthenticate = null } = {}) {
  const payload = methodId ? { methodId } : {}
  if (typeof onAuthenticate === 'function') return await onAuthenticate(rawId, payload)
  if (typeof client?.acp?.authenticateAcpSession === 'function') return await client.acp.authenticateAcpSession(rawId, payload)
  const tx = transport ?? getBridgeTransport()
  if (typeof tx?.authenticateAcpSession === 'function') return await tx.authenticateAcpSession(rawId, payload)
  const fallbackApi = client ? null : createFleetApiClient()?.acp
  if (typeof fallbackApi?.authenticateAcpSession === 'function') return await fallbackApi.authenticateAcpSession(rawId, payload)
  return { ok: false, message: '当前后端暂不支持 ACP 认证接口' }
}

export function interruptBridgedSession(sessionId) {
  const binding = getRawBindingForSession(sessionId)
  if (!binding) return Promise.resolve({ ok: false, reason: 'unknown-session' })
  return Promise.resolve(api.panes.act({ pane: binding.paneId, verb: 'interrupt' }))
    .then((res) => {
      notifyBridgeSessionUpdated(sessionId)
      return res
    })
    .catch(() => ({ ok: false, reason: 'bridge-unavailable' }))
}

export function answerBridgedSession(sessionId, text, expectRevision) {
  const binding = getRawBindingForSession(sessionId)
  if (!binding) return Promise.resolve({ ok: false, reason: 'unknown-session' })
  return Promise.resolve(api.panes.act({ pane: binding.paneId, verb: 'answer', text: String(text ?? ''), ...(expectRevision == null ? {} : { expectRevision }) }))
    .then((res) => {
      notifyBridgeSessionUpdated(sessionId)
      return res
    })
    .catch(() => ({ ok: false, reason: 'bridge-unavailable' }))
}

function normalizeApprovalDecision(decision) {
  const raw = String(decision ?? '').trim().toLowerCase()
  if (raw === 'deny' || raw === 'reject' || raw === 'reject_once' || raw === 'n' || raw === 'no') return 'deny'
  if (raw === 'always_allow' || raw === 'allow_always' || raw === 'always') return 'always_allow'
  return 'approve'
}

function findMatchingApprovalOptionId(options, normalizedDecision) {
  if (!Array.isArray(options) || options.length === 0) return null
  const optionIdOf = (opt) => {
    if (!opt || typeof opt !== 'object') return null
    const id = opt.optionId ?? opt.id ?? opt.value
    return id !== undefined && id !== null && String(id).trim() !== '' ? String(id).trim() : null
  }
  const optionTextOf = (opt) => {
    if (opt && typeof opt === 'object') {
      return `${opt.kind ?? ''} ${opt.optionId ?? ''} ${opt.id ?? ''} ${opt.name ?? ''} ${opt.label ?? ''} ${opt.title ?? ''}`.toLowerCase()
    }
    return String(opt ?? '').toLowerCase()
  }
  if (normalizedDecision === 'always_allow') {
    const hit = options.find((opt) => /allow[_ -]?always|always|始终|永久|allow[_ -]?all/.test(optionTextOf(opt)))
    return optionIdOf(hit)
  }
  if (normalizedDecision === 'deny') {
    const hit = options.find((opt) => /reject[_ -]?once|reject|deny|拒绝|cancel/.test(optionTextOf(opt)))
    return optionIdOf(hit)
  }
  const hit = options.find((opt) => /allow[_ -]?once/.test(optionTextOf(opt)))
    ?? options.find((opt) => /allow|approve|允许/.test(optionTextOf(opt)) && !/always|始终|永久/.test(optionTextOf(opt)))
  return optionIdOf(hit)
}

export function resolveApprovalAnswer(decision, approval = null, engine = 'herdr') {
  const normalized = normalizeApprovalDecision(decision)
  const isAcp = String(engine ?? '').toLowerCase() === 'acp' || approval?.source === 'acp'
  const acpDecision = normalized === 'deny'
    ? 'reject_once'
    : normalized === 'always_allow'
      ? 'allow_always'
      : 'allow_once'
  const matchedOptionId = findMatchingApprovalOptionId(approval?.options, normalized)
  const text = isAcp
    ? (matchedOptionId || acpDecision)
    : (normalized === 'deny' ? 'n' : (matchedOptionId || 'y'))
  return {
    decision: normalized,
    acpDecision,
    text,
    isAcp,
    matchedOptionId: matchedOptionId || null,
    optionId: matchedOptionId || acpDecision,
  }
}

const ACP_TERMINAL_PERMISSION_REASONS = new Set([
  'policy-denied',
  'permission-expired',
  'no-pending-permission',
  'invalid-permission-decision',
])

export async function respondBridgedApproval(sessionId, decision, approval = null, { client = api, binding: bindingOverride = null } = {}) {
  const binding = bindingOverride ?? getRawBindingForSession(sessionId)
  if (!binding) return { ok: false, reason: 'unknown-session' }
  const effectiveApproval = approval ?? (binding.pane?.pendingApproval && typeof binding.pane.pendingApproval === 'object' ? binding.pane.pendingApproval : null)
  const resolved = resolveApprovalAnswer(decision, effectiveApproval, binding.engine)
  const expectRevision = effectiveApproval?.revision ?? binding.pane?.revision ?? null
  const requestId = effectiveApproval?.requestId ?? effectiveApproval?.id ?? null
  const acpClient = client?.acp
  if (resolved.isAcp && acpClient) {
    if (typeof acpClient.respondAcpPermission === 'function') {
      try {
        const targetId = binding.paneId || binding.sessionId
        const res = await acpClient.respondAcpPermission(targetId, {
          requestId,
          decision: resolved.acpDecision,
          ...(resolved.matchedOptionId ? { optionId: resolved.matchedOptionId } : {}),
          ...(expectRevision == null ? {} : { expectRevision }),
        })
        if (res && res.ok !== false) {
          notifyBridgeSessionUpdated(sessionId)
          return res
        }
        if (res && ACP_TERMINAL_PERMISSION_REASONS.has(res.reason)) {
          return res
        }
      } catch { /* fall back to legacy ACP responder or standard panes.act answer below */ }
    }
    const acpResponder = acpClient.respondPermission
      ?? acpClient.answerPermission
      ?? acpClient.decidePermission
      ?? acpClient.approvePermission
    if (typeof acpResponder === 'function') {
      try {
        const res = await acpResponder({
          sessionId: binding.sessionId,
          paneId: binding.paneId,
          requestId,
          decision: resolved.acpDecision,
          optionId: resolved.optionId,
          ...(expectRevision == null ? {} : { expectRevision }),
        })
        notifyBridgeSessionUpdated(sessionId)
        return res
      } catch { /* fall back to standard panes.act answer below */ }
    }
  }
  if (typeof client?.panes?.act !== 'function') {
    return { ok: false, reason: 'bridge-unavailable' }
  }
  try {
    const res = await client.panes.act({
      pane: binding.paneId,
      verb: 'answer',
      text: resolved.text,
      ...(expectRevision == null ? {} : { expectRevision }),
    })
    notifyBridgeSessionUpdated(sessionId)
    return res
  } catch {
    return { ok: false, reason: 'bridge-unavailable' }
  }
}

export const approveBridgedSession = respondBridgedApproval

export function listBridgeFiles(sessionId, query = '', { client = api, binding: bindingOverride = null } = {}) {
  const binding = bindingOverride ?? getRawBindingForSession(sessionId)
  const targetPaneId = binding?.paneId ?? String(sessionId ?? '').trim()
  if (!targetPaneId || typeof client?.files?.listFiles !== 'function') {
    return Promise.resolve({ ok: false, reason: 'unknown-session', files: [] })
  }
  return Promise.resolve(client.files.listFiles(targetPaneId, String(query ?? '')))
    .then((res) => (res && typeof res === 'object' ? res : { ok: false, files: [] }))
    .catch(() => ({ ok: false, reason: 'bridge-unavailable', files: [] }))
}

export async function getBridgeFrames(sessionId, options, { client = api, binding: bindingOverride = null } = {}) {
  const binding = bindingOverride ?? getRawBindingForSession(sessionId) ?? getBridgeSessionDescriptor(sessionId)
  if (!binding) return { ok: false, reason: 'unknown-session', frames: [] }
  if (binding.engine === 'acp' && typeof client?.acp?.getAcpFrames === 'function') {
    try {
      const res = await client.acp.getAcpFrames(binding.paneId || binding.sessionId, options)
      if (res && res.ok !== false && Array.isArray(res.frames)) {
        if (res.frames.length > 0 || res.pendingPermission || res.source === 'live' || res.source === 'history') {
          return res
        }
      }
    } catch { /* fall back to standard panes.getFrames below */ }
  }
  if (typeof client?.panes?.getFrames !== 'function') {
    return { ok: false, reason: 'bridge-unavailable', frames: [] }
  }
  return client.panes.getFrames(binding.paneId, options)
}

export function getBridgeScreen(sessionId, options) {
  const binding = getRawBindingForSession(sessionId) ?? getBridgeSessionDescriptor(sessionId)
  return binding ? api.panes.getScreen(binding.paneId, options) : Promise.resolve({ ok: false, reason: 'unknown-session' })
}

export function getBridgeDiff(sessionId, options) {
  const binding = getRawBindingForSession(sessionId) ?? getBridgeSessionDescriptor(sessionId)
  if (!binding) return Promise.resolve({ ok: false, reason: 'unknown-session' })
  const method = api.git.getDiff ?? api.git.getGitDiff
  return typeof method === 'function' ? method(binding.paneId, options) : Promise.resolve({ ok: false, reason: 'unsupported' })
}

export function getBridgeTransport() {
  try { return getSharedFleetStore().transport ?? api.adapter ?? null } catch { return api.adapter ?? null }
}

export function resetBridgeStoreForTest() {
  serverBindings.clear()
  bindings.clear()
  archivedBindings.clear()
  knownBindings.clear()
  descriptorCache.clear()
  sessionTagsCache.clear()
  workspaceMetaCache.clear()
  panes.clear()
  freshSpawns.clear()
  hiddenSessions.clear()
  hiddenWorkspaces.clear()
  sessionTabs.clear()
  sessionRefreshSeqs.clear()
  sessionHandlers.clear()
  dismissedNotices.clear()
  filterState = { ...DEFAULT_FILTER, tagFilter: [] }
  workspaceSyncPrefs = createDefaultWorkspaceSyncPrefs()
  workspaceCatalogSnapshot = Object.freeze([])
  sharedSnapshot = null
  serverLoadPending = null
  serverLoadInitiated = false
  serverBindingsLoaded = false
  bridgeNavigator = null
  bridgeNativeDshStarter = null
  activePanesSnapshot = Object.freeze([])
  rebuildSidebarCounts()
  setFilterAttribute(filterState)
  emit()
}

setFilterAttribute(filterState)
