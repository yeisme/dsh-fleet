/**
 * Secure File & Asset Preview Engine for dsh-fleet V8.
 *
 * Zero external dependencies (`node:*` only). Supports:
 *  - Local workspace + Git repo/worktree + Agent artifact read-only allowlist
 *  - Strict sensitive-path denylist (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`, private keys)
 *  - `.env*` default value masking with explicit `reveal` opt-in
 *  - `realpath` + `O_NOFOLLOW` confinement preventing symlink escapes
 *  - 4-tier smart path resolution (exact, truncated `…/`, bare filename ranked by git/hints, Git HEAD fallback)
 *  - Multi-format preview metadata, bounded text/line windows, Range-capable binary/media streaming,
 *    lazy directory tree listing, and read-only remote SSH file preview (`shell: false`, `BatchMode=yes`).
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { constants as fsConstants, createReadStream } from 'node:fs'
import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { makeCacheKey } from '../core/cache-hub.js'
import { assertValidSshTarget, nonInteractiveEnv } from '../herdr/machines.js'
import { parseByteRange } from './file-raw-range.js'
import { parseXlsxBuffer } from './xlsx-parser.js'

const GIT_TIMEOUT_MS = 3500
const SSH_META_TIMEOUT_MS = 6000
const SSH_RAW_TIMEOUT_MS = 12_000
const FS_PREVIEW_TTL_MS = 30_000
const FS_PREVIEW_SWR_MS = 120_000
const GIT_META_TTL_MS = 2500
const GIT_META_SWR_MS = 10_000
const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024 // 2 MB
const MAX_LOCAL_RAW_BYTES = 25 * 1024 * 1024 // 25 MB
const MAX_REMOTE_RAW_BYTES = 10 * 1024 * 1024 // 10 MB
const DEFAULT_LINE_WINDOW = 2000
const MAX_LINE_WINDOW = 4000
const MAX_WALK_DEPTH = 5
const MAX_WALK_ENTRIES = 6000
const MAX_ALTERNATIVES = 8
const HEX_PREVIEW_BYTES = 256

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', '.nuxt', 'target', '__pycache__', '.venv'])

const AGENT_ARTIFACT_REL_ROOTS = Object.freeze([
  '.gemini/antigravity-cli/brain',
  '.claude',
  '.codex',
  '.dsh',
  '.pi/agent',
])

const SENSITIVE_HOME_REL_PATHS = Object.freeze([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.docker/config.json',
])

const SENSITIVE_BASENAMES = new Set([
  'id_rsa',
  'id_rsa.pub',
  'id_ed25519',
  'id_dsa',
  'id_ecdsa',
  'authorized_keys',
  'known_hosts',
  'credentials.json',
  'service-account.json',
])

const SENSITIVE_EXTENSIONS = new Set(['pem', 'key', 'p12', 'pfx', 'jks', 'keystore'])

const IMAGE_MIME = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['ico', 'image/x-icon'],
  ['bmp', 'image/bmp'],
  ['avif', 'image/avif'],
])

const AUDIO_MIME = new Map([
  ['mp3', 'audio/mpeg'],
  ['wav', 'audio/wav'],
  ['ogg', 'audio/ogg'],
  ['m4a', 'audio/mp4'],
  ['flac', 'audio/flac'],
])

const VIDEO_MIME = new Map([
  ['mp4', 'video/mp4'],
  ['webm', 'video/webm'],
  ['mov', 'video/quicktime'],
  ['m4v', 'video/mp4'],
])

const MARKDOWN_EXTS = new Set(['md', 'mdx', 'markdown'])
const HTML_EXTS = new Set(['html', 'htm'])
const JSON_EXTS = new Set(['json', 'jsonc', 'jsonl'])
const CSV_EXTS = new Set(['csv', 'tsv'])

export const SANDBOX_RAW_CSP = "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; media-src 'self'; sandbox"

function isInsideDir(root, candidate) {
  if (!root || !candidate) return false
  if (candidate === root) return true
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  return candidate.startsWith(prefix)
}

function toPosixRel(root, absPath) {
  const rel = path.relative(root, absPath)
  if (!rel || rel === '') return ''
  return rel.split(path.sep).join('/')
}

/**
 * Parse raw user/TUI/Chat file target into clean path + optional line/endLine/col anchors.
 */
