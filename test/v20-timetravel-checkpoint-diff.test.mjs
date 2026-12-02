import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { CheckpointEngine } from '../lib/fleet/checkpoint-engine.js'
import { compareTrajectories } from '../lib/fleet/trajectory-diff.js'
import { createTimeTravelModule } from '../lib/app/modules/timetravel.js'
import { domain as timetravelDomain, registerRoutes as registerTimeTravelRoutes } from '../lib/api/routes/timetravel.js'
import { createApiRouter } from '../lib/api/router.js'
import { createFleetApiClient, HttpAdapter, FixtureAdapter } from '../src/sdk/fleet-api-client.js'
import {
  LiveTransport,
  FixtureTransport,
  createTimeTravelDomain,
  TIMETRAVEL_TRANSPORT_METHODS,
  ACP_V2_TRANSPORT_METHODS,
} from '../src/fleet/transport.js'

function gitSync(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function createTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v20-git-'))
  gitSync(dir, ['init', '-b', 'main'])
  gitSync(dir, ['config', 'user.name', 'Fleet Test'])
  gitSync(dir, ['config', 'user.email', 'fleet-test@example.invalid'])
  fs.writeFileSync(path.join(dir, 'app.js'), 'export const value = 1\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'staged.txt'), 'initial staged file\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'stash-seed.txt'), 'v0\n', 'utf8')
  gitSync(dir, ['add', '-A'])
  gitSync(dir, ['commit', '-m', 'init commit'])
  // Create a stash entry so we can verify git stash list is untouched.
  fs.writeFileSync(path.join(dir, 'stash-seed.txt'), 'stashed change\n', 'utf8')
  gitSync(dir, ['stash', 'push', '-m', 'user-precious-stash'])
  return dir
}

function makeStrictCordisCtx(services = {}) {
  const injectedCallbacks = []
  const makeScope = (allowedSet) => new Proxy({}, {
    get(_target, prop) {
      if (typeof prop === 'symbol') return undefined
      if (prop === 'logger') return null
      if (!allowedSet.has(prop)) {
        throw new Error(`cannot get property "${String(prop)}" without inject`)
      }
      return services[prop]
    },
  })

  const root = {
    inject(deps, cb) {
      const list = Array.isArray(deps) ? deps : []
      if (list.every((name) => services[name] !== undefined && services[name] !== null)) {
        const dispose = cb(makeScope(new Set(list)))
        if (typeof dispose === 'function') injectedCallbacks.push(dispose)
        return () => { if (typeof dispose === 'function') dispose() }
      }
      return () => {}
    },
  }

  return {
    ctx: new Proxy(root, {
      get(target, prop) {
        if (typeof prop === 'symbol') return undefined
        if (prop in target) return target[prop]
        if (prop === 'logger') return null
        throw new Error(`cannot get property "${String(prop)}" without inject`)
      },
    }),
    injectedCallbacks,
  }
}

async function dispatchJson(router, method, url, body = undefined) {
  const chunks = body !== undefined ? [Buffer.from(JSON.stringify(body), 'utf8')] : []
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = body !== undefined
    ? { 'content-type': 'application/json', 'content-length': String(chunks[0].length) }
    : {}

  let statusCode = 200
  let rawBody = ''
  const res = {
    headersSent: false,
    writeHead(status) {
      statusCode = status
      this.headersSent = true
    },
    end(chunk = '') {
      rawBody += String(chunk)
      this.headersSent = true
    },
  }

  await router.dispatch(req, res)
  return { status: statusCode, body: rawBody ? JSON.parse(rawBody) : null }
}

