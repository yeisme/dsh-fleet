import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

describe('V25 Phase 3B: Legacy 3D & ECharts Removal Guard', () => {
  it('verifies Three.js and ECharts/zrender are absent from client.js', () => {
    const bundle = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
    assert.equal(bundle.includes('three.cjs'), false)
    assert.equal(bundle.includes('zrender'), false)
    assert.equal(fs.existsSync(new URL('../src/fleet/chart-options.js', import.meta.url)), false)
  })
})
