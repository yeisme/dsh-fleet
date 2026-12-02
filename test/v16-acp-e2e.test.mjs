import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { AcpProvider } from '../lib/fleet/providers/acp.js'
import { ProviderRegistry } from '../lib/fleet/providers/registry.js'
import { FleetService } from '../lib/fleet/service.js'
import { FleetStore } from '../lib/fleet/store.js'
import { createAcpModule } from '../lib/app/modules/acp.js'
import { composeFleet } from '../lib/app/compose.js'
import {
  BUILTIN_PRESETS,
  discoverAcpPresets,
  getAcpSearchDirs,
  loadAcpProfiles,
  resolveAcpBinary,
  saveAcpProfile,
} from '../lib/fleet/acp-discovery.js'
import { createApiRouter } from '../lib/api/router.js'
import { registerRoutes as registerAcpRoutes } from '../lib/api/routes/acp.js'

const MOCK_V16_ACP_AGENT = `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

const sessionId = 'v16-sess-' + process.pid
let activePromptId = null

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}
function sendUpdate(update) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } })
}

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let msg
  try { msg = JSON.parse(trimmed) } catch { return }

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: 'mock-v16-acp', title: 'Mock V16 ACP', version: '1.0.0' },
      },
    })
    return
  }

  if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId,
        models: {
          currentModelId: 'gpt-5-codex',
          availableModels: [
            { modelId: 'gpt-5-codex', name: 'GPT-5 Codex' },
            { modelId: 'gemini-3-pro', name: 'Gemini 3 Pro' },
          ],
        },
        modes: {
          currentModeId: 'build',
          availableModes: [
            { id: 'build', name: 'Build' },
            { id: 'plan', name: 'Plan' },
          ],
        },
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: 'gpt-5-codex',
            options: [{ value: 'gpt-5-codex', name: 'GPT-5 Codex' }],
          },
        ],
      },
    })
    return
  }

  if (msg.method === 'session/prompt') {
    activePromptId = msg.id
    const text = msg.params?.prompt?.[0]?.text || ''
    if (text.includes('hang-for-cancel')) {
      sendUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Working on slow task...' } })
      return
    }
    sendUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'V16 ACK: ' + text } })
    send({ jsonrpc: '2.0', id: activePromptId, result: { stopReason: 'end_turn' } })
    activePromptId = null
    return
  }

  if (msg.method === 'session/cancel') {
    if (activePromptId !== null) {
      const id = activePromptId
      activePromptId = null
      send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } })
    }
  }
})
`

const FAILING_STDERR_AGENT = `
const padding = 'noise-line '.repeat(300) + '\\n'
process.stderr.write(padding)
process.stderr.write('Auth failed with Bearer super_secret_token_999 and sk-ant-secretkey1234567890\\n')
process.exit(1)
`

const LONG_STDERR_AGENT = `
process.stderr.write('ERR_PREFIX:' + 'x'.repeat(400) + '\\n')
process.exit(1)
`

