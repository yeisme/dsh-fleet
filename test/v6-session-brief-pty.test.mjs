import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import fs, { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import {
  SessionBriefEngine,
  cleanPromptTitle,
  extractSessionTitle,
  extractTaskBrief,
  isGenericTitle,
} from '../lib/fleet/session-brief.js'
import {
  PTY_MODES,
  PtyBridge,
  buildPtyCommandSpec,
  validatePtyRequest,
} from '../lib/fleet/pty-bridge.js'
import {
  MachineRegistry,
  diagnoseMachine,
  listSshConfigHosts,
  parseSshConfig,
} from '../lib/herdr/machines.js'
import {
  MACHINES_PATHS,
  createMachineEndpoints,
  installMachineRoutes,
} from '../lib/fleet/machines-http.js'

function makeTempDir(prefix = 'v6-core-') {
  return mkdtempSync(path.join(os.tmpdir(), prefix))
}

function makeMockProcessChild() {
  const child = new EventEmitter()
  child.pid = 4242
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdin = {
    chunks: [],
    destroyed: false,
    writable: true,
    write(chunk) {
      this.chunks.push(String(chunk))
      return true
    },
    end() {
      this.writable = false
    },
  }
  child.killed = false
  child.killSignals = []
  child.kill = (sig = 'SIGTERM') => {
    child.killed = true
    child.killSignals.push(sig)
    queueMicrotask(() => child.emit('close', null, sig))
    return true
  }
  return child
}

function makeFakeSubprocessTerminal() {
  const output = new PassThrough()
  const writes = []
  const resizes = []
  let resolveDone
  const done = new Promise((resolve) => { resolveDone = resolve })
  let terminated = false

  const handle = {
    pid: 9001,
    output,
    done,
    writes,
    resizes,
    get terminated() { return terminated },
    async write(data) {
      writes.push(data)
    },
    async resize(cols, rows) {
      resizes.push({ cols, rows })
    },
    async terminate() {
      if (terminated) return
      terminated = true
      output.end()
      resolveDone({ exitCode: 0, signal: 'SIGTERM' })
    },
    emitOutput(chunk) {
      output.write(chunk)
    },
    finish(exitCode = 0, signal = null) {
      terminated = true
      output.end()
      resolveDone({ exitCode, signal })
    },
  }
  return handle
}

/* ========================================================================== 1. SessionBriefEngine */

describe('SessionBriefEngine: title priority, taskBrief, recentActions, caching & gitMeta', () => {
  const dirs = []
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop(), { recursive: true, force: true })
  })

  it('isGenericTitle filters generic shell/agent titles and keeps real titles', () => {
    for (const generic of [
      '',
      '   ',
      'agy',
      'AGY',
      'claude',
      'Claude-Code',
      'codex',
      'pi',
      'zsh',
      '-zsh',
      'bash',
      'π - workspace',
      'π - demo',
      'dev@air:/tmp/demo/repo',
      'ops@host.example',
      '✳ claude',
      '⠋ agy',
      '/tmp/demo/repo',
      '~/workspace/demo',
      '---',
    ]) {
      assert.equal(isGenericTitle(generic), true, `expected generic: ${generic}`)
    }

    for (const real of [
      'Claude-opus-polish.md tasks',
      '流水线探针',
      'Refactor SSE stream reconnect',
      'dsh-fleet V6 core',
    ]) {
      assert.equal(isGenericTitle(real), false, `expected non-generic: ${real}`)
    }
  })

  it('cleanPromptTitle strips slash commands, URLs, excess whitespace and clips to 44 code points', () => {
    assert.equal(
      cleanPromptTitle('/plan /swarm Fix SSE reconnect https://example.com/issue/42   immediately'),
      'Fix SSE reconnect immediately',
    )
    assert.equal(
      cleanPromptTitle('/goal   实现真交互终端与连接诊断中心   https://example.com/docs/v6'),
      '实现真交互终端与连接诊断中心',
    )
    const longCjk = '这是一个非常长的任务标题用于测试四十四码点精确截断并且不会破坏代理对𠀀字符长度边界情况验证以及超长文本截断逻辑'
    const clipped = cleanPromptTitle(longCjk)
    assert.equal([...clipped].length, 44)
    assert.ok(clipped.endsWith('…'))
    assert.ok(!clipped.includes('\uFFFD'))

    // System/injected messages yield empty string
    assert.equal(cleanPromptTitle('<SYSTEM_MESSAGE>internal ping</SYSTEM_MESSAGE>'), '')
    assert.equal(cleanPromptTitle('<system-reminder>hook note</system-reminder>'), '')
  })

  it('extractSessionTitle follows strict 1 -> 2 -> 3 -> 4 priority without inventing text', () => {
    // 1) Explicit Herdr pane.label wins over everything
    assert.equal(
      extractSessionTitle({
        pane: { label: '流水线探针', title: 'Claude-opus-polish.md tasks', cwd: '/tmp/demo/dsh-fleet', agent: { kind: 'agy' } },
        transcriptTitle: 'Transcript Title',
        firstUserPrompt: 'User prompt',
      }),
      '流水线探针',
    )

    // 2) Non-generic terminal title wins when label is absent or generic
    assert.equal(
      extractSessionTitle({
        pane: { label: 'agy', title: 'Claude-opus-polish.md tasks', cwd: '/tmp/demo/dsh-fleet', agent: { kind: 'claude' } },
        firstUserPrompt: 'User prompt',
      }),
      'Claude-opus-polish.md tasks',
    )

    // 3a) Transcript session title wins when label & terminal title are generic
    assert.equal(
      extractSessionTitle({
        pane: { label: '', title: 'π - demo', cwd: '/tmp/demo/dsh-fleet', agent: { kind: 'pi' } },
        transcriptTitle: 'V6 Guardrails Audit',
        firstUserPrompt: '/plan build guardrails',
      }),
      'V6 Guardrails Audit',
    )

    // 3b) First real user prompt when no transcript title
    assert.equal(
      extractSessionTitle({
        pane: { title: 'dev@air:/tmp/demo/dsh-fleet', cwd: '/tmp/demo/dsh-fleet', agent: { kind: 'codex' } },
        firstUserPrompt: '/swarm Add SSH config import https://example.com/spec',
      }),
      'Add SSH config import',
    )

    // 4) Meaningful repo basename + agent kind fallback
    assert.equal(
      extractSessionTitle({
        pane: { title: 'agy', cwd: '/tmp/demo/dsh-fleet', agent: { kind: 'agy' } },
      }),
      'dsh-fleet · agy',
    )

    // Nothing real -> empty string (ZERO invented text)
    assert.equal(extractSessionTitle({ pane: { title: 'zsh', cwd: '/tmp' } }), '')
  })

  it('extractTaskBrief stays <= 140 code points, combines goal + phase, falls back to screen, and never invents text', () => {
    const combined = extractTaskBrief({
      latestUserPrompt: '/plan Implement interactive PTY bridge with SSH support',
      currentTool: 'Edit lib/fleet/pty-bridge.js',
    })
    assert.match(combined, /Implement interactive PTY bridge with SSH support/)
    assert.match(combined, /Edit lib\/fleet\/pty-bridge\.js/)
    assert.ok([...combined].length <= 140)

    const longGoal = 'A'.repeat(180)
    const clipped = extractTaskBrief({
      latestUserPrompt: longGoal,
      currentTool: 'Bash node --test test/v6.test.mjs',
    })
    assert.ok([...clipped].length <= 140)

    // Blocked screen fallback
    const blocked = extractTaskBrief({
      status: 'blocked',
      screenText: '\u001b[33m│ Do you want to apply patch to machines.js? [y/N] │\u001b[0m\n1. Yes\n2. No\nesc to cancel',
    })
    assert.equal(blocked, 'Do you want to apply patch to machines.js? [y/N]')

    // Nothing real -> empty string
    assert.equal(extractTaskBrief({ screenText: '──────────\n$ \nesc to cancel' }), '')
  })

  it('parses Claude/Codex/Pi/Agy transcripts, enforces symlink confinement, caches O(1), and caches gitMeta with 15s TTL', async () => {
    const home = makeTempDir('v6-home-')
    const cwd = makeTempDir('v6-repo-')
    dirs.push(home, cwd)

    // Create confined Claude transcript
    const claudeDir = path.join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
    mkdirSync(claudeDir, { recursive: true })
    const claudeFile = path.join(claudeDir, '11111111-1111-1111-1111-111111111111.jsonl')
    const claudeLines = [
      JSON.stringify({ type: 'custom-title', customTitle: 'Auth Refactor Sprint' }),
      JSON.stringify({
        type: 'user',
        timestamp: '2026-11-27T10:00:00.000Z',
        message: { role: 'user', content: '/plan Refactor OAuth token validation https://example.com/pr/9' },
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-11-27T10:00:05.000Z',
        message: {
          id: 'msg-1',
          content: [
            { type: 'thinking', thinking: 'Check existing token parser edge cases' },
            { type: 'tool_use', id: 'c1', name: 'Read', input: { file_path: 'lib/auth.js' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-11-27T10:00:12.000Z',
        message: {
          id: 'msg-2',
          content: [
            { type: 'tool_use', id: 'c2', name: 'Edit', input: { file_path: 'lib/auth.js' } },
            { type: 'tool_use', id: 'c3', name: 'Bash', input: { command: 'node --test test/auth.test.mjs' } },
          ],
        },
      }),
    ]
    writeFileSync(claudeFile, `${claudeLines.join('\n')}\n`, 'utf8')

    // Count fs.openSync calls to prove O(1) cache hits
    let openCount = 0
    const trackedFs = {
      ...fs,
      openSync(...args) {
        openCount += 1
        return fs.openSync(...args)
      },
    }

    let nowMs = 1_700_000_000_000
    let gitCalls = 0
    const gitRunner = async (targetCwd, opts) => {
      gitCalls += 1
      assert.equal(targetCwd, path.resolve(cwd))
      assert.equal(opts.timeoutMs, 2000)
      return { branch: 'feat/auth', worktree: 'v6-repo', dirtyCount: 3 }
    }

    const engine = new SessionBriefEngine({
      fs: trackedFs,
      home,
      gitRunner,
      gitTtlMs: 15_000,
      now: () => nowMs,
    })

    // Non-blocking getCachedBrief before refresh returns null
    assert.equal(engine.getCachedBrief('w1:p1'), null)

    const pane = {
      id: 'w1:p1',
      title: 'claude',
      cwd,
      revision: 4,
      status: 'working',
      agent: { kind: 'claude' },
      agentSession: { value: claudeFile },
    }

    const b1 = await engine.refreshPane(pane)
    assert.equal(b1.sessionTitle, 'Auth Refactor Sprint')
    assert.match(b1.taskBrief, /Refactor OAuth token validation/)
    assert.match(b1.taskBrief, /Bash node --test test\/auth\.test\.mjs/)
    assert.equal(b1.recentActions.length, 3)
    assert.deepEqual(b1.recentActions.map((a) => a.kind), ['run', 'edit', 'read'])
    assert.deepEqual(b1.gitMeta, { branch: 'feat/auth', worktree: 'v6-repo', dirtyCount: 3 })
    assert.equal(b1.branch, 'feat/auth')
    assert.equal(b1.worktree, 'v6-repo')
    assert.equal(b1.dirtyCount, 3)
    assert.equal(openCount, 1)
    assert.equal(gitCalls, 1)

    // Synchronous O(1) cached read
    const cached = engine.getCachedBrief('w1:p1')
    assert.equal(cached.sessionTitle, 'Auth Refactor Sprint')

    // Second refresh with identical metadata is a pure O(1) cache hit (no fs.openSync, no gitRunner)
    nowMs += 5000
    const b2 = await engine.refreshPane(pane)
    assert.equal(b2.sessionTitle, 'Auth Refactor Sprint')
    assert.equal(openCount, 1)
    assert.equal(gitCalls, 1)

    // Concurrent gitMeta calls for same cwd deduplicate
    nowMs += 20_000 // expire 15s git TTL
    const [g1, g2] = await Promise.all([engine.getGitMeta(cwd), engine.getGitMeta(cwd)])
    assert.equal(gitCalls, 2)
    assert.equal(g1.branch, 'feat/auth')
    assert.equal(g2.dirtyCount, 3)

    // Appending a new transcript line invalidates cache and refreshes
    writeFileSync(
      claudeFile,
      `${claudeLines.join('\n')}\n${JSON.stringify({
        type: 'assistant',
        timestamp: '2026-11-27T10:00:25.000Z',
        message: { id: 'msg-3', content: [{ type: 'tool_use', id: 'c4', name: 'ask_user', input: { prompt: 'Deploy?' } }] },
      })}\n`,
      'utf8',
    )
    const b3 = await engine.refreshPane(pane)
    assert.equal(openCount, 2)
    assert.equal(b3.recentActions[0].kind, 'approval')

    // Symlink escaping transcript root is rejected silently
    const outsideFile = path.join(cwd, 'secret.jsonl')
    writeFileSync(outsideFile, `${JSON.stringify({ type: 'user', message: { content: 'TOP SECRET' } })}\n`, 'utf8')
    const evilLink = path.join(claudeDir, 'evil.jsonl')
    symlinkSync(outsideFile, evilLink)
    const evilBrief = await engine.refreshPane({
      id: 'w1:evil',
      title: 'claude',
      cwd,
      revision: 1,
      agent: { kind: 'claude' },
      agentSession: { value: evilLink },
    })
    assert.ok(!evilBrief.sessionTitle.includes('TOP SECRET'))
    assert.ok(!evilBrief.taskBrief.includes('TOP SECRET'))

    // Agy transcript support
    const agyDir = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'conv-1', '.system_generated', 'logs')
    mkdirSync(agyDir, { recursive: true })
    const agyFile = path.join(agyDir, 'transcript.jsonl')
    writeFileSync(
      agyFile,
      [
        JSON.stringify({ type: 'USER_INPUT', created_at: 1700000000000, content: '<SYSTEM_MESSAGE>ignore</SYSTEM_MESSAGE>' }),
        JSON.stringify({ type: 'USER_INPUT', created_at: 1700000001000, content: '/swarm Build V6 session brief engine' }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: 1700000002000,
          thinking: 'Inspect pane metrics module',
          tool_calls: [{ id: 't1', name: 'edit_file', args: { file_path: 'lib/fleet/session-brief.js' } }],
        }),
      ].join('\n') + '\n',
      'utf8',
    )
    const agyBrief = await engine.refreshPane({
      id: 'w1:agy',
      title: 'agy',
      cwd,
      revision: 2,
      agent: { kind: 'agy' },
      agentSession: { value: agyFile },
    })
    assert.equal(agyBrief.sessionTitle, 'Build V6 session brief engine')
    assert.equal(agyBrief.recentActions[0].kind, 'edit')
    assert.equal(agyBrief.recentActions[1].kind, 'think')

    // Codex & Pi transcript support + screenRevision change without re-reading unchanged transcript
    const codexDir = path.join(home, '.codex', 'sessions', '2026', '11', '27')
    mkdirSync(codexDir, { recursive: true })
    const codexFile = path.join(codexDir, 'rollout-2026-11-27T10-00-00-abcd.jsonl')
    writeFileSync(
      codexFile,
      [
        JSON.stringify({ type: 'session_meta', payload: { id: 'codex-1', cwd } }),
        JSON.stringify({ type: 'response_item', timestamp: '2026-11-27T10:00:01.000Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '/goal Add diagnostics route' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2026-11-27T10:00:03.000Z', payload: { type: 'local_shell_call', call_id: 's1', action: { command: ['npm', 'test'] } } }),
      ].join('\n') + '\n',
      'utf8',
    )
    const openBeforeCodex = openCount
    const codexBrief1 = await engine.refreshPane({
      id: 'w1:codex',
      title: 'codex',
      cwd,
      revision: 1,
      status: 'working',
      agent: { kind: 'codex' },
      agentSession: { value: codexFile },
    })
    assert.equal(codexBrief1.sessionTitle, 'Add diagnostics route')
    assert.equal(codexBrief1.recentActions[0].kind, 'run')
    assert.equal(openCount, openBeforeCodex + 1)

    // Screen revision changes on blocked state -> reuses parsed transcript without re-opening file!
    const codexBrief2 = await engine.refreshPane(
      { id: 'w1:codex', title: 'codex', cwd, revision: 2, status: 'blocked', agent: { kind: 'codex' }, agentSession: { value: codexFile } },
      { screenRevision: 2, screenText: 'Approve command execution? [y/N]' },
    )
    assert.equal(openCount, openBeforeCodex + 1)
    assert.equal(codexBrief2.recentActions[0].kind, 'approval')
    assert.match(codexBrief2.taskBrief, /Approve command execution/)

    const piDir = path.join(home, '.pi', 'agent', 'sessions', `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`)
    mkdirSync(piDir, { recursive: true })
    const piFile = path.join(piDir, '2026-11-27_pi-1.jsonl')
    writeFileSync(
      piFile,
      [
        JSON.stringify({ type: 'session_info', name: 'Pi Pipeline Probe' }),
        JSON.stringify({ type: 'message', timestamp: '2026-11-27T10:01:00.000Z', message: { role: 'user', content: 'Inspect build config' } }),
        JSON.stringify({ type: 'message', timestamp: '2026-11-27T10:01:02.000Z', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'p1', name: 'read_file', arguments: { path: 'package.json' } }] } }),
      ].join('\n') + '\n',
      'utf8',
    )
    const piBrief = await engine.refreshPane({
      id: 'w1:pi',
      title: 'π - demo',
      cwd,
      revision: 1,
      status: 'working',
      agent: { kind: 'pi' },
      agentSession: { value: piFile },
    })
    assert.equal(piBrief.sessionTitle, 'Pi Pipeline Probe')
    assert.equal(piBrief.recentActions[0].kind, 'read')
  })

  it('default gitMeta probe runs with shell:false and 2s timeout, never throwing on error', async () => {
    const calls = []
    const mockSpawn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts })
      const child = makeMockProcessChild()
      queueMicrotask(() => {
        if (args.includes('rev-parse')) {
          child.stdout.emit('data', '/tmp/demo/wt-v6\n.git/worktrees/wt-v6\n/tmp/demo/repo/.git\n')
          child.emit('close', 0)
        } else {
          child.stdout.emit('data', '## feat/v6...origin/feat/v6\n M lib/a.js\n?? lib/b.js\n')
          child.emit('close', 0)
        }
      })
      return child
    }

    const engine = new SessionBriefEngine({ spawn: mockSpawn })
    const meta = await engine.getGitMeta('/tmp/demo/wt-v6')
    assert.deepEqual(meta, { branch: 'feat/v6', worktree: 'wt-v6', dirtyCount: 2 })
    assert.equal(calls.length, 2)
    assert.ok(calls.every((c) => c.cmd === 'git' && c.opts.shell === false))

    // Non-throwing on spawn error
    const errEngine = new SessionBriefEngine({
      spawn: () => { throw new Error('git missing') },
    })
    const empty = await errEngine.getGitMeta('/tmp/demo/not-git')
    assert.deepEqual(empty, { branch: null, worktree: null, dirtyCount: 0 })
  })
})

