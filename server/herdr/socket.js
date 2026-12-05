/**
 * Local Herdr Unix socket client (`~/.config/herdr/herdr.sock`, Herdr protocol v22).
 * One-shot newline-delimited JSON RPC per connection (fast, zero child-process spawn overhead).
 * Strictly zero-write to DSH: NEVER touches DSH sessions or workspaces.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { normalizeAgentFamily } from '../../shared/attention.js'

const DEFAULT_TIMEOUT_MS = 4000
const MAX_ACTION_TEXT_BYTES = 64 * 1024
const ALLOWED_KEY_RE = /^(?:(?:ctrl|alt|shift|meta)\+)*[a-z0-9_+-]+$/i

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

export function normalizeSnapshotAgents(snapshot, { machineId = 'local', machineLabel = '本机', remote = false } = {}) {
  const s = snapshot?.snapshot || snapshot || {}
  const wsList = Array.isArray(s.workspaces) ? s.workspaces : []
  const wsNameById = new Map()
  for (const w of wsList) {
    const id = w?.id || w?.workspace_id
    const label = w?.name || w?.title || w?.label || ''
    if (id && label && label !== id) wsNameById.set(id, label)
  }

  const agents = Array.isArray(s.agents) ? s.agents : []
  const prefix = remote ? `ssh:${machineId}` : 'local'

  return agents
    .filter((a) => a && a.pane_id)
    .map((a) => {
      const paneId = String(a.pane_id)
      const family = normalizeAgentFamily(a.agent || a.display_agent)
      const cwd = String(a.foreground_cwd || a.cwd || '')
      const title = String(a.display_agent || a.terminal_title_stripped || a.agent || paneId).trim()
      const dirName = cwd ? path.basename(cwd.replace(/\/+$/, '')) || cwd : ''
      const wsLabel = wsNameById.get(a.workspace_id) || dirName || paneId
      return {
        uid: `${prefix}:${paneId}`,
        paneId,
        machineId,
        machineLabel,
        remote,
        workspaceId: a.workspace_id || null,
        workspaceName: wsLabel,
        tabId: a.tab_id || null,
        agent: String(a.agent || family),
        family,
        title,
        status: String(a.agent_status || 'idle'),
        cwd,
        revision: Number(a.revision ?? 0),
        completionSeq: Number(a.completion_seq ?? 0),
        stateChangeSeq: Number(a.state_change_seq ?? 0),
        focused: Boolean(a.focused),
        agentSession: a.agent_session || null,
      }
    })
}

export async function snapshotLocal({ socketPath = resolveHerdrSocketPath() } = {}) {
  const res = await callHerdrSocket('session.snapshot', {}, { socketPath })
  const agents = normalizeSnapshotAgents(res, { machineId: 'local', machineLabel: '本机', remote: false })
  return {
    machine: { id: 'local', label: '本机', remote: false, online: true, agentCount: agents.length },
    agents,
  }
}

export async function readLocalPaneScreen(paneId, { lines = 120, stripAnsi = false, socketPath = resolveHerdrSocketPath() } = {}) {
  const res = await callHerdrSocket('pane.read', {
    pane_id: paneId,
    source: 'recent',
    lines: Math.min(Math.max(10, Number(lines) || 120), 400),
    strip_ansi: Boolean(stripAnsi),
  }, { socketPath })
  return {
    paneId,
    text: String(res?.read?.text ?? res?.text ?? ''),
  }
}

export function validateActionPayload({ kind, text, keys }) {
  if (!['prompt', 'answer', 'keys'].includes(kind)) {
    throw Object.assign(new Error(`Invalid action kind: ${kind}`), { statusCode: 400 })
  }
  if (kind === 'prompt' || (kind === 'answer' && typeof text === 'string' && text.length > 0)) {
    const str = String(text ?? '')
    if (!str.trim()) throw Object.assign(new Error('Empty action text'), { statusCode: 400 })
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

  if (kind === 'prompt') {
    await callHerdrSocket('agent.prompt', { target: paneId, text: String(text), wait: false }, { socketPath })
    return { ok: true }
  }
  if (kind === 'keys') {
    await callHerdrSocket('pane.send_keys', { pane_id: paneId, keys: keys.map((k) => String(k).trim()) }, { socketPath })
    return { ok: true }
  }
  // kind === 'answer'
  if (Array.isArray(keys) && keys.length > 0) {
    await callHerdrSocket('pane.send_keys', { pane_id: paneId, keys: keys.map((k) => String(k).trim()) }, { socketPath })
  } else if (text) {
    await callHerdrSocket('pane.send_input', { pane_id: paneId, text: String(text), keys: ['enter'] }, { socketPath })
  }
  return { ok: true }
}
