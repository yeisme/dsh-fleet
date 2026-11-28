import test from 'node:test'
import assert from 'node:assert/strict'
import { privacyPreview, privacyPreviewJson, requiresConfirmation, writeOnlySecret } from '../src/features/connections/model.js'

test('notification preview is limited to privacy whitelist', () => {
  const value = privacyPreview({ event: 'blocked', project: 'demo', agent: 'reviewer', kind: 'codex', status: 'blocked', title: '关注', transcript: 'secret', command: 'rm -rf', file: 'private.txt', absPath: '/private/path' })
  assert.deepEqual(Object.keys(value).sort(), ['agent', 'event', 'kind', 'project', 'status', 'title'].sort())
  assert.equal(privacyPreviewJson(value).includes('transcript'), false)
  assert.equal(privacyPreviewJson(value).includes('/private/path'), false)
})
test('secret values are write-only metadata', () => {
  assert.deepEqual(writeOnlySecret('token-value'), { hasSecret: true })
  assert.deepEqual(writeOnlySecret(''), { hasSecret: false })
})
test('write actions require literal confirmation', () => {
  assert.equal(requiresConfirmation({ confirm: true }), true)
  assert.equal(requiresConfirmation({ confirm: 1 }), false)
  assert.equal(requiresConfirmation({}), false)
})
