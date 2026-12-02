import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { before, describe, it } from 'node:test'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'
import { scanText } from './helpers/hard-rules.mjs'
import {
  approveBridgedSession,
  getBridgeActiveTab,
  getBridgeFrames,
  listBridgeFiles,
  normalizeBridgeTab,
  registerBridgeSessionHandlers,
  requestBridgeOpenInFleet,
  resolveApprovalAnswer,
  respondBridgedApproval,
  setBridgeActiveTab,
} from '../src/bridge/fleet-bridge-store.js'

const readSource = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const plain = (value) => JSON.parse(JSON.stringify(value))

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

function collectElements(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out)
    return out
  }
  if (node.$$ === 'element') {
    out.push(node)
    if (node.props?.children !== undefined) collectElements(node.props.children, out)
  }
  return out
}

describe('V14 Native Chat Parity (Track B1)', () => {
  let bridgeMod
  let surfaceMod

  before(() => {
    const bridgeBuild = build(['--entry', path.join(ROOT, 'src/bridge/native-chat-bridge.jsx'), '--no-legacy'])
    assert.equal(bridgeBuild.status, 0, bridgeBuild.stderr)
    bridgeMod = simulateLoader(bridgeBuild.code, seedStubs(), { fileName: 'native-chat-bridge.js' }).plugin

    const surfaceBuild = build(['--entry', path.join(ROOT, 'src/fleet/session-surface.jsx'), '--no-legacy'])
    assert.equal(surfaceBuild.status, 0, surfaceBuild.stderr)
    surfaceMod = simulateLoader(surfaceBuild.code, seedStubs(), { fileName: 'session-surface.js' }).plugin
  })

  it('exports slim V18 bridge UI helpers (FleetBridgeInputDock, FleetHerdrTerminalView, runtime labels) without duplicate composer/transcript', () => {
    assert.equal(typeof bridgeMod.FleetBridgeInputDock, 'function')
    assert.equal(typeof bridgeMod.FleetHerdrTerminalView, 'function')
    assert.equal(typeof bridgeMod.extractRuntimeOptions, 'function')
    assert.equal(bridgeMod.FleetNativeComposer, undefined)
    assert.equal(bridgeMod.FleetNativeSessionView, undefined)

    assert.equal(bridgeMod.formatBridgeRuntimeLabel({ engine: 'acp', agentKind: 'opencode' }), 'OpenCode')
    assert.equal(bridgeMod.formatBridgeRuntimeLabel({ engine: 'acp', agentKind: 'claude' }), 'Claude Code ACP')
    assert.equal(bridgeMod.formatBridgeRuntimeLabel({ engine: 'acp', agentKind: 'codex' }), 'Codex ACP')
    assert.equal(bridgeMod.formatBridgeRuntimeLabel({ engine: 'acp', agentKind: 'dsh' }), 'DSH ACP')
    assert.equal(bridgeMod.formatBridgeRuntimeLabel({ engine: 'herdr', agentKind: 'claude' }), 'Herdr · Claude Code')
    assert.equal(bridgeMod.formatBridgeRuntimeLabel({ engine: 'herdr', agentKind: 'codex' }), 'Herdr · Codex')
    assert.equal(bridgeMod.formatBridgeRuntimeLabel({ engine: 'herdr', agentKind: 'agy' }), 'Herdr · AGY')
    assert.equal(bridgeMod.formatBridgeBranchBadge({ branch: 'feat/v18', cwd: '/ws/repo' }), 'feat/v18')
    assert.equal(bridgeMod.formatBridgeBranchBadge({ worktree: '/ws/repo-wt', cwd: '/ws/repo' }), 'repo-wt')
    assert.equal(bridgeMod.formatBridgeBranchBadge({ worktree: '/ws/repo', cwd: '/ws/repo' }), '')
  })

  it('syncs per-session active tabs, workspace files via api.files, and Herdr/ACP approvals in fleet-bridge-store', async () => {
    assert.equal(normalizeBridgeTab('diff'), 'diff')
    assert.equal(normalizeBridgeTab('tui'), 'terminal')
    assert.equal(normalizeBridgeTab('chat'), 'transcript')

    assert.equal(getBridgeActiveTab('sess-a'), 'transcript')
    assert.equal(setBridgeActiveTab('sess-a', 'diff'), 'diff')
    assert.equal(getBridgeActiveTab('sess-a'), 'diff')
    assert.equal(getBridgeActiveTab('sess-b'), 'transcript')
    assert.equal(setBridgeActiveTab('sess-a', 'terminal'), 'terminal')
    assert.equal(setBridgeActiveTab('sess-a', 'chat'), 'transcript')

    // Locate-in-fleet session handler registration
    const located = []
    const dispose = registerBridgeSessionHandlers('sess-a', { onOpenInFleet: (b) => located.push(b.sessionId) })
    assert.equal(requestBridgeOpenInFleet('sess-a'), true)
    assert.deepEqual(located, ['sess-a'])
    dispose()

    // Workspace files search routes cleanly through client.files.listFiles (ZERO bare fetch)
    const fileCalls = []
    const mockClient = {
      files: {
        listFiles: async (paneId, query) => {
          fileCalls.push({ paneId, query })
          return { ok: true, files: ['src/bridge/native-chat-bridge.jsx'] }
        },
      },
      panes: {
        act: async (req) => ({ ok: true, act: req }),
      },
      acp: {
        respondPermission: async (req) => ({ ok: true, acp: req }),
      },
    }

    const fileRes = await listBridgeFiles('sess-a', 'bridge', {
      client: mockClient,
      binding: { sessionId: 'sess-a', paneId: 'w1:p9', engine: 'herdr' },
    })
    assert.equal(fileRes.ok, true)
    assert.deepEqual(fileCalls, [{ paneId: 'w1:p9', query: 'bridge' }])

    // Approval answer resolution for Herdr vs ACP
    assert.equal(resolveApprovalAnswer('approve', null, 'herdr').text, 'y')
    assert.equal(resolveApprovalAnswer('deny', null, 'herdr').text, 'n')
    assert.equal(resolveApprovalAnswer('approve', null, 'acp').text, 'allow_once')
    assert.equal(resolveApprovalAnswer('deny', null, 'acp').text, 'reject_once')
    assert.equal(resolveApprovalAnswer('always_allow', null, 'acp').text, 'allow_always')
    assert.equal(
      resolveApprovalAnswer('always_allow', { source: 'acp', options: [{ optionId: 'opt_perm', kind: 'allow_always', name: 'Always' }] }, 'acp').text,
      'opt_perm',
    )

    // ACP with dedicated api.acp.respondPermission routes through api.acp
    const acpDirect = await respondBridgedApproval(
      'acp-sess',
      'always_allow',
      { id: 'req-1', source: 'acp', revision: 5 },
      { client: mockClient, binding: { sessionId: 'acp-sess', paneId: 'acp:1', engine: 'acp' } },
    )
    assert.equal(acpDirect.ok, true)
    assert.equal(acpDirect.acp.decision, 'allow_always')
    assert.equal(acpDirect.acp.requestId, 'req-1')
    assert.equal(acpDirect.acp.expectRevision, 5)

    // ACP fallback when api.acp has no permission method falls back cleanly to panes.act answer
    const acpFallback = await respondBridgedApproval(
      'acp-sess',
      'deny',
      { id: 'req-2', source: 'acp', revision: 6 },
      {
        client: { panes: mockClient.panes, acp: {} },
        binding: { sessionId: 'acp-sess', paneId: 'acp:1', engine: 'acp' },
      },
    )
    assert.equal(acpFallback.ok, true)
    assert.deepEqual(acpFallback.act, { pane: 'acp:1', verb: 'answer', text: 'reject_once', expectRevision: 6 })

    // Herdr approval sends y / n with expectRevision
    const herdrApprove = await respondBridgedApproval(
      'herdr-sess',
      'approve',
      { id: 'h-1', source: 'herdr', revision: 11 },
      { client: mockClient, binding: { sessionId: 'herdr-sess', paneId: 'w1:p2', engine: 'herdr' } },
    )
    assert.deepEqual(herdrApprove.act, { pane: 'w1:p2', verb: 'answer', text: 'y', expectRevision: 11 })

    const herdrDeny = await respondBridgedApproval(
      'herdr-sess',
      'deny',
      { id: 'h-1', source: 'herdr', revision: 11 },
      { client: mockClient, binding: { sessionId: 'herdr-sess', paneId: 'w1:p2', engine: 'herdr' } },
    )
    assert.deepEqual(herdrDeny.act, { pane: 'w1:p2', verb: 'answer', text: 'n', expectRevision: 11 })

    // V14 SDK Track B1 <-> B2 glue: respondAcpPermission(targetId, payload) & getAcpFrames(targetId, opts)
    const sdkCalls = []
    const sdkClient = {
      acp: {
        respondAcpPermission: async (targetId, payload) => {
          sdkCalls.push({ kind: 'permission', targetId, payload })
          return { ok: true, resolved: true, sessionId: targetId, decision: payload.decision }
        },
        getAcpFrames: async (targetId, opts) => {
          sdkCalls.push({ kind: 'frames', targetId, opts })
          return { ok: true, source: 'live', frames: [{ id: 'acp-f:1', kind: 'text', role: 'assistant', text: 'ACP live' }] }
        },
      },
      panes: {
        act: async () => { throw new Error('panes.act should not be called when respondAcpPermission succeeds') },
        getFrames: async () => { throw new Error('panes.getFrames should not be called when getAcpFrames succeeds') },
      },
    }
    const sdkApprove = await approveBridgedSession(
      'dsh-uuid-99',
      'always_allow',
      { id: 'acp-perm:42', requestId: '42', source: 'acp', options: [{ optionId: 'opt-always', kind: 'allow_always', name: 'Always' }], revision: 9 },
      { client: sdkClient, binding: { sessionId: 'dsh-uuid-99', paneId: 'acp:opencode-1', engine: 'acp' } },
    )
    assert.equal(sdkApprove.ok, true)
    assert.equal(sdkApprove.resolved, true)
    assert.deepEqual(sdkCalls[0], {
      kind: 'permission',
      targetId: 'acp:opencode-1',
      payload: { requestId: '42', decision: 'allow_always', optionId: 'opt-always', expectRevision: 9 },
    })

    const sdkFrames = await getBridgeFrames(
      'dsh-uuid-99',
      { limit: 40 },
      { client: sdkClient, binding: { sessionId: 'dsh-uuid-99', paneId: 'acp:opencode-1', engine: 'acp' } },
    )
    assert.equal(sdkFrames.ok, true)
    assert.equal(sdkFrames.frames[0].text, 'ACP live')
    assert.deepEqual(sdkCalls[1], { kind: 'frames', targetId: 'acp:opencode-1', opts: { limit: 40 } })

    // extractPendingApproval skips resolved ACP permission frames (both inline resolved:true and trailing permissionDecision)
    assert.equal(
      surfaceMod.extractPendingApproval({ id: 'acp:1', status: 'working' }, [
        { id: 'acp-perm:7', kind: 'permission_request', permissionRequest: { requestId: '7', title: 'Run cmd', command: 'ls', resolved: false } },
        { id: 'acp-f:8', kind: 'text', permissionDecision: { requestId: '7', decision: 'allow_once', resolved: true } },
      ]),
      null,
    )
  })

  it('wires live adaptive polling, OvisApprovalCard actions, V2 icons, and obeys all hard rules', () => {
    const ownedFiles = [
      'src/bridge/native-chat-bridge.jsx',
      'src/bridge/fleet-bridge-store.js',
      'src/fleet/session-surface.jsx',
    ]

    const bridgeSrc = readSource('src/bridge/native-chat-bridge.jsx')
    const surfaceSrc = readSource('src/fleet/session-surface.jsx')

    // V18 eliminates polling in native-chat-bridge.jsx (zero setInterval, zero useBridgeData polling)
    assert.doesNotMatch(bridgeSrc, /\bsetInterval\s*\(/)
    assert.doesNotMatch(bridgeSrc, /useBridgeData|useAdaptiveInterval/)
    assert.match(bridgeSrc, /FleetBridgeInputDock/)
    assert.match(bridgeSrc, /FleetHerdrTerminalView/)

    // V2 icons in bridge dock & terminal view
    for (const iconName of ['AgentGlyph', 'IconTerminal', 'IconTarget', 'IconWifiOff', 'IconRefresh', 'IconMessage', 'IconPin']) {
      assert.ok(bridgeSrc.includes(iconName), `native-chat-bridge.jsx must use ${iconName}`)
    }

    // SessionSurface & OvisApprovalCard wire distinct onApprove / onDeny / onAlwaysAllow actions cleanly
    assert.match(surfaceSrc, /onDeny\s*=/)
    assert.match(surfaceSrc, /onAlwaysAllow\s*=/)
    assert.match(surfaceSrc, /data-approval-action="approve"/)
    assert.match(surfaceSrc, /data-approval-action="deny"/)
    assert.match(surfaceSrc, /data-approval-action="always-allow"/)
    assert.equal(typeof surfaceMod.OvisApprovalCard, 'function')
    assert.equal(typeof surfaceMod.SessionSurface, 'function')

    const clicked = []
    const acpCard = surfaceMod.OvisApprovalCard({
      approval: { id: 'acp-req-1', title: 'Run tool', summary: 'Allow tool?', command: 'bun test', source: 'acp', options: [] },
      onApprove: (a) => clicked.push(['approve', a.id]),
      onDeny: (a) => clicked.push(['deny', a.id]),
      onAlwaysAllow: (a) => clicked.push(['always', a.id]),
    })
    const buttons = collectElements(acpCard).filter((el) => el.type === 'button')
    assert.deepEqual(
      buttons.map((b) => b.props?.['data-approval-action']),
      ['approve', 'deny', 'always-allow'],
    )
    for (const btn of buttons) btn.props.onClick()
    assert.deepEqual(clicked, [
      ['approve', 'acp-req-1'],
      ['deny', 'acp-req-1'],
      ['always', 'acp-req-1'],
    ])

    // Hard rules across all owned files
    const emojiRe = /[\u{1F000}-\u{1FAFF}]/u
    for (const rel of ownedFiles) {
      const text = readSource(rel)
      assert.doesNotMatch(text, /\bfetch\s*\(/u, `${rel}: bare fetch`)
      assert.doesNotMatch(text, /\bEventSource\b/u, `${rel}: EventSource`)
      assert.doesNotMatch(text, /\/plugin\/fleet\//u, `${rel}: /plugin/fleet/ route literal`)
      assert.doesNotMatch(text, /<select\b/u, `${rel}: native <select>`)
      assert.doesNotMatch(text, /backdropFilter|backdrop-filter/i, `${rel}: backdrop-filter`)
      assert.doesNotMatch(text, emojiRe, `${rel}: UI emoji`)
      assert.doesNotMatch(text, /--dsw-/u, `${rel}: --dsw- token outside 00-tokens.css`)
      assert.deepEqual(scanText(text), [], `${rel}: hard-rules scanner violations`)
    }
  })
})
