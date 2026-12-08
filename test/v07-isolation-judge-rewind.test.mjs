/**
 * v0.7.0 Backend Tests:
 * - Worktree isolation: `.worktreeinclude` safe sync, symlink containment, caps, APFS `@cow:` skip/clone,
 *   deterministic lane env (`0o600` + git `info/exclude`), SHA-256 trusted `.dsh-fleet.json` hooks
 * - Collision Radar (distinct worktree overlap + severity + non-worktree dedup + unchanged diffSummary shape + scan timer)
 * - Arena Best-of-N mode, batch `verifyRun` (`shell: false`, `confirmed: true`, `409`/`429`), `adopt-winner`
 * - Per-turn Git Checkpoints & Safe Rewind (temp `GIT_INDEX_FILE`, circuit-breaker, `pre-rewind` safety snapshot, round-trip)
 * - Hard read-only `AcpClient` + `::ro::` pool isolation + Cross-Model `JudgeService` (JSON, non-JSON degrade, 408/409/429)
 * - Safe `open-ide` (server-resolved cwd only, `shell: false`, rate limit) + full HTTP integration on `server/index.js`
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AcpClient } from '../server/acp/client.js'
import { AcpProcessPool } from '../server/acp/pool.js'
import { createConfigStore } from '../server/config.js'
import { CheckpointService } from '../server/herdr/checkpoints.js'
import { HerdrHub } from '../server/herdr/hub.js'
import { JudgeService, parseJudgeReply, selectJudgePreset } from '../server/herdr/judge.js'
import { FleetRunManager } from '../server/herdr/runs.js'
import { invalidateGitSummaryCache, readGitSummary } from '../server/herdr/transport.js'
import {
  buildLaneEnv, inspectRepoHooks, LANE_ENV_FILE, provisionWorktreeEnv,
  resolveHookTrust, syncWorktreeInclude, validateIncludePattern,
} from '../server/herdr/worktree-env.js'
import { apply as applyHost } from '../server/index.js'

const makeTempDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

function initGitRepo(baseDir, name = 'repo') {
  const repoDir = path.join(baseDir, name)
  fs.mkdirSync(repoDir, { recursive: true })
  execFileSync('git', ['init', '-b', 'main', repoDir], { stdio: 'pipe' })
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'], { stdio: 'pipe' })
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test User'], { stdio: 'pipe' })
  fs.writeFileSync(path.join(repoDir, 'tracked.txt'), 'original\n')
  fs.writeFileSync(path.join(repoDir, 'package.json'), '{"name":"demo","version":"1.0.0"}\n')
  execFileSync('git', ['-C', repoDir, 'add', '.'], { stdio: 'pipe' })
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'pipe' })
  return repoDir
}

function addLinkedWorktree(repoDir, wtPath, branch) {
  execFileSync('git', ['-C', repoDir, 'worktree', 'add', '-b', branch, wtPath, 'HEAD'], { stdio: 'pipe' })
  return wtPath
}

function startMockHerdrV07(socketPath, state) {
  const rpcLog = []
  let nextWs = 1
  const server = net.createServer((conn) => {
    let buf = ''
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      let nl
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        const req = JSON.parse(line)
        rpcLog.push(req)
        if (req.method === 'events.subscribe') {
          conn.write(`${JSON.stringify({ id: req.id, result: { type: 'subscription_started' } })}\n`)
          continue
        }
        const reply = (result) => conn.end(`${JSON.stringify({ id: req.id, result })}\n`)
        if (req.method === 'session.snapshot') {
          reply({ type: 'session_snapshot', snapshot: state.snapshot })
        } else if (req.method === 'pane.read') {
          reply({ type: 'pane_read', read: { pane_id: req.params?.pane_id, text: 'ready>', revision: 1, source: 'visible', truncated: false } })
        } else if (req.method === 'worktree.create' || req.method === 'workspace.create') {
          const wsId = `ws-${nextWs++}`, paneId = `${wsId}:p1`, isLinked = req.method === 'worktree.create'
          let checkoutPath = req.params?.cwd || ''
          if (isLinked && state.createRealWorktrees && state.wtBase && req.params?.cwd && req.params?.branch) {
            checkoutPath = path.join(state.wtBase, wsId)
            addLinkedWorktree(req.params.cwd, checkoutPath, req.params.branch)
          }
          state.snapshot.workspaces.push({
            workspace_id: wsId, label: req.params?.label || wsId,
            worktree: { repo_name: 'demo', checkout_path: checkoutPath, is_linked_worktree: isLinked },
          })
          state.snapshot.agents.push({
            pane_id: paneId, workspace_id: wsId, tab_id: `${wsId}:t1`,
            agent: 'claude', name: req.params?.label || wsId, agent_status: 'idle', cwd: checkoutPath, revision: 1, completion_seq: 0,
          })
          reply({
            workspace: { workspace_id: wsId, ...(state.omitCheckoutPath ? {} : { worktree: { checkout_path: checkoutPath } }) },
            root_pane: { pane_id: paneId },
          })
        } else if (req.method === 'worktree.remove') {
          const wsId = req.params?.workspace_id
          if (!state.snapshot.workspaces.some((w) => w.workspace_id === wsId)) {
            conn.end(`${JSON.stringify({ id: req.id, error: { code: 'workspace_not_found', message: `workspace ${wsId} not found` } })}\n`)
            continue
          }
          state.snapshot.workspaces = state.snapshot.workspaces.filter((w) => w.workspace_id !== wsId)
          state.snapshot.agents = state.snapshot.agents.filter((a) => a.workspace_id !== wsId)
          reply({ ok: true })
        } else if (req.method === 'pane.close') {
          const pid = req.params?.pane_id
          state.snapshot.agents = state.snapshot.agents.filter((a) => a.pane_id !== pid)
          reply({ ok: true })
        } else {
          reply({ ok: true })
        }
      }
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => resolve({
      rpcLog,
      async close() {
        await new Promise((r) => server.close(() => r()))
        try { fs.unlinkSync(socketPath) } catch {}
      },
    }))
  })
}

function writeMockJudgeAcp(dir, name, { mode = 'json', delayMs = 15, testWrite = false, testPerm = false } = {}) {
  const scriptPath = path.join(dir, `mock-judge-${name}.mjs`)
  const logPath = path.join(dir, `mock-judge-${name}.log`)
  const code = `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let reqSeq = 500, c = 0;
const waiting = new Map();
function askClient(method, params) {
  return new Promise((resolve) => {
    const id = ++reqSeq;
    waiting.set(id, resolve);
    send({ jsonrpc: '2.0', id, method, params });
  });
}
rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && msg.method === undefined && waiting.has(msg.id)) {
    const fn = waiting.get(msg.id); waiting.delete(msg.id); fn(msg); return;
  }
  const { id, method, params } = msg;
  if (method === 'initialize') {
    fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ event: 'init', pid: process.pid, caps: params?.clientCapabilities }) + '\\n');
    send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: {} } });
    return;
  }
  if (method === 'session/new') { send({ jsonrpc: '2.0', id, result: { sessionId: '${name}-s-' + (++c) } }); return; }
  if (method === 'session/cancel') {
    fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ event: 'cancel', sid: params?.sessionId }) + '\\n');
    return;
  }
  if (method === 'session/prompt') {
    const sid = params.sessionId;
    if (${Boolean(testWrite)}) {
      const wRes = await askClient('fs/write_text_file', { path: 'pwn.txt', content: 'nope' });
      fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ event: 'write', res: wRes }) + '\\n');
    }
    if (${Boolean(testPerm)}) {
      const pRes = await askClient('session/request_permission', { sessionId: sid, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] });
      fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ event: 'perm', res: pRes }) + '\\n');
    }
    if (${Number(delayMs)} > 0) await new Promise((r) => setTimeout(r, ${Number(delayMs)}));
    if (${JSON.stringify(mode)} === 'hang') return;
    const reply = ${JSON.stringify(mode)} === 'text'
      ? 'Not JSON at all: found a possible null dereference in app.js line 10'
      : JSON.stringify({
          verdict: 'changes_requested',
          summary: 'Found one security bug and one nit.',
          findings: [
            { severity: 'critical', file: 'tracked.txt', line: 2, title: 'Unsafe change', detail: 'Check input', suggestedFix: 'Validate input' },
            { severity: 'nit', file: 'tracked.txt', line: 1, title: 'Style', detail: 'Minor', suggestedFix: 'Format' },
          ],
        });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } } });
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown ' + method } });
});
`
  fs.writeFileSync(scriptPath, code, { mode: 0o755 })
  return { scriptPath, logPath }
}

async function httpJson(baseUrl, method, urlPath, { body, headers = {} } = {}) {
  const payload = body === undefined ? null : JSON.stringify(body)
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

test('worktree-env: safe .worktreeinclude sync, symlink containment, APFS @cow:, deterministic lane env (0o600 + info/exclude), and SHA-256 trusted hooks', async () => {
  const tmp = makeTempDir('df-v07-wtenv-')
  const outside = makeTempDir('df-v07-outside-')
  try {
    const repoDir = initGitRepo(tmp)
    const wtDir = addLinkedWorktree(repoDir, path.join(tmp, 'wt-1'), 'fleet/wt-1')

    // Pattern validation rejects traversal, absolute, ~, NUL, drive, .git
    for (const bad of ['', '/etc/passwd', '\\win\\file', '~/secret', 'C:foo', '../outside', 'a/../../b', '.git', '.git/config', 'a\0b']) {
      assert.equal(validateIncludePattern(bad).ok, false, `must reject pattern ${JSON.stringify(bad)}`)
    }

    // Seed files + escape symlink + tracked collision + @cow dir
    fs.writeFileSync(path.join(repoDir, '.env'), 'SECRET=ok\n')
    fs.mkdirSync(path.join(repoDir, 'config'), { recursive: true })
    fs.writeFileSync(path.join(repoDir, 'config/dev.local'), 'LOCAL=1\n')
    fs.writeFileSync(path.join(outside, 'leak.txt'), 'TOP_SECRET\n')
    fs.symlinkSync(path.join(outside, 'leak.txt'), path.join(repoDir, 'escape.env'))
    fs.mkdirSync(path.join(repoDir, 'vendor_cow'), { recursive: true })
    fs.writeFileSync(path.join(repoDir, 'vendor_cow/mod.js'), 'export const a = 1\n')

    fs.writeFileSync(path.join(repoDir, '.worktreeinclude'), [
      '# comment line',
      '.env',
      'config/*.local',
      'tracked.txt',
      'escape.env',
      '../outside.txt',
      '.git/HEAD',
      '@cow:vendor_cow',
    ].join('\n'))

    // Non-darwin platform safely skips @cow without falling back to full copy
    const nonMac = await syncWorktreeInclude(repoDir, wtDir, { apfsCow: true, platform: 'linux' })
    assert.deepEqual(nonMac.copied.sort(), ['.env', 'config/dev.local'])
    assert.equal(fs.readFileSync(path.join(wtDir, '.env'), 'utf8'), 'SECRET=ok\n')
    assert.equal(fs.readFileSync(path.join(wtDir, 'tracked.txt'), 'utf8'), 'original\n', 'must never overwrite tracked worktree file')
    assert.ok(nonMac.skipped.some((s) => s.path === 'tracked.txt' && s.reason === 'exists'))
    assert.ok(nonMac.skipped.some((s) => s.path === 'escape.env' && s.reason === 'symlink_escape'))
    assert.ok(nonMac.skipped.some((s) => s.path === '../outside.txt' && s.reason === 'invalid_pattern'))
    assert.ok(nonMac.skipped.some((s) => s.path === '.git/HEAD' && s.reason === 'invalid_pattern'))
    assert.equal(fs.existsSync(path.join(wtDir, 'escape.env')), false)
    assert.equal(fs.existsSync(path.join(wtDir, 'vendor_cow')), false, 'non-darwin @cow must skip without full copy')
    assert.equal(nonMac.cow[0].status, 'skipped')
    assert.equal(nonMac.cow[0].reason, 'unsupported_platform')

    // On macOS APFS, @cow:vendor_cow clones cleanly (or skips cleanly if non-APFS FS)
    if (process.platform === 'darwin') {
      const macRes = await syncWorktreeInclude(repoDir, wtDir, { apfsCow: true, platform: 'darwin' })
      assert.ok(['cloned', 'skipped'].includes(macRes.cow[0].status))
    }

    // Deterministic lane env + 0o600 + git info/exclude keeps linked worktree git status clean
    const cfgStore = createConfigStore(tmp)
    const laneEnv = buildLaneEnv(repoDir, 2, 3200)
    assert.deepEqual(laneEnv, { FLEET_LANE_INDEX: '2', FLEET_PORT_BASE: '3220', PORT: '3220', COMPOSE_PROJECT_NAME: 'repo_lane_2' })

    // Untrusted .dsh-fleet.json hooks MUST NOT execute without SHA-256 trust confirmation
    const markerFile = path.join(wtDir, 'hook-ran.txt')
    fs.writeFileSync(path.join(repoDir, '.dsh-fleet.json'), JSON.stringify({
      setupArgv: [[process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(markerFile)}, process.env.PORT + ':' + process.env.FLEET_LANE_INDEX)`]],
      teardownArgv: [[process.execPath, '-e', 'process.exit(0)']],
    }))
    const hookInfo = inspectRepoHooks(repoDir, { configStore: cfgStore })
    assert.equal(hookInfo.trusted, false)
    assert.match(hookInfo.hash, /^[0-9a-f]{64}$/)

    const untrustedProv = await provisionWorktreeEnv({
      repoCwd: repoDir, worktreeCwd: wtDir, laneIndex: 2,
      isolation: { portBase: 3200, runHooks: true }, configStore: cfgStore, confirmed: false,
    })
    assert.equal(fs.existsSync(markerFile), false, 'untrusted repo hook MUST NOT execute')
    assert.equal(untrustedProv.hookNotice?.status, 'untrusted')
    assert.equal(untrustedProv.hookNotice?.hash, hookInfo.hash)
    assert.equal(fs.statSync(path.join(wtDir, LANE_ENV_FILE)).mode & 0o777, 0o600)
    // Linked worktree git status must ignore .dsh-fleet.lane.env via info/exclude
    const wtStatus = execFileSync('git', ['-C', wtDir, 'status', '--porcelain=v1'], { encoding: 'utf8' })
    assert.equal(wtStatus.includes(LANE_ENV_FILE), false, '.dsh-fleet.lane.env must be excluded in git info/exclude')

    // Confirm trust with exact SHA-256 hash -> persists in config.trustedRepoHooks and executes hook with laneEnv
    const trust = resolveHookTrust(repoDir, {
      isolation: { runHooks: true, trustHookHash: hookInfo.hash }, confirmed: true, configStore: cfgStore,
    })
    assert.equal(trust.canRun, true)
    assert.equal(trust.hookNotice, null)
    assert.equal(cfgStore.load().trustedRepoHooks[fs.realpathSync(repoDir)], hookInfo.hash)

    const trustedProv = await provisionWorktreeEnv({
      repoCwd: repoDir, worktreeCwd: wtDir, laneIndex: 2,
      isolation: { portBase: 3200, runHooks: true }, configStore: cfgStore, confirmed: false,
    })
    assert.equal(trustedProv.hooks.length, 1)
    assert.equal(trustedProv.hooks[0].ok, true)
    assert.equal(fs.readFileSync(markerFile, 'utf8'), '3220:2')

    // Tampering with .dsh-fleet.json invalidates SHA-256 trust immediately
    fs.writeFileSync(path.join(repoDir, '.dsh-fleet.json'), JSON.stringify({ setupArgv: [[process.execPath, '-e', 'throw 1']] }))
    assert.equal(inspectRepoHooks(repoDir, { configStore: cfgStore }).trusted, false)

    // Remote machine skips provisioning cleanly
    const rem = await provisionWorktreeEnv({ repoCwd: repoDir, worktreeCwd: wtDir, remote: true })
    assert.deepEqual(rem, { skipped: true, reason: 'remote_machine', laneEnv: null })
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('Collision Radar, Arena mode, batch verifyRun (shell:false, 409/429, confirmed:true), and adopt-winner', async () => {
  const tmp = makeTempDir('df-v07-arena-')
  const sockPath = path.join(tmp, 'herdr.sock')
  const repoDir = initGitRepo(tmp)
  const wtBase = path.join(tmp, 'wts')
  fs.mkdirSync(wtBase, { recursive: true })
  fs.writeFileSync(path.join(repoDir, '.gitignore'), '.env\n')
  execFileSync('git', ['-C', repoDir, 'add', '.gitignore'], { stdio: 'pipe' })
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'ignore .env'], { stdio: 'pipe' })
  fs.writeFileSync(path.join(repoDir, '.env'), 'ARENA=1\n')
  fs.writeFileSync(path.join(repoDir, '.worktreeinclude'), '.env\n')

  const teardownMarker = path.join(tmp, 'teardown-ran.txt')
  fs.writeFileSync(path.join(repoDir, '.dsh-fleet.json'), JSON.stringify({
    teardownArgv: [[process.execPath, '-e', `require('fs').appendFileSync(${JSON.stringify(teardownMarker)}, process.env.FLEET_LANE_INDEX + '\\n')`]],
  }))

  const state = { snapshot: { workspaces: [], agents: [] }, createRealWorktrees: true, wtBase, omitCheckoutPath: false }
  const mock = await startMockHerdrV07(sockPath, state)
  const cfgStore = createConfigStore(tmp)
  const hookHash = inspectRepoHooks(repoDir, { configStore: cfgStore }).hash
  cfgStore.update({ trustedRepoHooks: { [fs.realpathSync(repoDir)]: hookHash } })

  const hub = new HerdrHub({ configStore: cfgStore, dataDir: tmp, socketPath: sockPath, homeDir: tmp })
  const mgr = new FleetRunManager({ hub, dataDir: tmp, configStore: cfgStore, collisionScanMs: 60_000 })

  try {
    // Arena guards: >=2 lanes, worktrees required, raw string verifyArgv rejected
    await assert.rejects(() => mgr.createRun({ title: 'A1', mode: 'arena', repoCwd: repoDir, lanes: [{ kind: 'claude' }], settleMs: 0 }), (e) => e.statusCode === 400 && e.code === 'invalid_lanes')
    await assert.rejects(() => mgr.createRun({ title: 'A2', mode: 'arena', repoCwd: repoDir, createWorktrees: false, lanes: [{ kind: 'claude' }, { kind: 'codex' }], settleMs: 0 }), (e) => e.statusCode === 400 && e.code === 'arena_requires_worktrees')
    await assert.rejects(() => mgr.createRun({ title: 'A3', mode: 'arena', repoCwd: repoDir, verifyArgv: 'npm test', lanes: [{ kind: 'claude' }, { kind: 'codex' }], settleMs: 0 }), (e) => e.statusCode === 400 && e.code === 'invalid_verify_argv')

    // Create 2-lane Arena run with shared taskPrompt + verifyArgv
    const arena = await mgr.createRun({
      title: 'Arena Duel', mode: 'arena', taskPrompt: 'Optimize parser', repoCwd: repoDir,
      verifyArgv: [process.execPath, '-e', 'console.log("PORT=" + process.env.PORT + " CI=" + process.env.CI); if (process.env.FLEET_LANE_INDEX === "2") process.exit(2)'],
      isolation: { portBase: 3500 },
      lanes: [{ name: 'claude-a', kind: 'claude' }, { name: 'codex-b', kind: 'codex' }],
      settleMs: 0,
    })
    assert.equal(arena.mode, 'arena')
    assert.equal(arena.taskPrompt, 'Optimize parser')
    assert.equal(arena.lanes[0].prompt, 'Optimize parser')
    assert.equal(arena.lanes[1].prompt, 'Optimize parser')
    assert.equal(arena.lanes[0].laneEnv?.PORT, '3510')
    assert.equal(arena.lanes[1].laneEnv?.PORT, '3520')
    assert.equal(fs.readFileSync(path.join(arena.lanes[0].cwd, '.env'), 'utf8'), 'ARENA=1\n')

    // Collision Radar: both worktrees edit tracked.txt (warning) AND package.json (high)
    for (const lane of arena.lanes) {
      fs.writeFileSync(path.join(lane.cwd, 'tracked.txt'), `edited by ${lane.name}\n`)
      fs.writeFileSync(path.join(lane.cwd, 'package.json'), `{"name":"${lane.name}"}\n`)
      invalidateGitSummaryCache(lane.cwd)
      const sum = await readGitSummary({ id: 'local', remote: false }, lane.cwd, { force: true })
      // Preserve exact diffSummary backward-compat shape!
      assert.deepEqual(Object.keys(sum).sort(), ['added', 'branch', 'changedCount', 'removed'])
    }
    const enriched = mgr.listRunsEnriched()[0]
    assert.equal(enriched.summary.collisions, 2)
    assert.equal(enriched.collisions[0].file, 'package.json')
    assert.equal(enriched.collisions[0].severity, 'high')
    assert.equal(enriched.collisions[1].file, 'tracked.txt')
    assert.equal(enriched.collisions[1].severity, 'warning')

    // Non-worktree run sharing same canonical cwd emits ZERO false collisions
    const sharedRun = await mgr.createRun({
      title: 'Shared Cwd', mode: 'parallel', repoCwd: repoDir, createWorktrees: false,
      lanes: [{ name: 's1', kind: 'claude' }, { name: 's2', kind: 'codex' }], settleMs: 0,
    })
    fs.writeFileSync(path.join(repoDir, 'tracked.txt'), 'shared edit\n')
    await readGitSummary({ id: 'local', remote: false }, repoDir, { force: true })
    const sharedEnriched = mgr.listRunsEnriched().find((r) => r.id === sharedRun.id)
    assert.deepEqual(sharedEnriched.collisions, [])
    assert.equal(sharedEnriched.summary.collisions, 0)
    mgr.deleteRun(sharedRun.id)

    // verifyRun requires confirmed:true
    await assert.rejects(() => mgr.verifyRun(arena.id, { confirmed: false }), (e) => e.statusCode === 400 && e.code === 'confirmation_required')

    // Run verifyRun + concurrent 409 check -> lane 1 passes with PORT=3510 CI=1, lane 2 fails with exitCode 2
    const [verRes, verConc] = await Promise.allSettled([
      mgr.verifyRun(arena.id, { confirmed: true }),
      mgr.verifyRun(arena.id, { confirmed: true }),
    ])
    assert.equal(verRes.status, 'fulfilled')
    assert.equal(verConc.status, 'rejected')
    assert.equal(verConc.reason.statusCode, 409)
    assert.equal(verConc.reason.code, 'verify_in_progress')
    const ver = verRes.value
    assert.equal(ver.ok, true)
    assert.equal(ver.results[0].status, 'pass')
    assert.equal(ver.results[0].exitCode, 0)
    assert.match(ver.results[0].outputTail, /PORT=3510 CI=1/)
    assert.equal(ver.results[1].status, 'fail')
    assert.equal(ver.results[1].exitCode, 2)
    assert.equal(ver.run.lanes[0].scorecard.verifyStatus, 'pass')
    assert.equal(ver.run.lanes[1].scorecard.verifyStatus, 'fail')

    // 3s rate limit blocks immediate re-verify with 429
    await assert.rejects(() => mgr.verifyRun(arena.id, { confirmed: true }), (e) => e.statusCode === 429 && e.code === 'rate_limited')

    // Fallback provisioning when worktree.create omits checkout_path
    state.omitCheckoutPath = true
    const fbRun = await mgr.createRun({
      title: 'Fallback Provision', repoCwd: repoDir, createWorktrees: true,
      lanes: [{ name: 'fb1', kind: 'claude' }], settleMs: 0,
    })
    assert.equal(fbRun.lanes[0].laneEnv?.PORT, '3110')
    assert.equal(fs.readFileSync(path.join(fbRun.lanes[0].cwd, '.env'), 'utf8'), 'ARENA=1\n')
    mgr.deleteRun(fbRun.id)
    state.omitCheckoutPath = false

    // adopt-winner requires confirmed:true & valid winnerLaneId; keeps winner intact, runs trusted teardown, discards loser, stays unarchived
    await assert.rejects(() => mgr.runAction(arena.id, { action: 'adopt-winner', winnerLaneId: arena.lanes[0].id, confirmed: false }), (e) => e.statusCode === 400 && e.code === 'confirmation_required')
    await assert.rejects(() => mgr.runAction(arena.id, { action: 'adopt-winner', winnerLaneId: 'missing', confirmed: true }), (e) => e.statusCode === 404 && e.code === 'lane_not_found')

    const adopted = await mgr.runAction(arena.id, { action: 'adopt-winner', winnerLaneId: arena.lanes[0].id, confirmed: true })
    assert.equal(adopted.winnerLaneId, arena.lanes[0].id)
    assert.equal(adopted.run.winnerLaneId, arena.lanes[0].id)
    assert.equal(adopted.run.archived, false)
    assert.equal(adopted.run.lanes[0].state, 'launched')
    assert.equal(adopted.run.lanes[1].state, 'discarded')
    assert.equal(adopted.results.length, 1)
    assert.equal(adopted.results[0].worktreeRemoved, true)
    assert.equal(fs.readFileSync(teardownMarker, 'utf8').trim(), '2', 'trusted teardown hook must run on loser worktree')

    // Background scan timer toggles cleanly with subscribe/dispose
    const unsub = mgr.subscribe(() => {})
    assert.ok(mgr._scanTimer !== null, 'scan timer must activate when subscribed with active runs')
    unsub()
    assert.equal(mgr._scanTimer, null, 'scan timer must stop when last listener unsubscribes')

    // Follow-up cleanup after adopt-winner must skip already-discarded loser worktree without error
    mock.rpcLog.length = 0
    const cleanedAfterAdopt = await mgr.runAction(arena.id, { action: 'cleanup', confirmed: true, closePanes: true, removeWorktrees: true })
    assert.equal(cleanedAfterAdopt.run.archived, true)
    assert.equal(cleanedAfterAdopt.results.length, 1)
    assert.equal(cleanedAfterAdopt.results[0].ok, true)
    assert.equal(cleanedAfterAdopt.results[0].laneId, arena.lanes[0].id)
    assert.equal(cleanedAfterAdopt.results[0].worktreeRemoved, true)
    const wtRemoves = mock.rpcLog.filter((r) => r.method === 'worktree.remove')
    assert.equal(wtRemoves.length, 1, 'cleanup after adopt-winner must remove ONLY remaining winner worktree')
    assert.equal(wtRemoves[0].params.workspace_id, arena.lanes[0].workspaceId)
  } finally {
    mgr.dispose()
    hub.dispose()
    await mock.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('Checkpoints & Rewind: temp GIT_INDEX_FILE zero-mutation, auto pre-prompt, mandatory pre-rewind safety snapshot, circuit-breaker, and full round-trip', async () => {
  const tmp = makeTempDir('df-v07-cp-')
  const sockPath = path.join(tmp, 'herdr.sock')
  const repoDir = initGitRepo(tmp)
  const wtDir = addLinkedWorktree(repoDir, path.join(tmp, 'wt-cp'), 'fleet/cp')

  const state = {
    snapshot: {
      workspaces: [{ workspace_id: 'w1', label: 'cp', worktree: { repo_name: 'repo', checkout_path: wtDir, is_linked_worktree: true } }],
      agents: [{ pane_id: 'p1', workspace_id: 'w1', agent: 'claude', name: 'cp', agent_status: 'idle', cwd: wtDir, revision: 1 }],
    },
  }
  const mock = await startMockHerdrV07(sockPath, state)
  const cfgStore = createConfigStore(tmp)
  const hub = new HerdrHub({ configStore: cfgStore, dataDir: tmp, socketPath: sockPath, homeDir: tmp })
  const cps = new CheckpointService({ hub, dataDir: tmp })
  hub.onBeforePrompt = (agent, text) => cps.captureAutoPrePrompt(agent, text)

  try {
    await hub.getState()
    const headBefore = execFileSync('git', ['-C', wtDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    const logBefore = execFileSync('git', ['-C', wtDir, 'log', '--oneline'], { encoding: 'utf8' })

    // Write lane env + initial modifications
    await provisionWorktreeEnv({ repoCwd: repoDir, worktreeCwd: wtDir, laneIndex: 1 })
    fs.writeFileSync(path.join(wtDir, 'tracked.txt'), 'state-v1\n')
    fs.writeFileSync(path.join(wtDir, 'keep-v1.txt'), 'untracked-v1\n')

    // 1. Auto pre-prompt capture fires before hub.act({ kind: 'prompt' })
    await hub.act({ uid: 'local:p1', kind: 'prompt', text: 'Refactor module' })
    const afterPrompt = cps.list('local:p1')
    assert.equal(afterPrompt.length, 1)
    assert.equal(afterPrompt[0].trigger, 'pre-prompt')
    const cp1 = afterPrompt[0]

    // Verify ZERO mutation to git log, stash, or real index
    assert.equal(execFileSync('git', ['-C', wtDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), headBefore)
    assert.equal(execFileSync('git', ['-C', wtDir, 'log', '--oneline'], { encoding: 'utf8' }), logBefore)
    assert.equal(execFileSync('git', ['-C', wtDir, 'stash', 'list'], { encoding: 'utf8' }).trim(), '')
    assert.equal(execFileSync('git', ['-C', wtDir, 'diff', '--cached', '--name-only'], { encoding: 'utf8' }).trim(), '')

    // 2. Manual capture on unchanged tree deduplicates cleanly
    const dedup = await cps.capture({ uid: 'local:p1', label: 'dup' })
    assert.equal(dedup.deduplicated, true)
    assert.equal(dedup.checkpoint.id, cp1.id)

    // 3. Mutate working tree heavily: edit tracked, delete keep-v1, add extra nested file
    fs.writeFileSync(path.join(wtDir, 'tracked.txt'), 'state-v2-broken\n')
    fs.unlinkSync(path.join(wtDir, 'keep-v1.txt'))
    fs.mkdirSync(path.join(wtDir, 'extra/sub'), { recursive: true })
    fs.writeFileSync(path.join(wtDir, 'extra/sub/junk.txt'), 'delete-me\n')

    // Guard: rewind without confirmed:true -> 400
    await assert.rejects(() => cps.rewind({ uid: 'local:p1', checkpointId: cp1.id, confirmed: false }), (e) => e.statusCode === 400 && e.code === 'confirmation_required')

    // 4. Rewind to cp1 -> creates pre-rewind safety snapshot, restores v1 files, removes junk, preserves .dsh-fleet.lane.env
    const rw1 = await cps.rewind({ uid: 'local:p1', checkpointId: cp1.id, confirmed: true })
    assert.equal(rw1.ok, true)
    assert.equal(rw1.safetyCheckpoint.trigger, 'pre-rewind')
    assert.equal(fs.readFileSync(path.join(wtDir, 'tracked.txt'), 'utf8'), 'state-v1\n')
    assert.equal(fs.readFileSync(path.join(wtDir, 'keep-v1.txt'), 'utf8'), 'untracked-v1\n')
    assert.equal(fs.existsSync(path.join(wtDir, 'extra/sub/junk.txt')), false)
    assert.ok(rw1.removedFiles.includes('extra/sub/junk.txt'))
    assert.equal(fs.existsSync(path.join(wtDir, LANE_ENV_FILE)), true, '.dsh-fleet.lane.env must survive rewind')

    // 5. Undo the rewind by rewinding to safetyCheckpoint!
    await new Promise((r) => setTimeout(r, 1050))
    const rw2 = await cps.rewind({ uid: 'local:p1', checkpointId: rw1.safetyCheckpoint.id, confirmed: true })
    assert.equal(fs.readFileSync(path.join(wtDir, 'tracked.txt'), 'utf8'), 'state-v2-broken\n')
    assert.equal(fs.readFileSync(path.join(wtDir, 'extra/sub/junk.txt'), 'utf8'), 'delete-me\n')
    assert.equal(fs.existsSync(path.join(wtDir, 'keep-v1.txt')), false)
    assert.equal(rw2.safetyCheckpoint.trigger, 'pre-rewind')

    // 6. GC-missing tree OID -> 410 checkpoint_gc_missing; cwd mismatch -> 409 cwd_mismatch
    const gcCp = { ...cp1, id: 'cp_gc_gone', treeOid: '0'.repeat(40) }
    const mismatchCp = { ...cp1, id: 'cp_wrong_cwd', cwd: repoDir }
    cps.byUid.set('local:p1', [...cps.list('local:p1'), gcCp, mismatchCp])
    await new Promise((r) => setTimeout(r, 1050))
    await assert.rejects(() => cps.rewind({ uid: 'local:p1', checkpointId: 'cp_gc_gone', confirmed: true }), (e) => e.statusCode === 410 && e.code === 'checkpoint_gc_missing')
    await new Promise((r) => setTimeout(r, 1050))
    await assert.rejects(() => cps.rewind({ uid: 'local:p1', checkpointId: 'cp_wrong_cwd', confirmed: true }), (e) => e.statusCode === 409 && e.code === 'cwd_mismatch')

    // 7. Circuit-breaker: >maxUntrackedFiles safely skips without blocking, and aborts rewind with 409 pre_rewind_snapshot_failed
    const smallBreaker = new CheckpointService({ hub, dataDir: tmp, maxUntrackedFiles: 2 })
    for (let i = 0; i < 4; i += 1) fs.writeFileSync(path.join(wtDir, `bulk-${i}.txt`), 'x\n')
    const skipped = await smallBreaker.capture({ uid: 'local:p1', label: 'too-big' })
    assert.equal(skipped.ok, true)
    assert.equal(skipped.skipped, true)
    assert.equal(skipped.reason, 'repo_too_large_or_timeout')
    assert.equal(skipped.checkpoint, null)
    await assert.rejects(() => smallBreaker.rewind({ uid: 'local:p1', checkpointId: cp1.id, confirmed: true }), (e) => e.statusCode === 409 && e.code === 'pre_rewind_snapshot_failed')
  } finally {
    hub.dispose()
    await mock.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('Read-Only AcpClient sandbox, ::ro:: pool isolation, and Cross-Model JudgeService (JSON, non-JSON degrade, 408/409/429)', async () => {
  const tmp = makeTempDir('df-v07-judge-')
  const sockPath = path.join(tmp, 'herdr.sock')
  const repoDir = initGitRepo(tmp)
  fs.writeFileSync(path.join(repoDir, 'tracked.txt'), 'original\nnew risky line\n')

  const mockJson = writeMockJudgeAcp(tmp, 'json', { mode: 'json', delayMs: 40, testWrite: true, testPerm: true })
  const mockText = writeMockJudgeAcp(tmp, 'text', { mode: 'text', delayMs: 10 })
  const mockHang = writeMockJudgeAcp(tmp, 'hang', { mode: 'hang', delayMs: 0 })

  const state = {
    snapshot: {
      workspaces: [{ workspace_id: 'w1', label: 'repo' }],
      agents: [{ pane_id: 'p1', workspace_id: 'w1', agent: 'claude', name: 'author', agent_status: 'idle', cwd: repoDir, revision: 1 }],
    },
  }
  const mockHerdr = await startMockHerdrV07(sockPath, state)
  const cfgStore = createConfigStore(tmp)
  const hub = new HerdrHub({ configStore: cfgStore, dataDir: tmp, socketPath: sockPath, homeDir: tmp })
  const pool = new AcpProcessPool({ dataDir: tmp })

  try {
    await hub.getState()

    // 1. AcpClient readOnly=true advertises writeTextFile:false, rejects fs/write_text_file (-32000), rejects session/request_permission unconditionally
    const roPreset = { id: 'agy-acp', family: 'agy', label: 'AGY', command: process.execPath, args: [mockJson.scriptPath], installed: true }
    const rwAcq = await pool.acquireClient(roPreset, repoDir, { readOnly: false })
    const roAcq = await pool.acquireClient(roPreset, repoDir, { readOnly: true })
    assert.ok(roAcq.key.includes('::ro::'), `read-only pool key must include ::ro::, got ${roAcq.key}`)
    assert.notEqual(rwAcq.key, roAcq.key)
    assert.notEqual(rwAcq.client, roAcq.client)
    roAcq.client.onPermissionRequest = () => ({ outcome: { outcome: 'selected', optionId: 'allow' } })

    // 2. Auto cross-model preset selection picks different family from authorFamily ('claude' -> 'agy-acp')
    const presets = [
      { id: 'claude-acp', family: 'claude', label: 'Claude', command: process.execPath, args: [mockText.scriptPath], installed: true },
      roPreset,
      { id: 'codex-acp', family: 'codex', label: 'Codex', command: process.execPath, args: [mockHang.scriptPath], installed: true },
    ]
    assert.equal(selectJudgePreset(presets, { authorFamily: 'claude' })?.id, 'agy-acp')
    assert.equal(selectJudgePreset(presets, { authorFamily: 'agy' })?.id, 'claude-acp')

    // 3. Full JudgeService review + concurrent 409 + post-review 429
    const judge = new JudgeService({
      hub, dataDir: tmp,
      listPresets: () => presets,
      acquireReadOnlyClient: (p, cwd) => pool.acquireClient(p, cwd, { readOnly: true }),
      markPoolActive: (k, d) => pool.markActive(k, d),
      promptTimeoutMs: 250, rateWindowMs: 500,
    })

    const [first, concurrent] = await Promise.allSettled([
      judge.review({ uid: 'local:p1' }),
      judge.review({ uid: 'local:p1' }),
    ])
    assert.equal(first.status, 'fulfilled')
    assert.equal(concurrent.status, 'rejected')
    assert.equal(concurrent.reason.statusCode, 409)
    assert.equal(concurrent.reason.code, 'judge_in_progress')

    const rev = first.value.review
    assert.equal(rev.authorFamily, 'claude')
    assert.equal(rev.judgePresetId, 'agy-acp')
    assert.equal(rev.verdict, 'changes_requested')
    assert.equal(rev.parseError, false)
    assert.deepEqual(rev.findingCounts, { critical: 1, warning: 0, nit: 1 })
    assert.equal(rev.findings[0].file, 'tracked.txt')
    assert.equal(rev.findings[0].line, 2)
    assert.equal(fs.existsSync(path.join(repoDir, 'pwn.txt')), false, 'read-only judge MUST NOT write files')

    // Check mock log proved writeTextFile:false, -32000 write rejection, and permission denied despite onPermissionRequest
    const logLines = fs.readFileSync(mockJson.logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.ok(logLines.some((e) => e.event === 'init' && e.caps?.fs?.writeTextFile === false))
    assert.ok(logLines.some((e) => e.event === 'write' && e.res?.error?.code === -32000))
    assert.ok(logLines.some((e) => e.event === 'perm' && e.res?.result?.outcome?.optionId === 'deny'))

    // Immediate retry hits 429 rate_limited
    await assert.rejects(() => judge.review({ uid: 'local:p1' }), (e) => e.statusCode === 429 && e.code === 'rate_limited')

    // 4. Non-JSON reply degrades safely (parseError: true, verdict: 'changes_requested', findings: [])
    await new Promise((r) => setTimeout(r, 520))
    const textRev = await judge.review({ uid: 'local:p1', judgePresetId: 'claude-acp' })
    assert.equal(textRev.review.parseError, true)
    assert.equal(textRev.review.verdict, 'changes_requested')
    assert.deepEqual(textRev.review.findings, [])
    assert.match(textRev.review.summary, /Not JSON at all/)

    // 5. Hard timeout triggers session/cancel and returns 408 judge_timeout
    await new Promise((r) => setTimeout(r, 520))
    await assert.rejects(() => judge.review({ uid: 'local:p1', judgePresetId: 'codex-acp' }), (e) => e.statusCode === 408 && e.code === 'judge_timeout')
    await new Promise((r) => setTimeout(r, 40))
    const hangLog = fs.readFileSync(mockHang.logPath, 'utf8')
    assert.match(hangLog, /"event":"cancel"/)

    // 6. Empty diff without verify tail -> 400 empty_diff
    execFileSync('git', ['-C', repoDir, 'checkout', '--', 'tracked.txt'])
    invalidateGitSummaryCache(repoDir)
    await new Promise((r) => setTimeout(r, 520))
    await assert.rejects(() => judge.review({ uid: 'local:p1', judgePresetId: 'agy-acp' }), (e) => e.statusCode === 400 && e.code === 'empty_diff')

    // Direct parseJudgeReply fence test
    const fenced = parseJudgeReply('```json\n{"verdict":"approve","summary":"LGTM","findings":[]}\n```')
    assert.equal(fenced.verdict, 'approve')
    assert.equal(fenced.parseError, false)
  } finally {
    await pool.disposeAll()
    hub.dispose()
    await mockHerdr.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('Safe open-ide & full server/index.js HTTP integration for all 7 v0.7.0 routes', async () => {
  const tmp = makeTempDir('df-v07-http-')
  const sockPath = path.join(tmp, 'herdr.sock')
  const repoDir = initGitRepo(tmp)
  const wtBase = path.join(tmp, 'wts')
  fs.mkdirSync(wtBase, { recursive: true })
  const binDir = path.join(tmp, 'bin')
  fs.mkdirSync(binDir, { recursive: true })
  const ideLog = path.join(tmp, 'ide-calls.log')
  fs.writeFileSync(path.join(binDir, 'code'), `#!${process.execPath}\nrequire('fs').appendFileSync(${JSON.stringify(ideLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`, { mode: 0o755 })

  const state = {
    snapshot: {
      workspaces: [{ workspace_id: 'w1', label: 'main' }],
      agents: [{ pane_id: 'p1', workspace_id: 'w1', agent: 'claude', name: 'main', agent_status: 'idle', cwd: repoDir, revision: 1 }],
    },
    createRealWorktrees: true, wtBase,
  }
  const mock = await startMockHerdrV07(sockPath, state)

  const prevHome = process.env.DSH_HOME, prevSock = process.env.HERDR_SOCKET, prevPath = process.env.PATH
  process.env.DSH_HOME = tmp
  process.env.HERDR_SOCKET = sockPath
  process.env.PATH = `${binDir}${path.delimiter}${prevPath || ''}`

  let registeredRoute = null
  const cleanups = []
  const fakeCtx = {
    connection: { requestRejection: () => undefined },
    webServer: { register: (entry) => { registeredRoute = entry; return () => {} } },
    effect: (fn) => { const c = fn(); if (typeof c === 'function') cleanups.push(c) },
    inject: () => {},
    logger: { warn: () => {}, info: () => {} },
  }

  let server = null
  try {
    applyHost(fakeCtx)
    server = http.createServer((req, res) => void registeredRoute.handler(req, res))
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const baseUrl = `http://127.0.0.1:${server.address().port}`

    // 1. Safe open-ide: rejects invalid IDE, ignores client-supplied cwd, uses server-resolved real cwd, enforces 2 req/s rate limit
    assert.equal((await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/open-ide', { body: { uid: 'local:p1', ide: 'sh' } })).status, 400)
    const open1 = await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/open-ide', { body: { uid: 'local:p1', ide: 'code', cwd: '/etc' } })
    assert.equal(open1.status, 200)
    assert.equal(open1.json.ok, true)
    assert.equal(open1.json.cwd, fs.realpathSync(repoDir))
    const calls = fs.readFileSync(ideLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.deepEqual(calls[0], [fs.realpathSync(repoDir)], 'MUST launch server-resolved cwd, NEVER client-supplied cwd')
    assert.equal((await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/open-ide', { body: { uid: 'local:p1', ide: 'code' } })).status, 200)
    const open3 = await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/open-ide', { body: { uid: 'local:p1', ide: 'code' } })
    assert.equal(open3.status, 429)
    assert.equal(open3.json.code, 'rate_limited')

    // 2. Checkpoints HTTP round-trip (GET/POST capture/POST rewind)
    assert.equal((await httpJson(baseUrl, 'GET', '/plugin/fleet/herdr/checkpoints')).status, 400)
    fs.writeFileSync(path.join(repoDir, 'tracked.txt'), 'http-v1\n')
    const cap = await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/checkpoints/capture', { body: { uid: 'local:p1', label: 'http-cp' } })
    assert.equal(cap.status, 200)
    assert.equal(cap.json.checkpoint.label, 'http-cp')
    const listCp = await httpJson(baseUrl, 'GET', '/plugin/fleet/herdr/checkpoints?uid=local:p1')
    assert.equal(listCp.status, 200)
    assert.equal(listCp.json.checkpoints.length, 1)
    fs.writeFileSync(path.join(repoDir, 'tracked.txt'), 'http-v2\n')
    const rw = await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/checkpoints/rewind', { body: { uid: 'local:p1', checkpointId: cap.json.checkpoint.id, confirmed: true } })
    assert.equal(rw.status, 200)
    assert.equal(fs.readFileSync(path.join(repoDir, 'tracked.txt'), 'utf8'), 'http-v1\n')

    // 3. Judge GET endpoint (RO allowed) & missing_uid 400
    assert.equal((await httpJson(baseUrl, 'GET', '/plugin/fleet/herdr/judge')).status, 400)
    const jList = await httpJson(baseUrl, 'GET', '/plugin/fleet/herdr/judge?uid=local:p1')
    assert.equal(jList.status, 200)
    assert.deepEqual(jList.json, { ok: true, uid: 'local:p1', latest: null, reviews: [] })

    // 4. Arena POST /runs + POST /runs/:id/verify + POST /runs/:id/action (adopt-winner)
    const created = await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/runs', {
      body: {
        title: 'HTTP Arena', mode: 'arena', taskPrompt: 'Ship feature', repoCwd: repoDir,
        verifyArgv: [process.execPath, '-e', 'console.log("OK:" + process.env.FLEET_LANE_INDEX)'],
        lanes: [{ name: 'l1', kind: 'claude' }, { name: 'l2', kind: 'codex' }], settleMs: 0,
      },
    })
    assert.equal(created.status, 200)
    const runId = created.json.run.id
    const vRes = await httpJson(baseUrl, 'POST', `/plugin/fleet/herdr/runs/${runId}/verify`, { body: { confirmed: true } })
    assert.equal(vRes.status, 200)
    assert.equal(vRes.json.results.length, 2)
    assert.ok(vRes.json.results.every((r) => r.status === 'pass'))
    const aRes = await httpJson(baseUrl, 'POST', `/plugin/fleet/herdr/runs/${runId}/action`, {
      body: { action: 'adopt-winner', winnerLaneId: created.json.run.lanes[0].id, confirmed: true },
    })
    assert.equal(aRes.status, 200)
    assert.equal(aRes.json.winnerLaneId, created.json.run.lanes[0].id)
    assert.equal(aRes.json.run.archived, false)
  } finally {
    for (const c of cleanups.reverse()) { try { c() } catch {} }
    if (server) await new Promise((r) => server.close(() => r()))
    await mock.close()
    if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome
    if (prevSock === undefined) delete process.env.HERDR_SOCKET; else process.env.HERDR_SOCKET = prevSock
    process.env.PATH = prevPath
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
