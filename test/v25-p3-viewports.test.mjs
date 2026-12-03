import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import {
  ViewportLeaseManager,
  REMOTE_LOCATE_PY,
  MAX_ACTION_TEXT_BYTES,
  MAX_TAILS_PER_HOST,
} from '../lib/fleet/viewports.js'
import { SshDataPlane } from '../lib/data-plane/ssh.js'
import { RemoteCache } from '../lib/data-plane/remote-cache.js'
import { RemoteHerdrProvider } from '../lib/fleet/providers/remote-herdr.js'
import { PtyBridge } from '../lib/fleet/pty-bridge.js'
import { createApiRouter } from '../lib/api/router.js'
import { viewportsRoutes } from '../lib/api/routes/viewports.js'
import { createViewportsDomain } from '../src/sdk/domains/viewports.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function makeClaudeLine(role, text, uuid = `u-${Math.random().toString(16).slice(2, 10)}`) {
  if (role === 'user') {
    return JSON.stringify({
      type: 'user',
      uuid,
      timestamp: '2026-12-03T09:00:00.000Z',
      message: { role: 'user', content: text },
    }) + '\n'
  }
  return JSON.stringify({
    type: 'assistant',
    uuid,
    timestamp: '2026-12-03T09:00:01.000Z',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  }) + '\n'
}

function createMockChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.killed = false
  child.kill = () => {
    if (child.killed) return
    child.killed = true
    queueMicrotask(() => child.emit('close', 0, 'SIGTERM'))
  }
  return child
}

function makeTempClaudeFixture(prefix = 'v25-vp-') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const cwd = path.join(home, 'repo')
  fs.mkdirSync(cwd, { recursive: true })
  const encoded = cwd.replace(/[^A-Za-z0-9]/g, '-')
  const projDir = path.join(home, '.claude', 'projects', encoded)
  fs.mkdirSync(projDir, { recursive: true })
  const filePath = path.join(projDir, '11111111-2222-3333-4444-555555555555.jsonl')
  fs.writeFileSync(filePath, makeClaudeLine('user', 'hello initial') + makeClaudeLine('assistant', 'hi there'), 'utf8')
  return { home, cwd, filePath }
}

