import test from 'node:test'
import assert from 'node:assert/strict'
import { PTY_STATES, createPtySessionState, ptyReducer } from '../src/fleet/pty-session-machine.js'

test('ptyReducer drives full open -> attaching -> live -> exited lifecycle without false disconnect', () => {
  assert.ok(PTY_STATES.includes('live') && PTY_STATES.includes('exited'))
  const s0 = createPtySessionState()
  const s1 = ptyReducer(s0, { type: 'START', config: { mode: 'herdr-attach', paneId: 'w1:p1' } })
  assert.equal(s1.state, 'opening')
  assert.equal(s1.effects[0].type, 'open')

  const s2 = ptyReducer(s1, { type: 'OPEN_OK', sessionId: 'pty_1' })
  assert.equal(s2.state, 'attaching')
  assert.equal(s2.effects[0].type, 'subscribe')

  const s3 = ptyReducer(s2, { type: 'SNAPSHOT', data: 'ready\n' })
  assert.equal(s3.state, 'live')

  const s4 = ptyReducer(s3, { type: 'EXIT', code: 0, hint: '进程已结束' })
  assert.equal(s4.state, 'exited')
  assert.equal(s4.effects.some((e) => e.type === 'unsubscribe'), true)

  // Late SSE_ERROR after exit MUST NOT overwrite exited state with disconnected
  const s5 = ptyReducer(s4, { type: 'SSE_ERROR', readyState: 'CLOSED' })
  assert.equal(s5.state, 'exited')
  assert.deepEqual(s5.effects, [])
})

test('ptyReducer handles reconnect budget and explicit user reconnect', () => {
  let st = createPtySessionState({ state: 'live', sessionId: 'pty_2' })
  st = ptyReducer(st, { type: 'SSE_ERROR', readyState: 'CONNECTING' })
  assert.equal(st.state, 'reconnecting')
  for (let i = 0; i < 4; i += 1) st = ptyReducer(st, { type: 'SSE_ERROR', readyState: 'CONNECTING' })
  assert.equal(st.state, 'lost')
  assert.equal(st.effects.some((e) => e.type === 'unsubscribe'), true)

  const reopened = ptyReducer(st, { type: 'USER_RECONNECT', config: { mode: 'ssh-shell', machine: 'air' } })
  assert.equal(reopened.state, 'opening')
  assert.equal(reopened.effects[0].type, 'closeOld')
  assert.equal(reopened.effects[1].type, 'open')
})
