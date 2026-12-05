import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createConfigStore } from '../server/config.js'
import { HerdrManager } from '../server/herdr/manager.js'
import { parseGitDiffOutput, parseTranscriptLines } from '../server/herdr/transcripts.js'
import { parseApprovalOptions, stripAnsi } from '../shared/approval-options.js'
import { classifyAgent, groupAgentsForRoster, sortAgents, summarizeAttention } from '../shared/attention.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function createMockHerdrSocket(socketPath, state) {
  const actions = []
  const server = net.createServer((conn) => {
    let buf = ''
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl === -1) return
      const req = JSON.parse(buf.slice(0, nl))
      let result = {}
      if (req.method === 'session.snapshot') {
        result = { type: 'session_snapshot', snapshot: state.snapshot }
      } else if (req.method === 'pane.read') {
        result = { type: 'pane_read', read: { pane_id: req.params.pane_id, text: state.screen } }
      } else {
        actions.push(req)
        result = { ok: true }
      }
      conn.end(`${JSON.stringify({ id: req.id, result })}\n`)
    })
  })
  return new Promise((resolve) => {
    server.listen(socketPath, () => resolve({ server, actions }))
  })
}

test('shared attention model classifies, sorts, groups, and summarizes consistently', () => {
  const agents = [
    { uid: 'ssh:s101:w1:p2', machineId: 's101', machineLabel: 's101', remote: true, status: 'idle', completionSeq: 1, revision: 1 },
    { uid: 'local:w1:p1', machineId: 'local', machineLabel: '本机', remote: false, status: 'running', completionSeq: 1, revision: 2 },
    { uid: 'local:w1:p3', machineId: 'local', machineLabel: '本机', remote: false, status: 'waiting_input', completionSeq: 1, revision: 3 },
    { uid: 'local:w1:p4', machineId: 'local', machineLabel: '本机', remote: false, status: 'idle', completionSeq: 10, revision: 4 },
  ]
  const seen = { 'local:w1:p4': 5 }

  assert.equal(classifyAgent(agents[2], seen), 'needs-you')
  assert.equal(classifyAgent(agents[3], seen), 'unread-done')
  assert.equal(classifyAgent(agents[1], seen), 'running')
  assert.equal(classifyAgent(agents[0], seen), 'idle')

  const sorted = sortAgents(agents, seen)
  assert.deepEqual(sorted.map((a) => a.uid), ['local:w1:p3', 'local:w1:p4', 'local:w1:p1', 'ssh:s101:w1:p2'])

  const sum = summarizeAttention(agents, seen)
  assert.deepEqual(sum, { total: 4, needsYou: 1, unreadDone: 1, running: 1, idle: 1 })

  const groups = groupAgentsForRoster(agents, seen)
  assert.deepEqual(groups.map((g) => g.label), ['需要你', '本机', 'SSH · s101'])
})

test('approval-options parser extracts numbered choices and [y/n] prompts from ANSI screens', () => {
  const ansiScreen = '\x1b[33mDo you want to allow this command?\x1b[0m\n  ❯ 1. Allow once\n    2. Always allow\n    3. Deny\n'
  assert.equal(stripAnsi(ansiScreen).includes('\x1b'), false)
  const parsed = parseApprovalOptions(ansiScreen)
  assert.equal(parsed?.kind, 'numbered')
  assert.equal(parsed?.options.length, 3)
  assert.equal(parsed?.options[0].key, '1')
  assert.equal(parsed?.options[2].danger, true)

  const yn = parseApprovalOptions('Run git push --force? [y/n]\n')
  assert.equal(yn?.kind, 'yn')
  assert.equal(yn?.options.length, 2)

  assert.equal(parseApprovalOptions('1. First item in a markdown list\n2. Second item\n'), null)
})