export function parsePathAndAnchor(rawInput) {
  if (typeof rawInput !== 'string') {
    return { cleanPath: '', line: null, endLine: null, col: null, isTruncated: false, isFileUrl: false }
  }
  let s = rawInput.trim()
  if (!s) return { cleanPath: '', line: null, endLine: null, col: null, isTruncated: false, isFileUrl: false }

  // Strip surrounding quotes / backticks / angle brackets / parens
  s = s.replace(/^['"`<(\[]+/, '').replace(/['"`>)\],;!?]+$/, '').trim()

  // Python traceback style: `File "app.py", line 42`
  const pyMatch = s.match(/^File\s+["']([^"']+)["'],\s*line\s+(\d+)$/i)
  if (pyMatch) {
    return {
      cleanPath: pyMatch[1].trim(),
      line: Number.parseInt(pyMatch[2], 10),
      endLine: null,
      col: null,
      isTruncated: false,
      isFileUrl: false,
    }
  }

  let isFileUrl = false
  let line = null
  let endLine = null
  let col = null

  if (/^file:\/\//i.test(s)) {
    isFileUrl = true
    s = s.slice('file://'.length)
    // Strip optional localhost host part `file://localhost/workspace/...`
    if (s.startsWith('localhost/')) s = s.slice('localhost'.length)
  }

  // Extract `#L10-L25` or `#L10`
  const hashLineMatch = s.match(/#L(\d+)(?:-L?(\d+))?$/i)
  if (hashLineMatch) {
    line = Number.parseInt(hashLineMatch[1], 10)
    if (hashLineMatch[2]) endLine = Number.parseInt(hashLineMatch[2], 10)
    s = s.slice(0, hashLineMatch.index)
  } else {
    // Extract `(42,10)` or `(42)`
    const parenMatch = s.match(/\((\d+)(?:,\s*(\d+))?\)$/)
    if (parenMatch) {
      line = Number.parseInt(parenMatch[1], 10)
      if (parenMatch[2]) col = Number.parseInt(parenMatch[2], 10)
      s = s.slice(0, parenMatch.index)
    } else {
      // Extract `:42:10` or `:42-60` or `:42`
      const colonRangeMatch = s.match(/:(\d+)-(\d+)$/)
      if (colonRangeMatch) {
        line = Number.parseInt(colonRangeMatch[1], 10)
        endLine = Number.parseInt(colonRangeMatch[2], 10)
        s = s.slice(0, colonRangeMatch.index)
      } else {
        const colonColMatch = s.match(/:(\d+):(\d+)$/)
        if (colonColMatch) {
          line = Number.parseInt(colonColMatch[1], 10)
          col = Number.parseInt(colonColMatch[2], 10)
          s = s.slice(0, colonColMatch.index)
        } else {
          const colonLineMatch = s.match(/:(\d+)$/)
          if (colonLineMatch) {
            line = Number.parseInt(colonLineMatch[1], 10)
            s = s.slice(0, colonLineMatch.index)
          }
        }
      }
    }
  }

  if (isFileUrl) {
    try { s = decodeURIComponent(s) } catch { /* keep raw */ }
  }

  // Normalize git diff prefixes `a/src/...` or `b/src/...`
  let isTruncated = false
  if (/^(?:…|\.\.\.)\//.test(s)) {
    isTruncated = true
    s = s.replace(/^(?:…|\.\.\.)\//, '')
  } else if (s.startsWith('./')) {
    s = s.slice(2)
  }

  if (line !== null && (!Number.isInteger(line) || line < 1)) line = null
  if (endLine !== null && (!Number.isInteger(endLine) || (line !== null && endLine < line))) endLine = null
  if (col !== null && (!Number.isInteger(col) || col < 1)) col = null

  return { cleanPath: s, line, endLine, col, isTruncated, isFileUrl }
}

/**
 * Detect whether a file path targets a blocked sensitive location or key material.
 */
export function isSensitivePath(absPath, home = os.homedir()) {
  if (typeof absPath !== 'string' || absPath.trim() === '') return true
  const normalized = path.resolve(absPath)
  const base = path.basename(normalized).toLowerCase()
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : ''

  if (SENSITIVE_BASENAMES.has(base)) return true
  if (SENSITIVE_EXTENSIONS.has(ext)) return true

  if (typeof home === 'string' && home.trim() !== '') {
    const resolvedHome = path.resolve(home)
    for (const rel of SENSITIVE_HOME_REL_PATHS) {
      const blocked = path.join(resolvedHome, rel)
      if (isInsideDir(blocked, normalized)) return true
    }
  }
  return false
}

/**
 * Detect `.env` / `.env.*` files (allowed in workspace with value redaction by default).
 */
export function isEnvFile(filePath) {
  const base = path.basename(String(filePath || '')).toLowerCase()
  return base === '.env' || (base.startsWith('.env.') && !base.endsWith('.example') && !base.endsWith('.sample') && !base.endsWith('.template'))
}

/**
 * Redact values in `.env` text while preserving keys and comments.
 */
export function redactEnvContent(text) {
  let redactedCount = 0
  const lines = String(text ?? '').split(/\r?\n/).map((line) => {
    const m = line.match(/^(\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(.+)$/)
    if (!m) return line
    const val = m[2].trim()
    if (!val || val === '""' || val === "''") return line
    redactedCount += 1
    return `${m[1]}••••••••`
  })
  return { text: lines.join('\n'), redactedCount }
}

/**
 * Classify asset kind & MIME type from filename + optional head bytes.
 */
export function classifyKindAndMime(filePath, headBuf = null) {
  const base = path.basename(String(filePath || '')).toLowerCase()
  const dotIdx = base.lastIndexOf('.')
  const ext = dotIdx > 0 ? base.slice(dotIdx + 1) : ''

  if (ext === 'svg') return { kind: 'svg', mime: 'image/svg+xml' }
  if (IMAGE_MIME.has(ext)) return { kind: 'image', mime: IMAGE_MIME.get(ext) }
  if (AUDIO_MIME.has(ext)) return { kind: 'audio', mime: AUDIO_MIME.get(ext) }
  if (VIDEO_MIME.has(ext)) return { kind: 'video', mime: VIDEO_MIME.get(ext) }
  if (ext === 'pdf') return { kind: 'pdf', mime: 'application/pdf' }
  if (MARKDOWN_EXTS.has(ext)) return { kind: 'markdown', mime: 'text/markdown; charset=utf-8' }
  if (HTML_EXTS.has(ext)) return { kind: 'html', mime: 'text/html; charset=utf-8' }
  if (JSON_EXTS.has(ext)) return { kind: 'json', mime: 'application/json; charset=utf-8' }
  if (ext === 'xlsx') return { kind: 'spreadsheet', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
  if (CSV_EXTS.has(ext)) return { kind: 'csv', mime: ext === 'tsv' ? 'text/tab-separated-values; charset=utf-8' : 'text/csv; charset=utf-8' }

  // Magic-byte sniffing for extensionless or ambiguous files
  if (Buffer.isBuffer(headBuf) && headBuf.length >= 4) {
    if (headBuf[0] === 0x89 && headBuf[1] === 0x50 && headBuf[2] === 0x4e && headBuf[3] === 0x47) {
      return { kind: 'image', mime: 'image/png' }
    }
    if (headBuf[0] === 0xff && headBuf[1] === 0xd8 && headBuf[2] === 0xff) {
      return { kind: 'image', mime: 'image/jpeg' }
    }
    if (headBuf.subarray(0, 4).toString('ascii') === 'GIF8') {
      return { kind: 'image', mime: 'image/gif' }
    }
    if (headBuf.length >= 12 && headBuf.subarray(0, 4).toString('ascii') === 'RIFF' && headBuf.subarray(8, 12).toString('ascii') === 'WEBP') {
      return { kind: 'image', mime: 'image/webp' }
    }
    if (headBuf.subarray(0, 5).toString('ascii') === '%PDF-') {
      return { kind: 'pdf', mime: 'application/pdf' }
    }
    // Check for NUL bytes -> binary
    if (headBuf.subarray(0, Math.min(8192, headBuf.length)).includes(0)) {
      return { kind: 'binary', mime: 'application/octet-stream' }
    }
  }

  return { kind: 'code', mime: 'text/plain; charset=utf-8' }
}

function formatHexPreview(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return ''
  const slice = buf.subarray(0, HEX_PREVIEW_BYTES)
  const rows = []
  for (let offset = 0; offset < slice.length; offset += 16) {
    const chunk = slice.subarray(offset, offset + 16)
    const hex = [...chunk].map((b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ')
    const ascii = [...chunk].map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join('')
    rows.push(`${offset.toString(16).padStart(6, '0')}  ${hex}  ${ascii}`)
  }
  return rows.join('\n')
}

function createAbortError(reason) {
  if (reason instanceof Error && reason.name === 'AbortError') return reason
  const message = typeof reason === 'string' && reason.length > 0
    ? reason
    : reason instanceof Error && reason.message
      ? reason.message
      : 'The operation was aborted'
  return new DOMException(message, 'AbortError')
}

function runCmd(spawnFn, cmd, args, { cwd, env, input = null, timeoutMs = GIT_TIMEOUT_MS, maxBytes = 256 * 1024, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError(signal.reason))
      return
    }
    let child
    try {
      child = spawnFn(cmd, args, { cwd, env, shell: false, stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    } catch {
      resolve({ ok: false, code: -1, stdout: Buffer.alloc(0), stderr: '' })
      return
    }
    const chunks = []
    const errChunks = []
    let bytes = 0
    let errBytes = 0
    let settled = false
    let killTimer = null

    const cleanup = () => {
      clearTimeout(timer)
      clearTimeout(killTimer)
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort)
      }
    }

    const finish = (res) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(res)
    }

    const killChild = () => {
      try { child.kill('SIGTERM') } catch { /* ignore */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
      }, 500)
      killTimer.unref?.()
    }

    const onAbort = () => {
      if (settled) return
      settled = true
      killChild()
      cleanup()
      reject(createAbortError(signal.reason))
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    const timer = setTimeout(() => {
      killChild()
      finish({ ok: false, code: -1, timedOut: true, stdout: Buffer.concat(chunks), stderr: Buffer.concat(errChunks).toString('utf8') })
    }, timeoutMs)
    timer.unref?.()
    if (input !== null && child.stdin) child.stdin.end(input)

    child.stdout?.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      if (bytes >= maxBytes) return
      const rem = maxBytes - bytes
      chunks.push(buf.length > rem ? buf.subarray(0, rem) : buf)
      bytes += Math.min(buf.length, rem)
    })
    child.stderr?.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      if (errBytes >= 8192) return
      const rem = 8192 - errBytes
      errChunks.push(buf.length > rem ? buf.subarray(0, rem) : buf)
      errBytes += Math.min(buf.length, rem)
    })
    child.once('error', () => finish({ ok: false, code: -1, stdout: Buffer.alloc(0), stderr: '' }))
    child.once('close', (code) => finish({
      ok: code === 0,
      code: typeof code === 'number' ? code : -1,
      stdout: Buffer.concat(chunks),
      stderr: Buffer.concat(errChunks).toString('utf8'),
    }))
  })
}

async function resolveRealDir(dirPath) {
  if (typeof dirPath !== 'string' || dirPath.trim() === '' || dirPath.includes('\0')) return null
  try {
    const real = await fsPromises.realpath(dirPath)
    const st = await fsPromises.stat(real)
    return st.isDirectory() ? real : null
  } catch {
    return null
  }
}

/**
 * Compute all realpath-verified allowed roots for a local pane.
 */
