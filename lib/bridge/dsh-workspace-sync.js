import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { homedir } from 'node:os'
import { hideWorkspaceSyncItem, loadWorkspaceSyncPrefs, shouldShowPaneInWorkspace, unhideWorkspaceSyncItem } from '../fleet/workspace-sync-prefs.js'

const DEFAULT_BINDINGS_PATH = path.join(homedir(), '.dsh', 'fleet', 'session-bindings.json')
const SAFE_ID_RE = /[^A-Za-z0-9_-]/g
const MAX_ID_LENGTH = 64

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

export function bindingSessionId(runtime, rawId) {
  const prefix = runtime === 'acp' ? 'fleet-acp-' : 'fleet-herdr-'
  const raw = safePart(rawId)
  const candidate = prefix + raw
  if (candidate.length <= MAX_ID_LENGTH) return candidate
  const digest = crypto.createHash('sha256').update(`${runtime}:${String(rawId ?? '')}`).digest('hex').slice(0, 12)
  return (prefix + raw.slice(0, MAX_ID_LENGTH - prefix.length - digest.length - 1) + '-' + digest).slice(0, MAX_ID_LENGTH)
}

function clone(value) {
  return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value
}

export function createBindingStore({ bindingsPath = DEFAULT_BINDINGS_PATH } = {}) {
  const file = String(bindingsPath)
  let loaded = false
  let values = {}
  let writeQueue = Promise.resolve()

  const read = async () => {
    if (loaded) return values
    loaded = true
    try {
      const parsed = JSON.parse(await fsp.readFile(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) values = parsed.bindings && typeof parsed.bindings === 'object' ? parsed.bindings : parsed
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.name !== 'SyntaxError') throw error
    }
    return values
  }

  const persist = async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    const payload = JSON.stringify(values, null, 2) + '\n'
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
  return text(runtime === 'acp' ? (item?.sessionId ?? item?.id ?? item?.paneId) : (item?.paneId ?? item?.id ?? item?.sessionId))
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

function projectKey(item, canonicalPath) {
  return text(item?.workspaceId ?? item?.workspaceKey ?? item?.workspace?.id, canonicalPath)
}

function explicitlyHidden(item, runtime, canonicalPath, sessionId, prefs = {}) {
  const hiddenSessions = Array.isArray(prefs?.hiddenSessions) ? prefs.hiddenSessions.map(String) : []
  const hiddenWorkspaces = Array.isArray(prefs?.hiddenWorkspaces) ? prefs.hiddenWorkspaces.map(String) : []
  const sessionKeys = [sessionId, sessionRawId(item, runtime), item?.id, item?.paneId].filter(Boolean).map(String)
  const workspaceKeys = [canonicalPath, paneWorkspacePath(item), item?.workspaceId, item?.workspaceKey, item?.workspaceLabel, item?.workspace?.id].filter(Boolean).map(String)
  return sessionKeys.some((key) => hiddenSessions.includes(key)) || workspaceKeys.some((key) => hiddenWorkspaces.includes(key))
}

function bindingFor(item, runtime, canonicalPath, workspace, sessionId, at) {
  const status = text(item?.status, 'idle')
  return {
    sessionId,
    runtime,
    paneId: text(item?.paneId ?? item?.id, ''),
    tabId: text(item?.tabId, ''),
    workspaceId: text(workspace?.id ?? item?.workspaceId, projectKey(item, canonicalPath)),
    workspacePath: canonicalPath,
    workspaceTitle: workspaceTitleFor(item, canonicalPath),
    agentKind: text(item?.agentKind ?? item?.agent?.kind ?? item?.kind, runtime),
    title: sessionTitleFor(item, canonicalPath),
    status,
    branch: item?.branch ?? null,
    worktree: item?.worktree ?? null,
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

async function ensureSession(sessions, sessionId, canonicalPath) {
  if (!sessions) return null
  let entity = await maybeCall(sessions, 'get', sessionId)
  if (!entity) {
    try { entity = await maybeCall(sessions, 'create', sessionId, { meta: { cwd: canonicalPath } }) } catch {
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
  try {
    if (seq === 0) {
      await entity.append('turn/start', { turn: 0 })
      await entity.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
      if (title) await entity.append('session/title', { title: String(title).slice(0, 120), messageSeqs: [], source: { kind: 'user' } })
    }
  } catch { /* host schema differences or lightweight mocks are isolated */ }
}

function pathApi(realpathSync, statSync) {
  return {
    canonical(value) {
      if (!path.isAbsolute(value)) return null
      try {
        const info = statSync(value)
        if (!info?.isDirectory?.()) return null
        return realpathSync(value)
      } catch { return null }
    },
  }
}

export async function reconcileHerdrToDshWorkspaces({
  panes = [], acpSessions = [], prefs = {}, workspaceRegistry, sessions, bindingStore = createBindingStore(), now = Date.now,
  realpathSync = fs.realpathSync, statSync = fs.statSync,
} = {}) {
  const at = nowValue(typeof now === 'function' ? now() : now)
  const normalizedPanes = Array.isArray(panes) ? panes : []
  const normalizedAcp = Array.isArray(acpSessions) ? acpSessions : []
  const visible = []
  const seen = new Set()
  const paths = pathApi(realpathSync, statSync)
  for (const pane of normalizedPanes) {
    const rawId = sessionRawId(pane, 'herdr')
    const canonicalPath = paths.canonical(paneWorkspacePath(pane))
    if (!rawId || !canonicalPath) continue
    const id = bindingSessionId('herdr', rawId)
    if (!pane || isRemotePane(pane) || explicitlyHidden(pane, 'herdr', canonicalPath, id, prefs) || !shouldShowPaneInWorkspace({ ...pane, workspacePath: canonicalPath, engine: 'herdr' }, prefs, at)) continue
    visible.push({ item: pane, runtime: 'herdr', rawId, canonicalPath, sessionId: id })
    seen.add(id)
  }
  for (const session of normalizedAcp) {
    const rawId = sessionRawId(session, 'acp')
    const canonicalPath = paths.canonical(paneWorkspacePath(session))
    if (!rawId || !canonicalPath) continue
    const id = bindingSessionId('acp', rawId)
    if (!session || explicitlyHidden(session, 'acp', canonicalPath, id, prefs) || !shouldShowPaneInWorkspace({ ...session, workspacePath: canonicalPath, engine: 'acp' }, prefs, at)) continue
    visible.push({ item: session, runtime: 'acp', rawId, canonicalPath, sessionId: id })
    seen.add(id)
  }

  const groups = new Map()
  for (const item of visible) {
    const group = groups.get(item.canonicalPath) ?? []
    group.push(item)
    groups.set(item.canonicalPath, group)
  }
  const bindings = []
  const workspaceList = []
  for (const [canonicalPath, items] of groups) {
    const projectTitle = titleFor(items[0].item, canonicalPath)
    let workspace = null
    if (workspaceRegistry && typeof workspaceRegistry.create === 'function') {
      try {
        workspace = await workspaceRegistry.create(canonicalPath, projectTitle)
        if (workspace && typeof workspace.setTitle === 'function' && workspace.title === 'Users' && projectTitle !== 'Users') {
          await workspace.setTitle(projectTitle).catch(() => {})
        }
      } catch { workspace = null }
    }
    if (workspace) workspaceList.push(workspace)
    for (const entry of items) {
      const entity = await ensureSession(sessions, entry.sessionId, canonicalPath)
      const sessionTitle = sessionTitleFor(entry.item, canonicalPath)
      await seedBridgedSessionEvents(entity, sessionTitle)
      await attachSession(workspace, entry.sessionId)
      if (workspaceRegistry && typeof workspaceRegistry.unarchiveSession === 'function') {
        try { await workspaceRegistry.unarchiveSession(entry.sessionId) } catch { /* unarchive is optional */ }
      }
      bindings.push(await bindingStore.set(bindingFor(entry.item, entry.runtime, canonicalPath, workspace, entry.sessionId, at)))
    }
  }

  let hiddenCount = 0
  for (const prior of await bindingStore.list()) {
    if (!prior?.sessionId || seen.has(prior.sessionId) || prior.hidden === true) continue
    hiddenCount += 1
    await bindingStore.update(prior.sessionId, { hidden: true, updatedAt: at })
    if (workspaceRegistry) {
      try { await workspaceRegistry.archiveSession?.(prior.sessionId) } catch { /* archive is optional */ }
    }
  }
  return { ok: true, syncedWorkspaces: groups.size, syncedSessions: bindings.length, hiddenCount, bindings: bindings.filter(Boolean), workspaces: workspaceList }
}

export async function createBridgedSession({
  engine, workspacePath, agentKind, presetId, argv, prompt, title, acp, herdr, workspaceRegistry, sessions, bindingStore = createBindingStore(),
} = {}) {
  const canonicalPath = pathApi(fs.realpathSync, fs.statSync).canonical(String(workspacePath ?? ''))
  if (!canonicalPath) return { ok: false, reason: 'invalid-workspace', message: 'workspacePath must be an existing absolute directory' }
  const runtime = engine === 'acp' ? 'acp' : engine === 'herdr' ? 'herdr' : null
  if (!runtime) return { ok: false, reason: 'invalid-engine', message: 'engine must be acp or herdr' }
  let result
  if (runtime === 'acp') {
    if (typeof acp?.start !== 'function') return { ok: false, reason: 'acp-unavailable', message: 'ACP is unavailable' }
    result = await acp.start({ presetId, argv, cwd: canonicalPath, prompt, title, kind: agentKind })
  } else {
    if (typeof herdr?.start === 'function') result = await herdr.start({ cwd: canonicalPath, workspacePath: canonicalPath, agentKind, prompt, title })
    else if (typeof herdr?.register === 'function') result = await herdr.register({ cwd: canonicalPath, workspacePath: canonicalPath, agentKind, prompt, title })
    else if (herdr?.pane) result = herdr.pane
    else return { ok: false, reason: 'herdr-unavailable', message: 'Herdr bridge is unavailable' }
  }
  const rawId = sessionRawId(result ?? {}, runtime) || text(result?.rawId, `${runtime}-${Date.now()}`)
  const sessionId = bindingSessionId(runtime, rawId)
  let workspace = null
  try { workspace = await workspaceRegistry?.create?.(canonicalPath, titleFor(result, canonicalPath)) } catch { /* binding store still records the launch */ }
  const entity = await ensureSession(sessions, sessionId, canonicalPath)
  await seedBridgedSessionEvents(entity, sessionTitleFor({ ...result, title }, canonicalPath))
  await attachSession(workspace, sessionId)
  if (workspaceRegistry && typeof workspaceRegistry.unarchiveSession === 'function') {
    try { await workspaceRegistry.unarchiveSession(sessionId) } catch { /* unarchive is optional */ }
  }
  const binding = await bindingStore.set(bindingFor({ ...result, paneId: rawId, agentKind, title }, runtime, canonicalPath, workspace, sessionId, Date.now()))
  return { ok: true, sessionId, binding }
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
    const cwd = paneWorkspacePath(session)
    const title = text(session.title ?? session.agent?.display ?? session.agent?.name, '')
    const kind = text(session.agentKind ?? session.agent?.kind ?? session.kind, '')
    const activity = session.lastActivityAt ?? session.updatedAt ?? ''
    return `${id}\x1f${status}\x1f${cwd}\x1f${title}\x1f${kind}\x1f${activity}`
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
  const bindingStore = deps.bindingStore ?? createBindingStore({ bindingsPath: deps.bindingsPath })
  const cacheHub = deps.cacheHub && typeof deps.cacheHub.get === 'function' ? deps.cacheHub : null
  let host = { workspaceRegistry: deps.workspaceRegistry ?? null, sessions: deps.sessions ?? null }
  let timer = null
  let disposed = false
  let inflight = null
  let lastSignature = null
  let lastSummary = null
  const reconcileStats = {
    runs: 0,
    executed: 0,
    skipped: 0,
    errors: 0,
    lastRunAt: null,
    lastDurationMs: 0,
    lastSkipped: false,
  }
  const getPanes = () => typeof deps.panes === 'function' ? deps.panes() : deps.panes ?? []
  const getAcp = () => typeof deps.acpSessions === 'function' ? deps.acpSessions() : deps.acpSessions ?? []
  const getPrefs = () => typeof deps.prefs === 'function' ? deps.prefs() : loadWorkspaceSyncPrefs({ prefsPath: deps.prefsPath })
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
    hideItem: async (item) => { const prefs = await hideWorkspaceSyncItem(item, { prefsPath: deps.prefsPath }); void reconcile({ force: true }); return prefs },
    unhideItem: async (item) => { const prefs = await unhideWorkspaceSyncItem(item, { prefsPath: deps.prefsPath }); void reconcile({ force: true }); return prefs },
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
    if (!timer) { timer = setInterval(() => { void reconcile() }, Number.isFinite(deps.intervalMs) ? Math.max(1000, deps.intervalMs) : 10_000); timer.unref?.() }
    if (deps.autoStart !== false) void reconcile()
    return () => { host = { workspaceRegistry: null, sessions: null }; controller.dispose() }
  }
  try {
    if (typeof ctx?.inject === 'function') ctx.inject(['workspaceRegistry', 'sessions'], attach)
    else attach(host)
  } catch { /* a pure test host may not provide DSH injection */
    attach(host)
  }
  return controller
}

export { DEFAULT_BINDINGS_PATH }
