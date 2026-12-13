/**
 * FRONTEND lane · frozen ACP session contract surfaces (`client/sdk.js`, `client/store.js`).
 *
 * Covers: message send (accepted/queued/locked/retry), operationId dedupe & replay, cursor-based
 * SSE dedupe, reconcile after reconnect, lock display and draft preservation. No browser required —
 * the store is bundled with bun and executed against a react seed, the SDK runs on a fetch stub.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { SESSION_CONFLICT_CODES, createFleetClient, createOperationId, normalizeSessionConflict, normalizeSyncCursor, redactOwnerLabel } from '../client/sdk.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function loadClientModule(relPath, extraGlobals = {}) {
  const entry = path.join(ROOT, relPath)
  const code = execFileSync(
    'bun',
    [
      '-e',
      `const r = await Bun.build({
        entrypoints: [${JSON.stringify(entry)}],
        target: 'browser',
        format: 'cjs',
        jsx: { runtime: 'automatic', development: false },
        external: ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
        loader: { '.css': 'text' },
      });
      if (!r.success) throw new Error(r.logs.map((l) => l.message || String(l)).join('\\n'));
      process.stdout.write(await r.outputs[0].text());`,
    ],
    { cwd: ROOT, encoding: 'utf8' },
  )
  const seeds = {
    react: {
      useState: (v) => [v, () => {}],
      useEffect: () => {},
      useMemo: (fn) => fn(),
      useSyncExternalStore: (_sub, get) => get(),
      Component: class {},
    },
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' },
    'react-dom': { createPortal: (node) => node },
    '@deepseek-ai/dsh-client-ui-primitives': { MarkdownText: () => null },
  }
  const mod = { exports: {} }
  const ctx = {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id in seeds) return seeds[id]
      throw new Error(`unexpected require: ${id}`)
    },
    console, Date, Math, Number, String, Array, Object, Map, Set, RegExp, Error, Promise, URL, Blob, setTimeout, clearTimeout,
    ...extraGlobals,
  }
  ctx.globalThis = ctx
  vm.runInNewContext(code, ctx, { filename: path.basename(relPath) + '.cjs' })
  return mod.exports
}

const { createFleetStore, SESSION_OP_STATES, SESSION_OP_PENDING } = loadClientModule('client/store.js', {
  localStorage: undefined,
  document: { documentElement: { lang: 'en' } },
  navigator: { language: 'en-US' },
})

const SID = 'host-1'

/** Minimal SDK double: records every call so dedupe is provable. */
function mockSdk(handlers = {}) {
  const calls = { sendSessionMessage: [], reconcileSession: [], connectStream: 0 }
  const sdk = {
    clientId: 'fleet-client-0123456789abcdef',
    calls,
    sendSessionMessage: async (id, body) => { calls.sendSessionMessage.push({ id, body }); return handlers.sendSessionMessage ? handlers.sendSessionMessage(id, body) : { ok: true, operationId: body.operationId, sessionId: id, state: 'accepted', acceptedInputId: 'in-1', syncCursor: { hostSeq: 4 } } },
    reconcileSession: async (id, body) => { calls.reconcileSession.push({ id, body }); return handlers.reconcileSession ? handlers.reconcileSession(id, body) : { ok: true, events: [], syncCursor: { hostSeq: 9 } } },
    connectStream: (h) => { calls.connectStream += 1; calls.handlers = h; return () => {} },
    getAcpPresets: async () => ({ presets: [] }),
    getAcpBindings: async () => ({ bindings: [] }),
    getHerdrState: async () => ({ agents: [] }),
    getRuns: async () => ({ runs: [] }),
    getDoctor: async () => ({}),
    getLicense: async () => ({}),
    setWatch: async () => ({ frame: null }),
  }
  return sdk
}

const httpError = (status, data) => Object.assign(new Error(data?.error || `HTTP ${status}`), { status, ...data })

/* ------------------------------------------------------------------ sdk ---- */

