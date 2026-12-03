/**
 * 「节点」分区的纯函数：把 /machines 的真实字段整理成界面要用的行，
 * 整理诊断结果、~/.ssh/config 候选主机，以及本机 Herdr 守护进程的概要。
 * 这里没有 React，也不做网络请求，方便直接用 node:test 覆盖。
 */

const MACHINE_LABEL_RE = /^[a-zA-Z0-9._-]{1,40}$/
const SSH_TARGET_RE = /^[a-zA-Z0-9._@:[\]-]{1,255}$/
const SESSION_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const finiteMs = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null)
const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : '')

/** 把家目录收成 ~，避免把本机用户名摆在界面上。 */
export function displaySocket(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/^\/Users\/[^/]+(?=\/)/, '~').replace(/^\/home\/[^/]+(?=\/)/, '~')
}

/**
 * 机器状态 -> 状态点与文案。
 * 词汇表：已连接 / 连接中 / 离线（连接丢失或主机不可达）；从未连接过的主机显示「未连接」。
 */
export function machineStateMeta(machine) {
  const status = String(machine?.status ?? '').toLowerCase()
  if (status === 'connected') return { key: 'connected', tone: 'ok', label: '已连接' }
  if (status === 'connecting') return { key: 'connecting', tone: 'busy', label: '连接中' }
  if (status === 'degraded') return { key: 'degraded', tone: 'warn', label: '连接不稳定' }
  if (machine?.fleetEnabled === true || machine?.reachable === false) return { key: 'offline', tone: 'warn', label: '离线' }
  return { key: 'idle', tone: 'off', label: '未连接' }
}

/** 单台机器的界面行。无法识别的条目返回 null，由调用方过滤。 */
export function normalizeMachine(raw) {
  if (!isObject(raw)) return null
  const label = text(raw.label) || text(raw.id)
  if (!label) return null
  const state = machineStateMeta(raw)
  return {
    key: label,
    label,
    target: text(raw.target) || label,
    session: text(raw.session),
    discovered: raw.discovered === true,
    fleetEnabled: raw.fleetEnabled === true,
    readOnly: raw.readOnly === true,
    reachable: typeof raw.reachable === 'boolean' ? raw.reachable : null,
    status: String(raw.status ?? ''),
    state,
    connected: state.key === 'connected',
    latencyMs: finiteMs(raw.latencyMs),
    paneCount: Number.isFinite(raw.paneCount) ? raw.paneCount : null,
    transport: text(raw.transport),
    lastError: text(raw.lastError),
  }
}

/** 接受 {machines: [...]}、数组，或空值。 */
export function normalizeMachines(source) {
  const list = Array.isArray(source) ? source : (Array.isArray(source?.machines) ? source.machines : [])
  return list.map(normalizeMachine).filter(Boolean)
}

/** 本机 Herdr 守护进程概要；state 还没到时返回 null（界面显示骨架）。 */
export function summarizeLocalDaemon(state) {
  if (!isObject(state) || !isObject(state.health)) return null
  const health = state.health
  return {
    connected: health.connected === true,
    version: text(health.version),
    protocol: health.protocol ?? state.protocol ?? null,
    socket: text(health.socket),
    error: text(health.error),
    workspaceCount: Array.isArray(state.workspaces) ? state.workspaces.length : 0,
    paneCount: Array.isArray(state.panes) ? state.panes.length : 0,
    agentCount: Number.isFinite(state.counts?.agents) ? state.counts.agents : 0,
  }
}

/* ------------------------------------------------------------------------------------------ 诊断 */

export const DIAGNOSIS_STEP_LABELS = Object.freeze({
  'ssh-reach': 'TCP / SSH 连通性',
  'ssh-auth': 'SSH 免密鉴权',
  'herdr-probe': '远端 Herdr 探测',
  'snapshot-read': '快照读取测试',
})

/** 每一步失败时给用户的下一步建议（后端的 hint 是英文，这里统一成中文）。 */
export const DIAGNOSIS_STEP_HINTS = Object.freeze({
  'ssh-reach': '检查主机是否开机、VPN 或 Tailscale 是否连通，以及 DNS 与 SSH 端口。',
  'ssh-auth': '确认 SSH 密钥已加到目标主机（ssh-copy-id）；主机指纹变化时先在终端里手动 ssh 一次确认。',
  'herdr-probe': '在远端安装并启动 herdr，并确认 ~/.local/bin 在非交互 shell 的 PATH 里。',
  'snapshot-read': '确认远端 herdr 会话正常，且版本支持 api snapshot。',
})

