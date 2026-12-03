/**
 * 「ACP 引擎」分区的纯函数：能力探测结果 -> 能力标签，以及运行中会话的显示标题。
 * 探测结果来自 acp.probePreset(presetId)：
 *   { ok, cached, cachedAt, capabilities: { resume, loadSession, list, resumeStrategy } }
 */

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 探测结果里出现的能力。title 写协议里的原名，正文只用中文。 */
const CAPABILITY_CHIPS = Object.freeze([
  { key: 'resume', label: '可续聊', title: 'session/resume：从原会话 ID 直接续上' },
  { key: 'load', label: '可回放', title: 'session/load：加载并回放历史消息' },
  { key: 'list', label: '可列出', title: 'session/list：引擎自己能列出历史会话' },
])

const PROBE_FAILURES = Object.freeze({
  'cli-not-found': '没有找到这个引擎的命令，请先安装或检查 PATH。',
  'auth-required': '引擎要求先登录认证，请先在终端完成登录后再探测。',
  timeout: '探测超时，引擎没有在限定时间内响应。',
  'preset-not-found': '找不到这个预设，请刷新后重试。',
})

/**
 * 能力探测结果 -> 界面数据。
 * 没有 resume 也没有 load 时，只能靠摘要续聊，单独给一个「仅摘要续聊」标签。
 */
export function describeProbe(res, now = Date.now()) {
  if (!isObject(res) || res.ok !== true) {
    const reason = typeof res?.reason === 'string' ? res.reason : ''
    const message = PROBE_FAILURES[reason]
      || (typeof res?.message === 'string' && res.message.trim() ? res.message.trim() : '探测失败，请稍后重试。')
    return { ok: false, reason, error: message, chips: [], at: null, cached: false }
  }
  const caps = isObject(res.capabilities) ? res.capabilities : {}
  const enabled = {
    resume: caps.resume === true,
    load: caps.loadSession === true,
    list: caps.list === true,
  }
  const chips = CAPABILITY_CHIPS.filter((chip) => enabled[chip.key])
  if (!enabled.resume && !enabled.load) {
    chips.unshift({ key: 'summary', label: '仅摘要续聊', title: '引擎不支持 resume 与 load，续聊时只带上摘要' })
  }
  const stamp = Number(res.cachedAt)
  return {
    ok: true,
    reason: '',
    error: '',
    chips,
    at: Number.isFinite(stamp) && stamp > 0 ? stamp : now,
    cached: res.cached === true,
  }
}

function lastSegment(path) {
  const clean = String(path ?? '').trim().replace(/[\\/]+$/, '')
  if (!clean || clean === '~') return ''
  return clean.split(/[\\/]/).filter(Boolean).pop() || ''
}

/**
 * 运行中会话的标题：很多会话的 title 只是引擎名（claude、codex……），
 * 这种标题没有区分度，改用工作目录名，引擎名留给旁边的标签。
 */
export function sessionDisplayTitle(session) {
  const title = String(session?.title ?? session?.name ?? '').trim()
  const generic = new Set(
    [session?.presetId, session?.agentKind, session?.kind, session?.agent?.kind, session?.agent?.name, session?.agent, session?.command, session?.label]
      .filter((value) => typeof value === 'string')
      .map((value) => value.trim().toLowerCase()),
  )
  const looksGeneric = !title || generic.has(title.toLowerCase()) || /^(acp|agent)$/i.test(title)
  if (!looksGeneric) return title
  const base = lastSegment(session?.cwd)
  if (base) return base
  return title || String(session?.id ?? session?.paneId ?? session?.sessionId ?? '未命名会话')
}

/** 轮数文案；没有轮数时返回空串（不再显示「0 帧」这类内部计数）。 */
export function formatTurns(session) {
  const turns = Number(session?.turnCount)
  return Number.isFinite(turns) && turns > 0 ? `${turns} 轮对话` : ''
}