test('sdk: frozen session endpoints use canonical paths and pass the operation body through', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null })
    return { ok: true, status: 200, json: async () => ({ ok: true, operationId: 'op-1', state: 'accepted' }) }
  }
  const client = createFleetClient({ baseUrl: '/plugin/fleet/', fetchImpl })
  const op = createOperationId()
  assert.match(op, /^op-[\w-]+$/, 'operationId must be namespaced so it is never confused with a session id')

  await client.sendSessionMessage('host/1', { operationId: op, clientId: 'c1', text: 'hi', source: 'fleet-chat', submit: true })
  await client.getSessionLock('host/1')
  await client.releaseSessionLock('host/1', op)
  await client.reconcileSession('host/1', { cursor: 7, clientId: 'c1' })

  assert.deepEqual(seen.map((s) => `${s.method || 'GET'} ${s.url}`), [
    'POST /plugin/fleet/acp/sessions/host%2F1/messages',
    'GET /plugin/fleet/acp/sessions/host%2F1/lock',
    'POST /plugin/fleet/acp/sessions/host%2F1/lock',
    'POST /plugin/fleet/acp/sessions/host%2F1/reconcile',
  ])
  assert.equal(seen[0].body.operationId, op)
  assert.equal(seen[0].body.source, 'fleet-chat')
  assert.deepEqual(seen[2].body, { action: 'release', operationId: op })
  assert.equal(seen[3].body.cursor, 7)
})

test('sdk: conflict vocabulary is the only client branch, and lock/receipt payloads are attached', async () => {
  assert.deepEqual(Object.keys(SESSION_CONFLICT_CODES).sort(), ['operation_replay', 'session_busy', 'session_locked', 'session_revision_conflict'])

  const cases = [
    [409, 'session_busy', 'session_busy'],
    [409, 'operation_replay', 'operation_replay'],
    [409, 'session_revision_conflict', 'session_revision_conflict'],
    [423, 'session_locked', 'session_locked'],
  ]
  for (const [status, code, expected] of cases) {
    const client = createFleetClient({ fetchImpl: async () => ({ ok: false, status, json: async () => ({ ok: false, code, lock: { owner: '/Users/secret/proj op-0123456789abcdef' }, retryAfterMs: 1200, syncCursor: { hostSeq: 3 } }) }) })
    await assert.rejects(client.sendSessionMessage(SID, { operationId: 'op-x', text: 'hi' }), (e) => {
      const c = normalizeSessionConflict(e)
      assert.equal(c.conflict, expected)
      assert.equal(c.retryAfterMs, 1200)
      assert.equal(c.syncCursor.cursor, 3)
      assert.equal(c.retryable, expected !== 'operation_replay')
      assert.equal(/secret|0123456789abcdef/.test(c.lock.owner), false, 'owner label must be redacted')
      return true
    })
  }

  const unknown = normalizeSessionConflict(new Error('socket hang up'))
  assert.equal(unknown.conflict, null)
  assert.equal(unknown.retryable, true)
  assert.equal(redactOwnerLabel('fleet-client-0123456789abcdef'), '[redacted]')
  assert.equal(redactOwnerLabel('/Users/secret/repo'), '[path]')
  assert.equal(redactOwnerLabel('~/repos/app'), '~[path]')
  assert.equal(redactOwnerLabel('pane-3'), 'pane-3')
})

test('sdk: normalizeSyncCursor derives a monotonic cursor and never invents one', () => {
  assert.deepEqual(normalizeSyncCursor({ hostSeq: 2, acpSeq: 5, fleetSeq: 1, state: 'live', digestHash: 'abc' }), { cursor: 5, hostSeq: 2, acpSeq: 5, fleetSeq: 1, state: 'live', digestHash: 'abc' })
  assert.equal(normalizeSyncCursor({ cursor: 11, hostSeq: 2 }).cursor, 11)
  assert.deepEqual(normalizeSyncCursor({}), { cursor: null, hostSeq: null, acpSeq: null, fleetSeq: null, state: null, digestHash: null })
  assert.equal(normalizeSyncCursor(null).cursor, null)
  assert.equal(normalizeSyncCursor({ cursor: 'junk' }).cursor, null)
})

/* ---------------------------------------------------------------- store ---- */

