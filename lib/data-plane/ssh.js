import { repoFingerprint } from './local.js'
export class SshDataPlane {
  constructor({ target, pool, client = null } = {}) { this.kind = 'ssh'; this.target = target; this.pool = pool; this.client = client }
  async #request(method, params = {}) { if (this.client?.request) return this.client.request(method, params); return { ok: false, reason: 'remote-unsupported', error: 'remote-unsupported', status: 409 } }
  async git() { return { ok: false, error: 'remote-unsupported', reason: 'remote-unsupported', status: 409 } }
  async files() { return this.#request('files.list') }
  async worktrees() { return this.#request('worktree.list') }
  async transcripts(input = {}) { return this.#request('transcript.read', { ...input, offset: Number.isInteger(input.offset) ? input.offset : 0 }) }
  async metrics() { return this.#request('metrics.snapshot') }
  async repoFingerprint(remoteUrl) { return repoFingerprint(remoteUrl) }
}
