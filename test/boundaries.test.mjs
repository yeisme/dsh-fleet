import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(new URL('..', import.meta.url).pathname)
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const file = path.join(dir, entry.name)
  if (entry.isDirectory()) return walk(file)
  return /\.(?:js|jsx|mjs)$/.test(entry.name) ? [file] : []
})
const relativeFiles = (prefix) => walk(path.join(root, prefix)).map((file) => path.relative(root, file))
const imports = (source) => [...source.matchAll(/(?:import(?:[^'\"]*from\s*)?|export\s*[^'\"]*from\s*|import\s*\()(['\"])([^'\"]+)\1/g)].map((match) => match[2])

test('shared and SDK dependency boundaries are explicit', () => {
  for (const file of relativeFiles('shared')) {
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    assert.equal(imports(source).some((specifier) => specifier.startsWith('node:') || specifier === 'react' || specifier === 'react-dom' || specifier.startsWith('lib/') || specifier.startsWith('src/')), false, file)
  }
  for (const file of relativeFiles('src/sdk')) {
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    assert.equal(imports(source).some((specifier) => /^\.{1,2}\/.*src\/(?:state|ui|features|app)\//.test(specifier)), false, file)
  }
})

test('feature domains do not import one another or backend modules', () => {
  for (const file of relativeFiles('src/features')) {
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    const domain = file.split(path.sep)[2]
    for (const specifier of imports(source)) {
      assert.equal(specifier.includes('/src/features/') && !specifier.includes(`/src/features/${domain}/`), false, `${file}: ${specifier}`)
      assert.equal(/(?:^|\/)lib\//.test(specifier), false, `${file}: ${specifier}`)
    }
  }
})

test('browser source does not import backend modules', () => {
  for (const file of relativeFiles('src')) {
    if (file.startsWith(`src${path.sep}sdk${path.sep}`) || file.startsWith(`src${path.sep}legacy${path.sep}`)) continue
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    for (const specifier of imports(source)) assert.equal(/(?:^|\/)lib\//.test(specifier), false, `${file}: ${specifier}`)
  }
})

test('UI transport boundaries keep network primitives and Fleet routes in SDK', () => {
  const files = relativeFiles('src').filter((file) => !file.startsWith(`src${path.sep}sdk${path.sep}`) && !file.startsWith(`src${path.sep}legacy${path.sep}`))
  const violations = []
  for (const file of files) {
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    if (/\bfetch\s*\(/.test(source)) violations.push(`${file}: fetch`)
    if (/\bEventSource\b/.test(source)) violations.push(`${file}: EventSource`)
    if (/\/plugin\/fleet\//.test(source)) violations.push(`${file}: route literal`)
  }
  assert.deepEqual(violations, [])
})
