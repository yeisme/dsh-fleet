import { defineRoute } from '../router.js'
import { runProcess } from '../../core/proc.js'
export const domain = 'toolchain'
const cache = new Map()
export function registerRoutes(deps = {}) {
  const probe = async () => { const now = Date.now(); if (cache.get('local')?.expires > now) return cache.get('local').value; const names = ['herdr','git','gh','ssh','node']; const results = await Promise.all(names.map(async (name) => { const r = await runProcess(name, ['--version'], { timeoutMs: 5000 }); return { name, ok: r.ok, version: String(r.stdout || r.stderr).split(/\r?\n/)[0] || null } })); const value = { ok: true, tools: results, attach: results.find((x) => x.name === 'herdr')?.ok === true }; cache.set('local', { expires: now + 60000, value }); return value }
  return [defineRoute({ method: 'GET', path: '/plugin/fleet/toolchain', handler: probe }), defineRoute({ method: 'POST', path: '/plugin/fleet/toolchain/probe', handler: probe })]
}
