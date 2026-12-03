import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { HttpAdapter } from '../src/sdk/adapters/http.js'
import { FleetError } from '../lib/fleet/errors.js'
import { registerRoutes as registerAcpRoutes } from '../lib/api/routes/acp.js'
import { ANSWER_MAX_CHARS, approvalOptionsForPane, respondApproval } from '../src/ui/approval/respond-approval.js'

const AGENT = { kind: 'claude', name: null, display: 'claude', session: null, interactiveReady: true }
const herdrPane = (overrides = {}) => ({
  id: 'w1:p1', agent: AGENT, status: 'blocked', revision: 42, writable: true, writableReason: null, summary: 'Do you want to proceed?', ...overrides,
})
const PERMISSION = {
  requestId: '7',
  title: 'Run npm test',
  command: 'npm test',
  options: [
    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
  ],
}
const acpPane = (overrides = {}) => ({ id: 'acp:session-1', agent: AGENT, status: 'blocked', revision: 9, writable: true, writableReason: null, pendingPermission: PERMISSION, ...overrides })
const MENU = ['Do you want to proceed?', '❯ 1. Yes', "  2. Yes, and don't ask again (a)", '  3. No, and tell Claude what to do differently (esc)'].join('\n')

/** A transport that records every call. A method set to null is absent, which is how "unsupported" is simulated. */
function makeTransport({ act = { ok: true, verb: 'keys', pane: 'w1:p1', revision: 43 }, respondAcpPermission = { ok: true, resolved: true } } = {}) {
  const calls = []
  const answer = (value, name, args) => {
    calls.push([name, ...args])
    if (typeof value === 'function') return value(...args)
    return value
  }
  const transport = {}
  if (act !== null) transport.act = async (...args) => answer(act, 'act', args)
  if (respondAcpPermission !== null) transport.respondAcpPermission = async (...args) => answer(respondAcpPermission, 'respondAcpPermission', args)
  return { transport, calls }
}
const RESULT_KEYS = ['kind', 'message', 'needsRefresh', 'ok']
const assertShape = (result, context = '') => {
  assert.deepEqual(Object.keys(result).sort(), RESULT_KEYS, `${context}: exactly these four keys`)
  assert.equal(typeof result.ok, 'boolean', context)
  assert.ok(['done', 'stale', 'not-blocked', 'read-only', 'unsupported', 'error'].includes(result.kind), `${context}: ${result.kind}`)
  assert.equal(typeof result.message, 'string', context)
  assert.ok(result.message.length > 0, context)
  assert.equal(typeof result.needsRefresh, 'boolean', context)
  assert.equal(result.ok, result.kind === 'done', `${context}: ok is true for done and only for done`)
}
const settled = () => new Promise((resolve) => setImmediate(resolve))

let realFetch
beforeEach(() => {
  realFetch = globalThis.fetch
  globalThis.fetch = () => { throw new Error('respondApproval must not use the network itself: the transport is passed in') }
})
afterEach(() => { globalThis.fetch = realFetch })

describe('a Herdr option: the keys verb', () => {
  it('presses the option key on the revision the user saw, once', async () => {
    const { transport, calls } = makeTransport()
    const option = { key: '2', label: "Yes, and don't ask again", intent: 'allow-always', selected: false }
    const result = await respondApproval({ pane: herdrPane(), option, transport })
    assertShape(result)
    assert.equal(result.ok, true)
    assert.equal(result.kind, 'done')
    assert.equal(result.needsRefresh, false)
    assert.deepEqual(calls, [['act', { verb: 'keys', pane: 'w1:p1', keys: ['2'], expectRevision: 42 }]])
  })

  it('sends y and n for a y/n prompt, and 1 to 4 for a menu, whatever the screen offers', async () => {
    const screens = { yn: 'Continue? [Y/n]', menu: MENU }
    for (const [name, text] of Object.entries(screens)) {
      const pane = herdrPane({ revision: 7 })
      for (const option of approvalOptionsForPane(pane, text).options) {
        const { transport, calls } = makeTransport()
        assert.equal((await respondApproval({ pane, option, transport })).kind, 'done', `${name} ${option.key}`)
        assert.deepEqual(calls, [['act', { verb: 'keys', pane: 'w1:p1', keys: [option.key], expectRevision: 7 }]])
      }
    }
  })

  it('does not send a key the contract does not know, or an option with no key at all', async () => {
    for (const option of [{ key: '5' }, { key: 'ctrl+z' }, { key: 'enter ' }, { key: '' }, { key: null }, { label: 'no key' }, { key: 2 }, {}]) {
      const { transport, calls } = makeTransport()
      const result = await respondApproval({ pane: herdrPane(), option, transport })
      assertShape(result, JSON.stringify(option))
      assert.equal(result.kind, 'error', JSON.stringify(option))
      assert.deepEqual(calls, [], `${JSON.stringify(option)}: nothing was sent`)
    }
  })

  it('does not guess a revision: without a usable one nothing is sent and the caller is told to refresh', async () => {
    for (const revision of [undefined, null, -1, 1.5, '42', Number.NaN, Infinity]) {
      const { transport, calls } = makeTransport()
      const result = await respondApproval({ pane: herdrPane({ revision }), option: { key: 'y' }, transport })
      assert.equal(result.kind, 'error', String(revision))
      assert.equal(result.needsRefresh, true, String(revision))
      assert.deepEqual(calls, [])
    }
    const { transport, calls } = makeTransport()
    assert.equal((await respondApproval({ pane: herdrPane({ revision: 0 }), option: { key: 'y' }, transport })).kind, 'done', 'revision 0 is a real revision')
    assert.equal(calls[0][1].expectRevision, 0)
  })
})

