/**
 * Fleet V6 CI/CD Integration:
 *  - Detects Git remote provider (`github` | `gitlab` | `other`), branch, and local workflow YAML files
 *  - Queries authenticated `gh` CLI (PR checks + recent Workflow Runs), failed step logs, and rerun
 *  - Probes local CI/CD toolchain (`gh`, `glab`, `git`) with 60s caching for Connections Hub
 *  - Zero external dependencies, `shell: false`, strict numeric `runId` validation, injectable runner for tests
 */
import { spawn as nodeSpawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const DEFAULT_TIMEOUT_MS = 6000
const DEFAULT_MAX_STDOUT_BYTES = 256 * 1024
const MAX_WORKFLOW_BYTES = 16 * 1024
const MAX_FAILED_LOG_BYTES = 16 * 1024
const MAX_STDERR_BYTES = 16 * 1024
const PROBE_CACHE_TTL_MS = 60_000
const RUN_ID_RE = /^\d{1,20}$/
const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g
const HIGH_SIGNAL_LOG_RE = /\b(?:error|failed|failure|fatal|exception|traceback|assertionerror|panic|err!|not ok|exit code [1-9])\b|##\[error\]|✖|✗/i

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function defaultRunCmd(spawnFn, cmd, args, { cwd, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_STDOUT_BYTES } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      const options = { shell: false, stdio: ['ignore', 'pipe', 'pipe'] }
      if (typeof cwd === 'string' && cwd !== '') options.cwd = cwd
      child = spawnFn(cmd, args, options)
    } catch (error) {
      resolve({
        ok: false,
        code: -1,
        stdout: '',
        stderr: String(error?.message ?? ''),
        truncated: false,
        notFound: error?.code === 'ENOENT',
      })
      return
    }

    const outChunks = []
    const errChunks = []
    let outBytes = 0
    let errBytes = 0
    let truncated = false
    let settled = false
    let killTimer = null

    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(killTimer)
      resolve(result)
    }

    const timer = setTimeout(() => {
      try { child.kill('SIGTERM') } catch { /* already exited */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* already exited */ }
      }, 1000)
      killTimer.unref?.()
      finish({
        ok: false,
        code: -1,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: 'command timed out',
        truncated,
        notFound: false,
        timedOut: true,
      })
    }, timeoutMs)
    timer.unref?.()

    child.stdout?.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      if (outBytes >= maxBytes) {
        truncated = true
        return
      }
      const remaining = maxBytes - outBytes
      if (buf.length > remaining) {
        outChunks.push(buf.subarray(0, remaining))
        outBytes += remaining
        truncated = true
      } else {
        outChunks.push(buf)
        outBytes += buf.length
      }
    })

    child.stderr?.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      if (errBytes >= MAX_STDERR_BYTES) return
      const remaining = MAX_STDERR_BYTES - errBytes
      errChunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf)
      errBytes += Math.min(buf.length, remaining)
    })

    child.once('error', (error) => {
      finish({
        ok: false,
        code: -1,
        stdout: '',
        stderr: String(error?.message ?? ''),
        truncated: false,
        notFound: error?.code === 'ENOENT',
      })
    })

    child.once('close', (code) => {
      finish({
        ok: code === 0,
        code: typeof code === 'number' ? code : -1,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        truncated,
        notFound: false,
      })
    })
  })
}

function getRunner(opts = {}) {
  if (typeof opts.runner === 'function') {
    return (cmd, args, runOpts) => Promise.resolve(opts.runner(cmd, args, runOpts))
  }
  const spawnFn = typeof opts.spawn === 'function' ? opts.spawn : nodeSpawn
  return (cmd, args, runOpts) => defaultRunCmd(spawnFn, cmd, args, runOpts)
}

function isInsideDir(root, candidate) {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  return candidate.startsWith(prefix)
}

