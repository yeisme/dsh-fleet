/**
 * V6 Global Command Palette (`⌘K` / `Ctrl+K`), modeled 1:1 on DSH official `PopupSelectView`:
 * Portal modal backdrop + `MenuSurface` card, auto-focused search input, fuzzy filter across
 * Agents (sessionTitle, taskBrief, branch, cwd, id), Worktrees, Remote Machines, Views, and Quick Actions,
 * sticky group headers, and full ArrowUp/Down/Enter/Tab/Escape keyboard navigation.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getPortalRoot } from './portal-root.jsx'
import { formatElapsed } from '../../../shared/fleet/attention.js'
import {
  paneDisplayTitle,
  paneEffectiveStatus,
  paneMachineKey,
  paneWorkBrief,
} from './hover-card.jsx'
import {
  AgentGlyph,
  IconActivity,
  IconAlert,
  IconChart,
  IconClose,
  IconCommand,
  IconGitBranch,
  IconLayout,
  IconPlay,
  IconRefresh,
  IconServer,
  IconSliders,
  IconTerminal,
  IconWorktree,
} from './icons.jsx'

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

const STATUS_DOT = {
  working: 'dsh-fleet-dot dsh-fleet-dot--working',
  blocked: 'dsh-fleet-dot dsh-fleet-dot--blocked',
  done: 'dsh-fleet-dot dsh-fleet-dot--done',
  stalled: 'dsh-fleet-dot dsh-fleet-dot--stalled',
  idle: 'dsh-fleet-dot dsh-fleet-dot--idle',
  offline: 'dsh-fleet-dot dsh-fleet-dot--idle',
  unknown: 'dsh-fleet-dot dsh-fleet-dot--unknown',
}

/**
 * Lightweight fuzzy scorer: returns > 0 when all query tokens match (exact/prefix/subsequence),
 * 0 when no match. Higher score = stronger match.
 */
export function fuzzyScore(haystack, query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return 1
  const text = String(haystack || '').toLowerCase()
  if (!text) return 0

  const tokens = q.split(/\s+/).filter(Boolean)
  let total = 0
  for (const tok of tokens) {
    const idx = text.indexOf(tok)
    if (idx !== -1) {
      total += idx === 0 ? 120 : 80 - Math.min(40, idx)
      continue
    }
    // Subsequence fallback
    let ti = 0
    let streak = 0
    let bestStreak = 0
    for (let i = 0; i < text.length && ti < tok.length; i += 1) {
      if (text[i] === tok[ti]) {
        ti += 1
        streak += 1
        if (streak > bestStreak) bestStreak = streak
      } else {
        streak = 0
      }
    }
    if (ti < tok.length) return 0
    total += 20 + bestStreak * 4
  }
  return total
}

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

