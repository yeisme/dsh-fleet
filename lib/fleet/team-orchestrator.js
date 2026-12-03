/**
 * V19 Agent Team Orchestrator (`lib/fleet/team-orchestrator.js`).
 *
 * Aggregates 3 team sources into a single `UnifiedTeamSnapshot`:
 *   1. `dsh-native`    — DSH 0.2.2-rc.5 native Agent Teams & Subagent trees
 *                        (strictly Cordis strict-inject safe via `safeProp` + `ctx.inject`).
 *   2. `swarm`         — `~/.claude/teams/` configs (safely guarded) AND active swarm workers /
 *                        ACP subagents inferred from `service.state().panes` & `metricsEngine`.
 *   3. `fleet-managed` — Cross-engine managed teams (DSH + ACP + Herdr) persisted atomically
 *                        via tmp-file + rename to `fleetDataPath('teams.json')`.
 *
 * All member records conform to:
 *   { id, paneId, sessionId, name, role, runtime, engineKind, status, currentTaskId,
 *     cwd, branch, contextPercent, costUsd }
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fleetDataPath } from '../core/fleet-paths.js'

const MAX_MESSAGES_PER_TEAM = 100
const MAX_SWARM_DIRS = 32
const TEAM_ACTIONS = new Set(['pause', 'resume', 'disband', 'enable', 'disable'])
const TASK_STATUSES = new Set(['pending', 'ready', 'in_progress', 'completed'])
const COMPLETED_STATUSES = new Set(['completed', 'done', 'cancelled', 'canceled'])
const VALID_RUNTIMES = new Set(['dsh-native', 'dsh-subagent', 'acp', 'herdr'])
const MESSAGE_ACTIONS = new Set(['pin', 'unpin', 'ack', 'link-task'])
const ACK_KINDS = new Set(['ack', 'reviewing', 'resolved', 'risk'])
const MENTION_KINDS = new Set(['member', 'all', 'bot', 'file', 'task', 'checkpoint'])
const ATTACHMENT_KINDS = new Set(['file', 'diff', 'task', 'checkpoint', 'card'])

let atomicTempSeq = 0

export const TEAM_BLUEPRINTS = Object.freeze([
  Object.freeze({
    id: 'fullstack-squad',
    name: '全栈混编小队',
    description: 'DSH 原生 Lead 负责统筹拆解，OpenCode ACP 编写核心实现，Gemini ACP 并行调研方案，Herdr 负责代码审校与测试把关。',
    worktreeRecommended: true,
    members: Object.freeze([
      Object.freeze({
        name: 'lead',
        label: 'DSH 原生 Lead',
        role: 'lead',
        runtime: 'dsh-native',
        engineKind: 'dsh',
        defaultWriteScopes: Object.freeze(['docs/', 'README.md']),
      }),
      Object.freeze({
        name: 'coder',
        label: 'Codex ACP 编码手',
        role: 'teammate',
        runtime: 'acp',
        engineKind: 'codex',
        presetId: 'codex-acp',
        defaultWriteScopes: Object.freeze(['src/', 'lib/']),
      }),
      Object.freeze({
        name: 'researcher',
        label: 'Claude Code ACP 调研手',
        role: 'teammate',
        runtime: 'acp',
        engineKind: 'claude',
        presetId: 'claude-acp',
        defaultWriteScopes: Object.freeze(['docs/research/']),
      }),
      Object.freeze({
        name: 'reviewer',
        label: 'Herdr 审校',
        role: 'teammate',
        runtime: 'herdr',
        engineKind: 'claude',
        defaultWriteScopes: Object.freeze(['test/']),
      }),
    ]),
  }),
  Object.freeze({
    id: 'code-review-pair',
    name: '代码审校双人组',
    description: 'OpenCode ACP 负责主力开发与修复，Herdr Claude 实时执行代码审校、回归验证与风险排查。',
    worktreeRecommended: true,
    members: Object.freeze([
      Object.freeze({
        name: 'coder',
        label: 'OpenCode ACP 编码手',
        role: 'lead',
        runtime: 'acp',
        engineKind: 'opencode',
        presetId: 'opencode-acp',
        defaultWriteScopes: Object.freeze(['src/', 'lib/']),
      }),
      Object.freeze({
        name: 'reviewer',
        label: 'Herdr Claude 审校',
        role: 'teammate',
        runtime: 'herdr',
        engineKind: 'claude',
        defaultWriteScopes: Object.freeze(['test/']),
      }),
    ]),
  }),
  Object.freeze({
    id: 'parallel-research',
    name: '并行调研编队',
    description: 'DSH 原生 Lead 拆解调研议题，两名并行调研专家同步分析代码与外部资料并汇总结论。',
    worktreeRecommended: false,
    members: Object.freeze([
      Object.freeze({
        name: 'lead',
        label: 'DSH 原生 Lead',
        role: 'lead',
        runtime: 'dsh-native',
        engineKind: 'dsh',
        defaultWriteScopes: Object.freeze(['docs/']),
      }),
      Object.freeze({
        name: 'researcher-a',
        label: '并行调研专家 A',
        role: 'teammate',
        runtime: 'dsh-subagent',
        engineKind: 'dsh-subagent',
        defaultWriteScopes: Object.freeze(['docs/research-a/']),
      }),
      Object.freeze({
        name: 'researcher-b',
        label: '并行调研专家 B',
        role: 'teammate',
        runtime: 'acp',
        engineKind: 'claude',
        presetId: 'claude-acp',
        defaultWriteScopes: Object.freeze(['docs/research-b/']),
      }),
    ]),
  }),
])

/* -------------------------------------------------------------------------- helpers */

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

export function isOpaqueSessionName(value) {
  const s = nonEmpty(value)
  if (!s) return true
  if (/^(?:session|pane|swarm|acp|dsh|herdr|worker|agent)[-_:/][0-9a-f]{6,}$/i.test(s)) return true
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return true
  if (/^[0-9a-f]{8,}$/i.test(s)) return true
  if (/^(?:swarm:)?pane:/i.test(s)) return true
  return false
}

export function deriveReadableSwarmName({
  explicitName = null,
  dirName = null,
  leadPane = null,
  members = [],
  cwd = null,
  fallback = null,
} = {}) {
  const explicit = nonEmpty(explicitName)
  if (explicit && !isOpaqueSessionName(explicit)) return explicit

  const paneCandidates = [
    leadPane?.sessionBrief?.title,
    leadPane?.sessionTitle,
    leadPane?.title,
    leadPane?.agent?.name,
  ]
  for (const cand of paneCandidates) {
    const clean = nonEmpty(cand)
    if (clean && !isOpaqueSessionName(clean)) return clean
  }

  for (const m of Array.isArray(members) ? members : []) {
    if (!m || typeof m !== 'object') continue
    for (const cand of [m.sessionTitle, m.title, m.label, m.name]) {
      const clean = nonEmpty(cand)
      if (clean && !isOpaqueSessionName(clean)) return clean
    }
  }

  const dirCandidate = nonEmpty(dirName)
  if (dirCandidate && !isOpaqueSessionName(dirCandidate)) return dirCandidate

  const resolvedCwd = nonEmpty(cwd)
    ?? nonEmpty(leadPane?.cwd)
    ?? (Array.isArray(members) ? members.map((m) => nonEmpty(m?.cwd)).find(Boolean) : null)
  if (resolvedCwd) {
    const norm = resolvedCwd.replace(/[\\/]+$/, '')
    const base = norm ? path.basename(norm) : ''
    if (base && base !== '/' && base !== '.' && base !== '~') {
      return base
    }
  }

  return explicit ?? dirCandidate ?? nonEmpty(fallback) ?? 'Swarm 会话'
}

function safeProp(target, key) {
  if (!target || typeof target !== 'object') return null
  try {
    return target[key] ?? null
  } catch {
    return null
  }
}

function cloneJson(value) {
  if (value === null || value === undefined) return value
  return JSON.parse(JSON.stringify(value))
}

function normalizeMentions(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (!isObject(item)) continue
    const kind = nonEmpty(item.kind)?.toLowerCase()
    if (!kind || !MENTION_KINDS.has(kind)) continue
    const id = kind === 'all' ? 'all' : (nonEmpty(item.id) ?? nonEmpty(item.label))
    if (!id) continue
    const key = `${kind}:${id}`
    if (seen.has(key)) continue
    seen.add(key)
    const label = nonEmpty(item.label) ?? (kind === 'all' ? '所有人' : id)
    out.push({
      kind,
      id,
      label,
      ...(isObject(item.meta) ? { meta: cloneJson(item.meta) } : {}),
    })
  }
  return out
}

function normalizeAttachments(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (!isObject(item)) continue
    const kind = nonEmpty(item.kind)?.toLowerCase()
    if (!kind || !ATTACHMENT_KINDS.has(kind)) continue
    const title = nonEmpty(item.title) ?? nonEmpty(item.path) ?? nonEmpty(item.id) ?? kind
    const entry = {
      kind,
      title,
      ...(nonEmpty(item.id) ? { id: nonEmpty(item.id) } : {}),
      ...(nonEmpty(item.path) ? { path: nonEmpty(item.path) } : {}),
      ...(nonEmpty(item.subtitle) ? { subtitle: nonEmpty(item.subtitle) } : {}),
      ...(typeof item.added === 'number' && Number.isFinite(item.added) ? { added: Math.max(0, Math.floor(item.added)) } : {}),
      ...(typeof item.removed === 'number' && Number.isFinite(item.removed) ? { removed: Math.max(0, Math.floor(item.removed)) } : {}),
      ...(nonEmpty(item.status) ? { status: nonEmpty(item.status) } : {}),
      ...(typeof item.preview === 'string' && item.preview !== '' ? { preview: item.preview } : {}),
      ...(isObject(item.card) ? { card: cloneJson(item.card) } : {}),
    }
    out.push(entry)
  }
  return out
}

function normalizeReplyTo(raw) {
  if (!isObject(raw)) return null
  const messageId = nonEmpty(raw.messageId ?? raw.id)
  const excerpt = nonEmpty(raw.excerpt ?? raw.text)
  if (!messageId && !excerpt) return null
  return {
    messageId: messageId ?? null,
    sender: nonEmpty(raw.sender) ?? 'user',
    excerpt: excerpt ? excerpt.slice(0, 240) : '',
    ...(nonEmpty(raw.attachmentLabel) ? { attachmentLabel: nonEmpty(raw.attachmentLabel) } : {}),
  }
}

function normalizeAcks(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (!isObject(item)) continue
    const kind = nonEmpty(item.kind)?.toLowerCase()
    const by = nonEmpty(item.by)
    if (!kind || !ACK_KINDS.has(kind) || !by) continue
    const key = `${kind}:${by}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      kind,
      by,
      at: typeof item.at === 'number' && Number.isFinite(item.at) ? item.at : Date.now(),
    })
  }
  return out
}

function normalizeTeamMessage(raw, { teamId = null, nowMs = Date.now() } = {}) {
  if (!isObject(raw)) return null
  const text = typeof raw.text === 'string' ? raw.text : ''
  const targetId = nonEmpty(raw.targetId) ?? 'all'
  const targetIds = Array.isArray(raw.targetIds)
    ? raw.targetIds.map(nonEmpty).filter(Boolean)
    : (targetId !== 'all' ? [targetId] : [])
  return {
    id: nonEmpty(raw.id) ?? `msg-${nowMs}`,
    teamId: nonEmpty(raw.teamId) ?? teamId,
    sender: nonEmpty(raw.sender) ?? 'user',
    targetId,
    targetIds,
    broadcast: raw.broadcast === true || (raw.broadcast === undefined && targetId === 'all'),
    text,
    at: typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : nowMs,
    mentions: normalizeMentions(raw.mentions),
    replyTo: normalizeReplyTo(raw.replyTo),
    threadParentId: nonEmpty(raw.threadParentId) ?? null,
    attachments: normalizeAttachments(raw.attachments),
    linkedTaskId: nonEmpty(raw.linkedTaskId) ?? null,
    pinned: raw.pinned === true,
    acks: normalizeAcks(raw.acks),
    deliveries: Array.isArray(raw.deliveries) ? cloneJson(raw.deliveries) : [],
  }
}

/**
 * Pure helper that enriches an outbound agent/bot prompt with concise structured context
 * blocks (`[引用消息]`, `[关联文件]`, `[关联任务]`) when present, and returns clean `text`
 * unchanged when no structured context is attached.
 */
export function buildAgentDispatchPrompt(text, { replyTo = null, attachments = [], mentions = [] } = {}) {
  const baseText = typeof text === 'string' ? text : ''
  const sections = []

  const normReply = normalizeReplyTo(replyTo)
  if (normReply && (normReply.excerpt || normReply.messageId)) {
    const quoteBody = normReply.excerpt || normReply.messageId
    const attSuffix = normReply.attachmentLabel ? ` (${normReply.attachmentLabel})` : ''
    sections.push(`[引用消息]\n${normReply.sender}: ${quoteBody}${attSuffix}`)
  }

  const normAttachments = normalizeAttachments(attachments)
  const normMentions = normalizeMentions(mentions)

  const fileLines = []
  const seenFiles = new Set()
  for (const att of normAttachments) {
    if (att.kind !== 'file' && att.kind !== 'diff') continue
    const key = att.path ?? att.title
    if (!key || seenFiles.has(key)) continue
    seenFiles.add(key)
    const stats = (att.added !== undefined || att.removed !== undefined)
      ? ` (+${att.added ?? 0} -${att.removed ?? 0})`
      : ''
    fileLines.push(`- ${key}${stats}`)
  }
  for (const m of normMentions) {
    if (m.kind !== 'file') continue
    const key = m.id || m.label
    if (!key || seenFiles.has(key)) continue
    seenFiles.add(key)
    fileLines.push(`- ${key}`)
  }
  if (fileLines.length > 0) {
    sections.push(`[关联文件]\n${fileLines.join('\n')}`)
  }

  const taskLines = []
  const seenTasks = new Set()
  for (const att of normAttachments) {
    if (att.kind !== 'task' && att.kind !== 'checkpoint') continue
    const key = att.id ?? att.title
    if (!key || seenTasks.has(key)) continue
    seenTasks.add(key)
    const idPrefix = att.id ? `#${att.id} ` : ''
    const statusSuffix = att.status ? ` [${att.status}]` : ''
    taskLines.push(`- ${idPrefix}${att.title}${statusSuffix}`)
  }
  for (const m of normMentions) {
    if (m.kind !== 'task' && m.kind !== 'checkpoint') continue
    const key = m.id || m.label
    if (!key || seenTasks.has(key)) continue
    seenTasks.add(key)
    const labelPart = m.label && m.label !== m.id ? ` ${m.label}` : ''
    taskLines.push(`- #${m.id}${labelPart}`)
  }
  if (taskLines.length > 0) {
    sections.push(`[关联任务]\n${taskLines.join('\n')}`)
  }

  if (sections.length === 0) return baseText
  return `${baseText}\n\n${sections.join('\n\n')}`
}