/* ========================================================================== 2. PtyBridge */

describe('PtyBridge: security, DSH subprocess backend, python3 fallback, ring buffer & idle GC', () => {
  const bridges = []
  afterEach(async () => {
    while (bridges.length > 0) await bridges.pop().closeAll()
  })

  it('validates requests and builds exact shell:false specs for all 4 PTY_MODES', () => {
    assert.deepEqual(PTY_MODES, ['shell', 'herdr-attach', 'ssh-shell', 'ssh-herdr'])

    assert.equal(validatePtyRequest({ mode: 'bad-mode' }).ok, false)
    assert.equal(validatePtyRequest({ mode: 'ssh-shell', machine: '-injected' }).ok, false)
    assert.equal(validatePtyRequest({ mode: 'ssh-shell', machine: 'local' }).ok, false)
    assert.equal(validatePtyRequest({ mode: 'shell', cwd: 'relative/path' }).ok, false)
    assert.equal(validatePtyRequest({ mode: 'shell', cwd: '/tmp/bad\nline' }).ok, false)

    const shellSpec = buildPtyCommandSpec({
      mode: 'shell',
      cwd: '/tmp/demo/repo',
      shell: '/bin/zsh',
      cols: 120,
      rows: 36,
    })
    assert.deepEqual(shellSpec.argv, ['/bin/zsh', '-l'])
    assert.equal(shellSpec.cwd, '/tmp/demo/repo')
    assert.equal(shellSpec.cols, 120)
    assert.equal(shellSpec.rows, 36)
    assert.equal(shellSpec.terminalType, 'xterm-256color')

    const herdrSpec = buildPtyCommandSpec({
      mode: 'herdr-attach',
      herdrBin: '/tmp/demo/bin/herdr',
      session: 'work',
    })
    assert.deepEqual(herdrSpec.argv, ['/tmp/demo/bin/herdr', 'session', 'attach', 'work'])

    const herdrPaneSpec = buildPtyCommandSpec({
      mode: 'herdr-attach',
      herdrBin: '/tmp/demo/bin/herdr',
      paneId: 'w2:p1',
    })
    assert.deepEqual(herdrPaneSpec.argv, ['/tmp/demo/bin/herdr', 'agent', 'attach', 'w2:p1', '--takeover'])

    const sshShellSpec = buildPtyCommandSpec({
      mode: 'ssh-shell',
      machine: 'air',
      target: 'dev@air.example',
    })
    assert.deepEqual(sshShellSpec.argv, [
      'ssh',
      '-tt',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ControlMaster=no',
      '-o', 'ControlPath=none',
      '--',
      'dev@air.example',
    ])

    // SSH shell with cwd quotes safely against injection and never places `--` as remote cmd 0
    const sshCwdSpec = buildPtyCommandSpec({
      mode: 'ssh-shell',
      machine: 'air',
      target: 'dev@air.example',
      cwd: "/tmp/demo/it's;rm -rf /",
    })
    const targetIdx = sshCwdSpec.argv.indexOf('dev@air.example')
    assert.ok(targetIdx > 0 && sshCwdSpec.argv[targetIdx - 1] === '--')
    assert.equal(sshCwdSpec.argv[targetIdx + 1], 'exec')
    assert.ok(sshCwdSpec.argv.some((part) => part.includes("'\\''")))

    const sshHerdrSpec = buildPtyCommandSpec({
      mode: 'ssh-herdr',
      machine: 'air',
      target: 'dev@air.example',
      session: 'gpu',
    })
    const herdrTargetIdx = sshHerdrSpec.argv.indexOf('dev@air.example')
    assert.ok(herdrTargetIdx > 0 && sshHerdrSpec.argv[herdrTargetIdx - 1] === '--')
    assert.equal(sshHerdrSpec.argv[herdrTargetIdx + 1], 'exec')
    assert.ok(sshHerdrSpec.argv.includes("'session'") && sshHerdrSpec.argv.includes("'attach'") && sshHerdrSpec.argv.includes("'gpu'"))

    const sshHerdrPaneSpec = buildPtyCommandSpec({
      mode: 'ssh-herdr',
      machine: 'air',
      target: 'dev@air.example',
      paneId: 'm:air:w5:p2',
    })
    assert.ok(sshHerdrPaneSpec.argv.includes("'agent'") && sshHerdrPaneSpec.argv.includes("'w5:p2'") && sshHerdrPaneSpec.argv.includes("'--takeover'"))

    // Rejects SSH target flag injection
    assert.throws(() => buildPtyCommandSpec({ mode: 'ssh-shell', machine: 'air', target: '-oProxyCommand=evil' }))
  })

  it('enforces policy read-only and per-machine readOnly locks strictly before spawning', async () => {
    let spawnCount = 0
    const machines = new Map([
      ['air', { label: 'air', target: 'dev@air.example', readOnly: true }],
      ['s101', { label: 's101', target: 'dev@s101.example', readOnly: false }],
    ])

    const bridge = new PtyBridge({
      resolveMachine: (label) => machines.get(label) ?? null,
      spawnPty: () => {
        spawnCount += 1
        return makeFakeSubprocessTerminal()
      },
    })
    bridges.push(bridge)

    // Missing policy fails closed
    const noPolicy = await bridge.open({ mode: 'shell', cwd: '/tmp' })
    assert.deepEqual({ ok: noPolicy.ok, error: noPolicy.error }, { ok: false, error: 'policy-read-only' })

    // Explicit read-only policy refused
    const roPolicy = await bridge.open({ mode: 'shell', cwd: '/tmp', policy: { write: 'read-only' } })
    assert.deepEqual({ ok: roPolicy.ok, error: roPolicy.error }, { ok: false, error: 'policy-read-only' })

    // Machine readOnly refused for both ssh-shell and ssh-herdr
    const roSsh = await bridge.open({ mode: 'ssh-shell', machine: 'air', policy: { write: 'all' } })
    assert.deepEqual({ ok: roSsh.ok, error: roSsh.error }, { ok: false, error: 'machine-read-only' })

    const roHerdr = await bridge.open({ mode: 'ssh-herdr', machine: 'air', policy: { write: 'all' } })
    assert.deepEqual({ ok: roHerdr.ok, error: roHerdr.error }, { ok: false, error: 'machine-read-only' })

    // Unknown machine refused
    const unknown = await bridge.open({ mode: 'ssh-shell', machine: 'missing', policy: { write: 'all' } })
    assert.deepEqual({ ok: unknown.ok, error: unknown.error }, { ok: false, error: 'unknown-machine' })

    assert.equal(spawnCount, 0)

    // Writable machine succeeds
    const okRes = await bridge.open({ mode: 'ssh-shell', machine: 's101', policy: { write: 'all' } })
    assert.equal(okRes.ok, true)
    assert.equal(spawnCount, 1)
  })

  it('prefers DSH subprocess.spawnTerminal, streams snapshot + live output + exit, bounds ring buffer, and GCs idle sessions', async () => {
    const specs = []
    const handles = []
    let nowMs = 1_700_000_000_000

    const bridge = new PtyBridge({
      subprocess: {
        async spawnTerminal(spec) {
          specs.push(spec)
          const h = makeFakeSubprocessTerminal()
          handles.push(h)
          return h
        },
      },
      policy: { write: 'all' },
      maxScrollbackBytes: 1024,
      idleTtlMs: 30 * 60 * 1000,
      now: () => nowMs,
    })
    bridges.push(bridge)

    const opened = await bridge.open({ mode: 'shell', paneId: 'w1:p1', cwd: '/tmp/demo/repo', cols: 110, rows: 32 })
    assert.equal(opened.ok, true)
    assert.equal(opened.backend, 'dsh-subprocess')
    assert.equal(specs.length, 1)
    assert.equal(specs[0].cols, 110)
    assert.equal(specs[0].rows, 32)
    assert.equal(specs[0].terminalType, 'xterm-256color')
    assert.equal(specs[0].graceMs, 3000)

    // Emit > 1024 bytes of multi-byte UTF-8 before first subscriber attaches
    handles[0].emitOutput('头'.repeat(500)) // 1500 bytes > 1024 ring cap
    handles[0].emitOutput('TAIL-MARKER')

    const events1 = []
    const unsub1 = bridge.subscribe(opened.sessionId, (ev) => events1.push(ev))
    assert.equal(events1.length, 1)
    assert.equal(events1[0].type, 'snapshot')
    assert.ok(Buffer.byteLength(events1[0].data, 'utf8') <= 1024)
    assert.ok(events1[0].data.endsWith('TAIL-MARKER'))
    assert.ok(!events1[0].data.includes('\uFFFD'), 'UTF-8 trim must not corrupt multi-byte lead character')

    // Write & resize
    assert.equal((await bridge.write(opened.sessionId, 'ls -la\r')).ok, true)
    assert.deepEqual(handles[0].writes, ['ls -la\r'])

    const resized = await bridge.resize(opened.sessionId, 132, 44)
    assert.deepEqual(resized, { ok: true, sessionId: opened.sessionId, cols: 132, rows: 44 })
    assert.deepEqual(handles[0].resizes, [{ cols: 132, rows: 44 }])

    // Live output reaches subscriber
    handles[0].emitOutput('\r\nfile.js\r\n')
    assert.equal(events1.at(-1).type, 'output')
    assert.equal(events1.at(-1).data, '\r\nfile.js\r\n')

    // Active subscriber prevents idle GC even past 30m
    nowMs += 40 * 60 * 1000
    assert.deepEqual(await bridge.sweepIdle(), [])
    assert.equal(bridge.list().length, 1)

    // Unsubscribe -> idle GC reclaims after 30m
    unsub1()
    nowMs += 29 * 60 * 1000
    assert.deepEqual(await bridge.sweepIdle(), [])
    nowMs += 2 * 60 * 1000
    assert.deepEqual(await bridge.sweepIdle(), [opened.sessionId])
    assert.equal(handles[0].terminated, true)
    assert.equal(bridge.list().length, 0)
  })

  it('fallback python3 PTY backend spawns with shell:false, scrubs secrets, and frames input/resize as JSON', async () => {
    const spawns = []
    const mockChild = makeMockProcessChild()

    const bridge = new PtyBridge({
      spawn: (cmd, args, opts) => {
        spawns.push({ cmd, args, opts })
        return mockChild
      },
      env: {
        PATH: '/usr/bin:/bin',
        SHELL: '/bin/sh',
        DEEPSEEK_API_KEY: 'super-secret-value',
        DSH_SESSION_TOKEN: 'internal-token',
      },
      policy: { write: 'all' },
    })
    bridges.push(bridge)

    const opened = await bridge.open({ mode: 'shell', cwd: '/tmp', cols: 88, rows: 24 })
    assert.equal(opened.ok, true)
    assert.equal(opened.backend, 'python-pty')
    assert.equal(spawns.length, 1)
    assert.equal(spawns[0].cmd, 'python3')
    assert.equal(spawns[0].args[0], '-u')
    assert.equal(spawns[0].args[1], '-c')
    assert.equal(spawns[0].args[3], '88')
    assert.equal(spawns[0].args[4], '24')
    assert.equal(spawns[0].args[5], '/bin/sh')
    assert.equal(spawns[0].opts.shell, false)
    assert.equal(spawns[0].opts.env.DEEPSEEK_API_KEY, undefined)
    assert.equal(spawns[0].opts.env.DSH_SESSION_TOKEN, undefined)
    assert.equal(spawns[0].opts.env.TERM, 'xterm-256color')

    await bridge.write(opened.sessionId, 'echo hi\r')
    await bridge.resize(opened.sessionId, 120, 40)

    const frame1 = JSON.parse(mockChild.stdin.chunks[0])
    assert.equal(frame1.t, 'i')
    assert.equal(Buffer.from(frame1.d, 'base64').toString('utf8'), 'echo hi\r')

    const frame2 = JSON.parse(mockChild.stdin.chunks[1])
    assert.deepEqual(frame2, { t: 'r', c: 120, r: 40 })

    const events = []
    bridge.subscribe(opened.sessionId, (ev) => events.push(ev))
    mockChild.stdout.emit('data', Buffer.from('hi\r\n'))
    assert.equal(events.at(-1).type, 'output')
    assert.equal(events.at(-1).data, 'hi\r\n')

    await bridge.close(opened.sessionId)
    assert.equal(mockChild.killed, true)
  })

  it('real POSIX python3 PTY smoke test: spawns shell, exchanges I/O, resizes, and exits cleanly', async () => {
    if (process.platform === 'win32') return
    const bridge = new PtyBridge({
      env: { ...process.env, SHELL: '/bin/sh' },
      policy: { write: 'all' },
    })
    bridges.push(bridge)

    const opened = await bridge.open({ mode: 'shell', cwd: os.tmpdir(), cols: 80, rows: 24 })
    assert.equal(opened.ok, true)
    assert.equal(opened.backend, 'python-pty')

    let output = ''
    let exited = false
    const waitExit = new Promise((resolve) => {
      bridge.subscribe(opened.sessionId, (ev) => {
        if (ev.type === 'snapshot' || ev.type === 'output') output += ev.data
        if (ev.type === 'exit') {
          exited = true
          resolve(ev)
        }
      })
    })

    await bridge.resize(opened.sessionId, 100, 30)
    await bridge.write(opened.sessionId, 'printf "PTY_V6_OK\\n"; exit 0\n')

    const exitEvent = await Promise.race([
      waitExit,
      new Promise((_, reject) => setTimeout(() => reject(new Error('python3 PTY smoke timed out')), 4000)),
    ])
    assert.equal(exited, true)
    assert.equal(exitEvent.exitCode, 0)
    assert.match(output, /PTY_V6_OK/)
  })
})

