/**
 * V19 Agent Teams Workspace (`编队管理`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppleSelect } from '../../ui/primitives/apple-select.jsx'
import { ensureFleetStyles } from '../../fleet/styles.js'
import {
  findBridgeSessionIdByPaneId,
  requestBridgeOpenSession,
} from '../../bridge/fleet-bridge-store.js'
import {
  IconArrowUp,
  IconExternal,
  IconGitConflict,
  IconMessage,
  IconNetwork,
  IconPanelRight,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconStop,
  IconTrash,
} from '../../fleet/icons.jsx'
import { TeamTaskBoard } from './team-board.jsx'
import { DEFAULT_TEAM_BLUEPRINTS, TeamLauncherDrawer } from './team-launcher-drawer.jsx'
import { MultiAgentWaterfall } from './team-waterfall.jsx'

export { TeamTaskBoard, TeamLauncherDrawer, MultiAgentWaterfall }

const SUB_TABS = Object.freeze([
  { id: 'overview', label: '总览与成员' },
  { id: 'board', label: '共享任务板' },
  { id: 'waterfall', label: '编队轨迹瀑布' },
  { id: 'messages', label: '团队消息' },
])

function sourceMeta(source) {
  const s = String(source || '').toLowerCase()
  if (s === 'dsh-native' || s === 'dsh') return { label: 'DSH 原生 Team', tone: 'fl-team-ac' }
  if (s === 'swarm') return { label: 'Swarm', tone: 'fl-team-cy' }
  return { label: '跨引擎混编', tone: 'fl-team-tl' }
}

function runtimeMeta(member) {
  const raw = String(member?.runtime || member?.engineKind || '').toLowerCase()
  if (raw === 'dsh-subagent' || raw === 'subagent') return { label: 'DSH 子代理', tone: 'fl-team-cy', kind: 'sub' }
  if (raw === 'dsh-native' || raw === 'dsh') return { label: 'DSH 原生', tone: 'fl-team-ac', kind: 'dsh' }
  if (raw === 'acp' || raw === 'opencode' || raw === 'claude-acp' || raw === 'codex-acp' || raw.endsWith('-acp')) return { label: 'ACP', tone: 'fl-team-tl', kind: 'acp' }
  const pid = String(member?.paneId || member?.id || '')
  if (pid.startsWith('dsh:')) return member?.role === 'teammate' ? { label: 'DSH 子代理', tone: 'fl-team-cy', kind: 'sub' } : { label: 'DSH 原生', tone: 'fl-team-ac', kind: 'dsh' }
  if (pid.startsWith('acp:')) return { label: 'ACP', tone: 'fl-team-tl', kind: 'acp' }
  return { label: 'Herdr', tone: 'fl-team-ok', kind: 'herdr' }
}

function isHerdrMember(member) {
  return runtimeMeta(member).kind === 'herdr' && Boolean(member?.paneId)
}

function dotTone(status) {
  const s = String(status || '').toLowerCase()
  if (s === 'blocked') return 'blocked'
  if (s === 'working' || s === 'running') return 'working'
  if (s === 'done' || s === 'completed') return 'success'
  if (s === 'error' || s === 'stalled') return 'error'
  return 'idle'
}

function formatPct(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value)}%` : '—'
}

function formatCost(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—'
  if (value === 0) return '$0.00'
  return value < 0.01 ? '<$0.01' : `$${value.toFixed(2)}`
}

function formatClock(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function paneToMember(pane, roleOverride = null) {
  const id = String(pane.id || pane.sessionId || '')
  const rt = pane.runtime
    || (id.startsWith('dsh:') ? (pane.parentSessionId ? 'dsh-subagent' : 'dsh-native')
      : id.startsWith('acp:') ? 'acp' : 'herdr')
  const role = roleOverride || (pane.teamRole || (pane.parentSessionId ? 'teammate' : 'lead'))
  return {
    id,
    paneId: pane.id || null,
    sessionId: pane.sessionId || pane.agent?.session?.sessionId || null,
    name: pane.agent?.name || pane.agent?.display || pane.title || id,
    role: role === 'lead' ? 'lead' : 'teammate',
    runtime: rt,
    engineKind: pane.agent?.kind || rt,
    status: pane.status || 'idle',
    currentTaskId: pane.currentTaskId || null,
    summary: pane.summary || '',
    cwd: pane.cwd || '',
    branch: pane.branch || pane.gitMeta?.branch || null,
    contextPercent: pane.metrics?.contextPercent ?? pane.contextPercent ?? null,
    costUsd: pane.metrics?.costUsd ?? pane.costUsd ?? null,
  }
}

function deriveTeamsFromPanes(panes = []) {
  if (!Array.isArray(panes) || panes.length === 0) return []
  const groups = new Map()
  const addToGroup = (key, meta, pane, roleOverride = null) => {
    let entry = groups.get(key)
    if (!entry) {
      entry = { id: key, name: meta.name, source: meta.source, state: 'active', cwd: pane.cwd || '', members: [], tasks: [], messages: [], writeScopeConflicts: [] }
      groups.set(key, entry)
    }
    if (!entry.members.some((m) => m.id === String(pane.id || pane.sessionId))) {
      entry.members.push(paneToMember(pane, roleOverride))
    }
  }

  const byRoot = new Map()
  for (const p of panes) {
    if (!p || p.agent === null) continue
    if (p.teamId) {
      const isDsh = String(p.runtime || '').startsWith('dsh') || String(p.id || '').startsWith('dsh:')
      addToGroup(String(p.teamId), { name: p.teamName || `编队 ${p.teamId}`, source: isDsh ? 'dsh-native' : 'swarm' }, p)
      continue
    }
    const rootKey = p.rootSessionId || p.parentSessionId || p.sessionId || null
    if (rootKey) {
      const list = byRoot.get(String(rootKey)) || []
      list.push(p)
      byRoot.set(String(rootKey), list)
    }
  }

  for (const [rootKey, list] of byRoot) {
    if (list.length < 2 && !list.some((p) => Boolean(p.parentSessionId))) continue
    const lead = list.find((p) => !p.parentSessionId) || list[0]
    for (const p of list) {
      addToGroup(`derived-${rootKey}`, {
        name: lead?.title || lead?.agent?.name || `协作编队 ${rootKey.slice(0, 8)}`,
        source: String(lead?.id || '').startsWith('dsh:') ? 'dsh-native' : 'swarm',
      }, p, p === lead ? 'lead' : 'teammate')
    }
  }

  for (const p of panes) {
    if (!p?.swarm?.active && !(Array.isArray(p?.swarm?.members) && p.swarm.members.length > 0)) continue
    const sid = `swarm-${p.id}`
    if (!groups.has(sid)) addToGroup(sid, { name: p.swarm.title || `${p.agent?.name || p.title || p.id} Swarm`, source: 'swarm' }, p, 'lead')
  }
  return [...groups.values()]
}

function deriveFallbackWaterfall(team, paneById) {
  if (!team || !Array.isArray(team.members) || team.members.length === 0) return null
  const now = Date.now()
  const baseStart = now - 60_000
  const lead = team.members.find((m) => m.role === 'lead') || team.members[0]
  const tracks = team.members.map((m, idx) => {
    const live = (m.paneId && paneById.get(String(m.paneId))) || (m.id && paneById.get(String(m.id))) || null
    const start = Number(live?.stateSince) || (baseStart + idx * 4_500)
    const end = Math.max(start + 3_000, Number(live?.lastActivityAt) || Number(live?.outputAt) || now)
    return {
      id: m.id || `track-${idx}`,
      sessionId: m.sessionId || m.paneId || m.id,
      paneId: m.paneId || m.id,
      parentSessionId: m.role === 'lead' ? null : (lead?.sessionId || lead?.id || null),
      teamId: team.id,
      runtime: m.runtime || 'herdr',
      label: m.name || m.id,
      status: live?.status || m.status || 'idle',
      startedAt: start,
      endedAt: end,
      durationMs: Math.max(1000, end - start),
      spans: [{
        id: `${m.id || idx}-main`,
        kind: (live?.status || m.status) === 'blocked' ? 'wait' : 'llm',
        name: live?.summary || m.summary || '运行阶段',
        startedAt: start,
        endedAt: end,
        durationMs: Math.max(1000, end - start),
        status: live?.status || m.status || 'ok',
      }],
    }
  })
  const startedAt = Math.min(...tracks.map((t) => t.startedAt))
  const endedAt = Math.max(...tracks.map((t) => t.endedAt))
  return { startedAt, endedAt, totalDurationMs: Math.max(1000, endedAt - startedAt), tracks, anomalies: [] }
}

export function TeamsView({
  transport,
  panes = [],
  bindings = [],
  onOpenNativeChat,
  onPinRight,
  onAct,
  onNavigateView,
}) {
  useEffect(() => { ensureFleetStyles() }, [])

  const [snapshot, setSnapshot] = useState(null)
  const [loading, setLoading] = useState(false)
  const [selectedTeamId, setSelectedTeamId] = useState(null)
  const [subTab, setSubTab] = useState('overview')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerBlueprintId, setDrawerBlueprintId] = useState('')
  const [confirmDisband, setConfirmDisband] = useState(false)
  const [lifecycleBusy, setLifecycleBusy] = useState(false)
  const [msgTarget, setMsgTarget] = useState('all')
  const [msgText, setMsgText] = useState('')
  const [msgSending, setMsgSending] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [localMessages, setLocalMessages] = useState({})
  const [waterfall, setWaterfall] = useState(null)
  const [wfLoading, setWfLoading] = useState(false)
  const msgInputRef = useRef(null)

  const paneById = useMemo(() => {
    const map = new Map()
    for (const p of panes ?? []) {
      if (!p) continue
      if (p.id) map.set(String(p.id), p)
      if (p.sessionId) map.set(String(p.sessionId), p)
    }
    return map
  }, [panes])

  const defaultCwd = useMemo(() => {
    for (const p of panes ?? []) if (p?.cwd) return p.cwd
    for (const b of bindings ?? []) if (b?.cwd || b?.workspacePath) return b.cwd || b.workspacePath
    return ''
  }, [panes, bindings])

  const loadTeams = useCallback(async () => {
    if (typeof transport?.getTeams !== 'function') return
    setLoading(true)
    try {
      const data = await transport.getTeams()
      if (data && typeof data === 'object') setSnapshot(data)
    } catch { /* graceful fallback */ } finally {
      setLoading(false)
    }
  }, [transport])

  useEffect(() => { void loadTeams() }, [loadTeams])

  const blueprints = useMemo(
    () => (Array.isArray(snapshot?.blueprints) && snapshot.blueprints.length > 0 ? snapshot.blueprints : DEFAULT_TEAM_BLUEPRINTS),
    [snapshot],
  )

  const teams = useMemo(() => {
    const serverTeams = Array.isArray(snapshot?.teams) ? snapshot.teams : []
    const base = serverTeams.length > 0 ? serverTeams : deriveTeamsFromPanes(panes)
    return base.map((team) => {
      const members = (Array.isArray(team.members) ? team.members : []).map((m) => {
        const live = (m.paneId && paneById.get(String(m.paneId))) || (m.sessionId && paneById.get(String(m.sessionId))) || (m.id && paneById.get(String(m.id))) || null
        if (!live) return m
        return {
          ...m,
          status: live.status || m.status,
          summary: live.summary || m.summary,
          cwd: live.cwd || m.cwd,
          branch: live.branch || live.gitMeta?.branch || m.branch,
          contextPercent: live.metrics?.contextPercent ?? live.contextPercent ?? m.contextPercent,
          costUsd: live.metrics?.costUsd ?? live.costUsd ?? m.costUsd,
        }
      })
      const extraMsgs = localMessages[team.id] || []
      const serverMsgs = Array.isArray(team.messages) ? team.messages : []
      return {
        ...team,
        members,
        tasks: Array.isArray(team.tasks) ? team.tasks : [],
        messages: serverMsgs.length >= extraMsgs.length ? serverMsgs : [...serverMsgs, ...extraMsgs.slice(serverMsgs.length)],
      }
    })
  }, [snapshot, panes, paneById, localMessages])

  const selectedTeam = useMemo(() => (
    teams.length === 0 ? null : (teams.find((t) => String(t.id) === String(selectedTeamId)) || teams[0])
  ), [teams, selectedTeamId])

  useEffect(() => {
    if (selectedTeam && String(selectedTeam.id) !== String(selectedTeamId)) {
      setSelectedTeamId(selectedTeam.id)
      setConfirmDisband(false)
      setMsgTarget('all')
    }
  }, [selectedTeam, selectedTeamId])

  const globalConflicts = useMemo(
    () => (Array.isArray(snapshot?.writeScopeConflicts) ? snapshot.writeScopeConflicts : []),
    [snapshot],
  )

  const conflictsForTeam = useCallback((team) => {
    if (!team) return []
    const own = Array.isArray(team.writeScopeConflicts) ? team.writeScopeConflicts : []
    return own.length > 0 ? own : globalConflicts.filter((c) => !c?.teamId || String(c.teamId) === String(team.id))
  }, [globalConflicts])

  const loadWaterfall = useCallback(async (teamId) => {
    if (!teamId || typeof transport?.getTrajectoryWaterfall !== 'function') { setWaterfall(null); return }
    setWfLoading(true)
    try {
      const res = await transport.getTrajectoryWaterfall({ teamId })
      if (res && typeof res === 'object') setWaterfall(res.waterfall ?? res)
    } catch { setWaterfall(null) } finally { setWfLoading(false) }
  }, [transport])

  useEffect(() => {
    if (subTab === 'waterfall' && selectedTeam?.id) void loadWaterfall(selectedTeam.id)
  }, [subTab, selectedTeam?.id, loadWaterfall])

  function flashNote(text) {
    setFeedback(text)
    setTimeout(() => setFeedback((cur) => (cur === text ? '' : cur)), 2800)
  }

  function handleOpenChat(memberOrItem) {
    if (!memberOrItem) return
    if (typeof onOpenNativeChat === 'function') { onOpenNativeChat(memberOrItem); return }
    const sid = memberOrItem.sessionId || findBridgeSessionIdByPaneId(memberOrItem.paneId || memberOrItem.id)
    if (sid && requestBridgeOpenSession(sid)) return
    if (memberOrItem.paneId && typeof onPinRight === 'function') onPinRight(memberOrItem.paneId)
  }

  async function handleInterruptMember(member) {
    const targetPane = member?.paneId || member?.id
    if (!targetPane) return
    try {
      if (typeof onAct === 'function') await onAct({ pane: targetPane, verb: 'interrupt' })
      else if (typeof transport?.act === 'function') await transport.act({ pane: targetPane, verb: 'interrupt' })
      flashNote(`已向 ${member.name || targetPane} 发送中断指令`)
    } catch { flashNote('发送中断失败') }
  }

  function focusMessageForMember(member) {
    setMsgTarget(String(member?.id || member?.paneId || 'all'))
    if (subTab !== 'overview' && subTab !== 'messages') setSubTab('overview')
    setTimeout(() => msgInputRef.current?.focus?.(), 20)
  }

  async function handleLaunchTeam(spec) {
    if (typeof transport?.createTeam !== 'function') return { ok: false, message: '当前连接暂不支持创建编队' }
    const res = await transport.createTeam(spec)
    if (res?.ok === false) return res
    await loadTeams()
    const createdId = res?.team?.id || res?.id
    if (createdId) setSelectedTeamId(createdId)
    flashNote(`已启动编队「${spec.name}」`)
    return { ok: true, ...res }
  }

  async function handleTeamLifecycle(action) {
    if (!selectedTeam || lifecycleBusy) return
    if (typeof transport?.setTeamState !== 'function') { flashNote('当前连接暂不支持编队状态变更'); return }
    setLifecycleBusy(true)
    try {
      const res = await transport.setTeamState(selectedTeam.id, { action })
      if (res?.ok === false) flashNote(res.message || '操作失败')
      else {
        setConfirmDisband(false)
        flashNote(action === 'disband' ? '编队已解散' : action === 'pause' ? '编队已暂停' : '编队已恢复')
        await loadTeams()
      }
    } catch { flashNote('编队状态变更失败') } finally { setLifecycleBusy(false) }
  }

  async function handleCreateTask(taskSpec) {
    if (!selectedTeam || typeof transport?.createTeamTask !== 'function') return { ok: false, message: '当前连接暂不支持新建任务' }
    const res = await transport.createTeamTask(selectedTeam.id, taskSpec)
    if (res?.ok !== false) await loadTeams()
    return res
  }

  async function handleUpdateTask(taskId, patch) {
    if (!selectedTeam || typeof transport?.updateTeamTask !== 'function') return { ok: false, message: '当前连接暂不支持更新任务' }
    const res = await transport.updateTeamTask(selectedTeam.id, taskId, patch)
    if (res?.ok !== false) await loadTeams()
    return res
  }

  async function handleSendMessage(e) {
    e.preventDefault()
    const text = msgText.trim()
    if (!selectedTeam || !text || msgSending) return
    setMsgSending(true)
    try {
      if (typeof transport?.sendTeamMessage === 'function') {
        const res = await transport.sendTeamMessage(selectedTeam.id, { targetId: msgTarget || 'all', text, sender: 'user' })
        if (res?.ok === false) { flashNote(res.message || '消息发送失败'); return }
        await loadTeams()
      } else {
        setLocalMessages((prev) => ({
          ...prev,
          [selectedTeam.id]: [...(prev[selectedTeam.id] || []), { id: `local-${Date.now()}`, sender: 'user', targetId: msgTarget || 'all', text, createdAt: Date.now() }],
        }))
      }
      setMsgText('')
      flashNote(msgTarget === 'all' ? '已广播给全体成员' : '消息已发送')
    } catch { flashNote('消息发送失败') } finally { setMsgSending(false) }
  }

  const activeConflicts = useMemo(() => conflictsForTeam(selectedTeam), [selectedTeam, conflictsForTeam])
  const activeWaterfall = useMemo(
    () => (waterfall && Array.isArray(waterfall.tracks) && waterfall.tracks.length > 0 ? waterfall : deriveFallbackWaterfall(selectedTeam, paneById)),
    [waterfall, selectedTeam, paneById],
  )
  const activeAnomalies = useMemo(() => (Array.isArray(activeWaterfall?.anomalies) ? activeWaterfall.anomalies : []), [activeWaterfall])
  const leadMembers = useMemo(() => (selectedTeam?.members ?? []).filter((m) => m.role === 'lead'), [selectedTeam])
  const teammateMembers = useMemo(() => (selectedTeam?.members ?? []).filter((m) => m.role !== 'lead'), [selectedTeam])
  const taskSubjectMap = useMemo(() => {
    const map = new Map()
    for (const t of selectedTeam?.tasks ?? []) if (t?.id) map.set(String(t.id), t.subject || t.title || '')
    return map
  }, [selectedTeam])
  const messageTargetOptions = useMemo(() => ([
    { value: 'all', label: '全队广播', description: '同时发送给编队所有成员' },
    ...(selectedTeam?.members ?? []).map((m) => ({ value: String(m.id || m.paneId), label: m.name || m.id, description: runtimeMeta(m).label })),
  ]), [selectedTeam])

  const isPaused = selectedTeam?.state === 'paused' || selectedTeam?.paused === true
  const activeCount = (selectedTeam?.members ?? []).filter((m) => m.status === 'working' || m.status === 'running').length
  const completedTasks = (selectedTeam?.tasks ?? []).filter((t) => t.status === 'completed' || t.status === 'done').length
  const totalCost = (selectedTeam?.members ?? []).reduce((sum, m) => sum + (Number.isFinite(m.costUsd) ? m.costUsd : 0), 0)

  const renderMemberRow = (member) => {
    const rt = runtimeMeta(member)
    const taskTitle = (member.currentTaskId && taskSubjectMap.get(String(member.currentTaskId))) || member.summary || member.cwd || '待命中'
    return (
      <div key={member.id || member.paneId} className="fl-team-member">
        <div className="fl-team-r">
          <span className={`dsh-fleet-dot dsh-fleet-dot--${dotTone(member.status)}`} />
          <div className="fl-team-c">
            <div className="fl-team-r fl-team-w">
              <strong className="fl-team-t">{member.name || member.id}</strong>
              <span className={`fl-team-tag ${rt.tone}`}>{rt.label}</span>
              {member.branch && <span className="fl-team-tag fl-team-mono">{member.branch}</span>}
            </div>
            <div className="fl-team-m fl-team-t">{taskTitle}</div>
          </div>
        </div>
        <div className="fl-team-r fl-team-m dsh-fleet-num">
          <span title="上下文占用">Ctx {formatPct(member.contextPercent)}</span>
          <span title="累计花费">{formatCost(member.costUsd)}</span>
        </div>
        <div className="fl-team-r">
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => handleOpenChat(member)}>
            <IconExternal size={11} /><span>打开原生对话</span>
          </button>
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => focusMessageForMember(member)}>
            <IconMessage size={11} /><span>发消息</span>
          </button>
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--danger" onClick={() => handleInterruptMember(member)}>
            <IconStop size={11} /><span>中断</span>
          </button>
          {typeof onPinRight === 'function' && isHerdrMember(member) && (
            <button type="button" className="dsh-fleet-ghost-btn" title="钉在右侧栏" onClick={() => onPinRight(member.paneId)}>
              <IconPanelRight size={13} />
            </button>
          )}
        </div>
      </div>
    )
  }

  const renderMessageBar = () => (
    <form className="fl-team-x fl-team-p12 fl-team-r" onSubmit={handleSendMessage}>
      <AppleSelect size="sm" value={msgTarget} options={messageTargetOptions} onChange={setMsgTarget} placeholder="选择发送对象" ariaLabel="选择消息发送目标" />
      <input ref={msgInputRef} type="text" className="dsh-fleet-input fl-team-f1" value={msgText} onChange={(e) => setMsgText(e.target.value)} placeholder={msgTarget === 'all' ? '向编队全体成员广播指令...' : '向选定成员发送定向消息...'} />
      <button type="submit" className="dsh-fleet-btn dsh-fleet-btn--primary" disabled={msgSending || !msgText.trim()}>
        <IconArrowUp size={12} /><span>发送</span>
      </button>
    </form>
  )

  return (
    <div className="fl-team-page fl-team-c" data-fleet-view="teams" aria-label="编队管理">
      <header className="fl-team-strip fl-team-b">
        <div className="fl-team-pills fl-team-r" role="tablist" aria-label="编队列表">
          {teams.map((team) => {
            const active = selectedTeam && String(team.id) === String(selectedTeam.id)
            const src = sourceMeta(team.source)
            const tConflicts = conflictsForTeam(team)
            const paused = team.state === 'paused' || team.paused === true
            return (
              <button
                key={team.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`fl-team-pill${active ? ' is-active' : ''}`}
                onClick={() => { setSelectedTeamId(team.id); setConfirmDisband(false) }}
              >
                <span className="fl-team-t" style={{ maxWidth: '160px' }}>{team.name || team.id}</span>
                <span className={`fl-team-tag ${src.tone}`}>{src.label}</span>
                <span className="fl-team-d dsh-fleet-num">{team.members.length} 人</span>
                {paused && <span className="fl-team-tag fl-team-wn">已暂停</span>}
                {tConflicts.length > 0 && (
                  <span className="fl-team-tag fl-team-er dsh-fleet-num"><IconGitConflict size={10} />{tConflicts.length}</span>
                )}
              </button>
            )
          })}
        </div>

        <div className="fl-team-r">
          {selectedTeam && (
            <>
              <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" disabled={lifecycleBusy} onClick={() => handleTeamLifecycle(isPaused ? 'resume' : 'pause')}>
                {isPaused ? <IconPlay size={11} /> : <IconStop size={11} />}
                <span>{isPaused ? '恢复' : '暂停'}</span>
              </button>
              {confirmDisband ? (
                <span className="fl-team-r">
                  <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--danger" disabled={lifecycleBusy} onClick={() => handleTeamLifecycle('disband')}>确认解散</button>
                  <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => setConfirmDisband(false)}>取消</button>
                </span>
              ) : (
                <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--danger" disabled={lifecycleBusy} onClick={() => setConfirmDisband(true)}>
                  <IconTrash size={11} /><span>解散</span>
                </button>
              )}
            </>
          )}
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" disabled={loading} onClick={() => void loadTeams()} title="刷新编队状态">
            <IconRefresh size={12} /><span>刷新</span>
          </button>
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary" onClick={() => { setDrawerBlueprintId(''); setDrawerOpen(true) }}>
            <IconPlus size={12} /><span>新建编队</span>
          </button>
        </div>
      </header>

      {feedback && <div className="fl-team-note fl-team-ac" role="status">{feedback}</div>}

      {!selectedTeam ? (
        <div className="fl-team-empty fl-team-c">
          <div className="fl-team-c" style={{ alignItems: 'center', textAlign: 'center', maxWidth: '480px' }}>
            <IconNetwork size={20} />
            <h2 style={{ margin: 0, fontSize: '16px' }}>当前暂无运行中的 Agent 编队</h2>
            <p className="fl-team-m" style={{ margin: 0 }}>选择一个预设编队模板，即可一键拉起跨 DSH、ACP 与 Herdr 的协同编队，共享任务板与轨迹瀑布。</p>
          </div>
          <div className="fl-team-egrid">
            {blueprints.slice(0, 3).map((bp) => (
              <div key={bp.id} className="fl-team-x fl-team-p12 fl-team-c">
                <div className="fl-team-b">
                  <strong>{bp.name}</strong>
                  <span className="fl-team-d dsh-fleet-num">{(bp.members || []).length} 名成员</span>
                </div>
                <div className="fl-team-m">{bp.description}</div>
                <div className="fl-team-r fl-team-w">
                  {(bp.members || []).map((m, idx) => {
                    const rt = runtimeMeta(m)
                    return <span key={m.id || idx} className={`fl-team-tag ${rt.tone}`}>{rt.label}</span>
                  })}
                </div>
                <div style={{ marginTop: 'auto', paddingTop: '4px' }}>
                  <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary" onClick={() => { setDrawerBlueprintId(bp.id); setDrawerOpen(true) }}>
                    <IconPlay size={11} /><span>以此模板新建</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
          {typeof onNavigateView === 'function' && (
            <button type="button" className="dsh-fleet-ghost-btn" onClick={() => onNavigateView('monitor')}>返回监控大盘查看单代理会话</button>
          )}
        </div>
      ) : (
        <div className="fl-team-main fl-team-c fl-team-g">
          <div className="fl-team-b fl-team-w">
            <div className="fl-team-seg" role="tablist" aria-label="编队子视图">
              {SUB_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={subTab === tab.id}
                  className={subTab === tab.id ? 'is-active' : ''}
                  onClick={() => setSubTab(tab.id)}
                >
                  <span>{tab.label}</span>
                  {tab.id === 'board' && <span className="fl-team-tag dsh-fleet-num">{selectedTeam.tasks.length}</span>}
                  {tab.id === 'board' && activeConflicts.length > 0 && <span className="dsh-fleet-dot dsh-fleet-dot--error" title={`${activeConflicts.length} 项写入冲突`} />}
                  {tab.id === 'waterfall' && activeAnomalies.length > 0 && <span className="fl-team-tag fl-team-wn dsh-fleet-num">{activeAnomalies.length}</span>}
                  {tab.id === 'messages' && selectedTeam.messages.length > 0 && <span className="fl-team-tag dsh-fleet-num">{selectedTeam.messages.length}</span>}
                </button>
              ))}
            </div>

            <div className="fl-team-r fl-team-m fl-team-w dsh-fleet-num">
              <span>活跃 {activeCount}/{selectedTeam.members.length}</span>
              <span>任务 {completedTasks}/{selectedTeam.tasks.length}</span>
              <span>成本 {formatCost(totalCost)}</span>
              {selectedTeam.cwd && <span className="fl-team-d fl-team-mono fl-team-t" style={{ maxWidth: '220px' }}>{selectedTeam.cwd}</span>}
            </div>
          </div>

          {subTab === 'overview' && (
            <div className="fl-team-c fl-team-g">
              {leadMembers.length > 0 && (
                <section className="fl-team-x">
                  <div className="fl-team-h fl-team-b">
                    <span>Team Lead</span>
                    <span className="dsh-fleet-num">{leadMembers.length}</span>
                  </div>
                  {leadMembers.map(renderMemberRow)}
                </section>
              )}

              <section className="fl-team-x">
                <div className="fl-team-h fl-team-b">
                  <span>Teammates</span>
                  <span className="dsh-fleet-num">{teammateMembers.length}</span>
                </div>
                {teammateMembers.length === 0 ? <div className="fl-team-d fl-team-e">暂无协同成员</div> : teammateMembers.map(renderMemberRow)}
              </section>

              {renderMessageBar()}
            </div>
          )}

          {subTab === 'board' && (
            <TeamTaskBoard
              team={selectedTeam}
              conflicts={activeConflicts}
              onCreateTask={handleCreateTask}
              onUpdateTask={handleUpdateTask}
              onOpenMember={handleOpenChat}
            />
          )}

          {subTab === 'waterfall' && (
            <MultiAgentWaterfall
              waterfall={activeWaterfall}
              anomalies={activeAnomalies}
              loading={wfLoading}
              onOpenNativeChat={handleOpenChat}
              onExportOtel={() => (typeof transport?.exportOtelTrace === 'function' ? transport.exportOtelTrace({ teamId: selectedTeam.id }) : null)}
              onRefresh={() => void loadWaterfall(selectedTeam.id)}
            />
          )}

          {subTab === 'messages' && (
            <div className="fl-team-c fl-team-g">
              <div className="fl-team-x fl-team-msgs">
                {selectedTeam.messages.length === 0 ? (
                  <div className="fl-team-d fl-team-e">尚未发送编队消息。在下方选择「全队广播」或具体成员即可发起协同指令。</div>
                ) : selectedTeam.messages.map((m, idx) => {
                  const targetLabel = !m.targetId || m.targetId === 'all'
                    ? '全队广播'
                    : (selectedTeam.members.find((mem) => String(mem.id) === String(m.targetId))?.name || m.targetId)
                  return (
                    <div key={m.id || idx} className="fl-team-msg fl-team-c">
                      <div className="fl-team-b">
                        <span className="fl-team-r fl-team-m">
                          <strong>{m.sender === 'user' ? '指挥台' : (m.sender || '系统')}</strong>
                          <span className="fl-team-tag fl-team-ac">→ {targetLabel}</span>
                        </span>
                        <span className="fl-team-d dsh-fleet-num">{formatClock(m.createdAt || m.timestamp)}</span>
                      </div>
                      <p>{m.text || m.content}</p>
                    </div>
                  )
                })}
              </div>
              {renderMessageBar()}
            </div>
          )}
        </div>
      )}

      {drawerOpen && (
        <TeamLauncherDrawer
          blueprints={blueprints}
          defaultCwd={defaultCwd}
          initialBlueprintId={drawerBlueprintId}
          onLaunch={handleLaunchTeam}
          onClose={() => setDrawerOpen(false)}
        />
      )}
    </div>
  )
}

export default TeamsView
