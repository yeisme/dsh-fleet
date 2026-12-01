import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const stylesDir = new URL('../src/ui/styles/', import.meta.url)
const read = (name) => fs.readFileSync(new URL(name, stylesDir), 'utf8')

test('V12 opaque surface tokens use solid backgrounds', () => {
  const tokens = read('00-tokens.css')
  assert.doesNotMatch(tokens, /--fl-bg-(panel|sheet|popover):rgba\(/)
  assert.match(tokens, /--fl-bg-panel:#fff/)
  assert.match(tokens, /--fl-bg-sheet:#f8f9fb/)
  assert.match(tokens, /--fl-bg-panel:#1a1b20/)
  assert.match(tokens, /--fl-bg-sheet:#222329/)
})

test('V12 target styles contain no backdrop filters', () => {
  for (const name of ['00-tokens.css', '01-surfaces.css', '12-workbench.css', '13-connections.css']) {
    assert.doesNotMatch(read(name), /backdrop-filter/i, name)
  }
})

test('Ovis terminal chrome selectors are defined', () => {
  const workbench = read('12-workbench.css')
  for (const selector of ['.dsh-fleet-ovis-tabs', '.dsh-fleet-ovis-keybar', '.dsh-fleet-ovis-key']) {
    assert.match(workbench, new RegExp(selector.replaceAll('.', '\\.'), 'i'), selector)
  }
})

test('the style directory keeps thirteen CSS files within the V12 budget', () => {
  const files = fs.readdirSync(stylesDir).filter((file) => file.endsWith('.css'))
  assert.equal(files.length, 13)
  const bytes = files.reduce((sum, file) => sum + fs.statSync(path.join(stylesDir.pathname, file)).size, 0)
  assert.ok(bytes <= 215 * 1024, `CSS exceeds 215 KiB (${bytes} B)`)
})
