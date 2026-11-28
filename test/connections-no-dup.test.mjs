import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
test('legacy drawers are thin quick-sheet adapters', () => {
  const source = read('src/features/connections/legacy-drawers.jsx')
  assert.equal((source.match(/<ConnectionsQuickSheet/g) || []).length, 2)
  assert.equal(source.includes('function buildBotCurlSnippet'), false)
})
test('connections panel has one hub export and no bare fetch', () => {
  const source = read('src/fleet/connections-panel.jsx')
  assert.equal((source.match(/fetch\s*\(/g) || []).length, 0)
  assert.match(source, /ConnectionsView as ConnectionsHub/)
})
test('plugin config has no bare fetch', () => {
  assert.equal((read('src/fleet/plugin-config.jsx').match(/fetch\s*\(/g) || []).length, 0)
})
test('settings shell has five sections and 224px sidebar token', () => {
  const model = read('src/features/connections/model.js')
  const css = read('src/ui/styles/13-connections.css')
  for (const id of ['herdr', 'ssh', 'acp', 'bots', 'toolchain']) assert.ok(model.includes(`id: '${id}'`))
  assert.match(css, /grid-template-columns:224px/)
})
