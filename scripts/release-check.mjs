import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import pkg from '../package.json' with { type: 'json' }

const root = path.resolve(import.meta.dirname, '..')
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fleet-release-'))
const dshHome = path.join(scratch, 'dsh')
const env = { ...process.env, DSH_HOME: dshHome, HERDR_SOCKET: path.join(scratch, 'herdr.sock'),
  npm_config_cache: path.join(scratch, 'npm-cache') }
const cli = ['bin/dsh-fleet.mjs']

function run(command, args, capture = false) {
  const result = spawnSync(command, args, { cwd: root, env, shell: false, encoding: 'utf8',
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'] })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${path.basename(command)} ${args.join(' ')} exited ${result.status ?? result.signal}`)
  return result.stdout?.trim()
}

function checkPack() {
  const [pack] = JSON.parse(run('npm', ['pack', '--dry-run', '--json'], true))
  const paths = new Set(pack.files.map(entry => entry.path))
  for (const name of ['bin/dsh-fleet.mjs', 'client.js', 'client/styles.css', 'index.js', 'server/index.js',
    'server/doctor.js', 'server/license.js', 'shared/attention.js', 'shared/transcript-decoder.js', 'cordis.patch.yml', 'icon.svg', 'README.md', 'README.zh-CN.md', 'CHANGELOG.md']) {
    assert.ok(paths.has(name), `npm package missing ${name}`)
  }
  assert.ok([...paths].some(name => name.startsWith('docs/')), 'npm package missing docs/')
  for (const name of paths) assert.doesNotMatch(name, /^(?:site|test|scratch|\.github)\//)
  console.log(`npm pack: ${pack.files.length} files, ${pack.unpackedSize} unpacked bytes`)
}

function checkDoctor() {
  const web = path.join(dshHome, 'profiles', 'web')
  fs.mkdirSync(web, { recursive: true })
  fs.writeFileSync(path.join(web, 'package.json'), JSON.stringify({ private: true, dsh: { plugins: [] } }))
  run(process.execPath, [...cli, 'install'], true)
  const report = JSON.parse(run(process.execPath, [...cli, 'doctor', '--json'], true))
  assert.equal(report.version, pkg.version)
  assert.equal(report.ok, true)
  assert.deepEqual(report.checks.map(c => c.id),
    ['node', 'dsh-home', 'bundle', 'herdr-daemon', 'herdr-hooks', 'acp-engines', 'git-gh', 'license'])
  assert.equal(report.summary.fail, 0)
  assert.equal(report.summary.pass + report.summary.warn, 8)
  console.log(`doctor: ${report.summary.pass} passed, ${report.summary.warn} warnings (isolated profile)`)
}

try {
  const gates = [
    ['Bundle', () => run('bun', ['run', 'check'])],
    ['Tests', () => run('bun', ['run', 'test'])],
    ['Package', checkPack],
    ['Version', () => assert.equal(run(process.execPath, [...cli, '--version'], true), pkg.version)],
    ['Doctor', checkDoctor],
  ]
  for (const [label, gate] of gates) {
    try { gate(); console.log(`PASS ${label}`) }
    catch (error) { console.error(`FAIL ${label}: ${error.message}`); process.exitCode = 1 }
  }
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}
