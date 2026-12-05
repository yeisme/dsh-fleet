/**
 * Zero-Write Herdr External Agent Manager & Ref-Counted Shared ViewportLease coordinator.
 *
 * STRICT ZERO-WRITE INVARIANT:
 * - Completely isolated from Track 1 native session stores; read-only observation + guarded Herdr controls only.
 * - Active polling runs ONLY while >= 1 SSE subscriber or ViewportLease is alive.
 * - Multiple viewports watching the same `uid` share ONE underlying target poller (saves SSH calls!).
 * - Remote host disabled/unreachable NEVER falls back to local socket (zero cross-host leakage).
 * - Atomic pre-await rate limiting (with 409 rollback) + higher interactive bucket for controlled keystrokes.
 */
import { randomUUID } from 'node:crypto'
import { parseApprovalOptions } from '../../shared/approval-options.js'
import { fleetDataDir } from '../config.js'
import {
  closeLocalPane,
  createLocalAgentFlow,
  executeLocalAction,
  focusLocalPane,
  installLocalIntegration,
  listLocalIntegrations,
  readLocalPaneScreen,
  renameLocalPane,
  resolveHerdrSocketPath,
  snapshotLocal,
} from './socket.js'
import {
  closeRemotePane,
  createRemoteAgentFlow,
  discoverHerdrMachines,
  executeRemoteAction,
  readRemoteGitDiff,
  readRemotePaneScreen,
  readRemoteTranscriptTail,
  renameRemotePane,
  snapshotRemote,
} from './ssh.js'
import {
  parseGitDiffOutput,
  parseTranscriptLines,
  readLocalGitDiff,
  readLocalTranscriptTail,
  resolveLocalTranscriptPath,
} from './transcripts.js'

const SNAPSHOT_POLL_MS = 2500
const VIEWPORT_POLL_MS = 1400
const LEASE_TTL_MS = 20_000
const RATE_WINDOW_MS = 1000
const PROMPT_RATE_MAX = 2
const KEY_RATE_MAX = 14

function computeFrameSignature(frame) {
  const lastTurn = frame.turns?.[frame.turns.length - 1]
  const lastTurnSig = lastTurn
    ? `${lastTurn.role}:${(lastTurn.text || '').length}:${(lastTurn.text || '').slice(-80)}:${(lastTurn.tools || []).length}`
    : ''
  return [
    frame.ok ? '1' : '0',
    frame.agent?.bindingKey || '',
    frame.agent?.revision ?? '',
    frame.agent?.status ?? '',
    frame.screenRevision ?? '',
    frame.screen.length,
    frame.screen.slice(-240),
    frame.turns.length,
    lastTurnSig,
  ].join('|')
}

export class HerdrManager {
  constructor({ configStore, dataDir = fleetDataDir(), socketPath = resolveHerdrSocketPath(), logger = null } = {}) {
    this.configStore = configStore
    this.dataDir = dataDir
    this.socketPath = socketPath
    this.logger = logger

    this.state = {
      machines: [],
      workspaces: [],
      agents: [],
      discoveredMachines: [],
      updatedAt: 0,
      localOnline: false,
      error: null,
    }

    this.stateListeners = new Set()
    this.leases = new Map()       // leaseId -> { id, uid, tab, listeners, lastBeatAt }
    this.targetPollers = new Map() // uid -> { leaseIds: Set, timer, lastSignature, inFlight, tick }
    this.pollTimer = null
    this.gcTimer = null
    this.rateBuckets = new Map()  // `${uid}:${bucket}` -> [timestamps]
    this.discoveredCacheAt = 0
  }

  getActiveLeaseCount() {
    return this.leases.size
  }

  _getEnabledSshHosts() {
    const cfg = this.configStore.load()
    return (cfg.sshHosts || []).filter((h) => h && h.enabled !== false && h.host)
  }

  async _getDiscoveredMachines(force = false) {
    const now = Date.now()
    if (!force && now - this.discoveredCacheAt < 60_000) {
      return this.state.discoveredMachines
    }
    this.discoveredCacheAt = now
    const list = await discoverHerdrMachines()
    this.state.discoveredMachines = list
    return list
  }

