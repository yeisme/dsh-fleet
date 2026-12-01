import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTelemetryStore, TELEMETRY_HISTORY_VERSION } from '../lib/memory/telemetry-store.js'
import { FleetTelemetry } from '../lib/fleet/telemetry.js'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'
import { scanText } from './helpers/hard-rules.mjs'

const PALETTE_PATH = path.join(ROOT, 'src/ui/primitives/command-palette.jsx')
const TELEMETRY_STORE_PATH = path.join(ROOT, 'lib/memory/telemetry-store.js')
const TELEMETRY_PATH = path.join(ROOT, 'lib/fleet/telemetry.js')
const COMPOSE_PATH = path.join(ROOT, 'lib/app/compose.js')
const HOUR_MS = 3_600_000

const temps = []
function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  temps.push(dir)
  return dir
}

after(() => {
  for (const dir of temps) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function renderTree(element, depth = 0) {
  if (depth > 20 || element == null || typeof element === 'boolean') return element
  if (typeof element === 'string' || typeof element === 'number') return element
  if (Array.isArray(element)) return element.map((c) => renderTree(c, depth + 1))
  if (typeof element === 'object' && element.type) {
    if (typeof element.type === 'function') {
      return renderTree(element.type(element.props || {}), depth + 1)
    }
    if (element.props && 'children' in element.props) {
      return {
        ...element,
        props: {
          ...element.props,
          children: renderTree(element.props.children, depth + 1),
        },
      }
    }
  }
  return element
}

function collectTree(node, out = { texts: [], nodes: [] }) {
  if (node == null || typeof node === 'boolean') return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.texts.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) collectTree(child, out)
    return out
  }
  if (typeof node === 'object' && node.type) {
    out.nodes.push(node)
    if (node.props && 'children' in node.props) {
      collectTree(node.props.children, out)
    }
  }
  return out
}

function createFakeService(initialPanes = []) {
  const emitter = new EventEmitter()
  let panes = initialPanes
  return {
    setPanes(next) {
      panes = next
      emitter.emit('change')
    },
    service: {
      state: () => ({ ok: true, panes }),
      onChange: (fn) => {
        emitter.on('change', fn)
        return () => emitter.off('change', fn)
      },
    },
  }
}

/* ============================================================================
 * 1. 24h Durable Telemetry Store & FleetTelemetry Restart Hydration
 * ============================================================================ */

