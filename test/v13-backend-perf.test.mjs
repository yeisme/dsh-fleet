import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn as nodeSpawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { CacheHub } from '../lib/core/cache-hub.js'
import { ProcessScheduler } from '../lib/core/process-scheduler.js'
import {
  clearCachedGitChurn,
  getGitBlame,
  getGitHistory,
  getGitStatus,
  gitAction,
  inspectGit,
  runGitAction,
} from '../lib/fleet/git-inspector.js'
import { listDirectoryTree, readFilePreview } from '../lib/fleet/file-preview.js'
import { SessionBriefEngine } from '../lib/fleet/session-brief.js'
import { attachDshWorkspaceSync, createBindingStore } from '../lib/bridge/dsh-workspace-sync.js'
import { DEFAULT_SYNC_PREFS } from '../lib/fleet/workspace-sync-prefs.js'
import { FleetTelemetry } from '../lib/fleet/telemetry.js'
import { createV2Endpoints, V2_PATHS } from '../lib/fleet/v2-http.js'
import { createApiRouter } from '../lib/api/router.js'
import { collectApiRoutes } from '../lib/api/routes/index.js'
import { composeFleet } from '../lib/app/compose.js'
import {
  buildBulkheadSaturationOption,
  buildCacheEfficiencyOption,
  buildCodeChurnOption,
  buildCostWaterfallOption,
  buildPercentileBandOption,
  buildProviderBenchmarkOption,
  buildReliabilityFunnelOption,
  normalizeTraceWaterfall,
} from '../src/fleet/chart-options.js'

const temps = []
function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  temps.push(dir)
  return dir
}
after(() => {
  clearCachedGitChurn()
  for (const dir of temps) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function initTempGitRepo() {
  const repoDir = makeTempDir('dsh-v13-perf-git-')
  const git = (...args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', stdio: 'pipe' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'v13@example.com')
  git('config', 'user.name', 'V13 Tester')
  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(repoDir, 'src', 'app.js'), 'export const version = 1\nexport const name = "demo"\n', 'utf8')
  git('add', 'src/app.js')
  git('commit', '-m', 'feat: initial commit')
  return { repoDir, git }
}

function mockReq(method, url, { headers = {}, body = null } = {}) {
  const payload = body === null ? '' : JSON.stringify(body)
  const stream = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : [])
  stream.method = method
  stream.url = url
  stream.headers = {
    host: '127.0.0.1:4310',
    ...(body !== null ? { 'content-type': 'application/json' } : {}),
    ...headers,
  }
  return stream
}

function mockRes() {
  const res = new EventEmitter()
  res.statusCode = 200
  res.headers = {}
  res.headersSent = false
  res.writableEnded = false
  res.chunks = []
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status
    res.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
    res.headersSent = true
    return res
  }
  res.write = (chunk) => {
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
    return true
  }
  res.end = (chunk) => {
    if (chunk !== undefined) res.write(chunk)
    res.writableEnded = true
    res.emit('finish')
    return res
  }
  res.bodyText = () => Buffer.concat(res.chunks).toString('utf8')
  res.json = () => JSON.parse(res.bodyText())
  return res
}

function assertNoNaN(value, trail = 'root', seen = new Set()) {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `non-finite number at ${trail}: ${value}`)
    return
  }
  if (typeof value === 'string') {
    assert.equal(value.includes('NaN'), false, `NaN string at ${trail}: ${value}`)
    return
  }
  if (!value || typeof value !== 'object') return
  if (seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertNoNaN(item, `${trail}[${i}]`, seen))
    return
  }
  for (const [k, v] of Object.entries(value)) {
    assertNoNaN(v, `${trail}.${k}`, seen)
  }
}

