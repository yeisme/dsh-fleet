import os from 'node:os'
import path from 'node:path'
import { defineRoute } from '../router.js'
import { ApiError } from '../errors.js'
import { createHandoffEngine } from '../../fleet/handoff-engine.js'
import {
  batchUpdateWorkspaceSync,
  deleteSyncTag,
  hideWorkspaceSyncItem,
  loadWorkspaceSyncPrefs,
  resolveEffectiveTags,
  saveWorkspaceSyncPrefs,
  unhideWorkspaceSyncItem,
  updateSessionMeta,
  updateWorkspaceMeta,
  upsertSyncTag,
} from '../../fleet/workspace-sync-prefs.js'

export const domain = 'workspace-sync'
const objectBody = (value) => value && typeof value === 'object' && !Array.isArray(value)
const options = (deps) => deps?.prefsPath ? { prefsPath: deps.prefsPath } : {}
const sync = (deps) => deps?.workspaceSync ?? null
const afterChange = (deps) => {
  try { void sync(deps)?.reconcile?.() } catch { /* preference writes must not fail on a missing host */ }
}

function resolveWritePolicy(deps = {}) {
  const fromService = deps.service?.state?.()?.policy?.write
  if (typeof fromService === 'string') return fromService
  const rawPolicy = typeof deps.policy === 'function' ? deps.policy() : deps.policy
  if (typeof rawPolicy === 'string') return rawPolicy
  if (objectBody(rawPolicy) && typeof rawPolicy.write === 'string') return rawPolicy.write
  return 'all'
}

function assertWritable(deps, message = '当前写策略为只读锁定，无法修改工作区同步配置') {
  if (resolveWritePolicy(deps) === 'read-only') {
    throw new ApiError(403, 'policy-denied', message)
  }
}

const SYSTEM_DIR_ROOTS = new Set(['/', '/Users', '/tmp', '/var', '/private'])

function normalizeWsPath(raw) {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return ''
  if (trimmed === '/') return '/'
  return trimmed.replace(/\/+$/, '')
}

export function isSystemDirectory(wsPath) {
  const normPath = normalizeWsPath(wsPath)
  if (!normPath) return false
  if (SYSTEM_DIR_ROOTS.has(normPath)) return true
  const homeDir = normalizeWsPath(os.homedir())
  if (homeDir && normPath === homeDir) return true
  const homeParent = homeDir && homeDir !== '/' ? normalizeWsPath(path.dirname(homeDir)) : ''
  if (homeParent && normPath === homeParent) return true
  return false
}

export function defaultTitleForPath(wsPath) {
  const normPath = normalizeWsPath(wsPath)
  if (!normPath) return 'Untitled'
  const homeDir = normalizeWsPath(os.homedir())
  if (homeDir && normPath === homeDir) return '主目录 (~)'
  if (normPath === '/') return '/'
  const base = path.basename(normPath)
  return base || '/'
}

function resolveWorkspaceTitle(normPath, titleHint) {
  const cleanHint = typeof titleHint === 'string' ? titleHint.trim() : ''
  if (!cleanHint || cleanHint === '~') return defaultTitleForPath(normPath)
  return cleanHint
}

function normalizeTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? Math.trunc(value * 1000) : Math.trunc(value)
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed > 0) return Math.trunc(parsed)
  }
  return 0
}

function classifyEngine(item = {}) {
  const raw = String(
    item.runtime ?? item.engine ?? item.engineId ?? item.provider ?? item.source ?? '',
  ).toLowerCase()
  if (raw.includes('acp')) return 'acp'
  if (raw.includes('herdr')) return 'herdr'
  if (raw.includes('dsh')) return 'dsh'
  const sid = String(item.sessionId ?? item.paneId ?? item.id ?? '').toLowerCase()
  if (sid.startsWith('fleet-acp-') || sid.startsWith('acp:')) return 'acp'
  if (sid.startsWith('fleet-herdr-')) return 'herdr'
  if (sid.startsWith('dsh:')) return 'dsh'
  return item.machineId || item.tabId || item.workspaceId ? 'herdr' : 'dsh'
}

function isStatusActive(status) {
  const st = String(status ?? '').toLowerCase()
  return st === 'working' || st === 'running' || st === 'active'
}

function isStatusBlocked(status, item = {}) {
  const st = String(status ?? '').toLowerCase()
  return st === 'blocked' || st === 'waiting_approval' || item.blocked === true || item.pendingApproval === true
}