describe('free text: the answer verb', () => {
  it('sends the trimmed text with Enter, on the revision the user saw', async () => {
    const { transport, calls } = makeTransport({ act: { ok: true, verb: 'answer', pane: 'w1:p1', revision: 43 } })
    const result = await respondApproval({ pane: herdrPane(), text: '  use the staging database \n', transport })
    assertShape(result)
    assert.equal(result.kind, 'done')
    assert.deepEqual(calls, [['act', { verb: 'answer', pane: 'w1:p1', text: 'use the staging database', enter: true, expectRevision: 42 }]])
  })

  it('refuses text over the contract limit before any request, counting characters the way the host does', async () => {
    const astral = String.fromCodePoint(0x1f600)
    const cases = [
      ['a'.repeat(ANSWER_MAX_CHARS), 'done'],
      ['a'.repeat(ANSWER_MAX_CHARS + 1), 'error'],
      ['好'.repeat(ANSWER_MAX_CHARS), 'done'],
      [astral.repeat(1500), 'done'], // 3000 UTF-16 units, 1500 characters
      [astral.repeat(ANSWER_MAX_CHARS + 1), 'error'],
      [`  ${'a'.repeat(ANSWER_MAX_CHARS)}  `, 'done'], // the limit is on the trimmed text
    ]
    assert.equal(ANSWER_MAX_CHARS, 2000)
    for (const [text, kind] of cases) {
      const { transport, calls } = makeTransport()
      const result = await respondApproval({ pane: herdrPane(), text, transport })
      assert.equal(result.kind, kind, `${[...text].length} characters`)
      assert.equal(calls.length, kind === 'done' ? 1 : 0)
      if (kind === 'error') {
        assert.match(result.message, /2000/, 'the limit is named')
        assert.equal(result.needsRefresh, false)
      }
    }
  })

  it('refuses empty text and text that is only whitespace, without a request', async () => {
    for (const text of ['', '   ', '\n\t ']) {
      const { transport, calls } = makeTransport()
      const result = await respondApproval({ pane: herdrPane(), text, transport })
      assert.equal(result.kind, 'error', JSON.stringify(text))
      assert.deepEqual(calls, [])
    }
  })

  it('needs a revision here too', async () => {
    const { transport, calls } = makeTransport()
    const result = await respondApproval({ pane: herdrPane({ revision: undefined }), text: 'yes', transport })
    assert.equal(result.kind, 'error')
    assert.equal(result.needsRefresh, true)
    assert.deepEqual(calls, [])
  })

  it('an option wins when both an option and text are given', async () => {
    const { transport, calls } = makeTransport()
    await respondApproval({ pane: herdrPane(), option: { key: 'n' }, text: 'ignored', transport })
    assert.equal(calls[0][1].verb, 'keys')
  })

  it('goes through act even on an ACP pane that has a pending permission', async () => {
    const { transport, calls } = makeTransport()
    await respondApproval({ pane: acpPane(), text: 'allow once please', transport })
    assert.deepEqual(calls.map((call) => call[0]), ['act'])
    assert.equal(calls[0][1].verb, 'answer')
    assert.equal(calls[0][1].pane, 'acp:session-1')
  })
})

