/**
 * 「工作区与标签」分区的纯函数：路径与标题整理、没有后端目录时的兜底目录，
 * 以及清理前的预览（后端没有演练模式，只能按当前数据预估）。
 * 这里没有 React，也不做网络请求。
 */

export function compactPath(fullPath) {
  const s = String(fullPath ?? '').trim()
  if (!s) return ''
  const parts = s.split(/[\\/]/).filter(Boolean)
  if (parts.length <= 3) return s
  return `…/${parts.slice(-3).join('/')}`
}

export function basenameOf(fullPath) {
  const s = String(fullPath ?? '').trim()
  if (!s) return '未命名工作区'
  const norm = s.replace(/[\\/]+$/, '')
  if (!norm) return '/'
  const parts = norm.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || norm
}

const SYSTEM_ROOT_SEGMENTS = new Set([
  'users',
  'home',
  'tmp',
  'var',
  'private',
  'etc',
  'opt',
  'usr',
  'system',
  'volumes',
  'library',
  'applications',
])

export function isHomeDirPath(fullPath) {
  const s = String(fullPath ?? '').trim().replace(/[\\/]+$/, '')
  if (!s) return false
  if (s === '~') return true
  const parts = s.replace(/\\/g, '/').split('/').filter(Boolean)
  if (parts.length === 2 && (parts[0].toLowerCase() === 'users' || parts[0].toLowerCase() === 'home')) return true
  if (parts.length === 3 && /^[A-Za-z]:$/.test(parts[0]) && parts[1].toLowerCase() === 'users') return true
  return false
}

export function isSystemOrAncestorDir(wsOrPath) {
  if (wsOrPath && typeof wsOrPath === 'object') {
    if (wsOrPath.isSystemDir === true) return true
    return isSystemOrAncestorDir(wsOrPath.path)
  }
  const raw = String(wsOrPath ?? '').trim()
  if (!raw) return false
  const norm = raw.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  if (norm === '/') return true
  const parts = norm.split('/').filter(Boolean).map((p) => p.toLowerCase())
  if (parts.length === 1 && SYSTEM_ROOT_SEGMENTS.has(parts[0])) return true
  if (parts.length === 2 && parts[0] === 'private' && (parts[1] === 'tmp' || parts[1] === 'var')) return true
  if (/^[a-z]:$/i.test(norm)) return true
  return false
}

export function resolveWorkspaceDisplayTitle(ws) {
  if (!ws || typeof ws !== 'object') return '未命名工作区'
  const alias = String(ws.alias ?? '').trim()
  if (alias) return alias
  const rawTitle = String(ws.title ?? '').trim()
  const wsPath = String(ws.path ?? '').trim()
  if (rawTitle === '~') {
    return isHomeDirPath(wsPath) ? '主目录 (~)' : basenameOf(wsPath)
  }
  if (!rawTitle) {
    return isHomeDirPath(wsPath) ? '主目录 (~)' : basenameOf(wsPath)
  }
  return rawTitle
}

