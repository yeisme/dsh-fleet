import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import vm from 'node:vm'

import {
  HandoffEngine,
  buildStructuredHandoffBrief,
  createHandoffEngine,
  readGitStatusShort,
} from '../lib/fleet/handoff-engine.js'
import {
  buildWorkspaceCatalog,
  defaultTitleForPath,
  isSystemDirectory,
  registerRoutes as registerWorkspaceSyncRoutes,
} from '../lib/api/routes/workspace-sync.js'
import { createApiRouter } from '../lib/api/router.js'
import {
  BOT_PRESET_TEMPLATES,
  buildSanitizedBotCurlSnippet,
} from '../lib/fleet/providers/external-bots.js'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'

async function invokeRoute(router, { method = 'GET', url = '/', body = null } = {}) {
  const rawBody = body !== null ? JSON.stringify(body) : null
  const req = {
    method,
    url,
    headers: rawBody !== null
      ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(rawBody)) }
      : {},
    async *[Symbol.asyncIterator]() {
      if (rawBody !== null) yield Buffer.from(rawBody)
    },
  }
  let status = 200
  let responseBody = ''
  const res = {
    writeHead(code) { status = code },
    end(chunk = '') { responseBody += String(chunk) },
  }
  await router.dispatch(req, res, new URL(url, 'http://localhost').pathname)
  return { status, body: responseBody ? JSON.parse(responseBody) : null }
}

function createFakeDoc() {
  return {
    head: { appendChild: (el) => el },
    body: { appendChild: (el) => el },
    documentElement: {
      clientWidth: 1440,
      clientHeight: 900,
      setAttribute() {},
      getAttribute: () => '',
      classList: { contains: () => false, toggle() {} },
    },
    createElement: (tag) => ({
      tagName: tag,
      dataset: {},
      style: {},
      isConnected: true,
      classList: { contains: () => false, toggle() {} },
      setAttribute() {},
      removeAttribute() {},
      appendChild() {},
      remove() {},
      textContent: '',
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
  }
}

function createHookHarness() {
  const buckets = new Map()
  let activeBucket = null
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
    memo: (comp) => comp,
    forwardRef: (fn) => (props) => fn(props || {}, null),
    createContext: (val) => ({ Provider: ({ children }) => children, _val: val }),
    useContext: (ctx) => ctx?._val,
    Component: class Component { constructor(p) { this.props = p } },
    useState(initial) {
      const b = activeBucket
      const idx = b.stateIdx++
      if (!(idx in b.states)) b.states[idx] = typeof initial === 'function' ? initial() : initial
      const setState = (next) => {
        b.states[idx] = typeof next === 'function' ? next(b.states[idx]) : next
      }
      return [b.states[idx], setState]
    },
    useRef(initial) {
      const b = activeBucket
      const idx = b.refIdx++
      if (!(idx in b.refs)) b.refs[idx] = { current: initial }
      return b.refs[idx]
    },
    useEffect() {},
    useLayoutEffect() {},
    useSyncExternalStore(_sub, getSnap) { return getSnap() },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
  }
  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  const seeds = {
    ...Object.fromEntries(SEEDS.map((spec) => [spec, {}])),
    react: React,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment },
    'react-dom': { createPortal: (node) => ({ type: '__Portal__', props: { children: node } }) },
    '@tanstack/react-virtual': { useVirtualizer: () => ({}) },
  }
  function getBucket(key) {
    let b = buckets.get(key)
    if (!b) {
      b = { states: [], refs: [], stateIdx: 0, refIdx: 0 }
      buckets.set(key, b)
    }
    return b
  }
  function renderElement(node, depth = 0, pathKey = 'root') {
    if (depth > 48 || node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) {
      return node.map((n, i) => renderElement(n, depth + 1, `${pathKey}[${n?.key ?? i}]`)).filter((v) => v !== null)
    }
    if (typeof node === 'object') {
      if (node.type === Fragment) return renderElement(node.props?.children, depth + 1, `${pathKey}.F`)
      if (typeof node.type === 'function') {
        const compKey = `${pathKey}/${node.type.name || 'Comp'}${node.key != null ? `:${node.key}` : ''}`
        const prev = activeBucket
        const b = getBucket(compKey)
        b.stateIdx = 0
        b.refIdx = 0
        activeBucket = b
        let out
        try {
          out = node.type(node.props || {})
        } finally {
          activeBucket = prev
        }
        return renderElement(out, depth + 1, compKey)
      }
      const props = node.props ? { ...node.props } : {}
      if ('children' in props) props.children = renderElement(props.children, depth + 1, `${pathKey}.${String(node.type)}`)
      return { type: node.type, props }
    }
    return null
  }
  return {
    seeds,
    render(Component, props) {
      return renderElement({ type: Component, props }, 0, 'root')
    },
  }
}

