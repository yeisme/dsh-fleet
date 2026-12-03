/**
 * V19/V22-B Agent Teams Workspace (`编队管理` + Feishu/WeChat-Style Group Chat Workbench).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ensureFleetStyles } from '../../fleet/styles.js'
import {
  findBridgeSessionIdByPaneId,
  requestBridgeOpenSession,
} from '../../bridge/fleet-bridge-store.js'
import {
  DshFileTypeIcon,
  DshSegmentedControl,
} from '../../ui/dsh-bridge.jsx'
import { AppleSelect } from '../../ui/primitives/apple-select.jsx'
import {
  ImMentionComposer,
  ImMessageFeed,
  ImThreadDrawer,
} from '../../ui/im/index.js'
import {
  IconAt,
  IconCheckCircle,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconExternal,
  IconFile,
  IconGitConflict,
  IconMessage,
  IconNetwork,
  IconPanelRight,
  IconPin,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconStop,
  IconTransfer,
  IconTrash,
  IconWebhook,
} from '../../fleet/icons.jsx'
import { BotsSection } from './bots-section.jsx'
import { TeamTaskBoard } from './team-board.jsx'
import { DEFAULT_TEAM_BLUEPRINTS, TeamLauncherDrawer } from './team-launcher-drawer.jsx'
import { MultiAgentWaterfall } from './team-waterfall.jsx'

export { BotsSection, TeamTaskBoard, TeamLauncherDrawer, MultiAgentWaterfall }

const SUB_TABS = Object.freeze([
  { id: 'overview', label: '总览与成员' },
  { id: 'board', label: '共享任务板' },
  { id: 'waterfall', label: '编队轨迹瀑布' },
  { id: 'messages', label: '团队消息' },
])

const MSG_FILTERS = Object.freeze([
  { id: 'all', label: '全部' },
  { id: 'mentions', label: '@提及' },
  { id: 'files', label: '含文件' },
  { id: 'tasks', label: '含任务' },
  { id: 'pinned', label: '已置顶' },
])

const SIDE_TABS = Object.freeze([
  { value: 'members', label: '成员' },
  { value: 'files', label: '群文件' },
  { value: 'tasks', label: '任务' },
])

const TEAM_SLASH_COMMANDS = Object.freeze([
  { name: 'assign', description: '创建任务并指派给 @成员（/assign @成员 标题）' },
  { name: 'checkpoint', description: '创建 Git 快照并发送快照卡（/checkpoint 备注）' },
  { name: 'announce', description: '发送并置顶群公告（/announce 内容）' },
  { name: 'handoff', description: '向 @成员 发送上下文交接消息（/handoff @成员 说明）' },
])

function sourceMeta(source) {
  const s = String(source || '').toLowerCase()
  if (s === 'dsh-native' || s === 'dsh') return { label: 'DSH 原生 Team', tone: 'fl-team-ac' }
  if (s === 'swarm') return { label: 'Swarm', tone: 'fl-team-cy' }
  return { label: '跨引擎混编', tone: 'fl-team-tl' }
}

export function isSoloSwarmTeam(team) {
  if (!team || typeof team !== 'object') return false
  if (team.isSoloSwarm === true) return true
  const src = String(team.source || '').toLowerCase()
  const count = Array.isArray(team.members) ? team.members.length : 0
  return src === 'swarm' && count <= 1
}

export function partitionTeamsByPriority(teams = []) {
  const primaryTeams = []
  const soloSwarmTeams = []
  for (const team of Array.isArray(teams) ? teams : []) {
    if (!team) continue
    if (isSoloSwarmTeam(team)) soloSwarmTeams.push(team)
    else primaryTeams.push(team)
  }
  return { primaryTeams, soloSwarmTeams }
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

function taskStatusMeta(status) {
  const s = String(status || 'pending').toLowerCase()
  if (s === 'completed' || s === 'done') return { label: '已完成', tone: 'fl-team-ok' }
  if (s === 'in_progress' || s === 'running' || s === 'working') return { label: '进行中', tone: 'fl-team-ac' }
  if (s === 'blocked') return { label: '阻塞', tone: 'fl-team-er' }
  return { label: '待处理', tone: '' }
}

function formatPct(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value)}%` : '—'
}

function formatCost(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—'
  if (value === 0) return '$0.00'
  return value < 0.01 ? '<$0.01' : `$${value.toFixed(2)}`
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

function matchesMessageFilter(msg, filterId) {
  if (!msg) return false
  if (filterId === 'all') return true
  if (filterId === 'pinned') return Boolean(msg.pinned)
  if (filterId === 'mentions') {
    if (Array.isArray(msg.mentions) && msg.mentions.length > 0) return true
    return /@[\w.\-\u4e00-\u9fa5]+/.test(String(msg.text ?? msg.content ?? ''))
  }
  if (filterId === 'files') {
    const atts = Array.isArray(msg.attachments) ? msg.attachments : []
    return atts.some((a) => a && (a.kind === 'file' || a.kind === 'diff'))
  }
  if (filterId === 'tasks') {
    if (msg.linkedTaskId) return true
    const atts = Array.isArray(msg.attachments) ? msg.attachments : []
    if (atts.some((a) => a && a.kind === 'task')) return true
    const mentions = Array.isArray(msg.mentions) ? msg.mentions : []
    return mentions.some((m) => m && m.kind === 'task')
  }
  return true
}

function collectTeamFiles(team, panes = []) {
  const byPath = new Map()
  const add = (entry) => {
    const p = String(entry?.path || entry?.title || entry || '').trim()
    if (!p) return
    if (!byPath.has(p)) {
      byPath.set(p, {
        path: p,
        name: p.split('/').pop() || p,
        kind: entry?.kind || 'file',
        subtitle: entry?.subtitle || '',
        added: entry?.added,
        removed: entry?.removed,
        source: entry?.source || 'workspace',
      })
    }
  }

  for (const m of team?.messages ?? []) {
    for (const att of Array.isArray(m?.attachments) ? m.attachments : []) {
      if (!att) continue
      if (att.kind === 'file' || att.kind === 'diff' || att.kind === 'checkpoint') {
        add({
          path: att.path || att.title || att.id,
          kind: att.kind,
          subtitle: att.subtitle || (att.kind === 'checkpoint' ? 'Git 快照' : ''),
          added: att.added,
          removed: att.removed,
          source: 'message',
        })
      }
    }
  }
  for (const t of team?.tasks ?? []) {
    for (const scope of Array.isArray(t?.writeScopes) ? t.writeScopes : []) {
      add({ path: scope, kind: 'file', subtitle: `任务 #${t.id}`, source: 'scope' })
    }
  }
  for (const p of panes ?? []) {
    const files = Array.isArray(p?.files) ? p.files : (Array.isArray(p?.modifiedFiles) ? p.modifiedFiles : [])
    for (const f of files) {
      const fp = typeof f === 'string' ? f : (f?.path || f?.name)
      if (fp) add({ path: fp, kind: 'file', subtitle: p.title || p.agent?.name || '', source: 'pane' })
    }
  }
  return [...byPath.values()]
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
  const [sectionMode, setSectionMode] = useState('teams')
  const [subTab, setSubTab] = useState('overview')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerBlueprintId, setDrawerBlueprintId] = useState('')
  const [confirmDisband, setConfirmDisband] = useState(false)
  const [lifecycleBusy, setLifecycleBusy] = useState(false)
  const [msgSending, setMsgSending] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [localMessages, setLocalMessages] = useState({})
  const [localMsgPatches, setLocalMsgPatches] = useState({})
  const [localTasks, setLocalTasks] = useState({})
  const [waterfall, setWaterfall] = useState(null)
  const [wfLoading, setWfLoading] = useState(false)

  // V22-B Group Chat Workbench state
  const [composerText, setComposerText] = useState('')
  const [pendingAttachments, setPendingAttachments] = useState([])
  const [replyTo, setReplyTo] = useState(null)
  const [msgFilter, setMsgFilter] = useState('all')
  const [pinExpanded, setPinExpanded] = useState(false)
  const [sideOpen, setSideOpen] = useState(true)
  const [sideTab, setSideTab] = useState('members')
  const [threadParentId, setThreadParentId] = useState(null)
  const [forwardMsg, setForwardMsg] = useState(null)
  const [previewFile, setPreviewFile] = useState(null)
  const [externalBots, setExternalBots] = useState([])
  const [checkpoints, setCheckpoints] = useState([])

  const chatMainRef = useRef(null)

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

  useEffect(() => {
    if (typeof transport?.listBots !== 'function') return
    let active = true
    void Promise.resolve(transport.listBots())
      .then((res) => {
        if (!active) return
        const list = Array.isArray(res) ? res : (Array.isArray(res?.bots) ? res.bots : [])
        setExternalBots(list)
      })
      .catch(() => {})
    return () => { active = false }
  }, [transport])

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

      const serverMsgs = Array.isArray(team.messages) ? team.messages : []
      const extraMsgs = localMessages[team.id] || []
      const seenMsgIds = new Set(serverMsgs.map((m) => m?.id).filter(Boolean))
      const mergedMsgs = [
        ...serverMsgs,
        ...extraMsgs.filter((m) => !m?.id || !seenMsgIds.has(m.id)),
      ].map((m) => {
        const patch = m?.id ? localMsgPatches[m.id] : null
        return patch ? { ...m, ...patch } : m
      })

      const serverTasks = Array.isArray(team.tasks) ? team.tasks : []
      const extraTasks = localTasks[team.id] || []
      const seenTaskIds = new Set(serverTasks.map((t) => t?.id).filter(Boolean))
      const mergedTasks = [
        ...serverTasks,
        ...extraTasks.filter((t) => !t?.id || !seenTaskIds.has(t.id)),
      ]

      return {
        ...team,
        members,
        tasks: mergedTasks,
        messages: mergedMsgs,
      }
    })
  }, [snapshot, panes, paneById, localMessages, localMsgPatches, localTasks])

  const { primaryTeams, soloSwarmTeams } = useMemo(
    () => partitionTeamsByPriority(teams),
    [teams],
  )

  const selectedTeam = useMemo(() => {
    if (teams.length === 0) return null
    const explicit = teams.find((t) => String(t.id) === String(selectedTeamId))
    if (explicit) return explicit
    return primaryTeams[0] || soloSwarmTeams[0] || teams[0]
  }, [teams, primaryTeams, soloSwarmTeams, selectedTeamId])

  const selectedIsSolo = useMemo(
    () => Boolean(selectedTeam && isSoloSwarmTeam(selectedTeam)),
    [selectedTeam],
  )

  useEffect(() => {
    if (selectedTeam && String(selectedTeam.id) !== String(selectedTeamId)) {
      setSelectedTeamId(selectedTeam.id)
      setConfirmDisband(false)
      setThreadParentId(null)
      setReplyTo(null)
      setForwardMsg(null)
      setPreviewFile(null)
    }
  }, [selectedTeam, selectedTeamId])

  useEffect(() => {
    if (typeof transport?.listCheckpoints !== 'function' || !selectedTeam?.cwd) {
      setCheckpoints([])
      return
    }
    let active = true
    void Promise.resolve(transport.listCheckpoints({ cwd: selectedTeam.cwd, limit: 10 }))
      .then((res) => {
        if (!active) return
        const list = Array.isArray(res) ? res : (Array.isArray(res?.checkpoints) ? res.checkpoints : [])
        setCheckpoints(list)
      })
      .catch(() => {})
    return () => { active = false }
  }, [transport, selectedTeam?.cwd])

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

  function appendComposerToken(token) {
    if (!token) return
    setComposerText((prev) => {
      const sep = prev && !/\s$/.test(prev) ? ' ' : ''
      return `${prev}${sep}${token} `
    })
  }

  function referenceFileInComposer(fileItem) {
    const fp = String(fileItem?.path || fileItem?.title || fileItem?.name || '').trim()
    if (!fp) return
    const title = fileItem?.title && !fileItem.title.includes('/') ? fileItem.title : (fp.split('/').pop() || fp)
    setPendingAttachments((prev) => (
      prev.some((a) => a.kind === 'file' && a.path === fp)
        ? prev
        : [...prev, { kind: 'file', id: fp, path: fp, title, subtitle: fileItem?.subtitle || '' }]
    ))
    appendComposerToken(`@${fp}`)
    flashNote(`已引用文件 ${title}`)
  }

  function referenceTaskInComposer(task) {
    if (!task?.id) return
    const title = task.subject || task.title || task.id
    setPendingAttachments((prev) => (
      prev.some((a) => a.kind === 'task' && a.id === task.id)
        ? prev
        : [...prev, { kind: 'task', id: task.id, title: `${task.id} ${title}`, status: task.status || '' }]
    ))
    appendComposerToken(`#${task.id}`)
    flashNote(`已关联任务 #${task.id}`)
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
    const label = member?.name || member?.id || ''
    if (label) appendComposerToken(`@${label}`)
    if (subTab !== 'overview' && subTab !== 'messages') setSubTab('messages')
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
    if (!selectedTeam) return { ok: false, message: '未选择编队' }
    if (typeof transport?.createTeamTask === 'function') {
      const res = await transport.createTeamTask(selectedTeam.id, taskSpec)
      if (res?.ok !== false) await loadTeams()
      return res
    }
    const localTask = {
      id: `T-${Date.now().toString(36).slice(-4)}`,
      subject: taskSpec.subject || taskSpec.title || '新任务',
      status: 'pending',
      owner: taskSpec.owner || '',
      ownerId: taskSpec.ownerId || null,
      writeScopes: Array.isArray(taskSpec.writeScopes) ? taskSpec.writeScopes : [],
    }
    setLocalTasks((prev) => ({
      ...prev,
      [selectedTeam.id]: [...(prev[selectedTeam.id] || []), localTask],
    }))
    return { ok: true, task: localTask }
  }

  async function handleUpdateTask(taskId, patch) {
    if (!selectedTeam || typeof transport?.updateTeamTask !== 'function') return { ok: false, message: '当前连接暂不支持更新任务' }
    const res = await transport.updateTeamTask(selectedTeam.id, taskId, patch)
    if (res?.ok !== false) await loadTeams()
    return res
  }

  async function dispatchTeamMessage(payload) {
    if (!selectedTeam) return { ok: false }
    if (typeof transport?.sendTeamMessage === 'function') {
      const res = await transport.sendTeamMessage(selectedTeam.id, payload)
      if (res?.ok === false) {
        flashNote(res.message || '消息发送失败')
        return res
      }
      await loadTeams()
      return res
    }
    const localMsg = {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      teamId: selectedTeam.id,
      sender: payload.sender || 'user',
      targetId: payload.targetId || 'all',
      text: payload.text || '',
      mentions: payload.mentions || [],
      replyTo: payload.replyTo || null,
      threadParentId: payload.threadParentId || null,
      attachments: payload.attachments || [],
      pinned: Boolean(payload.pinned),
      acks: [],
      at: Date.now(),
      createdAt: Date.now(),
    }
    setLocalMessages((prev) => ({
      ...prev,
      [selectedTeam.id]: [...(prev[selectedTeam.id] || []), localMsg],
    }))
    return { ok: true, message: localMsg }
  }

  async function handleImSend(payload) {
    if (!selectedTeam || msgSending) return
    const rawText = String(payload?.text || '').trim()
    const rawAttachments = Array.isArray(payload?.attachments) ? [...payload.attachments] : []
    const mentions = Array.isArray(payload?.mentions) ? payload.mentions : []
    const command = payload?.command || null
    if (!rawText && rawAttachments.length === 0) return

    setMsgSending(true)
    try {
      let finalText = rawText
      let pinned = false
      const finalAttachments = [...rawAttachments]

      if (command?.name === 'announce') {
        pinned = true
        finalText = command.args || rawText.replace(/^\/announce\s*/i, '').trim() || rawText
      } else if (command?.name === 'assign') {
        const targetMember = mentions.find((m) => m.kind === 'member')
        const subject = (command.args || '').replace(/@[\w.\-\u4e00-\u9fa5]+/g, '').trim() || '协同指派任务'
        const taskRes = await handleCreateTask({
          subject,
          ownerId: targetMember?.id || null,
          owner: targetMember?.label || '',
        })
        const createdTask = taskRes?.task || null
        if (createdTask?.id) {
          finalAttachments.push({
            kind: 'task',
            id: createdTask.id,
            title: `${createdTask.id} ${createdTask.subject || subject}`,
            status: createdTask.status || 'pending',
          })
        }
      } else if (command?.name === 'checkpoint') {
        const cpLabel = command.args || '群聊快照'
        let cpObj = null
        if (typeof transport?.createCheckpoint === 'function' && selectedTeam.cwd) {
          try {
            const cpRes = await transport.createCheckpoint({ cwd: selectedTeam.cwd, label: cpLabel })
            cpObj = cpRes?.checkpoint || cpRes || null
          } catch { /* fallback to synthetic checkpoint card */ }
        }
        const cpId = cpObj?.id || `CP-${Date.now().toString(36).slice(-4)}`
        finalAttachments.push({
          kind: 'checkpoint',
          id: cpId,
          title: `${cpId} ${cpObj?.label || cpLabel}`,
          subtitle: cpObj?.branch || selectedTeam.cwd || '工作区快照',
        })
      }

      const memberMentions = mentions.filter((m) => m.kind === 'member')
      const hasAll = mentions.some((m) => m.kind === 'all')
      const targetId = hasAll ? 'all' : (memberMentions.length === 1 ? memberMentions[0].id : 'all')

      const res = await dispatchTeamMessage({
        targetId,
        text: finalText || '（附件消息）',
        sender: 'user',
        mentions,
        replyTo: payload?.replyTo || null,
        threadParentId: payload?.threadParentId || null,
        attachments: finalAttachments,
        pinned,
      })

      if (res?.ok !== false) {
        if (pinned) flashNote('已发送并置顶群公告')
        else if (command?.name === 'assign') flashNote('已创建任务并发送指派消息')
        else if (command?.name === 'checkpoint') flashNote('已创建快照并发送到群聊')
        else if (memberMentions.length > 0) flashNote(`已定向发送给 ${memberMentions.map((m) => m.label).join('、')}`)
        else flashNote('消息已发送')
      }
    } catch {
      flashNote('消息发送失败')
    } finally {
      setMsgSending(false)
    }
  }

  async function handleTogglePin(msg) {
    if (!selectedTeam || !msg?.id) return
    const nextPinned = !msg.pinned
    setLocalMsgPatches((prev) => ({ ...prev, [msg.id]: { ...(prev[msg.id] || {}), pinned: nextPinned } }))
    try {
      if (typeof transport?.updateTeamMessage === 'function') {
        await transport.updateTeamMessage(selectedTeam.id, msg.id, { action: nextPinned ? 'pin' : 'unpin' })
        await loadTeams()
      }
      flashNote(nextPinned ? '已置顶到群公告' : '已取消置顶')
    } catch {
      flashNote('更新置顶状态失败')
    }
  }

  async function handleToggleAck(msg, kind) {
    if (!selectedTeam || !msg?.id || !kind) return
    const existing = Array.isArray(msg.acks) ? msg.acks : []
    const hasMine = existing.some((a) => a.kind === kind && a.by === 'user')
    const nextAcks = hasMine
      ? existing.filter((a) => !(a.kind === kind && a.by === 'user'))
      : [...existing, { kind, by: 'user', at: Date.now() }]
    setLocalMsgPatches((prev) => ({ ...prev, [msg.id]: { ...(prev[msg.id] || {}), acks: nextAcks } }))
    try {
      if (typeof transport?.updateTeamMessage === 'function') {
        await transport.updateTeamMessage(selectedTeam.id, msg.id, { action: 'ack', ackKind: kind, by: 'user' })
        await loadTeams()
      }
    } catch {
      flashNote('更新确认状态失败')
    }
  }

  async function handleConvertToTask(msg) {
    if (!selectedTeam || !msg?.id) return
    const subject = String(msg.text || msg.content || '群聊转化任务').trim().slice(0, 80)
    try {
      let taskId = null
      if (typeof transport?.convertTeamMessageToTask === 'function') {
        const res = await transport.convertTeamMessageToTask(selectedTeam.id, msg.id, { subject })
        if (res?.ok === false) { flashNote(res.message || '转为任务失败'); return }
        taskId = res?.task?.id || res?.linkedTaskId || res?.id || null
        await loadTeams()
      } else {
        const res = await handleCreateTask({ subject })
        taskId = res?.task?.id || `T-${Date.now().toString(36).slice(-4)}`
        setLocalMsgPatches((prev) => ({ ...prev, [msg.id]: { ...(prev[msg.id] || {}), linkedTaskId: taskId } }))
      }
      flashNote(taskId ? `已转为任务 #${taskId}` : '已转为共享任务')
    } catch {
      flashNote('转为任务失败')
    }
  }

  async function handleForwardToTarget(target) {
    if (!selectedTeam || !forwardMsg?.id || !target) return
    const msg = forwardMsg
    setForwardMsg(null)
    try {
      if (typeof transport?.forwardTeamMessage === 'function') {
        const res = await transport.forwardTeamMessage(selectedTeam.id, msg.id, target.payload)
        if (res?.ok === false) { flashNote(res.message || '转发失败'); return }
        await loadTeams()
      } else {
        await dispatchTeamMessage({
          targetId: target.payload?.targetId || 'all',
          text: `[转发自 ${msg.sender || '成员'}] ${msg.text || ''}`,
          sender: 'user',
          attachments: Array.isArray(msg.attachments) ? msg.attachments : [],
        })
      }
      flashNote(`已转发给 ${target.label}`)
    } catch {
      flashNote('转发失败')
    }
  }

  function handleJumpToMessage(messageId) {
    if (!messageId) return
    const root = chatMainRef.current
    if (root && typeof root.querySelector === 'function') {
      const target = root.querySelector(`[data-im-msg-id="${String(messageId).replace(/"/g, '\\"')}"]`)
      if (target) {
        target.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
        target.classList?.add?.('is-flash')
        setTimeout(() => target.classList?.remove?.('is-flash'), 1600)
      }
    }
  }

  function handleQuoteMessage(msg) {
    if (!msg) return
    setReplyTo({
      messageId: msg.id,
      sender: msg.senderName || msg.sender || '成员',
      excerpt: String(msg.text || msg.content || '').slice(0, 120),
      attachmentLabel: msg.attachments?.[0]?.title || '',
    })
  }

  function handleClickReference(ref) {
    if (!ref) return
    if (ref.kind === 'task') {
      setSubTab('board')
      flashNote(`已定位到任务 #${ref.id}`)
      return
    }
    if (ref.kind === 'file') {
      setPreviewFile({ path: ref.id || ref.label, title: ref.label || ref.id })
      return
    }
    if (ref.kind === 'member') {
      appendComposerToken(`@${ref.label || ref.id}`)
    }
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

  const teamFiles = useMemo(() => collectTeamFiles(selectedTeam, panes), [selectedTeam, panes])

  const composerTasks = useMemo(
    () => (selectedTeam?.tasks ?? []).map((t) => ({ id: t.id, title: t.subject || t.title || '', status: t.status || '' })),
    [selectedTeam],
  )

  const { rootMessages, threadCounts, pinnedMessages } = useMemo(() => {
    const all = Array.isArray(selectedTeam?.messages) ? selectedTeam.messages : []
    const counts = {}
    const roots = []
    const pinned = []
    for (const m of all) {
      if (!m) continue
      if (m.threadParentId) {
        counts[m.threadParentId] = (counts[m.threadParentId] || 0) + 1
      } else {
        roots.push(m)
      }
      if (m.pinned) pinned.push(m)
    }
    return { rootMessages: roots, threadCounts: counts, pinnedMessages: pinned }
  }, [selectedTeam?.messages])

  const filteredRootMessages = useMemo(
    () => rootMessages.filter((m) => matchesMessageFilter(m, msgFilter)),
    [rootMessages, msgFilter],
  )

  const threadParentMsg = useMemo(() => {
    if (!threadParentId || !selectedTeam) return null
    return (selectedTeam.messages || []).find((m) => String(m?.id) === String(threadParentId)) || null
  }, [threadParentId, selectedTeam])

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

  const handleAttachGitDiff = useCallback(async (addAtt) => {
    if (!selectedTeam) return
    let diffText = ''
    if (typeof transport?.getGitDiff === 'function' && selectedTeam.cwd) {
      try {
        const res = await transport.getGitDiff({ cwd: selectedTeam.cwd })
        diffText = String(res?.diff || res?.patch || '')
      } catch { /* graceful fallback */ }
    }
    addAtt({
      kind: 'diff',
      id: `diff-${Date.now()}`,
      title: selectedTeam.cwd ? `${selectedTeam.cwd.split('/').pop()} Git Diff` : '当前 Git Diff',
      diff: diffText,
      preview: diffText,
    })
  }, [selectedTeam, transport])

  const fallbackSideSegmented = (
    <div className="fl-team-seg" role="tablist" aria-label="群侧栏视图">
      {SIDE_TABS.map((t) => (
        <button
          key={t.value}
          type="button"
          role="tab"
          aria-selected={sideTab === t.value}
          className={sideTab === t.value ? 'is-active' : ''}
          data-im-side-tab={t.value}
          onClick={() => setSideTab(t.value)}
        >
          {t.label}
        </button>
      ))}
    </div>
  )

  return (
    <div className="fl-team-page fl-team-c" data-fleet-view="teams" aria-label="团队协作">
      <header className="fl-team-strip fl-team-b">
        <div className="fl-team-r" style={{ minWidth: 0, flex: 1, gap: '8px' }}>
          <div className="fl-team-seg" role="tablist" aria-label="团队协作分区" style={{ flexShrink: 0 }}>
            <button
              type="button"
              role="tab"
              data-teams-mode="teams"
              aria-selected={sectionMode === 'teams'}
              className={sectionMode === 'teams' ? 'is-active' : ''}
              onClick={() => setSectionMode('teams')}
            >
              <span>编队协作</span>
            </button>
            <button
              type="button"
              role="tab"
              data-teams-mode="bots"
              aria-selected={sectionMode === 'bots'}
              className={sectionMode === 'bots' ? 'is-active' : ''}
              onClick={() => setSectionMode('bots')}
            >
              <span>外部 Bot 与通知</span>
              {externalBots.length > 0 && <span className="fl-team-tag dsh-fleet-num">{externalBots.length}</span>}
            </button>
          </div>
          {sectionMode === 'teams' && (
          <div className="fl-team-pills fl-team-r" role="tablist" aria-label="编队列表" data-team-primary-pills="true">
            {primaryTeams.map((team) => {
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
          )}

          {sectionMode === 'teams' && soloSwarmTeams.length > 0 && (
            <div className="fl-team-r" data-team-solo-picker="true" style={{ flexShrink: 0 }}>
              <span className="fl-team-d dsh-fleet-num" style={{ fontSize: '11.5px', whiteSpace: 'nowrap' }}>
                单人会话 ({soloSwarmTeams.length})
              </span>
              <AppleSelect
                value={selectedIsSolo && selectedTeam ? String(selectedTeam.id) : ''}
                placeholder={`切换单人会话 (${soloSwarmTeams.length})`}
                ariaLabel={`单人会话 (${soloSwarmTeams.length})`}
                options={soloSwarmTeams.map((t) => ({
                  value: String(t.id),
                  label: t.name || t.id,
                }))}
                onChange={(val) => {
                  if (val) {
                    setSelectedTeamId(val)
                    setConfirmDisband(false)
                  }
                }}
              />
            </div>
          )}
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

      {sectionMode === 'bots' ? (
        <div className="fl-team-main fl-team-c fl-team-g" data-teams-bots-panel="true">
          <BotsSection
            bots={externalBots}
            transport={transport}
          />
        </div>
      ) : !selectedTeam ? (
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
            <button type="button" className="dsh-fleet-ghost-btn" onClick={() => onNavigateView('live')}>返回实时运行查看单代理会话</button>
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
                  data-team-subtab={tab.id}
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

              <section className="fl-team-x" data-team-overview-composer="true">
                <ImMentionComposer
                  compact
                  value={composerText}
                  onChange={setComposerText}
                  pendingAttachments={pendingAttachments}
                  onAttachmentsChange={setPendingAttachments}
                  sending={msgSending}
                  members={selectedTeam.members}
                  bots={externalBots}
                  files={teamFiles}
                  tasks={composerTasks}
                  checkpoints={checkpoints}
                  commands={TEAM_SLASH_COMMANDS}
                  placeholder="快速向编队发指令，@成员 / @所有人 / #任务 / /assign..."
                  onAttachGitDiff={handleAttachGitDiff}
                  onSend={handleImSend}
                />
              </section>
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
            <div
              className="fl-team-x fl-team-f1"
              style={{ display: 'flex', minHeight: '460px', overflow: 'hidden' }}
              data-im-team-workbench="true"
            >
              <div
                className={`fl-im-team-split fl-team-f1${sideOpen ? '' : ' is-collapsed'}`}
                data-im-team-split="true"
              >
                <div ref={chatMainRef} className="fl-im-team-main" style={{ minHeight: 0 }}>
                  {pinnedMessages.length > 0 && (
                    <div
                      className="fl-im-pin-bar"
                      data-im-pin-bar="true"
                      style={{
                        padding: '6px 12px',
                        borderBottom: '1px solid var(--fl-edge)',
                        background: 'var(--fl-bg-sheet)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                      }}
                    >
                      <div className="fl-team-b">
                        <button
                          type="button"
                          className="dsh-fleet-ghost-btn"
                          data-im-pin-jump={pinnedMessages[0].id}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '2px 4px', minWidth: 0 }}
                          onClick={() => handleJumpToMessage(pinnedMessages[0].id)}
                        >
                          <IconPin size={12} filled />
                          <strong style={{ fontSize: '11.5px', flexShrink: 0 }}>置顶公告</strong>
                          <span className="fl-team-t fl-team-m" style={{ maxWidth: '420px' }}>
                            {pinnedMessages[0].text || pinnedMessages[0].content || '（附件公告）'}
                          </span>
                        </button>
                        {pinnedMessages.length > 1 && (
                          <button
                            type="button"
                            className="dsh-fleet-ghost-btn"
                            data-im-pin-toggle="true"
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px' }}
                            onClick={() => setPinExpanded((v) => !v)}
                          >
                            <span className="dsh-fleet-num">共 {pinnedMessages.length} 条</span>
                            {pinExpanded ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
                          </button>
                        )}
                      </div>
                      {pinExpanded && pinnedMessages.slice(1).map((pm) => (
                        <button
                          key={pm.id}
                          type="button"
                          className="dsh-fleet-ghost-btn"
                          data-im-pin-jump={pm.id}
                          style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 4px', textAlign: 'left' }}
                          onClick={() => handleJumpToMessage(pm.id)}
                        >
                          <IconPin size={11} />
                          <span className="fl-team-t fl-team-m">{pm.text || pm.content || '（附件公告）'}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  <div
                    className="fl-team-b fl-team-w"
                    style={{ padding: '7px 12px', borderBottom: '1px solid var(--fl-edge)', gap: '8px' }}
                    data-im-msg-toolbar="true"
                  >
                    <div className="fl-team-r fl-team-w" role="tablist" aria-label="消息筛选" data-im-msg-filters="true">
                      {MSG_FILTERS.map((flt) => (
                        <button
                          key={flt.id}
                          type="button"
                          role="tab"
                          aria-selected={msgFilter === flt.id}
                          className={`fl-tray-flt${msgFilter === flt.id ? ' is-active' : ''}`}
                          data-im-msg-filter={flt.id}
                          onClick={() => setMsgFilter(flt.id)}
                        >
                          {flt.label}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      className={`dsh-fleet-btn dsh-fleet-btn--sm${sideOpen ? ' is-active' : ''}`}
                      data-im-side-toggle="true"
                      aria-pressed={sideOpen}
                      onClick={() => setSideOpen((v) => !v)}
                    >
                      <IconPanelRight size={12} />
                      <span>群侧栏</span>
                    </button>
                  </div>

                  {previewFile && (
                    <div
                      className="fl-team-b"
                      data-im-file-preview-bar="true"
                      style={{
                        padding: '6px 12px',
                        borderBottom: '1px solid var(--fl-edge)',
                        background: 'var(--fl-bg-sheet)',
                      }}
                    >
                      <div className="fl-team-r" style={{ minWidth: 0 }}>
                        <DshFileTypeIcon
                          name={previewFile.path || previewFile.title || 'file'}
                          size={15}
                          fallback={<IconFile size={14} />}
                        />
                        <span className="fl-team-mono fl-team-t" style={{ fontSize: '12px' }}>
                          {previewFile.path || previewFile.title}
                        </span>
                      </div>
                      <div className="fl-team-r">
                        <button
                          type="button"
                          className="dsh-fleet-btn dsh-fleet-btn--sm"
                          onClick={() => referenceFileInComposer(previewFile)}
                        >
                          <IconAt size={11} /><span>引用到输入框</span>
                        </button>
                        <button
                          type="button"
                          className="fl-im-fbtn"
                          aria-label="关闭文件预览"
                          onClick={() => setPreviewFile(null)}
                        >
                          <IconClose size={12} />
                        </button>
                      </div>
                    </div>
                  )}

                  {forwardMsg && (
                    <div
                      className="fl-team-c"
                      data-im-forward-popover="true"
                      style={{
                        padding: '8px 12px',
                        borderBottom: '1px solid var(--fl-edge)',
                        background: 'var(--fl-bg-popover, var(--fl-bg-sheet))',
                        gap: '6px',
                      }}
                    >
                      <div className="fl-team-b">
                        <span className="fl-team-r" style={{ fontSize: '12px' }}>
                          <IconTransfer size={12} />
                          <strong>转发消息</strong>
                          <span className="fl-team-m fl-team-t" style={{ maxWidth: '300px' }}>
                            {forwardMsg.text || forwardMsg.content || ''}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="fl-im-fbtn"
                          aria-label="取消转发"
                          onClick={() => setForwardMsg(null)}
                        >
                          <IconClose size={12} />
                        </button>
                      </div>
                      <div className="fl-team-r fl-team-w">
                        {selectedTeam.members.map((m) => (
                          <button
                            key={`fw-m-${m.id}`}
                            type="button"
                            className="dsh-fleet-btn dsh-fleet-btn--sm"
                            data-im-forward-target={`member:${m.id}`}
                            onClick={() => void handleForwardToTarget({
                              label: m.name || m.id,
                              payload: { targetId: m.id, sender: 'user' },
                            })}
                          >
                            <IconAt size={11} /><span>{m.name || m.id}</span>
                          </button>
                        ))}
                        {teams.filter((t) => String(t.id) !== String(selectedTeam.id)).map((t) => (
                          <button
                            key={`fw-t-${t.id}`}
                            type="button"
                            className="dsh-fleet-btn dsh-fleet-btn--sm"
                            data-im-forward-target={`team:${t.id}`}
                            onClick={() => void handleForwardToTarget({
                              label: t.name || t.id,
                              payload: { targetTeamId: t.id, sender: 'user' },
                            })}
                          >
                            <IconNetwork size={11} /><span>编队：{t.name || t.id}</span>
                          </button>
                        ))}
                        {externalBots.map((b) => (
                          <button
                            key={`fw-b-${b.id}`}
                            type="button"
                            className="dsh-fleet-btn dsh-fleet-btn--sm"
                            data-im-forward-target={`bot:${b.id}`}
                            onClick={() => void handleForwardToTarget({
                              label: `Bot ${b.name || b.id}`,
                              payload: { botId: b.id, sender: 'user' },
                            })}
                          >
                            <IconWebhook size={11} /><span>Bot：{b.name || b.id}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <ImMessageFeed
                    messages={filteredRootMessages}
                    currentUser="user"
                    members={selectedTeam.members}
                    bots={externalBots}
                    threadCounts={threadCounts}
                    emptyText={msgFilter === 'all' ? '尚未发送编队消息。输入 @ 提及成员/Bot/文件，或 # 关联任务开始协同。' : '当前筛选条件下暂无消息'}
                    onQuote={handleQuoteMessage}
                    onOpenThread={(msg) => setThreadParentId(msg?.id || null)}
                    onConvertToTask={(msg) => void handleConvertToTask(msg)}
                    onForward={(msg) => setForwardMsg(msg)}
                    onTogglePin={(msg) => void handleTogglePin(msg)}
                    onToggleAck={(msg, kind) => void handleToggleAck(msg, kind)}
                    onOpenTask={(taskId) => {
                      setSubTab('board')
                      flashNote(`已定位到任务 #${taskId}`)
                    }}
                    onPreviewFile={(att) => setPreviewFile(att)}
                    onReferenceFile={referenceFileInComposer}
                    onClickReference={handleClickReference}
                  />

                  <ImMentionComposer
                    value={composerText}
                    onChange={setComposerText}
                    pendingAttachments={pendingAttachments}
                    onAttachmentsChange={setPendingAttachments}
                    replyTo={replyTo}
                    onClearReply={() => setReplyTo(null)}
                    sending={msgSending}
                    members={selectedTeam.members}
                    bots={externalBots}
                    files={teamFiles}
                    tasks={composerTasks}
                    checkpoints={checkpoints}
                    commands={TEAM_SLASH_COMMANDS}
                    onAttachGitDiff={handleAttachGitDiff}
                    onSend={handleImSend}
                  />
                </div>

                {sideOpen && (
                  <aside
                    className="fl-im-team-side fl-team-c"
                    data-im-team-side="true"
                    aria-label="群上下文侧栏"
                    style={{
                      borderLeft: '1px solid var(--fl-edge)',
                      background: 'var(--fl-bg-sheet)',
                      minHeight: 0,
                      overflow: 'hidden',
                    }}
                  >
                    <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--fl-edge)' }}>
                      <DshSegmentedControl
                        size="sm"
                        value={sideTab}
                        options={SIDE_TABS}
                        onChange={(next) => setSideTab(next || 'members')}
                        fallback={fallbackSideSegmented}
                      />
                    </div>

                    <div
                      className="fl-team-c"
                      style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '8px 10px', gap: '6px' }}
                    >
                      {sideTab === 'members' && (
                        selectedTeam.members.length === 0 ? (
                          <div className="fl-team-d fl-team-e">暂无成员</div>
                        ) : selectedTeam.members.map((member) => {
                          const rt = runtimeMeta(member)
                          return (
                            <div
                              key={member.id || member.paneId}
                              className="fl-team-x fl-team-c"
                              data-im-side-member={member.id || member.name}
                              style={{ padding: '7px 9px', gap: '6px' }}
                            >
                              <div className="fl-team-r">
                                <span className={`dsh-fleet-dot dsh-fleet-dot--${dotTone(member.status)}`} />
                                <strong className="fl-team-t" style={{ fontSize: '12px', flex: 1 }}>
                                  {member.name || member.id}
                                </strong>
                                <span className={`fl-team-tag ${rt.tone}`}>{rt.label}</span>
                              </div>
                              <div className="fl-team-r">
                                <button
                                  type="button"
                                  className="dsh-fleet-btn dsh-fleet-btn--sm"
                                  data-im-side-mention={member.id || member.name}
                                  onClick={() => appendComposerToken(`@${member.name || member.id}`)}
                                >
                                  <IconAt size={11} /><span>@TA</span>
                                </button>
                                <button
                                  type="button"
                                  className="dsh-fleet-btn dsh-fleet-btn--sm"
                                  onClick={() => handleOpenChat(member)}
                                >
                                  <IconExternal size={11} /><span>对话</span>
                                </button>
                              </div>
                            </div>
                          )
                        })
                      )}

                      {sideTab === 'files' && (
                        teamFiles.length === 0 ? (
                          <div className="fl-team-d fl-team-e">暂无群文件，发送带文件附件的消息或配置任务写入范围后将自动汇总</div>
                        ) : teamFiles.map((f) => (
                          <div
                            key={f.path}
                            className="fl-team-x fl-team-c"
                            data-im-side-file={f.path}
                            style={{ padding: '7px 9px', gap: '5px' }}
                          >
                            <div className="fl-team-r">
                              <DshFileTypeIcon
                                name={f.path}
                                size={16}
                                fallback={<IconFile size={14} />}
                              />
                              <div className="fl-team-c" style={{ flex: 1, gap: '1px' }}>
                                <strong className="fl-team-t" style={{ fontSize: '12px' }} title={f.path}>
                                  {f.name}
                                </strong>
                                <span className="fl-team-d fl-team-t" title={f.path}>
                                  {f.subtitle || f.path}
                                </span>
                              </div>
                            </div>
                            <div className="fl-team-r">
                              <button
                                type="button"
                                className="dsh-fleet-btn dsh-fleet-btn--sm"
                                data-im-side-ref-file={f.path}
                                onClick={() => referenceFileInComposer(f)}
                              >
                                <IconAt size={11} /><span>引用到输入框</span>
                              </button>
                            </div>
                          </div>
                        ))
                      )}

                      {sideTab === 'tasks' && (
                        selectedTeam.tasks.length === 0 ? (
                          <div className="fl-team-d fl-team-e">暂无共享任务</div>
                        ) : selectedTeam.tasks.map((task) => {
                          const st = taskStatusMeta(task.status)
                          return (
                            <div
                              key={task.id}
                              className="fl-team-x fl-team-c"
                              data-im-side-task={task.id}
                              style={{ padding: '7px 9px', gap: '5px' }}
                            >
                              <div className="fl-team-b">
                                <span className="fl-team-mono fl-team-d">#{task.id}</span>
                                <span className={`fl-team-tag ${st.tone}`}>{st.label}</span>
                              </div>
                              <div className="fl-team-t" style={{ fontSize: '12px', fontWeight: 500 }} title={task.subject || task.title}>
                                {task.subject || task.title || '未命名任务'}
                              </div>
                              <div className="fl-team-r">
                                <button
                                  type="button"
                                  className="dsh-fleet-btn dsh-fleet-btn--sm"
                                  data-im-side-ref-task={task.id}
                                  onClick={() => referenceTaskInComposer(task)}
                                >
                                  <IconCheckCircle size={11} /><span>#引用</span>
                                </button>
                                <button
                                  type="button"
                                  className="dsh-fleet-btn dsh-fleet-btn--sm"
                                  onClick={() => setSubTab('board')}
                                >
                                  <span>共享任务板</span>
                                </button>
                              </div>
                            </div>
                          )
                        })
                      )}
                    </div>
                  </aside>
                )}
              </div>

              <ImThreadDrawer
                open={Boolean(threadParentMsg)}
                parentMessage={threadParentMsg}
                replies={selectedTeam.messages}
                currentUser="user"
                members={selectedTeam.members}
                bots={externalBots}
                files={teamFiles}
                tasks={composerTasks}
                checkpoints={checkpoints}
                commands={TEAM_SLASH_COMMANDS}
                sending={msgSending}
                onClose={() => setThreadParentId(null)}
                onSendReply={handleImSend}
                onToggleAck={(msg, kind) => void handleToggleAck(msg, kind)}
                onConvertToTask={(msg) => void handleConvertToTask(msg)}
                onForward={(msg) => setForwardMsg(msg)}
                onTogglePin={(msg) => void handleTogglePin(msg)}
                onPreviewFile={(att) => setPreviewFile(att)}
                onReferenceFile={referenceFileInComposer}
                onOpenTask={(taskId) => {
                  setSubTab('board')
                  flashNote(`已定位到任务 #${taskId}`)
                }}
                onClickReference={handleClickReference}
              />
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
