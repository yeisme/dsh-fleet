import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  inspectGit,
  inspectBlame,
  inspectHistory,
  runGitAction,
  validateGitBase,
} from '../lib/fleet/git-inspector.js'
import {
  GUARDRAIL_PRESETS,
  GuardrailStore,
  discoverProjectRules,
  auditDiffGuardrails,
  buildGuardrailPrompt,
  buildGuardrailRepairPrompt,
} from '../lib/fleet/guardrails.js'
import {
  inspectCiCd,
  fetchFailedCiLogs,
  rerunCiWorkflow,
  discoverLocalWorkflows,
  buildCiRepairPrompt,
  probeCiTools,
  parseGitRemoteUrl,
} from '../lib/fleet/cicd.js'
import {
  PaneMetricsEngine,
  classifyToolName,
  computeMetricsFromRecords,
  computePercentiles,
} from '../lib/fleet/pane-metrics.js'
import { FleetTelemetry } from '../lib/fleet/telemetry.js'

const temps = []
function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  temps.push(dir)
  return dir
}
after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true })
})

function initDemoRepo() {
  const repoDir = makeTempDir('dsh-v6-gitlens-')
  const git = (...args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', stdio: 'pipe' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'dev@example.com')
  git('config', 'user.name', 'Dev One')
  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(repoDir, 'src', 'app.js'), 'const a = 1\nconst b = 2\nconst c = 3\n', 'utf8')
  git('add', 'src/app.js')
  git('commit', '-m', 'feat: initial app')
  const sha1 = git('rev-parse', 'HEAD').trim()

  git('config', 'user.name', 'Dev Two')
  fs.writeFileSync(path.join(repoDir, 'src', 'app.js'), 'const a = 1\nconst b = 20\nconst c = 3\nconst d = 4\n', 'utf8')
  git('add', 'src/app.js')
  git('commit', '-m', 'fix: update b and add d')
  const sha2 = git('rev-parse', 'HEAD').trim()

  return { repoDir, git, sha1, sha2 }
}

