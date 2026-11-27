import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import net from 'node:net'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  MachineRegistry,
  MACHINE_LABEL_RE,
  isValidMachineLabel,
  assertValidMachineLabel,
  isValidSshTarget,
  isValidSessionName,
} from '../lib/herdr/machines.js'
import {
  SshSocketTunnel,
  CliMachineClient,
  buildSshTunnelArgs,
  buildCliArgs,
  createRemoteMachineClient,
} from '../lib/herdr/remote-client.js'
import {
  RemoteHerdrProvider,
  RemoteHerdrManager,
  MACHINE_READ_ONLY_ERROR,
  parseRemotePaneId,
} from '../lib/fleet/providers/remote-herdr.js'
import {
  MACHINES_PATHS,
  createMachineEndpoints,
  installMachineRoutes,
} from '../lib/fleet/machines-http.js'
import { ProviderRegistry } from '../lib/fleet/providers/registry.js'
import { FleetService } from '../lib/fleet/service.js'
import { FleetStore } from '../lib/fleet/store.js'
import { HerdrClient } from '../lib/herdr/protocol.js'
import { HerdrState } from '../lib/herdr/state.js'
import { createWorld } from './helpers/wire.js'
import { startFakeHerdr } from './helpers/fake-herdr.js'

function makeTempDir(prefix = 'v5-remote-') {
  return mkdtempSync(path.join(os.tmpdir(), prefix))
}

function makeMockChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.killed = false
  child.killSignals = []
  child.kill = (signal = 'SIGTERM') => {
    child.killed = true
    child.killSignals.push(signal)
    queueMicrotask(() => {
      child.emit('exit', null, signal)
      child.emit('close', null, signal)
    })
    return true
  }
  return child
}

/**
 * Simulates `ssh -N -L localSock:remoteSock target` using a real local Unix socket proxy to `targetSocketPath`.
 */
function spawnUnixForwardProxy(localSock, targetSocketPath) {
  const child = makeMockChild()
  const sockets = new Set()
  const proxy = net.createServer((clientConn) => {
    const upstream = net.createConnection(targetSocketPath)
    sockets.add(clientConn)
    sockets.add(upstream)
    clientConn.pipe(upstream)
    upstream.pipe(clientConn)
    const drop = () => {
      sockets.delete(clientConn)
      sockets.delete(upstream)
      clientConn.destroy()
      upstream.destroy()
    }
    clientConn.once('error', drop)
    upstream.once('error', drop)
    clientConn.once('close', drop)
    upstream.once('close', drop)
  })
  proxy.listen(localSock)
  const origKill = child.kill
  const closeProxy = () => {
    for (const s of sockets) s.destroy()
    sockets.clear()
    try { proxy.close() } catch { /* ignore */ }
  }
  child.closeProxy = closeProxy
  child.kill = (signal = 'SIGTERM') => {
    closeProxy()
    return origKill(signal)
  }
  return child
}

function makeSampleWorld() {
  return createWorld({
    workspaces: [
      {
        id: 'w1',
        label: 'backend',
        tabs: [
          {
            id: 'w1:t1',
            label: 'agents',
            panes: [
              {
                id: 'w1:p1',
                title: 'claude',
                cwd: '/tmp/demo/repo',
                focused: true,
                revision: 5,
                screen: 'Do you want to run tests? [y/N]',
                agent: { kind: 'claude', name: 'builder', status: 'working' },
              },
              {
                id: 'w1:p2',
                title: 'codex',
                cwd: '/tmp/demo/repo',
                revision: 9,
                screen: 'Approve file edit? [y/N]',
                agent: { kind: 'codex', name: 'reviewer', status: 'blocked' },
              },
              {
                id: 'w1:p3',
                title: 'zsh',
                cwd: '/tmp/demo/repo',
                revision: 2,
                agent: null,
              },
            ],
          },
        ],
      },
    ],
  })
}

