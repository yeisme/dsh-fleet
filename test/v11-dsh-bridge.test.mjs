import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = fs.readFileSync(new URL('../src/ui/dsh-bridge.jsx', import.meta.url), 'utf8')

test('DSH bridge exposes the lazy primitive contract', () => {
  for (const name of ['getDshPrimitives', 'hasDshPrimitive', 'getDshPrimitive', 'rankByNameSafe', 'DshMarkdown', 'DshCodeBlock', 'DshDiffBlock', 'DshJsonTree', 'DshImageLightbox', 'DshDraggableImage', 'DshZoomControls', 'DshReferenceChip', 'DshMenu', 'DshMenuSurface', 'DshSegmentedControl', 'DshTooltip', 'DshSwitch', 'DshRiskConfirmation', 'DshFileTypeIcon']) assert.match(source, new RegExp('export function ' + name + '\\b'))
  assert.match(source, /try \{\s*primitiveCache = require\('@deepseek-ai\/dsh-client-ui-primitives'\)/)
  assert.match(source, /catch \{\s*primitiveCache = null/)
  assert.match(source, /MarkdownDelegateProvider/)
  assert.match(source, /rankByName/)
})

test('bridge does not eagerly import the host-only primitive package', () => {
  assert.equal(source.includes("from '@deepseek-ai/dsh-client-ui-primitives'"), false)
})
