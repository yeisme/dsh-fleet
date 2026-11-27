/**
 * Attention-first left column (Roster) for the Fleet Control Room.
 * Groups panes by human-attention urgency using `lib/fleet/attention.js`.
 */
import { useMemo, useState } from 'react'
import {
  ATTENTION_GROUPS,
  attentionGroup,
  formatElapsed,
  isStalled,
  isUnread,
  sortByAttention,
} from '../../lib/fleet/attention.js'
import {
  AgentGlyph,
  IconChevronDown,
  IconChevronRight,
  IconFolder,
  IconGitBranch,
  IconLock,
  IconServer,
  IconUnlock,
  IconWorktree,
} from './icons.jsx'
import { WithTaskHover, paneDisplayTitle, paneWorkBrief } from './hover-card.jsx'

export const POLICY_OPTIONS = [
  { value: 'all', label: '全部可写' },
  { value: 'dsh-only', label: '仅 DSH 创建' },
  { value: 'read-only', label: '只读锁定' },
]

const SOURCE_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'herdr', label: 'Herdr' },
  { key: 'bots', label: 'Bots' },
]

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

const GATE_LABELS = {
  running: '门禁运行中',
  passed: '门禁通过',
  failed: '门禁失败',
  stale: '门禁过期',
}

export function dotClassFor(pane, now) {
  if (!pane || pane.agent === null) return 'dsh-fleet-dot dsh-fleet-dot--idle'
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
  if (!pane || pane.agent === null) return '终端'
  if (pane.status === 'blocked') return '等你处理'
  if (pane.status === 'working') return isStalled(pane, now) ? '停滞 >3m' : '运行中'
  if (pane.status === 'done') return isUnread(pane, seen) ? '已完成 · 未读' : '已完成'
  if (pane.status === 'idle') return '空闲'
  return '未识别'
}

