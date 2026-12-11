/**
 * dsh-fleet UI kit · pure formatters (MIT, zero dependencies, safe in node & browser).
 * Every helper is redaction-aware: nothing here returns a raw home path, host prefix or secret.
 */

const HOME_WIN = /[A-Za-z]:\\Users\\[^\\/:*?"<>|\s]+/g
const HOME_NIX = /\/(?:Users|home)\/[^/\s]+/g
const SSH_PREFIX = /(^|\s)[\w.-]+@[\w.-]+:/g
const WT_PREFIX = /^~\/\.herdr\/worktrees\//

/** Collapse whitespace, strip ANSI CSI sequences and trim to `max` code points with an ellipsis. */
export function clampText(text, max = 600) {
  const s = String(text ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  if (!s || max <= 0) return ''
  const chars = Array.from(s)
  return chars.length <= max ? s : `${chars.slice(0, Math.max(0, max - 1)).join('')}…`
}

/** Normalize any path-like string: SSH prefix → `''`, mac/linux/windows home → `~`, backslashes → `/`. */
function normalizePath(p) {
  return String(p ?? '').trim().replace(/\/+$/, '').replace(/^file:\/\//, '').replace(SSH_PREFIX, '$1').replace(HOME_WIN, '~').replace(HOME_NIX, '~').replace(/\\/g, '/')
}

/** Strip `refs/heads/`, `origin/` and detached-HEAD noise, then keep the tail (`…tail`) when longer than `max`. */
export function shortBranch(branch, max = 26) {
  let s = String(branch ?? '').trim().replace(/^refs\/(?:heads|remotes)\//, '').replace(/^origin\//, '')
  s = s.replace(/^\(?(?:HEAD )?detached (?:at|from) ?/, 'detached@').replace(/\)$/, '')
  if (!s) return ''
  const chars = Array.from(s)
  return chars.length <= max ? s : `…${chars.slice(-(max - 1)).join('')}`
}

/**
 * Clean repo/dir label: strips `user@host:`, `/Users/<name>`, `/home/<name>`, `C:\Users\<name>`,
 * and the `~/.herdr/worktrees/` prefix (keeping `<repo>/<lane>`), then returns the basename.
 * Returns `''` for empty input; callers keep the full path for the `title` tooltip.
 */
export function shortCwd(cwd) {
  const s = normalizePath(cwd)
  if (!s) return ''
  const parts = (WT_PREFIX.test(s) ? s.replace(WT_PREFIX, '') : s).split('/').filter(Boolean)
  if (!parts.length) return ''
  return WT_PREFIX.test(s) && parts.length > 1 ? parts.slice(-2).join('/') : parts[parts.length - 1]
}

/** `12s` / `2m 06s` / `1h 04m` — negative, NaN and sub-second inputs render as `0s`. */
export function fmtDuration(ms) {
  const total = Math.floor(Number(ms) / 1000)
  if (!Number.isFinite(total) || total < 0) return '0s'
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60
  const pad = (n) => String(n).padStart(2, '0')
  return h > 0 ? `${h}h ${pad(m)}m` : m > 0 ? `${m}m ${pad(s)}s` : `${s}s`
}

export const isZh = (locale) => /^zh\b/i.test(String(locale ?? '').trim())

/** `刚刚` / `just now` / `3m` / `2h` / `5d` / localized date. Future or invalid timestamps render as "just now". */
export function fmtRelative(ts, locale = 'en', now = Date.now()) {
  const t = Number(ts)
  if (!ts || !Number.isFinite(t)) return ''
  const m = Math.floor(Math.max(0, now - t) / 60_000)
  if (m < 1) return isZh(locale) ? '刚刚' : 'just now'
  if (m < 60) return `${m}m`
  if (m < 1440) return `${Math.floor(m / 60)}h`
  if (m < 43_200) return `${Math.floor(m / 1440)}d`
  try { return new Date(t).toLocaleDateString(isZh(locale) ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' }) } catch { return new Date(t).toISOString().slice(0, 10) }
}

/** `+14 -15 · 3 files` (localized label). All-zero input yields `''`. */
export function fmtDiffStat(added, removed, files, locale = 'en') {
  const a = Math.max(0, Number(added) || 0), r = Math.max(0, Number(removed) || 0), f = Math.max(0, Number(files) || 0)
  const stat = [a > 0 ? `+${a}` : '', r > 0 ? `-${r}` : ''].filter(Boolean).join(' ')
  if (f <= 0) return stat
  const label = isZh(locale) ? `${f} 文件` : `${f} file${f === 1 ? '' : 's'}`
  return stat ? `${stat} · ${label}` : label
}

const NEEDS_YOU = new Set(['waiting', 'waiting_input', 'needs_input', 'approval', 'permission', 'blocked', 'question', 'attention'])
const RUNNING = new Set(['running', 'working', 'thinking', 'busy', 'streaming', 'active'])
const ERROR_STATES = new Set(['error', 'crashed', 'exited', 'failed', 'disconnected'])
export const ATTENTION_RANK = Object.freeze({ approval: 0, error: 1, running: 2, 'unread-done': 3, idle: 4, offline: 5 })

/** Classify one agent (`status`, `hasApprovalPrompt`, `error`, `online`, `completionSeq`) into an attention bucket. */
export function attentionState(agent, seenMap = {}) {
  if (!agent) return 'idle'
  const st = String(agent.status || agent.agent_status || '').toLowerCase()
  if (agent.hasApprovalPrompt || NEEDS_YOU.has(st)) return 'approval'
  if (agent.error || ERROR_STATES.has(st)) return 'error'
  if (agent.offline === true || agent.online === false || agent.machineOnline === false || st === 'offline') return 'offline'
  if (RUNNING.has(st)) return 'running'
  if (agent.unread === true) return 'unread-done'
  const seq = Number(agent.completionSeq ?? agent.completion_seq ?? 0), seen = seenMap?.[agent.uid]
  return seq > 0 && seen !== undefined && seq > Number(seen) ? 'unread-done' : 'idle'
}

/** Numeric priority: lower ranks first (`approval:0, error:1, running:2, unread-done:3, idle:4, offline:5`). */
export const attentionRank = (agent, seenMap) => ATTENTION_RANK[attentionState(agent, seenMap)]

/** Non-mutating stable sort: rank → local before remote → most recent state change → uid. */
export function sortAgentsByAttention(agents = [], seenMap = {}) {
  return (Array.isArray(agents) ? [...agents] : []).sort((a, b) => {
    const d = attentionRank(a, seenMap) - attentionRank(b, seenMap)
    if (d !== 0) return d
    if (Boolean(a?.remote) !== Boolean(b?.remote)) return a?.remote ? 1 : -1
    const sa = Number(a?.stateChangeSeq ?? a?.revision ?? 0), sb = Number(b?.stateChangeSeq ?? b?.revision ?? 0)
    return sa !== sb ? sb - sa : String(a?.uid || '').localeCompare(String(b?.uid || ''))
  })
}

const TOKEN_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private key]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/g, '[token]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[token]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[token]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[token]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[token]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[token]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]'],
  [/\b(token|secret|password|passwd|api[_-]?key|access[_-]?key|authorization|cookie)["']?\s*[:=]\s*["']?[^\s"',;}]{4,}/gi, '$1=[redacted]'],
]
const CREDS_RE = /^(https?:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/i
const URL_RE = /https?:\/\/[^\s<>"'`)]+/g
const ABS_PATH_RE = /(^|[\s(=["'[])((?:\/[A-Za-z0-9._+-]+){2,})/g

/**
 * Strict redaction for anything shown to a human or pasted into chat: PEM blocks, cloud/vendor tokens,
 * JWTs, `Bearer` headers, `key=value` secrets, URL credentials & query strings, SSH host prefixes, home
 * directories and other absolute paths (kept as `…/<basename>` so file names survive). Never throws.
 */
export function redactText(text) {
  let s = String(text ?? '')
  if (!s) return ''
  const urls = []
  s = s.replace(URL_RE, (u) => { urls.push(u.replace(/[?#].*$/, '').replace(CREDS_RE, '$1[credentials]@').slice(0, 120)); return `\u0000${urls.length - 1}\u0000` })
  for (const [re, rep] of TOKEN_PATTERNS) s = s.replace(re, rep)
  s = s.replace(SSH_PREFIX, '$1').replace(HOME_WIN, '~').replace(HOME_NIX, '~')
  s = s.replace(ABS_PATH_RE, (_m, lead, p) => `${lead}…/${p.split('/').filter(Boolean).pop() || ''}`)
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i) => urls[Number(i)] ?? '')
}

const DIGEST_LABELS = {
  en: { title: 'Agent context', state: 'State', engine: 'Engine', branch: 'Branch', repo: 'Repo', machine: 'Machine', approval: 'Approval', diff: 'Diff', screen: 'Last screen', turns: 'Recent turns', pr: 'PR' },
  zh: { title: 'Agent 上下文', state: '状态', engine: '引擎', branch: '分支', repo: '仓库', machine: '主机', approval: '待确认', diff: '改动', screen: '最近屏幕', turns: '最近对话', pr: 'PR' },
}
export const DIGEST_MAX_CHARS = 2400

/**
 * Build a redacted markdown digest (≤ 2,400 chars) of one agent for "Send Digest to Chat".
 * `agent` supplies identity/state, `frame` the live viewport (`screen`, `turns`, `approval`) and `diff` the git summary.
 * Output never contains home paths, SSH prefixes, tokens, credentials or raw secrets.
 */
export function buildAgentContextDigest(agent, frame = null, diff = null, locale = 'en') {
  if (!agent) return ''
  const L = isZh(locale) ? DIGEST_LABELS.zh : DIGEST_LABELS.en, a = agent, f = frame || {}, d = diff || {}
  const cat = attentionState(a), st = String(a.status || '')
  const state = cat === 'running' || cat === 'idle' ? (st || cat) : `${cat}${st && st !== cat ? ` · ${st}` : ''}`
  const lines = [`## ${L.title}: ${redactText(clampText(a.title || a.name || a.display_agent || a.agent || 'Agent', 80))}`]
  const push = (k, v) => { if (v !== '' && v != null) lines.push(`- **${k}**: ${redactText(String(v))}`) }
  push(L.state, state)
  push(L.engine, a.engineLabel || a.display_agent || (a.family && a.family !== 'custom' ? a.family : ''))
  push(L.branch, shortBranch(d.branch || a.branch))
  push(L.repo, shortCwd(a.cwd || d.cwd))
  if (a.remote) push(L.machine, a.machineLabel || a.machineId || 'remote')
  if (f.approval || a.hasApprovalPrompt) {
    const opts = (Array.isArray(f.approval?.options) ? f.approval.options : []).map((o) => (typeof o === 'string' ? o : o?.label || o?.kind || '')).filter(Boolean)
    lines.push(`- **${L.approval}**: ${redactText(clampText(f.approval?.text || f.approval?.prompt || 'pending', 200))}${opts.length ? ` → ${opts.slice(0, 4).map((o) => redactText(o)).join(' / ')}` : ''}`)
  }
  const stat = fmtDiffStat(d.added ?? d.diffSummary?.added, d.removed ?? d.diffSummary?.removed, d.changedCount ?? d.files?.length, locale)
  if (stat) {
    const files = (Array.isArray(d.files) ? d.files : []).map((x) => (typeof x === 'string' ? x : x?.path || x?.file || '')).filter(Boolean).slice(0, 8)
    lines.push(`- **${L.diff}**: ${stat}${files.length ? ` — ${files.join(', ')}` : ''}`)
  }
  if (d.pr?.number) lines.push(`- **${L.pr}**: #${d.pr.number} ${d.pr.state || ''}`.trim())
  const turns = Array.isArray(f.turns) ? f.turns.slice(-3) : []
  if (turns.length) {
    lines.push('', `**${L.turns}**`)
    for (const t of turns) lines.push(`- ${redactText(String(t?.role || t?.kind || t?.speaker || 'turn').slice(0, 12))}: ${redactText(clampText(t?.text || t?.content || t?.summary || '', 240))}`)
  }
  const head = lines.join('\n')
  const screen = redactText(clampText(f.screen || f.tail || '', Math.max(0, DIGEST_MAX_CHARS - Array.from(head).length - 32)))
  if (screen) lines.push('', `**${L.screen}**`, '```', screen, '```')
  return clampText(lines.join('\n'), DIGEST_MAX_CHARS)
}
