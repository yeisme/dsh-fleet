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
import { errorText } from '../../model.js'
import {
  buildFallbackWorkspaceCatalog,
  compactPath,
  isHomeDirPath,
  isSystemOrAncestorDir,
  resolveWorkspaceDisplayTitle,
} from '../../workspace-model.js'
import { InlineError, SectionSkeleton } from '../../ui.jsx'

// 目录与路径的纯函数在 workspace-model.js；这里继续导出，保持原有的引用路径可用。
export { buildFallbackWorkspaceCatalog, isHomeDirPath, isSystemOrAncestorDir, resolveWorkspaceDisplayTitle }

/** 会话状态的界面词汇（与全站一致）。 */
const STATUS_LABELS = Object.freeze({
  working: '运行中',
  running: '运行中',
  idle: '空闲',
  blocked: '需要你',
  done: '已完成',
  stopped: '已停止',
  offline: '离线',
})
const statusLabel = (status) => STATUS_LABELS[String(status || 'idle').toLowerCase()] || String(status)

/** 标签颜色圆点：颜色来自 --fl-tag-* 令牌（见 13-connections.css），这里只给出颜色名。 */
function TagDot({ color }) {
  return <span className="fl-tag-chip fl-ws-dot" data-color={TAG_COLORS.includes(color) ? color : 'blue'} aria-hidden="true" />
}

