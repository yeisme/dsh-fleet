import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
test('fleet text tokens are defined for both themes', () => {
  const css = fs.readFileSync(new URL('../src/ui/styles/00-tokens.css', import.meta.url), 'utf8')
  assert.match(css, /--fl-text-1/)
  assert.match(css, /--fl-text-2/)
})
