import { defineRoute } from '../router.js'
export const domain = 'acp'
export function registerRoutes(deps = {}) {
  const acp = deps.acp
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/acp/sessions', handler: async () => ({ ok: true, enabled: acp?.enabled === true, sessions: acp?.list?.() ?? [], persisted: acp?.listPersisted?.() ?? [], presets: acp?.catalog?.().presets ?? [] }) }),
    defineRoute({ method: 'GET', path: '/plugin/fleet/acp/presets', handler: async () => { const catalog = acp?.catalog?.() ?? { catalog: [], presets: [], profiles: [] }; return { ok: true, enabled: acp?.enabled === true, catalog: catalog.catalog, presets: catalog.presets, profiles: catalog.profiles } } }),
    defineRoute({ method: 'GET', path: '/plugin/fleet/acp/catalog', handler: async () => { const catalog = acp?.catalog?.() ?? { catalog: [], presets: [], profiles: [] }; return { ok: true, enabled: acp?.enabled === true, catalog: catalog.catalog, presets: catalog.presets, profiles: catalog.profiles } } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/acp/profiles', body: { schema: (v) => v && typeof v === 'object' }, policy: { confirm: true }, handler: async ({ body }) => { if (body.action === 'delete') return acp?.deleteProfile?.(body.id) ?? { ok: false, error: 'unsupported' }; return { ok: true, profile: acp?.saveProfile?.(body.profile ?? body) } } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/acp/sessions', body: { schema: (v) => v && typeof v === 'object' }, policy: { confirm: true }, handler: async ({ body }) => { const session = await acp?.start?.(body); return session?.ok === false ? session : { ok: true, session } } }),
    defineRoute({ method: 'DELETE', path: '/plugin/fleet/acp/sessions/:id', body: { schema: (v) => v && typeof v === 'object' }, policy: { confirm: true }, handler: async ({ params }) => ({ ok: Boolean(await acp?.provider?.disconnectSession?.(params.id)) }) }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/acp/sessions/:id/resume', body: { schema: (v) => v && typeof v === 'object' }, policy: { confirm: true }, handler: async ({ params, body }) => acp?.resume?.(params.id, body) ?? { ok: false, error: 'unsupported' } }),
  ]
}
