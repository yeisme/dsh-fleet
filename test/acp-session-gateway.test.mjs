import test from 'node:test'
import assert from 'node:assert/strict'
import { HostSessionGateway } from '../server/session-gateway.js'

const SID = 'host-session-1'
function createAgent({ status = 'idle' } = {}) {
  const calls = []
  return { status, calls, followup(message) { calls.push(['followup', message]) }, send(message, target, wakeup) { calls.push(['send', message, target, wakeup]) }, whenIdle: async () => {} }
}
function createGateway(agent = createAgent()) {
  const acp = {
    hostServices: { agents: { get: (id) => id === SID ? agent : null } },
    getBinding: (id) => ({ sessionId: id, activeEngine: 'dsh-native' }),
  }
  return { agent, gateway: new HostSessionGateway({ acp }) }
}

test('gateway sends one native host message, exposes a cursor, and replays safely', async () => {
  const { agent, gateway } = createGateway()
  const events = []
  gateway.subscribe((event) => events.push(event))
  const first = await gateway.send(SID, { operationId: 'op-1', clientId: 'tab-a', text: 'summarize tests', source: 'fleet-chat' })
  assert.equal(first.ok, true)
  assert.equal(first.state, 'accepted')
  assert.equal(first.acceptedInputId.length > 8, true)
  assert.equal(agent.calls[0][0], 'followup')
  assert.equal(first.syncCursor.cursor, 1)
  assert.equal(events[0].eventKind, 'accepted')

  try { await gateway.send(SID, { operationId: 'op-1', text: 'summarize tests', source: 'fleet-chat' }) } catch (error) {
    assert.equal(error.code, 'operation_replay')
    assert.equal(error.statusCode, 409)
    assert.equal(error.receipt.operationId, 'op-1')
  }
})

test('gateway stages without waking and replays cursor events', async () => {
  const { agent, gateway } = createGateway()
  const result = await gateway.send(SID, { operationId: 'op-stage', text: 'later', source: 'host-composer', submit: false })
  assert.equal(result.state, 'queued')
  assert.equal(agent.calls[0][0], 'send')
  assert.deepEqual(agent.calls[0].slice(2), ['next-turn', false])
  const replay = gateway.reconcile(SID, { cursor: 0 })
  assert.equal(replay.events.length, 0)
  gateway.ingestSessionEvent({ id: SID }, { seq: 4, type: 'turn/start', data: {} })
  const after = gateway.reconcile(SID, { cursor: 0 })
  assert.equal(after.events.length, 1)
  assert.equal(after.syncCursor.hostSeq, 5)
  assert.equal(after.events[0].state, 'sending')
})

test('gateway marks unassociated host events unknown instead of implying delivery', () => {
  const { gateway } = createGateway()
  const event = gateway.ingestSessionEvent({ id: SID }, { seq: 2, type: 'assistant/message', data: {} })
  assert.equal(event.state, 'unknown')
  assert.equal(event.operationId, undefined)
  assert.equal(gateway.getLock(SID).syncCursor.state, 'unknown')
})

test('gateway projects only user and assistant content and keeps lifecycle state authoritative', () => {
  const { gateway } = createGateway()
  const system = gateway.ingestSessionEvent({ id: SID }, {
    seq: 3,
    type: 'system/message',
    data: { message: { content: [{ type: 'text', text: 'private system instructions' }] } },
  })
  assert.equal(system.content, undefined)
  assert.equal(system.state, 'unknown')
  const start = gateway.ingestSessionEvent({ id: SID }, { seq: 4, type: 'turn/start', data: {} })
  assert.equal(start.state, 'sending')
  const assistant = gateway.ingestSessionEvent({ id: SID }, {
    seq: 5,
    type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text: 'safe reply' }] } },
  })
  assert.equal(assistant.content, 'safe reply')
  assert.equal(assistant.state, 'unknown')
  const end = gateway.ingestSessionEvent({ id: SID }, { seq: 6, type: 'turn/end', data: {} })
  assert.equal(end.state, 'idle')
  assert.equal(gateway.getLock(SID).sessionState, 'idle')
})

