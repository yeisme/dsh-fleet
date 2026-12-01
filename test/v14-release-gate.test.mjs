import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  CSS_EXPECTED_COUNT,
  CSS_MAX_BYTES,
  CSS_WARN_BYTES,
  extractLatestToken,
  formatScorecard,
  parseCliArgs,
  runLiveProbe,
  runStaticChecks,
} from '../scripts/release-verify.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT_PATH = path.join(ROOT, 'scripts', 'release-verify.mjs')

function makeTempFixture(setupFn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fleet-release-gate-'))
  const stylesDir = path.join(dir, 'src', 'ui', 'styles')
  fs.mkdirSync(stylesDir, { recursive: true })
  fs.mkdirSync(path.join(dir, 'src', 'sdk'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'src', 'legacy'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'src', 'features'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(stylesDir, '00-tokens.css'), ':root{--dsw-alias-bg-base:#fff;--fl-bg:#fff}\n')
  for (let i = 1; i < CSS_EXPECTED_COUNT; i++) {
    fs.writeFileSync(path.join(stylesDir, `${String(i).padStart(2, '0')}-layer.css`), `.c${i}{color:#111}\n`)
  }
  fs.writeFileSync(path.join(dir, 'src', 'sdk', 'client.js'), 'export const get = () => fetch("/plugin/fleet/state")\nexport const es = () => new EventSource("/plugin/fleet/stream")\n')
  fs.writeFileSync(path.join(dir, 'src', 'legacy', 'old.js'), 'function legacy(){ return fetch("/plugin/fleet/state") }\n')
  fs.writeFileSync(path.join(dir, 'src', 'features', 'ok.jsx'), 'export function Ok(){ return <div className="ok">ok</div> }\n')
  fs.writeFileSync(path.join(dir, 'lib', 'ok.js'), 'export const ok = true\n')
  if (setupFn) setupFn(dir)
  return dir
}

describe('v14 release gate — static checks on repo', () => {
  it('passes all static checks against the real repository with skipTests: true', () => {
    const report = runStaticChecks({ rootDir: ROOT, skipTests: true })
    assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => !c.ok), null, 2))
    assert.equal(report.checks.length, 9)
    assert.equal(report.summary.failed, 0)
    assert.equal(report.summary.skipped, 1)

    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]))
    assert.equal(byId['css-budget'].ok, true)
    assert.equal(byId['css-budget'].details.fileCount, CSS_EXPECTED_COUNT)
    assert.ok(byId['css-budget'].details.totalBytes > 0)
    assert.ok(byId['css-budget'].details.totalBytes <= CSS_MAX_BYTES)
    assert.equal(byId['no-backdrop-filter'].status, 'pass')
    assert.equal(byId['no-native-select'].status, 'pass')
    assert.equal(byId[['no', 'state', 'done', 'token'].join('-')].status, 'pass')
    assert.equal(byId['no-remote-cwd-unavailable'].status, 'pass')
    assert.equal(byId['sdk-transport-boundary'].status, 'pass')
    assert.equal(byId['dsw-tokens-css-only'].status, 'pass')
    assert.equal(byId['bun-run-check'].status, 'pass')
    assert.equal(byId['test-suite'].status, 'skip')
  })

  it('wires package.json verify:release script and keeps scripts/release-verify.mjs clean', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    assert.equal(pkg.scripts['verify:release'], 'node scripts/release-verify.mjs')

    const scriptSrc = fs.readFileSync(SCRIPT_PATH, 'utf8')
    assert.equal(/shell\s*:\s*true/.test(scriptSrc), false, 'must never use shell: true')
    assert.equal(/\/Users\/|\/home\//.test(scriptSrc), false, 'must not contain hardcoded personal paths')
  })
})