function loadBundle(code, seeds) {
  let handoff
  const copied = []
  const sandbox = {
    window: {
      __ModuleLoader__: { load: (h) => { handoff = h } },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
    navigator: { clipboard: { writeText: (text) => { copied.push(text) } } },
    setTimeout: () => 0,
    clearTimeout() {},
    document: createFakeDoc(),
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  new vm.Script(code, { filename: 'v23-bots-bundle.js' }).runInContext(sandbox)
  const hostRequire = (spec) => {
    if (Object.hasOwn(seeds, spec)) return seeds[spec]
    throw new Error(`require("${spec}") missed module table`)
  }
  return { plugin: handoff.factory(hostRequire), copied }
}

function collectNodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  if (node.props?.children !== undefined) collectNodes(node.props.children, predicate, out)
  return out
}

function extractText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (typeof node === 'object' && node.props?.children !== undefined) return extractText(node.props.children)
  return ''
}

describe('V23 Atomic Cross-Engine Handoff 2.0', () => {
  it('buildStructuredHandoffBrief produces crisp Markdown sections including checkpointId when present', () => {
    const brief = buildStructuredHandoffBrief({
      sourceSessionId: 'dsh:sess-101',
      sourceEngine: 'dsh',
      targetEngine: 'acp:codex',
      cwd: '/repo/demo',
      sessionTitle: '支付链路重构',
      taskBrief: '将回调校验拆分为独立幂等中间件',
      recentActions: ['新增幂等锁单元测试', '完成 schema 校验改造'],
      gitStatusShort: ' M lib/pay.js\n?? test/pay.test.mjs',
      planEntries: ['补齐超时重试逻辑', '执行全量回归'],
      customNote: '注意保留旧版 webhook 兼容头',
      checkpointId: 'cp-pre-handoff-42',
    })

    assert.ok(brief.includes('## 交接上下文'))
    assert.ok(brief.includes('目标'))
    assert.ok(brief.includes('已完成里程碑'))
    assert.ok(brief.includes('工作区变更文件'))
    assert.ok(brief.includes('待继续计划'))
    assert.ok(brief.includes('安全快照 ID'))
    assert.ok(brief.includes('cp-pre-handoff-42'))
    assert.ok(brief.includes('lib/pay.js'))
    assert.ok(brief.includes('注意保留旧版 webhook 兼容头'))

    const withoutCp = buildStructuredHandoffBrief({
      sourceSessionId: 's-1',
      sourceEngine: 'dsh',
      targetEngine: 'herdr',
      cwd: '/repo/demo',
    })
    assert.equal(withoutCp.includes('安全快照 ID'), false)
  })

  it('HandoffEngine.executeAtomicHandoff creates pre-handoff checkpoint, reads git status, invokes spawnTarget, and stores bidirectional edges', async (t) => {
    const tmpRepo = await fsp.mkdtemp(path.join(os.tmpdir(), 'v23-handoff-git-'))
    t.after(() => fsp.rm(tmpRepo, { recursive: true, force: true }))
    execFileSync('git', ['init', '-q'], { cwd: tmpRepo })
    await fsp.writeFile(path.join(tmpRepo, 'feature.js'), 'export const v = 23\n', 'utf8')

    const cpCalls = []
    const spawnCalls = []
    let clock = 1_760_000_000_000

    const engine = createHandoffEngine({
      now: () => (clock += 1000),
      timetravel: {
        async createAutoCheckpoint(payload) {
          cpCalls.push(payload)
          return { ok: true, checkpoint: { id: 'cp-handoff-001' } }
        },
      },
      sessionBrief: {
        getCachedBrief(key) {
          if (key === 'dsh:pane-1') {
            return {
              title: '实现原子交接',
              summary: '在切换引擎前完成快照和上下文移交',
              recentActions: ['实现 handoff-engine.js'],
              planEntries: ['对接 switch-engine 路由'],
            }
          }
          return null
        },
      },
    })

    assert.ok(engine instanceof HandoffEngine)

    const result = await engine.executeAtomicHandoff({
      sourceSessionId: 'sess-src-1',
      sourcePaneId: 'dsh:pane-1',
      sourceEngine: 'dsh',
      targetEngine: 'acp',
      targetPresetId: 'codex',
      cwd: tmpRepo,
      customNote: '继续跑单测',
      spawnTarget: async (args) => {
        spawnCalls.push(args)
        return { ok: true, sessionId: 'sess-dst-2' }
      },
    })

    assert.equal(result.ok, true)
    assert.equal(result.checkpointId, 'cp-handoff-001')
    assert.equal(cpCalls.length, 1)
    assert.equal(cpCalls[0].cwd, tmpRepo)
    assert.equal(spawnCalls.length, 1)
    assert.equal(spawnCalls[0].engine, 'acp')
    assert.equal(spawnCalls[0].presetId, 'codex')
    assert.ok(spawnCalls[0].handoffBrief.includes('?? feature.js'))
    assert.ok(spawnCalls[0].handoffBrief.includes('cp-handoff-001'))
    assert.ok(spawnCalls[0].handoffBrief.includes('实现 handoff-engine.js'))

    // Bidirectional lookup by fromSessionId, toSessionId, and cwd
    const byFrom = engine.listHandoffEdges({ sessionId: 'sess-src-1' })
    const byTo = engine.listHandoffEdges({ sessionId: 'sess-dst-2' })
    const byCwd = engine.listHandoffEdges({ cwd: tmpRepo })
    assert.equal(byFrom.length, 1)
    assert.equal(byTo.length, 1)
    assert.equal(byCwd.length, 1)
    assert.equal(byFrom[0].checkpointId, 'cp-handoff-001')
    assert.equal(byFrom[0].toSessionId, 'sess-dst-2')
  })

  it('HandoffEngine is non-fatal when checkpoint fails or cwd is not a git repo, and bounds ring buffer to maxEdges', async (t) => {
    const nonGitDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'v23-handoff-nogit-'))
    t.after(() => fsp.rm(nonGitDir, { recursive: true, force: true }))

    const gitOut = await readGitStatusShort(nonGitDir)
    assert.equal(gitOut, '')

    const engine = createHandoffEngine({
      maxEdges: 3,
      timetravel: {
        async createAutoCheckpoint() {
          throw new Error('git unavailable')
        },
      },
    })

    for (let i = 1; i <= 5; i += 1) {
      const res = await engine.executeAtomicHandoff({
        sourceSessionId: `src-${i}`,
        sourceEngine: 'dsh',
        targetEngine: 'acp',
        cwd: nonGitDir,
        spawnTarget: async () => ({ ok: true, sessionId: `dst-${i}` }),
      })
      assert.equal(res.ok, true)
      assert.equal(res.checkpointId, null)
    }

    const edges = engine.listHandoffEdges()
    assert.equal(edges.length, 3)
    assert.deepEqual(edges.map((e) => e.fromSessionId), ['src-3', 'src-4', 'src-5'])
  })
})

