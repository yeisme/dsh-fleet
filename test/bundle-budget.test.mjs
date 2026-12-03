import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import zlib from 'node:zlib'
test('client bundle stays within V25 tightened budget and contains zero zrender', () => {
  const code = fs.readFileSync(new URL('../client.js', import.meta.url))
  assert.ok(code.byteLength <= 2210000, `client.js raw bundle (${code.byteLength} B) exceeds V25 budget (2,210,000 B)`)
  assert.ok(zlib.gzipSync(code, { level: 6 }).byteLength <= 585000, 'client.js gzip-6 bundle exceeds V25 budget (585,000 B)')
  assert.equal(code.includes('three.cjs'), false)
  assert.equal(code.includes('zrender'), false, 'client.js must contain zero zrender after ECharts removal')
  assert.equal(fs.existsSync(new URL('../dist/client.css', import.meta.url)), false)
})