function normalizeStepStatus(step) {
  const raw = String(step?.status ?? '').toLowerCase()
  if (raw === 'pass' || raw === 'ok' || raw === 'passed') return 'pass'
  if (raw === 'skip' || raw === 'skipped') return 'skip'
  if (raw === 'fail' || raw === 'failed' || raw === 'error') return 'fail'
  if (typeof step?.ok === 'boolean') return step.ok ? 'pass' : 'fail'
  return 'skip'
}

/**
 * 诊断结果：后端返回 {ok, label, target, steps:[{id,label,status,durationMs,detail,hint}]}，
 * 离线夹具用 name / latencyMs。没有 steps 数组说明是接口错误而不是诊断结果，返回 null。
 */
export function normalizeDiagnosis(res) {
  if (!isObject(res) || !Array.isArray(res.steps)) return null
  const steps = res.steps.filter(isObject).map((step, index) => {
    const id = text(step.id) || text(step.name) || `step-${index + 1}`
    const status = normalizeStepStatus(step)
    return {
      id,
      label: text(step.label) || DIAGNOSIS_STEP_LABELS[id] || id,
      status,
      durationMs: finiteMs(step.durationMs ?? step.latencyMs),
      detail: text(step.detail),
      hint: status === 'fail' ? (DIAGNOSIS_STEP_HINTS[id] || text(step.hint)) : '',
    }
  })
  const failed = steps.find((step) => step.status === 'fail') ?? null
  return {
    ok: res.ok === true && !failed,
    target: text(res.target),
    durationMs: finiteMs(res.durationMs),
    startedAt: Number.isFinite(res.startedAt) ? res.startedAt : null,
    steps,
    failedStep: failed ? failed.id : null,
  }
}

/* ---------------------------------------------------------------------------- ~/.ssh/config 导入 */

/** 只保留还没有加入的主机；alreadyManaged 由后端按现有机器标出，这里再按 label 兜底。 */
export function normalizeSshConfigHosts(res, existingLabels = []) {
  const known = new Set(existingLabels)
  const hosts = Array.isArray(res?.hosts) ? res.hosts : []
  return hosts
    .filter(isObject)
    .map((host) => {
      const label = text(host.label)
      const detail = [text(host.user), text(host.hostName)].filter(Boolean).join('@')
      return {
        label,
        target: text(host.target) || label,
        detail: detail && host.port ? `${detail}:${host.port}` : detail,
        alreadyManaged: host.alreadyManaged === true || known.has(label),
      }
    })
    .filter((host) => host.label && !host.alreadyManaged)
}

/** 手动添加主机的前端校验；规则与后端一致，后端仍会再校验一次。 */
export function validateNewMachine({ label = '', target = '', session = '' } = {}) {
  const cleanLabel = String(label).trim()
  const cleanTarget = String(target).trim()
  const cleanSession = String(session).trim()
  if (!MACHINE_LABEL_RE.test(cleanLabel)) {
    return { ok: false, field: 'label', message: '名称只能用字母、数字、点、下划线和连字符，长度 1 到 40。' }
  }
  if (cleanLabel.toLowerCase() === 'local') {
    return { ok: false, field: 'label', message: '「local」是本机的保留名称，请换一个。' }
  }
  if (!SSH_TARGET_RE.test(cleanTarget)) {
    return { ok: false, field: 'target', message: 'SSH 目标应形如 user@host 或 ~/.ssh/config 里的别名。' }
  }
  if (cleanSession && !SESSION_NAME_RE.test(cleanSession)) {
    return { ok: false, field: 'session', message: '会话名只能用字母、数字、点、下划线和连字符。' }
  }
  return {
    ok: true,
    payload: {
      label: cleanLabel,
      target: cleanTarget,
      ...(cleanSession ? { session: cleanSession } : {}),
      fleetEnabled: false,
      readOnly: false,
    },
  }
}