function SegmentedBar({ value, onChange, options, ariaLabel }) {
  const fallback = (
    <div role="tablist" aria-label={ariaLabel} className="fl-ws-seg">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="tab"
          aria-selected={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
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

function InlineTagPicker({ allTags, selectedIds, onToggle, label = '+ 标签' }) {
  const [open, setOpen] = useState(false)
  const selectedSet = new Set(selectedIds || [])

  const menuItems = allTags.map((tag) => ({
    key: tag.id,
    label: tag.label,
    checked: selectedSet.has(tag.id),
    onSelect: () => onToggle(tag.id),
  }))

  const fallback = (
    <span className="fl-ws-anchor">
      <button type="button" className="connections-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {label}
      </button>
      {open && (
        <div role="menu" className="fl-ws-pop fl-ws-tag-popover">
          {allTags.length === 0 ? (
            <span className="connections-muted">暂无标签</span>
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
                >
                  <span className="ws-inline">
                    <TagDot color={tag.color} />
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
      trigger={<button type="button" className="connections-link">{label}</button>}
      fallback={fallback}
    />
  )
}

function ColorPicker({ value, onChange, label = '标签颜色' }) {
  return (
    <div className="ws-inline" role="radiogroup" aria-label={label}>
      {TAG_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          role="radio"
          aria-checked={value === color}
          aria-label={`${label} ${color}`}
          className="fl-tag-chip fl-ws-dot fl-ws-dot--pick"
          data-color={color}
          onClick={() => onChange(color)}
        />
      ))}
    </div>
  )
}

export function WorkspaceManager({
  catalog: externalCatalog = null,
  prefs: externalPrefs = null,
  bindings = [],
  api = null,
  loading = false,
  error = null,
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
  const [notice, setNotice] = useState(null)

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

  // 只有 ACP 可以从这里新开会话；Herdr 保持零写入，不提供入口。被后端拒绝时要把原因显示出来。
  const handleQuickLaunch = async (wsPath, presetId) => {
    const opts = { engine: 'acp', presetId, agentKind: presetId, cwd: wsPath, workspacePath: wsPath }
    setNotice(null)
    try {
      const res = typeof onSpawnSession === 'function' ? await onSpawnSession(opts) : await spawnBridgedSession(opts, clientOpt)
      if (res && res.ok === false) {
        setNotice({ error: true, text: `无法新开 ${presetId} 会话：${errorText(res, '后端拒绝了这次请求')}` })
        return
      }
    } catch (caught) {
      setNotice({ error: true, text: `无法新开 ${presetId} 会话：${errorText(caught?.message ?? caught, '请求异常')}` })
      return
    }
    void onRefresh?.()
  }

  const handleOpenSession = (sessionId) => {
    setNotice(null)
    const opened = typeof onOpenSession === 'function' ? onOpenSession(sessionId) : requestBridgeOpenSession(sessionId)
    if (opened === false) setNotice({ error: true, text: '当前环境无法在左侧打开这个对话，请从 DSH 左侧栏进入。' })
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

  const renderTagChip = (tag, extra = {}) => (
    <span key={tag.id} className="fl-tag-chip" data-color={tag.color || 'blue'} {...extra}>
      {tag.label}
      {tag.inherited ? ' · 继承' : ''}
    </span>
  )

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
      >
        <div className="fl-ws-main">
          <input
            type="checkbox"
            checked={isSelected}
            aria-label={`选择工作区 ${displayName}`}
            onChange={() => toggleSelect(ws.path)}
          />
          <button
            type="button"
            className="fl-ws-ib"
            aria-expanded={isExpanded}
            aria-label={isExpanded ? '收起子会话' : '展开子会话'}
            onClick={() => toggleExpand(ws.path)}
          >
            {isExpanded ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
          </button>

          <DshTooltip
            content={ws.pinned ? '取消置顶工作区' : '置顶工作区'}
            fallback={null}
          >
            <button
              type="button"
              className={'fl-ws-ib' + (ws.pinned ? ' fl-ws-ib--on' : '')}
              aria-pressed={ws.pinned}
              aria-label={ws.pinned ? '取消置顶' : '置顶'}
              onClick={() => { void toggleWorkspacePin(ws.path, clientOpt); void onRefresh?.() }}
            >
              <IconPin size={13} filled={ws.pinned} />
            </button>
          </DshTooltip>

          <IconFolder size={14} />

          <div className="fl-ws-title">
            {isEditing ? (
              <div className="fl-ws-edit connections-actions">
                <input
                  type="text"
                  className="fl-ws-input"
                  value={editAlias}
                  onChange={(e) => setEditAlias(e.target.value)}
                  placeholder="工作区别名…"
                  aria-label="工作区别名"
                />
                <input
                  type="text"
                  className="fl-ws-input fl-ws-input--grow"
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  placeholder="备注…"
                  aria-label="工作区备注"
                />
                <button type="button" className="connections-link" onClick={() => void saveEditWs(ws.path)}>
                  保存
                </button>
                <button type="button" className="connections-link" onClick={() => setEditingWs(null)}>
                  取消
                </button>
              </div>
            ) : (
              <div className="fl-ws-name">
                <strong>{displayName}</strong>
                <button type="button" className="fl-ws-ib" aria-label="编辑别名与备注" onClick={() => startEditWs(ws)}>
                  <IconEdit size={11} />
                </button>
                {ws.isSystemDir && <span className="connections-chip">系统目录</span>}
                {ws.hidden && <span className="connections-chip">已隐藏</span>}
                {ws.whitelisted && <span className="connections-chip">白名单</span>}
              </div>
            )}
            <div className="connections-muted fl-ws-path" title={ws.path}>
              {compactPath(ws.path)}
              {ws.note && !isEditing ? ` · ${ws.note}` : ''}
            </div>
          </div>

          <div className="fl-ws-counts">
            {Number(ws.acpCount || 0) > 0 && (
              <span className="connections-chip">ACP · {ws.acpCount}</span>
            )}
            {Number(ws.herdrCount || 0) > 0 && (
              <span className="connections-chip">Herdr · {ws.herdrCount}</span>
            )}
            {Number(ws.blockedCount || 0) > 0 && (
              <span className="connections-status-pill connections-status-pill--warn">
                需要你 · {ws.blockedCount}
              </span>
            )}
          </div>

          <div className="fl-ws-tags">
            <span className="fl-ws-tagchips">{(ws.tags || []).map((tag) => renderTagChip({ ...tag, inherited: false }))}</span>
            <InlineTagPicker
              allTags={allTags}
              selectedIds={ws.tagIds || []}
              onToggle={(tagId) => { void toggleWorkspaceTag(ws.path, tagId, clientOpt); void onRefresh?.() }}
            />
          </div>

          <button type="button" className="connections-link" onClick={() => void handleHideToggle(ws)}>
            <IconEye size={12} />
            <span>{ws.hidden ? '恢复显示' : '隐藏'}</span>
          </button>
        </div>

        {isExpanded && (
          <div className="fl-ws-kids" data-ws-children={ws.path}>
            {(ws.sessions || []).length === 0 ? (
              <div className="connections-muted">该工作区暂无活跃子会话</div>
            ) : (
              ws.sessions.map((s) => (
                <div key={s.sessionId} className="fl-ws-sub">
                  <div className="fl-ws-sub-main">
                    <span className="fl-sb-tag">
                      {s.engine === 'acp' ? 'ACP' : 'Herdr'}
                    </span>
                    <strong>{s.title || s.sessionId}</strong>
                    {s.model && <span className="connections-muted">{s.model}</span>}
                    <span className="connections-chip">{statusLabel(s.status)}</span>
                    {s.hidden && <span className="connections-chip">已隐藏</span>}
                  </div>

                  <div className="fl-ws-tags">
                    <span className="fl-ws-tagchips">
                      {(s.effectiveTags || []).map((tag) => renderTagChip(tag, { title: tag.inherited ? `${tag.label}（继承自工作区）` : tag.label }))}
                    </span>
                    <InlineTagPicker
                      allTags={allTags}
                      selectedIds={s.ownTagIds || []}
                      onToggle={(tagId) => { void toggleSessionTag(s.sessionId, tagId, clientOpt); void onRefresh?.() }}
                    />
                    <button type="button" className="connections-link" onClick={() => void handleSessionHideToggle(s)}>
                      {s.hidden ? '恢复显示' : '隐藏'}
                    </button>
                    {s.engine === 'herdr' ? null : (
                      <button type="button" className="connections-link" onClick={() => handleOpenSession(s.sessionId)}>
                        <IconExternal size={11} />
                        <span>打开原生对话</span>
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}

            <div className="fl-ws-launch connections-actions">
              <span className="connections-muted">快捷新开：</span>
              <button type="button" className="connections-link" onClick={() => void handleQuickLaunch(ws.path, 'claude')}>
                <IconPlus size={11} />
                <span>Claude ACP</span>
              </button>
              <button type="button" className="connections-link" onClick={() => void handleQuickLaunch(ws.path, 'codex')}>
                <IconPlus size={11} />
                <span>Codex ACP</span>
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  const catalogEmpty = hydratedCatalog.length === 0

  return (
    <div className="fl-ws-manager" data-workspace-manager="v22">
      {/* Top Unified Toolbar */}
      <div className="fl-ws-toolbar connections-actions">
        <div className="fl-ws-search">
          <IconSearch size={13} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索工作区、路径、别名、标签或分支…"
            aria-label="搜索工作区"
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

      {notice ? (
        <div className={'connections-callout' + (notice.error ? ' connections-callout--error' : '')} role={notice.error ? 'alert' : 'status'} data-ws-notice="true">
          <span>{notice.text}</span>
          <button type="button" className="connections-link" aria-label="关闭提示" onClick={() => setNotice(null)}>关闭</button>
        </div>
      ) : null}

      {/* Tag Filter Bar */}
      {allTags.length > 0 && (
        <div className="fl-ws-tagbar connections-actions" data-ws-tag-filter-bar="true">
          <span className="connections-muted">标签筛选</span>
          {allTags.map((tag) => {
            const active = selectedTags.includes(tag.id)
            return (
              <button
                key={tag.id}
                type="button"
                aria-pressed={active}
                className="fl-tag-chip fl-ws-filter"
                data-color={tag.color || 'blue'}
                data-active={active ? 'true' : 'false'}
                onClick={() => toggleFilterTag(tag.id)}
              >
                {tag.label}
              </button>
            )
          })}
          {selectedTags.length > 0 && (
            <button type="button" className="connections-link" onClick={() => setSelectedTags([])}>
              清除
            </button>
          )}
        </div>
      )}

      {/* Collapsible Tag Library Panel */}
      {tagLibOpen && (
        <div className="connections-card fl-ws-tag-lib" data-ws-tag-library="true">
          <div className="connections-card-title">
            <IconGitTag size={13} />
            <span>全局标签库（工作区标签自动继承至下属会话）</span>
          </div>

          <div className="fl-ws-lib-add connections-actions">
            <input
              type="text"
              className="fl-ws-input"
              value={newTagLabel}
              onChange={(e) => setNewTagLabel(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleCreateTag() }}
              placeholder="新建标签名称…"
              aria-label="新建标签名称"
            />
            <ColorPicker value={newTagColor} onChange={setNewTagColor} />
            <button type="button" className="connections-link" onClick={() => void handleCreateTag()}>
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
                  <div className="connections-row" key={tag.id}>
                    {isEditing ? (
                      <div className="fl-ws-edit connections-actions">
                        <input
                          type="text"
                          className="fl-ws-input"
                          value={editTagLabel}
                          onChange={(e) => setEditTagLabel(e.target.value)}
                          aria-label="编辑标签名称"
                        />
                        <ColorPicker value={editTagColor} onChange={setEditTagColor} label="改为" />
                        <button type="button" className="connections-link" onClick={() => void handleSaveEditTag()}>
                          保存
                        </button>
                        <button type="button" className="connections-link" onClick={() => setEditingTagId(null)}>
                          取消
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="ws-inline">
                          <span className="fl-tag-chip" data-color={tag.color || 'blue'}>
                            {tag.label}
                          </span>
                          <span className="connections-muted">{usage} 处引用</span>
                        </div>
                        <div className="connections-row-actions connections-end">
                          <button
                            type="button"
                            className="connections-link"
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
                              <button type="button" className="connections-link connections-danger" onClick={() => void handleDeleteTag(tag.id)}>
                                确认删除
                              </button>
                              <button type="button" className="connections-link" onClick={() => setConfirmDeleteTagId(null)}>
                                取消
                              </button>
                            </>
                          ) : (
                            <button type="button" className="connections-link" onClick={() => setConfirmDeleteTagId(tag.id)}>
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
        <div className="connections-callout fl-ws-bulk-bar" data-ws-bulk-bar="true">
          <strong>已选 {selectedKeys.size} 个工作区</strong>
          <div className="connections-actions connections-end">
            <span className="fl-ws-anchor">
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
                <div role="menu" className="fl-ws-pop fl-ws-pop--end">
                  {allTags.map((tag) => (
                    <button key={tag.id} type="button" role="menuitem" onClick={() => void runBatch('tag', { tagIds: [tag.id] })}>
                      <span className="ws-inline">
                        <TagDot color={tag.color} />
                        <span>{tag.label}</span>
                      </span>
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
      {catalogEmpty && loading ? (
        <SectionSkeleton rows={3} label="正在读取工作区…" attr="data-ws-skeleton" />
      ) : catalogEmpty && error ? (
        <InlineError message={`无法读取工作区：${error}`} onRetry={typeof onRefresh === 'function' ? () => onRefresh() : null} attr="data-ws-error" />
      ) : (
      <div className="connections-group fl-ws-list" data-ws-catalog-list="true">
        {filteredCatalog.length === 0 ? (
          <p className="connections-empty" data-ws-empty="true">
            {catalogEmpty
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
      )}

      {/* Collapsible System / Ancestor Directories Footer */}
      {systemWorkspaces.length > 0 && (
        <div className="connections-group fl-ws-system-group" data-ws-system-section="true">
          <div className="connections-row">
            <button
              type="button"
              className="connections-link"
              aria-expanded={systemSectionExpanded}
              data-ws-system-toggle="true"
              onClick={() => setSystemDirsOpen((v) => !v)}
            >
              {systemSectionExpanded ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
              <span>系统/祖先目录 ({systemWorkspaces.length})</span>
            </button>
            <span className="connections-muted connections-end">
              {systemSectionExpanded ? '已展开，支持隐藏/恢复或打标' : '默认折叠以保持项目列表清爽，搜索时自动展开'}
            </span>
          </div>
          {systemSectionExpanded && systemWorkspaces.map(renderWorkspaceRow)}
        </div>
      )}
    </div>
  )
}
