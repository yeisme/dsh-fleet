/**
 * FleetBridgedAgent: DSH 0.2.2-rc.5 native `Agent` implementation backed by an ACP or Herdr runtime.
 *
 * Registered into `ctx.agents` with `agent.id === agent.session.id` so DSH's `SessionController`,
 * Lexical `InputBar`, Stop button, ModelSelect, Plan toggle, Permission select, and native Approval
 * prompts drive bridged ACP/Herdr sessions directly without duplicate chat chrome.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import {
  acpModeToDshPermission,
  acpModeToDshPlan,
  dshApprovalOutcomeToAcpDecision,
  dshPermissionToAcpMode,
  dshPlanToAcpMode,
  resolveDefaultModelForBinding,
  resolveFleetProviderRoute,
} from '../../shared/contracts/mode-bridge.js'
import { emitAgentEvent } from './session-event-mirror.js'

let cachedCreateScope = null
let scopeLoadPromise = null

export async function ensureDshScopeLoaded() {
  if (cachedCreateScope) return cachedCreateScope
  if (scopeLoadPromise) return scopeLoadPromise
  scopeLoadPromise = (async () => {
    const candidates = []
    try {
      const hostEntry = typeof process !== 'undefined' && Array.isArray(process.argv) && process.argv[1]
        ? process.argv[1]
        : null
      if (hostEntry) {
        let resolvedHostEntry = hostEntry
        try {
          resolvedHostEntry = fs.realpathSync(hostEntry)
        } catch { /* keep raw argv[1] if realpath fails */ }
        for (const base of resolvedHostEntry === hostEntry ? [hostEntry] : [resolvedHostEntry, hostEntry]) {
          try {
            const req = createRequire(base)
            const resolved = req.resolve('@deepseek-ai/dsh-scope')
            if (resolved) {
              candidates.push(pathToFileURL(resolved).href)
              break
            }
          } catch { /* try next base */ }
        }
      }
    } catch { /* host entry may be test runner */ }
    candidates.push('@deepseek-ai/dsh-scope')
    for (const spec of candidates) {
      try {
        const mod = await import(spec)
        if (typeof mod?.createScope === 'function') {
          cachedCreateScope = mod.createScope
          return cachedCreateScope
        }
      } catch { /* try next candidate */ }
    }
    return null
  })()
  return scopeLoadPromise
}

const MAX_INLINE_FILE_BYTES = 64 * 1024

function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function safeProp(target, key) {
  if (!target || typeof target !== 'object') return null
  try {
    return target[key] ?? null
  } catch {
    return null
  }
}

function stripAcpPrefix(id) {
  return String(id ?? '').trim().replace(/^acp:/i, '')
}

function sameSelection(a, b) {
  if (!a || !b) return false
  return a.provider === b.provider
    && a.model === b.model
    && (a.reasoningEffort ?? undefined) === (b.reasoningEffort ?? undefined)
}

/** A read-only copy is an imported transcript with no process behind it; sending to it would just spawn a stranger. */
export function isReadonlyBinding(binding) {
  if (!binding || typeof binding !== 'object') return false
  return binding.mode === 'archive'
    || binding.readonly === true
    || binding.importMode === 'readonly'
    || binding.recovery?.level === 'readonly'
}

export const READONLY_SEND_MESSAGE = '只读副本：请先「续聊」或「Fork 到 DSH 原生」后再发送'

const CONNECTIVITY_REASONS = new Set(['herdr-offline', 'session-offline', 'unknown-pane', 'acp-unavailable', 'acp-disabled', 'timeout'])

/** Did the send fail because the agent process is unreachable (as opposed to being refused, blocked or malformed)? */
function isConnectivityFailure(error) {
  const reason = text(error?.reason ?? error?.detail?.reason).toLowerCase()
  if (reason && CONNECTIVITY_REASONS.has(reason)) return true
  const code = text(error?.code).toUpperCase()
  if (code === 'ENOENT' || code === 'EPIPE' || code === 'ECONNRESET' || code === 'ECONNREFUSED') return true
  return error?.fleetStage === 'online'
}

function normalizeUserMessage(message) {
  if (message && typeof message === 'object' && !Array.isArray(message)) {
    const content = Array.isArray(message.content)
      ? message.content
      : (typeof message.text === 'string' ? [{ type: 'text', text: message.text }] : [])
    return {
      id: text(message.id, `msg-${crypto.randomUUID()}`),
      role: 'user',
      content,
      source: message.source && typeof message.source === 'object' ? message.source : { kind: 'user' },
    }
  }
  return {
    id: `msg-${crypto.randomUUID()}`,
    role: 'user',
    content: [{ type: 'text', text: String(message ?? '') }],
    source: { kind: 'user' },
  }
}

async function readStreamToUtf8(iterable, maxBytes = MAX_INLINE_FILE_BYTES) {
  if (!iterable || typeof iterable[Symbol.asyncIterator] !== 'function') return null
  const chunks = []
  let total = 0
  try {
    for await (const chunk of iterable) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (total + buf.length > maxBytes) {
        return null
      }
      chunks.push(buf)
      total += buf.length
    }
    const full = Buffer.concat(chunks)
    if (full.includes(0)) return null // binary file
    return full.toString('utf8')
  } catch {
    return null
  }
}

/**
 * Extract prompt text and structured attachments from a DSH `UserMessage` (`content` blocks).
 */
