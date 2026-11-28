import { defineRoute } from '../router.js'
export const domain = 'machines'
export function registerRoutes(deps = {}) {
  const manager = deps.remoteManager ?? deps.machineRegistry
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/machines', handler: async () => ({ ok: true, machines: await manager?.listMachines?.() ?? [], pool: deps.dataPlane?.pool?.stats?.('local') ?? null }) }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/machines/diagnose', body: { schema: (v) => v && typeof v === 'object' }, handler: async ({ body }) => manager?.diagnoseMachine?.(body.label, { steps: ['ssh','herdr','git','toolchain'] }) ?? { ok: false, error: 'unsupported' } }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/machines/:label/pool/reset', body: { schema: (v) => v && typeof v === 'object' }, handler: async ({ params }) => deps.dataPlane?.pool?.resetPool?.(params.label) ?? { ok: false, error: 'unsupported' } }),
  ]
}
