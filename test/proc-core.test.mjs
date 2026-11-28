import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runProcess, shellSingleQuote } from '../lib/core/proc.js'

test('runProcess uses argv and stdin without a shell', async () => {
  const result = await runProcess([process.execPath, '-e', 'process.stdout.write(process.argv[1]); process.stderr.write("e")', 'a b'], { stdin: 'x' })
  assert.equal(result.ok, true)
  assert.equal(result.stdout, 'a b')
  assert.equal(result.stderr, 'e')
  assert.equal(shellSingleQuote("a'b"), "'a'\\''b'")
})

test('runProcess reports truncation and deterministic timeout', async () => {
  const truncated = await runProcess([process.execPath, '-e', 'process.stdout.write("123456")'], { maxBytes: 3 })
  assert.equal(truncated.stdout, '123')
  assert.equal(truncated.truncated, true)
  const timedOut = await runProcess([process.execPath, '-e', 'setTimeout(() => {}, 1000)'], { timeoutMs: 20 })
  assert.equal(timedOut.timedOut, true)
  assert.equal(timedOut.ok, false)
})
