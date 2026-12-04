import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { lintVisibleCopy } from '../scripts/taste-gate.mjs'
import { scanText } from './helpers/hard-rules.mjs'
import { ROOT } from './helpers/bun-build.mjs'

/*
 * V26 Lane 1C source-level guards for 「节点与引擎」: things that must stay true of the code itself, whatever the
 * markup looks like. Behaviour is covered by v26-nodes-views.test.mjs (rendered) and v26-nodes-model.test.mjs (pure).
 */

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
  const rel = path.join(dir, entry.name)
  return entry.isDirectory() ? walk(rel) : (/\.(?:js|jsx)$/.test(entry.name) ? [rel] : [])
})

const FEATURE_FILES = walk('src/features/connections')
const SECTION_FILES = {
  nodes: 'src/features/connections/sections/nodes/index.jsx',
  acp: 'src/features/connections/sections/acp/index.jsx',
  workspaceSync: 'src/features/connections/sections/workspace-sync/index.jsx',
  toolchain: 'src/features/connections/sections/toolchain/index.jsx',
}
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u

test('the feature directory has the new section and no leftover Herdr daemon section', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'src/features/connections/sections/herdr')), false)
  for (const rel of Object.values(SECTION_FILES)) assert.ok(FEATURE_FILES.includes(rel), rel)
  assert.ok(!FEATURE_FILES.some((rel) => rel.includes(`${path.sep}herdr${path.sep}`)))
  assert.doesNotMatch(read('src/features/connections/connections-view.jsx'), /HerdrSection|fallbackSessions|SshSection/)
})

