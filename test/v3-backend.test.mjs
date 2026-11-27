import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { loadContract, validateDef } from '../lib/fleet/schema.js'
import { readFrames, supportsKind } from '../lib/transcripts/index.js'
import { createV2Endpoints, V2_PATHS } from '../lib/fleet/v2-http.js'

const contract = loadContract()
const DEMO_CWD = '/tmp/demo/projects/sample-app'
const DEMO_OTHER_CWD = '/tmp/demo/projects/other-app'

const temps = []
function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  temps.push(dir)
  return dir
}
after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true })
})

function writeAgyTranscript(home, id, records) {
  const file = path.join(home, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const text = records.map((r) => JSON.stringify(r)).join('\n') + '\n'
  fs.writeFileSync(file, text, 'utf8')
  return file
}

function assertValidContractFrames(result, kind = 'agy') {
  assert.equal(result.status, 'ok')
  for (const frame of result.frames) {
    assert.deepEqual(
      validateDef(contract, 'Frame', frame).errors,
      [],
      `frame ${JSON.stringify(frame)} must match contract`,
    )
  }
  const { status, ...rest } = result
  const response = { ok: true, paneId: 'w1:p1', source: 'transcript', reason: null, agentKind: kind, ...rest }
  assert.deepEqual(validateDef(contract, 'FramesResponse', response).errors, [], 'response must match FramesResponse')
}

async function invokeEndpoint(endpoints, reqPath, { method = 'GET', query = '' } = {}) {
  const url = query ? `${reqPath}?${query}` : reqPath
  const entry = endpoints.find((ep) => ep.path === reqPath)
  assert.ok(entry, `endpoint ${reqPath} must be registered`)

  const req = Object.assign(new EventEmitter(), {
    method,
    url,
    headers: { host: '127.0.0.1' },
  })

  let status = 200
  let headers = {}
  let bodyText = ''
  const res = Object.assign(new EventEmitter(), {
    headersSent: false,
    writeHead(code, hdrs = {}) {
      status = code
      headers = hdrs
      this.headersSent = true
    },
    write(chunk) {
      bodyText += String(chunk)
    },
    end(chunk) {
      if (chunk !== undefined) bodyText += String(chunk)
    },
  })

  await entry.handler(req, res)
  return { status, headers, body: bodyText ? JSON.parse(bodyText) : null }
}

describe('agy transcript adapter and locator', () => {
  it('supports agy, antigravity, and antigravity-cli aliases', () => {
    for (const alias of ['agy', 'antigravity', 'antigravity-cli', 'AGY', ' Antigravity-CLI ']) {
      assert.equal(supportsKind(alias), true, `expected ${alias} to be supported`)
    }
  })

  it('parses native Antigravity CLI step records into contract-valid frames', async () => {
    const home = makeTempDir('dsh-agy-home-')
    const sessionId = '11111111-2222-3333-4444-555555555555'
    const file = writeAgyTranscript(home, sessionId, [
      { type: 'session', id: sessionId, cwd: DEMO_CWD, created_at: '2026-01-10T10:00:00Z' },
      { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-01-10T10:00:01Z', content: '<SYSTEM_MESSAGE>internal</SYSTEM_MESSAGE>' },
      { step_index: 1, source: 'USER', type: 'USER_INPUT', status: 'DONE', created_at: '2026-01-10T10:00:02Z', content: 'Fix the failing test' },
      {
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-01-10T10:00:03Z',
        output_tokens: 120,
        thinking: 'Inspecting the test suite first.',
        tool_calls: [{ id: 'tc-1', name: 'read_file', args: { path: '/tmp/demo/projects/sample-app/app.js' } }],
      },
      { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'DONE', call_id: 'tc-1', created_at: '2026-01-10T10:00:04Z', content: 'file contents' },
      {
        step_index: 4,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-01-10T10:00:05Z',
        response: 'Fixed the bug in app.js.',
      },
      { type: 'TURN_END', reason: 'complete', duration_ms: 3500 },
    ])

    const result = await readFrames({ kind: 'agy', session: { value: file }, cwd: DEMO_CWD, home })
    assertValidContractFrames(result, 'agy')
    assert.equal(result.sessionId, sessionId)
    assert.equal(result.unknownFrames, 0)

    const kinds = result.frames.map((f) => f.kind)
    assert.deepEqual(kinds, ['session', 'text', 'reasoning', 'work', 'text', 'final'])
    assert.equal(result.frames[0].cwd, DEMO_CWD)
    assert.equal(result.frames[1].role, 'user')
    assert.equal(result.frames[1].text, 'Fix the failing test')
    assert.equal(result.frames[2].text, 'Inspecting the test suite first.')
    assert.equal(result.frames[3].rows.length, 1)
    assert.equal(result.frames[3].rows[0].verb, 'read_file')
    assert.equal(result.frames[3].rows[0].outcome, 'ok')
    assert.equal(result.frames[3].rows[0].ms, 1000)
    assert.equal(result.frames[3].tokens, 120)
    assert.equal(result.frames[4].role, 'assistant')
    assert.equal(result.frames[4].text, 'Fixed the bug in app.js.')
    assert.equal(result.frames[5].reason, 'complete')
    assert.equal(result.frames[5].ms, 3500)
  })

  it('defensively parses message-style model/thought/tool blocks and counts unknown records', async () => {
    const home = makeTempDir('dsh-agy-msg-')
    const sessionId = '22222222-3333-4444-5555-666666666666'
    writeAgyTranscript(home, sessionId, [
      { type: 'user', timestamp: '2026-01-10T11:00:00Z', content: 'Check status' },
      {
        type: 'model',
        timestamp: '2026-01-10T11:00:01Z',
        usage: { output_tokens: 45 },
        parts: [
          { thought: true, text: 'Let me run a check.' },
          { type: 'tool_use', id: 'call-9', name: 'run_command', input: { command: 'git status' } },
        ],
      },
      { type: 'tool_result', call_id: 'call-9', is_error: true, duration_ms: 80 },
      { type: 'assistant', timestamp: '2026-01-10T11:00:02Z', content: 'Command failed.', stop_reason: 'stop' },
      { type: 'mystery_unknown_event', foo: 'bar' },
    ])

    const result = await readFrames({ kind: 'antigravity-cli', session: { value: sessionId }, cwd: DEMO_CWD, home })
    assertValidContractFrames(result, 'antigravity-cli')
    assert.equal(result.sessionId, sessionId)
    assert.equal(result.unknownFrames, 1)

    const kinds = result.frames.map((f) => f.kind)
    assert.deepEqual(kinds, ['text', 'reasoning', 'work', 'text', 'final'])
    assert.equal(result.frames[2].rows[0].outcome, 'error')
    assert.equal(result.frames[2].rows[0].ms, 80)
    assert.equal(result.frames[4].reason, 'stop')
  })

  it('locates newest matching transcript by cwd and enforces root/symlink confinement', async () => {
    const home = makeTempDir('dsh-agy-loc-')
    const olderFile = writeAgyTranscript(home, 'sess-old', [
      { type: 'session', id: 'sess-old', cwd: DEMO_CWD },
      { type: 'user', content: 'older turn' },
    ])
    const newerFile = writeAgyTranscript(home, 'sess-new', [
      { type: 'session', id: 'sess-new', workspace: DEMO_CWD },
      { type: 'user', content: 'newer turn' },
    ])
    const otherFile = writeAgyTranscript(home, 'sess-other', [
      { type: 'session', id: 'sess-other', cwd: DEMO_OTHER_CWD },
      { type: 'user', content: 'other workspace' },
    ])

    // Set deterministic mtimes: otherFile newest overall, newerFile newer than olderFile for DEMO_CWD.
    const t = Date.now() / 1000
    fs.utimesSync(olderFile, t - 30, t - 30)
    fs.utimesSync(newerFile, t - 10, t - 10)
    fs.utimesSync(otherFile, t - 1, t - 1)

    const located = await readFrames({ kind: 'antigravity', session: null, cwd: DEMO_CWD, home })
    assertValidContractFrames(located, 'antigravity')
    assert.equal(located.sessionId, 'sess-new')
    assert.equal(located.frames[1].text, 'newer turn')

    // Path traversal outside root is rejected.
    const outsideDir = makeTempDir('dsh-agy-outside-')
    const secretFile = path.join(outsideDir, 'secret.jsonl')
    fs.writeFileSync(secretFile, JSON.stringify({ type: 'user', content: 'secret' }) + '\n')

    const escaped = await readFrames({ kind: 'agy', session: { value: secretFile }, cwd: DEMO_CWD, home })
    assert.deepEqual(escaped, { status: 'missing', reason: 'no-transcript' })

    // Symlink inside brain root pointing outside root is rejected.
    const symlinkDir = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'sess-link', '.system_generated', 'logs')
    fs.mkdirSync(symlinkDir, { recursive: true })
    const symlinkPath = path.join(symlinkDir, 'transcript.jsonl')
    fs.symlinkSync(secretFile, symlinkPath)

    const viaSymlink = await readFrames({ kind: 'agy', session: { value: symlinkPath }, cwd: DEMO_CWD, home })
    assert.deepEqual(viaSymlink, { status: 'missing', reason: 'no-transcript' })
  })
})

describe('GET /plugin/fleet/files', () => {
  it('prioritizes git modified files, filters by q, excludes ignored/outside symlinks, caps at 30, and 404s unknown pane', async () => {
    const repoDir = makeTempDir('dsh-v3-files-repo-')
    const outsideDir = makeTempDir('dsh-v3-files-outside-')
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'nope\n')

    const git = (...args) => execFileSync('git', args, { cwd: repoDir, stdio: 'pipe' })
    git('init')
    git('config', 'user.email', 'demo@example.com')
    git('config', 'user.name', 'Demo User')

    // Create committed files including depth<=3 and depth>3 plus >30 files total.
    fs.mkdirSync(path.join(repoDir, 'src', 'a', 'b', 'c'), { recursive: true })
    fs.mkdirSync(path.join(repoDir, 'node_modules', 'pkg'), { recursive: true })
    fs.mkdirSync(path.join(repoDir, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# demo\n')
    fs.writeFileSync(path.join(repoDir, 'src', 'app.js'), 'export const x = 1\n')
    fs.writeFileSync(path.join(repoDir, 'src', 'a', 'b', 'within-depth3.js'), 'ok\n')
    fs.writeFileSync(path.join(repoDir, 'src', 'a', 'b', 'c', 'too-deep.js'), 'too deep\n')
    fs.writeFileSync(path.join(repoDir, 'node_modules', 'pkg', 'index.js'), 'ignored\n')
    fs.writeFileSync(path.join(repoDir, 'dist', 'bundle.js'), 'ignored\n')
    for (let i = 0; i < 35; i += 1) {
      fs.writeFileSync(path.join(repoDir, `file-${String(i).padStart(2, '0')}.txt`), `n=${i}\n`)
    }
    git('add', 'README.md', 'src/app.js', 'src/a/b/within-depth3.js', 'src/a/b/c/too-deep.js')
    for (let i = 0; i < 35; i += 1) git('add', `file-${String(i).padStart(2, '0')}.txt`)
    git('commit', '-m', 'init')

    // Modify one tracked file and add one untracked file.
    fs.writeFileSync(path.join(repoDir, 'src', 'app.js'), 'export const x = 2\n')
    fs.writeFileSync(path.join(repoDir, 'src', 'z-untracked.js'), 'new\n')

    // Add symlink pointing outside cwd.
    fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(repoDir, 'escape-link.txt'))

    const service = {
      state: () => ({
        ok: true,
        revision: 1,
        panes: [{ id: 'pane-1', cwd: repoDir }],
      }),
    }
    const v2 = createV2Endpoints({
      terminalBridge: { subscribeScreen: () => () => {} },
      telemetry: { snapshot: () => ({ ok: true }) },
      service,
      connection: { requestRejection: () => undefined },
    })

    // 1. Default query: capped at 30, modified files first, ignored dirs & outside symlink excluded.
    const allRes = await invokeEndpoint(v2.endpoints, V2_PATHS.files, { query: 'pane=pane-1' })
    assert.equal(allRes.status, 200)
    assert.equal(allRes.body.ok, true)
    assert.equal(allRes.body.paneId, 'pane-1')
    assert.equal(allRes.body.cwd, repoDir)
    assert.equal(allRes.body.files.length, 30)
    assert.equal(allRes.body.files[0].path, 'src/app.js')
    assert.equal(allRes.body.files[0].modified, true)
    assert.equal(allRes.body.files[1].path, 'src/z-untracked.js')
    assert.equal(allRes.body.files[1].modified, true)
    assert.equal(allRes.body.files[2].modified, false)
    assert.ok(!allRes.body.files.some((f) => f.path.includes('escape-link')))
    assert.ok(!allRes.body.files.some((f) => f.path.startsWith('node_modules/')))
    assert.ok(!allRes.body.files.some((f) => f.path.startsWith('dist/')))
    assert.ok(!allRes.body.files.some((f) => f.path.startsWith('.git/')))

    // 2. Case-insensitive substring filter `q`.
    const qRes = await invokeEndpoint(v2.endpoints, V2_PATHS.files, { query: 'pane=pane-1&q=APP' })
    assert.equal(qRes.status, 200)
    assert.deepEqual(qRes.body.files, [{ path: 'src/app.js', modified: true }])

    // 3. Depth <= 3 included, depth > 3 excluded, symlink outside excluded even when queried directly.
    const depthOk = await invokeEndpoint(v2.endpoints, V2_PATHS.files, { query: 'pane=pane-1&q=within-depth3' })
    assert.deepEqual(depthOk.body.files, [{ path: 'src/a/b/within-depth3.js', modified: false }])

    const depthTooDeep = await invokeEndpoint(v2.endpoints, V2_PATHS.files, { query: 'pane=pane-1&q=too-deep' })
    assert.deepEqual(depthTooDeep.body.files, [])

    const linkQuery = await invokeEndpoint(v2.endpoints, V2_PATHS.files, { query: 'pane=pane-1&q=escape-link' })
    assert.deepEqual(linkQuery.body.files, [])

    // 4. Unknown pane -> 404 unknown-pane.
    const notFound = await invokeEndpoint(v2.endpoints, V2_PATHS.files, { query: 'pane=missing-pane' })
    assert.equal(notFound.status, 404)
    assert.equal(notFound.body.ok, false)
    assert.equal(notFound.body.reason, 'unknown-pane')

    // 5. Missing pane -> 400 invalid-request.
    const badReq = await invokeEndpoint(v2.endpoints, V2_PATHS.files, { query: '' })
    assert.equal(badReq.status, 400)
    assert.equal(badReq.body.reason, 'invalid-request')

    v2.dispose()
  })
})

describe('GET /plugin/fleet/worktrees', () => {
  it('uses herdr worktree.list when available, and falls back to git worktree list --porcelain', async () => {
    const repoDir = makeTempDir('dsh-v3-wt-repo-')
    const wtDir = path.join(makeTempDir('dsh-v3-wt-extra-'), 'feature-wt')
    const git = (...args) => execFileSync('git', args, { cwd: repoDir, stdio: 'pipe' })
    git('init', '-b', 'main')
    git('config', 'user.email', 'demo@example.com')
    git('config', 'user.name', 'Demo User')
    fs.writeFileSync(path.join(repoDir, 'index.js'), 'export const ok = true\n')
    git('add', 'index.js')
    git('commit', '-m', 'init')
    git('worktree', 'add', '-b', 'feat/demo', wtDir)

    const service = {
      state: () => ({
        ok: true,
        revision: 1,
        panes: [{ id: 'pane-wt', cwd: repoDir }],
      }),
    }

    // 1. Herdr `worktree.list` succeeds.
    const herdrCalls = []
    const v2WithHerdr = createV2Endpoints({
      terminalBridge: { subscribeScreen: () => () => {} },
      telemetry: { snapshot: () => ({ ok: true }) },
      service,
      client: {
        request: async (method, params) => {
          herdrCalls.push({ method, params })
          return {
            worktrees: [
              { path: '/tmp/demo/projects/sample-app', branch: 'refs/heads/main', head: 'abc1234', bare: false },
            ],
          }
        },
      },
      connection: { requestRejection: () => undefined },
    })

    const herdrRes = await invokeEndpoint(v2WithHerdr.endpoints, V2_PATHS.worktrees, { query: 'pane=pane-wt' })
    assert.equal(herdrRes.status, 200)
    assert.equal(herdrCalls.length, 1)
    assert.equal(herdrCalls[0].method, 'worktree.list')
    assert.deepEqual(herdrRes.body, {
      ok: true,
      worktrees: [{ path: '/tmp/demo/projects/sample-app', branch: 'main', head: 'abc1234', bare: false }],
    })
    v2WithHerdr.dispose()

    // 2. Fallback to `git worktree list --porcelain` when herdr rejects `worktree.list`.
    const v2Fallback = createV2Endpoints({
      terminalBridge: { subscribeScreen: () => () => {} },
      telemetry: { snapshot: () => ({ ok: true }) },
      service,
      client: {
        request: async () => { throw new Error('unknown_method') },
      },
      connection: { requestRejection: () => undefined },
    })

    const gitRes = await invokeEndpoint(v2Fallback.endpoints, V2_PATHS.worktrees, { query: 'pane=pane-wt' })
    assert.equal(gitRes.status, 200)
    assert.equal(gitRes.body.ok, true)
    assert.equal(gitRes.body.worktrees.length, 2)
    const branches = gitRes.body.worktrees.map((w) => w.branch).sort()
    assert.deepEqual(branches, ['feat/demo', 'main'])
    for (const wt of gitRes.body.worktrees) {
      assert.equal(typeof wt.path, 'string')
      assert.equal(typeof wt.head, 'string')
      assert.equal(wt.bare, false)
    }

    // 3. Unknown pane -> 404.
    const notFound = await invokeEndpoint(v2Fallback.endpoints, V2_PATHS.worktrees, { query: 'pane=nope' })
    assert.equal(notFound.status, 404)
    assert.equal(notFound.body.reason, 'unknown-pane')

    v2Fallback.dispose()
  })
})
