/**
 * Push-driven Herdr v22 Hub (`events.subscribe` + byte-offset `fs.watch` tailer + multiplexed SSE watch leases).
 *
 * STRICT ZERO-WRITE INVARIANT:
 * - Never imports ACP runtime/bridge/adapter or touches DSH session/workspace stores.
 * - Local updates are push-driven via 1 persistent Unix socket `events.subscribe` (30ms burst coalescing).
 * - Remote SSH hosts poll gently ONLY when enabled AND clients connected; disabled hosts NEVER fall back to local.
 * - Atomic pre-await dual-bucket rate limiting (`14 req/s` interactive vs `2 req/s` prompt/answer) with 409 rollback.
 */
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { parseApprovalOptions } from '../../shared/approval-options.js'
import { fleetDataDir } from '../config.js'
import { parseTranscriptLines, resolveTranscriptPath, TranscriptTailer } from './tailer.js'
import {
  ALLOWED_IDES, discoverMachines, executeAction, executeGitAction, fetchSnapshot, getCachedGitFiles,
  getCachedGitSummary, httpErr, installIntegration as runInstallIntegration, invalidateGitSummaryCache,
  invalidatePrStatusCache, listIntegrations as runListIntegrations, managePane, openLocalEventStream,
  openLocalIde, readFullGitDiffForJudge, readGitDiff, readGitSummary, readRemoteTranscriptTail,
  readVisiblePane, resolveHerdrSocketPath,
} from './transport.js'

const EVENT_COALESCE_MS = 30, REMOTE_STATE_POLL_MS = 4000, REMOTE_FRAME_POLL_MS = 2000
const RECONNECT_MIN_MS = 250, RECONNECT_MAX_MS = 5000, RATE_WINDOW_MS = 1000, PROMPT_RATE_MAX = 2, KEY_RATE_MAX = 14
const GIT_ACTIONS = Object.freeze(['commit', 'revert-file', 'push', 'create-pr', 'commit-push-pr'])
const CONFIRM_GIT_ACTIONS = new Set(['revert-file', 'push', 'create-pr', 'commit-push-pr'])
const GLOBAL_EVENT_TYPES = Object.freeze([
  'workspace.created', 'workspace.updated', 'workspace.renamed', 'workspace.closed',
  'worktree.created', 'worktree.removed',
  'pane.created', 'pane.closed', 'pane.updated', 'pane.exited', 'pane.agent_detected',
])

function computeFrameSignature(f) {
  const last = f.turns?.[f.turns.length - 1]
  const lastSig = last ? `${last.role}:${(last.text || '').length}:${(last.text || '').slice(-80)}:${(last.tools || []).length}` : ''
  const prSig = f.diffSummary?.pr ? `${f.diffSummary.pr.number || ''}:${f.diffSummary.pr.state || ''}:${f.diffSummary.pr.url || ''}` : ''
  const ds = f.diffSummary ? `${f.diffSummary.branch}:${f.diffSummary.changedCount}:${f.diffSummary.added}:${f.diffSummary.removed}:${prSig}` : ''
  return `${f.ok ? 1 : 0}|${f.agent?.bindingKey || ''}|${f.agent?.revision ?? ''}|${f.agent?.status ?? ''}|${f.revision ?? ''}|${f.transcriptBound ? 1 : 0}|${f.screen.length}|${f.screen.slice(-240)}|${f.turns.length}|${lastSig}|${f.options?.length || 0}|${ds}`
}

