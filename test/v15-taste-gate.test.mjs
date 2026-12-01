import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  BANNED_COPY_PATTERNS,
  DEFAULT_PORT,
  DEFAULT_PROTECT_PORT,
  DEFAULT_VIEWS,
  contrastRatio,
  detectRectCollisions,
  detectRightEdgeClipping,
  evaluateDomSnapshot,
  evaluateNestingDepth,
  formatTasteScorecard,
  isVioletChromeColor,
  lintVisibleCopy,
  parseColor,
  parseTasteCliArgs,
  relativeLuminance,
  rgbToHsl,
  runSelfTest,
} from '../scripts/taste-gate.mjs'
import {
  parseCliArgs as parseReleaseCliArgs,
  runTasteSubgate,
} from '../scripts/release-verify.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TASTE_SCRIPT = path.join(ROOT, 'scripts', 'taste-gate.mjs')

describe('v15 taste gate — geometry helpers', () => {
  it('detectRectCollisions catches overlapping visible siblings beyond tolerance', () => {
    const collisions = detectRectCollisions([
      { left: 0, top: 8, width: 120, height: 32, label: 'branch-pill', selector: '.dsh-fleet-branch' },
      { left: 108, top: 8, width: 80, height: 32, label: 'interrupt-btn', selector: '.dsh-fleet-btn' },
      { left: 220, top: 8, width: 60, height: 32, label: 'more-btn', selector: '.dsh-fleet-more' },
    ], 2)

    assert.equal(collisions.length, 1)
    assert.equal(collisions[0].a, 'branch-pill')
    assert.equal(collisions[0].b, 'interrupt-btn')
    assert.equal(collisions[0].overlapWidth, 12)
    assert.equal(collisions[0].overlapHeight, 32)
  })

  it('detectRectCollisions ignores touching borders within tolerance and zero-area rects', () => {
    const clean = detectRectCollisions([
      { left: 0, top: 0, width: 100, height: 32, label: 'a' },
      { left: 98, top: 0, width: 100, height: 32, label: 'b' }, // 2px overlap == tolerance
      { left: 50, top: 0, width: 0, height: 32, label: 'hidden' },
    ], 2)
    assert.equal(clean.length, 0)
  })

  it('detectRightEdgeClipping catches items overflowing container right edge', () => {
    const container = { left: 0, top: 0, width: 1280, height: 48 }
    const items = [
      { left: 1000, top: 8, width: 120, height: 32, label: 'ok-btn' },
      { left: 1180, top: 8, width: 101, height: 32, label: 'within-tol' }, // 1px == tolerance
      { left: 1220, top: 8, width: 96, height: 32, label: 'clipped-next-btn', selector: '.btn-next' },
      { left: 1300, top: 8, width: 0, height: 32, label: 'hidden-item' },
    ]
    const clipped = detectRightEdgeClipping(container, items, 1)
    assert.equal(clipped.length, 1)
    assert.equal(clipped[0].label, 'clipped-next-btn')
    assert.equal(clipped[0].selector, '.btn-next')
    assert.equal(clipped[0].overflowPx, 36)
  })
})