export async function resolveAllowedRoots({ cwd = '', home = os.homedir(), extraRoots = [], spawn = nodeSpawn, cacheHub = null, scheduler = null, signal = null } = {}) {
  const compute = async (activeSignal) => {
    const roots = []
    const seen = new Set()
    const addRoot = async (dirPath, scope) => {
      const real = await resolveRealDir(dirPath)
      if (!real || seen.has(real)) return null
      seen.add(real)
      roots.push({ root: real, scope })
      return real
    }

    const expandedCwd = typeof cwd === 'string' && cwd.startsWith('~/') && home
      ? path.join(home, cwd.slice(2))
      : cwd
    const realCwd = await addRoot(expandedCwd, 'workspace')
    let repoRoot = null

    if (realCwd) {
      const topRes = await runCmd(spawn, 'git', ['rev-parse', '--show-toplevel'], { cwd: realCwd, maxBytes: 4096, signal: activeSignal })
      if (topRes.ok) {
        const topStr = topRes.stdout.toString('utf8').trim()
        if (topStr) {
          repoRoot = await resolveRealDir(topStr)
          if (repoRoot) await addRoot(repoRoot, 'workspace')
        }
      }
      if (repoRoot) {
        const wtRes = await runCmd(spawn, 'git', ['worktree', 'list', '--porcelain'], { cwd: repoRoot, maxBytes: 32 * 1024, signal: activeSignal })
        if (wtRes.ok) {
          for (const line of wtRes.stdout.toString('utf8').split(/\r?\n/)) {
            if (line.startsWith('worktree ')) {
              const wtPath = line.slice('worktree '.length).trim()
              if (wtPath) await addRoot(wtPath, 'worktree')
            }
          }
        }
      }
    }

    if (typeof home === 'string' && home.trim() !== '') {
      for (const rel of AGENT_ARTIFACT_REL_ROOTS) {
        await addRoot(path.join(home, rel), 'artifact')
      }
    }

    for (const extra of Array.isArray(extraRoots) ? extraRoots : []) {
      await addRoot(extra, 'artifact')
    }

    return { roots, realCwd, repoRoot }
  }

  if (signal?.aborted) throw createAbortError(signal.reason)
  const runScheduled = () => (scheduler && typeof scheduler.schedule === 'function'
    ? scheduler.schedule('fs-io', (schedSignal) => compute(schedSignal), { priority: 0, signal })
    : compute(signal))

  if (cacheHub && typeof cacheHub.get === 'function') {
    const key = makeCacheKey('fs', 'roots', cwd || '', home || '', Array.isArray(extraRoots) ? extraRoots : [])
    return cacheHub.get(key, runScheduled, {
      ns: 'fs:preview',
      ttlMs: 10_000,
      swrMs: 30_000,
      errorTtlMs: 0,
    })
  }
  return runScheduled()
}

/**
 * Verify `absCandidate` resides inside one of the allowed roots and is not sensitive.
 */
export async function assertConfinedReadPath(absCandidate, roots, { home = os.homedir(), allowDirectory = true } = {}) {
  if (typeof absCandidate !== 'string' || absCandidate.trim() === '' || absCandidate.includes('\0')) {
    return { ok: false, error: 'invalid-path' }
  }
  const resolvedPre = path.resolve(absCandidate)
  if (isSensitivePath(resolvedPre, home)) {
    return { ok: false, error: 'sensitive-path' }
  }

  let realPath
  try {
    realPath = await fsPromises.realpath(resolvedPre)
  } catch (err) {
    return { ok: false, error: err?.code === 'ENOENT' ? 'file-not-found' : 'invalid-path' }
  }

  if (isSensitivePath(realPath, home)) {
    return { ok: false, error: 'sensitive-path' }
  }

  const matched = roots.find((r) => isInsideDir(r.root, realPath))
  if (!matched) {
    return { ok: false, error: 'path-outside-allowed' }
  }

  let stat
  try {
    stat = await fsPromises.stat(realPath)
  } catch {
    return { ok: false, error: 'file-not-found' }
  }
  if (stat.isDirectory() && !allowDirectory) {
    return { ok: false, error: 'path-is-directory' }
  }

  return {
    ok: true,
    realPath,
    scope: matched.scope,
    root: matched.root,
    relPath: toPosixRel(matched.root, realPath) || '.',
    stat,
  }
}

async function getGitStatusMap(repoRoot, spawn = nodeSpawn, { cacheHub = null, scheduler = null, signal = null } = {}) {
  if (!repoRoot) return new Map()
  const loadEntries = async (activeSignal) => {
    const res = await runCmd(spawn, 'git', ['status', '--porcelain'], {
      cwd: repoRoot,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      maxBytes: 128 * 1024,
      signal: activeSignal,
    })
    const entries = []
    if (!res.ok) return entries
    for (const rawLine of res.stdout.toString('utf8').split(/\r?\n/)) {
      if (rawLine.length < 4) continue
      const code = rawLine.slice(0, 2).trim() || 'M'
      let p = rawLine.slice(3).trim()
      const arrow = p.indexOf(' -> ')
      if (arrow !== -1) p = p.slice(arrow + 4).trim()
      if (p.startsWith('"') && p.endsWith('"') && p.length >= 2) p = p.slice(1, -1)
      if (p) entries.push([p, code])
    }
    return entries
  }
  const runScheduled = () => (scheduler && typeof scheduler.schedule === 'function'
    ? scheduler.schedule('git-read', (schedSignal) => loadEntries(schedSignal), { priority: 0, signal, circuitKey: repoRoot })
    : loadEntries(signal))

  const entries = cacheHub && typeof cacheHub.get === 'function'
    ? await cacheHub.get(makeCacheKey('git', 'status', 'map', repoRoot), runScheduled, {
        ns: 'git:status',
        ttlMs: GIT_META_TTL_MS,
        swrMs: GIT_META_SWR_MS,
        errorTtlMs: 0,
        tags: [`repo:${repoRoot}`],
      })
    : await runScheduled()

  return new Map(Array.isArray(entries) ? entries : [])
}

async function walkWorkspaceFiles(rootDir, { maxDepth = MAX_WALK_DEPTH, maxEntries = MAX_WALK_ENTRIES } = {}) {
  const out = []
  const visited = new Set([rootDir])
  let scanned = 0

  async function walk(dir, depth) {
    if (scanned >= maxEntries) return
    let entries
    try {
      entries = await fsPromises.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (scanned >= maxEntries) return
      scanned += 1
      if (!entry.name || IGNORED_DIRS.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < maxDepth) {
          let realDir
          try { realDir = await fsPromises.realpath(full) } catch { continue }
          if (isInsideDir(rootDir, realDir) && !visited.has(realDir)) {
            visited.add(realDir)
            await walk(full, depth + 1)
          }
        }
      } else if (entry.isFile()) {
        const rel = toPosixRel(rootDir, full)
        if (rel && !rel.startsWith('..')) out.push({ absPath: full, relPath: rel })
      }
    }
  }

  await walk(rootDir, 0)
  return out
}

async function readHeadBytes(absPath, maxBytes = 8192) {
  let handle = null
  try {
    const flags = (fsConstants.O_RDONLY ?? 0) | (fsConstants.O_NOFOLLOW ?? 0)
    handle = await fsPromises.open(absPath, flags)
    const buf = Buffer.allocUnsafe(maxBytes)
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0)
    return buf.subarray(0, bytesRead)
  } catch {
    return null
  } finally {
    if (handle) {
      try { await handle.close() } catch { /* ignore */ }
    }
  }
}

/**
 * 4-tier smart path resolver for local & remote SSH panes.
 */
