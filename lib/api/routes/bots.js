export const domain = 'bots'
import { defineRoute } from '../router.js'
import crypto from 'node:crypto'
export function registerRoutes(deps = {}) { const provider = deps.botProvider; return [
  defineRoute({ method: 'GET', path: '/plugin/fleet/bots', handler: () => ({ ok: true, bots: provider?.listBots?.() ?? [] }) }),
  defineRoute({ method: 'PATCH', path: '/plugin/fleet/bots/:id', handler: ({ params, body }) => provider?.heartbeat?.(params.id, body) ?? { ok: false } }),
  defineRoute({ method: 'POST', path: '/plugin/fleet/bots/:id/token', policy: { confirm: true }, handler: ({ params }) => ({ ok: true, id: params.id, token: crypto.randomUUID() }) }),
] }
