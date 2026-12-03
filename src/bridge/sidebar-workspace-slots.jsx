import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AgentGlyph,
  IconBookmark,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconEye,
  IconHistory,
  IconPin,
  IconPlus,
  IconSliders,
  IconTerminal,
} from '../fleet/icons.jsx'
import { ensureFleetStyles } from '../ui/styles/index.js'
import { openAcpHistoryPicker } from './acp-history-picker.jsx'
import {
  TAG_COLORS,
  createSyncTag,
  doesSessionMatchFilters,
  getRawBindingForSession,
  hideBridgedSession,
  hideBridgedWorkspace,
  isReadonlyBinding,
  isSessionPinned,
  requestBridgeOpenInFleet,
  setBridgeFilterState,
  setEngineSyncToggle,
  setStatusFilter,
  setTagFilter,
  spawnBridgedSession,
  toggleSessionPin,
  toggleSessionTag,
  toggleTagFilter,
  unhideBridgedItem,
  useBridgeFilterState,
  useBridgeSessionDescriptor,
  useSessionTags,
  useSidebarCounts,
  useWorkspaceSyncPrefs,
} from './fleet-bridge-store.js'

const TEXT_PRIMARY = 'var(--fleet-text)'
const TEXT_SECONDARY = 'var(--fleet-text-2)'
const BORDER_SUBTLE = 'var(--fleet-border)'
const SOLID_SURFACE = 'var(--fleet-card)'
const ACCENT = 'var(--fleet-accent)'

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

function isStoppedDescriptor(desc) {
  if (!desc) return false
  if (desc.bridgeState === 'offline') return true
  const st = String(desc.status ?? '').trim().toLowerCase()
  return st === 'stopped' || st === 'offline' || st === 'disconnected'
}

/** The value the sidebar filter CSS matches on `[data-fl-status]` (working | blocked | idle | ...). */
function rowStatusOf(desc) {
  const st = String(desc?.status ?? 'idle').trim().toLowerCase()
  if (st === 'running') return 'working'
  return st || 'idle'
}

function formatShortTime(ts) {
  const num = Number(ts)
  if (!Number.isFinite(num) || num <= 0) return ''
  try {
    const diffMs = Math.max(0, Date.now() - num)
    const mins = Math.floor(diffMs / 60000)
    if (mins < 1) return '刚刚'
    if (mins < 60) return `${mins} 分钟前`
    const hrs = Math.floor(mins / 60)
    if (hrs < 24) return `${hrs} 小时前`
    const days = Math.floor(hrs / 24)
    return `${days} 天前`
  } catch {
    return ''
  }
}

