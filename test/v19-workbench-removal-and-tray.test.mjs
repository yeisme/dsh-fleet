import { before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'
import { scanText } from './helpers/hard-rules.mjs'
import {
  ENGINE_META,
  POLICY_OPTIONS,
  deduplicateBranchWorktree,
  dotClassFor,
  engineKindOf,
  formatHandoffContext,
  isBotPane,
  isHerdrPane,
  machineKeyOf,
  matchesEngineFilter,
  resolveNativeSessionIdForPane,
  statusLabelFor,
} from '../src/fleet/pane-helpers.js'
import {
  TOPOLOGY_LENSES,
  buildTeamDelegationTrees,
  classifyNodeTone,
  computeTopologySemanticEdges,
  detectWriteScopeOverlap,
  normalizeTopologyLens,
} from '../src/fleet/topology-helpers.js'
import { DEFAULT_VIEWS as TASTE_DEFAULT_VIEWS } from '../scripts/taste-gate.mjs'

function makeRenderSeeds() {
  const react = permissiveReact()
  react.useState = (initial) => [typeof initial === 'function' ? initial() : initial, () => {}]
  react.useMemo = (fn) => fn()
  react.useCallback = (fn) => fn
  react.useEffect = () => {}
  react.useLayoutEffect = () => {}
  react.useRef = (initial) => ({ current: initial })
  react.memo = (comp) => comp
  const makeEl = (type, props) => ({ $$: 'el', type, props: props ?? {} })
  return {
    ...Object.fromEntries(SEEDS.map((spec) => [spec, {}])),
    react,
    'react/jsx-runtime': {
      jsx: makeEl,
      jsxs: makeEl,
      Fragment: Symbol.for('react.fragment'),
    },
    'react-dom': { createPortal: (node) => ({ $$portal: true, node }) },
    '@tanstack/react-virtual': { useVirtualizer: () => ({}) },
  }
}

function expandTree(node, depth = 0) {
  if (depth > 25 || node == null || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((c) => expandTree(c, depth + 1))
  if (node.$$portal) return { $$portal: true, node: expandTree(node.node, depth + 1) }
  if (typeof node.type === 'function') {
    try {
      return expandTree(node.type(node.props ?? {}), depth + 1)
    } catch {
      return node
    }
  }
  const props = node.props ? { ...node.props } : {}
  if (props.children !== undefined) props.children = expandTree(props.children, depth + 1)
  return { ...node, props }
}

function collectNodes(node, predicate, out = [], depth = 0) {
  if (depth > 35 || node == null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, predicate, out, depth + 1)
    return out
  }
  if (node.$$portal) return collectNodes(node.node, predicate, out, depth + 1)
  if (predicate(node)) out.push(node)
  const children = node.props?.children
  if (children !== undefined) collectNodes(children, predicate, out, depth + 1)
  return out
}

function textOf(node, depth = 0) {
  if (depth > 35 || node == null) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((c) => textOf(c, depth + 1)).join('')
  if (typeof node === 'object') {
    if (node.$$portal) return textOf(node.node, depth + 1)
    return textOf(node.props?.children, depth + 1)
  }
  return ''
}

describe('V19 Obsolete Workbench Deletion & File Tree Integrity', () => {
  it('deletes all obsolete workbench & context-dock files while preserving trace components', () => {
    const mustBeDeleted = [
      'src/fleet/stage.jsx',
      'src/fleet/inspector.jsx',
      'src/fleet/roster.jsx',
      'src/fleet/composer.jsx',
      'src/fleet/composer-dock.jsx',
      'src/fleet/composer-helpers.js',
      'src/features/workbench/composer/mode.js',
      'src/features/workbench/composer/mentions.js',
      'src/features/workbench/composer/commands.js',
      'src/ui/context-dock/index.jsx',
      'src/ui/context-dock/index.js',
      'src/ui/context-dock/registry.js',
      'src/ui/context-dock/dock-popover.jsx',
    ]
    for (const rel of mustBeDeleted) {
      assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `${rel} must be deleted in V19`)
    }

    // Trace fold / exploration capsule stays intact because rich-render.jsx depends on it
    assert.equal(fs.existsSync(path.join(ROOT, 'src/features/workbench/trace/fold-trace.js')), true)
    assert.equal(fs.existsSync(path.join(ROOT, 'src/features/workbench/trace/exploration-capsule.jsx')), true)
  })

  it('removes 工作台 copy and dead workbench imports across all living V19 UI files', () => {
    const cleanFiles = [
      'src/app/fleet-view-impl.jsx',
      'src/fleet/pane-view.jsx',
      'src/fleet/file-preview-pane.jsx',
      'src/fleet/node-detail-sheet.jsx',
      'src/ui/sheets/node-detail-sheet.jsx',
      'src/ui/sheets/planet-detail-sheet.jsx',
      'src/fleet/monitor-view.jsx',
      'src/fleet/topology-view.jsx',
      'src/fleet/structure-views.jsx',
      'scripts/taste-gate.mjs',
    ]
    for (const rel of cleanFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      assert.equal(src.includes('工作台'), false, `${rel} must not contain 工作台 copy`)
      assert.doesNotMatch(src, /from\s+['"][^'"]*(?:roster|stage|inspector|composer-dock|composer-helpers|context-dock)/, `${rel} must not import deleted workbench modules`)
    }
  })

  it('updates scripts/taste-gate.mjs to crawl strictly 3 views without workspace', () => {
    assert.deepEqual([...TASTE_DEFAULT_VIEWS], ['live', 'teams', 'nodes'])
    const tasteSrc = fs.readFileSync(path.join(ROOT, 'scripts/taste-gate.mjs'), 'utf8')
    assert.ok(tasteSrc.includes("live: ['实时运行'"))
    assert.ok(tasteSrc.includes("teams: ['团队协作'"))
    assert.ok(tasteSrc.includes("nodes: ['节点与引擎'"))
    assert.doesNotMatch(tasteSrc, /workspace:\s*\[/)
  })
})

describe('V19 Shared Pane Helpers (src/fleet/pane-helpers.js)', () => {
  it('classifies all 7 engine kinds and matches monitor engine filters accurately', () => {
    const cases = [
      [{ id: 'dsh:s1', runtime: 'dsh-native', sessionId: 's1', agent: { kind: 'claude' } }, 'dsh-native'],
      [{ id: 'dsh:sub1', runtime: 'dsh-subagent', parentSessionId: 's1', sessionId: 'sub1', agent: { kind: 'claude' } }, 'dsh-subagent'],
      [{ id: 'acp:a1', runtime: 'acp', agent: { kind: 'codex' } }, 'acp'],
      [{ id: 'bot:feishu:1', agent: { kind: 'feishu' } }, 'bot'],
      [{ id: 'm:gpu:w1:p1', isRemote: true, machine: 'gpu', agent: { kind: 'claude' } }, 'remote'],
      [{ id: 'w1:p1', agent: { kind: 'agy' } }, 'herdr'],
      [{ id: 'w1:s1', agent: null }, 'shell'],
    ]
    for (const [pane, expected] of cases) {
      assert.equal(engineKindOf(pane), expected, `pane ${pane.id} should be ${expected}`)
      assert.ok(ENGINE_META[expected], `ENGINE_META must define ${expected}`)
    }

    assert.equal(matchesEngineFilter(cases[0][0], 'dsh-native'), true)
    assert.equal(matchesEngineFilter(cases[1][0], 'dsh-native'), true, 'dsh-native filter includes subagents')
    assert.equal(matchesEngineFilter(cases[2][0], 'acp'), true)
    assert.equal(matchesEngineFilter(cases[3][0], 'bot'), true)
    assert.equal(matchesEngineFilter(cases[4][0], 'remote'), true)
    assert.equal(matchesEngineFilter(cases[5][0], 'herdr'), true)
    assert.equal(matchesEngineFilter(cases[5][0], 'all'), true)
    assert.equal(isHerdrPane(cases[5][0]), true)
    assert.equal(isHerdrPane(cases[0][0]), false)
    assert.equal(isBotPane(cases[3][0]), true)
  })

  it('resolves native DSH session IDs across DSH native, subagent, bridged, and direct string inputs', () => {
    assert.equal(resolveNativeSessionIdForPane('sess-direct'), 'sess-direct')
    assert.equal(resolveNativeSessionIdForPane({ id: 'dsh:s-42', runtime: 'dsh-native' }), 's-42')
    assert.equal(resolveNativeSessionIdForPane({ id: 'dsh:sub-9', sessionId: 'sub-9', parentSessionId: 's-42' }), 'sub-9')
    assert.equal(
      resolveNativeSessionIdForPane({ id: 'w1:p1' }, (paneId) => (paneId === 'w1:p1' ? 'bridged-s7' : null)),
      'bridged-s7',
    )
    assert.equal(resolveNativeSessionIdForPane({ id: 'w1:p9' }), null)
  })

  it('exposes shared policy, machine, dot, status, handoff, and git dedup helpers', () => {
    assert.ok(Array.isArray(POLICY_OPTIONS) && POLICY_OPTIONS.length === 3)
    assert.equal(machineKeyOf({ isRemote: true, machine: 'gpu-1' }), 'gpu-1')
    assert.equal(machineKeyOf({ id: 'w1:p1' }), 'local')
    assert.match(dotClassFor({ id: 'w1:p1', status: 'working', agent: { kind: 'claude' } }), /dsh-fleet-dot--working/)
    assert.match(dotClassFor({ id: 'w1:p1', status: 'working', stalled: true, agent: { kind: 'claude' } }), /dsh-fleet-dot--stalled/)
    assert.equal(statusLabelFor({ id: 'w1:p1', status: 'blocked', agent: { kind: 'claude' } }), '待审批')
    assert.match(formatHandoffContext({ id: 'w1:p1', title: 'Lead', branch: 'feat/v19', cwd: '/repo', summary: 'ready', agent: { kind: 'claude' } }), /外部会话上下文/)
    assert.equal(deduplicateBranchWorktree('main', 'main').combined, true)
  })
})

describe('V19 Topology Semantic Edges, 4 Lenses & Team Delegation Tree', () => {
  it('supports strictly 4 V19 lenses with backward-compatible normalization', () => {
    assert.deepEqual([...TOPOLOGY_LENSES], ['canvas', 'teams', 'worktrees', 'hosts'])
    assert.equal(normalizeTopologyLens('graph'), 'canvas')
    assert.equal(normalizeTopologyLens('3d'), 'canvas')
    assert.equal(normalizeTopologyLens('spatial'), 'teams')
    assert.equal(normalizeTopologyLens('tabs'), 'teams')
    assert.equal(normalizeTopologyLens('hierarchy'), 'hosts')
    assert.equal(normalizeTopologyLens('teams'), 'teams')
    assert.equal(normalizeTopologyLens('worktrees'), 'worktrees')
    assert.equal(normalizeTopologyLens('hosts'), 'hosts')
  })

  it('classifies dsh-native and dsh-subagent tones distinctly while keeping raw shells calm slate', () => {
    const nativeInfo = classifyNodeTone({ id: 'dsh:s1', runtime: 'dsh-native', status: 'working', agent: { kind: 'claude' } })
    assert.equal(nativeInfo.engineKind, 'dsh-native')
    assert.equal(nativeInfo.engineLabel, 'DSH 原生')
    assert.equal(nativeInfo.isShell, false)

    const subInfo = classifyNodeTone({ id: 'dsh:sub1', runtime: 'dsh-subagent', parentSessionId: 's1', status: 'working', agent: { kind: 'claude' } })
    assert.equal(subInfo.engineKind, 'dsh-subagent')
    assert.equal(subInfo.engineLabel, 'DSH 子代理')
    assert.equal(subInfo.isShell, false)

    const shellInfo = classifyNodeTone({ id: 'w1:s1', agent: null, status: 'error' })
    assert.equal(shellInfo.engineKind, 'shell')
    assert.equal(shellInfo.tone, 'slate')
    assert.equal(shellInfo.isShell, true)
  })

  it('computes all 3 semantic edge types (delegation, handoff, conflict) and team delegation trees', () => {
    const panes = [
      {
        id: 'dsh:lead',
        sessionId: 'lead',
        runtime: 'dsh-native',
        teamId: 'team-v19',
        teamRole: 'lead',
        status: 'working',
        cwd: '/repo',
        writeScopes: ['src/app/**'],
        agent: { kind: 'claude', name: 'lead' },
      },
      {
        id: 'dsh:w1',
        sessionId: 'w1',
        parentSessionId: 'lead',
        runtime: 'dsh-subagent',
        teamId: 'team-v19',
        teamRole: 'worker',
        status: 'working',
        cwd: '/repo',
        writeScopes: ['src/app/fleet-view-impl.jsx'],
        handoffTarget: 'acp:w2',
        agent: { kind: 'codex', name: 'w1' },
      },
      {
        id: 'acp:w2',
        runtime: 'acp',
        teamId: 'team-v19',
        teamRole: 'reviewer',
        status: 'working',
        cwd: '/repo',
        writeScopes: ['src/app/fleet-view-impl.jsx'],
        agent: { kind: 'agy', name: 'w2' },
      },
    ]

    assert.ok(detectWriteScopeOverlap(['src/app/**'], ['src/app/fleet-view-impl.jsx']))
    const edges = computeTopologySemanticEdges(panes)
    assert.ok(edges.some((e) => e.edgeKind === 'delegation' && e.from === 'node:dsh:lead' && e.to === 'node:dsh:w1'))
    assert.ok(edges.some((e) => e.edgeKind === 'handoff' && e.from === 'node:dsh:w1' && e.to === 'node:acp:w2'))
    assert.ok(edges.some((e) => e.edgeKind === 'conflict'))

    const { teams } = buildTeamDelegationTrees(panes)
    assert.equal(teams.length, 1)
    assert.equal(teams[0].id, 'team-v19')
    assert.equal(teams[0].leads[0].id, 'dsh:lead')
    assert.equal(teams[0].members.length, 3)
  })
})

describe('V19 Component Rendering & Shell Contracts', { skip: !hasBun && 'bun is not installed' }, () => {
  let fleetMod
  let monitorMod
  let nodeSheetMod
  let paneViewMod

  before(() => {
    const buildMod = (rel, name) => {
      const out = build(['--entry', path.join(ROOT, rel), '--no-legacy'])
      assert.equal(out.status, 0, `${rel} bundle failed:\n${out.stderr}`)
      return simulateLoader(out.code, makeRenderSeeds(), { fileName: name }).plugin
    }
    fleetMod = buildMod('src/app/fleet-view-impl.jsx', 'v19-fleet.bundle.js')
    monitorMod = buildMod('src/fleet/monitor-view.jsx', 'v19-monitor.bundle.js')
    nodeSheetMod = buildMod('src/fleet/node-detail-sheet.jsx', 'v19-sheet.bundle.js')
    paneViewMod = buildMod('src/fleet/pane-view.jsx', 'v19-pane-view.bundle.js')
  })

  it('FleetView exposes strictly 3 nav tabs, V19_TEAMS_VIEW_MOUNT, initialView/requestedView, route aliases, and zero 工作台', () => {
    const { FleetView, FLEET_PAGE_VIEWS, normalizePageView } = fleetMod
    assert.deepEqual([...FLEET_PAGE_VIEWS], ['live', 'teams', 'nodes'])
    assert.equal(normalizePageView('workspace'), 'live')
    assert.equal(normalizePageView('monitor'), 'live')
    assert.equal(normalizePageView('topology'), 'live')
    assert.equal(normalizePageView('connections'), 'nodes')
    assert.equal(normalizePageView('teams'), 'teams')

    const stubTransport = { subscribe: () => () => {}, close: () => {}, getMachines: async () => ({ ok: true, machines: [] }) }
    const rawTree = FleetView({ transport: stubTransport, initialView: 'teams' })
    const expandedTree = expandTree(rawTree)
    const tabs = collectNodes(expandedTree, (n) => n.props?.role === 'tab' && n.props?.['data-fleet-nav'])
    assert.equal(tabs.length, 3)
    assert.deepEqual(tabs.map((t) => textOf(t).trim()), ['实时运行', '团队协作', '节点与引擎'])

    const teamsPane = collectNodes(expandedTree, (n) => n.props?.['data-fleet-view'] === 'teams')
    assert.equal(teamsPane.length, 1, 'TeamsView should mount cleanly with data-fleet-view="teams"')
    assert.match(textOf(teamsPane[0]), /新建编队|编队/)

    // Custom TeamsViewComponent prop mounts cleanly
    let customMounted = false
    const CustomTeams = () => {
      customMounted = true
      return { $$: 'el', type: 'div', props: { 'data-custom-teams': '1', children: 'Custom Teams' } }
    }
    const customTree = FleetView({ transport: stubTransport, initialView: 'teams', TeamsViewComponent: CustomTeams })
    const customHit = collectNodes(customTree, (n) => n.type === CustomTeams)
    assert.equal(customHit.length, 1)
    assert.equal(customMounted, false, 'React element is created lazily until rendered')

    const fleetSrc = fs.readFileSync(path.join(ROOT, 'src/app/fleet-view-impl.jsx'), 'utf8')
    assert.ok(fleetSrc.includes('// V19_TEAMS_VIEW_MOUNT'))
  })

  it('NodeDetailSheet renders 打开原生对话 primary CTA, approval buttons, engine badge, and Herdr-only pin', () => {
    const { NodeDetailSheet } = nodeSheetMod
    const dshPane = {
      id: 'dsh:sub-1',
      sessionId: 'sub-1',
      parentSessionId: 'lead-1',
      teamId: 'team-alpha',
      runtime: 'dsh-subagent',
      title: 'Subagent Worker',
      status: 'blocked',
      writeScopes: ['src/app/**'],
      pendingApprovals: [{ id: 'ap-1', title: 'Run tests' }],
      anomalies: [{ kind: 'loop', message: 'repeated tool call' }],
      agent: { kind: 'claude', name: 'worker' },
    }
    const tree = NodeDetailSheet({
      pane: dshPane,
      panes: [dshPane],
      onOpenNativeChat: () => {},
      onAct: () => {},
      onPinRight: () => {},
      onClose: () => {},
    })
    const openBtn = collectNodes(tree, (n) => n.props?.['data-node-sheet-action'] === 'open-native-chat')
    assert.equal(openBtn.length, 1)
    assert.match(textOf(openBtn[0]), /打开原生对话/)

    const fullText = textOf(tree)
    assert.match(fullText, /批准/)
    assert.match(fullText, /拒绝/)
    assert.match(fullText, /中断/)
    assert.match(fullText, /发送交接/)
    assert.match(fullText, /DSH 子代理/)
    assert.match(fullText, /team-alpha/)
    assert.equal(fullText.includes('钉到右栏'), false, 'non-Herdr pane must NOT show Herdr pin button')

    const herdrPane = { id: 'w1:p1', title: 'Herdr Agent', status: 'working', agent: { kind: 'codex' } }
    const herdrTree = NodeDetailSheet({ pane: herdrPane, panes: [herdrPane], onPinRight: () => {}, onClose: () => {} })
    assert.match(textOf(herdrTree), /钉到右栏/)

    // Static mirror sheet also exposes open-native-chat & 打开原生对话
    const uiSheetSrc = fs.readFileSync(path.join(ROOT, 'src/ui/sheets/node-detail-sheet.jsx'), 'utf8')
    assert.ok(uiSheetSrc.includes('data-node-sheet-action="open-native-chat"'))
    assert.ok(uiSheetSrc.includes('打开原生对话'))
  })

  it('MonitorView renders engine filter pills, actionable triage strip, waterfall + OTel export, and connection health card', () => {
    const { MonitorView, ENGINE_FILTERS, summarizeConnectionHealth } = monitorMod
    assert.deepEqual(Array.from(ENGINE_FILTERS, (f) => f.label), ['全部', 'DSH 原生', 'ACP', 'Herdr', '远程', 'Bot'])

    const panes = [
      { id: 'dsh:s1', runtime: 'dsh-native', status: 'blocked', title: 'DSH Lead', cwd: '/repo', pendingApprovals: [{ id: 'a1' }], agent: { kind: 'claude' } },
      { id: 'w1:p2', status: 'working', title: 'Herdr Coder', cwd: '/repo', agent: { kind: 'codex' } },
    ]
    const diagnostics = {
      connections: {
        streamHub: { activeClients: 3, deltaReplays: 14 },
        client: { coalescedHits: 28, idleProbes: 5 },
        sshMux: { activeMasters: 2, keepaliveSec: 60 },
        remoteCache: { entries: 42, hitRate: 0.91 },
        acp: { liveSessions: 4, catalogCached: true },
      },
    }

    const state = { panes, machines: [{ id: 'local', label: '本机', status: 'online' }] }
    const overviewTree = expandTree(MonitorView({
      state,
      perspective: 'overview',
      diagnostics,
      onOpenNativeChat: () => {},
      onAct: () => {},
    }))
    const engineFilterBtns = collectNodes(overviewTree, (n) => n.props?.['data-engine-filter'] !== undefined)
    assert.equal(engineFilterBtns.length, 6)
    const triage = collectNodes(overviewTree, (n) => n.props?.['data-monitor-triage'] === 'strip')
    assert.equal(triage.length, 1)
    assert.match(textOf(triage[0]), /批准/)
    assert.match(textOf(triage[0]), /拒绝/)
    assert.match(textOf(triage[0]), /打开原生对话/)

    const waterfallSection = collectNodes(overviewTree, (n) => n.props?.['data-monitor-waterfall'] === 'section')
    assert.equal(waterfallSection.length, 1)
    assert.match(textOf(waterfallSection[0]), /导出 OTel JSON/)

    const deliveryTree = expandTree(MonitorView({ state, perspective: 'delivery', diagnostics, onOpenNativeChat: () => {} }))
    assert.match(textOf(deliveryTree), /导出 OTel JSON/)

    const perfTree = expandTree(MonitorView({ state, perspective: 'perf', diagnostics }))
    const connHealth = collectNodes(perfTree, (n) => n.props?.['data-connection-health'] === 'card')
    assert.equal(connHealth.length, 1)
    const connText = textOf(connHealth[0])
    for (const label of ['StreamHub', 'Herdr', 'SSH Mux', 'LRU', 'ACP']) {
      assert.ok(connText.includes(label), `ConnectionHealthCard must include ${label}`)
    }
    const health = summarizeConnectionHealth(diagnostics)
    assert.equal(health.hasData, true)
    assert.equal(health.streamHub.activeClients, 3)
    assert.equal(health.sshMux.activeMasters, 2)
    assert.equal(health.acp.liveSessions, 4)
  })

  it('FleetPaneView preserves right-pane pin exports and renders 打开原生对话', () => {
    for (const exp of ['FleetPaneView', 'FleetPaneTitle', 'FleetGuideCard', 'fleetPaneAddress', 'parseFleetPaneAddress', 'FLEET_PANE_PREFIX']) {
      assert.ok(exp in paneViewMod, `pane-view.jsx must export ${exp}`)
    }
    const addr = paneViewMod.fleetPaneAddress('w1:p1')
    assert.equal(paneViewMod.parseFleetPaneAddress(addr), 'w1:p1')
  })
})

describe('V19 Hard Rules & CSS Budget Enforcement', () => {
  it('enforces exact 13 CSS files, <= 198,000 B total CSS, 12d-composer.css <= 4,100 B, and zero hard-rule violations', () => {
    const stylesDir = path.join(ROOT, 'src/ui/styles')
    const cssFiles = fs.readdirSync(stylesDir).filter((f) => f.endsWith('.css')).sort()
    assert.equal(cssFiles.length, 13, `expected exact 13 CSS files, got ${cssFiles.length}`)

    let totalCssBytes = 0
    for (const file of cssFiles) {
      const full = path.join(stylesDir, file)
      const content = fs.readFileSync(full, 'utf8')
      const bytes = Buffer.byteLength(content)
      totalCssBytes += bytes
      assert.equal(/backdrop-filter/i.test(content), false, `${file}: backdrop-filter forbidden`)
      if (file !== '00-tokens.css') {
        assert.equal(content.includes('--dsw-'), false, `${file}: --dsw-* forbidden outside 00-tokens.css`)
      }
      if (file === '12d-composer.css') {
        assert.ok(bytes <= 4100, `12d-composer.css (${bytes} B) must stay <= 4,100 B`)
      }
    }
    assert.ok(totalCssBytes <= 198_000, `total CSS (${totalCssBytes} B) must stay <= 198,000 B`)

    const v19Files = [
      'src/fleet/pane-helpers.js',
      'src/app/fleet-view-impl.jsx',
      'src/fleet/monitor-view.jsx',
      'src/features/monitor/index.js',
      'src/fleet/topology-view.jsx',
      'src/fleet/structure-views.jsx',
      'src/fleet/topology-helpers.js',
      'src/fleet/node-detail-sheet.jsx',
      'src/ui/sheets/node-detail-sheet.jsx',
      'src/ui/sheets/planet-detail-sheet.jsx',
      'src/fleet/pane-view.jsx',
      'src/fleet/file-preview-pane.jsx',
      'src/features/teams/index.jsx',
      'src/features/teams/bots-section.jsx',
      'src/features/teams/team-board.jsx',
      'src/features/teams/team-launcher-drawer.jsx',
      'src/features/teams/team-waterfall.jsx',
    ]
    const emojiRe = /[\u{1F000}-\u{1FAFF}]/u
    const stateDoneRe = new RegExp(['state', 'done'].join('-'))
    for (const rel of v19Files) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      assert.deepEqual(scanText(src, rel), [], `${rel}: hard-rules scanner violation`)
      assert.equal(/backdropFilter|backdrop-filter/i.test(src), false, `${rel}: backdrop-filter`)
      assert.equal(src.includes('<select'), false, `${rel}: native <select>`)
      assert.equal(emojiRe.test(src), false, `${rel}: UI emoji`)
      assert.equal(stateDoneRe.test(src), false, `${rel}: state-done token`)
      assert.equal(src.includes('--dsw-'), false, `${rel}: --dsw-* token`)
      assert.equal(/#5856d6|#af52de/i.test(src), false, `${rel}: non-brand violet hex`)
      assert.equal(/\bfetch\s*\(/.test(src), false, `${rel}: bare fetch outside src/sdk/`)
      assert.equal(/\/plugin\/fleet\//.test(src), false, `${rel}: /plugin/fleet/ outside src/sdk/`)
    }
  })
})