export async function resolveFileTarget({
  cwd = '',
  raw = '',
  hints = [],
  home = os.homedir(),
  extraRoots = [],
  spawn = nodeSpawn,
  remoteMachine = null,
  mux = null,
  remoteCache = null,
  cacheHub = null,
  scheduler = null,
  signal = null,
} = {}) {
  const parsed = parsePathAndAnchor(raw)
  if (!parsed.cleanPath) {
    return { ok: false, error: 'invalid-path', message: '文件路径为空' }
  }

  if (signal?.aborted) throw createAbortError(signal.reason)

  if (remoteMachine && remoteMachine.target) {
    return await resolveRemoteFile({
      machine: remoteMachine,
      cwd,
      parsed,
      hints,
      spawn,
      mux,
      remoteCache,
    })
  }

  const { roots, realCwd, repoRoot } = await resolveAllowedRoots({ cwd, home, extraRoots, spawn, cacheHub, scheduler, signal })
  const baseRoot = repoRoot || realCwd
  const gitStatusMap = await getGitStatusMap(repoRoot, spawn, { cacheHub, scheduler, signal })
  const hintSet = new Set((Array.isArray(hints) ? hints : []).map((h) => String(h || '').trim().replace(/^\.\//, '')).filter(Boolean))

  const buildResolvedPayload = async (confined, extra = {}) => {
    const isDir = confined.stat.isDirectory()
    const headBuf = isDir ? null : await readHeadBytes(confined.realPath, 8192)
    const { kind, mime } = isDir
      ? { kind: 'directory', mime: 'inode/directory' }
      : classifyKindAndMime(confined.realPath, headBuf)
    const repoRel = repoRoot && isInsideDir(repoRoot, confined.realPath)
      ? toPosixRel(repoRoot, confined.realPath)
      : null
    const displayRel = realCwd && isInsideDir(realCwd, confined.realPath)
      ? (toPosixRel(realCwd, confined.realPath) || '.')
      : (repoRel || confined.relPath)

    return {
      path: confined.realPath,
      relPath: displayRel,
      name: path.basename(confined.realPath),
      scope: confined.scope,
      kind,
      mime,
      size: confined.stat.size,
      mtimeMs: Math.round(confined.stat.mtimeMs),
      isDir,
      isRemote: false,
      existsOnDisk: true,
      gitStatus: repoRel ? (gitStatusMap.get(repoRel) ?? null) : null,
      gitFallback: null,
      line: parsed.line,
      endLine: parsed.endLine,
      col: parsed.col,
      ...extra,
    }
  }

  // Tier 1: Exact path resolution (absolute, ~/..., cwd-relative, repoRoot-relative, git a/ b/ stripped)
  const clean = parsed.cleanPath
  const expanded = clean.startsWith('~/') && home ? path.join(home, clean.slice(2)) : clean
  const exactCandidates = []
  if (path.isAbsolute(expanded)) {
    exactCandidates.push(expanded)
  } else if (!parsed.isTruncated) {
    if (realCwd) exactCandidates.push(path.resolve(realCwd, expanded))
    if (repoRoot && repoRoot !== realCwd) exactCandidates.push(path.resolve(repoRoot, expanded))
    if (/^[ab]\//.test(expanded)) {
      const stripped = expanded.slice(2)
      if (repoRoot) exactCandidates.push(path.resolve(repoRoot, stripped))
      if (realCwd && realCwd !== repoRoot) exactCandidates.push(path.resolve(realCwd, stripped))
    }
  }

  let firstSecurityError = null
  for (const cand of exactCandidates) {
    const check = await assertConfinedReadPath(cand, roots, { home, allowDirectory: true })
    if (check.ok) {
      return {
        ok: true,
        resolved: await buildResolvedPayload(check),
        alternatives: [],
      }
    }
    if ((check.error === 'sensitive-path' || check.error === 'path-outside-allowed') && !firstSecurityError) {
      firstSecurityError = check.error
    }
  }

  if (firstSecurityError && path.isAbsolute(expanded)) {
    return {
      ok: false,
      error: firstSecurityError,
      message: firstSecurityError === 'sensitive-path'
        ? '出于安全策略，禁止预览敏感密钥或凭据路径。'
        : '该路径位于允许的工作区与 Agent 产物白名单之外。',
    }
  }

  // Tier 2 & 3: Truncated suffix (`…/fleet/stage.jsx`) or bare filename / partial subpath lookup
  if (baseRoot) {
    const needle = clean.replace(/^\/+/, '').toLowerCase()
    const walked = await walkWorkspaceFiles(baseRoot)
    const scored = []
    for (const item of walked) {
      const relLower = item.relPath.toLowerCase()
      const baseNameLower = path.basename(relLower)
      let score = 0
      if (relLower === needle) score = 200
      else if (relLower.endsWith(`/${needle}`)) score = 140
      else if (!needle.includes('/') && baseNameLower === needle) score = 100
      else continue

      const gitCode = gitStatusMap.get(item.relPath)
      if (gitCode) score += 100
      if (hintSet.has(item.relPath) || hintSet.has(path.basename(item.relPath))) score += 60
      if (realCwd && isInsideDir(realCwd, item.absPath)) score += 25
      const depth = item.relPath.split('/').length
      score += Math.max(0, 15 - depth * 2)

      scored.push({ ...item, score, gitStatus: gitCode ?? null })
    }

    scored.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath))
    if (scored.length > 0) {
      const top = scored[0]
      const check = await assertConfinedReadPath(top.absPath, roots, { home, allowDirectory: true })
      if (check.ok) {
        const alternatives = scored.slice(1, 1 + MAX_ALTERNATIVES).map((alt) => ({
          path: alt.absPath,
          relPath: realCwd && isInsideDir(realCwd, alt.absPath) ? toPosixRel(realCwd, alt.absPath) : alt.relPath,
          name: path.basename(alt.absPath),
          gitStatus: alt.gitStatus,
        }))
        return {
          ok: true,
          resolved: await buildResolvedPayload(check),
          alternatives,
        }
      }
    }
  }

  // Tier 4: Deleted file Git HEAD fallback
  if (repoRoot && !path.isAbsolute(expanded)) {
    const gitRel = expanded.replace(/^[ab]\//, '').replace(/^\.\//, '')
    if (gitRel && !gitRel.startsWith('..') && !gitRel.includes('\0')) {
      const checkHead = await runCmd(spawn, 'git', ['cat-file', '-e', `HEAD:${gitRel}`], { cwd: repoRoot, maxBytes: 1024 })
      if (checkHead.ok) {
        const { kind, mime } = classifyKindAndMime(gitRel, null)
        return {
          ok: true,
          resolved: {
            path: path.resolve(repoRoot, gitRel),
            relPath: gitRel,
            name: path.basename(gitRel),
            scope: 'workspace',
            kind,
            mime,
            size: 0,
            mtimeMs: null,
            isDir: false,
            isRemote: false,
            existsOnDisk: false,
            gitStatus: 'D',
            gitFallback: 'HEAD',
            line: parsed.line,
            endLine: parsed.endLine,
            col: parsed.col,
          },
          alternatives: [],
        }
      }
    }
  }

  return {
    ok: false,
    error: 'file-not-found',
    message: `未在工作区或产物目录中找到：${clean}`,
  }
}

async function readDirectoryEntriesLocal({ check, baseDir, repoRoot, roots, showHidden = false, home = os.homedir(), gitStatusMap }) {
  let rawEntries
  try {
    rawEntries = await fsPromises.readdir(check.realPath, { withFileTypes: true })
  } catch {
    return { ok: false, error: 'read-failed', message: '读取目录列表失败', entries: [] }
  }

  const entries = []
  for (const ent of rawEntries) {
    if (!ent.name) continue
    if (!showHidden && ent.name.startsWith('.') && ent.name !== '.env' && ent.name !== '.github') continue
    if (IGNORED_DIRS.has(ent.name)) continue

    const full = path.join(check.realPath, ent.name)
    let realEnt
    let st
    try {
      realEnt = await fsPromises.realpath(full)
      if (isSensitivePath(realEnt, home)) continue
      if (!roots.some((r) => isInsideDir(r.root, realEnt))) continue
      st = await fsPromises.stat(realEnt)
    } catch {
      continue
    }

    const isDir = st.isDirectory()
    const relPath = isInsideDir(baseDir, realEnt) ? toPosixRel(baseDir, realEnt) : toPosixRel(check.root, realEnt)
    const repoRel = repoRoot && isInsideDir(repoRoot, realEnt) ? toPosixRel(repoRoot, realEnt) : null
    const { kind } = isDir ? { kind: 'directory' } : classifyKindAndMime(realEnt, null)

    let gitStatus = repoRel ? (gitStatusMap.get(repoRel) ?? null) : null
    if (isDir && repoRel && !gitStatus) {
      const prefix = `${repoRel}/`
      for (const k of gitStatusMap.keys()) {
        if (k.startsWith(prefix)) {
          gitStatus = 'M'
          break
        }
      }
    }

    entries.push({
      name: ent.name,
      path: realEnt,
      relPath,
      isDir,
      kind,
      size: isDir ? 0 : st.size,
      mtimeMs: Math.round(st.mtimeMs),
      gitStatus,
    })
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name)
  })

  return {
    ok: true,
    dir: toPosixRel(baseDir, check.realPath) || '',
    absDir: check.realPath,
    entries,
  }
}

/**
 * Read structured preview payload for a file or directory.
 * Caches local file/dir previews by `(realPath, mtimeMs, size, mode)` in `cacheHub` (`fs:preview`, ttl 30s / swr 120s)
 * scheduled under the `fs-io` lane when `cacheHub` / `scheduler` are provided.
 */