function shortWorkspaceLabel(key) {
  const clean = String(key ?? '').trim()
  if (!clean) return ''
  const parts = clean.split(/[\\/]/).filter(Boolean)
  if (parts.length <= 2) return clean
  return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`
}

function menuButtonStyle() {
  return {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-start',
    gap: 6,
    width: '100%',
    border: 0,
    background: 'transparent',
    color: TEXT_PRIMARY,
    borderRadius: 6,
    padding: '5px 8px',
    fontSize: 12,
    fontWeight: 450,
    cursor: 'pointer',
    lineHeight: 1.35,
    textAlign: 'left',
  }
}

export function FleetSidebarSessionLeading({ sessionId }) {
  const descriptor = useBridgeSessionDescriptor(sessionId)
  const filters = useBridgeFilterState()
  const tags = useSessionTags(sessionId)
  const prefs = useWorkspaceSyncPrefs()
  const spanRef = useRef(null)

  const pinned = descriptor ? isSessionPinned(descriptor.sessionId) : false
  const stopped = isStoppedDescriptor(descriptor)
  const match = descriptor ? doesSessionMatchFilters(descriptor.sessionId, filters) : null
  const rowStatus = rowStatusOf(descriptor)

  // The sidebar filter CSS selects `[data-fl-status]` (the status itself) and `[data-fl-tag-match]`; the host row is
  // the element that carries them, so the filters hide whole rows.
  useEffect(() => {
    const el = spanRef.current
    if (!el || !descriptor) return
    const row = typeof el.closest === 'function' ? el.closest('[data-row-key]') : null
    if (!row || typeof row.setAttribute !== 'function') return
    row.setAttribute('data-fl-status', rowStatus)
    row.setAttribute('data-fl-tag-match', match?.matchTags === false ? 'false' : 'true')
    row.setAttribute('data-fl-pinned', pinned ? 'true' : 'false')
    row.setAttribute('data-fl-engine', descriptor.engine || '')
  }, [descriptor, rowStatus, match?.matchTags, pinned, tags, prefs])

  if (!descriptor) return null

  return (
    <span
      ref={spanRef}
      data-fleet-session={descriptor.sessionId}
      data-fl-stopped={stopped ? 'true' : 'false'}
      data-fl-pinned={pinned ? 'true' : 'false'}
      style={{
        width: 16,
        height: 16,
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <AgentGlyph
        kind={descriptor.agentKind}
        size={14}
        style={stopped ? { opacity: 0.52 } : undefined}
      />
      {pinned && (
        <span
          data-fl-pin-dot="true"
          aria-label="已置顶"
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            width: 4.5,
            height: 4.5,
            borderRadius: '50%',
            background: ACCENT,
            pointerEvents: 'none',
          }}
        />
      )}
    </span>
  )
}

export function FleetSidebarSessionTrailing({ sessionId }) {
  const descriptor = useBridgeSessionDescriptor(sessionId)
  const tags = useSessionTags(sessionId)
  if (!descriptor) return null

  const engineLabel = 'ACP'
  const isReadonly = isReadonlyBinding(descriptor)
  const isSummaryResume = !isReadonly && Boolean(
    descriptor.recovery?.level === 'L3'
    || descriptor.recovery?.resumedVia === 'summary'
    || descriptor.resumedVia === 'summary'
    || descriptor.state === 'degraded',
  )
  // L1: the original engine session was resumed (`session/resume`) or loaded (`session/load`), so the context is real.
  const resumedVia = descriptor.recovery?.resumedVia ?? descriptor.resumedVia
  const isResumed = !isReadonly && !isSummaryResume && Boolean(
    descriptor.recovery?.level === 'L1a'
    || descriptor.recovery?.level === 'L1b'
    || resumedVia === 'session/resume'
    || resumedVia === 'session/load',
  )
  const visibleTags = tags.slice(0, 2)
  const overflowCount = Math.max(0, tags.length - visibleTags.length)

  return (
    <span
      className="dsh-fleet-root fl-sb-trailing"
      data-fl-trailing-session={descriptor.sessionId}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        height: 'auto',
        width: 'auto',
        flexShrink: 0,
        maxWidth: 168,
        overflow: 'hidden',
        background: 'transparent',
      }}
    >
      {isReadonly && (
        <span
          className="fl-sb-tag"
          data-fl-semantic-badge="readonly"
          title="只读历史副本"
          style={{
            display: 'inline-block',
            maxWidth: 44,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            height: 16,
            lineHeight: '16px',
            borderRadius: 4,
            padding: '0 4px',
            background: 'var(--fleet-bg-subtle)',
            border: '1px solid var(--fleet-border)',
            color: TEXT_SECONDARY,
            fontSize: 10,
            fontWeight: 520,
            verticalAlign: 'middle',
          }}
        >
          只读
        </span>
      )}
      {isSummaryResume && (
        <span
          className="fl-sb-tag"
          data-fl-semantic-badge="l3"
          title="已降级为摘要续聊 (L3)"
          style={{
            display: 'inline-block',
            maxWidth: 56,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            height: 16,
            lineHeight: '16px',
            borderRadius: 4,
            padding: '0 4px',
            background: 'color-mix(in srgb, var(--fl-tone-stalled) 14%, transparent)',
            color: 'color-mix(in srgb, var(--fl-tone-stalled) 72%, var(--fl-text-1))',
            fontSize: 10,
            fontWeight: 540,
            verticalAlign: 'middle',
          }}
        >
          摘要续聊
        </span>
      )}
      {isResumed && (
        <span
          className="fl-sb-tag"
          data-fl-semantic-badge="l1"
          title={resumedVia === 'session/load' ? '已通过 session/load 续接原会话' : '已通过 session/resume 续接原会话'}
          style={{
            display: 'inline-block',
            maxWidth: 48,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            height: 16,
            lineHeight: '16px',
            borderRadius: 4,
            padding: '0 4px',
            background: 'color-mix(in srgb, var(--fl-tone-done) 14%, transparent)',
            color: 'color-mix(in srgb, var(--fl-tone-done) 60%, var(--fl-text-1))',
            fontSize: 10,
            fontWeight: 540,
            verticalAlign: 'middle',
          }}
        >
          已续接
        </span>
      )}
      <span
        className="fl-sb-tag"
        data-fl-engine-badge={descriptor.engine}
        style={{
          display: 'inline-block',
          maxWidth: 44,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          height: 16,
          lineHeight: '16px',
          borderRadius: 4,
          padding: '0 4px',
          background: 'var(--fleet-bg-subtle)',
          color: TEXT_SECONDARY,
          fontSize: 10,
          fontWeight: 520,
          verticalAlign: 'middle',
        }}
      >
        {engineLabel}
      </span>
      {visibleTags.map((tag) => (
        <span
          key={tag.id}
          className="fl-tag-chip"
          data-color={tag.color || 'blue'}
          data-inherited={tag.inherited ? 'true' : 'false'}
          title={tag.inherited ? `${tag.label}（继承自工作区）` : tag.label}
          style={{
            display: 'inline-block',
            maxWidth: 50,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            height: 16,
            lineHeight: '15px',
            borderRadius: 4,
            padding: '0 4px',
            fontSize: 10,
            fontWeight: 520,
            verticalAlign: 'middle',
          }}
        >
          {tag.label}
        </span>
      ))}
      {overflowCount > 0 && (
        <span
          className="fl-tag-chip fl-tag-chip--more"
          data-color="slate"
          data-fl-tag-overflow={overflowCount}
          style={{
            display: 'inline-block',
            maxWidth: 28,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            height: 16,
            lineHeight: '15px',
            borderRadius: 4,
            padding: '0 4px',
            fontSize: 10,
            fontWeight: 560,
            verticalAlign: 'middle',
          }}
        >
          +{overflowCount}
        </span>
      )}
    </span>
  )
}

export function FleetSidebarSessionHover({ sessionId }) {
  const descriptor = useBridgeSessionDescriptor(sessionId)
  const tags = useSessionTags(sessionId)
  const prefs = useWorkspaceSyncPrefs()
  if (!descriptor) return null

  const sid = descriptor.sessionId
  const wsPath = String(descriptor.workspacePath || descriptor.cwd || descriptor.worktree || '').trim()
  const pinned = isSessionPinned(sid)
  const sessNote = prefs.sessionMeta?.[sid]?.note || ''
  const wsNote = wsPath ? (prefs.workspaceMeta?.[wsPath]?.note || '') : ''
  const note = sessNote || wsNote
  const lastActivity = formatShortTime(descriptor.lastActivityAt || descriptor.updatedAt || descriptor.pane?.updatedAt)
  const handoff = descriptor.handoffFrom || descriptor.switchedFrom || descriptor.pane?.handoffFrom || ''

  return (
    <div
      data-fleet-sidebar-hover={sid}
      style={{
        background: 'transparent',
        border: 'none',
        boxShadow: 'none',
        padding: '2px 0',
        minWidth: 210,
        maxWidth: 280,
        color: 'inherit',
        fontSize: 12,
        lineHeight: 1.45,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
        <AgentGlyph kind={descriptor.agentKind} size={14} />
        <span>{descriptor.engine === 'acp' ? 'ACP' : 'Herdr'}</span>
        {descriptor.status && (
          <span style={{ fontSize: 11, fontWeight: 500, opacity: 0.72 }}>{descriptor.status}</span>
        )}
        {pinned && (
          <span
            data-fl-hover-pinned="true"
            style={{
              marginLeft: 'auto',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              fontSize: 10.5,
              fontWeight: 560,
              color: ACCENT,
            }}
          >
            <IconPin size={10} filled />
            <span>已置顶</span>
          </span>
        )}
      </div>

      {tags.length > 0 && (
        <div
          data-fl-hover-tags="true"
          style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}
        >
          {tags.map((tag) => (
            <span
              key={tag.id}
              className="fl-tag-chip"
              data-color={tag.color || 'blue'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '1px 6px',
                borderRadius: 4,
                fontSize: 10.5,
                lineHeight: 1.35,
              }}
            >
              <span>{tag.label}</span>
              {tag.inherited && <span style={{ opacity: 0.72, fontSize: 9.5 }}>工作区</span>}
            </span>
          ))}
        </div>
      )}

      {descriptor.branch && (
        <div style={{ marginTop: 5, fontSize: 11, opacity: 0.72 }}>分支 {descriptor.branch}</div>
      )}
      {descriptor.worktree && (
        <div style={{ marginTop: 2, fontSize: 11, opacity: 0.72, overflowWrap: 'anywhere' }}>
          Worktree {descriptor.worktree}
        </div>
      )}
      {note && (
        <div data-fl-hover-note="true" style={{ marginTop: 4, fontSize: 11, opacity: 0.72 }}>
          备注 {note}
        </div>
      )}
      {lastActivity && (
        <div style={{ marginTop: 2, fontSize: 11, opacity: 0.72 }}>最近活跃 {lastActivity}</div>
      )}
      {handoff && (
        <div data-fl-hover-handoff="true" style={{ marginTop: 2, fontSize: 11, opacity: 0.72 }}>
          切换自 {handoff}
        </div>
      )}
      {descriptor.summary && (
        <div style={{ marginTop: 6, fontSize: 12, lineHeight: 1.4 }}>{descriptor.summary}</div>
      )}
    </div>
  )
}

export function FleetSidebarSessionMenuItem({ sessionId, onOpenInFleet, onOpenTerminal, onCreateCheckpoint }) {
  const descriptor = useBridgeSessionDescriptor(sessionId)
  const prefs = useWorkspaceSyncPrefs()
  const effectiveTags = useSessionTags(sessionId)
  const [creatingTag, setCreatingTag] = useState(false)
  const [newLabel, setNewLabel] = useState('')
  const [newColor, setNewColor] = useState('blue')

  if (!descriptor) return null

  const sid = descriptor.sessionId
  const wsPath = String(descriptor.workspacePath || descriptor.cwd || descriptor.worktree || '').trim()
  const pinned = isSessionPinned(sid)
  const ownTagIds = new Set(prefs.sessionMeta?.[sid]?.tags || [])
  const inheritedTagIds = new Set(effectiveTags.filter((t) => t.inherited && !t.own).map((t) => t.id))
  const allTags = Array.isArray(prefs.tags) ? prefs.tags : []

  const stop = (event) => {
    event?.stopPropagation?.()
  }

  const handleCreateTag = async (event) => {
    stop(event)
    const trimmed = newLabel.trim()
    if (!trimmed) return
    const res = await createSyncTag({ label: trimmed, color: newColor })
    if (res?.tag?.id) {
      await toggleSessionTag(sid, res.tag.id)
    }
    setNewLabel('')
    setCreatingTag(false)
  }

  return (
    <div
      className="dsh-fleet-root"
      role="group"
      aria-label="舰队会话操作"
      style={{ display: 'grid', gap: 2, height: 'auto', width: 'auto', minWidth: 204, background: 'transparent' }}
    >
      {/* Quick Tag Checklist */}
      <div
        data-fl-menu-tags="true"
        style={{ padding: '4px 6px 6px', borderBottom: '1px solid ' + BORDER_SUBTLE }}
        onClick={stop}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: TEXT_SECONDARY }}>标签</span>
          <button
            type="button"
            onClick={(e) => { stop(e); setCreatingTag((v) => !v) }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              border: 0,
              background: 'transparent',
              color: ACCENT,
              fontSize: 11,
              cursor: 'pointer',
              padding: '1px 4px',
            }}
          >
            <IconPlus size={11} />
            <span>新建标签</span>
          </button>
        </div>

        <div style={{ display: 'grid', gap: 2 }}>
          {allTags.map((tag) => {
            const isOwn = ownTagIds.has(tag.id)
            const isInheritedOnly = inheritedTagIds.has(tag.id)
            return (
              <button
                key={tag.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={isOwn || isInheritedOnly}
                onClick={(e) => { stop(e); void toggleSessionTag(sid, tag.id) }}
                style={{
                  ...menuButtonStyle(),
                  padding: '3px 6px',
                  fontSize: 11.5,
                  justifyContent: 'space-between',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: TAG_SWATCH_HEX[tag.color] || TAG_SWATCH_HEX.blue,
                      flexShrink: 0,
                    }}
                  />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {tag.label}
                  </span>
                  {isInheritedOnly && (
                    <span style={{ fontSize: 10, color: TEXT_SECONDARY }}>继承</span>
                  )}
                </span>
                {(isOwn || isInheritedOnly) && <IconCheck size={12} />}
              </button>
            )
          })}
        </div>

        {creatingTag && (
          <div style={{ display: 'grid', gap: 6, marginTop: 6, paddingTop: 6, borderTop: '1px solid ' + BORDER_SUBTLE }}>
            <input
              type="text"
              value={newLabel}
              placeholder="输入标签名"
              aria-label="新标签名称"
              onChange={(e) => setNewLabel(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleCreateTag(e) }}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '4px 7px',
                fontSize: 11.5,
                borderRadius: 6,
                border: '1px solid ' + BORDER_SUBTLE,
                background: SOLID_SURFACE,
                color: TEXT_PRIMARY,
              }}
            />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                {TAG_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`颜色 ${color}`}
                    aria-pressed={newColor === color}
                    onClick={(e) => { stop(e); setNewColor(color) }}
                    style={{
                      width: 12,
                      height: 12,
                      borderRadius: '50%',
                      border: newColor === color ? '2px solid ' + TEXT_PRIMARY : '1px solid transparent',
                      background: TAG_SWATCH_HEX[color],
                      padding: 0,
                      cursor: 'pointer',
                    }}
                  />
                ))}
              </div>
              <button
                type="button"
                onClick={handleCreateTag}
                style={{
                  border: 0,
                  borderRadius: 5,
                  padding: '2px 8px',
                  fontSize: 11,
                  fontWeight: 560,
                  background: ACCENT,
                  color: '#fff',
                  cursor: 'pointer',
                }}
              >
                添加
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Pin / Unpin */}
      <button
        type="button"
        role="menuitem"
        onClick={(e) => { stop(e); void toggleSessionPin(sid) }}
        style={menuButtonStyle()}
      >
        <IconPin size={13} filled={pinned} />
        <span>{pinned ? '取消置顶' : '置顶此会话'}</span>
      </button>

      {/* Hide Session / Workspace (never kills process) */}
      <button
        type="button"
        role="menuitem"
        onClick={(e) => { stop(e); void hideBridgedSession(sid) }}
        style={menuButtonStyle()}
      >
        <IconEye size={13} />
        <span>隐藏此会话（不杀进程）</span>
      </button>

      {wsPath && (
        <button
          type="button"
          role="menuitem"
          onClick={(e) => { stop(e); void hideBridgedWorkspace(wsPath) }}
          style={menuButtonStyle()}
        >
          <IconEye size={13} />
          <span>隐藏整个工作区（不杀进程）</span>
        </button>
      )}

      {/* Quick Launch ACP in Workspace */}
      {wsPath && (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={(e) => {
              stop(e)
              void spawnBridgedSession({
                engine: 'acp',
                presetId: 'claude',
                agentKind: 'claude',
                cwd: wsPath,
                workspacePath: wsPath,
              })
            }}
            style={menuButtonStyle()}
          >
            <IconPlus size={13} />
            <span>在此工作区新开 Claude ACP</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={(e) => {
              stop(e)
              void spawnBridgedSession({
                engine: 'acp',
                presetId: 'codex',
                agentKind: 'codex',
                cwd: wsPath,
                workspacePath: wsPath,
              })
            }}
            style={menuButtonStyle()}
          >
            <IconPlus size={13} />
            <span>在此工作区新开 Codex ACP</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-fl-menu-import-history="true"
            onClick={(e) => {
              stop(e)
              openAcpHistoryPicker({ workspacePath: wsPath })
            }}
            style={menuButtonStyle()}
          >
            <IconHistory size={13} />
            <span>导入历史对话…</span>
          </button>
        </>
      )}

      {typeof onCreateCheckpoint === 'function' && (
        <button
          type="button"
          role="menuitem"
          data-fl-menu-checkpoint="true"
          onClick={(e) => { stop(e); void onCreateCheckpoint(descriptor) }}
          style={menuButtonStyle()}
        >
          <IconBookmark size={13} />
          <span>Git 快照</span>
        </button>
      )}

      {typeof onOpenTerminal === 'function' && (
        <button
          type="button"
          role="menuitem"
          onClick={(e) => { stop(e); onOpenTerminal(descriptor) }}
          style={menuButtonStyle()}
        >
          <IconTerminal size={13} />
          <span>打开真终端</span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        onClick={(e) => {
          stop(e)
          if (typeof onOpenInFleet === 'function') onOpenInFleet(descriptor)
          else requestBridgeOpenInFleet(sid)
        }}
        style={menuButtonStyle()}
      >
        <IconSliders size={13} />
        <span>在 Agent 舰队中查看</span>
      </button>
    </div>
  )
}

export function FleetViewOptionsPanel({ onOpenSyncHub, onRequestClose }) {
  const filters = useBridgeFilterState()
  const counts = useSidebarCounts()
  const prefs = useWorkspaceSyncPrefs()
  const [hiddenOpen, setHiddenOpen] = useState(false)

  const tags = Array.isArray(prefs.tags) ? prefs.tags : []
  const activeTags = Array.isArray(filters.tagFilter) ? filters.tagFilter : []
  const hiddenList = [
    ...(prefs.hiddenWorkspaces || []).map((key) => ({ kind: 'workspace', key })),
    ...(prefs.hiddenSessions || []).map((key) => ({ kind: 'session', key })),
  ]

  const engineItems = [
    { value: 'all', label: '全部来源' },
    { value: 'dsh', label: '仅 DSH 原生' },
    { value: 'acp', label: `仅 ACP (${counts.acp})` },
  ]

  const statusItems = [
    { value: 'all', label: '全部' },
    { value: 'working', label: '运行中' },
    { value: 'blocked', label: '待审批' },
    { value: 'pinned', label: '已置顶' },
  ]

  const stop = (e) => {
    e?.stopPropagation?.()
  }

  return (
    <div
      className="dsh-fleet-root fl-vo-root"
      data-fl-view-options-panel="true"
      onClick={stop}
      style={{ height: 'auto', width: 'auto', background: 'transparent' }}
    >
      <div className="fl-vo-sep" role="separator" />
      <div className="fl-vo-lbl">来源筛选</div>
      {engineItems.map((item) => {
        const selected = filters.engineFilter === item.value
        return (
          <button
            key={item.value}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            className="fl-vo-item"
            data-active={selected ? 'true' : 'false'}
            onClick={() => setBridgeFilterState({ engineFilter: item.value }, { persist: true })}
          >
            <span>{item.label}</span>
            {selected && <IconCheck size={12} />}
          </button>
        )
      })}

      <div className="fl-vo-sep" role="separator" />
      <div className="fl-vo-lbl">状态筛选</div>
      {statusItems.map((item) => {
        const selected = (filters.statusFilter || 'all') === item.value
        return (
          <button
            key={item.value}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            className="fl-vo-item"
            data-active={selected ? 'true' : 'false'}
            onClick={() => setStatusFilter(item.value, { persist: true })}
          >
            <span>{item.label}</span>
            {selected && <IconCheck size={12} />}
          </button>
        )
      })}

      <div className="fl-vo-sep" role="separator" />
      <div className="fl-vo-lbl" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span>标签筛选</span>
        {activeTags.length > 0 && (
          <button
            type="button"
            onClick={() => setTagFilter([], { persist: true })}
            style={{ border: 0, background: 'transparent', color: ACCENT, fontSize: 11, cursor: 'pointer', padding: 0 }}
          >
            清除
          </button>
        )}
      </div>
      <div
        data-fl-vo-tags="true"
        style={{ display: 'flex', flexWrap: 'wrap', gap: 4, padding: '2px 8px 6px' }}
      >
        {tags.map((tag) => {
          const selected = activeTags.includes(tag.id)
          return (
            <button
              key={tag.id}
              type="button"
              aria-pressed={selected}
              className="fl-tag-chip"
              data-color={tag.color || 'blue'}
              data-active={selected ? 'true' : 'false'}
              onClick={() => toggleTagFilter(tag.id, { persist: true })}
              style={{
                cursor: 'pointer',
                outline: selected ? '1.5px solid ' + ACCENT : 'none',
              }}
            >
              {tag.label}
            </button>
          )
        })}
      </div>

      <div className="fl-vo-sep" role="separator" />
      <div className="fl-vo-lbl">同步开关</div>
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={filters.syncAcp !== false}
        className="fl-vo-item"
        data-active={filters.syncAcp !== false ? 'true' : 'false'}
        onClick={() => setEngineSyncToggle('acp', filters.syncAcp === false, { persist: true })}
      >
        <span>同步 ACP</span>
        {filters.syncAcp !== false && <IconCheck size={12} />}
      </button>

      <button
        type="button"
        className="fl-vo-item"
        aria-expanded={hiddenOpen}
        data-fl-vo-hidden-toggle="true"
        onClick={() => setHiddenOpen((v) => !v)}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {hiddenOpen ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
          <span>已隐藏项 ({hiddenList.length})</span>
        </span>
      </button>

      {hiddenOpen && (
        <div
          data-fl-vo-hidden-drawer="true"
          style={{ display: 'grid', gap: 3, padding: '2px 8px 6px', maxHeight: 132, overflowY: 'auto' }}
        >
          {hiddenList.length === 0 ? (
            <div style={{ fontSize: 11, color: TEXT_SECONDARY, padding: '2px 2px' }}>暂无已隐藏项</div>
          ) : (
            hiddenList.map((item) => (
              <div
                key={`${item.kind}:${item.key}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  fontSize: 11,
                  padding: '2px 0',
                }}
              >
                <span
                  title={item.key}
                  style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, color: TEXT_SECONDARY }}
                >
                  {item.kind === 'workspace' ? shortWorkspaceLabel(item.key) : item.key}
                </span>
                <button
                  type="button"
                  onClick={() => void unhideBridgedItem(item.kind, item.key)}
                  style={{
                    border: '1px solid ' + BORDER_SUBTLE,
                    borderRadius: 4,
                    background: SOLID_SURFACE,
                    color: TEXT_PRIMARY,
                    fontSize: 10.5,
                    padding: '1px 6px',
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  恢复
                </button>
              </div>
            ))
          )}
        </div>
      )}

      <div className="fl-vo-sep" role="separator" />
      <button
        type="button"
        role="menuitem"
        className="fl-vo-item"
        data-fl-vo-open-hub="true"
        onClick={() => {
          onRequestClose?.()
          onOpenSyncHub?.()
        }}
      >
        <span>工作区同步与管理…</span>
        <IconChevronRight size={12} />
      </button>
    </div>
  )
}

