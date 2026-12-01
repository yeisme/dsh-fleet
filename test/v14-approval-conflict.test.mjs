import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  detectWorktreeConflicts,
  parsePorcelainDirtyFiles,
  resolveGitRepoSync,
} from '../lib/fleet/conflict-radar.js'
import { collectApiRoutes } from '../lib/api/routes/index.js'
import { registerRoutes as registerConflictRoutes } from '../lib/api/routes/conflicts.js'
import { createConflictsDomain } from '../src/sdk/domains/conflicts.js'
import { createFleetApiClient } from '../src/sdk/fleet-api-client.js'
import { HttpAdapter } from '../src/sdk/adapters/http.js'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'
import { scanText } from './helpers/hard-rules.mjs'

function makeSeedStubs() {
  const react = permissiveReact()
  react.memo = (comp, areEqual) => Object.assign(comp, { $$memo: true, compare: areEqual })
  return {
    ...Object.fromEntries(SEEDS.map((spec) => [spec, {}])),
    react,
    'react/jsx-runtime': {
      jsx: (type, props, key) => ({ type, props: props || {}, key }),
      jsxs: (type, props, key) => ({ type, props: props || {}, key }),
      Fragment: Symbol.for('react.fragment'),
    },
    'react-dom': { createPortal: (node) => ({ $$portal: true, node }) },
    '@tanstack/react-virtual': { useVirtualizer: () => ({}) },
  }
}

