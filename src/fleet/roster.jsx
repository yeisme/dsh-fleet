/**
 * Compact macOS Sequoia Attention-first & Interactive Tree Sidebar (Roster) for Fleet V8.
 * Features:
 *  - Condensed 2-row Sequoia header (Row 1: Search + Spawn `+` icon + Bot icon;
 *    Row 2: Attention|Tree segmented + Host picker + Hide Shell icon toggle +
 *    contextual `仅看需要我` toggle when blocked/unread/stalled exist) — reclaims ~150px vertical space.
 *  - Calm gray status dot for raw non-agent shells (`dsh-fleet-dot--shell dsh-fleet-dot--idle`), NEVER red/error.
 *  - Upgraded row iconography (`IconStar`, `IconEdit`, `IconPin`, `IconTerminal`, `IconServer`, `IconGitBranch`).
 *  - Inline double-click / F2 / hover-button rename, persisted Pin/Favorite, and full ARIA keyboard tree nav.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ATTENTION_GROUPS,
  attentionGroup,
  formatElapsed,
  isStalled,
  isUnread,
  sortByAttention,
} from '../../shared/fleet/attention.js'
import {
  AgentGlyph,
  IconArrowUp,
  IconBot,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconEdit,
  IconEyeOff,
  IconFilter,
  IconFolder,
  IconGitBranch,
  IconLayout,
  IconLock,
  IconPin,
  IconPlus,
  IconQueue,
  IconSearch,
  IconServer,
  IconStar,
  IconStop,
  IconTerminal,
  IconUnlock,
  IconWorktree,
} from './icons.jsx'
import { WithTaskHover, paneDisplayTitle, paneWorkBrief } from './hover-card.jsx'
import { AppleSelect } from '../ui/primitives/apple-select.jsx'

export const POLICY_OPTIONS = [
  { value: 'all', label: '全部可写' },
  { value: 'dsh-only', label: '仅 DSH 创建' },
  { value: 'read-only', label: '只读锁定' },
]

const PINNED_STORAGE_KEY = 'dsh-fleet:pinned-panes'
const HIDE_SHELLS_STORAGE_KEY = 'dsh-fleet:hide-shells'
const BOTS_HOST_VALUE = '__bots__'

function loadPinnedSet() {
  try {
    const raw = globalThis.localStorage?.getItem(PINNED_STORAGE_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return new Set(parsed.filter((id) => typeof id === 'string' && id.trim()))
  } catch { /* ignore storage errors */ }
  return new Set()
}

function savePinnedSet(set) {
  try {
    globalThis.localStorage?.setItem(PINNED_STORAGE_KEY, JSON.stringify([...set]))
  } catch { /* ignore storage errors */ }
}

function loadHideShells() {
  try {
    const raw = globalThis.localStorage?.getItem(HIDE_SHELLS_STORAGE_KEY)
    return raw === '1' || raw === 'true'
  } catch {
    return false
  }
}

function saveHideShells(flag) {
  try {
    globalThis.localStorage?.setItem(HIDE_SHELLS_STORAGE_KEY, flag ? '1' : '0')
  } catch { /* ignore storage errors */ }
}

function isShellPane(pane) {
  if (!pane) return true
  if (pane.agent === null || pane.agent === undefined || pane.agent === '') return true
  if (typeof pane.agent === 'object' && !pane.agent.kind && !pane.agent.display && !pane.agent.name) return true
  return false
}

export function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

export function machineKeyOf(pane) {
  if (!pane) return 'local'
  if (typeof pane.machine === 'string' && pane.machine.trim() && pane.machine !== 'local') {
    return pane.machine.trim()
  }
  if (typeof pane.id === 'string' && pane.id.startsWith('m:')) {
    const parts = pane.id.split(':')
    if (parts[1]) return parts[1]
  }
  return 'local'
}

export function dotClassFor(pane, now) {
  // Raw non-agent shells ALWAYS render calm muted gray — never red/error.
  if (isShellPane(pane)) return 'dsh-fleet-dot dsh-fleet-dot--shell dsh-fleet-dot--idle'
  if (pane.status === 'blocked') return 'dsh-fleet-dot dsh-fleet-dot--blocked'
  if (pane.status === 'working') {
    return isStalled(pane, now)
      ? 'dsh-fleet-dot dsh-fleet-dot--stalled'
      : 'dsh-fleet-dot dsh-fleet-dot--working'
  }
  if (pane.status === 'done') return 'dsh-fleet-dot dsh-fleet-dot--done'
  if (pane.status === 'idle') return 'dsh-fleet-dot dsh-fleet-dot--idle'
  return 'dsh-fleet-dot dsh-fleet-dot--unknown'
}

export function statusLabelFor(pane, now, seen) {
  if (isShellPane(pane)) return '终端'
  if (pane.status === 'blocked') return '等你处理'
  if (pane.status === 'working') return isStalled(pane, now) ? '停滞 >3m' : '运行中'
  if (pane.status === 'done') return isUnread(pane, seen) ? '已完成 · 未读' : '已完成'
  if (pane.status === 'idle') return '空闲'
  return '未识别'
}

/** Aggregate live status counts across a subtree's panes for collapsed parent rollups. */
export function computeStatusRollup(panes = [], now = Date.now()) {
  const out = { total: 0, working: 0, blocked: 0, stalled: 0, done: 0, idle: 0, shells: 0 }
  for (const pane of panes) {
    if (!pane) continue
    out.total += 1
    if (isShellPane(pane)) {
      out.shells += 1
      out.idle += 1
      continue
    }
    if (pane.status === 'blocked') out.blocked += 1
    else if (pane.status === 'working') {
      if (pane.stalled === true || isStalled(pane, now)) out.stalled += 1
      else out.working += 1
    } else if (pane.status === 'done') out.done += 1
    else out.idle += 1
  }
  return out
}

/** Build flat visible tree item descriptors for full ARIA keyboard tree navigation. */
export function buildVisibleRosterTreeItems(treeHosts = [], collapsedKeys = new Set()) {
  const items = []
  for (const host of treeHosts) {
    const hostId = `h:${host.key}`
    const hostExpanded = !collapsedKeys.has(hostId)
    const firstWsId = host.workspaces[0] ? `w:${host.workspaces[0].key}` : null
    items.push({
      id: hostId,
      kind: 'host',
      parentId: null,
      isExpandable: host.workspaces.length > 0,
      expanded: hostExpanded,
      firstChildId: hostExpanded ? firstWsId : null,
      paneId: null,
    })
    if (!hostExpanded) continue

    for (const ws of host.workspaces) {
      const wsId = `w:${ws.key}`
      const wsExpanded = !collapsedKeys.has(wsId)
      const hasMultiTabs = ws.tabs.length > 1
      const firstWsChildId = hasMultiTabs
        ? (ws.tabs[0] ? `t:${ws.tabs[0].key}` : null)
        : (ws.tabs[0]?.panes[0] ? `p:${ws.tabs[0].panes[0].id}` : null)
      items.push({
        id: wsId,
        kind: 'workspace',
        parentId: hostId,
        isExpandable: ws.paneCount > 0,
        expanded: wsExpanded,
        firstChildId: wsExpanded ? firstWsChildId : null,
        paneId: null,
      })
      if (!wsExpanded) continue

      for (const tab of ws.tabs) {
        if (hasMultiTabs) {
          const tabId = `t:${tab.key}`
          const tabExpanded = !collapsedKeys.has(tabId)
          items.push({
            id: tabId,
            kind: 'tab',
            parentId: wsId,
            isExpandable: tab.panes.length > 0,
            expanded: tabExpanded,
            firstChildId: tabExpanded && tab.panes[0] ? `p:${tab.panes[0].id}` : null,
            paneId: null,
          })
          if (!tabExpanded) continue
          for (const pane of tab.panes) {
            items.push({
              id: `p:${pane.id}`,
              kind: 'pane',
              parentId: tabId,
              isExpandable: false,
              expanded: false,
              firstChildId: null,
              paneId: pane.id,
            })
          }
        } else {
          for (const pane of tab.panes) {
            items.push({
              id: `p:${pane.id}`,
              kind: 'pane',
              parentId: wsId,
              isExpandable: false,
              expanded: false,
              firstChildId: null,
              paneId: pane.id,
            })
          }
        }
      }
    }
  }
  return items
}

function TreeStatusRollup({ rollup }) {
  if (!rollup) return null
  const pendingCount = rollup.blocked + rollup.stalled
  const parts = []
  if (rollup.working > 0) {
    parts.push({ key: 'working', dot: 'dsh-fleet-dot dsh-fleet-dot--working', text: `${rollup.working} 运行` })
  }
  if (pendingCount > 0) {
    parts.push({
      key: 'pending',
      dot: rollup.blocked > 0 ? 'dsh-fleet-dot dsh-fleet-dot--blocked' : 'dsh-fleet-dot dsh-fleet-dot--stalled',
      text: `${pendingCount} 待处理`,
    })
  }
  if (parts.length === 0 && rollup.done > 0) {
    parts.push({ key: 'done', dot: 'dsh-fleet-dot dsh-fleet-dot--done', text: `${rollup.done} 完成` })
  }

  return (
    <span className="dsh-fleet-tree-rollup dsh-fleet-num">
      {parts.length > 0 ? (
        parts.map((part) => (
          <span key={part.key} className="dsh-fleet-tree-rollup-item">
            <span className={part.dot} />
            <span>{part.text}</span>
          </span>
        ))
      ) : (
        <span className="dsh-fleet-tree-rollup-count">{rollup.total}</span>
      )}
    </span>
  )
}