describe('V23 Workspace Catalog Title Disambiguation & Handoff Routes', () => {
  it('disambiguates workspace titles, never falls back to ~ for non-home dirs, and sets isSystemDir accurately', () => {
    const homeDir = os.homedir()
    const homeParent = path.dirname(homeDir)

    assert.equal(defaultTitleForPath(homeDir), '主目录 (~)')
    assert.equal(isSystemDirectory(homeDir), true)
    assert.equal(isSystemDirectory('/'), true)
    assert.equal(isSystemDirectory('/Users'), true)
    assert.equal(isSystemDirectory('/tmp'), true)
    assert.equal(isSystemDirectory('/var'), true)
    assert.equal(isSystemDirectory('/private'), true)
    assert.equal(isSystemDirectory(homeParent), true)

    assert.equal(defaultTitleForPath('/'), '/')
    assert.equal(defaultTitleForPath('/Users'), 'Users')
    assert.equal(defaultTitleForPath(`${homeDir}/workspace/noemi-director`), 'noemi-director')
    assert.equal(defaultTitleForPath(`${homeDir}/workspace/herdr-orchestrator`), 'herdr-orchestrator')
    assert.equal(defaultTitleForPath(`${homeDir}/workspace`), 'workspace')
    assert.equal(isSystemDirectory(`${homeDir}/workspace/noemi-director`), false)

    const catalog = buildWorkspaceCatalog({
      workspaces: [
        { path: homeDir, title: '~' },
        { path: '/Users', title: '~' },
        { path: `${homeDir}/workspace/noemi-director`, title: '~' },
        { path: `${homeDir}/workspace/herdr-orchestrator`, title: '' },
      ],
      panes: [
        { id: 'p1', cwd: `${homeDir}/workspace`, workspaceLabel: '~', status: 'idle' },
      ],
    })

    const byPath = new Map(catalog.map((entry) => [entry.path, entry]))
    assert.equal(byPath.get(homeDir).title, '主目录 (~)')
    assert.equal(byPath.get(homeDir).isSystemDir, true)
    assert.equal(byPath.get('/Users').title, 'Users')
    assert.equal(byPath.get('/Users').isSystemDir, true)
    assert.equal(byPath.get(`${homeDir}/workspace/noemi-director`).title, 'noemi-director')
    assert.equal(byPath.get(`${homeDir}/workspace/noemi-director`).isSystemDir, false)
    assert.equal(byPath.get(`${homeDir}/workspace/herdr-orchestrator`).title, 'herdr-orchestrator')
    assert.equal(byPath.get(`${homeDir}/workspace/herdr-orchestrator`).isSystemDir, false)
    assert.equal(byPath.get(`${homeDir}/workspace`).title, 'workspace')
    assert.equal(byPath.get(`${homeDir}/workspace`).isSystemDir, false)

    // Ensure ZERO entries have raw '~' as title
    assert.equal(catalog.some((entry) => entry.title === '~'), false)
  })

  it('POST /plugin/fleet/workspace-sync/switch-engine runs Atomic Handoff 2.0 and exposes edges on GET /plugin/fleet/handoffs', async (t) => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'v23-ws-route-'))
    t.after(() => fsp.rm(tmpDir, { recursive: true, force: true }))
    const switchCalls = []

    const router = createApiRouter({
      routes: registerWorkspaceSyncRoutes({
        prefsPath: path.join(tmpDir, 'prefs.json'),
        timetravel: {
          async createAutoCheckpoint() {
            return { ok: true, checkpoint: { id: 'cp-route-99' } }
          },
        },
        workspaceSync: {
          hostAttached: true,
          async switchEngine(body) {
            switchCalls.push(body)
            return { ok: true, sessionId: 'new-acp-session-9' }
          },
        },
      }),
    })

    const res = await invokeRoute(router, {
      method: 'POST',
      url: '/plugin/fleet/workspace-sync/switch-engine',
      body: {
        confirm: true,
        sessionId: 'dsh:old-1',
        sourceEngine: 'dsh',
        targetEngine: 'acp',
        cwd: tmpDir,
        customNote: '继续修复路由测试',
      },
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.sessionId, 'new-acp-session-9')
    assert.equal(res.body.handoff.checkpointId, 'cp-route-99')
    assert.ok(typeof res.body.handoff.edgeId === 'string' && res.body.handoff.edgeId.startsWith('hoff-'))
    assert.ok(res.body.handoff.briefPreview.includes('交接上下文'))
    assert.ok(switchCalls[0].handoffBrief.includes('继续修复路由测试'))

    // GET /plugin/fleet/handoffs returns recorded edge bidirectionally
    const edgesRes = await invokeRoute(router, {
      method: 'GET',
      url: '/plugin/fleet/handoffs?sessionId=new-acp-session-9',
    })
    assert.equal(edgesRes.status, 200)
    assert.equal(edgesRes.body.ok, true)
    assert.equal(edgesRes.body.edges.length, 1)
    assert.equal(edgesRes.body.edges[0].fromSessionId, 'dsh:old-1')
    assert.equal(edgesRes.body.edges[0].toSessionId, 'new-acp-session-9')

    // atomic: false preserves direct switchEngine behavior without handoff object (ACP)
    const plainRes = await invokeRoute(router, {
      method: 'POST',
      url: '/plugin/fleet/workspace-sync/switch-engine',
      body: {
        confirm: true,
        atomic: false,
        sessionId: 'dsh:old-2',
        targetEngine: 'acp',
      },
    })
    assert.equal(plainRes.status, 200)
    assert.equal(plainRes.body.ok, true)
    assert.equal(plainRes.body.handoff, undefined)

    // V25 dual-track: switching engine to herdr returns 409 herdr-zero-write
    const herdrRes = await invokeRoute(router, {
      method: 'POST',
      url: '/plugin/fleet/workspace-sync/switch-engine',
      body: {
        confirm: true,
        atomic: false,
        sessionId: 'dsh:old-2',
        targetEngine: 'herdr',
      },
    })
    assert.equal(herdrRes.status, 409)
    assert.equal(herdrRes.body.ok, false)
    assert.equal(herdrRes.body.reason, 'herdr-zero-write')
  })
})