function PaneRow({
  pane,
  selected,
  now,
  seen,
  onSelect,
  onPinRight = null,
  onOpenTerminal = null,
  onContextMenu = null,
}) {
  const title = paneDisplayTitle(pane)
  const brief = paneWorkBrief(pane)
  const elapsed = formatElapsed(now - pane.stateSince)
  const gate = pane.checks?.gate
  const label = statusLabelFor(pane, now, seen)
  const isBot = isBotPane(pane)
  const machineKey = machineKeyOf(pane)
  const isRemote = Boolean(pane.isRemote || machineKey !== 'local')
  const rowClass = [
    'dsh-fleet-row',
    selected ? 'dsh-fleet-row--selected' : '',
    pane.status === 'blocked' ? 'dsh-fleet-row--blocked' : '',
  ].filter(Boolean).join(' ')

  return (
    <WithTaskHover
      pane={pane}
      now={now}
      onSelect={onSelect}
      onPinRight={onPinRight}
      onOpenTerminal={onOpenTerminal}
      placement="right"
    >
      <button
        type="button"
        className={rowClass}
        onClick={() => onSelect(pane.id)}
        onContextMenu={(e) => onContextMenu?.(e, pane)}
        aria-current={selected ? 'true' : undefined}
        data-fleet-pane-id={pane.id}
      >
        <div className="dsh-fleet-row-top">
          <span className={dotClassFor(pane, now)} title={label} aria-label={label} />
          {pane.agent !== null && (
            <AgentGlyph
              kind={pane.agent?.kind}
              isBot={isBot}
              isRemote={isRemote}
              size={14}
            />
          )}
          <span className="dsh-fleet-row-title" title={title}>{title}</span>
          <span className="dsh-fleet-row-time dsh-fleet-num">{elapsed}</span>
        </div>
        <div className="dsh-fleet-row-meta">
          {pane.agent && (
            <span className="dsh-fleet-pill">{pane.agent.kind}</span>
          )}
          {isBot && (
            <span className="dsh-fleet-pill dsh-fleet-pill--bot">Bot</span>
          )}
          {isRemote && (
            <span className="dsh-fleet-pill dsh-fleet-pill--remote" title={`远程主机 ${machineKey}`}>
              <IconServer size={10} />
              <span>{machineKey}</span>
            </span>
          )}
          {pane.branch && (
            <span className="dsh-fleet-pill" title={`分支 ${pane.branch}`}>
              <IconGitBranch size={9} />
              <span>{pane.branch}</span>
            </span>
          )}
          {pane.worktree && (
            <span className="dsh-fleet-pill" title={`工作树 ${pane.worktree}`}>
              <IconWorktree size={9} />
              <span>{pane.worktree}</span>
            </span>
          )}
          {pane.agent?.name && (
            <span>@{pane.agent.name}</span>
          )}
          <span>{pane.workspaceLabel}</span>
          {gate && gate !== 'none' && (
            <span className={`dsh-fleet-pill dsh-fleet-pill--${gate}`}>
              {GATE_LABELS[gate] ?? gate}
            </span>
          )}
          {!pane.writable && (
            <span className="dsh-fleet-row-readonly" title={pane.writableReason ?? 'readonly'}>
              <IconLock size={10} />
              <span>只读</span>
            </span>
          )}
        </div>
        {brief && (
          <div className="dsh-fleet-row-summary" title={brief}>{brief}</div>
        )}
      </button>
    </WithTaskHover>
  )
}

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
  onPinRight = null,
  onOpenTerminal = null,
  onContextMenu = null,
}) {
  const [viewMode, setViewMode] = useState('attention') // 'attention' | 'tree'
  const [search, setSearch] = useState('')
  const [workspaceId, setWorkspaceId] = useState('all')
  const [sourceFilter, setSourceFilter] = useState('all')
  const [machineFilter, setMachineFilter] = useState('all')
  const [onlyNeedsMe, setOnlyNeedsMe] = useState(false)
  const [idleExpanded, setIdleExpanded] = useState(false)
  const [shellsExpanded, setShellsExpanded] = useState(false)
  const [collapsedTreeKeys, setCollapsedTreeKeys] = useState(() => new Set())

  const panes = state?.panes ?? []
  const workspaces = state?.workspaces ?? []
  const policyWrite = state?.policy?.write ?? 'read-only'

  const toggleTreeKey = (key) => {
    setCollapsedTreeKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const machinePills = useMemo(() => {
    const map = new Map()
    for (const pane of panes) {
      if (pane.agent === null) continue
      const key = machineKeyOf(pane)
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    for (const m of machines ?? []) {
      if (m?.label && m.fleetEnabled && !map.has(m.label)) {
        map.set(m.label, m.paneCount ?? 0)
      }
    }
    const remoteKeys = [...map.keys()].filter((k) => k !== 'local').sort()
    if (remoteKeys.length === 0) return []
    const total = panes.filter((p) => p.agent !== null).length
    return [
      { key: 'all', label: '全部主机', count: total, remote: false },
      { key: 'local', label: state?.machine?.label || '本机', count: map.get('local') ?? 0, remote: false },
      ...remoteKeys.map((k) => ({ key: k, label: k, count: map.get(k) ?? 0, remote: true })),
    ]
  }, [panes, machines, state?.machine?.label])

  const effectiveMachineFilter = machinePills.some((m) => m.key === machineFilter) ? machineFilter : 'all'

  const sourceCounts = useMemo(() => {
    let herdr = 0
    let bots = 0
    for (const pane of panes) {
      if (pane.agent === null) continue
      if (isBotPane(pane)) bots += 1
      else herdr += 1
    }
    return { all: herdr + bots, herdr, bots }
  }, [panes])

  const { groups, shells, filteredSorted } = useMemo(() => {
    const query = search.trim().toLowerCase()
    const filtered = panes.filter((pane) => {
      if (sourceFilter === 'bots' && !isBotPane(pane)) return false
      if (sourceFilter === 'herdr' && isBotPane(pane)) return false
      if (effectiveMachineFilter !== 'all' && machineKeyOf(pane) !== effectiveMachineFilter) return false
      if (workspaceId !== 'all' && pane.workspaceId !== workspaceId) return false
      if (query) {
        const hay = [
          pane.id,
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
      const g = attentionGroup(pane, { now, seen })
      if (g === ATTENTION_GROUPS.shell) {
        bucket.shells.push(pane)
        continue
      }
      if (onlyNeedsMe && g > ATTENTION_GROUPS.stalled) continue
      if (g === ATTENTION_GROUPS.blocked) bucket.blocked.push(pane)
      else if (g === ATTENTION_GROUPS.unread) bucket.unread.push(pane)
      else if (g === ATTENTION_GROUPS.stalled) bucket.stalled.push(pane)
      else if (g === ATTENTION_GROUPS.working) bucket.working.push(pane)
      else if (g === ATTENTION_GROUPS.unknown) bucket.unknown.push(pane)
      else bucket.idle.push(pane)
    }

    const visibleForTree = onlyNeedsMe
      ? sorted.filter((p) => p.agent !== null && attentionGroup(p, { now, seen }) <= ATTENTION_GROUPS.stalled)
      : sorted

    return {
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
  }, [panes, sourceFilter, effectiveMachineFilter, workspaceId, search, onlyNeedsMe, now, seen])

  // Tree hierarchy: Host -> Workspace/Worktree -> Tab -> Pane
  const treeHosts = useMemo(() => {
    const hosts = new Map()
    for (const pane of filteredSorted) {
      const hostKey = machineKeyOf(pane)
      const hostLabel = hostKey === 'local' ? (state?.machine?.label || '本机') : hostKey
      if (!hosts.has(hostKey)) {
        hosts.set(hostKey, { key: hostKey, label: hostLabel, isRemote: hostKey !== 'local', workspaces: new Map(), paneCount: 0 })
      }
      const hostNode = hosts.get(hostKey)
      hostNode.paneCount += 1

      const wsKey = `${pane.workspaceId || 'default'}::${pane.worktree || ''}`
      const wsLabel = pane.worktree
        ? `${pane.workspaceLabel || pane.workspaceId} · ${pane.worktree}`
        : (pane.workspaceLabel || pane.workspaceId || '默认工作区')
      if (!hostNode.workspaces.has(wsKey)) {
        hostNode.workspaces.set(wsKey, { key: `${hostKey}/${wsKey}`, label: wsLabel, worktree: pane.worktree || null, branch: pane.branch || null, tabs: new Map(), paneCount: 0 })
      }
      const wsNode = hostNode.workspaces.get(wsKey)
      wsNode.paneCount += 1

      const tabKey = pane.tabId || 'main'
      if (!wsNode.tabs.has(tabKey)) {
        wsNode.tabs.set(tabKey, { key: `${wsNode.key}/${tabKey}`, label: pane.tabLabel || tabKey, panes: [] })
      }
      wsNode.tabs.get(tabKey).panes.push(pane)
    }
    return [...hosts.values()]
      .sort((a, b) => (a.key === 'local' ? -1 : b.key === 'local' ? 1 : a.key.localeCompare(b.key)))
      .map((h) => ({
        ...h,
        workspaces: [...h.workspaces.values()].map((w) => ({
          ...w,
          tabs: [...w.tabs.values()],
        })),
      }))
  }, [filteredSorted, state?.machine?.label])

  const selectedInIdle = groups.find((g) => g.key === 'idle')?.items.some((p) => p.id === selectedId) ?? false
  const showIdle = idleExpanded || selectedInIdle || search.trim().length > 0

  return (
    <aside className="dsh-fleet-roster" aria-label="Agent 名册">
      <div className="dsh-fleet-roster-controls">
        <div className="dsh-fleet-roster-mode-bar">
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
          <span className="dsh-fleet-row-time dsh-fleet-num">
            {state?.counts?.agents ?? 0} 个 Agent
          </span>
        </div>
        <div className="dsh-fleet-roster-head">
          <input
            ref={searchInputRef}
            type="search"
            className="dsh-fleet-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索 agent / 目录 / 标题… ( / )"
            aria-label="搜索 agent"
          />
          {(typeof onOpenSpawnDrawer === 'function' || typeof onOpenBotDrawer === 'function') && (
            <div className="dsh-fleet-roster-head-actions">
              {typeof onOpenSpawnDrawer === 'function' && (
                <button
                  type="button"
                  className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm"
                  onClick={onOpenSpawnDrawer}
                  title="一键派发本地 Agent（支持 Git Worktree 隔离）"
                >
                  + 派活
                </button>
              )}
              {typeof onOpenBotDrawer === 'function' && (
                <button
                  type="button"
                  className="dsh-fleet-btn dsh-fleet-btn--sm"
                  onClick={onOpenBotDrawer}
                  title="接入外部个人 Agent Bot"
                >
                  + 接入 Bot
                </button>
              )}
            </div>
          )}
        </div>
        <div className="dsh-fleet-filter-row">
          <div className="dsh-fleet-source-pills" role="group" aria-label="按来源筛选">
            {SOURCE_FILTERS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`dsh-fleet-source-pill ${sourceFilter === opt.key ? 'dsh-fleet-source-pill--active' : ''}`}
                onClick={() => setSourceFilter(opt.key)}
                aria-pressed={sourceFilter === opt.key}
              >
                <span>{opt.label}</span>
                <span className="dsh-fleet-num">{sourceCounts[opt.key]}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`dsh-fleet-btn dsh-fleet-btn--sm ${onlyNeedsMe ? 'dsh-fleet-btn--active' : ''}`}
            onClick={() => setOnlyNeedsMe((v) => !v)}
            aria-pressed={onlyNeedsMe}
          >
            仅看需要我
          </button>
        </div>
        {machinePills.length > 0 && (
          <div className="dsh-fleet-machine-pills" role="group" aria-label="按主机筛选">
            {machinePills.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`dsh-fleet-source-pill ${effectiveMachineFilter === opt.key ? 'dsh-fleet-source-pill--active' : ''}`}
                onClick={() => setMachineFilter(opt.key)}
                aria-pressed={effectiveMachineFilter === opt.key}
              >
                {opt.remote && <IconServer size={10} />}
                <span>{opt.label}</span>
                <span className="dsh-fleet-num">{opt.count}</span>
              </button>
            ))}
          </div>
        )}
        <div className="dsh-fleet-filter-row">
          <select
            className="dsh-fleet-select"
            value={workspaceId}
            onChange={(e) => setWorkspaceId(e.target.value)}
            aria-label="按工作区筛选"
          >
            <option value="all">全部工作区 ({workspaces.length})</option>
            {workspaces.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.label} ({ws.paneCount})
              </option>
            ))}
          </select>
          <span className="dsh-fleet-row-time dsh-fleet-num">
            {state?.counts?.agents ?? 0} 个 Agent
          </span>
        </div>
        <div className="dsh-fleet-policy-row">
          <span className="dsh-fleet-policy-label" title={`policy.write = ${policyWrite}`}>
            {policyWrite === 'read-only' ? <IconLock size={12} /> : <IconUnlock size={12} />}
            <span>安全锁</span>
          </span>
          <select
            className={`dsh-fleet-select dsh-fleet-policy-select dsh-fleet-policy-select--${policyWrite}`}
            value={policyWrite}
            disabled={policyUpdating || typeof onSetPolicy !== 'function'}
            onChange={(e) => onSetPolicy?.(e.target.value)}
            aria-label="写权限安全锁"
            title={`当前策略：${policyWrite}`}
          >
            {POLICY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="dsh-fleet-roster-list">
        {viewMode === 'tree' ? (
          treeHosts.length === 0 ? (
            <div className="dsh-fleet-empty">
              <span>{onlyNeedsMe ? '当前没有需要你处理的 Agent' : '没有匹配的 Agent'}</span>
            </div>
          ) : (
            <div className="dsh-fleet-roster-tree">
              {treeHosts.map((host) => {
                const hostCollapsed = collapsedTreeKeys.has(`h:${host.key}`)
                return (
                  <div key={host.key} className="dsh-fleet-roster-tree-host">
                    <button
                      type="button"
                      className="dsh-fleet-roster-tree-toggle dsh-fleet-roster-tree-toggle--host"
                      onClick={() => toggleTreeKey(`h:${host.key}`)}
                      aria-expanded={!hostCollapsed}
                    >
                      <span className="dsh-fleet-roster-tree-lead">
                        {hostCollapsed ? <IconChevronRight size={11} /> : <IconChevronDown size={11} />}
                        <IconServer size={12} />
                        <strong>{host.label}</strong>
                      </span>
                      <span className="dsh-fleet-num">{host.paneCount}</span>
                    </button>
                    {!hostCollapsed && host.workspaces.map((ws) => {
                      const wsCollapsed = collapsedTreeKeys.has(`w:${ws.key}`)
                      return (
                        <div key={ws.key} className="dsh-fleet-roster-tree-ws">
                          <button
                            type="button"
                            className="dsh-fleet-roster-tree-toggle dsh-fleet-roster-tree-toggle--ws"
                            onClick={() => toggleTreeKey(`w:${ws.key}`)}
                            aria-expanded={!wsCollapsed}
                          >
                            <span className="dsh-fleet-roster-tree-lead">
                              {wsCollapsed ? <IconChevronRight size={11} /> : <IconChevronDown size={11} />}
                              {ws.worktree ? <IconWorktree size={11} /> : <IconFolder size={11} />}
                              <span>{ws.label}</span>
                            </span>
                            <span className="dsh-fleet-num">{ws.paneCount}</span>
                          </button>
                          {!wsCollapsed && ws.tabs.map((tab) => (
                            <div key={tab.key} className="dsh-fleet-roster-tree-tab">
                              {ws.tabs.length > 1 && (
                                <div className="dsh-fleet-roster-tree-tab-label">{tab.label}</div>
                              )}
                              {tab.panes.map((pane) => (
                                <PaneRow
                                  key={pane.id}
                                  pane={pane}
                                  selected={pane.id === selectedId}
                                  now={now}
                                  seen={seen}
                                  onSelect={onSelect}
                                  onPinRight={onPinRight}
                                  onOpenTerminal={onOpenTerminal}
                                  onContextMenu={onContextMenu}
                                />
                              ))}
                            </div>
                          ))}
                        </div>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          )
        ) : (
          <>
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
                      <span>{showIdle ? '▾' : '▸'} {group.label}</span>
                      <span className="dsh-fleet-num">{group.items.length}</span>
                    </button>
                    {showIdle && group.items.map((pane) => (
                      <PaneRow
                        key={pane.id}
                        pane={pane}
                        selected={pane.id === selectedId}
                        now={now}
                        seen={seen}
                        onSelect={onSelect}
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
                    <PaneRow
                      key={pane.id}
                      pane={pane}
                      selected={pane.id === selectedId}
                      now={now}
                      seen={seen}
                      onSelect={onSelect}
                      onPinRight={onPinRight}
                      onOpenTerminal={onOpenTerminal}
                      onContextMenu={onContextMenu}
                    />
                  ))}
                </div>
              )
            })}

            {groups.every((g) => g.items.length === 0) && (
              <div className="dsh-fleet-empty">
                <span>{onlyNeedsMe ? '当前没有需要你处理的 Agent' : '没有匹配的 Agent'}</span>
              </div>
            )}
          </>
        )}
      </div>

      {viewMode === 'attention' && shells.length > 0 && (
        <div className="dsh-fleet-shells-footer">
          <button
            type="button"
            className="dsh-fleet-group-toggle"
            onClick={() => setShellsExpanded((v) => !v)}
            aria-expanded={shellsExpanded}
          >
            <span>{shellsExpanded ? '▾' : '▸'} 普通终端（只读）</span>
            <span className="dsh-fleet-num">{shells.length}</span>
          </button>
          {shellsExpanded && shells.map((pane) => (
            <PaneRow
              key={pane.id}
              pane={pane}
              selected={pane.id === selectedId}
              now={now}
              seen={seen}
              onSelect={onSelect}
              onPinRight={onPinRight}
              onOpenTerminal={onOpenTerminal}
              onContextMenu={onContextMenu}
            />
          ))}
        </div>
      )}
    </aside>
  )
}
