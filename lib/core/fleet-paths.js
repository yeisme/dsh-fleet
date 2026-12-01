/**
 * Core path normalization, DSH_HOME isolation, non-project directory filtering,
 * and zero-subprocess O(1) Git worktree -> main repository root resolution.
 */
import fs from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

const MAX_GIT_WALK_DEPTH = 6

const BLOCKED_SYSTEM_DIRS = new Set([
  '/',
  '/Users',
  '/home',
  '/root',
  '/tmp',
  '/private/tmp',
  '/var/tmp',
  '/private/var/tmp',
])

const HOME_CONTAINER_DIRS = new Set([
  'workspace',
  'documents',
  'desktop',
  'downloads',
  'projects',
])

const GITDIR_LINE_RE = /^\s*gitdir:\s*(.+?)\s*$/m
const WORKTREE_DOTGIT_RE = /^(.+?[\\/]\.git)[\\/]worktrees[\\/].+$/
const WORKTREE_GENERIC_RE = /^(.+?)[\\/]worktrees[\\/][^\\/]+$/
const HERDR_WORKTREE_RE = /^(.*?)[\\/]\.herdr[\\/]worktrees[\\/]([^\\/]+)[\\/]([^\\/]+)(?:[\\/].*)?$/
const FRAGMENTED_WORKTREE_RE = /(?:^|\/)(?:\.herdr\/worktrees|\.worktrees|[^/]*-worktrees)(?:\/|$)/

function normalizeHome(home) {
  return typeof home === 'string' && home.trim() !== '' ? home.trim() : homedir()
}

function titleFromPath(targetPath) {
  if (!targetPath) return ''
  return path.basename(targetPath) || targetPath
}

function safeRealpath(target, fsRealpathSync) {
  if (!target) return ''
  const resolved = path.resolve(target)
  if (typeof fsRealpathSync === 'function') {
    try {
      const real = fsRealpathSync(resolved)
      if (typeof real === 'string' && real.length > 0) return real
    } catch {
      // Fall back to lexical resolution when the target is absent or mocked.
    }
  }
  return resolved
}

function safeStat(target, fsStatSync) {
  if (typeof fsStatSync !== 'function') return null
  try {
    return fsStatSync(target)
  } catch {
    return null
  }
}

function safeReadUtf8(target, fsReadFileSync) {
  if (typeof fsReadFileSync !== 'function') return ''
  try {
    const raw = fsReadFileSync(target, 'utf8')
    if (typeof raw === 'string') return raw
    if (Buffer.isBuffer(raw)) return raw.toString('utf8')
    return ''
  } catch {
    return ''
  }
}

function parseHerdrWorktree(targetPath) {
  if (!targetPath) return null
  const match = HERDR_WORKTREE_RE.exec(targetPath)
  if (!match) return null
  const prefix = match[1] || '/'
  const repoName = match[2]
  const worktreeName = match[3]
  const worktreePath = path.join(prefix, '.herdr', 'worktrees', repoName, worktreeName)
  return { repoName, worktreeName, worktreePath }
}

function resolveCommonGitDir(gitDir, resolvedGitDir, fsReadFileSync, fsRealpathSync) {
  const rawCommon = safeReadUtf8(path.join(gitDir, 'commondir'), fsReadFileSync)
    || (resolvedGitDir !== gitDir ? safeReadUtf8(path.join(resolvedGitDir, 'commondir'), fsReadFileSync) : '')
  const firstLine = rawCommon ? rawCommon.split(/\r?\n/)[0].trim() : ''
  if (firstLine) {
    const resolved = safeRealpath(path.resolve(gitDir, firstLine), fsRealpathSync)
    if (resolved && resolved !== gitDir) return resolved
  }

  for (const candidate of [gitDir, resolvedGitDir]) {
    const dotGitMatch = WORKTREE_DOTGIT_RE.exec(candidate)
    if (dotGitMatch?.[1]) return safeRealpath(dotGitMatch[1], fsRealpathSync)
    const genericMatch = WORKTREE_GENERIC_RE.exec(candidate)
    if (genericMatch?.[1]) return safeRealpath(genericMatch[1], fsRealpathSync)
  }
  return null
}

/**
 * Expand a leading `~` or `~/...` against `home`, leaving absolute and other
 * paths untouched. Returns `''` for empty or non-string input.
 */
export function expandTilde(rawPath, opts = {}) {
  if (typeof rawPath !== 'string') return ''
  const trimmed = rawPath.trim()
  if (!trimmed) return ''
  const { home } = opts ?? {}
  const resolvedHome = normalizeHome(home)
  if (trimmed === '~') return resolvedHome
  if (/^~[\\/]/.test(trimmed)) {
    const rest = trimmed.replace(/^~[\\/]+/, '')
    return rest ? path.join(resolvedHome, rest) : resolvedHome
  }
  return trimmed
}

/**
 * Resolve the active DSH home directory. Honors `env.DSH_HOME` when non-empty
 * (with `~` expansion and `path.resolve`), otherwise defaults to `<home>/.dsh`.
 */
export function resolveDshHome(opts = {}) {
  const { env = process.env, home } = opts ?? {}
  const resolvedHome = normalizeHome(home)
  const raw = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (raw) {
    return path.resolve(expandTilde(raw, { home: resolvedHome }))
  }
  return path.join(resolvedHome, '.dsh')
}

/**
 * Resolve `<DSH_HOME>/fleet` for storing all Fleet state isolated per DSH instance.
 */
