/**
 * Persistent ACP Adapter Capability Cache (`<DSH_HOME>/fleet/acp-capabilities.json`).
 *
 * Cache key: `${realpath}|${mtimeMs}|${JSON.stringify(argv)}`
 * Default TTL: 24 hours.
 * Writes atomically (`tmp` + `fsync` + `rename`) so concurrent readers never observe partial JSON.
 */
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
import { fleetDataPath } from '../core/fleet-paths.js'

export const CAPABILITY_CACHE_VERSION = 1
export const DEFAULT_CAPABILITY_TTL_MS = 24 * 60 * 60 * 1000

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
