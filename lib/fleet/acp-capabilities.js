/**
 * Persistent ACP Adapter Capability Cache (`<DSH_HOME>/fleet/acp-capabilities.json`).
 *
 * Cache key: `${realpath}|${mtimeMs}|${JSON.stringify(argv)}`
 * Default TTL: 24 hours.
 * Writes atomically (`tmp` + `fsync` + `rename`) so concurrent readers never observe partial JSON.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fleetDataPath } from '../core/fleet-paths.js'
import { getAcpCatalog, resolveAcpBinary, resolvePresetById } from './acp-discovery.js'

export const CAPABILITY_CACHE_VERSION = 1
export const DEFAULT_CAPABILITY_TTL_MS = 24 * 60 * 60 * 1000
export const DEFAULT_PROBE_TIMEOUT_MS = 8_000

let tempSeq = 0

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function clone(value) {
  return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value
}

export function defaultCapabilitiesPath(opts = {}) {
  return fleetDataPath('acp-capabilities.json', opts)
}

function resolveCachePath(opts = {}) {
  if (typeof opts.filePath === 'string' && opts.filePath.trim() !== '') {
    return path.resolve(opts.filePath.trim())
  }
  return defaultCapabilitiesPath({ env: opts.env, home: opts.home })
}

function normalizeArgv(argv) {
  return Array.isArray(argv) ? argv.map((arg) => String(arg)) : []
}

export function buildCapabilityCacheKey(spec = {}, fsOps = {}) {
  if (typeof spec === 'string' && spec.trim() !== '') return spec.trim()
  if (!isPlainObject(spec)) {
    throw new TypeError('Capability cache key requires a non-empty string or descriptor object.')
  }
  const realpathFn = typeof fsOps.realpathSync === 'function' ? fsOps.realpathSync : realpathSync
  const statFn = typeof fsOps.statSync === 'function' ? fsOps.statSync : statSync

  let resolvedPath = typeof spec.realpath === 'string' && spec.realpath.trim() !== '' ? spec.realpath.trim() : ''
  let resolvedMtime = Number.isFinite(spec.mtimeMs) ? spec.mtimeMs : null

  if ((!resolvedPath || resolvedMtime === null) && typeof spec.binPath === 'string' && spec.binPath.trim() !== '') {
    const rawBin = spec.binPath.trim()
    if (!resolvedPath) {
      try {
        resolvedPath = realpathFn(rawBin)
      } catch {
        resolvedPath = path.resolve(rawBin)
      }
    }
    if (resolvedMtime === null) {
      try {
        const info = statFn(resolvedPath)
        resolvedMtime = Number.isFinite(info?.mtimeMs) ? info.mtimeMs : 0
      } catch {
        resolvedMtime = 0
      }
    }
  }

  if (!resolvedPath) {
    throw new TypeError('Capability cache key requires `realpath` or `binPath`.')
  }
  const mtime = Number.isFinite(resolvedMtime) ? resolvedMtime : 0
  const argv = normalizeArgv(spec.argv)
  return `${resolvedPath}|${mtime}|${JSON.stringify(argv)}`
}

function atomicWriteJsonSync(filePath, data) {
  const payload = JSON.stringify(data, null, 2) + '\n'
  const tempPath = `${filePath}.tmp-${process.pid}-${(tempSeq += 1)}`
  let fd = null
  try {
    mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
    fd = openSync(tempPath, 'wx', 0o600)
    writeSync(fd, payload)
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    renameSync(tempPath, filePath)
  } catch (error) {
    if (fd !== null) {
      try { closeSync(fd) } catch { /* ignore */ }
    }
    try { rmSync(tempPath, { force: true }) } catch { /* ignore */ }
    throw error
  }
}

export function loadCapabilityCache(opts = {}) {
  const filePath = resolveCachePath(opts)
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (isPlainObject(parsed) && isPlainObject(parsed.entries)) {
      return {
        version: Number.isInteger(parsed.version) ? parsed.version : CAPABILITY_CACHE_VERSION,
        entries: clone(parsed.entries),
      }
    }
  } catch {
    // Missing or unreadable cache file starts empty.
  }
  return { version: CAPABILITY_CACHE_VERSION, entries: {} }
}

