import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApiRouter } from '../lib/api/router.js'
import {
  DEFAULT_GUARD_POLICY,
  GuardEngine,
  createGuardEngine,
  normalizeGuardPolicy,
} from '../lib/fleet/guard-engine.js'
import { domain as guardsDomain, registerRoutes as registerGuardRoutes } from '../lib/api/routes/guards.js'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'

function collectTree(node, out = { tags: [], texts: [], props: [] }) {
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
    if (typeof node.type === 'string') out.tags.push(node.type)
    if (node.props) {
      out.props.push({ type: node.type, props: node.props })
      collectTree(node.props.children, out)
    }
  }
  return out
}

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
        props: { ...element.props, children: renderTree(element.props.children, depth + 1) },
      }
    }
  }
  return element
}

function mockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v },
    writeHead(code, headers = {}) {
      this.statusCode = code
      for (const [k, v] of Object.entries(headers)) this.headers[k.toLowerCase()] = v
    },
    end(chunk = '') { this.body += String(chunk || '') },
  }
  return res
}

async function invokeRoute(router, method, urlPath, bodyObj = null) {
  const raw = bodyObj !== null ? JSON.stringify(bodyObj) : ''
  const req = {
    method,
    url: urlPath,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      if (raw) yield Buffer.from(raw, 'utf8')
    },
  }
  const res = mockRes()
  await router.dispatch(req, res)
  return {
    status: res.statusCode,
    json: res.body ? JSON.parse(res.body) : null,
  }
}

