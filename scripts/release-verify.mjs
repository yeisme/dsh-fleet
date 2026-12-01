#!/usr/bin/env node
/**
 * One-command production release readiness gate for dsh-fleet.
 *
 * Usage:
 *   bun run verify:release
 *   node scripts/release-verify.mjs [--json] [--skip-tests] [--live-port=3082] [--log-path=...] [--protect-port=3081]
 *
 * Pure ESM, zero external dependencies, shell: false on all child processes, zero hardcoded personal paths or IPs.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

export const REPORT_VERSION = 'v14-release-gate/1'
export const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const CSS_EXPECTED_COUNT = 14
export const CSS_MAX_BYTES = 220_160
export const CSS_WARN_BYTES = 205_000

const SOURCE_AND_STYLE_EXT = /\.(?:css|m?js|cjs|jsx|ts|tsx|html)$/i
const SCRIPT_AND_MARKUP_EXT = /\.(?:m?js|cjs|jsx|ts|tsx|html)$/i
const JS_EXT = /\.(?:m?js|cjs|jsx|ts|tsx)$/i
const CSS_EXT = /\.css$/i
const FORBIDDEN_TOKEN_PREFIX = ['state', 'done', ''].join('-')
const FORBIDDEN_TOKEN_LABEL = ['state', 'done', ''].join('-')
const MAX_HITS_PER_CHECK = 50
const DEFAULT_LIVE_TIMEOUT_MS = 10_000

export function defaultLogPath() {
  return path.join(os.homedir(), '.dsh-test', 'web.log')
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/')
}

function roundMs(ms) {
  return Math.round(ms * 10) / 10
}

function formatBytes(bytes) {
  return `${Number(bytes).toLocaleString('en-US')} B`
}

function walkFiles(dir, extRegex) {
  const results = []
  if (!fs.existsSync(dir)) return results
  const visit = (current) => {
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name)
      if (entry.isDirectory()) {
        visit(fullPath)
      } else if (entry.isFile() && (!extRegex || extRegex.test(entry.name))) {
        results.push(fullPath)
      }
    }
  }
  visit(dir)
  return results
}

function scanLines(rootDir, files, matcher) {
  const hits = []
  let totalMatches = 0
  for (const fullPath of files) {
    const rel = toPosix(path.relative(rootDir, fullPath))
    const text = fs.readFileSync(fullPath, 'utf8')
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const match = matcher(line, rel, i + 1)
      if (match) {
        totalMatches += 1
        if (hits.length < MAX_HITS_PER_CHECK) {
          hits.push({
            file: rel,
            line: i + 1,
            reason: typeof match === 'string' ? match : undefined,
            snippet: line.trim().slice(0, 140),
          })
        }
      }
    }
  }
  return { totalMatches, hits }
}

function summarizeChecks(checks, totalDurationMs) {
  let passed = 0
  let warned = 0
  let failed = 0
  let skipped = 0
  for (const check of checks) {
    if (check.status === 'pass') passed += 1
    else if (check.status === 'warn') warned += 1
    else if (check.status === 'fail') failed += 1
    else if (check.status === 'skip') skipped += 1
  }
  return {
    total: checks.length,
    passed,
    warned,
    failed,
    skipped,
    durationMs: roundMs(totalDurationMs),
  }
}

function defaultRunCommand(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: 'utf8',
    shell: false,
    maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
    timeout: options.timeout,
  })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? String(result.error.message || result.error) : null,
  }
}

/**
 * In git worktrees where node_modules is not duplicated locally, propagate the
 * shared checkout's node_modules via NODE_PATH without hardcoding any paths.
 */
function buildChildEnv(rootDir, runCommand = defaultRunCommand) {
  const env = { ...process.env }
  if (fs.existsSync(path.join(rootDir, 'node_modules'))) return env
  const gitRes = runCommand('git', ['rev-parse', '--git-common-dir'], { cwd: rootDir })
  if (gitRes.status === 0 && gitRes.stdout.trim()) {
    const commonDir = path.resolve(rootDir, gitRes.stdout.trim())
    const sharedNodeModules = path.join(path.dirname(commonDir), 'node_modules')
    if (fs.existsSync(sharedNodeModules)) {
      env.NODE_PATH = env.NODE_PATH
        ? `${sharedNodeModules}${path.delimiter}${env.NODE_PATH}`
        : sharedNodeModules
    }
  }
  return env
}

function parseNodeTestSummary(output) {
  const num = (label) => {
    const match = output.match(new RegExp(`(?:ℹ|#)\\s+${label}\\s+([0-9.]+)`))
    return match ? Number(match[1]) : null
  }
  return {
    tests: num('tests'),
    suites: num('suites'),
    pass: num('pass'),
    fail: num('fail'),
    cancelled: num('cancelled'),
    skipped: num('skipped'),
    todo: num('todo'),
    durationMs: num('duration_ms'),
  }
}

function tailLines(text, maxLines = 15) {
  const lines = String(text ?? '').trim().split('\n').filter(Boolean)
  return lines.slice(-maxLines).join('\n')
}

