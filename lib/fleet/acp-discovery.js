import { accessSync, chmodSync, constants, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fleetDataPath, resolveDshHome } from '../core/fleet-paths.js'
import { CacheHub, makeCacheKey } from '../core/cache-hub.js'

export const ACP_CATALOG_TTL_MS = 30_000
export const ACP_CATALOG_SWR_MS = 30_000

const BUILTIN_PRESETS = Object.freeze([
  // --- Core Builtins ---
  Object.freeze({
    id: 'claude-acp',
    aliases: Object.freeze(['claude-code-acp', 'claude-agent-acp', 'claude']),
    name: 'Claude Code (ACP)',
    argv: Object.freeze(['claude-agent-acp']),
    binary: 'claude-agent-acp',
    binaries: Object.freeze(['claude-agent-acp', 'claude-code-acp']),
    npxPackage: '@agentclientprotocol/claude-agent-acp',
    companionBinary: 'claude',
    installHint: 'npm install -g @agentclientprotocol/claude-agent-acp',
    envHints: Object.freeze(['ANTHROPIC_API_KEY']),
    kind: 'claude',
    source: 'builtin',
  }),
  Object.freeze({
    id: 'codex-acp',
    aliases: Object.freeze(['codex']),
    name: 'Codex (ACP)',
    argv: Object.freeze(['codex-acp']),
    binary: 'codex-acp',
    binaries: Object.freeze(['codex-acp']),
    npxPackage: '@agentclientprotocol/codex-acp',
    companionBinary: 'codex',
    installHint: 'npm install -g @agentclientprotocol/codex-acp',
    envHints: Object.freeze(['CODEX_API_KEY', 'OPENAI_API_KEY']),
    kind: 'codex',
    source: 'builtin',
  }),
  Object.freeze({
    id: 'opencode-acp',
    aliases: Object.freeze(['opencode']),
    name: 'OpenCode (ACP)',
    argv: Object.freeze(['opencode', 'acp']),
    binary: 'opencode',
    binaries: Object.freeze(['opencode']),
    installHint: 'brew install anomalyco/tap/opencode',
    envHints: Object.freeze([]),
    kind: 'opencode',
    source: 'builtin',
  }),
  Object.freeze({
    id: 'dsh-acp',
    aliases: Object.freeze(['dsh']),
    name: 'DSH (ACP)',
    argv: Object.freeze(['dsh', 'acp']),
    binary: 'dsh',
    binaries: Object.freeze(['dsh']),
    installHint: '',
    envHints: Object.freeze([]),
    kind: 'dsh',
    source: 'builtin',
  }),
  // --- Ecosystem Templates ---
  Object.freeze({
    id: 'cursor-acp',
    aliases: Object.freeze(['cursor', 'cursor-agent']),
    name: 'Cursor Agent (ACP)',
    argv: Object.freeze(['cursor-agent', 'acp']),
    binary: 'cursor-agent',
    binaries: Object.freeze(['cursor-agent']),
    installHint: 'curl https://cursor.com/install -fsS | bash',
    envHints: Object.freeze(['CURSOR_API_KEY']),
    kind: 'cursor',
    source: 'template',
  }),
  Object.freeze({
    id: 'pi-acp',
    aliases: Object.freeze(['pi']),
    name: 'Pi (ACP)',
    argv: Object.freeze(['pi-acp']),
    binary: 'pi-acp',
    binaries: Object.freeze(['pi-acp']),
    npxPackage: 'pi-acp',
    installHint: 'npm install -g pi-acp',
    envHints: Object.freeze([]),
    kind: 'pi',
    source: 'template',
  }),
  Object.freeze({
    id: 'goose-acp',
    aliases: Object.freeze(['goose']),
    name: 'Goose (ACP)',
    argv: Object.freeze(['goose', 'acp']),
    binary: 'goose',
    binaries: Object.freeze(['goose']),
    installHint: 'brew install block-goose-cli',
    envHints: Object.freeze([]),
    kind: 'goose',
    source: 'template',
  }),
  Object.freeze({
    id: 'qwen-acp',
    aliases: Object.freeze(['qwen', 'qwen-code']),
    name: 'Qwen Code (ACP)',
    argv: Object.freeze(['qwen', '--acp']),
    binary: 'qwen',
    binaries: Object.freeze(['qwen']),
    installHint: 'npm install -g @qwen-code/qwen-code',
    envHints: Object.freeze(['DASHSCOPE_API_KEY', 'OPENAI_API_KEY']),
    kind: 'qwen',
    source: 'template',
  }),
  Object.freeze({
    id: 'kimi-acp',
    aliases: Object.freeze(['kimi']),
    name: 'Kimi CLI (ACP)',
    argv: Object.freeze(['kimi', 'acp']),
    binary: 'kimi',
    binaries: Object.freeze(['kimi']),
    installHint: 'uv tool install kimi-cli',
    envHints: Object.freeze(['MOONSHOT_API_KEY']),
    kind: 'kimi',
    source: 'template',
  }),
  Object.freeze({
    id: 'copilot-acp',
    aliases: Object.freeze(['copilot', 'github-copilot']),
    name: 'GitHub Copilot (ACP)',
    argv: Object.freeze(['copilot', '--acp', '--stdio']),
    binary: 'copilot',
    binaries: Object.freeze(['copilot']),
    installHint: 'npm install -g @github/copilot',
    envHints: Object.freeze(['GITHUB_TOKEN']),
    kind: 'copilot',
    source: 'template',
  }),
])