test('gateway omits host-injected context from user-shaped events', () => {
  const { gateway } = createGateway()
  const internal = gateway.ingestSessionEvent({ id: SID }, {
    seq: 7,
    type: 'user/message',
    data: { message: { source: { kind: 'system' }, content: [{ type: 'text', text: 'private context' }] } },
  })
  assert.equal(internal.content, undefined)
  const reminder = gateway.ingestSessionEvent({ id: SID }, {
    seq: 8,
    type: 'user/message',
    data: { message: { content: [{ type: 'text', text: '<system-reminder>private context</system-reminder>' }] } },
  })
  assert.equal(reminder.content, undefined)
  const user = gateway.ingestSessionEvent({ id: SID }, {
    seq: 9,
    type: 'user/message',
    data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'visible user text' }] } },
  })
  assert.equal(user.content, 'visible user text')
})

test('gateway deduplicates an in-flight retry before recording a completed receipt', async () => {
  let release
  const agent = createAgent()
  agent.whenIdle = () => new Promise((resolve) => { release = resolve })
  const { gateway } = createGateway(agent)
  const first = await gateway.send(SID, { operationId: 'op-live', text: 'run once', source: 'fleet-chat' })
  const retry = await gateway.send(SID, { operationId: 'op-live', text: 'run once', source: 'fleet-chat' })
  assert.equal(retry.deduped, true)
  assert.equal(gateway.reconcile(SID).events.length, 0)
  release()
  await new Promise((resolve) => setImmediate(resolve))
  await assert.rejects(() => gateway.send(SID, { operationId: 'op-live', text: 'run once', source: 'fleet-chat' }), (error) => error.code === 'operation_replay')
  assert.equal(first.acceptedInputId, retry.acceptedInputId)
})

test('gateway rejects legacy, missing, and stale host sessions fail closed', async () => {
  const { gateway } = createGateway()
  await assert.rejects(() => gateway.send('fleet-acp-legacy', { operationId: 'x', text: 'x', source: 'fleet-chat' }), (error) => error.code === 'not_host_session' && error.statusCode === 400)
  await assert.rejects(() => gateway.send('missing', { operationId: 'x', text: 'x', source: 'fleet-chat' }), (error) => error.code === 'host_session_unavailable' && error.statusCode === 503)
  await gateway.send(SID, { operationId: 'op-rev', text: 'x', source: 'fleet-chat' })
  await assert.rejects(() => gateway.send(SID, { operationId: 'op-rev-2', text: 'x', source: 'fleet-chat', expectedRevision: 0 }), (error) => error.code === 'session_revision_conflict' && error.statusCode === 409)
})

test('gateway exposes session_busy as HTTP 409 data for a competing operation', async () => {
  const { gateway } = createGateway()
  const lock = gateway.lock.acquire({ hostId: 'local', sessionId: SID, operationId: 'op-held', owner: 'tab-held', kind: 'prompt' })
  assert.equal(lock.ok, true)
  await assert.rejects(() => gateway.send(SID, { operationId: 'op-next', text: 'wait', source: 'fleet-chat' }), (error) => {
    assert.equal(error.statusCode, 409)
    assert.equal(error.code, 'session_busy')
    assert.equal(error.lock.operationId, 'op-held')
    return true
  })
})

test('gateway observes a bounded native session context for agent follow-up', () => {
  const { gateway } = createGateway()
  gateway.ingestSessionEvent({ id: SID }, { seq: 1, type: 'user/message', data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'visible request' }] } } })
  gateway.ingestSessionEvent({ id: SID }, { seq: 2, type: 'assistant/message', data: { message: { source: { kind: 'assistant' }, content: [{ type: 'text', text: 'visible result' }] } } })
  const context = gateway.observe(SID, { limit: 1 })
  assert.equal(context.ok, true)
  assert.equal(context.binding.sessionId, SID)
  assert.equal(context.syncCursor.hostSeq, 3)
  assert.equal(context.events.length, 1)
  assert.equal(context.events[0].content, 'visible result')
})

test('gateway emits an authoritative completion event after a long native operation settles', async () => {
  let release
  const agent = createAgent()
  agent.whenIdle = () => new Promise((resolve) => { release = resolve })
  const { gateway } = createGateway(agent)
  const events = []; gateway.subscribe((event) => events.push(event))
  await gateway.send(SID, { operationId: 'op-long', text: 'long task', source: 'fleet-chat' })
  assert.equal(events.at(-1).eventKind, 'accepted')
  release()
  await new Promise((resolve) => setImmediate(resolve))
  const done = events.find((event) => event.eventKind === 'completed')
  assert.equal(done.state, 'completed')
  assert.equal(done.operationId, 'op-long')
  assert.equal(done.lock, null)
  assert.equal(done.receipt.state, 'completed')
})