test('store: session primitive surface is exported and starts empty', () => {
  assert.deepEqual([...SESSION_OP_STATES].includes('completed'), true)
  assert.deepEqual([...SESSION_OP_PENDING].includes('resetting'), true)
  const store = createFleetStore(mockSdk())
  const snap = store.getSnapshot()
  for (const k of ['sessionOps', 'sessionLocks', 'syncCursors', 'sessionDrafts']) assert.equal(snap[k] instanceof Map, true, `${k} must be a Map`)
  assert.equal(snap.sessionOps.size, 0)
  assert.equal(store.getSessionOperation(undefined), null)
  assert.equal(store.getSessionLock(SID), null)
  assert.equal(store.getSessionDraft(SID), '')
})

test('store: Herdr transport errors are redacted before status and toast surfaces', async () => {
  const sdk = mockSdk()
  sdk.getHerdrState = async () => { throw new Error('SSH /Users/secret/repo token=wire-secret https://user:pw@example.test/run') }
  sdk.actHerdr = async () => { throw new Error('command failed /Users/secret/repo token=wire-secret') }
  const store = createFleetStore(sdk)

  await store.refreshHerdr()
  assert.equal(store.getSnapshot().herdrError.includes('wire-secret'), false)
  assert.equal(store.getSnapshot().herdrError.includes('/Users/'), false)
  store.start()
  sdk.calls.handlers.onHerdrState({ error: 'snapshot /Users/secret/repo token=wire-secret', agents: [] })
  assert.equal(store.getSnapshot().herdrError.includes('wire-secret'), false)
  await assert.rejects(store.actAgent('local:p1', { kind: 'prompt', text: 'hello' }))
  store.toast('raw /Users/secret/repo token=wire-secret', 'info')
  const toast = store.getSnapshot().toasts.at(-1)?.msg || ''
  assert.equal(toast.includes('wire-secret'), false)
  assert.equal(toast.includes('/Users/'), false)
})

test('store: send success records the operation, advances the cursor and clears the draft only after accept', async () => {
  const sdk = mockSdk()
  const store = createFleetStore(sdk)
  store.setSessionDraft(SID, 'unfinished thought')
  let notified = 0
  const off = store.subscribe(() => { notified += 1 })

  const res = await store.sendSessionMessage(SID, { text: '  hello acp  ', source: 'fleet-chat' })
  off()

  assert.equal(res.ok, true)
  assert.equal(res.state, 'accepted')
  assert.equal(sdk.calls.sendSessionMessage.length, 1)
  assert.deepEqual(sdk.calls.sendSessionMessage[0].body.text, 'hello acp', 'text is trimmed once, never re-sent')
  assert.equal(sdk.calls.sendSessionMessage[0].body.source, 'fleet-chat')
  assert.equal(sdk.calls.sendSessionMessage[0].body.clientId, sdk.clientId)
  assert.equal(store.getSessionOperation(res.operationId).state, 'accepted')
  assert.equal(store.getSessionOperation(res.operationId).attempts, 1)
  assert.equal(store.getSessionSync(SID).cursor, 4)
  assert.equal(store.getSessionDraft(SID), '', 'accepted operation consumes the draft')
  assert.ok(notified > 0)

  await assert.rejects(store.sendSessionMessage('', { text: 'x' }), /missing sessionId/)
  await assert.rejects(store.sendSessionMessage(SID, { text: '   ' }), /missing text/)
})

test('store: duplicate operationId replays the receipt without a second prompt', async () => {
  const sdk = mockSdk({ sendSessionMessage: async (id, body) => ({ ok: true, operationId: body.operationId, sessionId: id, state: 'completed', acceptedInputId: 'in-9', syncCursor: { hostSeq: 2 } }) })
  const store = createFleetStore(sdk)
  const operationId = 'op-replay'

  const first = await store.sendSessionMessage(SID, { operationId, text: 'run tests' })
  const second = await store.sendSessionMessage(SID, { operationId, text: 'run tests' })
  const third = await store.retrySessionOperation(operationId)

  assert.equal(sdk.calls.sendSessionMessage.length, 1, 'operationId must be idempotent across retries')
  assert.equal(first.state, 'completed')
  assert.equal(second.replayed, true)
  assert.equal(second.acceptedInputId, 'in-9')
  assert.equal(third.replayed, true)
})

