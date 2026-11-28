import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import zlib from 'node:zlib'
test('client bundle stays within W1 budget', () => {
  const code = fs.readFileSync(new URL('../client.js', import.meta.url))
  assert.ok(code.byteLength <= 3145728, 'client.js raw bundle exceeds 3 MiB')
  assert.ok(zlib.gzipSync(code, { level: 6 }).byteLength <= 891290, 'client.js gzip-6 bundle exceeds 0.85 MiB')
  assert.equal(code.includes('three.cjs'), false)
  assert.equal(fs.existsSync(new URL('../dist/client.css', import.meta.url)), false)
})
