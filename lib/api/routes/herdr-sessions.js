import { defineRoute } from '../router.js'
export const domain = 'herdr-sessions'
export function registerRoutes(deps = {}) {
  const client = deps.client
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/herdr/sessions', handler: async () => ({ ok: true, sessions: deps.sockets ?? [] }) }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/herdr/sessions/:key/reconnect', handler: async ({ params }) => client?.request?.('session.reconnect', { key: params.key }) ?? { ok: false, error: 'unsupported' } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/herdr/sessions/:key/include', handler: async ({ params }) => client?.request?.('session.include', { key: params.key }) ?? { ok: false, error: 'unsupported' } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/herdr/sessions/:key/exclude', handler: async ({ params }) => client?.request?.('session.exclude', { key: params.key }) ?? { ok: false, error: 'unsupported' } }),
  ]
}
