/**
 * Pure JS helpers for V5 SmartComposer, ComposerDock, and Adaptive TUI Engine.
 * ZERO React imports — safe to import directly from `node --test` and browser bundles.
 */
import { stripAnsi } from './ansi.js'

const FLEET_SLASH_COMMANDS = Object.freeze([
  { id: 'fleet:diff', cmd: 'diff', name: 'diff', group: 'fleet', label: '/diff', description: '切换到变更 Diff 视图' },
  { id: 'fleet:tui', cmd: 'tui', name: 'tui', group: 'fleet', label: '/tui', description: '切换到交互 TUI 终端' },
  { id: 'fleet:checks', cmd: 'checks', name: 'checks', group: 'fleet', label: '/checks', description: '查看门禁校验状态' },
  { id: 'fleet:handoff', cmd: 'handoff', name: 'handoff', group: 'fleet', label: '/handoff', description: '打开 Agent / Bot 转交面板' },
  { id: 'fleet:interrupt', cmd: 'interrupt', name: 'interrupt', group: 'fleet', label: '/interrupt', description: '中断当前正在执行的任务' },
  { id: 'fleet:compact', cmd: 'compact', name: 'compact', group: 'fleet', label: '/compact', description: '压缩当前会话上下文' },
])

const NATIVE_SLASH_COMMANDS_BY_KIND = Object.freeze({
  agy: Object.freeze([
    { id: 'native:agy:plan', cmd: 'plan', name: 'plan', group: 'native', label: '/plan', description: '制定分步实施计划' },
    { id: 'native:agy:swarm', cmd: 'swarm', name: 'swarm', group: 'native', label: '/swarm', description: '启动多 Agent 编队协同' },
    { id: 'native:agy:goal', cmd: 'goal', name: 'goal', group: 'native', label: '/goal', description: '设定持续推进目标' },
    { id: 'native:agy:grill-me', cmd: 'grill-me', name: 'grill-me', group: 'native', label: '/grill-me', description: '交互式深入评审方案细节' },
    { id: 'native:agy:compact', cmd: 'compact', name: 'compact', group: 'native', label: '/compact', description: '压缩当前对话上下文' },
  ]),
  claude: Object.freeze([
    { id: 'native:claude:plan', cmd: 'plan', name: 'plan', group: 'native', label: '/plan', description: '进入只读规划模式' },
    { id: 'native:claude:compact', cmd: 'compact', name: 'compact', group: 'native', label: '/compact', description: '压缩对话历史释放上下文' },
    { id: 'native:claude:clear', cmd: 'clear', name: 'clear', group: 'native', label: '/clear', description: '清空当前会话记录' },
    { id: 'native:claude:cost', cmd: 'cost', name: 'cost', group: 'native', label: '/cost', description: '查看本次会话 Token 与费用' },
    { id: 'native:claude:review', cmd: 'review', name: 'review', group: 'native', label: '/review', description: '审查当前代码变更' },
  ]),
  codex: Object.freeze([
    { id: 'native:codex:review', cmd: 'review', name: 'review', group: 'native', label: '/review', description: '审查当前分支与未提交修改' },
    { id: 'native:codex:compact', cmd: 'compact', name: 'compact', group: 'native', label: '/compact', description: '压缩当前上下文窗口' },
    { id: 'native:codex:model', cmd: 'model', name: 'model', group: 'native', label: '/model', description: '切换推理模型与档位' },
    { id: 'native:codex:status', cmd: 'status', name: 'status', group: 'native', label: '/status', description: '查看当前会话与配额状态' },
  ]),
  pi: Object.freeze([
    { id: 'native:pi:compact', cmd: 'compact', name: 'compact', group: 'native', label: '/compact', description: '压缩当前会话上下文' },
    { id: 'native:pi:model', cmd: 'model', name: 'model', group: 'native', label: '/model', description: '切换模型配置' },
    { id: 'native:pi:clear', cmd: 'clear', name: 'clear', group: 'native', label: '/clear', description: '清空当前对话历史' },
  ]),
  default: Object.freeze([
    { id: 'native:default:compact', cmd: 'compact', name: 'compact', group: 'native', label: '/compact', description: '压缩当前会话上下文' },
    { id: 'native:default:clear', cmd: 'clear', name: 'clear', group: 'native', label: '/clear', description: '清空当前对话历史' },
  ]),
})

