/**
 * Unified Herdr v22 JSON-RPC transport for Local Unix Socket & SSH ControlMaster (`shell: false`).
 * Strictly zero-write to DSH: NEVER touches DSH sessions or workspaces.
 * Disabled or missing remote SSH hosts NEVER fall back to the local socket.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { ensureDir, fleetDataDir } from '../config.js'
import { normalizeAgentFamily } from '../../shared/attention.js'

const execFileAsync = promisify(execFile)
const LOCAL_TIMEOUT_MS = 4000, SSH_TIMEOUT_MS = 6000, MAX_ACTION_TEXT_BYTES = 64 * 1024, MAX_PATCH_BYTES = 120 * 1024
const GIT_SUMMARY_TTL_MS = 2000, PR_STATUS_TTL_MS = 30_000, MAX_COMMIT_MSG_BYTES = 4096
const gitSummaryCache = new Map()
const prStatusCache = new Map()
const ALLOWED_KEY_RE = /^(?:(?:ctrl|alt|shift|meta)\+)*[a-z0-9_+-]+$/i
const ALLOWED_GIT_ACTIONS = Object.freeze(['commit', 'revert-file', 'push', 'create-pr', 'commit-push-pr'])
export const ALLOWED_IDES = Object.freeze(['cursor', 'code', 'zed'])
export const ALLOWED_INTEGRATIONS = Object.freeze(['antigravity-cli', 'claude', 'codex', 'opencode', 'pi', 'cursor'])
export const ALLOWED_AGENT_KINDS = Object.freeze(['agy', 'claude', 'codex', 'pi', 'opencode', 'cursor', 'shell'])
export const httpErr = (msg, statusCode, extra = null) => Object.assign(new Error(msg), statusCode ? { statusCode } : null, extra)

const REMOTE_SOCKET_PY =
  'import json,os,socket,sys\n' +
  'e=json.loads(sys.stdin.read());s=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)\n' +
  's.settimeout(float(e.get("timeout",6)));s.connect(os.path.expanduser("~/.config/herdr/herdr.sock"))\n' +
  's.sendall((json.dumps(e["req"])+"\\n").encode());c=[]\n' +
  'while True:\n d=s.recv(65536)\n if not d: break\n c.append(d)\n if b"\\n" in d: break\n' +
  's.close();sys.stdout.write(b"".join(c).decode("utf-8","replace"))'

const REMOTE_TAIL_PY =
  'import json,os,sys\n' +
  'a=json.loads(sys.stdin.read());rp=os.path.realpath(os.path.expanduser(str(a.get("path",""))))\n' +
  'h=os.path.realpath(os.path.expanduser("~"))\n' +
  'if not any(rp.startswith(os.path.join(h,d)+os.sep) for d in (".claude",".codex",".gemini",".pi")): raise SystemExit("forbidden")\n' +
  'sz,mb=os.path.getsize(rp),int(a.get("maxBytes",262144))\n' +
  'with open(rp,"rb") as f: f.seek(max(0,sz-mb));sys.stdout.write(f.read(mb).decode("utf-8","replace"))'

const REMOTE_DIFF_PY =
  'import json,subprocess,sys\n' +
  'a=json.loads(sys.stdin.read());cwd,fp=str(a["cwd"]),str(a.get("file",""))\n' +
  'r=lambda c,t=4: subprocess.run(["git","-C",cwd,*c],capture_output=True,text=True,timeout=t).stdout\n' +
  'br,st,num=r(["rev-parse","--abbrev-ref","HEAD"],3).strip(),r(["status","--porcelain=v1","-uall"]),r(["diff","--numstat"])+"\\n"+r(["diff","--cached","--numstat"])\n' +
  'p,sc="",False\n' +
  'if fp:\n p=r(["diff","--",fp])[:120001]\n if not p: p=r(["diff","--cached","--",fp])[:120001];sc=bool(p)\n' +
  'print(json.dumps({"branch":br,"status":st,"numstat":num,"patch":p,"stagedOnly":sc}))'

const REMOTE_PR_PY =
  'import json,subprocess,sys\n' +
  'cwd=str(json.loads(sys.stdin.read()).get("cwd",""))\n' +
  'try:\n r=subprocess.run(["gh","pr","view","--json","number,url,state,title,isDraft"],cwd=cwd,capture_output=True,text=True,timeout=4)\n' +
  ' print(r.stdout.strip() if r.returncode==0 and r.stdout.strip() else "null")\n' +
  'except Exception: print("null")'

const REMOTE_GIT_ACTION_PY =
  'import json,os,subprocess,sys\n' +
  'a=json.loads(sys.stdin.read());cwd,act=str(a["cwd"]),str(a["action"])\n' +
  'run=lambda c,t=15: subprocess.run(["git","-C",cwd,*c],capture_output=True,text=True,timeout=t)\n' +
  'gh=lambda c,t=20: subprocess.run(["gh",*c],cwd=cwd,capture_output=True,text=True,timeout=t)\n' +
  'def br():\n b=run(["rev-parse","--abbrev-ref","HEAD"],4).stdout.strip()\n if not b or b=="HEAD": raise SystemExit("detached_head")\n return b\n' +
  'def pr_view():\n r=gh(["pr","view","--json","number,url,state,title,isDraft"],6)\n return json.loads(r.stdout) if r.returncode==0 and r.stdout.strip() else None\n' +
  'def push_and_pr(b):\n' +
  ' rp=run(["push","-u","origin","HEAD"],25)\n if rp.returncode: raise SystemExit((rp.stderr or rp.stdout).strip() or "git push failed")\n' +
  ' ex=pr_view()\n if ex: return ex,False\n' +
  ' t=str(a.get("title") or "").strip() or run(["log","-1","--pretty=%s"],4).stdout.strip() or b\n' +
  ' cmd=["pr","create","--title",t,"--body",str(a.get("body") or "")]\n' +
  ' if a.get("base"): cmd+=["--base",str(a["base"])]\n' +
  ' if a.get("draft"): cmd.append("--draft")\n' +
  ' rc=gh(cmd,25)\n if rc.returncode: raise SystemExit((rc.stderr or rc.stdout).strip() or "gh pr create failed")\n' +
  ' return pr_view() or {"number":None,"url":(rc.stdout or "").strip().splitlines()[-1].strip(),"state":"DRAFT" if a.get("draft") else "OPEN","title":t,"isDraft":bool(a.get("draft"))},True\n' +
  'if act=="commit":\n' +
  ' r1=run(["add","-A"])\n if r1.returncode: raise SystemExit(r1.stderr.strip() or "git add failed")\n' +
  ' r2=run(["commit","-m",str(a["message"])])\n if r2.returncode: raise SystemExit((r2.stderr or r2.stdout).strip() or "git commit failed")\n' +
  ' print(json.dumps({"ok":True,"action":"commit","hash":run(["rev-parse","--short","HEAD"],3).stdout.strip(),"output":(r2.stdout or "").strip()[:400]}))\n' +
  'elif act=="revert-file":\n' +
  ' fp=str(a.get("file",""))\n' +
  ' if not fp or "\\x00" in fp or ".." in fp or fp.startswith("/") or fp.startswith("\\\\") or fp.startswith("-"): raise SystemExit("invalid_path")\n' +
  ' rc=os.path.realpath(cwd); tp=os.path.realpath(os.path.join(rc,fp))\n' +
  ' if tp!=rc and not tp.startswith(rc+os.sep): raise SystemExit("invalid_path")\n' +
  ' un=bool(run(["diff","--cached","--name-only","--",fp],3).stdout.strip()) and run(["restore","--staged","--",fp],6).returncode==0\n' +
  ' r=run(["checkout","--",fp],6)\n' +
  ' if r.returncode and not un and run(["restore","--staged","--",fp],6).returncode: raise SystemExit((r.stderr or r.stdout).strip() or "git checkout failed")\n' +
  ' print(json.dumps({"ok":True,"action":"revert-file","file":fp}))\n' +
  'elif act=="push":\n' +
  ' b=br(); r=run(["push","-u","origin","HEAD"],25)\n if r.returncode: raise SystemExit((r.stderr or r.stdout).strip() or "git push failed")\n' +
  ' print(json.dumps({"ok":True,"action":"push","branch":b,"output":(r.stdout or r.stderr or "").strip()[:400]}))\n' +
  'elif act=="create-pr":\n' +
  ' b=br(); pr,cr=push_and_pr(b); print(json.dumps({"ok":True,"action":"create-pr","branch":b,"pr":pr,"created":cr}))\n' +
  'elif act=="commit-push-pr":\n' +
  ' b=br(); h=None; msg=str(a.get("message") or "").strip()\n' +
  ' if msg and run(["status","--porcelain=v1"],4).stdout.strip():\n' +
  '  r1=run(["add","-A"])\n  if r1.returncode: raise SystemExit(r1.stderr.strip() or "git add failed")\n' +
  '  r2=run(["commit","-m",msg])\n  if r2.returncode: raise SystemExit((r2.stderr or r2.stdout).strip() or "git commit failed")\n' +
  '  h=run(["rev-parse","--short","HEAD"],3).stdout.strip()\n' +
  ' pr,cr=push_and_pr(b); out={"ok":True,"action":"commit-push-pr","branch":b,"pr":pr,"created":cr}\n' +
  ' if h: out["hash"]=h\n print(json.dumps(out))\n' +
  'else: raise SystemExit("unknown_action")'

export const resolveHerdrSocketPath = (env = process.env) => env?.HERDR_SOCKET?.trim() || path.join(os.homedir(), '.config/herdr/herdr.sock')
export const isRemoteMachine = (m) => Boolean(m && (m.remote === true || (m.id && m.id !== 'local') || m.host))

function resolveMachine(machine) {
  if (machine === null) throw httpErr('Target Herdr machine is disabled or not configured', 404, { code: 'remote_disabled' })
  if (!machine || !isRemoteMachine(machine)) {
    return { id: 'local', label: machine?.label || '本机', remote: false, socketPath: machine?.socketPath || resolveHerdrSocketPath() }
  }
  if (machine.enabled === false || typeof machine.host !== 'string' || !machine.host.trim()) {
    throw httpErr(`SSH host disabled or not configured: ${machine.id || machine.host || 'remote'}`, 404, { code: 'remote_disabled' })
  }
  return {
    id: String(machine.id || machine.host), label: String(machine.label || machine.host), host: machine.host.trim(),
    user: machine.user?.trim() || undefined, port: machine.port ? Number(machine.port) : undefined,
    remote: true, enabled: true, dataDir: machine.dataDir || fleetDataDir(),
  }
}

function runSshWithStdin(hostCfg, remoteCmd, stdinText = '', timeoutMs = SSH_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const sshDir = ensureDir(path.join(hostCfg.dataDir || fleetDataDir(), 'ssh'))
    const target = hostCfg.user ? `${hostCfg.user}@${hostCfg.host}` : hostCfg.host
    const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=30', '-o', 'ControlMaster=auto', '-o', `ControlPath=${path.join(sshDir, 'cm-%r@%h:%p')}`, '-o', 'ControlPersist=120']
    if (hostCfg.port) args.push('-p', String(hostCfg.port))
    args.push(target, ...remoteCmd)
    const child = execFile('ssh', args, { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' }, (err, out, stderr) => {
      err ? reject(new Error((stderr || err.message || 'SSH failed').trim().slice(0, 220))) : resolve(out)
    })
    if (child.stdin) { if (stdinText) child.stdin.write(stdinText, 'utf8'); child.stdin.end() }
  })
}

function callLocalSocket(method, params, socketPath, timeoutMs = LOCAL_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(socketPath)) return reject(httpErr('Herdr daemon socket not found', 0, { code: 'HERDR_OFFLINE' }))
    const conn = net.createConnection(socketPath)
    let buf = '', settled = false
    const done = (err, val) => { if (!settled) { settled = true; clearTimeout(timer); try { conn.destroy() } catch {}; err ? reject(err) : resolve(val) } }
    const parse = (line) => {
      try { const msg = JSON.parse(line); msg.error ? done(httpErr(msg.error.message || msg.error.code || 'Herdr RPC error', 0, { code: msg.error.code })) : done(null, msg.result) }
      catch (err) { done(err) }
    }
    const timer = setTimeout(() => done(httpErr(`Herdr socket ${method} timed out`, 0, { code: 'HERDR_TIMEOUT' })), timeoutMs)
    conn.on('connect', () => conn.write(`${JSON.stringify({ id: '1', method, params })}\n`, 'utf8'))
    conn.on('data', (c) => { buf += c.toString('utf8'); const nl = buf.indexOf('\n'); if (nl !== -1) parse(buf.slice(0, nl).trim()) })
    conn.on('end', () => { if (!settled) { const l = buf.trim().split('\n')[0]; l ? parse(l) : done(new Error('Empty response from Herdr socket')) } })
    conn.on('error', (err) => done(err))
  })
}

export async function callRpc(machine, method, params = {}, { timeoutMs } = {}) {
  const m = resolveMachine(machine)
  if (!m.remote) return callLocalSocket(method, params, m.socketPath, timeoutMs ?? LOCAL_TIMEOUT_MS)
  const t = timeoutMs ?? SSH_TIMEOUT_MS
  const out = await runSshWithStdin(m, ['python3', '-c', REMOTE_SOCKET_PY], JSON.stringify({ req: { id: '1', method, params }, timeout: Math.min(Math.max(4, t / 1000), 35) }), t)
  const line = out.trim().split('\n')[0]
  if (!line) throw new Error(`Empty response from remote Herdr (${m.host})`)
  const msg = JSON.parse(line)
  if (msg.error) throw httpErr(msg.error.message || msg.error.code || 'Remote Herdr RPC error', 0, { code: msg.error.code })
  return msg.result
}

export function openLocalEventStream({ socketPath = resolveHerdrSocketPath(), subscriptions = [], onEvent, onReady, onError, onClose } = {}) {
  if (!fs.existsSync(socketPath)) {
    const err = httpErr('Herdr daemon socket not found', 0, { code: 'HERDR_OFFLINE' })
    queueMicrotask(() => { onError?.(err); onClose?.(err) })
    return { close() {} }
  }
  const conn = net.createConnection(socketPath)
  let buf = '', closed = false, ready = false
  const close = () => { if (!closed) { closed = true; try { conn.destroy() } catch {} } }
  conn.on('connect', () => { if (!closed) conn.write(`${JSON.stringify({ id: 'sub-1', method: 'events.subscribe', params: { subscriptions } })}\n`, 'utf8') })
  conn.on('data', (chunk) => {
    if (closed) return
    buf += chunk.toString('utf8')
    let nl = buf.indexOf('\n')
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (line) {
        try {
          const msg = JSON.parse(line)
          if (!ready && msg.id === 'sub-1') {
            if (msg.error) { onError?.(httpErr(msg.error.message || msg.error.code || 'events.subscribe failed', 0, { code: msg.error.code })); close(); return }
            ready = true; onReady?.(msg.result)
          } else onEvent?.(msg)
        } catch {}
      }
      nl = buf.indexOf('\n')
    }
  })
  conn.on('error', (err) => { if (!closed) onError?.(err) })
  conn.on('close', () => { if (!closed) { closed = true; onClose?.() } })
  return { close, conn }
}

export function normalizeSnapshotWorkspaces(snapshot, { machineId = 'local', machineLabel = '本机', remote = false } = {}) {
  const s = snapshot?.snapshot || snapshot || {}
  const prefix = remote ? `ssh:${machineId}` : 'local'
  return (Array.isArray(s.workspaces) ? s.workspaces : []).filter((w) => w && (w.workspace_id || w.id)).map((w) => {
    const workspaceId = String(w.workspace_id || w.id), wt = w.worktree && typeof w.worktree === 'object' ? w.worktree : null, raw = w.label || w.name || w.title || ''
    return {
      uid: `${prefix}:ws:${workspaceId}`, workspaceId, machineId, machineLabel, remote,
      label: raw && raw !== workspaceId ? String(raw) : (wt?.repo_name || workspaceId),
      number: Number(w.number ?? 0), focused: Boolean(w.focused), paneCount: Number(w.pane_count ?? 0), tabCount: Number(w.tab_count ?? 0), agentStatus: String(w.agent_status || 'unknown'),
      worktree: wt ? { repoKey: String(wt.repo_key || ''), repoName: String(wt.repo_name || ''), repoRoot: String(wt.repo_root || ''), checkoutPath: String(wt.checkout_path || ''), isLinkedWorktree: Boolean(wt.is_linked_worktree) } : null,
    }
  })
}

export function normalizeSnapshotAgents(snapshot, { machineId = 'local', machineLabel = '本机', remote = false } = {}) {
  const s = snapshot?.snapshot || snapshot || {}, wsInfo = new Map(), prefix = remote ? `ssh:${machineId}` : 'local', seen = new Set(), out = []
  for (const w of Array.isArray(s.workspaces) ? s.workspaces : []) {
    const id = w?.workspace_id || w?.id, lbl = w?.label || w?.name || w?.title || ''
    if (id) wsInfo.set(id, { label: lbl && lbl !== id ? String(lbl) : '', worktree: w.worktree || null })
  }
  const mapRow = (row, isShell) => {
    const paneId = String(row.pane_id), cwd = String(row.foreground_cwd || row.cwd || ''), dir = cwd ? path.basename(cwd.replace(/\/+$/, '')) || cwd : ''
    const wi = wsInfo.get(row.workspace_id), terminalId = row.terminal_id ? String(row.terminal_id) : '', agentSession = isShell ? null : (row.agent_session || null)
    const family = isShell ? 'custom' : normalizeAgentFamily(row.agent || row.display_agent), wt = wi?.worktree
    return {
      uid: `${prefix}:${paneId}`, paneId, terminalId, bindingKey: `${machineId}|${paneId}|${terminalId}|${agentSession?.value || ''}`,
      machineId, machineLabel, remote, workspaceId: row.workspace_id || null, workspaceName: wi?.label || dir || paneId,
      worktree: wt ? { repoName: String(wt.repo_name || ''), checkoutPath: String(wt.checkout_path || ''), isLinkedWorktree: Boolean(wt.is_linked_worktree) } : null,
      tabId: row.tab_id || null, agent: isShell ? 'shell' : String(row.agent || family),
      name: isShell ? (row.label ? String(row.label) : null) : (row.name ? String(row.name) : null), family,
      title: String(isShell ? (row.label || row.terminal_title_stripped || `Shell · ${dir || paneId}`) : (row.name || row.display_agent || row.terminal_title_stripped || row.agent || paneId)).trim(),
      status: isShell ? 'idle' : String(row.agent_status || 'idle'), cwd, revision: Number(row.revision ?? 0),
      completionSeq: isShell ? 0 : Number(row.completion_seq ?? 0), stateChangeSeq: isShell ? 0 : Number(row.state_change_seq ?? 0),
      focused: Boolean(row.focused), agentSession, isShell,
    }
  }
  for (const a of Array.isArray(s.agents) ? s.agents : []) if (a?.pane_id) { seen.add(String(a.pane_id)); out.push(mapRow(a, false)) }
  for (const p of Array.isArray(s.panes) ? s.panes : []) if (p?.pane_id && !seen.has(String(p.pane_id))) out.push(mapRow(p, true))
  return out
}

export async function fetchSnapshot(machine, opts = {}) {
  if (isRemoteMachine(machine) && (machine.enabled === false || !machine.host)) {
    return { ok: false, machine: { id: machine.id || 'remote', label: machine.label || machine.host || 'remote', host: machine.host, user: machine.user, remote: true, online: false, agentCount: 0, error: 'disabled' }, agents: [], workspaces: [] }
  }
  const m = resolveMachine(machine)
  const base = { id: m.id, label: m.label, ...(m.remote ? { host: m.host, user: m.user } : {}), remote: m.remote }
  try {
    const res = await callRpc(m, 'session.snapshot', {}, opts)
    const meta = { machineId: m.id, machineLabel: m.label, remote: m.remote }
    const agents = normalizeSnapshotAgents(res, meta)
    return { ok: true, machine: { ...base, online: true, agentCount: agents.length, error: null }, agents, workspaces: normalizeSnapshotWorkspaces(res, meta) }
  } catch (err) {
    return { ok: false, machine: { ...base, online: false, agentCount: 0, error: String(err?.message ?? err) }, agents: [], workspaces: [] }
  }
}

export async function readVisiblePane(machine, paneId, { lines = 140, source = 'visible', stripAnsi = false, timeoutMs } = {}) {
  const safeSource = source === 'recent' || source === 'visible' || source === 'recent_unwrapped' ? source : 'visible'
  const res = await callRpc(machine, 'pane.read', {
    pane_id: paneId, source: safeSource, lines: Math.min(Math.max(10, Number(lines) || 140), 400),
    strip_ansi: Boolean(stripAnsi), ...(stripAnsi ? {} : { format: 'ansi' }),
  }, { timeoutMs })
  const r = res?.read || res || {}
  return { paneId, text: String(r.text ?? ''), revision: typeof r.revision === 'number' ? r.revision : null, source: String(r.source || safeSource), truncated: Boolean(r.truncated) }
}

export function validateActionPayload({ kind, text, keys }) {
  if (!['prompt', 'answer', 'keys', 'text'].includes(kind)) throw httpErr(`Invalid action kind: ${kind}`, 400)
  if (kind === 'prompt' || kind === 'text' || (kind === 'answer' && typeof text === 'string' && text.length > 0)) {
    const str = String(text ?? '')
    if (kind === 'prompt' && !str.trim()) throw httpErr('Empty action text', 400)
    if (kind === 'text' && str.length === 0) throw httpErr('Empty keyboard text', 400)
    if (Buffer.byteLength(str, 'utf8') > MAX_ACTION_TEXT_BYTES) throw httpErr('Action text exceeds 64KB cap', 413)
  }
  if (kind === 'keys' || (kind === 'answer' && Array.isArray(keys))) {
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > 16) throw httpErr('Invalid keys array', 400)
    for (const k of keys) {
      const s = String(k || '').trim()
      if (!s || !ALLOWED_KEY_RE.test(s)) throw httpErr(`Unsafe key chord: ${s}`, 400)
    }
  }
}

export async function executeAction(machine, { paneId, kind, text, keys, expectRevision, isShell = false }) {
  validateActionPayload({ kind, text, keys })
  const m = resolveMachine(machine)
  if (expectRevision !== undefined && expectRevision !== null) {
    const snap = await fetchSnapshot(m)
    if (!snap.ok) throw httpErr(snap.machine.error || 'Herdr unreachable', 503)
    const target = snap.agents.find((a) => a.paneId === paneId)
    if (!target) throw httpErr(`Pane not found: ${paneId}`, 404)
    if (Number(expectRevision) !== target.revision) throw httpErr('Pane revision changed; refresh and retry', 409, { code: 'revision_conflict', currentRevision: target.revision })
  }
  // Strictly omit `wait` on `agent.prompt` per Herdr v22 schema; shell panes use `pane.send_input`
  if (kind === 'prompt' && isShell) await callRpc(m, 'pane.send_input', { pane_id: paneId, text: String(text), keys: ['enter'] })
  else if (kind === 'prompt') await callRpc(m, 'agent.prompt', { target: paneId, text: String(text) })
  else if (kind === 'text') await callRpc(m, 'pane.send_text', { pane_id: paneId, text: String(text) })
  else if (kind === 'keys') await callRpc(m, 'pane.send_keys', { pane_id: paneId, keys: keys.map((k) => String(k).trim()) })
  else if (Array.isArray(keys) && keys.length > 0) await callRpc(m, 'pane.send_keys', { pane_id: paneId, keys: keys.map((k) => String(k).trim()) })
  else if (text) await callRpc(m, 'pane.send_input', { pane_id: paneId, text: String(text), keys: ['enter'] })
  return { ok: true }
}

export function parseGitDiffOutput({ status = '', numstat = '', patch = '' }) {
  const stats = new Map()
  for (const line of String(numstat || '').split(/\r?\n/)) {
    const p = line.split('\t')
    if (p.length < 3) continue
    const file = p.slice(2).join('\t').trim()
    if (!file) continue
    const cur = stats.get(file) || { added: 0, removed: 0 }
    stats.set(file, { added: cur.added + (p[0] === '-' ? 0 : Number(p[0]) || 0), removed: cur.removed + (p[1] === '-' ? 0 : Number(p[1]) || 0) })
  }
  const files = []
  for (const line of String(status || '').split(/\r?\n/)) {
    if (!line || line.length < 4) continue
    const code = line.slice(0, 2).trim() || 'M'
    let file = line.slice(3).trim()
    if (file.includes(' -> ')) file = file.split(' -> ').pop().trim()
    if (!file) continue
    const c = stats.get(file) || { added: 0, removed: 0 }
    files.push({ path: file, status: code, added: c.added, removed: c.removed })
  }
  const rawPatch = String(patch || '')
  return { files, patch: rawPatch.slice(0, MAX_PATCH_BYTES), truncated: rawPatch.length > MAX_PATCH_BYTES }
}

const gitCacheKey = (m, cwd) => `${m?.remote ? `ssh:${m.id}` : 'local'}::${cwd}`
const prCacheKey = (m, cwd, branch) => `${gitCacheKey(m, cwd)}::${branch}`
function summaryFromDiff(branch, files) {
  let added = 0, removed = 0
  for (const f of files || []) { added += Number(f.added) || 0; removed += Number(f.removed) || 0 }
  return { branch: String(branch || ''), changedCount: (files || []).length, added, removed }
}
function cacheGitSummary(m, cwd, value, files = []) {
  if (gitSummaryCache.size >= 64) gitSummaryCache.delete(gitSummaryCache.keys().next().value)
  const paths = Array.isArray(files) ? files.map((f) => (typeof f === 'string' ? f : f?.path)).filter(Boolean).slice(0, 200) : []
  gitSummaryCache.set(gitCacheKey(m, cwd), { at: Date.now(), value, files: paths, pending: null })
}
function normalizePr(raw) {
  if (!raw || typeof raw !== 'object') return null
  const url = typeof raw.url === 'string' ? raw.url.trim() : '', num = Number(raw.number)
  if (!url && (!Number.isFinite(num) || num <= 0)) return null
  return {
    number: Number.isFinite(num) && num > 0 ? num : null, url,
    state: String(raw.state || (raw.isDraft ? 'DRAFT' : 'OPEN')).toUpperCase(),
    title: String(raw.title || ''), isDraft: Boolean(raw.isDraft),
  }
}
function cachePrStatus(m, cwd, branch, value) {
  if (!cwd || !branch) return
  if (prStatusCache.size >= 64) prStatusCache.delete(prStatusCache.keys().next().value)
  prStatusCache.set(prCacheKey(m, cwd, branch), { at: Date.now(), value, pending: null })
}

export function invalidateGitSummaryCache(cwd, machine = null) {
  if (!cwd) { gitSummaryCache.clear(); return }
  if (machine) { try { gitSummaryCache.delete(gitCacheKey(resolveMachine(machine), cwd)); return } catch {} }
  const suffix = `::${cwd}`
  for (const k of [...gitSummaryCache.keys()]) if (k.endsWith(suffix)) gitSummaryCache.delete(k)
}

export function invalidatePrStatusCache(cwd, machine = null) {
  if (!cwd) { prStatusCache.clear(); return }
  if (machine) {
    try {
      const prefix = `${gitCacheKey(resolveMachine(machine), cwd)}::`
      for (const k of [...prStatusCache.keys()]) if (k.startsWith(prefix)) prStatusCache.delete(k)
      return
    } catch {}
  }
  const token = `::${cwd}::`
  for (const k of [...prStatusCache.keys()]) if (k.includes(token)) prStatusCache.delete(k)
}

export function validateRelativeGitFile(cwd, file) {
  if (typeof file !== 'string') throw httpErr('File path must be a non-empty relative string', 400, { code: 'invalid_path' })
  const raw = file.trim()
  if (!raw || raw.includes('\0') || raw.includes('..') || raw.includes('\\') || path.isAbsolute(raw) || raw.startsWith('/') || raw.startsWith('-') || /^[a-zA-Z]:/.test(raw)) {
    throw httpErr('Invalid relative git file path', 400, { code: 'invalid_path' })
  }
  const norm = path.posix.normalize(raw).replace(/^\.\//, '')
  if (!norm || norm === '.' || norm.startsWith('..') || norm.startsWith('/') || norm.includes('..')) {
    throw httpErr('Invalid relative git file path', 400, { code: 'invalid_path' })
  }
  if (cwd) {
    const baseReal = fs.existsSync(cwd) ? fs.realpathSync(cwd) : path.resolve(cwd)
    const abs = path.resolve(baseReal, norm)
    if (abs !== baseReal && !abs.startsWith(baseReal + path.sep)) throw httpErr('File path escapes repository root', 400, { code: 'invalid_path' })
    try {
      if (fs.lstatSync(abs).isSymbolicLink()) {
        const target = path.resolve(path.dirname(abs), fs.readlinkSync(abs))
        if (target !== baseReal && !target.startsWith(baseReal + path.sep)) throw httpErr('File symlink escapes repository root', 400, { code: 'invalid_path' })
      }
    } catch (err) { if (err?.statusCode) throw err }
    let probe = abs
    while (probe && probe !== baseReal && !fs.existsSync(probe)) { const parent = path.dirname(probe); if (parent === probe) break; probe = parent }
    if (probe && fs.existsSync(probe)) {
      const real = fs.realpathSync(probe)
      if (real !== baseReal && !real.startsWith(baseReal + path.sep)) throw httpErr('File symlink escapes repository root', 400, { code: 'invalid_path' })
    }
  }
  return norm
}

const runGitLocal = (cwd, args, t = 3500) => execFileAsync('git', ['-C', cwd, ...args], { timeout: t, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8', shell: false })
const runGhLocal = (cwd, args, t = 4000) => execFileAsync('gh', args, { cwd, timeout: t, maxBuffer: 1024 * 1024, encoding: 'utf8', shell: false })

export async function readPrStatus(machine, cwd, branch, { force = false } = {}) {
  const br = String(branch || '').trim()
  if (!cwd || !br || br === 'HEAD') return null
  let m
  try { m = resolveMachine(machine) } catch { return null }
  const key = prCacheKey(m, cwd, br), now = Date.now(), cached = prStatusCache.get(key)
  if (!force && cached) {
    if (cached.value !== undefined && (now - cached.at) < PR_STATUS_TTL_MS) return cached.value
    if (cached.pending) return cached.pending
  }
  if (!m.remote && !fs.existsSync(cwd)) { cachePrStatus(m, cwd, br, null); return null }
  const pending = (async () => {
    try {
      const raw = m.remote
        ? await runSshWithStdin(m, ['python3', '-c', REMOTE_PR_PY], JSON.stringify({ cwd }), 4500)
        : (await runGhLocal(cwd, ['pr', 'view', '--json', 'number,url,state,title,isDraft'], 3500)).stdout
      const pr = raw?.trim() ? normalizePr(JSON.parse(raw.trim())) : null
      cachePrStatus(m, cwd, br, pr)
      return pr
    } catch { cachePrStatus(m, cwd, br, null); return null }
  })()
  prStatusCache.set(key, { at: cached?.at || 0, value: cached?.value, pending })
  return pending
}

function getPrStatusNonBlocking(m, cwd, branch) {
  const br = String(branch || '').trim()
  if (!cwd || !br || br === 'HEAD') return null
  const cached = prStatusCache.get(prCacheKey(m, cwd, br))
  if (cached && cached.value !== undefined && (Date.now() - cached.at) < PR_STATUS_TTL_MS) return cached.value
  if (!cached?.pending) void readPrStatus(m, cwd, br).catch(() => {})
  return cached?.value ?? null
}

function withCachedPr(m, cwd, summary) {
  if (!summary) return null
  const pr = getPrStatusNonBlocking(m, cwd, summary.branch)
  return pr ? { ...summary, pr } : summary
}

export function getCachedGitSummary(machine, cwd) {
  if (!cwd) return null
  let m
  try { m = resolveMachine(machine) } catch { return null }
  const cached = gitSummaryCache.get(gitCacheKey(m, cwd))
  if ((!cached || (Date.now() - cached.at) >= GIT_SUMMARY_TTL_MS) && !cached?.pending) {
    void readGitSummary(m, cwd).catch(() => {})
  }
  return cached?.value ? withCachedPr(m, cwd, cached.value) : null
}

export function getCachedGitFiles(machine, cwd) {
  if (!cwd) return []
  let m
  try { m = resolveMachine(machine) } catch { return [] }
  const cached = gitSummaryCache.get(gitCacheKey(m, cwd))
  return Array.isArray(cached?.files) ? [...cached.files] : []
}

async function readLocalGitStatus(cwd, t = 2500) {
  const safeGit = (args, ms = t) => runGitLocal(cwd, args, ms).catch(() => ({ stdout: '' }))
  const [br, st, ns, nsc] = await Promise.all([safeGit(['rev-parse', '--abbrev-ref', 'HEAD']), safeGit(['status', '--porcelain=v1', '-uall']), safeGit(['diff', '--numstat']), safeGit(['diff', '--cached', '--numstat'])])
  return { branch: br.stdout.trim(), status: st.stdout, numstat: `${ns.stdout}\n${nsc.stdout}` }
}

export async function readGitSummary(machine, cwd, { force = false } = {}) {
  if (!cwd) return null
  let m
  try { m = resolveMachine(machine) } catch { return null }
  const key = gitCacheKey(m, cwd), now = Date.now(), cached = gitSummaryCache.get(key)
  if (!force && cached) {
    if (cached.value !== undefined && (now - cached.at) < GIT_SUMMARY_TTL_MS) return withCachedPr(m, cwd, cached.value)
    if (cached.pending) return cached.pending
  }
  if (!m.remote && !fs.existsSync(cwd)) { cacheGitSummary(m, cwd, null, []); return null }
  const pending = (async () => {
    try {
      const raw = m.remote
        ? JSON.parse(await runSshWithStdin(m, ['python3', '-c', REMOTE_DIFF_PY], JSON.stringify({ cwd, file: '' }), 4000))
        : await readLocalGitStatus(cwd, 1500)
      const parsed = parseGitDiffOutput(raw)
      const value = summaryFromDiff(raw.branch, parsed.files)
      cacheGitSummary(m, cwd, value, parsed.files)
      return withCachedPr(m, cwd, value)
    } catch { cacheGitSummary(m, cwd, null, []); return null }
  })()
  gitSummaryCache.set(key, { at: cached?.at || 0, value: cached?.value, files: cached?.files || [], pending })
  return pending
}

export async function readGitDiff(machine, cwd, file = '') {
  const empty = { ok: true, cwd: cwd || '', branch: '', files: [], patch: '', truncated: false, stagedOnly: false, clean: true, pr: null }
  if (!cwd) return empty
  let m
  try { m = resolveMachine(machine) } catch (err) { return { ...empty, ok: false, transportError: String(err.message) } }
  if (m.remote) {
    try {
      const raw = JSON.parse(await runSshWithStdin(m, ['python3', '-c', REMOTE_DIFF_PY], JSON.stringify({ cwd, file }), SSH_TIMEOUT_MS))
      const parsed = parseGitDiffOutput(raw), br = raw.branch || ''
      cacheGitSummary(m, cwd, summaryFromDiff(br, parsed.files), parsed.files)
      return { ok: true, cwd, branch: br, stagedOnly: Boolean(raw.stagedOnly), clean: parsed.files.length === 0, pr: getPrStatusNonBlocking(m, cwd, br), ...parsed }
    } catch (err) { return { ...empty, ok: false, transportError: String(err?.message ?? err) } }
  }
  if (!fs.existsSync(cwd)) return empty
  try {
    const raw = await readLocalGitStatus(cwd, 3500)
    let patch = '', stagedOnly = false
    if (file) {
      const safe = String(file).replace(/^\.\/+/, '')
      if (!safe.includes('\0') && !safe.includes('..')) {
        patch = (await runGitLocal(cwd, ['diff', '--', safe], 4000).catch(() => ({ stdout: '' }))).stdout || ''
        if (!patch) { patch = (await runGitLocal(cwd, ['diff', '--cached', '--', safe], 4000).catch(() => ({ stdout: '' }))).stdout || ''; stagedOnly = Boolean(patch) }
      }
    }
    const parsed = parseGitDiffOutput({ ...raw, patch })
    cacheGitSummary(m, cwd, summaryFromDiff(raw.branch, parsed.files), parsed.files)
    return { ok: true, cwd, branch: raw.branch, stagedOnly, clean: parsed.files.length === 0, pr: getPrStatusNonBlocking(m, cwd, raw.branch), ...parsed }
  } catch { return empty }
}

function judgeFilePriority(filePath) {
  const p = String(filePath || ''), base = path.posix.basename(p)
  if (/^(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|client\.js)$/.test(base) || /\.(?:lock|lockb|min\.js)$/.test(base)) return 3
  if (/^(?:docs|site)\//.test(p) || /\.(?:md|txt)$/i.test(base)) return 2
  return (/^(?:server|shared|src|client|lib|app|bin|scripts)\//.test(p) || /\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|cpp|h|sh|json|ya?ml|toml)$/i.test(base)) ? 0 : 1
}

export async function readFullGitDiffForJudge(machine, cwd, { maxBytes = 64 * 1024 } = {}) {
  const meta = await readGitDiff(machine, cwd, ''), m = resolveMachine(machine)
  const sorted = [...(meta.files || [])].sort((a, b) => judgeFilePriority(a.path) - judgeFilePriority(b.path) || a.path.localeCompare(b.path))
  const cwdReal = !m.remote && cwd && fs.existsSync(cwd) ? fs.realpathSync(cwd) : ''
  let diffText = '', diffBytes = 0, diffTruncated = false
  for (const f of m.remote ? sorted.slice(0, 12) : sorted) {
    if (diffBytes >= maxBytes) { diffTruncated = true; break }
    let chunk = ''
    if (m.remote) chunk = (await readGitDiff(m, cwd, f.path)).patch || ''
    else {
      const safe = String(f.path || '').replace(/^\.\/+/, '')
      if (!safe || safe.includes('\0') || safe.includes('..')) continue
      chunk = (await runGitLocal(cwd, ['diff', '--', safe], 4000).catch(() => ({ stdout: '' }))).stdout || (await runGitLocal(cwd, ['diff', '--cached', '--', safe], 4000).catch(() => ({ stdout: '' }))).stdout || ''
      if (!chunk && cwdReal && (f.status === '??' || f.status === 'A')) {
        try {
          const real = fs.realpathSync(path.resolve(cwdReal, safe)), st = fs.statSync(real)
          if (real.startsWith(cwdReal + path.sep) && st.isFile() && st.size <= maxBytes) {
            const body = fs.readFileSync(real, 'utf8')
            if (!body.includes('\0')) chunk = `diff --git a/${safe} b/${safe}\nnew file\n--- /dev/null\n+++ b/${safe}\n${body.split('\n').map((l) => `+${l}`).join('\n')}\n`
          }
        } catch {}
      }
    }
    if (!chunk) continue
    const sep = diffText ? '\n' : '', addBytes = Buffer.byteLength(sep + chunk, 'utf8')
    if (diffBytes + addBytes > maxBytes) {
      const remain = Math.max(0, maxBytes - diffBytes)
      if (remain > 0) { diffText += Buffer.from(sep + chunk, 'utf8').subarray(0, remain).toString('utf8'); diffBytes = Buffer.byteLength(diffText, 'utf8') }
      diffTruncated = true; break
    }
    diffText += sep + chunk; diffBytes += addBytes
  }
  return { branch: meta.branch || '', files: sorted, diffText, diffBytes, diffTruncated }
}

export async function openLocalIde(cwd, ide) {
  const cleanIde = String(ide || '').trim().toLowerCase()
  if (!ALLOWED_IDES.includes(cleanIde)) throw httpErr(`Unsupported IDE: ${cleanIde || 'empty'}`, 400, { code: 'invalid_ide' })
  if (!cwd || typeof cwd !== 'string' || !fs.existsSync(cwd)) throw httpErr('Working directory not found', 404, { code: 'cwd_not_found' })
  const realCwd = fs.realpathSync(cwd)
  if (!fs.statSync(realCwd).isDirectory()) throw httpErr('Target path is not a directory', 404, { code: 'cwd_not_found' })
  try { await execFileAsync(cleanIde, [realCwd], { shell: false, timeout: 5000, encoding: 'utf8' }) }
  catch (err) {
    if (err?.code === 'ENOENT') throw httpErr(`未检测到 ${cleanIde} CLI，请先安装并加入 PATH`, 400, { code: 'ide_not_installed' })
    throw httpErr(String(err?.stderr || err?.message || `打开 ${cleanIde} 失败`).trim().slice(0, 220), 400, { code: 'ide_open_failed' })
  }
  return { ok: true, ide: cleanIde, cwd: realCwd }
}

async function localPushAndPr(m, cwd, branch, { title = '', body = '', base = '', draft = false, fallbackTitle = '' }) {
  try {
    await runGitLocal(cwd, ['push', '-u', 'origin', 'HEAD'], 25_000)
  } catch (err) {
    throw httpErr((err?.stderr || err?.stdout || err?.message || 'git push failed').trim().slice(0, 280), 400, { code: 'git_push_failed' })
  }
  const existing = await readPrStatus(m, cwd, branch, { force: true })
  if (existing) { invalidateGitSummaryCache(cwd, m); return { pr: existing, created: false } }
  const prTitle = title || fallbackTitle || (await runGitLocal(cwd, ['log', '-1', '--pretty=%s'], 3000).catch(() => ({ stdout: '' }))).stdout.trim() || branch
  const args = ['pr', 'create', '--title', prTitle, '--body', body]
  if (base) args.push('--base', base)
  if (draft) args.push('--draft')
  let createOut = ''
  try {
    const res = await runGhLocal(cwd, args, 25_000)
    createOut = (res.stdout || '').trim()
  } catch (err) {
    throw httpErr((err?.stderr || err?.stdout || err?.message || 'gh pr create failed').trim().slice(0, 280), 400, { code: 'gh_pr_failed' })
  }
  let pr = await readPrStatus(m, cwd, branch, { force: true })
  if (!pr) {
    const urlMatch = createOut.match(/https?:\/\/\S+/)
    const url = urlMatch ? urlMatch[0] : ''
    const numMatch = url.match(/\/pull\/(\d+)/)
    pr = normalizePr({ number: numMatch ? Number(numMatch[1]) : null, url, state: draft ? 'DRAFT' : 'OPEN', title: prTitle, isDraft: Boolean(draft) })
    cachePrStatus(m, cwd, branch, pr)
  }
  invalidateGitSummaryCache(cwd, m)
  return { pr, created: true }
}

export async function executeGitAction(machine, { cwd, action, message = '', file = '', title = '', body = '', base = '', draft = false, confirmed = false } = {}) {
  if (!cwd || typeof cwd !== 'string') throw httpErr('Missing working directory', 400)
  const m = resolveMachine(machine)
  if (!ALLOWED_GIT_ACTIONS.includes(action)) throw httpErr(`Unsupported git action: ${action}`, 400, { code: 'invalid_action' })
  if ((action === 'push' || action === 'create-pr' || action === 'commit-push-pr') && confirmed !== true) {
    throw httpErr(`执行 ${action} 需要显式二次确认（confirmed: true）`, 400, { code: 'confirmation_required' })
  }
  let msg = '', rel = ''
  const cleanTitle = String(title ?? '').trim(), cleanBody = String(body ?? ''), cleanBase = String(base ?? '').trim()
  if (cleanTitle.includes('\0') || cleanBody.includes('\0') || cleanBase.includes('\0')) throw httpErr('Invalid PR text input', 400, { code: 'invalid_input' })
  if (cleanBase && (/^-/.test(cleanBase) || /\s/.test(cleanBase))) throw httpErr('Invalid base branch ref', 400, { code: 'invalid_base_ref' })
  if (action === 'commit' || (action === 'commit-push-pr' && String(message ?? '').trim())) {
    msg = String(message ?? '').trim()
    if (!msg) throw httpErr('Commit message cannot be empty', 400, { code: 'empty_commit_message' })
    if (msg.includes('\0') || Buffer.byteLength(msg, 'utf8') > MAX_COMMIT_MSG_BYTES) throw httpErr('Invalid commit message', 400, { code: 'invalid_commit_message' })
  } else if (action === 'revert-file') rel = validateRelativeGitFile(m.remote ? '' : cwd, file)
  if (m.remote) {
    const out = await runSshWithStdin(m, ['python3', '-c', REMOTE_GIT_ACTION_PY], JSON.stringify({ cwd, action, message: msg, file: rel, title: cleanTitle, body: cleanBody, base: cleanBase, draft: Boolean(draft) }), 35_000)
    invalidateGitSummaryCache(cwd, m); invalidatePrStatusCache(cwd, m)
    const parsed = JSON.parse(out.trim().split('\n')[0])
    if (parsed?.pr && parsed?.branch) cachePrStatus(m, cwd, parsed.branch, normalizePr(parsed.pr))
    return parsed
  }
  if (!fs.existsSync(cwd)) throw httpErr('Working directory not found', 404)
  const runGit = (args, t = 10_000) => runGitLocal(cwd, args, t)
  const commitChanges = async () => {
    try {
      await runGit(['add', '-A'])
      const res = await runGit(['commit', '-m', msg])
      const hash = (await runGit(['rev-parse', '--short', 'HEAD'], 2500).catch(() => ({ stdout: '' }))).stdout.trim()
      return { hash, output: (res.stdout || '').trim().slice(0, 400) }
    } catch (err) {
      throw httpErr((err?.stderr || err?.stdout || err?.message || 'git commit failed').trim().slice(0, 240), 400, { code: 'git_commit_failed' })
    }
  }
  if (action === 'commit') {
    const { hash, output } = await commitChanges()
    invalidateGitSummaryCache(cwd, m)
    return { ok: true, action: 'commit', hash, message: msg, output }
  }
  if (action === 'revert-file') {
    let unstaged = false
    try {
      const staged = await runGit(['diff', '--cached', '--name-only', '--', rel], 2500)
      if (staged.stdout.trim()) { await runGit(['restore', '--staged', '--', rel], 6000); unstaged = true }
    } catch {}
    try {
      await runGit(['checkout', '--', rel], 6000)
    } catch (err) {
      if (!unstaged) {
        try { await runGit(['restore', '--staged', '--', rel], 6000); unstaged = true }
        catch { throw httpErr((err?.stderr || err?.stdout || err?.message || 'git checkout failed').trim().slice(0, 240), 400, { code: 'git_revert_failed' }) }
      }
    }
    invalidateGitSummaryCache(cwd, m)
    return { ok: true, action: 'revert-file', file: rel }
  }
  const branch = (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], 3000).catch(() => ({ stdout: '' }))).stdout.trim()
  if (!branch || branch === 'HEAD') throw httpErr('当前处于分离头指针（detached HEAD），请先切换到分支', 400, { code: 'detached_head' })
  if (action === 'push') {
    try {
      const res = await runGit(['push', '-u', 'origin', 'HEAD'], 25_000)
      invalidateGitSummaryCache(cwd, m); invalidatePrStatusCache(cwd, m)
      return { ok: true, action: 'push', branch, output: (res.stdout || res.stderr || '').trim().slice(0, 400) }
    } catch (err) {
      throw httpErr((err?.stderr || err?.stdout || err?.message || 'git push failed').trim().slice(0, 280), 400, { code: 'git_push_failed' })
    }
  }
  let hash = ''
  if (action === 'commit-push-pr' && msg) {
    const dirty = (await runGit(['status', '--porcelain=v1'], 3000).catch(() => ({ stdout: '' }))).stdout.trim()
    if (dirty) hash = (await commitChanges()).hash
  }
  const { pr, created } = await localPushAndPr(m, cwd, branch, { title: cleanTitle, body: cleanBody, base: cleanBase, draft: Boolean(draft), fallbackTitle: msg })
  return { ok: true, action, ...(hash ? { hash } : {}), branch, pr, created }
}

export async function removeWorktree(machine, { workspaceId, path: checkoutPath = '', force = false } = {}) {
  const m = resolveMachine(machine)
  const id = String(workspaceId || '').trim()
  if (!id) throw httpErr('Missing workspaceId for worktree removal', 400, { code: 'invalid_workspace_id' })
  if (!m.remote && checkoutPath) {
    try {
      const dotGit = path.join(path.resolve(checkoutPath), '.git')
      if (fs.existsSync(dotGit) && fs.lstatSync(dotGit).isDirectory()) {
        throw httpErr('拒绝删除主仓库目录，仅允许移除独立 Worktree', 400, { code: 'main_repo_protected' })
      }
    } catch (err) { if (err?.statusCode) throw err }
  }
  await callRpc(m, 'worktree.remove', { workspace_id: id, ...(force ? { force: true } : {}) }, { timeoutMs: 15_000 })
  return { ok: true, workspaceId: id }
}

export function normalizeIntegrationItem(x) {
  if (!x || typeof x !== 'object') return null
  const id = String(x.label || x.id || x.name || x.target || '').trim().toLowerCase().replace(/_/g, '-')
  if (!ALLOWED_INTEGRATIONS.includes(id)) return null
  const rawState = String(x.state || x.status || 'unknown').trim().toLowerCase()
  return { id, target: x.target ? String(x.target) : id.replace(/-/g, '_'), command: x.command ? String(x.command) : null, available: x.available !== false, status: rawState === 'not installed' ? 'not_installed' : rawState, version: x.version ? String(x.version) : null, path: x.path ? String(x.path) : null }
}

export async function listIntegrations(machine) {
  const m = resolveMachine(machine)
  try {
    const res = await callRpc(m, 'integration.list', {})
    const list = Array.isArray(res?.integrations) ? res.integrations : (Array.isArray(res) ? res : null)
    const norm = list ? list.map(normalizeIntegrationItem).filter(Boolean) : []
    if (norm.length > 0) return norm
  } catch {}
  if (m.remote) return []
  try {
    const { stdout } = await execFileAsync('herdr', ['integration', 'status'], { timeout: 4000, encoding: 'utf8' })
    return stdout.split(/\r?\n/).map((line) => {
      const hit = line.match(/^([a-z0-9-]+)(?:\s+\([^)]+\))?:\s+(current|outdated|not installed)(?:\s+\((v?\d+)\))?(?:\s+\(([^)]+)\))?/i)
      return hit ? normalizeIntegrationItem({ id: hit[1], status: hit[2], version: hit[3], path: hit[4] }) : null
    }).filter(Boolean)
  } catch { return [] }
}

export async function installIntegration(machine, id) {
  const m = resolveMachine(machine)
  const clean = String(id || '').trim().toLowerCase().replace(/_/g, '-')
  if (!ALLOWED_INTEGRATIONS.includes(clean)) throw httpErr(`Unsupported Herdr integration: ${clean}`, 400)
  try {
    const res = await callRpc(m, 'integration.install', { target: clean.replace(/-/g, '_') }, { timeoutMs: 15_000 })
    return { ok: true, id: clean, output: String(res?.message || res?.status || 'installed').slice(0, 400) }
  } catch (err) {
    if (m.remote) throw err
    const { stdout, stderr } = await execFileAsync('herdr', ['integration', 'install', clean], { timeout: 15_000, encoding: 'utf8' })
    return { ok: true, id: clean, output: (stdout || stderr || '').trim().slice(0, 400) }
  }
}

export async function managePane(machine, payload = {}) {
  const m = resolveMachine(machine)
  const { action, paneId, name = '', isAgent = true } = payload
  if (action === 'rename') {
    const clean = String(name || '').trim().slice(0, 64)
    if (!clean) throw httpErr('Name cannot be empty', 400)
    if (isAgent) { try { await callRpc(m, 'agent.rename', { target: paneId, name: clean }); return { ok: true } } catch {} }
    await callRpc(m, 'pane.rename', { pane_id: paneId, label: clean })
    return { ok: true }
  }
  if (action === 'focus') {
    if (m.remote) return { ok: true, remote: true, attachCommand: `herdr --remote ${m.user ? `${m.user}@${m.host}` : m.host}` }
    try { await callRpc(m, 'agent.focus', { target: paneId }) } catch { await callRpc(m, 'pane.focus', { pane_id: paneId }) }
    return { ok: true }
  }
  if (action === 'close-pane') { await callRpc(m, 'pane.close', { pane_id: paneId }); return { ok: true } }
  if (action === 'create' || action === 'create-agent' || action === 'split-spawn') {
    const cleanKind = String(payload.kind || 'agy').toLowerCase()
    if (!ALLOWED_AGENT_KINDS.includes(cleanKind)) throw httpErr(`Unsupported agent kind: ${cleanKind}`, 400)
    const cwdVal = payload.cwd ? (m.remote ? String(payload.cwd) : path.resolve(payload.cwd)) : ''
    const label = String(name || '').trim()
    const steps = []
    let method = 'workspace.create', params = { ...(cwdVal ? { cwd: cwdVal } : {}), ...(label ? { label } : {}), focus: false }, timeoutMs = 10_000
    if (payload.createWorktree) {
      if (!cwdVal || !String(payload.branch || '').trim()) throw httpErr('新建 Worktree 需要提供仓库路径与分支名', 400)
      method = 'worktree.create'; timeoutMs = 15_000
      params = { cwd: cwdVal, branch: String(payload.branch).trim(), ...(String(payload.baseRef || '').trim() ? { base: String(payload.baseRef).trim() } : {}), ...(label ? { label } : {}), focus: false }
    } else if (payload.splitFromPaneId || action === 'split-spawn') {
      method = 'pane.split'
      params = { pane_id: payload.splitFromPaneId || paneId, direction: 'right', ...(cwdVal ? { cwd: cwdVal } : {}), focus: false }
    }
    const created = await callRpc(m, method, params, { timeoutMs })
    const workspaceId = created?.workspace?.workspace_id || created?.workspace_id || payload.workspaceId || null
    const targetPaneId = created?.root_pane?.pane_id || created?.pane?.pane_id || created?.pane_id || null
    const checkoutPath = String(created?.worktree?.checkout_path || created?.workspace?.worktree?.checkout_path || created?.checkout_path || '')
    steps.push({ step: method, ok: true, ...(workspaceId ? { workspaceId } : {}), paneId: targetPaneId })
    if (!targetPaneId) throw httpErr('Herdr 未返回新建窗格 ID', 500)
    let worktreeSetup = null
    if (payload.createWorktree && typeof payload.onWorktreeReady === 'function') {
      try {
        worktreeSetup = await payload.onWorktreeReady({ workspaceId, paneId: targetPaneId, checkoutPath })
      } catch (err) {
        worktreeSetup = { skipped: true, reason: 'setup_error', error: String(err?.message ?? err).slice(0, 220) }
      }
    }
    if (cleanKind === 'shell') return { ok: true, state: 'completed', workspaceId, paneId: targetPaneId, checkoutPath, worktreeSetup, steps }
    const settleMs = Number.isFinite(payload.settleMs) ? Math.max(0, payload.settleMs) : (m.remote ? 500 : 450)
    if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs))
    const agentName = (label || `${cleanKind}-${Date.now().toString(36).slice(-4)}`).replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 32)
    const trustRe = /trust this folder|trust and continue|do you trust|yes,\s*i trust|press enter to continue|enter continue/i
    const trustClaude = /no,\s*exit[\s\S]*yes,\s*i trust|❯\s*no,\s*exit/i
    const exitedUntrusted = /didn't start because this folder isn't trusted/i
    const recoverTrust = async ({ restart = false } = {}) => {
      if (m.remote) return false
      for (let round = 0; round < 2; round += 1) {
        let screen = '', readFailed = false
        try {
          const r = await callRpc(m, 'agent.read', { target: targetPaneId, source: 'visible', lines: 40 })
          screen = JSON.stringify(r || '')
          if (!trustRe.test(screen) && !trustClaude.test(screen) && !exitedUntrusted.test(screen)) {
            const recent = await callRpc(m, 'agent.read', { target: targetPaneId, source: 'recent', lines: 40 }).catch(() => null)
            if (recent) screen = `${screen}\n${JSON.stringify(recent)}`
          }
        } catch { readFailed = true }
        if (readFailed) {
          const pane = await callRpc(m, 'pane.read', { target: targetPaneId, lines: 40 }).catch(() => null)
          screen = JSON.stringify(pane || '')
        }
        if (exitedUntrusted.test(screen)) restart = true
        if (!trustRe.test(screen) && !trustClaude.test(screen) && !restart) return false
        if (trustClaude.test(screen)) await callRpc(m, 'pane.send_keys', { target: targetPaneId, keys: ['down', 'enter'] }).catch(() => callRpc(m, 'agent.send_keys', { target: targetPaneId, keys: ['down', 'enter'] }))
        else if (trustRe.test(screen)) await callRpc(m, 'agent.send_keys', { target: targetPaneId, keys: ['enter'] })
        if (trustRe.test(screen) || trustClaude.test(screen)) await callRpc(m, 'agent.wait', { target: targetPaneId, until: ['idle', 'done'], timeout_ms: 15_000 }, { timeoutMs: 20_000 })
        if (restart) {
          await callRpc(m, 'agent.start', { name: agentName, kind: cleanKind, pane_id: targetPaneId, timeout_ms: 25_000 }, { timeoutMs: 30_000 })
          restart = false
        }
        await new Promise((r) => setTimeout(r, 400))
        return true
      }
      return false
    }
    try {
      await callRpc(m, 'agent.start', { name: agentName, kind: cleanKind, pane_id: targetPaneId, timeout_ms: 25_000 }, { timeoutMs: 30_000 })
      steps.push({ step: 'agent.start', ok: true, agentName, kind: cleanKind })
    } catch (err) {
      steps.push({ step: 'agent.start', ok: false, error: String(err?.message ?? err) })
      try { if (await recoverTrust({ restart: true })) steps.push({ step: 'agent.start.recovered', ok: true }); else throw err } catch (retryErr) { return { ok: false, state: 'partial', workspaceId, paneId: targetPaneId, checkoutPath, worktreeSetup, steps, error: `窗格已创建（${targetPaneId}），但启动 ${cleanKind} 失败：${String(retryErr?.message ?? retryErr)}` } }
    }
    if (payload.initialPrompt && String(payload.initialPrompt).trim()) {
      const promptText = String(payload.initialPrompt).trim()
      const promptTarget = { target: targetPaneId, text: promptText }
      const notReady = (e) => /not an active named agent|launch_pending/i.test(String(e?.message ?? e))
      const sendPrompt = async () => {
        let last
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try { return await callRpc(m, 'agent.prompt', promptTarget, { timeoutMs: 10_000 }) } catch (e) {
            last = e
            if (!notReady(e) || attempt === 2) throw e
            await recoverTrust().catch(() => false)
            await new Promise((r) => setTimeout(r, 350 * (attempt + 1)))
          }
        }
        throw last
      }
      try { await sendPrompt(); steps.push({ step: 'agent.prompt', ok: true }) }
      catch (err) {
        try {
          if (await recoverTrust()) await sendPrompt()
          else await sendPrompt()
          steps.push({ step: 'agent.prompt.retry', ok: true })
        } catch (retryErr) {
          const msg = String(retryErr?.message ?? retryErr)
          steps.push({ step: 'agent.prompt', ok: false, error: msg })
          return { ok: false, state: 'partial', workspaceId, paneId: targetPaneId, checkoutPath, worktreeSetup, agentName, steps, error: `窗格已创建（${targetPaneId}），但下发初始指令失败：${msg}` }
        }
      }
    }
    return { ok: true, state: 'completed', workspaceId, paneId: targetPaneId, checkoutPath, worktreeSetup, agentName, steps }
  }
  throw httpErr(`Unknown Herdr manage action: ${action}`, 400)
}

export async function readRemoteTranscriptTail(machine, remoteFilePath, { maxBytes = 256 * 1024 } = {}) {
  if (!remoteFilePath) return ''
  const m = resolveMachine(machine)
  if (!m.remote) throw httpErr('readRemoteTranscriptTail requires a remote machine', 400)
  return runSshWithStdin(m, ['python3', '-c', REMOTE_TAIL_PY], JSON.stringify({ path: remoteFilePath, maxBytes }), SSH_TIMEOUT_MS)
}

export async function discoverMachines() {
  try {
    const { stdout } = await execFileAsync('herdr', ['machine', 'list'], { timeout: 2500, encoding: 'utf8' })
    return stdout.split(/\r?\n/).map((line) => {
      const p = line.split('\t').map((s) => s.trim())
      if (p.length < 3 || !p[1] || !p[2]) return null
      const idx = p[2].indexOf('@')
      return { id: p[1].toLowerCase().replace(/[^a-z0-9_.-]/g, '-'), label: p[1], host: idx >= 0 ? p[2].slice(idx + 1) : p[2], ...(idx >= 0 ? { user: p[2].slice(0, idx) } : {}), enabled: p[4] !== 'disabled', fromHerdr: true }
    }).filter(Boolean)
  } catch { return [] }
}
