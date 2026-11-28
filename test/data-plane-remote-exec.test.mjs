import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecPool, RemoteBusyError, repoFingerprint } from '../lib/data-plane/remote-exec.js'

test('RemoteExecPool bounds a host and uses ControlMaster', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const calls = []
  const pool = new RemoteExecPool({ maxConcurrency: 1, maxQueue: 0, run: async (...args) => { calls.push(args); await gate; return { ok: true, stdout: '', stderr: '', code: 0 } } })
  const first = pool.exec('user@example.com', ['--', 'printf', 'ok'])
  await new Promise((resolve) => setTimeout(resolve, 5))
  await assert.rejects(pool.exec('user@example.com', ['--', 'printf', 'busy']), RemoteBusyError)
  release()
  await first
  assert.ok(calls[0][1].includes('ControlMaster=auto'))
  assert.equal(repoFingerprint('HTTPS://Git.Example/Org/Repo.git'), repoFingerprint('git@git.example:org/repo'))
})