async function extractPromptPayload(userMessage, { runtime, attachmentsService = null } = {}) {
  const blocks = Array.isArray(userMessage?.content) ? userMessage.content : []
  const textParts = []
  const attachments = []
  const fallbackHints = []

  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue

    if (block.type === 'text' && typeof block.text === 'string') {
      if (block.text.length > 0) textParts.push(block.text)
      continue
    }

    if (block.type === 'image') {
      const ref = block.attachment && typeof block.attachment === 'object' ? block.attachment : null
      const name = text(ref?.name ?? block.name, 'image')
      let hostPath = null
      try {
        if (ref && typeof attachmentsService?.imageHostPath === 'function') {
          hostPath = text(attachmentsService.imageHostPath(ref), null)
        }
      } catch { hostPath = null }

      let base64 = text(block.base64 ?? block.data, null)
      let mimeType = text(ref?.mediaType ?? block.mediaType ?? block.mimeType, 'image/png')

      if (!base64 && ref && typeof attachmentsService?.readImage === 'function') {
        try {
          const stored = await attachmentsService.readImage(ref)
          if (stored?.data) {
            base64 = Buffer.from(stored.data).toString('base64')
          }
          if (stored?.ref?.mediaType) mimeType = stored.ref.mediaType
        } catch { /* fall back to path hint */ }
      }

      if (runtime === 'acp' && base64) {
        attachments.push({
          kind: 'image',
          base64,
          mimeType,
          name,
          ...(hostPath ? { path: hostPath } : {}),
        })
      } else if (hostPath) {
        fallbackHints.push(`[Attached image: ${name} (${hostPath})]`)
      } else {
        fallbackHints.push(`[Attached image: ${name}]`)
      }
      continue
    }

    if (block.type === 'file') {
      const ref = block.attachment && typeof block.attachment === 'object' ? block.attachment : null
      const name = text(ref?.name ?? block.name, 'file')
      let hostPath = null
      try {
        if (ref && typeof attachmentsService?.fileHostPath === 'function') {
          hostPath = text(attachmentsService.fileHostPath(ref), null)
        }
      } catch { hostPath = null }

      let fileText = null
      if (runtime === 'acp' && ref && typeof attachmentsService?.readFileStream === 'function') {
        const byteCount = Number.isFinite(ref.bytes) ? ref.bytes : 0
        if (byteCount === 0 || byteCount <= MAX_INLINE_FILE_BYTES) {
          fileText = await readStreamToUtf8(attachmentsService.readFileStream(ref), MAX_INLINE_FILE_BYTES)
        }
      }

      if (runtime === 'acp') {
        attachments.push({
          kind: 'file',
          name,
          ...(hostPath ? { path: hostPath, uri: `file://${hostPath}` } : {}),
          ...(fileText !== null ? { text: fileText } : {}),
          mimeType: text(ref?.mimeType ?? block.mimeType, 'text/plain'),
        })
      } else if (hostPath) {
        fallbackHints.push(`[Attached file: ${name} (${hostPath})]`)
      } else {
        fallbackHints.push(`[Attached file: ${name}]`)
      }
    }
  }

  const combinedText = [...textParts, ...fallbackHints].filter(Boolean).join('\n').trim()
  return {
    text: combinedText || (attachments.length > 0 ? '[Attachments]' : ''),
    attachments,
  }
}

export class FleetBridgedAgent {
  #ctx
  #agentScope
  #agentCtx
  #session
  #binding
  #acp
  #fleetService
  #eventMirror
  #bindingStore
  #llmAdapter
  #agents
  #approval
  #userQuestions
  #planMode
  #permissionPresets
  #attachments
  #onBeforeTurn
  #turnCounter = 0
  #logger

  #status = 'idle'
  #providerRoute
  #selectedModel
  #options
  #nextTurn = []
  #nextStep = []
  #availableModes = []
  #currentModeId = null

  #driverPromise = null
  #maintenancePromise = null
  #activeAbort = null
  #idleResolvers = []
  #pendingPermissions = new Map() // requestId -> { abortController, resolved }
  #pendingElicitations = new Map() // requestId -> { abortController, resolved }
  #suppressSessionSyncCount = 0
  #disposed = false
  #unsubscribers = []
  #scheduledTimers = new Set()

