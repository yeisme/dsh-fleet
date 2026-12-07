import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runDoctor } from '../server/doctor.js'
import { createLicenseStore, verifyLicenseToken } from '../server/license.js'

const root = path.resolve(import.meta.dirname, '..')
const ids = ['node', 'dsh-home', 'bundle', 'herdr-daemon', 'herdr-hooks', 'acp-engines', 'git-gh', 'license']
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const pem = publicKey.export({ type: 'spki', format: 'pem' })

function token(claims = {}) {
  const now = Date.now()
  const bytes = Buffer.from(JSON.stringify({ tier: 'pro', org: 'Fleet Test', email: 'ops@fleet.example',
    seats: 1, issuedAt: now - 10_000, expiresAt: now + 60_000, id: 'lic_unit', ...claims }))
  return `DSHF1.${bytes.toString('base64url')}.${sign(null, bytes, privateKey).toString('base64url')}`
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const env = { ...process.env, DSH_HOME: dir, DSH_FLEET_LICENSE_KEY: '', DSH_FLEET_LICENSE_PUBKEY: pem,
    HERDR_SOCKET: path.join(dir, 'missing.sock'), GH_CONFIG_DIR: dir, GH_TOKEN: '', GITHUB_TOKEN: '' }
  function run(script, args, status = 0) {
    const result = spawnSync(process.execPath, [path.join(root, script), ...args],
      { env, cwd: dir, shell: false, encoding: 'utf8', timeout: 10_000 })
    assert.ifError(result.error)
    assert.equal(result.status, status, result.stderr)
    return result.stdout.trim()
  }
  return { dir, env, cli: (args, status) => run('bin/dsh-fleet.mjs', args, status),
    seller: (args, status) => run('scripts/gen-license.mjs', args, status) }
}

function setEnv(t, key, value) {
  const previous = process.env[key]
  process.env[key] = value
  t.after(() => {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  })
}

test('seller keygen and signer issue self-verifying Ed25519 pro and team tokens', t => {
  const { dir, seller } = fixture(t)
  const keys = seller(['keygen'])
  const keyPath = path.join(dir, 'issuer.pem')
  const [priv, pub] = keys.split('-----BEGIN PUBLIC KEY-----')
  fs.writeFileSync(keyPath, priv, { mode: 0o600 })
  const publicKeyPem = '-----BEGIN PUBLIC KEY-----' + pub
  const args = ['--key', keyPath, '--org', 'Acme Labs', '--email', 'ops@acme.example', '--seats', '5', '--days', '7']
  for (const tier of ['pro', 'team']) {
    const signed = seller(['sign', '--tier', tier, ...args])
    const [prefix, body, sig] = signed.split('.')
    assert.equal(prefix, 'DSHF1')
    assert.ok(verify(null, Buffer.from(body, 'base64url'), publicKeyPem, Buffer.from(sig, 'base64url')))
    const claims = JSON.parse(Buffer.from(body, 'base64url'))
    assert.equal(claims.expiresAt - claims.issuedAt, 7 * 86_400_000)
    const result = verifyLicenseToken(signed, { publicKeyPem })
    assert.equal(result.tier, tier)
    assert.equal(result.org, 'Acme Labs')
    assert.equal(result.seats, 5)
    assert.match(result.id, /^lic_/)
    assert.equal(verifyLicenseToken(signed, { publicKeyPem: pem }).valid, false)
  }
  assert.equal(seller(['sign', '--tier', 'other', ...args], 1), '')
})

test('verification rejects tampering, malformed encodings, invalid signed claims and expiry at the boundary', () => {
  const now = Date.now()
  const signed = token({ issuedAt: now - 100, expiresAt: now })
  const opts = { publicKeyPem: pem, now }
  assert.equal(verifyLicenseToken(signed, { ...opts, now: now - 1 }).valid, true)
  assert.equal(verifyLicenseToken(signed, opts).status, 'expired')
  assert.equal(verifyLicenseToken(signed, opts).tier, 'community')
  const [prefix, body, sig] = signed.split('.')
  const flipped = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1)
  const modified = Buffer.from('{"tier":"team"}').toString('base64url')
  for (const bad of [null, 'DSHF1', signed + '.', `${prefix}.${body}.${flipped}`, `${prefix}.${modified}.${sig}`,
    `${prefix}.${body}=.${sig}`, signed + '=', token({ seats: 0 }), token({ tier: 'root' }), token({ org: ' ' }),
    token({ email: 'ops' }), token({ id: null }), token({ expiresAt: 1 }), token({ issuedAt: '0' }), token({ issuedAt: now + 5000 })]) {
    assert.equal(verifyLicenseToken(bad, opts).status, 'invalid')
  }
})