  async refreshState({ includeDiscovered = false } = {}) {
    const machines = []
    const workspaces = []
    const agents = []
    let localOnline = false
    let localErr = null

    try {
      const local = await snapshotLocal({ socketPath: this.socketPath })
      localOnline = true
      machines.push(local.machine)
      workspaces.push(...(local.workspaces || []))
      agents.push(...local.agents)
    } catch (err) {
      localErr = String(err?.message ?? err)
      machines.push({ id: 'local', label: '本机', remote: false, online: false, agentCount: 0, error: localErr })
    }

    const sshHosts = this._getEnabledSshHosts()
    if (sshHosts.length > 0) {
      const remoteResults = await Promise.all(sshHosts.map((h) => snapshotRemote(h, { dataDir: this.dataDir })))
      for (const r of remoteResults) {
        machines.push(r.machine)
        workspaces.push(...(r.workspaces || []))
        agents.push(...r.agents)
      }
    }

    const discoveredMachines = includeDiscovered
      ? await this._getDiscoveredMachines(true)
      : this.state.discoveredMachines

    this.state = {
      machines,
      workspaces,
      agents,
      discoveredMachines,
      updatedAt: Date.now(),
      localOnline,
      error: localOnline ? null : localErr,
    }
    this._broadcastState()
    return this.state
  }

  _broadcastState() {
    for (const fn of this.stateListeners) {
      try { fn(this.state) } catch {}
    }
  }

  _ensurePolling() {
    const needed = this.stateListeners.size > 0 || this.leases.size > 0
    if (needed && !this.pollTimer) {
      this.pollTimer = setInterval(() => {
        void this.refreshState().catch(() => {})
      }, SNAPSHOT_POLL_MS)
      this.pollTimer.unref?.()
    } else if (!needed && this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }

    if (this.leases.size > 0 && !this.gcTimer) {
      this.gcTimer = setInterval(() => this._gcExpiredLeases(), 5000)
      this.gcTimer.unref?.()
    } else if (this.leases.size === 0 && this.gcTimer) {
      clearInterval(this.gcTimer)
      this.gcTimer = null
    }
  }

  subscribeState(fn) {
    this.stateListeners.add(fn)
    this._ensurePolling()
    void this.refreshState().catch(() => {})
    return () => {
      this.stateListeners.delete(fn)
      this._ensurePolling()
    }
  }

  _findAgentAndHost(uid) {
    const agent = this.state.agents.find((a) => a.uid === uid) || null
    if (!agent) return { agent: null, hostCfg: null }
    if (!agent.remote) return { agent, hostCfg: null }
    const hostCfg = this._getEnabledSshHosts().find((h) => h.id === agent.machineId) || null
    return { agent, hostCfg }
  }

  async readViewportFrame(uid) {
    if (this.state.agents.length === 0) {
      await this.refreshState().catch(() => {})
    }
    const { agent, hostCfg } = this._findAgentAndHost(uid)
    if (!agent) {
      return { ok: false, uid, found: false, screen: '', screenRevision: null, truncated: false, turns: [], approval: null, agent: null, error: '未找到目标外部 Agent' }
    }

    // CRITICAL: NEVER fall back to local socket when a remote host is disabled/unavailable!
    if (agent.remote && !hostCfg) {
      return {
        ok: false,
        uid,
        found: false,
        screen: '',
        screenRevision: null,
        truncated: false,
        turns: [],
        approval: null,
        agent,
        error: `远程主机「${agent.machineLabel || agent.machineId}」已停用或不可用`,
      }
    }

    let screen = ''
    let screenRevision = null
    let truncated = false
    try {
      const sRes = agent.remote
        ? await readRemotePaneScreen(hostCfg, agent.paneId, { lines: 140, source: 'visible', stripAnsi: false, dataDir: this.dataDir })
        : await readLocalPaneScreen(agent.paneId, { lines: 140, source: 'visible', stripAnsi: false, socketPath: this.socketPath })
      screen = sRes.text || ''
      screenRevision = sRes.revision ?? null
      truncated = Boolean(sRes.truncated)
    } catch {}

    let turns = []
    let transcriptBound = false
    try {
      if (!agent.remote) {
        const fp = resolveLocalTranscriptPath(agent)
        if (fp) {
          transcriptBound = true
          turns = parseTranscriptLines(readLocalTranscriptTail(fp), agent.family)
        }
      } else if (agent.agentSession?.kind === 'path' && agent.agentSession?.value) {
        transcriptBound = true
        const raw = await readRemoteTranscriptTail(hostCfg, agent.agentSession.value, { dataDir: this.dataDir })
        turns = parseTranscriptLines(raw, agent.family)
      }
    } catch {}

    const approval = parseApprovalOptions(screen)
    const attachCommand = agent.remote
      ? `herdr --remote ${hostCfg.user ? `${hostCfg.user}@${hostCfg.host}` : hostCfg.host}`
      : `herdr agent focus ${agent.paneId}`

    return {
      ok: true,
      uid,
      found: true,
      agent: {
        ...agent,
        hasApprovalPrompt: Boolean(approval),
        transcriptBound,
        attachCommand,
      },
      screen,
      screenRevision,
      truncated,
      turns,
      approval,
      ts: Date.now(),
    }
  }

