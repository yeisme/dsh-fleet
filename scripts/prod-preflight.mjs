#!/usr/bin/env node
/**
 * Strictly read-only production preflight simulator for dsh-fleet workspace sync.
 *
 * Reads `<dshHome>/storages/workspace.json`, `<dshHome>/fleet/workspace-sync.json`,
 * `<dshHome>/fleet/session-bindings.json`, optional `<dshHome>/fleet/acp-sessions/index.json`,
 * and optional local Herdr snapshot, then simulates `reconcileHerdrToDshWorkspaces`
 * and `cleanupStaleWorkspaces` entirely in memory without mutating disk or live ports.
 *
 * Usage:
 *   node scripts/prod-preflight.mjs [--dsh-home=~/.dsh] [--port=3081] [--json] [--no-herdr]
 *
 * Pure ESM, zero external dependencies, shell: false on all child processes.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

import {
  MAX_BLANK_CHECK_NATIVE_SESSIONS,
  cleanupStaleWorkspaces,
  isFleetSessionId,
  reconcileHerdrToDshWorkspaces,
} from '../lib/bridge/dsh-workspace-sync.js'
import {
  expandTilde,
  isBlockedNonProjectDir,
  isFragmentedWorktreePath,
  resolveGitProjectRoot,
} from '../lib/core/fleet-paths.js'
import {
  DEFAULT_SYNC_PREFS,
  normalizeSyncPrefs,
} from '../lib/fleet/workspace-sync-prefs.js'
import { discoverSocket } from '../lib/herdr/discover.js'
import { normalizeSnapshot } from '../lib/herdr/normalize.js'
import { HerdrClient } from '../lib/herdr/protocol.js'

export const REPORT_VERSION = 'v17-prod-preflight/1'
const DEFAULT_PORT = 3081
const PROTECTED_WORKSPACE_NAMES = new Set(['default-workspace', 'demo-play'])

function roundMs(ms) {
  return Math.round(ms * 10) / 10
}

function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function clone(value) {
  return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value
}

function parsePort(raw, flagName = '--port') {
  const str = String(raw ?? '').trim()
  if (!/^\d+$/.test(str)) {
    throw new Error(`${flagName} must be an integer between 1 and 65535 (got "${raw}")`)
  }
  const num = Number(str)
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error(`${flagName} must be between 1 and 65535 (got "${raw}")`)
  }
  return num
}

export function parseArgs(argv = []) {
  const opts = {
    dshHome: null,
    home: null,
    port: DEFAULT_PORT,
    json: false,
    noHerdr: false,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const nextValue = (flag) => {
      if (i + 1 >= argv.length) throw new Error(`${flag} requires a value`)
      i += 1
      return argv[i]
    }
    if (arg === '--help' || arg === '-h') opts.help = true
    else if (arg === '--json') opts.json = true
    else if (arg === '--no-herdr') opts.noHerdr = true
    else if (arg.startsWith('--dsh-home=')) opts.dshHome = arg.slice('--dsh-home='.length)
    else if (arg === '--dsh-home') opts.dshHome = nextValue('--dsh-home')
    else if (arg.startsWith('--home=')) opts.home = arg.slice('--home='.length)
    else if (arg === '--home') opts.home = nextValue('--home')
    else if (arg.startsWith('--port=')) opts.port = parsePort(arg.slice('--port='.length), '--port')
    else if (arg === '--port') opts.port = parsePort(nextValue('--port'), '--port')
    else throw new Error(`Unknown option: ${arg}`)
  }
  return opts
}

function readJsonReadOnly(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    return { exists: true, data: JSON.parse(raw), error: null }
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { exists: false, data: null, error: null }
    }
    return { exists: true, data: null, error: String(error?.message ?? error) }
  }
}

export function inspectLivePort(port) {
  const validPort = parsePort(port, '--port')
  try {
    const stdout = execFileSync(
      'lsof',
      ['-nP', `-tiTCP:${validPort}`, '-sTCP:LISTEN'],
      {
        encoding: 'utf8',
        shell: false,
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const pids = [...new Set(
      String(stdout ?? '')
        .split(/\s+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0),
    )].sort((a, b) => a - b)
    return { port: validPort, listening: pids.length > 0, pids, error: null }
  } catch (error) {
    // lsof exits with code 1 and empty stdout when no process listens on the port.
    const status = typeof error?.status === 'number' ? error.status : null
    const stdout = typeof error?.stdout === 'string' ? error.stdout.trim() : ''
    if (status === 1 && stdout === '') {
      return { port: validPort, listening: false, pids: [], error: null }
    }
    if (stdout) {
      const pids = [...new Set(
        stdout
          .split(/\s+/)
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0),
      )].sort((a, b) => a - b)
      if (pids.length > 0) {
        return { port: validPort, listening: true, pids, error: null }
      }
    }
    return {
      port: validPort,
      listening: null,
      pids: [],
      error: error?.code === 'ENOENT' ? 'lsof unavailable' : String(error?.message ?? error),
    }
  }
}

async function readLocalHerdrPanes({ home, env = process.env } = {}) {
  const { socketPath, socketExists } = discoverSocket(undefined, { home, env })
  if (!socketPath || !socketExists) {
    return {
      skipped: false,
      available: false,
      socketPath: socketPath ?? null,
      totalPanes: 0,
      localPanes: 0,
      panes: [],
      error: 'herdr socket not found',
    }
  }
  const client = new HerdrClient({ socketPath, timeoutMs: 2500 })
  try {
    const reply = await client.request('session.snapshot', {}, { timeoutMs: 2500 })
    const rawSnapshot = reply && typeof reply === 'object' && reply.snapshot && typeof reply.snapshot === 'object'
      ? reply.snapshot
      : reply
    const snapshot = normalizeSnapshot(rawSnapshot)
    const allPanes = Array.isArray(snapshot?.panes) ? snapshot.panes : []
    const herdrPanes = allPanes.filter(
      (pane) => !String(pane?.id ?? '').startsWith('acp:') && pane?.agent?.session?.source !== 'acp',
    )
    return {
      skipped: false,
      available: true,
      socketPath,
      totalPanes: allPanes.length,
      localPanes: herdrPanes.length,
      panes: herdrPanes,
      error: null,
    }
  } catch (error) {
    return {
      skipped: false,
      available: false,
      socketPath,
      totalPanes: 0,
      localPanes: 0,
      panes: [],
      error: String(error?.message ?? error),
    }
  } finally {
    client.close()
  }
}

function isProtectedWorkspaceRecord(ws, dshHome) {
  if (!ws || typeof ws !== 'object') return false
  const id = text(ws.id, '').toLowerCase()
  const title = text(ws.title, '').toLowerCase()
  const wsPath = text(ws.path, '')
  const base = wsPath ? path.basename(wsPath).toLowerCase() : ''
  if (PROTECTED_WORKSPACE_NAMES.has(id) || PROTECTED_WORKSPACE_NAMES.has(title) || PROTECTED_WORKSPACE_NAMES.has(base)) {
    return true
  }
  if (wsPath && path.resolve(wsPath) === path.join(dshHome, 'default-workspace')) {
    return true
  }
  return false
}

function parseWorkspaceJson(rawData) {
  const workspaces = []
  const archivedIds = new Set()
  if (!rawData || typeof rawData !== 'object') {
    return { workspaces, archivedIds }
  }

  const globalArchived = rawData?.global?.archivedSessionIds
  if (Array.isArray(globalArchived)) {
    for (const sid of globalArchived) {
      if (sid !== null && sid !== undefined && String(sid) !== '') archivedIds.add(String(sid))
    }
  }
  const tableArchived = rawData?.tables?.archivedSessions
  if (Array.isArray(tableArchived)) {
    for (const sid of tableArchived) {
      if (sid !== null && sid !== undefined && String(sid) !== '') archivedIds.add(String(sid))
    }
  } else if (tableArchived && typeof tableArchived === 'object') {
    for (const key of Object.keys(tableArchived)) {
      if (key) archivedIds.add(String(key))
    }
  }

  const wsTable = rawData?.tables?.workspaces
  if (Array.isArray(wsTable)) {
    for (const record of wsTable) {
      if (!record || typeof record !== 'object') continue
      const id = text(record.id)
      if (!id) continue
      workspaces.push({
        id,
        path: text(record.path),
        title: text(record.title) || (record.path ? path.basename(record.path) : id),
        sessionIds: Array.isArray(record.sessionIds) ? record.sessionIds.map(String) : [],
      })
    }
  } else if (wsTable && typeof wsTable === 'object') {
    for (const [key, record] of Object.entries(wsTable)) {
      if (!record || typeof record !== 'object') continue
      const id = text(record.id, key)
      workspaces.push({
        id,
        path: text(record.path),
        title: text(record.title) || (record.path ? path.basename(record.path) : id),
        sessionIds: Array.isArray(record.sessionIds) ? record.sessionIds.map(String) : [],
      })
    }
  }

  return { workspaces, archivedIds }
}

function createVirtualBindingStore(rawData, virtualPath) {
  const values = {}
  const managedWorkspaceIds = new Set()
  const managedWorkspacePaths = new Set()

  if (rawData && typeof rawData === 'object' && !Array.isArray(rawData)) {
    if (rawData.bindings && typeof rawData.bindings === 'object' && !Array.isArray(rawData.bindings)) {
      for (const [k, v] of Object.entries(rawData.bindings)) {
        if (v && typeof v === 'object') values[k] = clone(v)
      }
      for (const id of Array.isArray(rawData.managedWorkspaceIds) ? rawData.managedWorkspaceIds : []) {
        if (text(id)) managedWorkspaceIds.add(text(id))
      }
      for (const p of Array.isArray(rawData.managedWorkspacePaths) ? rawData.managedWorkspacePaths : []) {
        if (text(p)) managedWorkspacePaths.add(text(p))
      }
    } else {
      for (const [k, v] of Object.entries(rawData)) {
        if (v && typeof v === 'object') values[k] = clone(v)
      }
    }
  }

  return Object.freeze({
    path: virtualPath,
    async load() { return clone(values) },
    async list() { return Object.values(values).map(clone) },
    async get(sessionId) { return clone(values[String(sessionId)] ?? null) },
    async set(binding) {
      const id = String(binding?.sessionId ?? '')
      if (!id) return null
      values[id] = { ...values[id], ...clone(binding), sessionId: id }
      return clone(values[id])
    },
    async update(sessionId, patch) {
      const id = String(sessionId ?? '')
      if (!id || !values[id]) return null
      values[id] = { ...values[id], ...clone(patch), sessionId: id }
      return clone(values[id])
    },
    async markHidden(sessionId, hidden = true) {
      return this.update(sessionId, { hidden: hidden === true, updatedAt: Date.now() })
    },
    async getManagedWorkspaces() {
      return { ids: [...managedWorkspaceIds], paths: [...managedWorkspacePaths] }
    },
    async trackManagedWorkspace({ id, path: wsPath } = {}) {
      if (text(id)) managedWorkspaceIds.add(text(id))
      if (text(wsPath)) managedWorkspacePaths.add(text(wsPath))
      return { ids: [...managedWorkspaceIds], paths: [...managedWorkspacePaths] }
    },
    async untrackManagedWorkspace({ id, path: wsPath } = {}) {
      if (text(id)) managedWorkspaceIds.delete(text(id))
      if (text(wsPath)) managedWorkspacePaths.delete(text(wsPath))
      return { ids: [...managedWorkspaceIds], paths: [...managedWorkspacePaths] }
    },
    async save() { return clone(values) },
  })
}

function createVirtualHost({ initialWorkspaces, initialArchivedIds }) {
  const workspacesById = new Map()
  const workspacesByPath = new Map()
  const archivedSet = new Set(initialArchivedIds)
  const sessionsMap = new Map()
  const createdIds = new Set()
  const deletedIds = new Set()
  const sessionQueryInspected = []
  let seqCounter = 0

  const makeWorkspace = (record) => ({
    id: record.id,
    path: record.path,
    title: record.title,
    sessionIds: [...(record.sessionIds ?? [])],
    async setTitle(nextTitle) {
      this.title = nextTitle
    },
    async attachSession(sessionId) {
      const sid = String(sessionId)
      if (!this.sessionIds.includes(sid)) this.sessionIds.push(sid)
    },
    async detachSession(sessionId) {
      const sid = String(sessionId)
      this.sessionIds = this.sessionIds.filter((id) => id !== sid)
    },
  })

  for (const seed of initialWorkspaces) {
    const ws = makeWorkspace(seed)
    workspacesById.set(ws.id, ws)
    if (ws.path) workspacesByPath.set(ws.path, ws)
  }

  const workspaceRegistry = {
    get archivedSessionIds() {
      return [...archivedSet]
    },
    list() {
      return [...workspacesById.values()]
    },
    async create(wsPath, title) {
      const existing = workspacesByPath.get(wsPath)
      if (existing) return existing
      const id = `virtual-ws-${++seqCounter}`
      const ws = makeWorkspace({ id, path: wsPath, title: title || path.basename(wsPath) || wsPath, sessionIds: [] })
      workspacesById.set(id, ws)
      workspacesByPath.set(wsPath, ws)
      createdIds.add(id)
      return ws
    },
    async delete(id) {
      const ws = workspacesById.get(id)
      if (!ws) return false
      workspacesById.delete(id)
      if (ws.path && workspacesByPath.get(ws.path) === ws) {
        workspacesByPath.delete(ws.path)
      }
      deletedIds.add(id)
      return true
    },
    async archiveSession(sessionId) {
      archivedSet.add(String(sessionId))
    },
    async unarchiveSession(sessionId) {
      archivedSet.delete(String(sessionId))
    },
  }

  const sessions = {
    async get(id) {
      return sessionsMap.get(String(id)) ?? null
    },
    async create(id, options = {}) {
      const sid = String(id)
      const meta = options?.meta ?? {}
      const log = []
      const entity = {
        id: sid,
        header: { cwd: meta.cwd },
        meta,
        get seq() { return log.length },
        async append(type, data) { log.push({ type, data }) },
        snapshotEvents() { return [...log] },
        deriveMessages() { return [] },
      }
      sessionsMap.set(sid, entity)
      return entity
    },
  }

  // Strictly read-only fail-safe query spy: returns null for unknown cold sessions
  // (so unverified native sessions are never misclassified as blank shells) and records
  // every invocation so we can verify O(1) short-circuiting on large native workspaces.
  const sessionQuery = {
    async listEvents(sessionId) {
      sessionQueryInspected.push(String(sessionId))
      return null
    },
  }

  return {
    workspaceRegistry,
    sessions,
    sessionQuery,
    workspacesById,
    createdIds,
    deletedIds,
    sessionQueryInspected,
  }
}

function isIncludedInPrefs(targetPath, prefs, home) {
  if (!targetPath || !Array.isArray(prefs?.includedWorkspaces) || prefs.includedWorkspaces.length === 0) return false
  const allowed = new Set()
  for (const raw of prefs.includedWorkspaces) {
    const str = text(String(raw ?? ''))
    if (!str) continue
    allowed.add(str)
    const exp = expandTilde(str, { home })
    if (exp) {
      allowed.add(exp)
      if (path.isAbsolute(exp)) allowed.add(path.resolve(exp))
    }
  }
  const expTarget = expandTilde(targetPath, { home })
  return [targetPath, expTarget, expTarget && path.isAbsolute(expTarget) ? path.resolve(expTarget) : '']
    .filter(Boolean)
    .some((candidate) => allowed.has(candidate))
}

function countBlockedInputPanes(items, runtime, prefs, home) {
  let blockedCount = 0
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if (runtime === 'herdr') {
      if (item.remote === true || item.isRemote === true || item.machine?.remote === true) continue
      const machine = item.machineId ?? item.machineLabel ?? item.machine?.id ?? item.machine?.label ?? item.host
      if (machine && !['local', 'localhost', 'self', 'this-machine'].includes(String(machine).toLowerCase())) continue
    }
    const rawPath = text(item.workspacePath ?? item.cwd ?? item.path ?? item.workspace?.path)
    if (!rawPath) continue
    const expanded = expandTilde(rawPath, { home })
    if (!expanded || !path.isAbsolute(expanded)) continue
    let canonicalPath = null
    try {
      const info = fs.statSync(expanded)
      if (!info?.isDirectory?.()) continue
      canonicalPath = fs.realpathSync(expanded)
    } catch {
      continue
    }
    const gitRoot = resolveGitProjectRoot(canonicalPath, { home })
    let projectPath = canonicalPath
    try {
      const info = fs.statSync(gitRoot.projectPath)
      if (info?.isDirectory?.()) projectPath = fs.realpathSync(gitRoot.projectPath)
    } catch { /* fall back to canonicalPath */ }
    const included = isIncludedInPrefs(projectPath, prefs, home) || isIncludedInPrefs(canonicalPath, prefs, home)
    if (isBlockedNonProjectDir(projectPath, { home }) && !included) {
      blockedCount += 1
    }
  }
  return blockedCount
}