describe('V13 Git Inspector: CacheHub singleflight coalescing & write invalidation', () => {
  it('coalesces 10 concurrent git reads to 1 spawn and records CacheHub + ProcessScheduler stats', async () => {
    const { repoDir } = initTempGitRepo()
    const cacheHub = new CacheHub()
    const scheduler = new ProcessScheduler()

    let statusSpawns = 0
    const countStatusSpawn = (...args) => {
      statusSpawns += 1
      return nodeSpawn(...args)
    }

    const statusBatch = await Promise.all(
      Array.from({ length: 10 }, () =>
        getGitStatus(repoDir, { cacheHub, scheduler, spawn: countStatusSpawn }),
      ),
    )
    assert.equal(statusSpawns, 1, '10 concurrent getGitStatus calls must coalesce to 1 git spawn')
    for (const r of statusBatch) {
      assert.equal(r.ok, true)
      assert.equal(r.isGit, true)
      assert.equal(r.branch, 'main')
    }

    let inspectSpawns = 0
    const countInspectSpawn = (...args) => {
      inspectSpawns += 1
      return nodeSpawn(...args)
    }
    const inspectBatch = await Promise.all(
      Array.from({ length: 10 }, () =>
        inspectGit(repoDir, { cacheHub, scheduler, spawn: countInspectSpawn }),
      ),
    )
    assert.equal(inspectSpawns, 1, '10 concurrent inspectGit calls on clean repo must coalesce to 1 git spawn')
    assert.equal(inspectBatch.every((r) => r.ok && r.isGit && r.clean), true)

    let historySpawns = 0
    const countHistorySpawn = (...args) => {
      historySpawns += 1
      return nodeSpawn(...args)
    }
    const historyBatch = await Promise.all(
      Array.from({ length: 10 }, () =>
        getGitHistory(repoDir, { limit: 10 }, { cacheHub, scheduler, spawn: countHistorySpawn }),
      ),
    )
    assert.equal(historySpawns, 1, '10 concurrent getGitHistory calls must coalesce to 1 git spawn')
    assert.equal(historyBatch[0].commits.length, 1)

    let blameSpawns = 0
    const countBlameSpawn = (...args) => {
      blameSpawns += 1
      return nodeSpawn(...args)
    }
    const blameBatch = await Promise.all(
      Array.from({ length: 10 }, () =>
        getGitBlame(repoDir, 'src/app.js', { cacheHub, scheduler, spawn: countBlameSpawn }),
      ),
    )
    assert.equal(blameSpawns, 1, '10 concurrent getGitBlame calls must coalesce to 1 git spawn')
    assert.equal(blameBatch[0].lines.length, 2)

    const cStats = cacheHub.stats()
    assert.equal(cStats.coalesced, 36)
    assert.equal(cStats.savedLoads, 36)
    assert.ok(cStats.byNs['git:status'])
    assert.ok(cStats.byNs['git:diff'])
    assert.ok(cStats.byNs['git:history'])
    assert.ok(cStats.byNs['git:blame'])

    const sStats = scheduler.stats()
    assert.equal(sStats.lanes['git-read'].completed, 4)
  })

  it('serializes git writes via git-write mutex and immediately invalidates repo cache', async () => {
    const { repoDir } = initTempGitRepo()
    const cacheHub = new CacheHub()
    const scheduler = new ProcessScheduler()

    const target = path.join(repoDir, 'src', 'app.js')
    fs.writeFileSync(target, 'export const version = 2\nexport const name = "updated"\nexport const extra = true\n', 'utf8')

    // Populate staged & working cache entries for this repo
    const stagedBefore = await inspectGit(repoDir, { base: 'staged', cacheHub, scheduler })
    assert.equal(stagedBefore.ok, true)
    assert.equal(stagedBefore.files.length, 0)
    assert.ok(cacheHub.stats().size >= 1)

    // Stage via gitAction -> must serialize under git-write AND invalidate repo cache immediately
    const actRes = await gitAction(repoDir, { action: 'stage', file: 'src/app.js' }, { cacheHub, scheduler })
    assert.equal(actRes.ok, true)
    assert.equal(scheduler.stats().lanes['git-write'].completed, 1)
    assert.equal(cacheHub.stats().size, 0, 'git write must invalidate cached entries tagged with repo:<repoRoot>')

    // Subsequent read sees staged file immediately
    const stagedAfter = await inspectGit(repoDir, { base: 'staged', cacheHub, scheduler })
    assert.equal(stagedAfter.ok, true)
    assert.ok(stagedAfter.files.some((f) => f.path === 'src/app.js' && f.staged === true))

    // Unstage via runGitAction also invalidates
    const unstageRes = await runGitAction(repoDir, { action: 'unstage', file: 'src/app.js' }, { cacheHub, scheduler })
    assert.equal(unstageRes.ok, true)
    assert.equal(scheduler.stats().lanes['git-write'].completed, 2)
    const stagedFinal = await inspectGit(repoDir, { base: 'staged', cacheHub, scheduler })
    assert.equal(stagedFinal.files.length, 0)
  })
})