test('store: concurrent duplicate send shares the in-flight promise (no double prompt)', async () => {
  let release
  const gate = new Promise((r) => { release = r })
  const sdk = mockSdk({ sendSessionMessage: async (id, body) => { await gate; return { ok: true, operationId: body.operationId, sessionId: id, state: 'accepted' } } })
  const store = createFleetStore(sdk)

  const a = store.sendSessionMessage(SID, { operationId: 'op-inflight', text: 'go' })
  const b = store.sendSessionMessage(SID, { operationId: 'op-inflight', text: 'go' })
  assert.equal(a, b, 'same operationId must return the same promise while in flight')
  release()
  const [ra, rb] = await Promise.all([a, b])
  assert.equal(sdk.calls.sendSessionMessage.length, 1)
  assert.deepEqual(ra, rb)
})

test('store: 409 session_busy queues the operation, keeps the draft and exposes the lock', async () => {
  const sdk = mockSdk({ sendSessionMessage: () => { throw httpError(409, { code: 'session_busy', retryAfterMs: 900, currentOperationId: 'op-other', lock: { owner: 'fleet-client-0123456789abcdef', operationId: 'op-other', kind: 'prompt', expiresAt: 1234 } }) } })
  const store = createFleetStore(sdk)
  store.setSessionDraft(SID, 'draft text')

  const res = await store.sendSessionMessage(SID, { text: 'draft text' })

  assert.equal(res.ok, false)
  assert.equal(res.conflict, 'session_busy')
  assert.equal(res.state, 'queued')
  assert.equal(res.retryAfterMs, 900)
  assert.equal(store.getSessionOperation(res.operationId).state, 'queued')
  assert.equal(store.getSessionLock(SID).kind, 'prompt')
  assert.equal(/0123456789abcdef/.test(store.getSessionLock(SID).owner), false, 'lock owner is redacted in the store too')
  assert.equal(store.getSessionDraft(SID), 'draft text', 'queued operation must preserve the composer draft')

  const dedup = await store.sendSessionMessage(SID, { operationId: res.operationId, text: 'draft text' })
  assert.equal(dedup.deduped, true)
  assert.equal(sdk.calls.sendSessionMessage.length, 1, 'a queued operation is not re-sent')
})

test('store: retry explicitly re-attempts a queued operation with the same operationId', async () => {
  let n = 0
  const sdk = mockSdk({ sendSessionMessage: (id, body) => {
    n++
    if (n === 1) throw httpError(409, { code: 'session_busy', lock: { operationId: 'other', kind: 'prompt' } })
    return { ok: true, operationId: body.operationId, sessionId: id, state: 'accepted' }
  } })
  const store = createFleetStore(sdk)
  const first = await store.sendSessionMessage(SID, { operationId: 'op-queued', text: 'retry this' })
  assert.equal(first.state, 'queued')
  const second = await store.retrySessionOperation(first.operationId)
  assert.equal(second.state, 'accepted')
  assert.equal(sdk.calls.sendSessionMessage.length, 2)
  assert.equal(sdk.calls.sendSessionMessage[1].body.operationId, first.operationId)
})

test('engine recovery contract accepts sanitized locks without an operationId', () => {
  const source = fs.readFileSync(path.join(ROOT, 'client/engine-bar.jsx'), 'utf8')
  assert.match(source, /lock && \(!lock\.operationId \|\| lock\.operationId !== op\?\.operationId\)/)
})