describe('V6 GitLens Backend (lib/fleet/git-inspector.js)', () => {
  it('validates base refs safely and rejects option injection', () => {
    assert.deepEqual(validateGitBase(undefined), { ok: true, base: 'working', kind: 'named' })
    assert.deepEqual(validateGitBase('staged'), { ok: true, base: 'staged', kind: 'named' })
    assert.deepEqual(validateGitBase('head1'), { ok: true, base: 'head1', kind: 'named' })
    assert.deepEqual(validateGitBase('main'), { ok: true, base: 'main', kind: 'named' })
    assert.deepEqual(validateGitBase('deadbeef'), { ok: true, base: 'deadbeef', kind: 'sha' })

    for (const bad of ['--exec=id', '-p', '--cached', 'HEAD;rm', 'main..HEAD', 'xyz', 'a'.repeat(41)]) {
      assert.equal(validateGitBase(bad).ok, false, `expected ${bad} to be rejected`)
    }
  })

  it('supports multi-base diff (working, staged, head1, main, commit SHA) and ignoreWhitespace (-w)', async () => {
    const { repoDir, git, sha1 } = initDemoRepo()

    // Branch off main to test `base: 'main'`.
    git('checkout', '-b', 'feat/v6-diff')
    fs.writeFileSync(path.join(repoDir, 'src', 'feature.js'), 'export const v = 1\n', 'utf8')
    git('add', 'src/feature.js')
    git('commit', '-m', 'feat: add feature file')

    // Stage one file and make a whitespace-only unstaged change to another.
    fs.writeFileSync(path.join(repoDir, 'src', 'staged.js'), 'export const s = true\n', 'utf8')
    git('add', 'src/staged.js')
    fs.writeFileSync(path.join(repoDir, 'src', 'app.js'), 'const a = 1   \nconst b = 20\nconst c = 3\nconst d = 4\n', 'utf8')

    // Reject bad base before running git.
    const badRes = await inspectGit(repoDir, { base: '--no-index' })
    assert.equal(badRes.ok, false)
    assert.equal(badRes.error, 'invalid-base')

    // Working diff shows whitespace change; ignoreWhitespace hides it.
    const wsVisible = await inspectGit(repoDir, { base: 'working', ignoreWhitespace: false })
    assert.equal(wsVisible.ok, true)
    assert.ok(wsVisible.diff.includes('+const a = 1   '))

    const wsIgnored = await inspectGit(repoDir, { base: 'working', ignoreWhitespace: true })
    assert.equal(wsIgnored.ok, true)
    assert.equal(wsIgnored.ignoreWhitespace, true)
    assert.equal(wsIgnored.diff, '')

    // Staged diff shows staged.js only.
    const stagedRes = await inspectGit(repoDir, { base: 'staged' })
    assert.equal(stagedRes.ok, true)
    assert.equal(stagedRes.base, 'staged')
    assert.ok(stagedRes.files.some((f) => f.path === 'src/staged.js' && f.staged === true))
    assert.ok(stagedRes.diff.includes('+export const s = true'))

    // HEAD~1 diff includes feature.js.
    const head1Res = await inspectGit(repoDir, { base: 'head1' })
    assert.equal(head1Res.ok, true)
    assert.ok(head1Res.files.some((f) => f.path === 'src/feature.js'))
    assert.ok(head1Res.diff.includes('+export const v = 1'))

    // main diff includes feature.js + staged.js.
    const mainRes = await inspectGit(repoDir, { base: 'main' })
    assert.equal(mainRes.ok, true)
    assert.ok(mainRes.files.some((f) => f.path === 'src/feature.js'))

    // Safe commit SHA diff compares against sha1.
    const shaRes = await inspectGit(repoDir, { base: sha1.slice(0, 7) })
    assert.equal(shaRes.ok, true)
    assert.ok(shaRes.diff.includes('+const b = 20'))
    assert.ok(shaRes.diff.includes('+const d = 4'))
  })

  it('parses git blame --porcelain with repeated commit metadata and enforces path confinement', async () => {
    const { repoDir, sha1, sha2 } = initDemoRepo()
    const outsideDir = makeTempDir('dsh-v6-git-outside-')
    const outsideFile = path.join(outsideDir, 'secret.txt')
    fs.writeFileSync(outsideFile, 'secret\n', 'utf8')
    fs.symlinkSync(outsideFile, path.join(repoDir, 'escape-link.txt'))

    const blame = await inspectBlame(repoDir, 'src/app.js')
    assert.equal(blame.ok, true)
    assert.equal(blame.file, 'src/app.js')
    assert.equal(blame.lines.length, 4)

    // Line 1 & 3 belong to sha1 (line 3 tests repeated-SHA metadata caching in --porcelain!).
    assert.equal(blame.lines[0].line, 1)
    assert.equal(blame.lines[0].sha, sha1)
    assert.equal(blame.lines[0].shortSha, sha1.slice(0, 7))
    assert.equal(blame.lines[0].author, 'Dev One')
    assert.equal(blame.lines[0].summary, 'feat: initial app')
    assert.ok(blame.lines[0].timeMs > 0)

    assert.equal(blame.lines[2].line, 3)
    assert.equal(blame.lines[2].sha, sha1)
    assert.equal(blame.lines[2].author, 'Dev One')
    assert.equal(blame.lines[2].summary, 'feat: initial app')

    // Line 2 & 4 belong to sha2.
    assert.equal(blame.lines[1].sha, sha2)
    assert.equal(blame.lines[1].author, 'Dev Two')
    assert.equal(blame.lines[3].sha, sha2)
    assert.equal(blame.lines[3].author, 'Dev Two')

    // Reject path traversal & outside symlinks.
    const traversed = await inspectBlame(repoDir, '../secret.txt')
    assert.equal(traversed.ok, false)
    assert.equal(traversed.error, 'path-outside-repo')

    const symlinked = await inspectBlame(repoDir, 'escape-link.txt')
    assert.equal(symlinked.ok, false)
    assert.equal(symlinked.error, 'path-outside-repo')
  })

  it('reads repo and --follow file history with +/- line counts and rejects escaping paths', async () => {
    const { repoDir, git } = initDemoRepo()
    git('mv', 'src/app.js', 'src/main.js')
    git('commit', '-m', 'refactor: rename app to main')

    const repoHist = await inspectHistory(repoDir, { limit: 10 })
    assert.equal(repoHist.ok, true)
    assert.equal(repoHist.file, null)
    assert.equal(repoHist.commits.length, 3)
    assert.equal(repoHist.commits[0].subject, 'refactor: rename app to main')
    assert.equal(repoHist.commits[1].added, 2)
    assert.equal(repoHist.commits[1].deleted, 1)
    assert.equal(repoHist.commits[2].added, 3)

    const fileHist = await inspectHistory(repoDir, { file: 'src/main.js', limit: 2 })
    assert.equal(fileHist.ok, true)
    assert.equal(fileHist.file, 'src/main.js')
    assert.equal(fileHist.commits.length, 2)

    const fullFollow = await inspectHistory(repoDir, { file: 'src/main.js', limit: 10 })
    assert.equal(fullFollow.commits.length, 3, '--follow should trace history across rename')

    const escaped = await inspectHistory(repoDir, { file: '../../etc/passwd' })
    assert.equal(escaped.ok, false)
    assert.equal(escaped.error, 'path-outside-repo')
  })

  it('executes stage, unstage, and confirmed discard with strict confirmation & confinement checks', async () => {
    const { repoDir } = initDemoRepo()
    const target = path.join(repoDir, 'src', 'app.js')
    const original = fs.readFileSync(target, 'utf8')
    fs.writeFileSync(target, 'modified content\n', 'utf8')

    // Stage file
    const stageRes = await runGitAction(repoDir, { action: 'stage', file: 'src/app.js' })
    assert.equal(stageRes.ok, true)
    const afterStage = await inspectGit(repoDir, { base: 'staged' })
    assert.ok(afterStage.files.some((f) => f.path === 'src/app.js' && f.staged))

    // Unstage file
    const unstageRes = await runGitAction(repoDir, { action: 'unstage', file: 'src/app.js' })
    assert.equal(unstageRes.ok, true)
    const afterUnstage = await inspectGit(repoDir, { base: 'staged' })
    assert.equal(afterUnstage.files.length, 0)

    // Discard without confirm: true must fail without mutating file
    const unconfirmed = await runGitAction(repoDir, { action: 'discard', file: 'src/app.js' })
    assert.equal(unconfirmed.ok, false)
    assert.equal(unconfirmed.error, 'confirm-required')
    assert.equal(fs.readFileSync(target, 'utf8'), 'modified content\n')

    // Discard with confirm: true restores original content
    const confirmed = await runGitAction(repoDir, { action: 'discard', file: 'src/app.js', confirm: true })
    assert.equal(confirmed.ok, true)
    assert.equal(fs.readFileSync(target, 'utf8'), original)

    // Reject unknown actions & outside paths
    assert.equal((await runGitAction(repoDir, { action: 'force-push', file: 'src/app.js' })).ok, false)
    assert.equal((await runGitAction(repoDir, { action: 'stage', file: '../outside.js' })).error, 'path-outside-repo')
  })
})

