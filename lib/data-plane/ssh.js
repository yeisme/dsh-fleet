import { repoFingerprint } from './local.js'
import { RemoteCache } from './remote-cache.js'
import { shellSingleQuote } from '../core/proc.js'

const MAX_PATCH_BYTES = 128 * 1024
const GIT_SUMMARY_TTL_MS = 15_000
const GIT_SUMMARY_SWR_MS = 30_000
const GIT_PATCH_TTL_MS = 30_000
const GIT_PATCH_SWR_MS = 60_000
const DEFAULT_GIT_TIMEOUT_MS = 10_000

function isSafePathArg(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) return false
  return true
}

function isSafeRelativeFile(value) {
  if (!isSafePathArg(value)) return false
  const trimmed = value.trim()
  if (trimmed.startsWith('-') || trimmed.startsWith('/')) return false
  const segments = trimmed.split(/[\\/]+/)
  if (segments.some((seg) => seg === '..')) return false
  return true
}

export function parsePorcelainV2Z(raw) {
  const text = typeof raw === 'string' ? raw : ''
  const tokens = text.split('\0')
  let branch = null
  let head = null
  let ahead = 0
  let behind = 0
  const files = []

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (!token) continue
    if (token.startsWith('# ')) {
      if (token.startsWith('# branch.oid ')) {
        const oid = token.slice('# branch.oid '.length).trim()
        head = oid && oid !== '(initial)' ? oid : 'unborn'
      } else if (token.startsWith('# branch.head ')) {
        const name = token.slice('# branch.head '.length).trim()
        branch = name && name !== '(detached)' ? name : null
      } else if (token.startsWith('# branch.ab ')) {
        const match = /\+(\d+)\s+-(\d+)/.exec(token)
        if (match) {
          ahead = Number.parseInt(match[1], 10) || 0
          behind = Number.parseInt(match[2], 10) || 0
        }
      }
      continue
    }

    if (token.startsWith('1 ')) {
      // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      const parts = token.split(' ')
      if (parts.length < 9) continue
      const xy = parts[1] || '..'
      const filePath = parts.slice(8).join(' ')
      files.push({
        path: filePath,
        indexStatus: xy[0] ?? '.',
        worktreeStatus: xy[1] ?? '.',
        staged: xy[0] !== '.' && xy[0] !== ' ',
        unstaged: xy[1] !== '.' && xy[1] !== ' ',
        untracked: false,
        added: 0,
        deleted: 0,
        binary: false,
      })
      continue
    }

    if (token.startsWith('2 ')) {
      // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>\0
      const parts = token.split(' ')
      if (parts.length < 10) continue
      const xy = parts[1] || '..'
      const filePath = parts.slice(9).join(' ')
      const origPath = tokens[i + 1] ?? null
      i += 1
      files.push({
        path: filePath,
        origPath,
        indexStatus: xy[0] ?? '.',
        worktreeStatus: xy[1] ?? '.',
        staged: xy[0] !== '.' && xy[0] !== ' ',
        unstaged: xy[1] !== '.' && xy[1] !== ' ',
        untracked: false,
        added: 0,
        deleted: 0,
        binary: false,
      })
      continue
    }

    if (token.startsWith('u ')) {
      // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
      const parts = token.split(' ')
      if (parts.length < 11) continue
      const xy = parts[1] || 'UU'
      const filePath = parts.slice(10).join(' ')
      files.push({
        path: filePath,
        indexStatus: xy[0] ?? 'U',
        worktreeStatus: xy[1] ?? 'U',
        staged: true,
        unstaged: true,
        untracked: false,
        conflicted: true,
        added: 0,
        deleted: 0,
        binary: false,
      })
      continue
    }

    if (token.startsWith('? ')) {
      const filePath = token.slice(2)
      files.push({
        path: filePath,
        indexStatus: '?',
        worktreeStatus: '?',
        staged: false,
        unstaged: true,
        untracked: true,
        added: 0,
        deleted: 0,
        binary: false,
      })
    }
  }

  return { branch, head, ahead, behind, files }
}

export function parseDiffNumstat(raw) {
  const text = typeof raw === 'string' ? raw : ''
  const map = new Map()
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue
    const tab1 = line.indexOf('\t')
    if (tab1 < 0) continue
    const tab2 = line.indexOf('\t', tab1 + 1)
    if (tab2 < 0) continue
    const addStr = line.slice(0, tab1).trim()
    const delStr = line.slice(tab1 + 1, tab2).trim()
    const filePath = line.slice(tab2 + 1)
    if (!filePath) continue
    const binary = addStr === '-' || delStr === '-'
    const added = binary ? 0 : (Number.parseInt(addStr, 10) || 0)
    const deleted = binary ? 0 : (Number.parseInt(delStr, 10) || 0)
    const prev = map.get(filePath)
    if (prev) {
      prev.added += added
      prev.deleted += deleted
      prev.binary = prev.binary || binary
    } else {
      map.set(filePath, { added, deleted, binary })
    }
  }
  return map
}