const BUILTIN_PRESET_BY_ID = new Map()
const BUILTIN_PRESET_ALIAS_MAP = new Map()
for (const entry of BUILTIN_PRESETS) {
  BUILTIN_PRESET_BY_ID.set(entry.id, entry)
  BUILTIN_PRESET_ALIAS_MAP.set(entry.id.toLowerCase(), entry)
  for (const alias of entry.aliases ?? []) {
    BUILTIN_PRESET_ALIAS_MAP.set(String(alias).toLowerCase(), entry)
  }
}

export function resolvePresetById(idOrAlias) {
  const clean = typeof idOrAlias === 'string' ? idOrAlias.trim().toLowerCase() : ''
  if (!clean) return null
  return BUILTIN_PRESET_ALIAS_MAP.get(clean) ?? null
}

const BUILTIN_PRESET_IDS = new Set(BUILTIN_PRESETS.map((entry) => entry.id))

const defaultCatalogCache = new CacheHub({
  maxEntries: 32,
  defaultTtlMs: ACP_CATALOG_TTL_MS,
  defaultSwrMs: ACP_CATALOG_SWR_MS,
})

const catalogMetricsByHub = new WeakMap()

function getHubMetrics(hub) {
  let rec = catalogMetricsByHub.get(hub)
  if (!rec) {
    rec = { hits: 0, staleHits: 0, misses: 0, invalidations: 0, lastLoadedAt: null }
    catalogMetricsByHub.set(hub, rec)
  }
  return rec
}

const nonEmpty = (value) => typeof value === 'string' && value.trim() !== '' ? value.trim() : null
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const defaultProfilesPath = () => fleetDataPath('acp-agents.json')

function safeId(value) {
  const id = nonEmpty(value)
  if (!id) return null
  for (const char of id) {
    const code = char.charCodeAt(0)
    const allowed = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || '-_.:'.includes(char)
    if (!allowed) return null
  }
  return id
}

function normalizeEnv(env) {
  if (!object(env)) return {}
  return Object.fromEntries(Object.entries(env)
    .filter(([key, value]) => nonEmpty(key) && (typeof value === 'string' || typeof value === 'number') && String(value) !== '')
    .map(([key, value]) => [key.trim(), String(value)]))
}

function normalizePresetEnvMap(raw) {
  if (!object(raw)) return {}
  const out = {}
  for (const [presetId, env] of Object.entries(raw)) {
    const id = safeId(presetId)
    if (!id) continue
    const normalized = normalizeEnv(env)
    if (Object.keys(normalized).length > 0) {
      out[id] = normalized
    }
  }
  return out
}

function publicProfile(profile) {
  const env = normalizeEnv(profile.env)
  const result = { ...profile, hasEnv: Object.keys(env).length > 0, envKeys: Object.keys(env) }
  delete result.env
  return result
}

