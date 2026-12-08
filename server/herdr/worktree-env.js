/**
 * Safe Worktree Environment Isolation for parallel Herdr runs:
 * `.worktreeinclude` safe sync (`realpathSync` containment + caps), opt-in APFS CoW (`@cow:`),
 * deterministic port/env file (`.dsh-fleet.lane.env` `0o600` + git `info/exclude`), and SHA-256 trusted `.dsh-fleet.json` hooks (`shell: false`).
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
export const MAX_INCLUDE_FILES = 64, MAX_INCLUDE_FILE_BYTES = 10 * 1024 * 1024, MAX_INCLUDE_TOTAL_BYTES = 32 * 1024 * 1024
export const MAX_COW_ENTRIES = 4, LANE_ENV_FILE = '.dsh-fleet.lane.env'
const MAX_HOOK_CMDS = 4, MAX_HOOK_ARGS = 32, COW_TIMEOUT_MS = 15_000, SETUP_TIMEOUT_MS = 60_000, TEARDOWN_TIMEOUT_MS = 30_000
const slugify = (raw, fb = 'dsh_fleet', max = 28) => String(raw || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max) || fb

export const isContainedPath = (rootReal, targetReal) => targetReal.startsWith(rootReal + path.sep)

function assertDestContained(wtReal, destAbs) {
  const abs = path.resolve(destAbs)
  if (!isContainedPath(wtReal, abs)) return false
  for (let probe = abs; probe && probe !== wtReal; ) {
    let exists = false
    try { fs.lstatSync(probe); exists = true } catch {}
    if (exists) {
      try { const real = fs.realpathSync(probe); return real === wtReal || isContainedPath(wtReal, real) }
      catch { return false }
    }
    const parent = path.dirname(probe)
    if (parent === probe) break
    probe = parent
  }
  return true
}

export function validateIncludePattern(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return { ok: false, reason: 'empty' }
  if (s.includes('\0') || s.startsWith('/') || s.startsWith('\\') || s.startsWith('~') || /^[a-zA-Z]:/.test(s) || s.includes('\\')) {
    return { ok: false, reason: 'invalid_pattern' }
  }
  const segs = s.split('/').filter(Boolean)
  if (!segs.length || segs.some((seg) => seg === '..' || seg === '.' || seg === '.git')) return { ok: false, reason: 'invalid_pattern' }
  const norm = segs.join('/')
  return (norm === '.git' || norm.startsWith('.git/')) ? { ok: false, reason: 'invalid_pattern' } : { ok: true, pattern: norm }
}

function globToRegExp(pattern) {
  let re = '^'
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === '*' && pattern[i + 1] === '*') { re += pattern[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += pattern[i + 2] === '/' ? 2 : 1 }
    else if (ch === '*') re += '[^/]*'
    else if (ch === '?') re += '[^/]'
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`${re}$`)
}

function walkRelativeFiles(repoReal, startRel, { maxFiles = MAX_INCLUDE_FILES * 2, maxDepth = 8, includeNodeModules = false } = {}) {
  const out = []
  const visit = (dirAbs, prefix, depth) => {
    if (depth < 0 || out.length >= maxFiles) return
    let ents
    try { ents = fs.readdirSync(dirAbs, { withFileTypes: true }) } catch { return }
    for (const ent of ents) {
      if (out.length >= maxFiles) break
      if (ent.name === '.git' || (!includeNodeModules && ent.name === 'node_modules')) continue
      const abs = path.join(dirAbs, ent.name), rel = prefix ? `${prefix}/${ent.name}` : ent.name
      if (ent.isSymbolicLink() || ent.isFile()) out.push({ rel, abs, isSymlink: ent.isSymbolicLink() })
      else if (ent.isDirectory()) visit(abs, rel, depth - 1)
    }
  }
  visit(startRel ? path.join(repoReal, startRel) : repoReal, startRel, maxDepth)
  return out
}

export function parseWorktreeInclude(rawText) {
  const includes = [], cows = [], rejected = []
  for (const rawLine of String(rawText || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const isCow = line.startsWith('@cow:'), v = validateIncludePattern(isCow ? line.slice(5).trim() : line)
    if (!v.ok) rejected.push({ path: line, reason: v.reason })
    else (isCow ? cows : includes).push(v.pattern)
  }
  return { includes, cows, rejected }
}

export function buildLaneEnv(repoCwd, laneIndex, portBase = 3100) {
  const idx = Math.max(1, Math.min(6, Math.trunc(Number(laneIndex) || 1)))
  const baseNum = Math.trunc(Number(portBase))
  const safeBase = Number.isInteger(baseNum) && baseNum >= 1024 && baseNum <= 60000 ? baseNum : 3100
  const port = String(safeBase + idx * 10)
  const prefix = slugify(path.basename(String(repoCwd || '')), 'dsh_fleet').replace(/-/g, '_')
  return { FLEET_LANE_INDEX: String(idx), FLEET_PORT_BASE: port, PORT: port, COMPOSE_PROJECT_NAME: `${prefix}_lane_${idx}` }
}

export async function writeLaneEnvFile(worktreeCwd, laneEnv) {
  const wtReal = fs.realpathSync(worktreeCwd), envAbs = path.join(wtReal, LANE_ENV_FILE)
  if (!assertDestContained(wtReal, envAbs)) throw new Error('lane env path escapes worktree')
  fs.writeFileSync(envAbs, `${Object.entries(laneEnv).map(([k, v]) => `${k}=${v}`).join('\n')}\n`, { encoding: 'utf8', mode: 0o600 })
  try { fs.chmodSync(envAbs, 0o600) } catch {}
  try {
    const { stdout } = await execFileAsync('git', ['-C', wtReal, 'rev-parse', '--git-path', 'info/exclude'], { timeout: 3000, encoding: 'utf8', shell: false })
    const rawExcl = String(stdout || '').trim()
    if (rawExcl) {
      const exclPath = path.isAbsolute(rawExcl) ? rawExcl : path.resolve(wtReal, rawExcl)
      fs.mkdirSync(path.dirname(exclPath), { recursive: true })
      const cur = fs.existsSync(exclPath) ? fs.readFileSync(exclPath, 'utf8') : ''
      if (!cur.split(/\r?\n/).map((l) => l.trim()).includes(LANE_ENV_FILE)) {
        fs.appendFileSync(exclPath, `${cur && !cur.endsWith('\n') ? '\n' : ''}${LANE_ENV_FILE}\n`, 'utf8')
      }
    }
  } catch {}
  return { file: LANE_ENV_FILE, env: laneEnv }
}

function sanitizeHookList(list) {
  if (list === undefined || list === null) return []
  if (!Array.isArray(list) || list.length > MAX_HOOK_CMDS) return null
  const out = []
  for (const cmd of list) {
    if (!Array.isArray(cmd) || cmd.length < 1 || cmd.length > MAX_HOOK_ARGS) return null
    if (cmd.some((a, i) => typeof a !== 'string' || a.includes('\0') || (i === 0 && !a.trim()))) return null
    out.push([...cmd])
  }
  return out
}

export function inspectRepoHooks(repoCwd, { configStore = null } = {}) {
  if (!repoCwd || !fs.existsSync(repoCwd)) return null
  const repoReal = fs.realpathSync(repoCwd), hookPath = path.join(repoReal, '.dsh-fleet.json')
  if (!fs.existsSync(hookPath)) return null
  let hookReal, parsed
  try { hookReal = fs.realpathSync(hookPath) } catch { return null }
  if (!isContainedPath(repoReal, hookReal)) return null
  try { parsed = JSON.parse(fs.readFileSync(hookReal, 'utf8')) } catch { return { invalid: true, repoReal } }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { invalid: true, repoReal }
  const setupArgv = sanitizeHookList(parsed.setupArgv), teardownArgv = sanitizeHookList(parsed.teardownArgv)
  if (!setupArgv || !teardownArgv) return { invalid: true, repoReal }
  if (!setupArgv.length && !teardownArgv.length) return null
  const hash = createHash('sha256').update(JSON.stringify({ setupArgv, teardownArgv }), 'utf8').digest('hex')
  const trustedMap = configStore?.load?.()?.trustedRepoHooks || {}
  return { repoReal, setupArgv, teardownArgv, hash, trusted: trustedMap[repoReal] === hash }
}

export function resolveHookTrust(repoCwd, { isolation = {}, confirmed = false, configStore = null } = {}) {
  const info = inspectRepoHooks(repoCwd, { configStore })
  if (!info || info.invalid) return { info, canRun: false, hookNotice: null }
  let trusted = info.trusted
  if (!trusted && isolation?.runHooks === true && confirmed === true && isolation?.trustHookHash === info.hash) {
    if (configStore) configStore.update({ trustedRepoHooks: { ...(configStore.load().trustedRepoHooks || {}), [info.repoReal]: info.hash } })
    trusted = true
  }
  const hookNotice = !trusted ? { status: 'untrusted', hash: info.hash, setupArgv: info.setupArgv, teardownArgv: info.teardownArgv } : null
  return { info: { ...info, trusted }, canRun: Boolean(isolation?.runHooks === true && trusted), hookNotice }
}

export async function runTrustedHooks(argvList, { cwd, env = {}, timeoutMs = SETUP_TIMEOUT_MS } = {}) {
  const results = []
  for (const argv of argvList || []) {
    const t0 = Date.now()
    try {
      const { stdout, stderr } = await execFileAsync(argv[0], argv.slice(1), { cwd, env: { ...process.env, ...env }, shell: false, timeout: timeoutMs, maxBuffer: 256 * 1024, encoding: 'utf8' })
      results.push({ argv, ok: true, durationMs: Date.now() - t0, output: String(stdout || stderr || '').slice(-1024) })
    } catch (err) {
      results.push({ argv, ok: false, durationMs: Date.now() - t0, error: String(err?.stderr || err?.message || err).slice(0, 300) })
      break
    }
  }
  return results
}

export async function runTeardownHooks(repoCwd, worktreeCwd, { configStore = null, laneEnv = {} } = {}) {
  const info = inspectRepoHooks(repoCwd, { configStore })
  if (!info || info.invalid || !info.trusted || !info.teardownArgv.length || !worktreeCwd || !fs.existsSync(worktreeCwd)) return []
  return runTrustedHooks(info.teardownArgv, { cwd: fs.realpathSync(worktreeCwd), env: laneEnv, timeoutMs: TEARDOWN_TIMEOUT_MS })
}

export async function syncWorktreeInclude(repoCwd, worktreeCwd, { apfsCow, platform = process.platform } = {}) {
  const repoReal = fs.realpathSync(repoCwd), wtReal = fs.realpathSync(worktreeCwd), incPath = path.join(repoReal, '.worktreeinclude')
  const copied = [], skipped = [], cow = []
  if (!fs.existsSync(incPath)) return { copied, skipped, cow }
  let incReal
  try { incReal = fs.realpathSync(incPath) } catch { return { copied, skipped, cow } }
  if (!isContainedPath(repoReal, incReal)) return { copied, skipped: [{ path: '.worktreeinclude', reason: 'symlink_escape' }], cow }

  const { includes, cows, rejected } = parseWorktreeInclude(fs.readFileSync(incReal, 'utf8'))
  skipped.push(...rejected)
  let totalBytes = 0, walkedAll = null
  const seen = new Set()
  const copyCandidate = (rel) => {
    if (seen.has(rel)) return
    seen.add(rel)
    if (copied.length >= MAX_INCLUDE_FILES) return void skipped.push({ path: rel, reason: 'max_files' })
    const srcAbs = path.join(repoReal, rel)
    let lst, srcReal, st
    try { lst = fs.lstatSync(srcAbs) } catch { return }
    try { srcReal = fs.realpathSync(srcAbs) } catch { return void skipped.push({ path: rel, reason: 'symlink_escape' }) }
    if (!isContainedPath(repoReal, srcReal)) return void skipped.push({ path: rel, reason: 'symlink_escape' })
    try { st = lst.isSymbolicLink() ? fs.statSync(srcReal) : lst } catch { return }
    if (!st.isFile()) return
    if (st.size > MAX_INCLUDE_FILE_BYTES) return void skipped.push({ path: rel, reason: 'file_too_large' })
    if (totalBytes + st.size > MAX_INCLUDE_TOTAL_BYTES) return void skipped.push({ path: rel, reason: 'total_limit' })
    const destAbs = path.join(wtReal, rel)
    if (!assertDestContained(wtReal, destAbs)) return void skipped.push({ path: rel, reason: 'symlink_escape' })
    if (fs.existsSync(destAbs)) return void skipped.push({ path: rel, reason: 'exists' })
    fs.mkdirSync(path.dirname(destAbs), { recursive: true })
    if (!assertDestContained(wtReal, destAbs)) return void skipped.push({ path: rel, reason: 'symlink_escape' })
    fs.copyFileSync(srcReal, destAbs, fs.constants.COPYFILE_EXCL)
    copied.push(rel); totalBytes += st.size
  }

  for (const pat of includes) {
    if (!/[*?]/.test(pat)) {
      let lst
      try { lst = fs.lstatSync(path.join(repoReal, pat)) } catch { continue }
      if (lst.isSymbolicLink() || !lst.isDirectory()) copyCandidate(pat)
      else for (const f of walkRelativeFiles(repoReal, pat, { includeNodeModules: pat.includes('node_modules') })) copyCandidate(f.rel)
    } else {
      const re = globToRegExp(pat)
      const list = pat.includes('node_modules') ? walkRelativeFiles(repoReal, '', { includeNodeModules: true }) : (walkedAll ||= walkRelativeFiles(repoReal, ''))
      for (const f of list) if (re.test(f.rel)) copyCandidate(f.rel)
    }
  }

  for (let i = 0; i < cows.length; i += 1) {
    const rel = cows[i], pushSkip = (reason) => cow.push({ path: rel, mode: 'cow', status: 'skipped', reason })
    if (i >= MAX_COW_ENTRIES) { pushSkip('cow_limit'); continue }
    if (apfsCow === false) { pushSkip('disabled'); continue }
    if (platform !== 'darwin') { pushSkip('unsupported_platform'); continue }
    const srcAbs = path.join(repoReal, rel), destAbs = path.join(wtReal, rel)
    try { fs.lstatSync(srcAbs) } catch { pushSkip('missing'); continue }
    let srcReal
    try { srcReal = fs.realpathSync(srcAbs) } catch { pushSkip('symlink_escape'); continue }
    if (!isContainedPath(repoReal, srcReal) || !assertDestContained(wtReal, destAbs)) { pushSkip('symlink_escape'); continue }
    if (fs.existsSync(destAbs)) { pushSkip('exists'); continue }
    fs.mkdirSync(path.dirname(destAbs), { recursive: true })
    try {
      await execFileAsync('cp', ['-cR', srcReal, destAbs], { shell: false, timeout: COW_TIMEOUT_MS, encoding: 'utf8' })
      cow.push({ path: rel, mode: 'cow', status: 'cloned' })
    } catch (err) {
      try { fs.rmSync(destAbs, { recursive: true, force: true }) } catch {}
      pushSkip(String(err?.code || 'cow_failed'))
    }
  }
  return { copied, skipped, cow }
}

export async function provisionWorktreeEnv({
  repoCwd, worktreeCwd, laneIndex = 1, isolation = {}, remote = false, configStore = null, confirmed = false, hookTrust = null, platform = process.platform,
} = {}) {
  if (remote) return { skipped: true, reason: 'remote_machine', laneEnv: null }
  if (!repoCwd || !worktreeCwd || !fs.existsSync(repoCwd) || !fs.existsSync(worktreeCwd)) return { skipped: true, reason: 'missing_path', laneEnv: null }
  const repoReal = fs.realpathSync(repoCwd), wtReal = fs.realpathSync(worktreeCwd), sameDir = repoReal === wtReal
  const out = { skipped: false, copied: [], skippedFiles: [], cow: [], laneEnv: null, hooks: [], hookNotice: null }
  if (!sameDir && isolation.syncWorktreeInclude !== false) {
    const syncRes = await syncWorktreeInclude(repoReal, wtReal, { apfsCow: isolation.apfsCow, platform })
    out.copied = syncRes.copied; out.skippedFiles = syncRes.skipped; out.cow = syncRes.cow
  }
  if (!sameDir && isolation.portIsolation !== false) {
    out.laneEnv = buildLaneEnv(repoReal, laneIndex, isolation.portBase ?? 3100)
    await writeLaneEnvFile(wtReal, out.laneEnv)
  }
  const trust = hookTrust || resolveHookTrust(repoReal, { isolation, confirmed, configStore })
  out.hookNotice = trust.hookNotice
  if (!sameDir && trust.canRun && trust.info?.setupArgv?.length) {
    out.hooks = await runTrustedHooks(trust.info.setupArgv, { cwd: wtReal, env: out.laneEnv || {}, timeoutMs: SETUP_TIMEOUT_MS })
  }
  return out
}
