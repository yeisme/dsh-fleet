import { before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { recordManifest } from './helpers/fake-host.mjs'

const SLOT_SOURCE_PATH = join(ROOT, 'src/bridge/model-engine-options.jsx')
const MAIN_SOURCE_PATH = join(ROOT, 'src/main.js')

const flushMicrotasks = async (rounds = 6) => {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
  }
}

const clonePlain = (value) => JSON.parse(JSON.stringify(value))

function loadBundle(code, seeds, { fileName = 'bundle.js', document } = {}) {
  let handoff
  const sandbox = {
    window: { __ModuleLoader__: { load: (h) => { handoff = h } } },
    ...(document ? { document } : {}),
  }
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
  const states = []
  const refs = []
  const effects = []
  const cleanups = []
  let stateIdx = 0
  let refIdx = 0
  let effectIdx = 0
  let pendingEffects = []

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
    useState(initial) {
      const idx = stateIdx++
      if (!(idx in states)) states[idx] = typeof initial === 'function' ? initial() : initial
      const setState = (next) => {
        states[idx] = typeof next === 'function' ? next(states[idx]) : next
      }
      return [states[idx], setState]
    },
    useRef(initial) {
      const idx = refIdx++
      if (!(idx in refs)) refs[idx] = { current: initial }
      return refs[idx]
    },
    useEffect(fn, deps) {
      const idx = effectIdx++
      const prev = effects[idx]
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]))
      effects[idx] = { fn, deps }
      if (changed) pendingEffects.push({ idx, fn })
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

  function renderElement(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map(renderElement).filter((v) => v !== null)
    if (typeof node === 'object') {
      if (node.type === Fragment) return renderElement(node.props?.children)
      if (typeof node.type === 'function') return renderElement(node.type(node.props || {}))
      const props = node.props ? { ...node.props } : {}
      if ('children' in props) props.children = renderElement(props.children)
      return { type: node.type, props }
    }
    return null
  }

  function render(Component, props) {
    stateIdx = 0
    refIdx = 0
    effectIdx = 0
    pendingEffects = []
    const tree = renderElement({ type: Component, props })
    const toRun = pendingEffects
    pendingEffects = []
    for (const item of toRun) {
      if (typeof cleanups[item.idx] === 'function') cleanups[item.idx]()
      const cleanup = item.fn()
      cleanups[item.idx] = typeof cleanup === 'function' ? cleanup : null
    }
    return tree
  }

  function unmount() {
    for (let i = 0; i < cleanups.length; i += 1) {
      if (typeof cleanups[i] === 'function') cleanups[i]()
      cleanups[i] = null
    }
  }

  return { seeds, render, unmount }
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

