/**
 * V7 Multi-Dimensional Structure Views (3 dedicated lenses complementing Semantic Topology):
 *  1. WorktreeTreeView: Git Repo -> Main / Worktree branches -> Resident Agents & Shells
 *     (1px hover-highlighted indent guides, collapsed live status rollups, branch status accent,
 *     1-click Worktree Diff, keyboard tree navigation, and inline double-click rename)
 *  2. TabSpatialBlueprint: Proportional interactive split-pane blueprint cards from Herdr `layouts[]`
 *     (gracefully synthesizes balanced grid layouts when `layouts` is absent or partial,
 *     with inline double-click rename and compact runtime display)
 *  3. HostHierarchyTree: Collapsible 4-tier Host -> Workspace -> Tab -> Pane tree
 *     (1px indent guides, collapsed live status rollups, full keyboard tree navigation,
 *     hide-shells toggle, and inline double-click rename)
 *
 * Every agent/pane row or blueprint cell is wrapped in `WithTaskHover` for instant `TaskHoverCard` inspection.
 * Zero emojis, zero deprecated status tokens, zero gate clutter.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatElapsed } from '../../lib/fleet/attention.js'
import {
  WithTaskHover,
  extractRuntimeBadge,
  paneDisplayTitle,
  paneEffectiveStatus,
  paneMachineKey,
  paneWorkBrief,
} from './hover-card.jsx'
import {
  AgentGlyph,
  IconChevronDown,
  IconChevronRight,
  IconDiff,
  IconExpand,
  IconFolder,
  IconGitBranch,
  IconLayout,
  IconLock,
  IconPlay,
  IconServer,
  IconSplit,
  IconTerminal,
  IconWorktree,
  IconZoom,
} from './icons.jsx'

const STATUS_COLORS = {
  working: 'var(--dsw-alias-state-business-primary, var(--fleet-c-working, #3964fe))',
  blocked: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, var(--fleet-c-blocked, #ff9f0a)))',
  done: 'var(--dsw-alias-state-success-primary, var(--fleet-c-success, #30d158))',
  stalled: 'var(--dsw-alias-state-error-primary, var(--fleet-c-error, #ff453a))',
  idle: 'var(--fleet-c-idle, #8e8e93)',
  offline: 'var(--fleet-c-idle, #8e8e93)',
  unknown: 'var(--fleet-c-idle, #8e8e93)',
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

function dotClassFor(status) {
  if (status === 'working') return 'dsh-fleet-dot dsh-fleet-dot--working'
  if (status === 'blocked') return 'dsh-fleet-dot dsh-fleet-dot--blocked'
  if (status === 'done') return 'dsh-fleet-dot dsh-fleet-dot--done'
  if (status === 'stalled') return 'dsh-fleet-dot dsh-fleet-dot--stalled'
  if (status === 'idle' || status === 'offline') return 'dsh-fleet-dot dsh-fleet-dot--idle'
  return 'dsh-fleet-dot dsh-fleet-dot--unknown'
}

function pathBasename(p) {
  if (typeof p !== 'string' || !p.trim()) return ''
  const parts = p.trim().replace(/\/+$/, '').split('/').filter(Boolean)
  return parts[parts.length - 1] || ''
}

function summarizeRollup(panes, now) {
  const res = { total: 0, working: 0, blocked: 0, stalled: 0, done: 0, idle: 0 }
  for (const p of (Array.isArray(panes) ? panes : [])) {
    if (!p) continue
    res.total += 1
    if (p.agent === null) {
      res.idle += 1
      continue
    }
    const st = paneEffectiveStatus(p, now)
    if (st === 'working') res.working += 1
    else if (st === 'blocked') res.blocked += 1
    else if (st === 'stalled') res.stalled += 1
    else if (st === 'done') res.done += 1
    else res.idle += 1
  }
  return res
}

function dominantStatusOfRollup(rollup) {
  if (!rollup) return 'idle'
  if (rollup.blocked > 0) return 'blocked'
  if (rollup.stalled > 0) return 'stalled'
  if (rollup.working > 0) return 'working'
  if (rollup.done > 0) return 'done'
  return 'idle'
}

function CollapsedStatusRollup({ rollup }) {
  if (!rollup) return null
  const pending = rollup.blocked + rollup.stalled
  const pills = []
  if (rollup.working > 0) {
    pills.push({ key: 'working', dot: 'dsh-fleet-dot dsh-fleet-dot--working', label: `${rollup.working} 运行` })
  }
  if (pending > 0) {
    pills.push({
      key: 'pending',
      dot: rollup.blocked > 0 ? 'dsh-fleet-dot dsh-fleet-dot--blocked' : 'dsh-fleet-dot dsh-fleet-dot--stalled',
      label: `${pending} 待处理`,
    })
  }
  if (pills.length === 0 && rollup.done > 0) {
    pills.push({ key: 'done', dot: 'dsh-fleet-dot dsh-fleet-dot--done', label: `${rollup.done} 完成` })
  }
  if (pills.length === 0) return null

  return (
    <span
      className="dsh-fleet-tree-rollup dsh-fleet-num"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--fleet-text-2)' }}
    >
      {pills.map((it) => (
        <span key={it.key} className="dsh-fleet-tree-rollup-item" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span className={it.dot} />
          <span>{it.label}</span>
        </span>
      ))}
    </span>
  )
}

function InlineEditableTitle({
  paneId,
  title,
  editing,
  onStartRename,
  onCommitRename,
  onCancelRename,
  style,
}) {
  const [draft, setDraft] = useState(title)
  const inputRef = useRef(null)

  useEffect(() => {
    if (editing) {
      setDraft(title)
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      })
    }
  }, [editing, title])

  const commit = () => {
    const clean = draft.trim()
    if (clean && clean !== title) onCommitRename?.(paneId, clean)
    else onCancelRename?.()
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        type="text"
        className="dsh-fleet-row-rename-input"
        value={draft}
        aria-label={`重命名会话 ${title}`}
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
        style={{
          flex: '1 1 auto',
          minWidth: 0,
          fontSize: 12.5,
          fontWeight: 580,
          padding: '1px 6px',
          borderRadius: 5,
          border: '1px solid var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))',
          background: 'var(--fleet-bg)',
          color: 'var(--fleet-text)',
          outline: 'none',
        }}
      />
    )
  }

  return (
    <span
      title={onStartRename ? `${title}（双击重命名）` : title}
      onDoubleClick={(e) => {
        if (!onStartRename) return
        e.preventDefault()
        e.stopPropagation()
        onStartRename(paneId)
      }}
      style={style}
    >
      {title}
    </span>
  )
}

function parseRepoAndWorktree(cwd, pane) {
  const clean = typeof cwd === 'string' ? cwd.trim().replace(/\/+$/, '') : ''
  const machine = paneMachineKey(pane)
  let repoPath = clean
  let wtName = typeof pane?.worktree === 'string' && pane.worktree.trim() ? pane.worktree.trim() : null
  let isMain = true

  const wtMatch = clean.match(/^(.*?)\/\.?worktrees\/([^/]+)(?:\/.*)?$/)
  if (wtMatch) {
    repoPath = wtMatch[1] || clean
    wtName = wtName || wtMatch[2]
    isMain = false
  } else if (wtName && wtName !== 'main' && wtName !== 'master') {
    isMain = false
  }

  const repoLabel = pathBasename(repoPath)
    || (typeof pane?.workspaceLabel === 'string' && pane.workspaceLabel.trim())
    || pane?.workspaceId
    || '默认仓库'

  const branch = (typeof pane?.branch === 'string' && pane.branch.trim())
    || wtName
    || (isMain ? 'main' : 'detached')

  return {
    repoKey: `${machine}:${repoPath || repoLabel}`,
    repoLabel,
    repoPath,
    machine,
    isRemote: machine !== 'local',
    wtKey: `${machine}:${clean || `${repoLabel}:${wtName || branch}`}`,
    wtName: isMain ? 'Main' : (wtName || branch),
    branch,
    cwd: clean,
    isMain,
  }
}

/* ============================================================================
 * 1. WorktreeTreeView (Git Repo -> Main / Worktree Branches -> Resident Panes)
 * ============================================================================ */

