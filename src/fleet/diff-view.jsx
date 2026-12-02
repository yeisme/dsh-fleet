/**
 * V7 VS Code Source Control + GitLens Pro + DSH Official FileDiff Viewer.
 * - Backwards-compatible exports: `parseUnifiedDiff`, `computeWordDiff`,
 *   `computeDiffStatBlocks`, `buildDiffReviewPrompt`, `highlightCodeLine`,
 *   `buildFileTree`, `buildHunkPatch`, `formatRelativeTime`, `GitDiffView`.
 * - V7 upgrades:
 *     1. Staged / Unstaged collapsible dual File Tree sections + batch `全部暂存` / `全部取消暂存`
 *     2. Sticky file headers (`position: sticky; top: 0; z-index: 4`) inside the diff viewport
 *     3. Expandable hidden context lines (`展开上下 20 行`) via the SDK git domain
 *     4. Right-edge clickable Diff Overview Minimap Rail (`.dsh-fleet-diff-minimap`)
 *     5. Soft-wrap toggle (`自动换行`) + keyboard navigation (`j`/`k`/`[`/`]`/`c`)
 *     6. Optional subtle read-only GitHub `#123 PR` badge in branch bar (hidden when absent)
 *     7. Crisp single-row non-wrapping toolbar
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  IconAlert,
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconCopy,
  IconExpand,
  IconFile,
  IconFolder,
  IconGitBranch,
  IconGitCommit,
  IconHistory,
  IconLink,
  IconMessage,
  IconRefresh,
  IconSplit,
  IconTrash,
  IconWrap,
} from './icons.jsx'
import { computeDiffOverviewMarks } from './terminal-diff-helpers.js'
import { AppleSelect } from '../ui/primitives/apple-select.jsx'
import {
  DshFileTypeIcon,
  DshSegmentedControl,
  useDshCodeHighlighter,
} from '../ui/dsh-bridge.jsx'
import { GitCommitGraph } from './git-graph.jsx'

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/
const WORD_TOKEN_RE = /[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]/g
const MAX_WORD_DIFF_LINE_CHARS = 400
const MAX_WORD_DIFF_MATRIX_CELLS = 25_000
const SPLIT_MIN_WIDTH_PX = 640
const REVIEW_MAX_DIFF_BYTES = 6 * 1024
const CONTEXT_STEP_LINES = 20

const DIFF_BASES = [
  { id: 'working', label: '工作区' },
  { id: 'staged', label: '已暂存' },
  { id: 'head1', label: 'HEAD~1' },
  { id: 'main', label: '主分支' },
]

function stripDiffPrefix(rawPath) {
  if (!rawPath || rawPath === '/dev/null') return null
  const trimmed = rawPath.trim().replace(/^"(.*)"$/, '$1')
  if (trimmed.startsWith('a/') || trimmed.startsWith('b/')) return trimmed.slice(2)
  return trimmed
}

/**
 * Parse a unified git diff string into per-file structured hunks with line numbers.
 */
export function parseUnifiedDiff(diffText) {
  if (typeof diffText !== 'string' || diffText.trim() === '') return []
  const lines = diffText.replace(/\r\n/g, '\n').split('\n')
  const files = []
  let current = null
  let currentHunk = null
  let oldLine = 0
  let newLine = 0

  const finishFile = () => {
    if (!current) return
    if (!current.path) {
      current.path = current.newPath || current.oldPath || '(unknown)'
    }
    files.push(current)
    current = null
    currentHunk = null
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    if (line.startsWith('diff --git ')) {
      finishFile()
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/)
      current = {
        path: m ? m[2] : '',
        oldPath: m ? m[1] : null,
        newPath: m ? m[2] : null,
        status: 'M',
        added: 0,
        removed: 0,
        isBinary: false,
        hunks: [],
      }
      continue
    }

    if (!current && line.startsWith('--- ')) {
      const oldP = stripDiffPrefix(line.slice(4))
      current = {
        path: oldP || '',
        oldPath: oldP,
        newPath: null,
        status: oldP === null ? 'A' : 'M',
        added: 0,
        removed: 0,
        isBinary: false,
        hunks: [],
      }
      continue
    }

    if (!current) continue

    if (line.startsWith('new file mode ')) {
      current.status = 'A'
      continue
    }
    if (line.startsWith('deleted file mode ')) {
      current.status = 'D'
      continue
    }
    if (line.startsWith('rename from ')) {
      current.status = 'R'
      current.oldPath = line.slice(12).trim()
      continue
    }
    if (line.startsWith('rename to ')) {
      current.status = 'R'
      current.newPath = line.slice(10).trim()
      current.path = current.newPath
      continue
    }
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      current.isBinary = true
      continue
    }
    if (!currentHunk && line.startsWith('--- ')) {
      const oldP = stripDiffPrefix(line.slice(4))
      current.oldPath = oldP
      if (oldP === null) current.status = 'A'
      continue
    }
    if (!currentHunk && line.startsWith('+++ ')) {
      const newP = stripDiffPrefix(line.slice(4))
      current.newPath = newP
      if (newP === null) {
        current.status = 'D'
      } else {
        current.path = newP
      }
      continue
    }

    const hunkMatch = line.match(HUNK_HEADER_RE)
    if (hunkMatch) {
      oldLine = Number.parseInt(hunkMatch[1], 10)
      newLine = Number.parseInt(hunkMatch[3], 10)
      currentHunk = {
        header: line,
        oldStart: oldLine,
        newStart: newLine,
        lines: [],
      }
      current.hunks.push(currentHunk)
      continue
    }

    if (!currentHunk) continue

    if (line.startsWith('+')) {
      current.added += 1
      currentHunk.lines.push({
        type: 'add',
        oldNum: null,
        newNum: newLine++,
        text: line.slice(1),
      })
    } else if (line.startsWith('-')) {
      current.removed += 1
      currentHunk.lines.push({
        type: 'del',
        oldNum: oldLine++,
        newNum: null,
        text: line.slice(1),
      })
    } else if (line.startsWith('\\')) {
      currentHunk.lines.push({
        type: 'meta',
        oldNum: null,
        newNum: null,
        text: line,
      })
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({
        type: 'ctx',
        oldNum: oldLine++,
        newNum: newLine++,
        text: line.slice(1),
      })
    } else if (line === '' && i < lines.length - 1) {
      currentHunk.lines.push({
        type: 'ctx',
        oldNum: oldLine++,
        newNum: newLine++,
        text: '',
      })
    }
  }

  finishFile()
  return files
}

function mergeWordSegments(segments) {
  const merged = []
  for (const seg of segments) {
    if (!seg.text) continue
    const last = merged[merged.length - 1]
    if (last && last.changed === seg.changed) {
      last.text += seg.text
    } else {
      merged.push({ text: seg.text, changed: seg.changed })
    }
  }
  return merged
}

/**
 * Compute lightweight token/word-level LCS diff between two paired lines.
 * Safely caps lines > 400 chars so minified or huge lines never lag the UI.
 */
export function computeWordDiff(oldLine, newLine) {
  const a = typeof oldLine === 'string' ? oldLine : String(oldLine ?? '')
  const b = typeof newLine === 'string' ? newLine : String(newLine ?? '')

  if (a === b) {
    return {
      oldSegments: a ? [{ text: a, changed: false }] : [],
      newSegments: b ? [{ text: b, changed: false }] : [],
      capped: false,
    }
  }

  if (!a) {
    return {
      oldSegments: [],
      newSegments: [{ text: b, changed: true }],
      capped: false,
    }
  }

  if (!b) {
    return {
      oldSegments: [{ text: a, changed: true }],
      newSegments: [],
      capped: false,
    }
  }

  if (a.length > MAX_WORD_DIFF_LINE_CHARS || b.length > MAX_WORD_DIFF_LINE_CHARS) {
    return {
      oldSegments: [{ text: a, changed: false }],
      newSegments: [{ text: b, changed: false }],
      capped: true,
    }
  }

  const tokensA = a.match(WORD_TOKEN_RE) ?? []
  const tokensB = b.match(WORD_TOKEN_RE) ?? []

  const minLen = Math.min(tokensA.length, tokensB.length)
  let prefix = 0
  while (prefix < minLen && tokensA[prefix] === tokensB[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < minLen - prefix
    && tokensA[tokensA.length - 1 - suffix] === tokensB[tokensB.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const midA = tokensA.slice(prefix, tokensA.length - suffix)
  const midB = tokensB.slice(prefix, tokensB.length - suffix)

  const prefixText = prefix > 0 ? tokensA.slice(0, prefix).join('') : ''
  const suffixText = suffix > 0 ? tokensA.slice(tokensA.length - suffix).join('') : ''

  const oldRaw = []
  const newRaw = []

  if (prefixText) {
    oldRaw.push({ text: prefixText, changed: false })
    newRaw.push({ text: prefixText, changed: false })
  }

  const m = midA.length
  const n = midB.length

  if (m === 0 && n === 0) {
    // Nothing in the middle
  } else if (m === 0) {
    newRaw.push({ text: midB.join(''), changed: true })
  } else if (n === 0) {
    oldRaw.push({ text: midA.join(''), changed: true })
  } else if (m * n > MAX_WORD_DIFF_MATRIX_CELLS) {
    oldRaw.push({ text: midA.join(''), changed: true })
    newRaw.push({ text: midB.join(''), changed: true })
  } else {
    const stride = n + 1
    const dp = new Uint16Array((m + 1) * stride)
    for (let i = m - 1; i >= 0; i--) {
      const rowOffset = i * stride
      const nextRowOffset = (i + 1) * stride
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1
        } else {
          const down = dp[nextRowOffset + j]
          const right = dp[rowOffset + j + 1]
          dp[rowOffset + j] = down >= right ? down : right
        }
      }
    }

    let i = 0
    let j = 0
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        oldRaw.push({ text: midA[i], changed: false })
        newRaw.push({ text: midB[j], changed: false })
        i += 1
        j += 1
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
        oldRaw.push({ text: midA[i], changed: true })
        i += 1
      } else {
        newRaw.push({ text: midB[j], changed: true })
        j += 1
      }
    }
    while (i < m) {
      oldRaw.push({ text: midA[i], changed: true })
      i += 1
    }
    while (j < n) {
      newRaw.push({ text: midB[j], changed: true })
      j += 1
    }
  }

  if (suffixText) {
    oldRaw.push({ text: suffixText, changed: false })
    newRaw.push({ text: suffixText, changed: false })
  }

  return {
    oldSegments: mergeWordSegments(oldRaw),
    newSegments: mergeWordSegments(newRaw),
    capped: false,
  }
}

/**
 * Compute GitHub-style 5-block diffstat micro-bar segments ('add' | 'del' | 'empty').
 */
export function computeDiffStatBlocks(added, removed, totalBlocks = 5) {
  const a = Math.max(0, Number.isFinite(added) ? added : 0)
  const r = Math.max(0, Number.isFinite(removed) ? removed : 0)
  const total = a + r
  if (total === 0) return Array(totalBlocks).fill('empty')

  const filled = Math.min(totalBlocks, total)
  let green = a > 0 ? Math.round((a / total) * filled) : 0
  let red = r > 0 ? Math.round((r / total) * filled) : 0

  if (a > 0 && green === 0) green = 1
  if (r > 0 && red === 0) red = 1

  while (green + red > filled) {
    if (green >= red && green > (a > 0 ? 1 : 0)) green -= 1
    else if (red > (r > 0 ? 1 : 0)) red -= 1
    else break
  }

  while (green + red < filled) {
    if (a >= r) green += 1
    else red += 1
  }

  const empty = Math.max(0, totalBlocks - green - red)
  return [
    ...Array(green).fill('add'),
    ...Array(red).fill('del'),
    ...Array(empty).fill('empty'),
  ]
}

/**
 * Build a concise Agent code-review prompt containing branch, file list,
 * and a diff excerpt capped to `maxDiffBytes` (default 6KB).
 */
export function buildDiffReviewPrompt({ branch, files = [], diff = '', maxDiffBytes = REVIEW_MAX_DIFF_BYTES }) {
  const branchLabel = branch || 'HEAD'
  const fileLines = files.map((f) => `- [${f.status || 'M'}] ${f.path} (+${f.added ?? 0} / -${f.removed ?? 0})`)
  const rawDiff = typeof diff === 'string' ? diff : ''

  let excerpt = rawDiff
  let wasTruncated = false
  if (rawDiff.length > 0) {
    const encoder = typeof globalThis.TextEncoder === 'function' ? new globalThis.TextEncoder() : null
    if (encoder) {
      const encoded = encoder.encode(rawDiff)
      if (encoded.byteLength > maxDiffBytes) {
        wasTruncated = true
        const decoder = new globalThis.TextDecoder('utf-8', { fatal: false })
        excerpt = decoder.decode(encoded.subarray(0, maxDiffBytes))
      }
    } else if (rawDiff.length > maxDiffBytes) {
      wasTruncated = true
      excerpt = rawDiff.slice(0, maxDiffBytes)
    }
  }

  const sections = [
    '请审查以下 Git Diff，重点指出潜在 Bug、边界条件、安全隐患和可维护性改进建议：',
    '',
    `分支: ${branchLabel}`,
    `变更文件 (${files.length}):`,
    ...fileLines,
  ]

  if (excerpt.trim()) {
    sections.push('', '```diff', excerpt.trimEnd(), '```')
    if (wasTruncated) {
      sections.push('（Diff 内容超过 6KB 上限，已截断展示前 6KB。）')
    }
  }

  return sections.join('\n')
}

/* ------------------------------------------------------------------- Lightweight Zero-Dep Syntax Highlighter */

const LANG_KEYWORDS = {
  js: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete',
    'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function',
    'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null', 'of',
    'package', 'private', 'protected', 'public', 'readonly', 'return', 'static', 'super',
    'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void',
    'while', 'yield', 'as', 'satisfies',
  ]),
  py: new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif',
    'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is',
    'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'True', 'try',
    'while', 'with', 'yield', 'match', 'case',
  ]),
  go: new Set([
    'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough',
    'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range',
    'return', 'select', 'struct', 'switch', 'type', 'var', 'true', 'false', 'nil', 'iota',
  ]),
  rs: new Set([
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
    'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move',
    'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super', 'trait', 'true',
    'type', 'unsafe', 'use', 'where', 'while',
  ]),
  sh: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case',
    'esac', 'function', 'local', 'export', 'return', 'exit', 'set', 'unset', 'readonly', 'true', 'false',
  ]),
  json: new Set(['true', 'false', 'null']),
}

function detectLanguage(filePath) {
  const lower = String(filePath || '').toLowerCase()
  const base = lower.slice(lower.lastIndexOf('/') + 1)
  if (base === 'makefile' || base.endsWith('.sh') || base.endsWith('.bash') || base.endsWith('.zsh') || base === '.env') return 'sh'
  const dot = base.lastIndexOf('.')
  const ext = dot >= 0 ? base.slice(dot + 1) : ''
  if (['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts'].includes(ext)) return 'js'
  if (['py', 'pyi'].includes(ext)) return 'py'
  if (ext === 'go') return 'go'
  if (ext === 'rs') return 'rs'
  if (['json', 'jsonc'].includes(ext)) return 'json'
  if (['css', 'scss', 'less'].includes(ext)) return 'css'
  if (['md', 'mdx', 'markdown'].includes(ext)) return 'md'
  if (['yml', 'yaml', 'toml'].includes(ext)) return 'sh'
  return 'plain'
}

const SYNTAX_STYLE = {
  keyword: { color: 'var(--fleet-syn-keyword, var(--fleet-ansi-magenta, #8250df))' },
  string: { color: 'var(--fleet-syn-string, var(--fleet-ansi-green, #1a7f37))' },
  comment: { color: 'var(--fleet-syn-comment, var(--fleet-text-3))', fontStyle: 'italic' },
  number: { color: 'var(--fleet-syn-number, var(--fleet-ansi-blue, #0969da))' },
  type: { color: 'var(--fleet-syn-type, var(--fleet-ansi-cyan, #1b7c83))' },
  attr: { color: 'var(--fleet-syn-attr, var(--fleet-ansi-blue, #0969da))' },
  heading: { color: 'var(--fleet-syn-heading, var(--fleet-accent))', fontWeight: 600 },
}

/**
 * Lightweight zero-dependency single-line syntax tokenizer.
 * Returns Array<{ text: string, kind: string }> for JS/TS/JSX/Python/Go/Rust/JSON/CSS/MD/Shell.
 */