export class HerdrHub {
  constructor({ configStore, dataDir = fleetDataDir(), logger = null, socketPath = resolveHerdrSocketPath(), homeDir = os.homedir(), onBeforePrompt = null } = {}) {
    Object.assign(this, {
      configStore, dataDir, logger, socketPath, homeDir, onBeforePrompt, tailer: new TranscriptTailer({ homeDir }), disposed: false,
      state: { machines: [], workspaces: [], agents: [], discoveredMachines: [], updatedAt: 0, localOnline: false, error: null },
      listeners: new Set(), clientWatches: new Map(), watchedUids: new Map(), rateBuckets: new Map(), frameMeta: new Map(), discoveredCacheAt: 0,
      _eventStream: null, _pushConnected: false, _eventCount: 0, _reconnectTimer: null, _reconnectDelayMs: RECONNECT_MIN_MS, _paneScopedRequiresPaneId: false,
      _subscribedHasBarePaneEvents: false, _subscribedPaneIds: new Set(), _coalesceTimer: null, _pendingStateRefresh: false,
      _pendingFrameUids: new Set(), _remoteStateTimer: null, _remoteFrameTimer: null,
    })
  }

  _localMachine() { return { id: 'local', label: '本机', remote: false, socketPath: this.socketPath } }
  getMachineForId(machineId = 'local') {
    if (!machineId || machineId === 'local') return this._localMachine()
    const m = this._getEnabledSshHosts().find((h) => h.id === machineId) || null
    if (!m) throw httpErr(`远程主机未启用：${machineId}`, 404, { code: 'remote_disabled' })
    return m
  }
  getCachedDiffSummary(cwd, machineId = 'local') {
    if (!cwd) return null
    const m = (!machineId || machineId === 'local') ? this._localMachine() : (this._getEnabledSshHosts().find((h) => h.id === machineId) || null)
    return m ? getCachedGitSummary(m, cwd) : null
  }
  getCachedDiffFiles(cwd, machineId = 'local') {
    if (!cwd) return []
    const m = (!machineId || machineId === 'local') ? this._localMachine() : (this._getEnabledSshHosts().find((h) => h.id === machineId) || null)
    return m ? getCachedGitFiles(m, cwd) : []
  }
  refreshWatchedFrame(uid) {
    if (uid && this.watchedUids.has(uid)) void this._pushFrameForUid(uid, { force: true }).catch(() => {})
  }
  getCachedFrameMeta(uid) { return this.frameMeta.get(uid) || null }
  assertWritable(origin = 'dsh-ui') { return this._assertWritable(origin) }
  _statePayload() { return { ...this.state, writePolicy: this.configStore.load().writePolicy } }
  _emit(ev) { for (const fn of this.listeners) { try { fn(ev) } catch {} } }
  _needsBackground() { return !this.disposed && (this.listeners.size > 0 || this.clientWatches.size > 0) }
  getActiveLeaseCount() { return this.clientWatches.size }
  getTelemetry() {
    return {
      pushConnected: Boolean(this._pushConnected && this._eventStream),
      eventCount: this._eventCount,
      activeWatchers: this.tailer.getActiveWatcherCount(),
      activeLeases: this.getActiveLeaseCount(),
      remoteEnabledCount: this._getEnabledSshHosts().length,
    }
  }

  _getEnabledSshHosts() {
    return (this.configStore.load().sshHosts || [])
      .filter((h) => h && h.enabled !== false && h.host)
      .map((h) => ({ ...h, remote: true, dataDir: this.dataDir }))
  }

  async getDiscoveredMachines(force = false) {
    const now = Date.now()
    if (!force && now - this.discoveredCacheAt < 60_000) return this.state.discoveredMachines
    this.discoveredCacheAt = now
    this.state.discoveredMachines = await discoverMachines()
    return this.state.discoveredMachines
  }

  async _refreshLocalSnapshot() {
    const local = await fetchSnapshot(this._localMachine())
    const prev = new Map(this.state.agents.filter((a) => !a.remote).map((a) => [a.uid, `${a.revision}:${a.status}:${a.bindingKey}`]))
    this.state = {
      machines: [local.machine, ...this.state.machines.filter((m) => m.remote)],
      workspaces: [...local.workspaces, ...this.state.workspaces.filter((w) => w.remote)],
      agents: [...local.agents, ...this.state.agents.filter((a) => a.remote)],
      discoveredMachines: this.state.discoveredMachines, updatedAt: Date.now(),
      localOnline: local.ok, error: local.ok ? null : local.machine.error,
    }
    this._emit({ type: 'state', payload: this._statePayload() })
    return local.agents.filter((a) => this.watchedUids.has(a.uid) && prev.get(a.uid) !== `${a.revision}:${a.status}:${a.bindingKey}`).map((a) => a.uid)
  }

