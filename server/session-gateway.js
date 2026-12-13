import { randomUUID } from 'node:crypto'
import { HostSessionLockManager, SessionLockConflictError, sanitizeReceipt } from './acp/session-lock.js'

const MAX_EVENTS = 240
const MAX_RECEIPTS = 200
const SOURCES = new Set(['host-composer', 'fleet-chat', 'herdr-handoff'])
const STATES = new Set(['idle', 'sending', 'awaiting_permission', 'switching', 'handing_off', 'resetting', 'error', 'unknown'])

const clean = (v, max = 160) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max)
const messageBody = (v) => String(v ?? '').replace(/^\s+|\s+$/g, '').slice(0, 2400)
const hostError = (message, statusCode, code) => Object.assign(new Error(message), { statusCode, code })
const sessionIdOf = (session) => clean(session?.id || session?.header?.id, 160)
const messageText = (message) => {
  const sourceKind = clean(message?.source?.kind, 32)
  if (sourceKind && !new Set(['user', 'model', 'assistant']).has(sourceKind)) return ''
  const text = (Array.isArray(message?.content) ? message.content : [])
    .filter((b) => b?.type === 'text')
    .map((b) => String(b.text || ''))
    .join('\n')
    .trim()
  if (!text || text.startsWith('<system-reminder>') || text.startsWith('Time sampled while preparing turn ')) return ''
  return text.slice(0, 2400)
}

function safeEvent(event, cursor, state) {
  const kind = clean(event?.type || event?.eventKind || 'sync', 48)
  const data = event?.data && typeof event.data === 'object' ? event.data : {}
  const content = kind === 'user/message' || kind === 'assistant/message'
    ? messageText(data?.message || data)
    : ''
  return {
    cursor, hostSeq: cursor, acpSeq: null, fleetSeq: cursor,
    eventKind: kind, state, ...(content ? { content } : {}),
  }
}

export class HostSessionGateway {
  constructor({ acp, hostId = 'local', lock = null, now = Date.now, createMessage = null } = {}) {
    this.acp = acp
    this.hostId = clean(hostId, 64) || 'local'
    this.lock = lock || new HostSessionLockManager()
    this.now = typeof now === 'function' ? now : Date.now
    this.createMessage = createMessage
    this.sessions = new Map()
    this.receipts = new Map()
    this.pending = new Map()
    this.listeners = new Set()
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  emit(payload) { for (const fn of this.listeners) { try { fn(payload) } catch {} } }

  #state(sid) {
    const agent = this.acp?.hostServices?.agents?.get?.(sid)
    const state = agent?.status === 'running' ? 'sending' : (this.sessions.get(sid)?.state || 'idle')
    return STATES.has(state) ? state : 'unknown'
  }

