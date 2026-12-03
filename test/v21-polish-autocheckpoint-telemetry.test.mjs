import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { CheckpointEngine } from '../lib/fleet/checkpoint-engine.js'
import { createTimeTravelModule } from '../lib/app/modules/timetravel.js'
import { detectSessionAnomalies } from '../lib/fleet/trajectory-anomalies.js'
import { DshNativeProvider } from '../lib/fleet/providers/dsh-native.js'
import { FleetBridgedAgent } from '../lib/bridge/fleet-bridged-agent.js'

const ROOT = path.resolve(import.meta.dirname, '..')

function runGitSync(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false })
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`)
  }
  return res.stdout.trim()
}

describe('V21 Deduplicated Auto Pre-Turn Git Checkpoints & Policy Guard', () => {
  it('deduplicates unchanged working trees, creates a new snapshot after edits, preserves .git/index byte-for-byte, and skips under read-only policy', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v21-autocp-'))
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    const repoDir = path.join(tmpDir, 'repo')
    fs.mkdirSync(repoDir, { recursive: true })
    runGitSync(['init', '-b', 'main'], repoDir)
    runGitSync(['config', 'user.email', 'test@example.com'], repoDir)
    runGitSync(['config', 'user.name', 'Test User'], repoDir)
    fs.writeFileSync(path.join(repoDir, 'app.js'), 'export const v = 1\n', 'utf8')
    runGitSync(['add', 'app.js'], repoDir)
    runGitSync(['commit', '-m', 'init'], repoDir)

    const indexPath = path.join(repoDir, '.git', 'index')
    const idxHashBefore = crypto.createHash('sha256').update(fs.readFileSync(indexPath)).digest('hex')

    const engine = new CheckpointEngine({ checkpointsPath: path.join(tmpDir, 'checkpoints.json') })
    const first = await engine.createCheckpoint({
      sessionId: 'fleet-acp-auto-1',
      paneId: 'acp:auto-1',
      cwd: repoDir,
      turn: 1,
      label: '自动快照 · 第 1 轮前',
      auto: true,
      deduplicate: true,
    })
    assert.equal(first.ok, true)
    assert.equal(first.deduplicated, undefined)
    assert.equal(first.checkpoint.auto, true)

    // Repeat with identical working tree -> deduplicated, catalog length remains 1
    const second = await engine.createCheckpoint({
      sessionId: 'fleet-acp-auto-1',
      paneId: 'acp:auto-1',
      cwd: repoDir,
      turn: 2,
      label: '自动快照 · 第 2 轮前',
      auto: true,
      deduplicate: true,
    })
    assert.equal(second.ok, true)
    assert.equal(second.deduplicated, true)
    assert.equal(second.checkpoint.id, first.checkpoint.id)
    assert.equal(engine.listCheckpoints({ sessionId: 'fleet-acp-auto-1' }).length, 1)

    // Modify file -> creates a distinct 2nd auto checkpoint
    fs.writeFileSync(path.join(repoDir, 'app.js'), 'export const v = 2\n', 'utf8')
    const third = await engine.createCheckpoint({
      sessionId: 'fleet-acp-auto-1',
      paneId: 'acp:auto-1',
      cwd: repoDir,
      turn: 3,
      label: '自动快照 · 第 3 轮前',
      auto: true,
      deduplicate: true,
    })
    assert.equal(third.ok, true)
    assert.equal(third.deduplicated, undefined)
    assert.notEqual(third.checkpoint.treeSha, first.checkpoint.treeSha)
    assert.equal(engine.listCheckpoints({ sessionId: 'fleet-acp-auto-1' }).length, 2)

    const idxHashAfter = crypto.createHash('sha256').update(fs.readFileSync(indexPath)).digest('hex')
    assert.equal(idxHashAfter, idxHashBefore, '.git/index must remain byte-for-byte unchanged')

    // Read-only write policy skips auto-checkpoint gracefully
    let writePolicy = 'read-only'
    const tt = createTimeTravelModule({
      checkpointEngine: engine,
      service: { state: () => ({ policy: { write: writePolicy }, panes: [] }) },
    })
    const skipped = await tt.createAutoCheckpoint({ sessionId: 'fleet-acp-auto-1', cwd: repoDir, turn: 4 })
    assert.equal(skipped.ok, true)
    assert.equal(skipped.skipped, true)
    assert.equal(skipped.reason, 'policy-read-only')

    writePolicy = 'all'
    const allowed = await tt.createAutoCheckpoint({ sessionId: 'fleet-acp-auto-1', cwd: repoDir, turn: 5 })
    assert.equal(allowed.ok, true)
    assert.equal(allowed.deduplicated, true)
    tt.dispose()
  })

  it('triggers non-blocking onBeforeTurn auto-checkpoint when FleetBridgedAgent dispatches a prompt', async () => {
    const captured = []
    const session = {
      id: 'fleet-acp-v21-cp',
      header: { cwd: '/srv/workspace/demo' },
      append: async () => ({ seq: 1 }),
      snapshotEvents: () => [],
    }
    const dispatched = []
    const agent = new FleetBridgedAgent({
      session,
      binding: {
        sessionId: 'fleet-acp-v21-cp',
        paneId: 'acp:v21-cp',
        runtime: 'acp',
        running: true,
        cwd: '/srv/workspace/demo',
      },
      acp: {
        list: () => [{ id: 'acp:v21-cp', running: true, status: 'idle' }],
        act: async (req) => { dispatched.push(req); return { ok: true } },
      },
      onBeforeTurn: async (info) => {
        captured.push(info)
      },
    })

    await agent.send({ role: 'user', content: [{ type: 'text', text: 'check git status' }] })
    const deadline = Date.now() + 1500
    while (Date.now() < deadline && (dispatched.length < 1 || captured.length < 1)) {
      await new Promise((r) => setTimeout(r, 15))
    }
    agent.dispose()

    assert.equal(dispatched.length, 1)
    assert.equal(captured.length, 1)
    assert.equal(captured[0].sessionId, 'fleet-acp-v21-cp')
    assert.equal(captured[0].paneId, 'acp:v21-cp')
    assert.equal(captured[0].cwd, '/srv/workspace/demo')
    assert.equal(captured[0].turn, 1)
  })
})

describe('V21 Chinese Anomaly Localization & Clean DSH Native Fallback Titles', () => {
  it('emits idiomatic Chinese titles & details for all 4 trajectory anomaly detectors without raw English templates', () => {
    const now = 1_750_000_000_000
    const anomalies = detectSessionAnomalies({
      sessionId: 'dsh:sess-1',
      paneId: 'dsh:sess-1',
      runtime: 'dsh-native',
      label: '重构会话',
      status: 'working',
      lastActivityAt: now - 300_000,
      events: [
        { type: 'tool/call', time: now - 400_000, data: { name: 'read_file', arguments: { path: 'a.js' } } },
        { type: 'tool/result', time: now - 399_000, data: { isError: true, error: 'ENOENT' } },
        { type: 'tool/call', time: now - 395_000, data: { name: 'read_file', arguments: { path: 'a.js' } } },
        { type: 'tool/result', time: now - 394_000, data: { isError: true, error: 'ENOENT' } },
        { type: 'tool/call', time: now - 390_000, data: { name: 'read_file', arguments: { path: 'a.js' } } },
        { type: 'tool/result', time: now - 389_000, data: { isError: true, error: 'ENOENT' } },
        { type: 'assistant/message', time: now - 380_000, data: { contextPercent: 25 } },
        { type: 'assistant/message', time: now - 370_000, data: { contextPercent: 90 } },
      ],
    }, { now })

    const byKind = Object.fromEntries(anomalies.map((a) => [a.kind, a]))
    assert.ok(byKind.tool_loop, 'tool_loop detected')
    assert.ok(byKind.stalled, 'stalled detected')
    assert.ok(byKind.context_spike, 'context_spike detected')
    assert.ok(byKind.retry_storm, 'retry_storm detected')

    for (const anom of anomalies) {
      assert.doesNotMatch(anom.detail, /has been in|within last|consecutive tool\/turn|single-step jump/i)
      assert.doesNotMatch(anom.title, /Session stalled|Repeated tool loop|Retry storm|High context/i)
    }
    assert.match(byKind.stalled.detail, /无活动/)
    assert.match(byKind.tool_loop.title, /工具重复循环/)
    assert.match(byKind.context_spike.title, /上下文高压/)
    assert.match(byKind.retry_storm.title, /连续错误风暴/)
  })

  it('strips session- prefix for untitled DshNativeProvider sessions instead of producing "DSH session-"', async () => {
    const now = Date.now()
    const fakeSession = {
      id: 'session-3e68486c-5b09-4e9f-b98c-02503c15a81b',
      header: { cwd: '/srv/workspace/demo', createdAt: now },
      snapshotEvents: () => [
        { type: 'turn/start', time: now, data: { turn: 1 } },
        { type: 'tool/call', time: now + 10, data: { name: 'list_dir', arguments: {} } },
      ],
    }
    const provider = new DshNativeProvider({
      sessions: {
        list: () => [fakeSession],
        get: (id) => (id === fakeSession.id ? fakeSession : null),
      },
      now: () => now + 100,
    })
    await provider.start()
    const panes = provider.listPanes()
    assert.equal(panes.length, 1)
    assert.equal(panes[0].title, '新会话 3e68486c')
    assert.equal(panes[0].title.includes('DSH session-'), false)
    provider.dispose()
  })
})

describe('V21 Status Tray Deduplication, Elicitation/Plan Surfacing & Monitor byEngine Backfill', () => {
  it('verifies status-tray deduplicates stalled/unread from FleetTrayAlert and surfaces ACP elicitation + plan badges', () => {
    const traySrc = fs.readFileSync(path.join(ROOT, 'src/fleet/status-tray.jsx'), 'utf8')
    assert.ok(traySrc.includes('isPanePendingElicitation'), 'status-tray must detect ACP pendingElicitation')
    assert.ok(traySrc.includes('planProgressOf'), 'status-tray must extract ACP plan progress')
    assert.ok(traySrc.includes('data-fleet-tray-elicitations="true"'), 'status-tray renders elicitation section')
    assert.ok(traySrc.includes('data-fleet-tray-plan="true"'), 'status-tray renders plan progress badge')
    // FleetTrayAlert must not duplicate stalled or unread counts
    const alertIdx = traySrc.indexOf('export function FleetTrayAlert')
    assert.ok(alertIdx > 0)
    const alertSrc = traySrc.slice(alertIdx)
    assert.equal(alertSrc.includes('卡顿'), false, 'FleetTrayAlert must not duplicate stalled badge')
    assert.equal(alertSrc.includes('就绪'), false, 'FleetTrayAlert must not duplicate unread badge')
    assert.ok(alertSrc.includes('待审批') && alertSrc.includes('待回答'), 'FleetTrayAlert handles urgent approval + elicitation only')
  })

  it('verifies monitor-view backfills live token/cost/cache KPIs from telemetry.byEngine when usageLeaders is omitted', () => {
    const monSrc = fs.readFileSync(path.join(ROOT, 'src/fleet/monitor-view.jsx'), 'utf8')
    assert.ok(monSrc.includes('telemetry?.byEngine'), 'monitor-view must read telemetry.byEngine')
    assert.ok(monSrc.includes('totalCostUsd'), 'monitor-view must expose totalCostUsd on model')
    assert.ok(monSrc.includes('usageSessionCount'), 'monitor-view must expose usageSessionCount on model')
    assert.ok(monSrc.includes('matchesEngineFilter(pane, engineFilter)'), 'monitor-view must filter usageLeaders by active engineFilter')
  })
})
