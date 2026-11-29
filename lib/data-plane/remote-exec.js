import { createHash } from 'node:crypto'
import { runProcess, shellSingleQuote } from '../core/proc.js'
import { assertValidSshTarget } from '../herdr/machines.js'
import { SshMux } from './ssh-mux.js'
import { RemoteCache } from './remote-cache.js'
const DEFAULTS = Object.freeze({ maxConcurrency: 3, maxQueue: 32, timeoutMs: 15000 })
const RETRY_DELAYS = Object.freeze([250, 750])
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function normalizeHost(host) { assertValidSshTarget(host); return host }
export function repoFingerprint(remoteUrl) {
  if (typeof remoteUrl !== 'string' || remoteUrl.trim() === '') return null
  let value = remoteUrl.trim()
  try { if (value.includes('://')) { const url = new URL(value); value = url.hostname.toLowerCase() + url.pathname } else if (/^[^/@]+@[^:]+:.+$/.test(value)) { const at = value.indexOf('@'); const colon = value.indexOf(':', at); value = value.slice(at + 1, colon).toLowerCase() + '/' + value.slice(colon + 1) } } catch {}
  value = value.replace(/^\/+/, '').replace(/\.git$/i, '').toLowerCase()
  return createHash('sha1').update(value).digest('hex')
}
export class RemoteBusyError extends Error { constructor(host) { super('remote host is busy'); this.name = 'RemoteBusyError'; this.status = 429; this.reason = 'remote-busy'; this.host = host } }
export class RemoteExecPool {
  #run; #platform; #sshBin; #limits; #hosts = new Map(); #caps = new Map(); #mux; #cache
  constructor({ run = runProcess, platform = process.platform, sshBin = 'ssh', maxConcurrency = DEFAULTS.maxConcurrency, maxQueue = DEFAULTS.maxQueue, timeoutMs = DEFAULTS.timeoutMs, mux = null, cache = null, remoteCache = null } = {}) {
    this.#run = run; this.#platform = platform; this.#sshBin = sshBin; this.#mux = mux ?? new SshMux({ platform, sshBin, run }); this.#cache = cache ?? remoteCache ?? new RemoteCache(); this.#limits = { maxConcurrency: platform === 'win32' ? 1 : Math.max(1, maxConcurrency), maxQueue: Math.max(0, maxQueue), timeoutMs }
  }
  #state(host) { let state = this.#hosts.get(host); if (!state) { state = { active: 0, queue: [] }; this.#hosts.set(host, state) } return state }
  #enqueue(host, task) { const state = this.#state(host); if (state.active >= this.#limits.maxConcurrency && state.queue.length >= this.#limits.maxQueue) return Promise.reject(new RemoteBusyError(host)); return new Promise((resolve, reject) => { state.queue.push({ task, resolve, reject }); this.#drain(host) }) }
  async #drain(host) { const state = this.#state(host); while (state.active < this.#limits.maxConcurrency && state.queue.length) { const item = state.queue.shift(); state.active += 1; Promise.resolve().then(item.task).then(item.resolve, item.reject).finally(() => { state.active -= 1; this.#drain(host) }) } }
  sshArgs(target, extra = []) {
    assertValidSshTarget(target)
    const remoteCmd = Array.isArray(extra) && extra[0] === '--' ? extra.slice(1) : extra
    return [...this.#mux.args(target, 'exec'), '--', target, ...remoteCmd]
  }
  exec(target, argv, { stdin = '', timeoutMs = this.#limits.timeoutMs, retries = 2 } = {}) {
    const host = normalizeHost(target); if (!Array.isArray(argv) || argv.some((part) => typeof part !== 'string')) return Promise.reject(new TypeError('argv must be string[]'))
    return this.#enqueue(host, async () => { let result; const attempts = Math.max(0, Math.min(RETRY_DELAYS.length, Number.isInteger(retries) ? retries : 2)); for (let attempt = 0; attempt <= attempts; attempt += 1) { const command = [this.#sshBin, ...this.sshArgs(host, argv)]; const options = { stdin, timeoutMs, shell: false }; options.includes = (needle) => command.includes(needle) || command.includes('-o') && command.some((part) => part.includes(String(needle))); result = await this.#run(command, options); if (result?.ok === true || result?.code !== 255 || attempt === attempts) return result; await sleep(RETRY_DELAYS[attempt]) } return result })
  }
  runScript(target, interpreter, script, args = [], options = {}) { if (typeof interpreter !== 'string' || interpreter === '' || typeof script !== 'string') return Promise.reject(new TypeError('interpreter and script are required')); return this.exec(target, ['--', interpreter, '-', ...args.map(shellSingleQuote)], { ...options, stdin: script }) }
  async capabilities(target, { force = false } = {}) {
    const host = normalizeHost(target); if (!force && this.#caps.has(host)) return this.#caps.get(host)
    const result = await this.exec(host, ['--', 'sh', '-lc', 'uname -s; command -v python3 || true; command -v git || true; command -v herdr || true; herdr --version 2>/dev/null || true'], { timeoutMs: 8000 })
    const lines = String(result.stdout ?? '').split(/\r?\n/)
    const caps = { os: lines[0] || null, python3: Boolean(lines[1]), git: Boolean(lines[2]), herdr: Boolean(lines[3]), herdrPath: lines[3] || null, herdrVersion: lines[4] || null, controlPath: this.#mux.controlPath() !== null, windowsFallback: this.#platform === 'win32', ok: result.ok === true }
    this.#caps.set(host, caps); return caps
  }
  async resetPool(target) { const host = normalizeHost(target); const result = await this.#mux.exit(host); this.#caps.delete(host); this.#cache.invalidate('caps:' + host); return { ok: result.ok === true, code: result.code ?? null } }
  stats(target) { const state = this.#state(normalizeHost(target)); return { active: state.active, queued: state.queue.length, maxConcurrency: this.#limits.maxConcurrency } }
  muxStats() { return this.#mux.stats() }
  cacheStats() { return this.#cache.stats() }
  get mux() { return this.#mux }
  get cache() { return this.#cache }
}
export { shellSingleQuote }
