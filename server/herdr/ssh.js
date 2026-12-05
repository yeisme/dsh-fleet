/**
 * SSH remote Herdr host manager (`shell: false`, ControlMaster mux under `<DSH_HOME>/fleet-v2/ssh/`).
 * Speaks directly to the remote host's `~/.config/herdr/herdr.sock` via a tiny confined one-shot python3
 * bridge over SSH so it works reliably regardless of non-interactive remote $PATH.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { ensureDir, fleetDataDir } from '../config.js'
import { normalizeSnapshotAgents, normalizeSnapshotWorkspaces, validateActionPayload } from './socket.js'

const execFileAsync = promisify(execFile)
const SSH_TIMEOUT_MS = 6000

// Tiny self-contained python3 RPC helper executed remotely (receives JSON on stdin -> talks to ~/.config/herdr/herdr.sock)
const REMOTE_SOCKET_PY = [
  'import json, os, socket, sys',
  'req = sys.stdin.read().strip()',
  'p = os.path.expanduser("~/.config/herdr/herdr.sock")',
  's = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)',
  's.settimeout(4.0)',
  's.connect(p)',
  's.sendall((req + "\\n").encode())',
  'chunks = []',
  'while True:',
  '    d = s.recv(65536)',
  '    if not d: break',
  '    chunks.append(d)',
  '    if b"\\n" in d: break',
  's.close()',
  'sys.stdout.write(b"".join(chunks).decode("utf-8", "replace"))',
].join('\n')

// Confined remote transcript tail reader: reads only under ~/.claude, ~/.codex, ~/.gemini, ~/.pi
const REMOTE_TAIL_PY = [
  'import json, os, sys',
  'args = json.loads(sys.stdin.read())',
  'raw = os.path.expanduser(str(args.get("path", "")))',
  'rp = os.path.realpath(raw)',
  'home = os.path.realpath(os.path.expanduser("~"))',
  'allowed = [os.path.join(home, d) for d in (".claude", ".codex", ".gemini", ".pi")]',
  'if not any(rp.startswith(a + os.sep) for a in allowed): raise SystemExit("forbidden path")',
  'sz = os.path.getsize(rp)',
  'maxb = int(args.get("maxBytes", 262144))',
  'off = max(0, sz - maxb)',
  'with open(rp, "rb") as f:',
  '    f.seek(off)',
  '    data = f.read(maxb)',
  'sys.stdout.write(data.decode("utf-8", "replace"))',
].join('\n')

function buildSshArgs(hostCfg, dataDir, remoteArgs) {
  const sshDir = ensureDir(path.join(dataDir, 'ssh'))
  const ctlPath = path.join(sshDir, 'cm-%r@%h:%p')
  const target = hostCfg.user ? `${hostCfg.user}@${hostCfg.host}` : hostCfg.host
  const args = [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=5',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ControlMaster=auto',
    '-o', `ControlPath=${ctlPath}`,
    '-o', 'ControlPersist=120',
  ]
  if (hostCfg.port) args.push('-p', String(hostCfg.port))
  args.push(target, ...remoteArgs)
  return args
}

function runSshWithStdin(hostCfg, dataDir, remoteCmd, stdinText = '', timeoutMs = SSH_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const args = buildSshArgs(hostCfg, dataDir, remoteCmd)
    const child = execFile('ssh', args, {
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
    }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error((stderr || err.message || 'SSH failed').trim().slice(0, 220)))
        return
      }
      resolve(stdout)
    })
    if (stdinText && child.stdin) {
      child.stdin.write(stdinText, 'utf8')
      child.stdin.end()
    } else if (child.stdin) {
      child.stdin.end()
    }
  })
}

export async function callRemoteHerdr(hostCfg, method, params = {}, { dataDir = fleetDataDir(), timeoutMs = SSH_TIMEOUT_MS } = {}) {
  const reqStr = JSON.stringify({ id: '1', method, params })
  const out = await runSshWithStdin(hostCfg, dataDir, ['python3', '-c', REMOTE_SOCKET_PY], reqStr, timeoutMs)
  const line = out.trim().split('\n')[0]
  if (!line) throw new Error(`Empty response from remote Herdr (${hostCfg.host})`)
  const msg = JSON.parse(line)
  if (msg.error) throw new Error(msg.error.message || msg.error.code || 'Remote Herdr RPC error')
  return msg.result
}

export async function snapshotRemote(hostCfg, { dataDir = fleetDataDir() } = {}) {
  try {
    const res = await callRemoteHerdr(hostCfg, 'session.snapshot', {}, { dataDir })
    const agents = normalizeSnapshotAgents(res, {
      machineId: hostCfg.id,
      machineLabel: hostCfg.label || hostCfg.host,
      remote: true,
    })
    const workspaces = normalizeSnapshotWorkspaces(res, {
      machineId: hostCfg.id,
      machineLabel: hostCfg.label || hostCfg.host,
      remote: true,
    })
    return {
      machine: {
        id: hostCfg.id,
        label: hostCfg.label || hostCfg.host,
        host: hostCfg.host,
        user: hostCfg.user || undefined,
        remote: true,
        online: true,
        agentCount: agents.length,
        error: null,
      },
      agents,
      workspaces,
    }
  } catch (err) {
    return {
      machine: {
        id: hostCfg.id,
        label: hostCfg.label || hostCfg.host,
        host: hostCfg.host,
        user: hostCfg.user || undefined,
        remote: true,
        online: false,
        agentCount: 0,
        error: String(err?.message ?? err),
      },
      agents: [],
      workspaces: [],
    }
  }
}

export async function readRemotePaneScreen(hostCfg, paneId, { lines = 120, source = 'visible', stripAnsi = false, dataDir = fleetDataDir() } = {}) {
  const safeSource = source === 'recent' || source === 'visible' || source === 'recent_unwrapped' ? source : 'visible'
  const res = await callRemoteHerdr(hostCfg, 'pane.read', {
    pane_id: paneId,
    source: safeSource,
    lines: Math.min(Math.max(10, Number(lines) || 120), 400),
    strip_ansi: Boolean(stripAnsi),
  }, { dataDir })
  const readObj = res?.read || res || {}
  return {
    paneId,
    text: String(readObj.text ?? ''),
    revision: typeof readObj.revision === 'number' ? readObj.revision : null,
    source: String(readObj.source || safeSource),
    truncated: Boolean(readObj.truncated),
  }
}

export async function executeRemoteAction(hostCfg, { paneId, kind, text, keys, expectRevision, dataDir = fleetDataDir() }) {
  validateActionPayload({ kind, text, keys })

  if (expectRevision !== undefined && expectRevision !== null) {
    const snap = await snapshotRemote(hostCfg, { dataDir })
    const target = snap.agents.find((a) => a.paneId === paneId)
    if (!target) throw Object.assign(new Error(`Remote pane not found: ${paneId}`), { statusCode: 404 })
    if (Number(expectRevision) !== target.revision) {
      throw Object.assign(new Error('Remote pane revision changed; refresh and retry'), {
        statusCode: 409,
        code: 'revision_conflict',
        currentRevision: target.revision,
      })
    }
  }

  // Omit `wait` per Herdr v22 schema
  if (kind === 'prompt') {
    await callRemoteHerdr(hostCfg, 'agent.prompt', { target: paneId, text: String(text) }, { dataDir })
    return { ok: true }
  }
  if (kind === 'text') {
    await callRemoteHerdr(hostCfg, 'pane.send_text', { pane_id: paneId, text: String(text) }, { dataDir })
    return { ok: true }
  }
  if (kind === 'keys') {
    await callRemoteHerdr(hostCfg, 'pane.send_keys', { pane_id: paneId, keys: keys.map((k) => String(k).trim()) }, { dataDir })
    return { ok: true }
  }
  if (Array.isArray(keys) && keys.length > 0) {
    await callRemoteHerdr(hostCfg, 'pane.send_keys', { pane_id: paneId, keys: keys.map((k) => String(k).trim()) }, { dataDir })
  } else if (text) {
    await callRemoteHerdr(hostCfg, 'pane.send_input', { pane_id: paneId, text: String(text), keys: ['enter'] }, { dataDir })
  }
  return { ok: true }
}

export async function readRemoteTranscriptTail(hostCfg, remoteFilePath, { maxBytes = 256 * 1024, dataDir = fleetDataDir() } = {}) {
  if (!remoteFilePath) return ''
  return runSshWithStdin(
    hostCfg,
    dataDir,
    ['python3', '-c', REMOTE_TAIL_PY],
    JSON.stringify({ path: remoteFilePath, maxBytes }),
    SSH_TIMEOUT_MS,
  )
}

export async function readRemoteGitDiff(hostCfg, cwd, filePath = '', { dataDir = fleetDataDir() } = {}) {
  if (!cwd) return { branch: '', status: '', numstat: '', patch: '' }
  const py = [
    'import json, subprocess, sys',
    'args = json.loads(sys.stdin.read())',
    'cwd = str(args["cwd"])',
    'fp = str(args.get("file", ""))',
    'br = subprocess.run(["git", "-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], capture_output=True, text=True, timeout=3)',
    'st = subprocess.run(["git", "-C", cwd, "status", "--porcelain=v1"], capture_output=True, text=True, timeout=4)',
    'num = subprocess.run(["git", "-C", cwd, "diff", "--numstat"], capture_output=True, text=True, timeout=4)',
    'patch = ""',
    'staged_only = False',
    'if fp:',
    '    d = subprocess.run(["git", "-C", cwd, "diff", "--", fp], capture_output=True, text=True, timeout=4)',
    '    patch = d.stdout[:120000]',
    '    if not patch:',
    '        sc = subprocess.run(["git", "-C", cwd, "diff", "--cached", "--", fp], capture_output=True, text=True, timeout=4)',
    '        patch = sc.stdout[:120000]',
    '        staged_only = bool(patch)',
    'print(json.dumps({"branch": br.stdout.strip(), "status": st.stdout, "numstat": num.stdout, "patch": patch, "stagedOnly": staged_only}))',
  ].join('\n')
  const out = await runSshWithStdin(hostCfg, dataDir, ['python3', '-c', py], JSON.stringify({ cwd, file: filePath }), SSH_TIMEOUT_MS)
  return JSON.parse(out)
}

export async function renameRemotePane(hostCfg, { paneId, name, isAgent = true, dataDir = fleetDataDir() }) {
  const clean = String(name || '').trim().slice(0, 64)
  if (!clean) throw Object.assign(new Error('Name cannot be empty'), { statusCode: 400 })
  if (isAgent) {
    try {
      await callRemoteHerdr(hostCfg, 'agent.rename', { target: paneId, name: clean }, { dataDir })
      return { ok: true }
    } catch {}
  }
  await callRemoteHerdr(hostCfg, 'pane.rename', { pane_id: paneId, label: clean }, { dataDir })
  return { ok: true }
}

export async function closeRemotePane(hostCfg, { paneId, dataDir = fleetDataDir() }) {
  await callRemoteHerdr(hostCfg, 'pane.close', { pane_id: paneId }, { dataDir })
  return { ok: true }
}

export async function createRemoteAgentFlow(hostCfg, {
  kind = 'agy',
  name = '',
  cwd = '',
  createWorktree = false,
  branch = '',
  baseRef = '',
  initialPrompt = '',
  splitFromPaneId = '',
  dataDir = fleetDataDir(),
}) {
  const steps = []
  let targetWorkspaceId = null
  let targetPaneId = null

  if (createWorktree) {
    if (!cwd || !branch.trim()) throw Object.assign(new Error('新建远程 Worktree 需提供路径与分支名'), { statusCode: 400 })
    const wtRes = await callRemoteHerdr(hostCfg, 'worktree.create', {
      cwd,
      branch: branch.trim(),
      ...(baseRef.trim() ? { base: baseRef.trim() } : {}),
      ...(name.trim() ? { label: name.trim() } : {}),
      focus: false,
    }, { dataDir, timeoutMs: 15_000 })
    targetWorkspaceId = wtRes?.workspace?.workspace_id || wtRes?.workspace_id || null
    targetPaneId = wtRes?.root_pane?.pane_id || wtRes?.pane?.pane_id || null
    steps.push({ step: 'worktree.create', ok: true, workspaceId: targetWorkspaceId, paneId: targetPaneId })
  } else if (splitFromPaneId) {
    const splitRes = await callRemoteHerdr(hostCfg, 'pane.split', {
      pane_id: splitFromPaneId,
      direction: 'right',
      ...(cwd ? { cwd } : {}),
      focus: false,
    }, { dataDir, timeoutMs: 10_000 })
    targetPaneId = splitRes?.pane?.pane_id || splitRes?.pane_id || null
    steps.push({ step: 'pane.split', ok: true, paneId: targetPaneId })
  } else {
    const wsRes = await callRemoteHerdr(hostCfg, 'workspace.create', {
      ...(cwd ? { cwd } : {}),
      ...(name.trim() ? { label: name.trim() } : {}),
      focus: false,
    }, { dataDir, timeoutMs: 10_000 })
    targetWorkspaceId = wsRes?.workspace?.workspace_id || wsRes?.workspace_id || null
    targetPaneId = wsRes?.root_pane?.pane_id || wsRes?.pane?.pane_id || null
    steps.push({ step: 'workspace.create', ok: true, workspaceId: targetWorkspaceId, paneId: targetPaneId })
  }

  if (!targetPaneId) throw Object.assign(new Error('远程 Herdr 未返回新建窗格 ID'), { statusCode: 500 })
  if (kind === 'shell') return { ok: true, state: 'completed', workspaceId: targetWorkspaceId, paneId: targetPaneId, steps }

  await new Promise((r) => setTimeout(r, 500))
  const agentName = (name.trim() || `${kind}-${Date.now().toString(36).slice(-4)}`).replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 32)
  try {
    await callRemoteHerdr(hostCfg, 'agent.start', {
      name: agentName,
      kind,
      pane_id: targetPaneId,
      timeout_ms: 25_000,
    }, { dataDir, timeoutMs: 30_000 })
    steps.push({ step: 'agent.start', ok: true, agentName, kind })
  } catch (err) {
    steps.push({ step: 'agent.start', ok: false, error: String(err?.message ?? err) })
    return {
      ok: false,
      state: 'partial',
      workspaceId: targetWorkspaceId,
      paneId: targetPaneId,
      steps,
      error: `远程窗格已创建（${targetPaneId}），启动 ${kind} 失败：${String(err?.message ?? err)}`,
    }
  }

  if (initialPrompt && initialPrompt.trim()) {
    try {
      await callRemoteHerdr(hostCfg, 'agent.prompt', { target: targetPaneId, text: initialPrompt.trim() }, { dataDir, timeoutMs: 10_000 })
      steps.push({ step: 'agent.prompt', ok: true })
    } catch (err) {
      steps.push({ step: 'agent.prompt', ok: false, error: String(err?.message ?? err) })
    }
  }

  return { ok: true, state: 'completed', workspaceId: targetWorkspaceId, paneId: targetPaneId, agentName, steps }
}

export async function discoverHerdrMachines() {
  try {
    const { stdout } = await execFileAsync('herdr', ['machine', 'list'], { timeout: 2500, encoding: 'utf8' })
    const out = []
    for (const line of stdout.split(/\r?\n/)) {
      const parts = line.split('\t').map((s) => s.trim())
      if (parts.length < 3 || !parts[1] || !parts[2]) continue
      const label = parts[1]
      const target = parts[2]
      const enabled = parts[4] !== 'disabled'
      let user
      let host = target
      if (target.includes('@')) {
        const idx = target.indexOf('@')
        user = target.slice(0, idx)
        host = target.slice(idx + 1)
      }
      out.push({ id: label.toLowerCase().replace(/[^a-z0-9_.-]/g, '-'), label, host, ...(user ? { user } : {}), enabled, fromHerdr: true })
    }
    return out
  } catch {
    return []
  }
}
