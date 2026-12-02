import React, { useMemo, useState } from 'react'
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconEdit,
  IconExternal,
  IconEye,
  IconFolder,
  IconGitTag,
  IconPin,
  IconPlus,
  IconSearch,
  IconTrash,
} from '../../../../ui/primitives/icons.jsx'
import { DshMenu, DshSegmentedControl, DshTooltip } from '../../../../ui/dsh-bridge.jsx'
import {
  TAG_COLORS,
  batchWorkspaceAction,
  createSyncTag,
  deleteSyncTag,
  hideBridgedSession,
  hideBridgedWorkspace,
  requestBridgeOpenSession,
  spawnBridgedSession,
  toggleSessionTag,
  toggleWorkspacePin,
  toggleWorkspaceTag,
  unhideBridgedItem,
  updateWorkspaceMetaAction,
  useWorkspaceSyncPrefs,
} from '../../../../bridge/fleet-bridge-store.js'

const TAG_SWATCH_HEX = Object.freeze({
  blue: '#2563EB',
  indigo: '#4F46E5',
  purple: '#7C3AED',
  emerald: '#059669',
  amber: '#D97706',
  rose: '#E11D48',
  teal: '#0D9488',
  slate: '#64748B',
})

function compactPath(fullPath) {
  const s = String(fullPath ?? '').trim()
  if (!s) return ''
  const parts = s.split(/[\\/]/).filter(Boolean)
  if (parts.length <= 3) return s
  return `…/${parts.slice(-3).join('/')}`
}