test('store persists owner-only keys, preserves a valid activation on error and prioritizes env over disk', t => {
  const { dir } = fixture(t)
  setEnv(t, 'DSH_FLEET_LICENSE_KEY', '')
  setEnv(t, 'DSH_FLEET_LICENSE_PUBKEY', pem)
  const data = path.join(dir, 'data')
  const file = path.join(data, 'license.json')
  const store = createLicenseStore(data)
  assert.equal(store.getStatus().status, 'community')
  assert.equal(fs.existsSync(data), false)
  const pro = token()
  const active = store.activate(pro)
  assert.equal(active.maskedKey, 'DSHF1...' + pro.slice(-4))
  assert.ok(!JSON.stringify(active).includes(pro))
  assert.deepEqual(createLicenseStore(data).getStatus(), active)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const expired = token({ expiresAt: Date.now() - 1 })
  for (const bad of [expired, 'broken']) {
    assert.throws(() => store.activate(bad), { code: 'invalid_license', statusCode: 400 })
    assert.deepEqual(store.getStatus(), active)
  }
  process.env.DSH_FLEET_LICENSE_KEY = expired
  assert.deepEqual([store.getStatus().source, store.getStatus().tier, store.getStatus().status], ['env', 'community', 'expired'])
  process.env.DSH_FLEET_LICENSE_KEY = token({ tier: 'team', seats: 10 })
  assert.equal(store.clear().tier, 'team')
  assert.equal(fs.existsSync(file), false)
  delete process.env.DSH_FLEET_LICENSE_KEY
  assert.equal(store.clear().status, 'community')
  fs.writeFileSync(file, '{broken')
  assert.equal(store.getStatus().status, 'invalid')
  assert.deepEqual(fs.readdirSync(data), ['license.json'])
})

test('install plans, backs up, and removes profile entries without changing unrelated settings', t => {
  const { dir, cli } = fixture(t)
  const profile = path.join(dir, 'profiles', 'custom')
  fs.mkdirSync(profile, { recursive: true })
  const file = path.join(profile, 'package.json')
  const original = { dependencies: { example: '1' }, dsh: { plugins: ['other'], profile: { bundles: ['other'] } }, extra: 42 }
  const bytes = JSON.stringify(original, null, 4) + '\n'
  fs.writeFileSync(file, bytes, { mode: 0o600 })
  const args = ['install', '--dsh-home', dir, '--profile', 'custom']
  const plan = cli([...args, '--dry-run'])
  assert.ok(plan.includes('link:' + root))
  assert.match(plan, /dsh\.plugins/)
  assert.deepEqual(fs.readdirSync(profile), ['package.json'])
  assert.equal(fs.readFileSync(file, 'utf8'), bytes)
  cli(args)
  const installed = JSON.parse(fs.readFileSync(file))
  assert.equal(installed.dependencies['dsh-fleet'], 'link:' + root)
  assert.deepEqual(installed.dsh.plugins, ['other', 'dsh-fleet'])
  assert.deepEqual(installed.dsh.profile.bundles, ['other', 'dsh-fleet'])
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const backups = () => fs.readdirSync(profile).filter(name => name.startsWith('package.json.bak-'))
  assert.equal(fs.readFileSync(path.join(profile, backups()[0]), 'utf8'), bytes)
  cli(args)
  assert.equal(backups().length, 1)
  cli([...args, '--uninstall'])
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), original)
  assert.equal(backups().length, 2)
  cli([...args, '--uninstall'])
  assert.equal(backups().length, 2)
  cli(['install', '--profile', '../custom'], 1)
})

