/**
 * Generic per-host-session exclusive lock manager for ACP turns.
 * One TTL lease per `${hostId}::${sessionId}`: crashed hosts self-recover, and every
 * mutation is keyed by an idempotent `operationId` whose receipt is replayed instead
 * of re-prompting the host. Lock/conflict payloads are display-safe by construction
 * ({ owner, operationId, kind, acquiredAt, expiresAt }, owner labels redacted);
 * prompts, cwd, commands and credentials are never stored in or returned from receipts.
 */
import { randomUUID } from 'node:crypto'

export const LOCK_CONFLICT_CODES = Object.freeze({ session_busy: 409, operation_replay: 409, session_locked: 423 })

const DEFAULT_TTL_MS = 30_000
const DEFAULT_RECEIPT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_RECEIPTS = 200
const OWNER_MAX_LEN = 48
const STRING_MAX_LEN = 128
const FORBIDDEN_KEY = /prompt|text|content|token|secret|password|passwd|api[-_]?key|credential|cwd|path|command|args|env/i
const REDACTED = '[redacted]'

const isFiniteInt = (v) => Number.isFinite(Number(v)) && Number(v) >= 0

/** Display-only owner label: strips paths and long opaque ids, caps length. */
export function redactOwnerLabel(label) {
  return String(label ?? '')
    .replace(/(?:[A-Za-z]:)?(?:\/[\w.@+-]+){2,}\/?/g, '[path]')
    .replace(/[A-Za-z0-9_-]{12,}/g, REDACTED)
    .replace(/\b(?:prompt|text|content|token|secret|password|passwd|api[-_]?key|credential|cwd|command|args|env)\s*[:=]\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, OWNER_MAX_LEN)
}

function cleanString(value, max = STRING_MAX_LEN) {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max)
}

/** Whitelisted, display-only lease projection. Never spread the internal lease. */
export function sanitizeLock(lease) {
  if (!lease || typeof lease !== 'object') return null
  const str = (v, max) => (typeof v === 'string' && v ? cleanString(v, max) : null)
  return {
    owner: redactOwnerLabel(lease.owner ?? ''),
    operationId: str(lease.operationId),
    kind: str(lease.kind, 32),
    acquiredAt: isFiniteInt(lease.acquiredAt) ? Math.floor(Number(lease.acquiredAt)) : null,
    expiresAt: isFiniteInt(lease.expiresAt) ? Math.floor(Number(lease.expiresAt)) : null,
  }
}

const RECEIPT_KEYS = Object.freeze(['operationId', 'hostId', 'sessionId', 'kind', 'state', 'acquiredAt',
  'completedAt', 'releasedAt', 'durationMs', 'ok', 'code', 'acceptedInputId', 'digestHash'])

/** Receipts are primitive-only and key-filtered, so prompts/paths/tokens cannot ride along. */
export function sanitizeReceipt(input) {
  const out = {}
  if (!input || typeof input !== 'object') return out
  for (const key of RECEIPT_KEYS) {
    const value = input[key]
    if (!Object.hasOwn(input, key) || value === null || value === undefined) continue
    if (typeof value === 'number') { if (Number.isFinite(value)) out[key] = value }
    else if (typeof value === 'boolean') out[key] = value
    else if (typeof value === 'string' && value.trim()) out[key] = cleanString(value)
  }
  for (const key of Object.keys(input)) if (FORBIDDEN_KEY.test(key)) delete out[key]
  return out
}

export function hostSessionKey(hostId, sessionId) {
  return `${hostId || 'local'}::${sessionId}`
}

export class SessionLockConflictError extends Error {
  constructor(payload) {
    super(payload?.code === 'session_locked' ? 'Session is locked' : 'Session is busy')
    Object.assign(this, {
      name: 'SessionLockConflictError', status: payload?.status ?? LOCK_CONFLICT_CODES.session_busy,
      code: payload?.code ?? 'session_busy', conflict: payload?.code ?? 'session_busy',
      sessionId: payload?.sessionId ?? null, hostId: payload?.hostId ?? null,
      operationId: payload?.operationId ?? null, retryAfterMs: payload?.retryAfterMs ?? null,
      retryable: payload?.retryable !== false, lock: payload?.lock ?? null,
    })
  }

  /** Directly serializable as an HTTP 409/423 body. */
  toJSON() {
    return {
      ok: false, code: this.code, conflict: this.conflict, status: this.status,
      hostId: this.hostId, sessionId: this.sessionId, operationId: this.operationId,
      retryAfterMs: this.retryAfterMs, retryable: this.retryable, lock: this.lock,
    }
  }
}

export class HostSessionLockManager {
  #leases = new Map()
  #receipts = new Map()
  #inflight = new Map()
  #now
  #ttlMs
  #receiptTtlMs
  #maxReceipts

