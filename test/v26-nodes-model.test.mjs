import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CONNECTION_SECTIONS,
  blueprintErrorText,
  errorText,
  formatAgo,
  hasClientMethod,
  isDevModeEnabled,
  normalizeExtraSections,
  normalizeSection,
  normalizeTools,
  planBlueprint,
  resourceState,
} from '../src/features/connections/model.js'
import {
  DIAGNOSIS_STEP_HINTS,
  displaySocket,
  machineStateMeta,
  normalizeDiagnosis,
  normalizeMachine,
  normalizeMachines,
  normalizeSshConfigHosts,
  summarizeLocalDaemon,
  validateNewMachine,
} from '../src/features/connections/nodes-model.js'
import { describeProbe, formatTurns, sessionDisplayTitle } from '../src/features/connections/acp-model.js'
import {
  buildFallbackWorkspaceCatalog,
  countWorkspaces,
  normalizeCatalogPayload,
  planWorkspaceCleanup,
} from '../src/features/connections/workspace-model.js'

// The key the fleet page uses for its own dev switch (see DEV_MODE_STORAGE_KEY in src/app/fleet-view-impl.jsx).
const DEV_KEY = ['dsh-fleet', 'dev-mode'].join(':')

function withLocalStorage(value, run) {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value })
  try {
    return run()
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had)
    else delete globalThis.localStorage
  }
}

test('sections are ordered 节点 -> ACP 引擎 -> 工作区与标签 -> 工具链与蓝图 and old entry names still resolve', () => {
  assert.deepEqual(CONNECTION_SECTIONS.map((s) => s.id), ['nodes', 'acp', 'workspace-sync', 'toolchain'])
  assert.deepEqual(CONNECTION_SECTIONS.map((s) => s.label), ['节点', 'ACP 引擎', '工作区与标签', '工具链与蓝图'])
  assert.equal(normalizeSection('ssh'), 'nodes')
  assert.equal(normalizeSection('herdr'), 'nodes')
  assert.equal(normalizeSection('bots'), 'acp')
  assert.equal(normalizeSection('workspace-sync'), 'workspace-sync')
  assert.equal(normalizeSection('nope'), 'nodes')
  assert.equal(normalizeSection(undefined), 'nodes')
})

test('extra sections: validated, de-duplicated against built-ins, usable as deep-link targets', () => {
  const render = () => null
  const extras = normalizeExtraSections([
    { id: 'usage', title: '诊断与用量', badge: 3, render },
    { id: 'nodes', title: 'clashes with a built-in', render },
    { id: 'usage', title: 'duplicate of an earlier extra', render },
    { id: 'no-render', title: 'x' },
    { title: 'no id', render },
    { id: 'no-title', render },
    null,
    { id: 'icon', title: '带图标', icon: () => null, badge: '', render },
  ])
  assert.deepEqual(extras.map((e) => e.id), ['usage', 'icon'])
  assert.equal(extras[0].badge, 3)
  assert.equal(extras[0].icon, null)
  assert.equal(extras[1].badge, null, 'an empty badge renders nothing')
  assert.equal(typeof extras[1].icon, 'function')
  assert.deepEqual(normalizeExtraSections(undefined), [])
  assert.equal(normalizeSection('usage', 'nodes', ['usage']), 'usage')
  assert.equal(normalizeSection('usage'), 'nodes', 'unknown without the extra id')
})