const PASTE_FOLD_MIN_LINES = 8
const PASTE_FOLD_MIN_CHARS = 600

/**
 * Detect an active `/` slash command trigger at line start (or start of input with optional leading whitespace).
 *
 * @param {string} value
 * @param {number} [cursor]
 * @returns {{ start: number, end: number, query: string } | null}
 */
export function detectSlashTrigger(value, cursor) {
  if (typeof value !== 'string') return null
  const rawCursor = cursor === undefined ? value.length : cursor
  if (typeof rawCursor !== 'number' || !Number.isFinite(rawCursor)) return null
  const safeCursor = Math.max(0, Math.min(Math.floor(rawCursor), value.length))
  const before = value.slice(0, safeCursor)
  const lineStart = before.lastIndexOf('\n') + 1
  const lineBefore = before.slice(lineStart)
  const match = lineBefore.match(/^([ \t]*)\/([^\s/]*)$/)
  if (!match) return null
  const slashIndex = lineStart + match[1].length
  return {
    start: slashIndex,
    end: safeCursor,
    query: match[2],
  }
}

/**
 * Return grouped `{ fleet, native }` slash commands for a given agent kind.
 *
 * @param {string | null | undefined} agentKind
 * @returns {{ fleet: Array<object>, native: Array<object> }}
 */
export function getSlashCommands(agentKind) {
  const normalized = String(agentKind ?? '').trim().toLowerCase()
  const key = normalized === 'antigravity'
    ? 'agy'
    : Object.prototype.hasOwnProperty.call(NATIVE_SLASH_COMMANDS_BY_KIND, normalized)
      ? normalized
      : 'default'
  return {
    fleet: FLEET_SLASH_COMMANDS.map((item) => ({ ...item })),
    native: NATIVE_SLASH_COMMANDS_BY_KIND[key].map((item) => ({ ...item })),
  }
}

/**
 * Subsequence fuzzy match across candidate fields.
 *
 * @param {string} query
 * @param  {...any} fields
 * @returns {boolean}
 */
export function fuzzyMatchFields(query, ...fields) {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return true
  const haystack = fields.filter(Boolean).join(' ').toLowerCase()
  if (haystack.includes(q)) return true
  let qi = 0
  for (let i = 0; i < haystack.length && qi < q.length; i += 1) {
    if (haystack[i] === q[qi]) qi += 1
  }
  return qi === q.length
}

/**
 * Filter grouped slash commands by a query string.
 *
 * @param {string | null | undefined} agentKind
 * @param {string} query
 */
export function filterSlashCommands(agentKind, query = '') {
  const { fleet, native } = getSlashCommands(agentKind)
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return { fleet, native }
  return {
    fleet: fleet.filter((item) => fuzzyMatchFields(q, item.cmd, item.label, item.description)),
    native: native.filter((item) => fuzzyMatchFields(q, item.cmd, item.label, item.description)),
  }
}

/**
 * Detect an active `@<query>` mention trigger at the cursor position.
 * Keeps full backwards compatibility while also recognizing opening punctuation boundaries
 * without false-triggering on email addresses (`user@host`).
 *
 * @param {string} value
 * @param {number} cursor
 * @returns {{ start: number, end: number, query: string } | null}
 */