describe('V23 Bot Preset Templates & Sanitized Curl Snippet', () => {
  it('exports frozen BOT_PRESET_TEMPLATES with Feishu, GitHub CI, and Local Daemon presets', () => {
    assert.equal(Object.isFrozen(BOT_PRESET_TEMPLATES), true)
    assert.equal(BOT_PRESET_TEMPLATES.length, 3)

    const [feishu, github, daemon] = BOT_PRESET_TEMPLATES
    assert.equal(feishu.templateId, 'feishu-webhook')
    assert.equal(feishu.id, 'feishu-bot')
    assert.equal(feishu.name, '飞书群机器人')
    assert.equal(feishu.kind, 'im')
    assert.equal(feishu.avatarTone, 'blue')
    assert.deepEqual(feishu.commands.map((c) => c.name), ['/status', '/report', '/approve'])

    assert.equal(github.templateId, 'github-ci')
    assert.equal(github.id, 'ci-observer')
    assert.equal(github.name, 'GitHub CI 观察员')
    assert.equal(github.kind, 'webhook')
    assert.equal(github.avatarTone, 'emerald')
    assert.deepEqual(github.commands.map((c) => c.name), ['/ci-status', '/rerun', '/logs'])

    assert.equal(daemon.templateId, 'local-daemon')
    assert.equal(daemon.id, 'local-worker')
    assert.equal(daemon.name, '本地 Agent Daemon')
    assert.equal(daemon.kind, 'daemon')
    assert.equal(daemon.avatarTone, 'purple')
    assert.deepEqual(daemon.commands.map((c) => c.name), ['/ping', '/status', '/help'])
  })

  it('buildSanitizedBotCurlSnippet always uses $FLEET_BOT_TOKEN placeholder and strips URL secrets', () => {
    const snippet = buildSanitizedBotCurlSnippet({
      id: 'feishu-bot',
      kind: 'im',
      baseUrl: 'https://user:super-secret-pass@fleet.example.com:8443/custom?token=real-secret-123#frag',
    })

    assert.ok(snippet.includes('$FLEET_BOT_TOKEN'))
    assert.ok(snippet.includes('https://fleet.example.com:8443/custom/plugin/fleet/bots/feishu-bot/heartbeat'))
    assert.ok(snippet.includes('https://fleet.example.com:8443/custom/plugin/fleet/bots/feishu-bot/events'))
    assert.equal(snippet.includes('super-secret-pass'), false)
    assert.equal(snippet.includes('real-secret-123'), false)
  })
})

