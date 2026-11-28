import { defineRoute } from '../router.js'
import { BlueprintStore } from '../../core/blueprints.js'
export const domain = 'blueprints'
const defaultStore = new BlueprintStore()
export function registerRoutes(deps = {}) { const store = deps.blueprints?.store ?? deps.blueprints ?? defaultStore; return [
  defineRoute({ method: 'GET', path: '/plugin/fleet/blueprints', handler: () => store?.list?.() ?? [] }),
  defineRoute({ method: 'POST', path: '/plugin/fleet/blueprints', handler: ({ body }) => store?.put?.(body) }),
  defineRoute({ method: 'GET', path: '/plugin/fleet/blueprints/:id', handler: ({ params }) => store?.get?.(params.id) }),
  defineRoute({ method: 'DELETE', path: '/plugin/fleet/blueprints/:id', policy: { confirm: true }, handler: ({ params }) => ({ ok: store?.delete?.(params.id) ?? false }) }),
  defineRoute({ method: 'POST', path: '/plugin/fleet/blueprints/:id/apply', handler: ({ params, body }) => store?.apply?.(params.id, body?.params, body) }),
] }
