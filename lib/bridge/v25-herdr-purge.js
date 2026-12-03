/**
 * V25 explicit, idempotent, journaled migration: `v25-herdr-purge`.
 *
 * Purges legacy `fleet-herdr-*` sessions from DSH workspaces and marks their bindings
 * with a tombstone (`{ hidden: true, purgedAt, purgedBy: 'v25' }`) without ever touching
 * `fleet-acp-*` or native DSH sessions.
 *
 * 6-step pipeline:
 *   0. Preflight  — verify host workspaceRegistry + sessions and non-corrupt bindingStore
 *   1. Plan       — build target set T and hard-assert zero fleet-acp-* / non-fleet- sessions
 *   2. Backup     — write .v24.bak copies of session-bindings.json and workspace-sync.json
 *   3. Apply      — release live agents, detach mirror, archive, detach live+raw, tombstone
 *   4. Prefs      — clean herdr keys from workspace-sync.json
 *   5. Workspaces — optional (default OFF) deletion of strictly empty managed workspaces
 *   6. Commit     — atomically write state: 'done' with stats to journal
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fleetDataPath, resolveFleetDataDir } from '../core/fleet-paths.js'

export const MIGRATION_ID = 'v25-herdr-purge'
export const PROTECTED_WORKSPACE_NAMES = Object.freeze(new Set(['default-workspace', 'demo-play']))
const FLEET_HERDR_PREFIX = 'fleet-herdr-'
const FLEET_ACP_PREFIX = 'fleet-acp-'

let tempSeq = 0

function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function clone(value) {
  return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value
}

export function defaultMigrationJournalPath(opts = {}) {
  return fleetDataPath(path.join('migrations', `${MIGRATION_ID}.json`), opts)
}

async function atomicWriteJson(filePath, data) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.tmp-${process.pid}-${(tempSeq += 1)}`
  const content = JSON.stringify(data, null, 2) + '\n'
  let handle = null
  try {
    handle = await fsp.open(tempPath, 'wx', 0o600)
    await handle.writeFile(content, 'utf8')
    await handle.sync()
    await handle.close()
    handle = null
    await fsp.rename(tempPath, filePath)
  } catch (error) {
    if (handle !== null) {
      try { await handle.close() } catch { /* ignore */ }
    }
    try { await fsp.rm(tempPath, { force: true }) } catch { /* ignore */ }
    throw error
  }
}

