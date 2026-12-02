import React, { useCallback, useMemo, useRef, useState } from 'react'
import {
  DshFileTypeIcon,
  DshSegmentedControl,
  useDshCodeHighlighter,
} from '../dsh-bridge.jsx'
import {
  computeDiffStatBlocks,
  computeWordDiff,
  highlightCodeLine,
  parseUnifiedDiff,
} from '../../fleet/diff-view.jsx'
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconExternal,
  IconFile,
  IconSpinner,
  IconWrap,
} from '../../fleet/icons.jsx'

const SYNTAX_TOKEN_STYLE = {
  keyword: { color: 'var(--fleet-syn-keyword, #cf222e)' },
  string: { color: 'var(--fleet-syn-string, #0a3069)' },
  comment: { color: 'var(--fleet-syn-comment, var(--fleet-text-3))', fontStyle: 'italic' },
  number: { color: 'var(--fleet-syn-number, #0550ae)' },
  type: { color: 'var(--fleet-syn-type, #953800)' },
  attr: { color: 'var(--fleet-syn-attr, #8250df)' },
  heading: { color: 'var(--fleet-syn-heading, var(--fleet-accent))', fontWeight: 600 },
}

const MODE_OPTIONS = [
  { value: 'unified', label: 'Unified' },
  { value: 'split', label: 'Split' },
]

export function splitFilePath(rawPath) {
  const normalized = String(rawPath || '').replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  if (idx < 0) return { dir: '', name: normalized || '(unknown)' }
  return {
    dir: normalized.slice(0, idx + 1),
    name: normalized.slice(idx + 1) || normalized,
  }
}

function normalizeStatus(raw) {
  const s = String(raw || 'M').trim().toUpperCase()
  if (s === 'A' || s.startsWith('ADD')) return 'A'
  if (s === 'D' || s.startsWith('DEL')) return 'D'
  if (s === 'R' || s.startsWith('REN')) return 'R'
  return 'M'
}

/**
 * Parse raw diff text, including hunk-only snippets without `diff --git` headers.
 */
function parseFallbackDiff(diffText) {
  const text = String(diffText || '')
  if (!text.trim()) return []
  const parsed = parseUnifiedDiff(text)
  if (parsed.length > 0) return parsed
  if (/^@@ -\d+/m.test(text)) {
    return parseUnifiedDiff(`--- a/patch\n+++ b/patch\n${text}`)
  }
  return []
}

function normalizeStructuredFile(file, index) {
  const hunks = Array.isArray(file?.hunks)
    ? file.hunks.map((h) => ({
        header: String(h?.header || '@@ -1,1 +1,1 @@'),
        oldStart: Number.isFinite(h?.oldStart) ? h.oldStart : 1,
        newStart: Number.isFinite(h?.newStart) ? h.newStart : 1,
        lines: Array.isArray(h?.lines)
          ? h.lines.map((l) => ({
              type: l?.type === 'add' || l?.type === 'del' || l?.type === 'meta' ? l.type : 'ctx',
              oldNum: l?.oldNum ?? null,
              newNum: l?.newNum ?? null,
              text: typeof l?.text === 'string' ? l.text : String(l?.text ?? ''),
            }))
          : [],
      }))
    : []
  let added = Number.isFinite(file?.added) ? file.added : 0
  let removed = Number.isFinite(file?.removed) ? file.removed : 0
  if (added === 0 && removed === 0 && hunks.length > 0) {
    for (const h of hunks) {
      for (const l of h.lines) {
        if (l.type === 'add') added += 1
        else if (l.type === 'del') removed += 1
      }
    }
  }
  return {
    path: String(file?.path || file?.newPath || file?.oldPath || `file-${index + 1}`),
    oldPath: file?.oldPath ?? null,
    newPath: file?.newPath ?? null,
    status: normalizeStatus(file?.status),
    added,
    removed,
    isBinary: Boolean(file?.isBinary),
    hunks,
  }
}

