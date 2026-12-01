import fs from 'node:fs/promises'
import path from 'node:path'
import { fleetDataPath } from '../core/fleet-paths.js'

export const DEFAULT_SYNC_PREFS = Object.freeze({
  enabled: true,
  syncMode: 'active-24h',
  hideShells: true,
  hideDormantHours: 24,
  engineFilter: 'all',
  activeOnly: false,
  hiddenWorkspaces: Object.freeze([]),
  hiddenSessions: Object.freeze([]),
  includedWorkspaces: Object.freeze([]),
})

const SYNC_MODES = new Set(['active-24h', 'whitelist', 'all'])
const ENGINE_FILTERS = new Set(['all', 'dsh', 'herdr', 'acp'])

export function defaultPrefsPath(options = {}) {
  return fleetDataPath('workspace-sync.json', options)
}

const DEFAULT_PREFS_PATH = defaultPrefsPath()

function listOfStrings(value) {
  return [...new Set((Array.isArray(value) ? value : []).map((item) => String(item ?? '').trim()).filter(Boolean))]
}

export function normalizeSyncPrefs(value = {}) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const dormant = Number(input.hideDormantHours)
  return {
    enabled: input.enabled !== false,
    syncMode: SYNC_MODES.has(input.syncMode) ? input.syncMode : DEFAULT_SYNC_PREFS.syncMode,
    hideShells: input.hideShells !== false,
    hideDormantHours: Number.isFinite(dormant) && dormant >= 0 ? dormant : DEFAULT_SYNC_PREFS.hideDormantHours,
    engineFilter: ENGINE_FILTERS.has(input.engineFilter) ? input.engineFilter : DEFAULT_SYNC_PREFS.engineFilter,
    activeOnly: input.activeOnly === true,
    hiddenWorkspaces: listOfStrings(input.hiddenWorkspaces),
    hiddenSessions: listOfStrings(input.hiddenSessions),
    includedWorkspaces: listOfStrings(input.includedWorkspaces),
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

export async function hideWorkspaceSyncItem(item, options = {}) {
  const prefs = await loadWorkspaceSyncPrefs(options)
  const kind = item?.kind ?? item?.type
  const key = itemKey(item)
  if (!key) return prefs
  if (kind === 'session' || kind === 'pane') prefs.hiddenSessions = listOfStrings([...prefs.hiddenSessions, key])
  else prefs.hiddenWorkspaces = listOfStrings([...prefs.hiddenWorkspaces, key])
  return saveWorkspaceSyncPrefs(prefs, options)
}

export async function unhideWorkspaceSyncItem(item, options = {}) {
  const prefs = await loadWorkspaceSyncPrefs(options)
  const kind = item?.kind ?? item?.type
  const key = itemKey(item)
  if (!key) return prefs
  if (kind === 'session' || kind === 'pane') prefs.hiddenSessions = prefs.hiddenSessions.filter((value) => value !== key)
  else prefs.hiddenWorkspaces = prefs.hiddenWorkspaces.filter((value) => value !== key)
  return saveWorkspaceSyncPrefs(prefs, options)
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

function paneEngine(pane) {
  const raw = firstValue(pane?.engine, pane?.engineId, pane?.provider, pane?.source, pane?.agent?.engine, pane?.agent?.kind, pane?.kind)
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

export function shouldShowPaneInWorkspace(pane = {}, prefs = DEFAULT_SYNC_PREFS, now = Date.now()) {
  const normalized = normalizeSyncPrefs(prefs)
  if (!normalized.enabled) return false
  const workspace = workspaceKey(pane)
  const session = sessionKey(pane)
  if (normalized.hiddenWorkspaces.includes(workspace) || normalized.hiddenSessions.includes(session)) return false
  if (normalized.hideShells && isShell(pane)) return false
  if (normalized.syncMode === 'whitelist' && !normalized.includedWorkspaces.includes(workspace)) return false
  if (normalized.engineFilter !== 'all' && paneEngine(pane) !== normalized.engineFilter) return false
  const active = isActive(pane, now, normalized.hideDormantHours)
  if (normalized.activeOnly && active !== true) return false
  if (normalized.syncMode === 'active-24h' && active === false) return false
  return true
}

export { DEFAULT_PREFS_PATH }
