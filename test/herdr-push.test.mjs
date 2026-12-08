import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createConfigStore } from '../server/config.js'
import { HerdrHub } from '../server/herdr/hub.js'
import {
  isUnderAllowedTranscriptRoot,
  parseTranscriptLines,
  resolveTranscriptPath,
  TranscriptTailer,
} from '../server/herdr/tailer.js'
import {
  executeGitAction,
  fetchSnapshot,
  invalidateGitSummaryCache,
  normalizeIntegrationItem,
  parseGitDiffOutput,
  readGitDiff,
  readGitSummary,
  readVisiblePane,
  validateRelativeGitFile,
} from '../server/herdr/transport.js'
import { parseApprovalOptions, stripAnsi } from '../shared/approval-options.js'
import { classifyAgent, groupAgentsForRoster, normalizeAgentFamily, sortAgents, summarizeAttention } from '../shared/attention.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function createMockHerdrV22Server(socketPath, state, { requirePaneIdOnScoped = false } = {}) {
  const actions = []
  const subscriptionsSeen = []
  const subscribers = new Set()

  const server = net.createServer((conn) => {
    let buf = ''
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) { nl = buf.indexOf('\n'); continue }
        const req = JSON.parse(line)
        if (req.method === 'events.subscribe') {
          const subs = req.params?.subscriptions || []
          subscriptionsSeen.push(subs)
          const missingPaneId = requirePaneIdOnScoped && subs.some(
            (s) => (s.type === 'pane.agent_status_changed' || s.type === 'pane.scroll_changed') && !s.pane_id,
          )
          if (missingPaneId) {
            conn.end(`${JSON.stringify({ id: req.id, error: { code: 'invalid_request', message: 'invalid request: missing field `pane_id`' } })}\n`)
            return
          }
          subscribers.add(conn)
          conn.on('close', () => subscribers.delete(conn))
          conn.write(`${JSON.stringify({ id: req.id, result: { type: 'subscription_started' } })}\n`)
          nl = buf.indexOf('\n')
          continue
        }
        let result = {}
        if (req.method === 'session.snapshot') {
          result = { type: 'session_snapshot', snapshot: state.snapshot }
        } else if (req.method === 'pane.read') {
          result = {
            type: 'pane_read',
            read: {
              pane_id: req.params.pane_id,
              text: state.screen,
              revision: state.screenRevision ?? state.snapshot.agents?.[0]?.revision ?? 1,
              source: req.params.source || 'visible',
              truncated: false,
            },
          }
        } else if (req.method === 'integration.list') {
          result = { type: 'integration_list', integrations: state.integrations || [] }
        } else if (req.method === 'worktree.create' || req.method === 'workspace.create') {
          actions.push(req)
          result = { workspace: { workspace_id: 'w9' }, root_pane: { pane_id: 'w9:p1' } }
        } else if (req.method === 'agent.start' && state.failAgentStart) {
          actions.push(req)
          conn.end(`${JSON.stringify({ id: req.id, error: { code: 'start_failed', message: 'cli missing' } })}\n`)
          return
        } else {
          actions.push(req)
          result = { ok: true }
        }
        conn.end(`${JSON.stringify({ id: req.id, result })}\n`)
        nl = buf.indexOf('\n')
      }
    })
  })

  function pushEvent(evObj) {
    const line = `${JSON.stringify(evObj)}\n`
    for (const c of subscribers) {
      try { c.write(line) } catch {}
    }
  }

  return new Promise((resolve) => {
    server.listen(socketPath, () => resolve({
      server,
      actions,
      subscriptionsSeen,
      subscribers,
      pushEvent,
      closeAll: () => {
        for (const c of subscribers) { try { c.destroy() } catch {} }
        server.close()
      },
    }))
  })
}