describe('V23 GuardEngine — Policy Persistence & Guard Evaluation', () => {
  it('persists policy atomically with 0o600 permissions and reloads cleanly', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v23-guards-'))
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const guardsPath = path.join(tmpDir, 'guards.json')

    const engine = createGuardEngine({ guardsPath })
    assert.deepEqual(engine.getPolicy(), normalizeGuardPolicy(DEFAULT_GUARD_POLICY))

    const saved = await engine.savePolicy({
      dailyBudgetUsd: 80,
      sessionBudgetUsd: 8,
      teamBudgetUsd: 25,
      autoPauseOnBudget: true,
      contextSpikePct: 90,
      stallThresholdSec: 180,
      toolLoopThreshold: 4,
      trustedPatterns: ['git status', 'bun test', 'git status'],
    })
    assert.equal(saved.dailyBudgetUsd, 80)
    assert.equal(saved.autoPauseOnBudget, true)
    assert.deepEqual(saved.trustedPatterns, ['git status', 'bun test'])

    const stat = fs.statSync(guardsPath)
    assert.equal(stat.mode & 0o777, 0o600)

    const reloaded = new GuardEngine({ guardsPath })
    assert.equal(reloaded.getPolicy().dailyBudgetUsd, 80)
    assert.equal(reloaded.getPolicy().stallThresholdSec, 180)
    assert.equal(reloaded.getPolicy().toolLoopThreshold, 4)
  })

  it('evaluates session/team/daily budgets, context spikes, tool loops, and stalled agents', () => {
    const now = 1_700_000_500_000
    const engine = createGuardEngine({
      guardsPath: path.join(os.tmpdir(), `nonexistent-${Date.now()}.json`),
      initialPolicy: {
        dailyBudgetUsd: 15,
        sessionBudgetUsd: 5,
        teamBudgetUsd: 10,
        autoPauseOnBudget: true,
        contextSpikePct: 85,
        stallThresholdSec: 120,
        toolLoopThreshold: 3,
      },
    })

    const panes = [
      {
        id: 'dsh:s1',
        title: 'Backend Refactor',
        teamId: 'team-alpha',
        status: 'working',
        outputAt: now - 200_000,
        metrics: { costUsd: 6.5, context: { percent: 92 }, toolLoopCount: 4 },
        recentActivities: ['edit lib/a.js', 'run test failed'],
      },
      {
        id: 'acp:s2',
        title: 'Frontend Polish',
        teamId: 'team-alpha',
        status: 'working',
        outputAt: now - 10_000,
        metrics: { costUsd: 9.2, context: { percent: 45 } },
      },
    ]
    const teams = [{ id: 'team-alpha', name: '核心交付编队' }]

    const result = engine.evaluateGuards({ panes, teams, anomalies: [], now })
    const categories = new Set(result.alerts.map((a) => a.category))
    assert.ok(categories.has('budget'))
    assert.ok(categories.has('context'))
    assert.ok(categories.has('loop'))
    assert.ok(categories.has('stall'))

    assert.equal(result.budgetSummary.dailySpentUsd, 15.7)
    assert.equal(result.budgetSummary.overBudgetSessions.length, 2)
    assert.equal(result.budgetSummary.overBudgetTeams.length, 1)
    assert.equal(result.budgetSummary.overBudgetTeams[0].teamId, 'team-alpha')

    const dailyAlert = result.alerts.find((a) => a.id === 'guard:budget:daily')
    assert.equal(dailyAlert.severity, 'critical')
    const teamAlert = result.alerts.find((a) => a.id === 'guard:budget:team:team-alpha')
    assert.equal(teamAlert.recommendedAction, 'pause-team')
    const ctxAlert = result.alerts.find((a) => a.category === 'context')
    assert.equal(ctxAlert.recommendedAction, 'compact')
  })

  it('aggregates unified inbox items, tags low-risk read-only commands, and rejects chained shell commands', () => {
    const now = 1_700_000_500_000
    const engine = createGuardEngine({
      guardsPath: path.join(os.tmpdir(), `nonexistent-${Date.now()}-2.json`),
    })

    const panes = [
      {
        id: 'dsh:safe',
        title: 'Safe Inspector',
        status: 'blocked',
        pendingPermission: { id: 'p1', command: 'git status --short', createdAt: now - 5000 },
      },
      {
        id: 'herdr:danger',
        title: 'Chained Command',
        status: 'blocked',
        pendingPermission: { id: 'p2', command: 'git status && rm -rf /tmp/x', createdAt: now - 4000 },
      },
      {
        id: 'acp:ask1',
        title: 'Architect Agent',
        status: 'working',
        pendingElicitation: { id: 'e1', prompt: 'Should we keep legacy API compatibility?', createdAt: now - 3000 },
      },
    ]
    const bots = [
      {
        id: 'bot-ci',
        name: 'GitHub CI Bot',
        frames: [
          { id: 'f1', kind: 'card', card: { title: '发布审批', summary: '确认部署到 3082', actions: [{ id: 'approve', label: '批准' }] } },
          { id: 'f2', kind: 'card', resolvedAction: 'approve', card: { title: '已处理卡片' } },
        ],
      },
    ]
    const conflicts = [{ file: 'src/fleet/monitor-view.jsx', actors: [{ paneId: 'dsh:safe' }, { paneId: 'acp:ask1' }] }]

    const inbox = engine.buildUnifiedInbox({ panes, bots, conflicts, now })
    assert.equal(inbox.ok, true)
    assert.equal(inbox.counts.approval, 3)
    assert.equal(inbox.counts.botCard, 1)
    assert.equal(inbox.counts.conflict, 1)
    assert.equal(inbox.counts.lowRisk, 1)

    const safeItem = inbox.items.find((i) => i.paneId === 'dsh:safe' && i.kind === 'approval')
    const dangerItem = inbox.items.find((i) => i.paneId === 'herdr:danger' && i.kind === 'approval')
    assert.equal(safeItem.lowRisk, true)
    assert.equal(dangerItem.lowRisk, false)
  })

  it('dispatches resolveInboxItem and batchResolveLowRisk across service, acp, botProvider, and teams', async () => {
    const engine = createGuardEngine({
      guardsPath: path.join(os.tmpdir(), `nonexistent-${Date.now()}-3.json`),
    })
    const calls = []
    const deps = {
      service: {
        act: async (req) => { calls.push(['service.act', req]); return { ok: true } },
      },
      acp: {
        respondPermission: async (sid, payload) => { calls.push(['acp.perm', sid, payload]); return { ok: true } },
        respondElicitation: async (sid, payload) => { calls.push(['acp.elic', sid, payload]); return { ok: true } },
      },
      botProvider: {
        handleCardAction: async (botId, payload) => { calls.push(['bot.card', botId, payload]); return { ok: true } },
      },
      teams: {
        performAction: async (teamId, action) => { calls.push(['teams.act', teamId, action]); return { ok: true } },
      },
    }

    const items = [
      { id: 'i1', kind: 'approval', engine: 'dsh', paneId: 'dsh:1', lowRisk: true },
      { id: 'i2', kind: 'approval', engine: 'acp', paneId: 'acp:2', sessionId: '2', lowRisk: true },
      { id: 'i3', kind: 'approval', engine: 'acp', paneId: 'acp:3', sessionId: '3', isElicitation: true, elicitationId: 'el1', lowRisk: false },
      { id: 'i4', kind: 'bot-card', botId: 'bot-1', frameId: 'fr-1', actions: [{ id: 'approve' }], lowRisk: false },
      { id: 'i5', kind: 'guard', teamId: 'team-1', lowRisk: false },
    ]

    const batchRes = await engine.batchResolveLowRisk(items, deps)
    assert.equal(batchRes.ok, true)
    assert.equal(batchRes.resolvedCount, 2)

    await engine.resolveInboxItem(items[2], { action: 'answer', answer: 'Yes, keep compat' }, deps)
    await engine.resolveInboxItem(items[3], { action: 'resolve-card' }, deps)
    await engine.resolveInboxItem(items[4], { action: 'pause-team' }, deps)
    const disRes = await engine.resolveInboxItem(items[4], { action: 'dismiss' }, deps)
    assert.equal(disRes.ok, true)
    assert.equal(engine.isDismissed('i5'), true)

    assert.equal(calls[0][0], 'service.act')
    assert.equal(calls[1][0], 'acp.perm')
    assert.equal(calls[2][0], 'acp.elic')
    assert.equal(calls[3][0], 'bot.card')
    assert.equal(calls[4][0], 'teams.act')
    assert.equal(calls[4][2], 'pause')
  })
})

