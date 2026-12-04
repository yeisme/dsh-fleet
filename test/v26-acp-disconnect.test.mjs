/**
 * V26 quiet idle, backend half: an ACP session whose process is merely not running says nothing (the next send restarts
 * it). Only two things are recorded on the binding for the client to show 已断开 · 重连: the last send could not reach
 * the agent, or the process exited while a turn was running.
 */
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBindingStore } from '../lib/bridge/dsh-workspace-sync.js'
import { SessionEventMirror } from '../lib/bridge/session-event-mirror.js'
import { FleetBridgedAgent } from '../lib/bridge/fleet-bridged-agent.js'

const tempDirs = []
const disposables = []

afterEach(async () => {
  for (const fn of disposables.splice(0)) {
    try { await fn() } catch { /* best effort */ }
  }
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const waitFor = async (predicate, timeoutMs = 4000) => {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function createFakeSession(id) {
  const events = []
  return {
    id,
    meta: {},
    get seq() { return events.length },
    snapshotEvents() { return [...events] },
    async append(type, data) {
      const ev = { seq: events.length + 1, type, data }
      events.push(ev)
      return ev
    },
  }
}

async function setup({ sessionId = 'fleet-acp-quiet-1' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v26-quiet-'))
  tempDirs.push(root)
  const bindingStore = createBindingStore({ bindingsPath: path.join(root, 'bindings.json') })
  const session = createFakeSession(sessionId)
  const sessions = { async get(id) { return id === sessionId ? session : null } }
  const eventMirror = new SessionEventMirror({ bindingStore, sessions })
  disposables.push(() => eventMirror.dispose())
  const binding = {
    sessionId,
    paneId: 'acp:quiet-1',
    runtime: 'acp',
    agentKind: 'opencode',
    presetId: 'opencode',
    cwd: root,
    workspacePath: root,
    title: 'OpenCode',
    mode: 'live',
  }
  await bindingStore.set(binding)
  await eventMirror.bindSession(sessionId, { session, binding })
  const disconnectOf = async () => (await bindingStore.get(sessionId))?.disconnect ?? null
  return { root, sessionId, bindingStore, eventMirror, session, binding, disconnectOf }
}

describe('V26 quiet idle: the mirror records a disconnect only when it is worth telling', () => {
  it('records a process exit that interrupted a running turn, and clears it when the agent is back', async () => {
    const { eventMirror, sessionId, disconnectOf } = await setup()
    assert.equal(await disconnectOf(), null)

    await eventMirror.handleAcpStreamEvent({ type: 'status', sessionId, data: { status: 'working' } })
    await eventMirror.handleAcpStreamEvent({ type: 'status', sessionId, data: { status: 'stopped', previousStatus: 'working' } })
    const marker = await disconnectOf()
    assert.equal(marker.kind, 'exited-while-running')
    assert.equal(typeof marker.at, 'number')

    // The agent is back (any status other than stopped): the marker is gone.
    await eventMirror.handleAcpStreamEvent({ type: 'status', sessionId, data: { status: 'idle' } })
    assert.equal(await disconnectOf(), null)
  })

  it('stays quiet for a process that exits between turns', async () => {
    const { eventMirror, sessionId, disconnectOf } = await setup()
    await eventMirror.handleAcpStreamEvent({ type: 'status', sessionId, data: { status: 'idle' } })
    await eventMirror.handleAcpStreamEvent({ type: 'status', sessionId, data: { status: 'stopped', previousStatus: 'idle' } })
    assert.equal(await disconnectOf(), null, 'an idle exit is restarted by the next send: nothing to say')
  })

  it('records a prompt rejected because the process died under it, and a new turn clears it', async () => {
    const { eventMirror, sessionId, disconnectOf } = await setup()
    await eventMirror.handleAcpStreamEvent({ type: 'turn-start', sessionId, data: {} })
    await eventMirror.handleAcpStreamEvent({ type: 'error', sessionId, data: { reason: 'herdr-offline', message: 'agent process exited' } })
    const marker = await disconnectOf()
    assert.equal(marker.kind, 'exited-while-running')
    assert.equal(marker.message, 'agent process exited')

    await eventMirror.handleAcpStreamEvent({ type: 'turn-start', sessionId, data: {} })
    assert.equal(await disconnectOf(), null, 'the next turn starting means the agent is alive')

    // An ordinary execution error is not a disconnect.
    await eventMirror.handleAcpStreamEvent({ type: 'error', sessionId, data: { code: 'ACP_ERROR', message: 'tool failed' } })
    assert.equal(await disconnectOf(), null)
  })

  it('marks and clears idempotently, and never invents a marker for an unknown session', async () => {
    const { eventMirror, sessionId, disconnectOf } = await setup()
    assert.equal(await eventMirror.clearDisconnected(sessionId), false, 'nothing to clear')
    assert.equal(await eventMirror.markDisconnected(sessionId, { kind: 'send-failed', message: 'x' }), true)
    assert.equal(await eventMirror.markDisconnected(sessionId, { kind: 'exited-while-running' }), false, 'the first reason stays')
    assert.equal((await disconnectOf()).kind, 'send-failed')
    assert.equal(await eventMirror.clearDisconnected(sessionId), true)
    assert.equal(await disconnectOf(), null)
    assert.equal(await eventMirror.markDisconnected('fleet-acp-unknown', { kind: 'send-failed' }), false)
  })
})

describe('V26 quiet idle: the bridged agent records a send that could not reach the agent', () => {
  const makeAgent = async (acp) => {
    const ctx = await setup()
    const errors = []
    const agent = new FleetBridgedAgent({
      ctx: { emit: (name, payload) => { if (name === 'agent/error') errors.push(payload.error) } },
      session: ctx.session,
      binding: ctx.binding,
      bindingStore: ctx.bindingStore,
      eventMirror: ctx.eventMirror,
      acp,
    })
    ctx.eventMirror.attachAgent(ctx.sessionId, agent)
    disposables.push(() => agent.dispose())
    return { ...ctx, agent, errors }
  }
  const livePane = (acp) => ({ list: () => [{ id: 'acp:quiet-1', status: 'idle' }], ...acp })

  it('marks send-failed when the agent is unreachable, and clears it on the next send that goes through', async () => {
    let healthy = false
    const sent = []
    const { agent, disconnectOf, errors } = await makeAgent(livePane({
      act: async (req) => {
        if (!healthy) {
          const error = new Error('ACP process is gone')
          error.reason = 'herdr-offline'
          throw error
        }
        sent.push(req.text)
        return { ok: true }
      },
    }))

    agent.send('first try')
    await waitFor(async () => (await disconnectOf()) !== null)
    const marker = await disconnectOf()
    assert.equal(marker.kind, 'send-failed')
    assert.ok(marker.message.includes('ACP process is gone'))
    await waitFor(() => errors.length === 1)
    assert.equal(errors.length, 1, 'the failure is still reported to the conversation')

    healthy = true
    agent.send('second try')
    await waitFor(() => sent.length === 1)
    await waitFor(async () => (await disconnectOf()) === null)
    assert.ok(sent[0].includes('second try'))
  })

  it('does not call a refusal a disconnect', async () => {
    const { agent, disconnectOf, errors } = await makeAgent(livePane({
      act: async () => {
        const error = new Error('policy says no')
        error.reason = 'policy-denied'
        throw error
      },
    }))
    agent.send('please')
    await waitFor(() => errors.length === 1)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(await disconnectOf(), null)
  })
})