export class SshDataPlane {
  #cache

  constructor({ target, pool, client = null, cache = null } = {}) {
    this.kind = 'ssh'
    this.target = target
    this.pool = pool
    this.client = client
    this.#cache = cache ?? pool?.cache ?? new RemoteCache()
  }

  get cache() { return this.#cache }

  async #request(method, params = {}) {
    if (this.client?.request) return this.client.request(method, params)
    return { ok: false, reason: 'remote-unsupported', error: 'remote-unsupported', status: 409 }
  }

  async #probeGitFingerprint(cwd, timeoutMs) {
    const qCwd = shellSingleQuote(cwd)
    const probeScript = [
      `d=$(git -C ${qCwd} rev-parse --git-dir 2>/dev/null) || exit 2`,
      `h=$(git -C ${qCwd} rev-parse HEAD 2>/dev/null || echo unborn)`,
      `case "$d" in /*) idx="$d/index" ;; *) idx=${qCwd}"/$d/index" ;; esac`,
      'm=$(stat -c %Y "$idx" 2>/dev/null || stat -f %m "$idx" 2>/dev/null || echo 0)',
      'printf "%s\\n%s\\n%s\\n" "$d" "$h" "$m"',
    ].join('; ')
    const res = await this.pool.exec(this.target, ['--', 'sh', '-c', probeScript], { timeoutMs, retries: 1 })
    if (!res?.ok) {
      const stderr = String(res?.stderr ?? '')
      if (res?.code === 2 || /not a git repository/i.test(stderr)) {
        return { isGit: false, gitDir: null, head: null, indexMtime: '0' }
      }
      return {
        isGit: null,
        error: /command not found|not found/i.test(stderr) ? 'git-unavailable' : 'remote-git-failed',
        stderr,
        code: res?.code ?? null,
      }
    }
    const lines = String(res.stdout ?? '').split(/\r?\n/)
    const gitDir = (lines[0] || '').trim() || '.git'
    const head = (lines[1] || '').trim() || 'unborn'
    const indexMtime = (lines[2] || '').trim() || '0'
    return { isGit: true, gitDir, head, indexMtime }
  }

  /**
   * Inspect remote Git status + numstat, or fetch a single-file diff patch on demand.
   * Cached in `RemoteCache` by `(host, cwd, HEAD, index mtime)`.
   */
  async git(cwdOrInput = {}, maybeOptions = {}) {
    const input = typeof cwdOrInput === 'string'
      ? { ...maybeOptions, cwd: cwdOrInput }
      : (cwdOrInput && typeof cwdOrInput === 'object' ? cwdOrInput : {})

    const cwd = typeof input.cwd === 'string' ? input.cwd.trim() : ''
    const file = input.file ?? null
    const force = input.force === true
    const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
      ? Math.floor(input.timeoutMs)
      : DEFAULT_GIT_TIMEOUT_MS

    if (!this.target || !this.pool || typeof this.pool.exec !== 'function') {
      return { ok: false, error: 'remote-unavailable', reason: 'remote-unavailable', status: 503 }
    }
    if (!isSafePathArg(cwd)) {
      return { ok: false, error: 'invalid-cwd', reason: 'invalid-cwd', status: 400 }
    }
    if (file !== null && !isSafeRelativeFile(file)) {
      return { ok: false, error: 'invalid-file', reason: 'invalid-file', status: 400 }
    }

    const probe = await this.#probeGitFingerprint(cwd, timeoutMs)
    if (probe.isGit === false) {
      return {
        ok: true,
        isGit: false,
        remote: true,
        target: this.target,
        cwd,
        branch: null,
        head: null,
        ahead: 0,
        behind: 0,
        files: [],
        summary: { total: 0, added: 0, deleted: 0 },
      }
    }
    if (probe.isGit !== true) {
      return {
        ok: false,
        error: probe.error ?? 'remote-git-failed',
        reason: probe.error ?? 'remote-git-failed',
        status: 502,
      }
    }

    const { head, indexMtime } = probe
    const qCwd = shellSingleQuote(cwd)

    if (file !== null) {
      const patchKey = `git-patch:${this.target}:${cwd}:${head}:${indexMtime}:${file}`
      if (force) this.#cache.invalidate(patchKey)
      const beforeHits = this.#cache.getStats().hits
      const result = await this.#cache.get(
        patchKey,
        async () => {
          const qFile = shellSingleQuote(file)
          const diffRes = await this.pool.exec(
            this.target,
            ['--', 'git', '-C', qCwd, 'diff', '--', qFile],
            { timeoutMs, retries: 1 },
          )
          if (!diffRes?.ok) {
            return {
              ok: false,
              error: 'remote-git-diff-failed',
              reason: 'remote-git-diff-failed',
              status: 502,
            }
          }
          const rawPatch = String(diffRes.stdout ?? '')
          const truncated = Buffer.byteLength(rawPatch, 'utf8') > MAX_PATCH_BYTES
          const patch = truncated
            ? Buffer.from(rawPatch, 'utf8').subarray(0, MAX_PATCH_BYTES).toString('utf8')
            : rawPatch
          return {
            ok: true,
            isGit: true,
            remote: true,
            target: this.target,
            cwd,
            head,
            indexMtime,
            file,
            patch,
            truncated,
          }
        },
        {
          ttlMs: GIT_PATCH_TTL_MS,
          swrMs: GIT_PATCH_SWR_MS,
          tags: [`git:${this.target}:${cwd}`],
        },
      )
      const cached = this.#cache.getStats().hits > beforeHits
      return { ...result, cached }
    }

    const summaryKey = `git:${this.target}:${cwd}:${head}:${indexMtime}`
    if (force) this.#cache.invalidate(summaryKey)
    const beforeHits = this.#cache.getStats().hits

    const report = await this.#cache.get(
      summaryKey,
      async () => {
        const [statusRes, numstatRes] = await Promise.all([
          this.pool.exec(
            this.target,
            ['--', 'git', '-C', qCwd, 'status', '--porcelain=v2', '--branch', '-z'],
            { timeoutMs, retries: 1 },
          ),
          this.pool.exec(
            this.target,
            ['--', 'git', '-C', qCwd, 'diff', '--numstat'],
            { timeoutMs, retries: 1 },
          ),
        ])

        if (!statusRes?.ok) {
          return {
            ok: false,
            error: 'remote-git-status-failed',
            reason: 'remote-git-status-failed',
            status: 502,
          }
        }

        const parsed = parsePorcelainV2Z(statusRes.stdout ?? '')
        const numstats = numstatRes?.ok ? parseDiffNumstat(numstatRes.stdout ?? '') : new Map()

        let totalAdded = 0
        let totalDeleted = 0
        const seen = new Set()
        for (const entry of parsed.files) {
          seen.add(entry.path)
          const stat = numstats.get(entry.path)
          if (stat) {
            entry.added = stat.added
            entry.deleted = stat.deleted
            entry.binary = stat.binary
            totalAdded += stat.added
            totalDeleted += stat.deleted
          }
        }
        for (const [filePath, stat] of numstats.entries()) {
          if (seen.has(filePath)) continue
          parsed.files.push({
            path: filePath,
            indexStatus: '.',
            worktreeStatus: 'M',
            staged: false,
            unstaged: true,
            untracked: false,
            added: stat.added,
            deleted: stat.deleted,
            binary: stat.binary,
          })
          totalAdded += stat.added
          totalDeleted += stat.deleted
        }

        return {
          ok: true,
          isGit: true,
          remote: true,
          target: this.target,
          cwd,
          branch: parsed.branch,
          head: parsed.head ?? head,
          indexMtime,
          ahead: parsed.ahead,
          behind: parsed.behind,
          files: parsed.files,
          summary: {
            total: parsed.files.length,
            added: totalAdded,
            deleted: totalDeleted,
          },
        }
      },
      {
        ttlMs: GIT_SUMMARY_TTL_MS,
        swrMs: GIT_SUMMARY_SWR_MS,
        tags: [`git:${this.target}:${cwd}`],
      },
    )

    const cached = this.#cache.getStats().hits > beforeHits
    return { ...report, cached }
  }

  async files() { return this.#request('files.list') }
  async worktrees() { return this.#request('worktree.list') }
  async transcripts(input = {}) { return this.#request('transcript.read', { ...input, offset: Number.isInteger(input.offset) ? input.offset : 0 }) }
  async metrics() { return this.#request('metrics.snapshot') }
  async repoFingerprint(remoteUrl) { return repoFingerprint(remoteUrl) }
}
