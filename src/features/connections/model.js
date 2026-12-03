/** 「节点与引擎」的分区，顺序即侧栏顺序：先看机器，再看引擎，然后是工作区，最后是工具链。 */
export const CONNECTION_SECTIONS = Object.freeze([
  { id: 'nodes', label: '节点', shortLabel: '节点' },
  { id: 'acp', label: 'ACP 引擎', shortLabel: 'ACP 引擎' },
  { id: 'workspace-sync', label: '工作区与标签', shortLabel: '工作区与标签' },
  { id: 'toolchain', label: '工具链与蓝图', shortLabel: '工具链与蓝图' },
])

/** 旧入口名（ssh / herdr / bots）到现有分区的映射，让深链和快捷面板不失效。 */
export const SECTION_ALIASES = Object.freeze({ ssh: 'nodes', herdr: 'nodes', bots: 'acp' })

/** extraIds：调用方追加的分区 id（见 normalizeExtraSections），同样可以作为深链目标。 */
export function normalizeSection(value, fallback = 'nodes', extraIds = []) {
  const raw = String(value ?? '').trim()
  const mapped = SECTION_ALIASES[raw] ?? raw
  if (CONNECTION_SECTIONS.some((item) => item.id === mapped)) return mapped
  return Array.isArray(extraIds) && extraIds.includes(mapped) ? mapped : fallback
}

/**
 * 调用方可以在内置分区之后追加自己的分区：{ id, title, icon?, badge?, render }。
 * 缺 id / title / render、或 id 与内置分区或前面的追加分区重复的条目会被丢掉，保证侧栏里每个 id 唯一。
 */
export function normalizeExtraSections(list) {
  const seen = new Set(CONNECTION_SECTIONS.map((item) => item.id))
  const out = []
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    if (!id || !title || typeof item.render !== 'function' || seen.has(id)) continue
    seen.add(id)
    const iconType = typeof item.icon
    out.push({
      id,
      title,
      icon: iconType === 'function' || (iconType === 'object' && item.icon !== null) ? item.icon : null,
      badge: item.badge === undefined || item.badge === null || item.badge === '' ? null : item.badge,
      render: item.render,
    })
  }
  return out
}

const DEV_MODE_STORAGE_KEY = 'dsh-fleet:dev-mode'

/**
 * 开发者控件（运行时诊断卡等）只在 devMode 下出现。
 * 取值顺序与舰队页一致：显式 prop > 全局开关 > localStorage 里的 '1'。
 */
export function isDevModeEnabled(propValue) {
  if (propValue === true) return true
  if (propValue === false) return false
  if (globalThis.__DSH_FLEET_DEV_MODE__ === true) return true
  try {
    return globalThis.localStorage?.getItem?.(DEV_MODE_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * SDK 的 domain 门面对每个方法都生成了函数，适配器没实现时只会在调用时返回 501。
 * 想知道「这个动作到底有没有」，要看适配器本身；没有适配器（测试替身）时再退回看 domain。
 */
export function hasClientMethod(client, domain, name) {
  const adapter = client?.adapter
  if (adapter && typeof adapter === 'object') return typeof adapter[name] === 'function'
  return typeof client?.[domain]?.[name] === 'function'
}

/** 「刚刚 / 3 分钟前 / 2 小时前 / 3 天前」。时间无效时返回空串。 */
export function formatAgo(at, now = Date.now()) {
  const value = Number(at)
  if (!Number.isFinite(value) || value <= 0) return ''
  const diff = Math.max(0, now - value)
  if (diff < 45_000) return '刚刚'
  const minutes = Math.round(diff / 60_000)
  if (minutes < 60) return `${Math.max(1, minutes)} 分钟前`
  const hours = Math.round(diff / 3_600_000)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.round(diff / 86_400_000)} 天前`
}

/** 把响应里的错误整理成一行可读文案；优先用后端给的 message。 */
export function errorText(source, fallback = '请求失败') {
  if (!source) return fallback
  if (typeof source === 'string') return source || fallback
  const message = source.message ?? source.error?.message ?? (typeof source.error === 'string' ? source.error : '')
  if (typeof message === 'string' && message.trim()) return message.trim()
  if (source.reason === 'unsupported' || source.status === 501) return '当前后端不支持该操作'
  if (typeof source.reason === 'string' && source.reason) return source.reason
  return fallback
}

/**
 * useResource 的状态翻译成界面用的三个值：
 *  - loading：第一次读取还没回来（之后的轮询不再显示骨架）；
 *  - error：响应本身是失败（ok:false），或还没有任何成功数据时读取抛了错；已有数据时的偶发抛错保持安静；
 *  - unsupported：后端没有这个能力（501），由调用方单独说明，不当作错误。
 */
export function resourceState(resource) {
  if (!resource) return { loading: false, error: null, unsupported: false }
  const never = resource.updatedAt === null || resource.updatedAt === undefined
  const data = resource.data
  const failed = Boolean(data && typeof data === 'object' && data.ok === false)
  const unsupported = failed && (data.reason === 'unsupported' || data.status === 501)
  const loading = Boolean(resource.loading) && never
  let error = null
  if (!loading) {
    if (failed && !unsupported) error = errorText(data, '读取失败')
    else if (never && resource.error) error = errorText(resource.error, '读取失败')
  }
  return { loading, error, unsupported }
}

export const BLUEPRINT_ERRORS = Object.freeze({
  'invalid-json': '文件不是合法的 JSON',
  'invalid-blueprint': '蓝图必须是一个对象',
  'name-required': '缺少蓝图名称',
  'members-limit': '成员必须是数组，且不超过 12 个',
  'links-required': '缺少 links 数组',
  'invalid-member': '每个成员都需要 key 和 kind',
})

export function blueprintErrorText(reason) {
  return BLUEPRINT_ERRORS[reason] || String(reason || '未知原因')
}

/** 蓝图预演：没有后端演练接口，所以按蓝图内容在本地列出会创建什么。 */
export function planBlueprint(blueprint) {
  const members = Array.isArray(blueprint?.members) ? blueprint.members : (Array.isArray(blueprint?.steps) ? blueprint.steps : [])
  return {
    name: String(blueprint?.name || blueprint?.id || '未命名蓝图'),
    members: members.map((member, index) => ({
      key: String(member?.key ?? member?.id ?? `member-${index + 1}`),
      kind: String(member?.kind ?? member?.agent ?? member?.engine ?? '未指定'),
      cwd: typeof member?.cwd === 'string' ? member.cwd : '',
    })),
    links: Array.isArray(blueprint?.links) ? blueprint.links.length : 0,
  }
}

/** 工具链体检结果既可能是数组，也可能是 {名称: {...}} 映射；统一成数组。 */
export function normalizeTools(response) {
  const raw = response?.tools
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object') {
    return Object.entries(raw).map(([name, value]) => ({
      id: name,
      name,
      ok: typeof value?.ok === 'boolean' ? value.ok : value?.installed === true,
      version: value?.version ?? null,
    }))
  }
  return []
}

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