export const ROSTER_WINDOW_THRESHOLD = 48
const ROSTER_ROW_ESTIMATE_HEIGHT = 54
const ROSTER_HEADER_ESTIMATE_HEIGHT = 28

/** Build a contract-valid batch action payload for `api.batch` / `onBatchAction`. */
export function buildBatchPayload(action, paneIds = [], extra = {}) {
  const uniqueIds = [...new Set(
    (Array.isArray(paneIds) ? paneIds : [])
      .map((id) => String(id ?? '').trim())
      .filter(Boolean),
  )]
  const payload = {
    action: String(action || 'inspect'),
    paneIds: uniqueIds,
    confirm: true,
  }
  if (typeof extra?.text === 'string' && extra.text.trim() !== '') {
    payload.text = extra.text.trim()
  }
  return payload
}

/**
 * Shallow comparator for memoized RosterRow.
 * Compares key pane state fields plus derived stalled/unread/elapsed display state
 * so unrelated updates and 5s clock ticks skip re-rendering untouched rows.
 */
export function areRosterRowPropsEqual(prev, next) {
  if (prev.selected !== next.selected) return false
  if (prev.pinned !== next.pinned) return false
  if (prev.editing !== next.editing) return false
  if (prev.titleOverride !== next.titleOverride) return false
  if (prev.inTree !== next.inTree) return false
  if (prev.treeNodeId !== next.treeNodeId) return false
  if (prev.treeFocused !== next.treeFocused) return false
  if (prev.batchMode !== next.batchMode) return false
  if (prev.batchSelected !== next.batchSelected) return false

  const p = prev.pane
  const n = next.pane
  if (p !== n) {
    if (!p || !n) return false
    if (p.id !== n.id) return false
    if (p.status !== n.status) return false
    if (p.revision !== n.revision) return false
    if (p.title !== n.title) return false
    if (p.sessionTitle !== n.sessionTitle) return false
    if (p.taskBrief !== n.taskBrief) return false
    if (p.summary !== n.summary) return false
    if (p.branch !== n.branch) return false
    if (p.worktree !== n.worktree) return false
    if (p.writable !== n.writable) return false
    if (p.stateSince !== n.stateSince) return false
    if (p.completionSeq !== n.completionSeq) return false
    if (p.agent?.kind !== n.agent?.kind) return false
    if (p.agent?.name !== n.agent?.name) return false
  }

  const prevStalled = Boolean(p?.stalled || isStalled(p, prev.now))
  const nextStalled = Boolean(n?.stalled || isStalled(n, next.now))
  if (prevStalled !== nextStalled) return false

  const prevUnread = isUnread(p, prev.seen)
  const nextUnread = isUnread(n, next.seen)
  if (prevUnread !== nextUnread) return false

  const prevElapsed = p?.stateSince != null ? formatElapsed(prev.now - p.stateSince) : ''
  const nextElapsed = n?.stateSince != null ? formatElapsed(next.now - n.stateSince) : ''
  if (prevElapsed !== nextElapsed) return false

  return true
}

/**
 * Lightweight scroll windowing calculation for large rosters (> 48 visible rows).
 * Keeps <= threshold rows unwindowed (zero DOM overhead) and slices > threshold
 * with top/bottom spacer heights so 100+ panes stay 60fps.
 */
export function computeRosterWindow(
  items = [],
  {
    scrollTop = 0,
    viewportHeight = 640,
    overscan = 6,
    threshold = ROSTER_WINDOW_THRESHOLD,
  } = {},
) {
  const list = Array.isArray(items) ? items : []
  let paneCount = 0
  let totalHeight = 0
  const offsets = new Array(list.length + 1)
  offsets[0] = 0
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]
    const isHeader = item && typeof item === 'object' && (item.kind === 'header' || item.kind === 'toggle')
    if (!isHeader) paneCount += 1
    const h = (item && typeof item === 'object' && Number.isFinite(item.height) && item.height > 0)
      ? item.height
      : (isHeader ? ROSTER_HEADER_ESTIMATE_HEIGHT : ROSTER_ROW_ESTIMATE_HEIGHT)
    totalHeight += h
    offsets[i + 1] = totalHeight
  }

  if (paneCount <= threshold) {
    return {
      windowed: false,
      startIndex: 0,
      endIndex: list.length,
      topPad: 0,
      bottomPad: 0,
      totalHeight,
      visibleItems: list,
      paneCount,
    }
  }

  const safeTop = Math.max(0, Number(scrollTop) || 0)
  const safeHeight = Math.max(120, Number(viewportHeight) || 640)
  const safeBottom = safeTop + safeHeight

  // Binary search first item with bottom > safeTop
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (offsets[mid + 1] <= safeTop) lo = mid + 1
    else hi = mid
  }
  const startIndex = Math.max(0, lo - overscan)

  // Binary search first item with top >= safeBottom
  lo = startIndex
  hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (offsets[mid] < safeBottom) lo = mid + 1
    else hi = mid
  }
  const endIndex = Math.min(list.length, lo + overscan)

  const topPad = offsets[startIndex] || 0
  const bottomPad = Math.max(0, totalHeight - (offsets[endIndex] || totalHeight))
  return {
    windowed: true,
    startIndex,
    endIndex,
    topPad,
    bottomPad,
    totalHeight,
    visibleItems: list.slice(startIndex, endIndex),
    paneCount,
  }
}