describe('v14 release gate — static rule detection on synthetic fixtures', () => {
  const okRunner = () => ({ status: 0, stdout: 'ok: clean\nℹ tests 10\nℹ pass 10\nℹ fail 0\nℹ skipped 0\n', stderr: '', error: null })

  it('warns when CSS is between 205,000 B and 220,160 B without failing', () => {
    const dir = makeTempFixture((root) => {
      fs.writeFileSync(path.join(root, 'src', 'ui', 'styles', '01-layer.css'), 'a'.repeat(CSS_WARN_BYTES + 1000))
    })
    try {
      const report = runStaticChecks({ rootDir: dir, runCommand: okRunner })
      assert.equal(report.ok, true)
      const cssCheck = report.checks.find((c) => c.id === 'css-budget')
      assert.equal(cssCheck.status, 'warn')
      assert.equal(report.summary.warned, 1)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails every violated static rule and reports exact findings', () => {
    const forbiddenDone = ['state', 'done', 'primary'].join('-')
    const dir = makeTempFixture((root) => {
      // Break CSS count (15 files) and hard ceiling (> 220,160 B)
      fs.writeFileSync(path.join(root, 'src', 'ui', 'styles', '99-extra.css'), 'x'.repeat(CSS_MAX_BYTES + 10))
      // Violate --dsw- outside 00-tokens.css
      fs.writeFileSync(path.join(root, 'src', 'ui', 'styles', '02-layer.css'), '.bad{color:var(--dsw-alias-fg)}\n')
      // Violate backdrop-filter, native <select, forbidden state-done token, remote cwd unavailable, and raw fetch/EventSource/route
      fs.writeFileSync(
        path.join(root, 'src', 'features', 'bad.jsx'),
        [
          `const style = { backdropFilter: "blur(8px)", color: "var(--${forbiddenDone})" }`,
          'const el = <select><option>a</option></select>',
          'const msg = "remote cwd unavailable"',
          'fetch("/plugin/fleet/state"); new EventSource("/plugin/fleet/stream")',
        ].join('\n'),
      )
    })
    try {
      const failRunner = (cmd) => ({
        status: 1,
        stdout: '',
        stderr: `${cmd} failed`,
        error: null,
      })
      const report = runStaticChecks({ rootDir: dir, runCommand: failRunner })
      assert.equal(report.ok, false)
      assert.equal(report.summary.failed, 9)
      for (const check of report.checks) {
        assert.equal(check.status, 'fail', `expected ${check.id} to fail`)
      }
      const md = formatScorecard(report)
      assert.match(md, /\*\*Verdict:\*\* FAIL/)
      assert.match(md, /## Findings/)
      assert.match(md, /src\/features\/bad\.jsx/)
      assert.match(md, /bun failed/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('v14 release gate — formatScorecard', () => {
  it('renders clean GFM table with PASS, WARN, SKIP, FAIL badges and escapes pipes', () => {
    const md = formatScorecard({
      ok: true,
      checks: [
        { id: 'a', category: 'static', name: 'Check A | pipe', status: 'pass', ok: true, summary: '14 files | ok', durationMs: 1.2 },
        { id: 'b', category: 'live', name: 'Check B', status: 'warn', ok: true, summary: '404 soft-warn', durationMs: 5.5 },
        { id: 'c', category: 'static', name: 'Check C', status: 'skip', ok: true, summary: 'skipped', durationMs: 0 },
      ],
      summary: { total: 3, passed: 1, warned: 1, failed: 0, skipped: 1, durationMs: 6.7 },
    })
    assert.match(md, /^# dsh-fleet Release Readiness Scorecard/)
    assert.match(md, /\*\*Verdict:\*\* PASS \(WITH WARNINGS\)/)
    assert.match(md, /\| 1 \| static \| Check A \\\| pipe \| PASS \| 14 files \\\| ok \| 1\.2ms \|/)
    assert.match(md, /\| 2 \| live \| Check B \| WARN \| 404 soft-warn \| 5\.5ms \|/)
    assert.match(md, /\| 3 \| static \| Check C \| SKIP \| skipped \| 0ms \|/)
  })
})

describe('v14 release gate — live probe & protect-port (mocked, no live ports)', () => {
  it('extracts the latest token matching target port from log text', () => {
    const log = [
      'dsh web: http://127.0.0.1:3081/?token=old-token-3081',
      'dsh web: http://127.0.0.1:3082/?token=first-token-3082',
      'dsh web: http://127.0.0.1:3082/?token=latest-token-3082',
    ].join('\n')
    assert.equal(extractLatestToken(log, 3082), 'latest-token-3082')
    assert.equal(extractLatestToken(log, 3081), 'old-token-3081')
  })

  it('probes all 5 endpoints with session cookie auth, soft-warns on 404 conflicts, and guards protectPort without leaking token', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fleet-log-'))
    const logPath = path.join(dir, 'web.log')
    const secretToken = 'super-secret-probe-token-987654'
    fs.writeFileSync(logPath, `dsh web: http://127.0.0.1:3999/?token=${secretToken}\n`)

    const seenCalls = []
    const mockFetch = async (url, init = {}) => {
      const parsed = new URL(url)
      const headers = new Headers(init.headers)
      seenCalls.push({ path: `${parsed.pathname}${parsed.search}`, cookie: headers.get('cookie'), inm: headers.get('if-none-match') })

      if (parsed.pathname === '/' && parsed.searchParams.get('token') === secretToken) {
        return new Response('', {
          status: 302,
          headers: { 'set-cookie': 'dsh_session=abc123; HttpOnly; Path=/' },
        })
      }
      assert.equal(headers.get('cookie'), 'dsh_session=abc123')
      if (parsed.pathname === '/plugin/fleet/state') {
        return Response.json({ ok: true, panes: [{ id: 'p1' }] })
      }
      if (parsed.pathname === '/plugin/fleet/telemetry' && parsed.searchParams.get('section') === 'perf') {
        if (headers.get('if-none-match') === '"perf-v1"') {
          return new Response(null, { status: 304, headers: { etag: '"perf-v1"' } })
        }
        return Response.json({ ok: true, etag: '"perf-v1"' }, { headers: { etag: '"perf-v1"' } })
      }
      if (parsed.pathname === '/plugin/fleet/diagnostics') {
        return Response.json({ ok: true, cacheStats: { hits: 5 }, schedulerStats: { lanes: {} } })
      }
      if (parsed.pathname === '/plugin/fleet/workspace-sync/bindings') {
        return Response.json({ ok: true, hostAttached: true, bindings: [] })
      }
      if (parsed.pathname === '/plugin/fleet/conflicts') {
        return new Response('not found', { status: 404 })
      }
      return new Response('unexpected', { status: 500 })
    }

    try {
      const report = await runLiveProbe({
        port: 3999,
        logPath,
        protectPort: 3998,
        fetchImpl: mockFetch,
        inspectPids: () => ({ available: true, pids: [4242], error: null }),
      })
      assert.equal(report.ok, true)
      assert.equal(report.summary.passed, 5)
      assert.equal(report.summary.warned, 1)
      assert.equal(report.summary.failed, 0)
      assert.equal(report.checks.find((c) => c.id === 'live-conflicts').status, 'warn')
      assert.equal(report.checks.find((c) => c.id === 'protect-port').status, 'pass')
      assert.equal(seenCalls.length, 7)

      const serialized = JSON.stringify(report) + formatScorecard(report)
      assert.equal(serialized.includes(secretToken), false, 'raw auth token must never leak into report or scorecard')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails protect-port if listening PID changes during live probe', async () => {
    let calls = 0
    const report = await runLiveProbe({
      port: 3999,
      token: 'tok-12345678',
      protectPort: 3998,
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url)
        if (parsed.pathname === '/') return new Response('', { status: 200, headers: { 'set-cookie': 'sid=1' } })
        if (parsed.pathname === '/plugin/fleet/telemetry') {
          const inm = new Headers(init.headers).get('if-none-match')
          return inm ? new Response(null, { status: 304 }) : Response.json({ ok: true }, { headers: { etag: '"e1"' } })
        }
        if (parsed.pathname === '/plugin/fleet/diagnostics') return Response.json({ cacheStats: {}, schedulerStats: {} })
        if (parsed.pathname === '/plugin/fleet/workspace-sync/bindings') return Response.json({ hostAttached: true })
        return Response.json({ ok: true })
      },
      inspectPids: () => {
        calls += 1
        return { available: true, pids: [calls === 1 ? 1001 : 2002], error: null }
      },
    })
    assert.equal(report.ok, false)
    const protect = report.checks.find((c) => c.id === 'protect-port')
    assert.equal(protect.status, 'fail')
    assert.match(protect.summary, /1001.*2002/)
  })
})

describe('v14 release gate — CLI execution', () => {
  it('parses CLI flags cleanly', () => {
    const parsed = parseCliArgs(['--json', '--skip-tests', '--live-port=3082', '--protect-port=3081', '--log-path=/tmp/x.log'])
    assert.equal(parsed.json, true)
    assert.equal(parsed.skipTests, true)
    assert.equal(parsed.livePort, 3082)
    assert.equal(parsed.protectPort, 3081)
    assert.equal(parsed.logPath, '/tmp/x.log')
  })

  it('executes CLI with --skip-tests --json and outputs strict valid JSON with exit 0', () => {
    const run = spawnSync(process.execPath, [SCRIPT_PATH, '--skip-tests', '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
      shell: false,
    })
    assert.equal(run.status, 0, `stderr:\n${run.stderr}\nstdout:\n${run.stdout}`)
    const report = JSON.parse(run.stdout)
    assert.equal(report.ok, true)
    assert.equal(report.options.skipTests, true)
    assert.equal(report.options.livePort, null)
    assert.equal(report.options.protectPort, null)
    assert.equal(report.checks.length, 9)
    assert.equal(report.summary.failed, 0)
    assert.equal(report.summary.skipped, 1)
  })

  it('executes CLI with --skip-tests and outputs Markdown scorecard with exit 0', () => {
    const run = spawnSync(process.execPath, [SCRIPT_PATH, '--skip-tests'], {
      cwd: ROOT,
      encoding: 'utf8',
      shell: false,
    })
    assert.equal(run.status, 0, `stderr:\n${run.stderr}`)
    assert.match(run.stdout, /^# dsh-fleet Release Readiness Scorecard/)
    assert.match(run.stdout, /\| # \| Scope \| Check \| Status \| Details \| Time \|/)
    assert.match(run.stdout, /\*\*Verdict:\*\* PASS/)
  })
})
