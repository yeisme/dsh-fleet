/**
 * Pure-JS File & Asset Link Extraction, Terminal Wrapped-Line Range Mapping,
 * Session Asset Aggregation, and Smart Open-Strategy Router (dsh-fleet V8).
 *
 * Strictly ZERO React / DOM imports so `node --test` can import directly.
 */

export const ASSET_EXTENSIONS = new Set([
  // Code & scripts
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts',
  'py', 'pyi', 'go', 'rs', 'rb', 'java', 'kt', 'swift', 'c', 'cc', 'cpp', 'h', 'hpp', 'cs', 'php',
  'sh', 'bash', 'zsh', 'fish', 'ps1',
  'css', 'scss', 'sass', 'less',
  'sql', 'graphql', 'gql', 'proto', 'xml', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'lock', 'dockerfile',
  // Docs & Markdown
  'md', 'mdx', 'markdown', 'txt', 'rst', 'log',
  // Structured data
  'json', 'jsonc', 'jsonl', 'csv', 'tsv',
  // Web & Rich documents
  'html', 'htm', 'pdf',
  // Images & vector assets
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif',
  // Audio & video
  'mp3', 'wav', 'ogg', 'm4a', 'flac', 'mp4', 'webm', 'mov', 'm4v',
])

export const BARE_SPECIAL_FILES = new Set([
  'makefile', 'dockerfile', 'gemfile', 'rakefile', 'procfile', 'readme', 'license',
  'package.json', 'tsconfig.json', 'cargo.toml', 'go.mod', 'pyproject.toml',
])

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'avif'])
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'flac'])
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v'])
const MARKDOWN_EXTS = new Set(['md', 'mdx', 'markdown'])
const HTML_EXTS = new Set(['html', 'htm'])
const JSON_EXTS = new Set(['json', 'jsonc', 'jsonl'])
const CSV_EXTS = new Set(['csv', 'tsv'])

const COMMON_DOMAIN_TLDS = new Set([
  'com', 'org', 'net', 'io', 'ai', 'dev', 'app', 'cn', 'co', 'edu', 'gov', 'me', 'xyz', 'cloud', 'local',
])

/**
 * Classify a file path into a normalized asset kind.
 * @param {string} filePath
 * @returns {'code'|'markdown'|'image'|'svg'|'html'|'json'|'csv'|'pdf'|'audio'|'video'|'directory'|'binary'}
 */
export function classifyAssetKind(filePath) {
  const clean = String(filePath || '').trim()
  if (!clean) return 'code'
  if (clean.endsWith('/')) return 'directory'
  const base = clean.slice(clean.lastIndexOf('/') + 1).toLowerCase()
  const dotIdx = base.lastIndexOf('.')
  const ext = dotIdx > 0 ? base.slice(dotIdx + 1) : ''
  if (ext === 'svg') return 'svg'
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (AUDIO_EXTS.has(ext)) return 'audio'
  if (VIDEO_EXTS.has(ext)) return 'video'
  if (ext === 'pdf') return 'pdf'
  if (MARKDOWN_EXTS.has(ext)) return 'markdown'
  if (HTML_EXTS.has(ext)) return 'html'
  if (JSON_EXTS.has(ext)) return 'json'
  if (CSV_EXTS.has(ext)) return 'csv'
  return 'code'
}

/**
 * Parse a single path string + optional line/endLine/col anchor.
 * Works for `src/a.js:42:10`, `src/a.js:42-60`, `src/a.js#L42-L60`, `src/a.js(42,10)`, `file:///.../a.js#L10`.
 */