test('herdr transcripts parser handles Claude, Codex, Pi, and git diff numstat', () => {
  const piRaw = [
    JSON.stringify({ message: { role: 'user', content: [{ type: 'text', text: 'Check tests' }] } }),
    JSON.stringify({ message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'running' }, { type: 'toolCall', name: 'bash', arguments: { command: 'npm test' } }, { type: 'text', text: 'All green!' }] } }),
  ].join('\n')
  const turns = parseTranscriptLines(piRaw, 'pi')
  assert.equal(turns.length, 2)
  assert.equal(turns[1].reasoning, 'running')
  assert.equal(turns[1].tools[0].name, 'bash')
  assert.equal(turns[1].text, 'All green!')

  const diff = parseGitDiffOutput({
    status: ' M client/main.js\n?? new.txt\n',
    numstat: '12\t3\tclient/main.js\n',
    patch: '@@ -1 +1 @@\n-old\n+new\n',
  })
  assert.equal(diff.files.length, 2)
  assert.equal(diff.files[0].added, 12)
  assert.equal(diff.files[0].removed, 3)
  assert.match(diff.patch, /\+new/)
})

test('HerdrManager enforces writePolicy, expectRevision 409, rate limit, and zero lease leaks', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-herdr-'))
  const sockPath = path.join(tmp, 'herdr.sock')
  const state = {
    snapshot: {
      workspaces: [{ id: 'w1', name: 'demo' }],
      agents: [{
        pane_id: 'w1:p1',
        workspace_id: 'w1',
        tab_id: 'w1:t1',
        agent: 'claude',
        display_agent: 'claude · demo',
        agent_status: 'waiting_input',
        cwd: tmp,
        revision: 7,
        completion_seq: 2,
      }],
    },
    screen: '\x1b[32mAllow edit?\x1b[0m\n1. Allow once\n2. Deny\n',
  }
  const { server, actions } = await createMockHerdrSocket(sockPath, state)

  try {
    const cfgStore = createConfigStore(tmp)
    const mgr = new HerdrManager({ configStore: cfgStore, dataDir: tmp, socketPath: sockPath })

    const snap = await mgr.refreshState()
    assert.equal(snap.localOnline, true)
    assert.equal(snap.agents.length, 1)
    assert.equal(snap.agents[0].uid, 'local:w1:p1')

    // Viewport lease acquire -> stream -> release (zero leak!)
    const lease = mgr.acquireViewport({ uid: 'local:w1:p1', tab: 'stream' })
    assert.equal(mgr.getActiveLeaseCount(), 1)
    const frames = []
    const detach = mgr.attachViewportStream(lease.leaseId, (f) => frames.push(f))
    await new Promise((r) => setTimeout(r, 80))
    assert.ok(frames.length >= 1)
    assert.equal(frames[0].approval?.kind, 'numbered')
    detach()
    assert.equal(mgr.getActiveLeaseCount(), 0, 'releasing last stream listener must drop lease to 0')

    // read-only policy rejects writes with 403
    cfgStore.update({ writePolicy: 'read-only' })
    await assert.rejects(() => mgr.act({ uid: 'local:w1:p1', kind: 'prompt', text: 'hi' }), (e) => e.statusCode === 403)

    // dsh-only policy rejects non-UI origin with 403
    cfgStore.update({ writePolicy: 'dsh-only' })
    await assert.rejects(() => mgr.act({ uid: 'local:w1:p1', kind: 'prompt', text: 'hi', origin: 'external-bot' }), (e) => e.statusCode === 403)

    // Stale revision rejects with 409 revision_conflict
    await assert.rejects(() => mgr.act({ uid: 'local:w1:p1', kind: 'prompt', text: 'hi', expectRevision: 6 }), (e) => e.statusCode === 409 && e.code === 'revision_conflict')

    // Valid prompt + ctrl+c keys + text succeed (and agent.prompt omits invalid `wait` field per v22 schema!)
    await mgr.act({ uid: 'local:w1:p1', kind: 'prompt', text: 'continue', expectRevision: 7 })
    assert.equal(actions[0].method, 'agent.prompt')
    assert.equal('wait' in actions[0].params, false, 'Herdr v22 agent.prompt must omit wait when not waiting')

    await mgr.act({ uid: 'local:w1:p1', kind: 'prompt', text: 'second prompt', expectRevision: 7 })
    // 3rd prompt within 1s triggers 429 rate limit
    await assert.rejects(() => mgr.act({ uid: 'local:w1:p1', kind: 'prompt', text: 'third prompt' }), (e) => e.statusCode === 429)

    // Interactive keys & text use dedicated fast bucket
    await mgr.act({ uid: 'local:w1:p1', kind: 'keys', keys: ['ctrl+c'] })
    await mgr.act({ uid: 'local:w1:p1', kind: 'text', text: '你好' })
    assert.ok(actions.some((a) => a.method === 'pane.send_keys' && a.params.keys[0] === 'ctrl+c'))
    assert.ok(actions.some((a) => a.method === 'pane.send_text' && a.params.text === '你好'))

    // Shared per-UID poller: 2 leases on same UID share ONE target poller and drop cleanly to 0
    const l1 = mgr.acquireViewport({ uid: 'local:w1:p1', tab: 'auto' })
    const l2 = mgr.acquireViewport({ uid: 'local:w1:p1', tab: 'auto' })
    assert.equal(mgr.getActiveLeaseCount(), 2)
    assert.equal(mgr.targetPollers.size, 1, 'dual viewports watching same uid must share ONE target poller')
    mgr.releaseViewport(l1.leaseId)
    assert.equal(mgr.targetPollers.size, 1)
    mgr.releaseViewport(l2.leaseId)
    assert.equal(mgr.targetPollers.size, 0)

    // Disabled remote host MUST NEVER fall back to local socket!
    mgr.state.agents.push({
      uid: 'ssh:disabled-host:w1:p1',
      paneId: 'w1:p1',
      machineId: 'disabled-host',
      machineLabel: 'Disabled Box',
      remote: true,
      family: 'claude',
      title: 'Remote Claude',
      status: 'idle',
      cwd: '/remote/work',
      revision: 1,
    })
    const remoteFrame = await mgr.readViewportFrame('ssh:disabled-host:w1:p1')
    assert.equal(remoteFrame.ok, false, 'disabled remote host must return ok=false, never fall back to local w1:p1')
    assert.equal(remoteFrame.screen, '')

    // Destructive close-pane requires explicit confirmed: true
    await assert.rejects(
      () => mgr.manage({ action: 'close-pane', uid: 'local:w1:p1', confirmed: false }),
      (e) => e.statusCode === 400 && e.code === 'confirmation_required',
    )
    await mgr.manage({ action: 'rename', uid: 'local:w1:p1', name: 'my-claude' })
    assert.ok(actions.some((a) => a.method === 'agent.rename' && a.params.name === 'my-claude'))
    await mgr.manage({ action: 'focus', uid: 'local:w1:p1' })
    assert.ok(actions.some((a) => a.method === 'agent.focus'))
    await mgr.manage({ action: 'close-pane', uid: 'local:w1:p1', confirmed: true })
    assert.ok(actions.some((a) => a.method === 'pane.close' && a.params.pane_id === 'w1:p1'))

    mgr.dispose()
  } finally {
    server.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('Herdr integration.list normalizes real v22 target/label/state payloads', async () => {
  const { normalizeIntegrationItem } = await import('../server/herdr/socket.js')
  const agy = normalizeIntegrationItem({
    target: 'antigravity_cli',
    label: 'antigravity-cli',
    command: 'agy',
    available: true,
    state: 'current',
  })
  assert.equal(agy?.id, 'antigravity-cli')
  assert.equal(agy?.status, 'current')
  assert.equal(agy?.available, true)
  const unsupported = normalizeIntegrationItem({ target: 'grok', label: 'grok', state: 'not_installed' })
  assert.equal(unsupported, null)
})

test('ZERO-WRITE INVARIANT: server/herdr/* never imports acp bridge or DSH session stores', () => {
  const dir = path.join(ROOT, 'server/herdr')
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'))
  assert.ok(files.length >= 4)
  for (const f of files) {
    const code = fs.readFileSync(path.join(dir, f), 'utf8')
    assert.ok(!/acp\/bridge/.test(code), `server/herdr/${f} must never import acp/bridge`)
    assert.ok(!/dsh-session|workspaceRegistry|ctx\.sessions|ctx\.agents/.test(code), `server/herdr/${f} must never touch DSH sessions/workspaces`)
  }
})
