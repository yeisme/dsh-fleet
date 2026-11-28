import { defineRoute } from '../router.js'
export const domain = 'pty'
export function registerRoutes(deps = {}) { return [defineRoute({ method: 'POST', path: '/plugin/fleet/pty/open', body: { schema: (v) => v && typeof v === 'object' }, handler: async ({ body }) => deps.ptyBridge?.open?.(body) ?? { ok: false, error: 'unsupported' } })] }