export function buildWorkspaceCatalog({
  workspaces = [],
  bindings = [],
  panes = [],
  prefs = {},
} = {}) {
  const tagMap = new Map((Array.isArray(prefs.tags) ? prefs.tags : []).map((t) => [t.id, t]))
  const hiddenWsSet = new Set((prefs.hiddenWorkspaces ?? []).map(normalizeWsPath).filter(Boolean))
  const hiddenSessionSet = new Set((prefs.hiddenSessions ?? []).map((s) => String(s).trim()).filter(Boolean))
  const whitelistSet = new Set((prefs.includedWorkspaces ?? []).map(normalizeWsPath).filter(Boolean))
  const wsMetaMap = prefs.workspaceMeta && typeof prefs.workspaceMeta === 'object' ? prefs.workspaceMeta : {}
  const sMetaMap = prefs.sessionMeta && typeof prefs.sessionMeta === 'object' ? prefs.sessionMeta : {}

  /** @type {Map<string, object>} */
  const catalog = new Map()

  const ensureWorkspace = (rawPath, titleHint = '') => {
    const normPath = normalizeWsPath(rawPath)
    if (!normPath) return null
    let entry = catalog.get(normPath)
    if (!entry) {
      const meta = wsMetaMap[normPath] ?? wsMetaMap[rawPath] ?? null
      const wsTags = resolveEffectiveTags({ kind: 'workspace', workspacePath: normPath }, prefs)
      entry = {
        path: normPath,
        title: resolveWorkspaceTitle(normPath, titleHint),
        isSystemDir: isSystemDirectory(normPath),
        alias: meta?.alias ?? null,
        note: meta?.note ?? null,
        pinned: meta?.pinned === true,
        hidden: hiddenWsSet.has(normPath),
        hiddenAt: meta?.hiddenAt ?? null,
        whitelisted: whitelistSet.has(normPath),
        tags: wsTags,
        acpCount: 0,
        herdrCount: 0,
        dshCount: 0,
        activeCount: 0,
        blockedCount: 0,
        lastActivityAt: 0,
        _sessionsByKey: new Map(),
      }
      catalog.set(normPath, entry)
    } else if (titleHint && typeof titleHint === 'string' && titleHint.trim() && titleHint.trim() !== '~' && entry.title === defaultTitleForPath(normPath)) {
      entry.title = titleHint.trim()
    }
    return entry
  }

  for (const ws of (Array.isArray(workspaces) ? workspaces : [])) {
    if (!ws || typeof ws !== 'object') continue
    ensureWorkspace(ws.path ?? ws.cwd ?? ws.workspacePath, ws.title ?? ws.name)
  }

  for (const rawPath of Object.keys(wsMetaMap)) {
    ensureWorkspace(rawPath)
  }
  for (const rawPath of (prefs.hiddenWorkspaces ?? [])) {
    ensureWorkspace(rawPath)
  }
  for (const rawPath of (prefs.includedWorkspaces ?? [])) {
    ensureWorkspace(rawPath)
  }

  const upsertSession = (wsEntry, rawSession) => {
    if (!wsEntry || !rawSession) return
    const key = String(rawSession.sessionId ?? rawSession.paneId ?? rawSession.id ?? '').trim()
    if (!key) return
    const existing = wsEntry._sessionsByKey.get(key)
    const engine = rawSession.engine || classifyEngine(rawSession)
    const status = String(rawSession.status ?? existing?.status ?? 'idle')
    const lastActivityAt = Math.max(
      normalizeTimestamp(rawSession.lastActivityAt),
      normalizeTimestamp(existing?.lastActivityAt),
    )
    const sMeta = sMetaMap[key]
      ?? (rawSession.paneId ? sMetaMap[String(rawSession.paneId)] : null)
      ?? null
    const ownTagIds = Array.isArray(sMeta?.tags) ? sMeta.tags : []
    const ownTags = ownTagIds
      .map((id) => tagMap.get(id))
      .filter(Boolean)
      .map((t) => ({ id: t.id, label: t.label, color: t.color, inherited: false }))
    const effectiveTags = resolveEffectiveTags({
      kind: 'session',
      sessionId: rawSession.sessionId ?? key,
      paneId: rawSession.paneId ?? key,
      workspacePath: wsEntry.path,
    }, prefs)
    const isHidden = hiddenSessionSet.has(key)
      || (rawSession.paneId ? hiddenSessionSet.has(String(rawSession.paneId)) : false)
      || rawSession.hidden === true

    const merged = {
      sessionId: rawSession.sessionId ?? existing?.sessionId ?? key,
      paneId: rawSession.paneId ?? existing?.paneId ?? null,
      title: rawSession.title || existing?.title || key,
      engine,
      agentKind: rawSession.agentKind ?? existing?.agentKind ?? null,
      model: rawSession.model ?? existing?.model ?? null,
      status,
      branch: rawSession.branch ?? existing?.branch ?? null,
      worktree: rawSession.worktree ?? existing?.worktree ?? null,
      pinned: sMeta?.pinned === true,
      hidden: isHidden,
      hiddenAt: sMeta?.hiddenAt ?? null,
      note: sMeta?.note ?? null,
      lastActivityAt,
      ownTags,
      effectiveTags,
    }
    wsEntry._sessionsByKey.set(key, merged)
  }

  for (const b of (Array.isArray(bindings) ? bindings : [])) {
    if (!b || typeof b !== 'object') continue
    const wsPath = b.workspacePath ?? b.cwd
    const wsEntry = ensureWorkspace(wsPath, b.workspaceTitle ?? b.workspaceLabel)
    if (!wsEntry) continue
    upsertSession(wsEntry, {
      sessionId: b.sessionId,
      paneId: b.paneId ?? b.id,
      title: b.title ?? b.name ?? b.paneId ?? b.sessionId,
      engine: classifyEngine(b),
      agentKind: b.agentKind ?? b.kind ?? null,
      model: b.currentModelId ?? b.model ?? null,
      status: b.status ?? (b.running === false ? 'stopped' : 'idle'),
      branch: b.branch ?? null,
      worktree: b.worktree ?? null,
      hidden: b.hidden === true,
      lastActivityAt: b.lastActivityAt ?? b.updatedAt ?? b.createdAt ?? 0,
    })
  }

  for (const p of (Array.isArray(panes) ? panes : [])) {
    if (!p || typeof p !== 'object') continue
    const wsPath = p.cwd ?? p.workspacePath ?? p.path
    const wsEntry = ensureWorkspace(wsPath, p.workspaceLabel ?? p.workspaceTitle)
    if (!wsEntry) continue
    const sid = p.sessionId ?? p.id ?? p.paneId
    upsertSession(wsEntry, {
      sessionId: sid,
      paneId: p.paneId ?? p.id,
      title: p.title ?? p.tabLabel ?? p.name ?? sid,
      engine: classifyEngine(p),
      agentKind: p.agent?.kind ?? p.agentKind ?? p.kind ?? null,
      model: p.agent?.model ?? p.model ?? null,
      status: p.status ?? 'idle',
      branch: p.git?.branch ?? p.branch ?? null,
      worktree: p.git?.worktree ?? p.worktree ?? null,
      blocked: p.blocked === true || p.pendingApproval === true,
      lastActivityAt: p.lastActivityAt ?? p.outputAt ?? p.updatedAt ?? p.stateSince ?? 0,
    })
  }

  const result = []
  for (const ws of catalog.values()) {
    const sessions = [...ws._sessionsByKey.values()]
    sessions.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      if (a.lastActivityAt !== b.lastActivityAt) return b.lastActivityAt - a.lastActivityAt
      return String(a.title).localeCompare(String(b.title))
    })

    let acpCount = 0
    let herdrCount = 0
    let dshCount = 0
    let activeCount = 0
    let blockedCount = 0
    let lastActivityAt = ws.lastActivityAt

    for (const s of sessions) {
      if (s.engine === 'acp') acpCount += 1
      else if (s.engine === 'herdr') herdrCount += 1
      else dshCount += 1
      if (isStatusActive(s.status)) activeCount += 1
      if (isStatusBlocked(s.status, s)) blockedCount += 1
      if (s.lastActivityAt > lastActivityAt) lastActivityAt = s.lastActivityAt
    }

    result.push({
      path: ws.path,
      title: ws.title,
      isSystemDir: ws.isSystemDir === true,
      alias: ws.alias,
      note: ws.note,
      pinned: ws.pinned,
      hidden: ws.hidden,
      hiddenAt: ws.hiddenAt,
      whitelisted: ws.whitelisted,
      tags: ws.tags,
      acpCount,
      herdrCount,
      dshCount,
      activeCount,
      blockedCount,
      lastActivityAt,
      sessions,
    })
  }

  result.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    if (a.lastActivityAt !== b.lastActivityAt) return b.lastActivityAt - a.lastActivityAt
    return String(a.alias || a.title).localeCompare(String(b.alias || b.title))
  })
  return result
}

