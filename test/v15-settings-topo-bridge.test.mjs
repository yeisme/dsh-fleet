import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'
import { scanText } from './helpers/hard-rules.mjs'

const readSource = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const seedStubs = () => ({
  ...Object.fromEntries(SEEDS.map((spec) => [spec, {}])),
  react: permissiveReact(),
  'react/jsx-runtime': {
    jsx: (type, props, key) => ({ $$: 'element', type, props, key }),
    jsxs: (type, props, key) => ({ $$: 'element', type, props, key }),
    Fragment: Symbol.for('react.fragment'),
  },
  'react-dom': { createPortal: (...a) => ({ $$: 'portal', a }) },
  '@tanstack/react-virtual': { useVirtualizer: () => ({}) },
})

const CONNECTION_FILES = [
  'src/features/connections/connections-view.jsx',
  'src/features/connections/model.js',
  'src/features/connections/sections/acp/index.jsx',
  'src/features/connections/sections/bots/index.jsx',
  'src/features/connections/sections/herdr/index.jsx',
  'src/features/connections/sections/toolchain/index.jsx',
  'src/features/connections/sections/workspace-sync/index.jsx',
]

describe('V15 Settings, Topology & Native Bridge Polish', () => {
  let bridgeMod

  before(() => {
    const bridgeBuild = build(['--entry', path.join(ROOT, 'src/bridge/native-chat-bridge.jsx'), '--no-legacy'])
    assert.equal(bridgeBuild.status, 0, bridgeBuild.stderr)
    bridgeMod = simulateLoader(bridgeBuild.code, seedStubs(), { fileName: 'native-chat-bridge.js' }).plugin
  })

  it('removes uppercase English eyebrows and violet chrome in Connections & Settings', () => {
    const connectionsView = readSource('src/features/connections/connections-view.jsx')
    const acpSection = readSource('src/features/connections/sections/acp/index.jsx')
    const connectionsCss = readSource('src/ui/styles/13-connections.css')

    for (const rel of CONNECTION_FILES) {
      const src = readSource(rel)
      assert.doesNotMatch(src, /SYSTEM SETTINGS|SECTION\s+\d+|connections-eyebrow/, `${rel} must not contain uppercase eyebrow labels`)
    }
    assert.doesNotMatch(connectionsCss, /\.connections-eyebrow/, '13-connections.css must remove .connections-eyebrow')

    assert.doesNotMatch(connectionsView, /tone:\s*['"]violet['"]/, 'connections-view.jsx must not use violet tone')
    assert.match(connectionsView, /acp:\s*\{\s*icon:\s*IconRadio,\s*tone:\s*['"]teal['"]\s*\}/, 'acp icon tone must be teal')
    assert.doesNotMatch(acpSection, /tone=['"]violet['"]/, 'ACP section header icon must not use violet tone')
    assert.match(acpSection, /tone=['"]teal['"]/, 'ACP section header icon must use teal tone')

    assert.match(connectionsView, /引擎与同步/)
    assert.match(acpSection, /ACP 引擎/)
    assert.match(readSource('src/features/connections/sections/workspace-sync/index.jsx'), /工作区同步与隐藏/)
    assert.match(readSource('src/features/connections/sections/herdr/index.jsx'), /Herdr 守护进程/)
    assert.match(readSource('src/features/connections/sections/bots/index.jsx'), /外部 Bot 与通知/)
    assert.match(readSource('src/features/connections/sections/toolchain/index.jsx'), /工具链与编队蓝图/)
  })

  it('uses macOS Settings grouped hairline .connections-group list instead of floating boxes', () => {
    const connectionsCss = readSource('src/ui/styles/13-connections.css')
    const acpSection = readSource('src/features/connections/sections/acp/index.jsx')
    const botsSection = readSource('src/features/connections/sections/bots/index.jsx')
    const toolchainSection = readSource('src/features/connections/sections/toolchain/index.jsx')

    assert.match(connectionsCss, /\.connections-group/, '13-connections.css must define .connections-group')
    assert.match(connectionsCss, /\.connections-group>\.connections-row\{[^}]*border-bottom:1px solid var\(--fl-edge\)/, 'grouped rows must use 1px solid var(--fl-edge) bottom hairlines')
    assert.match(connectionsCss, /--fl-r-lg/, '13-connections.css must use --fl-r-lg')
    assert.match(acpSection, /className="connections-group"/, 'ACP CLI & history lists must use .connections-group')
    assert.match(botsSection, /className="connections-group"/, 'Bots list must use .connections-group')
    assert.match(toolchainSection, /className="connections-group"/, 'Blueprints list must use .connections-group')
  })

  it('polishes Topology with 1px hairline edges, --fl-inset-top cards, and opaque --fl-r-lg fly-palette', () => {
    const topoJsx = readSource('src/fleet/topology-view.jsx')
    const topoCss = readSource('src/ui/styles/11-topology.css')

    assert.match(topoJsx, /strokeWidth\s*=\s*highlighted\s*\?\s*1\.75\s*:\s*1\b/, 'default topology edge stroke must be 1px hairline')
    assert.match(topoJsx, /--fl-inset-top/, 'topology cards must use --fl-inset-top subtle dark highlight')
    assert.doesNotMatch(topoJsx, /dsh-fleet-topology-hint|单击节点弹出详情/, 'topology header must remove explanatory fluff caption')
    assert.doesNotMatch(topoJsx, /tone=['"]violet['"]|bot\s*\?\s*['"]violet['"]/, 'topology cards must not use violet tone')

    assert.match(topoCss, /\.topology-fly-palette\{[^}]*border-radius:var\(--fl-r-lg/, '.topology-fly-palette must use --fl-r-lg')
    assert.match(topoCss, /\.topology-fly-palette\{[^}]*background:var\(--fl-bg-popover-solid\)/, '.topology-fly-palette must use opaque --fl-bg-popover-solid')
  })

  it('renders FleetSidebarSessionHover borderless and transparent inheriting DSH tooltip colors', () => {
    const slotsSrc = readSource('src/bridge/sidebar-workspace-slots.jsx')
    const hoverMatch = slotsSrc.match(/export function FleetSidebarSessionHover[\s\S]*?\n\}/)
    assert.ok(hoverMatch, 'FleetSidebarSessionHover must exist')
    const hoverBody = hoverMatch[0]

    assert.doesNotMatch(hoverBody, /dsh-fleet-root/, 'hover card must not wrap in dsh-fleet-root (avoids opaque white-box clash)')
    assert.doesNotMatch(hoverBody, /SOLID_POPOVER|boxShadow:\s*['"]0\s+8px/, 'hover card must not apply opaque popover bg or heavy shadow')
    assert.match(hoverBody, /background:\s*['"]transparent['"]/, 'hover card must use transparent background')
    assert.match(hoverBody, /border:\s*['"]none['"]/, 'hover card must be borderless')
    assert.match(hoverBody, /color:\s*['"]inherit['"]/, 'hover card must inherit host tooltip text color')
    assert.match(hoverBody, /opacity:\s*0\.72/, 'hover card meta must use muted opacity 0.72')
  })

  it('createAutoActivateGuard retries along [0, 60, 180, 360]ms and stops once fleet tab is active', () => {
    assert.deepEqual([...bridgeMod.DEFAULT_AUTO_ACTIVATE_DELAYS], [0, 60, 180, 360])

    const scheduled = []
    const cancelledHandles = []
    let nextHandle = 1
    let active = false
    const calls = []

    const guard = bridgeMod.createAutoActivateGuard({
      sessionId: 'sess-herdr-1',
      activate: (id) => {
        calls.push(id)
        if (calls.length === 2) active = true
      },
      isFleetTabActive: () => active,
      schedule: (fn, delay) => {
        const handle = nextHandle++
        scheduled.push({ handle, delay, fn, cancelled: false })
        return handle
      },
      cancelSchedule: (handle) => {
        cancelledHandles.push(handle)
        const item = scheduled.find((entry) => entry.handle === handle)
        if (item) item.cancelled = true
      },
    })

    guard.start()
    // 0ms fired synchronously, 3 delayed retries queued (60, 180, 360)
    assert.deepEqual(calls, ['sess-herdr-1'])
    assert.deepEqual(scheduled.map((s) => s.delay), [60, 180, 360])
    assert.equal(guard.pendingCount(), 3)

    // Fire 60ms timer -> activates and marks fleet tab active -> cancels remaining 180ms & 360ms
    scheduled[0].fn()
    assert.deepEqual(calls, ['sess-herdr-1', 'sess-herdr-1'])
    assert.equal(guard.isSatisfied(), true)
    assert.equal(guard.pendingCount(), 0)
    assert.deepEqual(cancelledHandles, [2, 3])

    // Subsequent stray callbacks do nothing
    scheduled[1].fn()
    scheduled[2].fn()
    assert.equal(calls.length, 2)
  })

  it('createAutoActivateGuard cancels all remaining retries immediately when user manually switches tab', () => {
    const scheduled = []
    const cancelledHandles = []
    let nextHandle = 1
    const calls = []

    const guard = bridgeMod.createAutoActivateGuard({
      sessionId: 'sess-acp-2',
      activate: (id) => calls.push(id),
      isFleetTabActive: () => false,
      schedule: (fn, delay) => {
        const handle = nextHandle++
        scheduled.push({ handle, delay, fn })
        return handle
      },
      cancelSchedule: (handle) => cancelledHandles.push(handle),
    })

    guard.start()
    assert.equal(calls.length, 1)
    assert.equal(guard.pendingCount(), 3)

    // User clicks native `对话` tab before 60ms timer fires
    guard.cancelByUser()
    assert.equal(guard.isUserCancelled(), true)
    assert.equal(guard.isCancelled(), true)
    assert.equal(guard.pendingCount(), 0)
    assert.deepEqual(cancelledHandles, [1, 2, 3])

    // Even if a timer callback were invoked later, it must never re-activate fleet tab
    for (const item of scheduled) item.fn()
    assert.equal(calls.length, 1)
  })

  it('isNonFleetTabTarget distinguishes DSH native tabs from Herdr / ACP tab', () => {
    const makeTab = (text, id = '') => ({
      textContent: text,
      id,
      getAttribute: (name) => (name === 'data-tab-id' ? id : ''),
      closest: (sel) => (sel.includes('[role="tab"]') ? tab : null),
    })
    let tab = makeTab('对话', 'chat')
    assert.equal(bridgeMod.isNonFleetTabTarget(tab), true)

    tab = makeTab('Herdr / ACP', 'fleet-session')
    assert.equal(bridgeMod.isNonFleetTabTarget(tab), false)

    const nonTab = { closest: () => null }
    assert.equal(bridgeMod.isNonFleetTabTarget(nonTab), false)
  })

  it('enforces repo hard rules (zero backdrop-filter, zero <select>, zero emoji, zero --dsw-* in owned CSS)', () => {
    const ownedFiles = [
      ...CONNECTION_FILES,
      'src/ui/styles/13-connections.css',
      'src/fleet/topology-view.jsx',
      'src/ui/styles/11-topology.css',
      'src/bridge/sidebar-workspace-slots.jsx',
      'src/bridge/native-chat-bridge.jsx',
    ]
    for (const rel of ownedFiles) {
      const src = readSource(rel)
      const issues = scanText(src, rel)
      assert.equal(issues.length, 0, `${rel} hard-rule violations: ${JSON.stringify(issues)}`)
    }
    for (const cssRel of ['src/ui/styles/13-connections.css', 'src/ui/styles/11-topology.css']) {
      const css = readSource(cssRel)
      assert.equal(css.includes('--dsw-'), false, `${cssRel} must not contain --dsw-* tokens`)
    }
  })
})