describe('an ACP pane with a pending permission: respondAcpPermission', () => {
  it('sends the request id, the request\'s own option id and the matching decision, to the pane id, once', async () => {
    const expected = {
      'allow-once': { requestId: '7', optionId: 'allow-once', decision: 'allow_once' },
      'allow-always': { requestId: '7', optionId: 'allow-always', decision: 'allow_always' },
      'reject-once': { requestId: '7', optionId: 'reject-once', decision: 'reject_once' },
    }
    const pane = acpPane()
    for (const option of approvalOptionsForPane(pane).options) {
      const { transport, calls } = makeTransport()
      const result = await respondApproval({ pane, option, transport })
      assertShape(result, option.key)
      assert.equal(result.kind, 'done', option.key)
      assert.equal(result.needsRefresh, false)
      assert.deepEqual(calls, [['respondAcpPermission', 'acp:session-1', expected[option.key]]], option.key)
    }
  })

  it('finds the request\'s option by intent when the caller names only an intent, and by id for a raw ACP option', async () => {
    const send = async (option) => {
      const { transport, calls } = makeTransport()
      await respondApproval({ pane: acpPane(), option, transport })
      return calls[0][2]
    }
    assert.deepEqual(await send({ intent: 'allow' }), { requestId: '7', optionId: 'allow-once', decision: 'allow_once' })
    assert.deepEqual(await send({ intent: 'allow-always' }), { requestId: '7', optionId: 'allow-always', decision: 'allow_always' })
    assert.deepEqual(await send({ intent: 'deny' }), { requestId: '7', optionId: 'reject-once', decision: 'reject_once' })
    assert.deepEqual(await send({ optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' }), { requestId: '7', optionId: 'allow-always', decision: 'allow_always' })
    assert.deepEqual(await send({ label: 'Reject' }), { requestId: '7', optionId: 'reject-once', decision: 'reject_once' }, 'the label says deny')
    assert.deepEqual(await send({ key: 'allow-once', intent: 'deny' }), { requestId: '7', optionId: 'allow-once', decision: 'allow_once' }, 'the id it names outranks a contradicting intent')
  })

  it('keeps a "never" decision for an option the request itself calls reject_always', async () => {
    const pane = acpPane({ pendingPermission: { requestId: 'r', options: [{ optionId: 'no-more', name: 'Never', kind: 'reject_always' }, { optionId: 'ok', name: 'Allow', kind: 'allow_once' }] } })
    const { transport, calls } = makeTransport()
    await respondApproval({ pane, option: approvalOptionsForPane(pane).options[0], transport })
    assert.deepEqual(calls[0][2], { requestId: 'r', optionId: 'no-more', decision: 'reject_always' })
  })

  it('sends only the decision when the request lists no options (the host picks the option of that kind)', async () => {
    for (const [intent, decision] of [['allow', 'allow_once'], ['allow-always', 'allow_always'], ['deny', 'reject_once']]) {
      const pane = acpPane({ pendingPermission: { requestId: '3' } })
      const { transport, calls } = makeTransport()
      await respondApproval({ pane, option: { intent }, transport })
      assert.deepEqual(calls, [['respondAcpPermission', 'acp:session-1', { requestId: '3', decision }]], intent)
    }
    // ...and the options the pane offers for such a request work as they are
    const pane = acpPane({ pendingPermission: { requestId: '3' } })
    const [allow, deny] = approvalOptionsForPane(pane).options
    const first = makeTransport()
    await respondApproval({ pane, option: allow, transport: first.transport })
    const second = makeTransport()
    await respondApproval({ pane, option: deny, transport: second.transport })
    assert.equal(first.calls[0][2].decision, 'allow_once')
    assert.equal(second.calls[0][2].decision, 'reject_once')
  })

  it('sends only the decision when the request has options but none of the wanted intent', async () => {
    const pane = acpPane({ pendingPermission: { requestId: '3', options: [{ optionId: 'only', name: 'Allow once', kind: 'allow_once' }] } })
    const { transport, calls } = makeTransport()
    await respondApproval({ pane, option: { intent: 'deny' }, transport })
    assert.deepEqual(calls[0][2], { requestId: '3', decision: 'reject_once' })
  })

  it('does not send an option whose meaning it cannot tell: nothing safe to say', async () => {
    for (const option of [{ intent: 'other' }, { label: 'Modify with external editor' }, {}, { key: 'nothing-like-it' }]) {
      const { transport, calls } = makeTransport()
      const result = await respondApproval({ pane: acpPane({ pendingPermission: { requestId: '3' } }), option, transport })
      assert.equal(result.kind, 'error', JSON.stringify(option))
      assert.deepEqual(calls, [])
    }
  })

  it('passes a custom option of the request by its id alone, with no decision to invent', async () => {
    const pane = acpPane({ pendingPermission: { requestId: '3', options: [{ optionId: 'edit', name: 'Edit the command', kind: 'something_else' }] } })
    const { transport, calls } = makeTransport()
    await respondApproval({ pane, option: approvalOptionsForPane(pane).options[0], transport })
    assert.deepEqual(calls[0][2], { requestId: '3', optionId: 'edit' })
  })

  it('keeps a numeric request id as it is, and leaves a missing or blank one out', async () => {
    const run = async (requestId) => {
      const { transport, calls } = makeTransport()
      await respondApproval({ pane: acpPane({ pendingPermission: { requestId } }), option: { intent: 'allow' }, transport })
      return calls[0][2]
    }
    assert.deepEqual(await run(12), { requestId: 12, decision: 'allow_once' })
    assert.deepEqual(await run('abc'), { requestId: 'abc', decision: 'allow_once' })
    for (const requestId of [undefined, null, '', '   ', Number.NaN, {}]) assert.deepEqual(await run(requestId), { decision: 'allow_once' }, String(requestId))
  })

  it('every payload it builds is accepted by the real ACP permission route and reaches the host responder as sent', async () => {
    const received = []
    const routes = registerAcpRoutes({
      acp: { enabled: true, respondPermission: async (id, payload) => { received.push([id, payload]); return { ok: true, resolved: true } } },
    })
    const route = routes.find((candidate) => candidate.method === 'POST' && candidate.path === '/plugin/fleet/acp/sessions/:id/permission')
    assert.ok(route, 'the route exists')
    const pane = acpPane()
    const bare = acpPane({ pendingPermission: { requestId: 5 } })
    const payloads = []
    const capture = { respondAcpPermission: async (id, payload) => { payloads.push(payload); return { ok: true } } }
    for (const option of approvalOptionsForPane(pane).options) await respondApproval({ pane, option, transport: capture })
    for (const option of approvalOptionsForPane(bare).options) await respondApproval({ pane: bare, option, transport: capture })
    await respondApproval({ pane: bare, option: { intent: 'allow-always' }, transport: capture })
    assert.equal(payloads.length, 6)
    for (const payload of payloads) {
      assert.equal(route.body.schema(payload), true, JSON.stringify(payload))
      const response = await route.handler({ params: { id: 'acp:session-1' }, body: payload })
      assert.equal(response.ok, true)
    }
    assert.deepEqual(received.map(([id]) => id), Array(6).fill('acp:session-1'))
    assert.deepEqual(received[0][1], { requestId: '7', optionId: 'allow-once', decision: 'allow_once' })
    assert.deepEqual(received[3][1], { requestId: 5, optionId: null, decision: 'allow_once' }, 'what the route does not get is null, not missing')
  })

  it('is unsupported when the transport cannot answer an ACP permission', async () => {
    const { transport, calls } = makeTransport({ respondAcpPermission: null })
    const result = await respondApproval({ pane: acpPane(), option: { intent: 'allow' }, transport })
    assertShape(result)
    assert.equal(result.kind, 'unsupported')
    assert.deepEqual(calls, [], 'it does not fall back to act: that would be a different request')
  })
})

describe('an ACP pane without a pending permission object: the answer verb', () => {
  it('sends the option number (or y / n) as an answer, since an ACP session has no keyboard', async () => {
    for (const pane of [acpPane({ pendingPermission: undefined }), herdrPane({ id: 'w9:p9', provider: 'acp' }), herdrPane({ id: 'w9:p9', engine: 'acp' })]) {
      const { transport, calls } = makeTransport()
      const result = await respondApproval({ pane, option: { key: '2' }, transport })
      assert.equal(result.kind, 'done')
      assert.deepEqual(calls, [['act', { verb: 'answer', pane: pane.id, text: '2', enter: true, expectRevision: pane.revision }]])
    }
  })

  it('still only sends keys the contract knows', async () => {
    const { transport, calls } = makeTransport()
    const result = await respondApproval({ pane: acpPane({ pendingPermission: undefined }), option: { key: 'allow_once' }, transport })
    assert.equal(result.kind, 'error')
    assert.deepEqual(calls, [])
  })
})

describe('a request that was replaced after the user looked', () => {
  const shownFor = (pane) => approvalOptionsForPane(pane).options
  const replaced = (pane, requestId, extra = {}) => ({ ...pane, pendingPermission: { ...pane.pendingPermission, requestId, ...extra } })

  it('refuses a click on an option that belongs to another request, and sends nothing', async () => {
    const shown = acpPane() // request 7 on screen, with Allow among its options
    const [allow] = shownFor(shown)
    const nowPending = replaced(shown, '8', { title: 'Delete the build folder' }) // a different request has taken its place
    const { transport, calls } = makeTransport()
    const result = await respondApproval({ pane: nowPending, option: allow, transport })
    assertShape(result)
    assert.deepEqual(result, { ok: false, kind: 'stale', message: '审批请求已变化，请确认后重试', needsRefresh: true })
    assert.deepEqual(calls, [], 'the click was for request 7; request 8 was never shown')
  })

  it('sends it when the option and the pending request are the same one, however the id is written', async () => {
    for (const [shownId, currentId] of [['7', '7'], [7, '7'], ['7', 7], [' 7 ', '7'], ['7', ' 7 '], [7, 7]]) {
      const shown = replaced(acpPane(), shownId)
      const [allow] = shownFor(shown)
      const { transport, calls } = makeTransport()
      const result = await respondApproval({ pane: replaced(shown, currentId), option: allow, transport })
      assert.equal(result.kind, 'done', `${JSON.stringify(shownId)} vs ${JSON.stringify(currentId)}`)
      assert.equal(calls.length, 1)
    }
  })

  it('an option that names no request (a hand-built one) is not checked, and the pane\'s own request id is what is sent', async () => {
    const { transport, calls } = makeTransport()
    const result = await respondApproval({ pane: acpPane(), option: { intent: 'allow' }, transport })
    assert.equal(result.kind, 'done')
    assert.equal(calls[0][2].requestId, '7')
  })

  it('checks the default allow / deny options too, which also carry the request id', async () => {
    const shown = acpPane({ pendingPermission: { requestId: 'a' } })
    const [allow, deny] = shownFor(shown)
    assert.deepEqual([allow.requestId, deny.requestId], ['a', 'a'])
    for (const option of [allow, deny]) {
      const { transport, calls } = makeTransport()
      const result = await respondApproval({ pane: acpPane({ pendingPermission: { requestId: 'b' } }), option, transport })
      assert.equal(result.kind, 'stale')
      assert.deepEqual(calls, [])
    }
  })

  it('does not block when the pane no longer names a request at all: the host judges it by the id the option carries', async () => {
    const shown = acpPane()
    const [allow] = shownFor(shown)
    const { transport, calls } = makeTransport()
    await respondApproval({ pane: acpPane({ pendingPermission: { options: PERMISSION.options } }), option: allow, transport })
    assert.equal(calls[0][2].requestId, '7', 'the option\'s request id goes out, so the host can refuse it if it is not the pending one')
  })
})

describe('expectRevision: the revision of the screen the user decided on', () => {
  it('defaults to the pane\'s own revision', async () => {
    const { transport, calls } = makeTransport()
    await respondApproval({ pane: herdrPane({ revision: 5 }), option: { key: 'y' }, transport })
    await respondApproval({ pane: herdrPane({ revision: 5 }), text: 'go', expectRevision: undefined, transport })
    assert.deepEqual(calls.map((call) => call[1].expectRevision), [5, 5])
  })

  it('is used instead when given, for keys and for answers, even when the pane has moved on', async () => {
    const livePane = herdrPane({ revision: 99 }) // the store kept updating the pane while the user read the options
    const keys = makeTransport()
    await respondApproval({ pane: livePane, option: { key: '1' }, expectRevision: 42, transport: keys.transport })
    assert.deepEqual(keys.calls, [['act', { verb: 'keys', pane: 'w1:p1', keys: ['1'], expectRevision: 42 }]])
    const answer = makeTransport()
    await respondApproval({ pane: livePane, text: 'go on', expectRevision: 42, transport: answer.transport })
    assert.equal(answer.calls[0][1].expectRevision, 42)
    const acpAnswer = makeTransport()
    await respondApproval({ pane: acpPane({ pendingPermission: undefined, revision: 50 }), option: { key: '1' }, expectRevision: 9, transport: acpAnswer.transport })
    assert.equal(acpAnswer.calls[0][1].expectRevision, 9)
  })

  it('accepts 0, and a host that refuses the stale revision is reported as stale', async () => {
    const { transport, calls } = makeTransport({ act: { ok: false, reason: 'screen-changed' } })
    const result = await respondApproval({ pane: herdrPane({ revision: 99 }), option: { key: 'y' }, expectRevision: 0, transport })
    assert.equal(calls[0][1].expectRevision, 0)
    assert.equal(result.kind, 'stale')
  })

  it('a bad value fails: it never falls back to the live revision it was meant to replace', async () => {
    for (const expectRevision of [null, -1, 1.5, '42', Number.NaN, Infinity, {}, true]) {
      for (const input of [{ option: { key: 'y' } }, { text: 'go' }]) {
        const { transport, calls } = makeTransport()
        const result = await respondApproval({ pane: herdrPane({ revision: 42 }), ...input, expectRevision, transport })
        assert.equal(result.kind, 'error', `${String(expectRevision)} ${Object.keys(input)[0]}`)
        assert.equal(result.needsRefresh, true)
        assert.deepEqual(calls, [])
      }
    }
  })

  it('does not apply to an ACP permission, which is judged by its request id and has no screen revision', async () => {
    const { transport, calls } = makeTransport()
    const result = await respondApproval({ pane: acpPane({ revision: undefined }), option: { intent: 'allow' }, expectRevision: undefined, transport })
    assert.equal(result.kind, 'done')
    assert.equal(calls.length, 1)
  })
})

describe('how a refusal is reported', () => {
  const FAILURES = [
    // [what the transport returns, kind, message, needsRefresh]
    [{ ok: false, status: 409, reason: 'screen-changed', message: 'English text from the host' }, 'stale', '屏幕已变化，请确认后重试', true],
    [{ ok: false, status: 409, reason: 'not-blocked' }, 'not-blocked', '该 Agent 已不在等待审批', true],
    [{ ok: false, status: 409, reason: 'permission-expired' }, 'stale', /已变化/, true],
    [{ ok: false, status: 409, reason: 'no-pending-permission' }, 'not-blocked', '该 Agent 已不在等待审批', true],
    [{ ok: false, status: 403, reason: 'policy-denied', detail: { policy: 'read-only' } }, 'read-only', /只读/, false],
    [{ ok: false, status: 403, reason: 'policy-denied', detail: { policy: 'dsh-only' } }, 'read-only', /DSH/, false],
    [{ ok: false, status: 409, reason: 'not-an-agent' }, 'read-only', /普通终端/, false],
    [{ ok: false, status: 403, reason: 'forbidden' }, 'read-only', /策略/, false],
    [{ ok: false, status: 403 }, 'read-only', /策略/, false],
    [{ ok: false, status: 400, reason: 'unknown-verb' }, 'unsupported', /不支持/, false],
    [{ ok: false, status: 501, reason: 'unsupported' }, 'unsupported', /不支持/, false],
    [{ ok: false, status: 501 }, 'unsupported', /不支持/, false],
    [{ ok: false, status: 404, reason: 'unknown-pane' }, 'error', /不存在|关闭/, true],
    [{ ok: false, status: 404, reason: 'unknown-session' }, 'error', /不存在|关闭/, true],
    [{ ok: false, status: 400, reason: 'invalid-permission-decision' }, 'error', /失效/, true],
    [{ ok: false, status: 503, reason: 'herdr-offline' }, 'error', /无法连接/, false],
    [{ ok: false, status: 503, reason: 'session-offline' }, 'error', /无法连接/, false],
    [{ ok: false, status: 504, reason: 'timeout' }, 'error', /没有得到确认/, true],
    [{ ok: false, status: 502, reason: 'herdr-error' }, 'error', /没有得到确认/, true],
    [{ ok: false, status: 500, reason: 'internal' }, 'error', /没有得到确认/, true],
    [{ ok: false, status: 0, aborted: true, reason: 'aborted' }, 'error', /取消/, false],
    [{ ok: false, status: 400, reason: 'invalid-request' }, 'error', /没有被接受/, false],
    [{ ok: false, reason: 'a-reason-nobody-has-heard-of' }, 'error', /没有被接受/, false],
    [{ ok: false }, 'error', /没有被接受/, false],
    [{ ok: false, error: 'not-blocked' }, 'not-blocked', '该 Agent 已不在等待审批', true],
  ]
  const BODIES = [
    ['herdr keys', () => ({ pane: herdrPane(), option: { key: '1' }, ...makeTransportFor('act') }), 'act'],
    ['herdr answer', () => ({ pane: herdrPane(), text: 'go on', ...makeTransportFor('act') }), 'act'],
    ['acp permission', () => ({ pane: acpPane(), option: { intent: 'allow' }, ...makeTransportFor('respondAcpPermission') }), 'respondAcpPermission'],
  ]
  let currentResponse
  function makeTransportFor(method) {
    const { transport, calls } = makeTransport({ act: () => currentResponse(), respondAcpPermission: () => currentResponse() })
    return { transport, calls, method }
  }

  for (const [name, build] of BODIES) {
    it(`${name}: a refusal the host returns becomes the right kind, wording and needsRefresh, after exactly one call`, async () => {
      for (const [response, kind, message, needsRefresh] of FAILURES) {
        currentResponse = () => response
        const { pane, option, text, transport, calls } = build()
        const result = await respondApproval({ pane, option, text, transport })
        const context = `${name} ${JSON.stringify(response)}`
        assertShape(result, context)
        assert.equal(result.ok, false, context)
        assert.equal(result.kind, kind, context)
        if (typeof message === 'string') assert.equal(result.message, message, context)
        else assert.match(result.message, message, context)
        assert.equal(result.needsRefresh, needsRefresh, context)
        assert.equal(calls.length, 1, `${context}: never retried`)
        await settled()
        assert.equal(calls.length, 1, `${context}: nor retried later`)
      }
    })

    it(`${name}: a thrown error maps the same way when it carries a reason, and is a generic error when it does not`, async () => {
      const thrown = [
        [new FleetError('screen-changed', 'moved on'), 'stale', '屏幕已变化，请确认后重试', true],
        [new FleetError('not-blocked'), 'not-blocked', '该 Agent 已不在等待审批', true],
        [new FleetError('policy-denied', 'no', { policy: 'read-only' }), 'read-only', /只读/, false],
        [new FleetError('herdr-offline'), 'error', /无法连接/, false],
        [Object.assign(new Error('boom'), { reason: 'timeout' }), 'error', /没有得到确认/, true],
        [Object.assign(new Error('Request aborted'), { name: 'AbortError' }), 'error', /取消/, false],
        [new Error('connect ECONNREFUSED 127.0.0.1:1'), 'error', /审批请求失败/, true],
        [new TypeError('Failed to fetch'), 'error', /审批请求失败/, true],
        ['a thrown string', 'error', /审批请求失败/, true],
        [undefined, 'error', /审批请求失败/, true],
      ]
      for (const [error, kind, message, needsRefresh] of thrown) {
        currentResponse = () => { throw error }
        const { pane, option, text, transport, calls } = build()
        const result = await respondApproval({ pane, option, text, transport })
        const context = `${name} ${String(error?.message ?? error)}`
        assertShape(result, context)
        assert.equal(result.kind, kind, context)
        if (typeof message === 'string') assert.equal(result.message, message, context)
        else assert.match(result.message, message, context)
        assert.equal(result.needsRefresh, needsRefresh, context)
        assert.equal(calls.length, 1, `${context}: never retried`)
        assert.doesNotMatch(result.message, /ECONNREFUSED|127\.0\.0\.1|boom|moved on/, 'raw error text stays out of the UI')
      }
    })

    it(`${name}: anything that is not a clear success is not a success`, async () => {
      for (const response of [undefined, null, 'ok', 42, [], true, { ok: 'true' }, { ok: 1 }, { ok: undefined, status: 200 }, { status: 200 }]) {
        currentResponse = () => response
        const { pane, option, text, transport } = build()
        const result = await respondApproval({ pane, option, text, transport })
        assert.equal(result.ok, false, JSON.stringify(response))
        assertShape(result, JSON.stringify(response))
      }
      currentResponse = () => ({ ok: true, anything: 'else' })
      const { pane, option, text, transport } = build()
      assert.equal((await respondApproval({ pane, option, text, transport })).ok, true)
    })
  }

  it('words a policy refusal from the pane\'s own writableReason when it has one', async () => {
    const reasons = {
      'policy-read-only': /只读/,
      'policy-dsh-only': /DSH/,
      'not-an-agent': /普通终端/,
      offline: /herdr/,
      'some-future-reason': /some-future-reason/,
    }
    for (const [writableReason, pattern] of Object.entries(reasons)) {
      const { transport } = makeTransport({ act: { ok: false, reason: 'policy-denied', detail: { policy: 'dsh-only' } } })
      const result = await respondApproval({ pane: herdrPane({ writable: false, writableReason }), option: { key: 'y' }, transport })
      assert.equal(result.kind, 'read-only', writableReason)
      assert.match(result.message, pattern, writableReason)
    }
  })

  it('does not decide for the host: a pane that says it is not writable is still sent, and the host\'s answer is what is reported', async () => {
    const { transport, calls } = makeTransport()
    const result = await respondApproval({ pane: herdrPane({ writable: false, writableReason: 'policy-read-only' }), option: { key: 'y' }, transport })
    assert.equal(calls.length, 1)
    assert.equal(result.kind, 'done')
  })
})

describe('what it will not do', () => {
  it('is unsupported when the transport has no way to send: nothing is called, and it does not throw', async () => {
    for (const transport of [undefined, null, {}, { respondAcpPermission() {} }, { act: 'not a function' }]) {
      for (const input of [{ pane: herdrPane(), option: { key: 'y' } }, { pane: herdrPane(), text: 'go' }]) {
        const result = await respondApproval({ ...input, transport })
        assertShape(result)
        assert.equal(result.kind, 'unsupported')
        assert.equal(result.needsRefresh, false)
      }
    }
  })

  it('answers errors for input it cannot use, and never throws or rejects', async () => {
    const { transport, calls } = makeTransport()
    const inputs = [
      undefined, {}, { transport }, { pane: null, option: { key: 'y' }, transport }, { pane: {}, option: { key: 'y' }, transport },
      { pane: { id: '' }, text: 'x', transport }, { pane: { id: 7 }, text: 'x', transport }, { pane: herdrPane(), transport },
      { pane: herdrPane(), option: 'y', transport }, { pane: herdrPane(), option: [], transport }, { pane: herdrPane(), text: 5, transport },
    ]
    for (const input of inputs) {
      const result = await respondApproval(input)
      assertShape(result, JSON.stringify(input) ?? 'undefined')
      assert.equal(result.kind, 'error')
      assert.equal(result.ok, false)
    }
    assert.deepEqual(calls, [])
  })

  it('calls the transport as a method, so a transport that is an object with state still works', async () => {
    class Adapter {
      constructor() { this.seen = [] }
      async act(request) { this.seen.push(request); return { ok: true } }
      async respondAcpPermission(id, payload) { this.seen.push([id, payload]); return { ok: true } }
    }
    const adapter = new Adapter()
    assert.equal((await respondApproval({ pane: herdrPane(), option: { key: '1' }, transport: adapter })).kind, 'done')
    assert.equal((await respondApproval({ pane: acpPane(), option: { intent: 'deny' }, transport: adapter })).kind, 'done')
    assert.equal(adapter.seen.length, 2)
  })

  it('never uses the network on its own (the fetch of this process throws, and was never called)', async () => {
    const { transport } = makeTransport()
    await respondApproval({ pane: herdrPane(), option: { key: '1' }, transport })
    await respondApproval({ pane: acpPane(), option: { intent: 'allow' }, transport })
  })
})

describe('through the real HTTP adapter', () => {
  function adapterFor(handler) {
    const requests = []
    const fetchImpl = async (url, init = {}) => {
      requests.push({ url, method: init.method ?? 'GET', body: init.body === undefined ? undefined : JSON.parse(init.body) })
      return handler(url, init)
    }
    return { adapter: new HttpAdapter({ baseUrl: '/plugin/fleet', fetchImpl }), requests }
  }
  const respond = (status, body) => ({ status, json: async () => body })

  it('posts one keys request to /act and reports success', async () => {
    const { adapter, requests } = adapterFor(() => respond(200, { ok: true, verb: 'keys', pane: 'w1:p1', revision: 43 }))
    const result = await respondApproval({ pane: herdrPane(), option: { key: '1' }, transport: adapter })
    assert.equal(result.kind, 'done')
    assert.deepEqual(requests, [{ url: '/plugin/fleet/act', method: 'POST', body: { verb: 'keys', pane: 'w1:p1', keys: ['1'], expectRevision: 42 } }])
  })

  it('reports a moved screen as stale, from the 409 the host really sends, after one request', async () => {
    const { adapter, requests } = adapterFor(() => respond(409, new FleetError('screen-changed', 'The screen changed.', { revision: 43 }).toResponse()))
    const result = await respondApproval({ pane: herdrPane(), option: { key: '1' }, transport: adapter })
    assert.deepEqual(result, { ok: false, kind: 'stale', message: '屏幕已变化，请确认后重试', needsRefresh: true })
    assert.equal(requests.length, 1)
  })

  it('reports a pane that stopped waiting as not-blocked', async () => {
    const { adapter } = adapterFor(() => respond(409, new FleetError('not-blocked', 'Not waiting.').toResponse()))
    const result = await respondApproval({ pane: herdrPane(), text: 'yes', transport: adapter })
    assert.deepEqual(result, { ok: false, kind: 'not-blocked', message: '该 Agent 已不在等待审批', needsRefresh: true })
  })

  it('reports a write policy refusal as read-only, in words of the pane\'s own reason', async () => {
    const { adapter } = adapterFor(() => respond(403, new FleetError('policy-denied', 'No.', { policy: 'read-only' }).toResponse()))
    const result = await respondApproval({ pane: herdrPane({ writableReason: 'policy-read-only' }), option: { key: 'y' }, transport: adapter })
    assert.equal(result.kind, 'read-only')
    assert.match(result.message, /只读/)
  })

  it('does not retry a network failure: one request, one error, no refresh needed', async () => {
    const { adapter, requests } = adapterFor(() => { throw new TypeError('Failed to fetch') })
    const result = await respondApproval({ pane: herdrPane(), option: { key: '1' }, transport: adapter })
    assert.equal(result.kind, 'error')
    assert.equal(result.needsRefresh, false)
    assert.equal(requests.length, 1)
    await new Promise((resolve) => setTimeout(resolve, 300)) // longer than the adapter's own GET retry delay
    assert.equal(requests.length, 1, 'nothing is sent later either')
  })

  it('posts an ACP permission decision to the pane\'s permission route with exactly the payload the route takes', async () => {
    const { adapter, requests } = adapterFor(() => respond(200, { ok: true, resolved: true, decision: 'allow_always' }))
    const pane = acpPane()
    const option = approvalOptionsForPane(pane).options[1]
    const result = await respondApproval({ pane, option, transport: adapter })
    assert.equal(result.kind, 'done')
    assert.deepEqual(requests, [{
      url: '/plugin/fleet/acp/sessions/acp%3Asession-1/permission',
      method: 'POST',
      body: { requestId: '7', optionId: 'allow-always', decision: 'allow_always' },
    }])
  })

  it('maps the 409s of the ACP permission route', async () => {
    for (const [reason, kind] of [['no-pending-permission', 'not-blocked'], ['permission-expired', 'stale']]) {
      const { adapter, requests } = adapterFor(() => respond(409, { ok: false, reason, message: 'x' }))
      const result = await respondApproval({ pane: acpPane(), option: { intent: 'allow' }, transport: adapter })
      assert.equal(result.kind, kind, reason)
      assert.equal(result.needsRefresh, true)
      assert.equal(requests.length, 1)
    }
  })
})

describe('approvalOptionsForPane', () => {
  it('offers an ACP permission request\'s own options, in the parse result shape with style acp', () => {
    const result = approvalOptionsForPane(acpPane(), 'ignored screen\n1. Not this')
    assert.equal(result.style, 'acp')
    assert.equal(result.question, 'Run npm test')
    assert.deepEqual(result.options.map((option) => [option.key, option.intent]), [['allow-once', 'allow'], ['allow-always', 'allow-always'], ['reject-once', 'deny']])
  })

  it('falls back to the pane summary as the question when the permission has no text of its own', () => {
    const result = approvalOptionsForPane(acpPane({ summary: ' Allow the tool call? ', pendingPermission: { requestId: '1' } }))
    assert.equal(result.question, 'Allow the tool call?')
    assert.equal(result.options.length, 2)
  })

  it('reads the screen for any pane without a permission object, with the pane summary as the fallback question', () => {
    const menu = approvalOptionsForPane(herdrPane(), MENU)
    assert.equal(menu.style, 'numbered')
    assert.equal(menu.question, 'Do you want to proceed?')
    const none = approvalOptionsForPane(herdrPane({ summary: 'Waiting for a name' }), 'nothing here')
    assert.deepEqual(none, { question: 'Waiting for a name', options: [], style: 'none', truncated: false })
    assert.equal(approvalOptionsForPane(herdrPane(), undefined).style, 'none')
    for (const pendingPermission of [true, 'yes', [], null]) {
      assert.equal(approvalOptionsForPane(herdrPane({ pendingPermission }), MENU).style, 'numbered', String(pendingPermission))
    }
    assert.equal(approvalOptionsForPane(null, MENU).style, 'numbered')
  })
})

describe('respond-approval.js source rules', () => {
  const code = readFileSync(new URL('../src/ui/approval/respond-approval.js', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '')

  it('has no network primitive, route literal, timer or retry loop of its own', () => {
    assert.doesNotMatch(code, /\bfetch\b|XMLHttpRequest|EventSource|\/plugin\/fleet|setTimeout|setInterval|\bretry\b/i)
  })

  it('sends at most one request on every path: one transport call site per verb path, and nothing that could repeat it', () => {
    // An option on a pane builds ONE request (keys, or answer for an ACP session) and sends it; free text sends one answer.
    assert.equal((code.match(/transport\.act\(/g) ?? []).length, 2)
    assert.equal((code.match(/transport\.respondAcpPermission\(/g) ?? []).length, 1)
    assert.doesNotMatch(code, /\bwhile\b|\bfor\s*\(\s*(?:let|;)/, 'no loop around a send')
  })
})
