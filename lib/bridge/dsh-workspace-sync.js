import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import {
  expandTilde,
  fleetDataPath,
  isBlockedNonProjectDir,
  isFragmentedWorktreePath,
  resolveFleetDataDir,
  resolveGitProjectRoot,
} from '../core/fleet-paths.js'
import { hideWorkspaceSyncItem, loadWorkspaceSyncPrefs, shouldShowPaneInWorkspace, unhideWorkspaceSyncItem } from '../fleet/workspace-sync-prefs.js'

const SAFE_ID_RE = /[^A-Za-z0-9_-]/g
const MAX_ID_LENGTH = 64
const PROTECTED_WORKSPACE_NAMES = new Set(['default-workspace', 'demo-play'])

export function defaultBindingsPath(opts = {}) {
  return fleetDataPath('session-bindings.json', opts)
}

const DEFAULT_BINDINGS_PATH = defaultBindingsPath()

function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function nowValue(value) {
  const at = typeof value === 'number' && Number.isFinite(value) ? value : Date.now()
  return at < 1e12 ? Math.floor(at * 1000) : Math.floor(at)
}

function safePart(value) {
  return text(value, 'item').replace(SAFE_ID_RE, '-').replace(/^-+|-+$/g, '') || 'item'
}

export function isFleetSessionId(sessionId) {
  return String(sessionId ?? '').startsWith('fleet-')
}

export function bindingSessionId(runtime, rawId) {
  const prefix = runtime === 'acp' ? 'fleet-acp-' : 'fleet-herdr-'
  const cleanedRaw = runtime === 'acp'
    ? String(rawId ?? '').trim().replace(/^acp:/i, '')
    : String(rawId ?? '')
  const raw = safePart(cleanedRaw)
  const candidate = prefix + raw
  if (candidate.length <= MAX_ID_LENGTH) return candidate
  const digest = crypto.createHash('sha256').update(`${runtime}:${cleanedRaw}`).digest('hex').slice(0, 12)
  return (prefix + raw.slice(0, MAX_ID_LENGTH - prefix.length - digest.length - 1) + '-' + digest).slice(0, MAX_ID_LENGTH)
}

function clone(value) {
  return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value
}

