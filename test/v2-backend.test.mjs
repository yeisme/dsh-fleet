import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { startFakeHerdr } from './helpers/fake-herdr.js'
import { createWorld } from './helpers/wire.js'
import { HerdrClient } from '../lib/herdr/protocol.js'
import { HerdrState } from '../lib/herdr/state.js'
import { FleetStore } from '../lib/fleet/store.js'
import { TerminalBridge, TUI_KEYS } from '../lib/fleet/terminal-bridge.js'
import { inspectGit } from '../lib/fleet/git-inspector.js'
import { FleetTelemetry } from '../lib/fleet/telemetry.js'
import { createV2Endpoints, V2_PATHS } from '../lib/fleet/v2-http.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate, { timeoutMs = 2000, stepMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await sleep(stepMs)
  }
  assert.ok(predicate(), 'timed out waiting for condition')
}

async function setupHerdrStack({ policy = 'all', extraPanes = [] } = {}) {
  const world = createWorld()
  world.addWorkspace({ id: 'ws-1', label: 'repo' })
  world.addTab('ws-1', { id: 'tab-1', label: 'main' })
  world.addPane('tab-1', {
    id: 'pane-agent',
    cwd: process.cwd(),
    agent: { kind: 'claude', name: 'worker-1', status: 'working' },
    screen: '\u001b[32mReady>\u001b[0m',
    revision: 1,
  })
  world.addPane('tab-1', {
    id: 'pane-shell',
    cwd: process.cwd(),
    agent: null,
    screen: '$ ',
    revision: 1,
  })
  for (const spec of extraPanes) world.addPane('tab-1', spec)
  const agent = world.pane('pane-agent')
  const shell = world.pane('pane-shell')

  const fake = await startFakeHerdr({ world })
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v2-'))
  const store = new FleetStore({ file: path.join(tmpDir, 'store.json'), maxStaleMs: 0 })
  store.setPolicy(policy)
  const client = new HerdrClient({ socketPath: fake.socketPath, timeoutMs: 1500 })
  const state = new HerdrState(client, { pollIntervalMs: 60_000, coalesceMs: 10 })
  try {
    await state.refresh()
  } catch (error) {
    state.stop()
    client.close()
    await fake.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    throw error
  }

  const cleanup = async () => {
    state.stop()
    client.close()
    await fake.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  return { world, fake, store, client, state, agent, shell, cleanup }
}

describe('TerminalBridge', () => {
  it('exports expanded TUI_KEYS with only plus-separated chords', () => {
    for (const key of ['enter', 'esc', 'tab', 'shift+tab', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', 'space', 'backspace', 'delete', 'ctrl+a', 'ctrl+c', 'ctrl+z', 'y', 'n', '1', '2', '3', '4']) {
      assert.ok(TUI_KEYS.includes(key), `expected ${key} in TUI_KEYS`)
    }
    assert.ok(TUI_KEYS.every((key) => !key.includes('-')), 'TUI_KEYS must never contain hyphenated chords')
  })

  it('streams ANSI frames immediately, on state changes, and on active-viewer poll, and stops cleanly', async () => {
    const { world, fake, store, client, state, agent, cleanup } = await setupHerdrStack()
    const bridge = new TerminalBridge({ client, state, store, coalesceMs: 15, pollIntervalMs: 60 })
    try {
      const frames = []
      const unsub = bridge.subscribeScreen(agent.id, (frame) => frames.push(frame))

      await waitFor(() => frames.length >= 1)
      assert.equal(frames[0].ok, true)
      assert.equal(frames[0].paneId, agent.id)
      assert.equal(frames[0].format, 'ansi')
      assert.equal(frames[0].text, '\u001b[32mReady>\u001b[0m')
      assert.equal(frames[0].revision, 1)

      // Update screen in world; active-viewer poll picks it up without waiting 3s.
      world.setScreen(agent.id, '\u001b[33mRunning tests...\u001b[0m')
      await waitFor(() => frames.length >= 2)
      assert.equal(frames[1].text, '\u001b[33mRunning tests...\u001b[0m')
      assert.equal(frames[1].revision, 2)

      // State change event also triggers a coalesced refresh.
      world.setScreen(agent.id, '\u001b[32mAll passed\u001b[0m')
      state.emit('change', state.snapshot, state.snapshot)
      await waitFor(() => frames.length >= 3)
      assert.equal(frames[2].revision, 3)

      unsub()
      const readsAfterUnsub = fake.requestsOf('pane.read').length
      world.setScreen(agent.id, 'after unsub')
      await sleep(140)
      assert.equal(fake.requestsOf('pane.read').length, readsAfterUnsub, 'no pane.read calls after unsubscribe')
      assert.equal(frames.length, 3)
    } finally {
      bridge.stop()
      await cleanup()
    }
  })

  it('validates sendInput, enforces writability, and never logs text or keys', async () => {
    const { fake, store, client, state, agent, shell, cleanup } = await setupHerdrStack()
    const logs = []
    const bridge = new TerminalBridge({ client, state, store, log: (entry) => logs.push(entry) })
    try {
      const secretText = 'SUPER_SECRET_PROMPT_TOKEN_999'
      const resText = await bridge.sendInput(agent.id, { text: secretText })
      assert.deepEqual(resText, { ok: true, paneId: agent.id })
      assert.equal(fake.requestsOf('pane.send_text').length, 1)
      assert.equal(fake.requestsOf('pane.send_text')[0].params.text, secretText)

      const resKeys = await bridge.sendInput(agent.id, { keys: ['ctrl+c', 'shift+tab', 'enter'] })
      assert.deepEqual(resKeys, { ok: true, paneId: agent.id })
      assert.equal(fake.requestsOf('pane.send_keys').length, 1)
      assert.deepEqual(fake.requestsOf('pane.send_keys')[0].params.keys, ['ctrl+c', 'shift+tab', 'enter'])

      // Verify logs never leak text or keys.
      const serializedLogs = JSON.stringify(logs)
      assert.ok(!serializedLogs.includes(secretText), 'log must never contain text')
      assert.ok(!serializedLogs.includes('shift+tab'), 'log must never contain keys')

      // Disallowed keys (hyphenated chord or unknown key) rejected before touching herdr.
      fake.clearRequests()
      const badChord = ['ctrl', 'c'].join('-')
      await assert.rejects(() => bridge.sendInput(agent.id, { keys: [badChord] }), { reason: 'key-not-allowed' })
      await assert.rejects(() => bridge.sendInput(agent.id, { keys: ['f12'] }), { reason: 'key-not-allowed' })
      await assert.rejects(() => bridge.sendInput(agent.id, { text: '' }), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.sendInput(agent.id, { text: 'a'.repeat(4001) }), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.sendInput(agent.id, { text: 'bad\u001b[31m' }), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.sendInput(agent.id, { keys: Array(17).fill('enter') }), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.sendInput(agent.id, {}), { reason: 'invalid-request' })
      assert.equal(fake.writeRequests().length, 0)

      // Plain shell is not writable.
      await assert.rejects(() => bridge.sendInput(shell.id, { text: 'ls' }), { reason: 'not-an-agent' })
      assert.equal(fake.writeRequests().length, 0)

      // Read-only policy blocks writes.
      store.setPolicy('read-only')
      await assert.rejects(() => bridge.sendInput(agent.id, { text: 'hi' }), { reason: 'policy-denied' })
      assert.equal(fake.writeRequests().length, 0)

      // dsh-only policy blocks non-DSH panes, allows DSH panes.
      store.setPolicy('dsh-only')
      await assert.rejects(() => bridge.sendInput(agent.id, { text: 'hi' }), { reason: 'policy-denied' })
      store.dshPanes.add(agent.id)
      const allowed = await bridge.sendInput(agent.id, { text: 'allowed' })
      assert.equal(allowed.ok, true)
    } finally {
      bridge.stop()
      await cleanup()
    }
  })

  it('validates resize and degrades gracefully when herdr does not support pane.resize', async () => {
    const { fake, store, client, state, agent, shell, cleanup } = await setupHerdrStack()
    const bridge = new TerminalBridge({ client, state, store })
    try {
      await assert.rejects(() => bridge.resize(agent.id, { cols: 10, rows: 24 }), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.resize(agent.id, { cols: 80, rows: 201 }), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.resize(shell.id, { cols: 80, rows: 24 }), { reason: 'not-an-agent' })

      // Default fake-herdr returns unknown_method -> { ok: true, applied: false }.
      const unsupported = await bridge.resize(agent.id, { cols: 120, rows: 40 })
      assert.deepEqual(unsupported, { ok: true, applied: false, paneId: agent.id, cols: 120, rows: 40 })

      // When herdr supports pane.resize -> { ok: true, applied: true }.
      fake.handle('pane.resize', () => ({ type: 'ok' }))
      const applied = await bridge.resize(agent.id, { cols: 120, rows: 40 })
      assert.deepEqual(applied, { ok: true, applied: true, paneId: agent.id, cols: 120, rows: 40 })
      assert.deepEqual(fake.requestsOf('pane.resize').at(-1).params, { pane_id: agent.id, cols: 120, rows: 40 })
    } finally {
      bridge.stop()
      await cleanup()
    }
  })

  it('validates scroll and sends pane.scroll', async () => {
    const { fake, store, client, state, agent, cleanup } = await setupHerdrStack()
    const bridge = new TerminalBridge({ client, state, store })
    try {
      await assert.rejects(() => bridge.scroll(agent.id, { lines: 0 }), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.scroll(agent.id, { lines: 201 }), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.scroll(agent.id, { lines: -201 }), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.scroll(agent.id, { lines: 1.5 }), { reason: 'invalid-request' })

      fake.handle('pane.scroll', (params) => ({
        type: 'pane_info',
        pane: {
          pane_id: params.pane_id,
          scroll: {
            offset_from_bottom: params.offset_from_bottom,
            max_offset_from_bottom: 120,
            viewport_rows: 36,
          },
        },
      }))
      const up = await bridge.scroll(agent.id, { lines: 25 })
      assert.deepEqual(up, {
        ok: true,
        applied: true,
        paneId: agent.id,
        offsetFromBottom: 25,
        maxOffsetFromBottom: 120,
        viewportRows: 36,
      })
      assert.deepEqual(fake.requestsOf('pane.scroll')[0].params, { pane_id: agent.id, offset_from_bottom: 25 })

      const down = await bridge.scroll(agent.id, { lines: -10 })
      assert.equal(down.offsetFromBottom, 15)
      assert.deepEqual(fake.requestsOf('pane.scroll')[1].params, { pane_id: agent.id, offset_from_bottom: 15 })
    } finally {
      bridge.stop()
      await cleanup()
    }
  })
})

describe('inspectGit', () => {
  it('inspects a real git repository with modified and untracked files, plus diff truncation', async () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-git-repo-'))
    try {
      const git = (...args) => execFileSync('git', args, { cwd: repoDir, stdio: 'pipe' })
      git('init')
      git('config', 'user.email', 'test@example.com')
      git('config', 'user.name', 'Test User')
      fs.writeFileSync(path.join(repoDir, 'app.js'), 'line1\nline2\nline3\n')
      git('add', 'app.js')
      git('commit', '-m', 'initial')

      // Clean state first.
      const cleanReport = await inspectGit(repoDir)
      assert.equal(cleanReport.ok, true)
      assert.equal(cleanReport.isGit, true)
      assert.ok(typeof cleanReport.branch === 'string' && cleanReport.branch.length > 0)
      assert.equal(cleanReport.clean, true)
      assert.deepEqual(cleanReport.files, [])
      assert.equal(cleanReport.diff, '')
      assert.equal(cleanReport.truncated, false)

      // Modify tracked file and add an untracked file.
      fs.writeFileSync(path.join(repoDir, 'app.js'), 'line1\nchanged-line\nline3\nadded-line\n')
      fs.writeFileSync(path.join(repoDir, 'new-file.txt'), 'hello\n')

      const dirtyReport = await inspectGit(repoDir)
      assert.equal(dirtyReport.ok, true)
      assert.equal(dirtyReport.isGit, true)
      assert.equal(dirtyReport.clean, false)
      assert.equal(dirtyReport.truncated, false)

      const appFile = dirtyReport.files.find((f) => f.path === 'app.js')
      assert.ok(appFile, 'modified app.js should appear in files')
      assert.equal(appFile.added, 2)
      assert.equal(appFile.deleted, 1)
      assert.equal(appFile.untracked, false)

      const newFile = dirtyReport.files.find((f) => f.path === 'new-file.txt')
      assert.ok(newFile, 'untracked new-file.txt should appear in files')
      assert.equal(newFile.untracked, true)

      assert.ok(dirtyReport.diff.includes('+changed-line'))
      assert.ok(dirtyReport.diff.includes('+added-line'))

      // Verify maxDiffBytes truncation.
      const capped = await inspectGit(repoDir, { maxDiffBytes: 32 })
      assert.equal(capped.ok, true)
      assert.equal(capped.isGit, true)
      assert.equal(capped.truncated, true)
      assert.ok(Buffer.byteLength(capped.diff, 'utf8') <= 32)
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true })
    }
  })

  it('never throws on a non-git directory or empty path', async () => {
    const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-nongit-'))
    try {
      const report = await inspectGit(plainDir)
      assert.deepEqual(report, {
        ok: true,
        isGit: false,
        branch: null,
        ahead: 0,
        behind: 0,
        clean: true,
        files: [],
        diff: '',
        truncated: false,
      })

      const empty = await inspectGit('')
      assert.equal(empty.ok, true)
      assert.equal(empty.isGit, false)
    } finally {
      fs.rmSync(plainDir, { recursive: true, force: true })
    }
  })
})