test('machines: /machines returns `machines`, rows come from it (no fabricated 本机 default row)', () => {
  const response = {
    ok: true,
    machines: [
      { id: 'm1', label: 'dev-box', target: 'dev@dev-box.example', session: 'default', discovered: false, reachable: true, latencyMs: 18.4, fleetEnabled: true, readOnly: true, status: 'connected', transport: 'ssh-tunnel', paneCount: 7, activeCount: 2, lastError: null },
      { id: 'm2', label: 'old-nas', target: 'old-nas', discovered: true, reachable: false, fleetEnabled: true, status: 'offline', lastError: 'ssh: connect timed out' },
      { id: 'm3', label: 'cold', target: 'cold.example', discovered: true, reachable: null, fleetEnabled: false, status: 'offline' },
      { id: 'm4', label: 'flaky', target: 'flaky.example', fleetEnabled: true, status: 'degraded', latencyMs: 900 },
      { id: 'm5', label: 'warming', target: 'warming.example', fleetEnabled: true, status: 'connecting' },
    ],
  }
  const rows = normalizeMachines(response)
  assert.deepEqual(rows.map((m) => m.label), ['dev-box', 'old-nas', 'cold', 'flaky', 'warming'])
  assert.equal(rows.some((m) => m.label.includes('default')), false)
  const dev = rows[0]
  assert.equal(dev.target, 'dev@dev-box.example')
  assert.equal(dev.session, 'default')
  assert.equal(dev.latencyMs, 18)
  assert.equal(dev.readOnly, true)
  assert.equal(dev.connected, true)
  assert.equal(dev.paneCount, 7)
  assert.equal(rows[1].lastError, 'ssh: connect timed out')
  assert.deepEqual(rows.map((m) => m.state.label), ['已连接', '离线', '未连接', '连接不稳定', '连接中'])
  assert.deepEqual(rows.map((m) => m.state.tone), ['ok', 'warn', 'off', 'warn', 'busy'])
  // an array, the {sessions} shape the old view read, and garbage are all handled
  assert.equal(normalizeMachines([{ label: 'a' }, { label: '' }, 5, null]).length, 1)
  assert.deepEqual(normalizeMachines({ sessions: [{ label: 'x' }] }), [], 'the old `sessions` key is not a machine list')
  assert.equal(normalizeMachine({ id: 'only-id' }).label, 'only-id')
  assert.equal(normalizeMachine('nope'), null)
  assert.equal(machineStateMeta({ status: 'offline', fleetEnabled: false, reachable: false }).label, '离线')
})

// assembled from segments: a home-style absolute path, without a literal user directory in the source
const HOME_SOCKET = ['', 'home', 'dev', '.config', 'herdr', 'sessions', 'default.sock'].join('/')

test('local Herdr daemon summary: socket, version, connected; home directory is shortened', () => {
  assert.equal(summarizeLocalDaemon(null), null)
  assert.equal(summarizeLocalDaemon({}), null, 'no health yet -> skeleton')
  const daemon = summarizeLocalDaemon({
    health: { connected: true, version: '0.9.5', protocol: 1, socket: HOME_SOCKET },
    workspaces: [{}, {}],
    panes: [{}, {}, {}],
    counts: { agents: 2 },
  })
  assert.deepEqual({ ...daemon }, {
    connected: true, version: '0.9.5', protocol: 1, socket: HOME_SOCKET, error: '', workspaceCount: 2, paneCount: 3, agentCount: 2,
  })
  assert.equal(displaySocket(daemon.socket), '~/.config/herdr/sessions/default.sock')
  assert.equal(displaySocket('/var/run/herdr.sock'), '/var/run/herdr.sock')
  assert.equal(summarizeLocalDaemon({ health: { connected: false, error: 'ENOENT' } }).error, 'ENOENT')
})

test('diagnosis: backend shape, offline-fixture shape, and API errors are told apart', () => {
  const real = normalizeDiagnosis({
    ok: false,
    label: 'dev-box',
    target: 'dev@dev-box.example',
    durationMs: 5120,
    steps: [
      { id: 'ssh-reach', label: 'TCP / SSH 连通性', status: 'pass', durationMs: 14, detail: 'SSH endpoint reachable (14ms)' },
      { id: 'ssh-auth', label: 'SSH 免密鉴权', status: 'fail', durationMs: 22, detail: 'Permission denied (publickey).', hint: 'English hint from the backend' },
      { id: 'herdr-probe', label: '远端 Herdr 探测', status: 'skip', durationMs: 0, detail: 'Skipped' },
      { id: 'snapshot-read', status: 'skip' },
    ],
  })
  assert.equal(real.ok, false)
  assert.equal(real.failedStep, 'ssh-auth')
  assert.deepEqual(real.steps.map((s) => s.status), ['pass', 'fail', 'skip', 'skip'])
  assert.equal(real.steps[1].hint, DIAGNOSIS_STEP_HINTS['ssh-auth'], 'failure hint is the Chinese one')
  assert.equal(real.steps[0].hint, '')
  assert.equal(real.steps[3].label, '快照读取测试', 'missing labels fall back to the step id table')

  const fixture = normalizeDiagnosis({ ok: true, label: 'demo', steps: [{ name: 'ssh-reach', ok: true, status: 'pass', latencyMs: 14, detail: 'fixture' }] })
  assert.equal(fixture.ok, true)
  assert.equal(fixture.steps[0].id, 'ssh-reach')
  assert.equal(fixture.steps[0].durationMs, 14)

  assert.equal(normalizeDiagnosis({ ok: false, reason: 'unknown-machine', message: 'Unknown machine' }), null, 'no steps array -> not a diagnosis')
  assert.equal(normalizeDiagnosis(null), null)
  // a pass flag from the backend never overrides a failed step
  assert.equal(normalizeDiagnosis({ ok: true, steps: [{ id: 'x', status: 'fail' }] }).ok, false)
})