async function bootMachinesHttp(deps) {
  const created = createMachineEndpoints(deps)
  const byPath = new Map(created.endpoints.map(({ path: p, handler }) => [p, handler]))
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname
    const handler = byPath.get(pathname)
    if (!handler) { response.writeHead(404).end(); return }
    void handler(request, response)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return {
    base,
    url: (p) => `${base}${p}`,
    async close() {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

const postJson = (url, body, headers = { 'content-type': 'application/json' }) =>
  fetch(url, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

/* ========================================================================== 1. MachineRegistry */

describe('MachineRegistry: discovery, validation, default opt-in & persistence', () => {
  const dirs = []
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop(), { recursive: true, force: true })
  })

  it('validates machine labels, SSH targets, and sessions strictly', () => {
    assert.ok(MACHINE_LABEL_RE instanceof RegExp)
    for (const ok of ['air', 's101', 'prod_node-01.lan', 'A9', 'x'.repeat(40)]) {
      assert.equal(isValidMachineLabel(ok), true, ok)
    }
    for (const bad of ['', '-flag', '--option', '.', '..', 'a..b', '../etc', 'a/b', 'a\\b', 'has space', 'semi;colon', 'x'.repeat(41), null, 42]) {
      assert.equal(isValidMachineLabel(bad), false, String(bad))
    }
    assert.throws(() => assertValidMachineLabel('local', { rejectReserved: true }), /reserved/)

    for (const okTarget of ['air', 'dev@air.example', 'ops@192.0.2.10', 'host.example.com:2222', '[::1]']) {
      assert.equal(isValidSshTarget(okTarget), true, okTarget)
    }
    for (const badTarget of ['', '-oProxyCommand=evil', 'user@host;id', 'a b', 'host\nwhoami', '  air  ']) {
      assert.equal(isValidSshTarget(badTarget), false, badTarget)
    }

    assert.equal(isValidSessionName(null), true)
    assert.equal(isValidSessionName('default'), true)
    assert.equal(isValidSessionName('-bad'), false)
    assert.equal(isValidSessionName('../escape'), false)
  })

  it('discovers machines with shell:false and strict timeout, defaulting fleetEnabled to false', async () => {
    const dir = makeTempDir()
    dirs.push(dir)
    const configPath = path.join(dir, 'machines.json')
    const calls = []

    const runner = async (cmd, args, opts) => {
      calls.push({ cmd, args, opts })
      if (args.includes('list')) {
        return {
          ok: true,
          code: 0,
          stdout: JSON.stringify({
            machines: [
              { id: 'm-air', label: 'air', target: 'dev@air.example', session: 'work' },
              { id: 'm-s101', label: 's101', ssh_target: 'dev@s101.example' },
              { id: 'm-win', label: 'winbox', target: 'dev@win.example', platform: 'windows' },
              // Invalid labels from external output must be rejected silently
              { id: 'bad-1', label: '-injected', target: 'evil@host' },
              { id: 'bad-2', label: '../escape', target: 'evil@host' },
            ],
          }),
          stderr: '',
        }
      }
      if (args.includes('status')) {
        return {
          ok: true,
          code: 0,
          stdout: JSON.stringify([
            { label: 'air', reachable: true, latency_ms: 18, socket_path: '/tmp/herdr-work.sock' },
            { label: 's101', reachable: false, error: 'Connection timed out' },
            { label: 'winbox', reachable: true, latency_ms: 42 },
          ]),
          stderr: '',
        }
      }
      return { ok: false, code: 1, stdout: '', stderr: 'unexpected' }
    }

    const reg = new MachineRegistry({ configPath, runner, herdrBin: '/tmp/demo/bin/herdr', timeoutMs: 4500 })
    const list = await reg.discover()

    assert.equal(calls.length, 2)
    assert.equal(calls[0].cmd, '/tmp/demo/bin/herdr')
    assert.deepEqual(calls[0].args, ['machine', 'list', '--json'])
    assert.equal(calls[0].opts.shell, false)
    assert.equal(calls[0].opts.timeoutMs, 4500)
    assert.deepEqual(calls[1].args, ['machine', 'status', '--json'])
    assert.equal(calls[1].opts.shell, false)

    assert.equal(list.length, 3)
    const air = list.find((m) => m.label === 'air')
    assert.equal(air.id, 'm-air')
    assert.equal(air.target, 'dev@air.example')
    assert.equal(air.session, 'work')
    assert.equal(air.discovered, true)
    assert.equal(air.reachable, true)
    assert.equal(air.latencyMs, 18)
    assert.equal(air.socketPath, '/tmp/herdr-work.sock')
    // User-approved default policy: NEVER auto-enabled!
    assert.equal(air.fleetEnabled, false)
    assert.equal(air.readOnly, false)

    const s101 = list.find((m) => m.label === 's101')
    assert.equal(s101.reachable, false)
    assert.equal(s101.lastError, 'Connection timed out')
    assert.equal(s101.fleetEnabled, false)
  })

  it('persists preferences atomically and round-trips custom machines and toggles across reloads', async () => {
    const dir = makeTempDir()
    dirs.push(dir)
    const configPath = path.join(dir, 'nested', 'machines.json')
    const runner = async (_cmd, args) => {
      if (args.includes('list')) {
        return { ok: true, code: 0, stdout: JSON.stringify([{ label: 'air', target: 'dev@air.example' }]), stderr: '' }
      }
      return { ok: true, code: 0, stdout: JSON.stringify([{ label: 'air', reachable: true, latency_ms: 12 }]), stderr: '' }
    }

    const reg1 = new MachineRegistry({ configPath, runner, herdrBin: 'herdr' })
    await reg1.discover()

    const toggled = reg1.toggle('air', { fleetEnabled: true, readOnly: true })
    assert.equal(toggled.fleetEnabled, true)
    assert.equal(toggled.readOnly, true)

    const custom = reg1.addMachine({ label: 'lab-gpu', target: 'ml@gpu.example', session: 'train', readOnly: true })
    assert.equal(custom.discovered, false)
    assert.equal(custom.fleetEnabled, false)
    assert.equal(custom.readOnly, true)
    assert.equal(custom.target, 'ml@gpu.example')
    assert.equal(custom.session, 'train')

    // Duplicate label rejected
    assert.throws(() => reg1.addMachine({ label: 'lab-gpu', target: 'ml@gpu2.example' }), /already exists/)
    // Discovered machine cannot be removed
    assert.throws(() => reg1.removeMachine('air'), /cannot be removed/)

    // Atomic write check: file exists and no stray .tmp files left behind
    assert.equal(existsSync(configPath), true)
    const siblings = readdirSync(path.dirname(configPath))
    assert.deepEqual(siblings, ['machines.json'])
    const onDisk = JSON.parse(readFileSync(configPath, 'utf8'))
    assert.deepEqual(onDisk, {
      machines: {
        air: { fleetEnabled: true, readOnly: true },
        'lab-gpu': { fleetEnabled: false, readOnly: true, customTarget: 'ml@gpu.example', session: 'train' },
      },
    })

    // Fresh instance reloads persisted preferences and merges with discovery
    const reg2 = new MachineRegistry({ configPath, runner, herdrBin: 'herdr' })
    await reg2.discover()
    assert.equal(reg2.get('air').fleetEnabled, true)
    assert.equal(reg2.get('air').readOnly, true)
    assert.equal(reg2.get('lab-gpu').target, 'ml@gpu.example')
    assert.equal(reg2.get('lab-gpu').discovered, false)

    // Removing custom machine persists cleanly
    reg2.removeMachine('lab-gpu')
    assert.equal(reg2.get('lab-gpu'), null)
    const reg3 = new MachineRegistry({ configPath, runner, herdrBin: 'herdr' })
    assert.equal(reg3.get('lab-gpu'), null)
  })
})

/* ========================================================================== 2. SshSocketTunnel & CliMachineClient */

describe('SshSocketTunnel, CliMachineClient & createRemoteMachineClient', () => {
  const cleanups = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()()
  })

  it('builds exact non-interactive SSH args and discovers remote socket cleanly', async () => {
    const args = buildSshTunnelArgs({
      localSocketPath: '/tmp/demo/local.sock',
      remoteSocketPath: '/tmp/herdr-work.sock',
      target: 'dev@air.example',
    })
    assert.deepEqual(args, [
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=5',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ControlMaster=no',
      '-o', 'ControlPath=none',
      '-o', 'ControlPersist=no',
      '-N',
      '-L', '/tmp/demo/local.sock:/tmp/herdr-work.sock',
      'dev@air.example',
    ])

    // 1. status --json discovery
    const runnerCalls = []
    const tunnel1 = new SshSocketTunnel({
      label: 'air',
      target: 'dev@air.example',
      session: 'work',
      runner: async (cmd, argv, opts) => {
        runnerCalls.push({ cmd, argv, opts })
        return { ok: true, code: 0, stdout: JSON.stringify({ server: { socket_path: '/tmp/herdr-custom.sock' } }), stderr: '' }
      },
    })
    assert.equal(await tunnel1.discoverRemoteSocket(), '/tmp/herdr-custom.sock')
    assert.equal(runnerCalls[0].opts.shell, false)
    assert.ok(runnerCalls[0].argv.includes('BatchMode=yes'))
    tunnel1.stop()

    // 2. fallback to `herdr socket-path`, then `$HOME/.config/herdr/herdr.sock`, then `/tmp/herdr-<session>.sock`
    const tunnel2 = new SshSocketTunnel({
      label: 's101',
      target: 'dev@s101.example',
      session: 'gpu',
      runner: async (_cmd, argv) => {
        if (argv.includes('socket-path')) return { ok: true, code: 0, stdout: '/tmp/herdr-gpu-live.sock\n', stderr: '' }
        return { ok: false, code: 1, stdout: '', stderr: 'no status' }
      },
    })
    assert.equal(await tunnel2.discoverRemoteSocket(), '/tmp/herdr-gpu-live.sock')
    tunnel2.stop()

    const tunnelHome = new SshSocketTunnel({
      label: 'air',
      target: 'dev@air.example',
      session: 'default',
      runner: async (_cmd, argv) => {
        if (argv.includes('printenv') && argv.includes('HOME')) {
          return { ok: true, code: 0, stdout: '/tmp/demo-home\n', stderr: '' }
        }
        return { ok: false, code: 127, stdout: '', stderr: 'herdr: command not found' }
      },
    })
    assert.equal(await tunnelHome.discoverRemoteSocket(), '/tmp/demo-home/.config/herdr/herdr.sock')
    tunnelHome.stop()

    const tunnel3 = new SshSocketTunnel({
      label: 's102',
      target: 'dev@s102.example',
      session: 'dev',
      runner: async () => ({ ok: false, code: 1, stdout: '', stderr: 'not found' }),
    })
    assert.equal(await tunnel3.discoverRemoteSocket(), '/tmp/herdr-dev.sock')
    tunnel3.stop()
  })

  it('spawns SSH tunnel with shell:false, feeds real HerdrClient, reconnects with backoff, and cleans up on stop', async () => {
    const fake = await startFakeHerdr({ world: makeSampleWorld() })
    cleanups.push(() => fake.close())

    const spawned = []
    let currentChild = null
    const tunnel = new SshSocketTunnel({
      label: 'air',
      target: 'dev@air.example',
      remoteSocketPath: '/tmp/herdr-default.sock',
      backoff: { initialMs: 30, maxMs: 120 },
      readyTimeoutMs: 2000,
      spawn: (cmd, args, opts) => {
        const forwardSpec = args[args.indexOf('-L') + 1]
        const localSock = forwardSpec.slice(0, forwardSpec.indexOf(':'))
        const child = spawnUnixForwardProxy(localSock, fake.socketPath)
        currentChild = child
        spawned.push({ cmd, args, opts, child })
        return child
      },
    })
    cleanups.push(() => {
      tunnel.stop()
      for (const s of spawned) s.child.closeProxy?.()
    })

    const client = await tunnel.start()
    assert.ok(client instanceof HerdrClient)
    assert.equal(tunnel.status, 'connected')
    assert.equal(typeof tunnel.latencyMs, 'number')
    assert.equal(spawned.length, 1)
    assert.equal(spawned[0].cmd, 'ssh')
    assert.equal(spawned[0].opts.shell, false)
    assert.deepEqual(spawned[0].args, [
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=5',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ControlMaster=no',
      '-o', 'ControlPath=none',
      '-o', 'ControlPersist=no',
      '-N',
      '-L', `${tunnel.localSocketPath}:/tmp/herdr-default.sock`,
      'dev@air.example',
    ])

    // Real RPC through forwarded Unix socket works!
    const snap = await client.request('session.snapshot', {})
    assert.equal(snap.snapshot.panes.length, 3)

    // Simulate unexpected tunnel drop -> transitions to degraded -> auto-reconnects via backoff!
    const statusHistory = []
    tunnel.on('status', (ev) => statusHistory.push(ev.status))
    const droppedChild = currentChild
    droppedChild.closeProxy()
    droppedChild.stderr.emit('data', 'Connection reset by peer\n')
    droppedChild.emit('close', 255, null)

    assert.equal(statusHistory[0], 'degraded')

    // Wait for reconnect to succeed
    await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('tunnel did not reconnect')), 1500)
      const check = () => {
        if (tunnel.status === 'connected' && spawned.length >= 2) {
          clearTimeout(deadline)
          resolve()
        } else {
          setTimeout(check, 20)
        }
      }
      check()
    })
    assert.ok(spawned.length >= 2)
    assert.equal(tunnel.status, 'connected')

    // Verify client works again over reconnected forwarded socket
    const snap2 = await client.request('session.snapshot', {})
    assert.equal(snap2.snapshot.panes.length, 3)

    // stop() kills active child and cleans up local temp socket
    const activeChild = currentChild
    const localSock = tunnel.localSocketPath
    tunnel.stop()
    assert.equal(activeChild.killed, true)
    assert.equal(tunnel.status, 'offline')
    assert.equal(existsSync(localSock), false)
  })

  it('CliMachineClient supports full HerdrClient duck-type + convenience methods with shell:false', async () => {
    const world = makeSampleWorld()
    const calls = []
    const runner = async (cmd, args, opts) => {
      calls.push({ cmd, args, opts })
      const method = args[args.indexOf('api') + 1]
      if (method === 'snapshot') return { ok: true, code: 0, stdout: JSON.stringify(world.snapshot()), stderr: '' }
      if (method === 'pane.read') return { ok: true, code: 0, stdout: JSON.stringify({ read: { pane_id: 'w1:p1', revision: 5, text: 'hello' } }), stderr: '' }
      if (method === 'pane.layout') return { ok: true, code: 0, stdout: JSON.stringify({ rect: { x: 0, y: 0, width: 120, height: 40 } }), stderr: '' }
      if (method === 'pane.scroll') return { ok: true, code: 0, stdout: JSON.stringify({ offset_from_bottom: 10, max_offset_from_bottom: 200, viewport_rows: 40 }), stderr: '' }
      if (method === 'agent.start') return { ok: true, code: 0, stdout: JSON.stringify({ agent: { pane_id: 'w1:p9' } }), stderr: '' }
      return { ok: true, code: 0, stdout: JSON.stringify({ type: 'ok' }), stderr: '' }
    }

    const cli = new CliMachineClient({ label: 'winbox', session: 'main', herdrBin: '/tmp/demo/herdr', runner })
    const snap = await cli.snapshot()
    assert.equal(snap.snapshot.panes.length, 3)

    const read = await cli.paneRead('w1:p1', { source: 'recent_unwrapped', format: 'ansi' })
    assert.equal(read.read.text, 'hello')
    assert.ok(calls.at(-1).args.includes('recent-unwrapped'))

    await cli.paneSend('w1:p1', 'run build')
    await cli.paneKeys('w1:p1', ['enter', 'shift+tab'])
    await cli.paneInterrupt('w1:p1')
    assert.deepEqual(calls.at(-1).args.slice(-2), ['w1:p1', 'ctrl+c'])

    const scroll = await cli.paneScroll('w1:p1', { offsetFromBottom: 10 })
    assert.equal(scroll.offset_from_bottom, 10)
    await cli.paneZoom('w1:p1', { mode: 'toggle' })
    await cli.paneResize('w1:p1', { direction: 'right', amount: 0.1 })
    const layout = await cli.paneLayout('w1:p1')
    assert.equal(layout.rect.width, 120)
    const spawned = await cli.paneSpawn({ name: 'alpha', kind: 'claude', cwd: '/tmp/demo/repo' })
    assert.equal(spawned.agent.pane_id, 'w1:p9')

    for (const c of calls) {
      assert.equal(c.opts.shell, false)
      assert.equal(c.args[0], '--machine')
      assert.equal(c.args[1], 'winbox')
      assert.ok(!c.args.includes('--session'), 'must not combine --machine with --session')
      assert.equal(c.args[2], 'api')
    }

    // Verify `{ id, result: { snapshot } }` real CLI envelope unwrapping
    const envelopeCli = new CliMachineClient({
      label: 'air',
      herdrBin: '/tmp/demo/herdr',
      runner: async () => ({ ok: true, code: 0, stdout: JSON.stringify({ id: 'cli:api:snapshot', result: { snapshot: world.snapshot() } }), stderr: '' }),
    })
    const envSnap = await envelopeCli.snapshot()
    assert.equal(envSnap.snapshot.panes.length, 3)

    // Also test buildCliArgs directly
    assert.deepEqual(buildCliArgs('air', 'session.snapshot'), ['--machine', 'air', 'api', 'snapshot'])
    assert.deepEqual(buildCliArgs('air', 'session.snapshot', {}, 'default'), ['--machine', 'air', 'api', 'snapshot'])

    cli.close()
    await assert.rejects(() => cli.snapshot(), /closed/)
  })

  it('createRemoteMachineClient falls back from failed SSH tunnel to CliMachineClient, and skips SSH on Windows', async () => {
    const world = makeSampleWorld()
    const sshSpawns = []
    const cliCalls = []

    // Case 1: POSIX SSH tunnel fails immediately -> falls back to CliMachineClient
    const remote1 = createRemoteMachineClient({
      label: 's101',
      target: 'dev@s101.example',
      platform: 'darwin',
      remoteSocketPath: '/tmp/herdr-default.sock',
      readyTimeoutMs: 500,
      spawn: (cmd, args) => {
        sshSpawns.push({ cmd, args })
        const child = makeMockChild()
        queueMicrotask(() => {
          child.stderr.emit('data', 'channel_setup_fwd_listener: Unix forwarding disabled\n')
          child.emit('close', 255, null)
        })
        return child
      },
      runner: async (cmd, args) => {
        cliCalls.push({ cmd, args })
        if (args.includes('snapshot')) {
          return { ok: true, code: 0, stdout: JSON.stringify(world.snapshot()), stderr: '' }
        }
        return { ok: true, code: 0, stdout: JSON.stringify({ type: 'ok' }), stderr: '' }
      },
    })
    cleanups.push(() => remote1.stop())

    const res1 = await remote1.connect()
    assert.equal(res1.ok, true)
    assert.equal(sshSpawns.length, 1)
    assert.equal(remote1.transport, 'cli')
    assert.equal(remote1.status, 'connected')
    assert.ok(remote1.getClient() instanceof CliMachineClient)

    // Case 2: Windows remote or platform === 'win32' skips SSH completely
    let winSshCount = 0
    const remote2 = createRemoteMachineClient({
      label: 'winbox',
      target: 'dev@win.example',
      platform: 'darwin',
      remotePlatform: 'windows',
      spawn: () => { winSshCount += 1; return makeMockChild() },
      runner: async () => ({ ok: true, code: 0, stdout: JSON.stringify(world.snapshot()), stderr: '' }),
    })
    cleanups.push(() => remote2.stop())

    const res2 = await remote2.connect()
    assert.equal(res2.ok, true)
    assert.equal(winSshCount, 0)
    assert.equal(remote2.transport, 'cli')
    assert.equal(remote2.status, 'connected')

    // Case 3: Both SSH and CLI fail -> offline with combined lastError
    const remote3 = createRemoteMachineClient({
      label: 'deadbox',
      target: 'dev@dead.example',
      platform: 'linux',
      remoteSocketPath: '/tmp/herdr-default.sock',
      readyTimeoutMs: 300,
      spawn: () => {
        const child = makeMockChild()
        queueMicrotask(() => {
          child.stderr.emit('data', 'Permission denied\n')
          child.emit('close', 255, null)
        })
        return child
      },
      runner: async () => ({ ok: false, code: 1, stdout: '', stderr: 'connection refused' }),
    })
    cleanups.push(() => remote3.stop())
    const res3 = await remote3.connect()
    assert.equal(res3.ok, false)
    assert.equal(remote3.status, 'offline')
    assert.match(remote3.lastError, /Permission denied/)
  })
})

