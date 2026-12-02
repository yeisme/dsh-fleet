import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import vm from 'node:vm'
import { TeamOrchestrator, deriveReadableSwarmName, isOpaqueSessionName } from '../lib/fleet/team-orchestrator.js'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { scanText } from './helpers/hard-rules.mjs'

const stylesDir = new URL('../src/ui/styles/', import.meta.url)
const readSource = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

function loadBundle(code, seeds, { fileName = 'v23-bundle.js' } = {}) {
  let handoff
  const sandbox = {
    __ModuleLoader__: { load: (h) => { handoff = h } },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    console,
  }
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  new vm.Script(code, { filename: fileName }).runInContext(sandbox)
  if (handoff === undefined) throw new Error('bundle never called window.__ModuleLoader__.load')
  const hostRequire = (spec) => {
    if (Object.hasOwn(seeds, spec)) return seeds[spec]
    throw new Error(`client-modules: require("${spec}") missed the module table`)
  }
  return { id: handoff.id, plugin: handoff.factory(hostRequire) }
}

function createHookHarness() {
  const fibers = new Map()
  let activeFiber = null
  let pendingEffects = []

  const getFiber = (pathKey) => {
    if (!fibers.has(pathKey)) {
      fibers.set(pathKey, { states: [], refs: [], effects: [], cleanups: [], sIdx: 0, rIdx: 0, eIdx: 0 })
    }
    const f = fibers.get(pathKey)
    f.sIdx = 0
    f.rIdx = 0
    f.eIdx = 0
    return f
  }

  const Fragment = Symbol('Fragment')
  const createElement = (type, props, ...children) => ({
    type,
    props: {
      ...(props || {}),
      ...(children.length === 1 ? { children: children[0] } : children.length > 1 ? { children } : {}),
    },
  })

  const React = {
    Fragment,
    createElement,
    memo: (Comp) => Comp,
    forwardRef: (fn) => function ForwardRefWrapper(props) { return fn(props, null) },
    createContext: (val) => ({ Provider: ({ children }) => children, _defaultValue: val }),
    useContext: (ctx) => ctx?._defaultValue,
    useId: () => 'v23-test-id',
    useState(initial) {
      const f = activeFiber
      const idx = f.sIdx++
      if (!(idx in f.states)) f.states[idx] = typeof initial === 'function' ? initial() : initial
      const setState = (next) => {
        f.states[idx] = typeof next === 'function' ? next(f.states[idx]) : next
      }
      return [f.states[idx], setState]
    },
    useRef(initial) {
      const f = activeFiber
      const idx = f.rIdx++
      if (!(idx in f.refs)) f.refs[idx] = { current: initial }
      return f.refs[idx]
    },
    useEffect(fn, deps) {
      const f = activeFiber
      const idx = f.eIdx++
      const prev = f.effects[idx]
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]))
      f.effects[idx] = { fn, deps }
      if (changed) pendingEffects.push({ f, idx, fn })
    },
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot()
    },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
  }

  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  const seeds = {
    ...Object.fromEntries(SEEDS.map((spec) => [spec, {}])),
    react: React,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment },
    'react-dom': { createPortal: (node) => node },
    '@tanstack/react-virtual': { useVirtualizer: () => ({}) },
  }

  function renderElement(node, pathKey = 'root') {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map((item, i) => renderElement(item, `${pathKey}[${i}]`))
    if (node.type === Fragment) return renderElement(node.props?.children, `${pathKey}/F`)
    if (typeof node.type === 'function') {
      const prev = activeFiber
      const key = `${pathKey}/${node.type.name || 'fn'}:${node.key ?? ''}`
      activeFiber = getFiber(key)
      let out
      try {
        out = node.type(node.props || {})
      } finally {
        activeFiber = prev
      }
      return renderElement(out, key)
    }
    if (node.props && 'children' in node.props) {
      return {
        ...node,
        props: { ...node.props, children: renderElement(node.props.children, `${pathKey}/${String(node.type)}`) },
      }
    }
    return node
  }

  function render(Comp, props = {}) {
    pendingEffects = []
    const tree = renderElement(createElement(Comp, props), 'root')
    for (const eff of pendingEffects) {
      if (typeof eff.f.cleanups[eff.idx] === 'function') {
        try { eff.f.cleanups[eff.idx]() } catch { /* ignore */ }
      }
      const res = eff.fn()
      eff.f.cleanups[eff.idx] = typeof res === 'function' ? res : null
    }
    return tree
  }

  return { seeds, render }
}

