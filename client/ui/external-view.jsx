/**
 * M7 Minimal "外部 Agent" Workbench (Herdr Zero-Write).
 *
 * - Left roster (280px): search, attention filter (`需要你` / `运行中` / `全部`),
 *   grouping toggle (`状态` vs `工作区/Worktree`), inline hover quick actions
 *   (rename, pin read-only split comparison, two-click confirmed close).
 * - Right stage: single interactive `<AgentViewport />` OR side-by-side split view
 *   (primary interactive left + secondary read-only pinned right, sharing one server poller).
 * - Topbar: `+ 新建` (Create Agent / Git Worktree modal), `[单视口 / 双视口]`, `刷新`, `设置`.
 */
import React, { useEffect, useMemo, useState } from 'react'
import { classifyAgent, groupAgentsForRoster, summarizeAttention } from '../../shared/attention.js'
import { useHerdrState } from '../herdr/store.js'
import { CreateAgentModal } from './create-agent-modal.jsx'
import { ensureStyles, IconAgents, IconEngine, IconRefresh, IconSettings } from './primitives.jsx'
import { SettingsDrawer } from './settings-drawer.jsx'
import { AgentViewport } from './viewport.jsx'

function groupAgentsByWorkspace(agents, workspaces = []) {
  const wsMap = new Map()
  for (const w of workspaces || []) {
    wsMap.set(`${w.machineId}:${w.workspaceId}`, w)
  }
  const buckets = new Map()
  for (const a of agents) {
    const key = `${a.machineId}:${a.workspaceId || 'default'}`
    let g = buckets.get(key)
    if (!g) {
      const ws = wsMap.get(key)
      const wtTag = ws?.worktree?.isLinkedWorktree ? ' · Worktree' : ''
      const hostTag = a.remote ? ` (${a.machineLabel})` : ''
      g = {
        id: `ws-${key}`,
        label: `${ws?.label || a.workspaceName || a.workspaceId || '默认'}${wtTag}${hostTag}`,
        items: [],
      }
      buckets.set(key, g)
    }
    g.items.push(a)
  }
  return [...buckets.values()]
}