function publicPresetEnv(presetId, env) {
  const normalized = normalizeEnv(env)
  const envKeys = Object.keys(normalized)
  return {
    presetId,
    configured: envKeys.length > 0,
    hasEnv: envKeys.length > 0,
    envKeys,
  }
}

function normalizeProfile(profile) {
  if (!object(profile)) return null
  const argv = Array.isArray(profile.argv) ? profile.argv.filter((value) => typeof value === 'string' && value.trim() !== '').map((value) => value.trim()) : []
  const id = safeId(profile.id) ?? safeId(argv[0])
  if (!id || argv.length === 0) return null
  return {
    id,
    name: nonEmpty(profile.name) ?? id,
    argv,
    binary: nonEmpty(profile.binary) ?? argv[0],
    kind: nonEmpty(profile.kind) ?? 'custom',
    source: 'custom',
    ...(nonEmpty(profile.cwd) ? { cwd: nonEmpty(profile.cwd) } : {}),
    env: normalizeEnv(profile.env),
  }
}

function readAgentsStore(profilesPath) {
  try {
    if (!existsSync(profilesPath)) return { profiles: [], presetEnv: {} }
    const parsed = JSON.parse(readFileSync(profilesPath, 'utf8'))
    if (Array.isArray(parsed)) {
      return {
        profiles: parsed.map(normalizeProfile).filter(Boolean),
        presetEnv: {},
      }
    }
    if (object(parsed)) {
      const list = Array.isArray(parsed.profiles) ? parsed.profiles.map(normalizeProfile).filter(Boolean) : []
      const presetEnv = normalizePresetEnvMap(parsed.presetEnv)
      return { profiles: list, presetEnv }
    }
    return { profiles: [], presetEnv: {} }
  } catch {
    return { profiles: [], presetEnv: {} }
  }
}

function writeAgentsStore(profilesPath, store) {
  const target = resolve(profilesPath)
  const profiles = Array.isArray(store?.profiles) ? store.profiles : []
  const presetEnv = normalizePresetEnvMap(store?.presetEnv)
  const payload = Object.keys(presetEnv).length > 0
    ? { profiles, presetEnv }
    : profiles
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 })
  try {
    chmodSync(target, 0o600)
  } catch { /* best-effort on non-POSIX filesystems */ }
}

export function invalidateAcpCatalogCache({ cacheHub = null } = {}) {
  let removed = 0
  removed += defaultCatalogCache.invalidate({ ns: 'acp:catalog' })
  getHubMetrics(defaultCatalogCache).invalidations += 1
  if (cacheHub && cacheHub !== defaultCatalogCache && typeof cacheHub.invalidate === 'function') {
    removed += cacheHub.invalidate({ ns: 'acp:catalog' })
    getHubMetrics(cacheHub).invalidations += 1
  }
  return removed
}

export function getAcpCatalogCacheStats({ cacheHub = null } = {}) {
  const hub = cacheHub && typeof cacheHub.peek === 'function' ? cacheHub : defaultCatalogCache
  const metrics = getHubMetrics(hub)
  const hubStats = typeof hub.stats === 'function' ? hub.stats() : null
  const nsStats = hubStats?.byNs?.['acp:catalog'] ?? null
  return {
    size: nsStats?.size ?? 0,
    hits: metrics.hits,
    staleHits: metrics.staleHits,
    misses: metrics.misses,
    invalidations: metrics.invalidations,
    lastLoadedAt: metrics.lastLoadedAt,
    ttlMs: ACP_CATALOG_TTL_MS,
    swrMs: ACP_CATALOG_SWR_MS,
  }
}

export function loadAcpProfiles({ profilesPath = defaultProfilesPath(), includeSecrets = false } = {}) {
  const { profiles } = readAgentsStore(resolve(profilesPath))
  return profiles.map((profile) => includeSecrets ? { ...profile, env: { ...profile.env } } : publicProfile(profile))
}