function collectNodes(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  if (node.props?.children !== undefined) collectNodes(node.props.children, pred, out)
  return out
}

function extractText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (node.props?.children !== undefined) return extractText(node.props.children)
  return ''
}

describe('V23 Lane 1: Dead-CSS Pruning & Budget Recovery', () => {
  it('keeps exact 13 CSS files cleanly under 185,000 B with 0 hard-rule violations', () => {
    const files = fs.readdirSync(stylesDir).filter((f) => f.endsWith('.css')).sort()
    assert.equal(files.length, 13, `expected 13 CSS files, found ${files.length}`)
    const totalBytes = files.reduce(
      (sum, file) => sum + fs.statSync(new URL(file, stylesDir)).size,
      0,
    )
    assert.ok(
      totalBytes <= 185_000,
      `total 13-file CSS (${totalBytes} B) must be <= 185,000 B after dead-CSS pruning`,
    )

    const leasedFiles = [
      'src/ui/styles/00-tokens.css',
      'src/features/connections/sections/workspace-sync/workspace-manager.jsx',
      'lib/fleet/team-orchestrator.js',
      'src/features/teams/index.jsx',
    ]
    for (const rel of leasedFiles) {
      const issues = scanText(readSource(rel), rel)
      assert.equal(issues.length, 0, `${rel} hard-rule violations: ${JSON.stringify(issues)}`)
    }
  })
})

