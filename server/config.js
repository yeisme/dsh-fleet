/**
 * Atomic JSON storage for dsh-fleet v0.2 under `<DSH_HOME>/fleet-v2`.
 * Fail-closed on corruption: backs up corrupt JSON before surfacing an error so user data is never silently wiped.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function resolveDshHome(env = process.env) {
  const explicit = typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME.trim() : null
  return explicit ? path.resolve(explicit) : path.join(os.homedir(), '.dsh')
}

export function fleetDataDir(env = process.env) {
  return path.join(resolveDshHome(env), 'fleet-v2')
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 })
  return dirPath
}

export function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath))
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  const text = `${JSON.stringify(data, null, 2)}\n`
  const fd = fs.openSync(tmp, 'w', 0o600)
  try {
    fs.writeSync(fd, text, 0, 'utf8')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, filePath)
}

export function readJsonFailClosed(filePath, fallback) {
  if (!fs.existsSync(filePath)) return { ok: true, data: fallback, existed: false }
  const raw = fs.readFileSync(filePath, 'utf8')
  if (!raw.trim()) return { ok: true, data: fallback, existed: true }
  try {
    return { ok: true, data: JSON.parse(raw), existed: true }
  } catch (error) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backup = `${filePath}.corrupt.${stamp}`
    try { fs.copyFileSync(filePath, backup) } catch {}
    return {
      ok: false,
      error: new Error(`corrupt JSON at ${filePath} (backed up to ${backup}): ${error?.message ?? error}`),
      backupPath: backup,
    }
  }
}

export const DEFAULT_CONFIG = Object.freeze({
  version: 2,
  writePolicy: 'dsh-only', // 'read-only' | 'dsh-only' | 'all'
  experimentalInPlaceSwitch: true,
  customAcp: [],           // [{ id, label, command, args, env? }]
  sshHosts: [],            // [{ id, label, host, user?, port?, herdrBin?, enabled }]
  trustedRepoHooks: {},    // { [repoRealPath]: sha256Hex }
})

export function sanitizeConfig(input) {
  const src = input && typeof input === 'object' ? input : {}
  const policy = src.writePolicy === 'read-only' || src.writePolicy === 'all' ? src.writePolicy : 'dsh-only'
  const experimentalInPlaceSwitch = src.experimentalInPlaceSwitch !== false
  const customAcp = Array.isArray(src.customAcp)
    ? src.customAcp
        .filter((x) => x && typeof x.id === 'string' && typeof x.command === 'string' && x.id.trim() && x.command.trim())
        .map((x) => ({
          id: x.id.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 48),
          label: String(x.label || x.id).trim().slice(0, 64),
          command: x.command.trim(),
          args: Array.isArray(x.args) ? x.args.map((a) => String(a)) : [],
          ...(x.env && typeof x.env === 'object' ? { env: Object.fromEntries(Object.entries(x.env).map(([k, v]) => [String(k), String(v)])) } : {}),
        }))
    : []
  const sshHosts = Array.isArray(src.sshHosts)
    ? src.sshHosts
        .filter((x) => x && typeof x.host === 'string' && x.host.trim())
        .map((x) => ({
          id: String(x.id || x.host).trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '-').slice(0, 48),
          label: String(x.label || x.host).trim().slice(0, 64),
          host: x.host.trim(),
          ...(typeof x.user === 'string' && x.user.trim() ? { user: x.user.trim() } : {}),
          ...(Number.isInteger(Number(x.port)) && Number(x.port) > 0 && Number(x.port) <= 65535 ? { port: Number(x.port) } : {}),
          ...(typeof x.herdrBin === 'string' && x.herdrBin.trim() ? { herdrBin: x.herdrBin.trim() } : {}),
          enabled: x.enabled !== false,
        }))
    : []
  const trustedRepoHooks = {}
  if (src.trustedRepoHooks && typeof src.trustedRepoHooks === 'object' && !Array.isArray(src.trustedRepoHooks)) {
    let n = 0
    for (const [k, v] of Object.entries(src.trustedRepoHooks)) {
      if (n >= 200) break
      const key = String(k || '').trim()
      const hash = typeof v === 'string' ? v.trim().toLowerCase() : ''
      if (key && !key.includes('\0') && /^[0-9a-f]{64}$/.test(hash)) { trustedRepoHooks[key] = hash; n += 1 }
    }
  }
  return { version: 2, writePolicy: policy, experimentalInPlaceSwitch, customAcp, sshHosts, trustedRepoHooks }
}

export function createConfigStore(dataDir = fleetDataDir()) {
  const filePath = path.join(dataDir, 'config.json')
  let cache = null

  function load() {
    if (cache) return cache
    const res = readJsonFailClosed(filePath, DEFAULT_CONFIG)
    if (!res.ok) throw res.error
    cache = sanitizeConfig(res.data)
    return cache
  }

  function save(next) {
    const clean = sanitizeConfig(next)
    writeJsonAtomic(filePath, clean)
    cache = clean
    return clean
  }

  function update(patch) {
    const cur = load()
    return save({ ...cur, ...(patch && typeof patch === 'object' ? patch : {}) })
  }

  return { filePath, load, save, update }
}

export function createBindingStore(dataDir = fleetDataDir()) {
  const filePath = path.join(dataDir, 'bindings.json')

  function loadAll() {
    const res = readJsonFailClosed(filePath, { version: 2, bindings: {} })
    if (!res.ok) throw res.error
    const raw = res.data?.bindings && typeof res.data.bindings === 'object' ? res.data.bindings : {}
    const out = new Map()
    for (const [id, entry] of Object.entries(raw)) {
      if (id.startsWith('fleet-acp-') && entry && typeof entry === 'object') {
        out.set(id, { ...entry, sessionId: id })
      }
    }
    return out
  }

  function saveAll(map) {
    const obj = {}
    for (const [id, entry] of map.entries()) {
      if (!id.startsWith('fleet-acp-')) continue
      obj[id] = entry
    }
    writeJsonAtomic(filePath, { version: 2, updatedAt: Date.now(), bindings: obj })
  }

  return { filePath, loadAll, saveAll }
}