export function parseFileRefString(raw) {
  if (typeof raw !== 'string') return null
  let s = raw.trim()
  if (!s) return null
  if (/^(?:javascript|data|vbscript|mailto):/i.test(s)) return null

  let isUrl = false
  let line = null
  let endLine = null
  let col = null

  if (/^file:\/\//i.test(s)) {
    isUrl = true
    s = s.slice('file://'.length)
    if (s.startsWith('localhost/')) s = s.slice('localhost'.length)
  }

  const hashM = s.match(/#L(\d+)(?:-L?(\d+))?$/i)
  if (hashM) {
    line = Number.parseInt(hashM[1], 10)
    if (hashM[2]) endLine = Number.parseInt(hashM[2], 10)
    s = s.slice(0, hashM.index)
  } else {
    const parenM = s.match(/\((\d+)(?:,\s*(\d+))?\)$/)
    if (parenM) {
      line = Number.parseInt(parenM[1], 10)
      if (parenM[2]) col = Number.parseInt(parenM[2], 10)
      s = s.slice(0, parenM.index)
    } else {
      const rangeM = s.match(/:(\d+)-(\d+)$/)
      if (rangeM) {
        line = Number.parseInt(rangeM[1], 10)
        endLine = Number.parseInt(rangeM[2], 10)
        s = s.slice(0, rangeM.index)
      } else {
        const lcM = s.match(/:(\d+):(\d+)$/)
        if (lcM) {
          line = Number.parseInt(lcM[1], 10)
          col = Number.parseInt(lcM[2], 10)
          s = s.slice(0, lcM.index)
        } else {
          const lM = s.match(/:(\d+)$/)
          if (lM) {
            line = Number.parseInt(lM[1], 10)
            s = s.slice(0, lM.index)
          }
        }
      }
    }
  }

  if (isUrl) {
    try { s = decodeURIComponent(s) } catch { /* keep raw */ }
  }

  if (!s) return null
  const isTruncated = /^(?:…|\.\.\.)\//.test(s)
  const isAbsolute = s.startsWith('/') || s.startsWith('~/')
  const isDirectory = s.endsWith('/') && s.length > 1
  const clean = s.replace(/^\.\//, '')
  const isBare = !clean.includes('/')

  if (!isDirectory) {
    const base = clean.slice(clean.lastIndexOf('/') + 1).toLowerCase()
    const dotIdx = base.lastIndexOf('.')
    const ext = dotIdx > 0 ? base.slice(dotIdx + 1) : ''
    if (!ASSET_EXTENSIONS.has(ext) && !BARE_SPECIAL_FILES.has(base)) {
      return null
    }
    // Reject bare domains (e.g. `example.com`) or version strings (`v1.2.3`) or durations (`53.1s`) or IPs
    if (isBare && COMMON_DOMAIN_TLDS.has(ext)) return null
    if (/^v?\d+(?:\.\d+)+[a-z]*$/i.test(base)) return null
    if (/^\d+\.\d+\.\d+\.\d+$/.test(base)) return null
  }

  return {
    path: clean,
    line,
    endLine,
    col,
    isUrl,
    isAbsolute,
    isBare,
    isTruncated,
    isDirectory,
    kind: classifyAssetKind(clean),
  }
}

// Combined regex for scanning arbitrary prose, tool outputs, stack traces, and terminal lines.
// Matches:
//  1) Python traceback: File "path/to/file.py", line 42
//  2) file:// URLs
//  3) Absolute / home / relative / truncated / bare paths with optional :line(:col|-endLine), #Lline(-Lend), (line,col)
const REF_SCAN_RE = new RegExp(
  [
    // 1. Python traceback
    String.raw`File\s+["']([^"'\n]+\.[A-Za-z0-9]{1,10})["'],\s*line\s+(\d+)`,
    // 2. file:// URL
    String.raw`file:\/\/[^\s)'"\`\]>]+`,
    // 3. Path or bare filename or directory
    String.raw`(?:(?:\.\.?|…|\.\.\.|~)?\/)?(?:[A-Za-z0-9_@.-]+\/)*(?:[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,10}|(?:Makefile|Dockerfile|Gemfile|Rakefile|Procfile|README|LICENSE))(?:(?::\d+(?::\d+|-\d+)?)|(?:#L\d+(?:-L?\d+)?)|(?:\(\d+(?:,\s*\d+)?\)))?`,
    // 4. Directory path with at least one slash and trailing slash (e.g. `src/fleet/`)
    String.raw`(?:(?:\.\.?|~)?\/)?(?:[A-Za-z0-9_@.-]+\/){2,}`,
  ].join('|'),
  'g',
)

const HTTP_URL_RE = /https?:\/\/[^\s)'"`\]>]+/gi

/**
 * Extract all file & asset references with exact `[start, end)` offsets from `text`.
 * Automatically ignores `http(s)://` URLs so hostnames/paths inside web links are never misparsed.
 *
 * @param {string} text
 * @param {{ includeBare?: boolean, includeDirs?: boolean }} [opts]
 * @returns {Array<{ raw: string, path: string, line: number|null, endLine: number|null, col: number|null, start: number, end: number, isUrl: boolean, isAbsolute: boolean, isBare: boolean, isTruncated: boolean, isDirectory: boolean, kind: string }>}
 */
export function extractFileReferences(text, { includeBare = true, includeDirs = true } = {}) {
  if (typeof text !== 'string' || text.length === 0) return []

  // Mask http(s):// spans with spaces of identical length so offsets stay exact!
  const masked = text.replace(HTTP_URL_RE, (m) => ' '.repeat(m.length))
  const results = []

  REF_SCAN_RE.lastIndex = 0
  let m
  while ((m = REF_SCAN_RE.exec(masked)) !== null) {
    const raw = m[0]
    const start = m.index
    const end = start + raw.length

    // Check left boundary so we don't match mid-word (e.g. `foo=bar.js` is ok, `abcsrc/a.js` is not)
    if (start > 0) {
      const prev = masked[start - 1]
      if (/[A-Za-z0-9_]/.test(prev) && !raw.startsWith('File ')) continue
    }
    // Check right boundary
    if (end < masked.length) {
      const next = masked[end]
      if (/[A-Za-z0-9_./]/.test(next)) continue
    }

    // Python traceback capture
    if (m[1] && m[2]) {
      const parsed = parseFileRefString(`${m[1]}:${m[2]}`)
      if (parsed) {
        results.push({ raw, start, end, ...parsed })
      }
      continue
    }

    const parsed = parseFileRefString(raw)
    if (!parsed) continue
    if (parsed.isBare && !includeBare) continue
    if (parsed.isDirectory && !includeDirs) continue
    // Avoid false positive single-word directory matches like `a/b/` unless clearly plausible
    if (parsed.isDirectory && parsed.path.length < 4) continue

    results.push({ raw, start, end, ...parsed })
  }

  return results
}

/* ------------------------------------------------------------------- xterm v6 Wrapped-Line Link Mapper */

function isZeroWidthCp(cp) {
  return (
    cp < 0x20
    || (cp >= 0x7f && cp <= 0x9f)
    || (cp >= 0x0300 && cp <= 0x036f)
    || (cp >= 0x200b && cp <= 0x200f)
    || cp === 0x2060
    || (cp >= 0xfe00 && cp <= 0xfe0f)
    || cp === 0xfeff
  )
}

function isFullwidthCp(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f)
    || (cp >= 0x2e80 && cp <= 0x303e)
    || (cp >= 0x3041 && cp <= 0x33ff)
    || (cp >= 0x3400 && cp <= 0x4dbf)
    || (cp >= 0x4e00 && cp <= 0xa4cf)
    || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe10 && cp <= 0xfe19)
    || (cp >= 0xfe30 && cp <= 0xfe6f)
    || (cp >= 0xff01 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6)
    || (cp >= 0x1f300 && cp <= 0x1faff)
  )
}

