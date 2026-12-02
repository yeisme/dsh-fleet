/**
 * Shared pure pane, engine-classification, status, handoff, and terminal helpers (V19).
 * ZERO React / DOM imports so `node --test` can import directly.
 */
import { isStalled, isUnread } from '../../shared/fleet/attention.js'
import { stripAnsi } from './ansi.js'

export const POLICY_OPTIONS = Object.freeze([
  { value: 'all', label: '全部可写' },
  { value: 'dsh-only', label: '仅 DSH 创建' },
  { value: 'read-only', label: '只读锁定' },
])

export const ENGINE_META = Object.freeze({
  'dsh-native': Object.freeze({ kind: 'dsh-native', label: 'DSH 原生', shortLabel: 'DSH', tone: 'blue' }),
  'dsh-subagent': Object.freeze({ kind: 'dsh-subagent', label: 'DSH 子代理', shortLabel: '子代理', tone: 'teal' }),
  acp: Object.freeze({ kind: 'acp', label: 'ACP', shortLabel: 'ACP', tone: 'teal' }),
  herdr: Object.freeze({ kind: 'herdr', label: 'Herdr', shortLabel: 'Herdr', tone: 'slate' }),
  remote: Object.freeze({ kind: 'remote', label: '远程', shortLabel: '远程', tone: 'amber' }),
  bot: Object.freeze({ kind: 'bot', label: 'Bot', shortLabel: 'Bot', tone: 'emerald' }),
  shell: Object.freeze({ kind: 'shell', label: 'Shell', shortLabel: 'Shell', tone: 'slate' }),
})

export function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots' || pane.runtime === 'bot'))
}

export function machineKeyOf(pane) {
  if (!pane) return 'local'
  if (typeof pane.machine === 'string' && pane.machine.trim() && pane.machine !== 'local') {
    return pane.machine.trim()
  }
  if (typeof pane.id === 'string' && pane.id.startsWith('m:')) {
    const parts = pane.id.split(':')
    if (parts[1]) return parts[1]
  }
  return 'local'
}

export function isRemotePane(pane) {
  return Boolean(pane && (pane.isRemote === true || pane.runtime === 'remote' || machineKeyOf(pane) !== 'local'))
}

export function isDshSubagentPane(pane) {
  if (!pane || typeof pane !== 'object') return false
  if (pane.runtime === 'dsh-subagent' || pane.agent?.kind === 'dsh-subagent') return true
  const isDsh = pane.runtime === 'dsh-native'
    || String(pane.id ?? '').startsWith('dsh:')
    || pane.agent?.session?.source === 'dsh-native'
  return Boolean(isDsh && pane.parentSessionId)
}

export function isDshNativePane(pane) {
  if (!pane || typeof pane !== 'object') return false
  if (isDshSubagentPane(pane)) return false
  return Boolean(
    pane.runtime === 'dsh-native'
    || String(pane.id ?? '').startsWith('dsh:')
    || pane.agent?.kind === 'dsh'
    || pane.agent?.kind === 'dsh-native'
    || pane.agent?.session?.source === 'dsh-native',
  )
}

export function isAcpPane(pane) {
  if (!pane || typeof pane !== 'object') return false
  return Boolean(
    pane.runtime === 'acp'
    || pane.engine === 'acp'
    || pane.source === 'acp'
    || pane.transport === 'acp'
    || String(pane.id ?? '').startsWith('acp:')
    || pane.agent?.kind === 'acp'
    || String(pane.agent?.session?.source ?? '').startsWith('acp'),
  )
}

export function isShellPane(pane) {
  if (!pane) return true
  if (isBotPane(pane) || isDshSubagentPane(pane) || isDshNativePane(pane) || isAcpPane(pane)) return false
  if (pane.runtime === 'herdr' || pane.runtime === 'remote') return false
  if (pane.agent === null || pane.agent === undefined || pane.agent === '') return true
  if (typeof pane.agent === 'object' && !pane.agent.kind && !pane.agent.display && !pane.agent.name) return true
  return false
}

export function engineKindOf(pane) {
  if (!pane || typeof pane !== 'object') return 'shell'
  if (isBotPane(pane)) return 'bot'
  if (isDshSubagentPane(pane)) return 'dsh-subagent'
  if (isDshNativePane(pane)) return 'dsh-native'
  if (isAcpPane(pane)) return 'acp'
  if (isShellPane(pane)) return 'shell'
  if (isRemotePane(pane)) return 'remote'
  return 'herdr'
}

export function engineMetaFor(paneOrKind) {
  const kind = typeof paneOrKind === 'string'
    ? paneOrKind
    : engineKindOf(paneOrKind)
  return ENGINE_META[kind] || ENGINE_META.herdr
}

export function isHerdrPane(pane) {
  const kind = engineKindOf(pane)
  return kind === 'herdr' || kind === 'remote'
}