export function detectMentionTrigger(value, cursor) {
  if (typeof value !== 'string' || typeof cursor !== 'number' || !Number.isFinite(cursor)) return null
  const safeCursor = Math.max(0, Math.min(Math.floor(cursor), value.length))
  const before = value.slice(0, safeCursor)
  const match = before.match(/(^|[\s([（，、])@([^\s@]*)$/)
  if (!match) return null
  const atIndex = safeCursor - match[2].length - 1
  return {
    start: atIndex,
    end: safeCursor,
    query: match[2],
  }
}

function splitFilePath(filePath) {
  const normalized = String(filePath ?? '').replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  if (idx === -1) return { dir: '', name: normalized }
  return {
    dir: normalized.slice(0, idx),
    name: normalized.slice(idx + 1),
  }
}

function scoreFuzzySubsequence(text, query) {
  let qi = 0
  let consecutive = 0
  let maxConsecutive = 0
  let boundaryHits = 0
  let firstMatch = -1

  for (let i = 0; i < text.length && qi < query.length; i += 1) {
    if (text[i] === query[qi]) {
      if (firstMatch === -1) firstMatch = i
      consecutive += 1
      if (consecutive > maxConsecutive) maxConsecutive = consecutive
      if (i === 0 || text[i - 1] === '/' || text[i - 1] === '-' || text[i - 1] === '_' || text[i - 1] === '.') {
        boundaryHits += 1
      }
      qi += 1
    } else {
      consecutive = 0
    }
  }
  if (qi !== query.length) return -1
  const compactness = Math.max(0, 20 - Math.min(20, firstMatch))
  return Math.min(120, 40 + maxConsecutive * 8 + boundaryHits * 6 + compactness)
}

/**
 * Rank workspace files for `@` autocomplete.
 * Priority: modified files first -> basename prefix -> path prefix -> substring -> fuzzy match.
 *
 * @param {Array<string | { path: string, modified?: boolean }>} files
 * @param {string} [query]
 * @returns {Array<{ path: string, dir: string, name: string, modified: boolean, score: number }>}
 */
export function rankMentionFiles(files, query = '') {
  if (!Array.isArray(files) || files.length === 0) return []
  const q = String(query ?? '').trim().toLowerCase()
  const ranked = []

  for (const raw of files) {
    const filePath = typeof raw === 'string' ? raw : raw?.path
    if (typeof filePath !== 'string' || filePath.trim() === '') continue
    const modified = typeof raw === 'object' && raw !== null ? Boolean(raw.modified) : false
    const { dir, name } = splitFilePath(filePath)
    const lowerPath = filePath.toLowerCase()
    const lowerName = name.toLowerCase()

    let matchScore = 0
    if (q === '') {
      matchScore = 100
    } else if (lowerName === q) {
      matchScore = 500
    } else if (lowerName.startsWith(q)) {
      matchScore = 400 - Math.min(50, lowerName.length - q.length)
    } else if (lowerPath.startsWith(q)) {
      matchScore = 300 - Math.min(50, lowerPath.length - q.length)
    } else if (lowerName.includes(q)) {
      matchScore = 220 - Math.min(40, lowerName.indexOf(q))
    } else if (lowerPath.includes(q)) {
      matchScore = 160 - Math.min(40, lowerPath.indexOf(q))
    } else {
      const fuzzy = scoreFuzzySubsequence(lowerPath, q)
      if (fuzzy < 0) continue
      matchScore = fuzzy
    }

    const score = (modified ? 1000 : 0) + matchScore
    ranked.push({ path: filePath, dir, name, modified, score })
  }

  ranked.sort((a, b) => (b.score - a.score) || a.path.localeCompare(b.path))
  return ranked
}

/**
 * Determine whether pasted clipboard text should be folded into a compact paste chip.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function shouldFoldPaste(text) {
  if (typeof text !== 'string' || text.length === 0) return false
  const normalized = text.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n').length
  return lines >= PASTE_FOLD_MIN_LINES || text.length >= PASTE_FOLD_MIN_CHARS
}

/**
 * Produce a concise metadata summary for a folded paste snippet.
 *
 * @param {string} text
 * @returns {{ lines: number, chars: number, preview: string }}
 */
export function summarizePaste(text) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n')
  if (normalized.length === 0) {
    return { lines: 0, chars: 0, preview: '' }
  }
  const split = normalized.split('\n')
  const firstNonEmpty = split.find((line) => line.trim().length > 0) ?? split[0] ?? ''
  const compactLine = firstNonEmpty.trim().replace(/\s+/g, ' ')
  const preview = compactLine.length > 80 ? `${compactLine.slice(0, 79)}…` : compactLine
  return {
    lines: split.length,
    chars: normalized.length,
    preview,
  }
}

function formatChecksContext(pane) {
  const checks = pane?.checks
  if (!checks || checks.gate === 'none') {
    return '<checks gate="none">当前面板暂无门禁校验记录。</checks>'
  }
  const lines = [`<checks gate="${checks.gate}">`]
  for (const step of checks.steps ?? []) {
    lines.push(`- ${step.name}: ${step.status}${step.summary ? ` (${step.summary})` : ''}`)
  }
  if (checks.failure) {
    lines.push(`失败步骤: ${checks.failure.step} — ${checks.failure.reason}`)
    if (checks.failure.excerpt) {
      lines.push(String(checks.failure.excerpt).slice(0, 1600))
    }
  }
  lines.push('</checks>')
  return lines.join('\n')
}

function formatRecentContext(pane, framesData) {
  const recent = (framesData?.frames ?? [])
    .filter((f) => f.kind === 'text' || f.kind === 'final')
    .slice(-10)
  if (recent.length === 0) {
    return `<context pane="${pane?.id ?? ''}">${pane?.summary || '暂无对话摘要'}</context>`
  }
  const lines = [`<context pane="${pane?.id ?? ''}">`]
  for (const f of recent) {
    const role = f.kind === 'final' ? 'assistant' : (f.role || 'assistant')
    const body = String(f.text ?? '').slice(0, 500)
    lines.push(`[${role}] ${body}`)
  }
  lines.push('</context>')
  const joined = lines.join('\n')
  return joined.length > 3600 ? `${joined.slice(0, 3560)}\n…（已截断）\n</context>` : joined
}

async function fetchGitReport(paneId, baseUrl, fetchImpl, preloaded) {
  if (preloaded && typeof preloaded === 'object') return preloaded
  const fetchFn = fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== 'function' || !paneId) return null
  try {
    const res = await fetchFn(`${baseUrl}/plugin/fleet/git?pane=${encodeURIComponent(paneId)}`)
    const json = await res.json().catch(() => null)
    if (!res.ok || !json?.ok) return null
    return json
  } catch {
    return null
  }
}

