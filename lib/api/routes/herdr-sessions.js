import { homedir } from 'node:os'
import { defineRoute } from '../router.js'
import { discoverAllSockets } from '../../herdr/discover.js'

export const domain = 'herdr-sessions'

function tildePath(p) {
  if (typeof p !== 'string') return ''
  const home = homedir()
  return home && p.startsWith(home) ? '~' + p.slice(home.length) : p
}

export function registerRoutes(deps = {}) {
  const client = deps.client
  return [
    defineRoute({
      method: 'GET',
      path: '/plugin/fleet/herdr/sessions',
      handler: async () => {
        const raw = Array.isArray(deps.sockets) ? deps.sockets : discoverAllSockets()
        const sessions = raw.map((item) => ({
          key: item.key ?? item.sessionKey ?? item.socketPath ?? 'default',
          session: item.session ?? item.name ?? 'default',
          socketPath: tildePath(item.socketPath ?? item.path ?? ''),
          status: item.status ?? (item.exists === false ? 'offline' : 'connected'),
        }))
        return { ok: true, sessions }
      },
    }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/herdr/sessions/:key/reconnect', handler: async ({ params }) => client?.request?.('session.reconnect', { key: params.key }) ?? { ok: false, error: 'unsupported' } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/herdr/sessions/:key/include', handler: async ({ params }) => client?.request?.('session.include', { key: params.key }) ?? { ok: false, error: 'unsupported' } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/herdr/sessions/:key/exclude', handler: async ({ params }) => client?.request?.('session.exclude', { key: params.key }) ?? { ok: false, error: 'unsupported' } }),
  ]
}