describe('V14 Track D1: 24h Durable Telemetry Store & FleetTelemetry Persistence', () => {
  it('saves atomically on stop(), hydrates 24h hourlyBuckets / 60m buckets / events across restart, and prunes stale >24h entries', () => {
    const dir = makeTempDir('dsh-v14-telemetry-store-')
    const filePath = path.join(dir, 'telemetry-history.json')

    let clock = Date.UTC(2026, 11, 1, 10, 0, 0)
    const nowFn = () => clock

    // Instance 1: record activity across several buckets and transitions
    const fake1 = createFakeService([
      { id: 'w1:p1', sessionTitle: 'Alpha Worker', agent: { kind: 'claude' }, status: 'working', stateSince: clock - 60_000 },
      { id: 'w1:p2', sessionTitle: 'Beta Worker', agent: { kind: 'codex' }, status: 'working', stateSince: clock - 30_000 },
    ])
    const metricsEngine = {
      getCachedSummary: () => [
        { paneId: 'w1:p1', stepLatenciesMs: [240, 480, 920] },
      ],
    }
    const store1 = createTelemetryStore({ filePath, flushMs: 60_000, now: nowFn })
    const tel1 = new FleetTelemetry({
      service: fake1.service,
      metricsEngine,
      telemetryStore: store1,
      now: nowFn,
    })

    // Advance 4 minutes -> transition w1:p1 to blocked (emits 'blocked' event)
    clock += 4 * 60_000
    fake1.setPanes([
      { id: 'w1:p1', sessionTitle: 'Alpha Worker', agent: { kind: 'claude' }, status: 'blocked', summary: 'awaiting approval', stateSince: clock },
      { id: 'w1:p2', sessionTitle: 'Beta Worker', agent: { kind: 'codex' }, status: 'working', stateSince: clock - 270_000 },
    ])

    // Advance 2 hours -> transition w1:p1 to done (emits 'done' event in a new hour bucket)
    clock += 2 * HOUR_MS
    fake1.setPanes([
      { id: 'w1:p1', sessionTitle: 'Alpha Worker', agent: { kind: 'claude' }, status: 'done', stateSince: clock },
      { id: 'w1:p2', sessionTitle: 'Beta Worker', agent: { kind: 'codex' }, status: 'working', stateSince: clock - 2 * HOUR_MS },
    ])

    // Advance 6 minutes -> working steady
    clock += 6 * 60_000
    fake1.setPanes([
      { id: 'w1:p1', sessionTitle: 'Alpha Worker', agent: { kind: 'claude' }, status: 'done', stateSince: clock - 6 * 60_000 },
      { id: 'w1:p2', sessionTitle: 'Beta Worker', agent: { kind: 'codex' }, status: 'working', stateSince: clock - 2 * HOUR_MS },
    ])

    // Stop flushes synchronously and atomically
    tel1.stop()

    assert.ok(fs.existsSync(filePath), 'telemetry-history.json must be written on stop()')
    const leftoverTmps = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))
    assert.deepEqual(leftoverTmps, [], 'atomic rename must leave zero .tmp files behind')

    const persisted = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    assert.equal(persisted.version, TELEMETRY_HISTORY_VERSION)
    assert.equal(persisted.savedAt, clock)
    assert.ok(persisted.buckets.length >= 2, 'must persist recent 60m buckets')
    assert.ok(persisted.hourlyBuckets.length >= 2, 'must persist hourly buckets')
    assert.equal(persisted.events.length, 2, 'must persist transition events')
    assert.ok(persisted.latencySamples.length >= 1, 'must persist latency samples')

    // Inject stale (>24h old) hourlyBucket, stale (>24h old) event, and stale (>60m old) 2m bucket
    const staleHourAt = clock - 30 * HOUR_MS
    persisted.hourlyBuckets.unshift({
      hourIdx: Math.floor(staleHourAt / HOUR_MS),
      at: staleHourAt,
      activeSamples: 999,
      events: 88,
    })
    persisted.events.unshift({
      id: 1,
      at: clock - 26 * HOUR_MS,
      type: 'blocked',
      paneId: 'w0:stale',
      label: 'Stale Worker',
      agent: 'claude',
      summary: 'expired event',
    })
    persisted.buckets.unshift({
      at: clock - 90 * 60_000,
      active: 77,
      working: 77,
      blocked: 0,
      done: 0,
      idle: 0,
    })
    fs.writeFileSync(filePath, JSON.stringify(persisted), 'utf8')

    // Instance 2: restart 4 minutes later with empty initial panes (before herdr reconnects)
    clock += 4 * 60_000
    const fake2 = createFakeService([])
    const store2 = createTelemetryStore({ filePath, flushMs: 60_000, now: nowFn })
    const tel2 = new FleetTelemetry({
      service: fake2.service,
      telemetryStore: store2,
      now: nowFn,
    })

    try {
      const snapAll = tel2.snapshot('all')
      assert.equal(snapAll.persistenceStats.enabled, true)
      assert.ok(snapAll.persistenceStats.hydratedBuckets >= 2, 'must hydrate recent 60m buckets')
      assert.equal(snapAll.persistenceStats.hydratedHours, 2, 'must hydrate only the 2 non-stale hourly buckets')
      assert.equal(snapAll.persistenceStats.hydratedEvents, 2, 'must hydrate only the 2 non-stale events')
      assert.equal(snapAll.persistenceStats.lastSavedAt, persisted.savedAt)

      // Verify stale 26h event was pruned, while recent 2 events survived
      assert.equal(snapAll.events.length, 2)
      assert.ok(snapAll.events.every((e) => e.paneId !== 'w0:stale'))
      assert.deepEqual(snapAll.events.map((e) => e.type), ['blocked', 'done'])

      // Verify 24h heatmap preserved historical samples & events (and excluded 999 from 30h ago)
      const totalHeatmapActive = snapAll.heatmap24h.reduce((sum, h) => sum + h.activeSamples, 0)
      const totalHeatmapEvents = snapAll.heatmap24h.reduce((sum, h) => sum + h.events, 0)
      assert.ok(totalHeatmapActive >= 4 && totalHeatmapActive < 500, `expected hydrated activeSamples without stale 999, got ${totalHeatmapActive}`)
      assert.equal(totalHeatmapEvents, 2, '24h heatmap must retain both historical events and prune stale 88')

      // Verify 60m sparkline preserved prior active trend (and excluded stale 77 from 90m ago)
      const maxSparkWorking = Math.max(...snapAll.sparkline.map((b) => b.working))
      assert.ok(maxSparkWorking >= 1 && maxSparkWorking < 50, `expected hydrated 60m trend, got max=${maxSparkWorking}`)

      // Verify latencySeries survived restart
      assert.ok(snapAll.latencySeries.points.length >= 1, 'latencySeries must hydrate recent latency buckets')

      // Verify new event after restart continues strictly increasing IDs without colliding
      fake2.setPanes([
        { id: 'w2:p9', sessionTitle: 'Gamma', agent: { kind: 'gemini' }, status: 'working', stateSince: clock },
      ])
      clock += 1000
      fake2.setPanes([
        { id: 'w2:p9', sessionTitle: 'Gamma', agent: { kind: 'gemini' }, status: 'done', stateSince: clock },
      ])
      const afterEvents = tel2.snapshot('overview').events
      assert.equal(afterEvents.length, 3)
      assert.ok(afterEvents[2].id > afterEvents[1].id, 'new event ID must strictly exceed hydrated IDs')
    } finally {
      tel2.stop()
    }
  })

  it('handles ENOENT, corrupt JSON, wrong version, and unwritable paths gracefully without throwing', () => {
    const dir = makeTempDir('dsh-v14-telemetry-corrupt-')
    const missingPath = path.join(dir, 'does-not-exist.json')
    const now = Date.UTC(2026, 11, 1, 12, 0, 0)

    // 1. Missing file (ENOENT)
    const missingStore = createTelemetryStore({ filePath: missingPath, now: () => now })
    const loadedMissing = missingStore.load()
    assert.deepEqual(loadedMissing, {
      version: 1,
      savedAt: null,
      buckets: [],
      hourlyBuckets: [],
      events: [],
      latencySamples: [],
    })

    // 2. Corrupt JSON file
    const corruptPath = path.join(dir, 'corrupt.json')
    fs.writeFileSync(corruptPath, '{ "version": 1, "buckets": [INVALID', 'utf8')
    const corruptStore = createTelemetryStore({ filePath: corruptPath, now: () => now })
    const loadedCorrupt = corruptStore.load()
    assert.equal(loadedCorrupt.buckets.length, 0)
    assert.equal(loadedCorrupt.hourlyBuckets.length, 0)
    assert.equal(loadedCorrupt.events.length, 0)

    // FleetTelemetry must construct cleanly even with corrupt store file
    const fake = createFakeService([
      { id: 'w1:p1', agent: { kind: 'claude' }, status: 'working', stateSince: now },
    ])
    const tel = new FleetTelemetry({ service: fake.service, telemetryStore: corruptStore, now: () => now })
    try {
      const snap = tel.snapshot('overview')
      assert.equal(snap.ok, true)
      assert.equal(snap.persistenceStats.enabled, true)
      assert.equal(snap.persistenceStats.hydratedBuckets, 0)
      assert.equal(snap.persistenceStats.hydratedHours, 0)
      assert.equal(snap.persistenceStats.hydratedEvents, 0)
    } finally {
      tel.stop()
    }

    // 3. Wrong schema version
    const wrongVerPath = path.join(dir, 'v99.json')
    fs.writeFileSync(wrongVerPath, JSON.stringify({ version: 99, savedAt: now, buckets: [{ at: now, working: 3 }] }), 'utf8')
    const wrongVerStore = createTelemetryStore({ filePath: wrongVerPath, now: () => now })
    assert.equal(wrongVerStore.load().buckets.length, 0)

    // 4. Unwritable path (parent is a regular file, not a directory)
    const blockerFile = path.join(dir, 'not-a-dir')
    fs.writeFileSync(blockerFile, 'x', 'utf8')
    const badStore = createTelemetryStore({ filePath: path.join(blockerFile, 'history.json'), now: () => now })
    assert.equal(badStore.flush({ version: 1, buckets: [], hourlyBuckets: [], events: [], latencySamples: [] }), false)

    // 5. Backward compatibility: FleetTelemetry without telemetryStore works seamlessly
    const plainTel = new FleetTelemetry({ service: fake.service, now: () => now })
    try {
      const snap = plainTel.snapshot('overview')
      assert.deepEqual(snap.persistenceStats, {
        enabled: false,
        hydratedBuckets: 0,
        hydratedHours: 0,
        hydratedEvents: 0,
        lastSavedAt: null,
      })
    } finally {
      plainTel.stop()
    }
  })

  it('debounces scheduleSave(payload) and bounds events<=120 and latencySamples<=128', async () => {
    const dir = makeTempDir('dsh-v14-telemetry-debounce-')
    const filePath = path.join(dir, 'debounced.json')
    const now = Date.UTC(2026, 11, 1, 14, 0, 0)
    const store = createTelemetryStore({ filePath, flushMs: 25, now: () => now })

    const manyEvents = Array.from({ length: 160 }, (_, i) => ({
      id: i + 1,
      at: now - (160 - i) * 1000,
      type: 'status-change',
      paneId: `w1:p${i}`,
      label: `Pane ${i}`,
    }))
    const manyLatency = Array.from({ length: 200 }, (_, i) => ({
      at: now - (200 - i) * 1000,
      p50Ms: 100 + i,
      p90Ms: 200 + i,
      p99Ms: 300 + i,
      concurrency: 2,
    }))

    store.scheduleSave({ version: 1, buckets: [], hourlyBuckets: [], events: [], latencySamples: [] })
    store.scheduleSave({ version: 1, buckets: [], hourlyBuckets: [], events: manyEvents, latencySamples: manyLatency })

    await new Promise((resolve) => setTimeout(resolve, 65))
    assert.ok(fs.existsSync(filePath), 'debounced scheduleSave must flush after flushMs')

    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    assert.equal(parsed.events.length, 120, 'events must be bounded at last 120')
    assert.equal(parsed.events[0].id, 41)
    assert.equal(parsed.events[119].id, 160)
    assert.equal(parsed.latencySamples.length, 128, 'latencySamples must be bounded at last 128')
    assert.equal(store.lastSavedAt, now)
  })
})

