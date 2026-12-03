/**
 * Remote Herdr Federation Provider & Manager:
 *  - `RemoteHerdrProvider`: implements the `ProviderRegistry` contract (`kind: 'remote-herdr'`,
 *    `idPrefix: 'm:<label>:'`), wraps a connected remote client + `HerdrState`, tags panes with
 *    `machine`, `isRemote: true`, `remoteTarget`, enforces per-machine `readOnly` locks, and exposes
 *    `getTerminalClient(paneId)` for `TerminalBridge`.
 *  - `RemoteHerdrManager`: coordinates `MachineRegistry`, `ProviderRegistry`, active remote providers,
 *    on-demand toggle/reconnect, `connectAllReachable`, custom machine add/remove, and pane routing.
 */
import { HerdrState } from '../../herdr/state.js'
import { MachineRegistry, assertValidMachineLabel } from '../../herdr/machines.js'
import { createRemoteMachineClient } from '../../herdr/remote-client.js'
import { createActions, mapHerdrError } from '../actions.js'
import { FleetError } from '../errors.js'
import { buildState } from '../model.js'
import { spawnAgent } from '../spawn.js'
import { POLICIES } from '../writability.js'
import { namespacePaneId } from './registry.js'
import { locateRemoteTranscript, REMOTE_TAIL_INITIAL_WINDOW_BYTES } from '../viewports.js'
import { parseLines } from '../../transcripts/reader.js'
import * as agyAdapter from '../../transcripts/agy.js'
import * as claudeAdapter from '../../transcripts/claude.js'
import * as codexAdapter from '../../transcripts/codex.js'
import * as piAdapter from '../../transcripts/pi.js'

const REMOTE_TRANSCRIPT_ADAPTERS = {
  pi: piAdapter,
  claude: claudeAdapter,
  'claude-code': claudeAdapter,
  claudecode: claudeAdapter,
  codex: codexAdapter,
  agy: agyAdapter,
  antigravity: agyAdapter,
  'antigravity-cli': agyAdapter,
}

export const MACHINE_READ_ONLY_ERROR = 'machine-read-only'

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function readOnlyResponse(pane) {
  const out = {
    ok: false,
    error: MACHINE_READ_ONLY_ERROR,
    reason: 'policy-denied',
    message: 'This remote machine is locked read-only.',
  }
  if (typeof pane === 'string' && pane !== '') out.pane = pane
  return out
}

/**
 * Parse a namespaced remote pane id (`m:<label>:<rawPaneId>`).
 * Returns null for local (`w1:p1`) or bot (`bot:*`) pane ids.
 */
export function parseRemotePaneId(paneId) {
  if (typeof paneId !== 'string' || !paneId.startsWith('m:')) return null
  const secondColon = paneId.indexOf(':', 2)
  if (secondColon <= 2 || secondColon === paneId.length - 1) return null
  const label = paneId.slice(2, secondColon)
  const rawPaneId = paneId.slice(secondColon + 1)
  return { label, rawPaneId }
}

/**
 * ProviderRegistry-compatible provider representing one remote Herdr machine (`m:<label>:*`).
 */
export class RemoteHerdrProvider {
  #remote
  #state = null
  #actions = null
  #policy
  #store
  #pollIntervalMs
  #now
  #sleep
  #log
  #readOnly
  #listeners = new Set()
  #unsubRemoteStatus = null
  #onStateChange
  #onStateStatus
  #publicToRaw = new Map()
  #stopped = false
  #remotePool = null
  #viewports = null

