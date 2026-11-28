import test from 'node:test'
import assert from 'node:assert/strict'
import { runDeliveryAction } from '../lib/fleet/git-inspector.js'

test('delivery push never adds force or hook bypass flags', async () => {
  const calls = []
  const spawn = (cmd, args) => {
    calls.push([cmd, ...args])
    const listeners = new Map()
    const child = { stdout: { on() {} }, stderr: { on() {} }, once(name, fn) { listeners.set(name, fn); if (name === 'close') queueMicrotask(() => fn(0)) }, kill() {} }
    return child
  }
  const result = await runDeliveryAction('/workspace', { action: 'push', confirm: true }, { spawn })
  assert.equal(result.ok, true)
  const argv = calls.flat().join(' ')
  for (const forbidden of ['--no-verify', '-n', '--force', '-D']) assert.equal(argv.includes(forbidden), false)
})
