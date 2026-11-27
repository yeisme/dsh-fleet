/**
 * Read-only Git workspace inspector for Fleet v2.
 * Uses `node:child_process` with `shell: false`, enforces a hard timeout and diff byte cap,
 * and never throws on non-git or missing directories.
 */
import { spawn as nodeSpawn } from 'node:child_process'

const DEFAULT_TIMEOUT_MS = 5000
const DEFAULT_MAX_DIFF_BYTES = 128 * 1024
const DEFAULT_MAX_META_BYTES = 512 * 1024

function emptyResult() {
  return {
    ok: true,
    isGit: false,
    branch: null,
    ahead: 0,
    behind: 0,
    clean: true,
    files: [],
    diff: '',
    truncated: false,
  }
}

function runGit(spawnFn, args, { cwd, timeoutMs, maxBytes }) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawnFn('git', args, { cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      resolve({ ok: false, code: -1, stdout: '', truncated: false })
      return
    }

    const chunks = []
    let bytes = 0
    let truncated = false
    let settled = false
    let killTimer = null

    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      clearTimeout(killTimer)
      resolve(result)
    }

    const timeoutTimer = setTimeout(() => {
      try { child.kill('SIGTERM') } catch { /* already exited */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* already exited */ }
      }, 1000)
      killTimer.unref?.()
      finish({ ok: false, code: -1, stdout: Buffer.concat(chunks).toString('utf8'), truncated })
    }, timeoutMs)
    timeoutTimer.unref?.()

    child.stdout?.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      if (bytes >= maxBytes) {
        truncated = true
        return
      }
      const remaining = maxBytes - bytes
      if (buf.length > remaining) {
        chunks.push(buf.subarray(0, remaining))
        bytes += remaining
        truncated = true
      } else {
        chunks.push(buf)
        bytes += buf.length
      }
    })

    // Drain stderr so the child never blocks on a full pipe.
    child.stderr?.on('data', () => {})

    child.once('error', () => {
      finish({ ok: false, code: -1, stdout: '', truncated: false })
    })

    child.once('close', (code) => {
      finish({
        ok: code === 0,
        code: typeof code === 'number' ? code : -1,
        stdout: Buffer.concat(chunks).toString('utf8'),
        truncated,
      })
    })
  })
}

function parseStatus(stdout) {
  let ahead = 0
  let behind = 0
  const files = []

  for (const rawLine of stdout.split(/\r?\n/)) {
    if (rawLine === '') continue
    if (rawLine.startsWith('## ')) {
      const aheadMatch = /\bahead (\d+)\b/.exec(rawLine)
      const behindMatch = /\bbehind (\d+)\b/.exec(rawLine)
      if (aheadMatch) ahead = Number(aheadMatch[1])
      if (behindMatch) behind = Number(behindMatch[1])
      continue
    }
    if (rawLine.length < 4) continue
    const x = rawLine[0]
    const y = rawLine[1]
    const rawPath = rawLine.slice(3).trim()
    const renameIdx = rawPath.indexOf(' -> ')
    const filePath = renameIdx !== -1 ? rawPath.slice(renameIdx + 4) : rawPath
    const untracked = x === '?' && y === '?'
    files.push({
      path: filePath,
      status: `${x}${y}`.trim() || 'M',
      staged: !untracked && x !== ' ',
      unstaged: !untracked && y !== ' ',
      untracked,
      added: 0,
      deleted: 0,
    })
  }

  return { ahead, behind, files }
}

function parseNumstat(stdout) {
  const stats = new Map()
  for (const line of stdout.split(/\r?\n/)) {
    if (line === '') continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const [rawAdded, rawDeleted, ...rest] = parts
    const filePath = rest.join('\t')
    const added = rawAdded === '-' ? 0 : (Number.parseInt(rawAdded, 10) || 0)
    const deleted = rawDeleted === '-' ? 0 : (Number.parseInt(rawDeleted, 10) || 0)
    stats.set(filePath, { added, deleted })
  }
  return stats
}

/**
 * Inspect git status, branch, ahead/behind, per-file numstat, and working-tree diff for `cwd`.
 * Never throws on non-git directories.
 */
export async function inspectGit(cwd, {
  spawn = nodeSpawn,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxDiffBytes = DEFAULT_MAX_DIFF_BYTES,
} = {}) {
  if (typeof cwd !== 'string' || cwd.trim() === '') return emptyResult()

  const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const safeMaxDiff = Number.isFinite(maxDiffBytes) && maxDiffBytes >= 0 ? Math.floor(maxDiffBytes) : DEFAULT_MAX_DIFF_BYTES

  const probe = await runGit(spawn, ['rev-parse', '--is-inside-work-tree'], {
    cwd,
    timeoutMs: safeTimeout,
    maxBytes: 1024,
  })
  if (!probe.ok || probe.stdout.trim() !== 'true') {
    return emptyResult()
  }

  const [branchRes, statusRes, numstatRes, diffRes] = await Promise.all([
    runGit(spawn, ['branch', '--show-current'], { cwd, timeoutMs: safeTimeout, maxBytes: 4096 }),
    runGit(spawn, ['status', '--porcelain=v1', '-b'], { cwd, timeoutMs: safeTimeout, maxBytes: DEFAULT_MAX_META_BYTES }),
    runGit(spawn, ['diff', '--numstat'], { cwd, timeoutMs: safeTimeout, maxBytes: DEFAULT_MAX_META_BYTES }),
    runGit(spawn, ['diff'], { cwd, timeoutMs: safeTimeout, maxBytes: safeMaxDiff }),
  ])

  const branchName = branchRes.ok ? branchRes.stdout.trim() : ''
  const branch = branchName !== '' ? branchName : null
  const { ahead, behind, files } = statusRes.ok ? parseStatus(statusRes.stdout) : { ahead: 0, behind: 0, files: [] }
  const numstat = numstatRes.ok ? parseNumstat(numstatRes.stdout) : new Map()

  const byPath = new Map(files.map((entry) => [entry.path, entry]))
  for (const [filePath, counts] of numstat) {
    const existing = byPath.get(filePath)
    if (existing) {
      existing.added = counts.added
      existing.deleted = counts.deleted
    } else {
      const added = {
        path: filePath,
        status: 'M',
        staged: false,
        unstaged: true,
        untracked: false,
        added: counts.added,
        deleted: counts.deleted,
      }
      files.push(added)
      byPath.set(filePath, added)
    }
  }

  return {
    ok: true,
    isGit: true,
    branch,
    ahead,
    behind,
    clean: files.length === 0,
    files,
    diff: diffRes.ok ? diffRes.stdout : '',
    truncated: diffRes.ok ? diffRes.truncated : false,
  }
}