export function matchesEngineFilter(pane, filterKey = 'all') {
  if (!filterKey || filterKey === 'all') return true
  const kind = engineKindOf(pane)
  if (filterKey === 'dsh' || filterKey === 'dsh-native') {
    return kind === 'dsh-native' || kind === 'dsh-subagent'
  }
  if (filterKey === 'remote') return kind === 'remote' || isRemotePane(pane)
  return kind === filterKey
}

export function dotClassFor(pane, now = Date.now()) {
  if (isShellPane(pane)) return 'dsh-fleet-dot dsh-fleet-dot--shell dsh-fleet-dot--idle'
  if (pane.status === 'blocked') return 'dsh-fleet-dot dsh-fleet-dot--blocked'
  if (pane.status === 'working') {
    return (pane.stalled === true || isStalled(pane, now))
      ? 'dsh-fleet-dot dsh-fleet-dot--stalled'
      : 'dsh-fleet-dot dsh-fleet-dot--working'
  }
  if (pane.status === 'done') return 'dsh-fleet-dot dsh-fleet-dot--done'
  if (pane.status === 'idle') return 'dsh-fleet-dot dsh-fleet-dot--idle'
  return 'dsh-fleet-dot dsh-fleet-dot--unknown'
}

export function statusLabelFor(pane, now = Date.now(), seen = {}) {
  if (isShellPane(pane)) return '终端'
  if (pane.status === 'blocked') return '待审批'
  if (pane.status === 'working') return (pane.stalled === true || isStalled(pane, now)) ? '停滞 >3m' : '运行中'
  if (pane.status === 'done') return isUnread(pane, seen) ? '已完成 · 未读' : '已完成'
  if (pane.status === 'idle') return '空闲'
  return '未识别'
}

export function formatHandoffContext(pane, frames) {
  const recent = (frames ?? [])
    .filter((f) => f && (f.kind === 'text' || f.kind === 'final'))
    .slice(-20)
  const lines = [
    `<外部会话上下文 pane="${pane?.id ?? ''}" agent="${pane?.agent?.kind ?? 'shell'}" cwd="${pane?.cwd ?? ''}">`,
  ]
  for (const f of recent) {
    const role = f.kind === 'final' ? 'assistant' : f.role
    lines.push(`[${role}] ${f.text}`)
  }
  lines.push('</外部会话上下文>')
  const joined = lines.join('\n')
  return joined.length > 8000 ? `${joined.slice(0, 7960)}\n…（已按 8k 字符上限截断）\n</外部会话上下文>` : joined
}

const FLEET_BRIDGE_ID_RE = /^fleet-(herdr|acp)-/i

/**
 * Resolve the DSH native conversation sessionId for any pane/member/id:
 * - DSH native & subagent (`dsh:<sid>` / `runtime: 'dsh-native'|'dsh-subagent'`) -> `<sid>`
 * - Bridged Herdr / ACP sessions -> `fleet-herdr-*` / `fleet-acp-*` (via pane fields or optional bridge lookup)
 * - Direct session IDs -> returned as-is
 */
export function resolveNativeSessionIdForPane(paneOrSessionId, findBridgeSessionId = null) {
  if (!paneOrSessionId) return null

  if (typeof paneOrSessionId === 'string') {
    const raw = paneOrSessionId.trim()
    if (!raw) return null
    if (raw.startsWith('dsh:')) return raw.slice(4).trim() || null
    if (FLEET_BRIDGE_ID_RE.test(raw)) return raw
    if (typeof findBridgeSessionId === 'function') {
      const hit = findBridgeSessionId(raw)
      if (hit) return String(hit).trim()
    }
    if (!raw.includes(':')) return raw
    return null
  }

  if (typeof paneOrSessionId !== 'object') return null
  const pane = paneOrSessionId

  if (isDshNativePane(pane) || isDshSubagentPane(pane)) {
    const direct = String(
      pane.sessionId
      ?? pane.agent?.session?.sessionId
      ?? (typeof pane.id === 'string' && pane.id.startsWith('dsh:') ? pane.id.slice(4) : '')
      ?? '',
    ).trim()
    if (direct) return direct
  }

  const explicitBridge = [pane.bridgeSessionId, pane.sessionId, pane.agent?.session?.sessionId]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .find((v) => FLEET_BRIDGE_ID_RE.test(v))
  if (explicitBridge) return explicitBridge

  const candidatePaneId = String(pane.paneId ?? pane.id ?? '').trim()
  if (candidatePaneId && typeof findBridgeSessionId === 'function') {
    const hit = findBridgeSessionId(candidatePaneId)
    if (hit) return String(hit).trim()
  }

  const fallbackSid = String(pane.sessionId ?? pane.agent?.session?.sessionId ?? '').trim()
  if (fallbackSid && !fallbackSid.includes(':')) return fallbackSid
  return null
}

