/**
 * v0.4 Server Integration, Multiplexed SSE, Auth, Slash Command & Hygiene Gates.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { createBindingStore, createConfigStore, readJsonFailClosed, writeJsonAtomic } from '../server/config.js'
import { apply as applyHost, fleetDataDir, resolveDshHome } from '../server/index.js'
import { sanitizePublicError, sanitizePublicPayload } from '../server/public-error.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('public API errors redact credentials, URLs, home paths, and remain bounded', () => {
  const raw = 'failed /Users/yeisme/project with token=abc123 https://user:pw@example.test/a?x=1 ' + 'x'.repeat(900)
  const safe = sanitizePublicError(raw)
  assert.equal(safe.includes('/Users/'), false)
  assert.equal(safe.includes('abc123'), false)
  assert.equal(safe.includes('https://'), false)
  assert.ok(safe.length <= 600)
  assert.deepEqual(sanitizePublicPayload({ error: raw, nested: { transportError: raw }, prompt: raw }).prompt, raw)
  assert.equal(sanitizePublicPayload({ error: raw }).error, safe)
  assert.deepEqual(sanitizePublicPayload({ error: null, transportError: '', lanes: [{ error: null }] }), { error: null, transportError: '', lanes: [{ error: null }] })
})

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function startMockHerdrSocket(sockPath, repoDir = '/tmp/demo') {
  let screenText = 'INITIAL_PANE_SCREEN'
  let revision = 1
  const eventSubscribers = new Set()

  const server = net.createServer((conn) => {
    let buf = ''
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line) continue
        let req
        try { req = JSON.parse(line) } catch { continue }
        const { id, method, params } = req
        const reply = (result) => conn.write(`${JSON.stringify({ id, result })}\n`)
        if (method === 'session.snapshot') {
          reply({
            type: 'session_snapshot',
            snapshot: {
              workspaces: [{ workspace_id: 'w1', label: 'demo', cwd: repoDir }],
              agents: [{
                pane_id: 'p1', workspace_id: 'w1', tab_id: 'w1:t1',
                agent: 'codex', display_agent: 'codex · demo', agent_status: 'idle',
                cwd: repoDir, revision, completion_seq: revision,
              }],
            },
          })
        } else if (method === 'integration.list') {
          reply({ integrations: ['antigravity-cli', 'claude', 'codex', 'opencode', 'pi', 'cursor']
            .map(label => ({ label, state: 'current', available: true })) })
        } else if (method === 'pane.read') {
          reply({
            type: 'pane_read',
            read: { pane_id: params?.pane_id || 'p1', text: screenText, revision, source: params?.source || 'visible', truncated: false },
          })
        } else if (method === 'events.subscribe') {
          reply({ type: 'subscription_started' })
          eventSubscribers.add(conn)
          conn.on('close', () => eventSubscribers.delete(conn))
        } else {
          reply({ ok: true })
        }
      }
    })
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(sockPath, () => resolve({
      setScreen(nextText, nextRev) { screenText = nextText; revision = nextRev },
      pushEvent(ev) {
        const line = `${JSON.stringify(ev)}\n`
        for (const c of eventSubscribers) { try { c.write(line) } catch {} }
      },
      async close() {
        for (const c of eventSubscribers) { try { c.destroy() } catch {} }
        await new Promise((r) => server.close(() => r()))
        try { fs.unlinkSync(sockPath) } catch {}
      },
    }))
  })
}

function connectSse(baseUrl, query = '') {
  const events = []
  const waiters = []
  let buffer = ''
  const req = http.get(`${baseUrl}/plugin/fleet/stream${query}`)

  const notify = () => {
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const w = waiters[i]
      const found = events.find(w.pred)
      if (found) { waiters.splice(i, 1); clearTimeout(w.timer); w.resolve(found) }
    }
  }

  const connected = new Promise((resolve, reject) => {
    req.on('error', reject)
    req.on('response', (res) => {
      resolve({ statusCode: res.statusCode, headers: res.headers })
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        buffer += chunk
        let idx
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          if (!block.trim() || block.startsWith(':')) continue
          let event = 'message', dataStr = ''
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim()
            else if (line.startsWith('data:')) dataStr += line.slice(5).trim()
          }
          try { events.push({ event, data: JSON.parse(dataStr) }) } catch {}
          notify()
        }
      })
    })
  })

  return {
    connected,
    events,
    waitFor(pred, timeoutMs = 2000) {
      const hit = events.find(pred)
      if (hit) return Promise.resolve(hit)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(entry)
          if (idx >= 0) waiters.splice(idx, 1)
          reject(new Error(`Timed out waiting for SSE event (seen: ${events.map((e) => e.event).join(', ')})`))
        }, timeoutMs)
        const entry = { pred, resolve, timer }
        waiters.push(entry)
      })
    },
    close() { req.destroy() },
  }
}

async function httpJson(baseUrl, method, urlPath, { body, headers = {} } = {}) {
  const payload = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const req = http.request(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        ...(payload !== null ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, json, text })
      })
    })
    req.on('error', reject)
    if (payload !== null) req.write(payload)
    req.end()
  })
}

test('config & binding stores isolate DSH_HOME, write atomically, and fail closed with backup on corruption', () => {
  assert.equal(resolveDshHome({ DSH_HOME: '/tmp/custom-dsh' }), '/tmp/custom-dsh')
  assert.equal(fleetDataDir({ DSH_HOME: '/tmp/custom-dsh' }), '/tmp/custom-dsh/fleet-v2')

  const dir = makeTempDir('df-v04-cfg-')
  try {
    const cfgStore = createConfigStore(dir)
    const saved = cfgStore.update({ writePolicy: 'read-only', sshHosts: [{ id: 's1', host: 'box.internal', enabled: true }] })
    assert.equal(saved.writePolicy, 'read-only')
    assert.equal(saved.sshHosts.length, 1)

    const bStore = createBindingStore(dir)
    const map = new Map([['fleet-acp-1', { sessionId: 'fleet-acp-1', presetId: 'agy-acp' }]])
    bStore.saveAll(map)
    assert.equal(bStore.loadAll().get('fleet-acp-1')?.presetId, 'agy-acp')

    const corruptPath = path.join(dir, 'corrupt.json')
    writeJsonAtomic(corruptPath, { ok: true })
    fs.writeFileSync(corruptPath, '{broken json', 'utf8')
    const res = readJsonFailClosed(corruptPath, { ok: false })
    assert.equal(res.ok, false)
    assert.ok(res.backupPath && fs.existsSync(res.backupPath), 'corrupt file must be backed up before error')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('authenticated doctor and offline license routes return effective status and reject invalid keys', async (t) => {
  const dir = makeTempDir('df-v06-http-')
  const cleanups = []
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const vars = { DSH_HOME: dir, HERDR_SOCKET: path.join(dir, 'offline.sock'), DSH_FLEET_LICENSE_KEY: '',
    DSH_FLEET_LICENSE_PUBKEY: publicKey.export({ type: 'spki', format: 'pem' }) }
  const prior = Object.fromEntries(Object.keys(vars).map(key => [key, process.env[key]]))
  Object.assign(process.env, vars)
  t.after(() => {
    for (const cleanup of cleanups.reverse()) cleanup()
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(dir, { recursive: true, force: true })
  })
  let handler
  const connection = { requestRejection: req => req.headers.authorization === 'test' ? undefined : 'denied' }
  applyHost({
    connection,
    webServer: { register(route) { handler = route.handler } },
    effect(fn) { const dispose = fn(); if (dispose) cleanups.push(dispose) },
  })
  async function request(method, endpoint, body, authorized = true) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    Object.assign(req, { method, url: '/plugin/fleet/' + endpoint, headers: authorized ? { authorization: 'test' } : {} })
    const res = { writeHead(status) { this.status = status }, end(raw) { this.json = JSON.parse(raw) } }
    await handler(req, res)
    return res
  }
  for (const [method, endpoint] of [['GET', 'license'], ['POST', 'license'], ['GET', 'doctor']]) {
    assert.equal((await request(method, endpoint, { action: 'clear' }, false)).status, 403)
  }
  const initial = await request('GET', 'license')
  assert.equal(initial.status, 200)
  assert.deepEqual(initial.json, { ok: true, license: { tier: 'community', status: 'community', valid: false,
    org: null, email: null, seats: 1, expiresAt: null, id: null, source: 'none', maskedKey: null } })
  const now = Date.now()
  function issue(expiresAt) {
    const bytes = Buffer.from(JSON.stringify({ tier: 'team', org: 'Acme', email: 'ops@acme.example', seats: 3,
      issuedAt: now - 1000, expiresAt, id: 'lic_http' }))
    return `DSHF1.${bytes.toString('base64url')}.${sign(null, bytes, privateKey).toString('base64url')}`
  }
  const key = issue(now + 60_000)
  const active = await request('POST', 'license', { key })
  assert.equal(active.status, 200)
  assert.equal(active.json.license.tier, 'team')
  assert.equal(active.json.license.maskedKey, 'DSHF1...' + key.slice(-4))
  for (const bad of [null, {}, { key: 'wrong' }, { key: issue(now) }]) {
    const res = await request('POST', 'license', bad)
    assert.equal(res.status, 400)
    assert.equal(res.json.code, 'invalid_license')
    assert.equal(res.json.ok, false)
  }
  assert.equal((await request('POST', 'license', { action: 'clear' }, false)).status, 403)
  assert.deepEqual((await request('GET', 'license')).json, active.json)
  const report = await request('GET', 'doctor')
  assert.equal(report.status, 200)
  assert.equal(report.json.version, '0.7.1')
  assert.equal(report.json.overall, 'fail') // web profile missing
  assert.equal(report.json.checks.find(c => c.id === 'license').detail, 'team (active)')
  assert.deepEqual((await request('POST', 'license', { action: 'clear' })).json, initial.json)
  delete connection.requestRejection
  assert.equal((await request('POST', 'license', { key })).status, 403)
})

test('server/index.js enforces 403 auth, health 0.7.1, telemetry/pool/reset-thread/herdr-git/runs/v07 routes, multiplexed SSE + watch isolation + 0 lease on close, and /fleet-* commands (zero /export)', async () => {
  const dir = makeTempDir('df-v04-srv-')
  const repoDir = path.join(dir, 'repo')
  fs.mkdirSync(repoDir, { recursive: true })
  execFileSync('git', ['init', '-b', 'main', repoDir])
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'])
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test'])
  fs.writeFileSync(path.join(repoDir, 'hello.txt'), 'line 1\nline 2\n')
  execFileSync('git', ['-C', repoDir, 'add', 'hello.txt'])
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'])
  fs.writeFileSync(path.join(repoDir, 'hello.txt'), 'line 1\nline 2 edited\n')

  // Pre-seed a shared ACP session binding to exercise POST /acp/sessions/:id/reset-thread
  const fleetDir = path.join(dir, 'fleet-v2')
  writeJsonAtomic(path.join(fleetDir, 'shared-sessions.json'), {
    version: 1,
    updatedAt: Date.now(),
    sessions: {
      'session-reset-1': {
        sessionId: 'session-reset-1',
        activeEngine: 'agy-acp',
        presetId: 'agy-acp',
        cwd: repoDir,
        acpSessionId: 'ext-thread-42',
        engineThreads: { 'agy-acp': { acpSessionId: 'ext-thread-42', lastSyncedCount: 6, generation: 1, state: 'idle' } },
        pendingContext: 'stale ctx',
        handoff: { state: 'unknown', requestId: 'r1', updatedAt: Date.now() },
      },
    },
  })

  const sockPath = path.join(dir, 'herdr.sock')
  const prevHome = process.env.DSH_HOME
  const prevSock = process.env.HERDR_SOCKET
  process.env.DSH_HOME = dir
  process.env.HERDR_SOCKET = sockPath

  const mockHerdr = await startMockHerdrSocket(sockPath, repoDir)
  let registeredRoute = null
  let sessionEventHandler = null
  const cleanups = []
  const registeredCommands = []

  const fakeCtx = {
    connection: { requestRejection: (req) => (req.headers?.['x-deny'] ? 'denied' : undefined) },
    webServer: { register: (entry) => { registeredRoute = entry; return () => {} } },
    on(event, handler) {
      if (event === 'session/event') sessionEventHandler = handler
      return () => { if (sessionEventHandler === handler) sessionEventHandler = null }
    },
    effect: (fn) => { const c = fn(); if (typeof c === 'function') cleanups.push(c) },
    inject(deps, fn) {
      if (deps.includes('commands')) {
        fn({
          commands: { register(def) { registeredCommands.push(def.name); return () => {} } },
          effect: (cb) => { const c = cb(); if (typeof c === 'function') cleanups.push(c) },
        })
      }
    },
    logger: { warn: () => {}, info: () => {} },
  }

  let server = null
  let sseA = null
  let sseB = null
  try {
    applyHost(fakeCtx)
    assert.equal(registeredRoute?.kind, 'prefix')
    assert.equal(registeredRoute?.auth, 'required')
    assert.equal(registeredRoute?.path, '/plugin/fleet')

    const ownerReq = Readable.from([])
    Object.assign(ownerReq, { method: 'GET', url: '/plugin/fleet/health', headers: { 'x-deny': '1' } })
    const ownerRes = { writeHead(status) { this.status = status }, end(raw) { this.json = JSON.parse(raw) } }
    await registeredRoute.handler(ownerReq, ownerRes, { principal: { kind: 'owner' } })
    assert.equal(ownerRes.status, 200, 'authenticated owner peers must not hit the legacy request guard')

    // Slash commands: strictly non-colliding
    assert.ok(registeredCommands.includes('fleet-import'))
    assert.ok(registeredCommands.includes('fleet-handoff'))
    assert.ok(registeredCommands.includes('fleet-engine'))
    assert.equal(registeredCommands.includes('export'), false, 'MUST NOT register /export')

    server = http.createServer((req, res) => void registeredRoute.handler(req, res))
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    const leakedUid = '/Users/yeisme/private?token=wire-secret'
    const wireError = await httpJson(baseUrl, 'GET', `/plugin/fleet/herdr/diff?uid=${encodeURIComponent(leakedUid)}`)
    assert.equal(wireError.status, 404)
    assert.equal(wireError.json.ok, false)
    assert.equal(wireError.json.error.includes('wire-secret'), false)
    assert.equal(wireError.json.error.includes('/Users/'), false)

    // Auth guard 403 across endpoints (including v0.5.0/v0.7.0 routes)
    for (const p of ['/plugin/fleet/health', '/plugin/fleet/doctor', '/plugin/fleet/license', '/plugin/fleet/telemetry', '/plugin/fleet/config', '/plugin/fleet/stream', '/plugin/fleet/acp/presets', '/plugin/fleet/herdr/state', '/plugin/fleet/herdr/runs', '/plugin/fleet/herdr/checkpoints?uid=local:p1', '/plugin/fleet/herdr/judge?uid=local:p1']) {
      const denied = await httpJson(baseUrl, 'GET', p, { headers: { 'x-deny': '1' } })
      assert.equal(denied.status, 403, `${p} must return 403 when connection rejects`)
    }
    for (const [p, body] of [
      ['/plugin/fleet/license', { action: 'clear' }],
      ['/plugin/fleet/watch', { clientId: 'x', uid: 'local:p1' }],
      ['/plugin/fleet/acp/pool/flush', {}],
      ['/plugin/fleet/acp/sessions/session-reset-1/reset-thread', {}],
      ['/plugin/fleet/herdr/git', { uid: 'local:p1', action: 'commit', message: 'hi' }],
      ['/plugin/fleet/herdr/runs', { title: 't', lanes: [{ kind: 'agy' }] }],
      ['/plugin/fleet/herdr/runs/run_x/verify', { confirmed: true, argv: ['true'] }],
      ['/plugin/fleet/herdr/runs/run_x/action', { action: 'archive' }],
      ['/plugin/fleet/herdr/checkpoints/capture', { uid: 'local:p1' }],
      ['/plugin/fleet/herdr/checkpoints/rewind', { uid: 'local:p1', checkpointId: 'cp_1', confirmed: true }],
      ['/plugin/fleet/herdr/judge', { uid: 'local:p1' }],
      ['/plugin/fleet/herdr/open-ide', { uid: 'local:p1', ide: 'code' }],
    ]) {
      const deniedPost = await httpJson(baseUrl, 'POST', p, { body, headers: { 'x-deny': '1' } })
      assert.equal(deniedPost.status, 403, `POST ${p} must return 403 when connection rejects`)
    }
    assert.equal((await httpJson(baseUrl, 'DELETE', '/plugin/fleet/herdr/runs/run_x', { headers: { 'x-deny': '1' } })).status, 403)

    // Health version and live local diagnostic RPCs
    const health0 = await httpJson(baseUrl, 'GET', '/plugin/fleet/health')
    assert.equal(health0.status, 200)
    assert.equal(health0.json.ok, true)
    assert.equal(health0.json.version, '0.7.1')
    assert.equal(health0.json.activeViewports, 0)
    const doctor = await httpJson(baseUrl, 'GET', '/plugin/fleet/doctor')
    assert.equal(doctor.status, 200)
    assert.equal(doctor.json.checks.find(c => c.id === 'herdr-daemon').status, 'pass')
    assert.equal(doctor.json.checks.find(c => c.id === 'herdr-hooks').detail, '6/6 current')

    // GET /telemetry & POST /acp/pool/flush & POST /acp/sessions/:id/reset-thread
    const tel0 = await httpJson(baseUrl, 'GET', '/plugin/fleet/telemetry')
    assert.equal(tel0.status, 200)
    assert.equal(tel0.json.ok, true)
    assert.equal(tel0.json.acp.activeBindings, 1)
    assert.equal(tel0.json.acp.pool.count, 0)
    assert.equal(typeof tel0.json.acp.pool.maxProcesses, 'number')
    assert.equal(typeof tel0.json.acp.history.count, 'number')
    assert.equal(typeof tel0.json.herdr.pushConnected, 'boolean')
    assert.equal(typeof tel0.json.herdr.eventCount, 'number')
    assert.equal(tel0.json.herdr.activeLeases, 0)
    assert.equal(tel0.json.herdr.activeRuns, 0)

    const flushRes = await httpJson(baseUrl, 'POST', '/plugin/fleet/acp/pool/flush', { body: {} })
    assert.equal(flushRes.status, 200)
    assert.equal(flushRes.json.ok, true)
    assert.equal(flushRes.json.flushed, 0)
    assert.equal(flushRes.json.pool.count, 0)

    const resetMissing = await httpJson(baseUrl, 'POST', '/plugin/fleet/acp/sessions/missing/reset-thread', { body: {} })
    assert.equal(resetMissing.status, 404)
    const resetOk = await httpJson(baseUrl, 'POST', '/plugin/fleet/acp/sessions/session-reset-1/reset-thread', { body: {} })
    assert.equal(resetOk.status, 200)
    assert.equal(resetOk.json.ok, true)
    assert.equal(resetOk.json.binding.acpSessionId, null)
    assert.deepEqual(resetOk.json.binding.engineThreads, {})
    assert.equal(resetOk.json.binding.handoff.state, 'idle')

    const notFound = await httpJson(baseUrl, 'GET', '/plugin/fleet/does-not-exist')
    assert.equal(notFound.status, 404)

    // PUT /config updates config and returns presets
    const putCfg = await httpJson(baseUrl, 'PUT', '/plugin/fleet/config', { body: { writePolicy: 'all' } })
    assert.equal(putCfg.status, 200)
    assert.equal(putCfg.json.config.writePolicy, 'all')
    assert.ok(Array.isArray(putCfg.json.presets))
    assert.equal(typeof putCfg.json.presets[0]?.warmReady, 'boolean')
    assert.equal(typeof putCfg.json.presets[0]?.hasCachedCatalog, 'boolean')

    // GET /herdr/diff & POST /herdr/git (revert-file + commit)
    const diffRes = await httpJson(baseUrl, 'GET', '/plugin/fleet/herdr/diff?uid=local:p1&file=hello.txt')
    assert.equal(diffRes.status, 200)
    assert.equal(diffRes.json.ok, true)
    assert.equal(diffRes.json.branch, 'main')
    assert.equal(diffRes.json.truncated, false)
    assert.equal(diffRes.json.files.length, 1)
    assert.match(diffRes.json.patch, /\+line 2 edited/)

    const revNoConfirm = await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/git', { body: { uid: 'local:p1', action: 'revert-file', file: 'hello.txt' } })
    assert.equal(revNoConfirm.status, 400)
    assert.equal(revNoConfirm.json.code, 'confirmation_required')

    const revTraversal = await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/git', { body: { uid: 'local:p1', action: 'revert-file', file: '../secret', confirmed: true } })
    assert.equal(revTraversal.status, 400)
    assert.equal(revTraversal.json.code, 'invalid_path')

    const revOk = await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/git', { body: { uid: 'local:p1', action: 'revert-file', file: 'hello.txt', confirmed: true } })
    assert.equal(revOk.status, 200)
    assert.equal(revOk.json.ok, true)
    assert.equal(revOk.json.diff.clean, true)

    fs.writeFileSync(path.join(repoDir, 'new.txt'), 'brand new\n')
    const commitEmpty = await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/git', { body: { uid: 'local:p1', action: 'commit', message: '' } })
    assert.equal(commitEmpty.status, 400)
    const commitOk = await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/git', { body: { uid: 'local:p1', action: 'commit', message: 'chore: add new.txt' } })
    assert.equal(commitOk.status, 200)
    assert.equal(commitOk.json.ok, true)
    assert.equal(commitOk.json.result.action, 'commit')
    assert.equal(commitOk.json.diff.clean, true)

    // Connect two multiplexed SSE streams (explicit clientId + auto-generated clientId)
    sseA = connectSse(baseUrl, '?clientId=client-a')
    sseB = connectSse(baseUrl, '')
    assert.equal((await sseA.connected).statusCode, 200)
    assert.equal((await sseB.connected).statusCode, 200)

    const snapA = await sseA.waitFor((e) => e.event === 'acp:snapshot')
    assert.ok(Array.isArray(snapA.data.presets) && Array.isArray(snapA.data.bindings))
    const stateA = await sseA.waitFor((e) => e.event === 'herdr:state')
    assert.equal(stateA.data.localOnline, true)
    assert.equal(stateA.data.agents.length, 1)
    assert.equal(stateA.data.agents[0].uid, 'local:p1')
    const runsA = await sseA.waitFor((e) => e.event === 'herdr:runs')
    assert.ok(Array.isArray(runsA.data.runs))

    await sseB.waitFor((e) => e.event === 'acp:snapshot')
    await sseB.waitFor((e) => e.event === 'herdr:state')
    await sseB.waitFor((e) => e.event === 'herdr:runs')

    sessionEventHandler?.({ id: 'host-session-sse' }, {
      seq: 1,
      type: 'assistant/message',
      data: { message: { source: { kind: 'model' }, content: [{ type: 'text', text: 'SSE projection' }] } },
    })
    const sessionEvent = await sseA.waitFor((e) => e.event === 'acp:session-event' && e.data.sessionId === 'host-session-sse')
    assert.equal(sessionEvent.data.eventKind, 'assistant/message')
    assert.equal(sessionEvent.data.content, 'SSE projection')
    await sseB.waitFor((e) => e.event === 'acp:session-event' && e.data.sessionId === 'host-session-sse')
    assert.equal(sseB.events.filter((e) => e.event === 'acp:session-event').length, 1)

    // POST /watch for client-a -> immediate herdr:frame push + activeViewports = 1; client-b gets ZERO frames
    const watchRes = await httpJson(baseUrl, 'POST', '/plugin/fleet/watch', { body: { clientId: 'client-a', uid: 'local:p1' } })
    assert.equal(watchRes.status, 200)
    assert.equal(watchRes.json.ok, true)
    assert.equal(watchRes.json.frame.uid, 'local:p1')
    assert.match(watchRes.json.frame.screen, /INITIAL_PANE_SCREEN/)

    const frame1 = await sseA.waitFor((e) => e.event === 'herdr:frame' && /INITIAL_PANE_SCREEN/.test(e.data.screen))
    assert.equal(frame1.data.uid, 'local:p1')
    assert.equal((await httpJson(baseUrl, 'GET', '/plugin/fleet/health')).json.activeViewports, 1)

    // Live Herdr push event reaches ONLY client-a (not client-b)
    mockHerdr.setScreen('UPDATED_PUSH_SCREEN', 2)
    mockHerdr.pushEvent({ type: 'pane.scroll_changed', pane_id: 'p1' })
    const frame2 = await sseA.waitFor((e) => e.event === 'herdr:frame' && /UPDATED_PUSH_SCREEN/.test(e.data.screen))
    assert.equal(frame2.data.revision, 2)
    assert.equal(sseB.events.filter((e) => e.event === 'herdr:frame').length, 0, 'non-watching client must not receive herdr:frame')

    // Disconnect client-a -> activeViewports strictly returns to 0
    sseA.close()
    sseA = null
    let leases = -1
    for (let i = 0; i < 40; i += 1) {
      leases = (await httpJson(baseUrl, 'GET', '/plugin/fleet/health')).json.activeViewports
      if (leases === 0) break
      await new Promise((r) => setTimeout(r, 15))
    }
    assert.equal(leases, 0, 'activeViewports must return to 0 immediately when watching SSE closes')

    sseB.close()
    sseB = null
  } finally {
    try { sseA?.close() } catch {}
    try { sseB?.close() } catch {}
    for (const c of cleanups.reverse()) { try { c() } catch {} }
    if (server) await new Promise((r) => server.close(() => r()))
    await mockHerdr.close()
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    if (prevSock === undefined) delete process.env.HERDR_SOCKET
    else process.env.HERDR_SOCKET = prevSock
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('deleted legacy server modules are gone and server/herdr/* preserves strict zero-ACP & zero-write invariant', () => {
  const deleted = [
    'server/acp/bridge.js',
    'server/acp/llm-adapter.js',
    'server/acp/transcript-decoder.js',
    'server/herdr/socket.js',
    'server/herdr/ssh.js',
    'server/herdr/manager.js',
    'server/herdr/transcripts.js',
  ]
  for (const rel of deleted) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `${rel} must remain deleted`)
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'shared/transcript-decoder.js')), true, 'shared/transcript-decoder.js must exist')

  const herdrDir = path.join(ROOT, 'server/herdr')
  const herdrFiles = fs.readdirSync(herdrDir).filter((f) => f.endsWith('.js')).sort()
  for (const reqFile of ['runs.js', 'worktree-env.js', 'checkpoints.js', 'judge.js']) {
    assert.ok(herdrFiles.includes(reqFile), `server/herdr/${reqFile} must exist and be covered by ZERO-WRITE check`)
  }
  for (const name of herdrFiles) {
    const src = fs.readFileSync(path.join(herdrDir, name), 'utf8')
    assert.equal(/(?:from|import)\s*\(?\s*['"][^'"]*acp\//i.test(src) || /\.\.\/acp\//.test(src), false, `server/herdr/${name} must have ZERO imports from server/acp/*`)
    assert.equal(/sessionPersistence|workspaceRegistry|attachSession|sessions\.prepare|createBindingStore/.test(src), false, `server/herdr/${name} must never touch DSH session/workspace stores`)
    assert.equal(/shell:\s*true/.test(src), false, `server/herdr/${name} must keep shell: false`)
  }
})

function listSourceFiles(dir, exts) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) out.push(...listSourceFiles(full, exts))
    else if (ent.isFile() && exts.some((e) => ent.name.endsWith(e))) out.push(full)
  }
  return out
}

test('v0.7.1 bundle, CSS, VM sandbox, client hygiene, and 9,800 core plugin LOC budget', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.version, '0.7.1')
  assert.equal((pkg.dsh?.client?.inject || []).includes('@deepseek-ai/dsh-client-resources'), false, 'must remove legacy dsh-client-resources inject')

  for (const legacyDir of ['client/acp', 'client/companion', 'client/herdr', 'client/ui', 'client/sdk', 'client/workbench.jsx']) {
    assert.equal(fs.existsSync(path.join(ROOT, legacyDir)), false, `legacy ${legacyDir} must be deleted`)
  }

  const clientBundlePath = path.join(ROOT, 'client.js')
  const cssPath = path.join(ROOT, 'client/styles.css')
  const code = fs.readFileSync(clientBundlePath, 'utf8')
  const css = fs.readFileSync(cssPath, 'utf8')

  // Budget raised 180,000 → 192,000 B: the frozen ACP session sync/lock client surface
  // intentionally grew the generated bundle. scripts/build.mjs caps at CLIENT_MAX_BYTES (256,000),
  // so this stays a real (active) upper-bound regression gate with headroom for that surface.
  assert.ok(Buffer.byteLength(code, 'utf8') <= 192_000, `client.js exceeded 192,000 B: ${Buffer.byteLength(code, 'utf8')}`)
  assert.ok(fs.statSync(cssPath).size <= 24_576, `client/styles.css exceeded 24,576 B: ${fs.statSync(cssPath).size}`)
  assert.equal(code.includes('jsx-dev-runtime'), false, 'zero jsx-dev-runtime in client.js')
  assert.equal(code.includes('backdrop-filter'), false, 'zero backdrop-filter in client.js')
  assert.equal(css.includes('backdrop-filter'), false, 'zero backdrop-filter in client/styles.css')
  assert.equal(/<select\b/i.test(code), false, 'zero native <select> in client.js')
  assert.equal(code.includes('dangerouslySetInnerHTML'), false, 'zero dangerouslySetInnerHTML in client.js')

  const clientFiles = listSourceFiles(path.join(ROOT, 'client'), ['.js', '.jsx', '.css'])
  for (const fp of clientFiles) {
    const rel = path.relative(ROOT, fp)
    const src = fs.readFileSync(fp, 'utf8')
    assert.equal(/backdrop-filter/i.test(src), false, `${rel} must not use backdrop-filter`)
    if (!rel.endsWith('.css')) {
      assert.equal(/<select\b/i.test(src), false, `${rel} must not use native <select>`)
      assert.equal(/dangerouslySetInnerHTML/.test(src), false, `${rel} must not use dangerouslySetInnerHTML`)
      assert.equal(/\p{Extended_Pictographic}/u.test(src), false, `${rel} must not contain UI emoji`)
      if (rel !== 'client/sdk.js') {
        assert.equal(/\bfetch\s*\(/.test(src), false, `${rel} must not call raw fetch() outside client/sdk.js`)
        assert.equal(/\bEventSource\b/.test(src), false, `${rel} must not reference EventSource outside client/sdk.js`)
      }
    }
  }

  // Classic VM sandbox load check for built client.js + P0 #3 shortcut registration & Cmd+K fallback
  let loaded = null
  const keyListeners = []
  const sandbox = {
    setTimeout,
    clearTimeout,
    navigator: { platform: 'MacIntel' },
    window: {
      __ModuleLoader__: { load: (m) => { loaded = m } },
      addEventListener: (ev, fn, cap) => { if (ev === 'keydown') keyListeners.push({ fn, cap }) },
      removeEventListener: () => {},
    },
  }
  vm.createContext(sandbox)
  new vm.Script(code, { filename: 'client.js' }).runInContext(sandbox)
  assert.equal(loaded?.id, 'dsh-fleet')
  assert.equal(typeof loaded?.factory, 'function')
  const seeds = {
    react: {
      Component: class {},
      useEffect: () => {},
      useLayoutEffect: () => {},
      useState: (v) => [v, () => {}],
      useRef: (v) => ({ current: v }),
      useMemo: (fn) => fn(),
      useCallback: (fn) => fn,
      useSyncExternalStore: (_s, get) => get(),
      default: { Component: class {} },
    },
    'react/jsx-runtime': { jsx: (t, p) => ({ t, p }), jsxs: (t, p) => ({ t, p }), Fragment: Symbol('f') },
    'react-dom': { createPortal: (n) => n },
    '@deepseek-ai/dsh-client-ui-primitives': { MarkdownText: () => null },
  }
  const plugin = loaded.factory((spec) => {
    if (Object.hasOwn(seeds, spec)) return seeds[spec]
    throw new Error(`unexpected non-seed require("${spec}")`)
  })
  assert.deepEqual(Object.keys(plugin).sort(), ['apply', 'inject'])
  assert.equal(typeof plugin.apply, 'function')

  let regShortcut = null
  const cleanups = []
  plugin.apply({
    effect: (fn) => { const c = fn(); if (typeof c === 'function') cleanups.push(c) },
    inject: (deps, fn) => {
      if (deps.includes('shortcuts')) {
        fn({
          shortcuts: {
            platform: 'macos',
            describeBinding: (b) => ({ binding: b, issue: Array.isArray(b?.modifiers) ? null : 'invalid', conflicts: [] }),
            register: (def) => { regShortcut = def; return () => {} },
          },
          effect: (f) => { const c = f(); if (typeof c === 'function') cleanups.push(c) },
        })
      }
    },
  })
  assert.ok(regShortcut, 'must register dsh-fleet.palette shortcut')
  assert.ok(Array.isArray(regShortcut.defaults?.['web:macos']?.modifiers), 'web:macos default must use modifiers array')
  assert.ok(Array.isArray(regShortcut.defaults?.['desktop:macos']?.modifiers), 'desktop:macos default must use modifiers array')
  assert.ok(keyListeners.some((l) => l.cap === true), 'must install window capture keydown fallback for Cmd+K/Ctrl+K')
  let prevented = false
  keyListeners[0].fn({ code: 'KeyK', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, preventDefault: () => { prevented = true } })
  assert.equal(prevented, true, 'Cmd+K must preventDefault and toggle palette')
  for (const c of cleanups) { try { c() } catch {} }

  const countLoc = (files) => files.reduce((sum, fp) => {
    const text = fs.readFileSync(fp, 'utf8')
    return sum + text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
  }, 0)
  const totalLoc = ['server', 'client', 'shared', 'bin'].reduce((sum, dir) =>
    sum + countLoc(listSourceFiles(path.join(ROOT, dir), ['.js', '.mjs', '.jsx', '.css'])), 0)
  assert.ok(totalLoc <= 9800, `total core plugin LOC (${totalLoc}) must stay <= 9,800`)
})
