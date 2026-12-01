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

  it('filters and dispatches all native composer slash commands accurately', () => {
    const all = bridgeMod.filterNativeSlashCommands('')
    assert.deepEqual(
      plain(all.map((item) => item.cmd)),
      ['diff', 'terminal', 'chat', 'interrupt', 'approve', 'clear', 'fleet'],
    )

    assert.deepEqual(plain(bridgeMod.filterNativeSlashCommands('dif').map((i) => i.cmd)), ['diff'])
    assert.deepEqual(plain(bridgeMod.filterNativeSlashCommands('/term').map((i) => i.cmd)), ['terminal'])
    assert.deepEqual(plain(bridgeMod.filterNativeSlashCommands('app').map((i) => i.cmd)), ['approve'])
    assert.deepEqual(plain(bridgeMod.filterNativeSlashCommands('flt').map((i) => i.cmd)), ['fleet'])
    assert.deepEqual(plain(bridgeMod.filterNativeSlashCommands('zzz-none')), [])

    const events = []
    const actions = {
      setTab: (tab) => events.push(['tab', tab]),
      interrupt: () => events.push(['interrupt']),
      approve: () => events.push(['approve']),
      clear: () => events.push(['clear']),
      locateInFleet: () => events.push(['fleet']),
    }

    assert.deepEqual(plain(bridgeMod.dispatchNativeSlashCommand('/diff', actions)), { handled: true, cmd: 'diff' })
    assert.deepEqual(plain(bridgeMod.dispatchNativeSlashCommand('/terminal', actions)), { handled: true, cmd: 'terminal' })
    assert.deepEqual(plain(bridgeMod.dispatchNativeSlashCommand('/chat', actions)), { handled: true, cmd: 'chat' })
    assert.deepEqual(plain(bridgeMod.dispatchNativeSlashCommand('/interrupt', actions)), { handled: true, cmd: 'interrupt' })
    assert.deepEqual(plain(bridgeMod.dispatchNativeSlashCommand('/approve', actions)), { handled: true, cmd: 'approve' })
    assert.deepEqual(plain(bridgeMod.dispatchNativeSlashCommand('/clear', actions)), { handled: true, cmd: 'clear' })
    assert.deepEqual(plain(bridgeMod.dispatchNativeSlashCommand('/fleet', actions)), { handled: true, cmd: 'fleet' })
    assert.deepEqual(plain(bridgeMod.dispatchNativeSlashCommand('/unknown', actions)), { handled: false, cmd: 'unknown' })

    assert.deepEqual(events, [
      ['tab', 'diff'],
      ['tab', 'terminal'],
      ['tab', 'transcript'],
      ['interrupt'],
      ['approve'],
      ['clear'],
      ['fleet'],
    ])
  })

  it('builds @ mention candidates from workspace files + active Fleet panes and inserts tokens cleanly', () => {
    const built = bridgeMod.buildNativeMentionItems({
      files: [
        { path: 'src/bridge/native-chat-bridge.jsx', modified: true },
        { path: 'src/bridge/fleet-bridge-store.js', modified: false },
        { path: 'README.md', modified: false },
      ],
      panes: [
        { id: 'w1:p1', title: 'Current Self', agent: { kind: 'claude', name: 'self-agent' }, status: 'working' },
        { id: 'w1:p2', title: 'Codex Builder', agent: { kind: 'codex', name: 'codex-builder' }, status: 'working', summary: 'Running tests' },
        { id: 'acp:s1', title: 'Gemini Reviewer', agent: { kind: 'gemini', name: 'gemini-rev' }, status: 'idle', summary: 'Reviewing PR' },
        { id: 'w1:shell', title: 'zsh', agent: null, kind: 'shell', status: 'idle' },
      ],
      currentPaneId: 'w1:p1',
      query: '',
    })

    assert.equal(built.files.length, 3)
    assert.equal(built.files[0].token, '@src/bridge/native-chat-bridge.jsx')
    assert.equal(built.files[0].modified, true)
    assert.deepEqual(plain(built.agents.map((a) => a.token)), ['@codex-builder', '@gemini-rev'])
    assert.equal(built.items.length, 5)

    const filtered = bridgeMod.buildNativeMentionItems({
      files: ['src/bridge/native-chat-bridge.jsx', 'src/fleet/session-surface.jsx'],
      panes: [{ id: 'w1:p2', title: 'Codex Builder', agent: { kind: 'codex', name: 'codex-builder' }, status: 'working' }],
      currentPaneId: 'w1:p1',
      query: 'codex',
    })
    assert.equal(filtered.files.length, 0)
    assert.deepEqual(plain(filtered.agents.map((a) => a.token)), ['@codex-builder'])

    const inserted1 = bridgeMod.insertMentionToken('请看 @nat', { start: 3, end: 7 }, '@src/bridge/native-chat-bridge.jsx')
    assert.equal(inserted1.text, '请看 @src/bridge/native-chat-bridge.jsx ')
    assert.equal(inserted1.cursor, inserted1.text.length)

    const inserted2 = bridgeMod.insertMentionToken('请看 @cod 帮我查一下', { start: 3, end: 7 }, '@codex-builder')
    assert.equal(inserted2.text, '请看 @codex-builder 帮我查一下')
    assert.equal(inserted2.cursor, '请看 @codex-builder'.length)

    const appended = bridgeMod.insertMentionToken('检查这个文件', null, 'src/fleet/session-surface.jsx')
    assert.equal(appended.text, '检查这个文件 @src/fleet/session-surface.jsx ')
  })

  it('groups structured transcript frames (thinking, tool call groups, plan checklist, approval, user/assistant)', () => {
    const frames = [
      { id: 'f0', kind: 'session', sessionId: 'acp-42', cwd: '/workspace/dsh-fleet' },
      { id: 'f1', kind: 'text', role: 'user', text: 'Audit src/bridge/native-chat-bridge.jsx' },
      { id: 'f2', kind: 'thinking', text: 'First read the bridge file.' },
      { id: 'f3', kind: 'reasoning', text: 'Then run unit tests.' },
      { id: 'f4', kind: 'tool_call', toolCallId: 'tc-1', name: 'read_file', target: 'src/bridge/native-chat-bridge.jsx', status: 'running' },
      { id: 'f5', kind: 'tool_result', toolCallId: 'tc-1', status: 'completed', durationMs: 45 },
      { id: 'f6', kind: 'tool_use', toolCallId: 'tc-2', name: 'run_command', target: 'bun test', status: 'ok', ms: 180 },
      { id: 'f7', kind: 'tool', toolCallId: 'tc-3', name: 'mcp_search_docs', target: 'acp permission spec', status: 'error', durationMs: 95 },
      {
        id: 'f8',
        kind: 'plan',
        title: '重构计划',
        plan: [
          { id: 'p1', content: '升级原生输入栏', status: 'completed' },
          { id: 'p2', content: '结构化消息流', status: 'in_progress' },
          { id: 'p3', content: '运行回归测试', status: 'pending' },
        ],
      },
      { id: 'f9', kind: 'text', role: 'system', text: '### Plan\n- [x] Step A\n- [-] Step B\n- [ ] Step C' },
      { id: 'f10', kind: 'permissionRequest', requestId: 'req-9', title: 'Execute test', summary: 'Run bun test', command: 'bun test' },
      { id: 'f11', kind: 'text', role: 'assistant', reasoning: 'Checking final summary.', text: 'Audit complete.' },
      { id: 'f12', kind: 'final', text: 'All checks passed.', ms: 420 },
    ]

    const grouped = plain(bridgeMod.buildStructuredTranscript(frames))
    assert.deepEqual(
      grouped.map((g) => g.type),
      ['session', 'message', 'thinking', 'tool-group', 'plan', 'plan', 'approval', 'thinking', 'message', 'message'],
    )

    // Thinking coalesced f2 + f3
    assert.equal(grouped[2].parts.length, 2)
    assert.match(grouped[2].text, /First read the bridge file/)
    assert.match(grouped[2].text, /Then run unit tests/)

    // Tool group coalesced f4+f5 into tc-1, plus tc-2 and tc-3 with icons/categories & total duration
    const toolGroup = grouped[3]
    assert.equal(toolGroup.calls.length, 3)
    assert.equal(toolGroup.calls[0].category, 'file')
    assert.equal(toolGroup.calls[0].status, 'ok')
    assert.equal(toolGroup.calls[0].durationMs, 45)
    assert.equal(toolGroup.calls[1].category, 'terminal')
    assert.equal(toolGroup.calls[1].status, 'ok')
    assert.equal(toolGroup.calls[2].category, 'mcp')
    assert.equal(toolGroup.calls[2].status, 'error')
    assert.equal(toolGroup.totalDurationMs, 320)
    assert.equal(toolGroup.hasError, true)
    assert.equal(toolGroup.hasRunning, false)

    // Structured Plan card (f8) & ACP markdown Plan card (f9)
    assert.equal(grouped[4].completedCount, 1)
    assert.equal(grouped[4].totalCount, 3)
    assert.equal(grouped[5].completedCount, 1)
    assert.equal(grouped[5].totalCount, 3)
    assert.equal(grouped[5].entries[1].status, 'in_progress')

    // Approval record (f10)
    assert.equal(grouped[6].id, 'req-9')
    assert.equal(grouped[6].command, 'bun test')

    // Embedded reasoning on assistant message (f11) + final frame (f12)
    assert.equal(grouped[7].type, 'thinking')
    assert.equal(grouped[8].role, 'assistant')
    assert.equal(grouped[9].final, true)
    assert.equal(grouped[9].ms, 420)

    // Fallback when frames are empty
    const emptyFallback = plain(bridgeMod.buildStructuredTranscript([], '等待输出…'))
    assert.equal(emptyFallback.length, 1)
    assert.equal(emptyFallback[0].text, '等待输出…')

    // File path resolution against workspace cwd
    assert.deepEqual(
      plain(bridgeMod.resolveBridgeFileTarget({ target: 'src/bridge/native-chat-bridge.jsx', line: 12 }, '/workspace/dsh-fleet')),
      { target: '/workspace/dsh-fleet/src/bridge/native-chat-bridge.jsx', path: '/workspace/dsh-fleet/src/bridge/native-chat-bridge.jsx', line: 12 },
    )
    assert.equal(
      bridgeMod.resolveBridgeFileTarget('/abs/path/file.js', '/workspace/dsh-fleet'),
      '/abs/path/file.js',
    )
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

    // Live polling via visibility-aware useAdaptiveInterval (zero blind setInterval)
    assert.match(bridgeSrc, /useAdaptiveInterval/)
    assert.match(bridgeSrc, /pauseWhenHidden:\s*true/)
    assert.doesNotMatch(bridgeSrc, /\bsetInterval\s*\(/)

    // Tab bridge wiring & RichMarkdown onOpenFile
    assert.match(bridgeSrc, /useBridgeActiveTab/)
    assert.match(bridgeSrc, /setBridgeActiveTab/)
    assert.match(bridgeSrc, /<RichMarkdown\b[^>]*onOpenFile=/)

    // V2 icons in composer & tool call groups
    for (const iconName of ['FileTypeIcon', 'AgentGlyph', 'IconFile', 'IconTerminal', 'IconMcp', 'IconCheckCircle', 'IconXCircle']) {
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
