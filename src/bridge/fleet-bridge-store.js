import { useSyncExternalStore } from 'react'
import { createFleetApiClient } from '../sdk/fleet-api-client.js'
import { getSharedFleetStore } from '../fleet/store-client.js'

const FILTERS = new Set(['all', 'dsh', 'herdr', 'acp'])
const DEFAULT_FILTER = Object.freeze({ engineFilter: 'all', activeOnly: false, hideShells: false })
const api = createFleetApiClient()
const bindings = new Map()
const panes = new Map()
const hiddenSessions = new Set()
const hiddenWorkspaces = new Set()
const listeners = new Set()
let filterState = { ...DEFAULT_FILTER }
let sharedUnsubscribe = null
let sharedSnapshot = null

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

function applySnapshot(snapshot) {
  sharedSnapshot = snapshot ?? null
  panes.clear()
  bindings.clear()
  const list = Array.isArray(snapshot?.state?.panes)
    ? snapshot.state.panes
    : Array.isArray(snapshot?.panes) ? snapshot.panes : []
  for (const pane of list) {
    const paneId = pane?.id === undefined || pane?.id === null ? null : String(pane.id)
    if (paneId) panes.set(paneId, pane)
    const sessionId = paneSessionId(pane)
    const binding = normalizeBinding(pane, sessionId)
    if (binding) bindings.set(sessionId, binding)
  }
  emit()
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

export function getVisibleBindingForSession(sessionId) {
  const binding = getBindingForSession(sessionId)
  return filterVisible(binding) ? binding : null
}

export function getRawBindingForSession(sessionId) {
  ensureSharedSubscription()
  return bindings.get(String(sessionId ?? '')) ?? null
}

export function getBridgePane(sessionId) {
  const binding = getRawBindingForSession(sessionId)
  return binding?.pane ?? panes.get(String(sessionId ?? '')) ?? null
}

export function getBridgePanes() {
  ensureSharedSubscription()
  return [...bindings.values()]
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

export function setBridgeFilterState(patch = {}) {
  const next = {
    engineFilter: FILTERS.has(patch.engineFilter) ? patch.engineFilter : filterState.engineFilter,
    activeOnly: patch.activeOnly === undefined ? filterState.activeOnly : Boolean(patch.activeOnly),
    hideShells: patch.hideShells === undefined ? filterState.hideShells : Boolean(patch.hideShells),
  }
  if (next.engineFilter === filterState.engineFilter && next.activeOnly === filterState.activeOnly && next.hideShells === filterState.hideShells) return filterState
  filterState = next
  setFilterAttribute(filterState)
  emit()
  return filterState
}

export function refreshBridgeBindings() {
  ensureSharedSubscription()
  const shared = getSharedFleetStore()
  try { applySnapshot(shared.getSnapshot?.() ?? null) } catch { /* keep the last good snapshot */ }
  try {
    const result = shared.refresh?.()
    return Promise.resolve(result).then(() => {
      applySnapshot(shared.getSnapshot?.() ?? sharedSnapshot)
      return getBridgePanes()
    }).catch(() => getBridgePanes())
  } catch {
    return Promise.resolve(getBridgePanes())
  }
}

export function hideBridgedSession(sessionId) {
  const id = String(sessionId ?? '').trim()
  if (!id) return Promise.resolve({ ok: false, reason: 'invalid-session' })
  hiddenSessions.add(id)
  emit()
  return Promise.resolve(api.workspaceSync?.hideItem?.({ kind: 'session', sessionId: id })).catch(() => ({ ok: false, reason: 'workspace-sync-failed' }))
}

export function hideBridgedWorkspace(path) {
  const value = String(path ?? '').trim()
  if (!value) return Promise.resolve({ ok: false, reason: 'invalid-workspace' })
  hiddenWorkspaces.add(value)
  emit()
  return Promise.resolve(api.workspaceSync?.hideItem?.({ kind: 'workspace', path: value })).catch(() => ({ ok: false, reason: 'workspace-sync-failed' }))
}

function responseSessionId(response) {
  return response?.sessionId ?? response?.id ?? response?.pane?.sessionId ?? response?.pane?.id ?? response?.session?.id ?? response?.paneId ?? null
}

export async function spawnBridgedSession(opts = {}) {
  const engine = String(opts.engine ?? opts.engineType ?? 'herdr').toLowerCase()
  let response
  try {
    response = engine === 'acp'
      ? await api.acp.connectAcp({ ...opts, engine: 'acp' })
      : await api.spawn.spawn({ ...opts, engine: 'herdr', bridge: true })
  } catch (error) {
    return { ok: false, reason: 'bridge-unavailable', message: String(error?.message ?? error) }
  }
  const sessionId = responseSessionId(response)
  if (sessionId !== null && sessionId !== undefined) {
    const id = String(sessionId)
    const binding = normalizeBinding({
      ...response?.pane,
      ...response,
      id: response?.pane?.id ?? response?.paneId ?? id,
      sessionId: id,
      bridge: true,
      source: engine,
      engine,
    }, id)
    if (binding) bindings.set(id, binding)
    emit()
  }
  return { ...response, sessionId: sessionId === null || sessionId === undefined ? null : String(sessionId) }
}

export function sendBridgedPrompt(sessionId, text) {
  const binding = getRawBindingForSession(sessionId)
  if (!binding || !String(text ?? '').trim()) return Promise.resolve({ ok: false, reason: 'unknown-session' })
  return Promise.resolve(api.panes.act({ pane: binding.paneId, verb: 'prompt', text: String(text) })).catch(() => ({ ok: false, reason: 'bridge-unavailable' }))
}

export function interruptBridgedSession(sessionId) {
  const binding = getRawBindingForSession(sessionId)
  if (!binding) return Promise.resolve({ ok: false, reason: 'unknown-session' })
  return Promise.resolve(api.panes.act({ pane: binding.paneId, verb: 'interrupt' })).catch(() => ({ ok: false, reason: 'bridge-unavailable' }))
}

export function answerBridgedSession(sessionId, text, expectRevision) {
  const binding = getRawBindingForSession(sessionId)
  if (!binding) return Promise.resolve({ ok: false, reason: 'unknown-session' })
  return Promise.resolve(api.panes.act({ pane: binding.paneId, verb: 'answer', text: String(text ?? ''), ...(expectRevision == null ? {} : { expectRevision }) })).catch(() => ({ ok: false, reason: 'bridge-unavailable' }))
}

export function getBridgeFrames(sessionId, options) {
  const binding = getRawBindingForSession(sessionId)
  return binding ? api.panes.getFrames(binding.paneId, options) : Promise.resolve({ ok: false, reason: 'unknown-session', frames: [] })
}

export function getBridgeScreen(sessionId) {
  const binding = getRawBindingForSession(sessionId)
  return binding ? api.panes.getScreen(binding.paneId) : Promise.resolve({ ok: false, reason: 'unknown-session' })
}

export function getBridgeDiff(sessionId, options) {
  const binding = getRawBindingForSession(sessionId)
  if (!binding) return Promise.resolve({ ok: false, reason: 'unknown-session' })
  const method = api.git.getDiff ?? api.git.getGitDiff
  return typeof method === 'function' ? method(binding.paneId, options) : Promise.resolve({ ok: false, reason: 'unsupported' })
}

export function getBridgeTransport() {
  try { return getSharedFleetStore().transport ?? api.adapter ?? null } catch { return api.adapter ?? null }
}

setFilterAttribute(filterState)