function isOfficialViewOptionsMenu(el, recentTriggerClick = false) {
  if (!el || typeof el.getAttribute !== 'function') return false
  if (el.getAttribute('role') !== 'menu') return false
  const text = String(el.textContent ?? '')
  if (text.includes('分组方式') || text.includes('排序方式') || text.includes('筛选会话')) {
    return true
  }
  return Boolean(recentTriggerClick && el.querySelector?.('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'))
}

function findOpenViewOptionsMenu(doc, recentTriggerClick = false) {
  if (!doc?.querySelectorAll) return null
  const menus = doc.querySelectorAll('[role="menu"]')
  for (let i = menus.length - 1; i >= 0; i -= 1) {
    const candidate = menus[i]
    if (isOfficialViewOptionsMenu(candidate, recentTriggerClick)) return candidate
  }
  return null
}

export function FleetViewOptionsIntegrator({ onOpenSyncHub }) {
  const [portalHost, setPortalHost] = useState(null)
  const triggerAtRef = useRef(0)
  const mountElRef = useRef(null)

  useEffect(() => {
    ensureFleetStyles()
    const doc = globalThis.document
    if (!doc?.body) return undefined

    const cleanupMount = () => {
      if (mountElRef.current) {
        try { mountElRef.current.remove() } catch { /* ignore */ }
        mountElRef.current = null
      }
      setPortalHost(null)
    }

    const syncMenuHost = () => {
      const recentClick = Date.now() - triggerAtRef.current < 1500
      const menu = findOpenViewOptionsMenu(doc, recentClick)
      if (!menu) {
        if (mountElRef.current) cleanupMount()
        return
      }
      if (mountElRef.current && mountElRef.current.parentNode === menu) {
        return
      }
      if (mountElRef.current) {
        try { mountElRef.current.remove() } catch { /* ignore */ }
      }
      const container = doc.createElement('div')
      container.setAttribute('data-fl-view-options-portal', 'true')
      menu.appendChild(container)
      mountElRef.current = container
      setPortalHost(container)
    }

    const handleClick = (event) => {
      const target = event?.target
      const trigger = target && typeof target.closest === 'function'
        ? target.closest('button[aria-label="视图选项"], button[title="视图选项"]')
        : null
      if (trigger) {
        triggerAtRef.current = Date.now()
        setTimeout(syncMenuHost, 0)
      }
    }

    doc.addEventListener('click', handleClick, true)
    const ObserverCtor = globalThis.MutationObserver
    const observer = typeof ObserverCtor === 'function'
      ? new ObserverCtor(() => syncMenuHost())
      : null
    observer?.observe?.(doc.body, { childList: true, subtree: true })
    syncMenuHost()

    return () => {
      doc.removeEventListener('click', handleClick, true)
      observer?.disconnect?.()
      cleanupMount()
    }
  }, [])

  const closeMenu = () => {
    try {
      const doc = globalThis.document
      if (doc && typeof globalThis.KeyboardEvent === 'function') {
        doc.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      }
    } catch { /* ignore */ }
    setPortalHost(null)
  }

  if (!portalHost || typeof createPortal !== 'function') return null
  return createPortal(
    <FleetViewOptionsPanel onOpenSyncHub={onOpenSyncHub} onRequestClose={closeMenu} />,
    portalHost,
  )
}

/** @deprecated Replaced by FleetViewOptionsIntegrator mounted on shell.overlay */
export function FleetWorkspaceFilterAction() {
  return null
}

export function isBridgeSession(sessionId) {
  return Boolean(getRawBindingForSession(sessionId))
}