test('~/.ssh/config hosts: only not-yet-added hosts are offered; manual form validates like the backend', () => {
  const hosts = normalizeSshConfigHosts({
    ok: true,
    hosts: [
      { label: 'dev-box', target: 'dev-box', hostName: 'dev-box.example', user: 'dev', port: 2222, alreadyManaged: false },
      { label: 'taken', target: 'taken', alreadyManaged: true },
      { label: 'also-taken', target: 'also-taken' },
      { label: '', target: 'x' },
    ],
  }, ['also-taken'])
  assert.deepEqual(hosts.map((h) => h.label), ['dev-box'])
  assert.equal(hosts[0].detail, 'dev@dev-box.example:2222')
  assert.deepEqual(normalizeSshConfigHosts(null), [])

  const ok = validateNewMachine({ label: ' dev-box ', target: 'dev@air.example', session: '' })
  assert.equal(ok.ok, true)
  assert.deepEqual({ ...ok.payload }, { label: 'dev-box', target: 'dev@air.example', fleetEnabled: false, readOnly: false })
  assert.equal(validateNewMachine({ label: 'dev-box', target: 'dev@air.example', session: 'main' }).payload.session, 'main')
  assert.equal(validateNewMachine({ label: 'bad label', target: 'x' }).field, 'label')
  assert.equal(validateNewMachine({ label: 'local', target: 'x' }).field, 'label')
  assert.equal(validateNewMachine({ label: 'ok', target: 'a b' }).field, 'target')
  assert.equal(validateNewMachine({ label: 'ok', target: 'h', session: 'a b' }).field, 'session')
})

test('ACP capability probe -> chips (可续聊 / 可回放 / 可列出 / 仅摘要续聊) with the probe time', () => {
  const full = describeProbe({ ok: true, cached: false, capabilities: { resume: true, loadSession: true, list: true, resumeStrategy: 'acp-resume' } }, 1_000)
  assert.deepEqual(full.chips.map((c) => c.label), ['可续聊', '可回放', '可列出'])
  assert.deepEqual(full.chips.map((c) => c.key), ['resume', 'load', 'list'])
  assert.equal(full.at, 1_000)
  assert.equal(full.cached, false)

  const loadOnly = describeProbe({ ok: true, cached: true, cachedAt: 5_000, capabilities: { resume: false, loadSession: true, list: false } }, 9_999)
  assert.deepEqual(loadOnly.chips.map((c) => c.label), ['可回放'])
  assert.equal(loadOnly.at, 5_000, 'cached results report when they were probed')
  assert.equal(loadOnly.cached, true)

  const summaryOnly = describeProbe({ ok: true, capabilities: { resume: false, loadSession: false, list: true } })
  assert.deepEqual(summaryOnly.chips.map((c) => c.label), ['仅摘要续聊', '可列出'])
  assert.deepEqual(describeProbe({ ok: true, capabilities: {} }).chips.map((c) => c.label), ['仅摘要续聊'])

  for (const chip of full.chips) assert.ok(chip.title.length > 8, 'protocol names live in the tooltip, not the label')
  const missing = describeProbe({ ok: false, status: 503, reason: 'cli-not-found', message: 'ENOENT' })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /没有找到/)
  assert.match(describeProbe({ ok: false, reason: 'auth-required' }).error, /登录/)
  assert.match(describeProbe({ ok: false, reason: 'timeout' }).error, /超时/)
  assert.equal(describeProbe({ ok: false, reason: 'weird', message: '后端说不行' }).error, '后端说不行')
  assert.equal(describeProbe(null).ok, false)
})

