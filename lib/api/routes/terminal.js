import { defineRoute } from '../router.js'
export const domain = 'terminal'
export function registerRoutes(deps = {}) { return [defineRoute({ method: 'POST', path: '/plugin/fleet/terminal', body: { schema: (v) => v && typeof v === 'object' }, handler: async ({ body }) => deps.terminalBridge?.open?.(body) ?? { ok: false, error: 'unsupported' } })] }