function basenameOf(fullPath) {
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

function SegmentedBar({ value, onChange, options, ariaLabel }) {
  const fallback = (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="fl-ws-seg"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        padding: 2,
        borderRadius: 8,
        background: 'var(--fl-bg-sheet-solid)',
        border: '1px solid var(--fl-edge)',
      }}
    >
      {options.map((opt) => {
        const active = value === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            style={{
              border: 0,
              borderRadius: 6,
              padding: '4px 9px',
              fontSize: 11.5,
              fontWeight: active ? 600 : 480,
              cursor: 'pointer',
              background: active ? 'var(--fl-bg-panel-solid)' : 'transparent',
              color: active ? 'var(--fl-text-1)' : 'var(--fl-text-2)',
            }}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
  return (
    <DshSegmentedControl
      value={value}
      onChange={onChange}
      options={options}
      aria-label={ariaLabel}
      size="sm"
      fallback={fallback}
    />
  )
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

function hydrateWorkspaceEntry(ws, prefs) {
  const tagsById = new Map()
  for (const tag of Array.isArray(prefs?.tags) ? prefs.tags : []) {
    if (tag?.id) tagsById.set(tag.id, tag)
  }
  const meta = prefs?.workspaceMeta?.[ws.path]
  const hiddenWs = new Set(Array.isArray(prefs?.hiddenWorkspaces) ? prefs.hiddenWorkspaces : [])
  const hiddenSess = new Set(Array.isArray(prefs?.hiddenSessions) ? prefs.hiddenSessions : [])
  const includedWs = new Set(Array.isArray(prefs?.includedWorkspaces) ? prefs.includedWorkspaces : [])

  const wsTagIds = meta && Array.isArray(meta.tags)
    ? meta.tags
    : (Array.isArray(ws.tags) ? ws.tags.map((t) => (typeof t === 'string' ? t : t?.id)).filter(Boolean) : [])
  const resolvedWsTags = wsTagIds.map((id) => tagsById.get(id)).filter(Boolean)
  const pinned = meta ? meta.pinned === true : ws.pinned === true
  const hidden = hiddenWs.has(ws.path) || (meta === undefined && ws.hidden === true)
  const alias = meta && meta.alias !== undefined ? meta.alias : (ws.alias || '')
  const note = meta && meta.note !== undefined ? meta.note : (ws.note || '')

  const sessions = Array.isArray(ws.sessions)
    ? ws.sessions.map((s) => {
        const sMeta = prefs?.sessionMeta?.[s.sessionId]
        const ownIds = sMeta && Array.isArray(sMeta.tags)
          ? sMeta.tags
          : (Array.isArray(s.ownTags) ? s.ownTags.map((t) => (typeof t === 'string' ? t : t?.id)).filter(Boolean) : [])
        const seen = new Set()
        const effectiveTags = []
        for (const id of wsTagIds) {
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
        return {
          ...s,
          pinned: sMeta ? sMeta.pinned === true : s.pinned === true,
          hidden: hiddenSess.has(s.sessionId) || (sMeta === undefined && s.hidden === true),
          ownTagIds: ownIds,
          effectiveTags: effectiveTags.length > 0 ? effectiveTags : (Array.isArray(s.effectiveTags) ? s.effectiveTags : []),
        }
      })
    : []

  const normalizedTitle = resolveWorkspaceDisplayTitle({ path: ws.path, title: ws.title })
  const isSystemDir = isSystemOrAncestorDir(ws)

  return {
    ...ws,
    title: normalizedTitle,
    isSystemDir,
    alias,
    note,
    pinned,
    hidden,
    whitelisted: includedWs.has(ws.path) || ws.whitelisted === true,
    tagIds: wsTagIds,
    tags: resolvedWsTags,
    sessions,
  }
}

export function filterWorkspaceCatalog(catalog = [], filters = {}) {
  const query = String(filters.query ?? '').trim().toLowerCase()
  const visibility = filters.visibility || 'all'
  const engine = filters.engine || 'all'
  const tagIds = Array.isArray(filters.tagIds) ? filters.tagIds : []

  return (Array.isArray(catalog) ? catalog : []).filter((ws) => {
    if (!ws) return false
    if (visibility === 'visible' && ws.hidden) return false
    if (visibility === 'hidden' && !ws.hidden) return false
    if (visibility === 'pinned' && !ws.pinned) return false

    const hasAcp = Number(ws.acpCount || 0) > 0
    const hasHerdr = Number(ws.herdrCount || 0) > 0
    if (engine === 'acp' && !hasAcp) return false
    if (engine === 'herdr' && !hasHerdr) return false
    if (engine === 'mixed' && !(hasAcp && hasHerdr)) return false

    if (tagIds.length > 0) {
      const wsSet = new Set((ws.tags || []).map((t) => (typeof t === 'string' ? t : t?.id)).filter(Boolean))
      for (const s of ws.sessions || []) {
        for (const t of s.effectiveTags || []) {
          if (t?.id) wsSet.add(t.id)
        }
      }
      if (!tagIds.some((id) => wsSet.has(id))) return false
    }

    if (query) {
      const hay = [
        ws.title,
        ws.alias,
        ws.note,
        ws.path,
        ...(ws.tags || []).map((t) => t?.label || ''),
        ...(ws.sessions || []).flatMap((s) => [s.title, s.branch, s.agentKind, s.model]),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      if (!hay.includes(query)) return false
    }
    return true
  })
}

function InlineTagPicker({ allTags, selectedIds, onToggle, label = '+ Tag' }) {
  const [open, setOpen] = useState(false)
  const selectedSet = new Set(selectedIds || [])

  const menuItems = allTags.map((tag) => ({
    key: tag.id,
    label: tag.label,
    checked: selectedSet.has(tag.id),
    onSelect: () => onToggle(tag.id),
  }))

  const fallback = (
    <span style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        className="connections-link"
        style={{ padding: '2px 7px', fontSize: 11 }}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {label}
      </button>
      {open && (
        <div
          role="menu"
          className="fl-ws-tag-popover"
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            zIndex: 30,
            minWidth: 150,
            padding: 6,
            borderRadius: 8,
            border: '1px solid var(--fl-edge-strong)',
            background: 'var(--fl-bg-popover-solid, var(--fl-bg-panel-solid))',
            display: 'grid',
            gap: 2,
          }}
        >
          {allTags.length === 0 ? (
            <span style={{ fontSize: 11, color: 'var(--fl-text-3)', padding: '2px 4px' }}>暂无标签</span>
          ) : (
            allTags.map((tag) => {
              const checked = selectedSet.has(tag.id)
              return (
                <button
                  key={tag.id}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={checked}
                  onClick={() => { onToggle(tag.id); setOpen(false) }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    border: 0,
                    background: 'transparent',
                    color: 'var(--fl-text-1)',
                    fontSize: 11.5,
                    padding: '4px 6px',
                    borderRadius: 5,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ width: 7, height: 7, borderRadius: '50%', background: TAG_SWATCH_HEX[tag.color] || TAG_SWATCH_HEX.blue }} />
                    <span>{tag.label}</span>
                  </span>
                  {checked && <IconCheck size={12} />}
                </button>
              )
            })
          )}
        </div>
      )}
    </span>
  )

  return (
    <DshMenu
      portal
      dense
      items={menuItems}
      trigger={<button type="button" className="connections-link" style={{ padding: '2px 7px', fontSize: 11 }}>{label}</button>}
      fallback={fallback}
    />
  )
}

export function WorkspaceManager({
  catalog: externalCatalog = null,
  prefs: externalPrefs = null,
  bindings = [],
  api = null,
  onRefresh = null,
  onOpenSession = null,
  onSpawnSession = null,
  onUnhide = null,
}) {
  const storePrefs = useWorkspaceSyncPrefs()
  const effectivePrefs = externalPrefs && typeof externalPrefs === 'object'
    ? { ...storePrefs, ...externalPrefs, tags: externalPrefs.tags || storePrefs.tags, workspaceMeta: { ...(storePrefs.workspaceMeta || {}), ...(externalPrefs.workspaceMeta || {}) }, sessionMeta: { ...(storePrefs.sessionMeta || {}), ...(externalPrefs.sessionMeta || {}) } }
    : storePrefs

  const [query, setQuery] = useState('')
  const [visibility, setVisibility] = useState('all')
  const [engineFilter, setEngineFilter] = useState('all')
  const [selectedTags, setSelectedTags] = useState([])
  const [tagLibOpen, setTagLibOpen] = useState(false)
  const [expandedKeys, setExpandedKeys] = useState(() => new Set())
  const [selectedKeys, setSelectedKeys] = useState(() => new Set())
  const [editingWs, setEditingWs] = useState(null)
  const [editAlias, setEditAlias] = useState('')
  const [editNote, setEditNote] = useState('')
  const [newTagLabel, setNewTagLabel] = useState('')
  const [newTagColor, setNewTagColor] = useState('blue')
  const [editingTagId, setEditingTagId] = useState(null)
  const [editTagLabel, setEditTagLabel] = useState('')
  const [editTagColor, setEditTagColor] = useState('blue')
  const [confirmDeleteTagId, setConfirmDeleteTagId] = useState(null)
  const [bulkTagPickerOpen, setBulkTagPickerOpen] = useState(false)
  const [systemDirsOpen, setSystemDirsOpen] = useState(false)

  const allTags = Array.isArray(effectivePrefs.tags) ? effectivePrefs.tags : []

  const hydratedCatalog = useMemo(() => {
    const raw = Array.isArray(externalCatalog) && externalCatalog.length > 0
      ? externalCatalog
      : buildFallbackWorkspaceCatalog(bindings, effectivePrefs)
    return raw.map((ws) => hydrateWorkspaceEntry(ws, effectivePrefs))
  }, [externalCatalog, bindings, effectivePrefs])

  const filteredCatalog = useMemo(
    () => filterWorkspaceCatalog(hydratedCatalog, { query, visibility, engine: engineFilter, tagIds: selectedTags }),
    [hydratedCatalog, query, visibility, engineFilter, selectedTags],
  )

  const { projectWorkspaces, systemWorkspaces } = useMemo(() => {
    const projects = []
    const systems = []
    for (const ws of filteredCatalog) {
      if (ws?.isSystemDir) systems.push(ws)
      else projects.push(ws)
    }
    return { projectWorkspaces: projects, systemWorkspaces: systems }
  }, [filteredCatalog])

  const systemSectionExpanded = systemDirsOpen || Boolean(query.trim())

  const hiddenCount = useMemo(() => hydratedCatalog.filter((w) => w.hidden).length, [hydratedCatalog])
  const pinnedCount = useMemo(() => hydratedCatalog.filter((w) => w.pinned).length, [hydratedCatalog])

  const tagUsageCounts = useMemo(() => {
    const counts = new Map()
    for (const ws of hydratedCatalog) {
      for (const tid of ws.tagIds || []) counts.set(tid, (counts.get(tid) || 0) + 1)
      for (const s of ws.sessions || []) {
        for (const tid of s.ownTagIds || []) counts.set(tid, (counts.get(tid) || 0) + 1)
      }
    }
    return counts
  }, [hydratedCatalog])

  const toggleExpand = (path) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const toggleSelect = (path) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const toggleFilterTag = (tagId) => {
    setSelectedTags((prev) => (prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId]))
  }

  const clientOpt = api ? { client: api } : {}

  const runBatch = async (action, payload = {}) => {
    const items = [...selectedKeys].map((key) => ({ kind: 'workspace', key }))
    if (items.length === 0) return
    await batchWorkspaceAction(action, items, payload, clientOpt)
    setBulkTagPickerOpen(false)
    if (action === 'hide' || action === 'unhide') setSelectedKeys(new Set())
    void onRefresh?.()
  }

  const startEditWs = (ws) => {
    setEditingWs(ws.path)
    setEditAlias(ws.alias || '')
    setEditNote(ws.note || '')
  }

  const saveEditWs = async (wsPath) => {
    await updateWorkspaceMetaAction('workspace', wsPath, { alias: editAlias, note: editNote }, clientOpt)
    setEditingWs(null)
    void onRefresh?.()
  }

  const handleCreateTag = async () => {
    const trimmed = newTagLabel.trim()
    if (!trimmed) return
    await createSyncTag({ label: trimmed, color: newTagColor }, clientOpt)
    setNewTagLabel('')
    void onRefresh?.()
  }

  const handleSaveEditTag = async () => {
    const trimmed = editTagLabel.trim()
    if (!editingTagId || !trimmed) return
    await createSyncTag({ id: editingTagId, label: trimmed, color: editTagColor }, clientOpt)
    setEditingTagId(null)
    void onRefresh?.()
  }

  const handleDeleteTag = async (tagId) => {
    await deleteSyncTag(tagId, clientOpt)
    setSelectedTags((prev) => prev.filter((id) => id !== tagId))
    setConfirmDeleteTagId(null)
    void onRefresh?.()
  }

  const handleHideToggle = async (ws) => {
    if (ws.hidden) {
      if (typeof onUnhide === 'function') await onUnhide({ kind: 'workspace', key: ws.path })
      else await unhideBridgedItem('workspace', ws.path, clientOpt)
    } else {
      await hideBridgedWorkspace(ws.path, clientOpt)
    }
    void onRefresh?.()
  }

  const handleSessionHideToggle = async (session) => {
    if (session.hidden) {
      if (typeof onUnhide === 'function') await onUnhide({ kind: 'session', key: session.sessionId })
      else await unhideBridgedItem('session', session.sessionId, clientOpt)
    } else {
      await hideBridgedSession(session.sessionId, clientOpt)
    }
    void onRefresh?.()
  }

  const handleQuickLaunch = async (wsPath, engine, presetId) => {
    const opts = {
      engine,
      ...(presetId ? { presetId, agentKind: presetId } : {}),
      cwd: wsPath,
      workspacePath: wsPath,
    }
    if (typeof onSpawnSession === 'function') await onSpawnSession(opts)
    else await spawnBridgedSession(opts, clientOpt)
    void onRefresh?.()
  }

  const visibilityOptions = [
    { value: 'all', label: `全部 (${hydratedCatalog.length})` },
    { value: 'visible', label: '可见' },
    { value: 'hidden', label: `已隐藏 (${hiddenCount})` },
    { value: 'pinned', label: `已置顶 (${pinnedCount})` },
  ]

  const engineOptions = [
    { value: 'all', label: '全部' },
    { value: 'acp', label: '含 ACP' },
    { value: 'herdr', label: '含 Herdr' },
    { value: 'mixed', label: '混编' },
  ]

  const renderWorkspaceRow = (ws) => {
    const isExpanded = expandedKeys.has(ws.path)
    const isSelected = selectedKeys.has(ws.path)
    const isEditing = editingWs === ws.path
    const displayName = resolveWorkspaceDisplayTitle(ws)

    return (
      <div
        key={ws.path}
        className="connections-row fl-ws-row"
        data-ws-row={ws.path}
        data-ws-hidden={ws.hidden ? 'true' : 'false'}
        data-ws-pinned={ws.pinned ? 'true' : 'false'}
        data-ws-system={ws.isSystemDir ? 'true' : 'false'}
        style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}
      >
        {/* Primary Workspace Row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <input
            type="checkbox"
            checked={isSelected}
            aria-label={`选择工作区 ${displayName}`}
            onChange={() => toggleSelect(ws.path)}
          />
          <button
            type="button"
            aria-expanded={isExpanded}
            aria-label={isExpanded ? '收起子会话' : '展开子会话'}
            onClick={() => toggleExpand(ws.path)}
            style={{
              border: 0,
              background: 'transparent',
              color: 'var(--fl-text-2)',
              padding: 2,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            {isExpanded ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
          </button>

          <DshTooltip
            content={ws.pinned ? '取消置顶工作区' : '置顶工作区'}
            fallback={null}
          >
            <button
              type="button"
              aria-pressed={ws.pinned}
              aria-label={ws.pinned ? '取消置顶' : '置顶'}
              onClick={() => { void toggleWorkspacePin(ws.path, clientOpt); void onRefresh?.() }}
              style={{
                border: 0,
                background: 'transparent',
                color: ws.pinned ? 'var(--fl-accent)' : 'var(--fl-text-3)',
                padding: 2,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
              }}
            >
              <IconPin size={13} filled={ws.pinned} />
            </button>
          </DshTooltip>

          <IconFolder size={14} />

          <div style={{ minWidth: 160, flex: '1 1 200px' }}>
            {isEditing ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                <input
                  type="text"
                  value={editAlias}
                  onChange={(e) => setEditAlias(e.target.value)}
                  placeholder="工作区别名…"
                  aria-label="工作区别名"
                  style={{
                    minHeight: 26,
                    padding: '2px 7px',
                    borderRadius: 6,
                    border: '1px solid var(--fl-edge-strong)',
                    background: 'var(--fl-bg-panel-solid)',
                    color: 'var(--fl-text-1)',
                    fontSize: 12,
                  }}
                />
                <input
                  type="text"
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  placeholder="备注…"
                  aria-label="工作区备注"
                  style={{
                    minHeight: 26,
                    padding: '2px 7px',
                    borderRadius: 6,
                    border: '1px solid var(--fl-edge-strong)',
                    background: 'var(--fl-bg-panel-solid)',
                    color: 'var(--fl-text-1)',
                    fontSize: 12,
                    flex: 1,
                    minWidth: 120,
                  }}
                />
                <button type="button" className="connections-primary" style={{ padding: '3px 9px', fontSize: 11 }} onClick={() => void saveEditWs(ws.path)}>
                  保存
                </button>
                <button type="button" className="connections-link" style={{ padding: '3px 8px', fontSize: 11 }} onClick={() => setEditingWs(null)}>
                  取消
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 13 }}>{displayName}</strong>
                <button
                  type="button"
                  aria-label="编辑别名与备注"
                  onClick={() => startEditWs(ws)}
                  style={{
                    border: 0,
                    background: 'transparent',
                    color: 'var(--fl-text-3)',
                    padding: 2,
                    cursor: 'pointer',
                    display: 'inline-flex',
                  }}
                >
                  <IconEdit size={11} />
                </button>
                {ws.isSystemDir && <span className="connections-chip">系统目录</span>}
                {ws.hidden && <span className="connections-chip">已隐藏</span>}
                {ws.whitelisted && <span className="connections-chip">白名单</span>}
              </div>
            )}
            <div className="connections-muted" title={ws.path} style={{ fontSize: 11 }}>
              {compactPath(ws.path)}
              {ws.note && !isEditing ? ` · ${ws.note}` : ''}
            </div>
          </div>

          {/* Source Counts */}
          <div className="connections-chips">
            {Number(ws.acpCount || 0) > 0 && (
              <span className="connections-chip">ACP · {ws.acpCount}</span>
            )}
            {Number(ws.herdrCount || 0) > 0 && (
              <span className="connections-chip">Herdr · {ws.herdrCount}</span>
            )}
            {Number(ws.blockedCount || 0) > 0 && (
              <span className="connections-status-pill connections-status-pill--warn">
                待审批 · {ws.blockedCount}
              </span>
            )}
          </div>

          {/* Workspace Tags + Inline +Tag Picker */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            {(ws.tags || []).map((tag) => (
              <span
                key={tag.id}
                className="fl-tag-chip"
                data-color={tag.color || 'blue'}
                style={{ padding: '1px 7px', borderRadius: 999, fontSize: 11 }}
              >
                {tag.label}
              </span>
            ))}
            <InlineTagPicker
              allTags={allTags}
              selectedIds={ws.tagIds || []}
              onToggle={(tagId) => { void toggleWorkspaceTag(ws.path, tagId, clientOpt); void onRefresh?.() }}
            />
          </div>

          {/* Hide / Restore Workspace */}
          <button
            type="button"
            className="connections-link"
            style={{ padding: '4px 9px', fontSize: 11.5 }}
            onClick={() => void handleHideToggle(ws)}
          >
            <IconEye size={12} />
            <span>{ws.hidden ? '恢复显示' : '隐藏'}</span>
          </button>
        </div>

        {/* Expanded Child Sessions & Quick Launch */}
        {isExpanded && (
          <div
            data-ws-children={ws.path}
            style={{
              marginLeft: 26,
              paddingTop: 8,
              borderTop: '1px solid var(--fl-edge)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            {(ws.sessions || []).length === 0 ? (
              <div className="connections-muted" style={{ fontSize: 11.5 }}>该工作区暂无活跃子会话</div>
            ) : (
              ws.sessions.map((s) => (
                <div
                  key={s.sessionId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                    padding: '5px 8px',
                    borderRadius: 7,
                    background: 'var(--fl-bg-sheet-solid)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 160, flex: 1 }}>
                    <span className="fl-sb-tag" style={{ fontSize: 10.5 }}>
                      {s.engine === 'acp' ? 'ACP' : 'Herdr'}
                    </span>
                    <strong style={{ fontSize: 12 }}>{s.title || s.sessionId}</strong>
                    {s.model && <span className="connections-muted">{s.model}</span>}
                    <span className="connections-chip">{s.status || 'idle'}</span>
                    {s.hidden && <span className="connections-chip">已隐藏</span>}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                    {(s.effectiveTags || []).map((tag) => (
                      <span
                        key={tag.id}
                        className="fl-tag-chip"
                        data-color={tag.color || 'blue'}
                        title={tag.inherited ? `${tag.label}（继承自工作区）` : tag.label}
                        style={{ padding: '1px 6px', borderRadius: 999, fontSize: 10.5 }}
                      >
                        {tag.label}
                        {tag.inherited ? ' · 继承' : ''}
                      </span>
                    ))}
                    <InlineTagPicker
                      allTags={allTags}
                      selectedIds={s.ownTagIds || []}
                      onToggle={(tagId) => { void toggleSessionTag(s.sessionId, tagId, clientOpt); void onRefresh?.() }}
                    />
                    <button
                      type="button"
                      className="connections-link"
                      style={{ padding: '2px 7px', fontSize: 11 }}
                      onClick={() => void handleSessionHideToggle(s)}
                    >
                      {s.hidden ? '恢复显示' : '隐藏'}
                    </button>
                    <button
                      type="button"
                      className="connections-link"
                      style={{ padding: '2px 7px', fontSize: 11 }}
                      onClick={() => {
                        if (typeof onOpenSession === 'function') onOpenSession(s.sessionId)
                        else requestBridgeOpenSession(s.sessionId)
                      }}
                    >
                      <IconExternal size={11} />
                      <span>打开原生对话</span>
                    </button>
                  </div>
                </div>
              ))
            )}

            {/* Quick Launch Row */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingTop: 2 }}>
              <span className="connections-muted" style={{ fontSize: 11 }}>快捷新开：</span>
              <button
                type="button"
                className="connections-link"
                style={{ padding: '3px 8px', fontSize: 11 }}
                onClick={() => void handleQuickLaunch(ws.path, 'acp', 'claude')}
              >
                <IconPlus size={11} />
                <span>Claude ACP</span>
              </button>
              <button
                type="button"
                className="connections-link"
                style={{ padding: '3px 8px', fontSize: 11 }}
                onClick={() => void handleQuickLaunch(ws.path, 'acp', 'codex')}
              >
                <IconPlus size={11} />
                <span>Codex ACP</span>
              </button>
              <button
                type="button"
                className="connections-link"
                style={{ padding: '3px 8px', fontSize: 11 }}
                onClick={() => void handleQuickLaunch(ws.path, 'herdr', '')}
              >
                <IconPlus size={11} />
                <span>Herdr</span>
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="fl-ws-manager" data-workspace-manager="v22" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Top Unified Toolbar */}
      <div className="fl-ws-toolbar" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            flex: '1 1 200px',
            minWidth: 180,
            padding: '5px 10px',
            borderRadius: 8,
            border: '1px solid var(--fl-edge-strong)',
            background: 'var(--fl-bg-panel-solid)',
          }}
        >
          <IconSearch size={13} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索工作区、路径、别名、标签或分支…"
            aria-label="搜索工作区"
            style={{
              border: 0,
              outline: 'none',
              background: 'transparent',
              color: 'var(--fl-text-1)',
              fontSize: 12,
              width: '100%',
            }}
          />
        </div>

        <SegmentedBar value={visibility} onChange={setVisibility} options={visibilityOptions} ariaLabel="可见性筛选" />
        <SegmentedBar value={engineFilter} onChange={setEngineFilter} options={engineOptions} ariaLabel="引擎筛选" />

        <button
          type="button"
          className="connections-link"
          aria-expanded={tagLibOpen}
          data-ws-tag-library-toggle="true"
          onClick={() => setTagLibOpen((v) => !v)}
        >
          <IconGitTag size={12} />
          <span>标签库管理 ({allTags.length})</span>
        </button>
      </div>

      {/* Tag Filter Bar */}
      {allTags.length > 0 && (
        <div
          data-ws-tag-filter-bar="true"
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}
        >
          <span style={{ fontSize: 11.5, color: 'var(--fl-text-3)' }}>标签筛选</span>
          {allTags.map((tag) => {
            const active = selectedTags.includes(tag.id)
            return (
              <button
                key={tag.id}
                type="button"
                aria-pressed={active}
                className="fl-tag-chip"
                data-color={tag.color || 'blue'}
                data-active={active ? 'true' : 'false'}
                onClick={() => toggleFilterTag(tag.id)}
                style={{
                  cursor: 'pointer',
                  padding: '2px 8px',
                  borderRadius: 999,
                  fontSize: 11,
                  outline: active ? '1.5px solid var(--fl-accent)' : 'none',
                }}
              >
                {tag.label}
              </button>
            )
          })}
          {selectedTags.length > 0 && (
            <button
              type="button"
              className="connections-link"
              style={{ padding: '2px 7px', fontSize: 11 }}
              onClick={() => setSelectedTags([])}
            >
              清除
            </button>
          )}
        </div>
      )}

      {/* Collapsible Tag Library Panel */}
      {tagLibOpen && (
        <div className="connections-card fl-ws-tag-lib" data-ws-tag-library="true">
          <div className="connections-card-title" style={{ justifyContent: 'space-between' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconGitTag size={13} />
              <span>全局标签库（工作区标签自动继承至下属会话）</span>
            </span>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <input
              type="text"
              value={newTagLabel}
              onChange={(e) => setNewTagLabel(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleCreateTag() }}
              placeholder="新建标签名称…"
              aria-label="新建标签名称"
              style={{
                minHeight: 30,
                padding: '4px 9px',
                borderRadius: 7,
                border: '1px solid var(--fl-edge-strong)',
                background: 'var(--fl-bg-panel-solid)',
                color: 'var(--fl-text-1)',
                fontSize: 12,
                minWidth: 160,
              }}
            />
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} role="radiogroup" aria-label="标签颜色">
              {TAG_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  role="radio"
                  aria-checked={newTagColor === color}
                  aria-label={`标签颜色 ${color}`}
                  onClick={() => setNewTagColor(color)}
                  style={{
                    width: 15,
                    height: 15,
                    borderRadius: '50%',
                    border: newTagColor === color ? '2px solid var(--fl-text-1)' : '1px solid transparent',
                    background: TAG_SWATCH_HEX[color],
                    padding: 0,
                    cursor: 'pointer',
                  }}
                />
              ))}
            </div>
            <button type="button" className="connections-primary" style={{ padding: '5px 11px', fontSize: 11.5 }} onClick={() => void handleCreateTag()}>
              <IconPlus size={12} />
              <span>新增标签</span>
            </button>
          </div>

          <div className="connections-group">
            {allTags.length === 0 ? (
              <p className="connections-empty">暂无标签，可在上方新增</p>
            ) : (
              allTags.map((tag) => {
                const usage = tagUsageCounts.get(tag.id) || 0
                const isEditing = editingTagId === tag.id
                const isConfirming = confirmDeleteTagId === tag.id
                return (
                  <div className="connections-row" key={tag.id} style={{ justifyContent: 'space-between' }}>
                    {isEditing ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, flex: 1 }}>
                        <input
                          type="text"
                          value={editTagLabel}
                          onChange={(e) => setEditTagLabel(e.target.value)}
                          aria-label="编辑标签名称"
                          style={{
                            minHeight: 28,
                            padding: '3px 8px',
                            borderRadius: 6,
                            border: '1px solid var(--fl-edge-strong)',
                            background: 'var(--fl-bg-panel-solid)',
                            color: 'var(--fl-text-1)',
                            fontSize: 12,
                          }}
                        />
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          {TAG_COLORS.map((c) => (
                            <button
                              key={c}
                              type="button"
                              aria-label={`改为 ${c}`}
                              onClick={() => setEditTagColor(c)}
                              style={{
                                width: 13,
                                height: 13,
                                borderRadius: '50%',
                                border: editTagColor === c ? '2px solid var(--fl-text-1)' : '1px solid transparent',
                                background: TAG_SWATCH_HEX[c],
                                padding: 0,
                                cursor: 'pointer',
                              }}
                            />
                          ))}
                        </div>
                        <button type="button" className="connections-primary" style={{ padding: '4px 9px', fontSize: 11 }} onClick={() => void handleSaveEditTag()}>
                          保存
                        </button>
                        <button type="button" className="connections-link" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => setEditingTagId(null)}>
                          取消
                        </button>
                      </div>
                    ) : (
                      <>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <span className="fl-tag-chip" data-color={tag.color || 'blue'} style={{ padding: '2px 8px', borderRadius: 999, fontSize: 11.5 }}>
                            {tag.label}
                          </span>
                          <span className="connections-muted">{usage} 处引用</span>
                        </div>
                        <div className="connections-row-actions">
                          <button
                            type="button"
                            className="connections-link"
                            style={{ padding: '3px 8px', fontSize: 11 }}
                            onClick={() => {
                              setEditingTagId(tag.id)
                              setEditTagLabel(tag.label)
                              setEditTagColor(tag.color || 'blue')
                            }}
                          >
                            <IconEdit size={11} />
                            <span>编辑</span>
                          </button>
                          {isConfirming ? (
                            <>
                              <span className="connections-muted">将级联清理 {usage} 处引用</span>
                              <button
                                type="button"
                                className="connections-primary"
                                style={{ padding: '3px 8px', fontSize: 11 }}
                                onClick={() => void handleDeleteTag(tag.id)}
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                className="connections-link"
                                style={{ padding: '3px 8px', fontSize: 11 }}
                                onClick={() => setConfirmDeleteTagId(null)}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="connections-link"
                              style={{ padding: '3px 8px', fontSize: 11 }}
                              onClick={() => setConfirmDeleteTagId(tag.id)}
                            >
                              <IconTrash size={11} />
                              <span>删除</span>
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </div>
      )}

      {/* Multi-select Bulk Action Bar */}
      {selectedKeys.size > 0 && (
        <div
          className="connections-callout fl-ws-bulk-bar"
          data-ws-bulk-bar="true"
          style={{ justifyContent: 'space-between', borderColor: 'var(--fl-accent)' }}
        >
          <strong>已选 {selectedKeys.size} 个工作区</strong>
          <div className="connections-actions">
            <span style={{ position: 'relative', display: 'inline-flex' }}>
              <button
                type="button"
                className="connections-link"
                aria-expanded={bulkTagPickerOpen}
                onClick={() => setBulkTagPickerOpen((v) => !v)}
              >
                <IconGitTag size={12} />
                <span>批量打标</span>
              </button>
              {bulkTagPickerOpen && (
                <div
                  role="menu"
                  style={{
                    position: 'absolute',
                    top: 'calc(100% + 4px)',
                    right: 0,
                    zIndex: 35,
                    minWidth: 150,
                    padding: 6,
                    borderRadius: 8,
                    border: '1px solid var(--fl-edge-strong)',
                    background: 'var(--fl-bg-popover-solid, var(--fl-bg-panel-solid))',
                    display: 'grid',
                    gap: 3,
                  }}
                >
                  {allTags.map((tag) => (
                    <button
                      key={tag.id}
                      type="button"
                      role="menuitem"
                      onClick={() => void runBatch('tag', { tagIds: [tag.id] })}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        border: 0,
                        background: 'transparent',
                        color: 'var(--fl-text-1)',
                        fontSize: 11.5,
                        padding: '4px 6px',
                        borderRadius: 5,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ width: 7, height: 7, borderRadius: '50%', background: TAG_SWATCH_HEX[tag.color] || TAG_SWATCH_HEX.blue }} />
                      <span>{tag.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </span>
            <button type="button" className="connections-link" onClick={() => void runBatch('hide')}>
              批量隐藏（不杀进程）
            </button>
            <button type="button" className="connections-link" onClick={() => void runBatch('unhide')}>
              批量恢复显示
            </button>
            <button type="button" className="connections-link" onClick={() => void runBatch('whitelist-add')}>
              加入白名单
            </button>
            <button type="button" className="connections-link" onClick={() => setSelectedKeys(new Set())}>
              取消选择
            </button>
          </div>
        </div>
      )}

      {/* Expandable Workspace Catalog (Flat, card nesting <= 2) */}
      <div className="connections-group fl-ws-list" data-ws-catalog-list="true">
        {filteredCatalog.length === 0 ? (
          <p className="connections-empty">
            {hydratedCatalog.length === 0
              ? '暂未发现 ACP 或 Herdr 工作区，启动会话后将自动聚合至此'
              : '没有匹配当前筛选条件的工作区'}
          </p>
        ) : projectWorkspaces.length === 0 ? (
          <p className="connections-empty">
            当前筛选条件下仅包含系统/祖先目录，可在下方折叠区展开查看
          </p>
        ) : (
          projectWorkspaces.map(renderWorkspaceRow)
        )}
      </div>

      {/* Collapsible System / Ancestor Directories Footer */}
      {systemWorkspaces.length > 0 && (
        <div
          className="connections-group fl-ws-system-group"
          data-ws-system-section="true"
          style={{ borderStyle: 'dashed' }}
        >
          <div className="connections-row" style={{ justifyContent: 'space-between', paddingBlock: 7 }}>
            <button
              type="button"
              className="connections-link"
              aria-expanded={systemSectionExpanded}
              data-ws-system-toggle="true"
              onClick={() => setSystemDirsOpen((v) => !v)}
              style={{
                border: 0,
                background: 'transparent',
                padding: '2px 4px',
                fontSize: 12,
                fontWeight: 550,
                color: 'var(--fl-text-2)',
              }}
            >
              {systemSectionExpanded ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
              <span>系统/祖先目录 ({systemWorkspaces.length})</span>
            </button>
            <span className="connections-muted" style={{ fontSize: 11 }}>
              {systemSectionExpanded ? '已展开，支持隐藏/恢复或打标' : '默认折叠以保持项目列表清爽，搜索时自动展开'}
            </span>
          </div>
          {systemSectionExpanded && systemWorkspaces.map(renderWorkspaceRow)}
        </div>
      )}
    </div>
  )
}