describe('V13 File Preview & SessionBriefEngine scheduling', () => {
  it('caches local file & directory previews under fs:preview via fs-io lane and invalidates on file change', async () => {
    const ws = makeTempDir('dsh-v13-preview-')
    const fakeHome = makeTempDir('dsh-v13-home-')
    const filePath = path.join(ws, 'hello.js')
    fs.writeFileSync(filePath, 'export const v = 1\n', 'utf8')
    fs.writeFileSync(path.join(ws, '.env'), 'SECRET=top-secret-value\n', 'utf8')

    const cacheHub = new CacheHub()
    const scheduler = new ProcessScheduler()

    // First preview misses cache, second hits cache without scheduling another fs-io read
    const p1 = await readFilePreview({ cwd: ws, filePath: 'hello.js', home: fakeHome, cacheHub, scheduler })
    assert.equal(p1.ok, true)
    assert.match(p1.content, /v = 1/)
    const fsCompletedAfter1 = scheduler.stats().lanes['fs-io'].completed

    const p2 = await readFilePreview({ cwd: ws, filePath: 'hello.js', home: fakeHome, cacheHub, scheduler })
    assert.equal(p2.ok, true)
    assert.equal(p2.content, p1.content)
    assert.equal(scheduler.stats().lanes['fs-io'].completed, fsCompletedAfter1, 'cached preview should not re-run fs-io')
    assert.ok(cacheHub.stats().byNs['fs:preview'].hits >= 1)

    // Modifying file changes (mtimeMs, size) -> fresh read with updated content
    fs.writeFileSync(filePath, 'export const v = 2\nexport const added = true\n', 'utf8')
    const p3 = await readFilePreview({ cwd: ws, filePath: 'hello.js', home: fakeHome, cacheHub, scheduler })
    assert.equal(p3.ok, true)
    assert.match(p3.content, /v = 2/)

    // .env masked vs reveal never collide in cache
    const envMasked = await readFilePreview({ cwd: ws, filePath: '.env', reveal: false, home: fakeHome, cacheHub, scheduler })
    const envRevealed = await readFilePreview({ cwd: ws, filePath: '.env', reveal: true, home: fakeHome, cacheHub, scheduler })
    assert.equal(envMasked.meta.redacted, true)
    assert.equal(envMasked.content.includes('top-secret-value'), false)
    assert.equal(envRevealed.meta.redacted, false)
    assert.equal(envRevealed.content.includes('top-secret-value'), true)

    // Directory listing cached under fs:preview
    const t1 = await listDirectoryTree({ cwd: ws, dir: '', home: fakeHome, cacheHub, scheduler })
    const fsCompletedBeforeT2 = scheduler.stats().lanes['fs-io'].completed
    const t2 = await listDirectoryTree({ cwd: ws, dir: '', home: fakeHome, cacheHub, scheduler })
    assert.equal(t1.ok, true)
    assert.equal(t2.ok, true)
    assert.equal(scheduler.stats().lanes['fs-io'].completed, fsCompletedBeforeT2)
  })

  it('routes SessionBriefEngine background git metadata through scheduler git-read at priority 1', async () => {
    const scheduler = new ProcessScheduler({ lanes: { 'git-read': { maxConcurrency: 1, maxQueue: 8 } } })
    const order = []
    let releaseBlocker
    const blockerDone = new Promise((resolve) => { releaseBlocker = resolve })

    // Occupy the single git-read slot
    const pBlocker = scheduler.schedule('git-read', async () => {
      order.push('blocker')
      await blockerDone
    }, { priority: 0 })

    // Queue background SessionBriefEngine git fetch (priority: 1) BEFORE an interactive fetch (priority: 0)
    const engine = new SessionBriefEngine({
      scheduler,
      gitRunner: async () => {
        order.push('brief-bg')
        return { branch: 'feat/v13', worktree: 'repo', dirtyCount: 2 }
      },
    })
    const pBg = engine.getGitMeta('/tmp/v13-priority-demo')
    const pFg = scheduler.schedule('git-read', async () => {
      order.push('interactive-fg')
      return 'ok'
    }, { priority: 0 })

    releaseBlocker()
    const [, meta] = await Promise.all([pBlocker, pBg, pFg])
    assert.equal(meta.branch, 'feat/v13')
    assert.deepEqual(order, ['blocker', 'interactive-fg', 'brief-bg'])
  })
})

