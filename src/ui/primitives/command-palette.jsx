/**
 * V14 Global Command Palette V2 (`⌘K` / `Ctrl+K`):
 * Portal modal with 100% opaque solid Apple Light & Quartz Dark surfaces
 * (zero blur filters, zero native dropdowns, zero UI emoji, zero legacy host tokens).
 *
 * Multi-category fuzzy search across:
 *  1. Active & Synced Sessions / Workspaces (title, branch, worktree, agentKind, workspaceLabel, status)
 *  2. Monitor 4 Perspectives (总览 / 性能与缓存 / 成本与效能 / 交付与追踪)
 *  3. Quick Operations (审批中心, 跳转待审批, 立即同步 DSH 工作区, 清空运行缓存, 引擎与同步中心, 新建 ACP/Herdr 会话)
 *  4. Views, Worktrees & Remote SSH Machines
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
  IconCacheHit,
  IconClose,
  IconCoins,
  IconCommand,
  IconCpu,
  IconFolder,
  IconGauge,
  IconGitBranch,
  IconLayout,
  IconRefresh,
  IconServer,
  IconShield,
  IconSliders,
  IconSync,
  IconTerminal,
  IconWaterfall,
  IconWorkflow,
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

const STATUS_SEARCH_LABELS = {
  working: 'working running active 运行中 活跃 执行中',
  blocked: 'blocked approval pending waiting 待审批 阻塞 审批 等待确认',
  done: 'done completed finished 已完成 完成',
  stalled: 'stalled stuck slow 停滞 卡住',
  idle: 'idle ready 空闲 待命',
  offline: 'offline disconnected 离线 断开',
  unknown: 'unknown 未知',
}

export const MONITOR_PERSPECTIVES = Object.freeze([
  Object.freeze({
    id: 'monitor:overview',
    perspective: 'overview',
    title: '监控 · 总览',
    subtitle: '舰队 KPI、活跃泳道、主机健康与实时事件流',
    keywords: 'monitor overview summary kpi swimlane events 监控 总览 大盘 泳道 概览',
    iconKind: 'gauge',
  }),
  Object.freeze({
    id: 'monitor:perf',
    perspective: 'perf',
    title: '监控 · 性能与缓存',
    subtitle: 'CacheHub 命中率、P50/P90/P99 延迟带与调度并发饱和度',
    keywords: 'monitor perf performance cache latency p50 p90 p99 slo scheduler 监控 性能 缓存 延迟 吞吐',
    iconKind: 'cpu',
  }),
  Object.freeze({
    id: 'monitor:finops',
    perspective: 'finops',
    title: '监控 · 成本与效能',
    subtitle: 'Token 瀑布成本、缓存节流收益、Provider 基准与上下文压力',
    keywords: 'monitor finops cost tokens savings benchmark context 监控 成本 效能 费用 基准 令牌',
    iconKind: 'coins',
  }),
  Object.freeze({
    id: 'monitor:delivery',
    perspective: 'delivery',
    title: '监控 · 交付与追踪',
    subtitle: '24h 活跃热力图、Worktree 代码改动、Turn Trace 瀑布与可靠性漏斗',
    keywords: 'monitor delivery trace waterfall churn heatmap funnel 24h 监控 交付 追踪 瀑布 代码 热力图 漏斗',
    iconKind: 'waterfall',
  }),
])

const CATEGORY_TABS = Object.freeze([
  Object.freeze({ key: 'all', label: '全部' }),
  Object.freeze({ key: 'agents', label: '会话' }),
  Object.freeze({ key: 'monitor', label: '监控视角' }),
  Object.freeze({ key: 'actions', label: '快捷操作' }),
])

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

function entryMetadataText(entry) {
  const statusKey = entry?.status || entry?.pane?.status || ''
  return [
    entry?.branch,
    entry?.worktree,
    entry?.agentKind,
    entry?.workspaceLabel,
    entry?.engine,
    entry?.machine,
    entry?.perspective,
    statusKey,
    STATUS_SEARCH_LABELS[statusKey] || '',
    entry?.pane?.branch,
    entry?.pane?.worktree,
    entry?.pane?.agent?.kind,
    entry?.pane?.agent?.display,
    entry?.pane?.workspaceLabel,
    entry?.pane?.cwd,
    entry?.worktree?.branch,
    entry?.worktree?.name,
    entry?.worktree?.path,
    entry?.id,
  ].filter((part) => typeof part === 'string' && part !== '').join(' ')
}

function entryFullHaystack(entry) {
  return [
    entry?.title,
    entry?.subtitle,
    entry?.keywords,
    entry?.groupLabel,
    entry?.shortcut,
    entryMetadataText(entry),
  ].filter((part) => typeof part === 'string' && part !== '').join(' ')
}

/**
 * Pure deterministic ranking helper for Command Palette V2 entries.
 * Preserves input order when query is empty; ranks by title/metadata/full-text fuzzy score
 * with stable tie-breaking when query is non-empty.
 */
