import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { createApiRouter, defineRoute } from '../lib/api/router.js'

const request = (method, url, body) => { const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]); stream.method = method; stream.url = url; stream.headers = body === undefined ? {} : { 'content-type': 'application/json' }; return stream }
const response = () => { const r = new EventEmitter(); r.headersSent = false; r.chunks = []; r.writeHead = (status, headers) => { r.statusCode = status; r.headers = headers; r.headersSent = true }; r.end = (chunk) => { if (chunk) r.chunks.push(Buffer.from(chunk)); r.emit('finish') }; return r }

test('defineRoute enforces method, confirm, revision, and normalized errors', async () => {
  const router = createApiRouter({ state: () => ({ revision: 4 }), routes: [defineRoute({ method: 'POST', path: '/x', policy: { confirm: true, expectRevision: true }, handler: ({ body }) => ({ ok: true, body }) })] })
  const denied = response(); await router.handler(request('POST', '/x', { confirm: 'true', expectRevision: 4 }), denied); assert.equal(denied.statusCode, 400)
  const stale = response(); await router.handler(request('POST', '/x', { confirm: true, expectRevision: 3 }), stale); assert.equal(stale.statusCode, 409)
  const ok = response(); await router.handler(request('POST', '/x', { confirm: true, expectRevision: 4 }), ok); assert.equal(ok.statusCode, 200)
  const wrong = response(); await router.handler(request('GET', '/x'), wrong); assert.equal(wrong.statusCode, 405)
})
