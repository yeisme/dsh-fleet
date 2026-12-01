import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
test('portal dark tokens are rooted in the shared token module', () => {
  const css = fs.readFileSync(new URL('../src/ui/styles/00-tokens.css', import.meta.url), 'utf8')
  assert.match(css, /data-fl-portal/)
  assert.equal(fs.readdirSync(new URL('../src/ui/styles/', import.meta.url)).filter((f) => f.endsWith('.css')).length, 13)
})
