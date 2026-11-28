import test from 'node:test'
import assert from 'node:assert/strict'
import { SessionDisambiguator } from '../lib/data-plane/session-disambiguator.js'

test('ambiguous same-cwd sessions are never guessed', () => {
  const result = new SessionDisambiguator().resolve({ id: 'p1', cwd: '/workspace', pid: 42 }, [{ path: 'a.jsonl', cwd: '/workspace' }, { path: 'b.jsonl', cwd: '/workspace' }])
  assert.equal(result.sessionConfidence, 'ambiguous')
  assert.equal(result.transcript, null)
})