describe('V14 model selector engine slot (static & hard rules)', () => {
  const slotSource = readFileSync(SLOT_SOURCE_PATH, 'utf8')
  const mainSource = readFileSync(MAIN_SOURCE_PATH, 'utf8')

  it('registers FleetModelEngineOptions in conversation.input.model.options and removes standalone fleet-new-chat-engine button', () => {
    assert.match(mainSource, /import\s*\{\s*FleetModelEngineOptions\s*\}\s*from\s*['"]\.\/bridge\/model-engine-options\.jsx['"]/u)
    assert.match(mainSource, /'conversation\.input\.model\.options'/u)
    assert.match(mainSource, /id:\s*'fleet-model-engine-options'/u)
    assert.match(mainSource, /order:\s*40\b/u)
    assert.match(mainSource, /inject:\s*\(sessionId\)\s*=>\s*\(\{\s*sessionId,\s*cwd:\s*resolveSessionCwd\(sessionId\)\s*\}\)/u)
    assert.doesNotMatch(mainSource, /fleet-new-chat-engine/u, 'standalone composer left engine button must be removed')
    assert.doesNotMatch(mainSource, /FleetNewChatEnginePicker/u, 'FleetNewChatEnginePicker must no longer be mounted by main.js')
  })

  it('passes all transport, theming, and UI hygiene hard rules in model-engine-options.jsx', () => {
    assert.doesNotMatch(slotSource, /\bfetch\s*\(/u, 'zero bare fetch()')
    assert.doesNotMatch(slotSource, /\bEventSource\b/u, 'zero EventSource')
    assert.doesNotMatch(slotSource, /\/plugin\/fleet\//u, 'zero bare /plugin/fleet/ routes')
    assert.doesNotMatch(slotSource, /<select\b/u, 'zero <select> elements')
    assert.doesNotMatch(slotSource, /backdrop-?filter|backdropFilter/iu, 'zero backdrop-filter')
    assert.doesNotMatch(slotSource, /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u, 'zero UI emoji')
    assert.doesNotMatch(slotSource, /--dsw-/u, 'zero --dsw-* tokens')
    assert.match(slotSource, /dsh-fleet-root/u, 'must wrap in .dsh-fleet-root')
    assert.match(slotSource, /ensureFleetStyles\s*\(\)/u, 'must call ensureFleetStyles() on mount')
    assert.match(slotSource, /--fleet-/u, 'must use --fleet-* design tokens')
    assert.match(slotSource, /spawnBridgedSession/u, 'must use spawnBridgedSession from fleet-bridge-store')
  })
})

describe('V14 model selector engine slot (manifest & runtime behavior)', { skip: !hasBun && 'bun is not installed' }, () => {
  let slotBundleCode
  let fullBundleCode

  before(() => {
    const slotBuild = build(['--entry', SLOT_SOURCE_PATH, '--no-legacy'])
    assert.equal(slotBuild.status, 0, slotBuild.stderr)
    slotBundleCode = slotBuild.code

    const fullBuild = build()
    assert.equal(fullBuild.status, 0, fullBuild.stderr)
    fullBundleCode = fullBuild.code
  })

  it('registers conversation.input.model.options in the built client manifest without fleet-new-chat-engine', async () => {
    const manifest = await recordManifest(fullBundleCode, { fileName: 'v14-client-build' })
    const slotRegs = manifest.calls.filter((c) => c.call === 'ctx.slots.register')
    const modelOptionsReg = slotRegs.find(
      (c) => c.args?.[0]?.name === 'conversation.input.model.options' && c.args?.[0]?.id === 'fleet-model-engine-options',
    )
    assert.ok(modelOptionsReg, 'conversation.input.model.options must be registered with id fleet-model-engine-options')
    assert.equal(modelOptionsReg.args[0].order, 40)

    const removedEngineBtn = slotRegs.find((c) => c.args?.[0]?.id === 'fleet-new-chat-engine')
    assert.equal(removedEngineBtn, undefined, 'standalone fleet-new-chat-engine slot must not be registered')

    const composerLeftChip = slotRegs.find(
      (c) => c.args?.[0]?.name === 'conversation.input.left' && c.args?.[0]?.id === 'fleet-target',
    )
    assert.ok(composerLeftChip, 'existing fleet-target composer chip must stay registered')
  })

  it('renders DSH 原生, installed ACP presets with V2 glyphs & 已安装 tags, and Herdr 新开 Pane, and wires dismiss/onOpenedSession', async () => {
    const harness = createHookHarness()
    const injectedStyles = []
    const fakeDoc = {
      head: { appendChild: (el) => { injectedStyles.push(el); return el } },
      documentElement: { setAttribute() {} },
      querySelectorAll: () => [],
      getElementById: () => null,
      createElement: (tag) => ({ tagName: tag, setAttribute() {}, textContent: '' }),
    }
    const { plugin } = loadBundle(slotBundleCode, harness.seeds, {
      fileName: 'model-engine-options.bundle.js',
      document: fakeDoc,
    })
    const { FleetModelEngineOptions } = plugin
    assert.equal(typeof FleetModelEngineOptions, 'function')

    const dismissed = []
    const opened = []
    const failures = []
    const spawnCalls = []
    const apiClient = {
      acp: {
        listAcp: async () => ({
          ok: true,
          presets: [
            { id: 'opencode-acp', name: 'OpenCode (ACP)', argv: ['opencode', 'acp'], binary: 'opencode', kind: 'opencode', available: true },
            { id: 'gemini-acp', name: 'Gemini CLI (ACP)', argv: ['gemini', '--experimental-acp'], binary: 'gemini', kind: 'gemini', available: true },
            { id: 'dsh-acp', name: 'DSH (ACP)', argv: ['dsh', 'acp'], binary: 'dsh', kind: 'dsh', available: true },
            { id: 'claude-code-acp', name: 'Claude Code (ACP)', argv: ['claude-code-acp'], binary: 'claude-code-acp', kind: 'claude', available: false },
          ],
        }),
      },
    }
    const spawnSession = async (opts) => {
      spawnCalls.push(clonePlain(opts))
      if (opts.engine === 'acp') return { ok: true, sessionId: `acp:${opts.presetId || 'default'}` }
      return { ok: true, sessionId: 'herdr:pane-42' }
    }

    const baseProps = {
      locked: false,
      dismiss: () => dismissed.push(true),
      reportFailure: (msg) => failures.push(msg),
      sessionId: 'dsh-native-session-1',
      cwd: '/workspace/demo',
      onOpenedSession: (sid, res) => opened.push({ sid, res }),
      apiClient,
      spawnSession,
    }

    // Initial mount triggers ensureFleetStyles() + listAcp()
    harness.render(FleetModelEngineOptions, baseProps)
    assert.ok(injectedStyles.length > 0, 'ensureFleetStyles() must inject styles on mount')
    await flushMicrotasks()

    // Re-render after listAcp() resolves
    const tree = harness.render(FleetModelEngineOptions, baseProps)
    assert.equal(tree.props.className, 'dsh-fleet-root')
    assert.equal(tree.props.style.height, 'auto')
    assert.equal(tree.props.style.width, '100%')
    assert.equal(tree.props.style.overflow, 'visible')
    assert.equal(tree.props.style.background, 'transparent')
    assert.ok(extractText(tree).includes('运行引擎'), 'section title 运行引擎 must render')

    const buttons = collectNodes(tree, (n) => n.type === 'button')
    assert.equal(buttons.length, 5, 'should render DSH + 3 installed ACP presets + Herdr')

    // 1. DSH 原生 row
    const dshBtn = buttons.find((b) => b.props['data-fleet-engine'] === 'dsh')
    assert.ok(dshBtn)
    assert.equal(dshBtn.props.role, 'menuitemradio')
    assert.equal(dshBtn.props['aria-checked'], true)
    assert.ok(extractText(dshBtn).includes('DSH 原生'))
    const dshGlyph = collectNodes(dshBtn, (n) => n.type === 'svg' && n.props['data-agent-glyph'] === 'dsh')
    assert.equal(dshGlyph.length, 1, 'DSH row must render dsh AgentGlyph')
    const dshCheck = collectNodes(dshBtn, (n) => n.props?.['data-fleet-engine-check'] === 'true')
    assert.equal(dshCheck.length, 1, 'DSH row must show active check on non-bridged session')
    dshBtn.props.onClick()
    assert.equal(dismissed.length, 1, 'clicking DSH 原生 must call dismiss()')

    // 2. Installed ACP rows
    const acpButtons = buttons.filter((b) => b.props['data-fleet-engine'] === 'acp')
    assert.equal(acpButtons.length, 3, 'only available=true ACP presets should render')
    assert.deepEqual(
      acpButtons.map((b) => b.props['data-fleet-preset']),
      ['opencode-acp', 'gemini-acp', 'dsh-acp'],
    )
    for (const [idx, expectedGlyph] of [[0, 'opencode'], [1, 'gemini'], [2, 'dsh']]) {
      const btn = acpButtons[idx]
      assert.ok(extractText(btn).includes('已安装'), 'installed ACP row must show 已安装 tag')
      const glyph = collectNodes(btn, (n) => n.type === 'svg' && n.props['data-agent-glyph'] === expectedGlyph)
      assert.equal(glyph.length, 1, `preset #${idx} must render ${expectedGlyph} AgentGlyph`)
    }

    // Click OpenCode (ACP)
    acpButtons[0].props.onClick()
    await flushMicrotasks()
    assert.deepEqual(spawnCalls[0], {
      engine: 'acp',
      presetId: 'opencode-acp',
      argv: ['opencode', 'acp'],
      cwd: '/workspace/demo',
    })
    assert.equal(dismissed.length, 2, 'successful ACP spawn must call dismiss()')
    assert.equal(opened.length, 1)
    assert.equal(opened[0].sid, 'acp:opencode-acp')

    // 3. Herdr 新开 Pane row
    const herdrBtn = buttons.find((b) => b.props['data-fleet-engine'] === 'herdr')
    assert.ok(herdrBtn)
    const herdrText = extractText(herdrBtn)
    assert.ok(herdrText.includes('Herdr 新开 Pane'))
    assert.ok(herdrText.includes('当前工作区新建交互终端/Agent'))
    const herdrGlyph = collectNodes(herdrBtn, (n) => n.type === 'svg' && n.props['data-agent-glyph'] === 'herdr')
    assert.equal(herdrGlyph.length, 1, 'Herdr row must render herdr AgentGlyph')

    herdrBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(spawnCalls[1], { engine: 'herdr', cwd: '/workspace/demo' })
    assert.equal(dismissed.length, 3, 'successful Herdr spawn must call dismiss()')
    assert.equal(opened.length, 2)
    assert.equal(opened[1].sid, 'herdr:pane-42')
    assert.deepEqual(failures, [])

    harness.unmount()
  })

  it('falls back gracefully to a single ACP Agent entry when listAcp fails or returns none installed', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(slotBundleCode, harness.seeds, { fileName: 'model-engine-fallback.bundle.js' })
    const { FleetModelEngineOptions } = plugin
    const spawnCalls = []

    const props = {
      locked: false,
      dismiss: () => {},
      reportFailure: () => {},
      sessionId: 'dsh-native-2',
      cwd: '/workspace/fallback',
      onOpenedSession: () => {},
      apiClient: { acp: { listAcp: async () => { throw new Error('offline') } } },
      spawnSession: async (opts) => { spawnCalls.push(clonePlain(opts)); return { ok: true, sessionId: 'acp:fallback-1' } },
    }

    harness.render(FleetModelEngineOptions, props)
    await flushMicrotasks()
    const tree = harness.render(FleetModelEngineOptions, props)
    const acpButtons = collectNodes(tree, (n) => n.type === 'button' && n.props['data-fleet-engine'] === 'acp')
    assert.equal(acpButtons.length, 1, 'must render single fallback ACP Agent entry')
    assert.ok(extractText(acpButtons[0]).includes('ACP Agent'))
    assert.equal(extractText(acpButtons[0]).includes('已安装'), false, 'fallback entry should not claim 已安装')
    const glyph = collectNodes(acpButtons[0], (n) => n.type === 'svg' && n.props['data-agent-glyph'] === 'acp')
    assert.equal(glyph.length, 1, 'fallback ACP entry must render acp AgentGlyph')

    acpButtons[0].props.onClick()
    await flushMicrotasks()
    assert.deepEqual(spawnCalls[0], { engine: 'acp', cwd: '/workspace/fallback' })
    harness.unmount()
  })

  it('disables all action rows when locked=true or busy, and reports spawn failures via reportFailure()', async () => {
    const harness = createHookHarness()
    const { plugin } = loadBundle(slotBundleCode, harness.seeds, { fileName: 'model-engine-locked-err.bundle.js' })
    const { FleetModelEngineOptions } = plugin

    const dismissed = []
    const opened = []
    const failures = []
    let spawnCount = 0

    // Case A: locked = true
    const lockedProps = {
      locked: true,
      dismiss: () => dismissed.push(true),
      reportFailure: (msg) => failures.push(msg),
      sessionId: 'dsh-native-3',
      cwd: '/workspace/locked',
      onOpenedSession: (sid) => opened.push(sid),
      apiClient: { acp: { listAcp: async () => ({ ok: true, presets: [] }) } },
      spawnSession: async () => { spawnCount += 1; return { ok: true, sessionId: 'herdr:never' } },
    }
    const lockedTree = harness.render(FleetModelEngineOptions, lockedProps)
    const lockedButtons = collectNodes(lockedTree, (n) => n.type === 'button')
    assert.ok(lockedButtons.length >= 3)
    for (const btn of lockedButtons) {
      assert.equal(btn.props.disabled, true, 'all rows must be disabled when locked=true')
      btn.props.onClick()
    }
    await flushMicrotasks()
    assert.equal(dismissed.length, 0)
    assert.equal(spawnCount, 0)
    assert.equal(opened.length, 0)

    // Case B: busy while spawn is pending disables all rows
    let resolvePending
    const pendingProps = {
      ...lockedProps,
      locked: false,
      spawnSession: () => new Promise((resolve) => { resolvePending = resolve }),
    }
    const preBusyTree = harness.render(FleetModelEngineOptions, pendingProps)
    const herdrPendingBtn = collectNodes(preBusyTree, (n) => n.type === 'button' && n.props['data-fleet-engine'] === 'herdr')[0]
    herdrPendingBtn.props.onClick()
    const busyTree = harness.render(FleetModelEngineOptions, pendingProps)
    for (const btn of collectNodes(busyTree, (n) => n.type === 'button')) {
      assert.equal(btn.props.disabled, true, 'all rows must be disabled while busy')
    }
    resolvePending({ ok: true, sessionId: 'herdr:busy-done' })
    await flushMicrotasks()
    assert.equal(dismissed.length, 1)
    assert.deepEqual(opened, ['herdr:busy-done'])

    // Case C: spawn returns { ok: false, message }
    const failResultProps = {
      ...lockedProps,
      locked: false,
      spawnSession: async () => ({ ok: false, message: 'ACP executable unavailable' }),
    }
    const failTree = harness.render(FleetModelEngineOptions, failResultProps)
    const acpBtn = collectNodes(failTree, (n) => n.type === 'button' && n.props['data-fleet-engine'] === 'acp')[0]
    acpBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(failures, ['ACP executable unavailable'])
    assert.equal(dismissed.length, 1)
    assert.deepEqual(opened, ['herdr:busy-done'])

    // Case D: spawn throws Error
    const throwProps = {
      ...lockedProps,
      locked: false,
      spawnSession: async () => { throw new Error('herdr socket closed') },
    }
    const throwTree = harness.render(FleetModelEngineOptions, throwProps)
    const herdrBtn = collectNodes(throwTree, (n) => n.type === 'button' && n.props['data-fleet-engine'] === 'herdr')[0]
    herdrBtn.props.onClick()
    await flushMicrotasks()
    assert.deepEqual(failures, ['ACP executable unavailable', 'herdr socket closed'])
    assert.equal(dismissed.length, 1)
    assert.deepEqual(opened, ['herdr:busy-done'])

    harness.unmount()
  })
})