test('doctor emits eight read-only checks, distinguishes failure from warning and ignores corrupt capability caches', async t => {
  const { dir, cli } = fixture(t)
  assert.equal(cli(['--version']), '0.6.0')
  assert.match(cli(['--help']), /license/)
  const initial = JSON.parse(cli(['doctor', '--json'], 1))
  assert.equal(initial.overall, 'fail')
  const web = path.join(dir, 'profiles/web')
  fs.mkdirSync(web, { recursive: true })
  fs.writeFileSync(path.join(web, 'package.json'), '{"dependencies":{}}')
  const data = path.join(dir, 'fleet-v2')
  fs.mkdirSync(data)
  fs.writeFileSync(path.join(data, 'acp-capabilities.json'), '{corrupt')
  const report = JSON.parse(cli(['doctor', '--dsh-home', dir, '--json']))
  assert.deepEqual(report.checks.map(c => c.id), ids)
  assert.equal(report.ok, true)
  assert.equal(report.version, '0.6.0')
  assert.equal(typeof report.checkedAt, 'number')
  assert.equal(report.overall, 'warn')
  for (const status of ['pass', 'warn', 'fail']) assert.equal(report.summary[status], report.checks.filter(c => c.status === status).length)
  for (const c of report.checks) {
    assert.equal(typeof c.label, 'string')
    assert.equal(typeof c.detail, 'string')
    assert.ok(c.fix === null || typeof c.fix === 'string')
  }
  assert.deepEqual(fs.readdirSync(data), ['acp-capabilities.json'])
  cli(['install'])
  assert.match(cli(['doctor']), /PASS\s+DSH web profile/)
  const broken = await runDoctor({ dshHome: dir, rootDir: dir, herdr: { socketPath: path.join(dir, 'absent') } })
  assert.equal(broken.checks.find(c => c.id === 'bundle').status, 'fail')
})

test('doctor reports full readiness and identifies an outdated hook from read-only Herdr RPC replies', async t => {
  const { dir } = fixture(t)
  const socketPath = path.join(dir, 'mock.sock')
  fs.writeFileSync(socketPath, '') // transport checks availability before opening a connection
  const web = path.join(dir, 'profiles/web')
  fs.mkdirSync(web, { recursive: true })
  fs.writeFileSync(path.join(web, 'package.json'), JSON.stringify({ dependencies: { 'dsh-fleet': 'link:' + root } }))
  for (const [binary, args] of [['git', '--version'], ['gh', 'auth status']]) {
    fs.writeFileSync(path.join(dir, binary), `#!${process.execPath}\nif (process.argv.slice(2).join(' ') !== ${JSON.stringify(args)}) process.exit(1); console.log('ready')\n`, { mode: 0o700 })
  }
  setEnv(t, 'PATH', dir + path.delimiter + process.env.PATH)
  setEnv(t, 'DSH_FLEET_LICENSE_KEY', '')
  const integrations = ['antigravity-cli', 'claude', 'codex', 'opencode', 'pi', 'cursor'].map(label => ({ label, state: 'current' }))
  const calls = []
  t.mock.method(net, 'createConnection', actual => {
    assert.equal(actual, socketPath)
    const socket = new EventEmitter()
    socket.destroy = () => {}
    socket.write = line => {
      const { id, method } = JSON.parse(line)
      calls.push(method)
      const result = method === 'session.snapshot' ? { snapshot: { workspaces: [] } } : { integrations }
      socket.emit('data', Buffer.from(JSON.stringify({ id, result }) + '\n'))
    }
    queueMicrotask(() => socket.emit('connect'))
    return socket
  })
  const opts = { dshHome: dir, herdr: { socketPath }, acp: { listPresets: () => [{ id: 'agy-acp', installed: true }] } }
  const ready = await runDoctor(opts)
  assert.deepEqual(ready.summary, { pass: 8, warn: 0, fail: 0 })
  assert.equal(ready.overall, 'pass')
  assert.deepEqual(calls, ['session.snapshot', 'integration.list'])
  integrations[2].state = 'outdated'
  const warn = await runDoctor(opts)
  assert.equal(warn.overall, 'warn')
  assert.equal(warn.checks[4].detail, '5/6 current')
  assert.equal(warn.checks[4].fix, 'herdr integration install codex')
})

test('license CLI activates, verifies offline, reports masked status, and clears its isolated store', t => {
  const { dir, cli } = fixture(t)
  const signed = token({ tier: 'team', seats: 5 })
  const data = path.join(dir, 'fleet-v2')
  const command = (args, status = 0) => JSON.parse(cli(['license', ...args, '--dsh-home', dir], status))
  assert.equal(command(['verify', signed]).valid, true)
  assert.equal(command(['verify', 'broken'], 1).status, 'invalid')
  assert.equal(fs.existsSync(data), false)
  assert.equal(command(['status']).source, 'none')
  const active = command(['activate', signed])
  assert.equal(active.source, 'file')
  assert.equal(active.seats, 5)
  assert.ok(!JSON.stringify(active).includes(signed))
  cli(['license', 'activate', 'broken'], 1)
  assert.deepEqual(command(['status']), active)
  assert.equal(command(['clear']).tier, 'community')
  assert.equal(fs.existsSync(path.join(data, 'license.json')), false)
})