  constructor({
    ctx = null,
    session,
    binding,
    acp = null,
    herdr = null,
    fleetService = null,
    eventMirror = null,
    bindingStore = null,
    llmAdapter = null,
    agents = null,
    approval = null,
    userQuestions = null,
    planMode = null,
    permissionPresets = null,
    attachments = null,
    onBeforeTurn = null,
    runtimeMeta = null,
    logger = null,
  } = {}) {
    if (!session?.id) {
      throw new TypeError('FleetBridgedAgent requires a DSH session with a non-empty id')
    }
    const resolvedRuntime = text(binding?.runtime).toLowerCase()
    if (resolvedRuntime !== 'acp') {
      throw new TypeError(`FleetBridgedAgent only supports runtime="acp" (received "${resolvedRuntime || 'missing'}")`)
    }
    this.#ctx = ctx
    this.#agentScope = null
    this.#agentCtx = ctx
    const ctxPlugin = safeProp(ctx, 'plugin')
    const ctxExtend = safeProp(ctx, 'extend')
    if (ctx && typeof cachedCreateScope === 'function' && typeof ctxPlugin === 'function') {
      try {
        this.#agentScope = cachedCreateScope(ctx, this)
        if (this.#agentScope?.ctx) this.#agentCtx = this.#agentScope.ctx
      } catch {
        this.#agentScope = null
        this.#agentCtx = typeof ctxExtend === 'function' ? ctxExtend.call(ctx) : ctx
      }
    } else if (typeof ctxExtend === 'function') {
      this.#agentCtx = ctxExtend.call(ctx)
    }
    this.#session = session
    this.#binding = { sessionId: session.id, ...(binding ?? {}), runtime: 'acp' }
    this.#acp = acp
    this.#fleetService = fleetService
    this.#eventMirror = eventMirror
    this.#bindingStore = bindingStore
    this.#llmAdapter = llmAdapter
    this.#agents = agents ?? safeProp(ctx, 'agents')
    this.#approval = approval ?? safeProp(ctx, 'approval')
    this.#userQuestions = userQuestions ?? safeProp(ctx, 'userQuestions')
    this.#planMode = planMode ?? safeProp(ctx, 'planMode')
    this.#permissionPresets = permissionPresets ?? safeProp(ctx, 'permissionPresets')
    this.#attachments = attachments ?? safeProp(ctx, 'attachments')
    this.#onBeforeTurn = typeof onBeforeTurn === 'function' ? onBeforeTurn : null
    this.#logger = logger

    this.#providerRoute = resolveFleetProviderRoute(this.#binding)
    const initialSelection = this.#readInitialModelSelection(runtimeMeta)
    this.#selectedModel = initialSelection
    this.#options = {
      provider: initialSelection.provider,
      model: initialSelection.model,
      ...(initialSelection.reasoningEffort ? { reasoningEffort: initialSelection.reasoningEffort } : {}),
    }

    if (runtimeMeta) {
      this.#ingestRuntimeMeta(runtimeMeta)
    }
    this.#llmAdapter?.noteActiveModel?.(initialSelection.provider, initialSelection.model)

    this.model = Object.freeze({
      current: () => ({ ...this.#selectedModel }),
      select: (selection) => this.#selectModel(selection),
    })

    this.inbox = Object.freeze({
      get nextTurn() { return Object.freeze([...self.#nextTurn]) },
      get nextStep() { return Object.freeze([...self.#nextStep]) },
      clear: () => this.#clearInbox(),
      append: (target, message) => this.#spliceInbox(target, this.#listFor(target).length, 0, [message]),
      prepend: (target, message) => this.#spliceInbox(target, 0, 0, [message]),
      replace: (messageId, newMessage) => this.#replaceInbox(messageId, newMessage),
      remove: (messageId) => this.#removeInbox(messageId),
      splice: (target, start, deleteCount, inserted = []) => this.#spliceInbox(target, start, deleteCount, inserted),
    })
    const self = this

    this.#subscribeSessionEvents()
  }

  get id() {
    return this.#session.id
  }

  get session() {
    return this.#session
  }

  get ctx() {
    return this.#agentCtx ?? this.#ctx
  }

  get scope() {
    return this.#agentScope
  }

  get options() {
    return this.#options
  }

  get status() {
    return this.#status
  }

  get binding() {
    return { ...this.#binding }
  }

  get providerRoute() {
    return this.#providerRoute
  }

  /**
   * Update binding & runtime metadata on reconcile without recreating the registered Agent.
   */
  updateBinding(nextBinding, runtimeMeta = null) {
    if (nextBinding && typeof nextBinding === 'object') {
      this.#binding = { ...this.#binding, ...nextBinding, sessionId: this.id }
      this.#providerRoute = resolveFleetProviderRoute(this.#binding)
    }
    if (runtimeMeta) {
      this.#ingestRuntimeMeta(runtimeMeta)
    }
  }

  /**
   * Update lazily-injected optional DSH services.
   */
  setHostServices({ agents, approval, userQuestions, planMode, permissionPresets, attachments } = {}) {
    if (agents !== undefined) this.#agents = agents
    if (approval !== undefined) this.#approval = approval
    if (userQuestions !== undefined) this.#userQuestions = userQuestions
    if (planMode !== undefined) this.#planMode = planMode
    if (permissionPresets !== undefined) this.#permissionPresets = permissionPresets
    if (attachments !== undefined) this.#attachments = attachments
  }

  setStatus(nextStatus) {
    const normalized = nextStatus === 'running' ? 'running' : 'idle'
    if (this.#status === normalized) return
    this.#status = normalized
    emitAgentEvent(this.#ctx, this, 'agent/status', { status: normalized }, { agents: this.#agents })
    if (normalized === 'idle' && !this.#driverPromise && !this.#maintenancePromise) {
      this.#flushIdleWaiters()
    }
  }

  send(message, target = 'next-turn', wakeup = true) {
    if (this.#disposed) return
    if (isReadonlyBinding(this.#binding)) {
      // Intercept, do not queue: nothing may reach an agent, and nothing may be written into the transcript.
      const error = Object.assign(new Error(READONLY_SEND_MESSAGE), { code: 'READONLY_COPY', reason: 'readonly-copy' })
      this.#logger?.warn?.('fleet-bridged-agent: blocked send to read-only copy %s', this.id)
      emitAgentEvent(this.#ctx, this, 'agent/error', { turn: 0, step: 0, error }, { agents: this.#agents })
      return
    }
    const normalized = normalizeUserMessage(message)
    const bucket = target === 'next-step' ? 'next-step' : 'next-turn'
    this.#spliceInbox(bucket, this.#listFor(bucket).length, 0, [normalized])
    if (wakeup) {
      this.#wakeDriver()
    }
  }

  followup(message) {
    this.send(message, 'next-turn', true)
  }

  steer(message) {
    this.send(message, 'next-step', true)
  }

  inject(message) {
    this.send(message, 'next-step', false)
  }

  cancel(cause = { kind: 'user' }, opts = {}) {
    if (!opts?.keepInbox) {
      this.#clearInbox()
    }
    const hadActive = Boolean(this.#activeAbort || this.#status === 'running' || this.#driverPromise || this.#maintenancePromise)
    if (this.#activeAbort) {
      try { this.#activeAbort.abort(cause) } catch { /* ignore */ }
    }
    for (const entry of this.#pendingPermissions.values()) {
      entry.resolved = true
      try { entry.abortController.abort(cause) } catch { /* ignore */ }
    }
    this.#pendingPermissions.clear()
    for (const entry of this.#pendingElicitations.values()) {
      entry.resolved = true
      try { entry.abortController.abort(cause) } catch { /* ignore */ }
    }
    this.#pendingElicitations.clear()

    if (!hadActive) return

    void this.#sendRuntimeCancel(cause).catch((error) => {
      this.#logger?.warn?.('fleet-bridged-agent: cancel failed for %s: %s', this.id, String(error?.message ?? error))
    })
    void this.#eventMirror?.closeOpenTurn?.(this.id, { kind: 'aborted', reason: cause }).catch(() => {})
    this.setStatus('idle')
  }

  async whenIdle() {
    while (this.#driverPromise || this.#maintenancePromise || this.#status === 'running') {
      const pending = this.#driverPromise ?? this.#maintenancePromise
      if (pending) {
        await pending.catch(() => {})
        continue
      }
      await new Promise((resolve) => { this.#idleResolvers.push(resolve) })
    }
  }

  runMaintenance(task) {
    if (typeof task !== 'function') {
      throw new TypeError('runMaintenance requires a task function')
    }
    if (this.#driverPromise || this.#maintenancePromise || this.#status === 'running') {
      throw new Error(`agent "${this.id}" is busy`)
    }
    const controller = new AbortController()
    this.#activeAbort = controller
    const promise = Promise.resolve().then(() => task(controller.signal))
    this.#maintenancePromise = promise
    return promise.finally(() => {
      if (this.#maintenancePromise === promise) this.#maintenancePromise = null
      if (this.#activeAbort === controller) this.#activeAbort = null
      if (this.#nextTurn.length > 0 || this.#nextStep.length > 0) {
        this.#wakeDriver()
      } else {
        this.#flushIdleWaiters()
      }
    })
  }

  /**
   * Handle an incoming ACP `session/request_permission` event by bridging it into
   * DSH's native `ctx.approval.request(...)` waterfall, guarding against double-answering
   * if resolved concurrently via Fleet UI.
   */
  async handleAcpPermissionRequest(req = {}) {
    if (this.#disposed || this.#binding.runtime !== 'acp') return null
    const requestId = text(String(req.requestId ?? req.id ?? ''))
    if (!requestId) return null
    if (this.#pendingPermissions.has(requestId)) return null

    const approvalService = this.#approval ?? safeProp(this.#ctx, 'approval')
    if (!approvalService || typeof approvalService.request !== 'function') {
      return null
    }

    const abortController = new AbortController()
    const tracker = { abortController, resolved: false }
    this.#pendingPermissions.set(requestId, tracker)

    const turnSignal = this.#activeAbort?.signal ?? null
    const onTurnAbort = () => {
      if (!tracker.resolved) abortController.abort()
    }
    if (turnSignal) {
      if (turnSignal.aborted) abortController.abort()
      else turnSignal.addEventListener('abort', onTurnAbort, { once: true })
    }

    const toolName = text(req.toolName ?? req.title ?? req.kind, 'acp_tool')
    const callId = text(req.callId ?? req.toolCallId, undefined)
    const reason = text(req.reason ?? req.summary ?? req.command ?? req.title, undefined)

    try {
      const outcome = await approvalService.request({
        agent: this,
        toolName,
        ...(callId ? { callId } : {}),
        ...(reason ? { reason } : {}),
        signal: abortController.signal,
      })

      if (tracker.resolved || this.#disposed) return null
      tracker.resolved = true
      this.#pendingPermissions.delete(requestId)

      const mapped = dshApprovalOutcomeToAcpDecision(outcome)
      if (typeof this.#acp?.respondPermission === 'function') {
        await this.#acp.respondPermission(this.#rawAcpId(), {
          requestId,
          decision: mapped.decision,
        })
      }
      return { outcome, decision: mapped.decision }
    } catch (error) {
      this.#logger?.warn?.('fleet-bridged-agent: approval bridge failed for %s: %s', this.id, String(error?.message ?? error))
      return null
    } finally {
      if (turnSignal) turnSignal.removeEventListener('abort', onTurnAbort)
      this.#pendingPermissions.delete(requestId)
    }
  }

  /**
   * Mark a pending ACP permission request as already resolved externally (e.g., via Fleet UI),
   * aborting any duplicate native DSH approval prompt so we never double-answer.
   */
  markPermissionResolved(requestId) {
    const key = text(String(requestId ?? ''))
    if (!key) return
    const tracker = this.#pendingPermissions.get(key)
    if (!tracker) return
    tracker.resolved = true
    this.#pendingPermissions.delete(key)
    try { tracker.abortController.abort() } catch { /* ignore */ }
  }

  /**
   * Handle an incoming ACP `elicitation/create` / `session/request_elicitation` event by safely
   * checking optional `ctx.userQuestions` (strictly via `safeProp`, never throwing on Cordis
   * strict-inject) and bridging it to `userQuestions.ask(...)` with a double-answer guard so
   * answering in either DSH native Q&A OR Fleet dock resolves cleanly once.
   */
  async handleAcpElicitationRequest(req = {}) {
    if (this.#disposed || this.#binding.runtime !== 'acp') return null
    const requestId = text(String(req.requestId ?? req.id ?? ''))
    if (!requestId) return null
    if (this.#pendingElicitations.has(requestId)) return null

    const userQuestionsService = this.#userQuestions ?? safeProp(this.#ctx, 'userQuestions')
    if (!userQuestionsService || typeof userQuestionsService.ask !== 'function') {
      return null
    }

    const abortController = new AbortController()
    const tracker = { abortController, resolved: false }
    this.#pendingElicitations.set(requestId, tracker)

    const turnSignal = this.#activeAbort?.signal ?? null
    const onTurnAbort = () => {
      if (!tracker.resolved) abortController.abort()
    }
    if (turnSignal) {
      if (turnSignal.aborted) abortController.abort()
      else turnSignal.addEventListener('abort', onTurnAbort, { once: true })
    }

    const title = text(req.title, '需要你的确认')
    const message = text(req.message ?? req.prompt ?? req.question, title)
    const fields = Array.isArray(req.fields) ? req.fields : []
    const options = Array.isArray(req.options) ? req.options : []
    const schema = req.schema && typeof req.schema === 'object' && !Array.isArray(req.schema) ? req.schema : null

    const normalizeAnswer = (answer) => {
      if (answer === null || answer === undefined || answer === false) {
        return { action: 'cancel', content: {} }
      }
      if (answer && typeof answer === 'object' && !Array.isArray(answer)) {
        if (answer.cancelled === true || answer.canceled === true) {
          return { action: 'cancel', content: {} }
        }
        if (answer.declined === true || answer.skipped === true) {
          return { action: 'decline', content: {} }
        }
        const rawAction = text(answer.action, null)
        if (rawAction) {
          const contentObj = answer.content && typeof answer.content === 'object' && !Array.isArray(answer.content)
            ? answer.content
            : (answer.answers && typeof answer.answers === 'object' && !Array.isArray(answer.answers)
              ? answer.answers
              : {})
          return { action: rawAction, content: contentObj }
        }
        if (answer.content && typeof answer.content === 'object' && !Array.isArray(answer.content)) {
          return { action: 'accept', content: answer.content }
        }
        if (answer.answers && typeof answer.answers === 'object' && !Array.isArray(answer.answers)) {
          return { action: 'accept', content: answer.answers }
        }
        return { action: 'accept', content: answer }
      }
      const firstField = text(fields[0]?.name, 'answer')
      return { action: 'accept', content: { [firstField]: answer } }
    }

    try {
      const answer = await userQuestionsService.ask({
        agent: this,
        session: this.#session,
        requestId,
        title,
        message,
        question: message,
        ...(schema ? { schema } : {}),
        ...(fields.length > 0 ? { fields } : {}),
        ...(options.length > 0 ? { options } : {}),
        signal: abortController.signal,
      })

      if (tracker.resolved || this.#disposed) return null
      tracker.resolved = true
      this.#pendingElicitations.delete(requestId)

      const { action, content } = normalizeAnswer(answer)
      const responder = typeof this.#acp?.respondElicitation === 'function'
        ? (id, payload) => this.#acp.respondElicitation(id, payload)
        : (typeof this.#acp?.provider?.respondElicitation === 'function'
          ? (id, payload) => this.#acp.provider.respondElicitation(id, payload)
          : null)
      if (responder) {
        await responder(this.#rawAcpId(), { requestId, action, content })
      }
      return { action, content, answer }
    } catch (error) {
      this.#logger?.warn?.('fleet-bridged-agent: elicitation bridge failed for %s: %s', this.id, String(error?.message ?? error))
      return null
    } finally {
      if (turnSignal) turnSignal.removeEventListener('abort', onTurnAbort)
      this.#pendingElicitations.delete(requestId)
    }
  }

  /**
   * Mark a pending ACP elicitation request as already resolved externally (e.g., via Fleet UI),
   * aborting any duplicate native DSH Q&A prompt so we never double-answer.
   */
  markElicitationResolved(requestId) {
    const key = text(String(requestId ?? ''))
    if (!key) return
    const tracker = this.#pendingElicitations.get(key)
    if (!tracker) return
    tracker.resolved = true
    this.#pendingElicitations.delete(key)
    try { tracker.abortController.abort() } catch { /* ignore */ }
  }

  /**
   * Reverse-sync an ACP live `mode-update` or `config-update` back into DSH Session state
   * (`plan/mode`, `permission/preset`, `model/selection`) and `FleetBridgeLlmAdapter`.
   */
  async handleAcpModeOrConfigUpdate(update = {}) {
    if (this.#disposed || !update || typeof update !== 'object') return

    const runtimeMeta = update.runtime ?? update.sessionMeta ?? update
    this.#ingestRuntimeMeta(runtimeMeta)

    const incomingModeId = text(
      update.modeId
      ?? update.currentModeId
      ?? runtimeMeta?.currentModeId
      ?? runtimeMeta?.mode,
    )
    const incomingModeLabel = text(update.modeLabel ?? update.modeName, null)
    const incomingModelId = text(
      update.modelId
      ?? update.currentModelId
      ?? runtimeMeta?.currentModelId
      ?? runtimeMeta?.model,
    )
    const incomingThoughtLevel = text(
      update.thoughtLevel
      ?? update.currentThoughtLevel
      ?? update.reasoningEffort
      ?? runtimeMeta?.currentThoughtLevel
      ?? runtimeMeta?.thoughtLevel
      ?? runtimeMeta?.reasoningEffort,
    )

    const modelChanged = Boolean(incomingModelId && incomingModelId !== this.#selectedModel.model)
    const effortChanged = Boolean(incomingThoughtLevel && incomingThoughtLevel !== this.#selectedModel.reasoningEffort)
    if (modelChanged || effortChanged) {
      const nextEffort = incomingThoughtLevel || this.#selectedModel.reasoningEffort || undefined
      const nextSel = {
        provider: this.#providerRoute,
        model: incomingModelId || this.#selectedModel.model,
        ...(nextEffort ? { reasoningEffort: nextEffort } : {}),
      }
      this.#selectedModel = nextSel
      this.#options = { ...nextSel }
      this.#llmAdapter?.noteActiveModel?.(nextSel.provider, nextSel.model)
      await this.#withSuppressedSessionSync(async () => {
        await this.#safeAppend('model/selection', nextSel)
      })
    }

    if (incomingModeId && incomingModeId !== this.#currentModeId) {
      this.#currentModeId = incomingModeId
      const planMapped = acpModeToDshPlan({ modeId: incomingModeId, modeLabel: incomingModeLabel })
      const permMapped = acpModeToDshPermission({
        modeId: incomingModeId,
        modeLabel: incomingModeLabel,
        availablePresets: this.#permissionPresets?.names ?? null,
      })

      await this.#withSuppressedSessionSync(async () => {
        if (planMapped) {
          const currentPlanActive = this.#readCurrentPlanActive()
          if (currentPlanActive !== planMapped.active) {
            await this.#safeAppend('plan/mode', { active: planMapped.active })
          }
        }
        if (permMapped?.preset) {
          const currentPreset = this.#readCurrentPermissionPreset()
          if (currentPreset !== permMapped.preset) {
            await this.#safeAppend('permission/preset', { preset: permMapped.preset })
          }
        }
      })
    }
  }

  dispose() {
    if (this.#disposed) return
    this.#disposed = true
    if (this.#activeAbort) {
      try { this.#activeAbort.abort({ kind: 'disposed' }) } catch { /* ignore */ }
    }
    for (const entry of this.#pendingPermissions.values()) {
      entry.resolved = true
      try { entry.abortController.abort({ kind: 'disposed' }) } catch { /* ignore */ }
    }
    this.#pendingPermissions.clear()
    for (const entry of this.#pendingElicitations.values()) {
      entry.resolved = true
      try { entry.abortController.abort({ kind: 'disposed' }) } catch { /* ignore */ }
    }
    this.#pendingElicitations.clear()
    for (const timer of this.#scheduledTimers) {
      clearTimeout(timer)
    }
    this.#scheduledTimers.clear()
    for (const unsub of this.#unsubscribers.splice(0)) {
      try { unsub() } catch { /* ignore */ }
    }
    if (this.#agentScope) {
      const scope = this.#agentScope
      this.#agentScope = null
      try { void Promise.resolve(scope.dispose?.()).catch(() => {}) } catch { /* ignore */ }
    }
    this.#flushIdleWaiters()
  }

  #rawAcpId() {
    return stripAcpPrefix(this.#binding.paneId || this.id)
  }

  #acpPaneId() {
    const raw = text(this.#binding.paneId)
    if (!raw) return `acp:${this.#rawAcpId()}`
    return raw.startsWith('acp:') ? raw : `acp:${raw}`
  }

  #readInitialModelSelection(runtimeMeta) {
    try {
      if (typeof this.#session.snapshotEvents === 'function') {
        const events = this.#session.snapshotEvents()
        for (let i = events.length - 1; i >= 0; i -= 1) {
          const ev = events[i]
          if (ev?.type === 'model/selection' && ev.data?.provider && ev.data?.model) {
            return {
              provider: ev.data.provider,
              model: ev.data.model,
              ...(ev.data.reasoningEffort ? { reasoningEffort: ev.data.reasoningEffort } : {}),
            }
          }
        }
      }
    } catch { /* fallback to default */ }
    return resolveDefaultModelForBinding(this.#binding, runtimeMeta)
  }

  #ingestRuntimeMeta(meta) {
    if (!meta || typeof meta !== 'object') return
    const modes = meta.availableModes
      ?? meta.modes?.availableModes
      ?? (Array.isArray(meta.modes) ? meta.modes : null)
    if (Array.isArray(modes) && modes.length > 0) {
      this.#availableModes = modes
    }
    const modeId = text(meta.currentModeId ?? meta.mode ?? meta.modes?.currentModeId, null)
    if (modeId) this.#currentModeId = modeId

    const models = meta.availableModels
      ?? meta.models?.availableModels
      ?? (Array.isArray(meta.models) ? meta.models : null)
    const activeModelId = text(meta.currentModelId ?? meta.model ?? meta.models?.currentModelId, null)
    if ((Array.isArray(models) && models.length > 0) || activeModelId) {
      this.#llmAdapter?.noteDiscoveredModels?.(this.#providerRoute, models ?? [], { activeModelId })
    }
  }

  #selectModel(selection) {
    if (!selection || typeof selection !== 'object') return
    const provider = text(selection.provider, this.#selectedModel.provider)
    const model = text(selection.model, this.#selectedModel.model)
    if (!provider || !model) return
    const next = {
      provider,
      model,
      ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
    }
    if (sameSelection(this.#selectedModel, next)) return

    this.#selectedModel = next
    this.#options = { ...next }
    this.#llmAdapter?.noteActiveModel?.(provider, model)

    try {
      this.#session.append?.('model/selection', next)
    } catch (error) {
      this.#logger?.warn?.('fleet-bridged-agent: model/selection append failed: %s', String(error?.message ?? error))
    }

    if (this.#binding.runtime === 'acp' && typeof this.#acp?.setSessionConfig === 'function') {
      const payload = {
        modelId: model,
        ...(next.reasoningEffort ? { thoughtLevel: next.reasoningEffort } : {}),
      }
      void Promise.resolve(
        this.#acp.setSessionConfig(this.#rawAcpId(), payload),
      ).catch((error) => {
        this.#logger?.warn?.('fleet-bridged-agent: acp.setSessionConfig(model) failed: %s', String(error?.message ?? error))
      })
    }
  }

  #listFor(target) {
    return target === 'next-step' ? this.#nextStep : this.#nextTurn
  }

  #clearInbox() {
    if (this.#nextStep.length > 0) {
      this.#spliceInbox('next-step', 0, this.#nextStep.length, [], 'canceled')
    }
    if (this.#nextTurn.length > 0) {
      this.#spliceInbox('next-turn', 0, this.#nextTurn.length, [], 'canceled')
    }
  }

  #replaceInbox(messageId, newMessage) {
    const normalized = normalizeUserMessage(newMessage)
    for (const target of ['next-step', 'next-turn']) {
      const list = this.#listFor(target)
      const idx = list.findIndex((m) => m.id === messageId)
      if (idx !== -1) {
        this.#spliceInbox(target, idx, 1, [normalized])
        return true
      }
    }
    return false
  }

  #removeInbox(messageId) {
    for (const target of ['next-step', 'next-turn']) {
      const list = this.#listFor(target)
      const idx = list.findIndex((m) => m.id === messageId)
      if (idx !== -1) {
        this.#spliceInbox(target, idx, 1, [])
        return true
      }
    }
    return false
  }

  #spliceInbox(target, start, deleteCount, inserted = [], outcome = undefined) {
    const bucket = target === 'next-step' ? 'next-step' : 'next-turn'
    const list = this.#listFor(bucket)
    const normalizedStart = Math.max(0, Math.min(Number.isInteger(start) ? start : list.length, list.length))
    const normalizedDelete = Math.max(0, Number.isInteger(deleteCount) ? deleteCount : 0)
    const normalizedInserted = Array.isArray(inserted) ? inserted.map(normalizeUserMessage) : []
    const removed = list.splice(normalizedStart, normalizedDelete, ...normalizedInserted)
    try {
      this.#session.append?.('agent/inbox/spliced', {
        target: bucket,
        start: normalizedStart,
        ...(removed.length > 0 ? { removedCount: removed.length } : {}),
        inserted: normalizedInserted,
        ...(outcome ? { outcome } : {}),
      })
    } catch { /* optional for lightweight mock sessions */ }
    return removed
  }

  #wakeDriver() {
    if (this.#disposed || this.#driverPromise || this.#maintenancePromise) return
    const run = this.#drainInbox().finally(() => {
      if (this.#driverPromise === run) this.#driverPromise = null
      if (!this.#disposed && (this.#nextTurn.length > 0 || this.#nextStep.length > 0) && !this.#maintenancePromise) {
        this.#wakeDriver()
      } else {
        this.#flushIdleWaiters()
      }
    })
    this.#driverPromise = run
  }

  async #drainInbox() {
    while (!this.#disposed) {
      const bucket = this.#nextStep.length > 0
        ? 'next-step'
        : (this.#nextTurn.length > 0 ? 'next-turn' : null)
      if (!bucket) break
      const [nextMessage] = this.#spliceInbox(bucket, 0, 1, [])
      if (!nextMessage) break

      const controller = new AbortController()
      this.#activeAbort = controller
      this.setStatus('running')
      try {
        await this.#dispatchPrompt(nextMessage, controller.signal)
      } catch (error) {
        this.#logger?.warn?.('fleet-bridged-agent: prompt dispatch failed for %s: %s', this.id, String(error?.message ?? error))
        if (isConnectivityFailure(error)) await this.#recordSendFailure(error)
        emitAgentEvent(this.#ctx, this, 'agent/error', {
          turn: 0,
          step: 0,
          error,
        }, { agents: this.#agents })
        await this.#eventMirror?.closeOpenTurn?.(this.id, {
          kind: 'error',
          error: { message: String(error?.message ?? error), code: 'BRIDGE_PROMPT_FAILED' },
        }).catch(() => {})
        this.setStatus('idle')
      } finally {
        if (this.#activeAbort === controller) this.#activeAbort = null
      }
    }
  }

  async #dispatchPrompt(userMessage, signal) {
    const runtime = this.#binding.runtime
    const payload = await extractPromptPayload(userMessage, {
      runtime,
      attachmentsService: this.#attachments ?? safeProp(this.#ctx, 'attachments'),
    })

    const pendingHandoff = text(this.#binding.pendingHandoffContext)
    if (pendingHandoff) {
      this.#binding = { ...this.#binding, pendingHandoffContext: null }
      if (typeof this.#bindingStore?.update === 'function') {
        try {
          await Promise.resolve(this.#bindingStore.update(this.id, { pendingHandoffContext: null }))
        } catch { /* best-effort handoff clear */ }
      }
    }
    const dispatchText = pendingHandoff
      ? `${pendingHandoff}\n\n${payload.text}`
      : payload.text

    this.#turnCounter += 1
    if (typeof this.#onBeforeTurn === 'function') {
      const turnCwd = text(this.#binding.cwd ?? this.#binding.workspacePath)
      if (turnCwd) {
        void Promise.resolve(this.#onBeforeTurn({
          sessionId: this.id,
          paneId: text(this.#binding.paneId),
          cwd: turnCwd,
          runtime,
          turn: this.#turnCounter,
        })).catch(() => {})
      }
    }

    if (runtime !== 'acp') {
      throw new Error(`FleetBridgedAgent only supports runtime="acp" (received "${runtime || 'missing'}")`)
    }
    if (isReadonlyBinding(this.#binding)) {
      throw Object.assign(new Error(READONLY_SEND_MESSAGE), { code: 'READONLY_COPY', reason: 'readonly-copy' })
    }

    try {
      await this.#ensureAcpOnline()
    } catch (error) {
      if (error && typeof error === 'object') error.fleetStage = 'online'
      throw error
    }
    if (signal?.aborted) return

    let effectiveHandoff = pendingHandoff
    if (!effectiveHandoff) {
      const postOnlineHandoff = text(this.#binding.pendingHandoffContext)
      if (postOnlineHandoff) {
        effectiveHandoff = postOnlineHandoff
        this.#binding = { ...this.#binding, pendingHandoffContext: null }
        if (typeof this.#bindingStore?.update === 'function') {
          try {
            await Promise.resolve(this.#bindingStore.update(this.id, { pendingHandoffContext: null }))
          } catch { /* best-effort handoff clear */ }
        }
      }
    }
    const finalDispatchText = effectiveHandoff
      ? `${effectiveHandoff}\n\n${payload.text}`
      : payload.text

    if (this.#eventMirror?.recordLocalUserPrompt) {
      await this.#eventMirror.recordLocalUserPrompt(this.id, userMessage, { openStep: true })
    } else {
      await this.#safeAppend('turn/start', { turn: 0 })
      await this.#safeAppend('user/message', userMessage, { surfaceOp: 'append' })
      await this.#safeAppend('step/start', { turn: 0, step: 0 })
    }

    const paneId = this.#acpPaneId()
    const actReq = {
      pane: paneId,
      verb: 'prompt',
      text: finalDispatchText,
      ...(payload.attachments.length > 0 ? { attachments: payload.attachments } : {}),
    }

    if (typeof this.#acp?.act === 'function') {
      await this.#acp.act(actReq)
    } else if (typeof this.#acp?.provider?.act === 'function') {
      await this.#acp.provider.act(actReq)
    } else if (typeof this.#fleetService?.act === 'function') {
      await this.#fleetService.act(actReq)
    } else {
      throw new Error('ACP runtime is unavailable for prompt dispatch')
    }
    await this.#clearSendFailure()
  }

  /** "Last send failed" is what earns the user a 已断开 bar; remember it where the client can read it. */
  async #recordSendFailure(error) {
    const message = String(error?.message ?? error ?? '').slice(0, 240)
    const alreadyRecorded = Boolean(this.#binding.disconnect)
    this.#binding = {
      ...this.#binding,
      disconnect: this.#binding.disconnect ?? { kind: 'send-failed', at: Date.now(), ...(message ? { message } : {}) },
    }
    if (typeof this.#eventMirror?.markDisconnected === 'function') {
      try {
        if (await this.#eventMirror.markDisconnected(this.id, { kind: 'send-failed', message })) return
      } catch { /* fall through to the direct write */ }
    }
    if (alreadyRecorded) return
    try { await this.#bindingStore?.update?.(this.id, { disconnect: this.#binding.disconnect }) } catch { /* best effort */ }
  }

  async #clearSendFailure() {
    if (!this.#binding.disconnect) return
    if (typeof this.#eventMirror?.clearDisconnected === 'function') {
      try {
        if (await this.#eventMirror.clearDisconnected(this.id)) return
      } catch { /* fall through to the direct write */ }
    }
    this.#binding = { ...this.#binding, disconnect: null }
    try { await this.#bindingStore?.update?.(this.id, { disconnect: null }) } catch { /* best effort */ }
  }

  async #ensureAcpOnline() {
    const rawId = this.#rawAcpId()
    const isLive = this.#isAcpSessionLive(rawId)
    if (isLive) return

    let resumed = null
    if (typeof this.#acp?.resumeSession === 'function') {
      try {
        resumed = await this.#acp.resumeSession(rawId, {
          cwd: this.#binding.cwd || this.#binding.workspacePath,
          kind: this.#binding.agentKind,
          replayMode: 'suppress',
          resumeSessionId: this.#binding.nativeSessionId ?? undefined,
        })
      } catch {
        resumed = null
      }
    }

    if (resumed && resumed.ok !== false && text(resumed.pendingHandoffContext) && !text(this.#binding.pendingHandoffContext)) {
      this.#binding = { ...this.#binding, pendingHandoffContext: text(resumed.pendingHandoffContext) }
    }

    if (!resumed || resumed.ok === false) {
      if (typeof this.#acp?.start === 'function') {
        const started = await this.#acp.start({
          id: this.#binding.paneId || rawId,
          cwd: this.#binding.cwd || this.#binding.workspacePath,
          kind: this.#binding.agentKind,
          title: this.#binding.title,
        })
        if (started && started.ok === false) {
          throw new Error(text(started.message ?? started.error, 'Failed to auto-resume ACP session'))
        }
        resumed = { ok: true, session: started }
      } else if (resumed && resumed.ok === false) {
        throw new Error(text(resumed.message ?? resumed.reason, 'Failed to auto-resume ACP session'))
      }
    }

    this.#binding = { ...this.#binding, running: true, status: 'idle' }
    if (typeof this.#bindingStore?.update === 'function') {
      void Promise.resolve(
        this.#bindingStore.update(this.id, { running: true, status: 'idle', updatedAt: Date.now() }),
      ).catch(() => {})
    }
  }

  #isAcpSessionLive(rawId) {
    if (typeof this.#acp?.list === 'function') {
      try {
        const liveList = this.#acp.list()
        if (Array.isArray(liveList)) {
          const needle = rawId.toLowerCase()
          const found = liveList.find((entry) => {
            const candidate = stripAcpPrefix(entry?.id ?? entry?.paneId ?? entry?.sessionId).toLowerCase()
            return candidate === needle
          })
          if (found) {
            const st = text(found.status, '').toLowerCase()
            return found.running !== false && !['stopped', 'offline', 'disconnected'].includes(st)
          }
          // If list() is available and explicitly does not contain this session, it is offline.
          return false
        }
      } catch { /* fallback to binding status */ }
    }
    const st = text(this.#binding.status, '').toLowerCase()
    return this.#binding.running !== false && !['stopped', 'offline', 'disconnected'].includes(st)
  }

  async #sendRuntimeCancel(_cause) {
    if (this.#binding.runtime !== 'acp') return
    const rawId = this.#rawAcpId()
    const paneId = this.#acpPaneId()
    if (typeof this.#acp?.cancel === 'function') {
      await this.#acp.cancel(rawId)
      return
    }
    if (typeof this.#acp?.act === 'function') {
      try {
        await this.#acp.act({ pane: paneId, verb: 'cancel' })
        return
      } catch (error) {
        if (error?.reason === 'invalid-request' || error?.reason === 'unknown-verb') {
          await this.#acp.act({ pane: paneId, verb: 'interrupt' })
          return
        }
        throw error
      }
    }
    if (typeof this.#acp?.provider?.act === 'function') {
      await this.#acp.provider.act({ pane: paneId, verb: 'interrupt' })
      return
    }
    if (typeof this.#fleetService?.act === 'function') {
      await this.#fleetService.act({ pane: paneId, verb: 'interrupt' })
    }
  }

  #subscribeSessionEvents() {
    if (typeof this.#ctx?.on !== 'function') return
    try {
      const unsub = this.#ctx.on('session/event', (session, event) => {
        if (this.#disposed || !session || session.id !== this.id) return
        if (this.#suppressSessionSyncCount > 0) return
        if (!event || typeof event !== 'object') return

        if (event.type === 'plan/mode' && typeof event.data?.active === 'boolean') {
          this.#pushPlanModeToAcp(event.data.active)
          return
        }
        if (event.type === 'permission/preset' && typeof event.data?.preset === 'string') {
          this.#pushPermissionPresetToAcp(event.data.preset)
        }
      })
      if (typeof unsub === 'function') this.#unsubscribers.push(unsub)
    } catch { /* optional subscription */ }
  }

  #pushPlanModeToAcp(active) {
    if (this.#binding.runtime !== 'acp' || typeof this.#acp?.setSessionConfig !== 'function') return
    const targetMode = dshPlanToAcpMode({
      active,
      providerRoute: this.#providerRoute,
      availableModes: this.#availableModes,
      currentModeId: this.#currentModeId,
    })
    if (!targetMode || targetMode === this.#currentModeId) return
    this.#currentModeId = targetMode
    void Promise.resolve(
      this.#acp.setSessionConfig(this.#rawAcpId(), { modeId: targetMode }),
    ).catch((error) => {
      this.#logger?.warn?.('fleet-bridged-agent: push plan/mode -> ACP failed: %s', String(error?.message ?? error))
    })
  }

  #pushPermissionPresetToAcp(preset) {
    if (this.#binding.runtime !== 'acp' || typeof this.#acp?.setSessionConfig !== 'function') return
    const targetMode = dshPermissionToAcpMode({
      preset,
      providerRoute: this.#providerRoute,
      availableModes: this.#availableModes,
    })
    if (!targetMode || targetMode === this.#currentModeId) return
    this.#currentModeId = targetMode
    void Promise.resolve(
      this.#acp.setSessionConfig(this.#rawAcpId(), { modeId: targetMode }),
    ).catch((error) => {
      this.#logger?.warn?.('fleet-bridged-agent: push permission/preset -> ACP failed: %s', String(error?.message ?? error))
    })
  }

  #readCurrentPlanActive() {
    try {
      if (typeof this.#planMode?.get === 'function') {
        return Boolean(this.#planMode.get(this)?.active)
      }
      if (typeof this.#session.snapshotEvents === 'function') {
        const events = this.#session.snapshotEvents()
        for (let i = events.length - 1; i >= 0; i -= 1) {
          if (events[i]?.type === 'plan/mode') return Boolean(events[i].data?.active)
        }
      }
    } catch { /* fallback */ }
    return false
  }

  #readCurrentPermissionPreset() {
    try {
      if (typeof this.#permissionPresets?.current === 'function') {
        return this.#permissionPresets.current(this.#session)
      }
      if (typeof this.#session.snapshotEvents === 'function') {
        const events = this.#session.snapshotEvents()
        for (let i = events.length - 1; i >= 0; i -= 1) {
          if (events[i]?.type === 'permission/preset') return events[i].data?.preset ?? null
        }
      }
    } catch { /* fallback */ }
    return null
  }

  async #withSuppressedSessionSync(fn) {
    this.#suppressSessionSyncCount += 1
    try {
      return await fn()
    } finally {
      this.#suppressSessionSyncCount -= 1
    }
  }

  async #safeAppend(type, data, opts) {
    if (typeof this.#session?.append !== 'function') return null
    try {
      return opts !== undefined
        ? await this.#session.append(type, data, opts)
        : await this.#session.append(type, data)
    } catch (error) {
      this.#logger?.warn?.('fleet-bridged-agent: append(%s) failed: %s', type, String(error?.message ?? error))
      return null
    }
  }

  #flushIdleWaiters() {
    if (this.#idleResolvers.length === 0) return
    const waiters = this.#idleResolvers.splice(0)
    for (const resolve of waiters) {
      try { resolve() } catch { /* ignore */ }
    }
  }
}

export function createFleetBridgedAgent(options) {
  return new FleetBridgedAgent(options)
}
