import { defineRoute } from '../router.js'
export const domain = 'telemetry'
export function registerRoutes(deps = {}) { return [defineRoute({ method: 'GET', path: '/plugin/fleet/telemetry', handler: ({ url }) => deps.planets?.telemetry?.({ scope: url.searchParams.get('scope') ?? 'all' }) ?? deps.telemetry?.snapshot?.() ?? { ok: true, points: [] } })] }
