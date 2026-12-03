/**
 * Fleet client fixture transport (`FixtureTransport` / `FixtureAdapter`):
 *  - Deterministic scenarios (`busy`, `blocked`, `calm`, `empty`, `offline`, `stale`)
 *    with exact timestamp rebasing (`now`, `stateSince`, `outputAt`, `lastOkAt`, `at`) and full
 *    contract-compliant act() simulation (including expectRevision -> 409 screen-changed and
 *    confirm === true guards).
 */

import { WHITELIST_KEYS, VERBS, SPAWN_KINDS, AGENT_NAME_RE } from '../../../shared/contracts/constants.js'

const POLICIES = Object.freeze(['all', 'dsh-only', 'read-only'])
function writability(pane, { policy = 'all', dshPanes = new Set(), connected = true, stale = false } = {}) {
  if (!pane?.isAgent) return { writable: false, reason: 'not-an-agent' }
  if (!connected || stale) return { writable: false, reason: 'offline' }
  if (policy === 'read-only') return { writable: false, reason: 'policy-read-only' }
  if (policy === 'dsh-only' && !dshPanes.has(pane.id)) return { writable: false, reason: 'policy-dsh-only' }
  return { writable: true, reason: null }
}

const BUILTIN_NOW = 1_800_000_000_000
const NO_CHECKS = {
  gate: 'none',
  startedAt: null,
  durationMs: null,
  baseRevision: null,
  headRevision: null,
  steps: [],
  failure: null,
}

function makeBuiltinFixtures() {
  const n = BUILTIN_NOW
  const healthOk = {
    connected: true,
    socket: '~/.config/herdr/herdr.sock',
    version: '0.9.5',
    protocol: 22,
    lastOkAt: n - 800,
    error: null,
    session: null,
  }
  const blockedPane = {
    id: 'w1:p1',
    workspaceId: 'w1',
    tabId: 'w1:t1',
    workspaceLabel: 'dsh-fleet',
    tabLabel: 'main',
    title: '审查构建脚本',
    cwd: '~/demo/work/dsh-fleet',
    focused: false,
    agent: { kind: 'claude', name: 'dsh-reviewer', display: 'claude · reviewer', session: null, interactiveReady: true },
    status: 'blocked',
    stalled: false,
    completionSeq: 3,
    stateChangeSeq: 12,
    stateSince: n - 240_000,
    outputAt: n - 240_000,
    revision: 412,
    summary: '等待批准：Bash — rm -rf dist/ && bun run build',
    summarySource: 'screen',
    writable: true,
    writableReason: null,
    checks: { ...NO_CHECKS },
  }
  const donePane = {
    id: 'w1:p2',
    workspaceId: 'w1',
    tabId: 'w1:t1',
    workspaceLabel: 'dsh-fleet',
    tabLabel: 'main',
    title: '运行单元测试',
    cwd: '~/demo/work/dsh-fleet',
    focused: false,
    agent: { kind: 'codex', name: 'dsh-tester', display: 'codex · tester', session: null, interactiveReady: true },
    status: 'done',
    stalled: false,
    completionSeq: 15,
    stateChangeSeq: 44,
    stateSince: n - 720_000,
    outputAt: n - 720_000,
    revision: 903,
    summary: '全部测试通过',
    summarySource: 'transcript',
    writable: true,
    writableReason: null,
    checks: { ...NO_CHECKS },
  }
  const workingPane = {
    id: 'w1:p3',
    workspaceId: 'w1',
    tabId: 'w1:t1',
    workspaceLabel: 'dsh-fleet',
    tabLabel: 'main',
    title: '实现控制室界面',
    cwd: '~/demo/work/dsh-fleet',
    focused: true,
    agent: { kind: 'pi', name: 'dsh-frontend', display: 'pi · frontend', session: { kind: 'path', source: 'herdr:pi' }, interactiveReady: true },
    status: 'working',
    stalled: false,
    completionSeq: 6,
    stateChangeSeq: 52,
    stateSince: n - 540_000,
    outputAt: n - 3_000,
    revision: 1288,
    summary: '正在更新 src/fleet/stage.jsx',
    summarySource: 'transcript',
    writable: true,
    writableReason: null,
    checks: { ...NO_CHECKS },
  }
  const idlePane = {
    id: 'w1:p4',
    workspaceId: 'w1',
    tabId: 'w1:t1',
    workspaceLabel: 'dsh-fleet',
    tabLabel: 'main',
    title: '文档整理',
    cwd: '~/demo/work/docs',
    focused: false,
    agent: { kind: 'opencode', name: 'docs-writer', display: 'opencode · docs', session: null, interactiveReady: true },
    status: 'idle',
    stalled: false,
    completionSeq: 1,
    stateChangeSeq: 4,
    stateSince: n - 1_800_000,
    outputAt: n - 1_800_000,
    revision: 64,
    summary: '',
    summarySource: 'none',
    writable: true,
    writableReason: null,
    checks: { ...NO_CHECKS },
  }
  const shellPane = {
    id: 'w1:p5',
    workspaceId: 'w1',
    tabId: 'w1:t1',
    workspaceLabel: 'dsh-fleet',
    tabLabel: 'main',
    title: 'zsh — dsh-fleet',
    cwd: '~/demo/work/dsh-fleet',
    focused: false,
    agent: null,
    status: 'unknown',
    stalled: false,
    completionSeq: 0,
    stateChangeSeq: 0,
    stateSince: n - 1_800_000,
    outputAt: n - 1_800_000,
    revision: 5,
    summary: '',
    summarySource: 'none',
    writable: false,
    writableReason: 'not-an-agent',
    checks: { ...NO_CHECKS },
  }
  const dshLeadPane = {
    id: 'dsh:lead-1',
    sessionId: 'lead-1',
    runtime: 'dsh-native',
    parentSessionId: null,
    rootSessionId: 'lead-1',
    subagentPath: ['lead-1'],
    teamId: 'team-dsh-1',
    teamRole: 'lead',
    writeScopes: ['docs/', 'README.md'],
    workspaceId: 'w1',
    tabId: 'dsh:lead-1',
    workspaceLabel: 'dsh-fleet',
    tabLabel: 'DSH 原生',
    title: '架构统筹 · V19 控制面',
    cwd: '~/demo/work/dsh-fleet',
    branch: 'main',
    focused: false,
    agent: {
      kind: 'dsh',
      name: 'dsh-lead',
      display: 'DSH 原生 · Lead',
      provider: 'deepseek',
      model: 'deepseek-reasoner',
      session: { kind: 'dsh', source: 'dsh-native', sessionId: 'lead-1' },
      interactiveReady: true,
    },
    status: 'working',
    stalled: false,
    completionSeq: 4,
    stateChangeSeq: 18,
    stateSince: n - 420_000,
    outputAt: n - 4_000,
    lastActivityAt: n - 4_000,
    revision: 210,
    summary: '统筹 DSH 原生编队与跨引擎任务板进度',
    summarySource: 'transcript',
    metrics: {
      turns: 6,
      steps: 14,
      inputTokens: 28_400,
      outputTokens: 6_120,
      cacheReadTokens: 19_200,
      cacheWriteTokens: 1_800,
      costUsd: 0.14,
      contextPercent: 34.2,
      ttftMs: 420,
      toolCalls: 9,
      errorCount: 0,
    },
    pendingApprovals: [],
    writable: true,
    writableReason: null,
    capabilities: { prompt: true, cancel: true, interrupt: true, terminal: false, team: true },
    checks: { ...NO_CHECKS },
  }
  const dshSubPane = {
    id: 'dsh:sub-1',
    sessionId: 'sub-1',
    runtime: 'dsh-subagent',
    parentSessionId: 'lead-1',
    rootSessionId: 'lead-1',
    subagentPath: ['lead-1', 'sub-1'],
    teamId: 'team-dsh-1',
    teamRole: 'teammate',
    writeScopes: ['lib/fleet/providers/dsh-native.js'],
    workspaceId: 'w1',
    tabId: 'dsh:sub-1',
    workspaceLabel: 'dsh-fleet',
    tabLabel: 'DSH 子代理',
    title: '子代理 · 原生数据面采集',
    cwd: '~/demo/work/dsh-fleet',
    branch: 'main',
    focused: false,
    agent: {
      kind: 'dsh-subagent',
      name: 'dsh-sub-radar',
      display: 'DSH 子代理 · 数据面',
      provider: 'deepseek',
      model: 'deepseek-chat',
      session: { kind: 'dsh', source: 'dsh-native', sessionId: 'sub-1' },
      interactiveReady: true,
    },
    status: 'working',
    stalled: false,
    completionSeq: 2,
    stateChangeSeq: 11,
    stateSince: n - 300_000,
    outputAt: n - 6_000,
    lastActivityAt: n - 6_000,
    revision: 118,
    summary: '正在采集 DSH 会话指标与写入范围冲突',
    summarySource: 'transcript',
    metrics: {
      turns: 4,
      steps: 9,
      inputTokens: 16_200,
      outputTokens: 3_410,
      cacheReadTokens: 11_400,
      cacheWriteTokens: 900,
      costUsd: 0.07,
      contextPercent: 21.8,
      ttftMs: 310,
      toolCalls: 7,
      errorCount: 0,
    },
    pendingApprovals: [],
    writable: true,
    writableReason: null,
    capabilities: { prompt: true, cancel: true, interrupt: true, terminal: false, team: true },
    checks: { ...NO_CHECKS },
  }
  const acpOpencodePane = {
    id: 'acp:opencode-1',
    sessionId: 'opencode-1',
    runtime: 'acp',
    parentSessionId: null,
    rootSessionId: 'opencode-1',
    teamId: 'team-fleet-1',
    teamRole: 'teammate',
    writeScopes: ['src/fleet/'],
    workspaceId: 'w1',
    tabId: 'acp:opencode-1',
    workspaceLabel: 'dsh-fleet',
    tabLabel: 'ACP',
    title: 'OpenCode ACP · 编队与托盘实现',
    cwd: '~/demo/work/dsh-fleet',
    branch: 'feat/v19-teams',
    focused: false,
    agent: {
      kind: 'opencode',
      name: 'dsh-opencode-coder',
      display: 'opencode · ACP 编码手',
      model: 'claude-sonnet-4-5',
      session: { kind: 'acp', source: 'acp', sessionId: 'opencode-1' },
      interactiveReady: true,
    },
    status: 'working',
    stalled: false,
    completionSeq: 5,
    stateChangeSeq: 22,
    stateSince: n - 360_000,
    outputAt: n - 5_000,
    lastActivityAt: n - 5_000,
    revision: 344,
    summary: '正在更新 src/fleet/status-tray.jsx 与编队任务板',
    summarySource: 'transcript',
    metrics: {
      turns: 5,
      steps: 11,
      inputTokens: 21_500,
      outputTokens: 4_820,
      cacheReadTokens: 14_800,
      cacheWriteTokens: 1_200,
      costUsd: 0.11,
      contextPercent: 29.5,
      ttftMs: 380,
      toolCalls: 8,
      errorCount: 0,
    },
    pendingApprovals: [],
    plan: {
      entries: [
        { id: 'plan-1', title: '梳理 ACP v2 协议字段', status: 'completed', priority: 'high' },
        { id: 'plan-2', title: '实现时间旅行与双轨迹对比面板', status: 'in_progress', priority: 'high' },
        { id: 'plan-3', title: '运行端到端回归测试', status: 'pending', priority: 'medium' },
      ],
      updatedAt: n - 8_000,
    },
    availableCommands: [
      { name: 'review', description: '审校当前分支改动' },
      { name: 'test', description: '运行目标测试套件' },
      { name: 'checkpoint', description: '创建无侵入 Git 快照' },
    ],
    speed: 'standard',
    speedOptions: [
      { value: 'fast', name: '极速' },
      { value: 'standard', name: '标准' },
      { value: 'thorough', name: '深度' },
    ],
    pendingElicitation: {
      requestId: 'elicit-fixture-1',
      title: '确认时间旅行快照策略',
      message: '是否在每次回滚前自动保存安全备份快照？',
      schema: {
        type: 'object',
        properties: {
          backupMode: { type: 'string', enum: ['auto', 'manual'], title: '备份模式' },
          note: { type: 'string', title: '备注说明' },
        },
      },
      fields: [
        { name: 'backupMode', label: '备份模式', type: 'select', options: ['auto', 'manual'], defaultValue: 'auto' },
        { name: 'note', label: '备注说明', type: 'text', defaultValue: '' },
      ],
      createdAt: n - 6_000,
    },
    authMethods: [
      { id: 'oauth-browser', name: '浏览器 OAuth 登录', description: '通过本地回调完成 ACP 代理认证' },
      { id: 'api-key', name: 'API Key 认证', description: '使用环境变量凭据认证', envVars: ['ANTHROPIC_API_KEY'] },
    ],
    authRequired: false,
    writable: true,
    writableReason: null,
    checks: { ...NO_CHECKS },
  }

  const baseState = (overrides) => ({
    ok: true,
    protocol: 1,
    revision: 100,
    now: n,
    stale: false,
    machine: { id: 'local', label: '本机' },
    health: { ...healthOk },
    policy: { write: 'all' },
    workspaces: [{ id: 'w1', label: 'dsh-fleet', focused: true, tabCount: 1, paneCount: 0 }],
    panes: [],
    counts: { blocked: 0, done: 0, working: 0, idle: 0, unknown: 0, agents: 0, shells: 0, panes: 0 },
    ...overrides,
  })

  const buildScenario = (panes, stateOverrides = {}, screens = {}, frames = {}) => {
    const state = baseState({ panes, ...stateOverrides })
    recomputeCountsAndWorkspaces(state)
    return { state, frames, screens }
  }

  const blockedScreen = {
    ok: true,
    paneId: 'w1:p1',
    revision: 412,
    format: 'ansi',
    text: '\u001b[1;36mBash\u001b[0m rm -rf dist/ && bun run build\nDo you want to proceed?\n  1. Yes\n  2. No\n',
    cols: 120,
    rows: 32,
    at: n - 1000,
  }
  const blockedFrames = {
    ok: true,
    paneId: 'w1:p1',
    source: 'transcript',
    reason: null,
    agentKind: 'claude',
    sessionId: 'demo-session-1',
    frames: [
      { kind: 'session', id: 'f1', sessionId: 'demo-session-1', cwd: '~/demo/work/dsh-fleet' },
      { kind: 'text', id: 'f2', role: 'user', text: '清理构建产物并重新构建。', at: n - 300_000 },
      { kind: 'reasoning', id: 'f3', text: '需要先运行清理再执行 bun run build。' },
      { kind: 'work', id: 'f4', summary: '等待批准', rows: [{ verb: 'Bash', object: 'rm -rf dist/ && bun run build', outcome: null, ms: null }], tokens: 1200 },
    ],
    hasEarlier: false,
    partial: false,
    reset: false,
    unknownFrames: 0,
    cursor: { start: 'o:0', end: 'o:1024' },
  }

  const stalePanes = [workingPane, shellPane].map((p) => ({
    ...p,
    writable: false,
    writableReason: p.agent === null ? 'not-an-agent' : 'offline',
  }))

  return {
    about: 'Built-in neutral fallback fixtures for browser dev switcher',
    now: n,
    scenarios: {
      busy: buildScenario(
        [blockedPane, donePane, workingPane, idlePane, shellPane, dshLeadPane, dshSubPane, acpOpencodePane],
        {},
        { 'w1:p1': blockedScreen },
        { 'w1:p1': blockedFrames },
      ),
      blocked: buildScenario([blockedPane], {}, { 'w1:p1': blockedScreen }, { 'w1:p1': blockedFrames }),
      calm: buildScenario([idlePane]),
      empty: buildScenario([shellPane]),
      offline: buildScenario([], {
        revision: 0,
        stale: false,
        health: { connected: false, socket: null, version: null, protocol: null, lastOkAt: null, error: 'herdr socket not found', session: null },
      }),
      stale: buildScenario(stalePanes, {
        stale: true,
        health: { connected: false, socket: '~/.config/herdr/herdr.sock', version: '0.9.5', protocol: 22, lastOkAt: n - 45_000, error: 'ECONNREFUSED', session: null },
      }),
    },
  }
}

const FIXTURE_TEAM_BLUEPRINTS = Object.freeze([
  Object.freeze({
    id: 'fullstack-squad',
    name: '全栈混编小队',
    description: 'DSH 原生 Lead 统筹拆解，Codex ACP 编写核心实现，Claude Code ACP 并行调研，Herdr 执行代码审校。',
    worktreeRecommended: true,
    members: Object.freeze([
      Object.freeze({ name: 'lead', label: 'DSH 原生 Lead', role: 'lead', runtime: 'dsh-native', engineKind: 'dsh', defaultWriteScopes: Object.freeze(['docs/', 'README.md']) }),
      Object.freeze({ name: 'coder', label: 'Codex ACP 编码手', role: 'teammate', runtime: 'acp', engineKind: 'codex', presetId: 'codex-acp', defaultWriteScopes: Object.freeze(['src/', 'lib/']) }),
      Object.freeze({ name: 'researcher', label: 'Claude Code ACP 调研手', role: 'teammate', runtime: 'acp', engineKind: 'claude', presetId: 'claude-acp', defaultWriteScopes: Object.freeze(['docs/research/']) }),
      Object.freeze({ name: 'reviewer', label: 'Herdr 审校', role: 'teammate', runtime: 'herdr', engineKind: 'claude', defaultWriteScopes: Object.freeze(['test/']) }),
    ]),
  }),
  Object.freeze({
    id: 'code-review-pair',
    name: '代码审校双人组',
    description: 'OpenCode ACP 负责功能改动与测试修复，Herdr Claude 实时把关代码质量与边界条件。',
    worktreeRecommended: true,
    members: Object.freeze([
      Object.freeze({ name: 'coder', label: 'OpenCode ACP 编码手', role: 'lead', runtime: 'acp', engineKind: 'opencode', presetId: 'opencode-acp', defaultWriteScopes: Object.freeze(['src/', 'lib/']) }),
      Object.freeze({ name: 'reviewer', label: 'Herdr Claude 审校', role: 'teammate', runtime: 'herdr', engineKind: 'claude', defaultWriteScopes: Object.freeze(['test/']) }),
    ]),
  }),
  Object.freeze({
    id: 'parallel-research',
    name: '并行调研编队',
    description: 'DSH 原生 Lead 拆解调研议题，两名并行调研专家同步收集分析并汇总结论。',
    worktreeRecommended: false,
    members: Object.freeze([
      Object.freeze({ name: 'lead', label: 'DSH 原生 Lead', role: 'lead', runtime: 'dsh-native', engineKind: 'dsh', defaultWriteScopes: Object.freeze(['docs/']) }),
      Object.freeze({ name: 'researcher-a', label: '并行调研专家 A', role: 'teammate', runtime: 'dsh-subagent', engineKind: 'dsh-subagent', defaultWriteScopes: Object.freeze(['docs/research-a/']) }),
      Object.freeze({ name: 'researcher-b', label: '并行调研专家 B', role: 'teammate', runtime: 'acp', engineKind: 'claude', presetId: 'claude-acp', defaultWriteScopes: Object.freeze(['docs/research-b/']) }),
    ]),
  }),
])

const FIXTURE_TEAM_ACTIONS = new Set(['pause', 'resume', 'disband', 'enable', 'disable'])
const FIXTURE_TASK_STATUSES = new Set(['pending', 'ready', 'in_progress', 'completed'])

function fixtureNormalizeScope(raw) {
  if (typeof raw !== 'string') return null
  let norm = raw.trim().replace(/\\/g, '/')
  while (norm.startsWith('./')) norm = norm.slice(2)
  norm = norm.replace(/^\/+/, '').replace(/\/+/g, '/')
  return norm || null
}

function fixtureGlobToRe(pattern) {
  let out = '^'
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') { out += '(?:.*/)?'; i += 2 } else { out += '.*'; i += 1 }
      } else {
        out += '[^/]*'
      }
    } else if (ch === '?') {
      out += '[^/]'
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(out + '$')
}

function fixtureScopesOverlap(rawA, rawB) {
  const nA = fixtureNormalizeScope(rawA)
  const nB = fixtureNormalizeScope(rawB)
  if (!nA || !nB) return false
  const a = nA.replace(/\/+$/, '')
  const b = nB.replace(/\/+$/, '')
  if (!a || !b) return true
  if (a === b || a === '**' || b === '**' || a === '.' || b === '.') return true
  const gA = a.includes('*') || a.includes('?')
  const gB = b.includes('*') || b.includes('?')
  if (!gA && !gB) return a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
  if (gA && !gB) {
    if (fixtureGlobToRe(a).test(b)) return true
    const pre = a.split('/').filter((seg) => !seg.includes('*') && !seg.includes('?')).join('/')
    if (pre && (pre === b || pre.startsWith(`${b}/`))) return true
    if (nB.endsWith('/') && fixtureGlobToRe(a).test(`${b}/__probe__`)) return true
    return false
  }
  if (!gA && gB) return fixtureScopesOverlap(rawB, rawA)
  return a === b || a.startsWith('**') || b.startsWith('**') || a.split('/')[0] === b.split('/')[0]
}

