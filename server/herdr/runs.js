/**
 * Persistent Parallel Fleet Run Orchestrator for Herdr external agents (`<dataDir>/fleet-runs.json`).
 *
 * STRICT ZERO-WRITE INVARIANT:
 * - Never imports ACP runtime/bridge/adapter or touches DSH session/workspace stores.
 * - Persists ONLY run metadata in `<dataDir>/fleet-runs.json` via atomic writes & fail-closed reads.
 */
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { classifyAgent } from '../../shared/attention.js'
import { fleetDataDir, readJsonFailClosed, writeJsonAtomic } from '../config.js'
import { ALLOWED_AGENT_KINDS, httpErr, removeWorktree } from './transport.js'

const MAX_LANES = 6
const DONE_STATUSES = new Set(['done', 'completed', 'finished'])
const slugify = (raw, fb = 'run', max = 28) => String(raw || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max) || fb
const normalizeOrigin = (origin) => (origin === 'dsh' ? 'dsh-ui' : (origin || 'dsh-ui'))

function normalizeStoredRun(r) {
  if (!r || typeof r !== 'object' || !r.id) return null
  const lanes = Array.isArray(r.lanes) ? r.lanes.filter((l) => l && l.id).map((l) => ({
    id: String(l.id), name: String(l.name || l.id), kind: String(l.kind || 'agy'),
    branch: String(l.branch || ''), prompt: String(l.prompt || ''),
    uid: l.uid ? String(l.uid) : null, workspaceId: l.workspaceId ? String(l.workspaceId) : null, paneId: l.paneId ? String(l.paneId) : null,
    state: l.state === 'partial' || l.state === 'failed' ? l.state : 'launched', error: l.error ? String(l.error) : null,
  })) : []
  return {
    id: String(r.id), title: String(r.title || r.id), repoCwd: String(r.repoCwd || ''), baseRef: String(r.baseRef || 'HEAD'),
    machineId: String(r.machineId || 'local'), createWorktrees: r.createWorktrees !== false,
    createdAt: Number(r.createdAt) || Date.now(), updatedAt: Number(r.updatedAt) || Number(r.createdAt) || Date.now(),
    archived: Boolean(r.archived), lanes,
  }
}

export class FleetRunManager {
  constructor({ hub, dataDir = fleetDataDir(), logger = null } = {}) {
    Object.assign(this, { hub, dataDir, logger, filePath: path.join(dataDir, 'fleet-runs.json'), listeners: new Set() })
    this.runs = this._load()
  }

  _load() {
    const res = readJsonFailClosed(this.filePath, { version: 1, runs: [] })
    if (!res.ok) throw res.error
    return (Array.isArray(res.data?.runs) ? res.data.runs : []).map(normalizeStoredRun).filter(Boolean)
  }

  _save() { writeJsonAtomic(this.filePath, { version: 1, updatedAt: Date.now(), runs: this.runs }) }

  _notify(herdrState = null) {
    const payload = { runs: this.listRunsEnriched(herdrState || this.hub?.state) }
    for (const fn of this.listeners) { try { fn({ type: 'runs', payload }) } catch {} }
    return payload
  }

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {}
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  getActiveRunCount() { return this.runs.reduce((n, r) => n + (r.archived ? 0 : 1), 0) }
  tracksUid(uid) { return Boolean(uid && this.runs.some((r) => !r.archived && r.lanes.some((l) => l.uid === uid))) }

