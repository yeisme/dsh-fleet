/**
 * Persistent Parallel & Best-of-N Arena Fleet Run Orchestrator (`<dataDir>/fleet-runs.json`).
 * Zero sibling engine imports; zero touches to DSH session/workspace stores; atomic writes & fail-closed reads.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { classifyAgent } from '../../shared/attention.js'
import { fleetDataDir, readJsonFailClosed, writeJsonAtomic } from '../config.js'
import { ALLOWED_AGENT_KINDS, httpErr, readGitSummary, removeWorktree } from './transport.js'
import { provisionWorktreeEnv, resolveHookTrust, runTeardownHooks } from './worktree-env.js'

const execFileAsync = promisify(execFile)
const MAX_LANES = 6, MAX_COLLISIONS = 50, VERIFY_CONCURRENCY = 3, MAX_VERIFY_OUTPUT_BYTES = 8_192
const VERIFY_RATE_WINDOW_MS = 3_000, DEFAULT_SCAN_MS = 15_000
const DONE_STATUSES = new Set(['done', 'completed', 'finished']), LANE_STATES = new Set(['launched', 'partial', 'failed', 'discarded'])
const HIGH_RISK_BASENAMES = new Set(['package.json', 'package-lock.json', 'bun.lock', 'bun.lockb', 'yarn.lock', 'pnpm-lock.yaml', 'Cargo.toml', 'Cargo.lock', 'go.mod', 'go.sum', 'tsconfig.json'])
const HIGH_RISK_PATHS = new Set(['server/index.js', 'client/sdk.js', 'client/store.js', 'client/styles.css', 'index.js'])
const slugify = (raw, fb = 'run', max = 28) => String(raw || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max) || fb
const normalizeOrigin = (origin) => (origin === 'dsh' ? 'dsh-ui' : (origin || 'dsh-ui'))

function tailUtf8(text, maxBytes = MAX_VERIFY_OUTPUT_BYTES) {
  const buf = Buffer.from(String(text || ''), 'utf8')
  return buf.length <= maxBytes ? buf.toString('utf8') : buf.subarray(buf.length - maxBytes).toString('utf8')
}

export function validateVerifyArgv(raw) {
  if (raw === null || raw === undefined) return null
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 24 || raw.some((s) => typeof s !== 'string' || !s.trim() || s.includes('\0'))) {
    throw httpErr('verifyArgv 必须为 1..24 个非空且不含 NUL 的字符串数组', 400, { code: 'invalid_verify_argv' })
  }
  return [...raw]
}

function normalizeIsolation(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}, base = Math.trunc(Number(src.portBase))
  return {
    syncWorktreeInclude: src.syncWorktreeInclude !== false, portIsolation: src.portIsolation !== false,
    portBase: Number.isInteger(base) && base >= 1024 && base <= 60000 ? base : 3100,
    ...(typeof src.apfsCow === 'boolean' ? { apfsCow: src.apfsCow } : {}), runHooks: src.runHooks === true,
  }
}

function normalizeStoredRun(r) {
  if (!r || typeof r !== 'object' || !r.id) return null
  const lanes = Array.isArray(r.lanes) ? r.lanes.filter((l) => l && l.id).map((l, idx) => ({
    id: String(l.id), name: String(l.name || l.id), kind: String(l.kind || 'agy'),
    branch: String(l.branch || ''), prompt: String(l.prompt || ''),
    laneIndex: Number.isInteger(l.laneIndex) && l.laneIndex > 0 ? l.laneIndex : idx + 1,
    uid: l.uid ? String(l.uid) : null, workspaceId: l.workspaceId ? String(l.workspaceId) : null, paneId: l.paneId ? String(l.paneId) : null,
    state: LANE_STATES.has(l.state) ? l.state : 'launched', error: l.error ? String(l.error) : null,
    laneEnv: l.laneEnv && typeof l.laneEnv === 'object' ? l.laneEnv : null,
    worktreeSetup: l.worktreeSetup && typeof l.worktreeSetup === 'object' ? l.worktreeSetup : null,
    verify: l.verify && typeof l.verify === 'object' ? l.verify : null,
  })) : []
  return {
    id: String(r.id), title: String(r.title || r.id), mode: r.mode === 'arena' ? 'arena' : 'parallel',
    taskPrompt: String(r.taskPrompt || ''), repoCwd: String(r.repoCwd || ''), baseRef: String(r.baseRef || 'HEAD'),
    machineId: String(r.machineId || 'local'), createWorktrees: r.createWorktrees !== false,
    verifyArgv: Array.isArray(r.verifyArgv) ? r.verifyArgv.map(String) : null, isolation: normalizeIsolation(r.isolation),
    winnerLaneId: r.winnerLaneId ? String(r.winnerLaneId) : null,
    hookNotice: r.hookNotice && typeof r.hookNotice === 'object' ? r.hookNotice : null,
    createdAt: Number(r.createdAt) || Date.now(), updatedAt: Number(r.updatedAt) || Number(r.createdAt) || Date.now(),
    archived: Boolean(r.archived), lanes,
  }
}

const buildScorecard = (lane, diffSummary, judge) => ({
  verifyStatus: lane.verify?.status || 'idle', verifyDurationMs: Number(lane.verify?.durationMs) || 0,
  exitCode: lane.verify?.exitCode ?? null, filesChanged: Number(diffSummary?.changedCount) || 0,
  insertions: Number(diffSummary?.added) || 0, deletions: Number(diffSummary?.removed) || 0,
  judgeVerdict: judge?.verdict || null, judgeSummary: judge?.summary || '',
  criticalCount: Number(judge?.findingCounts?.critical) || 0, warningCount: Number(judge?.findingCounts?.warning) || 0,
})

function computeCollisions(lanes, hub, machineId) {
  const byFile = new Map()
  for (const lane of lanes) {
    if (!lane.cwd || lane.state === 'discarded') continue
    const canon = path.resolve(lane.cwd)
    for (const file of hub?.getCachedDiffFiles?.(lane.cwd, machineId) || []) {
      if (!file) continue
      let cwdMap = byFile.get(file)
      if (!cwdMap) { cwdMap = new Map(); byFile.set(file, cwdMap) }
      if (!cwdMap.has(canon)) cwdMap.set(canon, lane)
    }
  }
  const collisions = []
  for (const [file, cwdMap] of byFile.entries()) {
    if (cwdMap.size < 2) continue
    const hits = [...cwdMap.values()], laneIds = hits.map((l) => l.id)
    const severity = (laneIds.length >= 3 || HIGH_RISK_BASENAMES.has(path.posix.basename(file)) || HIGH_RISK_PATHS.has(file)) ? 'high' : 'warning'
    collisions.push({ file, laneIds, laneNames: hits.map((l) => l.name), uids: hits.map((l) => l.uid).filter(Boolean), severity })
  }
  return collisions.sort((a, b) => (a.severity === b.severity ? a.file.localeCompare(b.file) : (a.severity === 'high' ? -1 : 1))).slice(0, MAX_COLLISIONS)
}

export class FleetRunManager {
  constructor({ hub, dataDir = fleetDataDir(), configStore = null, getLatestJudge = null, logger = null, collisionScanMs = DEFAULT_SCAN_MS } = {}) {
    Object.assign(this, {
      hub, dataDir, configStore: configStore || hub?.configStore || null, getLatestJudge, logger, collisionScanMs,
      filePath: path.join(dataDir, 'fleet-runs.json'), listeners: new Set(),
      _scanTimer: null, _lastScanSig: '', _disposed: false, _verifyInFlight: new Set(), _verifyRate: new Map(),
    })
    const res = readJsonFailClosed(this.filePath, { version: 1, runs: [] })
    if (!res.ok) throw res.error
    this.runs = (Array.isArray(res.data?.runs) ? res.data.runs : []).map(normalizeStoredRun).filter(Boolean)
  }

  _save() { writeJsonAtomic(this.filePath, { version: 1, updatedAt: Date.now(), runs: this.runs }) }

  _scanSignature(enriched) {
    return enriched.filter((r) => !r.archived).map((r) =>
      `${r.id}:${r.summary.changedFiles}:${r.summary.added}:${r.summary.removed}:${r.collisions.map((c) => `${c.file}=${c.laneIds.join(',')}`).join(';')}`
    ).join('|')
  }

  _syncScanTimer() {
    const need = !this._disposed && this.listeners.size > 0 && this.getActiveRunCount() > 0
    if (need && !this._scanTimer) { this._scanTimer = setInterval(() => void this._scanCollisionsTick().catch(() => {}), this.collisionScanMs); this._scanTimer.unref?.() }
    else if (!need && this._scanTimer) { clearInterval(this._scanTimer); this._scanTimer = null }
  }

  async _scanCollisionsTick() {
    if (this._disposed || this.listeners.size === 0 || this.getActiveRunCount() === 0) return this._syncScanTimer()
    const st = this.hub?.state || {}
    const agentMap = new Map((Array.isArray(st.agents) ? st.agents : []).map((a) => [a.uid, a]))
    const wsMap = new Map((Array.isArray(st.workspaces) ? st.workspaces : []).map((w) => [w.workspaceId, w]))
    const targets = new Map()
    for (const run of this.runs) {
      if (run.archived) continue
      let machine
      try { machine = this.hub.getMachineForId(run.machineId) } catch { continue }
      for (const l of run.lanes) {
        if (l.state === 'discarded') continue
        const cwd = (l.uid ? agentMap.get(l.uid)?.cwd : '') || (l.workspaceId ? wsMap.get(l.workspaceId)?.worktree?.checkoutPath : '') || (run.createWorktrees ? '' : run.repoCwd)
        if (cwd) targets.set(`${run.machineId}::${cwd}`, { machine, cwd })
      }
    }
    const items = [...targets.values()]
    for (let i = 0; i < items.length; i += 4) await Promise.all(items.slice(i, i + 4).map(({ machine, cwd }) => readGitSummary(machine, cwd, { force: true }).catch(() => null)))
    const enriched = this.listRunsEnriched(st), sig = this._scanSignature(enriched)
    if (sig !== this._lastScanSig) {
      this._lastScanSig = sig
      for (const fn of this.listeners) { try { fn({ type: 'runs', payload: { runs: enriched } }) } catch {} }
    }
  }

  _notify(herdrState = null) {
    const runs = this.listRunsEnriched(herdrState || this.hub?.state)
    this._lastScanSig = this._scanSignature(runs)
    const payload = { runs }
    for (const fn of this.listeners) { try { fn({ type: 'runs', payload }) } catch {} }
    this._syncScanTimer()
    return payload
  }

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {}
    this.listeners.add(fn); this._syncScanTimer()
    return () => { this.listeners.delete(fn); this._syncScanTimer() }
  }

  dispose() { this._disposed = true; if (this._scanTimer) { clearInterval(this._scanTimer); this._scanTimer = null } this.listeners.clear() }
  getActiveRunCount() { return this.runs.reduce((n, r) => n + (r.archived ? 0 : 1), 0) }
  tracksUid(uid) { return Boolean(uid && this.runs.some((r) => !r.archived && r.lanes.some((l) => l.uid === uid))) }

  getVerifyTail({ uid = '', runId = null, laneId = null } = {}) {
    const r = runId ? this.runs.find((x) => x.id === runId) : null
    const hit = r ? r.lanes.find((x) => (laneId ? x.id === laneId : x.uid === uid)) : (uid ? this.runs.flatMap((x) => x.lanes).find((l) => l.uid === uid && l.verify?.outputTail) : null)
    return hit?.verify?.outputTail ? String(hit.verify.outputTail) : ''
  }

  _enrichRun(run, agentMap, wsMap) {
    const summary = { total: run.lanes.length, running: 0, needsYou: 0, done: 0, idle: 0, offline: 0, changedFiles: 0, added: 0, removed: 0, collisions: 0 }
    const seenDiffCwds = new Set()
    const lanes = run.lanes.map((lane, idx) => {
      const laneIndex = lane.laneIndex || idx + 1
      const agent = lane.uid ? agentMap.get(lane.uid) || null : null
      const ws = lane.workspaceId ? wsMap.get(lane.workspaceId) || null : null
      const judge = lane.uid ? (this.getLatestJudge?.(lane.uid) || null) : null
      if (!agent) {
        summary.offline += 1
        return {
          ...lane, laneIndex, status: lane.state === 'failed' || lane.state === 'discarded' ? lane.state : 'offline',
          attention: 'offline', title: lane.name, cwd: ws?.worktree?.checkoutPath || '', branch: lane.branch || '',
          worktree: null, diffSummary: null, pr: null, approval: null, options: [], judge, scorecard: buildScorecard(lane, null, judge),
        }
      }
      const meta = this.hub?.getCachedFrameMeta?.(lane.uid) || null
      const metaFresh = Boolean(meta && (meta.revision == null || agent.revision == null || meta.revision === agent.revision))
      const approval = metaFresh ? (meta.approval || null) : null, options = metaFresh ? (meta.options || []) : []
      const rawAtt = classifyAgent(approval ? { ...agent, hasApprovalPrompt: true } : agent)
      let attention = 'idle'
      if (rawAtt === 'needs-you') { attention = 'needs-you'; summary.needsYou += 1 }
      else if (rawAtt === 'running') { attention = 'running'; summary.running += 1 }
      else if (rawAtt === 'unread-done' || DONE_STATUSES.has(String(agent.status || '').toLowerCase()) || Number(agent.completionSeq ?? 0) > 0) { attention = 'done'; summary.done += 1 }
      else summary.idle += 1

      const cwd = agent.cwd || ws?.worktree?.checkoutPath || (run.createWorktrees ? '' : run.repoCwd)
      const diffSummary = (cwd ? this.hub?.getCachedDiffSummary?.(cwd, run.machineId) : null) || meta?.diffSummary || null
      const worktree = agent.worktree || (ws?.worktree ? { repoName: ws.worktree.repoName, checkoutPath: ws.worktree.checkoutPath, isLinkedWorktree: ws.worktree.isLinkedWorktree } : null)
      if (diffSummary && cwd && !seenDiffCwds.has(cwd)) {
        seenDiffCwds.add(cwd); summary.changedFiles += Number(diffSummary.changedCount) || 0
        summary.added += Number(diffSummary.added) || 0; summary.removed += Number(diffSummary.removed) || 0
      }
      return {
        ...lane, laneIndex, status: lane.state === 'discarded' ? 'discarded' : (agent.status || 'idle'),
        attention, title: agent.title || lane.name, cwd, branch: diffSummary?.branch || lane.branch || '',
        worktree, diffSummary, pr: diffSummary?.pr || null, approval, options, judge, scorecard: buildScorecard(lane, diffSummary, judge),
      }
    })
    const collisions = computeCollisions(lanes, this.hub, run.machineId)
    summary.collisions = collisions.length
    return { ...run, summary, collisions, lanes }
  }

  listRunsEnriched(herdrState = null) {
    const st = herdrState || this.hub?.state || {}
    const agentMap = new Map((Array.isArray(st.agents) ? st.agents : []).map((a) => [a.uid, a]))
    const wsMap = new Map((Array.isArray(st.workspaces) ? st.workspaces : []).map((w) => [w.workspaceId, w]))
    return [...this.runs].sort((a, b) => Number(a.archived) - Number(b.archived) || b.createdAt - a.createdAt).map((r) => this._enrichRun(r, agentMap, wsMap))
  }

  async createRun({
    title, mode = 'parallel', taskPrompt = '', repoCwd = '', baseRef = 'HEAD', machineId = 'local',
    createWorktrees = true, lanes = [], verifyArgv = null, isolation = {}, confirmed = false, origin = 'dsh-ui', settleMs,
  } = {}) {
    const effOrigin = normalizeOrigin(origin)
    this.hub.assertWritable(effOrigin)
    const cleanTitle = String(title || '').trim().slice(0, 120)
    if (!cleanTitle) throw httpErr('编排标题不能为空', 400, { code: 'invalid_title' })
    const cleanMode = mode === 'arena' ? 'arena' : (mode === 'parallel' || !mode ? 'parallel' : null)
    if (!cleanMode) throw httpErr(`不支持的编排模式：${mode}`, 400, { code: 'invalid_mode' })
    const minLanes = cleanMode === 'arena' ? 2 : 1
    if (!Array.isArray(lanes) || lanes.length < minLanes || lanes.length > MAX_LANES) throw httpErr(`泳道数量必须在 ${minLanes} 到 ${MAX_LANES} 之间`, 400, { code: 'invalid_lanes' })
    const wantWorktrees = createWorktrees !== false, cleanRepoCwd = String(repoCwd || '').trim()
    if (cleanMode === 'arena' && !wantWorktrees) throw httpErr('Arena 竞技模式必须启用独立 Worktree 隔离', 400, { code: 'arena_requires_worktrees' })
    if (wantWorktrees && !cleanRepoCwd) throw httpErr('启用 Worktree 隔离必须提供仓库路径（repoCwd）', 400, { code: 'missing_repo_cwd' })
    const cleanVerifyArgv = validateVerifyArgv(verifyArgv), cleanTaskPrompt = String(taskPrompt || '').trim()
    const cleanMachineId = String(machineId || 'local').trim() || 'local'
    this.hub.getMachineForId(cleanMachineId)
    const cleanBaseRef = String(baseRef || 'HEAD').trim() || 'HEAD', runSlug = slugify(cleanTitle, 'run', 24), usedBranches = new Set()
    const cleanIsolation = normalizeIsolation(isolation), isRemote = cleanMachineId !== 'local'
    const hookTrust = (!isRemote && wantWorktrees)
      ? resolveHookTrust(cleanRepoCwd, { isolation: { ...cleanIsolation, trustHookHash: isolation?.trustHookHash }, confirmed: Boolean(confirmed), configStore: this.configStore })
      : { info: null, canRun: false, hookNotice: null }

    const specs = lanes.map((raw, idx) => {
      const kind = String(raw?.kind || 'agy').trim().toLowerCase()
      if (!ALLOWED_AGENT_KINDS.includes(kind)) throw httpErr(`不支持的 Agent 类型：${kind}`, 400, { code: 'invalid_agent_kind' })
      const name = String(raw?.name || `${kind}-${idx + 1}`).trim().slice(0, 48)
      let branch = String(raw?.branch || '').trim() || (wantWorktrees ? `fleet/${runSlug}-${slugify(name, `lane-${idx + 1}`, 24)}` : '')
      if (wantWorktrees && usedBranches.has(branch)) branch = `${branch}-${idx + 1}`
      if (branch) usedBranches.add(branch)
      return { id: `lane_${idx + 1}_${randomUUID().slice(0, 6)}`, laneIndex: idx + 1, name, kind, branch, prompt: String(raw?.prompt || '').trim() || (cleanMode === 'arena' ? cleanTaskPrompt : '') }
    })

    const provisionedSet = new Set()
    const doProvision = (wtPath, laneIndex) => provisionWorktreeEnv({
      repoCwd: cleanRepoCwd, worktreeCwd: wtPath, laneIndex, isolation: cleanIsolation, remote: false,
      configStore: this.configStore, confirmed: Boolean(confirmed), hookTrust,
    })
    const settled = await Promise.allSettled(specs.map((spec) => this.hub.manage({
      action: 'create', machineId: cleanMachineId, kind: spec.kind, name: spec.name, cwd: cleanRepoCwd || undefined,
      createWorktree: wantWorktrees, branch: wantWorktrees ? spec.branch : undefined, baseRef: wantWorktrees ? cleanBaseRef : undefined,
      initialPrompt: spec.prompt || undefined, origin: effOrigin, skipStateRefresh: true, ...(Number.isFinite(settleMs) ? { settleMs } : {}),
      ...(wantWorktrees && !isRemote ? { onWorktreeReady: async ({ checkoutPath }) => (checkoutPath && fs.existsSync(checkoutPath) ? (provisionedSet.add(spec.id), doProvision(checkoutPath, spec.laneIndex)) : null) } : {}),
    })))

    const now = Date.now()
    const run = {
      id: `run_${randomUUID().slice(0, 8)}`, title: cleanTitle, mode: cleanMode, taskPrompt: cleanTaskPrompt,
      repoCwd: cleanRepoCwd, baseRef: cleanBaseRef, machineId: cleanMachineId, createWorktrees: wantWorktrees,
      verifyArgv: cleanVerifyArgv, isolation: cleanIsolation, winnerLaneId: null, hookNotice: hookTrust.hookNotice,
      createdAt: now, updatedAt: now, archived: false,
      lanes: specs.map((spec, idx) => {
        const s = settled[idx]
        if (s.status !== 'fulfilled') return { ...spec, uid: null, workspaceId: null, paneId: null, state: 'failed', error: String(s.reason?.message ?? s.reason ?? 'launch failed').slice(0, 300), laneEnv: null, worktreeSetup: null, verify: null }
        const v = s.value || {}, paneId = v.paneId ? String(v.paneId) : null, workspaceId = v.workspaceId ? String(v.workspaceId) : null
        const uid = paneId ? (cleanMachineId === 'local' ? `local:${paneId}` : `ssh:${cleanMachineId}:${paneId}`) : null
        const setup = isRemote && wantWorktrees ? { skipped: true, reason: 'remote_machine' } : (v.worktreeSetup || null)
        return { ...spec, uid, workspaceId, paneId, state: v.ok === false ? (paneId ? 'partial' : 'failed') : 'launched', error: v.error ? String(v.error) : null, laneEnv: setup?.laneEnv || null, worktreeSetup: setup, verify: null }
      }),
    }
    this.runs.unshift(run); this._save()
    const state = await this.hub.refreshState().catch(() => this.hub._statePayload())

    if (wantWorktrees && !isRemote) {
      const wsMap = new Map((state?.workspaces || []).map((w) => [w.workspaceId, w])), agentMap = new Map((state?.agents || []).map((a) => [a.uid, a]))
      let dirty = false
      await Promise.all(run.lanes.map(async (lane) => {
        if (provisionedSet.has(lane.id) || lane.state === 'failed') return
        const wtPath = wsMap.get(lane.workspaceId)?.worktree?.checkoutPath || agentMap.get(lane.uid)?.cwd || ''
        if (!wtPath || !fs.existsSync(wtPath) || path.resolve(wtPath) === path.resolve(cleanRepoCwd)) return
        const setup = await doProvision(wtPath, lane.laneIndex).catch(() => null)
        if (setup) { lane.worktreeSetup = setup; lane.laneEnv = setup.laneEnv || null; dirty = true }
      }))
      if (dirty) this._save()
    }
    return this._notify(state).runs.find((r) => r.id === run.id)
  }

  async verifyRun(runId, { argv, laneIds = null, timeoutMs = 60_000, confirmed = false, origin = 'dsh-ui' } = {}) {
    this.hub.assertWritable(normalizeOrigin(origin))
    if (confirmed !== true) throw httpErr('执行批量验证需要显式二次确认（confirmed: true）', 400, { code: 'confirmation_required' })
    const run = this.runs.find((r) => r.id === runId)
    if (!run) throw httpErr(`Fleet run not found: ${runId}`, 404, { code: 'run_not_found' })
    if (run.machineId !== 'local') throw httpErr('远程 SSH 主机暂不支持批量验证命令', 400, { code: 'remote_verify_unsupported' })
    if (this._verifyInFlight.has(runId)) throw httpErr('当前编排已有验证任务正在执行', 409, { code: 'verify_in_progress' })
    const now = Date.now()
    if (now - (this._verifyRate.get(runId) || 0) < VERIFY_RATE_WINDOW_MS) throw httpErr('验证请求过于频繁，请 3 秒后重试', 429, { code: 'rate_limited' })
    const effArgv = argv !== undefined ? validateVerifyArgv(argv) : (run.verifyArgv ? validateVerifyArgv(run.verifyArgv) : null)
    if (!effArgv?.length) throw httpErr('缺少可执行的 verifyArgv 验证命令', 400, { code: 'invalid_verify_argv' })
    const effTimeout = Math.min(120_000, Math.max(5_000, Math.trunc(Number(timeoutMs) || 60_000)))

    this._verifyInFlight.add(runId); this._verifyRate.set(runId, now)
    try {
      if (this.hub.state.agents.length === 0) await this.hub.getState().catch(() => {})
      const agentMap = new Map((this.hub.state.agents || []).map((a) => [a.uid, a]))
      const wsMap = new Map((this.hub.state.workspaces || []).map((w) => [w.workspaceId, w]))
      const wanted = Array.isArray(laneIds) && laneIds.length ? new Set(laneIds.map(String)) : null
      const targets = run.lanes.filter((l) => l.state !== 'discarded' && l.state !== 'failed' && (!wanted || wanted.has(l.id)))
      for (const lane of targets) lane.verify = { status: 'running', exitCode: null, durationMs: 0, outputTail: '', argv: effArgv, updatedAt: Date.now() }
      this._notify()

      const results = new Array(targets.length)
      let cursor = 0
      const worker = async () => {
        while (cursor < targets.length) {
          const idx = cursor++, lane = targets[idx], t0 = Date.now()
          const cwd = (lane.uid ? agentMap.get(lane.uid)?.cwd : '') || (lane.workspaceId ? wsMap.get(lane.workspaceId)?.worktree?.checkoutPath : '') || (run.createWorktrees ? '' : run.repoCwd)
          let status = 'error', exitCode = null, outputTail = ''
          if (!cwd || !fs.existsSync(cwd)) outputTail = 'missing working directory'
          else {
            try {
              const { stdout, stderr } = await execFileAsync(effArgv[0], effArgv.slice(1), {
                cwd, env: { ...process.env, ...(lane.laneEnv || {}), CI: '1' },
                shell: false, timeout: effTimeout, killSignal: 'SIGKILL', maxBuffer: 512 * 1024, encoding: 'utf8',
              })
              status = 'pass'; exitCode = 0; outputTail = tailUtf8([stdout, stderr].filter(Boolean).join('\n'))
            } catch (err) {
              outputTail = tailUtf8([err?.stdout, err?.stderr, err?.message].filter(Boolean).join('\n'))
              if (err?.killed || err?.signal === 'SIGKILL' || err?.code === 'ETIMEDOUT') status = 'timeout'
              else if (typeof err?.code === 'number') { status = 'fail'; exitCode = err.code }
            }
          }
          const durationMs = Date.now() - t0
          lane.verify = { status, exitCode, durationMs, outputTail, argv: effArgv, updatedAt: Date.now() }
          results[idx] = { laneId: lane.id, uid: lane.uid, status, exitCode, durationMs, outputTail }
        }
      }
      await Promise.all(Array.from({ length: Math.min(VERIFY_CONCURRENCY, Math.max(1, targets.length)) }, worker))
      run.updatedAt = Date.now(); this._save()
      return { ok: true, run: this._notify().runs.find((r) => r.id === run.id), results }
    } finally { this._verifyInFlight.delete(runId) }
  }

  async _actLanes(run, targetLanes, payload) {
    const results = await Promise.all(targetLanes.map(async (lane) => {
      try { await this.hub.act({ uid: lane.uid, ...payload }); return { laneId: lane.id, uid: lane.uid, ok: true, error: null } }
      catch (err) { return { laneId: lane.id, uid: lane.uid, ok: false, error: String(err?.message ?? err) } }
    }))
    run.updatedAt = Date.now(); this._save()
    return { run: this._notify().runs.find((r) => r.id === run.id), results }
  }

  async _cleanupLanes(run, targetLanes, { closePanes, removeWorktrees, effOrigin, agentMap }) {
    const wsMap = new Map((this.hub.state.workspaces || []).map((w) => [w.workspaceId, w]))
    const removedWorkspaces = new Set(), machine = removeWorktrees ? this.hub.getMachineForId(run.machineId) : null, results = []
    for (const lane of targetLanes) {
      const agent = lane.uid ? agentMap.get(lane.uid) || null : null, ws = lane.workspaceId ? wsMap.get(lane.workspaceId) || null : null
      const rec = { laneId: lane.id, uid: lane.uid, closed: false, worktreeRemoved: false, ok: true, error: null }
      if (!ws && !agent) { results.push(rec); continue }
      const wt = ws?.worktree || agent?.worktree || null, checkoutPath = wt?.checkoutPath || agent?.cwd || ''
      const isMainRepo = Boolean(run.repoCwd && checkoutPath && path.resolve(checkoutPath) === path.resolve(run.repoCwd))
      const isLinked = Boolean(lane.workspaceId) && !isMainRepo && (wt ? wt.isLinkedWorktree === true : Boolean(run.createWorktrees))
      if (removeWorktrees && isLinked) {
        if (removedWorkspaces.has(lane.workspaceId)) { rec.worktreeRemoved = true; rec.closed = true }
        else {
          if (run.machineId === 'local' && run.repoCwd && checkoutPath) await runTeardownHooks(run.repoCwd, checkoutPath, { configStore: this.configStore, laneEnv: lane.laneEnv || {} }).catch(() => {})
          try { await removeWorktree(machine, { workspaceId: lane.workspaceId, path: checkoutPath, force: true }); removedWorkspaces.add(lane.workspaceId); rec.worktreeRemoved = true; rec.closed = true }
          catch (err) {
            if (err?.code === 'workspace_not_found') { removedWorkspaces.add(lane.workspaceId); rec.worktreeRemoved = true; rec.closed = true }
            else { rec.ok = false; rec.error = String(err?.message ?? err) }
          }
        }
      }
      if (closePanes && !rec.worktreeRemoved && agent && lane.uid) {
        try { await this.hub.manage({ action: 'close-pane', uid: lane.uid, confirmed: true, origin: effOrigin, skipStateRefresh: true }); rec.closed = true }
        catch (err) { rec.ok = false; rec.error = rec.error ? `${rec.error}; ${String(err?.message ?? err)}` : String(err?.message ?? err) }
      }
      results.push(rec)
    }
    return results
  }

  async runAction(runId, { action, text = '', confirmed = false, closePanes = true, removeWorktrees = false, archived, winnerLaneId = '', closeLoserPanes = true, removeLoserWorktrees = true, origin = 'dsh-ui' } = {}) {
    const run = this.runs.find((r) => r.id === runId)
    if (!run) throw httpErr(`Fleet run not found: ${runId}`, 404, { code: 'run_not_found' })
    const effOrigin = normalizeOrigin(origin)
    if (action === 'archive' || action === 'unarchive') {
      run.archived = action === 'unarchive' ? false : (typeof archived === 'boolean' ? archived : true)
      run.updatedAt = Date.now(); this._save()
      return { run: this._notify().runs.find((r) => r.id === run.id), results: [] }
    }
    this.hub.assertWritable(effOrigin)
    if (this.hub.state.agents.length === 0) await this.hub.getState().catch(() => {})
    const agentMap = new Map((this.hub.state.agents || []).map((a) => [a.uid, a]))

    if (action === 'broadcast') {
      const cleanText = String(text || '').trim()
      if (!cleanText) throw httpErr('广播指令不能为空', 400, { code: 'empty_text' })
      return this._actLanes(run, run.lanes.filter((l) => l.state !== 'discarded' && l.uid && agentMap.has(l.uid)), { kind: 'prompt', text: cleanText, origin: effOrigin })
    }
    if (action === 'interrupt') {
      return this._actLanes(run, run.lanes.filter((l) => l.state !== 'discarded' && l.uid && agentMap.has(l.uid) && classifyAgent(agentMap.get(l.uid)) === 'running'), { kind: 'keys', keys: ['ctrl+c'], origin: effOrigin })
    }
    if (action === 'adopt-winner') {
      if (confirmed !== true) throw httpErr('采纳胜者并清理淘汰泳道需要显式二次确认（confirmed: true）', 400, { code: 'confirmation_required' })
      const winner = run.lanes.find((l) => l.id === String(winnerLaneId || '').trim()) || null
      if (!winner) throw httpErr(`Lane not found: ${winnerLaneId}`, 404, { code: 'lane_not_found' })
      run.winnerLaneId = winner.id
      const losers = run.lanes.filter((l) => l.id !== winner.id && l.state !== 'discarded')
      const results = await this._cleanupLanes(run, losers, { closePanes: closeLoserPanes !== false, removeWorktrees: removeLoserWorktrees !== false, effOrigin, agentMap })
      for (const l of losers) l.state = 'discarded'
      run.archived = false; run.updatedAt = Date.now(); this._save()
      return { winnerLaneId: winner.id, run: this._notify(await this.hub.refreshState().catch(() => this.hub._statePayload())).runs.find((r) => r.id === run.id), results }
    }
    if (action === 'cleanup') {
      if (confirmed !== true) throw httpErr('清理编排需要显式二次确认（confirmed: true）', 400, { code: 'confirmation_required' })
      const results = await this._cleanupLanes(run, run.lanes.filter((l) => l.state !== 'discarded'), { closePanes, removeWorktrees, effOrigin, agentMap })
      run.archived = true; run.updatedAt = Date.now(); this._save()
      return { run: this._notify(await this.hub.refreshState().catch(() => this.hub._statePayload())).runs.find((r) => r.id === run.id), results }
    }
    throw httpErr(`Unsupported fleet run action: ${action}`, 400, { code: 'invalid_action' })
  }

  deleteRun(runId) {
    const idx = this.runs.findIndex((r) => r.id === runId)
    if (idx < 0) throw httpErr(`Fleet run not found: ${runId}`, 404, { code: 'run_not_found' })
    this.runs.splice(idx, 1); this._save(); this._notify()
    return { ok: true, id: runId }
  }
}
