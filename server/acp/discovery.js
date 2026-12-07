/**
 * ACP adapter discovery & capability probe cache (`shell: false`).
 * Supports AGY, Claude Code, Codex, OpenCode, and custom ACP commands.
 * Deliberately excludes `dsh acp` (DSH already runs natively).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fleetDataDir, readJsonFailClosed, writeJsonAtomic } from '../config.js'
import { AcpClient } from './client.js'

const CAPABILITY_TTL_MS = 24 * 60 * 60 * 1000

function isExec(p) {
  try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile() } catch { return false }
}

function findInPath(bin, env = process.env) {
  const dirs = new Set([...(env?.PATH || '').split(path.delimiter).filter(Boolean), '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local/bin')])
  for (const dir of dirs) {
    const p = path.join(dir, bin)
    if (isExec(p)) return p
  }
  return null
}

function findZedClaude(homeDir) {
  const base = path.join(homeDir, 'Library/Application Support/Zed/external_agents/registry/claude-acp')
  try {
    return fs.readdirSync(base)
      .map((n) => { const f = path.join(base, n, 'claude-agent-acp'); return isExec(f) ? { f, m: fs.statSync(f).mtimeMs } : null })
      .filter(Boolean).sort((a, b) => b.m - a.m)[0]?.f ?? null
  } catch { return null }
}

function findZedCodex(homeDir) {
  const base = path.join(homeDir, 'Library/Application Support/Zed/external_agents/registry')
  for (const rel of ['npx/codex-acp/node_modules/.bin/codex-acp', 'codex-acp/codex-acp']) {
    const p = path.join(base, rel)
    if (isExec(p)) return p
  }
  return null
}

function cacheKeyOf(command, args) {
  let real = command
  let mtime = 0
  try { real = fs.realpathSync(command); mtime = Math.floor(fs.statSync(real).mtimeMs) } catch {}
  return `${real}|${mtime}|${JSON.stringify(args || [])}`
}

export function discoverPresets({ customAcp = [], homeDir = os.homedir(), env = process.env, dataDir = fleetDataDir(env) } = {}) {
  const capRead = readJsonFailClosed(path.join(dataDir, 'acp-capabilities.json'), { entries: {} })
  const capMap = capRead.ok && capRead.data?.entries ? capRead.data.entries : {}
  const now = Date.now()

  const builtin = [
    { id: 'agy-acp', family: 'agy', label: 'Antigravity (AGY)', command: findInPath('agy', env), args: ['acp'], builtin: true },
    { id: 'claude-acp', family: 'claude', label: 'Claude Code', command: findZedClaude(homeDir) || findInPath('claude-agent-acp', env) || findInPath('claude-code-acp', env), args: [], builtin: true },
    { id: 'codex-acp', family: 'codex', label: 'Codex', command: findZedCodex(homeDir) || findInPath('codex-acp', env), args: [], builtin: true },
    { id: 'opencode-acp', family: 'opencode', label: 'OpenCode', command: findInPath('opencode', env), args: ['acp'], builtin: true },
  ]

  const custom = (Array.isArray(customAcp) ? customAcp : []).map((it) => {
    const resolved = path.isAbsolute(it.command) ? (isExec(it.command) ? it.command : null) : findInPath(it.command, env)
    return {
      id: it.id, family: 'custom', label: it.label || it.id, command: resolved || it.command,
      args: Array.isArray(it.args) ? it.args : [], ...(it.env ? { env: it.env } : {}), installed: Boolean(resolved), builtin: false,
    }
  })

  return [...builtin, ...custom].map((p) => {
    const installed = p.builtin ? Boolean(p.command) : p.installed
    const cached = installed && p.command ? capMap[cacheKeyOf(p.command, p.args)] : null
    const fresh = cached && (now - (cached.probedAt || 0)) < CAPABILITY_TTL_MS ? cached : null
    return {
      id: p.id, family: p.family, label: p.label, command: p.command, args: p.args, ...(p.env ? { env: p.env } : {}),
      builtin: p.builtin, installed, capabilities: fresh?.capabilities ?? null, agentInfo: fresh?.agentInfo ?? null,
      authMethods: fresh?.authMethods ?? [], probedAt: fresh?.probedAt ?? null,
    }
  })
}

export async function probePreset(preset, { dataDir = fleetDataDir(), cwd = process.cwd(), timeoutMs = 15_000, pool = null } = {}) {
  if (!preset?.command || !preset.installed) throw new Error(`ACP preset "${preset?.id || 'unknown'}" is not installed`)
  let init
  let standalone = null
  try {
    if (pool) {
      init = (await pool.acquireClient(preset, cwd, { timeoutMs })).init
    } else {
      standalone = new AcpClient({ command: preset.command, args: preset.args || [], cwd, env: preset.env })
      init = await standalone.initialize({ timeoutMs })
    }
    const caps = init?.agentCapabilities || {}
    const sc = caps.sessionCapabilities || caps.session_capabilities || {}
    const entry = {
      probedAt: Date.now(),
      capabilities: {
        loadSession: Boolean(caps.loadSession || caps.load_session),
        listSessions: Boolean(sc.list),
        resumeSession: Boolean(sc.resume),
        forkSession: Boolean(sc.fork),
        closeSession: Boolean(sc.close),
        promptImage: Boolean(caps.promptCapabilities?.image),
        embeddedContext: Boolean(caps.promptCapabilities?.embeddedContext),
        systemPromptAppend: Boolean(caps._meta?.antigravity?.systemPrompt?.append),
      },
      agentInfo: init?.agentInfo || null,
      authMethods: Array.isArray(init?.authMethods) ? init.authMethods : [],
    }
    const capFile = path.join(dataDir, 'acp-capabilities.json')
    const cur = readJsonFailClosed(capFile, { version: 2, entries: {} })
    const entries = cur.ok && cur.data?.entries ? { ...cur.data.entries } : {}
    entries[cacheKeyOf(preset.command, preset.args)] = entry
    writeJsonAtomic(capFile, { version: 2, entries })
    return entry
  } finally {
    if (standalone) await standalone.close().catch(() => {})
  }
}
