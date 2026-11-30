/**
 * AcpProvider: zero-dependency ACP (Agent Client Protocol) JSON-RPC 2.0 over stdio runtime provider.
 *
 * Spawns and drives any ACP-compatible agent (`claude-code-acp`, `codex-acp`, `opencode acp`, `dsh acp`, custom ACP
 * agents) and maps its streaming `session/update` notifications and `session/request_permission` requests into
 * contract-valid Fleet Panes, Frames, and Screens.
 *
 * Security & contract invariants:
 *  - Every emitted Pane validates against lib/fleet/contract.schema.json `#/$defs/Pane`.
 *  - Every emitted Frame validates against `#/$defs/Frame`; FramesResponse against `#/$defs/FramesResponse`.
 *  - `answer` enforces `expectRevision` strictly (409 `screen-changed`, never auto-retried).
 *  - Prompt and answer text are NEVER logged or echoed in errors.
 *  - Child processes are always spawned with `shell: false`.
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'
import { FleetError } from '../errors.js'
import { isStalled } from '../attention.js'
import { AGENT_NAME, clipText, deriveSummary } from '../model.js'
import { POLICIES, writability } from '../writability.js'
import { validateRequest } from '../actions.js'
import { namespacePaneId } from './registry.js'

export const ACP_PROTOCOL_VERSION = 1
export const DEFAULT_MAX_FRAMES = 200
export const DEFAULT_RPC_TIMEOUT_MS = 30_000

const SUPPORTED_VERBS = new Set(['prompt', 'answer', 'interrupt'])
const SUMMARY_SOURCES = new Set(['transcript', 'screen', 'none'])
const ID_MAX = 64
const DEFAULT_LIMIT = 80
const MAX_LIMIT = 200
const STOP_KILL_GRACE_MS = 1_500

const NO_CHECKS = Object.freeze({
  gate: 'none',
  startedAt: null,
  durationMs: null,
  baseRevision: null,
  headRevision: null,
  steps: Object.freeze([]),
  failure: null,
})

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
const instant = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null)

function clampId(value, fallback) {
  const clean = nonEmpty(value)
  if (!clean) return fallback
  const points = [...clean]
  return points.length <= ID_MAX ? clean : points.slice(0, ID_MAX).join('')
}

function normalizeRawId(id) {
  const clean = nonEmpty(id)
  if (!clean) throw new FleetError('invalid-request', 'ACP session id must be a non-empty string.')
  return clean.startsWith('acp:') ? clean.slice(4) : clean
}

function parseCursor(cursor) {
  if (cursor === undefined || cursor === null) return null
  if (typeof cursor !== 'string' || !/^seq:\d+$/.test(cursor)) {
    throw new FleetError('invalid-request', 'Invalid frames cursor.')
  }
  return Number(cursor.slice(4))
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((item) => extractTextFromContent(item)).filter(Boolean).join('')
  }
  if (!isPlainObject(content)) return ''
  if (typeof content.text === 'string') return content.text
  if (content.content !== undefined) return extractTextFromContent(content.content)
  return ''
}

function formatDiffBlock(block) {
  const path = typeof block.path === 'string' && block.path !== '' ? block.path : 'file'
  const lines = [`**Diff: \`${path}\`**`, '```diff', `--- a/${path}`, `+++ b/${path}`]
  if (typeof block.oldText === 'string' && block.oldText !== '') {
    for (const line of block.oldText.split(/\r?\n/)) lines.push(`-${line}`)
  }
  if (typeof block.newText === 'string' && block.newText !== '') {
    for (const line of block.newText.split(/\r?\n/)) lines.push(`+${line}`)
  }
  lines.push('```')
  return lines.join('\n')
}

function extractDiffMarkdown(content) {
  const blocks = Array.isArray(content) ? content : isPlainObject(content) ? [content] : []
  const formatted = []
  for (const block of blocks) {
    if (!isPlainObject(block)) continue
    if (block.type === 'diff') {
      formatted.push(formatDiffBlock(block))
    }
  }
  return formatted.join('\n\n')
}

function formatPlanMarkdown(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return ''
  const lines = ['### Plan']
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue
    const text = typeof entry.content === 'string' ? entry.content.trim() : ''
    if (!text) continue
    const status = typeof entry.status === 'string' ? entry.status : 'pending'
    const mark = status === 'completed' ? 'x' : status === 'in_progress' ? '-' : ' '
    lines.push(`- [${mark}] ${text}`)
  }
  return lines.length > 1 ? lines.join('\n') : ''
}

function mapToolOutcome(status) {
  if (status === 'completed') return 'ok'
  if (status === 'failed' || status === 'error' || status === 'cancelled') return 'error'
  return null
}

function formatPermissionScreen(toolCall, options) {
  const title = nonEmpty(toolCall?.title) ?? nonEmpty(toolCall?.kind) ?? 'Approve tool action'
  const question = /[?？]$/.test(title) ? title : `Allow ${title}?`
  const lines = [question]
  if (Array.isArray(options) && options.length > 0) {
    lines.push('')
    options.forEach((opt, index) => {
      const label = nonEmpty(opt?.name) ?? nonEmpty(opt?.optionId) ?? `Option ${index + 1}`
      const optId = nonEmpty(opt?.optionId)
      lines.push(optId ? `${index + 1}. ${label} [${optId}]` : `${index + 1}. ${label}`)
    })
  }
  return lines.join('\n')
}

function resolvePermissionOutcome(answerText, options) {
  const list = Array.isArray(options) ? options.filter((opt) => isPlainObject(opt) && typeof opt.optionId === 'string') : []
  const trimmed = typeof answerText === 'string' ? answerText.trim() : ''
  const lower = trimmed.toLowerCase()

  if (list.length === 0) {
    return { outcome: 'cancelled' }
  }

  // 1. Exact optionId match (case-insensitive)
  const byId = list.find((opt) => opt.optionId.toLowerCase() === lower)
  if (byId) return { outcome: 'selected', optionId: byId.optionId }

  // 2. 1-based numeric index ("1", "2", ...)
  if (/^\d+$/.test(trimmed)) {
    const idx = Number(trimmed) - 1
    if (idx >= 0 && idx < list.length) {
      return { outcome: 'selected', optionId: list[idx].optionId }
    }
  }

  // 3. Exact option name match (case-insensitive)
  const byName = list.find((opt) => typeof opt.name === 'string' && opt.name.trim().toLowerCase() === lower)
  if (byName) return { outcome: 'selected', optionId: byName.optionId }

  // 4. Common affirmative / negative shorthand
  if (['y', 'yes', 'allow', 'approve', 'ok'].includes(lower)) {
    const allowOpt = list.find((opt) => typeof opt.kind === 'string' && opt.kind.startsWith('allow')) ?? list[0]
    return { outcome: 'selected', optionId: allowOpt.optionId }
  }
  if (['n', 'no', 'deny', 'reject', 'cancel'].includes(lower)) {
    const rejectOpt = list.find((opt) => typeof opt.kind === 'string' && opt.kind.startsWith('reject'))
    if (rejectOpt) return { outcome: 'selected', optionId: rejectOpt.optionId }
    return { outcome: 'cancelled' }
  }

  return { outcome: 'cancelled' }
}

function cloneChecks() {
  return { ...NO_CHECKS, steps: [] }
}

export class AcpProvider {
  /**
   * @param {object} [options]
   * @param {string} [options.id='acp']
   * @param {number} [options.maxFrames=200]
   * @param {number} [options.rpcTimeoutMs=30000]
   * @param {() => number} [options.now=Date.now]
   * @param {string | (() => { write?: string, dshPanes?: Set<string> })} [options.policy='all']
   * @param {(entry: { verb: string | null, pane: string | null, ok: boolean, reason: string | null, ms: number }) => void} [options.log]
   * @param {(session: object, frame: object) => void} [options.onFrame]
   * @param {typeof spawn} [options.spawnFn=spawn]
   */
  constructor({
    id = 'acp',
    maxFrames = DEFAULT_MAX_FRAMES,
    rpcTimeoutMs = DEFAULT_RPC_TIMEOUT_MS,
    now = Date.now,
    policy = 'all',
    log = () => {},
    onFrame = () => {},
    spawnFn = spawn,
  } = {}) {
    this.id = id
    this.kind = 'acp'
    this.idPrefix = 'acp:'
    this._maxFrames = Number.isInteger(maxFrames) && maxFrames > 0 ? maxFrames : DEFAULT_MAX_FRAMES
    this._rpcTimeoutMs = Number.isFinite(rpcTimeoutMs) && rpcTimeoutMs > 0 ? Math.floor(rpcTimeoutMs) : DEFAULT_RPC_TIMEOUT_MS
    this._now = now
    this._policy = policy
    this._log = log
    this._onFrame = onFrame
    this._spawnFn = spawnFn

    /** @type {Map<string, object>} keyed by public paneId (`acp:<rawId>`) */
    this._sessions = new Map()
    /** @type {Map<string, Promise<void>>} */
    this._locks = new Map()
    this._events = new EventEmitter()
    this._events.setMaxListeners(0)
  }

  _notify() {
    for (const listener of this._events.listeners('change')) {
      try {
        listener()
      } catch { /* broken listener must not break provider */ }
    }
  }

  _emitLog(entry) {
    try {
      this._log(entry)
    } catch { /* logging must never fail an action */ }
  }

  _resolvePolicy() {
    const value = typeof this._policy === 'function' ? this._policy() : this._policy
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

  _findSession(id) {
    if (typeof id !== 'string' || id.trim() === '') return null
    const trimmed = id.trim()
    const direct = this._sessions.get(trimmed)
    if (direct) return direct
    const paneId = namespacePaneId(normalizeRawId(trimmed), this.idPrefix)
    return this._sessions.get(paneId) ?? null
  }

  async _withLock(paneId, task) {
    const previous = this._locks.get(paneId) ?? Promise.resolve()
    let release
    const mine = new Promise((resolve) => { release = resolve })
    const tail = previous.then(() => mine)
    this._locks.set(paneId, tail)
    await previous
    try {
      return await task()
    } finally {
      release()
      if (this._locks.get(paneId) === tail) this._locks.delete(paneId)
    }
  }

  onChange(listener) {
    if (typeof listener !== 'function') throw new TypeError('AcpProvider.onChange: listener must be a function')
    this._events.on('change', listener)
    return () => { this._events.off('change', listener) }
  }

  start() {
    // Sessions are attached explicitly via connectSession().
  }

  async stop() {
    const sessions = [...this._sessions.values()]
    await Promise.all(sessions.map((session) => this._terminateSession(session)))
    this._sessions.clear()
    this._notify()
  }

  /**
   * Spawn an ACP agent over stdio (`shell: false`), perform `initialize` (protocolVersion 1) and `session/new`,
   * and register the live session as a Fleet Pane.
   *
   * @param {object} config
   * @param {string} [config.id]
   * @param {string} [config.name]
   * @param {string} config.command
   * @param {string[]} [config.args=[]]
   * @param {string} [config.cwd=process.cwd()]
   * @param {Record<string, string>} [config.env]
   * @param {string} [config.kind='acp']
   * @param {string} [config.display]
   * @param {string} [config.title]
   * @param {string} [config.workspaceId]
   * @param {string} [config.workspaceLabel]
   * @param {string} [config.tabId]
   * @param {string} [config.tabLabel]
   * @returns {Promise<object>} contract-compliant Pane
   */
  async connectSession(config) {
    if (!isPlainObject(config)) {
      throw new FleetError('invalid-request', 'connectSession requires a configuration object.')
    }
    const rawId = normalizeRawId(config.id ?? config.name)
    const paneId = namespacePaneId(rawId, this.idPrefix)
    const command = nonEmpty(config.command)
    if (!command) throw new FleetError('invalid-request', 'ACP session command must be a non-empty string.')
    const args = config.args === undefined ? [] : config.args
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
      throw new FleetError('invalid-request', 'ACP session args must be an array of strings.')
    }
    const cwd = typeof config.cwd === 'string' && config.cwd !== '' ? config.cwd : process.cwd()
    const env = isPlainObject(config.env) ? { ...process.env, ...config.env } : process.env

    const existing = this._sessions.get(paneId)
    if (existing) {
      await this._terminateSession(existing)
      this._sessions.delete(paneId)
    }

    const at = this._now()
    const agentKind = nonEmpty(config.kind) ?? 'acp'
    const display = nonEmpty(config.display) ?? nonEmpty(config.name) ?? rawId
    const title = typeof config.title === 'string' ? config.title : display
    const name = typeof config.name === 'string' ? config.name : (AGENT_NAME.test(rawId) ? rawId : null)

    const child = this._spawnFn(command, args, {
      cwd,
      env,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const session = {
      rawId,
      paneId,
      child,
      rl: null,
      connected: false,
      interactiveReady: false,
      closing: false,
      nextRpcId: 1,
      pendingRpc: new Map(),
      agentKind,
      agentInfo: null,
      agentCapabilities: null,
      name,
      display,
      title,
      workspaceId: clampId(config.workspaceId, 'acp'),
      workspaceLabel: typeof config.workspaceLabel === 'string' ? config.workspaceLabel : 'ACP Agents',
      tabId: clampId(config.tabId, paneId),
      tabLabel: typeof config.tabLabel === 'string' ? config.tabLabel : display,
      cwd,
      command,
      args: [...args],
      sessionId: null,
      status: 'idle',
      completionSeq: 0,
      stateChangeSeq: 0,
      stateSince: at,
      outputAt: null,
      revision: 1,
      summary: '',
      summarySource: 'none',
      screenText: '',
      pendingPermission: null,
      activePrompt: null,
      frames: [],
      frameSeq: 0,
      droppedFrames: false,
      openAssistantFrame: null,
      openReasoningFrame: null,
      openWorkFrame: null,
      toolCalls: new Map(),
    }

    this._attachProcess(session)

    try {
      const initResult = await this._sendRequest(session, 'initialize', {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: {
          name: 'dsh-fleet',
          version: '1.0.0',
        },
      }, this._rpcTimeoutMs)

      if (isPlainObject(initResult)) {
        session.agentInfo = isPlainObject(initResult.agentInfo) ? initResult.agentInfo : null
        session.agentCapabilities = isPlainObject(initResult.agentCapabilities) ? initResult.agentCapabilities : null
        if (!nonEmpty(config.display) && !nonEmpty(config.name)) {
          const agentLabel = nonEmpty(session.agentInfo?.title) ?? nonEmpty(session.agentInfo?.name)
          if (agentLabel) {
            session.display = agentLabel
            if (config.title === undefined) session.title = agentLabel
            if (config.tabLabel === undefined) session.tabLabel = agentLabel
          }
        }
      }

      const newResult = await this._sendRequest(session, 'session/new', {
        cwd,
        mcpServers: [],
      }, this._rpcTimeoutMs)

      const sessionId = nonEmpty(newResult?.sessionId)
      if (!sessionId) {
        throw new FleetError('herdr-error', 'ACP agent did not return a valid sessionId from session/new.')
      }

      session.sessionId = sessionId
      session.connected = true
      session.interactiveReady = true
      session.status = 'idle'
      session.stateSince = this._now()
      this._pushFrame(session, { kind: 'session', sessionId, cwd })

      this._sessions.set(paneId, session)
      this._notify()
      return this._toPane(session, this._now())
    } catch (error) {
      await this._terminateSession(session)
      if (error instanceof FleetError) throw error
      throw new FleetError('herdr-offline', 'Failed to initialize ACP agent session.')
    }
  }

  async disconnectSession(id) {
    const session = this._findSession(id)
    if (!session) return false
    await this._terminateSession(session)
    this._sessions.delete(session.paneId)
    this._notify()
    return true
  }

  _attachProcess(session) {
    const { child } = session

    // Drain stderr without buffering or logging user-sensitive output.
    child.stderr?.on('data', () => {})
    child.stdin?.on('error', () => {})

    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    session.rl = rl

    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let msg
      try {
        msg = JSON.parse(trimmed)
      } catch {
        return
      }
      if (!isPlainObject(msg)) return
      this._handleIncomingMessage(session, msg)
    })

    const handleClose = () => {
      const wasConnected = session.connected
      session.connected = false
      session.interactiveReady = false
      session.pendingPermission = null
      session.activePrompt = null
      this._rejectAllPending(session, new FleetError('herdr-offline', 'ACP agent process exited.'))
      if (wasConnected && !session.closing) {
        session.revision += 1
        this._notify()
      }
    }

    child.on('error', () => {
      handleClose()
    })
    child.on('close', () => {
      handleClose()
    })
  }

  async _terminateSession(session) {
    session.closing = true
    session.connected = false
    session.interactiveReady = false
    session.pendingPermission = null
    session.activePrompt = null
    this._rejectAllPending(session, new FleetError('herdr-offline', 'ACP session stopped.'))

    try { session.rl?.close() } catch { /* ignore */ }
    try { session.child?.stdin?.end() } catch { /* ignore */ }

    const child = session.child
    if (!child || child.exitCode !== null || child.signalCode !== null) return

    await new Promise((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(killTimer)
        resolve()
      }
      child.once('close', done)
      child.once('exit', done)
      try { child.kill('SIGTERM') } catch { done(); return }
      const killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
        done()
      }, STOP_KILL_GRACE_MS)
      killTimer.unref?.()
    })
  }

  _rejectAllPending(session, error) {
    for (const entry of session.pendingRpc.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    session.pendingRpc.clear()
  }

  _writeJsonRpc(session, payload) {
    if (!session.child?.stdin || session.child.stdin.destroyed || !session.child.stdin.writable) {
      throw new FleetError('herdr-offline', 'ACP agent stdin is not writable.')
    }
    session.child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  _sendRequest(session, method, params, timeoutMs = null) {
    const id = session.nextRpcId++
    return new Promise((resolve, reject) => {
      let timer = null
      if (timeoutMs !== null && Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => {
          session.pendingRpc.delete(id)
          reject(new FleetError('timeout', 'ACP agent did not respond in time.'))
        }, timeoutMs)
        timer.unref?.()
      }
      session.pendingRpc.set(id, { resolve, reject, timer })
      try {
        this._writeJsonRpc(session, { jsonrpc: '2.0', id, method, params })
      } catch (error) {
        clearTimeout(timer)
        session.pendingRpc.delete(id)
        reject(error)
      }
    })
  }

  _sendNotification(session, method, params) {
    this._writeJsonRpc(session, { jsonrpc: '2.0', method, params })
  }

  _sendResponse(session, id, result) {
    this._writeJsonRpc(session, { jsonrpc: '2.0', id, result })
  }

  _sendErrorResponse(session, id, code, message) {
    this._writeJsonRpc(session, { jsonrpc: '2.0', id, error: { code, message } })
  }

  _handleIncomingMessage(session, msg) {
    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined && msg.id !== null
    const hasMethod = typeof msg.method === 'string'

    if (hasId && !hasMethod) {
      const pending = session.pendingRpc.get(msg.id)
      if (!pending) return
      session.pendingRpc.delete(msg.id)
      clearTimeout(pending.timer)
      if (msg.error !== undefined) {
        const code = typeof msg.error?.code === 'number' || typeof msg.error?.code === 'string'
          ? String(msg.error.code)
          : 'rpc_error'
        pending.reject(new FleetError('herdr-error', 'ACP agent returned an error.', { code }))
      } else {
        pending.resolve(msg.result)
      }
      return
    }

    if (hasMethod && !hasId) {
      if (msg.method === 'session/update') {
        this._handleSessionUpdate(session, msg.params)
      }
      return
    }

    if (hasMethod && hasId) {
      if (msg.method === 'session/request_permission') {
        this._handlePermissionRequest(session, msg.id, msg.params)
      } else {
        try {
          this._sendErrorResponse(session, msg.id, -32601, 'Method not found')
        } catch { /* ignore */ }
      }
    }
  }

  _pushFrame(session, frameInput) {
    const seq = session.frameSeq + 1
    const id = `f:${seq}`
    const frame = { ...frameInput, id }
    session.frameSeq = seq
    const entry = { seq, frame }
    session.frames.push(entry)
    try { this._onFrame(session, frame) } catch { /* persistence hooks must not break ACP */ }
    if (session.frames.length > this._maxFrames) {
      const removed = session.frames.splice(0, session.frames.length - this._maxFrames)
      session.droppedFrames = true
      for (const dropped of removed) {
        if (session.openAssistantFrame === dropped) session.openAssistantFrame = null
        if (session.openReasoningFrame === dropped) session.openReasoningFrame = null
        if (session.openWorkFrame === dropped) session.openWorkFrame = null
      }
    }
    return entry
  }

  _closeOpenStreams(session, { keepAssistant = false, keepReasoning = false, keepWork = false } = {}) {
    if (!keepAssistant) session.openAssistantFrame = null
    if (!keepReasoning) session.openReasoningFrame = null
    if (!keepWork) session.openWorkFrame = null
  }

  _refreshSummary(session) {
    const effectiveStatus = session.status === 'idle' || session.status === 'unknown' ? 'done' : session.status
    const derived = deriveSummary({
      status: effectiveStatus,
      frames: session.frames.map((entry) => entry.frame),
      screenText: session.screenText,
    })
    if (derived.text !== '') {
      session.summary = derived.text
      session.summarySource = derived.source
    }
  }

  _setStatus(session, nextStatus, at) {
    if (session.status !== nextStatus) {
      session.status = nextStatus
      session.stateChangeSeq += 1
      session.stateSince = at
      if (nextStatus === 'done') session.completionSeq += 1
    }
  }

  _handleSessionUpdate(session, params) {
    if (!isPlainObject(params)) return
    const update = isPlainObject(params.update) ? params.update : params
    const kind = update.sessionUpdate
    if (typeof kind !== 'string') return

    const at = this._now()

    switch (kind) {
      case 'agent_message_chunk': {
        const chunk = extractTextFromContent(update.content ?? update.text)
        if (chunk === '') return
        this._closeOpenStreams(session, { keepAssistant: true })
        const last = session.frames.at(-1)
        if (session.openAssistantFrame && last === session.openAssistantFrame) {
          session.openAssistantFrame.frame.text += chunk
          session.openAssistantFrame.frame.at = at
        } else {
          session.openAssistantFrame = this._pushFrame(session, {
            kind: 'text',
            role: 'assistant',
            text: chunk,
            at,
          })
        }
        session.outputAt = at
        session.revision += 1
        this._refreshSummary(session)
        this._notify()
        return
      }

      case 'agent_thought_chunk': {
        const chunk = extractTextFromContent(update.content ?? update.text)
        if (chunk === '') return
        this._closeOpenStreams(session, { keepReasoning: true })
        const last = session.frames.at(-1)
        if (session.openReasoningFrame && last === session.openReasoningFrame) {
          session.openReasoningFrame.frame.text += chunk
        } else {
          session.openReasoningFrame = this._pushFrame(session, {
            kind: 'reasoning',
            text: chunk,
          })
        }
        session.outputAt = at
        session.revision += 1
        this._notify()
        return
      }

      case 'tool_call':
      case 'tool_call_update': {
        this._closeOpenStreams(session, { keepWork: true })
        const toolCallId = nonEmpty(update.toolCallId) ?? `tool-${session.frameSeq + 1}`
        const existing = session.toolCalls.get(toolCallId)
        const verb = nonEmpty(update.kind) ?? existing?.verb ?? 'tool'
        const locationPath = Array.isArray(update.locations) && isPlainObject(update.locations[0])
          ? nonEmpty(update.locations[0].path)
          : null
        const object = nonEmpty(update.title) ?? locationPath ?? existing?.object ?? toolCallId
        const outcome = update.status !== undefined ? mapToolOutcome(update.status) : (existing?.outcome ?? null)

        if (existing) {
          existing.verb = verb
          existing.object = object
          existing.outcome = outcome
          if (outcome !== null && existing.ms === null) {
            existing.ms = Math.max(0, at - existing.startedAt)
          }
          const row = existing.frameEntry.frame.rows[existing.rowIndex]
          if (row) {
            row.verb = existing.verb
            row.object = existing.object
            row.outcome = existing.outcome
            row.ms = existing.ms
          }
          existing.frameEntry.frame.summary = clipText(`${existing.verb} ${existing.object}`)
        } else {
          const row = {
            verb,
            object,
            outcome,
            ms: outcome !== null ? 0 : null,
          }
          let workEntry = session.openWorkFrame
          const last = session.frames.at(-1)
          if (!workEntry || last !== workEntry) {
            workEntry = this._pushFrame(session, {
              kind: 'work',
              summary: clipText(`${verb} ${object}`),
              rows: [row],
              tokens: null,
            })
            session.openWorkFrame = workEntry
          } else {
            workEntry.frame.rows.push(row)
            workEntry.frame.summary = clipText(`${verb} ${object}`)
          }
          session.toolCalls.set(toolCallId, {
            toolCallId,
            verb,
            object,
            outcome,
            startedAt: at,
            ms: row.ms,
            frameEntry: workEntry,
            rowIndex: workEntry.frame.rows.length - 1,
          })
        }

        const diffMarkdown = extractDiffMarkdown(update.content)
        if (diffMarkdown !== '') {
          this._closeOpenStreams(session)
          this._pushFrame(session, {
            kind: 'text',
            role: 'system',
            text: diffMarkdown,
            at,
          })
        }

        session.outputAt = at
        session.revision += 1
        this._refreshSummary(session)
        this._notify()
        return
      }

      case 'plan': {
        const markdown = formatPlanMarkdown(update.entries)
        if (markdown === '') return
        this._closeOpenStreams(session)
        this._pushFrame(session, {
          kind: 'text',
          role: 'system',
          text: markdown,
          at,
        })
        session.outputAt = at
        session.revision += 1
        this._notify()
        return
      }

      default:
        return
    }
  }

  _handlePermissionRequest(session, rpcId, params) {
    const at = this._now()
    const toolCall = isPlainObject(params?.toolCall) ? params.toolCall : null
    const options = Array.isArray(params?.options) ? params.options : []
    const screenText = formatPermissionScreen(toolCall, options)

    this._closeOpenStreams(session)
    session.pendingPermission = { rpcId, toolCall, options, screenText, at }
    session.screenText = screenText
    this._setStatus(session, 'blocked', at)
    session.outputAt = at
    session.revision += 1

    const derived = deriveSummary({ status: 'blocked', screenText })
    if (derived.text !== '') {
      session.summary = derived.text
      session.summarySource = derived.source
    }
    try { this._onFrame(session, { kind: 'approval', text: screenText, at }) } catch { /* persistence hooks must not break ACP */ }
    this._notify()
  }

  _toPane(session, at) {
    const { write, dshPanes } = this._resolvePolicy()
    const decision = writability(
      { id: session.paneId, isAgent: true },
      { policy: write, dshPanes, connected: session.connected, stale: !session.connected },
    )
    const validName = typeof session.name === 'string' && AGENT_NAME.test(session.name) ? session.name : null
    const summaryText = typeof session.summary === 'string' && session.summary.trim() !== '' ? clipText(session.summary) : ''
    const summarySource = summaryText !== '' && SUMMARY_SOURCES.has(session.summarySource) && session.summarySource !== 'none'
      ? session.summarySource
      : 'none'

    return {
      id: session.paneId,
      workspaceId: session.workspaceId,
      tabId: session.tabId,
      workspaceLabel: session.workspaceLabel,
      tabLabel: session.tabLabel,
      title: session.title,
      cwd: session.cwd,
      focused: false,
      agent: {
        kind: session.agentKind,
        name: validName,
        display: session.display,
        session: { kind: session.agentKind, source: 'acp' },
        interactiveReady: session.connected ? session.interactiveReady : false,
      },
      status: session.status,
      stalled: isStalled({ status: session.status, outputAt: session.outputAt }, at),
      completionSeq: session.completionSeq,
      stateChangeSeq: session.stateChangeSeq,
      stateSince: session.stateSince,
      outputAt: session.outputAt,
      revision: session.revision,
      summary: summaryText,
      summarySource,
      writable: decision.writable,
      writableReason: decision.reason,
      checks: cloneChecks(),
    }
  }

  listPanes({ now } = {}) {
    const at = instant(now) ?? this._now()
    return [...this._sessions.values()].map((session) => this._toPane(session, at))
  }

  async frames(id, { before, after, limit = DEFAULT_LIMIT } = {}) {
    const session = this._findSession(id)
    if (!session) throw new FleetError('unknown-pane', 'There is no ACP session with this id.')
    if (before !== undefined && after !== undefined) {
      throw new FleetError('invalid-request', 'before and after are mutually exclusive.')
    }
    const clampedLimit = Number.isInteger(limit) && limit >= 1 && limit <= MAX_LIMIT ? limit : DEFAULT_LIMIT
    const beforeSeq = parseCursor(before)
    const afterSeq = parseCursor(after)

    if (session.frames.length === 0) {
      return {
        ok: true,
        paneId: session.paneId,
        source: afterSeq !== null ? 'transcript' : 'none',
        reason: afterSeq !== null ? null : 'not-yet',
        agentKind: session.agentKind,
        sessionId: session.sessionId,
        frames: [],
        hasEarlier: false,
        partial: session.droppedFrames,
        reset: false,
        unknownFrames: 0,
        cursor: { start: null, end: null },
      }
    }

    const oldestSeq = session.frames[0].seq
    let slice
    let hasEarlier = false
    let reset = false

    if (afterSeq !== null) {
      if (afterSeq < oldestSeq - 1) {
        reset = true
        slice = session.frames.slice(-clampedLimit)
        hasEarlier = session.frames.length > slice.length || session.droppedFrames
      } else {
        const newer = session.frames.filter((entry) => entry.seq > afterSeq)
        slice = newer.slice(-clampedLimit)
        hasEarlier = false
      }
    } else if (beforeSeq !== null) {
      const earlier = session.frames.filter((entry) => entry.seq < beforeSeq)
      slice = earlier.slice(-clampedLimit)
      hasEarlier = earlier.length > slice.length || (slice.length > 0 && slice[0].seq === oldestSeq && session.droppedFrames)
    } else {
      slice = session.frames.slice(-clampedLimit)
      hasEarlier = session.frames.length > slice.length || session.droppedFrames
    }

    return {
      ok: true,
      paneId: session.paneId,
      source: 'transcript',
      reason: null,
      agentKind: session.agentKind,
      sessionId: session.sessionId,
      frames: slice.map((entry) => structuredClone(entry.frame)),
      hasEarlier,
      partial: session.droppedFrames,
      reset,
      unknownFrames: 0,
      cursor: slice.length > 0
        ? { start: `seq:${slice[0].seq}`, end: `seq:${slice.at(-1).seq}` }
        : { start: null, end: null },
    }
  }

  async screen(id) {
    const session = this._findSession(id)
    if (!session) throw new FleetError('unknown-pane', 'There is no ACP session with this id.')
    if (!session.connected) {
      throw new FleetError('herdr-offline', 'ACP agent session is offline.')
    }
    return {
      ok: true,
      paneId: session.paneId,
      revision: session.revision,
      format: 'ansi',
      text: session.screenText || session.summary || '',
      cols: null,
      rows: null,
      at: this._now(),
    }
  }

  async act(request, _ctx) {
    const started = this._now()
    let verb = null
    let paneId = null
    try {
      const normalized = isPlainObject(request) && request.verb === 'answer' && request.enter === undefined
        ? { ...request, enter: true }
        : request
      const valid = validateRequest(normalized)
      verb = valid.verb
      paneId = valid.pane

      if (!SUPPORTED_VERBS.has(verb)) {
        throw new FleetError('invalid-request', `ACP sessions only support ${[...SUPPORTED_VERBS].join(', ')}.`)
      }

      const session = this._findSession(paneId)
      if (!session) throw new FleetError('unknown-pane', 'There is no ACP session with this id.')
      paneId = session.paneId

      const revision = await this._withLock(paneId, async () => {
        const at = this._now()
        const { write, dshPanes } = this._resolvePolicy()

        if (write === 'read-only') {
          throw new FleetError('policy-denied', 'The write policy (read-only) does not allow this.', { policy: 'read-only' })
        }
        if (write === 'dsh-only' && !dshPanes.has(paneId)) {
          throw new FleetError('policy-denied', 'The write policy (dsh-only) does not allow writing to this session.', { policy: 'dsh-only' })
        }
        if (!session.connected) {
          throw new FleetError('herdr-offline', 'ACP agent session is offline; nothing was sent.')
        }

        if (verb === 'prompt') {
          if (session.status === 'blocked') {
            throw new FleetError('agent-blocked', 'The agent is waiting on a permission decision. Use answer instead of prompt.', { status: 'blocked' })
          }
          this._closeOpenStreams(session)
          this._pushFrame(session, { kind: 'text', role: 'user', text: valid.text, at })
          this._setStatus(session, 'working', at)
          session.outputAt = at
          session.revision += 1

          const promptStartedAt = at
          const rpcPromise = this._sendRequest(session, 'session/prompt', {
            sessionId: session.sessionId,
            prompt: [{ type: 'text', text: valid.text }],
          })
          session.activePrompt = rpcPromise

          rpcPromise.then((result) => {
            if (session.activePrompt === rpcPromise) session.activePrompt = null
            if (!session.connected || session.closing) return
            const doneAt = this._now()
            this._closeOpenStreams(session)
            const stopReason = nonEmpty(result?.stopReason) ?? 'end_turn'
            const nextStatus = stopReason === 'cancelled' ? 'idle' : 'done'
            this._setStatus(session, nextStatus, doneAt)
            session.outputAt = doneAt
            session.revision += 1
            this._refreshSummary(session)
            this._notify()
          }, () => {
            if (session.activePrompt === rpcPromise) session.activePrompt = null
            if (!session.connected || session.closing) return
            const doneAt = this._now()
            this._closeOpenStreams(session)
            this._setStatus(session, 'done', doneAt)
            session.outputAt = doneAt
            session.revision += 1
            this._refreshSummary(session)
            this._notify()
          })

          // Keep promptStartedAt referenced only if needed for future telemetry; no prompt text retained.
          void promptStartedAt
          this._notify()
          return session.revision
        }

        if (verb === 'answer') {
          if (session.status !== 'blocked' || !session.pendingPermission) {
            throw new FleetError('not-blocked', 'The agent is not waiting on a permission request. Use prompt instead.')
          }
          if (session.revision !== valid.expectRevision) {
            throw new FleetError(
              'screen-changed',
              'The session state changed after you looked at it, so nothing was sent. Refresh and decide again.',
              { revision: session.revision },
            )
          }

          const pending = session.pendingPermission
          const outcome = resolvePermissionOutcome(valid.text, pending.options)
          this._sendResponse(session, pending.rpcId, { outcome })

          session.pendingPermission = null
          session.screenText = ''
          this._setStatus(session, 'working', at)
          session.outputAt = at
          session.revision += 1
          this._refreshSummary(session)
          this._notify()
          return session.revision
        }

        if (verb === 'interrupt') {
          this._sendNotification(session, 'session/cancel', { sessionId: session.sessionId })
          if (session.pendingPermission) {
            const pending = session.pendingPermission
            session.pendingPermission = null
            session.screenText = ''
            try {
              this._sendResponse(session, pending.rpcId, { outcome: { outcome: 'cancelled' } })
            } catch { /* ignore */ }
          }
          session.outputAt = at
          session.revision += 1
          this._notify()
          return session.revision
        }

        throw new FleetError('invalid-request', 'Unsupported verb.')
      })

      this._emitLog({ verb, pane: paneId, ok: true, reason: null, ms: Math.max(0, this._now() - started) })
      return { ok: true, verb, pane: paneId, revision }
    } catch (error) {
      const failure = error instanceof FleetError ? error : new FleetError('internal', 'Internal error.')
      this._emitLog({ verb, pane: paneId, ok: false, reason: failure.reason, ms: Math.max(0, this._now() - started) })
      throw failure
    }
  }
}