export async function readFilePreview({
  cwd = '',
  filePath = '',
  start = null,
  end = null,
  rev = null,
  reveal = false,
  home = os.homedir(),
  extraRoots = [],
  spawn = nodeSpawn,
  remoteMachine = null,
  mux = null,
  remoteCache = null,
  cacheHub = null,
  scheduler = null,
  signal = null,
} = {}) {
  if (typeof filePath !== 'string' || filePath.trim() === '' || filePath.includes('\0')) {
    return { ok: false, error: 'invalid-path', message: 'filePath is required' }
  }

  if (signal?.aborted) throw createAbortError(signal.reason)

  if (remoteMachine && remoteMachine.target) {
    return await readRemoteFilePreview({
      machine: remoteMachine,
      cwd,
      filePath,
      start,
      end,
      reveal,
      spawn,
      mux,
      remoteCache,
    })
  }

  const { roots, realCwd, repoRoot } = await resolveAllowedRoots({ cwd, home, extraRoots, spawn, cacheHub, scheduler, signal })
  const expanded = filePath.startsWith('~/') && home ? path.join(home, filePath.slice(2)) : filePath
  const absCandidate = path.isAbsolute(expanded)
    ? expanded
    : path.resolve(realCwd || repoRoot || process.cwd(), expanded)

  // Support Git HEAD fallback preview for deleted files
  if (rev === 'HEAD' && repoRoot) {
    if (isSensitivePath(absCandidate, home)) {
      return { ok: false, error: 'sensitive-path', message: '禁止读取敏感路径' }
    }
    if (!isInsideDir(repoRoot, path.resolve(absCandidate))) {
      return { ok: false, error: 'path-outside-allowed', message: '路径超出仓库边界' }
    }
    const rel = toPosixRel(repoRoot, path.resolve(absCandidate))
    const showRes = await runCmd(spawn, 'git', ['show', `HEAD:${rel}`], { cwd: repoRoot, maxBytes: MAX_TEXT_PREVIEW_BYTES, signal })
    if (!showRes.ok) {
      return { ok: false, error: 'file-not-found', message: '无法从 Git HEAD 读取该文件' }
    }
    const buf = showRes.stdout
    const { kind, mime } = classifyKindAndMime(rel, buf)
    const text = buf.toString('utf8')
    const allLines = text.split(/\r?\n/)
    return {
      ok: true,
      meta: {
        path: path.resolve(repoRoot, rel),
        relPath: rel,
        name: path.basename(rel),
        ext: path.extname(rel).replace(/^\./, '').toLowerCase(),
        kind,
        mime,
        size: buf.length,
        mtimeMs: null,
        totalLines: allLines.length,
        start: 1,
        end: Math.min(allLines.length, DEFAULT_LINE_WINDOW),
        truncated: allLines.length > DEFAULT_LINE_WINDOW || buf.length >= MAX_TEXT_PREVIEW_BYTES,
        scope: 'workspace',
        gitStatus: 'D',
        gitFallback: 'HEAD',
        sensitive: false,
        redacted: false,
        isRemote: false,
      },
      content: allLines.slice(0, DEFAULT_LINE_WINDOW).join('\n'),
    }
  }

  const check = await assertConfinedReadPath(absCandidate, roots, { home, allowDirectory: true })
  if (!check.ok) {
    return {
      ok: false,
      error: check.error,
      message: check.error === 'sensitive-path'
        ? '出于安全策略，禁止预览敏感密钥或凭据文件。'
        : check.error === 'path-outside-allowed'
          ? '该路径位于允许的工作区与 Agent 产物目录之外。'
          : '文件不存在或无法读取。',
    }
  }

  const gitStatusMap = await getGitStatusMap(repoRoot, spawn, { cacheHub, scheduler, signal })
  const repoRel = repoRoot && isInsideDir(repoRoot, check.realPath) ? toPosixRel(repoRoot, check.realPath) : null
  const displayRel = realCwd && isInsideDir(realCwd, check.realPath)
    ? (toPosixRel(realCwd, check.realPath) || '.')
    : (repoRel || check.relPath)

  const mtimeMs = Math.round(check.stat.mtimeMs)
  const size = check.stat.size
  const mode = check.stat.mode
  const previewKey = makeCacheKey(
    'fs',
    'preview',
    check.realPath,
    mtimeMs,
    size,
    mode,
    check.stat.isDirectory() ? 'dir' : 'file',
    start ?? '',
    end ?? '',
    reveal ? 'reveal' : 'masked',
    displayRel,
  )
  const tags = repoRoot ? [`repo:${repoRoot}`, `path:${check.realPath}`] : [`path:${check.realPath}`]

  const loadPreview = async () => {
    // Directory preview
    if (check.stat.isDirectory()) {
      const tree = await readDirectoryEntriesLocal({
        check,
        baseDir: check.realPath,
        repoRoot,
        roots,
        showHidden: false,
        home,
        gitStatusMap,
      })
      return {
        ok: true,
        meta: {
          path: check.realPath,
          relPath: displayRel,
          name: path.basename(check.realPath),
          ext: '',
          kind: 'directory',
          mime: 'inode/directory',
          size: 0,
          mtimeMs,
          totalLines: 0,
          truncated: false,
          scope: check.scope,
          gitStatus: null,
          sensitive: false,
          redacted: false,
          isRemote: false,
        },
        entries: tree.ok ? tree.entries : [],
      }
    }

    // Open file strictly with O_NOFOLLOW
    let handle = null
    try {
      const flags = (fsConstants.O_RDONLY ?? 0) | (fsConstants.O_NOFOLLOW ?? 0)
      handle = await fsPromises.open(check.realPath, flags)
      const stat = await handle.stat()
      if (!stat.isFile()) {
        return { ok: false, error: 'invalid-path', message: '目标不是普通文件' }
      }

      const probeSize = Math.min(stat.size, 8192)
      const headBuf = Buffer.allocUnsafe(probeSize)
      if (probeSize > 0) {
        await handle.read(headBuf, 0, probeSize, 0)
      }

      const { kind, mime } = classifyKindAndMime(check.realPath, headBuf)
      const ext = path.extname(check.realPath).replace(/^\./, '').toLowerCase()
      const baseMeta = {
        path: check.realPath,
        relPath: displayRel,
        name: path.basename(check.realPath),
        ext,
        kind,
        mime,
        size: stat.size,
        mtimeMs: Math.round(stat.mtimeMs),
        scope: check.scope,
        gitStatus: repoRel ? (gitStatusMap.get(repoRel) ?? null) : null,
        sensitive: isEnvFile(check.realPath),
        redacted: false,
        isRemote: false,
      }

      // Pure media / PDF: frontend renders via `/plugin/fleet/file/raw`
      if (kind === 'image' || kind === 'pdf' || kind === 'audio' || kind === 'video') {
        return {
          ok: true,
          meta: { ...baseMeta, totalLines: 0, truncated: stat.size > MAX_LOCAL_RAW_BYTES },
        }
      }

      // Binary file: return metadata + 256-byte hex preview
      if (kind === 'binary') {
        return {
          ok: true,
          meta: { ...baseMeta, totalLines: 0, truncated: stat.size > HEX_PREVIEW_BYTES },
          hexPreview: formatHexPreview(headBuf),
        }
      }

      if (kind === 'spreadsheet') {
        if (stat.size > 8 * 1024 * 1024) return { ok: true, meta: { ...baseMeta, totalLines: 0, truncated: true }, sheets: [], truncated: true }
        const xlsxBuf = Buffer.allocUnsafe(stat.size)
        let xlsxOffset = 0
        while (xlsxOffset < stat.size) {
          const { bytesRead } = await handle.read(xlsxBuf, xlsxOffset, stat.size - xlsxOffset, xlsxOffset)
          if (bytesRead <= 0) break
          xlsxOffset += bytesRead
        }
        try {
          const parsed = parseXlsxBuffer(xlsxBuf.subarray(0, xlsxOffset))
          return { ok: true, meta: { ...baseMeta, totalLines: 0, truncated: Boolean(parsed.truncated) }, sheets: parsed.sheets, truncated: Boolean(parsed.truncated) }
        } catch {
          return { ok: false, error: 'invalid-xlsx', message: '无法解析 Excel 文件' }
        }
      }

      // Text / Code / Markdown / SVG / HTML / JSON / CSV
      const readLen = Math.min(stat.size, MAX_TEXT_PREVIEW_BYTES)
      const fullBuf = Buffer.allocUnsafe(readLen)
      let offset = 0
      while (offset < readLen) {
        const { bytesRead } = await handle.read(fullBuf, offset, readLen - offset, offset)
        if (bytesRead <= 0) break
        offset += bytesRead
      }
      let text = fullBuf.subarray(0, offset).toString('utf8')
      let redacted = false
      if (baseMeta.sensitive && !reveal) {
        const masked = redactEnvContent(text)
        text = masked.text
        redacted = masked.redactedCount > 0
      }

      const allLines = text.length === 0 ? [] : text.split(/\r?\n/)
      const totalLines = allLines.length
      const reqStart = Number.isInteger(start) && start >= 1 ? start : 1
      const defaultSpan = kind === 'code' ? DEFAULT_LINE_WINDOW : MAX_LINE_WINDOW
      const reqEnd = Number.isInteger(end) && end >= reqStart
        ? Math.min(end, reqStart + MAX_LINE_WINDOW - 1)
        : Math.min(totalLines, reqStart + defaultSpan - 1)
      const slicedLines = totalLines > 0 ? allLines.slice(reqStart - 1, reqEnd) : []
      const truncated = stat.size > MAX_TEXT_PREVIEW_BYTES || reqEnd < totalLines

      return {
        ok: true,
        meta: {
          ...baseMeta,
          totalLines,
          start: reqStart,
          end: Math.min(reqEnd, totalLines),
          truncated,
          redacted,
        },
        content: slicedLines.join('\n'),
      }
    } catch (err) {
      return {
        ok: false,
        error: err?.code === 'ENOENT' ? 'file-not-found' : 'read-failed',
        message: '读取文件内容失败',
      }
    } finally {
      if (handle) {
        try { await handle.close() } catch { /* ignore */ }
      }
    }
  }

  const runScheduled = () => (scheduler && typeof scheduler.schedule === 'function'
    ? scheduler.schedule('fs-io', () => loadPreview(), { priority: 0, signal })
    : loadPreview())

  if (cacheHub && typeof cacheHub.get === 'function') {
    return cacheHub.get(previewKey, runScheduled, {
      ns: 'fs:preview',
      ttlMs: FS_PREVIEW_TTL_MS,
      swrMs: FS_PREVIEW_SWR_MS,
      errorTtlMs: 0,
      tags,
    })
  }
  return runScheduled()
}

