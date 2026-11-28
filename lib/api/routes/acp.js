import { defineRoute } from '../router.js'
export const domain = 'acp'
export function registerRoutes(deps = {}) {
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/acp/sessions', handler: async () => ({ ok: true, enabled: deps.acp?.enabled === true, sessions: deps.acp?.list?.() ?? [] }) }),
    defineRoute({ method: 'GET', path: '/plugin/fleet/acp/presets', handler: async () => ({ ok: true, presets: [] }) }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/acp/sessions', body: { schema: (v) => v && typeof v === 'object' }, policy: { confirm: true }, handler: async ({ body }) => { if (!deps.acp?.enabled) return { ok: false, error: 'acp-disabled' }; return deps.acp.provider?.start?.(body) ?? { ok: false, error: 'unsupported' } } }),
  ]
}
