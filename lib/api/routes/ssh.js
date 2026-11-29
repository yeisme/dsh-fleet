import { defineRoute } from '../router.js'
export const domain = 'ssh'
export function registerRoutes(deps = {}) {
  const mux = deps.sshMux
  const cache = deps.remoteCache
  const pool = deps.dataPlane?.pool
  const manager = deps.remoteManager
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/connections/ssh', handler: async () => {
      const machines = await manager?.listMachines?.() ?? []
      const hosts = await Promise.all(machines.map(async (host) => ({ label: host.label, target: host.target, master: mux?.stats?.().masters?.find((m) => m.target === host.target) ?? { alive: false, pid: null }, pool: pool?.stats?.(host.target) ?? null, caps: pool?.capabilities ? await pool.capabilities(host.target) : null, lastLatencyMs: host.rttMs ?? null, lastError: host.lastError ?? null })))
      return { ok: true, mux: mux?.stats?.() ?? null, hosts, cache: cache?.stats?.() ?? null, pty: { sessions: deps.ptyBridge?.list?.().length ?? 0, backend: 'dsh-subprocess' } }
    }}),
    defineRoute({ method: 'POST', path: '/plugin/fleet/connections/ssh/reset', body: { schema: (v) => v && typeof v === 'object' }, handler: async ({ body }) => {
      const host = (await manager?.getMachineInfo?.(body.label)) ?? null
      if (!host?.target) return { ok: false, error: 'unknown-machine' }
      const closed = await mux?.exit?.(host.target)
      cache?.invalidate?.('*:' + body.label + ':')
      await pool?.resetPool?.(host.target)
      return { ok: true, label: body.label, closed: closed?.ok === true }
    }}),
    defineRoute({ method: 'POST', path: '/plugin/fleet/connections/ssh/warm', body: { schema: (v) => v && typeof v === 'object' }, handler: async ({ body }) => {
      const host = (await manager?.getMachineInfo?.(body.label)) ?? null
      if (!host?.target) return { ok: false, error: 'unknown-machine' }
      return { ok: true, label: body.label, ...(await mux?.warm?.(host.target) ?? { alive: false, reused: false }) }
    }}),
  ]
}