export function registerRoutes(deps = {}) {
  const storage = options(deps)
  const handoffEngine = deps.handoffEngine ?? createHandoffEngine({
    timetravel: deps.timetravel ?? deps.timeTravel ?? null,
    sessionBrief: deps.sessionBriefEngine ?? deps.sessionBrief ?? null,
  })
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/workspace-sync/prefs', handler: async () => ({ ok: true, prefs: await loadWorkspaceSyncPrefs(storage) }) }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/prefs', body: { schema: objectBody }, handler: async ({ body }) => { const prefs = await saveWorkspaceSyncPrefs(body.prefs ?? body, storage); afterChange(deps); return { ok: true, prefs } } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/hide', body: { schema: objectBody }, handler: async ({ body }) => { const prefs = await hideWorkspaceSyncItem(body, storage); afterChange(deps); return { ok: true, prefs } } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/unhide', body: { schema: objectBody }, handler: async ({ body }) => { const prefs = await unhideWorkspaceSyncItem(body, storage); afterChange(deps); return { ok: true, prefs } } }),
    defineRoute({ method: 'GET', path: '/plugin/fleet/workspace-sync/bindings', handler: async () => {
      const controller = sync(deps)
      const prefs = await loadWorkspaceSyncPrefs(storage)
      const bindings = await controller?.getBindings?.() ?? []
      const workspaces = await controller?.listWorkspaces?.() ?? []
      const panes = deps.service?.state?.()?.panes ?? []
      const workspaceCatalog = buildWorkspaceCatalog({ workspaces, bindings, panes, prefs })
      return { ok: true, hostAttached: controller?.hostAttached === true, prefs, bindings, workspaces, workspaceCatalog }
    } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/tags', body: { schema: objectBody }, handler: async ({ body }) => {
      assertWritable(deps, '当前写策略为只读锁定，无法修改工作区标签')
      const action = String(body.action ?? 'upsert').trim().toLowerCase()
      let prefs
      if (action === 'delete') {
        const tagId = String(body.tagId ?? body.id ?? body.tag?.id ?? '').trim()
        if (!tagId) throw new ApiError(400, 'invalid-request', 'tagId is required for delete')
        prefs = await deleteSyncTag(tagId, storage)
      } else if (action === 'upsert') {
        const tag = objectBody(body.tag) ? body.tag : body
        const hasIdOrLabel = Boolean(String(tag.id ?? '').trim() || String(tag.label ?? tag.name ?? '').trim())
        if (!hasIdOrLabel) throw new ApiError(400, 'invalid-request', 'tag id or label is required')
        prefs = await upsertSyncTag(tag, storage)
      } else {
        throw new ApiError(400, 'invalid-request', `unsupported tag action: ${action}`)
      }
      afterChange(deps)
      return { ok: true, prefs }
    } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/meta', body: { schema: objectBody }, handler: async ({ body }) => {
      assertWritable(deps, '当前写策略为只读锁定，无法修改工作区元数据')
      const kind = String(body.kind ?? '').trim().toLowerCase()
      const key = String(body.key ?? '').trim()
      const patch = objectBody(body.patch) ? body.patch : null
      if (!key || !patch) throw new ApiError(400, 'invalid-request', 'key and patch object are required')
      let prefs
      if (kind === 'workspace') {
        prefs = await updateWorkspaceMeta(key, patch, storage)
      } else if (kind === 'session' || kind === 'pane') {
        prefs = await updateSessionMeta(key, patch, storage)
      } else {
        throw new ApiError(400, 'invalid-request', 'kind must be workspace or session')
      }
      afterChange(deps)
      return { ok: true, prefs }
    } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/batch', body: { schema: objectBody }, policy: { confirm: true }, handler: async ({ body }) => {
      assertWritable(deps, '当前写策略为只读锁定，无法执行批量工作区操作')
      const action = String(body.action ?? '').trim().toLowerCase()
      const items = Array.isArray(body.items) ? body.items : null
      if (!action || !items) throw new ApiError(400, 'invalid-request', 'action and items array are required')
      const prefs = await batchUpdateWorkspaceSync(action, items, {
        tagIds: body.tagIds,
        tags: body.tags,
        tagId: body.tagId,
      }, storage)
      afterChange(deps)
      return { ok: true, prefs }
    } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/reconcile', handler: async () => {
      const result = await sync(deps)?.reconcile?.()
      return result ?? { ok: false, reason: 'host-unavailable', syncedWorkspaces: 0, syncedSessions: 0, hiddenCount: 0, bindings: [] }
    } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/cleanup', policy: { confirm: true }, handler: async () => {
      const result = await sync(deps)?.cleanupStaleWorkspaces?.()
      return result ?? { ok: false, reason: 'host-unavailable', message: 'workspace sync is unavailable', scannedWorkspaces: 0, removedCount: 0, removedWorkspaces: [], archivedCount: 0, archivedSessions: [], detachedCount: 0, detachedSessions: [] }
    } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/spawn', body: { schema: objectBody }, policy: { confirm: true }, handler: async ({ body }) => {
      const requestedEngine = String(body.engine ?? body.runtime ?? '').trim().toLowerCase()
      if (requestedEngine === 'herdr') {
        throw new ApiError(409, 'herdr-zero-write', 'Herdr sessions do not write to DSH workspaces (V25 dual-track)')
      }
      const result = await sync(deps)?.spawnSession?.(body)
      if (result?.ok === false && result?.reason === 'herdr-zero-write') {
        throw new ApiError(409, 'herdr-zero-write', result.message || 'Herdr sessions do not write to DSH workspaces')
      }
      return result ?? { ok: false, reason: 'host-unavailable', message: 'workspace sync is unavailable' }
    } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/bridge-pane', body: { schema: objectBody }, handler: async ({ body }) => {
      const requestedEngine = String(body.engine ?? body.runtime ?? '').trim().toLowerCase()
      if (requestedEngine === 'herdr') {
        throw new ApiError(409, 'herdr-zero-write', 'Herdr panes do not bridge into DSH workspaces (V25 dual-track)')
      }
      const result = await sync(deps)?.bridgePane?.(body.paneId ?? body.id)
      if (result?.ok === false && result?.reason === 'herdr-zero-write') {
        throw new ApiError(409, 'herdr-zero-write', result.message || 'Herdr panes do not bridge into DSH workspaces')
      }
      return result ?? { ok: false, reason: 'host-unavailable', message: 'workspace sync is unavailable' }
    } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/workspace-sync/switch-engine', body: { schema: objectBody }, policy: { confirm: true }, handler: async ({ body }) => {
      const requestedTarget = String(body.targetEngine ?? body.engine ?? body.target ?? '').trim().toLowerCase()
      if (requestedTarget === 'herdr') {
        throw new ApiError(409, 'herdr-zero-write', 'Cannot switch DSH session engine to Herdr (V25 dual-track)')
      }
      const controller = sync(deps)
      if (typeof controller?.switchEngine !== 'function') {
        return { ok: false, reason: 'host-unavailable', message: 'workspace sync is unavailable' }
      }
      if (body.atomic === false || typeof handoffEngine?.executeAtomicHandoff !== 'function') {
        const result = await controller.switchEngine(body)
        if (result?.ok === false && result?.reason === 'herdr-zero-write') {
          throw new ApiError(409, 'herdr-zero-write', result.message || 'Cannot switch DSH session engine to Herdr')
        }
        return result ?? { ok: false, reason: 'host-unavailable', message: 'workspace sync is unavailable' }
      }
      let switchResult = null
      const handoffResult = await handoffEngine.executeAtomicHandoff({
        sourceSessionId: body.sessionId ?? body.sourceSessionId ?? null,
        sourcePaneId: body.paneId ?? body.sourcePaneId ?? null,
        sourceEngine: body.sourceEngine ?? body.fromEngine ?? null,
        targetEngine: body.targetEngine ?? body.engine ?? body.target ?? null,
        targetPresetId: body.targetPresetId ?? body.presetId ?? null,
        cwd: body.cwd ?? body.workspacePath ?? null,
        customNote: body.customNote ?? body.note ?? null,
        sessionTitle: body.sessionTitle ?? null,
        taskBrief: body.taskBrief ?? null,
        recentActions: Array.isArray(body.recentActions) ? body.recentActions : null,
        planEntries: Array.isArray(body.planEntries) ? body.planEntries : null,
        spawnTarget: async ({ handoffBrief }) => {
          switchResult = await controller.switchEngine({ ...body, handoffBrief })
          return switchResult
        },
      })
      if (switchResult?.ok === false && switchResult?.reason === 'herdr-zero-write') {
        throw new ApiError(409, 'herdr-zero-write', switchResult.message || 'Cannot switch DSH session engine to Herdr')
      }
      if (!switchResult || typeof switchResult !== 'object') {
        return { ok: false, reason: 'host-unavailable', message: 'workspace sync is unavailable' }
      }
      return {
        ...switchResult,
        handoff: {
          checkpointId: handoffResult.checkpointId ?? null,
          edgeId: handoffResult.edge?.id ?? null,
          briefPreview: handoffResult.briefPreview ?? '',
        },
      }
    } }),
    defineRoute({ method: 'GET', path: '/plugin/fleet/handoffs', handler: async ({ url }) => {
      const sessionId = url?.searchParams?.get('sessionId') || undefined
      const cwd = url?.searchParams?.get('cwd') || undefined
      const edges = handoffEngine?.listHandoffEdges?.({ sessionId, cwd }) ?? []
      return { ok: true, edges }
    } }),
  ]
}