export const RosterRow = memo(function RosterRow({
  pane,
  selected,
  pinned = false,
  editing = false,
  titleOverride = null,
  now,
  seen,
  inTree = false,
  treeNodeId = null,
  treeFocused = false,
  treeNodeRef = null,
  onTreeFocus = null,
  batchMode = false,
  batchSelected = false,
  onToggleBatchSelect = null,
  onSelect,
  onTogglePin = null,
  onStartRename = null,
  onCommitRename = null,
  onCancelRename = null,
  onPinRight = null,
  onOpenTerminal = null,
  onContextMenu = null,
}) {
  const baseTitle = titleOverride || paneDisplayTitle(pane)
  const brief = paneWorkBrief(pane)
  const elapsed = formatElapsed(now - pane.stateSince)
  const label = statusLabelFor(pane, now, seen)
  const isBot = isBotPane(pane)
  const isShell = isShellPane(pane)
  const machineKey = machineKeyOf(pane)
  const isRemote = Boolean(pane.isRemote || machineKey !== 'local')
  const [draft, setDraft] = useState(baseTitle)
  const inputRef = useRef(null)

  useEffect(() => {
    if (editing) {
      setDraft(baseTitle)
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      })
    }
  }, [editing, baseTitle])

  const commit = () => {
    const clean = draft.trim()
    if (clean && clean !== baseTitle) {
      onCommitRename?.(pane.id, clean)
    } else {
      onCancelRename?.()
    }
  }

  const rowClass = [
    'dsh-fleet-row',
    selected ? 'dsh-fleet-row--selected' : '',
    !isShell && pane.status === 'blocked' ? 'dsh-fleet-row--blocked' : '',
    isShell ? 'dsh-fleet-row--shell' : '',
    pinned ? 'dsh-fleet-row--pinned' : '',
    inTree ? 'dsh-fleet-tree-node' : '',
    treeFocused ? 'dsh-fleet-tree-node--focused' : '',
  ].filter(Boolean).join(' ')

  const subText = brief || pane.workspaceLabel || (pane.agent?.kind ?? '交互 Shell')
  const hasQuickActions = Boolean(onStartRename || onPinRight || onOpenTerminal)

  return (
    <WithTaskHover
      pane={pane}
      now={now}
      disabled={editing}
      onSelect={onSelect}
      onPinRight={onPinRight}
      onOpenTerminal={onOpenTerminal}
      placement="right"
    >
      <div
        ref={treeNodeRef}
        role={inTree ? 'treeitem' : 'button'}
        tabIndex={inTree ? (treeFocused ? 0 : -1) : 0}
        className={rowClass}
        style={batchMode && batchSelected ? { boxShadow: 'inset 0 0 0 1px var(--fleet-accent)' } : undefined}
        onClick={() => {
          if (editing) return
          onTreeFocus?.(treeNodeId)
          if (batchMode && typeof onToggleBatchSelect === 'function') {
            onToggleBatchSelect(pane.id)
            return
          }
          onSelect(pane.id)
        }}
        onFocus={() => {
          if (inTree && treeNodeId) onTreeFocus?.(treeNodeId)
        }}
        onKeyDown={(e) => {
          if (editing) return
          if (!inTree && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
            if (batchMode && typeof onToggleBatchSelect === 'function') {
              onToggleBatchSelect(pane.id)
              return
            }
            onSelect(pane.id)
          }
          if (e.key === 'F2' && onStartRename) {
            e.preventDefault()
            e.stopPropagation()
            onStartRename(pane.id)
          }
        }}
        onContextMenu={(e) => onContextMenu?.(e, pane)}
        aria-current={!inTree && selected ? 'true' : undefined}
        aria-selected={inTree ? selected : undefined}
        data-fleet-pane-id={pane.id}
        data-tree-node-id={treeNodeId || undefined}
        data-batch-selected={batchMode && batchSelected ? 'true' : undefined}
      >
        {/* Line 1: [Batch Checkbox?] [Status Dot] [AgentGlyph / Shell Terminal] [Crisp sessionTitle] [Pin Star] [Elapsed / Hover Quick Actions] */}
        <div className="dsh-fleet-row-top">
          {batchMode && (
            <input
              type="checkbox"
              className="dsh-fleet-batch-checkbox"
              checked={batchSelected}
              aria-label={`选择会话 ${baseTitle}`}
              onClick={(e) => e.stopPropagation()}
              onChange={() => onToggleBatchSelect?.(pane.id)}
              style={{
                margin: 0,
                width: 13,
                height: 13,
                accentColor: 'var(--fleet-accent)',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            />
          )}
          <span className={dotClassFor(pane, now)} title={label} aria-label={label} />
          {isShell ? (
            <IconTerminal size={13} style={{ color: 'var(--fleet-text-3)' }} />
          ) : (
            <AgentGlyph
              kind={pane.agent?.kind}
              isBot={isBot}
              isRemote={isRemote}
              size={14}
            />
          )}

          {editing ? (
            <input
              ref={inputRef}
              type="text"
              className="dsh-fleet-row-rename-input"
              value={draft}
              aria-label={`重命名会话 ${baseTitle}`}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commit()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  onCancelRename?.()
                }
              }}
            />
          ) : (
            <span
              className="dsh-fleet-row-title"
              title={onStartRename ? `${baseTitle}（双击重命名）` : baseTitle}
              onDoubleClick={(e) => {
                if (!onStartRename) return
                e.preventDefault()
                e.stopPropagation()
                onStartRename(pane.id)
              }}
            >
              {baseTitle}
            </span>
          )}

          {!editing && (
            <div className="dsh-fleet-row-right">
              {onTogglePin && (
                <button
                  type="button"
                  className={`dsh-fleet-row-pin-btn${pinned ? ' dsh-fleet-row-pin-btn--pinned' : ''}`}
                  aria-label={pinned ? `取消置顶 ${baseTitle}` : `置顶 ${baseTitle}`}
                  aria-pressed={pinned}
                  title={pinned ? '取消置顶' : '置顶收藏'}
                  onClick={(e) => {
                    e.stopPropagation()
                    onTogglePin(pane.id)
                  }}
                >
                  <IconStar filled={pinned} size={11} />
                </button>
              )}

              <span className="dsh-fleet-row-time dsh-fleet-num">{elapsed}</span>

              {hasQuickActions && (
                <div className="dsh-fleet-row-quick-actions" role="group" aria-label="快捷操作">
                  {onStartRename && (
                    <button
                      type="button"
                      className="dsh-fleet-row-quick-btn"
                      title="重命名会话"
                      aria-label={`重命名会话 ${baseTitle}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onStartRename(pane.id)
                      }}
                    >
                      <IconEdit size={11} />
                    </button>
                  )}
                  {onPinRight && (
                    <button
                      type="button"
                      className="dsh-fleet-row-quick-btn"
                      title="钉到右栏"
                      aria-label={`钉到右栏 ${baseTitle}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onPinRight(pane.id)
                      }}
                    >
                      <IconPin size={11} />
                    </button>
                  )}
                  {onOpenTerminal && (
                    <button
                      type="button"
                      className="dsh-fleet-row-quick-btn"
                      title="打开交互终端"
                      aria-label={`打开交互终端 ${baseTitle}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onOpenTerminal(pane.id)
                      }}
                    >
                      <IconTerminal size={11} />
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Line 2: [1-line dimmed taskBrief / summary] + [compact inline branch/remote tag] */}
        <div className="dsh-fleet-row-sub">
          <span className="dsh-fleet-row-brief" title={subText}>
            {subText}
          </span>
          <span className="dsh-fleet-row-inline-tags">
            {isBot && (
              <span className="dsh-fleet-row-tag dsh-fleet-row-tag--bot">Bot</span>
            )}
            {isRemote && (
              <span className="dsh-fleet-row-tag dsh-fleet-row-tag--remote" title={`远程主机 ${machineKey}`}>
                <IconServer size={9} />
                <span>{machineKey}</span>
              </span>
            )}
            {pane.branch ? (
              <span className="dsh-fleet-row-tag dsh-fleet-row-tag--branch" title={`分支 ${pane.branch}`}>
                <IconGitBranch size={9} />
                <span>{pane.branch}</span>
              </span>
            ) : pane.worktree ? (
              <span className="dsh-fleet-row-tag dsh-fleet-row-tag--branch" title={`工作树 ${pane.worktree}`}>
                <IconWorktree size={9} />
                <span>{pane.worktree}</span>
              </span>
            ) : null}
            {!pane.writable && (
              <span className="dsh-fleet-row-readonly" title={pane.writableReason ?? '只读'}>
                <IconLock size={9} />
              </span>
            )}
          </span>
        </div>
      </div>
    </WithTaskHover>
  )
}, areRosterRowPropsEqual)

const PaneRow = RosterRow

export function Roster({
  state,
  machines = [],
  now,
  seen,
  selectedId,
  onSelect,
  searchInputRef,
  onSetPolicy,
  policyUpdating = false,
  onOpenBotDrawer,
  onOpenSpawnDrawer,
  onRenamePane = null,
  onPinRight = null,
  onOpenTerminal = null,
  onContextMenu = null,
  viewMode: controlledViewMode = null,
  onViewModeChange = null,
  renamePaneSignal = null,
  api = null,
  onBatchAction = null,
  onBatchHide = null,
}) {
  const [internalViewMode, setInternalViewMode] = useState('attention') // 'attention' | 'tree'
  const viewMode = controlledViewMode === 'tree' || controlledViewMode === 'attention'
    ? controlledViewMode
    : internalViewMode

  const setViewMode = useCallback((nextMode) => {
    setInternalViewMode(nextMode)
    onViewModeChange?.(nextMode)
  }, [onViewModeChange])

  const [search, setSearch] = useState('')
  const [hostFilter, setHostFilter] = useState('all')
  const [onlyNeedsMe, setOnlyNeedsMe] = useState(false)
  const [hideShells, setHideShells] = useState(loadHideShells)
  const [pinnedIds, setPinnedIds] = useState(loadPinnedSet)
  const [editingPaneId, setEditingPaneId] = useState(null)
  const [localTitleOverrides, setLocalTitleOverrides] = useState(() => ({}))
  const [idleExpanded, setIdleExpanded] = useState(false)
  const [shellsExpanded, setShellsExpanded] = useState(false)
  const [collapsedTreeKeys, setCollapsedTreeKeys] = useState(() => new Set())
  const [focusedTreeId, setFocusedTreeId] = useState(null)
  const [hoveredBranchKey, setHoveredBranchKey] = useState(null)
  const [batchMode, setBatchMode] = useState(false)
  const [batchSelectedIds, setBatchSelectedIds] = useState(() => new Set())
  const [batchBroadcastOpen, setBatchBroadcastOpen] = useState(false)
  const [batchBroadcastText, setBatchBroadcastText] = useState('')
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchHiddenIds, setBatchHiddenIds] = useState(() => new Set())
  const [batchNotice, setBatchNotice] = useState(null)

  const treeNodeRefs = useRef(new Map())
  const lastRenameSeqRef = useRef(0)
  const listRef = useRef(null)
  const batchInputRef = useRef(null)
  const scrollFrameRef = useRef(0)
  const [scrollMetrics, setScrollMetrics] = useState({ top: 0, height: 640 })

  const handleCancelRename = useCallback(() => setEditingPaneId(null), [])

  useEffect(() => () => {
    if (scrollFrameRef.current) cancelAnimationFrame(scrollFrameRef.current)
  }, [])

  // Allow external trigger (e.g., Command Palette「重命名当前会话」) to open inline rename
  useEffect(() => {
    if (!renamePaneSignal || !renamePaneSignal.seq || renamePaneSignal.seq === lastRenameSeqRef.current) return
    lastRenameSeqRef.current = renamePaneSignal.seq
    const targetId = renamePaneSignal.paneId || selectedId
    if (targetId) setEditingPaneId(targetId)
  }, [renamePaneSignal, selectedId])

  const rawPanes = state?.panes ?? []
  const panes = useMemo(
    () => (batchHiddenIds.size === 0 ? rawPanes : rawPanes.filter((p) => !batchHiddenIds.has(p.id))),
    [rawPanes, batchHiddenIds],
  )
  const policyWrite = state?.policy?.write ?? 'read-only'

  // Prune batch selection when panes disappear
  useEffect(() => {
    if (batchSelectedIds.size === 0) return
    const liveIds = new Set(panes.map((p) => p.id))
    setBatchSelectedIds((prev) => {
      let changed = false
      const next = new Set()
      for (const id of prev) {
        if (liveIds.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [panes, batchSelectedIds.size])

  const clearBatchSelection = useCallback(() => {
    setBatchSelectedIds(new Set())
    setBatchBroadcastOpen(false)
    setBatchBroadcastText('')
    setBatchNotice(null)
  }, [])

  const toggleBatchMode = useCallback(() => {
    setBatchMode((prev) => {
      const next = !prev
      if (!next) {
        setBatchSelectedIds(new Set())
        setBatchBroadcastOpen(false)
        setBatchBroadcastText('')
        setBatchNotice(null)
      }
      return next
    })
  }, [])

  const toggleBatchSelect = useCallback((paneId) => {
    if (!paneId) return
    setBatchNotice(null)
    setBatchSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(paneId)) next.delete(paneId)
      else next.add(paneId)
      return next
    })
  }, [])

  const selectedBatchIds = useMemo(
    () => [...batchSelectedIds],
    [batchSelectedIds],
  )

  const dispatchBatchAction = useCallback(async (action, extra = {}) => {
    if (batchBusy || selectedBatchIds.length === 0) return null
    const payload = buildBatchPayload(action, selectedBatchIds, extra)
    if (payload.paneIds.length === 0) return null
    setBatchBusy(true)
    setBatchNotice(null)
    try {
      let res = null
      if (typeof onBatchAction === 'function') {
        res = await onBatchAction(payload)
      } else if (typeof api?.batch?.runBatch === 'function') {
        res = await api.batch.runBatch(payload)
      } else {
        res = { ok: false, reason: 'unsupported', message: '批量操作通道暂不可用' }
      }
      if (res?.ok) {
        setBatchNotice({
          kind: 'success',
          text: action === 'prompt'
            ? `已向 ${payload.paneIds.length} 项广播指令`
            : `已向 ${payload.paneIds.length} 项发送中断`,
        })
        if (action === 'prompt') {
          setBatchBroadcastText('')
          setBatchBroadcastOpen(false)
        }
      } else {
        setBatchNotice({
          kind: 'error',
          text: res?.message || `批量操作失败：${res?.reason ?? 'unknown'}`,
        })
      }
      return res
    } finally {
      setBatchBusy(false)
    }
  }, [batchBusy, selectedBatchIds, onBatchAction, api])

  const handleBatchHideSelected = useCallback(async () => {
    if (batchBusy || selectedBatchIds.length === 0) return null
    const ids = [...selectedBatchIds]
    setBatchBusy(true)
    setBatchNotice(null)
    try {
      let res = null
      if (typeof onBatchHide === 'function') {
        res = await onBatchHide(ids)
      } else if (typeof api?.workspaceSync?.hideItem === 'function') {
        const results = await Promise.all(
          ids.map((id) => api.workspaceSync.hideItem({ kind: 'pane', key: id, sessionId: id })),
        )
        res = { ok: results.every((item) => item?.ok !== false), results }
      } else {
        res = { ok: true, localOnly: true }
      }
      if (res?.ok !== false) {
        setBatchHiddenIds((prev) => {
          const next = new Set(prev)
          for (const id of ids) next.add(id)
          return next
        })
        setBatchSelectedIds(new Set())
        setBatchBroadcastOpen(false)
        setBatchNotice({ kind: 'success', text: `已隐藏 ${ids.length} 项（进程仍在后台运行）` })
      } else {
        setBatchNotice({ kind: 'error', text: res?.message || '批量隐藏失败' })
      }
      return res
    } finally {
      setBatchBusy(false)
    }
  }, [batchBusy, selectedBatchIds, onBatchHide, api])

  const toggleHideShells = () => {
    setHideShells((prev) => {
      const next = !prev
      saveHideShells(next)
      return next
    })
  }

  const togglePinPane = useCallback((paneId) => {
    if (!paneId) return
    setPinnedIds((prev) => {
      const next = new Set(prev)
      if (next.has(paneId)) next.delete(paneId)
      else next.add(paneId)
      savePinnedSet(next)
      return next
    })
  }, [])

  const handleCommitRename = useCallback(async (paneId, nextTitle) => {
    setEditingPaneId(null)
    const clean = String(nextTitle || '').trim()
    if (!paneId || !clean) return
    setLocalTitleOverrides((prev) => ({ ...prev, [paneId]: clean }))
    if (typeof onRenamePane === 'function') {
      try {
        const res = await onRenamePane(paneId, clean)
        if (res && res.ok === false) {
          setLocalTitleOverrides((prev) => {
            const copy = { ...prev }
            delete copy[paneId]
            return copy
          })
        }
      } catch {
        setLocalTitleOverrides((prev) => {
          const copy = { ...prev }
          delete copy[paneId]
          return copy
        })
      }
    }
  }, [onRenamePane])

  const toggleTreeKey = useCallback((key) => {
    setCollapsedTreeKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const setTreeKeyCollapsed = useCallback((key, shouldCollapse) => {
    setCollapsedTreeKeys((prev) => {
      const has = prev.has(key)
      if (has === shouldCollapse) return prev
      const next = new Set(prev)
      if (shouldCollapse) next.add(key)
      else next.delete(key)
      return next
    })
  }, [])

  // Single compact Host options: 全部主机 (N) / 本机 / air / s101 (+ Bots when present)
  const hostOptions = useMemo(() => {
    const map = new Map()
    let botCount = 0
    let totalAgents = 0
    for (const pane of panes) {
      if (isShellPane(pane)) continue
      totalAgents += 1
      if (isBotPane(pane)) {
        botCount += 1
        continue
      }
      const key = machineKeyOf(pane)
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    for (const m of machines ?? []) {
      if (m?.label && m.fleetEnabled && !map.has(m.label)) {
        map.set(m.label, m.paneCount ?? 0)
      }
    }
    const localLabel = state?.machine?.label || '本机'
    const remoteKeys = [...map.keys()].filter((k) => k !== 'local').sort()
    const list = [
      { value: 'all', label: `全部主机 (${totalAgents})` },
      { value: 'local', label: `${localLabel} (${map.get('local') ?? 0})` },
      ...remoteKeys.map((k) => ({ value: k, label: `${k} (${map.get(k) ?? 0})` })),
    ]
    if (botCount > 0) {
      list.push({ value: BOTS_HOST_VALUE, label: `Bots (${botCount})` })
    }
    return list
  }, [panes, machines, state?.machine?.label])

  const effectiveHostFilter = hostOptions.some((opt) => opt.value === hostFilter) ? hostFilter : 'all'

  // Count panes needing attention (blocked, unread, or stalled) for contextual `仅看需要我` toggle
  const needsMeCount = useMemo(() => {
    let count = 0
    for (const pane of panes) {
      if (isShellPane(pane)) continue
      const g = attentionGroup(pane, { now, seen })
      if (g <= ATTENTION_GROUPS.stalled) count += 1
    }
    return count
  }, [panes, now, seen])

  const { pinnedPanes, groups, shells, filteredSorted } = useMemo(() => {
    const query = search.trim().toLowerCase()
    const filtered = panes.filter((pane) => {
      if (hideShells && isShellPane(pane)) return false
      if (effectiveHostFilter === BOTS_HOST_VALUE) {
        if (!isBotPane(pane)) return false
      } else if (effectiveHostFilter !== 'all') {
        if (isBotPane(pane) || machineKeyOf(pane) !== effectiveHostFilter) return false
      }
      if (query) {
        const hay = [
          pane.id,
          localTitleOverrides[pane.id],
          pane.sessionTitle,
          pane.title,
          pane.taskBrief,
          pane.cwd,
          pane.branch,
          pane.worktree,
          pane.workspaceLabel,
          pane.summary,
          pane.machine,
          pane.agent?.name,
          pane.agent?.kind,
          pane.agent?.display,
        ].filter(Boolean).join(' ').toLowerCase()
        if (!hay.includes(query)) return false
      }
      return true
    })

    const sorted = sortByAttention(filtered, { now, seen })
    const pinnedList = []
    const bucket = {
      blocked: [],
      unread: [],
      stalled: [],
      working: [],
      unknown: [],
      idle: [],
      shells: [],
    }

    for (const pane of sorted) {
      if (isShellPane(pane)) {
        if (pinnedIds.has(pane.id)) pinnedList.push(pane)
        else bucket.shells.push(pane)
        continue
      }
      const g = attentionGroup(pane, { now, seen })
      if (g === ATTENTION_GROUPS.shell) {
        if (pinnedIds.has(pane.id)) pinnedList.push(pane)
        else bucket.shells.push(pane)
        continue
      }
      if (onlyNeedsMe && g > ATTENTION_GROUPS.stalled) continue
      if (pinnedIds.has(pane.id)) {
        pinnedList.push(pane)
        continue
      }
      if (g === ATTENTION_GROUPS.blocked) bucket.blocked.push(pane)
      else if (g === ATTENTION_GROUPS.unread) bucket.unread.push(pane)
      else if (g === ATTENTION_GROUPS.stalled) bucket.stalled.push(pane)
      else if (g === ATTENTION_GROUPS.working) bucket.working.push(pane)
      else if (g === ATTENTION_GROUPS.unknown) bucket.unknown.push(pane)
      else bucket.idle.push(pane)
    }

    const visibleForTree = onlyNeedsMe
      ? sorted.filter((p) => !isShellPane(p) && attentionGroup(p, { now, seen }) <= ATTENTION_GROUPS.stalled)
      : sorted

    return {
      pinnedPanes: pinnedList,
      groups: [
        { key: 'blocked', label: '等你处理', items: bucket.blocked, collapsible: false },
        { key: 'unread', label: '已完成 · 未读', items: bucket.unread, collapsible: false },
        { key: 'stalled', label: '停滞 >3m', items: bucket.stalled, collapsible: false },
        { key: 'working', label: '运行中', items: bucket.working, collapsible: false },
        { key: 'unknown', label: '未识别', items: bucket.unknown, collapsible: false },
        { key: 'idle', label: '空闲 / 已读', items: bucket.idle, collapsible: true },
      ],
      shells: bucket.shells,
      filteredSorted: visibleForTree,
    }
  }, [panes, hideShells, effectiveHostFilter, search, onlyNeedsMe, now, seen, pinnedIds, localTitleOverrides])

  // Tree hierarchy: Host -> Workspace/Worktree -> Tab -> Pane (with live status rollups at every level)
  const treeHosts = useMemo(() => {
    const hosts = new Map()
    for (const pane of filteredSorted) {
      const hostKey = machineKeyOf(pane)
      const hostLabel = hostKey === 'local' ? (state?.machine?.label || '本机') : hostKey
      if (!hosts.has(hostKey)) {
        hosts.set(hostKey, {
          key: hostKey,
          label: hostLabel,
          isRemote: hostKey !== 'local',
          workspaces: new Map(),
          allPanes: [],
          paneCount: 0,
        })
      }
      const hostNode = hosts.get(hostKey)
      hostNode.paneCount += 1
      hostNode.allPanes.push(pane)

      const wsKey = `${pane.workspaceId || 'default'}::${pane.worktree || ''}`
      const wsLabel = pane.worktree
        ? `${pane.workspaceLabel || pane.workspaceId} · ${pane.worktree}`
        : (pane.workspaceLabel || pane.workspaceId || '默认工作区')
      if (!hostNode.workspaces.has(wsKey)) {
        hostNode.workspaces.set(wsKey, {
          key: `${hostKey}/${wsKey}`,
          label: wsLabel,
          worktree: pane.worktree || null,
          branch: pane.branch || null,
          tabs: new Map(),
          allPanes: [],
          paneCount: 0,
        })
      }
      const wsNode = hostNode.workspaces.get(wsKey)
      wsNode.paneCount += 1
      wsNode.allPanes.push(pane)

      const tabKey = pane.tabId || 'main'
      if (!wsNode.tabs.has(tabKey)) {
        wsNode.tabs.set(tabKey, {
          key: `${wsNode.key}/${tabKey}`,
          label: pane.tabLabel || tabKey,
          panes: [],
        })
      }
      wsNode.tabs.get(tabKey).panes.push(pane)
    }

    return [...hosts.values()]
      .sort((a, b) => (a.key === 'local' ? -1 : b.key === 'local' ? 1 : a.key.localeCompare(b.key)))
      .map((h) => ({
        ...h,
        rollup: computeStatusRollup(h.allPanes, now),
        workspaces: [...h.workspaces.values()].map((w) => ({
          ...w,
          rollup: computeStatusRollup(w.allPanes, now),
          tabs: [...w.tabs.values()].map((t) => ({
            ...t,
            rollup: computeStatusRollup(t.panes, now),
          })),
        })),
      }))
  }, [filteredSorted, state?.machine?.label, now])

  const visibleTreeItems = useMemo(
    () => buildVisibleRosterTreeItems(treeHosts, collapsedTreeKeys),
    [treeHosts, collapsedTreeKeys],
  )

  const effectiveFocusedTreeId = useMemo(() => {
    if (focusedTreeId && visibleTreeItems.some((it) => it.id === focusedTreeId)) return focusedTreeId
    if (selectedId && visibleTreeItems.some((it) => it.paneId === selectedId)) return `p:${selectedId}`
    return visibleTreeItems[0]?.id ?? null
  }, [focusedTreeId, visibleTreeItems, selectedId])

  const registerTreeNode = useCallback((id) => (el) => {
    if (el) treeNodeRefs.current.set(id, el)
    else treeNodeRefs.current.delete(id)
  }, [])

  const focusTreeNodeById = useCallback((id) => {
    if (!id) return
    setFocusedTreeId(id)
    requestAnimationFrame(() => {
      const el = treeNodeRefs.current.get(id)
      el?.focus?.()
      el?.scrollIntoView?.({ block: 'nearest' })
    })
  }, [])

  const handleTreeKeyDown = useCallback((e) => {
    if (editingPaneId) return
    const len = visibleTreeItems.length
    if (len === 0) return

    const curIdx = visibleTreeItems.findIndex((it) => it.id === effectiveFocusedTreeId)
    const idx = curIdx >= 0 ? curIdx : 0
    const cur = visibleTreeItems[idx]
    if (!cur) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      const next = visibleTreeItems[Math.min(len - 1, idx + 1)]
      if (next) focusTreeNodeById(next.id)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const prev = visibleTreeItems[Math.max(0, idx - 1)]
      if (prev) focusTreeNodeById(prev.id)
    } else if (e.key === 'Home') {
      e.preventDefault()
      e.stopPropagation()
      focusTreeNodeById(visibleTreeItems[0].id)
    } else if (e.key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      focusTreeNodeById(visibleTreeItems[len - 1].id)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      e.stopPropagation()
      if (cur.isExpandable && !cur.expanded) {
        setTreeKeyCollapsed(cur.id, false)
      } else if (cur.isExpandable && cur.expanded && cur.firstChildId) {
        focusTreeNodeById(cur.firstChildId)
      }
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      e.stopPropagation()
      if (cur.isExpandable && cur.expanded) {
        setTreeKeyCollapsed(cur.id, true)
      } else if (cur.parentId) {
        focusTreeNodeById(cur.parentId)
      }
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      if (cur.paneId) {
        onSelect(cur.paneId)
      } else if (cur.isExpandable) {
        toggleTreeKey(cur.id)
      }
    } else if (e.key === 'F2' && cur.paneId) {
      e.preventDefault()
      e.stopPropagation()
      setEditingPaneId(cur.paneId)
    }
  }, [editingPaneId, visibleTreeItems, effectiveFocusedTreeId, focusTreeNodeById, setTreeKeyCollapsed, toggleTreeKey, onSelect])

  const selectedInIdle = groups.find((g) => g.key === 'idle')?.items.some((p) => p.id === selectedId) ?? false
  const showIdle = idleExpanded || selectedInIdle || search.trim().length > 0
  const rawShellCount = panes.filter(isShellPane).length
  const showNeedsMeToggle = needsMeCount > 0 || onlyNeedsMe

  // Flatten attention rows so > 48 visible rows switch seamlessly to lightweight scroll windowing.
  const attentionFlatItems = useMemo(() => {
    const flat = []
    if (pinnedPanes.length > 0) {
      flat.push({ kind: 'header', key: 'hdr:pinned', label: '已置顶', count: pinnedPanes.length, pinnedHeader: true, height: ROSTER_HEADER_ESTIMATE_HEIGHT })
      for (const pane of pinnedPanes) {
        flat.push({ kind: 'pane', key: `pane:pin:${pane.id}`, pane, pinned: true, height: ROSTER_ROW_ESTIMATE_HEIGHT })
      }
    }
    for (const group of groups) {
      if (group.items.length === 0) continue
      if (group.collapsible) {
        flat.push({ kind: 'toggle', key: `tog:${group.key}`, groupKey: group.key, label: group.label, count: group.items.length, expanded: showIdle, height: ROSTER_HEADER_ESTIMATE_HEIGHT })
        if (showIdle) {
          for (const pane of group.items) {
            flat.push({ kind: 'pane', key: `pane:${group.key}:${pane.id}`, pane, pinned: pinnedIds.has(pane.id), height: ROSTER_ROW_ESTIMATE_HEIGHT })
          }
        }
      } else {
        flat.push({ kind: 'header', key: `hdr:${group.key}`, label: group.label, count: group.items.length, pinnedHeader: false, height: ROSTER_HEADER_ESTIMATE_HEIGHT })
        for (const pane of group.items) {
          flat.push({ kind: 'pane', key: `pane:${group.key}:${pane.id}`, pane, pinned: pinnedIds.has(pane.id), height: ROSTER_ROW_ESTIMATE_HEIGHT })
        }
      }
    }
    return flat
  }, [pinnedPanes, groups, showIdle, pinnedIds])

  const attentionWindow = useMemo(
    () => computeRosterWindow(attentionFlatItems, {
      scrollTop: scrollMetrics.top,
      viewportHeight: scrollMetrics.height,
      overscan: 6,
      threshold: ROSTER_WINDOW_THRESHOLD,
    }),
    [attentionFlatItems, scrollMetrics.top, scrollMetrics.height],
  )

  const handleListScroll = useCallback((event) => {
    if (!attentionWindow.windowed) return
    const target = event.currentTarget
    if (scrollFrameRef.current) return
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = 0
      const top = target.scrollTop
      const height = target.clientHeight || 640
      setScrollMetrics((prev) => (
        Math.abs(prev.top - top) < 8 && prev.height === height
          ? prev
          : { top, height }
      ))
    })
  }, [attentionWindow.windowed])

  useEffect(() => {
    if (!attentionWindow.windowed) return undefined
    const el = listRef.current
    if (!el) return undefined
    const syncSize = () => {
      const height = el.clientHeight || 640
      setScrollMetrics((prev) => (prev.height === height ? prev : { ...prev, height }))
    }
    syncSize()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(syncSize)
    ro.observe(el)
    return () => ro.disconnect()
  }, [attentionWindow.windowed])

  return (
    <aside className="dsh-fleet-roster dsh-fleet-roster--compact" aria-label="Agent 名册">
      {/* Compact 2-Row macOS Sequoia Sidebar Header */}
      <div className="dsh-fleet-roster-controls dsh-fleet-roster-controls--compact">
        {/* Row 1: Search input + compact `+` Spawn icon button + Bot button */}
        <div className="dsh-fleet-roster-head dsh-fleet-roster-row--primary">
          <div className="dsh-fleet-search-wrap">
            <IconSearch size={12} className="dsh-fleet-search-icon" />
            <input
              ref={searchInputRef}
              type="search"
              className="dsh-fleet-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索会话 / 目录 / 分支… (/)"
              aria-label="搜索 agent"
            />
          </div>
          <div className="dsh-fleet-roster-head-actions">
            <button
              type="button"
              className={`dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-roster-batch-toggle${batchMode ? ' dsh-fleet-btn--active' : ''}`}
              onClick={toggleBatchMode}
              aria-pressed={batchMode}
              aria-label={batchMode ? '退出批量选择' : '开启批量选择'}
              title={batchMode ? '退出批量多选控制' : '开启批量多选控制（广播 / 中断 / 隐藏）'}
              data-roster-batch-toggle=""
              style={{
                height: 26,
                padding: '0 7px',
                background: batchMode ? 'var(--fleet-btn-primary-bg)' : 'var(--fleet-bg-elev)',
                color: batchMode ? 'var(--fleet-btn-primary-fg)' : 'var(--fleet-text-2)',
                borderColor: batchMode ? 'var(--fleet-btn-primary-bg)' : 'var(--fleet-border)',
              }}
            >
              {batchMode ? <IconCheck size={11} /> : <IconQueue size={11} />}
              <span>批量</span>
            </button>
            {typeof onOpenSpawnDrawer === 'function' && (
              <button
                type="button"
                className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--icon dsh-fleet-roster-icon-btn"
                onClick={onOpenSpawnDrawer}
                aria-label="派发本地 Agent"
                title="一键派发本地 Agent（支持 Git Worktree 隔离）"
              >
                <IconPlus size={13} />
              </button>
            )}
            {typeof onOpenBotDrawer === 'function' && (
              <button
                type="button"
                className="dsh-fleet-btn dsh-fleet-btn--icon dsh-fleet-roster-icon-btn"
                onClick={onOpenBotDrawer}
                aria-label="接入外部 Bot"
                title="接入外部个人 Agent Bot"
              >
                <IconBot size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Row 2: 注意力|结构树 segmented + single Host picker + Hide Shell icon toggle + contextual 仅看需要我 */}
        <div className="dsh-fleet-roster-toolbar dsh-fleet-roster-row--secondary">
          <div className="dsh-fleet-segmented dsh-fleet-roster-segmented" role="tablist" aria-label="名册视图模式">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'attention'}
              className={`dsh-fleet-segmented-btn ${viewMode === 'attention' ? 'dsh-fleet-segmented-btn--active' : ''}`}
              onClick={() => setViewMode('attention')}
            >
              注意力
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'tree'}
              className={`dsh-fleet-segmented-btn ${viewMode === 'tree' ? 'dsh-fleet-segmented-btn--active' : ''}`}
              onClick={() => setViewMode('tree')}
            >
              结构树
            </button>
          </div>
          <AppleSelect className="dsh-fleet-select dsh-fleet-host-select" variant="compact" size="sm" style={{ minWidth: 78, maxWidth: 112, flex: '1 1 78px' }} value={effectiveHostFilter} onChange={setHostFilter} ariaLabel="按主机筛选" title="按主机筛选" options={hostOptions.map((opt) => ({ value: opt.value, label: opt.label }))} />

          <button
            type="button"
            className={`dsh-fleet-btn dsh-fleet-btn--icon dsh-fleet-hide-shells-btn${hideShells ? ' dsh-fleet-btn--active' : ''}`}
            onClick={toggleHideShells}
            aria-label={hideShells ? '显示空 Shell 面板' : '隐藏 Shell 面板'}
            aria-pressed={hideShells}
            title={hideShells ? `已隐藏普通终端 (${rawShellCount})，点击恢复` : `隐藏非 Agent 的普通终端 (${rawShellCount})`}
          >
            <IconTerminal size={12} />
          </button>

          {showNeedsMeToggle && (
            <button
              type="button"
              className={`dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-needs-me-btn${onlyNeedsMe ? ' dsh-fleet-btn--active' : ''}`}
              onClick={() => setOnlyNeedsMe((v) => !v)}
              aria-label="仅看需要我"
              aria-pressed={onlyNeedsMe}
              title={`仅看需要我处理 (${needsMeCount})`}
            >
              <IconFilter size={11} />
              <span className="dsh-fleet-num">{needsMeCount}</span>
            </button>
          )}
        </div>
      </div>

      <div
        ref={listRef}
        className="dsh-fleet-roster-list"
        onScroll={handleListScroll}
        data-roster-windowed={viewMode === 'attention' && attentionWindow.windowed ? 'true' : undefined}
        data-roster-visible-count={viewMode === 'attention' ? attentionWindow.paneCount : visibleTreeItems.length}
      >
        {viewMode === 'tree' ? (
          treeHosts.length === 0 ? (
            <div className="dsh-fleet-empty">
              <span>{onlyNeedsMe ? '当前没有需要你处理的 Agent' : '没有匹配的 Agent'}</span>
            </div>
          ) : (
            <div
              className="dsh-fleet-roster-tree dsh-fleet-tree-guides"
              role="tree"
              aria-label="舰队结构树"
              onKeyDown={handleTreeKeyDown}
              onMouseLeave={() => setHoveredBranchKey(null)}
            >
              {treeHosts.map((host) => {
                const hostNodeId = `h:${host.key}`
                const hostCollapsed = collapsedTreeKeys.has(hostNodeId)
                const hostFocused = effectiveFocusedTreeId === hostNodeId
                return (
                  <div
                    key={host.key}
                    className={`dsh-fleet-roster-tree-host${hoveredBranchKey === hostNodeId ? ' dsh-fleet-tree-branch--active' : ''}`}
                    onMouseEnter={() => setHoveredBranchKey(hostNodeId)}
                  >
                    <button
                      ref={registerTreeNode(hostNodeId)}
                      type="button"
                      role="treeitem"
                      tabIndex={hostFocused ? 0 : -1}
                      aria-expanded={!hostCollapsed}
                      data-tree-node-id={hostNodeId}
                      className={`dsh-fleet-roster-tree-toggle dsh-fleet-roster-tree-toggle--host dsh-fleet-tree-node${hostFocused ? ' dsh-fleet-tree-node--focused' : ''}`}
                      onClick={() => {
                        setFocusedTreeId(hostNodeId)
                        toggleTreeKey(hostNodeId)
                      }}
                      onFocus={() => setFocusedTreeId(hostNodeId)}
                    >
                      <span className="dsh-fleet-roster-tree-lead">
                        {hostCollapsed ? <IconChevronRight size={11} /> : <IconChevronDown size={11} />}
                        <IconServer size={12} />
                        <strong>{host.label}</strong>
                      </span>
                      {hostCollapsed ? (
                        <TreeStatusRollup rollup={host.rollup} />
                      ) : (
                        <span className="dsh-fleet-num">{host.paneCount}</span>
                      )}
                    </button>

                    {!hostCollapsed && (
                      <div
                        className={`dsh-fleet-tree-branch${hoveredBranchKey === hostNodeId ? ' dsh-fleet-tree-branch--active' : ''}`}
                        role="group"
                      >
                        {host.workspaces.map((ws) => {
                          const wsNodeId = `w:${ws.key}`
                          const wsCollapsed = collapsedTreeKeys.has(wsNodeId)
                          const wsFocused = effectiveFocusedTreeId === wsNodeId
                          const hasMultiTabs = ws.tabs.length > 1
                          return (
                            <div
                              key={ws.key}
                              className={`dsh-fleet-roster-tree-ws${hoveredBranchKey === wsNodeId ? ' dsh-fleet-tree-branch--active' : ''}`}
                              onMouseEnter={(e) => {
                                e.stopPropagation()
                                setHoveredBranchKey(wsNodeId)
                              }}
                            >
                              <button
                                ref={registerTreeNode(wsNodeId)}
                                type="button"
                                role="treeitem"
                                tabIndex={wsFocused ? 0 : -1}
                                aria-expanded={!wsCollapsed}
                                data-tree-node-id={wsNodeId}
                                className={`dsh-fleet-roster-tree-toggle dsh-fleet-roster-tree-toggle--ws dsh-fleet-tree-node${wsFocused ? ' dsh-fleet-tree-node--focused' : ''}`}
                                onClick={() => {
                                  setFocusedTreeId(wsNodeId)
                                  toggleTreeKey(wsNodeId)
                                }}
                                onFocus={() => setFocusedTreeId(wsNodeId)}
                              >
                                <span className="dsh-fleet-roster-tree-lead">
                                  {wsCollapsed ? <IconChevronRight size={11} /> : <IconChevronDown size={11} />}
                                  {ws.worktree ? <IconWorktree size={11} /> : <IconFolder size={11} />}
                                  <span>{ws.label}</span>
                                </span>
                                {wsCollapsed ? (
                                  <TreeStatusRollup rollup={ws.rollup} />
                                ) : (
                                  <span className="dsh-fleet-num">{ws.paneCount}</span>
                                )}
                              </button>

                              {!wsCollapsed && (
                                <div
                                  className={`dsh-fleet-tree-branch${hoveredBranchKey === wsNodeId ? ' dsh-fleet-tree-branch--active' : ''}`}
                                  role="group"
                                >
                                  {ws.tabs.map((tab) => {
                                    const tabNodeId = `t:${tab.key}`
                                    const tabCollapsed = hasMultiTabs && collapsedTreeKeys.has(tabNodeId)
                                    const tabFocused = effectiveFocusedTreeId === tabNodeId
                                    return (
                                      <div
                                        key={tab.key}
                                        className="dsh-fleet-roster-tree-tab"
                                        onMouseEnter={(e) => {
                                          if (!hasMultiTabs) return
                                          e.stopPropagation()
                                          setHoveredBranchKey(tabNodeId)
                                        }}
                                      >
                                        {hasMultiTabs && (
                                          <button
                                            ref={registerTreeNode(tabNodeId)}
                                            type="button"
                                            role="treeitem"
                                            tabIndex={tabFocused ? 0 : -1}
                                            aria-expanded={!tabCollapsed}
                                            data-tree-node-id={tabNodeId}
                                            className={`dsh-fleet-roster-tree-toggle dsh-fleet-roster-tree-toggle--tab dsh-fleet-tree-node${tabFocused ? ' dsh-fleet-tree-node--focused' : ''}`}
                                            onClick={() => {
                                              setFocusedTreeId(tabNodeId)
                                              toggleTreeKey(tabNodeId)
                                            }}
                                            onFocus={() => setFocusedTreeId(tabNodeId)}
                                          >
                                            <span className="dsh-fleet-roster-tree-lead">
                                              {tabCollapsed ? <IconChevronRight size={10} /> : <IconChevronDown size={10} />}
                                              <IconLayout size={10} />
                                              <span>{tab.label}</span>
                                            </span>
                                            {tabCollapsed ? (
                                              <TreeStatusRollup rollup={tab.rollup} />
                                            ) : (
                                              <span className="dsh-fleet-num">{tab.panes.length}</span>
                                            )}
                                          </button>
                                        )}

                                        {!tabCollapsed && (
                                          <div
                                            className={hasMultiTabs ? `dsh-fleet-tree-branch${hoveredBranchKey === tabNodeId ? ' dsh-fleet-tree-branch--active' : ''}` : undefined}
                                            role={hasMultiTabs ? 'group' : undefined}
                                          >
                                            {tab.panes.map((pane) => {
                                              const pNodeId = `p:${pane.id}`
                                              return (
                                                <PaneRow
                                                  key={pane.id}
                                                  pane={pane}
                                                  selected={pane.id === selectedId}
                                                  pinned={pinnedIds.has(pane.id)}
                                                  editing={editingPaneId === pane.id}
                                                  titleOverride={localTitleOverrides[pane.id] || null}
                                                  now={now}
                                                  seen={seen}
                                                  inTree
                                                  treeNodeId={pNodeId}
                                                  treeFocused={effectiveFocusedTreeId === pNodeId}
                                                  treeNodeRef={registerTreeNode(pNodeId)}
                                                  onTreeFocus={setFocusedTreeId}
                                                  batchMode={batchMode}
                                                  batchSelected={batchSelectedIds.has(pane.id)}
                                                  onToggleBatchSelect={toggleBatchSelect}
                                                  onSelect={onSelect}
                                                  onTogglePin={togglePinPane}
                                                  onStartRename={setEditingPaneId}
                                                  onCommitRename={handleCommitRename}
                                                  onCancelRename={handleCancelRename}
                                                  onPinRight={onPinRight}
                                                  onOpenTerminal={onOpenTerminal}
                                                  onContextMenu={onContextMenu}
                                                />
                                              )
                                            })}
                                          </div>
                                        )}
                                      </div>
                                    )
                                  })}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )
        ) : attentionWindow.windowed ? (
          <div className="dsh-fleet-roster-window" data-window-total={attentionWindow.paneCount}>
            {attentionWindow.topPad > 0 && (
              <div style={{ height: attentionWindow.topPad, flexShrink: 0 }} aria-hidden="true" />
            )}
            {attentionWindow.visibleItems.map((item) => {
              if (item.kind === 'header') {
                return (
                  <div className="dsh-fleet-group-header" key={item.key}>
                    {item.pinnedHeader ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <IconStar filled size={10} />
                        <span>{item.label}</span>
                      </span>
                    ) : (
                      <span>{item.label}</span>
                    )}
                    <span className="dsh-fleet-num">{item.count}</span>
                  </div>
                )
              }
              if (item.kind === 'toggle') {
                return (
                  <button
                    key={item.key}
                    type="button"
                    className="dsh-fleet-group-toggle"
                    onClick={() => setIdleExpanded((v) => !v)}
                    aria-expanded={item.expanded}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {item.expanded ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
                      <span>{item.label}</span>
                    </span>
                    <span className="dsh-fleet-num">{item.count}</span>
                  </button>
                )
              }
              const pane = item.pane
              return (
                <RosterRow
                  key={item.key}
                  pane={pane}
                  selected={pane.id === selectedId}
                  pinned={item.pinned}
                  editing={editingPaneId === pane.id}
                  titleOverride={localTitleOverrides[pane.id] || null}
                  now={now}
                  seen={seen}
                  batchMode={batchMode}
                  batchSelected={batchSelectedIds.has(pane.id)}
                  onToggleBatchSelect={toggleBatchSelect}
                  onSelect={onSelect}
                  onTogglePin={togglePinPane}
                  onStartRename={setEditingPaneId}
                  onCommitRename={handleCommitRename}
                  onCancelRename={handleCancelRename}
                  onPinRight={onPinRight}
                  onOpenTerminal={onOpenTerminal}
                  onContextMenu={onContextMenu}
                />
              )
            })}
            {attentionWindow.bottomPad > 0 && (
              <div style={{ height: attentionWindow.bottomPad, flexShrink: 0 }} aria-hidden="true" />
            )}
          </div>
        ) : (
          <>
            {/* Top Pinned / Favorite Section */}
            {pinnedPanes.length > 0 && (
              <div className="dsh-fleet-group dsh-fleet-group--pinned" key="pinned">
                <div className="dsh-fleet-group-header">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <IconStar filled size={10} />
                    <span>已置顶</span>
                  </span>
                  <span className="dsh-fleet-num">{pinnedPanes.length}</span>
                </div>
                {pinnedPanes.map((pane) => (
                  <RosterRow
                    key={pane.id}
                    pane={pane}
                    selected={pane.id === selectedId}
                    pinned
                    editing={editingPaneId === pane.id}
                    titleOverride={localTitleOverrides[pane.id] || null}
                    now={now}
                    seen={seen}
                    batchMode={batchMode}
                    batchSelected={batchSelectedIds.has(pane.id)}
                    onToggleBatchSelect={toggleBatchSelect}
                    onSelect={onSelect}
                    onTogglePin={togglePinPane}
                    onStartRename={setEditingPaneId}
                    onCommitRename={handleCommitRename}
                    onCancelRename={handleCancelRename}
                    onPinRight={onPinRight}
                    onOpenTerminal={onOpenTerminal}
                    onContextMenu={onContextMenu}
                  />
                ))}
              </div>
            )}

            {groups.map((group) => {
              if (group.items.length === 0) return null
              if (group.collapsible) {
                return (
                  <div className="dsh-fleet-group" key={group.key}>
                    <button
                      type="button"
                      className="dsh-fleet-group-toggle"
                      onClick={() => setIdleExpanded((v) => !v)}
                      aria-expanded={showIdle}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {showIdle ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
                        <span>{group.label}</span>
                      </span>
                      <span className="dsh-fleet-num">{group.items.length}</span>
                    </button>
                    {showIdle && group.items.map((pane) => (
                      <RosterRow
                        key={pane.id}
                        pane={pane}
                        selected={pane.id === selectedId}
                        pinned={pinnedIds.has(pane.id)}
                        editing={editingPaneId === pane.id}
                        titleOverride={localTitleOverrides[pane.id] || null}
                        now={now}
                        seen={seen}
                        batchMode={batchMode}
                        batchSelected={batchSelectedIds.has(pane.id)}
                        onToggleBatchSelect={toggleBatchSelect}
                        onSelect={onSelect}
                        onTogglePin={togglePinPane}
                        onStartRename={setEditingPaneId}
                        onCommitRename={handleCommitRename}
                        onCancelRename={handleCancelRename}
                        onPinRight={onPinRight}
                        onOpenTerminal={onOpenTerminal}
                        onContextMenu={onContextMenu}
                      />
                    ))}
                  </div>
                )
              }
              return (
                <div className="dsh-fleet-group" key={group.key}>
                  <div className="dsh-fleet-group-header">
                    <span>{group.label}</span>
                    <span className="dsh-fleet-num">{group.items.length}</span>
                  </div>
                  {group.items.map((pane) => (
                    <RosterRow
                      key={pane.id}
                      pane={pane}
                      selected={pane.id === selectedId}
                      pinned={pinnedIds.has(pane.id)}
                      editing={editingPaneId === pane.id}
                      titleOverride={localTitleOverrides[pane.id] || null}
                      now={now}
                      seen={seen}
                      batchMode={batchMode}
                      batchSelected={batchSelectedIds.has(pane.id)}
                      onToggleBatchSelect={toggleBatchSelect}
                      onSelect={onSelect}
                      onTogglePin={togglePinPane}
                      onStartRename={setEditingPaneId}
                      onCommitRename={handleCommitRename}
                      onCancelRename={handleCancelRename}
                      onPinRight={onPinRight}
                      onOpenTerminal={onOpenTerminal}
                      onContextMenu={onContextMenu}
                    />
                  ))}
                </div>
              )
            })}

            {pinnedPanes.length === 0 && groups.every((g) => g.items.length === 0) && (
              <div className="dsh-fleet-empty">
                <span>{onlyNeedsMe ? '当前没有需要你处理的 Agent' : '没有匹配的 Agent'}</span>
              </div>
            )}
          </>
        )}
      </div>

      {viewMode === 'attention' && !hideShells && shells.length > 0 && (
        <div className="dsh-fleet-shells-footer">
          <button
            type="button"
            className="dsh-fleet-group-toggle"
            onClick={() => setShellsExpanded((v) => !v)}
            aria-expanded={shellsExpanded}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {shellsExpanded ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
              <IconTerminal size={11} style={{ color: 'var(--fleet-text-3)' }} />
              <span>普通终端（只读）</span>
            </span>
            <span className="dsh-fleet-num">{shells.length}</span>
          </button>
          {shellsExpanded && shells.map((pane) => (
            <RosterRow
              key={pane.id}
              pane={pane}
              selected={pane.id === selectedId}
              pinned={pinnedIds.has(pane.id)}
              editing={editingPaneId === pane.id}
              titleOverride={localTitleOverrides[pane.id] || null}
              now={now}
              seen={seen}
              batchMode={batchMode}
              batchSelected={batchSelectedIds.has(pane.id)}
              onToggleBatchSelect={toggleBatchSelect}
              onSelect={onSelect}
              onTogglePin={togglePinPane}
              onStartRename={setEditingPaneId}
              onCommitRename={handleCommitRename}
              onCancelRename={handleCancelRename}
              onPinRight={onPinRight}
              onOpenTerminal={onOpenTerminal}
              onContextMenu={onContextMenu}
            />
          ))}
        </div>
      )}

      {/* Compact solid bottom batch control bar when >= 1 panes selected */}
      {batchMode && selectedBatchIds.length > 0 && (
        <section
          className="dsh-fleet-roster-batch-bar"
          aria-label="批量控制栏"
          data-roster-batch-bar=""
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: '8px 10px',
            borderTop: '1px solid var(--fleet-border-strong)',
            background: 'var(--fleet-menu-bg, var(--fleet-card))',
            color: 'var(--fleet-text)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span className="dsh-fleet-num" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600 }}>
              <IconQueue size={12} style={{ color: 'var(--fleet-accent)' }} />
              <span>已选 {selectedBatchIds.length} 项</span>
            </span>
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              onClick={clearBatchSelection}
              disabled={batchBusy}
              style={{ height: 22, padding: '0 6px', fontSize: 11 }}
            >
              取消
            </button>
          </div>

          {batchBroadcastOpen && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const clean = batchBroadcastText.trim()
                if (!clean) return
                void dispatchBatchAction('prompt', { text: clean })
              }}
              style={{ display: 'flex', alignItems: 'center', gap: 5 }}
            >
              <input
                ref={batchInputRef}
                type="text"
                className="dsh-fleet-input"
                value={batchBroadcastText}
                onChange={(e) => setBatchBroadcastText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setBatchBroadcastOpen(false)
                  }
                }}
                placeholder={`向 ${selectedBatchIds.length} 项广播指令…`}
                aria-label="广播指令输入"
                disabled={batchBusy}
                style={{
                  flex: '1 1 auto',
                  minWidth: 0,
                  padding: '4px 8px',
                  fontSize: 11.5,
                  borderRadius: 6,
                  border: '0.5px solid var(--fleet-border-strong)',
                  background: 'var(--fleet-bg)',
                  color: 'var(--fleet-text)',
                }}
              />
              <button
                type="submit"
                className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm"
                disabled={batchBusy || !batchBroadcastText.trim()}
                aria-label="发送广播指令"
              >
                <IconArrowUp size={11} />
                <span>发送</span>
              </button>
            </form>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`dsh-fleet-btn dsh-fleet-btn--sm${batchBroadcastOpen ? ' dsh-fleet-btn--active' : ''}`}
              disabled={batchBusy}
              onClick={() => {
                setBatchBroadcastOpen((v) => {
                  const next = !v
                  if (next) requestAnimationFrame(() => batchInputRef.current?.focus())
                  return next
                })
              }}
            >
              <IconArrowUp size={11} />
              <span>广播指令</span>
            </button>
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--danger"
              disabled={batchBusy}
              onClick={() => void dispatchBatchAction('interrupt')}
            >
              <IconStop size={11} />
              <span>批量中断</span>
            </button>
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              disabled={batchBusy}
              onClick={() => void handleBatchHideSelected()}
              title="非破坏性隐藏：仅从当前视图隐藏，不中断进程"
            >
              <IconEyeOff size={11} />
              <span>批量隐藏</span>
            </button>
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              disabled={batchBusy}
              onClick={clearBatchSelection}
            >
              <span>取消</span>
            </button>
          </div>
        </section>
      )}

      {batchNotice && (
        <div
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            padding: '5px 10px',
            borderTop: '0.5px solid var(--fleet-border)',
            background: batchNotice.kind === 'error'
              ? 'color-mix(in srgb, var(--fleet-c-error) 10%, var(--fleet-bg))'
              : 'var(--fleet-bg-elev)',
            fontSize: 11,
            color: 'var(--fleet-text-2)',
            flexShrink: 0,
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {batchNotice.text}
          </span>
          <button
            type="button"
            className="dsh-fleet-ghost-btn"
            onClick={() => setBatchNotice(null)}
            aria-label="关闭批量操作提示"
            style={{ height: 18, padding: '0 3px' }}
          >
            <IconClose size={10} />
          </button>
        </div>
      )}

      {/* Slim bottom Sequoia status & write-policy strip (keeps top header strictly 2 rows) */}
      <div className="dsh-fleet-roster-footer">
        <span className="dsh-fleet-roster-footer-count dsh-fleet-num">
          {state?.counts?.agents ?? 0} Agent
        </span>
        <div className="dsh-fleet-policy-row dsh-fleet-policy-row--compact">
          <span className="dsh-fleet-policy-label" title={`policy.write = ${policyWrite}`}>
            {policyWrite === 'read-only' ? <IconLock size={11} /> : <IconUnlock size={11} />}
          </span>
          <AppleSelect className={'dsh-fleet-select dsh-fleet-policy-select dsh-fleet-policy-select--' + policyWrite} value={policyWrite} disabled={policyUpdating || typeof onSetPolicy !== 'function'} onChange={onSetPolicy} ariaLabel='写权限安全锁' title={'当前策略：' + policyWrite} options={POLICY_OPTIONS} />
        </div>
      </div>
    </aside>
  )
}