describe('V13 Workspace Sync O(1) short-circuit', () => {
  it('short-circuits reconcile() with skipped:true and 0 fs.realpathSync/statSync calls when unchanged', async () => {
    const root = makeTempDir('dsh-v13-sync-')
    const project = path.join(root, 'project')
    fs.mkdirSync(project)
    const bindingsPath = path.join(root, 'bindings.json')

    let realpathCalls = 0
    let statCalls = 0
    const spyRealpath = (p) => { realpathCalls += 1; return fs.realpathSync(p) }
    const spyStat = (p) => { statCalls += 1; return fs.statSync(p) }

    let currentPanes = [
      {
        id: 'p1',
        paneId: 'p1',
        revision: 1,
        status: 'working',
        cwd: project,
        workspaceLabel: 'Project',
        agent: { kind: 'claude' },
        lastActivityAt: 1_760_000_000_000,
      },
    ]
    let currentPrefs = { ...DEFAULT_SYNC_PREFS }
    const cacheHub = new CacheHub()

    const sync = attachDshWorkspaceSync(null, {
      panes: () => currentPanes,
      acpSessions: () => [],
      prefs: () => currentPrefs,
      bindingStore: createBindingStore({ bindingsPath }),
      now: () => 1_760_000_000_000,
      realpathSync: spyRealpath,
      statSync: spyStat,
      cacheHub,
      autoStart: false,
    })

    try {
      const r1 = await sync.reconcile()
      assert.equal(r1.ok, true)
      assert.equal(r1.skipped, false)
      assert.equal(r1.syncedWorkspaces, 1)
      assert.equal(r1.syncedSessions, 1)
      assert.ok(realpathCalls > 0)
      assert.ok(statCalls > 0)

      // Unchanged -> O(1) short-circuit with ZERO realpathSync / statSync calls
      const rpBefore = realpathCalls
      const stBefore = statCalls
      const r2 = await sync.reconcile()
      assert.equal(r2.ok, true)
      assert.equal(r2.skipped, true)
      assert.equal(r2.syncedWorkspaces, 1)
      assert.equal(realpathCalls, rpBefore, 'short-circuit must not call fs.realpathSync')
      assert.equal(statCalls, stBefore, 'short-circuit must not call fs.statSync')

      // force: true bypasses short-circuit
      const r3 = await sync.reconcile({ force: true })
      assert.equal(r3.ok, true)
      assert.equal(r3.skipped, false)
      assert.ok(realpathCalls > rpBefore)
      assert.ok(statCalls > stBefore)

      // Pane revision change invalidates signature automatically
      const rpBeforeChange = realpathCalls
      currentPanes = [{ ...currentPanes[0], revision: 2, status: 'done' }]
      const r4 = await sync.reconcile()
      assert.equal(r4.ok, true)
      assert.equal(r4.skipped, false)
      assert.ok(realpathCalls > rpBeforeChange)

      const stats = sync.getStats()
      assert.equal(stats.runs, 4)
      assert.equal(stats.executed, 3)
      assert.equal(stats.skipped, 1)
    } finally {
      sync.dispose()
    }
  })
})

