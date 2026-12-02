/**
 * V23 Unified Approval & Elicitation Inbox + Cost-Budget / Tool-Loop / Stall Auto-Guard Engine.
 *
 * Persists guard policy atomically (tmp + 0o600 + rename) to `fleetDataPath('guards.json')`.
 * Evaluates session/team/daily budgets, context spikes, tool loops, and stalled agents,
 * and aggregates all actionable items (approvals, elicitations, bot cards, guard alerts,
 * cross-worktree conflicts) into a priority-sorted unified inbox with real resolution dispatch.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { fleetDataPath } from '../core/fleet-paths.js'

export const DEFAULT_GUARD_POLICY = Object.freeze({
  dailyBudgetUsd: 50,
  sessionBudgetUsd: 5,
  teamBudgetUsd: 20,
  autoPauseOnBudget: false,
  contextSpikePct: 85,
  stallThresholdSec: 120,
  toolLoopThreshold: 3,
  trustReadOnlyCommands: true,
  trustedPatterns: Object.freeze(['git status', 'git diff', 'bun test', 'npm test']),
  notifyTeamOnAlert: true,
})

const SEVERITY_RANK = Object.freeze({
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
})

const SHELL_CHAIN_RE = /(?:&&|\|\||[;|`<>]|\$\()/

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const finite = (v) => typeof v === 'number' && Number.isFinite(v)

function clampNumber(value, fallback, min, max) {
  const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (!finite(num)) return fallback
  return Math.max(min, Math.min(max, num))
}

function normalizeStringList(value, fallback) {
  if (!Array.isArray(value)) return [...fallback]
  const out = []
  const seen = new Set()
  for (const raw of value) {
    const item = String(raw ?? '').trim().slice(0, 120)
    if (!item || seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out
}

export function defaultGuardsPath(options = {}) {
  return fleetDataPath('guards.json', options)
}

export function normalizeGuardPolicy(input = {}) {
  const src = isPlainObject(input) ? input : {}
  return {
    dailyBudgetUsd: clampNumber(src.dailyBudgetUsd, DEFAULT_GUARD_POLICY.dailyBudgetUsd, 0, 100_000),
    sessionBudgetUsd: clampNumber(src.sessionBudgetUsd, DEFAULT_GUARD_POLICY.sessionBudgetUsd, 0, 10_000),
    teamBudgetUsd: clampNumber(src.teamBudgetUsd, DEFAULT_GUARD_POLICY.teamBudgetUsd, 0, 50_000),
    autoPauseOnBudget: typeof src.autoPauseOnBudget === 'boolean'
      ? src.autoPauseOnBudget
      : DEFAULT_GUARD_POLICY.autoPauseOnBudget,
    contextSpikePct: clampNumber(src.contextSpikePct, DEFAULT_GUARD_POLICY.contextSpikePct, 50, 100),
    stallThresholdSec: clampNumber(src.stallThresholdSec, DEFAULT_GUARD_POLICY.stallThresholdSec, 15, 7200),
    toolLoopThreshold: Math.round(clampNumber(src.toolLoopThreshold, DEFAULT_GUARD_POLICY.toolLoopThreshold, 2, 50)),
    trustReadOnlyCommands: typeof src.trustReadOnlyCommands === 'boolean'
      ? src.trustReadOnlyCommands
      : DEFAULT_GUARD_POLICY.trustReadOnlyCommands,
    trustedPatterns: normalizeStringList(src.trustedPatterns, DEFAULT_GUARD_POLICY.trustedPatterns),
    notifyTeamOnAlert: typeof src.notifyTeamOnAlert === 'boolean'
      ? src.notifyTeamOnAlert
      : DEFAULT_GUARD_POLICY.notifyTeamOnAlert,
  }
}

function detectEngine(pane) {
  if (!pane || typeof pane !== 'object') return 'dsh'
  const id = String(pane.id ?? pane.paneId ?? '')
  const rt = String(pane.runtime ?? pane.engine ?? '').toLowerCase()
  if (rt === 'acp' || id.startsWith('acp:')) return 'acp'
  if (rt === 'herdr' || id.startsWith('herdr:') || pane.herdr) return 'herdr'
  if (rt === 'bot' || id.startsWith('bot:') || pane.bot) return 'bot'
  if (rt === 'dsh' || rt === 'dsh-native' || id.startsWith('dsh:')) return 'dsh'
  return rt || 'dsh'
}

function paneIdOf(pane) {
  return String(pane?.id ?? pane?.paneId ?? '').trim()
}

function sessionIdOf(pane) {
  const raw = pane?.sessionId ?? pane?.agent?.session?.sessionId ?? pane?.id ?? pane?.paneId ?? ''
  return String(raw).replace(/^(?:dsh|acp|herdr):/, '').trim()
}

function paneTitleOf(pane) {
  return String(
    pane?.sessionTitle
    ?? pane?.title
    ?? pane?.agent?.display
    ?? pane?.agent?.name
    ?? pane?.id
    ?? pane?.paneId
    ?? '未命名会话',
  ).trim()
}

function paneCostUsd(pane) {
  const candidates = [
    pane?.metrics?.costUsd,
    pane?.metrics?.totalCostUsd,
    pane?.metrics?.estimatedCostUsd,
    pane?.costUsd,
    pane?.estimatedCostUsd,
  ]
  for (const c of candidates) {
    if (finite(c) && c >= 0) return c
  }
  return 0
}

function paneContextPct(pane) {
  const candidates = [
    pane?.metrics?.context?.percent,
    pane?.metrics?.contextPercent,
    pane?.contextPercent,
    pane?.context?.percent,
  ]
  for (const c of candidates) {
    if (finite(c) && c >= 0) return c
  }
  return null
}

function roundUsd(n) {
  return Math.round((finite(n) ? n : 0) * 10000) / 10000
}

function extractCommandText(pane) {
  const perm = pane?.pendingPermission ?? pane?.permissionRequest ?? pane?.approval ?? null
  const raw = perm?.command
    ?? perm?.cmd
    ?? perm?.input?.command
    ?? perm?.toolInput?.command
    ?? perm?.summary
    ?? perm?.title
    ?? pane?.approvalPrompt
    ?? pane?.blockedReason
    ?? pane?.lastCommand
    ?? ''
  return String(raw).trim()
}

function extractDiffPayload(pane) {
  const perm = pane?.pendingPermission ?? pane?.permissionRequest ?? pane?.approval ?? null
  const diff = perm?.diff ?? perm?.patch ?? pane?.pendingDiff ?? pane?.diff ?? null
  if (!diff) return null
  if (typeof diff === 'string' && diff.trim()) return diff
  if (isPlainObject(diff) && (typeof diff.diffText === 'string' || Array.isArray(diff.files))) return diff
  return null
}

export class GuardEngine {
  constructor(options = {}) {
    this.guardsPath = options.guardsPath || defaultGuardsPath(options)
    this.logger = options.logger || null
    this.onAlert = typeof options.onAlert === 'function' ? options.onAlert : null
    this._policy = normalizeGuardPolicy(options.initialPolicy || DEFAULT_GUARD_POLICY)
    this._dismissed = new Map()
    this._loaded = false
    this._loadSync()
  }

  _loadSync() {
    try {
      if (fs.existsSync(this.guardsPath)) {
        const raw = fs.readFileSync(this.guardsPath, 'utf8')
        const parsed = JSON.parse(raw)
        const src = isPlainObject(parsed?.policy) ? parsed.policy : parsed
        this._policy = normalizeGuardPolicy(src)
      }
      this._loaded = true
    } catch {
      this._loaded = true
    }
  }

  async load() {
    try {
      const raw = await fsp.readFile(this.guardsPath, 'utf8')
      const parsed = JSON.parse(raw)
      const src = isPlainObject(parsed?.policy) ? parsed.policy : parsed
      this._policy = normalizeGuardPolicy(src)
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        this.logger?.warn?.('[guard-engine] failed to load policy, using current defaults', err?.message)
      }
    }
    this._loaded = true
    return this.getPolicy()
  }

  getPolicy() {
    return {
      ...this._policy,
      trustedPatterns: [...this._policy.trustedPatterns],
    }
  }

  async savePolicy(patch = {}) {
    const merged = isPlainObject(patch)
      ? { ...this._policy, ...patch }
      : { ...this._policy }
    const normalized = normalizeGuardPolicy(merged)
    const dir = path.dirname(this.guardsPath)
    await fsp.mkdir(dir, { recursive: true })
    const tmpPath = `${this.guardsPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
    const payload = JSON.stringify({
      version: 1,
      updatedAt: Date.now(),
      policy: normalized,
    }, null, 2)
    await fsp.writeFile(tmpPath, `${payload}\n`, { mode: 0o600 })
    try {
      await fsp.chmod(tmpPath, 0o600)
    } catch { /* ignore on platforms without chmod */ }
    await fsp.rename(tmpPath, this.guardsPath)
    this._policy = normalized
    this._loaded = true
    return this.getPolicy()
  }

  async updatePolicy(patch = {}) {
    return this.savePolicy(patch)
  }

  dismissItem(id, now = Date.now()) {
    const key = String(id ?? '').trim()
    if (!key) return false
    this._dismissed.set(key, now)
    return true
  }

  isDismissed(id) {
    return this._dismissed.has(String(id ?? '').trim())
  }

  clearDismissed(id = null) {
    if (id === null) {
      this._dismissed.clear()
      return
    }
    this._dismissed.delete(String(id))
  }

  isTrustedLowRiskCommand(commandText) {
    const policy = this._policy
    if (!policy.trustReadOnlyCommands) return false
    const cmd = String(commandText ?? '').trim()
    if (!cmd) return false
    if (SHELL_CHAIN_RE.test(cmd)) return false
    const lower = cmd.toLowerCase()
    for (const pat of policy.trustedPatterns) {
      const normPat = String(pat ?? '').trim().toLowerCase()
      if (!normPat) continue
      if (lower === normPat || lower.startsWith(`${normPat} `) || lower.includes(normPat)) {
        return true
      }
    }
    return false
  }

  evaluateGuards({ panes = [], teams = [], anomalies = [], now = Date.now() } = {}) {
    const policy = this.getPolicy()
    const paneList = Array.isArray(panes) ? panes.filter((p) => p && typeof p === 'object') : []
    const teamList = Array.isArray(teams) ? teams.filter((t) => t && typeof t === 'object') : []
    const anomalyList = Array.isArray(anomalies) ? anomalies.filter((a) => a && typeof a === 'object') : []

    const alerts = []
    const seenIds = new Set()
    const pushAlert = (alert) => {
      if (!alert?.id || seenIds.has(alert.id)) return
      seenIds.add(alert.id)
      alerts.push(alert)
    }

    let dailySpentUsd = 0
    const overBudgetSessions = []
    const teamSpendMap = new Map()
    const teamNameMap = new Map()
    const paneById = new Map()

    for (const team of teamList) {
      const tid = String(team.id ?? '').trim()
      if (!tid) continue
      teamNameMap.set(tid, String(team.name ?? team.title ?? tid))
      const explicitCost = finite(team.costUsd)
        ? team.costUsd
        : (finite(team.metrics?.costUsd) ? team.metrics.costUsd : 0)
      teamSpendMap.set(tid, Math.max(0, explicitCost))
    }

    for (const pane of paneList) {
      const pid = paneIdOf(pane)
      if (!pid) continue
      paneById.set(pid, pane)
      const sid = sessionIdOf(pane)
      const title = paneTitleOf(pane)
      const engine = detectEngine(pane)
      const teamId = pane.teamId ? String(pane.teamId) : null

      // 1. Cost budget evaluation (session & daily)
      const cost = paneCostUsd(pane)
      dailySpentUsd += cost
      if (teamId) {
        teamSpendMap.set(teamId, (teamSpendMap.get(teamId) ?? 0) + cost)
      }
      if (policy.sessionBudgetUsd > 0 && cost >= policy.sessionBudgetUsd) {
        overBudgetSessions.push({ paneId: pid, sessionId: sid, title, spentUsd: roundUsd(cost), limitUsd: policy.sessionBudgetUsd })
        pushAlert({
          id: `guard:budget:session:${pid}`,
          category: 'budget',
          severity: 'high',
          paneId: pid,
          sessionId: sid,
          teamId,
          engine,
          title: `单会话预算超限 · ${title}`,
          summary: `当前消费 $${cost.toFixed(2)} 已达单会话上限 $${policy.sessionBudgetUsd.toFixed(2)}`,
          detail: policy.autoPauseOnBudget ? '已启用超预算自动暂停策略，建议立即中断或调整预算' : '建议中断或上调单会话预算上限',
          spentUsd: roundUsd(cost),
          limitUsd: policy.sessionBudgetUsd,
          recommendedAction: policy.autoPauseOnBudget ? 'interrupt' : 'continue',
          lowRisk: false,
          createdAt: now,
        })
      }

      // 2. Context spike evaluation
      const ctxPct = paneContextPct(pane)
      if (finite(ctxPct) && ctxPct >= policy.contextSpikePct) {
        const rounded = Math.round(ctxPct)
        pushAlert({
          id: `guard:context:${pid}`,
          category: 'context',
          severity: rounded >= 95 ? 'high' : 'medium',
          paneId: pid,
          sessionId: sid,
          teamId,
          engine,
          title: `上下文陡增 ${rounded}% · ${title}`,
          summary: `上下文占用已达 ${rounded}%（阈值 ${policy.contextSpikePct}%）`,
          detail: '建议尽快压缩上下文或分叉新会话以避免性能退化',
          contextPercent: rounded,
          recommendedAction: 'compact',
          lowRisk: false,
          createdAt: now,
        })
      }

      // 3. Tool loop evaluation from pane metrics
      const loopCount = finite(pane.toolLoopCount)
        ? pane.toolLoopCount
        : (finite(pane.metrics?.toolLoopCount) ? pane.metrics.toolLoopCount : 0)
      if (loopCount >= policy.toolLoopThreshold) {
        pushAlert({
          id: `guard:loop:${pid}`,
          category: 'loop',
          severity: 'high',
          paneId: pid,
          sessionId: sid,
          teamId,
          engine,
          title: `工具死循环 (${loopCount} 次) · ${title}`,
          summary: `检测到连续 ${loopCount} 次重复工具调用/报错（阈值 ${policy.toolLoopThreshold} 次）`,
          detail: '建议立即中断当前回合或接管会话修正指令',
          loopCount,
          recommendedAction: 'interrupt',
          lowRisk: false,
          createdAt: now,
        })
      }

      // 4. Stall evaluation
      const lastActivity = finite(pane.outputAt)
        ? pane.outputAt
        : (finite(pane.lastActivityAt) ? pane.lastActivityAt : (finite(pane.stateSince) ? pane.stateSince : null))
      const elapsedSec = lastActivity !== null ? Math.max(0, Math.floor((now - lastActivity) / 1000)) : 0
      const isPaneStalled = pane.status === 'stalled'
        || (pane.status === 'working' && lastActivity !== null && elapsedSec >= policy.stallThresholdSec)
      if (isPaneStalled) {
        const recentActivities = Array.isArray(pane.recentActivities)
          ? pane.recentActivities.slice(-5)
          : (Array.isArray(pane.tail) ? pane.tail.slice(-5) : [])
        pushAlert({
          id: `guard:stall:${pid}`,
          category: 'stall',
          severity: 'high',
          paneId: pid,
          sessionId: sid,
          teamId,
          engine,
          title: `代理长时卡顿 · ${title}`,
          summary: elapsedSec > 0
            ? `已无响应 ${elapsedSec}s（阈值 ${policy.stallThresholdSec}s）`
            : `状态处于停滞（阈值 ${policy.stallThresholdSec}s）`,
          detail: recentActivities.length > 0 ? `最近活动：${String(recentActivities[recentActivities.length - 1])}` : '建议接管会话或发送中断指令',
          stalledSec: elapsedSec,
          recentActivities,
          recommendedAction: 'interrupt',
          lowRisk: false,
          createdAt: lastActivity ?? now,
        })
      }
    }

    // 5. Team budget evaluation
    const overBudgetTeams = []
    if (policy.teamBudgetUsd > 0) {
      for (const [teamId, spent] of teamSpendMap.entries()) {
        if (spent >= policy.teamBudgetUsd) {
          const teamName = teamNameMap.get(teamId) || teamId
          overBudgetTeams.push({ teamId, teamName, spentUsd: roundUsd(spent), limitUsd: policy.teamBudgetUsd })
          pushAlert({
            id: `guard:budget:team:${teamId}`,
            category: 'budget',
            severity: 'high',
            teamId,
            engine: 'team',
            title: `编队预算超限 · ${teamName}`,
            summary: `编队累计消费 $${spent.toFixed(2)} 已达上限 $${policy.teamBudgetUsd.toFixed(2)}`,
            detail: '建议暂停编队执行并检查高消耗成员',
            spentUsd: roundUsd(spent),
            limitUsd: policy.teamBudgetUsd,
            recommendedAction: 'pause-team',
            lowRisk: false,
            createdAt: now,
          })
        }
      }
    }

    // 6. Daily budget evaluation
    const roundedDaily = roundUsd(dailySpentUsd)
    if (policy.dailyBudgetUsd > 0 && roundedDaily >= policy.dailyBudgetUsd) {
      pushAlert({
        id: 'guard:budget:daily',
        category: 'budget',
        severity: 'critical',
        engine: 'fleet',
        title: '全局日预算已超限',
        summary: `今日总消费 $${roundedDaily.toFixed(2)} 已超过日预算上限 $${policy.dailyBudgetUsd.toFixed(2)}`,
        detail: policy.autoPauseOnBudget ? '已启用超预算自动暂停策略' : '建议暂停非关键编队或调整日预算',
        spentUsd: roundedDaily,
        limitUsd: policy.dailyBudgetUsd,
        recommendedAction: policy.autoPauseOnBudget ? 'pause-team' : 'continue',
        lowRisk: false,
        createdAt: now,
      })
    }

    // 7. Ingest explicit anomalies (tool_loop / retry_storm / stalled / context_spike)
    for (const anom of anomalyList) {
      const kind = String(anom.kind ?? '').toLowerCase()
      const pid = String(anom.paneId ?? anom.sessionId ?? '').trim()
      const pane = pid ? paneById.get(pid) : null
      const title = pane ? paneTitleOf(pane) : (anom.title || pid || '未知会话')
      const engine = anom.runtime || (pane ? detectEngine(pane) : 'agent')
      if (kind === 'tool_loop' || kind === 'retry_storm') {
        const count = finite(anom.count) ? anom.count : policy.toolLoopThreshold
        if (count >= policy.toolLoopThreshold) {
          pushAlert({
            id: `guard:loop:${pid || anom.id}`,
            category: 'loop',
            severity: 'high',
            paneId: pid || null,
            sessionId: anom.sessionId || (pane ? sessionIdOf(pane) : null),
            teamId: anom.teamId || pane?.teamId || null,
            engine,
            title: `工具循环告警 · ${title}`,
            summary: anom.detail || `检测到 ${count} 次重复工具失败/循环`,
            detail: '建议立即中断当前回合',
            loopCount: count,
            recommendedAction: 'interrupt',
            lowRisk: false,
            createdAt: finite(anom.ts) ? anom.ts : now,
          })
        }
      } else if (kind === 'stalled') {
        pushAlert({
          id: `guard:stall:${pid || anom.id}`,
          category: 'stall',
          severity: 'high',
          paneId: pid || null,
          sessionId: anom.sessionId || (pane ? sessionIdOf(pane) : null),
          teamId: anom.teamId || pane?.teamId || null,
          engine,
          title: `代理长时卡顿 · ${title}`,
          summary: anom.detail || `超过 ${policy.stallThresholdSec}s 无输出`,
          detail: '建议中断或打开对话接管',
          recommendedAction: 'interrupt',
          lowRisk: false,
          createdAt: finite(anom.ts) ? anom.ts : now,
        })
      } else if (kind === 'context_spike') {
        pushAlert({
          id: `guard:context:${pid || anom.id}`,
          category: 'context',
          severity: 'medium',
          paneId: pid || null,
          sessionId: anom.sessionId || (pane ? sessionIdOf(pane) : null),
          teamId: anom.teamId || pane?.teamId || null,
          engine,
          title: `上下文陡增 · ${title}`,
          summary: anom.detail || `上下文占用超过 ${policy.contextSpikePct}%`,
          detail: '建议执行压缩上下文',
          recommendedAction: 'compact',
          lowRisk: false,
          createdAt: finite(anom.ts) ? anom.ts : now,
        })
      }
    }

    return {
      alerts,
      budgetSummary: {
        dailySpentUsd: roundedDaily,
        dailyBudgetUsd: policy.dailyBudgetUsd,
        overBudgetSessions,
        overBudgetTeams,
      },
      policy,
    }
  }

  buildUnifiedInbox({ panes = [], teams = [], bots = [], conflicts = [], anomalies = [], now = Date.now() } = {}) {
    const policy = this.getPolicy()
    const paneList = Array.isArray(panes) ? panes.filter((p) => p && typeof p === 'object') : []
    const botList = Array.isArray(bots) ? bots.filter((b) => b && typeof b === 'object') : []
    const conflictList = Array.isArray(conflicts) ? conflicts.filter((c) => c && typeof c === 'object') : []

    const items = []
    const seen = new Set()
    const addItem = (item) => {
      if (!item?.id || seen.has(item.id) || this.isDismissed(item.id)) return
      seen.add(item.id)
      items.push(item)
    }

    // 1. Approvals & Elicitations (DSH / ACP / Herdr)
    for (const pane of paneList) {
      const pid = paneIdOf(pane)
      if (!pid) continue
      const sid = sessionIdOf(pane)
      const engine = detectEngine(pane)
      const title = paneTitleOf(pane)
      const teamId = pane.teamId ? String(pane.teamId) : null

      if (pane.pendingElicitation && typeof pane.pendingElicitation === 'object') {
        const elic = pane.pendingElicitation
        const elicId = String(elic.id ?? elic.requestId ?? 'default')
        addItem({
          id: `inbox:elicitation:${pid}:${elicId}`,
          kind: 'approval',
          subtype: 'elicitation',
          isElicitation: true,
          elicitationId: elic.id ?? elic.requestId ?? null,
          priority: 1,
          severity: 'high',
          engine,
          paneId: pid,
          sessionId: sid,
          teamId,
          title: `提问待回复 · ${title}`,
          summary: String(elic.prompt ?? elic.question ?? elic.message ?? '代理正在等待你的输入回复'),
          detail: elic.schema ? '支持直接回复文本回答' : null,
          lowRisk: false,
          recommendedAction: 'answer',
          createdAt: finite(elic.createdAt) ? elic.createdAt : (finite(pane.stateSince) ? pane.stateSince : now),
        })
      }

      const hasPerm = Boolean(pane.pendingPermission || pane.permissionRequest || pane.approval)
      const isBlocked = pane.status === 'blocked'
      if (hasPerm || isBlocked) {
        const perm = pane.pendingPermission ?? pane.permissionRequest ?? pane.approval ?? null
        const commandText = extractCommandText(pane)
        const lowRisk = commandText ? this.isTrustedLowRiskCommand(commandText) : false
        const diff = extractDiffPayload(pane)
        addItem({
          id: `inbox:approval:${pid}${perm?.id ? `:${perm.id}` : ''}`,
          kind: 'approval',
          subtype: perm ? 'permission' : 'blocked',
          requestId: perm?.id ?? perm?.requestId ?? null,
          priority: 1,
          severity: lowRisk ? 'low' : 'high',
          engine,
          paneId: pid,
          sessionId: sid,
          teamId,
          title: `${engine.toUpperCase()} 审批请求 · ${title}`,
          summary: commandText || '代理处于等待确认状态，需要批准或拒绝',
          command: commandText || null,
          diff,
          lowRisk,
          recommendedAction: 'approve',
          createdAt: finite(perm?.createdAt) ? perm.createdAt : (finite(pane.stateSince) ? pane.stateSince : now),
        })
      }
    }

    // 2. External Bot Pending Interactive Cards
    for (const bot of botList) {
      const botId = String(bot.id ?? bot.botId ?? '').trim()
      if (!botId) continue
      const botName = String(bot.name ?? bot.displayName ?? botId)
      const frames = [
        ...(Array.isArray(bot.pendingCards) ? bot.pendingCards : []),
        ...(Array.isArray(bot.cards) ? bot.cards : []),
        ...(Array.isArray(bot.frames) ? bot.frames : []),
      ]
      for (const frame of frames) {
        if (!frame || typeof frame !== 'object') continue
        if (frame.kind !== 'card') continue
        if (frame.resolvedAction) continue
        const frameId = String(frame.id ?? frame.frameId ?? '').trim()
        if (!frameId) continue
        const card = isPlainObject(frame.card) ? frame.card : frame
        const actions = Array.isArray(card.actions) ? card.actions : []
        addItem({
          id: `inbox:bot-card:${botId}:${frameId}`,
          kind: 'bot-card',
          priority: 2,
          severity: card.severity || 'medium',
          engine: 'bot',
          botId,
          frameId,
          teamId: bot.teamId ?? null,
          title: `${botName} · ${card.title || '待确认卡片'}`,
          summary: String(card.summary ?? card.body ?? card.text ?? '外部 Bot 发送了一张待处理交互卡片'),
          actions,
          lowRisk: false,
          recommendedAction: 'resolve-card',
          createdAt: finite(frame.ts) ? frame.ts : (finite(frame.createdAt) ? frame.createdAt : now),
        })
      }
    }

    // 3. Guard Alerts (budget / context / loop / stall)
    const evaluated = this.evaluateGuards({ panes: paneList, teams, anomalies, now })
    for (const alert of evaluated.alerts) {
      addItem({
        ...alert,
        kind: 'guard',
        priority: alert.severity === 'critical' ? 1 : 3,
      })
    }

    // 4. Cross-worktree Write Conflicts
    for (let idx = 0; idx < conflictList.length; idx += 1) {
      const c = conflictList[idx]
      const file = String(c.file ?? c.path ?? (Array.isArray(c.paths) ? c.paths[0] : '') ?? '').trim()
      const key = String(c.id ?? (file ? `file:${file}` : `idx:${idx}`))
      const actors = Array.isArray(c.actors) ? c.actors : []
      const firstPaneId = c.paneId
        ?? (typeof actors[0] === 'string' ? actors[0] : actors[0]?.paneId ?? actors[0]?.id)
        ?? null
      addItem({
        id: `inbox:conflict:${key}`,
        kind: 'conflict',
        priority: 4,
        severity: c.severity || 'medium',
        engine: 'git',
        paneId: firstPaneId,
        file: file || null,
        actors,
        title: file ? `写入冲突 · ${file}` : '跨 Worktree 写入冲突',
        summary: String(c.summary ?? c.detail ?? (actors.length > 1 ? `${actors.length} 个会话同时修改同一文件` : '检测到并行写入冲突')),
        lowRisk: false,
        recommendedAction: 'continue',
        createdAt: finite(c.detectedAt) ? c.detectedAt : now,
      })
    }

    items.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority
      const sa = SEVERITY_RANK[a.severity] ?? 9
      const sb = SEVERITY_RANK[b.severity] ?? 9
      if (sa !== sb) return sa - sb
      return (b.createdAt ?? 0) - (a.createdAt ?? 0)
    })

    const counts = {
      total: items.length,
      approval: items.filter((i) => i.kind === 'approval').length,
      botCard: items.filter((i) => i.kind === 'bot-card').length,
      guard: items.filter((i) => i.kind === 'guard').length,
      conflict: items.filter((i) => i.kind === 'conflict').length,
      lowRisk: items.filter((i) => i.lowRisk === true).length,
    }

    return {
      ok: true,
      items,
      counts,
      policy,
      budgetSummary: evaluated.budgetSummary,
      updatedAt: now,
    }
  }

  async resolveInboxItem(item, { action = 'approve', answer = null, content = null, actionId = null, actor = 'user' } = {}, deps = {}) {
    if (!item || typeof item !== 'object') {
      return { ok: false, reason: 'invalid-request', message: '缺少待处理项' }
    }
    const act = String(action || '').trim().toLowerCase()
    const paneId = item.paneId ? String(item.paneId) : null
    const sessionId = item.sessionId ? String(item.sessionId) : (paneId ? paneId.replace(/^(?:dsh|acp|herdr):/, '') : null)
    const isAcp = item.engine === 'acp' || String(paneId ?? '').startsWith('acp:')

    if (act === 'dismiss') {
      this.dismissItem(item.id)
      return { ok: true, id: item.id, action: 'dismiss' }
    }

    if (act === 'resolve-card' || item.kind === 'bot-card') {
      const botId = item.botId
      const frameId = item.frameId
      if (!botId || !frameId) {
        return { ok: false, reason: 'invalid-request', message: '缺少 Bot 卡片标识' }
      }
      if (typeof deps.botProvider?.handleCardAction !== 'function') {
        return { ok: false, reason: 'bots-unavailable', message: 'Bot 服务不可用' }
      }
      const chosenActionId = actionId
        || (act === 'reject'
          ? (item.actions?.find((a) => /reject|deny|cancel/i.test(String(a?.id ?? '')))?.id ?? 'reject')
          : (item.actions?.[0]?.id ?? 'approve'))
      const res = await deps.botProvider.handleCardAction(botId, {
        frameId,
        actionId: chosenActionId,
        actor,
      })
      return { ok: true, id: item.id, action: 'resolve-card', result: res }
    }

    if (act === 'pause-team') {
      const teamId = item.teamId
      if (!teamId) {
        return { ok: false, reason: 'invalid-request', message: '缺少编队 ID' }
      }
      if (typeof deps.teams?.performAction === 'function') {
        const res = await deps.teams.performAction(teamId, 'pause')
        return { ok: res?.ok !== false, id: item.id, action: 'pause-team', result: res }
      }
      if (typeof deps.teams?.pauseTeam === 'function') {
        const res = await deps.teams.pauseTeam(teamId)
        return { ok: res?.ok !== false, id: item.id, action: 'pause-team', result: res }
      }
      if (typeof deps.teams?.act === 'function') {
        const res = await deps.teams.act(teamId, 'pause')
        return { ok: res?.ok !== false, id: item.id, action: 'pause-team', result: res }
      }
      return { ok: false, reason: 'teams-unavailable', message: '编队编排服务不可用' }
    }

    if (act === 'answer' || item.isElicitation) {
      const text = String(answer ?? content ?? '').trim()
      if (item.isElicitation && isAcp) {
        const responder = typeof deps.acp?.respondElicitation === 'function'
          ? (sid, payload) => deps.acp.respondElicitation(sid, payload)
          : (typeof deps.acp?.provider?.respondElicitation === 'function'
            ? (sid, payload) => deps.acp.provider.respondElicitation(sid, payload)
            : null)
        if (responder && sessionId) {
          const res = await responder(sessionId, {
            elicitationId: item.elicitationId ?? undefined,
            answer: text,
            content: text,
          })
          return { ok: res?.ok !== false, id: item.id, action: 'answer', result: res }
        }
      }
      if (paneId && typeof deps.service?.act === 'function') {
        const res = await deps.service.act({ verb: 'answer', pane: paneId, text: text || 'y', enter: true })
        return { ok: res?.ok !== false, id: item.id, action: 'answer', result: res }
      }
      return { ok: false, reason: 'unavailable', message: '无法发送回答到目标会话' }
    }

    if (act === 'approve' || act === 'reject') {
      if (isAcp && sessionId) {
        const decision = act === 'approve' ? 'allow_once' : 'reject_once'
        const permHandler = typeof deps.acp?.respondPermission === 'function'
          ? (sid, payload) => deps.acp.respondPermission(sid, payload)
          : (typeof deps.acp?.provider?.respondPermission === 'function'
            ? (sid, payload) => deps.acp.provider.respondPermission(sid, payload)
            : null)
        if (permHandler) {
          const res = await permHandler(sessionId, { decision, requestId: item.requestId ?? undefined })
          return { ok: res?.ok !== false, id: item.id, action: act, result: res }
        }
      }
      if (paneId && typeof deps.service?.act === 'function') {
        const res = await deps.service.act({
          verb: 'answer',
          pane: paneId,
          text: act === 'approve' ? 'y' : 'n',
          enter: true,
        })
        return { ok: res?.ok !== false, id: item.id, action: act, result: res }
      }
      return { ok: false, reason: 'unavailable', message: '目标会话操作服务不可用' }
    }

    if (act === 'interrupt') {
      if (paneId && typeof deps.service?.act === 'function') {
        const res = await deps.service.act({ verb: 'interrupt', pane: paneId })
        return { ok: res?.ok !== false, id: item.id, action: 'interrupt', result: res }
      }
      if (isAcp && sessionId && typeof deps.acp?.interrupt === 'function') {
        const res = await deps.acp.interrupt(sessionId)
        return { ok: res?.ok !== false, id: item.id, action: 'interrupt', result: res }
      }
      return { ok: false, reason: 'unavailable', message: '目标会话中断服务不可用' }
    }

    if (act === 'continue') {
      if (paneId && typeof deps.service?.act === 'function') {
        const res = await deps.service.act({
          verb: 'answer',
          pane: paneId,
          text: String(content ?? 'continue'),
          enter: true,
        })
        return { ok: res?.ok !== false, id: item.id, action: 'continue', result: res }
      }
      this.dismissItem(item.id)
      return { ok: true, id: item.id, action: 'continue' }
    }

    return { ok: false, reason: 'invalid-action', message: `不支持的操作类型：${act}` }
  }

  async batchResolveLowRisk(items = [], deps = {}, { actor = 'user' } = {}) {
    const candidates = (Array.isArray(items) ? items : []).filter((item) => item && item.lowRisk === true)
    const results = []
    let resolvedCount = 0
    let failedCount = 0
    for (const item of candidates) {
      try {
        const res = await this.resolveInboxItem(item, { action: 'approve', actor }, deps)
        results.push(res)
        if (res.ok) resolvedCount += 1
        else failedCount += 1
      } catch (err) {
        failedCount += 1
        results.push({ ok: false, id: item.id, reason: 'error', message: err?.message || '处理失败' })
      }
    }
    return {
      ok: failedCount === 0,
      resolvedCount,
      failedCount,
      total: candidates.length,
      results,
    }
  }
}

export function createGuardEngine(options = {}) {
  return new GuardEngine(options)
}