test('no button is wired to a method that no transport implements', () => {
  const dead = ['setHerdrSessionIncluded', 'getHerdrSessions', 'resetMachinePool']
  for (const rel of FEATURE_FILES) {
    const src = read(rel)
    for (const name of dead) assert.equal(src.includes(name), false, `${rel} must not reference ${name}`)
  }
  // the SDK facade lists them, no adapter implements them: that is exactly why the UI must not call them
  const facade = read('src/sdk/domains/machines.js')
  const adapters = read('src/sdk/adapters/http.js') + read('src/sdk/adapters/fixture.js')
  assert.ok(facade.includes('setHerdrSessionIncluded'))
  assert.equal(/async\s+setHerdrSessionIncluded\s*\(/.test(adapters), false, 'if an adapter ever implements this, wire the button up deliberately and update this test')
  assert.equal(/async\s+applyBlueprint\s*\(/.test(adapters), false, 'if an adapter implements applyBlueprint, the blueprint note stays correct automatically (capability detection)')
})

test('every machine action is gated on adapter capability detection', () => {
  const src = read(SECTION_FILES.nodes)
  assert.match(src, /hasClientMethod\(api, 'machines', name\)/)
  for (const method of ['toggleMachine', 'diagnoseMachine', 'addMachine', 'removeMachine', 'getSshConfig']) {
    assert.match(src, new RegExp(`has\\('${method}'\\)`), `${method} must be capability-gated`)
  }
  assert.match(src, /reconnectMachine/)
  const view = read('src/features/connections/connections-view.jsx')
  assert.match(view, /hasClientMethod\(client, 'blueprints', 'applyBlueprint'\)/)
  assert.match(view, /hasClientMethod\(client, 'cicd', 'probeToolchain'\)/)
})

test('machines come from the `machines` field of /machines, never the old `sessions` key', () => {
  const view = read('src/features/connections/connections-view.jsx')
  assert.match(view, /machineData\.machines/)
  assert.equal(/unwrapItems\(machineResource\.data, \['sessions'\]\)/.test(view), false)
  assert.equal(view.includes('本机 default'), false, 'the fabricated local row is gone')
})

test('repo hard rules hold for every file in the feature (no emoji, <select>, backdrop-filter, route literals, raw network)', () => {
  for (const rel of FEATURE_FILES) {
    const src = read(rel)
    assert.deepEqual(scanText(src), [], `${rel}: hard-rule violations`)
    assert.equal(EMOJI.test(src), false, `${rel}: UI emoji`)
    assert.doesNotMatch(src, /<select\b/i, `${rel}: native <select>`)
    assert.doesNotMatch(src, /backdrop-?filter|backdropFilter/i, `${rel}: backdrop-filter`)
    assert.doesNotMatch(src, /\bfetch\s*\(/, `${rel}: bare fetch`)
    assert.doesNotMatch(src, /\bEventSource\b/, `${rel}: EventSource`)
    assert.doesNotMatch(src, /\/plugin\/fleet\//, `${rel}: route literal`)
    assert.equal(src.includes('--dsw-'), false, `${rel}: --dsw-*`)
    assert.deepEqual(lintVisibleCopy(src).violations, [], `${rel}: banned copy`)
  }
})

test('the feature only imports from itself and shared layers (never another feature, never lib/)', () => {
  for (const rel of FEATURE_FILES) {
    const specifiers = [...read(rel).matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1])
    for (const specifier of specifiers) {
      if (!specifier.startsWith('.')) continue
      const resolved = path.normalize(path.join(path.dirname(rel), specifier))
      assert.equal(/^src[\\/]features[\\/]/.test(resolved) && !resolved.startsWith(path.join('src', 'features', 'connections')), false, `${rel} imports another feature: ${specifier}`)
      assert.equal(/(^|[\\/])lib[\\/]/.test(resolved), false, `${rel} imports backend code: ${specifier}`)
    }
  }
})

test('internal protocol flags are never user-facing copy', () => {
  for (const rel of FEATURE_FILES) {
    for (const [index, line] of read(rel).split('\n').entries()) {
      if (/confirm:\s*true/.test(line)) {
        assert.equal(/[一-鿿]/.test(line), false, `${rel}:${index + 1} mentions confirm: true in a line with Chinese copy`)
      }
    }
  }
  const acp = read(SECTION_FILES.acp)
  assert.equal(/>[^<{]*confirm:\s*true[^<}]*</.test(acp), false)
})

test('at most one primary (blue filled) button per section', () => {
  for (const [name, rel] of Object.entries(SECTION_FILES)) {
    const count = (read(rel).match(/className="connections-primary"/g) || []).length
    assert.equal(count, 1, `${name}: exactly one primary button definition (conditional states never show two)`)
  }
  assert.equal((read('src/features/connections/sections/workspace-sync/workspace-manager.jsx').match(/connections-primary/g) || []).length, 0, 'the workspace manager has no primary buttons')
})

test('inline styles were moved into the stylesheet in the parts this change touched', () => {
  const counts = Object.fromEntries(FEATURE_FILES.map((rel) => [rel, (read(rel).match(/\bstyle=\{\{/g) || []).length]))
  // before: workspace-manager 79, acp 15, workspace-sync 7
  for (const [rel, count] of Object.entries(counts)) assert.equal(count, 0, `${rel} has ${count} inline style block(s)`)
})

test('tag colours come from the --fl-tag-* tokens: no hex table, swatches ride on the chip data-color rules', () => {
  const manager = read('src/features/connections/sections/workspace-sync/workspace-manager.jsx')
  assert.equal(manager.includes('TAG_SWATCH_HEX'), false)
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(manager), false, 'no hex colours in the manager')
  assert.match(manager, /fl-tag-chip fl-ws-dot/)
  const primitives = read('src/ui/styles/03-primitives.css')
  const store = read('src/bridge/fleet-bridge-store.js')
  const colors = store.match(/TAG_COLORS = Object\.freeze\(\[([^\]]+)\]/)[1].split(',').map((c) => c.replace(/['\s]/g, ''))
  assert.equal(colors.length, 8)
  for (const color of colors) {
    assert.match(primitives, new RegExp(`\\[data-color=${color}\\]\\{[^}]*--fl-tag-${color}-fg`), `data-color=${color} rule uses the token`)
  }
  const css = read('src/ui/styles/13-connections.css')
  assert.match(css, /\.fl-ws-dot\.fl-tag-chip\{[^}]*background:currentColor/)
})

test('stylesheet stays within the lane budget: 13 files, +6,000 B at most over the V26 Phase 0 file, repo cap respected', () => {
  const dir = path.join(ROOT, 'src/ui/styles')
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.css'))
  assert.equal(files.length, 13)
  const size = fs.statSync(path.join(dir, '13-connections.css')).size
  const BASELINE = 6_886 // 13-connections.css at the start of this lane
  assert.ok(size - BASELINE <= 6_000, `13-connections.css grew by ${size - BASELINE} B (lane budget 6,000 B)`)
  const total = files.reduce((sum, f) => sum + fs.statSync(path.join(dir, f)).size, 0)
  assert.ok(total <= 182_000, `total CSS ${total} B (repo cap, see test/css-budget.test.mjs)`)
  const css = read('src/ui/styles/13-connections.css')
  assert.equal(css.includes('backdrop-filter'), false)
  assert.equal(css.includes('--dsw-'), false)
  // the grouped hairline rule other tests pin, and the shared states this lane added
  assert.match(css, /\.connections-group>\.connections-row\{[^}]*border-bottom:1px solid var\(--fl-edge\)/)
  for (const selector of ['.connections-skel', '.connections-callout--error', '.connections-chip--on', '.connections-end', '.fl-ws-row', '.fl-ws-main', '.nodes-table', '.acp-history']) {
    assert.ok(css.includes(selector), `${selector} must be defined`)
  }
})

test('every lane-prefixed class used in the markup has a rule (typo guard); hook-only classes are listed explicitly', () => {
  const css = read('src/ui/styles/13-connections.css')
  const used = new Set()
  for (const rel of FEATURE_FILES) {
    // data-* names and import paths are not classes: the lookbehind drops `data-nodes-list`, the lookahead drops `./nodes-model.js`
    for (const match of read(rel).matchAll(/(?<![\w-])((?:fl-ws|nodes|acp|bp|ws)-[a-z0-9]+(?:-[a-z0-9]+)*)(?![a-z0-9-]*\.jsx?)/g)) used.add(match[1])
  }
  // classes that exist only as stable DOM hooks (their layout comes from shared utility classes on the same element)
  const hookOnly = new Set(['fl-ws-launch', 'fl-ws-list', 'fl-ws-tag-lib', 'fl-ws-tag-popover', 'fl-ws-tagbar', 'fl-ws-toolbar', 'nodes-add', 'nodes-import', 'acp-history-copy'])
  const missing = [...used].filter((name) => !hookOnly.has(name) && !new RegExp(`\\.${name}(?![a-z0-9-])`).test(css))
  assert.deepEqual(missing, [], 'classes used in markup but missing from 13-connections.css')
  assert.ok(used.size >= 40, `the scan found ${used.size} lane classes; the extraction regex must keep working`)
})

test('dev-mode key and defaults match the fleet page, and the hub keeps the deep-link surface', () => {
  const model = read('src/features/connections/model.js')
  const page = read('src/app/fleet-view-impl.jsx')
  const key = (src) => src.match(/DEV_MODE_STORAGE_KEY = '([^']+)'/)[1]
  assert.equal(key(model), key(page), 'one dev-mode switch for the whole fleet UI')
  const view = read('src/features/connections/connections-view.jsx')
  assert.match(view, /initialSection = 'nodes'/)
  assert.match(view, /extraSections = null/)
  assert.match(view, /normalizeExtraSections/)
  assert.match(read('src/features/connections/sections/workspace-sync/index.jsx'), /isDevModeEnabled\(devMode\)/)
  assert.equal(/\{showDiag && \(/.test(read('src/features/connections/sections/workspace-sync/index.jsx')), true, 'the diagnostics card is wrapped in the dev-mode gate')
})
