import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { discoverPresets } from './acp/discovery.js'
import { resolveDshHome } from './config.js'
import { ALLOWED_INTEGRATIONS, callRpc, normalizeIntegrationItem, resolveHerdrSocketPath } from './herdr/transport.js'
import { createLicenseStore } from './license.js'
import manifest from '../package.json' with { type: 'json' }

const exec = promisify(execFile)
const root = path.resolve(import.meta.dirname, '..')
const check = (id, label, status, detail, fix = null) => ({ id, label, status, detail, fix })

function checkHome(dshHome) {
  const manifestPath = path.join(dshHome, 'profiles/web/package.json')
  try {
    const pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    const registries = [pkg.dsh?.plugins, pkg.dsh?.profile?.bundles].filter(list => list !== undefined)
    const registered = Boolean(pkg.dependencies?.['dsh-fleet']) &&
      registries.every(list => Array.isArray(list) && list.includes('dsh-fleet'))
    return check('dsh-home', 'DSH web profile', registered ? 'pass' : 'warn',
      `${registered ? 'Registered in' : 'Missing registration in'} ${manifestPath}`, registered ? null : 'Run dsh-fleet install for this DSH home.')
  } catch (error) {
    return check('dsh-home', 'DSH web profile', 'fail', `${manifestPath} (${error.code || 'invalid manifest'})`,
      'Select an initialized DSH web profile with --dsh-home.')
  }
}

function checkBundle(rootDir) {
  const sizes = [], problems = []
  for (const [name, limit] of [['client.js', 256_000], ['client/styles.css', 18_432]]) {
    try {
      const file = fs.statSync(path.join(rootDir, name))
      sizes.push(`${name} ${file.size} B`)
      if (!file.isFile() || file.size === 0 || file.size > limit) problems.push(name)
    } catch { sizes.push(`${name} unavailable`); problems.push(name) }
  }
  return check('bundle', 'Client bundle', problems.length ? 'fail' : 'pass', sizes.join(', '),
    problems.length ? 'Reinstall the plugin or rebuild with bun run build:client.' : null)
}

async function checkHerdr(socketPath) {
  const rpc = method => callRpc({ socketPath }, method, {}, { timeoutMs: 2000 })
  try {
    const snapshot = await rpc('session.snapshot')
    if (!snapshot?.snapshot && !Array.isArray(snapshot?.workspaces)) throw new Error('Invalid snapshot')
  } catch (error) {
    return [
      check('herdr-daemon', 'Herdr daemon', 'warn', `${socketPath} (${error.code || error.message})`, 'Start Herdr or set HERDR_SOCKET.'),
      check('herdr-hooks', 'Herdr hooks', 'warn', 'Daemon unavailable', 'Run herdr integration status after starting Herdr.'),
    ]
  }
  const daemon = check('herdr-daemon', 'Herdr daemon', 'pass', `Responding on ${socketPath}`)
  try {
    const result = await rpc('integration.list')
    const items = (result?.integrations ?? result).map(normalizeIntegrationItem).filter(Boolean)
    const current = new Set(items.filter(item => item.available && item.status === 'current').map(item => item.id))
    const missing = ALLOWED_INTEGRATIONS.filter(id => !current.has(id))
    return [daemon, check('herdr-hooks', 'Herdr hooks', missing.length ? 'warn' : 'pass',
      `${current.size}/${ALLOWED_INTEGRATIONS.length} current`, missing.length ? `herdr integration install ${missing[0]}` : null)]
  } catch {
    return [daemon, check('herdr-hooks', 'Herdr hooks', 'warn', 'Integration list unavailable', 'herdr integration status')]
  }
}

function checkEngines(acp) {
  try {
    // Discovery normally backs up a corrupt capability cache. Doctor needs only executables.
    const presets = acp ? acp.listPresets() : discoverPresets({ dataDir: os.devNull })
    const builtins = ['agy-acp', 'claude-acp', 'codex-acp', 'opencode-acp']
    const installed = builtins.filter(id => presets.some(p => p.id === id && p.installed && p.builtin !== false))
    return check('acp-engines', 'ACP engines', installed.length ? 'pass' : 'warn', `${installed.length}/4 engines installed`,
      installed.length ? null : 'Install a supported ACP engine and add it to PATH.')
  } catch {
    return check('acp-engines', 'ACP engines', 'warn', 'Preset discovery unavailable', 'Check ACP executables and PATH.')
  }
}

async function checkGit() {
  const opts = { shell: false, timeout: 2000, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 64 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' } }
  const [git, gh] = await Promise.allSettled([exec('git', ['--version'], opts), exec('gh', ['auth', 'status'], opts)])
  const hasGit = git.status === 'fulfilled', hasGh = gh.status === 'fulfilled'
  const version = hasGit ? git.value.stdout.trim() : 'git unavailable'
  return check('git-gh', 'Git and GitHub CLI', hasGit && hasGh ? 'pass' : 'warn',
    `${version}, gh auth ${hasGh ? 'ready' : 'unavailable'}`, !hasGit ? 'Install Git and add it to PATH.' : !hasGh ? 'gh auth login' : null)
}

export async function runDoctor({
  dshHome = resolveDshHome(), dataDir = path.join(dshHome, 'fleet-v2'), rootDir = root,
  acp, herdr, licenseStore = createLicenseStore(dataDir),
} = {}) {
  const nodeOk = Number(process.versions.node.split('.')[0]) >= 22
  const [herdrChecks, git] = await Promise.all([checkHerdr(herdr?.socketPath || resolveHerdrSocketPath()), checkGit()])
  const license = licenseStore.getStatus()
  const licenseOk = license.valid || license.status === 'community'
  const checks = [
    check('node', 'Node.js runtime', nodeOk ? 'pass' : 'fail', process.version, nodeOk ? null : 'Install Node.js 22 or newer.'),
    checkHome(dshHome), checkBundle(rootDir), ...herdrChecks, checkEngines(acp), git,
    check('license', 'Offline license', licenseOk ? 'pass' : 'warn', `${license.tier} (${license.status})`,
      licenseOk ? null : 'Activate a current license with dsh-fleet license activate.'),
  ]
  const summary = { pass: 0, warn: 0, fail: 0 }
  for (const item of checks) summary[item.status]++
  return { ok: true, version: manifest.version, checkedAt: Date.now(),
    overall: summary.fail ? 'fail' : summary.warn ? 'warn' : 'pass', summary, checks }
}