export function buildFallbackWorkspaceCatalog(bindings = [], prefs = null) {
  const safePrefs = prefs && typeof prefs === 'object' ? prefs : {}
  const tagsById = new Map()
  for (const tag of Array.isArray(safePrefs.tags) ? safePrefs.tags : []) {
    if (tag?.id) tagsById.set(tag.id, tag)
  }
  const hiddenWs = new Set(Array.isArray(safePrefs.hiddenWorkspaces) ? safePrefs.hiddenWorkspaces : [])
  const hiddenSess = new Set(Array.isArray(safePrefs.hiddenSessions) ? safePrefs.hiddenSessions : [])
  const includedWs = new Set(Array.isArray(safePrefs.includedWorkspaces) ? safePrefs.includedWorkspaces : [])
  const wsMetaMap = safePrefs.workspaceMeta && typeof safePrefs.workspaceMeta === 'object' ? safePrefs.workspaceMeta : {}
  const sessMetaMap = safePrefs.sessionMeta && typeof safePrefs.sessionMeta === 'object' ? safePrefs.sessionMeta : {}

  const byPath = new Map()
  const ensureWs = (wsPath, titleHint = '') => {
    const key = String(wsPath ?? '').trim()
    if (!key) return null
    if (!byPath.has(key)) {
      const meta = wsMetaMap[key] || {}
      const tagIds = Array.isArray(meta.tags) ? meta.tags : []
      byPath.set(key, {
        path: key,
        title: resolveWorkspaceDisplayTitle({ path: key, title: titleHint }),
        alias: meta.alias || '',
        note: meta.note || '',
        isSystemDir: isSystemOrAncestorDir(key),
        pinned: meta.pinned === true,
        hidden: hiddenWs.has(key),
        hiddenAt: meta.hiddenAt || null,
        whitelisted: includedWs.has(key),
        tagIds,
        tags: tagIds.map((id) => tagsById.get(id)).filter(Boolean),
        acpCount: 0,
        herdrCount: 0,
        dshCount: 0,
        activeCount: 0,
        blockedCount: 0,
        lastActivityAt: 0,
        sessions: [],
      })
    }
    return byPath.get(key)
  }

  for (const item of Array.isArray(bindings) ? bindings : []) {
    if (!item || typeof item !== 'object') continue
    const wsPath = String(item.workspacePath || item.cwd || item.worktree || '').trim()
    if (!wsPath) continue
    const ws = ensureWs(wsPath, item.workspaceTitle || '')
    if (!ws) continue
    const sid = String(item.sessionId || item.paneId || '').trim()
    const engine = item.engine === 'acp' || item.runtime === 'acp' ? 'acp' : 'herdr'
    const status = String(item.status || 'idle').toLowerCase()
    const sMeta = sessMetaMap[sid] || {}
    const ownIds = Array.isArray(sMeta.tags) ? sMeta.tags : []
    const wsIds = ws.tagIds || []
    const seen = new Set()
    const effectiveTags = []
    for (const id of wsIds) {
      const def = tagsById.get(id)
      if (def && !seen.has(id)) {
        seen.add(id)
        effectiveTags.push({ ...def, inherited: true, own: ownIds.includes(id) })
      }
    }
    for (const id of ownIds) {
      const def = tagsById.get(id)
      if (def && !seen.has(id)) {
        seen.add(id)
        effectiveTags.push({ ...def, inherited: false, own: true })
      }
    }
    if (engine === 'acp') ws.acpCount += 1
    else ws.herdrCount += 1
    if (status === 'working' || status === 'running') ws.activeCount += 1
    if (status === 'blocked') ws.blockedCount += 1
    const updated = Number(item.lastActivityAt || item.updatedAt || 0)
    if (updated > ws.lastActivityAt) ws.lastActivityAt = updated
    ws.sessions.push({
      sessionId: sid,
      paneId: item.paneId || sid,
      title: item.title || sid,
      engine,
      agentKind: item.agentKind || engine,
      model: item.model || item.runtimeMeta?.currentModelId || '',
      status,
      branch: item.branch || null,
      worktree: item.worktree || null,
      pinned: sMeta.pinned === true || ws.pinned,
      hidden: item.hidden === true || hiddenSess.has(sid),
      ownTags: ownIds.map((id) => tagsById.get(id)).filter(Boolean),
      effectiveTags,
    })
  }

  for (const key of hiddenWs) ensureWs(key)
  for (const key of Object.keys(wsMetaMap)) ensureWs(key)

  return [...byPath.values()].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    if (a.hidden !== b.hidden) return a.hidden ? 1 : -1
    return (b.lastActivityAt || 0) - (a.lastActivityAt || 0) || a.path.localeCompare(b.path)
  })
}

/* --------------------------------------------------------------------------------- 目录数据 */