export function getCachedCapabilities(keyOrSpec, opts = {}) {
  const key = buildCapabilityCacheKey(keyOrSpec, opts)
  const ttlMs = Number.isFinite(opts.ttlMs) && opts.ttlMs > 0 ? opts.ttlMs : DEFAULT_CAPABILITY_TTL_MS
  const now = typeof opts.now === 'function' ? opts.now() : Date.now()
  const cache = loadCapabilityCache(opts)
  const entry = cache.entries[key]
  if (!isPlainObject(entry)) return null
  const cachedAt = Number(entry.cachedAt ?? 0)
  if (!Number.isFinite(cachedAt) || now - cachedAt > ttlMs) return null
  return clone(entry)
}

export function setCachedCapabilities(keyOrSpec, capabilities, opts = {}) {
  const key = buildCapabilityCacheKey(keyOrSpec, opts)
  const filePath = resolveCachePath(opts)
  const now = typeof opts.now === 'function' ? opts.now() : Date.now()
  const cache = loadCapabilityCache({ ...opts, filePath })
  const entry = {
    key,
    capabilities: clone(isPlainObject(capabilities) ? capabilities : {}),
    ...(opts.agentInfo && isPlainObject(opts.agentInfo) ? { agentInfo: clone(opts.agentInfo) } : {}),
    ...(opts.meta && isPlainObject(opts.meta) ? { meta: clone(opts.meta) } : {}),
    cachedAt: Number.isFinite(now) ? now : Date.now(),
  }
  cache.version = CAPABILITY_CACHE_VERSION
  cache.entries[key] = entry
  atomicWriteJsonSync(filePath, cache)
  return clone(entry)
}

export function invalidateCachedCapabilities(keyOrSpec = null, opts = {}) {
  const filePath = resolveCachePath(opts)
  const cache = loadCapabilityCache({ ...opts, filePath })
  if (keyOrSpec === null || keyOrSpec === undefined) {
    const hadEntries = Object.keys(cache.entries).length > 0
    if (hadEntries) {
      atomicWriteJsonSync(filePath, { version: CAPABILITY_CACHE_VERSION, entries: {} })
    }
    return hadEntries
  }
  const key = buildCapabilityCacheKey(keyOrSpec, opts)
  if (!Object.prototype.hasOwnProperty.call(cache.entries, key)) return false
  delete cache.entries[key]
  atomicWriteJsonSync(filePath, cache)
  return true
}

export function normalizeAgentCapabilities(rawCaps = {}) {
  const caps = isPlainObject(rawCaps) ? rawCaps : {}
  const sessionCaps = isPlainObject(caps.sessionCapabilities) ? caps.sessionCapabilities : {}
  const hasResume = Boolean(sessionCaps.resume) || Boolean(caps.resumeSession)
  const hasList = Boolean(sessionCaps.list) || Boolean(caps.listSessions)
  const hasLoad = caps.loadSession === true
  const resumeStrategy = hasResume
    ? 'acp-resume'
    : (hasLoad ? 'acp-load' : 'summary')
  return {
    loadSession: hasLoad,
    list: hasList,
    resume: hasResume,
    sessionCapabilities: clone(sessionCaps),
    resumeStrategy,
    raw: clone(caps),
  }
}

