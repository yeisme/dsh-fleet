import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverAcpPresets, loadAcpProfiles, saveAcpProfile, deleteAcpProfile } from '../lib/fleet/acp-discovery.js'
import { appendAcpFrame, listPersistedAcpSessions, readAcpHistory, recordAcpSession } from '../lib/fleet/acp-history.js'
import { createAcpModule } from '../lib/app/modules/acp.js'

test('ACP discovery uses executable checks and hides profile secrets', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-acp-discovery-'))
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const opencode = join(bin, 'opencode')
  writeFileSync(opencode, '#!/bin/sh\n')
  chmodSync(opencode, 0o755)
  const presets = discoverAcpPresets({ path: bin })
  assert.equal(presets.find((entry) => entry.id === 'opencode-acp').available, true)
  assert.equal(presets.find((entry) => entry.id === 'opencode-acp').resolvedPath, opencode)
  const profilesPath = join(root, 'acp-agents.json')
  saveAcpProfile({ id: 'secret-agent', name: 'Secret Agent', argv: ['agent', '--acp'], env: { API_KEY: 'super-secret', EMPTY: '' } }, { profilesPath })
  const publicProfiles = loadAcpProfiles({ profilesPath })
  assert.equal(publicProfiles[0].hasEnv, true)
  assert.deepEqual(publicProfiles[0].envKeys, ['API_KEY'])
  assert.equal(JSON.stringify(publicProfiles), JSON.stringify(publicProfiles).includes('super-secret') ? 'unexpected-secret' : JSON.stringify(publicProfiles))
  assert.equal(deleteAcpProfile('secret-agent', { profilesPath }).deleted, true)
})

test('ACP history persists bounded metadata and JSONL frames', () => {
  const historyDir = mkdtempSync(join(tmpdir(), 'dsh-acp-history-'))
  recordAcpSession({ id: 'acp:session-1', name: 'Session', agentKind: 'codex', argv: ['codex-acp'], cwd: '/tmp', status: 'idle' }, { historyDir })
  appendAcpFrame('acp:session-1', { type: 'prompt', text: 'hello' }, { historyDir })
  appendAcpFrame('acp:session-1', { type: 'assistant', text: 'world' }, { historyDir })
  assert.equal(listPersistedAcpSessions({ historyDir })[0].messageCount, 2)
  assert.deepEqual(readAcpHistory('session-1', 1, { historyDir }).map((frame) => frame.text), ['world'])
  assert.match(readFileSync(join(historyDir, 'session-1.jsonl'), 'utf8'), /hello/)
})

test('ACP module exposes catalog, persistence and explicit enable toggle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-acp-module-'))
  const module = createAcpModule({ profilesPath: join(root, 'profiles.json'), historyDir: join(root, 'sessions') })
  assert.equal(module.enabled, true)
  assert.ok(Array.isArray(module.catalog().presets))
  assert.deepEqual(await module.start({ enabled: false }), { ok: true, enabled: false })
  assert.equal(module.enabled, false)
  await module.dispose()
})
