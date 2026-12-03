import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = new URL('../', import.meta.url)
const tokens = fs.readFileSync(new URL('src/ui/styles/00-tokens.css', root), 'utf8')

/** Split a rule body into { --prop: value } (semicolons inside parentheses/strings do not split). */
function declarations(body) {
  const out = {}
  let depth = 0
  let start = 0
  const push = (end) => {
    const raw = body.slice(start, end)
    const m = /^\s*(--[\w-]+)\s*:\s*([\s\S]*?)\s*$/.exec(raw)
    if (m) out[m[1]] = m[2]
  }
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '(') depth += 1
    else if (body[i] === ')') depth -= 1
    else if (body[i] === ';' && depth === 0) { push(i); start = i + 1 }
  }
  push(body.length)
  return out
}

/** Every flat rule `selector{--custom:props}` (custom-property scopes never nest). */
function scopesDefining(prop) {
  const out = []
  for (const m of tokens.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = declarations(m[2])
    if (prop in decls) out.push({ selector: m[1].trim(), decls })
  }
  return out
}

const SURFACES = ['panel', 'sheet', 'popover']

test('the three opaque -solid surface tokens are defined in the base root scope and every theme scope', () => {
  const base = scopesDefining('--fl-bg-panel').find((s) => s.selector === '.dsh-fleet-root,[data-fl-portal]' && !s.decls['--fl-bg-panel'].startsWith('var('))
  assert.ok(base, 'base root scope not found')
  for (const name of SURFACES) assert.ok(base.decls[`--fl-bg-${name}-solid`], `base root scope must define --fl-bg-${name}-solid`)

  // base light + OS-dark media + explicit dark + explicit light
  const scopes = scopesDefining('--fl-bg-panel').filter((s) => !s.decls['--fl-bg-panel'].startsWith('var('))
  assert.equal(scopes.length, 4, 'expected base, prefers-color-scheme dark, explicit dark and explicit light scopes')
  for (const scope of scopes) {
    for (const name of SURFACES) {
      assert.equal(
        scope.decls[`--fl-bg-${name}-solid`],
        scope.decls[`--fl-bg-${name}`],
        `${scope.selector.slice(0, 60)}: --fl-bg-${name}-solid must equal --fl-bg-${name} (an opaque surface cannot drift from its palette value)`,
      )
    }
  }
})

test('there is a single accent blue: --fl-accent follows --fleet-accent in light scopes and matches it in dark scopes', () => {
  const scopes = scopesDefining('--fl-accent')
  assert.equal(scopes.length, 4)
  for (const scope of scopes) {
    const fl = scope.decls['--fl-accent']
    const fleet = scope.decls['--fleet-accent']
    if (fleet === undefined) continue // scope that does not restate --fleet-accent inherits both from the base scope
    const aliased = /^var\(--fleet-accent,\s*#[0-9a-f]{3,8}\)$/i.test(fl)
    assert.ok(aliased || fl === fleet, `${scope.selector.slice(0, 60)}: --fl-accent (${fl}) and --fleet-accent (${fleet}) must be one color`)
  }
  const base = scopes.find((s) => s.selector === '.dsh-fleet-root,[data-fl-portal]')
  assert.match(base.decls['--fl-accent'], /^var\(--fleet-accent,#[0-9a-f]{3,8}\)$/i, 'base --fl-accent resolves through --fleet-accent with a literal fallback')
  // V26: the owner's visual baseline is Apple system blue (#007AFF light / #0A84FF dark), not the host's #3964fe.
  assert.equal(base.decls['--fleet-accent'], '#007aff', '--fleet-accent is Apple system blue in light')
})

test('the type scale is defined once in the base root scope', () => {
  const scale = { '--fl-fs-11': '11px', '--fl-fs-12': '12px', '--fl-fs-13': '13px', '--fl-fs-14': '14px', '--fl-fs-16': '16px', '--fl-fs-20': '20px' }
  const base = scopesDefining('--fl-fs-11')
  assert.equal(base.length, 1)
  assert.equal(base[0].selector, '.dsh-fleet-root,[data-fl-portal]')
  for (const [prop, value] of Object.entries(scale)) assert.equal(base[0].decls[prop], value, prop)
})

test('no source file references the never-defined --dsh-fleet-* custom-property namespace', () => {
  const hits = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(js|jsx|css)$/.test(entry.name) && /--dsh-fleet-/.test(fs.readFileSync(full, 'utf8'))) hits.push(path.relative(new URL('.', root).pathname, full))
    }
  }
  walk(new URL('src/', root).pathname)
  assert.deepEqual(hits, [], '--dsh-fleet-* is not a defined namespace: use --fleet-* / --fl-* tokens (an undefined var() silently falls back to its light literal)')
})
