import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  LENS_STORAGE_KEY,
  TOPOLOGY_LENSES,
  ZOOM_MAX,
  ZOOM_MIN,
  clampZoom,
  classifyNodeTone,
  computeRelatedNodeIds,
  createCanvasTransform,
  createInspectState,
  extractScreenPreviewLines,
  fitCanvasTransform,
  panTransform,
  reduceInspectState,
  zoomAroundPoint,
} from '../src/fleet/topology-helpers.js'

describe('V8 Topology 2D Infinite Canvas Pan & Zoom Math', () => {
  it('clamps zoom strictly to [0.45, 1.85] and handles non-finite inputs safely', () => {
    assert.equal(ZOOM_MIN, 0.45)
    assert.equal(ZOOM_MAX, 1.85)
    assert.equal(clampZoom(0.1), 0.45)
    assert.equal(clampZoom(0.45), 0.45)
    assert.equal(clampZoom(1), 1)
    assert.equal(clampZoom(1.85), 1.85)
    assert.equal(clampZoom(3.5), 1.85)
    assert.equal(clampZoom(0), 1)
    assert.equal(clampZoom(-2), 1)
    assert.equal(clampZoom(Number.NaN), 1)
    assert.equal(clampZoom(Number.POSITIVE_INFINITY), 1)
  })

  it('creates normalized canvas transforms and translates accurately via panTransform', () => {
    const t0 = createCanvasTransform()
    assert.deepEqual(t0, { x: 0, y: 0, scale: 1 })

    const t1 = createCanvasTransform({ x: 12.345, y: -40.2, scale: 5 })
    assert.deepEqual(t1, { x: 12.35, y: -40.2, scale: 1.85 })

    const panned = panTransform(t1, 20, -10.5)
    assert.deepEqual(panned, { x: 32.35, y: -50.7, scale: 1.85 })
  })

  it('keeps the focal world coordinate stationary during zoomAroundPoint', () => {
    const start = createCanvasTransform({ x: 40, y: -20, scale: 1 })
    const cx = 320
    const cy = 200
    const worldXBefore = (cx - start.x) / start.scale
    const worldYBefore = (cy - start.y) / start.scale

    const zoomedIn = zoomAroundPoint(start, 1.5, cx, cy)
    assert.equal(zoomedIn.scale, 1.5)
    const screenXAfter = zoomedIn.x + worldXBefore * zoomedIn.scale
    const screenYAfter = zoomedIn.y + worldYBefore * zoomedIn.scale
    assert.ok(Math.abs(screenXAfter - cx) < 0.05, `focal X drifted: ${screenXAfter} vs ${cx}`)
    assert.ok(Math.abs(screenYAfter - cy) < 0.05, `focal Y drifted: ${screenYAfter} vs ${cy}`)

    // Clamped zoom above max keeps focal point fixed at 1.85
    const zoomedMax = zoomAroundPoint(zoomedIn, 9, cx, cy)
    assert.equal(zoomedMax.scale, 1.85)
    const screenXMax = zoomedMax.x + worldXBefore * zoomedMax.scale
    const screenYMax = zoomedMax.y + worldYBefore * zoomedMax.scale
    assert.ok(Math.abs(screenXMax - cx) < 0.05)
    assert.ok(Math.abs(screenYMax - cy) < 0.05)

    // Same scale returns unchanged coordinates
    const unchanged = zoomAroundPoint(zoomedMax, 1.85, cx, cy)
    assert.deepEqual(unchanged, zoomedMax)
  })

  it('computes centered fitCanvasTransform within safe zoom bounds', () => {
    const fitted = fitCanvasTransform({ width: 1200, height: 800 }, { width: 900, height: 600 }, 24)
    assert.ok(fitted.scale >= ZOOM_MIN && fitted.scale <= 1.05)
    assert.ok(fitted.x >= 24)
    assert.ok(fitted.y >= 24)

    const fallback = fitCanvasTransform({ width: 0, height: 0 }, { width: 900, height: 600 })
    assert.deepEqual(fallback, { x: 0, y: 0, scale: 1 })
  })

  it('exports all 5 expected topology lenses and storage key', () => {
    assert.equal(LENS_STORAGE_KEY, 'dsh-fleet:structure-lens')
    assert.deepEqual(TOPOLOGY_LENSES, ['graph', '3d', 'worktrees', 'spatial', 'hierarchy'])
  })
})

