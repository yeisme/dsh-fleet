/**
 * Herdr zero-write remote/local viewport domain facade.
 * Delegates all transport logic to the injected adapter (`open`, `stream`, `heartbeat`, `close`, `action`).
 */
function pickAdapterMethod(adapter, candidates) {
  if (!adapter || typeof adapter !== 'object') return null
  for (const name of candidates) {
    if (typeof adapter[name] === 'function') return adapter[name]
  }
  return null
}

function unsupported(name) {
  return Promise.resolve({
    ok: false,
    status: 501,
    reason: 'unsupported',
    message: `${name} is unavailable`,
  })
}

export function createViewportsDomain(adapter) {
  return {
    open(input) {
      const fn = pickAdapterMethod(adapter, ['openViewport', 'viewportOpen', 'open'])
      return fn ? fn.call(adapter, input) : unsupported('viewports.open')
    },
    stream(id, handlers) {
      const fn = pickAdapterMethod(adapter, ['streamViewport', 'subscribeViewport', 'viewportStream', 'stream'])
      return fn ? fn.call(adapter, id, handlers) : unsupported('viewports.stream')
    },
    heartbeat(id) {
      const fn = pickAdapterMethod(adapter, ['heartbeatViewport', 'viewportHeartbeat', 'heartbeat'])
      return fn ? fn.call(adapter, id) : unsupported('viewports.heartbeat')
    },
    close(id) {
      const fn = pickAdapterMethod(adapter, ['closeViewport', 'releaseViewport', 'viewportClose', 'close'])
      return fn ? fn.call(adapter, id) : unsupported('viewports.close')
    },
    action(id, payload) {
      const fn = pickAdapterMethod(adapter, ['viewportAction', 'actionViewport', 'action'])
      return fn ? fn.call(adapter, id, payload) : unsupported('viewports.action')
    },
  }
}