describe('V23 Guards HTTP Routes (`lib/api/routes/guards.js`)', () => {
  it('handles GET/POST /inbox and /guards/policy and enforces read-only 403', async (t) => {
    assert.equal(guardsDomain, 'guards')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v23-routes-'))
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    let writeMode = 'all'
    const acted = []
    const deps = {
      guardsPath: path.join(tmpDir, 'guards.json'),
      service: {
        state: () => ({
          policy: { write: writeMode },
          panes: [
            {
              id: 'dsh:p1',
              title: 'Safe Worker',
              status: 'blocked',
              pendingPermission: { id: 'perm-1', command: 'bun test' },
              metrics: { costUsd: 1.2 },
            },
          ],
        }),
        act: async (req) => { acted.push(req); return { ok: true } },
      },
      teams: { snapshot: () => ({ teams: [] }) },
      botProvider: { listBots: () => [] },
    }

    const router = createApiRouter({ routes: registerGuardRoutes(deps) })

    // GET /plugin/fleet/inbox
    const inboxRes = await invokeRoute(router, 'GET', '/plugin/fleet/inbox')
    assert.equal(inboxRes.status, 200)
    assert.equal(inboxRes.json.ok, true)
    assert.equal(inboxRes.json.counts.total, 1)
    assert.equal(inboxRes.json.counts.lowRisk, 1)

    // GET /plugin/fleet/guards/policy
    const polGet = await invokeRoute(router, 'GET', '/plugin/fleet/guards/policy')
    assert.equal(polGet.status, 200)
    assert.equal(polGet.json.policy.dailyBudgetUsd, 50)

    // POST /plugin/fleet/guards/policy
    const polPost = await invokeRoute(router, 'POST', '/plugin/fleet/guards/policy', {
      dailyBudgetUsd: 120,
      sessionBudgetUsd: 12,
    })
    assert.equal(polPost.status, 200)
    assert.equal(polPost.json.policy.dailyBudgetUsd, 120)

    // POST /plugin/fleet/inbox/resolve (batchLowRisk)
    const batchRes = await invokeRoute(router, 'POST', '/plugin/fleet/inbox/resolve', {
      batchLowRisk: true,
    })
    assert.equal(batchRes.status, 200)
    assert.equal(batchRes.json.resolvedCount, 1)
    assert.equal(acted.length, 1)

    // Read-only write policy enforcement -> 403
    writeMode = 'read-only'
    const deniedPolicy = await invokeRoute(router, 'POST', '/plugin/fleet/guards/policy', { dailyBudgetUsd: 10 })
    assert.equal(deniedPolicy.status, 403)
    const deniedResolve = await invokeRoute(router, 'POST', '/plugin/fleet/inbox/resolve', { batchLowRisk: true })
    assert.equal(deniedResolve.status, 403)
  })
})