export function highlightCodeLine(text, filePath = '') {
  const line = typeof text === 'string' ? text : String(text ?? '')
  if (!line || line.length > 600) return line ? [{ text: line, kind: 'plain' }] : []

  const lang = detectLanguage(filePath)
  if (lang === 'plain') return [{ text: line, kind: 'plain' }]

  if (lang === 'md') {
    if (/^\s*#{1,6}\s/.test(line)) return [{ text: line, kind: 'heading' }]
    if (/^\s*```/.test(line)) return [{ text: line, kind: 'comment' }]
    const tokens = []
    const mdRe = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g
    let last = 0
    let m
    while ((m = mdRe.exec(line)) !== null) {
      if (m.index > last) tokens.push({ text: line.slice(last, m.index), kind: 'plain' })
      const tok = m[0]
      tokens.push({ text: tok, kind: tok.startsWith('`') ? 'string' : tok.startsWith('**') ? 'keyword' : 'attr' })
      last = m.index + tok.length
    }
    if (last < line.length) tokens.push({ text: line.slice(last), kind: 'plain' })
    return tokens
  }

  if (lang === 'css') {
    const tokens = []
    const cssRe = /(\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|var\(--[a-zA-Z0-9_-]+\)|--[a-zA-Z0-9_-]+|#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|ms|s|deg)?\b|@[a-z-]+|[a-z-]+(?=\s*:))/g
    let last = 0
    let m
    while ((m = cssRe.exec(line)) !== null) {
      if (m.index > last) tokens.push({ text: line.slice(last, m.index), kind: 'plain' })
      const tok = m[0]
      let kind = 'plain'
      if (tok.startsWith('/*')) kind = 'comment'
      else if (tok.startsWith('"') || tok.startsWith('\'')) kind = 'string'
      else if (tok.startsWith('@')) kind = 'keyword'
      else if (tok.startsWith('--') || tok.startsWith('var(')) kind = 'type'
      else if (tok.startsWith('#') || /^\d/.test(tok)) kind = 'number'
      else kind = 'attr'
      tokens.push({ text: tok, kind })
      last = m.index + tok.length
    }
    if (last < line.length) tokens.push({ text: line.slice(last), kind: 'plain' })
    return tokens
  }

  if (lang === 'json') {
    const tokens = []
    const jsonRe = /("(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g
    let last = 0
    let m
    while ((m = jsonRe.exec(line)) !== null) {
      if (m.index > last) tokens.push({ text: line.slice(last, m.index), kind: 'plain' })
      const tok = m[0]
      let kind = 'plain'
      if (tok.startsWith('"')) {
        const after = line.slice(m.index + tok.length)
        kind = /^\s*:/.test(after) ? 'attr' : 'string'
      } else if (LANG_KEYWORDS.json.has(tok)) {
        kind = 'keyword'
      } else {
        kind = 'number'
      }
      tokens.push({ text: tok, kind })
      last = m.index + tok.length
    }
    if (last < line.length) tokens.push({ text: line.slice(last), kind: 'plain' })
    return tokens
  }

  const kwSet = LANG_KEYWORDS[lang] || LANG_KEYWORDS.js
  const hasHashComment = lang === 'py' || lang === 'sh'
  const tokenRe = hasHashComment
    ? /(#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\$[A-Za-z_][A-Za-z0-9_]*|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : /(\/\/.*$|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g

  const tokens = []
  let last = 0
  let m
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) tokens.push({ text: line.slice(last, m.index), kind: 'plain' })
    const tok = m[0]
    let kind = 'plain'
    if (tok.startsWith('//') || tok.startsWith('/*') || (hasHashComment && tok.startsWith('#'))) {
      kind = 'comment'
    } else if (tok.startsWith('"') || tok.startsWith('\'') || tok.startsWith('`')) {
      kind = 'string'
    } else if (/^\d/.test(tok)) {
      kind = 'number'
    } else if (tok.startsWith('$')) {
      kind = 'attr'
    } else if (kwSet.has(tok)) {
      kind = 'keyword'
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(tok)) {
      kind = 'type'
    }
    tokens.push({ text: tok, kind })
    last = m.index + tok.length
  }
  if (last < line.length) tokens.push({ text: line.slice(last), kind: 'plain' })
  return tokens
}

/* ------------------------------------------------------------------- File Tree & Hunk Helpers */

/**
 * Build a nested collapsible directory tree from a flat changed-file list.
 */
export function buildFileTree(files = []) {
  const root = { type: 'dir', name: '', path: '', children: [], dirMap: new Map(), added: 0, removed: 0, count: 0 }

  for (const file of files) {
    const normalized = String(file.path || '').replace(/^\/+/, '')
    const parts = normalized.split('/').filter(Boolean)
    let node = root
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]
      const dirPath = node.path ? `${node.path}/${seg}` : seg
      let childDir = node.dirMap.get(seg)
      if (!childDir) {
        childDir = {
          type: 'dir',
          name: seg,
          path: dirPath,
          children: [],
          dirMap: new Map(),
          added: 0,
          removed: 0,
          count: 0,
        }
        node.dirMap.set(seg, childDir)
        node.children.push(childDir)
      }
      childDir.added += file.added || 0
      childDir.removed += file.removed || 0
      childDir.count += 1
      node = childDir
    }
    const base = parts[parts.length - 1] || normalized
    node.children.push({
      type: 'file',
      name: base,
      path: file.path,
      file,
    })
    root.added += file.added || 0
    root.removed += file.removed || 0
    root.count += 1
  }

  function finalize(dir) {
    dir.children.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    const compacted = []
    for (const child of dir.children) {
      if (child.type === 'dir') {
        let cur = child
        // Compact single-child directory chains (VS Code explorer compactFolders)
        while (cur.children.length === 1 && cur.children[0].type === 'dir') {
          const only = cur.children[0]
          cur = {
            ...only,
            name: `${cur.name}/${only.name}`,
          }
        }
        compacted.push(finalize(cur))
      } else {
        compacted.push(child)
      }
    }
    return {
      type: 'dir',
      name: dir.name,
      path: dir.path,
      children: compacted,
      added: dir.added,
      removed: dir.removed,
      count: dir.count,
    }
  }

  return finalize(root).children
}

/**
 * Format a single hunk into a clean unified patch string.
 */
export function buildHunkPatch(filePath, hunk) {
  const lines = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    hunk.header,
  ]
  const srcLines = hunk.rawLines || hunk.unifiedLines || hunk.lines || []
  for (const row of srcLines) {
    if (row.type === 'add') lines.push(`+${row.text}`)
    else if (row.type === 'del') lines.push(`-${row.text}`)
    else if (row.type === 'meta') lines.push(row.text)
    else lines.push(` ${row.text}`)
  }
  return lines.join('\n')
}

export function formatRelativeTime(timeMs, nowMs = Date.now()) {
  if (!Number.isFinite(timeMs) || timeMs <= 0) return '—'
  const diffSec = Math.max(0, Math.floor((nowMs - timeMs) / 1000))
  if (diffSec < 45) return '刚刚'
  if (diffSec < 3600) return `${Math.max(1, Math.floor(diffSec / 60))} 分钟前`
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)} 小时前`
  if (diffSec < 2_592_000) return `${Math.floor(diffSec / 86_400)} 天前`
  if (diffSec < 31_536_000) return `${Math.floor(diffSec / 2_592_000)} 个月前`
  return `${Math.floor(diffSec / 31_536_000)} 年前`
}

/**
 * Pair adjacent `del` and `add` blocks in a hunk for both Unified word-diff
 * annotations and Split side-by-side rows.
 */
function buildAnnotatedHunk(lines) {
  const unifiedLines = []
  const splitRows = []

  let i = 0
  while (i < lines.length) {
    const row = lines[i]
    if (row.type === 'del' || row.type === 'add') {
      const dels = []
      const adds = []
      while (i < lines.length && lines[i].type === 'del') {
        dels.push(lines[i])
        i += 1
      }
      while (i < lines.length && lines[i].type === 'add') {
        adds.push(lines[i])
        i += 1
      }

      const pairCount = Math.min(dels.length, adds.length)
      const delSegs = new Array(dels.length).fill(null)
      const addSegs = new Array(adds.length).fill(null)

      for (let k = 0; k < pairCount; k++) {
        const wd = computeWordDiff(dels[k].text, adds[k].text)
        if (!wd.capped) {
          delSegs[k] = wd.oldSegments
          addSegs[k] = wd.newSegments
        }
      }

      for (let k = 0; k < dels.length; k++) {
        unifiedLines.push({ ...dels[k], segments: delSegs[k] })
      }
      for (let k = 0; k < adds.length; k++) {
        unifiedLines.push({ ...adds[k], segments: addSegs[k] })
      }

      const maxCount = Math.max(dels.length, adds.length)
      for (let k = 0; k < maxCount; k++) {
        splitRows.push({
          kind: 'change',
          left: k < dels.length ? { ...dels[k], segments: delSegs[k] } : null,
          right: k < adds.length ? { ...adds[k], segments: addSegs[k] } : null,
        })
      }
    } else if (row.type === 'ctx') {
      unifiedLines.push({ ...row, segments: null })
      splitRows.push({
        kind: 'ctx',
        left: { ...row, segments: null },
        right: { ...row, segments: null },
      })
      i += 1
    } else {
      unifiedLines.push({ ...row, segments: null })
      splitRows.push({
        kind: 'meta',
        left: { ...row, segments: null },
        right: null,
      })
      i += 1
    }
  }

  return { unifiedLines, splitRows }
}

function FileHighlighterScope({ filePath, children }) {
  const highlighter = useDshCodeHighlighter(filePath)
  return children(highlighter)
}

function renderDshHighlighted(highlighter, text, keyPrefix) {
  if (!highlighter || !text) return null
  try {
    let raw = null
    if (typeof highlighter === 'function') raw = highlighter(text)
    else if (typeof highlighter.highlightLine === 'function') raw = highlighter.highlightLine(text)
    else if (typeof highlighter.highlight === 'function') raw = highlighter.highlight(text)
    else if (typeof highlighter.tokens === 'function') raw = highlighter.tokens(text)
    if (raw == null) return null
    if (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === 'object' && 'content' in raw[0]) {
      return raw.map((tok, i) => (
        <span key={`${keyPrefix}-dsh-${i}`} style={tok.color ? { color: tok.color } : undefined}>
          {tok.content}
        </span>
      ))
    }
    return raw
  } catch {
    return null
  }
}

function renderSplitFilePath(rawPath) {
  const p = String(rawPath || '')
  const idx = p.lastIndexOf('/')
  if (idx < 0) return <strong style={{ fontWeight: 600, color: 'var(--fleet-text)' }}>{p}</strong>
  return (
    <>
      <span style={{ color: 'var(--fleet-text-3)', fontWeight: 420 }}>{p.slice(0, idx + 1)}</span>
      <strong style={{ fontWeight: 600, color: 'var(--fleet-text)' }}>{p.slice(idx + 1)}</strong>
    </>
  )
}

function renderSyntaxTokens(text, filePath, keyPrefix, highlighter = null) {
  const dshNode = renderDshHighlighted(highlighter, text, keyPrefix)
  if (dshNode != null) return dshNode
  const tokens = highlightCodeLine(text, filePath)
  if (tokens.length === 0) return ''
  if (tokens.length === 1 && tokens[0].kind === 'plain') return tokens[0].text
  return tokens.map((tok, i) => (
    tok.kind === 'plain'
      ? <span key={`${keyPrefix}-${i}`}>{tok.text}</span>
      : (
          <span
            key={`${keyPrefix}-${i}`}
            className={`dsh-fleet-syn-${tok.kind}`}
            style={SYNTAX_STYLE[tok.kind]}
          >
            {tok.text}
          </span>
        )
  ))
}

function renderLineSegments(text, segments, type, filePath, highlighter = null) {
  if (!segments || segments.length === 0) {
    return renderSyntaxTokens(text, filePath, 's', highlighter)
  }
  const isAdd = type === 'add'
  const cls = isAdd ? 'dsh-fleet-diff-word-add' : 'dsh-fleet-diff-word-del'
  const bg = isAdd
    ? 'color-mix(in srgb, var(--fl-diff-add-marker, var(--fleet-c-success)) 24%, transparent)'
    : 'color-mix(in srgb, var(--fl-diff-del-marker, var(--fleet-c-error)) 24%, transparent)'

  return segments.map((seg, idx) => (
    seg.changed ? (
      <span
        key={idx}
        className={cls}
        style={{ background: bg, borderRadius: 2 }}
      >
        {renderSyntaxTokens(seg.text, filePath, `c${idx}`, highlighter)}
      </span>
    ) : (
      <span key={idx}>{renderSyntaxTokens(seg.text, filePath, `u${idx}`, highlighter)}</span>
    )
  ))
}

function DiffStatMicroBar({ added, removed }) {
  const blocks = computeDiffStatBlocks(added, removed, 5)
  return (
    <span
      className="dsh-fleet-diff-statbar"
      aria-hidden="true"
      title={`+${added} / -${removed}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 1.5,
        flexShrink: 0,
      }}
    >
      {blocks.map((kind, idx) => {
        const cls = kind === 'add'
          ? 'dsh-fleet-diff-stat-add'
          : kind === 'del'
            ? 'dsh-fleet-diff-stat-del'
            : 'dsh-fleet-diff-stat-empty'
        const bg = kind === 'add'
          ? 'var(--fl-diff-add-marker, var(--fleet-c-success))'
          : kind === 'del'
            ? 'var(--fl-diff-del-marker, var(--fleet-c-error))'
            : 'color-mix(in srgb, var(--fleet-border-strong) 45%, transparent)'
        return (
          <span
            key={idx}
            className={cls}
            style={{
              display: 'inline-block',
              width: 6,
              height: 6,
              borderRadius: 1.5,
              background: bg,
            }}
          />
        )
      })}
    </span>
  )
}

function normalizeStatusBadge(raw) {
  const s = String(raw || 'M').trim().toUpperCase()
  if (s.includes('?')) return '?'
  if (s.includes('A')) return 'A'
  if (s.includes('D')) return 'D'
  if (s.includes('R')) return 'R'
  return 'M'
}

function statusBadgeStyle(code) {
  if (code === 'A') {
    return {
      color: 'var(--fl-diff-add-marker, var(--fleet-c-success))',
      borderColor: 'color-mix(in srgb, var(--fl-diff-add-marker, var(--fleet-c-success)) 42%, transparent)',
      background: 'color-mix(in srgb, var(--fl-diff-add-marker, var(--fleet-c-success)) 10%, transparent)',
    }
  }
  if (code === 'D') {
    return {
      color: 'var(--fl-diff-del-marker, var(--fleet-c-error))',
      borderColor: 'color-mix(in srgb, var(--fl-diff-del-marker, var(--fleet-c-error)) 42%, transparent)',
      background: 'color-mix(in srgb, var(--fl-diff-del-marker, var(--fleet-c-error)) 10%, transparent)',
    }
  }
  if (code === 'M') {
    return {
      color: 'var(--fleet-c-blocked)',
      borderColor: 'color-mix(in srgb, var(--fleet-c-blocked) 42%, transparent)',
      background: 'color-mix(in srgb, var(--fleet-c-blocked) 10%, transparent)',
    }
  }
  return {
    color: 'var(--fleet-accent)',
    borderColor: 'color-mix(in srgb, var(--fleet-accent) 42%, transparent)',
    background: 'color-mix(in srgb, var(--fleet-accent) 10%, transparent)',
  }
}

function dshRowVisual(type) {
  if (type === 'add') {
    return {
      bg: 'var(--fl-diff-add-bg, color-mix(in srgb, var(--fleet-c-success) 11%, transparent))',
      gutter: 'var(--fl-diff-add-gutter, color-mix(in srgb, var(--fleet-c-success) 18%, transparent))',
      marker: 'var(--fl-diff-add-marker, var(--fleet-c-success))',
    }
  }
  if (type === 'del') {
    return {
      bg: 'var(--fl-diff-del-bg, color-mix(in srgb, var(--fleet-c-error) 11%, transparent))',
      gutter: 'var(--fl-diff-del-gutter, color-mix(in srgb, var(--fleet-c-error) 18%, transparent))',
      marker: 'var(--fl-diff-del-marker, var(--fleet-c-error))',
    }
  }
  return {
    bg: 'transparent',
    gutter: 'transparent',
    marker: 'var(--fleet-text-3)',
  }
}

/* ------------------------------------------------------------------- Inline RiskConfirmation Modal */

function DiffRiskModal({ targetFile, busy, onCancel, onConfirm }) {
  const [ack, setAck] = useState(false)
  useEffect(() => {
    setAck(false)
  }, [targetFile])
  useEffect(() => {
    if (!targetFile) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) onCancel()
    }
    globalThis.document?.addEventListener?.('keydown', onKey)
    return () => globalThis.document?.removeEventListener?.('keydown', onKey)
  }, [targetFile, busy, onCancel])
  if (!targetFile) return null
  return (
    <div
      className="dsh-fleet-risk-backdrop"
      role="presentation"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onCancel() }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 80,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: 'rgba(0, 0, 0, 0.36)',
      }}
    >
      <div
        className="dsh-fleet-risk-modal"
        role="alertdialog"
        aria-modal="true"
        aria-label="确认丢弃文件修改"
        style={{
          width: 'min(440px, 100%)',
          borderRadius: 12,
          border: '0.5px solid var(--fleet-border-strong)',
          background: 'var(--fleet-card)',
          boxShadow: '0 12px 32px rgba(0, 0, 0, 0.2)',
          padding: '16px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600, fontSize: 14, color: 'var(--fleet-c-error)' }}>
            <IconAlert size={16} />
            <span>高危操作确认：丢弃工作区修改</span>
          </span>
          <button type="button" className="dsh-fleet-ghost-btn" disabled={busy} onClick={onCancel} aria-label="关闭">
            <IconClose size={13} />
          </button>
        </div>
        <div style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--fleet-text-2)' }}>
          <p style={{ margin: 0 }}>
            即将对以下文件执行 <code>git checkout --</code>，所有未暂存的修改将被永久移除且无法恢复：
          </p>
          <p style={{ margin: '8px 0 0', fontFamily: 'var(--fleet-mono)', fontSize: 12, color: 'var(--fleet-text)', padding: '6px 8px', borderRadius: 6, background: 'var(--fleet-bg-subtle)' }}>
            {targetFile}
          </p>
        </div>
        <label className="dsh-fleet-risk-ack" style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12, color: 'var(--fleet-text)', cursor: 'pointer', userSelect: 'none' }}>
          <input
            type="checkbox"
            checked={ack}
            disabled={busy}
            onChange={(e) => setAck(e.target.checked)}
            style={{ marginTop: 2 }}
          />
          <span>我已确认该文件修改无需保留，同意永久丢弃</span>
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--danger"
            disabled={busy || !ack}
            onClick={() => onConfirm(targetFile)}
          >
            {busy ? '处理中…' : '确认丢弃修改'}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------- Inline Line Comment Box */