function normalizeStringList(list) {
  if (!Array.isArray(list)) {
    if (typeof list === 'string' && list.trim() !== '') {
      return [...new Set(list.split(',').map((s) => s.trim()).filter(Boolean))]
    }
    return []
  }
  const seen = new Set()
  const out = []
  for (const item of list) {
    const clean = nonEmpty(item)
    if (clean && !seen.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  return out
}

function normalizeScope(raw) {
  const clean = nonEmpty(raw)
  if (!clean || clean.includes('\0')) return null
  let norm = clean.replace(/\\/g, '/')
  while (norm.startsWith('./')) norm = norm.slice(2)
  norm = norm.replace(/^\/+/, '')
  norm = norm.replace(/\/+/g, '/')
  return norm || null
}

function escapeRegex(str) {
  return str.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}

function globToRegExp(pattern) {
  let out = '^'
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:.*/)?'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else {
        out += '[^/]*'
      }
    } else if (ch === '?') {
      out += '[^/]'
    } else {
      out += escapeRegex(ch)
    }
  }
  out += '$'
  return new RegExp(out)
}

function hasGlobMeta(value) {
  return value.includes('*') || value.includes('?')
}

function stripTrailingSlashes(value) {
  return value.replace(/\/+$/, '')
}

function staticDirPrefix(pattern) {
  const clean = stripTrailingSlashes(pattern)
  if (!clean) return ''
  const segs = clean.split('/')
  const prefix = []
  for (const seg of segs) {
    if (hasGlobMeta(seg)) break
    prefix.push(seg)
  }
  return prefix.join('/')
}

function isSegmentPrefix(ancestor, target) {
  if (!ancestor || !target) return false
  if (ancestor === target) return true
  return target.startsWith(`${ancestor}/`)
}

function segmentCouldOverlap(segA, segB) {
  if (segA === segB) return true
  if (segA === '*' || segB === '*' || segA === '**' || segB === '**') return true
  const globA = hasGlobMeta(segA)
  const globB = hasGlobMeta(segB)
  if (!globA && !globB) return false
  if (globA && !globB) return globToRegExp(segA).test(segB)
  if (!globA && globB) return globToRegExp(segB).test(segA)
  // Both segments contain wildcards: check static prefix & suffix compatibility.
  const preA = segA.split(/[*?]/)[0]
  const preB = segB.split(/[*?]/)[0]
  const minPre = Math.min(preA.length, preB.length)
  if (minPre > 0 && preA.slice(0, minPre) !== preB.slice(0, minPre)) return false
  const partsA = segA.split(/[*?]/)
  const partsB = segB.split(/[*?]/)
  const sufA = partsA[partsA.length - 1]
  const sufB = partsB[partsB.length - 1]
  const minSuf = Math.min(sufA.length, sufB.length)
  if (minSuf > 0 && sufA.slice(-minSuf) !== sufB.slice(-minSuf)) return false
  return true
}

/**
 * Determine whether two normalized path/glob write scopes overlap.
 * Handles exact matches, directory prefixes (`src/fleet/` vs `src/fleet/a.js`),
 * and `*` / `**` globs while preventing false positives like `src/foo/` vs `src/foobar/`.
 */
export function writeScopesOverlap(rawA, rawB) {
  const normA = normalizeScope(rawA)
  const normB = normalizeScope(rawB)
  if (!normA || !normB) return false

  const a = stripTrailingSlashes(normA)
  const b = stripTrailingSlashes(normB)
  if (!a || !b) return true
  if (a === b) return true
  if (a === '.' || b === '.' || a === '**' || b === '**') return true

  const globA = hasGlobMeta(a)
  const globB = hasGlobMeta(b)

  if (!globA && !globB) {
    return isSegmentPrefix(a, b) || isSegmentPrefix(b, a)
  }

  if (globA && !globB) {
    if (globToRegExp(a).test(b)) return true
    const staticA = staticDirPrefix(a)
    if (staticA && isSegmentPrefix(b, staticA)) return true
    if (normB.endsWith('/') && (!staticA || isSegmentPrefix(staticA, b))) {
      // Directory b could contain files matched by glob a (e.g. `src/**/*.jsx` vs `src/fleet/`)
      if (a.includes('**')) {
        const probe = `${b}/__probe__.tmp`
        if (globToRegExp(a).test(probe)) return true
        // Also check when glob has an extension filter like `src/**/*.jsx`
        const extMatch = a.match(/(\.[a-z0-9_-]+)$/i)
        if (extMatch && globToRegExp(a).test(`${b}/__probe__${extMatch[1]}`)) return true
      }
      if (globToRegExp(a).test(`${b}/__probe__`)) return true
    }
    return false
  }

  if (!globA && globB) {
    return writeScopesOverlap(rawB, rawA)
  }

  // Both are globs: compare segment by segment until a `**` appears.
  const segsA = a.split('/')
  const segsB = b.split('/')
  const maxLen = Math.max(segsA.length, segsB.length)
  for (let i = 0; i < maxLen; i += 1) {
    const sA = segsA[i]
    const sB = segsB[i]
    if (sA === '**' || sB === '**') {
      // If both end with concrete extensions (e.g. `src/**/*.js` vs `src/**/*.css`), verify suffix compatibility.
      const lastA = segsA[segsA.length - 1]
      const lastB = segsB[segsB.length - 1]
      if (lastA !== '**' && lastB !== '**') {
        return segmentCouldOverlap(lastA, lastB)
      }
      return true
    }
    if (sA === undefined || sB === undefined) return false
    if (!segmentCouldOverlap(sA, sB)) return false
  }
  return true
}

/**
 * Detect write-scope overlaps across non-completed tasks.
 * Returns structured conflict descriptors compatible with Conflict Radar & Teams UI.
 */
export function detectTeamWriteScopeConflicts(tasks = []) {
  if (!Array.isArray(tasks) || tasks.length < 2) return []

  const active = []
  for (const task of tasks) {
    if (!isObject(task)) continue
    const status = String(task.status ?? 'pending').trim().toLowerCase()
    if (COMPLETED_STATUSES.has(status)) continue
    const scopes = normalizeStringList(task.writeScopes ?? task.scopes ?? [])
      .map(normalizeScope)
      .filter(Boolean)
    if (scopes.length === 0) continue
    active.push({
      id: nonEmpty(task.id) ?? 'unknown',
      subject: nonEmpty(task.subject) ?? nonEmpty(task.title) ?? nonEmpty(task.id) ?? '未命名任务',
      status,
      ownerId: nonEmpty(task.ownerId) ?? nonEmpty(task.owner) ?? null,
      teamId: nonEmpty(task.teamId) ?? null,
      scopes,
    })
  }

  const conflicts = []
  const seenPairs = new Set()

  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const a = active[i]
      const b = active[j]
      if (a.id === b.id) continue
      const overlaps = []
      for (const scopeA of a.scopes) {
        for (const scopeB of b.scopes) {
          if (writeScopesOverlap(scopeA, scopeB)) {
            overlaps.push([scopeA, scopeB])
          }
        }
      }
      if (overlaps.length === 0) continue
      const pairKey = [a.id, b.id].sort().join('::')
      if (seenPairs.has(pairKey)) continue
      seenPairs.add(pairKey)

      const paths = [...new Set(overlaps.flat())]
      const bothInProgress = a.status === 'in_progress' && b.status === 'in_progress'
      const sameOwner = Boolean(a.ownerId && b.ownerId && a.ownerId === b.ownerId)
      const severity = sameOwner
        ? 'low'
        : (bothInProgress || a.status === 'in_progress' || b.status === 'in_progress' ? 'high' : 'medium')
      const [firstA, firstB] = overlaps[0]
      const teamId = a.teamId ?? b.teamId ?? null
      conflicts.push({
        id: `scope:${teamId ?? 'team'}:${a.id}:${b.id}`,
        source: 'write-scope',
        severity,
        teamId,
        scopeA: firstA,
        scopeB: firstB,
        paths,
        taskIds: [a.id, b.id],
        actors: [
          { taskId: a.id, subject: a.subject, ownerId: a.ownerId, status: a.status, scope: firstA },
          { taskId: b.id, subject: b.subject, ownerId: b.ownerId, status: b.status, scope: firstB },
        ],
        message: `写入范围重叠：${firstA} 与 ${firstB}（任务 ${a.id} / ${b.id}）`,
      })
    }
  }

  return conflicts
}

function attachTaskWarnings(tasks, conflicts) {
  const byTaskId = new Map()
  for (const c of conflicts) {
    for (const tid of c.taskIds ?? []) {
      const list = byTaskId.get(tid) ?? []
      const otherId = c.taskIds.find((id) => id !== tid) ?? ''
      list.push(`与任务 ${otherId} 写入范围重叠（${c.scopeA} ↔ ${c.scopeB}）`)
      byTaskId.set(tid, list)
    }
  }
  return tasks.map((task) => ({
    ...task,
    warnings: byTaskId.get(task.id) ? [...byTaskId.get(task.id)] : [],
  }))
}

function normalizeTaskStatus(raw) {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (clean === 'done') return 'completed'
  if (clean === 'working' || clean === 'running' || clean === 'active') return 'in_progress'
  if (clean === 'blocked' || clean === 'todo' || clean === 'open') return 'pending'
  if (TASK_STATUSES.has(clean)) return clean
  return 'pending'
}

function normalizeRuntime(raw, fallback = 'herdr') {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (VALID_RUNTIMES.has(clean)) return clean
  if (clean === 'dsh') return 'dsh-native'
  if (clean === 'subagent') return 'dsh-subagent'
  return fallback
}

function inferPaneRuntime(pane) {
  if (!isObject(pane)) return 'herdr'
  if (VALID_RUNTIMES.has(pane.runtime)) return pane.runtime
  const id = String(pane.id ?? pane.paneId ?? '')
  if (id.startsWith('dsh:')) {
    return pane.parentSessionId || pane.agent?.kind === 'dsh-subagent' ? 'dsh-subagent' : 'dsh-native'
  }
  if (id.startsWith('acp:') || pane.agent?.session?.source === 'acp') return 'acp'
  if (pane.agent?.kind === 'dsh-subagent') return 'dsh-subagent'
  if (pane.agent?.kind === 'dsh') return 'dsh-native'
  return 'herdr'
}

function normalizeStatus(raw) {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (s === 'running' || s === 'active' || s === 'working') return 'working'
  if (s === 'blocked' || s === 'waiting' || s === 'approval') return 'blocked'
  if (s === 'done' || s === 'completed') return 'done'
  if (s === 'idle' || s === 'ready') return 'idle'
  if (s === 'paused' || s === 'stopped' || s === 'offline' || s === 'killed') return 'idle'
  return 'idle'
}

function isFleetBridgedSession(session) {
  const id = String(session?.id ?? '')
  if (id.startsWith('fleet-')) return true
  if (session?.meta?.fleetRuntime) return true
  return false
}

function normalizeMember(spec = {}, livePane = null, metricsEntry = null) {
  const runtime = normalizeRuntime(
    spec.runtime ?? (livePane ? inferPaneRuntime(livePane) : null),
    'herdr',
  )
  const paneId = nonEmpty(spec.paneId) ?? nonEmpty(livePane?.id) ?? nonEmpty(livePane?.paneId) ?? null
  const sessionId = nonEmpty(spec.sessionId)
    ?? nonEmpty(livePane?.sessionId)
    ?? nonEmpty(livePane?.agent?.session?.sessionId)
    ?? (paneId && paneId.startsWith('dsh:') ? paneId.slice(4) : null)
    ?? (paneId && paneId.startsWith('acp:') ? paneId.slice(4) : null)
    ?? null
  const name = nonEmpty(spec.name)
    ?? nonEmpty(spec.label)
    ?? nonEmpty(livePane?.agent?.name)
    ?? nonEmpty(livePane?.title)
    ?? sessionId
    ?? paneId
    ?? 'member'
  const id = nonEmpty(spec.id) ?? paneId ?? sessionId ?? `mem-${name}`
  const role = spec.role === 'lead' ? 'lead' : 'teammate'
  const engineKind = nonEmpty(spec.engineKind)
    ?? nonEmpty(livePane?.agent?.kind)
    ?? (runtime === 'dsh-native' ? 'dsh' : runtime === 'dsh-subagent' ? 'dsh-subagent' : runtime)
  const status = normalizeStatus(livePane?.status ?? spec.status ?? 'idle')
  const cwd = nonEmpty(livePane?.foregroundCwd)
    ?? nonEmpty(livePane?.cwd)
    ?? nonEmpty(spec.cwd)
    ?? null
  const branch = nonEmpty(livePane?.branch)
    ?? nonEmpty(livePane?.gitMeta?.branch)
    ?? nonEmpty(spec.branch)
    ?? null
  const rawContextPercent = livePane?.metrics?.contextPercent
    ?? metricsEntry?.context?.percent
    ?? spec.contextPercent
  const contextPercent = typeof rawContextPercent === 'number' && Number.isFinite(rawContextPercent)
    ? Math.round(rawContextPercent * 10) / 10
    : null
  const rawCostUsd = livePane?.metrics?.costUsd
    ?? metricsEntry?.usage?.costUsd
    ?? spec.costUsd
  const costUsd = typeof rawCostUsd === 'number' && Number.isFinite(rawCostUsd)
    ? Math.round(rawCostUsd * 10000) / 10000
    : null

  return {
    id,
    paneId,
    sessionId,
    name,
    role,
    runtime,
    engineKind,
    status,
    currentTaskId: nonEmpty(spec.currentTaskId) ?? null,
    cwd,
    branch,
    contextPercent,
    costUsd,
    ...(nonEmpty(spec.label) ? { label: nonEmpty(spec.label) } : {}),
    ...(nonEmpty(spec.sessionTitle ?? livePane?.sessionBrief?.title ?? livePane?.sessionTitle)
      ? { sessionTitle: nonEmpty(spec.sessionTitle ?? livePane?.sessionBrief?.title ?? livePane?.sessionTitle) }
      : {}),
    ...(nonEmpty(spec.parentSessionId) ? { parentSessionId: nonEmpty(spec.parentSessionId) } : {}),
    ...(nonEmpty(spec.presetId) ? { presetId: nonEmpty(spec.presetId) } : {}),
    ...(Array.isArray(spec.defaultWriteScopes) ? { defaultWriteScopes: normalizeStringList(spec.defaultWriteScopes) } : {}),
    ...(nonEmpty(spec.spawnError) ? { spawnError: nonEmpty(spec.spawnError) } : {}),
  }
}

