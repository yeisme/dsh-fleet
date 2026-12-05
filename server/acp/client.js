/**
 * Clean JSON-RPC 2.0 over stdio ACP client (`shell: false`).
 *
 * Key protocol invariants:
 * - `session/load` supports `replayMode: 'capture' | 'suppress'` so historical `session/update`
 *   notifications emitted before `session/load` returns NEVER duplicate into live assistant turns.
 * - `session/load` timeout resets on every incoming `session/update` (15s idle, 180s hard cap).
 * - Agent-initiated requests (`session/request_permission`, `fs/*`) always receive a well-formed response.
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
  constructor({ command, args = [], cwd = process.cwd(), env = {}, logger = null } = {}) {
    this.command = command
    this.args = Array.isArray(args) ? args : []
    this.cwd = cwd
    this.env = env && typeof env === 'object' ? env : {}
    this.logger = logger

    this.child = null
    this.nextId = 1
    this.pending = new Map() // id -> { resolve, reject, timer, resetTimer? }
    this.stdoutBuf = ''
    this.stderrTail = []
    this.closed = false
    this.initialized = null

    this.onUpdate = null
    this.onPermissionRequest = null
    this.onExit = null

    // Per-session replay isolation during `session/load`.
    this.loadGuards = new Map() // acpSessionId -> { mode: 'capture'|'suppress', captured: [], onActivity: () => void }
  }

  get alive() {
    return Boolean(this.child && !this.closed && this.child.exitCode === null)
  }

  start() {
    if (this.child) return
    if (!this.command) throw new Error('AcpClient requires a command')
    const mergedEnv = { ...process.env, ...this.env }
    delete mergedEnv.NODE_OPTIONS

    this.child = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: mergedEnv,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk) => this._onStdout(chunk))

    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk) => {
      const lines = String(chunk).split(/\r?\n/).filter(Boolean)
      for (const line of lines) {
        this.stderrTail.push(line.slice(0, 400))
        if (this.stderrTail.length > 40) this.stderrTail.shift()
      }
    })

    this.child.on('error', (err) => {
      this._rejectAll(err)
      this.onExit?.({ code: null, signal: null, error: err, stderr: this.stderrTail.join('\n') })
    })

    this.child.on('exit', (code, signal) => {
      this.closed = true
      const err = new Error(`ACP process exited (code=${code}, signal=${signal})${this.stderrTail.length ? `: ${this.stderrTail.slice(-3).join(' | ')}` : ''}`)
      this._rejectAll(err)
      this.onExit?.({ code, signal, error: code === 0 ? null : err, stderr: this.stderrTail.join('\n') })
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
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      this._dispatch(msg)
    }
  }

  _dispatch(msg) {
    if (!msg || typeof msg !== 'object') return

    // Response to our outbound request
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      entry.cleanup()
      if (msg.error) {
        entry.reject(new AcpRpcError(msg.error.code, msg.error.message, msg.error.data))
      } else {
        entry.resolve(msg.result)
      }
      return
    }

    // Inbound agent notification
    if (msg.method && msg.id === undefined) {
      if (msg.method === 'session/update') {
        const params = msg.params || {}
        const sid = params.sessionId
        const guard = sid ? this.loadGuards.get(sid) : null
        if (guard) {
          guard.onActivity()
          if (guard.mode === 'capture') guard.captured.push(params)
          return
        }
        try {
          this.onUpdate?.(params)
        } catch (err) {
          this.logger?.warn?.('[dsh-fleet:acp] onUpdate error: %s', String(err?.message ?? err))
        }
      }
      return
    }

    // Inbound agent request expecting a response
    if (msg.method && msg.id !== undefined) {
      void this._handleAgentRequest(msg.id, msg.method, msg.params || {})
    }
  }

  async _handleAgentRequest(id, method, params) {
    try {
      if (method === 'session/request_permission') {
        if (typeof this.onPermissionRequest === 'function') {
          const result = await this.onPermissionRequest(params)
          this._sendRaw({ jsonrpc: '2.0', id, result })
          return
        }
        const options = Array.isArray(params?.options) ? params.options : []
        const rejectOpt = options.find((o) => String(o.kind || '').includes('reject')) || options[options.length - 1]
        const outcome = rejectOpt ? { outcome: 'selected', optionId: rejectOpt.optionId } : { outcome: 'cancelled' }
        this._sendRaw({ jsonrpc: '2.0', id, result: { outcome } })
        return
      }

      if (method === 'fs/read_text_file') {
        const target = this._resolveConfinedPath(params?.path)
        const content = await fs.readFile(target, 'utf8')
        let out = content
        if (Number.isInteger(params?.line) || Number.isInteger(params?.limit)) {
          const lines = content.split('\n')
          const start = Math.max(0, (params.line || 1) - 1)
          const end = params.limit ? start + Math.max(1, params.limit) : lines.length
          out = lines.slice(start, end).join('\n')
        }
        this._sendRaw({ jsonrpc: '2.0', id, result: { content: out } })
        return
      }

      if (method === 'fs/write_text_file') {
        const target = this._resolveConfinedPath(params?.path)
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(target, String(params?.content ?? ''), 'utf8')
        this._sendRaw({ jsonrpc: '2.0', id, result: {} })
        return
      }

      this._sendRaw({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not supported: ${method}` } })
    } catch (err) {
      this._sendRaw({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: String(err?.message ?? err) },
      })
    }
  }

  _resolveConfinedPath(rawPath) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) throw new Error('missing file path')
    const resolved = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(this.cwd, rawPath)
    const root = path.resolve(this.cwd)
    const rel = path.relative(root, resolved)
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`path outside session workspace: ${rawPath}`)
    }
    return resolved
  }

  _sendRaw(payload) {
    if (!this.child?.stdin?.writable) {
      throw new Error('ACP stdin is not writable')
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8')
  }

  request(method, params = {}, { timeoutMs = DEFAULT_RPC_TIMEOUT_MS, hardCapMs = null, onRegister = null } = {}) {
    this.start()
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      let idleTimer = null
      let hardTimer = null
      const cleanup = () => {
        if (idleTimer) clearTimeout(idleTimer)
        if (hardTimer) clearTimeout(hardTimer)
      }
      const failTimeout = (msg) => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        cleanup()
        reject(new Error(msg))
      }
      const resetIdle = () => {
        if (idleTimer) clearTimeout(idleTimer)
        if (timeoutMs > 0) {
          idleTimer = setTimeout(() => failTimeout(`ACP ${method} timed out after ${timeoutMs}ms`), timeoutMs)
        }
      }
      resetIdle()
      if (hardCapMs && hardCapMs > 0) {
        hardTimer = setTimeout(() => failTimeout(`ACP ${method} exceeded hard cap ${hardCapMs}ms`), hardCapMs)
      }
      this.pending.set(id, { resolve, reject, cleanup, resetIdle })
      onRegister?.({ id, resetIdle })
      try {
        this._sendRaw({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        this.pending.delete(id)
        cleanup()
        reject(err)
      }
    })
  }

  notify(method, params = {}) {
    if (!this.alive) return
    this._sendRaw({ jsonrpc: '2.0', method, params })
  }

  _rejectAll(err) {
    for (const [, entry] of this.pending.entries()) {
      entry.cleanup()
      entry.reject(err)
    }
    this.pending.clear()
  }

  async initialize({ timeoutMs = 15_000 } = {}) {
    if (this.initialized) return this.initialized
    const result = await this.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'dsh-fleet', title: 'DSH Fleet', version: '0.2.0' },
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: false,
      },
    }, { timeoutMs })
    this.initialized = result || {}
    return this.initialized
  }

  async sessionNew({ cwd = this.cwd, mcpServers = [] } = {}) {
    return this.request('session/new', { cwd, mcpServers }, { timeoutMs: 30_000 })
  }

  async sessionList({ cwd, cursor } = {}) {
    const params = {}
    if (cwd) params.cwd = cwd
    if (cursor) params.cursor = cursor
    return this.request('session/list', params, { timeoutMs: 15_000 })
  }

  async sessionResume({ sessionId, cwd = this.cwd, mcpServers = [] }) {
    return this.request('session/resume', { sessionId, cwd, mcpServers }, { timeoutMs: 30_000 })
  }

  async sessionLoad({
    sessionId,
    cwd = this.cwd,
    mcpServers = [],
    replayMode = 'suppress',
    idleTimeoutMs = LOAD_IDLE_TIMEOUT_MS,
    hardCapMs = LOAD_HARD_CAP_MS,
  }) {
    const captured = []
    let resetIdleFn = () => {}
    this.loadGuards.set(sessionId, {
      mode: replayMode === 'capture' ? 'capture' : 'suppress',
      captured,
      onActivity: () => resetIdleFn(),
    })
    try {
      const result = await this.request(
        'session/load',
        { sessionId, cwd, mcpServers },
        {
          timeoutMs: idleTimeoutMs,
          hardCapMs,
          onRegister: ({ resetIdle }) => { resetIdleFn = resetIdle },
        },
      )
      return { result: result || {}, replayedUpdates: captured }
    } finally {
      this.loadGuards.delete(sessionId)
    }
  }

  async sessionPrompt({ sessionId, prompt }) {
    const blocks = Array.isArray(prompt) ? prompt : [{ type: 'text', text: String(prompt ?? '') }]
    return this.request('session/prompt', { sessionId, prompt: blocks }, { timeoutMs: 0 })
  }

  sessionCancel({ sessionId }) {
    this.notify('session/cancel', { sessionId })
  }

  async sessionSetModel({ sessionId, modelId }) {
    return this.request('session/set_model', { sessionId, modelId }, { timeoutMs: 15_000 })
  }

  async sessionSetMode({ sessionId, modeId }) {
    return this.request('session/set_mode', { sessionId, modeId }, { timeoutMs: 15_000 })
  }

  async sessionSetConfigOption({ sessionId, configId, value }) {
    return this.request('session/set_config_option', { sessionId, configId, value }, { timeoutMs: 15_000 })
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
      let settled = false
      const done = () => { if (!settled) { settled = true; resolve() } }
      child.once('exit', done)
      try { child.kill('SIGTERM') } catch {}
      setTimeout(() => {
        try { if (child.exitCode === null) child.kill('SIGKILL') } catch {}
        done()
      }, 800)
    })
  }
}
