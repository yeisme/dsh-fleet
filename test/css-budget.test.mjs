import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
test('modular CSS stays within budget', () => {
  const files = fs.readdirSync(new URL('../src/ui/styles/', import.meta.url)).filter((file) => file.endsWith('.css'))
  const bytes = files.reduce((sum, file) => sum + fs.statSync(new URL('../src/ui/styles/' + file, import.meta.url)).size, 0)
  assert.ok(bytes <= 175 * 1024, 'CSS exceeds 175 KiB')
})