export function saveAcpProfile(profile, { profilesPath = defaultProfilesPath(), cacheHub = null } = {}) {
  const normalized = normalizeProfile(profile)
  if (!normalized) throw new TypeError('ACP profile requires a valid id and argv.')
  const target = resolve(profilesPath)
  const store = readAgentsStore(target)
  const profiles = store.profiles.filter((entry) => entry.id !== normalized.id)
  profiles.push(normalized)
  writeAgentsStore(target, { profiles, presetEnv: store.presetEnv })
  invalidateAcpCatalogCache({ cacheHub })
  return publicProfile(normalized)
}

export function deleteAcpProfile(id, { profilesPath = defaultProfilesPath(), cacheHub = null } = {}) {
  const target = resolve(profilesPath)
  const store = readAgentsStore(target)
  const kept = store.profiles.filter((entry) => entry.id !== id)
  if (kept.length !== store.profiles.length) {
    writeAgentsStore(target, { profiles: kept, presetEnv: store.presetEnv })
    invalidateAcpCatalogCache({ cacheHub })
  }
  return { ok: true, deleted: kept.length !== store.profiles.length, id }
}

function canonicalPresetId(presetId) {
  const matched = resolvePresetById(presetId)
  if (matched) return matched.id
  return safeId(presetId)
}

function readEffectivePresetEnv(presetEnvMap, presetId) {
  const matched = resolvePresetById(presetId)
  if (matched) {
    if (presetEnvMap[matched.id]) return presetEnvMap[matched.id]
    for (const alias of matched.aliases ?? []) {
      if (presetEnvMap[alias]) return presetEnvMap[alias]
    }
    return {}
  }
  const id = safeId(presetId)
  return id ? (presetEnvMap[id] ?? {}) : {}
}

export function loadPresetEnv(presetId, { profilesPath = defaultProfilesPath(), includeSecrets = false } = {}) {
  const id = canonicalPresetId(presetId)
  if (!id) return includeSecrets ? {} : publicPresetEnv(String(presetId ?? ''), {})
  const { presetEnv } = readAgentsStore(resolve(profilesPath))
  const raw = readEffectivePresetEnv(presetEnv, presetId)
  return includeSecrets ? { ...raw } : publicPresetEnv(id, raw)
}

export function loadAllPresetEnvs({ profilesPath = defaultProfilesPath(), includeSecrets = false } = {}) {
  const { presetEnv } = readAgentsStore(resolve(profilesPath))
  const out = {}
  for (const [id, env] of Object.entries(presetEnv)) {
    out[id] = includeSecrets ? { ...env } : publicPresetEnv(id, env)
  }
  return out
}

export function savePresetEnv(presetId, env, { profilesPath = defaultProfilesPath(), merge = false, cacheHub = null } = {}) {
  const id = canonicalPresetId(presetId)
  if (!id || !BUILTIN_PRESET_IDS.has(id)) {
    throw new TypeError(`Unknown ACP preset id: ${String(presetId ?? '')}`)
  }
  if (!object(env)) {
    throw new TypeError('ACP preset env overrides must be a plain object.')
  }
  const target = resolve(profilesPath)
  const store = readAgentsStore(target)
  const existing = readEffectivePresetEnv(store.presetEnv, id)
  let nextEnv
  if (merge) {
    nextEnv = { ...existing }
    for (const [rawKey, rawVal] of Object.entries(env)) {
      const key = nonEmpty(rawKey)
      if (!key) continue
      if (rawVal === null || rawVal === undefined || rawVal === '') {
        delete nextEnv[key]
      } else if (typeof rawVal === 'string' || typeof rawVal === 'number') {
        nextEnv[key] = String(rawVal)
      }
    }
  } else {
    nextEnv = normalizeEnv(env)
  }

  const nextPresetEnv = { ...store.presetEnv }
  const matched = resolvePresetById(id)
  if (matched) {
    for (const alias of matched.aliases ?? []) {
      if (alias !== id) delete nextPresetEnv[alias]
    }
  }
  if (Object.keys(nextEnv).length > 0) {
    nextPresetEnv[id] = nextEnv
  } else {
    delete nextPresetEnv[id]
  }
  writeAgentsStore(target, { profiles: store.profiles, presetEnv: nextPresetEnv })
  invalidateAcpCatalogCache({ cacheHub })
  return { ok: true, ...publicPresetEnv(id, nextEnv) }
}

