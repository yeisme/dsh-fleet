import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import {
  classifyKindAndMime,
  isEnvFile,
  isSensitivePath,
  listDirectoryTree,
  openFileRawStream,
  parsePathAndAnchor,
  readFilePreview,
  redactEnvContent,
  resolveFileTarget,
  SANDBOX_RAW_CSP,
} from '../lib/fleet/file-preview.js'
import { createV2Endpoints, V2_PATHS } from '../lib/fleet/v2-http.js'

function mockReq(method, url, headers = {}) {
  const stream = Readable.from([])
  stream.method = method
  stream.url = url
  stream.headers = { host: '127.0.0.1:4310', ...headers }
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
  res.bodyBuffer = () => Buffer.concat(res.chunks)
  res.json = () => JSON.parse(res.bodyBuffer().toString('utf8'))
  return res
}

function makeTempWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v8-preview-'))
  const ws = path.join(root, 'repo')
  const fakeHome = path.join(root, 'home')
  const outside = path.join(root, 'outside')
  fs.mkdirSync(path.join(ws, 'src', 'fleet'), { recursive: true })
  fs.mkdirSync(path.join(ws, 'docs'), { recursive: true })
  fs.mkdirSync(path.join(fakeHome, '.gemini', 'antigravity-cli', 'brain', 'conv-1'), { recursive: true })
  fs.mkdirSync(path.join(fakeHome, '.ssh'), { recursive: true })
  fs.mkdirSync(outside, { recursive: true })

  fs.writeFileSync(path.join(ws, 'src', 'fleet', 'stage.jsx'), 'line1\nline2\nline3\nconst x = 42\n')
  fs.writeFileSync(path.join(ws, 'src', 'index.js'), 'export const a = 1\n')
  fs.writeFileSync(path.join(ws, 'docs', 'index.js'), 'export const b = 2\n')
  fs.writeFileSync(path.join(ws, 'docs', 'mockup.html'), '<html><body>Hi</body></html>')
  fs.writeFileSync(path.join(ws, 'docs', 'diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  fs.writeFileSync(path.join(ws, '.env'), 'API_KEY=super-secret-123\nPORT=3081\n# comment\n')
  fs.writeFileSync(path.join(ws, 'docs', 'sample.bin'), Buffer.from([0x00, 0x01, 0x02, 0x41, 0x42, 0x43, 0x00, 0xff]))
  fs.writeFileSync(path.join(fakeHome, '.gemini', 'antigravity-cli', 'brain', 'conv-1', 'plan.md'), '# Plan\nDone')
  fs.writeFileSync(path.join(fakeHome, '.ssh', 'id_ed25519'), 'PRIVATE KEY DATA')
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE SECRET')
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(ws, 'escape-link.txt'))

  return { root, ws, fakeHome, outside }
}