  _enrichRun(run, agentMap, wsMap) {
    const summary = { total: run.lanes.length, running: 0, needsYou: 0, done: 0, idle: 0, offline: 0, changedFiles: 0, added: 0, removed: 0 }
    const seenDiffCwds = new Set()
    const lanes = run.lanes.map((lane) => {
      const agent = lane.uid ? agentMap.get(lane.uid) || null : null
      const ws = lane.workspaceId ? wsMap.get(lane.workspaceId) || null : null
      if (!agent) {
        summary.offline += 1
        return {
          ...lane, status: lane.state === 'failed' ? 'failed' : 'offline', attention: 'offline',
          title: lane.name, cwd: '', branch: lane.branch || '', worktree: null, diffSummary: null, pr: null, approval: null, options: [],
        }
      }
      const meta = this.hub?.getCachedFrameMeta?.(lane.uid) || null
      const metaFresh = Boolean(meta && (meta.revision == null || agent.revision == null || meta.revision === agent.revision))
      const approval = metaFresh ? (meta.approval || null) : null, options = metaFresh ? (meta.options || []) : []
      const rawAtt = classifyAgent(approval ? { ...agent, hasApprovalPrompt: true } : agent)
      const stLower = String(agent.status || '').toLowerCase()
      let attention = 'idle'
      if (rawAtt === 'needs-you') { attention = 'needs-you'; summary.needsYou += 1 }
      else if (rawAtt === 'running') { attention = 'running'; summary.running += 1 }
      else if (rawAtt === 'unread-done' || DONE_STATUSES.has(stLower) || Number(agent.completionSeq ?? 0) > 0) { attention = 'done'; summary.done += 1 }
      else { summary.idle += 1 }

      const cwd = agent.cwd || ws?.worktree?.checkoutPath || (run.createWorktrees ? '' : run.repoCwd)
      const diffSummary = (cwd ? this.hub?.getCachedDiffSummary?.(cwd, run.machineId) : null) || meta?.diffSummary || null
      const worktree = agent.worktree || (ws?.worktree ? {
        repoName: ws.worktree.repoName, checkoutPath: ws.worktree.checkoutPath, isLinkedWorktree: ws.worktree.isLinkedWorktree,
      } : null)
      if (diffSummary && cwd && !seenDiffCwds.has(cwd)) {
        seenDiffCwds.add(cwd)
        summary.changedFiles += Number(diffSummary.changedCount) || 0
        summary.added += Number(diffSummary.added) || 0
        summary.removed += Number(diffSummary.removed) || 0
      }
      return {
        ...lane, status: agent.status || 'idle', attention, title: agent.title || lane.name,
        cwd, branch: diffSummary?.branch || lane.branch || '', worktree, diffSummary, pr: diffSummary?.pr || null, approval, options,
      }
    })
    return { ...run, summary, lanes }
  }

  listRunsEnriched(herdrState = null) {
    const st = herdrState || this.hub?.state || {}
    const agentMap = new Map((Array.isArray(st.agents) ? st.agents : []).map((a) => [a.uid, a]))
    const wsMap = new Map((Array.isArray(st.workspaces) ? st.workspaces : []).map((w) => [w.workspaceId, w]))
    return [...this.runs].sort((a, b) => Number(a.archived) - Number(b.archived) || b.createdAt - a.createdAt).map((r) => this._enrichRun(r, agentMap, wsMap))
  }