/** Pure builder producing grouped palette entries across Agents, Worktrees, Machines, Views, and Actions. */
export function buildPaletteItems({ panes = [], machines = [], worktrees = [], now = Date.now() }) {
  const safePanes = Array.isArray(panes) ? panes.filter(Boolean) : []
  const safeMachines = Array.isArray(machines) ? machines.filter(Boolean) : []
  const safeWorktrees = Array.isArray(worktrees) ? worktrees.filter(Boolean) : []

  const blockedCount = safePanes.filter((p) => p.agent !== null && p.status === 'blocked').length

  const actions = [
    {
      id: 'act:next-blocked',
      group: 'actions',
      groupLabel: '快捷操作',
      title: blockedCount > 0 ? `跳至下一个待审批 (${blockedCount})` : '跳至下一个待审批会话',
      subtitle: '优先处理阻塞中的审批或确认请求',
      keywords: 'blocked approval next 审批 阻塞 跳转',
      badge: blockedCount > 0 ? String(blockedCount) : null,
      iconKind: 'alert',
      actionType: 'jump-blocked',
    },
    {
      id: 'act:rename-pane',
      group: 'actions',
      groupLabel: '快捷操作',
      title: '重命名当前会话',
      subtitle: '为当前选中的会话设置清晰的左侧标题与别名',
      keywords: 'rename title session alias 重命名 改名 标题 会话',
      iconKind: 'sliders',
      actionType: 'rename-pane',
    },
    {
      id: 'act:toggle-roster-mode',
      group: 'actions',
      groupLabel: '快捷操作',
      title: '切换树状/注意力名册',
      subtitle: '在注意力分组与交互式结构树之间切换左侧名册视图',
      keywords: 'roster tree attention mode sidebar toggle 切换 树状 注意力 名册 结构树',
      iconKind: 'layout',
      actionType: 'toggle-roster-mode',
    },
    {
      id: 'act:spawn',
      group: 'actions',
      groupLabel: '快捷操作',
      title: '派发新 Agent (Spawn)',
      subtitle: '在指定仓库或隔离 Worktree 启动编码 Agent',
      keywords: 'spawn new agent worktree 派活 新建 启动',
      iconKind: 'play',
      actionType: 'spawn',
    },
    {
      id: 'act:refresh',
      group: 'actions',
      groupLabel: '快捷操作',
      title: '刷新舰队状态与遥测',
      subtitle: '重新同步本机与远程主机快照',
      keywords: 'refresh reload sync 刷新 同步',
      iconKind: 'refresh',
      actionType: 'run',
      actionName: 'refresh',
    },
  ]

  const views = [
    {
      id: 'view:monitor',
      group: 'views',
      groupLabel: '视图切换',
      title: '监控大盘 (Mission Control)',
      subtitle: '12 图可视化指挥舱、泳道与实时事件流',
      keywords: 'monitor charts telemetry sankey radar 监控 大盘 图表',
      iconKind: 'chart',
      actionType: 'view',
      viewKey: 'monitor',
    },
    {
      id: 'view:topology',
      group: 'views',
      groupLabel: '视图切换',
      title: '多维结构与语义拓扑',
      subtitle: '语义拓扑 · Worktree 树 · Tab 分屏蓝图 · 主机层级树',
      keywords: 'topology graph worktree spatial blueprint hierarchy 拓扑 结构 蓝图',
      iconKind: 'layout',
      actionType: 'view',
      viewKey: 'topology',
    },
    {
      id: 'view:workspace',
      group: 'views',
      groupLabel: '视图切换',
      title: '协作工作台 (Workspace)',
      subtitle: '名册、对话、零卡顿交互终端与 GitLens Diff',
      keywords: 'workspace stage diff terminal chat 工作台 对话 终端',
      iconKind: 'terminal',
      actionType: 'view',
      viewKey: 'workspace',
    },
    {
      id: 'view:connections',
      group: 'views',
      groupLabel: '视图切换',
      title: '连接管理中心 (Connections)',
      subtitle: '本机 Herdr、SSH 远程主机诊断、外部 Bots 与 Git/CLI 状态',
      keywords: 'connections ssh machines remote bots git cli 连接 主机 远程',
      iconKind: 'server',
      actionType: 'view',
      viewKey: 'connections',
    },
  ]

  const agentItems = safePanes.map((pane) => {
    const title = paneDisplayTitle(pane)
    const brief = paneWorkBrief(pane)
    const machine = paneMachineKey(pane)
    const isRemote = Boolean(pane.isRemote || machine !== 'local')
    const status = paneEffectiveStatus(pane, now)
    const elapsed = finite(pane.stateSince) ? formatElapsed(Math.max(0, now - pane.stateSince)) : '—'
    const metaBits = [
      isRemote ? machine : null,
      pane.branch || pane.worktree || null,
      pane.workspaceLabel || null,
    ].filter(Boolean)

    return {
      id: `pane:${pane.id}`,
      group: 'agents',
      groupLabel: '活跃会话',
      title,
      subtitle: brief || metaBits.join(' · ') || pane.cwd || pane.id,
      keywords: [
        title,
        brief,
        pane.branch,
        pane.worktree,
        pane.cwd,
        pane.workspaceLabel,
        pane.tabLabel,
        pane.agent?.kind,
        pane.agent?.display,
        machine,
        pane.id,
      ].filter(Boolean).join(' '),
      pane,
      status,
      elapsed,
      isRemote,
      machine,
      branch: pane.branch || pane.worktree || null,
      actionType: 'select-pane',
    }
  })

  // Derive worktrees from explicit list + pane cwd/worktree metadata
  const wtSeen = new Set()
  const wtItems = []
  for (const wt of safeWorktrees) {
    const key = wt.path || `${wt.repo || ''}:${wt.branch || wt.name || ''}`
    if (!key || wtSeen.has(key)) continue
    wtSeen.add(key)
    const resident = safePanes.find((p) => p.cwd && wt.path && p.cwd.startsWith(wt.path))
    wtItems.push({
      id: `wt:${key}`,
      group: 'worktrees',
      groupLabel: 'Worktree 工作树',
      title: wt.branch || wt.name || key,
      subtitle: [wt.repo, wt.path, finite(wt.dirtyCount) && wt.dirtyCount > 0 ? `${wt.dirtyCount} 改动` : null]
        .filter(Boolean)
        .join(' · '),
      keywords: [wt.branch, wt.name, wt.repo, wt.path, 'worktree git'].filter(Boolean).join(' '),
      worktree: wt,
      residentPaneId: resident?.id || null,
      iconKind: 'worktree',
      actionType: 'worktree',
    })
  }
  for (const pane of safePanes) {
    const wtName = pane.worktree || (typeof pane.cwd === 'string' && pane.cwd.match(/\.worktrees\/([^/]+)/)?.[1])
    if (!wtName) continue
    const key = pane.cwd || wtName
    if (wtSeen.has(key)) continue
    wtSeen.add(key)
    wtItems.push({
      id: `wt:${key}`,
      group: 'worktrees',
      groupLabel: 'Worktree 工作树',
      title: pane.branch || wtName,
      subtitle: [pane.workspaceLabel, pane.cwd].filter(Boolean).join(' · '),
      keywords: [wtName, pane.branch, pane.workspaceLabel, pane.cwd, 'worktree git'].filter(Boolean).join(' '),
      worktree: { name: wtName, branch: pane.branch || wtName, path: pane.cwd },
      residentPaneId: pane.id,
      iconKind: 'worktree',
      actionType: 'worktree',
    })
  }

  const machineItems = safeMachines
    .filter((m) => m.label && m.label !== 'local' && !m.isLocal)
    .map((m) => ({
      id: `machine:${m.label}`,
      group: 'machines',
      groupLabel: '远程主机 (SSH)',
      title: m.label,
      subtitle: [
        m.target || null,
        m.status === 'connected' ? '已连接' : m.reachable ? '可达' : '离线',
        finite(m.latencyMs) ? `${Math.round(m.latencyMs)}ms` : null,
      ].filter(Boolean).join(' · '),
      keywords: [m.label, m.target, m.transport, 'ssh remote host 远程 主机'].filter(Boolean).join(' '),
      machine: m,
      iconKind: 'server',
      actionType: 'ssh',
    }))

  return {
    groups: [
      { key: 'agents', label: '活跃会话', items: agentItems },
      { key: 'actions', label: '快捷操作', items: actions },
      { key: 'views', label: '视图切换', items: views },
      { key: 'worktrees', label: 'Worktree 工作树', items: wtItems },
      { key: 'machines', label: '远程主机 (SSH)', items: machineItems },
    ].filter((g) => g.items.length > 0),
  }
}