describe('V20 CheckpointEngine (non-invasive Git tree snapshots, diff & confirm-guarded restore)', () => {
  it('captures immutable Git treeSha without mutating HEAD, .git/index, or git stash, then diffs and restores safely', async () => {
    const repoDir = createTempGitRepo()
    const catalogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v20-cp-'))
    const catalogPath = path.join(catalogDir, 'checkpoints.json')
    let tick = 1_800_000_000_000

    try {
      // Set up realistic user dirty state: staged change + unstaged edit + untracked file.
      fs.writeFileSync(path.join(repoDir, 'staged.txt'), 'staged by user\n', 'utf8')
      gitSync(repoDir, ['add', 'staged.txt'])
      fs.writeFileSync(path.join(repoDir, 'app.js'), 'export const value = 2\n', 'utf8')
      fs.writeFileSync(path.join(repoDir, 'notes.txt'), 'untracked note\n', 'utf8')

      const indexFile = path.join(repoDir, '.git', 'index')
      const headBefore = gitSync(repoDir, ['rev-parse', 'HEAD']).trim()
      const indexHashBefore = sha256File(indexFile)
      const cachedDiffBefore = gitSync(repoDir, ['diff', '--cached'])
      const stashBefore = gitSync(repoDir, ['stash', 'list'])

      const engine = new CheckpointEngine({
        checkpointsPath: catalogPath,
        now: () => (tick += 1000),
      })

      const created = await engine.createCheckpoint({
        sessionId: 'sess-alpha',
        paneId: 'dsh:sess-alpha',
        cwd: repoDir,
        turn: 2,
        step: 5,
        seq: 14,
        label: 'before risky refactor',
      })

      assert.equal(created.ok, true)
      const cp1 = created.checkpoint
      assert.equal(cp1.isGitRepo, true)
      assert.equal(cp1.sessionId, 'sess-alpha')
      assert.equal(cp1.paneId, 'dsh:sess-alpha')
      assert.equal(cp1.branch, 'main')
      assert.equal(cp1.headSha, headBefore)
      assert.match(cp1.treeSha, /^[0-9a-f]{40}$/i)
      assert.equal(cp1.turn, 2)
      assert.equal(cp1.step, 5)
      assert.equal(cp1.seq, 14)
      assert.equal(cp1.label, 'before risky refactor')
      assert.ok(cp1.dirtyFiles.includes('app.js'))
      assert.ok(cp1.dirtyFiles.includes('staged.txt'))
      assert.ok(cp1.dirtyFiles.includes('notes.txt'))
      assert.equal(cp1.fileCount, cp1.dirtyFiles.length)

      // CRITICAL INVARIANT: HEAD, .git/index, staged diff, and git stash list MUST be 100% unchanged!
      assert.equal(gitSync(repoDir, ['rev-parse', 'HEAD']).trim(), headBefore, 'HEAD must remain untouched')
      assert.equal(sha256File(indexFile), indexHashBefore, '.git/index bytes must remain 100% untouched')
      assert.equal(gitSync(repoDir, ['diff', '--cached']), cachedDiffBefore, 'staged index diff must remain untouched')
      assert.equal(gitSync(repoDir, ['stash', 'list']), stashBefore, 'git stash list must remain untouched')

      // Modify working tree after checkpoint 1 and compute diff against working-tree.
      fs.writeFileSync(path.join(repoDir, 'app.js'), 'export const value = 999\nexport const broken = true\n', 'utf8')
      const diffRes = await engine.diffCheckpoint(cp1.id)
      assert.equal(diffRes.ok, true)
      assert.equal(diffRes.against, 'working-tree')
      assert.equal(diffRes.fromTreeSha, cp1.treeSha)
      assert.match(diffRes.diff, /-export const value = 2/)
      assert.match(diffRes.diff, /\+export const value = 999/)
      assert.ok(diffRes.stat.includes('app.js'))
      assert.equal(diffRes.summary.filesChanged, 1)

      // Create checkpoint 2 and diff checkpoint 1 against checkpoint 2.
      const created2 = await engine.createCheckpoint({
        sessionId: 'sess-alpha',
        cwd: repoDir,
        turn: 3,
        step: 8,
        seq: 21,
        label: 'after risky edit',
      })
      assert.equal(created2.ok, true)
      const cp2 = created2.checkpoint
      const between = await engine.diffCheckpoint(cp1.id, { against: cp2.id })
      assert.equal(between.ok, true)
      assert.equal(between.toTreeSha, cp2.treeSha)
      assert.match(between.diff, /\+export const broken = true/)

      // Bounded diff cap check (64 KiB default; verify smaller cap sets truncated: true).
      const tinyDiffEngine = new CheckpointEngine({
        checkpointsPath: catalogPath,
        maxDiffBytes: 40,
      })
      const capped = await tinyDiffEngine.diffCheckpoint(cp1.id, { against: cp2.id })
      assert.equal(capped.ok, true)
      assert.equal(capped.truncated, true)
      assert.ok(capped.bytes <= 40)

      // Restore MUST fail closed unless confirm === true.
      const deniedRestore = await engine.restoreCheckpoint(cp1.id, { confirm: false })
      assert.equal(deniedRestore.ok, false)
      assert.equal(deniedRestore.reason, 'confirm-required')
      assert.match(fs.readFileSync(path.join(repoDir, 'app.js'), 'utf8'), /value = 999/)

      // Confirm-guarded restore creates automatic pre-restore safety backup and restores files.
      const restored = await engine.restoreCheckpoint(cp1.id, { confirm: true, createSafetyBackup: true })
      assert.equal(restored.ok, true)
      assert.equal(restored.restored.id, cp1.id)
      assert.ok(restored.safetyBackup, 'safety backup must be created automatically')
      assert.equal(restored.safetyBackup.label, 'pre-restore safety backup')
      assert.equal(fs.readFileSync(path.join(repoDir, 'app.js'), 'utf8'), 'export const value = 2\n')

      // Even after restore, HEAD, user .git/index, and stash remain 100% untouched!
      assert.equal(gitSync(repoDir, ['rev-parse', 'HEAD']).trim(), headBefore)
      assert.equal(sha256File(indexFile), indexHashBefore)
      assert.equal(gitSync(repoDir, ['stash', 'list']), stashBefore)

      // Time-travel forward using the safety backup!
      const forward = await engine.restoreCheckpoint(restored.safetyBackup.id, { confirm: true, createSafetyBackup: false })
      assert.equal(forward.ok, true)
      assert.equal(forward.safetyBackup, null)
      assert.match(fs.readFileSync(path.join(repoDir, 'app.js'), 'utf8'), /value = 999/)

      // Catalog persistence & newest-first ordering across fresh engine instance.
      const reloaded = new CheckpointEngine({ checkpointsPath: catalogPath })
      const listed = reloaded.listCheckpoints({ sessionId: 'sess-alpha' })
      assert.equal(listed.length, 3)
      assert.equal(listed[0].id, restored.safetyBackup.id)
      assert.equal(listed[1].id, cp2.id)
      assert.equal(listed[2].id, cp1.id)
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true })
      fs.rmSync(catalogDir, { recursive: true, force: true })
    }
  })

  it('supports non-git directories and enforces ring pruning at maxEntries', async () => {
    const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v20-nogit-'))
    const catalogPath = path.join(plainDir, 'catalog', 'checkpoints.json')
    let tick = 1_800_100_000_000
    try {
      const engine = new CheckpointEngine({
        checkpointsPath: catalogPath,
        maxEntries: 3,
        now: () => (tick += 500),
      })
      const ids = []
      for (let i = 1; i <= 5; i += 1) {
        const res = await engine.createCheckpoint({
          sessionId: 'plain-sess',
          cwd: plainDir,
          turn: i,
          label: `meta-${i}`,
        })
        assert.equal(res.ok, true)
        assert.equal(res.checkpoint.isGitRepo, false)
        assert.equal(res.checkpoint.treeSha, null)
        ids.push(res.checkpoint.id)
      }
      const listed = engine.listCheckpoints({ sessionId: 'plain-sess' })
      assert.equal(listed.length, 3)
      assert.deepEqual(listed.map((c) => c.label), ['meta-5', 'meta-4', 'meta-3'])
      assert.equal(engine.getCheckpoint(ids[0]), null, 'oldest checkpoint must be pruned')

      const nonGitDiff = await engine.diffCheckpoint(ids[4])
      assert.equal(nonGitDiff.ok, false)
      assert.equal(nonGitDiff.reason, 'not-git-checkpoint')
    } finally {
      fs.rmSync(plainDir, { recursive: true, force: true })
    }
  })
})