  constructor({
    label,
    target = null,
    session = null,
    readOnly = false,
    remoteClient = null,
    client = null,
    state = null,
    store = null,
    policy = 'all',
    pollIntervalMs = 3000,
    remotePool = null,
    pool = null,
    viewports = null,
    now = Date.now,
    sleep,
    log = () => {},
  } = {}) {
    assertValidMachineLabel(label)
    this.id = `remote-herdr:${label}`
    this.kind = 'remote-herdr'
    this.idPrefix = `m:${label}:`
    this.label = label
    this.target = target ?? remoteClient?.target ?? label
    this.session = session ?? remoteClient?.session ?? null

    this.#readOnly = readOnly === true
    this.#store = isPlainObject(store) ? store : null
    this.#policy = policy
    this.#remotePool = remotePool ?? pool ?? null
    this.#viewports = viewports ?? null
    this.#pollIntervalMs = Number.isFinite(pollIntervalMs) && pollIntervalMs >= 50 ? Math.floor(pollIntervalMs) : 3000
    this.#now = typeof now === 'function' ? now : Date.now
    this.#sleep = sleep
    this.#log = typeof log === 'function' ? log : () => {}

    this.#onStateChange = () => {
      if (!this.#stopped) this.#notify()
    }
    this.#onStateStatus = () => {
      if (!this.#stopped) this.#notify()
    }

    if (remoteClient) {
      this.#remote = remoteClient
    } else if (client) {
      // Allow direct client injection (useful for unit tests).
      this.#remote = {
        label: this.label,
        target: this.target,
        session: this.session,
        status: 'connected',
        transport: client.socketPath?.startsWith('cli:') ? 'cli' : 'ssh-tunnel',
        latencyMs: null,
        lastError: null,
        getClient: () => client,
        connect: async () => ({ ok: true, status: 'connected', transport: 'ssh-tunnel', latencyMs: null, lastError: null }),
        reconnect: async () => ({ ok: true, status: 'connected', transport: 'ssh-tunnel', latencyMs: null, lastError: null }),
        stop: () => { client.close?.() },
        onStatus: () => () => {},
      }
    } else {
      this.#remote = createRemoteMachineClient({ label: this.label, target: this.target, session: this.session })
    }

