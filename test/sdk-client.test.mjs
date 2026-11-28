import test from 'node:test'
import assert from 'node:assert/strict'
import { createFleetApiClient } from '../src/sdk/fleet-api-client.js'
import { FixtureAdapter } from '../src/sdk/adapters/fixture.js'
import { HttpAdapter, resolveFleetBase } from '../src/sdk/adapters/http.js'

test('http and fixture adapters expose the same client domain surface', () => {
  const fixture = createFleetApiClient({ adapter: new FixtureAdapter({ scenario: 'busy', delta: 0 }) })
  const http = createFleetApiClient({ adapter: new HttpAdapter({ fetchImpl: async () => ({ status: 200, json: async () => ({ ok: true }) }) }) })
  for (const name of Object.keys(fixture)) {
    if (name === 'adapter') continue
    assert.equal(typeof fixture[name], 'object')
    assert.deepEqual(Object.keys(fixture[name]).sort(), Object.keys(http[name]).sort(), name)
  }
})

test('resolveFleetBase normalizes origins and paths', () => {
  assert.equal(resolveFleetBase(), '/plugin/fleet')
  assert.equal(resolveFleetBase('https://example.invalid/'), 'https://example.invalid/plugin/fleet')
  assert.equal(resolveFleetBase('/plugin/fleet/'), '/plugin/fleet')
})