export function resolveFleetDataDir(opts = {}) {
  return path.join(resolveDshHome(opts), 'fleet')
}

/**
 * Resolve a file or subdirectory inside `<DSH_HOME>/fleet`.
 */
export function fleetDataPath(filename, opts = {}) {
  const base = resolveFleetDataDir(opts)
  const part = typeof filename === 'string' ? filename.trim() : ''
  return part ? path.join(base, part) : base
}

/**
 * Return `true` for root/system/temp/home directories and generic top-level
 * home container folders (`~/workspace`, `~/Documents`, `~/Desktop`,
 * `~/Downloads`, `~/Projects`) unless the container folder itself is a Git repo.
 */
export function isBlockedNonProjectDir(canonicalPath, opts = {}) {
  const { home, fsExistsSync = fs.existsSync } = opts ?? {}
  const resolvedHome = path.resolve(normalizeHome(home))
  const expanded = expandTilde(canonicalPath, { home: resolvedHome })
  if (!expanded) return true
  const normalized = path.resolve(expanded)

  if (BLOCKED_SYSTEM_DIRS.has(normalized)) return true
  if (normalized === resolvedHome) return true

  if (path.dirname(normalized) === resolvedHome) {
    const base = path.basename(normalized).toLowerCase()
    if (HOME_CONTAINER_DIRS.has(base)) {
      let hasGit = false
      if (typeof fsExistsSync === 'function') {
        try {
          hasGit = Boolean(fsExistsSync(path.join(normalized, '.git')))
        } catch {
          hasGit = false
        }
      }
      return !hasGit
    }
  }

  return false
}

/**
 * Zero-subprocess O(1) Git repository & linked worktree root resolver.
 * Walks upward at most 6 levels from `canonicalPath`, resolving `.git` files
 * (`gitdir:` + `commondir` or `/worktrees/<name>` stripping) back to the main
 * repository root, with a `.herdr/worktrees/<repo>/<wt>` fallback when `.git`
 * is missing or broken.
 */
export function resolveGitProjectRoot(canonicalPath, opts = {}) {
  const {
    home,
    fsStatSync = fs.statSync,
    fsReadFileSync = fs.readFileSync,
    fsRealpathSync = fs.realpathSync,
  } = opts ?? {}

  const expanded = expandTilde(canonicalPath, { home })
  if (!expanded) {
    return {
      projectPath: '',
      projectTitle: '',
      isWorktree: false,
      worktreePath: null,
      worktreeName: null,
    }
  }

  const startPath = safeRealpath(expanded, fsRealpathSync)
  const herdrHint = parseHerdrWorktree(startPath)

  let dir = startPath
  for (let depth = 0; depth <= MAX_GIT_WALK_DEPTH; depth += 1) {
    const dotGit = path.join(dir, '.git')
    const stat = safeStat(dotGit, fsStatSync)

    if (stat?.isDirectory?.()) {
      const projectPath = safeRealpath(dir, fsRealpathSync)
      return {
        projectPath,
        projectTitle: titleFromPath(projectPath),
        isWorktree: false,
        worktreePath: null,
        worktreeName: null,
      }
    }

    if (stat?.isFile?.()) {
      const rawDotGit = safeReadUtf8(dotGit, fsReadFileSync)
      const gitDirMatch = rawDotGit ? GITDIR_LINE_RE.exec(rawDotGit) : null
      if (gitDirMatch?.[1]) {
        const resolvedGitDir = path.resolve(dir, gitDirMatch[1])
        const gitDir = safeRealpath(resolvedGitDir, fsRealpathSync)
        const commonGitDir = resolveCommonGitDir(gitDir, resolvedGitDir, fsReadFileSync, fsRealpathSync)
        if (commonGitDir) {
          const mainRepoRoot = safeRealpath(
            path.basename(commonGitDir) === '.git' ? path.dirname(commonGitDir) : commonGitDir,
            fsRealpathSync,
          )
          const worktreePath = safeRealpath(dir, fsRealpathSync)
          return {
            projectPath: mainRepoRoot,
            projectTitle: titleFromPath(mainRepoRoot),
            isWorktree: true,
            worktreePath,
            worktreeName: titleFromPath(worktreePath),
          }
        }
        if (herdrHint && dir === herdrHint.worktreePath) break
        const projectPath = safeRealpath(dir, fsRealpathSync)
        return {
          projectPath,
          projectTitle: titleFromPath(projectPath),
          isWorktree: false,
          worktreePath: null,
          worktreeName: null,
        }
      }
      break
    }

    if (herdrHint && dir === herdrHint.worktreePath) break
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }

  if (herdrHint) {
    return {
      projectPath: herdrHint.worktreePath,
      projectTitle: herdrHint.repoName,
      isWorktree: true,
      worktreePath: herdrHint.worktreePath,
      worktreeName: herdrHint.worktreeName,
    }
  }

  return {
    projectPath: startPath,
    projectTitle: titleFromPath(startPath),
    isWorktree: false,
    worktreePath: null,
    worktreeName: null,
  }
}

/**
 * Detect fragmented worktree paths (`/.herdr/worktrees/`, `/.worktrees/`, or
 * `*-worktrees/`) for stale-workspace cleanup heuristics.
 */
export function isFragmentedWorktreePath(p) {
  if (typeof p !== 'string') return false
  const trimmed = p.trim()
  if (!trimmed) return false
  const normalized = trimmed.replaceAll('\\', '/')
  return FRAGMENTED_WORKTREE_RE.test(normalized)
}