function PaletteItemIcon({ item }) {
  if (item.pane) {
    if (item.pane.agent === null) return <IconTerminal size={14} style={{ color: 'var(--fleet-text-3)' }} />
    return (
      <AgentGlyph
        kind={item.pane.agent?.kind}
        isBot={isBotPane(item.pane)}
        isRemote={item.isRemote}
        size={15}
      />
    )
  }
  switch (item.iconKind) {
    case 'alert':
      return <IconAlert size={14} style={{ color: 'var(--fleet-c-blocked)' }} />
    case 'sliders':
      return <IconSliders size={14} style={{ color: 'var(--fleet-accent)' }} />
    case 'play':
      return <IconPlay size={14} style={{ color: 'var(--fleet-accent)' }} />
    case 'refresh':
      return <IconRefresh size={14} />
    case 'chart':
      return <IconChart size={14} style={{ color: 'var(--fleet-accent)' }} />
    case 'layout':
      return <IconLayout size={14} />
    case 'terminal':
      return <IconTerminal size={14} />
    case 'worktree':
      return <IconWorktree size={14} style={{ color: 'var(--dsw-alias-chart-tools, #8b5cf6)' }} />
    case 'server':
      return <IconServer size={14} style={{ color: 'var(--fleet-accent)' }} />
    default:
      return <IconActivity size={14} />
  }
}