describe('V6 Engineering Guardrails (lib/fleet/guardrails.js)', () => {
  it('exposes 6 rich engineering presets and persists store updates atomically', () => {
    const ids = GUARDRAIL_PRESETS.map((p) => p.id)
    assert.deepEqual(ids, [
      'test-first',
      'minimal-diff',
      'security-hygiene',
      'strict-contract',
      'no-destructive-git',
      'ui-dsh-standards',
    ])
    for (const p of GUARDRAIL_PRESETS) {
      assert.ok(p.title && p.category && p.description && p.promptSnippet)
      assert.equal(typeof p.enabledByDefault, 'boolean')
    }

    const dir = makeTempDir('dsh-v6-guardrails-store-')
    const cfg = path.join(dir, 'guardrails.json')
    let nowMs = 1_750_000_000_000
    const store = new GuardrailStore({ configPath: cfg, now: () => nowMs })
    assert.equal(store.get().autoGateOnDone, false)

    nowMs += 5000
    const saved = store.save({
      enabledPresets: ['test-first', 'strict-contract'],
      customRules: [{ id: 'no-console', title: '禁止遗留 console.log', pattern: 'console.log(', severity: 'warn' }],
      protectedPaths: ['.github/workflows/', 'bun.lock'],
      autoGateOnDone: true,
    })
    assert.equal(saved.autoGateOnDone, true)
    assert.deepEqual(saved.enabledPresets, ['test-first', 'strict-contract'])
    assert.equal(saved.customRules.length, 1)
    assert.equal(saved.updatedAt, nowMs)

    // Reload from disk via a second GuardrailStore instance.
    const reloaded = new GuardrailStore({ configPath: cfg }).get()
    assert.equal(reloaded.autoGateOnDone, true)
    assert.deepEqual(reloaded.enabledPresets, ['test-first', 'strict-contract'])
    assert.deepEqual(reloaded.protectedPaths, ['.github/workflows/', 'bun.lock'])
    assert.equal(reloaded.customRules[0].pattern, 'console.log(')

    // Corrupt file leaves last good state intact without throwing.
    fs.writeFileSync(cfg, '{corrupt json', 'utf8')
    assert.equal(store.get().autoGateOnDone, true)
  })

  it('discovers root rule files with 8KB cap and blocks escaping symlinks', () => {
    const dir = makeTempDir('dsh-v6-project-rules-')
    const outsideDir = makeTempDir('dsh-v6-project-outside-')
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Rules\n- MUST run tests\n- NEVER leak keys\n', 'utf8')
    fs.writeFileSync(path.join(dir, '.dsh-fleet.json'), JSON.stringify({ gate: { steps: [{ name: 'test', cmd: 'npm' }] } }), 'utf8')
    // Large CLAUDE.md > 8KB to verify read capping
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Claude\n' + '- rule line\n'.repeat(1200), 'utf8')
    // Escaping symlink for .cursorrules must be ignored
    const outsideSecret = path.join(outsideDir, 'secret.rules')
    fs.writeFileSync(outsideSecret, 'secret rule\n', 'utf8')
    fs.symlinkSync(outsideSecret, path.join(dir, '.cursorrules'))

    const res = discoverProjectRules(dir)
    const names = res.files.map((f) => f.name)
    assert.deepEqual(names, ['AGENTS.md', 'CLAUDE.md', '.dsh-fleet.json'])
    const agents = res.files.find((f) => f.name === 'AGENTS.md')
    assert.ok(agents.sizeBytes > 0)
    assert.ok(agents.ruleCount >= 2)
    assert.ok(agents.excerpt.includes('MUST run tests'))
    const claude = res.files.find((f) => f.name === 'CLAUDE.md')
    assert.ok(claude.sizeBytes > 8192)
    assert.ok(claude.excerpt.length <= 610)
  })

  it('audits diff for secrets, personal home paths, protected paths, oversized diff, and custom rules', () => {
    // Clean diff passes with score 100.
    const clean = auditDiffGuardrails({
      diff: '+++ b/src/clean.js\n@@ -1,1 +1,2 @@\n export const a = 1\n+export const b = 2\n',
      files: [{ path: 'src/clean.js', added: 1, deleted: 0 }],
    })
    assert.equal(clean.ok, true)
    assert.equal(clean.verdict, 'pass')
    assert.equal(clean.score, 100)
    assert.deepEqual(clean.findings, [])

    // Build synthetic tokens & personal path dynamically so test source itself contains zero leaks.
    const fakeGhToken = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_')
    const fakeHomePath = ['', 'Users', 'alice', 'projects', 'app.js'].join('/')
    const dirtyDiff = [
      'diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml',
      '+++ b/.github/workflows/ci.yml',
      '@@ -1,2 +1,5 @@',
      `+const token = "${fakeGhToken}"`,
      `+const local = "${fakeHomePath}"`,
      '+console.log("debug left behind")',
    ].join('\n')

    const manyFiles = Array.from({ length: 27 }, (_, i) => ({
      path: i === 0 ? '.github/workflows/ci.yml' : `src/f${i}.js`,
      added: 60,
      deleted: 10,
    }))

    const dirty = auditDiffGuardrails({
      diff: dirtyDiff,
      files: manyFiles,
      rules: [
        { id: 'no-console', title: '禁止 console.log', pattern: 'console\\.log\\(', isRegex: true, severity: 'warn' },
        { id: 'bad-regex', title: 'broken regex', pattern: '[unclosed', isRegex: true, severity: 'warn' },
      ],
      protectedPaths: ['.github/workflows/'],
    })

    assert.equal(dirty.ok, true)
    assert.equal(dirty.verdict, 'fail')
    assert.ok(dirty.score < 50)
    const rulesHit = new Set(dirty.findings.map((f) => f.rule))
    assert.ok(rulesHit.has('secret-leak'))
    assert.ok(rulesHit.has('personal-path-leak'))
    assert.ok(rulesHit.has('protected-path'))
    assert.ok(rulesHit.has('oversized-diff'))
    assert.ok(rulesHit.has('no-console'))

    // Secret snippet must be redacted (must not echo full fakeGhToken).
    const secretFinding = dirty.findings.find((f) => f.rule === 'secret-leak')
    assert.ok(!secretFinding.snippet.includes(fakeGhToken))
  })

  it('builds structured constraint and repair prompts', () => {
    const prompt = buildGuardrailPrompt(
      ['test-first', 'security-hygiene', 'unknown-id'],
      [{ title: '零依赖', promptSnippet: '禁止新增外部依赖', enabled: true }],
    )
    assert.ok(prompt.includes('Engineering Guardrails'))
    assert.ok(prompt.includes('测试先行与回归验证'))
    assert.ok(prompt.includes('安全与零敏感信息泄露'))
    assert.ok(prompt.includes('禁止新增外部依赖'))

    const repair = buildGuardrailRepairPrompt({
      paneLabel: 'builder-1',
      gateFailure: { step: 'unit-test', reason: 'exit 1', excerpt: 'AssertionError: expected 2' },
      findings: [{ severity: 'error', rule: 'secret-leak', file: 'src/a.js', line: 12, message: 'leaked key' }],
      ciFailure: { name: 'CI', url: 'https://github.com/org/repo/actions/runs/99', logs: 'Error: build failed' },
      constraints: ['minimal-diff'],
    })
    assert.ok(repair.includes('builder-1'))
    assert.ok(repair.includes('src/a.js:12'))
    assert.ok(repair.includes('unit-test'))
    assert.ok(repair.includes('build failed'))
    assert.ok(repair.includes('最小改动面'))
  })
})