  constructor({ ttlMs = DEFAULT_TTL_MS, receiptTtlMs = DEFAULT_RECEIPT_TTL_MS, maxReceipts = DEFAULT_MAX_RECEIPTS, now = Date.now } = {}) {
    const int = (v, d) => Math.max(1, Math.floor(Number(v) || d))
    this.#ttlMs = int(ttlMs, DEFAULT_TTL_MS)
    this.#receiptTtlMs = int(receiptTtlMs, DEFAULT_RECEIPT_TTL_MS)
    this.#maxReceipts = int(maxReceipts, DEFAULT_MAX_RECEIPTS)
    this.#now = typeof now === 'function' ? now : Date.now
  }

  get ttlMs() { return this.#ttlMs }
  get receiptTtlMs() { return this.#receiptTtlMs }

  #ttl(ttlMs) { return Math.max(1, Math.floor(Number(ttlMs) || this.#ttlMs)) }

  #key(hostId, sessionId) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw Object.assign(new TypeError('Missing sessionId'), { status: 400, code: 'invalid_request' })
    }
    return hostSessionKey(cleanString(hostId, 64) || 'local', cleanString(sessionId, 128))
  }

  #activeLease(key, now = this.#now()) {
    const lease = this.#leases.get(key)
    if (!lease) return null
    if (lease.expiresAt > now) return lease
    this.#leases.delete(key)
    return null
  }

  #readReceipt(operationId, now = this.#now()) {
    if (!operationId) return null
    const record = this.#receipts.get(operationId)
    if (!record) return null
    if (record.expiresAt <= now) { this.#receipts.delete(operationId); return null }
    return record
  }

  #writeReceipt(operationId, key, hostId, sessionId, receipt) {
    const now = this.#now()
    this.#receipts.set(operationId, {
      operationId, key, hostId, sessionId,
      receipt: { ...receipt, operationId, hostId, sessionId },
      createdAt: now, expiresAt: now + this.#receiptTtlMs,
    })
    while (this.#receipts.size > this.#maxReceipts) this.#receipts.delete(this.#receipts.keys().next().value)
    this.#sweepReceipts(now)
  }

  #sweepReceipts(now) { for (const [id, record] of this.#receipts) if (record.expiresAt <= now) this.#receipts.delete(id) }

  /** Drop expired leases/receipts. Read paths already treat expired entries as absent. */
  sweep() {
    const now = this.#now()
    for (const [key, lease] of this.#leases) if (lease.expiresAt <= now) this.#leases.delete(key)
    this.#sweepReceipts(now)
  }

  /** Read-only lock truth for `GET /acp/sessions/:id/lock`: sanitized lock or null. */
  getLock({ hostId, sessionId } = {}) {
    const lease = this.#leases.get(this.#key(hostId, sessionId))
    return lease && lease.expiresAt > this.#now() ? sanitizeLock(lease) : null
  }

  isLocked({ hostId, sessionId } = {}) {
    const lease = this.#leases.get(this.#key(hostId, sessionId))
    return !!lease && lease.expiresAt > this.#now()
  }
  /**
   * Acquire the session lease. Replaying a known `operationId` returns its receipt
   * (or the live lease) without touching state; a live lease held by another
   * operation yields a sanitized conflict instead of throwing.
   */
  acquire({ hostId = 'local', sessionId, operationId, owner = '', kind = 'turn', ttlMs } = {}) {
    const key = this.#key(hostId, sessionId)
    const opId = operationId ? cleanString(operationId, 128) : `lock-${randomUUID()}`
    const now = this.#now()

    const record = this.#readReceipt(opId, now)
    if (record && record.key === key) {
      return { ok: true, replayed: true, operationId: opId, hostId: record.hostId, sessionId: record.sessionId, lock: null, receipt: record.receipt }
    }

    let recovered = null
    const stale = this.#leases.get(key)
    if (stale && stale.expiresAt <= now) {
      this.#leases.delete(key)
      recovered = { operationId: stale.operationId, expiredAt: stale.expiresAt }
    }

    const current = this.#activeLease(key, now)
    if (current) {
      if (current.operationId === opId) {
        return { ok: true, replayed: true, operationId: opId, hostId: current.hostId, sessionId: current.sessionId, lock: sanitizeLock(current), receipt: null }
      }
      return this.#conflict(current, opId, now)
    }

    const lease = {
      key, hostId: cleanString(hostId, 64) || 'local', sessionId: cleanString(sessionId, 128),
      operationId: opId, owner: cleanString(owner, 200), kind: cleanString(kind, 32) || 'turn',
      acquiredAt: now, expiresAt: now + this.#ttl(ttlMs),
    }
    this.#leases.set(key, lease)
    return { ok: true, replayed: false, recovered, operationId: opId, hostId: lease.hostId, sessionId: lease.sessionId, lock: sanitizeLock(lease), receipt: null }
  }

  #conflict(lease, operationId, now) {
    return { ok: false, code: 'session_busy', conflict: 'session_busy', status: LOCK_CONFLICT_CODES.session_busy,
      operationId, hostId: lease.hostId, sessionId: lease.sessionId,
      retryAfterMs: Math.max(0, lease.expiresAt - now), retryable: true, lock: sanitizeLock(lease), receipt: null }
  }

  /** Extend the current operation's lease; stale/foreign operations cannot renew. */
  renew({ hostId, sessionId, operationId, ttlMs } = {}) {
    const key = this.#key(hostId, sessionId)
    const now = this.#now()
    const lease = this.#activeLease(key, now)
    if (!lease || !operationId || lease.operationId !== cleanString(operationId, 128)) return { ok: false, code: 'lock_not_held', lock: lease ? sanitizeLock(lease) : null }
    lease.expiresAt = now + this.#ttl(ttlMs)
    return { ok: true, lock: sanitizeLock(lease) }
  }

  /** Release only if `operationId` still owns the lease (fencing against stolen TTLs). */
  release({ hostId, sessionId, operationId } = {}) {
    const key = this.#key(hostId, sessionId)
    const now = this.#now()
    const lease = this.#activeLease(key, now)
    if (!lease) return { ok: true, released: false, code: 'lock_not_held', lock: null }
    if (!operationId || lease.operationId !== cleanString(operationId, 128)) {
      return { ok: false, released: false, code: 'lock_not_held', lock: sanitizeLock(lease) }
    }
    this.#leases.delete(key)
    const receipt = this.#readReceipt(lease.operationId, now)
    if (receipt) receipt.receipt = sanitizeReceipt({ ...receipt.receipt, releasedAt: now })
    return { ok: true, released: true, lock: null }
  }

  /**
   * Acquire → execute → release in one call. Replayed operations never run `fn`
   * again; failures release the lease and record no receipt, so a retry is safe.
   * Concurrent calls with the same operationId share one in-flight promise.
   */
  async run({ hostId = 'local', sessionId, operationId, owner = '', kind = 'turn', ttlMs, receipt } = {}, fn) {
    if (typeof fn !== 'function') throw new TypeError('run() requires a function')
    const opId = operationId ? cleanString(operationId, 128) : `lock-${randomUUID()}`
    const key = this.#key(hostId, sessionId)

    const record = this.#readReceipt(opId)
    if (record && record.key === key) {
      return { ok: true, replayed: true, operationId: opId, hostId: record.hostId, sessionId: record.sessionId, lock: null, receipt: record.receipt }
    }
    const inflight = this.#inflight.get(opId)
    if (inflight) return inflight

    const task = (async () => {
      const acquired = this.acquire({ hostId, sessionId, operationId: opId, owner, kind, ttlMs })
      if (!acquired.ok) throw new SessionLockConflictError(acquired)
      if (acquired.replayed) return { ...acquired, replayed: true }

      const startedAt = this.#now()
      let result
      try {
        result = await fn({ operationId: opId, hostId: acquired.hostId, sessionId: acquired.sessionId, lock: acquired.lock, renew: (o = {}) => this.renew({ hostId, sessionId, operationId: opId, ...o }) })
      } catch (err) {
        this.release({ hostId, sessionId, operationId: opId })
        throw err
      }

      const completedAt = this.#now()
      const safe = sanitizeReceipt({ ...sanitizeReceipt(result), ...(receipt || {}), operationId: opId, hostId: acquired.hostId, sessionId: acquired.sessionId, kind, state: 'completed', acquiredAt: startedAt, completedAt, durationMs: completedAt - startedAt, ok: true })
      this.#writeReceipt(opId, key, acquired.hostId, acquired.sessionId, safe)
      this.release({ hostId, sessionId, operationId: opId })
      return { ok: true, replayed: false, operationId: opId, hostId: acquired.hostId, sessionId: acquired.sessionId, lock: null, receipt: { ...safe }, result }
    })().finally(() => this.#inflight.delete(opId))

    this.#inflight.set(opId, task)
    return task
  }

  /** Test/ops hook: drop every lease and receipt. */
  clear() { this.#leases.clear(); this.#receipts.clear(); this.#inflight.clear() }

  stats() { return { leases: this.#leases.size, receipts: this.#receipts.size, inflight: this.#inflight.size } }
}

export function createHostSessionLockManager(options) { return new HostSessionLockManager(options) }
