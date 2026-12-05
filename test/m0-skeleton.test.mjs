import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { apply as applyHost, fleetDataDir, resolveDshHome } from '../server/index.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('M0 clean-slate skeleton', () => {
  it('built client.js respects hard size/seed/safety budgets and loads in classic sandbox', () => {
    const clientPath = path.join(ROOT, 'client.js')
    const cssPath = path.join(ROOT, 'client/styles.css')
    const code = readFileSync(clientPath, 'utf8')
    const css = readFileSync(cssPath, 'utf8')

    assert.ok(Buffer.byteLength(code, 'utf8') <= 256_000, 'client.js must stay <= 250 KB')
    assert.ok(statSync(cssPath).size <= 18_432, 'client/styles.css must stay <= 18 KB')
    assert.equal(code.includes('jsx-dev-runtime'), false, 'must compile with development: false')
    assert.equal(code.includes('backdrop-filter'), false, 'zero backdrop-filter')
    assert.equal(css.includes('backdrop-filter'), false, 'zero backdrop-filter in CSS')
    assert.equal(/<select\b/i.test(code), false, 'zero native <select>')

    let loaded = null
    const sandbox = { window: { __ModuleLoader__: { load: (m) => { loaded = m } } } }
    vm.createContext(sandbox)
    new vm.Script(code, { filename: 'client.js' }).runInContext(sandbox)
    assert.equal(loaded?.id, 'dsh-fleet')
    assert.equal(typeof loaded?.factory, 'function')

    const seeds = {
      react: {
        Component: class {},
        useEffect: () => {},
        useState: (v) => [v, () => {}],
        useRef: (v) => ({ current: v }),
        useMemo: (fn) => fn(),
        useCallback: (fn) => fn,
        useSyncExternalStore: (_s, get) => get(),
        default: { Component: class {} },
      },
      'react/jsx-runtime': { jsx: (t, p) => ({ t, p }), jsxs: (t, p) => ({ t, p }), Fragment: Symbol('f') },
      'react-dom': { createPortal: (n) => n },
      '@deepseek-ai/dsh-client-ui-primitives': { MarkdownText: () => null },
    }
    const plugin = loaded.factory((spec) => {
      if (Object.hasOwn(seeds, spec)) return seeds[spec]
      throw new Error(`unexpected require("${spec}")`)
    })
    assert.deepEqual(Object.keys(plugin).sort(), ['apply', 'inject'])
    assert.equal(typeof plugin.apply, 'function')
  })

  it('host plugin registers /plugin/fleet prefix, enforces connection auth, and isolates DSH_HOME', async () => {
    assert.equal(resolveDshHome({ DSH_HOME: '/tmp/custom-dsh' }), '/tmp/custom-dsh')
    assert.equal(fleetDataDir({ DSH_HOME: '/tmp/custom-dsh' }), '/tmp/custom-dsh/fleet-v2')

    let registered = null
    const ctx = {
      effect: (fn) => fn(),
      webServer: { register: (entry) => { registered = entry; return () => {} } },
      connection: { requestRejection: (req) => (req.headers?.['x-deny'] ? 'denied' : undefined) },
      logger: { warn: () => {} },
    }
    applyHost(ctx)
    assert.equal(registered?.kind, 'prefix')
    assert.equal(registered?.path, '/plugin/fleet')

    const call = async (url, headers = {}) => {
      let status = 0
      let body = ''
      await registered.handler(
        { method: 'GET', url, headers },
        { writeHead: (s) => { status = s }, end: (b) => { body = String(b) }, headersSent: false },
      )
      return { status, data: JSON.parse(body) }
    }

    const ok = await call('/plugin/fleet/health')
    assert.equal(ok.status, 200)
    assert.equal(ok.data.ok, true)
    assert.equal(ok.data.version, '0.2.0')

    const denied = await call('/plugin/fleet/health', { 'x-deny': '1' })
    assert.equal(denied.status, 403)

    const notFound = await call('/plugin/fleet/unknown')
    assert.equal(notFound.status, 404)
  })
})