function describeProtectedReason(meta) {
  if (meta.isProtectedName) return 'protected-name'
  if ((meta.isBlockedDir || meta.isFragmentedWorktree) && meta.activeNativeCount > MAX_BLANK_CHECK_NATIVE_SESSIONS) {
    return `>${MAX_BLANK_CHECK_NATIVE_SESSIONS} native O(1) short-circuit`
  }
  if ((meta.isBlockedDir || meta.isFragmentedWorktree) && meta.activeNativeCount > 0) {
    return 'active-native-sessions (fail-safe)'
  }
  if (meta.activeNativeCount > MAX_BLANK_CHECK_NATIVE_SESSIONS) {
    return `active-native-workspace (>${MAX_BLANK_CHECK_NATIVE_SESSIONS} native)`
  }
  if (meta.activeNativeCount > 0) {
    return 'active-native-sessions'
  }
  return 'manual-native-workspace'
}

export async function runProdPreflight({
  dshHome: rawDshHome = path.join(homedir(), '.dsh'),
  home: rawHome = homedir(),
  port = DEFAULT_PORT,
  noHerdr = false,
  now = Date.now,
} = {}) {
  const resolvedHome = path.resolve(rawHome || homedir())
  const resolvedDshHome = path.resolve(expandTilde(rawDshHome || path.join(resolvedHome, '.dsh'), { home: resolvedHome }))
  const env = { ...process.env, DSH_HOME: resolvedDshHome }

  const workspaceJsonPath = path.join(resolvedDshHome, 'storages', 'workspace.json')
  const workspaceSyncJsonPath = path.join(resolvedDshHome, 'fleet', 'workspace-sync.json')
  const sessionBindingsJsonPath = path.join(resolvedDshHome, 'fleet', 'session-bindings.json')
  const acpIndexJsonPath = path.join(resolvedDshHome, 'fleet', 'acp-sessions', 'index.json')

  const portStatus = inspectLivePort(port)
  const wsFile = readJsonReadOnly(workspaceJsonPath)
  const prefsFile = readJsonReadOnly(workspaceSyncJsonPath)
  const bindingsFile = readJsonReadOnly(sessionBindingsJsonPath)
  const acpIndexFile = readJsonReadOnly(acpIndexJsonPath)

  const prefs = normalizeSyncPrefs(prefsFile.data ?? DEFAULT_SYNC_PREFS)
  const { workspaces: initialWorkspaces, archivedIds: initialArchivedIds } = parseWorkspaceJson(wsFile.data)
  const persistedAcpSessions = (Array.isArray(acpIndexFile.data) ? acpIndexFile.data : [])
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      ...entry,
      running: false,
      status: 'stopped',
      lastActivityAt: entry.updatedAt ?? entry.createdAt ?? null,
    }))

  const herdrInfo = noHerdr
    ? { skipped: true, available: false, socketPath: null, totalPanes: 0, localPanes: 0, panes: [], error: null }
    : await readLocalHerdrPanes({ home: resolvedHome, env })

  const virtualBindingStore = createVirtualBindingStore(bindingsFile.data, sessionBindingsJsonPath)
  const managedSnapshot = await virtualBindingStore.getManagedWorkspaces()
  const managedIds = new Set(managedSnapshot.ids)
  const managedPaths = new Set(managedSnapshot.paths)
  for (const b of await virtualBindingStore.list()) {
    if (text(b?.workspaceId)) managedIds.add(text(b.workspaceId))
    if (text(b?.workspacePath)) managedPaths.add(text(b.workspacePath))
  }

  const preMetaById = new Map()
  for (const ws of initialWorkspaces) {
    const activeIds = ws.sessionIds.filter((sid) => !initialArchivedIds.has(sid))
    const activeNativeIds = activeIds.filter((sid) => !isFleetSessionId(sid))
    const totalNativeIds = ws.sessionIds.filter((sid) => !isFleetSessionId(sid))
    const isProtectedName = isProtectedWorkspaceRecord(ws, resolvedDshHome)
    const isBlockedDir = !isProtectedName
      && Boolean(ws.path)
      && isBlockedNonProjectDir(ws.path, { home: resolvedHome })
      && !isIncludedInPrefs(ws.path, prefs, resolvedHome)
    const isFragmentedWorktree = !isProtectedName && isFragmentedWorktreePath(ws.path)
    const isManaged = (ws.id && managedIds.has(ws.id)) || (ws.path && managedPaths.has(ws.path))
    const hadFleetOnly = ws.sessionIds.length > 0 && ws.sessionIds.every(isFleetSessionId)
    const isRealNative = isProtectedName
      || activeNativeIds.length > 0
      || (!isBlockedDir && !isFragmentedWorktree && !isManaged && !hadFleetOnly)

    preMetaById.set(ws.id, {
      id: ws.id,
      title: ws.title,
      path: ws.path,
      totalSessions: ws.sessionIds.length,
      activeNativeCount: activeNativeIds.length,
      totalNativeCount: totalNativeIds.length,
      isProtectedName,
      isBlockedDir,
      isFragmentedWorktree,
      isManaged,
      isRealNative,
    })
  }

  const host = createVirtualHost({ initialWorkspaces, initialArchivedIds })

  // Run the exact production sync + cleanup pipeline strictly in memory.
  const simStart = performance.now()
  const reconcileResult = await reconcileHerdrToDshWorkspaces({
    panes: herdrInfo.panes,
    acpSessions: persistedAcpSessions,
    prefs,
    workspaceRegistry: host.workspaceRegistry,
    sessions: host.sessions,
    sessionQuery: host.sessionQuery,
    bindingStore: virtualBindingStore,
    home: resolvedHome,
    env,
    now,
  })
  const cleanupResult = reconcileResult.cleanup ?? await cleanupStaleWorkspaces({
    workspaceRegistry: host.workspaceRegistry,
    sessions: host.sessions,
    sessionQuery: host.sessionQuery,
    bindingStore: virtualBindingStore,
    prefs,
    home: resolvedHome,
    env,
  })
  const elapsedMs = roundMs(performance.now() - simStart)

  const removedWorkspaces = Array.isArray(cleanupResult?.removedWorkspaces)
    ? cleanupResult.removedWorkspaces
    : []
  const removedIdSet = new Set(removedWorkspaces.map((w) => String(w.id)))
  const removedRealNativeWorkspaces = removedWorkspaces.filter((w) => preMetaById.get(String(w.id))?.isRealNative)

  const protectedNativeWorkspaces = []
  for (const meta of preMetaById.values()) {
    if (!meta.isRealNative || removedIdSet.has(meta.id)) continue
    protectedNativeWorkspaces.push({
      id: meta.id,
      title: meta.title,
      path: meta.path,
      totalSessions: meta.totalSessions,
      nativeSessionCount: meta.activeNativeCount,
      totalNativeSessionCount: meta.totalNativeCount,
      isBlockedDir: meta.isBlockedDir,
      isProtectedName: meta.isProtectedName,
      protectedReason: describeProtectedReason(meta),
    })
  }

  const syncedBindings = Array.isArray(reconcileResult?.bindings) ? reconcileResult.bindings : []
  const worktreeGroupedCount = syncedBindings.filter((b) => b?.isWorktree === true).length
  const blockedDirFilteredCount = countBlockedInputPanes(herdrInfo.panes, 'herdr', prefs, resolvedHome)
    + countBlockedInputPanes(persistedAcpSessions, 'acp', prefs, resolvedHome)

  const syncedByWsPath = new Map()
  for (const b of syncedBindings) {
    const key = b.workspacePath || b.cwd
    if (!key) continue
    const list = syncedByWsPath.get(key) ?? []
    list.push(b)
    syncedByWsPath.set(key, list)
  }

  const preExistingPaths = new Set(initialWorkspaces.map((w) => w.path).filter(Boolean))
  const newlySyncedWorkspaces = []
  for (const [wsPath, items] of syncedByWsPath.entries()) {
    const ws = host.workspaceRegistry.list().find((entry) => entry.path === wsPath)
    newlySyncedWorkspaces.push({
      id: ws?.id ?? items[0]?.workspaceId ?? '',
      title: ws?.title ?? items[0]?.workspaceTitle ?? path.basename(wsPath),
      path: wsPath,
      existedBefore: preExistingPaths.has(wsPath),
      sessionCount: items.length,
      worktreeGroupedCount: items.filter((b) => b.isWorktree === true).length,
      sessions: items.map((b) => ({
        sessionId: b.sessionId,
        runtime: b.runtime,
        agentKind: b.agentKind,
        title: b.title,
        status: b.status,
        running: b.running,
        isWorktree: b.isWorktree,
        worktreeName: b.worktreeName,
      })),
    })
  }

  const verdict = removedRealNativeWorkspaces.length === 0 ? 'PASS' : 'FAIL'

  return {
    version: REPORT_VERSION,
    readOnly: true,
    verdict,
    ok: verdict === 'PASS',
    dshHome: resolvedDshHome,
    port: portStatus,
    elapsedMs,
    sessionQueryCalls: host.sessionQueryInspected.length,
    maxBlankCheckNativeSessions: MAX_BLANK_CHECK_NATIVE_SESSIONS,
    files: {
      workspaceJson: { path: workspaceJsonPath, exists: wsFile.exists, error: wsFile.error },
      workspaceSyncJson: { path: workspaceSyncJsonPath, exists: prefsFile.exists, error: prefsFile.error },
      sessionBindingsJson: { path: sessionBindingsJsonPath, exists: bindingsFile.exists, error: bindingsFile.error },
      acpIndexJson: { path: acpIndexJsonPath, exists: acpIndexFile.exists, error: acpIndexFile.error },
    },
    herdr: {
      skipped: herdrInfo.skipped,
      available: herdrInfo.available,
      socketPath: herdrInfo.socketPath,
      totalPanes: herdrInfo.totalPanes,
      localPanes: herdrInfo.localPanes,
      error: herdrInfo.error,
    },
    summary: {
      preExistingWorkspaces: initialWorkspaces.length,
      protectedNativeWorkspaces: protectedNativeWorkspaces.length,
      removedWorkspaces: removedWorkspaces.length,
      removedRealNativeWorkspaces: removedRealNativeWorkspaces.length,
      newlySyncedWorkspaces: newlySyncedWorkspaces.filter((w) => !w.existedBefore).length,
      syncedWorkspacesTotal: newlySyncedWorkspaces.length,
      syncedSessions: syncedBindings.length,
      worktreeGroupedCount,
      blockedDirFilteredCount,
    },
    protectedNativeWorkspaces,
    removedWorkspaces,
    removedRealNativeWorkspaces,
    newlySyncedWorkspaces,
    cleanup: {
      scannedWorkspaces: cleanupResult?.scannedWorkspaces ?? 0,
      removedCount: cleanupResult?.removedCount ?? 0,
      archivedCount: cleanupResult?.archivedCount ?? 0,
      detachedCount: cleanupResult?.detachedCount ?? 0,
    },
    reconcile: {
      syncedWorkspaces: reconcileResult?.syncedWorkspaces ?? 0,
      syncedSessions: reconcileResult?.syncedSessions ?? 0,
      hiddenCount: reconcileResult?.hiddenCount ?? 0,
    },
  }
}