function parsePort(raw, flagName) {
  if (raw === undefined || raw === null || raw === '') return null
  const str = String(raw).trim()
  if (!/^\d+$/.test(str)) {
    throw new Error(`${flagName} must be an integer port between 1 and 65535 (got "${raw}")`)
  }
  const value = Number(str)
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${flagName} must be an integer port between 1 and 65535 (got "${raw}")`)
  }
  return value
}

/**
 * Inspect listening PIDs on a local TCP port without sending any traffic or signals to it.
 */
export function inspectPortPids(port, { runCommand = defaultRunCommand } = {}) {
  const validPort = parsePort(port, 'port')
  const res = runCommand('lsof', ['-nP', `-iTCP:${validPort}`, '-sTCP:LISTEN', '-t'], {})
  if (res.error) {
    return { available: false, pids: [], error: res.error }
  }
  // lsof exits 1 with empty stdout when no process is listening on the port.
  const pids = [...new Set(
    String(res.stdout ?? '')
      .split(/\s+/)
      .map((token) => token.trim())
      .filter((token) => /^\d+$/.test(token))
      .map(Number),
  )].sort((a, b) => a - b)
  return { available: true, pids, error: null }
}

function evaluateProtectPort(port, beforeInfo, afterInfo, durationMs) {
  const beforePids = beforeInfo.pids
  const afterPids = afterInfo.pids
  if (!beforeInfo.available || !afterInfo.available) {
    return {
      ok: false,
      port,
      beforePids,
      afterPids,
      check: {
        id: 'protect-port',
        category: 'protect',
        name: `Protect port ${port} (no restart)`,
        status: 'fail',
        ok: false,
        summary: `unable to inspect port ${port}: ${beforeInfo.error || afterInfo.error || 'lsof unavailable'}`,
        durationMs: roundMs(durationMs),
        details: { port, beforePids, afterPids },
      },
    }
  }
  const same = beforePids.length === afterPids.length && beforePids.every((pid, idx) => pid === afterPids[idx])
  if (!same) {
    return {
      ok: false,
      port,
      beforePids,
      afterPids,
      check: {
        id: 'protect-port',
        category: 'protect',
        name: `Protect port ${port} (no restart)`,
        status: 'fail',
        ok: false,
        summary: `PID changed on port ${port}: [${beforePids.join(',') || 'none'}] -> [${afterPids.join(',') || 'none'}]`,
        durationMs: roundMs(durationMs),
        details: { port, beforePids, afterPids },
      },
    }
  }
  if (beforePids.length === 0) {
    return {
      ok: true,
      port,
      beforePids,
      afterPids,
      check: {
        id: 'protect-port',
        category: 'protect',
        name: `Protect port ${port} (no restart)`,
        status: 'warn',
        ok: true,
        summary: `no listener on port ${port} before/after (unchanged)`,
        durationMs: roundMs(durationMs),
        details: { port, beforePids, afterPids },
      },
    }
  }
  return {
    ok: true,
    port,
    beforePids,
    afterPids,
    check: {
      id: 'protect-port',
      category: 'protect',
      name: `Protect port ${port} (no restart)`,
      status: 'pass',
      ok: true,
      summary: `PID ${beforePids.join(',')} unchanged`,
      durationMs: roundMs(durationMs),
      details: { port, beforePids, afterPids },
    },
  }
}

/**
 * Run all 9 static release readiness checks against `rootDir`.
 *
 * @param {{
 *   rootDir?: string,
 *   skipTests?: boolean,
 *   skipBuildCheck?: boolean,
 *   runCommand?: (cmd: string, args: string[], opts?: object) => { status: number | null, stdout: string, stderr: string, error?: string | null },
 * }} [options]
 */
export function runStaticChecks({
  rootDir = DEFAULT_ROOT,
  skipTests = false,
  skipBuildCheck = false,
  runCommand = defaultRunCommand,
} = {}) {
  const resolvedRoot = path.resolve(rootDir)
  const startedAt = performance.now()
  const checks = []
  const srcDir = path.join(resolvedRoot, 'src')
  const libDir = path.join(resolvedRoot, 'lib')
  const stylesDir = path.join(srcDir, 'ui', 'styles')

  const srcAllFiles = walkFiles(srcDir, SOURCE_AND_STYLE_EXT)
  const srcMarkupFiles = walkFiles(srcDir, SCRIPT_AND_MARKUP_EXT)
  const srcJsFiles = walkFiles(srcDir, JS_EXT)
  const srcCssFiles = walkFiles(srcDir, CSS_EXT)
  const libAllFiles = walkFiles(libDir, SOURCE_AND_STYLE_EXT)

  // 1. Exact 14 CSS files in src/ui/styles/*.css and total bytes <= 220,160 B (warn if > 205,000 B)
  {
    const t0 = performance.now()
    let cssEntries = []
    if (fs.existsSync(stylesDir)) {
      cssEntries = fs.readdirSync(stylesDir)
        .filter((name) => name.endsWith('.css'))
        .sort()
        .map((name) => ({
          file: name,
          bytes: fs.statSync(path.join(stylesDir, name)).size,
        }))
    }
    const count = cssEntries.length
    const totalBytes = cssEntries.reduce((sum, entry) => sum + entry.bytes, 0)
    let status = 'pass'
    const reasons = []
    if (count !== CSS_EXPECTED_COUNT) {
      status = 'fail'
      reasons.push(`expected ${CSS_EXPECTED_COUNT} CSS files, found ${count}`)
    }
    if (totalBytes > CSS_MAX_BYTES) {
      status = 'fail'
      reasons.push(`${formatBytes(totalBytes)} exceeds ${formatBytes(CSS_MAX_BYTES)} hard ceiling`)
    } else if (status === 'pass' && totalBytes > CSS_WARN_BYTES) {
      status = 'warn'
      reasons.push(`${formatBytes(totalBytes)} exceeds ${formatBytes(CSS_WARN_BYTES)} warning threshold`)
    }
    const summary = reasons.length > 0
      ? `${count} files, ${formatBytes(totalBytes)} (${reasons.join('; ')})`
      : `${count} files, ${formatBytes(totalBytes)} / ${formatBytes(CSS_MAX_BYTES)}`
    checks.push({
      id: 'css-budget',
      category: 'static',
      name: 'CSS file count & byte budget',
      status,
      ok: status !== 'fail',
      summary,
      durationMs: roundMs(performance.now() - t0),
      details: {
        fileCount: count,
        expectedCount: CSS_EXPECTED_COUNT,
        totalBytes,
        warnBytes: CSS_WARN_BYTES,
        maxBytes: CSS_MAX_BYTES,
        files: cssEntries,
      },
    })
  }

  // 2. 0 backdrop-filter / backdropFilter in src/
  {
    const t0 = performance.now()
    const scan = scanLines(resolvedRoot, srcAllFiles, (line) =>
      /backdrop-filter|backdropFilter/i.test(line) ? 'backdrop-filter' : false,
    )
    const status = scan.totalMatches === 0 ? 'pass' : 'fail'
    checks.push({
      id: 'no-backdrop-filter',
      category: 'static',
      name: 'Zero backdrop-filter in src/',
      status,
      ok: status !== 'fail',
      summary: scan.totalMatches === 0
        ? `0 hits (${srcAllFiles.length} files)`
        : `${scan.totalMatches} hit(s) in src/`,
      durationMs: roundMs(performance.now() - t0),
      details: { count: scan.totalMatches, filesScanned: srcAllFiles.length, hits: scan.hits },
    })
  }

  // 3. 0 native <select in src/
  {
    const t0 = performance.now()
    const scan = scanLines(resolvedRoot, srcMarkupFiles, (line) =>
      /<select(?:\s|>|\/|$)/i.test(line) ? 'native <select>' : false,
    )
    const status = scan.totalMatches === 0 ? 'pass' : 'fail'
    checks.push({
      id: 'no-native-select',
      category: 'static',
      name: 'Zero native <select in src/',
      status,
      ok: status !== 'fail',
      summary: scan.totalMatches === 0
        ? `0 hits (${srcMarkupFiles.length} files)`
        : `${scan.totalMatches} hit(s) in src/`,
      durationMs: roundMs(performance.now() - t0),
      details: { count: scan.totalMatches, filesScanned: srcMarkupFiles.length, hits: scan.hits },
    })
  }

  // 4. 0 forbidden state+done token prefix in src/
  {
    const t0 = performance.now()
    const scan = scanLines(resolvedRoot, srcAllFiles, (line) =>
      line.includes(FORBIDDEN_TOKEN_PREFIX) ? FORBIDDEN_TOKEN_LABEL : false,
    )
    const status = scan.totalMatches === 0 ? 'pass' : 'fail'
    checks.push({
      id: ['no', 'state', 'done', 'token'].join('-'),
      category: 'static',
      name: `Zero ${FORBIDDEN_TOKEN_LABEL} in src/`,
      status,
      ok: status !== 'fail',
      summary: scan.totalMatches === 0
        ? `0 hits (${srcAllFiles.length} files)`
        : `${scan.totalMatches} hit(s) in src/`,
      durationMs: roundMs(performance.now() - t0),
      details: { count: scan.totalMatches, filesScanned: srcAllFiles.length, hits: scan.hits },
    })
  }

  // 5. 0 "remote cwd unavailable" in lib/ & src/
  {
    const t0 = performance.now()
    const combinedFiles = [...libAllFiles, ...srcAllFiles]
    const scan = scanLines(resolvedRoot, combinedFiles, (line) =>
      /remote cwd unavailable/i.test(line) ? 'remote cwd unavailable' : false,
    )
    const status = scan.totalMatches === 0 ? 'pass' : 'fail'
    checks.push({
      id: 'no-remote-cwd-unavailable',
      category: 'static',
      name: 'Zero "remote cwd unavailable" in lib/ & src/',
      status,
      ok: status !== 'fail',
      summary: scan.totalMatches === 0
        ? `0 hits (${combinedFiles.length} files)`
        : `${scan.totalMatches} hit(s) in lib/ & src/`,
      durationMs: roundMs(performance.now() - t0),
      details: { count: scan.totalMatches, filesScanned: combinedFiles.length, hits: scan.hits },
    })
  }

  // 6. 0 bare fetch( / EventSource / /plugin/fleet/ outside src/sdk/ & src/legacy/
  {
    const t0 = performance.now()
    const scopedFiles = srcJsFiles.filter((fullPath) => {
      const rel = toPosix(path.relative(resolvedRoot, fullPath))
      return !rel.startsWith('src/sdk/') && !rel.startsWith('src/legacy/')
    })
    const scan = scanLines(resolvedRoot, scopedFiles, (line) => {
      const reasons = []
      if (/\bfetch\s*\(/.test(line)) reasons.push('fetch(')
      if (/\bEventSource\b/.test(line)) reasons.push('EventSource')
      if (/\/plugin\/fleet\//.test(line)) reasons.push('/plugin/fleet/')
      return reasons.length > 0 ? reasons.join(', ') : false
    })
    const status = scan.totalMatches === 0 ? 'pass' : 'fail'
    checks.push({
      id: 'sdk-transport-boundary',
      category: 'static',
      name: 'Zero raw fetch/EventSource/routes outside src/sdk & src/legacy',
      status,
      ok: status !== 'fail',
      summary: scan.totalMatches === 0
        ? `0 hits (${scopedFiles.length} files)`
        : `${scan.totalMatches} hit(s) outside src/sdk/ & src/legacy/`,
      durationMs: roundMs(performance.now() - t0),
      details: { count: scan.totalMatches, filesScanned: scopedFiles.length, hits: scan.hits },
    })
  }

  // 7. --dsw- CSS vars ONLY in src/ui/styles/00-tokens.css
  {
    const t0 = performance.now()
    const allowedRel = 'src/ui/styles/00-tokens.css'
    const allowedExists = fs.existsSync(path.join(resolvedRoot, allowedRel))
    const otherCssFiles = srcCssFiles.filter(
      (fullPath) => toPosix(path.relative(resolvedRoot, fullPath)) !== allowedRel,
    )
    const scan = scanLines(resolvedRoot, otherCssFiles, (line) =>
      line.includes('--dsw-') ? '--dsw- outside 00-tokens.css' : false,
    )
    const status = allowedExists && scan.totalMatches === 0 ? 'pass' : 'fail'
    const summary = !allowedExists
      ? `missing ${allowedRel}`
      : scan.totalMatches === 0
        ? `0 violations (${otherCssFiles.length} other CSS files)`
        : `${scan.totalMatches} hit(s) outside ${allowedRel}`
    checks.push({
      id: 'dsw-tokens-css-only',
      category: 'static',
      name: '--dsw- CSS vars only in src/ui/styles/00-tokens.css',
      status,
      ok: status !== 'fail',
      summary,
      durationMs: roundMs(performance.now() - t0),
      details: {
        allowedFile: allowedRel,
        allowedExists,
        count: scan.totalMatches,
        filesScanned: otherCssFiles.length,
        hits: scan.hits,
      },
    })
  }

  // Prepare child env once for command-based checks (#8 & #9)
  const childEnv = (!skipBuildCheck || !skipTests)
    ? buildChildEnv(resolvedRoot, runCommand)
    : null

  // 8. bun run check (client.js matches fresh build & fixtures up to date)
  {
    const t0 = performance.now()
    if (skipBuildCheck) {
      checks.push({
        id: 'bun-run-check',
        category: 'static',
        name: 'bun run check (build & fixtures)',
        status: 'skip',
        ok: true,
        summary: 'skipped',
        durationMs: roundMs(performance.now() - t0),
        details: { skipped: true },
      })
    } else {
      const res = runCommand('bun', ['run', 'check'], {
        cwd: resolvedRoot,
        env: childEnv,
        maxBuffer: 16 * 1024 * 1024,
      })
      const ok = !res.error && res.status === 0
      const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim()
      const firstOkLine = combined.split('\n').find((line) => line.startsWith('ok:'))
      checks.push({
        id: 'bun-run-check',
        category: 'static',
        name: 'bun run check (build & fixtures)',
        status: ok ? 'pass' : 'fail',
        ok,
        summary: ok
          ? (firstOkLine || 'client.js & fixtures up to date')
          : (res.error || tailLines(combined, 3) || `exited with code ${res.status}`),
        durationMs: roundMs(performance.now() - t0),
        details: {
          command: ['bun', 'run', 'check'],
          exitCode: res.status,
          error: res.error,
          stdout: tailLines(res.stdout, 15),
          stderr: tailLines(res.stderr, 15),
        },
      })
    }
  }

  // 9. Full test suite (node --test --test-concurrency=4 "test/**/*.test.mjs") unless --skip-tests
  {
    const t0 = performance.now()
    if (skipTests) {
      checks.push({
        id: 'test-suite',
        category: 'static',
        name: 'Full test suite',
        status: 'skip',
        ok: true,
        summary: 'skipped (--skip-tests)',
        durationMs: roundMs(performance.now() - t0),
        details: { skipped: true },
      })
    } else {
      const args = ['--test', '--test-concurrency=4', 'test/**/*.test.mjs']
      const res = runCommand(process.execPath, args, {
        cwd: resolvedRoot,
        env: childEnv,
        maxBuffer: 32 * 1024 * 1024,
      })
      const ok = !res.error && res.status === 0
      const parsed = parseNodeTestSummary(`${res.stdout}\n${res.stderr}`)
      const summary = ok
        ? (parsed.tests !== null
          ? `${parsed.pass ?? parsed.tests} pass / ${parsed.fail ?? 0} fail / ${parsed.skipped ?? 0} skip (${parsed.tests} total)`
          : 'all tests passed')
        : (res.error
          || (parsed.fail !== null ? `${parsed.pass ?? 0} pass / ${parsed.fail} fail` : `exited with code ${res.status}`))
      checks.push({
        id: 'test-suite',
        category: 'static',
        name: 'Full test suite',
        status: ok ? 'pass' : 'fail',
        ok,
        summary,
        durationMs: roundMs(performance.now() - t0),
        details: {
          command: ['node', ...args],
          exitCode: res.status,
          error: res.error,
          stats: parsed,
          stderr: tailLines(res.stderr, 20),
          stdoutTail: ok ? undefined : tailLines(res.stdout, 20),
        },
      })
    }
  }

  const totalDurationMs = performance.now() - startedAt
  const summary = summarizeChecks(checks, totalDurationMs)
  return {
    ok: summary.failed === 0,
    version: REPORT_VERSION,
    rootDir: resolvedRoot,
    checks,
    summary,
  }
}

/**
 * Extract the latest DSH web auth token from log text, preferring entries matching `port`.
 */
export function extractLatestToken(logText, port) {
  const lines = String(logText ?? '').split('\n')
  const portPattern = port !== undefined && port !== null
    ? new RegExp(`:${Number(port)}\\/\\?token=([A-Za-z0-9._~-]+)`)
    : null
  const genericPatterns = [
    /[?&]token=([A-Za-z0-9._~-]+)/,
    /\btoken[=:]\s*([A-Za-z0-9._~-]{8,})/i,
  ]

  if (portPattern) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(portPattern)
      if (m) return m[1]
    }
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    for (const pat of genericPatterns) {
      const m = lines[i].match(pat)
      if (m) return m[1]
    }
  }
  return null
}

function extractCookieHeader(headers) {
  let rawCookies = []
  if (typeof headers?.getSetCookie === 'function') {
    rawCookies = headers.getSetCookie()
  } else {
    const single = headers?.get?.('set-cookie')
    if (single) rawCookies = [single]
  }
  const pairs = rawCookies
    .map((entry) => String(entry).split(';')[0].trim())
    .filter((pair) => pair.includes('='))
  return pairs.length > 0 ? pairs.join('; ') : ''
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Probe a live local DSH instance on `port` (and optionally assert `protectPort` was not restarted).
 *
 * @param {{
 *   port: number | string,
 *   logPath?: string,
 *   protectPort?: number | string | null,
 *   token?: string | null,
 *   fetchImpl?: typeof fetch,
 *   inspectPids?: (port: number) => { available: boolean, pids: number[], error: string | null },
 *   timeoutMs?: number,
 * }} options
 */
export async function runLiveProbe({
  port,
  logPath = defaultLogPath(),
  protectPort = null,
  token,
  fetchImpl = globalThis.fetch,
  inspectPids = inspectPortPids,
  timeoutMs = DEFAULT_LIVE_TIMEOUT_MS,
} = {}) {
  const startedAt = performance.now()
  const livePort = parsePort(port, '--live-port')
  if (livePort === null) {
    throw new Error('runLiveProbe requires a valid port')
  }
  const guardedPort = protectPort !== null && protectPort !== undefined && protectPort !== ''
    ? parsePort(protectPort, '--protect-port')
    : null

  const baseUrl = `http://127.0.0.1:${livePort}`
  const checks = []
  const protectStart = guardedPort !== null ? performance.now() : 0
  const beforeProtect = guardedPort !== null ? inspectPids(guardedPort) : null
  let protectResult = null

  const requestWithTimeout = async (urlPath, extraHeaders = {}, extraInit = {}) => {
    const signal = typeof AbortSignal?.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined
    return fetchImpl(`${baseUrl}${urlPath}`, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        accept: 'application/json',
        ...extraHeaders,
      },
      ...(signal ? { signal } : {}),
      ...extraInit,
    })
  }

  let resolvedToken = token
  let tokenSource = token !== undefined ? 'explicit' : 'log'

  try {
    if (resolvedToken === undefined) {
      if (!fs.existsSync(logPath)) {
        checks.push({
          id: 'live-auth-token',
          category: 'live',
          name: 'Load auth token from log',
          status: 'fail',
          ok: false,
          summary: `log file not found: ${logPath}`,
          durationMs: 0,
          details: { logPath },
        })
      } else {
        const logText = fs.readFileSync(logPath, 'utf8')
        resolvedToken = extractLatestToken(logText, livePort)
        if (!resolvedToken) {
          checks.push({
            id: 'live-auth-token',
            category: 'live',
            name: 'Load auth token from log',
            status: 'fail',
            ok: false,
            summary: `no token found in ${logPath}`,
            durationMs: 0,
            details: { logPath },
          })
        }
      }
    }

    const authHeaders = {}
    if (resolvedToken) {
      try {
        const bootRes = await requestWithTimeout(
          `/?token=${encodeURIComponent(resolvedToken)}`,
          { accept: 'text/html,application/json' },
        )
        const cookieHeader = extractCookieHeader(bootRes.headers)
        if (cookieHeader) {
          authHeaders.cookie = cookieHeader
        } else {
          authHeaders.authorization = `Bearer ${resolvedToken}`
        }
      } catch (err) {
        checks.push({
          id: 'live-auth-bootstrap',
          category: 'live',
          name: 'Bootstrap live session auth',
          status: 'fail',
          ok: false,
          summary: `failed to connect to ${baseUrl}: ${err?.message || String(err)}`,
          durationMs: roundMs(performance.now() - startedAt),
          details: { port: livePort },
        })
      }
    }

    const canProbe = checks.every((c) => c.ok)
    if (canProbe) {
      // 1. GET /plugin/fleet/state -> 200 OK
      {
        const t0 = performance.now()
        try {
          const res = await requestWithTimeout('/plugin/fleet/state', authHeaders)
          const body = res.status === 200 ? await res.json().catch(() => null) : null
          const ok = res.status === 200 && isPlainObject(body)
          checks.push({
            id: 'live-fleet-state',
            category: 'live',
            name: 'GET /plugin/fleet/state',
            status: ok ? 'pass' : 'fail',
            ok,
            summary: ok
              ? `200 OK (${Array.isArray(body.panes) ? `${body.panes.length} panes` : 'JSON ok'})`
              : `HTTP ${res.status}${res.status === 200 ? ' (invalid JSON)' : ''}`,
            durationMs: roundMs(performance.now() - t0),
            details: { status: res.status, paneCount: Array.isArray(body?.panes) ? body.panes.length : null },
          })
        } catch (err) {
          checks.push({
            id: 'live-fleet-state',
            category: 'live',
            name: 'GET /plugin/fleet/state',
            status: 'fail',
            ok: false,
            summary: err?.message || String(err),
            durationMs: roundMs(performance.now() - t0),
          })
        }
      }

      // 2. GET /plugin/fleet/telemetry?section=perf -> 200 OK + ETag, then If-None-Match -> 304 Not Modified
      {
        const t0 = performance.now()
        try {
          const res1 = await requestWithTimeout('/plugin/fleet/telemetry?section=perf', authHeaders)
          const etag = res1.headers?.get?.('etag') || ''
          let status2 = null
          if (res1.status === 200 && etag) {
            const res2 = await requestWithTimeout('/plugin/fleet/telemetry?section=perf', {
              ...authHeaders,
              'if-none-match': etag,
            })
            status2 = res2.status
          }
          const ok = res1.status === 200 && Boolean(etag) && status2 === 304
          const summary = ok
            ? `200 OK + ETag (${etag}) -> 304 Not Modified`
            : res1.status !== 200
              ? `first request HTTP ${res1.status}`
              : !etag
                ? '200 OK but missing ETag header'
                : `revalidation returned HTTP ${status2} (expected 304)`
          checks.push({
            id: 'live-telemetry-etag',
            category: 'live',
            name: 'GET /plugin/fleet/telemetry?section=perf (ETag/304)',
            status: ok ? 'pass' : 'fail',
            ok,
            summary,
            durationMs: roundMs(performance.now() - t0),
            details: { firstStatus: res1.status, etag: etag || null, revalidateStatus: status2 },
          })
        } catch (err) {
          checks.push({
            id: 'live-telemetry-etag',
            category: 'live',
            name: 'GET /plugin/fleet/telemetry?section=perf (ETag/304)',
            status: 'fail',
            ok: false,
            summary: err?.message || String(err),
            durationMs: roundMs(performance.now() - t0),
          })
        }
      }

      // 3. GET /plugin/fleet/diagnostics -> 200 OK (cacheStats + schedulerStats present)
      {
        const t0 = performance.now()
        try {
          const res = await requestWithTimeout('/plugin/fleet/diagnostics', authHeaders)
          const body = res.status === 200 ? await res.json().catch(() => null) : null
          const hasCache = isPlainObject(body?.cacheStats)
          const hasScheduler = isPlainObject(body?.schedulerStats)
          const ok = res.status === 200 && hasCache && hasScheduler
          checks.push({
            id: 'live-diagnostics',
            category: 'live',
            name: 'GET /plugin/fleet/diagnostics',
            status: ok ? 'pass' : 'fail',
            ok,
            summary: ok
              ? '200 OK (cacheStats + schedulerStats present)'
              : res.status !== 200
                ? `HTTP ${res.status}`
                : `missing ${[!hasCache && 'cacheStats', !hasScheduler && 'schedulerStats'].filter(Boolean).join(', ')}`,
            durationMs: roundMs(performance.now() - t0),
            details: { status: res.status, hasCacheStats: hasCache, hasSchedulerStats: hasScheduler },
          })
        } catch (err) {
          checks.push({
            id: 'live-diagnostics',
            category: 'live',
            name: 'GET /plugin/fleet/diagnostics',
            status: 'fail',
            ok: false,
            summary: err?.message || String(err),
            durationMs: roundMs(performance.now() - t0),
          })
        }
      }

      // 4. GET /plugin/fleet/workspace-sync/bindings -> 200 OK (hostAttached: true)
      {
        const t0 = performance.now()
        try {
          const res = await requestWithTimeout('/plugin/fleet/workspace-sync/bindings', authHeaders)
          const body = res.status === 200 ? await res.json().catch(() => null) : null
          const hostAttached = body?.hostAttached === true
          const ok = res.status === 200 && hostAttached
          checks.push({
            id: 'live-workspace-sync-bindings',
            category: 'live',
            name: 'GET /plugin/fleet/workspace-sync/bindings',
            status: ok ? 'pass' : 'fail',
            ok,
            summary: ok
              ? '200 OK (hostAttached: true)'
              : res.status !== 200
                ? `HTTP ${res.status}`
                : `hostAttached is ${JSON.stringify(body?.hostAttached)} (expected true)`,
            durationMs: roundMs(performance.now() - t0),
            details: { status: res.status, hostAttached },
          })
        } catch (err) {
          checks.push({
            id: 'live-workspace-sync-bindings',
            category: 'live',
            name: 'GET /plugin/fleet/workspace-sync/bindings',
            status: 'fail',
            ok: false,
            summary: err?.message || String(err),
            durationMs: roundMs(performance.now() - t0),
          })
        }
      }

      // 5. GET /plugin/fleet/conflicts -> 200 OK (soft-warn if 404 before merge)
      {
        const t0 = performance.now()
        try {
          const res = await requestWithTimeout('/plugin/fleet/conflicts', authHeaders)
          let status = 'fail'
          let summary = `HTTP ${res.status}`
          if (res.status === 200) {
            status = 'pass'
            summary = '200 OK'
          } else if (res.status === 404) {
            status = 'warn'
            summary = '404 Not Found (soft-warn: endpoint not yet merged)'
          }
          checks.push({
            id: 'live-conflicts',
            category: 'live',
            name: 'GET /plugin/fleet/conflicts',
            status,
            ok: status !== 'fail',
            summary,
            durationMs: roundMs(performance.now() - t0),
            details: { status: res.status },
          })
        } catch (err) {
          checks.push({
            id: 'live-conflicts',
            category: 'live',
            name: 'GET /plugin/fleet/conflicts',
            status: 'fail',
            ok: false,
            summary: err?.message || String(err),
            durationMs: roundMs(performance.now() - t0),
          })
        }
      }
    }
  } finally {
    if (guardedPort !== null && beforeProtect) {
      const afterProtect = inspectPids(guardedPort)
      protectResult = evaluateProtectPort(guardedPort, beforeProtect, afterProtect, performance.now() - protectStart)
      checks.push(protectResult.check)
    }
  }

  const totalDurationMs = performance.now() - startedAt
  const summary = summarizeChecks(checks, totalDurationMs)
  return {
    ok: summary.failed === 0,
    version: REPORT_VERSION,
    port: livePort,
    tokenSource,
    protect: protectResult,
    checks,
    summary,
  }
}

function escapeCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function statusBadge(status) {
  if (status === 'pass') return 'PASS'
  if (status === 'warn') return 'WARN'
  if (status === 'skip') return 'SKIP'
  return 'FAIL'
}

/**
 * Format a release gate report (from runStaticChecks, runLiveProbe, or combined CLI run)
 * as a clean GitHub-Flavored Markdown scorecard.
 */
export function formatScorecard(report) {
  const checks = Array.isArray(report?.checks) ? report.checks : []
  const summary = report?.summary ?? summarizeChecks(checks, 0)
  const ok = report?.ok ?? summary.failed === 0
  const verdict = !ok
    ? 'FAIL'
    : summary.warned > 0
      ? 'PASS (WITH WARNINGS)'
      : 'PASS'

  const lines = [
    '# dsh-fleet Release Readiness Scorecard',
    '',
    `**Verdict:** ${verdict} — ${summary.passed} passed · ${summary.warned} warned · ${summary.failed} failed · ${summary.skipped} skipped (${roundMs(summary.durationMs)}ms)`,
    '',
    '| # | Scope | Check | Status | Details | Time |',
    '|---:|---|---|---|---|---:|',
  ]

  checks.forEach((check, idx) => {
    lines.push(
      `| ${idx + 1} | ${escapeCell(check.category || 'check')} | ${escapeCell(check.name || check.id)} | ${statusBadge(check.status)} | ${escapeCell(check.summary)} | ${roundMs(check.durationMs ?? 0)}ms |`,
    )
  })

  const findings = checks.filter((c) => {
    if (c.status !== 'fail' && c.status !== 'warn') return false
    const hasHits = Array.isArray(c.details?.hits) && c.details.hits.length > 0
    const hasLog = c.status === 'fail' && Boolean(c.details?.stderr || c.details?.stdoutTail)
    return hasHits || hasLog
  })
  if (findings.length > 0) {
    lines.push('', '## Findings', '')
    for (const check of findings) {
      lines.push(`### ${check.name} (${statusBadge(check.status)})`)
      if (Array.isArray(check.details?.hits) && check.details.hits.length > 0) {
        for (const hit of check.details.hits.slice(0, 10)) {
          const tag = hit.reason ? ` [${hit.reason}]` : ''
          lines.push(`- \`${hit.file}:${hit.line}\`${tag}: ${hit.snippet}`)
        }
        if (check.details.count > 10) {
          lines.push(`- ... and ${check.details.count - 10} more`)
        }
      } else {
        const excerpt = [check.details?.stderr, check.details?.stdoutTail].filter(Boolean).join('\n').trim()
        if (excerpt) {
          lines.push('```text', excerpt, '```')
        }
      }
      lines.push('')
    }
  }

  return `${lines.join('\n').trimEnd()}\n`
}