function stripQuotes(value) {
  const trimmed = String(value ?? '').trim()
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

/**
 * Parse a Git remote URL (HTTPS, SSH URL, or SCP-style SSH) into `{ provider, repo, host, remoteUrl }`.
 */
export function parseGitRemoteUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    return { provider: 'other', repo: null, host: null, remoteUrl: null }
  }
  const remoteUrl = rawUrl.trim()
  let host = null
  let repoPath = null

  // SCP-style: git@github.com:owner/repo.git
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/.exec(remoteUrl)
  if (scp && !remoteUrl.includes('://')) {
    host = scp[1].toLowerCase()
    repoPath = scp[2]
  } else {
    try {
      const parsed = new URL(remoteUrl)
      host = parsed.hostname.toLowerCase()
      repoPath = parsed.pathname.replace(/^\/+/, '')
    } catch {
      return { provider: 'other', repo: null, host: null, remoteUrl }
    }
  }

  const repo = repoPath
    ? repoPath.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '') || null
    : null

  let provider = 'other'
  if (host === 'github.com' || host.endsWith('.github.com') || host.includes('github')) {
    provider = 'github'
  } else if (host === 'gitlab.com' || host.endsWith('.gitlab.com') || host.includes('gitlab')) {
    provider = 'gitlab'
  }

  return { provider, repo, host, remoteUrl }
}

/**
 * Pure regex/line parser for GitHub Actions, GitLab CI, and CircleCI workflow YAML files.
 */