export function formatHumanReport(report) {
  const lines = []
  lines.push('=== DSH Fleet Production Preflight (STRICTLY READ-ONLY) ===')
  lines.push(`Target DSH Home : ${report.dshHome}`)
  const portLabel = report.port.listening === true
    ? `LISTENING (PID ${report.port.pids.join(', ')})`
    : report.port.listening === false
      ? 'not listening'
      : `unknown (${report.port.error || 'probe unavailable'})`
  lines.push(`Live Port ${report.port.port}  : ${portLabel}`)
  lines.push(`Simulation Time : ${report.elapsedMs} ms (sessionQuery disk reads: ${report.sessionQueryCalls}, O(1) guard > ${report.maxBlankCheckNativeSessions} native)`)
  lines.push('')

  lines.push(`Protected Native Workspaces (${report.protectedNativeWorkspaces.length}):`)
  if (report.protectedNativeWorkspaces.length === 0) {
    lines.push('  (none)')
  } else {
    for (const ws of report.protectedNativeWorkspaces) {
      lines.push(`  - [${ws.id}] ${ws.title} (${ws.path}) | native=${ws.nativeSessionCount} active / ${ws.totalSessions} total | reason=${ws.protectedReason}`)
    }
  }
  lines.push('')

  lines.push(`Workspaces That Would Be Removed (${report.removedWorkspaces.length}):`)
  if (report.removedWorkspaces.length === 0) {
    lines.push('  (none)')
  } else {
    for (const ws of report.removedWorkspaces) {
      lines.push(`  - [${ws.id}] ${ws.title || '(untitled)'} (${ws.path}) | reason=${ws.reason}`)
    }
  }
  lines.push('')

  const herdrSummary = report.herdr.skipped
    ? 'skipped (--no-herdr)'
    : report.herdr.available
      ? `${report.herdr.localPanes} local panes`
      : `unavailable (${report.herdr.error || 'offline'})`
  lines.push(`Workspaces Synced From Active Herdr/ACP (${report.newlySyncedWorkspaces.length} total, ${report.summary.newlySyncedWorkspaces} new | herdr: ${herdrSummary} | worktrees grouped: ${report.summary.worktreeGroupedCount} | blocked dirs filtered: ${report.summary.blockedDirFilteredCount}):`)
  if (report.newlySyncedWorkspaces.length === 0) {
    lines.push('  (none)')
  } else {
    for (const ws of report.newlySyncedWorkspaces) {
      const tag = ws.existedBefore ? 'existing' : 'new'
      lines.push(`  - [${tag}] ${ws.title} (${ws.path}) | sessions=${ws.sessionCount}, worktreesGrouped=${ws.worktreeGroupedCount}`)
    }
  }
  lines.push('')
  lines.push(`VERDICT: ${report.verdict} (${report.summary.removedRealNativeWorkspaces} real native workspaces removed)`)
  return lines.join('\n')
}

