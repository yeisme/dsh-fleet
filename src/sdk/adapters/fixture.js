/**
 * Fleet client transports:
 *  - LiveTransport: single EventSource('/plugin/fleet/stream') + on-demand /frames, /screen, /act.
 *  - FixtureTransport: deterministic scenarios (`busy`, `blocked`, `calm`, `empty`, `offline`, `stale`)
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
        [blockedPane, donePane, workingPane, idlePane, shellPane],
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

    this._recomputeWritability()
    recomputeCountsAndWorkspaces(this._state)
    this._state.now = nowMs
    this._state.revision += 1
    this._notify()
    return { ok: true, pane: structuredClone(pane) }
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

  close() {
    this._listeners.clear()
  }
}

const FixtureAdapter = FixtureTransport
export { FixtureAdapter }
export default FixtureAdapter
