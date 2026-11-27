import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createV2Endpoints, V2_PATHS } from '../lib/fleet/v2-http.js'
import { PaneNameStore } from '../lib/fleet/session-brief.js'
import { FixtureTransport } from '../src/fleet/transport.js'

function mockReq(method, url, body = null) {
  const payload = body === null ? '' : JSON.stringify(body)
  const stream = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : [])
  stream.method = method
  stream.url = url
  stream.headers = {
    host: '127.0.0.1:4310',
    ...(body !== null ? { 'content-type': 'application/json' } : {}),
  }
  return stream
}

function mockRes() {
  const res = new EventEmitter()
  res.statusCode = 200
  res.headers = {}
  res.headersSent = false
  res.chunks = []
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status
    res.headers = headers
    res.headersSent = true
    return res
  }
  res.write = (chunk) => {
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
    return true
  }
  res.end = (chunk) => {
    if (chunk !== undefined) res.write(chunk)
    res.emit('finish')
    return res
  }
  res.json = () => JSON.parse(Buffer.concat(res.chunks).toString('utf8'))
  return res
}

describe('V7 HTTP routes (/git/context, /pane/rename, /git/action stage-all/unstage-all)', () => {
  it('serves GET /plugin/fleet/git/context with validation and passes start/end through', async () => {
    const calls = []
    const v2 = createV2Endpoints({
      terminalBridge: {},
      gitContext: async (cwd, file, range) => {
        calls.push({ cwd, file, range })
        return { ok: true, file, start: range.start, end: range.end, totalLines: 100, lines: [{ line: range.start, text: 'hello' }] }
      },
      telemetry: { snapshot: () => ({ ok: true }) },
      service: {
        state: () => ({
          policy: { write: 'all' },
          panes: [{ id: 'w1:p1', cwd: '/tmp/repo', writable: true }],
        }),
      },
      connection: { requestRejection: () => undefined },
    })

    const ep = v2.endpoints.find((e) => e.path === V2_PATHS.gitContext)
    assert.ok(ep, 'gitContext endpoint registered')

    const resOk = mockRes()
    await ep.handler(mockReq('GET', `${V2_PATHS.gitContext}?pane=w1:p1&file=src/app.js&start=10&end=25`), resOk)
    assert.equal(resOk.statusCode, 200)
    assert.equal(resOk.json().lines[0].line, 10)
    assert.deepEqual(calls[0], { cwd: '/tmp/repo', file: 'src/app.js', range: { start: 10, end: 25 } })

    const resBad = mockRes()
    await ep.handler(mockReq('GET', `${V2_PATHS.gitContext}?pane=w1:p1&file=src/app.js&start=20&end=10`), resBad)
    assert.equal(resBad.statusCode, 400)
  })

  it('allows POST /plugin/fleet/git/action stage-all & unstage-all without file', async () => {
    const actions = []
    const v2 = createV2Endpoints({
      terminalBridge: {},
      gitAction: async (cwd, spec) => {
        actions.push({ cwd, spec })
        return { ok: true, action: spec.action, file: null }
      },
      telemetry: { snapshot: () => ({ ok: true }) },
      service: {
        state: () => ({
          policy: { write: 'all' },
          panes: [{ id: 'w1:p1', cwd: '/tmp/repo', writable: true }],
        }),
      },
      connection: { requestRejection: () => undefined },
    })

    const ep = v2.endpoints.find((e) => e.path === V2_PATHS.gitAction)
    const resStageAll = mockRes()
    await ep.handler(mockReq('POST', V2_PATHS.gitAction, { pane: 'w1:p1', action: 'stage-all' }), resStageAll)
    assert.equal(resStageAll.statusCode, 200)
    assert.equal(resStageAll.json().action, 'stage-all')

    const resUnstageAll = mockRes()
    await ep.handler(mockReq('POST', V2_PATHS.gitAction, { pane: 'w1:p1', action: 'unstage-all' }), resUnstageAll)
    assert.equal(resUnstageAll.statusCode, 200)
    assert.equal(actions.length, 2)

    // Single-file stage still requires `file`
    const resMissingFile = mockRes()
    await ep.handler(mockReq('POST', V2_PATHS.gitAction, { pane: 'w1:p1', action: 'stage' }), resMissingFile)
    assert.equal(resMissingFile.statusCode, 400)
  })

  it('validates, enforces write policy, calls terminalBridge.renamePane, persists in PaneNameStore, and notifies brief/service on POST /plugin/fleet/pane/rename', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v7-rename-'))
    try {
      const paneNameStore = new PaneNameStore({ configPath: path.join(tmpDir, 'pane-names.json') })
      let policy = 'all'
      const bridgeCalls = []
      const briefCalls = []
      const serviceCalls = []

      const v2 = createV2Endpoints({
        terminalBridge: {
          renamePane: async (paneId, title) => {
            bridgeCalls.push({ paneId, title })
            return { ok: true, paneId, title, applied: true }
          },
        },
        paneNameStore,
        sessionBriefEngine: {
          refreshPane: async (pane, opts) => { briefCalls.push({ id: pane.id, opts }) },
        },
        telemetry: { snapshot: () => ({ ok: true }) },
        service: {
          state: () => ({
            policy: { write: policy },
            panes: [
              { id: 'w1:p1', cwd: '/tmp/repo', writable: policy === 'all', writableReason: policy === 'all' ? null : 'policy-read-only' },
              { id: 'm:gpu:w1:p1', cwd: '/tmp/repo', writable: false, writableReason: 'machine-read-only' },
            ],
          }),
          refreshPaneBrief: async (paneId) => { serviceCalls.push(paneId) },
        },
        connection: { requestRejection: () => undefined },
      })

      const ep = v2.endpoints.find((e) => e.path === V2_PATHS.paneRename)
      assert.ok(ep, 'paneRename endpoint registered')

      // Empty & oversized title rejected
      const resEmpty = mockRes()
      await ep.handler(mockReq('POST', V2_PATHS.paneRename, { pane: 'w1:p1', title: '   ' }), resEmpty)
      assert.equal(resEmpty.statusCode, 400)

      const resLong = mockRes()
      await ep.handler(mockReq('POST', V2_PATHS.paneRename, { pane: 'w1:p1', title: 'a'.repeat(81) }), resLong)
      assert.equal(resLong.statusCode, 400)

      // Remote read-only pane rejected
      const resRemoteRo = mockRes()
      await ep.handler(mockReq('POST', V2_PATHS.paneRename, { pane: 'm:gpu:w1:p1', title: 'GPU Worker' }), resRemoteRo)
      assert.equal(resRemoteRo.statusCode, 403)

      // Happy path
      const resOk = mockRes()
      await ep.handler(mockReq('POST', V2_PATHS.paneRename, { pane: 'w1:p1', title: '  支付链路重构  ' }), resOk)
      assert.equal(resOk.statusCode, 200)
      assert.deepEqual(resOk.json(), { ok: true, pane: 'w1:p1', title: '支付链路重构', applied: true })
      assert.equal(paneNameStore.get('w1:p1'), '支付链路重构')
      assert.deepEqual(bridgeCalls, [{ paneId: 'w1:p1', title: '支付链路重构' }])
      assert.equal(briefCalls.length, 1)
      assert.deepEqual(serviceCalls, ['w1:p1'])

      // Global read-only policy blocks rename
      policy = 'read-only'
      const resRo = mockRes()
      await ep.handler(mockReq('POST', V2_PATHS.paneRename, { pane: 'w1:p1', title: 'Blocked Rename' }), resRo)
      assert.equal(resRo.statusCode, 403)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('supports renamePane() and getGitContext() on FixtureTransport', async () => {
    const transport = new FixtureTransport({ scenario: 'busy', delta: 0 })
    const res = await transport.renamePane('w1:p1', '自定义任务名')
    assert.equal(res.ok, true)
    assert.equal(res.title, '自定义任务名')
    const state = await transport.getState()
    const pane = state.panes.find((p) => p.id === 'w1:p1')
    assert.equal(pane.sessionTitle, '自定义任务名')

    const ctx = await transport.getGitContext('w1:p1', 'src/fleet/stage.jsx', 1, 20)
    assert.equal(ctx.ok, true)
    assert.equal(ctx.start, 1)
    assert.equal(ctx.end, 20)
  })
})