  _ensureTargetPoller(uid) {
    let poller = this.targetPollers.get(uid)
    if (poller) return poller

    poller = {
      uid,
      leaseIds: new Set(),
      lastSignature: '',
      inFlight: false,
      timer: null,
      tick: null,
    }

    const tick = async () => {
      if (!this.targetPollers.has(uid) || poller.inFlight) return
      poller.inFlight = true
      try {
        const frame = await this.readViewportFrame(uid)
        const sig = computeFrameSignature(frame)
        if (sig !== poller.lastSignature) {
          poller.lastSignature = sig
          for (const lid of poller.leaseIds) {
            const lease = this.leases.get(lid)
            if (!lease) continue
            for (const fn of lease.listeners) {
              try { fn(frame) } catch {}
            }
          }
        }
      } catch {
      } finally {
        poller.inFlight = false
      }
    }

    poller.tick = tick
    poller.timer = setInterval(tick, VIEWPORT_POLL_MS)
    poller.timer.unref?.()
    this.targetPollers.set(uid, poller)
    return poller
  }

  acquireViewport({ uid, tab = 'auto' }) {
    if (!uid || typeof uid !== 'string') {
      throw Object.assign(new Error('missing uid'), { statusCode: 400 })
    }
    const id = `vp-${randomUUID().slice(0, 12)}`
    const lease = {
      id,
      uid,
      tab,
      createdAt: Date.now(),
      lastBeatAt: Date.now(),
      listeners: new Set(),
    }
    this.leases.set(id, lease)
    const poller = this._ensureTargetPoller(uid)
    poller.leaseIds.add(id)
    this._ensurePolling()
    return { leaseId: id, uid, tab }
  }

  attachViewportStream(leaseId, fn) {
    const lease = this.leases.get(leaseId)
    if (!lease) return null
    lease.lastBeatAt = Date.now()
    lease.listeners.add(fn)
    void this.readViewportFrame(lease.uid).then((frame) => {
      if (this.leases.has(leaseId)) {
        try { fn(frame) } catch {}
      }
    }).catch(() => {})
    return () => {
      lease.listeners.delete(fn)
      if (lease.listeners.size === 0) this.releaseViewport(leaseId)
    }
  }

  beatViewport(leaseId) {
    const lease = this.leases.get(leaseId)
    if (lease) lease.lastBeatAt = Date.now()
  }

  releaseViewport(leaseId) {
    const lease = this.leases.get(leaseId)
    if (!lease) return false
    lease.listeners.clear()
    this.leases.delete(leaseId)
    const poller = this.targetPollers.get(lease.uid)
    if (poller) {
      poller.leaseIds.delete(leaseId)
      if (poller.leaseIds.size === 0) {
        clearInterval(poller.timer)
        this.targetPollers.delete(lease.uid)
      }
    }
    this._ensurePolling()
    return true
  }

  _gcExpiredLeases() {
    const now = Date.now()
    for (const [id, lease] of this.leases.entries()) {
      if (lease.listeners.size === 0 && now - lease.lastBeatAt > LEASE_TTL_MS) {
        this.releaseViewport(id)
      }
    }
  }