describe('V23 UnifiedInboxDrawer Rendering & Hard Rules', () => {
  it('bundles and renders UnifiedInboxDrawer with header, filter tabs, low-risk action, and compact diff', { skip: !hasBun }, async () => {
    const react = {
      ...permissiveReact(),
      useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
      useMemo: (fn) => fn(),
      useCallback: (fn) => fn,
      useRef: (v) => ({ current: v }),
      useEffect: () => {},
      useId: () => 'v23-id',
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

    const entry = path.join(ROOT, 'src/features/monitor/unified-inbox-drawer.jsx')
    const built = build(['--entry', entry, '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    const mod = simulateLoader(built.code, seeds).plugin
    const { UnifiedInboxDrawer } = mod

    const tree = renderTree(react.createElement(UnifiedInboxDrawer, {
      open: true,
      panes: [
        {
          id: 'dsh:p1',
          title: 'Diff Session',
          status: 'blocked',
          pendingPermission: {
            id: 'perm-diff',
            command: 'git diff',
            diff: 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-old\n+new\n',
          },
          metrics: { costUsd: 6.2 },
        },
      ],
      anomalies: [],
      conflicts: [{ file: 'src/a.js', detail: '写冲突' }],
    }))
    const collected = collectTree(tree)
    const fullText = collected.texts.join(' ')

    assert.match(fullText, /统一审批与护栏中心/)
    assert.match(fullText, /一键放行低风险/)
    assert.match(fullText, /护栏策略/)
    assert.match(fullText, /审批与提问/)
    assert.match(fullText, /护栏告警/)
    assert.match(fullText, /写入冲突/)
    assert.equal(collected.tags.includes('select'), false, 'must not render native <select>')
  })

  it('enforces V23 hard rules on unified-inbox-drawer.jsx and monitor-view.jsx', () => {
    const files = [
      path.join(ROOT, 'src/features/monitor/unified-inbox-drawer.jsx'),
      path.join(ROOT, 'src/fleet/monitor-view.jsx'),
    ]
    const emojiRe = /[\u{1F000}-\u{1FAFF}]/u
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8')
      assert.equal(/\bfetch\s*\(/.test(src), false, `${file} must not call raw fetch()`)
      assert.equal(src.includes('/plugin/fleet/'), false, `${file} must not contain hardcoded /plugin/fleet/ strings`)
      assert.equal(/<select\b/i.test(src), false, `${file} must not contain native <select>`)
      assert.equal(/backdrop-filter|backdropFilter/.test(src), false, `${file} must not use backdrop-filter`)
      assert.equal(emojiRe.test(src), false, `${file} must not contain UI emoji`)
      assert.equal(/--dsw-/.test(src), false, `${file} must not contain --dsw-*`)
    }
  })
})
