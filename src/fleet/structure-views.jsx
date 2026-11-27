/**
 * V6 Multi-Dimensional Structure Views (3 dedicated lenses complementing Semantic Topology):
 *  1. WorktreeTreeView: Git Repo -> Main / Worktree branches -> Resident Agents & Shells
 *  2. TabSpatialBlueprint: Proportional interactive split-pane blueprint cards from Herdr `layouts[]`
 *     (gracefully synthesizes balanced grid layouts when `layouts` is absent or partial)
 *  3. HostHierarchyTree: Collapsible 4-tier Host -> Workspace -> Tab -> Pane tree
 *
 * Every agent/pane row or blueprint cell is wrapped in `WithTaskHover` for instant `TaskHoverCard` inspection.
 * Zero emojis, zero deprecated status tokens.
 */
import { useMemo, useState } from 'react'
import { formatElapsed } from '../../lib/fleet/attention.js'
import {
  WithTaskHover,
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
  IconShield,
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

const GATE_LABELS = {
  passed: '通过',
  failed: '失败',
  running: '运行中',
  stale: '过期',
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
}) {
  const [collapsedRepos, setCollapsedRepos] = useState(() => new Set())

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
          paneCount: 0,
        })
      }
      return repoMap.get(repoKey)
    }

    // Seed explicit worktrees if provided by backend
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

    // Attach panes into their repo & worktree branch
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
      repo.paneCount += 1
    }

    return Array.from(repoMap.values())
      .map((repo) => ({
        ...repo,
        branchList: Array.from(repo.branches.values()).sort((a, b) => {
          if (a.isMain !== b.isMain) return a.isMain ? -1 : 1
          return b.panes.length - a.panes.length || a.branch.localeCompare(b.branch)
        }),
      }))
      .sort((a, b) => {
        if (a.isRemote !== b.isRemote) return a.isRemote ? 1 : -1
        return b.paneCount - a.paneCount || a.label.localeCompare(b.label)
      })
  }, [panes, worktrees])

  const toggleRepo = (key) => {
    setCollapsedRepos((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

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
      className="dsh-fleet-worktree-tree"
      data-structure-lens="worktrees"
      style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
    >
      {repos.map((repo) => {
        const isCollapsed = collapsedRepos.has(repo.key)
        return (
          <section
            key={repo.key}
            className="dsh-fleet-wt-repo"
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
                type="button"
                className="dsh-fleet-wt-collapse-btn"
                onClick={() => toggleRepo(repo.key)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--fleet-text)',
                  cursor: 'pointer',
                  padding: 0,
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
              <div className="dsh-fleet-num" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--fleet-text-3)' }}>
                <span className="dsh-fleet-pill">{repo.branchList.length} 工作树</span>
                <span className="dsh-fleet-pill">{repo.paneCount} 面板</span>
              </div>
            </div>

            {/* Worktree branches with hairline connectors */}
            {!isCollapsed && (
              <div
                className="dsh-fleet-wt-branches"
                style={{
                  position: 'relative',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  padding: '10px 12px 12px 24px',
                }}
              >
                {/* Vertical repo trunk hairline */}
                <span
                  aria-hidden="true"
                  className="dsh-fleet-tree-trunk"
                  style={{
                    position: 'absolute',
                    left: 14,
                    top: 10,
                    bottom: 18,
                    width: 1,
                    background: 'var(--dsw-alias-border-l2, var(--fleet-border-strong))',
                  }}
                />
                {repo.branchList.map((wt) => {
                  const primaryPane = wt.panes.find((p) => p.agent !== null) || wt.panes[0] || null
                  return (
                    <div
                      key={wt.key}
                      className={`dsh-fleet-wt-branch-node${wt.isMain ? ' dsh-fleet-wt-branch-node--main' : ''}`}
                      style={{
                        position: 'relative',
                        borderRadius: 9,
                        border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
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
                          left: -10,
                          top: 17,
                          width: 10,
                          height: 1,
                          background: 'var(--dsw-alias-border-l2, var(--fleet-border-strong))',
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
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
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
                              {wt.dirtyCount} 脏文件
                            </span>
                          )}
                          {wt.conflict && (
                            <span className="dsh-fleet-pill dsh-fleet-pill--failed">
                              冲突风险
                            </span>
                          )}
                        </div>

                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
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
                      {wt.panes.length === 0 ? (
                        <div style={{ fontSize: 11.5, color: 'var(--fleet-text-3)', paddingLeft: 6 }}>
                          暂无驻留 Agent
                        </div>
                      ) : (
                        <div
                          className="dsh-fleet-wt-agents"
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
                              background: 'var(--dsw-alias-border-l2, var(--fleet-border))',
                            }}
                          />
                          {wt.panes.map((pane) => {
                            const status = paneEffectiveStatus(pane, now)
                            const title = paneDisplayTitle(pane)
                            const brief = paneWorkBrief(pane)
                            const selected = pane.id === selectedId
                            const isShell = pane.agent === null
                            const gate = pane.checks?.gate
                            const elapsed = finite(pane.stateSince) ? formatElapsed(Math.max(0, now - pane.stateSince)) : '—'

                            return (
                              <WithTaskHover
                                key={pane.id}
                                pane={pane}
                                now={now}
                                onSelect={onSelectPane}
                                onPinRight={onPinRight}
                                onOpenTerminal={onOpenTerminal}
                              >
                                <div
                                  role="button"
                                  tabIndex={0}
                                  className={`dsh-fleet-wt-pane-row${selected ? ' dsh-fleet-wt-pane-row--selected' : ''}`}
                                  onClick={() => onSelectPane?.(pane.id)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault()
                                      onSelectPane?.(pane.id)
                                    }
                                  }}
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
                                      background: 'var(--dsw-alias-border-l2, var(--fleet-border))',
                                    }}
                                  />
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                                    {isShell ? (
                                      <IconTerminal size={14} style={{ color: 'var(--fleet-text-3)' }} />
                                    ) : (
                                      <AgentGlyph kind={pane.agent?.kind} isRemote={wt.isRemote} size={15} />
                                    )}
                                    <strong
                                      style={{
                                        fontSize: 12.5,
                                        fontWeight: 580,
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                        flex: '1 1 auto',
                                        minWidth: 0,
                                      }}
                                    >
                                      {title}
                                    </strong>
                                    {gate && gate !== 'none' && (
                                      <span className={`dsh-fleet-pill dsh-fleet-pill--${gate}`}>
                                        <IconShield size={10} />
                                        <span>{GATE_LABELS[gate] || gate}</span>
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

  // Synthesize layouts for any uncovered panes grouped by (machine, workspaceId, tabId)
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

  // Group cards under workspaces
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
}) {
  const wsGroups = useMemo(
    () => synthesizeTabLayouts(panes, layouts, workspaces),
    [panes, layouts, workspaces],
  )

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
                  {/* Split divider hairlines */}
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

                  {/* Proportional Pane Cells */}
                  {tab.cells.map((cell) => {
                    const pane = cell.pane
                    const isShell = !pane || pane.agent === null
                    const status = pane ? paneEffectiveStatus(pane, now) : 'idle'
                    const accent = STATUS_COLORS[status] || STATUS_COLORS.idle
                    const selected = selectedId === cell.paneId
                    const title = pane ? paneDisplayTitle(pane) : cell.paneId
                    const brief = pane ? paneWorkBrief(pane) : ''
                    const showBrief = cell.pct.height >= 45 && cell.pct.width >= 35 && Boolean(brief)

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
                          disabled={!pane}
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
                            onClick={() => onSelectPane?.(cell.paneId)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                onSelectPane?.(cell.paneId)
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
                              <span
                                title={title}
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
                              >
                                {title}
                              </span>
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
                                {isShell ? 'Shell' : (pane.agent?.kind || 'agent')}
                              </span>
                              {pane?.checks?.gate && pane.checks.gate !== 'none' && (
                                <span
                                  style={{
                                    color: pane.checks.gate === 'passed'
                                      ? STATUS_COLORS.done
                                      : pane.checks.gate === 'failed'
                                        ? STATUS_COLORS.stalled
                                        : STATUS_COLORS.working,
                                    fontWeight: 560,
                                  }}
                                >
                                  {GATE_LABELS[pane.checks.gate] || pane.checks.gate}
                                </span>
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
}) {
  const [collapsed, setCollapsed] = useState(() => new Set())
  const [showShells, setShowShells] = useState(true)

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
          paneCount: 0,
          working: 0,
          blocked: 0,
        })
      }
      const host = hostMap.get(mKey)
      host.paneCount += 1
      const st = paneEffectiveStatus(pane, now)
      if (st === 'working') host.working += 1
      else if (st === 'blocked') host.blocked += 1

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
          paneCount: 0,
        })
      }
      const ws = host.workspaces.get(wsKey)
      ws.paneCount += 1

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
        wsList: Array.from(host.workspaces.values()).map((ws) => ({
          ...ws,
          tabList: Array.from(ws.tabs.values()),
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

  const allCollapsed = allCollapsibleKeys.length > 0 && collapsed.size >= allCollapsibleKeys.length

  const toggleKey = (key) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleExpandAll = () => {
    if (allCollapsed) setCollapsed(new Set())
    else setCollapsed(new Set(allCollapsibleKeys))
  }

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
      className="dsh-fleet-host-tree"
      data-structure-lens="hierarchy"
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
            className={`dsh-fleet-btn dsh-fleet-btn--sm${showShells ? ' dsh-fleet-btn--active' : ''}`}
            onClick={() => setShowShells((v) => !v)}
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
        return (
          <div
            key={host.key}
            className={`dsh-fleet-tier-host${host.isRemote ? ' dsh-fleet-tier-host--remote' : ''}`}
            style={{
              borderRadius: 11,
              border: '0.5px solid var(--dsw-alias-border-l2, var(--fleet-border))',
              background: 'var(--fleet-bg)',
              overflow: 'hidden',
            }}
          >
            <button
              type="button"
              className="dsh-fleet-tier-row dsh-fleet-tier-row--host"
              onClick={() => toggleKey(host.key)}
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
              <span className="dsh-fleet-num" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--fleet-text-3)' }}>
                {host.working > 0 && <span style={{ color: STATUS_COLORS.working }}>运行 {host.working}</span>}
                {host.blocked > 0 && <span style={{ color: STATUS_COLORS.blocked }}>待审 {host.blocked}</span>}
                {host.latencyMs !== null && <span>{host.latencyMs}ms</span>}
                <span className="dsh-fleet-pill">{host.paneCount} 面板</span>
              </span>
            </button>

            {!hostClosed && (
              <div style={{ padding: '8px 12px 10px 18px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {/* Tier 2: Workspaces */}
                {host.wsList.map((ws) => {
                  const wsClosed = collapsed.has(ws.key)
                  return (
                    <div key={ws.key} className="dsh-fleet-tier-ws" style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <button
                        type="button"
                        className="dsh-fleet-tier-row dsh-fleet-tier-row--ws"
                        onClick={() => toggleKey(ws.key)}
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
                        <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
                          {ws.tabList.length} Tab · {ws.paneCount} Pane
                        </span>
                      </button>

                      {!wsClosed && (
                        <div
                          style={{
                            paddingLeft: 18,
                            marginLeft: 10,
                            borderLeft: '1px solid var(--dsw-alias-border-l2, var(--fleet-border))',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                          }}
                        >
                          {/* Tier 3: Tabs */}
                          {ws.tabList.map((tab) => {
                            const tabClosed = collapsed.has(tab.key)
                            return (
                              <div key={tab.key} className="dsh-fleet-tier-tab" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                <button
                                  type="button"
                                  className="dsh-fleet-tier-row dsh-fleet-tier-row--tab"
                                  onClick={() => toggleKey(tab.key)}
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
                                  <span className="dsh-fleet-num" style={{ fontSize: 10.5, color: 'var(--fleet-text-3)' }}>
                                    {tab.panes.length}
                                  </span>
                                </button>

                                {/* Tier 4: Panes */}
                                {!tabClosed && (
                                  <div
                                    style={{
                                      paddingLeft: 16,
                                      marginLeft: 9,
                                      borderLeft: '1px solid var(--dsw-alias-border-l2, var(--fleet-border))',
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: 4,
                                    }}
                                  >
                                    {tab.panes.map((pane) => {
                                      const isShell = pane.agent === null
                                      const status = paneEffectiveStatus(pane, now)
                                      const title = paneDisplayTitle(pane)
                                      const brief = paneWorkBrief(pane)
                                      const selected = pane.id === selectedId
                                      const elapsed = finite(pane.stateSince) ? formatElapsed(Math.max(0, now - pane.stateSince)) : '—'

                                      return (
                                        <WithTaskHover
                                          key={pane.id}
                                          pane={pane}
                                          now={now}
                                          onSelect={onSelectPane}
                                          onPinRight={onPinRight}
                                          onOpenTerminal={onOpenTerminal}
                                        >
                                          <div
                                            role="button"
                                            tabIndex={0}
                                            className={`dsh-fleet-tier-pane${selected ? ' dsh-fleet-tier-pane--selected' : ''}`}
                                            onClick={() => onSelectPane?.(pane.id)}
                                            onKeyDown={(e) => {
                                              if (e.key === 'Enter' || e.key === ' ') {
                                                e.preventDefault()
                                                onSelectPane?.(pane.id)
                                              }
                                            }}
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
                                              <span
                                                style={{
                                                  fontSize: 12,
                                                  fontWeight: isShell ? 480 : 580,
                                                  overflow: 'hidden',
                                                  textOverflow: 'ellipsis',
                                                  whiteSpace: 'nowrap',
                                                  flex: '1 1 auto',
                                                  minWidth: 0,
                                                }}
                                              >
                                                {title}
                                              </span>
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