describe('FleetTelemetry', () => {
  function createMockService(initialPanes) {
    const emitter = new EventEmitter()
    let currentPanes = initialPanes
    return {
      setPanes(next) {
        currentPanes = next
        emitter.emit('change')
      },
      state() {
        return { ok: true, revision: 1, panes: currentPanes }
      },
      onChange(fn) {
        emitter.on('change', fn)
        return () => emitter.off('change', fn)
      },
    }
  }

  it('tracks swimlane segments, structured events, KPIs, 30 sparkline buckets, and stops cleanly', () => {
    let clock = 1_700_000_000_000
    const service = createMockService([
      {
        id: 'p1',
        title: 'worker-1',
        workspaceId: 'w1',
        workspaceLabel: 'repo',
        agent: { kind: 'claude', name: 'worker-1' },
        status: 'working',
        stalled: false,
        stateSince: clock,
        summary: 'editing',
        checks: { gate: 'none' },
      },
    ])

    const telemetry = new FleetTelemetry({ service, now: () => clock, windowMs: 3_600_000 })

    // Transition 1: p1 becomes blocked after 2 minutes.
    clock += 120_000
    service.setPanes([
      {
        id: 'p1',
        title: 'worker-1',
        workspaceId: 'w1',
        workspaceLabel: 'repo',
        agent: { kind: 'claude', name: 'worker-1' },
        status: 'blocked',
        stalled: false,
        stateSince: clock,
        summary: 'Allow rm?',
        checks: { gate: 'none' },
      },
    ])

    // Wait 30s while blocked, check KPIs.
    clock += 30_000
    const mid = telemetry.snapshot()
    assert.equal(mid.ok, true)
    assert.equal(mid.kpis.agents, 1)
    assert.equal(mid.kpis.blocked, 1)
    assert.equal(mid.kpis.longestBlockedMs, 30_000)
    assert.equal(mid.sparkline.length, 30)
    assert.equal(mid.lanes.length, 1)
    assert.equal(mid.lanes[0].segments.length, 2)
    assert.equal(mid.lanes[0].segments[0].status, 'working')
    assert.equal(mid.lanes[0].segments[1].status, 'blocked')
    assert.equal(mid.events.at(-1).type, 'blocked')

    // Transition 2: p1 resumes working, becomes stalled, then done + gate-passed.
    clock += 60_000
    service.setPanes([
      {
        id: 'p1',
        title: 'worker-1',
        workspaceId: 'w1',
        workspaceLabel: 'repo',
        agent: { kind: 'claude', name: 'worker-1' },
        status: 'working',
        stalled: true,
        stateSince: clock,
        summary: '',
        checks: { gate: 'none' },
      },
    ])

    clock += 60_000
    service.setPanes([
      {
        id: 'p1',
        title: 'worker-1',
        workspaceId: 'w1',
        workspaceLabel: 'repo',
        agent: { kind: 'claude', name: 'worker-1' },
        status: 'done',
        stalled: false,
        stateSince: clock,
        summary: 'Finished task',
        checks: { gate: 'passed' },
      },
    ])

    const end = telemetry.snapshot()
    assert.equal(end.kpis.done, 1)
    assert.equal(end.kpis.gatePassed, 1)
    assert.equal(end.kpis.gateFailed, 0)
    assert.deepEqual(end.events.map((e) => e.type), ['blocked', 'status-change', 'stalled', 'done', 'gate-passed'])

    // Verify stop() unsubscribes cleanly.
    const countBeforeStop = end.events.length
    telemetry.stop()
    clock += 10_000
    service.setPanes([
      {
        id: 'p1',
        title: 'worker-1',
        workspaceId: 'w1',
        workspaceLabel: 'repo',
        agent: { kind: 'claude', name: 'worker-1' },
        status: 'blocked',
        stalled: false,
        stateSince: clock,
        summary: 'ignored after stop',
        checks: { gate: 'failed' },
      },
    ])
    assert.equal(telemetry.snapshot().events.length, countBeforeStop)
  })

  it('caps events at 120 and segments per pane at 200', () => {
    let clock = 1_700_000_000_000
    const service = createMockService([
      { id: 'p1', agent: { kind: 'claude' }, status: 'working', stalled: false, stateSince: clock, checks: { gate: 'none' } },
    ])
    const telemetry = new FleetTelemetry({ service, now: () => clock })
    for (let i = 0; i < 230; i += 1) {
      clock += 1000
      service.setPanes([
        { id: 'p1', agent: { kind: 'claude' }, status: i % 2 === 0 ? 'blocked' : 'working', stalled: false, stateSince: clock, checks: { gate: 'none' } },
      ])
    }
    const snap = telemetry.snapshot()
    assert.equal(snap.events.length, 120)
    assert.equal(snap.lanes[0].segments.length, 200)
    telemetry.stop()
  })
})