describe('V23 Lane 1: TeamOrchestrator Swarm Naming & isSoloSwarm', () => {
  it('derives human-readable names from sessionTitle / title / cwd basename instead of raw session-0cf98f59', () => {
    assert.equal(isOpaqueSessionName('session-0cf98f59'), true)
    assert.equal(isOpaqueSessionName('dsh-fleet'), false)

    assert.equal(
      deriveReadableSwarmName({
        explicitName: 'session-0cf98f59',
        members: [{ name: 'session-0cf98f59', sessionTitle: '修复 CSS 预算告警', cwd: '/work/dsh-fleet' }],
      }),
      '修复 CSS 预算告警',
    )

    assert.equal(
      deriveReadableSwarmName({
        explicitName: 'session-0cf98f59',
        members: [{ name: 'session-0cf98f59', cwd: '/Users/yeisme/workspace/noemi-director' }],
      }),
      'noemi-director',
    )

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v23-orch-'))
    const orch = new TeamOrchestrator({
      teamsPath: path.join(tmpDir, 'teams.json'),
      claudeTeamsDir: false,
      service: {
        state: () => ({
          panes: [
            {
              id: 'pane-solo-1',
              swarmId: 'session-0cf98f59',
              title: 'session-0cf98f59',
              sessionBrief: { title: '工作区目录治理' },
              cwd: '/Users/yeisme/workspace/dsh-fleet',
              status: 'working',
            },
            {
              id: 'pane-multi-1',
              swarmId: 'session-99aa11bb',
              title: 'session-99aa11bb',
              cwd: '/Users/yeisme/workspace/noemi-director',
              status: 'working',
            },
            {
              id: 'pane-multi-2',
              swarmId: 'session-99aa11bb',
              title: 'worker-2',
              cwd: '/Users/yeisme/workspace/noemi-director',
              status: 'idle',
            },
          ],
        }),
      },
    })

    const snap = orch.snapshot()
    const solo = snap.teams.find((t) => t.id === 'swarm:session-0cf98f59')
    const multi = snap.teams.find((t) => t.id === 'swarm:session-99aa11bb')
    assert.ok(solo, 'solo swarm team should exist in snapshot')
    assert.equal(solo.name, '工作区目录治理')
    assert.equal(solo.isSoloSwarm, true)

    assert.ok(multi, 'multi-member swarm team should exist in snapshot')
    assert.equal(multi.isSoloSwarm, false)
    assert.notEqual(multi.name, 'session-99aa11bb')

    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
})

describe('V23 Lane 1: WorkspaceManager System-Dir Grouping & TeamsView Solo-Swarm De-Noising', { skip: !hasBun }, () => {
  let wsMgrBundle
  let teamsBundle

  before(() => {
    const w = build(['--entry', 'src/features/connections/sections/workspace-sync/workspace-manager.jsx', '--no-legacy'])
    assert.equal(w.status, 0, w.stderr)
    wsMgrBundle = w.code

    const t = build(['--entry', 'src/features/teams/index.jsx', '--no-legacy'])
    assert.equal(t.status, 0, t.stderr)
    teamsBundle = t.code
  })

  it('WorkspaceManager separates system/ancestor dirs into collapsible footer and disambiguates ~ titles', () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(wsMgrBundle, harness.seeds, { fileName: 'v23-ws-mgr.js' })
    const {
      WorkspaceManager,
      isSystemOrAncestorDir,
      resolveWorkspaceDisplayTitle,
    } = plugin

    assert.equal(isSystemOrAncestorDir({ path: '/Users' }), true)
    assert.equal(isSystemOrAncestorDir({ path: '/' }), true)
    assert.equal(isSystemOrAncestorDir({ path: '/tmp' }), true)
    assert.equal(isSystemOrAncestorDir({ path: '/private' }), true)
    assert.equal(isSystemOrAncestorDir({ path: '/custom/dir', isSystemDir: true }), true)
    assert.equal(isSystemOrAncestorDir({ path: '/Users/yeisme/workspace/dsh-fleet' }), false)

    // Disambiguate raw ~ titles
    assert.equal(
      resolveWorkspaceDisplayTitle({ path: '/Users/yeisme/workspace/noemi-director', title: '~' }),
      'noemi-director',
    )
    assert.equal(
      resolveWorkspaceDisplayTitle({ path: '/Users/yeisme/herdr-orchestrator', title: '~' }),
      'herdr-orchestrator',
    )
    assert.equal(
      resolveWorkspaceDisplayTitle({ path: '/Users/yeisme', title: '~' }),
      '主目录 (~)',
    )

    const catalog = [
      { path: '/Users/yeisme/workspace/noemi-director', title: '~', acpCount: 1, herdrCount: 0, sessions: [] },
      { path: '/Users', title: '~', acpCount: 0, herdrCount: 1, sessions: [] },
      { path: '/tmp', title: 'tmp', isSystemDir: true, acpCount: 0, herdrCount: 1, sessions: [] },
    ]

    // Default render: project workspace visible, system/ancestor dirs collapsed in footer
    const tree1 = harness.render(WorkspaceManager, { catalog })
    const primaryList = collectNodes(tree1, (n) => n.props?.['data-ws-catalog-list'] === 'true')[0]
    const systemSection = collectNodes(tree1, (n) => n.props?.['data-ws-system-section'] === 'true')[0]
    assert.ok(primaryList)
    assert.ok(systemSection)
    assert.ok(extractText(primaryList).includes('noemi-director'))
    assert.equal(extractText(primaryList).includes('/Users/tmp'), false)
    assert.ok(extractText(systemSection).includes('系统/祖先目录 (2)'))
    assert.equal(collectNodes(systemSection, (n) => n.props?.['data-ws-row']).length, 0, 'system dirs must be collapsed by default')

    // Click toggle to expand system/ancestor dirs
    const toggleBtn = collectNodes(systemSection, (n) => n.props?.['data-ws-system-toggle'] === 'true')[0]
    assert.ok(toggleBtn)
    toggleBtn.props.onClick()
    const tree2 = harness.render(WorkspaceManager, { catalog })
    const systemSection2 = collectNodes(tree2, (n) => n.props?.['data-ws-system-section'] === 'true')[0]
    assert.equal(collectNodes(systemSection2, (n) => n.props?.['data-ws-row']).length, 2, 'expanded footer must render both system dirs')
  })

  it('TeamsView prioritizes primary teams in pill strip and collapses solo Swarm teams into 单人会话 (N)', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(teamsBundle, harness.seeds, { fileName: 'v23-teams-ui.js' })
    const { TeamsView, partitionTeamsByPriority } = plugin

    const mixedTeams = [
      {
        id: 'swarm:solo-1',
        name: '工作区治理',
        source: 'swarm',
        isSoloSwarm: true,
        status: 'active',
        members: [{ id: 'm1', name: 'worker-1', role: 'lead', runtime: 'herdr', status: 'working' }],
        tasks: [],
        messages: [],
      },
      {
        id: 'swarm:solo-2',
        name: 'CSS 瘦身',
        source: 'swarm',
        isSoloSwarm: true,
        status: 'idle',
        members: [{ id: 'm2', name: 'worker-2', role: 'lead', runtime: 'herdr', status: 'idle' }],
        tasks: [],
        messages: [],
      },
      {
        id: 'team:managed-1',
        name: 'V23 全栈混编小队',
        source: 'fleet-managed',
        status: 'active',
        members: [
          { id: 'lead-1', name: 'Lead', role: 'lead', runtime: 'dsh-native', status: 'working' },
          { id: 'coder-1', name: 'Coder', role: 'teammate', runtime: 'acp', status: 'working' },
        ],
        tasks: [],
        messages: [],
      },
    ]

    const { primaryTeams, soloSwarmTeams } = partitionTeamsByPriority(mixedTeams)
    assert.equal(primaryTeams.length, 1)
    assert.equal(primaryTeams[0].id, 'team:managed-1')
    assert.equal(soloSwarmTeams.length, 2)

    const transport = {
      getTeams: async () => ({ ok: true, teams: mixedTeams, blueprints: [], writeScopeConflicts: [] }),
    }
    harness.render(TeamsView, { transport })
    await flushMicrotasks()
    const tree = harness.render(TeamsView, { transport })

    const primaryStrip = collectNodes(tree, (n) => n.props?.['data-team-primary-pills'] === 'true')[0]
    const soloPicker = collectNodes(tree, (n) => n.props?.['data-team-solo-picker'] === 'true')[0]
    assert.ok(primaryStrip)
    assert.ok(soloPicker)
    assert.equal(collectNodes(primaryStrip, (n) => n.props?.role === 'tab').length, 1, 'only primary team in top pill strip')
    assert.ok(extractText(primaryStrip).includes('V23 全栈混编小队'))
    assert.ok(extractText(soloPicker).includes('单人会话 (2)'))
    assert.equal(collectNodes(tree, (n) => n.type === 'select').length, 0, 'zero native <select> elements')

    // Solo-only fallback: when 0 primary teams exist, still auto-select the first solo Swarm team so view is never blank
    const soloHarness = createHookHarness()
    const { plugin: soloPlugin } = loadBundle(teamsBundle, soloHarness.seeds, { fileName: 'v23-teams-solo.js' })
    const soloTransport = {
      getTeams: async () => ({ ok: true, teams: mixedTeams.slice(0, 2), blueprints: [], writeScopeConflicts: [] }),
    }
    soloHarness.render(soloPlugin.TeamsView, { transport: soloTransport })
    await flushMicrotasks()
    const soloTree = soloHarness.render(soloPlugin.TeamsView, { transport: soloTransport })
    assert.ok(extractText(soloTree).includes('单人会话 (2)'))
    assert.ok(extractText(soloTree).includes('Team Lead'), 'solo-only TeamsView must still select first solo team and render content')
  })
})