export function rankPaletteEntries(entries, query = '') {
  if (!Array.isArray(entries) || entries.length === 0) return []
  const valid = entries.filter((item) => item && typeof item === 'object')
  const q = String(query || '').trim()
  if (!q) return valid.slice()

  const qLower = q.toLowerCase()
  const scored = []

  for (let idx = 0; idx < valid.length; idx += 1) {
    const entry = valid[idx]
    const fullText = entryFullHaystack(entry)
    const fullScore = fuzzyScore(fullText, q)
    if (fullScore <= 0) continue

    const title = String(entry.title || '')
    const titleLower = title.toLowerCase()
    const titleScore = fuzzyScore(title, q)
    const metaScore = fuzzyScore(entryMetadataText(entry), q)

    let total = fullScore
    if (titleScore > 0) total += titleScore * 2
    if (titleLower === qLower) total += 240
    else if (titleLower.startsWith(qLower)) total += 80
    if (metaScore > 0) total += Math.round(metaScore * 1.35)

    scored.push({
      entry,
      score: total,
      priority: finite(entry.priority) ? entry.priority : 0,
      idx,
    })
  }

  scored.sort((a, b) => (b.score - a.score) || (b.priority - a.priority) || (a.idx - b.idx))
  return scored.map((row) => row.entry)
}

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

function normalizeSyncedStatus(status) {
  const raw = String(status || '').trim().toLowerCase()
  if (raw === 'working' || raw === 'running' || raw === 'active') return 'working'
  if (raw === 'blocked' || raw === 'pending' || raw === 'approval') return 'blocked'
  if (raw === 'done' || raw === 'completed' || raw === 'finished') return 'done'
  if (raw === 'stalled') return 'stalled'
  if (raw === 'offline' || raw === 'disconnected') return 'offline'
  return 'idle'
}

/**
 * Pure builder producing grouped palette entries across:
 * Active & Synced Sessions, Monitor 4 Perspectives, Quick Operations,
 * Workspaces, Views, Worktrees, and Remote Machines.
 */
