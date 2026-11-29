import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const component = fs.readFileSync(new URL('../src/ui/primitives/apple-select.jsx', import.meta.url), 'utf8')
const consumers = [
  '../src/app/fleet-view-impl.jsx',
  '../src/features/connections/sections/bots/index.jsx',
  '../src/features/workbench/handoff/handoff-sheet.jsx',
  '../src/fleet/roster.jsx',
  '../src/fleet/stage.jsx',
  '../src/fleet/echarts-suite.jsx',
  '../src/fleet/inspector.jsx',
  '../src/fleet/plugin-config.jsx',
  '../src/fleet/charts.jsx',
]

test('AppleSelect contains the Sequoia interaction surface', () => {
  for (const prop of ['value', 'options', 'onChange', 'placeholder', 'disabled', 'size', 'variant', 'align', 'searchable', 'ariaLabel', 'title', 'className']) assert.match(component, new RegExp(prop))
  for (const key of ['ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', 'Escape']) assert.match(component, new RegExp(key))
  assert.match(component, /getFleetPortalRoot/)
  assert.match(component, /createPortal/)
  assert.match(component, /--fl-bg-popover-solid/)
  assert.match(component, /strokeWidth="1.5"/)
})

test('A-2 consumers contain no native select elements', () => {
  for (const file of consumers) {
    const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.equal(source.includes('<select'), false, file)
    assert.match(source, /AppleSelect/)
  }
})
