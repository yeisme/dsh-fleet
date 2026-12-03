import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

describe('V25 Phase 3B: ECharts Suite & Chart Wall Removed', () => {
  it('ensures chart-options.js, echarts-suite.jsx, and charts.jsx are deleted and client.js has zero zrender', () => {
    assert.equal(fs.existsSync(new URL('../src/fleet/chart-options.js', import.meta.url)), false)
    assert.equal(fs.existsSync(new URL('../src/fleet/echarts-suite.jsx', import.meta.url)), false)
    assert.equal(fs.existsSync(new URL('../src/fleet/charts.jsx', import.meta.url)), false)
    const bundle = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
    assert.equal(bundle.includes('zrender'), false, 'client.js must contain zero zrender')
  })
})