/**
 * Deduplicate Git branch & worktree labels when they are identical or one contains the other.
 */
export function deduplicateBranchWorktree(branchRaw, worktreeRaw) {
  const b = typeof branchRaw === 'string' ? branchRaw.trim() : ''
  const w = typeof worktreeRaw === 'string' ? worktreeRaw.trim() : ''
  if (!b && !w) return { branch: null, worktree: null, combined: false }
  if (b && !w) return { branch: b, worktree: null, combined: false }
  if (!b && w) return { branch: null, worktree: w, combined: false }
  const bLow = b.toLowerCase()
  const wLow = w.toLowerCase()
  if (bLow === wLow || wLow.includes(bLow) || bLow.includes(wLow)) {
    return { branch: b, worktree: null, combined: true }
  }
  return { branch: b, worktree: w, combined: false }
}

/* ------------------------------------------------------------------- Terminal & compact format helpers */

export function normalizeAnsiForXterm(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return ''
  return raw.replace(/\r?\n/g, '\r\n')
}

export function parseOscColor(value) {
  if (typeof value !== 'string') return undefined
  const rgb = /^rgb:([\da-f]{1,4})\/([\da-f]{1,4})\/([\da-f]{1,4})$/iu.exec(value)
  let channels
  if (rgb !== null) {
    channels = rgb.slice(1)
    if (!channels.every((channel) => channel.length === channels[0].length)) return undefined
  } else {
    if (!/^#(?:[\da-f]{3}){1,4}$/iu.test(value)) return undefined
    const width = (value.length - 1) / 3
    channels = [value.slice(1, width + 1), value.slice(width + 1, 2 * width + 1), value.slice(2 * width + 1)]
  }
  return `#${channels.map((channel) => {
    const n = rgb === null
      ? Number.parseInt(channel.padEnd(2, '0').slice(0, 2), 16)
      : Math.round((Number.parseInt(channel, 16) * 255) / (16 ** channel.length - 1))
    return n.toString(16).padStart(2, '0')
  }).join('')}`
}

const XTERM_ESCAPE_TO_CHORD = Object.freeze({
  '\r': 'enter',
  '\x7f': 'backspace',
  '\x08': 'backspace',
  '\t': 'tab',
  '\x1b[Z': 'shift+tab',
  '\x1b': 'esc',
  '\x1b[A': 'up',
  '\x1bOA': 'up',
  '\x1b[B': 'down',
  '\x1bOB': 'down',
  '\x1b[C': 'right',
  '\x1bOC': 'right',
  '\x1b[D': 'left',
  '\x1bOD': 'left',
  '\x1b[H': 'home',
  '\x1bOH': 'home',
  '\x1b[1~': 'home',
  '\x1b[F': 'end',
  '\x1bOF': 'end',
  '\x1b[4~': 'end',
  '\x1b[5~': 'pageup',
  '\x1b[6~': 'pagedown',
  '\x1b[3~': 'delete',
  ' ': 'space',
})

const XTERM_FOCUS_REPORTS = new Set(['\x1b[I', '\x1b[O'])

export function mapXtermDataToHerdrPayload(data) {
  if (typeof data !== 'string' || data.length === 0) return null
  if (XTERM_FOCUS_REPORTS.has(data)) return null
  if (Object.prototype.hasOwnProperty.call(XTERM_ESCAPE_TO_CHORD, data)) {
    return { type: 'keys', keys: [XTERM_ESCAPE_TO_CHORD[data]] }
  }
  if (data.length === 1) {
    const code = data.charCodeAt(0)
    if (code >= 1 && code <= 26) {
      const letter = String.fromCharCode(96 + code)
      return { type: 'keys', keys: [`ctrl+${letter}`] }
    }
  }
  if (data.startsWith('\x1b[') || data.startsWith('\x1b]')) return null
  return { type: 'text', text: data.replace(/\r\n?/g, '\n') }
}

function isZeroWidthCodePoint(cp) {
  return (
    cp < 0x20
    || (cp >= 0x7F && cp <= 0x9F)
    || (cp >= 0x0300 && cp <= 0x036F)
    || (cp >= 0x1AB0 && cp <= 0x1AFF)
    || (cp >= 0x1DC0 && cp <= 0x1DFF)
    || (cp >= 0x200B && cp <= 0x200F)
    || cp === 0x2060
    || (cp >= 0x20D0 && cp <= 0x20FF)
    || (cp >= 0xFE00 && cp <= 0xFE0F)
    || (cp >= 0xFE20 && cp <= 0xFE2F)
    || cp === 0xFEFF
  )
}

function isFullwidthCodePoint(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115F)
    || cp === 0x2329
    || cp === 0x232A
    || (cp >= 0x2E80 && cp <= 0x303E)
    || (cp >= 0x3041 && cp <= 0x33FF)
    || (cp >= 0x3400 && cp <= 0x4DBF)
    || (cp >= 0x4E00 && cp <= 0xA4CF)
    || (cp >= 0xA960 && cp <= 0xA97C)
    || (cp >= 0xAC00 && cp <= 0xD7A3)
    || (cp >= 0xF900 && cp <= 0xFAFF)
    || (cp >= 0xFE10 && cp <= 0xFE19)
    || (cp >= 0xFE30 && cp <= 0xFE6F)
    || (cp >= 0xFF01 && cp <= 0xFF60)
    || (cp >= 0xFFE0 && cp <= 0xFFE6)
    || (cp >= 0x1B000 && cp <= 0x1B0FF)
    || (cp >= 0x1F300 && cp <= 0x1FAFF)
    || (cp >= 0x20000 && cp <= 0x2FFFD)
    || (cp >= 0x30000 && cp <= 0x3FFFD)
  )
}