function writeJsonAtomicSync(filePath, payload) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${++atomicTempSeq}.tmp`)
  const text = JSON.stringify(payload, null, 2) + '\n'
  fs.writeFileSync(tmpPath, text, 'utf8')
  fs.renameSync(tmpPath, filePath)
}

function readJsonSafeSync(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    return isObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

function extractSessionEventInfo(session) {
  const info = {
    teamEnabled: false,
    teamModeSeen: false,
    title: nonEmpty(session?.meta?.title) ?? null,
    tasks: new Map(),
    messages: [],
    pendingApprovals: 0,
    contextPercent: null,
    costUsd: null,
    lastActivityAt: typeof session?.header?.createdAt === 'number' ? session.header.createdAt : null,
  }
  let events = []
  try {
    if (typeof session?.snapshotEvents === 'function') {
      const snap = session.snapshotEvents()
      if (Array.isArray(snap)) events = snap
    }
  } catch {
    events = []
  }

  const askedApprovals = new Set()
  const decidedApprovals = new Set()

  for (const ev of events) {
    if (!isObject(ev)) continue
    const type = nonEmpty(ev.type ?? ev.kind) ?? ''
    const ts = typeof ev.at === 'number' ? ev.at : (typeof ev.timestamp === 'number' ? ev.timestamp : null)
    if (ts !== null && (info.lastActivityAt === null || ts > info.lastActivityAt)) {
      info.lastActivityAt = ts
    }
    const data = isObject(ev.data) ? ev.data : (isObject(ev.payload) ? ev.payload : ev)

    if (type === 'session/title') {
      const title = nonEmpty(data.title ?? data.text)
      if (title) info.title = title
    } else if (type === 'team/mode') {
      info.teamModeSeen = true
      info.teamEnabled = data.enabled === true
    } else if (type === 'team/task/created' || type === 'team/task/updated' || type === 'team/task') {
      const rawTask = isObject(data.task) ? data.task : data
      const tid = nonEmpty(rawTask.id ?? rawTask.taskId)
      if (tid) {
        const prev = info.tasks.get(tid) ?? {
          id: tid,
          subject: tid,
          description: '',
          status: 'pending',
          ownerId: null,
          blockedBy: [],
          writeScopes: [],
          revision: 0,
          createdAt: ts,
          updatedAt: ts,
        }
        info.tasks.set(tid, {
          ...prev,
          ...(nonEmpty(rawTask.subject ?? rawTask.title) ? { subject: nonEmpty(rawTask.subject ?? rawTask.title) } : {}),
          ...(typeof rawTask.description === 'string' ? { description: rawTask.description } : {}),
          ...(rawTask.status !== undefined ? { status: normalizeTaskStatus(rawTask.status) } : {}),
          ...(rawTask.ownerId !== undefined || rawTask.owner !== undefined
            ? { ownerId: nonEmpty(rawTask.ownerId ?? rawTask.owner) }
            : {}),
          ...(Array.isArray(rawTask.blockedBy) ? { blockedBy: normalizeStringList(rawTask.blockedBy) } : {}),
          ...(Array.isArray(rawTask.writeScopes) ? { writeScopes: normalizeStringList(rawTask.writeScopes) } : {}),
          revision: Number.isInteger(rawTask.revision) ? rawTask.revision : prev.revision + 1,
          updatedAt: ts ?? prev.updatedAt,
        })
      }
    } else if (type === 'team/message' || type === 'subagent/message') {
      const msgText = nonEmpty(data.text ?? data.content ?? data.message)
      if (msgText) {
        info.messages.push({
          id: nonEmpty(ev.id) ?? `ev-msg-${info.messages.length + 1}`,
          sender: nonEmpty(data.sender ?? data.from) ?? 'lead',
          targetId: nonEmpty(data.targetId ?? data.to) ?? 'all',
          text: msgText,
          at: ts ?? Date.now(),
        })
      }
    } else if (type === 'approval/asked') {
      const aid = nonEmpty(data.id ?? ev.id)
      if (aid) askedApprovals.add(aid)
    } else if (type === 'approval/decided') {
      const aid = nonEmpty(data.id ?? data.approvalId ?? ev.id)
      if (aid) decidedApprovals.add(aid)
    } else if (type === 'usage' || type === 'turn/usage' || type === 'llm/usage') {
      if (typeof data.costUsd === 'number' && Number.isFinite(data.costUsd)) {
        info.costUsd = (info.costUsd ?? 0) + data.costUsd
      }
      if (typeof data.contextPercent === 'number' && Number.isFinite(data.contextPercent)) {
        info.contextPercent = data.contextPercent
      }
    }
  }

  for (const id of askedApprovals) {
    if (!decidedApprovals.has(id)) info.pendingApprovals += 1
  }
  if (info.messages.length > MAX_MESSAGES_PER_TEAM) {
    info.messages = info.messages.slice(-MAX_MESSAGES_PER_TEAM)
  }
  return info
}

/* -------------------------------------------------------------------------- TeamOrchestrator */

export class TeamOrchestrator {
  #ctx
  #service
  #metricsEngine
  #acp
  #workspaceSync
  #dshNative
  #botProvider = null
  #teamsPath
  #claudeTeamsDir
  #spawnSession
  #now
  #logger

  // Cordis optional host services (never read directly off strict-inject ctx without safeProp/inject).
  #agentTeams = null
  #subagents = null
  #sessions = null
  #agents = null
  #workspaceRegistry = null
  #disposers = []

  // Cross-engine managed teams (persisted atomically to #teamsPath).
  #managedTeams = new Map()
  // Ephemeral message rings for non-persisted teams (dsh-native / swarm), max 100 per team.
  #ephemeralMessages = new Map()
  // Local state overrides for dsh-native / swarm teams when host doesn't track pause/resume natively.
  #ephemeralState = new Map()
  #seq = 0

  constructor({
    ctx = null,
    service = null,
    metricsEngine = null,
    acp = null,
    workspaceSync = null,
    dshNative = null,
    botProvider = null,
    agentTeams = null,
    subagents = null,
    sessions = null,
    agents = null,
    workspaceRegistry = null,
    teamsPath = null,
    claudeTeamsDir = null,
    spawnSession = null,
    now = () => Date.now(),
    logger = null,
  } = {}) {
    this.#ctx = ctx
    this.#service = service
    this.#metricsEngine = metricsEngine
    this.#acp = acp
    this.#workspaceSync = workspaceSync
    this.#dshNative = dshNative
    this.#botProvider = botProvider ?? safeProp(ctx, 'botProvider')
    this.#teamsPath = nonEmpty(teamsPath) ?? fleetDataPath('teams.json')
    this.#claudeTeamsDir = claudeTeamsDir === false
      ? null
      : (nonEmpty(claudeTeamsDir) ?? path.join(os.homedir(), '.claude', 'teams'))
    this.#spawnSession = typeof spawnSession === 'function' ? spawnSession : null
    this.#now = typeof now === 'function' ? now : () => Date.now()
    this.#logger = logger ?? safeProp(ctx, 'logger')

    this.#agentTeams = agentTeams ?? safeProp(ctx, 'agentTeams')
    this.#subagents = subagents ?? safeProp(ctx, 'subagents')
    this.#sessions = sessions ?? safeProp(ctx, 'sessions')
    this.#agents = agents ?? safeProp(ctx, 'agents')
    this.#workspaceRegistry = workspaceRegistry ?? safeProp(ctx, 'workspaceRegistry')

    this.#attachCordisServices()
    this.#loadManagedTeams()
  }

  #attachCordisServices() {
    const injectFn = safeProp(this.#ctx, 'inject')
    if (typeof injectFn !== 'function') return

    const bindings = [
      ['agentTeams', (v) => { this.#agentTeams = v }],
      ['subagents', (v) => { this.#subagents = v }],
      ['sessions', (v) => { this.#sessions = v }],
      ['agents', (v) => { this.#agents = v }],
      ['workspaceRegistry', (v) => { this.#workspaceRegistry = v }],
    ]

    for (const [serviceName, setter] of bindings) {
      try {
        const dispose = injectFn.call(this.#ctx, [serviceName], (scopedCtx) => {
          const svc = safeProp(scopedCtx, serviceName)
          if (svc) setter(svc)
          return () => setter(null)
        })
        if (typeof dispose === 'function') this.#disposers.push(dispose)
      } catch {
        /* optional Cordis service unavailable on this host */
      }
    }
  }

  #nextId(prefix) {
    this.#seq += 1
    const rand = crypto.randomBytes(3).toString('hex')
    return `${prefix}-${this.#seq}-${rand}`
  }

  #loadManagedTeams() {
    this.#managedTeams.clear()
    const doc = readJsonSafeSync(this.#teamsPath)
    const list = Array.isArray(doc?.teams) ? doc.teams : []
    for (const raw of list) {
      if (!isObject(raw)) continue
      const id = nonEmpty(raw.id)
      if (!id) continue
      const normalized = this.#normalizeManagedTeam(raw)
      this.#managedTeams.set(id, normalized)
    }
  }

  #persistManagedTeams() {
    const payload = {
      version: 1,
      updatedAt: this.#now(),
      teams: [...this.#managedTeams.values()].map(cloneJson),
    }
    writeJsonAtomicSync(this.#teamsPath, payload)
  }

  #normalizeManagedTeam(raw) {
    const nowMs = this.#now()
    const id = nonEmpty(raw.id) ?? this.#nextId('team')
    const tasks = Array.isArray(raw.tasks)
      ? raw.tasks.filter(isObject).map((t, idx) => this.#normalizeTaskRecord(t, { teamId: id, fallbackId: `task-${idx + 1}`, nowMs }))
      : []
    const members = Array.isArray(raw.members)
      ? raw.members.filter(isObject).map((m) => normalizeMember(m))
      : []
    const messages = Array.isArray(raw.messages)
      ? raw.messages
        .filter(isObject)
        .slice(-MAX_MESSAGES_PER_TEAM)
        .map((m) => normalizeTeamMessage(m, { teamId: id, nowMs }))
        .filter(Boolean)
      : []
    const team = {
      id,
      source: 'fleet-managed',
      name: nonEmpty(raw.name) ?? id,
      description: typeof raw.description === 'string' ? raw.description : '',
      blueprintId: nonEmpty(raw.blueprintId) ?? null,
      status: nonEmpty(raw.status) ?? 'active',
      enabled: raw.enabled !== false,
      cwd: nonEmpty(raw.cwd) ?? null,
      worktree: raw.worktree === true,
      writeScopes: normalizeStringList(raw.writeScopes ?? []),
      members,
      tasks,
      messages,
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : nowMs,
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : nowMs,
    }
    this.#reconcileTaskDag(team, nowMs)
    return team
  }

  #normalizeTaskRecord(raw, { teamId = null, fallbackId = null, nowMs = this.#now() } = {}) {
    const id = nonEmpty(raw.id) ?? fallbackId ?? this.#nextId('task')
    const blockedBy = normalizeStringList(raw.blockedBy ?? [])
    const writeScopes = normalizeStringList(raw.writeScopes ?? raw.scopes ?? [])
    const status = normalizeTaskStatus(raw.status)
    return {
      id,
      teamId: nonEmpty(raw.teamId) ?? teamId,
      subject: nonEmpty(raw.subject ?? raw.title) ?? id,
      description: typeof raw.description === 'string' ? raw.description : '',
      status,
      ownerId: nonEmpty(raw.ownerId ?? raw.owner) ?? null,
      blockedBy,
      writeScopes,
      revision: Number.isInteger(raw.revision) && raw.revision >= 1 ? raw.revision : 1,
      warnings: Array.isArray(raw.warnings) ? [...raw.warnings] : [],
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : nowMs,
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : nowMs,
    }
  }

  /**
   * Auto-resolve DAG task readiness:
   * - `pending` tasks whose `blockedBy` dependencies are all `completed` transition to `ready`.
   * - `ready` tasks that gain an incomplete `blockedBy` dependency transition back to `pending`.
   * Returns list of newly unlocked task IDs.
   */
  #reconcileTaskDag(team, nowMs = this.#now(), { clearedDepsTaskId = null } = {}) {
    const byId = new Map()
    for (const task of team.tasks) byId.set(task.id, task)
    const unlocked = []

    for (const task of team.tasks) {
      if (task.status === 'completed' || task.status === 'in_progress') continue
      const deps = Array.isArray(task.blockedBy) ? task.blockedBy : []
      if (deps.length === 0) {
        if (task.status === 'pending' && clearedDepsTaskId && task.id === clearedDepsTaskId) {
          task.status = 'ready'
          task.revision = (task.revision || 0) + 1
          task.updatedAt = nowMs
          unlocked.push(task.id)
        }
        continue
      }
      const allDepsCompleted = deps.every((depId) => {
        const dep = byId.get(depId)
        return dep && dep.status === 'completed'
      })
      if (task.status === 'pending' && allDepsCompleted) {
        task.status = 'ready'
        task.revision = (task.revision || 0) + 1
        task.updatedAt = nowMs
        unlocked.push(task.id)
      } else if (task.status === 'ready' && !allDepsCompleted) {
        task.status = 'pending'
        task.revision = (task.revision || 0) + 1
        task.updatedAt = nowMs
      }
    }
    return unlocked
  }

  #syncMemberCurrentTasks(members, tasks) {
    const inProgressByOwner = new Map()
    for (const task of tasks) {
      if (task.status === 'in_progress' && task.ownerId) {
        inProgressByOwner.set(task.ownerId, task.id)
      }
    }
    return members.map((member) => {
      const currentTaskId = inProgressByOwner.get(member.id)
        ?? (member.sessionId ? inProgressByOwner.get(member.sessionId) : null)
        ?? (member.paneId ? inProgressByOwner.get(member.paneId) : null)
        ?? inProgressByOwner.get(member.name)
        ?? member.currentTaskId
        ?? null
      return { ...member, currentTaskId }
    })
  }

  #collectLiveContext() {
    const panes = []
    const seenPaneIds = new Set()
    const pushPane = (p) => {
      if (!isObject(p)) return
      const id = nonEmpty(p.id ?? p.paneId)
      if (!id || seenPaneIds.has(id)) return
      seenPaneIds.add(id)
      panes.push(p)
    }

    try {
      const servicePanes = this.#service?.state?.()?.panes
      if (Array.isArray(servicePanes)) {
        for (const p of servicePanes) pushPane(p)
      }
    } catch { /* ignore */ }

    try {
      const nativePanes = this.#dshNative?.listPanes?.()
      if (Array.isArray(nativePanes)) {
        for (const p of nativePanes) pushPane(p)
      }
    } catch { /* ignore */ }

    const paneById = new Map()
    const paneBySessionId = new Map()
    const paneByName = new Map()
    for (const p of panes) {
      const pid = nonEmpty(p.id ?? p.paneId)
      if (pid) paneById.set(pid, p)
      const sid = nonEmpty(p.sessionId ?? p.agent?.session?.sessionId)
      if (sid) paneBySessionId.set(sid, p)
      const aname = nonEmpty(p.agent?.name)
      if (aname) paneByName.set(aname, p)
    }

    const metricsByPaneId = new Map()
    let cachedMetrics = []
    try {
      const summary = this.#metricsEngine?.getCachedSummary?.()
      if (Array.isArray(summary)) {
        cachedMetrics = summary
        for (const m of summary) {
          if (m?.paneId) metricsByPaneId.set(String(m.paneId), m)
        }
      }
    } catch { /* ignore */ }

    return { panes, paneById, paneBySessionId, paneByName, cachedMetrics, metricsByPaneId }
  }

  #findLivePaneForMember(member, live) {
    if (member.paneId && live.paneById.has(member.paneId)) return live.paneById.get(member.paneId)
    if (member.sessionId && live.paneBySessionId.has(member.sessionId)) return live.paneBySessionId.get(member.sessionId)
    if (member.sessionId && live.paneById.has(`dsh:${member.sessionId}`)) return live.paneById.get(`dsh:${member.sessionId}`)
    if (member.sessionId && live.paneById.has(`acp:${member.sessionId}`)) return live.paneById.get(`acp:${member.sessionId}`)
    if (member.name && live.paneByName.has(member.name)) return live.paneByName.get(member.name)
    return null
  }

  /* -------------------------------------------------------------- Source 1: DSH Native Teams */

  #collectDshNativeTeams(live) {
    const teams = []
    const seenTeamRootIds = new Set()

    let sessionsList = []
    try {
      const raw = this.#sessions?.list?.()
      if (Array.isArray(raw)) sessionsList = raw.filter((s) => isObject(s) && nonEmpty(s.id) && !isFleetBridgedSession(s))
    } catch { sessionsList = [] }

    let agentsList = []
    try {
      const raw = this.#agents?.list?.()
      if (Array.isArray(raw)) agentsList = raw.filter((a) => isObject(a) && !isFleetBridgedSession(a.session ?? { id: a.id }))
    } catch { agentsList = [] }

    const agentBySessionId = new Map()
    for (const agent of agentsList) {
      const sid = nonEmpty(agent.session?.id ?? agent.id)
      if (sid) agentBySessionId.set(sid, agent)
      if (agent.session && nonEmpty(agent.session.id) && !sessionsList.some((s) => s.id === agent.session.id)) {
        sessionsList.push(agent.session)
      }
    }

    const sessionById = new Map()
    const childrenByRoot = new Map()
    for (const session of sessionsList) {
      sessionById.set(session.id, session)
    }

    // Resolve root session for every subagent session.
    for (const session of sessionsList) {
      const header = isObject(session.header) ? session.header : {}
      const parentId = nonEmpty(header.parentSessionId)
      const explicitRoot = nonEmpty(header.rootSessionId)
      const pathArr = Array.isArray(header.subagentPath) ? header.subagentPath.map(nonEmpty).filter(Boolean) : []
      let rootId = explicitRoot ?? (pathArr.length > 0 ? pathArr[0] : null)
      if (!rootId && parentId) {
        // Walk up parent chain safely (bounded to 16 hops to prevent cycles).
        let cur = parentId
        const visited = new Set([session.id])
        for (let hop = 0; hop < 16 && cur; hop += 1) {
          if (visited.has(cur)) break
          visited.add(cur)
          const parentSession = sessionById.get(cur)
          const nextParent = nonEmpty(parentSession?.header?.parentSessionId)
          if (!nextParent) {
            rootId = cur
            break
          }
          cur = nextParent
        }
        if (!rootId) rootId = parentId
      }
      if (!rootId && this.#subagents && typeof this.#subagents.rootOf === 'function') {
        try {
          const caller = agentBySessionId.get(session.id) ?? session
          const resolved = this.#subagents.rootOf(caller)
          const rid = nonEmpty(typeof resolved === 'string' ? resolved : resolved?.id ?? resolved?.session?.id)
          if (rid && rid !== session.id) rootId = rid
        } catch { /* ignore */ }
      }
      if (rootId && rootId !== session.id) {
        const list = childrenByRoot.get(rootId) ?? []
        list.push(session)
        childrenByRoot.set(rootId, list)
      }
    }

    // Build DSH native teams from host sessions.
    for (const session of sessionsList) {
      const header = isObject(session.header) ? session.header : {}
      const isSubagent = header.origin === 'subagent' || Boolean(nonEmpty(header.parentSessionId))
      if (isSubagent) continue

      const rootId = session.id
      if (seenTeamRootIds.has(rootId)) continue

      const caller = agentBySessionId.get(rootId) ?? session
      const eventInfo = extractSessionEventInfo(session)

      let projectionState = null
      try {
        if (typeof this.#agentTeams?.projection?.stateOf === 'function') {
          projectionState = this.#agentTeams.projection.stateOf(session) ?? null
        }
      } catch { projectionState = null }

      let apiEnabled = false
      try {
        if (typeof this.#agentTeams?.isEnabled === 'function') {
          apiEnabled = this.#agentTeams.isEnabled(caller) === true
        }
      } catch { apiEnabled = false }

      let apiTasks = []
      try {
        if (Array.isArray(projectionState?.tasks)) {
          apiTasks = projectionState.tasks
        } else if (typeof this.#agentTeams?.listTasks === 'function') {
          const listed = this.#agentTeams.listTasks(caller)
          if (Array.isArray(listed)) apiTasks = listed
        }
      } catch { apiTasks = [] }

      // Also read descendants from `ctx.subagents.listDescendants` when synchronous.
      const descendantsMap = new Map()
      for (const child of childrenByRoot.get(rootId) ?? []) {
        descendantsMap.set(child.id, child)
      }
      try {
        if (typeof this.#subagents?.listDescendants === 'function') {
          const desc = this.#subagents.listDescendants(rootId)
          if (Array.isArray(desc)) {
            for (const item of desc) {
              const sid = nonEmpty(typeof item === 'string' ? item : item?.id ?? item?.session?.id)
              if (!sid || sid === rootId) continue
              const resolvedSession = sessionById.get(sid)
                ?? (isObject(item?.session) ? item.session : (isObject(item) ? { id: sid, header: item.header ?? {}, meta: item.meta ?? {} } : { id: sid, header: {}, meta: {} }))
              if (!isFleetBridgedSession(resolvedSession)) {
                descendantsMap.set(sid, resolvedSession)
              }
            }
          }
        }
      } catch { /* ignore */ }

      const teamEnabled = Boolean(projectionState?.enabled === true || apiEnabled || eventInfo.teamEnabled)
      const rawTasks = apiTasks.length > 0 ? apiTasks : [...eventInfo.tasks.values()]
      const hasDescendants = descendantsMap.size > 0
      const hasNativeTeam = teamEnabled || rawTasks.length > 0 || hasDescendants
      if (!hasNativeTeam) continue

      seenTeamRootIds.add(rootId)
      const teamId = `dsh-team:${rootId}`
      const nowMs = this.#now()
      const tasks = rawTasks
        .filter(isObject)
        .map((t, idx) => this.#normalizeTaskRecord(t, { teamId, fallbackId: `dsh-task-${idx + 1}`, nowMs }))

      const tmpTeam = { tasks }
      this.#reconcileTaskDag(tmpTeam, nowMs)
      const conflicts = detectTeamWriteScopeConflicts(tmpTeam.tasks)
      const tasksWithWarnings = attachTaskWarnings(tmpTeam.tasks, conflicts)

      const makeDshMember = (sess, role) => {
        const sid = sess.id
        const paneId = `dsh:${sid}`
        const livePane = live.paneById.get(paneId) ?? live.paneBySessionId.get(sid) ?? null
        const metricsEntry = live.metricsByPaneId.get(paneId) ?? null
        const agent = agentBySessionId.get(sid) ?? null
        const ev = sid === rootId ? eventInfo : extractSessionEventInfo(sess)
        const liveStatus = ev.pendingApprovals > 0
          ? 'blocked'
          : (livePane?.status ?? agent?.status ?? 'idle')
        return normalizeMember({
          id: paneId,
          paneId,
          sessionId: sid,
          name: nonEmpty(sess.meta?.title) ?? ev.title ?? nonEmpty(livePane?.title) ?? (role === 'lead' ? `Lead · ${sid.slice(0, 8)}` : `Sub · ${sid.slice(0, 8)}`),
          role,
          runtime: role === 'lead' ? 'dsh-native' : 'dsh-subagent',
          engineKind: role === 'lead' ? 'dsh' : 'dsh-subagent',
          status: liveStatus,
          cwd: nonEmpty(sess.header?.cwd) ?? nonEmpty(livePane?.cwd) ?? null,
          branch: nonEmpty(livePane?.branch) ?? null,
          contextPercent: ev.contextPercent,
          costUsd: ev.costUsd,
          ...(role === 'teammate' ? { parentSessionId: nonEmpty(sess.header?.parentSessionId) ?? rootId } : {}),
        }, livePane, metricsEntry)
      }

      const rawMembers = [
        makeDshMember(session, 'lead'),
        ...[...descendantsMap.values()].map((sub) => makeDshMember(sub, 'teammate')),
      ]
      const members = this.#syncMemberCurrentTasks(rawMembers, tasksWithWarnings)

      const localOverride = this.#ephemeralState.get(teamId) ?? null
      const status = localOverride?.status
        ?? (teamEnabled || members.some((m) => m.status === 'working') ? 'active' : 'paused')
      const localMessages = this.#ephemeralMessages.get(teamId) ?? []
      const messages = [...eventInfo.messages, ...localMessages].slice(-MAX_MESSAGES_PER_TEAM)

      teams.push({
        id: teamId,
        source: 'dsh-native',
        name: eventInfo.title ?? nonEmpty(session.meta?.title) ?? `DSH 原生编队 · ${rootId.slice(0, 8)}`,
        description: 'DSH 原生 Agent Team 与子代理树',
        blueprintId: null,
        rootSessionId: rootId,
        status,
        enabled: localOverride?.enabled ?? teamEnabled,
        cwd: nonEmpty(session.header?.cwd) ?? members[0]?.cwd ?? null,
        worktree: false,
        writeScopes: [...new Set(tasksWithWarnings.flatMap((t) => t.writeScopes))],
        members,
        tasks: tasksWithWarnings,
        messages,
        writeScopeConflicts: conflicts,
        createdAt: typeof header.createdAt === 'number' ? header.createdAt : nowMs,
        updatedAt: eventInfo.lastActivityAt ?? nowMs,
      })
    }

    // Fallback: also synthesize DSH native teams from live `dsh-native` / `dsh-subagent` panes if host `ctx.sessions` wasn't injected.
    const dshPanesByTeam = new Map()
    for (const pane of live.panes) {
      const rt = inferPaneRuntime(pane)
      if (rt !== 'dsh-native' && rt !== 'dsh-subagent') continue
      const sid = nonEmpty(pane.sessionId) ?? String(pane.id).replace(/^dsh:/, '')
      const rootSid = nonEmpty(pane.rootSessionId) ?? nonEmpty(pane.parentSessionId) ?? sid
      if (seenTeamRootIds.has(rootSid)) continue
      const explicitTeamId = nonEmpty(pane.teamId)
      if (!explicitTeamId && !nonEmpty(pane.parentSessionId)) continue
      const key = explicitTeamId ?? `dsh-team:${rootSid}`
      const list = dshPanesByTeam.get(key) ?? []
      list.push(pane)
      dshPanesByTeam.set(key, list)
    }

    for (const [teamId, groupPanes] of dshPanesByTeam.entries()) {
      const leadPane = groupPanes.find((p) => p.teamRole === 'lead' || inferPaneRuntime(p) === 'dsh-native') ?? groupPanes[0]
      const rootSid = nonEmpty(leadPane?.sessionId) ?? String(leadPane?.id ?? '').replace(/^dsh:/, '')
      if (seenTeamRootIds.has(rootSid)) continue
      seenTeamRootIds.add(rootSid)
      const nowMs = this.#now()
      const members = groupPanes.map((pane) => {
        const rt = inferPaneRuntime(pane)
        const role = pane === leadPane || pane.teamRole === 'lead' ? 'lead' : 'teammate'
        return normalizeMember({
          id: pane.id,
          paneId: pane.id,
          sessionId: nonEmpty(pane.sessionId) ?? String(pane.id).replace(/^dsh:/, ''),
          name: nonEmpty(pane.title) ?? nonEmpty(pane.agent?.display) ?? pane.id,
          role,
          runtime: rt,
          engineKind: nonEmpty(pane.agent?.kind) ?? (rt === 'dsh-subagent' ? 'dsh-subagent' : 'dsh'),
          status: pane.status,
          cwd: pane.cwd,
          branch: pane.branch,
          parentSessionId: pane.parentSessionId,
        }, pane, live.metricsByPaneId.get(pane.id) ?? null)
      })
      const localOverride = this.#ephemeralState.get(teamId) ?? null
      const messages = [...(this.#ephemeralMessages.get(teamId) ?? [])].slice(-MAX_MESSAGES_PER_TEAM)
      teams.push({
        id: teamId,
        source: 'dsh-native',
        name: nonEmpty(leadPane?.title) ?? `DSH 原生编队 · ${rootSid.slice(0, 8)}`,
        description: '从 DSH 原生会话与子代理推断的编队',
        blueprintId: null,
        rootSessionId: rootSid || null,
        status: localOverride?.status ?? 'active',
        enabled: localOverride?.enabled ?? true,
        cwd: nonEmpty(leadPane?.cwd) ?? null,
        worktree: false,
        writeScopes: [],
        members,
        tasks: [],
        messages,
        writeScopeConflicts: [],
        createdAt: nowMs,
        updatedAt: nowMs,
      })
    }

    return teams
  }

  /* -------------------------------------------------------------- Source 2: Swarm Teams */

  #collectSwarmTeams(live, coveredTeamIds = new Set()) {
    const teams = []
    const seenIds = new Set(coveredTeamIds)
    const nowMs = this.#now()

    // 2a. Read `~/.claude/teams/<name>/config.json` safely if directory exists.
    if (this.#claudeTeamsDir) {
      let dirEntries = []
      try {
        if (fs.existsSync(this.#claudeTeamsDir)) {
          dirEntries = fs.readdirSync(this.#claudeTeamsDir, { withFileTypes: true }).slice(0, MAX_SWARM_DIRS)
        }
      } catch { dirEntries = [] }

      for (const entry of dirEntries) {
        if (!entry.isDirectory?.()) continue
        const dirName = entry.name
        const teamDir = path.join(this.#claudeTeamsDir, dirName)
        const cfg = readJsonSafeSync(path.join(teamDir, 'config.json'))
          ?? readJsonSafeSync(path.join(teamDir, 'team.json'))
        if (!cfg) continue

        const teamId = `swarm:${nonEmpty(cfg.id) ?? dirName}`
        if (seenIds.has(teamId)) continue
        seenIds.add(teamId)

        const rawMembers = Array.isArray(cfg.members) ? cfg.members.filter(isObject) : []
        const members = rawMembers.map((m, idx) => {
          const mName = nonEmpty(m.name ?? m.agentName ?? m.agentId) ?? `worker-${idx + 1}`
          const matchedPane = (nonEmpty(m.paneId) ? live.paneById.get(nonEmpty(m.paneId)) : null)
            ?? live.paneByName.get(mName)
            ?? (nonEmpty(m.sessionId) ? live.paneBySessionId.get(nonEmpty(m.sessionId)) : null)
            ?? null
          const isLead = m.role === 'lead' || m.agentType === 'team-lead' || idx === 0
          return normalizeMember({
            id: nonEmpty(m.agentId ?? m.id) ?? `${teamId}:${mName}`,
            paneId: nonEmpty(m.paneId) ?? nonEmpty(matchedPane?.id) ?? null,
            sessionId: nonEmpty(m.sessionId) ?? nonEmpty(matchedPane?.sessionId) ?? null,
            name: mName,
            role: isLead ? 'lead' : 'teammate',
            runtime: matchedPane ? inferPaneRuntime(matchedPane) : normalizeRuntime(m.runtime, 'herdr'),
            engineKind: nonEmpty(m.agentType ?? m.engineKind ?? m.model) ?? nonEmpty(matchedPane?.agent?.kind) ?? 'claude',
            status: matchedPane?.status ?? m.status ?? 'idle',
            cwd: nonEmpty(m.cwd) ?? nonEmpty(matchedPane?.cwd) ?? null,
            branch: nonEmpty(m.branch) ?? nonEmpty(matchedPane?.branch) ?? null,
          }, matchedPane, matchedPane ? live.metricsByPaneId.get(matchedPane.id) ?? null : null)
        })

        // Optional tasks from `config.tasks` or sibling `tasks.json`.
        const tasksFile = readJsonSafeSync(path.join(teamDir, 'tasks.json'))
        const rawTasks = Array.isArray(cfg.tasks)
          ? cfg.tasks
          : (Array.isArray(tasksFile?.tasks) ? tasksFile.tasks : (Array.isArray(tasksFile) ? tasksFile : []))
        const tasks = rawTasks
          .filter(isObject)
          .map((t, idx) => this.#normalizeTaskRecord(t, { teamId, fallbackId: `swarm-task-${idx + 1}`, nowMs }))
        const tmpTeam = { tasks }
        this.#reconcileTaskDag(tmpTeam, nowMs)
        const conflicts = detectTeamWriteScopeConflicts(tmpTeam.tasks)
        const tasksWithWarnings = attachTaskWarnings(tmpTeam.tasks, conflicts)
        const syncedMembers = this.#syncMemberCurrentTasks(members, tasksWithWarnings)
        const localOverride = this.#ephemeralState.get(teamId) ?? null
        const messages = [...(this.#ephemeralMessages.get(teamId) ?? [])].slice(-MAX_MESSAGES_PER_TEAM)

        const swarmCwd = syncedMembers[0]?.cwd ?? nonEmpty(cfg.cwd) ?? null
        teams.push({
          id: teamId,
          source: 'swarm',
          name: deriveReadableSwarmName({
            explicitName: nonEmpty(cfg.name),
            dirName,
            members: syncedMembers,
            cwd: swarmCwd,
            fallback: dirName,
          }),
          description: nonEmpty(cfg.description) ?? 'Claude Swarm 编队配置',
          blueprintId: null,
          status: localOverride?.status ?? (syncedMembers.some((m) => m.status === 'working') ? 'active' : 'idle'),
          enabled: localOverride?.enabled ?? true,
          cwd: swarmCwd,
          worktree: false,
          writeScopes: [...new Set(tasksWithWarnings.flatMap((t) => t.writeScopes))],
          members: syncedMembers,
          isSoloSwarm: syncedMembers.length <= 1,
          tasks: tasksWithWarnings,
          messages,
          writeScopeConflicts: conflicts,
          createdAt: typeof cfg.createdAt === 'number' ? cfg.createdAt : nowMs,
          updatedAt: nowMs,
        })
      }
    }

    // 2b. Infer active Swarm teams from `metricsEngine.getCachedSummary()` (`entry.swarm`).
    for (const entry of live.cachedMetrics) {
      const swarm = entry?.swarm
      if (!isObject(swarm)) continue
      const taskEntries = isObject(swarm.tasks) ? Object.entries(swarm.tasks) : []
      if (!swarm.active && taskEntries.length === 0 && !(swarm.workerCount > 0)) continue

      const leadPane = live.paneById.get(entry.paneId) ?? null
      const teamId = `swarm:pane:${entry.paneId}`
      if (seenIds.has(teamId)) continue
      seenIds.add(teamId)

      const leadMember = normalizeMember({
        id: entry.paneId,
        paneId: entry.paneId,
        name: nonEmpty(leadPane?.title) ?? nonEmpty(entry.label) ?? entry.paneId,
        role: 'lead',
        runtime: leadPane ? inferPaneRuntime(leadPane) : 'herdr',
        engineKind: nonEmpty(entry.agentKind) ?? nonEmpty(leadPane?.agent?.kind) ?? 'agy',
        status: leadPane?.status ?? (swarm.active ? 'working' : 'idle'),
        cwd: nonEmpty(leadPane?.cwd) ?? null,
      }, leadPane, entry)

      const members = [leadMember]
      const tasks = []
      let idx = 0
      for (const [workerName, taskDesc] of taskEntries) {
        idx += 1
        const workerPane = live.paneByName.get(workerName)
          ?? live.panes.find((p) => p.id !== entry.paneId && (p.agent?.name === workerName || p.title?.includes(workerName)))
          ?? null
        const memberId = workerPane?.id ?? `${teamId}:worker:${workerName}`
        const taskId = `swarm-t-${idx}`
        members.push(normalizeMember({
          id: memberId,
          paneId: workerPane?.id ?? null,
          sessionId: workerPane?.sessionId ?? null,
          name: workerName,
          role: 'teammate',
          runtime: workerPane ? inferPaneRuntime(workerPane) : 'herdr',
          engineKind: nonEmpty(workerPane?.agent?.kind) ?? nonEmpty(entry.agentKind) ?? 'agy',
          status: workerPane?.status ?? (swarm.active ? 'working' : 'idle'),
          currentTaskId: swarm.active ? taskId : null,
          cwd: nonEmpty(workerPane?.cwd) ?? leadMember.cwd,
        }, workerPane, workerPane ? live.metricsByPaneId.get(workerPane.id) ?? null : null))

        tasks.push(this.#normalizeTaskRecord({
          id: taskId,
          teamId,
          subject: nonEmpty(taskDesc) ?? workerName,
          description: typeof taskDesc === 'string' ? taskDesc : '',
          status: swarm.active ? 'in_progress' : 'completed',
          ownerId: memberId,
          blockedBy: [],
          writeScopes: [],
        }, { teamId, nowMs }))
      }

      const conflicts = detectTeamWriteScopeConflicts(tasks)
      const tasksWithWarnings = attachTaskWarnings(tasks, conflicts)
      const localOverride = this.#ephemeralState.get(teamId) ?? null
      const messages = [...(this.#ephemeralMessages.get(teamId) ?? [])].slice(-MAX_MESSAGES_PER_TEAM)

      const syncedMembers = this.#syncMemberCurrentTasks(members, tasksWithWarnings)
      teams.push({
        id: teamId,
        source: 'swarm',
        name: deriveReadableSwarmName({
          explicitName: nonEmpty(swarm.goal?.title),
          leadPane,
          members: syncedMembers,
          cwd: leadMember.cwd,
          fallback: `Swarm 编队 · ${leadMember.name}`,
        }),
        description: nonEmpty(swarm.goal?.line) ?? '活跃 Swarm 多代理协同编队',
        blueprintId: null,
        status: localOverride?.status ?? (swarm.active ? 'active' : 'idle'),
        enabled: localOverride?.enabled ?? true,
        cwd: leadMember.cwd,
        worktree: false,
        writeScopes: [],
        members: syncedMembers,
        isSoloSwarm: syncedMembers.length <= 1,
        tasks: tasksWithWarnings,
        messages,
        writeScopeConflicts: conflicts,
        createdAt: nowMs,
        updatedAt: entry.updatedAt ?? nowMs,
      })
    }

    // 2c. Infer Swarm / ACP subagent groups from `service.state().panes`.
    const inferredGroups = new Map()
    for (const pane of live.panes) {
      const rt = inferPaneRuntime(pane)
      if (rt === 'dsh-native' || rt === 'dsh-subagent') continue
      const swarmKey = nonEmpty(pane.swarmId)
        ?? nonEmpty(pane.swarm?.id)
        ?? (nonEmpty(pane.teamId) && !this.#managedTeams.has(nonEmpty(pane.teamId)) ? nonEmpty(pane.teamId) : null)
        ?? (rt === 'acp' && nonEmpty(pane.parentSessionId) ? `acp-group:${nonEmpty(pane.parentSessionId)}` : null)
        ?? (pane.agent?.kind === 'swarm' || /^swarm[-_]/i.test(String(pane.agent?.name ?? '')) ? 'swarm-workers' : null)
      if (!swarmKey) continue
      const groupId = swarmKey.startsWith('swarm:') ? swarmKey : `swarm:${swarmKey}`
      if (seenIds.has(groupId)) continue
      const list = inferredGroups.get(groupId) ?? []
      list.push(pane)
      inferredGroups.set(groupId, list)
    }

    for (const [groupId, groupPanes] of inferredGroups.entries()) {
      if (seenIds.has(groupId)) continue
      seenIds.add(groupId)
      const leadPane = groupPanes.find((p) => p.teamRole === 'lead' || !p.parentSessionId) ?? groupPanes[0]
      const members = groupPanes.map((pane, idx) => normalizeMember({
        id: pane.id,
        paneId: pane.id,
        sessionId: nonEmpty(pane.sessionId) ?? null,
        name: nonEmpty(pane.agent?.name) ?? nonEmpty(pane.title) ?? pane.id,
        role: pane === leadPane && idx === 0 ? 'lead' : (pane.teamRole === 'lead' ? 'lead' : 'teammate'),
        runtime: inferPaneRuntime(pane),
        engineKind: nonEmpty(pane.agent?.kind) ?? inferPaneRuntime(pane),
        status: pane.status,
        cwd: pane.cwd,
        branch: pane.branch,
      }, pane, live.metricsByPaneId.get(pane.id) ?? null))
      const localOverride = this.#ephemeralState.get(groupId) ?? null
      const messages = [...(this.#ephemeralMessages.get(groupId) ?? [])].slice(-MAX_MESSAGES_PER_TEAM)
      const inferredCwd = members[0]?.cwd ?? null
      teams.push({
        id: groupId,
        source: 'swarm',
        name: deriveReadableSwarmName({
          explicitName: nonEmpty(leadPane?.swarm?.title),
          leadPane,
          members,
          cwd: inferredCwd,
          fallback: `活跃 Swarm / ACP 编队 (${members.length})`,
        }),
        description: '从当前活跃会话与 ACP 子代理推断的编队',
        blueprintId: null,
        status: localOverride?.status ?? (members.some((m) => m.status === 'working') ? 'active' : 'idle'),
        enabled: localOverride?.enabled ?? true,
        cwd: inferredCwd,
        worktree: false,
        writeScopes: [],
        members,
        isSoloSwarm: members.length <= 1,
        tasks: [],
        messages,
        writeScopeConflicts: [],
        createdAt: nowMs,
        updatedAt: nowMs,
      })
    }

    return teams
  }

  /* -------------------------------------------------------------- Source 3: Fleet-Managed Teams */

  #collectManagedTeams(live) {
    const out = []
    for (const team of this.#managedTeams.values()) {
      const conflicts = detectTeamWriteScopeConflicts(team.tasks)
      const tasksWithWarnings = attachTaskWarnings(team.tasks, conflicts)
      const enrichedMembers = team.members.map((member) => {
        const livePane = this.#findLivePaneForMember(member, live)
        const metricsEntry = livePane ? live.metricsByPaneId.get(livePane.id) ?? null : null
        return normalizeMember(member, livePane, metricsEntry)
      })
      const members = this.#syncMemberCurrentTasks(enrichedMembers, tasksWithWarnings)
      out.push({
        ...cloneJson(team),
        members,
        tasks: tasksWithWarnings,
        messages: cloneJson(team.messages.slice(-MAX_MESSAGES_PER_TEAM)),
        writeScopeConflicts: conflicts,
      })
    }
    return out
  }

  /* -------------------------------------------------------------- Public Read API */

  snapshot() {
    const live = this.#collectLiveContext()
    const dshTeams = this.#collectDshNativeTeams(live)
    const managedTeams = this.#collectManagedTeams(live)
    const coveredIds = new Set([...dshTeams.map((t) => t.id), ...managedTeams.map((t) => t.id)])
    const swarmTeams = this.#collectSwarmTeams(live, coveredIds)

    const teams = [...dshTeams, ...swarmTeams, ...managedTeams].map((team) => ({
      ...team,
      isSoloSwarm: team.source === 'swarm' && (Array.isArray(team.members) ? team.members.length : 0) <= 1,
    }))
    const writeScopeConflicts = teams.flatMap((t) => t.writeScopeConflicts ?? [])

    let activeTeams = 0
    let pausedTeams = 0
    let totalMembers = 0
    let activeMembers = 0
    let totalTasks = 0
    let pendingTasks = 0
    let readyTasks = 0
    let inProgressTasks = 0
    let completedTasks = 0
    const bySource = { 'dsh-native': 0, swarm: 0, 'fleet-managed': 0 }

    for (const team of teams) {
      if (team.source in bySource) bySource[team.source] += 1
      if (team.status === 'paused' || team.status === 'disabled') pausedTeams += 1
      else activeTeams += 1

      totalMembers += team.members.length
      activeMembers += team.members.filter((m) => m.status === 'working' || m.status === 'blocked').length

      for (const task of team.tasks) {
        totalTasks += 1
        if (task.status === 'pending') pendingTasks += 1
        else if (task.status === 'ready') readyTasks += 1
        else if (task.status === 'in_progress') inProgressTasks += 1
        else if (task.status === 'completed') completedTasks += 1
      }
    }

    return {
      ok: true,
      teams,
      blueprints: TEAM_BLUEPRINTS.map(cloneJson),
      writeScopeConflicts,
      summary: {
        totalTeams: teams.length,
        activeTeams,
        pausedTeams,
        totalMembers,
        activeMembers,
        totalTasks,
        pendingTasks,
        readyTasks,
        inProgressTasks,
        completedTasks,
        conflictCount: writeScopeConflicts.length,
        bySource,
      },
      updatedAt: this.#now(),
    }
  }

  getTeam(teamId) {
    const cleanId = nonEmpty(teamId)
    if (!cleanId) return null
    const snap = this.snapshot()
    return snap.teams.find((t) => t.id === cleanId) ?? null
  }

  /* -------------------------------------------------------------- Public Write / Mutation API */

  async createTeam({
    id = null,
    name = null,
    description = '',
    blueprintId = null,
    cwd = null,
    worktree = false,
    members = null,
    writeScopes = [],
    tasks = [],
    spawn = false,
  } = {}) {
    const cleanBlueprintId = nonEmpty(blueprintId)
    const blueprint = cleanBlueprintId
      ? TEAM_BLUEPRINTS.find((bp) => bp.id === cleanBlueprintId) ?? null
      : null
    if (cleanBlueprintId && !blueprint) {
      return { ok: false, reason: 'unknown-blueprint', message: `未知编队蓝图：${cleanBlueprintId}` }
    }

    const teamName = nonEmpty(name) ?? blueprint?.name ?? null
    if (!teamName) {
      return { ok: false, reason: 'invalid-request', message: '编队名称或蓝图 blueprintId 不能为空' }
    }

    const nowMs = this.#now()
    const teamId = nonEmpty(id) ?? this.#nextId('team')
    const teamCwd = nonEmpty(cwd) ?? null
    const useWorktree = worktree === true
    const rawMemberSpecs = Array.isArray(members) && members.length > 0
      ? members.filter(isObject)
      : (blueprint ? blueprint.members.map(cloneJson) : [{ name: 'lead', role: 'lead', runtime: 'dsh-native', engineKind: 'dsh' }])

    const builtMembers = []
    for (let i = 0; i < rawMemberSpecs.length; i += 1) {
      const spec = rawMemberSpecs[i]
      const mName = nonEmpty(spec.name ?? spec.label) ?? `member-${i + 1}`
      const runtime = normalizeRuntime(spec.runtime, 'herdr')
      const engineKind = nonEmpty(spec.engineKind) ?? (runtime === 'dsh-native' ? 'dsh' : runtime === 'dsh-subagent' ? 'dsh-subagent' : runtime)
      const memberRecord = {
        id: nonEmpty(spec.id) ?? `${teamId}:${mName}`,
        paneId: nonEmpty(spec.paneId) ?? null,
        sessionId: nonEmpty(spec.sessionId) ?? null,
        name: mName,
        label: nonEmpty(spec.label) ?? mName,
        role: spec.role === 'lead' || (i === 0 && !rawMemberSpecs.some((x) => x.role === 'lead')) ? 'lead' : 'teammate',
        runtime,
        engineKind,
        status: nonEmpty(spec.status) ?? 'idle',
        currentTaskId: null,
        cwd: nonEmpty(spec.cwd) ?? teamCwd,
        branch: nonEmpty(spec.branch) ?? (useWorktree ? `team/${teamId.slice(-8)}-${mName}` : null),
        contextPercent: typeof spec.contextPercent === 'number' ? spec.contextPercent : null,
        costUsd: typeof spec.costUsd === 'number' ? spec.costUsd : null,
        ...(nonEmpty(spec.presetId) ? { presetId: nonEmpty(spec.presetId) } : {}),
        ...(Array.isArray(spec.defaultWriteScopes) ? { defaultWriteScopes: normalizeStringList(spec.defaultWriteScopes) } : {}),
      }

      if (spawn === true || spec.spawn === true) {
        const spawned = await this.#trySpawnMember(teamId, memberRecord, { cwd: memberRecord.cwd, worktree: useWorktree })
        if (spawned?.paneId) memberRecord.paneId = spawned.paneId
        if (spawned?.sessionId) memberRecord.sessionId = spawned.sessionId
        if (spawned?.status) memberRecord.status = spawned.status
        if (spawned?.cwd) memberRecord.cwd = spawned.cwd
        if (spawned?.branch) memberRecord.branch = spawned.branch
        if (spawned?.error) memberRecord.spawnError = spawned.error
      }

      builtMembers.push(normalizeMember(memberRecord))
    }

    const team = this.#normalizeManagedTeam({
      id: teamId,
      name: teamName,
      description: nonEmpty(description) ?? blueprint?.description ?? '',
      blueprintId: blueprint?.id ?? null,
      status: 'active',
      enabled: true,
      cwd: teamCwd,
      worktree: useWorktree,
      writeScopes: normalizeStringList(writeScopes),
      members: builtMembers,
      tasks: Array.isArray(tasks) ? tasks : [],
      messages: [],
      createdAt: nowMs,
      updatedAt: nowMs,
    })

    this.#managedTeams.set(team.id, team)
    this.#persistManagedTeams()

    const hydrated = this.getTeam(team.id) ?? team
    return {
      ok: true,
      team: hydrated,
    }
  }

  async #trySpawnMember(teamId, member, { cwd = null, worktree = false } = {}) {
    try {
      if (this.#spawnSession) {
        const res = await this.#spawnSession({ teamId, member, cwd, worktree })
        if (isObject(res)) {
          return {
            paneId: nonEmpty(res.paneId ?? res.pane?.id ?? res.id),
            sessionId: nonEmpty(res.sessionId ?? res.pane?.sessionId),
            status: nonEmpty(res.status ?? res.pane?.status) ?? 'working',
            cwd: nonEmpty(res.cwd ?? res.pane?.cwd),
            branch: nonEmpty(res.branch ?? res.worktree),
            error: res.ok === false ? (nonEmpty(res.message) ?? nonEmpty(res.reason) ?? 'spawn failed') : null,
          }
        }
      }
      if (member.runtime === 'herdr') {
        if (typeof this.#service?.spawn === 'function' && cwd) {
          const res = await this.#service.spawn({
            kind: member.engineKind || 'claude',
            cwd,
            name: member.name,
            worktree,
          })
          if (isObject(res) && res.ok !== false) {
            return {
              paneId: nonEmpty(res.pane?.id ?? res.paneId),
              status: 'working',
              cwd: nonEmpty(res.cwd ?? res.pane?.cwd),
              branch: nonEmpty(res.worktree),
            }
          }
        }
        return null
      }
      if (member.runtime === 'acp' && this.#workspaceSync && typeof this.#workspaceSync.spawnSession === 'function') {
        const res = await this.#workspaceSync.spawnSession({
          engine: 'acp',
          origin: 'team',
          agentKind: member.engineKind,
          presetId: member.presetId ?? member.engineKind,
          cwd,
          workspacePath: cwd,
          name: member.name,
          worktree,
          confirm: true,
        })
        if (isObject(res) && res.ok !== false) {
          return {
            paneId: nonEmpty(res.paneId ?? res.pane?.id ?? res.id),
            sessionId: nonEmpty(res.sessionId ?? res.binding?.sessionId),
            status: 'working',
            cwd: nonEmpty(res.cwd ?? res.pane?.cwd),
            branch: nonEmpty(res.worktree),
          }
        }
      }
      if (member.runtime === 'acp' && typeof this.#acp?.connect === 'function') {
        const res = await this.#acp.connect({
          presetId: member.presetId ?? member.engineKind,
          cwd,
          origin: 'team',
          title: `${member.name} (${teamId})`,
        })
        if (isObject(res) && res.ok !== false) {
          return {
            paneId: nonEmpty(res.paneId ?? res.session?.id ?? res.id),
            sessionId: nonEmpty(res.sessionId ?? res.session?.sessionId),
            status: 'working',
          }
        }
      }
    } catch (error) {
      this.#logger?.warn?.('team-orchestrator: spawn member %s failed: %s', member.name, String(error?.message ?? error))
      return { error: String(error?.message ?? error) }
    }
    return null
  }

  #resolveDshNativeCaller(teamId) {
    const rootId = teamId.startsWith('dsh-team:') ? teamId.slice('dsh-team:'.length) : teamId
    try {
      const agent = this.#agents?.get?.(rootId)
      if (agent) return { rootId, caller: agent, session: agent.session ?? this.#sessions?.get?.(rootId) ?? null }
    } catch { /* ignore */ }
    try {
      const session = this.#sessions?.get?.(rootId)
      if (session) return { rootId, caller: session, session }
    } catch { /* ignore */ }
    return { rootId, caller: null, session: null }
  }

  async createTask(teamId, {
    id = null,
    subject = null,
    description = '',
    ownerId = null,
    owner = null,
    blockedBy = [],
    writeScopes = [],
    status = null,
  } = {}) {
    const cleanTeamId = nonEmpty(teamId)
    const cleanSubject = nonEmpty(subject)
    if (!cleanTeamId || !cleanSubject) {
      return { ok: false, reason: 'invalid-request', message: 'teamId 和任务标题 subject 不能为空' }
    }

    const nowMs = this.#now()
    const cleanOwnerId = nonEmpty(ownerId ?? owner)
    const deps = normalizeStringList(blockedBy)
    const scopes = normalizeStringList(writeScopes)

    // Fleet-managed team
    const managed = this.#managedTeams.get(cleanTeamId)
    if (managed) {
      const requestedStatus = status ? normalizeTaskStatus(status) : null
      const task = this.#normalizeTaskRecord({
        id: nonEmpty(id) ?? this.#nextId('task'),
        teamId: managed.id,
        subject: cleanSubject,
        description: typeof description === 'string' ? description : '',
        status: requestedStatus ?? (deps.length > 0 ? 'pending' : 'ready'),
        ownerId: cleanOwnerId,
        blockedBy: deps,
        writeScopes: scopes,
        revision: 1,
        createdAt: nowMs,
        updatedAt: nowMs,
      }, { teamId: managed.id, nowMs })

      managed.tasks.push(task)
      const unlockedTaskIds = this.#reconcileTaskDag(managed, nowMs)
      const conflicts = detectTeamWriteScopeConflicts(managed.tasks)
      managed.tasks = attachTaskWarnings(managed.tasks, conflicts)
      managed.members = this.#syncMemberCurrentTasks(managed.members, managed.tasks)
      managed.updatedAt = nowMs
      this.#persistManagedTeams()

      const saved = managed.tasks.find((t) => t.id === task.id) ?? task
      return {
        ok: true,
        teamId: managed.id,
        task: cloneJson(saved),
        unlockedTaskIds,
        writeScopeConflicts: conflicts,
      }
    }

    // DSH Native team delegation
    const existing = this.getTeam(cleanTeamId)
    if (!existing) {
      return { ok: false, reason: 'unknown-team', message: `未找到编队：${cleanTeamId}` }
    }
    if (existing.source === 'dsh-native' && this.#agentTeams && typeof this.#agentTeams.createTask === 'function') {
      const { caller } = this.#resolveDshNativeCaller(cleanTeamId)
      const payload = {
        subject: cleanSubject,
        description: typeof description === 'string' ? description : '',
        owner: cleanOwnerId,
        ownerId: cleanOwnerId,
        blockedBy: deps,
        writeScopes: scopes,
      }
      try {
        const delegated = await this.#agentTeams.createTask(caller, payload)
        const task = this.#normalizeTaskRecord(
          isObject(delegated) ? { ...payload, ...delegated } : payload,
          { teamId: cleanTeamId, nowMs },
        )
        const refreshed = this.getTeam(cleanTeamId)
        return {
          ok: true,
          teamId: cleanTeamId,
          delegated: true,
          task,
          unlockedTaskIds: [],
          writeScopeConflicts: refreshed?.writeScopeConflicts ?? [],
        }
      } catch (error) {
        return { ok: false, reason: 'dsh-team-error', message: String(error?.message ?? error) }
      }
    }

    return { ok: false, reason: 'unsupported', message: `编队 ${cleanTeamId}（${existing.source}）不支持直接创建任务` }
  }

  async updateTask(teamId, taskId, patch = {}) {
    const cleanTeamId = nonEmpty(teamId)
    const cleanTaskId = nonEmpty(taskId)
    if (!cleanTeamId || !cleanTaskId || !isObject(patch)) {
      return { ok: false, reason: 'invalid-request', message: 'teamId、taskId 与更新参数不能为空' }
    }

    if (patch.status !== undefined) {
      const rawStatus = String(patch.status).trim().toLowerCase()
      if (!TASK_STATUSES.has(rawStatus) && rawStatus !== 'done') {
        return { ok: false, reason: 'invalid-request', message: `不支持的任务状态：${String(patch.status)}` }
      }
    }

    const nowMs = this.#now()
    const managed = this.#managedTeams.get(cleanTeamId)
    if (managed) {
      const idx = managed.tasks.findIndex((t) => t.id === cleanTaskId)
      if (idx === -1) {
        return { ok: false, reason: 'unknown-task', message: `未找到任务：${cleanTaskId}` }
      }
      const task = managed.tasks[idx]
      if (patch.subject !== undefined) {
        const cleanSubject = nonEmpty(patch.subject)
        if (!cleanSubject) return { ok: false, reason: 'invalid-request', message: '任务标题 subject 不能为空' }
        task.subject = cleanSubject
      }
      if (patch.description !== undefined) {
        task.description = typeof patch.description === 'string' ? patch.description : ''
      }
      if (patch.status !== undefined) {
        task.status = normalizeTaskStatus(patch.status)
      }
      if ('ownerId' in patch || 'owner' in patch) {
        task.ownerId = nonEmpty(patch.ownerId ?? patch.owner) ?? null
      }
      const hadDeps = Array.isArray(task.blockedBy) && task.blockedBy.length > 0
      if (patch.blockedBy !== undefined) {
        task.blockedBy = normalizeStringList(patch.blockedBy).filter((depId) => depId !== cleanTaskId)
      }
      if (patch.writeScopes !== undefined) {
        task.writeScopes = normalizeStringList(patch.writeScopes)
      }
      task.revision = (task.revision || 0) + 1
      task.updatedAt = nowMs

      const clearedDepsTaskId = hadDeps && task.blockedBy.length === 0 ? cleanTaskId : null
      const unlockedTaskIds = this.#reconcileTaskDag(managed, nowMs, { clearedDepsTaskId })
      const conflicts = detectTeamWriteScopeConflicts(managed.tasks)
      managed.tasks = attachTaskWarnings(managed.tasks, conflicts)
      managed.members = this.#syncMemberCurrentTasks(managed.members, managed.tasks)
      managed.updatedAt = nowMs
      this.#persistManagedTeams()

      const saved = managed.tasks.find((t) => t.id === cleanTaskId) ?? task
      return {
        ok: true,
        teamId: managed.id,
        task: cloneJson(saved),
        unlockedTaskIds,
        writeScopeConflicts: conflicts,
      }
    }

    const existing = this.getTeam(cleanTeamId)
    if (!existing) {
      return { ok: false, reason: 'unknown-team', message: `未找到编队：${cleanTeamId}` }
    }
    if (existing.source === 'dsh-native' && this.#agentTeams && typeof this.#agentTeams.updateTask === 'function') {
      const { caller } = this.#resolveDshNativeCaller(cleanTeamId)
      try {
        const delegated = await this.#agentTeams.updateTask(caller, cleanTaskId, patch)
        const task = this.#normalizeTaskRecord(
          isObject(delegated) ? { id: cleanTaskId, ...patch, ...delegated } : { id: cleanTaskId, ...patch },
          { teamId: cleanTeamId, nowMs },
        )
        const refreshed = this.getTeam(cleanTeamId)
        return {
          ok: true,
          teamId: cleanTeamId,
          delegated: true,
          task,
          unlockedTaskIds: [],
          writeScopeConflicts: refreshed?.writeScopeConflicts ?? [],
        }
      } catch (error) {
        return { ok: false, reason: 'dsh-team-error', message: String(error?.message ?? error) }
      }
    }

    return { ok: false, reason: 'unsupported', message: `编队 ${cleanTeamId}（${existing.source}）不支持更新任务` }
  }

  #findMessageStore(teamId) {
    const cleanTeamId = nonEmpty(teamId)
    if (!cleanTeamId) return null
    const managed = this.#managedTeams.get(cleanTeamId)
    if (managed) {
      return { managed, list: managed.messages, team: managed }
    }
    const team = this.getTeam(cleanTeamId)
    if (!team) return null
    let ring = this.#ephemeralMessages.get(cleanTeamId)
    if (!ring) {
      ring = []
      this.#ephemeralMessages.set(cleanTeamId, ring)
    }
    return { managed: null, list: ring, team }
  }

  async sendMessage(teamId, payload = {}) {
    const {
      targetId,
      text = '',
      sender = 'user',
      mentions = [],
      replyTo = null,
      threadParentId = null,
      attachments = [],
      pinned = false,
    } = isObject(payload) ? payload : {}

    const cleanTeamId = nonEmpty(teamId)
    const cleanText = nonEmpty(text)
    if (!cleanTeamId || !cleanText) {
      return { ok: false, reason: 'invalid-request', message: 'teamId 与消息内容 text 不能为空' }
    }

    const team = this.getTeam(cleanTeamId)
    if (!team) {
      return { ok: false, reason: 'unknown-team', message: `未找到编队：${cleanTeamId}` }
    }

    const cleanSender = nonEmpty(sender) ?? 'user'
    const normalizedMentions = normalizeMentions(mentions)
    const normalizedAttachments = normalizeAttachments(attachments)
    const cleanThreadParentId = nonEmpty(threadParentId) ?? null
    const isPinned = pinned === true

    // Enrich replyTo from existing team messages if only messageId was passed.
    let normalizedReplyTo = normalizeReplyTo(
      typeof replyTo === 'string' ? { messageId: replyTo } : replyTo,
    )
    if (normalizedReplyTo?.messageId && !normalizedReplyTo.excerpt) {
      const existingMsg = (team.messages ?? []).find((m) => m.id === normalizedReplyTo.messageId)
      if (existingMsg) {
        normalizedReplyTo = {
          messageId: existingMsg.id,
          sender: existingMsg.sender ?? normalizedReplyTo.sender,
          excerpt: String(existingMsg.text ?? '').slice(0, 240),
          ...(existingMsg.attachments?.[0]?.title ? { attachmentLabel: existingMsg.attachments[0].title } : {}),
        }
      }
    }

    const hasAllMention = normalizedMentions.some((m) => m.kind === 'all')
    const memberMentions = normalizedMentions.filter((m) => m.kind === 'member')
    const botMentions = normalizedMentions.filter((m) => m.kind === 'bot')
    const explicitTarget = nonEmpty(targetId)

    let targets = []
    let broadcast = false
    let effectiveTargetId = explicitTarget ?? 'all'

    if (hasAllMention) {
      targets = team.members
      broadcast = true
      effectiveTargetId = 'all'
    } else if (memberMentions.length > 0) {
      const matched = []
      const seenMemberIds = new Set()
      for (const mention of memberMentions) {
        const needle = mention.id
        const found = team.members.find((m) => (
          m.id === needle
          || m.paneId === needle
          || m.sessionId === needle
          || m.name === needle
        ))
        if (found && !seenMemberIds.has(found.id)) {
          seenMemberIds.add(found.id)
          matched.push(found)
        }
      }
      if (matched.length === 0 && botMentions.length === 0) {
        return { ok: false, reason: 'unknown-member', message: `未找到被提及的目标成员：${memberMentions.map((m) => m.id).join(', ')}` }
      }
      targets = matched
      broadcast = false
      effectiveTargetId = matched.length === 1 ? matched[0].id : (explicitTarget ?? matched[0]?.id ?? 'multi')
    } else if (botMentions.length > 0 && !explicitTarget) {
      targets = []
      broadcast = false
      effectiveTargetId = botMentions[0].id
    } else {
      const cleanTarget = explicitTarget ?? 'all'
      effectiveTargetId = cleanTarget
      if (cleanTarget === 'all') {
        targets = team.members
        broadcast = true
      } else {
        targets = team.members.filter((m) => (
          m.id === cleanTarget
          || m.paneId === cleanTarget
          || m.sessionId === cleanTarget
          || m.name === cleanTarget
        ))
        if (targets.length === 0) {
          return { ok: false, reason: 'unknown-member', message: `未找到目标成员：${cleanTarget}` }
        }
        broadcast = false
      }
    }

    const dispatchPrompt = buildAgentDispatchPrompt(cleanText, {
      replyTo: normalizedReplyTo,
      attachments: normalizedAttachments,
      mentions: normalizedMentions,
    })

    const deliveries = []
    const { caller: dshLeadCaller } = team.source === 'dsh-native'
      ? this.#resolveDshNativeCaller(cleanTeamId)
      : { caller: null }

    for (const member of targets) {
      const delivery = await this.#dispatchToMember(member, dispatchPrompt, {
        teamId: cleanTeamId,
        sender: cleanSender,
        dshLeadCaller,
      })
      deliveries.push(delivery)
    }

    // Cross-route `@bot:<id>` mentions to ExternalBotProvider when available.
    const seenBotIds = new Set()
    for (const mention of botMentions) {
      const botId = mention.id
      if (!botId || seenBotIds.has(botId)) continue
      seenBotIds.add(botId)
      const botDelivery = await this.#dispatchToBot(botId, dispatchPrompt, {
        attachments: normalizedAttachments,
        replyTo: normalizedReplyTo,
        sender: cleanSender,
      })
      deliveries.push(botDelivery)
    }

    const nowMs = this.#now()
    const message = normalizeTeamMessage({
      id: this.#nextId('msg'),
      teamId: cleanTeamId,
      sender: cleanSender,
      targetId: effectiveTargetId,
      targetIds: [
        ...targets.map((m) => m.id),
        ...[...seenBotIds],
      ],
      broadcast,
      text: cleanText,
      at: nowMs,
      mentions: normalizedMentions,
      replyTo: normalizedReplyTo,
      threadParentId: cleanThreadParentId,
      attachments: normalizedAttachments,
      linkedTaskId: null,
      pinned: isPinned,
      acks: [],
      deliveries,
    }, { teamId: cleanTeamId, nowMs })

    const managed = this.#managedTeams.get(cleanTeamId)
    if (managed) {
      managed.messages.push(message)
      if (managed.messages.length > MAX_MESSAGES_PER_TEAM) {
        managed.messages.splice(0, managed.messages.length - MAX_MESSAGES_PER_TEAM)
      }
      managed.updatedAt = nowMs
      this.#persistManagedTeams()
    } else {
      const ring = this.#ephemeralMessages.get(cleanTeamId) ?? []
      ring.push(message)
      if (ring.length > MAX_MESSAGES_PER_TEAM) {
        ring.splice(0, ring.length - MAX_MESSAGES_PER_TEAM)
      }
      this.#ephemeralMessages.set(cleanTeamId, ring)
    }

    return {
      ok: true,
      teamId: cleanTeamId,
      message: cloneJson(message),
      deliveries,
    }
  }

  async #dispatchToBot(botId, text, { attachments = [], replyTo = null, sender = 'user' } = {}) {
    const normalizedPaneId = botId.startsWith('bot:') ? botId : `bot:${botId}`
    const base = {
      kind: 'bot',
      botId,
      memberId: normalizedPaneId,
      paneId: normalizedPaneId,
      sessionId: null,
      runtime: 'external-bot',
      dispatched: false,
      method: 'bot-unavailable',
    }
    if (!this.#botProvider) return base
    try {
      if (typeof this.#botProvider.sendUserMessage === 'function') {
        const res = await this.#botProvider.sendUserMessage(botId, {
          text,
          attachments,
          replyTo,
          sender,
        })
        return {
          ...base,
          dispatched: res?.ok !== false,
          method: 'bot-message',
          ...(res?.frame?.id ? { frameId: res.frame.id } : {}),
        }
      }
      if (typeof this.#botProvider.act === 'function') {
        const res = await this.#botProvider.act({
          verb: 'prompt',
          pane: normalizedPaneId,
          text,
        })
        return {
          ...base,
          dispatched: res?.ok !== false,
          method: 'bot-act',
        }
      }
    } catch (error) {
      return {
        ...base,
        dispatched: false,
        method: 'bot-error',
        error: String(error?.message ?? error),
      }
    }
    return base
  }

  updateMessage(teamId, msgId, { action = null, ackKind = null, by = 'user', taskId = null } = {}) {
    const cleanTeamId = nonEmpty(teamId)
    const cleanMsgId = nonEmpty(msgId)
    const cleanAction = nonEmpty(action)?.toLowerCase() ?? null
    if (!cleanTeamId || !cleanMsgId || !cleanAction || !MESSAGE_ACTIONS.has(cleanAction)) {
      return {
        ok: false,
        reason: 'invalid-request',
        message: 'action 必须是 pin / unpin / ack / link-task 之一',
      }
    }

    const store = this.#findMessageStore(cleanTeamId)
    if (!store) {
      return { ok: false, reason: 'unknown-team', message: `未找到编队：${cleanTeamId}` }
    }
    const msg = store.list.find((m) => m.id === cleanMsgId)
    if (!msg) {
      return { ok: false, reason: 'not-found', message: `未找到消息：${cleanMsgId}` }
    }

    const nowMs = this.#now()
    if (cleanAction === 'pin') {
      msg.pinned = true
    } else if (cleanAction === 'unpin') {
      msg.pinned = false
    } else if (cleanAction === 'ack') {
      const cleanAckKind = nonEmpty(ackKind)?.toLowerCase() ?? 'ack'
      if (!ACK_KINDS.has(cleanAckKind)) {
        return {
          ok: false,
          reason: 'invalid-request',
          message: 'ackKind 必须是 ack / reviewing / resolved / risk 之一',
        }
      }
      const cleanBy = nonEmpty(by) ?? 'user'
      if (!Array.isArray(msg.acks)) msg.acks = []
      const existingIdx = msg.acks.findIndex((a) => a.kind === cleanAckKind && a.by === cleanBy)
      if (existingIdx >= 0) {
        msg.acks.splice(existingIdx, 1)
      } else {
        msg.acks.push({ kind: cleanAckKind, by: cleanBy, at: nowMs })
      }
    } else if (cleanAction === 'link-task') {
      const cleanTaskId = nonEmpty(taskId)
      if (!cleanTaskId) {
        return { ok: false, reason: 'invalid-request', message: 'link-task 需要提供有效的 taskId' }
      }
      msg.linkedTaskId = cleanTaskId
    }

    if (store.managed) {
      store.managed.updatedAt = nowMs
      this.#persistManagedTeams()
    }

    return {
      ok: true,
      teamId: cleanTeamId,
      message: cloneJson(msg),
    }
  }

  async convertMessageToTask(teamId, msgId, { subject = null, owner = null, ownerId = null, writeScopes = null, description = null } = {}) {
    const cleanTeamId = nonEmpty(teamId)
    const cleanMsgId = nonEmpty(msgId)
    if (!cleanTeamId || !cleanMsgId) {
      return { ok: false, reason: 'invalid-request', message: 'teamId 与 msgId 不能为空' }
    }

    const store = this.#findMessageStore(cleanTeamId)
    if (!store) {
      return { ok: false, reason: 'unknown-team', message: `未找到编队：${cleanTeamId}` }
    }
    const msg = store.list.find((m) => m.id === cleanMsgId)
    if (!msg) {
      return { ok: false, reason: 'not-found', message: `未找到消息：${cleanMsgId}` }
    }

    const firstLine = String(msg.text ?? '').split(/\r?\n/)[0].trim()
    const resolvedSubject = nonEmpty(subject) ?? (firstLine ? firstLine.slice(0, 80) : `跟进消息 ${msg.id}`)
    const resolvedDescription = typeof description === 'string' && description.trim() !== ''
      ? description
      : String(msg.text ?? '')

    const inferredScopes = []
    for (const att of msg.attachments ?? []) {
      if ((att.kind === 'file' || att.kind === 'diff') && nonEmpty(att.path)) {
        inferredScopes.push(nonEmpty(att.path))
      }
    }
    for (const m of msg.mentions ?? []) {
      if (m.kind === 'file' && nonEmpty(m.id ?? m.label)) {
        inferredScopes.push(nonEmpty(m.id ?? m.label))
      }
    }
    const resolvedScopes = Array.isArray(writeScopes) && writeScopes.length > 0
      ? normalizeStringList(writeScopes)
      : normalizeStringList(inferredScopes)

    const mentionedMember = (msg.mentions ?? []).find((m) => m.kind === 'member')
    const resolvedOwner = nonEmpty(ownerId ?? owner) ?? (mentionedMember ? mentionedMember.id : null)

    const created = await this.createTask(cleanTeamId, {
      subject: resolvedSubject,
      description: resolvedDescription,
      ownerId: resolvedOwner,
      writeScopes: resolvedScopes,
    })
    if (!created?.ok) return created

    msg.linkedTaskId = created.task.id
    if (store.managed) {
      store.managed.updatedAt = this.#now()
      this.#persistManagedTeams()
    }

    return {
      ok: true,
      teamId: cleanTeamId,
      task: created.task,
      message: cloneJson(msg),
      unlockedTaskIds: created.unlockedTaskIds ?? [],
      writeScopeConflicts: created.writeScopeConflicts ?? [],
    }
  }

  async forwardMessage(teamId, msgId, { targetTeamId = null, targetId = null, botId = null, note = '', sender = 'user' } = {}) {
    const cleanTeamId = nonEmpty(teamId)
    const cleanMsgId = nonEmpty(msgId)
    if (!cleanTeamId || !cleanMsgId) {
      return { ok: false, reason: 'invalid-request', message: 'teamId 与 msgId 不能为空' }
    }

    const store = this.#findMessageStore(cleanTeamId)
    if (!store) {
      return { ok: false, reason: 'unknown-team', message: `未找到编队：${cleanTeamId}` }
    }
    const msg = store.list.find((m) => m.id === cleanMsgId)
    if (!msg) {
      return { ok: false, reason: 'not-found', message: `未找到消息：${cleanMsgId}` }
    }

    const cleanSender = nonEmpty(sender) ?? 'user'
    const cleanNote = nonEmpty(note)
    const cleanBotId = nonEmpty(botId)
    const cleanTargetTeamId = nonEmpty(targetTeamId)
    const cleanTargetId = nonEmpty(targetId)

    const forwardedText = cleanNote
      ? `${cleanNote}\n\n[转发自 ${msg.sender}] ${msg.text}`
      : `[转发自 ${msg.sender}] ${msg.text}`

    // Direct forward to an external bot when botId is specified without a target team/member.
    if (cleanBotId && !cleanTargetTeamId && !cleanTargetId) {
      const dispatchPrompt = buildAgentDispatchPrompt(forwardedText, {
        attachments: msg.attachments ?? [],
      })
      const delivery = await this.#dispatchToBot(cleanBotId, dispatchPrompt, {
        attachments: cloneJson(msg.attachments ?? []),
        sender: cleanSender,
      })
      return {
        ok: true,
        forwarded: true,
        target: 'bot',
        botId: cleanBotId,
        sourceMessageId: msg.id,
        delivery,
      }
    }

    const destTeamId = cleanTargetTeamId ?? cleanTeamId
    const res = await this.sendMessage(destTeamId, {
      ...(cleanTargetId ? { targetId: cleanTargetId } : { targetId: 'all' }),
      text: forwardedText,
      sender: cleanSender,
      attachments: cloneJson(msg.attachments ?? []),
      mentions: cleanBotId ? [{ kind: 'bot', id: cleanBotId, label: cleanBotId }] : [],
    })
    if (!res?.ok) return res
    return {
      ok: true,
      forwarded: true,
      target: 'team',
      targetTeamId: destTeamId,
      sourceMessageId: msg.id,
      message: res.message,
      deliveries: res.deliveries,
    }
  }

  async #dispatchToMember(member, text, { teamId, sender, dshLeadCaller }) {
    const base = {
      memberId: member.id,
      paneId: member.paneId,
      sessionId: member.sessionId,
      runtime: member.runtime,
      dispatched: false,
      method: 'inbox',
    }
    try {
      // 1. DSH Subagent direct dispatch via `ctx.subagents.sendMessage`.
      if (member.runtime === 'dsh-subagent' && member.sessionId && typeof this.#subagents?.sendMessage === 'function') {
        await this.#subagents.sendMessage(dshLeadCaller ?? sender, member.sessionId, text, { teamId })
        return { ...base, dispatched: true, method: 'dsh-subagents' }
      }
      // 2. DSH Native / Subagent via `ctx.agents.get(sid).followup(text)`.
      if ((member.runtime === 'dsh-native' || member.runtime === 'dsh-subagent') && member.sessionId) {
        const agent = this.#agents?.get?.(member.sessionId)
        if (agent && typeof agent.followup === 'function') {
          await agent.followup(text)
          return { ...base, dispatched: true, method: 'dsh-agent-followup' }
        }
        if (member.paneId && typeof this.#dshNative?.act === 'function') {
          const res = await this.#dshNative.act({ verb: 'prompt', pane: member.paneId, text })
          return { ...base, dispatched: res?.ok !== false, method: 'dsh-native-act', ...(res?.ok === false ? { error: res.message ?? res.reason } : {}) }
        }
      }
      // 3. ACP or Herdr via `service.act`.
      if (member.paneId && typeof this.#service?.act === 'function') {
        const res = await this.#service.act({ verb: 'prompt', pane: member.paneId, text })
        return { ...base, dispatched: res?.ok !== false, method: 'service-act', ...(res?.ok === false ? { error: res.message ?? res.reason } : {}) }
      }
      // 4. Direct ACP provider fallback if service is absent.
      if (member.runtime === 'acp' && member.paneId && typeof this.#acp?.provider?.act === 'function') {
        const res = await this.#acp.provider.act({ verb: 'prompt', pane: member.paneId, text })
        return { ...base, dispatched: res?.ok !== false, method: 'acp-act', ...(res?.ok === false ? { error: res.message ?? res.reason } : {}) }
      }
    } catch (error) {
      return { ...base, dispatched: false, method: 'error', error: String(error?.message ?? error) }
    }
    return base
  }

  async setTeamState(teamId, { action = null } = {}) {
    const cleanTeamId = nonEmpty(teamId)
    const cleanAction = nonEmpty(action)?.toLowerCase() ?? null
    if (!cleanTeamId || !cleanAction || !TEAM_ACTIONS.has(cleanAction)) {
      return {
        ok: false,
        reason: 'invalid-request',
        message: `action 必须是 pause / resume / disband / enable / disable 之一`,
      }
    }

    const nowMs = this.#now()
    const managed = this.#managedTeams.get(cleanTeamId)
    if (managed) {
      if (cleanAction === 'pause') {
        managed.status = 'paused'
        for (const m of managed.members) {
          if (m.paneId && typeof this.#service?.act === 'function' && m.status === 'working') {
            try { await this.#service.act({ verb: 'interrupt', pane: m.paneId }) } catch { /* ignore */ }
          }
        }
      } else if (cleanAction === 'resume') {
        managed.status = 'active'
        managed.enabled = true
      } else if (cleanAction === 'enable') {
        managed.enabled = true
        if (managed.status === 'disabled') managed.status = 'active'
      } else if (cleanAction === 'disable') {
        managed.enabled = false
        managed.status = 'disabled'
      } else if (cleanAction === 'disband') {
        const disbanded = { ...cloneJson(managed), status: 'disbanded', enabled: false, updatedAt: nowMs }
        this.#managedTeams.delete(cleanTeamId)
        this.#persistManagedTeams()
        return {
          ok: true,
          teamId: cleanTeamId,
          action: cleanAction,
          status: 'disbanded',
          enabled: false,
          removed: true,
          team: disbanded,
        }
      }
      managed.updatedAt = nowMs
      this.#persistManagedTeams()
      return {
        ok: true,
        teamId: cleanTeamId,
        action: cleanAction,
        status: managed.status,
        enabled: managed.enabled,
        team: this.getTeam(cleanTeamId) ?? cloneJson(managed),
      }
    }

    const existing = this.getTeam(cleanTeamId)
    if (!existing) {
      return { ok: false, reason: 'unknown-team', message: `未找到编队：${cleanTeamId}` }
    }

    const nextEnabled = cleanAction === 'enable' || cleanAction === 'resume'
      ? true
      : (cleanAction === 'disable' || cleanAction === 'disband' ? false : existing.enabled)
    const nextStatus = cleanAction === 'pause'
      ? 'paused'
      : cleanAction === 'resume' || cleanAction === 'enable'
        ? 'active'
        : cleanAction === 'disable'
          ? 'disabled'
          : 'disbanded'

    if (existing.source === 'dsh-native') {
      const { caller } = this.#resolveDshNativeCaller(cleanTeamId)
      if (this.#agentTeams && typeof this.#agentTeams.setEnabled === 'function' && (cleanAction === 'enable' || cleanAction === 'disable' || cleanAction === 'disband' || cleanAction === 'resume')) {
        try {
          await this.#agentTeams.setEnabled(caller, nextEnabled)
        } catch (error) {
          return { ok: false, reason: 'dsh-team-error', message: String(error?.message ?? error) }
        }
      }
      if (cleanAction === 'pause' || cleanAction === 'disband') {
        for (const member of existing.members) {
          if (!member.sessionId) continue
          try {
            const agent = this.#agents?.get?.(member.sessionId)
            if (typeof agent?.cancel === 'function') await agent.cancel({ kind: 'user' })
          } catch { /* ignore */ }
        }
      }
    }

    this.#ephemeralState.set(cleanTeamId, { status: nextStatus, enabled: nextEnabled, updatedAt: nowMs })
    return {
      ok: true,
      teamId: cleanTeamId,
      action: cleanAction,
      status: nextStatus,
      enabled: nextEnabled,
      team: this.getTeam(cleanTeamId) ?? { ...existing, status: nextStatus, enabled: nextEnabled },
    }
  }

  dispose() {
    for (const dispose of this.#disposers) {
      try { dispose() } catch { /* ignore */ }
    }
    this.#disposers = []
    this.#agentTeams = null
    this.#subagents = null
    this.#sessions = null
    this.#agents = null
    this.#workspaceRegistry = null
  }
}
