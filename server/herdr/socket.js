/**
 * Local Herdr Unix socket client (`~/.config/herdr/herdr.sock`, Herdr protocol v22).
 * One-shot newline-delimited JSON RPC per connection (fast, zero child-process spawn overhead).
 * Strictly zero-write to DSH: NEVER touches DSH sessions or workspaces.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { normalizeAgentFamily } from '../../shared/attention.js'

const execFileAsync = promisify(execFile)
const DEFAULT_TIMEOUT_MS = 4000
const MAX_ACTION_TEXT_BYTES = 64 * 1024
const ALLOWED_KEY_RE = /^(?:(?:ctrl|alt|shift|meta)\+)*[a-z0-9_+-]+$/i
export const ALLOWED_INTEGRATIONS = Object.freeze(['antigravity-cli', 'claude', 'codex', 'opencode', 'pi', 'cursor'])
export const ALLOWED_AGENT_KINDS = Object.freeze(['agy', 'claude', 'codex', 'pi', 'opencode', 'cursor', 'shell'])

export function resolveHerdrSocketPath(env = process.env) {
  if (env?.HERDR_SOCKET && env.HERDR_SOCKET.trim()) return env.HERDR_SOCKET.trim()
  return path.join(os.homedir(), '.config/herdr/herdr.sock')
}

export function callHerdrSocket(method, params = {}, { socketPath = resolveHerdrSocketPath(), timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(socketPath)) {
      reject(Object.assign(new Error('Herdr daemon socket not found'), { code: 'HERDR_OFFLINE' }))
      return
    }
    const conn = net.createConnection(socketPath)
    let buf = ''
    let settled = false
    const done = (err, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { conn.destroy() } catch {}
      if (err) reject(err)
      else resolve(val)
    }
    const timer = setTimeout(() => {
      done(Object.assign(new Error(`Herdr socket ${method} timed out`), { code: 'HERDR_TIMEOUT' }))
    }, timeoutMs)

    conn.on('connect', () => {
      conn.write(`${JSON.stringify({ id: '1', method, params })}\n`, 'utf8')
    })
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        try {
          const msg = JSON.parse(line)
          if (msg.error) {
            done(Object.assign(new Error(msg.error.message || msg.error.code || 'Herdr RPC error'), { code: msg.error.code }))
          } else {
            done(null, msg.result)
          }
        } catch (err) {
          done(err)
        }
      }
    })
    conn.on('end', () => {
      if (settled) return
      const line = buf.trim().split('\n')[0]
      if (!line) return done(new Error('Empty response from Herdr socket'))
      try {
        const msg = JSON.parse(line)
        if (msg.error) done(new Error(msg.error.message || 'Herdr RPC error'))
        else done(null, msg.result)
      } catch (err) {
        done(err)
      }
    })
    conn.on('error', (err) => done(err))
  })
}

export function normalizeSnapshotWorkspaces(snapshot, { machineId = 'local', machineLabel = '本机', remote = false } = {}) {
  const s = snapshot?.snapshot || snapshot || {}
  const wsList = Array.isArray(s.workspaces) ? s.workspaces : []
  const prefix = remote ? `ssh:${machineId}` : 'local'
  return wsList
    .filter((w) => w && (w.workspace_id || w.id))
    .map((w) => {
      const workspaceId = String(w.workspace_id || w.id)
      const wt = w.worktree && typeof w.worktree === 'object' ? w.worktree : null
      const rawLabel = w.label || w.name || w.title || ''
      const label = rawLabel && rawLabel !== workspaceId
        ? String(rawLabel)
        : (wt?.repo_name || workspaceId)
      return {
        uid: `${prefix}:ws:${workspaceId}`,
        workspaceId,
        machineId,
        machineLabel,
        remote,
        label,
        number: Number(w.number ?? 0),
        focused: Boolean(w.focused),
        paneCount: Number(w.pane_count ?? 0),
        tabCount: Number(w.tab_count ?? 0),
        agentStatus: String(w.agent_status || 'unknown'),
        worktree: wt ? {
          repoKey: String(wt.repo_key || ''),
          repoName: String(wt.repo_name || ''),
          repoRoot: String(wt.repo_root || ''),
          checkoutPath: String(wt.checkout_path || ''),
          isLinkedWorktree: Boolean(wt.is_linked_worktree),
        } : null,
      }
    })
}

export function normalizeSnapshotAgents(snapshot, { machineId = 'local', machineLabel = '本机', remote = false } = {}) {
  const s = snapshot?.snapshot || snapshot || {}
  const wsList = Array.isArray(s.workspaces) ? s.workspaces : []
  const wsInfoById = new Map()
  for (const w of wsList) {
    const id = w?.workspace_id || w?.id
    const label = w?.label || w?.name || w?.title || ''
    if (id) {
      wsInfoById.set(id, {
        label: label && label !== id ? String(label) : '',
        worktree: w.worktree || null,
      })
    }
  }

  const agents = Array.isArray(s.agents) ? s.agents : []
  const panes = Array.isArray(s.panes) ? s.panes : []
  const prefix = remote ? `ssh:${machineId}` : 'local'
  const seenPanes = new Set()

  const out = agents
    .filter((a) => a && a.pane_id)
    .map((a) => {
      const paneId = String(a.pane_id)
      seenPanes.add(paneId)
      const family = normalizeAgentFamily(a.agent || a.display_agent)
      const cwd = String(a.foreground_cwd || a.cwd || '')
      const title = String(a.name || a.display_agent || a.terminal_title_stripped || a.agent || paneId).trim()
      const dirName = cwd ? path.basename(cwd.replace(/\/+$/, '')) || cwd : ''
      const wsInfo = wsInfoById.get(a.workspace_id)
      const wsLabel = wsInfo?.label || dirName || paneId
      const terminalId = a.terminal_id ? String(a.terminal_id) : ''
      const agentSession = a.agent_session || null
      return {
        uid: `${prefix}:${paneId}`,
        paneId,
        terminalId,
        bindingKey: `${machineId}|${paneId}|${terminalId}|${agentSession?.value || ''}`,
        machineId,
        machineLabel,
        remote,
        workspaceId: a.workspace_id || null,
        workspaceName: wsLabel,
        worktree: wsInfo?.worktree ? {
          repoName: String(wsInfo.worktree.repo_name || ''),
          checkoutPath: String(wsInfo.worktree.checkout_path || ''),
          isLinkedWorktree: Boolean(wsInfo.worktree.is_linked_worktree),
        } : null,
        tabId: a.tab_id || null,
        agent: String(a.agent || family),
        name: a.name ? String(a.name) : null,
        family,
        title,
        status: String(a.agent_status || 'idle'),
        cwd,
        revision: Number(a.revision ?? 0),
        completionSeq: Number(a.completion_seq ?? 0),
        stateChangeSeq: Number(a.state_change_seq ?? 0),
        focused: Boolean(a.focused),
        agentSession,
        isShell: false,
      }
    })

  // Also include non-agent shell panes when Herdr snapshot provides `panes`
  for (const p of panes) {
    if (!p?.pane_id || seenPanes.has(String(p.pane_id))) continue
    const paneId = String(p.pane_id)
    const cwd = String(p.foreground_cwd || p.cwd || '')
    const dirName = cwd ? path.basename(cwd.replace(/\/+$/, '')) || cwd : ''
    const wsInfo = wsInfoById.get(p.workspace_id)
    const terminalId = p.terminal_id ? String(p.terminal_id) : ''
    out.push({
      uid: `${prefix}:${paneId}`,
      paneId,
      terminalId,
      bindingKey: `${machineId}|${paneId}|${terminalId}|`,
      machineId,
      machineLabel,
      remote,
      workspaceId: p.workspace_id || null,
      workspaceName: wsInfo?.label || dirName || paneId,
      worktree: wsInfo?.worktree ? {
        repoName: String(wsInfo.worktree.repo_name || ''),
        checkoutPath: String(wsInfo.worktree.checkout_path || ''),
        isLinkedWorktree: Boolean(wsInfo.worktree.is_linked_worktree),
      } : null,
      tabId: p.tab_id || null,
      agent: 'shell',
      name: p.label ? String(p.label) : null,
      family: 'custom',
      title: String(p.label || p.terminal_title_stripped || `Shell · ${dirName || paneId}`).trim(),
      status: 'idle',
      cwd,
      revision: Number(p.revision ?? 0),
      completionSeq: 0,
      stateChangeSeq: 0,
      focused: Boolean(p.focused),
      agentSession: null,
      isShell: true,
    })
  }

  return out
}

export async function snapshotLocal({ socketPath = resolveHerdrSocketPath() } = {}) {
  const res = await callHerdrSocket('session.snapshot', {}, { socketPath })
  const agents = normalizeSnapshotAgents(res, { machineId: 'local', machineLabel: '本机', remote: false })
  const workspaces = normalizeSnapshotWorkspaces(res, { machineId: 'local', machineLabel: '本机', remote: false })
  return {
    machine: { id: 'local', label: '本机', remote: false, online: true, agentCount: agents.length },
    agents,
    workspaces,
  }
}

export async function readLocalPaneScreen(paneId, { lines = 120, source = 'visible', stripAnsi = false, socketPath = resolveHerdrSocketPath() } = {}) {
  const safeSource = source === 'recent' || source === 'visible' || source === 'recent_unwrapped' ? source : 'visible'
  const res = await callHerdrSocket('pane.read', {
    pane_id: paneId,
    source: safeSource,
    lines: Math.min(Math.max(10, Number(lines) || 120), 400),
    strip_ansi: Boolean(stripAnsi),
  }, { socketPath })
  const readObj = res?.read || res || {}
  return {
    paneId,
    text: String(readObj.text ?? ''),
    revision: typeof readObj.revision === 'number' ? readObj.revision : null,
    source: String(readObj.source || safeSource),
    truncated: Boolean(readObj.truncated),
  }
}

export function validateActionPayload({ kind, text, keys }) {
  if (!['prompt', 'answer', 'keys', 'text'].includes(kind)) {
    throw Object.assign(new Error(`Invalid action kind: ${kind}`), { statusCode: 400 })
  }
  if (kind === 'prompt' || kind === 'text' || (kind === 'answer' && typeof text === 'string' && text.length > 0)) {
    const str = String(text ?? '')
    if (kind === 'prompt' && !str.trim()) throw Object.assign(new Error('Empty action text'), { statusCode: 400 })
    if (kind === 'text' && str.length === 0) throw Object.assign(new Error('Empty keyboard text'), { statusCode: 400 })
    if (Buffer.byteLength(str, 'utf8') > MAX_ACTION_TEXT_BYTES) {
      throw Object.assign(new Error('Action text exceeds 64KB cap'), { statusCode: 413 })
    }
  }
  if (kind === 'keys' || (kind === 'answer' && Array.isArray(keys))) {
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > 16) {
      throw Object.assign(new Error('Invalid keys array'), { statusCode: 400 })
    }
    for (const k of keys) {
      const s = String(k || '').trim()
      if (!s || !ALLOWED_KEY_RE.test(s)) {
        throw Object.assign(new Error(`Unsafe key chord: ${s}`), { statusCode: 400 })
      }
    }
  }
}

export async function executeLocalAction({ paneId, kind, text, keys, expectRevision, socketPath = resolveHerdrSocketPath() }) {
  validateActionPayload({ kind, text, keys })

  if (expectRevision !== undefined && expectRevision !== null) {
    const snap = await snapshotLocal({ socketPath })
    const target = snap.agents.find((a) => a.paneId === paneId)
    if (!target) {
      throw Object.assign(new Error(`Pane not found: ${paneId}`), { statusCode: 404 })
    }
    if (Number(expectRevision) !== target.revision) {
      throw Object.assign(new Error('Pane revision changed; refresh and retry'), {
        statusCode: 409,
        code: 'revision_conflict',
        currentRevision: target.revision,
      })
    }
  }

  // Omit `wait` field per Herdr v22 schema (wait expects options object or omitted)
  if (kind === 'prompt') {
    await callHerdrSocket('agent.prompt', { target: paneId, text: String(text) }, { socketPath })
    return { ok: true }
  }
  if (kind === 'text') {
    await callHerdrSocket('pane.send_text', { pane_id: paneId, text: String(text) }, { socketPath })
    return { ok: true }
  }
  if (kind === 'keys') {
    await callHerdrSocket('pane.send_keys', { pane_id: paneId, keys: keys.map((k) => String(k).trim()) }, { socketPath })
    return { ok: true }
  }
  if (Array.isArray(keys) && keys.length > 0) {
    await callHerdrSocket('pane.send_keys', { pane_id: paneId, keys: keys.map((k) => String(k).trim()) }, { socketPath })
  } else if (text) {
    await callHerdrSocket('pane.send_input', { pane_id: paneId, text: String(text), keys: ['enter'] }, { socketPath })
  }
  return { ok: true }
}

/**
 * Native Herdr management helpers over Unix socket / CLI (`shell: false`).
 */