function charDisplayWidth(ch) {
  const cp = ch.codePointAt(0)
  if (cp === undefined || isZeroWidthCp(cp)) return 0
  return isFullwidthCp(cp) ? 2 : 1
}

/**
 * Given an xterm.js active buffer and 1-based `bufferLineNumber`, join adjacent wrapped
 * lines (`line.isWrapped`), extract file/asset & http(s) links, and map character offsets
 * back to exact 1-based `{ start: { x, y }, end: { x, y } }` xterm IBufferRange coordinates.
 *
 * @param {{ length: number, getLine: (y0: number) => { isWrapped?: boolean, translateToString: (trimRight?: boolean) => string } | undefined }} buffer
 * @param {number} bufferLineNumber 1-based line number from xterm `ILinkProvider.provideLinks`
 * @returns {Array<{ range: { start: { x: number, y: number }, end: { x: number, y: number } }, text: string, ref: object | null, url: string | null }>}
 */
export function extractTerminalBufferLinks(buffer, bufferLineNumber) {
  if (!buffer || typeof buffer.getLine !== 'function' || !Number.isInteger(bufferLineNumber) || bufferLineNumber < 1) {
    return []
  }

  const targetIdx = bufferLineNumber - 1
  if (targetIdx >= buffer.length) return []

  // Walk backwards at most 2 wrapped lines to find logical line start
  let startIdx = targetIdx
  let backSteps = 0
  while (startIdx > 0 && backSteps < 2) {
    const cur = buffer.getLine(startIdx)
    if (!cur?.isWrapped) break
    startIdx -= 1
    backSteps += 1
  }

  // Walk forwards at most 2 wrapped lines to find logical line end
  let endIdx = targetIdx
  let fwdSteps = 0
  while (endIdx + 1 < buffer.length && fwdSteps < 2) {
    const next = buffer.getLine(endIdx + 1)
    if (!next?.isWrapped) break
    endIdx += 1
    fwdSteps += 1
  }

  // Build logical string + per-code-unit mapping to (1-based x, 1-based y)
  const segments = []
  let combined = ''
  const posMap = [] // index -> { x, y, width }

  for (let rowIdx = startIdx; rowIdx <= endIdx; rowIdx += 1) {
    const lineObj = buffer.getLine(rowIdx)
    if (!lineObj) continue
    const isLast = rowIdx === endIdx
    const str = lineObj.translateToString(isLast)
    segments.push({ rowIdx, str })
    let col = 1
    for (let i = 0; i < str.length;) {
      const cp = str.codePointAt(i)
      const step = cp !== undefined && cp > 0xffff ? 2 : 1
      const ch = str.slice(i, i + step)
      const w = charDisplayWidth(ch)
      const cell = { x: col, y: rowIdx + 1, width: Math.max(1, w) }
      posMap.push(cell)
      if (step === 2) posMap.push(cell)
      col += w
      i += step
    }
    combined += str
  }

  if (!combined.trim()) return []

  const links = []
  const toRange = (sIdx, eIdx) => {
    const startCell = posMap[sIdx]
    const endCell = posMap[Math.max(sIdx, eIdx - 1)]
    if (!startCell || !endCell) return null
    return {
      start: { x: startCell.x, y: startCell.y },
      end: { x: endCell.x + endCell.width - 1, y: endCell.y },
    }
  }

  // 1. File & asset references
  const refs = extractFileReferences(combined, { includeBare: true, includeDirs: true })
  for (const ref of refs) {
    const range = toRange(ref.start, ref.end)
    if (!range) continue
    // Only include links that overlap the queried `bufferLineNumber`
    if (range.start.y <= bufferLineNumber && range.end.y >= bufferLineNumber) {
      links.push({ range, text: ref.raw, ref, url: null })
    }
  }

  // 2. HTTP(S) URLs
  HTTP_URL_RE.lastIndex = 0
  let um
  while ((um = HTTP_URL_RE.exec(combined)) !== null) {
    const url = um[0].replace(/[.,;:!?]+$/, '')
    const range = toRange(um.index, um.index + url.length)
    if (!range) continue
    if (range.start.y <= bufferLineNumber && range.end.y >= bufferLineNumber) {
      links.push({ range, text: url, ref: null, url })
    }
  }

  return links
}

