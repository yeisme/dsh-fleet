#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import pkg from '../package.json' with { type: 'json' }
import { fleetDataDir, resolveDshHome } from '../server/config.js'
import { runDoctor } from '../server/doctor.js'
import { createLicenseStore, verifyLicenseToken } from '../server/license.js'

const root = path.resolve(import.meta.dirname, '..')
const help = `dsh-fleet ${pkg.version}

  dsh-fleet install [--dsh-home <dir>] [--profile web] [--dry-run] [--uninstall]
  dsh-fleet doctor [--json] [--dsh-home <dir>]
  dsh-fleet license status | activate <token> | clear | verify <token> [--dsh-home <dir>]
  dsh-fleet --version | --help`

function registration(pkg, uninstall) {
  const changes = []
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw new Error('Invalid profile manifest')
  if (pkg.dependencies !== undefined &&
      (!pkg.dependencies || typeof pkg.dependencies !== 'object' || Array.isArray(pkg.dependencies))) {
    throw new Error('Profile dependencies must be an object')
  }
  const link = `link:${root}`
  if (uninstall && Object.hasOwn(pkg.dependencies || {}, 'dsh-fleet')) {
    changes.push(`- dependencies.dsh-fleet = ${JSON.stringify(pkg.dependencies['dsh-fleet'])}`)
    delete pkg.dependencies['dsh-fleet']
  } else if (!uninstall && pkg.dependencies?.['dsh-fleet'] !== link) {
    pkg.dependencies ??= {}
    changes.push(`dependencies.dsh-fleet: ${JSON.stringify(pkg.dependencies['dsh-fleet']) ?? '(absent)'} -> ${JSON.stringify(link)}`)
    pkg.dependencies['dsh-fleet'] = link
  }
  for (const [owner, field, label] of [
    [pkg.dsh, 'plugins', 'dsh.plugins'], [pkg.dsh?.profile, 'bundles', 'dsh.profile.bundles'],
  ]) {
    const list = owner?.[field]
    if (list === undefined) continue
    if (!Array.isArray(list)) throw new Error(`${label} must be an array`)
    if (uninstall && list.includes('dsh-fleet')) {
      owner[field] = list.filter(name => name !== 'dsh-fleet')
      changes.push(`- ${label}: dsh-fleet`)
    } else if (!uninstall && !list.includes('dsh-fleet')) {
      list.push('dsh-fleet')
      changes.push(`+ ${label}: dsh-fleet`)
    }
  }
  return changes
}

function install(dshHome, options) {
  const profile = options.profile ?? 'web'
  if (!profile || profile === '.' || profile === '..' || /[/\\\0]/.test(profile)) throw new Error('Expected a single profile name')
  const file = fs.realpathSync(path.join(dshHome, 'profiles', profile, 'package.json'))
  const dryRun = options['dry-run']
  const lock = `${file}.dsh-fleet.lock`
  let lockFd
  try {
    if (!dryRun) lockFd = fs.openSync(lock, 'wx', 0o600)
    const original = fs.readFileSync(file, 'utf8')
    const pkg = JSON.parse(original)
    const changes = registration(pkg, options.uninstall)
    console.log(`${dryRun ? 'Dry run' : options.uninstall ? 'Uninstall' : 'Install'} · ${file}`)
    if (!changes.length) { console.log('Already up to date.'); return }
    console.log(changes.join('\n'))
    if (dryRun) return

    const stamp = new Date().toISOString().replace(/:/g, '-')
    const suffix = randomUUID()
    const backup = `${file}.bak-${stamp}-${suffix}`
    const tmp = `${file}.tmp-${suffix}`
    const mode = fs.statSync(file).mode & 0o777
    const indent = original.match(/\n([ \t]+)"/)?.[1] || 2
    fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL)
    try {
      fs.writeFileSync(tmp, JSON.stringify(pkg, null, indent) + '\n', { flag: 'wx', mode, flush: true })
      fs.chmodSync(tmp, mode)
      if (fs.readFileSync(file, 'utf8') !== original) throw new Error('Profile changed during installation. Retry the command.')
      fs.renameSync(tmp, file)
    } finally { fs.rmSync(tmp, { force: true }) }
    console.log(`Saved. Backup: ${backup}`)
  } finally {
    if (lockFd !== undefined) {
      fs.closeSync(lockFd)
      fs.unlinkSync(lock)
    }
  }
}

function licenseCommand(dataDir, args) {
  const [action, key] = args
  const store = createLicenseStore(dataDir)
  let result
  if (action === 'activate' && args.length === 2) result = store.activate(key)
  else if (action === 'verify' && args.length === 2) result = verifyLicenseToken(key)
  else if (action === 'clear' && args.length === 1) result = store.clear()
  else if (action === 'status' && args.length === 1) result = store.getStatus()
  else throw new Error(help)
  console.log(JSON.stringify(result, null, 2))
  if (action === 'verify' && !result.valid) process.exitCode = 1
}

async function main([command, ...args]) {
  if ((!command || command === '--help' || command === '-h') && !args.length) return console.log(help)
  if (command === '--version' && !args.length) return console.log(pkg.version)
  if (!['install', 'license', 'doctor'].includes(command)) throw new Error(help)
  const options = { 'dsh-home': { type: 'string' } }
  if (command === 'install') Object.assign(options, { profile: { type: 'string' }, 'dry-run': { type: 'boolean' }, uninstall: { type: 'boolean' } })
  if (command === 'doctor') options.json = { type: 'boolean' }
  const { values, positionals } = parseArgs({ args, options, allowPositionals: command === 'license' })
  if (values['dsh-home'] !== undefined && !values['dsh-home'].trim()) throw new Error('Expected a DSH home directory')
  const dshHome = resolveDshHome({ DSH_HOME: values['dsh-home'] ?? process.env.DSH_HOME })
  if (command === 'install') return install(dshHome, values)
  if (command === 'license') return licenseCommand(fleetDataDir({ DSH_HOME: dshHome }), positionals)
  const report = await runDoctor({ dshHome })
  if (values.json) console.log(JSON.stringify(report))
  else {
    for (const item of report.checks) {
      console.log(`${item.status.toUpperCase().padEnd(5)} ${item.label.padEnd(19)} ${item.detail}`)
      if (item.fix) console.log(`      ${item.fix}`)
    }
    const { pass, warn, fail } = report.summary
    console.log(`\n${report.overall.toUpperCase()} · ${pass} passed, ${warn} warnings, ${fail} failed`)
  }
  if (report.overall === 'fail') process.exitCode = 1
}

try { await main(process.argv.slice(2)) }
catch (error) { console.error(error.message); process.exitCode = 1 }
