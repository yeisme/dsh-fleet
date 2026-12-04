import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_VIEWS,
  evaluateDomSnapshot,
  runSelfTest,
} from '../scripts/taste-gate.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('V25 Phase 3B: 3-View Convergence, Bots Migration, ECharts/⌘K Removal & Viewports', () => {
  it('converges Fleet navigation to 3 views (live/teams/nodes) with route aliases and removes onFallbackDemo', () => {
    const mainSrc = read('src/main.js')
    const fleetViewSrc = read('src/app/fleet-view-impl.jsx')
    const errBoundarySrc = read('src/fleet/error-boundary.jsx')

    assert.match(mainSrc, /FLEET_VIEW_NAMES\s*=\s*new Set\(\['live',\s*'teams',\s*'nodes'\]\)/)
    assert.match(mainSrc, /monitor:\s*'live'/)
    assert.match(mainSrc, /topology:\s*'live'/)
    assert.match(mainSrc, /connections:\s*'nodes'/)
    assert.equal(mainSrc.includes('onFallbackDemo'), false, 'src/main.js must not pass onFallbackDemo')
    assert.equal(errBoundarySrc.includes('onFallbackDemo'), false, 'FleetErrorBoundary must not render fake demo fallback')

    assert.match(fleetViewSrc, /FLEET_PAGE_VIEWS\s*=\s*Object\.freeze\(\['live',\s*'teams',\s*'nodes'\]\)/)
    assert.ok(fleetViewSrc.includes('data-fleet-nav="live"'))
    assert.ok(fleetViewSrc.includes('data-fleet-nav="teams"'))
    assert.ok(fleetViewSrc.includes('data-fleet-nav="nodes"'))
    assert.equal(fleetViewSrc.includes('FleetCommandPalette'), false, '⌘K command palette must be removed')
    assert.ok(fleetViewSrc.includes('showDevFixture'), 'Fixture dropdown must be gated on devMode')
  })

  it('migrates BotsSection into src/features/teams/ and strips Herdr sync toggles from nodes', () => {
    assert.equal(fs.existsSync(path.join(ROOT, 'src/features/teams/bots-section.jsx')), true)
    assert.equal(fs.existsSync(path.join(ROOT, 'src/features/connections/sections/bots/index.jsx')), false)

    const teamsSrc = read('src/features/teams/index.jsx')
    const connViewSrc = read('src/features/connections/connections-view.jsx')
    const wsSyncSrc = read('src/features/connections/sections/workspace-sync/index.jsx')

    assert.ok(teamsSrc.includes("from './bots-section.jsx'"))
    assert.ok(teamsSrc.includes('外部 Bot 与通知'))
    assert.equal(connViewSrc.includes('BotsSection'), false)
    assert.equal(wsSyncSrc.includes('同步 Herdr 工作区'), false, 'obsolete Herdr-to-DSH sync toggle must be removed')
    assert.equal(wsSyncSrc.includes('sync-herdr'), false)
  })

  it('wires viewports lease lifecycle in FleetPaneView and abort cleanup in src/main.js', () => {
    const paneViewSrc = read('src/fleet/pane-view.jsx')
    const surfaceSrc = read('src/ui/viewport/use-agent-surface.js')
    const hookSrc = read('src/ui/viewport/use-viewport-lease.js')
    const registrySrc = read('src/ui/viewport/lease-registry.js')
    const mainSrc = read('src/main.js')

    // V26: the lease lifecycle moved into the shared hook + registry (one multiplexed stream per page).
    assert.ok(paneViewSrc.includes('export async function releaseViewportLeaseForPane'))
    assert.ok(paneViewSrc.includes('useAgentSurface('))
    assert.ok(surfaceSrc.includes('useViewportLease('))
    assert.ok(hookSrc.includes('viewports.open('))
    assert.ok(hookSrc.includes('registry.acquire('))
    assert.ok(registrySrc.includes('domain.streamMany('))
    assert.ok(registrySrc.includes('domain?.heartbeat?.('))
    assert.ok(registrySrc.includes('domain?.close?.('))
    assert.ok(mainSrc.includes('releaseViewportLeaseForPane(paneId)'))
  })

  it('updates taste-gate to 3 views and fails when 0 scope roots are found', () => {
    assert.deepEqual([...DEFAULT_VIEWS], ['live', 'teams', 'nodes'])
    const selfTest = runSelfTest()
    assert.equal(selfTest.ok, true)

    const zeroScope = evaluateDomSnapshot({ scopeRootCount: 0, nestingChains: [] }, 'empty-dom')
    assert.equal(zeroScope.missingScopeRoot, true, 'taste-gate must flag missingScopeRoot when scopeRootCount === 0')

    const withScope = evaluateDomSnapshot({ scopeRootCount: 1, nestingChains: [] }, 'valid-dom')
    assert.equal(withScope.missingScopeRoot, false)
  })
})