describe('v2 HTTP endpoints', () => {
  async function startV2Server({ reject = false } = {}) {
    const stack = await setupHerdrStack()
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v2-http-git-'))
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'pipe' })
    stack.world.update(stack.agent.id, { cwd: repoDir })
    await stack.state.refresh({ force: true })

    const service = {
      state: () => ({
        ok: true,
        revision: 1,
        panes: [
          {
            id: stack.agent.id,
            title: 'worker-1',
            cwd: repoDir,
            workspaceId: 'w1',
            workspaceLabel: 'repo',
            agent: { kind: 'claude', name: 'worker-1' },
            status: 'working',
            stalled: false,
            stateSince: Date.now(),
            checks: { gate: 'none' },
          },
        ],
      }),
      onChange: () => () => {},
    }

    const terminalBridge = new TerminalBridge({
      client: stack.client,
      state: stack.state,
      store: stack.store,
      coalesceMs: 10,
      pollIntervalMs: 50,
    })
    const telemetry = new FleetTelemetry({ service })
    const v2 = createV2Endpoints({
      terminalBridge,
      gitInspector: inspectGit,
      telemetry,
      service,
      connection: { requestRejection: () => (reject ? 'denied' : undefined) },
      heartbeatMs: 5000,
    })

    const byPath = new Map(v2.endpoints.map((ep) => [ep.path, ep.handler]))
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const handler = byPath.get(url.pathname)
      if (!handler) {
        res.writeHead(404)
        res.end()
        return
      }
      void handler(req, res)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    const close = async () => {
      v2.dispose()
      telemetry.stop()
      terminalBridge.stop()
      await new Promise((resolve) => server.close(resolve))
      await stack.cleanup()
      fs.rmSync(repoDir, { recursive: true, force: true })
    }

    return { baseUrl, stack, close }
  }

  it('serves telemetry, git, input, resize, scroll, and terminal SSE stream with security guards', async () => {
    const { baseUrl, stack, close } = await startV2Server()
    try {
      // Telemetry GET
      const telRes = await fetch(`${baseUrl}${V2_PATHS.telemetry}`)
      assert.equal(telRes.status, 200)
      const telBody = await telRes.json()
      assert.equal(telBody.ok, true)
      assert.equal(telBody.kpis.agents, 1)
      assert.equal(telBody.sparkline.length, 30)

      // Git GET by pane
      const gitRes = await fetch(`${baseUrl}${V2_PATHS.git}?pane=${encodeURIComponent(stack.agent.id)}`)
      assert.equal(gitRes.status, 200)
      const gitBody = await gitRes.json()
      assert.equal(gitBody.ok, true)
      assert.equal(gitBody.isGit, true)
      assert.equal(gitBody.paneId, stack.agent.id)

      // Git GET unknown pane -> 404
      const git404 = await fetch(`${baseUrl}${V2_PATHS.git}?pane=no-such-pane`)
      assert.equal(git404.status, 404)
      assert.equal((await git404.json()).reason, 'unknown-pane')

      // Terminal input requires application/json
      const badCt = await fetch(`${baseUrl}${V2_PATHS.terminalInput}`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{}',
      })
      assert.equal(badCt.status, 415)
      assert.equal((await badCt.json()).reason, 'unsupported-media-type')

      // Terminal input success
      const inputOk = await fetch(`${baseUrl}${V2_PATHS.terminalInput}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pane: stack.agent.id, keys: ['ctrl+c'] }),
      })
      assert.equal(inputOk.status, 200)
      assert.equal((await inputOk.json()).ok, true)

      // Terminal resize
      const resizeRes = await fetch(`${baseUrl}${V2_PATHS.terminalResize}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pane: stack.agent.id, cols: 100, rows: 30 }),
      })
      assert.equal(resizeRes.status, 200)
      const resizeBody = await resizeRes.json()
      assert.equal(resizeBody.ok, true)
      assert.equal(resizeBody.applied, false)

      // Terminal scroll validation error -> 400
      const scrollBad = await fetch(`${baseUrl}${V2_PATHS.terminalScroll}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pane: stack.agent.id, lines: 0 }),
      })
      assert.equal(scrollBad.status, 400)
      assert.equal((await scrollBad.json()).reason, 'invalid-request')

      // Method not allowed -> 405
      const badMethod = await fetch(`${baseUrl}${V2_PATHS.telemetry}`, { method: 'POST' })
      assert.equal(badMethod.status, 405)
      assert.equal((await badMethod.json()).reason, 'method-not-allowed')

      // Terminal SSE stream
      const controller = new AbortController()
      const sseRes = await fetch(`${baseUrl}${V2_PATHS.terminalStream}?pane=${encodeURIComponent(stack.agent.id)}`, {
        signal: controller.signal,
      })
      assert.equal(sseRes.status, 200)
      assert.ok(sseRes.headers.get('content-type').includes('text/event-stream'))
      const reader = sseRes.body.getReader()
      const decoder = new TextDecoder()
      let received = ''
      while (!received.includes('\n\n')) {
        const { value, done } = await reader.read()
        if (done) break
        received += decoder.decode(value, { stream: true })
      }
      assert.ok(received.includes('event: screen'))
      assert.ok(received.includes('Ready>'))
      controller.abort()
    } finally {
      await close()
    }
  })

  it('rejects requests when connection.requestRejection denies access', async () => {
    const { baseUrl, close } = await startV2Server({ reject: true })
    try {
      const res = await fetch(`${baseUrl}${V2_PATHS.telemetry}`)
      assert.equal(res.status, 403)
      assert.equal((await res.json()).reason, 'forbidden')
    } finally {
      await close()
    }
  })
})