describe('V23 BotConnectSheet Presets & Curl UI', { skip: !hasBun && 'bun is not installed' }, () => {
  let botsCode

  before(() => {
    const built = build(['--entry', path.join(ROOT, 'src/features/connections/sections/bots/index.jsx'), '--no-legacy'])
    assert.equal(built.status, 0, `bots/index.jsx bundle failed:\n${built.stderr}`)
    botsCode = built.code
  })

  it('clicking each preset pill auto-fills id/name/kind/description/commands and submits cleanly', () => {
    const h = createHookHarness()
    const { plugin, copied } = loadBundle(botsCode, h.seeds)
    const { BotConnectSheet } = plugin

    const registered = []
    const props = {
      onRegister: (payload) => {
        registered.push(payload)
        return Promise.resolve({ ok: true, token: 'tok-once-only' })
      },
    }

    let tree = h.render(BotConnectSheet, props)
    const presetBtns = collectNodes(tree, (n) => typeof n.props?.['data-bot-preset'] === 'string')
    assert.deepEqual(
      presetBtns.map((b) => b.props['data-bot-preset']),
      ['feishu-webhook', 'github-ci', 'local-daemon'],
    )

    // Click Feishu preset
    presetBtns[0].props.onClick()
    tree = h.render(BotConnectSheet, props)

    const inputs = collectNodes(tree, (n) => n.type === 'input')
    assert.equal(inputs[0].props.value, 'feishu-bot')
    assert.equal(inputs[1].props.value, '飞书群机器人')
    assert.equal(inputs[2].props.value, '接收编队告警、审批卡片并支持群内 @bot 双向协同')

    const form = collectNodes(tree, (n) => n.type === 'form')[0]
    form.props.onSubmit({ preventDefault() {} })
    assert.equal(registered.length, 1)
    assert.equal(registered[0].id, 'feishu-bot')
    assert.equal(registered[0].name, '飞书群机器人')
    assert.equal(registered[0].kind, 'im')
    assert.deepEqual(
      Array.from(registered[0].commands.map((c) => c.name)),
      ['/status', '/report', '/approve'],
    )

    // Click GitHub CI preset
    presetBtns[1].props.onClick()
    tree = h.render(BotConnectSheet, props)
    const inputsCi = collectNodes(tree, (n) => n.type === 'input')
    assert.equal(inputsCi[0].props.value, 'ci-observer')
    assert.equal(inputsCi[1].props.value, 'GitHub CI 观察员')

    // Click Local Daemon preset
    presetBtns[2].props.onClick()
    tree = h.render(BotConnectSheet, props)
    const inputsDaemon = collectNodes(tree, (n) => n.type === 'input')
    assert.equal(inputsDaemon[0].props.value, 'local-worker')
    assert.equal(inputsDaemon[1].props.value, '本地 Agent Daemon')

    // Re-select Feishu preset before checking curl snippet
    presetBtns[0].props.onClick()
    tree = h.render(BotConnectSheet, props)

    // Toggle collapsible curl example & copy
    assert.equal(collectNodes(tree, (n) => n.props?.['data-bot-curl-snippet'] === 'true').length, 0)
    const curlToggle = collectNodes(tree, (n) => n.props?.['data-bot-curl-toggle'] === 'true')[0]
    curlToggle.props.onClick()
    tree = h.render(BotConnectSheet, props)

    const pre = collectNodes(tree, (n) => n.props?.['data-bot-curl-snippet'] === 'true')[0]
    assert.ok(pre, 'curl snippet pre must render when expanded')
    const snippetText = extractText(pre)
    assert.ok(snippetText.includes('$FLEET_BOT_TOKEN'))
    assert.ok(snippetText.includes('feishu-bot'))
    assert.equal(snippetText.includes('tok-once-only'), false)

    const copyBtn = collectNodes(tree, (n) => n.props?.['data-bot-curl-copy'] === 'true')[0]
    copyBtn.props.onClick()
    assert.equal(copied.length, 1)
    assert.ok(copied[0].includes('$FLEET_BOT_TOKEN'))
  })

  it('enforces hard rules on bots/index.jsx (zero raw fetch, /plugin/fleet/, native select, backdrop-filter, --dsw-*)', () => {
    const src = readFileSync(path.join(ROOT, 'src/features/connections/sections/bots/index.jsx'), 'utf8')
    assert.equal(/\bfetch\s*\(/.test(src), false, 'must not contain raw fetch()')
    assert.equal(src.includes('/plugin/fleet/'), false, 'must not contain raw /plugin/fleet/ literal')
    assert.equal(/<select[\s>]/.test(src), false, 'must not contain native <select>')
    assert.equal(/backdrop-filter/i.test(src), false, 'must not contain backdrop-filter')
    assert.equal(src.includes('--dsw-'), false, 'must not contain --dsw-* tokens')
  })
})
