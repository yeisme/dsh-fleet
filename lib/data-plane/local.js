import { createHash } from 'node:crypto'
import { inspectGit, runGitAction } from '../fleet/git-inspector.js'
import { readFrames } from '../transcripts/index.js'

export function normalizeRemoteOrigin(value) {
  if (typeof value !== 'string' || value.trim() === '') return null
  let text = value.trim()
  try {
    if (text.includes('://')) { const url = new URL(text); text = url.hostname.toLowerCase() + url.pathname }
    else if (/^[^/@]+@[^:]+:.+$/.test(text)) { const at = text.indexOf('@'); const colon = text.indexOf(':', at); text = text.slice(at + 1, colon).toLowerCase() + text.slice(colon + 1) }
  } catch {}
  return text.replace(/^\/+/, '').replace(/\.git$/i, '').toLowerCase()
}
export function repoFingerprint(remoteUrl) { const normalized = normalizeRemoteOrigin(remoteUrl); return normalized ? createHash('sha1').update(normalized).digest('hex') : null }
export class LocalDataPlane {
  constructor({ cwd = process.cwd(), git = inspectGit, gitAction = runGitAction, frames = readFrames, herdr = null } = {}) { this.kind = 'local'; this.cwd = cwd; this.git = git; this.gitAction = gitAction; this.framesReader = frames; this.herdr = herdr }
  async files() { return { ok: true, machine: 'local' } }
  async worktrees() { return this.herdr?.request?.('worktree.list', {}) ?? { ok: true, worktrees: [] } }
  async transcripts(input = {}) { return this.framesReader(input) }
  async metrics() { return { ok: true, machine: 'local' } }
  async repoFingerprint(remoteUrl) { return repoFingerprint(remoteUrl) }
  async inspect(cwd = this.cwd, options = {}) { return this.git(cwd, options) }
  async action(cwd = this.cwd, input = {}, options = {}) { return this.gitAction(cwd, input, options) }
}
