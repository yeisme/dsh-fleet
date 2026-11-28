import { defineRoute } from '../router.js'
import { runProcess } from '../../core/proc.js'
import { homedir } from 'node:os'

export const domain = 'toolchain'
const cache = new Map()

export function registerRoutes() {
  const probe = async ({ url } = {}) => {
    const now = Date.now()
    const force = url?.searchParams?.get('force') === '1'
    if (!force && cache.get('local')?.expires > now) return cache.get('local').value
    const specs = [
      ['herdr', '--version'],
      ['git', '--version'],
      ['gh', '--version'],
      ['ssh', '-V'],
      ['node', '--version'],
    ]
    const results = await Promise.all(specs.map(async ([name, flag]) => {
      const path = [homedir() + '/.local/bin', '/opt/homebrew/bin', '/usr/local/bin', process.env.PATH || ''].filter(Boolean).join(':')
      const r = await runProcess([name, flag], { timeoutMs: 5000, env: { ...process.env, PATH: path } })
      const line = String(r.stdout || r.stderr || '').split(/\r?\n/).find((l) => l.trim()) || null
      return { name, ok: r.ok || (name === 'ssh' && Boolean(line)), version: line }
    }))
    const value = {
      ok: true,
      tools: results,
      attach: results.find((x) => x.name === 'herdr')?.ok === true,
    }
    cache.set('local', { expires: now + 60000, value })
    return value
  }
  return [
    defineRoute({ method: 'GET', path: '/plugin/fleet/toolchain', handler: probe }),
    defineRoute({ method: 'POST', path: '/plugin/fleet/toolchain/probe', handler: () => probe({ url: new URL('http://localhost/?force=1') }) }),
  ]
}
