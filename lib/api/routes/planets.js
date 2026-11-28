import { defineRoute } from '../router.js'
import { derivePlanets } from '../../../shared/contracts/planet-kernel.js'
export const domain = 'planets'
export function registerRoutes(deps = {}) {
  const state = () => deps.service?.state?.() ?? deps.state?.snapshot ?? {}
  const module = deps.planets ?? {}
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/planets', handler: () => module.snapshot?.() ?? derivePlanets(state(), { source: 'server' }) }),
    defineRoute({ method: 'GET', path: '/plugin/fleet/planets/history', handler: ({ url }) => module.history?.({ window: url.searchParams.get('window') ?? '1h', step: Number(url.searchParams.get('step') ?? 30) }) ?? [] }),
  ]
}