describe('Cross-Worktree Conflict Radar (detectWorktreeConflicts)', () => {
  it('detects same-repo concurrent edits across >= 2 distinct worktrees with severity and sorted shape', () => {
    const panes = [
      {
        id: 'w1:p1',
        sessionTitle: 'Track A Auth',
        cwd: '/srv/repos/fleet/.worktrees/feat-auth',
        branch: 'feat/auth',
        worktree: 'feat-auth',
        status: 'working',
        agent: { kind: 'claude' },
      },
      {
        id: 'w1:p2',
        sessionTitle: 'Track B Session',
        cwd: '/srv/repos/fleet/.worktrees/feat-session',
        branch: 'feat/session',
        worktree: 'feat-session',
        status: 'working',
        agent: { kind: 'codex' },
      },
      {
        id: 'w1:p3',
        sessionTitle: 'Track C Docs',
        cwd: '/srv/repos/fleet/.worktrees/feat-docs',
        branch: 'feat/docs',
        worktree: 'feat-docs',
        status: 'idle',
        agent: { kind: 'agy' },
      },
    ]

    const dirtyByPane = {
      'w1:p1': ['./src/app.js', 'src/shared.js', 'src/only-a.js'],
      'w1:p2': ['src/app.js', 'src/only-b.js'],
      'w1:p3': ['src/shared.js', 'README.md'],
    }

    const res = detectWorktreeConflicts(panes, {
      resolveRepoKey: () => '/srv/repos/fleet',
      getDirtyFiles: (pane) => dirtyByPane[pane.id] ?? [],
    })

    assert.equal(res.ok, true)
    assert.equal(res.checkedWorktrees, 3)
    assert.equal(res.conflictCount, 2)
    assert.equal(res.conflicts.length, 2)

    // High-severity conflict (two active 'working' writers) sorts first
    const [high, medium] = res.conflicts
    assert.equal(high.repoRoot, '/srv/repos/fleet')
    assert.equal(high.repoName, 'fleet')
    assert.equal(high.file, 'src/app.js')
    assert.equal(high.severity, 'high')
    assert.ok(high.id.startsWith('conflict:'))
    assert.deepEqual(
      high.panes.map((p) => p.paneId),
      ['w1:p1', 'w1:p2'],
    )
    assert.equal(high.panes[0].label, 'Track A Auth')
    assert.equal(high.panes[0].branch, 'feat/auth')
    assert.equal(high.panes[0].worktree, 'feat-auth')
    assert.equal(high.panes[0].agentKind, 'claude')

    // Medium-severity conflict (one working + one idle)
    assert.equal(medium.file, 'src/shared.js')
    assert.equal(medium.severity, 'medium')
    assert.deepEqual(
      medium.panes.map((p) => p.paneId),
      ['w1:p1', 'w1:p3'],
    )
  })

  it('does NOT report conflicts across different repos, same worktree, remote panes, or offline panes', () => {
    const panes = [
      // Repo A vs Repo B both modifying src/index.js -> different repos, zero collision
      { id: 'p-repo-a', cwd: '/srv/repos/alpha', branch: 'main', status: 'working', agent: { kind: 'claude' } },
      { id: 'p-repo-b', cwd: '/srv/repos/beta', branch: 'main', status: 'working', agent: { kind: 'codex' } },
      // Second pane in the EXACT same worktree /srv/repos/alpha -> same worktree, no false positive
      { id: 'p-repo-a-tab2', cwd: '/srv/repos/alpha', branch: 'main', status: 'idle', agent: null },
      // Remote pane & offline pane -> must be excluded
      { id: 'm:s101:p1', isRemote: true, machine: 's101', cwd: '/srv/repos/alpha/.worktrees/wt-r', status: 'working', agent: { kind: 'claude' } },
      { id: 'p-offline', cwd: '/srv/repos/alpha/.worktrees/wt-off', status: 'offline', agent: { kind: 'codex' } },
    ]

    const res = detectWorktreeConflicts(panes, {
      resolveRepoKey: (pane) => (pane.cwd.includes('/beta') ? '/srv/repos/beta' : '/srv/repos/alpha'),
      getDirtyFiles: () => ['src/index.js'],
    })

    assert.equal(res.ok, true)
    assert.equal(res.checkedWorktrees, 2)
    assert.equal(res.conflictCount, 0)
    assert.deepEqual(res.conflicts, [])
  })

  it('parses git status --porcelain=v1 output including renames and quoted paths', () => {
    const porcelain = [
      '## feat/radar...origin/feat/radar',
      ' M src/app.js',
      'A  src/new-file.js',
      'R  src/old.js -> src/renamed.js',
      '?? "docs/my file.md"',
      '!! ignored.log',
    ].join('\n')

    assert.deepEqual(parsePorcelainDirtyFiles(porcelain), [
      'src/app.js',
      'src/new-file.js',
      'src/renamed.js',
      'docs/my file.md',
    ])
  })

  it('resolves real linked Git worktrees on disk and detects live same-file collisions', async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-conflict-radar-'))
    const mainRepo = path.join(tmpBase, 'demo-repo')
    const wtA = path.join(tmpBase, 'wt-a')
    const wtB = path.join(tmpBase, 'wt-b')
    const git = (cwd, args) => execFileSync('git', args, { cwd, stdio: 'pipe' })

    try {
      fs.mkdirSync(mainRepo, { recursive: true })
      git(mainRepo, ['init', '-b', 'main'])
      git(mainRepo, ['config', 'user.email', 'test@example.invalid'])
      git(mainRepo, ['config', 'user.name', 'Fleet Test'])
      fs.mkdirSync(path.join(mainRepo, 'src'), { recursive: true })
      fs.writeFileSync(path.join(mainRepo, 'src/shared.js'), 'export const v = 1\n')
      git(mainRepo, ['add', '.'])
      git(mainRepo, ['commit', '-m', 'init'])

      git(mainRepo, ['worktree', 'add', '-b', 'feat-a', wtA])
      git(mainRepo, ['worktree', 'add', '-b', 'feat-b', wtB])

      // Modify the exact same relative file in both linked worktrees
      fs.writeFileSync(path.join(wtA, 'src/shared.js'), 'export const v = 2\n')
      fs.writeFileSync(path.join(wtB, 'src/shared.js'), 'export const v = 3\n')

      const infoA = resolveGitRepoSync(wtA)
      const infoB = resolveGitRepoSync(wtB)
      assert.ok(infoA && infoB)
      assert.equal(infoA.repoKey, infoB.repoKey)
      assert.equal(infoA.repoName, 'demo-repo')
      assert.notEqual(infoA.worktreeRoot, infoB.worktreeRoot)

      const report = await detectWorktreeConflicts([
        { id: 'wt:a', label: 'Worker A', cwd: wtA, branch: 'feat-a', status: 'working', agent: { kind: 'claude' } },
        { id: 'wt:b', label: 'Worker B', cwd: wtB, branch: 'feat-b', status: 'blocked', agent: { kind: 'codex' } },
      ])

      assert.equal(report.ok, true)
      assert.equal(report.checkedWorktrees, 2)
      assert.equal(report.conflictCount, 1)
      assert.equal(report.conflicts[0].repoName, 'demo-repo')
      assert.equal(report.conflicts[0].file, 'src/shared.js')
      assert.equal(report.conflicts[0].severity, 'high')
      assert.deepEqual(
        report.conflicts[0].panes.map((p) => p.paneId),
        ['wt:a', 'wt:b'],
      )
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true })
    }
  })
})