describe('V20 Pure Dual Trajectory Diff (compareTrajectories)', () => {
  it('detects KPI deltas, sequential alignment, first divergence, and tool set diffs accurately', () => {
    const leftTrack = {
      id: 'dsh:s-left',
      sessionId: 's-left',
      runtime: 'dsh-native',
      label: 'Baseline Run',
      durationMs: 12_000,
      metrics: {
        turns: 3,
        steps: 4,
        inputTokens: 10_000,
        outputTokens: 2_000,
        cacheReadTokens: 6_000,
        costUsd: 0.08,
        toolCalls: 2,
        errorCount: 0,
      },
      anomalies: [],
      spans: [
        { id: 'l1', kind: 'llm', name: 'plan', durationMs: 3_000, status: 'ok' },
        { id: 'l2', kind: 'tool', name: 'read_file', durationMs: 1_500, status: 'ok' },
        { id: 'l3', kind: 'tool', name: 'edit_file', durationMs: 2_500, status: 'ok' },
        { id: 'l4', kind: 'llm', name: 'summarize', durationMs: 5_000, status: 'ok' },
      ],
    }

    const rightTrack = {
      id: 'acp:s-right',
      sessionId: 's-right',
      runtime: 'acp',
      label: 'Forked Run',
      durationMs: 16_500,
      metrics: {
        turns: 4,
        steps: 5,
        inputTokens: 13_500,
        outputTokens: 2_500,
        cacheReadTokens: 8_500,
        costUsd: 0.13,
        toolCalls: 3,
        errorCount: 1,
      },
      anomalies: [{ id: 'a1', kind: 'retry_storm' }],
      spans: [
        { id: 'r1', kind: 'llm', name: 'plan', durationMs: 2_800, status: 'ok' },
        { id: 'r2', kind: 'tool', name: 'read_file', durationMs: 1_400, status: 'ok' },
        { id: 'r3', kind: 'tool', name: 'bash_exec', durationMs: 4_200, status: 'error', error: 'exit 1' },
        { id: 'r4', kind: 'tool', name: 'write_patch', durationMs: 3_100, status: 'ok' },
        { id: 'r5', kind: 'llm', name: 'summarize', durationMs: 5_000, status: 'ok' },
      ],
    }

    const diff = compareTrajectories(leftTrack, rightTrack)
    assert.equal(diff.ok, true)
    assert.equal(diff.deltas.durationDeltaMs, 4_500)
    assert.equal(diff.deltas.turnsDelta, 1)
    assert.equal(diff.deltas.stepsDelta, 1)
    assert.equal(diff.deltas.tokensDelta, 6_500)
    assert.equal(diff.deltas.cacheReadDelta, 2_500)
    assert.equal(diff.deltas.costDeltaUsd, 0.05)
    assert.equal(diff.deltas.toolCallsDelta, 1)
    assert.equal(diff.deltas.errorsDelta, 1)
    assert.equal(diff.deltas.anomaliesDelta, 1)

    assert.equal(diff.firstDivergenceIndex, 2)
    assert.ok(diff.firstDivergenceReason.includes('edit_file'))
    assert.ok(diff.firstDivergenceReason.includes('bash_exec'))
    assert.deepEqual(diff.steps.map((r) => r.status), ['same', 'same', 'diverged', 'diverged', 'only-right'])
    assert.deepEqual(diff.sharedTools, ['read_file'])
    assert.deepEqual(diff.leftOnlyTools, ['edit_file'])
    assert.deepEqual(diff.rightOnlyTools, ['bash_exec', 'write_patch'])
    assert.equal(diff.summary.identical, false)

    // Identical track self-comparison has zero deltas and no divergence.
    const selfDiff = compareTrajectories(leftTrack, leftTrack)
    assert.equal(selfDiff.firstDivergenceIndex, null)
    assert.equal(selfDiff.firstDivergenceReason, null)
    assert.equal(selfDiff.summary.identical, true)
    assert.equal(selfDiff.deltas.tokensDelta, 0)
    assert.equal(selfDiff.deltas.costDeltaUsd, 0)
  })
})