/* ------------------------------------------------------------------- Smart Open-Strategy Router */

/**
 * Decide the initial preview viewMode & line highlight strategy based on
 * resolved file metadata and where the user clicked.
 *
 * @param {object} resolved
 * @param {{ source?: string, preferMode?: string, line?: number|null, endLine?: number|null, hasDiffStat?: boolean }} [trigger]
 */
export function decideOpenStrategy(resolved, trigger = {}) {
  const kind = resolved?.kind || 'code'
  const hasGitDiff = Boolean(resolved?.gitStatus && resolved.gitStatus !== '??')
  const line = trigger?.line ?? resolved?.line ?? null
  const endLine = trigger?.endLine ?? resolved?.endLine ?? null
  const highlightLines = Number.isInteger(line) && line >= 1
    ? [line, Number.isInteger(endLine) && endLine >= line ? endLine : line]
    : null

  // Explicit Diff request (clicking `+12/-3` badge or preferMode='diff')
  if (trigger?.preferMode === 'diff' || trigger?.source === 'diff-badge') {
    return { viewMode: 'diff', highlightLines, showDiffToggle: true }
  }

  // Edit tool card on a modified code file without a specific line anchor -> Diff first
  if (trigger?.source === 'tool-edit' && hasGitDiff && kind === 'code' && !highlightLines) {
    return { viewMode: 'diff', highlightLines: null, showDiffToggle: true }
  }

  switch (kind) {
    case 'markdown':
      return { viewMode: 'markdown', highlightLines, showDiffToggle: hasGitDiff }
    case 'html':
      return { viewMode: 'html', highlightLines, showDiffToggle: hasGitDiff }
    case 'image':
    case 'svg':
      return { viewMode: 'image', highlightLines: null, showDiffToggle: false }
    case 'json':
    case 'csv':
      return { viewMode: 'structured', highlightLines, showDiffToggle: hasGitDiff }
    case 'pdf':
    case 'audio':
    case 'video':
      return { viewMode: 'media', highlightLines: null, showDiffToggle: false }
    case 'directory':
      return { viewMode: 'directory', highlightLines: null, showDiffToggle: false }
    case 'binary':
      return { viewMode: 'binary', highlightLines: null, showDiffToggle: false }
    default:
      return { viewMode: 'source', highlightLines, showDiffToggle: hasGitDiff }
  }
}