/* ========================================================================== 3. SSH Config, Diagnostics & Latency History */

describe('machines.js & machines-http.js: SSH config import, 4-step diagnostics & latencyHistory', () => {
  const dirs = []
  const cleanups = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()()
    while (dirs.length > 0) rmSync(dirs.pop(), { recursive: true, force: true })
  })

  it('parseSshConfig & listSshConfigHosts handle Host/HostName/User/Port, Match, comments, and skip wildcards/negations', () => {
    const sample = `
# Global defaults
Host *
  ServerAliveInterval 30
  User default-user

Host air air-backup !air-bad *.internal prod-?
  HostName air.example.com
  User dev
  Port 2222

Match host *.corp
  User corp-user

Host s101
  HostName=192.0.2.10
  User=ops
  Port=2200 # inline comment

Host local
  HostName 127.0.0.1
`
    const parsed = parseSshConfig(sample)
    assert.deepEqual(parsed, [
      { label: 'air', target: 'air', hostName: 'air.example.com', user: 'dev', port: 2222, alreadyManaged: false },
      { label: 'air-backup', target: 'air-backup', hostName: 'air.example.com', user: 'dev', port: 2222, alreadyManaged: false },
      { label: 's101', target: 's101', hostName: '192.0.2.10', user: 'ops', port: 2200, alreadyManaged: false },
    ])

    const dir = makeTempDir('v6-ssh-')
    dirs.push(dir)
    const sshConfigPath = path.join(dir, 'config')
    writeFileSync(sshConfigPath, sample, 'utf8')

    const hosts = listSshConfigHosts({ sshConfigPath, managedLabels: ['air'] })
    assert.equal(hosts.find((h) => h.label === 'air').alreadyManaged, true)
    assert.equal(hosts.find((h) => h.label === 's101').alreadyManaged, false)

    // Missing file returns empty list cleanly
    assert.deepEqual(listSshConfigHosts({ sshConfigPath: path.join(dir, 'nope') }), [])
  })

  it('diagnoseMachine runs 4-step diagnostics cleanly for pass, unreachable, auth fail, missing herdr, and bad snapshot', async () => {
    const calls = []
    let clock = 1000
    const tick = () => { clock += 15; return clock }

    // 1. All 4 steps pass
    const okRunner = async (cmd, args, opts) => {
      calls.push({ cmd, args, opts })
      if (args.includes('dsh-ok')) return { ok: true, code: 0, stdout: 'dsh-ok\n', stderr: '' }
      if (args.includes('status')) return { ok: true, code: 0, stdout: JSON.stringify({ version: '0.9.1', socket_path: '/tmp/herdr.sock' }), stderr: '' }
      if (args.includes('snapshot')) return { ok: true, code: 0, stdout: JSON.stringify({ result: { snapshot: { panes: [{ pane_id: 'w1:p1' }, { pane_id: 'w1:p2' }] } } }), stderr: '' }
      return { ok: false, code: 1, stdout: '', stderr: 'unexpected' }
    }
    const okDiag = await diagnoseMachine('air', { target: 'dev@air.example', runner: okRunner, now: tick })
    assert.equal(okDiag.ok, true)
    assert.equal(okDiag.label, 'air')
    assert.equal(okDiag.target, 'dev@air.example')
    assert.deepEqual(okDiag.steps.map((s) => [s.id, s.status]), [
      ['ssh-reach', 'pass'],
      ['ssh-auth', 'pass'],
      ['herdr-probe', 'pass'],
      ['snapshot-read', 'pass'],
    ])
    assert.match(okDiag.steps[2].detail, /0\.9\.1/)
    assert.match(okDiag.steps[3].detail, /2 panes/)
    assert.ok(calls.every((c) => c.opts.shell === false))

    // 2. Auth failure -> reach passes, auth fails with hint, steps 3-4 skipped
    const authFail = await diagnoseMachine('air', {
      target: 'dev@air.example',
      runner: async () => ({ ok: false, code: 255, stdout: '', stderr: 'Permission denied (publickey).\n' }),
    })
    assert.equal(authFail.ok, false)
    assert.deepEqual(authFail.steps.map((s) => [s.id, s.status]), [
      ['ssh-reach', 'pass'],
      ['ssh-auth', 'fail'],
      ['herdr-probe', 'skip'],
      ['snapshot-read', 'skip'],
    ])
    assert.ok(typeof authFail.steps[1].hint === 'string' && authFail.steps[1].hint.length > 0)

    // 3. Unreachable host -> reach fails with hint, steps 2-4 skipped
    const reachFail = await diagnoseMachine('air', {
      target: 'dev@air.example',
      runner: async () => ({ ok: false, code: 255, stdout: '', stderr: 'ssh: connect to host air.example port 22: Operation timed out\n', timedOut: true }),
    })
    assert.equal(reachFail.ok, false)
    assert.deepEqual(reachFail.steps.map((s) => [s.id, s.status]), [
      ['ssh-reach', 'fail'],
      ['ssh-auth', 'skip'],
      ['herdr-probe', 'skip'],
      ['snapshot-read', 'skip'],
    ])
    assert.ok(reachFail.steps[0].hint)

    // 4. Remote herdr missing -> steps 1-2 pass, step 3 fails with hint, step 4 skipped
    const herdrFail = await diagnoseMachine('air', {
      target: 'dev@air.example',
      runner: async (_cmd, args) => (
        args.includes('dsh-ok')
          ? { ok: true, code: 0, stdout: 'dsh-ok\n', stderr: '' }
          : { ok: false, code: 127, stdout: '', stderr: 'bash: herdr: command not found\n' }
      ),
    })
    assert.equal(herdrFail.ok, false)
    assert.deepEqual(herdrFail.steps.map((s) => [s.id, s.status]), [
      ['ssh-reach', 'pass'],
      ['ssh-auth', 'pass'],
      ['herdr-probe', 'fail'],
      ['snapshot-read', 'skip'],
    ])
    assert.match(herdrFail.steps[2].hint, /Install herdr/)

    // 5. Non-login SSH PATH fallback: bare `herdr` returns 127, PATH-enriched shell invocation succeeds!
    const pathRetryCalls = []
    const pathFallbackRunner = async (cmd, args, opts) => {
      pathRetryCalls.push({ cmd, args, opts })
      if (args.includes('dsh-ok')) return { ok: true, code: 0, stdout: 'dsh-ok\n', stderr: '' }
      const joined = args.join(' ')
      const isEnriched = joined.includes('PATH="$HOME/.local/bin')
      if (!isEnriched) {
        return { ok: false, code: 127, stdout: '', stderr: 'zsh:1: command not found: herdr\n' }
      }
      if (joined.includes('status')) {
        return {
          ok: true,
          code: 0,
          stdout: JSON.stringify({ server: { version: '0.9.5', socket: '/tmp/herdr.sock' } }),
          stderr: '',
        }
      }
      if (joined.includes('snapshot')) {
        return {
          ok: true,
          code: 0,
          stdout: JSON.stringify({ result: { snapshot: { panes: [{ pane_id: 'w1:p1' }] } } }),
          stderr: '',
        }
      }
      return { ok: false, code: 1, stdout: '', stderr: 'unexpected' }
    }
    const pathRetryDiag = await diagnoseMachine('air', { target: 'dev@air.example', runner: pathFallbackRunner, now: tick })
    assert.equal(pathRetryDiag.ok, true)
    assert.deepEqual(pathRetryDiag.steps.map((s) => [s.id, s.status]), [
      ['ssh-reach', 'pass'],
      ['ssh-auth', 'pass'],
      ['herdr-probe', 'pass'],
      ['snapshot-read', 'pass'],
    ])
    assert.match(pathRetryDiag.steps[2].detail, /0\.9\.5/)
    assert.match(pathRetryDiag.steps[2].detail, /herdr\.sock/)
    assert.match(pathRetryDiag.steps[3].detail, /1 panes/)
    assert.ok(pathRetryCalls.every((c) => c.opts.shell === false))
  })

  it('MachineRegistry tracks rolling 12-sample latencyHistory across discover & diagnose', async () => {
    const dir = makeTempDir('v6-reg-')
    dirs.push(dir)
    const configPath = path.join(dir, 'machines.json')
    let lat = 10
    const runner = async (_cmd, args) => {
      if (args.includes('list')) {
        return { ok: true, code: 0, stdout: JSON.stringify([{ label: 'air', target: 'dev@air.example' }]), stderr: '' }
      }
      lat += 5
      return { ok: true, code: 0, stdout: JSON.stringify([{ label: 'air', reachable: true, latency_ms: lat }]), stderr: '' }
    }

    const reg = new MachineRegistry({ configPath, runner, herdrBin: 'herdr' })
    for (let i = 0; i < 15; i += 1) {
      await reg.discover()
    }
    const air = reg.get('air')
    assert.equal(air.latencyHistory.length, 12)
    assert.deepEqual(air.latencyHistory, [30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85])
  })

  it('machines-http exposes GET /ssh-config and POST /diagnose with strict auth, validation & error codes', async () => {
    const dir = makeTempDir('v6-http-')
    dirs.push(dir)
    const configPath = path.join(dir, 'machines.json')
    const sshConfigPath = path.join(dir, 'ssh_config')
    writeFileSync(sshConfigPath, 'Host air\n  HostName air.example\n  User dev\n\nHost lab\n  HostName lab.example\n  Port 2202\n', 'utf8')

    const reg = new MachineRegistry({
      configPath,
      herdrBin: 'herdr',
      runner: async (_cmd, args) => {
        if (args.includes('list')) return { ok: true, code: 0, stdout: JSON.stringify([{ label: 'air', target: 'dev@air.example' }]), stderr: '' }
        return { ok: true, code: 0, stdout: JSON.stringify([{ label: 'air', reachable: true, latency_ms: 14 }]), stderr: '' }
      },
    })
    await reg.discover()

    const manager = {
      machineRegistry: reg,
      listMachines: () => reg.list(),
      toggle: (label, opts) => reg.toggle(label, opts),
      reconnect: (label) => reg.get(label),
      connectAllReachable: async () => ({ connected: [], failed: [], machines: reg.list() }),
      addMachine: (input) => reg.addMachine(input),
      removeMachine: (label) => reg.removeMachine(label),
    }

    let allowAuth = false
    const created = createMachineEndpoints({
      manager,
      authCheck: () => allowAuth,
      sshConfigPath,
      diagnoseRunner: async (_cmd, args) => {
        if (args.includes('dsh-ok')) return { ok: true, code: 0, stdout: 'dsh-ok\n', stderr: '' }
        if (args.includes('status')) return { ok: true, code: 0, stdout: JSON.stringify({ version: '0.9.2' }), stderr: '' }
        return { ok: true, code: 0, stdout: JSON.stringify({ snapshot: { panes: [{ pane_id: 'w1:p1' }] } }), stderr: '' }
      },
    })

    assert.equal(MACHINES_PATHS.sshConfig, '/plugin/fleet/machines/ssh-config')
    assert.equal(MACHINES_PATHS.diagnose, '/plugin/fleet/machines/diagnose')

    const byPath = new Map(created.endpoints.map(({ path: p, handler }) => [p, handler]))
    const server = http.createServer((req, res) => {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname
      const handler = byPath.get(pathname)
      if (!handler) { res.writeHead(404).end(); return }
      void handler(req, res)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(async () => {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(resolve))
    })
    const base = `http://127.0.0.1:${server.address().port}`

    // Auth guard enforced (403)
    assert.equal((await fetch(`${base}${MACHINES_PATHS.sshConfig}`)).status, 403)
    assert.equal((await fetch(`${base}${MACHINES_PATHS.diagnose}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'air' }),
    })).status, 403)

    allowAuth = true

    // Method not allowed (405)
    assert.equal((await fetch(`${base}${MACHINES_PATHS.sshConfig}`, { method: 'POST' })).status, 405)
    assert.equal((await fetch(`${base}${MACHINES_PATHS.diagnose}`, { method: 'GET' })).status, 405)

    // GET /plugin/fleet/machines/ssh-config
    const cfgRes = await fetch(`${base}${MACHINES_PATHS.sshConfig}`)
    assert.equal(cfgRes.status, 200)
    const cfgBody = await cfgRes.json()
    assert.equal(cfgBody.ok, true)
    assert.equal(cfgBody.hosts.length, 2)
    assert.equal(cfgBody.hosts.find((h) => h.label === 'air').alreadyManaged, true)
    assert.equal(cfgBody.hosts.find((h) => h.label === 'lab').alreadyManaged, false)
    assert.equal(cfgBody.hosts.find((h) => h.label === 'lab').port, 2202)

    // POST /plugin/fleet/machines/diagnose (415, 400, 404, 200)
    assert.equal((await fetch(`${base}${MACHINES_PATHS.diagnose}`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'air',
    })).status, 415)

    assert.equal((await fetch(`${base}${MACHINES_PATHS.diagnose}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: '-bad' }),
    })).status, 400)

    assert.equal((await fetch(`${base}${MACHINES_PATHS.diagnose}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'ghost' }),
    })).status, 404)

    const diagRes = await fetch(`${base}${MACHINES_PATHS.diagnose}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'air' }),
    })
    assert.equal(diagRes.status, 200)
    const diagBody = await diagRes.json()
    assert.equal(diagBody.ok, true)
    assert.equal(diagBody.label, 'air')
    assert.equal(diagBody.steps.length, 4)
    assert.ok(diagBody.steps.every((s) => s.status === 'pass'))

    // installMachineRoutes registers all 8 endpoints cleanly
    const registered = []
    installMachineRoutes({
      connection: { requestRejection: () => undefined },
      logger: { warn: () => {} },
      webServer: { register: (spec) => { registered.push(spec); return () => {} } },
      effect: (fn) => fn(),
    }, { manager })
    assert.equal(registered.length, Object.values(MACHINES_PATHS).length)
    assert.deepEqual(registered.map((r) => r.path).sort(), Object.values(MACHINES_PATHS).sort())
  })
})
