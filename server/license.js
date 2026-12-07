import { createPublicKey, verify } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { writeJsonAtomic } from './config.js'

export const DEFAULT_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAouib0DxPiD/9R3Ph7idLxjKhSw/SESaD6bEznyclBFc=
-----END PUBLIC KEY-----`

function community(status = 'community') {
  return { tier: 'community', status, valid: false, org: null, email: null, seats: 1, expiresAt: null, id: null }
}

const nonempty = (value) => typeof value === 'string' && value.trim().length > 0

// DSHF1 signs the exact UTF-8 JSON bytes carried in the middle segment.
export function verifyLicenseToken(token, {
  publicKeyPem = process.env.DSH_FLEET_LICENSE_PUBKEY ?? DEFAULT_PUBLIC_KEY_PEM,
  now = Date.now(),
} = {}) {
  const invalid = community('invalid')
  if (typeof token !== 'string' || token.length > 32_768) return invalid
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== 'DSHF1' || parts[2].length !== 86) return invalid
  try {
    const bytes = Buffer.from(parts[1], 'base64url')
    const signature = Buffer.from(parts[2], 'base64url')
    if (bytes.toString('base64url') !== parts[1] || signature.toString('base64url') !== parts[2]) return invalid
    const key = createPublicKey(publicKeyPem)
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null, bytes, key, signature)) return invalid
    const { tier, org, email, seats, issuedAt, expiresAt, id } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (!['pro', 'team'].includes(tier) || !nonempty(org) || !nonempty(id) ||
        typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) ||
        !Number.isSafeInteger(seats) || seats < 1 ||
        !Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt) ||
        issuedAt < 0 || expiresAt <= issuedAt || !Number.isFinite(+now) || issuedAt > +now) return invalid
    if (expiresAt <= +now) return { ...community('expired'), expiresAt }
    return { tier, status: 'active', valid: true, org, email, seats, expiresAt, id }
  } catch {
    return invalid
  }
}

function statusFor(key, source) {
  const maskedKey = typeof key === 'string' && /^DSHF1\.[\w.-]+[\w-]{4}$/.test(key)
    ? `DSHF1...${key.slice(-4)}` : null
  return { ...verifyLicenseToken(key), source, maskedKey }
}

export function createLicenseStore(dataDir) {
  const filePath = path.join(dataDir, 'license.json')
  function getStatus() {
    if (process.env.DSH_FLEET_LICENSE_KEY) return statusFor(process.env.DSH_FLEET_LICENSE_KEY, 'env')
    try {
      const record = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      return statusFor(record?.key, 'file')
    } catch (error) {
      if (error.code === 'ENOENT') return { ...community(), source: 'none', maskedKey: null }
      return { ...community('invalid'), source: 'file', maskedKey: null }
    }
  }

  function activate(key) {
    const license = verifyLicenseToken(key)
    if (!license.valid) {
      throw Object.assign(new Error(`License is ${license.status}`), { statusCode: 400, code: 'invalid_license' })
    }
    writeJsonAtomic(filePath, { key })
    return getStatus()
  }

  function clear() {
    fs.rmSync(filePath, { force: true })
    return getStatus()
  }
  return { getStatus, activate, clear }
}