describe('V8 Node Tone Classification & Idle Shell Red-Dot Prevention', () => {
  const now = 1_700_000_000_000

  it('ALWAYS classifies raw/idle shells (pane.agent === null) as calm shell/slate — NEVER red/error/coral', () => {
    const shellVariants = [
      { id: 'w1:s1', agent: null, status: 'idle' },
      { id: 'w1:s2', agent: null, status: 'unknown' },
      { id: 'w1:s3', agent: null, status: 'error' },
      { id: 'w1:s4', agent: null, status: 'stalled', stalled: true },
      { id: 'w1:s5', agent: null, status: 'working', outputAt: now - 900_000 },
      { id: 'w1:s6', agent: null },
    ]

    for (const shell of shellVariants) {
      const info = classifyNodeTone(shell, now)
      assert.equal(info.status, 'shell', `shell ${shell.id} status must be 'shell'`)
      assert.equal(info.tone, 'slate', `shell ${shell.id} tone must be 'slate'`)
      assert.equal(info.iconTone, 'slate', `shell ${shell.id} iconTone must be 'slate'`)
      assert.equal(info.isShell, true)
      assert.match(info.dotClass, /dsh-fleet-dot--shell/)
      assert.match(info.dotClass, /dsh-fleet-dot--idle/)
      assert.doesNotMatch(info.dotClass, /unknown|error|stalled/)
      assert.notEqual(info.tone, 'coral')
      assert.notEqual(info.tone, 'error')
    }
  })

  it('maps agent statuses accurately without deprecated tokens', () => {
    const working = classifyNodeTone(
      { id: 'w1:p1', agent: { kind: 'agy' }, status: 'working', outputAt: now - 5_000 },
      now,
    )
    assert.equal(working.status, 'working')
    assert.equal(working.tone, 'blue')
    assert.equal(working.isShell, false)

    const stalled = classifyNodeTone(
      { id: 'w1:p2', agent: { kind: 'claude' }, status: 'working', outputAt: now - 600_000 },
      now,
    )
    assert.equal(stalled.status, 'stalled')
    assert.equal(stalled.tone, 'coral')

    const blocked = classifyNodeTone(
      { id: 'w1:p3', agent: { kind: 'codex' }, status: 'blocked' },
      now,
    )
    assert.equal(blocked.status, 'blocked')
    assert.equal(blocked.tone, 'amber')

    const done = classifyNodeTone(
      { id: 'w1:p4', agent: { kind: 'pi' }, status: 'done' },
      now,
    )
    assert.equal(done.status, 'done')
    assert.equal(done.tone, 'emerald')
    assert.match(done.color, /state-success|fleet-c-success/)

    const idle = classifyNodeTone(
      { id: 'w1:p5', agent: { kind: 'opencode' }, status: 'idle' },
      now,
    )
    assert.equal(idle.status, 'idle')
    assert.equal(idle.tone, 'slate')

    const unknownAgent = classifyNodeTone(
      { id: 'w1:p6', agent: { kind: 'agy' }, status: 'unknown' },
      now,
    )
    assert.equal(unknownAgent.tone, 'slate')
    assert.doesNotMatch(unknownAgent.dotClass, /unknown|error/)
  })
})