test('store: 423 session_locked and 409 revision conflict never leak text and stay retryable', async () => {
  const locked = mockSdk({ sendSessionMessage: () => { throw httpError(423, { code: 'session_locked', retryAfterMs: 3000, lock: { owner: '/Users/secret/repo', kind: 'switch-engine', expiresAt: 9 } }) } })
  const store = createFleetStore(locked)
  store.setSessionDraft(SID, 'secret prompt text')
  const res = await store.sendSessionMessage(SID, { text: 'secret prompt text' })

  assert.equal(res.conflict, 'session_locked')
  assert.equal(res.retryable, true)
  assert.equal(JSON.stringify(res).includes('secret prompt text'), false, 'conflict payloads must not echo the prompt')
  assert.equal(JSON.stringify(res).includes('/Users/secret'), false, 'conflict payloads must not echo paths')
  assert.equal(store.getSessionDraft(SID), 'secret prompt text')

  const conflict = mockSdk({ sendSessionMessage: () => { throw httpError(409, { code: 'session_revision_conflict', syncCursor: { hostSeq: 42 } }) } })
  const store2 = createFleetStore(conflict)
  const r2 = await store2.sendSessionMessage(SID, { text: 'x', expectedRevision: 3 })
  assert.equal(r2.conflict, 'session_revision_conflict')
  assert.equal(store2.getSessionSync(SID).state, 'unknown')
  assert.equal(store2.getSessionSync(SID).cursor, 42)
  assert.equal(conflict.calls.sendSessionMessage[0].body.expectedRevision, 3)
})

test('store: network failure is retryable with the same operationId', async () => {
  let n = 0
  const sdk = mockSdk({ sendSessionMessage: (id, body) => { n += 1; if (n === 1) throw new Error('socket hang up'); return { ok: true, operationId: body.operationId, sessionId: id, state: 'accepted' } } })
  const store = createFleetStore(sdk)
  store.setSessionDraft(SID, 'retry me')

  const failed = await store.sendSessionMessage(SID, { text: 'retry me' })
  assert.equal(failed.ok, false)
  assert.equal(failed.conflict, 'network_error')
  assert.equal(failed.retryable, true)
  assert.equal(store.getSessionDraft(SID), 'retry me')

  const ok = await store.retrySessionOperation(failed.operationId)
  assert.equal(ok.ok, true)
  assert.equal(sdk.calls.sendSessionMessage.length, 2)
  assert.equal(sdk.calls.sendSessionMessage[1].body.operationId, failed.operationId, 'retry must reuse the operationId')
  assert.equal(store.getSessionDraft(SID), '')
})

test('store: applySessionEvent dedupes replayed SSE frames by cursor and eventId', () => {
  const store = createFleetStore(mockSdk())
  let changes = 0
  store.subscribe(() => { changes += 1 })

  assert.equal(store.applySessionEvent(SID, { operationId: 'op-a', cursor: 5, state: 'sending' }), true)
  const after = changes
  assert.equal(store.applySessionEvent(SID, { operationId: 'op-a', cursor: 5, state: 'sending' }), false, 'same cursor replays are dropped')
  assert.equal(store.applySessionEvent(SID, { operationId: 'op-a', cursor: 4, state: 'sending' }), false, 'stale cursors are dropped')
  assert.equal(changes, after, 'dropped events must not notify subscribers')
  assert.equal(store.getSessionSync(SID).cursor, 5)

  assert.equal(store.applySessionEvent(SID, { operationId: 'op-b', cursor: 6, state: 'awaiting_permission' }), true)
  assert.equal(store.applySessionEvent(SID, { operationId: 'op-b', cursor: 6, state: 'awaiting_permission' }), false)
  assert.equal(store.applySessionEvent(SID, { operationId: 'op-b', cursor: 7, state: 'completed' }), true, 'later lifecycle frames for one operation are retained')
  assert.equal(store.applySessionEvent(SID, { cursor: 8, eventId: 'ev-1' }), true)
  assert.equal(store.applySessionEvent(SID, { cursor: 9, eventId: 'ev-1' }), false, 'eventId dedupe wins over a newer cursor')
  assert.equal(store.applySessionEvent('', { cursor: 9 }), false)
  assert.equal(store.applySessionEvent(SID, null), false)
})

test('store: applySessionEvent reflects lock and binding state and advances operation state', async () => {
  const sdk = mockSdk()
  const store = createFleetStore(sdk)
  await store.sendSessionMessage(SID, { operationId: 'op-live', text: 'go' })
  assert.equal(store.getSessionOperation('op-live').state, 'accepted')

  store.applySessionEvent(SID, { operationId: 'op-live', cursor: 10, state: 'switching', lock: { owner: 'fleet-client-0123456789abcdef', operationId: 'op-live', kind: 'switch-engine' } })
  assert.equal(store.getSessionOperation('op-live').state, 'switching')
  assert.equal(store.getSessionLock(SID).operationId, 'op-live')
  assert.equal(/0123456789abcdef/.test(store.getSessionLock(SID).owner), false)

  store.applySessionEvent(SID, { cursor: 11, lock: null, binding: { sessionId: SID, activeEngine: 'claude', syncCursor: { hostSeq: 11 } } })
  assert.equal(store.getSessionLock(SID), null)
  assert.equal(store.getBinding(SID).activeEngine, 'claude')
  assert.equal(store.getSessionSync(SID).hostSeq, 11)
})

