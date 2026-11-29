export const PTY_STATES = Object.freeze(['idle', 'opening', 'attaching', 'live', 'reconnecting', 'lost', 'failed', 'exited', 'disposed'])
const result = (state, effects = [], extra = {}) => ({ ...extra, state, effects })
export function createPtySessionState(overrides = {}) { return { state: 'idle', sessionId: null, retries: 0, ...overrides } }
export function ptyReducer(current, event = {}) {
  const state = typeof current === 'string' ? createPtySessionState({ state: current }) : { ...createPtySessionState(), ...(current || {}) }
  const type = event.type
  if (type === 'START' && ['idle', 'failed', 'lost'].includes(state.state)) return result('opening', [{ type: 'open', config: event.config }], { ...state, state: 'opening', config: event.config, retries: 0 })
  if (type === 'OPEN_OK' && state.state === 'opening') return result('attaching', [{ type: 'subscribe', sessionId: event.sessionId }], { ...state, state: 'attaching', sessionId: event.sessionId })
  if (type === 'OPEN_FAIL' && ['opening', 'attaching'].includes(state.state)) return result('failed', [{ type: 'banner', message: event.reason }], { ...state, state: 'failed' })
  if (type === 'SNAPSHOT' && ['attaching', 'reconnecting'].includes(state.state)) return result('live', [{ type: 'reset+write', data: event.data }, { type: 'focus' }], { ...state, state: 'live', retries: 0 })
  if (type === 'OUTPUT' && ['attaching', 'live', 'reconnecting'].includes(state.state)) return result('live', [{ type: 'write', data: event.data }], { ...state, state: 'live', retries: 0 })
  if (type === 'SSE_ERROR' && event.readyState === 'CLOSED' && state.state === 'attaching') return result('lost', [{ type: 'unsubscribe' }, { type: 'banner', message: '会话已失效' }], { ...state, state: 'lost' })
  if (type === 'SSE_ERROR' && state.state === 'live') return result('reconnecting', [{ type: 'banner', message: '正在重连…' }], { ...state, state: 'reconnecting', retries: state.retries + 1 })
  if (type === 'SSE_ERROR' && state.state === 'reconnecting') { const retries = state.retries + 1; if (event.readyState === 'CLOSED' || retries >= 5) return result('lost', [{ type: 'unsubscribe' }, { type: 'banner', message: '连接已断开' }], { ...state, state: 'lost', retries }); return result('reconnecting', [{ type: 'banner', message: '正在重连…' }], { ...state, retries }) }
  if (type === 'EXIT' && state.state !== 'disposed' && state.state !== 'exited') return result('exited', [{ type: 'unsubscribe' }, { type: 'banner', message: event.hint || '进程已结束' }], { ...state, state: 'exited', exitCode: event.code ?? event.exitCode ?? null, signal: event.signal ?? null, hint: event.hint })
  if (type === 'USER_RECONNECT' && ['exited', 'lost', 'failed'].includes(state.state)) return result('opening', [{ type: 'closeOld', sessionId: state.sessionId }, { type: 'open', config: event.config || state.config }], { ...state, state: 'opening', retries: 0 })
  if (type === 'UNMOUNT') return result('disposed', [{ type: 'unsubscribe' }, { type: 'ptyClose', sessionId: state.sessionId }], { ...state, state: 'disposed' })
  return result(state.state, [], state)
}