async function waitFor(predicate, timeoutMs = 1500, stepMs = 5) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const val = predicate()
    if (val) return val
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`)
}

test('events.subscribe pushes state + frame updates in <100ms with 30ms burst coalescing', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-herdr-push-'))
  const sockPath = path.join(tmp, 'herdr.sock')
  const state = {
    snapshot: {
      workspaces: [{ workspace_id: 'w1', label: 'demo' }],
      agents: [{
        pane_id: 'w1:p1', workspace_id: 'w1', tab_id: 'w1:t1',
        agent: 'claude', display_agent: 'claude · demo', agent_status: 'idle',
        cwd: tmp, revision: 1, completion_seq: 1,
      }],
    },
    screen: 'Ready>',
    screenRevision: 1,
  }
  const mock = await createMockHerdrV22Server(sockPath, state)
  const hub = new HerdrHub({ configStore: createConfigStore(tmp), dataDir: tmp, socketPath: sockPath, homeDir: tmp })

  try {
    const events = []
    const unsub = hub.subscribe((ev) => events.push({ ...ev, at: Date.now() }))
    await waitFor(() => mock.subscribers.size === 1)

    // Verify all 13 Herdr v22 event types were requested
    const subscribedTypes = new Set(mock.subscriptionsSeen[0].map((s) => s.type))
    for (const expected of [
      'workspace.created', 'workspace.updated', 'workspace.renamed', 'workspace.closed',
      'worktree.created', 'worktree.removed',
      'pane.created', 'pane.closed', 'pane.updated', 'pane.exited',
      'pane.agent_detected', 'pane.agent_status_changed', 'pane.scroll_changed',
    ]) {
      assert.ok(subscribedTypes.has(expected), `missing subscription type: ${expected}`)
    }

    hub.setClientWatch('client-1', 'local:w1:p1')
    assert.equal(hub.getActiveLeaseCount(), 1)
    await waitFor(() => events.some((e) => e.type === 'frame' && e.payload.screen === 'Ready>'))
    events.length = 0

    // Push a burst of 6 events and measure end-to-end latency to subscriber (<100ms)
    state.snapshot.agents[0].agent_status = 'working'
    state.snapshot.agents[0].revision = 2
    state.screen = '\x1b[32mAllow edit?\x1b[0m\n1. Allow once\n2. Deny\n'
    state.screenRevision = 2

    const t0 = Date.now()
    for (let i = 0; i < 6; i += 1) {
      mock.pushEvent({ event: 'pane.agent_status_changed', data: { pane_id: 'w1:p1', agent_status: 'working' } })
    }
    const frameEv = await waitFor(() => events.find((e) => e.type === 'frame' && e.payload.revision === 2), 500)
    const stateEv = events.find((e) => e.type === 'state' && e.payload.agents[0]?.status === 'working')
    const latencyMs = frameEv.at - t0

    assert.ok(stateEv, 'must push updated state event')
    assert.ok(latencyMs < 100, `push latency must be <100ms, got ${latencyMs}ms`)
    assert.equal(frameEv.payload.approval?.kind, 'numbered')
    assert.equal(frameEv.payload.options.length, 2)

    // Wait briefly to confirm burst coalesced into 1 state + 1 frame push (not 6)
    await new Promise((r) => setTimeout(r, 60))
    const frameCount = events.filter((e) => e.type === 'frame').length
    assert.equal(frameCount, 1, `6 burst events should coalesce into 1 frame emission, got ${frameCount}`)

    // Releasing client drops active lease count to 0 cleanly
    assert.equal(hub.releaseClient('client-1'), true)
    assert.equal(hub.getActiveLeaseCount(), 0)
    unsub()
  } finally {
    hub.dispose()
    mock.closeAll()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('events.subscribe gracefully handles strict Herdr v22 pane_id requirement on pane-scoped subscriptions', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-herdr-v22-'))
  const sockPath = path.join(tmp, 'herdr.sock')
  const state = {
    snapshot: { workspaces: [{ workspace_id: 'w1', label: 'v22' }], agents: [{ pane_id: 'w1:p1', workspace_id: 'w1', agent: 'pi', agent_status: 'idle', cwd: tmp, revision: 1 }] },
    screen: 'pi>',
  }
  const mock = await createMockHerdrV22Server(sockPath, state, { requirePaneIdOnScoped: true })
  const hub = new HerdrHub({ configStore: createConfigStore(tmp), dataDir: tmp, socketPath: sockPath, homeDir: tmp })

  try {
    const events = []
    const unsub = hub.subscribe((ev) => events.push(ev))
    // First bare subscribe gets invalid_request (missing pane_id) -> immediate retry succeeds
    await waitFor(() => mock.subscribers.size === 1)
    assert.ok(mock.subscriptionsSeen.length >= 2)

    // Watching local:w1:p1 upgrades subscription to include pane_id-scoped pane.agent_status_changed & pane.scroll_changed
    hub.setClientWatch('c-v22', 'local:w1:p1')
    await waitFor(() => mock.subscriptionsSeen.some((subs) => subs.some((s) => s.type === 'pane.scroll_changed' && s.pane_id === 'w1:p1')))

    state.screen = 'pi> updated'
    state.screenRevision = 2
    mock.pushEvent({ event: 'pane.scroll_changed', data: { pane_id: 'w1:p1' } })
    const pushed = await waitFor(() => events.find((e) => e.type === 'frame' && e.payload.screen === 'pi> updated'), 500)
    assert.equal(pushed.payload.screen, 'pi> updated')

    hub.releaseClient('c-v22')
    assert.equal(hub.getActiveLeaseCount(), 0)
    unsub()
  } finally {
    hub.dispose()
    mock.closeAll()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('TranscriptTailer reads ONLY delta bytes on append, resets on truncation, enforces realpathSync, and never guesses cwd+mtime', async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'df-tailer-home-'))
  const claudeDir = path.join(fakeHome, '.claude', 'projects', 'proj-a')
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-outside-'))
  fs.mkdirSync(claudeDir, { recursive: true })

  const transcriptPath = path.join(claudeDir, 'sess-123.jsonl')
  const outsideFile = path.join(outsideDir, 'secret.jsonl')
  const symlinkEscape = path.join(claudeDir, 'escape.jsonl')
  fs.writeFileSync(outsideFile, `${JSON.stringify({ type: 'user', message: { content: 'secret' } })}\n`)
  fs.symlinkSync('/etc/passwd', symlinkEscape)

  const line1 = `${JSON.stringify({ type: 'user', message: { content: 'First prompt ' + 'x'.repeat(500) } })}\n`
  const line2 = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'First answer' }] } })}\n`
  fs.writeFileSync(transcriptPath, line1 + line2, 'utf8')

  const tailer = new TranscriptTailer({ homeDir: fakeHome, debounceMs: 10 })
  try {
    // 1. Security: realpathSync rejects /etc/passwd, outside files, and symlinks pointing outside
    assert.equal(isUnderAllowedTranscriptRoot('/etc/passwd', fakeHome), false)
    assert.equal(isUnderAllowedTranscriptRoot(outsideFile, fakeHome), false)
    assert.equal(isUnderAllowedTranscriptRoot(symlinkEscape, fakeHome), false)
    assert.equal(resolveTranscriptPath({ family: 'claude', agentSession: { kind: 'path', value: '/etc/passwd' } }, fakeHome), null)
    assert.equal(resolveTranscriptPath({ family: 'claude', agentSession: { kind: 'path', value: symlinkEscape } }, fakeHome), null)

    // 2. Strong identity ONLY: zero cwd + mtime guessing when agentSession is absent
    assert.equal(resolveTranscriptPath({ family: 'claude', cwd: claudeDir, agentSession: null }, fakeHome), null)
    assert.equal(resolveTranscriptPath({ family: 'claude', agentSession: { kind: 'id', value: 'sess-123' } }, fakeHome), fs.realpathSync(transcriptPath))

    // 3. Initial watch reads initial file size
    const updates = []
    const unwatch = tailer.watch(transcriptPath, 'claude', (turns) => updates.push(turns))
    assert.equal(tailer.getActiveWatcherCount(), 1)
    const initialSize = Buffer.byteLength(line1 + line2, 'utf8')
    assert.equal(tailer.getStats(transcriptPath).offset, initialSize)
    assert.equal(tailer.getStats(transcriptPath).bytesReadTotal, initialSize)
    assert.equal(tailer.readTurns(transcriptPath, 'claude').length, 2)

    // 4. Append new turns (after watcher is live) -> MUST read ONLY newly appended delta bytes (O(delta)!)
    await new Promise((r) => setTimeout(r, 60))
    const line3 = `${JSON.stringify({ type: 'user', message: { content: 'Delta follow-up' } })}\n`
    const deltaBytes = Buffer.byteLength(line3, 'utf8')
    fs.appendFileSync(transcriptPath, line3, 'utf8')

    await waitFor(() => updates.some((t) => t.length === 3), 1000)
    const statsAfterAppend = tailer.getStats(transcriptPath)
    assert.equal(statsAfterAppend.lastBytesRead, deltaBytes, `expected O(delta) read of ${deltaBytes}B, got ${statsAfterAppend.lastBytesRead}B`)
    assert.equal(statsAfterAppend.bytesReadTotal, initialSize + deltaBytes)
    assert.equal(statsAfterAppend.offset, initialSize + deltaBytes)
    assert.equal(tailer.readTurns(transcriptPath, 'claude')[2].text, 'Delta follow-up')

    // 4b. Second steady-state fs.watch append with partial line split across two writes
    const line4 = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Split write ok' }] } })}\n`
    const half = Math.floor(line4.length / 2)
    fs.appendFileSync(transcriptPath, line4.slice(0, half), 'utf8')
    await new Promise((r) => setTimeout(r, 35))
    fs.appendFileSync(transcriptPath, line4.slice(half), 'utf8')
    await waitFor(() => updates.some((t) => t.length === 4 && t[3].text === 'Split write ok'), 1000)
    assert.equal(tailer.getStats(transcriptPath).bytesReadTotal, initialSize + deltaBytes + Buffer.byteLength(line4, 'utf8'))

    // 5. File truncation / rotation (stat.size < offset) resets offset cleanly
    const freshLine = `${JSON.stringify({ type: 'user', message: { content: 'Rotated fresh session' } })}\n`
    fs.writeFileSync(transcriptPath, freshLine, 'utf8')
    await waitFor(() => updates.some((t) => t.length === 1 && t[0].text === 'Rotated fresh session'), 1000)
    const statsAfterTrunc = tailer.getStats(transcriptPath)
    assert.equal(statsAfterTrunc.offset, Buffer.byteLength(freshLine, 'utf8'))
    assert.ok(statsAfterTrunc.resetCount >= 1)

    // 6. Disposing last watcher closes fs.watch immediately (zero FD/watcher leaks)
    unwatch()
    assert.equal(tailer.getActiveWatcherCount(), 0)
    assert.equal(tailer.getStats(transcriptPath), null)
  } finally {
    tailer.dispose()
    fs.rmSync(fakeHome, { recursive: true, force: true })
    fs.rmSync(outsideDir, { recursive: true, force: true })
  }
})