export function normalizeIntegrationItem(x) {
  if (!x || typeof x !== 'object') return null
  const id = String(x.label || x.id || x.name || x.target || '').trim().toLowerCase().replace(/_/g, '-')
  if (!ALLOWED_INTEGRATIONS.includes(id)) return null
  const rawState = String(x.state || x.status || 'unknown').trim().toLowerCase()
  const status = rawState === 'not installed' ? 'not_installed' : rawState
  return {
    id,
    target: x.target ? String(x.target) : id.replace(/-/g, '_'),
    command: x.command ? String(x.command) : null,
    available: x.available !== false,
    status,
    version: x.version ? String(x.version) : null,
    path: x.path ? String(x.path) : null,
  }
}

export async function listLocalIntegrations({ socketPath = resolveHerdrSocketPath() } = {}) {
  // Prefer protocol `integration.list`, fall back to `herdr integration status`
  try {
    const res = await callHerdrSocket('integration.list', {}, { socketPath })
    const list = Array.isArray(res?.integrations) ? res.integrations : (Array.isArray(res) ? res : null)
    if (list) {
      const normalized = list.map(normalizeIntegrationItem).filter(Boolean)
      if (normalized.length > 0) return normalized
    }
  } catch {}

  try {
    const { stdout } = await execFileAsync('herdr', ['integration', 'status'], { timeout: 4000, encoding: 'utf8' })
    const out = []
    for (const line of stdout.split(/\r?\n/)) {
      const m = line.match(/^([a-z0-9-]+)(?:\s+\([^)]+\))?:\s+(current|outdated|not installed)(?:\s+\((v?\d+)\))?(?:\s+\(([^)]+)\))?/i)
      if (!m) continue
      const id = m[1].toLowerCase()
      if (!ALLOWED_INTEGRATIONS.includes(id)) continue
      const rawStatus = m[2].toLowerCase()
      out.push({
        id,
        status: rawStatus === 'not installed' ? 'not_installed' : rawStatus,
        version: m[3] || null,
        path: m[4] || null,
      })
    }
    return out
  } catch {
    return []
  }
}

