import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = fs.readFileSync(new URL('../src/features/connections/sections/acp/index.jsx', import.meta.url), 'utf8')
test('ACP form defaults enabled and uses argv/cwd/env fields', () => {
  assert.match(source, /默认启用/)
  assert.match(source, /available/)
  assert.match(source, /argv/)
  assert.match(source, /cwd/)
  assert.match(source, /env/)
  assert.match(source, /confirm: true/)
})
test('ACP form does not ship third-party command presets', () => {
  assert.equal(source.includes('claude --'), false)
  assert.equal(source.includes('codex --'), false)
  assert.match(source, /暂无预设/)
})