describe('v15 taste gate — color & WCAG contrast helpers', () => {
  it('parseColor handles hex, rgb/rgba, CSS Color 4 slash syntax, and transparent', () => {
    assert.deepEqual(parseColor('#fff'), { r: 255, g: 255, b: 255, a: 1 })
    assert.deepEqual(parseColor('#AF52DE'), { r: 175, g: 82, b: 222, a: 1 })
    assert.deepEqual(parseColor('rgba(175, 82, 222, 0.5)'), { r: 175, g: 82, b: 222, a: 0.5 })
    assert.deepEqual(parseColor('rgb(15 23 42 / 0.9)'), { r: 15, g: 23, b: 42, a: 0.9 })
    assert.equal(parseColor('transparent').a, 0)
    assert.equal(parseColor('not-a-color'), null)
  })

  it('isVioletChromeColor flags non-brand violet/lavender chrome and spares neutral/blue/cyan/low-alpha', () => {
    // Flagged violet / purple / lavender
    assert.equal(isVioletChromeColor('#AF52DE'), true)
    assert.equal(isVioletChromeColor('#BF5AF2'), true)
    assert.equal(isVioletChromeColor('#A855F7'), true)
    assert.equal(isVioletChromeColor('#E9D5FF'), true)
    assert.equal(isVioletChromeColor('rgba(175, 82, 222, 0.85)'), true)
    assert.equal(isVioletChromeColor('rgb(192, 132, 252)'), true)

    // Allowed: low alpha, neutral grays, cobalt/apple blue, cyan/teal, semantic green/amber/red
    assert.equal(isVioletChromeColor('rgba(175, 82, 222, 0.12)'), false)
    assert.equal(isVioletChromeColor('transparent'), false)
    assert.equal(isVioletChromeColor('#FFFFFF'), false)
    assert.equal(isVioletChromeColor('#0F172A'), false)
    assert.equal(isVioletChromeColor('#64748B'), false)
    assert.equal(isVioletChromeColor('#007AFF'), false)
    assert.equal(isVioletChromeColor('#2563EB'), false)
    assert.equal(isVioletChromeColor('#0891B2'), false)
    assert.equal(isVioletChromeColor('#38BDF8'), false)
    assert.equal(isVioletChromeColor('#16A34A'), false)
    assert.equal(isVioletChromeColor('#D97706'), false)
    assert.equal(isVioletChromeColor('#DC2626'), false)

    // Sanity check rgbToHsl hue range
    const hsl = rgbToHsl(175, 82, 222)
    assert.ok(hsl.h >= 275 && hsl.h <= 285)
    assert.ok(hsl.s > 0.6)
  })

  it('relativeLuminance & contrastRatio compute accurate WCAG 2.1 ratios including alpha blending', () => {
    assert.equal(relativeLuminance('#000000'), 0)
    assert.equal(relativeLuminance('#ffffff'), 1)

    const maxRatio = contrastRatio('#000000', '#ffffff')
    assert.ok(Math.abs(maxRatio - 21) < 0.01)

    const sameRatio = contrastRatio('#ffffff', '#ffffff')
    assert.equal(sameRatio, 1)

    // Primary dark text on white meets >= 4.5:1
    const primaryLight = contrastRatio('rgba(15, 23, 42, 0.9)', '#ffffff')
    assert.ok(primaryLight >= 13, `expected >= 13, got ${primaryLight}`)

    // Secondary muted text on white
    const secondaryLight = contrastRatio('rgba(15, 23, 42, 0.62)', '#ffffff')
    assert.ok(secondaryLight >= 4.5, `expected >= 4.5, got ${secondaryLight}`)

    // Low-contrast gray fails 4.5:1 and 3.0:1
    const weak = contrastRatio('#999999', '#ffffff')
    assert.ok(weak < 3.0)
  })
})

describe('v15 taste gate — copy-lint & nesting helpers', () => {
  it('lintVisibleCopy accepts dry technical copy and flags every banned slop string', () => {
    const clean = lintVisibleCopy('监控概览 · 活跃项目 · 任务执行漏斗 · 引擎与同步 · 新建 Agent · 运行中 · 待审批')
    assert.equal(clean.ok, true)
    assert.equal(clean.violations.length, 0)

    const samples = [
      '舰队监控指挥舱',
      '活跃项目态势矩阵',
      'SYSTEM SETTINGS',
      'SECTION 2',
      '全面赋能开发效率',
      '无缝集成工作流',
      'Loading [placeholder] data',
      '+ 派活 (Spawn Agent)',
    ]
    assert.equal(BANNED_COPY_PATTERNS.length, samples.length)
    for (const text of samples) {
      const res = lintVisibleCopy(text)
      assert.equal(res.ok, false, `expected banned copy to be flagged: ${text}`)
      assert.ok(res.violations.length >= 1)
      assert.ok(res.violations[0].excerpt.length > 0)
    }
  })

  it('evaluateNestingDepth enforces <= 2 visible bordered frames', () => {
    assert.deepEqual(evaluateNestingDepth([]), { ok: true, depth: 0, maxDepth: 2, frames: [] })
    assert.equal(evaluateNestingDepth(['.card']).ok, true)
    assert.equal(evaluateNestingDepth(['.card', '.sub']).ok, true)

    const tooDeep = evaluateNestingDepth([
      { selector: '.outer-card', hasBorder: true, visible: true },
      { selector: '.mid-card', hasBorder: true, visible: true },
      { selector: '.ghost-wrapper', hasBorder: false, visible: true },
      { selector: '.hidden-box', hasBorder: true, visible: false },
      { selector: '.inner-pill-box', hasBorder: true, visible: true },
    ], 2)
    assert.equal(tooDeep.ok, false)
    assert.equal(tooDeep.depth, 3)
    assert.deepEqual(tooDeep.frames, ['.outer-card', '.mid-card', '.inner-pill-box'])
  })

  it('evaluateDomSnapshot integrates all pure checks cleanly', () => {
    const res = evaluateDomSnapshot({
      collisionGroups: [{
        group: '.dsh-fleet-dock',
        items: [
          { left: 0, top: 0, width: 200, height: 28, label: 'dock-left' },
          { left: 180, top: 0, width: 200, height: 28, label: 'dock-right' },
        ],
      }],
      clippingGroups: [{
        group: '.dsh-fleet-topbar',
        container: { left: 0, top: 0, width: 1280, height: 48 },
        scrollOverflowPx: 0,
        items: [{ left: 1240, top: 8, width: 80, height: 32, label: 'overflow-btn' }],
      }],
      nestingChains: [{
        target: '.inner',
        chain: ['.a', '.b', '.c'],
      }],
      colorSamples: [
        { selector: '.tile', prop: 'backgroundColor', value: '#AF52DE' },
        { selector: '.ok', prop: 'backgroundColor', value: '#007AFF' },
      ],
      backdropHits: [{ selector: '.popover', backdropFilter: 'blur(8px)' }],
      translucentPopovers: [{ selector: '.menu', backgroundColor: 'rgba(255,255,255,0.8)' }],
      contrastSamples: [{ selector: '.muted', text: 'weak', fg: '#cccccc', bg: '#ffffff', minRatio: 4.5 }],
      motion: { motionTokenIn: '150ms', transitionDuration: '0.15s', runningAnimations: 0 },
      visibleText: '舰队监控指挥舱',
    }, '1440x900/light/monitor')

    assert.equal(res.collisions.length, 1)
    assert.equal(res.clippings.length, 1)
    assert.equal(res.nestingViolations.length, 1)
    assert.equal(res.violetHits.length, 1)
    assert.equal(res.opacityHits.length, 2)
    assert.equal(res.contrastHits.length, 1)
    assert.equal(res.copyHits.length, 1)
    assert.equal(res.motionActive, true)
  })
})

