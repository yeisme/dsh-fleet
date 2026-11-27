/**
 * Fleet V6 3-Layer Engineering Guardrails:
 *  - Pre-execution prompt rule presets (`GUARDRAIL_PRESETS`) + atomic persistence (`GuardrailStore`)
 *  - Project rule file discovery (`discoverProjectRules`: AGENTS.md, CLAUDE.md, .cursorrules, .dsh-fleet.json)
 *  - Zero-dep static diff guardrail scanner (`auditDiffGuardrails`)
 *  - Constraint & repair prompt builders (`buildGuardrailPrompt`, `buildGuardrailRepairPrompt`)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FORMAT_VERSION = 1
const MAX_CONFIG_BYTES = 512 * 1024
const MAX_RULE_FILE_BYTES = 8 * 1024
const MAX_CUSTOM_RULES = 64
const MAX_PROTECTED_PATHS = 64
const MAX_DIFF_FILES_WARN = 25
const MAX_DIFF_LINES_WARN = 1500
const MAX_REGEX_LENGTH = 256

let tempSeq = 0

export const DEFAULT_PROTECTED_PATHS = Object.freeze([
  '.github/workflows/',
  'package-lock.json',
  'bun.lock',
  'yarn.lock',
  'pnpm-lock.yaml',
])

export const PROJECT_RULE_FILES = Object.freeze([
  'AGENTS.md',
  'CLAUDE.md',
  '.cursorrules',
  '.dsh-fleet.json',
])

export const GUARDRAIL_PRESETS = Object.freeze([
  Object.freeze({
    id: 'test-first',
    title: '测试先行与回归验证',
    category: 'quality',
    description: '任何功能变更或缺陷修复均需补充对应单测，并执行受影响测试集确认 100% 通过。',
    promptSnippet: '编写或更新覆盖改动分支的自动化单测，并在交付前完整执行测试与静态检查确保零失败。',
    enabledByDefault: true,
  }),
  Object.freeze({
    id: 'minimal-diff',
    title: '最小改动面与职责边界',
    category: 'scope',
    description: '聚焦当前任务所需文件，避免无关格式化、顺手重构或越界修改未授权模块。',
    promptSnippet: '保持最小改动面：仅修改与任务直接相关的文件与函数，不做无关重构或全局重排。',
    enabledByDefault: true,
  }),
  Object.freeze({
    id: 'security-hygiene',
    title: '安全与零敏感信息泄露',
    category: 'security',
    description: '严禁提交密钥、Token、私钥、个人主目录绝对路径或未转义命令拼接。',
    promptSnippet: '严禁硬编码 API Key/私钥/Token 或个人本机主目录路径；子进程调用必须使用参数数组且禁用 shell。',
    enabledByDefault: true,
  }),
  Object.freeze({
    id: 'strict-contract',
    title: '严格契约与向后兼容',
    category: 'architecture',
    description: '保持现有公开 API、HTTP 路由与数据结构字段向后兼容，新增字段须提供安全默认值。',
    promptSnippet: '严格遵守既有导出接口与响应结构向后兼容，新增字段仅增量扩展且不得破坏现有调用方。',
    enabledByDefault: false,
  }),
  Object.freeze({
    id: 'no-destructive-git',
    title: '禁止破坏性 Git 操作',
    category: 'safety',
    description: '禁止使用强制推送、跳过钩子或未经确认的硬重置与工作区丢弃命令。',
    promptSnippet: '禁止执行强制推送、绕过 pre-commit 钩子或未经显式确认的丢弃/硬重置操作。',
    enabledByDefault: true,
  }),
  Object.freeze({
    id: 'ui-dsh-standards',
    title: 'DSH 设计令牌与交互规范',
    category: 'ui',
    description: '对齐 DSH 官方语义令牌、双主题对比度、无 Emoji 界面与加号连接快捷键语法。',
    promptSnippet: 'UI 严格复用 DSH 官方语义 CSS 变量（完成态使用 state-success 令牌），双主题清晰可读，界面零 Emoji，快捷键和弦统一使用 + 连接（如 ctrl+c）。',
    enabledByDefault: false,
  }),
])

const PRESET_BY_ID = new Map(GUARDRAIL_PRESETS.map((preset) => [preset.id, preset]))
const DEFAULT_ENABLED_PRESETS = GUARDRAIL_PRESETS.filter((p) => p.enabledByDefault).map((p) => p.id)

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function defaultConfigPath() {
  return path.join(os.homedir(), '.dsh', 'fleet', 'guardrails.json')
}

function normalizeCustomRule(raw, idx) {
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (text === '') return null
    return {
      id: `custom-${idx + 1}`,
      title: text.slice(0, 80),
      promptSnippet: text,
      pattern: null,
      isRegex: false,
      severity: 'warn',
      enabled: true,
    }
  }
  if (!isObject(raw)) return null
  const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim().slice(0, 64) : `custom-${idx + 1}`
  const title = typeof raw.title === 'string' && raw.title.trim() !== ''
    ? raw.title.trim().slice(0, 120)
    : typeof raw.promptSnippet === 'string' && raw.promptSnippet.trim() !== ''
      ? raw.promptSnippet.trim().slice(0, 80)
      : typeof raw.pattern === 'string' && raw.pattern.trim() !== ''
        ? raw.pattern.trim().slice(0, 80)
        : ''
  if (title === '') return null
  const pattern = typeof raw.pattern === 'string' && raw.pattern.trim() !== '' ? raw.pattern.slice(0, MAX_REGEX_LENGTH) : null
  const promptSnippet = typeof raw.promptSnippet === 'string' && raw.promptSnippet.trim() !== ''
    ? raw.promptSnippet.trim().slice(0, 400)
    : title
  const severity = raw.severity === 'error' || raw.severity === 'info' ? raw.severity : 'warn'
  return {
    id,
    title,
    promptSnippet,
    pattern,
    isRegex: raw.isRegex === true,
    severity,
    enabled: raw.enabled !== false,
  }
}

function normalizeConfig(raw) {
  const src = isObject(raw) ? raw : {}
  const enabledPresets = Array.isArray(src.enabledPresets)
    ? [...new Set(src.enabledPresets.filter((id) => typeof id === 'string' && PRESET_BY_ID.has(id)))]
    : [...DEFAULT_ENABLED_PRESETS]

  const customRules = Array.isArray(src.customRules)
    ? src.customRules
      .slice(0, MAX_CUSTOM_RULES)
      .map((item, idx) => normalizeCustomRule(item, idx))
      .filter((item) => item !== null)
    : []

  const protectedPaths = Array.isArray(src.protectedPaths)
    ? [...new Set(
      src.protectedPaths
        .filter((p) => typeof p === 'string' && p.trim() !== '' && !p.includes('\0'))
        .map((p) => p.trim().slice(0, 200)),
    )].slice(0, MAX_PROTECTED_PATHS)
    : [...DEFAULT_PROTECTED_PATHS]

  return {
    version: FORMAT_VERSION,
    enabledPresets,
    customRules,
    protectedPaths,
    autoGateOnDone: src.autoGateOnDone === true,
    updatedAt: typeof src.updatedAt === 'number' && Number.isFinite(src.updatedAt) ? src.updatedAt : null,
  }
}

/**
 * Atomic JSON store for guardrail selections, custom rules, protected paths, and `autoGateOnDone`.
 */