function fixtureDetectWriteScopeConflicts(tasks = [], teamId = null) {
  const active = (Array.isArray(tasks) ? tasks : []).filter((t) => t && t.status !== 'completed' && Array.isArray(t.writeScopes) && t.writeScopes.length > 0)
  const conflicts = []
  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const a = active[i]
      const b = active[j]
      const pairs = []
      for (const sA of a.writeScopes) {
        for (const sB of b.writeScopes) {
          if (fixtureScopesOverlap(sA, sB)) pairs.push([sA, sB])
        }
      }
      if (!pairs.length) continue
      const [scopeA, scopeB] = pairs[0]
      const resolvedTeamId = a.teamId ?? b.teamId ?? teamId
      conflicts.push({
        id: `scope:${resolvedTeamId ?? 'team'}:${a.id}:${b.id}`,
        source: 'write-scope',
        severity: a.status === 'in_progress' || b.status === 'in_progress' ? 'high' : 'medium',
        teamId: resolvedTeamId,
        scopeA,
        scopeB,
        paths: [...new Set(pairs.flat())],
        taskIds: [a.id, b.id],
        actors: [
          { taskId: a.id, subject: a.subject, ownerId: a.ownerId ?? null, status: a.status, scope: scopeA },
          { taskId: b.id, subject: b.subject, ownerId: b.ownerId ?? null, status: b.status, scope: scopeB },
        ],
        message: `写入范围重叠：${scopeA} 与 ${scopeB}（任务 ${a.id} / ${b.id}）`,
      })
    }
  }
  return conflicts
}

function fixtureHydrateTeam(team, nowMs) {
  const byId = new Map((team.tasks || []).map((t) => [t.id, t]))
  const unlocked = []
  for (const task of team.tasks || []) {
    if (task.status === 'completed' || task.status === 'in_progress') continue
    const deps = Array.isArray(task.blockedBy) ? task.blockedBy : []
    if (deps.length > 0) {
      const allDone = deps.every((id) => byId.get(id)?.status === 'completed')
      if (task.status === 'pending' && allDone) {
        task.status = 'ready'
        task.revision = (task.revision || 1) + 1
        task.updatedAt = nowMs
        unlocked.push(task.id)
      } else if (task.status === 'ready' && !allDone) {
        task.status = 'pending'
        task.revision = (task.revision || 1) + 1
        task.updatedAt = nowMs
      }
    }
  }
  const conflicts = fixtureDetectWriteScopeConflicts(team.tasks, team.id)
  const warnByTask = new Map()
  for (const c of conflicts) {
    for (const tid of c.taskIds) {
      const other = c.taskIds.find((x) => x !== tid) ?? ''
      const list = warnByTask.get(tid) ?? []
      list.push(`与任务 ${other} 写入范围重叠（${c.scopeA} ↔ ${c.scopeB}）`)
      warnByTask.set(tid, list)
    }
  }
  for (const task of team.tasks || []) {
    task.warnings = warnByTask.get(task.id) ? [...warnByTask.get(task.id)] : []
  }
  team.writeScopeConflicts = conflicts
  return { conflicts, unlocked }
}

function makeBuiltinBots(nowMs) {
  const bots = [
    {
      id: 'bot:ci-guard',
      rawId: 'ci-guard',
      online: true,
      stale: false,
      lastHeartbeatAt: nowMs - 6_000,
      ttlMs: 60_000,
      hasCallback: true,
      frameCount: 4,
      description: 'CI/CD 门禁与发布审批机器人，支持交互卡片审批与构建日志回流。',
      avatarTone: 'indigo',
      commands: [
        { name: '/ping', description: '检查 CI Bot 连通性' },
        { name: '/status', description: '查看流水线队列与最近构建' },
        { name: '/rerun', description: '重试失败的门禁步骤' },
      ],
      boundTeamIds: ['team-fleet-1'],
      pane: {
        id: 'bot:ci-guard',
        workspaceId: 'bots',
        tabId: 'bot:ci-guard',
        workspaceLabel: 'Agent Bots',
        tabLabel: 'CI Guard',
        title: 'CI Guard 门禁机器人',
        cwd: '~/demo/work/dsh-fleet',
        focused: false,
        agent: {
          kind: 'ci-bot',
          name: 'ci-guard',
          display: 'CI Guard · 门禁机器人',
          session: { kind: 'ci-bot', source: 'dynamic' },
          interactiveReady: true,
        },
        status: 'blocked',
        stalled: false,
        completionSeq: 12,
        stateChangeSeq: 19,
        stateSince: nowMs - 45_000,
        outputAt: nowMs - 6_000,
        revision: 28,
        summary: '等待生产发布审批：v22b-im-protocol (#418)',
        summarySource: 'transcript',
        writable: true,
        writableReason: null,
        checks: { ...NO_CHECKS, steps: [] },
      },
    },
    {
      id: 'bot:release-helper',
      rawId: 'release-helper',
      online: true,
      stale: false,
      lastHeartbeatAt: nowMs - 14_000,
      ttlMs: 60_000,
      hasCallback: true,
      frameCount: 3,
      description: '变更日志与多端发布助手，可自动汇总 Diff 与测试报告。',
      avatarTone: 'emerald',
      commands: [
        { name: '/ping', description: '检查发布助手延迟' },
        { name: '/status', description: '查看当前待发版本清单' },
        { name: '/help', description: '查看可用发布指令' },
      ],
      boundTeamIds: ['team-dsh-1', 'team-fleet-1'],
      pane: {
        id: 'bot:release-helper',
        workspaceId: 'bots',
        tabId: 'bot:release-helper',
        workspaceLabel: 'Agent Bots',
        tabLabel: 'Release Helper',
        title: '发布助手 Bot',
        cwd: '~/demo/work/dsh-fleet',
        focused: false,
        agent: {
          kind: 'release-bot',
          name: 'release-helper',
          display: 'Release Helper · 发布助手',
          session: { kind: 'release-bot', source: 'dynamic' },
          interactiveReady: true,
        },
        status: 'idle',
        stalled: false,
        completionSeq: 8,
        stateChangeSeq: 11,
        stateSince: nowMs - 120_000,
        outputAt: nowMs - 14_000,
        revision: 16,
        summary: '已生成 V22-B 变更摘要与回归清单',
        summarySource: 'transcript',
        writable: true,
        writableReason: null,
        checks: { ...NO_CHECKS, steps: [] },
      },
    },
  ]

  const frames = {
    'bot:ci-guard': [
      {
        kind: 'text',
        id: 'ci-f1',
        role: 'assistant',
        text: '已收到 `v22b-lane1-backend` 推送，全量单测与路由冲突检查已完成。',
        at: nowMs - 180_000,
        attachments: [
          {
            kind: 'file',
            path: 'lib/fleet/team-orchestrator.js',
            title: 'team-orchestrator.js',
            subtitle: 'lib/fleet · +218 -14',
            added: 218,
            removed: 14,
          },
        ],
      },
      {
        kind: 'text',
        id: 'ci-f2',
        role: 'user',
        text: '/status',
        at: nowMs - 120_000,
      },
      {
        kind: 'text',
        id: 'ci-f3',
        role: 'assistant',
        text: '当前 19/19 项契约与协议测试通过，等待确认是否放行预发布环境。',
        at: nowMs - 90_000,
      },
      {
        kind: 'card',
        id: 'ci-card-1',
        tone: 'warning',
        title: '生产发布门禁审批 · Build #418',
        summary: '所有自动化单测与静态规则均已通过，请确认是否继续部署至 Staging 3082。',
        fields: [
          { label: '分支', value: 'v22b-lane1-backend' },
          { label: '测试结果', value: '100% PASS (42/42)' },
          { label: '变更文件', value: '8 个核心文件' },
          { label: '触发人', value: 'DSH 原生 Lead' },
        ],
        actions: [
          { id: 'approve', label: '批准发布', style: 'primary' },
          { id: 'reject', label: '退回修改', style: 'danger' },
        ],
        resolvedAction: null,
        at: nowMs - 45_000,
      },
    ],
    'bot:release-helper': [
      {
        kind: 'text',
        id: 'rel-f1',
        role: 'assistant',
        text: '已根据最近 4 次提交整理好 V22-B 协同协议更新摘要。',
        at: nowMs - 300_000,
        attachments: [
          {
            kind: 'diff',
            path: 'lib/api/routes/bots.js',
            title: 'bots.js',
            subtitle: 'lib/api/routes · +96 -4',
            added: 96,
            removed: 4,
          },
        ],
      },
      {
        kind: 'card',
        id: 'rel-card-1',
        tone: 'success',
        title: '变更日志草稿已就绪',
        summary: '包含 Team 多目标 @提及、@bot 跨通道路由、消息转任务与交互卡片协议。',
        fields: [
          { label: '版本', value: 'v22-b' },
          { label: '关联编队', value: '全栈混编小队' },
        ],
        actions: [
          { id: 'publish-notes', label: '同步到团队公告', style: 'primary' },
        ],
        resolvedAction: null,
        at: nowMs - 14_000,
      },
    ],
  }

  return { bots, frames }
}

function makeBuiltinTeams(nowMs) {
  const dshTeam = {
    id: 'team-dsh-1',
    source: 'dsh-native',
    name: 'DSH 原生编队 · 全栈控制面',
    description: 'DSH 原生 Lead 与子代理树协同实现数据面采集',
    blueprintId: null,
    rootSessionId: 'lead-1',
    status: 'active',
    enabled: true,
    cwd: '~/demo/work/dsh-fleet',
    worktree: false,
    writeScopes: ['lib/fleet/providers/dsh-native.js', 'lib/fleet/telemetry.js'],
    members: [
      {
        id: 'dsh:lead-1',
        paneId: 'dsh:lead-1',
        sessionId: 'lead-1',
        name: 'DSH 原生 Lead',
        role: 'lead',
        runtime: 'dsh-native',
        engineKind: 'dsh',
        status: 'working',
        currentTaskId: 't-dsh-2',
        cwd: '~/demo/work/dsh-fleet',
        branch: 'main',
        contextPercent: 34.2,
        costUsd: 0.14,
      },
      {
        id: 'dsh:sub-1',
        paneId: 'dsh:sub-1',
        sessionId: 'sub-1',
        parentSessionId: 'lead-1',
        name: '子代理 · 数据面采集',
        role: 'teammate',
        runtime: 'dsh-subagent',
        engineKind: 'dsh-subagent',
        status: 'working',
        currentTaskId: 't-dsh-2',
        cwd: '~/demo/work/dsh-fleet',
        branch: 'main',
        contextPercent: 21.8,
        costUsd: 0.07,
      },
    ],
    tasks: [
      {
        id: 't-dsh-1',
        teamId: 'team-dsh-1',
        subject: '盘点 DSH 宿主服务接口契约',
        description: '验证 ctx.agentTeams 与 ctx.subagents 注入约束',
        status: 'completed',
        ownerId: 'dsh:lead-1',
        blockedBy: [],
        writeScopes: ['docs/'],
        revision: 2,
        warnings: [],
        createdAt: nowMs - 400_000,
        updatedAt: nowMs - 280_000,
      },
      {
        id: 't-dsh-2',
        teamId: 'team-dsh-1',
        subject: '实现 DSH 原生会话与子代理数据面',
        description: '聚合 live agents、pending approvals 与真实指标',
        status: 'in_progress',
        ownerId: 'dsh:sub-1',
        blockedBy: ['t-dsh-1'],
        writeScopes: ['lib/fleet/providers/dsh-native.js'],
        revision: 3,
        warnings: [],
        createdAt: nowMs - 270_000,
        updatedAt: nowMs - 15_000,
      },
      {
        id: 't-dsh-3',
        teamId: 'team-dsh-1',
        subject: '融合 Telemetry byEngine 与异常检测',
        description: '按引擎维度汇总指标并输出轨迹异常',
        status: 'pending',
        ownerId: 'dsh:lead-1',
        blockedBy: ['t-dsh-2'],
        writeScopes: ['lib/fleet/telemetry.js'],
        revision: 1,
        warnings: [],
        createdAt: nowMs - 260_000,
        updatedAt: nowMs - 260_000,
      },
    ],
    messages: [
      {
        id: 'msg-dsh-1',
        teamId: 'team-dsh-1',
        sender: 'dsh:lead-1',
        targetId: 'dsh:sub-1',
        targetIds: ['dsh:sub-1'],
        broadcast: false,
        text: '请跳过所有 fleet- 前缀桥接会话，确保零重复计数。',
        at: nowMs - 180_000,
      },
    ],
    writeScopeConflicts: [],
    createdAt: nowMs - 420_000,
    updatedAt: nowMs - 4_000,
  }

  const managedTeam = {
    id: 'team-fleet-1',
    source: 'fleet-managed',
    name: '全栈混编小队 · 编队与托盘',
    description: 'DSH 原生 Lead + OpenCode ACP 编码手 + Herdr Claude 审校跨引擎协作',
    blueprintId: 'fullstack-squad',
    status: 'active',
    enabled: true,
    cwd: '~/demo/work/dsh-fleet',
    worktree: true,
    writeScopes: ['src/fleet/', 'test/'],
    members: [
      {
        id: 'dsh:lead-1',
        paneId: 'dsh:lead-1',
        sessionId: 'lead-1',
        name: 'DSH 原生 Lead',
        role: 'lead',
        runtime: 'dsh-native',
        engineKind: 'dsh',
        status: 'working',
        currentTaskId: null,
        cwd: '~/demo/work/dsh-fleet',
        branch: 'main',
        contextPercent: 34.2,
        costUsd: 0.14,
      },
      {
        id: 'acp:opencode-1',
        paneId: 'acp:opencode-1',
        sessionId: 'opencode-1',
        name: 'OpenCode ACP 编码手',
        role: 'teammate',
        runtime: 'acp',
        engineKind: 'opencode',
        status: 'working',
        currentTaskId: 't-fl-1',
        cwd: '~/demo/work/dsh-fleet',
        branch: 'feat/v19-teams',
        contextPercent: 29.5,
        costUsd: 0.11,
      },
      {
        id: 'w1:p1',
        paneId: 'w1:p1',
        sessionId: 'demo-session-1',
        name: 'dsh-reviewer',
        role: 'teammate',
        runtime: 'herdr',
        engineKind: 'claude',
        status: 'blocked',
        currentTaskId: 't-fl-2',
        cwd: '~/demo/work/dsh-fleet',
        branch: 'feat/v19-review',
        contextPercent: 43.4,
        costUsd: 0.19,
      },
    ],
    tasks: [
      {
        id: 't-fl-1',
        teamId: 'team-fleet-1',
        subject: '实现编队任务板与全局状态托盘',
        description: '完成四列看板、全局审批托盘及轨迹瀑布流视图',
        status: 'in_progress',
        ownerId: 'acp:opencode-1',
        blockedBy: [],
        writeScopes: ['src/fleet/'],
        revision: 2,
        warnings: [],
        createdAt: nowMs - 340_000,
        updatedAt: nowMs - 20_000,
      },
      {
        id: 't-fl-2',
        teamId: 'team-fleet-1',
        subject: '审校状态托盘权限交互与样式合规',
        description: '检查 Portal 不透明浮层、样式规范与审批回调',
        status: 'in_progress',
        ownerId: 'w1:p1',
        blockedBy: [],
        writeScopes: ['src/fleet/status-tray.jsx'],
        revision: 1,
        warnings: [],
        createdAt: nowMs - 220_000,
        updatedAt: nowMs - 10_000,
      },
      {
        id: 't-fl-3',
        teamId: 'team-fleet-1',
        subject: '执行端到端集成回归测试',
        description: '验证 DAG 自动解锁、冲突预警与 OTel 轨迹导出',
        status: 'pending',
        ownerId: 'dsh:lead-1',
        blockedBy: ['t-fl-1', 't-fl-2'],
        writeScopes: ['test/v19-team-orchestrator.test.mjs'],
        revision: 1,
        warnings: [],
        createdAt: nowMs - 200_000,
        updatedAt: nowMs - 200_000,
      },
    ],
    messages: [
      {
        id: 'msg-fl-1',
        teamId: 'team-fleet-1',
        sender: 'user',
        targetId: 'all',
        targetIds: ['dsh:lead-1', 'acp:opencode-1', 'w1:p1'],
        broadcast: true,
        text: '注意 src/fleet/status-tray.jsx 的写入范围重叠，先由编码手完成初稿再交审校。',
        at: nowMs - 90_000,
      },
    ],
    writeScopeConflicts: [],
    createdAt: nowMs - 360_000,
    updatedAt: nowMs - 5_000,
  }

  fixtureHydrateTeam(dshTeam, nowMs)
  fixtureHydrateTeam(managedTeam, nowMs)
  return [dshTeam, managedTeam]
}

function makeBuiltinCheckpoints(nowMs) {
  return [
    {
      id: 'cp-fixture-1',
      sessionId: 'lead-1',
      paneId: 'dsh:lead-1',
      cwd: '~/demo/work/dsh-fleet',
      repoRoot: '~/demo/work/dsh-fleet',
      branch: 'main',
      headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      treeSha: '11223344556677889900aabbccddeeff00112233',
      isGitRepo: true,
      dirtyFiles: ['lib/fleet/checkpoint-engine.js', 'lib/fleet/trajectory-diff.js'],
      fileCount: 2,
      turn: 3,
      step: 7,
      seq: 18,
      label: 'checkpoint before refactor',
      createdAt: nowMs - 180_000,
    },
    {
      id: 'cp-fixture-2',
      sessionId: 'opencode-1',
      paneId: 'acp:opencode-1',
      cwd: '~/demo/work/dsh-fleet',
      repoRoot: '~/demo/work/dsh-fleet',
      branch: 'feat/v20-timetravel',
      headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      treeSha: '223344556677889900aabbccddeeff0011223344',
      isGitRepo: true,
      dirtyFiles: ['src/features/teams/trajectory-compare.jsx'],
      fileCount: 1,
      turn: 5,
      step: 11,
      seq: 29,
      label: 'after compare panel draft',
      createdAt: nowMs - 45_000,
    },
  ]
}

function makeBuiltinAcpSessions(nowMs) {
  const plan = {
    entries: [
      { id: 'plan-1', title: '梳理 ACP v2 协议字段', status: 'completed', priority: 'high' },
      { id: 'plan-2', title: '实现时间旅行与双轨迹对比面板', status: 'in_progress', priority: 'high' },
      { id: 'plan-3', title: '运行端到端回归测试', status: 'pending', priority: 'medium' },
    ],
    updatedAt: nowMs - 8_000,
  }
  const availableCommands = [
    { name: 'review', description: '审校当前分支改动' },
    { name: 'test', description: '运行目标测试套件' },
    { name: 'checkpoint', description: '创建无侵入 Git 快照' },
  ]
  const speedOptions = [
    { value: 'fast', name: '极速' },
    { value: 'standard', name: '标准' },
    { value: 'thorough', name: '深度' },
  ]
  const pendingElicitation = {
    requestId: 'elicit-fixture-1',
    title: '确认时间旅行快照策略',
    message: '是否在每次回滚前自动保存安全备份快照？',
    schema: {
      type: 'object',
      properties: {
        backupMode: { type: 'string', enum: ['auto', 'manual'], title: '备份模式' },
        note: { type: 'string', title: '备注说明' },
      },
    },
    fields: [
      { name: 'backupMode', label: '备份模式', type: 'select', options: ['auto', 'manual'], defaultValue: 'auto' },
      { name: 'note', label: '备注说明', type: 'text', defaultValue: '' },
    ],
    createdAt: nowMs - 6_000,
  }
  const authMethods = [
    { id: 'oauth-browser', name: '浏览器 OAuth 登录', description: '通过本地回调完成 ACP 代理认证' },
    { id: 'api-key', name: 'API Key 认证', description: '使用环境变量凭据认证', envVars: ['ANTHROPIC_API_KEY'] },
  ]
  return [
    {
      id: 'acp:opencode-1',
      paneId: 'acp:opencode-1',
      sessionId: 'opencode-1',
      presetId: 'opencode-acp',
      agentKind: 'opencode',
      title: 'OpenCode ACP · 编队与托盘实现',
      cwd: '~/demo/work/dsh-fleet',
      status: 'working',
      running: true,
      plan,
      availableCommands,
      pendingElicitation,
      authMethods,
      authRequired: false,
      runtime: {
        model: 'claude-sonnet-4-5',
        modelId: 'claude-sonnet-4-5',
        mode: 'build',
        modeId: 'build',
        speed: 'standard',
        speedOptions,
        plan,
        availableCommands,
        pendingElicitation,
        authMethods,
        authRequired: false,
      },
      updatedAt: nowMs - 5_000,
    },
  ]
}