/** /workspace-sync/bindings 的响应 -> 区块内部使用的三份数据；失败响应按「没有数据」处理。 */
export function normalizeCatalogPayload(res) {
  const ok = Boolean(res) && typeof res === 'object' && res.ok !== false
  return {
    workspaceCatalog: ok && Array.isArray(res.workspaceCatalog) ? res.workspaceCatalog : null,
    bindings: ok && Array.isArray(res.bindings) ? res.bindings : [],
    workspaces: ok && Array.isArray(res.workspaces) ? res.workspaces : null,
  }
}

/** 侧栏角标 = 工作区数量，口径与工作区列表里的「全部 (N)」一致。 */
export function countWorkspaces(catalogData, prefs = null) {
  const data = catalogData && typeof catalogData === 'object' ? catalogData : {}
  const catalog = Array.isArray(data.workspaceCatalog) ? data.workspaceCatalog : []
  if (catalog.length > 0) return catalog.length
  return buildFallbackWorkspaceCatalog(Array.isArray(data.bindings) ? data.bindings : [], prefs).length
}

/* ------------------------------------------------------------------------------ 清理预览 */

const PROTECTED_WORKSPACE_NAMES = new Set(['default-workspace', 'demo-play'])

const isFleetSessionId = (sessionId) => String(sessionId ?? '').startsWith('fleet-')

function isProtectedWorkspace(ws) {
  const id = String(ws?.id ?? '').toLowerCase()
  const title = String(ws?.title ?? '').toLowerCase()
  const base = String(ws?.path ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop().toLowerCase()
  return PROTECTED_WORKSPACE_NAMES.has(id) || PROTECTED_WORKSPACE_NAMES.has(title) || PROTECTED_WORKSPACE_NAMES.has(base)
}

/**
 * 清理会做两件事：归档没有活动绑定的 Fleet 会话；移除清理后已经没有任何会话的、由 Fleet 创建的工作区。
 * 后端没有演练模式，这里按同样的规则用当前的工作区清单与绑定做一次预估：
 * 后端还会读本地存储里的原始数据，所以实际数量可能略有出入，界面会明确写成「预估」。
 * workspaces 不是数组（后端没给清单）时返回 known:false，界面如实说明无法预估。
 */
export function planWorkspaceCleanup({ workspaces, bindings } = {}) {
  if (!Array.isArray(workspaces)) return { known: false, staleSessions: [], emptyWorkspaces: [] }
  const visible = new Set()
  const managedIds = new Set()
  const byId = new Map()
  for (const binding of Array.isArray(bindings) ? bindings : []) {
    if (!binding || typeof binding !== 'object' || !binding.sessionId) continue
    const id = String(binding.sessionId)
    byId.set(id, binding)
    if (binding.hidden !== true) visible.add(id)
    if (binding.workspaceId) managedIds.add(String(binding.workspaceId))
  }
  const staleSessions = []
  const emptyWorkspaces = []
  for (const ws of workspaces) {
    if (!ws || typeof ws !== 'object') continue
    const sessionIds = Array.isArray(ws.sessionIds) ? ws.sessionIds.map(String) : []
    const stale = sessionIds.filter((id) => isFleetSessionId(id) && !visible.has(id))
    const where = String(ws.title ?? '').trim() || basenameOf(ws.path)
    for (const id of stale) {
      staleSessions.push({ id, title: String(byId.get(id)?.title ?? '').trim() || id, workspace: where })
    }
    const remaining = sessionIds.filter((id) => !stale.includes(id))
    const wsId = String(ws.id ?? '')
    if (wsId && managedIds.has(wsId) && remaining.length === 0 && !isProtectedWorkspace(ws)) {
      emptyWorkspaces.push({ id: wsId, path: String(ws.path ?? ''), title: where })
    }
  }
  return { known: true, staleSessions, emptyWorkspaces }
}