describe('V6 CI/CD Integration (lib/fleet/cicd.js)', () => {
  it('parses GitHub, GitLab, and other remote URLs accurately', () => {
    assert.deepEqual(parseGitRemoteUrl('git@github.com:org/dsh-fleet.git'), {
      provider: 'github',
      repo: 'org/dsh-fleet',
      host: 'github.com',
      remoteUrl: 'git@github.com:org/dsh-fleet.git',
    })
    assert.equal(parseGitRemoteUrl('https://github.com/org/repo').provider, 'github')
    assert.equal(parseGitRemoteUrl('https://gitlab.com/group/sub/proj.git').provider, 'gitlab')
    assert.equal(parseGitRemoteUrl('https://gitlab.com/group/sub/proj.git').repo, 'group/sub/proj')
    assert.equal(parseGitRemoteUrl('https://git.example.com/team/app.git').provider, 'other')
  })

  it('discovers local GitHub/GitLab/CircleCI workflow YAML files without external yaml deps', () => {
    const dir = makeTempDir('dsh-v6-workflows-')
    fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true })
    fs.mkdirSync(path.join(dir, '.circleci'), { recursive: true })

    fs.writeFileSync(
      path.join(dir, '.github', 'workflows', 'ci.yml'),
      [
        'name: "CI Checks"',
        'on:',
        '  push:',
        '    branches: [main]',
        '  pull_request:',
        '  workflow_dispatch:',
        'jobs:',
        '  test:',
        '    runs-on: ubuntu-latest',
      ].join('\n'),
      'utf8',
    )
    fs.writeFileSync(
      path.join(dir, '.github', 'workflows', 'release.yaml'),
      'name: Release\non: [push, release]\n',
      'utf8',
    )
    fs.writeFileSync(
      path.join(dir, '.gitlab-ci.yml'),
      'stages:\n  - lint\n  - test\n',
      'utf8',
    )
    fs.writeFileSync(
      path.join(dir, '.circleci', 'config.yml'),
      'version: 2.1\nworkflows:\n  build_and_test:\n    jobs:\n      - test\n',
      'utf8',
    )

    const wfs = discoverLocalWorkflows(dir)
    assert.equal(wfs.length, 4)
    const ci = wfs.find((w) => w.path === '.github/workflows/ci.yml')
    assert.equal(ci.name, 'CI Checks')
    assert.deepEqual(ci.triggers, ['push', 'pull_request', 'workflow_dispatch'])

    const rel = wfs.find((w) => w.path === '.github/workflows/release.yaml')
    assert.equal(rel.name, 'Release')
    assert.deepEqual(rel.triggers, ['push', 'release'])

    const gl = wfs.find((w) => w.path === '.gitlab-ci.yml')
    assert.equal(gl.provider, 'gitlab')
    assert.deepEqual(gl.triggers, ['lint', 'test'])

    const cc = wfs.find((w) => w.path === '.circleci/config.yml')
    assert.equal(cc.provider, 'circleci')
    assert.deepEqual(cc.triggers, ['build_and_test'])
  })

  it('inspects GitHub PR and workflow runs via mocked gh CLI and handles missing/unauth states', async () => {
    const dir = makeTempDir('dsh-v6-cicd-mock-')
    const calls = []
    const okRunner = async (cmd, args) => {
      calls.push([cmd, ...args])
      if (cmd === 'git' && args[0] === 'remote') return { ok: true, code: 0, stdout: 'git@github.com:demo/fleet.git\n', stderr: '' }
      if (cmd === 'git' && args[0] === 'branch') return { ok: true, code: 0, stdout: 'feat/v6\n', stderr: '' }
      if (cmd === 'gh' && args[0] === 'pr') {
        return {
          ok: true,
          code: 0,
          stdout: JSON.stringify({
            number: 42,
            title: 'V6 GitLens and CI',
            state: 'OPEN',
            mergeable: 'MERGEABLE',
            reviewDecision: 'APPROVED',
            url: 'https://github.com/demo/fleet/pull/42',
            headRefName: 'feat/v6',
            baseRefName: 'main',
            statusCheckRollup: [{ name: 'test', conclusion: 'SUCCESS' }],
          }),
          stderr: '',
        }
      }
      if (cmd === 'gh' && args[0] === 'run') {
        return {
          ok: true,
          code: 0,
          stdout: JSON.stringify([
            {
              databaseId: 9001,
              name: 'CI',
              displayTitle: 'feat: v6 backend',
              status: 'completed',
              conclusion: 'failure',
              event: 'pull_request',
              createdAt: '2026-11-27T10:00:00Z',
              updatedAt: '2026-11-27T10:01:30Z',
              url: 'https://github.com/demo/fleet/actions/runs/9001',
              headSha: 'abc1234def5678',
            },
          ]),
          stderr: '',
        }
      }
      return { ok: false, code: 1, stdout: '', stderr: 'unexpected' }
    }

    const res = await inspectCiCd(dir, { runner: okRunner })
    assert.equal(res.ok, true)
    assert.equal(res.provider, 'github')
    assert.equal(res.cliAvailable, true)
    assert.equal(res.authOk, true)
    assert.equal(res.repo, 'demo/fleet')
    assert.equal(res.branch, 'feat/v6')
    assert.equal(res.pr.number, 42)
    assert.equal(res.runs.length, 1)
    assert.equal(res.runs[0].databaseId, 9001)
    assert.equal(res.runs[0].durationMs, 90_000)

    // Missing `gh` CLI
    const missingGh = await inspectCiCd(dir, {
      runner: async (cmd, args) => {
        if (cmd === 'git' && args[0] === 'remote') return { ok: true, code: 0, stdout: 'https://github.com/demo/fleet.git\n', stderr: '' }
        if (cmd === 'git' && args[0] === 'branch') return { ok: true, code: 0, stdout: 'main\n', stderr: '' }
        return { ok: false, code: -1, stdout: '', stderr: 'ENOENT', notFound: true }
      },
    })
    assert.equal(missingGh.cliAvailable, false)
    assert.equal(missingGh.authOk, false)
    assert.equal(missingGh.error, 'gh-not-installed')

    // Unauthenticated `gh` CLI
    const unauthGh = await inspectCiCd(dir, {
      runner: async (cmd, args) => {
        if (cmd === 'git' && args[0] === 'remote') return { ok: true, code: 0, stdout: 'https://github.com/demo/fleet.git\n', stderr: '' }
        if (cmd === 'git' && args[0] === 'branch') return { ok: true, code: 0, stdout: 'main\n', stderr: '' }
        return { ok: false, code: 4, stdout: '', stderr: 'To get started with GitHub CLI, please run: gh auth login' }
      },
    })
    assert.equal(unauthGh.cliAvailable, true)
    assert.equal(unauthGh.authOk, false)
    assert.equal(unauthGh.error, 'gh-not-authenticated')
  })

  it('validates numeric runId, trims failed CI logs to <=16KB, reruns failed jobs, and builds repair prompt', async () => {
    const dir = makeTempDir('dsh-v6-cicd-logs-')

    // Invalid runIds are rejected before running `gh`.
    for (const bad of ['', 'abc', '123; rm -rf /', '--help', -5]) {
      assert.equal((await fetchFailedCiLogs(dir, bad)).error, 'invalid-run-id')
      assert.equal((await rerunCiWorkflow(dir, bad)).error, 'invalid-run-id')
    }

    const hugeLog = [
      '\u001b[31m##[error]AssertionError: expected 1 to equal 2\u001b[0m',
      ...Array.from({ length: 600 }, (_, i) => `step log noise line ${i}: ${'x'.repeat(40)}`),
      'FAIL test/v6.test.mjs (exit code 1)',
    ].join('\n')

    const seenArgs = []
    const runner = async (cmd, args) => {
      seenArgs.push([cmd, ...args])
      if (args[1] === 'view') return { ok: true, code: 0, stdout: hugeLog, stderr: '' }
      if (args[1] === 'rerun') return { ok: true, code: 0, stdout: 'Requested rerun\n', stderr: '' }
      return { ok: false, code: 1, stdout: '', stderr: 'unexpected' }
    }

    const logsRes = await fetchFailedCiLogs(dir, 9001, { runner })
    assert.equal(logsRes.ok, true)
    assert.equal(logsRes.runId, '9001')
    assert.equal(logsRes.truncated, true)
    assert.ok(Buffer.byteLength(logsRes.logs, 'utf8') <= 16 * 1024)
    assert.ok(!logsRes.logs.includes('\u001b['), 'ANSI escape codes should be stripped')
    assert.ok(logsRes.logs.includes('AssertionError: expected 1 to equal 2'))
    assert.ok(logsRes.logs.includes('FAIL test/v6.test.mjs'))

    const rerunRes = await rerunCiWorkflow(dir, '9001', { runner })
    assert.equal(rerunRes.ok, true)
    assert.deepEqual(seenArgs[1], ['gh', 'run', 'rerun', '9001', '--failed'])

    const repairPrompt = buildCiRepairPrompt({
      repo: 'demo/fleet',
      branch: 'feat/v6',
      pr: { number: 42, title: 'V6 PR', url: 'https://github.com/demo/fleet/pull/42' },
      run: { databaseId: 9001, name: 'CI', conclusion: 'failure', headSha: 'abc1234567' },
      failedLogs: logsRes.logs,
    })
    assert.ok(repairPrompt.includes('demo/fleet'))
    assert.ok(repairPrompt.includes('#42'))
    assert.ok(repairPrompt.includes('AssertionError'))
  })

  it('probes git/gh/glab tools and caches results for 60s', async () => {
    let probeCalls = 0
    const runner = async (cmd, args) => {
      probeCalls += 1
      if (cmd === 'git') return { ok: true, code: 0, stdout: 'git version 2.47.0\n', stderr: '' }
      if (cmd === 'gh' && args[0] === '--version') return { ok: true, code: 0, stdout: 'gh version 2.60.0\n', stderr: '' }
      if (cmd === 'gh' && args[0] === 'auth') return { ok: true, code: 0, stdout: 'Logged in\n', stderr: '' }
      return { ok: false, code: -1, stdout: '', stderr: 'ENOENT', notFound: true }
    }

    let nowMs = 1_750_000_000_000
    const first = await probeCiTools({ runner, now: () => nowMs })
    assert.equal(first.ok, true)
    assert.equal(first.cached, false)
    assert.equal(first.tools.git.installed, true)
    assert.equal(first.tools.gh.installed, true)
    assert.equal(first.tools.gh.authOk, true)
    assert.equal(first.tools.glab.installed, false)
    const callsAfterFirst = probeCalls

    // Within 60s -> served from cache without invoking runner.
    nowMs += 30_000
    const second = await probeCiTools({ runner, now: () => nowMs })
    assert.equal(second.cached, true)
    assert.equal(probeCalls, callsAfterFirst)

    // After 60s -> refreshes cleanly.
    nowMs += 35_000
    const third = await probeCiTools({ runner, now: () => nowMs })
    assert.equal(third.cached, false)
    assert.ok(probeCalls > callsAfterFirst)
  })
})