  async getState({ discover = false } = {}) {
    const local = await fetchSnapshot(this._localMachine())
    const machines = [local.machine], workspaces = [...local.workspaces], agents = [...local.agents]
    const sshHosts = this._getEnabledSshHosts()
    if (sshHosts.length > 0) {
      for (const r of await Promise.all(sshHosts.map((h) => fetchSnapshot(h)))) {
        machines.push(r.machine); workspaces.push(...r.workspaces); agents.push(...r.agents)
      }
    }
    const discoveredMachines = discover ? await this.getDiscoveredMachines(true) : this.state.discoveredMachines
    this.state = { machines, workspaces, agents, discoveredMachines, updatedAt: Date.now(), localOnline: local.ok, error: local.ok ? null : local.machine.error }
    const payload = this._statePayload()
    this._emit({ type: 'state', payload })
    this._maybeUpgradePushSubscriptions()
    return payload
  }

  refreshState({ includeDiscovered = false } = {}) { return this.getState({ discover: includeDiscovered }) }

  _buildSubscriptions() {
    const subs = GLOBAL_EVENT_TYPES.map((type) => ({ type }))
    const paneIds = [], seen = new Set()
    for (const uid of this.watchedUids.keys()) {
      if (uid.startsWith('local:')) { const pid = uid.slice(6); if (pid && !seen.has(pid)) { seen.add(pid); paneIds.push(pid) } }
    }
    for (const a of this.state.agents) {
      if (!a.remote && a.paneId && !seen.has(a.paneId) && paneIds.length < 32) { seen.add(a.paneId); paneIds.push(a.paneId) }
    }
    if (paneIds.length > 0) {
      for (const pane_id of paneIds) subs.push({ type: 'pane.agent_status_changed', pane_id }, { type: 'pane.scroll_changed', pane_id })
      return { subs, paneIds, barePaneEvents: false }
    }
    if (!this._paneScopedRequiresPaneId) {
      subs.push({ type: 'pane.agent_status_changed' }, { type: 'pane.scroll_changed' })
      return { subs, paneIds: [], barePaneEvents: true }
    }
    return { subs, paneIds: [], barePaneEvents: false }
  }

  _openPushStream() {
    if (!this._needsBackground() || this._eventStream) return
    clearTimeout(this._reconnectTimer); this._reconnectTimer = null
    const { subs, paneIds, barePaneEvents } = this._buildSubscriptions()
    this._subscribedPaneIds = new Set(paneIds)
    this._subscribedHasBarePaneEvents = barePaneEvents
    const stream = openLocalEventStream({
      socketPath: this.socketPath, subscriptions: subs,
      onReady: () => { if (this._eventStream === stream) { this._pushConnected = true; this._reconnectDelayMs = RECONNECT_MIN_MS } },
      onEvent: (msg) => this._onPushEvent(msg),
      onError: (err) => {
        if (this._eventStream !== stream) return
        if (!this._paneScopedRequiresPaneId && (err?.code === 'invalid_request' || /pane_id/.test(String(err?.message || '')))) {
          this._paneScopedRequiresPaneId = true; this._closePushStream(); this._openPushStream()
        }
      },
      onClose: () => {
        if (this._eventStream !== stream) return
        this._eventStream = null; this._pushConnected = false
        if (!this._needsBackground()) return
        const delay = this._reconnectDelayMs
        this._reconnectDelayMs = Math.min(delay * 2, RECONNECT_MAX_MS)
        this._reconnectTimer = setTimeout(() => { this._reconnectTimer = null; this._openPushStream(); void this._refreshLocalSnapshot().catch(() => {}) }, delay)
        this._reconnectTimer.unref?.()
      },
    })
    this._eventStream = stream
  }

