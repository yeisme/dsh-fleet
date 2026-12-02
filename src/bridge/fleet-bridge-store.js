import { useSyncExternalStore } from 'react'
import { createFleetApiClient } from '../sdk/fleet-api-client.js'
import { getSharedFleetStore } from '../fleet/store-client.js'

const FILTERS = new Set(['all', 'dsh', 'herdr', 'acp'])
const DEFAULT_FILTER = Object.freeze({ engineFilter: 'all', activeOnly: false, hideShells: false })
const FLEET_BRIDGE_ID_RE = /^fleet-(herdr|acp)-/i
const FRESH_SPAWN_GRACE_MS = 8000
const api = createFleetApiClient()
const serverBindings = new Map()
const bindings = new Map()
const archivedBindings = new Map()
const knownBindings = new Map()
const descriptorCache = new Map()
const panes = new Map()
const freshSpawns = new Map()
const hiddenSessions = new Set()
const hiddenWorkspaces = new Set()
const sessionTabs = new Map()
const sessionRefreshSeqs = new Map()
const sessionHandlers = new Map()
const listeners = new Set()
let activePanesSnapshot = Object.freeze([])
let filterState = { ...DEFAULT_FILTER }
let sharedUnsubscribe = null
let sharedSnapshot = null
let serverLoadPending = null
let serverLoadInitiated = false
let serverBindingsLoaded = false
let bridgeNavigator = null
let bridgeNativeDshStarter = null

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
    const value = next.engineFilter === 'all' && !next.activeOnly
      ? 'all'
      : next.engineFilter + ':' + (next.activeOnly ? 'active' : 'all')
    globalThis.document?.documentElement?.setAttribute('data-fl-ws-filter', value)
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
  descriptorCache.clear()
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
  if (payload.prefs && typeof payload.prefs === 'object') {
    hiddenSessions.clear()
    for (const key of Array.isArray(payload.prefs.hiddenSessions) ? payload.prefs.hiddenSessions : []) hiddenSessions.add(String(key))
    hiddenWorkspaces.clear()
    for (const key of Array.isArray(payload.prefs.hiddenWorkspaces) ? payload.prefs.hiddenWorkspaces : []) hiddenWorkspaces.add(String(key))
    const nextFilter = {
      engineFilter: FILTERS.has(payload.prefs.engineFilter) ? payload.prefs.engineFilter : filterState.engineFilter,
      activeOnly: typeof payload.prefs.activeOnly === 'boolean' ? payload.prefs.activeOnly : filterState.activeOnly,
      hideShells: typeof payload.prefs.hideShells === 'boolean' ? payload.prefs.hideShells : filterState.hideShells,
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
  if (binding.worktree && hiddenWorkspaces.has(String(binding.worktree))) return false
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

export function useFleetBinding(sessionId) {
  return useSyncExternalStore(subscribe, () => getVisibleBindingForSession(sessionId), () => getVisibleBindingForSession(sessionId))
}

export function useBridgePane(sessionId) {
  return useSyncExternalStore(subscribe, () => getBridgePane(sessionId), () => getBridgePane(sessionId))
}

export function useBridgeFilterState() {
  return useSyncExternalStore(subscribe, () => filterState, () => filterState)
}

export function setBridgeFilterState(patch = {}, { persist = false } = {}) {
  const next = {
    engineFilter: FILTERS.has(patch.engineFilter) ? patch.engineFilter : filterState.engineFilter,
    activeOnly: patch.activeOnly === undefined ? filterState.activeOnly : Boolean(patch.activeOnly),
    hideShells: patch.hideShells === undefined ? filterState.hideShells : Boolean(patch.hideShells),
  }
  if (next.engineFilter === filterState.engineFilter && next.activeOnly === filterState.activeOnly && next.hideShells === filterState.hideShells) return filterState
  filterState = next
  setFilterAttribute(filterState)
  emit()
  if (persist && typeof globalThis.window !== 'undefined' && typeof api.workspaceSync?.savePrefs === 'function') {
    void api.workspaceSync.savePrefs(next).then(() => loadServerBindings()).catch(() => {})
  }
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

export function hideBridgedSession(sessionId) {
  const id = String(sessionId ?? '').trim()
  if (!id) return Promise.resolve({ ok: false, reason: 'invalid-session' })
  hiddenSessions.add(id)
  if (serverBindings.has(id)) {
    serverBindings.set(id, { ...serverBindings.get(id), hidden: true })
  }
  rebuildBindings()
  return Promise.resolve(api.workspaceSync?.hideItem?.({ kind: 'session', key: id, sessionId: id })).then((res) => {
    void loadServerBindings()
    return res
  }).catch(() => ({ ok: false, reason: 'workspace-sync-failed' }))
}

export function hideBridgedWorkspace(path) {
  const value = String(path ?? '').trim()
  if (!value) return Promise.resolve({ ok: false, reason: 'invalid-workspace' })
  hiddenWorkspaces.add(value)
  rebuildBindings()
  return Promise.resolve(api.workspaceSync?.hideItem?.({ kind: 'workspace', key: value, path: value })).then((res) => {
    void loadServerBindings()
    return res
  }).catch(() => ({ ok: false, reason: 'workspace-sync-failed' }))
}

function responseSessionId(response) {
  return response?.sessionId ?? response?.binding?.sessionId ?? response?.id ?? response?.pane?.sessionId ?? response?.pane?.id ?? response?.session?.id ?? response?.paneId ?? null
}

export async function spawnBridgedSession(opts = {}, { client = api } = {}) {
  const engine = String(opts.engine ?? opts.engineType ?? 'herdr').toLowerCase()
  const rawWorkspacePath = opts.workspacePath || opts.cwd || ''
  const workspacePath = typeof rawWorkspacePath === 'string' ? rawWorkspacePath.trim() : ''
  let response
  try {
    if (typeof client?.workspaceSync?.spawnSession === 'function') {
      response = await client.workspaceSync.spawnSession({
        ...opts,
        engine,
        ...(workspacePath ? { workspacePath } : {}),
        confirm: true,
      })
      if (response?.ok === false && (response.reason === 'unsupported' || response.reason === 'host-unavailable')) {
        response = engine === 'acp'
          ? await client.acp?.connectAcp?.({ ...opts, engine: 'acp', confirm: true })
          : await client.spawn?.spawn?.({ ...opts, engine: 'herdr', bridge: true, confirm: true })
      }
    } else {
      response = engine === 'acp'
        ? await client.acp?.connectAcp?.({ ...opts, engine: 'acp', confirm: true })
        : await client.spawn?.spawn?.({ ...opts, engine: 'herdr', bridge: true, confirm: true })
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

  const cwd = desc.cwd || desc.worktree || desc.workspacePath || ''
  const spawnRes = await spawnBridgedSession({
    engine: 'herdr',
    ...(cwd ? { cwd, workspacePath: cwd } : {}),
    ...(desc.agentKind && desc.agentKind !== 'herdr' && desc.agentKind !== 'default' ? { agentKind: desc.agentKind } : {}),
    ...(desc.title ? { title: desc.title } : {}),
  }, { client })
  if (!spawnRes || spawnRes.ok === false) {
    return {
      ok: false,
      reason: spawnRes?.reason || 'herdr-spawn-failed',
      message: spawnRes?.message || '重新拉起 Herdr 会话失败',
    }
  }
  return { ...spawnRes, ok: true, spawned: true }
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
        return {
          ...res,
          ok: false,
          reason: res.reason || 'send-failed',
          message: res.message || res.error?.message || (typeof res.error === 'string' ? res.error : '') || res.reason || '发送失败，请重试',
        }
      }
      notifyBridgeSessionUpdated(sessionId)
      return res ?? { ok: true }
    })
    .catch((err) => ({
      ok: false,
      reason: err?.reason || err?.code || 'bridge-unavailable',
      message: String(err?.message || err || '发送失败，请重试'),
    }))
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
  panes.clear()
  freshSpawns.clear()
  hiddenSessions.clear()
  hiddenWorkspaces.clear()
  sessionTabs.clear()
  sessionRefreshSeqs.clear()
  sessionHandlers.clear()
  filterState = { ...DEFAULT_FILTER }
  sharedSnapshot = null
  serverLoadPending = null
  serverLoadInitiated = false
  serverBindingsLoaded = false
  bridgeNavigator = null
  bridgeNativeDshStarter = null
  activePanesSnapshot = Object.freeze([])
  setFilterAttribute(filterState)
  emit()
}

setFilterAttribute(filterState)