export function FleetCommandPalette({
  open = false,
  onClose,
  panes = [],
  machines = [],
  worktrees = [],
  now = Date.now(),
  onSelectPane,
  onSwitchView,
  onOpenSsh,
  onOpenSpawn,
  onJumpNextBlocked,
  onRenameCurrentPane = null,
  onToggleRosterMode = null,
  onRunAction,
}) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const itemRefs = useRef(new Map())

  const catalog = useMemo(
    () => buildPaletteItems({ panes, machines, worktrees, now }),
    [panes, machines, worktrees, now],
  )

  const filtered = useMemo(() => {
    const q = query.trim()
    const groups = []
    const flat = []

    for (const grp of catalog.groups) {
      const matched = []
      for (const item of grp.items) {
        const s = q ? fuzzyScore(`${item.title} ${item.subtitle} ${item.keywords}`, q) : 1
        if (s > 0) matched.push({ item, score: s })
      }
      if (q) matched.sort((a, b) => b.score - a.score)
      if (matched.length > 0) {
        const startIdx = flat.length
        const items = matched.map((m) => m.item)
        groups.push({ key: grp.key, label: grp.label, items, startIdx })
        for (const it of items) flat.push(it)
      }
    }
    return { groups, flat }
  }, [catalog, query])

  useEffect(() => {
    if (!open) return undefined
    setQuery('')
    setActiveIndex(0)
    const raf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => inputRef.current?.focus())
      : setTimeout(() => inputRef.current?.focus(), 0)
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      else clearTimeout(raf)
    }
  }, [open])

  useEffect(() => {
    setActiveIndex((prev) => {
      if (filtered.flat.length === 0) return 0
      return Math.min(prev, filtered.flat.length - 1)
    })
  }, [filtered.flat.length])

  useEffect(() => {
    if (!open) return
    const activeItem = filtered.flat[activeIndex]
    if (!activeItem) return
    const el = itemRefs.current.get(activeItem.id)
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [open, activeIndex, filtered.flat])

  const executeItem = useCallback((item) => {
    if (!item) return
    onClose?.()
    switch (item.actionType) {
      case 'select-pane':
        onSelectPane?.(item.pane.id)
        break
      case 'view':
        onSwitchView?.(item.viewKey)
        break
      case 'ssh':
        onOpenSsh?.(item.machine)
        break
      case 'spawn':
        onOpenSpawn?.()
        break
      case 'jump-blocked':
        onJumpNextBlocked?.()
        break
      case 'rename-pane':
        if (typeof onRenameCurrentPane === 'function') onRenameCurrentPane()
        else onRunAction?.('rename-pane', item)
        break
      case 'toggle-roster-mode':
        if (typeof onToggleRosterMode === 'function') onToggleRosterMode()
        else onRunAction?.('toggle-roster-mode', item)
        break
      case 'worktree':
        if (item.residentPaneId) onSelectPane?.(item.residentPaneId)
        else if (onOpenSpawn) onOpenSpawn({ cwd: item.worktree?.path, branch: item.worktree?.branch })
        else onRunAction?.('open-worktree', item.worktree)
        break
      case 'run':
      default:
        onRunAction?.(item.actionName || item.id, item)
        break
    }
  }, [onClose, onSelectPane, onSwitchView, onOpenSsh, onOpenSpawn, onJumpNextBlocked, onRenameCurrentPane, onToggleRosterMode, onRunAction])

  const handleKeyDown = (e) => {
    const len = filtered.flat.length
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose?.()
      return
    }
    if (len === 0) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIndex((i) => (i + 1) % len)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex((i) => (i - 1 + len) % len)
    } else if (e.key === 'Tab') {
      e.preventDefault()
      if (filtered.groups.length <= 1) {
        setActiveIndex((i) => (e.shiftKey ? (i - 1 + len) % len : (i + 1) % len))
        return
      }
      // Jump to next/previous sticky group header
      let curGroupIdx = 0
      for (let g = 0; g < filtered.groups.length; g += 1) {
        const grp = filtered.groups[g]
        if (activeIndex >= grp.startIdx && activeIndex < grp.startIdx + grp.items.length) {
          curGroupIdx = g
          break
        }
      }
      const nextGroupIdx = e.shiftKey
        ? (curGroupIdx - 1 + filtered.groups.length) % filtered.groups.length
        : (curGroupIdx + 1) % filtered.groups.length
      setActiveIndex(filtered.groups[nextGroupIdx].startIdx)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      executeItem(filtered.flat[activeIndex])
    }
  }

  if (!open) return null
  const canPortal = typeof document !== 'undefined' && Boolean(document.body)

  const modal = (
    <div
      className="dsh-fleet-palette-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.()
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9995,
        background: 'rgba(0, 0, 0, 0.34)',
        backdropFilter: 'blur(2px)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: '11vh 16px 24px',
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局命令面板"
        className="dsh-fleet-palette-surface"
        onKeyDown={handleKeyDown}
        style={{
          width: '100%',
          maxWidth: 580,
          maxHeight: '70vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 12,
          border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border-strong, rgba(0, 0, 0, 0.14)))',
          background: 'var(--dsw-specific-menu, var(--fleet-menu-bg, var(--fleet-card, #ffffff)))',
          color: 'var(--dsw-alias-label-primary, var(--fleet-text, #1d1d1f))',
          boxShadow: 'var(--dsw-elevation-prominent, 0 20px 48px rgba(0, 0, 0, 0.22))',
          overflow: 'hidden',
        }}
      >
        {/* Top Search Bar (DSH PopupSelectView style) */}
        <div
          className="dsh-fleet-palette-search-wrap"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 13px',
            borderBottom: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
            flexShrink: 0,
          }}
        >
          <IconCommand size={15} style={{ color: 'var(--fleet-text-3)', flexShrink: 0 }} />
          <input
            ref={inputRef}
            type="text"
            className="dsh-fleet-palette-input"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIndex(0)
            }}
            placeholder="搜索任务标题、Worktree、分支、远程主机、视图或命令…"
            aria-label="搜索命令与会话"
            style={{
              flex: '1 1 auto',
              minWidth: 0,
              border: 'none',
              outline: 'none',
              background: 'transparent',
              color: 'var(--dsw-alias-label-primary, var(--fleet-text))',
              fontSize: 13.5,
              lineHeight: 1.4,
            }}
          />
          {query && (
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              onClick={() => {
                setQuery('')
                setActiveIndex(0)
                inputRef.current?.focus()
              }}
              aria-label="清除搜索"
              style={{ height: 22, padding: '0 4px' }}
            >
              <IconClose size={12} />
            </button>
          )}
          <kbd
            className="dsh-fleet-palette-kbd"
            style={{
              padding: '2px 6px',
              borderRadius: 5,
              border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
              background: 'var(--fleet-bg-elev)',
              color: 'var(--fleet-text-3)',
              fontSize: 10.5,
              fontFamily: 'var(--fleet-mono)',
            }}
          >
            ⌘K
          </kbd>
        </div>

        {/* Sticky-Grouped Scrollable Results */}
        <div
          ref={listRef}
          role="listbox"
          className="dsh-fleet-palette-list"
          style={{
            flex: '1 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            padding: '4px 6px 8px',
          }}
        >
          {filtered.flat.length === 0 ? (
            <div
              className="dsh-fleet-palette-empty"
              style={{
                padding: '32px 16px',
                textAlign: 'center',
                fontSize: 12.5,
                color: 'var(--fleet-text-3)',
              }}
            >
              未找到匹配「{query}」的会话、Worktree、主机或命令
            </div>
          ) : (
            filtered.groups.map((grp) => (
              <div key={grp.key} className="dsh-fleet-palette-group" style={{ marginBottom: 4 }}>
                <div
                  className="dsh-fleet-palette-group-head"
                  style={{
                    position: 'sticky',
                    top: 0,
                    zIndex: 2,
                    padding: '6px 9px 4px',
                    fontSize: 11,
                    fontWeight: 600,
                    color: 'var(--fleet-text-3)',
                    background: 'var(--dsw-specific-menu, var(--fleet-menu-bg, var(--fleet-card, #ffffff)))',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <span>{grp.label}</span>
                  <span className="dsh-fleet-num">{grp.items.length}</span>
                </div>

                {grp.items.map((item, localIdx) => {
                  const flatIdx = grp.startIdx + localIdx
                  const isActive = flatIdx === activeIndex
                  return (
                    <button
                      key={item.id}
                      ref={(el) => {
                        if (el) itemRefs.current.set(item.id, el)
                        else itemRefs.current.delete(item.id)
                      }}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`dsh-fleet-palette-item${isActive ? ' dsh-fleet-palette-item--active' : ''}`}
                      onMouseMove={() => {
                        if (activeIndex !== flatIdx) setActiveIndex(flatIdx)
                      }}
                      onClick={() => executeItem(item)}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 9,
                        padding: '7px 9px',
                        borderRadius: 7,
                        border: 'none',
                        background: isActive
                          ? 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 11%, transparent)'
                          : 'transparent',
                        color: 'var(--dsw-alias-label-primary, var(--fleet-text))',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
                        <PaletteItemIcon item={item} />
                      </span>
                      <div style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span
                            style={{
                              fontSize: 12.5,
                              fontWeight: 560,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {item.title}
                          </span>
                          {item.branch && (
                            <span className="dsh-fleet-pill" style={{ fontSize: 10, fontFamily: 'var(--fleet-mono)', padding: '0 5px' }}>
                              <IconGitBranch size={9} />
                              <span>{item.branch}</span>
                            </span>
                          )}
                          {item.isRemote && item.machine && (
                            <span className="dsh-fleet-pill" style={{ fontSize: 10, padding: '0 5px' }}>
                              <IconServer size={9} />
                              <span>{item.machine}</span>
                            </span>
                          )}
                        </div>
                        {item.subtitle && (
                          <div
                            style={{
                              fontSize: 11.5,
                              color: 'var(--fleet-text-2)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {item.subtitle}
                          </div>
                        )}
                      </div>
                      <span
                        className="dsh-fleet-num"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0, fontSize: 11, color: 'var(--fleet-text-3)' }}
                      >
                        {item.status && <span className={STATUS_DOT[item.status] || STATUS_DOT.idle} />}
                        {item.elapsed && <span>{item.elapsed}</span>}
                        {item.badge && (
                          <span className="dsh-fleet-pill dsh-fleet-pill--stale">{item.badge}</span>
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>

        {/* Footer keyboard hints */}
        <div
          className="dsh-fleet-palette-footer"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '7px 13px',
            borderTop: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
            background: 'var(--fleet-bg-elev)',
            fontSize: 11,
            color: 'var(--fleet-text-3)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
            <span>↑↓ 选择</span>
            <span>Tab 切换分组</span>
            <span>↵ 执行</span>
            <span>Esc 关闭</span>
          </div>
          <span className="dsh-fleet-num">{filtered.flat.length} 项结果</span>
        </div>
      </div>
    </div>
  )

  return canPortal ? createPortal(modal, getPortalRoot()) : modal
}