async function formatDiffChip(paneId, baseUrl, fetchImpl, preloaded) {
  const json = await fetchGitReport(paneId, baseUrl, fetchImpl, preloaded)
  if (!json) {
    return '<diff>请结合当前工作区未提交的 Git 变更进行分析。</diff>'
  }
  if (!json.isGit) {
    return '<diff>当前目录无可用 Git Diff 信息。</diff>'
  }
  const files = (json.files ?? []).map((f) => `${f.status || 'M'} ${f.path || f.file}`).slice(0, 30)
  const rawDiff = typeof json.diff === 'string' ? json.diff : ''
  const excerpt = rawDiff.length > 3500 ? `${rawDiff.slice(0, 3500)}\n…（已截断）` : rawDiff
  const lines = [
    `<diff branch="${json.branch || 'HEAD'}" files="${files.length}">`,
    files.length > 0 ? files.join('\n') : '（工作区干净）',
  ]
  if (excerpt.trim()) lines.push('', excerpt)
  lines.push('</diff>')
  return lines.join('\n')
}

async function formatGitChip(paneId, baseUrl, fetchImpl, preloaded) {
  const json = await fetchGitReport(paneId, baseUrl, fetchImpl, preloaded)
  if (!json) {
    return '<git>请结合当前 Git 分支、最近提交与变更摘要进行分析。</git>'
  }
  if (!json.isGit) {
    return '<git>当前目录不是 Git 仓库。</git>'
  }
  const branch = json.branch || 'HEAD'
  const files = (json.files ?? []).map((f) => `${f.status || 'M'} ${f.path || f.file}`).slice(0, 20)
  const commits = Array.isArray(json.commits) ? json.commits.slice(0, 5) : []
  const stateLabel = files.length === 0 ? 'clean' : `dirty (${files.length} files)`
  const aheadBehind = (typeof json.ahead === 'number' || typeof json.behind === 'number')
    ? ` ahead="${json.ahead ?? 0}" behind="${json.behind ?? 0}"`
    : ''
  const lines = [`<git branch="${branch}" status="${stateLabel}"${aheadBehind}>`]
  if (commits.length > 0) {
    lines.push('最近提交:')
    for (const c of commits) {
      if (typeof c === 'string') {
        lines.push(`- ${c}`)
      } else {
        const sha = String(c.sha || c.hash || '').slice(0, 7)
        const subject = c.subject || c.message || ''
        lines.push(`- ${sha ? `${sha} ` : ''}${subject}`.trim())
      }
    }
  }
  if (files.length > 0) {
    lines.push('变更文件:')
    for (const file of files) lines.push(`- ${file}`)
  } else {
    lines.push('工作区干净，无未提交变更。')
  }
  lines.push('</git>')
  return lines.join('\n')
}