export function measureDisplayCols(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  const plain = stripAnsi(text)
  let maxCols = 0
  for (const line of plain.split('\n')) {
    let cols = 0
    for (const ch of line) {
      const cp = ch.codePointAt(0)
      if (cp === undefined) continue
      if (cp === 0x09) cols += 8 - (cols % 8)
      else if (isZeroWidthCodePoint(cp)) continue
      else if (isFullwidthCodePoint(cp)) cols += 2
      else cols += 1
    }
    if (cols > maxCols) maxCols = cols
  }
  return maxCols
}

export function computeAutoFitMetrics({
  containerWidth,
  containerHeight = 0,
  cols,
  rows = 24,
  charAspect = 0.6,
  minFont = 9.5,
  maxFont = 14.5,
} = {}) {
  const safeCols = Number.isFinite(cols) && cols > 0 ? Math.max(1, Math.round(cols)) : 80
  const safeRows = Number.isFinite(rows) && rows > 0 ? Math.max(1, Math.round(rows)) : 24
  const safeAspect = Number.isFinite(charAspect) && charAspect > 0.2 && charAspect < 1.5 ? charAspect : 0.6
  const safeMin = Number.isFinite(minFont) && minFont > 4 ? minFont : 9.5
  const safeMax = Number.isFinite(maxFont) && maxFont >= safeMin ? maxFont : Math.max(safeMin, 14.5)
  const safeW = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 0
  const safeH = Number.isFinite(containerHeight) && containerHeight > 0 ? containerHeight : 0

  if (safeW <= 0) {
    return { fontSize: 12, lineHeight: 1.45, scale: 1, cols: safeCols, rows: safeRows, clipped: false }
  }

  const idealFont = safeW / (safeCols * safeAspect)
  const floored = Math.floor(idealFont * 10) / 10
  const fontSize = Math.max(safeMin, Math.min(safeMax, floored))
  const requiredWidth = fontSize * safeAspect * safeCols
  const clipped = requiredWidth > safeW + 0.5

  let lineHeight = 1.45
  if (safeH > 0 && safeRows > 0) {
    const idealRatio = safeH / (safeRows * fontSize)
    lineHeight = Math.round(Math.max(1.25, Math.min(1.48, idealRatio)) * 100) / 100
  }

  const scale = Math.round((fontSize / 12) * 100) / 100
  return { fontSize, lineHeight, scale, cols: safeCols, rows: safeRows, clipped }
}

export function formatTokensCompact(n) {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) {
    const k = n / 1000
    if (k >= 999.95) return '1M'
    if (k >= 100) return `${Math.round(k)}K`
    return `${k.toFixed(1).replace(/\.0$/, '')}K`
  }
  if (n < 1_000_000_000) {
    const m = n / 1_000_000
    if (m >= 999.95) return '1B'
    if (m >= 100) return `${Math.round(m)}M`
    return `${m.toFixed(1).replace(/\.0$/, '')}M`
  }
  const b = n / 1_000_000_000
  return `${b.toFixed(1).replace(/\.0$/, '')}B`
}

export function formatDurationCompact(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) {
    const sec = ms / 1000
    if (sec >= 59.95) return '1m'
    return `${sec < 10 ? sec.toFixed(1).replace(/\.0$/, '') : Math.round(sec)}s`
  }
  if (ms < 3_600_000) {
    const mins = Math.floor(ms / 60_000)
    const secs = Math.round((ms % 60_000) / 1000)
    if (secs === 60) return mins + 1 >= 60 ? '1h' : `${mins + 1}m`
    return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`
  }
  const hours = Math.floor(ms / 3_600_000)
  const mins = Math.round((ms % 3_600_000) / 60_000)
  if (mins === 60) return `${hours + 1}h`
  return mins === 0 ? `${hours}h` : `${hours}h ${mins}m`
}