describe('V6 Pane Metrics & 12-Chart Telemetry (pane-metrics.js + telemetry.js)', () => {
  it('classifies tool names and extracts toolMix + capped 64-sample step latencies & percentiles', async () => {
    assert.equal(classifyToolName('Read'), 'read')
    assert.equal(classifyToolName('read_file'), 'read')
    assert.equal(classifyToolName('Edit'), 'edit')
    assert.equal(classifyToolName('apply_patch'), 'edit')
    assert.equal(classifyToolName('Bash'), 'bash')
    assert.equal(classifyToolName('run_command'), 'bash')
    assert.equal(classifyToolName('Grep'), 'search')
    assert.equal(classifyToolName('web_search_call'), 'search')
    assert.equal(classifyToolName('mcp__github__list_issues'), 'mcp')
    assert.equal(classifyToolName('custom_unknown_tool'), 'other')

    assert.deepEqual(computePercentiles([100, 200, 300, 400, 500]), { p50Ms: 300, p90Ms: 500, p99Ms: 500 })

    const t0 = Date.UTC(2026, 2, 10, 12, 0, 0)
    const iso = (ms) => new Date(t0 + ms).toISOString()
    const records = [
      { type: 'user', uuid: 'u1', timestamp: iso(0), message: { role: 'user', content: 'Inspect and patch' } },
      {
        type: 'assistant',
        uuid: 'a1',
        timestamp: iso(1000),
        message: {
          id: 'm1',
          model: 'claude-sonnet-4-5',
          content: [
            { type: 'tool_use', id: 'tc1', name: 'Read' },
            { type: 'tool_use', id: 'tc2', name: 'Grep' },
            { type: 'tool_use', id: 'tc3', name: 'Edit' },
            { type: 'tool_use', id: 'tc4', name: 'Bash' },
            { type: 'tool_use', id: 'tc5', name: 'mcp__lark__search' },
            { type: 'tool_use', id: 'tc6', name: 'TodoWrite' },
          ],
          usage: { input_tokens: 1000, cache_read_input_tokens: 9000, output_tokens: 200 },
        },
      },
      {
        type: 'user',
        uuid: 'u2',
        timestamp: iso(1500),
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'tc1', durationMs: 120 },
            { type: 'tool_result', tool_use_id: 'tc2', durationMs: 340 },
            { type: 'tool_result', tool_use_id: 'tc3', durationMs: 600 },
            { type: 'tool_result', tool_use_id: 'tc4', durationMs: 2800 },
          ],
        },
      },
    ]

    const res = computeMetricsFromRecords(records, { kind: 'claude' })
    assert.deepEqual(res.toolMix, { read: 1, edit: 1, bash: 1, search: 1, mcp: 1, other: 1 })
    assert.deepEqual(res.stepLatenciesMs, [1000, 120, 340, 600, 2800])
    assert.equal(res.latencyP50Ms, 600)
    assert.equal(res.latencyP90Ms, 2800)
    assert.equal(res.latencyP99Ms, 2800)

    // Verify 64-sample ring buffer cap.
    const manyRecords = []
    for (let i = 1; i <= 80; i += 1) {
      manyRecords.push({
        type: 'message',
        id: `pi-${i}`,
        message: { role: 'assistant', durationMs: i * 10, content: [{ type: 'text', text: 'ok' }] },
      })
    }
    const capped = computeMetricsFromRecords(manyRecords, { kind: 'pi' })
    assert.equal(capped.stepLatenciesMs.length, 64)
    assert.equal(capped.stepLatenciesMs[0], 170)
    assert.equal(capped.stepLatenciesMs[63], 800)

    // Verify PaneMetricsEngine exposes toolMix and latency percentiles in getPaneMetrics & getCachedSummary.
    const home = makeTempDir('dsh-v6-metrics-home-')
    const demoCwd = '/tmp/demo/v6-metrics'
    const claudeDir = path.join(home, '.claude', 'projects', demoCwd.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(claudeDir, { recursive: true })
    const file = path.join(claudeDir, 'aaaaaaaa-bbbb-cccc-dddd-ffffffffffff.jsonl')
    fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')

    const engine = new PaneMetricsEngine({ home })
    const paneRes = await engine.getPaneMetrics({
      id: 'w1:p1',
      title: 'builder',
      cwd: demoCwd,
      agent: { kind: 'claude', name: 'builder' },
      session: { value: file },
    })
    assert.equal(paneRes.available, true)
    assert.deepEqual(paneRes.toolMix, { read: 1, edit: 1, bash: 1, search: 1, mcp: 1, other: 1 })
    assert.equal(paneRes.latencyP50Ms, 600)

    const summary = engine.getCachedSummary()
    assert.equal(summary.length, 1)
    assert.deepEqual(summary[0].toolMix, { read: 1, edit: 1, bash: 1, search: 1, mcp: 1, other: 1 })
    assert.equal(summary[0].latencyP90Ms, 2800)
    assert.equal(summary[0].latencyP99Ms, 2800)
  })

  it('produces all 6 V6 telemetry datasets alongside V5 fields in FleetTelemetry.snapshot()', () => {
    let clock = Date.UTC(2026, 10, 27, 10, 15, 0)
    const emitter = new EventEmitter()
    let panes = [
      {
        id: 'w1:p1',
        sessionTitle: 'Refactor GitLens Diff',
        title: 'claude',
        agent: { kind: 'claude', name: 'claude-1' },
        status: 'working',
        stalled: false,
        stateSince: clock,
        checks: { gate: 'passed' },
      },
      {
        id: 'm:air:w2:p2',
        machine: 'air',
        sessionTitle: 'Remote CI Runner',
        title: 'codex',
        agent: { kind: 'codex', name: 'codex-air' },
        status: 'blocked',
        stalled: false,
        stateSince: clock,
        checks: { gate: 'failed' },
      },
    ]

    const service = {
      state: () => ({ ok: true, revision: 1, panes }),
      onChange: (fn) => {
        emitter.on('change', fn)
        return () => emitter.off('change', fn)
      },
    }

    const metricsEngine = {
      getCachedSummary: () => [
        {
          paneId: 'w1:p1',
          label: 'Refactor GitLens Diff',
          agentKind: 'claude',
          uncachedInputTokens: 2000,
          cacheReadTokens: 18000,
          cacheWriteTokens: 1000,
          outputTokens: 500,
          totalTokens: 21500,
          cacheHitPercent: 85.7,
          activity: { turns: 4, steps: 8, toolCalls: 6, llmMs: 4000, toolMs: 1200, decodeTokPerSec: 80 },
          context: { usedTokens: 40000, windowTokens: 200000, percent: 20, estimated: true },
          toolMix: { read: 3, edit: 2, bash: 1, search: 0, mcp: 0, other: 0 },
          stepLatenciesMs: [200, 450, 800, 1600, 3200],
          latencyP50Ms: 800,
          latencyP90Ms: 3200,
          latencyP99Ms: 3200,
          updatedAt: clock,
        },
        {
          paneId: 'm:air:w2:p2',
          label: 'Remote CI Runner',
          agentKind: 'codex',
          uncachedInputTokens: 3000,
          cacheReadTokens: 7000,
          cacheWriteTokens: 0,
          outputTokens: 400,
          totalTokens: 10400,
          cacheHitPercent: 70,
          activity: { turns: 2, steps: 4, toolCalls: 3, llmMs: 2000, toolMs: 500, decodeTokPerSec: 60 },
          context: { usedTokens: 164000, windowTokens: 200000, percent: 82, estimated: false },
          toolMix: { read: 0, edit: 1, bash: 2, search: 1, mcp: 1, other: 0 },
          stepLatenciesMs: [120, 6000, 12000],
          latencyP50Ms: 6000,
          latencyP90Ms: 12000,
          latencyP99Ms: 12000,
          updatedAt: clock - 3_600_000,
        },
      ],
    }

    const telemetry = new FleetTelemetry({ service, metricsEngine, now: () => clock })

    // Trigger an event in the current hour.
    clock += 60_000
    panes = [
      { ...panes[0], status: 'done' },
      panes[1],
    ]
    emitter.emit('change')

    const snap = telemetry.snapshot()
    assert.equal(snap.ok, true)

    // 1. heatmap24h
    assert.equal(snap.heatmap24h.length, 24)
    const latestHour = snap.heatmap24h[23]
    const prevHour = snap.heatmap24h[22]
    assert.ok(/^\d{2}:00$/.test(latestHour.label))
    assert.ok(latestHour.activeSamples >= 1)
    assert.ok(latestHour.events >= 1)
    assert.equal(latestHour.tokens, 21500)
    assert.equal(prevHour.tokens, 10400)

    // 2. sankeyFlows
    assert.deepEqual(snap.sankeyFlows.hosts, ['air', 'local'])
    assert.deepEqual(snap.sankeyFlows.agents, ['claude', 'codex'])
    assert.deepEqual(snap.sankeyFlows.tokenBuckets, ['cacheRead', 'uncachedInput', 'output'])
    const localToClaude = snap.sankeyFlows.links.find((l) => l.kind === 'host-agent' && l.from === 'local' && l.to === 'claude')
    assert.equal(localToClaude.value, 21500)
    const claudeToCache = snap.sankeyFlows.links.find((l) => l.kind === 'agent-token' && l.from === 'claude' && l.to === 'cacheRead')
    assert.equal(claudeToCache.value, 18000)
    const claudeToUncached = snap.sankeyFlows.links.find((l) => l.kind === 'agent-token' && l.from === 'claude' && l.to === 'uncachedInput')
    assert.equal(claudeToUncached.value, 3000)

    // 3. radarSeries
    assert.deepEqual(snap.radarSeries.axes, ['速度', '缓存', '余量', '完成度', '流畅'])
    assert.equal(snap.radarSeries.baseline.length, 5)
    assert.equal(snap.radarSeries.agents.length, 2)
    for (const v of snap.radarSeries.baseline) {
      assert.ok(v >= 0 && v <= 100)
    }
    const p1Radar = snap.radarSeries.agents.find((a) => a.paneId === 'w1:p1')
    assert.equal(p1Radar.values[0], 80)
    assert.equal(p1Radar.values[1], 86)
    assert.equal(p1Radar.values[2], 80)
    assert.equal(p1Radar.values[3], 100)

    // 4. toolMix
    assert.deepEqual(snap.toolMix.totals, { read: 3, edit: 3, bash: 3, search: 1, mcp: 1, other: 0 })
    assert.equal(snap.toolMix.byAgent.length, 2)
    assert.equal(snap.toolMix.byAgent[0].paneId, 'w1:p1')

    // 5. latencyStats
    assert.equal(snap.latencyStats.sampleCount, 8)
    assert.equal(snap.latencyStats.p50Ms, 800)
    assert.equal(snap.latencyStats.p90Ms, 12000)
    assert.equal(snap.latencyStats.p99Ms, 12000)
    const bucketSum = snap.latencyStats.buckets.reduce((acc, b) => acc + b.count, 0)
    assert.equal(bucketSum, 8)

    // 6. contextMatrix (sorted by contextPercent descending)
    assert.equal(snap.contextMatrix.length, 2)
    assert.equal(snap.contextMatrix[0].paneId, 'm:air:w2:p2')
    assert.equal(snap.contextMatrix[0].contextPercent, 82)
    assert.equal(snap.contextMatrix[0].machine, 'air')
    assert.equal(snap.contextMatrix[1].paneId, 'w1:p1')
    assert.equal(snap.contextMatrix[1].turns, 4)

    telemetry.stop()
  })
})