function InlineCommentComposer({ filePath, lineNo, codeText, onSubmit, onCancel }) {
  const [comment, setComment] = useState('')
  const handleSubmit = (e) => {
    e?.preventDefault()
    const trimmed = comment.trim()
    if (!trimmed) return
    onSubmit({ file: filePath, line: lineNo, code: codeText, comment: trimmed })
    setComment('')
  }
  return (
    <form
      className="dsh-fleet-diff-comment-box"
      onSubmit={handleSubmit}
      style={{
        padding: '8px 12px',
        background: 'var(--fleet-bg-elev)',
        borderTop: '0.5px solid var(--fleet-border)',
        borderBottom: '0.5px solid var(--fleet-border)',
        fontFamily: 'inherit',
        whiteSpace: 'normal',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11.5, color: 'var(--fleet-text-2)' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <IconMessage size={12} />
          <strong style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11 }}>{filePath}:{lineNo}</strong>
          {codeText && (
            <code style={{ fontFamily: 'var(--fleet-mono)', fontSize: 10.5, color: 'var(--fleet-text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 280 }}>
              {codeText.trim()}
            </code>
          )}
        </span>
        <button type="button" className="dsh-fleet-ghost-btn" onClick={onCancel} aria-label="取消行评论">
          <IconClose size={11} />
        </button>
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input
          type="text"
          className="dsh-fleet-input"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder="输入针对此行的审查批注或修改建议（回车插入到 Agent 对话）…"
          autoFocus
          style={{ flex: '1 1 auto', minWidth: 0, fontSize: 12, padding: '5px 8px' }}
        />
        <button
          type="submit"
          className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
          disabled={!comment.trim()}
        >
          插入评论
        </button>
      </div>
    </form>
  )
}

/* ------------------------------------------------------------------- V7 Context Expansion & PR Helpers */

function sanitizeHttpUrl(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return null
}

function computeHunkBounds(hunk) {
  const lines = hunk?.rawLines || hunk?.unifiedLines || hunk?.lines || []
  const oldStart = Number.isInteger(hunk?.oldStart) ? hunk.oldStart : 1
  const newStart = Number.isInteger(hunk?.newStart) ? hunk.newStart : 1
  let lastOld = oldStart - 1
  let lastNew = newStart - 1
  for (const row of lines) {
    if (Number.isInteger(row?.oldNum)) lastOld = row.oldNum
    if (Number.isInteger(row?.newNum)) lastNew = row.newNum
  }
  return {
    oldStart,
    oldEnd: Math.max(oldStart - 1, lastOld),
    newStart,
    newEnd: Math.max(newStart - 1, lastNew),
  }
}

function buildContextGap(filePath, hunks, hunkIndex, expandedMap) {
  const hunk = hunks[hunkIndex]
  if (!hunk) return null
  const curBounds = computeHunkBounds(hunk)
  const gapKey = `${filePath}:gap:${hunkIndex}`
  const state = expandedMap?.get(gapKey) ?? null
  const loadedLines = Array.isArray(state?.lines) ? state.lines : []

  if (hunkIndex === 0) {
    if (curBounds.newStart <= 1) return null
    const fullStart = 1
    const fullEnd = curBounds.newStart - 1
    const oldDelta = curBounds.oldStart - curBounds.newStart
    // Top gap expands upward from `fullEnd` towards line 1
    const loadedStart = loadedLines.length > 0 ? loadedLines[0].line : fullEnd + 1
    const remainingEnd = loadedStart - 1
    const remainingCount = Math.max(0, remainingEnd - fullStart + 1)
    const nextEnd = remainingEnd
    const nextStart = Math.max(fullStart, nextEnd - CONTEXT_STEP_LINES + 1)
    return {
      gapKey,
      filePath,
      hunkIndex,
      direction: 'up',
      oldDelta,
      remainingCount,
      nextStart,
      nextEnd,
      loadedLines,
      loading: Boolean(state?.loading),
      error: state?.error || null,
    }
  }

  const prevBounds = computeHunkBounds(hunks[hunkIndex - 1])
  const fullStart = prevBounds.newEnd + 1
  const fullEnd = curBounds.newStart - 1
  if (fullEnd < fullStart) return null
  const oldDelta = prevBounds.oldEnd - prevBounds.newEnd
  const loadedEnd = loadedLines.length > 0 ? loadedLines[loadedLines.length - 1].line : fullStart - 1
  const remainingStart = loadedEnd + 1
  const remainingCount = Math.max(0, fullEnd - remainingStart + 1)
  const nextStart = remainingStart
  const nextEnd = Math.min(fullEnd, nextStart + CONTEXT_STEP_LINES - 1)
  return {
    gapKey,
    filePath,
    hunkIndex,
    direction: 'between',
    oldDelta,
    remainingCount,
    nextStart,
    nextEnd,
    loadedLines,
    loading: Boolean(state?.loading),
    error: state?.error || null,
  }
}

function ContextExpanderBar({ gap, onExpand, showButton = true }) {
  if (!gap || gap.remainingCount <= 0) return null
  const step = Math.min(CONTEXT_STEP_LINES, gap.remainingCount)
  const label = gap.loading
    ? '正在加载上下文…'
    : gap.direction === 'up'
      ? `展开上方 ${step} 行（隐藏 ${gap.remainingCount} 行）`
      : `展开上下 ${step} 行（隐藏 ${gap.remainingCount} 行）`

  return (
    <div
      className="dsh-fleet-diff-context-expander"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        minHeight: 24,
        padding: '2px 10px',
        background: 'color-mix(in srgb, var(--fleet-accent) 4%, var(--fleet-bg-subtle))',
        borderTop: '0.5px solid var(--fleet-border)',
        borderBottom: '0.5px solid var(--fleet-border)',
        fontSize: 11,
        color: 'var(--fleet-text-2)',
      }}
    >
      {showButton ? (
        <button
          type="button"
          className="dsh-fleet-diff-context-btn"
          disabled={gap.loading}
          onClick={() => onExpand?.(gap)}
          title={`展开文件 ${gap.filePath} 第 ${gap.nextStart}-${gap.nextEnd} 行上下文`}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            border: 'none',
            background: 'transparent',
            color: 'inherit',
            fontSize: 11,
            cursor: gap.loading ? 'wait' : 'pointer',
            padding: '1px 8px',
            borderRadius: 4,
          }}
        >
          <IconExpand size={11} />
          <span>{label}</span>
          {gap.error && (
            <span style={{ color: 'var(--fleet-c-error)', marginLeft: 4 }}>({gap.error})</span>
          )}
        </button>
      ) : (
        <span style={{ opacity: 0.6 }}>{gap.loading ? '…' : `隐藏 ${gap.remainingCount} 行`}</span>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------- DSH Official SplitColumns Pattern */

function SplitColumns({
  file,
  hunks,
  wrap,
  blameEnabled,
  blameByLine,
  activeLineKey,
  selectedLineKey,
  activeHunkId,
  expandedContext,
  canExpandContext,
  onExpandContext,
  onHoverLine,
  onSelectLine,
  onOpenBlameCard,
  onHoverBlameStart,
  onHoverBlameEnd,
  onOpenComment,
  commentTarget,
  onSubmitComment,
  onCancelComment,
  onCopyHunk,
  copiedHunkKey,
  onReviewHunk,
}) {
  const highlighter = useDshCodeHighlighter(file.path)
  const columns = useRef({ left: null, right: null })
  const offsets = useRef({ left: { scrollLeft: 0, scrollTop: 0 }, right: { scrollLeft: 0, scrollTop: 0 } })

  const follow = (side) => (event) => {
    const peer = side === 'left' ? 'right' : 'left'
    const other = columns.current[peer]
    if (!other) return
    for (const axis of ['scrollLeft', 'scrollTop']) {
      const value = event.currentTarget[axis]
      if (offsets.current[side][axis] === value) continue
      offsets.current[side][axis] = value
      other[axis] = value
      // Record browser-clamped offset so peer scroll cannot pull source back (DSH FileDiff pattern)
      offsets.current[peer][axis] = other[axis]
    }
  }

  return (
    <div
      className="dsh-fleet-diff-split-columns"
      data-diff-wrap={wrap ? '' : undefined}
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
        font: '12px/22px var(--fleet-mono)',
        minWidth: 0,
        borderBottomLeftRadius: 10,
        borderBottomRightRadius: 10,
        overflow: 'hidden',
      }}
    >
      {['left', 'right'].map((side) => (
        <div
          key={side}
          className="dsh-fleet-diff-split-col"
          data-diff-side={side}
          ref={(el) => { columns.current[side] = el }}
          onScroll={follow(side)}
          style={{
            minWidth: 0,
            overflowX: wrap ? 'hidden' : 'auto',
            overscrollBehavior: 'none',
            borderLeft: side === 'right' ? '0.5px solid var(--fleet-border)' : 'none',
          }}
        >
          {hunks.map((hunk, hi) => {
            const hunkId = `${file.path}#hunk-${hi}`
            const hunkCopied = copiedHunkKey === hunkId
            const isHunkActive = activeHunkId === hunkId
            const gap = canExpandContext ? buildContextGap(file.path, hunks, hi, expandedContext) : null

            return (
              <section
                key={hi}
                data-hunk-id={side === 'left' ? hunkId : undefined}
                className={`dsh-fleet-diff-hunk ${isHunkActive ? 'dsh-fleet-diff-hunk--active' : ''}`}
              >
                {gap && gap.direction === 'up' && (
                  <ContextExpanderBar gap={gap} onExpand={onExpandContext} showButton={side === 'left'} />
                )}

                {gap && gap.loadedLines.length > 0 && gap.loadedLines.map((ctxRow) => {
                  const ctxLineNo = side === 'left' ? Math.max(1, ctxRow.line + gap.oldDelta) : ctxRow.line
                  return (
                    <div
                      key={`ctx-${side}-${hi}-${ctxRow.line}`}
                      className="dsh-fleet-diff-side-line dsh-fleet-diff-line--ctx dsh-fleet-diff-line--ctx-expanded"
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '48px minmax(max-content, 1fr)',
                        minWidth: '100%',
                        width: wrap ? '100%' : 'max-content',
                        minHeight: 22,
                        lineHeight: '22px',
                        background: 'color-mix(in srgb, var(--fleet-bg-subtle) 55%, transparent)',
                        whiteSpace: wrap ? 'pre-wrap' : 'pre',
                      }}
                    >
                      <span
                        className="dsh-fleet-diff-gutter dsh-fleet-num"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'flex-end',
                          paddingRight: 8,
                          paddingLeft: 4,
                          color: 'var(--fleet-text-3)',
                          userSelect: 'none',
                        }}
                      >
                        {ctxLineNo}
                      </span>
                      <span
                        className="dsh-fleet-diff-code"
                        style={{
                          padding: '0 14px 0 8px',
                          overflowWrap: wrap ? 'anywhere' : 'normal',
                        }}
                      >
                        {renderSyntaxTokens(ctxRow.text, file.path, `sc-${ctxRow.line}`, highlighter)}
                      </span>
                    </div>
                  )
                })}

                {gap && gap.direction === 'between' && (
                  <ContextExpanderBar gap={gap} onExpand={onExpandContext} showButton={side === 'left'} />
                )}

                <div
                  className="dsh-fleet-diff-hunk-header"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '3px 10px',
                    minHeight: 26,
                    background: isHunkActive
                      ? 'color-mix(in srgb, var(--fleet-accent) 14%, var(--fleet-bg-subtle))'
                      : 'color-mix(in srgb, var(--fleet-accent) 7%, var(--fleet-bg-subtle))',
                    color: 'var(--fleet-text-2)',
                    borderTop: hi > 0 ? '0.5px solid var(--fleet-border)' : 'none',
                    borderBottom: '0.5px solid var(--fleet-border)',
                    whiteSpace: 'pre',
                    fontSize: 11,
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {side === 'left' ? hunk.header : ' '}
                  </span>
                  {side === 'right' && (
                    <span className="dsh-fleet-diff-hunk-actions" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <button
                        type="button"
                        className="dsh-fleet-ghost-btn"
                        onClick={() => onCopyHunk(file.path, hunk, hunkId)}
                        title="复制此 Hunk Patch"
                      >
                        {hunkCopied ? <IconCheck size={11} /> : <IconCopy size={11} />}
                        <span>{hunkCopied ? '已复制' : 'Patch'}</span>
                      </button>
                      {typeof onReviewHunk === 'function' && (
                        <button
                          type="button"
                          className="dsh-fleet-ghost-btn"
                          onClick={() => onReviewHunk(file.path, hunk)}
                          title="让 Agent 审查此 Hunk"
                        >
                          <IconMessage size={11} />
                          <span>审查</span>
                        </button>
                      )}
                    </span>
                  )}
                </div>

                {hunk.splitRows.map((pair, ri) => {
                  const cell = side === 'left' ? pair.left : pair.right
                  const lineNo = side === 'left' ? cell?.oldNum : cell?.newNum
                  const vis = cell ? dshRowVisual(cell.type) : { bg: 'var(--fl-diff-empty-bg, color-mix(in srgb, var(--fleet-bg-hover) 55%, transparent))', gutter: 'transparent', marker: 'transparent' }
                  const rowKey = `${file.path}:${side}:${hi}:${ri}`
                  const isHovered = activeLineKey === rowKey || selectedLineKey === rowKey
                  const blameInfo = side === 'right' && blameEnabled && lineNo ? blameByLine?.get(lineNo) : null
                  const isCommenting = side === 'right' && commentTarget && commentTarget.file === file.path && commentTarget.line === lineNo && commentTarget.rowKey === rowKey
                  const lineMeta = cell && lineNo ? { file: file.path, line: lineNo, code: cell.text, rowKey } : null

                  return (
                    <div key={ri}>
                      <div
                        className={`dsh-fleet-diff-side-line ${cell ? `dsh-fleet-diff-line--${cell.type}` : 'dsh-fleet-diff-line--empty'}`}
                        onMouseEnter={() => onHoverLine(rowKey, lineMeta)}
                        onClick={() => onSelectLine?.(rowKey, lineMeta)}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '48px minmax(max-content, 1fr)',
                          minWidth: '100%',
                          width: wrap ? '100%' : 'max-content',
                          minHeight: 22,
                          lineHeight: '22px',
                          background: vis.bg,
                          whiteSpace: wrap ? 'pre-wrap' : 'pre',
                        }}
                      >
                        <span
                          className="dsh-fleet-diff-gutter dsh-fleet-num"
                          style={{
                            position: 'relative',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'flex-end',
                            paddingRight: 8,
                            paddingLeft: 4,
                            background: vis.gutter,
                            color: cell && (cell.type === 'add' || cell.type === 'del') ? vis.marker : 'var(--fleet-text-3)',
                            boxShadow: cell && (cell.type === 'add' || cell.type === 'del') ? `inset 3px 0 0 ${vis.marker}` : 'none',
                            userSelect: 'none',
                          }}
                        >
                          {side === 'right' && cell && lineNo && (
                            <button
                              type="button"
                              className="dsh-fleet-diff-line-add-comment"
                              onClick={() => onOpenComment({ file: file.path, line: lineNo, code: cell.text, rowKey })}
                              title={`在第 ${lineNo} 行添加审查批注 (c)`}
                              aria-label={`在第 ${lineNo} 行添加审查批注`}
                              style={{
                                position: 'absolute',
                                left: 3,
                                width: 15,
                                height: 15,
                                borderRadius: 4,
                                border: 'none',
                                background: 'var(--fleet-accent)',
                                color: 'var(--fleet-btn-primary-fg)',
                                fontSize: 11,
                                lineHeight: '15px',
                                padding: 0,
                                cursor: 'pointer',
                                opacity: isHovered ? 1 : 0,
                                pointerEvents: isHovered ? 'auto' : 'none',
                              }}
                            >
                              +
                            </button>
                          )}
                          <span>{lineNo ?? ''}</span>
                        </span>

                        <span
                          className="dsh-fleet-diff-code"
                          style={{
                            padding: '0 14px 0 8px',
                            overflowWrap: wrap ? 'anywhere' : 'normal',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 16,
                          }}
                        >
                          <span>{cell ? renderLineSegments(cell.text, cell.segments, cell.type, file.path, highlighter) : ''}</span>
                          {isHovered && blameInfo && (
                            <button
                              type="button"
                              className="dsh-fleet-diff-ghost-blame"
                              onMouseEnter={() => onHoverBlameStart?.({ file: file.path, line: lineNo, blame: blameInfo })}
                              onMouseLeave={() => onHoverBlameEnd?.()}
                              onClick={(e) => {
                                e.stopPropagation()
                                onOpenBlameCard({ file: file.path, line: lineNo, blame: blameInfo })
                              }}
                              title="点击查看提交详情或对比此提交"
                              style={{
                                border: 'none',
                                background: 'transparent',
                                padding: '0 4px',
                                fontFamily: 'inherit',
                                fontSize: 11,
                                color: 'var(--fleet-text-3)',
                                opacity: 0.78,
                                cursor: 'pointer',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {blameInfo.author}, {blameInfo.relativeTime || formatRelativeTime(blameInfo.timeMs)} · {blameInfo.summary}
                            </button>
                          )}
                        </span>
                      </div>

                      {isCommenting && (
                        <InlineCommentComposer
                          filePath={file.path}
                          lineNo={lineNo}
                          codeText={cell?.text || ''}
                          onSubmit={onSubmitComment}
                          onCancel={onCancelComment}
                        />
                      )}
                    </div>
                  )
                })}
              </section>
            )
          })}
        </div>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------- Collapsible File Tree Node */

function FileTreeBranch({
  nodes,
  depth = 0,
  collapsedDirs,
  onToggleDir,
  selectedPath,
  onSelectFile,
  canStageActions,
  activeBase,
  sectionMode = null,
  actionBusyPath,
  onGitAction,
  onRequestDiscard,
}) {
  return nodes.map((node) => {
    const dirKey = sectionMode ? `${sectionMode}:${node.path}` : node.path
    if (node.type === 'dir') {
      const collapsed = collapsedDirs.has(dirKey)
      return (
        <div key={`dir:${dirKey}`} className="dsh-fleet-diff-tree-dir">
          <button
            type="button"
            className="dsh-fleet-diff-tree-dir-row"
            onClick={() => onToggleDir(dirKey)}
            aria-expanded={!collapsed}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              padding: `4px 8px 4px ${8 + depth * 12}px`,
              border: 'none',
              borderRadius: 5,
              background: 'transparent',
              color: 'var(--fleet-text-2)',
              fontSize: 11.5,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, overflow: 'hidden' }}>
              {collapsed ? <IconChevronRight size={11} /> : <IconChevronDown size={11} />}
              <IconFolder size={12} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--fleet-mono)', fontSize: 11 }}>
                {node.name}
              </span>
            </span>
            <span className="dsh-fleet-num" style={{ fontSize: 10.5, color: 'var(--fleet-text-3)', flexShrink: 0 }}>
              {node.count}
            </span>
          </button>
          {!collapsed && (
            <FileTreeBranch
              nodes={node.children}
              depth={depth + 1}
              collapsedDirs={collapsedDirs}
              onToggleDir={onToggleDir}
              selectedPath={selectedPath}
              onSelectFile={onSelectFile}
              canStageActions={canStageActions}
              activeBase={activeBase}
              sectionMode={sectionMode}
              actionBusyPath={actionBusyPath}
              onGitAction={onGitAction}
              onRequestDiscard={onRequestDiscard}
            />
          )}
        </div>
      )
    }

    const file = node.file
    const active = selectedPath === file.path
    const rowBusy = actionBusyPath === file.path || actionBusyPath === '__all__'
    const isStagedRow = sectionMode === 'staged'
      ? true
      : sectionMode === 'unstaged'
        ? false
        : (activeBase === 'staged' || (file.staged && !file.unstaged))

    return (
      <div
        key={`file:${sectionMode || 'all'}:${file.path}`}
        className={`dsh-fleet-diff-tree-file ${active ? 'dsh-fleet-diff-tree-file--active' : ''}`}
        role="listitem"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: `3px 6px 3px ${14 + depth * 12}px`,
          borderRadius: 5,
          background: active ? 'color-mix(in srgb, var(--fleet-accent) 13%, transparent)' : 'transparent',
        }}
      >
        <button
          type="button"
          onClick={() => onSelectFile(active ? null : file.path)}
          title={file.path}
          style={{
            flex: '1 1 auto',
            minWidth: 0,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            border: 'none',
            background: 'transparent',
            color: 'var(--fleet-text)',
            padding: '2px 0',
            cursor: 'pointer',
            textAlign: 'left',
          }}
        >
          <span
            className="dsh-fleet-diff-status-pill"
            style={{
              ...statusBadgeStyle(file.status),
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 15,
              height: 15,
              borderRadius: 4,
              borderWidth: 0.5,
              borderStyle: 'solid',
              fontFamily: 'var(--fleet-mono)',
              fontSize: 9.5,
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            {file.status}
          </span>
          <DshFileTypeIcon
            name={file.path}
            size={12}
            fallback={<IconFile size={11} style={{ color: 'var(--fleet-text-3)' }} />}
          />
          <span style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11, fontWeight: active ? 580 : 480, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {node.name}
          </span>
        </button>

        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
          <DiffStatMicroBar added={file.added} removed={file.removed} />
          {canStageActions && (
            <>
              <button
                type="button"
                className="dsh-fleet-ghost-btn dsh-fleet-diff-tree-act"
                disabled={rowBusy}
                onClick={() => onGitAction(isStagedRow ? 'unstage' : 'stage', file.path)}
                title={isStagedRow ? `取消暂存 ${file.path}` : `暂存 ${file.path}`}
                style={{ padding: '1px 4px', fontSize: 10.5 }}
              >
                {isStagedRow ? '取消' : '暂存'}
              </button>
              {activeBase === 'working' && !isStagedRow && file.status !== '?' && (
                <button
                  type="button"
                  className="dsh-fleet-ghost-btn dsh-fleet-diff-tree-act dsh-fleet-more-item--danger"
                  disabled={rowBusy}
                  onClick={() => onRequestDiscard(file.path)}
                  title={`丢弃修改 ${file.path}`}
                  aria-label={`丢弃修改 ${file.path}`}
                  style={{ padding: '1px 3px' }}
                >
                  <IconTrash size={11} />
                </button>
              )}
            </>
          )}
        </span>
      </div>
    )
  })
}