describe('/plugin/fleet/conflicts API route & SDK conflicts/batch wiring', () => {
  it('registers GET /plugin/fleet/conflicts in collectApiRoutes and enriches panes via sessionBriefEngine', async () => {
    const routes = collectApiRoutes({})
    const route = routes.find((r) => r.method === 'GET' && r.path === '/plugin/fleet/conflicts')
    assert.ok(route, 'GET /plugin/fleet/conflicts must be registered in lib/api/routes/index.js')

    const mockDeps = {
      service: {
        state: () => ({
          panes: [
            { id: 'p1', cwd: '/srv/repos/app/.worktrees/wt1', status: 'working', agent: { kind: 'claude' } },
            { id: 'p2', cwd: '/srv/repos/app/.worktrees/wt2', status: 'working', agent: { kind: 'codex' } },
          ],
        }),
      },
      sessionBriefEngine: {
        getCachedBrief: (id) => ({
          sessionTitle: id === 'p1' ? 'API Auth' : 'API Router',
          branch: id === 'p1' ? 'feat/auth' : 'feat/router',
          worktree: id === 'p1' ? 'wt1' : 'wt2',
        }),
        getCachedGitMeta: () => ({ repoRoot: '/srv/repos/app' }),
      },
      resolveRepoKey: () => '/srv/repos/app',
      getDirtyFiles: () => ['lib/api/router.js'],
    }

    const [conflictRoute] = registerConflictRoutes(mockDeps)
    const res = await conflictRoute.handler({ url: new URL('http://localhost/plugin/fleet/conflicts') })
    assert.equal(res.ok, true)
    assert.equal(res.checkedWorktrees, 2)
    assert.equal(res.conflictCount, 1)
    assert.equal(res.conflicts[0].file, 'lib/api/router.js')
    assert.equal(res.conflicts[0].panes[0].label, 'API Auth')
    assert.equal(res.conflicts[0].panes[0].branch, 'feat/auth')
    assert.equal(typeof res.checkedAt, 'number')
  })

  it('wires conflicts.getConflicts() and batch.runBatch() in FleetApiClient + HttpAdapter', async () => {
    const calls = []
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET', body: init.body })
      if (url.includes('/conflicts')) {
        return {
          status: 200,
          headers: new Headers(),
          json: async () => ({
            ok: true,
            checkedWorktrees: 2,
            conflictCount: 1,
            conflicts: [{ id: 'c1', repoRoot: '/srv/r', repoName: 'r', file: 'src/x.js', severity: 'high', panes: [] }],
          }),
        }
      }
      if (url.endsWith('/batch')) {
        return {
          status: 200,
          headers: new Headers(),
          json: async () => ({ ok: true, results: [{ paneId: 'p1', ok: true }] }),
        }
      }
      return { status: 200, headers: new Headers(), json: async () => ({ ok: true }) }
    }

    const adapter = new HttpAdapter({ baseUrl: '/plugin/fleet', fetchImpl })
    const client = createFleetApiClient({ adapter })

    assert.deepEqual(Object.keys(createConflictsDomain(adapter)), ['getConflicts'])
    assert.equal(typeof client.conflicts.getConflicts, 'function')

    const c1 = await client.conflicts.getConflicts()
    assert.equal(c1.ok, true)
    assert.equal(c1.conflictCount, 1)
    assert.equal(calls.at(-1).url, '/plugin/fleet/conflicts')

    // Second immediate read hits L0 cache
    const c2 = await client.conflicts.getConflicts()
    assert.deepEqual(c2, c1)
    assert.equal(calls.length, 1)

    // Forced scan bypasses L0 cache and passes ?force=1
    await client.conflicts.getConflicts({ force: true })
    assert.equal(calls.at(-1).url, '/plugin/fleet/conflicts?force=1')

    // Batch execution hits POST /plugin/fleet/batch with confirm: true
    const batchRes = await client.batch.runBatch({ action: 'prompt', paneIds: ['p1', 'p2'], text: 'git status' })
    assert.equal(batchRes.ok, true)
    assert.equal(calls.at(-1).url, '/plugin/fleet/batch')
    assert.equal(calls.at(-1).method, 'POST')
    assert.deepEqual(JSON.parse(calls.at(-1).body), {
      action: 'prompt',
      paneIds: ['p1', 'p2'],
      text: 'git status',
      dryRun: false,
      confirm: true,
    })
  })
})

