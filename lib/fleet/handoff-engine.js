/**
 * Atomic Cross-Engine Handoff 2.0 Engine (`lib/fleet/handoff-engine.js`).
 *
 * Orchestrates safe, structured context handoff across engines (DSH <-> ACP <-> Herdr):
 *  1. Creates a non-invasive `pre-handoff` Git checkpoint via `timetravel` (non-fatal if not a git repo).
 *  2. Reads `git --no-optional-locks status --short` (`shell: false`, `GIT_OPTIONAL_LOCKS=0`, 2s timeout)
 *     and enriches context from `sessionBrief` if available.
 *  3. Assembles a crisp structured Markdown `HandoffBrief`.
 *  4. Invokes `spawnTarget(...)` if provided.
 *  5. Records a bidirectional `handoffEdge` in a bounded ring buffer (default max 100) for topology & hover cards.
 */
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'

const DEFAULT_MAX_EDGES = 100
const GIT_STATUS_TIMEOUT_MS = 2_000
const GIT_STATUS_MAX_BYTES = 16 * 1024
const MAX_BRIEF_PREVIEW_LEN = 240

const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

function normalizePath(raw) {
  const clean = nonEmpty(raw)
  if (!clean) return ''
  if (clean === '/') return '/'
  return clean.replace(/\/+$/, '')
}

function normalizeStringList(items, limit = 12) {
  if (!Array.isArray(items)) return []
  const out = []
  for (const item of items) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim())
    } else if (item && typeof item === 'object') {
      const label = nonEmpty(item.title ?? item.summary ?? item.text ?? item.label ?? item.content ?? item.step)
      if (label) {
        const status = nonEmpty(item.status)
        out.push(status ? `[${status}] ${label}` : label)
      }
    }
    if (out.length >= limit) break
  }
  return out
}

function normalizeGitStatusLines(gitStatusShort) {
  if (Array.isArray(gitStatusShort)) {
    return gitStatusShort
      .map((line) => String(line ?? '').trimEnd())
      .filter((line) => line.trim() !== '')
      .slice(0, 40)
  }
  if (typeof gitStatusShort === 'string' && gitStatusShort.trim() !== '') {
    return gitStatusShort
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim() !== '')
      .slice(0, 40)
  }
  return []
}

/**
 * Safely run `git --no-optional-locks status --short` with `shell: false`, `GIT_OPTIONAL_LOCKS=0`,
 * and a bounded 2s timeout. Never throws.
 *
 * @param {string | null | undefined} cwd
 * @param {{ timeoutMs?: number, maxBytes?: number }} [opts]
 * @returns {Promise<string>}
 */
export function readGitStatusShort(cwd, { timeoutMs = GIT_STATUS_TIMEOUT_MS, maxBytes = GIT_STATUS_MAX_BYTES } = {}) {
  const cleanCwd = nonEmpty(cwd)
  if (!cleanCwd) return Promise.resolve('')

  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : GIT_STATUS_MAX_BYTES
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : GIT_STATUS_TIMEOUT_MS

  return new Promise((resolve) => {
    let child
    try {
      child = spawn('git', ['--no-optional-locks', 'status', '--short'], {
        cwd: cleanCwd,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      resolve('')
      return
    }

    const chunks = []
    let bytes = 0
    let settled = false
    const finish = (ok) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (!ok) {
        resolve('')
        return
      }
      resolve(Buffer.concat(chunks).toString('utf8').trimEnd())
    }

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      finish(false)
    }, timeout)
    timer.unref?.()

    child.stdout?.on('data', (chunk) => {
      if (bytes >= limit) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      const remaining = limit - bytes
      if (buf.length > remaining) {
        chunks.push(buf.subarray(0, remaining))
        bytes = limit
      } else {
        chunks.push(buf)
        bytes += buf.length
      }
    })

    child.stderr?.on('data', () => { /* intentionally ignored */ })
    child.on('error', () => finish(false))
    child.on('close', (code) => finish(code === 0))
  })
}

/**
 * Build a clean, structured Markdown handoff brief for cross-engine continuity.
 *
 * @param {object} [params]
 * @returns {string}
 */