export function resolvePresetCommandSpec(presetOrSpec, opts = {}) {
  if (isPlainObject(presetOrSpec) && (typeof presetOrSpec.command === 'string' || Array.isArray(presetOrSpec.argv))) {
    const argv = Array.isArray(presetOrSpec.argv) ? presetOrSpec.argv.map(String).filter(Boolean) : []
    const rawCommand = typeof presetOrSpec.command === 'string' && presetOrSpec.command.trim() !== ''
      ? presetOrSpec.command.trim()
      : (argv[0] ?? '')
    const args = Array.isArray(presetOrSpec.args)
      ? presetOrSpec.args.map(String)
      : (argv.length > 1 ? argv.slice(1) : [])
    const resolvedBin = rawCommand && !rawCommand.includes('/') && !rawCommand.includes('\\')
      ? (resolveAcpBinary(rawCommand, { path: opts.path }) ?? rawCommand)
      : rawCommand
    return {
      presetId: typeof presetOrSpec.presetId === 'string' ? presetOrSpec.presetId : (typeof presetOrSpec.id === 'string' ? presetOrSpec.id : null),
      command: resolvedBin,
      args,
      env: isPlainObject(presetOrSpec.env) ? presetOrSpec.env : undefined,
      cwd: typeof presetOrSpec.cwd === 'string' && presetOrSpec.cwd.trim() !== '' ? presetOrSpec.cwd.trim() : undefined,
    }
  }

  const presetId = typeof presetOrSpec === 'string'
    ? presetOrSpec.trim()
    : (typeof presetOrSpec?.presetId === 'string' ? presetOrSpec.presetId.trim() : '')
  if (!presetId) return null

  const customResolver = typeof opts.resolvePreset === 'function' ? opts.resolvePreset : null
  let source = customResolver ? customResolver(presetId) : null
  if (!source) {
    const catalog = getAcpCatalog({ profilesPath: opts.profilesPath, path: opts.path, cacheHub: opts.cacheHub })
    const canonical = resolvePresetById(presetId)?.id ?? presetId
    source = catalog.presets.find((entry) => entry.id === canonical || entry.id === presetId) ?? null
  }
  if (!source) return null

  const sourceArgv = source.launchMode === 'npx' && Array.isArray(source.npxArgv) && source.npxArgv.length > 0
    ? source.npxArgv.map(String).filter(Boolean)
    : (Array.isArray(source.argv) ? source.argv.map(String).filter(Boolean) : [])
  let command = (typeof source.resolvedPath === 'string' && source.resolvedPath.trim() !== '' ? source.resolvedPath.trim() : '')
    || (typeof source.command === 'string' && source.command.trim() !== '' ? source.command.trim() : '')
    || (sourceArgv[0] ?? '')
  const args = Array.isArray(source.args)
    ? source.args.map(String)
    : (sourceArgv.length > 1 ? sourceArgv.slice(1) : [])
  if (command && !command.includes('/') && !command.includes('\\')) {
    command = resolveAcpBinary(command, { path: opts.path }) ?? command
  }
  return {
    presetId: source.id ?? presetId,
    command,
    args,
    env: isPlainObject(source.env) ? source.env : undefined,
    cwd: typeof source.cwd === 'string' && source.cwd.trim() !== '' ? source.cwd.trim() : undefined,
  }
}

function classifyProbeError(error, stderr = '') {
  const code = String(error?.code ?? error?.detail?.code ?? '')
  const msg = `${String(error?.message ?? '')} ${stderr}`.trim()
  if (code === 'ENOENT' || code === 'EACCES') {
    return { reason: 'cli-not-found', message: `ACP CLI unavailable (${code}).`, code }
  }
  if (code === '-32000' || /auth|unauthorized|login|credential|api[_ -]?key/i.test(msg)) {
    return { reason: 'auth-required', message: msg || 'ACP agent requires authentication.', code: code || '-32000' }
  }
  if (code === 'ETIMEDOUT' || /timeout|timed out/i.test(msg)) {
    return { reason: 'timeout', message: msg || 'ACP capability probe timed out.', code: code || 'ETIMEDOUT' }
  }
  return { reason: 'probe-failed', message: msg || 'ACP capability probe failed.', code: code || 'PROBE_FAILED' }
}

/**
 * Spawn an ACP adapter once, execute JSON-RPC `initialize`, close the process,
 * and persist capabilities into `acp-capabilities.json` (`realpath + mtime + argv`, 24h TTL).
 */
