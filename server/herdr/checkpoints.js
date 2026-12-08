/**
 * Per-Turn Git Checkpoints & Safe Rewind (`<dataDir>/checkpoints.json`).
 * Captures working-tree snapshots via temp `GIT_INDEX_FILE` (`read-tree HEAD` -> `add -A` -> `write-tree`)
 * with zero mutation to `git log`, `refs/*`, `git stash`, or real `.git/index`, large-repo circuit-breaker, and mandatory `pre-rewind` snapshot.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fleetDataDir, readJsonFailClosed, writeJsonAtomic } from '../config.js'
import { httpErr, invalidateGitSummaryCache } from './transport.js'
import { isContainedPath, LANE_ENV_FILE } from './worktree-env.js'

const execFileAsync = promisify(execFile)
const MAX_CHECKPOINTS_PER_UID = 20, MAX_STORED_UIDS = 100, RATE_WINDOW_MS = 1_000
const DEFAULT_CAPTURE_TIMEOUT_MS = 5_000, AUTO_CAPTURE_TIMEOUT_MS = 2_000
const DEFAULT_MAX_UNTRACKED_FILES = 500, DEFAULT_MAX_UNTRACKED_BYTES = 50 * 1024 * 1024
const TREE_OID_RE = /^[0-9a-f]{40}$/

const makeTempIndexPath = () => path.join(os.tmpdir(), `dsh-fleet-idx-${process.pid}-${randomUUID().slice(0, 12)}`)
const cleanupTempIndex = (tmpIdx) => { for (const p of [tmpIdx, `${tmpIdx}.lock`]) { try { fs.unlinkSync(p) } catch {} } }
const runGit = (cwd, args, { timeoutMs = 4_000, env = null } = {}) => execFileAsync('git', ['-C', cwd, ...args], {
  shell: false, timeout: Math.max(10, Math.trunc(timeoutMs)), killSignal: 'SIGKILL',
  maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', ...(env ? { env: { ...process.env, ...env } } : {}),
})

function scanUntrackedBudget(wtReal, porcelain, maxFiles, maxBytes, deadline) {
  let count = 0, bytes = 0
  const visit = (absPath) => {
    if (Date.now() > deadline || count > maxFiles || bytes > maxBytes) return false
    let st
    try { st = fs.lstatSync(absPath) } catch { return true }
    if (st.isSymbolicLink() || st.isFile()) { count += 1; bytes += st.size || 0; return count <= maxFiles && bytes <= maxBytes }
    if (st.isDirectory()) {
      let ents
      try { ents = fs.readdirSync(absPath, { withFileTypes: true }) } catch { return true }
      for (const ent of ents) if (ent.name !== '.git' && !visit(path.join(absPath, ent.name))) return false
    }
    return count <= maxFiles && bytes <= maxBytes
  }
  for (const entry of String(porcelain || '').split('\0')) {
    if (!entry.startsWith('?? ')) continue
    const rel = entry.slice(3)
    if (rel && rel !== '.git' && !rel.startsWith('.git/') && rel !== LANE_ENV_FILE && !visit(path.join(wtReal, rel))) return false
  }
  return true
}

function parseNumstat(text) {
  let filesChanged = 0, added = 0, removed = 0
  for (const line of String(text || '').split(/\r?\n/)) {
    const p = line.split('\t')
    if (p.length < 3) continue
    filesChanged += 1
    if (p[0] !== '-') added += Number(p[0]) || 0
    if (p[1] !== '-') removed += Number(p[1]) || 0
  }
  return { filesChanged, added, removed }
}

function isRemovableWorktreeFile(rootReal, rel) {
  if (!rel || rel.includes('\0') || rel.includes('..') || rel.includes('\\') || path.isAbsolute(rel)) return false
  if (rel === '.git' || rel.startsWith('.git/') || rel === LANE_ENV_FILE) return false
  const abs = path.resolve(rootReal, rel)
  if (!isContainedPath(rootReal, abs)) return false
  try {
    const parentReal = fs.realpathSync(path.dirname(abs))
    if (parentReal !== rootReal && !isContainedPath(rootReal, parentReal)) return false
  } catch { return false }
  return abs
}

export class CheckpointService {
  constructor({
    hub, dataDir = fleetDataDir(), logger = null, onRewound = null,
    captureTimeoutMs = DEFAULT_CAPTURE_TIMEOUT_MS, autoCaptureTimeoutMs = AUTO_CAPTURE_TIMEOUT_MS,
    maxUntrackedFiles = DEFAULT_MAX_UNTRACKED_FILES, maxUntrackedBytes = DEFAULT_MAX_UNTRACKED_BYTES,
  } = {}) {
    Object.assign(this, {
      hub, dataDir, logger, onRewound, captureTimeoutMs, autoCaptureTimeoutMs,
      maxUntrackedFiles, maxUntrackedBytes, filePath: path.join(dataDir, 'checkpoints.json'), rateMap: new Map(),
    })
    const res = readJsonFailClosed(this.filePath, { version: 1, byUid: {} })
    if (!res.ok) throw res.error
    this.byUid = new Map()
    for (const [uid, list] of Object.entries(res.data?.byUid && typeof res.data.byUid === 'object' ? res.data.byUid : {})) {
      if (uid && Array.isArray(list)) this.byUid.set(uid, list.slice(-MAX_CHECKPOINTS_PER_UID))
    }
  }

  _save() {
    while (this.byUid.size > MAX_STORED_UIDS) this.byUid.delete(this.byUid.keys().next().value)
    writeJsonAtomic(this.filePath, { version: 1, updatedAt: Date.now(), byUid: Object.fromEntries(this.byUid.entries()) })
  }

  _checkRate(uid, bucket) {
    const key = `${bucket}:${uid}`, now = Date.now()
    if (now - (this.rateMap.get(key) || 0) < RATE_WINDOW_MS) throw httpErr('操作过于频繁，请 1 秒后重试', 429, { code: 'rate_limited' })
    this.rateMap.set(key, now)
  }

  list(uid) {
    const clean = String(uid || '').trim()
    if (!clean) throw httpErr('Missing uid', 400, { code: 'missing_uid' })
    return [...(this.byUid.get(clean) || [])]
  }

  async _resolveLocalAgent(uid) {
    const clean = String(uid || '').trim()
    if (!clean) throw httpErr('Missing uid', 400, { code: 'missing_uid' })
    if (this.hub.state.agents.length === 0) await this.hub.getState().catch(() => {})
    const agent = this.hub.state.agents.find((a) => a.uid === clean) || null
    if (!agent) throw httpErr(`Agent not found: ${clean}`, 404, { code: 'agent_not_found' })
    if (agent.remote) throw httpErr('远程 SSH 主机暂不支持 Git 检查点', 400, { code: 'remote_checkpoints_unsupported' })
    if (!agent.cwd || !fs.existsSync(agent.cwd)) throw httpErr('Agent has no local working directory', 400, { code: 'missing_cwd' })
    return { agent, wtReal: fs.realpathSync(agent.cwd) }
  }

  async _snapshotTree(wtReal, { uid, trigger = 'manual', label = '', timeoutMs = this.captureTimeoutMs, deduplicate = true } = {}) {
    const deadline = Date.now() + Math.max(50, Number(timeoutMs) || this.captureTimeoutMs)
    const rem = () => deadline - Date.now()
    const skip = (reason) => ({ ok: true, skipped: true, reason, deduplicated: false, checkpoint: null, checkpoints: this.list(uid) })
    let headOid = '', branch = ''
    try {
      if (!(await runGit(wtReal, ['rev-parse', '--show-toplevel'], { timeoutMs: rem() })).stdout.trim()) return skip('not_git_repo')
      const [h, b] = await Promise.all([runGit(wtReal, ['rev-parse', '--verify', 'HEAD'], { timeoutMs: rem() }), runGit(wtReal, ['rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: rem() })])
      headOid = h.stdout.trim(); branch = b.stdout.trim()
      if (!TREE_OID_RE.test(headOid)) return skip('unborn_head')
      const st = await runGit(wtReal, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'], { timeoutMs: rem() })
      if (rem() <= 0 || !scanUntrackedBudget(wtReal, st.stdout, this.maxUntrackedFiles, this.maxUntrackedBytes, deadline)) return skip('repo_too_large_or_timeout')
    } catch (err) {
      return skip(err?.killed || err?.signal === 'SIGKILL' || rem() <= 0 ? 'repo_too_large_or_timeout' : 'not_git_repo')
    }

    const tmpIdx = makeTempIndexPath()
    let treeOid = '', stats = { filesChanged: 0, added: 0, removed: 0 }
    try {
      const gitEnv = { GIT_INDEX_FILE: tmpIdx }
      if (rem() <= 0) return skip('repo_too_large_or_timeout')
      await runGit(wtReal, ['read-tree', 'HEAD'], { timeoutMs: rem(), env: gitEnv })
      if (rem() <= 0) return skip('repo_too_large_or_timeout')
      await runGit(wtReal, ['add', '-A'], { timeoutMs: rem(), env: gitEnv })
      if (rem() <= 0) return skip('repo_too_large_or_timeout')
      treeOid = (await runGit(wtReal, ['write-tree'], { timeoutMs: rem(), env: gitEnv })).stdout.trim()
      if (!TREE_OID_RE.test(treeOid)) return skip('write_tree_failed')
      if (rem() > 20) stats = parseNumstat((await runGit(wtReal, ['diff', '--numstat', headOid, treeOid], { timeoutMs: rem() }).catch(() => ({ stdout: '' }))).stdout)
    } catch { return skip('repo_too_large_or_timeout') }
    finally { cleanupTempIndex(tmpIdx) }

    const existing = this.byUid.get(uid) || [], last = existing[existing.length - 1]
    if (deduplicate && last && last.cwd === wtReal && last.treeOid === treeOid && last.headOid === headOid) {
      return { ok: true, skipped: false, reason: null, deduplicated: true, checkpoint: last, checkpoints: [...existing] }
    }
    const cleanTrigger = trigger === 'pre-prompt' || trigger === 'pre-rewind' ? trigger : 'manual'
    const cp = {
      id: `cp_${randomUUID().slice(0, 10)}`, seq: (last?.seq || 0) + 1, uid, cwd: wtReal, branch, treeOid, headOid, trigger: cleanTrigger,
      label: String(label || (cleanTrigger === 'pre-prompt' ? '发送指令前自动快照' : cleanTrigger === 'pre-rewind' ? '回溯前安全快照' : '手动检查点')).trim().slice(0, 120),
      filesChanged: stats.filesChanged, added: stats.added, removed: stats.removed, createdAt: Date.now(),
    }
    const next = [...existing, cp].slice(-MAX_CHECKPOINTS_PER_UID)
    this.byUid.delete(uid); this.byUid.set(uid, next); this._save()
    return { ok: true, skipped: false, reason: null, deduplicated: false, checkpoint: cp, checkpoints: [...next] }
  }

  async capture({ uid, label = '', trigger = 'manual', origin = 'dsh-ui', timeoutMs } = {}) {
    this.hub.assertWritable(origin)
    const cleanUid = String(uid || '').trim()
    if (!cleanUid) throw httpErr('Missing uid', 400, { code: 'missing_uid' })
    this._checkRate(cleanUid, 'capture')
    const { wtReal } = await this._resolveLocalAgent(cleanUid)
    return this._snapshotTree(wtReal, { uid: cleanUid, trigger: trigger === 'pre-prompt' ? 'pre-prompt' : 'manual', label, timeoutMs: timeoutMs ?? this.captureTimeoutMs, deduplicate: true })
  }

  async captureAutoPrePrompt(agent, text = '') {
    try {
      if (!agent || agent.remote || !agent.cwd || !fs.existsSync(agent.cwd)) return null
      const label = String(text || '').trim().replace(/\s+/g, ' ').slice(0, 64) || '发送指令前自动快照'
      return await this._snapshotTree(fs.realpathSync(agent.cwd), { uid: agent.uid, trigger: 'pre-prompt', label, timeoutMs: this.autoCaptureTimeoutMs, deduplicate: true })
    } catch { return null }
  }

  async rewind({ uid, checkpointId, confirmed = false, origin = 'dsh-ui' } = {}) {
    this.hub.assertWritable(origin)
    if (confirmed !== true) throw httpErr('回溯检查点需要显式二次确认（confirmed: true）', 400, { code: 'confirmation_required' })
    const cleanUid = String(uid || '').trim(), cleanCpId = String(checkpointId || '').trim()
    if (!cleanUid) throw httpErr('Missing uid', 400, { code: 'missing_uid' })
    if (!cleanCpId) throw httpErr('Missing checkpointId', 400, { code: 'missing_checkpoint_id' })
    this._checkRate(cleanUid, 'rewind')
    const { agent, wtReal } = await this._resolveLocalAgent(cleanUid)
    const cp = (this.byUid.get(cleanUid) || []).find((c) => c.id === cleanCpId) || null
    if (!cp) throw httpErr(`Checkpoint not found: ${cleanCpId}`, 404, { code: 'checkpoint_not_found' })
    if (!TREE_OID_RE.test(String(cp.treeOid || ''))) throw httpErr('Invalid checkpoint tree OID', 400, { code: 'invalid_checkpoint' })
    let cpReal = cp.cwd
    try { cpReal = fs.realpathSync(cp.cwd) } catch {}
    if (cpReal !== wtReal) throw httpErr('当前工作目录与检查点目录不匹配', 409, { code: 'cwd_mismatch' })

    try {
      if ((await runGit(wtReal, ['cat-file', '-t', cp.treeOid], { timeoutMs: 3_000 })).stdout.trim() !== 'tree') throw new Error('not tree')
    } catch { throw httpErr('检查点对应的 Git 对象已被 GC 回收或不存在', 410, { code: 'checkpoint_gc_missing' }) }

    const safety = await this._snapshotTree(wtReal, { uid: cleanUid, trigger: 'pre-rewind', label: `回溯至 #${cp.seq} 前自动备份`, timeoutMs: this.captureTimeoutMs, deduplicate: false })
    if (safety.skipped || !safety.checkpoint) throw httpErr('回溯前安全快照失败，已中止回溯以防丢失当前改动', 409, { code: 'pre_rewind_snapshot_failed' })

    const tmpIdx = makeTempIndexPath(), removedFiles = []
    let topReal = wtReal
    try { const t = (await runGit(wtReal, ['rev-parse', '--show-toplevel'], { timeoutMs: 3_000 })).stdout.trim(); if (t) topReal = fs.realpathSync(t) } catch {}
    try {
      const gitEnv = { GIT_INDEX_FILE: tmpIdx }
      await runGit(topReal, ['read-tree', cp.treeOid], { timeoutMs: 8_000, env: gitEnv })
      await runGit(topReal, ['checkout-index', '-a', '-f'], { timeoutMs: 10_000, env: gitEnv })
      const [curOut, tgtOut] = await Promise.all([
        runGit(topReal, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { timeoutMs: 5_000 }),
        runGit(topReal, ['ls-tree', '-r', '-z', '--name-only', cp.treeOid], { timeoutMs: 5_000 }),
      ])
      const targetSet = new Set(tgtOut.stdout.split('\0').filter(Boolean))
      for (const rel of curOut.stdout.split('\0').filter(Boolean)) {
        if (targetSet.has(rel)) continue
        const abs = isRemovableWorktreeFile(topReal, rel)
        if (!abs) continue
        try {
          const lst = fs.lstatSync(abs)
          if (lst.isFile() || lst.isSymbolicLink()) {
            fs.unlinkSync(abs); removedFiles.push(rel)
            for (let dir = path.dirname(abs); dir && dir !== topReal && isContainedPath(topReal, dir); dir = path.dirname(dir)) {
              try { if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir); else break } catch { break }
            }
          }
        } catch {}
      }
      await runGit(topReal, ['reset', '--mixed', '--quiet', 'HEAD'], { timeoutMs: 5_000 }).catch(() => {})
    } finally { cleanupTempIndex(tmpIdx) }

    invalidateGitSummaryCache(agent.cwd, { id: 'local', remote: false })
    const diff = await this.hub.readDiff({ uid: cleanUid, file: '' })
    this.hub.refreshWatchedFrame?.(cleanUid)
    try { this.onRewound?.(cleanUid) } catch {}
    return { ok: true, rewoundTo: cp, safetyCheckpoint: safety.checkpoint, removedFiles, diff, checkpoints: this.list(cleanUid) }
  }
}