  /**
   * Atomic pre-await rate slot reservation (prevents concurrent bursts bypassing limits).
   * Returns a rollback callback invoked ONLY when a 409 revision_conflict rejects the action.
   */
  _reserveRateSlot(uid, kind) {
    const isInteractive = kind === 'text' || kind === 'keys'
    const bucketKey = `${uid}:${isInteractive ? 'key' : 'prompt'}`
    const cap = isInteractive ? KEY_RATE_MAX : PROMPT_RATE_MAX
    const now = Date.now()
    const bucket = (this.rateBuckets.get(bucketKey) || []).filter((t) => now - t < RATE_WINDOW_MS)
    if (bucket.length >= cap) {
      throw Object.assign(
        new Error(isInteractive ? '按键发送过快，请稍候' : 'Too many actions; slow down (2 req/s cap)'),
        { statusCode: 429, code: 'rate_limited' },
      )
    }
    bucket.push(now)
    this.rateBuckets.set(bucketKey, bucket)
    return () => {
      const cur = this.rateBuckets.get(bucketKey) || []
      const idx = cur.lastIndexOf(now)
      if (idx >= 0) cur.splice(idx, 1)
    }
  }

  _assertWritable(origin) {
    const cfg = this.configStore.load()
    if (cfg.writePolicy === 'read-only') {
      throw Object.assign(new Error('当前处于「只读观察」模式，请在设置中放开写入策略'), { statusCode: 403, code: 'read_only_policy' })
    }
    if (cfg.writePolicy === 'dsh-only' && origin !== 'dsh-ui') {
      throw Object.assign(new Error('写入策略仅允许 DSH 界面交互'), { statusCode: 403, code: 'dsh_only_policy' })
    }
  }

  async act({ uid, kind, text, keys, expectRevision, origin = 'dsh-ui' }) {
    this._assertWritable(origin)
    const rollbackRate = this._reserveRateSlot(uid, kind)

    try {
      if (this.state.agents.length === 0) await this.refreshState()
      const { agent, hostCfg } = this._findAgentAndHost(uid)
      if (!agent) throw Object.assign(new Error(`External agent not found: ${uid}`), { statusCode: 404 })

      if (!agent.remote) {
        await executeLocalAction({
          paneId: agent.paneId,
          kind,
          text,
          keys,
          expectRevision,
          socketPath: this.socketPath,
        })
      } else {
        if (!hostCfg) throw Object.assign(new Error(`SSH host disabled or not configured: ${agent.machineId}`), { statusCode: 404 })
        await executeRemoteAction(hostCfg, {
          paneId: agent.paneId,
          kind,
          text,
          keys,
          expectRevision,
          dataDir: this.dataDir,
        })
      }
    } catch (err) {
      if (err?.statusCode === 409) rollbackRate()
      throw err
    }

    // Immediate viewport refresh so keyboard echo / prompt result appears promptly
    const poller = this.targetPollers.get(uid)
    if (poller) {
      poller.lastSignature = ''
      setTimeout(() => void poller.tick?.(), kind === 'text' || kind === 'keys' ? 120 : 280)
    }
    if (kind === 'prompt' || kind === 'answer') {
      void this.refreshState().catch(() => {})
    }
    return { ok: true }
  }

  async readDiff({ uid, file = '' }) {
    if (this.state.agents.length === 0) await this.refreshState().catch(() => {})
    const { agent, hostCfg } = this._findAgentAndHost(uid)
    if (!agent) throw Object.assign(new Error(`External agent not found: ${uid}`), { statusCode: 404 })
    if (!agent.cwd) return { ok: true, cwd: '', branch: '', files: [], patch: '', clean: true }

    if (!agent.remote) {
      const diff = await readLocalGitDiff(agent.cwd, file)
      return { ok: true, cwd: agent.cwd, clean: diff.files.length === 0, ...diff }
    }
    if (!hostCfg) {
      return { ok: false, cwd: agent.cwd, branch: '', files: [], patch: '', transportError: '远程主机已停用' }
    }
    try {
      const raw = await readRemoteGitDiff(hostCfg, agent.cwd, file, { dataDir: this.dataDir })
      const parsed = parseGitDiffOutput(raw)
      return {
        ok: true,
        cwd: agent.cwd,
        branch: raw.branch || '',
        stagedOnly: Boolean(raw.stagedOnly),
        clean: parsed.files.length === 0,
        ...parsed,
      }
    } catch (err) {
      return {
        ok: false,
        cwd: agent.cwd,
        branch: '',
        files: [],
        patch: '',
        transportError: String(err?.message ?? err),
      }
    }
  }