  async createRun({ title, repoCwd = '', baseRef = 'HEAD', machineId = 'local', createWorktrees = true, lanes = [], origin = 'dsh-ui', settleMs } = {}) {
    const effOrigin = normalizeOrigin(origin)
    this.hub.assertWritable(effOrigin)
    const cleanTitle = String(title || '').trim().slice(0, 120)
    if (!cleanTitle) throw httpErr('编排标题不能为空', 400, { code: 'invalid_title' })
    if (!Array.isArray(lanes) || lanes.length < 1 || lanes.length > MAX_LANES) throw httpErr(`并行泳道数量必须在 1 到 ${MAX_LANES} 之间`, 400, { code: 'invalid_lanes' })
    const cleanMachineId = String(machineId || 'local').trim() || 'local'
    this.hub.getMachineForId(cleanMachineId)
    const wantWorktrees = createWorktrees !== false, cleanRepoCwd = String(repoCwd || '').trim()
    if (wantWorktrees && !cleanRepoCwd) throw httpErr('启用 Worktree 隔离必须提供仓库路径（repoCwd）', 400, { code: 'missing_repo_cwd' })
    const cleanBaseRef = String(baseRef || 'HEAD').trim() || 'HEAD', runSlug = slugify(cleanTitle, 'run', 24), usedBranches = new Set()

    const specs = lanes.map((raw, idx) => {
      const kind = String(raw?.kind || 'agy').trim().toLowerCase()
      if (!ALLOWED_AGENT_KINDS.includes(kind)) throw httpErr(`不支持的 Agent 类型：${kind}`, 400, { code: 'invalid_agent_kind' })
      const name = String(raw?.name || `${kind}-${idx + 1}`).trim().slice(0, 48)
      let branch = String(raw?.branch || '').trim() || (wantWorktrees ? `fleet/${runSlug}-${slugify(name, `lane-${idx + 1}`, 24)}` : '')
      if (wantWorktrees && usedBranches.has(branch)) branch = `${branch}-${idx + 1}`
      if (branch) usedBranches.add(branch)
      return { id: `lane_${idx + 1}_${randomUUID().slice(0, 6)}`, name, kind, branch, prompt: String(raw?.prompt || '').trim() }
    })

    const settled = await Promise.allSettled(specs.map((spec) => this.hub.manage({
      action: 'create', machineId: cleanMachineId, kind: spec.kind, name: spec.name, cwd: cleanRepoCwd || undefined,
      createWorktree: wantWorktrees, branch: wantWorktrees ? spec.branch : undefined, baseRef: wantWorktrees ? cleanBaseRef : undefined,
      initialPrompt: spec.prompt || undefined, origin: effOrigin, skipStateRefresh: true, ...(Number.isFinite(settleMs) ? { settleMs } : {}),
    })))

    const now = Date.now()
    const run = {
      id: `run_${randomUUID().slice(0, 8)}`, title: cleanTitle, repoCwd: cleanRepoCwd, baseRef: cleanBaseRef, machineId: cleanMachineId,
      createWorktrees: wantWorktrees, createdAt: now, updatedAt: now, archived: false,
      lanes: specs.map((spec, idx) => {
        const s = settled[idx]
        if (s.status !== 'fulfilled') return { ...spec, uid: null, workspaceId: null, paneId: null, state: 'failed', error: String(s.reason?.message ?? s.reason ?? 'launch failed').slice(0, 300) }
        const v = s.value || {}, paneId = v.paneId ? String(v.paneId) : null, workspaceId = v.workspaceId ? String(v.workspaceId) : null
        const uid = paneId ? (cleanMachineId === 'local' ? `local:${paneId}` : `ssh:${cleanMachineId}:${paneId}`) : null
        return { ...spec, uid, workspaceId, paneId, state: v.ok === false ? (paneId ? 'partial' : 'failed') : 'launched', error: v.error ? String(v.error) : null }
      }),
    }

    this.runs.unshift(run)
    this._save()
    const state = await this.hub.refreshState().catch(() => this.hub._statePayload())
    const { runs } = this._notify(state)
    return runs.find((r) => r.id === run.id)
  }

  async _actLanes(run, targetLanes, payload) {
    const results = await Promise.all(targetLanes.map(async (lane) => {
      try { await this.hub.act({ uid: lane.uid, ...payload }); return { laneId: lane.id, uid: lane.uid, ok: true, error: null } }
      catch (err) { return { laneId: lane.id, uid: lane.uid, ok: false, error: String(err?.message ?? err) } }
    }))
    run.updatedAt = Date.now()
    this._save()
    const { runs } = this._notify()
    return { run: runs.find((r) => r.id === run.id), results }
  }