export function parseCliArgs(argv = process.argv.slice(2)) {
  const opts = {
    json: false,
    skipTests: false,
    taste: false,
    livePort: null,
    logPath: null,
    protectPort: null,
    rootDir: DEFAULT_ROOT,
    help: false,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const nextValue = (flag) => {
      if (i + 1 >= argv.length) throw new Error(`${flag} requires a value`)
      return argv[++i]
    }
    if (arg === '--json') opts.json = true
    else if (arg === '--skip-tests') opts.skipTests = true
    else if (arg === '--taste') opts.taste = true
    else if (arg === '--help' || arg === '-h') opts.help = true
    else if (arg.startsWith('--live-port=')) opts.livePort = parsePort(arg.slice('--live-port='.length), '--live-port')
    else if (arg === '--live-port') opts.livePort = parsePort(nextValue('--live-port'), '--live-port')
    else if (arg.startsWith('--log-path=')) opts.logPath = arg.slice('--log-path='.length)
    else if (arg === '--log-path') opts.logPath = nextValue('--log-path')
    else if (arg.startsWith('--protect-port=')) opts.protectPort = parsePort(arg.slice('--protect-port='.length), '--protect-port')
    else if (arg === '--protect-port') opts.protectPort = parsePort(nextValue('--protect-port'), '--protect-port')
    else if (arg.startsWith('--root=')) opts.rootDir = path.resolve(arg.slice('--root='.length))
    else if (arg === '--root') opts.rootDir = path.resolve(nextValue('--root'))
    else throw new Error(`unknown flag: ${arg}`)
  }

  return opts
}

