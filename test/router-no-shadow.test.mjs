import test from 'node:test'
import assert from 'node:assert/strict'
import { collectApiRoutes } from '../lib/api/routes/index.js'
import { V2_PATHS } from '../lib/fleet/v2-http.js'
import { FLEET_PATHS } from '../lib/http.js'
import { MACHINES_PATHS } from '../lib/fleet/machines-http.js'

test('router has no shadow paths for exact Fleet routes', () => {
  const routes = collectApiRoutes({})
  const exact = new Set([...Object.values(V2_PATHS), ...Object.values(FLEET_PATHS), ...Object.values(MACHINES_PATHS)])
  assert.deepEqual(routes.map((route) => route.path).filter((path) => exact.has(path)), [])
})