async function formatWorktreeChip(paneId, baseUrl, fetchImpl, preloaded) {
  let worktrees = Array.isArray(preloaded) ? preloaded : null
  if (worktrees === null) {
    const fetchFn = fetchImpl ?? globalThis.fetch
    if (typeof fetchFn === 'function' && paneId) {
      try {
        const res = await fetchFn(`${baseUrl}/plugin/fleet/worktrees?pane=${encodeURIComponent(paneId)}`)
        const json = await res.json().catch(() => null)
        if (res.ok && json?.ok && Array.isArray(json.worktrees)) {
          worktrees = json.worktrees
        }
      } catch {
        worktrees = null
      }
    }
  }
  if (!worktrees) {
    return '<worktrees>请结合当前仓库的 Git Worktree 状态进行分析。</worktrees>'
  }
  if (worktrees.length === 0) {
    return '<worktrees count="0">当前仓库未检测到额外的 Worktree。</worktrees>'
  }
  const lines = [`<worktrees count="${worktrees.length}">`]
  for (const wt of worktrees.slice(0, 20)) {
    const branch = wt.branch || (wt.bare ? 'bare' : 'detached')
    const head = wt.head ? ` @${String(wt.head).slice(0, 7)}` : ''
    lines.push(`- ${wt.path} [${branch}]${head}`)
  }
  lines.push('</worktrees>')
  return lines.join('\n')
}

/**
 * Expand attached context chips (`file`, `agent`, `diff`, `checks`, `context`, `git`, `worktree`, `paste`)
 * and user text into the final prompt payload.
 */
