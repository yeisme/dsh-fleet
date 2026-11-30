import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PTY_MODES, buildPtyCommandSpec, resolveLocalCwd, validatePtyRequest, PtyBridge } from '../lib/fleet/pty-bridge.js'

test('V12 PTY modes are local-only and reject SSH modes', () => {
  assert.deepEqual(PTY_MODES, ['shell', 'herdr-attach'])
  for (const mode of ['ssh-shell', 'ssh-herdr']) {
    const result = validatePtyRequest({ mode })
    assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: 'invalid-request' })
  }
})

test('local cwd expands home and falls back safely for missing remote paths', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-home-'))
  const work = path.join(home, 'work')
  fs.mkdirSync(work)
  try {
    assert.deepEqual(resolveLocalCwd('~', home), { cwd: home, fallback: false, requestedCwd: '~' })
    assert.deepEqual(resolveLocalCwd('~/work', home), { cwd: work, fallback: false, requestedCwd: '~/work' })
    assert.deepEqual(resolveLocalCwd('/srv/remote-worktree/deleted', home), { cwd: home, fallback: true, requestedCwd: '/srv/remote-worktree/deleted' })
    assert.throws(() => resolveLocalCwd('/tmp/bad\npath', home), /control or newline/)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('local shell and herdr attach specs are shell false', () => {
  const shell = buildPtyCommandSpec({ mode: 'shell', cwd: '/tmp', shell: '/bin/sh' })
  const herdr = buildPtyCommandSpec({ mode: 'herdr-attach', cwd: '/tmp', herdrBin: '/bin/herdr', session: 'demo' })
  assert.equal(shell.shell, false)
  assert.equal(herdr.shell, false)
  assert.deepEqual(shell.argv, ['/bin/sh', '-l'])
  assert.deepEqual(herdr.argv, ['/bin/herdr', 'session', 'attach', 'demo'])
})

test('PtyBridge open reports cwd fallback metadata', async () => {
  const bridge = new PtyBridge({
    policy: { write: 'all' },
    home: '/tmp',
    spawnPty: () => ({ onData() { return () => {} }, onExit() { return () => {} }, async write() {}, async resize() {}, async terminate() {} }),
    gcIntervalMs: 60_000,
  })
  try {
    const result = await bridge.open({ mode: 'shell', cwd: '/srv/remote-worktree/missing', policy: { write: 'all' } })
    assert.equal(result.ok, true)
    assert.equal(result.cwd, '/tmp')
    assert.equal(result.cwdFallback, true)
    assert.equal(result.requestedCwd, '/srv/remote-worktree/missing')
  } finally {
    await bridge.closeAll()
  }
})

test('removed remote cwd diagnostic is absent from PTY source', async () => {
  const source = await fs.promises.readFile(new URL('../lib/fleet/pty-bridge.js', import.meta.url), 'utf8')
  assert.equal(source.includes('dsh-fleet: remote cwd unavailable'), false)
})