    if (state) {
      this.#attachState(state, client ?? this.#remote.getClient?.() ?? null)
    }
  }

  get readOnly() { return this.#readOnly }
  get state() { return this.#state }
  get status() {
    if (this.#remote.status === 'connecting') return 'connecting'
    if (this.#remote.status === 'offline') return 'offline'
    if (this.#state && this.#state.health?.connected === false) {
      return this.#remote.status === 'connected' ? 'degraded' : this.#remote.status
    }
    return this.#remote.status ?? 'offline'
  }
  get transport() { return this.#remote.transport ?? null }
  get latencyMs() { return this.#remote.latencyMs ?? null }
  get lastError() { return this.#remote.lastError ?? (this.#state?.health?.connected === false ? this.#state.health.error : null) }

  get paneCount() {
    return this.#state?.snapshot?.panes?.length ?? 0
  }

  get activeCount() {
    const panes = this.#state?.snapshot?.panes ?? []
    let count = 0
    for (const pane of panes) {
      const isAgent = typeof pane?.agent === 'string' && pane.agent !== ''
      if (isAgent && (pane.agentStatus === 'working' || pane.agentStatus === 'blocked')) count += 1
    }
    return count
  }

  onChange(listener) {
    if (typeof listener !== 'function') throw new TypeError('RemoteHerdrProvider.onChange: listener must be a function')
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  setReadOnly(value) {
    const next = value === true
    if (this.#readOnly === next) return
    this.#readOnly = next
    this.#notify()
  }

  setPolicy(policy) {
    if (typeof this.#policy !== 'function') {
      this.#policy = policy
      this.#notify()
    }
  }

  #notify() {
    for (const listener of [...this.#listeners]) {
      try { listener() } catch { /* broken listener must not break provider */ }
    }
  }

  #resolvePolicy(overridePolicy) {
    if (typeof overridePolicy === 'string' && POLICIES.includes(overridePolicy)) {
      return { write: overridePolicy, dshPanes: this.#store?.dshPanes ?? new Set() }
    }
    if (this.#store) {
      const write = POLICIES.includes(this.#store.policy) ? this.#store.policy : 'read-only'
      return { write, dshPanes: this.#store.dshPanes ?? new Set() }
    }
    const value = typeof this.#policy === 'function' ? this.#policy() : this.#policy
    if (typeof value === 'string') {
      return { write: POLICIES.includes(value) ? value : 'read-only', dshPanes: new Set() }
    }
    if (isPlainObject(value)) {
      const write = POLICIES.includes(value.write) ? value.write : 'read-only'
      const dshPanes = value.dshPanes instanceof Set ? value.dshPanes : new Set(Array.isArray(value.dshPanes) ? value.dshPanes : [])
      return { write, dshPanes }
    }
    return { write: 'read-only', dshPanes: new Set() }
  }

  #makeScopedStore(overridePolicy) {
    const provider = this
    return {
      get policy() {
        return provider.#readOnly ? 'read-only' : provider.#resolvePolicy(overridePolicy).write
      },
      get dshPanes() {
        const base = provider.#resolvePolicy(overridePolicy).dshPanes
        return {
          has(rawId) {
            const pub = namespacePaneId(rawId, provider.idPrefix)
            return base.has(rawId) || base.has(pub)
          },
          add(rawId) {
            const pub = namespacePaneId(rawId, provider.idPrefix)
            base.add?.(pub)
          },
          delete(rawId) {
            const pub = namespacePaneId(rawId, provider.idPrefix)
            base.delete?.(rawId)
            base.delete?.(pub)
          },
        }
      },
    }
  }

  #detachState() {
    if (!this.#state) return
    this.#state.off?.('change', this.#onStateChange)
    this.#state.off?.('status', this.#onStateStatus)
    this.#state.stop?.()
    this.#state = null
    this.#actions = null
  }

  #attachState(state, client) {
    this.#detachState()
    this.#state = state
    this.#state.on?.('change', this.#onStateChange)
    this.#state.on?.('status', this.#onStateStatus)
    if (client && typeof client.request === 'function') {
      this.#actions = createActions({
        client,
        state: this.#state,
        store: this.#makeScopedStore(),
        log: this.#log,
        now: () => this.#clock(),
        sleep: this.#sleep,
      })
    }
  }

  #clock() {
    const value = Number(this.#now())
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
  }

  #toPublicId(rawId) {
    return namespacePaneId(rawId, this.idPrefix)
  }

  #resolveRawPaneId(paneId) {
    if (typeof paneId !== 'string' || paneId === '') return ''
    if (this.#publicToRaw.has(paneId)) return this.#publicToRaw.get(paneId)
    if (paneId.startsWith(this.idPrefix)) return paneId.slice(this.idPrefix.length)
    return paneId
  }

  async start() {
    this.#stopped = false
    if (!this.#unsubRemoteStatus && typeof this.#remote.onStatus === 'function') {
      this.#unsubRemoteStatus = this.#remote.onStatus(() => {
        if (!this.#stopped) this.#notify()
      })
    }

    if (!this.#state) {
      let client = this.#remote.getClient?.() ?? null
      if (!client) {
        await this.#remote.connect?.()
        if (this.#stopped) return this
        client = this.#remote.getClient?.() ?? null
      }
      if (client) {
        const state = new HerdrState(client, {
          pollIntervalMs: this.#pollIntervalMs,
          now: this.#now,
          session: this.session,
        })
        this.#attachState(state, client)
      }
    }

    if (this.#state) {
      await this.#state.start?.()
    }
    this.#notify()
    return this
  }

  async reconnect() {
    this.#stopped = false
    this.#detachState()
    await this.#remote.reconnect?.()
    if (this.#stopped) return this
    const client = this.#remote.getClient?.() ?? null
    if (client) {
      const state = new HerdrState(client, {
        pollIntervalMs: this.#pollIntervalMs,
        now: this.#now,
        session: this.session,
      })
      this.#attachState(state, client)
      await this.#state.start?.()
    }
    this.#notify()
    return this
  }

  stop() {
    this.#stopped = true
    if (typeof this.#unsubRemoteStatus === 'function') {
      try { this.#unsubRemoteStatus() } catch { /* ignore */ }
      this.#unsubRemoteStatus = null
    }
    this.#detachState()
    this.#remote.stop?.()
    this.#publicToRaw.clear()
    this.#notify()
  }

  /** List remote panes tagged with `machine`, `isRemote: true`, `remoteTarget`, and `m:<label>:*` ids. */
  listPanes({ now, policy } = {}) {
    if (!this.#state) return []
    const at = typeof now === 'number' && Number.isFinite(now) && now >= 0 ? Math.floor(now) : this.#clock()
    const resolved = this.#resolvePolicy(policy)
    const built = buildState({
      snapshot: this.#state.snapshot,
      health: this.#state.health,
      stale: this.#state.stale,
      policy: {
        write: this.#readOnly ? 'read-only' : resolved.write,
        dshPanes: resolved.dshPanes,
      },
      now: at,
    })

    const nextMap = new Map()
    const panes = built.panes.map((pane) => {
      const rawId = pane.id
      const publicId = this.#toPublicId(rawId)
      const publicWorkspaceId = this.#toPublicId(pane.workspaceId)
      const publicTabId = this.#toPublicId(pane.tabId)
      nextMap.set(publicId, rawId)

      let writable = pane.writable
      let writableReason = pane.writableReason
      if (this.#readOnly) {
        writable = false
        writableReason = pane.agent === null ? 'not-an-agent' : 'policy-read-only'
      } else if (resolved.write === 'dsh-only' && pane.agent !== null) {
        const owned = resolved.dshPanes.has(publicId) || resolved.dshPanes.has(rawId)
        if (owned && this.#state.health?.connected === true && this.#state.stale !== true) {
          writable = true
          writableReason = null
        }
      }

      return {
        ...pane,
        id: publicId,
        workspaceId: publicWorkspaceId,
        tabId: publicTabId,
        focused: false,
        writable,
        writableReason,
        machine: this.label,
        isRemote: true,
        remoteTarget: this.target,
      }
    })
    this.#publicToRaw = nextMap
    return panes
  }

  /** Expose the underlying remote HerdrClient + rawPaneId + readOnly lock for TerminalBridge. */
  getTerminalClient(paneId) {
    const client = this.#remote.getClient?.() ?? null
    if (!client) return null
    const rawPaneId = this.#resolveRawPaneId(paneId)
    return {
      client,
      rawPaneId,
      readOnly: this.#readOnly,
      state: this.#state,
      label: this.label,
      target: this.target,
      transport: this.transport,
    }
  }

  /** Execute a Fleet write verb (`prompt`, `answer`, `keys`, `interrupt`, `rename`, `restart`, `close`). */
  async act(request, { policy } = {}) {
    const requestedPane = isPlainObject(request) && typeof request.pane === 'string' ? request.pane : ''
    if (this.#readOnly) {
      return readOnlyResponse(requestedPane ? this.#toPublicId(this.#resolveRawPaneId(requestedPane)) : undefined)
    }
    const client = this.#remote.getClient?.() ?? null
    if (!client || !this.#state) {
      throw new FleetError('herdr-offline', 'Remote herdr is not connected.')
    }
    const rawPaneId = this.#resolveRawPaneId(requestedPane)
    const publicPaneId = rawPaneId ? this.#toPublicId(rawPaneId) : requestedPane
    const actions = policy !== undefined
      ? createActions({
        client,
        state: this.#state,
        store: this.#makeScopedStore(policy),
        log: this.#log,
        now: () => this.#clock(),
        sleep: this.#sleep,
      })
      : (this.#actions ?? createActions({
        client,
        state: this.#state,
        store: this.#makeScopedStore(),
        log: this.#log,
        now: () => this.#clock(),
        sleep: this.#sleep,
      }))

    const forwarded = isPlainObject(request) ? { ...request, pane: rawPaneId } : request
    const result = await actions.act(forwarded)
    return isPlainObject(result) ? { ...result, pane: publicPaneId } : result
  }

  /** Spawn a new agent pane on this remote machine (blocked when `readOnly === true`). */
  async spawn(request) {
    if (this.#readOnly) {
      return readOnlyResponse()
    }
    const client = this.#remote.getClient?.() ?? null
    if (!client || !this.#state) {
      throw new FleetError('herdr-offline', 'Remote herdr is not connected.')
    }
    const cleanRequest = isPlainObject(request) ? { ...request } : request
    if (isPlainObject(cleanRequest) && typeof cleanRequest.pane === 'string') {
      cleanRequest.pane = this.#resolveRawPaneId(cleanRequest.pane)
    }
    if (isPlainObject(cleanRequest) && typeof cleanRequest.paneId === 'string') {
      cleanRequest.paneId = this.#resolveRawPaneId(cleanRequest.paneId)
    }
    const result = await spawnAgent({
      client,
      state: this.#state,
      store: this.#makeScopedStore(),
      request: cleanRequest,
      log: this.#log,
      now: () => this.#clock(),
      sleep: this.#sleep,
    })
    try {
      await this.#state.refresh?.({ force: true })
    } catch { /* next poll reconciles */ }
    const publicPaneId = this.#toPublicId(result.pane)
    return {
      ...result,
      pane: publicPaneId,
      paneId: publicPaneId,
      rawPaneId: result.pane,
      machine: this.label,
    }
  }

  /** Read visible ANSI screen from the remote machine. */
  async screen(paneId) {
    const client = this.#remote.getClient?.() ?? null
    if (!client || !this.#state || this.#state.health?.connected !== true || this.#state.stale === true) {
      throw new FleetError('herdr-offline', 'Remote herdr is not reachable.')
    }
    const rawPaneId = this.#resolveRawPaneId(paneId)
    const publicPaneId = this.#toPublicId(rawPaneId)
    let result
    try {
      result = await client.request('pane.read', {
        pane_id: rawPaneId,
        source: 'visible',
        format: 'ansi',
      })
    } catch (error) {
      throw mapHerdrError(error, { write: false })
    }
    const read = result?.read
    const revision = read?.revision
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new FleetError('herdr-error', 'Remote herdr returned a screen without a usable revision.', { code: 'bad_reply' })
    }
    return {
      ok: true,
      paneId: publicPaneId,
      revision,
      format: 'ansi',
      text: typeof read?.text === 'string' ? read.text : '',
      cols: Number.isInteger(read?.cols) && read.cols >= 1 ? read.cols : null,
      rows: Number.isInteger(read?.rows) && read.rows >= 1 ? read.rows : null,
      at: this.#clock(),
    }
  }

  /** Read remote structured frames via the remote locate/tail pipeline when available; fallback cleanly to screen/no-transcript. */
  async frames(paneId, query = {}) {
    const rawPaneId = this.#resolveRawPaneId(paneId)
    const publicPaneId = this.#toPublicId(rawPaneId)
    const client = this.#remote.getClient?.() ?? null
    const rawPane = this.#state?.snapshot?.panes?.find((candidate) => candidate.id === rawPaneId)
    const canReadScreen = this.#state?.health?.connected === true && this.#state?.stale !== true
    const agentKind = typeof rawPane?.agent === 'string' && rawPane.agent !== '' ? rawPane.agent : null
    const adapter = agentKind ? (REMOTE_TRANSCRIPT_ADAPTERS[agentKind.trim().toLowerCase()] ?? null) : null

    if (adapter && this.#remotePool && this.target) {
      try {
        const located = await locateRemoteTranscript({
          pool: this.#remotePool,
          target: this.target,
          kind: agentKind,
          cwd: rawPane?.cwd ?? null,
          session: rawPane?.agentSession ?? rawPane?.agent_session ?? null,
        })
        if (located.ok && located.path) {
          const windowBytes = Number.isInteger(query?.windowBytes) && query.windowBytes >= 1024
            ? query.windowBytes
            : REMOTE_TAIL_INITIAL_WINDOW_BYTES
          const offset = Math.max(0, located.size - windowBytes)
          const readRes = await this.#remotePool.exec(
            this.target,
            ['--', 'tail', '-c', `+${offset + 1}`, '--', located.path],
            { timeoutMs: 8000, retries: 1 },
          )
          if (readRes?.ok) {
            let buf = Buffer.from(String(readRes.stdout ?? ''), 'utf8')
            let baseOffset = offset
            if (offset > 0) {
              const firstNl = buf.indexOf(0x0a)
              if (firstNl >= 0) {
                baseOffset += firstNl + 1
                buf = buf.subarray(firstNl + 1)
              }
            }
            const lines = []
            let at = 0
            while (at < buf.length) {
              const nl = buf.indexOf(0x0a, at)
              if (nl < 0) break
              lines.push({ offset: baseOffset + at, end: baseOffset + nl + 1, from: at, to: nl })
              at = nl + 1
            }
            const parsed = parseLines(adapter, { lines, buffer: buf })
            const limit = Number.isInteger(query?.limit) && query.limit >= 1 ? Math.min(query.limit, 500) : 80
            const allFrames = parsed.entries.map((entry) => entry.frame)
            const sliced = allFrames.slice(-limit)
            return {
              ok: true,
              paneId: publicPaneId,
              source: 'transcript',
              reason: null,
              agentKind,
              sessionId: parsed.sessionId ?? null,
              frames: sliced,
              hasEarlier: offset > 0 || allFrames.length > sliced.length,
              partial: offset > 0,
              reset: false,
              unknownFrames: parsed.unknown.length,
              cursor: { start: null, end: String(baseOffset + at) },
            }
          }
        }
      } catch {
        // Degrade cleanly to screen / no-transcript fallback below.
      }
    }

    let frames = []
    try { frames = await client?.request?.('pane.frames', { pane_id: rawPaneId, ...query }) ?? [] } catch { frames = [] }
    return {
      ok: true,
      paneId: publicPaneId,
      source: canReadScreen ? 'screen' : 'none',
      reason: agentKind ? 'no-transcript' : 'unsupported-agent',
      agentKind,
      sessionId: null,
      frames,
      hasEarlier: false,
      partial: false,
      reset: false,
      unknownFrames: 0,
      cursor: { start: null, end: null },
    }
  }
}

/**
 * Coordinates `MachineRegistry`, `ProviderRegistry`, and active `RemoteHerdrProvider` instances.
 */
export class RemoteHerdrManager {
  #machineRegistry
  #providerRegistry
  #store
  #policy
  #clientFactory
  #providerFactory
  #runner
  #spawn
  #herdrBin
  #sshBin
  #platform
  #pollIntervalMs
  #now
  #sleep
  #log
  #providers = new Map() // label -> { provider, unsubscribe }
  #listeners = new Set()
  #stopped = false
  #abortController = null

  constructor({
    machineRegistry = null,
    providerRegistry = null,
    registry = null,
    configPath,
    runner,
    spawn,
    herdrBin = null,
    sshBin = 'ssh',
    platform = process.platform,
    store = null,
    policy = 'all',
    clientFactory = null,
    providerFactory = null,
    pollIntervalMs = 3000,
    now = Date.now,
    sleep,
    log = () => {},
  } = {}) {
    this.#machineRegistry = machineRegistry ?? new MachineRegistry({ configPath, runner, herdrBin })
    this.#providerRegistry = providerRegistry ?? registry ?? null
    this.#store = store
    this.#policy = policy
    this.#runner = runner
    this.#spawn = spawn
    this.#herdrBin = herdrBin
    this.#sshBin = sshBin
    this.#platform = platform
    this.#clientFactory = typeof clientFactory === 'function' ? clientFactory : null
    this.#providerFactory = typeof providerFactory === 'function' ? providerFactory : null
    this.#pollIntervalMs = pollIntervalMs
    this.#now = now
    this.#sleep = sleep
    this.#log = log
  }

  get machineRegistry() { return this.#machineRegistry }
  get providerRegistry() { return this.#providerRegistry }

  onChange(listener) {
    if (typeof listener !== 'function') throw new TypeError('RemoteHerdrManager.onChange: listener must be a function')
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  #notify() {
    for (const listener of [...this.#listeners]) {
      try { listener() } catch { /* ignore */ }
    }
  }

  #toMachineView(record) {
    const active = this.#providers.get(record.label)?.provider ?? null
    return {
      id: record.id,
      label: record.label,
      target: record.target,
      session: record.session,
      discovered: record.discovered,
      reachable: active?.status === 'connected' ? true : record.reachable,
      latencyMs: active?.latencyMs ?? record.latencyMs ?? null,
      fleetEnabled: record.fleetEnabled,
      readOnly: record.readOnly,
      status: active ? active.status : 'offline',
      transport: active?.transport ?? null,
      paneCount: active ? active.paneCount : 0,
      activeCount: active ? active.activeCount : 0,
      lastError: active ? active.lastError : (record.lastError ?? null),
    }
  }

  #createProvider(record) {
    if (this.#providerFactory) {
      return this.#providerFactory(record)
    }
    const remoteClient = this.#clientFactory
      ? this.#clientFactory(record)
      : createRemoteMachineClient({
        label: record.label,
        target: record.target,
        session: record.session,
        platform: this.#platform,
        remotePlatform: record.platform,
        remoteSocketPath: record.socketPath,
        sshBin: this.#sshBin,
        herdrBin: this.#herdrBin,
        spawn: this.#spawn,
        runner: this.#runner,
        now: this.#now,
      })

    return new RemoteHerdrProvider({
      label: record.label,
      target: record.target,
      session: record.session,
      readOnly: record.readOnly,
      remoteClient,
      store: this.#store,
      policy: this.#policy,
      pollIntervalMs: this.#pollIntervalMs,
      now: this.#now,
      sleep: this.#sleep,
      log: this.#log,
    })
  }

  async #activateMachine(record) {
    const existing = this.#providers.get(record.label)
    if (existing) {
      existing.provider.setReadOnly(record.readOnly)
      return existing.provider
    }
    const provider = this.#createProvider(record)
    const unsubscribe = provider.onChange(() => this.#notify())
    this.#providers.set(record.label, { provider, unsubscribe })
    if (this.#providerRegistry) {
      this.#providerRegistry.register(provider)
    }
    await provider.start()
    this.#notify()
    return provider
  }

  #deactivateMachine(label) {
    const entry = this.#providers.get(label)
    if (!entry) return false
    this.#providers.delete(label)
    try { entry.unsubscribe?.() } catch { /* ignore */ }
    if (this.#providerRegistry) {
      this.#providerRegistry.unregister(entry.provider.id)
    }
    entry.provider.stop()
    this.#notify()
    return true
  }

  /** Discover saved machines without auto-enabling any disabled machine. */
  async discover({ checkStatus = true } = {}) {
    await this.#machineRegistry.discover({ checkStatus })
    this.#notify()
    return this.listMachines()
  }

  /** Discover machines and start providers ONLY for machines explicitly saved with `fleetEnabled: true`. */
  async start({ checkStatus = true } = {}) {
    this.#stopped = false
    this.#abortController?.abort()
    this.#abortController = new AbortController()
    const { signal } = this.#abortController
    await this.#machineRegistry.discover({ checkStatus, signal })
    if (this.#stopped || signal.aborted) return this.listMachines()
    const enabled = this.#machineRegistry.list().filter((m) => m.fleetEnabled === true)
    await Promise.allSettled(enabled.map((record) => this.#activateMachine(record)))
    if (this.#stopped || signal.aborted) {
      this.stopAll()
      return this.listMachines()
    }
    this.#notify()
    return this.listMachines()
  }

  /** Return status view of all discovered and custom machines. */
  listMachines() {
    return this.#machineRegistry.list().map((record) => this.#toMachineView(record))
  }

  getProvider(label) {
    return this.#providers.get(label)?.provider ?? null
  }

  /** Toggle `fleetEnabled` and/or `readOnly` for a machine, starting/stopping its tunnel accordingly. */
  async toggle(label, { fleetEnabled, readOnly } = {}) {
    const updated = this.#machineRegistry.toggle(label, { fleetEnabled, readOnly })
    if (updated.fleetEnabled) {
      await this.#activateMachine(updated)
    } else {
      this.#deactivateMachine(label)
    }
    this.#notify()
    return this.#toMachineView(updated)
  }

  /** Reconnect a machine's transport (enabling it if not yet active). */
  async reconnect(label) {
    assertValidMachineLabel(label, { rejectReserved: true })
    let record = this.#machineRegistry.get(label)
    if (!record) {
      // Trigger validation error consistently via toggle/get.
      this.#machineRegistry.toggle(label, {})
    }
    if (!record.fleetEnabled) {
      record = this.#machineRegistry.toggle(label, { fleetEnabled: true })
    }
    const existing = this.#providers.get(label)
    if (existing) {
      await existing.provider.reconnect()
    } else {
      await this.#activateMachine(record)
    }
    this.#notify()
    return this.#toMachineView(record)
  }

  /** Discover reachability and connect every reachable machine (never blocking all on one failure). */
  async connectAllReachable() {
    await this.#machineRegistry.discover({ checkStatus: true })
    const candidates = this.#machineRegistry.list().filter((m) => m.reachable === true)
    const connected = []
    const failed = []

    await Promise.all(candidates.map(async (record) => {
      try {
        const view = await this.toggle(record.label, { fleetEnabled: true })
        if (view.status === 'connected') {
          connected.push(record.label)
        } else {
          failed.push({ label: record.label, error: view.lastError ?? 'connection failed' })
        }
      } catch (error) {
        failed.push({ label: record.label, error: String(error?.message ?? error) })
      }
    }))

    this.#notify()
    return {
      ok: true,
      connected,
      failed,
      machines: this.listMachines(),
    }
  }

  async addMachine({ label, target, session = null, readOnly = false, fleetEnabled = false } = {}) {
    const record = this.#machineRegistry.addMachine({ label, target, session, readOnly, fleetEnabled })
    if (record.fleetEnabled) {
      await this.#activateMachine(record)
    }
    this.#notify()
    return this.#toMachineView(record)
  }

  async removeMachine(label) {
    assertValidMachineLabel(label, { rejectReserved: true })
    // Validate existence/removable BEFORE tearing down provider.
    const result = this.#machineRegistry.removeMachine(label)
    this.#deactivateMachine(label)
    this.#notify()
    return result
  }

  /** Resolve a prefixed remote pane id (`m:<label>:<rawPaneId>`) to its TerminalBridge client descriptor. */
  getClientForPane(prefixedPaneId) {
    const parsed = parseRemotePaneId(prefixedPaneId)
    if (!parsed) return null
    const entry = this.#providers.get(parsed.label)
    if (!entry) return null
    return entry.provider.getTerminalClient(prefixedPaneId)
  }

  /** Return the raw machine registry record for a label (used by PtyBridge SSH mode). */
  getMachineInfo(label) {
    if (typeof label !== 'string' || label === '' || label === 'local') return null
    return this.#machineRegistry.get(label) ?? null
  }

  /** Resolve a machine label to its active client descriptor (for cross-machine spawn). */
  resolveMachineClient(label) {
    if (typeof label !== 'string' || label === '' || label === 'local') return null
    const entry = this.#providers.get(label)
    if (!entry) return null
    const terminal = entry.provider.getTerminalClient('')
    if (!terminal) return null
    return {
      ...terminal,
      provider: entry.provider,
    }
  }

  /** Stop and unregister every active remote provider and SSH tunnel cleanly. */
  stopAll() {
    this.#stopped = true
    if (this.#abortController) {
      try { this.#abortController.abort() } catch { /* ignore */ }
      this.#abortController = null
    }
    for (const label of [...this.#providers.keys()]) {
      this.#deactivateMachine(label)
    }
  }
}