export async function buildExpandedPrompt(text, chips, opts = {}) {
  const {
    pane = null,
    framesData = null,
    baseUrl = '',
    fetchImpl = null,
    gitData = null,
    worktreesData = null,
  } = opts ?? {}

  const trimmed = String(text ?? '').trim()
  if (!Array.isArray(chips) || chips.length === 0) return trimmed

  const prefixBlocks = []
  const fileChips = chips.filter((c) => c?.kind === 'file')
  const agentChips = chips.filter((c) => c?.kind === 'agent')
  const pasteChips = chips.filter((c) => c?.kind === 'paste')
  const ctxChips = chips.filter(
    (c) => c?.kind === 'diff' || c?.kind === 'checks' || c?.kind === 'context' || c?.kind === 'git' || c?.kind === 'worktree',
  )

  if (fileChips.length > 0) {
    const lines = ['<attached_files>']
    for (const fc of fileChips) {
      lines.push(`- ${fc.path}${fc.modified ? ' (modified)' : ''}`)
    }
    lines.push('</attached_files>')
    prefixBlocks.push(lines.join('\n'))
  }

  for (const cc of ctxChips) {
    if (cc.kind === 'diff') {
      prefixBlocks.push(await formatDiffChip(pane?.id, baseUrl, fetchImpl, cc.gitData ?? gitData))
    } else if (cc.kind === 'git') {
      prefixBlocks.push(await formatGitChip(pane?.id, baseUrl, fetchImpl, cc.gitData ?? gitData))
    } else if (cc.kind === 'worktree') {
      prefixBlocks.push(await formatWorktreeChip(pane?.id, baseUrl, fetchImpl, cc.worktrees ?? worktreesData))
    } else if (cc.kind === 'checks') {
      prefixBlocks.push(formatChecksContext(pane))
    } else if (cc.kind === 'context') {
      prefixBlocks.push(formatRecentContext(pane, framesData))
    }
  }

  if (agentChips.length > 0) {
    const lines = ['<mentioned_agents>']
    for (const ac of agentChips) {
      lines.push(`- ${ac.label} (pane=${ac.paneId}, status=${ac.status || 'unknown'})${ac.summary ? `: ${ac.summary}` : ''}`)
    }
    lines.push('</mentioned_agents>')
    prefixBlocks.push(lines.join('\n'))
  }

  for (const pc of pasteChips) {
    const body = String(pc.text ?? pc.content ?? '')
    if (!body) continue
    const summary = summarizePaste(body)
    prefixBlocks.push(`<pasted_snippet lines="${summary.lines}" chars="${summary.chars}">\n${body}\n</pasted_snippet>`)
  }

  if (prefixBlocks.length === 0) return trimmed
  if (!trimmed) return prefixBlocks.join('\n\n')
  return `${prefixBlocks.join('\n\n')}\n\n${trimmed}`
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

/**
 * Measure maximum visual terminal column width across lines of text.
 * Strips ANSI escape sequences and counts East Asian wide/fullwidth CJK glyphs as 2 columns.
 *
 * @param {string} text
 * @returns {number}
 */
export function measureDisplayCols(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  const plain = stripAnsi(text)
  let maxCols = 0
  for (const line of plain.split('\n')) {
    let cols = 0
    for (const ch of line) {
      const cp = ch.codePointAt(0)
      if (cp === undefined) continue
      if (cp === 0x09) {
        cols += 8 - (cols % 8)
      } else if (isZeroWidthCodePoint(cp)) {
        continue
      } else if (isFullwidthCodePoint(cp)) {
        cols += 2
      } else {
        cols += 1
      }
    }
    if (cols > maxCols) maxCols = cols
  }
  return maxCols
}

/**
 * Compute smooth monospace font scaling metrics so `cols` fits `containerWidth` with zero horizontal clipping.
 *
 * @param {{
 *   containerWidth: number,
 *   containerHeight?: number,
 *   cols: number,
 *   rows?: number,
 *   charAspect?: number,
 *   minFont?: number,
 *   maxFont?: number,
 * }} params
 * @returns {{ fontSize: number, lineHeight: number, scale: number, cols: number, rows: number, clipped: boolean }}
 */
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
    return {
      fontSize: 12,
      lineHeight: 1.45,
      scale: 1,
      cols: safeCols,
      rows: safeRows,
      clipped: false,
    }
  }

  const idealFont = safeW / (safeCols * safeAspect)
  // Round down to 0.1px so width never rounds past containerWidth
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
  return {
    fontSize,
    lineHeight,
    scale,
    cols: safeCols,
    rows: safeRows,
    clipped,
  }
}

/**
 * Compact human-readable token formatter (`1.4M`, `250K`, `820`).
 *
 * @param {number} n
 * @returns {string}
 */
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

/**
 * Compact human-readable duration formatter (`420ms`, `1.5s`, `12s`, `2m 15s`, `1h 5m`).
 *
 * @param {number} ms
 * @returns {string}
 */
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
    if (secs === 60) {
      return mins + 1 >= 60 ? '1h' : `${mins + 1}m`
    }
    return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`
  }
  const hours = Math.floor(ms / 3_600_000)
  const mins = Math.round((ms % 3_600_000) / 60_000)
  if (mins === 60) return `${hours + 1}h`
  return mins === 0 ? `${hours}h` : `${hours}h ${mins}m`
}
