/**
 * ACP adapter discovery & capability probe cache.
 * Supports Claude Code ACP, Codex ACP, OpenCode ACP, and user custom ACP commands.
 * Deliberately excludes `dsh acp` (DSH already runs natively).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fleetDataDir, readJsonFailClosed, writeJsonAtomic } from '../config.js'
import { AcpClient } from './client.js'

const CAPABILITY_TTL_MS = 24 * 60 * 60 * 1000

function isExecutable(p) {
  if (!p) return false
  try {
    fs.accessSync(p, fs.constants.X_OK)
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function findInPath(binName, env = process.env) {
  const rawPath = env?.PATH || ''
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local/bin')]
  const dirs = [...rawPath.split(path.delimiter).filter(Boolean), ...extra]
  const seen = new Set()
  for (const dir of dirs) {
    if (seen.has(dir)) continue
    seen.add(dir)
    const candidate = path.join(dir, binName)
    if (isExecutable(candidate)) return candidate
  }
  return null
}

function findZedClaudeAcp(homeDir) {
  const base = path.join(homeDir, 'Library/Application Support/Zed/external_agents/registry/claude-acp')
  if (!fs.existsSync(base)) return null
  try {
    const entries = fs.readdirSync(base)
      .map((name) => {
        const full = path.join(base, name, 'claude-agent-acp')
        if (!isExecutable(full)) return null
        return { full, mtime: fs.statSync(full).mtimeMs }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime)
    return entries[0]?.full ?? null
  } catch {
    return null
  }
}

function findZedCodexAcp(homeDir) {
  const candidates = [
    path.join(homeDir, 'Library/Application Support/Zed/external_agents/registry/npx/codex-acp/node_modules/.bin/codex-acp'),
    path.join(homeDir, 'Library/Application Support/Zed/external_agents/registry/codex-acp/codex-acp'),
  ]
  for (const c of candidates) {
    if (isExecutable(c)) return c
  }
  return null
}

function buildCacheKey(command, args) {
  let real = command
  let mtime = 0
  try {
    real = fs.realpathSync(command)
    mtime = Math.floor(fs.statSync(real).mtimeMs)
  } catch {}
  return `${real}|${mtime}|${JSON.stringify(args || [])}`
}

export function discoverPresets({ customAcp = [], homeDir = os.homedir(), env = process.env, dataDir = fleetDataDir(env) } = {}) {
  const capFile = path.join(dataDir, 'acp-capabilities.json')
  const capRead = readJsonFailClosed(capFile, { entries: {} })
  const capMap = capRead.ok && capRead.data?.entries ? capRead.data.entries : {}
  const now = Date.now()

  const agyCmd = findInPath('agy', env)
  const claudeCmd = findZedClaudeAcp(homeDir) || findInPath('claude-agent-acp', env) || findInPath('claude-code-acp', env)
  const codexCmd = findZedCodexAcp(homeDir) || findInPath('codex-acp', env)
  const opencodeCmd = findInPath('opencode', env)

  const builtin = [
    {
      id: 'agy-acp',
      family: 'agy',
      label: 'Antigravity (AGY)',
      command: agyCmd,
      args: ['acp'],
      builtin: true,
    },
    {
      id: 'claude-acp',
      family: 'claude',
      label: 'Claude Code',
      command: claudeCmd,
      args: [],
      builtin: true,
    },
    {
      id: 'codex-acp',
      family: 'codex',
      label: 'Codex',
      command: codexCmd,
      args: [],
      builtin: true,
    },
    {
      id: 'opencode-acp',
      family: 'opencode',
      label: 'OpenCode',
      command: opencodeCmd,
      args: ['acp'],
      builtin: true,
    },
  ]

  const custom = (Array.isArray(customAcp) ? customAcp : []).map((item) => {
    const resolved = path.isAbsolute(item.command)
      ? (isExecutable(item.command) ? item.command : null)
      : findInPath(item.command, env)
    return {
      id: item.id,
      family: 'custom',
      label: item.label || item.id,
      command: resolved || item.command,
      args: Array.isArray(item.args) ? item.args : [],
      env: item.env,
      installed: Boolean(resolved),
      builtin: false,
    }
  })

  const all = [...builtin, ...custom].map((preset) => {
    const installed = preset.builtin ? Boolean(preset.command) : preset.installed
    const cacheKey = installed && preset.command ? buildCacheKey(preset.command, preset.args) : null
    const cached = cacheKey ? capMap[cacheKey] : null
    const fresh = cached && (now - (cached.probedAt || 0)) < CAPABILITY_TTL_MS ? cached : null
    return {
      id: preset.id,
      family: preset.family,
      label: preset.label,
      command: preset.command,
      args: preset.args,
      ...(preset.env ? { env: preset.env } : {}),
      builtin: preset.builtin,
      installed,
      capabilities: fresh?.capabilities ?? null,
      agentInfo: fresh?.agentInfo ?? null,
      authMethods: fresh?.authMethods ?? [],
      probedAt: fresh?.probedAt ?? null,
    }
  })

  return all
}

export async function probePreset(preset, { dataDir = fleetDataDir(), cwd = process.cwd(), timeoutMs = 15_000 } = {}) {
  if (!preset?.command || !preset.installed) {
    throw new Error(`ACP preset "${preset?.id || 'unknown'}" is not installed`)
  }
  const client = new AcpClient({
    command: preset.command,
    args: preset.args || [],
    cwd,
    env: preset.env,
  })
  try {
    const init = await client.initialize({ timeoutMs })
    const agentCaps = init?.agentCapabilities || {}
    const capabilities = {
      loadSession: Boolean(agentCaps.loadSession || agentCaps.load_session),
      listSessions: Boolean(agentCaps.sessionCapabilities?.list || agentCaps.session_capabilities?.list),
      resumeSession: Boolean(agentCaps.sessionCapabilities?.resume || agentCaps.session_capabilities?.resume),
      forkSession: Boolean(agentCaps.sessionCapabilities?.fork || agentCaps.session_capabilities?.fork),
      closeSession: Boolean(agentCaps.sessionCapabilities?.close || agentCaps.session_capabilities?.close),
      promptImage: Boolean(agentCaps.promptCapabilities?.image),
      embeddedContext: Boolean(agentCaps.promptCapabilities?.embeddedContext),
      systemPromptAppend: Boolean(agentCaps._meta?.antigravity?.systemPrompt?.append),
    }
    const entry = {
      probedAt: Date.now(),
      capabilities,
      agentInfo: init?.agentInfo || null,
      authMethods: Array.isArray(init?.authMethods) ? init.authMethods : [],
    }
    const capFile = path.join(dataDir, 'acp-capabilities.json')
    const cur = readJsonFailClosed(capFile, { version: 2, entries: {} })
    const entries = cur.ok && cur.data?.entries ? { ...cur.data.entries } : {}
    entries[buildCacheKey(preset.command, preset.args)] = entry
    writeJsonAtomic(capFile, { version: 2, entries })
    return entry
  } finally {
    await client.close().catch(() => {})
  }
}
