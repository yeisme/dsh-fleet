import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const root = path.resolve(new URL('..', import.meta.url).pathname)
const config = JSON.parse(fs.readFileSync(path.join(root, 'scripts/ownership.json'), 'utf8'))
const args = process.argv.slice(2)
const value = (name) => args[args.indexOf(name) + 1]

const matches = (file, pattern) => {
  const parts = pattern
    .split('**')
    .map((part) => part.split('*').map((chunk) => chunk.replace(/[.+^()|[\]\\]/g, '\\$&')).join('[^/]*'))
    .join('.*')
  return new RegExp('^' + parts + '$').test(file)
}

if (args.includes('--check-disjoint')) {
  const entries = Object.entries(config.lanes)
  const overlaps = []
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      for (const a of entries[i][1].write) {
        for (const b of entries[j][1].write) {
          if (a === b || matches(a.replace(/\*\*$/, 'x'), b) || matches(b.replace(/\*\*$/, 'x'), a)) {
            overlaps.push([entries[i][0], entries[j][0], a, b])
          }
        }
      }
    }
  }
  const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter(Boolean)
  for (const file of tracked) {
    if (config.generated.includes(file)) continue
    const owners = entries.filter(([, spec]) => spec.write.some((pat) => matches(file, pat))).map(([name]) => name)
    if (owners.length > 1) overlaps.push(['file-conflict', owners.join('+'), file])
  }
  console.log(JSON.stringify({ ok: overlaps.length === 0, overlaps }))
  process.exitCode = overlaps.length ? 1 : 0
} else {
  const lane = value('--lane')
  const base = value('--base')
  if (!lane || !base || !config.lanes[lane]) throw new Error('usage: --lane <LANE> --base <REF>')
  const text = execFileSync('git', ['diff', '--name-only', base + '...HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  const changed = text ? text.split('\n') : []
  const allowed = config.lanes[lane].write.concat(config.generated)
  const violations = changed.filter((file) => !allowed.some((pattern) => matches(file, pattern)))
  console.log(JSON.stringify({ lane, base, changed, violations }))
  process.exitCode = violations.length ? 1 : 0
}