export class GuardrailStore {
  #file
  #now
  #state

  constructor({ configPath, file, now = Date.now } = {}) {
    const resolved = typeof configPath === 'string' && configPath.trim() !== ''
      ? configPath
      : typeof file === 'string' && file.trim() !== ''
        ? file
        : defaultConfigPath()
    this.#file = resolved
    this.#now = typeof now === 'function' ? now : Date.now
    this.#state = normalizeConfig({})
    this.#loadFromDisk()
  }

  get configPath() {
    return this.#file
  }

  get() {
    this.#loadFromDisk()
    return this.#clone(this.#state)
  }

  load() {
    return this.get()
  }

  save(patch = {}) {
    this.#loadFromDisk()
    const merged = isObject(patch) ? { ...this.#state, ...patch } : { ...this.#state }
    const next = normalizeConfig({ ...merged, updatedAt: this.#clock() })
    const body = `${JSON.stringify(next, null, 2)}\n`
    this.#writeAtomic(body)
    this.#state = next
    return this.#clone(this.#state)
  }

  update(patch = {}) {
    return this.save(patch)
  }

  reset() {
    const next = normalizeConfig({ updatedAt: this.#clock() })
    const body = `${JSON.stringify(next, null, 2)}\n`
    this.#writeAtomic(body)
    this.#state = next
    return this.#clone(this.#state)
  }

  #clock() {
    const v = Number(this.#now())
    return Number.isFinite(v) && v >= 0 ? Math.floor(v) : Date.now()
  }

  #clone(state) {
    return {
      version: state.version,
      enabledPresets: [...state.enabledPresets],
      customRules: state.customRules.map((r) => ({ ...r })),
      protectedPaths: [...state.protectedPaths],
      autoGateOnDone: state.autoGateOnDone,
      updatedAt: state.updatedAt,
    }
  }

  #loadFromDisk() {
    try {
      const info = fs.statSync(this.#file, { throwIfNoEntry: false })
      if (!info || !info.isFile() || info.size > MAX_CONFIG_BYTES) return
      const text = fs.readFileSync(this.#file, 'utf8')
      const parsed = JSON.parse(text)
      if (!isObject(parsed)) return
      this.#state = normalizeConfig(parsed)
    } catch {
      /* keep last good state or defaults */
    }
  }

  #writeAtomic(body) {
    const temp = `${this.#file}.tmp-${process.pid}-${(tempSeq += 1)}`
    let fd = null
    try {
      fs.mkdirSync(path.dirname(this.#file), { recursive: true, mode: 0o700 })
      fd = fs.openSync(temp, 'wx', 0o600)
      fs.writeSync(fd, body)
      fs.fsyncSync(fd)
      fs.closeSync(fd)
      fd = null
      fs.renameSync(temp, this.#file)
    } catch (error) {
      if (fd !== null) {
        try { fs.closeSync(fd) } catch { /* ignore */ }
      }
      try { fs.rmSync(temp, { force: true }) } catch { /* ignore */ }
      throw new Error(`could not save guardrails config (${error?.code ?? 'error'})`)
    }
  }
}

function isInsideDir(root, candidate) {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  return candidate.startsWith(prefix)
}

function countRulesInText(name, text) {
  const trimmed = text.trim()
  if (trimmed === '') return 0
  if (name.endsWith('.json')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (isObject(parsed)) {
        const steps = Array.isArray(parsed.gate?.steps)
          ? parsed.gate.steps.length
          : Array.isArray(parsed.steps)
            ? parsed.steps.length
            : 0
        const rules = Array.isArray(parsed.rules) ? parsed.rules.length : 0
        return Math.max(1, steps + rules || Object.keys(parsed).length)
      }
    } catch {
      /* fallback to line counting */
    }
  }
  let count = 0
  for (const line of trimmed.split(/\r?\n/)) {
    const s = line.trim()
    if (s === '') continue
    if (/^(?:[-*+]\s+|\d+[.)]\s+|#{1,4}\s+)/.test(s) || /\b(?:MUST|NEVER|DO NOT|ALWAYS|REQUIRED)\b|严禁|必须|禁止/.test(s)) {
      count += 1
    }
  }
  return Math.max(1, count)
}

function buildExcerpt(text, maxChars = 600) {
  const compact = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n')
    .trim()
  if (compact.length <= maxChars) return compact
  return `${compact.slice(0, maxChars).trimEnd()}…`
}

/**
 * Safely scan project root for `AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.dsh-fleet.json`.
 * Confines reads strictly inside `realpath(cwd)` and caps each read at 8KB.
 */
export function discoverProjectRules(cwd) {
  if (typeof cwd !== 'string' || cwd.trim() === '' || cwd.includes('\0')) {
    return { files: [] }
  }
  let realCwd
  try {
    realCwd = fs.realpathSync(cwd)
    if (!fs.statSync(realCwd).isDirectory()) return { files: [] }
  } catch {
    return { files: [] }
  }

  const files = []
  for (const name of PROJECT_RULE_FILES) {
    const full = path.join(realCwd, name)
    let fd = null
    try {
      const lstat = fs.lstatSync(full, { throwIfNoEntry: false })
      if (!lstat) continue
      const realFile = fs.realpathSync(full)
      if (!isInsideDir(realCwd, realFile)) continue
      const stat = fs.statSync(realFile)
      if (!stat.isFile()) continue

      const toRead = Math.min(stat.size, MAX_RULE_FILE_BYTES)
      const buf = Buffer.allocUnsafe(toRead)
      fd = fs.openSync(realFile, 'r')
      const bytesRead = toRead > 0 ? fs.readSync(fd, buf, 0, toRead, 0) : 0
      fs.closeSync(fd)
      fd = null

      const text = buf.toString('utf8', 0, bytesRead)
      files.push({
        name,
        sizeBytes: stat.size,
        excerpt: buildExcerpt(text),
        ruleCount: countRulesInText(name, text),
      })
    } catch {
      if (fd !== null) {
        try { fs.closeSync(fd) } catch { /* ignore */ }
      }
    }
  }

  return { files }
}

const SECRET_PATTERNS = [
  {
    name: 'private-key',
    label: '检测到私钥 PEM 头',
    regex: /-----BEGIN\s+(?:RSA\s+|EC\s+|DSA\s+|OPENSSH\s+|PGP\s+)?PRIVATE\s+KEY-----/,
  },
  {
    name: 'github-token',
    label: '检测到 GitHub Token',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  },
  {
    name: 'aws-key',
    label: '检测到 AWS Access Key ID',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    name: 'api-sk-token',
    label: '检测到 OpenAI/Anthropic 风格密钥',
    regex: /\bsk-(?:ant-[A-Za-z0-9_-]{16,}|proj-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{24,})\b/,
  },
  {
    name: 'slack-token',
    label: '检测到 Slack Token',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  },
  {
    name: 'google-api-key',
    label: '检测到 Google API Key',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    name: 'generic-secret-assignment',
    label: '检测到硬编码敏感凭据赋值',
    regex: /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key|auth[_-]?token|client[_-]?secret)\s*[:=]\s*['"]([A-Za-z0-9/+_=-]{16,})['"]/i,
  },
]

const PLACEHOLDER_SECRET_RE = /^(?:x+|0+|test|demo|dummy|sample|example|placeholder|changeme|your[_-]|fake[_-]|mock[_-])/i
// Constructed without literal personal path prefix so self-scans stay clean.
const PERSONAL_HOME_RE = new RegExp('(?:^|[\\s\'"`(,=:])(\\/(?:Users|home)\\/[A-Za-z0-9._-]+\\/)')

function redactSnippet(line, matchText) {
  const trimmed = line.trim().slice(0, 140)
  if (!matchText || matchText.length < 8) return trimmed
  const masked = `${matchText.slice(0, 4)}…${matchText.slice(-3)}`
  return trimmed.replace(matchText, masked)
}

function matchesProtectedPattern(filePath, pattern) {
  const normFile = String(filePath ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
  const normPat = String(pattern ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
  if (normFile === '' || normPat === '') return false
  if (normPat.endsWith('/')) {
    return normFile.startsWith(normPat) || normFile.includes(`/${normPat}`)
  }
  if (normPat.includes('*')) {
    const escaped = normPat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
    try {
      return new RegExp(`^${escaped}$`).test(normFile)
    } catch {
      return false
    }
  }
  return normFile === normPat || normFile.endsWith(`/${normPat}`)
}

function parseDiffAddedLines(diff) {
  const entries = []
  const diffFiles = new Set()
  let changedLines = 0
  let currentFile = null
  let currentLine = 0

  for (const rawLine of String(diff ?? '').split(/\r?\n/)) {
    if (rawLine.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(rawLine)
      if (m) {
        currentFile = m[2]
        diffFiles.add(currentFile)
      }
      continue
    }
    if (rawLine.startsWith('+++ ')) {
      const target = rawLine.slice(4).trim()
      if (target === '/dev/null') {
        currentFile = null
      } else {
        currentFile = target.startsWith('b/') ? target.slice(2) : target
        diffFiles.add(currentFile)
      }
      continue
    }
    if (rawLine.startsWith('--- ')) continue
    if (rawLine.startsWith('@@ ')) {
      const hunk = /\+(\d+)(?:,\d+)?/.exec(rawLine)
      currentLine = hunk ? Number.parseInt(hunk[1], 10) : 0
      continue
    }
    if (rawLine.startsWith('+')) {
      changedLines += 1
      entries.push({
        file: currentFile ?? '(diff)',
        line: currentLine > 0 ? currentLine : null,
        text: rawLine.slice(1),
      })
      if (currentLine > 0) currentLine += 1
    } else if (rawLine.startsWith('-')) {
      changedLines += 1
    } else if (rawLine.startsWith(' ') || rawLine === '') {
      if (currentLine > 0 && rawLine.startsWith(' ')) currentLine += 1
    }
  }

  return { entries, diffFiles, changedLines }
}

/**
 * Pure zero-dep static diff guardrail scanner.
 * Checks secret leaks, personal home directory paths, protected paths, oversized diffs,
 * and custom forbidden patterns.
 */
export function auditDiffGuardrails({
  cwd = '',
  diff = '',
  files = [],
  rules = [],
  protectedPaths = DEFAULT_PROTECTED_PATHS,
} = {}) {
  void cwd
  const findings = []
  let findingSeq = 0
  const pushFinding = ({ severity, rule, file = null, line = null, message, snippet = '' }) => {
    findingSeq += 1
    findings.push({
      id: `gr-${findingSeq}`,
      severity,
      rule,
      file,
      line,
      message,
      snippet,
    })
  }

  const parsed = parseDiffAddedLines(diff)

  // Collect all changed file paths and line counts.
  const allFiles = new Set(parsed.diffFiles)
  let filesChangedLines = 0
  if (Array.isArray(files)) {
    for (const item of files) {
      if (typeof item === 'string' && item.trim() !== '') {
        allFiles.add(item.trim())
      } else if (isObject(item) && typeof item.path === 'string' && item.path.trim() !== '') {
        allFiles.add(item.path.trim())
        const a = Number.isFinite(item.added) ? item.added : 0
        const d = Number.isFinite(item.deleted) ? item.deleted : 0
        filesChangedLines += Math.max(0, a) + Math.max(0, d)
      }
    }
  }

  // Compile custom forbidden rules safely.
  const compiledCustomRules = []
  if (Array.isArray(rules)) {
    for (let i = 0; i < rules.length; i += 1) {
      const r = rules[i]
      if (typeof r === 'string') {
        const lit = r.trim()
        if (lit !== '') {
          compiledCustomRules.push({
            id: `custom-${i + 1}`,
            title: lit,
            severity: 'warn',
            matcher: (line) => line.includes(lit) ? lit : null,
          })
        }
        continue
      }
      if (!isObject(r) || r.enabled === false) continue
      const pattern = typeof r.pattern === 'string' ? r.pattern : ''
      if (pattern.trim() === '' || pattern.length > MAX_REGEX_LENGTH) continue
      const id = typeof r.id === 'string' && r.id.trim() !== '' ? r.id.trim() : `custom-${i + 1}`
      const title = typeof r.title === 'string' && r.title.trim() !== '' ? r.title.trim() : pattern
      const severity = r.severity === 'error' || r.severity === 'info' ? r.severity : 'warn'
      if (r.isRegex === true) {
        try {
          const re = new RegExp(pattern)
          compiledCustomRules.push({
            id,
            title,
            severity,
            matcher: (line) => {
              const m = re.exec(line)
              return m ? m[0] : null
            },
          })
        } catch {
          /* skip invalid regex */
        }
      } else {
        compiledCustomRules.push({
          id,
          title,
          severity,
          matcher: (line) => (line.includes(pattern) ? pattern : null),
        })
      }
    }
  }

  // 1, 2, 5: Scan added lines for secrets, personal home paths, and custom forbidden patterns.
  for (const entry of parsed.entries) {
    // 1) Secrets
    for (const sp of SECRET_PATTERNS) {
      const match = sp.regex.exec(entry.text)
      if (!match) continue
      if (sp.name === 'generic-secret-assignment') {
        const captured = match[1] ?? ''
        if (PLACEHOLDER_SECRET_RE.test(captured)) continue
      }
      pushFinding({
        severity: 'error',
        rule: 'secret-leak',
        file: entry.file,
        line: entry.line,
        message: `${sp.label} (${sp.name})`,
        snippet: redactSnippet(entry.text, match[0]),
      })
      break
    }

    // 2) Personal home directory paths
    const homeMatch = PERSONAL_HOME_RE.exec(entry.text)
    if (homeMatch) {
      pushFinding({
        severity: 'error',
        rule: 'personal-path-leak',
        file: entry.file,
        line: entry.line,
        message: `新增代码包含个人主目录路径 (${homeMatch[1]})`,
        snippet: entry.text.trim().slice(0, 140),
      })
    }

    // 5) Custom forbidden patterns
    for (const cr of compiledCustomRules) {
      const matched = cr.matcher(entry.text)
      if (matched !== null) {
        pushFinding({
          severity: cr.severity,
          rule: cr.id,
          file: entry.file,
          line: entry.line,
          message: `命中自定义禁止规则: ${cr.title}`,
          snippet: entry.text.trim().slice(0, 140),
        })
      }
    }
  }

  // 3) Protected paths
  const activeProtected = Array.isArray(protectedPaths) ? protectedPaths : []
  for (const filePath of allFiles) {
    for (const pat of activeProtected) {
      if (matchesProtectedPattern(filePath, pat)) {
        pushFinding({
          severity: 'warn',
          rule: 'protected-path',
          file: filePath,
          line: null,
          message: `触及受保护路径 (${pat}): ${filePath}`,
          snippet: filePath,
        })
        break
      }
    }
  }

  // 4) Oversized diff
  const fileCount = allFiles.size
  const totalChangedLines = Math.max(parsed.changedLines, filesChangedLines)
  if (fileCount > MAX_DIFF_FILES_WARN) {
    pushFinding({
      severity: 'warn',
      rule: 'oversized-diff',
      file: null,
      line: null,
      message: `单次改动文件数过多 (${fileCount} > ${MAX_DIFF_FILES_WARN})，建议拆分提交`,
      snippet: `${fileCount} files`,
    })
  }
  if (totalChangedLines > MAX_DIFF_LINES_WARN) {
    pushFinding({
      severity: 'warn',
      rule: 'oversized-diff',
      file: null,
      line: null,
      message: `单次改动行数过多 (${totalChangedLines} > ${MAX_DIFF_LINES_WARN})，建议分步验证`,
      snippet: `${totalChangedLines} lines`,
    })
  }

  let errorCount = 0
  let warnCount = 0
  let infoCount = 0
  let score = 100
  for (const f of findings) {
    if (f.severity === 'error') {
      errorCount += 1
      score -= 25
    } else if (f.severity === 'warn') {
      warnCount += 1
      score -= 10
    } else {
      infoCount += 1
      score -= 2
    }
  }
  score = Math.max(0, Math.min(100, score))

  const verdict = errorCount > 0 || score < 50
    ? 'fail'
    : warnCount > 0 || score < 85
      ? 'warn'
      : 'pass'

  return {
    ok: true,
    passed: verdict !== 'fail',
    score,
    verdict,
    stats: {
      files: fileCount,
      changedLines: totalChangedLines,
      errors: errorCount,
      warnings: warnCount,
      infos: infoCount,
    },
    findings,
  }
}

/**
 * Build a concise, structured constraint block from selected preset IDs and custom rules.
 */
export function buildGuardrailPrompt(presetIds = [], customRules = []) {
  const lines = []
  const seen = new Set()

  if (Array.isArray(presetIds)) {
    for (const id of presetIds) {
      if (typeof id !== 'string' || seen.has(id)) continue
      const preset = PRESET_BY_ID.get(id)
      if (!preset) continue
      seen.add(id)
      lines.push(`- [${preset.title}] ${preset.promptSnippet}`)
    }
  }

  if (Array.isArray(customRules)) {
    for (const item of customRules) {
      if (typeof item === 'string') {
        const text = item.trim()
        if (text !== '') lines.push(`- [自定义约束] ${text}`)
      } else if (isObject(item) && item.enabled !== false) {
        const text = (typeof item.promptSnippet === 'string' && item.promptSnippet.trim() !== ''
          ? item.promptSnippet.trim()
          : typeof item.title === 'string' && item.title.trim() !== ''
            ? item.title.trim()
            : typeof item.pattern === 'string' && item.pattern.trim() !== ''
              ? `禁止出现模式: ${item.pattern.trim()}`
              : '')
        if (text !== '') {
          const title = typeof item.title === 'string' && item.title.trim() !== '' ? item.title.trim() : '自定义约束'
          lines.push(`- [${title}] ${text}`)
        }
      }
    }
  }

  if (lines.length === 0) return ''
  return ['[工程门禁约束 / Engineering Guardrails]', ...lines].join('\n')
}

/**
 * Build a structured repair prompt combining guardrail violations, local gate failure,
 * CI failure details, and active constraints.
 */
export function buildGuardrailRepairPrompt({
  paneLabel = '',
  gateFailure = null,
  findings = [],
  ciFailure = null,
  constraints = null,
} = {}) {
  const sections = []
  const header = typeof paneLabel === 'string' && paneLabel.trim() !== ''
    ? `请针对会话「${paneLabel.trim()}」修复以下门禁与检查问题：`
    : '请修复以下工程门禁与检查问题：'
  sections.push(header)

  if (Array.isArray(findings) && findings.length > 0) {
    const items = findings.slice(0, 12).map((f) => {
      const loc = f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : 'diff'
      return `- [${String(f.severity || 'warn').toUpperCase()}] (${f.rule || 'guardrail'}) ${loc}: ${f.message || ''}`
    })
    sections.push(['### 静态护栏告警', ...items].join('\n'))
  }

  if (isObject(gateFailure)) {
    const step = typeof gateFailure.step === 'string' && gateFailure.step !== '' ? gateFailure.step : 'gate'
    const reason = typeof gateFailure.reason === 'string' ? gateFailure.reason : 'failed'
    const excerpt = typeof gateFailure.excerpt === 'string' ? gateFailure.excerpt.trim().slice(-2000) : ''
    const block = [`### 本地门禁失败 (${step} · ${reason})`]
    if (excerpt !== '') block.push('```', excerpt, '```')
    sections.push(block.join('\n'))
  }

  if (isObject(ciFailure)) {
    const title = ciFailure.displayTitle || ciFailure.name || ciFailure.title || 'CI Workflow'
    const lines = [`### 远端 CI 失败 (${title})`]
    if (typeof ciFailure.url === 'string' && ciFailure.url !== '') lines.push(`链接: ${ciFailure.url}`)
    const logText = typeof ciFailure.logs === 'string'
      ? ciFailure.logs
      : typeof ciFailure.excerpt === 'string'
        ? ciFailure.excerpt
        : ''
    if (logText.trim() !== '') {
      lines.push('```', logText.trim().slice(-4000), '```')
    }
    sections.push(lines.join('\n'))
  }

  if (typeof constraints === 'string' && constraints.trim() !== '') {
    sections.push(constraints.trim())
  } else if (Array.isArray(constraints) && constraints.length > 0) {
    const presetIds = constraints.filter((c) => typeof c === 'string' && PRESET_BY_ID.has(c))
    const others = constraints.filter((c) => !(typeof c === 'string' && PRESET_BY_ID.has(c)))
    const rendered = buildGuardrailPrompt(presetIds, others)
    if (rendered !== '') sections.push(rendered)
  }

  sections.push('修复要求：定位根因并做最小必要修改，复跑本地单测与门禁确保全部通过后汇报结果。')
  return sections.join('\n\n')
}