describe('v15 taste gate — CLI, dry-run, and release-verify integration', () => {
  it('parseTasteCliArgs parses defaults and explicit flags', () => {
    const def = parseTasteCliArgs([])
    assert.equal(def.port, DEFAULT_PORT)
    assert.equal(def.protectPort, DEFAULT_PROTECT_PORT)
    assert.deepEqual(def.views, [...DEFAULT_VIEWS])
    assert.equal(def.json, false)
    assert.equal(def.dryRun, false)

    const custom = parseTasteCliArgs([
      '--port=3085',
      '--protect-port=3081',
      '--views=monitor,workspace',
      '--json',
      '--dry-run',
    ])
    assert.equal(custom.port, 3085)
    assert.equal(custom.protectPort, 3081)
    assert.deepEqual(custom.views, ['monitor', 'workspace'])
    assert.equal(custom.json, true)
    assert.equal(custom.dryRun, true)

    assert.throws(() => parseTasteCliArgs(['--unknown-flag']), /unknown flag/)
  })

  it('runSelfTest and --dry-run CLI exit 0 with valid JSON and Markdown scorecard', () => {
    const report = runSelfTest()
    assert.equal(report.ok, true)
    assert.equal(report.checks.length, 9)
    assert.equal(report.summary.failed, 0)

    const md = formatTasteScorecard(report)
    assert.match(md, /^# dsh-fleet V15 Taste Gate Scorecard/)
    assert.match(md, /\*\*Verdict:\*\* PASS/)

    const cliJson = spawnSync(process.execPath, [TASTE_SCRIPT, '--dry-run', '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
      shell: false,
    })
    assert.equal(cliJson.status, 0, cliJson.stderr)
    const parsed = JSON.parse(cliJson.stdout)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.mode, 'dry-run')
    assert.equal(parsed.checks.length, 9)
  })

  it('wires package.json verify:taste, release-verify --taste, and keeps script clean', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    assert.equal(pkg.scripts['verify:taste'], 'node scripts/taste-gate.mjs')

    const parsedRelease = parseReleaseCliArgs(['--live-port=3082', '--taste', '--protect-port=3081'])
    assert.equal(parsedRelease.taste, true)
    assert.equal(parsedRelease.livePort, 3082)
    assert.equal(parsedRelease.protectPort, 3081)

    const sub = runTasteSubgate({
      rootDir: ROOT,
      port: 3082,
      protectPort: 3081,
      runCommand: (_cmd, args) => {
        assert.ok(args.includes('--json'))
        assert.ok(args.includes('--port=3082'))
        assert.ok(args.includes('--protect-port=3081'))
        return { status: 0, stdout: JSON.stringify(runSelfTest()), stderr: '', error: null }
      },
    })
    assert.equal(sub.ok, true)
    assert.equal(sub.checks.length, 9)

    const scriptSrc = fs.readFileSync(TASTE_SCRIPT, 'utf8')
    assert.equal(/shell\s*:\s*true/.test(scriptSrc), false, 'must never use shell: true')
    assert.equal(/\/Users\/|\/home\//.test(scriptSrc), false, 'must not contain hardcoded personal paths')
  })
})