export function deletePresetEnv(presetId, { profilesPath = defaultProfilesPath(), keys = null, cacheHub = null } = {}) {
  const id = canonicalPresetId(presetId)
  if (!id || !BUILTIN_PRESET_IDS.has(id)) {
    throw new TypeError(`Unknown ACP preset id: ${String(presetId ?? '')}`)
  }
  const target = resolve(profilesPath)
  const store = readAgentsStore(target)
  const existing = readEffectivePresetEnv(store.presetEnv, id)
  const hasExisting = Object.keys(existing).length > 0
  if (!hasExisting) {
    return { ok: true, deleted: false, ...publicPresetEnv(id, {}) }
  }
  const nextPresetEnv = { ...store.presetEnv }
  const matched = resolvePresetById(id)
  if (matched) {
    for (const alias of matched.aliases ?? []) {
      if (alias !== id) delete nextPresetEnv[alias]
    }
  }
  let deleted = false
  if (Array.isArray(keys) && keys.length > 0) {
    const remaining = { ...existing }
    for (const rawKey of keys) {
      const key = nonEmpty(rawKey)
      if (key && Object.hasOwn(remaining, key)) {
        delete remaining[key]
        deleted = true
      }
    }
    if (Object.keys(remaining).length > 0) nextPresetEnv[id] = remaining
    else delete nextPresetEnv[id]
  } else {
    delete nextPresetEnv[id]
    deleted = true
  }
  if (deleted) {
    writeAgentsStore(target, { profiles: store.profiles, presetEnv: nextPresetEnv })
    invalidateAcpCatalogCache({ cacheHub })
  }
  return { ok: true, deleted, ...publicPresetEnv(id, nextPresetEnv[id] ?? {}) }
}

export function getAcpSearchDirs({ path = process.env.PATH, home = homedir(), execPath = process.execPath } = {}) {
  const resolvedHome = nonEmpty(home) ?? homedir()
  const pathDirs = String(path ?? '').split(':').map((dir) => dir.trim()).filter(Boolean)
  const dshNpmBin = join(resolveDshHome({ home: resolvedHome }), 'npm-global', 'bin')
  const extraDirs = [
    nonEmpty(execPath) ? dirname(execPath) : null,
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(resolvedHome, '.local', 'bin'),
    join(resolvedHome, '.bun', 'bin'),
    join(resolvedHome, '.opencode', 'bin'),
    dshNpmBin,
    join(resolvedHome, '.dsh', 'npm-global', 'bin'),
    join(resolvedHome, '.dsh-test', 'npm-global', 'bin'),
  ].filter(Boolean)
  return [...new Set([...pathDirs, ...extraDirs])]
}

function searchPath(binary, pathValue = process.env.PATH, opts = {}) {
  const cleanBinary = nonEmpty(binary)
  if (!cleanBinary) return null
  const checkAccess = typeof opts.accessSyncFn === 'function' ? opts.accessSyncFn : accessSync
  if (cleanBinary.includes('/') || cleanBinary.includes('\\')) {
    try {
      checkAccess(cleanBinary, constants.X_OK)
      return cleanBinary
    } catch {
      return null
    }
  }
  const dirs = getAcpSearchDirs({ path: pathValue, home: opts.home, execPath: opts.execPath })
  for (const dir of dirs) {
    const candidate = join(dir, cleanBinary)
    try {
      checkAccess(candidate, constants.X_OK)
      return candidate
    } catch { /* unavailable */ }
  }
  return null
}

export function resolveAcpBinary(binary, { path = process.env.PATH, home, execPath, accessSyncFn } = {}) {
  return searchPath(binary, path, { home, execPath, accessSyncFn })
}