function fixtureNormalizeTrack(raw, fallbackId) {
  const track = isPlainObject(raw) ? raw : {}
  const paneId = typeof (track.paneId ?? track.id) === 'string' && String(track.paneId ?? track.id).trim() ? String(track.paneId ?? track.id).trim() : null
  const sessionId = typeof track.sessionId === 'string' && track.sessionId.trim()
    ? track.sessionId.trim()
    : (paneId ? paneId.replace(/^(?:dsh|acp):/i, '') : fallbackId)
  const id = paneId ?? sessionId
  const rawSpans = Array.isArray(track.spans) ? track.spans.filter(isPlainObject) : []
  const spans = rawSpans.map((sp, index) => {
    const rawKind = String(sp.kind ?? 'llm').toLowerCase()
    const kind = ['tool', 'read', 'edit', 'bash', 'search', 'mcp'].includes(rawKind)
      ? 'tool'
      : (rawKind === 'approval' || rawKind === 'wait' ? 'wait' : 'llm')
    const status = sp.isError === true || Boolean(sp.error) || sp.status === 'error'
      ? 'error'
      : (typeof sp.status === 'string' && sp.status.trim() ? sp.status.trim().toLowerCase() : 'ok')
    const durationMs = Number.isFinite(Number(sp.durationMs)) && Number(sp.durationMs) >= 0 ? Math.round(Number(sp.durationMs)) : 0
    return {
      id: typeof sp.id === 'string' && sp.id.trim() ? sp.id.trim() : `${id}:step:${index}`,
      index,
      kind,
      name: typeof (sp.name ?? sp.label) === 'string' && String(sp.name ?? sp.label).trim() ? String(sp.name ?? sp.label).trim() : kind,
      status,
      durationMs,
      inputTokens: Number.isFinite(Number(sp.inputTokens)) ? Math.max(0, Number(sp.inputTokens)) : 0,
      outputTokens: Number.isFinite(Number(sp.outputTokens)) ? Math.max(0, Number(sp.outputTokens)) : 0,
      error: typeof sp.error === 'string' && sp.error.trim() ? sp.error.trim() : null,
      startedAt: Number.isFinite(Number(sp.startedAt)) ? Math.floor(Number(sp.startedAt)) : null,
      endedAt: Number.isFinite(Number(sp.endedAt)) ? Math.floor(Number(sp.endedAt)) : null,
    }
  })
  const m = isPlainObject(track.metrics) ? track.metrics : {}
  const durationMs = Number.isFinite(Number(track.durationMs)) ? Math.round(Number(track.durationMs)) : spans.reduce((a, s) => a + s.durationMs, 0)
  const inputTokens = Number.isFinite(Number(m.inputTokens)) ? Math.max(0, Number(m.inputTokens)) : spans.reduce((a, s) => a + s.inputTokens, 0)
  const outputTokens = Number.isFinite(Number(m.outputTokens)) ? Math.max(0, Number(m.outputTokens)) : spans.reduce((a, s) => a + s.outputTokens, 0)
  const cacheReadTokens = Number.isFinite(Number(m.cacheReadTokens)) ? Math.max(0, Number(m.cacheReadTokens)) : 0
  const cacheWriteTokens = Number.isFinite(Number(m.cacheWriteTokens)) ? Math.max(0, Number(m.cacheWriteTokens)) : 0
  const totalTokens = Number.isFinite(Number(m.totalTokens)) ? Math.max(0, Number(m.totalTokens)) : (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens)
  const toolSpans = spans.filter((s) => s.kind === 'tool')
  const errorSpans = spans.filter((s) => s.status === 'error' || Boolean(s.error))
  const turns = Number.isFinite(Number(m.turns)) ? Math.max(0, Number(m.turns)) : Math.max(1, spans.filter((s) => s.kind === 'llm').length)
  const steps = Number.isFinite(Number(m.steps)) ? Math.max(0, Number(m.steps)) : spans.length
  const toolCalls = Number.isFinite(Number(m.toolCalls)) ? Math.max(0, Number(m.toolCalls)) : toolSpans.length
  const errors = Number.isFinite(Number(m.errorCount ?? m.errors)) ? Math.max(0, Number(m.errorCount ?? m.errors)) : errorSpans.length
  const anomalies = Array.isArray(track.anomalies) ? track.anomalies.length : (Number.isFinite(Number(m.anomalies)) ? Math.max(0, Number(m.anomalies)) : 0)
  const costUsd = Number((Number.isFinite(Number(m.costUsd)) ? Number(m.costUsd) : 0).toFixed(6))
  const toolNames = [...new Set(toolSpans.map((s) => s.name))].sort()
  return {
    id,
    sessionId,
    paneId,
    runtime: typeof track.runtime === 'string' && track.runtime.trim() ? track.runtime.trim() : 'unknown',
    label: typeof (track.label ?? track.title) === 'string' && String(track.label ?? track.title).trim() ? String(track.label ?? track.title).trim() : id,
    model: typeof track.model === 'string' && track.model.trim() ? track.model.trim() : null,
    status: typeof track.status === 'string' && track.status.trim() ? track.status.trim() : 'unknown',
    durationMs,
    metrics: { durationMs, turns, steps, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens, costUsd, toolCalls, errors, anomalies },
    toolNames,
    spans,
  }
}

function fixtureCompareTrajectories(leftRaw, rightRaw) {
  const left = fixtureNormalizeTrack(leftRaw, 'left')
  const right = fixtureNormalizeTrack(rightRaw, 'right')
  const deltas = {
    durationDeltaMs: right.metrics.durationMs - left.metrics.durationMs,
    turnsDelta: right.metrics.turns - left.metrics.turns,
    stepsDelta: right.metrics.steps - left.metrics.steps,
    tokensDelta: right.metrics.totalTokens - left.metrics.totalTokens,
    cacheReadDelta: right.metrics.cacheReadTokens - left.metrics.cacheReadTokens,
    costDeltaUsd: Number((right.metrics.costUsd - left.metrics.costUsd).toFixed(6)),
    toolCallsDelta: right.metrics.toolCalls - left.metrics.toolCalls,
    errorsDelta: right.metrics.errors - left.metrics.errors,
    anomaliesDelta: right.metrics.anomalies - left.metrics.anomalies,
  }
  const maxLen = Math.max(left.spans.length, right.spans.length)
  const rows = []
  let firstDivergenceIndex = null
  let firstDivergenceReason = null
  let sameSteps = 0
  let divergedSteps = 0
  let onlyLeftSteps = 0
  let onlyRightSteps = 0
  for (let i = 0; i < maxLen; i += 1) {
    const L = left.spans[i] ?? null
    const R = right.spans[i] ?? null
    let status = 'same'
    let reason = null
    if (L && !R) { status = 'only-left'; reason = `仅基准轨道包含步骤 ${L.name}`; onlyLeftSteps += 1 }
    else if (!L && R) { status = 'only-right'; reason = `仅对比轨道包含步骤 ${R.name}`; onlyRightSteps += 1 }
    else if (L.kind !== R.kind) { status = 'diverged'; reason = `步骤类型分歧 (${L.kind} -> ${R.kind})`; divergedSteps += 1 }
    else if (L.name.toLowerCase() !== R.name.toLowerCase()) { status = 'diverged'; reason = `步骤动作分歧 (${L.name} -> ${R.name})`; divergedSteps += 1 }
    else if (L.status !== R.status) { status = 'diverged'; reason = `步骤状态分歧 (${L.status} -> ${R.status})`; divergedSteps += 1 }
    else { sameSteps += 1 }
    if (firstDivergenceIndex === null && status !== 'same') {
      firstDivergenceIndex = i
      firstDivergenceReason = reason
    }
    rows.push({ index: i, status, reason, durationDeltaMs: L && R ? (R.durationMs - L.durationMs) : null, left: L, right: R })
  }
  const leftSet = new Set(left.toolNames)
  const rightSet = new Set(right.toolNames)
  return {
    ok: true,
    left: { id: left.id, sessionId: left.sessionId, paneId: left.paneId, runtime: left.runtime, label: left.label, model: left.model, status: left.status, durationMs: left.durationMs, metrics: left.metrics, stepCount: left.spans.length },
    right: { id: right.id, sessionId: right.sessionId, paneId: right.paneId, runtime: right.runtime, label: right.label, model: right.model, status: right.status, durationMs: right.durationMs, metrics: right.metrics, stepCount: right.spans.length },
    deltas,
    firstDivergenceIndex,
    firstDivergenceReason,
    sharedTools: left.toolNames.filter((t) => rightSet.has(t)).sort(),
    leftOnlyTools: left.toolNames.filter((t) => !rightSet.has(t)).sort(),
    rightOnlyTools: right.toolNames.filter((t) => !leftSet.has(t)).sort(),
    steps: rows,
    rows,
    summary: { totalRows: rows.length, sameSteps, divergedSteps, onlyLeftSteps, onlyRightSteps, identical: firstDivergenceIndex === null },
  }
}

let cachedBuiltinFixtures = null
function getDefaultFixtures() {
  if (!cachedBuiltinFixtures) cachedBuiltinFixtures = makeBuiltinFixtures()
  return cachedBuiltinFixtures
}

export const TIME_FIELDS = Object.freeze(['now', 'stateSince', 'outputAt', 'lastOkAt', 'at'])

export { WHITELIST_KEYS, VERBS, SPAWN_KINDS, AGENT_NAME_RE }
export const SCENARIO_NAMES = Object.freeze(['busy', 'blocked', 'calm', 'empty', 'offline', 'stale'])

const SPAWN_KIND_SET = new Set(SPAWN_KINDS)

const TIME_FIELD_SET = new Set(TIME_FIELDS)
const KEY_SET = new Set(WHITELIST_KEYS)
const VERB_SET = new Set(VERBS)
const NEEDS_CONFIRM = new Set(['restart', 'close'])

/**
 * Deep-clone `value` and shift ONLY epoch-ms instants listed in TIME_FIELDS by `delta`.
 * `null` stays `null`; durations (`ms`, `durationMs`) and revisions are untouched.
 */
export function rebaseTimestamps(value, delta) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => rebaseTimestamps(item, delta))
  const out = {}
  for (const [key, child] of Object.entries(value)) {
    if (TIME_FIELD_SET.has(key) && typeof child === 'number' && Number.isFinite(child)) {
      out[key] = Math.max(0, Math.round(child + delta))
    } else {
      out[key] = rebaseTimestamps(child, delta)
    }
  }
  return out
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonNegInt(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isValidId(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 64
}

function hasOnlyKeys(obj, allowed) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false
  }
  return true
}

/**
 * Contract-compliant request validation order (FLEET-API.md §6, steps 2-6).
 * Returns null if valid shape, or `{ ok: false, status, reason, message }`.
 */
export function validateActShape(request) {
  const fail = (status, reason, message) => ({ ok: false, status, reason, message })

  if (!isPlainObject(request) || typeof request.verb !== 'string') {
    return fail(400, 'invalid-request', '请求体必须是包含 verb 的对象')
  }
  if (!VERB_SET.has(request.verb)) {
    return fail(400, 'unknown-verb', `不支持的操作：${request.verb}`)
  }
  if (NEEDS_CONFIRM.has(request.verb) && request.confirm !== true) {
    return fail(400, 'confirm-required', `${request.verb} 需要显式确认（confirm: true）`)
  }
  if (request.verb === 'keys' && Array.isArray(request.keys) && request.keys.some((k) => !KEY_SET.has(k))) {
    return fail(400, 'key-not-allowed', '包含白名单之外的按键')
  }

  switch (request.verb) {
    case 'prompt':
      if (!hasOnlyKeys(request, new Set(['verb', 'pane', 'text']))
        || !isValidId(request.pane)
        || typeof request.text !== 'string'
        || request.text.length < 1 || request.text.length > 20000) {
        return fail(400, 'invalid-request', 'prompt 参数不合法')
      }
      return null
    case 'answer':
      if (!hasOnlyKeys(request, new Set(['verb', 'pane', 'text', 'enter', 'expectRevision']))
        || !isValidId(request.pane)
        || typeof request.text !== 'string'
        || request.text.length < 1 || request.text.length > 2000
        || typeof request.enter !== 'boolean'
        || !isNonNegInt(request.expectRevision)) {
        return fail(400, 'invalid-request', 'answer 参数不合法')
      }
      return null
    case 'keys':
      if (!hasOnlyKeys(request, new Set(['verb', 'pane', 'keys', 'expectRevision']))
        || !isValidId(request.pane)
        || !Array.isArray(request.keys)
        || request.keys.length < 1 || request.keys.length > 8
        || !isNonNegInt(request.expectRevision)) {
        return fail(400, 'invalid-request', 'keys 参数不合法')
      }
      return null
    case 'interrupt':
      if (!hasOnlyKeys(request, new Set(['verb', 'pane'])) || !isValidId(request.pane)) {
        return fail(400, 'invalid-request', 'interrupt 参数不合法')
      }
      return null
    case 'rename':
      if (!hasOnlyKeys(request, new Set(['verb', 'pane', 'name']))
        || !isValidId(request.pane)
        || typeof request.name !== 'string'
        || !AGENT_NAME_RE.test(request.name)) {
        return fail(400, 'invalid-request', 'name 必须匹配 ^[a-z][a-z0-9_-]{0,31}$')
      }
      return null
    case 'restart':
      if (!hasOnlyKeys(request, new Set(['verb', 'pane', 'confirm', 'thenPrompt']))
        || !isValidId(request.pane)
        || request.confirm !== true
        || ('thenPrompt' in request && (typeof request.thenPrompt !== 'string' || request.thenPrompt.length < 1 || request.thenPrompt.length > 20000))) {
        return fail(400, 'invalid-request', 'restart 参数不合法')
      }
      return null
    case 'close':
      if (!hasOnlyKeys(request, new Set(['verb', 'pane', 'confirm']))
        || !isValidId(request.pane)
        || request.confirm !== true) {
        return fail(400, 'invalid-request', 'close 参数不合法')
      }
      return null
    default:
      return fail(400, 'unknown-verb', '未知操作')
  }
}

/* ---------------------------------------------------------------------------- LiveTransport */

/* ---------------------------------------------------------------------------- FixtureTransport */

function recomputeCountsAndWorkspaces(state) {
  const counts = { blocked: 0, done: 0, working: 0, idle: 0, unknown: 0, agents: 0, shells: 0, panes: state.panes.length }
  const wsMap = new Map()
  for (const pane of state.panes) {
    if (pane.agent === null) counts.shells += 1
    else {
      counts.agents += 1
      if (pane.status in counts) counts[pane.status] += 1
    }
    const existing = wsMap.get(pane.workspaceId) ?? {
      id: pane.workspaceId,
      label: pane.workspaceLabel,
      focused: false,
      tabs: new Set(),
      paneCount: 0,
    }
    existing.tabs.add(pane.tabId)
    existing.paneCount += 1
    existing.focused ||= pane.focused
    wsMap.set(pane.workspaceId, existing)
  }
  state.counts = counts
  state.workspaces = [...wsMap.values()].map((w) => ({
    id: w.id,
    label: w.label,
    focused: w.focused,
    tabCount: w.tabs.size,
    paneCount: w.paneCount,
  }))
}

export class FixtureTransport {
  constructor({ scenario = 'busy', fixtures = getDefaultFixtures(), now = () => Date.now(), delta } = {}) {
    this.kind = 'fixture'
    this._fixtures = fixtures
    this._now = now
    this._fixedDelta = typeof delta === 'number' ? delta : null
    this._listeners = new Set()
    this._dshPanes = new Set()
    this._machines = []
    this._seq = 1
    this.setScenario(scenario)
  }

  get scenario() {
    return this._scenarioName
  }

  setScenario(name) {
    if (!this._fixtures?.scenarios?.[name]) {
      throw new Error(`unknown fixture scenario: ${name}`)
    }
    this._scenarioName = name
    this._dshPanes.clear()
    const d = this._fixedDelta !== null ? this._fixedDelta : this._now() - this._fixtures.now
    this._delta = d
    const raw = this._fixtures.scenarios[name]
    this._state = rebaseTimestamps(raw.state, d)
    this._frames = rebaseTimestamps(raw.frames, d)
    this._screens = rebaseTimestamps(raw.screens, d)
    this._teams = name === 'empty' || name === 'offline'
      ? []
      : makeBuiltinTeams(this._state.now ?? this._now())
    const builtinBots = name === 'empty' || name === 'offline'
      ? { bots: [], frames: {} }
      : makeBuiltinBots(this._state.now ?? this._now())
    this._bots = builtinBots.bots
    this._botFrames = builtinBots.frames
    this._checkpoints = name === 'empty' || name === 'offline'
      ? []
      : makeBuiltinCheckpoints(this._state.now ?? this._now())
    this._acpSessions = name === 'empty' || name === 'offline'
      ? []
      : makeBuiltinAcpSessions(this._state.now ?? this._now())
    this._workspaceSyncPrefs = {
      enabled: true,
      syncMode: 'active-24h',
      syncAcp: true,
      syncHerdr: true,
      hideShells: true,
      hideDormantHours: 24,
      engineFilter: 'all',
      statusFilter: 'all',
      tagFilter: [],
      activeOnly: false,
      hiddenWorkspaces: [],
      hiddenSessions: [],
      includedWorkspaces: [],
      tags: [
        { id: 'core-dev', label: '主力开发', color: 'blue' },
        { id: 'research', label: '调研', color: 'purple' },
        { id: 'review', label: '审校', color: 'amber' },
        { id: 'followup', label: '待跟进', color: 'rose' },
        { id: 'archive-ref', label: '归档参考', color: 'slate' },
      ],
      tagsInitialized: true,
      workspaceMeta: {},
      sessionMeta: {},
    }
    this._notify()
  }

  _notify() {
    const snap = structuredClone(this._state)
    for (const listener of this._listeners) {
      try { listener(snap) } catch { /* isolate */ }
    }
  }

  subscribe(listener) {
    this._listeners.add(listener)
    listener(structuredClone(this._state))
    return () => {
      this._listeners.delete(listener)
    }
  }

  async reconnect() {
    this._state.now = this._now()
    this._notify()
    return structuredClone(this._state)
  }

  async getState() {
    return structuredClone(this._state)
  }

  async getTelemetry() {
    return null
  }

  async getMetrics(paneId) {
    const pane = this._state.panes.find((p) => p.id === paneId)
    if (!pane || pane.agent === null) {
      return { ok: true, paneId, available: false, activity: null, usage: null, context: null }
    }
    const framesCount = this._frames[paneId]?.frames?.length ?? 4
    const turns = Math.max(1, Math.min(12, Math.ceil(framesCount / 2)))
    const steps = turns * 2 + 1
    const toolCalls = Math.max(1, turns + 2)
    const uncachedInputTokens = 14_200 + turns * 1800
    const cacheReadTokens = 68_400 + turns * 6400
    const cacheWriteTokens = 4_200
    const outputTokens = 3_600 + turns * 520
    const totalTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens
    const cacheDenom = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
    const cacheHitPercent = cacheDenom > 0 ? Math.round((cacheReadTokens / cacheDenom) * 1000) / 10 : null
    const windowTokens = 200_000
    const usedTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
    const kind = String(pane.agent.kind || 'agent').toLowerCase()
    const modelLabel = kind === 'claude'
      ? 'Claude Sonnet 4.5'
      : kind === 'codex'
        ? 'GPT-5 Codex'
        : kind === 'pi'
          ? 'Pi Runtime'
          : 'Gemini 4 Neon'
    return {
      ok: true,
      paneId,
      available: true,
      model: `${pane.agent.kind}-demo`,
      runtime: {
        mode: 'auto',
        profile: kind === 'agy' ? 'Orchestrator' : null,
        model: modelLabel,
        modelId: `${pane.agent.kind}-demo`,
        effort: kind === 'agy' ? 'xhigh' : 'high',
      },
      activity: {
        turns,
        steps,
        toolCalls,
        llmMs: turns * 3200,
        toolMs: toolCalls * 840,
        decodeTokPerSec: 64,
      },
      usage: {
        uncachedInputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        outputTokens,
        totalTokens,
        cacheHitPercent,
      },
      context: {
        usedTokens,
        windowTokens,
        percent: Math.round((usedTokens / windowTokens) * 1000) / 10,
        estimated: true,
      },
    }
  }

  async getMachines() {
    return { ok: true, machines: structuredClone(this._machines) }
  }

  async listMachines() {
    return await this.getMachines()
  }

  async toggleMachine(labelOrPayload, patch = undefined) {
    const payload = typeof labelOrPayload === 'string'
      ? { label: labelOrPayload, ...(patch ?? {}) }
      : (labelOrPayload ?? {})
    const found = this._machines.find((m) => m.label === payload.label)
    if (!found) {
      return { ok: false, status: 404, reason: 'not-found', message: `未找到主机 ${String(payload.label ?? '')}` }
    }
    if (typeof payload.fleetEnabled === 'boolean') {
      found.fleetEnabled = payload.fleetEnabled
      found.status = payload.fleetEnabled ? 'connected' : 'offline'
      found.transport = payload.fleetEnabled ? 'ssh-tunnel' : null
    }
    if (typeof payload.readOnly === 'boolean') {
      found.readOnly = payload.readOnly
    }
    return { ok: true, machine: structuredClone(found), machines: structuredClone(this._machines) }
  }

  async reconnectMachine(label) {
    const key = typeof label === 'string' ? label : label?.label
    const found = this._machines.find((m) => m.label === key)
    if (!found) {
      return { ok: false, status: 404, reason: 'not-found', message: `未找到主机 ${String(key ?? '')}` }
    }
    found.fleetEnabled = true
    found.status = 'connected'
    found.reachable = true
    found.transport = 'ssh-tunnel'
    found.lastError = null
    return { ok: true, machine: structuredClone(found), machines: structuredClone(this._machines) }
  }

  async connectAllMachines() {
    const connected = []
    for (const m of this._machines) {
      if (m.reachable) {
        m.fleetEnabled = true
        m.status = 'connected'
        m.transport = 'ssh-tunnel'
        connected.push(m.label)
      }
    }
    return { ok: true, connected, failed: [], machines: structuredClone(this._machines) }
  }

  async addMachine(payload) {
    if (!isPlainObject(payload) || typeof payload.label !== 'string' || !payload.label.trim() || typeof payload.target !== 'string' || !payload.target.trim()) {
      return { ok: false, status: 400, reason: 'invalid-request', message: 'label 和 target 不能为空' }
    }
    const label = payload.label.trim()
    const target = payload.target.trim()
    const machine = {
      id: `m:${label}`,
      label,
      target,
      session: payload.session ? String(payload.session).trim() : null,
      discovered: false,
      reachable: true,
      latencyMs: 18,
      fleetEnabled: payload.fleetEnabled === true,
      readOnly: payload.readOnly === true,
      status: payload.fleetEnabled === true ? 'connected' : 'offline',
      transport: payload.fleetEnabled === true ? 'ssh-tunnel' : null,
      paneCount: 0,
      activeCount: 0,
      lastError: null,
    }
    const idx = this._machines.findIndex((m) => m.label === label)
    if (idx >= 0) this._machines[idx] = machine
    else this._machines.push(machine)
    return { ok: true, machine: structuredClone(machine), machines: structuredClone(this._machines) }
  }

  async removeMachine(label) {
    const key = typeof label === 'string' ? label : label?.label
    const before = this._machines.length
    this._machines = this._machines.filter((m) => m.label !== key)
    if (this._machines.length === before) {
      return { ok: false, status: 404, reason: 'not-found', message: `未找到主机 ${String(key ?? '')}` }
    }
    return { ok: true, label: key, removed: true, machines: structuredClone(this._machines) }
  }