  #entry(sid) {
    let entry = this.sessions.get(sid)
    if (!entry) {
      entry = { cursor: 0, hostSeq: 0, acpSeq: null, fleetSeq: 0, digestHash: null, state: 'idle', events: [] }
      this.sessions.set(sid, entry)
    }
    return entry
  }

  #assertHostSession(sid) {
    const id = clean(sid, 160)
    if (!id || id.startsWith('fleet-acp-')) throw hostError('Target is not a native host session', 400, 'not_host_session')
    const agent = this.acp?.hostServices?.agents?.get?.(id)
    if (!agent) throw hostError('Host session is unavailable', 503, 'host_session_unavailable')
    return { id, agent }
  }

  #sync(sid) {
    const e = this.#entry(sid)
    return { cursor: e.cursor || null, hostSeq: e.hostSeq || null, acpSeq: e.acpSeq, fleetSeq: e.fleetSeq || null, state: e.state, digestHash: e.digestHash }
  }

  #rememberReceipt(operationId, receipt) {
    this.receipts.set(operationId, { ...receipt, expiresAt: this.now() + 5 * 60_000 })
    while (this.receipts.size > MAX_RECEIPTS) this.receipts.delete(this.receipts.keys().next().value)
  }

  #replay(operationId, sid) {
    const receipt = this.receipts.get(operationId)
    if (!receipt || receipt.expiresAt <= this.now() || receipt.sessionId !== sid) return null
    const { expiresAt, ...publicReceipt } = receipt
    return publicReceipt
  }

  ingestSessionEvent(session, event) {
    const sid = sessionIdOf(session)
    if (!sid || sid.startsWith('fleet-acp-')) return null
    const e = this.#entry(sid)
    const hostSeq = Number.isFinite(Number(event?.seq)) ? Math.max(e.hostSeq, Number(event.seq) + 1) : e.hostSeq + 1
    e.hostSeq = hostSeq; e.cursor = Math.max(e.cursor, hostSeq); e.fleetSeq += 1
    const state = event?.type === 'turn/end' ? 'idle' : event?.type === 'turn/start' ? 'sending' : this.#state(sid)
    e.state = state
    const active = [...this.pending.entries()].find(([, value]) => value.sessionId === sid)?.[0] || null
    const associatedState = active || event?.type === 'turn/start' || event?.type === 'turn/end' ? state : 'unknown'
    e.state = associatedState
    const payload = { sessionId: sid, ...(active ? { operationId: active } : {}), ...safeEvent(event, e.cursor, associatedState), hostSeq: e.hostSeq, fleetSeq: e.fleetSeq }
    e.events.push(payload); if (e.events.length > MAX_EVENTS) e.events.splice(0, e.events.length - MAX_EVENTS)
    this.emit(payload)
    return payload
  }

  observe(sessionId, { limit = 40 } = {}) {
    const { id } = this.#assertHostSession(sessionId)
    const e = this.#entry(id)
    const n = Math.min(100, Math.max(1, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 40))
    return {
      ok: true,
      sessionId: id,
      state: e.state,
      syncCursor: this.#sync(id),
      binding: this.acp.getBinding?.(id) || null,
      lock: this.lock.getLock({ hostId: this.hostId, sessionId: id }),
      events: e.events.slice(-n),
    }
  }

  getLock(sessionId) {
    const { id } = this.#assertHostSession(sessionId)
    return { ok: true, sessionId: id, lock: this.lock.getLock({ hostId: this.hostId, sessionId: id }), sessionState: this.#state(id), syncCursor: this.#sync(id) }
  }

  release(sessionId, body = {}) {
    const { id } = this.#assertHostSession(sessionId)
    const current = this.lock.getLock({ hostId: this.hostId, sessionId: id })
    if (current && body.operationId && current.operationId !== clean(body.operationId, 160)) throw hostError('Session is locked by another operation', 423, 'session_locked')
    if (body.operationId) this.lock.release({ hostId: this.hostId, sessionId: id, operationId: clean(body.operationId, 160) })
    return this.getLock(id)
  }

  reconcile(sessionId, { cursor = null } = {}) {
    const { id, agent } = this.#assertHostSession(sessionId)
    const n = Number.isFinite(Number(cursor)) ? Number(cursor) : 0
    const e = this.#entry(id)
    if (e.state === 'unknown') e.state = agent.status === 'idle' ? 'idle' : agent.status === 'running' || agent.status === 'working' ? 'sending' : 'unknown'
    return { ok: true, sessionId: id, events: e.events.filter((item) => item.cursor > n), binding: this.acp.getBinding?.(id) || null, lock: this.lock.getLock({ hostId: this.hostId, sessionId: id }), syncCursor: this.#sync(id), state: e.state }
  }

  async send(sessionId, body = {}) {
    const { id, agent } = this.#assertHostSession(sessionId)
    const operationId = clean(body.operationId, 160)
    const text = messageBody(body.text)
    const source = clean(body.source, 32)
    if (!operationId) throw hostError('operationId is required', 400, 'invalid_request')
    if (!text) throw hostError('text is required', 400, 'invalid_request')
    if (!SOURCES.has(source)) throw hostError('source is invalid', 400, 'invalid_request')
    const replay = this.#replay(operationId, id)
    if (replay) throw Object.assign(new Error('Operation already completed'), { statusCode: 409, code: 'operation_replay', receipt: replay, syncCursor: this.#sync(id) })
    const pending = this.pending.get(operationId)
    if (pending?.sessionId === id) return { ...pending.result, deduped: true }
    const current = this.#sync(id)
    if (body.expectedRevision !== undefined && body.expectedRevision !== null && Number(body.expectedRevision) !== Number(current.cursor || 0)) {
      throw Object.assign(new Error('Session revision conflict'), { statusCode: 409, code: 'session_revision_conflict', currentRevision: current.cursor || 0, syncCursor: current, binding: this.acp.getBinding?.(id) || null })
    }
    const acquired = this.lock.acquire({ hostId: this.hostId, sessionId: id, operationId, owner: body.clientId || source, kind: 'prompt' })
    if (!acquired.ok) throw Object.assign(new Error('Session is busy'), new SessionLockConflictError(acquired), { statusCode: acquired.status })
    if (acquired.replayed) throw Object.assign(new Error('Operation already completed'), { statusCode: 409, code: 'operation_replay', receipt: acquired.receipt, syncCursor: current })
    const message = this.createMessage ? this.createMessage(text, source) : { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user', surface: source } }
    try {
      if (body.submit === false) agent.send(message, 'next-turn', false)
      else agent.followup(message)
    } catch (error) {
      this.lock.release({ hostId: this.hostId, sessionId: id, operationId })
      throw error
    }
    const entry = this.#entry(id), state = body.submit === false ? 'queued' : (agent.status === 'idle' ? 'accepted' : 'queued')
    entry.cursor += 1; entry.fleetSeq += 1; entry.state = state
    const result = { ok: true, operationId, sessionId: id, acceptedInputId: message.id, state, binding: this.acp.getBinding?.(id) || { sessionId: id }, syncCursor: this.#sync(id) }
    this.pending.set(operationId, { sessionId: id, result })
    this.emit({ sessionId: id, operationId, cursor: entry.cursor, hostSeq: entry.hostSeq || null, acpSeq: entry.acpSeq, fleetSeq: entry.fleetSeq, eventKind: 'accepted', state, lock: this.lock.getLock({ hostId: this.hostId, sessionId: id }) })
    const settle = Promise.resolve(agent.whenIdle?.()).catch(() => {}).finally(() => {
      this.pending.delete(operationId)
      const receipt = sanitizeReceipt({ ...result, state: 'completed' })
      this.#rememberReceipt(operationId, receipt)
      this.lock.release({ hostId: this.hostId, sessionId: id, operationId })
      const done = this.#entry(id)
      done.cursor += 1; done.fleetSeq += 1; done.state = 'idle'
      this.emit({ sessionId: id, operationId, cursor: done.cursor, hostSeq: done.hostSeq || null, acpSeq: done.acpSeq, fleetSeq: done.fleetSeq, eventKind: 'completed', state: 'completed', receipt, lock: null })
    })
    settle.catch(() => {})
    return result
  }
}