export async function installLocalIntegration(id) {
  const clean = String(id || '').trim().toLowerCase()
  if (!ALLOWED_INTEGRATIONS.includes(clean)) {
    throw Object.assign(new Error(`Unsupported Herdr integration: ${clean}`), { statusCode: 400 })
  }
  const { stdout, stderr } = await execFileAsync('herdr', ['integration', 'install', clean], {
    timeout: 15_000,
    encoding: 'utf8',
  })
  return { ok: true, id: clean, output: (stdout || stderr || '').trim().slice(0, 400) }
}

export async function renameLocalPane({ paneId, name, isAgent = true, socketPath = resolveHerdrSocketPath() }) {
  const clean = String(name || '').trim().slice(0, 64)
  if (!clean) throw Object.assign(new Error('Name cannot be empty'), { statusCode: 400 })
  if (isAgent) {
    try {
      await callHerdrSocket('agent.rename', { target: paneId, name: clean }, { socketPath })
      return { ok: true }
    } catch {}
  }
  await callHerdrSocket('pane.rename', { pane_id: paneId, label: clean }, { socketPath })
  return { ok: true }
}

export async function focusLocalPane({ paneId, socketPath = resolveHerdrSocketPath() }) {
  try {
    await callHerdrSocket('agent.focus', { target: paneId }, { socketPath })
  } catch {
    await callHerdrSocket('pane.focus', { pane_id: paneId }, { socketPath })
  }
  return { ok: true }
}