describe('V8 backend file preview engine', () => {
  it('parses file paths with line/col/range anchors, file:// URLs, Python tracebacks, and truncated prefixes', () => {
    assert.deepEqual(parsePathAndAnchor('src/fleet/stage.jsx:532:12'), {
      cleanPath: 'src/fleet/stage.jsx',
      line: 532,
      endLine: null,
      col: 12,
      isTruncated: false,
      isFileUrl: false,
    })
    assert.deepEqual(parsePathAndAnchor('file:///workspace/demo/app.js#L10-L25'), {
      cleanPath: '/workspace/demo/app.js',
      line: 10,
      endLine: 25,
      col: null,
      isTruncated: false,
      isFileUrl: true,
    })
    assert.deepEqual(parsePathAndAnchor('File "src/app.py", line 42'), {
      cleanPath: 'src/app.py',
      line: 42,
      endLine: null,
      col: null,
      isTruncated: false,
      isFileUrl: false,
    })
    assert.equal(parsePathAndAnchor('…/fleet/stage.jsx').isTruncated, true)
    assert.equal(parsePathAndAnchor('…/fleet/stage.jsx').cleanPath, 'fleet/stage.jsx')
  })

  it('enforces sensitive path denylist, symlink confinement, artifact allowlist, and .env redaction', async () => {
    const { root, ws, fakeHome, outside } = makeTempWorkspace()
    try {
      assert.equal(isSensitivePath(path.join(fakeHome, '.ssh', 'id_ed25519'), fakeHome), true)
      assert.equal(isEnvFile(path.join(ws, '.env')), true)
      assert.equal(redactEnvContent('SECRET=abc\nEMPTY=\n').text, 'SECRET=••••••••\nEMPTY=\n')

      // 1. Exact workspace file + line anchor
      const resExact = await resolveFileTarget({ cwd: ws, raw: 'src/fleet/stage.jsx:4', home: fakeHome })
      assert.equal(resExact.ok, true)
      assert.equal(resExact.resolved.line, 4)
      assert.equal(resExact.resolved.scope, 'workspace')

      // 2. Truncated suffix + bare filename disambiguation with hints
      const resTrunc = await resolveFileTarget({ cwd: ws, raw: '…/fleet/stage.jsx', home: fakeHome })
      assert.equal(resTrunc.ok, true)
      assert.equal(resTrunc.resolved.relPath, 'src/fleet/stage.jsx')

      const resBare = await resolveFileTarget({ cwd: ws, raw: 'index.js', hints: ['docs/index.js'], home: fakeHome })
      assert.equal(resBare.ok, true)
      assert.equal(resBare.resolved.relPath, 'docs/index.js')
      assert.equal(resBare.alternatives.length, 1)
      assert.equal(resBare.alternatives[0].relPath, 'src/index.js')

      // 3. Allowed Agent artifact directory (~/.gemini/antigravity-cli/brain/...)
      const artifactPath = path.join(fakeHome, '.gemini', 'antigravity-cli', 'brain', 'conv-1', 'plan.md')
      const resArt = await resolveFileTarget({ cwd: ws, raw: artifactPath, home: fakeHome })
      assert.equal(resArt.ok, true)
      assert.equal(resArt.resolved.scope, 'artifact')
      assert.equal(resArt.resolved.kind, 'markdown')

      // 4. Security: block ~/.ssh private key
      const resSsh = await resolveFileTarget({ cwd: ws, raw: path.join(fakeHome, '.ssh', 'id_ed25519'), home: fakeHome })
      assert.equal(resSsh.ok, false)
      assert.equal(resSsh.error, 'sensitive-path')

      // 5. Security: block path outside allowed roots
      const resOut = await resolveFileTarget({ cwd: ws, raw: path.join(outside, 'secret.txt'), home: fakeHome })
      assert.equal(resOut.ok, false)
      assert.equal(resOut.error, 'path-outside-allowed')

      // 6. Security: block symlink escaping workspace
      const resSym = await readFilePreview({ cwd: ws, filePath: 'escape-link.txt', home: fakeHome })
      assert.equal(resSym.ok, false)
      assert.equal(resSym.error, 'path-outside-allowed')

      // 7. `.env` masked by default, revealed only when explicitly requested
      const envMasked = await readFilePreview({ cwd: ws, filePath: '.env', home: fakeHome, reveal: false })
      assert.equal(envMasked.ok, true)
      assert.equal(envMasked.meta.sensitive, true)
      assert.equal(envMasked.meta.redacted, true)
      assert.equal(envMasked.content.includes('super-secret-123'), false)
      assert.equal(envMasked.content.includes('API_KEY=••••••••'), true)

      const envRevealed = await readFilePreview({ cwd: ws, filePath: '.env', home: fakeHome, reveal: true })
      assert.equal(envRevealed.ok, true)
      assert.equal(envRevealed.meta.redacted, false)
      assert.equal(envRevealed.content.includes('super-secret-123'), true)

      // 8. Binary hex preview & directory tree
      const binPrev = await readFilePreview({ cwd: ws, filePath: 'docs/sample.bin', home: fakeHome })
      assert.equal(binPrev.ok, true)
      assert.equal(binPrev.meta.kind, 'binary')
      assert.match(binPrev.hexPreview, /000000\s+00 01 02 41 42 43/)

      const tree = await listDirectoryTree({ cwd: ws, dir: '', home: fakeHome })
      assert.equal(tree.ok, true)
      assert.ok(tree.entries.some((e) => e.name === 'src' && e.isDir))
      assert.equal(tree.entries.some((e) => e.name === 'escape-link.txt'), false)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('serves /file/raw with Range 206, nosniff, and sandboxed CSP for SVG/HTML', async () => {
    const { root, ws, fakeHome } = makeTempWorkspace()
    try {
      const svgRes = await openFileRawStream({ cwd: ws, filePath: 'docs/diagram.svg', home: fakeHome })
      assert.equal(svgRes.ok, true)
      assert.equal(svgRes.status, 200)
      assert.equal(svgRes.headers['content-type'], 'image/svg+xml')
      assert.equal(svgRes.headers['x-content-type-options'], 'nosniff')
      assert.equal(svgRes.headers['content-security-policy'], SANDBOX_RAW_CSP)
      svgRes.stream?.destroy()

      const rangeRes = await openFileRawStream({
        cwd: ws,
        filePath: 'src/fleet/stage.jsx',
        rangeHeader: 'bytes=0-4',
        home: fakeHome,
      })
      assert.equal(rangeRes.ok, true)
      assert.equal(rangeRes.status, 206)
      assert.match(rangeRes.headers['content-range'], /^bytes 0-4\/\d+$/)
      rangeRes.stream?.destroy()

      // Verify HTTP route wiring via createV2Endpoints
      const v2 = createV2Endpoints({
        terminalBridge: {},
        telemetry: { snapshot: () => ({ ok: true }) },
        service: {
          state: () => ({
            policy: { write: 'all' },
            panes: [{ id: 'w1:p1', cwd: ws, writable: true }],
          }),
        },
        connection: { requestRejection: () => undefined },
      })

      const resolveEp = v2.endpoints.find((e) => e.path === V2_PATHS.fileResolve)
      const previewEp = v2.endpoints.find((e) => e.path === V2_PATHS.filePreview)
      const rawEp = v2.endpoints.find((e) => e.path === V2_PATHS.fileRaw)
      const treeEp = v2.endpoints.find((e) => e.path === V2_PATHS.fileTree)
      assert.ok(resolveEp && previewEp && rawEp && treeEp)

      const r1 = mockRes()
      await resolveEp.handler(mockReq('GET', `${V2_PATHS.fileResolve}?pane=w1:p1&target=src/fleet/stage.jsx:2`), r1)
      assert.equal(r1.statusCode, 200)
      assert.equal(r1.json().resolved.line, 2)

      const r2 = mockRes()
      await previewEp.handler(mockReq('GET', `${V2_PATHS.filePreview}?pane=w1:p1&path=src/fleet/stage.jsx`), r2)
      assert.equal(r2.statusCode, 200)
      assert.match(r2.json().content, /const x = 42/)

      const r3 = mockRes()
      await rawEp.handler(mockReq('GET', `${V2_PATHS.fileRaw}?pane=w1:p1&path=docs/mockup.html`), r3)
      assert.equal(r3.statusCode, 200)
      assert.equal(r3.headers['content-security-policy'], SANDBOX_RAW_CSP)
      assert.match(r3.bodyBuffer().toString('utf8'), /<html>/)

      const r4 = mockRes()
      await treeEp.handler(mockReq('GET', `${V2_PATHS.fileTree}?pane=w1:p1`), r4)
      assert.equal(r4.statusCode, 200)
      assert.ok(r4.json().entries.length > 0)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('invokes non-interactive SSH (shell:false, BatchMode=yes) for remote panes', async () => {
    const calls = []
    const fakeSpawn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts })
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => {}
      process.nextTick(() => {
        child.stdout.emit('data', Buffer.from(JSON.stringify({
          ok: true,
          path: '/remote/workspace/app.py',
          relPath: 'app.py',
          name: 'app.py',
          scope: 'workspace',
          size: 120,
          mtimeMs: 1700000000000,
          isDir: false,
          alternatives: [],
        })))
        child.emit('close', 0)
      })
      return child
    }

    const res = await resolveFileTarget({
      cwd: '/remote/workspace',
      raw: 'app.py:18',
      remoteMachine: { label: 'gpu-box', target: 'dev@gpu-box.internal' },
      spawn: fakeSpawn,
    })
    assert.equal(res.ok, true)
    assert.equal(res.resolved.isRemote, true)
    assert.equal(res.resolved.machine, 'gpu-box')
    assert.equal(res.resolved.line, 18)
    assert.equal(calls[0].cmd, 'ssh')
    assert.equal(calls[0].opts.shell, false)
    assert.ok(calls[0].args.includes('BatchMode=yes'))
    assert.ok(calls[0].args.includes('dev@gpu-box.internal'))
    assert.equal(classifyKindAndMime('photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47])).kind, 'image')
  })
})
