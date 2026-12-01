import { accessSync, constants, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fleetDataPath, resolveDshHome } from '../core/fleet-paths.js'

const BUILTIN_PRESETS = Object.freeze([
  { id: 'opencode-acp', name: 'OpenCode (ACP)', argv: ['opencode', 'acp'], binary: 'opencode', kind: 'opencode', source: 'builtin' },
  { id: 'gemini-acp', name: 'Gemini CLI (ACP)', argv: ['gemini', '--acp'], binary: 'gemini', kind: 'gemini', source: 'builtin' },
  { id: 'dsh-acp', name: 'DSH (ACP)', argv: ['dsh', 'acp'], binary: 'dsh', kind: 'dsh', source: 'builtin' },
  { id: 'claude-code-acp', name: 'Claude Code (ACP)', argv: ['claude-code-acp'], binary: 'claude-code-acp', kind: 'claude', source: 'template' },
  { id: 'codex-acp', name: 'Codex (ACP)', argv: ['codex-acp'], binary: 'codex-acp', kind: 'codex', source: 'template' },
])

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
    .map(([key, value]) => [key, String(value)]))
}

function publicProfile(profile) {
  const env = normalizeEnv(profile.env)
  const result = { ...profile, hasEnv: Object.keys(env).length > 0, envKeys: Object.keys(env) }
  delete result.env
  return result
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

function readProfilesFile(profilesPath) {
  try {
    if (!existsSync(profilesPath)) return []
    const parsed = JSON.parse(readFileSync(profilesPath, 'utf8'))
    const list = Array.isArray(parsed) ? parsed : parsed?.profiles
    return Array.isArray(list) ? list.map(normalizeProfile).filter(Boolean) : []
  } catch {
    return []
  }
}

export function loadAcpProfiles({ profilesPath = defaultProfilesPath(), includeSecrets = false } = {}) {
  const profiles = readProfilesFile(resolve(profilesPath))
  return profiles.map((profile) => includeSecrets ? { ...profile, env: { ...profile.env } } : publicProfile(profile))
}

export function saveAcpProfile(profile, { profilesPath = defaultProfilesPath() } = {}) {
  const normalized = normalizeProfile(profile)
  if (!normalized) throw new TypeError('ACP profile requires a valid id and argv.')
  const target = resolve(profilesPath)
  const profiles = readProfilesFile(target).filter((entry) => entry.id !== normalized.id)
  profiles.push(normalized)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, JSON.stringify(profiles, null, 2) + '\n', { mode: 0o600 })
  return publicProfile(normalized)
}

export function deleteAcpProfile(id, { profilesPath = defaultProfilesPath() } = {}) {
  const target = resolve(profilesPath)
  const profiles = readProfilesFile(target)
  const kept = profiles.filter((entry) => entry.id !== id)
  if (kept.length !== profiles.length) {
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, JSON.stringify(kept, null, 2) + '\n', { mode: 0o600 })
  }
  return { ok: true, deleted: kept.length !== profiles.length, id }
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
  if (cleanBinary.includes('/') || cleanBinary.includes('\\')) {
    try {
      accessSync(cleanBinary, constants.X_OK)
      return cleanBinary
    } catch {
      return null
    }
  }
  const dirs = getAcpSearchDirs({ path: pathValue, home: opts.home, execPath: opts.execPath })
  for (const dir of dirs) {
    const candidate = join(dir, cleanBinary)
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch { /* unavailable */ }
  }
  return null
}

export function resolveAcpBinary(binary, { path = process.env.PATH, home, execPath } = {}) {
  return searchPath(binary, path, { home, execPath })
}

export function discoverAcpPresets({ path = process.env.PATH, home, execPath } = {}) {
  return BUILTIN_PRESETS.map((entry) => {
    const resolvedPath = searchPath(entry.binary, path, { home, execPath })
    return { ...entry, available: resolvedPath !== null, resolvedPath }
  })
}

export const discoverAcpAgents = discoverAcpPresets

export function getAcpCatalog(options = {}) {
  const presets = discoverAcpPresets(options)
  const profiles = loadAcpProfiles(options)
  return { catalog: presets, presets, profiles }
}

export { BUILTIN_PRESETS }