async function waitFor(predicate, { timeoutMs = 5_000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = predicate()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error('Timed out waiting for condition')
}

function createOfflineHerdrMocks() {
  const client = {
    request: async () => {
      throw new Error('herdr should not be called for ACP panes')
    },
  }
  const state = {
    snapshot: { panes: [], workspaces: [], layouts: [] },
    health: {
      connected: false,
      socket: null,
      version: null,
      protocol: null,
      lastOkAt: null,
      error: 'offline',
      session: null,
    },
    stale: false,
    start: async () => {},
    stop: () => {},
    on: () => {},
    off: () => {},
  }
  return { client, state }
}

async function startHttpServer(handler) {
  const server = http.createServer((req, res) => { void handler(req, res) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

describe('V16 ACP Runtime & ProviderRegistry E2E', () => {
  const cleanups = []
  const tempDirs = []
  const originalDshHome = process.env.DSH_HOME

  const makeTmp = (prefix) => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      try { await fn() } catch { /* ignore */ }
    }
    if (originalDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = originalDshHome
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  })

  it('LINK #1: registers AcpProvider into ProviderRegistry and drives ACP end-to-end through FleetService (even with Herdr offline)', async () => {
    const root = makeTmp('dsh-v16-acp-link1-')
    const workDir = join(root, 'repo')
    mkdirSync(workDir, { recursive: true })

    const registry = new ProviderRegistry()
    const store = new FleetStore({ file: join(root, 'store.json') })
    const { client, state } = createOfflineHerdrMocks()
    const service = new FleetService({ client, state, store, registry })
    cleanups.push(() => service.stop())

    const acpModule = createAcpModule({
      registry,
      store,
      policy: () => ({ write: store.policy, dshPanes: store.dshPanes }),
      profilesPath: join(root, 'acp-agents.json'),
      historyDir: join(root, 'acp-sessions'),
    })
    cleanups.push(() => acpModule.dispose())

    assert.equal(registry.get('acp'), acpModule.provider, 'AcpProvider must be registered immediately on creation')

    await service.start()
    let changeEvents = 0
    const unsub = service.onChange(() => { changeEvents += 1 })
    cleanups.push(unsub)

    const session = await acpModule.start({
      command: process.execPath,
      args: ['-e', MOCK_V16_ACP_AGENT],
      cwd: workDir,
      kind: 'opencode',
      title: 'V16 Live ACP',
    })

    assert.ok(session.id.startsWith('acp:'))
    assert.ok(changeEvents > 0, 'FleetService must emit onChange immediately when ACP session connects')

    // FleetService.state().panes includes live acp:* pane with runtime metadata from session/new
    const listedPane = service.state().panes.find((p) => p.id === session.id)
    assert.ok(listedPane, 'FleetService.state().panes must include live acp:* pane')
    assert.equal(listedPane.title, 'V16 Live ACP')
    assert.equal(listedPane.writable, true)
    assert.equal(listedPane.runtime?.model, 'GPT-5 Codex')
    assert.equal(listedPane.runtime?.mode, 'Build')
    assert.equal(listedPane.runtime?.models?.currentModelId, 'gpt-5-codex')
    assert.equal(listedPane.runtime?.modes?.currentModeId, 'build')
    assert.ok(Array.isArray(listedPane.runtime?.configOptions))

    // FleetService.act({ verb: 'prompt' }) dispatches cleanly to AcpProvider
    const actRes = await service.act({ pane: session.id, verb: 'prompt', text: 'ping-v16' })
    assert.equal(actRes.ok, true)
    assert.equal(actRes.pane, session.id)
    assert.equal(actRes.verb, 'prompt')

    await waitFor(() => service.state().panes.find((p) => p.id === session.id)?.status === 'done')

    // FleetService.frames() returns live ACP frames
    const framesRes = await service.frames(session.id)
    assert.equal(framesRes.ok, true)
    assert.equal(framesRes.paneId, session.id)
    assert.equal(framesRes.source, 'transcript')
    assert.ok(framesRes.frames.some((f) => f.kind === 'text' && f.role === 'assistant' && f.text.includes('V16 ACK: ping-v16')))

    // FleetService.screen() returns live ACP screen text
    const screenRes = await service.screen(session.id)
    assert.equal(screenRes.ok, true)
    assert.equal(screenRes.paneId, session.id)
    assert.match(screenRes.text, /V16 ACK: ping-v16/)

    // FleetService.act({ verb: 'interrupt' }) cancels an in-flight turn
    await service.act({ pane: session.id, verb: 'prompt', text: 'hang-for-cancel' })
    await waitFor(() => service.state().panes.find((p) => p.id === session.id)?.status === 'working')
    const cancelRes = await service.act({ pane: session.id, verb: 'interrupt' })
    assert.equal(cancelRes.ok, true)
    assert.equal(cancelRes.verb, 'interrupt')
    await waitFor(() => service.state().panes.find((p) => p.id === session.id)?.status === 'idle')

    // Toggling ACP off unregisters from ProviderRegistry cleanly; toggling back on re-registers cleanly
    assert.deepEqual(await acpModule.start({ enabled: false }), { ok: true, enabled: false })
    assert.equal(registry.get('acp'), null, 'Provider must be unregistered when ACP is disabled')
    assert.equal(service.state().panes.some((p) => p.id === session.id), false)

    assert.deepEqual(await acpModule.start({ enabled: true }), { ok: true, enabled: true })
    assert.ok(acpModule.provider)
    assert.equal(registry.get('acp'), acpModule.provider, 'Provider must be re-registered when ACP is re-enabled')
  })

  it('LINK #2: resolveConfig preserves caller cwd/title/name/env/argv, resolves binary path, expands ~, and generates unique session IDs', async () => {
    const root = makeTmp('dsh-v16-acp-link2-')
    const binDir = join(root, 'bin')
    const workDir = join(root, 'project')
    mkdirSync(binDir, { recursive: true })
    mkdirSync(workDir, { recursive: true })

    const fakeOpencode = join(binDir, 'opencode')
    writeFileSync(fakeOpencode, '#!/bin/sh\nexit 0\n')
    chmodSync(fakeOpencode, 0o755)

    const profilesPath = join(root, 'acp-agents.json')
    const historyDir = join(root, 'acp-sessions')
    const acpModule = createAcpModule({ profilesPath, historyDir })
    cleanups.push(() => acpModule.dispose())

    // Caller cwd, title, name, env win over preset defaults; undefined keys do NOT wipe preset defaults
    const cfg1 = acpModule.resolveConfig({
      presetId: 'opencode-acp',
      cwd: '~/v16-custom-cwd',
      title: 'Custom OpenCode Title',
      kind: undefined,
      prompt: undefined,
      env: { CUSTOM_FLAG: '1' },
      path: binDir,
    })
    const cfg2 = acpModule.resolveConfig({
      presetId: 'opencode-acp',
      cwd: '~/v16-custom-cwd',
      path: binDir,
    })

    assert.notEqual(cfg1.id, cfg2.id, 'Repeated launches without explicit id must generate unique IDs')
    assert.match(cfg1.id, /^opencode-acp-[0-9a-f]{6}$/)
    assert.match(cfg2.id, /^opencode-acp-[0-9a-f]{6}$/)
    assert.equal(cfg1.cwd, join(homedir(), 'v16-custom-cwd'))
    assert.equal(cfg1.title, 'Custom OpenCode Title')
    assert.equal(cfg1.kind, 'opencode', 'undefined caller kind must not clobber preset kind')
    assert.equal(cfg1.presetId, 'opencode-acp')
    assert.equal(cfg1.command, fakeOpencode, 'command matching preset binary must resolve to source.resolvedPath')
    assert.deepEqual(cfg1.args, ['acp'])
    assert.deepEqual(cfg1.argv, [fakeOpencode, 'acp'])
    assert.deepEqual(cfg1.env, { CUSTOM_FLAG: '1' })

    // Profile env merges with caller env (caller wins on conflict, profile defaults kept)
    acpModule.saveProfile({
      id: 'my-custom',
      name: 'My Custom ACP',
      argv: ['/usr/bin/env', 'my-agent'],
      cwd: '/tmp',
      env: { BASE_KEY: 'from-profile', OVERRIDE_KEY: 'old' },
    })
    const profCfg = acpModule.resolveConfig({
      profileId: 'my-custom',
      cwd: workDir,
      env: { OVERRIDE_KEY: 'new', CALLER_KEY: 'yes' },
    })
    assert.equal(profCfg.cwd, workDir, 'caller cwd must override profile cwd')
    assert.deepEqual(profCfg.env, { BASE_KEY: 'from-profile', OVERRIDE_KEY: 'new', CALLER_KEY: 'yes' })
    assert.match(profCfg.id, /^my-custom-[0-9a-f]{6}$/)

    // Explicit id is preserved verbatim
    const explicit = acpModule.resolveConfig({ id: 'pinned-id', presetId: 'opencode-acp', cwd: '', path: binDir })
    assert.equal(explicit.id, 'pinned-id')
    assert.equal(explicit.cwd, process.cwd(), 'empty cwd must fall back to process.cwd()')

    // Launching 2 live ACP sessions without explicit id keeps BOTH alive concurrently
    const s1 = await acpModule.start({
      presetId: 'opencode-acp',
      command: process.execPath,
      args: ['-e', MOCK_V16_ACP_AGENT],
      cwd: workDir,
      title: 'Session One',
    })
    const s2 = await acpModule.start({
      presetId: 'opencode-acp',
      command: process.execPath,
      args: ['-e', MOCK_V16_ACP_AGENT],
      cwd: workDir,
      title: 'Session Two',
    })
    assert.notEqual(s1.id, s2.id)
    assert.equal(acpModule.list().length, 2, 'Starting a 2nd session must NOT kill the 1st session')
    assert.equal(acpModule.listPersisted().find((p) => p.id === s1.id)?.presetId, 'opencode-acp')
  })

  it('LINK #3: claude-acp & codex-acp are builtin presets (gemini-acp removed), searchPath covers launchd dirs, and profilesPath dynamically honors DSH_HOME', () => {
    assert.equal(BUILTIN_PRESETS.find((entry) => entry.id === 'gemini-acp'), undefined)
    const claudeBuiltin = BUILTIN_PRESETS.find((entry) => entry.id === 'claude-acp')
    const codexBuiltin = BUILTIN_PRESETS.find((entry) => entry.id === 'codex-acp')
    assert.ok(claudeBuiltin)
    assert.ok(codexBuiltin)
    assert.deepEqual(claudeBuiltin.argv, ['claude-agent-acp'])
    assert.deepEqual(codexBuiltin.argv, ['codex-acp'])

    const presets = discoverAcpPresets({ path: '' })
    assert.ok(presets.find((entry) => entry.id === 'claude-acp'))
    assert.ok(presets.find((entry) => entry.id === 'codex-acp'))

    const fakeHome = '/tmp/v16-fake-home'
    const dirs = getAcpSearchDirs({ path: '/custom/bin', home: fakeHome, execPath: '/opt/node/bin/node' })
    for (const required of [
      '/custom/bin',
      '/opt/node/bin',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      join(fakeHome, '.local', 'bin'),
      join(fakeHome, '.bun', 'bin'),
      join(fakeHome, '.opencode', 'bin'),
      join(fakeHome, '.dsh', 'npm-global', 'bin'),
      join(fakeHome, '.dsh-test', 'npm-global', 'bin'),
    ]) {
      assert.ok(dirs.includes(required), `expected searchPath dirs to include ${required}`)
    }
    assert.ok(getAcpSearchDirs({ path: '' }).includes(dirname(process.execPath)))

    // Dynamic DSH_HOME isolation for default profilesPath
    const isolatedHome = makeTmp('dsh-v16-home-')
    process.env.DSH_HOME = isolatedHome
    saveAcpProfile({ id: 'isolated-acp', name: 'Isolated', argv: ['echo', 'ok'] })
    assert.equal(existsSync(join(isolatedHome, 'fleet', 'acp-agents.json')), true)
    const loaded = loadAcpProfiles()
    assert.equal(loaded.length, 1)
    assert.equal(loaded[0].id, 'isolated-acp')
  })

  it('LINK #4 & #5: expands ~ in connectSession, validates cwd, surfaces redacted stderrTail, and returns structured HTTP errors', async () => {
    const provider = new AcpProvider()
    cleanups.push(() => provider.stop())

    // 1. expandTilde('~') works cleanly in connectSession
    const tildePane = await provider.connectSession({
      id: 'tilde-test',
      command: process.execPath,
      args: ['-e', MOCK_V16_ACP_AGENT],
      cwd: '~',
    })
    assert.equal(realpathSync(tildePane.cwd), realpathSync(homedir()))
    await provider.disconnectSession(tildePane.id)

    // 2. Invalid cwd throws clear FleetError('invalid-request') instead of ENOENT
    await assert.rejects(
      () => provider.connectSession({
        id: 'bad-cwd',
        command: process.execPath,
        args: ['-e', MOCK_V16_ACP_AGENT],
        cwd: '/nonexistent/v16-acp-does-not-exist-987654',
      }),
      (err) => {
        assert.equal(err.reason, 'invalid-request')
        assert.equal(err.status, 400)
        assert.match(err.message, /工作目录不存在|有效目录/)
        return true
      },
    )

    // 3. Handshake early-exit surfaces last non-empty stderr line with secrets redacted
    await assert.rejects(
      () => provider.connectSession({
        id: 'stderr-fail',
        command: process.execPath,
        args: ['-e', FAILING_STDERR_AGENT],
        cwd: process.cwd(),
      }),
      (err) => {
        assert.equal(err.reason, 'herdr-offline')
        assert.equal(err.status, 503)
        assert.match(err.message, /Auth failed with Bearer \[REDACTED\] and \[REDACTED\]/)
        assert.equal(err.message.includes('super_secret_token_999'), false, 'Bearer token must be redacted')
        assert.equal(err.message.includes('sk-ant-secretkey1234567890'), false, 'sk- key must be redacted')
        return true
      },
    )

    // 3b. Overlong stderr diagnostic line is clipped to <= 240 chars
    await assert.rejects(
      () => provider.connectSession({
        id: 'stderr-long',
        command: process.execPath,
        args: ['-e', LONG_STDERR_AGENT],
        cwd: process.cwd(),
      }),
      (err) => {
        assert.equal(err.reason, 'herdr-offline')
        assert.match(err.message, /ERR_PREFIX:/)
        assert.ok(err.message.length <= 290, `expected clipped diagnostic message, got length ${err.message.length}`)
        return true
      },
    )

    // 4. LINK #5: POST /plugin/fleet/acp/sessions catches FleetError cleanly instead of 500
    const root = makeTmp('dsh-v16-acp-http-')
    const acpModule = createAcpModule({
      profilesPath: join(root, 'acp-agents.json'),
      historyDir: join(root, 'acp-sessions'),
    })
    cleanups.push(() => acpModule.dispose())

    const router = createApiRouter({ routes: registerAcpRoutes({ acp: acpModule }) })
    const srv = await startHttpServer((req, res) => router.dispatch(req, res))
    cleanups.push(() => srv.close())

    // Bad cwd -> 400 invalid-request (not 500!)
    const badCwdRes = await fetch(`${srv.baseUrl}/plugin/fleet/acp/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        command: process.execPath,
        args: ['-e', MOCK_V16_ACP_AGENT],
        cwd: '/nonexistent/v16-http-dir',
        confirm: true,
      }),
    })
    assert.equal(badCwdRes.status, 400)
    const badCwdJson = await badCwdRes.json()
    assert.equal(badCwdJson.ok, false)
    assert.equal(badCwdJson.reason, 'invalid-request')
    assert.match(badCwdJson.message, /工作目录/)

    // Failing CLI stderr -> 503 herdr-offline with redacted stderr diagnostic (not 500!)
    const failCliRes = await fetch(`${srv.baseUrl}/plugin/fleet/acp/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        command: process.execPath,
        args: ['-e', FAILING_STDERR_AGENT],
        cwd: root,
        confirm: true,
      }),
    })
    assert.equal(failCliRes.status, 503)
    const failCliJson = await failCliRes.json()
    assert.equal(failCliJson.ok, false)
    assert.equal(failCliJson.reason, 'herdr-offline')
    assert.match(failCliJson.message, /Bearer \[REDACTED\]/)
    assert.equal(failCliJson.message.includes('super_secret_token_999'), false)

    // Disabled ACP engine -> 503 acp-disabled (not 200 or 500)
    await acpModule.start({ enabled: false })
    const disabledRes = await fetch(`${srv.baseUrl}/plugin/fleet/acp/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ presetId: 'opencode-acp', cwd: root, confirm: true }),
    })
    assert.equal(disabledRes.status, 503)
    const disabledJson = await disabledRes.json()
    assert.equal(disabledJson.ok, false)
    assert.equal(disabledJson.reason, 'acp-disabled')
  })

  it('composeFleet() isolates data under DSH_HOME and exposes ACP panes over /plugin/fleet/{state,act,frames,screen}', async () => {
    const isolatedHome = makeTmp('dsh-v16-compose-home-')
    const workDir = join(isolatedHome, 'demo-repo')
    mkdirSync(workDir, { recursive: true })
    process.env.DSH_HOME = isolatedHome

    const exactHandlers = new Map()
    let prefixHandler = null
    const cleanupsLocal = []
    const ctx = {
      logger: { info() {}, warn() {} },
      connection: { requestRejection: () => undefined },
      commands: { register: () => () => {} },
      webServer: {
        register: (entry) => {
          if (entry.kind === 'exact') exactHandlers.set(entry.path, entry.handler)
          if (entry.kind === 'prefix' && entry.path === '/plugin/fleet') prefixHandler = entry.handler
          return () => {}
        },
      },
      effect: (fn) => {
        const dispose = fn()
        if (typeof dispose === 'function') cleanupsLocal.push(dispose)
      },
    }

    composeFleet(ctx)
    cleanups.push(() => {
      for (const fn of cleanupsLocal) {
        try { fn() } catch { /* ignore */ }
      }
    })

    const srv = await startHttpServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
      const exact = exactHandlers.get(pathname)
      if (exact) return exact(req, res)
      if (prefixHandler && pathname.startsWith('/plugin/fleet')) return prefixHandler(req, res)
      res.writeHead(404)
      res.end()
    })
    cleanups.push(() => srv.close())

    // Start ACP session over HTTP
    const createRes = await fetch(`${srv.baseUrl}/plugin/fleet/acp/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        command: process.execPath,
        args: ['-e', MOCK_V16_ACP_AGENT],
        cwd: workDir,
        kind: 'opencode',
        title: 'Composed ACP',
        confirm: true,
      }),
    })
    assert.equal(createRes.status, 200)
    const created = await createRes.json()
    assert.equal(created.ok, true)
    const paneId = created.session.id
    assert.ok(paneId.startsWith('acp:'))

    // Verify /plugin/fleet/state exposes the live ACP pane
    const stateRes = await fetch(`${srv.baseUrl}/plugin/fleet/state`)
    assert.equal(stateRes.status, 200)
    const stateJson = await stateRes.json()
    assert.ok(stateJson.panes.some((p) => p.id === paneId), 'GET /plugin/fleet/state must list ACP pane')

    // Verify /plugin/fleet/act dispatches prompt to the live ACP pane
    const actRes = await fetch(`${srv.baseUrl}/plugin/fleet/act`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pane: paneId, verb: 'prompt', text: 'hello-composed' }),
    })
    assert.equal(actRes.status, 200)
    const actJson = await actRes.json()
    assert.equal(actJson.ok, true)

    // Poll /plugin/fleet/frames until assistant reply arrives, then check /plugin/fleet/screen too
    let framesJson = null
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const framesRes = await fetch(`${srv.baseUrl}/plugin/fleet/frames?pane=${encodeURIComponent(paneId)}`)
      assert.equal(framesRes.status, 200)
      framesJson = await framesRes.json()
      if (framesJson?.frames?.some((f) => f.kind === 'text' && f.text.includes('V16 ACK: hello-composed'))) break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    assert.equal(framesJson?.ok, true)
    assert.ok(framesJson?.frames?.some((f) => f.kind === 'text' && f.text.includes('V16 ACK: hello-composed')))

    const screenRes = await fetch(`${srv.baseUrl}/plugin/fleet/screen?pane=${encodeURIComponent(paneId)}`)
    assert.equal(screenRes.status, 200)
    const screenJson = await screenRes.json()
    assert.equal(screenJson.ok, true)
    assert.match(screenJson.text, /V16 ACK: hello-composed/)

    // Verify DSH_HOME isolation: acp-sessions index created under isolatedHome/fleet
    assert.equal(existsSync(join(isolatedHome, 'fleet', 'acp-sessions', 'index.json')), true)
  })

  it('conditional live smoke: connects to real local opencode acp CLI and disconnects cleanly', async (t) => {
    const opencodeBin = existsSync('/opt/homebrew/bin/opencode')
      ? '/opt/homebrew/bin/opencode'
      : resolveAcpBinary('opencode')
    const geminiBin = existsSync('/opt/homebrew/bin/gemini')
      ? '/opt/homebrew/bin/gemini'
      : resolveAcpBinary('gemini')

    const target = opencodeBin
      ? { id: 'live-opencode-smoke', kind: 'opencode', command: opencodeBin, args: ['acp'] }
      : (geminiBin ? { id: 'live-gemini-smoke', kind: 'gemini', command: geminiBin, args: ['--acp'] } : null)

    if (!target) {
      t.skip('Neither opencode nor gemini ACP CLI is installed in this environment')
      return
    }

    const provider = new AcpProvider({ rpcTimeoutMs: 15_000 })
    cleanups.push(() => provider.stop())

    const pane = await provider.connectSession({
      id: target.id,
      kind: target.kind,
      command: target.command,
      args: target.args,
      cwd: process.cwd(),
    })

    const liveSession = provider._findSession(pane.id)
    assert.ok(liveSession, 'live ACP session must be tracked in provider')
    assert.equal(liveSession.connected, true)
    assert.equal(pane.agent.interactiveReady, true)
    assert.equal(typeof liveSession.sessionId, 'string')
    assert.ok(liveSession.sessionId.length > 0, 'must receive real non-empty sessionId')
    assert.ok(pane.runtime, 'real ACP CLI should populate runtime metadata (models/modes/configOptions)')

    const frames = await provider.frames(pane.id)
    assert.equal(frames.ok, true)
    assert.equal(frames.sessionId, liveSession.sessionId)

    const disconnected = await provider.disconnectSession(pane.id)
    assert.equal(disconnected, true)
    assert.equal(provider.listPanes().length, 0)
  })
})