export function ExternalAgentsView({
  herdrStore,
  acpStore,
  getUiWorkspace,
  onOpenInRightSidebar = null,
}) {
  const snap = useHerdrState(herdrStore)
  const [filter, setFilter] = useState('all')
  const [groupMode, setGroupMode] = useState('status') // 'status' | 'workspace'
  const [query, setQuery] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  // Secondary read-only comparison pin
  const [splitUid, setSplitUid] = useState(null)

  // Inline row management states
  const [renamingUid, setRenamingUid] = useState(null)
  const [renameText, setRenameText] = useState('')
  const [confirmCloseUid, setConfirmCloseUid] = useState(null)

  useEffect(() => {
    ensureStyles()
    void herdrStore.refresh({ discover: '1' })
  }, [herdrStore])

  const summary = useMemo(
    () => summarizeAttention(snap.agents, snap.seenMap),
    [snap.agents, snap.seenMap],
  )

  const filteredAgents = useMemo(() => {
    const q = query.trim().toLowerCase()
    return snap.agents.filter((a) => {
      const k = classifyAgent(a, snap.seenMap)
      if (filter === 'needs-you' && k !== 'needs-you' && k !== 'unread-done') return false
      if (filter === 'running' && k !== 'running') return false
      if (!q) return true
      return (
        String(a.title || '').toLowerCase().includes(q)
        || String(a.cwd || '').toLowerCase().includes(q)
        || String(a.machineLabel || '').toLowerCase().includes(q)
        || String(a.workspaceName || '').toLowerCase().includes(q)
        || String(a.family || '').toLowerCase().includes(q)
      )
    })
  }, [snap.agents, snap.seenMap, filter, query])

  const groups = useMemo(
    () => (groupMode === 'workspace'
      ? groupAgentsByWorkspace(filteredAgents, snap.workspaces)
      : groupAgentsForRoster(filteredAgents, snap.seenMap)),
    [filteredAgents, snap.seenMap, snap.workspaces, groupMode],
  )

  const activeUid = useMemo(() => {
    if (snap.selectedUid && snap.agents.some((a) => a.uid === snap.selectedUid)) {
      return snap.selectedUid
    }
    return groups[0]?.items?.[0]?.uid || snap.agents[0]?.uid || null
  }, [snap.selectedUid, snap.agents, groups])

  const activeAgent = useMemo(
    () => snap.agents.find((a) => a.uid === activeUid) || null,
    [snap.agents, activeUid],
  )

  const secondaryUid = useMemo(() => {
    if (!splitUid) return null
    return snap.agents.some((a) => a.uid === splitUid) ? splitUid : null
  }, [splitUid, snap.agents])

  const secondaryAgent = useMemo(
    () => (secondaryUid ? snap.agents.find((a) => a.uid === secondaryUid) || null : null),
    [snap.agents, secondaryUid],
  )

  async function handleRefresh() {
    setRefreshing(true)
    await herdrStore.refresh({ discover: '1' })
    setRefreshing(false)
  }

  async function handleImportToDsh(uid) {
    const res = await herdrStore.sdk.importHerdrToDsh({ uid })
    if (res?.binding) {
      acpStore?.upsertBinding?.(res.binding)
      getUiWorkspace?.()?.openSession?.(res.binding.sessionId)
    }
  }

  function handleToggleSplit() {
    if (secondaryUid) {
      setSplitUid(null)
      return
    }
    const candidate = snap.agents.find((a) => a.uid !== activeUid)?.uid || activeUid
    if (candidate) setSplitUid(candidate)
  }

  async function submitRename(uid) {
    const val = renameText.trim()
    setRenamingUid(null)
    if (!val) return
    try {
      await herdrStore.sdk.manageHerdr({ action: 'rename', uid, name: val })
      await herdrStore.refresh()
    } catch {}
  }

  async function submitClosePane(uid) {
    setConfirmCloseUid(null)
    try {
      await herdrStore.sdk.manageHerdr({ action: 'close-pane', uid, confirmed: true })
      if (splitUid === uid) setSplitUid(null)
      await herdrStore.refresh()
    } catch {}
  }

  const attentionCount = summary.needsYou + summary.unreadDone
  const isReadOnly = snap.writePolicy === 'read-only'

  return (
    <div className="df-root">
      <header className="df-head">
        <div className="df-title">
          <IconAgents size={16} />
          <span>外部 Agent</span>
          {summary.needsYou > 0 && <span className="df-badge df-badge--warn">{summary.needsYou} 需要你</span>}
          {summary.running > 0 && <span className="df-badge df-badge--ok">{summary.running} 运行中</span>}
          <span className="df-badge">{summary.total} 个会话</span>
          {isReadOnly && <span className="df-badge">只读模式</span>}
        </div>
        <div className="df-head-actions">
          {!isReadOnly && (
            <button type="button" className="df-btn df-btn--primary" onClick={() => setCreateOpen(true)}>
              + 新建
            </button>
          )}
          <button
            type="button"
            className={`df-btn${secondaryUid ? ' is-active' : ''}`}
            disabled={snap.agents.length === 0}
            onClick={handleToggleSplit}
            title="开启或关闭右侧只读对比双视口（Shift+点击名册项可指定对比目标）"
          >
            {secondaryUid ? '单视口' : '双视口对比'}
          </button>
          <button type="button" className="df-btn" disabled={refreshing} onClick={handleRefresh}>
            <IconRefresh size={13} />
            <span>{refreshing ? '刷新中…' : '刷新'}</span>
          </button>
          <button type="button" className="df-btn" onClick={() => setSettingsOpen(true)}>
            <IconSettings size={13} />
            <span>设置</span>
          </button>
        </div>
      </header>

      <div className="df-workbench">
        <aside className="df-roster" aria-label="外部 Agent 列表">
          <div className="df-roster-controls">
            <input
              type="search"
              className="df-input"
              placeholder="搜索 Agent、工作区或主机…"
              value={query}
              onChange={(ev) => setQuery(ev.target.value)}
            />
            <div className="df-roster-bar-row">
              <div className="df-pill-group" role="tablist" aria-label="状态筛选">
                <button type="button" role="tab" aria-selected={filter === 'needs-you'} className={`df-pill${filter === 'needs-you' ? ' is-active' : ''}`} onClick={() => setFilter('needs-you')}>
                  需要你{attentionCount > 0 ? ` (${attentionCount})` : ''}
                </button>
                <button type="button" role="tab" aria-selected={filter === 'running'} className={`df-pill${filter === 'running' ? ' is-active' : ''}`} onClick={() => setFilter('running')}>
                  运行中{summary.running > 0 ? ` (${summary.running})` : ''}
                </button>
                <button type="button" role="tab" aria-selected={filter === 'all'} className={`df-pill${filter === 'all' ? ' is-active' : ''}`} onClick={() => setFilter('all')}>
                  全部
                </button>
              </div>
              <button
                type="button"
                className={`df-pill${groupMode === 'workspace' ? ' is-active' : ''}`}
                title="按状态分组或按 Herdr Workspace / Worktree 分组"
                onClick={() => setGroupMode((m) => (m === 'status' ? 'workspace' : 'status'))}
              >
                {groupMode === 'workspace' ? '工作区' : '按状态'}
              </button>
            </div>
          </div>

          <div className="df-roster-list" role="listbox" aria-label="Agent 列表">
            {!snap.loaded ? (
              <div className="df-empty">正在读取本机与远程 Herdr 状态…</div>
            ) : groups.length === 0 ? (
              <div className="df-empty">
                <strong>{snap.localOnline ? '暂无匹配的外部 Agent' : '未检测到本机 Herdr 服务'}</strong>
                <span>
                  {snap.localOnline
                    ? '调整筛选条件，或点击右上角「+ 新建」拉起新的外部 Agent / Worktree'
                    : '启动 Herdr 后会自动出现本机 Agent，也可在「设置」中连接 SSH 远程 Herdr'}
                </span>
              </div>
            ) : (
              groups.map((group) => (
                <div key={group.id} className="df-roster-group">
                  <div className="df-roster-group-label">
                    <span className="df-trunc" title={group.label}>{group.label}</span>
                    <span>{group.items.length}</span>
                  </div>
                  {group.items.map((agent) => {
                    const kind = classifyAgent(agent, snap.seenMap)
                    const active = agent.uid === activeUid
                    const pinned = agent.uid === secondaryUid
                    const isRenaming = renamingUid === agent.uid
                    const isConfirmClose = confirmCloseUid === agent.uid
                    return (
                      <div key={agent.uid} className={`df-roster-item-wrap${active ? ' is-active' : ''}`}>
                        {isRenaming ? (
                          <form
                            className="df-rename-form"
                            onSubmit={(ev) => { ev.preventDefault(); void submitRename(agent.uid) }}
                          >
                            <input
                              className="df-input"
                              autoFocus
                              value={renameText}
                              onChange={(ev) => setRenameText(ev.target.value)}
                              onBlur={() => setRenamingUid(null)}
                              onKeyDown={(ev) => { if (ev.key === 'Escape') setRenamingUid(null) }}
                            />
                          </form>
                        ) : (
                          <button
                            type="button"
                            role="option"
                            aria-selected={active}
                            className={`df-roster-item${active ? ' is-active' : ''}`}
                            onClick={(ev) => {
                              if (ev.shiftKey) setSplitUid(agent.uid)
                              else herdrStore.selectAgent(agent.uid)
                            }}
                          >
                            <div className="df-roster-item-top">
                              <span className={`df-status-dot df-status-dot--${kind}`} />
                              <IconEngine family={agent.family} size={13} />
                              <span className="df-roster-item-title">{agent.title}</span>
                              {pinned && <span className="df-row-tag">对比</span>}
                              {agent.remote && <span className="df-row-tag">SSH</span>}
                            </div>
                            <div className="df-roster-item-sub" title={agent.cwd || ''}>
                              <span>
                                {agent.workspaceName || agent.paneId}
                                {agent.worktree?.isLinkedWorktree ? ' · WT' : ''}
                              </span>
                              {kind === 'needs-you' && <span className="df-tag-warn">待确认</span>}
                              {kind === 'unread-done' && <span className="df-tag-ok">新完成</span>}
                              {kind === 'running' && <span className="df-tag-ok">运行中</span>}
                            </div>
                          </button>
                        )}
                        {!isRenaming && (
                          <div className="df-row-hover-acts">
                            <button
                              type="button"
                              className="df-mini-act"
                              title="在右侧双视口只读对比"
                              onClick={(ev) => {
                                ev.stopPropagation()
                                setSplitUid(pinned ? null : agent.uid)
                              }}
                            >
                              {pinned ? '取消' : '对比'}
                            </button>
                            {!isReadOnly && (
                              <>
                                <button
                                  type="button"
                                  className="df-mini-act"
                                  title="重命名窗格"
                                  onClick={(ev) => {
                                    ev.stopPropagation()
                                    setConfirmCloseUid(null)
                                    setRenameText(agent.title || '')
                                    setRenamingUid(agent.uid)
                                  }}
                                >
                                  改名
                                </button>
                                {isConfirmClose ? (
                                  <button
                                    type="button"
                                    className="df-mini-act df-mini-act--danger"
                                    onClick={(ev) => {
                                      ev.stopPropagation()
                                      void submitClosePane(agent.uid)
                                    }}
                                  >
                                    确认关
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="df-mini-act"
                                    title="关闭此 Herdr 窗格（需二次确认）"
                                    onClick={(ev) => {
                                      ev.stopPropagation()
                                      setConfirmCloseUid(agent.uid)
                                      setTimeout(() => setConfirmCloseUid((cur) => (cur === agent.uid ? null : cur)), 3500)
                                    }}
                                  >
                                    关闭
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              ))
            )}
          </div>
        </aside>

        <main className={`df-stage${secondaryUid ? ' df-stage--split' : ''}`}>
          <AgentViewport
            uid={activeUid}
            agentMeta={activeAgent}
            writePolicy={snap.writePolicy}
            sdk={herdrStore.sdk}
            mode="full"
            onOpenInRightSidebar={onOpenInRightSidebar}
            onImportToDsh={handleImportToDsh}
            onMarkSeen={(uid, seq) => herdrStore.markSeen(uid, seq)}
          />
          {secondaryUid && (
            <AgentViewport
              uid={secondaryUid}
              agentMeta={secondaryAgent}
              writePolicy={snap.writePolicy}
              sdk={herdrStore.sdk}
              mode="compact"
              readOnlySlot
              onCloseSlot={() => setSplitUid(null)}
            />
          )}
        </main>
      </div>

      <CreateAgentModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        machines={snap.machines}
        workspaces={snap.workspaces}
        sdk={herdrStore.sdk}
        onCreated={() => void herdrStore.refresh()}
      />

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        sdk={herdrStore.sdk}
        onConfigSaved={() => {
          void herdrStore.refresh({ discover: '1' })
          void acpStore?.refresh?.()
        }}
      />
    </div>
  )
}