function buildHunkRows(lines) {
  const unified = []
  const split = []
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
      const wordPairs = []
      for (let p = 0; p < pairCount; p += 1) {
        wordPairs.push(computeWordDiff(dels[p].text, adds[p].text))
      }
      for (let d = 0; d < dels.length; d += 1) {
        unified.push({ ...dels[d], segments: d < pairCount ? wordPairs[d].oldSegments : null })
      }
      for (let a = 0; a < adds.length; a += 1) {
        unified.push({ ...adds[a], segments: a < pairCount ? wordPairs[a].newSegments : null })
      }
      const maxPairs = Math.max(dels.length, adds.length)
      for (let k = 0; k < maxPairs; k += 1) {
        split.push({
          left: k < dels.length ? { ...dels[k], segments: k < pairCount ? wordPairs[k].oldSegments : null } : null,
          right: k < adds.length ? { ...adds[k], segments: k < pairCount ? wordPairs[k].newSegments : null } : null,
        })
      }
    } else if (row.type === 'ctx') {
      unified.push({ ...row, segments: null })
      split.push({ left: { ...row, segments: null }, right: { ...row, segments: null } })
      i += 1
    } else {
      unified.push({ ...row, segments: null })
      split.push({ left: { ...row, segments: null }, right: null })
      i += 1
    }
  }
  return { unified, split }
}

function isSingleSidedFile(file) {
  if (file.status === 'A' || file.status === 'D') return true
  if (file.added > 0 && file.removed === 0) return true
  if (file.removed > 0 && file.added === 0) return true
  return false
}

function serializeFilePatch(file) {
  const out = [`--- a/${file.oldPath || file.path}`, `+++ b/${file.newPath || file.path}`]
  for (const h of file.hunks) {
    out.push(h.header)
    for (const l of h.lines) {
      const prefix = l.type === 'add' ? '+' : l.type === 'del' ? '-' : l.type === 'meta' ? '' : ' '
      out.push(`${prefix}${l.text}`)
    }
  }
  return out.join('\n')
}

function renderDshTokens(highlighter, text, keyPrefix) {
  if (!highlighter || !text) return null
  try {
    let raw = null
    if (typeof highlighter === 'function') {
      raw = highlighter(text)
    } else if (typeof highlighter.highlightLine === 'function') {
      raw = highlighter.highlightLine(text)
    } else if (typeof highlighter.highlight === 'function') {
      raw = highlighter.highlight(text)
    } else if (typeof highlighter.tokens === 'function') {
      raw = highlighter.tokens(text)
    }
    if (raw == null) return null
    if (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === 'object' && 'content' in raw[0]) {
      return raw.map((tok, idx) => (
        <span
          key={`${keyPrefix}-sh-${idx}`}
          style={tok.color ? { color: tok.color } : undefined}
        >
          {tok.content}
        </span>
      ))
    }
    return raw
  } catch {
    return null
  }
}

function renderCodeLine(text, filePath, highlighter, keyPrefix) {
  const shikiNode = renderDshTokens(highlighter, text, keyPrefix)
  if (shikiNode != null) return shikiNode
  const tokens = highlightCodeLine(text, filePath)
  if (tokens.length === 0) return ''
  if (tokens.length === 1 && tokens[0].kind === 'plain') return tokens[0].text
  return tokens.map((tok, i) => (
    tok.kind === 'plain'
      ? <span key={`${keyPrefix}-${i}`}>{tok.text}</span>
      : <span key={`${keyPrefix}-${i}`} style={SYNTAX_TOKEN_STYLE[tok.kind]}>{tok.text}</span>
  ))
}

function renderCellCode(text, segments, type, filePath, highlighter, keyPrefix) {
  if (!segments || segments.length === 0) {
    return renderCodeLine(text, filePath, highlighter, keyPrefix)
  }
  const cls = type === 'add' ? 'fl-udiff-wadd' : 'fl-udiff-wdel'
  return segments.map((seg, idx) => (
    seg.changed
      ? <span key={idx} className={cls}>{renderCodeLine(seg.text, filePath, highlighter, `${keyPrefix}c${idx}`)}</span>
      : <span key={idx}>{renderCodeLine(seg.text, filePath, highlighter, `${keyPrefix}u${idx}`)}</span>
  ))
}