/* ------------------------------------------------------------------- Main GitDiffView Component */

export function GitDiffView({
  pane,
  transport = null,
  baseUrl = '',
  fixtureDiff = null,
  writable = undefined,
  focusFile = null,
  initialBase = null,
  prInfo = null,
  onRequestReview = null,
  onInsertComment = null,
  onNotice = null,
}) {
  const [gitData, setGitData] = useState(fixtureDiff)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  // GitLens view & filter controls
  const [activeBase, setActiveBase] = useState(() => initialBase || 'working')
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false)
  const [selectedPath, setSelectedPath] = useState(focusFile)
  const [viewMode, setViewMode] = useState('unified')
  const [wrapLines, setWrapLines] = useState(false)
  const [treeOpen, setTreeOpen] = useState(true)
  const [collapsedDirs, setCollapsedDirs] = useState(() => new Set())
  const [stagedCollapsed, setStagedCollapsed] = useState(false)
  const [unstagedCollapsed, setUnstagedCollapsed] = useState(false)
  const [blameEnabled, setBlameEnabled] = useState(true)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyScopeFile, setHistoryScopeFile] = useState(null)
  const [isNarrow, setIsNarrow] = useState(false)
  const [isTightDualSide, setIsTightDualSide] = useState(false)
  const [fileFilter, setFileFilter] = useState('')
  const [copiedKey, setCopiedKey] = useState(null)
  const [workstationMode, setWorkstationMode] = useState('workspace')
  const [graphData, setGraphData] = useState(null)
  const [branches, setBranches] = useState([])
  const [stashes, setStashes] = useState([])
  const [selectedCommit, setSelectedCommit] = useState(null)
  const [commitMessage, setCommitMessage] = useState('')
  const [commitDetails, setCommitDetails] = useState('')
  const [amend, setAmend] = useState(false)

  // Lazy Blame cache: Map<filePath, { loading, error, byLine: Map<number, entry> }>
  const [blameCache, setBlameCache] = useState(() => new Map())
  const blameInflightRef = useRef(new Set())
  const [activeLineKey, setActiveLineKey] = useState(null)
  const [selectedLineKey, setSelectedLineKey] = useState(null)
  const [activeHunkId, setActiveHunkId] = useState(null)
  const [blameCard, setBlameCard] = useState(null) // { file, line, blame }
  const blameHoverTimerRef = useRef(null)

  // V7 Expandable hidden context lines: Map<gapKey, { loading, error, lines: Array<{ line, text }> }>
  const [expandedContext, setExpandedContext] = useState(() => new Map())

  // V7 Optional subtle read-only PR badge (lazy fetch when `prInfo` prop is omitted)
  const [fetchedPr, setFetchedPr] = useState(null)

  // File history state
  const [historyData, setHistoryData] = useState({ loading: false, error: null, commits: [], file: null })

  // Inline line comments & hunk navigation
  const [commentTarget, setCommentTarget] = useState(null) // { file, line, code, rowKey }
  const [commentedLines, setCommentedLines] = useState(() => new Set())
  const [hunkCursorByFile, setHunkCursorByFile] = useState(() => new Map())

  // Stage / Unstage / Discard actions
  const [actionBusyPath, setActionBusyPath] = useState(null)
  const [discardTarget, setDiscardTarget] = useState(null)

  const containerRef = useRef(null)
  const diffScrollRef = useRef(null)
  const activeLineMetaRef = useRef(null)
  const activeHunkIdxRef = useRef(-1)
  const copyTimerRef = useRef(null)

  const paneId = pane?.id ?? ''
  const hasPane = Boolean(pane)
  const canWrite = typeof writable === 'boolean'
    ? writable
    : Boolean(pane?.writable && pane?.status !== 'offline')

  const workstationApi = transport?.gitWorkstation ?? transport

  const refreshWorkstation = useCallback(async () => {
    if (!paneId || !workstationApi) return
    const [graph, branchResult, stashResult] = await Promise.all([
      workstationApi.gitGraph?.(paneId, { limit: 40 }),
      workstationApi.gitBranches?.(paneId),
      workstationApi.gitStashes?.(paneId),
    ])
    if (graph?.ok) setGraphData(graph)
    if (branchResult?.ok) setBranches(branchResult.branches || [])
    if (stashResult?.ok) setStashes(stashResult.stashes || [])
  }, [paneId, workstationApi])

  useEffect(() => { void refreshWorkstation() }, [refreshWorkstation])

  const apiOrigin = useMemo(
    () => (baseUrl || (transport?.baseUrl ?? '')).replace(/\/plugin\/fleet\/?$/, '').replace(/\/+$/, ''),
    [baseUrl, transport?.baseUrl],
  )

  useEffect(() => {
    if (focusFile) setSelectedPath(focusFile)
  }, [focusFile])

  useEffect(() => {
    if (typeof initialBase === 'string' && initialBase.trim() !== '') {
      setActiveBase(initialBase.trim())
    }
  }, [initialBase])

  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof globalThis.ResizeObserver !== 'function') return
    const checkWidth = (width) => {
      if (typeof width === 'number' && width > 0) {
        setIsNarrow(width < SPLIT_MIN_WIDTH_PX)
        setIsTightDualSide(width < 940)
      }
    }
    checkWidth(el.getBoundingClientRect?.().width ?? el.clientWidth ?? 0)
    const observer = new globalThis.ResizeObserver((entries) => {
      const entry = entries[0]
      const w = entry?.contentRect?.width ?? el.clientWidth ?? 0
      checkWidth(w)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasPane])

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    if (blameHoverTimerRef.current) clearTimeout(blameHoverTimerRef.current)
  }, [])

  const handleHoverBlameStart = useCallback((payload) => {
    if (blameHoverTimerRef.current) clearTimeout(blameHoverTimerRef.current)
    blameHoverTimerRef.current = setTimeout(() => {
      setBlameCard(payload)
    }, 180)
  }, [])

  const handleHoverBlameEnd = useCallback(() => {
    if (blameHoverTimerRef.current) {
      clearTimeout(blameHoverTimerRef.current)
      blameHoverTimerRef.current = null
    }
  }, [])

  const flashCopy = useCallback((key, text) => {
    const clip = globalThis.navigator?.clipboard
    if (clip && typeof clip.writeText === 'function') {
      clip.writeText(text).catch(() => {})
    }
    setCopiedKey(key)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev))
    }, 1500)
  }, [])

  const loadGit = useCallback(async (overrideBase = activeBase, overrideIgnoreWs = ignoreWhitespace) => {
    if (fixtureDiff) {
      setGitData(fixtureDiff)
      setError(null)
      return
    }
    if (!paneId) return
    if (typeof transport?.getGitDiff !== 'function') return
    setLoading(true)
    setError(null)
    try {
      const json = await transport.getGitDiff(paneId, { base: overrideBase, ignoreWhitespace: overrideIgnoreWs })
      if (!json?.ok) {
        setError(json?.message || 'Git 状态获取失败')
      } else {
        setGitData(json)
      }
    } catch {
      setError('无法连接后端 Git 接口')
    } finally {
      setLoading(false)
    }
  }, [paneId, apiOrigin, fixtureDiff, activeBase, ignoreWhitespace])

  const runWorkstationAction = useCallback(async (action, payload = {}) => {
    if (!canWrite || typeof workstationApi?.gitWorkstationAction !== 'function') return
    const result = await workstationApi.gitWorkstationAction(paneId, { action, ...payload })
    if (result?.ok) { await refreshWorkstation(); await loadGit(activeBase, ignoreWhitespace) }
    else onNotice?.(result?.message || result?.error || 'Git 操作失败')
  }, [activeBase, canWrite, ignoreWhitespace, loadGit, onNotice, paneId, refreshWorkstation, workstationApi])

  const commitWorkstation = useCallback(() => {
    if (!commitMessage.trim()) return
    const message = commitDetails.trim() ? commitMessage.trim() + '\\n\\n' + commitDetails.trim() : commitMessage.trim()
    void runWorkstationAction('commit', { message, amend })
    setCommitMessage('')
    setCommitDetails('')
  }, [amend, commitDetails, commitMessage, runWorkstationAction])

  const prevQueryRef = useRef({ paneId: '', base: 'working', ws: false })

  useEffect(() => {
    setSelectedPath(focusFile || null)
    setFileFilter('')
    setCopiedKey(null)
    setActiveBase(initialBase || 'working')
    setBlameCache(new Map())
    blameInflightRef.current.clear()
    setBlameCard(null)
    setSelectedLineKey(null)
    setActiveHunkId(null)
    activeLineMetaRef.current = null
    activeHunkIdxRef.current = -1
    setExpandedContext(new Map())
    setFetchedPr(null)
    setCommentTarget(null)
    setCommentedLines(new Set())
    setHistoryOpen(false)
    setHistoryScopeFile(null)
    prevQueryRef.current = { paneId, base: initialBase || 'working', ws: ignoreWhitespace }
    if (fixtureDiff) {
      setGitData(fixtureDiff)
      setError(null)
      return
    }
    void loadGit(initialBase || 'working', ignoreWhitespace)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId, fixtureDiff])

  // Reload when base or ignoreWhitespace changes (excluding initial pane load)
  useEffect(() => {
    if (!paneId || fixtureDiff) return
    const prev = prevQueryRef.current
    if (prev.paneId === paneId && prev.base === activeBase && prev.ws === ignoreWhitespace) return
    prevQueryRef.current = { paneId, base: activeBase, ws: ignoreWhitespace }
    setExpandedContext(new Map())
    void loadGit(activeBase, ignoreWhitespace)
  }, [paneId, activeBase, ignoreWhitespace, fixtureDiff, loadGit])

  // Silent read-only PR metadata lookup when `prInfo` prop is not supplied
  useEffect(() => {
    if (prInfo !== null && prInfo !== undefined) return undefined
    if (fixtureDiff) {
      setFetchedPr(fixtureDiff?.pr ?? null)
      return undefined
    }
    if (!paneId || !gitData?.isGit || !gitData?.branch) {
      setFetchedPr(null)
      return undefined
    }
    let cancelled = false
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const probePr = async () => {
      try {
        let json = null
        if (typeof transport?.getCiCd === 'function') {
          json = await transport.getCiCd(paneId)
        }
        if (cancelled) return
        const pr = json?.pr ?? null
        setFetchedPr(pr && pr.number ? pr : null)
      } catch {
        if (!cancelled) setFetchedPr(null)
      }
    }
    void probePr()
    return () => {
      cancelled = true
      controller?.abort()
    }
  }, [prInfo, fixtureDiff, paneId, gitData?.isGit, gitData?.branch, transport, apiOrigin])

  const resolvedPr = useMemo(() => {
    const candidate = prInfo ?? fetchedPr
    if (!candidate || typeof candidate !== 'object' || !candidate.number) return null
    const state = String(candidate.state || 'OPEN').toUpperCase()
    if (state === 'CLOSED') return null
    return {
      number: candidate.number,
      title: String(candidate.title || ''),
      url: sanitizeHttpUrl(candidate.url),
      state,
    }
  }, [prInfo, fetchedPr])

  const parsedDiffFiles = useMemo(
    () => parseUnifiedDiff(gitData?.diff ?? ''),
    [gitData?.diff],
  )

  const mergedFiles = useMemo(() => {
    const byPath = new Map()
    for (const df of parsedDiffFiles) {
      byPath.set(df.path, {
        path: df.path,
        status: normalizeStatusBadge(df.status),
        staged: activeBase === 'staged',
        unstaged: activeBase === 'working',
        untracked: false,
        added: df.added,
        removed: df.removed,
        isBinary: df.isBinary,
        hunks: df.hunks,
      })
    }
    const rawFiles = Array.isArray(gitData?.files) ? gitData.files : []
    for (const f of rawFiles) {
      const p = f?.path || f?.file
      if (!p) continue
      const existing = byPath.get(p)
      const added = Number.isFinite(f.added) ? f.added : (Number.isFinite(f.additions) ? f.additions : (existing?.added ?? 0))
      const removed = Number.isFinite(f.removed)
        ? f.removed
        : (Number.isFinite(f.deleted) ? f.deleted : (Number.isFinite(f.deletions) ? f.deletions : (existing?.removed ?? 0)))
      const status = normalizeStatusBadge(f.status ?? f.xy ?? existing?.status ?? 'M')
      byPath.set(p, {
        path: p,
        status,
        staged: Boolean(f.staged ?? existing?.staged),
        unstaged: Boolean(f.unstaged ?? existing?.unstaged),
        untracked: Boolean(f.untracked || status === '?'),
        added,
        removed,
        isBinary: existing?.isBinary ?? false,
        hunks: existing?.hunks ?? [],
      })
    }
    return [...byPath.values()]
  }, [gitData?.files, parsedDiffFiles, activeBase])

  const totals = useMemo(() => {
    let added = 0
    let removed = 0
    for (const f of mergedFiles) {
      added += f.added || 0
      removed += f.removed || 0
    }
    return { added, removed }
  }, [mergedFiles])

  const filteredFiles = useMemo(() => {
    const q = fileFilter.trim().toLowerCase()
    if (!q) return mergedFiles
    return mergedFiles.filter((f) => f.path.toLowerCase().includes(q))
  }, [mergedFiles, fileFilter])

  const stagedFiles = useMemo(
    () => (activeBase === 'staged'
      ? filteredFiles
      : filteredFiles.filter((f) => f.staged)),
    [filteredFiles, activeBase],
  )

  const unstagedFiles = useMemo(
    () => (activeBase === 'staged'
      ? []
      : filteredFiles.filter((f) => f.unstaged || f.untracked || f.status === '?' || !f.staged)),
    [filteredFiles, activeBase],
  )

  const fileTree = useMemo(() => buildFileTree(filteredFiles), [filteredFiles])
  const stagedTree = useMemo(() => buildFileTree(stagedFiles), [stagedFiles])
  const unstagedTree = useMemo(() => buildFileTree(unstagedFiles), [unstagedFiles])
  const useDualSections = activeBase === 'working' || activeBase === 'staged'

  const visibleFiles = useMemo(() => {
    if (!selectedPath) return filteredFiles
    const match = filteredFiles.find((f) => f.path === selectedPath)
    return match ? [match] : filteredFiles
  }, [filteredFiles, selectedPath])

  const annotatedByPath = useMemo(() => {
    const map = new Map()
    for (const file of visibleFiles) {
      map.set(
        file.path,
        file.hunks.map((hunk) => ({
          header: hunk.header,
          oldStart: hunk.oldStart,
          newStart: hunk.newStart,
          rawLines: hunk.lines,
          ...buildAnnotatedHunk(hunk.lines),
        })),
      )
    }
    return map
  }, [visibleFiles])

  const overviewMarks = useMemo(
    () => computeDiffOverviewMarks(visibleFiles, selectedPath),
    [visibleFiles, selectedPath],
  )

  const flatHunks = useMemo(() => {
    const list = []
    for (const file of visibleFiles) {
      const hunks = annotatedByPath.get(file.path) ?? []
      for (let hi = 0; hi < hunks.length; hi += 1) {
        const hunk = hunks[hi]
        const firstChanged = hunk.unifiedLines.find((r) => r.type === 'add' || r.type === 'del')
          ?? hunk.unifiedLines.find((r) => r.type !== 'meta')
          ?? null
        const rowIdx = firstChanged ? hunk.unifiedLines.indexOf(firstChanged) : 0
        list.push({
          filePath: file.path,
          hunkIndex: hi,
          hunkId: `${file.path}#hunk-${hi}`,
          defaultLineMeta: firstChanged && (firstChanged.newNum ?? firstChanged.oldNum)
            ? {
                file: file.path,
                line: firstChanged.newNum ?? firstChanged.oldNum,
                code: firstChanged.text,
                rowKey: `${file.path}:u:${hi}:${rowIdx}`,
              }
            : null,
        })
      }
    }
    return list
  }, [visibleFiles, annotatedByPath])

  // Expand hidden context lines around/between hunks via the SDK git domain
  const handleExpandContext = useCallback(async (gap) => {
    if (!gap || gap.remainingCount <= 0 || gap.loading) return
    const { gapKey, filePath, nextStart, nextEnd, direction } = gap

    setExpandedContext((prev) => {
      const next = new Map(prev)
      const cur = next.get(gapKey) ?? { lines: [], loading: false, error: null }
      next.set(gapKey, { ...cur, loading: true, error: null })
      return next
    })

    try {
      let json = null
      if (fixtureDiff?.context?.[filePath]) {
        const allLines = fixtureDiff.context[filePath]
        const slice = []
        for (let ln = nextStart; ln <= nextEnd; ln += 1) {
          const rawEntry = allLines[ln - 1]
          if (rawEntry !== undefined) {
            slice.push(typeof rawEntry === 'string' ? { line: ln, text: rawEntry } : rawEntry)
          }
        }
        json = { ok: true, lines: slice }
      } else if (typeof transport?.getGitContext === 'function') {
        json = await transport.getGitContext(paneId, filePath, nextStart, nextEnd)
      }

      if (!json?.ok || !Array.isArray(json.lines)) {
        const errMsg = json?.message || json?.error || '上下文接口暂不可用'
        setExpandedContext((prev) => {
          const next = new Map(prev)
          const cur = next.get(gapKey) ?? { lines: [], loading: false, error: null }
          next.set(gapKey, { ...cur, loading: false, error: errMsg })
          return next
        })
        return
      }

      const normalized = json.lines
        .map((entry, idx) => (typeof entry === 'string'
          ? { line: nextStart + idx, text: entry }
          : { line: Number(entry?.line ?? nextStart + idx), text: String(entry?.text ?? '') }))
        .filter((item) => Number.isFinite(item.line) && item.line >= 1)

      setExpandedContext((prev) => {
        const next = new Map(prev)
        const cur = next.get(gapKey) ?? { lines: [], loading: false, error: null }
        const merged = direction === 'up'
          ? [...normalized, ...cur.lines]
          : [...cur.lines, ...normalized]
        // Deduplicate & sort strictly by line number
        const byLine = new Map()
        for (const item of merged) byLine.set(item.line, item)
        const sorted = [...byLine.values()].sort((a, b) => a.line - b.line)
        next.set(gapKey, { lines: sorted, loading: false, error: null })
        return next
      })
    } catch {
      setExpandedContext((prev) => {
        const next = new Map(prev)
        const cur = next.get(gapKey) ?? { lines: [], loading: false, error: null }
        next.set(gapKey, { ...cur, loading: false, error: '加载失败' })
        return next
      })
    }
  }, [fixtureDiff, transport, paneId, apiOrigin])

  // Lazy blame loader for a file
  const ensureBlame = useCallback(async (filePath) => {
    if (!blameEnabled || !filePath) return
    if (blameCache.has(filePath) || blameInflightRef.current.has(filePath)) return

    if (fixtureDiff?.blame?.[filePath]) {
      const byLine = new Map()
      for (const entry of fixtureDiff.blame[filePath]) {
        byLine.set(entry.line, entry)
      }
      setBlameCache((prev) => new Map(prev).set(filePath, { loading: false, error: null, byLine }))
      return
    }

    if (!paneId || fixtureDiff) return
    if (typeof transport?.getGitBlame !== 'function') return

    blameInflightRef.current.add(filePath)
    setBlameCache((prev) => new Map(prev).set(filePath, { loading: true, error: null, byLine: new Map() }))
    try {
      const json = await transport.getGitBlame(paneId, filePath)
      const byLine = new Map()
      if (res.ok && json?.ok && Array.isArray(json.lines)) {
        for (const item of json.lines) {
          if (typeof item?.line === 'number') byLine.set(item.line, item)
        }
        setBlameCache((prev) => new Map(prev).set(filePath, { loading: false, error: null, byLine }))
      } else {
        setBlameCache((prev) => new Map(prev).set(filePath, { loading: false, error: json?.message || 'blame 不可用', byLine }))
      }
    } catch {
      setBlameCache((prev) => new Map(prev).set(filePath, { loading: false, error: 'blame 请求失败', byLine: new Map() }))
    } finally {
      blameInflightRef.current.delete(filePath)
    }
  }, [blameEnabled, blameCache, fixtureDiff, paneId, apiOrigin])

  // Automatically fetch blame lazily for the active/focused single file
  useEffect(() => {
    if (!blameEnabled) return
    const targetFile = selectedPath || (visibleFiles.length === 1 ? visibleFiles[0].path : null)
    if (targetFile) {
      const fileObj = mergedFiles.find((f) => f.path === targetFile)
      if (fileObj && fileObj.status !== '?' && !fileObj.isBinary) {
        void ensureBlame(targetFile)
      }
    }
  }, [blameEnabled, selectedPath, visibleFiles, mergedFiles, ensureBlame])

  // Load File History when drawer opens or target file changes
  const loadHistory = useCallback(async (fileOpt) => {
    if (fixtureDiff) {
      const commits = Array.isArray(fixtureDiff.history) ? fixtureDiff.history : []
      setHistoryData({ loading: false, error: null, commits, file: fileOpt || null })
      return
    }
    if (!paneId) return
    if (typeof transport?.getGitHistory !== 'function') return
    setHistoryData((prev) => ({ ...prev, loading: true, error: null, file: fileOpt || null }))
    try {
      const json = await transport.getGitHistory(paneId, { file: fileOpt, limit: 20 })
      if (json?.ok && Array.isArray(json.commits)) {
        setHistoryData({ loading: false, error: null, commits: json.commits, file: json.file ?? (fileOpt || null) })
      } else {
        setHistoryData({ loading: false, error: json?.message || '无法加载提交历史', commits: [], file: fileOpt || null })
      }
    } catch {
      setHistoryData({ loading: false, error: '历史记录接口不可达', commits: [], file: fileOpt || null })
    }
  }, [paneId, apiOrigin, fixtureDiff])

  useEffect(() => {
    if (!historyOpen) return
    void loadHistory(historyScopeFile)
  }, [historyOpen, historyScopeFile, loadHistory])

  const handleGitAction = useCallback(async (action, filePath = null, confirm = false) => {
    if (!canWrite || !paneId || fixtureDiff) return
    const isBatch = action === 'stage-all' || action === 'unstage-all'
    if (!isBatch && !filePath) return
    setActionBusyPath(isBatch ? '__all__' : filePath)
    try {
      let json = null
      if (typeof transport?.gitAction === 'function') {
        json = await transport.gitAction(paneId, {
          action,
          ...(filePath ? { file: filePath } : {}),
          ...(confirm ? { confirm: true } : {}),
        })
      }
      if (!json?.ok) {
        const msg = json?.message || `Git ${action} 失败`
        onNotice?.({ tone: 'error', text: msg })
        setError(msg)
      } else {
        const verbLabel = action === 'stage-all'
          ? '已暂存全部变更'
          : action === 'unstage-all'
            ? '已取消暂存全部变更'
            : action === 'stage'
              ? `已暂存：${filePath}`
              : action === 'unstage'
                ? `已取消暂存：${filePath}`
                : `已丢弃修改：${filePath}`
        onNotice?.({ tone: 'success', text: verbLabel })
        setDiscardTarget(null)
        setBlameCache(new Map())
        blameInflightRef.current.clear()
        setExpandedContext(new Map())
        await loadGit(activeBase, ignoreWhitespace)
      }
    } catch {
      onNotice?.({ tone: 'error', text: '无法执行 Git 操作' })
    } finally {
      setActionBusyPath(null)
    }
  }, [canWrite, paneId, fixtureDiff, transport, apiOrigin, onNotice, loadGit, activeBase, ignoreWhitespace])

  const handleRequestReview = useCallback(() => {
    if (typeof onRequestReview !== 'function' || mergedFiles.length === 0) return
    const prompt = buildDiffReviewPrompt({
      branch: gitData?.branch,
      files: mergedFiles,
      diff: gitData?.diff ?? '',
    })
    onRequestReview(prompt)
  }, [onRequestReview, gitData?.branch, gitData?.diff, mergedFiles])

  const handleReviewHunk = useCallback((filePath, hunk) => {
    if (typeof onRequestReview !== 'function') return
    const patch = buildHunkPatch(filePath, hunk)
    const prompt = [
      `请重点审查文件 \`${filePath}\` 的以下变更片段（${hunk.header}），指出潜在 Bug 或改进建议：`,
      '',
      '```diff',
      patch,
      '```',
    ].join('\n')
    onRequestReview(prompt)
  }, [onRequestReview])

  const handleSubmitLineComment = useCallback((payload) => {
    setCommentTarget(null)
    setCommentedLines((prev) => {
      const next = new Set(prev)
      next.add(`${payload.file}:${payload.line}`)
      return next
    })
    if (typeof onInsertComment === 'function') {
      onInsertComment(payload)
      onNotice?.({ tone: 'success', text: `已将 ${payload.file}:${payload.line} 的审查评论插入输入框` })
      return
    }
    if (typeof onRequestReview === 'function') {
      const formatted = [
        `关于 \`${payload.file}:${payload.line}\` 的审查批注：`,
        payload.code ? `> \`${payload.code.trim()}\`` : null,
        '',
        payload.comment,
      ].filter((v) => v !== null).join('\n')
      onRequestReview(formatted)
      onNotice?.({ tone: 'info', text: `已生成 ${payload.file}:${payload.line} 的审查提示词` })
    }
  }, [onInsertComment, onRequestReview, onNotice])

  const handleHoverLine = useCallback((rowKey, lineMeta = null) => {
    setActiveLineKey(rowKey)
    if (lineMeta) activeLineMetaRef.current = lineMeta
  }, [])

  const handleSelectLine = useCallback((rowKey, lineMeta = null) => {
    setSelectedLineKey(rowKey)
    if (lineMeta) activeLineMetaRef.current = lineMeta
  }, [])

  const handleJumpHunk = useCallback((filePath, totalHunks, delta) => {
    if (totalHunks <= 0) return
    const cur = hunkCursorByFile.get(filePath) ?? 0
    const nextIdx = (cur + delta + totalHunks) % totalHunks
    setHunkCursorByFile((prev) => new Map(prev).set(filePath, nextIdx))
    const hunkId = `${filePath}#hunk-${nextIdx}`
    setActiveHunkId(hunkId)
    const root = containerRef.current
    const selector = `[data-hunk-id="${hunkId.replace(/"/g, '\\"')}"]`
    const target = root?.querySelector?.(selector)
    target?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }, [hunkCursorByFile])

  const handleToggleDir = useCallback((dirPath) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(dirPath)) next.delete(dirPath)
      else next.add(dirPath)
      return next
    })
  }, [])

  const handleMinimapClick = useCallback((e, mark = null) => {
    const scrollEl = diffScrollRef.current
    if (scrollEl && scrollEl.scrollHeight > scrollEl.clientHeight + 4) {
      let ratio = mark ? mark.position : 0
      if (!mark) {
        const rect = e.currentTarget.getBoundingClientRect()
        if (rect.height > 0) {
          ratio = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
        }
      }
      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight)
      if (typeof scrollEl.scrollTo === 'function') {
        scrollEl.scrollTo({ top: Math.round(ratio * maxScroll), behavior: 'smooth' })
      } else {
        scrollEl.scrollTop = Math.round(ratio * maxScroll)
      }
      return
    }
    if (mark && mark.filePath) {
      const hunkId = `${mark.filePath}#hunk-${mark.hunkIndex}`
      const target = containerRef.current?.querySelector?.(`[data-hunk-id="${hunkId.replace(/"/g, '\\"')}"]`)
      target?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    }
  }, [])

  // V7 Keyboard flow: j/k (next/prev hunk), [/] (prev/next file), c (comment on active line)
  const handleDiffKeyDown = useCallback((e) => {
    if (!e || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
    const tag = e.target?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return

    const key = e.key
    if (key === 'j' || key === 'k') {
      if (flatHunks.length === 0) return
      e.preventDefault()
      const delta = key === 'j' ? 1 : -1
      const curIdx = activeHunkIdxRef.current
      const nextIdx = curIdx < 0
        ? (delta > 0 ? 0 : flatHunks.length - 1)
        : (curIdx + delta + flatHunks.length) % flatHunks.length
      activeHunkIdxRef.current = nextIdx
      const item = flatHunks[nextIdx]
      setActiveHunkId(item.hunkId)
      setHunkCursorByFile((prev) => new Map(prev).set(item.filePath, item.hunkIndex))
      if (item.defaultLineMeta) {
        activeLineMetaRef.current = item.defaultLineMeta
        setSelectedLineKey(item.defaultLineMeta.rowKey)
      }
      const target = containerRef.current?.querySelector?.(`[data-hunk-id="${item.hunkId.replace(/"/g, '\\"')}"]`)
      target?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
      return
    }

    if (key === '[' || key === ']') {
      if (filteredFiles.length === 0) return
      e.preventDefault()
      const curFileIdx = selectedPath ? filteredFiles.findIndex((f) => f.path === selectedPath) : -1
      const delta = key === ']' ? 1 : -1
      const nextFileIdx = curFileIdx < 0
        ? (delta > 0 ? 0 : filteredFiles.length - 1)
        : (curFileIdx + delta + filteredFiles.length) % filteredFiles.length
      const nextFile = filteredFiles[nextFileIdx]
      if (nextFile) {
        setSelectedPath(nextFile.path)
        activeHunkIdxRef.current = -1
        setActiveHunkId(null)
        if (diffScrollRef.current) diffScrollRef.current.scrollTop = 0
      }
      return
    }

    if (key === 'c') {
      const targetMeta = activeLineMetaRef.current ?? flatHunks[Math.max(0, activeHunkIdxRef.current)]?.defaultLineMeta
      if (!targetMeta) return
      e.preventDefault()
      setCommentTarget(targetMeta)
    }
  }, [flatHunks, filteredFiles, selectedPath])

  const isCustomCommitBase = !DIFF_BASES.some((b) => b.id === activeBase)
  const effectiveMode = isNarrow ? 'unified' : viewMode
  const canStageActions = canWrite && (activeBase === 'working' || activeBase === 'staged') && !fixtureDiff
  const canExpandContext = Boolean(gitData?.isGit && (fixtureDiff?.context || paneId))

  if (!pane) {
    return (
      <div className="dsh-fleet-empty">
        <strong>未选择面板</strong>
        <span>选择一个 Agent 面板以查看其工作区 Git 变更。</span>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className="dsh-fleet-diff-root"
      tabIndex={0}
      onKeyDown={handleDiffKeyDown}
      style={{ display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0, flex: '1 1 auto', outline: 'none' }}
    >
      {/* Top V7 Single-Row Non-Wrapping GitLens Toolbar */}
      <div
        className="dsh-fleet-diff-toolbar dsh-fleet-diff-toolbar--single-row"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          flexWrap: 'nowrap',
          overflowX: 'auto',
          scrollbarWidth: 'none',
          padding: '2px 0 4px',
        }}
      >
        {/* Left: Branch + optional PR badge + Base selector + totals */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'nowrap', flexShrink: 0, whiteSpace: 'nowrap' }}>
          {gitData?.isGit && (
            <span
              className="dsh-fleet-pill"
              style={{ fontFamily: 'var(--fleet-mono)', color: 'var(--fleet-text)', maxWidth: 138, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              title={gitData.branch || 'HEAD'}
            >
              <IconGitBranch size={12} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{gitData.branch || 'HEAD'}</span>
            </span>
          )}
          {gitData?.isGit && branches.length > 0 && (
            <AppleSelect
              value={branches.find((item) => item.current)?.name || gitData.branch || ''}
              options={branches.filter((item) => !item.remote).map((item) => ({ value: item.name, label: item.name, description: item.upstream || '' }))}
              onChange={(value) => void runWorkstationAction('checkout', { branch: value })}
              ariaLabel="当前分支"
              title="切换分支"
            />
          )}
          {gitData?.isGit && (
            <button type="button" className="dsh-fleet-ghost-btn" onClick={() => { const name = globalThis.prompt?.('新分支名称'); if (name) void runWorkstationAction('create-branch', { name }) }}>
              + 新分支
            </button>
          )}
          {gitData?.isGit && (
            <button type="button" className="dsh-fleet-ghost-btn" onClick={() => void runWorkstationAction('stash-push', { message: 'WIP' })} title="保存贮藏">
              贮藏 {stashes.length}
            </button>
          )}
          {gitData?.isGit && (
            <div role="group" aria-label="工作台模式" className="dsh-fleet-diff-mode-seg">
              <button type="button" aria-pressed={workstationMode === 'workspace'} className="dsh-fleet-ghost-btn" onClick={() => setWorkstationMode('workspace')}>工作区变更</button>
              <button type="button" aria-pressed={workstationMode === 'graph'} className="dsh-fleet-ghost-btn" onClick={() => setWorkstationMode('graph')}>提交图谱</button>
            </div>
          )}
          {gitData?.isGit && ((gitData.ahead ?? 0) > 0 || (gitData.behind ?? 0) > 0) && (
            <span className="dsh-fleet-pill dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)' }}>
              {(gitData.ahead ?? 0) > 0 ? `↑${gitData.ahead}` : ''}
              {(gitData.ahead ?? 0) > 0 && (gitData.behind ?? 0) > 0 ? ' ' : ''}
              {(gitData.behind ?? 0) > 0 ? `↓${gitData.behind}` : ''}
            </span>
          )}

          {/* Optional Subtle Read-Only PR Badge (visible only when an open PR exists) */}
          {resolvedPr && (
            resolvedPr.url ? (
              <a
                href={resolvedPr.url}
                target="_blank"
                rel="noopener noreferrer"
                className="dsh-fleet-pill dsh-fleet-diff-pr-badge"
                title={resolvedPr.title ? `#${resolvedPr.number} ${resolvedPr.title}` : `Pull Request #${resolvedPr.number}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  textDecoration: 'none',
                  fontFamily: 'var(--fleet-mono)',
                  fontSize: 10.5,
                  color: 'var(--fleet-accent)',
                }}
              >
                <IconLink size={11} />
                <span>#{resolvedPr.number} PR</span>
              </a>
            ) : (
              <span
                className="dsh-fleet-pill dsh-fleet-diff-pr-badge"
                title={resolvedPr.title ? `#${resolvedPr.number} ${resolvedPr.title}` : `Pull Request #${resolvedPr.number}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontFamily: 'var(--fleet-mono)',
                  fontSize: 10.5,
                  color: 'var(--fleet-accent)',
                }}
              >
                <IconLink size={11} />
                <span>#{resolvedPr.number} PR</span>
              </span>
            )
          )}

          {/* GitLens Base Selector */}
          {gitData?.isGit && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <DshSegmentedControl
                size="sm"
                value={DIFF_BASES.some((b) => b.id === activeBase) ? activeBase : ''}
                options={DIFF_BASES.map((b) => ({ value: b.id, label: b.label }))}
                onChange={(next) => { if (next) setActiveBase(next) }}
                fallback={(
                  <div
                    className="dsh-fleet-diff-base-bar"
                    role="group"
                    aria-label="对比基准选择"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      flexWrap: 'nowrap',
                      padding: 2,
                      borderRadius: 7,
                      border: '0.5px solid var(--fleet-border)',
                      background: 'var(--fleet-bg-subtle)',
                      gap: 2,
                    }}
                  >
                    {DIFF_BASES.map((b) => {
                      const active = activeBase === b.id
                      return (
                        <button
                          key={b.id}
                          type="button"
                          aria-pressed={active}
                          className={`dsh-fleet-diff-seg-btn ${active ? 'dsh-fleet-diff-seg-btn--active' : ''}`}
                          onClick={() => setActiveBase(b.id)}
                          style={{
                            padding: '2px 6px',
                            borderRadius: 5,
                            border: 'none',
                            fontSize: 11,
                            fontWeight: active ? 580 : 420,
                            background: active ? 'var(--fleet-bg)' : 'transparent',
                            color: active ? 'var(--fleet-text)' : 'var(--fleet-text-2)',
                            boxShadow: active ? '0 0.5px 1.5px rgba(0, 0, 0, 0.08)' : 'none',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {b.label}
                        </button>
                      )
                    })}
                  </div>
                )}
              />
              <button
                type="button"
                aria-pressed={isCustomCommitBase || historyOpen}
                className={`dsh-fleet-ghost-btn dsh-fleet-diff-seg-btn ${isCustomCommitBase ? 'dsh-fleet-ghost-btn--active dsh-fleet-diff-seg-btn--active' : ''}`}
                onClick={() => {
                  setHistoryScopeFile(selectedPath || null)
                  setHistoryOpen((v) => !v)
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '2px 7px',
                  borderRadius: 6,
                  fontSize: 11,
                  fontWeight: isCustomCommitBase ? 580 : 450,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                <IconGitCommit size={11} />
                <span>{isCustomCommitBase ? activeBase.slice(0, 7) : '提交'}</span>
              </button>
            </div>
          )}

          {mergedFiles.length > 0 && (
            <span className="dsh-fleet-num" style={{ fontSize: 11, fontFamily: 'var(--fleet-mono)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span style={{ color: 'var(--fl-diff-add-marker, var(--fleet-c-success))' }}>+{totals.added}</span>
              <span style={{ color: 'var(--fl-diff-del-marker, var(--fleet-c-error))' }}>-{totals.removed}</span>
            </span>
          )}
        </div>

        {/* Right: -w, Tree, Unified|Split, 自动换行, Blame, 历史, 审查, 刷新 */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'nowrap', flexShrink: 0, whiteSpace: 'nowrap' }}>
          {gitData?.isGit && (
            <>
              <button
                type="button"
                className={`dsh-fleet-ghost-btn ${ignoreWhitespace ? 'dsh-fleet-ghost-btn--active' : ''}`}
                aria-pressed={ignoreWhitespace}
                onClick={() => setIgnoreWhitespace((v) => !v)}
                title="忽略空白差异 (git diff -w)"
              >
                <span>-w</span>
              </button>

              {mergedFiles.length > 0 && (
                <>
                  <button
                    type="button"
                    className={`dsh-fleet-ghost-btn ${treeOpen ? 'dsh-fleet-ghost-btn--active' : ''}`}
                    aria-pressed={treeOpen}
                    onClick={() => setTreeOpen((v) => !v)}
                    title="显示/折叠文件目录树 ([ / ] 切换文件)"
                  >
                    <IconFolder size={12} />
                    <span>文件树</span>
                  </button>

                  <DshSegmentedControl
                    size="sm"
                    value={effectiveMode}
                    options={[
                      { value: 'unified', label: 'Unified' },
                      { value: 'split', label: 'Split', disabled: isNarrow },
                    ]}
                    onChange={(next) => {
                      if (next === 'split' && !isNarrow) setViewMode('split')
                      else if (next === 'unified') setViewMode('unified')
                    }}
                    fallback={(
                      <div
                        role="group"
                        aria-label="Diff 视图模式"
                        className="dsh-fleet-diff-mode-seg"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          padding: 2,
                          borderRadius: 6,
                          border: '0.5px solid var(--fleet-border)',
                          background: 'var(--fleet-bg-subtle)',
                          gap: 2,
                        }}
                      >
                        <button
                          type="button"
                          aria-pressed={effectiveMode === 'unified'}
                          onClick={() => setViewMode('unified')}
                          style={{
                            padding: '2px 6px',
                            borderRadius: 4,
                            border: 'none',
                            fontSize: 11,
                            fontWeight: effectiveMode === 'unified' ? 560 : 400,
                            background: effectiveMode === 'unified' ? 'var(--fleet-bg)' : 'transparent',
                            color: effectiveMode === 'unified' ? 'var(--fleet-text)' : 'var(--fleet-text-2)',
                            cursor: 'pointer',
                          }}
                        >
                          Unified
                        </button>
                        <button
                          type="button"
                          aria-pressed={effectiveMode === 'split'}
                          disabled={isNarrow}
                          title={isNarrow ? '容器宽度小于 640px，自动切换为 Unified' : '左右分栏对比（双向同步滚动）'}
                          onClick={() => setViewMode('split')}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            padding: '2px 6px',
                            borderRadius: 4,
                            border: 'none',
                            fontSize: 11,
                            fontWeight: effectiveMode === 'split' ? 560 : 400,
                            background: effectiveMode === 'split' ? 'var(--fleet-bg)' : 'transparent',
                            color: isNarrow
                              ? 'var(--fleet-text-3)'
                              : (effectiveMode === 'split' ? 'var(--fleet-text)' : 'var(--fleet-text-2)'),
                            cursor: isNarrow ? 'not-allowed' : 'pointer',
                            opacity: isNarrow ? 0.55 : 1,
                          }}
                        >
                          <IconSplit size={11} />
                          <span>Split</span>
                        </button>
                      </div>
                    )}
                  />

                  <button
                    type="button"
                    className={`dsh-fleet-ghost-btn dsh-fleet-diff-wrap-btn ${wrapLines ? 'dsh-fleet-ghost-btn--active' : ''}`}
                    aria-pressed={wrapLines}
                    onClick={() => setWrapLines((v) => !v)}
                    title="自动换行（长代码行软折行）"
                  >
                    <IconWrap size={12} />
                    <span>自动换行</span>
                  </button>

                  <button
                    type="button"
                    className={`dsh-fleet-ghost-btn ${blameEnabled ? 'dsh-fleet-ghost-btn--active' : ''}`}
                    aria-pressed={blameEnabled}
                    onClick={() => setBlameEnabled((v) => !v)}
                    title="行尾 GitLens 幽灵 Blame 注释"
                  >
                    <span>Blame</span>
                  </button>
                </>
              )}

              <button
                type="button"
                className={`dsh-fleet-ghost-btn ${historyOpen ? 'dsh-fleet-ghost-btn--active' : ''}`}
                aria-pressed={historyOpen}
                onClick={() => {
                  setHistoryScopeFile(selectedPath || null)
                  setHistoryOpen((v) => !v)
                }}
                title="文件/仓库提交历史抽屉"
              >
                <IconHistory size={12} />
                <span>历史</span>
              </button>
            </>
          )}

          {typeof onRequestReview === 'function' && mergedFiles.length > 0 && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
              onClick={handleRequestReview}
              title="让 Agent 审查此 Diff（快捷键：j/k 切换区块 · [/] 切换文件 · c 行内批注）"
            >
              审查 Diff
            </button>
          )}

          <button
            type="button"
            className="dsh-fleet-ghost-btn"
            disabled={loading}
            onClick={() => {
              setBlameCache(new Map())
              blameInflightRef.current.clear()
              setExpandedContext(new Map())
              void loadGit(activeBase, ignoreWhitespace)
            }}
            title={loading ? '正在刷新 Git 变更…' : '刷新 Git 变更'}
            aria-label="刷新 Git 变更"
          >
            <IconRefresh size={12} />
          </button>
        </div>
      </div>

      {workstationMode === 'workspace' && gitData?.isGit && canWrite && (
        <section className="dsh-git-commit-box" style={{ display: 'grid', gap: 6, padding: 8, border: '0.5px solid var(--fleet-border)', borderRadius: 8 }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <input value={commitMessage} onChange={(event) => setCommitMessage(event.target.value)} placeholder="提交摘要" aria-label="提交摘要" style={{ flex: 1 }} />
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--primary" disabled={!commitMessage.trim()} onClick={commitWorkstation}>提交 ({stagedFiles.length})</button>
          </div>
          <textarea value={commitDetails} onChange={(event) => setCommitDetails(event.target.value)} placeholder="详细说明（可选）" aria-label="提交详细说明" rows={2} />
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11 }}><input type="checkbox" checked={amend} onChange={(event) => setAmend(event.target.checked)} /> Amend</label>
        </section>
      )}

      {/* Custom Commit Base Banner */}
      {isCustomCommitBase && (
        <div
          className="dsh-fleet-banner dsh-fleet-banner--info"
          style={{ borderRadius: 8, border: '0.5px solid var(--fleet-border)', padding: '6px 10px' }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <IconGitCommit size={13} />
            <span>正在对比历史提交 <code>{activeBase.slice(0, 10)}</code></span>
          </span>
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => setActiveBase('working')}>
            返回工作区变更
          </button>
        </div>
      )}

      {/* Floating GitLens Commit Detail Card */}
      {blameCard && (
        <div
          className="dsh-fleet-diff-blame-card"
          role="dialog"
          aria-label="Blame 提交详情"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            padding: '8px 12px',
            borderRadius: 9,
            border: '0.5px solid var(--fleet-border-strong)',
            background: 'var(--fleet-card)',
            boxShadow: '0 4px 14px rgba(0, 0, 0, 0.08)',
            fontSize: 12,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
              <IconGitCommit size={13} />
              <code style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11.5, color: 'var(--fleet-accent)' }}>
                {blameCard.blame.shortSha || String(blameCard.blame.sha || '').slice(0, 7)}
              </code>
              <strong style={{ fontWeight: 580 }}>{blameCard.blame.author}</strong>
              <span style={{ color: 'var(--fleet-text-3)', fontSize: 11 }}>
                {blameCard.blame.relativeTime || formatRelativeTime(blameCard.blame.timeMs)}
              </span>
              <span style={{ color: 'var(--fleet-text-3)', fontSize: 11, fontFamily: 'var(--fleet-mono)' }}>
                {blameCard.file}:{blameCard.line}
              </span>
            </div>
            <div style={{ color: 'var(--fleet-text-2)', fontSize: 12 }}>
              {blameCard.blame.summary || '（无提交说明）'}
            </div>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {blameCard.blame.sha && !/^0+$/.test(blameCard.blame.sha) && (
              <>
                <button
                  type="button"
                  className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
                  onClick={() => {
                    setActiveBase(blameCard.blame.sha)
                    setBlameCard(null)
                  }}
                >
                  对比此提交
                </button>
                <button
                  type="button"
                  className="dsh-fleet-ghost-btn"
                  onClick={() => flashCopy(`sha:${blameCard.blame.sha}`, blameCard.blame.sha)}
                >
                  {copiedKey === `sha:${blameCard.blame.sha}` ? <IconCheck size={12} /> : <IconCopy size={12} />}
                  <span>SHA</span>
                </button>
              </>
            )}
            <button type="button" className="dsh-fleet-ghost-btn" onClick={() => setBlameCard(null)} aria-label="关闭提交卡片">
              <IconClose size={12} />
            </button>
          </div>
        </div>
      )}

      {/* Error state */}
      {error && (
        <div className="dsh-fleet-banner dsh-fleet-banner--error" style={{ borderRadius: 8, border: '0.5px solid var(--fleet-border)' }}>
          <span>{error}</span>
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => void loadGit(activeBase, ignoreWhitespace)}>
            重试
          </button>
        </div>
      )}

      {/* Truncated warning */}
      {gitData?.truncated && (
        <div className="dsh-fleet-readonly-notice">
          <span>Diff 内容超过体积上限，已截断展示尾部内容。</span>
        </div>
      )}

      {/* Honest empty states */}
      {!loading && !error && gitData && !gitData.isGit && (
        <div className="dsh-fleet-empty">
          <strong>当前目录不是 Git 仓库</strong>
          <span style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11 }}>{pane.cwd || '—'}</span>
        </div>
      )}

      {!loading && !error && gitData?.isGit && mergedFiles.length === 0 && !historyOpen && (
        <div className="dsh-fleet-empty">
          <strong>{activeBase === 'staged' ? '暂无已暂存变更' : '工作区干净'}</strong>
          <span>
            分支 {gitData.branch || 'HEAD'} 在当前对比基准下暂无文件变更，可切换基准或打开「历史」查看提交记录。
          </span>
        </div>
      )}

      {loading && !gitData && (
        <div className="dsh-fleet-empty">
          <span>正在读取 Git 变更…</span>
        </div>
      )}

      {/* Main 3-Zone GitLens Workspace: [Staged/Unstaged File Tree] | [Sticky Diff + Overview Minimap] | [History Drawer] */}
      {workstationMode === 'graph' && gitData?.isGit && (
        <section className="dsh-git-graph-panel" style={{ border: '0.5px solid var(--fleet-border)', borderRadius: 10, padding: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong>提交图谱</strong>
            <span className="dsh-fleet-num" style={{ color: 'var(--fleet-text-3)' }}>{graphData?.commits?.length || 0} 个提交</span>
          </div>
          <GitCommitGraph data={graphData} selectedHash={selectedCommit?.hash} onSelect={async (commit) => {
            setSelectedCommit(commit)
            const detail = await workstationApi?.gitCommit?.(paneId, commit.hash)
            if (detail?.ok) setGitData({ ...gitData, diff: detail.diff || '', files: detail.files || [], isGit: true, branch: gitData.branch })
          }} />
        </section>
      )}
      {workstationMode !== 'graph' && (mergedFiles.length > 0 || historyOpen) && (() => {
        const showTreeSidebar = treeOpen && mergedFiles.length > 0 && !(historyOpen && isTightDualSide)
        return (
        <div
          className="dsh-fleet-diff-workspace"
          style={{
            display: 'grid',
            gridTemplateColumns: [
              showTreeSidebar && !isNarrow ? '232px' : null,
              'minmax(0, 1fr)',
              historyOpen && !isNarrow ? '248px' : null,
            ].filter(Boolean).join(' '),
            gap: 10,
            alignItems: 'start',
            minWidth: 0,
            flex: '1 1 auto',
          }}
        >
          {/* Left: Collapsible VS Code Source Control Dual-Section File Tree Sidebar */}
          {showTreeSidebar && (
            <aside
              className="dsh-fleet-diff-tree-sidebar"
              aria-label="变更文件目录树"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: 8,
                borderRadius: 10,
                border: '0.5px solid var(--fleet-border)',
                background: 'var(--fleet-card)',
                maxHeight: isNarrow ? 220 : '72vh',
                overflowY: 'auto',
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <input
                  type="search"
                  className="dsh-fleet-diff-filter"
                  value={fileFilter}
                  onChange={(e) => setFileFilter(e.target.value)}
                  placeholder="筛选文件…"
                  aria-label="筛选变更文件"
                  style={{
                    flex: '1 1 auto',
                    minWidth: 0,
                    height: 26,
                    padding: '2px 8px',
                    borderRadius: 6,
                    border: '0.5px solid var(--fleet-border)',
                    background: 'var(--fleet-bg)',
                    color: 'var(--fleet-text)',
                    fontSize: 11.5,
                    outline: 'none',
                  }}
                />
                {fileFilter && (
                  <button
                    type="button"
                    className="dsh-fleet-ghost-btn"
                    onClick={() => setFileFilter('')}
                    aria-label="清空文件筛选"
                  >
                    <IconClose size={11} />
                  </button>
                )}
              </div>

              {filteredFiles.length > 1 && (
                <button
                  type="button"
                  onClick={() => setSelectedPath(null)}
                  className="dsh-fleet-diff-tree-all"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '4px 8px',
                    borderRadius: 5,
                    border: 'none',
                    background: selectedPath === null
                      ? 'color-mix(in srgb, var(--fleet-accent) 13%, transparent)'
                      : 'transparent',
                    color: 'var(--fleet-text)',
                    fontSize: 11,
                    fontWeight: selectedPath === null ? 580 : 440,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span>全部变更 ({filteredFiles.length})</span>
                  <span className="dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)', display: 'inline-flex', gap: 4 }}>
                    <span style={{ color: 'var(--fl-diff-add-marker, var(--fleet-c-success))' }}>+{totals.added}</span>
                    <span style={{ color: 'var(--fl-diff-del-marker, var(--fleet-c-error))' }}>-{totals.removed}</span>
                  </span>
                </button>
              )}

              {filteredFiles.length === 0 ? (
                <div style={{ padding: '8px', fontSize: 11.5, color: 'var(--fleet-text-3)' }}>
                  无匹配文件
                </div>
              ) : useDualSections ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {/* Section 1: 已暂存 (N) */}
                  {(stagedFiles.length > 0 || activeBase === 'staged') && (
                    <div className="dsh-fleet-diff-tree-section dsh-fleet-diff-tree-section--staged">
                      <div
                        className="dsh-fleet-diff-tree-section-head"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 4,
                          padding: '3px 4px',
                          fontSize: 10.5,
                          fontWeight: 600,
                          color: 'var(--fleet-text-2)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setStagedCollapsed((v) => !v)}
                          aria-expanded={!stagedCollapsed}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            border: 'none',
                            background: 'transparent',
                            color: 'inherit',
                            font: 'inherit',
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        >
                          {stagedCollapsed ? <IconChevronRight size={11} /> : <IconChevronDown size={11} />}
                          <span>已暂存 ({stagedFiles.length})</span>
                        </button>
                        {canStageActions && stagedFiles.length > 0 && (
                          <button
                            type="button"
                            className="dsh-fleet-ghost-btn dsh-fleet-diff-batch-btn"
                            disabled={actionBusyPath === '__all__'}
                            onClick={() => void handleGitAction('unstage-all', null, false)}
                            title="取消暂存全部已暂存文件 (git reset HEAD)"
                            style={{ padding: '1px 5px', fontSize: 10 }}
                          >
                            全部取消暂存
                          </button>
                        )}
                      </div>
                      {!stagedCollapsed && (
                        <div role="list" aria-label="已暂存文件列表" style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                          <FileTreeBranch
                            nodes={stagedTree}
                            collapsedDirs={collapsedDirs}
                            onToggleDir={handleToggleDir}
                            selectedPath={selectedPath}
                            onSelectFile={setSelectedPath}
                            canStageActions={canStageActions}
                            activeBase={activeBase}
                            sectionMode="staged"
                            actionBusyPath={actionBusyPath}
                            onGitAction={(act, fp) => void handleGitAction(act, fp, false)}
                            onRequestDiscard={(fp) => setDiscardTarget(fp)}
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Section 2: 工作区变更 (N) */}
                  {activeBase === 'working' && unstagedFiles.length > 0 && (
                    <div className="dsh-fleet-diff-tree-section dsh-fleet-diff-tree-section--unstaged">
                      <div
                        className="dsh-fleet-diff-tree-section-head"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 4,
                          padding: '3px 4px',
                          fontSize: 10.5,
                          fontWeight: 600,
                          color: 'var(--fleet-text-2)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setUnstagedCollapsed((v) => !v)}
                          aria-expanded={!unstagedCollapsed}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            border: 'none',
                            background: 'transparent',
                            color: 'inherit',
                            font: 'inherit',
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        >
                          {unstagedCollapsed ? <IconChevronRight size={11} /> : <IconChevronDown size={11} />}
                          <span>工作区变更 ({unstagedFiles.length})</span>
                        </button>
                        {canStageActions && (
                          <button
                            type="button"
                            className="dsh-fleet-ghost-btn dsh-fleet-diff-batch-btn"
                            disabled={actionBusyPath === '__all__'}
                            onClick={() => void handleGitAction('stage-all', null, false)}
                            title="暂存全部工作区变更 (git add -A)"
                            style={{ padding: '1px 5px', fontSize: 10 }}
                          >
                            全部暂存
                          </button>
                        )}
                      </div>
                      {!unstagedCollapsed && (
                        <div role="list" aria-label="工作区变更文件列表" style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                          <FileTreeBranch
                            nodes={unstagedTree}
                            collapsedDirs={collapsedDirs}
                            onToggleDir={handleToggleDir}
                            selectedPath={selectedPath}
                            onSelectFile={setSelectedPath}
                            canStageActions={canStageActions}
                            activeBase={activeBase}
                            sectionMode="unstaged"
                            actionBusyPath={actionBusyPath}
                            onGitAction={(act, fp) => void handleGitAction(act, fp, false)}
                            onRequestDiscard={(fp) => setDiscardTarget(fp)}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div role="list" aria-label="变更文件列表" style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <FileTreeBranch
                    nodes={fileTree}
                    collapsedDirs={collapsedDirs}
                    onToggleDir={handleToggleDir}
                    selectedPath={selectedPath}
                    onSelectFile={setSelectedPath}
                    canStageActions={canStageActions}
                    activeBase={activeBase}
                    actionBusyPath={actionBusyPath}
                    onGitAction={(act, fp) => void handleGitAction(act, fp, false)}
                    onRequestDiscard={(fp) => setDiscardTarget(fp)}
                  />
                </div>
              )}
            </aside>
          )}

          {/* Center: Scrollable Diff Cards with Sticky File Headers + Right-Edge Overview Minimap Rail */}
          <div
            className="dsh-fleet-diff-stage-wrap"
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'stretch',
              gap: 4,
              minWidth: 0,
            }}
          >
            <div
              ref={diffScrollRef}
              className="dsh-fleet-diff-scroll-wrap"
              style={{
                flex: '1 1 auto',
                minWidth: 0,
                maxHeight: isNarrow ? undefined : '72vh',
                overflowY: isNarrow ? 'visible' : 'auto',
                paddingRight: overviewMarks.length > 0 ? 4 : 0,
              }}
            >
              <div className="dsh-fleet-diff-main" style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
                {visibleFiles.map((file) => {
                  const hunks = annotatedByPath.get(file.path) ?? []
                  const isCopied = copiedKey === `path:${file.path}`
                  const fileBlame = blameCache.get(file.path)
                  const currentHunkIdx = hunkCursorByFile.get(file.path) ?? 0
                  const isStagedFile = activeBase === 'staged' || (file.staged && !file.unstaged)

                  return (
                    <section
                      key={file.path}
                      className="dsh-fleet-diff-file-card"
                      onMouseEnter={() => {
                        if (blameEnabled && file.status !== '?' && !file.isBinary && !blameCache.has(file.path)) {
                          void ensureBlame(file.path)
                        }
                      }}
                      style={{
                        borderRadius: 10,
                        border: '0.5px solid var(--fleet-border)',
                        background: 'var(--fleet-bg)',
                        overflow: 'visible',
                        minWidth: 0,
                      }}
                    >
                      {/* Sticky File Header (pinned at top of diff scroll viewport) */}
                      <div
                        className="dsh-fleet-diff-file-head dsh-fleet-diff-file-head--sticky"
                        style={{
                          position: 'sticky',
                          top: 0,
                          zIndex: 4,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                          padding: '6px 10px',
                          borderTopLeftRadius: 10,
                          borderTopRightRadius: 10,
                          borderBottom: '0.5px solid var(--fleet-border)',
                          background: 'var(--fleet-bg-elev)',
                          fontSize: 11.5,
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span
                            style={{
                              ...statusBadgeStyle(file.status),
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: 16,
                              height: 16,
                              borderRadius: 4,
                              borderWidth: 0.5,
                              borderStyle: 'solid',
                              fontFamily: 'var(--fleet-mono)',
                              fontSize: 10,
                              fontWeight: 600,
                              flexShrink: 0,
                            }}
                          >
                            {file.status}
                          </span>
                          <DshFileTypeIcon
                            name={file.path}
                            size={14}
                            fallback={<IconFile size={12} style={{ color: 'var(--fleet-text-3)' }} />}
                          />
                          <span
                            style={{
                              fontFamily: 'var(--fleet-mono)',
                              fontWeight: 560,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={file.path}
                          >
                            {renderSplitFilePath(file.path)}
                          </span>
                        </span>

                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                          <span className="dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <span style={{ color: 'var(--fl-diff-add-marker, var(--fleet-c-success))' }}>+{file.added}</span>
                            <span style={{ color: 'var(--fl-diff-del-marker, var(--fleet-c-error))' }}>-{file.removed}</span>
                            <DiffStatMicroBar added={file.added} removed={file.removed} />
                          </span>

                          {hunks.length > 1 && (
                            <span className="dsh-fleet-diff-hunk-nav" style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                              <button
                                type="button"
                                className="dsh-fleet-ghost-btn"
                                onClick={() => handleJumpHunk(file.path, hunks.length, -1)}
                                title="上一处变更 (k)"
                                aria-label="上一处变更"
                              >
                                <IconArrowUp size={11} />
                              </button>
                              <span className="dsh-fleet-num" style={{ fontSize: 10.5, color: 'var(--fleet-text-3)' }}>
                                {currentHunkIdx + 1}/{hunks.length}
                              </span>
                              <button
                                type="button"
                                className="dsh-fleet-ghost-btn"
                                onClick={() => handleJumpHunk(file.path, hunks.length, 1)}
                                title="下一处变更 (j)"
                                aria-label="下一处变更"
                              >
                                <IconArrowDown size={11} />
                              </button>
                            </span>
                          )}

                          {canStageActions && (
                            <>
                              <button
                                type="button"
                                className="dsh-fleet-ghost-btn"
                                disabled={actionBusyPath === file.path || actionBusyPath === '__all__'}
                                onClick={() => void handleGitAction(isStagedFile ? 'unstage' : 'stage', file.path, false)}
                              >
                                <span>{isStagedFile ? '取消暂存' : '暂存'}</span>
                              </button>
                              {activeBase === 'working' && file.status !== '?' && (
                                <button
                                  type="button"
                                  className="dsh-fleet-ghost-btn dsh-fleet-more-item--danger"
                                  disabled={actionBusyPath === file.path || actionBusyPath === '__all__'}
                                  onClick={() => setDiscardTarget(file.path)}
                                  title={`丢弃 ${file.path} 的未暂存修改`}
                                >
                                  <IconTrash size={11} />
                                </button>
                              )}
                            </>
                          )}

                          <button
                            type="button"
                            className="dsh-fleet-ghost-btn"
                            onClick={() => {
                              setHistoryScopeFile(file.path)
                              setHistoryOpen(true)
                            }}
                            title={`查看 ${file.path} 的 Git 历史`}
                          >
                            <IconHistory size={11} />
                          </button>

                          <button
                            type="button"
                            className="dsh-fleet-ghost-btn"
                            onClick={() => flashCopy(`path:${file.path}`, file.path)}
                            title={`复制路径 ${file.path}`}
                          >
                            {isCopied ? <IconCheck size={12} /> : <IconCopy size={12} />}
                            <span>{isCopied ? '已复制' : '复制'}</span>
                          </button>
                        </span>
                      </div>

                      {/* Diff Content Body */}
                      {file.isBinary ? (
                        <div style={{ padding: '10px 12px', fontSize: 12, color: 'var(--fleet-text-3)' }}>
                          二进制文件变更，不支持文本 diff 预览。
                        </div>
                      ) : file.hunks.length === 0 ? (
                        <div style={{ padding: '10px 12px', fontSize: 12, color: 'var(--fleet-text-3)' }}>
                          {file.status === '?' ? '未跟踪的新文件（尚未 git add），暂未包含在 git diff 中。' : '无文本行变更。'}
                        </div>
                      ) : effectiveMode === 'split' ? (
                        <SplitColumns
                          file={file}
                          hunks={hunks}
                          wrap={wrapLines}
                          blameEnabled={blameEnabled}
                          blameByLine={fileBlame?.byLine}
                          activeLineKey={activeLineKey}
                          selectedLineKey={selectedLineKey}
                          activeHunkId={activeHunkId}
                          expandedContext={expandedContext}
                          canExpandContext={canExpandContext && file.status !== 'D' && file.status !== '?'}
                          onExpandContext={handleExpandContext}
                          onHoverLine={handleHoverLine}
                          onSelectLine={handleSelectLine}
                          onOpenBlameCard={setBlameCard}
                          onHoverBlameStart={handleHoverBlameStart}
                          onHoverBlameEnd={handleHoverBlameEnd}
                          onOpenComment={setCommentTarget}
                          commentTarget={commentTarget}
                          onSubmitComment={handleSubmitLineComment}
                          onCancelComment={() => setCommentTarget(null)}
                          onCopyHunk={(fp, hk, hid) => flashCopy(hid, buildHunkPatch(fp, hk))}
                          copiedHunkKey={copiedKey}
                          onReviewHunk={onRequestReview ? handleReviewHunk : null}
                        />
                      ) : (
                        <FileHighlighterScope filePath={file.path}>
                          {(highlighter) => (
                        <div
                          className="dsh-fleet-diff-unified"
                          data-diff-wrap={wrapLines ? '' : undefined}
                          style={{
                            overflowX: wrapLines ? 'hidden' : 'auto',
                            borderBottomLeftRadius: 10,
                            borderBottomRightRadius: 10,
                            font: '12px/22px var(--fleet-mono)',
                          }}
                        >
                          {hunks.map((hunk, hi) => {
                            const hunkId = `${file.path}#hunk-${hi}`
                            const hunkCopied = copiedKey === hunkId
                            const isHunkActive = activeHunkId === hunkId
                            const gap = (canExpandContext && file.status !== 'D' && file.status !== '?')
                              ? buildContextGap(file.path, hunks, hi, expandedContext)
                              : null

                            return (
                              <section
                                key={hi}
                                data-hunk-id={hunkId}
                                className={`dsh-fleet-diff-hunk ${isHunkActive ? 'dsh-fleet-diff-hunk--active' : ''}`}
                              >
                                {gap && gap.direction === 'up' && (
                                  <ContextExpanderBar gap={gap} onExpand={handleExpandContext} />
                                )}

                                {gap && gap.loadedLines.length > 0 && gap.loadedLines.map((ctxRow) => {
                                  const oldLineNum = Math.max(1, ctxRow.line + gap.oldDelta)
                                  return (
                                    <div
                                      key={`ctx-u-${hi}-${ctxRow.line}`}
                                      className="dsh-fleet-diff-line dsh-fleet-diff-line--ctx dsh-fleet-diff-line--ctx-expanded"
                                      style={{
                                        display: 'grid',
                                        gridTemplateColumns: '48px 42px 18px minmax(0, 1fr)',
                                        minHeight: 22,
                                        lineHeight: '22px',
                                        background: 'color-mix(in srgb, var(--fleet-bg-subtle) 55%, transparent)',
                                        whiteSpace: wrapLines ? 'pre-wrap' : 'pre',
                                        minWidth: wrapLines ? '100%' : 'max-content',
                                      }}
                                    >
                                      <span
                                        className="dsh-fleet-diff-gutter dsh-fleet-num"
                                        style={{
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          justifyContent: 'flex-end',
                                          paddingRight: 7,
                                          color: 'var(--fleet-text-3)',
                                          userSelect: 'none',
                                        }}
                                      >
                                        {oldLineNum}
                                      </span>
                                      <span
                                        className="dsh-fleet-diff-gutter dsh-fleet-num"
                                        style={{
                                          paddingRight: 7,
                                          textAlign: 'right',
                                          color: 'var(--fleet-text-3)',
                                          userSelect: 'none',
                                        }}
                                      >
                                        {ctxRow.line}
                                      </span>
                                      <span className="dsh-fleet-diff-sign" style={{ textAlign: 'center', color: 'var(--fleet-text-3)', userSelect: 'none' }}>
                                        {' '}
                                      </span>
                                      <span
                                        className="dsh-fleet-diff-code"
                                        style={{
                                          paddingRight: 16,
                                          overflowWrap: wrapLines ? 'anywhere' : 'normal',
                                        }}
                                      >
                                        {renderSyntaxTokens(ctxRow.text, file.path, `uc-${ctxRow.line}`, highlighter)}
                                      </span>
                                    </div>
                                  )
                                })}

                                {gap && gap.direction === 'between' && (
                                  <ContextExpanderBar gap={gap} onExpand={handleExpandContext} />
                                )}

                                <div
                                  className="dsh-fleet-diff-hunk-header"
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 8,
                                    padding: '3px 10px',
                                    minHeight: 26,
                                    background: isHunkActive
                                      ? 'color-mix(in srgb, var(--fleet-accent) 14%, var(--fleet-bg-subtle))'
                                      : 'color-mix(in srgb, var(--fleet-accent) 7%, var(--fleet-bg-subtle))',
                                    color: 'var(--fleet-text-2)',
                                    borderTop: hi > 0 ? '0.5px solid var(--fleet-border)' : 'none',
                                    borderBottom: '0.5px solid var(--fleet-border)',
                                    whiteSpace: 'pre',
                                    fontSize: 11,
                                  }}
                                >
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{hunk.header}</span>
                                  <span className="dsh-fleet-diff-hunk-actions" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    {canStageActions && (
                                      <button
                                        type="button"
                                        className="dsh-fleet-ghost-btn"
                                        onClick={() => void runWorkstationAction(isStagedFile ? 'unstage-hunk' : 'stage-hunk', { patch: buildHunkPatch(file.path, hunk) })}
                                        title={isStagedFile ? '取消暂存块' : '暂存块'}
                                      >
                                        {isStagedFile ? '取消暂存块' : '暂存块'}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="dsh-fleet-ghost-btn"
                                      onClick={() => flashCopy(hunkId, buildHunkPatch(file.path, hunk))}
                                      title="复制此 Hunk Patch"
                                    >
                                      {hunkCopied ? <IconCheck size={11} /> : <IconCopy size={11} />}
                                      <span>{hunkCopied ? '已复制' : 'Patch'}</span>
                                    </button>
                                    {typeof onRequestReview === 'function' && (
                                      <button
                                        type="button"
                                        className="dsh-fleet-ghost-btn"
                                        onClick={() => handleReviewHunk(file.path, hunk)}
                                        title="让 Agent 审查此 Hunk"
                                      >
                                        <IconMessage size={11} />
                                        <span>审查此段</span>
                                      </button>
                                    )}
                                  </span>
                                </div>

                                {hunk.unifiedLines.map((row, ri) => {
                                  const vis = dshRowVisual(row.type)
                                  const sign = row.type === 'add' ? '+' : (row.type === 'del' ? '-' : ' ')
                                  const lineNo = row.newNum ?? row.oldNum
                                  const rowKey = `${file.path}:u:${hi}:${ri}`
                                  const isHovered = activeLineKey === rowKey || selectedLineKey === rowKey
                                  const blameInfo = blameEnabled && row.newNum ? fileBlame?.byLine?.get(row.newNum) : null
                                  const isCommenting = commentTarget && commentTarget.rowKey === rowKey
                                  const hasCommented = lineNo && commentedLines.has(`${file.path}:${lineNo}`)
                                  const lineMeta = lineNo && row.type !== 'meta'
                                    ? { file: file.path, line: lineNo, code: row.text, rowKey }
                                    : null

                                  return (
                                    <div key={ri}>
                                      <div
                                        className={`dsh-fleet-diff-line dsh-fleet-diff-line--${row.type}`}
                                        onMouseEnter={() => handleHoverLine(rowKey, lineMeta)}
                                        onClick={() => handleSelectLine(rowKey, lineMeta)}
                                        style={{
                                          display: 'grid',
                                          gridTemplateColumns: '48px 42px 18px minmax(0, 1fr)',
                                          minHeight: 22,
                                          lineHeight: '22px',
                                          background: vis.bg,
                                          whiteSpace: wrapLines ? 'pre-wrap' : 'pre',
                                          minWidth: wrapLines ? '100%' : 'max-content',
                                        }}
                                      >
                                        <span
                                          className="dsh-fleet-diff-gutter dsh-fleet-num"
                                          style={{
                                            position: 'relative',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'flex-end',
                                            paddingRight: 7,
                                            background: vis.gutter,
                                            color: (row.type === 'add' || row.type === 'del') ? vis.marker : 'var(--fleet-text-3)',
                                            boxShadow: (row.type === 'add' || row.type === 'del') ? `inset 3px 0 0 ${vis.marker}` : 'none',
                                            userSelect: 'none',
                                          }}
                                        >
                                          {lineNo && row.type !== 'meta' && (
                                            <button
                                              type="button"
                                              className="dsh-fleet-diff-line-add-comment"
                                              onClick={() => setCommentTarget({ file: file.path, line: lineNo, code: row.text, rowKey })}
                                              title={`在第 ${lineNo} 行添加审查批注 (c)`}
                                              aria-label={`在第 ${lineNo} 行添加审查批注`}
                                              style={{
                                                position: 'absolute',
                                                left: 4,
                                                width: 15,
                                                height: 15,
                                                borderRadius: 4,
                                                border: 'none',
                                                background: 'var(--fleet-accent)',
                                                color: 'var(--fleet-btn-primary-fg)',
                                                fontSize: 11,
                                                lineHeight: '15px',
                                                padding: 0,
                                                cursor: 'pointer',
                                                opacity: isHovered ? 1 : 0,
                                                pointerEvents: isHovered ? 'auto' : 'none',
                                              }}
                                            >
                                              +
                                            </button>
                                          )}
                                          <span>{row.oldNum ?? ''}</span>
                                        </span>

                                        <span
                                          className="dsh-fleet-diff-gutter dsh-fleet-num"
                                          style={{
                                            paddingRight: 7,
                                            textAlign: 'right',
                                            background: vis.gutter,
                                            color: (row.type === 'add' || row.type === 'del') ? vis.marker : 'var(--fleet-text-3)',
                                            userSelect: 'none',
                                          }}
                                        >
                                          {row.newNum ?? ''}
                                        </span>

                                        <span
                                          className="dsh-fleet-diff-sign"
                                          style={{
                                            textAlign: 'center',
                                            color: vis.marker,
                                            fontWeight: 600,
                                            userSelect: 'none',
                                          }}
                                        >
                                          {sign}
                                        </span>

                                        <span
                                          className="dsh-fleet-diff-code"
                                          style={{
                                            paddingRight: 16,
                                            overflowWrap: wrapLines ? 'anywhere' : 'normal',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 14,
                                          }}
                                        >
                                          <span>{renderLineSegments(row.text, row.segments, row.type, file.path, highlighter)}</span>
                                          {hasCommented && (
                                            <span className="dsh-fleet-pill" style={{ fontSize: 10, padding: '0 5px', height: 16 }}>
                                              已批注
                                            </span>
                                          )}
                                          {isHovered && blameInfo && (
                                            <button
                                              type="button"
                                              className="dsh-fleet-diff-ghost-blame"
                                              onMouseEnter={() => handleHoverBlameStart({ file: file.path, line: row.newNum, blame: blameInfo })}
                                              onMouseLeave={handleHoverBlameEnd}
                                              onClick={(e) => {
                                                e.stopPropagation()
                                                setBlameCard({ file: file.path, line: row.newNum, blame: blameInfo })
                                              }}
                                              title="点击查看提交详情或对比此提交"
                                              style={{
                                                border: 'none',
                                                background: 'transparent',
                                                padding: '0 4px',
                                                fontFamily: 'inherit',
                                                fontSize: 11,
                                                color: 'var(--fleet-text-3)',
                                                opacity: 0.78,
                                                cursor: 'pointer',
                                                whiteSpace: 'nowrap',
                                              }}
                                            >
                                              {blameInfo.author}, {blameInfo.relativeTime || formatRelativeTime(blameInfo.timeMs)} · {blameInfo.summary}
                                            </button>
                                          )}
                                        </span>
                                      </div>

                                      {isCommenting && (
                                        <InlineCommentComposer
                                          filePath={file.path}
                                          lineNo={lineNo}
                                          codeText={row.text}
                                          onSubmit={handleSubmitLineComment}
                                          onCancel={() => setCommentTarget(null)}
                                        />
                                      )}
                                    </div>
                                  )
                                })}
                              </section>
                            )
                          })}
                        </div>
                          )}
                        </FileHighlighterScope>
                      )}
                    </section>
                  )
                })}
              </div>
            </div>

            {/* Right-Edge Diff Overview Minimap Rail (6px clickable ruler) */}
            {overviewMarks.length > 0 && !isNarrow && (
              <div
                className="dsh-fleet-diff-minimap"
                role="navigation"
                aria-label="变更概览缩略条"
                title="点击快速滚动至对应变更位置"
                onClick={(e) => handleMinimapClick(e, null)}
                style={{
                  position: 'relative',
                  width: 6,
                  flexShrink: 0,
                  borderRadius: 3,
                  background: 'color-mix(in srgb, var(--fleet-border) 42%, transparent)',
                  cursor: 'pointer',
                  minHeight: 120,
                  maxHeight: '72vh',
                  alignSelf: 'stretch',
                }}
              >
                {overviewMarks.map((mark, idx) => (
                  <span
                    key={idx}
                    className={`dsh-fleet-diff-minimap-mark dsh-fleet-diff-minimap-mark--${mark.kind}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      handleMinimapClick(e, mark)
                    }}
                    title={`${mark.filePath}${mark.lineNo ? `:${mark.lineNo}` : ''} (${mark.kind === 'add' ? '+' : '-'}${mark.lineCount})`}
                    style={{
                      position: 'absolute',
                      left: 0,
                      right: 0,
                      top: `${(mark.position * 100).toFixed(2)}%`,
                      height: `max(2px, ${(mark.height * 100).toFixed(2)}%)`,
                      borderRadius: 1,
                      background: mark.kind === 'add'
                        ? 'var(--fl-diff-add-marker, var(--fleet-c-success))'
                        : 'var(--fl-diff-del-marker, var(--fleet-c-error))',
                      opacity: 0.85,
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Right: File / Repo History Drawer */}
          {historyOpen && (
            <aside
              className="dsh-fleet-diff-history-drawer"
              aria-label="Git 提交历史"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: 10,
                borderRadius: 10,
                border: '0.5px solid var(--fleet-border)',
                background: 'var(--fleet-card)',
                maxHeight: isNarrow ? 260 : '72vh',
                overflowY: 'auto',
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  <IconHistory size={13} />
                  <span>提交历史</span>
                </span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  {historyScopeFile && (
                    <button
                      type="button"
                      className="dsh-fleet-ghost-btn"
                      onClick={() => setHistoryScopeFile(null)}
                      title="切换为整个仓库历史"
                      style={{ fontSize: 10.5 }}
                    >
                      全仓
                    </button>
                  )}
                  <button type="button" className="dsh-fleet-ghost-btn" onClick={() => setHistoryOpen(false)} aria-label="关闭历史抽屉">
                    <IconClose size={12} />
                  </button>
                </div>
              </div>

              {historyScopeFile && (
                <div
                  style={{
                    fontFamily: 'var(--fleet-mono)',
                    fontSize: 10.5,
                    color: 'var(--fleet-text-3)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={historyScopeFile}
                >
                  {historyScopeFile}
                </div>
              )}

              {historyData.loading && (
                <div style={{ fontSize: 11.5, color: 'var(--fleet-text-3)', padding: '8px 0' }}>
                  正在加载提交记录…
                </div>
              )}
              {historyData.error && (
                <div style={{ fontSize: 11.5, color: 'var(--fleet-c-error)' }}>
                  {historyData.error}
                </div>
              )}
              {!historyData.loading && !historyData.error && historyData.commits.length === 0 && (
                <div style={{ fontSize: 11.5, color: 'var(--fleet-text-3)' }}>
                  暂无历史提交记录。
                </div>
              )}

              {historyData.commits.length > 0 && (
                <div className="dsh-fleet-diff-history-list" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {historyData.commits.map((c) => {
                    const isCurrent = activeBase === c.sha
                    return (
                      <button
                        key={c.sha}
                        type="button"
                        className={`dsh-fleet-diff-history-item ${isCurrent ? 'dsh-fleet-diff-history-item--active' : ''}`}
                        onClick={() => setActiveBase(isCurrent ? 'working' : c.sha)}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3,
                          padding: '7px 8px',
                          borderRadius: 7,
                          border: isCurrent ? '0.5px solid var(--fleet-accent)' : '0.5px solid var(--fleet-border)',
                          background: isCurrent
                            ? 'color-mix(in srgb, var(--fleet-accent) 10%, var(--fleet-bg))'
                            : 'var(--fleet-bg)',
                          color: 'var(--fleet-text)',
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <code style={{ fontFamily: 'var(--fleet-mono)', fontSize: 10.5, color: 'var(--fleet-accent)' }}>
                            {c.shortSha || String(c.sha || '').slice(0, 7)}
                          </code>
                          <span style={{ fontSize: 10.5, color: 'var(--fleet-text-3)' }}>
                            {formatRelativeTime(c.timeMs)}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 11.5,
                            fontWeight: 520,
                            lineHeight: 1.35,
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                          }}
                        >
                          {c.subject || '(no subject)'}
                        </div>
                        <div className="dsh-fleet-num" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 10.5, color: 'var(--fleet-text-3)' }}>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{c.author || '—'}</span>
                          {(Number.isFinite(c.added) || Number.isFinite(c.deleted)) && (
                            <span style={{ fontFamily: 'var(--fleet-mono)', display: 'inline-flex', gap: 4, flexShrink: 0 }}>
                              {c.added > 0 && <span style={{ color: 'var(--fl-diff-add-marker, var(--fleet-c-success))' }}>+{c.added}</span>}
                              {c.deleted > 0 && <span style={{ color: 'var(--fl-diff-del-marker, var(--fleet-c-error))' }}>-{c.deleted}</span>}
                            </span>
                          )}
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </aside>
          )}
        </div>
        )
      })()}

      {/* Discard RiskConfirmation Modal */}
      <DiffRiskModal
        targetFile={discardTarget}
        busy={Boolean(discardTarget && actionBusyPath === discardTarget)}
        onCancel={() => setDiscardTarget(null)}
        onConfirm={(fp) => void handleGitAction('discard', fp, true)}
      />
    </div>
  )
}