export function buildStructuredHandoffBrief({
  sourceSessionId = null,
  sourceEngine = null,
  targetEngine = null,
  cwd = null,
  sessionTitle = null,
  taskBrief = null,
  recentActions = [],
  gitStatusShort = '',
  planEntries = [],
  customNote = null,
  checkpointId = null,
} = {}) {
  const fromEngine = nonEmpty(sourceEngine) ?? 'unknown'
  const toEngine = nonEmpty(targetEngine) ?? 'unknown'
  const cleanSessionId = nonEmpty(sourceSessionId) ?? 'unknown-session'
  const cleanCwd = nonEmpty(cwd) ?? '(未指定工作区)'
  const cleanTitle = nonEmpty(sessionTitle)
  const cleanTask = nonEmpty(taskBrief)
  const cleanNote = nonEmpty(customNote)
  const cleanCheckpointId = nonEmpty(checkpointId)
  const actions = normalizeStringList(recentActions, 10)
  const gitLines = normalizeGitStatusLines(gitStatusShort)
  const plans = normalizeStringList(planEntries, 10)

  const sections = []

  // 1. Handoff Context header
  const metaLines = [
    '## 交接上下文',
    `- 来源会话: \`${cleanSessionId}\``,
    `- 引擎切换: ${fromEngine} -> ${toEngine}`,
    `- 工作区: \`${cleanCwd}\``,
  ]
  if (cleanTitle) metaLines.push(`- 会话标题: ${cleanTitle}`)
  sections.push(metaLines.join('\n'))

  // 2. Goal
  const goalLines = ['### 目标']
  if (cleanTask) {
    goalLines.push(cleanTask)
  } else if (cleanTitle) {
    goalLines.push(`继续推进「${cleanTitle}」当前任务。`)
  } else {
    goalLines.push('接续上一引擎会话的当前工程任务。')
  }
  if (cleanNote) {
    goalLines.push(`- 补充说明: ${cleanNote}`)
  }
  sections.push(goalLines.join('\n'))

  // 3. Completed milestones
  const milestoneLines = ['### 已完成里程碑']
  if (actions.length > 0) {
    for (const action of actions) milestoneLines.push(`- ${action}`)
  } else {
    milestoneLines.push('- 暂无近期操作记录')
  }
  sections.push(milestoneLines.join('\n'))

  // 4. Workspace changed files
  const gitSection = ['### 工作区变更文件']
  if (gitLines.length > 0) {
    gitSection.push('```')
    gitSection.push(...gitLines)
    gitSection.push('```')
  } else {
    gitSection.push('- 工作区干净（无未提交变更或非 Git 仓库）')
  }
  sections.push(gitSection.join('\n'))

  // 5. Pending plan entries
  const planSection = ['### 待继续计划']
  if (plans.length > 0) {
    for (const entry of plans) planSection.push(`- ${entry}`)
  } else {
    planSection.push('- 请先核对变更文件与测试状态后继续推进')
  }
  sections.push(planSection.join('\n'))

  // 6. Safety checkpoint ID (only when created)
  if (cleanCheckpointId) {
    sections.push(`### 安全快照 ID\n- \`${cleanCheckpointId}\``)
  }

  return sections.join('\n\n')
}

function summarizeBrief(brief) {
  const clean = String(brief ?? '').replace(/\s+/g, ' ').trim()
  if (clean.length <= MAX_BRIEF_PREVIEW_LEN) return clean
  return `${clean.slice(0, MAX_BRIEF_PREVIEW_LEN - 1)}…`
}

async function resolveSessionBriefData(sessionBrief, { sourcePaneId, sourceSessionId }) {
  if (!sessionBrief) return null
  const key = nonEmpty(sourcePaneId) ?? nonEmpty(sourceSessionId)
  if (!key) return null
  try {
    if (typeof sessionBrief === 'function') {
      return await sessionBrief(key)
    }
    if (typeof sessionBrief.getCachedBrief === 'function') {
      const cached = sessionBrief.getCachedBrief(key)
      if (cached) return cached
    }
    if (typeof sessionBrief.getBrief === 'function') {
      return await sessionBrief.getBrief(key)
    }
  } catch {
    return null
  }
  return null
}

export class HandoffEngine {
  /**
   * @param {object} [options]
   * @param {{ createAutoCheckpoint?: Function } | null} [options.timetravel]
   * @param {object | Function | null} [options.sessionBrief]
   * @param {string | null} [options.home]
   * @param {() => number} [options.now]
   * @param {number} [options.maxEdges=100]
   */
  constructor({
    timetravel = null,
    sessionBrief = null,
    home = null,
    now = Date.now,
    maxEdges = DEFAULT_MAX_EDGES,
  } = {}) {
    this._timetravel = timetravel
    this._sessionBrief = sessionBrief
    this._home = home
    this._now = typeof now === 'function' ? now : Date.now
    this._maxEdges = Number.isInteger(maxEdges) && maxEdges > 0 ? maxEdges : DEFAULT_MAX_EDGES
    /** @type {Array<object>} */
    this._edges = []
  }

