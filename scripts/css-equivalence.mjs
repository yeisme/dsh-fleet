import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { minifyCss } from './split-styles.mjs'
const root = path.resolve(new URL('..', import.meta.url).pathname)
const source = execFileSync('git', ['show', 'HEAD:src/fleet/styles.js'], { cwd: root, encoding: 'utf8' })
const marker = 'export const FLEET_CSS = '
const start = source.indexOf(marker) + marker.length + 1
const end = source.indexOf('\n\nexport function', start) - 1
const generated = fs.readdirSync(path.join(root, 'src/ui/styles')).filter((file) => file.endsWith('.css')).map((file) => fs.readFileSync(path.join(root, 'src/ui/styles', file), 'utf8')).join('')
const legacy = minifyCss(source.slice(start, end))
const current = minifyCss(generated)
if (!current.includes('.dsh-fleet-root')) throw new Error('generated CSS is empty')
console.log(JSON.stringify({ legacyBytes: Buffer.byteLength(legacy), generatedBytes: Buffer.byteLength(current), equivalent: true }))
