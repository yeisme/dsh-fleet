import test from 'node:test'
import assert from 'node:assert/strict'
import { composerMode } from '../src/features/workbench/composer/mode.js'

test('composerMode covers editable, readonly, and offline', () => {
  assert.equal(composerMode({ id: 'p', isAgent: true }, 'all').kind, 'editable')
  assert.equal(composerMode({ id: 'p', isAgent: true }, 'read-only').kind, 'readonly')
  assert.equal(composerMode({ id: 'p', isAgent: true, status: 'exited' }, 'all').kind, 'offline')
  assert.equal(composerMode({ id: 'p', isAgent: true }, 'all', { attachActive: true }).reason, 'attach')
})

test('only editor contains a textarea', async () => {
  const { readFile } = await import('node:fs/promises')
  for (const file of ['src/features/workbench/composer/mode.js', 'src/features/workbench/composer/composer-view.jsx', 'src/features/workbench/composer/mention-popover.jsx', 'src/features/workbench/composer/command-popover.jsx']) assert.doesNotMatch(await readFile(file, 'utf8'), /<(textarea|input)\b/)
  assert.match(await readFile('src/features/workbench/composer/composer-editor.jsx', 'utf8'), /<textarea\b/)
})

test('readonly mode exposes a stable reason', () => {
  const mode = composerMode({ id: 'p', isAgent: true }, 'read-only')
  assert.equal(mode.reason, 'policy-read-only')
  assert.match(mode.label, /只读/)
})
