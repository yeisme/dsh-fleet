import { before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SEEDS } from '../scripts/seeds.mjs'
import { build, hasBun, ROOT } from './helpers/bun-build.mjs'
import { permissiveReact, simulateLoader } from './helpers/loader-sim.mjs'

const ICONS_SOURCE_PATH = join(ROOT, 'src/ui/primitives/icons.jsx')
const FLEET_ICONS_PATH = join(ROOT, 'src/fleet/icons.jsx')

const REQUIRED_BRANDS = [
  'agy',
  'claude',
  'codex',
  'pi',
  'opencode',
  'bot',
  'gemini',
  'dsh',
  'acp',
  'herdr',
  'shell',
  'cursor',
  'aider',
  'goose',
  'qwen',
]

const REQUIRED_INDUSTRY_ICONS = [
  // Perf / Cache / Concurrency
  'IconCpu',
  'IconMemory',
  'IconCacheHit',
  'IconCacheMiss',
  'IconBolt',
  'IconFlame',
  'IconQueue',
  'IconPulse',
  'IconTimer',
  'IconCircuit',
  'IconWaterfall',
  // Git / CI / Delivery
  'IconGitMerge',
  'IconGitPullRequest',
  'IconGitStash',
  'IconGitTag',
  'IconGitConflict',
  'IconGitCherryPick',
  'IconPipeline',
  'IconCheckCircle',
  'IconXCircle',
  'IconClockAlert',
  // Infra / Protocol / FinOps / UI
  'IconMcp',
  'IconDocker',
  'IconCloud',
  'IconWebhook',
  'IconApi',
  'IconKey',
  'IconFilter',
  'IconEyeOff',
  'IconSync',
  'IconSparkles',
  'IconCoins',
]

const BONUS_INDUSTRY_ICONS = [
  'IconLatency',
  'IconDisk',
  'IconGitCompare',
  'IconContainer',
  'IconShieldAlert',
  'IconDownload',
]

const PRESERVED_LEGACY_ICONS = [
  'IconArrowUp',
  'IconSpinner',
  'IconAt',
  'IconTerminal',
  'IconKeyboard',
  'IconWrap',
  'IconRefresh',
  'IconCopy',
  'IconCheck',
  'IconClose',
  'IconExpand',
  'IconMore',
  'IconAlert',
  'IconChevronDown',
  'IconChevronRight',
  'IconDiff',
  'IconGitBranch',
  'IconFile',
  'IconContext',
  'IconLock',
  'IconUnlock',
  'IconEye',
  'IconTransfer',
  'IconExternal',
  'IconGauge',
  'IconDatabase',
  'IconServer',
  'IconSlash',
  'IconStop',
  'IconArrowDown',
  'IconGitCommit',
  'IconWorktree',
  'IconFit',
  'IconZoom',
  'IconChart',
  'IconSliders',
  'IconPlug',
  'IconWifiOff',
  'IconShield',
  'IconHistory',
  'IconSplit',
  'IconCommand',
  'IconFolder',
  'IconLayout',
  'IconActivity',
  'IconMessage',
  'IconPlay',
  'IconTrash',
  'IconLink',
  'IconCube3D',
  'IconOrbit',
  'IconZap',
  'IconLayers',
  'IconNetwork',
  'IconGlobe',
  'IconCompass',
  'IconMaximize',
  'IconMinimize',
  'IconZoomIn',
  'IconZoomOut',
  'IconTarget',
  'IconWarningTriangle',
  'IconInfoCircle',
  'IconTable',
  'IconBarChart',
  'IconFolderOpen',
  'IconCodeFile',
  'IconBookmark',
  'IconClock',
  'IconPanelRight',
  'IconColumns',
  'IconRadio',
  'IconWorkflow',
  'IconListTree',
  'IconBot',
  'IconEdit',
  'IconPlus',
  'IconSearch',
  'IconSparkleChart',
  'IconSlidersHorizontal',
  'IconTerminalSquare',
  'IconStar',
  'IconPin',
  'IconTile',
  'FileTypeIcon',
  'AgentGlyph',
]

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
  if (typeof node.type === 'function') {
    return renderTree(node.type(node.props ?? {}), depth + 1)
  }
  const children = node.props?.children
  if (children === undefined) return node
  return {
    ...node,
    props: {
      ...node.props,
      children: renderTree(children, depth + 1),
    },
  }
}