  _closePushStream() {
    clearTimeout(this._reconnectTimer); this._reconnectTimer = null
    clearTimeout(this._coalesceTimer); this._coalesceTimer = null
    this._pushConnected = false
    if (this._eventStream) { const s = this._eventStream; this._eventStream = null; s.close() }
  }

  _maybeUpgradePushSubscriptions() {
    if (!this._eventStream || this._subscribedHasBarePaneEvents) return
    for (const uid of this.watchedUids.keys()) {
      if (uid.startsWith('local:') && !this._subscribedPaneIds.has(uid.slice(6))) {
        this._closePushStream(); this._openPushStream(); return
      }
    }
  }

  _onPushEvent(msg) {
    if (!msg || typeof msg !== 'object') return
    this._eventCount += 1
    const ev = String(msg.event || msg.type || msg.data?.type || '').toLowerCase()
    const paneId = msg.pane_id || msg.data?.pane_id || msg.data?.pane?.pane_id || null
    if (ev !== 'pane.scroll_changed' && ev !== 'pane_scroll_changed' && ev !== 'pane_output_changed') this._pendingStateRefresh = true
    if (paneId) {
      const uid = `local:${paneId}`
      if (this.watchedUids.has(uid)) this._pendingFrameUids.add(uid)
    } else {
      for (const uid of this.watchedUids.keys()) if (uid.startsWith('local:')) this._pendingFrameUids.add(uid)
    }
    if (!this._coalesceTimer) {
      this._coalesceTimer = setTimeout(() => void this._flushPendingEvents(), EVENT_COALESCE_MS)
      this._coalesceTimer.unref?.()
    }
  }

  async _flushPendingEvents() {
    this._coalesceTimer = null
    if (this.disposed) return
    const needState = this._pendingStateRefresh
    const frameUids = new Set(this._pendingFrameUids)
    this._pendingStateRefresh = false; this._pendingFrameUids.clear()
    if (needState) {
      try { for (const uid of await this._refreshLocalSnapshot()) frameUids.add(uid) } catch {}
    }
    await Promise.all([...frameUids].map((uid) => this._pushFrameForUid(uid).catch(() => {})))
  }

