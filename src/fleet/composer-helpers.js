/**
 * Pure JS helpers for SmartComposer (V5 + V6 DSH MenuView / PopupSelectView / RiskConfirmation),
 * ComposerDock, Adaptive TUI Engine, and xterm.js v6 ANSI / key chord normalization.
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

const V6_EXTRA_FLEET_SLASH_COMMANDS = Object.freeze([
  { id: 'fleet:gate', cmd: 'gate', name: 'gate', group: 'fleet', label: '/gate', description: '运行门禁或注入约束预设', hasPopup: true },
  { id: 'fleet:ssh', cmd: 'ssh', name: 'ssh', group: 'fleet', label: '/ssh', description: '打开远程主机 SSH 交互终端', hasPopup: true },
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

/**
 * Parameterized slash commands that open the DSH-style secondary PopupSelectView card.
 */
export const SLASH_POPUP_COMMANDS = Object.freeze({
  handoff: Object.freeze({
    cmd: 'handoff',
    title: '转交给 Agent / Bot',
    placeholder: '搜索目标 Agent、Session 或 Bot…',
    emptyText: '暂无其他可写的 Agent 或 Bot',
    noResultsText: '未找到匹配的 Agent 或 Bot',
    searchMode: 'substring',
  }),
  gate: Object.freeze({
    cmd: 'gate',
    title: '门禁流水线与工程约束',
    placeholder: '搜索门禁动作或约束提示词预设…',
    emptyText: '暂无可用门禁项',
    noResultsText: '未找到匹配的门禁或约束预设',
    searchMode: 'substring',
  }),
  ssh: Object.freeze({
    cmd: 'ssh',
    title: '打开交互式终端 / SSH',
    placeholder: '搜索远程主机标签、地址或本机 Shell…',
    emptyText: '暂无可用终端主机',
    noResultsText: '未找到匹配的终端主机',
    searchMode: 'substring',
  }),
  diff: Object.freeze({
    cmd: 'diff',
    title: '选择 Diff 对比基准',
    placeholder: '搜索对比基准（Working / Staged / HEAD~1 / Main）…',
    emptyText: '暂无可用对比基准',
    noResultsText: '未找到匹配的对比基准',
    searchMode: 'substring',
  }),
})

export const DEFAULT_GUARDRAIL_PRESETS = Object.freeze([
  {
    id: 'test-first',
    title: '测试先行',
    category: 'quality',
    description: '改动必须附带单测验证并通过全量回归',
    promptSnippet: '【工程约束·测试先行】所有逻辑改动必须补充或更新对应自动化单测，并在交付前运行完整测试套件确保 100% 通过。',
  },
  {
    id: 'minimal-diff',
    title: '最小变更边界',
    category: 'scope',
    description: '严禁顺手重构无关文件，保持 Diff 精炼聚焦',
    promptSnippet: '【工程约束·最小变更】严格限定修改范围在任务指定文件内，严禁改动无关模块或做非必要格式化。',
  },
  {
    id: 'security-hygiene',
    title: '零敏感信息泄露',
    category: 'security',
    description: '禁止硬编码密钥、个人绝对路径与内网地址',
    promptSnippet: '【工程约束·安全红线】严禁在代码、注释或测试中写入任何密钥、Token、个人主目录绝对路径或私有内网地址。',
  },
  {
    id: 'strict-contract',
    title: '契约向后兼容',
    category: 'contract',
    description: '保留既有 API/Props/导出签名不破坏现有调用方',
    promptSnippet: '【工程约束·契约兼容】新增字段或参数必须保持可选并提供合理默认值，不得破坏现有 API 契约与既有测试。',
  },
  {
    id: 'no-destructive-git',
    title: '禁止破坏性 Git 操作',
    category: 'safety',
    description: '严禁 force push、reset --hard 或跳过 hook',
    promptSnippet: '【工程约束·Git 安全】严禁执行 git push --force、git reset --hard 或跳过 pre-commit 校验钩子。',
  },
  {
    id: 'ui-dsh-standards',
    title: 'DSH 视觉与主题规范',
    category: 'ui',
    description: '双主题 CSS 令牌、零 UI Emoji、标准键盘和弦',
    promptSnippet: '【工程约束·DSH UI 规范】遵循 DSH 浅色/暗色语义令牌，零 UI Emoji，所有键盘和弦统一使用加号分隔（如 ctrl+c）。',
  },
])