function usageText() {
  return [
    'Usage: node scripts/release-verify.mjs [options]',
    '',
    'Options:',
    '  --json                   Output strict JSON report instead of Markdown scorecard',
    '  --skip-tests             Skip full node --test suite (static checks only)',
    '  --taste                  Run scripts/taste-gate.mjs browser visual & taste gate',
    '  --live-port=<port>       Probe live local DSH instance on <port>',
    '  --log-path=<path>        Log file to read latest DSH auth token from (default: ~/.dsh-test/web.log)',
    '  --protect-port=<port>    Assert listening PID on <port> does not change before/after',
    '  --root=<dir>             Repository root directory (default: repo root)',
    '  -h, --help               Show this help message',
  ].join('\n')
}

export function runTasteSubgate({
  rootDir = DEFAULT_ROOT,
  port = 3082,
  protectPort = null,
  logPath = null,
  runCommand = defaultRunCommand,
} = {}) {
  const t0 = performance.now()
  const scriptPath = path.join(path.resolve(rootDir), 'scripts', 'taste-gate.mjs')
  const args = [scriptPath, '--json', `--port=${port}`]
  if (protectPort !== null && protectPort !== undefined) {
    args.push(`--protect-port=${protectPort}`)
  } else {
    args.push('--protect-port=none')
  }
  if (logPath) {
    args.push(`--log-path=${logPath}`)
  }
  const res = runCommand(process.execPath, args, {
    cwd: path.resolve(rootDir),
    maxBuffer: 16 * 1024 * 1024,
  })
  let parsed = null
  if (res.stdout && res.stdout.trim()) {
    try {
      parsed = JSON.parse(res.stdout)
    } catch {
      parsed = null
    }
  }
  if (parsed && Array.isArray(parsed.checks)) {
    return parsed
  }
  const summary = res.error || tailLines(res.stderr || res.stdout, 3) || `taste-gate exited with code ${res.status}`
  const failCheck = {
    id: 'taste-gate-exec',
    category: 'taste',
    name: 'V15 Taste Gate execution',
    status: 'fail',
    ok: false,
    summary,
    durationMs: roundMs(performance.now() - t0),
    details: { exitCode: res.status, error: res.error, stderr: tailLines(res.stderr, 15) },
  }
  return {
    ok: false,
    checks: [failCheck],
    summary: summarizeChecks([failCheck], performance.now() - t0),
  }
}

