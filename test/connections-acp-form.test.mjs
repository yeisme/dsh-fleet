import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = fs.readFileSync(new URL('../src/features/connections/sections/acp/index.jsx', import.meta.url), 'utf8')
test('ACP form is opt-in and uses argv/cwd fields', () => {
  assert.match(source, /默认关闭/)
  assert.match(source, /argv/)
  assert.match(source, /cwd/)
  assert.match(source, /confirm: true/)
})
test('ACP form does not ship third-party command presets', () => {
  assert.equal(source.includes('claude --'), false)
  assert.equal(source.includes('codex --'), false)
  assert.match(source, /仅使用用户预设/)
})
