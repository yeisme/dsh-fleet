export const CONNECTION_SECTIONS = Object.freeze([
  { id: 'herdr', label: '本机 Herdr 多 Session', shortLabel: 'Herdr Session' },
  { id: 'ssh', label: '远程 SSH 集群 2.0', shortLabel: 'SSH 集群' },
  { id: 'acp', label: 'ACP 原生协议面板', shortLabel: 'ACP' },
  { id: 'bots', label: 'External Bots 与离屏通知', shortLabel: 'Bots / 通知' },
  { id: 'toolchain', label: '工具链体检与编队蓝图库', shortLabel: '工具链 / 蓝图' },
])

export const PARITY_ITEMS = Object.freeze([
  ['transcript', 'Transcript'],
  ['metrics', 'Metrics'],
  ['git', 'Git'],
  ['files', 'Files'],
  ['worktree', 'Worktree'],
])

export const PARITY_STATES = Object.freeze(['parity', 'degraded', 'unsupported', 'unknown'])

export const DIAGNOSE_STEPS = Object.freeze([
  { id: 'reachability', label: '可达性', reasons: ['dns-failed', 'tcp-timeout'] },
  { id: 'identity', label: '认证与主机密钥', reasons: ['host-key-changed', 'auth-denied'] },
  { id: 'capability', label: '远端能力', reasons: ['no-python3', 'herdr-missing', 'herdr-protocol-mismatch', 'controlpath-unsupported'] },
  { id: 'smoke', label: '数据面冒烟', reasons: ['snapshot-timeout'] },
])

export const DIAGNOSE_HINTS = Object.freeze({
  'dns-failed': '检查主机名或 DNS 配置，确认目标名称能解析后再重试。',
  'tcp-timeout': '检查网络连通性、防火墙和 SSH 端口，确认目标主机正在监听。',
  'host-key-changed': '核对主机指纹并更新受信任的 known_hosts 条目，不能自动接受新指纹。',
  'auth-denied': '检查 SSH 用户、凭据或 agent 转发状态，使用 BatchMode 重新验证。',
  'no-python3': '在远端安装可用的 python3，或选择提供该运行时的主机。',
  'herdr-missing': '在远端安装并启动 herdr，再重新执行能力探测。',
  'herdr-protocol-mismatch': '升级远端 herdr 或选择兼容的协议版本后再连接。',
  'controlpath-unsupported': '关闭复用并使用 direct 传输，或在 SSH 配置中启用可写 ControlPath。',
  'snapshot-timeout': '检查 herdr 会话负载和网络延迟，稍后重试一次快照读取。',
})

export const NOTIFY_EVENTS = Object.freeze(['blocked', 'stalled', 'done', 'conflict', 'offline', 'budget', 'handoff'])
export const NOTIFY_CHANNELS = Object.freeze(['macos', 'herdr', 'feishu', 'webhook'])
export const CAPABILITY_BITS = Object.freeze([
  'history', 'sessions.fts', 'sessions.resume', 'git.mergeTree', 'git.commit', 'pr.gh',
  'pty.agentAttach', 'blueprints', 'batch', 'acp', 'notify.macos', 'notify.herdr',
  'notify.feishu', 'notify.webhook', 'herdr.multiSession', 'ssh.mux',
])

export function normalizeParity(value = {}) {
  return Object.fromEntries(PARITY_ITEMS.map(([key]) => {
    const raw = value?.[key]
    return [key, PARITY_STATES.includes(raw) ? raw : 'unknown']
  }))
}

export function diagnoseHint(reason) {
  return DIAGNOSE_HINTS[reason] || '收集诊断信息后联系管理员。'
}

export function diagnoseStepForReason(reason) {
  return DIAGNOSE_STEPS.find((step) => step.reasons.includes(reason))?.id || null
}

export function requiresConfirmation(payload) {
  return payload?.confirm === true
}

export function writeOnlySecret(value) {
  if (typeof value !== 'string' || value.length === 0) return { hasSecret: false }
  return { hasSecret: true }
}

const PRIVACY_FIELDS = Object.freeze(['event', 'project', 'agent', 'kind', 'status', 'title'])
export function privacyPreview(input = {}) {
  const preview = {}
  for (const key of PRIVACY_FIELDS) {
    if (input[key] !== undefined && input[key] !== null) preview[key] = String(input[key])
  }
  return preview
}

export function privacyPreviewJson(input = {}) {
  return JSON.stringify(privacyPreview(input), null, 2)
}

export function buildSshCommand(target, { controlPath = null } = {}) {
  const args = ['ssh', '-o', 'BatchMode=yes']
  if (controlPath) args.push('-o', `ControlPath=${controlPath}`)
  args.push(String(target || ''))
  return args
}

export function validateBlueprint(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'invalid-blueprint' }
  if (typeof value.name !== 'string' || value.name.trim().length === 0) return { ok: false, reason: 'name-required' }
  if (!Array.isArray(value.members) || value.members.length > 12) return { ok: false, reason: 'members-limit' }
  if (!Array.isArray(value.links)) return { ok: false, reason: 'links-required' }
  if (value.members.some((member) => !member || typeof member.key !== 'string' || typeof member.kind !== 'string')) {
    return { ok: false, reason: 'invalid-member' }
  }
  return { ok: true, value }
}

export function summarizeStatus(items = []) {
  const list = Array.isArray(items) ? items : []
  const offline = list.filter((item) => item?.status === 'offline' || item?.reachable === false).length
  return { total: list.length, offline, label: offline > 0 ? `${offline} 离线` : '全部可用' }
}