test('store: reconcileSession replays events past the cursor and reports unknown on failure', async () => {
  const sdk = mockSdk({
    reconcileSession: () => ({
      ok: true,
      events: [{ operationId: 'op-r1', cursor: 20, hostSeq: 20, state: 'completed' }, { operationId: 'op-r2', cursor: 21, hostSeq: 21, state: 'sending' }],
      syncCursor: { hostSeq: 21, acpSeq: 3 },
    }),
  })
  const store = createFleetStore(sdk)
  const res = await store.reconcileSession(SID, { cursor: 19 })

  assert.equal(res.ok, true)
  assert.equal(res.applied, 2)
  assert.equal(sdk.calls.reconcileSession[0].body.cursor, 19)
  assert.equal(store.getSessionSync(SID).cursor, 21)
  assert.equal(store.getSessionSync(SID).acpSeq, 3)

  const again = await store.reconcileSession(SID)
  assert.equal(again.applied, 0, 'already-applied cursors are not re-applied')
  assert.equal(sdk.calls.reconcileSession[1].body.cursor, 21, 'reconcile resumes from the stored cursor')

  const broken = createFleetStore(mockSdk({ reconcileSession: () => { throw new Error('offline') } }))
  const bad = await broken.reconcileSession(SID)
  assert.equal(bad.ok, false)
  assert.equal(bad.state, 'unknown')
  assert.equal(bad.retryable, true)
  await assert.rejects(broken.reconcileSession(''), /missing sessionId/)
})

test('store: drafts are per session and cancel keeps the text while releasing the lock', async () => {
  const sdk = mockSdk({ sendSessionMessage: () => { throw httpError(409, { code: 'session_busy', lock: { owner: 'fleet-client-0123456789abcdef', operationId: 'op-c', kind: 'prompt' } }) } })
  const store = createFleetStore(sdk)

  store.setSessionDraft(SID, 'one')
  store.setSessionDraft('host-2', 'two')
  assert.equal(store.getSessionDraft(SID), 'one')
  assert.equal(store.getSessionDraft('host-2'), 'two')
  store.clearSessionDraft('host-2')
  assert.equal(store.getSessionDraft('host-2'), '')

  const queued = await store.sendSessionMessage(SID, { operationId: 'op-c', text: 'one' })
  assert.equal(queued.state, 'queued')
  const cancelled = store.cancelSessionOperation('op-c')
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(store.getSessionDraft(SID), 'one', 'cancel never destroys the composer draft')
  assert.equal(store.getSessionLock(SID), null, 'cancel releases an owned lock')
  assert.equal(store.cancelSessionOperation('op-unknown'), null)
  assert.equal(store.getSessionOperations(SID).length, 1)
})

test('store: SSE session events are wired through start() and deduped like replayed frames', () => {
  const sdk = mockSdk()
  const store = createFleetStore(sdk)
  const stop = store.start()
  assert.equal(sdk.calls.connectStream, 1)
  const h = sdk.calls.handlers
  assert.equal(typeof h.onAcpSessionEvent, 'function')

  h.onAcpSessionEvent({ sessionId: SID, operationId: 'op-sse', cursor: 31, state: 'awaiting_permission' })
  assert.equal(store.getSessionSync(SID).cursor, 31)
  assert.equal(store.getSessionSync(SID).state, 'awaiting_permission')
  h.onAcpSessionEvent({ sessionId: SID, operationId: 'op-sse', cursor: 31, state: 'awaiting_permission' })
  assert.equal(store.getSessionSync(SID).cursor, 31)
  assert.equal(store.getSessionOperations(SID).length, 0, 'an unowned operation is not invented by an event')
  stop()
})