/* ============================================================================
 * 2. Command Palette V2 Search, Ranking, Categories & Rendering
 * ============================================================================ */

describe('V14 Track D1: Command Palette V2 Search & Ranking', () => {
  let paletteMod

  before(() => {
    if (!hasBun) return
    const react = {
      ...permissiveReact(),
      useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
      useMemo: (fn) => fn(),
      useCallback: (fn) => fn,
      useRef: (v) => ({ current: v }),
      useEffect: () => {},
      useId: () => 'v14-pal-id',
      memo: (c) => c,
      forwardRef: (render) => (props) => render(props, null),
    }
    const jsx = (type, props, key) => ({ $$: 'element', type, props: props || {}, key })
    const seeds = {
      react,
      'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: react.Fragment },
      'react-dom': { createPortal: (children) => children },
      '@deepseek-ai/dsh-client-ui-primitives': {},
    }
    const built = build(['--entry', PALETTE_PATH, '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    paletteMod = simulateLoader(built.code, seeds).plugin
  })

  it('covers active & synced sessions/workspaces, 4 monitor perspectives, and 6 quick operations', { skip: !hasBun }, () => {
    const { buildPaletteItems, rankPaletteEntries, FleetCommandPalette, CommandPalette } = paletteMod
    assert.equal(typeof rankPaletteEntries, 'function', 'must export rankPaletteEntries')
    assert.equal(FleetCommandPalette, CommandPalette, 'CommandPalette alias must match FleetCommandPalette')

    const now = Date.UTC(2026, 11, 1, 15, 0, 0)
    const catalog = buildPaletteItems({
      now,
      pendingApprovals: 2,
      panes: [
        {
          id: 'w1:p1',
          sessionTitle: 'Refactor Telemetry Persistence',
          branch: 'feat/v14-memory',
          worktree: 'wt-memory',
          workspaceLabel: 'dsh-fleet',
          status: 'working',
          stateSince: now - 90_000,
          agent: { kind: 'claude', display: 'Claude Code' },
        },
        {
          id: 'w1:p2',
          sessionTitle: 'Deploy Migration Gate',
          branch: 'fix/approval-gate',
          worktree: 'wt-gate',
          workspaceLabel: 'infra-core',
          status: 'blocked',
          stateSince: now - 45_000,
          agent: { kind: 'codex', display: 'Codex' },
        },
      ],
      syncedSessions: [
        {
          id: 'acp:s9',
          title: 'ACP Design Audit',
          branch: 'feat/palette-v2',
          worktree: 'wt-palette',
          workspaceLabel: 'dsh-ui',
          agentKind: 'gemini',
          engine: 'acp',
          status: 'idle',
          updatedAt: now - 120_000,
        },
      ],
      workspaces: [
        {
          id: 'ws-payments',
          workspaceLabel: 'payments-engine',
          branch: 'main',
          worktree: 'wt-pay',
          agentKind: 'agy',
          status: 'working',
          path: '/repo/payments-engine',
        },
      ],
    })

    const allEntries = catalog.groups.flatMap((g) => g.items)
    const titles = new Set(allEntries.map((e) => e.title))

    // 4 Monitor Perspectives
    for (const perspectiveTitle of [
      '监控 · 总览',
      '监控 · 性能与缓存',
      '监控 · 成本与效能',
      '监控 · 交付与追踪',
    ]) {
      assert.ok(titles.has(perspectiveTitle), `missing monitor perspective: ${perspectiveTitle}`)
    }

    // 6 Required Quick Operations
    for (const opTitle of [
      '打开审批中心 (⌘⇧A)',
      '跳转下一个待审批',
      '立即同步 DSH 工作区',
      '清空运行缓存',
      '打开引擎与同步中心',
      '新建 ACP / Herdr 会话',
    ]) {
      assert.ok(titles.has(opTitle), `missing quick operation: ${opTitle}`)
    }

    // Empty query preserves deterministic order without mutating input
    const emptyRanked = rankPaletteEntries(allEntries, '')
    assert.equal(emptyRanked.length, allEntries.length)
    assert.deepEqual(emptyRanked.map((e) => e.id), allEntries.map((e) => e.id))

    // Multi-field fuzzy matching across sessions/workspaces:
    // by branch + agentKind + status
    const blockedCodex = rankPaletteEntries(allEntries, 'codex approval-gate blocked')
    assert.equal(blockedCodex[0]?.id, 'pane:w1:p2', 'must match pane by agentKind + branch + status')

    // by worktree
    const byWorktree = rankPaletteEntries(allEntries, 'wt-memory')
    assert.equal(byWorktree[0]?.id, 'pane:w1:p1', 'must match pane by worktree')

    // synced ACP session by agentKind & workspaceLabel
    const syncedMatch = rankPaletteEntries(allEntries, 'gemini dsh-ui')
    assert.equal(syncedMatch[0]?.id, 'session:acp:s9', 'must match synced session by agentKind + workspaceLabel')

    // explicit workspace by workspaceLabel
    const wsMatch = rankPaletteEntries(allEntries, 'payments-engine')
    assert.equal(wsMatch[0]?.id, 'ws:ws-payments', 'must match workspace by workspaceLabel')

    // 4 Monitor Perspectives fuzzy queries
    assert.equal(rankPaletteEntries(allEntries, '监控 总览')[0]?.id, 'monitor:overview')
    assert.equal(rankPaletteEntries(allEntries, '监控 性能 缓存')[0]?.id, 'monitor:perf')
    assert.equal(rankPaletteEntries(allEntries, '监控 成本 效能')[0]?.id, 'monitor:finops')
    assert.equal(rankPaletteEntries(allEntries, '监控 交付 追踪')[0]?.id, 'monitor:delivery')

    // Quick operations fuzzy queries
    assert.equal(rankPaletteEntries(allEntries, '审批中心')[0]?.id, 'act:open-approvals')
    assert.equal(rankPaletteEntries(allEntries, '立即同步 DSH')[0]?.id, 'act:sync-workspaces')
    assert.equal(rankPaletteEntries(allEntries, '清空运行缓存')[0]?.id, 'act:clear-cache')
    assert.equal(rankPaletteEntries(allEntries, '引擎与同步中心')[0]?.id, 'act:open-connections')
    assert.equal(rankPaletteEntries(allEntries, '新建 ACP')[0]?.id, 'act:spawn')

    // Unmatched query returns empty array
    assert.equal(rankPaletteEntries(allEntries, 'zzzz-no-such-entry-999').length, 0)

    // Render FleetCommandPalette open=true and verify dialog, category tabs, and zero crashes
    const rendered = renderTree(FleetCommandPalette({
      open: true,
      now,
      pendingApprovals: 2,
      panes: [
        {
          id: 'w1:p1',
          sessionTitle: 'Refactor Telemetry Persistence',
          branch: 'feat/v14-memory',
          status: 'working',
          stateSince: now - 30_000,
          agent: { kind: 'claude', display: 'Claude' },
        },
      ],
    }))
    const tree = collectTree(rendered)
    assert.ok(tree.texts.includes('监控 · 性能与缓存'))
    assert.ok(tree.texts.includes('打开审批中心 (⌘⇧A)'))
    assert.ok(tree.texts.includes('立即同步 DSH 工作区'))
    assert.ok(tree.texts.includes('清空运行缓存'))
    assert.ok(tree.nodes.every((n) => n.type !== 'select'), 'rendered palette must contain zero <select> elements')
    assert.ok(
      tree.nodes.every((n) => !n.props?.style?.backdropFilter && !n.props?.style?.WebkitBackdropFilter),
      'rendered palette must contain zero backdropFilter styles',
    )
  })
})

/* ============================================================================
 * 3. Hard Rules Compliance Audit
 * ============================================================================ */

describe('V14 Track D1: Hard Rules Compliance', () => {
  it('enforces 0 backdropFilter, 0 <select>, 0 UI emoji, and 0 --dsw-* in command-palette.jsx', () => {
    const src = fs.readFileSync(PALETTE_PATH, 'utf8')
    assert.equal(/backdrop-?filter/i.test(src), false, 'command-palette.jsx must have 0 backdropFilter references')
    assert.equal(/<select[\s>]/i.test(src), false, 'command-palette.jsx must have 0 <select> elements')
    assert.equal(/--dsw-/.test(src), false, 'command-palette.jsx must have 0 --dsw-* token references')
    const emojiMatches = src.match(/\p{Extended_Pictographic}/gu) || []
    assert.deepEqual(emojiMatches, [], `command-palette.jsx must have 0 UI emoji, found: ${emojiMatches.join(', ')}`)
    assert.deepEqual(scanText(src), [], 'command-palette.jsx must pass hard-rules scanner')
  })

  it('passes hard-rules scanner across all Track D1 backend files', () => {
    for (const file of [TELEMETRY_STORE_PATH, TELEMETRY_PATH, COMPOSE_PATH]) {
      const text = fs.readFileSync(file, 'utf8')
      assert.deepEqual(scanText(text), [], `${path.basename(file)} must pass hard-rules scanner`)
    }
  })
})