function StatMicroBar({ added, removed }) {
  const blocks = computeDiffStatBlocks(added, removed, 5)
  return (
    <span className="fl-udiff-microbar" aria-hidden="true" title={`+${added} / -${removed}`}>
      {blocks.map((kind, idx) => (
        <span key={idx} className={`fl-udiff-mb fl-udiff-mb--${kind}`} />
      ))}
    </span>
  )
}

function UnifiedDiffFileCard({
  file,
  mode,
  wrap,
  collapsed,
  onToggleCollapse,
  onOpenFile,
  onCopyPatch,
}) {
  const highlighter = useDshCodeHighlighter(file.path)
  const [copied, setCopied] = useState(false)
  const leftRef = useRef(null)
  const rightRef = useRef(null)
  const syncingRef = useRef(false)

  const { dir, name } = useMemo(() => splitFilePath(file.path), [file.path])
  const preparedHunks = useMemo(
    () => file.hunks.map((h) => ({ ...h, ...buildHunkRows(h.lines) })),
    [file.hunks],
  )
  const singleSided = useMemo(() => isSingleSidedFile(file), [file])
  const effectiveLayout = mode === 'split'
    ? (singleSided ? 'single-sided' : 'split')
    : 'unified'

  const handleCopy = useCallback((e) => {
    e.stopPropagation()
    const patch = serializeFilePatch(file)
    if (typeof onCopyPatch === 'function') {
      onCopyPatch(patch, file)
    } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(patch).catch(() => {})
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }, [file, onCopyPatch])

  const syncScroll = useCallback((source) => (e) => {
    if (syncingRef.current) return
    const target = source === 'left' ? rightRef.current : leftRef.current
    if (!target) return
    syncingRef.current = true
    target.scrollLeft = e.currentTarget.scrollLeft
    syncingRef.current = false
  }, [])

  return (
    <article
      className="fl-udiff-file"
      data-udiff-file={file.path}
      data-udiff-layout={effectiveLayout}
    >
      <header className="fl-udiff-fhead">
        <button
          type="button"
          className="fl-udiff-fhead-toggle"
          aria-expanded={!collapsed}
          onClick={() => onToggleCollapse(file.path)}
        >
          {collapsed ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
          <span className="fl-udiff-ficon">
            <DshFileTypeIcon
              name={file.path}
              size={14}
              fallback={<IconFile size={13} />}
            />
          </span>
          <span className="fl-udiff-path" title={file.path}>
            {file.status === 'R' && file.oldPath && file.oldPath !== file.path && (
              <span className="fl-udiff-dir">{file.oldPath} → </span>
            )}
            {dir && <span className="fl-udiff-dir">{dir}</span>}
            <strong className="fl-udiff-name">{name}</strong>
          </span>
          <span className="fl-udiff-badge" data-status={file.status}>{file.status}</span>
        </button>

        <div className="fl-udiff-fhead-meta">
          <span className="fl-udiff-stat dsh-fleet-num">
            <span className="fl-udiff-add">+{file.added}</span>
            <span className="fl-udiff-del">-{file.removed}</span>
          </span>
          <StatMicroBar added={file.added} removed={file.removed} />
          <button
            type="button"
            className="fl-udiff-btn"
            data-udiff-copy-patch={file.path}
            onClick={handleCopy}
            title="复制此文件 Patch"
          >
            {copied ? <IconCheck size={11} /> : <IconCopy size={11} />}
            <span>{copied ? '已复制' : '复制补丁'}</span>
          </button>
          {typeof onOpenFile === 'function' && (
            <button
              type="button"
              className="fl-udiff-btn"
              data-udiff-open-file={file.path}
              onClick={(e) => {
                e.stopPropagation()
                onOpenFile(file.path)
              }}
              title="打开文件"
            >
              <IconExternal size={11} />
              <span>打开</span>
            </button>
          )}
        </div>
      </header>

      {!collapsed && (
        <div className={`fl-udiff-body${wrap ? ' is-wrap' : ''}`}>
          {file.isBinary ? (
            <div className="fl-udiff-empty" data-udiff-state="binary">
              二进制文件，无法显示文本差异
            </div>
          ) : preparedHunks.length === 0 ? (
            <div className="fl-udiff-empty" data-udiff-state="no-hunks">
              文件内容无行级变更
            </div>
          ) : effectiveLayout === 'split' ? (
            <div className="fl-udiff-split" data-udiff-split="true">
              {['left', 'right'].map((side) => (
                <div
                  key={side}
                  ref={side === 'left' ? leftRef : rightRef}
                  className={`fl-udiff-split-col fl-udiff-split-col--${side}`}
                  onScroll={syncScroll(side)}
                >
                  {preparedHunks.map((hunk, hi) => (
                    <div key={hi} className="fl-udiff-hunk">
                      <div className="fl-udiff-hunk-head">
                        {side === 'left' ? hunk.header : ' '}
                      </div>
                      {hunk.split.map((pair, ri) => {
                        const cell = side === 'left' ? pair.left : pair.right
                        const num = side === 'left' ? cell?.oldNum : cell?.newNum
                        const rowCls = cell ? `is-${cell.type}` : 'is-empty'
                        const sign = cell?.type === 'add' ? '+' : cell?.type === 'del' ? '-' : ' '
                        return (
                          <div key={ri} className={`fl-udiff-srow ${rowCls}`}>
                            <span className="fl-udiff-gutter dsh-fleet-num">{num ?? ''}</span>
                            <span className="fl-udiff-sign">{sign}</span>
                            <span className="fl-udiff-code">
                              {cell ? renderCellCode(cell.text, cell.segments, cell.type, file.path, highlighter, `s${hi}-${ri}`) : ' '}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <div className="fl-udiff-unified" data-udiff-unified="true">
              {preparedHunks.map((hunk, hi) => (
                <div key={hi} className="fl-udiff-hunk">
                  <div className="fl-udiff-hunk-head">{hunk.header}</div>
                  {hunk.unified.map((row, ri) => {
                    const sign = row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' '
                    return (
                      <div key={ri} className={`fl-udiff-urow is-${row.type}`}>
                        <span className="fl-udiff-gutter dsh-fleet-num">{row.oldNum ?? ''}</span>
                        <span className="fl-udiff-gutter fl-udiff-gutter--new dsh-fleet-num">{row.newNum ?? ''}</span>
                        <span className="fl-udiff-sign">{sign}</span>
                        <span className="fl-udiff-code">
                          {renderCellCode(row.text, row.segments, row.type, file.path, highlighter, `u${hi}-${ri}`)}
                        </span>
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </article>
  )
}

export function UnifiedDiffViewer({
  files = null,
  diffText = '',
  stat = '',
  loading = false,
  truncated = false,
  compact = false,
  defaultMode = 'unified',
  headerExtra = null,
  onOpenFile = null,
  onCopyPatch = null,
  emptyText = '工作区与该快照无差异',
}) {
  const [mode, setMode] = useState(() => (defaultMode === 'split' ? 'split' : 'unified'))
  const [wrap, setWrap] = useState(false)
  const [collapsedMap, setCollapsedMap] = useState({})

  const normalizedFiles = useMemo(() => {
    if (Array.isArray(files) && files.length > 0) {
      return files.map(normalizeStructuredFile)
    }
    const parsed = parseFallbackDiff(diffText)
    return parsed.map(normalizeStructuredFile)
  }, [files, diffText])

  const totals = useMemo(() => {
    let added = 0
    let removed = 0
    for (const f of normalizedFiles) {
      added += f.added
      removed += f.removed
    }
    return { files: normalizedFiles.length, added, removed }
  }, [normalizedFiles])

  const allCollapsed = normalizedFiles.length > 0
    && normalizedFiles.every((f) => Boolean(collapsedMap[f.path]))

  const handleToggleCollapse = useCallback((filePath) => {
    setCollapsedMap((prev) => ({ ...prev, [filePath]: !prev[filePath] }))
  }, [])

  const handleToggleAll = useCallback(() => {
    if (allCollapsed) {
      setCollapsedMap({})
      return
    }
    const next = {}
    for (const f of normalizedFiles) next[f.path] = true
    setCollapsedMap(next)
  }, [allCollapsed, normalizedFiles])

  const fallbackSegmented = (
    <div className="fl-udiff-seg" role="group" aria-label="Diff 视图模式">
      {MODE_OPTIONS.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className={`fl-udiff-seg-btn${mode === opt.value ? ' is-active' : ''}`}
          aria-pressed={mode === opt.value}
          data-udiff-mode-btn={opt.value}
          onClick={() => setMode(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )

  return (
    <div
      className={`fl-udiff${compact ? ' fl-udiff--compact' : ''}`}
      data-unified-diff-viewer="true"
      data-udiff-mode={mode}
    >
      <div className="fl-udiff-bar">
        <div className="fl-udiff-bar-left">
          <span className="fl-udiff-count dsh-fleet-num">{totals.files} 个文件</span>
          {(totals.added > 0 || totals.removed > 0) && (
            <>
              <span className="fl-udiff-stat dsh-fleet-num">
                <span className="fl-udiff-add">+{totals.added}</span>
                <span className="fl-udiff-del">-{totals.removed}</span>
              </span>
              <StatMicroBar added={totals.added} removed={totals.removed} />
            </>
          )}
          {stat && <span className="fl-udiff-stat-txt">{stat}</span>}
        </div>

        <div className="fl-udiff-bar-right">
          {headerExtra}
          <DshSegmentedControl
            size="sm"
            value={mode}
            options={MODE_OPTIONS}
            onChange={(next) => setMode(next === 'split' ? 'split' : 'unified')}
            fallback={fallbackSegmented}
          />
          <button
            type="button"
            className={`fl-udiff-btn${wrap ? ' is-active' : ''}`}
            aria-pressed={wrap}
            data-udiff-wrap-toggle="true"
            onClick={() => setWrap((v) => !v)}
            title="切换自动换行"
          >
            <IconWrap size={11} />
            <span>自动换行</span>
          </button>
          {normalizedFiles.length > 0 && (
            <button
              type="button"
              className="fl-udiff-btn"
              data-udiff-collapse-all="true"
              onClick={handleToggleAll}
            >
              <span>{allCollapsed ? '展开全部' : '折叠全部'}</span>
            </button>
          )}
        </div>
      </div>

      {truncated && (
        <div className="fl-udiff-notice" data-udiff-truncated="true">
          Diff 内容较大，已截断展示部分变更。
        </div>
      )}

      {loading ? (
        <div className="fl-udiff-empty" data-udiff-state="loading">
          <IconSpinner size={12} className="dsh-fleet-spin" />
          <span>正在计算 Diff…</span>
        </div>
      ) : normalizedFiles.length === 0 ? (
        <div className="fl-udiff-empty" data-udiff-state="empty">
          {diffText && diffText.trim() ? diffText.trim() : emptyText}
        </div>
      ) : (
        <div className="fl-udiff-list">
          {normalizedFiles.map((file) => (
            <UnifiedDiffFileCard
              key={file.path}
              file={file}
              mode={mode}
              wrap={wrap}
              collapsed={Boolean(collapsedMap[file.path])}
              onToggleCollapse={handleToggleCollapse}
              onOpenFile={onOpenFile}
              onCopyPatch={onCopyPatch}
            />
          ))}
        </div>
      )}
    </div>
  )
}