export function createBindingStore({ bindingsPath, env, home } = {}) {
  const file = text(bindingsPath) || defaultBindingsPath({ env, home })
  let loaded = false
  let values = {}
  const managedWorkspaceIds = new Set()
  const managedWorkspacePaths = new Set()
  let writeQueue = Promise.resolve()

  const read = async () => {
    if (loaded) return values
    loaded = true
    try {
      const parsed = JSON.parse(await fsp.readFile(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (parsed.bindings && typeof parsed.bindings === 'object' && !Array.isArray(parsed.bindings)) {
          values = parsed.bindings
          for (const id of Array.isArray(parsed.managedWorkspaceIds) ? parsed.managedWorkspaceIds : []) {
            if (text(id)) managedWorkspaceIds.add(text(id))
          }
          for (const p of Array.isArray(parsed.managedWorkspacePaths) ? parsed.managedWorkspacePaths : []) {
            if (text(p)) managedWorkspacePaths.add(text(p))
          }
        } else {
          values = parsed
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.name !== 'SyntaxError') throw error
    }
    return values
  }

  const persist = async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    const payload = JSON.stringify({
      bindings: values,
      managedWorkspaceIds: [...managedWorkspaceIds],
      managedWorkspacePaths: [...managedWorkspacePaths],
    }, null, 2) + '\n'
    writeQueue = writeQueue.then(() => fsp.writeFile(file, payload, 'utf8'))
    return writeQueue
  }

  return Object.freeze({
    path: file,
    async load() { return clone(await read()) },
    async list() { return Object.values(await read()).map(clone) },
    async get(sessionId) { return clone((await read())[String(sessionId)] ?? null) },
    async set(binding) {
      await read()
      const id = String(binding?.sessionId ?? '')
      if (!id) return null
      values[id] = { ...values[id], ...clone(binding), sessionId: id }
      await persist()
      return clone(values[id])
    },
    async update(sessionId, patch) {
      await read()
      const id = String(sessionId ?? '')
      if (!id || !values[id]) return null
      values[id] = { ...values[id], ...clone(patch), sessionId: id }
      await persist()
      return clone(values[id])
    },
    async markHidden(sessionId, hidden = true) { return this.update(sessionId, { hidden: hidden === true, updatedAt: nowValue() }) },
    async getManagedWorkspaces() {
      await read()
      return {
        ids: [...managedWorkspaceIds],
        paths: [...managedWorkspacePaths],
      }
    },
    async trackManagedWorkspace({ id, path: wsPath } = {}) {
      await read()
      let changed = false
      const cleanId = text(id)
      const cleanPath = text(wsPath)
      if (cleanId && !managedWorkspaceIds.has(cleanId)) {
        managedWorkspaceIds.add(cleanId)
        changed = true
      }
      if (cleanPath && !managedWorkspacePaths.has(cleanPath)) {
        managedWorkspacePaths.add(cleanPath)
        changed = true
      }
      if (changed) await persist()
      return { ids: [...managedWorkspaceIds], paths: [...managedWorkspacePaths] }
    },
    async untrackManagedWorkspace({ id, path: wsPath } = {}) {
      await read()
      let changed = false
      const cleanId = text(id)
      const cleanPath = text(wsPath)
      if (cleanId && managedWorkspaceIds.delete(cleanId)) changed = true
      if (cleanPath && managedWorkspacePaths.delete(cleanPath)) changed = true
      if (changed) await persist()
      return { ids: [...managedWorkspaceIds], paths: [...managedWorkspacePaths] }
    },
    async save() { await read(); await persist(); return clone(values) },
  })
}

function isRemotePane(pane) {
  if (pane?.remote === true || pane?.isRemote === true || pane?.machine?.remote === true) return true
  const machine = pane?.machineId ?? pane?.machineLabel ?? pane?.machine?.id ?? pane?.machine?.label ?? pane?.host
  if (machine === undefined || machine === null || machine === '') return false
  return !['local', 'localhost', 'self', 'this-machine'].includes(String(machine).toLowerCase())
}

function paneWorkspacePath(item) {
  return text(item?.workspacePath ?? item?.cwd ?? item?.path ?? item?.workspace?.path)
}

function sessionRawId(item, runtime) {
  return text(runtime === 'acp'
    ? (item?.sessionId ?? item?.id ?? item?.paneId)
    : (item?.paneId ?? item?.id ?? (typeof item?.pane === 'string' ? item.pane : null) ?? item?.sessionId))
}

function isOfflineStatus(status) {
  return /^(stopped|offline|disconnected)$/i.test(String(status ?? '').trim())
}

function workspaceTitleFor(item, canonicalPath) {
  const dirName = path.basename(canonicalPath) || canonicalPath
  const label = text(item?.workspaceTitle ?? item?.workspaceLabel ?? item?.workspace?.title, '')
  if (!label || /^(users|home|root|~)$/i.test(label)) return dirName
  return label
}

function sessionTitleFor(item, canonicalPath) {
  return text(item?.agent?.display ?? item?.title ?? item?.agent?.name ?? item?.tabLabel ?? item?.workspaceTitle ?? item?.workspaceLabel, path.basename(canonicalPath))
}

function titleFor(item, canonicalPath) {
  return workspaceTitleFor(item, canonicalPath)
}

function groupProjectTitle(items, projectPath) {
  const mainEntry = items.find((entry) => !entry.gitRoot?.isWorktree && entry.canonicalPath === projectPath)
  if (mainEntry) return workspaceTitleFor(mainEntry.item, projectPath)
  const fallbackName = text(items[0]?.gitRoot?.projectTitle, '') || path.basename(projectPath) || projectPath
  if (/^(users|home|root|~)$/i.test(fallbackName)) return path.basename(projectPath) || projectPath
  return fallbackName
}

function projectKey(item, canonicalPath) {
  return text(item?.workspaceId ?? item?.workspaceKey ?? item?.workspace?.id, canonicalPath)
}

function normalizePrefPathVariants(entries, { home, paths } = {}) {
  const out = new Set()
  for (const raw of Array.isArray(entries) ? entries : []) {
    const str = text(String(raw ?? ''))
    if (!str) continue
    out.add(str)
    const expanded = expandTilde(str, { home })
    if (expanded) {
      out.add(expanded)
      if (path.isAbsolute(expanded)) {
        out.add(path.resolve(expanded))
        const canon = paths?.canonical?.(expanded)
        if (canon) out.add(canon)
      }
    }
  }
  return out
}

function isExplicitlyIncluded(targetPath, prefs = {}, { home, paths } = {}) {
  if (!targetPath || !Array.isArray(prefs?.includedWorkspaces) || prefs.includedWorkspaces.length === 0) return false
  const allowed = normalizePrefPathVariants(prefs.includedWorkspaces, { home, paths })
  const expanded = expandTilde(targetPath, { home })
  const candidates = [targetPath, expanded, expanded && path.isAbsolute(expanded) ? path.resolve(expanded) : ''].filter(Boolean)
  return candidates.some((candidate) => allowed.has(candidate))
}

function normalizePrefsForVisibility(prefs = {}, { home, paths } = {}) {
  const included = Array.isArray(prefs?.includedWorkspaces)
    ? [...normalizePrefPathVariants(prefs.includedWorkspaces, { home, paths })]
    : []
  const hidden = Array.isArray(prefs?.hiddenWorkspaces)
    ? [...normalizePrefPathVariants(prefs.hiddenWorkspaces, { home, paths })]
    : []
  return {
    ...prefs,
    includedWorkspaces: included,
    hiddenWorkspaces: hidden,
  }
}

function explicitlyHidden(item, runtime, canonicalPath, projectPath, sessionId, prefs = {}, { home, paths } = {}) {
  const hiddenSessions = Array.isArray(prefs?.hiddenSessions) ? prefs.hiddenSessions.map(String) : []
  const hiddenWorkspaces = normalizePrefPathVariants(prefs?.hiddenWorkspaces, { home, paths })
  const rawId = sessionRawId(item, runtime)
  const strippedAcpId = runtime === 'acp' && rawId ? rawId.replace(/^acp:/i, '') : ''
  const legacyAcpSessionId = runtime === 'acp' && /^acp:/i.test(rawId) ? `fleet-acp-${safePart(rawId)}` : ''
  const sessionKeys = [sessionId, rawId, strippedAcpId, legacyAcpSessionId, item?.id, item?.paneId].filter(Boolean).map(String)
  const rawPath = paneWorkspacePath(item)
  const expandedRaw = expandTilde(rawPath, { home })
  const workspaceKeys = [
    projectPath,
    canonicalPath,
    rawPath,
    expandedRaw,
    item?.workspaceId,
    item?.workspaceKey,
    item?.workspaceLabel,
    item?.workspace?.id,
  ].filter(Boolean).map(String)
  return sessionKeys.some((key) => hiddenSessions.includes(key)) || workspaceKeys.some((key) => hiddenWorkspaces.has(key))
}

function bindingFor(item, runtime, {
  projectPath,
  projectTitle,
  canonicalPath,
  isWorktree = false,
  worktreePath = null,
  worktreeName = null,
}, workspace, sessionId, at) {
  const rawStatus = text(item?.status, 'idle')
  const running = item?.running === false
    ? false
    : (runtime === 'acp' && isOfflineStatus(rawStatus) ? false : true)
  const status = (!running && runtime === 'acp' && !isOfflineStatus(rawStatus)) ? 'stopped' : rawStatus
  const lastActivityAt = item?.lastActivityAt ?? item?.updatedAt ?? item?.outputAt ?? at
  const rawId = sessionRawId(item, runtime)
  const effectiveWorktreePath = isWorktree ? (worktreePath || canonicalPath) : null
  const effectiveWorktreeName = isWorktree ? (worktreeName || path.basename(canonicalPath)) : null
  const rawWorktree = typeof item?.worktree === 'string'
    ? item.worktree
    : item?.worktree?.name ?? item?.worktree?.path ?? null
  return {
    sessionId,
    runtime,
    paneId: text(item?.paneId ?? item?.id ?? rawId, ''),
    tabId: text(item?.tabId, ''),
    workspaceId: text(workspace?.id ?? item?.workspaceId, projectKey(item, projectPath)),
    workspacePath: projectPath,
    workspaceTitle: projectTitle || workspaceTitleFor(item, projectPath),
    cwd: canonicalPath,
    worktreePath: effectiveWorktreePath,
    worktreeName: effectiveWorktreeName,
    isWorktree: Boolean(isWorktree),
    agentKind: text(item?.agentKind ?? item?.agent?.kind ?? item?.kind, runtime),
    title: sessionTitleFor(item, projectPath),
    status,
    running,
    lastActivityAt,
    branch: item?.branch ?? null,
    worktree: rawWorktree ?? effectiveWorktreeName ?? null,
    unread: item?.unread === true,
    blocked: item?.blocked === true || status === 'blocked',
    hidden: false,
    updatedAt: at,
  }
}

async function maybeCall(target, method, ...args) {
  if (typeof target?.[method] !== 'function') return undefined
  return await target[method](...args)
}

async function ensureSession(sessions, sessionId, workspacePath, extraMeta = {}) {
  if (!sessions) return null
  let entity = await maybeCall(sessions, 'get', sessionId)
  if (!entity) {
    const meta = { cwd: workspacePath, ...extraMeta }
    try { entity = await maybeCall(sessions, 'create', sessionId, { meta }) } catch {
      entity = await maybeCall(sessions, 'get', sessionId)
    }
  }
  return entity ?? null
}

async function attachSession(workspace, sessionId) {
  if (typeof workspace?.attachSession !== 'function') return
  const attached = Array.isArray(workspace.sessionIds) && workspace.sessionIds.map(String).includes(String(sessionId))
  if (!attached) {
    try { await workspace.attachSession(sessionId) } catch { /* host schema differences are isolated */ }
  }
}

async function seedBridgedSessionEvents(entity, title) {
  if (typeof entity?.append !== 'function') return
  const seq = typeof entity.seq === 'number' ? entity.seq : 0
  const cleanTitle = text(title, '')
  try {
    if (seq === 0) {
      // DSH's sessionListMetadata marks sessions `blank: true` until `turn/start` is committed,
      // hiding them from the sidebar and causing New Chat to try reusing them.
      // Omit `turn/end` so TurnProcessNodeView (`turn.status !== 'closed'`) never renders "已完成，用时 1 秒".
      await entity.append('turn/start', { turn: 0 })
      if (cleanTitle) {
        await entity.append('session/title', {
          title: cleanTitle.slice(0, 120),
          messageSeqs: [],
          source: { kind: 'user' },
        })
      }
    }
  } catch { /* host schema differences or lightweight mocks are isolated */ }
}

function pathApi(realpathSync, statSync) {
  return {
    canonical(value) {
      if (typeof value !== 'string' || !path.isAbsolute(value)) return null
      try {
        const info = statSync(value)
        if (!info?.isDirectory?.()) return null
        return realpathSync(value)
      } catch { return null }
    },
  }
}

function statExists(statSync) {
  return (target) => {
    try {
      return Boolean(statSync(target))
    } catch {
      return false
    }
  }
}

function isProtectedWorkspace(ws, { home, env } = {}) {
  if (!ws || typeof ws !== 'object') return false
  const id = text(ws.id, '').toLowerCase()
  const title = text(ws.title, '').toLowerCase()
  const wsPath = text(ws.path, '')
  const base = wsPath ? path.basename(wsPath).toLowerCase() : ''
  if (PROTECTED_WORKSPACE_NAMES.has(id) || PROTECTED_WORKSPACE_NAMES.has(title) || PROTECTED_WORKSPACE_NAMES.has(base)) {
    return true
  }
  const dshHome = path.dirname(resolveFleetDataDir({ env, home }))
  if (wsPath && path.resolve(wsPath) === path.join(dshHome, 'default-workspace')) {
    return true
  }
  return false
}

function toArchivedSet(workspaceRegistry, recentlyArchivedIds) {
  const archived = new Set()
  const raw = workspaceRegistry?.archivedSessionIds
  if (raw && typeof raw !== 'string' && typeof raw[Symbol.iterator] === 'function') {
    for (const id of raw) {
      if (id !== undefined && id !== null && String(id) !== '') archived.add(String(id))
    }
  }
  if (recentlyArchivedIds && typeof recentlyArchivedIds[Symbol.iterator] === 'function') {
    for (const id of recentlyArchivedIds) {
      if (id !== undefined && id !== null && String(id) !== '') archived.add(String(id))
    }
  }
  return archived
}

const NATIVE_CONTENT_EVENT_TYPES = new Set([
  'user/message',
  'assistant/message',
  'tool/call',
  'tool/result',
  'turn/start',
])

function readRawWorkspaceSessionMap({ env, home, readFileSync = fs.readFileSync } = {}) {
  const result = new Map()
  try {
    const dshHome = path.dirname(resolveFleetDataDir({ env, home }))
    const file = path.join(dshHome, 'storages', 'workspace.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    const wsTable = raw?.tables?.workspaces
    if (wsTable && typeof wsTable === 'object' && !Array.isArray(wsTable)) {
      for (const [id, record] of Object.entries(wsTable)) {
        if (Array.isArray(record?.sessionIds)) {
          result.set(String(id), record.sessionIds.map(String))
        }
      }
    }
  } catch { /* missing or unreadable workspace.json is ignored */ }
  return result
}

async function isBlankNativeSessionShell(sessionId, sessions, sessionQuery) {
  let entity = null
  if (sessions && typeof sessions.get === 'function') {
    try {
      entity = await sessions.get(sessionId)
    } catch {
      entity = null
    }
  }
  if (entity && typeof entity === 'object') {
    const seq = typeof entity.seq === 'number' && Number.isFinite(entity.seq) ? entity.seq : null
    if (seq === null || seq > 4) return false
    if (typeof entity.deriveMessages === 'function') {
      try {
        const messages = entity.deriveMessages()
        if (Array.isArray(messages) && messages.length > 0) return false
      } catch {
        return false
      }
    }
    if (typeof entity.snapshotEvents === 'function') {
      try {
        const events = entity.snapshotEvents()
        if (Array.isArray(events)) {
          const hasContent = events.some((event) => NATIVE_CONTENT_EVENT_TYPES.has(String(event?.type ?? '')))
          if (hasContent) return false
        }
      } catch {
        return false
      }
    }
    return true
  }

  // Persisted cold sessions are not in `ctx.sessions`; inspect via optional `ctx.sessionQuery`.
  if (!sessionQuery || typeof sessionQuery !== 'object') return false
  let events = null
  try {
    if (typeof sessionQuery.listEvents === 'function') {
      events = await sessionQuery.listEvents(sessionId)
    } else if (typeof sessionQuery.readSession === 'function') {
      const snap = await sessionQuery.readSession(sessionId)
      events = snap?.events ?? null
    }
  } catch {
    return false
  }
  if (!Array.isArray(events) || events.length > 6) return false
  const hasContent = events.some((event) => NATIVE_CONTENT_EVENT_TYPES.has(String(event?.type ?? '')))
  return !hasContent
}

export const MAX_BLANK_CHECK_NATIVE_SESSIONS = 8

export async function allNativeSessionsAreBlankShells(sessionIds, sessions, sessionQuery) {
  if (!Array.isArray(sessionIds) || sessionIds.length === 0) return true
  if (sessionIds.length > MAX_BLANK_CHECK_NATIVE_SESSIONS) return false
  for (const sid of sessionIds) {
    if (!(await isBlankNativeSessionShell(sid, sessions, sessionQuery))) return false
  }
  return true
}

export async function cleanupStaleWorkspaces({
  workspaceRegistry,
  sessions,
  sessionQuery,
  bindingStore,
  prefs = {},
  home,
  env,
  recentlyArchivedIds,
  recentlyDetachedKeys,
  statSync = fs.statSync,
  readFileSync = fs.readFileSync,
} = {}) {
  if (!workspaceRegistry || typeof workspaceRegistry.list !== 'function') {
    return {
      ok: false,
      reason: 'host-unavailable',
      scannedWorkspaces: 0,
      removedCount: 0,
      removedWorkspaces: [],
      archivedCount: 0,
      archivedSessions: [],
      detachedCount: 0,
      detachedSessions: [],
    }
  }

  const rawList = await maybeCall(workspaceRegistry, 'list')
  const workspaces = Array.isArray(rawList) ? rawList : []
  const archivedSet = toArchivedSet(workspaceRegistry, recentlyArchivedIds)
  const allBindings = typeof bindingStore?.list === 'function' ? await bindingStore.list() : []
  const activeVisibleBindingById = new Map()
  const managedIds = new Set()
  const managedPaths = new Set()

  if (typeof bindingStore?.getManagedWorkspaces === 'function') {
    try {
      const tracked = await bindingStore.getManagedWorkspaces()
      for (const id of tracked?.ids ?? []) if (text(id)) managedIds.add(text(id))
      for (const p of tracked?.paths ?? []) if (text(p)) managedPaths.add(text(p))
    } catch { /* ignore store read errors */ }
  }

  for (const binding of allBindings) {
    if (!binding?.sessionId) continue
    if (binding.hidden !== true) {
      activeVisibleBindingById.set(String(binding.sessionId), binding)
    }
    if (text(binding.workspaceId)) managedIds.add(text(binding.workspaceId))
    if (text(binding.workspacePath)) managedPaths.add(text(binding.workspacePath))
  }

  const fsExistsSync = statExists(statSync)
  const rawWorkspaceSessions = readRawWorkspaceSessionMap({ env, home, readFileSync })
  const detachedKeys = recentlyDetachedKeys instanceof Set ? recentlyDetachedKeys : new Set()
  const removedWorkspaces = []
  const archivedSessions = []
  const detachedSessions = []

  for (const ws of workspaces) {
    if (!ws || typeof ws !== 'object') continue
    const wsId = text(ws.id)
    const wsPath = text(ws.path)
    const sessionIds = Array.isArray(ws.sessionIds) ? ws.sessionIds.map(String) : []
    const rawSessionIds = rawWorkspaceSessions.get(wsId) ?? []
    const hadFleetSession = sessionIds.some(isFleetSessionId)
      || (rawSessionIds.length > 0 && rawSessionIds.every(isFleetSessionId))
    const isProtected = isProtectedWorkspace(ws, { home, env })
    const isBlocked = !isProtected
      && Boolean(wsPath)
      && isBlockedNonProjectDir(wsPath, { home, fsExistsSync })
      && !isExplicitlyIncluded(wsPath, prefs, { home })
    const isFragmented = !isProtected && isFragmentedWorktreePath(wsPath)
    const isManaged = (wsId && managedIds.has(wsId)) || (wsPath && managedPaths.has(wsPath))

    const detachedOnWs = new Set()
    const combinedFleetIds = new Set([...sessionIds, ...rawSessionIds].filter(isFleetSessionId))
    for (const sid of combinedFleetIds) {
      const activeBinding = activeVisibleBindingById.get(sid)
      const belongsHere = Boolean(
        activeBinding
        && (!activeBinding.workspacePath || activeBinding.workspacePath === wsPath || activeBinding.workspaceId === wsId),
      )
      const detachKey = `${wsId}:${sid}`
      if (!activeBinding) {
        if (!archivedSet.has(sid)) {
          try { await workspaceRegistry.archiveSession?.(sid) } catch { /* archive is optional */ }
          archivedSet.add(sid)
          archivedSessions.push(sid)
        }
        if (!detachedKeys.has(detachKey)) {
          try {
            if (typeof ws.detachSession === 'function') {
              await ws.detachSession(sid)
              detachedSessions.push(sid)
            }
          } catch { /* detach is optional */ }
        }
        detachedOnWs.add(sid)
      } else if (!belongsHere) {
        if (!detachedKeys.has(detachKey)) {
          try {
            if (typeof ws.detachSession === 'function') {
              await ws.detachSession(sid)
              detachedSessions.push(sid)
            }
          } catch { /* detach is optional */ }
        }
        detachedOnWs.add(sid)
      }
    }

    const remainingIds = sessionIds.filter((sid) => !detachedOnWs.has(sid))
    const activeSessions = remainingIds.filter((sid) => !archivedSet.has(sid))
    const activeNativeSessions = activeSessions.filter((sid) => !isFleetSessionId(sid))
    const activeVisibleFleetSessions = activeSessions.filter((sid) => {
      if (!isFleetSessionId(sid)) return false
      const binding = activeVisibleBindingById.get(sid)
      return Boolean(binding && (!binding.workspacePath || binding.workspacePath === wsPath || binding.workspaceId === wsId))
    })

    if (isProtected) continue
    if (activeVisibleFleetSessions.length > 0) continue

    let canDelete = false
    if (activeNativeSessions.length === 0) {
      canDelete = Boolean(isManaged || hadFleetSession || isBlocked || isFragmented)
    } else if (isBlocked || isFragmented) {
      canDelete = await allNativeSessionsAreBlankShells(activeNativeSessions, sessions, sessionQuery)
    }

    if (!canDelete || !wsId || typeof workspaceRegistry.delete !== 'function') continue

    try {
      const deleted = await workspaceRegistry.delete(wsId)
      if (deleted !== false) {
        removedWorkspaces.push({
          id: wsId,
          path: wsPath,
          title: text(ws.title),
          reason: isBlocked ? 'blocked-dir' : isFragmented ? 'fragmented-worktree' : 'empty-managed',
        })
        await bindingStore?.untrackManagedWorkspace?.({ id: wsId, path: wsPath })
      }
    } catch { /* isolate host delete error */ }
  }

  return {
    ok: true,
    scannedWorkspaces: workspaces.length,
    removedCount: removedWorkspaces.length,
    removedWorkspaces,
    archivedCount: archivedSessions.length,
    archivedSessions,
    detachedCount: detachedSessions.length,
    detachedSessions,
  }
}

export async function reconcileHerdrToDshWorkspaces({
  panes = [],
  acpSessions = [],
  prefs = {},
  workspaceRegistry,
  sessions,
  sessionQuery,
  bindingStore = createBindingStore(),
  now = Date.now,
  realpathSync = fs.realpathSync,
  statSync = fs.statSync,
  readFileSync = fs.readFileSync,
  home,
  env,
} = {}) {
  const at = nowValue(typeof now === 'function' ? now() : now)
  const normalizedPanes = Array.isArray(panes) ? panes : []
  const normalizedAcp = Array.isArray(acpSessions) ? acpSessions : []
  const visible = []
  const seen = new Set()
  const paths = pathApi(realpathSync, statSync)
  const fsExistsSync = statExists(statSync)
  const visibilityPrefs = normalizePrefsForVisibility(prefs, { home, paths })

  const collectVisible = (items, runtime) => {
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      if (runtime === 'herdr' && isRemotePane(item)) continue
      const rawId = sessionRawId(item, runtime)
      const rawPath = paneWorkspacePath(item)
      if (!rawId || !rawPath) continue
      const expanded = expandTilde(rawPath, { home })
      const canonicalPath = paths.canonical(expanded)
      if (!canonicalPath) continue
      const gitRoot = resolveGitProjectRoot(canonicalPath, {
        home,
        fsStatSync: statSync,
        fsReadFileSync: readFileSync,
        fsRealpathSync: realpathSync,
      })
      const projectPath = paths.canonical(gitRoot.projectPath) || canonicalPath
      const included = isExplicitlyIncluded(projectPath, prefs, { home, paths })
        || isExplicitlyIncluded(canonicalPath, prefs, { home, paths })
      if (isBlockedNonProjectDir(projectPath, { home, fsExistsSync }) && !included) continue
      const id = bindingSessionId(runtime, rawId)
      if (seen.has(id)) continue
      if (explicitlyHidden(item, runtime, canonicalPath, projectPath, id, prefs, { home, paths })) continue
      const showWorkspacePath = (
        prefs?.syncMode === 'whitelist'
        && isExplicitlyIncluded(canonicalPath, prefs, { home, paths })
        && !isExplicitlyIncluded(projectPath, prefs, { home, paths })
      )
        ? canonicalPath
        : projectPath
      const rawStatus = text(item?.status, 'idle')
      const isStoppedAcp = runtime === 'acp' && (item?.running === false || isOfflineStatus(rawStatus))
      const effectiveStatus = isStoppedAcp && !isOfflineStatus(rawStatus) ? 'stopped' : rawStatus
      const effectiveLastActivityAt = item?.lastActivityAt ?? item?.updatedAt ?? item?.outputAt ?? item?.createdAt ?? undefined
      const visibilityCandidate = {
        ...item,
        workspacePath: showWorkspacePath,
        cwd: canonicalPath,
        engine: runtime,
        status: effectiveStatus,
        ...(isStoppedAcp ? { running: false, active: false, focused: false } : {}),
        ...(effectiveLastActivityAt !== undefined ? { lastActivityAt: effectiveLastActivityAt } : {}),
      }
      if (!shouldShowPaneInWorkspace(visibilityCandidate, visibilityPrefs, at)) continue
      visible.push({ item, runtime, rawId, canonicalPath, projectPath, gitRoot, sessionId: id })
      seen.add(id)
    }
  }

  collectVisible(normalizedPanes, 'herdr')
  collectVisible(normalizedAcp, 'acp')

  const groups = new Map()
  for (const item of visible) {
    const group = groups.get(item.projectPath) ?? []
    group.push(item)
    groups.set(item.projectPath, group)
  }

  const existingWorkspacesByPath = new Map()
  const allExistingWorkspaces = []
  if (workspaceRegistry && typeof workspaceRegistry.list === 'function') {
    try {
      const existing = await workspaceRegistry.list()
      if (Array.isArray(existing)) {
        for (const ws of existing) {
          allExistingWorkspaces.push(ws)
          if (ws?.path) existingWorkspacesByPath.set(String(ws.path), ws)
        }
      }
    } catch { /* ignore list failure */ }
  }
  const rawWorkspaceSessions = readRawWorkspaceSessionMap({ env, home, readFileSync })

  const bindings = []
  const workspaceList = []
  for (const [projectPath, items] of groups) {
    const projectTitle = groupProjectTitle(items, projectPath)
    const existedBefore = existingWorkspacesByPath.get(projectPath) ?? null
    let workspace = null
    if (workspaceRegistry && typeof workspaceRegistry.create === 'function') {
      try {
        workspace = await workspaceRegistry.create(projectPath, projectTitle)
        if (workspace && typeof workspace.setTitle === 'function' && (workspace.title === 'Users' || !workspace.title) && projectTitle && projectTitle !== 'Users') {
          await workspace.setTitle(projectTitle).catch(() => {})
        }
      } catch { workspace = null }
    }
    if (workspace) {
      workspaceList.push(workspace)
      const existedOnlyFleet = Boolean(
        existedBefore
        && Array.isArray(existedBefore.sessionIds)
        && existedBefore.sessionIds.length > 0
        && existedBefore.sessionIds.every(isFleetSessionId),
      )
      if ((!existedBefore || existedOnlyFleet) && !isProtectedWorkspace(workspace, { home, env })) {
        await bindingStore.trackManagedWorkspace?.({ id: workspace.id, path: workspace.path || projectPath })
      }
    }
    for (const entry of items) {
      const entity = await ensureSession(sessions, entry.sessionId, projectPath, {
        originalCwd: entry.canonicalPath,
        fleetBridge: true,
        engine: entry.runtime,
        paneId: entry.rawId,
      })
      const sessionTitle = sessionTitleFor(entry.item, projectPath)
      await seedBridgedSessionEvents(entity, sessionTitle)
      // Detach from any other workspace BEFORE attaching to the target workspace.
      // Check both live `ws.sessionIds` and raw stored `workspace.json` (because DSH's
      // `ws.sessionIds` getter filters out cwd-mismatched sessions while `record.sessionIds`
      // still holds them, which would fail `WorkspaceRegistry.validateStoredState` on reboot).
      for (const otherWs of allExistingWorkspaces) {
        if (!otherWs || (workspace?.id && otherWs.id === workspace.id) || otherWs.path === projectPath) continue
        const otherId = text(otherWs.id)
        const liveHas = Array.isArray(otherWs.sessionIds) && otherWs.sessionIds.map(String).includes(String(entry.sessionId))
        const rawHas = Boolean(otherId && rawWorkspaceSessions.get(otherId)?.includes(String(entry.sessionId)))
        if ((liveHas || rawHas) && typeof otherWs.detachSession === 'function') {
          try { await otherWs.detachSession(entry.sessionId) } catch { /* detach is optional */ }
        }
      }
      await attachSession(workspace, entry.sessionId)
      if (workspaceRegistry && typeof workspaceRegistry.unarchiveSession === 'function') {
        try { await workspaceRegistry.unarchiveSession(entry.sessionId) } catch { /* unarchive is optional */ }
      }
      bindings.push(await bindingStore.set(bindingFor(entry.item, entry.runtime, {
        projectPath,
        projectTitle,
        canonicalPath: entry.canonicalPath,
        isWorktree: entry.gitRoot.isWorktree,
        worktreePath: entry.gitRoot.worktreePath,
        worktreeName: entry.gitRoot.worktreeName,
      }, workspace, entry.sessionId, at)))
    }
  }

  let hiddenCount = 0
  const recentlyArchivedIds = new Set()
  const recentlyDetachedKeys = new Set()
  const priorBindings = await bindingStore.list()
  const toHide = priorBindings.filter((prior) => prior?.sessionId && !seen.has(prior.sessionId) && prior.hidden !== true)
  let currentWorkspaces = []
  if (toHide.length > 0 && workspaceRegistry && typeof workspaceRegistry.list === 'function') {
    try {
      const listed = await workspaceRegistry.list()
      if (Array.isArray(listed)) currentWorkspaces = listed
    } catch { currentWorkspaces = [] }
  }
  for (const prior of toHide) {
    hiddenCount += 1
    await bindingStore.update(prior.sessionId, { hidden: true, updatedAt: at })
    if (workspaceRegistry) {
      try { await workspaceRegistry.archiveSession?.(prior.sessionId) } catch { /* archive is optional */ }
      recentlyArchivedIds.add(String(prior.sessionId))
      for (const ws of currentWorkspaces) {
        const hasSession = Array.isArray(ws?.sessionIds) && ws.sessionIds.map(String).includes(String(prior.sessionId))
        const matchesWs = hasSession || (prior.workspaceId && ws?.id === prior.workspaceId) || (prior.workspacePath && ws?.path === prior.workspacePath)
        if (matchesWs && typeof ws?.detachSession === 'function') {
          try { await ws.detachSession(prior.sessionId) } catch { /* detach is optional */ }
          recentlyDetachedKeys.add(`${text(ws.id)}:${String(prior.sessionId)}`)
        }
      }
    }
  }

  let cleanup = null
  if (hiddenCount > 0 && workspaceRegistry) {
    cleanup = await cleanupStaleWorkspaces({
      workspaceRegistry,
      sessions,
      sessionQuery,
      bindingStore,
      prefs,
      home,
      env,
      recentlyArchivedIds,
      recentlyDetachedKeys,
      statSync,
      readFileSync,
    })
  }

  return {
    ok: true,
    syncedWorkspaces: groups.size,
    syncedSessions: bindings.length,
    hiddenCount,
    bindings: bindings.filter(Boolean),
    workspaces: workspaceList,
    ...(cleanup ? { cleanup } : {}),
  }
}

async function resolveSpawnWorkspacePath(rawInput, { workspaceRegistry, paths, home, fsExistsSync }) {
  if (rawInput) {
    const expanded = expandTilde(rawInput, { home })
    const canonical = paths.canonical(expanded)
    if (canonical) return canonical
  }

  if (workspaceRegistry && typeof workspaceRegistry.list === 'function') {
    try {
      const list = await workspaceRegistry.list()
      if (Array.isArray(list)) {
        let firstNonBlocked = null
        for (const ws of list) {
          const wsCanonical = paths.canonical(expandTilde(String(ws?.path ?? ''), { home }))
          if (!wsCanonical) continue
          if (isBlockedNonProjectDir(wsCanonical, { home, fsExistsSync })) continue
          if (!isFragmentedWorktreePath(wsCanonical)) return wsCanonical
          if (!firstNonBlocked) firstNonBlocked = wsCanonical
        }
        if (firstNonBlocked) return firstNonBlocked
      }
    } catch { /* fall through to process.cwd() */ }
  }

  return paths.canonical(process.cwd())
}

export async function createBridgedSession({
  engine,
  workspacePath,
  cwd,
  agentKind,
  kind,
  presetId,
  profileId,
  argv,
  command,
  args,
  env: spawnEnv,
  name,
  prompt,
  title,
  acp,
  herdr,
  workspaceRegistry,
  sessions,
  bindingStore = createBindingStore(),
  home,
  env,
  realpathSync = fs.realpathSync,
  statSync = fs.statSync,
  readFileSync = fs.readFileSync,
} = {}) {
  const runtime = engine === 'acp' ? 'acp' : engine === 'herdr' ? 'herdr' : null
  if (!runtime) return { ok: false, reason: 'invalid-engine', message: 'engine must be acp or herdr' }
  const requestedAgentKind = text(agentKind ?? kind)

  const paths = pathApi(realpathSync, statSync)
  const fsExistsSync = statExists(statSync)
  const rawInput = text(workspacePath) || text(cwd)
  const canonicalPath = await resolveSpawnWorkspacePath(rawInput, { workspaceRegistry, paths, home, fsExistsSync })
  if (!canonicalPath) return { ok: false, reason: 'invalid-workspace', message: 'workspacePath must be an existing absolute directory' }

  const gitRoot = resolveGitProjectRoot(canonicalPath, {
    home,
    fsStatSync: statSync,
    fsReadFileSync: readFileSync,
    fsRealpathSync: realpathSync,
  })
  const projectPath = paths.canonical(gitRoot.projectPath) || canonicalPath

  let result
  try {
    if (runtime === 'acp') {
      if (typeof acp?.start !== 'function') return { ok: false, reason: 'acp-unavailable', message: 'ACP is unavailable' }
      result = await acp.start({
        ...(profileId ? { profileId } : {}),
        presetId,
        argv,
        ...(command ? { command } : {}),
        ...(args ? { args } : {}),
        ...(spawnEnv ? { env: spawnEnv } : {}),
        ...(name ? { name } : {}),
        cwd: canonicalPath,
        prompt,
        title,
        kind: requestedAgentKind || agentKind,
      })
    } else {
      const herdrOpts = {
        cwd: canonicalPath,
        workspacePath: canonicalPath,
        ...(requestedAgentKind ? { agentKind: requestedAgentKind } : {}),
        prompt,
        title,
        ...(name ? { name } : {}),
      }
      if (typeof herdr?.start === 'function') result = await herdr.start(herdrOpts)
      else if (typeof herdr?.register === 'function') result = await herdr.register(herdrOpts)
      else if (herdr?.pane) result = herdr.pane
      else return { ok: false, reason: 'herdr-unavailable', message: 'Herdr bridge is unavailable' }
    }
  } catch (error) {
    return {
      ok: false,
      reason: text(error?.reason ?? error?.code, `${runtime}-start-failed`),
      message: String(error?.message ?? error),
    }
  }

  if (result && result.ok === false) {
    return {
      ok: false,
      reason: text(result.reason ?? result.error, `${runtime}-start-failed`),
      message: text(result.message, String(result.error ?? `${runtime} session failed to start`)),
    }
  }

  const rawId = sessionRawId(result ?? {}, runtime) || text(result?.rawId, `${runtime}-${Date.now()}`)
  const sessionId = bindingSessionId(runtime, rawId)
  const projectTitle = (gitRoot.isWorktree || projectPath !== canonicalPath)
    ? (text(gitRoot.projectTitle) || path.basename(projectPath) || projectPath)
    : titleFor(result, projectPath)

  let existedBefore = false
  if (workspaceRegistry && typeof workspaceRegistry.list === 'function') {
    try {
      const existing = await workspaceRegistry.list()
      existedBefore = Array.isArray(existing) && existing.some((ws) => String(ws?.path ?? '') === projectPath)
    } catch { existedBefore = false }
  }

  let workspace = null
  try { workspace = await workspaceRegistry?.create?.(projectPath, projectTitle) } catch { /* binding store still records the launch */ }
  if (workspace && !existedBefore && !isProtectedWorkspace(workspace, { home, env })) {
    await bindingStore.trackManagedWorkspace?.({ id: workspace.id, path: workspace.path || projectPath })
  }

  const entity = await ensureSession(sessions, sessionId, projectPath, {
    originalCwd: canonicalPath,
    fleetBridge: true,
    engine: runtime,
    paneId: rawId,
  })
  await seedBridgedSessionEvents(entity, sessionTitleFor({ ...result, title }, projectPath))
  await attachSession(workspace, sessionId)
  if (workspaceRegistry && typeof workspaceRegistry.unarchiveSession === 'function') {
    try { await workspaceRegistry.unarchiveSession(sessionId) } catch { /* unarchive is optional */ }
  }
  const effectiveAgentKind = text(result?.agentKind ?? result?.kind ?? requestedAgentKind)
  const binding = await bindingStore.set(bindingFor({
    ...result,
    paneId: rawId,
    ...(effectiveAgentKind ? { agentKind: effectiveAgentKind } : {}),
    title,
    running: true,
  }, runtime, {
    projectPath,
    projectTitle,
    canonicalPath,
    isWorktree: gitRoot.isWorktree,
    worktreePath: gitRoot.worktreePath,
    worktreeName: gitRoot.worktreeName,
  }, workspace, sessionId, Date.now()))
  return { ok: true, sessionId, paneId: rawId, binding }
}

export function computeReconcileSignature(panes = [], acpSessions = [], prefs = {}, hostAttached = false) {
  const paneParts = (Array.isArray(panes) ? panes : []).map((pane) => {
    if (!pane || typeof pane !== 'object') return ''
    const id = sessionRawId(pane, 'herdr')
    const rev = pane.revision ?? ''
    const status = text(pane.status, 'idle')
    const cwd = paneWorkspacePath(pane)
    const wsId = text(pane.workspaceId ?? pane.workspaceKey ?? pane.workspace?.id, '')
    const wsLabel = text(pane.workspaceTitle ?? pane.workspaceLabel ?? pane.workspace?.title, '')
    const title = text(pane.title ?? pane.agent?.display ?? pane.agent?.name, '')
    const kind = text(pane.agentKind ?? pane.agent?.kind ?? pane.kind ?? pane.engine, '')
    const remote = isRemotePane(pane) ? '1' : '0'
    const flags = `${pane.unread === true ? 'u' : ''}${pane.blocked === true ? 'b' : ''}${pane.active === true ? 'a' : ''}${pane.agent === null ? 's' : ''}`
    const branch = text(pane.branch, '')
    const worktree = text(pane.worktree, '')
    const activity = pane.lastActivityAt ?? pane.lastActiveAt ?? pane.activityAt ?? ''
    return `${id}\x1f${rev}\x1f${status}\x1f${cwd}\x1f${wsId}\x1f${wsLabel}\x1f${title}\x1f${kind}\x1f${remote}\x1f${flags}\x1f${branch}\x1f${worktree}\x1f${activity}`
  })
  const acpParts = (Array.isArray(acpSessions) ? acpSessions : []).map((session) => {
    if (!session || typeof session !== 'object') return ''
    const id = sessionRawId(session, 'acp')
    const status = text(session.status, 'idle')
    const running = session.running === false ? '0' : '1'
    const cwd = paneWorkspacePath(session)
    const title = text(session.title ?? session.agent?.display ?? session.agent?.name, '')
    const kind = text(session.agentKind ?? session.agent?.kind ?? session.kind, '')
    const activity = session.lastActivityAt ?? session.updatedAt ?? ''
    return `${id}\x1f${status}\x1f${running}\x1f${cwd}\x1f${title}\x1f${kind}\x1f${activity}`
  })
  let prefsJson = '{}'
  try {
    prefsJson = JSON.stringify(prefs ?? {})
  } catch {
    prefsJson = '{}'
  }
  return `${hostAttached ? '1' : '0'}|p:${paneParts.join('\x1e')}|a:${acpParts.join('\x1e')}|c:${prefsJson}`
}

export function attachDshWorkspaceSync(ctx, deps = {}) {
  const bindingStore = deps.bindingStore ?? createBindingStore({ bindingsPath: deps.bindingsPath, env: deps.env, home: deps.home })
  const cacheHub = deps.cacheHub && typeof deps.cacheHub.get === 'function' ? deps.cacheHub : null
  let host = { workspaceRegistry: deps.workspaceRegistry ?? null, sessions: deps.sessions ?? null, sessionQuery: deps.sessionQuery ?? null }
  let timer = null
  let disposed = false
  let inflight = null
  let lastSignature = null
  let lastSummary = null
  let initialCleanupDone = false
  let initialCleanupWithItemsDone = false
  const reconcileStats = {
    runs: 0,
    executed: 0,
    skipped: 0,
    errors: 0,
    lastRunAt: null,
    lastDurationMs: 0,
    lastSkipped: false,
  }
  const prefsOpts = { ...(deps.prefsPath ? { prefsPath: deps.prefsPath } : {}), ...(deps.env ? { env: deps.env } : {}), ...(deps.home ? { home: deps.home } : {}) }
  const getPanes = () => typeof deps.panes === 'function' ? deps.panes() : deps.panes ?? []
  const getAcp = () => typeof deps.acpSessions === 'function' ? deps.acpSessions() : deps.acpSessions ?? []
  const getPrefs = () => typeof deps.prefs === 'function' ? deps.prefs() : loadWorkspaceSyncPrefs(prefsOpts)
  const reconcile = async ({ force = false } = {}) => {
    if (disposed) return { ok: false, reason: 'disposed', syncedWorkspaces: 0, syncedSessions: 0, hiddenCount: 0, bindings: [], skipped: false }
    if (inflight) {
      if (!force) return inflight
      await inflight.catch(() => {})
    }
    inflight = Promise.all([Promise.resolve(getPanes()), Promise.resolve(getAcp()), Promise.resolve(getPrefs())])
      .then(async ([panes, acpSessions, prefs]) => {
        const startedAt = Date.now()
        const hostAttached = Boolean(host.workspaceRegistry && host.sessions)
        const sig = computeReconcileSignature(panes, acpSessions, prefs, hostAttached)
        if (!force && lastSummary !== null && sig === lastSignature) {
          reconcileStats.runs += 1
          reconcileStats.skipped += 1
          reconcileStats.lastRunAt = startedAt
          reconcileStats.lastDurationMs = 0
          reconcileStats.lastSkipped = true
          if (cacheHub && typeof cacheHub.has === 'function' && cacheHub.has(`sync:reconcile:${sig}`)) {
            await cacheHub.get(`sync:reconcile:${sig}`, () => lastSummary, { ns: 'sync:reconcile', ttlMs: 60_000 })
          }
          return { ...lastSummary, skipped: true }
        }
        const result = await reconcileHerdrToDshWorkspaces({ ...deps, panes, acpSessions, prefs, ...host, bindingStore })
        const hasItems = (Array.isArray(panes) && panes.length > 0) || (Array.isArray(acpSessions) && acpSessions.length > 0)
        const shouldRunInitialCleanup = result?.ok && hostAttached && (
          (!initialCleanupDone && !hasItems)
          || (!initialCleanupWithItemsDone && hasItems)
        )
        if (shouldRunInitialCleanup) {
          initialCleanupDone = true
          if (hasItems) initialCleanupWithItemsDone = true
          if (!result.cleanup) {
            result.cleanup = await cleanupStaleWorkspaces({
              workspaceRegistry: host.workspaceRegistry,
              sessions: host.sessions,
              sessionQuery: host.sessionQuery,
              bindingStore,
              prefs,
              home: deps.home,
              env: deps.env,
              statSync: deps.statSync,
              readFileSync: deps.readFileSync,
            })
          }
        }
        const elapsed = Math.max(0, Date.now() - startedAt)
        reconcileStats.runs += 1
        reconcileStats.executed += 1
        reconcileStats.lastRunAt = startedAt
        reconcileStats.lastDurationMs = elapsed
        reconcileStats.lastSkipped = false
        const summary = { ...result, skipped: false }
        if (result?.ok) {
          lastSignature = sig
          lastSummary = summary
          if (cacheHub && typeof cacheHub.set === 'function') {
            cacheHub.set(`sync:reconcile:${sig}`, summary, { ns: 'sync:reconcile', ttlMs: 60_000 })
          }
        }
        return summary
      })
      .catch((error) => {
        reconcileStats.runs += 1
        reconcileStats.errors += 1
        reconcileStats.lastRunAt = Date.now()
        reconcileStats.lastSkipped = false
        return { ok: false, reason: 'sync-failed', message: String(error?.message ?? error), syncedWorkspaces: 0, syncedSessions: 0, hiddenCount: 0, bindings: [], skipped: false }
      })
      .finally(() => { inflight = null })
    return inflight
  }
  const controller = {
    get hostAttached() { return Boolean(host.workspaceRegistry && host.sessions) },
    listWorkspaces: async () => {
      try {
        const list = await host.workspaceRegistry?.list?.() ?? []
        return list.map((w) => ({
          id: w?.id ?? '',
          path: w?.path ?? '',
          title: w?.title ?? '',
          sessionIds: Array.isArray(w?.sessionIds) ? [...w.sessionIds] : [],
        }))
      } catch { return [] }
    },
    getBindings: () => bindingStore.list(),
    getStats: () => ({ ...reconcileStats }),
    stats: () => ({ ...reconcileStats }),
    reconcile,
    cleanupStaleWorkspaces: async () => {
      if (!host.workspaceRegistry) {
        return {
          ok: false,
          reason: 'host-unavailable',
          message: 'workspace sync is unavailable',
          scannedWorkspaces: 0,
          removedCount: 0,
          removedWorkspaces: [],
          archivedCount: 0,
          archivedSessions: [],
          detachedCount: 0,
          detachedSessions: [],
        }
      }
      const prefs = await Promise.resolve(getPrefs())
      const result = await cleanupStaleWorkspaces({
        workspaceRegistry: host.workspaceRegistry,
        sessions: host.sessions,
        sessionQuery: host.sessionQuery,
        bindingStore,
        prefs,
        home: deps.home,
        env: deps.env,
        statSync: deps.statSync,
        readFileSync: deps.readFileSync,
      })
      lastSignature = null
      return result
    },
    hideItem: async (item) => { const prefs = await hideWorkspaceSyncItem(item, prefsOpts); void reconcile({ force: true }); return prefs },
    unhideItem: async (item) => { const prefs = await unhideWorkspaceSyncItem(item, prefsOpts); void reconcile({ force: true }); return prefs },
    spawnSession: async (opts) => {
      const res = await createBridgedSession({ ...deps, ...host, bindingStore, ...opts })
      lastSignature = null
      return res
    },
    dispose() { disposed = true; if (timer) clearInterval(timer); timer = null },
  }
  const attach = (scope) => {
    if (scope?.workspaceRegistry) host.workspaceRegistry = scope.workspaceRegistry
    if (scope?.sessions) host.sessions = scope.sessions
    if (scope?.sessionQuery) host.sessionQuery = scope.sessionQuery
    if (!timer) { timer = setInterval(() => { void reconcile() }, Number.isFinite(deps.intervalMs) ? Math.max(1000, deps.intervalMs) : 10_000); timer.unref?.() }
    if (deps.autoStart !== false) void reconcile()
    return () => { host = { workspaceRegistry: null, sessions: null, sessionQuery: null }; controller.dispose() }
  }
  try {
    if (typeof ctx?.inject === 'function') {
      ctx.inject(['workspaceRegistry', 'sessions'], attach)
      try {
        ctx.inject(['sessionQuery'], (scope) => {
          if (scope?.sessionQuery) {
            host.sessionQuery = scope.sessionQuery
            initialCleanupWithItemsDone = false
          }
          return () => { host.sessionQuery = null }
        })
      } catch { /* sessionQuery is optional */ }
    } else {
      attach(host)
    }
  } catch { /* a pure test host may not provide DSH injection */
    attach(host)
  }
  return controller
}

export { DEFAULT_BINDINGS_PATH }
