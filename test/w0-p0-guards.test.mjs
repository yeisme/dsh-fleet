import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { createV2Endpoints, V2_PATHS } from '../lib/fleet/v2-http.js'
import { resolveFileTarget, shellSingleQuote } from '../lib/fleet/file-preview.js'

function request(method, url, body = null) {
  const stream = Readable.from(body === null ? [] : [Buffer.from(JSON.stringify(body))])
  stream.method = method
  stream.url = url
  stream.headers = { host: '127.0.0.1:4310', ...(body === null ? {} : { 'content-type': 'application/json' }) }
  return stream
}
function response() {
  const res = new EventEmitter()
  res.headersSent = false
  res.chunks = []
  res.writeHead = (status, headers) => { res.statusCode = status; res.headers = headers; res.headersSent = true }
  res.end = (chunk) => { if (chunk) res.chunks.push(Buffer.from(String(chunk))); res.emit('finish') }
  res.json = () => JSON.parse(Buffer.concat(res.chunks).toString('utf8'))
  return res
}
function endpointSet({ service, gitInspector, gitAction }) {
  return createV2Endpoints({ terminalBridge: {}, telemetry: { snapshot: () => ({ ok: true }) }, service, gitInspector, gitAction, connection: { requestRejection: () => undefined } })
}
describe('W0 remote fail-closed guards', () => {
  it('rejects remote git reads and stage/unstage/discard before local git', async () => {
    let reads = 0
    let writes = 0
    const service = { state: () => ({ policy: { write: 'all' }, panes: [{ id: 'm:air:p1', cwd: '/remote/workspace', isRemote: true, machine: 'air', writable: true }] }) }
    const v2 = endpointSet({ service, gitInspector: async () => { reads += 1; return { ok: true } }, gitAction: async () => { writes += 1; return { ok: true } } })
    const get = v2.endpoints.find((entry) => entry.path === V2_PATHS.git)
    const post = v2.endpoints.find((entry) => entry.path === V2_PATHS.gitAction)
    const readRes = response()
    await get.handler(request('GET', V2_PATHS.git + '?pane=m%3Aair%3Ap1'), readRes)
    assert.equal(readRes.statusCode, 409)
    assert.equal(readRes.json().reason, 'remote-unsupported')
    for (const action of ['stage', 'unstage', 'discard']) {
      const writeRes = response()
      await post.handler(request('POST', V2_PATHS.gitAction, { pane: 'm:air:p1', action, file: 'src/app.js', ...(action === 'discard' ? { confirm: true } : {}) }), writeRes)
      assert.equal(writeRes.statusCode, 409)
      assert.equal(writeRes.json().reason, 'remote-unsupported')
    }
    assert.equal(reads, 0)
    assert.equal(writes, 0)
  })
})
describe('W0 remote SSH argument transport', () => {
  it('delivers the helper over stdin and quotes shell-sensitive path arguments', async () => {
    const calls = []
    const fakeSpawn = (cmd, args, opts) => {
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.stdin = { end: (value) => { child.input = value } }
      child.kill = () => {}
      calls.push({ cmd, args, opts, child })
      process.nextTick(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ ok: false, error: 'file-not-found' }))); child.emit('close', 0) })
      return child
    }
    const payload = ['$(touch /tmp/pwned);', "'quoted'", 'line one\nline two'].join(' ')
    const result = await resolveFileTarget({ cwd: '/remote/workspace with spaces', raw: payload, remoteMachine: { label: 'air', target: 'dev@remote.example' }, spawn: fakeSpawn })
    assert.equal(result.ok, false)
    assert.equal(calls.length, 1)
    const call = calls[0]
    assert.equal(call.cmd, 'ssh')
    assert.equal(call.opts.shell, false)
    assert.equal(call.opts.stdio[0], 'pipe')
    assert.equal(typeof call.child.input, 'string')
    assert.ok(call.child.input.length > 5000)
    assert.equal(call.args.includes(call.child.input), false)
    assert.ok(call.args.includes(shellSingleQuote('-')))
    assert.ok(call.args.includes(shellSingleQuote('/remote/workspace with spaces')))
    assert.ok(call.args.includes(shellSingleQuote(payload)))
    assert.ok(!call.args.includes(payload))
  })
})