const DESTRUCTIVE_COMMANDS = Object.freeze({
  interrupt: Object.freeze({
    cmd: 'interrupt',
    severity: 'high',
    title: '确认中断当前 Agent 执行？',
    description: '将向当前运行中的 Agent 立即发送中断信号，正在进行的工具调用或回复生成会被终止。',
    acknowledgeLabel: '我了解中断可能导致当前步骤停在中间状态',
    confirmLabel: '确认中断',
    cancelLabel: '取消',
  }),
  discard: Object.freeze({
    cmd: 'discard',
    severity: 'high',
    title: '确认丢弃工作区未提交更改？',
    description: '将永久丢弃目标文件尚未提交的本地修改，该操作不可通过 Git 恢复。',
    acknowledgeLabel: '我已确认不再需要这些未提交更改',
    confirmLabel: '确认丢弃',
    cancelLabel: '取消',
  }),
  close: Object.freeze({
    cmd: 'close',
    severity: 'high',
    title: '确认关闭当前面板？',
    description: '将终止该面板内进程并关闭面板，未保存的终端状态将丢失。',
    acknowledgeLabel: '我确认要关闭该终端面板',
    confirmLabel: '确认关闭',
    cancelLabel: '取消',
  }),
  restart: Object.freeze({
    cmd: 'restart',
    severity: 'medium',
    title: '确认重启当前面板？',
    description: '将重新拉起面板进程；若当前仍有任务在执行，建议先确认其进度。',
    acknowledgeLabel: '我确认需要重启该面板',
    confirmLabel: '确认重启',
    cancelLabel: '取消',
  }),
  clear: Object.freeze({
    cmd: 'clear',
    severity: 'medium',
    title: '确认清空当前会话上下文？',
    description: '将向 Agent 发送 /clear 以重置当前会话上下文窗口。',
    acknowledgeLabel: '我确认要清空当前对话上下文',
    confirmLabel: '确认清空',
    cancelLabel: '取消',
  }),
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
 * Return grouped `{ fleet, native }` slash commands for a given agent kind (V5 compatible).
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
 * Return extended V6 `{ fleet, native }` slash commands including `/gate` and `/ssh`
 * with `hasPopup` and `destructive` metadata for the DSH MenuView + PopupSelectView UI.
 */
export function getV6SlashCommands(agentKind) {
  const base = getSlashCommands(agentKind)
  const fleet = [
    ...base.fleet.slice(0, 3),
    ...V6_EXTRA_FLEET_SLASH_COMMANDS.map((item) => ({ ...item })),
    ...base.fleet.slice(3),
  ].map((item) => ({
    ...item,
    hasPopup: Boolean(item.hasPopup || Object.prototype.hasOwnProperty.call(SLASH_POPUP_COMMANDS, item.cmd)),
    destructive: isDestructiveCommand(item.cmd) !== null,
  }))
  const native = base.native.map((item) => ({
    ...item,
    hasPopup: false,
    destructive: isDestructiveCommand(item.cmd) !== null,
  }))
  return { fleet, native }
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
 * Filter extended V6 grouped slash commands by a query string.
 */
export function filterV6SlashCommands(agentKind, query = '') {
  const { fleet, native } = getV6SlashCommands(agentKind)
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return { fleet, native }
  return {
    fleet: fleet.filter((item) => fuzzyMatchFields(q, item.cmd, item.label, item.description)),
    native: native.filter((item) => fuzzyMatchFields(q, item.cmd, item.label, item.description)),
  }
}

/**
 * Return RiskConfirmation metadata for destructive slash commands (`/interrupt`, `/discard`, etc.),
 * or `null` for safe commands.
 *
 * @param {string | { cmd?: string, name?: string } | null | undefined} cmd
 */
export function isDestructiveCommand(cmd) {
  const raw = typeof cmd === 'object' && cmd !== null
    ? (cmd.cmd ?? cmd.name ?? '')
    : (cmd ?? '')
  const normalized = String(raw).trim().replace(/^\/+/, '').toLowerCase()
  if (!normalized) return null
  if (!Object.prototype.hasOwnProperty.call(DESTRUCTIVE_COMMANDS, normalized)) return null
  return { ...DESTRUCTIVE_COMMANDS[normalized] }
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

/* ------------------------------------------------------------------------- V6 DSH MenuView Drill-Down Helpers */

function buildFileTreeChildren(files) {
  if (!Array.isArray(files) || files.length === 0) return []

  const rootNode = { dirs: new Map(), files: [] }

  for (const raw of files) {
    const rawPath = typeof raw === 'string' ? raw : raw?.path
    if (typeof rawPath !== 'string') continue
    const cleanPath = rawPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!cleanPath) continue
    const modified = typeof raw === 'object' && raw !== null ? Boolean(raw.modified) : false
    const segments = cleanPath.split('/').filter(Boolean)
    if (segments.length === 0) continue

    let cursor = rootNode
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]
      if (!cursor.dirs.has(seg)) {
        cursor.dirs.set(seg, {
          name: seg,
          path: segments.slice(0, i + 1).join('/'),
          dirs: new Map(),
          files: [],
          modifiedCount: 0,
          totalFiles: 0,
        })
      }
      const nextDir = cursor.dirs.get(seg)
      nextDir.totalFiles += 1
      if (modified) nextDir.modifiedCount += 1
      cursor = nextDir
    }
    const fileName = segments[segments.length - 1]
    cursor.files.push({
      path: cleanPath,
      dir: segments.slice(0, -1).join('/'),
      name: fileName,
      modified,
    })
  }

  function serializeNode(node, sectionLabel) {
    const dirItems = [...node.dirs.values()]
      .sort((a, b) => (b.modifiedCount - a.modifiedCount) || a.name.localeCompare(b.name))
      .map((dir) => ({
        id: `folder:${dir.path}`,
        kind: 'folder',
        path: dir.path,
        name: dir.name,
        label: dir.name,
        alias: `${dir.path}/`,
        description: dir.modifiedCount > 0
          ? `${dir.totalFiles} 文件 · ${dir.modifiedCount} 已改`
          : `${dir.totalFiles} 文件`,
        modified: dir.modifiedCount > 0,
        drill: true,
        section: sectionLabel,
        children: serializeNode(dir, `${dir.path}/`),
      }))

    const fileItems = [...node.files]
      .sort((a, b) => Number(b.modified) - Number(a.modified) || a.name.localeCompare(b.name))
      .map((file) => ({
        id: `file:${file.path}`,
        kind: 'file',
        path: file.path,
        dir: file.dir,
        name: file.name,
        label: file.name,
        alias: file.dir ? `${file.dir}/` : '',
        description: file.modified ? '已修改' : (file.dir || '根目录'),
        modified: file.modified,
        drill: false,
        section: sectionLabel,
      }))

    return [...dirItems, ...fileItems]
  }

  return serializeNode(rootNode, '工作区文件')
}

/**
 * Build hierarchical drillable `@` items for the DSH official MenuView pattern.
 *
 * Each item adheres to:
 * `{ id, kind, label, alias, description, drill: boolean, section, children? }`
 *
 * @param {{
 *   files?: Array<string | { path: string, modified?: boolean }>,
 *   panes?: Array<object>,
 *   worktrees?: Array<object>,
 *   presets?: Array<object>,
 *   commits?: Array<object>,
 *   currentPaneId?: string,
 * }} [params]
 */
export function buildMentionDrillRoot({
  files = [],
  panes = [],
  worktrees = [],
  presets = [],
  commits = [],
  currentPaneId = '',
} = {}) {
  const root = []

  // 1. Context items (including drillable Git commits, Worktrees, and Checks/CI)
  root.push({
    id: 'ctx:diff',
    kind: 'diff',
    label: '工作区 Diff',
    alias: '@diff',
    description: '当前未提交 Diff 摘要',
    drill: false,
    section: '上下文',
  })

  const commitChildren = Array.isArray(commits)
    ? commits.slice(0, 12).map((c, idx) => {
      const sha = String(c?.sha || c?.hash || '').trim()
      const shortSha = sha ? sha.slice(0, 7) : `HEAD~${idx}`
      const subject = String(c?.subject || c?.message || '提交记录')
      return {
        id: `commit:${sha || idx}`,
        kind: 'commit',
        sha: sha || shortSha,
        label: shortSha,
        alias: c?.author ? String(c.author) : '',
        description: subject,
        drill: false,
        section: '最近提交',
      }
    })
    : []

  root.push({
    id: 'ctx:git',
    kind: 'git',
    label: 'Git 状态与提交',
    alias: '@git',
    description: commitChildren.length > 0 ? `分支与最近 ${commitChildren.length} 次提交` : '当前分支、提交与状态',
    drill: commitChildren.length > 0,
    section: '上下文',
    ...(commitChildren.length > 0 ? { children: commitChildren } : {}),
  })

  const wtChildren = Array.isArray(worktrees)
    ? worktrees.slice(0, 20).map((wt, idx) => {
      const pathStr = String(wt?.path || '')
      const base = pathStr.split('/').filter(Boolean).pop() || `worktree-${idx + 1}`
      const branch = wt?.branch || (wt?.bare ? 'bare' : 'detached')
      const head = wt?.head ? String(wt.head).slice(0, 7) : ''
      return {
        id: `worktree:${pathStr || idx}`,
        kind: 'worktree',
        path: pathStr,
        branch,
        head,
        worktrees: [wt],
        label: branch,
        alias: head ? `@${head}` : base,
        description: pathStr || base,
        drill: false,
        section: 'Git Worktrees',
      }
    })
    : []

  root.push({
    id: 'ctx:worktree',
    kind: 'worktree',
    label: 'Worktrees',
    alias: '@worktree',
    description: wtChildren.length > 0 ? `${wtChildren.length} 个工作树` : '仓库全部 Worktree 状态',
    drill: wtChildren.length > 0,
    section: '上下文',
    ...(wtChildren.length > 0 ? { children: wtChildren } : {}),
  })

  root.push({
    id: 'ctx:checks',
    kind: 'checks',
    label: '门禁与 CI',
    alias: '@checks',
    description: '本地门禁结果与 GitHub CI 状态',
    drill: true,
    section: '上下文',
    children: [
      {
        id: 'ctx:checks',
        kind: 'checks',
        label: '本地门禁结果',
        alias: '@checks',
        description: '门禁步骤耗时与失败摘录',
        drill: false,
        section: '门禁与 CI',
      },
      {
        id: 'ctx:ci',
        kind: 'ci',
        label: 'GitHub Actions / PR',
        alias: '@ci',
        description: '当前分支远程 CI 与 PR Checks',
        drill: false,
        section: '门禁与 CI',
      },
    ],
  })

  root.push({
    id: 'ctx:context',
    kind: 'context',
    label: '最近对话上下文',
    alias: '@context',
    description: '当前会话最近对话摘要',
    drill: false,
    section: '上下文',
  })

  // 2. Guardrail Presets drillable branch
  if (Array.isArray(presets) && presets.length > 0) {
    const presetChildren = presets.map((p) => {
      const pid = String(p?.id || p?.title || '')
      return {
        id: `preset:${pid}`,
        kind: 'preset',
        presetId: pid,
        label: String(p?.title || p?.label || pid),
        alias: pid,
        description: String(p?.description || ''),
        promptSnippet: String(p?.promptSnippet || p?.prompt || p?.description || ''),
        category: String(p?.category || 'guardrail'),
        drill: false,
        section: '约束预设',
      }
    })
    root.push({
      id: 'group:presets',
      kind: 'guardrail-group',
      containerOnly: true,
      label: '工程约束预设',
      alias: '@rules',
      description: `${presetChildren.length} 套可注入约束`,
      drill: true,
      section: '约束与门禁',
      children: presetChildren,
    })
  }

  // 3. Workspace Folders & Files (hierarchical drillable tree)
  const fileTreeItems = buildFileTreeChildren(files)
  for (const item of fileTreeItems) {
    root.push(item)
  }

  // 4. Fleet Agents & Bots (with real V6 sessionTitle + drill into Diff / Screen / Summary)
  if (Array.isArray(panes)) {
    for (const p of panes) {
      if (!p || !p.id || p.id === currentPaneId || p.agent === null) continue
      const displayTitle = String(p.sessionTitle || p.agent?.name || p.agent?.display || p.title || p.id)
      const shortHandle = p.agent?.name
        ? `@${p.agent.name}`
        : (p.agent?.kind ? String(p.agent.kind) : 'agent')
      const desc = String(p.taskBrief || p.summary || p.status || '')
      const isBot = Boolean(p.isBot || String(p.id).startsWith('bot:'))
      const isRemote = Boolean(p.isRemote || String(p.id).startsWith('m:'))
      const agentKind = String(p.agent?.kind || 'agent')

      root.push({
        id: `agent:${p.id}`,
        kind: 'agent',
        paneId: p.id,
        paneObj: p,
        agentKind,
        status: p.status,
        summary: p.taskBrief || p.summary || '',
        isBot,
        isRemote,
        label: displayTitle,
        alias: shortHandle,
        description: isBot && desc ? `Bot · ${desc}` : (desc || (isBot ? '外部 Bot' : agentKind)),
        drill: true,
        section: '舰队 Agents & Bots',
        children: [
          {
            id: `agent-view:${p.id}:summary`,
            kind: 'agent-view',
            view: 'summary',
            paneId: p.id,
            paneObj: p,
            agentKind,
            status: p.status,
            isBot,
            isRemote,
            label: '引用任务摘要',
            alias: '@summary',
            description: desc || '附加该 Agent 最新工作进展',
            content: desc,
            drill: false,
            section: displayTitle,
          },
          {
            id: `agent-view:${p.id}:diff`,
            kind: 'agent-view',
            view: 'diff',
            paneId: p.id,
            paneObj: p,
            agentKind,
            status: p.status,
            isBot,
            isRemote,
            label: '引用工作区 Diff',
            alias: '@diff',
            description: '附加该 Agent 当前未提交变更',
            drill: false,
            section: displayTitle,
          },
          {
            id: `agent-view:${p.id}:screen`,
            kind: 'agent-view',
            view: 'screen',
            paneId: p.id,
            paneObj: p,
            agentKind,
            status: p.status,
            isBot,
            isRemote,
            label: '引用实时终端输出',
            alias: '@screen',
            description: '附加该 Agent 最近屏幕摘要',
            drill: false,
            section: displayTitle,
          },
        ],
      })
    }
  }

  return root
}

function collectFlattenedSearchableItems(items, out = [], seen = new Set()) {
  if (!Array.isArray(items)) return out
  for (const item of items) {
    if (!item) continue
    if (!seen.has(item.id)) {
      seen.add(item.id)
      out.push(item)
    }
    if (Array.isArray(item.children) && item.children.length > 0) {
      // For deep file search and preset search, include leaf files, folders, presets, worktrees, commits
      if (item.kind === 'folder' || item.kind === 'guardrail-group' || item.kind === 'worktree' || item.kind === 'git' || item.kind === 'checks') {
        collectFlattenedSearchableItems(item.children, out, seen)
      }
    }
  }
  return out
}

function scoreMentionCandidate(item, query) {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return 0
  const label = String(item.label ?? '').toLowerCase()
  const alias = String(item.alias ?? '').toLowerCase()
  const path = String(item.path ?? '').toLowerCase()
  const desc = String(item.description ?? '').toLowerCase()
  const modBoost = item.modified ? 1000 : 0

  if (label === q || alias === q || alias === `@${q}`) return modBoost + 600
  if (label.startsWith(q) || alias.startsWith(q) || alias.startsWith(`@${q}`)) return modBoost + 450
  if (path && path.startsWith(q)) return modBoost + 340
  if (label.includes(q) || alias.includes(q)) return modBoost + 240
  if (path && path.includes(q)) return modBoost + 180
  if (desc.includes(q)) return modBoost + 120
  const fuzzy = scoreFuzzySubsequence(`${label} ${alias} ${path} ${desc}`, q)
  return fuzzy >= 0 ? modBoost + fuzzy : -1
}

/**
 * Resolve active breadcrumb trail and filtered visible items for `@` MenuView.
 *
 * @param {Array<object>} rootItems
 * @param {Array<string | { value: string }>} [crumbs]
 * @param {string} [query]
 * @returns {{
 *   crumbs: Array<{ label: string, value: string, current: boolean }>,
 *   items: Array<object>,
 *   activeNode: object | null,
 * }}
 */
export function resolveMentionCrumbView(rootItems, crumbs = [], query = '') {
  const safeRoot = Array.isArray(rootItems) ? rootItems : []
  const crumbIds = Array.isArray(crumbs)
    ? crumbs.map((c) => (typeof c === 'string' ? c : c?.value)).filter(Boolean)
    : []

  let currentList = safeRoot
  let activeNode = null
  const resolvedSteps = []

  for (const crumbId of crumbIds) {
    const found = currentList.find((item) => item?.id === crumbId)
    if (!found || !Array.isArray(found.children)) break
    activeNode = found
    resolvedSteps.push({
      label: found.label,
      value: found.id,
      current: false,
    })
    currentList = found.children
  }

  const trail = resolvedSteps.length > 0
    ? [
      { label: '全部', value: '', current: false },
      ...resolvedSteps.map((step, idx) => ({
        ...step,
        current: idx === resolvedSteps.length - 1,
      })),
    ]
    : []

  const q = String(query ?? '').trim()
  if (!q) {
    return {
      crumbs: trail,
      items: currentList,
      activeNode,
    }
  }

  // When searching at root, search across root items + flattened nested files/presets/worktrees
  // so typing `@composer` immediately surfaces `src/fleet/composer.jsx` without forcing manual drill.
  const searchPool = resolvedSteps.length === 0
    ? collectFlattenedSearchableItems(safeRoot)
    : collectFlattenedSearchableItems(currentList)

  const scored = []
  for (const item of searchPool) {
    if (item.containerOnly) continue
    const score = scoreMentionCandidate(item, q)
    if (score >= 0) {
      scored.push({ item, score })
    }
  }

  // Preserve section grouping order while ranking best matches first within files/matches
  scored.sort((a, b) => (b.score - a.score) || String(a.item.label || '').localeCompare(String(b.item.label || '')))
  return {
    crumbs: trail,
    items: scored.map((entry) => entry.item),
    activeNode,
  }
}

/* ------------------------------------------------------------------------- V6 DSH PopupSelectView Helpers */

function normalizeOptionGroup(group) {
  if (!group) return undefined
  if (typeof group === 'string') return { name: group, label: group }
  if (typeof group === 'object' && typeof group.name === 'string') {
    return { name: group.name, label: String(group.label ?? group.name) }
  }
  return undefined
}

/**
 * Group PopupSelectView options by caller-owned group name in first-occurrence order
 * without sorting groups or rows (1:1 port of DSH `option-groups.ts`).
 *
 * @param {Array<object>} options
 * @returns {Array<{ group: { name: string, label: string } | undefined, rows: Array<object> }>}
 */
export function groupPopupOptions(options) {
  if (!Array.isArray(options) || options.length === 0) return []
  const groups = new Map()
  for (const option of options) {
    if (!option) continue
    const normGroup = normalizeOptionGroup(option.group)
    const key = normGroup?.name
    const existing = groups.get(key)
    if (existing !== undefined) {
      existing.rows.push(option)
    } else {
      groups.set(key, { group: normGroup, rows: [option] })
    }
  }
  return [...groups.values()]
}

/**
 * Filter PopupSelectView options using substring or fuzzy-label mode while preserving
 * stable group ordering (1:1 port of DSH `popup.ts` `filterOptions`).
 *
 * @param {Array<object>} options
 * @param {string} [search]
 * @param {'substring' | 'fuzzy-label'} [mode]
 * @returns {Array<object>}
 */
export function filterPopupOptions(options, search = '', mode = 'substring') {
  if (!Array.isArray(options) || options.length === 0) return []
  const groups = groupPopupOptions(options)
  const hasNamedGroup = groups.some((g) => g.group !== undefined)
  const ordered = hasNamedGroup ? groups.flatMap((g) => g.rows) : [...options]
  const query = String(search ?? '').trim().toLowerCase()
  if (query === '') return ordered

  if (mode === 'fuzzy-label') {
    return groups.flatMap((group) => {
      const scored = []
      for (const option of group.rows) {
        const label = String(option.label ?? '').toLowerCase()
        if (label.includes(query)) {
          scored.push({ option, score: label.startsWith(query) ? 500 : 300 })
        } else {
          const fuzzy = scoreFuzzySubsequence(label, query)
          if (fuzzy >= 0) scored.push({ option, score: fuzzy })
        }
      }
      scored.sort((a, b) => b.score - a.score)
      return scored.map((entry) => entry.option)
    })
  }

  return ordered.filter((o) => {
    const label = String(o.label ?? '').toLowerCase()
    const detail = String(o.detail ?? '').toLowerCase()
    const badge = String(o.badge ?? '').toLowerCase()
    return label.includes(query) || detail.includes(query) || badge.includes(query)
  })
}

/* ------------------------------------------------------------------------- V6 xterm.js Pure Helpers */

/**
 * Normalize ANSI screen text for xterm.js writing:
 * converts lone LF (`\n`) to CRLF (`\r\n`) while avoiding double `\r\r\n` and preserving all ANSI sequences.
 *
 * @param {string | null | undefined} raw
 * @returns {string}
 */
export function normalizeAnsiForXterm(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return ''
  return raw.replace(/\r?\n/g, '\r\n')
}

/**
 * Parse an X11 OSC color specification (`rgb:rrrr/gggg/bbbb` or `#rgb`/`#rrggbb`/`#rrrrggggbbbb`)
 * into a 6-digit hex color string (1:1 port of DSH `terminal-theme.ts` `oscColor`).
 *
 * @param {string} value
 * @returns {string | undefined}
 */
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

/**
 * Translate raw xterm.js `onData(data)` payloads into Herdr terminal payloads.
 * Strictly emits `+`-separated key chords (`ctrl+c`, `shift+tab`, etc.) — NEVER hyphenated!
 * Drops xterm focus reports (`\x1b[I`, `\x1b[O`) and protocol replies so Herdr is never polluted.
 *
 * @param {string} data
 * @returns {{ type: 'keys', keys: string[] } | { type: 'text', text: string } | null}
 */
export function mapXtermDataToHerdrPayload(data) {
  if (typeof data !== 'string' || data.length === 0) return null
  if (XTERM_FOCUS_REPORTS.has(data)) return null

  if (Object.prototype.hasOwnProperty.call(XTERM_ESCAPE_TO_CHORD, data)) {
    return { type: 'keys', keys: [XTERM_ESCAPE_TO_CHORD[data]] }
  }

  // Single ASCII control character Ctrl+A (0x01) .. Ctrl+Z (0x1a)
  if (data.length === 1) {
    const code = data.charCodeAt(0)
    if (code >= 1 && code <= 26) {
      const letter = String.fromCharCode(96 + code)
      return { type: 'keys', keys: [`ctrl+${letter}`] }
    }
  }

  // Ignore xterm mouse / DA / OSC replies that are not user text
  if (data.startsWith('\x1b[') || data.startsWith('\x1b]')) {
    return null
  }

  return { type: 'text', text: data.replace(/\r\n?/g, '\n') }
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

async function formatAgentScreenExcerpt(paneId, baseUrl, fetchImpl) {
  const fetchFn = fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== 'function' || !paneId) return ''
  try {
    const res = await fetchFn(`${baseUrl}/plugin/fleet/screen?pane=${encodeURIComponent(paneId)}`)
    const json = await res.json().catch(() => null)
    if (!res.ok || !json?.ok || typeof json.text !== 'string') return ''
    const plain = stripAnsi(json.text).trim()
    const lines = plain.split('\n').slice(-24)
    return lines.join('\n').slice(0, 2000)
  } catch {
    return ''
  }
}

/**
 * Expand attached context chips (`file`, `folder`, `agent`, `agent-view`, `diff`, `checks`, `ci`,
 * `context`, `git`, `commit`, `worktree`, `preset`, `comment`, `paste`) and user text into the final prompt payload.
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
  const fileChips = chips.filter((c) => c?.kind === 'file' || c?.kind === 'folder')
  const agentChips = chips.filter((c) => c?.kind === 'agent')
  const agentViewChips = chips.filter((c) => c?.kind === 'agent-view')
  const presetChips = chips.filter((c) => c?.kind === 'preset' || c?.kind === 'guardrail')
  const commitChips = chips.filter((c) => c?.kind === 'commit')
  const commentChips = chips.filter((c) => c?.kind === 'comment')
  const pasteChips = chips.filter((c) => c?.kind === 'paste')
  const ctxChips = chips.filter(
    (c) => c?.kind === 'diff' || c?.kind === 'checks' || c?.kind === 'ci' || c?.kind === 'context' || c?.kind === 'git' || c?.kind === 'worktree',
  )

  if (fileChips.length > 0) {
    const lines = ['<attached_files>']
    for (const fc of fileChips) {
      if (fc.kind === 'folder') {
        lines.push(`- ${fc.path}/ (directory)`)
      } else {
        lines.push(`- ${fc.path}${fc.modified ? ' (modified)' : ''}`)
      }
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
    } else if (cc.kind === 'ci') {
      prefixBlocks.push('<ci>请结合当前分支的 GitHub Actions / PR Checks 运行状态与失败日志进行分析。</ci>')
    } else if (cc.kind === 'context') {
      prefixBlocks.push(formatRecentContext(pane, framesData))
    }
  }

  if (commitChips.length > 0) {
    const lines = ['<referenced_commits>']
    for (const cm of commitChips) {
      lines.push(`- ${cm.sha || cm.label}${cm.description ? `: ${cm.description}` : ''}`)
    }
    lines.push('</referenced_commits>')
    prefixBlocks.push(lines.join('\n'))
  }

  if (agentChips.length > 0) {
    const lines = ['<mentioned_agents>']
    for (const ac of agentChips) {
      lines.push(`- ${ac.label} (pane=${ac.paneId}, status=${ac.status || 'unknown'})${ac.summary ? `: ${ac.summary}` : ''}`)
    }
    lines.push('</mentioned_agents>')
    prefixBlocks.push(lines.join('\n'))
  }

  for (const av of agentViewChips) {
    if (av.view === 'diff') {
      prefixBlocks.push(await formatDiffChip(av.paneId, baseUrl, fetchImpl, null))
    } else if (av.view === 'screen') {
      const excerpt = await formatAgentScreenExcerpt(av.paneId, baseUrl, fetchImpl)
      prefixBlocks.push(`<agent_screen pane="${av.paneId}">\n${excerpt || av.description || '（无可用屏幕输出）'}\n</agent_screen>`)
    } else {
      prefixBlocks.push(`<agent_summary pane="${av.paneId}">${av.content || av.description || '暂无摘要'}</agent_summary>`)
    }
  }

  if (presetChips.length > 0) {
    const lines = ['<engineering_guardrails>']
    for (const pr of presetChips) {
      lines.push(`- ${pr.promptSnippet || pr.description || pr.label}`)
    }
    lines.push('</engineering_guardrails>')
    prefixBlocks.push(lines.join('\n'))
  }

  for (const cm of commentChips) {
    const loc = cm.line ? `${cm.file || 'file'}:${cm.line}` : (cm.file || 'diff')
    const codeLine = cm.code ? `\n代码行: ${cm.code}` : ''
    prefixBlocks.push(`<review_comment location="${loc}">${codeLine}\n批注: ${cm.comment || cm.text || ''}\n</review_comment>`)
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