test('running ACP session titles are not just the engine name, and internal frame counts never show', () => {
  assert.equal(sessionDisplayTitle({ title: 'claude', presetId: 'claude', cwd: '/repo/demo' }), 'demo')
  assert.equal(sessionDisplayTitle({ title: 'Codex', agentKind: 'codex', cwd: '/repo/api/' }), 'api')
  assert.equal(sessionDisplayTitle({ title: '修复回放去重', presetId: 'claude', cwd: '/repo/demo' }), '修复回放去重')
  assert.equal(sessionDisplayTitle({ id: 'acp:s1' }), 'acp:s1')
  assert.equal(formatTurns({ turnCount: 3, frameCount: 40 }), '3 轮对话')
  assert.equal(formatTurns({ turnCount: 0, frameCount: 0 }), '')
  assert.equal(formatTurns({ frameCount: 9 }), '')
})

test('cleanup preview: stale Fleet sessions and emptied Fleet workspaces, estimated from the current data', () => {
  assert.deepEqual({ ...planWorkspaceCleanup({}) }, { known: false, staleSessions: [], emptyWorkspaces: [] })
  const plan = planWorkspaceCleanup({
    workspaces: [
      { id: 'w1', path: '/repo/a', title: 'a', sessionIds: ['fleet-acp-live', 'fleet-acp-gone'] },
      { id: 'w2', path: '/repo/b', title: 'b', sessionIds: ['fleet-acp-hidden', 'native-session'] },
      { id: 'w3', path: '/repo/c', title: 'c', sessionIds: ['fleet-acp-only-hidden'] },
      { id: 'w4', path: '/repo/d', title: 'd', sessionIds: [] },
      { id: 'default-workspace', path: '/data/default-workspace', title: 'default-workspace', sessionIds: [] },
      { id: 'w6', path: '/repo/not-managed', title: 'not-managed', sessionIds: [] },
    ],
    bindings: [
      { sessionId: 'fleet-acp-live', workspaceId: 'w1', hidden: false, title: 'Live one' },
      { sessionId: 'fleet-acp-hidden', workspaceId: 'w2', hidden: true, title: 'Hidden one' },
      { sessionId: 'fleet-acp-only-hidden', workspaceId: 'w3', hidden: true },
      { sessionId: 'fleet-acp-d', workspaceId: 'w4', hidden: false },
      { sessionId: 'fleet-acp-dw', workspaceId: 'default-workspace', hidden: true },
    ],
  })
  assert.equal(plan.known, true)
  assert.deepEqual(plan.staleSessions.map((s) => s.id), ['fleet-acp-gone', 'fleet-acp-hidden', 'fleet-acp-only-hidden'])
  assert.equal(plan.staleSessions[1].title, 'Hidden one')
  assert.equal(plan.staleSessions[0].workspace, 'a')
  // w3 ends up empty after its only session is archived; w4 is already empty; the protected default workspace and the
  // workspace Fleet never tracked (w6) are left alone; w2 keeps its native session.
  assert.deepEqual(plan.emptyWorkspaces.map((w) => w.id), ['w3', 'w4'])
})

test('workspace badge counts workspaces (catalog, falling back to bindings), not hidden items', () => {
  assert.equal(countWorkspaces({ workspaceCatalog: [{ path: '/repo/a' }, { path: '/repo/b' }, { path: '/repo/c' }] }, { hiddenWorkspaces: ['/x'], hiddenSessions: ['s1', 's2'] }), 3)
  assert.equal(countWorkspaces({ workspaceCatalog: null, bindings: [{ sessionId: 's1', workspacePath: '/repo/a' }, { sessionId: 's2', workspacePath: '/repo/a' }, { sessionId: 's3', workspacePath: '/repo/b' }] }), 2)
  assert.equal(countWorkspaces(null), 0)
  assert.equal(buildFallbackWorkspaceCatalog([{ sessionId: 's1', workspacePath: '/repo/a', engine: 'acp' }]).length, 1)
  const payload = normalizeCatalogPayload({ ok: true, workspaceCatalog: [{}], bindings: [{}], workspaces: [{}] })
  assert.deepEqual([payload.workspaceCatalog.length, payload.bindings.length, payload.workspaces.length], [1, 1, 1])
  assert.deepEqual({ ...normalizeCatalogPayload({ ok: false, reason: 'herdr-offline' }) }, { workspaceCatalog: null, bindings: [], workspaces: null })
})

