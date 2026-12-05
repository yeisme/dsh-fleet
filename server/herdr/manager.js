/**
 * Zero-Write Herdr External Agent Manager & Ref-Counted ViewportLease coordinator.
 *
 * STRICT ZERO-WRITE INVARIANT:
 * - Completely isolated from Track 1 native session stores; read-only observation + guarded terminal actions only.
 * - Active polling runs ONLY while >= 1 SSE subscriber or ViewportLease is alive.
 * - Leases auto-GC after 20s without heartbeat/connection so zero background timers or SSH streams leak.
 */
import { randomUUID } from 'node:crypto'
import { parseApprovalOptions } from '../../shared/approval-options.js'
import { fleetDataDir } from '../config.js'
import { executeLocalAction, readLocalPaneScreen, resolveHerdrSocketPath, snapshotLocal } from './socket.js'
import {
  discoverHerdrMachines,
  executeRemoteAction,
  readRemoteGitDiff,
  readRemotePaneScreen,
  readRemoteTranscriptTail,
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
const VIEWPORT_POLL_MS = 1600
const LEASE_TTL_MS = 20_000
const RATE_WINDOW_MS = 1000
const RATE_MAX_PER_SEC = 2

export class HerdrManager {
  constructor({ configStore, dataDir = fleetDataDir(), socketPath = resolveHerdrSocketPath(), logger = null } = {}) {
    this.configStore = configStore
    this.dataDir = dataDir
    this.socketPath = socketPath
    this.logger = logger

    this.state = {
      machines: [],
      agents: [],
      discoveredMachines: [],
      updatedAt: 0,
      localOnline: false,
      error: null,
    }

    this.stateListeners = new Set()
    this.leases = new Map() // leaseId -> { id, uid, tab, listeners, lastHash, timer, lastBeatAt }
    this.pollTimer = null
    this.gcTimer = null
    this.rateBuckets = new Map() // uid -> [timestamps]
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
    const agents = []
    let localOnline = false
    let localErr = null

    try {
      const local = await snapshotLocal({ socketPath: this.socketPath })
      localOnline = true
      machines.push(local.machine)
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
        agents.push(...r.agents)
      }
    }

    const discoveredMachines = includeDiscovered
      ? await this._getDiscoveredMachines(true)
      : this.state.discoveredMachines

    this.state = {
      machines,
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
      return { ok: false, uid, found: false, screen: '', turns: [], approval: null, agent: null }
    }

    let screen = ''
    try {
      const sRes = agent.remote && hostCfg
        ? await readRemotePaneScreen(hostCfg, agent.paneId, { lines: 140, stripAnsi: false, dataDir: this.dataDir })
        : await readLocalPaneScreen(agent.paneId, { lines: 140, stripAnsi: false, socketPath: this.socketPath })
      screen = sRes.text || ''
    } catch {}

    let turns = []
    try {
      if (!agent.remote) {
        const fp = resolveLocalTranscriptPath(agent)
        if (fp) turns = parseTranscriptLines(readLocalTranscriptTail(fp), agent.family)
      } else if (hostCfg && agent.agentSession?.kind === 'path' && agent.agentSession?.value) {
        const raw = await readRemoteTranscriptTail(hostCfg, agent.agentSession.value, { dataDir: this.dataDir })
        turns = parseTranscriptLines(raw, agent.family)
      }
    } catch {}

    const approval = parseApprovalOptions(screen)
    return {
      ok: true,
      uid,
      found: true,
      agent: { ...agent, hasApprovalPrompt: Boolean(approval) },
      screen,
      turns,
      approval,
      ts: Date.now(),
    }
  }

  acquireViewport({ uid, tab = 'stream' }) {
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
      lastSignature: '',
      timer: null,
    }

    const tick = async () => {
      if (!this.leases.has(id)) return
      try {
        const frame = await this.readViewportFrame(uid)
        const sig = `${frame.agent?.revision ?? ''}|${frame.agent?.status ?? ''}|${frame.screen.length}|${frame.screen.slice(-160)}|${frame.turns.length}`
        if (sig !== lease.lastSignature) {
          lease.lastSignature = sig
          for (const fn of lease.listeners) {
            try { fn(frame) } catch {}
          }
        }
      } catch {}
    }

    lease.timer = setInterval(tick, VIEWPORT_POLL_MS)
    lease.timer.unref?.()
    lease.tick = tick
    this.leases.set(id, lease)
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
    clearInterval(lease.timer)
    lease.listeners.clear()
    this.leases.delete(leaseId)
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

  _assertRateLimit(uid) {
    const now = Date.now()
    const bucket = (this.rateBuckets.get(uid) || []).filter((t) => now - t < RATE_WINDOW_MS)
    if (bucket.length >= RATE_MAX_PER_SEC) {
      throw Object.assign(new Error('Too many actions; slow down (2 req/s cap)'), { statusCode: 429, code: 'rate_limited' })
    }
    this.rateBuckets.set(uid, bucket)
  }

  _recordRateHit(uid) {
    const now = Date.now()
    const bucket = (this.rateBuckets.get(uid) || []).filter((t) => now - t < RATE_WINDOW_MS)
    bucket.push(now)
    this.rateBuckets.set(uid, bucket)
  }

  async act({ uid, kind, text, keys, expectRevision, origin = 'dsh-ui' }) {
    const cfg = this.configStore.load()
    if (cfg.writePolicy === 'read-only') {
      throw Object.assign(new Error('当前处于「只读观察」模式，请在设置中放开写入策略'), { statusCode: 403, code: 'read_only_policy' })
    }
    if (cfg.writePolicy === 'dsh-only' && origin !== 'dsh-ui') {
      throw Object.assign(new Error('写入策略仅允许 DSH 界面交互'), { statusCode: 403, code: 'dsh_only_policy' })
    }

    this._assertRateLimit(uid)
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
      if (!hostCfg) throw Object.assign(new Error(`SSH host not configured: ${agent.machineId}`), { statusCode: 404 })
      await executeRemoteAction(hostCfg, {
        paneId: agent.paneId,
        kind,
        text,
        keys,
        expectRevision,
        dataDir: this.dataDir,
      })
    }
    this._recordRateHit(uid)

    // Trigger immediate state + viewport refresh so UI reflects the action fast
    void this.refreshState().catch(() => {})
    for (const lease of this.leases.values()) {
      if (lease.uid === uid) {
        lease.lastSignature = ''
        setTimeout(() => void lease.tick?.(), 300)
      }
    }
    return { ok: true }
  }

  async readDiff({ uid, file = '' }) {
    if (this.state.agents.length === 0) await this.refreshState().catch(() => {})
    const { agent, hostCfg } = this._findAgentAndHost(uid)
    if (!agent) throw Object.assign(new Error(`External agent not found: ${uid}`), { statusCode: 404 })
    if (!agent.cwd) return { ok: true, cwd: '', branch: '', files: [], patch: '' }

    if (!agent.remote) {
      const diff = await readLocalGitDiff(agent.cwd, file)
      return { ok: true, cwd: agent.cwd, ...diff }
    }
    if (!hostCfg) return { ok: true, cwd: agent.cwd, branch: '', files: [], patch: '' }
    const raw = await readRemoteGitDiff(hostCfg, agent.cwd, file, { dataDir: this.dataDir })
    return { ok: true, cwd: agent.cwd, branch: '', ...parseGitDiffOutput(raw) }
  }

  dispose() {
    clearInterval(this.pollTimer)
    clearInterval(this.gcTimer)
    this.pollTimer = null
    this.gcTimer = null
    for (const id of [...this.leases.keys()]) this.releaseViewport(id)
    this.stateListeners.clear()
  }
}