function collectTags(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectTags(item, out)
    return out
  }
  if (typeof node.type === 'string') out.push(node)
  if (node.props?.children !== undefined) collectTags(node.props.children, out)
  return out
}

describe('V13 Icon System V2 (static hygiene)', () => {
  const source = readFileSync(ICONS_SOURCE_PATH, 'utf8')

  it('contains zero UI emoji, zero backdrop-filter, zero <select>, and zero bare fetch/EventSource', () => {
    const emojiRe = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u
    assert.equal(emojiRe.test(source), false, 'icons.jsx must contain zero UI emoji')
    assert.equal(/backdrop-?filter/i.test(source), false, 'icons.jsx must contain zero backdrop-filter')
    assert.equal(source.includes('<select'), false, 'icons.jsx must contain zero <select> elements')
    assert.equal(/\bfetch\s*\(/.test(source), false, 'icons.jsx must contain zero bare fetch()')
    assert.equal(/\bEventSource\b/.test(source), false, 'icons.jsx must contain zero EventSource')
  })

  it('contains zero personal home paths', () => {
    const personalPathRe = /\/(?:Users|home)\/[A-Za-z0-9._-]+/
    assert.equal(personalPathRe.test(source), false, 'icons.jsx must not contain personal paths')
  })
})

describe('V13 Icon System V2 (runtime verification)', { skip: !hasBun && 'bun is not installed' }, () => {
  let icons
  let fleetIcons

  before(() => {
    const builtIcons = build(['--entry', ICONS_SOURCE_PATH, '--no-legacy'])
    assert.equal(builtIcons.status, 0, builtIcons.stderr)
    icons = simulateLoader(builtIcons.code, makeRenderSeeds(), { fileName: 'icons.bundle.js' }).plugin

    const builtFleet = build(['--entry', FLEET_ICONS_PATH, '--no-legacy'])
    assert.equal(builtFleet.status, 0, builtFleet.stderr)
    fleetIcons = simulateLoader(builtFleet.code, makeRenderSeeds(), { fileName: 'fleet-icons.bundle.js' }).plugin
  })

  it('exports all 32 required + 6 bonus V13 engineering icons from both icons.jsx and fleet/icons.jsx', () => {
    const allV13 = [...REQUIRED_INDUSTRY_ICONS, ...BONUS_INDUSTRY_ICONS]
    assert.ok(allV13.length >= 32, 'must provide at least 32 industry icons')

    for (const name of allV13) {
      assert.equal(typeof icons[name], 'function', `icons.jsx missing ${name}`)
      assert.equal(typeof fleetIcons[name], 'function', `src/fleet/icons.jsx missing re-export ${name}`)

      const tree = renderTree({ type: icons[name], props: { size: 14 } })
      assert.equal(tree.type, 'svg', `${name} should render an <svg>`)
      assert.equal(tree.props.viewBox, '0 0 16 16', `${name} must use a 16x16 viewBox`)
      assert.equal(tree.props.strokeLinecap, 'round', `${name} must use round strokeLinecap`)
      assert.equal(tree.props.strokeLinejoin, 'round', `${name} must use round strokeLinejoin`)
      const sw = Number(tree.props.strokeWidth)
      assert.ok(sw >= 1.5 && sw <= 1.7, `${name} strokeWidth (${sw}) must be within 1.5-1.7`)

      const primitives = collectTags(tree).filter((el) =>
        ['path', 'circle', 'rect', 'ellipse', 'line', 'polygon', 'polyline'].includes(el.type),
      )
      assert.ok(primitives.length > 0, `${name} must render vector primitives`)
    }
  })

  it('preserves 100% of V1-V8 legacy icon exports', () => {
    for (const name of PRESERVED_LEGACY_ICONS) {
      assert.equal(typeof icons[name], 'function', `missing preserved export ${name}`)
    }
  })

  it('expands AgentGlyph to 15 canonical brands with AGENT_GLYPH_KINDS and pixel-crisp 13px rendering', () => {
    assert.ok(Array.isArray(icons.AGENT_GLYPH_KINDS), 'AGENT_GLYPH_KINDS must be exported as an array')
    assert.ok(icons.AGENT_GLYPH_KINDS.length >= 14, `expected 14+ brands, got ${icons.AGENT_GLYPH_KINDS.length}`)
    for (const brand of REQUIRED_BRANDS) {
      assert.ok(icons.AGENT_GLYPH_KINDS.includes(brand), `AGENT_GLYPH_KINDS missing ${brand}`)
    }

    const signatures = new Set()
    for (const brand of icons.AGENT_GLYPH_KINDS) {
      const tree = renderTree({ type: icons.AgentGlyph, props: { kind: brand, size: 13 } })
      assert.equal(tree.type, 'svg', `AgentGlyph(${brand}) must render <svg>`)
      assert.equal(tree.props.width, 13)
      assert.equal(tree.props.height, 13)
      assert.equal(tree.props.viewBox, '0 0 16 16')
      assert.equal(tree.props['data-agent-glyph'], brand)
      assert.match(tree.props.className, new RegExp(`dsh-fleet-agent-glyph--${brand}`))

      const tags = collectTags(tree)
      const grad = tags.find((el) => el.type === 'linearGradient')
      assert.ok(grad && typeof grad.props.id === 'string', `AgentGlyph(${brand}) must define a linearGradient`)
      const shapes = tags.filter((el) => ['path', 'circle', 'rect', 'ellipse'].includes(el.type))
      assert.ok(shapes.length >= 2, `AgentGlyph(${brand}) should render multi-primitive vector mark`)

      const shapeSig = JSON.stringify(
        shapes.map((el) => [el.type, el.props.d, el.props.cx, el.props.cy, el.props.r, el.props.x, el.props.y]),
      )
      assert.equal(signatures.has(shapeSig), false, `AgentGlyph(${brand}) must have a distinct mark geometry`)
      signatures.add(shapeSig)
    }

    // Remote badge overlay renders cleanly
    const remoteTree = renderTree({ type: icons.AgentGlyph, props: { kind: 'gemini', isRemote: true, size: 14 } })
    assert.equal(remoteTree.props['data-remote'], 'true')
    assert.match(remoteTree.props.className, /dsh-fleet-agent-glyph--remote/)
  })

  it('resolves all AgentGlyph brand aliases and fallbacks cleanly', () => {
    const aliasCases = [
      ['agy', 'agy'],
      ['antigravity', 'agy'],
      ['antigravity-cli', 'agy'],
      ['claude', 'claude'],
      ['claude-code', 'claude'],
      ['claude-code-acp', 'claude'],
      ['anthropic', 'claude'],
      ['codex', 'codex'],
      ['codex-acp', 'codex'],
      ['openai', 'codex'],
      ['pi', 'pi'],
      ['pi-cli', 'pi'],
      ['opencode', 'opencode'],
      ['open-code', 'opencode'],
      ['opencode-acp', 'opencode'],
      ['gemini', 'gemini'],
      ['gemini-cli', 'gemini'],
      ['gemini-acp', 'gemini'],
      ['google-gemini', 'gemini'],
      ['dsh', 'dsh'],
      ['dsh-acp', 'dsh'],
      ['deepseek', 'dsh'],
      ['deepseek-harness', 'dsh'],
      ['acp', 'acp'],
      ['acp-bridge', 'acp'],
      ['agent-client-protocol', 'acp'],
      ['herdr', 'herdr'],
      ['herdr-pty', 'herdr'],
      ['tmux', 'herdr'],
      ['shell', 'shell'],
      ['zsh', 'shell'],
      ['bash', 'shell'],
      ['sh', 'shell'],
      ['fish', 'shell'],
      ['/bin/zsh', 'shell'],
      ['terminal', 'shell'],
      ['cursor', 'cursor'],
      ['cursor-agent', 'cursor'],
      ['aider', 'aider'],
      ['aider-cli', 'aider'],
      ['goose', 'goose'],
      ['goose-acp', 'goose'],
      ['qwen', 'qwen'],
      ['qwen-code', 'qwen'],
      ['bot', 'bot'],
      ['webhook', 'bot'],
      ['unknown-tool', 'default'],
      ['', 'default'],
      [null, 'default'],
    ]

    for (const [input, expected] of aliasCases) {
      assert.equal(icons.resolveAgentGlyphKind(input), expected, `resolveAgentGlyphKind(${JSON.stringify(input)})`)
      const tree = renderTree({ type: icons.AgentGlyph, props: { kind: input, size: 13 } })
      assert.equal(tree.props['data-agent-glyph'], expected, `<AgentGlyph kind=${JSON.stringify(input)} />`)
    }

    assert.equal(icons.resolveAgentGlyphKind('gemini-cli', true), 'bot', 'isBot=true must resolve to bot')
  })

  it('resolves FileTypeIcon across special filenames and all full-stack extensions', () => {
    const fileCases = [
      // Special filenames
      ['Dockerfile', 'docker', 'dockerfile'],
      ['deploy/Dockerfile', 'docker', 'dockerfile'],
      ['Dockerfile.prod', 'docker', 'dockerfile'],
      ['Makefile', 'build', 'makefile'],
      ['infra/GNUmakefile', 'build', 'gnumakefile'],
      ['.gitignore', 'git', 'gitignore'],
      ['.env', 'env', 'env'],
      ['/workspace/.env.local', 'env', 'env'],
      ['package-lock.json', 'lock', 'package-lock.json'],
      ['pnpm-lock.yaml', 'lock', 'pnpm-lock.yaml'],
      ['bun.lock', 'lock', 'lock'],
      // Code languages
      ['app.ts', 'ts', 'ts'],
      ['View.tsx', 'ts', 'tsx'],
      ['index.js', 'js', 'js'],
      ['App.jsx', 'js', 'jsx'],
      ['build.mjs', 'js', 'mjs'],
      ['train.py', 'py', 'py'],
      ['main.rs', 'rs', 'rs'],
      ['server.go', 'go', 'go'],
      ['App.swift', 'swift', 'swift'],
      ['Main.java', 'jvm', 'java'],
      ['Service.kt', 'jvm', 'kt'],
      ['core.c', 'cpp', 'c'],
      ['engine.cpp', 'cpp', 'cpp'],
      ['types.h', 'cpp', 'h'],
      ['deploy.sh', 'shell', 'sh'],
      ['init.zsh', 'shell', 'zsh'],
      // Data & config
      ['schema.sql', 'sql', 'sql'],
      ['api.graphql', 'graphql', 'graphql'],
      ['rpc.proto', 'proto', 'proto'],
      ['config.yaml', 'config', 'yaml'],
      ['ci.yml', 'config', 'yml'],
      ['Cargo.toml', 'config', 'toml'],
      ['staging.env', 'env', 'env'],
      ['Cargo.lock', 'lock', 'lock'],
      ['package.json', 'json', 'json'],
      // Docs & media
      ['README.md', 'doc', 'md'],
      ['guide.mdx', 'doc', 'mdx'],
      ['logo.svg', 'image', 'svg'],
      ['hero.png', 'image', 'png'],
      ['photo.jpg', 'image', 'jpg'],
      ['demo.mp4', 'video', 'mp4'],
      ['capture.mov', 'video', 'mov'],
      ['budget.xlsx', 'sheet', 'xlsx'],
      ['metrics.csv', 'sheet', 'csv'],
      ['spec.pdf', 'pdf', 'pdf'],
      // file:// + line suffix normalization
      ['file:///repo/src/lib.rs:42:5', 'rs', 'rs'],
      ['file:///repo/Dockerfile#L1', 'docker', 'dockerfile'],
      // Fallback
      ['archive.unknownext', 'other', 'unknownext'],
      ['', 'other', 'other'],
    ]

    for (const [filePath, expectedType, expectedExt] of fileCases) {
      const tree = renderTree({ type: icons.FileTypeIcon, props: { path: filePath, size: 14 } })
      assert.equal(tree.type, 'svg', `FileTypeIcon(${filePath}) must render <svg>`)
      assert.equal(tree.props.viewBox, '0 0 16 16', `FileTypeIcon(${filePath}) must use 16x16 viewBox`)
      assert.equal(tree.props['data-file-type'], expectedType, `FileTypeIcon(${filePath}) type`)
      assert.equal(tree.props['data-file-ext'], expectedExt, `FileTypeIcon(${filePath}) ext`)
      assert.match(tree.props.className, new RegExp(`dsh-fleet-file-icon--${expectedType}`))
      assert.match(tree.props.style.color, /^#[0-9A-Fa-f]{6}$/, `FileTypeIcon(${filePath}) color must be hex`)
    }
  })
})