describe('V8 Two-Stage Click State Machine (reduceInspectState)', () => {
  it('1st click opens NodeDetailSheet WITHOUT navigating; switching updates sheet; re-clicking or CLOSE dismisses', () => {
    const s0 = createInspectState()
    assert.deepEqual(s0, {
      inspectedPaneId: null,
      sheetOpen: false,
      navigatePaneId: null,
      lastInteraction: null,
    })

    // 1st click on pane A -> opens sheet, MUST NOT navigate
    const s1 = reduceInspectState(s0, { type: 'INSPECT', paneId: 'w1:p1' })
    assert.equal(s1.inspectedPaneId, 'w1:p1')
    assert.equal(s1.sheetOpen, true)
    assert.equal(s1.navigatePaneId, null)
    assert.equal(s1.lastInteraction, 'inspect')

    // Click different pane B -> switches sheet, still MUST NOT navigate
    const s2 = reduceInspectState(s1, { type: 'INSPECT', paneId: 'w1:p2' })
    assert.equal(s2.inspectedPaneId, 'w1:p2')
    assert.equal(s2.sheetOpen, true)
    assert.equal(s2.navigatePaneId, null)

    // Click same pane B again (toggleSame default true) -> dismisses sheet
    const s3 = reduceInspectState(s2, { type: 'INSPECT', paneId: 'w1:p2' })
    assert.equal(s3.inspectedPaneId, null)
    assert.equal(s3.sheetOpen, false)
    assert.equal(s3.navigatePaneId, null)
    assert.equal(s3.lastInteraction, 'dismiss')

    // INSPECT with toggleSame: false keeps sheet open on repeated click (e.g., 3D selection)
    const s4 = reduceInspectState(s2, { type: 'INSPECT', paneId: 'w1:p2', toggleSame: false })
    assert.equal(s4.inspectedPaneId, 'w1:p2')
    assert.equal(s4.sheetOpen, true)
    assert.equal(s4.navigatePaneId, null)

    // Explicit CLOSE dismisses
    const s5 = reduceInspectState(s4, { type: 'CLOSE' })
    assert.equal(s5.inspectedPaneId, null)
    assert.equal(s5.sheetOpen, false)
    assert.equal(s5.navigatePaneId, null)
  })

  it('ENTER (double-click or clicking 进入工作台对话) triggers navigation and closes sheet', () => {
    const inspected = reduceInspectState(createInspectState(), { type: 'INSPECT', paneId: 'w1:p1' })
    assert.equal(inspected.navigatePaneId, null)

    // ENTER using currently inspected pane
    const entered = reduceInspectState(inspected, { type: 'ENTER' })
    assert.equal(entered.navigatePaneId, 'w1:p1')
    assert.equal(entered.sheetOpen, false)
    assert.equal(entered.inspectedPaneId, null)
    assert.equal(entered.lastInteraction, 'enter')

    // Consuming navigation clears navigatePaneId cleanly
    const consumed = reduceInspectState(entered, { type: 'CONSUME_NAVIGATION' })
    assert.equal(consumed.navigatePaneId, null)

    // Direct double-click ENTER with explicit paneId even from idle state
    const direct = reduceInspectState(createInspectState(), { type: 'ENTER', paneId: 'w2:p9' })
    assert.equal(direct.navigatePaneId, 'w2:p9')
    assert.equal(direct.sheetOpen, false)
  })

  it('SYNC_PANES closes sheet automatically when the inspected pane disappears', () => {
    const open = reduceInspectState(createInspectState(), { type: 'INSPECT', paneId: 'w1:p1' })
    const kept = reduceInspectState(open, { type: 'SYNC_PANES', paneIds: ['w1:p1', 'w1:p2'] })
    assert.equal(kept.sheetOpen, true)
    assert.equal(kept.inspectedPaneId, 'w1:p1')

    const closed = reduceInspectState(open, { type: 'SYNC_PANES', paneIds: ['w1:p2'] })
    assert.equal(closed.sheetOpen, false)
    assert.equal(closed.inspectedPaneId, null)
  })
})

describe('V8 Screen Preview Excerpt & Upstream/Downstream Graph Chain Highlight', () => {
  it('strips ANSI sequences and TUI footer chrome and returns last 6 meaningful lines', () => {
    const raw = [
      '\u001b[1;34mStep 1:\u001b[0m Reading topology-view.jsx',
      'Step 2: Designing pan/zoom canvas',
      'Step 3: Fixing idle shell dot tone',
      'Step 4: Adding frosted glass NodeDetailSheet',
      'Step 5: Upgrading 5-lens switcher',
      'Step 6: Running unit tests',
      'Step 7: All checks green',
      '──────────────────────────',
      'GPT-6.2-Sol xhigh · repo · fix/branch · Context 39%',
      '← for agents · ? for shortcuts   1 warning · f2 to view',
    ].join('\n')

    const lines = extractScreenPreviewLines(raw, 6)
    assert.equal(lines.length, 6)
    assert.equal(lines[0], 'Step 2: Designing pan/zoom canvas')
    assert.equal(lines[5], 'Step 7: All checks green')
    assert.ok(lines.every((l) => !l.includes('Context 39%') && !l.includes('for shortcuts')))
  })

  it('traces upstream workspaces and downstream swarm workers for hover chain highlight', () => {
    const edges = [
      { id: 'e1', from: 'ws:local:app', to: 'node:w1:p1' },
      { id: 'e2', from: 'node:w1:p1', to: 'swarm:w1:p1:worker-a' },
      { id: 'e3', from: 'ws:local:other', to: 'node:w2:p1' },
    ]

    const fromAgent = computeRelatedNodeIds(edges, 'node:w1:p1')
    assert.deepEqual([...fromAgent.nodeIds].sort(), ['node:w1:p1', 'swarm:w1:p1:worker-a', 'ws:local:app'])
    assert.deepEqual([...fromAgent.edgeIds].sort(), ['e1', 'e2'])

    const fromSwarm = computeRelatedNodeIds(edges, 'swarm:w1:p1:worker-a')
    assert.deepEqual([...fromSwarm.nodeIds].sort(), ['node:w1:p1', 'swarm:w1:p1:worker-a', 'ws:local:app'])
    assert.deepEqual([...fromSwarm.edgeIds].sort(), ['e1', 'e2'])
  })
})
