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
import { appendAcpFrame, recordAcpSession } from '../fleet/acp-history.js'
import { resolvePresetById } from '../fleet/acp-discovery.js'
import { resolveDefaultModelForBinding, resolveFleetProviderRoute } from '../../shared/contracts/mode-bridge.js'
import { FleetBridgeLlmAdapter, registerFleetBridgeLlmAdapter } from './fleet-llm-adapter.js'
import { SessionEventMirror, decideSessionTitle, titleSourceOfLegacyBinding } from './session-event-mirror.js'
import { FleetBridgedAgent, ensureDshScopeLoaded } from './fleet-bridged-agent.js'
import {
  defaultMigrationJournalPath,
  rollbackV25HerdrPurge,
  runV25HerdrPurge,
} from './v25-herdr-purge.js'

const SAFE_ID_RE = /[^A-Za-z0-9_-]/g
const MAX_ID_LENGTH = 64
const BINDING_SCHEMA_VERSION = 2
const SIDEBAR_ORIGINS = new Set(['user', 'import'])
const VALID_ORIGINS = new Set(['user', 'import', 'team', 'handoff'])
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
  if (runtime !== 'acp') {
    throw new Error(`bindingSessionId only supports runtime="acp" (received "${String(runtime)}")`)
  }
  const prefix = 'fleet-acp-'
  const cleanedRaw = String(rawId ?? '').trim().replace(/^acp:/i, '')
  const raw = safePart(cleanedRaw)
  const candidate = prefix + raw
  if (candidate.length <= MAX_ID_LENGTH) return candidate
  const digest = crypto.createHash('sha256').update(`${runtime}:${cleanedRaw}`).digest('hex').slice(0, 12)
  return (prefix + raw.slice(0, MAX_ID_LENGTH - prefix.length - digest.length - 1) + '-' + digest).slice(0, MAX_ID_LENGTH)
}

function clone(value) {
  return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value
}

let bindingTempSeq = 0