describe('V20 TimeTravel Module (Cordis strict-inject Proxy, ctx.sessions.fork & compareSessions)', () => {
  it('branches live sessions via ctx.sessions.fork through a Cordis strict-inject Proxy and attaches to workspaceRegistry', async () => {
    const repoDir = createTempGitRepo()
    const cpFile = path.join(repoDir, '.tmp-checkpoints.json')
    try {
      const forkCalls = []
      const attachedSessions = []
      const sourceSession = {
        id: 'sess-parent-1',
        seq: 12,
        header: { id: 'sess-parent-1', cwd: repoDir },
        snapshotEvents: () => [
          { seq: 1, type: 'user/message', data: { text: 'hello' } },
          { seq: 2, type: 'assistant/message', data: { content: 'world' } },
          { seq: 3, type: 'tool/call', data: { name: 'read_file' } },
        ],
      }
      const ws = {
        id: 'ws-main',
        path: repoDir,
        sessionIds: ['sess-parent-1'],
        attachSession(sid) {
          ws.sessionIds.push(sid)
          attachedSessions.push(sid)
        },
      }
      const sessionsService = {
        get(id) {
          return id === 'sess-parent-1' ? sourceSession : null
        },
        async fork(src, boundarySeq) {
          forkCalls.push({ srcId: src.id, boundarySeq })
          return { id: 'sess-forked-native-1' }
        },
      }
      const workspaceRegistry = {
        async list() { return [ws] },
      }

      const { ctx: strictCtx } = makeStrictCordisCtx({
        sessions: sessionsService,
        workspaceRegistry,
      })

      // Confirm strict Proxy really throws on direct access without inject.
      assert.throws(() => strictCtx.sessions, /without inject/)
      assert.throws(() => strictCtx.workspaceRegistry, /without inject/)

      const mod = createTimeTravelModule({
        ctx: strictCtx,
        checkpointsPath: cpFile,
      })

      const res = await mod.forkSessionAtStep({
        sessionId: 'dsh:sess-parent-1',
        boundarySeq: 2,
        label: 'explore alternate fix',
        createCheckpoint: true,
      })

      assert.equal(res.ok, true)
      assert.equal(res.mode, 'native-fork')
      assert.equal(res.parentSessionId, 'sess-parent-1')
      assert.equal(res.childSessionId, 'sess-forked-native-1')
      assert.equal(res.boundarySeq, 2)
      assert.equal(res.workspaceId, 'ws-main')
      assert.deepEqual(forkCalls, [{ srcId: 'sess-parent-1', boundarySeq: 2 }])
      assert.deepEqual(attachedSessions, ['sess-forked-native-1'])
      assert.ok(res.checkpoint?.isGitRepo && res.checkpoint?.treeSha)

      mod.dispose()
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true })
    }
  })

  it('falls back to ctx.sessions.create + event replay 0..boundarySeq when fork() is absent and supports compareSessions', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v20-replay-'))
    try {
      const createdSessions = new Map()
      const attached = []
      const persistedEvents = [
        { seq: 1, type: 'user/message', time: 1000, data: { text: 'step 1' } },
        { seq: 2, type: 'tool/call', time: 2000, data: { callId: 'c1', name: 'read_file' } },
        { seq: 3, type: 'tool/result', time: 2500, data: { callId: 'c1', meta: { durationMs: 500 } } },
        { seq: 4, type: 'assistant/message', time: 4000, data: { content: 'done' } },
      ]

      const sessionsService = {
        get() { return null },
        async create(id, opts) {
          const rec = { id, meta: opts?.meta ?? {}, events: [] }
          const entity = {
            id,
            meta: rec.meta,
            async append(ev) { rec.events.push(ev) },
          }
          createdSessions.set(id, rec)
          return entity
        },
      }
      const sessionQuery = {
        async readSession(id) {
          if (id === 'persisted-a') return { session: { id, cwd: tmpDir }, events: persistedEvents }
          return null
        },
      }
      const workspaceRegistry = {
        async list() {
          return [{
            id: 'ws-replay',
            path: tmpDir,
            sessionIds: ['persisted-a'],
            attachSession(sid) { attached.push(sid) },
          }]
        },
      }

      const { ctx: strictCtx } = makeStrictCordisCtx({
        sessions: sessionsService,
        sessionQuery,
        workspaceRegistry,
      })

      const mod = createTimeTravelModule({
        ctx: strictCtx,
        checkpointsPath: path.join(tmpDir, 'checkpoints.json'),
        dshNative: {
          getSessionEvents(id) {
            if (id === 'native-b') {
              return [
                { seq: 1, type: 'user/message', time: 1000, data: { text: 'step 1' } },
                { seq: 2, type: 'tool/call', time: 2000, data: { callId: 'c2', name: 'edit_file' } },
                { seq: 3, type: 'tool/result', time: 2800, data: { callId: 'c2', meta: { durationMs: 800 } } },
              ]
            }
            return []
          },
        },
      })

      const forked = await mod.forkSessionAtStep({
        sessionId: 'persisted-a',
        boundarySeq: 2,
        label: 'replay branch',
        createCheckpoint: false,
      })

      assert.equal(forked.ok, true)
      assert.equal(forked.mode, 'replay-create')
      assert.equal(forked.replayedEvents, 2)
      assert.equal(forked.checkpoint, null)
      assert.deepEqual(attached, [forked.childSessionId])
      const stored = createdSessions.get(forked.childSessionId)
      assert.ok(stored)
      assert.equal(stored.meta.forkedFrom.sessionId, 'persisted-a')
      assert.equal(stored.meta.forkedFrom.boundarySeq, 2)
      assert.equal(stored.events.filter((e) => e.type !== 'session/title').length, 2)

      // compareSessions resolves persisted-a via sessionQuery and native-b via dshNative.getSessionEvents
      const compared = await mod.compareSessions('persisted-a', 'native-b')
      assert.equal(compared.ok, true)
      assert.equal(compared.firstDivergenceIndex, 0)
      assert.deepEqual(compared.leftOnlyTools, ['read_file'])
      assert.deepEqual(compared.rightOnlyTools, ['edit_file'])

      mod.dispose()
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('V20 TimeTravel HTTP Routes (`lib/api/routes/timetravel.js`)', () => {
  it('registers all 7 routes, enforces confirm: true on restore and read-only policy on writes', async () => {
    const repoDir = createTempGitRepo()
    const cpFile = path.join(repoDir, '.tmp-route-cp.json')
    let writePolicy = 'all'
    try {
      const mod = createTimeTravelModule({
        checkpointsPath: cpFile,
        teams: {
          async getWaterfall() {
            return {
              ok: true,
              tracks: [
                {
                  id: 'dsh:s1',
                  sessionId: 's1',
                  runtime: 'dsh-native',
                  label: 'Run A',
                  durationMs: 1000,
                  metrics: { turns: 1, steps: 2, inputTokens: 100, outputTokens: 50, costUsd: 0.01, toolCalls: 1 },
                  spans: [
                    { id: '1', kind: 'llm', name: 'think', durationMs: 500, status: 'ok' },
                    { id: '2', kind: 'tool', name: 'read_file', durationMs: 500, status: 'ok' },
                  ],
                },
                {
                  id: 'acp:s2',
                  sessionId: 's2',
                  runtime: 'acp',
                  label: 'Run B',
                  durationMs: 1800,
                  metrics: { turns: 2, steps: 2, inputTokens: 200, outputTokens: 80, costUsd: 0.03, toolCalls: 1 },
                  spans: [
                    { id: '1', kind: 'llm', name: 'think', durationMs: 600, status: 'ok' },
                    { id: '2', kind: 'tool', name: 'edit_file', durationMs: 1200, status: 'ok' },
                  ],
                },
              ],
              anomalies: [],
            }
          },
        },
      })

      assert.equal(timetravelDomain, 'timetravel')
      const routes = registerTimeTravelRoutes({
        timetravel: mod,
        policy: () => ({ write: writePolicy }),
      })
      const router = createApiRouter({ routes })

      // 1. POST /plugin/fleet/checkpoints
      const postCp = await dispatchJson(router, 'POST', '/plugin/fleet/checkpoints', {
        sessionId: 's1',
        cwd: repoDir,
        turn: 1,
        step: 2,
        label: 'route cp',
      })
      assert.equal(postCp.status, 200)
      assert.equal(postCp.body.ok, true)
      const cpId = postCp.body.checkpoint.id

      // 2. GET /plugin/fleet/checkpoints
      const listCp = await dispatchJson(router, 'GET', '/plugin/fleet/checkpoints?sessionId=s1&limit=10')
      assert.equal(listCp.status, 200)
      assert.equal(listCp.body.checkpoints.length, 1)
      assert.equal(listCp.body.checkpoints[0].id, cpId)

      // 3. GET /plugin/fleet/checkpoints/:id/diff
      fs.writeFileSync(path.join(repoDir, 'app.js'), 'export const value = 77\n', 'utf8')
      const diffCp = await dispatchJson(router, 'GET', `/plugin/fleet/checkpoints/${encodeURIComponent(cpId)}/diff`)
      assert.equal(diffCp.status, 200)
      assert.equal(diffCp.body.ok, true)
      assert.match(diffCp.body.diff, /\+export const value = 77/)

      // 4. POST /plugin/fleet/checkpoints/:id/restore without confirm -> 400 confirm-required
      const noConfirm = await dispatchJson(router, 'POST', `/plugin/fleet/checkpoints/${encodeURIComponent(cpId)}/restore`, {})
      assert.equal(noConfirm.status, 400)
      assert.equal(noConfirm.body.reason, 'confirm-required')

      // 5. POST /plugin/fleet/checkpoints/:id/restore with confirm: true -> 200 + restores file
      const withConfirm = await dispatchJson(router, 'POST', `/plugin/fleet/checkpoints/${encodeURIComponent(cpId)}/restore`, {
        confirm: true,
        createSafetyBackup: true,
      })
      assert.equal(withConfirm.status, 200)
      assert.equal(withConfirm.body.ok, true)
      assert.equal(fs.readFileSync(path.join(repoDir, 'app.js'), 'utf8'), 'export const value = 1\n')

      // 6. POST /plugin/fleet/trajectories/fork
      const forkRes = await dispatchJson(router, 'POST', '/plugin/fleet/trajectories/fork', {
        sessionId: 's1',
        boundarySeq: 2,
        cwd: repoDir,
        label: 'http fork',
      })
      assert.equal(forkRes.status, 200)
      assert.equal(forkRes.body.ok, true)
      assert.equal(forkRes.body.parentSessionId, 's1')
      assert.ok(forkRes.body.childSessionId)

      // 7. GET & POST /plugin/fleet/trajectories/compare
      const cmpGet = await dispatchJson(router, 'GET', '/plugin/fleet/trajectories/compare?left=s1&right=s2')
      assert.equal(cmpGet.status, 200)
      assert.equal(cmpGet.body.firstDivergenceIndex, 1)
      assert.equal(cmpGet.body.deltas.durationDeltaMs, 800)

      const cmpPost = await dispatchJson(router, 'POST', '/plugin/fleet/trajectories/compare', {
        leftSessionId: 's1',
        rightSessionId: 's2',
      })
      assert.equal(cmpPost.status, 200)
      assert.equal(cmpPost.body.firstDivergenceIndex, 1)

      // Read-only policy blocks writes with 403
      writePolicy = 'read-only'
      const roCp = await dispatchJson(router, 'POST', '/plugin/fleet/checkpoints', { cwd: repoDir })
      assert.equal(roCp.status, 403)
      assert.equal(roCp.body.reason, 'policy-denied')

      const roRestore = await dispatchJson(router, 'POST', `/plugin/fleet/checkpoints/${encodeURIComponent(cpId)}/restore`, { confirm: true })
      assert.equal(roRestore.status, 403)
      assert.equal(roRestore.body.reason, 'policy-denied')

      const roFork = await dispatchJson(router, 'POST', '/plugin/fleet/trajectories/fork', { sessionId: 's1' })
      assert.equal(roFork.status, 403)
      assert.equal(roFork.body.reason, 'policy-denied')

      mod.dispose()
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true })
    }
  })
})

