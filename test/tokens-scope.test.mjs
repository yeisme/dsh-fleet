import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
test('DSW tokens are scoped to 00-tokens.css', () => {
  const dir = new URL('../src/ui/styles/', import.meta.url)
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.css') && name !== '00-tokens.css')) assert.equal(fs.readFileSync(new URL(file, dir), 'utf8').includes('--dsw-'), false, file)
})
