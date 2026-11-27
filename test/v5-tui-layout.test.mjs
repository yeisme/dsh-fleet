import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { startFakeHerdr } from './helpers/fake-herdr.js'
import { createWorld } from './helpers/wire.js'
import { HerdrClient } from '../lib/herdr/protocol.js'
import { HerdrState } from '../lib/herdr/state.js'
import { FleetStore } from '../lib/fleet/store.js'
import { TerminalBridge } from '../lib/fleet/terminal-bridge.js'
import { FleetTelemetry } from '../lib/fleet/telemetry.js'
import { createV2Endpoints, V2_PATHS } from '../lib/fleet/v2-http.js'
import { spawnAgent } from '../lib/fleet/spawn.js'
import { EMPTY_SNAPSHOT } from '../lib/herdr/normalize.js'

const DEMO_CWD = '/tmp/demo/projects/v5-tui'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate, { timeoutMs = 2000, stepMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await sleep(stepMs)
  }
  assert.ok(predicate(), 'timed out waiting for condition')
}

async function setupHerdrStack({ policy = 'all' } = {}) {
  const world = createWorld()
  world.addWorkspace({ id: 'ws-1', label: 'demo-repo' })
  world.addTab('ws-1', { id: 'tab-1', label: 'main' })
  world.addPane('tab-1', {
    id: 'pane-agent',
    cwd: DEMO_CWD,
    agent: { kind: 'claude', name: 'worker-1', status: 'working' },
    screen: '\u001b[32mFrame 1\u001b[0m',
    revision: 1,
  })
  world.addPane('tab-1', {
    id: 'pane-shell',
    cwd: DEMO_CWD,
    agent: null,
    screen: '$ ',
    revision: 1,
  })

  const fake = await startFakeHerdr({ world })
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v5-tui-'))
  const store = new FleetStore({ file: path.join(tmpDir, 'store.json'), maxStaleMs: 0 })
  store.setPolicy(policy)
  const client = new HerdrClient({ socketPath: fake.socketPath, timeoutMs: 1500 })
  const state = new HerdrState(client, { pollIntervalMs: 60_000, coalesceMs: 10 })
  await state.refresh()

  const cleanup = async () => {
    state.stop()
    client.close()
    await fake.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  return {
    world,
    fake,
    store,
    client,
    state,
    agent: world.pane('pane-agent'),
    shell: world.pane('pane-shell'),
    cleanup,
  }
}

describe('TerminalBridge V5: real pane.scroll, pane.layout rect, recent_unwrapped, layoutAction, and remote routing', () => {
  it('uses Herdr real pane.scroll({ pane_id, offset_from_bottom }) with per-pane clamping and PaneScrollInfo parsing', async () => {
    const { fake, store, client, state, agent, cleanup } = await setupHerdrStack()
    const bridge = new TerminalBridge({ client, state, store })
    try {
      fake.handle('pane.scroll', (params) => ({
        type: 'pane_info',
        pane: {
          pane_id: params.pane_id,
          scroll: {
            offset_from_bottom: Math.min(80, Math.max(0, params.offset_from_bottom)),
            max_offset_from_bottom: 80,
            viewport_rows: 40,
          },
        },
      }))

      // Scroll UP (+30) increases offsetFromBottom from 0 -> 30.
      const s1 = await bridge.scroll(agent.id, { deltaLines: 30 })
      assert.deepEqual(fake.requestsOf('pane.scroll')[0].params, {
        pane_id: agent.id,
        offset_from_bottom: 30,
      })
      assert.equal(s1.ok, true)
      assert.equal(s1.offsetFromBottom, 30)
      assert.equal(s1.maxOffsetFromBottom, 80)
      assert.equal(s1.viewportRows, 40)

      // Scroll UP (+100) clamps to known maxOffsetFromBottom (80).
      const s2 = await bridge.scroll(agent.id, { deltaLines: 100 })
      assert.deepEqual(fake.requestsOf('pane.scroll')[1].params, {
        pane_id: agent.id,
        offset_from_bottom: 80,
      })
      assert.equal(s2.offsetFromBottom, 80)

      // Scroll DOWN (-120) clamps to 0 (live bottom).
      const s3 = await bridge.scroll(agent.id, { deltaLines: -120 })
      assert.deepEqual(fake.requestsOf('pane.scroll')[2].params, {
        pane_id: agent.id,
        offset_from_bottom: 0,
      })
      assert.equal(s3.offsetFromBottom, 0)

      // Explicit absolute offsetFromBottom jump and snap back to 0.
      const s4 = await bridge.scroll(agent.id, { offsetFromBottom: 42 })
      assert.equal(s4.offsetFromBottom, 42)
      const s5 = await bridge.scroll(agent.id, { offsetFromBottom: 0 })
      assert.equal(s5.offsetFromBottom, 0)

      // Invalid requests rejected.
      await assert.rejects(() => bridge.scroll(agent.id, {}), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.scroll(agent.id, { offsetFromBottom: -1 }), { reason: 'invalid-request' })
    } finally {
      bridge.stop()
      await cleanup()
    }
  })

  it('streams with source=recent_unwrapped and real pane.layout PaneLayoutRect dimensions', async () => {
    const { fake, store, client, state, agent, cleanup } = await setupHerdrStack()
    const bridge = new TerminalBridge({ client, state, store, coalesceMs: 10, pollIntervalMs: 80, layoutRefreshMs: 500 })
    try {
      fake.handle('pane.layout', (params) => ({
        type: 'pane_layout',
        layout: {
          workspace_id: 'ws-1',
          tab_id: 'tab-1',
          zoomed: false,
          area: { x: 0, y: 0, width: 160, height: 48 },
          focused_pane_id: params.pane_id,
          panes: [
            { pane_id: params.pane_id, focused: true, rect: { x: 4, y: 2, width: 118, height: 38 } },
          ],
          splits: [],
        },
      }))

      const frames = []
      const unsub = bridge.subscribeScreen(agent.id, (frame) => frames.push(frame), { source: 'recent_unwrapped' })

      await waitFor(() => frames.length >= 1)
      assert.equal(frames[0].source, 'recent_unwrapped')
      assert.equal(frames[0].cols, 118)
      assert.equal(frames[0].rows, 38)
      assert.deepEqual(frames[0].rect, { x: 4, y: 2, width: 118, height: 38 })
      assert.equal(frames[0].ansi, frames[0].text)
      assert.equal(frames[0].seq, 1)
      assert.equal(frames[0].offsetFromBottom, 0)
      assert.equal(fake.requestsOf('pane.read')[0].params.source, 'recent_unwrapped')

      unsub()

      assert.throws(
        () => bridge.subscribeScreen(agent.id, () => {}, { source: 'bad_source' }),
        { reason: 'invalid-request' },
      )
    } finally {
      bridge.stop()
      await cleanup()
    }
  })

  it('executes layoutAction zoom-toggle and directional resize, refreshes layout + screen, and enforces write policy', async () => {
    const { fake, store, client, state, agent, shell, cleanup } = await setupHerdrStack()
    const bridge = new TerminalBridge({ client, state, store, coalesceMs: 10, pollIntervalMs: 500 })
    try {
      let currentRect = { x: 0, y: 0, width: 100, height: 32 }
      let zoomed = false
      fake.handle('pane.layout', (params) => ({
        type: 'pane_layout',
        layout: {
          workspace_id: 'ws-1',
          tab_id: 'tab-1',
          zoomed,
          area: { x: 0, y: 0, width: 200, height: 60 },
          focused_pane_id: params.pane_id,
          panes: [{ pane_id: params.pane_id, focused: true, rect: currentRect }],
          splits: [],
        },
      }))
      fake.handle('pane.zoom', (params) => {
        zoomed = !zoomed
        currentRect = zoomed ? { x: 0, y: 0, width: 200, height: 60 } : { x: 0, y: 0, width: 100, height: 32 }
        return {
          type: 'pane_zoom',
          zoom: {
            changed: true,
            zoom_changed: true,
            focus_changed: false,
            pane_id: params.pane_id,
            focused_pane_id: params.pane_id,
            zoomed,
            layout: {
              workspace_id: 'ws-1',
              tab_id: 'tab-1',
              zoomed,
              area: { x: 0, y: 0, width: 200, height: 60 },
              focused_pane_id: params.pane_id,
              panes: [{ pane_id: params.pane_id, focused: true, rect: currentRect }],
              splits: [],
            },
          },
        }
      })
      fake.handle('pane.resize', (params) => {
        currentRect = { x: 0, y: 0, width: 140, height: 42 }
        return {
          type: 'pane_resize',
          resize: {
            changed: true,
            pane_id: params.pane_id,
            focused_pane_id: params.pane_id,
            layout: {
              workspace_id: 'ws-1',
              tab_id: 'tab-1',
              zoomed,
              area: { x: 0, y: 0, width: 200, height: 60 },
              focused_pane_id: params.pane_id,
              panes: [{ pane_id: params.pane_id, focused: true, rect: currentRect }],
              splits: [],
            },
          },
        }
      })

      const frames = []
      const unsub = bridge.subscribeScreen(agent.id, (frame) => frames.push(frame))
      await waitFor(() => frames.length >= 1)
      assert.equal(frames[0].cols, 100)

      // 1. zoom-toggle calls pane.zoom and pushes updated rect immediately to subscriber.
      const zoomRes = await bridge.layoutAction(agent.id, { action: 'zoom-toggle' })
      assert.equal(zoomRes.ok, true)
      assert.equal(zoomRes.action, 'zoom-toggle')
      assert.deepEqual(zoomRes.rect, { x: 0, y: 0, width: 200, height: 60 })
      assert.equal(zoomRes.cols, 200)
      assert.equal(zoomRes.rows, 60)
      assert.deepEqual(fake.requestsOf('pane.zoom')[0].params, { pane_id: agent.id, mode: 'toggle' })

      await waitFor(() => frames.some((f) => f.cols === 200 && f.rows === 60))

      // 2. directional resize clamps amount into [0.01, 0.5] and defaults to 0.05.
      const resizeDefault = await bridge.layoutAction(agent.id, { action: 'resize', direction: 'right' })
      assert.equal(resizeDefault.ok, true)
      assert.equal(resizeDefault.cols, 140)
      assert.deepEqual(fake.requestsOf('pane.resize').at(-1).params, {
        pane_id: agent.id,
        direction: 'right',
        amount: 0.05,
      })

      await bridge.layoutAction(agent.id, { action: 'resize', direction: 'up', amount: 5 })
      assert.equal(fake.requestsOf('pane.resize').at(-1).params.amount, 0.5)
      await bridge.layoutAction(agent.id, { action: 'resize', direction: 'down', amount: 0.0001 })
      assert.equal(fake.requestsOf('pane.resize').at(-1).params.amount, 0.01)

      // 3. Invalid params and read-only / non-agent refusals.
      await assert.rejects(() => bridge.layoutAction(agent.id, { action: 'nope' }), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.layoutAction(agent.id, { action: 'resize', direction: 'diagonal' }), { reason: 'invalid-request' })
      await assert.rejects(() => bridge.layoutAction(shell.id, { action: 'zoom-toggle' }), { reason: 'not-an-agent' })

      store.setPolicy('read-only')
      await assert.rejects(() => bridge.layoutAction(agent.id, { action: 'zoom-toggle' }), { reason: 'policy-denied' })

      unsub()
    } finally {
      bridge.stop()
      await cleanup()
    }
  })

  it('routes remote m:<label>:* panes via resolveClient and enforces remote readOnly lock', async () => {
    const { store, client, state, cleanup } = await setupHerdrStack()
    const remoteCalls = []
    const remoteClient = {
      async request(method, params) {
        remoteCalls.push({ method, params })
        if (method === 'pane.read') {
          return { type: 'pane_read', read: { pane_id: params.pane_id, revision: 7, text: 'remote-ansi', source: params.source, format: 'ansi' } }
        }
        if (method === 'pane.layout') {
          return {
            type: 'pane_layout',
            layout: {
              workspace_id: 'rw1',
              tab_id: 'rt1',
              zoomed: false,
              area: { x: 0, y: 0, width: 132, height: 40 },
              focused_pane_id: params.pane_id,
              panes: [{ pane_id: params.pane_id, focused: true, rect: { x: 0, y: 0, width: 132, height: 40 } }],
              splits: [],
            },
          }
        }
        if (method === 'pane.scroll') {
          return { type: 'pane_info', pane: { pane_id: params.pane_id, scroll: { offset_from_bottom: params.offset_from_bottom, max_offset_from_bottom: 60, viewport_rows: 40 } } }
        }
        if (method === 'pane.zoom') {
          return { type: 'pane_zoom', zoom: { zoomed: true, layout: { panes: [{ pane_id: params.pane_id, rect: { x: 0, y: 0, width: 132, height: 40 } }] } } }
        }
        return { type: 'ok' }
      },
    }

    let remoteReadOnly = true
    const bridge = new TerminalBridge({
      client,
      state,
      store,
      coalesceMs: 10,
      pollIntervalMs: 200,
      resolveClient: (paneId) => {
        if (paneId.startsWith('m:air:')) {
          return { client: remoteClient, rawPaneId: paneId.slice('m:air:'.length), readOnly: remoteReadOnly }
        }
        return null
      },
    })

    try {
      const remotePaneId = 'm:air:w1:p3'
      const frames = []
      const unsub = bridge.subscribeScreen(remotePaneId, (f) => frames.push(f))
      await waitFor(() => frames.length >= 1)
      assert.equal(frames[0].paneId, remotePaneId)
      assert.equal(frames[0].text, 'remote-ansi')
      assert.equal(frames[0].cols, 132)
      assert.equal(remoteCalls.find((c) => c.method === 'pane.read').params.pane_id, 'w1:p3')

      // Scroll (read-only navigation) is allowed even when remote is readOnly.
      const scrolled = await bridge.scroll(remotePaneId, { deltaLines: 12 })
      assert.equal(scrolled.offsetFromBottom, 12)
      assert.deepEqual(remoteCalls.find((c) => c.method === 'pane.scroll').params, { pane_id: 'w1:p3', offset_from_bottom: 12 })

      // Writes (sendInput, layoutAction) are blocked while remote readOnly === true.
      await assert.rejects(() => bridge.sendInput(remotePaneId, { keys: ['ctrl+c'] }), { reason: 'policy-denied' })
      await assert.rejects(() => bridge.layoutAction(remotePaneId, { action: 'zoom-toggle' }), { reason: 'policy-denied' })

      // Unlock remote -> layoutAction and sendInput route cleanly to remote with stripped rawPaneId.
      remoteReadOnly = false
      const zoomed = await bridge.layoutAction(remotePaneId, { action: 'zoom-toggle' })
      assert.equal(zoomed.ok, true)
      assert.deepEqual(remoteCalls.find((c) => c.method === 'pane.zoom').params, { pane_id: 'w1:p3', mode: 'toggle' })

      const sent = await bridge.sendInput(remotePaneId, { keys: ['ctrl+c'] })
      assert.equal(sent.ok, true)
      assert.deepEqual(remoteCalls.find((c) => c.method === 'pane.send_keys').params, { pane_id: 'w1:p3', keys: ['ctrl+c'] })

      unsub()
    } finally {
      bridge.stop()
      await cleanup()
    }
  })

  it('wires HTTP GET /terminal/stream?source=recent_unwrapped, POST /terminal/scroll, and POST /terminal/layout', async () => {
    const stack = await setupHerdrStack()
    stack.fake.handle('pane.layout', (params) => ({
      type: 'pane_layout',
      layout: {
        workspace_id: 'ws-1',
        tab_id: 'tab-1',
        zoomed: false,
        area: { x: 0, y: 0, width: 128, height: 44 },
        focused_pane_id: params.pane_id,
        panes: [{ pane_id: params.pane_id, focused: true, rect: { x: 0, y: 0, width: 128, height: 44 } }],
        splits: [],
      },
    }))
    stack.fake.handle('pane.zoom', (params) => ({
      type: 'pane_zoom',
      zoom: {
        changed: true,
        zoom_changed: true,
        focus_changed: false,
        pane_id: params.pane_id,
        focused_pane_id: params.pane_id,
        zoomed: true,
        layout: {
          workspace_id: 'ws-1',
          tab_id: 'tab-1',
          zoomed: true,
          area: { x: 0, y: 0, width: 128, height: 44 },
          focused_pane_id: params.pane_id,
          panes: [{ pane_id: params.pane_id, focused: true, rect: { x: 0, y: 0, width: 128, height: 44 } }],
          splits: [],
        },
      },
    }))
    stack.fake.handle('pane.scroll', (params) => ({
      type: 'pane_info',
      pane: {
        pane_id: params.pane_id,
        scroll: { offset_from_bottom: params.offset_from_bottom, max_offset_from_bottom: 100, viewport_rows: 44 },
      },
    }))

    const bridge = new TerminalBridge({ client: stack.client, state: stack.state, store: stack.store, coalesceMs: 10, pollIntervalMs: 100 })
    const service = { state: () => ({ ok: true, panes: [{ id: stack.agent.id, cwd: DEMO_CWD }] }), onChange: () => () => {} }
    const telemetry = new FleetTelemetry({ service })
    const v2 = createV2Endpoints({
      terminalBridge: bridge,
      telemetry,
      service,
      connection: { requestRejection: () => undefined },
      heartbeatMs: 5000,
    })

    const byPath = new Map(v2.endpoints.map((ep) => [ep.path, ep.handler]))
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const handler = byPath.get(url.pathname)
      if (!handler) { res.writeHead(404).end(); return }
      void handler(req, res)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const baseUrl = `http://127.0.0.1:${server.address().port}`

    try {
      // 1. Invalid source returns 400 JSON.
      const badSource = await fetch(`${baseUrl}${V2_PATHS.terminalStream}?pane=${encodeURIComponent(stack.agent.id)}&source=invalid`)
      assert.equal(badSource.status, 400)
      assert.equal((await badSource.json()).reason, 'invalid-request')

      // 2. SSE stream forwards source=recent_unwrapped and emits layout rect + scroll state.
      const controller = new AbortController()
      const sseRes = await fetch(`${baseUrl}${V2_PATHS.terminalStream}?pane=${encodeURIComponent(stack.agent.id)}&source=recent_unwrapped`, {
        signal: controller.signal,
      })
      assert.equal(sseRes.status, 200)
      const reader = sseRes.body.getReader()
      const decoder = new TextDecoder()
      let raw = ''
      while (!raw.includes('\n\n')) {
        const { value, done } = await reader.read()
        if (done) break
        raw += decoder.decode(value, { stream: true })
      }
      const dataLine = raw.split('\n').find((line) => line.startsWith('data: '))
      assert.ok(dataLine)
      const frame = JSON.parse(dataLine.slice('data: '.length))
      assert.equal(frame.source, 'recent_unwrapped')
      assert.equal(frame.cols, 128)
      assert.equal(frame.rows, 44)
      assert.deepEqual(frame.rect, { x: 0, y: 0, width: 128, height: 44 })
      controller.abort()

      // 3. POST /plugin/fleet/terminal/scroll with deltaLines & offsetFromBottom.
      const scrollRes = await fetch(`${baseUrl}${V2_PATHS.terminalScroll}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paneId: stack.agent.id, deltaLines: 20 }),
      })
      assert.equal(scrollRes.status, 200)
      const scrollBody = await scrollRes.json()
      assert.equal(scrollBody.ok, true)
      assert.equal(scrollBody.offsetFromBottom, 20)
      assert.equal(scrollBody.maxOffsetFromBottom, 100)
      assert.equal(scrollBody.viewportRows, 44)

      // 4. POST /plugin/fleet/terminal/layout zoom-toggle & read-only guard.
      const layoutRes = await fetch(`${baseUrl}${V2_PATHS.terminalLayout}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paneId: stack.agent.id, action: 'zoom-toggle' }),
      })
      assert.equal(layoutRes.status, 200)
      const layoutBody = await layoutRes.json()
      assert.equal(layoutBody.ok, true)
      assert.equal(layoutBody.action, 'zoom-toggle')
      assert.equal(layoutBody.cols, 128)

      stack.store.setPolicy('read-only')
      const blockedLayout = await fetch(`${baseUrl}${V2_PATHS.terminalLayout}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paneId: stack.agent.id, action: 'zoom-toggle' }),
      })
      assert.equal(blockedLayout.status, 403)
      assert.equal((await blockedLayout.json()).reason, 'policy-denied')
    } finally {
      v2.dispose()
      telemetry.stop()
      bridge.stop()
      await new Promise((resolve) => server.close(resolve))
      await stack.cleanup()
    }
  })
})

describe('Multi-machine spawnAgent routing', () => {
  it('routes remote spawn via resolveMachineClient, namespaces paneId, and blocks readOnly machines', async () => {
    const localCalls = []
    const remoteCalls = []
    const localClient = {
      async request(method, params) {
        localCalls.push({ method, params })
        return { type: 'agent_started', agent: { pane_id: 'w1:p1' } }
      },
    }
    const remoteClient = {
      async request(method, params) {
        remoteCalls.push({ method, params })
        if (method === 'agent.start') return { type: 'agent_started', agent: { pane_id: 'w2:p9' } }
        return { type: 'agent_prompted', agent: { pane_id: params.target } }
      },
    }
    const state = { health: { connected: true }, stale: false, snapshot: EMPTY_SNAPSHOT }
    const store = { policy: 'all', dshPanes: new Set() }

    // 1. Remote read-only machine returns { ok: false, error: 'machine-read-only' } without calling agent.start.
    const blocked = await spawnAgent({
      client: localClient,
      state,
      store,
      request: { kind: 'claude', cwd: DEMO_CWD, name: 'remote_ro', machine: 'air' },
      resolveMachineClient: () => ({ client: remoteClient, readOnly: true }),
    })
    assert.deepEqual(blocked, { ok: false, error: 'machine-read-only' })
    assert.equal(remoteCalls.length, 0)
    assert.equal(localCalls.length, 0)

    // 2. Writable remote machine spawns on remote, sends prompt to raw pane id, returns namespaced paneId.
    const spawned = await spawnAgent({
      client: localClient,
      state,
      store,
      request: { kind: 'codex', cwd: DEMO_CWD, name: 'air_worker', prompt: 'Inspect repo', machine: 'air' },
      resolveMachineClient: (label) => (label === 'air' ? { client: remoteClient, readOnly: false } : null),
    })
    assert.equal(spawned.ok, true)
    assert.equal(spawned.paneId, 'm:air:w2:p9')
    assert.equal(spawned.pane, 'm:air:w2:p9')
    assert.equal(spawned.machine, 'air')
    assert.ok(store.dshPanes.has('m:air:w2:p9'))
    assert.equal(localCalls.length, 0)
    assert.equal(remoteCalls[0].method, 'agent.start')
    assert.equal(remoteCalls[1].method, 'agent.prompt')
    assert.deepEqual(remoteCalls[1].params, { target: 'w2:p9', text: 'Inspect repo' })

    // 3. Local spawn ('local' or omitted) stays 100% unchanged.
    const localRes = await spawnAgent({
      client: localClient,
      state,
      store,
      request: { kind: 'claude', cwd: DEMO_CWD, name: 'local_worker', machine: 'local' },
    })
    assert.deepEqual(localRes, {
      ok: true,
      pane: 'w1:p1',
      kind: 'claude',
      name: 'local_worker',
      cwd: DEMO_CWD,
      worktree: null,
    })
    assert.equal(localCalls.length, 1)
  })
})

describe('FleetTelemetry V5 aggregations', () => {
  it('computes statusCounts, machines, usageLeaders (sorted & capped at 12), gateStats, and enriched 60m series', () => {
    const emitter = new EventEmitter()
    let clock = 1_700_000_000_000
    const panes = [
      {
        id: 'w1:p1',
        title: 'local-work',
        agent: { kind: 'claude', name: 'local-work' },
        status: 'working',
        stalled: false,
        stateSince: clock - 60_000,
        checks: { gate: 'passed' },
      },
      {
        id: 'w1:p2',
        title: 'local-blocked',
        agent: { kind: 'codex', name: 'local-blocked' },
        status: 'blocked',
        stalled: false,
        stateSince: clock - 45_000,
        checks: { gate: 'running' },
      },
      {
        id: 'm:air:w1:p3',
        machine: 'air',
        isRemote: true,
        title: 'air-done',
        agent: { kind: 'agy', name: 'air-done' },
        status: 'done',
        stalled: false,
        stateSince: clock - 20_000,
        checks: { gate: 'failed' },
      },
      {
        id: 'm:air:w1:p4',
        machine: 'air',
        isRemote: true,
        title: 'air-stalled',
        agent: { kind: 'pi', name: 'air-stalled' },
        status: 'working',
        stalled: true,
        stateSince: clock - 180_000,
        checks: { gate: 'none' },
      },
      {
        id: 'w1:p5',
        title: 'local-idle',
        agent: { kind: 'claude', name: 'local-idle' },
        status: 'idle',
        stalled: false,
        stateSince: clock - 300_000,
        checks: { gate: 'none' },
      },
    ]

    const service = {
      state: () => ({
        ok: true,
        machine: { id: 'local', label: '本机' },
        health: { connected: true },
        panes,
      }),
      onChange: (fn) => {
        emitter.on('change', fn)
        return () => emitter.off('change', fn)
      },
    }

    // 15 cached metrics entries -> must sort descending by totalTokens and cap at 12.
    const cachedSummaries = Array.from({ length: 15 }, (_, idx) => ({
      paneId: idx === 0 ? 'w1:p1' : `pane-${idx}`,
      label: idx === 0 ? 'local-work' : `agent-${idx}`,
      agentKind: 'claude',
      usage: {
        uncachedInputTokens: 100 * (idx + 1),
        cacheReadTokens: 900 * (idx + 1),
        cacheWriteTokens: 0,
        outputTokens: 50 * (idx + 1),
        totalTokens: 1050 * (idx + 1),
        cacheHitPercent: 90,
      },
    }))
    const metricsEngine = { getCachedSummary: () => cachedSummaries }
    const machineManager = {
      listMachines: () => [
        { label: 'air', status: 'connected', latencyMs: 18 },
        { label: 's101', status: 'offline', latencyMs: null },
      ],
    }

    const telemetry = new FleetTelemetry({
      service,
      metricsEngine,
      machineManager,
      now: () => clock,
    })

    const snap = telemetry.snapshot()
    assert.equal(snap.ok, true)

    assert.deepEqual(snap.statusCounts, {
      working: 1,
      blocked: 1,
      done: 1,
      stalled: 1,
      idle: 1,
      offline: 0,
    })

    assert.deepEqual(snap.gateStats, {
      passed: 1,
      failed: 1,
      running: 1,
      unknown: 2,
      maxApprovalWaitSec: 45,
    })

    assert.equal(snap.machines.length, 3)
    assert.deepEqual(snap.machines[0], {
      label: '本机',
      isLocal: true,
      status: 'connected',
      latencyMs: 0,
      total: 3,
      working: 1,
      blocked: 1,
    })
    const airMachine = snap.machines.find((m) => m.label === 'air')
    assert.deepEqual(airMachine, {
      label: 'air',
      isLocal: false,
      status: 'connected',
      latencyMs: 18,
      total: 2,
      working: 1,
      blocked: 0,
    })
    const s101Machine = snap.machines.find((m) => m.label === 's101')
    assert.deepEqual(s101Machine, {
      label: 's101',
      isLocal: false,
      status: 'offline',
      latencyMs: null,
      total: 0,
      working: 0,
      blocked: 0,
    })

    assert.equal(snap.usageLeaders.length, 12)
    assert.equal(snap.usageLeaders[0].paneId, 'pane-14')
    assert.equal(snap.usageLeaders[0].totalTokens, 1050 * 15)
    assert.ok(snap.usageLeaders[0].totalTokens > snap.usageLeaders[1].totalTokens)

    assert.equal(snap.sparkline.length, 30)
    assert.equal(snap.series.length, 30)
    const latestBucket = snap.sparkline.at(-1)
    assert.equal(latestBucket.working, 2)
    assert.equal(latestBucket.blocked, 1)
    assert.equal(latestBucket.done, 1)
    assert.equal(latestBucket.idle, 1)

    // Advance 6 minutes (3 buckets) without new onChange events -> intermediate buckets carry forward steadily (no zero valley)
    clock += 6 * 60_000
    const steadySnap = telemetry.snapshot()
    assert.equal(steadySnap.series.at(-2).working, 2)
    assert.equal(steadySnap.series.at(-2).blocked, 1)
    assert.equal(steadySnap.series.at(-3).working, 2)
    assert.equal(steadySnap.series.at(-3).blocked, 1)

    telemetry.stop()
  })
})