export function buildPaletteItems({
  panes = [],
  syncedSessions = [],
  workspaces = [],
  machines = [],
  worktrees = [],
  pendingApprovals = 0,
  now = Date.now(),
} = {}) {
  const safePanes = Array.isArray(panes) ? panes.filter(Boolean) : []
  const safeSynced = Array.isArray(syncedSessions) ? syncedSessions.filter(Boolean) : []
  const safeWorkspaces = Array.isArray(workspaces) ? workspaces.filter(Boolean) : []
  const safeMachines = Array.isArray(machines) ? machines.filter(Boolean) : []
  const safeWorktrees = Array.isArray(worktrees) ? worktrees.filter(Boolean) : []

  const blockedPanes = safePanes.filter((p) => p.agent !== null && p.status === 'blocked').length
  const blockedCount = Math.max(blockedPanes, finite(pendingApprovals) && pendingApprovals > 0 ? Math.floor(pendingApprovals) : 0)

  const monitorItems = MONITOR_PERSPECTIVES.map((item) => ({
    id: item.id,
    group: 'monitor',
    groupLabel: '监控视角',
    title: item.title,
    subtitle: item.subtitle,
    keywords: item.keywords,
    iconKind: item.iconKind,
    perspective: item.perspective,
    viewKey: 'monitor',
    actionType: 'monitor-perspective',
  }))

  const actions = [
    {
      id: 'act:open-approvals',
      group: 'actions',
      groupLabel: '快捷操作',
      title: '打开审批中心 (⌘⇧A)',
      subtitle: blockedCount > 0
        ? `集中批复待审批的 Agent 权限与确认请求（当前 ${blockedCount} 项）`
        : '集中查看并管理所有 Agent 审批与权限请求',
      keywords: 'approval inbox center permissions blocked shield cmd+shift+a 审批 审批中心 权限 确认',
      shortcut: '⌘⇧A',
      badge: blockedCount > 0 ? String(blockedCount) : null,
      iconKind: 'shield',
      actionType: 'open-approvals',
    },
    {
      id: 'act:next-blocked',
      group: 'actions',
      groupLabel: '快捷操作',
      title: '跳转下一个待审批',
      subtitle: blockedCount > 0
        ? `优先定位阻塞中的审批请求（剩余 ${blockedCount} 项待处理）`
        : '优先定位阻塞中的审批或确认请求',
      keywords: 'blocked approval next jump 审批 阻塞 跳转 待审批',
      badge: blockedCount > 0 ? String(blockedCount) : null,
      iconKind: 'alert',
      actionType: 'jump-blocked',
    },
    {
      id: 'act:sync-workspaces',
      group: 'actions',
      groupLabel: '快捷操作',
      title: '立即同步 DSH 工作区',
      subtitle: '立即对齐 Herdr / ACP 会话与 DSH 侧栏工作区绑定',
      keywords: 'sync workspace dsh reconcile bridge 立即同步 同步 工作区 对齐',
      iconKind: 'sync',
      actionType: 'sync-workspaces',
    },
    {
      id: 'act:clear-cache',
      group: 'actions',
      groupLabel: '快捷操作',
      title: '清空运行缓存',
      subtitle: '清空 CacheHub 缓存并强制刷新 Git / 遥测 / 会话快照',
      keywords: 'cache clear flush invalidate cachehub reset 缓存 清空 清理 运行缓存',
      iconKind: 'cache-hit',
      actionType: 'clear-cache',
    },
    {
      id: 'act:open-connections',
      group: 'actions',
      groupLabel: '快捷操作',
      title: '打开引擎与同步中心',
      subtitle: '管理本机 Herdr、ACP 引擎、SSH 远程主机与工作区同步',
      keywords: 'connections engine sync acp ssh remote bots 引擎 同步中心 连接 主机',
      iconKind: 'server',
      actionType: 'open-connections',
      viewKey: 'connections',
    },
    {
      id: 'act:spawn',
      group: 'actions',
      groupLabel: '快捷操作',
      title: '新建 ACP / Herdr 会话',
      subtitle: '在指定仓库或隔离 Worktree 启动新的 ACP 或 Herdr 编码 Agent',
      keywords: 'spawn new session acp herdr agent worktree 新建 会话 派活 启动',
      iconKind: 'terminal',
      actionType: 'spawn',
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
      title: '监控大盘 (Monitor)',
      subtitle: '4 大视角监控概览、分引擎筛选、跨代理轨迹与长连接健康',
      keywords: 'monitor charts telemetry sankey radar 监控 大盘 图表',
      iconKind: 'gauge',
      actionType: 'view',
      viewKey: 'monitor',
    },
    {
      id: 'view:topology',
      group: 'views',
      groupLabel: '视图切换',
      title: '拓扑结构 (Topology)',
      subtitle: '2D 语义画布 · 编队委派树 · Worktree 树 · 主机层级树',
      keywords: 'topology graph worktree teams delegation hierarchy 拓扑 结构 编队',
      iconKind: 'layout',
      actionType: 'view',
      viewKey: 'topology',
    },
    {
      id: 'view:teams',
      group: 'views',
      groupLabel: '视图切换',
      title: '编队管理 (Teams)',
      subtitle: '跨引擎 Agent 编队、共享任务板、写冲突检测与多代理轨迹瀑布',
      keywords: 'teams squad swarm tasks orchestration 编队 团队 协作 任务板',
      iconKind: 'workflow',
      actionType: 'view',
      viewKey: 'teams',
    },
    {
      id: 'view:connections',
      group: 'views',
      groupLabel: '视图切换',
      title: '连接管理 (Connections)',
      subtitle: '本机 Herdr、ACP 引擎、SSH 远程主机诊断、外部 Bots 与 Git/CLI 状态',
      keywords: 'connections ssh machines remote bots git cli acp 连接 主机 远程',
      iconKind: 'server',
      actionType: 'view',
      viewKey: 'connections',
    },
  ]

  const seenSessionIds = new Set()
  const agentItems = safePanes.map((pane) => {
    seenSessionIds.add(String(pane.id))
    const title = paneDisplayTitle(pane)
    const brief = paneWorkBrief(pane)
    const machine = paneMachineKey(pane)
    const isRemote = Boolean(pane.isRemote || machine !== 'local')
    const status = paneEffectiveStatus(pane, now)
    const agentKind = pane.agent?.kind || null
    const worktree = pane.worktree || (typeof pane.cwd === 'string' && pane.cwd.match(/\.worktrees\/([^/]+)/)?.[1]) || null
    const branch = pane.branch || worktree || null
    const workspaceLabel = pane.workspaceLabel || null
    const elapsed = finite(pane.stateSince) ? formatElapsed(Math.max(0, now - pane.stateSince)) : '—'
    const metaBits = [
      isRemote ? machine : null,
      branch,
      workspaceLabel,
    ].filter(Boolean)

    return {
      id: `pane:${pane.id}`,
      group: 'agents',
      groupLabel: '活跃与同步会话',
      title,
      subtitle: brief || metaBits.join(' · ') || pane.cwd || pane.id,
      keywords: [
        title,
        brief,
        branch,
        worktree,
        pane.cwd,
        workspaceLabel,
        pane.tabLabel,
        agentKind,
        pane.agent?.display,
        status,
        STATUS_SEARCH_LABELS[status] || '',
        machine,
        pane.id,
      ].filter(Boolean).join(' '),
      pane,
      agentKind,
      workspaceLabel,
      worktree,
      status,
      elapsed,
      isRemote,
      machine,
      branch,
      actionType: 'select-pane',
    }
  })

  for (const session of safeSynced) {
    const sid = String(session.paneId || session.sessionId || session.id || '')
    if (!sid || seenSessionIds.has(sid)) continue
    seenSessionIds.add(sid)
    const title = session.title || session.sessionTitle || session.name || sid
    const agentKind = session.agentKind || session.agent?.kind || null
    const status = normalizeSyncedStatus(session.status)
    const branch = session.branch || null
    const worktree = session.worktree || null
    const workspaceLabel = session.workspaceLabel || session.workspaceName || session.repo || null
    const engine = session.engine || 'acp'
    const metaBits = [
      engine ? String(engine).toUpperCase() : null,
      workspaceLabel,
      branch || worktree,
    ].filter(Boolean)

    agentItems.push({
      id: `session:${sid}`,
      group: 'agents',
      groupLabel: '活跃与同步会话',
      title,
      subtitle: session.summary || metaBits.join(' · ') || session.cwd || sid,
      keywords: [
        title,
        session.summary,
        branch,
        worktree,
        session.cwd,
        workspaceLabel,
        agentKind,
        engine,
        status,
        STATUS_SEARCH_LABELS[status] || '',
        'synced session 同步 会话',
        sid,
      ].filter(Boolean).join(' '),
      session,
      sessionId: sid,
      agentKind,
      workspaceLabel,
      worktree,
      branch: branch || worktree,
      engine,
      status,
      synced: true,
      elapsed: finite(session.updatedAt) ? formatElapsed(Math.max(0, now - session.updatedAt)) : null,
      actionType: 'select-session',
    })
  }

  // Explicit workspaces (if supplied)
  const wsSeen = new Set()
  const workspaceItems = []
  for (const ws of safeWorkspaces) {
    const key = String(ws.id || ws.path || ws.workspaceLabel || ws.label || ws.name || '')
    if (!key || wsSeen.has(key)) continue
    wsSeen.add(key)
    const title = ws.workspaceLabel || ws.label || ws.name || key
    const branch = ws.branch || null
    const worktree = ws.worktree || null
    const agentKind = ws.agentKind || null
    const status = ws.status ? normalizeSyncedStatus(ws.status) : null
    const resident = safePanes.find((p) => (
      (ws.id && p.workspaceId === ws.id)
      || (ws.path && p.cwd && p.cwd.startsWith(ws.path))
    ))
    workspaceItems.push({
      id: `ws:${key}`,
      group: 'workspaces',
      groupLabel: '同步工作区',
      title,
      subtitle: [branch, ws.path || ws.cwd, ws.summary].filter(Boolean).join(' · '),
      keywords: [
        title,
        branch,
        worktree,
        agentKind,
        status,
        status ? STATUS_SEARCH_LABELS[status] : '',
        ws.path,
        ws.cwd,
        'workspace sync 工作区',
      ].filter(Boolean).join(' '),
      workspace: ws,
      workspaceLabel: title,
      branch,
      worktree,
      agentKind,
      status,
      residentPaneId: resident?.id || ws.paneId || null,
      iconKind: 'folder',
      actionType: 'workspace',
    })
  }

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
      branch: wt.branch || wt.name || null,
      workspaceLabel: wt.repo || null,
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
      branch: pane.branch || wtName,
      workspaceLabel: pane.workspaceLabel || null,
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
      { key: 'agents', label: '活跃与同步会话', items: agentItems },
      { key: 'monitor', label: '监控视角', items: monitorItems },
      { key: 'actions', label: '快捷操作', items: actions },
      { key: 'workspaces', label: '同步工作区', items: workspaceItems },
      { key: 'views', label: '视图切换', items: views },
      { key: 'worktrees', label: 'Worktree 工作树', items: wtItems },
      { key: 'machines', label: '远程主机 (SSH)', items: machineItems },
    ].filter((g) => g.items.length > 0),
  }
}

