import os from 'node:os'
import nodeFs from 'node:fs'
import path from 'node:path'
import { runProcess } from '../core/proc.js'

const DEFAULT_PERSIST_SEC = 300
const DEFAULT_DIR_MODE = 0o700

function resultOk(result) { return result?.ok === true || result?.code === 0 }
function expandHome(home, value) { return value.replace(/^~/, home) }

export class SshMux {
  #home
  #platform
  #run
  #sshBin
  #persistSec
  #fs
  #uid
  #dir
  #enabled = true
  #reason = null
  #masters = new Map()

  constructor({ home = os.homedir(), platform = process.platform, run = runProcess, sshBin = 'ssh', persistSec = DEFAULT_PERSIST_SEC, fs = nodeFs, uid = process.getuid?.() } = {}) {
    this.#home = typeof home === 'string' && home ? home : os.homedir()
    this.#platform = platform
    this.#run = typeof run === 'function' ? run : runProcess
    this.#sshBin = typeof sshBin === 'string' && sshBin ? sshBin : 'ssh'
    this.#persistSec = Number.isFinite(persistSec) && persistSec > 0 ? Math.floor(persistSec) : DEFAULT_PERSIST_SEC
    this.#fs = fs ?? nodeFs
    this.#uid = Number.isInteger(uid) ? uid : process.getuid?.()
    this.#dir = path.join(this.#home, '.dsh', 'fleet', 'ssh')
  }

  ensureDir() {
    if (this.#platform === 'win32') { this.#enabled = false; this.#reason = 'unsupported-platform'; return false }
    try {
      this.#fs.mkdirSync(this.#dir, { recursive: true, mode: DEFAULT_DIR_MODE })
      this.#fs.chmodSync(this.#dir, DEFAULT_DIR_MODE)
      const stat = this.#fs.lstatSync(this.#dir)
      if (!stat.isDirectory() || (this.#uid !== undefined && this.#uid !== null && stat.uid !== this.#uid)) {
        this.#enabled = false; this.#reason = 'control-dir-unsafe'; return false
      }
      this.#enabled = true
      this.#reason = null
      return true
    } catch {
      this.#enabled = false
      this.#reason = 'control-dir-unsafe'
      return false
    }
  }

  controlPath() {
    if (!this.#enabled || this.#platform === 'win32') return null
    const value = path.join(this.#dir, '%C')
    if (Buffer.byteLength(value) > 100) return null
    return value
  }

  args(target, purpose = 'exec') {
    if (typeof target !== 'string' || target.length === 0) throw new TypeError('target is required')
    const p = String(purpose)
    const control = this.controlPath()
    if (p === 'probe' || p === 'tunnel' || !control) {
      if (p === 'interactive') return ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'ControlMaster=no', '-o', `ControlPath=${control ?? 'none'}`]
      return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ControlMaster=no', '-o', 'ControlPath=none']
    }
    if (p === 'interactive') return ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'ControlMaster=no', '-o', `ControlPath=${control}`]
    return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'ControlMaster=auto', '-o', `ControlPath=${control}`, '-o', `ControlPersist=${this.#persistSec}s`]
  }

  async check(target) {
    const control = this.controlPath()
    if (!control) return { alive: false, pid: null }
    const result = await this.#run([this.#sshBin, '-O', 'check', '-o', `ControlPath=${control}`, target], { shell: false, timeoutMs: 5000 })
    const text = `${result?.stdout ?? ''} ${result?.stderr ?? ''}`
    const pid = Number(text.match(/pid[= ](\d+)/i)?.[1] ?? text.match(/master running (pid (\d+))/i)?.[1] ?? NaN)
    const state = { alive: resultOk(result), pid: Number.isInteger(pid) ? pid : null, checkedAt: Date.now(), target }
    this.#masters.set(target, state)
    return { alive: state.alive, pid: state.pid }
  }

  async warm(target, { timeoutMs = 4000 } = {}) {
    const control = this.controlPath()
    if (!control) return { ok: false, alive: false, reused: false, reason: this.#reason ?? 'control-disabled' } // hard-rule-ignore
    const current = await this.check(target)
    if (current.alive) return { ok: true, alive: true, reused: true, pid: current.pid }
    const result = await this.#run([this.#sshBin, '-o', 'ControlMaster=yes', '-o', `ControlPersist=${this.#persistSec}s`, '-o', 'BatchMode=yes', '-o', `ControlPath=${control}`, '-fN', target], { shell: false, timeoutMs })
    const checked = await this.check(target)
    return { ok: resultOk(result) && checked.alive, alive: checked.alive, reused: false, pid: checked.pid, code: result?.code ?? null }
  }

  async exit(target) {
    const control = this.controlPath()
    if (!control) return { ok: false, closed: false }
    const result = await this.#run([this.#sshBin, '-O', 'exit', '-o', `ControlPath=${control}`, target], { shell: false, timeoutMs: 5000 })
    this.#masters.delete(target)
    return { ok: resultOk(result), closed: resultOk(result), code: result?.code ?? null }
  }

  stats() {
    const masters = [...this.#masters.entries()].map(([target, value]) => ({ label: target, target, alive: value.alive, pid: value.pid, checkedAt: value.checkedAt }))
    return { enabled: this.#enabled && this.controlPath() !== null, dir: '~/.dsh/fleet/ssh', persistSec: this.#persistSec, ...(this.#reason ? { reason: this.#reason } : {}), masters }
  }
}
