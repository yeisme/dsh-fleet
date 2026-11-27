/**
 * Git Diff Viewer component for a Fleet pane's working directory.
 * - Fetches `GET ${baseUrl}/plugin/fleet/git?pane=...` (or uses `fixtureDiff` in Fixture mode).
 * - Renders branch pill, clean/dirty badge, ahead/behind counts, Unified/Split toggle
 *   (with <640px auto-fallback to Unified), word-level intra-line diff highlighting,
 *   filterable file list with 5-block diffstat micro-bars, 1-click path copy, and
 *   optional 1-click Agent Code Review trigger.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IconCheck, IconCopy, IconGitBranch, IconRefresh } from './icons.jsx'

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/
const WORD_TOKEN_RE = /[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]/g
const MAX_WORD_DIFF_LINE_CHARS = 400
const MAX_WORD_DIFF_MATRIX_CELLS = 25_000
const SPLIT_MIN_WIDTH_PX = 640
const REVIEW_MAX_DIFF_BYTES = 6 * 1024

function stripDiffPrefix(rawPath) {
  if (!rawPath || rawPath === '/dev/null') return null
  const trimmed = rawPath.trim().replace(/^"(.*)"$/, '$1')
  if (trimmed.startsWith('a/') || trimmed.startsWith('b/')) return trimmed.slice(2)
  return trimmed
}

/**
 * Parse a unified git diff string into per-file structured hunks with line numbers.
 *
 * @param {string} diffText
 * @returns {Array<{
 *   path: string,
 *   oldPath: string | null,
 *   newPath: string | null,
 *   status: string,
 *   added: number,
 *   removed: number,
 *   isBinary: boolean,
 *   hunks: Array<{ header: string, oldStart: number, newStart: number, lines: Array<{ type: string, oldNum: number | null, newNum: number | null, text: string }> }>
 * }>}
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

    // Handle standalone unified diffs without `diff --git` header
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
 *
 * @param {string} oldLine
 * @param {string} newLine
 * @returns {{
 *   oldSegments: Array<{ text: string, changed: boolean }>,
 *   newSegments: Array<{ text: string, changed: boolean }>,
 *   capped: boolean
 * }}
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

  // Trim common prefix and suffix tokens to shrink the DP matrix
  const minLen = Math.min(tokensA.length, tokensB.length)
  let prefix = 0
  while (prefix < minLen && tokensA[prefix] === tokensB[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < minLen - prefix &&
    tokensA[tokensA.length - 1 - suffix] === tokensB[tokensB.length - 1 - suffix]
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
 *
 * @param {number} added
 * @param {number} removed
 * @param {number} [totalBlocks=5]
 * @returns {Array<'add' | 'del' | 'empty'>}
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

function renderLineSegments(text, segments, type) {
  if (!segments || segments.length === 0) return text
  const isAdd = type === 'add'
  const cls = isAdd ? 'dsh-fleet-diff-word-add' : 'dsh-fleet-diff-word-del'
  const bg = isAdd
    ? 'color-mix(in srgb, var(--fleet-c-success) 28%, transparent)'
    : 'color-mix(in srgb, var(--fleet-c-error) 28%, transparent)'

  return segments.map((seg, idx) => (
    seg.changed ? (
      <span
        key={idx}
        className={cls}
        style={{ background: bg, borderRadius: 2 }}
      >
        {seg.text}
      </span>
    ) : (
      <span key={idx}>{seg.text}</span>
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
          ? 'var(--fleet-c-success)'
          : kind === 'del'
            ? 'var(--fleet-c-error)'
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
      color: 'var(--fleet-c-success)',
      borderColor: 'color-mix(in srgb, var(--fleet-c-success) 42%, transparent)',
      background: 'color-mix(in srgb, var(--fleet-c-success) 10%, transparent)',
    }
  }
  if (code === 'D') {
    return {
      color: 'var(--fleet-c-error)',
      borderColor: 'color-mix(in srgb, var(--fleet-c-error) 42%, transparent)',
      background: 'color-mix(in srgb, var(--fleet-c-error) 10%, transparent)',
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

function splitPathParts(filePath) {
  const idx = filePath.lastIndexOf('/')
  if (idx < 0) return { dir: '', base: filePath }
  return { dir: filePath.slice(0, idx + 1), base: filePath.slice(idx + 1) }
}

export function GitDiffView({ pane, baseUrl = '', fixtureDiff = null, onRequestReview = null }) {
  const [gitData, setGitData] = useState(fixtureDiff)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [selectedPath, setSelectedPath] = useState(null)
  const [viewMode, setViewMode] = useState('unified')
  const [isNarrow, setIsNarrow] = useState(false)
  const [fileFilter, setFileFilter] = useState('')
  const [copiedPath, setCopiedPath] = useState(null)

  const containerRef = useRef(null)
  const copyTimerRef = useRef(null)

  const paneId = pane?.id ?? ''
  const hasPane = Boolean(pane)

  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof globalThis.ResizeObserver !== 'function') return
    const checkWidth = (width) => {
      if (typeof width === 'number' && width > 0) {
        setIsNarrow(width < SPLIT_MIN_WIDTH_PX)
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
  }, [])

  const loadGit = useCallback(async () => {
    if (fixtureDiff) {
      setGitData(fixtureDiff)
      setError(null)
      return
    }
    if (!paneId) return
    const fetchFn = globalThis.fetch
    if (typeof fetchFn !== 'function') return
    setLoading(true)
    setError(null)
    try {
      const res = await fetchFn(`${baseUrl}/plugin/fleet/git?pane=${encodeURIComponent(paneId)}`)
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) {
        setError(json?.message || `Git 状态获取失败 (${res.status})`)
      } else {
        setGitData(json)
      }
    } catch {
      setError('无法连接后端 Git 接口')
    } finally {
      setLoading(false)
    }
  }, [paneId, baseUrl, fixtureDiff])

  useEffect(() => {
    setSelectedPath(null)
    setFileFilter('')
    setCopiedPath(null)
    if (fixtureDiff) {
      setGitData(fixtureDiff)
      setError(null)
      return
    }
    void loadGit()
  }, [paneId, fixtureDiff, loadGit])

  const parsedDiffFiles = useMemo(
    () => parseUnifiedDiff(gitData?.diff ?? ''),
    [gitData?.diff],
  )

  // Merge backend `files` list with parsed diff hunks so untracked/staged/diffed files all appear cleanly
  const mergedFiles = useMemo(() => {
    const byPath = new Map()
    for (const df of parsedDiffFiles) {
      byPath.set(df.path, {
        path: df.path,
        status: normalizeStatusBadge(df.status),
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
        added,
        removed,
        isBinary: existing?.isBinary ?? false,
        hunks: existing?.hunks ?? [],
      })
    }
    return [...byPath.values()]
  }, [gitData?.files, parsedDiffFiles])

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
          ...buildAnnotatedHunk(hunk.lines),
        })),
      )
    }
    return map
  }, [visibleFiles])

  const handleCopyPath = useCallback((filePath) => {
    const clip = globalThis.navigator?.clipboard
    if (clip && typeof clip.writeText === 'function') {
      clip.writeText(filePath).catch(() => {})
    }
    setCopiedPath(filePath)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      setCopiedPath((prev) => (prev === filePath ? null : prev))
    }, 1500)
  }, [])

  const handleRequestReview = useCallback(() => {
    if (typeof onRequestReview !== 'function' || mergedFiles.length === 0) return
    const prompt = buildDiffReviewPrompt({
      branch: gitData?.branch,
      files: mergedFiles,
      diff: gitData?.diff ?? '',
    })
    onRequestReview(prompt)
  }, [onRequestReview, gitData?.branch, gitData?.diff, mergedFiles])

  const effectiveMode = isNarrow ? 'unified' : viewMode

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
      style={{ display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0, flex: '1 1 auto' }}
    >
      {/* Header bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          padding: '2px 0 4px',
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
          {gitData?.isGit && (
            <span className="dsh-fleet-pill" style={{ fontFamily: 'var(--fleet-mono)', color: 'var(--fleet-text)' }}>
              <IconGitBranch size={12} />
              <span>{gitData.branch || 'HEAD'}</span>
            </span>
          )}
          {gitData?.isGit && (
            <span
              className="dsh-fleet-pill"
              style={gitData.clean && mergedFiles.length === 0
                ? {
                    color: 'var(--fleet-c-success)',
                    borderColor: 'color-mix(in srgb, var(--fleet-c-success) 40%, transparent)',
                  }
                : {
                    color: 'var(--fleet-c-blocked)',
                    borderColor: 'color-mix(in srgb, var(--fleet-c-blocked) 40%, transparent)',
                  }}
            >
              {gitData.clean && mergedFiles.length === 0 ? '工作区干净' : `${mergedFiles.length} 个文件变更`}
            </span>
          )}
          {gitData?.isGit && ((gitData.ahead ?? 0) > 0 || (gitData.behind ?? 0) > 0) && (
            <span className="dsh-fleet-pill dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)' }}>
              {(gitData.ahead ?? 0) > 0 ? `↑${gitData.ahead}` : ''}
              {(gitData.ahead ?? 0) > 0 && (gitData.behind ?? 0) > 0 ? ' ' : ''}
              {(gitData.behind ?? 0) > 0 ? `↓${gitData.behind}` : ''}
            </span>
          )}
          {mergedFiles.length > 0 && (
            <span className="dsh-fleet-num" style={{ fontSize: 11, fontFamily: 'var(--fleet-mono)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span style={{ color: 'var(--fleet-c-success)' }}>+{totals.added}</span>
              <span style={{ color: 'var(--fleet-c-error)' }}>-{totals.removed}</span>
            </span>
          )}
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {/* Unified | Split segmented toggle */}
          {mergedFiles.length > 0 && (
            <div
              role="group"
              aria-label="Diff 视图模式"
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
                  padding: '2px 8px',
                  borderRadius: 4,
                  border: 'none',
                  fontSize: 11,
                  fontWeight: effectiveMode === 'unified' ? 560 : 400,
                  background: effectiveMode === 'unified' ? 'var(--fleet-bg)' : 'transparent',
                  color: effectiveMode === 'unified' ? 'var(--fleet-text)' : 'var(--fleet-text-2)',
                  boxShadow: effectiveMode === 'unified' ? '0 0.5px 1.5px rgba(0, 0, 0, 0.08)' : 'none',
                  cursor: 'pointer',
                }}
              >
                Unified
              </button>
              <button
                type="button"
                aria-pressed={effectiveMode === 'split'}
                disabled={isNarrow}
                title={isNarrow ? '容器宽度小于 640px，自动切换为 Unified' : '左右分栏对比'}
                onClick={() => setViewMode('split')}
                style={{
                  padding: '2px 8px',
                  borderRadius: 4,
                  border: 'none',
                  fontSize: 11,
                  fontWeight: effectiveMode === 'split' ? 560 : 400,
                  background: effectiveMode === 'split' ? 'var(--fleet-bg)' : 'transparent',
                  color: isNarrow
                    ? 'var(--fleet-text-3)'
                    : (effectiveMode === 'split' ? 'var(--fleet-text)' : 'var(--fleet-text-2)'),
                  boxShadow: effectiveMode === 'split' ? '0 0.5px 1.5px rgba(0, 0, 0, 0.08)' : 'none',
                  cursor: isNarrow ? 'not-allowed' : 'pointer',
                  opacity: isNarrow ? 0.55 : 1,
                }}
              >
                Split
              </button>
            </div>
          )}

          {/* 1-Click Agent Code Review */}
          {typeof onRequestReview === 'function' && mergedFiles.length > 0 && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
              onClick={handleRequestReview}
            >
              让 Agent 审查此 Diff
            </button>
          )}

          <button
            type="button"
            className="dsh-fleet-ghost-btn"
            disabled={loading}
            onClick={() => void loadGit()}
          >
            <IconRefresh size={12} />
            <span>{loading ? '刷新中…' : '刷新'}</span>
          </button>
        </div>
      </div>

      {/* Error state */}
      {error && (
        <div className="dsh-fleet-banner dsh-fleet-banner--error" style={{ borderRadius: 8, border: '0.5px solid var(--fleet-border)' }}>
          <span>{error}</span>
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => void loadGit()}>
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

      {!loading && !error && gitData?.isGit && mergedFiles.length === 0 && (
        <div className="dsh-fleet-empty">
          <strong>工作区干净</strong>
          <span>分支 {gitData.branch || 'HEAD'} 上暂无未提交的文件修改。</span>
        </div>
      )}

      {loading && !gitData && (
        <div className="dsh-fleet-empty">
          <span>正在读取 Git 变更…</span>
        </div>
      )}

      {/* Clickable file list + filter + diff hunks */}
      {mergedFiles.length > 0 && (
        <>
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: 8,
              borderRadius: 10,
              border: '0.5px solid var(--fleet-border)',
              background: 'var(--fleet-bg)',
            }}
          >
            {/* Compact file filter input */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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
                  className="dsh-fleet-btn dsh-fleet-btn--sm"
                  onClick={() => setFileFilter('')}
                  aria-label="清空文件筛选"
                >
                  清空
                </button>
              )}
            </div>

            <div
              role="list"
              aria-label="变更文件列表"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
                maxHeight: 170,
                overflowY: 'auto',
              }}
            >
              {filteredFiles.length > 1 && (
                <button
                  type="button"
                  onClick={() => setSelectedPath(null)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '4px 8px',
                    borderRadius: 5,
                    border: 'none',
                    background: selectedPath === null
                      ? 'color-mix(in srgb, var(--fleet-accent) 14%, transparent)'
                      : 'transparent',
                    color: 'var(--fleet-text)',
                    fontSize: 11,
                    fontWeight: selectedPath === null ? 560 : 400,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span>
                    {fileFilter.trim()
                      ? `匹配文件 (${filteredFiles.length}/${mergedFiles.length})`
                      : `全部变更文件 (${mergedFiles.length})`}
                  </span>
                  <span className="dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ color: 'var(--fleet-c-success)' }}>+{totals.added}</span>
                    <span style={{ color: 'var(--fleet-c-error)' }}>-{totals.removed}</span>
                  </span>
                </button>
              )}

              {filteredFiles.length === 0 && (
                <div style={{ padding: '6px 8px', fontSize: 11.5, color: 'var(--fleet-text-3)' }}>
                  无匹配文件
                </div>
              )}

              {filteredFiles.map((file) => {
                const active = selectedPath === file.path
                const { dir, base } = splitPathParts(file.path)
                return (
                  <button
                    key={file.path}
                    type="button"
                    role="listitem"
                    onClick={() => setSelectedPath(active ? null : file.path)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '4px 8px',
                      borderRadius: 5,
                      border: 'none',
                      background: active
                        ? 'color-mix(in srgb, var(--fleet-accent) 14%, transparent)'
                        : 'transparent',
                      color: 'var(--fleet-text)',
                      fontSize: 12,
                      cursor: 'pointer',
                      textAlign: 'left',
                      minWidth: 0,
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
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
                      <span
                        style={{
                          fontFamily: 'var(--fleet-mono)',
                          fontSize: 11,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={file.path}
                      >
                        {dir && <span style={{ color: 'var(--fleet-text-3)' }}>{dir}</span>}
                        <span style={{ fontWeight: 540 }}>{base}</span>
                      </span>
                    </span>
                    <span
                      className="dsh-fleet-num"
                      style={{
                        fontFamily: 'var(--fleet-mono)',
                        fontSize: 11,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        flexShrink: 0,
                      }}
                    >
                      {file.added > 0 && <span style={{ color: 'var(--fleet-c-success)' }}>+{file.added}</span>}
                      {file.removed > 0 && <span style={{ color: 'var(--fleet-c-error)' }}>-{file.removed}</span>}
                      {file.added === 0 && file.removed === 0 && (
                        <span style={{ color: 'var(--fleet-text-3)' }}>0</span>
                      )}
                      <DiffStatMicroBar added={file.added} removed={file.removed} />
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Per-file diff blocks (Unified or Split) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {visibleFiles.map((file) => {
              const hunks = annotatedByPath.get(file.path) ?? []
              const isCopied = copiedPath === file.path
              return (
                <section
                  key={file.path}
                  style={{
                    borderRadius: 10,
                    border: '0.5px solid var(--fleet-border)',
                    background: 'var(--fleet-bg)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '6px 10px',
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
                      <span
                        style={{
                          fontFamily: 'var(--fleet-mono)',
                          fontWeight: 540,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={file.path}
                      >
                        {file.path}
                      </span>
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      <span className="dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span style={{ color: 'var(--fleet-c-success)' }}>+{file.added}</span>
                        <span style={{ color: 'var(--fleet-c-error)' }}>-{file.removed}</span>
                        <DiffStatMicroBar added={file.added} removed={file.removed} />
                      </span>
                      <button
                        type="button"
                        className="dsh-fleet-ghost-btn"
                        onClick={() => handleCopyPath(file.path)}
                        title={`复制路径 ${file.path}`}
                      >
                        {isCopied ? <IconCheck size={12} /> : <IconCopy size={12} />}
                        <span>{isCopied ? '已复制' : '复制'}</span>
                      </button>
                    </span>
                  </div>

                  {file.isBinary ? (
                    <div style={{ padding: '10px 12px', fontSize: 12, color: 'var(--fleet-text-3)' }}>
                      二进制文件变更，不支持文本 diff 预览。
                    </div>
                  ) : file.hunks.length === 0 ? (
                    <div style={{ padding: '10px 12px', fontSize: 12, color: 'var(--fleet-text-3)' }}>
                      {file.status === '?' ? '未跟踪的新文件（尚未 git add），暂未包含在 git diff 中。' : '无文本行变更。'}
                    </div>
                  ) : effectiveMode === 'split' ? (
                    <div
                      className="dsh-fleet-diff-split"
                      style={{ display: 'block', overflowX: 'auto', fontFamily: 'var(--fleet-mono)', fontSize: 11.5, lineHeight: 1.5 }}
                    >
                      {hunks.map((hunk, hi) => (
                        <div key={hi}>
                          <div
                            style={{
                              padding: '3px 10px',
                              background: 'color-mix(in srgb, var(--fleet-accent) 8%, var(--fleet-bg-subtle))',
                              color: 'var(--fleet-text-2)',
                              borderTop: hi > 0 ? '0.5px solid var(--fleet-border)' : 'none',
                              borderBottom: '0.5px solid var(--fleet-border)',
                              whiteSpace: 'pre',
                            }}
                          >
                            {hunk.header}
                          </div>
                          {hunk.splitRows.map((pair, ri) => {
                            if (pair.kind === 'meta') {
                              return (
                                <div
                                  key={ri}
                                  style={{
                                    padding: '0 10px',
                                    color: 'var(--fleet-text-3)',
                                    background: 'var(--fleet-bg-subtle)',
                                    whiteSpace: 'pre',
                                  }}
                                >
                                  {pair.left?.text}
                                </div>
                              )
                            }

                            const left = pair.left
                            const right = pair.right
                            const leftIsDel = left?.type === 'del'
                            const rightIsAdd = right?.type === 'add'
                            const leftBg = left
                              ? (leftIsDel ? 'color-mix(in srgb, var(--fleet-c-error) 13%, transparent)' : 'transparent')
                              : 'color-mix(in srgb, var(--fleet-bg-subtle) 65%, transparent)'
                            const rightBg = right
                              ? (rightIsAdd ? 'color-mix(in srgb, var(--fleet-c-success) 13%, transparent)' : 'transparent')
                              : 'color-mix(in srgb, var(--fleet-bg-subtle) 65%, transparent)'

                            return (
                              <div
                                key={ri}
                                style={{
                                  display: 'grid',
                                  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                                }}
                              >
                                {/* Left (old) column */}
                                <div
                                  style={{
                                    display: 'grid',
                                    gridTemplateColumns: '40px 14px minmax(0, 1fr)',
                                    background: leftBg,
                                    borderRight: '0.5px solid var(--fleet-border)',
                                    minWidth: 0,
                                  }}
                                >
                                  <span
                                    className="dsh-fleet-num"
                                    style={{
                                      padding: '0 6px',
                                      textAlign: 'right',
                                      color: 'var(--fleet-text-3)',
                                      userSelect: 'none',
                                      borderRight: '0.5px solid color-mix(in srgb, var(--fleet-border) 60%, transparent)',
                                    }}
                                  >
                                    {left?.oldNum ?? ''}
                                  </span>
                                  <span
                                    style={{
                                      textAlign: 'center',
                                      color: leftIsDel ? 'var(--fleet-c-error)' : 'var(--fleet-text-3)',
                                      fontWeight: 600,
                                      userSelect: 'none',
                                    }}
                                  >
                                    {leftIsDel ? '-' : (left ? ' ' : '')}
                                  </span>
                                  <span
                                    style={{
                                      paddingRight: 8,
                                      whiteSpace: 'pre-wrap',
                                      wordBreak: 'break-word',
                                      minWidth: 0,
                                    }}
                                  >
                                    {left ? renderLineSegments(left.text, left.segments, left.type) : ''}
                                  </span>
                                </div>

                                {/* Right (new) column */}
                                <div
                                  style={{
                                    display: 'grid',
                                    gridTemplateColumns: '40px 14px minmax(0, 1fr)',
                                    background: rightBg,
                                    minWidth: 0,
                                  }}
                                >
                                  <span
                                    className="dsh-fleet-num"
                                    style={{
                                      padding: '0 6px',
                                      textAlign: 'right',
                                      color: 'var(--fleet-text-3)',
                                      userSelect: 'none',
                                      borderRight: '0.5px solid color-mix(in srgb, var(--fleet-border) 60%, transparent)',
                                    }}
                                  >
                                    {right?.newNum ?? ''}
                                  </span>
                                  <span
                                    style={{
                                      textAlign: 'center',
                                      color: rightIsAdd ? 'var(--fleet-c-success)' : 'var(--fleet-text-3)',
                                      fontWeight: 600,
                                      userSelect: 'none',
                                    }}
                                  >
                                    {rightIsAdd ? '+' : (right ? ' ' : '')}
                                  </span>
                                  <span
                                    style={{
                                      paddingRight: 8,
                                      whiteSpace: 'pre-wrap',
                                      wordBreak: 'break-word',
                                      minWidth: 0,
                                    }}
                                  >
                                    {right ? renderLineSegments(right.text, right.segments, right.type) : ''}
                                  </span>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ overflowX: 'auto', fontFamily: 'var(--fleet-mono)', fontSize: 11.5, lineHeight: 1.5 }}>
                      {hunks.map((hunk, hi) => (
                        <div key={hi}>
                          <div
                            style={{
                              padding: '3px 10px',
                              background: 'color-mix(in srgb, var(--fleet-accent) 8%, var(--fleet-bg-subtle))',
                              color: 'var(--fleet-text-2)',
                              borderTop: hi > 0 ? '0.5px solid var(--fleet-border)' : 'none',
                              borderBottom: '0.5px solid var(--fleet-border)',
                              whiteSpace: 'pre',
                            }}
                          >
                            {hunk.header}
                          </div>
                          {hunk.unifiedLines.map((row, ri) => {
                            const isAdd = row.type === 'add'
                            const isDel = row.type === 'del'
                            const rowBg = isAdd
                              ? 'color-mix(in srgb, var(--fleet-c-success) 13%, transparent)'
                              : isDel
                                ? 'color-mix(in srgb, var(--fleet-c-error) 13%, transparent)'
                                : 'transparent'
                            const signColor = isAdd
                              ? 'var(--fleet-c-success)'
                              : isDel
                                ? 'var(--fleet-c-error)'
                                : 'var(--fleet-text-3)'
                            const sign = isAdd ? '+' : (isDel ? '-' : ' ')
                            return (
                              <div
                                key={ri}
                                style={{
                                  display: 'grid',
                                  gridTemplateColumns: '40px 40px 16px minmax(0, 1fr)',
                                  background: rowBg,
                                  whiteSpace: 'pre',
                                  minWidth: 'max-content',
                                }}
                              >
                                <span
                                  className="dsh-fleet-num"
                                  style={{
                                    padding: '0 6px',
                                    textAlign: 'right',
                                    color: 'var(--fleet-text-3)',
                                    userSelect: 'none',
                                    borderRight: '0.5px solid color-mix(in srgb, var(--fleet-border) 60%, transparent)',
                                  }}
                                >
                                  {row.oldNum ?? ''}
                                </span>
                                <span
                                  className="dsh-fleet-num"
                                  style={{
                                    padding: '0 6px',
                                    textAlign: 'right',
                                    color: 'var(--fleet-text-3)',
                                    userSelect: 'none',
                                    borderRight: '0.5px solid color-mix(in srgb, var(--fleet-border) 60%, transparent)',
                                  }}
                                >
                                  {row.newNum ?? ''}
                                </span>
                                <span
                                  style={{
                                    textAlign: 'center',
                                    color: signColor,
                                    fontWeight: 600,
                                    userSelect: 'none',
                                  }}
                                >
                                  {sign}
                                </span>
                                <span style={{ paddingRight: 10 }}>
                                  {renderLineSegments(row.text, row.segments, row.type)}
                                </span>
                              </div>
                            )
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