  async listIntegrations() {
    return listLocalIntegrations({ socketPath: this.socketPath })
  }

  async installIntegration(id, { origin = 'dsh-ui' } = {}) {
    this._assertWritable(origin)
    return installLocalIntegration(id)
  }

  async manage({ action, uid, machineId = 'local', confirmed = false, origin = 'dsh-ui', ...params }) {
    this._assertWritable(origin)
    const operationId = `herdr-op-${randomUUID().slice(0, 10)}`

    if (action === 'rename' || action === 'focus' || action === 'close-pane' || action === 'split-spawn') {
      if (this.state.agents.length === 0) await this.refreshState()
      const { agent, hostCfg } = this._findAgentAndHost(uid)
      if (!agent) throw Object.assign(new Error(`Pane not found: ${uid}`), { statusCode: 404 })

      if (action === 'close-pane' && confirmed !== true) {
        throw Object.assign(new Error('关闭窗格需要显式二次确认（confirmed: true）'), { statusCode: 400, code: 'confirmation_required' })
      }
      if (action === 'focus') {
        if (agent.remote) {
          return {
            ok: true,
            operationId,
            remote: true,
            attachCommand: `herdr --remote ${hostCfg?.user ? `${hostCfg.user}@${hostCfg.host}` : (hostCfg?.host || agent.machineId)}`,
          }
        }
        await focusLocalPane({ paneId: agent.paneId, socketPath: this.socketPath })
        return { ok: true, operationId }
      }
      if (action === 'rename') {
        if (!agent.remote) await renameLocalPane({ paneId: agent.paneId, name: params.name, isAgent: !agent.isShell, socketPath: this.socketPath })
        else {
          if (!hostCfg) throw Object.assign(new Error('远程主机不可用'), { statusCode: 404 })
          await renameRemotePane(hostCfg, { paneId: agent.paneId, name: params.name, isAgent: !agent.isShell, dataDir: this.dataDir })
        }
        await this.refreshState().catch(() => {})
        return { ok: true, operationId }
      }
      if (action === 'close-pane') {
        if (!agent.remote) await closeLocalPane({ paneId: agent.paneId, socketPath: this.socketPath })
        else {
          if (!hostCfg) throw Object.assign(new Error('远程主机不可用'), { statusCode: 404 })
          await closeRemotePane(hostCfg, { paneId: agent.paneId, dataDir: this.dataDir })
        }
        await this.refreshState().catch(() => {})
        return { ok: true, operationId }
      }
      if (action === 'split-spawn') {
        const res = !agent.remote
          ? await createLocalAgentFlow({ ...params, cwd: params.cwd || agent.cwd, splitFromPaneId: agent.paneId, socketPath: this.socketPath })
          : await (async () => {
              if (!hostCfg) throw Object.assign(new Error('远程主机不可用'), { statusCode: 404 })
              return createRemoteAgentFlow(hostCfg, { ...params, cwd: params.cwd || agent.cwd, splitFromPaneId: agent.paneId, dataDir: this.dataDir })
            })()
        await this.refreshState().catch(() => {})
        return { operationId, ...res }
      }
    }

    if (action === 'create-agent') {
      const isRemote = machineId && machineId !== 'local'
      let res
      if (!isRemote) {
        res = await createLocalAgentFlow({ ...params, socketPath: this.socketPath })
      } else {
        const hostCfg = this._getEnabledSshHosts().find((h) => h.id === machineId)
        if (!hostCfg) throw Object.assign(new Error(`远程主机未启用：${machineId}`), { statusCode: 404 })
        res = await createRemoteAgentFlow(hostCfg, { ...params, dataDir: this.dataDir })
      }
      await this.refreshState().catch(() => {})
      return { operationId, ...res }
    }

    throw Object.assign(new Error(`Unknown Herdr manage action: ${action}`), { statusCode: 400 })
  }

  dispose() {
    clearInterval(this.pollTimer)
    clearInterval(this.gcTimer)
    this.pollTimer = null
    this.gcTimer = null
    for (const id of [...this.leases.keys()]) this.releaseViewport(id)
    for (const p of this.targetPollers.values()) clearInterval(p.timer)
    this.targetPollers.clear()
    this.stateListeners.clear()
  }
}
