import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  expandTilde,
  fleetDataPath,
  isBlockedNonProjectDir,
  isFragmentedWorktreePath,
  resolveDshHome,
  resolveFleetDataDir,
  resolveGitProjectRoot,
} from '../lib/core/fleet-paths.js'

function withTempDir(fn) {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-paths-test-'))
  const dir = fs.realpathSync(raw)
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe('v16 fleet-paths: expandTilde', () => {
  const home = '/sandbox/alice'

  it('expands ~ and ~/... against the provided home directory', () => {
    assert.equal(expandTilde('~', { home }), '/sandbox/alice')
    assert.equal(expandTilde('~/', { home }), '/sandbox/alice')
    assert.equal(expandTilde('~/foo/bar', { home }), path.join(home, 'foo/bar'))
    assert.equal(expandTilde('  ~/.dsh-test/fleet  ', { home }), path.join(home, '.dsh-test/fleet'))
    assert.equal(expandTilde('~//nested/dir', { home }), path.join(home, 'nested/dir'))
  })

  it('leaves absolute, relative, and ~otheruser paths untouched', () => {
    assert.equal(expandTilde('/sandbox/alice/workspace/dsh-fleet', { home }), '/sandbox/alice/workspace/dsh-fleet')
    assert.equal(expandTilde('/tmp/demo', { home }), '/tmp/demo')
    assert.equal(expandTilde('relative/path', { home }), 'relative/path')
    assert.equal(expandTilde('~other/workspace', { home }), '~other/workspace')
  })

  it('returns empty string for empty, whitespace, or non-string input', () => {
    assert.equal(expandTilde('', { home }), '')
    assert.equal(expandTilde('   ', { home }), '')
    assert.equal(expandTilde(null, { home }), '')
    assert.equal(expandTilde(undefined, { home }), '')
    assert.equal(expandTilde(42, { home }), '')
    assert.equal(expandTilde({}, { home }), '')
  })
})

describe('v16 fleet-paths: DSH_HOME isolation (resolveDshHome / resolveFleetDataDir / fleetDataPath)', () => {
  const home = '/sandbox/alice'

  it('isolates ~/.dsh-test from default ~/.dsh via DSH_HOME', () => {
    const prodHome = resolveDshHome({ env: {}, home })
    const testHome = resolveDshHome({ env: { DSH_HOME: '~/.dsh-test' }, home })

    assert.equal(prodHome, '/sandbox/alice/.dsh')
    assert.equal(testHome, '/sandbox/alice/.dsh-test')
    assert.notEqual(prodHome, testHome)

    assert.equal(resolveFleetDataDir({ env: {}, home }), '/sandbox/alice/.dsh/fleet')
    assert.equal(resolveFleetDataDir({ env: { DSH_HOME: '~/.dsh-test' }, home }), '/sandbox/alice/.dsh-test/fleet')

    assert.equal(
      fleetDataPath('session-bindings.json', { env: {}, home }),
      '/sandbox/alice/.dsh/fleet/session-bindings.json',
    )
    assert.equal(
      fleetDataPath('session-bindings.json', { env: { DSH_HOME: '~/.dsh-test' }, home }),
      '/sandbox/alice/.dsh-test/fleet/session-bindings.json',
    )
    assert.equal(
      fleetDataPath('', { env: { DSH_HOME: '~/.dsh-test' }, home }),
      '/sandbox/alice/.dsh-test/fleet',
    )
  })

  it('handles absolute, relative, trailing-slash, and blank DSH_HOME values', () => {
    assert.equal(resolveDshHome({ env: { DSH_HOME: '/var/lib/dsh-custom/' }, home }), '/var/lib/dsh-custom')
    assert.equal(resolveDshHome({ env: { DSH_HOME: '  ~/.dsh-stage  ' }, home }), '/sandbox/alice/.dsh-stage')
    assert.equal(resolveDshHome({ env: { DSH_HOME: './local-dsh' }, home }), path.resolve('./local-dsh'))
    assert.equal(resolveDshHome({ env: { DSH_HOME: '' }, home }), '/sandbox/alice/.dsh')
    assert.equal(resolveDshHome({ env: { DSH_HOME: '   ' }, home }), '/sandbox/alice/.dsh')
    assert.equal(resolveDshHome(null), resolveDshHome())
  })
})

describe('v16 fleet-paths: isBlockedNonProjectDir', () => {
  const home = '/sandbox/alice'
  const noGit = () => false

  it('blocks root, system, temp, home itself, and empty inputs', () => {
    for (const blocked of [
      '/',
      '/Users',
      '/Users/',
      '/home',
      '/root',
      home,
      `${home}/`,
      '~',
      '/tmp',
      '/private/tmp',
      '/var/tmp',
      '/private/var/tmp',
      '',
      '   ',
      null,
      undefined,
    ]) {
      assert.equal(isBlockedNonProjectDir(blocked, { home, fsExistsSync: noGit }), true, `expected blocked: ${String(blocked)}`)
    }
  })

  it('blocks generic top-level container dirs directly under home unless they contain .git', () => {
    const containers = [
      `${home}/workspace`,
      `${home}/Documents`,
      `${home}/Desktop`,
      `${home}/Downloads`,
      `${home}/Projects`,
      `${home}/projects`,
      '~/workspace',
    ]
    for (const dir of containers) {
      assert.equal(isBlockedNonProjectDir(dir, { home, fsExistsSync: noGit }), true, `expected blocked container: ${dir}`)
    }

    // Real git repo override via injected fsExistsSync
    const hasWorkspaceGit = (p) => p === `${home}/workspace/.git`
    assert.equal(isBlockedNonProjectDir(`${home}/workspace`, { home, fsExistsSync: hasWorkspaceGit }), false)
    assert.equal(isBlockedNonProjectDir(`${home}/Projects`, { home, fsExistsSync: hasWorkspaceGit }), true)
  })

  it('respects real .git override on disk inside a temp home directory', () => {
    withTempDir((fakeHome) => {
      const wsDir = path.join(fakeHome, 'workspace')
      const docsDir = path.join(fakeHome, 'Documents')
      fs.mkdirSync(wsDir)
      fs.mkdirSync(docsDir)

      assert.equal(isBlockedNonProjectDir(wsDir, { home: fakeHome }), true)
      assert.equal(isBlockedNonProjectDir(docsDir, { home: fakeHome }), true)

      fs.mkdirSync(path.join(wsDir, '.git'))
      assert.equal(isBlockedNonProjectDir(wsDir, { home: fakeHome }), false)
      assert.equal(isBlockedNonProjectDir(docsDir, { home: fakeHome }), true)
    })
  })

  it('allows real project directories including children of containers and temp projects', () => {
    for (const allowed of [
      `${home}/workspace/dsh-fleet`,
      `${home}/Projects/sample-project`,
      `${home}/Documents/book-repo`,
      `${home}/my-repo`,
      '/tmp/my-test-project',
      '/opt/services/worker',
    ]) {
      assert.equal(isBlockedNonProjectDir(allowed, { home, fsExistsSync: noGit }), false, `expected allowed: ${allowed}`)
    }
  })
})

describe('v16 fleet-paths: resolveGitProjectRoot', () => {
  it('resolves a real temp-dir Git worktree (.git file + commondir) back to main repo root', () => {
    withTempDir((tmp) => {
      const mainRepo = path.join(tmp, 'sample-project')
      const wtGitDir = path.join(mainRepo, '.git', 'worktrees', 'feat-alpha')
      const wtDir = path.join(tmp, 'wt-feat-alpha')
      const wtSubdir = path.join(wtDir, 'packages', 'web')

      fs.mkdirSync(wtGitDir, { recursive: true })
      fs.mkdirSync(wtSubdir, { recursive: true })
      fs.writeFileSync(path.join(wtGitDir, 'commondir'), '../..\n', 'utf8')
      fs.writeFileSync(path.join(wtDir, '.git'), `gitdir: ${wtGitDir}\n`, 'utf8')

      const fromRoot = resolveGitProjectRoot(wtDir)
      assert.deepEqual(fromRoot, {
        projectPath: mainRepo,
        projectTitle: 'sample-project',
        isWorktree: true,
        worktreePath: wtDir,
        worktreeName: 'wt-feat-alpha',
      })

      const fromSubdir = resolveGitProjectRoot(wtSubdir)
      assert.deepEqual(fromSubdir, {
        projectPath: mainRepo,
        projectTitle: 'sample-project',
        isWorktree: true,
        worktreePath: wtDir,
        worktreeName: 'wt-feat-alpha',
      })
    })
  })

  it('resolves relative gitdir pointers and worktrees without a commondir file', () => {
    withTempDir((tmp) => {
      const mainRepo = path.join(tmp, 'dsh-fleet')
      const wtGitDir = path.join(mainRepo, '.git', 'worktrees', 'rel-wt')
      const relWt = path.join(tmp, 'rel-wt')
      const noCommonWt = path.join(tmp, 'no-common-wt')

      fs.mkdirSync(wtGitDir, { recursive: true })
      fs.mkdirSync(relWt, { recursive: true })
      fs.mkdirSync(noCommonWt, { recursive: true })

      // Relative gitdir + commondir
      fs.writeFileSync(path.join(wtGitDir, 'commondir'), '../..\n', 'utf8')
      fs.writeFileSync(path.join(relWt, '.git'), 'gitdir: ../dsh-fleet/.git/worktrees/rel-wt\n', 'utf8')

      const relRes = resolveGitProjectRoot(relWt)
      assert.deepEqual(relRes, {
        projectPath: mainRepo,
        projectTitle: 'dsh-fleet',
        isWorktree: true,
        worktreePath: relWt,
        worktreeName: 'rel-wt',
      })

      // Missing commondir -> falls back to stripping /worktrees/<name>
      fs.writeFileSync(
        path.join(noCommonWt, '.git'),
        `gitdir: ${path.join(mainRepo, '.git', 'worktrees', 'missing-common')}\n`,
        'utf8',
      )
      const strippedRes = resolveGitProjectRoot(noCommonWt)
      assert.deepEqual(strippedRes, {
        projectPath: mainRepo,
        projectTitle: 'dsh-fleet',
        isWorktree: true,
        worktreePath: noCommonWt,
        worktreeName: 'no-common-wt',
      })
    })
  })

  it('returns non-worktree root for regular .git directories and walks up bounded to depth 6', () => {
    withTempDir((tmp) => {
      const repo = path.join(tmp, 'core-app')
      fs.mkdirSync(path.join(repo, '.git'), { recursive: true })

      assert.deepEqual(resolveGitProjectRoot(repo), {
        projectPath: repo,
        projectTitle: 'core-app',
        isWorktree: false,
        worktreePath: null,
        worktreeName: null,
      })

      // Depth 6 inside repo -> still finds repo root
      const depth6 = path.join(repo, 'd1', 'd2', 'd3', 'd4', 'd5', 'd6')
      fs.mkdirSync(depth6, { recursive: true })
      assert.deepEqual(resolveGitProjectRoot(depth6), {
        projectPath: repo,
        projectTitle: 'core-app',
        isWorktree: false,
        worktreePath: null,
        worktreeName: null,
      })

      // Depth 7 inside repo -> bounded walk stops before reaching repo/.git
      const depth7 = path.join(depth6, 'd7')
      fs.mkdirSync(depth7, { recursive: true })
      let statCalls = 0
      const bounded = resolveGitProjectRoot(depth7, {
        fsStatSync: (p) => {
          statCalls += 1
          return fs.statSync(p)
        },
      })
      assert.equal(statCalls, 7)
      assert.deepEqual(bounded, {
        projectPath: depth7,
        projectTitle: 'd7',
        isWorktree: false,
        worktreePath: null,
        worktreeName: null,
      })
    })
  })

  it('handles .herdr/worktrees/<repo>/<wt> both with valid .git and with broken/missing .git fallback', () => {
    withTempDir((tmp) => {
      const mainRepo = path.join(tmp, 'workspace', 'sample-project')
      const wtGitDir = path.join(mainRepo, '.git', 'worktrees', 'fix-nav')
      const validHerdrWt = path.join(tmp, '.herdr', 'worktrees', 'sample-project', 'fix-nav')
      const missingGitHerdrWt = path.join(tmp, '.herdr', 'worktrees', 'sample-project', 'orphan-branch')
      const brokenGitHerdrWt = path.join(tmp, '.herdr', 'worktrees', 'sample-project', 'corrupt-branch')

      fs.mkdirSync(wtGitDir, { recursive: true })
      fs.mkdirSync(validHerdrWt, { recursive: true })
      fs.mkdirSync(missingGitHerdrWt, { recursive: true })
      fs.mkdirSync(brokenGitHerdrWt, { recursive: true })

      fs.writeFileSync(path.join(wtGitDir, 'commondir'), '../..\n', 'utf8')
      fs.writeFileSync(path.join(validHerdrWt, '.git'), `gitdir: ${wtGitDir}\n`, 'utf8')
      fs.writeFileSync(path.join(brokenGitHerdrWt, '.git'), 'not-a-valid-pointer\n', 'utf8')

      // Valid .git pointer -> resolves to main repo
      assert.deepEqual(resolveGitProjectRoot(validHerdrWt), {
        projectPath: mainRepo,
        projectTitle: 'sample-project',
        isWorktree: true,
        worktreePath: validHerdrWt,
        worktreeName: 'fix-nav',
      })

      // Missing .git -> still detects isWorktree: true via .herdr/worktrees/<repo>/<wt>
      assert.deepEqual(resolveGitProjectRoot(missingGitHerdrWt), {
        projectPath: missingGitHerdrWt,
        projectTitle: 'sample-project',
        isWorktree: true,
        worktreePath: missingGitHerdrWt,
        worktreeName: 'orphan-branch',
      })

      // Broken .git -> still detects isWorktree: true via .herdr/worktrees/<repo>/<wt>
      assert.deepEqual(resolveGitProjectRoot(brokenGitHerdrWt), {
        projectPath: brokenGitHerdrWt,
        projectTitle: 'sample-project',
        isWorktree: true,
        worktreePath: brokenGitHerdrWt,
        worktreeName: 'corrupt-branch',
      })
    })
  })

  it('handles non-git dirs, git submodules, empty inputs, and pure injected mocks', () => {
    // Non-git dir on disk
    withTempDir((tmp) => {
      const plain = path.join(tmp, 'plain-notes')
      fs.mkdirSync(plain)
      assert.deepEqual(resolveGitProjectRoot(plain), {
        projectPath: plain,
        projectTitle: 'plain-notes',
        isWorktree: false,
        worktreePath: null,
        worktreeName: null,
      })
    })

    // Git submodule (.git file pointing to /.git/modules/<name>, no commondir)
    const submoduleRes = resolveGitProjectRoot('/mock/parent/vendor/submod', {
      fsStatSync: (p) => {
        if (p === '/mock/parent/vendor/submod/.git') return { isFile: () => true, isDirectory: () => false }
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      },
      fsReadFileSync: (p) => {
        if (p === '/mock/parent/vendor/submod/.git') return 'gitdir: ../../.git/modules/vendor/submod\n'
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      },
      fsRealpathSync: (p) => p,
    })
    assert.deepEqual(submoduleRes, {
      projectPath: '/mock/parent/vendor/submod',
      projectTitle: 'submod',
      isWorktree: false,
      worktreePath: null,
      worktreeName: null,
    })

    // Pure mock worktree without disk I/O (returning Buffer from fsReadFileSync)
    const mockedWt = resolveGitProjectRoot('/virtual/wt-one', {
      fsStatSync: (p) => {
        if (p === '/virtual/wt-one/.git') return { isFile: () => true, isDirectory: () => false }
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      },
      fsReadFileSync: (p) => {
        if (p === '/virtual/wt-one/.git') return Buffer.from('gitdir: /virtual/main-repo/.git/worktrees/wt-one\n')
        if (p === '/virtual/main-repo/.git/worktrees/wt-one/commondir') return Buffer.from('../..\n')
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      },
      fsRealpathSync: (p) => p,
    })
    assert.deepEqual(mockedWt, {
      projectPath: '/virtual/main-repo',
      projectTitle: 'main-repo',
      isWorktree: true,
      worktreePath: '/virtual/wt-one',
      worktreeName: 'wt-one',
    })

    // Empty / invalid input
    assert.deepEqual(resolveGitProjectRoot(''), {
      projectPath: '',
      projectTitle: '',
      isWorktree: false,
      worktreePath: null,
      worktreeName: null,
    })
    assert.deepEqual(resolveGitProjectRoot(null), {
      projectPath: '',
      projectTitle: '',
      isWorktree: false,
      worktreePath: null,
      worktreeName: null,
    })
  })
})

describe('v16 fleet-paths: isFragmentedWorktreePath', () => {
  it('detects /.herdr/worktrees/, /.worktrees/, and *-worktrees/ paths', () => {
    assert.equal(isFragmentedWorktreePath('/sandbox/alice/.herdr/worktrees/sample-project/feat-1'), true)
    assert.equal(isFragmentedWorktreePath('/sandbox/alice/.herdr/worktrees/dsh-fleet/fix/sub'), true)
    assert.equal(isFragmentedWorktreePath('/sandbox/alice/workspace/dsh-fleet-worktrees/v16'), true)
    assert.equal(isFragmentedWorktreePath('/sandbox/alice/workspace/repo/.worktrees/branch-a'), true)
    assert.equal(isFragmentedWorktreePath('C:\\Users\\me\\.herdr\\worktrees\\repo\\wt'), true)
  })

  it('returns false for regular repos and empty/non-string inputs', () => {
    assert.equal(isFragmentedWorktreePath('/sandbox/alice/workspace/dsh-fleet'), false)
    assert.equal(isFragmentedWorktreePath('/sandbox/alice/workspace/sample-project'), false)
    assert.equal(isFragmentedWorktreePath('/sandbox/alice/workspace/worktrees-tool'), false)
    assert.equal(isFragmentedWorktreePath('/sandbox/alice/workspace/my-worktree'), false)
    assert.equal(isFragmentedWorktreePath(''), false)
    assert.equal(isFragmentedWorktreePath('   '), false)
    assert.equal(isFragmentedWorktreePath(null), false)
    assert.equal(isFragmentedWorktreePath(undefined), false)
  })
})