/* ------------------------------------------------------------------- Session Assets Aggregator */

const EDIT_VERB_RE = /^(?:edit|write|patch|apply|create|update|delete|rm|mv|replace|multiedit|write_file|edit_file|replace_file_content|multi_replace_file_content)$/i
const READ_VERB_RE = /^(?:read|read_file|view|view_file|cat|open|inspect|search|grep|rg|find|glob)$/i

/**
 * Aggregate deduplicated session assets touched or mentioned in the active pane's
 * transcript frames, live screen text, and git modified files.
 *
 * @param {{ frames?: Array<any>, screenText?: string, gitFiles?: Array<any> }} input
 * @returns {Array<{ path: string, name: string, kind: string, category: 'modified'|'artifact'|'media'|'read', source: string, line: number|null, gitStatus: string|null, added: number|null, deleted: number|null, count: number }>}
 */
export function collectSessionAssets({ frames = [], screenText = '', gitFiles = [] } = {}) {
  const byPath = new Map()

  const upsert = (filePath, patch = {}) => {
    const clean = String(filePath || '').trim().replace(/^\.\//, '')
    if (!clean || clean.endsWith('/')) return
    const kind = classifyAssetKind(clean)
    const name = clean.slice(clean.lastIndexOf('/') + 1)
    const prev = byPath.get(clean)
    if (!prev) {
      byPath.set(clean, {
        path: clean,
        name,
        kind,
        category: patch.category || (kind === 'image' || kind === 'svg' || kind === 'html' || kind === 'pdf' || kind === 'audio' || kind === 'video' ? 'media' : kind === 'markdown' ? 'artifact' : 'read'),
        source: patch.source || 'mention',
        line: patch.line ?? null,
        gitStatus: patch.gitStatus ?? null,
        added: patch.added ?? null,
        deleted: patch.deleted ?? null,
        count: 1,
      })
      return
    }
    prev.count += 1
    if (patch.line && !prev.line) prev.line = patch.line
    if (patch.gitStatus) prev.gitStatus = patch.gitStatus
    if (typeof patch.added === 'number') prev.added = patch.added
    if (typeof patch.deleted === 'number') prev.deleted = patch.deleted
    // Priority upgrade: modified > media > artifact > read
    const rank = { modified: 4, media: 3, artifact: 2, read: 1 }
    if (patch.category && (rank[patch.category] || 0) > (rank[prev.category] || 0)) {
      prev.category = patch.category
      prev.source = patch.source || prev.source
    }
  }

  // 1. Git modified files
  for (const gf of Array.isArray(gitFiles) ? gitFiles : []) {
    if (!gf?.path) continue
    upsert(gf.path, {
      category: 'modified',
      source: 'git',
      gitStatus: gf.status || 'M',
      added: Number.isFinite(gf.added) ? gf.added : null,
      deleted: Number.isFinite(gf.deleted) ? gf.deleted : null,
    })
  }

  // 2. Transcript frames (tool calls + markdown prose/images)
  for (const frame of Array.isArray(frames) ? frames : []) {
    if (!frame) continue
    if (frame.kind === 'work' && Array.isArray(frame.rows)) {
      for (const row of frame.rows) {
        const verb = String(row?.verb || '').trim()
        const obj = String(row?.object || '')
        const isEdit = EDIT_VERB_RE.test(verb)
        const isRead = READ_VERB_RE.test(verb)
        const refs = extractFileReferences(obj, { includeBare: true, includeDirs: false })
        for (const r of refs) {
          const isMedia = r.kind === 'image' || r.kind === 'svg' || r.kind === 'html' || r.kind === 'pdf' || r.kind === 'audio' || r.kind === 'video'
          const cat = isEdit ? 'modified' : isMedia ? 'media' : r.kind === 'markdown' ? 'artifact' : (isRead ? 'read' : 'read')
          upsert(r.path, { category: cat, source: isEdit ? 'edit' : isRead ? 'read' : 'tool', line: r.line })
        }
      }
    } else if ((frame.kind === 'text' || frame.kind === 'final') && typeof frame.text === 'string') {
      const refs = extractFileReferences(frame.text, { includeBare: false, includeDirs: false })
      for (const r of refs) {
        const isMedia = r.kind === 'image' || r.kind === 'svg' || r.kind === 'html' || r.kind === 'pdf'
        const cat = isMedia ? 'media' : r.kind === 'markdown' ? 'artifact' : 'read'
        upsert(r.path, { category: cat, source: 'mention', line: r.line })
      }
    }
  }

  // 3. Live screen fallback
  if (typeof screenText === 'string' && screenText.trim()) {
    const refs = extractFileReferences(screenText, { includeBare: false, includeDirs: false })
    for (const r of refs) {
      const isMedia = r.kind === 'image' || r.kind === 'svg' || r.kind === 'html' || r.kind === 'pdf'
      upsert(r.path, { category: isMedia ? 'media' : r.kind === 'markdown' ? 'artifact' : 'read', source: 'screen', line: r.line })
    }
  }

  const order = { modified: 0, media: 1, artifact: 2, read: 3 }
  return [...byPath.values()].sort((a, b) => {
    const oa = order[a.category] ?? 9
    const ob = order[b.category] ?? 9
    if (oa !== ob) return oa - ob
    return b.count - a.count || a.path.localeCompare(b.path)
  })
}
