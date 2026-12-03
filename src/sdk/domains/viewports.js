/**
 * Herdr zero-write viewport domain facade.
 *
 * Only the canonical adapter method names are accepted. V25 also fell back to generic names (`open`, `stream`,
 * `heartbeat`, `close`, `action`), and `close` resolved to `HttpAdapter.close()` — which tears down the shared fleet
 * SSE stream — so releasing one viewport could silently kill every live update on the page. Never again.
 */
const METHODS = Object.freeze({
  open: 'openViewport',
  stream: 'streamViewport',
  streamMany: 'streamViewports',
  heartbeat: 'heartbeatViewport',
  close: 'closeViewport',
  refreshDiff: 'refreshViewportDiff',
  action: 'viewportAction',
})

function unsupported(name) {
  return Promise.resolve({
    ok: false,
    status: 501,
    reason: 'unsupported',
    message: `${name} is unavailable`,
  })
}

function method(adapter, name) {
  return adapter && typeof adapter === 'object' && typeof adapter[name] === 'function' ? adapter[name] : null
}

export function createViewportsDomain(adapter) {
  const call = (key, args, fallback) => {
    const fn = method(adapter, METHODS[key])
    return fn ? fn.apply(adapter, args) : fallback()
  }
  const noop = () => () => {}
  return {
    /** True when the adapter can hold real leases (the live HTTP adapter); fixtures and tests may not. */
    get supported() {
      return Boolean(method(adapter, METHODS.open) && (method(adapter, METHODS.streamMany) || method(adapter, METHODS.stream)))
    },
    open(input) {
      return call('open', [input], () => unsupported('viewports.open'))
    },
    stream(id, handlers) {
      return call('stream', [id, handlers], noop)
    },
    streamMany(ids, handlers) {
      return call('streamMany', [ids, handlers], noop)
    },
    heartbeat(id) {
      return call('heartbeat', [id], () => unsupported('viewports.heartbeat'))
    },
    close(id) {
      return call('close', [id], () => unsupported('viewports.close'))
    },
    refreshDiff(id, options) {
      return call('refreshDiff', [id, options], () => unsupported('viewports.refreshDiff'))
    },
    action(id, payload) {
      return call('action', [id, payload], () => unsupported('viewports.action'))
    },
  }
}
