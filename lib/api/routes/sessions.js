import { defineRoute } from '../router.js'
export const domain = 'sessions'
export function registerRoutes(deps = {}) {
  const store = deps.memory?.store ?? deps.memory
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/sessions', handler: ({ url }) => url.searchParams.get('archived') === '1' ? (store?.sessions?.(Number(url.searchParams.get('limit') ?? 50)) ?? []) : [] }),
    defineRoute({ method: 'GET', path: '/plugin/fleet/sessions/search', handler: ({ url }) => store?.searchSessions?.(url.searchParams.get('q') ?? '', Number(url.searchParams.get('limit') ?? 20)) ?? [] }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/sessions/:id/resume', handler: ({ params, body }) => { if (body?.dryRun !== true && body?.confirm !== true) throw Object.assign(new Error('confirm must be true'), { status: 400, reason: 'confirm-required' }); return deps.service?.resumeSession?.(params.id, body) ?? { ok: true, sessionId: params.id, dryRun: body?.dryRun === true } } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/sessions/:id/fork', handler: ({ params, body }) => { if (body?.dryRun !== true && body?.confirm !== true) throw Object.assign(new Error('confirm must be true'), { status: 400, reason: 'confirm-required' }); return deps.service?.forkSession?.(params.id, body) ?? { ok: true, sessionId: params.id, fork: true, dryRun: body?.dryRun === true } } }),
    defineRoute({ method: 'DELETE', path: '/plugin/fleet/sessions/:id', policy: { confirm: true }, handler: ({ params }) => ({ ok: store?.deleteSession?.(params.id) ?? false }) }),
  ]
}