export async function probePresetCapabilities(presetOrSpec, opts = {}) {
  const spec = resolvePresetCommandSpec(presetOrSpec, opts)
  if (!spec || !spec.command) {
    return {
      ok: false,
      presetId: typeof presetOrSpec === 'string' ? presetOrSpec : (presetOrSpec?.presetId ?? null),
      reason: 'preset-not-found',
      message: 'ACP preset or command could not be resolved.',
    }
  }

  const keySpec = { binPath: spec.command, argv: spec.args }
  const cacheKey = buildCapabilityCacheKey(keySpec, opts)
  if (opts.force !== true) {
    const cached = getCachedCapabilities(keySpec, opts)
    if (cached) {
      return {
        ok: true,
        cached: true,
        presetId: spec.presetId,
        key: cacheKey,
        capabilities: normalizeAgentCapabilities(cached.capabilities?.raw ?? cached.capabilities),
        agentInfo: cached.agentInfo ?? null,
        authMethods: Array.isArray(cached.meta?.authMethods) ? cached.meta.authMethods : [],
        cachedAt: cached.cachedAt,
      }
    }
  }

  const spawnFn = typeof opts.spawnFn === 'function' ? opts.spawnFn : nodeSpawn
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_PROBE_TIMEOUT_MS
  const cwd = spec.cwd ?? opts.cwd ?? process.cwd()
  const env = spec.env || opts.env ? { ...process.env, ...(spec.env ?? {}), ...(opts.env ?? {}) } : process.env

  const runProbe = () => new Promise((resolve) => {
    let child
    try {
      child = spawnFn(spec.command, spec.args, {
        cwd,
        env,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      const classified = classifyProbeError(error)
      resolve({ ok: false, presetId: spec.presetId, key: cacheKey, ...classified })
      return
    }

    let settled = false
    let stderrTail = ''
    let rl = null
    let timer = null

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      if (rl) {
        try { rl.close() } catch { /* ignore */ }
        rl = null
      }
      try { child.stdin?.end?.() } catch { /* ignore */ }
      try {
        if (child.exitCode === null && !child.killed) {
          child.kill('SIGTERM')
          const killTimer = setTimeout(() => {
            try { if (child.exitCode === null) child.kill('SIGKILL') } catch { /* ignore */ }
          }, 300)
          killTimer.unref?.()
        }
      } catch { /* ignore */ }
    }

    const finish = (result) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }

    timer = setTimeout(() => {
      finish({
        ok: false,
        presetId: spec.presetId,
        key: cacheKey,
        reason: 'timeout',
        code: 'ETIMEDOUT',
        message: `ACP capability probe timed out after ${timeoutMs}ms.`,
      })
    }, timeoutMs)
    timer.unref?.()

    child.stderr?.on?.('data', (chunk) => {
      stderrTail = (stderrTail + String(chunk ?? '')).slice(-2048)
    })

    child.on('error', (error) => {
      const classified = classifyProbeError(error, stderrTail)
      finish({ ok: false, presetId: spec.presetId, key: cacheKey, ...classified })
    })

    child.on('exit', (code, signal) => {
      if (settled) return
      const classified = classifyProbeError(
        new Error(`ACP process exited before initialize response (code=${code}, signal=${signal})`),
        stderrTail,
      )
      finish({ ok: false, presetId: spec.presetId, key: cacheKey, ...classified })
    })

    if (child.stdout) {
      rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
      rl.on('line', (line) => {
        if (settled) return
        const trimmed = line.trim()
        if (!trimmed) return
        let msg
        try { msg = JSON.parse(trimmed) } catch { return }
        if (msg?.id !== 1) return
        if (msg.error !== undefined) {
          const errCode = msg.error?.code ?? 'RPC_ERROR'
          const errMsg = typeof msg.error === 'string' ? msg.error : String(msg.error?.message ?? 'initialize failed')
          const classified = classifyProbeError({ code: String(errCode), message: errMsg }, stderrTail)
          finish({ ok: false, presetId: spec.presetId, key: cacheKey, ...classified })
          return
        }
        const result = isPlainObject(msg.result) ? msg.result : {}
        const normalized = normalizeAgentCapabilities(result.agentCapabilities)
        const agentInfo = isPlainObject(result.agentInfo) ? result.agentInfo : null
        const authMethods = Array.isArray(result.authMethods) ? result.authMethods : []
        const saved = setCachedCapabilities(keySpec, normalized, {
          ...opts,
          agentInfo,
          meta: { presetId: spec.presetId, authMethods },
        })
        finish({
          ok: true,
          cached: false,
          presetId: spec.presetId,
          key: cacheKey,
          capabilities: normalized,
          agentInfo,
          authMethods,
          cachedAt: saved.cachedAt,
        })
      })
    }

    try {
      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: {
            name: 'dsh-fleet',
            version: '1.0.0',
          },
        },
      }) + '\n')
    } catch (error) {
      const classified = classifyProbeError(error, stderrTail)
      finish({ ok: false, presetId: spec.presetId, key: cacheKey, ...classified })
    }
  })

  if (opts.scheduler && typeof opts.scheduler.schedule === 'function') {
    return await opts.scheduler.schedule('probe', () => runProbe(), {
      priority: 1,
      mutexKey: `acp-probe:${spec.presetId ?? spec.command}`,
      timeoutMs: timeoutMs + 2000,
    })
  }
  return await runProbe()
}
