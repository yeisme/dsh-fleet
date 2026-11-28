import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMention, resolveMention } from '../src/features/workbench/composer/mentions.js'
import { interceptCommand, sendWithRevision } from '../src/features/workbench/composer/commands.js'

test('mention parsing and file resolution', async () => {
  assert.equal(parseMention('@file:README.md').kind, 'file')
  const result = await resolveMention({ kind: 'file', query: 'README.md' }, { paneId: 'p', files: { resolveFile: async () => ({ ok: true, resolved: { relPath: 'README.md' } }) } })
  assert.equal(result.text, '@README.md')
})

test('pane, git, and blueprint mentions', async () => {
  assert.equal((await resolveMention({ kind: 'pane', query: 'p2' }, { panes: [{ id: 'p2', screen: { text: 'a\\nb' } }] })).external, true)
  assert.equal((await resolveMention({ kind: 'git', query: 'diff' }, { paneId: 'p', git: { getGitContext: async () => ({ ok: true, diff: 'diff' }) } })).text, 'diff')
  assert.equal((await resolveMention({ kind: 'blueprint', query: 'demo' }, { blueprints: { getBlueprints: async () => ({ blueprints: [{ id: 'b', name: 'demo' }] }) } })).card, true)
})

test('intercepts exactly four commands and preserves others', () => {
  for (const command of ['fleet', 'handoff', 'spawn', 'compact']) assert.equal(interceptCommand('/' + command).intercepted, true)
  assert.equal(interceptCommand('/unknown arg').intercepted, false)
  assert.equal(interceptCommand('//fleet').escaped, true)
})

test('409 screen changed never retries', async () => {
  let calls = 0
  const result = await sendWithRevision(async () => { calls += 1; return { status: 409, reason: 'screen-changed' } }, { expectRevision: 1 })
  assert.equal(calls, 1)
  assert.equal(result.needsConfirmation, true)
  assert.equal(result.retried, false)
})

test('file inline expansion is capped and redacted', async () => {
  const result = await resolveMention({ kind: 'file', query: 'a.env', inline: true }, { paneId: 'p', files: { resolveFile: async () => ({ ok: true, resolved: { relPath: 'a.env', size: 5 }, }), getFilePreview: async () => ({ content: 'token=secret' }) } })
  assert.match(result.text, /已脱敏/)
})

test('unknown commands pass through verbatim', () => {
  const parsed = interceptCommand('/custom --flag')
  assert.equal(parsed.intercepted, false)
  assert.equal(parsed.value, '/custom --flag')
})

test('unsupported spawn kind is disabled', () => {
  const parsed = interceptCommand('/spawn unknown', { supportedKinds: ['claude'] })
  assert.equal(parsed.disabled, true)
  assert.equal(parsed.reason, 'unsupported-kind')
})

test('compact is disabled for unsupported native agents', () => {
  assert.equal(interceptCommand('/compact', { agentKind: 'custom' }).reason, 'agent-does-not-support-compact')
})

test('blueprint mention remains a card result', async () => {
  const result = await resolveMention({ kind: 'blueprint', query: 'missing' }, { blueprints: { getBlueprints: async () => ({ blueprints: [] }) } })
  assert.equal(result.card, true)
  assert.equal(result.ok, false)
})

test('pane mention is limited to the last forty lines', async () => {
  const text = Array.from({ length: 50 }, (_, index) => String(index)).join(String.fromCharCode(10))
  const result = await resolveMention({ kind: 'pane', query: 'p' }, { panes: [{ id: 'p', screen: { text } }] })
  assert.equal(result.text.split(String.fromCharCode(10)).length, 40)
})