describe('V20 SDK, Transport & FixtureTransport Parity + Repo Hard Rules', () => {
  it('wires all V20 Time-Travel and ACP v2 methods identically across HttpAdapter and FixtureTransport', async () => {
    const fetchLog = []
    const http = new HttpAdapter({
      baseUrl: '/plugin/fleet',
      fetchImpl: async (url, init = {}) => {
        fetchLog.push({
          url,
          method: init.method ?? 'GET',
          body: init.body ? JSON.parse(init.body) : null,
        })
        return { status: 200, json: async () => ({ ok: true }) }
      },
    })
    const fixture = new FixtureTransport({ scenario: 'busy', delta: 0 })

    const httpClient = createFleetApiClient({ adapter: http })
    const fixtureClient = createFleetApiClient({ adapter: fixture })

    assert.equal(LiveTransport, HttpAdapter)
    assert.equal(FixtureAdapter, FixtureTransport)
    assert.deepEqual(Object.keys(httpClient.timetravel).sort(), [...TIMETRAVEL_TRANSPORT_METHODS].sort())
    assert.deepEqual(Object.keys(fixtureClient.timetravel).sort(), [...TIMETRAVEL_TRANSPORT_METHODS].sort())
    assert.deepEqual(Object.keys(createTimeTravelDomain(fixture)).sort(), [...TIMETRAVEL_TRANSPORT_METHODS].sort())
    for (const m of ACP_V2_TRANSPORT_METHODS) {
      assert.equal(typeof httpClient.acp[m], 'function', `httpClient.acp.${m} must exist`)
      assert.equal(typeof fixtureClient.acp[m], 'function', `fixtureClient.acp.${m} must exist`)
    }

    // Exercise HttpAdapter endpoints
    await httpClient.timetravel.listCheckpoints({ sessionId: 'lead-1', limit: 25 })
    await httpClient.timetravel.createCheckpoint({ sessionId: 'lead-1', cwd: '~/demo' })
    await httpClient.timetravel.diffCheckpoint('cp-1', { against: 'cp-2' })
    await httpClient.timetravel.restoreCheckpoint('cp-1', { confirm: true })
    await httpClient.timetravel.forkSessionAtStep({ sessionId: 'lead-1', boundarySeq: 4 })
    await httpClient.timetravel.compareTrajectories('lead-1', 'opencode-1')
    await httpClient.acp.setAcpSessionConfig('acp:opencode-1', { speed: 'fast' })
    await httpClient.acp.respondAcpElicitation('acp:opencode-1', { requestId: 'e1', action: 'accept', content: { backupMode: 'auto' } })
    await httpClient.acp.authenticateAcpSession('acp:opencode-1', { methodId: 'oauth-browser' })

    assert.deepEqual(fetchLog.map((e) => `${e.method} ${e.url}`), [
      'GET /plugin/fleet/checkpoints?sessionId=lead-1&limit=25',
      'POST /plugin/fleet/checkpoints',
      'GET /plugin/fleet/checkpoints/cp-1/diff?against=cp-2',
      'POST /plugin/fleet/checkpoints/cp-1/restore',
      'POST /plugin/fleet/trajectories/fork',
      'GET /plugin/fleet/trajectories/compare?left=lead-1&right=opencode-1',
      'POST /plugin/fleet/acp/sessions/acp%3Aopencode-1/config',
      'POST /plugin/fleet/acp/sessions/acp%3Aopencode-1/elicitation',
      'POST /plugin/fleet/acp/sessions/acp%3Aopencode-1/authenticate',
    ])
    assert.deepEqual(fetchLog[6].body, { speed: 'fast' })

    // Exercise FixtureTransport V20 Time-Travel fixtures
    const listed = await fixtureClient.timetravel.listCheckpoints()
    assert.equal(listed.ok, true)
    assert.ok(listed.checkpoints.length >= 2)

    const created = await fixtureClient.timetravel.createCheckpoint({ sessionId: 'lead-1', label: 'fixture snap' })
    assert.equal(created.ok, true)
    assert.equal(created.checkpoint.label, 'fixture snap')

    const diffed = await fixtureClient.timetravel.diffCheckpoint(created.checkpoint.id)
    assert.equal(diffed.ok, true)
    assert.match(diffed.diff, /diff --git/)

    const deniedRestore = await fixtureClient.timetravel.restoreCheckpoint(created.checkpoint.id, { confirm: false })
    assert.equal(deniedRestore.ok, false)
    assert.equal(deniedRestore.reason, 'confirm-required')

    const okRestore = await fixtureClient.timetravel.restoreCheckpoint(created.checkpoint.id, { confirm: true })
    assert.equal(okRestore.ok, true)
    assert.equal(okRestore.safetyBackup.label, 'pre-restore safety backup')

    const forked = await fixtureClient.timetravel.forkSessionAtStep({ sessionId: 'lead-1', boundarySeq: 5 })
    assert.equal(forked.ok, true)
    assert.equal(forked.parentSessionId, 'lead-1')
    assert.ok(forked.childSessionId.startsWith('fork-'))

    const compared = await fixtureClient.timetravel.compareTrajectories('lead-1', 'opencode-1')
    assert.equal(compared.ok, true)
    assert.ok(Array.isArray(compared.steps) && compared.steps.length >= 3)
    assert.equal(typeof compared.deltas.tokensDelta, 'number')
    assert.equal(typeof compared.deltas.costDeltaUsd, 'number')

    // Exercise FixtureTransport ACP v2 fixtures (plan, availableCommands, speed, pendingElicitation, authMethods)
    const acpList = await fixture.getAcp()
    assert.equal(acpList.ok, true)
    const acpSession = acpList.sessions.find((s) => s.id === 'acp:opencode-1')
    assert.ok(acpSession)
    assert.ok(acpSession.plan.entries.length >= 3)
    assert.ok(acpSession.availableCommands.length >= 3)
    assert.equal(acpSession.runtime.speed, 'standard')
    assert.ok(acpSession.pendingElicitation?.requestId)
    assert.ok(acpSession.authMethods.length >= 2)

    const speedRes = await fixtureClient.acp.setAcpSessionConfig('acp:opencode-1', { speed: 'fast' })
    assert.equal(speedRes.ok, true)
    assert.equal(speedRes.runtime.speed, 'fast')

    const elicitRes = await fixtureClient.acp.respondAcpElicitation('acp:opencode-1', {
      requestId: acpSession.pendingElicitation.requestId,
      action: 'accept',
      content: { backupMode: 'auto' },
    })
    assert.equal(elicitRes.ok, true)
    assert.equal(elicitRes.resolved, true)

    const authRes = await fixtureClient.acp.authenticateAcpSession('acp:opencode-1', { methodId: 'oauth-browser' })
    assert.equal(authRes.ok, true)
    assert.equal(authRes.authenticated, true)

    // Verify repo hard rules across all owned files
    const cpSrc = fs.readFileSync(new URL('../lib/fleet/checkpoint-engine.js', import.meta.url), 'utf8')
    assert.match(cpSrc, /shell:\s*false/, 'checkpoint-engine.js must explicitly pass shell: false')
    assert.equal(/shell:\s*true/.test(cpSrc), false, 'checkpoint-engine.js must NEVER use shell: true')
    assert.equal(/(?<![.\w])exec(?:Sync)?\s*\(/.test(cpSrc), false, 'checkpoint-engine.js must NEVER call child_process exec()')

    for (const rel of [
      'src/sdk/domains/timetravel.js',
      'src/sdk/domains/index.js',
      'src/sdk/fleet-api-client.js',
      'src/sdk/adapters/fixture.js',
      'src/fleet/transport.js',
    ]) {
      const src = fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
      assert.equal(/\bfetch\s*\(/.test(src), false, `${rel} must not contain raw fetch(`)
      assert.equal(/\/plugin\/fleet\//.test(src), false, `${rel} must not contain /plugin/fleet/ literal`)
    }
  })
})