function PaletteItemIcon({ item }) {
  if (item.pane) {
    if (item.pane.agent === null) return <IconTerminal size={14} style={{ color: 'var(--fl-text-3, var(--fleet-text-3))' }} />
    return (
      <AgentGlyph
        kind={item.pane.agent?.kind}
        isBot={isBotPane(item.pane)}
        isRemote={item.isRemote}
        size={15}
      />
    )
  }
  if (item.synced && item.agentKind) {
    return <AgentGlyph kind={item.agentKind} size={15} />
  }
  switch (item.iconKind) {
    case 'gauge':
      return <IconGauge size={14} style={{ color: 'var(--fleet-c-blue, #007aff)' }} />
    case 'cpu':
      return <IconCpu size={14} style={{ color: 'var(--fleet-c-teal, #0891b2)' }} />
    case 'coins':
      return <IconCoins size={14} style={{ color: 'var(--fleet-c-amber, #ff9500)' }} />
    case 'waterfall':
      return <IconWaterfall size={14} style={{ color: 'var(--fleet-c-teal, #00a3bf)' }} />
    case 'shield':
      return <IconShield size={14} style={{ color: 'var(--fleet-c-blocked, #ff9500)' }} />
    case 'sync':
      return <IconSync size={14} style={{ color: 'var(--fleet-c-emerald, #28a745)' }} />
    case 'cache-hit':
      return <IconCacheHit size={14} style={{ color: 'var(--fleet-c-teal, #00a3bf)' }} />
    case 'alert':
      return <IconAlert size={14} style={{ color: 'var(--fleet-c-blocked, #ff9500)' }} />
    case 'sliders':
      return <IconSliders size={14} style={{ color: 'var(--fl-accent, var(--fleet-accent))' }} />
    case 'refresh':
      return <IconRefresh size={14} style={{ color: 'var(--fl-text-2, var(--fleet-text-2))' }} />
    case 'layout':
      return <IconLayout size={14} style={{ color: 'var(--fl-text-2, var(--fleet-text-2))' }} />
    case 'terminal':
      return <IconTerminal size={14} style={{ color: 'var(--fl-accent, var(--fleet-accent))' }} />
    case 'folder':
      return <IconFolder size={14} style={{ color: 'var(--fl-tone-worktree, var(--fleet-c-teal, #30b0c7))' }} />
    case 'workflow':
      return <IconWorkflow size={14} style={{ color: 'var(--fl-accent, var(--fleet-accent))' }} />
    case 'worktree':
      return <IconWorktree size={14} style={{ color: 'var(--fl-tone-worktree, #0891b2)' }} />
    case 'server':
      return <IconServer size={14} style={{ color: 'var(--fl-accent, var(--fleet-accent))' }} />
    default:
      return <IconActivity size={14} style={{ color: 'var(--fl-text-2, var(--fleet-text-2))' }} />
  }
}