export async function runReleaseGate(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv)
  if (opts.help) {
    process.stdout.write(`${usageText()}\n`)
    return { exitCode: 0, report: null }
  }

  const startedAt = performance.now()
  const resolvedLogPath = (opts.livePort !== null || opts.taste) ? (opts.logPath || defaultLogPath()) : opts.logPath
  const protectStart = opts.protectPort !== null ? performance.now() : 0
  const beforeProtect = opts.protectPort !== null ? inspectPortPids(opts.protectPort) : null

  let staticReport
  let liveReport = null
  let tasteReport = null
  let protectReport = null

  try {
    staticReport = runStaticChecks({
      rootDir: opts.rootDir,
      skipTests: opts.skipTests,
    })

    if (opts.livePort !== null) {
      liveReport = await runLiveProbe({
        port: opts.livePort,
        logPath: resolvedLogPath,
        protectPort: null,
      })
    }

    if (opts.taste) {
      tasteReport = runTasteSubgate({
        rootDir: opts.rootDir,
        port: opts.livePort ?? 3082,
        protectPort: opts.protectPort,
        logPath: resolvedLogPath,
      })
    }
  } finally {
    if (opts.protectPort !== null && beforeProtect) {
      const afterProtect = inspectPortPids(opts.protectPort)
      protectReport = evaluateProtectPort(
        opts.protectPort,
        beforeProtect,
        afterProtect,
        performance.now() - protectStart,
      )
    }
  }

  const allChecks = [
    ...(staticReport?.checks ?? []),
    ...(liveReport?.checks ?? []),
    ...(tasteReport?.checks ?? []),
    ...(protectReport ? [protectReport.check] : []),
  ]
  const totalDurationMs = performance.now() - startedAt
  const summary = summarizeChecks(allChecks, totalDurationMs)

  const report = {
    ok: summary.failed === 0,
    version: REPORT_VERSION,
    generatedAt: new Date().toISOString(),
    rootDir: path.resolve(opts.rootDir),
    options: {
      skipTests: opts.skipTests,
      taste: opts.taste,
      livePort: opts.livePort,
      logPath: resolvedLogPath,
      protectPort: opts.protectPort,
    },
    summary,
    static: staticReport,
    live: liveReport,
    taste: tasteReport,
    protect: protectReport,
    checks: allChecks,
  }

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    process.stdout.write(formatScorecard(report))
  }

  return { exitCode: report.ok ? 0 : 1, report }
}

function isDirectRun() {
  if (!process.argv[1]) return false
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]))
  } catch {
    return fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
  }
}

if (isDirectRun()) {
  runReleaseGate().then(
    ({ exitCode }) => {
      process.exitCode = exitCode
    },
    (error) => {
      process.stderr.write(`release-verify: ${error?.message || String(error)}\n`)
      process.exitCode = 1
    },
  )
}