  _syncBackgroundDrivers() {
    const active = this._needsBackground()
    active ? this._openPushStream() : this._closePushStream()
    const needRemote = active && this._getEnabledSshHosts().length > 0
    const toggle = (key, on, ms, fn) => {
      if (on && !this[key]) { this[key] = setInterval(fn, ms); this[key].unref?.() }
      else if (!on && this[key]) { clearInterval(this[key]); this[key] = null }
    }
    toggle('_remoteStateTimer', needRemote, REMOTE_STATE_POLL_MS, () => void this.getState().catch(() => {}))
    const hasRemoteWatch = needRemote && [...this.watchedUids.keys()].some((u) => u.startsWith('ssh:'))
    toggle('_remoteFrameTimer', hasRemoteWatch, REMOTE_FRAME_POLL_MS, () => {
      for (const uid of this.watchedUids.keys()) if (uid.startsWith('ssh:')) void this._pushFrameForUid(uid).catch(() => {})
    })
  }

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {}
    this.listeners.add(fn); this._syncBackgroundDrivers()
    if (this.state.updatedAt === 0) void this.getState().catch(() => {})
    return () => { this.listeners.delete(fn); this._syncBackgroundDrivers() }
  }

  _detachClientFromUid(clientId, uid) {
    const w = this.watchedUids.get(uid)
    if (!w) return
    w.clients.delete(clientId)
    if (w.clients.size === 0) { try { w.unwatchTranscript?.() } catch {}; w.unwatchTranscript = null; w.watchedPath = null; this.watchedUids.delete(uid) }
  }

  setClientWatch(clientId, uid) {
    if (!clientId || typeof clientId !== 'string') throw httpErr('missing clientId', 400)
    const prevUid = this.clientWatches.get(clientId) || null, nextUid = typeof uid === 'string' && uid.trim() ? uid.trim() : null
    if (prevUid && prevUid !== nextUid) this._detachClientFromUid(clientId, prevUid)
    if (!nextUid) { this.clientWatches.delete(clientId); this._syncBackgroundDrivers(); return { ok: true, clientId, uid: null, activeLeases: this.getActiveLeaseCount() } }
    this.clientWatches.set(clientId, nextUid)
    let w = this.watchedUids.get(nextUid)
    if (!w) { w = { clients: new Set(), lastSignature: '', inFlight: false, rerun: false, unwatchTranscript: null, watchedPath: null }; this.watchedUids.set(nextUid, w) }
    w.clients.add(clientId); this._syncBackgroundDrivers(); this._maybeUpgradePushSubscriptions()
    void this._pushFrameForUid(nextUid, { force: true }).catch(() => {})
    return { ok: true, clientId, uid: nextUid, activeLeases: this.getActiveLeaseCount() }
  }

  releaseClient(clientId) {
    const prevUid = this.clientWatches.get(clientId)
    if (!prevUid) return false
    this.clientWatches.delete(clientId); this._detachClientFromUid(clientId, prevUid); this._syncBackgroundDrivers()
    return true
  }

  _findAgentAndHost(uid) {
    const agent = this.state.agents.find((a) => a.uid === uid) || null
    if (!agent) return { agent: null, hostCfg: null }
    if (!agent.remote) return { agent, hostCfg: this._localMachine() }
    return { agent, hostCfg: this._getEnabledSshHosts().find((h) => h.id === agent.machineId) || null }
  }

  _bindTranscriptWatch(uid, filePath, family) {
    const w = this.watchedUids.get(uid)
    if (!w || (w.watchedPath === filePath && w.unwatchTranscript)) return
    try { w.unwatchTranscript?.() } catch {}
    w.unwatchTranscript = null; w.watchedPath = null
    if (!filePath) return
    w.watchedPath = filePath
    w.unwatchTranscript = this.tailer.watch(filePath, family, () => { void this._pushFrameForUid(uid).catch(() => {}) })
  }

  async readViewportFrame(uid) {
    if (this.state.agents.length === 0) await this.getState().catch(() => {})
    const { agent, hostCfg } = this._findAgentAndHost(uid)
    const empty = (error, ag = null) => ({ ok: false, uid, found: false, agent: ag, screen: '', revision: null, screenRevision: null, truncated: false, turns: [], transcriptBound: false, approval: null, options: [], diffSummary: null, error })
    if (!agent) return empty('未找到目标外部 Agent')
    if (agent.remote && !hostCfg) return empty(`远程主机「${agent.machineLabel || agent.machineId}」已停用或不可用`, agent)

    let screen = '', screenRevision = null, truncated = false
    const [paneRes, diffSummary] = await Promise.all([
      readVisiblePane(hostCfg, agent.paneId, { lines: 140, source: 'visible', stripAnsi: false }).catch(() => null),
      agent.cwd ? readGitSummary(hostCfg, agent.cwd).catch(() => null) : Promise.resolve(null),
    ])
    if (paneRes) { screen = paneRes.text || ''; screenRevision = paneRes.revision ?? null; truncated = Boolean(paneRes.truncated) }

    let turns = [], transcriptBound = false
    try {
      if (!agent.remote) {
        const fp = resolveTranscriptPath(agent, this.homeDir)
        this._bindTranscriptWatch(uid, fp, agent.family)
        if (fp) { transcriptBound = true; turns = this.tailer.readTurns(fp, agent.family) }
      } else if (agent.agentSession?.kind === 'path' && agent.agentSession?.value) {
        transcriptBound = true
        turns = parseTranscriptLines(await readRemoteTranscriptTail(hostCfg, agent.agentSession.value), agent.family)
      }
    } catch {}

    const approval = parseApprovalOptions(screen)
    const options = approval?.options || []
    if (this.frameMeta.size >= 128) this.frameMeta.delete(this.frameMeta.keys().next().value)
    this.frameMeta.set(uid, { revision: screenRevision ?? agent.revision ?? null, approval, options, diffSummary, ts: Date.now() })
    const attachCommand = agent.remote ? `herdr --remote ${hostCfg.user ? `${hostCfg.user}@${hostCfg.host}` : hostCfg.host}` : `herdr agent focus ${agent.paneId}`
    return {
      ok: true, uid, found: true,
      agent: { ...agent, hasApprovalPrompt: Boolean(approval), transcriptBound, attachCommand },
      screen, revision: screenRevision ?? agent.revision ?? null, screenRevision, truncated,
      turns, transcriptBound, approval, options, diffSummary, ts: Date.now(),
    }
  }

  async _pushFrameForUid(uid, { force = false } = {}) {
    const w = this.watchedUids.get(uid)
    if (!w || w.clients.size === 0 || this.disposed) return
    if (w.inFlight) { w.rerun = true; return }
    w.inFlight = true
    try {
      const frame = await this.readViewportFrame(uid)
      if (!this.watchedUids.has(uid) || this.disposed) return
      const sig = computeFrameSignature(frame)
      if (force || sig !== w.lastSignature) { w.lastSignature = sig; this._emit({ type: 'frame', uid, payload: frame }) }
    } finally {
      w.inFlight = false
      if (w.rerun && this.watchedUids.has(uid) && !this.disposed) { w.rerun = false; void this._pushFrameForUid(uid).catch(() => {}) }
    }
  }

  _assertWritable(origin) {
    const { writePolicy } = this.configStore.load()
    if (writePolicy === 'read-only') throw httpErr('当前处于「只读观察」模式，请在设置中放开写入策略', 403, { code: 'read_only_policy' })
    if (writePolicy === 'dsh-only' && origin !== 'dsh-ui') throw httpErr('写入策略仅允许 DSH 界面交互', 403, { code: 'dsh_only_policy' })
  }

  _reserveRateSlot(uid, kind) {
    const interactive = kind === 'text' || kind === 'keys'
    const key = `${uid}:${interactive ? 'key' : 'prompt'}`
    const cap = interactive ? KEY_RATE_MAX : PROMPT_RATE_MAX
    const now = Date.now()
    const bucket = (this.rateBuckets.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS)
    if (bucket.length >= cap) throw httpErr(interactive ? '按键发送过快，请稍候' : 'Too many actions; slow down (2 req/s cap)', 429, { code: 'rate_limited' })
    bucket.push(now); this.rateBuckets.set(key, bucket)
    return () => { const cur = this.rateBuckets.get(key) || []; const i = cur.lastIndexOf(now); if (i >= 0) cur.splice(i, 1) }
  }

  async act({ uid, kind, text, keys, expectRevision, skipCheckpoint = false, origin = 'dsh-ui' }) {
    this._assertWritable(origin)
    const rollback = this._reserveRateSlot(uid, kind)
    try {
      if (this.state.agents.length === 0) await this.getState()
      const { agent, hostCfg } = this._findAgentAndHost(uid)
      if (!agent) throw httpErr(`External agent not found: ${uid}`, 404)
      if (agent.remote && !hostCfg) throw httpErr(`SSH host disabled or not configured: ${agent.machineId}`, 404, { code: 'remote_disabled' })
      if (kind === 'prompt' && !skipCheckpoint && typeof this.onBeforePrompt === 'function' && !agent.remote && agent.cwd) {
        await this.onBeforePrompt(agent, text).catch(() => {})
      }
      await executeAction(hostCfg, { paneId: agent.paneId, kind, text, keys, expectRevision, isShell: Boolean(agent.isShell) })
    } catch (err) { if (err?.statusCode === 409) rollback(); throw err }
    this.frameMeta.delete(uid)
    if (this.watchedUids.has(uid)) {
      const t = setTimeout(() => void this._pushFrameForUid(uid, { force: true }).catch(() => {}), kind === 'text' || kind === 'keys' ? 80 : 180)
      t.unref?.()
    }
    if (kind === 'prompt' || kind === 'answer') void this._refreshLocalSnapshot().catch(() => {})
    return { ok: true }
  }

  async readDiff({ uid, file = '' }) {
    if (this.state.agents.length === 0) await this.getState().catch(() => {})
    const { agent, hostCfg } = this._findAgentAndHost(uid)
    if (!agent) throw httpErr(`External agent not found: ${uid}`, 404)
    if (!agent.cwd) return { ok: true, cwd: '', branch: '', files: [], patch: '', truncated: false, stagedOnly: false, clean: true, pr: null }
    if (agent.remote && !hostCfg) return { ok: false, cwd: agent.cwd, branch: '', files: [], patch: '', truncated: false, stagedOnly: false, clean: true, pr: null, transportError: '远程主机已停用' }
    return readGitDiff(hostCfg, agent.cwd, file)
  }

  async readFullDiffForJudge({ uid, maxBytes = 64 * 1024 } = {}) {
    if (this.state.agents.length === 0) await this.getState().catch(() => {})
    const { agent, hostCfg } = this._findAgentAndHost(uid)
    if (!agent) throw httpErr(`Agent not found: ${uid}`, 404, { code: 'agent_not_found' })
    if (!agent.cwd) throw httpErr('Target agent has no working directory', 400, { code: 'missing_cwd' })
    if (agent.remote && !hostCfg) throw httpErr(`SSH host disabled or not configured: ${agent.machineId}`, 404, { code: 'remote_disabled' })
    return readFullGitDiffForJudge(hostCfg, agent.cwd, { maxBytes })
  }

  async openInIde({ uid, ide, origin = 'dsh-ui' } = {}) {
    this._assertWritable(origin)
    const cleanUid = String(uid || '').trim()
    if (!cleanUid) throw httpErr('Missing uid', 400, { code: 'missing_uid' })
    const cleanIde = String(ide || '').trim().toLowerCase()
    if (!ALLOWED_IDES.includes(cleanIde)) throw httpErr(`Unsupported IDE: ${cleanIde || 'empty'}`, 400, { code: 'invalid_ide' })
    const now = Date.now(), key = `${cleanUid}:ide`
    const bucket = (this.rateBuckets.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS)
    if (bucket.length >= 2) throw httpErr('打开 IDE 请求过于频繁，请稍候', 429, { code: 'rate_limited' })
    bucket.push(now); this.rateBuckets.set(key, bucket)
    if (this.state.agents.length === 0) await this.getState().catch(() => {})
    const { agent } = this._findAgentAndHost(cleanUid)
    if (!agent) throw httpErr(`Agent not found: ${cleanUid}`, 404, { code: 'agent_not_found' })
    if (agent.remote) throw httpErr('远程 SSH 主机不支持在本机打开 IDE', 400, { code: 'remote_ide_unsupported' })
    if (!agent.cwd) throw httpErr('Target agent has no working directory', 400, { code: 'missing_cwd' })
    return openLocalIde(agent.cwd, cleanIde)
  }

  async gitAction({ uid, action, message = '', file = '', title = '', body = '', base = '', draft = false, confirmed = false, origin = 'dsh-ui' } = {}) {
    this._assertWritable(origin)
    if (!GIT_ACTIONS.includes(action)) throw httpErr(`Unsupported git action: ${action}`, 400, { code: 'invalid_action' })
    if (CONFIRM_GIT_ACTIONS.has(action) && confirmed !== true) throw httpErr(`执行 ${action} 需要显式二次确认（confirmed: true）`, 400, { code: 'confirmation_required' })
    if (this.state.agents.length === 0) await this.getState().catch(() => {})
    const { agent, hostCfg } = this._findAgentAndHost(uid)
    if (!agent) throw httpErr(`External agent not found: ${uid}`, 404)
    if (agent.remote && !hostCfg) throw httpErr(`SSH host disabled or not configured: ${agent.machineId}`, 404, { code: 'remote_disabled' })
    if (!agent.cwd) throw httpErr('Target agent has no working directory', 400)
    const result = await executeGitAction(hostCfg, { cwd: agent.cwd, action, message, file, title, body, base, draft, confirmed })
    invalidateGitSummaryCache(agent.cwd, hostCfg)
    if (action === 'push') invalidatePrStatusCache(agent.cwd, hostCfg)
    const diff = await readGitDiff(hostCfg, agent.cwd, '')
    if (this.watchedUids.has(uid)) void this._pushFrameForUid(uid, { force: true }).catch(() => {})
    return { ok: true, result, diff }
  }

  listIntegrations() { return runListIntegrations(this._localMachine()) }

  installIntegration(id, { origin = 'dsh-ui' } = {}) {
    this._assertWritable(origin)
    return runInstallIntegration(this._localMachine(), id)
  }

  async manage({ action, uid, machineId = 'local', confirmed = false, origin = 'dsh-ui', skipStateRefresh = false, ...params }) {
    this._assertWritable(origin)
    const operationId = `herdr-op-${randomUUID().slice(0, 10)}`
    if (action === 'rename' || action === 'focus' || action === 'close-pane' || action === 'split-spawn') {
      if (this.state.agents.length === 0) await this.getState()
      const { agent, hostCfg } = this._findAgentAndHost(uid)
      if (!agent) throw httpErr(`Pane not found: ${uid}`, 404)
      if (agent.remote && !hostCfg) throw httpErr(`远程主机不可用：${agent.machineId}`, 404, { code: 'remote_disabled' })
      if (action === 'close-pane' && confirmed !== true) throw httpErr('关闭窗格需要显式二次确认（confirmed: true）', 400, { code: 'confirmation_required' })
      const res = await managePane(hostCfg, { ...params, action, paneId: agent.paneId, isAgent: !agent.isShell, ...(action === 'split-spawn' ? { cwd: params.cwd || agent.cwd, splitFromPaneId: agent.paneId } : {}) })
      if (action !== 'focus' && !skipStateRefresh) await this.getState().catch(() => {})
      return { operationId, ...res }
    }
    if (action === 'create' || action === 'create-agent') {
      const isRemote = Boolean(machineId && machineId !== 'local')
      const machine = isRemote ? this._getEnabledSshHosts().find((h) => h.id === machineId) : this._localMachine()
      if (isRemote && !machine) throw httpErr(`远程主机未启用：${machineId}`, 404, { code: 'remote_disabled' })
      const res = await managePane(machine, { ...params, action: 'create' })
      if (!skipStateRefresh) await this.getState().catch(() => {})
      return { operationId, ...res }
    }
    throw httpErr(`Unknown Herdr manage action: ${action}`, 400)
  }

  dispose() {
    this.disposed = true
    this._closePushStream()
    clearInterval(this._remoteStateTimer); clearInterval(this._remoteFrameTimer)
    this._remoteStateTimer = null; this._remoteFrameTimer = null
    for (const w of this.watchedUids.values()) { try { w.unwatchTranscript?.() } catch {} }
    this.watchedUids.clear(); this.clientWatches.clear(); this.listeners.clear(); this.frameMeta.clear()
    this.tailer.dispose()
  }
}
