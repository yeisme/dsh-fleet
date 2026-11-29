import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SshMux } from '../lib/data-plane/ssh-mux.js'
import { RemoteCache } from '../lib/data-plane/remote-cache.js'

test('SshMux creates 0700 control dir, emits purpose-scoped args, and warms/exits masters', async () => {
  const tmpHome = fs.mkdtempSync(path.join('/tmp', 'fm-'))
  try {
    const calls = []
    let alive = false
    const mux = new SshMux({
      home: tmpHome,
      platform: 'darwin',
      run: async (argv) => {
        calls.push(argv)
        if (argv.includes('-O') && argv.includes('check')) {
          return alive ? { ok: true, code: 0, stdout: 'Master running (pid=4242)', stderr: '' } : { ok: false, code: 255, stdout: '', stderr: 'not running' }
        }
        if (argv.includes('-fN')) {
          alive = true
          return { ok: true, code: 0, stdout: '', stderr: '' }
        }
        if (argv.includes('-O') && argv.includes('exit')) {
          alive = false
          return { ok: true, code: 0, stdout: '', stderr: '' }
        }
        return { ok: true, code: 0, stdout: '', stderr: '' }
      },
    })

    assert.equal(mux.ensureDir(), true)
    const dirMode = fs.statSync(path.join(tmpHome, '.dsh', 'fleet', 'ssh')).mode & 0o777
    assert.equal(dirMode, 0o700)

    const execArgs = mux.args('dev@air.example', 'exec')
    assert.ok(execArgs.includes('ControlMaster=auto'))
    assert.ok(execArgs.some((a) => a.startsWith('ControlPersist=')))

    const interArgs = mux.args('dev@air.example', 'interactive')
    assert.ok(interArgs.includes('ControlMaster=no'))
    assert.ok(interArgs.some((a) => a.startsWith('ControlPath=') && !a.endsWith('=none')))

    const warmed = await mux.warm('dev@air.example')
    assert.equal(warmed.ok, true)
    assert.equal(warmed.alive, true)
    assert.equal(warmed.pid, 4242)

    const exited = await mux.exit('dev@air.example')
    assert.equal(exited.ok, true)
    assert.equal(mux.stats().masters.length, 0)
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true })
  }
})

test('RemoteCache coalesces concurrent inflight fetches, serves SWR stale values, and invalidates by prefix', async () => {
  let now = 1000
  const cache = new RemoteCache({ now: () => now, maxEntries: 4 })
  let calls = 0
  const loader = async () => {
    calls += 1
    await new Promise((r) => setTimeout(r, 10))
    return { v: calls }
  }

  const [a, b] = await Promise.all([
    cache.get('host:a', loader, { ttlMs: 100, swrMs: 200 }),
    cache.get('host:a', loader, { ttlMs: 100, swrMs: 200 }),
  ])
  assert.equal(calls, 1)
  assert.deepEqual(a, { v: 1 })
  assert.deepEqual(b, { v: 1 })
  assert.equal(cache.stats().coalesced, 1)

  now = 1050
  const hit = await cache.get('host:a', loader, { ttlMs: 100, swrMs: 200 })
  assert.equal(calls, 1)
  assert.deepEqual(hit, { v: 1 })

  now = 1150
  const stale = await cache.get('host:a', loader, { ttlMs: 100, swrMs: 200 })
  assert.deepEqual(stale, { v: 1 })
  assert.equal(cache.stats().staleHits, 1)
  await new Promise((r) => setTimeout(r, 25))
  assert.equal(calls, 2)

  cache.invalidate('host:')
  assert.equal(cache.stats().size, 0)
})
