/**
 * Multiplexed JSON-RPC 2.0 over stdio ACP client (`shell: false`).
 * Supports sharing one warm subprocess across multiple `acpSessionId` threads
 * with per-session update & permission routing and `session/load` replay isolation.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

const DEFAULT_RPC_TIMEOUT_MS = 30_000
const LOAD_IDLE_TIMEOUT_MS = 15_000
const LOAD_HARD_CAP_MS = 180_000

export class AcpRpcError extends Error {
  constructor(code, message, data) {
    super(message || `ACP RPC error ${code}`)
    this.name = 'AcpRpcError'
    this.code = code
    this.data = data
  }
}

export class AcpClient {
  constructor({ command, args = [], cwd = process.cwd(), env = {}, readOnly = false, logger = null } = {}) {
    this.command = command
    this.args = Array.isArray(args) ? args : []
    this.cwd = cwd
    this.env = env && typeof env === 'object' ? env : {}
    this.readOnly = Boolean(readOnly)
    this.logger = logger
    this.child = null
    this.nextId = 1
    this.pending = new Map()
    this.stdoutBuf = ''
    this.stderrTail = []
    this.closed = false
    this.initialized = null
    this._initPromise = null
    this.onUpdate = null
    this.onPermissionRequest = null
    this.onExit = null
    this.sessionUpdateHandlers = new Map()
    this.sessionPermissionHandlers = new Map()
    this.exitListeners = new Set()
    this.loadGuards = new Map()
  }

  get alive() { return Boolean(this.child && !this.closed && this.child.exitCode === null) }

  onSessionUpdate(sid, fn) {
    if (!sid || typeof fn !== 'function') return () => {}
    let set = this.sessionUpdateHandlers.get(sid)
    if (!set) { set = new Set(); this.sessionUpdateHandlers.set(sid, set) }
    set.add(fn)
    return () => { set.delete(fn); if (set.size === 0) this.sessionUpdateHandlers.delete(sid) }
  }

  onSessionPermission(sid, fn) {
    if (!sid || typeof fn !== 'function') return () => {}
    this.sessionPermissionHandlers.set(sid, fn)
    return () => { if (this.sessionPermissionHandlers.get(sid) === fn) this.sessionPermissionHandlers.delete(sid) }
  }

  addExitListener(fn) {
    if (typeof fn !== 'function') return () => {}
    this.exitListeners.add(fn)
    return () => this.exitListeners.delete(fn)
  }

  start() {
    if (this.child) return
    if (!this.command) throw new Error('AcpClient requires a command')
    const mergedEnv = { ...process.env, ...this.env }
    delete mergedEnv.NODE_OPTIONS
    this.child = spawn(this.command, this.args, { cwd: this.cwd, env: mergedEnv, shell: false, stdio: ['pipe', 'pipe', 'pipe'] })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk) => this._onStdout(chunk))
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk) => {
      for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) {
        this.stderrTail.push(line.slice(0, 400))
        if (this.stderrTail.length > 40) this.stderrTail.shift()
      }
    })
    const emitExit = (info) => {
      try { this.onExit?.(info) } catch {}
      for (const fn of [...this.exitListeners]) { try { fn(info) } catch {} }
    }
    this.child.on('error', (err) => { this._rejectAll(err); emitExit({ code: null, signal: null, error: err, stderr: this.stderrTail.join('\n') }) })
    this.child.on('exit', (code, signal) => {
      this.closed = true
      const tail = this.stderrTail.length ? `: ${this.stderrTail.slice(-3).join(' | ')}` : ''
      const err = new Error(`ACP process exited (code=${code}, signal=${signal})${tail}`)
      this._rejectAll(err)
      emitExit({ code, signal, error: code === 0 ? null : err, stderr: this.stderrTail.join('\n') })
    })
  }

  _onStdout(chunk) {
    this.stdoutBuf += chunk
    let idx
    while ((idx = this.stdoutBuf.indexOf('\n')) !== -1) {
      const line = this.stdoutBuf.slice(0, idx).trim()
      this.stdoutBuf = this.stdoutBuf.slice(idx + 1)
      if (!line) continue
      let msg
      try { msg = JSON.parse(line) } catch { continue }
      this._dispatch(msg)
    }
  }

  _dispatch(msg) {
    if (!msg || typeof msg !== 'object') return
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      entry.cleanup()
      if (msg.error) entry.reject(new AcpRpcError(msg.error.code, msg.error.message, msg.error.data))
      else entry.resolve(msg.result)
      return
    }
    if (msg.method && msg.id === undefined) {
      if (msg.method === 'session/update') {
        const params = msg.params || {}
        const sid = params.sessionId
        const guard = sid ? this.loadGuards.get(sid) : null
        if (guard) { guard.onActivity(); if (guard.mode === 'capture') guard.captured.push(params); return }
        const handlers = sid ? this.sessionUpdateHandlers.get(sid) : null
        if (handlers?.size) for (const fn of [...handlers]) { try { fn(params) } catch {} }
        if (typeof this.onUpdate === 'function') { try { this.onUpdate(params) } catch {} }
      }
      return
    }
    if (msg.method && msg.id !== undefined) void this._handleAgentRequest(msg.id, msg.method, msg.params || {})
  }

  async _handleAgentRequest(id, method, params) {
    try {
      if (method === 'session/request_permission') {
        const opts = Array.isArray(params?.options) ? params.options : []
        const rejectOpt = opts.find((o) => o?.kind === 'reject_once') || opts.find((o) => o?.kind === 'reject_always') || null
        if (this.readOnly) {
          return this._sendRaw({ jsonrpc: '2.0', id, result: { outcome: rejectOpt ? { outcome: 'selected', optionId: rejectOpt.optionId } : { outcome: 'cancelled' } } })
        }
        const handler = (params?.sessionId && this.sessionPermissionHandlers.get(params.sessionId)) || this.onPermissionRequest
        if (typeof handler === 'function') return this._sendRaw({ jsonrpc: '2.0', id, result: await handler(params) })
        return this._sendRaw({ jsonrpc: '2.0', id, result: { outcome: rejectOpt ? { outcome: 'selected', optionId: rejectOpt.optionId } : { outcome: 'cancelled' } } })
      }
      if (method === 'fs/read_text_file') {
        const content = await fs.readFile(this._confine(params?.path), 'utf8')
        let out = content
        if (Number.isInteger(params?.line) || Number.isInteger(params?.limit)) {
          const lines = content.split('\n')
          const start = Math.max(0, (params.line || 1) - 1)
          out = lines.slice(start, params.limit ? start + Math.max(1, params.limit) : lines.length).join('\n')
        }
        return this._sendRaw({ jsonrpc: '2.0', id, result: { content: out } })
      }
      if (method === 'fs/write_text_file') {
        if (this.readOnly) {
          return this._sendRaw({ jsonrpc: '2.0', id, error: { code: -32000, message: 'read-only ACP client forbids fs/write_text_file' } })
        }
        const target = this._confine(params?.path)
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(target, String(params?.content ?? ''), 'utf8')
        return this._sendRaw({ jsonrpc: '2.0', id, result: {} })
      }
      this._sendRaw({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not supported: ${method}` } })
    } catch (err) {
      this._sendRaw({ jsonrpc: '2.0', id, error: { code: -32000, message: String(err?.message ?? err) } })
    }
  }

  _confine(rawPath) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) throw new Error('missing file path')
    const root = path.resolve(this.cwd)
    const resolved = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(root, rawPath)
    const rel = path.relative(root, resolved)
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`path outside session workspace: ${rawPath}`)
    return resolved
  }

  _sendRaw(payload) {
    if (!this.child?.stdin?.writable) throw new Error('ACP stdin is not writable')
    this.child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8')
  }

  request(method, params = {}, { timeoutMs = DEFAULT_RPC_TIMEOUT_MS, hardCapMs = null, onRegister = null } = {}) {
    this.start()
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      let idleTimer = null, hardTimer = null
      const cleanup = () => { if (idleTimer) clearTimeout(idleTimer); if (hardTimer) clearTimeout(hardTimer) }
      const fail = (msg) => { if (!this.pending.has(id)) return; this.pending.delete(id); cleanup(); reject(new Error(msg)) }
      const resetIdle = () => { if (idleTimer) clearTimeout(idleTimer); if (timeoutMs > 0) idleTimer = setTimeout(() => fail(`ACP ${method} timed out after ${timeoutMs}ms`), timeoutMs) }
      resetIdle()
      if (hardCapMs > 0) hardTimer = setTimeout(() => fail(`ACP ${method} exceeded hard cap ${hardCapMs}ms`), hardCapMs)
      this.pending.set(id, { resolve, reject, cleanup, resetIdle })
      onRegister?.({ id, resetIdle })
      try { this._sendRaw({ jsonrpc: '2.0', id, method, params }) } catch (err) { this.pending.delete(id); cleanup(); reject(err) }
    })
  }

  notify(method, params = {}) { if (this.alive) this._sendRaw({ jsonrpc: '2.0', method, params }) }
  _rejectAll(err) { for (const e of this.pending.values()) { e.cleanup(); e.reject(err) } this.pending.clear() }

  async initialize({ timeoutMs = 15_000 } = {}) {
    if (this.initialized) return this.initialized
    if (this._initPromise) return this._initPromise
    this._initPromise = this.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'dsh-fleet', title: 'DSH Fleet', version: '0.7.1' },
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: !this.readOnly }, terminal: false },
    }, { timeoutMs }).then((res) => (this.initialized = res || {})).finally(() => { this._initPromise = null })
    return this._initPromise
  }

  sessionNew({ cwd = this.cwd, mcpServers = [], _meta = null } = {}) { return this.request('session/new', _meta ? { cwd, mcpServers, _meta } : { cwd, mcpServers }) }
  sessionList({ cwd, cursor } = {}) { return this.request('session/list', { ...(cwd ? { cwd } : {}), ...(cursor ? { cursor } : {}) }, { timeoutMs: 15_000 }) }
  sessionResume({ sessionId, cwd = this.cwd, mcpServers = [] }) { return this.request('session/resume', { sessionId, cwd, mcpServers }) }
  sessionPrompt({ sessionId, prompt }) { return this.request('session/prompt', { sessionId, prompt: Array.isArray(prompt) ? prompt : [{ type: 'text', text: String(prompt ?? '') }] }, { timeoutMs: 0 }) }
  sessionCancel({ sessionId }) { this.notify('session/cancel', { sessionId }) }
  sessionSetModel({ sessionId, modelId }) { return this.request('session/set_model', { sessionId, modelId }, { timeoutMs: 15_000 }) }
  sessionSetMode({ sessionId, modeId }) { return this.request('session/set_mode', { sessionId, modeId }, { timeoutMs: 15_000 }) }
  sessionSetConfigOption({ sessionId, configId, value }) { return this.request('session/set_config_option', { sessionId, configId, value }, { timeoutMs: 15_000 }) }

  async sessionLoad({ sessionId, cwd = this.cwd, mcpServers = [], replayMode = 'suppress', idleTimeoutMs = LOAD_IDLE_TIMEOUT_MS, hardCapMs = LOAD_HARD_CAP_MS }) {
    const captured = []
    let resetIdleFn = () => {}
    this.loadGuards.set(sessionId, { mode: replayMode === 'capture' ? 'capture' : 'suppress', captured, onActivity: () => resetIdleFn() })
    try {
      const result = await this.request('session/load', { sessionId, cwd, mcpServers }, { timeoutMs: idleTimeoutMs, hardCapMs, onRegister: ({ resetIdle }) => { resetIdleFn = resetIdle } })
      return { result: result || {}, replayedUpdates: captured }
    } finally { this.loadGuards.delete(sessionId) }
  }

  async close() {
    if (this.closed) return
    this.closed = true
    this._rejectAll(new Error('ACP client closed'))
    const child = this.child
    this.child = null
    if (!child) return
    try { child.stdin?.end() } catch {}
    await new Promise((resolve) => {
      let done = false
      const fin = () => { if (!done) { done = true; resolve() } }
      child.once('exit', fin)
      try { child.kill('SIGTERM') } catch {}
      setTimeout(() => { try { if (child.exitCode === null) child.kill('SIGKILL') } catch {}; fin() }, 800).unref?.()
    })
  }
}