  /**
   * Execute an Atomic Cross-Engine Handoff 2.0 flow:
   *  1. Auto-create `pre-handoff` Git checkpoint (non-fatal)
   *  2. Read `git status --short` + `sessionBrief`
   *  3. Build structured Markdown handoff brief
   *  4. Invoke `spawnTarget` if provided
   *  5. Record bidirectional `handoffEdge` in bounded ring buffer
   */
  async executeAtomicHandoff({
    sourceSessionId = null,
    sourcePaneId = null,
    sourceEngine = null,
    targetEngine = null,
    targetPresetId = null,
    cwd = null,
    customNote = null,
    spawnTarget = null,
    sessionTitle = null,
    taskBrief = null,
    recentActions = null,
    planEntries = null,
    gitStatusShort = null,
  } = {}) {
    const cleanSourceSessionId = nonEmpty(sourceSessionId)
    const cleanSourcePaneId = nonEmpty(sourcePaneId)
    const cleanSourceEngine = nonEmpty(sourceEngine) ?? 'unknown'
    const cleanTargetEngine = nonEmpty(targetEngine) ?? 'unknown'
    const cleanCwd = normalizePath(cwd)

    // 1. Pre-handoff Git checkpoint (strictly non-fatal)
    let checkpointId = null
    if (typeof this._timetravel?.createAutoCheckpoint === 'function') {
      try {
        const cpResult = await this._timetravel.createAutoCheckpoint({
          sessionId: cleanSourceSessionId,
          paneId: cleanSourcePaneId,
          cwd: cleanCwd || undefined,
          label: `pre-handoff ${cleanSourceEngine} -> ${cleanTargetEngine}`,
          reason: 'pre-handoff',
        })
        checkpointId = nonEmpty(cpResult?.checkpoint?.id ?? cpResult?.checkpointId ?? cpResult?.id)
      } catch {
        checkpointId = null
      }
    }

    // 2. Gather git status + sessionBrief
    const [resolvedGitStatus, briefInfo] = await Promise.all([
      gitStatusShort !== null && gitStatusShort !== undefined
        ? Promise.resolve(gitStatusShort)
        : readGitStatusShort(cleanCwd),
      resolveSessionBriefData(this._sessionBrief, {
        sourcePaneId: cleanSourcePaneId,
        sourceSessionId: cleanSourceSessionId,
      }),
    ])

    const effectiveTitle = nonEmpty(sessionTitle)
      ?? nonEmpty(briefInfo?.title ?? briefInfo?.sessionTitle ?? briefInfo?.headline)
    const effectiveTask = nonEmpty(taskBrief)
      ?? nonEmpty(briefInfo?.taskBrief ?? briefInfo?.summary ?? briefInfo?.goal ?? briefInfo?.objective)
    const effectiveActions = Array.isArray(recentActions)
      ? recentActions
      : (briefInfo?.recentActions ?? briefInfo?.milestones ?? briefInfo?.completedSteps ?? [])
    const effectivePlan = Array.isArray(planEntries)
      ? planEntries
      : (briefInfo?.planEntries ?? briefInfo?.nextSteps ?? briefInfo?.plan ?? [])

    // 3. Build structured Markdown brief
    const brief = buildStructuredHandoffBrief({
      sourceSessionId: cleanSourceSessionId ?? cleanSourcePaneId,
      sourceEngine: cleanSourceEngine,
      targetEngine: cleanTargetEngine,
      cwd: cleanCwd || null,
      sessionTitle: effectiveTitle,
      taskBrief: effectiveTask,
      recentActions: effectiveActions,
      gitStatusShort: resolvedGitStatus,
      planEntries: effectivePlan,
      customNote,
      checkpointId,
    })
    const briefPreview = summarizeBrief(brief)

    // 4. Spawn target session if callback provided
    let spawnResult = null
    let toSessionId = null
    if (typeof spawnTarget === 'function') {
      spawnResult = await spawnTarget({
        engine: cleanTargetEngine,
        presetId: nonEmpty(targetPresetId),
        cwd: cleanCwd || null,
        handoffBrief: brief,
        fromSessionId: cleanSourceSessionId,
      })
      toSessionId = nonEmpty(
        spawnResult?.sessionId
        ?? spawnResult?.toSessionId
        ?? spawnResult?.targetSessionId
        ?? spawnResult?.id,
      )
    }

    // 5. Record bidirectional handoffEdge in bounded ring buffer
    const at = this._now()
    const edge = {
      id: `hoff-${at.toString(36)}-${crypto.randomBytes(4).toString('hex')}`,
      fromSessionId: cleanSourceSessionId,
      toSessionId,
      sourceEngine: cleanSourceEngine,
      targetEngine: cleanTargetEngine,
      cwd: cleanCwd || null,
      checkpointId,
      briefSummary: briefPreview,
      at,
    }
    this._recordEdge(edge)

    const ok = spawnResult && typeof spawnResult === 'object' && 'ok' in spawnResult
      ? spawnResult.ok !== false
      : true

    return {
      ok,
      checkpointId,
      edge: { ...edge },
      brief,
      briefPreview,
      spawnResult,
    }
  }

  _recordEdge(edge) {
    this._edges.push(edge)
    if (this._edges.length > this._maxEdges) {
      this._edges.splice(0, this._edges.length - this._maxEdges)
    }
  }

  /**
   * List recorded handoff edges, optionally filtered bidirectionally by `sessionId` and/or `cwd`.
   *
   * @param {{ sessionId?: string | null, cwd?: string | null }} [filter]
   * @returns {Array<object>}
   */
  listHandoffEdges({ sessionId = null, cwd = null } = {}) {
    const cleanSid = nonEmpty(sessionId)
    const cleanCwd = normalizePath(cwd)
    return this._edges
      .filter((edge) => {
        if (cleanSid && edge.fromSessionId !== cleanSid && edge.toSessionId !== cleanSid) {
          return false
        }
        if (cleanCwd && normalizePath(edge.cwd) !== cleanCwd) {
          return false
        }
        return true
      })
      .map((edge) => ({ ...edge }))
  }
}

export function createHandoffEngine(options = {}) {
  return new HandoffEngine(options)
}
