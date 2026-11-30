import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

const root = new URL('../', import.meta.url)
const read = (file) => fs.readFileSync(new URL(file, root), 'utf8')

test('session surface pure tab and approval contracts', async () => {
  const source = read('src/fleet/session-surface.jsx')
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-session-surface-'))
  const bundle = path.join(tempDir, 'session-surface.mjs')
  try {
    execFileSync('bun', ['build', new URL('../src/fleet/session-surface.jsx', import.meta.url).pathname, '--target=node', '--format=esm', '--outfile', bundle], { stdio: 'pipe' })
    const surface = await import(`file://${bundle}`)
    assert.equal(surface.normalizeSurfaceTab('chat'), 'transcript')
    assert.equal(surface.normalizeSurfaceTab('tui'), 'terminal')
    assert.equal(surface.normalizeSurfaceTab('screen'), 'terminal')
    assert.equal(surface.normalizeSurfaceTab('diff'), 'diff')

    const herdr = surface.extractPendingApproval({ id: 'p1', status: 'blocked', revision: 7, pendingApproval: { id: 'a1', title: 'Run command', summary: 'Need access', command: 'bun test' } }, [])
    assert.deepEqual(herdr, { id: 'a1', title: 'Run command', summary: 'Need access', command: 'bun test', options: [], revision: 7, source: 'herdr' })

    const acp = surface.extractPendingApproval({ id: 'p2', revision: 9, status: 'working' }, [{ kind: 'permissionRequest', requestId: 'r1', title: 'Read file', reason: 'Workspace access', command: 'cat README.md' }])
    assert.deepEqual(acp, { id: 'r1', title: 'Read file', summary: 'Workspace access', command: 'cat README.md', options: [], revision: 9, source: 'acp' })
    assert.equal(surface.extractPendingApproval({ status: 'idle' }, [{ kind: 'text', text: 'done' }]), null)
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('session surface and Stage expose hot keep-alive and Ovis approval UI', () => {
  const surface = read('src/fleet/session-surface.jsx')
  const stage = read('src/fleet/stage.jsx')
  assert.match(surface, /mountedTabs/)
  assert.match(surface, /display: tab === 'terminal' \? 'flex' : 'none'/)
  assert.match(surface, /<OvisApprovalCard/)
  assert.match(surface, /对话/)
  assert.match(surface, /真终端/)
  assert.match(surface, /Diff/)
  assert.match(stage, /setMountedTabs\(new Set\(\['transcript'\]\)\)/)
  assert.match(stage, /mountedTabs\.has\('screen'\)/)
  assert.match(stage, /display: activeTab === 'screen' \? 'block' : 'none'/)
  assert.match(stage, /<OvisApprovalCard/)
})

test('fleet session surface keeps forbidden UI and network patterns out of touched files', () => {
  for (const file of ['src/fleet/session-surface.jsx', 'src/fleet/stage.jsx']) {
    const source = read(file)
    assert.doesNotMatch(source, /backdropFilter/)
    assert.doesNotMatch(source, /fetch\(/)
    assert.doesNotMatch(source, /<select/)
    assert.doesNotMatch(source, /state-done-/)
  }
})