export async function closeLocalPane({ paneId, socketPath = resolveHerdrSocketPath() }) {
  await callHerdrSocket('pane.close', { pane_id: paneId }, { socketPath })
  return { ok: true }
}

export async function createLocalAgentFlow({
  kind = 'agy',
  name = '',
  cwd = '',
  workspaceId = '',
  createWorktree = false,
  branch = '',
  baseRef = '',
  initialPrompt = '',
  splitFromPaneId = '',
  socketPath = resolveHerdrSocketPath(),
}) {
  const cleanKind = String(kind || 'agy').toLowerCase()
  if (!ALLOWED_AGENT_KINDS.includes(cleanKind)) {
    throw Object.assign(new Error(`Unsupported agent kind: ${cleanKind}`), { statusCode: 400 })
  }

  const steps = []
  let targetWorkspaceId = workspaceId || null
  let targetPaneId = null

  if (createWorktree) {
    if (!cwd || !branch.trim()) {
      throw Object.assign(new Error('新建 Worktree 需要提供仓库路径与分支名'), { statusCode: 400 })
    }
    const wtParams = {
      cwd: path.resolve(cwd),
      branch: branch.trim(),
      ...(baseRef.trim() ? { base: baseRef.trim() } : {}),
      ...(name.trim() ? { label: name.trim() } : {}),
      focus: false,
    }
    const wtRes = await callHerdrSocket('worktree.create', wtParams, { socketPath, timeoutMs: 15_000 })
    targetWorkspaceId = wtRes?.workspace?.workspace_id || wtRes?.workspace_id || null
    targetPaneId = wtRes?.root_pane?.pane_id || wtRes?.pane?.pane_id || wtRes?.pane_id || null
    steps.push({ step: 'worktree.create', ok: true, workspaceId: targetWorkspaceId, paneId: targetPaneId })
  } else if (splitFromPaneId) {
    const splitRes = await callHerdrSocket('pane.split', {
      pane_id: splitFromPaneId,
      direction: 'right',
      ...(cwd ? { cwd: path.resolve(cwd) } : {}),
      focus: false,
    }, { socketPath, timeoutMs: 8000 })
    targetPaneId = splitRes?.pane?.pane_id || splitRes?.pane_id || null
    steps.push({ step: 'pane.split', ok: true, paneId: targetPaneId })
  } else {
    const wsRes = await callHerdrSocket('workspace.create', {
      ...(cwd ? { cwd: path.resolve(cwd) } : {}),
      ...(name.trim() ? { label: name.trim() } : {}),
      focus: false,
    }, { socketPath, timeoutMs: 8000 })
    targetWorkspaceId = wsRes?.workspace?.workspace_id || wsRes?.workspace_id || null
    targetPaneId = wsRes?.root_pane?.pane_id || wsRes?.pane?.pane_id || null
    steps.push({ step: 'workspace.create', ok: true, workspaceId: targetWorkspaceId, paneId: targetPaneId })
  }

  if (!targetPaneId) {
    throw Object.assign(new Error('Herdr 未返回新建窗格 ID'), { statusCode: 500 })
  }

  // Plain shell stops cleanly right after pane/worktree creation (`shell` is not an agent kind)
  if (cleanKind === 'shell') {
    return { ok: true, state: 'completed', workspaceId: targetWorkspaceId, paneId: targetPaneId, steps }
  }

  // Brief settle for interactive shell prompt before `agent.start`
  await new Promise((r) => setTimeout(r, 450))
  const agentName = (name.trim() || `${cleanKind}-${Date.now().toString(36).slice(-4)}`).replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 32)
  try {
    await callHerdrSocket('agent.start', {
      name: agentName,
      kind: cleanKind,
      pane_id: targetPaneId,
      timeout_ms: 25_000,
    }, { socketPath, timeoutMs: 30_000 })
    steps.push({ step: 'agent.start', ok: true, agentName, kind: cleanKind })
  } catch (err) {
    // Preserve created worktree/pane receipt so user can continue from this step!
    steps.push({ step: 'agent.start', ok: false, error: String(err?.message ?? err) })
    return {
      ok: false,
      state: 'partial',
      workspaceId: targetWorkspaceId,
      paneId: targetPaneId,
      steps,
      error: `窗格已创建（${targetPaneId}），但启动 ${cleanKind} 失败：${String(err?.message ?? err)}`,
    }
  }

  if (initialPrompt && initialPrompt.trim()) {
    try {
      await callHerdrSocket('agent.prompt', { target: targetPaneId, text: initialPrompt.trim() }, { socketPath, timeoutMs: 10_000 })
      steps.push({ step: 'agent.prompt', ok: true })
    } catch (err) {
      steps.push({ step: 'agent.prompt', ok: false, error: String(err?.message ?? err) })
    }
  }

  return { ok: true, state: 'completed', workspaceId: targetWorkspaceId, paneId: targetPaneId, agentName, steps }
}
