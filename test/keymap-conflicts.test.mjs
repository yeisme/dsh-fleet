import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('composer key chords use plus separators', async () => {
  const source = await readFile('src/features/workbench/composer/commands.js', 'utf8')
  assert.doesNotMatch(source, /ctrl-c|shift-tab|cmd-enter|shift-enter/)
})

test('command parser accepts slash names and arguments', async () => {
  const { parseCommand } = await import('../src/features/workbench/composer/commands.js')
  const parsed = parseCommand('/handoff @pane:demo')
  assert.equal(parsed.command, 'handoff')
  assert.equal(parsed.args, '@pane:demo')
})
