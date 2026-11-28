import { defineRoute } from '../router.js'
import { Notifier } from '../../core/notifier.js'
export const domain = 'notify'
const defaultNotifier = new Notifier()
export function registerRoutes(deps = {}) { const notifier = deps.notifier ?? defaultNotifier; return [
  defineRoute({ method: 'GET', path: '/plugin/fleet/notify/rules', handler: () => notifier.rules() }),
  defineRoute({ method: 'PUT', path: '/plugin/fleet/notify/rules', handler: ({ body }) => notifier.setRules(body) }),
  defineRoute({ method: 'GET', path: '/plugin/fleet/notify/channels', handler: () => notifier.channels() }),
  defineRoute({ method: 'PUT', path: '/plugin/fleet/notify/channels', handler: ({ body }) => notifier.setChannels(body) }),
  defineRoute({ method: 'POST', path: '/plugin/fleet/notify/test', policy: { confirm: true }, handler: ({ body }) => notifier.test(body) }),
  defineRoute({ method: 'GET', path: '/plugin/fleet/notify/log', handler: () => notifier.log() }),
  defineRoute({ method: 'POST', path: '/plugin/fleet/presence', handler: ({ body }) => notifier.presence(body) }),
] }