test('disabled SSH host NEVER falls back to local socket across fetchSnapshot, readVisiblePane, readViewportFrame, act, diff, and manage', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-herdr-ssh-guard-'))
  const sockPath = path.join(tmp, 'herdr.sock')
  const state = {
    snapshot: {
      workspaces: [{ workspace_id: 'w1', label: 'local-box' }],
      agents: [{ pane_id: 'w1:p1', workspace_id: 'w1', agent: 'claude', agent_status: 'idle', cwd: tmp, revision: 3 }],
    },
    screen: 'LOCAL SECRET SCREEN',
  }
  const mock = await createMockHerdrV22Server(sockPath, state)
  const cfgStore = createConfigStore(tmp)
  cfgStore.update({ sshHosts: [{ id: 'gpu-1', label: 'GPU Box', host: '10.0.0.99', enabled: false }] })
  const hub = new HerdrHub({ configStore: cfgStore, dataDir: tmp, socketPath: sockPath, homeDir: tmp })

  try {
    // Transport-level direct guard
    const disabledMachine = { id: 'gpu-1', host: '10.0.0.99', remote: true, enabled: false }
    const snap = await fetchSnapshot(disabledMachine)
    assert.equal(snap.ok, false)
    assert.equal(snap.agents.length, 0)
    await assert.rejects(() => readVisiblePane(disabledMachine, 'w1:p1'), (e) => e.statusCode === 404 && e.code === 'remote_disabled')
    const diffRes = await readGitDiff(disabledMachine, tmp)
    assert.equal(diffRes.ok, false)

    // Hub-level guard: inject stale remote agent with same paneId w1:p1 as local
    await hub.getState()
    hub.state.agents.push({
      uid: 'ssh:gpu-1:w1:p1', paneId: 'w1:p1', machineId: 'gpu-1', machineLabel: 'GPU Box',
      remote: true, family: 'claude', title: 'Remote Claude', status: 'idle', cwd: tmp, revision: 3,
    })

    const frame = await hub.readViewportFrame('ssh:gpu-1:w1:p1')
    assert.equal(frame.ok, false, 'disabled SSH host must return ok=false, NEVER local screen')
    assert.equal(frame.screen, '')

    await assert.rejects(
      () => hub.act({ uid: 'ssh:gpu-1:w1:p1', kind: 'prompt', text: 'do not hit local' }),
      (e) => e.statusCode === 404 && e.code === 'remote_disabled',
    )
    await assert.rejects(
      () => hub.manage({ action: 'create', machineId: 'gpu-1', kind: 'claude', cwd: '/tmp' }),
      (e) => e.statusCode === 404 && e.code === 'remote_disabled',
    )
    const hubDiff = await hub.readDiff({ uid: 'ssh:gpu-1:w1:p1' })
    assert.equal(hubDiff.ok, false)
    assert.equal(mock.actions.length, 0, 'zero local actions may be sent for disabled SSH host')
  } finally {
    hub.dispose()
    mock.closeAll()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('writePolicy, expectRevision 409 rollback, dual rate-limit buckets, close-pane confirmed:true, integration.list, and git diff --cached', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-herdr-policy-'))
  const sockPath = path.join(tmp, 'herdr.sock')
  const state = {
    snapshot: {
      workspaces: [{ workspace_id: 'w1', label: 'demo' }],
      agents: [{
        pane_id: 'w1:p1', workspace_id: 'w1', tab_id: 'w1:t1',
        agent: 'claude', display_agent: 'claude · demo', agent_status: 'waiting_input',
        cwd: tmp, revision: 7, completion_seq: 2,
      }],
    },
    screen: 'Allow edit?\n1. Allow once\n2. Deny\n',
    screenRevision: 7,
    integrations: [
      { target: 'antigravity_cli', label: 'antigravity-cli', command: 'agy', available: true, state: 'current' },
      { target: 'claude', label: 'claude', command: 'claude', available: true, state: 'outdated' },
      { target: 'grok', label: 'grok', command: 'grok', available: false, state: 'not_installed' },
    ],
  }
  const mock = await createMockHerdrV22Server(sockPath, state)
  const cfgStore = createConfigStore(tmp)
  const hub = new HerdrHub({ configStore: cfgStore, dataDir: tmp, socketPath: sockPath, homeDir: tmp })

  try {
    await hub.getState()

    // Herdr v22 integration.list normalization
    const integrations = await hub.listIntegrations()
    assert.equal(integrations.length, 2)
    assert.deepEqual(integrations[0], {
      id: 'antigravity-cli', target: 'antigravity_cli', command: 'agy',
      available: true, status: 'current', version: null, path: null,
    })
    assert.equal(normalizeIntegrationItem({ target: 'grok', label: 'grok', state: 'not_installed' }), null)

    // writePolicy: read-only rejects all writes with 403
    cfgStore.update({ writePolicy: 'read-only' })
    await assert.rejects(() => hub.act({ uid: 'local:w1:p1', kind: 'prompt', text: 'hi' }), (e) => e.statusCode === 403 && e.code === 'read_only_policy')
    await assert.rejects(() => hub.manage({ action: 'rename', uid: 'local:w1:p1', name: 'x' }), (e) => e.statusCode === 403)

    // writePolicy: dsh-only rejects non-UI origin with 403
    cfgStore.update({ writePolicy: 'dsh-only' })
    await assert.rejects(() => hub.act({ uid: 'local:w1:p1', kind: 'prompt', text: 'hi', origin: 'bot' }), (e) => e.statusCode === 403)

    // expectRevision 409 conflict rolls back prompt rate slot so 2 real prompts still succeed!
    await assert.rejects(
      () => hub.act({ uid: 'local:w1:p1', kind: 'prompt', text: 'stale', expectRevision: 6 }),
      (e) => e.statusCode === 409 && e.code === 'revision_conflict' && e.currentRevision === 7,
    )
    await hub.act({ uid: 'local:w1:p1', kind: 'prompt', text: 'first', expectRevision: 7 })
    assert.equal(mock.actions[0].method, 'agent.prompt')
    assert.equal('wait' in mock.actions[0].params, false, 'agent.prompt must omit wait field per Herdr v22')
    await hub.act({ uid: 'local:w1:p1', kind: 'prompt', text: 'second', expectRevision: 7 })
    // 3rd prompt in same second hits 2 req/s prompt cap
    await assert.rejects(() => hub.act({ uid: 'local:w1:p1', kind: 'prompt', text: 'third' }), (e) => e.statusCode === 429)

    // Interactive keys/text bucket allows 14 req/s independently of prompt bucket
    for (let i = 0; i < 14; i += 1) {
      await hub.act({ uid: 'local:w1:p1', kind: i % 2 === 0 ? 'keys' : 'text', keys: ['enter'], text: 'a' })
    }
    await assert.rejects(() => hub.act({ uid: 'local:w1:p1', kind: 'keys', keys: ['enter'] }), (e) => e.statusCode === 429)

    // close-pane requires confirmed: true
    await assert.rejects(
      () => hub.manage({ action: 'close-pane', uid: 'local:w1:p1', confirmed: false }),
      (e) => e.statusCode === 400 && e.code === 'confirmation_required',
    )
    await hub.manage({ action: 'rename', uid: 'local:w1:p1', name: 'renamed-claude' })
    assert.ok(mock.actions.some((a) => a.method === 'agent.rename' && a.params.name === 'renamed-claude'))
    await hub.manage({ action: 'focus', uid: 'local:w1:p1' })
    assert.ok(mock.actions.some((a) => a.method === 'agent.focus'))
    await hub.manage({ action: 'close-pane', uid: 'local:w1:p1', confirmed: true })
    assert.ok(mock.actions.some((a) => a.method === 'pane.close' && a.params.pane_id === 'w1:p1'))

    // create worktree + initialPrompt
    const created = await hub.manage({
      action: 'create', kind: 'claude', name: 'feat-wt', cwd: tmp,
      createWorktree: true, branch: 'feat/push', baseRef: 'main', initialPrompt: 'hello wt', settleMs: 0,
    })
    assert.equal(created.ok, true)
    assert.equal(created.workspaceId, 'w9')
    assert.equal(created.paneId, 'w9:p1')
    assert.ok(mock.actions.some((a) => a.method === 'worktree.create' && a.params.branch === 'feat/push' && a.params.base === 'main'))
    assert.ok(mock.actions.some((a) => a.method === 'agent.start' && a.params.kind === 'claude'))
    assert.ok(mock.actions.some((a) => a.method === 'agent.prompt' && a.params.text === 'hello wt'))

    // Real git diff --cached fallback + branch detection + truncated flag
    execFileSync('git', ['init', '-b', 'feat-diff', tmp])
    execFileSync('git', ['-C', tmp, 'config', 'user.email', 'test@example.com'])
    execFileSync('git', ['-C', tmp, 'config', 'user.name', 'Test'])
    fs.writeFileSync(path.join(tmp, 'a.txt'), 'hello\n')
    execFileSync('git', ['-C', tmp, 'add', 'a.txt'])
    execFileSync('git', ['-C', tmp, 'commit', '-m', 'init'])
    fs.writeFileSync(path.join(tmp, 'a.txt'), 'hello\nstaged line\n')
    execFileSync('git', ['-C', tmp, 'add', 'a.txt'])
    const diff = await hub.readDiff({ uid: 'local:w1:p1', file: 'a.txt' })
    assert.equal(diff.ok, true)
    assert.equal(diff.branch, 'feat-diff')
    assert.equal(diff.stagedOnly, true)
    assert.equal(diff.truncated, false)
    assert.match(diff.patch, /\+staged line/)
  } finally {
    hub.dispose()
    mock.closeAll()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('v0.4.1 Herdr diffSummary cache, gitAction commit/revert-file guards, path traversal rejection, and getTelemetry()', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-herdr-git-'))
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-herdr-out-'))
  const sockPath = path.join(tmp, 'herdr.sock')
  const repoDir = path.join(tmp, 'repo')
  fs.mkdirSync(repoDir, { recursive: true })
  execFileSync('git', ['init', '-b', 'main', repoDir])
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'])
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test'])
  fs.writeFileSync(path.join(repoDir, 'app.js'), 'line1\nline2\n')
  execFileSync('git', ['-C', repoDir, 'add', 'app.js'])
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'initial commit'])

  const state = {
    snapshot: {
      workspaces: [{ workspace_id: 'w1', label: 'git-ws' }],
      agents: [{
        pane_id: 'w1:p1', workspace_id: 'w1', tab_id: 'w1:t1',
        agent: 'codex', display_agent: 'codex · git', agent_status: 'idle',
        cwd: repoDir, revision: 1, completion_seq: 1,
      }],
    },
    screen: 'codex>',
    screenRevision: 1,
  }
  const mock = await createMockHerdrV22Server(sockPath, state)
  const cfgStore = createConfigStore(tmp)
  cfgStore.update({ sshHosts: [{ id: 's1', host: '127.0.0.1', port: 1, enabled: true }, { id: 's2', host: '127.0.0.1', port: 1, enabled: false }] })
  const hub = new HerdrHub({ configStore: cfgStore, dataDir: tmp, socketPath: sockPath, homeDir: tmp })

  try {
    const frames = []
    const unsub = hub.subscribe((ev) => { if (ev.type === 'frame') frames.push(ev.payload) })
    await waitFor(() => mock.subscribers.size === 1)
    await hub.getState()

    // Telemetry checks: pushConnected, remoteEnabledCount, eventCount, activeLeases, activeWatchers
    const tel0 = hub.getTelemetry()
    assert.equal(tel0.pushConnected, true)
    assert.equal(tel0.remoteEnabledCount, 1)
    assert.equal(tel0.activeLeases, 0)
    assert.equal(tel0.activeWatchers, 0)

    mock.pushEvent({ event: 'pane.scroll_changed', data: { pane_id: 'w1:p1' } })
    await waitFor(() => hub.getTelemetry().eventCount >= 1)

    // Modify file -> readGitSummary & readViewportFrame expose live diffSummary
    fs.writeFileSync(path.join(repoDir, 'app.js'), 'line1\nline2\nline3\n')
    invalidateGitSummaryCache(repoDir)
    const sum1 = await readGitSummary({ id: 'local', remote: false }, repoDir)
    assert.deepEqual(sum1, { branch: 'main', changedCount: 1, added: 1, removed: 0 })

    // 2s TTL cache hit returns cached summary without re-running git
    fs.writeFileSync(path.join(repoDir, 'extra.txt'), 'untracked\n')
    const sumCached = await readGitSummary({ id: 'local', remote: false }, repoDir)
    assert.equal(sumCached.changedCount, 1, '2s TTL cache should serve cached summary')
    invalidateGitSummaryCache(repoDir)

    hub.setClientWatch('c-git', 'local:w1:p1')
    assert.equal(hub.getTelemetry().activeLeases, 1)
    const frame1 = await hub.readViewportFrame('local:w1:p1')
    assert.deepEqual(frame1.diffSummary, { branch: 'main', changedCount: 2, added: 1, removed: 0 })

    // Disabled remote machine returns null summary and 404 remote_disabled on executeGitAction
    assert.equal(await readGitSummary({ id: 's2', host: '10.0.0.11', remote: true, enabled: false }, repoDir), null)
    await assert.rejects(
      () => executeGitAction({ id: 's2', host: '10.0.0.11', remote: true, enabled: false }, { cwd: repoDir, action: 'commit', message: 'nope' }),
      (e) => e.statusCode === 404 && e.code === 'remote_disabled',
    )

    // writePolicy: read-only returns 403 on gitAction
    cfgStore.update({ writePolicy: 'read-only' })
    await assert.rejects(
      () => hub.gitAction({ uid: 'local:w1:p1', action: 'commit', message: 'blocked' }),
      (e) => e.statusCode === 403 && e.code === 'read_only_policy',
    )
    await assert.rejects(
      () => hub.gitAction({ uid: 'local:w1:p1', action: 'revert-file', file: 'app.js', confirmed: true }),
      (e) => e.statusCode === 403 && e.code === 'read_only_policy',
    )
    cfgStore.update({ writePolicy: 'dsh-only' })
    await assert.rejects(
      () => hub.gitAction({ uid: 'local:w1:p1', action: 'commit', message: 'blocked', origin: 'bot' }),
      (e) => e.statusCode === 403 && e.code === 'dsh_only_policy',
    )

    // revert-file requires confirmed: true
    await assert.rejects(
      () => hub.gitAction({ uid: 'local:w1:p1', action: 'revert-file', file: 'app.js', confirmed: false }),
      (e) => e.statusCode === 400 && e.code === 'confirmation_required',
    )

    // Strict path traversal / null byte / symlink escape rejections
    const escapeLink = path.join(repoDir, 'escape-link')
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret')
    fs.symlinkSync(path.join(outsideDir, 'secret.txt'), escapeLink)
    for (const badPath of ['../outside.txt', 'a/../../etc/passwd', '/etc/passwd', 'app.js\0bad', 'dir\\app.js', '-rf', '.', '..', 'escape-link']) {
      assert.throws(() => validateRelativeGitFile(repoDir, badPath), (e) => e.statusCode === 400 && e.code === 'invalid_path', `must reject ${JSON.stringify(badPath)}`)
      await assert.rejects(
        () => hub.gitAction({ uid: 'local:w1:p1', action: 'revert-file', file: badPath, confirmed: true }),
        (e) => e.statusCode === 400 && e.code === 'invalid_path',
      )
    }
    fs.unlinkSync(escapeLink)

    // Valid revert-file on staged + modified tracked file restores cleanly & invalidates cache
    execFileSync('git', ['-C', repoDir, 'add', 'app.js'])
    const revRes = await hub.gitAction({ uid: 'local:w1:p1', action: 'revert-file', file: 'app.js', confirmed: true })
    assert.equal(revRes.ok, true)
    assert.equal(revRes.result.action, 'revert-file')
    assert.equal(fs.readFileSync(path.join(repoDir, 'app.js'), 'utf8'), 'line1\nline2\n')
    assert.equal(revRes.diff.files.some((f) => f.path === 'app.js'), false)

    // Empty commit message rejected with 400
    await assert.rejects(
      () => hub.gitAction({ uid: 'local:w1:p1', action: 'commit', message: '   ' }),
      (e) => e.statusCode === 400 && e.code === 'empty_commit_message',
    )

    // Valid commit commits remaining extra.txt, invalidates cache, and pushes refreshed frame with changedCount === 0
    frames.length = 0
    const commitRes = await hub.gitAction({ uid: 'local:w1:p1', action: 'commit', message: 'feat: add extra' })
    assert.equal(commitRes.ok, true)
    assert.equal(commitRes.result.action, 'commit')
    assert.ok(commitRes.result.hash.length >= 6)
    assert.equal(commitRes.diff.clean, true)
    assert.equal(commitRes.diff.files.length, 0)
    await waitFor(() => frames.some((f) => f.diffSummary && f.diffSummary.changedCount === 0), 1000)

    hub.releaseClient('c-git')
    assert.equal(hub.getTelemetry().activeLeases, 0)
    unsub()
  } finally {
    hub.dispose()
    mock.closeAll()
    fs.rmSync(tmp, { recursive: true, force: true })
    fs.rmSync(outsideDir, { recursive: true, force: true })
  }
})

test('HerdrHub live transcript fs.watch pushes frames immediately and releases watcher + lease to 0 on releaseClient', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-herdr-live-tr-'))
  const sockPath = path.join(tmp, 'herdr.sock')
  const piDir = path.join(tmp, '.pi', 'sessions')
  fs.mkdirSync(piDir, { recursive: true })
  const tp = path.join(piDir, 'live.jsonl')
  fs.writeFileSync(tp, `${JSON.stringify({ message: { role: 'user', content: 'start' } })}\n`)

  const state = {
    snapshot: {
      workspaces: [{ workspace_id: 'w1', label: 'pi-ws' }],
      agents: [{
        pane_id: 'w1:p2', workspace_id: 'w1', agent: 'pi', agent_status: 'working',
        cwd: tmp, revision: 1, agent_session: { kind: 'path', value: tp },
      }],
    },
    screen: 'pi running...',
    screenRevision: 1,
  }
  const mock = await createMockHerdrV22Server(sockPath, state)
  const hub = new HerdrHub({ configStore: createConfigStore(tmp), dataDir: tmp, socketPath: sockPath, homeDir: tmp })

  try {
    const frames = []
    const unsub = hub.subscribe((ev) => { if (ev.type === 'frame') frames.push(ev.payload) })
    await hub.getState()
    hub.setClientWatch('c-live', 'local:w1:p2')
    assert.equal(hub.getActiveLeaseCount(), 1)
    await waitFor(() => frames.some((f) => f.transcriptBound && f.turns.length === 1), 1000)
    assert.equal(hub.tailer.getActiveWatcherCount(), 1)

    await new Promise((r) => setTimeout(r, 60))
    fs.appendFileSync(tp, `${JSON.stringify({ message: { role: 'assistant', content: [{ type: 'text', text: 'live delta reply' }] } })}\n`)
    await waitFor(() => frames.some((f) => f.turns.length === 2 && f.turns[1].text === 'live delta reply'), 1000)

    // Drop persistent socket -> hub auto-reconnects
    for (const c of mock.subscribers) c.destroy()
    await waitFor(() => mock.subscribers.size === 1, 1500)

    // Release client -> both lease count AND fs.watch count drop immediately to 0
    hub.releaseClient('c-live')
    assert.equal(hub.getActiveLeaseCount(), 0)
    assert.equal(hub.tailer.getActiveWatcherCount(), 0)
    unsub()
  } finally {
    hub.dispose()
    mock.closeAll()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('shared attention, approval-options, and transcript/diff helpers remain compatible', () => {
  assert.equal(normalizeAgentFamily('cursor-agent'), 'cursor')
  const agents = [
    { uid: 'ssh:s1:w1:p2', machineId: 's1', machineLabel: 's1', remote: true, status: 'idle', completionSeq: 1, revision: 1 },
    { uid: 'local:w1:p1', machineId: 'local', machineLabel: '本机', remote: false, status: 'working', completionSeq: 1, revision: 2 },
    { uid: 'local:w1:p3', machineId: 'local', machineLabel: '本机', remote: false, status: 'blocked', completionSeq: 1, revision: 3 },
  ]
  assert.equal(classifyAgent(agents[2]), 'needs-you')
  assert.deepEqual(sortAgents(agents).map((a) => a.uid), ['local:w1:p3', 'local:w1:p1', 'ssh:s1:w1:p2'])
  assert.deepEqual(summarizeAttention(agents), { total: 3, needsYou: 1, unreadDone: 0, running: 1, idle: 1 })
  assert.deepEqual(groupAgentsForRoster(agents).map((g) => g.label), ['需要你', '本机', 'SSH · s1'])

  const parsed = parseApprovalOptions('\x1b[33mAllow command?\x1b[0m\n1. Allow\n2. Deny\n')
  assert.equal(stripAnsi('\x1b[33mhi\x1b[0m'), 'hi')
  assert.equal(parsed?.kind, 'numbered')
  assert.equal(parsed?.options[1].danger, true)

  const turns = parseTranscriptLines(JSON.stringify({ message: { role: 'user', content: 'hi' } }), 'pi')
  assert.equal(turns.length, 1)
  const d = parseGitDiffOutput({ status: ' M a.js\n', numstat: '3\t1\ta.js\n', patch: '+x' })
  assert.equal(d.files[0].added, 3)
})

test('ZERO-WRITE INVARIANT & <= 2,800 LOC budget across server/herdr/*', () => {
  const dir = path.join(ROOT, 'server/herdr')
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort()
  assert.deepEqual(files, ['checkpoints.js', 'hub.js', 'judge.js', 'runs.js', 'tailer.js', 'transport.js', 'worktree-env.js'])

  let totalLoc = 0
  for (const f of files) {
    const code = fs.readFileSync(path.join(dir, f), 'utf8')
    totalLoc += code.split('\n').length - (code.endsWith('\n') ? 1 : 0)
    assert.equal(/(?:from|import)\s*\(?\s*['"][^'"]*acp\//i.test(code) || /\.\.\/acp\//.test(code), false, `server/herdr/${f} must have ZERO imports from server/acp/*`)
    assert.ok(!/dsh-session|workspaceRegistry|ctx\.sessions|ctx\.agents|createBindingStore/.test(code), `server/herdr/${f} must never touch DSH session/workspace stores`)
    assert.ok(!/shell:\s*true/.test(code), `server/herdr/${f} must keep shell: false`)
  }
  assert.ok(totalLoc <= 2800, `server/herdr/* total LOC must be <= 2800, got ${totalLoc}`)
})