export async function readMigrationJournal(journalPath) {
  try {
    const raw = await fsp.readFile(journalPath, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    return null
  }
}

function isProtectedWorkspace(ws, { env, home } = {}) {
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

function toArchivedSet(workspaceRegistry) {
  const archived = new Set()
  const raw = workspaceRegistry?.archivedSessionIds
  if (raw && typeof raw !== 'string' && typeof raw[Symbol.iterator] === 'function') {
    for (const id of raw) {
      if (id !== undefined && id !== null && String(id) !== '') archived.add(String(id))
    }
  }
  return archived
}

function zeroStats() {
  return {
    targetCount: 0,
    releasedAgents: 0,
    archivedCount: 0,
    detachedCount: 0,
    tombstonedCount: 0,
    prefsCleaned: 0,
    removedWorkspacesCount: 0,
  }
}

async function backupFileOnce(filePath) {
  if (!filePath) return { backedUp: false, backupPath: null }
  const backupPath = `${filePath}.v24.bak`
  try {
    await fsp.access(backupPath)
    return { backedUp: false, backupPath, existed: true }
  } catch { /* does not exist yet */ }
  try {
    await fsp.access(filePath)
  } catch {
    return { backedUp: false, backupPath: null, missingSource: true }
  }
  await fsp.mkdir(path.dirname(backupPath), { recursive: true })
  await fsp.copyFile(filePath, backupPath)
  return { backedUp: true, backupPath, existed: false }
}

function cleanHerdrPrefsObject(rawPrefs, purgedSessionIds, purgedPaneIds) {
  if (!rawPrefs || typeof rawPrefs !== 'object' || Array.isArray(rawPrefs)) {
    return { changed: false, next: rawPrefs, cleanedKeys: [] }
  }
  const next = clone(rawPrefs)
  const cleanedKeys = []

  if (Object.prototype.hasOwnProperty.call(next, 'syncHerdr')) {
    delete next.syncHerdr
    cleanedKeys.push('syncHerdr')
  }
  if (text(next.engineFilter).toLowerCase() === 'herdr') {
    next.engineFilter = 'all'
    cleanedKeys.push('engineFilter')
  }

  const isHerdrKey = (key) => {
    const s = String(key ?? '').trim()
    if (!s) return false
    if (s.startsWith(FLEET_HERDR_PREFIX)) return true
    if (purgedSessionIds.has(s) || purgedPaneIds.has(s)) return true
    return false
  }

  if (Array.isArray(next.hiddenSessions)) {
    const filtered = next.hiddenSessions.filter((entry) => !isHerdrKey(entry))
    if (filtered.length !== next.hiddenSessions.length) {
      next.hiddenSessions = filtered
      cleanedKeys.push('hiddenSessions')
    }
  }

  if (next.sessionMeta && typeof next.sessionMeta === 'object' && !Array.isArray(next.sessionMeta)) {
    let metaChanged = false
    for (const key of Object.keys(next.sessionMeta)) {
      if (isHerdrKey(key)) {
        delete next.sessionMeta[key]
        metaChanged = true
      }
    }
    if (metaChanged) cleanedKeys.push('sessionMeta')
  }

  return { changed: cleanedKeys.length > 0, next, cleanedKeys }
}

/**
 * Execute the 6-step `v25-herdr-purge` migration.
 *
 * @param {object} opts
 */
export async function runV25HerdrPurge({
  workspaceRegistry = null,
  sessions = null,
  bindingStore = null,
  eventMirror = null,
  releaseLiveAgent = null,
  prefsPath = null,
  bindingsPath = null,
  journalPath = null,
  env = undefined,
  home = undefined,
  readFileSync = fs.readFileSync,
  dryRun = false,
  force = false,
  deleteEmptyWorkspaces = false,
  now = Date.now,
  onStep = null,
  logger = null,
} = {}) {
  const at = typeof now === 'function' ? now() : (Number.isFinite(now) ? now : Date.now())
  const resolvedJournalPath = text(journalPath) || defaultMigrationJournalPath({ env, home })
  const resolvedPrefsPath = text(prefsPath) || fleetDataPath('workspace-sync.json', { env, home })
  const resolvedBindingsPath = text(bindingsPath) || text(bindingStore?.path) || fleetDataPath('session-bindings.json', { env, home })

  const existingJournal = await readMigrationJournal(resolvedJournalPath)
  if (!dryRun && !force && existingJournal?.state === 'done') {
    return {
      ok: true,
      migration: MIGRATION_ID,
      state: 'done',
      alreadyDone: true,
      dryRun: false,
      journalPath: resolvedJournalPath,
      stats: zeroStats(),
      journal: existingJournal,
    }
  }

  const writeJournal = async (record) => {
    if (dryRun) return record
    await atomicWriteJson(resolvedJournalPath, record)
    return record
  }

  const notifyStep = async (stepIndex, stepName, context = {}) => {
    if (typeof onStep === 'function') {
      await onStep(stepIndex, stepName, context)
    }
  }

  // -------------------------------------------------------------------------
  // Step 0: Preflight
  // -------------------------------------------------------------------------
  await notifyStep(0, 'preflight', { dryRun })
  if (!workspaceRegistry || !sessions) {
    const aborted = {
      id: MIGRATION_ID,
      version: 1,
      state: 'aborted',
      reason: 'host-unavailable',
      abortedAt: at,
      stats: zeroStats(),
    }
    return {
      ok: false,
      migration: MIGRATION_ID,
      state: 'aborted',
      reason: 'host-unavailable',
      dryRun,
      journalPath: resolvedJournalPath,
      stats: zeroStats(),
      journal: aborted,
    }
  }

  if (typeof bindingStore?.load === 'function') {
    await bindingStore.load()
  }
  if (typeof bindingStore?.isCorrupt === 'function' && bindingStore.isCorrupt()) {
    const aborted = {
      id: MIGRATION_ID,
      version: 1,
      state: 'aborted',
      reason: 'binding-store-corrupt',
      corruptBackupPath: bindingStore.getCorruptBackupPath?.() ?? null,
      abortedAt: at,
      stats: zeroStats(),
    }
    await writeJournal(aborted)
    return {
      ok: false,
      migration: MIGRATION_ID,
      state: 'aborted',
      reason: 'binding-store-corrupt',
      corruptBackupPath: aborted.corruptBackupPath,
      dryRun,
      journalPath: resolvedJournalPath,
      stats: zeroStats(),
      journal: aborted,
    }
  }

  // -------------------------------------------------------------------------
  // Step 1: Plan & Hard Safety Assertion
  // -------------------------------------------------------------------------
  await notifyStep(1, 'plan', { dryRun })
  const allBindings = typeof bindingStore?.list === 'function' ? await bindingStore.list() : []
  const bindingById = new Map()
  for (const b of allBindings) {
    if (b?.sessionId) bindingById.set(String(b.sessionId), b)
  }

  const rawWorkspaces = typeof workspaceRegistry.list === 'function'
    ? await workspaceRegistry.list()
    : []
  const workspaces = Array.isArray(rawWorkspaces) ? rawWorkspaces : []
  const rawWorkspaceSessions = readRawWorkspaceSessionMap({ env, home, readFileSync })

  /** @type {Set<string>} */
  const targetSet = new Set()
  /** @type {Set<string>} */
  const purgedPaneIds = new Set()

  for (const b of allBindings) {
    if (!b || typeof b !== 'object' || !b.sessionId) continue
    if (String(b.runtime ?? '').toLowerCase() === 'herdr') {
      targetSet.add(String(b.sessionId))
      if (text(b.paneId)) purgedPaneIds.add(text(b.paneId))
    }
  }

  for (const ws of workspaces) {
    if (!ws || typeof ws !== 'object') continue
    const wsId = text(ws.id)
    const liveIds = Array.isArray(ws.sessionIds) ? ws.sessionIds.map(String) : []
    const rawIds = wsId ? (rawWorkspaceSessions.get(wsId) ?? []) : []
    for (const sid of [...liveIds, ...rawIds]) {
      if (sid.startsWith(FLEET_HERDR_PREFIX)) {
        targetSet.add(sid)
      }
    }
  }

  // Hard assertion: T must contain ZERO fleet-acp-* and ZERO non-fleet- sessions.
  const violations = []
  for (const sid of targetSet) {
    if (sid.startsWith(FLEET_ACP_PREFIX) || !sid.startsWith('fleet-')) {
      violations.push(sid)
    }
  }
  if (violations.length > 0) {
    const aborted = {
      id: MIGRATION_ID,
      version: 1,
      state: 'aborted',
      reason: 'plan-assertion-failed',
      violations,
      abortedAt: at,
      stats: zeroStats(),
    }
    await writeJournal(aborted)
    logger?.error?.('v25-herdr-purge: ABORTED plan assertion failed on %s', violations.join(', '))
    return {
      ok: false,
      migration: MIGRATION_ID,
      state: 'aborted',
      reason: 'plan-assertion-failed',
      violations,
      dryRun,
      journalPath: resolvedJournalPath,
      stats: zeroStats(),
      journal: aborted,
    }
  }

  const targetSessionIds = [...targetSet].sort()

  // Preserve any prior rollback snapshots if resuming from `applying` or re-running after `done`.
  const preservePrior = existingJournal?.state === 'applying' || existingJournal?.state === 'done'
  const priorPreviousBindings = preservePrior && existingJournal.previousBindings
    ? clone(existingJournal.previousBindings)
    : {}
  const priorDetachedRefs = preservePrior && Array.isArray(existingJournal.detachedRefs)
    ? clone(existingJournal.detachedRefs)
    : []
  const priorArchivedIds = preservePrior && Array.isArray(existingJournal.archivedSessionIds)
    ? [...existingJournal.archivedSessionIds]
    : []

  const previousBindings = { ...priorPreviousBindings }
  for (const sid of targetSessionIds) {
    if (!previousBindings[sid] && bindingById.has(sid)) {
      previousBindings[sid] = clone(bindingById.get(sid))
    }
  }

  const journal = {
    id: MIGRATION_ID,
    version: 1,
    state: 'planned',
    startedAt: existingJournal?.startedAt ?? at,
    updatedAt: at,
    targetSessionIds,
    previousBindings,
    archivedSessionIds: priorArchivedIds,
    detachedRefs: priorDetachedRefs,
    backups: existingJournal?.backups ?? {},
    removedWorkspaces: [],
    stats: zeroStats(),
  }
  journal.stats.targetCount = targetSessionIds.length
  await writeJournal(journal)

  // -------------------------------------------------------------------------
  // Step 2: Backup (.v24.bak, skip if already exists)
  // -------------------------------------------------------------------------
  await notifyStep(2, 'backup', { dryRun, targetSessionIds })
  if (!dryRun) {
    const bindingsBak = await backupFileOnce(resolvedBindingsPath)
    const prefsBak = await backupFileOnce(resolvedPrefsPath)
    journal.backups = {
      bindings: bindingsBak.backupPath,
      prefs: prefsBak.backupPath,
    }
  }

  // -------------------------------------------------------------------------
  // Step 3: Apply (check-before-act, idempotent)
  // -------------------------------------------------------------------------
  journal.state = 'applying'
  journal.updatedAt = at
  await writeJournal(journal)
  await notifyStep(3, 'apply', { dryRun, targetSessionIds })

  const archivedSet = toArchivedSet(workspaceRegistry)
  const recordedArchived = new Set(journal.archivedSessionIds)
  const recordedDetachedKeys = new Set(journal.detachedRefs.map((ref) => `${ref.workspaceId}:${ref.sessionId}`))
  const detachedPerWorkspace = new Map() // wsId -> Set<sid>

  for (const sid of targetSessionIds) {
    // 3a. Release live agent
    if (!dryRun && typeof releaseLiveAgent === 'function') {
      try {
        const released = await releaseLiveAgent(sid)
        if (released) journal.stats.releasedAgents += 1
      } catch { /* isolate agent release failure */ }
    }

    // 3b. Detach event mirror
    if (!dryRun && typeof eventMirror?.detachSession === 'function') {
      try { eventMirror.detachSession(sid) } catch { /* ignore */ }
    }

    // 3c. Archive session if not already archived
    if (!archivedSet.has(sid)) {
      if (!dryRun) {
        try { await workspaceRegistry.archiveSession?.(sid) } catch { /* archive is optional */ }
      }
      archivedSet.add(sid)
      journal.stats.archivedCount += 1
      if (!recordedArchived.has(sid)) {
        recordedArchived.add(sid)
        journal.archivedSessionIds.push(sid)
      }
    }

    // 3d. Detach from BOTH live ws.sessionIds and raw workspace.json refs
    for (const ws of workspaces) {
      if (!ws || typeof ws !== 'object') continue
      const wsId = text(ws.id)
      const liveIds = Array.isArray(ws.sessionIds) ? ws.sessionIds.map(String) : []
      const rawIds = wsId ? (rawWorkspaceSessions.get(wsId) ?? []) : []
      const liveHas = liveIds.includes(sid)
      const rawHas = rawIds.includes(sid)
      if (!liveHas && !rawHas) continue

      if (!dryRun && typeof ws.detachSession === 'function') {
        try { await ws.detachSession(sid) } catch { /* detach is optional */ }
      }
      journal.stats.detachedCount += 1
      let set = detachedPerWorkspace.get(wsId)
      if (!set) {
        set = new Set()
        detachedPerWorkspace.set(wsId, set)
      }
      set.add(sid)
      const refKey = `${wsId}:${sid}`
      if (!recordedDetachedKeys.has(refKey)) {
        recordedDetachedKeys.add(refKey)
        journal.detachedRefs.push({ workspaceId: wsId, workspacePath: text(ws.path), sessionId: sid })
      }
    }

    // 3e. Write binding tombstone (only if not already tombstoned)
    const existingBinding = bindingById.get(sid)
    if (existingBinding) {
      const alreadyTombstoned = existingBinding.hidden === true && existingBinding.purgedBy === 'v25'
      if (!alreadyTombstoned) {
        if (!dryRun && typeof bindingStore?.update === 'function') {
          await bindingStore.update(sid, {
            hidden: true,
            purgedAt: at,
            purgedBy: 'v25',
            updatedAt: at,
          })
        }
        journal.stats.tombstonedCount += 1
      }
    }
  }

  // Persist applying progress before Step 4
  journal.updatedAt = at
  await writeJournal(journal)

  // -------------------------------------------------------------------------
  // Step 4: Clean herdr keys in workspace-sync.json prefs
  // -------------------------------------------------------------------------
  await notifyStep(4, 'prefs', { dryRun })
  let prefsCleanedKeys = []
  try {
    const rawPrefsText = await fsp.readFile(resolvedPrefsPath, 'utf8')
    const parsedPrefs = JSON.parse(rawPrefsText)
    const { changed, next, cleanedKeys } = cleanHerdrPrefsObject(parsedPrefs, targetSet, purgedPaneIds)
    if (changed) {
      prefsCleanedKeys = cleanedKeys
      journal.stats.prefsCleaned = cleanedKeys.length
      if (!dryRun) {
        await atomicWriteJson(resolvedPrefsPath, next)
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      logger?.warn?.('v25-herdr-purge: failed to clean prefs: %s', String(error?.message ?? error))
    }
  }

  // -------------------------------------------------------------------------
  // Step 5: Workspace cleanup (default OFF; strict R2 guard)
  // -------------------------------------------------------------------------
  await notifyStep(5, 'workspaces', { dryRun, deleteEmptyWorkspaces })
  const managedIds = new Set()
  if (typeof bindingStore?.getManagedWorkspaces === 'function') {
    try {
      const tracked = await bindingStore.getManagedWorkspaces()
      for (const id of tracked?.ids ?? []) if (text(id)) managedIds.add(text(id))
    } catch { /* ignore */ }
  }

  const candidateEmptyWorkspaces = []
  for (const ws of workspaces) {
    if (!ws || typeof ws !== 'object') continue
    const wsId = text(ws.id)
    const wsPath = text(ws.path)
    if (!wsId) continue
    if (!managedIds.has(wsId)) continue
    if (isProtectedWorkspace(ws, { env, home })) continue

    const detachedHere = detachedPerWorkspace.get(wsId) ?? new Set()
    const liveIds = (Array.isArray(ws.sessionIds) ? ws.sessionIds.map(String) : [])
      .filter((sid) => !detachedHere.has(sid))
    const rawIds = (rawWorkspaceSessions.get(wsId) ?? [])
      .filter((sid) => !detachedHere.has(sid))

    // Strict R2 rule: BOTH live and raw lists must have ZERO sessionIds
    // (even archived native sessions prevent deletion).
    if (liveIds.length > 0 || rawIds.length > 0) continue

    candidateEmptyWorkspaces.push({ id: wsId, path: wsPath, title: text(ws.title) })
    if (deleteEmptyWorkspaces && !dryRun && typeof workspaceRegistry.delete === 'function') {
      try {
        const deleted = await workspaceRegistry.delete(wsId)
        if (deleted !== false) {
          journal.removedWorkspaces.push({ id: wsId, path: wsPath, title: text(ws.title) })
          journal.stats.removedWorkspacesCount += 1
          await bindingStore?.untrackManagedWorkspace?.({ id: wsId, path: wsPath })
        }
      } catch { /* isolate host delete error */ }
    }
  }

  // -------------------------------------------------------------------------
  // Step 6: Commit
  // -------------------------------------------------------------------------
  await notifyStep(6, 'commit', { dryRun })
  if (dryRun) {
    return {
      ok: true,
      migration: MIGRATION_ID,
      state: 'dry-run',
      dryRun: true,
      journalPath: resolvedJournalPath,
      plan: {
        targetSessionIds,
        prefsCleanedKeys,
        candidateEmptyWorkspaces,
        deleteEmptyWorkspaces,
      },
      stats: journal.stats,
    }
  }

  journal.state = 'done'
  journal.completedAt = at
  journal.updatedAt = at
  await writeJournal(journal)

  return {
    ok: true,
    migration: MIGRATION_ID,
    state: 'done',
    alreadyDone: false,
    dryRun: false,
    journalPath: resolvedJournalPath,
    stats: journal.stats,
    journal,
  }
}

/**
 * Roll back a previously applied `v25-herdr-purge` migration using its journal.
 */
export async function rollbackV25HerdrPurge({
  workspaceRegistry = null,
  bindingStore = null,
  journalPath = null,
  prefsPath = null,
  env = undefined,
  home = undefined,
  now = Date.now,
} = {}) {
  const at = typeof now === 'function' ? now() : (Number.isFinite(now) ? now : Date.now())
  const resolvedJournalPath = text(journalPath) || defaultMigrationJournalPath({ env, home })
  const resolvedPrefsPath = text(prefsPath) || fleetDataPath('workspace-sync.json', { env, home })
  const journal = await readMigrationJournal(resolvedJournalPath)

  if (!journal) {
    return {
      ok: false,
      migration: MIGRATION_ID,
      reason: 'journal-not-found',
      message: 'No v25-herdr-purge journal found to roll back',
    }
  }
  if (journal.state === 'rolled-back') {
    return {
      ok: true,
      migration: MIGRATION_ID,
      state: 'rolled-back',
      alreadyRolledBack: true,
      unarchivedCount: 0,
      reattachedCount: 0,
      restoredBindingsCount: 0,
    }
  }
  if (!workspaceRegistry) {
    return {
      ok: false,
      migration: MIGRATION_ID,
      reason: 'host-unavailable',
      message: 'workspaceRegistry is unavailable for rollback',
    }
  }

  let unarchivedCount = 0
  let reattachedCount = 0
  let restoredBindingsCount = 0

  // 1. Unarchive archived sessions
  for (const sid of Array.isArray(journal.archivedSessionIds) ? journal.archivedSessionIds : []) {
    if (typeof workspaceRegistry.unarchiveSession === 'function') {
      try {
        await workspaceRegistry.unarchiveSession(sid)
        unarchivedCount += 1
      } catch { /* best-effort unarchive */ }
    }
  }

  // 2. Re-attach detached sessions to their workspaces
  const rawWorkspaces = typeof workspaceRegistry.list === 'function' ? await workspaceRegistry.list() : []
  const workspaces = Array.isArray(rawWorkspaces) ? rawWorkspaces : []
  const wsById = new Map()
  const wsByPath = new Map()
  for (const ws of workspaces) {
    if (ws?.id) wsById.set(String(ws.id), ws)
    if (ws?.path) wsByPath.set(String(ws.path), ws)
  }
  for (const ref of Array.isArray(journal.detachedRefs) ? journal.detachedRefs : []) {
    const ws = wsById.get(String(ref.workspaceId)) ?? wsByPath.get(String(ref.workspacePath))
    if (ws && typeof ws.attachSession === 'function') {
      const alreadyAttached = Array.isArray(ws.sessionIds) && ws.sessionIds.map(String).includes(String(ref.sessionId))
      if (!alreadyAttached) {
        try {
          await ws.attachSession(ref.sessionId)
          reattachedCount += 1
        } catch { /* best-effort attach */ }
      }
    }
  }

  // 3. Restore previous bindings
  if (typeof bindingStore?.set === 'function' && journal.previousBindings && typeof journal.previousBindings === 'object') {
    for (const [sid, prev] of Object.entries(journal.previousBindings)) {
      if (!prev || typeof prev !== 'object') continue
      const restored = clone(prev)
      restored.purgedAt = null
      restored.purgedBy = null
      restored.sessionId = sid
      await bindingStore.set(restored)
      restoredBindingsCount += 1
    }
  }

  // 4. Restore prefs from .v24.bak if it exists
  const prefsBak = text(journal.backups?.prefs) || `${resolvedPrefsPath}.v24.bak`
  try {
    await fsp.access(prefsBak)
    await fsp.copyFile(prefsBak, resolvedPrefsPath)
  } catch { /* optional backup restore */ }

  journal.state = 'rolled-back'
  journal.rolledBackAt = at
  journal.updatedAt = at
  await atomicWriteJson(resolvedJournalPath, journal)

  return {
    ok: true,
    migration: MIGRATION_ID,
    state: 'rolled-back',
    alreadyRolledBack: false,
    unarchivedCount,
    reattachedCount,
    restoredBindingsCount,
    journalPath: resolvedJournalPath,
  }
}
