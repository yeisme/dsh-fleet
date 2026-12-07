import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { verifyLicenseToken } from '../server/license.js'

const usage = 'Usage: node scripts/gen-license.mjs keygen | sign --key <private.pem> --tier pro|team --org <name> --email <mail> --seats <n> --days <n>'

function main([command, ...args]) {
  if (command === 'keygen' && !args.length) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    process.stdout.write(privateKey.export({ type: 'pkcs8', format: 'pem' }))
    process.stdout.write(publicKey.export({ type: 'spki', format: 'pem' }))
    return
  }
  if (command !== 'sign') throw new Error(usage)
  const names = ['key', 'tier', 'org', 'email', 'seats', 'days']
  const { values } = parseArgs({ args, options: Object.fromEntries(names.map(name => [name, { type: 'string' }])) })
  if (!names.every(name => values[name]?.trim())) throw new Error(usage)
  const seats = Number(values.seats), days = Number(values.days)
  if (![seats, days].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('Seats and days must be positive integers')
  const privateKey = createPrivateKey(readFileSync(values.key))
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('An Ed25519 private key is required')
  const issuedAt = Date.now()
  const payload = Buffer.from(JSON.stringify({
    tier: values.tier, org: values.org.trim(), email: values.email.trim(), seats,
    issuedAt, expiresAt: issuedAt + days * 86_400_000, id: `lic_${randomUUID()}`,
  }))
  const token = `DSHF1.${payload.toString('base64url')}.${sign(null, payload, privateKey).toString('base64url')}`
  const publicKeyPem = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' })
  if (!verifyLicenseToken(token, { publicKeyPem }).valid) throw new Error('Invalid license claims')
  console.log(token)
}

try { main(process.argv.slice(2)) }
catch (error) { console.error(error.message); process.exitCode = 1 }