function printHelp() {
  console.log([
    'Usage: node scripts/prod-preflight.mjs [options]',
    '',
    'Strictly read-only simulation of dsh-fleet workspace sync & stale cleanup.',
    'Never writes, touches, or mutates --dsh-home or --port.',
    '',
    'Options:',
    '  --dsh-home=<path>   Target DSH home directory (default: ~/.dsh)',
    '  --port=<n>          Live DSH port to inspect read-only via lsof (default: 3081)',
    '  --home=<path>       Override home directory for blocked-dir/tilde checks (default: os.homedir())',
    '  --no-herdr          Skip reading local Herdr snapshot',
    '  --json              Emit machine-readable JSON output',
    '  -h, --help          Show this help message',
  ].join('\n'))
}

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`Error: ${error?.message ?? error}`)
    process.exit(2)
  }
  if (opts.help) {
    printHelp()
    process.exit(0)
  }

  const report = await runProdPreflight({
    dshHome: opts.dshHome ?? undefined,
    home: opts.home ?? undefined,
    port: opts.port,
    noHerdr: opts.noHerdr,
  })

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(formatHumanReport(report))
  }

  process.exit(report.ok ? 0 : 1)
}

const isEntrypoint = (() => {
  if (!process.argv[1]) return false
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
  }
})()

if (isEntrypoint) {
  main().catch((error) => {
    console.error(`Preflight failed: ${error?.message ?? error}`)
    process.exit(1)
  })
}
