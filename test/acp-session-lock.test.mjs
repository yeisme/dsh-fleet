/**
 * Backend lane · generic per-host-session exclusive lock manager
 * (`server/acp/session-lock.js`).
 *
 * Covers: single-lease exclusion, sanitized conflict payloads, operationId receipt
 * replay (no double prompt), TTL expiry/recovery, release fencing, acquire/run/release
 * semantics, renewal, host isolation, and prompt/path/token leak checks.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HostSessionLockManager,
  LOCK_CONFLICT_CODES,
  SessionLockConflictError,
  createHostSessionLockManager,
  hostSessionKey,
  redactOwnerLabel,
  sanitizeLock,
  sanitizeReceipt,
} from '../server/acp/session-lock.js'

function makeClock(start = 1_000) {
  let now = start
  return { now: () => now, advance: (ms) => { now += ms }, set: (v) => { now = v } }
}

const SID = 'sess-abc'
const HOST = 'host-a'

test('lock: one exclusive lease per host session, conflicts are sanitized', () => {
  const clock = makeClock()
  const mgr = createHostSessionLockManager({ now: clock.now, ttlMs: 30_000 })
  const owner = '/Users/alice/private/workspace/session-token-abcdef123456'

  const first = mgr.acquire({ hostId: HOST, sessionId: SID, operationId: 'op-a', owner, kind: 'turn' })
  assert.equal(first.ok, true)
  assert.equal(first.replayed, false)
  assert.equal(first.lock.operationId, 'op-a')
  assert.equal(first.lock.kind, 'turn')
  assert.equal(first.lock.expiresAt, clock.now() + 30_000)

  const second = mgr.acquire({ hostId: HOST, sessionId: SID, operationId: 'op-b', owner: 'panel-b' })
  assert.equal(second.ok, false)
  assert.equal(second.code, 'session_busy')
  assert.equal(second.status, LOCK_CONFLICT_CODES.session_busy)
  assert.equal(second.retryAfterMs, 30_000)
  assert.equal(second.retryable, true)
  assert.equal(second.lock.operationId, 'op-a')
  assert.deepEqual(Object.keys(second.lock).sort(), ['acquiredAt', 'expiresAt', 'kind', 'operationId', 'owner'])

  const asText = JSON.stringify({ first, second, display: mgr.getLock({ hostId: HOST, sessionId: SID }) })
  assert.ok(!asText.includes('alice'), 'owner path must not leak')
  assert.ok(!asText.includes('/Users'), 'filesystem path must not leak')
  assert.ok(!asText.includes('abcdef123456'), 'opaque token-like label must be redacted')
  assert.equal(first.lock.owner, redactOwnerLabel(owner))
  assert.equal(mgr.getLock({ hostId: HOST, sessionId: SID }).operationId, 'op-a')

  // Same host+session key derivation stays stable; different host/session never collides.
  assert.equal(hostSessionKey(HOST, SID), `${HOST}::${SID}`)
  assert.equal(mgr.acquire({ hostId: 'host-b', sessionId: SID, operationId: 'op-c' }).ok, true)
  assert.equal(mgr.acquire({ hostId: HOST, sessionId: 'sess-other', operationId: 'op-d' }).ok, true)
  assert.equal(mgr.stats().leases, 3)
  assert.throws(() => mgr.acquire({ hostId: HOST }), (err) => err.status === 400 && err.code === 'invalid_request')
})

test('lock: operationId replay returns the receipt without re-prompting', async () => {
  const clock = makeClock()
  const mgr = createHostSessionLockManager({ now: clock.now })
  let prompts = 0

  const runOnce = () => mgr.run({ hostId: HOST, sessionId: SID, operationId: 'op-replay', owner: 'panel' }, async () => { prompts += 1; return { acceptedInputId: 'in-1' } })

  const first = await runOnce()
  const second = await runOnce()
  const replay = mgr.acquire({ hostId: HOST, sessionId: SID, operationId: 'op-replay' })
  const third = await runOnce()

  assert.equal(prompts, 1, 'operationId must be idempotent')
  assert.equal(first.replayed, false)
  assert.equal(first.receipt.acceptedInputId, 'in-1')
  assert.equal(first.result.acceptedInputId, 'in-1')
  assert.equal(first.receipt.state, 'completed')
  assert.equal(second.replayed, true)
  assert.equal(second.result, undefined)
  assert.equal(replay.replayed, true)
  assert.equal(replay.receipt.operationId, 'op-replay')
  assert.equal(third.replayed, true)
  assert.equal(mgr.getLock({ hostId: HOST, sessionId: SID }), null, 'successful run releases the lease')
})

test('lock: TTL expiry recovers the session and fences the stale owner', () => {
  const clock = makeClock()
  const mgr = new HostSessionLockManager({ now: clock.now, ttlMs: 1_000 })

  const first = mgr.acquire({ hostId: HOST, sessionId: SID, operationId: 'op-stale', owner: 'crashed-host', ttlMs: 100 })
  assert.equal(first.ok, true)
  assert.equal(mgr.isLocked({ hostId: HOST, sessionId: SID }), true)

  clock.advance(101)
  assert.equal(mgr.getLock({ hostId: HOST, sessionId: SID }), null, 'expired leases are invisible')

  const recovered = mgr.acquire({ hostId: HOST, sessionId: SID, operationId: 'op-fresh', owner: 'panel', ttlMs: 100 })
  assert.equal(recovered.ok, true)
  assert.deepEqual(recovered.recovered, { operationId: 'op-stale', expiredAt: first.lock.expiresAt })

  // A stale operation must never release or renew the recovered lease.
  assert.deepEqual(mgr.release({ hostId: HOST, sessionId: SID, operationId: 'op-stale' }), { ok: false, released: false, code: 'lock_not_held', lock: recovered.lock })
  assert.equal(mgr.renew({ hostId: HOST, sessionId: SID, operationId: 'op-stale' }).ok, false)
  assert.equal(mgr.getLock({ hostId: HOST, sessionId: SID }).operationId, 'op-fresh')

  clock.advance(60)
  assert.equal(mgr.renew({ hostId: HOST, sessionId: SID, operationId: 'op-fresh', ttlMs: 200 }).ok, true)
  clock.advance(100)
  assert.equal(mgr.getLock({ hostId: HOST, sessionId: SID }).operationId, 'op-fresh', 'renew extends the TTL')
  clock.advance(101)
  assert.equal(mgr.getLock({ hostId: HOST, sessionId: SID }), null)
})

test('lock: release is ownership-fenced and idempotent', () => {
  const clock = makeClock()
  const mgr = createHostSessionLockManager({ now: clock.now })
  mgr.acquire({ hostId: HOST, sessionId: SID, operationId: 'op-owner' })

  assert.equal(mgr.release({ hostId: HOST, sessionId: SID, operationId: 'op-other' }).released, false)
  assert.equal(mgr.getLock({ hostId: HOST, sessionId: SID }).operationId, 'op-owner')

  assert.deepEqual(mgr.release({ hostId: HOST, sessionId: SID, operationId: 'op-owner' }), { ok: true, released: true, lock: null })
  assert.equal(mgr.getLock({ hostId: HOST, sessionId: SID }), null)
  assert.deepEqual(mgr.release({ hostId: HOST, sessionId: SID, operationId: 'op-owner' }), { ok: true, released: false, code: 'lock_not_held', lock: null })
  assert.equal(mgr.acquire({ hostId: HOST, sessionId: SID, operationId: 'op-next' }).ok, true)
})

test('lock: run() surfaces conflicts, releases on failure, and retries safely', async () => {
  const clock = makeClock()
  const mgr = createHostSessionLockManager({ now: clock.now })
  mgr.acquire({ hostId: HOST, sessionId: SID, operationId: 'op-held', owner: '/Users/bob/secret/project' })

  await assert.rejects(
    mgr.run({ hostId: HOST, sessionId: SID, operationId: 'op-blocked' }, async () => 'never'),
    (err) => err instanceof SessionLockConflictError
      && err.status === 409
      && err.code === 'session_busy'
      && err.lock.operationId === 'op-held'
      && !JSON.stringify(err.toJSON()).includes('bob'),
  )
  assert.equal(mgr.getLock({ hostId: HOST, sessionId: SID }).operationId, 'op-held', 'conflict must not mutate the lease')

  mgr.release({ hostId: HOST, sessionId: SID, operationId: 'op-held' })

  let attempts = 0
  await assert.rejects(
    mgr.run({ hostId: HOST, sessionId: SID, operationId: 'op-flaky' }, async () => { attempts += 1; throw new Error('host exploded') }),
    /host exploded/,
  )
  assert.equal(mgr.getLock({ hostId: HOST, sessionId: SID }), null, 'failure releases the lease')
  assert.equal(mgr.stats().receipts, 0, 'failures are not receipted and stay retryable')

  const retried = await mgr.run({ hostId: HOST, sessionId: SID, operationId: 'op-flaky' }, async () => { attempts += 1; return 'ok' })
  assert.equal(retried.ok, true)
  assert.equal(attempts, 2)
  assert.equal(retried.receipt.operationId, 'op-flaky')

  // Concurrent calls with the same operationId share one execution.
  let executions = 0
  let releaseGate
  const gate = new Promise((resolve) => { releaseGate = resolve })
  const makeTask = () => mgr.run({ hostId: HOST, sessionId: SID, operationId: 'op-shared' }, async () => { executions += 1; await gate; return 'shared' })
  const a = makeTask()
  const b = makeTask()
  releaseGate()
  const [ra, rb] = await Promise.all([a, b])
  assert.equal(executions, 1)
  assert.equal(ra.receipt.operationId, 'op-shared')
  assert.equal(rb.receipt.acceptedInputId, undefined)
})

test('lock: receipts and lock payloads never carry prompts, paths, tokens, or commands', async () => {
  const clock = makeClock()
  const mgr = createHostSessionLockManager({ now: clock.now })

  const lock = mgr.acquire({
    hostId: HOST, sessionId: SID, operationId: 'op-secret',
    owner: 'cwd=/Users/carol/private/repo token=sk-fake-0000',
    kind: 'turn', prompt: 'delete production database', token: 'sk-fake-0000', cwd: '/Users/carol/private/repo',
  }).lock

  const hostile = {
    prompt: 'rm -rf /Users/carol/private/repo',
    text: 'raw prompt body',
    token: 'sk-fake-0000',
    apiKey: 'sk-fake-0000',
    cwd: '/Users/carol/private/repo',
    command: 'git push --force',
    acceptedInputId: 'in-42',
    digestHash: 'abc123',
  }
  assert.deepEqual(sanitizeReceipt(hostile), { acceptedInputId: 'in-42', digestHash: 'abc123' })
  mgr.release({ hostId: HOST, sessionId: SID, operationId: 'op-secret' })

  const done = await mgr.run({
    hostId: HOST, sessionId: SID, operationId: 'op-secret-2', owner: '/Users/carol/private/repo',
    receipt: hostile,
  }, async () => 'ok')

  for (const surface of [lock, done.receipt, mgr.acquire({ hostId: HOST, sessionId: SID, operationId: 'op-secret-2' }).receipt]) {
    const text = JSON.stringify(surface)
    for (const forbidden of ['prompt', 'rm -rf', '/Users', 'carol', 'sk-live', 'apiKey', 'cwd', 'git push', 'raw prompt body']) {
      assert.ok(!text.includes(forbidden), `leaked "${forbidden}" in ${text}`)
    }
  }
  assert.equal(done.receipt.acceptedInputId, 'in-42')
  assert.equal(done.receipt.digestHash, 'abc123')
  assert.deepEqual(sanitizeLock(null), null)
  assert.equal(redactOwnerLabel('/Users/carol/private/repo'), '[path]')
})

test('lock: receipt TTL, bounded cache, and clear()', async () => {
  const clock = makeClock()
  const mgr = createHostSessionLockManager({ now: clock.now, receiptTtlMs: 100, maxReceipts: 2 })
  let runs = 0
  const run = (operationId) => mgr.run({ hostId: HOST, sessionId: SID, operationId }, async () => { runs += 1 })

  await run('op-1')
  await run('op-2')
  await run('op-3')
  assert.equal(mgr.stats().receipts, 2, 'receipt cache is bounded')

  await run('op-3')
  assert.equal(runs, 3, 'fresh receipt replays')

  clock.advance(101)
  await run('op-3')
  assert.equal(runs, 4, 'expired receipt allows a safe retry')

  mgr.clear()
  assert.deepEqual(mgr.stats(), { leases: 0, receipts: 0, inflight: 0 })
  assert.equal(mgr.getLock({ hostId: HOST, sessionId: SID }), null)
})
