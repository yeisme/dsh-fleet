/**
 * Minimal 2-pane "外部 Agent" workbench (Herdr Zero-Write).
 *
 * Left pane (280px): search, unified attention filter tabs (`需要你` / `运行中` / `全部`),
 *   grouped roster (`需要你` -> `本机` -> `SSH 远程`).
 * Right pane: reusable `<AgentViewport mode="full" />`.
 * Top-right lightweight "设置" drawer for write policy, SSH hosts, and custom ACP commands.
 */
import React, { useEffect, useMemo, useState } from 'react'
import { classifyAgent, groupAgentsForRoster, summarizeAttention } from '../../shared/attention.js'
import { useHerdrState } from '../herdr/store.js'
import { ensureStyles, IconAgents, IconEngine, IconRefresh, IconSettings } from './primitives.jsx'
import { SettingsDrawer } from './settings-drawer.jsx'
import { AgentViewport } from './viewport.jsx'

export function ExternalAgentsView({
  herdrStore,
  acpStore,
  getUiWorkspace,
  onOpenInRightSidebar = null,
}) {
  const snap = useHerdrState(herdrStore)
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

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
        || String(a.family || '').toLowerCase().includes(q)
      )
    })
  }, [snap.agents, snap.seenMap, filter, query])

  const groups = useMemo(
    () => groupAgentsForRoster(filteredAgents, snap.seenMap),
    [filteredAgents, snap.seenMap],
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

  async function handleRefresh() {
    setRefreshing(true)
    await herdrStore.refresh({ discover: '1' })
    setRefreshing(false)
  }

  function handleStartDshSession(prompt) {
    getUiWorkspace?.()?.startSession?.(undefined, { prompt, whenDraftExists: 'append' })
  }

  async function handleImportToDsh(uid) {
    const res = await herdrStore.sdk.importHerdrToDsh({ uid })
    if (res?.binding) {
      acpStore?.upsertBinding?.(res.binding)
      getUiWorkspace?.()?.openSession?.(res.binding.sessionId)
    }
  }

  const attentionCount = summary.needsYou + summary.unreadDone

  return (
    <div className="df-root">
      <header className="df-head">
        <div className="df-title">
          <IconAgents size={16} />
          <span>外部 Agent</span>
          {summary.needsYou > 0 && <span className="df-badge df-badge--warn">{summary.needsYou} 需要你</span>}
          {summary.running > 0 && <span className="df-badge df-badge--ok">{summary.running} 运行中</span>}
          <span className="df-badge">{summary.total} 个会话</span>
          {snap.writePolicy === 'read-only' && <span className="df-badge">只读模式</span>}
        </div>
        <div className="df-head-actions">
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
              placeholder="搜索 Agent、目录或主机…"
              value={query}
              onChange={(ev) => setQuery(ev.target.value)}
            />
            <div className="df-pill-group" role="tablist" aria-label="状态筛选">
              <button type="button" role="tab" aria-selected={filter === 'needs-you'} className={`df-pill${filter === 'needs-you' ? ' is-active' : ''}`} onClick={() => setFilter('needs-you')}>
                需要你{attentionCount > 0 ? ` (${attentionCount})` : ''}
              </button>
              <button type="button" role="tab" aria-selected={filter === 'running'} className={`df-pill${filter === 'running' ? ' is-active' : ''}`} onClick={() => setFilter('running')}>
                运行中{summary.running > 0 ? ` (${summary.running})` : ''}
              </button>
              <button type="button" role="tab" aria-selected={filter === 'all'} className={`df-pill${filter === 'all' ? ' is-active' : ''}`} onClick={() => setFilter('all')}>
                全部 ({summary.total})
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
                    ? '调整筛选条件，或在右上角「设置」中启用 SSH 远程主机'
                    : '启动 Herdr 后会自动出现本机 Agent，也可在「设置」中连接 SSH 远程 Herdr'}
                </span>
              </div>
            ) : (
              groups.map((group) => (
                <div key={group.id} className="df-roster-group">
                  <div className="df-roster-group-label">
                    <span>{group.label}</span>
                    <span>{group.items.length}</span>
                  </div>
                  {group.items.map((agent) => {
                    const kind = classifyAgent(agent, snap.seenMap)
                    const active = agent.uid === activeUid
                    return (
                      <button
                        key={agent.uid}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`df-roster-item${active ? ' is-active' : ''}`}
                        onClick={() => herdrStore.selectAgent(agent.uid)}
                      >
                        <div className="df-roster-item-top">
                          <span className={`df-status-dot df-status-dot--${kind}`} />
                          <IconEngine family={agent.family} size={13} />
                          <span className="df-roster-item-title">{agent.title}</span>
                          {agent.remote && <span className="df-row-tag">SSH</span>}
                        </div>
                        <div className="df-roster-item-sub" title={agent.cwd || ''}>
                          <span>{agent.workspaceName || agent.paneId}</span>
                          {kind === 'needs-you' && <span className="df-tag-warn">待确认</span>}
                          {kind === 'unread-done' && <span className="df-tag-ok">新完成</span>}
                          {kind === 'running' && <span className="df-tag-ok">运行中</span>}
                        </div>
                      </button>
                    )
                  })}
                </div>
              ))
            )}
          </div>
        </aside>

        <main className="df-stage">
          <AgentViewport
            uid={activeUid}
            agentMeta={activeAgent}
            writePolicy={snap.writePolicy}
            sdk={herdrStore.sdk}
            mode="full"
            onOpenInRightSidebar={onOpenInRightSidebar}
            onImportToDsh={handleImportToDsh}
            onStartDshSession={handleStartDshSession}
            onMarkSeen={(uid, seq) => herdrStore.markSeen(uid, seq)}
          />
        </main>
      </div>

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