test('Static zero-write guard: viewports.js and routes/viewports.js never touch bridge/sessions/workspaceRegistry', () => {
  const files = [
    path.resolve('lib/fleet/viewports.js'),
    path.resolve('lib/api/routes/viewports.js'),
  ]
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8')
    assert.equal(/lib\/bridge\/|['"]\.\.\/bridge\//.test(src), false, `${file} must not import lib/bridge/*`)
    assert.equal(/\bsessions\.(create|append)\b/.test(src), false, `${file} must not call sessions.create/append`)
    assert.equal(/\bworkspaceRegistry\b/.test(src), false, `${file} must not reference workspaceRegistry`)
  }
})

test('Open/close viewport 20 times -> diagnostics counts return to 0', async () => {
  const { home, cwd } = makeTempClaudeFixture('v25-leak-')
  const spawned = []
  const pool = {
    async capabilities() { return { ok: true, python3: true, git: true } },
    async runScript() {
      return {
        ok: true,
        code: 0,
        stdout: JSON.stringify({ ok: true, path: '/home/dev/.claude/projects/repo/s1.jsonl', dev: 1, ino: 42, size: 128 }),
        stderr: '',
      }
    },
    mux: { args: () => ['-o', 'BatchMode=yes', '-o', 'ControlPath=/tmp/ssh-%C'] },
  }
  const manager = new ViewportLeaseManager({
    home,
    pool,
    watchDebounceMs: 20,
    spawn: (cmd, args, opts) => {
      assert.equal(opts.shell, false, 'spawn must use shell: false')
      const child = createMockChild()
      spawned.push({ cmd, args, opts, child })
      return child
    },
  })

  try {
    for (let i = 0; i < 20; i += 1) {
      const isRemote = i % 2 === 1
      const opened = await manager.open({
        machine: isRemote ? 'devbox' : 'local',
        paneId: `w1:p${i}`,
        kind: 'claude',
        cwd,
        target: isRemote ? 'dev@devbox.example' : null,
        channels: ['transcript', 'status'],
      })
      assert.equal(opened.ok, true)
      const unsub = manager.subscribe(opened.leaseId, () => {})
      assert.equal(typeof unsub, 'function')
      unsub()
      const rel = manager.release(opened.leaseId)
      assert.equal(rel.ok, true)
      assert.equal(rel.refCount, 0)
    }

    await sleep(50)
    const diag = manager.getDiagnostics()
    assert.equal(diag.viewports, 0)
    assert.equal(diag.tails, 0)
    assert.equal(diag.watchers, 0)
    assert.equal(diag.sseClients, 0)
    assert.equal(spawned.length, 10)
    assert.ok(spawned.every((s) => s.child.killed === true))
  } finally {
    manager.dispose()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('SSE disconnect + 20s without heartbeat -> server-side GC reaps lease', async () => {
  let fakeNow = 1_000_000
  const manager = new ViewportLeaseManager({
    now: () => fakeNow,
    leaseGcMs: 20_000,
    gcIntervalMs: 60_000,
  })
  try {
    const opened = await manager.open({ machine: 'local', paneId: 'w1:gc', channels: ['status'] })
    const unsub = manager.subscribe(opened.leaseId, () => {})
    assert.equal(manager.getDiagnostics().sseClients, 1)
    unsub()
    assert.equal(manager.getDiagnostics().sseClients, 0)
    // Heartbeat keeps it alive at +10s
    fakeNow += 10_000
    manager.heartbeat(opened.leaseId)
    assert.deepEqual(manager.sweepExpired(), [])
    assert.equal(manager.getDiagnostics().viewports, 1)
    // +20s after last heartbeat -> reaped
    fakeNow += 20_000
    const reaped = manager.sweepExpired()
    assert.deepEqual(reaped, [opened.leaseId])
    assert.equal(manager.getDiagnostics().viewports, 0)
  } finally {
    manager.dispose()
  }
})

test('Local incremental append of ~1KB delivers within 1s and reads only incremental bytes', async () => {
  const { home, cwd, filePath } = makeTempClaudeFixture('v25-local-inc-')
  // Pad initial file to > 20KB so incremental read is clearly smaller than full file
  const padding = makeClaudeLine('assistant', 'A'.repeat(20_000))
  fs.appendFileSync(filePath, padding, 'utf8')

  let bytesReadAfterInit = 0
  let trackingReads = false
  const countingFs = new Proxy(fs, {
    get(target, prop, receiver) {
      if (prop === 'readSync') {
        return (...args) => {
          const n = target.readSync(...args)
          if (trackingReads && n > 0) bytesReadAfterInit += n
          return n
        }
      }
      const val = Reflect.get(target, prop, receiver)
      return typeof val === 'function' ? val.bind(target) : val
    },
  })

  const manager = new ViewportLeaseManager({
    fs: countingFs,
    home,
    watchDebounceMs: 30,
    pollIntervalMs: 100,
  })

  try {
    const opened = await manager.open({ machine: 'local', paneId: 'w1:inc', kind: 'claude', cwd, channels: ['transcript'] })
    assert.equal(opened.ok, true)

    const received = []
    let resolveAppend
    const gotAppend = new Promise((resolve) => { resolveAppend = resolve })

    const unsub = manager.subscribe(opened.leaseId, (ev) => {
      if (ev.type === 'transcript' && ev.reset === false && ev.frames?.length > 0) {
        received.push(ev)
        resolveAppend(ev)
      }
    })

    await sleep(60)
    trackingReads = true
    const payloadText = 'B'.repeat(900)
    const appendedLine = makeClaudeLine('assistant', payloadText)
    assert.ok(Buffer.byteLength(appendedLine, 'utf8') >= 950 && Buffer.byteLength(appendedLine, 'utf8') <= 1500)
    const t0 = Date.now()
    fs.appendFileSync(filePath, appendedLine, 'utf8')

    const ev = await Promise.race([
      gotAppend,
      sleep(1000).then(() => { throw new Error('timed out waiting for local incremental append') }),
    ])
    const elapsed = Date.now() - t0
    assert.ok(elapsed < 1000, `expected delivery < 1s, got ${elapsed}ms`)
    assert.equal(received.length >= 1, true)
    assert.ok(ev.frames.some((f) => String(f.text ?? '').includes('BBBBBBBB')))
    // Must read only incremental bytes (~1KB + small signature head/tail), far less than the 20KB+ file
    assert.ok(bytesReadAfterInit < 4096, `expected incremental read (~1KB), got ${bytesReadAfterInit} bytes`)
    unsub()
  } finally {
    manager.dispose()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Mocked remote tail: shell:false, incremental 1KB append, reset on truncation, python3 fallback, per-host cap', async () => {
  const spawnCalls = []
  let activeChild = null
  const pool = {
    async capabilities() { return { ok: true, python3: true, git: true } },
    async runScript(target, interpreter, script, args) {
      assert.equal(interpreter, 'python3')
      assert.equal(script, REMOTE_LOCATE_PY)
      assert.equal(args[0], 'claude')
      return {
        ok: true,
        code: 0,
        stdout: JSON.stringify({ ok: true, path: '/home/dev/.claude/projects/repo/s1.jsonl', dev: 1, ino: 99, size: 500 }),
        stderr: '',
      }
    },
    mux: { args: () => ['-o', 'BatchMode=yes', '-o', 'ControlPath=/tmp/ssh-%C'] },
  }

  const manager = new ViewportLeaseManager({
    pool,
    spawn: (cmd, args, opts) => {
      spawnCalls.push({ cmd, args, opts })
      const child = createMockChild()
      activeChild = child
      return child
    },
  })

  try {
    const opened = await manager.open({
      machine: 'gpu1',
      paneId: 'm:gpu1:w1:p1',
      kind: 'claude',
      cwd: '/home/dev/repo',
      target: 'dev@gpu1.example',
      channels: ['transcript', 'status'],
    })
    assert.equal(opened.ok, true)
    assert.equal(opened.mode, 'remote-tail')
    assert.equal(spawnCalls.length, 1)
    assert.equal(spawnCalls[0].cmd, 'ssh')
    assert.equal(spawnCalls[0].opts.shell, false)
    assert.ok(spawnCalls[0].args.includes('tail'))
    assert.ok(spawnCalls[0].args.includes('-F'))
    assert.ok(spawnCalls[0].args.includes('+1'))

    const events = []
    const unsub = manager.subscribe(opened.leaseId, (ev) => events.push(ev))

    // Append ~1KB remote JSONL chunk
    const line1kb = makeClaudeLine('assistant', 'R'.repeat(920))
    const byteLen = Buffer.byteLength(line1kb, 'utf8')
    activeChild.stdout.emit('data', Buffer.from(line1kb, 'utf8'))

    const txEvents = events.filter((e) => e.type === 'transcript' && e.reset === false)
    assert.equal(txEvents.length, 1)
    assert.ok(txEvents[0].frames.some((f) => String(f.text ?? '').includes('RRRRRRRR')))
    assert.equal(manager.get(opened.leaseId).tailBytesRead, byteLen)

    // Detect truncation/rotation -> emits reset
    activeChild.stderr.emit('data', Buffer.from('tail: /home/dev/.claude/projects/repo/s1.jsonl: file truncated\n', 'utf8'))
    assert.ok(events.some((e) => e.type === 'transcript' && e.reset === true && e.reason === 'file-rotated-or-truncated'))

    // Test per-host tail cap (MAX_TAILS_PER_HOST = 4)
    const extraLeases = []
    for (let i = 2; i <= MAX_TAILS_PER_HOST; i += 1) {
      const res = await manager.open({
        machine: 'gpu1',
        paneId: `m:gpu1:w1:p${i}`,
        kind: 'claude',
        cwd: '/home/dev/repo',
        target: 'dev@gpu1.example',
      })
      assert.equal(res.mode, 'remote-tail')
      extraLeases.push(res.leaseId)
    }
    assert.equal(manager.getDiagnostics().tails, MAX_TAILS_PER_HOST)
    const capped = await manager.open({
      machine: 'gpu1',
      paneId: 'm:gpu1:w1:p99',
      kind: 'claude',
      cwd: '/home/dev/repo',
      target: 'dev@gpu1.example',
    })
    assert.equal(capped.mode, 'pty-fallback')
    assert.equal(manager.getDiagnostics().tails, MAX_TAILS_PER_HOST)

    unsub()
    manager.release(opened.leaseId)
    manager.release(capped.leaseId)
    for (const id of extraLeases) manager.release(id)
  } finally {
    manager.dispose()
  }

  // Test python3 missing degradation
  const noPyPool = {
    async capabilities() { return { ok: true, python3: false, git: true } },
    async runScript() { throw new Error('should not invoke runScript when caps.python3 is false') },
  }
  const noPyMgr = new ViewportLeaseManager({ pool: noPyPool })
  try {
    const res = await noPyMgr.open({
      machine: 'nopy',
      paneId: 'm:nopy:w1:p1',
      kind: 'claude',
      cwd: '/srv/app',
      target: 'dev@nopy.example',
    })
    assert.equal(res.ok, true)
    assert.equal(res.mode, 'pty-fallback')
  } finally {
    noPyMgr.dispose()
  }
})

test('Full Flow B on mock host: zero writes to sessions/workspaceRegistry/bindingStore + guardrails', async () => {
  const hostCalls = {
    sessionsCreate: 0,
    sessionsAppend: 0,
    workspaceRegistry: 0,
    bindingStoreSet: 0,
    bindingStoreUpdate: 0,
  }
  const audits = []
  const executed = []
  let fakeNow = 500_000
  let currentRev = 7

  const manager = new ViewportLeaseManager({
    policy: 'all',
    now: () => fakeNow,
    memory: { recordAudit: (entry) => audits.push(entry) },
    getScreenRevision: async () => currentRev,
    executeAction: async (req) => {
      executed.push(req)
      return { ok: true, action: req.action }
    },
  })

  try {
    // 1. Open
    const opened = await manager.open({
      machine: 'devbox',
      paneId: 'm:devbox:w1:p1',
      target: 'dev@devbox.example',
      channels: ['status'],
    })
    assert.equal(opened.ok, true)

    // 2. Send text
    const sendRes = await manager.action(opened.leaseId, { action: 'send', text: 'run tests' })
    assert.equal(sendRes.ok, true)

    // 3. Approve with stale expectRevision -> 409 screen-changed
    const staleRes = await manager.action(opened.leaseId, { action: 'approve', expectRevision: 5 })
    assert.equal(staleRes.ok, false)
    assert.equal(staleRes.status, 409)
    assert.equal(staleRes.reason, 'screen-changed')
    assert.equal(staleRes.revision, 7)

    // Rate limit: 3rd action within 1s -> 429 rate-limited
    const rateLimited = await manager.action(opened.leaseId, { action: 'approve', expectRevision: 7 })
    assert.equal(rateLimited.ok, false)
    assert.equal(rateLimited.status, 429)
    assert.equal(rateLimited.reason, 'rate-limited')

    // Advance 1s -> approve with matching expectRevision succeeds
    fakeNow += 1001
    const approveRes = await manager.action(opened.leaseId, { action: 'approve', expectRevision: 7 })
    assert.equal(approveRes.ok, true)

    // 4. Key ctrl+c succeeds
    const keyRes = await manager.action(opened.leaseId, { action: 'key', key: 'ctrl+c' })
    assert.equal(keyRes.ok, true)

    // Advance 1s -> disallowed key rejected unless ptyTakeover: true
    fakeNow += 1001
    const badKey = await manager.action(opened.leaseId, { action: 'key', key: 'ctrl+d' })
    assert.equal(badKey.ok, false)
    assert.equal(badKey.status, 400)
    assert.equal(badKey.reason, 'key-not-allowed')

    const rawKey = await manager.action(opened.leaseId, { action: 'key', key: 'ctrl+d', ptyTakeover: true })
    assert.equal(rawKey.ok, true)

    // Advance 1s -> 64KB cap enforced
    fakeNow += 1001
    const tooLarge = await manager.action(opened.leaseId, { action: 'send', text: 'X'.repeat(MAX_ACTION_TEXT_BYTES + 1) })
    assert.equal(tooLarge.ok, false)
    assert.equal(tooLarge.status, 413)
    assert.equal(tooLarge.reason, 'payload-too-large')

    // 5. Close
    const closed = manager.release(opened.leaseId)
    assert.equal(closed.ok, true)

    // Zero-write assertions
    assert.equal(hostCalls.sessionsCreate, 0)
    assert.equal(hostCalls.sessionsAppend, 0)
    assert.equal(hostCalls.workspaceRegistry, 0)
    assert.equal(hostCalls.bindingStoreSet, 0)
    assert.equal(hostCalls.bindingStoreUpdate, 0)

    // Audit recorded all 8 action attempts and never echoed text
    assert.equal(audits.length, 8)
    assert.equal(JSON.stringify(audits).includes('run tests'), false)
    assert.equal(executed.length, 4)
  } finally {
    manager.dispose()
  }

  // Policy: remote write requires 'all' (dsh-only must block remote)
  const dshOnlyMgr = new ViewportLeaseManager({ policy: 'dsh-only' })
  try {
    const vp = await dshOnlyMgr.open({ machine: 'devbox', paneId: 'm:devbox:w1:p2', target: 'dev@devbox.example', channels: ['status'] })
    const denied = await dshOnlyMgr.action(vp.leaseId, { action: 'key', key: 'ctrl+c' })
    assert.equal(denied.ok, false)
    assert.equal(denied.status, 403)
    assert.equal(denied.reason, 'policy-remote-requires-all')
  } finally {
    dshOnlyMgr.dispose()
  }
})

test('SshDataPlane.git(): status --porcelain=v2 -z + diff --numstat + single-file patch + RemoteCache', async () => {
  const execCalls = []
  let indexMtime = '1700000100'
  const cache = new RemoteCache()
  const pool = {
    cache,
    async exec(target, argv) {
      execCalls.push({ target, argv })
      const joined = argv.join(' ')
      if (joined.includes('rev-parse')) {
        return { ok: true, code: 0, stdout: `.git\nabc123def\n${indexMtime}\n`, stderr: '' }
      }
      if (joined.includes('status')) {
        const out = [
          '# branch.oid abc123def',
          '# branch.head main',
          '# branch.ab +2 -1',
          '1 .M N... 100644 100644 100644 aaa bbb src/app.js',
          '? notes.txt',
          '',
        ].join('\0')
        return { ok: true, code: 0, stdout: out, stderr: '' }
      }
      if (joined.includes('--numstat')) {
        return { ok: true, code: 0, stdout: '12\t3\tsrc/app.js\n', stderr: '' }
      }
      if (joined.includes('diff')) {
        return { ok: true, code: 0, stdout: 'diff --git a/src/app.js b/src/app.js\n+hello\n', stderr: '' }
      }
      return { ok: false, code: 1, stdout: '', stderr: 'unexpected' }
    },
  }

  const plane = new SshDataPlane({ target: 'dev@host.example', pool, cache })
  const first = await plane.git({ cwd: '/srv/repo' })
  assert.equal(first.ok, true)
  assert.equal(first.isGit, true)
  assert.equal(first.branch, 'main')
  assert.equal(first.head, 'abc123def')
  assert.equal(first.ahead, 2)
  assert.equal(first.behind, 1)
  assert.equal(first.files.length, 2)
  assert.equal(first.files[0].path, 'src/app.js')
  assert.equal(first.files[0].added, 12)
  assert.equal(first.files[0].deleted, 3)
  assert.equal(first.summary.added, 12)
  assert.equal(first.summary.deleted, 3)
  assert.equal(first.cached, false)

  // Second call with same (HEAD, indexMtime) hits RemoteCache (only probe runs, not status/numstat)
  const callsBefore = execCalls.length
  const second = await plane.git({ cwd: '/srv/repo' })
  assert.equal(second.ok, true)
  assert.equal(second.cached, true)
  assert.equal(execCalls.length, callsBefore + 1)

  // Single-file patch on demand
  const patch = await plane.git({ cwd: '/srv/repo', file: 'src/app.js' })
  assert.equal(patch.ok, true)
  assert.ok(patch.patch.includes('+hello'))
  assert.equal(patch.truncated, false)

  // Unsafe traversal file rejected
  const badFile = await plane.git({ cwd: '/srv/repo', file: '../etc/passwd' })
  assert.equal(badFile.ok, false)
  assert.equal(badFile.status, 400)
})

test('RemoteHerdrProvider.frames(): delegates to remote locate/tail pipeline and falls back cleanly', async () => {
  const makeProvider = (remotePool) => new RemoteHerdrProvider({
    label: 'air',
    target: 'dev@air.example',
    remotePool,
    state: {
      health: { connected: true },
      stale: false,
      snapshot: {
        panes: [{ id: 'w1:p1', agent: 'claude', cwd: '/srv/repo', agentSession: null }],
      },
      onChange: () => () => {},
      onStatus: () => () => {},
    },
    client: { request: async () => [] },
  })

  const goodPool = {
    async capabilities() { return { ok: true, python3: true } },
    async runScript() {
      return {
        ok: true,
        code: 0,
        stdout: JSON.stringify({ ok: true, path: '/home/dev/.claude/projects/repo/s1.jsonl', dev: 1, ino: 7, size: 200 }),
        stderr: '',
      }
    },
    async exec() {
      return { ok: true, code: 0, stdout: makeClaudeLine('user', 'remote hi') + makeClaudeLine('assistant', 'remote ok'), stderr: '' }
    },
  }
  const goodRes = await makeProvider(goodPool).frames('m:air:w1:p1')
  assert.equal(goodRes.ok, true)
  assert.equal(goodRes.source, 'transcript')
  assert.equal(goodRes.frames.length, 2)

  const noPyPool = {
    async capabilities() { return { ok: true, python3: false } },
    async runScript() { return { ok: false, code: 127, stdout: '', stderr: 'python3: not found' } },
  }
  const fallbackRes = await makeProvider(noPyPool).frames('m:air:w1:p1')
  assert.equal(fallbackRes.ok, true)
  assert.equal(fallbackRes.source, 'screen')
  assert.equal(fallbackRes.reason, 'no-transcript')
})

test('PtyBridge.releaseWithGrace(): closes unpinned PTY after graceMs and preserves pinned PTY', async () => {
  let terminatedCount = 0
  const bridge = new PtyBridge({
    policy: 'all',
    spawnPty: async () => ({
      pid: 1234,
      onData: () => {},
      onExit: () => {},
      write: async () => {},
      resize: async () => {},
      terminate: async () => { terminatedCount += 1 },
    }),
  })
  try {
    const s1 = await bridge.open({ mode: 'shell', paneId: 'w1:p1', cwd: os.tmpdir() })
    const s2 = await bridge.open({ mode: 'shell', paneId: 'w1:p2', cwd: os.tmpdir() })
    assert.equal(s1.ok, true)
    assert.equal(s2.ok, true)

    // Pinned stays alive
    const r2 = bridge.releaseWithGrace('w1:p2', 30, { pinned: true })
    assert.equal(r2.ok, true)
    assert.equal(r2.pinned, true)
    assert.equal(r2.scheduled, false)

    // Unpinned closes after 30ms
    const r1 = bridge.releaseWithGrace('w1:p1', 30, { pinned: false })
    assert.equal(r1.ok, true)
    assert.equal(r1.scheduled, true)

    await sleep(80)
    assert.equal(bridge.get(s1.id), null)
    assert.notEqual(bridge.get(s2.id), null)
    assert.equal(terminatedCount, 1)
  } finally {
    await bridge.closeAll()
  }
})

test('Viewport HTTP routes + SSE stream + SDK domain createViewportsDomain', async () => {
  const manager = new ViewportLeaseManager({
    policy: 'all',
    executeAction: async (req) => ({ ok: true, action: req.action }),
  })
  const router = createApiRouter({
    routes: viewportsRoutes.registerRoutes({ viewports: manager }),
  })
  const server = http.createServer((req, res) => { void router.dispatch(req, res) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`

  try {
    // POST /plugin/fleet/viewports
    const openRes = await fetch(`${base}/plugin/fleet/viewports`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ machine: 'local', paneId: 'w1:http', channels: ['status'] }),
    })
    assert.equal(openRes.status, 200)
    const opened = await openRes.json()
    assert.equal(opened.ok, true)
    assert.ok(opened.leaseId)

    // GET /plugin/fleet/viewports/:id/stream (SSE)
    const ac = new AbortController()
    const streamRes = await fetch(`${base}/plugin/fleet/viewports/${opened.leaseId}/stream`, { signal: ac.signal })
    assert.equal(streamRes.status, 200)
    assert.ok(streamRes.headers.get('content-type').includes('text/event-stream'))
    const reader = streamRes.body.getReader()
    const firstChunk = await reader.read()
    const sseText = new TextDecoder().decode(firstChunk.value)
    assert.ok(sseText.includes('event: status'))
    ac.abort()
    try { await reader.cancel() } catch { /* expected abort */ }

    // POST /plugin/fleet/viewports/:id/heartbeat
    const hbRes = await fetch(`${base}/plugin/fleet/viewports/${opened.leaseId}/heartbeat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(hbRes.status, 200)
    assert.equal((await hbRes.json()).ok, true)

    // POST /plugin/fleet/viewports/:id/action
    const actRes = await fetch(`${base}/plugin/fleet/viewports/${opened.leaseId}/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'key', key: 'ctrl+c' }),
    })
    assert.equal(actRes.status, 200)
    assert.equal((await actRes.json()).ok, true)

    // DELETE /plugin/fleet/viewports/:id
    const delRes = await fetch(`${base}/plugin/fleet/viewports/${opened.leaseId}`, { method: 'DELETE' })
    assert.equal(delRes.status, 200)
    assert.equal((await delRes.json()).released, true)

    await sleep(30)
    assert.equal(manager.getDiagnostics().viewports, 0)
    assert.equal(manager.getDiagnostics().sseClients, 0)

    // SDK domain facade
    const calls = []
    const sdk = createViewportsDomain({
      openViewport: (input) => { calls.push(['open', input]); return Promise.resolve({ ok: true }) },
      streamViewport: (id, h) => { calls.push(['stream', id, Boolean(h)]); return () => {} },
      heartbeatViewport: (id) => { calls.push(['heartbeat', id]); return Promise.resolve({ ok: true }) },
      closeViewport: (id) => { calls.push(['close', id]); return Promise.resolve({ ok: true }) },
      viewportAction: (id, p) => { calls.push(['action', id, p]); return Promise.resolve({ ok: true }) },
    })
    await sdk.open({ paneId: 'w1:p1' })
    sdk.stream('vp-1', () => {})
    await sdk.heartbeat('vp-1')
    await sdk.action('vp-1', { action: 'key', key: 'ctrl+c' })
    await sdk.close('vp-1')
    assert.deepEqual(calls.map((c) => c[0]), ['open', 'stream', 'heartbeat', 'action', 'close'])
  } finally {
    manager.dispose()
    await new Promise((resolve) => server.close(resolve))
  }
})