async function atomicWriteFileAsync(filePath, content) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.tmp-${process.pid}-${(bindingTempSeq += 1)}`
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

export function rebuildBindingsFromSessions(sessions, { runtimes = ['acp'], now = Date.now } = {}) {
  const allowedRuntimes = new Set(Array.isArray(runtimes) && runtimes.length > 0 ? runtimes : ['acp'])
  const at = nowValue(typeof now === 'function' ? now() : now)
  const rebuilt = []
  const list = Array.isArray(sessions) ? sessions : (sessions && typeof sessions[Symbol.iterator] === 'function' ? [...sessions] : [])
  for (const session of list) {
    if (!session || typeof session !== 'object') continue
    const sessionId = text(session.id ?? session.sessionId)
    if (!sessionId) continue
    const meta = session.meta && typeof session.meta === 'object' ? session.meta : {}
    const isBridged = meta.fleetBridge === true || isFleetSessionId(sessionId)
    if (!isBridged) continue
    const engineHint = text(meta.engine ?? meta.runtime ?? '').toLowerCase()
    const runtime = engineHint === 'acp'
      ? 'acp'
      : engineHint === 'herdr'
        ? 'herdr'
        : sessionId.startsWith('fleet-acp-')
          ? 'acp'
          : sessionId.startsWith('fleet-herdr-')
            ? 'herdr'
            : null
    if (!runtime || !allowedRuntimes.has(runtime)) continue
    const workspacePath = text(meta.workspacePath ?? meta.cwd ?? session.cwd)
    const cwd = text(meta.originalCwd ?? meta.cwd ?? session.cwd, workspacePath)
    const paneId = text(meta.paneId ?? meta.rawId ?? sessionId.replace(/^fleet-(?:acp|herdr)-/, ''), sessionId)
    const title = text(session.title ?? meta.title, path.basename(workspacePath || cwd || sessionId) || sessionId)
    rebuilt.push({
      sessionId,
      runtime,
      paneId,
      tabId: text(meta.tabId, ''),
      workspaceId: text(meta.workspaceId ?? session.workspaceId, workspacePath || sessionId),
      workspacePath,
      workspaceTitle: text(meta.workspaceTitle, workspacePath ? (path.basename(workspacePath) || workspacePath) : ''),
      cwd,
      worktreePath: text(meta.worktreePath, '') || null,
      worktreeName: text(meta.worktreeName, '') || null,
      isWorktree: Boolean(meta.isWorktree),
      agentKind: text(meta.agentKind ?? meta.kind, runtime),
      title,
      status: 'stopped',
      running: false,
      lastActivityAt: nowValue(session.updatedAt ?? meta.updatedAt ?? at),
      branch: meta.branch ?? null,
      worktree: meta.worktree ?? null,
      unread: false,
      blocked: false,
      hidden: false,
      updatedAt: at,
      rebuiltFromSessionMeta: true,
    })
  }
  return rebuilt
}

export function createBindingStore({ bindingsPath, env, home } = {}) {
  const file = text(bindingsPath) || defaultBindingsPath({ env, home })
  let loaded = false
  let corrupt = false
  let corruptBackupPath = null
  let schemaVersion = BINDING_SCHEMA_VERSION
  let values = {}
  const managedWorkspaceIds = new Set()
  const managedWorkspacePaths = new Set()
  let writeQueue = Promise.resolve()

  const migrateLoadedBindings = (rawSchemaVersion) => {
    let upgraded = rawSchemaVersion < BINDING_SCHEMA_VERSION
    for (const [sid, entry] of Object.entries(values)) {
      if (!entry || typeof entry !== 'object') continue
      const rt = text(entry.runtime).toLowerCase()
      const kind = text(entry.agentKind ?? entry.kind).toLowerCase()
      if (rt === 'acp') {
        if (!entry.origin || !VALID_ORIGINS.has(entry.origin)) {
          entry.origin = 'user'
          upgraded = true
        }
        if (typeof entry.pinned !== 'boolean') {
          entry.pinned = true
          upgraded = true
        }
      }
      if (kind === 'dsh' && entry.mode !== 'archive') {
        entry.mode = 'archive'
        upgraded = true
      }
      values[sid] = entry
    }
    schemaVersion = BINDING_SCHEMA_VERSION
    return upgraded
  }

  const markCorruptAndBackup = async (rawContent) => {
    corrupt = true
    values = {}
    const backupPath = `${file}.corrupt.${Date.now()}`
    try {
      await fsp.mkdir(path.dirname(backupPath), { recursive: true })
      if (typeof rawContent === 'string') {
        await atomicWriteFileAsync(backupPath, rawContent)
      } else {
        await fsp.copyFile(file, backupPath)
      }
      corruptBackupPath = backupPath
    } catch {
      corruptBackupPath = null
    }
  }

  const read = async () => {
    if (loaded) return values
    loaded = true
    let raw = null
    try {
      raw = await fsp.readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return values
      throw error
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      if (error?.name === 'SyntaxError') {
        await markCorruptAndBackup(raw)
        return values
      }
      throw error
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      await markCorruptAndBackup(raw)
      return values
    }
    const rawVersion = Number.isInteger(parsed.schemaVersion) ? parsed.schemaVersion : 1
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
    const upgraded = migrateLoadedBindings(rawVersion)
    if (upgraded) {
      await persist()
    }
    return values
  }

  const persist = async () => {
    if (corrupt) return
    const payload = JSON.stringify({
      schemaVersion: BINDING_SCHEMA_VERSION,
      bindings: values,
      managedWorkspaceIds: [...managedWorkspaceIds],
      managedWorkspacePaths: [...managedWorkspacePaths],
    }, null, 2) + '\n'
    const run = writeQueue.catch(() => {}).then(() => atomicWriteFileAsync(file, payload))
    writeQueue = run
    return run
  }

  return Object.freeze({
    path: file,
    isCorrupt() { return corrupt },
    getCorruptBackupPath() { return corruptBackupPath },
    getSchemaVersion() { return schemaVersion },
    async load() { return clone(await read()) },
    async list() { return Object.values(await read()).map(clone) },
    async get(sessionId) { return clone((await read())[String(sessionId)] ?? null) },
    async set(binding) {
      await read()
      if (corrupt) return null
      const id = String(binding?.sessionId ?? '')
      if (!id) return null
      values[id] = { ...values[id], ...clone(binding), sessionId: id }
      await persist()
      return clone(values[id])
    },
    async update(sessionId, patch) {
      await read()
      if (corrupt) return null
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
      if (corrupt) return { ids: [...managedWorkspaceIds], paths: [...managedWorkspacePaths] }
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
      if (corrupt) return { ids: [...managedWorkspaceIds], paths: [...managedWorkspacePaths] }
      let changed = false
      const cleanId = text(id)
      const cleanPath = text(wsPath)
      if (cleanId && managedWorkspaceIds.delete(cleanId)) changed = true
      if (cleanPath && managedWorkspacePaths.delete(cleanPath)) changed = true
      if (changed) await persist()
      return { ids: [...managedWorkspaceIds], paths: [...managedWorkspacePaths] }
    },
    async save() { await read(); if (!corrupt) await persist(); return clone(values) },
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

/** The label the engine gave itself ("OpenCode (ACP)"): what a session is called before anyone has said anything. */
function engineLabelFor(item) {
  return text(item?.agent?.display ?? item?.display ?? item?.name ?? item?.agent?.name ?? item?.tabLabel, '')
}

/**
 * Where a pane/persisted item's title comes from. A live pane or history record carries both the engine label
 * (`agent.display` / `name`) and a `title`; they only differ once the agent has sent `session_info_update`.
 */
function titleCandidateFor(item, canonicalPath) {
  const label = engineLabelFor(item)
  const itemTitle = text(item?.title, '')
  if (itemTitle && label && itemTitle !== label) return { title: itemTitle, source: 'agent' }
  return { title: sessionTitleFor(item, canonicalPath), source: 'engine' }
}

function creationTitleText(title) {
  return text(title, '').slice(0, 120)
}

/** Arbitrate the stored binding title against what the item says now; legacy bindings are classified, never trusted. */
function resolveBindingTitle(prior, item, canonicalPath) {
  const candidate = titleCandidateFor(item, canonicalPath)
  const priorTitle = text(prior?.title, '')
  if (!priorTitle) return { ...decideSessionTitle(null, candidate), candidate, hadPrior: false }
  const source = titleSourceOfLegacyBinding(prior, engineLabelFor(item) || sessionTitleFor(item, canonicalPath))
  return { ...decideSessionTitle({ title: priorTitle, source }, candidate), candidate, hadPrior: true }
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
}, workspace, sessionId, at, titleDecision = null) {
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
  const agentKind = text(item?.agentKind ?? item?.agent?.kind ?? item?.kind, runtime)
  const rawOrigin = text(item?.origin, 'user').toLowerCase()
  const origin = VALID_ORIGINS.has(rawOrigin) ? rawOrigin : 'user'
  const pinned = typeof item?.pinned === 'boolean' ? item.pinned : SIDEBAR_ORIGINS.has(origin)
  const mode = agentKind.toLowerCase() === 'dsh'
    ? 'archive'
    : (text(item?.mode).toLowerCase() === 'archive' ? 'archive' : 'live')
  return {
    sessionId,
    runtime,
    origin,
    pinned,
    mode,
    paneId: text(item?.paneId ?? item?.id ?? rawId, ''),
    tabId: text(item?.tabId, ''),
    workspaceId: text(workspace?.id ?? item?.workspaceId, projectKey(item, projectPath)),
    workspacePath: projectPath,
    workspaceTitle: projectTitle || workspaceTitleFor(item, projectPath),
    cwd: canonicalPath,
    worktreePath: effectiveWorktreePath,
    worktreeName: effectiveWorktreeName,
    isWorktree: Boolean(isWorktree),
    agentKind,
    title: text(titleDecision?.title, '') || sessionTitleFor(item, projectPath),
    ...(titleDecision?.source ? { titleSource: titleDecision.source } : {}),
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

function extractRuntimeMeta(item) {
  if (!item || typeof item !== 'object') return null
  if (item.runtime && typeof item.runtime === 'object') return item.runtime
  if (item.sessionMeta && typeof item.sessionMeta === 'object') return item.sessionMeta
  const hasHints = item.currentModelId || item.currentModeId || item.availableModels || item.availableModes || item.models || item.modes
  return hasHints ? item : null
}

async function ensureBridgedRuntimeForSession({
  entity,
  binding,
  title,
  item = null,
  ctx = null,
  agents = null,
  llm = null,
  llmAdapter = null,
  approval = null,
  planMode = null,
  permissionPresets = null,
  attachments = null,
  eventMirror = null,
  liveAgents = null,
  fleetService = null,
  acp = null,
  herdr = null,
  bindingStore = null,
  seedModelSelection = false,
  seedingTitleSessionIds = null,
  reconcileStats = null,
  onBeforeTurn = null,
  logger = null,
} = {}) {
  const nativeBridgeActive = Boolean(agents || llm || llmAdapter || eventMirror || seedModelSelection)
  if (!nativeBridgeActive) {
    await seedBridgedSessionEvents(entity, title)
    return null
  }
  if (!entity || !binding?.sessionId) return null

  const runtimeMeta = extractRuntimeMeta(item)
  const providerRoute = resolveFleetProviderRoute(binding)
  const defaultSel = resolveDefaultModelForBinding(binding, runtimeMeta)
  llmAdapter?.noteActiveModel?.(providerRoute, defaultSel.model)

  seedingTitleSessionIds?.add?.(binding.sessionId)
  try {
    if (eventMirror && typeof eventMirror.ensureSessionMirrored === 'function') {
      await eventMirror.ensureSessionMirrored({
        session: entity,
        binding,
        title,
        item,
        seedModelSelection: true,
        runtimeMeta,
      })
    } else {
      await seedBridgedSessionEvents(entity, title)
      if (typeof entity.append === 'function') {
        let hasSelection = false
        try {
          if (typeof entity.snapshotEvents === 'function') {
            hasSelection = entity.snapshotEvents().some((ev) => ev?.type === 'model/selection')
          }
        } catch { hasSelection = false }
        if (!hasSelection) {
          try {
            await entity.append('model/selection', { provider: defaultSel.provider, model: defaultSel.model })
          } catch { /* isolate lightweight mock */ }
        }
      }
    }
  } finally {
    seedingTitleSessionIds?.delete?.(binding.sessionId)
  }

  if (!agents || typeof agents.register !== 'function') return null

  const existingEntry = liveAgents?.get?.(binding.sessionId) ?? null
  if (existingEntry?.agent) {
    existingEntry.agent.updateBinding(binding, runtimeMeta)
    existingEntry.agent.setHostServices({ agents, approval, planMode, permissionPresets, attachments })
    eventMirror?.attachAgent?.(binding.sessionId, existingEntry.agent)
    return existingEntry.agent
  }

  // Avoid colliding with an already-registered agent in `ctx.agents`.
  let alreadyRegistered = null
  try {
    alreadyRegistered = typeof agents.get === 'function' ? agents.get(entity.id) : null
  } catch { alreadyRegistered = null }
  if (alreadyRegistered) {
    alreadyRegistered.updateBinding?.(binding, runtimeMeta)
    eventMirror?.attachAgent?.(binding.sessionId, alreadyRegistered)
    return alreadyRegistered
  }

  await ensureDshScopeLoaded()
  const agent = new FleetBridgedAgent({
    ctx,
    session: entity,
    binding,
    acp,
    herdr,
    fleetService,
    eventMirror,
    bindingStore,
    llmAdapter,
    agents,
    approval,
    planMode,
    permissionPresets,
    attachments,
    onBeforeTurn,
    runtimeMeta,
    logger,
  })

  let unregister = null
  try {
    const disposer = agents.register(agent)
    if (disposer && typeof disposer.then === 'function') {
      const resolved = await disposer
      if (typeof resolved === 'function') unregister = resolved
      else if (typeof disposer === 'function') unregister = disposer
    } else if (typeof disposer === 'function') {
      unregister = disposer
    }
  } catch (error) {
    agent.dispose()
    const msg = String(error?.stack || error?.message || error)
    logger?.warn?.('workspace-sync: failed to register FleetBridgedAgent %s: %s', entity.id, msg)
    if (reconcileStats) reconcileStats.lastRegisterError = `${entity.id}: ${String(error?.message ?? error)}`
    return null
  }

  liveAgents?.set?.(binding.sessionId, { agent, unregister })
  eventMirror?.attachAgent?.(binding.sessionId, agent)
  return agent
}

function disposeBridgedAgentEntry(sessionId, { liveAgents = null, eventMirror = null } = {}) {
  const id = String(sessionId ?? '')
  const entry = liveAgents?.get?.(id) ?? null
  if (entry) {
    liveAgents.delete(id)
    try { entry.agent?.dispose?.() } catch { /* ignore */ }
    try {
      const res = entry.unregister?.()
      if (res && typeof res.then === 'function') void res.catch(() => {})
    } catch { /* ignore */ }
  }
  eventMirror?.detachSession?.(id)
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

  if (typeof bindingStore?.load === 'function') {
    await bindingStore.load()
  }
  if (typeof bindingStore?.isCorrupt === 'function' && bindingStore.isCorrupt()) {
    return {
      ok: false,
      reason: 'binding-store-corrupt',
      corruptBackupPath: bindingStore.getCorruptBackupPath?.() ?? null,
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

    const remainingLiveIds = sessionIds.filter((sid) => !detachedOnWs.has(sid))
    const remainingRawIds = rawSessionIds.filter((sid) => !detachedOnWs.has(sid))
    const isTrackedManagedId = Boolean(wsId && managedIds.has(wsId))

    if (isProtected) continue
    // V25 R2 strict workspace deletion guard:
    // ONLY delete a workspace if ALL hold:
    //   1) in managedWorkspaceIds
    //   2) NOT in PROTECTED_WORKSPACE_NAMES
    //   3) BOTH live and raw sessionIds lists have ZERO entries (even archived native sessions prevent deletion).
    const canDelete = Boolean(
      isTrackedManagedId
      && remainingLiveIds.length === 0
      && remainingRawIds.length === 0,
    )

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
  ctx = null,
  agents = null,
  llm = null,
  llmAdapter = null,
  approval = null,
  planMode = null,
  permissionPresets = null,
  attachments = null,
  eventMirror = null,
  liveAgents = null,
  fleetService = null,
  acp = null,
  herdr = null,
  seedModelSelection = false,
  seedingTitleSessionIds = null,
  reconcileStats = null,
  onBeforeTurn = null,
  logger = null,
  bindingStore = createBindingStore(),
  herdrBridge = true,
  now = Date.now,
  realpathSync = fs.realpathSync,
  statSync = fs.statSync,
  readFileSync = fs.readFileSync,
  home,
  env,
} = {}) {
  if (typeof bindingStore?.load === 'function') {
    await bindingStore.load()
  }
  if (typeof bindingStore?.isCorrupt === 'function' && bindingStore.isCorrupt()) {
    return {
      ok: false,
      reason: 'binding-store-corrupt',
      corruptBackupPath: bindingStore.getCorruptBackupPath?.() ?? null,
      syncedWorkspaces: 0,
      syncedSessions: 0,
      hiddenCount: 0,
      bindings: [],
      workspaces: [],
    }
  }
  const at = nowValue(typeof now === 'function' ? now() : now)
  const normalizedAcp = Array.isArray(acpSessions) ? acpSessions : []
  const visible = []
  const seen = new Set()
  const paths = pathApi(realpathSync, statSync)
  const fsExistsSync = statExists(statSync)
  const existingBindings = typeof bindingStore?.list === 'function' ? await bindingStore.list() : []
  const existingBindingById = new Map()
  for (const b of existingBindings) {
    if (b?.sessionId) existingBindingById.set(String(b.sessionId), b)
  }

  // V25 Dual-Track: reconcile ONLY processes ACP sessions (Herdr never writes to DSH).
  // ACP is additive-only (只增不删) and gated by origin ∈ {'user', 'import'}.
  // Stopped ACP processes, 80-item acp-history truncation, and active-24h / hideDormantHours
  // MUST NEVER archive or hide ACP sessions.
  const collectVisibleAcp = (items) => {
    if (prefs?.enabled === false || prefs?.syncAcp === false) return
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      const rawId = sessionRawId(item, 'acp')
      const rawPath = paneWorkspacePath(item)
      if (!rawId || !rawPath) continue
      const id = bindingSessionId('acp', rawId)
      if (seen.has(id)) continue

      const prior = existingBindingById.get(id) ?? null
      const origin = text(item.origin ?? prior?.origin, 'user').toLowerCase()
      if (!SIDEBAR_ORIGINS.has(origin)) continue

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
      if (prefs?.syncMode === 'whitelist' && !included) continue
      if (explicitlyHidden(item, 'acp', canonicalPath, projectPath, id, prefs, { home, paths })) continue

      visible.push({
        item: {
          ...item,
          origin,
          pinned: typeof item.pinned === 'boolean' ? item.pinned : (typeof prior?.pinned === 'boolean' ? prior.pinned : true),
          ...(prior?.mode ? { mode: prior.mode } : {}),
        },
        runtime: 'acp',
        rawId,
        canonicalPath,
        projectPath,
        gitRoot,
        sessionId: id,
      })
      seen.add(id)
    }
  }

  collectVisibleAcp(normalizedAcp)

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
      // Title: agent > import > first message > engine label, never over a user rename. The DSH session only hears
      // about a change (a new `session/title`), so a stable title costs nothing per reconcile.
      const prior = existingBindingById.get(entry.sessionId) ?? null
      const titleDecision = resolveBindingTitle(prior, entry.item, projectPath)
      if (titleDecision.changed && titleDecision.hadPrior && entity && typeof eventMirror?.applySessionTitle === 'function') {
        await eventMirror.applySessionTitle(entry.sessionId, {
          title: titleDecision.candidate.title,
          source: titleDecision.candidate.source,
          session: entity,
          binding: prior,
        })
      }
      const savedBinding = await bindingStore.set(bindingFor(entry.item, entry.runtime, {
        projectPath,
        projectTitle,
        canonicalPath: entry.canonicalPath,
        isWorktree: entry.gitRoot.isWorktree,
        worktreePath: entry.gitRoot.worktreePath,
        worktreeName: entry.gitRoot.worktreeName,
      }, workspace, entry.sessionId, at, titleDecision))
      await ensureBridgedRuntimeForSession({
        entity,
        binding: savedBinding,
        title: savedBinding?.title || sessionTitle,
        item: entry.item,
        ctx,
        agents,
        llm,
        llmAdapter,
        approval,
        planMode,
        permissionPresets,
        attachments,
        eventMirror,
        liveAgents,
        fleetService,
        acp,
        herdr,
        bindingStore,
        seedModelSelection,
        seedingTitleSessionIds,
        reconcileStats,
        onBeforeTurn,
        logger,
      })
      bindings.push(savedBinding)
    }
  }

  // V25 R1: ACP reconcile is strictly additive-only (只增不删).
  // Stopped ACP processes, 80-item acp-history truncation, and active-24h / hideDormantHours
  // MUST NEVER auto-archive or hide ACP sessions. Only explicit user hide prefs hide an ACP binding.
  // Herdr bindings are never mutated by reconcile (handled exclusively by v25-herdr-purge).
  let hiddenCount = 0
  const priorBindings = await bindingStore.list()
  const toHide = priorBindings.filter((prior) => {
    if (!prior?.sessionId || seen.has(prior.sessionId) || prior.hidden === true) return false
    if (prior.runtime !== 'acp') return false
    return explicitlyHidden(
      prior,
      'acp',
      prior.cwd || prior.workspacePath || '',
      prior.workspacePath || prior.cwd || '',
      prior.sessionId,
      prefs,
      { home, paths },
    )
  })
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
    disposeBridgedAgentEntry(prior.sessionId, { liveAgents, eventMirror })
    if (workspaceRegistry) {
      try { await workspaceRegistry.archiveSession?.(prior.sessionId) } catch { /* archive is optional */ }
      for (const ws of currentWorkspaces) {
        const hasSession = Array.isArray(ws?.sessionIds) && ws.sessionIds.map(String).includes(String(prior.sessionId))
        const matchesWs = hasSession || (prior.workspaceId && ws?.id === prior.workspaceId) || (prior.workspacePath && ws?.path === prior.workspacePath)
        if (matchesWs && typeof ws?.detachSession === 'function') {
          try { await ws.detachSession(prior.sessionId) } catch { /* detach is optional */ }
        }
      }
    }
  }

  return {
    ok: true,
    syncedWorkspaces: groups.size,
    syncedSessions: bindings.length,
    hiddenCount,
    bindings: bindings.filter(Boolean),
    workspaces: workspaceList,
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
  origin = 'user',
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
  fleetService = null,
  workspaceRegistry,
  sessions,
  ctx = null,
  agents = null,
  llm = null,
  llmAdapter = null,
  approval = null,
  planMode = null,
  permissionPresets = null,
  attachments = null,
  eventMirror = null,
  liveAgents = null,
  seedModelSelection = false,
  seedingTitleSessionIds = null,
  reconcileStats = null,
  onBeforeTurn = null,
  logger = null,
  bindingStore = createBindingStore(),
  home,
  env,
  realpathSync = fs.realpathSync,
  statSync = fs.statSync,
  readFileSync = fs.readFileSync,
} = {}) {
  const normalizedEngine = text(engine).toLowerCase()
  if (normalizedEngine === 'herdr') {
    return { ok: false, reason: 'herdr-zero-write', message: 'Herdr sessions do not write to DSH workspaces (V25 dual-track)' }
  }
  const runtime = normalizedEngine === 'acp' ? 'acp' : null
  if (!runtime) return { ok: false, reason: 'invalid-engine', message: 'engine must be acp' }
  const normalizedOrigin = VALID_ORIGINS.has(text(origin, 'user').toLowerCase())
    ? text(origin, 'user').toLowerCase()
    : 'user'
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
    if (typeof acp?.start !== 'function') return { ok: false, reason: 'acp-unavailable', message: 'ACP is unavailable' }
    result = await acp.start({
      ...(profileId ? { profileId } : {}),
      presetId,
      argv,
      ...(command ? { command } : {}),
      ...(args ? { args } : {}),
      ...(spawnEnv ? { env: spawnEnv } : {}),
      ...(name ? { name } : {}),
      origin: normalizedOrigin,
      cwd: canonicalPath,
      prompt,
      title,
      kind: requestedAgentKind || agentKind,
    })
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
  const effectiveAgentKind = text(result?.agentKind ?? result?.kind ?? requestedAgentKind)

  // Non-sidebar origins (e.g. origin: 'team') must NEVER enter DSH left sidebar.
  if (!SIDEBAR_ORIGINS.has(normalizedOrigin)) {
    const binding = await bindingStore.set({
      ...bindingFor({
        ...result,
        paneId: rawId,
        origin: normalizedOrigin,
        pinned: false,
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
      }, null, sessionId, Date.now()),
      hidden: true,
    })
    return { ok: true, sessionId, paneId: rawId, binding }
  }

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
    origin: normalizedOrigin,
  })
  const initialSessionTitle = sessionTitleFor({ ...result, title }, projectPath)
  await attachSession(workspace, sessionId)
  if (workspaceRegistry && typeof workspaceRegistry.unarchiveSession === 'function') {
    try { await workspaceRegistry.unarchiveSession(sessionId) } catch { /* unarchive is optional */ }
  }
  // A title the caller chose at creation is a name, not a label: protect it like a rename.
  const creationTitle = text(title, '')
    ? { title: creationTitleText(title), source: 'user' }
    : resolveBindingTitle(null, { ...result, title }, projectPath)
  const binding = await bindingStore.set(bindingFor({
    ...result,
    paneId: rawId,
    origin: normalizedOrigin,
    pinned: true,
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
  }, workspace, sessionId, Date.now(), creationTitle))
  await ensureBridgedRuntimeForSession({
    entity,
    binding,
    title: binding?.title || initialSessionTitle,
    item: result,
    ctx,
    agents,
    llm,
    llmAdapter,
    approval,
    planMode,
    permissionPresets,
    attachments,
    eventMirror,
    liveAgents,
    fleetService,
    acp,
    bindingStore,
    seedModelSelection,
    seedingTitleSessionIds,
    reconcileStats,
    onBeforeTurn,
    logger,
  })
  return { ok: true, sessionId, paneId: rawId, binding }
}

const HANDOFF_MAX_CHARS = 2000

function formatAgentDisplayForHandoff(info = {}) {
  const engine = text(info.engine ?? info.runtime, 'acp').toLowerCase()
  const kind = text(info.agentKind ?? info.kind ?? info.presetId, '').toLowerCase()
  if (engine === 'dsh-native' || kind === 'dsh-native') return { engine: 'dsh-native', kind: 'dsh', label: 'DSH 原生' }
  const preset = resolvePresetById(info.presetId ?? kind)
  if (preset) return { engine, kind: preset.kind, label: preset.name.replace(/\s*\(ACP\)\s*$/i, '') }
  if (kind.includes('claude')) return { engine, kind: 'claude', label: 'Claude Code' }
  if (kind.includes('codex')) return { engine, kind: 'codex', label: 'Codex' }
  if (kind.includes('opencode')) return { engine, kind: 'opencode', label: 'OpenCode' }
  if (kind.includes('dsh')) return { engine, kind: 'dsh', label: 'DSH ACP' }
  if (kind.includes('cursor')) return { engine, kind: 'cursor', label: 'Cursor Agent' }
  if (kind.includes('pi')) return { engine, kind: 'pi', label: 'Pi' }
  if (kind.includes('goose')) return { engine, kind: 'goose', label: 'Goose' }
  if (kind.includes('qwen')) return { engine, kind: 'qwen', label: 'Qwen Code' }
  if (kind.includes('kimi')) return { engine, kind: 'kimi', label: 'Kimi CLI' }
  if (kind.includes('copilot')) return { engine, kind: 'copilot', label: 'GitHub Copilot' }
  return { engine, kind: kind || 'acp', label: text(info.label ?? info.title, engine === 'herdr' ? 'Herdr' : 'ACP Agent') }
}

export function buildHandoffSummary({ frames = [], events = [], fromLabel = '', maxTurns = 4 } = {}) {
  const lines = []
  let turns = 0

  const frameList = Array.isArray(frames) ? frames : []
  if (frameList.length > 0) {
    const recent = frameList
      .filter((f) => f && typeof f === 'object' && (f.role === 'user' || f.role === 'assistant' || f.kind === 'text' || f.kind === 'plan'))
      .slice(-(maxTurns * 2))
    for (const f of recent) {
      const content = text(f.text ?? f.summary, '')
      if (!content) continue
      const prefix = f.role === 'user' ? 'User' : (f.kind === 'plan' ? 'Plan' : 'Assistant')
      if (f.role === 'user') turns += 1
      lines.push(`${prefix}: ${content.slice(0, 360)}`)
    }
  } else if (Array.isArray(events) && events.length > 0) {
    const recent = events
      .filter((e) => e && (e.type === 'user/message' || e.type === 'assistant/message'))
      .slice(-(maxTurns * 2))
    for (const e of recent) {
      const role = e.type === 'user/message' ? 'User' : 'Assistant'
      if (role === 'User') turns += 1
      const rawContent = e.data?.content ?? e.data?.message?.content ?? e.data?.text ?? ''
      const content = Array.isArray(rawContent)
        ? rawContent.map((b) => (typeof b === 'string' ? b : text(b?.text, ''))).filter(Boolean).join('\n')
        : text(String(rawContent ?? ''), '')
      if (!content) continue
      lines.push(`${role}: ${content.slice(0, 360)}`)
    }
  }

  if (lines.length === 0) {
    return { contextText: '', contextTurns: 0 }
  }
  const header = `[Agent Handoff Context${fromLabel ? ` from ${fromLabel}` : ''} — continue seamlessly from the prior conversation:]`
  const body = lines.join('\n').slice(0, HANDOFF_MAX_CHARS)
  return {
    contextText: `${header}\n${body}\n[End Handoff Context]`,
    contextTurns: Math.max(1, turns),
  }
}

export async function switchBridgedSessionEngine({
  sessionId,
  engine = 'acp',
  presetId = null,
  profileId = null,
  argv = null,
  agentKind = null,
  kind = null,
  cwd = null,
  workspacePath = null,
  mode = 'handoff',
  acp = null,
  herdr = null,
  fleetService = null,
  workspaceRegistry = null,
  sessions = null,
  ctx = null,
  agents = null,
  llm = null,
  llmAdapter = null,
  approval = null,
  planMode = null,
  permissionPresets = null,
  attachments = null,
  eventMirror = null,
  liveAgents = null,
  seedingTitleSessionIds = null,
  reconcileStats = null,
  onBeforeTurn = null,
  logger = null,
  bindingStore = createBindingStore(),
  home,
  env,
  realpathSync = fs.realpathSync,
  statSync = fs.statSync,
  readFileSync = fs.readFileSync,
} = {}) {
  const sid = text(sessionId)
  const normalizedTarget = text(engine).toLowerCase()
  if (normalizedTarget === 'herdr') {
    return { ok: false, reason: 'herdr-zero-write', message: 'Cannot switch DSH session engine to Herdr (V25 dual-track)' }
  }
  const targetEngine = normalizedTarget === 'acp' ? 'acp' : null
  if (!targetEngine) {
    return { ok: false, reason: 'invalid-engine', message: 'target engine must be acp' }
  }

  const existingBinding = sid && typeof bindingStore?.get === 'function'
    ? await Promise.resolve(bindingStore.get(sid))
    : null
  const fromInfo = existingBinding
    ? formatAgentDisplayForHandoff(existingBinding)
    : formatAgentDisplayForHandoff({ engine: 'dsh-native', kind: 'dsh-native', label: 'DSH 原生' })
  const canonicalPreset = presetId ? resolvePresetById(presetId) : null
  const resolvedPresetId = canonicalPreset?.id ?? text(presetId)
  const effectiveKind = text(agentKind ?? kind ?? canonicalPreset?.kind)
  const toInfo = formatAgentDisplayForHandoff({
    engine: targetEngine,
    presetId: resolvedPresetId,
    kind: effectiveKind,
  })

  // Extract handoff context from current session if mode === 'handoff'
  let handoffSummary = { contextText: '', contextTurns: 0 }
  if (mode !== 'fresh') {
    let sourceFrames = []
    let sourceEvents = []
    if (existingBinding?.runtime === 'acp' && existingBinding?.paneId && typeof acp?.getSessionFrames === 'function') {
      try {
        sourceFrames = await Promise.resolve(acp.getSessionFrames(existingBinding.paneId, { limit: 40 }))
      } catch { sourceFrames = [] }
    }
    if (sourceFrames.length === 0 && sid && typeof sessions?.get === 'function') {
      try {
        const entity = await Promise.resolve(sessions.get(sid))
        if (entity && typeof entity.listEvents === 'function') {
          sourceEvents = await Promise.resolve(entity.listEvents())
        } else if (Array.isArray(entity?.events)) {
          sourceEvents = entity.events
        }
      } catch { sourceEvents = [] }
    }
    handoffSummary = buildHandoffSummary({
      frames: sourceFrames,
      events: sourceEvents,
      fromLabel: fromInfo.label,
    })
  }

  const targetCwd = text(cwd) || text(workspacePath) || text(existingBinding?.cwd) || text(existingBinding?.workspacePath) || ''
  const at = Date.now()
  const handoffMeta = {
    from: fromInfo,
    to: toInfo,
    contextTurns: handoffSummary.contextTurns,
    mode: mode === 'fresh' ? 'fresh' : 'handoff',
    at,
  }

  // Case 1: Fresh mode OR switching from a non-bridged session -> spawn a new bridged session with optional handoff context
  if (!existingBinding || mode === 'fresh') {
    const spawned = await createBridgedSession({
      engine: targetEngine,
      workspacePath: targetCwd,
      cwd: targetCwd,
      agentKind: effectiveKind || undefined,
      presetId: resolvedPresetId || undefined,
      profileId: profileId || undefined,
      argv: Array.isArray(argv) ? argv : undefined,
      acp,
      herdr,
      fleetService,
      workspaceRegistry,
      sessions,
      ctx,
      agents,
      llm,
      llmAdapter,
      approval,
      planMode,
      permissionPresets,
      attachments,
      eventMirror,
      liveAgents,
      seedingTitleSessionIds,
      reconcileStats,
      onBeforeTurn,
      logger,
      bindingStore,
      home,
      env,
      realpathSync,
      statSync,
      readFileSync,
    })
    if (!spawned?.ok) return spawned
    if (handoffSummary.contextText || mode !== 'fresh') {
      const updated = await bindingStore.update?.(spawned.sessionId, {
        pendingHandoffContext: handoffSummary.contextText || null,
        lastHandoff: handoffMeta,
        updatedAt: at,
      })
      const liveEntry = liveAgents?.get?.(spawned.sessionId)
      if (liveEntry?.agent && updated) {
        liveEntry.agent.updateBinding(updated)
      }
      if (targetEngine === 'acp' && spawned.paneId) {
        try {
          appendAcpFrame(spawned.paneId, {
            id: `handoff-${at}`,
            kind: 'handoff',
            type: 'handoff',
            from: fromInfo,
            to: toInfo,
            contextTurns: handoffSummary.contextTurns,
            text: `${fromInfo.label} 切换至 ${toInfo.label}`,
            at,
          }, acp?.historyDir ? { historyDir: acp.historyDir } : undefined)
        } catch { /* best-effort handoff frame */ }
      }
      return { ...spawned, switched: true, handoff: handoffMeta, binding: updated ?? spawned.binding }
    }
    return { ...spawned, switched: true, handoff: handoffMeta }
  }

  // Case 2: In-place switch within an existing bridged session (preserves sessionId!)
  if (targetEngine !== 'acp' || typeof acp?.start !== 'function') {
    return { ok: false, reason: 'acp-unavailable', message: 'ACP is unavailable for in-session engine switch' }
  }

  let started
  try {
    started = await acp.start({
      ...(profileId ? { profileId } : {}),
      ...(resolvedPresetId ? { presetId: resolvedPresetId } : {}),
      ...(Array.isArray(argv) ? { argv } : {}),
      cwd: targetCwd || process.cwd(),
      kind: effectiveKind || undefined,
      title: existingBinding.title,
    })
  } catch (error) {
    return {
      ok: false,
      reason: text(error?.reason ?? error?.code, 'acp-switch-failed'),
      message: String(error?.message ?? error),
    }
  }
  if (started && started.ok === false) {
    return {
      ok: false,
      reason: text(started.reason ?? started.error, 'acp-switch-failed'),
      message: text(started.message, String(started.error ?? 'Failed to switch ACP engine')),
    }
  }

  const newPaneId = sessionRawId(started ?? {}, 'acp') || text(started?.id, `acp-${at}`)
  const nextAgentKind = text(started?.agent?.kind ?? started?.agentKind ?? started?.kind ?? effectiveKind, toInfo.kind)
  const nextPatch = {
    runtime: 'acp',
    engine: 'acp',
    paneId: newPaneId,
    presetId: resolvedPresetId || existingBinding.presetId || null,
    agentKind: nextAgentKind,
    running: true,
    status: 'idle',
    pendingHandoffContext: handoffSummary.contextText || null,
    lastHandoff: handoffMeta,
    updatedAt: at,
  }
  const updatedBinding = (await bindingStore.update?.(sid, nextPatch)) ?? { ...existingBinding, ...nextPatch }
  const liveEntry = liveAgents?.get?.(sid)
  if (liveEntry?.agent) {
    liveEntry.agent.updateBinding(updatedBinding, started?.runtime ?? null)
  }

  // Record handoff divider frame into ACP history
  try {
    appendAcpFrame(newPaneId, {
      id: `handoff-${at}`,
      kind: 'handoff',
      type: 'handoff',
      from: fromInfo,
      to: toInfo,
      contextTurns: handoffSummary.contextTurns,
      text: `${fromInfo.label} 切换至 ${toInfo.label}`,
      at,
    }, acp?.historyDir ? { historyDir: acp.historyDir } : undefined)
  } catch { /* best-effort handoff frame */ }

  // Update DSH model selection to reflect new provider route
  const nextProviderRoute = resolveFleetProviderRoute(updatedBinding)
  const nextDefaultModel = resolveDefaultModelForBinding(updatedBinding, started?.runtime ?? null)
  llmAdapter?.noteActiveModel?.(nextProviderRoute, nextDefaultModel.model)

  return {
    ok: true,
    switched: true,
    inPlace: true,
    sessionId: sid,
    paneId: newPaneId,
    binding: updatedBinding,
    handoff: handoffMeta,
  }
}

export function computeReconcileSignature(_panes = [], acpSessions = [], prefs = {}, hostAttached = false) {
  const acpParts = (Array.isArray(acpSessions) ? acpSessions : []).map((session) => {
    if (!session || typeof session !== 'object') return ''
    const id = sessionRawId(session, 'acp')
    const status = text(session.status, 'idle')
    const running = session.running === false ? '0' : '1'
    const cwd = paneWorkspacePath(session)
    const title = text(session.title ?? session.agent?.display ?? session.agent?.name, '')
    const kind = text(session.agentKind ?? session.agent?.kind ?? session.kind, '')
    const origin = text(session.origin, 'user')
    const activity = session.lastActivityAt ?? session.updatedAt ?? ''
    return `${id}\x1f${status}\x1f${running}\x1f${cwd}\x1f${title}\x1f${kind}\x1f${origin}\x1f${activity}`
  })
  let prefsJson = '{}'
  try {
    prefsJson = JSON.stringify(prefs ?? {})
  } catch {
    prefsJson = '{}'
  }
  return `${hostAttached ? '1' : '0'}|a:${acpParts.join('\x1e')}|c:${prefsJson}`
}

export function attachDshWorkspaceSync(ctx, deps = {}) {
  const bindingStore = deps.bindingStore ?? createBindingStore({ bindingsPath: deps.bindingsPath, env: deps.env, home: deps.home })
  const cacheHub = deps.cacheHub && typeof deps.cacheHub.get === 'function' ? deps.cacheHub : null
  const fleetService = deps.fleetService ?? null
  const migrationJournalPath = text(deps.migrationJournalPath) || defaultMigrationJournalPath({ env: deps.env, home: deps.home })
  let host = {
    workspaceRegistry: deps.workspaceRegistry ?? null,
    sessions: deps.sessions ?? null,
    sessionQuery: deps.sessionQuery ?? null,
    agents: deps.agents ?? null,
    llm: deps.llm ?? null,
    approval: deps.approval ?? null,
    planMode: deps.planMode ?? null,
    permissionPresets: deps.permissionPresets ?? null,
    attachments: deps.attachments ?? null,
  }
  const liveAgents = new Map()
  const seedingTitleSessionIds = new Set()
  const llmAdapter = deps.llmAdapter ?? new FleetBridgeLlmAdapter({ ctx })
  let llmRegistration = null
  const eventMirror = deps.eventMirror ?? new SessionEventMirror({
    ctx,
    sessions: host.sessions,
    agents: host.agents,
    bindingStore,
    acp: deps.acp ?? null,
    ...(deps.transcripts ? { transcripts: deps.transcripts } : {}),
    home: deps.home,
    historyDir: deps.historyDir ?? deps.acp?.historyDir ?? null,
    logger: deps.logger,
  })
  const unsubscribers = []

  const ensureLlmRegistered = (llmService) => {
    if (!llmService || llmRegistration) return
    const reg = registerFleetBridgeLlmAdapter(ctx, {
      llm: llmService,
      adapter: llmAdapter,
      logger: deps.logger,
    })
    if (reg.registeredProviders.length > 0) {
      llmRegistration = reg
    }
  }

  const syncHostServicesToAgents = () => {
    eventMirror.setHostServices({ ctx, sessions: host.sessions, agents: host.agents })
    for (const entry of liveAgents.values()) {
      entry.agent?.setHostServices?.({
        agents: host.agents,
        approval: host.approval,
        planMode: host.planMode,
        permissionPresets: host.permissionPresets,
        attachments: host.attachments,
      })
    }
  }

  const isNativeBridgeActive = () => Boolean(
    host.agents || host.llm || deps.eventMirror || deps.llmAdapter || deps.seedModelSelection,
  )

  if (host.llm) {
    ensureLlmRegistered(host.llm)
  }

  // Reverse `session/title` rename sync: DSH sidebar rename -> acp-history (ACP only; V25 dual-track).
  if (typeof ctx?.on === 'function') {
    try {
      const unsubTitle = ctx.on('session/event', (session, event) => {
        if (disposed || !session?.id || !isFleetSessionId(session.id)) return
        if (!event || event.type !== 'session/title') return
        if (seedingTitleSessionIds.has(session.id)) return
        if (event.data?.source?.kind !== 'user') return
        const newTitle = text(event.data?.title)
        if (!newTitle) return
        void (async () => {
          try {
            const binding = await bindingStore.get(session.id)
            if (!binding || binding.runtime !== 'acp' || binding.title === newTitle) return
            if (binding.paneId) {
              const historyDir = deps.historyDir ?? deps.acp?.historyDir ?? undefined
              recordAcpSession(
                { id: binding.paneId, name: newTitle, title: newTitle, cwd: binding.cwd || binding.workspacePath },
                historyDir ? { historyDir } : undefined,
              )
            }
            // A rename is the one title nothing may overwrite afterwards (see decideSessionTitle).
            await bindingStore.update(session.id, { title: newTitle, titleSource: 'user', updatedAt: Date.now() })
            const live = liveAgents.get(session.id)
            live?.agent?.updateBinding?.({ title: newTitle, titleSource: 'user' })
            eventMirror.refreshAgentBinding?.(session.id, { title: newTitle, titleSource: 'user' })
          } catch (error) {
            deps.logger?.warn?.('workspace-sync: reverse title sync failed for %s: %s', session.id, String(error?.message ?? error))
          }
        })()
      })
      if (typeof unsubTitle === 'function') unsubscribers.push(unsubTitle)
    } catch { /* optional event listener */ }
  }

  let timer = null
  let disposed = false
  let inflight = null
  let migrationInflight = null
  let lastSignature = null
  let lastSummary = null
  let lastMigrationResult = null
  let migrationReady = Promise.resolve(null)
  const reconcileStats = {
    runs: 0,
    executed: 0,
    skipped: 0,
    errors: 0,
    lastRunAt: null,
    lastDurationMs: 0,
    lastSkipped: false,
    lastRegisterError: null,
  }
  const prefsOpts = { ...(deps.prefsPath ? { prefsPath: deps.prefsPath } : {}), ...(deps.env ? { env: deps.env } : {}), ...(deps.home ? { home: deps.home } : {}) }
  const getAcp = () => typeof deps.acpSessions === 'function' ? deps.acpSessions() : deps.acpSessions ?? []
  const getPrefs = () => typeof deps.prefs === 'function' ? deps.prefs() : loadWorkspaceSyncPrefs(prefsOpts)

  const pauseTimer = () => {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }
  const startTimer = () => {
    if (disposed || timer) return
    timer = setInterval(() => { void reconcile() }, Number.isFinite(deps.intervalMs) ? Math.max(1000, deps.intervalMs) : 10_000)
    timer.unref?.()
  }

  const executeV25HerdrPurge = async (opts = {}) => {
    return await runV25HerdrPurge({
      workspaceRegistry: host.workspaceRegistry,
      sessions: host.sessions,
      bindingStore,
      eventMirror,
      releaseLiveAgent: (sid) => {
        const had = liveAgents.has(String(sid))
        disposeBridgedAgentEntry(sid, { liveAgents, eventMirror })
        return had
      },
      prefsPath: deps.prefsPath,
      bindingsPath: bindingStore.path,
      journalPath: migrationJournalPath,
      env: deps.env,
      home: deps.home,
      readFileSync: deps.readFileSync,
      deleteEmptyWorkspaces: deps.deleteEmptyWorkspaces === true,
      logger: deps.logger,
      ...opts,
    })
  }

  const reconcile = async ({ force = false } = {}) => {
    if (disposed) return { ok: false, reason: 'disposed', syncedWorkspaces: 0, syncedSessions: 0, hiddenCount: 0, bindings: [], skipped: false }
    if (migrationInflight) {
      await migrationInflight.catch(() => {})
      if (disposed) return { ok: false, reason: 'disposed', syncedWorkspaces: 0, syncedSessions: 0, hiddenCount: 0, bindings: [], skipped: false }
    }
    if (inflight) {
      if (!force) return inflight
      await inflight.catch(() => {})
    }
    inflight = Promise.all([Promise.resolve(getAcp()), Promise.resolve(getPrefs())])
      .then(async ([acpSessions, prefs]) => {
        const startedAt = Date.now()
        const hostAttached = Boolean(host.workspaceRegistry && host.sessions)
        const sig = computeReconcileSignature([], acpSessions, prefs, hostAttached)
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
        const bridgeActive = isNativeBridgeActive()
        const result = await reconcileHerdrToDshWorkspaces({
          ...deps,
          ctx,
          acpSessions,
          prefs,
          ...host,
          llmAdapter: bridgeActive ? llmAdapter : null,
          eventMirror: bridgeActive ? eventMirror : null,
          liveAgents,
          seedingTitleSessionIds,
          reconcileStats,
          bindingStore,
        })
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
    get bindingStore() { return bindingStore },
    get eventMirror() { return eventMirror },
    get llmAdapter() { return llmAdapter },
    getBridgedAgent: (sessionId) => liveAgents.get(String(sessionId))?.agent ?? null,
    listBridgedAgents: () => [...liveAgents.values()].map((entry) => entry.agent),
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
    getStats: () => ({
      ...reconcileStats,
      bridgedAgents: liveAgents.size,
      hostAgentsAttached: Boolean(host.agents),
      hostLlmAttached: Boolean(host.llm),
    }),
    stats: () => ({
      ...reconcileStats,
      bridgedAgents: liveAgents.size,
      hostAgentsAttached: Boolean(host.agents),
      hostLlmAttached: Boolean(host.llm),
    }),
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
      const bridgeActive = isNativeBridgeActive()
      const res = await createBridgedSession({
        ...deps,
        ctx,
        ...host,
        llmAdapter: bridgeActive ? llmAdapter : null,
        eventMirror: bridgeActive ? eventMirror : null,
        liveAgents,
        seedingTitleSessionIds,
        reconcileStats,
        bindingStore,
        ...opts,
      })
      lastSignature = null
      return res
    },
    switchEngine: async (opts) => {
      const bridgeActive = isNativeBridgeActive()
      const res = await switchBridgedSessionEngine({
        ...deps,
        ctx,
        ...host,
        llmAdapter: bridgeActive ? llmAdapter : null,
        eventMirror: bridgeActive ? eventMirror : null,
        liveAgents,
        seedingTitleSessionIds,
        reconcileStats,
        bindingStore,
        ...opts,
      })
      lastSignature = null
      return res
    },
    getMigrationJournalPath: () => migrationJournalPath,
    getLastMigrationResult: () => lastMigrationResult,
    get migrationReady() { return migrationReady },
    runV25HerdrPurge: async (opts = {}) => {
      if (opts?.dryRun) {
        return await executeV25HerdrPurge(opts)
      }
      pauseTimer()
      if (inflight) {
        await inflight.catch(() => {})
      }
      const run = executeV25HerdrPurge(opts)
        .then((res) => {
          lastMigrationResult = res
          lastSignature = null
          return res
        })
        .finally(() => {
          if (inflight === run) inflight = null
          startTimer()
        })
      inflight = run
      return await run
    },
    rollbackV25HerdrPurge: async (opts = {}) => {
      pauseTimer()
      if (inflight) {
        await inflight.catch(() => {})
      }
      const run = rollbackV25HerdrPurge({
        workspaceRegistry: host.workspaceRegistry,
        bindingStore,
        journalPath: migrationJournalPath,
        prefsPath: deps.prefsPath,
        env: deps.env,
        home: deps.home,
        ...opts,
      })
        .then((res) => {
          lastSignature = null
          return res
        })
        .finally(() => {
          if (inflight === run) inflight = null
          startTimer()
        })
      inflight = run
      return await run
    },
    bridgePane: async (paneId) => {
      if (disposed) {
        return { ok: false, reason: 'disposed', message: 'workspace sync is disposed' }
      }
      const cleanPaneId = text(typeof paneId === 'object' && paneId !== null ? (paneId.paneId ?? paneId.id) : paneId)
      if (!cleanPaneId) {
        return { ok: false, reason: 'invalid-pane-id', message: 'paneId 不能为空' }
      }
      if (cleanPaneId.startsWith('fleet-herdr-')) {
        return { ok: false, reason: 'herdr-zero-write', message: 'Herdr panes do not bridge into DSH workspaces (V25 dual-track)' }
      }
      const cleanAcpId = cleanPaneId.replace(/^acp:/i, '')

      const findLivePane = async () => {
        const acpCandidates = []
        try {
          const fromProvider = await Promise.resolve(deps.acp?.provider?.listPanes?.())
          if (Array.isArray(fromProvider)) acpCandidates.push(...fromProvider)
        } catch { /* ignore */ }
        try {
          const fromAcp = await Promise.resolve(deps.acp?.listPanes?.())
          if (Array.isArray(fromAcp)) acpCandidates.push(...fromAcp)
        } catch { /* ignore */ }
        try {
          const fromGetter = await Promise.resolve(getAcp())
          if (Array.isArray(fromGetter)) acpCandidates.push(...fromGetter)
        } catch { /* ignore */ }

        const matchesAcpPane = (item) => {
          if (!item || typeof item !== 'object') return false
          const itemIds = [item.paneId, item.id, item.sessionId].filter(Boolean).map(String)
          if (itemIds.includes(cleanPaneId)) return true
          if (itemIds.some((id) => id.replace(/^acp:/i, '') === cleanAcpId)) return true
          const rawId = sessionRawId(item, 'acp')
          if (rawId && bindingSessionId('acp', rawId) === cleanPaneId) return true
          return false
        }

        for (const item of acpCandidates) {
          if (matchesAcpPane(item)) return { pane: item, runtime: 'acp' }
        }

        // Check if target refers to a Herdr pane (zero-write rejection).
        const servicePanes = []
        try {
          const fromService = fleetService?.state?.()?.panes
          if (Array.isArray(fromService)) servicePanes.push(...fromService)
        } catch { /* ignore */ }
        for (const item of servicePanes) {
          if (!item || typeof item !== 'object') continue
          const itemIds = [item.paneId, item.id, item.sessionId].filter(Boolean).map(String)
          if (!itemIds.includes(cleanPaneId)) continue
          const isAcpItem = String(item?.runtime ?? item?.engine ?? '').toLowerCase() === 'acp'
            || String(item?.id ?? item?.paneId ?? '').toLowerCase().startsWith('acp:')
          return { pane: item, runtime: isAcpItem ? 'acp' : 'herdr' }
        }
        return null
      }

      const syncBindingTranscript = async (sessionId, entity, binding, pane = null) => {
        if (!eventMirror || binding?.runtime !== 'acp') return
        try {
          if (typeof eventMirror.syncAcpSession === 'function') {
            await eventMirror.syncAcpSession(sessionId, { session: entity, binding, pane })
          } else if (typeof eventMirror.syncAcpHistory === 'function') {
            await eventMirror.syncAcpHistory(sessionId, { session: entity, binding })
          }
        } catch { /* best-effort transcript sync */ }
      }

      const allBindings = await bindingStore.list()
      const existingBinding = allBindings.find((b) => {
        if (!b || b.hidden === true) return false
        const bPaneId = text(b.paneId)
        const bSessionId = text(b.sessionId)
        if (bPaneId === cleanPaneId || bSessionId === cleanPaneId) return true
        if (b.runtime === 'acp' && bPaneId && bPaneId.replace(/^acp:/i, '') === cleanAcpId) return true
        if (b.runtime === 'acp' && bSessionId === bindingSessionId('acp', cleanPaneId)) return true
        return false
      }) ?? null

      if (existingBinding) {
        if (existingBinding.runtime !== 'acp') {
          return { ok: false, reason: 'herdr-zero-write', message: 'Herdr panes do not bridge into DSH workspaces (V25 dual-track)' }
        }
        const liveHit = await findLivePane()
        const entity = host.sessions
          ? await ensureSession(host.sessions, existingBinding.sessionId, existingBinding.workspacePath || existingBinding.cwd || process.cwd())
          : null
        await syncBindingTranscript(existingBinding.sessionId, entity, existingBinding, liveHit?.pane ?? null)
        return { ok: true, sessionId: existingBinding.sessionId, binding: existingBinding, alreadyBridged: true }
      }

      const liveHit = await findLivePane()
      if (!liveHit?.pane) {
        return { ok: false, reason: 'pane-not-found', message: '未找到对应运行中的会话面板' }
      }
      const { pane, runtime } = liveHit
      if (runtime !== 'acp') {
        return { ok: false, reason: 'herdr-zero-write', message: 'Herdr panes do not bridge into DSH workspaces (V25 dual-track)' }
      }
      const rawId = sessionRawId(pane, 'acp') || cleanPaneId
      const sessionId = bindingSessionId('acp', rawId)
      const paths = pathApi(deps.realpathSync ?? fs.realpathSync, deps.statSync ?? fs.statSync)
      const rawPath = paneWorkspacePath(pane)
      const expanded = rawPath ? expandTilde(rawPath, { home: deps.home }) : ''
      const canonicalPath = (expanded ? paths.canonical(expanded) : null)
        || (expanded && path.isAbsolute(expanded) ? path.resolve(expanded) : null)
        || paths.canonical(process.cwd())
        || process.cwd()
      const gitRoot = resolveGitProjectRoot(canonicalPath, {
        home: deps.home,
        fsStatSync: deps.statSync ?? fs.statSync,
        fsReadFileSync: deps.readFileSync ?? fs.readFileSync,
        fsRealpathSync: deps.realpathSync ?? fs.realpathSync,
      })
      const projectPath = paths.canonical(gitRoot.projectPath) || canonicalPath
      const projectTitle = (gitRoot.isWorktree || projectPath !== canonicalPath)
        ? (text(gitRoot.projectTitle) || path.basename(projectPath) || projectPath)
        : workspaceTitleFor(pane, projectPath)

      let existedBefore = false
      if (host.workspaceRegistry && typeof host.workspaceRegistry.list === 'function') {
        try {
          const existingWs = await host.workspaceRegistry.list()
          existedBefore = Array.isArray(existingWs) && existingWs.some((ws) => String(ws?.path ?? '') === projectPath)
        } catch { existedBefore = false }
      }

      let workspace = null
      try {
        workspace = await host.workspaceRegistry?.create?.(projectPath, projectTitle)
      } catch { workspace = null }
      if (workspace && !existedBefore && !isProtectedWorkspace(workspace, { home: deps.home, env: deps.env })) {
        await bindingStore.trackManagedWorkspace?.({ id: workspace.id, path: workspace.path || projectPath })
      }

      const entity = await ensureSession(host.sessions, sessionId, projectPath, {
        originalCwd: canonicalPath,
        fleetBridge: true,
        engine: 'acp',
        paneId: rawId,
      })
      const sessionTitle = sessionTitleFor(pane, projectPath)
      await attachSession(workspace, sessionId)
      if (host.workspaceRegistry && typeof host.workspaceRegistry.unarchiveSession === 'function') {
        try { await host.workspaceRegistry.unarchiveSession(sessionId) } catch { /* unarchive is optional */ }
      }

      const at = Date.now()
      const savedBinding = await bindingStore.set(bindingFor(pane, 'acp', {
        projectPath,
        projectTitle,
        canonicalPath,
        isWorktree: gitRoot.isWorktree,
        worktreePath: gitRoot.worktreePath,
        worktreeName: gitRoot.worktreeName,
      }, workspace, sessionId, at, resolveBindingTitle(null, pane, projectPath)))

      const bridgeActive = isNativeBridgeActive()
      await ensureBridgedRuntimeForSession({
        entity,
        binding: savedBinding,
        title: savedBinding?.title || sessionTitle,
        item: pane,
        ctx,
        ...host,
        llmAdapter: bridgeActive ? llmAdapter : null,
        eventMirror,
        liveAgents,
        fleetService,
        acp: deps.acp,
        bindingStore,
        seedModelSelection: deps.seedModelSelection,
        seedingTitleSessionIds,
        reconcileStats,
        onBeforeTurn: deps.onBeforeTurn,
        logger: deps.logger,
      })

      if (!entity || typeof eventMirror?.ensureSessionMirrored !== 'function') {
        await syncBindingTranscript(sessionId, entity, savedBinding, pane)
      }
      lastSignature = null
      return { ok: true, sessionId, binding: savedBinding, alreadyBridged: false }
    },
    dispose() {
      disposed = true
      pauseTimer()
      for (const sid of [...liveAgents.keys()]) {
        disposeBridgedAgentEntry(sid, { liveAgents, eventMirror })
      }
      try { eventMirror.dispose?.() } catch { /* ignore */ }
      try { llmRegistration?.dispose?.() } catch { /* ignore */ }
      llmRegistration = null
      for (const unsub of unsubscribers.splice(0)) {
        try { unsub() } catch { /* ignore */ }
      }
    },
  }
  const safeScopeProp = (scope, key) => {
    if (!scope || typeof scope !== 'object') return null
    try { return scope[key] ?? null } catch { return null }
  }
  const attach = (scope) => {
    const wsReg = safeScopeProp(scope, 'workspaceRegistry')
    const sessSvc = safeScopeProp(scope, 'sessions')
    const querySvc = safeScopeProp(scope, 'sessionQuery')
    const agentsSvc = safeScopeProp(scope, 'agents')
    const llmSvc = safeScopeProp(scope, 'llm')
    const approvalSvc = safeScopeProp(scope, 'approval')
    const planModeSvc = safeScopeProp(scope, 'planMode')
    const permPresetsSvc = safeScopeProp(scope, 'permissionPresets')
    const attachSvc = safeScopeProp(scope, 'attachments')
    if (wsReg) host.workspaceRegistry = wsReg
    if (sessSvc) host.sessions = sessSvc
    if (querySvc) host.sessionQuery = querySvc
    if (agentsSvc) host.agents = agentsSvc
    if (llmSvc) {
      host.llm = llmSvc
      ensureLlmRegistered(llmSvc)
    }
    if (approvalSvc) host.approval = approvalSvc
    if (planModeSvc) host.planMode = planModeSvc
    if (permPresetsSvc) host.permissionPresets = permPresetsSvc
    if (attachSvc) host.attachments = attachSvc
    syncHostServicesToAgents()

    // V25 R2: Trigger explicit idempotent `v25-herdr-purge` BEFORE the first `reconcile()`,
    // holding the `inflight` lock and pausing the periodic timer.
    pauseTimer()
    const runBootMigration = async () => {
      if (disposed) return null
      if (host.workspaceRegistry && host.sessions && deps.runMigration !== false) {
        try {
          lastMigrationResult = await executeV25HerdrPurge()
        } catch (error) {
          deps.logger?.warn?.('workspace-sync: v25-herdr-purge failed: %s', String(error?.message ?? error))
          lastMigrationResult = { ok: false, reason: 'migration-error', message: String(error?.message ?? error) }
        }
      }
      return lastMigrationResult
    }
    const bootPromise = runBootMigration()
      .finally(() => {
        if (migrationInflight === bootPromise) migrationInflight = null
        if (!disposed) {
          startTimer()
          if (deps.autoStart !== false) void reconcile()
        }
      })
    migrationInflight = bootPromise
    migrationReady = bootPromise

    return () => {
      host = {
        workspaceRegistry: null,
        sessions: null,
        sessionQuery: null,
        agents: null,
        llm: null,
        approval: null,
        planMode: null,
        permissionPresets: null,
        attachments: null,
      }
      controller.dispose()
    }
  }
  const injectOptional = (serviceName, onAttach, onDetach) => {
    try {
      ctx.inject([serviceName], (scope) => {
        if (scope?.[serviceName]) {
          onAttach(scope[serviceName])
        }
        return () => { onDetach() }
      })
    } catch { /* optional host service */ }
  }
  try {
    if (typeof ctx?.inject === 'function') {
      ctx.inject(['workspaceRegistry', 'sessions'], attach)
      injectOptional('sessionQuery', (svc) => {
        host.sessionQuery = svc
      }, () => { host.sessionQuery = null })
      injectOptional('agents', (svc) => {
        host.agents = svc
        syncHostServicesToAgents()
        lastSignature = null
        if (!disposed && deps.autoStart !== false && host.workspaceRegistry && host.sessions) {
          void reconcile({ force: true })
        }
      }, () => {
        host.agents = null
        for (const sid of [...liveAgents.keys()]) {
          disposeBridgedAgentEntry(sid, { liveAgents, eventMirror })
        }
        syncHostServicesToAgents()
      })
      injectOptional('llm', (svc) => {
        host.llm = svc
        ensureLlmRegistered(svc)
      }, () => {
        host.llm = null
        try { llmRegistration?.dispose?.() } catch { /* ignore */ }
        llmRegistration = null
      })
      injectOptional('approval', (svc) => {
        host.approval = svc
        syncHostServicesToAgents()
      }, () => {
        host.approval = null
        syncHostServicesToAgents()
      })
      injectOptional('planMode', (svc) => {
        host.planMode = svc
        syncHostServicesToAgents()
      }, () => {
        host.planMode = null
        syncHostServicesToAgents()
      })
      injectOptional('permissionPresets', (svc) => {
        host.permissionPresets = svc
        syncHostServicesToAgents()
      }, () => {
        host.permissionPresets = null
        syncHostServicesToAgents()
      })
      injectOptional('attachments', (svc) => {
        host.attachments = svc
        syncHostServicesToAgents()
      }, () => {
        host.attachments = null
        syncHostServicesToAgents()
      })
    } else {
      attach(host)
    }
  } catch { /* a pure test host may not provide DSH injection */
    attach(host)
  }
  return controller
}

export { DEFAULT_BINDINGS_PATH }