export function discoverAcpPresets({
  path = process.env.PATH,
  home,
  execPath,
  profilesPath = defaultProfilesPath(),
  accessSyncFn,
} = {}) {
  const { presetEnv } = readAgentsStore(resolve(profilesPath))
  const searchOpts = { home, execPath, accessSyncFn }
  const npxPath = searchPath('npx', path, searchOpts)
  const bunxPath = npxPath ? null : searchPath('bunx', path, searchOpts)
  const runnerPath = npxPath ?? bunxPath
  const runnerKind = npxPath ? 'npx' : (bunxPath ? 'bunx' : null)

  return BUILTIN_PRESETS.map((entry) => {
    const candidates = Array.isArray(entry.binaries) && entry.binaries.length > 0
      ? entry.binaries
      : [entry.binary]
    let resolvedPath = null
    let matchedBinary = entry.binary
    for (const candidate of candidates) {
      const found = searchPath(candidate, path, searchOpts)
      if (found) {
        resolvedPath = found
        matchedBinary = candidate
        break
      }
    }

    const companionPath = entry.companionBinary
      ? searchPath(entry.companionBinary, path, searchOpts)
      : null
    const npxArgv = entry.npxPackage && runnerPath
      ? (runnerKind === 'npx' ? [runnerPath, '-y', entry.npxPackage] : [runnerPath, entry.npxPackage])
      : null
    const displayNpxArgv = entry.npxPackage && runnerKind
      ? (runnerKind === 'npx' ? ['npx', '-y', entry.npxPackage] : ['bunx', entry.npxPackage])
      : null

    let launchMode = 'unavailable'
    let available = false
    let effectiveArgv = [...entry.argv]

    if (resolvedPath !== null) {
      launchMode = 'binary'
      available = true
      effectiveArgv = [matchedBinary, ...entry.argv.slice(1)]
    } else if (entry.source === 'builtin' && npxArgv) {
      launchMode = 'npx'
      available = true
      effectiveArgv = displayNpxArgv ?? [...entry.argv]
    } else if (entry.source === 'template' && npxArgv) {
      launchMode = 'npx-template'
      available = false
    }

    const meta = publicPresetEnv(entry.id, readEffectivePresetEnv(presetEnv, entry.id))
    return {
      ...entry,
      argv: effectiveArgv,
      binary: matchedBinary,
      available,
      launchMode,
      resolvedPath: resolvedPath ?? (launchMode === 'npx' ? runnerPath : null),
      npxArgv,
      companionAvailable: companionPath !== null,
      configured: meta.configured,
      hasEnv: meta.hasEnv,
      envKeys: meta.envKeys,
    }
  })
}

export const discoverAcpAgents = discoverAcpPresets

export function getAcpCatalog(options = {}) {
  const {
    path = process.env.PATH,
    home,
    execPath,
    profilesPath = defaultProfilesPath(),
    refresh = false,
    force = false,
    cacheHub = null,
    ttlMs = ACP_CATALOG_TTL_MS,
    swrMs = ACP_CATALOG_SWR_MS,
    accessSyncFn,
  } = options

  const resolvedProfilesPath = resolve(profilesPath)
  const hub = cacheHub && typeof cacheHub.peek === 'function' && typeof cacheHub.set === 'function'
    ? cacheHub
    : defaultCatalogCache
  const metrics = getHubMetrics(hub)
  const cacheKey = makeCacheKey(
    'acp:catalog',
    resolvedProfilesPath,
    String(path ?? ''),
    String(home ?? ''),
    String(execPath ?? ''),
  )

  const computeFresh = () => {
    const presets = discoverAcpPresets({ path, home, execPath, profilesPath: resolvedProfilesPath, accessSyncFn })
    const profiles = loadAcpProfiles({ profilesPath: resolvedProfilesPath, includeSecrets: false })
    metrics.lastLoadedAt = Date.now()
    return { catalog: presets, presets, profiles }
  }

  if (!refresh && !force) {
    const cached = hub.peek(cacheKey)
    if (cached && !cached.stale) {
      metrics.hits += 1
      return cached.value
    }
    if (cached && cached.stale) {
      metrics.staleHits += 1
      if (typeof hub.get === 'function') {
        void hub.get(cacheKey, () => computeFresh(), {
          ttlMs,
          swrMs,
          ns: 'acp:catalog',
          tags: ['acp:catalog'],
          force: true,
        }).catch(() => {})
      }
      return cached.value
    }
  }

  metrics.misses += 1
  const fresh = computeFresh()
  hub.set(cacheKey, fresh, {
    ttlMs,
    swrMs,
    ns: 'acp:catalog',
    tags: ['acp:catalog'],
  })
  return fresh
}

export { BUILTIN_PRESETS }