describe('V13 Telemetry V7, Section Filtering, ETag/304 & Diagnostics API', () => {
  it('computes all V7 telemetry schemas matching chart-options builders, serves ?section=... with ETag/304, and exposes diagnostics endpoints', async () => {
    const { repoDir } = initTempGitRepo()
    fs.writeFileSync(path.join(repoDir, 'src', 'app.js'), 'export const version = 99\nexport const added = 1\nexport const more = 2\n', 'utf8')

    const cacheHub = new CacheHub()
    const scheduler = new ProcessScheduler()

    // Generate real cache + scheduler + git churn activity
    const gitReport = await inspectGit(repoDir, { cacheHub, scheduler })
    assert.equal(gitReport.ok, true)
    assert.equal(gitReport.isGit, true)
    // Second call hits L1 cache
    await inspectGit(repoDir, { cacheHub, scheduler })

    let clock = Date.UTC(2026, 10, 30, 12, 0, 0)
    const emitter = new EventEmitter()
    let panes = [
      {
        id: 'w1:p1',
        sessionTitle: 'Backend Perf Worker',
        cwd: repoDir,
        branch: 'main',
        worktree: path.basename(repoDir),
        agent: { kind: 'claude', name: 'claude-1' },
        status: 'working',
        stalled: false,
        stateSince: clock - 30_000,
        checks: { gate: 'passed' },
      },
      {
        id: 'w1:p2',
        sessionTitle: 'Codex Implementer',
        cwd: repoDir,
        agent: { kind: 'codex', name: 'codex-1' },
        status: 'blocked',
        stalled: false,
        stateSince: clock - 15_000,
        summary: 'Allow git apply?',
        checks: { gate: 'none' },
      },
    ]

    const service = {
      state: () => ({ ok: true, revision: 5, policy: { write: 'all' }, panes }),
      onChange: (fn) => {
        emitter.on('change', fn)
        return () => emitter.off('change', fn)
      },
    }

    const metricsEngine = {
      getCachedSummary: () => [
        {
          paneId: 'w1:p1',
          label: 'Backend Perf Worker',
          agentKind: 'claude',
          model: 'claude-sonnet-4-5',
          uncachedInputTokens: 200_000,
          cacheReadTokens: 800_000,
          cacheWriteTokens: 0,
          outputTokens: 100_000,
          totalTokens: 1_100_000,
          cacheHitPercent: 80,
          activity: { turns: 6, steps: 12, toolCalls: 14, llmMs: 4200, toolMs: 1800, decodeTokPerSec: 74.5 },
          context: { usedTokens: 60_000, windowTokens: 200_000, percent: 30, estimated: false },
          toolMix: { read: 5, edit: 4, bash: 3, search: 1, mcp: 1, other: 0 },
          stepLatenciesMs: [210, 480, 720, 1250, 2100],
          latencyP50Ms: 720,
          latencyP90Ms: 2100,
          latencyP99Ms: 2100,
          updatedAt: clock,
        },
        {
          paneId: 'w1:p2',
          label: 'Codex Implementer',
          agentKind: 'codex',
          model: 'gpt-5-codex',
          uncachedInputTokens: 100_000,
          cacheReadTokens: 300_000,
          cacheWriteTokens: 0,
          outputTokens: 50_000,
          totalTokens: 450_000,
          cacheHitPercent: 75,
          activity: { turns: 4, steps: 8, toolCalls: 9, llmMs: 2400, toolMs: 900, decodeTokPerSec: 96.2 },
          context: { usedTokens: 44_000, windowTokens: 200_000, percent: 22, estimated: false },
          toolMix: { read: 2, edit: 3, bash: 3, search: 1, mcp: 0, other: 0 },
          stepLatenciesMs: [180, 390, 620, 1100],
          latencyP50Ms: 390,
          latencyP90Ms: 1100,
          latencyP99Ms: 1100,
          updatedAt: clock,
        },
      ],
    }

    const telemetry = new FleetTelemetry({
      service,
      metricsEngine,
      cacheHub,
      scheduler,
      now: () => clock,
    })

    // Trigger a done transition so funnel + traceSpans + events have rich data
    clock += 10_000
    panes = [
      { ...panes[0], status: 'done' },
      panes[1],
    ]
    emitter.emit('change')

    try {
      // 1. Validate full snapshot against EVERY V13 chart-options.js builder
      const full = telemetry.snapshot()
      assert.equal(full.ok, true)
      assert.equal(full.section, 'all')
      assert.match(full.etag, /^"v7-all-[0-9a-f]{16}"$/)

      assert.equal(full.costWaterfall.isEstimate, true)
      assert.equal(full.costWaterfall.grossInputTokens, 1_400_000)
      assert.equal(full.costWaterfall.cacheReadTokens, 1_100_000)
      assert.equal(full.costWaterfall.outputTokens, 150_000)
      assert.ok(full.costWaterfall.cacheSavingsUsd > 0)
      assert.ok(full.costWaterfall.netEffectiveUsd > 0)

      for (const isDark of [false, true]) {
        const optCache = buildCacheEfficiencyOption(full.cacheStats, isDark)
        const optBulkhead = buildBulkheadSaturationOption(full.schedulerStats, isDark)
        const optLatency = buildPercentileBandOption(full.latencySeries, isDark)
        const optCost = buildCostWaterfallOption(full.costWaterfall, isDark)
        const optProvider = buildProviderBenchmarkOption(full.providerBenchmark, isDark)
        const optChurn = buildCodeChurnOption(full.codeChurn, isDark)
        const optFunnel = buildReliabilityFunnelOption(full.reliabilityFunnel, isDark)
        const traceNorm = normalizeTraceWaterfall(full.traceSpans)

        assert.ok(optCache, 'cacheStats must render buildCacheEfficiencyOption')
        assert.ok(optBulkhead, 'schedulerStats must render buildBulkheadSaturationOption')
        assert.ok(optLatency, 'latencySeries must render buildPercentileBandOption')
        assert.ok(optCost, 'costWaterfall must render buildCostWaterfallOption')
        assert.ok(optProvider, 'providerBenchmark must render buildProviderBenchmarkOption')
        assert.ok(optChurn, 'codeChurn must render buildCodeChurnOption')
        assert.ok(optFunnel, 'reliabilityFunnel must render buildReliabilityFunnelOption')
        assert.equal(traceNorm.empty, false, 'traceSpans must normalize non-empty')

        assertNoNaN(optCache, 'cacheEfficiency')
        assertNoNaN(optBulkhead, 'bulkhead')
        assertNoNaN(optLatency, 'percentileBand')
        assertNoNaN(optCost, 'costWaterfall')
        assertNoNaN(optProvider, 'providerBenchmark')
        assertNoNaN(optChurn, 'codeChurn')
        assertNoNaN(optFunnel, 'reliabilityFunnel')
        assertNoNaN(traceNorm, 'traceWaterfall')
      }

      // 2. HTTP GET /plugin/fleet/telemetry?section=perf + ETag / If-None-Match -> 304
      const v2 = createV2Endpoints({
        terminalBridge: {},
        telemetry,
        service,
        cacheHub,
        scheduler,
        connection: { requestRejection: () => undefined },
      })
      const telEp = v2.endpoints.find((e) => e.path === V2_PATHS.telemetry)
      assert.ok(telEp)

      const res1 = mockRes()
      await telEp.handler(mockReq('GET', `${V2_PATHS.telemetry}?section=perf`), res1)
      assert.equal(res1.statusCode, 200)
      assert.equal(res1.headers['cache-control'], 'no-cache')
      const etag1 = res1.headers.etag
      assert.ok(etag1 && etag1.startsWith('"v7-perf-'))
      const body1 = res1.json()
      assert.equal(body1.section, 'perf')
      assert.ok(body1.cacheStats.hits >= 1)
      assert.ok(body1.schedulerStats.lanes['git-read'].completed >= 1)
      assert.ok(body1.latencySeries.points.length >= 1)
      assert.equal(body1.costWaterfall, undefined, 'perf section should omit finops-only payload')

      // Advance clock slightly without material changes -> If-None-Match returns 304 Not Modified
      clock += 250
      const res304 = mockRes()
      await telEp.handler(mockReq('GET', `${V2_PATHS.telemetry}?section=perf`, { headers: { 'if-none-match': etag1 } }), res304)
      assert.equal(res304.statusCode, 304)
      assert.equal(res304.headers.etag, etag1)
      assert.equal(res304.headers['cache-control'], 'no-cache')
      assert.equal(res304.bodyText(), '')

      // Mutate cacheStats -> ETag changes and If-None-Match with old ETag returns 200
      await inspectGit(repoDir, { cacheHub, scheduler })
      const res200AfterMut = mockRes()
      await telEp.handler(mockReq('GET', `${V2_PATHS.telemetry}?section=perf`, { headers: { 'if-none-match': etag1 } }), res200AfterMut)
      assert.equal(res200AfterMut.statusCode, 200)
      assert.notEqual(res200AfterMut.headers.etag, etag1)

      // Check finops & delivery & overview sections
      for (const sec of ['overview', 'finops', 'delivery']) {
        const r = mockRes()
        await telEp.handler(mockReq('GET', `${V2_PATHS.telemetry}?section=${sec}`), r)
        assert.equal(r.statusCode, 200)
        assert.equal(r.json().section, sec)
      }

      // 3. Diagnostics endpoints: GET /plugin/fleet/diagnostics & POST /plugin/fleet/diagnostics/cache-clear
      cacheHub.set('fs:preview:/demo/a.js', { ok: true, content: 'a' }, { ns: 'fs:preview', ttlMs: 30_000 })
      const fakeSync = { getStats: () => ({ runs: 5, executed: 2, skipped: 3, errors: 0, lastSkipped: true }) }
      const apiRoutes = collectApiRoutes({ cacheHub, scheduler, workspaceSync: fakeSync })
      const router = createApiRouter({
        connection: { requestRejection: () => undefined },
        routes: apiRoutes,
      })

      const diagRes = mockRes()
      await router.dispatch(mockReq('GET', '/plugin/fleet/diagnostics'), diagRes)
      assert.equal(diagRes.statusCode, 200)
      const diag = diagRes.json()
      assert.equal(diag.ok, true)
      assert.ok(diag.cacheStats.size >= 2)
      assert.ok(diag.schedulerStats.lanes['git-read'])
      assert.ok(Number.isFinite(diag.memory.rss) && diag.memory.rss > 0)
      assert.ok(Number.isFinite(diag.uptimeSec) && diag.uptimeSec >= 0)
      assert.deepEqual(diag.reconcileStats, { runs: 5, executed: 2, skipped: 3, errors: 0, lastSkipped: true })

      // Clear only fs:preview namespace
      const clearNsRes = mockRes()
      await router.dispatch(mockReq('POST', '/plugin/fleet/diagnostics/cache-clear', { body: { namespace: 'fs:preview' } }), clearNsRes)
      assert.equal(clearNsRes.statusCode, 200)
      const clearedNs = clearNsRes.json()
      assert.equal(clearedNs.ok, true)
      assert.equal(clearedNs.cleared, 1)
      assert.equal(clearedNs.namespace, 'fs:preview')
      assert.equal(clearedNs.cacheStats.byNs['fs:preview'].size, 0)
      assert.ok(clearedNs.cacheStats.size >= 1, 'git:* entries should remain intact after clearing fs:preview')

      // Clear all cache
      const clearAllRes = mockRes()
      await router.dispatch(mockReq('POST', '/plugin/fleet/diagnostics/cache-clear', { body: {} }), clearAllRes)
      assert.equal(clearAllRes.statusCode, 200)
      const clearedAll = clearAllRes.json()
      assert.equal(clearedAll.ok, true)
      assert.ok(clearedAll.cleared >= 1)
      assert.equal(clearedAll.cacheStats.size, 0)

      // 4. Verify request disconnect AbortSignal forwarding on v2-http git handler
      let observedSignal = null
      const v2Abort = createV2Endpoints({
        terminalBridge: {},
        gitInspector: async (_cwd, opts) => {
          observedSignal = opts?.signal ?? null
          return new Promise((_resolve, reject) => {
            opts?.signal?.addEventListener('abort', () => reject(opts.signal.reason), { once: true })
          })
        },
        telemetry,
        service,
        connection: { requestRejection: () => undefined },
      })
      const gitEp = v2Abort.endpoints.find((e) => e.path === V2_PATHS.git)
      const abortReq = mockReq('GET', `${V2_PATHS.git}?pane=w1:p1`)
      const abortRes = mockRes()
      const pending = gitEp.handler(abortReq, abortRes)
      await new Promise((resolve) => setImmediate(resolve))
      abortRes.emit('close')
      await pending
      assert.ok(observedSignal, 'v2-http must pass AbortSignal to gitInspector')
      assert.equal(observedSignal.aborted, true)

      v2.dispose()
      v2Abort.dispose()
    } finally {
      telemetry.stop()
    }
  })

  it('wires CacheHub, ProcessScheduler, diagnostics routes, and V2 telemetry in composeFleet()', () => {
    const registered = []
    const cleanups = []
    const ctx = {
      logger: { info() {}, warn() {} },
      connection: { requestRejection: () => undefined },
      commands: { register: () => () => {} },
      webServer: {
        register: (entry) => {
          registered.push(entry)
          return () => {}
        },
      },
      effect: (fn) => {
        const dispose = fn()
        if (typeof dispose === 'function') cleanups.push(dispose)
      },
    }

    composeFleet(ctx)
    try {
      const exactPaths = registered.filter((r) => r.kind === 'exact').map((r) => r.path)
      const prefixRoute = registered.find((r) => r.kind === 'prefix' && r.path === '/plugin/fleet')
      assert.ok(exactPaths.includes(V2_PATHS.telemetry), 'composeFleet must register V2 telemetry route')
      assert.ok(prefixRoute, 'composeFleet must register /plugin/fleet prefix router with diagnostics routes')
    } finally {
      for (const fn of cleanups) {
        try { fn() } catch { /* ignore */ }
      }
    }
  })
})
