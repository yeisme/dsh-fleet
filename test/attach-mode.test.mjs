import test from 'node:test'
import assert from 'node:assert/strict'
import { attachCapability } from '../src/features/workbench/attach/capability.js'
import { readFile } from 'node:fs/promises'

test('attach capability gate', () => {
  assert.equal(attachCapability({ pty: { agentAttach: true } }), true)
  assert.equal(attachCapability({ pty: { agentAttach: false } }), false)
})

test('attach terminal marker and no bare fetch in owned files', async () => {
  assert.match(await readFile('src/features/workbench/attach/attach-view.jsx', 'utf8'), /data-fleet-terminal/)
  for (const file of ['src/fleet/composer.jsx', 'src/fleet/composer-helpers.js', 'src/fleet/xterm-terminal.jsx', 'src/fleet/interactive-tui.jsx']) assert.doesNotMatch(await readFile(file, 'utf8'), /globalThis\\.fetch/)
})