describe('ApprovalInboxModal, Roster Batch Control & FleetView Wiring', { skip: !hasBun && 'bun is not installed' }, () => {
  it('bundles and validates ApprovalInboxModal pure exports (collectBlockedPanes & buildApprovalAction)', () => {
    const built = build(['--entry', path.join(ROOT, 'src/fleet/approval-inbox.jsx'), '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    const { plugin: mod } = simulateLoader(built.code, makeSeedStubs(), { fileName: 'approval-inbox.js' })

    assert.equal(typeof mod.ApprovalInboxModal, 'function')
    assert.equal(typeof mod.collectBlockedPanes, 'function')
    assert.equal(typeof mod.buildApprovalAction, 'function')
    assert.equal(typeof mod.isAcpPane, 'function')

    const blocked = mod.collectBlockedPanes([
      { id: 'w1:p2', status: 'blocked', stateSince: 200, revision: 7, agent: { kind: 'claude' }, summary: 'Run npm test?', branch: 'feat/b', writable: true },
      { id: 'acp:s1', status: 'blocked', stateSince: 100, revision: 3, agent: { kind: 'codex' }, pendingPermission: { requestId: 'req-9', command: 'rm -rf dist' }, writable: true },
      { id: 'w1:p3', status: 'working', agent: { kind: 'claude' } },
      { id: 'w1:sh', status: 'blocked', agent: null },
    ])

    assert.equal(blocked.length, 2)
    assert.equal(blocked[0].paneId, 'acp:s1', 'oldest waiting approval sorts first')
    assert.equal(blocked[0].isAcp, true)
    assert.match(blocked[0].preview, /rm -rf dist/)
    assert.equal(blocked[1].paneId, 'w1:p2')
    assert.equal(blocked[1].isAcp, false)

    const acpAllow = mod.buildApprovalAction(blocked[0], 'allow')
    assert.equal(acpAllow.transport, 'acp')
    assert.equal(acpAllow.decision, 'allow_once')
    assert.equal(acpAllow.requestId, 'req-9')

    const herdrDeny = mod.buildApprovalAction(blocked[1], 'deny')
    assert.equal(herdrDeny.transport, 'herdr')
    assert.deepEqual(JSON.parse(JSON.stringify(herdrDeny.act)), { verb: 'keys', pane: 'w1:p2', keys: ['n'], expectRevision: 7 })
  })

  it('bundles and validates Roster batch exports while preserving RosterRow memoization & windowing', () => {
    const built = build(['--entry', path.join(ROOT, 'src/fleet/roster.jsx'), '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    const { plugin: mod } = simulateLoader(built.code, makeSeedStubs(), { fileName: 'roster.js' })

    assert.equal(typeof mod.Roster, 'function')
    assert.equal(typeof mod.RosterRow, 'function')
    assert.equal(mod.ROSTER_WINDOW_THRESHOLD, 48)
    assert.equal(typeof mod.areRosterRowPropsEqual, 'function')
    assert.equal(typeof mod.computeRosterWindow, 'function')
    assert.equal(typeof mod.buildBatchPayload, 'function')

    const baseProps = {
      pane: { id: 'p1', status: 'working', revision: 1, title: 'A', stateSince: 1000, agent: { kind: 'claude' } },
      selected: false,
      pinned: false,
      editing: false,
      titleOverride: null,
      inTree: false,
      treeNodeId: null,
      treeFocused: false,
      batchMode: false,
      batchSelected: false,
      now: 2000,
      seen: {},
    }
    assert.equal(mod.areRosterRowPropsEqual(baseProps, { ...baseProps }), true)
    assert.equal(mod.areRosterRowPropsEqual(baseProps, { ...baseProps, batchMode: true }), false)
    assert.equal(mod.areRosterRowPropsEqual(baseProps, { ...baseProps, batchMode: true, batchSelected: true }), false)

    const payload = mod.buildBatchPayload('prompt', ['p1', 'p2', 'p1'], { text: '  run check  ' })
    assert.deepEqual(JSON.parse(JSON.stringify(payload)), { action: 'prompt', paneIds: ['p1', 'p2'], confirm: true, text: 'run check' })
  })

  it('verifies UI wiring across approval-inbox.jsx, roster.jsx, and fleet-view-impl.jsx', () => {
    const inboxSrc = fs.readFileSync(path.join(ROOT, 'src/fleet/approval-inbox.jsx'), 'utf8')
    const rosterSrc = fs.readFileSync(path.join(ROOT, 'src/fleet/roster.jsx'), 'utf8')
    const viewSrc = fs.readFileSync(path.join(ROOT, 'src/app/fleet-view-impl.jsx'), 'utf8')

    // ApprovalInboxModal required elements & icons
    for (const token of [
      'IconShield',
      'IconGitConflict',
      'IconCheckCircle',
      'IconXCircle',
      'AgentGlyph',
      'FileTypeIcon',
      '待审批队列',
      'Worktree 冲突雷达',
      '允许 (y)',
      '拒绝 (n)',
      '定位会话',
      'onOpenDiff',
    ]) {
      assert.ok(inboxSrc.includes(token), `approval-inbox.jsx must include ${token}`)
    }

    // Roster multi-select batch control
    for (const token of [
      'IconCheck',
      'IconQueue',
      '批量',
      '广播指令',
      '批量中断',
      '批量隐藏',
      '取消',
      'api?.batch?.runBatch',
      'api?.workspaceSync?.hideItem',
      'onBatchAction',
      'onBatchHide',
    ]) {
      assert.ok(rosterSrc.includes(token), `roster.jsx must include ${token}`)
    }

    // FleetView integration
    for (const token of [
      'ApprovalInboxModal',
      'conflicts: externalConflicts',
      'onOpenApprovalInbox',
      'data-fleet-approval-inbox-trigger',
      '⌘⇧A',
      'e.shiftKey',
      'onBatchAction={handleBatchAction}',
      'onBatchHide={handleBatchHide}',
      'onOpenDiff=',
    ]) {
      assert.ok(viewSrc.includes(token), `fleet-view-impl.jsx must include ${token}`)
    }
  })
})

describe('Track C Hard-Rule Compliance', () => {
  it('enforces all hard rules across all Track C owned files', () => {
    const emojiRe = /[\u{1F000}-\u{1FAFF}]/u
    const stateDoneRe = new RegExp(['state', 'done'].join('-'))
    const personalPathRe = new RegExp(['/', 'Users', '/[A-Za-z0-9._-]+|/', 'home', '/[A-Za-z0-9._-]+'].join(''))

    const ownedFiles = [
      'lib/fleet/conflict-radar.js',
      'lib/api/routes/conflicts.js',
      'lib/api/routes/index.js',
      'src/sdk/domains/conflicts.js',
      'src/sdk/domains/index.js',
      'src/sdk/fleet-api-client.js',
      'src/sdk/adapters/http.js',
      'src/fleet/approval-inbox.jsx',
      'src/fleet/roster.jsx',
      'src/app/fleet-view-impl.jsx',
    ]

    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      assert.deepEqual(scanText(src), [], `${rel}: hard-rules scanner violations`)
      assert.equal(src.includes('<select'), false, `${rel}: native <select> forbidden`)
      assert.equal(/backdropFilter|backdrop-filter/i.test(src), false, `${rel}: backdrop-filter forbidden`)
      assert.equal(emojiRe.test(src), false, `${rel}: UI emoji forbidden`)
      assert.equal(stateDoneRe.test(src), false, `${rel}: state-done token forbidden`)
      assert.equal(src.includes('--dsw-'), false, `${rel}: --dsw-* token forbidden outside 00-tokens.css`)
      assert.equal(personalPathRe.test(src), false, `${rel}: personal path leak forbidden`)

      if (rel.startsWith('src/') && !rel.startsWith('src/sdk/')) {
        assert.equal(/\bfetch\s*\(/.test(src), false, `${rel}: bare fetch outside src/sdk/`)
        assert.equal(/\bEventSource\b/.test(src), false, `${rel}: EventSource outside src/sdk/`)
        assert.equal(/\/plugin\/fleet\//.test(src), false, `${rel}: route literal outside src/sdk/`)
      }
    }

    // Verify shell: false on subprocess spawn in conflict-radar.js
    const radarSrc = fs.readFileSync(path.join(ROOT, 'lib/fleet/conflict-radar.js'), 'utf8')
    assert.match(radarSrc, /shell:\s*false/, 'conflict-radar.js must enforce shell: false')
    assert.doesNotMatch(radarSrc, /shell:\s*true/, 'conflict-radar.js must never use shell: true')
  })
})