export function WorktreeTreeView({
  panes = [],
  worktrees = [],
  now = Date.now(),
  selectedId = null,
  onSelectPane,
  onOpenDiff,
  onSpawnInWorktree,
  onPinRight,
  onOpenTerminal,
  onRenamePane = null,
}) {
  const [collapsedKeys, setCollapsedKeys] = useState(() => new Set())
  const [focusedId, setFocusedId] = useState(null)
  const [hoveredBranch, setHoveredBranch] = useState(null)
  const [editingPaneId, setEditingPaneId] = useState(null)
  const [titleOverrides, setTitleOverrides] = useState(() => ({}))
  const nodeRefs = useRef(new Map())

  const repos = useMemo(() => {
    const repoMap = new Map()
    const ensureRepo = (repoKey, meta) => {
      if (!repoMap.has(repoKey)) {
        repoMap.set(repoKey, {
          key: repoKey,
          label: meta.repoLabel,
          path: meta.repoPath || '',
          machine: meta.machine || 'local',
          isRemote: Boolean(meta.isRemote),
          branches: new Map(),
          allPanes: [],
          paneCount: 0,
        })
      }
      return repoMap.get(repoKey)
    }

    if (Array.isArray(worktrees)) {
      for (const wt of worktrees) {
        if (!wt || typeof wt !== 'object') continue
        const machine = wt.machine && wt.machine !== 'local' ? wt.machine : 'local'
        const wtPath = typeof wt.path === 'string' ? wt.path.trim().replace(/\/+$/, '') : ''
        const inferred = parseRepoAndWorktree(wtPath, {
          machine,
          branch: wt.branch,
          worktree: wt.name || wt.worktree,
          workspaceLabel: wt.repo,
        })
        const repoKey = `${machine}:${wt.repoPath || inferred.repoPath || wt.repo || inferred.repoLabel}`
        const repo = ensureRepo(repoKey, {
          repoLabel: wt.repo || inferred.repoLabel,
          repoPath: wt.repoPath || inferred.repoPath,
          machine,
          isRemote: machine !== 'local',
        })
        const isMain = wt.isMain === true || inferred.isMain
        const branchKey = `${machine}:${wtPath || wt.branch || wt.name || 'main'}`
        if (!repo.branches.has(branchKey)) {
          repo.branches.set(branchKey, {
            key: branchKey,
            name: isMain ? 'Main' : (wt.name || wt.worktree || inferred.wtName),
            branch: wt.branch || inferred.branch,
            cwd: wtPath,
            isMain,
            machine,
            isRemote: machine !== 'local',
            ahead: finite(wt.ahead) ? wt.ahead : 0,
            behind: finite(wt.behind) ? wt.behind : 0,
            dirtyCount: finite(wt.dirtyCount) ? wt.dirtyCount : 0,
            conflict: Boolean(wt.conflict),
            panes: [],
          })
        }
      }
    }

    for (const pane of (Array.isArray(panes) ? panes : [])) {
      if (!pane || isBotPane(pane)) continue
      const parsed = parseRepoAndWorktree(pane.cwd, pane)
      const repo = ensureRepo(parsed.repoKey, parsed)
      let branchNode = repo.branches.get(parsed.wtKey)
      if (!branchNode) {
        branchNode = {
          key: parsed.wtKey,
          name: parsed.wtName,
          branch: parsed.branch,
          cwd: parsed.cwd,
          isMain: parsed.isMain,
          machine: parsed.machine,
          isRemote: parsed.isRemote,
          ahead: finite(pane.ahead) ? pane.ahead : 0,
          behind: finite(pane.behind) ? pane.behind : 0,
          dirtyCount: finite(pane.dirtyCount) ? pane.dirtyCount : 0,
          conflict: Boolean(pane.conflict),
          panes: [],
        }
        repo.branches.set(parsed.wtKey, branchNode)
      } else {
        if (pane.branch && branchNode.branch === 'main') branchNode.branch = pane.branch
        if (finite(pane.dirtyCount)) branchNode.dirtyCount = Math.max(branchNode.dirtyCount, pane.dirtyCount)
        if (finite(pane.ahead)) branchNode.ahead = Math.max(branchNode.ahead, pane.ahead)
        if (finite(pane.behind)) branchNode.behind = Math.max(branchNode.behind, pane.behind)
      }
      branchNode.panes.push(pane)
      repo.allPanes.push(pane)
      repo.paneCount += 1
    }

    return Array.from(repoMap.values())
      .map((repo) => ({
        ...repo,
        rollup: summarizeRollup(repo.allPanes, now),
        branchList: Array.from(repo.branches.values())
          .map((wt) => ({ ...wt, rollup: summarizeRollup(wt.panes, now) }))
          .sort((a, b) => {
            if (a.isMain !== b.isMain) return a.isMain ? -1 : 1
            return b.panes.length - a.panes.length || a.branch.localeCompare(b.branch)
          }),
      }))
      .sort((a, b) => {
        if (a.isRemote !== b.isRemote) return a.isRemote ? 1 : -1
        return b.paneCount - a.paneCount || a.label.localeCompare(b.label)
      })
  }, [panes, worktrees, now])

  const visibleItems = useMemo(() => {
    const list = []
    for (const repo of repos) {
      const repoId = `repo:${repo.key}`
      const repoExpanded = !collapsedKeys.has(repoId)
      list.push({
        id: repoId,
        parentId: null,
        isExpandable: repo.branchList.length > 0,
        expanded: repoExpanded,
        firstChildId: repoExpanded && repo.branchList[0] ? `wt:${repo.branchList[0].key}` : null,
        paneId: null,
      })
      if (!repoExpanded) continue

      for (const wt of repo.branchList) {
        const wtId = `wt:${wt.key}`
        const wtExpanded = !collapsedKeys.has(wtId)
        list.push({
          id: wtId,
          parentId: repoId,
          isExpandable: wt.panes.length > 0,
          expanded: wtExpanded,
          firstChildId: wtExpanded && wt.panes[0] ? `pane:${wt.panes[0].id}` : null,
          paneId: null,
        })
        if (!wtExpanded) continue

        for (const pane of wt.panes) {
          list.push({
            id: `pane:${pane.id}`,
            parentId: wtId,
            isExpandable: false,
            expanded: false,
            firstChildId: null,
            paneId: pane.id,
          })
        }
      }
    }
    return list
  }, [repos, collapsedKeys])

  const effectiveFocusedId = useMemo(() => {
    if (focusedId && visibleItems.some((it) => it.id === focusedId)) return focusedId
    if (selectedId && visibleItems.some((it) => it.paneId === selectedId)) return `pane:${selectedId}`
    return visibleItems[0]?.id ?? null
  }, [focusedId, visibleItems, selectedId])

  const toggleKey = useCallback((key) => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const setKeyCollapsed = useCallback((key, shouldCollapse) => {
    setCollapsedKeys((prev) => {
      const has = prev.has(key)
      if (has === shouldCollapse) return prev
      const next = new Set(prev)
      if (shouldCollapse) next.add(key)
      else next.delete(key)
      return next
    })
  }, [])

  const registerNode = useCallback((id) => (el) => {
    if (el) nodeRefs.current.set(id, el)
    else nodeRefs.current.delete(id)
  }, [])

  const focusNode = useCallback((id) => {
    if (!id) return
    setFocusedId(id)
    requestAnimationFrame(() => {
      const el = nodeRefs.current.get(id)
      el?.focus?.()
      el?.scrollIntoView?.({ block: 'nearest' })
    })
  }, [])

  const handleTreeKeyDown = useCallback((e) => {
    if (editingPaneId) return
    const len = visibleItems.length
    if (len === 0) return
    const curIdx = visibleItems.findIndex((it) => it.id === effectiveFocusedId)
    const idx = curIdx >= 0 ? curIdx : 0
    const cur = visibleItems[idx]
    if (!cur) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      const next = visibleItems[Math.min(len - 1, idx + 1)]
      if (next) focusNode(next.id)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const prev = visibleItems[Math.max(0, idx - 1)]
      if (prev) focusNode(prev.id)
    } else if (e.key === 'Home') {
      e.preventDefault()
      e.stopPropagation()
      focusNode(visibleItems[0].id)
    } else if (e.key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      focusNode(visibleItems[len - 1].id)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      e.stopPropagation()
      if (cur.isExpandable && !cur.expanded) setKeyCollapsed(cur.id, false)
      else if (cur.isExpandable && cur.expanded && cur.firstChildId) focusNode(cur.firstChildId)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      e.stopPropagation()
      if (cur.isExpandable && cur.expanded) setKeyCollapsed(cur.id, true)
      else if (cur.parentId) focusNode(cur.parentId)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      if (cur.paneId) onSelectPane?.(cur.paneId)
      else if (cur.isExpandable) toggleKey(cur.id)
    } else if (e.key === 'F2' && cur.paneId && onRenamePane) {
      e.preventDefault()
      e.stopPropagation()
      setEditingPaneId(cur.paneId)
    }
  }, [editingPaneId, visibleItems, effectiveFocusedId, focusNode, setKeyCollapsed, toggleKey, onSelectPane, onRenamePane])

  const handleCommitRename = useCallback(async (paneId, nextTitle) => {
    setEditingPaneId(null)
    const clean = String(nextTitle || '').trim()
    if (!paneId || !clean) return
    setTitleOverrides((prev) => ({ ...prev, [paneId]: clean }))
    if (typeof onRenamePane === 'function') {
      const res = await onRenamePane(paneId, clean)
      if (res && res.ok === false) {
        setTitleOverrides((prev) => {
          const copy = { ...prev }
          delete copy[paneId]
          return copy
        })
      }
    }
  }, [onRenamePane])

  if (repos.length === 0) {
    return (
      <div className="dsh-fleet-empty dsh-fleet-structure-empty" data-structure-lens="worktrees">
        <strong>暂无 Git Worktree 结构数据</strong>
        <div style={{ fontSize: 12, color: 'var(--fleet-text-3)' }}>
          在仓库或隔离 Worktree 中启动编码 Agent 后，这里将以树状结构展示主干与分支工作树及其驻留会话。
        </div>
      </div>
    )
  }

  return (
    <div
      className="dsh-fleet-worktree-tree dsh-fleet-tree-guides"
      role="tree"
      aria-label="Worktree 结构树"
      data-structure-lens="worktrees"
      onKeyDown={handleTreeKeyDown}
      onMouseLeave={() => setHoveredBranch(null)}
      style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
    >
      {repos.map((repo) => {
        const repoId = `repo:${repo.key}`
        const isCollapsed = collapsedKeys.has(repoId)
        const repoFocused = effectiveFocusedId === repoId
        const repoGuideActive = hoveredBranch === repoId

        return (
          <section
            key={repo.key}
            className="dsh-fleet-wt-repo"
            onMouseEnter={() => setHoveredBranch(repoId)}
            style={{
              borderRadius: 11,
              border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
              background: 'var(--fleet-bg)',
              overflow: 'hidden',
            }}
          >
            {/* Repo header */}
            <div
              className="dsh-fleet-wt-repo-head"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '9px 12px',
                background: 'var(--fleet-bg-elev)',
                borderBottom: isCollapsed ? 'none' : '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
              }}
            >
              <button
                ref={registerNode(repoId)}
                type="button"
                role="treeitem"
                tabIndex={repoFocused ? 0 : -1}
                aria-expanded={!isCollapsed}
                data-tree-node-id={repoId}
                className={`dsh-fleet-wt-collapse-btn dsh-fleet-tree-node${repoFocused ? ' dsh-fleet-tree-node--focused' : ''}`}
                onClick={() => {
                  setFocusedId(repoId)
                  toggleKey(repoId)
                }}
                onFocus={() => setFocusedId(repoId)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--fleet-text)',
                  cursor: 'pointer',
                  padding: '1px 3px',
                  borderRadius: 5,
                  minWidth: 0,
                  textAlign: 'left',
                }}
              >
                {isCollapsed ? <IconChevronRight size={13} /> : <IconChevronDown size={13} />}
                <IconFolder size={14} style={{ color: 'var(--fleet-accent)' }} />
                <strong style={{ fontSize: 13, fontWeight: 600 }}>{repo.label}</strong>
                {repo.isRemote && (
                  <span className="dsh-fleet-pill" style={{ fontSize: 10.5 }}>
                    <IconServer size={10} />
                    <span>{repo.machine}</span>
                  </span>
                )}
              </button>
              <div className="dsh-fleet-num" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--fleet-text-3)' }}>
                {isCollapsed && <CollapsedStatusRollup rollup={repo.rollup} />}
                <span className="dsh-fleet-pill">{repo.branchList.length} 工作树</span>
                <span className="dsh-fleet-pill">{repo.paneCount} 面板</span>
              </div>
            </div>

            {/* Worktree branches with 1px hover-highlighted indent guide */}
            {!isCollapsed && (
              <div
                className={`dsh-fleet-wt-branches dsh-fleet-tree-branch${repoGuideActive ? ' dsh-fleet-tree-branch--active' : ''}`}
                role="group"
                style={{
                  position: 'relative',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  padding: '10px 12px 12px 24px',
                }}
              >
                <span
                  aria-hidden="true"
                  className="dsh-fleet-tree-trunk"
                  style={{
                    position: 'absolute',
                    left: 14,
                    top: 10,
                    bottom: 18,
                    width: 1,
                    background: repoGuideActive
                      ? 'var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))'
                      : 'var(--dsw-alias-border-l2, var(--fleet-border-strong))',
                    transition: 'background 140ms ease',
                  }}
                />
                {repo.branchList.map((wt) => {
                  const wtId = `wt:${wt.key}`
                  const wtCollapsed = collapsedKeys.has(wtId)
                  const wtFocused = effectiveFocusedId === wtId
                  const wtGuideActive = hoveredBranch === wtId
                  const primaryPane = wt.panes.find((p) => p.agent !== null) || wt.panes[0] || null
                  const domStatus = dominantStatusOfRollup(wt.rollup)
                  const branchAccent = domStatus === 'idle'
                    ? 'var(--dsw-alias-border-l2, var(--fleet-border-strong))'
                    : STATUS_COLORS[domStatus]

                  return (
                    <div
                      key={wt.key}
                      className={`dsh-fleet-wt-branch-node${wt.isMain ? ' dsh-fleet-wt-branch-node--main' : ''}${wtGuideActive ? ' dsh-fleet-tree-branch--active' : ''}`}
                      onMouseEnter={(e) => {
                        e.stopPropagation()
                        setHoveredBranch(wtId)
                      }}
                      style={{
                        position: 'relative',
                        borderRadius: 9,
                        border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
                        borderLeft: `2.5px solid ${branchAccent}`,
                        background: 'var(--fleet-bg-elev)',
                        padding: '9px 11px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 7,
                      }}
                    >
                      {/* Horizontal connector tick */}
                      <span
                        aria-hidden="true"
                        className="dsh-fleet-tree-branch-tick"
                        style={{
                          position: 'absolute',
                          left: -12,
                          top: 17,
                          width: 10,
                          height: 1,
                          background: wtGuideActive || repoGuideActive
                            ? 'var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))'
                            : 'var(--dsw-alias-border-l2, var(--fleet-border-strong))',
                          transition: 'background 140ms ease',
                        }}
                      />

                      {/* Branch header + quick buttons */}
                      <div
                        className="dsh-fleet-wt-branch-head"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <button
                          ref={registerNode(wtId)}
                          type="button"
                          role="treeitem"
                          tabIndex={wtFocused ? 0 : -1}
                          aria-expanded={!wtCollapsed}
                          data-tree-node-id={wtId}
                          className={`dsh-fleet-tree-node${wtFocused ? ' dsh-fleet-tree-node--focused' : ''}`}
                          onClick={() => {
                            setFocusedId(wtId)
                            toggleKey(wtId)
                          }}
                          onFocus={() => setFocusedId(wtId)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            flexWrap: 'wrap',
                            minWidth: 0,
                            border: 'none',
                            background: 'transparent',
                            color: 'var(--fleet-text)',
                            padding: '1px 3px',
                            borderRadius: 5,
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          {wtCollapsed ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
                          {wt.isMain ? (
                            <IconGitBranch size={13} style={{ color: 'var(--fleet-accent)' }} />
                          ) : (
                            <IconWorktree size={13} style={{ color: 'var(--dsw-alias-chart-tools, #8b5cf6)' }} />
                          )}
                          <strong style={{ fontSize: 12.5, fontWeight: 600 }}>
                            {wt.isMain ? 'Main 工作区' : wt.name}
                          </strong>
                          <span className="dsh-fleet-pill" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11 }}>
                            {wt.branch}
                          </span>
                          {(wt.ahead > 0 || wt.behind > 0) && (
                            <span className="dsh-fleet-pill dsh-fleet-num" style={{ fontSize: 10.5 }}>
                              {wt.ahead > 0 ? `+${wt.ahead}` : ''}
                              {wt.ahead > 0 && wt.behind > 0 ? ' / ' : ''}
                              {wt.behind > 0 ? `-${wt.behind}` : ''}
                            </span>
                          )}
                          {wt.dirtyCount > 0 && (
                            <span className="dsh-fleet-pill dsh-fleet-pill--stale dsh-fleet-num">
                              {wt.dirtyCount} 改动
                            </span>
                          )}
                          {wt.conflict && (
                            <span className="dsh-fleet-pill dsh-fleet-pill--failed">
                              冲突风险
                            </span>
                          )}
                        </button>

                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {wtCollapsed && <CollapsedStatusRollup rollup={wt.rollup} />}
                          {onOpenDiff && primaryPane && (
                            <button
                              type="button"
                              className="dsh-fleet-btn dsh-fleet-btn--sm"
                              onClick={() => onOpenDiff(primaryPane.id, wt)}
                            >
                              <IconDiff size={11} />
                              <span>查看 Diff</span>
                            </button>
                          )}
                          {onSpawnInWorktree && !wt.isRemote && (
                            <button
                              type="button"
                              className="dsh-fleet-btn dsh-fleet-btn--sm"
                              onClick={() => onSpawnInWorktree({
                                cwd: wt.cwd || repo.path,
                                branch: wt.branch,
                                worktree: wt.isMain ? null : wt.name,
                                repo: repo.label,
                              })}
                            >
                              <IconPlay size={10} />
                              <span>在此派活</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Resident Agents & Shells */}
                      {!wtCollapsed && (
                        wt.panes.length === 0 ? (
                          <div style={{ fontSize: 11.5, color: 'var(--fleet-text-3)', paddingLeft: 6 }}>
                            暂无驻留 Agent
                          </div>
                        ) : (
                          <div
                            className={`dsh-fleet-wt-agents dsh-fleet-tree-branch${wtGuideActive ? ' dsh-fleet-tree-branch--active' : ''}`}
                            role="group"
                            style={{
                              position: 'relative',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 5,
                              paddingLeft: 14,
                            }}
                          >
                            <span
                              aria-hidden="true"
                              style={{
                                position: 'absolute',
                                left: 5,
                                top: 4,
                                bottom: 10,
                                width: 1,
                                background: wtGuideActive
                                  ? 'var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))'
                                  : 'var(--dsw-alias-border-l2, var(--fleet-border))',
                                transition: 'background 140ms ease',
                              }}
                            />
                            {wt.panes.map((pane) => {
                              const paneNodeId = `pane:${pane.id}`
                              const status = paneEffectiveStatus(pane, now)
                              const title = titleOverrides[pane.id] || paneDisplayTitle(pane)
                              const brief = paneWorkBrief(pane)
                              const selected = pane.id === selectedId
                              const isFocused = effectiveFocusedId === paneNodeId
                              const isShell = pane.agent === null
                              const runtime = extractRuntimeBadge(pane)
                              const elapsed = finite(pane.stateSince) ? formatElapsed(Math.max(0, now - pane.stateSince)) : '—'

                              return (
                                <WithTaskHover
                                  key={pane.id}
                                  pane={pane}
                                  now={now}
                                  disabled={editingPaneId === pane.id}
                                  onSelect={onSelectPane}
                                  onPinRight={onPinRight}
                                  onOpenTerminal={onOpenTerminal}
                                >
                                  <div
                                    ref={registerNode(paneNodeId)}
                                    role="treeitem"
                                    tabIndex={isFocused ? 0 : -1}
                                    aria-selected={selected}
                                    data-tree-node-id={paneNodeId}
                                    className={`dsh-fleet-wt-pane-row dsh-fleet-tree-node${selected ? ' dsh-fleet-wt-pane-row--selected' : ''}${isFocused ? ' dsh-fleet-tree-node--focused' : ''}`}
                                    onClick={() => {
                                      if (editingPaneId === pane.id) return
                                      setFocusedId(paneNodeId)
                                      onSelectPane?.(pane.id)
                                    }}
                                    onFocus={() => setFocusedId(paneNodeId)}
                                    style={{
                                      position: 'relative',
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: 3,
                                      padding: '7px 10px',
                                      borderRadius: 8,
                                      border: selected
                                        ? '1px solid var(--fleet-border-selected)'
                                        : '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
                                      background: selected
                                        ? 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 8%, var(--fleet-bg))'
                                        : 'var(--fleet-bg)',
                                      cursor: 'pointer',
                                    }}
                                  >
                                    <span
                                      aria-hidden="true"
                                      style={{
                                        position: 'absolute',
                                        left: -9,
                                        top: 15,
                                        width: 9,
                                        height: 1,
                                        background: wtGuideActive
                                          ? 'var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))'
                                          : 'var(--dsw-alias-border-l2, var(--fleet-border))',
                                        transition: 'background 140ms ease',
                                      }}
                                    />
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                                      {isShell ? (
                                        <IconTerminal size={14} style={{ color: 'var(--fleet-text-3)' }} />
                                      ) : (
                                        <AgentGlyph kind={pane.agent?.kind} isRemote={wt.isRemote} size={15} />
                                      )}
                                      <InlineEditableTitle
                                        paneId={pane.id}
                                        title={title}
                                        editing={editingPaneId === pane.id}
                                        onStartRename={onRenamePane ? setEditingPaneId : null}
                                        onCommitRename={handleCommitRename}
                                        onCancelRename={() => setEditingPaneId(null)}
                                        style={{
                                          fontSize: 12.5,
                                          fontWeight: 580,
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                          whiteSpace: 'nowrap',
                                          flex: '1 1 auto',
                                          minWidth: 0,
                                        }}
                                      />
                                      {runtime?.model && (
                                        <span className="dsh-fleet-pill" style={{ fontSize: 10, fontFamily: 'var(--fleet-mono)' }}>
                                          {runtime.model}
                                        </span>
                                      )}
                                      <span className={dotClassFor(status)} />
                                      <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
                                        {elapsed}
                                      </span>
                                    </div>
                                    {brief && (
                                      <div
                                        style={{
                                          fontSize: 11.5,
                                          color: 'var(--fleet-text-2)',
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                          whiteSpace: 'nowrap',
                                          paddingLeft: 22,
                                        }}
                                      >
                                        {brief}
                                      </div>
                                    )}
                                  </div>
                                </WithTaskHover>
                              )
                            })}
                          </div>
                        )
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}

/* ============================================================================
 * 2. TabSpatialBlueprint (Proportional Interactive Split-Pane Blueprint Cards)
 * ============================================================================ */

function buildSyntheticTabLayout(workspaceId, tabId, tabPanes) {
  const area = { x: 0, y: 0, width: 100, height: 100 }
  const count = tabPanes.length
  const cells = []
  const splits = []

  if (count === 1) {
    cells.push({
      paneId: tabPanes[0].id,
      focused: Boolean(tabPanes[0].focused),
      rect: { x: 0, y: 0, width: 100, height: 100 },
    })
  } else if (count === 2) {
    cells.push({ paneId: tabPanes[0].id, focused: Boolean(tabPanes[0].focused), rect: { x: 0, y: 0, width: 50, height: 100 } })
    cells.push({ paneId: tabPanes[1].id, focused: Boolean(tabPanes[1].focused), rect: { x: 50, y: 0, width: 50, height: 100 } })
    splits.push({ id: `syn-${tabId}-v`, direction: 'vertical', ratio: 0.5, rect: { x: 50, y: 0, width: 0, height: 100 } })
  } else if (count === 3) {
    cells.push({ paneId: tabPanes[0].id, focused: Boolean(tabPanes[0].focused), rect: { x: 0, y: 0, width: 54, height: 100 } })
    cells.push({ paneId: tabPanes[1].id, focused: Boolean(tabPanes[1].focused), rect: { x: 54, y: 0, width: 46, height: 50 } })
    cells.push({ paneId: tabPanes[2].id, focused: Boolean(tabPanes[2].focused), rect: { x: 54, y: 50, width: 46, height: 50 } })
    splits.push({ id: `syn-${tabId}-v`, direction: 'vertical', ratio: 0.54, rect: { x: 54, y: 0, width: 0, height: 100 } })
    splits.push({ id: `syn-${tabId}-h`, direction: 'horizontal', ratio: 0.5, rect: { x: 54, y: 50, width: 46, height: 0 } })
  } else {
    const cols = Math.ceil(Math.sqrt(count))
    const rows = Math.ceil(count / cols)
    const cw = 100 / cols
    const ch = 100 / rows
    tabPanes.forEach((p, idx) => {
      const r = Math.floor(idx / cols)
      const c = idx % cols
      const isLastRow = r === rows - 1
      const inLastRow = count - (rows - 1) * cols
      const cellW = isLastRow && inLastRow < cols ? 100 / inLastRow : cw
      const cellX = isLastRow && inLastRow < cols ? c * cellW : c * cw
      cells.push({
        paneId: p.id,
        focused: Boolean(p.focused),
        rect: { x: cellX, y: r * ch, width: cellW, height: ch },
      })
    })
  }

  const focused = tabPanes.find((p) => p.focused)
  return {
    workspaceId,
    tabId,
    area,
    zoomed: false,
    focusedPaneId: focused?.id || null,
    panes: cells,
    splits,
    synthetic: true,
  }
}

/**
 * Pure helper normalizing real Herdr `PaneLayoutSnapshot[]` plus graceful synthetic
 * layout fallback for any tabs lacking native layout snapshots.
 */
export function synthesizeTabLayouts(panes = [], layouts = [], workspaces = []) {
  const safePanes = Array.isArray(panes) ? panes.filter(Boolean) : []
  const paneById = new Map(safePanes.map((p) => [p.id, p]))
  const wsMetaById = new Map(
    (Array.isArray(workspaces) ? workspaces : [])
      .filter((w) => w && w.id)
      .map((w) => [w.id, w]),
  )

  const resolvePane = (pid) => {
    if (!pid) return null
    if (paneById.has(pid)) return paneById.get(pid)
    for (const p of safePanes) {
      if (typeof p.id === 'string' && p.id.endsWith(`:${pid}`)) return p
    }
    return null
  }

  const coveredPaneIds = new Set()
  const tabCards = []

  if (Array.isArray(layouts)) {
    for (const snap of layouts) {
      if (!snap || typeof snap !== 'object' || !Array.isArray(snap.panes) || snap.panes.length === 0) continue
      const areaW = finite(snap.area?.width) && snap.area.width > 0 ? snap.area.width : 100
      const areaH = finite(snap.area?.height) && snap.area.height > 0 ? snap.area.height : 100
      const areaX = finite(snap.area?.x) ? snap.area.x : 0
      const areaY = finite(snap.area?.y) ? snap.area.y : 0

      let firstPane = null
      const normalizedCells = snap.panes.map((entry, idx) => {
        const pid = entry.paneId || entry.pane_id || `cell-${idx}`
        const pane = resolvePane(pid)
        if (pane) {
          coveredPaneIds.add(pane.id)
          if (!firstPane) firstPane = pane
        }
        const rx = finite(entry.rect?.x) ? entry.rect.x : areaX
        const ry = finite(entry.rect?.y) ? entry.rect.y : areaY
        const rw = finite(entry.rect?.width) && entry.rect.width > 0 ? entry.rect.width : areaW
        const rh = finite(entry.rect?.height) && entry.rect.height > 0 ? entry.rect.height : areaH
        return {
          paneId: pane?.id || pid,
          pane,
          focused: Boolean(entry.focused || snap.focusedPaneId === pid || pane?.focused),
          pct: {
            left: Math.max(0, Math.min(100, ((rx - areaX) / areaW) * 100)),
            top: Math.max(0, Math.min(100, ((ry - areaY) / areaH) * 100)),
            width: Math.max(4, Math.min(100, (rw / areaW) * 100)),
            height: Math.max(8, Math.min(100, (rh / areaH) * 100)),
          },
        }
      })

      const normalizedSplits = (Array.isArray(snap.splits) ? snap.splits : []).map((sp, i) => ({
        id: sp.id || `sp-${i}`,
        direction: sp.direction || 'vertical',
        ratio: finite(sp.ratio) ? sp.ratio : 0.5,
        pct: sp.rect
          ? {
              left: Math.max(0, Math.min(100, (((sp.rect.x ?? areaX) - areaX) / areaW) * 100)),
              top: Math.max(0, Math.min(100, (((sp.rect.y ?? areaY) - areaY) / areaH) * 100)),
              width: Math.max(0, Math.min(100, ((sp.rect.width ?? 0) / areaW) * 100)),
              height: Math.max(0, Math.min(100, ((sp.rect.height ?? 0) / areaH) * 100)),
            }
          : null,
      }))

      const wsId = snap.workspaceId || firstPane?.workspaceId || 'default'
      const machine = firstPane ? paneMachineKey(firstPane) : (snap.machine || 'local')
      const wsLabel = firstPane?.workspaceLabel || wsMetaById.get(wsId)?.label || wsId
      const tabLabel = snap.tabLabel || firstPane?.tabLabel || snap.tabId || 'Tab'

      tabCards.push({
        key: `layout:${machine}:${wsId}:${snap.tabId || tabCards.length}`,
        workspaceKey: `${machine}:${wsId}`,
        workspaceId: wsId,
        workspaceLabel: wsLabel,
        machine,
        isRemote: machine !== 'local',
        tabId: snap.tabId || `tab-${tabCards.length}`,
        tabLabel,
        zoomed: Boolean(snap.zoomed),
        synthetic: false,
        cells: normalizedCells,
        splits: normalizedSplits,
      })
    }
  }

  const remainingByTab = new Map()
  for (const pane of safePanes) {
    if (coveredPaneIds.has(pane.id) || isBotPane(pane)) continue
    const machine = paneMachineKey(pane)
    const wsId = pane.workspaceId || 'default'
    const tabId = pane.tabId || 'main'
    const key = `${machine}:${wsId}:${tabId}`
    if (!remainingByTab.has(key)) {
      remainingByTab.set(key, {
        machine,
        wsId,
        wsLabel: pane.workspaceLabel || wsMetaById.get(wsId)?.label || pathBasename(pane.cwd) || wsId,
        tabId,
        tabLabel: pane.tabLabel || tabId,
        panes: [],
      })
    }
    remainingByTab.get(key).panes.push(pane)
  }

  for (const [key, grp] of remainingByTab.entries()) {
    const syn = buildSyntheticTabLayout(grp.wsId, grp.tabId, grp.panes)
    tabCards.push({
      key: `syn:${key}`,
      workspaceKey: `${grp.machine}:${grp.wsId}`,
      workspaceId: grp.wsId,
      workspaceLabel: grp.wsLabel,
      machine: grp.machine,
      isRemote: grp.machine !== 'local',
      tabId: grp.tabId,
      tabLabel: grp.tabLabel,
      zoomed: false,
      synthetic: true,
      cells: syn.panes.map((c) => ({
        paneId: c.paneId,
        pane: paneById.get(c.paneId) || null,
        focused: c.focused,
        pct: {
          left: c.rect.x,
          top: c.rect.y,
          width: c.rect.width,
          height: c.rect.height,
        },
      })),
      splits: syn.splits.map((s) => ({
        id: s.id,
        direction: s.direction,
        ratio: s.ratio,
        pct: {
          left: s.rect.x,
          top: s.rect.y,
          width: s.rect.width,
          height: s.rect.height,
        },
      })),
    })
  }

  const wsGroups = new Map()
  for (const card of tabCards) {
    if (!wsGroups.has(card.workspaceKey)) {
      wsGroups.set(card.workspaceKey, {
        key: card.workspaceKey,
        workspaceId: card.workspaceId,
        label: card.workspaceLabel,
        machine: card.machine,
        isRemote: card.isRemote,
        tabs: [],
        paneCount: 0,
      })
    }
    const g = wsGroups.get(card.workspaceKey)
    g.tabs.push(card)
    g.paneCount += card.cells.length
  }

  return Array.from(wsGroups.values()).sort((a, b) => {
    if (a.isRemote !== b.isRemote) return a.isRemote ? 1 : -1
    return b.paneCount - a.paneCount || a.label.localeCompare(b.label)
  })
}

export function TabSpatialBlueprint({
  panes = [],
  layouts = [],
  workspaces = [],
  now = Date.now(),
  selectedId = null,
  onSelectPane,
  onZoomPane,
  onPinRight,
  onOpenTerminal,
  onRenamePane = null,
}) {
  const [editingPaneId, setEditingPaneId] = useState(null)
  const [titleOverrides, setTitleOverrides] = useState(() => ({}))

  const wsGroups = useMemo(
    () => synthesizeTabLayouts(panes, layouts, workspaces),
    [panes, layouts, workspaces],
  )

  const handleCommitRename = useCallback(async (paneId, nextTitle) => {
    setEditingPaneId(null)
    const clean = String(nextTitle || '').trim()
    if (!paneId || !clean) return
    setTitleOverrides((prev) => ({ ...prev, [paneId]: clean }))
    if (typeof onRenamePane === 'function') {
      const res = await onRenamePane(paneId, clean)
      if (res && res.ok === false) {
        setTitleOverrides((prev) => {
          const copy = { ...prev }
          delete copy[paneId]
          return copy
        })
      }
    }
  }, [onRenamePane])

  if (wsGroups.length === 0) {
    return (
      <div className="dsh-fleet-empty dsh-fleet-structure-empty" data-structure-lens="spatial">
        <strong>暂无 Tab 分屏空间布局</strong>
        <div style={{ fontSize: 12, color: 'var(--fleet-text-3)' }}>
          连接 Herdr 后，将按真实分屏宽高比例呈现每个工作区与标签页内的所有 Agent 与 Shell 面板。
        </div>
      </div>
    )
  }

  return (
    <div
      className="dsh-fleet-spatial-blueprint"
      data-structure-lens="spatial"
      style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
    >
      {wsGroups.map((ws) => (
        <section
          key={ws.key}
          className="dsh-fleet-blueprint-ws"
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <div
            className="dsh-fleet-blueprint-ws-head"
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <IconFolder size={14} style={{ color: 'var(--fleet-accent)' }} />
              <strong style={{ fontSize: 13, fontWeight: 600 }}>{ws.label}</strong>
              {ws.isRemote && (
                <span className="dsh-fleet-pill" style={{ fontSize: 10.5 }}>
                  <IconServer size={10} />
                  <span>{ws.machine}</span>
                </span>
              )}
            </div>
            <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
              {ws.tabs.length} 个 Tab · {ws.paneCount} 个分屏面板
            </span>
          </div>

          <div
            className="dsh-fleet-blueprint-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(310px, 1fr))',
              gap: 12,
            }}
          >
            {ws.tabs.map((tab) => (
              <div
                key={tab.key}
                className="dsh-fleet-blueprint-tab-card"
                data-blueprint-tab={tab.tabId}
                style={{
                  borderRadius: 11,
                  border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
                  background: 'var(--fleet-bg)',
                  padding: '10px 11px 11px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <IconLayout size={13} style={{ color: 'var(--fleet-text-2)' }} />
                    <strong
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {tab.tabLabel}
                    </strong>
                  </span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                    {tab.zoomed && (
                      <span className="dsh-fleet-pill dsh-fleet-pill--running">
                        <IconExpand size={10} />
                        <span>已缩放</span>
                      </span>
                    )}
                    <span className="dsh-fleet-pill dsh-fleet-num" style={{ fontSize: 10.5 }}>
                      <IconSplit size={10} />
                      <span>{tab.cells.length} 格</span>
                    </span>
                    <span style={{ fontSize: 10, color: 'var(--fleet-text-3)' }}>
                      {tab.synthetic ? '合成布局' : '真实几何'}
                    </span>
                  </div>
                </div>

                {/* Proportional interactive split-pane blueprint canvas */}
                <div
                  className="dsh-fleet-blueprint-canvas"
                  style={{
                    position: 'relative',
                    width: '100%',
                    height: 176,
                    borderRadius: 8,
                    border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
                    background: 'var(--fleet-bg-elev)',
                    overflow: 'hidden',
                  }}
                >
                  {tab.splits.map((sp) => {
                    if (!sp.pct) return null
                    const isVert = sp.direction === 'vertical' || sp.direction === 'row' || sp.pct.height > sp.pct.width
                    return (
                      <div
                        key={sp.id}
                        aria-hidden="true"
                        className="dsh-fleet-blueprint-split"
                        style={{
                          position: 'absolute',
                          left: `${sp.pct.left}%`,
                          top: `${sp.pct.top}%`,
                          width: isVert ? 1 : `${sp.pct.width}%`,
                          height: isVert ? `${sp.pct.height}%` : 1,
                          borderLeft: isVert ? '1px dashed var(--dsw-alias-border-l2, var(--fleet-border-strong))' : 'none',
                          borderTop: !isVert ? '1px dashed var(--dsw-alias-border-l2, var(--fleet-border-strong))' : 'none',
                          pointerEvents: 'none',
                          zIndex: 1,
                        }}
                      />
                    )
                  })}

                  {tab.cells.map((cell) => {
                    const pane = cell.pane
                    const isShell = !pane || pane.agent === null
                    const status = pane ? paneEffectiveStatus(pane, now) : 'idle'
                    const accent = STATUS_COLORS[status] || STATUS_COLORS.idle
                    const selected = selectedId === cell.paneId
                    const title = titleOverrides[cell.paneId] || (pane ? paneDisplayTitle(pane) : cell.paneId)
                    const brief = pane ? paneWorkBrief(pane) : ''
                    const runtime = pane ? extractRuntimeBadge(pane) : null
                    const showBrief = cell.pct.height >= 45 && cell.pct.width >= 35 && Boolean(brief)
                    const elapsed = pane && finite(pane.stateSince) ? formatElapsed(Math.max(0, now - pane.stateSince)) : null

                    return (
                      <div
                        key={cell.paneId}
                        style={{
                          position: 'absolute',
                          left: `calc(${cell.pct.left.toFixed(2)}% + 3px)`,
                          top: `calc(${cell.pct.top.toFixed(2)}% + 3px)`,
                          width: `calc(${cell.pct.width.toFixed(2)}% - 6px)`,
                          height: `calc(${cell.pct.height.toFixed(2)}% - 6px)`,
                          zIndex: selected ? 3 : 2,
                        }}
                      >
                        <WithTaskHover
                          pane={pane}
                          now={now}
                          disabled={!pane || editingPaneId === cell.paneId}
                          onSelect={onSelectPane}
                          onPinRight={onPinRight}
                          onOpenTerminal={onOpenTerminal}
                          placement="top"
                          style={{ width: '100%', height: '100%' }}
                        >
                          <div
                            role="button"
                            tabIndex={0}
                            data-blueprint-pane-id={cell.paneId}
                            className={`dsh-fleet-blueprint-cell${isShell ? ' dsh-fleet-blueprint-cell--shell' : ' dsh-fleet-blueprint-cell--agent'}${selected ? ' dsh-fleet-blueprint-cell--selected' : ''}${cell.focused ? ' dsh-fleet-blueprint-cell--focused' : ''}`}
                            onClick={() => {
                              if (editingPaneId === cell.paneId) return
                              onSelectPane?.(cell.paneId)
                            }}
                            onKeyDown={(e) => {
                              if (editingPaneId === cell.paneId) return
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                onSelectPane?.(cell.paneId)
                              } else if (e.key === 'F2' && pane && onRenamePane) {
                                e.preventDefault()
                                setEditingPaneId(cell.paneId)
                              }
                            }}
                            style={{
                              width: '100%',
                              height: '100%',
                              borderRadius: 6,
                              padding: '6px 7px',
                              border: selected
                                ? '1.5px solid var(--fleet-border-selected)'
                                : isShell
                                  ? '0.5px dashed var(--dsw-alias-border-l2, var(--fleet-border-strong))'
                                  : `0.5px solid color-mix(in srgb, ${accent} 44%, var(--fleet-border))`,
                              borderLeft: isShell
                                ? '0.5px dashed var(--dsw-alias-border-l2, var(--fleet-border-strong))'
                                : `3px solid ${accent}`,
                              background: selected
                                ? 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 10%, var(--fleet-bg))'
                                : isShell
                                  ? 'color-mix(in srgb, var(--fleet-bg) 72%, transparent)'
                                  : 'var(--fleet-bg)',
                              display: 'flex',
                              flexDirection: 'column',
                              justifyContent: 'space-between',
                              gap: 3,
                              overflow: 'hidden',
                              cursor: 'pointer',
                              boxShadow: cell.focused && !selected
                                ? '0 0 0 1px color-mix(in srgb, var(--fleet-accent) 45%, transparent)'
                                : 'none',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                              {isShell ? (
                                <IconTerminal size={12} style={{ color: 'var(--fleet-text-3)', flexShrink: 0 }} />
                              ) : (
                                <AgentGlyph kind={pane.agent?.kind} isRemote={tab.isRemote} size={13} />
                              )}
                              <InlineEditableTitle
                                paneId={cell.paneId}
                                title={title}
                                editing={editingPaneId === cell.paneId}
                                onStartRename={pane && onRenamePane ? setEditingPaneId : null}
                                onCommitRename={handleCommitRename}
                                onCancelRename={() => setEditingPaneId(null)}
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: isShell ? 480 : 600,
                                  color: isShell ? 'var(--fleet-text-2)' : 'var(--fleet-text)',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  flex: '1 1 auto',
                                  minWidth: 0,
                                }}
                              />
                              {!isShell && <span className={dotClassFor(status)} />}
                              {onZoomPane && (
                                <button
                                  type="button"
                                  className="dsh-fleet-blueprint-zoom-btn"
                                  title="缩放此 Pane (pane.zoom)"
                                  aria-label={`缩放 ${title}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    onZoomPane(cell.paneId)
                                  }}
                                  style={{
                                    border: 'none',
                                    background: 'transparent',
                                    color: 'var(--fleet-text-3)',
                                    padding: 2,
                                    borderRadius: 4,
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    flexShrink: 0,
                                  }}
                                >
                                  <IconZoom size={11} />
                                </button>
                              )}
                            </div>

                            {showBrief && (
                              <div
                                style={{
                                  fontSize: 10.5,
                                  color: 'var(--fleet-text-2)',
                                  overflow: 'hidden',
                                  display: '-webkit-box',
                                  WebkitLineClamp: 2,
                                  WebkitBoxOrient: 'vertical',
                                  lineHeight: 1.35,
                                }}
                              >
                                {brief}
                              </div>
                            )}

                            <div
                              className="dsh-fleet-num"
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 4,
                                fontSize: 10,
                                color: 'var(--fleet-text-3)',
                              }}
                            >
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {isShell ? 'Shell' : (runtime?.model || pane.agent?.kind || 'agent')}
                              </span>
                              {elapsed && (
                                <span style={{ flexShrink: 0 }}>{elapsed}</span>
                              )}
                            </div>
                          </div>
                        </WithTaskHover>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

/* ============================================================================
 * 3. HostHierarchyTree (Collapsible 4-Tier: Host -> Workspace -> Tab -> Pane)
 * ============================================================================ */

export function HostHierarchyTree({
  panes = [],
  machines = [],
  now = Date.now(),
  selectedId = null,
  onSelectPane,
  onPinRight,
  onOpenTerminal,
  onRenamePane = null,
}) {
  const [collapsed, setCollapsed] = useState(() => new Set())
  const [showShells, setShowShells] = useState(true)
  const [focusedId, setFocusedId] = useState(null)
  const [hoveredBranch, setHoveredBranch] = useState(null)
  const [editingPaneId, setEditingPaneId] = useState(null)
  const [titleOverrides, setTitleOverrides] = useState(() => ({}))
  const nodeRefs = useRef(new Map())

  const tree = useMemo(() => {
    const machineMeta = new Map()
    if (Array.isArray(machines)) {
      for (const m of machines) {
        if (!m || typeof m !== 'object') continue
        const key = (m.isLocal || m.label === 'local' || m.id === 'local') ? 'local' : (m.label || m.id)
        if (key) machineMeta.set(key, m)
      }
    }

    const hostMap = new Map()
    const filteredPanes = (Array.isArray(panes) ? panes : []).filter((p) => {
      if (!p) return false
      if (!showShells && p.agent === null) return false
      return true
    })

    for (const pane of filteredPanes) {
      const mKey = paneMachineKey(pane)
      const meta = machineMeta.get(mKey)
      if (!hostMap.has(mKey)) {
        hostMap.set(mKey, {
          key: `host:${mKey}`,
          machineKey: mKey,
          label: mKey === 'local' ? (meta?.label && meta.label !== 'local' ? meta.label : '本机') : mKey,
          isRemote: mKey !== 'local',
          latencyMs: finite(meta?.latencyMs) ? Math.round(meta.latencyMs) : null,
          readOnly: Boolean(meta?.readOnly || (mKey !== 'local' && pane.writable === false)),
          workspaces: new Map(),
          allPanes: [],
          paneCount: 0,
        })
      }
      const host = hostMap.get(mKey)
      host.paneCount += 1
      host.allPanes.push(pane)

      const wsId = pane.workspaceId || 'default'
      const wsKey = `ws:${mKey}:${wsId}`
      if (!host.workspaces.has(wsKey)) {
        host.workspaces.set(wsKey, {
          key: wsKey,
          id: wsId,
          label: (typeof pane.workspaceLabel === 'string' && pane.workspaceLabel.trim())
            || pathBasename(pane.cwd)
            || wsId,
          tabs: new Map(),
          allPanes: [],
          paneCount: 0,
        })
      }
      const ws = host.workspaces.get(wsKey)
      ws.paneCount += 1
      ws.allPanes.push(pane)

      const tabId = pane.tabId || 'main'
      const tabKey = `tab:${mKey}:${wsId}:${tabId}`
      if (!ws.tabs.has(tabKey)) {
        ws.tabs.set(tabKey, {
          key: tabKey,
          id: tabId,
          label: (typeof pane.tabLabel === 'string' && pane.tabLabel.trim()) || tabId,
          panes: [],
        })
      }
      ws.tabs.get(tabKey).panes.push(pane)
    }

    return Array.from(hostMap.values())
      .map((host) => ({
        ...host,
        rollup: summarizeRollup(host.allPanes, now),
        wsList: Array.from(host.workspaces.values()).map((ws) => ({
          ...ws,
          rollup: summarizeRollup(ws.allPanes, now),
          tabList: Array.from(ws.tabs.values()).map((tab) => ({
            ...tab,
            rollup: summarizeRollup(tab.panes, now),
          })),
        })),
      }))
      .sort((a, b) => {
        if (a.isRemote !== b.isRemote) return a.isRemote ? 1 : -1
        return a.label.localeCompare(b.label)
      })
  }, [panes, machines, now, showShells])

  const allCollapsibleKeys = useMemo(() => {
    const keys = []
    for (const h of tree) {
      keys.push(h.key)
      for (const w of h.wsList) {
        keys.push(w.key)
        for (const t of w.tabList) keys.push(t.key)
      }
    }
    return keys
  }, [tree])

  const visibleItems = useMemo(() => {
    const list = []
    for (const h of tree) {
      const hExp = !collapsed.has(h.key)
      list.push({
        id: h.key,
        parentId: null,
        isExpandable: h.wsList.length > 0,
        expanded: hExp,
        firstChildId: hExp && h.wsList[0] ? h.wsList[0].key : null,
        paneId: null,
      })
      if (!hExp) continue
      for (const w of h.wsList) {
        const wExp = !collapsed.has(w.key)
        list.push({
          id: w.key,
          parentId: h.key,
          isExpandable: w.tabList.length > 0,
          expanded: wExp,
          firstChildId: wExp && w.tabList[0] ? w.tabList[0].key : null,
          paneId: null,
        })
        if (!wExp) continue
        for (const t of w.tabList) {
          const tExp = !collapsed.has(t.key)
          list.push({
            id: t.key,
            parentId: w.key,
            isExpandable: t.panes.length > 0,
            expanded: tExp,
            firstChildId: tExp && t.panes[0] ? `pane:${t.panes[0].id}` : null,
            paneId: null,
          })
          if (!tExp) continue
          for (const p of t.panes) {
            list.push({
              id: `pane:${p.id}`,
              parentId: t.key,
              isExpandable: false,
              expanded: false,
              firstChildId: null,
              paneId: p.id,
            })
          }
        }
      }
    }
    return list
  }, [tree, collapsed])

  const effectiveFocusedId = useMemo(() => {
    if (focusedId && visibleItems.some((it) => it.id === focusedId)) return focusedId
    if (selectedId && visibleItems.some((it) => it.paneId === selectedId)) return `pane:${selectedId}`
    return visibleItems[0]?.id ?? null
  }, [focusedId, visibleItems, selectedId])

  const allCollapsed = allCollapsibleKeys.length > 0 && collapsed.size >= allCollapsibleKeys.length

  const toggleKey = useCallback((key) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const setKeyCollapsed = useCallback((key, shouldCollapse) => {
    setCollapsed((prev) => {
      const has = prev.has(key)
      if (has === shouldCollapse) return prev
      const next = new Set(prev)
      if (shouldCollapse) next.add(key)
      else next.delete(key)
      return next
    })
  }, [])

  const toggleExpandAll = () => {
    if (allCollapsed) setCollapsed(new Set())
    else setCollapsed(new Set(allCollapsibleKeys))
  }

  const registerNode = useCallback((id) => (el) => {
    if (el) nodeRefs.current.set(id, el)
    else nodeRefs.current.delete(id)
  }, [])

  const focusNode = useCallback((id) => {
    if (!id) return
    setFocusedId(id)
    requestAnimationFrame(() => {
      const el = nodeRefs.current.get(id)
      el?.focus?.()
      el?.scrollIntoView?.({ block: 'nearest' })
    })
  }, [])

  const handleTreeKeyDown = useCallback((e) => {
    if (editingPaneId) return
    const len = visibleItems.length
    if (len === 0) return
    const curIdx = visibleItems.findIndex((it) => it.id === effectiveFocusedId)
    const idx = curIdx >= 0 ? curIdx : 0
    const cur = visibleItems[idx]
    if (!cur) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      const next = visibleItems[Math.min(len - 1, idx + 1)]
      if (next) focusNode(next.id)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const prev = visibleItems[Math.max(0, idx - 1)]
      if (prev) focusNode(prev.id)
    } else if (e.key === 'Home') {
      e.preventDefault()
      e.stopPropagation()
      focusNode(visibleItems[0].id)
    } else if (e.key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      focusNode(visibleItems[len - 1].id)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      e.stopPropagation()
      if (cur.isExpandable && !cur.expanded) setKeyCollapsed(cur.id, false)
      else if (cur.isExpandable && cur.expanded && cur.firstChildId) focusNode(cur.firstChildId)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      e.stopPropagation()
      if (cur.isExpandable && cur.expanded) setKeyCollapsed(cur.id, true)
      else if (cur.parentId) focusNode(cur.parentId)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      if (cur.paneId) onSelectPane?.(cur.paneId)
      else if (cur.isExpandable) toggleKey(cur.id)
    } else if (e.key === 'F2' && cur.paneId && onRenamePane) {
      e.preventDefault()
      e.stopPropagation()
      setEditingPaneId(cur.paneId)
    }
  }, [editingPaneId, visibleItems, effectiveFocusedId, focusNode, setKeyCollapsed, toggleKey, onSelectPane, onRenamePane])

  const handleCommitRename = useCallback(async (paneId, nextTitle) => {
    setEditingPaneId(null)
    const clean = String(nextTitle || '').trim()
    if (!paneId || !clean) return
    setTitleOverrides((prev) => ({ ...prev, [paneId]: clean }))
    if (typeof onRenamePane === 'function') {
      const res = await onRenamePane(paneId, clean)
      if (res && res.ok === false) {
        setTitleOverrides((prev) => {
          const copy = { ...prev }
          delete copy[paneId]
          return copy
        })
      }
    }
  }, [onRenamePane])

  if (tree.length === 0) {
    return (
      <div className="dsh-fleet-empty dsh-fleet-structure-empty" data-structure-lens="hierarchy">
        <strong>暂无主机层级节点</strong>
        <div style={{ fontSize: 12, color: 'var(--fleet-text-3)' }}>
          连接本机或远程 Herdr 后，将按 主机 → 工作区 → Tab → Pane 四层展示所有会话结构。
        </div>
      </div>
    )
  }

  return (
    <div
      className="dsh-fleet-host-tree dsh-fleet-tree-guides"
      role="tree"
      aria-label="主机层级结构树"
      data-structure-lens="hierarchy"
      onKeyDown={handleTreeKeyDown}
      onMouseLeave={() => setHoveredBranch(null)}
      style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
    >
      {/* Toolbar */}
      <div
        className="dsh-fleet-host-tree-bar"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--fleet-text-2)' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <IconServer size={12} /> 主机
          </span>
          <span style={{ color: 'var(--fleet-text-3)' }}>›</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <IconFolder size={12} /> 工作区
          </span>
          <span style={{ color: 'var(--fleet-text-3)' }}>›</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <IconLayout size={12} /> Tab
          </span>
          <span style={{ color: 'var(--fleet-text-3)' }}>›</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <IconTerminal size={12} /> Pane
          </span>
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className={`dsh-fleet-btn dsh-fleet-btn--sm${!showShells ? ' dsh-fleet-btn--active' : ''}`}
            onClick={() => setShowShells((v) => !v)}
            aria-pressed={!showShells}
          >
            <IconTerminal size={11} />
            <span>{showShells ? '隐藏 Shell' : '显示 Shell'}</span>
          </button>
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            onClick={toggleExpandAll}
          >
            {allCollapsed ? '全部展开' : '全部折叠'}
          </button>
        </div>
      </div>

      {/* Tier 1: Hosts */}
      {tree.map((host) => {
        const hostClosed = collapsed.has(host.key)
        const hostFocused = effectiveFocusedId === host.key
        const hostActive = hoveredBranch === host.key
        return (
          <div
            key={host.key}
            className={`dsh-fleet-tier-host${host.isRemote ? ' dsh-fleet-tier-host--remote' : ''}`}
            onMouseEnter={() => setHoveredBranch(host.key)}
            style={{
              borderRadius: 11,
              border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
              background: 'var(--fleet-bg)',
              overflow: 'hidden',
            }}
          >
            <button
              ref={registerNode(host.key)}
              type="button"
              role="treeitem"
              tabIndex={hostFocused ? 0 : -1}
              aria-expanded={!hostClosed}
              data-tree-node-id={host.key}
              className={`dsh-fleet-tier-row dsh-fleet-tier-row--host dsh-fleet-tree-node${hostFocused ? ' dsh-fleet-tree-node--focused' : ''}`}
              onClick={() => {
                setFocusedId(host.key)
                toggleKey(host.key)
              }}
              onFocus={() => setFocusedId(host.key)}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '9px 12px',
                border: 'none',
                borderBottom: hostClosed ? 'none' : '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
                background: 'var(--fleet-bg-elev)',
                color: 'var(--fleet-text)',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                {hostClosed ? <IconChevronRight size={13} /> : <IconChevronDown size={13} />}
                <IconServer size={14} style={{ color: host.isRemote ? 'var(--dsw-alias-chart-tools, #8b5cf6)' : 'var(--fleet-accent)' }} />
                <strong style={{ fontSize: 13, fontWeight: 600 }}>{host.label}</strong>
                {host.isRemote && <span className="dsh-fleet-pill">SSH</span>}
                {host.readOnly && (
                  <span className="dsh-fleet-pill">
                    <IconLock size={10} />
                    <span>只读</span>
                  </span>
                )}
              </span>
              <span className="dsh-fleet-num" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--fleet-text-3)' }}>
                {hostClosed ? (
                  <CollapsedStatusRollup rollup={host.rollup} />
                ) : (
                  <>
                    {host.rollup.working > 0 && <span style={{ color: STATUS_COLORS.working }}>运行 {host.rollup.working}</span>}
                    {host.rollup.blocked > 0 && <span style={{ color: STATUS_COLORS.blocked }}>待审 {host.rollup.blocked}</span>}
                  </>
                )}
                {host.latencyMs !== null && <span>{host.latencyMs}ms</span>}
                <span className="dsh-fleet-pill">{host.paneCount} 面板</span>
              </span>
            </button>

            {!hostClosed && (
              <div
                role="group"
                className={`dsh-fleet-tree-branch${hostActive ? ' dsh-fleet-tree-branch--active' : ''}`}
                style={{ padding: '8px 12px 10px 18px', display: 'flex', flexDirection: 'column', gap: 8 }}
              >
                {/* Tier 2: Workspaces */}
                {host.wsList.map((ws) => {
                  const wsClosed = collapsed.has(ws.key)
                  const wsFocused = effectiveFocusedId === ws.key
                  const wsActive = hoveredBranch === ws.key
                  return (
                    <div
                      key={ws.key}
                      className="dsh-fleet-tier-ws"
                      onMouseEnter={(e) => {
                        e.stopPropagation()
                        setHoveredBranch(ws.key)
                      }}
                      style={{ display: 'flex', flexDirection: 'column', gap: 5 }}
                    >
                      <button
                        ref={registerNode(ws.key)}
                        type="button"
                        role="treeitem"
                        tabIndex={wsFocused ? 0 : -1}
                        aria-expanded={!wsClosed}
                        data-tree-node-id={ws.key}
                        className={`dsh-fleet-tier-row dsh-fleet-tier-row--ws dsh-fleet-tree-node${wsFocused ? ' dsh-fleet-tree-node--focused' : ''}`}
                        onClick={() => {
                          setFocusedId(ws.key)
                          toggleKey(ws.key)
                        }}
                        onFocus={() => setFocusedId(ws.key)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          padding: '5px 8px',
                          borderRadius: 7,
                          border: 'none',
                          background: 'transparent',
                          color: 'var(--fleet-text)',
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          {wsClosed ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
                          <IconFolder size={13} style={{ color: 'var(--fleet-accent)' }} />
                          <span style={{ fontSize: 12.5, fontWeight: 580 }}>{ws.label}</span>
                        </span>
                        <span className="dsh-fleet-num" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--fleet-text-3)' }}>
                          {wsClosed && <CollapsedStatusRollup rollup={ws.rollup} />}
                          <span>{ws.tabList.length} Tab · {ws.paneCount} Pane</span>
                        </span>
                      </button>

                      {!wsClosed && (
                        <div
                          role="group"
                          className={`dsh-fleet-tree-branch${wsActive ? ' dsh-fleet-tree-branch--active' : ''}`}
                          style={{
                            paddingLeft: 18,
                            marginLeft: 10,
                            borderLeft: `1px solid ${wsActive
                              ? 'var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))'
                              : 'var(--dsw-alias-border-l2, var(--fleet-border))'}`,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                            transition: 'border-color 140ms ease',
                          }}
                        >
                          {/* Tier 3: Tabs */}
                          {ws.tabList.map((tab) => {
                            const tabClosed = collapsed.has(tab.key)
                            const tabFocused = effectiveFocusedId === tab.key
                            const tabActive = hoveredBranch === tab.key
                            return (
                              <div
                                key={tab.key}
                                className="dsh-fleet-tier-tab"
                                onMouseEnter={(e) => {
                                  e.stopPropagation()
                                  setHoveredBranch(tab.key)
                                }}
                                style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
                              >
                                <button
                                  ref={registerNode(tab.key)}
                                  type="button"
                                  role="treeitem"
                                  tabIndex={tabFocused ? 0 : -1}
                                  aria-expanded={!tabClosed}
                                  data-tree-node-id={tab.key}
                                  className={`dsh-fleet-tier-row dsh-fleet-tier-row--tab dsh-fleet-tree-node${tabFocused ? ' dsh-fleet-tree-node--focused' : ''}`}
                                  onClick={() => {
                                    setFocusedId(tab.key)
                                    toggleKey(tab.key)
                                  }}
                                  onFocus={() => setFocusedId(tab.key)}
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 6,
                                    padding: '4px 8px',
                                    borderRadius: 6,
                                    border: 'none',
                                    background: 'transparent',
                                    color: 'var(--fleet-text-2)',
                                    cursor: 'pointer',
                                    textAlign: 'left',
                                  }}
                                >
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                    {tabClosed ? <IconChevronRight size={11} /> : <IconChevronDown size={11} />}
                                    <IconLayout size={12} style={{ color: 'var(--fleet-text-3)' }} />
                                    <span style={{ fontSize: 12, fontWeight: 540 }}>{tab.label}</span>
                                  </span>
                                  <span className="dsh-fleet-num" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 10.5, color: 'var(--fleet-text-3)' }}>
                                    {tabClosed && <CollapsedStatusRollup rollup={tab.rollup} />}
                                    <span>{tab.panes.length}</span>
                                  </span>
                                </button>

                                {/* Tier 4: Panes */}
                                {!tabClosed && (
                                  <div
                                    role="group"
                                    className={`dsh-fleet-tree-branch${tabActive ? ' dsh-fleet-tree-branch--active' : ''}`}
                                    style={{
                                      paddingLeft: 16,
                                      marginLeft: 9,
                                      borderLeft: `1px solid ${tabActive
                                        ? 'var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))'
                                        : 'var(--dsw-alias-border-l2, var(--fleet-border))'}`,
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: 4,
                                      transition: 'border-color 140ms ease',
                                    }}
                                  >
                                    {tab.panes.map((pane) => {
                                      const pNodeId = `pane:${pane.id}`
                                      const isShell = pane.agent === null
                                      const status = paneEffectiveStatus(pane, now)
                                      const title = titleOverrides[pane.id] || paneDisplayTitle(pane)
                                      const brief = paneWorkBrief(pane)
                                      const selected = pane.id === selectedId
                                      const pFocused = effectiveFocusedId === pNodeId
                                      const elapsed = finite(pane.stateSince) ? formatElapsed(Math.max(0, now - pane.stateSince)) : '—'

                                      return (
                                        <WithTaskHover
                                          key={pane.id}
                                          pane={pane}
                                          now={now}
                                          disabled={editingPaneId === pane.id}
                                          onSelect={onSelectPane}
                                          onPinRight={onPinRight}
                                          onOpenTerminal={onOpenTerminal}
                                        >
                                          <div
                                            ref={registerNode(pNodeId)}
                                            role="treeitem"
                                            tabIndex={pFocused ? 0 : -1}
                                            aria-selected={selected}
                                            data-tree-node-id={pNodeId}
                                            className={`dsh-fleet-tier-pane dsh-fleet-tree-node${selected ? ' dsh-fleet-tier-pane--selected' : ''}${pFocused ? ' dsh-fleet-tree-node--focused' : ''}`}
                                            onClick={() => {
                                              if (editingPaneId === pane.id) return
                                              setFocusedId(pNodeId)
                                              onSelectPane?.(pane.id)
                                            }}
                                            onFocus={() => setFocusedId(pNodeId)}
                                            style={{
                                              display: 'flex',
                                              flexDirection: 'column',
                                              gap: 2,
                                              padding: '6px 9px',
                                              borderRadius: 7,
                                              border: selected
                                                ? '1px solid var(--fleet-border-selected)'
                                                : '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
                                              background: selected
                                                ? 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 8%, var(--fleet-bg))'
                                                : 'var(--fleet-bg-elev)',
                                              cursor: 'pointer',
                                            }}
                                          >
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                                              {isShell ? (
                                                <IconTerminal size={13} style={{ color: 'var(--fleet-text-3)' }} />
                                              ) : (
                                                <AgentGlyph kind={pane.agent?.kind} isBot={isBotPane(pane)} isRemote={host.isRemote} size={14} />
                                              )}
                                              <InlineEditableTitle
                                                paneId={pane.id}
                                                title={title}
                                                editing={editingPaneId === pane.id}
                                                onStartRename={onRenamePane ? setEditingPaneId : null}
                                                onCommitRename={handleCommitRename}
                                                onCancelRename={() => setEditingPaneId(null)}
                                                style={{
                                                  fontSize: 12,
                                                  fontWeight: isShell ? 480 : 580,
                                                  overflow: 'hidden',
                                                  textOverflow: 'ellipsis',
                                                  whiteSpace: 'nowrap',
                                                  flex: '1 1 auto',
                                                  minWidth: 0,
                                                }}
                                              />
                                              {pane.branch && (
                                                <span className="dsh-fleet-pill" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 10 }}>
                                                  <IconGitBranch size={10} />
                                                  <span>{pane.branch}</span>
                                                </span>
                                              )}
                                              <span className={dotClassFor(status)} />
                                              <span className="dsh-fleet-num" style={{ fontSize: 10.5, color: 'var(--fleet-text-3)' }}>
                                                {elapsed}
                                              </span>
                                            </div>
                                            {brief && (
                                              <div
                                                style={{
                                                  fontSize: 11.5,
                                                  color: 'var(--fleet-text-2)',
                                                  overflow: 'hidden',
                                                  textOverflow: 'ellipsis',
                                                  whiteSpace: 'nowrap',
                                                  paddingLeft: 21,
                                                }}
                                              >
                                                {brief}
                                              </div>
                                            )}
                                          </div>
                                        </WithTaskHover>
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
}
