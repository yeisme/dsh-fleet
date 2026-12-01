import { before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'

const STYLES_DIR = join(ROOT, 'src/ui/styles')
const TOKENS_CSS_PATH = join(STYLES_DIR, '00-tokens.css')
const MOTION_CSS_PATH = join(STYLES_DIR, '02-motion.css')
const PRIMITIVES_CSS_PATH = join(STYLES_DIR, '03-primitives.css')
const ICONS_SOURCE_PATH = join(ROOT, 'src/ui/primitives/icons.jsx')

const BANNED_CHROME_VIOLETS = /#(?:af52de|bf5af2|5856d6|5e5ce6|8b5cf6)\b/i

function makeRenderSeeds() {
  const react = permissiveReact()
  react.useRef = (initial) => ({ current: initial })
  const makeEl = (type, props) => ({ $$: 'el', type, props: props ?? {} })
  return {
    ...Object.fromEntries(SEEDS.map((spec) => [spec, {}])),
    react,
    'react/jsx-runtime': {
      jsx: makeEl,
      jsxs: makeEl,
      Fragment: Symbol.for('react.fragment'),
    },
  }
}

function renderTree(node, depth = 0) {
  if (depth > 20 || node == null || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((child) => renderTree(child, depth + 1))
  if (typeof node.type === 'function') return renderTree(node.type(node.props ?? {}), depth + 1)
  const children = node.props?.children
  if (children === undefined) return node
  return { ...node, props: { ...node.props, children: renderTree(children, depth + 1) } }
}

describe('V15 Pillar 1 — Unified Design Tokens & Anti-Violet Chrome', () => {
  const tokensCss = readFileSync(TOKENS_CSS_PATH, 'utf8')
  const primitivesCss = readFileSync(PRIMITIVES_CSS_PATH, 'utf8')

  it('defines unified radius, hairline, and light/dark inset-top highlight tokens', () => {
    for (const token of [
      '--fl-r-sm:6px',
      '--fl-r-md:8px',
      '--fl-r-lg:12px',
      '--fl-hairline:1px',
      '--fl-inset-top:none',
      '--fl-inset-top:inset 0 1px 0 rgba(255,255,255,.05)',
    ]) {
      assert.ok(tokensCss.includes(token), `00-tokens.css missing ${token}`)
    }
  })

  it('eliminates banned violet/lavender hexes from UI chrome while preserving terminal/syntax semantics', () => {
    assert.equal(
      BANNED_CHROME_VIOLETS.test(tokensCss),
      false,
      '00-tokens.css must not contain banned violet/indigo chrome hexes',
    )
    assert.ok(tokensCss.includes('--fl-tone-stalled:#d97706'), 'light --fl-tone-stalled should be warm amber')
    assert.ok(tokensCss.includes('--fl-tone-stalled:#ff9f0a'), 'dark --fl-tone-stalled should be amber')
    assert.ok(tokensCss.includes('--fl-tone-handoff:#0891b2'), 'light --fl-tone-handoff should be teal/cobalt')
    assert.ok(tokensCss.includes('--fl-tone-handoff:#38bdf8'), 'dark --fl-tone-handoff should be sky/teal')
    assert.ok(tokensCss.includes('--fleet-chart-tools:var(--dsw-alias-chart-tools,#0891b2)'))
    assert.ok(tokensCss.includes('--fleet-chart-tools:#38bdf8'))
    assert.ok(tokensCss.includes('--fleet-chart-sys:var(--dsw-alias-chart-system,#475569)'))
    assert.ok(tokensCss.includes('--fleet-chart-sys:#94a3b8'))

    // Preserve terminal ANSI magenta & code syntax attribute semantics
    assert.ok(tokensCss.includes('--fleet-ansi-magenta:#8250df'), 'ANSI magenta must stay intact')
    assert.ok(tokensCss.includes('--fleet-syn-attr:#8250df'), 'Syntax attr must stay intact')
  })

  it('enforces exact 13 CSS files, <= 220,160 B budget, zero backdrop-filter, and --dsw-* only in 00-tokens.css', () => {
    const cssFiles = readdirSync(STYLES_DIR).filter((f) => f.endsWith('.css')).sort()
    assert.equal(cssFiles.length, 13, `expected exact 13 CSS files, found ${cssFiles.length}`)

    let totalBytes = 0
    for (const file of cssFiles) {
      const full = join(STYLES_DIR, file)
      totalBytes += statSync(full).size
      const text = readFileSync(full, 'utf8')
      assert.equal(/backdrop-?filter/i.test(text), false, `${file} must not contain backdrop-filter`)
      if (file !== '00-tokens.css') {
        assert.equal(text.includes('--dsw-'), false, `${file} must not reference --dsw-* tokens`)
      }
    }
    assert.ok(totalBytes <= 220160, `CSS total ${totalBytes} B exceeds 220,160 B budget`)
  })

  it('keeps 03-primitives.css icon-tile styling restrained with neutral ground and hairline border', () => {
    assert.match(primitivesCss, /\.dsh-fleet-icon-tile\s*\{/)
    assert.match(primitivesCss, /background:\s*var\(--fl-bg-sheet\)/)
    assert.match(primitivesCss, /border:\s*var\(--fl-hairline,\s*1px\)\s+solid\s+var\(--fl-edge\)/)
    assert.equal(BANNED_CHROME_VIOLETS.test(primitivesCss), false)
  })
})

describe('V15 Pillar 2 — Tactile Motion Layer (02-motion.css)', () => {
  const motionCss = readFileSync(MOTION_CSS_PATH, 'utf8')

  it('declares taste-skill motion tokens within size target (~2.0-3.2 KiB)', () => {
    const bytes = Buffer.byteLength(motionCss, 'utf8')
    assert.ok(bytes >= 1800 && bytes <= 3200, `02-motion.css size (${bytes} B) outside expected range`)
    for (const pattern of [
      /--m-in:\s*150ms/,
      /--m-out:\s*120ms/,
      /--m-press:\s*90ms/,
      /--m-panel:\s*180ms/,
      /--m-ease:\s*cubic-bezier\(\.2,\s*\.8,\s*\.2,\s*1\)/,
      /--m-ease-enter:\s*cubic-bezier\(\.22,\s*1,\s*\.36,\s*1\)/,
    ]) {
      assert.match(motionCss, pattern, `02-motion.css missing ${pattern}`)
    }
  })

  it('guards hover/press behind fine-pointer media query with zero tilt, bounce, or layout-property transitions', () => {
    assert.match(motionCss, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)/)
    assert.ok(motionCss.includes('translateY(-0.5px)'), 'buttons should lift -0.5px on fine-pointer hover')
    assert.ok(motionCss.includes('translateY(1px) scale(0.985)'), 'buttons should press 1px + scale(0.985)')
    assert.ok(motionCss.includes('translateY(-1px)'), 'interactive cards should lift -1px on hover')

    // Anti-slop: no 3D tilt, no bounce, no layout-property transitions
    assert.equal(/rotate[XY]\(|perspective\(/i.test(motionCss), false, 'must not use 3D tilt')
    assert.equal(/bounce|elastic/i.test(motionCss), false, 'must not use bounce easing')
    const transitionDecls = [...motionCss.matchAll(/transition\s*:([^;}]+)[;}]/gi)].map((m) => m[1])
    assert.ok(transitionDecls.length >= 3, 'must declare compositor-safe transitions')
    for (const decl of transitionDecls) {
      assert.equal(
        /\b(?:all|width|height|top|left|right|bottom|padding|margin)\b/i.test(decl),
        false,
        `transition must not animate layout properties: ${decl}`,
      )
    }
  })

  it('provides 180ms popover entrance, instant focus-visible ring, calmer 3.2s dot, and complete reduced-motion rest', () => {
    assert.ok(motionCss.includes('@keyframes dsh-fl-pop'))
    assert.ok(motionCss.includes('translateY(4px)'))
    for (const selector of [
      '.dsh-fleet-menu-surface',
      '.dsh-fleet-mention-menu',
      '.dsh-fleet-palette-surface',
      '.dsh-fleet-approval-modal',
      '.dsh-fleet-apple-select-popover',
      '.dsh-fleet-topbar-overflow',
      '.topology-fly-palette',
    ]) {
      assert.ok(motionCss.includes(selector), `02-motion.css missing popover entrance for ${selector}`)
    }

    assert.match(motionCss, /outline:\s*2px solid var\(--fl-accent\)/)
    assert.match(motionCss, /outline-offset:\s*2px/)
    assert.match(motionCss, /transition-delay:\s*0ms/)
    assert.match(motionCss, /3\.2s ease-in-out infinite/, 'working dot should use calmer 3.2s breath')
    assert.match(motionCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
    assert.match(motionCss, /animation:\s*none\s*!important/)
    assert.match(motionCss, /transition:\s*none\s*!important/)
  })
})

describe('V15 Icons — Restrained IconTile & Authentic Brand AgentGlyph', { skip: !hasBun && 'bun is not installed' }, () => {
  let icons

  before(() => {
    const built = build(['--entry', ICONS_SOURCE_PATH, '--no-legacy'])
    assert.equal(built.status, 0, built.stderr)
    icons = simulateLoader(built.code, makeRenderSeeds(), { fileName: 'v15-icons.bundle.js' }).plugin
  })

  it('renders IconTile with neutral hairline surface and zero violet candy backgrounds across all tones', () => {
    const tones = ['blue', 'indigo', 'teal', 'emerald', 'amber', 'coral', 'violet', 'slate']
    for (const tone of tones) {
      const tree = renderTree({ type: icons.IconTile, props: { tone, icon: icons.IconCpu, size: 22 } })
      assert.equal(tree.type, 'span')
      assert.equal(tree.props['data-tone'], tone)
      assert.match(tree.props.className, new RegExp(`dsh-fleet-icon-tile--${tone}`))
      const bg = String(tree.props.style?.background || '')
      const color = String(tree.props.style?.color || '')
      const border = String(tree.props.style?.border || '')
      assert.equal(bg.includes('linear-gradient'), false, `IconTile(${tone}) must not use candy gradient`)
      assert.ok(bg.includes('--fl-bg-sheet'), `IconTile(${tone}) should use neutral surface ground`)
      assert.ok(border.includes('--fl-hairline'), `IconTile(${tone}) should use hairline border`)
      assert.equal(BANNED_CHROME_VIOLETS.test(color), false, `IconTile(${tone}) color must not be banned violet: ${color}`)
      assert.equal(BANNED_CHROME_VIOLETS.test(bg), false, `IconTile(${tone}) bg must not be banned violet: ${bg}`)
    }
  })

  it('preserves AgentGlyph authentic brand marks with data-agent-glyph exemption attribute', () => {
    for (const [input, normalized] of [
      ['claude-code', 'claude'],
      ['codex', 'codex'],
      ['antigravity', 'agy'],
      ['opencode', 'opencode'],
      ['gemini-cli', 'gemini'],
      ['deepseek', 'dsh'],
    ]) {
      const tree = renderTree({ type: icons.AgentGlyph, props: { kind: input, size: 16 } })
      assert.equal(tree.type, 'svg')
      assert.equal(tree.props['data-agent-glyph'], normalized)
      assert.match(tree.props.style.color, /^#[0-9A-Fa-f]{6}$/)
    }
  })
})