test('developer controls are gated by the same switch as the fleet page', () => {
  assert.equal(withLocalStorage({ getItem: () => null }, () => isDevModeEnabled()), false)
  assert.equal(withLocalStorage({ getItem: (key) => (key === DEV_KEY ? '1' : null) }, () => isDevModeEnabled()), true)
  assert.equal(withLocalStorage({ getItem: (key) => (key === DEV_KEY ? '0' : null) }, () => isDevModeEnabled()), false, 'only the exact value 1 enables it')
  assert.equal(withLocalStorage({ getItem: () => { throw new Error('denied') } }, () => isDevModeEnabled()), false, 'storage errors mean off')
  assert.equal(withLocalStorage({ getItem: (key) => (key === DEV_KEY ? '1' : null) }, () => isDevModeEnabled(false)), false, 'an explicit prop wins')
  assert.equal(withLocalStorage({ getItem: () => null }, () => isDevModeEnabled(true)), true)
})

test('capability detection looks at the adapter, not at the always-present domain facade', () => {
  const adapter = { toggleMachine() {} }
  const client = { adapter, machines: { toggleMachine() {}, setHerdrSessionIncluded() {} } }
  assert.equal(hasClientMethod(client, 'machines', 'toggleMachine'), true)
  assert.equal(hasClientMethod(client, 'machines', 'setHerdrSessionIncluded'), false, 'the facade lists it, no adapter implements it')
  assert.equal(hasClientMethod({ machines: { diagnoseMachine() {} } }, 'machines', 'diagnoseMachine'), true, 'no adapter: test doubles are judged by the domain')
  assert.equal(hasClientMethod(null, 'machines', 'x'), false)
})

test('resource state: skeleton only on the first read, errors only when there is nothing to show, 501 is not an error', () => {
  assert.deepEqual({ ...resourceState({ loading: true, updatedAt: null }) }, { loading: true, error: null, unsupported: false })
  assert.deepEqual({ ...resourceState({ loading: false, updatedAt: 10, data: { ok: true } }) }, { loading: false, error: null, unsupported: false })
  assert.equal(resourceState({ loading: true, updatedAt: 10 }).loading, false, 'later polls never bring the skeleton back')
  assert.equal(resourceState({ loading: false, updatedAt: null, error: new Error('boom') }).error, 'boom')
  assert.equal(resourceState({ loading: false, updatedAt: 10, error: new Error('transient') }).error, null, 'a transient poll error keeps the last data quietly')
  assert.equal(resourceState({ loading: false, updatedAt: 10, data: { ok: false, status: 503, reason: 'herdr-offline', message: '后端离线' } }).error, '后端离线')
  const unsupported = resourceState({ loading: false, updatedAt: 10, data: { ok: false, status: 501, reason: 'unsupported', message: 'getBlueprints is unavailable' } })
  assert.equal(unsupported.unsupported, true)
  assert.equal(unsupported.error, null)
  assert.deepEqual({ ...resourceState(null) }, { loading: false, error: null, unsupported: false })
})

test('small helpers: relative time, error text, blueprint preview, tool list shapes', () => {
  const now = 1_800_000_000_000
  assert.equal(formatAgo(now - 5_000, now), '刚刚')
  assert.equal(formatAgo(now - 3 * 60_000, now), '3 分钟前')
  assert.equal(formatAgo(now - 2 * 3_600_000, now), '2 小时前')
  assert.equal(formatAgo(now - 3 * 86_400_000, now), '3 天前')
  assert.equal(formatAgo(0, now), '')
  assert.equal(errorText({ message: '  明确的原因 ' }), '明确的原因')
  assert.equal(errorText({ status: 501, reason: 'unsupported' }), '当前后端不支持该操作')
  assert.equal(errorText({ reason: 'policy-denied' }), 'policy-denied')
  assert.equal(errorText(null, '兜底'), '兜底')
  assert.equal(blueprintErrorText('members-limit'), '成员必须是数组，且不超过 12 个')
  const plan = planBlueprint({ name: 'Squad', members: [{ key: 'lead', kind: 'claude', cwd: '/repo/demo' }, { key: 'rev', kind: 'codex' }], links: [{}, {}, {}] })
  assert.deepEqual({ name: plan.name, members: plan.members.length, links: plan.links }, { name: 'Squad', members: 2, links: 3 })
  assert.equal(plan.members[0].cwd, '/repo/demo')
  assert.deepEqual(normalizeTools({ tools: { git: { installed: true, version: 'git 2.45' }, gh: { installed: false } } }).map((t) => [t.id, t.ok, t.version]), [['git', true, 'git 2.45'], ['gh', false, null]])
  assert.equal(normalizeTools({ tools: [{ id: 'node', ok: true }] }).length, 1)
  assert.deepEqual(normalizeTools(null), [])
})