export function parseWorkflowYamlSummary(text, { fileName = '', provider = 'github' } = {}) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  let name = ''
  const triggers = []
  const addTrigger = (value) => {
    const clean = stripQuotes(value).replace(/:$/, '').trim()
    if (clean !== '' && !triggers.includes(clean)) triggers.push(clean)
  }

  if (provider === 'github') {
    let inOnBlock = false
    let onIndent = null

    for (const rawLine of lines) {
      const noComment = rawLine.replace(/\s+#.*$/, '')
      if (noComment.trim() === '' || noComment.trim().startsWith('#')) continue

      const indent = rawLine.length - rawLine.trimStart().length
      const trimmed = noComment.trim()

      if (indent === 0) {
        inOnBlock = false
        onIndent = null

        const nameMatch = /^name\s*:\s*(.+)$/.exec(trimmed)
        if (nameMatch && name === '') {
          name = stripQuotes(nameMatch[1])
          continue
        }

        const onMatch = /^['"]?on['"]?\s*:\s*(.*)$/.exec(trimmed)
        if (onMatch) {
          const rest = onMatch[1].trim()
          if (rest === '') {
            inOnBlock = true
          } else if (rest.startsWith('[') && rest.endsWith(']')) {
            for (const item of rest.slice(1, -1).split(',')) addTrigger(item)
          } else {
            addTrigger(rest)
          }
        }
        continue
      }

      if (inOnBlock) {
        if (onIndent === null) onIndent = indent
        if (indent === onIndent) {
          if (trimmed.startsWith('- ')) {
            addTrigger(trimmed.slice(2))
          } else {
            const keyMatch = /^([A-Za-z0-9_.-]+)\s*:/.exec(trimmed)
            if (keyMatch) addTrigger(keyMatch[1])
          }
        }
      }
    }
  } else if (provider === 'gitlab') {
    name = 'GitLab CI'
    let inStages = false
    for (const rawLine of lines) {
      const noComment = rawLine.replace(/\s+#.*$/, '')
      const trimmed = noComment.trim()
      if (trimmed === '') continue
      const indent = rawLine.length - rawLine.trimStart().length
      if (indent === 0) {
        inStages = false
        const stagesInline = /^stages\s*:\s*\[(.+)\]$/.exec(trimmed)
        if (stagesInline) {
          for (const item of stagesInline[1].split(',')) addTrigger(item)
        } else if (/^stages\s*:\s*$/.test(trimmed)) {
          inStages = true
        }
      } else if (inStages && trimmed.startsWith('- ')) {
        addTrigger(trimmed.slice(2))
      }
    }
  } else if (provider === 'circleci') {
    name = 'CircleCI'
    let inWorkflows = false
    let wfIndent = null
    for (const rawLine of lines) {
      const noComment = rawLine.replace(/\s+#.*$/, '')
      const trimmed = noComment.trim()
      if (trimmed === '') continue
      const indent = rawLine.length - rawLine.trimStart().length
      if (indent === 0) {
        inWorkflows = /^workflows\s*:\s*$/.test(trimmed)
        wfIndent = null
      } else if (inWorkflows) {
        if (wfIndent === null) wfIndent = indent
        if (indent === wfIndent) {
          const keyMatch = /^([A-Za-z0-9_.-]+)\s*:/.exec(trimmed)
          if (keyMatch && keyMatch[1] !== 'version') addTrigger(keyMatch[1])
        }
      }
    }
  }

  if (name === '') {
    name = fileName.replace(/\.(?:ya?ml)$/i, '') || 'workflow'
  }

  return { name, triggers }
}

function readConfinedSmallFile(realCwd, relPath) {
  const full = path.resolve(realCwd, relPath)
  if (!isInsideDir(realCwd, full)) return null
  let fd = null
  try {
    const realFile = fs.realpathSync(full)
    if (!isInsideDir(realCwd, realFile)) return null
    const stat = fs.statSync(realFile)
    if (!stat.isFile()) return null
    const size = Math.min(stat.size, MAX_WORKFLOW_BYTES)
    const buf = Buffer.allocUnsafe(size)
    fd = fs.openSync(realFile, 'r')
    const n = size > 0 ? fs.readSync(fd, buf, 0, size, 0) : 0
    fs.closeSync(fd)
    fd = null
    return buf.toString('utf8', 0, n)
  } catch {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
    return null
  }
}

/**
 * Discover local CI workflow YAML files (`.github/workflows/*.yml`, `.gitlab-ci.yml`, `.circleci/config.yml`).
 */
export function discoverLocalWorkflows(cwd) {
  if (typeof cwd !== 'string' || cwd.trim() === '' || cwd.includes('\0')) return []
  let realCwd
  try {
    realCwd = fs.realpathSync(cwd)
    if (!fs.statSync(realCwd).isDirectory()) return []
  } catch {
    return []
  }

  const workflows = []

  // 1. GitHub Actions: .github/workflows/*.yml / *.yaml
  const ghDir = path.join(realCwd, '.github', 'workflows')
  try {
    const realGhDir = fs.realpathSync(ghDir)
    if (isInsideDir(realCwd, realGhDir) && fs.statSync(realGhDir).isDirectory()) {
      const entries = fs.readdirSync(realGhDir, { withFileTypes: true })
        .filter((e) => (e.isFile() || e.isSymbolicLink()) && /\.ya?ml$/i.test(e.name))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const entry of entries.slice(0, 32)) {
        const rel = `.github/workflows/${entry.name}`
        const text = readConfinedSmallFile(realCwd, rel)
        if (text === null) continue
        const parsed = parseWorkflowYamlSummary(text, { fileName: entry.name, provider: 'github' })
        workflows.push({
          path: rel,
          name: parsed.name,
          provider: 'github',
          triggers: parsed.triggers,
        })
      }
    }
  } catch {
    /* directory absent */
  }

  // 2. GitLab CI: .gitlab-ci.yml
  const gitlabText = readConfinedSmallFile(realCwd, '.gitlab-ci.yml')
  if (gitlabText !== null) {
    const parsed = parseWorkflowYamlSummary(gitlabText, { fileName: '.gitlab-ci.yml', provider: 'gitlab' })
    workflows.push({
      path: '.gitlab-ci.yml',
      name: parsed.name,
      provider: 'gitlab',
      triggers: parsed.triggers,
    })
  }

  // 3. CircleCI: .circleci/config.yml
  const circleText = readConfinedSmallFile(realCwd, '.circleci/config.yml')
  if (circleText !== null) {
    const parsed = parseWorkflowYamlSummary(circleText, { fileName: 'config.yml', provider: 'circleci' })
    workflows.push({
      path: '.circleci/config.yml',
      name: parsed.name,
      provider: 'circleci',
      triggers: parsed.triggers,
    })
  }

  return workflows
}

function isAuthError(stderr) {
  return /gh auth login|not logged into any github|authentication|bad credentials|unauthorized|http 401|token.*invalid|glab auth login/i.test(String(stderr ?? ''))
}

function isNoPrError(stderr) {
  return /no pull requests found|no open pull requests|could not resolve to a pullrequest/i.test(String(stderr ?? ''))
}

function normalizeRun(raw) {
  if (!isObject(raw)) return null
  const databaseId = raw.databaseId ?? raw.id ?? null
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : null
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : null
  let durationMs = null
  if (createdAt && updatedAt) {
    const diff = Date.parse(updatedAt) - Date.parse(createdAt)
    if (Number.isFinite(diff) && diff >= 0) durationMs = diff
  }
  return {
    databaseId,
    name: typeof raw.name === 'string' ? raw.name : '',
    displayTitle: typeof raw.displayTitle === 'string' ? raw.displayTitle : (typeof raw.name === 'string' ? raw.name : ''),
    status: typeof raw.status === 'string' ? raw.status : 'unknown',
    conclusion: typeof raw.conclusion === 'string' ? raw.conclusion : null,
    event: typeof raw.event === 'string' ? raw.event : '',
    createdAt,
    updatedAt,
    durationMs,
    url: typeof raw.url === 'string' ? raw.url : null,
    headSha: typeof raw.headSha === 'string' ? raw.headSha : null,
  }
}

function normalizePr(raw) {
  if (!isObject(raw)) return null
  const rollup = Array.isArray(raw.statusCheckRollup) ? raw.statusCheckRollup : []
  return {
    number: typeof raw.number === 'number' ? raw.number : null,
    title: typeof raw.title === 'string' ? raw.title : '',
    state: typeof raw.state === 'string' ? raw.state : '',
    mergeable: typeof raw.mergeable === 'string' ? raw.mergeable : null,
    reviewDecision: typeof raw.reviewDecision === 'string' ? raw.reviewDecision : null,
    url: typeof raw.url === 'string' ? raw.url : null,
    headRefName: typeof raw.headRefName === 'string' ? raw.headRefName : null,
    baseRefName: typeof raw.baseRefName === 'string' ? raw.baseRefName : null,
    statusCheckRollup: rollup,
  }
}

/**
 * Inspect Git provider, branch, local workflow definitions, PR checks, and recent CI runs.
 */
export async function inspectCiCd(cwd, opts = {}) {
  const runner = getRunner(opts)
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS
  const limit = Number.isFinite(Number(opts.limit)) ? Math.max(1, Math.min(20, Math.floor(Number(opts.limit)))) : 8
  const workflows = discoverLocalWorkflows(cwd)

  if (typeof cwd !== 'string' || cwd.trim() === '') {
    return {
      ok: true,
      provider: 'other',
      cliAvailable: false,
      authOk: false,
      repo: null,
      branch: null,
      workflows,
      pr: null,
      runs: [],
      error: 'invalid-cwd',
    }
  }

  const [remoteRes, branchRes] = await Promise.all([
    runner('git', ['remote', 'get-url', 'origin'], { cwd, timeoutMs, maxBytes: 4096 }),
    runner('git', ['branch', '--show-current'], { cwd, timeoutMs, maxBytes: 4096 }),
  ])

  const remoteInfo = parseGitRemoteUrl(remoteRes.ok ? remoteRes.stdout.trim() : '')
  const branch = branchRes.ok && branchRes.stdout.trim() !== '' ? branchRes.stdout.trim() : null

  if (remoteInfo.provider !== 'github') {
    let cliAvailable = false
    let authOk = false
    let error = null
    if (remoteInfo.provider === 'gitlab') {
      const glabVer = await runner('glab', ['--version'], { cwd, timeoutMs, maxBytes: 4096 })
      cliAvailable = Boolean(glabVer.ok && !glabVer.notFound)
      if (cliAvailable) {
        const glabAuth = await runner('glab', ['auth', 'status'], { cwd, timeoutMs, maxBytes: 4096 })
        authOk = Boolean(glabAuth.ok)
      }
    }
    return {
      ok: true,
      provider: remoteInfo.provider,
      cliAvailable,
      authOk,
      repo: remoteInfo.repo,
      branch,
      workflows,
      pr: null,
      runs: [],
      error,
    }
  }

  // GitHub provider: query PR view and workflow runs via `gh`.
  const prArgs = [
    'pr',
    'view',
    '--json',
    'number,title,state,mergeable,reviewDecision,url,headRefName,baseRefName,statusCheckRollup',
  ]
  const runArgs = ['run', 'list']
  if (branch !== null && !branch.startsWith('-') && !/[\s\0]/.test(branch)) {
    runArgs.push('--branch', branch)
  }
  runArgs.push(
    '--limit',
    String(limit),
    '--json',
    'databaseId,name,displayTitle,status,conclusion,event,createdAt,updatedAt,url,headSha',
  )

  const [prRes, runsRes] = await Promise.all([
    runner('gh', prArgs, { cwd, timeoutMs, maxBytes: DEFAULT_MAX_STDOUT_BYTES }),
    runner('gh', runArgs, { cwd, timeoutMs, maxBytes: DEFAULT_MAX_STDOUT_BYTES }),
  ])

  if (prRes.notFound || runsRes.notFound) {
    return {
      ok: true,
      provider: 'github',
      cliAvailable: false,
      authOk: false,
      repo: remoteInfo.repo,
      branch,
      workflows,
      pr: null,
      runs: [],
      error: 'gh-not-installed',
    }
  }

  if ((!prRes.ok && isAuthError(prRes.stderr)) || (!runsRes.ok && isAuthError(runsRes.stderr))) {
    return {
      ok: true,
      provider: 'github',
      cliAvailable: true,
      authOk: false,
      repo: remoteInfo.repo,
      branch,
      workflows,
      pr: null,
      runs: [],
      error: 'gh-not-authenticated',
    }
  }

  let pr = null
  let error = null
  if (prRes.ok && prRes.stdout.trim() !== '') {
    try {
      pr = normalizePr(JSON.parse(prRes.stdout))
    } catch {
      error = 'pr-json-parse-failed'
    }
  } else if (!prRes.ok && !isNoPrError(prRes.stderr) && prRes.stderr.trim() !== '') {
    error = prRes.stderr.trim().slice(0, 240)
  }

  let runs = []
  if (runsRes.ok && runsRes.stdout.trim() !== '') {
    try {
      const parsed = JSON.parse(runsRes.stdout)
      if (Array.isArray(parsed)) {
        runs = parsed.map(normalizeRun).filter((item) => item !== null)
      }
    } catch {
      error ??= 'runs-json-parse-failed'
    }
  } else if (!runsRes.ok && runsRes.stderr.trim() !== '') {
    error ??= runsRes.stderr.trim().slice(0, 240)
  }

  return {
    ok: true,
    provider: 'github',
    cliAvailable: true,
    authOk: true,
    repo: remoteInfo.repo,
    branch,
    workflows,
    pr,
    runs,
    error,
  }
}

function validateRunId(runId) {
  const str = typeof runId === 'number' && Number.isInteger(runId) && runId > 0
    ? String(runId)
    : typeof runId === 'string'
      ? runId.trim()
      : ''
  if (!RUN_ID_RE.test(str)) return null
  return str
}

function trimFailedLogs(rawText, maxBytes = MAX_FAILED_LOG_BYTES) {
  const clean = String(rawText ?? '')
    .replace(ANSI_ESCAPE_RE, '')
    .replace(/\r\n/g, '\n')
  const rawBytes = Buffer.byteLength(clean, 'utf8')
  if (rawBytes <= maxBytes) {
    return { logs: clean.trim(), truncated: false }
  }

  // Keep high-signal error lines plus the trailing tail within maxBytes.
  const lines = clean.split('\n').filter((line) => line.trim() !== '')
  const tailBudget = Math.floor(maxBytes * 0.7)
  const signalBudget = maxBytes - tailBudget

  const tailLines = []
  let tailBytes = 0
  let tailStartIdx = lines.length
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const lineBytes = Buffer.byteLength(lines[i], 'utf8') + 1
    if (tailBytes + lineBytes > tailBudget && tailLines.length > 0) break
    tailLines.push(lines[i])
    tailBytes += lineBytes
    tailStartIdx = i
  }
  tailLines.reverse()

  const signalLines = []
  let signalBytes = 0
  for (let i = 0; i < tailStartIdx; i += 1) {
    if (!HIGH_SIGNAL_LOG_RE.test(lines[i])) continue
    const lineBytes = Buffer.byteLength(lines[i], 'utf8') + 1
    if (signalBytes + lineBytes > signalBudget) break
    signalLines.push(lines[i])
    signalBytes += lineBytes
  }

  let combined = signalLines.length > 0
    ? [...signalLines, '--- [trailing failed step output] ---', ...tailLines].join('\n')
    : tailLines.join('\n')

  if (Buffer.byteLength(combined, 'utf8') > maxBytes) {
    const buf = Buffer.from(combined, 'utf8')
    combined = buf.subarray(buf.length - maxBytes).toString('utf8')
  }

  return { logs: combined.trim(), truncated: true }
}

/**
 * Fetch failed step logs for a GitHub Actions run (`gh run view <runId> --log-failed`),
 * trimmed to at most 16KB of high-signal lines.
 */
export async function fetchFailedCiLogs(cwd, runId, opts = {}) {
  const cleanRunId = validateRunId(runId)
  if (cleanRunId === null) {
    return { ok: false, runId: String(runId ?? ''), logs: '', truncated: false, error: 'invalid-run-id' }
  }

  const runner = getRunner(opts)
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS
  const res = await runner('gh', ['run', 'view', cleanRunId, '--log-failed'], {
    cwd,
    timeoutMs,
    maxBytes: DEFAULT_MAX_STDOUT_BYTES,
  })

  if (res.notFound) {
    return { ok: false, runId: cleanRunId, logs: '', truncated: false, error: 'gh-not-installed' }
  }
  if (!res.ok) {
    return {
      ok: false,
      runId: cleanRunId,
      logs: '',
      truncated: false,
      error: isAuthError(res.stderr) ? 'gh-not-authenticated' : (res.stderr.trim().slice(0, 240) || 'log-fetch-failed'),
    }
  }

  const trimmed = trimFailedLogs(res.stdout, MAX_FAILED_LOG_BYTES)
  return {
    ok: true,
    runId: cleanRunId,
    logs: trimmed.logs,
    truncated: Boolean(res.truncated || trimmed.truncated),
    error: null,
  }
}

/**
 * Rerun failed jobs for a GitHub Actions run (`gh run rerun <runId> --failed`).
 */
export async function rerunCiWorkflow(cwd, runId, opts = {}) {
  const cleanRunId = validateRunId(runId)
  if (cleanRunId === null) {
    return { ok: false, runId: String(runId ?? ''), message: '', error: 'invalid-run-id' }
  }

  const runner = getRunner(opts)
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS
  const res = await runner('gh', ['run', 'rerun', cleanRunId, '--failed'], {
    cwd,
    timeoutMs,
    maxBytes: 16 * 1024,
  })

  if (res.notFound) {
    return { ok: false, runId: cleanRunId, message: '', error: 'gh-not-installed' }
  }
  if (!res.ok) {
    return {
      ok: false,
      runId: cleanRunId,
      message: '',
      error: isAuthError(res.stderr) ? 'gh-not-authenticated' : (res.stderr.trim().slice(0, 240) || 'rerun-failed'),
    }
  }

  return {
    ok: true,
    runId: cleanRunId,
    message: res.stdout.trim() || `Triggered rerun for failed jobs of run ${cleanRunId}`,
    error: null,
  }
}

/**
 * Build a concise Agent repair prompt from a failed CI run and trimmed failure logs.
 */
export function buildCiRepairPrompt({ repo = null, branch = null, pr = null, run = null, failedLogs = '' } = {}) {
  const lines = ['请分析以下远端 CI 失败原因并修复代码：']
  const meta = []
  if (repo) meta.push(`仓库: ${repo}`)
  if (branch) meta.push(`分支: ${branch}`)
  if (isObject(pr) && pr.number) {
    meta.push(`PR: #${pr.number} ${pr.title || ''}${pr.url ? ` (${pr.url})` : ''}`.trim())
  }
  if (isObject(run)) {
    const runTitle = run.displayTitle || run.name || (run.databaseId ? `#${run.databaseId}` : 'workflow')
    meta.push(`失败流水线: ${runTitle}${run.conclusion ? ` [${run.conclusion}]` : ''}${run.headSha ? ` @ ${String(run.headSha).slice(0, 7)}` : ''}`)
    if (run.url) meta.push(`CI 链接: ${run.url}`)
  }
  if (meta.length > 0) lines.push(meta.join('\n'))

  const cleanLogs = typeof failedLogs === 'string' ? trimFailedLogs(failedLogs, 12 * 1024).logs : ''
  if (cleanLogs !== '') {
    lines.push('失败日志摘录：\n```\n' + cleanLogs + '\n```')
  }

  lines.push('要求：定位失败根因并实施最小必要修复，在本地运行对应测试和检查确认通过后汇报修复内容。')
  return lines.join('\n\n')
}

const DEFAULT_CACHE_KEY = Symbol('default-ci-probe-cache')
const probeCaches = new WeakMap()
let defaultProbeCache = null

function readProbeCache(key, now) {
  const entry = key === DEFAULT_CACHE_KEY ? defaultProbeCache : probeCaches.get(key)
  if (!entry) return null
  if (now - entry.at < PROBE_CACHE_TTL_MS) return entry.value
  return null
}

function writeProbeCache(key, now, value) {
  const entry = { at: now, value }
  if (key === DEFAULT_CACHE_KEY) defaultProbeCache = entry
  else probeCaches.set(key, entry)
}

export function clearCiToolsCache() {
  defaultProbeCache = null
}

function extractVersionLine(stdout) {
  const first = String(stdout ?? '').split(/\r?\n/).find((l) => l.trim() !== '')
  return first ? first.trim().slice(0, 120) : null
}

/**
 * Probe whether `gh`, `glab`, and `git` are installed & authenticated (cached 60s).
 */
export async function probeCiTools(opts = {}) {
  const nowFn = typeof opts.now === 'function' ? opts.now : Date.now
  const now = Number(nowFn())
  const cacheKey = typeof opts.runner === 'function' ? opts.runner : DEFAULT_CACHE_KEY

  if (opts.force !== true) {
    const cached = readProbeCache(cacheKey, now)
    if (cached !== null) {
      return {
        ...cached,
        cached: true,
        tools: {
          git: { ...cached.tools.git },
          gh: { ...cached.tools.gh },
          glab: { ...cached.tools.glab },
        },
      }
    }
  }

  const runner = getRunner(opts)
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS

  const probeTool = async (bin, checkAuth) => {
    const verRes = await runner(bin, ['--version'], { timeoutMs, maxBytes: 4096 })
    if (!verRes.ok || verRes.notFound) {
      return { installed: false, authOk: false, version: null }
    }
    const version = extractVersionLine(verRes.stdout)
    if (!checkAuth) {
      return { installed: true, authOk: true, version }
    }
    const authRes = await runner(bin, ['auth', 'status'], { timeoutMs, maxBytes: 8192 })
    return {
      installed: true,
      authOk: Boolean(authRes.ok),
      version,
    }
  }

  const [git, gh, glab] = await Promise.all([
    probeTool('git', false),
    probeTool('gh', true),
    probeTool('glab', true),
  ])

  const result = {
    ok: true,
    checkedAt: now,
    cached: false,
    tools: { git, gh, glab },
  }
  writeProbeCache(cacheKey, now, result)
  return result
}