/* ========================================================================== 3. RemoteHerdrProvider & Manager */

describe('RemoteHerdrProvider & RemoteHerdrManager: namespacing, readOnly guard, connect-all', () => {
  const cleanups = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()()
  })

  it('namespaces panes as m:<label>:*, tags remote metadata, and blocks writes when readOnly is true', async () => {
    const world = makeSampleWorld()
    const fake = await startFakeHerdr({ world })
    cleanups.push(() => fake.close())

    const client = new HerdrClient({ socketPath: fake.socketPath })
    cleanups.push(() => client.close())

    const provider = new RemoteHerdrProvider({
      label: 'air',
      target: 'dev@air.example',
      readOnly: true,
      client,
      policy: 'all',
      pollIntervalMs: 5000,
    })
    cleanups.push(() => provider.stop())

    const registry = new ProviderRegistry()
    // Register a local herdr provider with colliding raw pane id `w1:p1`
    registry.register({
      id: 'herdr',
      kind: 'herdr',
      listPanes: () => [{ id: 'w1:p1', workspaceId: 'w1', tabId: 'w1:t1', title: 'local', agent: null }],
    })
    registry.register(provider)

    await provider.start()

    const allPanes = registry.listPanes()
    assert.equal(allPanes.length, 4) // 1 local + 3 remote
    assert.equal(allPanes[0].id, 'w1:p1')

    const remoteP1 = allPanes.find((p) => p.id === 'm:air:w1:p1')
    assert.ok(remoteP1)
    assert.equal(remoteP1.workspaceId, 'm:air:w1')
    assert.equal(remoteP1.tabId, 'm:air:w1:t1')
    assert.equal(remoteP1.machine, 'air')
    assert.equal(remoteP1.isRemote, true)
    assert.equal(remoteP1.remoteTarget, 'dev@air.example')
    assert.equal(remoteP1.focused, false)
    // Read-only lock enforced on pane metadata!
    assert.equal(remoteP1.writable, false)
    assert.equal(remoteP1.writableReason, 'policy-read-only')

    const remoteShell = allPanes.find((p) => p.id === 'm:air:w1:p3')
    assert.equal(remoteShell.writable, false)
    assert.equal(remoteShell.writableReason, 'not-an-agent')

    // Write methods blocked with `{ ok: false, error: 'machine-read-only' }` and ZERO writes reach herdr!
    const blockedAct = await registry.act({ verb: 'prompt', pane: 'm:air:w1:p1', text: 'hello' })
    assert.equal(blockedAct.ok, false)
    assert.equal(blockedAct.error, MACHINE_READ_ONLY_ERROR)
    assert.equal(fake.writeRequests().length, 0)

    const blockedSpawn = await provider.spawn({ kind: 'claude', cwd: '/tmp/demo/repo' })
    assert.equal(blockedSpawn.ok, false)
    assert.equal(blockedSpawn.error, MACHINE_READ_ONLY_ERROR)
    assert.equal(fake.writeRequests().length, 0)

    // Terminal client descriptor exposes readOnly: true and rawPaneId
    const termRo = provider.getTerminalClient('m:air:w1:p1')
    assert.equal(termRo.client, client)
    assert.equal(termRo.rawPaneId, 'w1:p1')
    assert.equal(termRo.readOnly, true)

    // Screen and frames work even when readOnly
    const screen = await registry.screen('m:air:w1:p2')
    assert.equal(screen.ok, true)
    assert.equal(screen.paneId, 'm:air:w1:p2')
    assert.equal(screen.revision, 9)
    assert.match(screen.text, /Approve file edit/)

    const frames = await registry.frames('m:air:w1:p1')
    assert.equal(frames.ok, true)
    assert.equal(frames.source, 'screen')

    // Unlock readOnly live -> writes now succeed and preserve strict expectRevision!
    provider.setReadOnly(false)
    assert.equal(provider.listPanes().find((p) => p.id === 'm:air:w1:p1').writable, true)
    assert.equal(provider.getTerminalClient('m:air:w1:p1').readOnly, false)

    const promptRes = await registry.act({ verb: 'prompt', pane: 'm:air:w1:p1', text: 'run unit tests' })
    assert.equal(promptRes.ok, true)
    assert.equal(promptRes.pane, 'm:air:w1:p1')
    assert.equal(fake.requestsOf('agent.prompt').length, 1)
    assert.equal(fake.requestsOf('agent.prompt')[0].params.target, 'w1:p1')

    // Stale expectRevision on blocked pane is refused (409 screen-changed)
    await assert.rejects(
      () => registry.act({ verb: 'answer', pane: 'm:air:w1:p2', text: 'y', enter: true, expectRevision: 1 }),
      (err) => err.reason === 'screen-changed' && err.status === 409,
    )

    // Fresh expectRevision succeeds
    const ansRes = await registry.act({ verb: 'answer', pane: 'm:air:w1:p2', text: 'y', enter: true, expectRevision: 9 })
    assert.equal(ansRes.ok, true)
    assert.equal(ansRes.pane, 'm:air:w1:p2')

    // parseRemotePaneId checks
    assert.deepEqual(parseRemotePaneId('m:air:w1:p1'), { label: 'air', rawPaneId: 'w1:p1' })
    assert.equal(parseRemotePaneId('w1:p1'), null)
    assert.equal(parseRemotePaneId('bot:foo'), null)
  })

  it('RemoteHerdrManager respects opt-in discovery, toggle, connectAllReachable, and pane client routing', async () => {
    const dir = makeTempDir()
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const configPath = path.join(dir, 'machines.json')

    const fakeAir = await startFakeHerdr({ world: makeSampleWorld() })
    const fakeS101 = await startFakeHerdr({ world: makeSampleWorld() })
    cleanups.push(() => fakeAir.close())
    cleanups.push(() => fakeS101.close())

    const createdClients = []
    const clientFactory = (record) => {
      createdClients.push(record.label)
      const sock = record.label === 'air' ? fakeAir.socketPath : fakeS101.socketPath
      let active = null
      let status = 'offline'
      return {
        label: record.label,
        target: record.target,
        session: record.session,
        get status() { return status },
        get transport() { return 'ssh-tunnel' },
        get latencyMs() { return record.label === 'air' ? 14 : 29 },
        get lastError() { return null },
        getClient() { return active },
        async connect() {
          active = new HerdrClient({ socketPath: sock })
          status = 'connected'
          return { ok: true, status, transport: 'ssh-tunnel', latencyMs: 14, lastError: null }
        },
        async reconnect() {
          active?.close()
          active = new HerdrClient({ socketPath: sock })
          status = 'connected'
          return { ok: true, status, transport: 'ssh-tunnel', latencyMs: 14, lastError: null }
        },
        stop() {
          active?.close()
          active = null
          status = 'offline'
        },
        onStatus: () => () => {},
      }
    }

    const runner = async (_cmd, args) => {
      if (args.includes('list')) {
        return {
          ok: true,
          code: 0,
          stdout: JSON.stringify([
            { id: 'air', label: 'air', target: 'dev@air.example' },
            { id: 's101', label: 's101', target: 'dev@s101.example' },
            { id: 'offline-host', label: 'offline-host', target: 'dev@off.example' },
          ]),
          stderr: '',
        }
      }
      return {
        ok: true,
        code: 0,
        stdout: JSON.stringify([
          { label: 'air', reachable: true, latency_ms: 14 },
          { label: 's101', reachable: true, latency_ms: 29 },
          { label: 'offline-host', reachable: false, error: 'host down' },
        ]),
        stderr: '',
      }
    }

    const providerRegistry = new ProviderRegistry()
    const manager = new RemoteHerdrManager({
      configPath,
      providerRegistry,
      runner,
      clientFactory,
      herdrBin: 'herdr',
      pollIntervalMs: 5000,
    })
    cleanups.push(() => manager.stopAll())

    // 1. Discover NEVER auto-connects any machine!
    const initial = await manager.discover()
    assert.equal(initial.length, 3)
    assert.deepEqual(createdClients, [])
    assert.equal(providerRegistry.listPanes().length, 0)

    // 2. Toggle one machine ON -> connects, registers provider, routes getClientForPane
    const airView = await manager.toggle('air', { fleetEnabled: true })
    assert.equal(airView.fleetEnabled, true)
    assert.equal(airView.status, 'connected')
    assert.equal(airView.paneCount, 3)
    assert.equal(airView.activeCount, 2) // working + blocked
    assert.equal(providerRegistry.listPanes().length, 3)

    const routed = manager.getClientForPane('m:air:w1:p1')
    assert.ok(routed)
    assert.equal(routed.rawPaneId, 'w1:p1')
    assert.equal(routed.readOnly, false)
    assert.equal(manager.getClientForPane('w1:p1'), null)

    // Toggle readOnly live without recreating client
    const airRo = await manager.toggle('air', { readOnly: true })
    assert.equal(airRo.readOnly, true)
    assert.equal(manager.getClientForPane('m:air:w1:p1').readOnly, true)
    assert.deepEqual(createdClients, ['air'])

    // Toggle OFF -> unregisters provider and stops tunnel
    const airOff = await manager.toggle('air', { fleetEnabled: false })
    assert.equal(airOff.fleetEnabled, false)
    assert.equal(airOff.status, 'offline')
    assert.equal(providerRegistry.listPanes().length, 0)
    assert.equal(manager.getClientForPane('m:air:w1:p1'), null)

    // 3. connectAllReachable connects air & s101 ONLY (skips offline-host)
    const allRes = await manager.connectAllReachable()
    assert.equal(allRes.ok, true)
    assert.deepEqual([...allRes.connected].sort(), ['air', 's101'])
    assert.deepEqual(allRes.failed, [])
    assert.equal(providerRegistry.listPanes().length, 6)
    assert.equal(manager.listMachines().find((m) => m.label === 'offline-host').fleetEnabled, false)

    // 4. Add & remove custom machine
    const added = await manager.addMachine({ label: 'custom-1', target: 'ops@custom.example', session: 'ops', readOnly: true })
    assert.equal(added.discovered, false)
    assert.equal(added.fleetEnabled, false)
    await manager.removeMachine('custom-1')
    assert.equal(manager.listMachines().find((m) => m.label === 'custom-1'), undefined)
  })

  it('integrates end-to-end with FleetService preserving local w1:p1 and routing m:<label>:* safely', async () => {
    const dir = makeTempDir()
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const localFake = await startFakeHerdr({ world: makeSampleWorld() })
    const remoteFake = await startFakeHerdr({ world: makeSampleWorld() })
    cleanups.push(() => localFake.close())
    cleanups.push(() => remoteFake.close())

    const localClient = new HerdrClient({ socketPath: localFake.socketPath })
    const localState = new HerdrState(localClient, { pollIntervalMs: 5000 })
    const store = new FleetStore({ file: path.join(dir, 'store.json') })
    const registry = new ProviderRegistry()

    const remoteClient = new HerdrClient({ socketPath: remoteFake.socketPath })
    const remoteProvider = new RemoteHerdrProvider({
      label: 'air',
      target: 'dev@air.example',
      readOnly: true,
      client: remoteClient,
      store,
      pollIntervalMs: 5000,
    })
    registry.register(remoteProvider)

    const service = new FleetService({
      client: localClient,
      state: localState,
      store,
      registry,
    })
    cleanups.push(() => {
      service.stop()
      remoteProvider.stop()
      localClient.close()
      remoteClient.close()
    })

    await remoteProvider.start()
    await service.start()

    const state = service.state()
    // 3 local + 3 remote panes cleanly merged without colliding
    assert.equal(state.panes.length, 6)
    const localP1 = state.panes.find((p) => p.id === 'w1:p1')
    const remoteP1 = state.panes.find((p) => p.id === 'm:air:w1:p1')
    assert.ok(localP1)
    assert.ok(remoteP1)
    assert.equal(localP1.writable, true)
    assert.equal(remoteP1.writable, false)
    assert.equal(remoteP1.machine, 'air')
    assert.equal(remoteP1.isRemote, true)

    // FleetService.act respects remote readOnly lock
    const roRes = await service.act({ verb: 'prompt', pane: 'm:air:w1:p1', text: 'noop' })
    assert.equal(roRes.ok, false)
    assert.equal(roRes.error, MACHINE_READ_ONLY_ERROR)
    assert.equal(remoteFake.writeRequests().length, 0)

    // FleetService.screen routes to remote pane
    const scr = await service.screen('m:air:w1:p2')
    assert.equal(scr.ok, true)
    assert.equal(scr.paneId, 'm:air:w1:p2')
    assert.match(scr.text, /Approve file edit/)
  })
})

