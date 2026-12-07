/**
 * v0.5.0 Backend Tests:
 * - FleetRunManager parallel multi-lane orchestration, partial receipts, atomic persistence & fail-closed recovery
 * - Enriched run aggregation (running/needsYou/done/idle/offline/diffSummary/pr/approval/options)
 * - broadcast, interrupt, archive/unarchive, cleanup (confirmed:true + linked-worktree-only guard), deleteRun, writePolicy 403
 * - One-click git push, create-pr, commit-push-pr, readPrStatus (30s cache, missing gh graceful null, zero shell injection)
 * - End-to-end server/index.js /plugin/fleet/herdr/runs* REST + single multiplexed SSE herdr:runs + telemetry.herdr.activeRuns
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createConfigStore } from '../server/config.js'
import { HerdrHub } from '../server/herdr/hub.js'
import { FleetRunManager } from '../server/herdr/runs.js'
import {
  executeGitAction,
  invalidateGitSummaryCache,
  invalidatePrStatusCache,
  readGitDiff,
  readGitSummary,
  readPrStatus,
  removeWorktree,
} from '../server/herdr/transport.js'
import { apply as applyHost } from '../server/index.js'

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function startMockHerdrRunServer(socketPath, state) {
  const rpcLog = []
  const subscribers = new Set()
  let nextWs = 10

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
          subscribers.add(conn)
          conn.on('close', () => subscribers.delete(conn))
          conn.write(`${JSON.stringify({ id: req.id, result: { type: 'subscription_started' } })}\n`)
          continue
        }
        const reply = (result) => conn.end(`${JSON.stringify({ id: req.id, result })}\n`)
        const fail = (code, message) => conn.end(`${JSON.stringify({ id: req.id, error: { code, message } })}\n`)

        if (req.method === 'session.snapshot') {
          reply({ type: 'session_snapshot', snapshot: state.snapshot })
        } else if (req.method === 'pane.read') {
          const paneId = req.params?.pane_id
          const ag = state.snapshot.agents.find((a) => a.pane_id === paneId)
          const text = state.screens?.[paneId] ?? state.screen ?? 'ready>'
          reply({ type: 'pane_read', read: { pane_id: paneId, text, revision: ag?.revision ?? 1, source: 'visible', truncated: false } })
        } else if (req.method === 'worktree.create' || req.method === 'workspace.create') {
          const label = String(req.params?.label || '')
          if (state.failCreateLabels?.has(label)) {
            fail('create_failed', `cannot create lane ${label}`)
            continue
          }
          const wsId = `ws-${nextWs++}`
          const paneId = `${wsId}:p1`
          const isLinked = req.method === 'worktree.create'
          const checkoutPath = isLinked ? path.join(state.wtRoot || '/tmp', wsId) : (req.params?.cwd || '')
          if (state.autoTrackCreated) {
            state.snapshot.workspaces.push({
              workspace_id: wsId,
              label: label || wsId,
              worktree: { repo_name: 'demo', checkout_path: checkoutPath, is_linked_worktree: isLinked },
            })
            state.snapshot.agents.push({
              pane_id: paneId,
              workspace_id: wsId,
              tab_id: `${wsId}:t1`,
              agent: state.pendingKind || 'claude',
              name: label || wsId,
              agent_status: 'working',
              cwd: checkoutPath,
              revision: 1,
              completion_seq: 0,
            })
          }
          reply({ workspace: { workspace_id: wsId }, root_pane: { pane_id: paneId } })
        } else if (req.method === 'agent.start') {
          const name = String(req.params?.name || '')
          if (state.failStartNames?.has(name)) {
            fail('start_failed', `agent CLI missing for ${name}`)
            continue
          }
          reply({ ok: true })
        } else if (req.method === 'pane.close') {
          const pid = req.params?.pane_id
          const closedAg = state.snapshot.agents.find((a) => a.pane_id === pid) || (state.snapshot.panes || []).find((p) => p.pane_id === pid)
          state.snapshot.agents = state.snapshot.agents.filter((a) => a.pane_id !== pid)
          if (Array.isArray(state.snapshot.panes)) state.snapshot.panes = state.snapshot.panes.filter((p) => p.pane_id !== pid)
          if (closedAg?.workspace_id) {
            const hasMore = state.snapshot.agents.some((a) => a.workspace_id === closedAg.workspace_id)
              || (state.snapshot.panes || []).some((p) => p.workspace_id === closedAg.workspace_id)
            if (!hasMore) state.snapshot.workspaces = state.snapshot.workspaces.filter((w) => w.workspace_id !== closedAg.workspace_id)
          }
          reply({ ok: true })
        } else if (req.method === 'worktree.remove') {
          const wsId = req.params?.workspace_id
          if (!state.snapshot.workspaces.some((w) => w.workspace_id === wsId)) {
            fail('workspace_not_found', `workspace ${wsId} already closed`)
            continue
          }
          state.snapshot.workspaces = state.snapshot.workspaces.filter((w) => w.workspace_id !== wsId)
          state.snapshot.agents = state.snapshot.agents.filter((a) => a.workspace_id !== wsId)
          if (Array.isArray(state.snapshot.panes)) state.snapshot.panes = state.snapshot.panes.filter((p) => p.workspace_id !== wsId)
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
      pushEvent(ev) {
        const line = `${JSON.stringify(ev)}\n`
        for (const c of subscribers) { try { c.write(line) } catch {} }
      },
      async close() {
        for (const c of subscribers) { try { c.destroy() } catch {} }
        await new Promise((r) => server.close(() => r()))
        try { fs.unlinkSync(socketPath) } catch {}
      },
    }))
  })
}

function initGitRepoWithBareOrigin(baseDir, branch = 'main') {
  const bareDir = path.join(baseDir, 'origin.git')
  const repoDir = path.join(baseDir, 'repo')
  const opts = { stdio: 'pipe' }
  fs.mkdirSync(bareDir, { recursive: true })
  fs.mkdirSync(repoDir, { recursive: true })
  execFileSync('git', ['init', '--bare', bareDir], opts)
  execFileSync('git', ['init', '-b', branch, repoDir], opts)
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'], opts)
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test User'], opts)
  execFileSync('git', ['-C', repoDir, 'remote', 'add', 'origin', bareDir], opts)
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello\n')
  execFileSync('git', ['-C', repoDir, 'add', 'README.md'], opts)
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'chore: initial commit'], opts)
  execFileSync('git', ['-C', repoDir, 'push', '-u', 'origin', branch], opts)
  return { bareDir, repoDir }
}

function writeMockGh(binDir, stateFile, logFile) {
  fs.mkdirSync(binDir, { recursive: true })
  const ghPath = path.join(binDir, 'gh')
  const script = `#!${process.execPath}
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const statePath = ${JSON.stringify(stateFile)}
const logPath = ${JSON.stringify(logFile)}
const args = process.argv.slice(2)
const log = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : []
log.push({ cwd: process.cwd(), args })
fs.writeFileSync(logPath, JSON.stringify(log, null, 2))
const db = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : { nextNum: 42, prs: {} }
const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim()
if (args[0] === 'pr' && args[1] === 'view') {
  const pr = db.prs[branch]
  if (!pr) { process.stderr.write('no pull requests found for branch ' + branch + '\\n'); process.exit(1) }
  process.stdout.write(JSON.stringify(pr) + '\\n')
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'create') {
  const getFlag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : '' }
  const title = getFlag('--title')
  const isDraft = args.includes('--draft')
  const num = db.nextNum++
  const url = 'https://github.com/demo/repo/pull/' + num
  db.prs[branch] = { number: num, url, state: isDraft ? 'DRAFT' : 'OPEN', title, isDraft }
  fs.writeFileSync(statePath, JSON.stringify(db, null, 2))
  process.stdout.write(url + '\\n')
  process.exit(0)
}
process.stderr.write('unsupported gh command\\n')
process.exit(1)
`
  fs.writeFileSync(ghPath, script, { mode: 0o755 })
  return ghPath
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
      resolve({ statusCode: res.statusCode })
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
          const i = waiters.indexOf(entry)
          if (i >= 0) waiters.splice(i, 1)
          reject(new Error(`SSE timeout (seen: ${events.map((e) => e.event).join(', ')})`))
        }, timeoutMs)
        const entry = { pred, resolve, timer }
        waiters.push(entry)
      })
    },
    close() { req.destroy() },
  }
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

test('FleetRunManager: parallel launch, partial receipts, atomic persistence, enriched aggregation, broadcast/interrupt, cleanup guard, and writePolicy 403', async () => {
  const tmp = makeTempDir('df-v05-runs-')
  const sockPath = path.join(tmp, 'herdr.sock')
  const { repoDir } = initGitRepoWithBareOrigin(tmp)
  const wtDir = path.join(tmp, 'wt-lane1')
  execFileSync('git', ['-C', repoDir, 'worktree', 'add', '-b', 'fleet/sprint-backend', wtDir, 'HEAD'])
  fs.writeFileSync(path.join(wtDir, 'feature.js'), 'export const x = 1\nexport const y = 2\n')

  const state = {
    snapshot: { workspaces: [], agents: [] },
    screens: {},
    failCreateLabels: new Set(['broken-lane']),
    failStartNames: new Set(['partial-lane']),
    autoTrackCreated: false,
    wtRoot: tmp,
  }
  const mock = await startMockHerdrRunServer(sockPath, state)
  const cfgStore = createConfigStore(tmp)
  const hub = new HerdrHub({ configStore: cfgStore, dataDir: tmp, socketPath: sockPath, homeDir: tmp })
  const mgr = new FleetRunManager({ hub, dataDir: tmp })

  try {
    // 1. writePolicy: read-only blocks createRun with 403
    cfgStore.update({ writePolicy: 'read-only' })
    await assert.rejects(
      () => mgr.createRun({ title: 'Blocked', repoCwd: repoDir, lanes: [{ name: 'a', kind: 'claude' }], settleMs: 0 }),
      (e) => e.statusCode === 403 && e.code === 'read_only_policy',
    )
    cfgStore.update({ writePolicy: 'dsh-only' })

    // 2. Validation guards (empty title, lane bounds, invalid kind, missing repoCwd when createWorktrees)
    await assert.rejects(() => mgr.createRun({ title: '   ', repoCwd: repoDir, lanes: [{ kind: 'agy' }] }), (e) => e.statusCode === 400)
    await assert.rejects(() => mgr.createRun({ title: 'Empty', repoCwd: repoDir, lanes: [] }), (e) => e.statusCode === 400)
    await assert.rejects(() => mgr.createRun({ title: 'TooMany', repoCwd: repoDir, lanes: Array(7).fill({ kind: 'agy' }) }), (e) => e.statusCode === 400)
    await assert.rejects(() => mgr.createRun({ title: 'BadKind', repoCwd: repoDir, lanes: [{ kind: 'invalid' }] }), (e) => e.statusCode === 400)
    await assert.rejects(() => mgr.createRun({ title: 'NoCwd', createWorktrees: true, lanes: [{ kind: 'agy' }] }), (e) => e.statusCode === 400)

    // 3. Parallel 3-lane launch with 1 launched, 1 partial (agent.start failed), 1 failed (worktree.create failed)
    const runEvents = []
    const unsub = mgr.subscribe((ev) => runEvents.push(ev))
    const run = await mgr.createRun({
      title: 'Sprint v05',
      repoCwd: repoDir,
      baseRef: 'main',
      createWorktrees: true,
      origin: 'dsh',
      settleMs: 0,
      lanes: [
        { name: 'backend', kind: 'claude', prompt: 'Implement API' },
        { name: 'partial-lane', kind: 'codex', prompt: 'Implement UI' },
        { name: 'broken-lane', kind: 'agy', prompt: 'Run audit' },
      ],
    })
    assert.ok(run.id.startsWith('run_'))
    assert.equal(run.lanes.length, 3)
    assert.equal(run.lanes[0].state, 'launched')
    assert.equal(run.lanes[0].branch, 'fleet/sprint-v05-backend')
    assert.ok(run.lanes[0].uid?.startsWith('local:'))
    assert.equal(run.lanes[1].state, 'partial')
    assert.ok(run.lanes[1].uid?.startsWith('local:'), 'partial lane must preserve pane uid')
    assert.match(run.lanes[1].error, /cli missing/i)
    assert.equal(run.lanes[2].state, 'failed')
    assert.equal(run.lanes[2].uid, null)
    assert.match(run.lanes[2].error, /cannot create lane/i)
    assert.ok(runEvents.length >= 1, 'createRun must notify run subscribers')
    assert.equal(mgr.getActiveRunCount(), 1)

    // Verify atomic persistence across fresh FleetRunManager reload
    const reloaded = new FleetRunManager({ hub, dataDir: tmp })
    assert.equal(reloaded.runs.length, 1)
    assert.equal(reloaded.runs[0].id, run.id)

    // 4. Enriched aggregation: populate Herdr state with 1 running (wtDir), 1 needs-you (with approval prompt on main repo!), 1 offline
    const lane0 = run.lanes[0]
    const lane1 = run.lanes[1]
    state.snapshot = {
      workspaces: [
        { workspace_id: lane0.workspaceId, label: 'backend', worktree: { repo_name: 'repo', checkout_path: wtDir, is_linked_worktree: true } },
        { workspace_id: lane1.workspaceId, label: 'partial-lane', worktree: { repo_name: 'repo', checkout_path: repoDir, is_linked_worktree: false } },
      ],
      agents: [
        { pane_id: lane0.paneId, workspace_id: lane0.workspaceId, agent: 'claude', name: 'backend', agent_status: 'working', cwd: wtDir, revision: 2, completion_seq: 0 },
        { pane_id: lane1.paneId, workspace_id: lane1.workspaceId, agent: 'codex', name: 'partial-lane', agent_status: 'waiting_input', cwd: repoDir, revision: 3, completion_seq: 0 },
      ],
    }
    state.screens[lane1.paneId] = 'Allow running tests?\n1. Allow once\n2. Deny\n'
    await hub.getState()
    await readGitSummary({ id: 'local', remote: false }, wtDir, { force: true })
    await hub.readViewportFrame(lane1.uid)

    const enriched = mgr.listRunsEnriched(hub._statePayload())[0]
    assert.equal(enriched.summary.total, 3)
    assert.equal(enriched.summary.running, 1)
    assert.equal(enriched.summary.needsYou, 1)
    assert.equal(enriched.summary.offline, 1)
    assert.equal(enriched.summary.done, 0)
    assert.equal(enriched.summary.changedFiles, 1)
    assert.equal(enriched.lanes[0].attention, 'running')
    assert.equal(enriched.lanes[0].diffSummary?.changedCount, 1)
    assert.equal(enriched.lanes[1].attention, 'needs-you')
    assert.equal(enriched.lanes[1].approval?.kind, 'numbered')
    assert.equal(enriched.lanes[1].options.length, 2)
    assert.equal(enriched.lanes[2].attention, 'offline')

    // Mark lane0 completed -> summary.done increments
    state.snapshot.agents[0].agent_status = 'idle'
    state.snapshot.agents[0].completion_seq = 1
    await hub.getState()
    assert.equal(mgr.listRunsEnriched(hub._statePayload())[0].summary.done, 1)
    // Restore lane0 to working for interrupt test
    state.snapshot.agents[0].agent_status = 'working'
    state.snapshot.agents[0].completion_seq = 0
    await hub.getState()

    // 5. broadcast sends agent.prompt to agent lanes & pane.send_input to shell lanes; interrupt sends ctrl+c ONLY to running lanes
    mock.rpcLog.length = 0
    const bc = await mgr.runAction(run.id, { action: 'broadcast', text: 'Check lint now', origin: 'dsh' })
    assert.equal(bc.results.length, 2)
    assert.ok(bc.results.every((r) => r.ok === true))
    assert.equal(mock.rpcLog.filter((r) => r.method === 'agent.prompt' && r.params.text === 'Check lint now').length, 2)

    // Verify shell lane (isShell: true in snapshot.panes) broadcasts via pane.send_input instead of agent.prompt
    const savedAgent1 = state.snapshot.agents.pop()
    state.snapshot.panes = [{ pane_id: savedAgent1.pane_id, workspace_id: savedAgent1.workspace_id, label: 'shell-lane', cwd: repoDir, revision: 4 }]
    await hub.getState()
    mock.rpcLog.length = 0
    const bcShell = await mgr.runAction(run.id, { action: 'broadcast', text: 'echo hi', origin: 'dsh' })
    assert.equal(bcShell.results.length, 2)
    assert.ok(bcShell.results.every((r) => r.ok === true))
    assert.equal(mock.rpcLog.filter((r) => r.method === 'agent.prompt' && r.params.target === lane0.paneId).length, 1)
    assert.equal(mock.rpcLog.filter((r) => r.method === 'pane.send_input' && r.params.pane_id === lane1.paneId && r.params.text === 'echo hi' && r.params.keys?.[0] === 'enter').length, 1)
    delete state.snapshot.panes
    state.snapshot.agents.push(savedAgent1)
    await hub.getState()

    mock.rpcLog.length = 0
    const intr = await mgr.runAction(run.id, { action: 'interrupt', origin: 'dsh' })
    assert.equal(intr.results.length, 1, 'interrupt must target only running lanes')
    assert.equal(intr.results[0].uid, lane0.uid)
    assert.equal(mock.rpcLog.filter((r) => r.method === 'pane.send_keys' && r.params.keys?.[0] === 'ctrl+c').length, 1)

    // 6. archive & unarchive
    const arch = await mgr.runAction(run.id, { action: 'archive' })
    assert.equal(arch.run.archived, true)
    assert.equal(mgr.getActiveRunCount(), 0)
    const unarch = await mgr.runAction(run.id, { action: 'unarchive' })
    assert.equal(unarch.run.archived, false)
    assert.equal(mgr.getActiveRunCount(), 1)

    // 7. read-only blocks broadcast/interrupt/cleanup with 403
    cfgStore.update({ writePolicy: 'read-only' })
    await assert.rejects(() => mgr.runAction(run.id, { action: 'broadcast', text: 'no' }), (e) => e.statusCode === 403)
    await assert.rejects(() => mgr.runAction(run.id, { action: 'interrupt' }), (e) => e.statusCode === 403)
    await assert.rejects(() => mgr.runAction(run.id, { action: 'cleanup', confirmed: true }), (e) => e.statusCode === 403)
    cfgStore.update({ writePolicy: 'dsh-only' })

    // 8. cleanup requires confirmed:true; when confirmed + removeWorktrees:true, removes ONLY linked worktree, NEVER main repo!
    await assert.rejects(
      () => mgr.runAction(run.id, { action: 'cleanup', confirmed: false }),
      (e) => e.statusCode === 400 && e.code === 'confirmation_required',
    )
    // Direct transport guard: removeWorktree rejects main repo directory (.git is a directory)
    await assert.rejects(
      () => removeWorktree({ id: 'local', remote: false, socketPath: sockPath }, { workspaceId: lane1.workspaceId, path: repoDir }),
      (e) => e.statusCode === 400 && e.code === 'main_repo_protected',
    )

    mock.rpcLog.length = 0
    const cleaned = await mgr.runAction(run.id, { action: 'cleanup', confirmed: true, closePanes: true, removeWorktrees: true })
    assert.equal(cleaned.run.archived, true)
    assert.equal(mgr.getActiveRunCount(), 0)
    assert.ok(cleaned.results.every((r) => r.ok === true), `cleanup results must all succeed: ${JSON.stringify(cleaned.results)}`)
    assert.equal(cleaned.results[0].worktreeRemoved, true)
    assert.equal(cleaned.results[0].closed, true)
    assert.equal(cleaned.results[1].worktreeRemoved, false)
    assert.equal(cleaned.results[1].closed, true)
    const wtRemoves = mock.rpcLog.filter((r) => r.method === 'worktree.remove')
    const paneCloses = mock.rpcLog.filter((r) => r.method === 'pane.close')
    assert.equal(wtRemoves.length, 1, 'must remove ONLY the linked worktree, NEVER main repo')
    assert.equal(wtRemoves[0].params.workspace_id, lane0.workspaceId)
    assert.equal(wtRemoves[0].params.force, true, 'worktree.remove must pass force:true so dirty worktrees are removed cleanly')
    assert.equal(paneCloses.length, 1, 'pane.close must run only for non-worktree lane (worktree.remove closes its workspace)')
    assert.equal(paneCloses[0].params.pane_id, lane1.paneId)
    assert.ok(mock.rpcLog.indexOf(wtRemoves[0]) < mock.rpcLog.indexOf(paneCloses[0]), 'worktree.remove must execute before pane.close')

    // 9. deleteRun removes metadata cleanly
    const del = mgr.deleteRun(run.id)
    assert.equal(del.ok, true)
    assert.equal(mgr.runs.length, 0)
    assert.throws(() => mgr.deleteRun('run_missing'), (e) => e.statusCode === 404)

    // 10. Corrupt fleet-runs.json fails closed with backup
    fs.writeFileSync(path.join(tmp, 'fleet-runs.json'), '{not-valid-json', 'utf8')
    assert.throws(() => new FleetRunManager({ hub, dataDir: tmp }), /corrupt JSON/)
    assert.ok(fs.readdirSync(tmp).some((f) => f.startsWith('fleet-runs.json.corrupt.')))
    unsub()
  } finally {
    hub.dispose()
    await mock.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('gitAction push / create-pr / commit-push-pr & readPrStatus: confirmation guards, detached HEAD, PR reuse, 30s cache, missing gh, and zero shell injection', async () => {
  const tmp = makeTempDir('df-v05-gitpr-')
  const { bareDir, repoDir } = initGitRepoWithBareOrigin(tmp)
  const binDir = path.join(tmp, 'bin')
  const stateFile = path.join(tmp, 'gh-state.json')
  const logFile = path.join(tmp, 'gh-log.json')
  const pwnMarker = path.join(tmp, 'pwned-marker')
  writeMockGh(binDir, stateFile, logFile)

  const sockPath = path.join(tmp, 'herdr.sock')
  const herdrState = {
    snapshot: {
      workspaces: [{ workspace_id: 'w1', label: 'repo' }],
      agents: [{ pane_id: 'w1:p1', workspace_id: 'w1', agent: 'codex', agent_status: 'idle', cwd: repoDir, revision: 1 }],
    },
    screen: 'ready>',
  }
  const mock = await startMockHerdrRunServer(sockPath, herdrState)
  const cfgStore = createConfigStore(tmp)
  const hub = new HerdrHub({ configStore: cfgStore, dataDir: tmp, socketPath: sockPath, homeDir: tmp })
  const prevPath = process.env.PATH

  try {
    process.env.PATH = `${binDir}${path.delimiter}${prevPath || ''}`
    await hub.getState()
    invalidateGitSummaryCache(repoDir)
    invalidatePrStatusCache(repoDir)

    // Feature branch for push & create-pr
    execFileSync('git', ['-C', repoDir, 'checkout', '-b', 'feat/v05-pr'])
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'change 1\n')
    execFileSync('git', ['-C', repoDir, 'add', 'a.txt'])
    execFileSync('git', ['-C', repoDir, 'commit', '-m', 'feat: add a.txt'])

    // 1. Confirmation guards (400 confirmation_required) & read-only guard (403)
    for (const action of ['push', 'create-pr', 'commit-push-pr']) {
      await assert.rejects(
        () => hub.gitAction({ uid: 'local:w1:p1', action, confirmed: false }),
        (e) => e.statusCode === 400 && e.code === 'confirmation_required',
        `${action} must require confirmed: true`,
      )
      await assert.rejects(
        () => executeGitAction({ id: 'local', remote: false }, { cwd: repoDir, action, confirmed: false }),
        (e) => e.statusCode === 400 && e.code === 'confirmation_required',
      )
    }
    cfgStore.update({ writePolicy: 'read-only' })
    await assert.rejects(
      () => hub.gitAction({ uid: 'local:w1:p1', action: 'push', confirmed: true }),
      (e) => e.statusCode === 403 && e.code === 'read_only_policy',
    )
    cfgStore.update({ writePolicy: 'dsh-only' })

    // 2. Invalid base ref starting with '-' rejected
    await assert.rejects(
      () => hub.gitAction({ uid: 'local:w1:p1', action: 'create-pr', confirmed: true, base: '--evil' }),
      (e) => e.statusCode === 400 && e.code === 'invalid_base_ref',
    )

    // 3. Detached HEAD rejected with 400 detached_head
    const headSha = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    execFileSync('git', ['-C', repoDir, 'checkout', '--detach', headSha])
    for (const action of ['push', 'create-pr', 'commit-push-pr']) {
      await assert.rejects(
        () => hub.gitAction({ uid: 'local:w1:p1', action, confirmed: true }),
        (e) => e.statusCode === 400 && e.code === 'detached_head',
      )
    }
    execFileSync('git', ['-C', repoDir, 'checkout', 'feat/v05-pr'])

    // 4. push with confirmed: true pushes to bare origin without --force
    const pushRes = await hub.gitAction({ uid: 'local:w1:p1', action: 'push', confirmed: true })
    assert.equal(pushRes.ok, true)
    assert.equal(pushRes.result.branch, 'feat/v05-pr')
    const remoteHeads = execFileSync('git', ['--git-dir', bareDir, 'branch', '--list'], { encoding: 'utf8' })
    assert.match(remoteHeads, /feat\/v05-pr/)

    // 5. readPrStatus returns null when no PR exists yet
    assert.equal(await readPrStatus({ id: 'local', remote: false }, repoDir, 'feat/v05-pr', { force: true }), null)

    // 6. create-pr with shell metacharacters in title/body: zero shell injection + clean PR creation!
    const dangerousTitle = `feat: $(touch ${pwnMarker}) \`echo pwn\` "quoted" 'single'`
    const dangerousBody = `; touch ${pwnMarker} && echo injected`
    const pr1 = await hub.gitAction({
      uid: 'local:w1:p1', action: 'create-pr', confirmed: true,
      title: dangerousTitle, body: dangerousBody, base: 'main', draft: true,
    })
    assert.equal(pr1.ok, true)
    assert.equal(pr1.result.created, true)
    assert.equal(pr1.result.pr.number, 42)
    assert.equal(pr1.result.pr.isDraft, true)
    assert.equal(pr1.result.pr.state, 'DRAFT')
    assert.equal(pr1.result.pr.title, dangerousTitle)
    assert.equal(pr1.diff.pr?.number, 42, 'readGitDiff must include cached pr immediately')
    assert.equal(fs.existsSync(pwnMarker), false, 'shell metacharacters MUST NEVER execute')

    const ghLog1 = JSON.parse(fs.readFileSync(logFile, 'utf8'))
    const createCall = ghLog1.find((c) => c.args[0] === 'pr' && c.args[1] === 'create')
    assert.ok(createCall)
    assert.equal(createCall.args[createCall.args.indexOf('--title') + 1], dangerousTitle)
    assert.equal(createCall.args[createCall.args.indexOf('--body') + 1], dangerousBody)
    assert.equal(createCall.args[createCall.args.indexOf('--base') + 1], 'main')
    assert.ok(createCall.args.includes('--draft'))

    // 7. Second create-pr reuses existing PR (created: false) and does not call gh pr create again
    const pr2 = await hub.gitAction({ uid: 'local:w1:p1', action: 'create-pr', confirmed: true, title: 'ignored' })
    assert.equal(pr2.ok, true)
    assert.equal(pr2.result.created, false)
    assert.equal(pr2.result.pr.number, 42)
    const ghLog2 = JSON.parse(fs.readFileSync(logFile, 'utf8'))
    assert.equal(ghLog2.filter((c) => c.args[1] === 'create').length, 1, 'existing PR must be reused')

    // 8. 30s PR cache serves diffSummary.pr & readGitDiff().pr without spawning extra gh pr view
    const callsBefore = ghLog2.length
    const sumWithPr = await readGitSummary({ id: 'local', remote: false }, repoDir, { force: true })
    assert.equal(sumWithPr.pr?.number, 42)
    const diffWithPr = await readGitDiff({ id: 'local', remote: false }, repoDir)
    assert.equal(diffWithPr.pr?.number, 42)
    assert.equal(JSON.parse(fs.readFileSync(logFile, 'utf8')).length, callsBefore, '30s PR cache must avoid re-running gh')

    // 9. commit-push-pr commits dirty tree, pushes, creates PR, and refreshes diff
    execFileSync('git', ['-C', repoDir, 'checkout', '-b', 'feat/one-click'])
    fs.writeFileSync(path.join(repoDir, 'b.txt'), 'one click\n')
    const combo = await hub.gitAction({
      uid: 'local:w1:p1', action: 'commit-push-pr', confirmed: true,
      message: 'feat: one-click commit', body: 'Automated PR body', base: 'main',
    })
    assert.equal(combo.ok, true)
    assert.equal(combo.result.action, 'commit-push-pr')
    assert.ok(combo.result.hash && combo.result.hash.length >= 6)
    assert.equal(combo.result.branch, 'feat/one-click')
    assert.equal(combo.result.created, true)
    assert.equal(combo.result.pr.number, 43)
    assert.equal(combo.result.pr.title, 'feat: one-click commit')
    assert.equal(combo.diff.clean, true)
    assert.equal(combo.diff.pr?.number, 43)
    assert.match(execFileSync('git', ['--git-dir', bareDir, 'branch', '--list'], { encoding: 'utf8' }), /feat\/one-click/)

    // 10. Graceful null when gh binary is missing from PATH
    const emptyBin = path.join(tmp, 'no-gh-bin')
    fs.mkdirSync(emptyBin, { recursive: true })
    process.env.PATH = emptyBin
    invalidatePrStatusCache(repoDir)
    assert.equal(await readPrStatus({ id: 'local', remote: false }, repoDir, 'feat/one-click', { force: true }), null)
  } finally {
    process.env.PATH = prevPath
    hub.dispose()
    await mock.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('server/index.js: /plugin/fleet/herdr/runs* REST, single multiplexed SSE herdr:runs, telemetry.herdr.activeRuns, and /herdr/git push/PR', async () => {
  const tmp = makeTempDir('df-v05-http-')
  const sockPath = path.join(tmp, 'herdr.sock')
  const { repoDir } = initGitRepoWithBareOrigin(tmp)
  execFileSync('git', ['-C', repoDir, 'checkout', '-b', 'feat/http-pr'])
  fs.writeFileSync(path.join(repoDir, 'http.txt'), 'via http\n')

  const binDir = path.join(tmp, 'bin')
  writeMockGh(binDir, path.join(tmp, 'gh-state.json'), path.join(tmp, 'gh-log.json'))

  const state = {
    snapshot: {
      workspaces: [{ workspace_id: 'w1', label: 'main-ws' }],
      agents: [{ pane_id: 'w1:p1', workspace_id: 'w1', agent: 'claude', name: 'main-agent', agent_status: 'idle', cwd: repoDir, revision: 1 }],
    },
    screen: 'ok>',
    autoTrackCreated: true,
    wtRoot: tmp,
  }
  const mock = await startMockHerdrRunServer(sockPath, state)

  const prevHome = process.env.DSH_HOME
  const prevSock = process.env.HERDR_SOCKET
  const prevPath = process.env.PATH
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
  let sse = null
  try {
    applyHost(fakeCtx)
    server = http.createServer((req, res) => void registeredRoute.handler(req, res))
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const baseUrl = `http://127.0.0.1:${server.address().port}`

    // Single multiplexed SSE receives acp:snapshot + herdr:state + herdr:runs
    sse = connectSse(baseUrl, '?clientId=v05-c1')
    assert.equal((await sse.connected).statusCode, 200)
    await sse.waitFor((e) => e.event === 'acp:snapshot')
    await sse.waitFor((e) => e.event === 'herdr:state')
    const initRunsEv = await sse.waitFor((e) => e.event === 'herdr:runs')
    assert.deepEqual(initRunsEv.data.runs, [])

    // GET /herdr/runs
    const list0 = await httpJson(baseUrl, 'GET', '/plugin/fleet/herdr/runs')
    assert.equal(list0.status, 200)
    assert.deepEqual(list0.json, { ok: true, runs: [] })

    // POST /herdr/runs -> creates 2-lane run & pushes herdr:runs over SSE
    sse.events.length = 0
    const created = await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/runs', {
      body: {
        title: 'Parallel HTTP Test',
        repoCwd: repoDir,
        baseRef: 'main',
        createWorktrees: true,
        settleMs: 0,
        lanes: [
          { name: 'be', kind: 'claude', prompt: 'build api' },
          { name: 'fe', kind: 'codex', prompt: 'build ui' },
        ],
      },
    })
    assert.equal(created.status, 200)
    assert.equal(created.json.ok, true)
    assert.equal(created.json.run.lanes.length, 2)
    assert.equal(created.json.run.summary.running, 2)
    const runId = created.json.run.id

    const runsPush1 = await sse.waitFor((e) => e.event === 'herdr:runs' && e.data.runs.some((r) => r.id === runId))
    assert.equal(runsPush1.data.runs[0].summary.total, 2)

    // GET /telemetry reflects activeRuns = 1
    const tel1 = await httpJson(baseUrl, 'GET', '/plugin/fleet/telemetry')
    assert.equal(tel1.status, 200)
    assert.equal(tel1.json.herdr.activeRuns, 1)

    // POST /herdr/runs/:id/action broadcast & cleanup (guard + confirmed)
    const bcRes = await httpJson(baseUrl, 'POST', `/plugin/fleet/herdr/runs/${runId}/action`, { body: { action: 'broadcast', text: 'status?' } })
    assert.equal(bcRes.status, 200)
    assert.equal(bcRes.json.results.length, 2)

    const clGuard = await httpJson(baseUrl, 'POST', `/plugin/fleet/herdr/runs/${runId}/action`, { body: { action: 'cleanup' } })
    assert.equal(clGuard.status, 400)
    assert.equal(clGuard.json.code, 'confirmation_required')

    const clOk = await httpJson(baseUrl, 'POST', `/plugin/fleet/herdr/runs/${runId}/action`, { body: { action: 'cleanup', confirmed: true, removeWorktrees: true } })
    assert.equal(clOk.status, 200)
    assert.equal(clOk.json.run.archived, true)

    const tel2 = await httpJson(baseUrl, 'GET', '/plugin/fleet/telemetry')
    assert.equal(tel2.json.herdr.activeRuns, 0)

    // DELETE /herdr/runs/:id -> removes run & pushes empty herdr:runs
    sse.events.length = 0
    const delRes = await httpJson(baseUrl, 'DELETE', `/plugin/fleet/herdr/runs/${runId}`)
    assert.equal(delRes.status, 200)
    assert.equal(delRes.json.ok, true)
    await sse.waitFor((e) => e.event === 'herdr:runs' && e.data.runs.length === 0)

    // POST /herdr/git commit-push-pr via HTTP
    const prHttp = await httpJson(baseUrl, 'POST', '/plugin/fleet/herdr/git', {
      body: { uid: 'local:w1:p1', action: 'commit-push-pr', confirmed: true, message: 'feat: http pr', base: 'main' },
    })
    assert.equal(prHttp.status, 200)
    assert.equal(prHttp.json.ok, true)
    assert.equal(prHttp.json.result.created, true)
    assert.equal(prHttp.json.result.pr.number, 42)
    assert.equal(prHttp.json.diff.pr.number, 42)
  } finally {
    try { sse?.close() } catch {}
    for (const c of cleanups.reverse()) { try { c() } catch {} }
    if (server) await new Promise((r) => server.close(() => r()))
    await mock.close()
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    if (prevSock === undefined) delete process.env.HERDR_SOCKET
    else process.env.HERDR_SOCKET = prevSock
    process.env.PATH = prevPath
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