export function FleetCommandPalette({
  open = false,
  onClose,
  panes = [],
  syncedSessions = [],
  workspaces = [],
  machines = [],
  worktrees = [],
  pendingApprovals = 0,
  now = Date.now(),
  onSelectPane,
  onOpenNativeChat = null,
  onSwitchView,
  onSelectMonitorPerspective = null,
  onOpenApprovals = null,
  onOpenApprovalInbox = null,
  onSyncWorkspaces = null,
  onClearCache = null,
  onOpenConnections = null,
  onNewSession = null,
  onOpenSsh,
  onOpenSpawn,
  onJumpNextBlocked,
  onRenameCurrentPane = null,
  onToggleRosterMode = null,
  onRunAction,
}) {
  const [query, setQuery] = useState('')
  const [activeCategory, setActiveCategory] = useState('all')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const itemRefs = useRef(new Map())

  const catalog = useMemo(
    () => buildPaletteItems({ panes, syncedSessions, workspaces, machines, worktrees, pendingApprovals, now }),
    [panes, syncedSessions, workspaces, machines, worktrees, pendingApprovals, now],
  )

  const filtered = useMemo(() => {
    const q = query.trim()
    const groups = []
    const flat = []

    for (const grp of catalog.groups) {
      if (activeCategory !== 'all' && grp.key !== activeCategory) {
        if (!(activeCategory === 'agents' && grp.key === 'workspaces')) continue
      }
      const items = rankPaletteEntries(grp.items, q)
      if (items.length > 0) {
        const startIdx = flat.length
        groups.push({ key: grp.key, label: grp.label, items, startIdx })
        for (const it of items) flat.push(it)
      }
    }
    return { groups, flat }
  }, [catalog, query, activeCategory])

  useEffect(() => {
    if (!open) return undefined
    setQuery('')
    setActiveCategory('all')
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
        if (typeof onOpenNativeChat === 'function') onOpenNativeChat(item.pane)
        else onSelectPane?.(item.pane.id)
        break
      case 'select-session':
        if (typeof onOpenNativeChat === 'function') onOpenNativeChat(item.session || item.sessionId)
        else if (item.session?.paneId) onSelectPane?.(item.session.paneId)
        else if (typeof onRunAction === 'function') onRunAction('select-session', item.session || item)
        else if (item.sessionId) onSelectPane?.(item.sessionId)
        break
      case 'monitor-perspective':
        if (typeof onSelectMonitorPerspective === 'function') {
          onSelectMonitorPerspective(item.perspective)
        }
        onSwitchView?.('monitor', item.perspective)
        if (typeof onSelectMonitorPerspective !== 'function' && typeof onSwitchView !== 'function') {
          onRunAction?.('monitor-perspective', item)
        }
        break
      case 'open-approvals': {
        const openApprovalsHandler = typeof onOpenApprovals === 'function'
          ? onOpenApprovals
          : (typeof onOpenApprovalInbox === 'function' ? onOpenApprovalInbox : null)
        if (openApprovalsHandler) openApprovalsHandler()
        else if (typeof onRunAction === 'function') onRunAction('open-approvals', item)
        else onJumpNextBlocked?.()
        break
      }
      case 'sync-workspaces':
        if (typeof onSyncWorkspaces === 'function') onSyncWorkspaces()
        else onRunAction?.('sync-workspaces', item)
        break
      case 'clear-cache':
        if (typeof onClearCache === 'function') onClearCache()
        else onRunAction?.('clear-cache', item)
        break
      case 'open-connections':
        if (typeof onOpenConnections === 'function') onOpenConnections()
        else if (typeof onSwitchView === 'function') onSwitchView('connections')
        else onRunAction?.('open-connections', item)
        break
      case 'view':
        onSwitchView?.(item.viewKey)
        break
      case 'ssh':
        onOpenSsh?.(item.machine)
        break
      case 'spawn':
        if (typeof onNewSession === 'function') onNewSession()
        else onOpenSpawn?.()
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
      case 'workspace':
        if (item.residentPaneId) onSelectPane?.(item.residentPaneId)
        else if (onOpenSpawn) onOpenSpawn({ cwd: item.workspace?.path || item.workspace?.cwd, branch: item.branch })
        else onRunAction?.('open-workspace', item.workspace)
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
  }, [
    onClose,
    onSelectPane,
    onOpenNativeChat,
    onSwitchView,
    onSelectMonitorPerspective,
    onOpenApprovals,
    onOpenApprovalInbox,
    onSyncWorkspaces,
    onClearCache,
    onOpenConnections,
    onNewSession,
    onOpenSsh,
    onOpenSpawn,
    onJumpNextBlocked,
    onRenameCurrentPane,
    onToggleRosterMode,
    onRunAction,
  ])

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

  const surfaceBg = 'var(--fl-bg-popover-solid, var(--fleet-menu-bg, #ffffff))'
  const elevBg = 'var(--fl-bg-sheet-solid, var(--fleet-bg-elev, #f8f9fb))'
  const borderSubtle = 'var(--fl-edge, var(--fleet-border, rgba(15, 23, 42, 0.08)))'
  const borderStrong = 'var(--fl-edge-strong, var(--fleet-border-strong, rgba(15, 23, 42, 0.15)))'
  const textPrimary = 'var(--fl-text-1, var(--fleet-text, #1d1d1f))'
  const textSecondary = 'var(--fl-text-2, var(--fleet-text-2, #515154))'
  const textTertiary = 'var(--fl-text-3, var(--fleet-text-3, #86868b))'
  const accentColor = 'var(--fl-accent, var(--fleet-accent, #007aff))'
  const activeItemBg = `color-mix(in srgb, ${accentColor} 12%, ${surfaceBg})`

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
        background: 'rgba(15, 23, 42, 0.42)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: '10vh 16px 24px',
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
          maxWidth: 612,
          maxHeight: '72vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 12,
          border: `1px solid ${borderStrong}`,
          background: surfaceBg,
          color: textPrimary,
          boxShadow: '0 22px 54px rgba(0, 0, 0, 0.28)',
          overflow: 'hidden',
        }}
      >
        {/* Top Search Bar */}
        <div
          className="dsh-fleet-palette-search-wrap"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 13px',
            borderBottom: `1px solid ${borderSubtle}`,
            background: surfaceBg,
            flexShrink: 0,
          }}
        >
          <IconCommand size={15} style={{ color: textTertiary, flexShrink: 0 }} />
          <input
            ref={inputRef}
            type="text"
            className="dsh-fleet-palette-input"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIndex(0)
            }}
            placeholder="搜索会话、分支、Worktree、监控视角、审批中心或快捷操作…"
            aria-label="搜索命令与会话"
            style={{
              flex: '1 1 auto',
              minWidth: 0,
              border: 'none',
              outline: 'none',
              background: 'transparent',
              color: textPrimary,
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
              border: `1px solid ${borderSubtle}`,
              background: elevBg,
              color: textTertiary,
              fontSize: 10.5,
              fontFamily: 'var(--fleet-mono)',
            }}
          >
            ⌘K
          </kbd>
        </div>

        {/* Category Filter Strip */}
        <div
          className="dsh-fleet-palette-categories"
          role="tablist"
          aria-label="命令分类筛选"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            padding: '6px 12px',
            borderBottom: `1px solid ${borderSubtle}`,
            background: elevBg,
            flexShrink: 0,
          }}
        >
          {CATEGORY_TABS.map((tab) => {
            const selected = activeCategory === tab.key
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => {
                  setActiveCategory(tab.key)
                  setActiveIndex(0)
                  inputRef.current?.focus()
                }}
                style={{
                  padding: '3px 9px',
                  borderRadius: 6,
                  border: `1px solid ${selected ? accentColor : borderSubtle}`,
                  background: selected ? activeItemBg : surfaceBg,
                  color: selected ? accentColor : textSecondary,
                  fontSize: 11.5,
                  fontWeight: selected ? 600 : 500,
                  cursor: 'pointer',
                  lineHeight: 1.35,
                }}
              >
                {tab.label}
              </button>
            )
          })}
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
            background: surfaceBg,
          }}
        >
          {filtered.flat.length === 0 ? (
            <div
              className="dsh-fleet-palette-empty"
              style={{
                padding: '32px 16px',
                textAlign: 'center',
                fontSize: 12.5,
                color: textTertiary,
              }}
            >
              未找到匹配「{query}」的会话、监控视角、Worktree 或快捷操作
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
                    color: textTertiary,
                    background: surfaceBg,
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
                        background: isActive ? activeItemBg : surfaceBg,
                        color: textPrimary,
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
                          {item.synced && item.engine && (
                            <span className="dsh-fleet-pill" style={{ fontSize: 10, padding: '0 5px' }}>
                              {String(item.engine).toUpperCase()}
                            </span>
                          )}
                        </div>
                        {item.subtitle && (
                          <div
                            style={{
                              fontSize: 11.5,
                              color: textSecondary,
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
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0, fontSize: 11, color: textTertiary }}
                      >
                        {item.status && <span className={STATUS_DOT[item.status] || STATUS_DOT.idle} />}
                        {item.elapsed && <span>{item.elapsed}</span>}
                        {item.shortcut && (
                          <kbd
                            style={{
                              padding: '1px 5px',
                              borderRadius: 4,
                              border: `1px solid ${borderSubtle}`,
                              background: elevBg,
                              color: textTertiary,
                              fontSize: 10,
                              fontFamily: 'var(--fleet-mono)',
                            }}
                          >
                            {item.shortcut}
                          </kbd>
                        )}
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
            borderTop: `1px solid ${borderSubtle}`,
            background: elevBg,
            fontSize: 11,
            color: textTertiary,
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

export { FleetCommandPalette as CommandPalette }