  async runAction(runId, { action, text = '', confirmed = false, closePanes = true, removeWorktrees = false, archived, origin = 'dsh-ui' } = {}) {
    const run = this.runs.find((r) => r.id === runId)
    if (!run) throw httpErr(`Fleet run not found: ${runId}`, 404, { code: 'run_not_found' })
    const effOrigin = normalizeOrigin(origin)

    if (action === 'archive' || action === 'unarchive') {
      run.archived = action === 'unarchive' ? false : (typeof archived === 'boolean' ? archived : true)
      run.updatedAt = Date.now()
      this._save()
      return { run: this._notify().runs.find((r) => r.id === run.id), results: [] }
    }

    this.hub.assertWritable(effOrigin)
    if (this.hub.state.agents.length === 0) await this.hub.getState().catch(() => {})
    const agentMap = new Map((this.hub.state.agents || []).map((a) => [a.uid, a]))

    if (action === 'broadcast') {
      const cleanText = String(text || '').trim()
      if (!cleanText) throw httpErr('广播指令不能为空', 400, { code: 'empty_text' })
      return this._actLanes(run, run.lanes.filter((l) => l.uid && agentMap.has(l.uid)), { kind: 'prompt', text: cleanText, origin: effOrigin })
    }
    if (action === 'interrupt') {
      const running = run.lanes.filter((l) => l.uid && agentMap.has(l.uid) && classifyAgent(agentMap.get(l.uid)) === 'running')
      return this._actLanes(run, running, { kind: 'keys', keys: ['ctrl+c'], origin: effOrigin })
    }
    if (action === 'cleanup') {
      if (confirmed !== true) throw httpErr('清理编排需要显式二次确认（confirmed: true）', 400, { code: 'confirmation_required' })
      const wsMap = new Map((this.hub.state.workspaces || []).map((w) => [w.workspaceId, w]))
      const removedWorkspaces = new Set(), machine = removeWorktrees ? this.hub.getMachineForId(run.machineId) : null, results = []
      for (const lane of run.lanes) {
        const agent = lane.uid ? agentMap.get(lane.uid) || null : null
        const ws = lane.workspaceId ? wsMap.get(lane.workspaceId) || null : null
        const wt = ws?.worktree || agent?.worktree || null
        const checkoutPath = wt?.checkoutPath || agent?.cwd || ''
        const isMainRepo = Boolean(run.repoCwd && checkoutPath && path.resolve(checkoutPath) === path.resolve(run.repoCwd))
        const isLinked = Boolean(lane.workspaceId) && !isMainRepo && (wt ? wt.isLinkedWorktree === true : Boolean(run.createWorktrees))
        const rec = { laneId: lane.id, uid: lane.uid, closed: false, worktreeRemoved: false, ok: true, error: null }
        if (removeWorktrees && isLinked) {
          if (removedWorkspaces.has(lane.workspaceId)) { rec.worktreeRemoved = true; rec.closed = true }
          else {
            try {
              await removeWorktree(machine, { workspaceId: lane.workspaceId, path: checkoutPath, force: true })
              removedWorkspaces.add(lane.workspaceId); rec.worktreeRemoved = true; rec.closed = true
            } catch (err) { rec.ok = false; rec.error = String(err?.message ?? err) }
          }
        }
        if (closePanes && !rec.worktreeRemoved && agent && lane.uid) {
          try { await this.hub.manage({ action: 'close-pane', uid: lane.uid, confirmed: true, origin: effOrigin, skipStateRefresh: true }); rec.closed = true }
          catch (err) { rec.ok = false; rec.error = rec.error ? `${rec.error}; ${String(err?.message ?? err)}` : String(err?.message ?? err) }
        }
        results.push(rec)
      }
      run.archived = true
      run.updatedAt = Date.now()
      this._save()
      const state = await this.hub.refreshState().catch(() => this.hub._statePayload())
      return { run: this._notify(state).runs.find((r) => r.id === run.id), results }
    }

    throw httpErr(`Unsupported fleet run action: ${action}`, 400, { code: 'invalid_action' })
  }

  deleteRun(runId) {
    const idx = this.runs.findIndex((r) => r.id === runId)
    if (idx < 0) throw httpErr(`Fleet run not found: ${runId}`, 404, { code: 'run_not_found' })
    this.runs.splice(idx, 1)
    this._save()
    this._notify()
    return { ok: true, id: runId }
  }
}
