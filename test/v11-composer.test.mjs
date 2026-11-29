import test from 'node:test'
import assert from 'node:assert/strict'
import { buildMentionDrillRoot, detectMentionTrigger, getPromptHistory, groupMentionItems, rememberPrompt, splitMentionMatch, getSlashCommands } from '../src/fleet/composer-helpers.js'

test('mention trigger opens immediately at a boundary', () => {
  assert.deepEqual(detectMentionTrigger('@com', 4), { start: 0, end: 4, query: 'com' })
  assert.equal(detectMentionTrigger('mail@example', 12), null)
})

test('mention rows use the four stable sections', () => {
  const root = buildMentionDrillRoot({ files: [{ path: 'src/main.js' }], panes: [{ id: 'p2', agent: { kind: 'codex' } }] })
  const sections = groupMentionItems(root).map((group) => group.key)
  assert.deepEqual(sections, ['文件', 'Agent 面板', 'Git / 变更', '工作区'])
})

test('prompt history is per pane and capped at twenty', () => {
  let history = new Map()
  for (let i = 0; i < 24; i += 1) history = rememberPrompt(history, 'pane-a', `prompt-${i}`)
  history = rememberPrompt(history, 'pane-b', 'other')
  assert.equal(getPromptHistory(history, 'pane-a').length, 20)
  assert.equal(getPromptHistory(history, 'pane-a')[0], 'prompt-23')
  assert.deepEqual(getPromptHistory(history, 'pane-b'), ['other'])
})

test('mention match splitting is safe for rendering', () => {
  assert.deepEqual(splitMentionMatch('composer.jsx', 'pos'), [
    { text: 'com', match: false },
    { text: 'pos', match: true },
    { text: 'er.jsx', match: false },
  ])
})

test('slash registry includes Fleet controls and agent-specific commands', () => {
  const codex = getSlashCommands('codex')
  assert.ok(codex.fleet.some((item) => item.cmd === 'review'))
  assert.ok(codex.fleet.some((item) => item.cmd === 'handoff'))
  assert.ok(codex.native.some((item) => item.cmd === 'model'))
})