/**
 * Open a confined raw byte stream (or buffer for remote SSH) with Range + hardened CSP headers.
 */
export async function openFileRawStream({
  cwd = '',
  filePath = '',
  rangeHeader = '',
  download = false,
  home = os.homedir(),
  extraRoots = [],
  spawn = nodeSpawn,
  remoteMachine = null,
  mux = null,
} = {}) {
  if (typeof filePath !== 'string' || filePath.trim() === '' || filePath.includes('\0')) {
    return { ok: false, status: 400, error: 'invalid-path', message: 'filePath is required' }
  }

  if (remoteMachine && remoteMachine.target) {
    return await readRemoteRawBytes({
      machine: remoteMachine,
      cwd,
      filePath,
      download,
      spawn,
      mux,
    })
  }

  const { roots, realCwd, repoRoot } = await resolveAllowedRoots({ cwd, home, extraRoots, spawn })
  const expanded = filePath.startsWith('~/') && home ? path.join(home, filePath.slice(2)) : filePath
  const absCandidate = path.isAbsolute(expanded)
    ? expanded
    : path.resolve(realCwd || repoRoot || process.cwd(), expanded)

  const check = await assertConfinedReadPath(absCandidate, roots, { home, allowDirectory: false })
  if (!check.ok) {
    const status = check.error === 'sensitive-path' || check.error === 'path-outside-allowed' ? 403 : 404
    return { ok: false, status, error: check.error, message: '无法访问该原始文件' }
  }

  if (check.stat.size > MAX_LOCAL_RAW_BYTES) {
    return { ok: false, status: 413, error: 'file-too-large', message: '文件超过 25 MB 预览上限' }
  }

  const headBuf = await readHeadBytes(check.realPath, 8192)
  const { kind, mime } = classifyKindAndMime(check.realPath, headBuf)
  const fileName = path.basename(check.realPath).replace(/["\r\n]/g, '_')
  const totalSize = check.stat.size

  const headers = {
    'content-type': mime,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes',
    'content-disposition': `${download ? 'attachment' : 'inline'}; filename="${fileName}"`,
  }
  if (kind === 'svg' || kind === 'html') {
    headers['content-security-policy'] = SANDBOX_RAW_CSP
  }

  const range = parseByteRange(rangeHeader, totalSize)
  if (!range.ok) return { ok: false, status: 416, error: 'range-not-satisfiable', headers: { 'content-range': range.contentRange, 'accept-ranges': 'bytes' }, message: 'Range not satisfiable' }
  if (range.partial) {
    headers['content-range'] = range.contentRange
    headers['content-length'] = String(range.length)
    return { ok: true, status: 206, headers, stream: createReadStream(check.realPath, { start: range.start, end: range.end }) }
  }

  headers['content-length'] = String(totalSize)
  const stream = createReadStream(check.realPath)
  return { ok: true, status: 200, headers, stream }
}

/**
 * Lazy directory tree listing for workspace/artifact directories.
 * Caches local directory listings by `(realPath, mtimeMs, size, mode)` in `cacheHub` (`fs:preview`, ttl 30s / swr 120s)
 * under the `fs-io` lane when provided.
 */
export async function listDirectoryTree({
  cwd = '',
  dir = '',
  showHidden = false,
  home = os.homedir(),
  extraRoots = [],
  spawn = nodeSpawn,
  remoteMachine = null,
  mux = null,
  cacheHub = null,
  scheduler = null,
  signal = null,
} = {}) {
  if (signal?.aborted) throw createAbortError(signal.reason)

  if (remoteMachine && remoteMachine.target) {
    return await listRemoteDirectory({
      machine: remoteMachine,
      cwd,
      dir,
      showHidden,
      spawn,
      mux,
    })
  }

  const { roots, realCwd, repoRoot } = await resolveAllowedRoots({ cwd, home, extraRoots, spawn, cacheHub, scheduler, signal })
  const baseDir = realCwd || repoRoot
  if (!baseDir) {
    return { ok: false, error: 'invalid-path', message: '工作区目录不可用', entries: [] }
  }

  const targetDir = typeof dir === 'string' && dir.trim() !== ''
    ? (path.isAbsolute(dir) ? dir : path.resolve(baseDir, dir))
    : baseDir

  const check = await assertConfinedReadPath(targetDir, roots, { home, allowDirectory: true })
  if (!check.ok || !check.stat.isDirectory()) {
    return { ok: false, error: check.error || 'not-a-directory', message: '无法读取目录', entries: [] }
  }

  const gitStatusMap = await getGitStatusMap(repoRoot, spawn, { cacheHub, scheduler, signal })
  const cacheKey = makeCacheKey(
    'fs',
    'preview',
    'tree',
    check.realPath,
    Math.round(check.stat.mtimeMs),
    check.stat.size,
    check.stat.mode,
    showHidden ? 'hidden' : 'visible',
  )
  const tags = repoRoot ? [`repo:${repoRoot}`, `path:${check.realPath}`] : [`path:${check.realPath}`]
  const loadTree = () => readDirectoryEntriesLocal({ check, baseDir, repoRoot, roots, showHidden, home, gitStatusMap })
  const runScheduled = () => (scheduler && typeof scheduler.schedule === 'function'
    ? scheduler.schedule('fs-io', () => loadTree(), { priority: 0, signal })
    : loadTree())

  if (cacheHub && typeof cacheHub.get === 'function') {
    return cacheHub.get(cacheKey, runScheduled, {
      ns: 'fs:preview',
      ttlMs: FS_PREVIEW_TTL_MS,
      swrMs: FS_PREVIEW_SWR_MS,
      errorTtlMs: 0,
      tags,
    })
  }
  return runScheduled()
}

/* ------------------------------------------------------------------- Remote SSH Read-Only Bridge */

const REMOTE_HELPER_PY = [
  'import base64, json, os, sys',
  'mode = sys.argv[1]',
  'cwd = os.path.expanduser(sys.argv[2] or "~")',
  'arg3 = sys.argv[3] if len(sys.argv) > 3 else ""',
  'arg4 = sys.argv[4] if len(sys.argv) > 4 else ""',
  'arg5 = sys.argv[5] if len(sys.argv) > 5 else ""',
  'home = os.path.expanduser("~")',
  'BLOCKED_REL = [".ssh",".aws",".gnupg",".kube",".netrc",".npmrc",".pypirc"]',
  'BLOCKED_BASE = {"id_rsa","id_ed25519","id_dsa","id_ecdsa","authorized_keys","credentials.json"}',
  'BLOCKED_EXT = {"pem","key","p12","pfx","jks","keystore"}',
  'ALLOW_REL = [".gemini/antigravity-cli/brain",".claude",".codex",".dsh",".pi/agent"]',
  'def inside(root, cand):',
  '  return cand == root or cand.startswith(root.rstrip("/") + "/")',
  'def sensitive(p):',
  '  rp = os.path.abspath(p)',
  '  b = os.path.basename(rp).lower()',
  '  ext = b.rsplit(".", 1)[1] if "." in b else ""',
  '  if b in BLOCKED_BASE or ext in BLOCKED_EXT: return True',
  '  for rel in BLOCKED_REL:',
  '    if inside(os.path.join(home, rel), rp): return True',
  '  return False',
  'roots = []',
  'if os.path.isdir(cwd): roots.append((os.path.realpath(cwd), "workspace"))',
  'for rel in ALLOW_REL:',
  '  d = os.path.join(home, rel)',
  '  if os.path.isdir(d): roots.append((os.path.realpath(d), "artifact"))',
  'def confine(p):',
  '  p = os.path.expanduser(p)',
  '  if not os.path.isabs(p): p = os.path.join(cwd, p)',
  '  if sensitive(p): return None, "sensitive-path", None',
  '  if not os.path.exists(p): return None, "file-not-found", None',
  '  rp = os.path.realpath(p)',
  '  if sensitive(rp): return None, "sensitive-path", None',
  '  for r, sc in roots:',
  '    if inside(r, rp): return rp, None, (r, sc)',
  '  return None, "path-outside-allowed", None',
  'if mode == "resolve":',
  '  rp, err, info = confine(arg3)',
  '  if not rp and not os.path.isabs(arg3) and os.path.isdir(cwd):',
  '    needle = arg3.lstrip("/").lower()',
  '    matches = []',
  '    rcwd = os.path.realpath(cwd)',
  '    for root, dirs, files in os.walk(rcwd):',
  '      dirs[:] = [d for d in dirs if d not in {".git","node_modules","dist","__pycache__"}]',
  '      for f in files:',
  '        fp = os.path.join(root, f)',
  '        rel = os.path.relpath(fp, rcwd).replace("\\\\", "/")',
  '        rl = rel.lower()',
  '        if rl == needle or rl.endswith("/" + needle) or ("/" not in needle and f.lower() == needle):',
  '          matches.append((fp, rel))',
  '          if len(matches) >= 9: break',
  '      if len(matches) >= 9: break',
  '    if matches:',
  '      rp, err, info = confine(matches[0][0])',
  '      alts = [{"path": m[0], "relPath": m[1], "name": os.path.basename(m[0])} for m in matches[1:]]',
  '    else: alts = []',
  '  else: alts = []',
  '  if not rp:',
  '    print(json.dumps({"ok": False, "error": err or "file-not-found"}))',
  '    sys.exit(0)',
  '  st = os.stat(rp)',
  '  is_dir = os.path.isdir(rp)',
  '  rel = os.path.relpath(rp, info[0]).replace("\\\\", "/")',
  '  print(json.dumps({"ok": True, "path": rp, "relPath": rel, "name": os.path.basename(rp), "scope": info[1], "size": st.st_size, "mtimeMs": int(st.st_mtime*1000), "isDir": is_dir, "alternatives": alts}))',
  'elif mode == "preview":',
  '  rp, err, info = confine(arg3)',
  '  if not rp:',
  '    print(json.dumps({"ok": False, "error": err or "file-not-found"}))',
  '    sys.exit(0)',
  '  st = os.stat(rp)',
  '  if os.path.isdir(rp):',
  '    print(json.dumps({"ok": True, "isDir": True, "path": rp, "relPath": os.path.relpath(rp, info[0]), "name": os.path.basename(rp), "scope": info[1]}))',
  '    sys.exit(0)',
  '  cap = 2 * 1024 * 1024',
  '  with open(rp, "rb") as fh: data = fh.read(cap)',
  '  is_bin = (b"\\x00" in data[:8192])',
  '  rel = os.path.relpath(rp, info[0]).replace("\\\\", "/")',
  '  if is_bin:',
  '    print(json.dumps({"ok": True, "path": rp, "relPath": rel, "name": os.path.basename(rp), "scope": info[1], "size": st.st_size, "mtimeMs": int(st.st_mtime*1000), "binary": True, "headB64": base64.b64encode(data[:512]).decode("ascii")}))',
  '  else:',
  '    print(json.dumps({"ok": True, "path": rp, "relPath": rel, "name": os.path.basename(rp), "scope": info[1], "size": st.st_size, "mtimeMs": int(st.st_mtime*1000), "binary": False, "truncated": st.st_size > cap, "content": data.decode("utf-8", "replace")}))',
  'elif mode == "raw":',
  '  rp, err, _ = confine(arg3)',
  '  if not rp or os.path.isdir(rp): sys.exit(2)',
  '  if os.path.getsize(rp) > 10 * 1024 * 1024: sys.exit(3)',
  '  with open(rp, "rb") as fh:',
  '    sys.stdout.buffer.write(fh.read(10 * 1024 * 1024))',
  'elif mode == "tree":',
  '  target = arg3 if arg3 else cwd',
  '  rp, err, info = confine(target)',
  '  if not rp or not os.path.isdir(rp):',
  '    print(json.dumps({"ok": False, "error": err or "not-a-directory", "entries": []}))',
  '    sys.exit(0)',
  '  show_hidden = (arg4 == "1")',
  '  out = []',
  '  for name in sorted(os.listdir(rp)):',
  '    if not show_hidden and name.startswith(".") and name not in {".env",".github"}: continue',
  '    if name in {".git","node_modules","dist","__pycache__"}: continue',
  '    fp = os.path.join(rp, name)',
  '    if sensitive(fp): continue',
  '    try: st = os.stat(fp)',
  '    except OSError: continue',
  '    out.append({"name": name, "path": os.path.realpath(fp), "relPath": os.path.relpath(os.path.realpath(fp), info[0]).replace("\\\\", "/"), "isDir": os.path.isdir(fp), "size": 0 if os.path.isdir(fp) else st.st_size, "mtimeMs": int(st.st_mtime*1000)})',
  '  out.sort(key=lambda x: (not x["isDir"], x["name"]))',
  '  print(json.dumps({"ok": True, "dir": os.path.relpath(rp, info[0]).replace("\\\\", "/"), "absDir": rp, "entries": out}))',
].join('\n')

export function shellSingleQuote(value) {
  return String.fromCharCode(39) + String(value).replaceAll(String.fromCharCode(39), String.fromCharCode(39, 34, 39, 34, 39)) + String.fromCharCode(39)
}

function buildRemoteSshArgs(target, mode, cwd, arg3 = '', arg4 = '', { mux = null } = {}) {
  assertValidSshTarget(target)
  return [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=5',
    '-o', 'ControlPath=none',
    ...(mux?.args?.(target, 'exec') ?? ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ControlMaster=no', '-o', 'ControlPath=none']),
    target,
    shellSingleQuote('python3'), shellSingleQuote('-'),
    shellSingleQuote(mode),
    shellSingleQuote(cwd || '~'),
    shellSingleQuote(arg3 || ''),
    shellSingleQuote(arg4 || ''),
  ]
}

async function resolveRemoteFile({ machine, cwd, parsed, spawn = nodeSpawn }) {
  try {
    const args = buildRemoteSshArgs(machine.target, 'resolve', cwd, parsed.cleanPath)
    const res = await runCmd(spawn, 'ssh', args, {
      env: nonInteractiveEnv(),
      input: REMOTE_HELPER_PY,
      timeoutMs: SSH_META_TIMEOUT_MS,
      maxBytes: 128 * 1024,
    })
    if (!res.ok) {
      return { ok: false, error: res.timedOut ? 'timeout' : 'remote-failed', message: `无法通过 SSH 访问远程主机 ${machine.label}` }
    }
    const data = JSON.parse(res.stdout.toString('utf8').trim())
    if (!data.ok) {
      return { ok: false, error: data.error || 'file-not-found', message: `远程主机 ${machine.label} 未找到该文件` }
    }
    const { kind, mime } = data.isDir ? { kind: 'directory', mime: 'inode/directory' } : classifyKindAndMime(data.path, null)
    return {
      ok: true,
      resolved: {
        path: data.path,
        relPath: data.relPath || data.name,
        name: data.name,
        scope: data.scope || 'workspace',
        kind,
        mime,
        size: data.size ?? 0,
        mtimeMs: data.mtimeMs ?? null,
        isDir: Boolean(data.isDir),
        isRemote: true,
        machine: machine.label,
        existsOnDisk: true,
        gitStatus: null,
        gitFallback: null,
        line: parsed.line,
        endLine: parsed.endLine,
        col: parsed.col,
      },
      alternatives: Array.isArray(data.alternatives) ? data.alternatives : [],
    }
  } catch (err) {
    return { ok: false, error: 'remote-failed', message: err?.message || 'SSH 文件解析失败' }
  }
}

async function readRemoteFilePreview({ machine, cwd, filePath, start, end, reveal = false, spawn = nodeSpawn }) {
  try {
    const args = buildRemoteSshArgs(machine.target, 'preview', cwd, filePath)
    const res = await runCmd(spawn, 'ssh', args, {
      env: nonInteractiveEnv(),
      input: REMOTE_HELPER_PY,
      timeoutMs: SSH_META_TIMEOUT_MS,
      maxBytes: MAX_TEXT_PREVIEW_BYTES + 64 * 1024,
    })
    if (!res.ok) {
      return { ok: false, error: res.timedOut ? 'timeout' : 'remote-failed', message: `无法读取远程主机 ${machine.label} 文件` }
    }
    const data = JSON.parse(res.stdout.toString('utf8').trim())
    if (!data.ok) {
      return { ok: false, error: data.error || 'file-not-found', message: '远程文件不可读或超出允许路径' }
    }
    if (data.isDir) {
      const tree = await listRemoteDirectory({ machine, cwd, dir: data.path, showHidden: false, spawn })
      return {
        ok: true,
        meta: {
          path: data.path,
          relPath: data.relPath,
          name: data.name,
          ext: '',
          kind: 'directory',
          mime: 'inode/directory',
          size: 0,
          mtimeMs: null,
          totalLines: 0,
          truncated: false,
          scope: data.scope || 'workspace',
          gitStatus: null,
          sensitive: false,
          redacted: false,
          isRemote: true,
          machine: machine.label,
        },
        entries: tree.ok ? tree.entries : [],
      }
    }

    const headBuf = data.headB64 ? Buffer.from(data.headB64, 'base64') : null
    const { kind, mime } = classifyKindAndMime(data.path, headBuf)
    const ext = path.extname(data.path).replace(/^\./, '').toLowerCase()
    const sensitive = isEnvFile(data.path)

    if (kind === 'image' || kind === 'pdf' || kind === 'audio' || kind === 'video') {
      return {
        ok: true,
        meta: {
          path: data.path,
          relPath: data.relPath,
          name: data.name,
          ext,
          kind,
          mime,
          size: data.size ?? 0,
          mtimeMs: data.mtimeMs ?? null,
          totalLines: 0,
          truncated: (data.size ?? 0) > MAX_REMOTE_RAW_BYTES,
          scope: data.scope || 'workspace',
          gitStatus: null,
          sensitive: false,
          redacted: false,
          isRemote: true,
          machine: machine.label,
        },
      }
    }

    if (data.binary || kind === 'binary') {
      return {
        ok: true,
        meta: {
          path: data.path,
          relPath: data.relPath,
          name: data.name,
          ext,
          kind: 'binary',
          mime: 'application/octet-stream',
          size: data.size ?? 0,
          mtimeMs: data.mtimeMs ?? null,
          totalLines: 0,
          truncated: true,
          scope: data.scope || 'workspace',
          gitStatus: null,
          sensitive: false,
          redacted: false,
          isRemote: true,
          machine: machine.label,
        },
        hexPreview: formatHexPreview(headBuf),
      }
    }

    let text = String(data.content ?? '')
    let redacted = false
    if (sensitive && !reveal) {
      const masked = redactEnvContent(text)
      text = masked.text
      redacted = masked.redactedCount > 0
    }
    const allLines = text.length === 0 ? [] : text.split(/\r?\n/)
    const totalLines = allLines.length
    const reqStart = Number.isInteger(start) && start >= 1 ? start : 1
    const reqEnd = Number.isInteger(end) && end >= reqStart
      ? Math.min(end, reqStart + MAX_LINE_WINDOW - 1)
      : Math.min(totalLines, reqStart + DEFAULT_LINE_WINDOW - 1)
    return {
      ok: true,
      meta: {
        path: data.path,
        relPath: data.relPath,
        name: data.name,
        ext,
        kind,
        mime,
        size: data.size ?? Buffer.byteLength(text, 'utf8'),
        mtimeMs: data.mtimeMs ?? null,
        totalLines,
        start: reqStart,
        end: Math.min(reqEnd, totalLines),
        truncated: Boolean(data.truncated) || reqEnd < totalLines,
        scope: data.scope || 'workspace',
        gitStatus: null,
        sensitive,
        redacted,
        isRemote: true,
        machine: machine.label,
      },
      content: allLines.slice(reqStart - 1, reqEnd).join('\n'),
    }
  } catch (err) {
    return { ok: false, error: 'remote-failed', message: err?.message || 'SSH 读取预览失败' }
  }
}

async function readRemoteRawBytes({ machine, cwd, filePath, download = false, spawn = nodeSpawn }) {
  try {
    const args = buildRemoteSshArgs(machine.target, 'raw', cwd, filePath)
    const res = await runCmd(spawn, 'ssh', args, {
      env: nonInteractiveEnv(),
      input: REMOTE_HELPER_PY,
      timeoutMs: SSH_RAW_TIMEOUT_MS,
      maxBytes: MAX_REMOTE_RAW_BYTES,
    })
    if (!res.ok) {
      const status = res.code === 3 ? 413 : 404
      return { ok: false, status, error: res.code === 3 ? 'file-too-large' : 'remote-failed', message: '无法读取远程原始文件' }
    }
    const buf = res.stdout
    const { kind, mime } = classifyKindAndMime(filePath, buf)
    const fileName = path.basename(filePath).replace(/["\r\n]/g, '_')
    const headers = {
      'content-type': mime,
      'content-length': String(buf.length),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-disposition': `${download ? 'attachment' : 'inline'}; filename="${fileName}"`,
    }
    if (kind === 'svg' || kind === 'html') {
      headers['content-security-policy'] = SANDBOX_RAW_CSP
    }
    return { ok: true, status: 200, headers, buffer: buf }
  } catch {
    return { ok: false, status: 502, error: 'remote-failed', message: 'SSH 读取原始字节失败' }
  }
}

async function listRemoteDirectory({ machine, cwd, dir = '', showHidden = false, spawn = nodeSpawn }) {
  try {
    const args = buildRemoteSshArgs(machine.target, 'tree', cwd, dir, showHidden ? '1' : '0')
    const res = await runCmd(spawn, 'ssh', args, {
      env: nonInteractiveEnv(),
      input: REMOTE_HELPER_PY,
      timeoutMs: SSH_META_TIMEOUT_MS,
      maxBytes: 256 * 1024,
    })
    if (!res.ok) {
      return { ok: false, error: 'remote-failed', message: `无法读取远程目录 (${machine.label})`, entries: [] }
    }
    const data = JSON.parse(res.stdout.toString('utf8').trim())
    if (!data.ok) return { ok: false, error: data.error || 'read-failed', entries: [] }
    const entries = (Array.isArray(data.entries) ? data.entries : []).map((ent) => ({
      ...ent,
      kind: ent.isDir ? 'directory' : classifyKindAndMime(ent.name, null).kind,
      gitStatus: null,
    }))
    return { ok: true, dir: data.dir === '.' ? '' : (data.dir || ''), absDir: data.absDir, entries }
  } catch {
    return { ok: false, error: 'remote-failed', message: 'SSH 目录读取失败', entries: [] }
  }
}