  async getSshConfig() {
    return {
      ok: true,
      hosts: [
        { label: 'dev-box', target: 'dev@dev-box.example', hostName: 'dev-box.example', user: 'dev', port: 22, alreadyManaged: this._machines.some((m) => m.label === 'dev-box') },
      ],
    }
  }

  async diagnoseMachine(label) {
    const key = typeof label === 'string' ? label : label?.label
    return {
      ok: true,
      label: key || 'demo',
      target: `${key || 'demo'}.example`,
      steps: [
        { name: 'ssh-reach', ok: true, status: 'pass', latencyMs: 14, detail: 'TCP 22 reachable (fixture)' },
        { name: 'ssh-auth', ok: true, status: 'pass', latencyMs: 22, detail: 'BatchMode auth verified (fixture)' },
        { name: 'herdr-probe', ok: true, status: 'pass', latencyMs: 18, detail: 'herdr 0.9.5 detected (fixture)' },
        { name: 'snapshot-read', ok: true, status: 'pass', latencyMs: 12, detail: 'session.snapshot OK (fixture)' },
      ],
    }
  }

  async getSshConnections() { return { ok: true, mux: { enabled: false, masters: [] }, hosts: [], cache: { size: 0, hits: 0, misses: 0, staleHits: 0, coalesced: 0, errors: 0, inflight: 0, byNs: {} }, pty: { sessions: 0, backend: 'fixture' } } }
  async resetSshConnection(label) { return { ok: true, label, closed: false } }
  async warmSshConnection(label) { return { ok: true, label, alive: false, reused: false } }
  async getSshConnections() { return { ok: true, mux: { enabled: false, masters: [] }, hosts: [], cache: { size: 0, hits: 0, misses: 0, staleHits: 0, coalesced: 0, errors: 0, inflight: 0, byNs: {} }, pty: { sessions: 0, backend: 'fixture' } } }
  async resetSshConnection(label) { return { ok: true, label, closed: false } }
  async warmSshConnection(label) { return { ok: true, label, alive: false, reused: false } }
  async ptyOpen(payload = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, error: 'policy-read-only', reason: 'policy-read-only', message: '只读策略下无法启动交互式 PTY 终端' }
    }
    const id = `pty-fixture-${this._seq++}`
    return {
      ok: true,
      id,
      sessionId: id,
      mode: payload.mode || 'shell',
      machine: payload.machine || null,
      cols: payload.cols || 100,
      rows: payload.rows || 30,
      title: payload.machine ? `ssh ${payload.machine}` : 'fixture shell',
    }
  }

  subscribePty(sessionId, onEvent, opts = {}) {
    let closed = false
    const timer = setTimeout(() => {
      if (closed) return
      opts?.onOpen?.()
      onEvent?.({
        type: 'snapshot',
        sessionId,
        data: '\u001b[36m[fixture PTY]\u001b[0m 演示模式交互终端已就绪。\r\n$ ',
        cols: 100,
        rows: 30,
        alive: true,
      })
    }, 0)
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }

  async ptyInput(sessionId, _data) {
    return { ok: true, sessionId }
  }

  async ptyResize(sessionId, { cols = 100, rows = 30 } = {}) {
    return { ok: true, sessionId, cols, rows }
  }

  async ptyClose(sessionId) {
    return { ok: true, sessionId, closed: true }
  }

  async getGitDiff(paneId, { base = 'working', ignoreWhitespace = false } = {}) {
    return {
      ok: true,
      paneId,
      isGit: true,
      branch: 'main',
      ahead: 0,
      behind: 0,
      clean: true,
      files: [],
      diff: '',
      truncated: false,
      base,
      ignoreWhitespace,
    }
  }

  async gitGraph(paneId, { limit = 40, branch = null } = {}) {
    const now = this._now?.() ?? BUILTIN_NOW
    const commits = [
      { hash: 'a'.repeat(40), shortHash: 'aaaaaaa', parents: ['b'.repeat(40)], refs: [{ type: 'head', name: 'HEAD' }, { type: 'branch', name: branch || 'main' }], subject: 'Refine staged diff workspace', author: 'Fleet Fixture', date: new Date(now - 18 * 60_000).toISOString(), lane: 0, colorIndex: 0, edges: [{ parent: 'b'.repeat(40), fromLane: 0, toLane: 0 }] },
      { hash: 'b'.repeat(40), shortHash: 'bbbbbbb', parents: ['c'.repeat(40), 'd'.repeat(40)], refs: [{ type: 'branch', name: 'feature/gitkraken' }], subject: 'Add branch-aware commit graph', author: 'Fleet Fixture', date: new Date(now - 52 * 60_000).toISOString(), lane: 0, colorIndex: 0, edges: [{ parent: 'c'.repeat(40), fromLane: 0, toLane: 0 }, { parent: 'd'.repeat(40), fromLane: 0, toLane: 1 }] },
      { hash: 'c'.repeat(40), shortHash: 'ccccccc', parents: [], refs: [], subject: 'Prepare source control panel', author: 'Fleet Fixture', date: new Date(now - 2 * 3600_000).toISOString(), lane: 0, colorIndex: 0, edges: [] },
      { hash: 'd'.repeat(40), shortHash: 'ddddddd', parents: [], refs: [{ type: 'tag', name: 'v11.0' }], subject: 'Baseline Fleet workspace', author: 'Fleet Fixture', date: new Date(now - 3 * 3600_000).toISOString(), lane: 1, colorIndex: 1, edges: [] },
    ]
    return { ok: true, paneId, head: commits[0].hash, branch: branch || 'main', commits: commits.slice(0, Math.max(1, Math.min(Number(limit) || 40, commits.length))) }
  }

  async gitCommit(paneId, hash) {
    const graph = await this.gitGraph(paneId)
    const commit = graph.commits.find((item) => item.hash === hash || item.shortHash === hash) || graph.commits[0]
    return { ok: true, paneId, ...commit, files: [{ path: 'src/fleet/diff-view.jsx', status: 'M' }], diff: 'diff --git a/src/fleet/diff-view.jsx b/src/fleet/diff-view.jsx\n@@ -1,2 +1,3 @@\n context\n+staged hunk\n' }
  }

  async gitBranches(paneId) { return { ok: true, paneId, branches: [{ name: 'main', current: true, upstream: 'origin/main', ahead: 0, behind: 0, lastCommitDate: new Date(BUILTIN_NOW).toISOString(), remote: false }, { name: 'feature/gitkraken', current: false, upstream: null, ahead: 2, behind: 0, lastCommitDate: new Date(BUILTIN_NOW - 3600_000).toISOString(), remote: false }] } }
  async gitStashes(paneId) { return { ok: true, paneId, stashes: [{ index: 0, ref: 'stash@{0}', branch: 'main', message: 'WIP: diff polish', date: new Date(BUILTIN_NOW - 25 * 60_000).toISOString() }] } }
  async gitWorkstationAction(paneId, payload = {}) {
    if (this._state.policy.write === 'read-only') return { ok: false, status: 403, reason: 'policy-denied', message: '只读策略下禁止执行 Git 写操作' }
    if (payload.action === 'stash-drop' && payload.confirm !== true) return { ok: false, status: 400, reason: 'confirm-required', message: 'stash-drop 需要 confirm: true' }
    return { ok: true, paneId, action: payload.action, branch: payload.branch || payload.name || null }
  }

  async getGitBlame(paneId, file) {
    return { ok: true, paneId, file, lines: [] }
  }

  async getGitContext(paneId, file, start = 1, end = 40) {
    const s = Number.isFinite(Number(start)) ? Math.max(1, Math.floor(Number(start))) : 1
    const e = Number.isFinite(Number(end)) ? Math.max(s, Math.floor(Number(end))) : s + 19
    return { ok: true, paneId, file, start: s, end: e, totalLines: e, lines: [] }
  }

  async getGitHistory(paneId, { file = null } = {}) {
    return { ok: true, paneId, file, commits: [] }
  }

  async gitAction(paneId, { action, file = null, confirm = false } = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '只读策略下禁止执行 Git 写操作' }
    }
    if (action === 'discard' && confirm !== true) {
      return { ok: false, status: 400, reason: 'confirm-required', message: 'discard 需要 confirm: true' }
    }
    return { ok: true, paneId, action, file }
  }

  async renamePane(paneId, title) {
    if (typeof title !== 'string') {
      return { ok: false, status: 400, reason: 'invalid-request', message: '标题不能为空' }
    }
    const clean = title.trim()
    if (!clean || [...clean].length > 80 || /[\u0000-\u001F\u007F-\u009F]/.test(clean)) {
      return { ok: false, status: 400, reason: 'invalid-request', message: '标题需为 1..80 字符的单行文本' }
    }
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '只读策略下禁止重命名会话' }
    }
    const pane = this._state.panes.find((p) => p.id === paneId)
    if (!pane) {
      return { ok: false, status: 404, reason: 'unknown-pane', message: `pane 不存在：${paneId}` }
    }
    if (pane.writable === false && pane.writableReason !== 'not-an-agent') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前面板只读，无法重命名' }
    }
    pane.sessionTitle = clean
    pane.title = clean
    pane.revision += 1
    this._state.now = this._now()
    this._state.revision += 1
    this._notify()
    return { ok: true, pane: paneId, title: clean, applied: true }
  }

  async getCiCd(paneId) {
    return {
      ok: true,
      paneId,
      provider: 'github',
      cliAvailable: true,
      authOk: true,
      repo: 'demo/dsh-fleet',
      branch: 'main',
      workflows: [{ file: '.github/workflows/ci.yml', name: 'CI', triggers: ['push', 'pull_request'], jobs: ['test'] }],
      pr: null,
      runs: [],
      error: null,
    }
  }

  async getCiCdLogs(paneId, runId) {
    return { ok: true, paneId, runId: String(runId), logs: '', truncated: false, error: null }
  }

  async rerunCiCd(paneId, runId, { confirm = false } = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '只读策略下禁止重跑 CI' }
    }
    if (confirm !== true) {
      return { ok: false, status: 400, reason: 'confirm-required', message: 'rerun 需要 confirm: true' }
    }
    return { ok: true, paneId, runId: String(runId), message: `Triggered rerun for run ${runId}` }
  }

  async getCiCdTools() {
    return {
      ok: true,
      checkedAt: this._now(),
      cached: false,
      tools: {
        git: { installed: true, authOk: true, version: 'git version 2.45.0 (fixture)' },
        gh: { installed: true, authOk: true, version: 'gh version 2.50.0 (fixture)' },
        glab: { installed: false, authOk: false, version: null },
      },
    }
  }

  subscribeTerminal(paneId, onFrame, opts = {}) {
    const source = opts?.source === 'recent_unwrapped' ? 'recent_unwrapped' : 'visible'
    let cancelled = false
    void this.getScreen(paneId).then((res) => {
      if (cancelled || !res?.ok) return
      opts?.onOpen?.()
      onFrame?.({ ...res, source, offsetFromBottom: 0 })
    })
    return () => { cancelled = true }
  }

  async terminalInput(paneId, payload = {}) {
    return { ok: true, pane: paneId, accepted: true, ...payload }
  }

  async terminalResize(paneId, { cols = 80, rows = 24 } = {}) {
    return { ok: true, pane: paneId, cols, rows }
  }

  async terminalScroll(paneId, body = {}) {
    const offset = typeof body?.offsetFromBottom === 'number' ? Math.max(0, body.offsetFromBottom) : 0
    return { ok: true, pane: paneId, offsetFromBottom: offset, maxOffsetFromBottom: 0, viewportRows: 32 }
  }

  async terminalLayout(paneId, body = {}) {
    return { ok: true, pane: paneId, action: body?.action ?? 'zoom-toggle' }
  }

  async getFrames(paneId, { after, before, limit } = {}) {
    if (after && before) {
      return { ok: false, status: 400, reason: 'invalid-request', message: 'before 与 after 不能同时指定' }
    }
    const pane = this._state.panes.find((p) => p.id === paneId)
    if (!pane) {
      return { ok: false, status: 404, reason: 'unknown-pane', message: `pane 不存在：${paneId}` }
    }
    const entry = this._frames[paneId]
    if (!entry) {
      return {
        ok: true,
        paneId,
        source: this._state.health.connected && !this._state.stale ? 'screen' : 'none',
        reason: 'no-transcript',
        agentKind: pane.agent?.kind ?? null,
        sessionId: null,
        frames: [],
        hasEarlier: false,
        partial: false,
        reset: false,
        unknownFrames: 0,
        cursor: { start: null, end: null },
      }
    }
    const cloned = structuredClone(entry)
    if (after && after === cloned.cursor?.end) {
      return { ...cloned, frames: [], hasEarlier: false, reset: false }
    }
    if (before && cloned.hasEarlier) {
      const earlierFrame = {
        kind: 'text',
        id: `earlier-${paneId}-${this._seq++}`,
        role: 'user',
        text: '（更早的历史记录已加载）先梳理一下现有模块边界。',
        at: Math.max(0, (cloned.frames.find((f) => typeof f.at === 'number')?.at ?? this._state.now) - 120_000),
      }
      return {
        ...cloned,
        frames: [earlierFrame],
        hasEarlier: false,
        cursor: { start: 'o:0', end: cloned.cursor?.start ?? null },
      }
    }
    if (typeof limit === 'number' && limit > 0 && cloned.frames.length > limit) {
      cloned.frames = cloned.frames.slice(-limit)
      cloned.hasEarlier = true
    }
    return cloned
  }

  async getScreen(paneId) {
    if (!this._state.health.connected || this._state.stale) {
      return { ok: false, status: 503, reason: 'herdr-offline', message: 'herdr 未连接，无法读取屏幕' }
    }
    const pane = this._state.panes.find((p) => p.id === paneId)
    if (!pane) {
      return { ok: false, status: 404, reason: 'unknown-pane', message: `pane 不存在：${paneId}` }
    }
    const screen = this._screens[paneId]
    if (!screen) {
      return {
        ok: true,
        paneId,
        revision: pane.revision,
        format: 'ansi',
        text: `\u001b[2m(${pane.title})\u001b[0m\n`,
        cols: 120,
        rows: 32,
        at: this._now(),
      }
    }
    const copy = structuredClone(screen)
    copy.revision = pane.revision
    return copy
  }

  /** Helper for tests & dev simulation: advance a pane's revision & screen text to trigger screen-changed. */
  bumpPaneRevision(paneId, screenText) {
    const pane = this._state.panes.find((p) => p.id === paneId)
    if (!pane) return null
    pane.revision += 1
    this._state.revision += 1
    if (this._screens[paneId]) {
      this._screens[paneId].revision = pane.revision
      if (typeof screenText === 'string') this._screens[paneId].text = screenText
      this._screens[paneId].at = this._now()
    }
    this._notify()
    return pane.revision
  }

  async act(request) {
    const shapeErr = validateActShape(request)
    if (shapeErr) return shapeErr

    const pane = this._state.panes.find((p) => p.id === request.pane)
    if (!pane) {
      return { ok: false, status: 404, reason: 'unknown-pane', message: `pane 不存在：${request.pane}` }
    }
    if (pane.agent === null) {
      return { ok: false, status: 409, reason: 'not-an-agent', message: '普通终端面板只读，不支持写操作' }
    }
    if (this._state.policy.write === 'read-only' || (!pane.writable && (pane.writableReason === 'policy-read-only' || pane.writableReason === 'policy-dsh-only'))) {
      return {
        ok: false,
        status: 403,
        reason: 'policy-denied',
        message: '当前写策略不允许操作该面板',
        detail: { policy: this._state.policy.write },
      }
    }
    if (!this._state.health.connected || this._state.stale) {
      return { ok: false, status: 503, reason: 'herdr-offline', message: 'herdr 未连接，无法执行写操作' }
    }

    if (request.verb === 'prompt' && pane.status === 'blocked') {
      return {
        ok: false,
        status: 409,
        reason: 'agent-blocked',
        message: 'Agent 正在等待审批或回答，请使用 answer 或 keys',
        detail: { status: pane.status },
      }
    }
    if (request.verb === 'answer' && pane.status !== 'blocked') {
      return {
        ok: false,
        status: 409,
        reason: 'not-blocked',
        message: 'Agent 当前未在等待回答，请改用 prompt',
        detail: { status: pane.status },
      }
    }
    if ((request.verb === 'answer' || request.verb === 'keys') && request.expectRevision !== pane.revision) {
      return {
        ok: false,
        status: 409,
        reason: 'screen-changed',
        message: '屏幕内容已变化，已拒绝发送按键/回答，请刷新屏幕后重试',
        detail: { revision: pane.revision },
      }
    }

    const nowMs = this._now()
    this._state.now = nowMs
    this._state.revision += 1

    const appendFrame = (frame) => {
      if (this._frames[pane.id] && this._frames[pane.id].source === 'transcript') {
        this._frames[pane.id].frames.push(frame)
        this._frames[pane.id].cursor.end = `o:${Date.now()}:${this._seq}`
      }
    }

    if (request.verb === 'prompt') {
      pane.revision += 1
      pane.status = 'working'
      pane.stalled = false
      pane.stateSince = nowMs
      pane.outputAt = nowMs
      pane.summary = request.text.slice(0, 240)
      pane.summarySource = 'transcript'
      appendFrame({ kind: 'text', id: `sim-${this._seq++}`, role: 'user', text: request.text, at: nowMs })
    } else if (request.verb === 'answer') {
      pane.revision += 1
      pane.status = 'working'
      pane.stalled = false
      pane.stateSince = nowMs
      pane.outputAt = nowMs
      pane.summary = `已回复：${request.text.slice(0, 120)}`
      pane.summarySource = 'screen'
      appendFrame({ kind: 'text', id: `sim-${this._seq++}`, role: 'user', text: request.text, at: nowMs })
      if (this._screens[pane.id]) {
        this._screens[pane.id].revision = pane.revision
        this._screens[pane.id].text += `\n\u001b[32m> ${request.text}\u001b[0m\n`
        this._screens[pane.id].at = nowMs
      }
    } else if (request.verb === 'keys') {
      pane.revision += 1
      const lastKey = request.keys[request.keys.length - 1]
      if (lastKey === 'ctrl+c' || lastKey === 'esc') {
        pane.status = 'idle'
        pane.stalled = false
        pane.stateSince = nowMs
      } else if (pane.status === 'blocked') {
        pane.status = 'working'
        pane.stalled = false
        pane.stateSince = nowMs
        pane.outputAt = nowMs
        pane.summary = `已发送按键：${request.keys.join(' ')}`
      }
      if (this._screens[pane.id]) {
        this._screens[pane.id].revision = pane.revision
        this._screens[pane.id].text += `\n\u001b[2m[keys: ${request.keys.join(' ')}]\u001b[0m\n`
        this._screens[pane.id].at = nowMs
      }
    } else if (request.verb === 'interrupt') {
      pane.revision += 1
      pane.status = 'idle'
      pane.stalled = false
      pane.stateSince = nowMs
      pane.summary = '已中断'
    } else if (request.verb === 'rename') {
      pane.revision += 1
      pane.agent.name = request.name
    } else if (request.verb === 'restart') {
      pane.revision += 1
      pane.status = request.thenPrompt ? 'working' : 'idle'
      pane.stalled = false
      pane.stateSince = nowMs
      pane.outputAt = nowMs
      pane.summary = request.thenPrompt ? request.thenPrompt.slice(0, 240) : '已重启'
    } else if (request.verb === 'close') {
      this._state.panes = this._state.panes.filter((p) => p.id !== pane.id)
      delete this._frames[pane.id]
      delete this._screens[pane.id]
      recomputeCountsAndWorkspaces(this._state)
      this._notify()
      return { ok: true, verb: 'close', pane: pane.id, revision: null }
    }

    recomputeCountsAndWorkspaces(this._state)
    this._notify()
    return { ok: true, verb: request.verb, pane: pane.id, revision: pane.revision }
  }

  _recomputeWritability() {
    const write = this._state.policy?.write ?? 'read-only'
    const connected = Boolean(this._state.health?.connected)
    const stale = Boolean(this._state.stale)
    const dshPanes = new Set([
      ...this._dshPanes,
      ...this._state.panes
        .filter((p) => typeof p.agent?.name === 'string' && p.agent.name.startsWith('dsh-'))
        .map((p) => p.id),
    ])
    for (const pane of this._state.panes) {
      const { writable, reason } = writability(
        { id: pane.id, isAgent: pane.agent !== null, agent: pane.agent },
        { policy: write, dshPanes, connected, stale },
      )
      pane.writable = writable
      pane.writableReason = reason
    }
  }

  async setPolicy(write) {
    if (typeof write !== 'string' || !POLICIES.includes(write)) {
      return {
        ok: false,
        status: 400,
        reason: 'invalid-request',
        message: '无效的写策略，仅支持 all / dsh-only / read-only',
      }
    }
    this._state.policy = { write }
    this._recomputeWritability()
    this._state.now = this._now()
    this._state.revision += 1
    this._notify()
    return { ok: true, policy: { write } }
  }

  async registerBot(bot) {
    if (!isPlainObject(bot) || typeof bot.id !== 'string' || bot.id.trim() === '') {
      return {
        ok: false,
        status: 400,
        reason: 'invalid-request',
        message: 'Bot id 必须是非空字符串',
      }
    }
    const trimmedId = bot.id.trim()
    const rawId = trimmedId.startsWith('bot:') ? trimmedId.slice(4).trim() : trimmedId
    if (!rawId) {
      return {
        ok: false,
        status: 400,
        reason: 'invalid-request',
        message: 'Bot id 必须是非空字符串',
      }
    }
    const paneId = `bot:${rawId}`.slice(0, 64)
    const nowMs = this._now()
    const kind = typeof bot.kind === 'string' && bot.kind.trim() ? bot.kind.trim() : 'bot'
    const rawName = typeof bot.name === 'string' ? bot.name.trim() : ''
    const agentName = AGENT_NAME_RE.test(rawName)
      ? rawName
      : (AGENT_NAME_RE.test(rawId) ? rawId : null)
    const display = typeof bot.display === 'string' && bot.display.trim()
      ? bot.display.trim()
      : (rawName || `${kind} · ${rawId}`)
    const title = typeof bot.title === 'string' && bot.title.trim()
      ? bot.title.trim()
      : (rawName || rawId)
    const summary = typeof bot.summary === 'string' ? bot.summary.trim().slice(0, 240) : ''
    const status = ['working', 'blocked', 'done', 'idle', 'unknown'].includes(bot.status)
      ? bot.status
      : 'idle'

    const pane = {
      id: paneId,
      workspaceId: 'bots',
      tabId: paneId,
      workspaceLabel: 'Agent Bots',
      tabLabel: kind,
      title,
      cwd: typeof bot.cwd === 'string' && bot.cwd.trim() ? bot.cwd.trim() : '~',
      focused: false,
      agent: {
        kind,
        name: agentName,
        display,
        session: null,
        interactiveReady: true,
      },
      status,
      stalled: false,
      completionSeq: 0,
      stateChangeSeq: 1,
      stateSince: nowMs,
      outputAt: nowMs,
      revision: 1,
      summary,
      summarySource: summary ? 'transcript' : 'none',
      writable: true,
      writableReason: null,
      checks: { ...NO_CHECKS, steps: [] },
    }

    const existingIdx = this._state.panes.findIndex((p) => p.id === paneId)
    if (existingIdx >= 0) {
      pane.revision = (this._state.panes[existingIdx].revision ?? 0) + 1
      this._state.panes[existingIdx] = pane
    } else {
      this._state.panes.push(pane)
    }

    if (!this._frames[paneId]) {
      this._frames[paneId] = {
        ok: true,
        paneId,
        source: 'transcript',
        reason: null,
        agentKind: kind,
        sessionId: paneId,
        frames: summary
          ? [{ kind: 'text', id: `bot-init-${this._seq++}`, role: 'assistant', text: summary, at: nowMs }]
          : [],
        hasEarlier: false,
        partial: false,
        reset: false,
        unknownFrames: 0,
        cursor: { start: 'o:0', end: `o:${this._seq}` },
      }
    }

    const botEntry = {
      id: paneId,
      rawId,
      online: true,
      stale: false,
      lastHeartbeatAt: nowMs,
      ttlMs: typeof bot.ttlMs === 'number' && bot.ttlMs > 0 ? bot.ttlMs : 60_000,
      hasCallback: Boolean(bot.callbackUrl || bot.webhookUrl),
      frameCount: this._frames[paneId].frames.length,
      description: typeof bot.description === 'string' ? bot.description.trim() : '',
      avatarTone: typeof bot.avatarTone === 'string' && bot.avatarTone.trim() ? bot.avatarTone.trim() : 'indigo',
      commands: Array.isArray(bot.commands) && bot.commands.length > 0
        ? bot.commands.map((c) => ({ name: String(c.name ?? ''), description: String(c.description ?? '') }))
        : [
            { name: '/ping', description: '检查 Bot 连通性与延迟' },
            { name: '/status', description: '查看 Bot 当前运行状态' },
            { name: '/help', description: '列出可用快捷指令' },
          ],
      boundTeamIds: Array.isArray(bot.boundTeamIds) ? [...new Set(bot.boundTeamIds.map((x) => String(x).trim()).filter(Boolean))] : [],
      pane: structuredClone(pane),
    }
    const existingBotIdx = this._bots.findIndex((b) => b.id === paneId)
    if (existingBotIdx >= 0) this._bots[existingBotIdx] = botEntry
    else this._bots.push(botEntry)
    if (!this._botFrames[paneId]) {
      this._botFrames[paneId] = structuredClone(this._frames[paneId].frames)
    }

    this._recomputeWritability()
    recomputeCountsAndWorkspaces(this._state)
    this._state.now = nowMs
    this._state.revision += 1
    this._notify()
    return { ok: true, pane: structuredClone(pane) }
  }

  _findFixtureBot(botId) {
    const clean = typeof botId === 'string' ? botId.trim() : ''
    if (!clean) return null
    const namespaced = clean.startsWith('bot:') ? clean : `bot:${clean}`
    return (this._bots || []).find((b) => b.id === clean || b.id === namespaced || b.rawId === clean) ?? null
  }

  async listBots() {
    return {
      ok: true,
      bots: structuredClone(this._bots || []),
    }
  }

  async updateBot(botId, patch = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法更新 Bot 配置' }
    }
    const bot = this._findFixtureBot(botId)
    if (!bot) return { ok: false, status: 404, reason: 'unknown-pane', message: '未找到指定 Bot' }
    if (isPlainObject(patch)) {
      if (typeof patch.description === 'string') bot.description = patch.description.trim()
      if (typeof patch.avatarTone === 'string' && patch.avatarTone.trim()) bot.avatarTone = patch.avatarTone.trim()
      if (Array.isArray(patch.commands)) bot.commands = patch.commands.map((c) => ({ name: String(c.name ?? ''), description: String(c.description ?? '') }))
      if (Array.isArray(patch.boundTeamIds)) bot.boundTeamIds = [...new Set(patch.boundTeamIds.map((x) => String(x).trim()).filter(Boolean))]
      if (typeof patch.summary === 'string') bot.pane.summary = patch.summary
      if (typeof patch.status === 'string') bot.pane.status = patch.status
    }
    bot.lastHeartbeatAt = this._now()
    bot.pane.revision = (bot.pane.revision ?? 1) + 1
    return { ok: true, bot: structuredClone(bot), pane: structuredClone(bot.pane) }
  }

  async rotateBotToken(botId) {
    const bot = this._findFixtureBot(botId)
    if (!bot) return { ok: false, status: 404, reason: 'unknown-pane', message: '未找到指定 Bot' }
    return { ok: true, id: bot.id, token: `fixture-token-${this._seq++}` }
  }

  async getBotFrames(botId, { limit = 80 } = {}) {
    const bot = this._findFixtureBot(botId)
    if (!bot) return { ok: false, status: 404, reason: 'unknown-pane', message: '未找到指定 Bot' }
    const all = this._botFrames[bot.id] ?? []
    const clamped = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 80
    const slice = all.slice(-clamped)
    return {
      ok: true,
      id: bot.id,
      paneId: bot.id,
      source: slice.length > 0 ? 'transcript' : 'none',
      reason: slice.length > 0 ? null : 'not-yet',
      agentKind: bot.pane?.agent?.kind ?? 'bot',
      sessionId: `${bot.id}-session`,
      frames: structuredClone(slice),
      hasEarlier: all.length > slice.length,
      partial: false,
      reset: false,
      unknownFrames: 0,
      cursor: slice.length > 0 ? { start: 'seq:1', end: `seq:${slice.length}` } : { start: null, end: null },
    }
  }

  async sendBotMessage(botId, payload = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法向外部 Bot 发送消息' }
    }
    const bot = this._findFixtureBot(botId)
    if (!bot) return { ok: false, status: 404, reason: 'unknown-pane', message: '未找到指定 Bot' }
    const text = typeof payload?.text === 'string' && payload.text.trim()
      ? payload.text.trim()
      : (typeof payload?.command === 'string' ? payload.command.trim() : '')
    if (!text) return { ok: false, status: 400, reason: 'invalid-request', message: '消息内容不能为空' }
    const nowMs = this._now()
    const frame = {
      kind: 'text',
      id: `bot-msg-${this._seq++}`,
      role: 'user',
      text,
      at: nowMs,
      ...(Array.isArray(payload.attachments) && payload.attachments.length > 0 ? { attachments: structuredClone(payload.attachments) } : {}),
      ...(isPlainObject(payload.replyTo) ? { replyTo: structuredClone(payload.replyTo) } : {}),
    }
    if (!this._botFrames[bot.id]) this._botFrames[bot.id] = []
    this._botFrames[bot.id].push(frame)
    bot.frameCount = this._botFrames[bot.id].length
    bot.lastHeartbeatAt = nowMs
    bot.pane.revision = (bot.pane.revision ?? 1) + 1
    return {
      ok: true,
      id: bot.id,
      sender: typeof payload.sender === 'string' && payload.sender.trim() ? payload.sender.trim() : 'user',
      frame: structuredClone(frame),
      dispatched: Boolean(bot.hasCallback),
      revision: bot.pane.revision,
    }
  }

  async triggerBotCardAction(botId, payload = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法触发卡片动作' }
    }
    const bot = this._findFixtureBot(botId)
    if (!bot) return { ok: false, status: 404, reason: 'unknown-pane', message: '未找到指定 Bot' }
    const frameId = typeof payload?.frameId === 'string' ? payload.frameId.trim() : ''
    const actionId = typeof payload?.actionId === 'string' ? payload.actionId.trim() : ''
    if (!frameId || !actionId) {
      return { ok: false, status: 400, reason: 'invalid-request', message: 'frameId 与 actionId 不能为空' }
    }
    const list = this._botFrames[bot.id] ?? []
    const card = list.find((f) => f.kind === 'card' && f.id === frameId)
    if (!card) return { ok: false, status: 400, reason: 'invalid-request', message: '未找到目标卡片帧' }
    const matchedAction = (card.actions ?? []).find((a) => a.id === actionId)
    const nowMs = this._now()
    card.resolvedAction = {
      actionId,
      label: (typeof payload.label === 'string' && payload.label.trim()) ? payload.label.trim() : (matchedAction?.label ?? actionId),
      actor: (typeof payload.actor === 'string' && payload.actor.trim()) ? payload.actor.trim() : 'user',
      at: nowMs,
    }
    bot.pane.revision = (bot.pane.revision ?? 1) + 1
    return {
      ok: true,
      id: bot.id,
      frame: structuredClone(card),
      dispatched: Boolean(bot.hasCallback),
      revision: bot.pane.revision,
    }
  }

  async spawn(spec) {
    if (!isPlainObject(spec)) {
      return { ok: false, status: 400, reason: 'invalid-request', message: '请求体必须是对象' }
    }
    if (typeof spec.kind !== 'string' || !SPAWN_KIND_SET.has(spec.kind)) {
      return {
        ok: false,
        status: 400,
        reason: 'invalid-request',
        message: `不支持的 Agent 类型：${String(spec.kind)}`,
      }
    }
    if (typeof spec.cwd !== 'string' || spec.cwd.trim() === '') {
      return {
        ok: false,
        status: 400,
        reason: 'invalid-request',
        message: '工作目录 cwd 必须是非空字符串',
      }
    }
    const rawName = typeof spec.name === 'string' ? spec.name.trim() : ''
    if (rawName && !AGENT_NAME_RE.test(rawName)) {
      return {
        ok: false,
        status: 400,
        reason: 'invalid-request',
        message: 'name 必须匹配 ^[a-z][a-z0-9_-]{0,31}$',
      }
    }
    if (spec.prompt !== undefined && spec.prompt !== null && (typeof spec.prompt !== 'string' || spec.prompt.length > 20000)) {
      return {
        ok: false,
        status: 400,
        reason: 'invalid-request',
        message: 'prompt 必须是长度不超过 20000 的字符串',
      }
    }
    if (this._state.policy.write === 'read-only') {
      return {
        ok: false,
        status: 403,
        reason: 'policy-denied',
        message: '当前写策略为只读锁定，无法派发新 Agent',
        detail: { policy: this._state.policy.write },
      }
    }
    if (!this._state.health.connected || this._state.stale) {
      return {
        ok: false,
        status: 503,
        reason: 'herdr-offline',
        message: 'herdr 未连接，无法派发新 Agent',
      }
    }

    const targetMachine = typeof spec.machine === 'string' && spec.machine.trim() && spec.machine.trim() !== 'local'
      ? spec.machine.trim()
      : null
    if (targetMachine) {
      const remote = this._machines.find((m) => m.label === targetMachine)
      if (remote?.readOnly) {
        return {
          ok: false,
          status: 403,
          error: 'machine-read-only',
          reason: 'policy-denied',
          message: `远程主机 ${targetMachine} 已开启只读保护`,
        }
      }
    }

    const nowMs = this._now()
    const seq = this._seq++
    const agentName = rawName || `dsh-${spec.kind}-${seq}`
    const baseCwd = spec.cwd.trim().replace(/\/+$/, '') || '/'
    const useWorktree = !targetMachine && spec.worktree === true
    const effectiveCwd = useWorktree
      ? `${baseCwd === '/' ? '' : baseCwd}/.worktrees/${agentName}`
      : baseCwd
    const worktreeBranch = useWorktree ? `fleet/${agentName}` : null
    const promptText = typeof spec.prompt === 'string' ? spec.prompt.trim() : ''

    const firstWs = this._state.workspaces[0]
    const workspaceId = targetMachine ? `m:${targetMachine}:w1` : (firstWs?.id ?? 'w1')
    const workspaceLabel = firstWs?.label ?? 'dsh-fleet'
    const paneId = targetMachine ? `m:${targetMachine}:spawn-${seq}` : `${workspaceId}:spawn-${seq}`

    const pane = {
      id: paneId,
      workspaceId,
      tabId: `${workspaceId}:t1`,
      workspaceLabel,
      tabLabel: useWorktree ? `wt:${agentName}` : 'main',
      title: promptText ? promptText.slice(0, 60) : `${spec.kind} · ${agentName}`,
      cwd: effectiveCwd,
      focused: false,
      agent: {
        kind: spec.kind,
        name: agentName,
        display: `${spec.kind} · ${agentName}`,
        session: null,
        interactiveReady: true,
      },
      status: 'working',
      stalled: false,
      completionSeq: 0,
      stateChangeSeq: 1,
      stateSince: nowMs,
      outputAt: nowMs,
      revision: 1,
      summary: promptText
        ? promptText.slice(0, 240)
        : (useWorktree ? `已在 Git Worktree 启动 (${effectiveCwd})` : `已启动 ${spec.kind} Agent`),
      summarySource: 'transcript',
      writable: true,
      writableReason: null,
      checks: { ...NO_CHECKS, steps: [] },
      ...(targetMachine ? { machine: targetMachine, isRemote: true } : {}),
    }

    this._dshPanes.add(paneId)
    this._state.panes.push(pane)

    const initFrames = [
      { kind: 'session', id: `spawn-s-${seq}`, sessionId: `spawn-${seq}`, cwd: effectiveCwd },
    ]
    if (promptText) {
      initFrames.push({
        kind: 'text',
        id: `spawn-u-${seq}`,
        role: 'user',
        text: promptText,
        at: nowMs,
      })
    }
    this._frames[paneId] = {
      ok: true,
      paneId,
      source: 'transcript',
      reason: null,
      agentKind: spec.kind,
      sessionId: `spawn-${seq}`,
      frames: initFrames,
      hasEarlier: false,
      partial: false,
      reset: false,
      unknownFrames: 0,
      cursor: { start: 'o:0', end: `o:${seq}` },
    }

    this._recomputeWritability()
    recomputeCountsAndWorkspaces(this._state)
    this._state.now = nowMs
    this._state.revision += 1
    this._notify()
    return {
      ok: true,
      pane: structuredClone(pane),
      kind: spec.kind,
      name: agentName,
      cwd: effectiveCwd,
      worktree: worktreeBranch,
      ...(targetMachine ? { machine: targetMachine } : {}),
    }
  }

  async spawnAgent(spec) {
    return await this.spawn(spec)
  }

  _fixtureFiles() {
    if (this._demoFiles) return this._demoFiles
    const sampleSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="140" viewBox="0 0 320 140"><rect width="320" height="140" rx="14" fill="#16171a"/><rect x="18" y="24" width="90" height="92" rx="10" fill="#3964fe" fill-opacity="0.18" stroke="#3964fe"/><text x="63" y="74" text-anchor="middle" fill="#e6edf3" font-family="sans-serif" font-size="13">Chat / TUI</text><path d="M114 70h42" stroke="#30d158" stroke-width="2"/><polygon points="154,65 164,70 154,75" fill="#30d158"/><rect x="170" y="24" width="132" height="92" rx="10" fill="#30d158" fill-opacity="0.14" stroke="#30d158"/><text x="236" y="68" text-anchor="middle" fill="#e6edf3" font-family="sans-serif" font-size="13">Smart Preview</text><text x="236" y="88" text-anchor="middle" fill="#8e8e93" font-family="monospace" font-size="10">Code · MD · Assets</text></svg>'
    this._demoFiles = {
      'src/fleet/stage.jsx': {
        kind: 'code',
        mime: 'text/plain; charset=utf-8',
        gitStatus: 'M',
        content: [
          '/**',
          ' * Center Stage of the Fleet Control Room (V8).',
          ' */',
          'import { useCallback, useState } from \'react\'',
          '',
          'export function Stage({ pane, onOpenFile }) {',
          '  const [activeTab, setActiveTab] = useState(\'transcript\')',
          '  const handleSmartOpen = useCallback((target) => {',
          '    onOpenFile?.(target)',
          '  }, [onOpenFile])',
          '  return <main className="dsh-fleet-stage" data-pane={pane?.id} />',
          '}',
        ].join('\n'),
      },
      'docs/plan.md': {
        kind: 'markdown',
        mime: 'text/markdown; charset=utf-8',
        gitStatus: null,
        content: [
          '# dsh-fleet V8 文件与资产预览',
          '',
          '- 点击 `src/fleet/stage.jsx:8` 可直接高亮定位源码行。',
          '- 点击 `docs/architecture.svg` 可在画布中缩放预览架构图。',
          '- 点击 `docs/mockup.html` 可在安全沙盒中实时预览原型页面。',
          '',
          '> [!TIP]',
          '> 在 TUI 终端中单击或 `⌘+Click` 路径即可在右侧分屏打开对应文件。',
        ].join('\n'),
      },
      'docs/mockup.html': {
        kind: 'html',
        mime: 'text/html; charset=utf-8',
        gitStatus: 'A',
        content: '<!doctype html><html><body style="margin:0;padding:20px;font-family:system-ui;background:#0f172a;color:#f8fafc"><h2 style="margin-top:0">DSH Fleet Sandboxed Prototype</h2><p style="color:#94a3b8">此原型安全运行在无 allow-same-origin 的 iframe 沙盒中。</p><button onclick="this.textContent=\'已交互 ✓\'" style="padding:8px 14px;border-radius:8px;border:none;background:#3964fe;color:#fff;cursor:pointer">测试交互</button></body></html>',
      },
      'docs/architecture.svg': {
        kind: 'svg',
        mime: 'image/svg+xml',
        gitStatus: null,
        content: sampleSvg,
        rawUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sampleSvg)}`,
      },
      'fixtures/metrics.csv': {
        kind: 'csv',
        mime: 'text/csv; charset=utf-8',
        gitStatus: null,
        content: 'agent,turns,tokens,cache_hit,status\ndsh-reviewer,12,48200,84%,blocked\ndsh-tester,8,31400,79%,done\ndsh-frontend,19,92100,91%,working',
      },
      'package.json': {
        kind: 'json',
        mime: 'application/json; charset=utf-8',
        gitStatus: null,
        content: JSON.stringify({ name: 'dsh-fleet', version: '0.1.0', type: 'module', scripts: { test: 'node --test "test/**/*.test.mjs"' } }, null, 2),
      },
    }
    return this._demoFiles
  }

  async resolveFile(paneId, target) {
    const raw = String(target ?? '').trim().replace(/^file:\/\//i, '').replace(/^\.\//, '')
    let line = null
    let endLine = null
    let clean = raw
    const lm = clean.match(/(?::(\d+)(?:-(\d+))?|#L(\d+)(?:-L?(\d+))?)$/i)
    if (lm) {
      line = Number.parseInt(lm[1] || lm[3], 10)
      if (lm[2] || lm[4]) endLine = Number.parseInt(lm[2] || lm[4], 10)
      clean = clean.slice(0, lm.index)
    }
    clean = clean.replace(/^(?:…|\.\.\.)\//, '')
    const files = this._fixtureFiles()
    const keys = Object.keys(files)
    const matchedKey = files[clean]
      ? clean
      : keys.find((k) => k.endsWith(`/${clean}`) || k.split('/').pop() === clean)
    if (!matchedKey) {
      return { ok: false, status: 404, error: 'file-not-found', message: `Fixture 中未找到：${clean}` }
    }
    const entry = files[matchedKey]
    return {
      ok: true,
      paneId,
      resolved: {
        path: `~/demo/work/dsh-fleet/${matchedKey}`,
        relPath: matchedKey,
        name: matchedKey.split('/').pop(),
        scope: 'workspace',
        kind: entry.kind,
        mime: entry.mime,
        size: entry.content.length,
        mtimeMs: this._now() - 60_000,
        isDir: false,
        isRemote: false,
        existsOnDisk: true,
        gitStatus: entry.gitStatus,
        gitFallback: null,
        line,
        endLine,
        col: null,
      },
      alternatives: [],
    }
  }

  async getFilePreview(paneId, filePath) {
    const clean = String(filePath ?? '').replace(/^~\/demo\/work\/dsh-fleet\//, '').replace(/^\.\//, '')
    const files = this._fixtureFiles()
    const entry = files[clean]
    if (!entry) {
      return { ok: false, status: 404, error: 'file-not-found', message: `Fixture 中未找到：${clean}` }
    }
    const lines = entry.content.split('\n')
    return {
      ok: true,
      paneId,
      meta: {
        path: `~/demo/work/dsh-fleet/${clean}`,
        relPath: clean,
        name: clean.split('/').pop(),
        ext: clean.includes('.') ? clean.split('.').pop() : '',
        kind: entry.kind,
        mime: entry.mime,
        size: entry.content.length,
        mtimeMs: this._now() - 60_000,
        totalLines: lines.length,
        start: 1,
        end: lines.length,
        truncated: false,
        scope: 'workspace',
        gitStatus: entry.gitStatus,
        sensitive: false,
        redacted: false,
        isRemote: false,
      },
      content: entry.content,
    }
  }

  getFileRawUrl(_paneId, filePath) {
    const clean = String(filePath ?? '').replace(/^~\/demo\/work\/dsh-fleet\//, '').replace(/^\.\//, '')
    const files = this._fixtureFiles()
    return files[clean]?.rawUrl || ''
  }

  async getFileTree(_paneId, { dir = '' } = {}) {
    const cleanDir = String(dir || '').replace(/^\/+|\/+$/g, '')
    const files = this._fixtureFiles()
    const prefix = cleanDir ? `${cleanDir}/` : ''
    const seenDirs = new Set()
    const entries = []
    for (const [rel, meta] of Object.entries(files)) {
      if (prefix && !rel.startsWith(prefix)) continue
      const rest = prefix ? rel.slice(prefix.length) : rel
      const slash = rest.indexOf('/')
      if (slash !== -1) {
        const sub = rest.slice(0, slash)
        if (!seenDirs.has(sub)) {
          seenDirs.add(sub)
          entries.push({
            name: sub,
            path: `~/demo/work/dsh-fleet/${prefix}${sub}`,
            relPath: `${prefix}${sub}`,
            isDir: true,
            kind: 'directory',
            size: 0,
            mtimeMs: this._now() - 60_000,
            gitStatus: null,
          })
        }
      } else {
        entries.push({
          name: rest,
          path: `~/demo/work/dsh-fleet/${rel}`,
          relPath: rel,
          isDir: false,
          kind: meta.kind,
          size: meta.content.length,
          mtimeMs: this._now() - 60_000,
          gitStatus: meta.gitStatus,
        })
      }
    }
    entries.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)))
    return { ok: true, dir: cleanDir, absDir: `~/demo/work/dsh-fleet/${cleanDir}`, entries }
  }

  _buildTeamsSnapshot(source = null) {
    const nowMs = this._now()
    const list = (this._teams || []).filter((t) => !source || t.source === source)
    for (const team of list) fixtureHydrateTeam(team, nowMs)
    const writeScopeConflicts = list.flatMap((t) => t.writeScopeConflicts ?? [])
    const bySource = { 'dsh-native': 0, swarm: 0, 'fleet-managed': 0 }
    let activeTeams = 0
    let pausedTeams = 0
    let totalMembers = 0
    let activeMembers = 0
    let totalTasks = 0
    let pendingTasks = 0
    let readyTasks = 0
    let inProgressTasks = 0
    let completedTasks = 0
    for (const t of list) {
      if (t.source in bySource) bySource[t.source] += 1
      if (t.status === 'paused' || t.status === 'disabled') pausedTeams += 1
      else activeTeams += 1
      totalMembers += (t.members || []).length
      activeMembers += (t.members || []).filter((m) => m.status === 'working' || m.status === 'blocked').length
      for (const task of t.tasks || []) {
        totalTasks += 1
        if (task.status === 'pending') pendingTasks += 1
        else if (task.status === 'ready') readyTasks += 1
        else if (task.status === 'in_progress') inProgressTasks += 1
        else if (task.status === 'completed') completedTasks += 1
      }
    }
    return {
      ok: true,
      teams: structuredClone(list),
      blueprints: structuredClone(FIXTURE_TEAM_BLUEPRINTS),
      writeScopeConflicts: structuredClone(writeScopeConflicts),
      summary: {
        totalTeams: list.length,
        activeTeams,
        pausedTeams,
        totalMembers,
        activeMembers,
        totalTasks,
        pendingTasks,
        readyTasks,
        inProgressTasks,
        completedTasks,
        conflictCount: writeScopeConflicts.length,
        bySource,
      },
      updatedAt: nowMs,
    }
  }

  async getTeams(options = {}) {
    const source = isPlainObject(options) && typeof options.source === 'string' && options.source.trim()
      ? options.source.trim()
      : null
    return this._buildTeamsSnapshot(source)
  }

  async createTeam(spec = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法创建编队' }
    }
    if (!isPlainObject(spec)) {
      return { ok: false, status: 400, reason: 'invalid-request', message: '请求体必须是对象' }
    }
    const bpId = typeof spec.blueprintId === 'string' && spec.blueprintId.trim() ? spec.blueprintId.trim() : null
    const bp = bpId ? FIXTURE_TEAM_BLUEPRINTS.find((b) => b.id === bpId) ?? null : null
    if (bpId && !bp) {
      return { ok: false, status: 400, reason: 'unknown-blueprint', message: `未知编队蓝图：${bpId}` }
    }
    const name = (typeof spec.name === 'string' && spec.name.trim()) ? spec.name.trim() : (bp?.name ?? null)
    if (!name) {
      return { ok: false, status: 400, reason: 'invalid-request', message: '编队名称或蓝图 blueprintId 不能为空' }
    }
    const nowMs = this._now()
    const id = typeof spec.id === 'string' && spec.id.trim() ? spec.id.trim() : `team-fixture-${this._seq++}`
    const cwd = typeof spec.cwd === 'string' && spec.cwd.trim() ? spec.cwd.trim() : '~/demo/work/dsh-fleet'
    const rawMembers = Array.isArray(spec.members) && spec.members.length > 0
      ? spec.members
      : (bp ? bp.members : [{ name: 'lead', role: 'lead', runtime: 'dsh-native', engineKind: 'dsh' }])
    const members = rawMembers.map((m, idx) => ({
      id: m.id ?? `${id}:${m.name ?? `m-${idx + 1}`}`,
      paneId: m.paneId ?? null,
      sessionId: m.sessionId ?? null,
      name: m.name ?? m.label ?? `member-${idx + 1}`,
      role: m.role === 'lead' || idx === 0 ? 'lead' : 'teammate',
      runtime: m.runtime ?? 'herdr',
      engineKind: m.engineKind ?? m.runtime ?? 'herdr',
      status: m.status ?? 'idle',
      currentTaskId: null,
      cwd: m.cwd ?? cwd,
      branch: m.branch ?? (spec.worktree ? `team/${id}` : null),
      contextPercent: typeof m.contextPercent === 'number' ? m.contextPercent : null,
      costUsd: typeof m.costUsd === 'number' ? m.costUsd : null,
    }))
    const team = {
      id,
      source: 'fleet-managed',
      name,
      description: typeof spec.description === 'string' && spec.description ? spec.description : (bp?.description ?? ''),
      blueprintId: bp?.id ?? null,
      status: 'active',
      enabled: true,
      cwd,
      worktree: spec.worktree === true,
      writeScopes: Array.isArray(spec.writeScopes) ? [...spec.writeScopes] : [],
      members,
      tasks: [],
      messages: [],
      writeScopeConflicts: [],
      createdAt: nowMs,
      updatedAt: nowMs,
    }
    fixtureHydrateTeam(team, nowMs)
    this._teams.push(team)
    return { ok: true, team: structuredClone(team) }
  }

  async createTeamTask(teamId, task = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法创建编队任务' }
    }
    const team = this._teams.find((t) => t.id === teamId)
    if (!team) return { ok: false, status: 404, reason: 'unknown-team', message: `未找到编队：${teamId}` }
    const subject = typeof task?.subject === 'string' ? task.subject.trim() : ''
    if (!subject) return { ok: false, status: 400, reason: 'invalid-request', message: '任务标题 subject 不能为空' }
    const nowMs = this._now()
    const blockedBy = Array.isArray(task.blockedBy) ? [...new Set(task.blockedBy.map((s) => String(s).trim()).filter(Boolean))] : []
    const writeScopes = Array.isArray(task.writeScopes) ? [...new Set(task.writeScopes.map((s) => String(s).trim()).filter(Boolean))] : []
    const status = FIXTURE_TASK_STATUSES.has(task.status) ? task.status : (blockedBy.length > 0 ? 'pending' : 'ready')
    const created = {
      id: typeof task.id === 'string' && task.id.trim() ? task.id.trim() : `task-fixture-${this._seq++}`,
      teamId: team.id,
      subject,
      description: typeof task.description === 'string' ? task.description : '',
      status,
      ownerId: typeof (task.ownerId ?? task.owner) === 'string' && (task.ownerId ?? task.owner).trim() ? (task.ownerId ?? task.owner).trim() : null,
      blockedBy,
      writeScopes,
      revision: 1,
      warnings: [],
      createdAt: nowMs,
      updatedAt: nowMs,
    }
    team.tasks.push(created)
    const { conflicts, unlocked } = fixtureHydrateTeam(team, nowMs)
    team.updatedAt = nowMs
    return { ok: true, teamId: team.id, task: structuredClone(created), unlockedTaskIds: unlocked, writeScopeConflicts: structuredClone(conflicts) }
  }

  async updateTeamTask(teamId, taskId, patch = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法更新编队任务' }
    }
    const team = this._teams.find((t) => t.id === teamId)
    if (!team) return { ok: false, status: 404, reason: 'unknown-team', message: `未找到编队：${teamId}` }
    const task = team.tasks.find((t) => t.id === taskId)
    if (!task) return { ok: false, status: 404, reason: 'unknown-task', message: `未找到任务：${taskId}` }
    const nowMs = this._now()
    if (patch.subject !== undefined) {
      const clean = typeof patch.subject === 'string' ? patch.subject.trim() : ''
      if (!clean) return { ok: false, status: 400, reason: 'invalid-request', message: '任务标题 subject 不能为空' }
      task.subject = clean
    }
    if (patch.description !== undefined) task.description = typeof patch.description === 'string' ? patch.description : ''
    if (patch.status !== undefined) {
      const next = String(patch.status).trim().toLowerCase()
      if (!FIXTURE_TASK_STATUSES.has(next)) return { ok: false, status: 400, reason: 'invalid-request', message: `不支持的任务状态：${patch.status}` }
      task.status = next
    }
    if ('ownerId' in patch || 'owner' in patch) {
      const raw = patch.ownerId ?? patch.owner
      task.ownerId = typeof raw === 'string' && raw.trim() ? raw.trim() : null
    }
    if (patch.blockedBy !== undefined) {
      task.blockedBy = Array.isArray(patch.blockedBy) ? [...new Set(patch.blockedBy.map((s) => String(s).trim()).filter((id) => id && id !== taskId))] : []
    }
    if (patch.writeScopes !== undefined) {
      task.writeScopes = Array.isArray(patch.writeScopes) ? [...new Set(patch.writeScopes.map((s) => String(s).trim()).filter(Boolean))] : []
    }
    task.revision = (task.revision || 1) + 1
    task.updatedAt = nowMs
    const { conflicts, unlocked } = fixtureHydrateTeam(team, nowMs)
    team.updatedAt = nowMs
    return { ok: true, teamId: team.id, task: structuredClone(task), unlockedTaskIds: unlocked, writeScopeConflicts: structuredClone(conflicts) }
  }

  async sendTeamMessage(teamId, payload = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法发送编队消息' }
    }
    const team = this._teams.find((t) => t.id === teamId)
    if (!team) return { ok: false, status: 404, reason: 'unknown-team', message: `未找到编队：${teamId}` }
    const text = typeof payload?.text === 'string' ? payload.text.trim() : ''
    if (!text) return { ok: false, status: 400, reason: 'invalid-request', message: '消息内容 text 不能为空' }

    const mentions = Array.isArray(payload.mentions) ? structuredClone(payload.mentions) : []
    const attachments = Array.isArray(payload.attachments) ? structuredClone(payload.attachments) : []
    const replyTo = isPlainObject(payload.replyTo) ? structuredClone(payload.replyTo) : null
    const threadParentId = typeof payload.threadParentId === 'string' && payload.threadParentId.trim() ? payload.threadParentId.trim() : null
    const pinned = payload.pinned === true
    const sender = typeof payload.sender === 'string' && payload.sender.trim() ? payload.sender.trim() : 'user'

    const hasAll = mentions.some((m) => m?.kind === 'all')
    const memberMentions = mentions.filter((m) => m?.kind === 'member')
    const botMentions = mentions.filter((m) => m?.kind === 'bot')
    const explicitTarget = typeof payload.targetId === 'string' && payload.targetId.trim() ? payload.targetId.trim() : null

    let targets = []
    let targetId = explicitTarget ?? 'all'
    let broadcast = false
    if (hasAll) {
      targets = team.members
      targetId = 'all'
      broadcast = true
    } else if (memberMentions.length > 0) {
      const seen = new Set()
      for (const m of memberMentions) {
        const hit = team.members.find((x) => x.id === m.id || x.paneId === m.id || x.sessionId === m.id || x.name === m.id)
        if (hit && !seen.has(hit.id)) { seen.add(hit.id); targets.push(hit) }
      }
      if (targets.length === 0 && botMentions.length === 0) {
        return { ok: false, status: 404, reason: 'unknown-member', message: '未找到被提及的目标成员' }
      }
      targetId = targets.length === 1 ? targets[0].id : (explicitTarget ?? targets[0]?.id ?? 'multi')
    } else if (botMentions.length > 0 && !explicitTarget) {
      targets = []
      targetId = botMentions[0].id
    } else {
      targetId = explicitTarget ?? 'all'
      targets = targetId === 'all'
        ? team.members
        : team.members.filter((m) => m.id === targetId || m.paneId === targetId || m.sessionId === targetId || m.name === targetId)
      if (targetId !== 'all' && targets.length === 0) {
        return { ok: false, status: 404, reason: 'unknown-member', message: `未找到目标成员：${targetId}` }
      }
      broadcast = targetId === 'all'
    }

    const nowMs = this._now()
    const deliveries = targets.map((m) => ({
      memberId: m.id,
      paneId: m.paneId,
      sessionId: m.sessionId,
      runtime: m.runtime,
      dispatched: Boolean(m.paneId || m.sessionId),
      method: m.paneId ? 'fixture-act' : 'inbox',
    }))
    for (const bm of botMentions) {
      const bot = this._findFixtureBot(bm.id)
      if (bot) {
        await this.sendBotMessage(bot.id, { text, attachments, replyTo, sender })
      }
      deliveries.push({
        kind: 'bot',
        botId: bm.id,
        memberId: bm.id.startsWith('bot:') ? bm.id : `bot:${bm.id}`,
        paneId: bm.id.startsWith('bot:') ? bm.id : `bot:${bm.id}`,
        runtime: 'external-bot',
        dispatched: Boolean(bot),
        method: bot ? 'bot-message' : 'bot-unavailable',
      })
    }

    const message = {
      id: `msg-fixture-${this._seq++}`,
      teamId: team.id,
      sender,
      targetId,
      targetIds: [...targets.map((m) => m.id), ...botMentions.map((b) => b.id)],
      broadcast,
      text,
      at: nowMs,
      mentions,
      replyTo,
      threadParentId,
      attachments,
      linkedTaskId: null,
      pinned,
      acks: [],
      deliveries,
    }
    team.messages.push(message)
    if (team.messages.length > 100) team.messages.splice(0, team.messages.length - 100)
    team.updatedAt = nowMs
    return { ok: true, teamId: team.id, message: structuredClone(message), deliveries }
  }

  async updateTeamMessage(teamId, msgId, payload = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法更新编队消息' }
    }
    const team = this._teams.find((t) => t.id === teamId)
    if (!team) return { ok: false, status: 404, reason: 'unknown-team', message: `未找到编队：${teamId}` }
    const msg = team.messages.find((m) => m.id === msgId)
    if (!msg) return { ok: false, status: 404, reason: 'not-found', message: `未找到消息：${msgId}` }
    const action = typeof payload?.action === 'string' ? payload.action.trim().toLowerCase() : ''
    const nowMs = this._now()
    if (action === 'pin') msg.pinned = true
    else if (action === 'unpin') msg.pinned = false
    else if (action === 'ack') {
      const ackKind = typeof payload.ackKind === 'string' && payload.ackKind.trim() ? payload.ackKind.trim().toLowerCase() : 'ack'
      const by = typeof payload.by === 'string' && payload.by.trim() ? payload.by.trim() : 'user'
      if (!Array.isArray(msg.acks)) msg.acks = []
      const idx = msg.acks.findIndex((a) => a.kind === ackKind && a.by === by)
      if (idx >= 0) msg.acks.splice(idx, 1)
      else msg.acks.push({ kind: ackKind, by, at: nowMs })
    } else if (action === 'link-task') {
      const taskId = typeof payload.taskId === 'string' ? payload.taskId.trim() : ''
      if (!taskId) return { ok: false, status: 400, reason: 'invalid-request', message: 'taskId 不能为空' }
      msg.linkedTaskId = taskId
    } else {
      return { ok: false, status: 400, reason: 'invalid-request', message: '不支持的 action' }
    }
    team.updatedAt = nowMs
    return { ok: true, teamId: team.id, message: structuredClone(msg) }
  }

  async convertTeamMessageToTask(teamId, msgId, payload = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法将消息转为任务' }
    }
    const team = this._teams.find((t) => t.id === teamId)
    if (!team) return { ok: false, status: 404, reason: 'unknown-team', message: `未找到编队：${teamId}` }
    const msg = team.messages.find((m) => m.id === msgId)
    if (!msg) return { ok: false, status: 404, reason: 'not-found', message: `未找到消息：${msgId}` }
    const subject = (typeof payload?.subject === 'string' && payload.subject.trim())
      ? payload.subject.trim()
      : String(msg.text ?? '').split(/\r?\n/)[0].slice(0, 80)
    const writeScopes = Array.isArray(payload?.writeScopes) && payload.writeScopes.length > 0
      ? payload.writeScopes
      : (msg.attachments ?? []).filter((a) => a?.path).map((a) => a.path)
    const created = await this.createTeamTask(teamId, {
      subject,
      description: msg.text,
      ownerId: payload?.ownerId ?? payload?.owner ?? null,
      writeScopes,
    })
    if (!created?.ok) return created
    msg.linkedTaskId = created.task.id
    return {
      ok: true,
      teamId: team.id,
      task: created.task,
      message: structuredClone(msg),
      unlockedTaskIds: created.unlockedTaskIds ?? [],
      writeScopeConflicts: created.writeScopeConflicts ?? [],
    }
  }

  async forwardTeamMessage(teamId, msgId, payload = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法转发编队消息' }
    }
    const team = this._teams.find((t) => t.id === teamId)
    if (!team) return { ok: false, status: 404, reason: 'unknown-team', message: `未找到编队：${teamId}` }
    const msg = team.messages.find((m) => m.id === msgId)
    if (!msg) return { ok: false, status: 404, reason: 'not-found', message: `未找到消息：${msgId}` }
    const note = typeof payload?.note === 'string' && payload.note.trim() ? payload.note.trim() : ''
    const forwardedText = note ? `${note}\n\n[转发自 ${msg.sender}] ${msg.text}` : `[转发自 ${msg.sender}] ${msg.text}`
    const botId = typeof payload?.botId === 'string' && payload.botId.trim() ? payload.botId.trim() : null
    const targetTeamId = typeof payload?.targetTeamId === 'string' && payload.targetTeamId.trim() ? payload.targetTeamId.trim() : null
    const targetId = typeof payload?.targetId === 'string' && payload.targetId.trim() ? payload.targetId.trim() : null
    if (botId && !targetTeamId && !targetId) {
      const res = await this.sendBotMessage(botId, { text: forwardedText, attachments: msg.attachments ?? [], sender: payload?.sender ?? 'user' })
      return { ok: res?.ok !== false, forwarded: true, target: 'bot', botId, sourceMessageId: msg.id, delivery: res }
    }
    const destTeamId = targetTeamId ?? teamId
    const res = await this.sendTeamMessage(destTeamId, {
      targetId: targetId ?? 'all',
      text: forwardedText,
      sender: payload?.sender ?? 'user',
      attachments: msg.attachments ?? [],
      mentions: botId ? [{ kind: 'bot', id: botId, label: botId }] : [],
    })
    if (!res?.ok) return res
    return { ok: true, forwarded: true, target: 'team', targetTeamId: destTeamId, sourceMessageId: msg.id, message: res.message, deliveries: res.deliveries }
  }

  async setTeamState(teamId, payload = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法切换编队状态' }
    }
    const action = typeof payload === 'string'
      ? payload.trim().toLowerCase()
      : (typeof payload?.action === 'string' ? payload.action.trim().toLowerCase() : '')
    if (!FIXTURE_TEAM_ACTIONS.has(action)) {
      return { ok: false, status: 400, reason: 'invalid-request', message: 'action 必须是 pause / resume / disband / enable / disable 之一' }
    }
    const idx = this._teams.findIndex((t) => t.id === teamId)
    if (idx === -1) return { ok: false, status: 404, reason: 'unknown-team', message: `未找到编队：${teamId}` }
    const team = this._teams[idx]
    const nowMs = this._now()
    if (action === 'disband') {
      const disbanded = { ...structuredClone(team), status: 'disbanded', enabled: false, updatedAt: nowMs }
      if (team.source === 'fleet-managed') {
        this._teams.splice(idx, 1)
      } else {
        team.status = 'disbanded'
        team.enabled = false
        team.updatedAt = nowMs
      }
      return { ok: true, teamId, action, status: 'disbanded', enabled: false, removed: team.source === 'fleet-managed', team: disbanded }
    }
    if (action === 'pause') team.status = 'paused'
    else if (action === 'resume') { team.status = 'active'; team.enabled = true }
    else if (action === 'enable') { team.enabled = true; if (team.status === 'disabled') team.status = 'active' }
    else if (action === 'disable') { team.enabled = false; team.status = 'disabled' }
    team.updatedAt = nowMs
    return { ok: true, teamId, action, status: team.status, enabled: team.enabled, team: structuredClone(team) }
  }

  async getTrajectoryWaterfall(opts = {}) {
    const options = isPlainObject(opts) ? opts : {}
    const nowMs = this._state.now ?? this._now()
    const baseStart = nowMs - 120_000
    const allTracks = [
      {
        id: 'dsh:lead-1',
        sessionId: 'lead-1',
        paneId: 'dsh:lead-1',
        parentSessionId: null,
        rootSessionId: 'lead-1',
        teamId: 'team-dsh-1',
        runtime: 'dsh-native',
        model: 'deepseek-reasoner',
        label: 'DSH 原生 · Lead',
        status: 'working',
        startedAt: baseStart,
        endedAt: nowMs - 2_000,
        durationMs: 118_000,
        metrics: { inputTokens: 28_400, outputTokens: 6_120, costUsd: 0.14, contextPercent: 34.2, turns: 6, toolCalls: 9 },
        spans: [
          { id: 'sp-lead-1', kind: 'llm', name: 'plan-architecture', startedAt: baseStart, endedAt: baseStart + 18_000, durationMs: 18_000, status: 'ok', inputTokens: 9_200, outputTokens: 2_100, error: null },
          { id: 'sp-lead-2', kind: 'tool', name: 'spawn_subagent', startedAt: baseStart + 19_000, endedAt: baseStart + 25_000, durationMs: 6_000, status: 'ok', inputTokens: 0, outputTokens: 0, error: null },
          { id: 'sp-lead-3', kind: 'llm', name: 'coordinate-review', startedAt: baseStart + 60_000, endedAt: nowMs - 2_000, durationMs: 58_000, status: 'ok', inputTokens: 19_200, outputTokens: 4_020, error: null },
        ],
      },
      {
        id: 'dsh:sub-1',
        sessionId: 'sub-1',
        paneId: 'dsh:sub-1',
        parentSessionId: 'lead-1',
        rootSessionId: 'lead-1',
        teamId: 'team-dsh-1',
        runtime: 'dsh-subagent',
        model: 'deepseek-chat',
        label: 'DSH 子代理 · 数据面',
        status: 'working',
        startedAt: baseStart + 22_000,
        endedAt: nowMs - 4_000,
        durationMs: 94_000,
        metrics: { inputTokens: 16_200, outputTokens: 3_410, costUsd: 0.07, contextPercent: 21.8, turns: 4, toolCalls: 7 },
        spans: [
          { id: 'sp-sub-1', kind: 'tool', name: 'read_file', startedAt: baseStart + 22_000, endedAt: baseStart + 34_000, durationMs: 12_000, status: 'ok', inputTokens: 0, outputTokens: 0, error: null },
          { id: 'sp-sub-2', kind: 'llm', name: 'extract-metrics', startedAt: baseStart + 35_000, endedAt: baseStart + 72_000, durationMs: 37_000, status: 'ok', inputTokens: 16_200, outputTokens: 3_410, error: null },
          { id: 'sp-sub-3', kind: 'tool', name: 'run_tests', startedAt: baseStart + 74_000, endedAt: nowMs - 4_000, durationMs: 42_000, status: 'ok', inputTokens: 0, outputTokens: 0, error: null },
        ],
      },
      {
        id: 'acp:opencode-1',
        sessionId: 'opencode-1',
        paneId: 'acp:opencode-1',
        parentSessionId: null,
        rootSessionId: 'opencode-1',
        teamId: 'team-fleet-1',
        runtime: 'acp',
        model: 'claude-sonnet-4-5',
        label: 'OpenCode ACP · 编码手',
        status: 'working',
        startedAt: baseStart + 10_000,
        endedAt: nowMs - 3_000,
        durationMs: 107_000,
        metrics: { inputTokens: 21_500, outputTokens: 4_820, costUsd: 0.11, contextPercent: 29.5, turns: 5, toolCalls: 8 },
        spans: [
          { id: 'sp-acp-1', kind: 'llm', name: 'implement-teams-ui', startedAt: baseStart + 10_000, endedAt: baseStart + 48_000, durationMs: 38_000, status: 'ok', inputTokens: 12_400, outputTokens: 2_900, error: null },
          { id: 'sp-acp-2', kind: 'tool', name: 'edit_file', startedAt: baseStart + 49_000, endedAt: baseStart + 82_000, durationMs: 33_000, status: 'ok', inputTokens: 0, outputTokens: 0, error: null },
          { id: 'sp-acp-3', kind: 'llm', name: 'verify-styles', startedAt: baseStart + 84_000, endedAt: nowMs - 3_000, durationMs: 33_000, status: 'ok', inputTokens: 9_100, outputTokens: 1_920, error: null },
        ],
      },
      {
        id: 'w1:p1',
        sessionId: 'demo-session-1',
        paneId: 'w1:p1',
        parentSessionId: null,
        rootSessionId: 'demo-session-1',
        teamId: 'team-fleet-1',
        runtime: 'herdr',
        model: 'claude-sonnet-4-5',
        label: 'Herdr · dsh-reviewer',
        status: 'blocked',
        startedAt: baseStart + 15_000,
        endedAt: nowMs,
        durationMs: 105_000,
        metrics: { inputTokens: 18_400, outputTokens: 2_600, costUsd: 0.19, contextPercent: 43.4, turns: 4, toolCalls: 6 },
        spans: [
          { id: 'sp-herdr-1', kind: 'llm', name: 'review-build-script', startedAt: baseStart + 15_000, endedAt: baseStart + 45_000, durationMs: 30_000, status: 'ok', inputTokens: 18_400, outputTokens: 2_600, error: null },
          { id: 'sp-herdr-2', kind: 'wait', name: 'await-bash-approval', startedAt: baseStart + 46_000, endedAt: nowMs, durationMs: 74_000, status: 'blocked', inputTokens: 0, outputTokens: 0, error: null },
        ],
      },
    ]

    const tracks = allTracks.filter((t) => {
      if (options.teamId && t.teamId !== options.teamId) return false
      if (options.sessionId && t.sessionId !== options.sessionId) return false
      if (options.paneId && t.paneId !== options.paneId) return false
      return true
    })

    const anomalies = tracks.some((t) => t.paneId === 'w1:p1')
      ? [{
        id: 'anom:fixture:stalled:w1:p1',
        kind: 'stalled',
        severity: 'medium',
        sessionId: 'demo-session-1',
        paneId: 'w1:p1',
        runtime: 'herdr',
        title: '等待审批超时',
        detail: 'Herdr 审校节点等待 Bash 权限确认已超过 74s',
        detectedAt: nowMs,
        metric: { waitMs: 74_000 },
      }]
      : []

    const startedAt = tracks.length ? Math.min(...tracks.map((t) => t.startedAt)) : nowMs
    const endedAt = tracks.length ? Math.max(...tracks.map((t) => t.endedAt)) : nowMs
    return {
      ok: true,
      teamId: options.teamId ?? null,
      startedAt,
      endedAt,
      totalDurationMs: Math.max(0, endedAt - startedAt),
      tracks,
      anomalies,
    }
  }

  async exportOtelTrace(opts = {}) {
    const options = isPlainObject(opts) ? opts : {}
    const serviceName = typeof options.serviceName === 'string' && options.serviceName.trim() ? options.serviceName.trim() : 'dsh-fleet'
    const wf = await this.getTrajectoryWaterfall(options)
    const traceId = 'f1e2d3c4b5a697887766554433221100'
    const spanIdBySession = new Map()
    wf.tracks.forEach((t, idx) => {
      spanIdBySession.set(t.sessionId, String(idx + 1).padStart(16, '0'))
    })
    const spans = []
    let seq = 100
    for (const track of wf.tracks) {
      const rootSpanId = spanIdBySession.get(track.sessionId)
      const parentSpanId = track.parentSessionId ? spanIdBySession.get(track.parentSessionId) : undefined
      const system = track.runtime.startsWith('dsh') ? 'deepseek' : track.runtime
      spans.push({
        traceId,
        spanId: rootSpanId,
        ...(parentSpanId ? { parentSpanId } : {}),
        name: `agent.session ${track.label}`,
        kind: 1,
        startTimeUnixNano: `${BigInt(Math.max(0, Math.floor(track.startedAt))) * 1_000_000n}`,
        endTimeUnixNano: `${BigInt(Math.max(0, Math.floor(track.endedAt))) * 1_000_000n}`,
        attributes: [
          { key: 'gen_ai.system', value: { stringValue: system } },
          { key: 'gen_ai.request.model', value: { stringValue: track.model || track.runtime } },
          { key: 'gen_ai.operation.name', value: { stringValue: 'invoke_agent' } },
          { key: 'gen_ai.usage.input_tokens', value: { intValue: String(track.metrics?.inputTokens ?? 0) } },
          { key: 'gen_ai.usage.output_tokens', value: { intValue: String(track.metrics?.outputTokens ?? 0) } },
          { key: 'dsh.session.id', value: { stringValue: String(track.sessionId) } },
          { key: 'dsh.runtime', value: { stringValue: String(track.runtime) } },
          ...(track.teamId ? [{ key: 'dsh.team.id', value: { stringValue: String(track.teamId) } }] : []),
        ],
        status: { code: 1 },
      })
      for (const sp of track.spans || []) {
        seq += 1
        const op = sp.kind === 'tool' ? 'execute_tool' : 'chat'
        spans.push({
          traceId,
          spanId: String(seq).padStart(16, '0'),
          parentSpanId: rootSpanId,
          name: `${op} ${sp.name}`,
          kind: 1,
          startTimeUnixNano: `${BigInt(Math.max(0, Math.floor(sp.startedAt))) * 1_000_000n}`,
          endTimeUnixNano: `${BigInt(Math.max(0, Math.floor(sp.endedAt))) * 1_000_000n}`,
          attributes: [
            { key: 'gen_ai.system', value: { stringValue: system } },
            { key: 'gen_ai.request.model', value: { stringValue: track.model || track.runtime } },
            { key: 'gen_ai.operation.name', value: { stringValue: op } },
            { key: 'gen_ai.usage.input_tokens', value: { intValue: String(sp.inputTokens ?? 0) } },
            { key: 'gen_ai.usage.output_tokens', value: { intValue: String(sp.outputTokens ?? 0) } },
            { key: 'dsh.session.id', value: { stringValue: String(track.sessionId) } },
            { key: 'dsh.runtime', value: { stringValue: String(track.runtime) } },
            ...(track.teamId ? [{ key: 'dsh.team.id', value: { stringValue: String(track.teamId) } }] : []),
          ],
          status: { code: sp.status === 'error' ? 2 : 1 },
        })
      }
    }
    const resourceSpans = [{
      resource: {
        attributes: [
          { key: 'service.name', value: { stringValue: serviceName } },
          { key: 'service.version', value: { stringValue: '19.0.0' } },
        ],
      },
      scopeSpans: [{
        scope: { name: 'dsh-fleet', version: '19.0.0' },
        spans,
      }],
    }]
    return {
      ok: true,
      format: 'otlp-json',
      exportedAt: this._now(),
      teamId: wf.teamId ?? null,
      resourceSpans,
      trace: { resourceSpans },
    }
  }

  /* ---------------------------------------------------------------------------- V20 Time-Travel & ACP v2 Fixtures */

  async listCheckpoints(query = {}) {
    const opts = isPlainObject(query) ? query : {}
    const sid = typeof opts.sessionId === 'string' && opts.sessionId.trim() ? opts.sessionId.trim() : null
    const bareSid = sid ? sid.replace(/^(?:dsh|acp):/i, '') : null
    const paneId = typeof opts.paneId === 'string' && opts.paneId.trim() ? opts.paneId.trim() : null
    const cwd = typeof opts.cwd === 'string' && opts.cwd.trim() ? opts.cwd.trim() : null
    const limit = Number.isInteger(Number(opts.limit)) && Number(opts.limit) > 0 ? Math.min(Number(opts.limit), 200) : 50
    const filtered = (this._checkpoints || []).filter((cp) => {
      if (sid) {
        const cpBare = String(cp.sessionId ?? '').replace(/^(?:dsh|acp):/i, '')
        if (cp.sessionId !== sid && cpBare !== bareSid) return false
      }
      if (paneId && cp.paneId !== paneId) return false
      if (cwd && cp.cwd !== cwd && cp.repoRoot !== cwd) return false
      return true
    })
    filtered.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    const checkpoints = structuredClone(filtered.slice(0, limit))
    return { ok: true, checkpoints, count: checkpoints.length }
  }

  async createCheckpoint(body = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法创建快照' }
    }
    const payload = isPlainObject(body) ? body : {}
    const nowMs = this._now()
    const seqNum = this._seq++
    const pane = this._state.panes.find((p) => p.id === payload.paneId || p.sessionId === payload.sessionId)
    const cwd = typeof payload.cwd === 'string' && payload.cwd.trim()
      ? payload.cwd.trim()
      : (pane?.cwd || '~/demo/work/dsh-fleet')
    const dirtyFiles = Array.isArray(payload.dirtyFiles) ? [...payload.dirtyFiles] : ['src/fleet/transport.js']
    const checkpoint = {
      id: `cp-fixture-${seqNum}`,
      sessionId: typeof payload.sessionId === 'string' && payload.sessionId.trim()
        ? payload.sessionId.trim()
        : (pane?.sessionId ?? null),
      paneId: typeof payload.paneId === 'string' && payload.paneId.trim()
        ? payload.paneId.trim()
        : (pane?.id ?? null),
      cwd,
      repoRoot: cwd,
      branch: pane?.branch ?? 'main',
      headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      treeSha: `${String(seqNum).padStart(8, '0')}aabbccddeeff00112233445566778899`,
      isGitRepo: true,
      dirtyFiles,
      fileCount: dirtyFiles.length,
      turn: Number.isFinite(Number(payload.turn)) ? Math.max(0, Math.trunc(Number(payload.turn))) : 0,
      step: Number.isFinite(Number(payload.step)) ? Math.max(0, Math.trunc(Number(payload.step))) : 0,
      seq: payload.seq !== undefined && payload.seq !== null && Number.isFinite(Number(payload.seq))
        ? Math.max(0, Math.trunc(Number(payload.seq)))
        : null,
      label: typeof payload.label === 'string' ? payload.label.trim().slice(0, 200) : '',
      createdAt: nowMs,
    }
    this._checkpoints.push(checkpoint)
    if (this._checkpoints.length > 200) this._checkpoints.splice(0, this._checkpoints.length - 200)
    return { ok: true, checkpoint: structuredClone(checkpoint) }
  }

  async diffCheckpoint(checkpointId, query = {}) {
    const cleanId = String(checkpointId ?? '').trim()
    const cp = (this._checkpoints || []).find((c) => c.id === cleanId)
    if (!cp) {
      return { ok: false, status: 404, reason: 'checkpoint-not-found', message: `未找到快照：${cleanId}` }
    }
    const against = typeof query === 'string'
      ? query
      : (typeof query?.against === 'string' && query.against.trim() ? query.against.trim() : 'working-tree')
    let toTreeSha = 'ffffffff00000000111111112222222233333333'
    if (against !== 'working-tree' && against !== 'HEAD') {
      const other = (this._checkpoints || []).find((c) => c.id === against)
      if (!other) {
        return { ok: false, status: 404, reason: 'target-not-found', message: `未找到对比快照：${against}` }
      }
      toTreeSha = other.treeSha
    }
    const targetFile = cp.dirtyFiles?.[0] || 'src/fleet/transport.js'
    const diff = [
      `diff --git a/${targetFile} b/${targetFile}`,
      'index 1122334..5566778 100644',
      `--- a/${targetFile}`,
      `+++ b/${targetFile}`,
      '@@ -1,3 +1,5 @@',
      ' // checkpoint baseline',
      '-export const version = 19',
      '+export const version = 20',
      '+export const timetravel = true',
      '',
    ].join('\n')
    const stat = ` ${targetFile} | 3 ++-\n 1 file changed, 2 insertions(+), 1 deletion(-)`
    return {
      ok: true,
      checkpointId: cp.id,
      against,
      fromTreeSha: cp.treeSha,
      toTreeSha,
      stat,
      diff,
      truncated: false,
      bytes: diff.length,
      maxBytes: 64 * 1024,
      files: [{ path: targetFile, changes: 3, summary: '3 ++-' }],
      summary: { filesChanged: 1, insertions: 2, deletions: 1 },
    }
  }

  async restoreCheckpoint(checkpointId, body = {}) {
    const payload = isPlainObject(body) ? body : {}
    if (payload.confirm !== true) {
      return { ok: false, status: 400, reason: 'confirm-required', message: '回滚快照需要显式确认（confirm: true）' }
    }
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法回滚快照' }
    }
    const cleanId = String(checkpointId ?? '').trim()
    const cp = (this._checkpoints || []).find((c) => c.id === cleanId)
    if (!cp) {
      return { ok: false, status: 404, reason: 'checkpoint-not-found', message: `未找到快照：${cleanId}` }
    }
    let safetyBackup = null
    if (payload.createSafetyBackup !== false) {
      const backupRes = await this.createCheckpoint({
        sessionId: cp.sessionId,
        paneId: cp.paneId,
        cwd: cp.cwd,
        turn: cp.turn,
        step: cp.step,
        seq: cp.seq,
        label: 'pre-restore safety backup',
      })
      if (backupRes.ok) safetyBackup = backupRes.checkpoint
    }
    return { ok: true, restored: structuredClone(cp), safetyBackup }
  }

  async forkSessionAtStep(body = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '当前写策略为只读锁定，无法分叉会话' }
    }
    const payload = isPlainObject(body) ? body : {}
    const rawId = typeof payload.sessionId === 'string' && payload.sessionId.trim()
      ? payload.sessionId.trim()
      : (typeof payload.paneId === 'string' && payload.paneId.trim() ? payload.paneId.trim() : '')
    if (!rawId) {
      return { ok: false, status: 400, reason: 'invalid-request', message: 'sessionId 不能为空' }
    }
    const bareSid = rawId.replace(/^(?:dsh|acp):/i, '')
    const pane = this._state.panes.find((p) => p.id === rawId || p.sessionId === bareSid)
    const cwd = typeof payload.cwd === 'string' && payload.cwd.trim()
      ? payload.cwd.trim()
      : (pane?.cwd || '~/demo/work/dsh-fleet')
    const boundarySeq = payload.boundarySeq !== undefined && payload.boundarySeq !== null && Number.isFinite(Number(payload.boundarySeq))
      ? Math.max(0, Math.trunc(Number(payload.boundarySeq)))
      : 10
    const childSessionId = `fork-${bareSid}-${this._seq++}`
    let checkpoint = null
    if (payload.createCheckpoint !== false) {
      const cpRes = await this.createCheckpoint({
        sessionId: bareSid,
        paneId: pane?.id ?? null,
        cwd,
        seq: boundarySeq,
        label: typeof payload.label === 'string' && payload.label.trim()
          ? `fork: ${payload.label.trim()}`
          : `fork @ seq ${boundarySeq}`,
      })
      if (cpRes.ok) checkpoint = cpRes.checkpoint
    }
    return {
      ok: true,
      parentSessionId: bareSid,
      childSessionId,
      boundarySeq,
      checkpoint,
      cwd,
      workspaceId: pane?.workspaceId ?? 'w1',
      mode: 'fixture-fork',
      replayedEvents: boundarySeq,
      label: typeof payload.label === 'string' && payload.label.trim() ? payload.label.trim() : null,
      createdAt: this._now(),
    }
  }

  async compareTrajectories(leftIdOrBody, rightId = undefined) {
    if (isPlainObject(leftIdOrBody) && isPlainObject(leftIdOrBody.leftTrack) && isPlainObject(leftIdOrBody.rightTrack)) {
      return fixtureCompareTrajectories(leftIdOrBody.leftTrack, leftIdOrBody.rightTrack)
    }
    const leftKey = isPlainObject(leftIdOrBody)
      ? String(leftIdOrBody.leftSessionId ?? leftIdOrBody.left ?? '').trim()
      : String(leftIdOrBody ?? '').trim()
    const rightKey = isPlainObject(leftIdOrBody)
      ? String(leftIdOrBody.rightSessionId ?? leftIdOrBody.right ?? '').trim()
      : String(rightId ?? '').trim()
    if (!leftKey || !rightKey) {
      return { ok: false, status: 400, reason: 'invalid-request', message: 'left 与 right 会话 ID 不能为空' }
    }
    const wf = await this.getTrajectoryWaterfall()
    const findTrack = (key) => {
      const bare = key.replace(/^(?:dsh|acp):/i, '')
      const found = (wf.tracks || []).find((t) => t.id === key || t.paneId === key || t.sessionId === key || t.sessionId === bare)
      if (!found) return null
      const anomalies = (wf.anomalies || []).filter((a) => a.paneId === found.paneId || a.sessionId === found.sessionId)
      return { ...found, anomalies }
    }
    const leftTrack = findTrack(leftKey)
    const rightTrack = findTrack(rightKey)
    if (!leftTrack || !rightTrack) {
      const missing = []
      if (!leftTrack) missing.push(leftKey)
      if (!rightTrack) missing.push(rightKey)
      return { ok: false, status: 404, reason: 'session-not-found', message: `未找到轨迹会话：${missing.join(', ')}`, detail: { missing } }
    }
    return fixtureCompareTrajectories(leftTrack, rightTrack)
  }

  async getAcp() {
    const sessions = structuredClone(this._acpSessions || [])
    return { ok: true, enabled: true, sessions, activeSessions: sessions, persisted: [], presets: [], available: [] }
  }

  async listAcp() {
    return await this.getAcp()
  }

  _findFixtureAcpSession(sessionId) {
    const raw = String(sessionId ?? '').trim()
    const bare = raw.replace(/^acp:/i, '')
    return (this._acpSessions || []).find((s) => s.id === raw || s.paneId === raw || s.sessionId === bare) ?? null
  }

  async setAcpConfig(sessionId, payload = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '只读策略下禁止修改 ACP 会话配置' }
    }
    const body = isPlainObject(payload) ? payload : {}
    const session = this._findFixtureAcpSession(sessionId)
    if (!session) {
      return { ok: false, status: 404, reason: 'unknown-session', message: `未找到 ACP 会话：${String(sessionId ?? '')}` }
    }
    const nextModel = typeof body.modelId === 'string' && body.modelId.trim()
      ? body.modelId.trim()
      : (body.configId === 'model' && typeof body.value === 'string' ? body.value.trim() : null)
    const nextMode = typeof body.modeId === 'string' && body.modeId.trim()
      ? body.modeId.trim()
      : (body.configId === 'mode' && typeof body.value === 'string' ? body.value.trim() : null)
    const nextSpeed = typeof body.speed === 'string' && body.speed.trim()
      ? body.speed.trim()
      : (body.configId === 'speed' && typeof body.value === 'string' ? body.value.trim() : null)
    if (!nextModel && !nextMode && !nextSpeed && !(body.configId && body.value !== undefined)) {
      return { ok: false, status: 400, reason: 'invalid-request', message: '至少需要提供 modelId、modeId、speed 或 configId/value' }
    }
    if (nextModel) {
      session.runtime.model = nextModel
      session.runtime.modelId = nextModel
    }
    if (nextMode) {
      session.runtime.mode = nextMode
      session.runtime.modeId = nextMode
    }
    if (nextSpeed) {
      session.runtime.speed = nextSpeed
    }
    const pane = this._state.panes.find((p) => p.id === session.id || p.sessionId === session.sessionId)
    if (pane) {
      if (nextModel && pane.agent) pane.agent.model = nextModel
      if (nextSpeed) pane.speed = nextSpeed
      pane.revision += 1
      this._state.revision += 1
      this._notify()
    }
    return {
      ok: true,
      sessionId: session.id,
      runtime: structuredClone(session.runtime),
    }
  }

  async setAcpSessionConfig(sessionId, opts = {}) {
    return await this.setAcpConfig(sessionId, opts)
  }

  async respondAcpElicitation(sessionId, body = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '只读策略下禁止响应 ACP 交互式提问' }
    }
    const payload = isPlainObject(body) ? body : {}
    const session = this._findFixtureAcpSession(sessionId)
    if (!session) {
      return { ok: false, status: 404, reason: 'unknown-session', message: `未找到 ACP 会话：${String(sessionId ?? '')}` }
    }
    const pending = session.pendingElicitation
    if (!pending) {
      return { ok: false, status: 409, reason: 'no-pending-elicitation', message: '当前会话无待回答的交互式提问' }
    }
    if (payload.requestId && String(payload.requestId) !== String(pending.requestId)) {
      return { ok: false, status: 409, reason: 'elicitation-mismatch', message: 'requestId 与当前待回答提问不匹配' }
    }
    const action = typeof payload.action === 'string' && payload.action.trim() ? payload.action.trim() : 'accept'
    const content = isPlainObject(payload.content) ? structuredClone(payload.content) : {}
    session.pendingElicitation = null
    if (session.runtime) session.runtime.pendingElicitation = null
    session.status = 'working'
    const pane = this._state.panes.find((p) => p.id === session.id || p.sessionId === session.sessionId)
    if (pane) {
      pane.pendingElicitation = null
      pane.status = 'working'
      pane.revision += 1
      this._state.revision += 1
      this._notify()
    }
    return {
      ok: true,
      resolved: true,
      sessionId: session.id,
      requestId: pending.requestId,
      action,
      content,
    }
  }

  async authenticateAcpSession(sessionId, body = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '只读策略下禁止触发 ACP 会话认证' }
    }
    const payload = isPlainObject(body) ? body : {}
    const session = this._findFixtureAcpSession(sessionId)
    if (!session) {
      return { ok: false, status: 404, reason: 'unknown-session', message: `未找到 ACP 会话：${String(sessionId ?? '')}` }
    }
    const methodId = typeof payload.methodId === 'string' && payload.methodId.trim()
      ? payload.methodId.trim()
      : (session.authMethods?.[0]?.id ?? 'default')
    session.authRequired = false
    if (session.runtime) session.runtime.authRequired = false
    const pane = this._state.panes.find((p) => p.id === session.id || p.sessionId === session.sessionId)
    if (pane) {
      pane.authRequired = false
      pane.revision += 1
      this._state.revision += 1
      this._notify()
    }
    return {
      ok: true,
      authenticated: true,
      sessionId: session.id,
      methodId,
    }
  }

  _buildFixtureWorkspaceCatalog() {
    const prefs = this._workspaceSyncPrefs
    const tagMap = new Map((prefs.tags ?? []).map((t) => [t.id, t]))
    const byPath = new Map()
    const ensureWs = (rawPath, titleHint) => {
      const p = String(rawPath ?? '').trim().replace(/\/+$/, '') || '/'
      let ws = byPath.get(p)
      if (!ws) {
        const meta = prefs.workspaceMeta?.[p] ?? null
        const wsTags = (meta?.tags ?? [])
          .map((id) => tagMap.get(id))
          .filter(Boolean)
          .map((t) => ({ id: t.id, label: t.label, color: t.color, inherited: false }))
        ws = {
          path: p,
          title: titleHint || p.split('/').filter(Boolean).pop() || p,
          alias: meta?.alias ?? null,
          note: meta?.note ?? null,
          pinned: meta?.pinned === true,
          hidden: (prefs.hiddenWorkspaces ?? []).includes(p),
          hiddenAt: meta?.hiddenAt ?? null,
          whitelisted: (prefs.includedWorkspaces ?? []).includes(p),
          tags: wsTags,
          acpCount: 0,
          herdrCount: 0,
          dshCount: 0,
          activeCount: 0,
          blockedCount: 0,
          lastActivityAt: 0,
          sessions: [],
        }
        byPath.set(p, ws)
      }
      return ws
    }

    for (const p of (this._state?.panes ?? [])) {
      const ws = ensureWs(p.cwd ?? '~/demo/work/dsh-fleet', p.workspaceLabel)
      const sid = p.sessionId ?? p.id
      const engine = String(p.id ?? '').startsWith('acp:') ? 'acp' : (String(p.id ?? '').startsWith('dsh:') ? 'dsh' : 'herdr')
      const sMeta = prefs.sessionMeta?.[sid] ?? null
      const ownTags = (sMeta?.tags ?? [])
        .map((id) => tagMap.get(id))
        .filter(Boolean)
        .map((t) => ({ id: t.id, label: t.label, color: t.color, inherited: false }))
      const inherited = ws.tags.map((t) => ({ ...t, inherited: true }))
      const seen = new Set(inherited.map((t) => t.id))
      const effectiveTags = [...inherited, ...ownTags.filter((t) => !seen.has(t.id))]
      const lastAt = Number(p.lastActivityAt ?? p.outputAt ?? 0) || 0
      ws.sessions.push({
        sessionId: sid,
        paneId: p.id,
        title: p.title ?? p.name ?? sid,
        engine,
        agentKind: p.agent?.kind ?? null,
        model: p.agent?.model ?? null,
        status: p.status ?? 'idle',
        branch: p.git?.branch ?? p.branch ?? null,
        worktree: p.git?.worktree ?? null,
        pinned: sMeta?.pinned === true,
        hidden: (prefs.hiddenSessions ?? []).includes(sid),
        hiddenAt: sMeta?.hiddenAt ?? null,
        note: sMeta?.note ?? null,
        lastActivityAt: lastAt,
        ownTags,
        effectiveTags,
      })
      if (engine === 'acp') ws.acpCount += 1
      else if (engine === 'herdr') ws.herdrCount += 1
      else ws.dshCount += 1
      if (p.status === 'working' || p.status === 'running') ws.activeCount += 1
      if (p.status === 'blocked') ws.blockedCount += 1
      if (lastAt > ws.lastActivityAt) ws.lastActivityAt = lastAt
    }
    return [...byPath.values()]
  }

  async getWorkspaceSyncPrefs() {
    return { ok: true, prefs: structuredClone(this._workspaceSyncPrefs) }
  }

  async saveWorkspaceSyncPrefs(body = {}) {
    const patch = isPlainObject(body?.prefs) ? body.prefs : (isPlainObject(body) ? body : {})
    this._workspaceSyncPrefs = { ...this._workspaceSyncPrefs, ...structuredClone(patch) }
    return { ok: true, prefs: structuredClone(this._workspaceSyncPrefs) }
  }

  async hideWorkspaceSyncItem(body = {}) {
    const kind = body?.kind ?? body?.type
    const key = String(body?.key ?? body?.sessionId ?? body?.workspacePath ?? '').trim()
    if (key) {
      const now = this._now()
      if (kind === 'session' || kind === 'pane') {
        if (!this._workspaceSyncPrefs.hiddenSessions.includes(key)) this._workspaceSyncPrefs.hiddenSessions.push(key)
        this._workspaceSyncPrefs.sessionMeta[key] = { tags: [], pinned: false, ...(this._workspaceSyncPrefs.sessionMeta[key] ?? {}), hiddenAt: now }
      } else {
        if (!this._workspaceSyncPrefs.hiddenWorkspaces.includes(key)) this._workspaceSyncPrefs.hiddenWorkspaces.push(key)
        this._workspaceSyncPrefs.workspaceMeta[key] = { tags: [], pinned: false, ...(this._workspaceSyncPrefs.workspaceMeta[key] ?? {}), hiddenAt: now }
      }
    }
    return { ok: true, prefs: structuredClone(this._workspaceSyncPrefs) }
  }

  async unhideWorkspaceSyncItem(body = {}) {
    const kind = body?.kind ?? body?.type
    const key = String(body?.key ?? body?.sessionId ?? body?.workspacePath ?? '').trim()
    if (key) {
      if (kind === 'session' || kind === 'pane') {
        this._workspaceSyncPrefs.hiddenSessions = this._workspaceSyncPrefs.hiddenSessions.filter((v) => v !== key)
        if (this._workspaceSyncPrefs.sessionMeta[key]) delete this._workspaceSyncPrefs.sessionMeta[key].hiddenAt
      } else {
        this._workspaceSyncPrefs.hiddenWorkspaces = this._workspaceSyncPrefs.hiddenWorkspaces.filter((v) => v !== key)
        if (this._workspaceSyncPrefs.workspaceMeta[key]) delete this._workspaceSyncPrefs.workspaceMeta[key].hiddenAt
      }
    }
    return { ok: true, prefs: structuredClone(this._workspaceSyncPrefs) }
  }

  async getWorkspaceSyncBindings() {
    const workspaceCatalog = this._buildFixtureWorkspaceCatalog()
    return {
      ok: true,
      hostAttached: true,
      prefs: structuredClone(this._workspaceSyncPrefs),
      bindings: [],
      workspaces: workspaceCatalog.map((w) => ({ path: w.path, title: w.title })),
      workspaceCatalog,
    }
  }

  async saveWorkspaceTag(tag = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '只读策略下禁止修改工作区标签' }
    }
    const id = String(tag?.id ?? '').trim() || `tag-${Date.now().toString(36)}`
    const label = String(tag?.label ?? tag?.name ?? id).trim()
    const color = typeof tag?.color === 'string' && tag.color.trim() ? tag.color.trim() : 'blue'
    const entry = { id, label, color }
    const idx = this._workspaceSyncPrefs.tags.findIndex((t) => t.id === id)
    if (idx >= 0) this._workspaceSyncPrefs.tags[idx] = entry
    else this._workspaceSyncPrefs.tags.push(entry)
    this._workspaceSyncPrefs.tagsInitialized = true
    return { ok: true, prefs: structuredClone(this._workspaceSyncPrefs) }
  }

  async deleteWorkspaceTag(tagId) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '只读策略下禁止删除工作区标签' }
    }
    const id = isPlainObject(tagId) ? String(tagId.tagId ?? tagId.id ?? '').trim() : String(tagId ?? '').trim()
    if (id) {
      this._workspaceSyncPrefs.tags = this._workspaceSyncPrefs.tags.filter((t) => t.id !== id)
      this._workspaceSyncPrefs.tagFilter = this._workspaceSyncPrefs.tagFilter.filter((t) => t !== id)
      for (const m of Object.values(this._workspaceSyncPrefs.workspaceMeta)) {
        if (Array.isArray(m.tags)) m.tags = m.tags.filter((t) => t !== id)
      }
      for (const m of Object.values(this._workspaceSyncPrefs.sessionMeta)) {
        if (Array.isArray(m.tags)) m.tags = m.tags.filter((t) => t !== id)
      }
    }
    return { ok: true, prefs: structuredClone(this._workspaceSyncPrefs) }
  }

  async updateWorkspaceMeta(kindOrBody, key, patch) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '只读策略下禁止修改工作区元数据' }
    }
    const body = isPlainObject(kindOrBody) ? kindOrBody : { kind: kindOrBody, key, patch }
    const targetKind = String(body.kind ?? 'workspace').toLowerCase()
    const targetKey = String(body.key ?? '').trim()
    const targetPatch = isPlainObject(body.patch) ? body.patch : {}
    if (targetKey) {
      const store = (targetKind === 'session' || targetKind === 'pane')
        ? this._workspaceSyncPrefs.sessionMeta
        : this._workspaceSyncPrefs.workspaceMeta
      store[targetKey] = { tags: [], pinned: false, ...(store[targetKey] ?? {}), ...structuredClone(targetPatch) }
    }
    return { ok: true, prefs: structuredClone(this._workspaceSyncPrefs) }
  }

  async batchWorkspaceSync(body = {}) {
    if (this._state.policy.write === 'read-only') {
      return { ok: false, status: 403, reason: 'policy-denied', message: '只读策略下禁止批量修改工作区同步配置' }
    }
    const action = String(body?.action ?? '').toLowerCase()
    const items = Array.isArray(body?.items) ? body.items : []
    const tagIds = Array.isArray(body?.tagIds) ? body.tagIds : []
    for (const item of items) {
      const kind = item?.kind ?? 'workspace'
      const key = String(item?.key ?? '').trim()
      if (!key) continue
      if (action === 'hide') await this.hideWorkspaceSyncItem({ kind, key })
      else if (action === 'unhide') await this.unhideWorkspaceSyncItem({ kind, key })
      else if (action === 'pin') await this.updateWorkspaceMeta(kind, key, { pinned: true })
      else if (action === 'unpin') await this.updateWorkspaceMeta(kind, key, { pinned: false })
      else if (action === 'tag') {
        const store = (kind === 'session' || kind === 'pane') ? this._workspaceSyncPrefs.sessionMeta : this._workspaceSyncPrefs.workspaceMeta
        const cur = store[key]?.tags ?? []
        await this.updateWorkspaceMeta(kind, key, { tags: [...new Set([...cur, ...tagIds])] })
      } else if (action === 'untag') {
        const store = (kind === 'session' || kind === 'pane') ? this._workspaceSyncPrefs.sessionMeta : this._workspaceSyncPrefs.workspaceMeta
        const cur = store[key]?.tags ?? []
        const rm = new Set(tagIds)
        await this.updateWorkspaceMeta(kind, key, { tags: cur.filter((id) => !rm.has(id)) })
      } else if (action === 'whitelist-add') {
        if (!this._workspaceSyncPrefs.includedWorkspaces.includes(key)) this._workspaceSyncPrefs.includedWorkspaces.push(key)
      } else if (action === 'whitelist-remove') {
        this._workspaceSyncPrefs.includedWorkspaces = this._workspaceSyncPrefs.includedWorkspaces.filter((v) => v !== key)
      }
    }
    return { ok: true, prefs: structuredClone(this._workspaceSyncPrefs) }
  }

  async bridgePaneToNative(paneId) {
    const cleanId = isPlainObject(paneId) ? String(paneId.paneId ?? paneId.id ?? '').trim() : String(paneId ?? '').trim()
    if (!cleanId) {
      return { ok: false, reason: 'invalid-pane-id', message: 'paneId 不能为空' }
    }
    const panes = Array.isArray(this._state?.panes) ? this._state.panes : []
    const pane = panes.find((p) => String(p?.id ?? '') === cleanId || String(p?.paneId ?? '') === cleanId || String(p?.sessionId ?? '') === cleanId)
    if (!pane) {
      return { ok: false, reason: 'pane-not-found', message: '未找到对应运行中的会话面板' }
    }
    const runtime = pane.runtime === 'acp' || String(pane.id ?? '').startsWith('acp:') ? 'acp' : 'herdr'
    const rawId = runtime === 'acp' ? String(pane.sessionId ?? pane.id).replace(/^acp:/i, '') : String(pane.id)
    const safeRaw = rawId.replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+|-+$/g, '') || 'item'
    const sessionId = `${runtime === 'acp' ? 'fleet-acp-' : 'fleet-herdr-'}${safeRaw}`
    const binding = {
      sessionId,
      runtime,
      paneId: String(pane.id),
      workspacePath: pane.cwd ?? '~/demo/work/dsh-fleet',
      cwd: pane.cwd ?? '~/demo/work/dsh-fleet',
      agentKind: pane.agent?.kind ?? runtime,
      title: pane.title ?? pane.agent?.display ?? sessionId,
      status: pane.status ?? 'idle',
      running: true,
      hidden: false,
      updatedAt: this._now(),
    }
    return { ok: true, sessionId, binding, alreadyBridged: false }
  }

  /* ---- V23: Unified Inbox, Guard Policy & Atomic Handoff Edges ---- */

  async getUnifiedInbox() {
    const policy = this._guardPolicy || {
      dailyBudgetUsd: 50,
      sessionBudgetUsd: 5,
      teamBudgetUsd: 20,
      autoPauseOnBudget: false,
      contextSpikePct: 85,
      stallThresholdSec: 120,
      toolLoopThreshold: 3,
      trustReadOnlyCommands: true,
      trustedPatterns: ['git status', 'git diff', 'bun test', 'npm test'],
      notifyTeamOnAlert: true,
    }
    return {
      ok: true,
      items: [],
      counts: { total: 0, approval: 0, botCard: 0, guard: 0, conflict: 0, lowRisk: 0 },
      policy,
      budgetSummary: { dailySpentUsd: 0, dailyBudgetUsd: policy.dailyBudgetUsd, overBudgetSessions: 0, overBudgetTeams: 0 },
      updatedAt: Date.now(),
    }
  }

  async resolveInboxItem(body = {}) {
    return { ok: true, resolved: true, ...(body || {}) }
  }

  async getGuardPolicy() {
    const inbox = await this.getUnifiedInbox()
    return { ok: true, policy: inbox.policy }
  }

  async saveGuardPolicy(policy = {}) {
    const cur = (await this.getGuardPolicy()).policy
    this._guardPolicy = { ...cur, ...(policy && typeof policy === 'object' ? policy : {}) }
    return { ok: true, policy: structuredClone(this._guardPolicy) }
  }

  async listHandoffEdges() {
    return { ok: true, edges: [] }
  }

  /* ---- V25 Phase 2: Native ACP History Import ---- */

  async listHistory(params = {}) {
    const items = Array.isArray(this._acpHistoryItems) ? this._acpHistoryItems : []
    const engine = params?.engine && params.engine !== 'all' ? String(params.engine).toLowerCase() : null
    const q = typeof params?.q === 'string' ? params.q.trim().toLowerCase() : ''
    const filtered = items.filter((item) => {
      if (engine && item.engine !== engine) return false
      if (q && !String(item.title || '').toLowerCase().includes(q) && !String(item.lastUser || '').toLowerCase().includes(q)) return false
      return true
    })
    return { ok: true, items: filtered, nextCursor: null, total: filtered.length, storageMode: 'memory' }
  }

  async previewHistory(key, opts = {}) {
    return {
      ok: true,
      key: String(key ?? ''),
      turns: Number.isInteger(opts?.turns) ? opts.turns : 1,
      frames: [],
      hasEarlier: false,
      lastUser: '',
      lastAssistant: '',
    }
  }

  async importHistory(body = {}) {
    const key = String(body?.key ?? 'claude:demo')
    const [family = 'claude', nativeId = 'demo'] = key.split(':')
    const sessionId = `fleet-acp-${family}-${nativeId}`
    const mode = body?.mode === 'readonly' ? 'readonly' : 'continue'
    return {
      ok: true,
      importId: `imp-fixture-${nativeId}`,
      sessionId,
      reused: false,
      state: mode === 'readonly' ? 'imported' : 'live',
      mode,
      historyState: 'full',
      recovery: { level: mode === 'readonly' ? 'readonly' : 'L1a', resumedVia: mode === 'readonly' ? 'readonly' : 'session/resume', at: Date.now() },
      pendingHandoffContext: null,
    }
  }

  async getImport(importId) {
    return {
      ok: true,
      importId: String(importId ?? ''),
      sessionId: 'fleet-acp-claude-demo',
      state: 'live',
      mode: 'continue',
      historyState: 'full',
      recovery: { level: 'L1a', resumedVia: 'session/resume', at: Date.now() },
    }
  }

  async reconnectSession(sessionId) {
    return {
      ok: true,
      sessionId: String(sessionId ?? ''),
      state: 'live',
      level: 'L1a',
      resumedVia: 'session/resume',
      recovery: { level: 'L1a', resumedVia: 'session/resume', at: Date.now() },
      pendingHandoffContext: null,
    }
  }

  async probePreset(presetId) {
    return {
      ok: true,
      cached: false,
      presetId: String(presetId ?? ''),
      key: `fixture|0|[]`,
      capabilities: { loadSession: true, list: true, resume: true, resumeStrategy: 'acp-resume' },
      agentInfo: { name: String(presetId ?? 'fixture'), version: '1.0.0' },
      cachedAt: Date.now(),
    }
  }

  close() {
    this._listeners.clear()
  }
}

const FixtureAdapter = FixtureTransport
export { FixtureAdapter }
export default FixtureAdapter