/* ========================================================================== 4. machines-http.js */

describe('machines-http: all /plugin/fleet/machines* routes & auth guards', () => {
  const cleanups = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()()
  })

  it('enforces auth (both connection & authCheck), method checks, JSON content-type, and handles all 6 routes', async () => {
    const dir = makeTempDir()
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const configPath = path.join(dir, 'machines.json')
    const fake = await startFakeHerdr({ world: makeSampleWorld() })
    cleanups.push(() => fake.close())

    const runner = async (_cmd, args) => {
      if (args.includes('list')) {
        return { ok: true, code: 0, stdout: JSON.stringify([{ id: 'm1', label: 'air', target: 'dev@air.example', session: 'main' }]), stderr: '' }
      }
      return { ok: true, code: 0, stdout: JSON.stringify([{ label: 'air', reachable: true, latency_ms: 11 }]), stderr: '' }
    }

    const manager = new RemoteHerdrManager({
      configPath,
      runner,
      herdrBin: 'herdr',
      clientFactory: (record) => {
        let active = null
        let status = 'offline'
        return {
          label: record.label,
          target: record.target,
          session: record.session,
          get status() { return status },
          get transport() { return 'ssh-tunnel' },
          get latencyMs() { return 11 },
          get lastError() { return null },
          getClient() { return active },
          async connect() { active = new HerdrClient({ socketPath: fake.socketPath }); status = 'connected'; return { ok: true } },
          async reconnect() { active?.close(); active = new HerdrClient({ socketPath: fake.socketPath }); status = 'connected'; return { ok: true } },
          stop() { active?.close(); active = null; status = 'offline' },
          onStatus: () => () => {},
        }
      },
    })
    cleanups.push(() => manager.stopAll())
    await manager.discover()

    // 1. Auth rejection via `authCheck`
    let allowAuth = false
    const srv = await bootMachinesHttp({
      manager,
      authCheck: () => allowAuth,
    })
    cleanups.push(() => srv.close())

    const unauth = await fetch(srv.url(MACHINES_PATHS.list))
    assert.equal(unauth.status, 403)
    const unauthBody = await unauth.json()
    assert.equal(unauthBody.ok, false)
    assert.equal(unauthBody.reason, 'forbidden')

    // Enable auth
    allowAuth = true

    // 2. Method not allowed (405) + Allow header
    const wrongMethod = await fetch(srv.url(MACHINES_PATHS.toggle), { method: 'GET' })
    assert.equal(wrongMethod.status, 405)
    assert.equal(wrongMethod.headers.get('allow'), 'POST')

    // 3. Unsupported media type (415) on POST without application/json
    const badCt = await postJson(srv.url(MACHINES_PATHS.toggle), { label: 'air', fleetEnabled: true }, { 'content-type': 'text/plain' })
    assert.equal(badCt.status, 415)

    // 4. GET /plugin/fleet/machines — verify exact response item fields
    const listRes = await fetch(srv.url(MACHINES_PATHS.list))
    assert.equal(listRes.status, 200)
    const listBody = await listRes.json()
    assert.equal(listBody.ok, true)
    assert.equal(listBody.machines.length, 1)
    const item = listBody.machines[0]
    for (const key of ['id', 'label', 'target', 'session', 'discovered', 'reachable', 'latencyMs', 'fleetEnabled', 'readOnly', 'status', 'transport', 'paneCount', 'activeCount', 'lastError']) {
      assert.ok(Object.hasOwn(item, key), `missing key: ${key}`)
    }
    assert.equal(item.fleetEnabled, false)
    assert.equal(item.status, 'offline')

    // 5. POST /plugin/fleet/machines/toggle
    const toggleRes = await postJson(srv.url(MACHINES_PATHS.toggle), { label: 'air', fleetEnabled: true, readOnly: true })
    assert.equal(toggleRes.status, 200)
    const toggleBody = await toggleRes.json()
    assert.equal(toggleBody.ok, true)
    assert.equal(toggleBody.machine.fleetEnabled, true)
    assert.equal(toggleBody.machine.readOnly, true)
    assert.equal(toggleBody.machine.status, 'connected')
    assert.equal(toggleBody.machine.paneCount, 3)

    // Invalid label rejected with 400
    const badLabel = await postJson(srv.url(MACHINES_PATHS.toggle), { label: '../bad', fleetEnabled: true })
    assert.equal(badLabel.status, 400)
    assert.equal((await badLabel.json()).reason, 'invalid-request')

    // 6. POST /plugin/fleet/machines/reconnect
    const recRes = await postJson(srv.url(MACHINES_PATHS.reconnect), { label: 'air' })
    assert.equal(recRes.status, 200)
    assert.equal((await recRes.json()).machine.status, 'connected')

    // 7. POST /plugin/fleet/machines/connect-all (even with empty JSON body)
    const allRes = await postJson(srv.url(MACHINES_PATHS.connectAll), '')
    assert.equal(allRes.status, 200)
    const allBody = await allRes.json()
    assert.equal(allBody.ok, true)
    assert.deepEqual(allBody.connected, ['air'])

    // 8. POST /plugin/fleet/machines/add & remove
    const addRes = await postJson(srv.url(MACHINES_PATHS.add), {
      label: 'edge-1',
      target: 'ops@edge.example',
      session: 'ops',
      readOnly: true,
    })
    assert.equal(addRes.status, 200)
    const addBody = await addRes.json()
    assert.equal(addBody.machine.label, 'edge-1')
    assert.equal(addBody.machine.fleetEnabled, false)
    assert.equal(addBody.machine.readOnly, true)

    // Reject flag-injection target on add
    const badTarget = await postJson(srv.url(MACHINES_PATHS.add), { label: 'evil', target: '-oProxyCommand=sh' })
    assert.equal(badTarget.status, 400)

    const remRes = await postJson(srv.url(MACHINES_PATHS.remove), { label: 'edge-1' })
    assert.equal(remRes.status, 200)
    const remBody = await remRes.json()
    assert.equal(remBody.ok, true)
    assert.equal(remBody.removed, true)

    // Removing unknown machine returns 404
    const remMissing = await postJson(srv.url(MACHINES_PATHS.remove), { label: 'does-not-exist' })
    assert.equal(remMissing.status, 404)

    // 9. installMachineRoutes registers all 6 exact paths via ctx.effect (v2-http.js convention)
    const registered = []
    const effects = []
    const ctx = {
      connection: { requestRejection: () => undefined },
      logger: { warn: () => {} },
      webServer: {
        register: (spec) => {
          registered.push(spec)
          return () => {}
        },
      },
      effect: (fn, label) => {
        effects.push(label)
        fn()
      },
    }
    installMachineRoutes(ctx, { manager })
    assert.equal(registered.length, Object.values(MACHINES_PATHS).length)
    assert.deepEqual(
      registered.map((r) => r.path).sort(),
      Object.values(MACHINES_PATHS).sort(),
    )
    assert.ok(registered.every((r) => r.kind === 'exact' && typeof r.handler === 'function'))
    assert.equal(effects.length, Object.values(MACHINES_PATHS).length)

    // 10. Fail-closed auth when neither connection nor authCheck is passed, plus v2-http connection.requestRejection
    const closedSrv = await bootMachinesHttp({ manager })
    cleanups.push(() => closedSrv.close())
    assert.equal((await fetch(closedSrv.url(MACHINES_PATHS.list))).status, 403)

    let connReject = 'denied'
    let customJsonCalled = 0
    const connSrv = await bootMachinesHttp({
      manager,
      connection: { requestRejection: () => connReject },
      json: (res, status, payload, headers = {}) => {
        customJsonCalled += 1
        const text = JSON.stringify(payload)
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
        res.end(text)
      },
    })
    cleanups.push(() => connSrv.close())
    assert.equal((await fetch(connSrv.url(MACHINES_PATHS.list))).status, 403)
    connReject = undefined
    const okConn = await fetch(connSrv.url(`${MACHINES_PATHS.list}?refresh=1`))
    assert.equal(okConn.status, 200)
    assert.ok(customJsonCalled >= 2)
  })
})
