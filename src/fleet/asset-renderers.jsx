/**
 * Multi-Format Zero-Dependency File & Asset Preview Renderers (dsh-fleet V8):
 *  - `CodePreview`: line-numbered syntax-highlighted code viewer with jump-to-line pulse,
 *    click/Shift+click line-range selection -> quote `@file:L10-L25` to composer,
 *    soft-wrap, quick find, `.env` reveal toggle, and large-file pagination.
 *  - `MarkdownPreview`: renders via `RichMarkdown` with recursive link opening + TOC toggle.
 *  - `ImageCanvasPreview`: zoom (25%-400% / fit / 1:1), pan, checkerboard & backdrop toggle,
 *    natural dimensions & file metadata (SVG rendered safely via `<img>`).
 *  - `HtmlSandboxPreview`: `<iframe sandbox="allow-scripts" srcDoc={content} />` (NO allow-same-origin!)
 *    with responsive viewport presets (`auto` / `1280` / `768` / `390`).
 *  - `StructuredDataPreview`: collapsible JSON tree + sortable/filterable CSV/TSV table.
 *  - `MediaDocPreview`: native PDF / Audio / Video preview with download fallback.
 *  - `DirectoryPreview`: clickable folder listing with file-type icons & git badges.
 *  - `BinaryFallbackPreview`: metadata + 256-byte Hex/ASCII dump + download.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  FileTypeIcon,
  IconAlert,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconExternal,
  IconEye,
  IconFolder,
  IconRefresh,
  IconWrap,
} from './icons.jsx'
import { RichMarkdown } from './rich-render.jsx'
import { DshCodeBlock, DshDraggableImage, DshImageLightbox, DshJsonTree, hasDshPrimitive } from '../ui/dsh-bridge.jsx'
import { tokenizeCodeLine } from './screen-digest.js'

const SYNTAX_STYLE = {
  keyword: { color: 'var(--fleet-syn-keyword)' },
  string: { color: 'var(--fleet-syn-string)' },
  comment: { color: 'var(--fleet-syn-comment)', fontStyle: 'italic' },
  number: { color: 'var(--fleet-syn-number)' },
  type: { color: 'var(--fleet-syn-type)' },
  attr: { color: 'var(--fleet-syn-attr)' },
  heading: { color: 'var(--fleet-syn-heading)', fontWeight: 600 },
}

export function formatBytesCompact(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/* ------------------------------------------------------------------- 1. CodePreview */

export function CodePreview({
  meta,
  content = '',
  highlightLines = null,
  onQuoteLines = null,
  onLoadMore = null,
  onToggleReveal = null,
  loadingMore = false,
}) {
  const [wrap, setWrap] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [selAnchor, setSelAnchor] = useState(null)
  const [selRange, setSelRange] = useState(null) // [start, end]
  const [copiedCode, setCopiedCode] = useState(false)
  const listRef = useRef(null)

  const startLine = meta?.start || 1
  const ext = meta?.ext || ''
  const rawLines = useMemo(() => (content === '' ? [] : String(content).split('\n')), [content])

  const needle = findQuery.trim().toLowerCase()
  const matchCount = useMemo(() => {
    if (!needle) return 0
    let c = 0
    for (const l of rawLines) {
      if (l.toLowerCase().includes(needle)) c += 1
    }
    return c
  }, [rawLines, needle])

  // Smooth scroll to highlight line when opened or anchor changes
  useEffect(() => {
    const targetLine = Array.isArray(highlightLines) ? highlightLines[0] : null
    if (!targetLine || !listRef.current) return
    const row = listRef.current.querySelector?.(`[data-line-no="${targetLine}"]`)
    if (row && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [highlightLines?.[0], highlightLines?.[1], meta?.path])

  const handleLineClick = (lineNo, e) => {
    if (e.shiftKey && selAnchor !== null) {
      setSelRange([Math.min(selAnchor, lineNo), Math.max(selAnchor, lineNo)])
    } else if (selRange && selRange[0] === lineNo && selRange[1] === lineNo) {
      setSelAnchor(null)
      setSelRange(null)
    } else {
      setSelAnchor(lineNo)
      setSelRange([lineNo, lineNo])
    }
  }

  const handleQuoteSelection = () => {
    if (!selRange || typeof onQuoteLines !== 'function') return
    const [s, e] = selRange
    const snippet = rawLines.slice(Math.max(0, s - startLine), Math.max(0, e - startLine + 1)).join('\n')
    onQuoteLines({
      file: meta?.relPath || meta?.path || '',
      startLine: s,
      endLine: e,
      code: snippet.slice(0, 1200),
    })
    setSelRange(null)
    setSelAnchor(null)
  }

  return (
    <div className="dsh-fleet-code-viewer">
      {meta?.sensitive && (
        <div className="dsh-fleet-preview-env-bar">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <IconAlert size={13} />
            <span>
              {meta.redacted ? '敏感配置文件（环境变量值已默认脱敏）' : '当前正在显示明文环境变量，请注意屏幕隐私'}
            </span>
          </span>
          {typeof onToggleReveal === 'function' && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => onToggleReveal(!meta.redacted)}
            >
              <IconEye size={11} />
              <span>{meta.redacted ? '临时显示明文' : '恢复脱敏'}</span>
            </button>
          )}
        </div>
      )}

      <div className="dsh-fleet-preview-subbar">
        <input
          type="search"
          className="dsh-fleet-preview-find"
          value={findQuery}
          onChange={(e) => setFindQuery(e.target.value)}
          placeholder="在文件中过滤/查找…"
          aria-label="在文件中查找"
        />
        {needle && (
          <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
            {matchCount} 行命中
          </span>
        )}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
          {selRange && typeof onQuoteLines === 'function' && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm"
              onClick={handleQuoteSelection}
              title="将选中行引用到对话输入框"
            >
              引用 L{selRange[0]}{selRange[1] > selRange[0] ? `-L${selRange[1]}` : ''} 到对话
            </button>
          )}
          <button
            type="button"
            className={`dsh-fleet-ghost-btn ${wrap ? 'dsh-fleet-ghost-btn--active' : ''}`}
            onClick={() => setWrap((v) => !v)}
            title="切换自动换行"
          >
            <IconWrap size={12} />
          </button>
          <button
            type="button"
            className="dsh-fleet-ghost-btn"
            onClick={async () => {
              try {
                await globalThis.navigator?.clipboard?.writeText(content)
                setCopiedCode(true)
                setTimeout(() => setCopiedCode(false), 1500)
              } catch { /* ignore */ }
            }}
            title="复制文件内容"
          >
            {copiedCode ? <IconCheck size={12} /> : <IconCopy size={12} />}
          </button>
        </div>
      </div>

      <div
        ref={listRef}
        className={`dsh-fleet-code-scroll ${wrap ? 'dsh-fleet-code-scroll--wrap' : ''}`}
      >
        {rawLines.length === 0 ? (
          <div className="dsh-fleet-preview-empty">（空文件）</div>
        ) : (
          <table className="dsh-fleet-code-table">
            <tbody>
              {rawLines.map((line, idx) => {
                const lineNo = startLine + idx
                const isHl = Array.isArray(highlightLines) && lineNo >= highlightLines[0] && lineNo <= highlightLines[1]
                const isSel = Array.isArray(selRange) && lineNo >= selRange[0] && lineNo <= selRange[1]
                const isFindHit = Boolean(needle && line.toLowerCase().includes(needle))
                const tokens = idx < 1500 ? tokenizeCodeLine(line, ext) : [{ text: line, kind: 'plain' }]
                const rowClass = [
                  'dsh-fleet-code-row',
                  isHl ? 'dsh-fleet-code-row--hl' : '',
                  isSel ? 'dsh-fleet-code-row--sel' : '',
                  isFindHit ? 'dsh-fleet-code-row--find' : '',
                ].filter(Boolean).join(' ')
                return (
                  <tr key={lineNo} data-line-no={lineNo} className={rowClass}>
                    <td
                      className="dsh-fleet-code-gutter dsh-fleet-num"
                      onClick={(e) => handleLineClick(lineNo, e)}
                      title="单击选中行，Shift+单击选中区间"
                    >
                      {lineNo}
                    </td>
                    <td className="dsh-fleet-code-cell">
                      {tokens.length === 0 ? '\u00a0' : tokens.map((tok, ti) => (
                        tok.kind === 'plain' ? (
                          <span key={ti}>{tok.text}</span>
                        ) : (
                          <span key={ti} style={SYNTAX_STYLE[tok.kind]}>{tok.text}</span>
                        )
                      ))}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}

        {meta?.truncated && typeof onLoadMore === 'function' && (
          <div className="dsh-fleet-preview-more">
            <span className="dsh-fleet-num">
              已显示第 {meta.start || 1}–{meta.end || rawLines.length} 行（共 {meta.totalLines || '?'} 行）
            </span>
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              disabled={loadingMore}
              onClick={onLoadMore}
            >
              {loadingMore ? '加载中…' : '加载后续内容'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------- 2. MarkdownPreview */

export function MarkdownPreview({ content = '', onOpenFile = null, resolveRawUrl = null }) {
  const [source, setSource] = useState(false)
  const [tocOpen, setTocOpen] = useState(false)
  const headings = useMemo(() => {
    const out = []
    for (const line of String(content).split('\n')) {
      const m = line.match(/^(#{1,4})\s+(.+)$/)
      if (m) out.push({ level: m[1].length, text: m[2].trim() })
    }
    return out
  }, [content])

  if (source) return <div className="dsh-fleet-md-preview"><div className="dsh-fleet-preview-subbar"><button type="button" className="dsh-fleet-ghost-btn" onClick={() => setSource(false)}>预览</button></div><DshCodeBlock code={content} lang="markdown" fallback={<pre className="dsh-fleet-code-block">{content}</pre>} /></div>
  return (
    <div className="dsh-fleet-md-preview">
      {headings.length >= 3 && (
        <div className="dsh-fleet-preview-subbar">
          <button
            type="button"
            className={`dsh-fleet-ghost-btn ${tocOpen ? 'dsh-fleet-ghost-btn--active' : ''}`}
            onClick={() => setTocOpen((v) => !v)}
          >
            {tocOpen ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
            <span>目录 ({headings.length})</span>
          </button>
        </div>
      )}
      <div className="dsh-fleet-preview-subbar"><button type="button" className="dsh-fleet-ghost-btn" onClick={() => setSource(true)}>源码</button></div>
      {tocOpen && headings.length > 0 && (
        <div className="dsh-fleet-md-toc">
          {headings.map((h, i) => (
            <div key={i} className="dsh-fleet-md-toc-item" style={{ paddingLeft: (h.level - 1) * 12 }}>
              {h.text}
            </div>
          ))}
        </div>
      )}
      <div className="dsh-fleet-md-preview-body">
        <RichMarkdown text={content} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------- 3. ImageCanvasPreview */

export function ImageCanvasPreview({ meta, rawUrl = '', content = '' }) {
  const [zoom, setZoom] = useState(1) // 0.25 .. 4, or 'fit'
  const [fitMode, setFitMode] = useState(true)
  const [backdrop, setBackdrop] = useState('checker') // 'checker' | 'dark' | 'light'
  const [naturalSize, setNaturalSize] = useState(null)
  const [imgError, setImgError] = useState(false)
  const [svgSource, setSvgSource] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const isSvg = meta?.ext === 'svg' || /svg/i.test(meta?.mime || '')

  useEffect(() => {
    setFitMode(true)
    setZoom(1)
    setNaturalSize(null)
    setImgError(false)
    setSvgSource(false)
    setLightboxOpen(false)
  }, [rawUrl])

  const adjustZoom = (delta) => {
    setFitMode(false)
    setZoom((z) => Math.max(0.25, Math.min(4, Math.round((z + delta) * 100) / 100)))
  }

  return (
    <div className="dsh-fleet-img-viewer">
      <div className="dsh-fleet-preview-subbar">
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {!svgSource && (
            <>
              <button type="button" className="dsh-fleet-ghost-btn" onClick={() => adjustZoom(-0.25)} title="缩小">
                −
              </button>
              <span className="dsh-fleet-num" style={{ fontSize: 11, minWidth: 42, textAlign: 'center' }}>
                {fitMode ? '适应' : `${Math.round(zoom * 100)}%`}
              </span>
              <button type="button" className="dsh-fleet-ghost-btn" onClick={() => adjustZoom(0.25)} title="放大">
                +
              </button>
              <button
                type="button"
                className={`dsh-fleet-ghost-btn ${fitMode ? 'dsh-fleet-ghost-btn--active' : ''}`}
                onClick={() => { setFitMode(true); setZoom(1) }}
              >
                适应
              </button>
              <button
                type="button"
                className={`dsh-fleet-ghost-btn ${!fitMode && zoom === 1 ? 'dsh-fleet-ghost-btn--active' : ''}`}
                onClick={() => { setFitMode(false); setZoom(1) }}
              >
                1:1
              </button>
            </>
          )}
          {isSvg && content && (
            <button
              type="button"
              className={`dsh-fleet-ghost-btn ${svgSource ? 'dsh-fleet-ghost-btn--active' : ''}`}
              onClick={() => setSvgSource((v) => !v)}
            >
              {svgSource ? 'SVG 渲染' : 'SVG 源码'}
            </button>
          )}
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
          {!svgSource && rawUrl && hasDshPrimitive('ImageLightbox') && (
            <button type="button" className="dsh-fleet-ghost-btn" onClick={() => setLightboxOpen(true)}>
              灯箱
            </button>
          )}
          {!svgSource && (
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              onClick={() => setBackdrop((b) => (b === 'checker' ? 'dark' : b === 'dark' ? 'light' : 'checker'))}
              title="切换画布背景（棋盘格 / 深色 / 浅色）"
            >
              背景: {backdrop === 'checker' ? '透明格' : backdrop === 'dark' ? '深色' : '浅色'}
            </button>
          )}
        </div>
      </div>

      {svgSource && content ? (
        <div className="dsh-fleet-json-scroll">
          <DshCodeBlock code={content} lang="xml" lineNumbers fallback={<pre className="dsh-fleet-code-block">{content}</pre>} />
        </div>
      ) : (
        <div
          className={`dsh-fleet-img-canvas dsh-fleet-img-canvas--${backdrop}`}
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault()
              adjustZoom(e.deltaY < 0 ? 0.15 : -0.15)
            }
          }}
        >
          {imgError || !rawUrl ? (
            <div className="dsh-fleet-preview-empty">无法加载图像资产</div>
          ) : (
            <DshDraggableImage
              src={rawUrl}
              name={meta?.name || 'image preview'}
              alt={meta?.name || 'image preview'}
              onClick={() => { if (hasDshPrimitive('ImageLightbox')) setLightboxOpen(true) }}
              onLoad={(e) => {
                setNaturalSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
              }}
              onError={() => setImgError(true)}
              style={fitMode
                ? { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }
                : { width: naturalSize ? `${Math.round(naturalSize.w * zoom)}px` : `${Math.round(zoom * 100)}%`, maxWidth: 'none' }}
              fallback={(
                <img
                  src={rawUrl}
                  alt={meta?.name || 'image preview'}
                  onLoad={(e) => {
                    setNaturalSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
                  }}
                  onError={() => setImgError(true)}
                  style={fitMode
                    ? { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }
                    : { width: naturalSize ? `${Math.round(naturalSize.w * zoom)}px` : `${Math.round(zoom * 100)}%`, maxWidth: 'none' }}
                />
              )}
            />
          )}
        </div>
      )}

      {lightboxOpen && rawUrl && (
        <DshImageLightbox
          src={rawUrl}
          alt={meta?.name || 'image preview'}
          onClose={() => setLightboxOpen(false)}
          fallback={null}
        />
      )}

      <div className="dsh-fleet-preview-metabar dsh-fleet-num">
        <span>{meta?.mime || 'image'}</span>
        {naturalSize && <span>{naturalSize.w} × {naturalSize.h} px</span>}
        <span>{formatBytesCompact(meta?.size)}</span>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------- 4. HtmlSandboxPreview */

export function HtmlSandboxPreview({ content = '' }) {
  const [viewport, setViewport] = useState('auto') // 'auto' | '1280' | '768' | '390'
  const [viewTab, setViewTab] = useState('preview') // 'preview' | 'split' | 'source'
  const [reloadKey, setReloadKey] = useState(0)

  return (
    <div className="dsh-fleet-html-viewer">
      <div className="dsh-fleet-preview-subbar">
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
          {[
            { id: 'preview', label: '预览' },
            { id: 'split', label: '分屏' },
            { id: 'source', label: '源码' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`dsh-fleet-ghost-btn ${viewTab === tab.id ? 'dsh-fleet-ghost-btn--active' : ''}`}
              onClick={() => setViewTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginLeft: 'auto' }}>
          {viewTab !== 'source' && [
            { id: 'auto', label: '自适应' },
            { id: '1280', label: '桌面' },
            { id: '768', label: '平板' },
            { id: '390', label: '移动' },
          ].map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`dsh-fleet-ghost-btn ${viewport === preset.id ? 'dsh-fleet-ghost-btn--active' : ''}`}
              onClick={() => setViewport(preset.id)}
            >
              {preset.label}
            </button>
          ))}
          {viewTab !== 'source' && (
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              onClick={() => setReloadKey((n) => n + 1)}
              title="重新渲染沙盒"
            >
              <IconRefresh size={11} />
            </button>
          )}
        </div>
      </div>

      <div
        className="dsh-fleet-html-frame-wrap"
        style={viewTab === 'split' ? { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 8 } : undefined}
      >
        {viewTab !== 'source' && (
          <iframe
            key={reloadKey}
            title="HTML 沙盒预览"
            sandbox="allow-scripts"
            srcDoc={content}
            className="dsh-fleet-html-iframe"
            style={viewport === 'auto' || viewTab === 'split' ? { width: '100%' } : { width: `${viewport}px`, maxWidth: '100%' }}
          />
        )}
        {viewTab !== 'preview' && (
          <div className="dsh-fleet-json-scroll" style={{ minHeight: 0, height: '100%' }}>
            <DshCodeBlock code={content} lang="html" lineNumbers fallback={<pre className="dsh-fleet-code-block">{content}</pre>} />
          </div>
        )}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------- 5. StructuredDataPreview (JSON / CSV) */

function JsonTreeNode({ name, value, depth = 0 }) {
  const [open, setOpen] = useState(depth < 2)
  const isObj = value !== null && typeof value === 'object'
  const isArr = Array.isArray(value)

  if (!isObj) {
    const kind = typeof value === 'string'
      ? 'string'
      : typeof value === 'number'
        ? 'number'
        : 'keyword'
    return (
      <div className="dsh-fleet-json-leaf" style={{ paddingLeft: depth * 14 }}>
        {name !== null && <span style={SYNTAX_STYLE.attr}>"{name}": </span>}
        <span style={SYNTAX_STYLE[kind]}>
          {typeof value === 'string' ? JSON.stringify(value) : String(value)}
        </span>
      </div>
    )
  }

  const entries = isArr ? value.map((v, i) => [String(i), v]) : Object.entries(value)
  return (
    <div className="dsh-fleet-json-branch">
      <button
        type="button"
        className="dsh-fleet-json-toggle"
        style={{ paddingLeft: depth * 14 }}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <IconChevronDown size={10} /> : <IconChevronRight size={10} />}
        {name !== null && <span style={SYNTAX_STYLE.attr}>"{name}": </span>}
        <span style={{ color: 'var(--fleet-text-3)' }}>
          {isArr ? `Array(${entries.length})` : `{${entries.length} keys}`}
        </span>
      </button>
      {open && entries.slice(0, 200).map(([k, v]) => (
        <JsonTreeNode key={k} name={isArr ? null : k} value={v} depth={depth + 1} />
      ))}
    </div>
  )
}

function parseCsvRows(text, delimiter = ',') {
  const rows = []
  let row = []
  let cell = ''
  let inQuotes = false
  const s = String(text ?? '')
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]
    if (inQuotes) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (ch === '"') {
        inQuotes = false
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1
      row.push(cell)
      if (row.some((c) => c !== '')) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  row.push(cell)
  if (row.some((c) => c !== '')) rows.push(row)
  return rows
}

export function StructuredDataPreview({ meta, content = '', sheets = null }) {
  const [filter, setFilter] = useState('')
  const [sheetIndex, setSheetIndex] = useState(0)
  const [sortColumn, setSortColumn] = useState(null)
  if (meta?.kind === 'spreadsheet' || Array.isArray(sheets)) {
    const list = Array.isArray(sheets) ? sheets : []
    const sheet = list[sheetIndex] || { name: 'Sheet1', rows: [] }
    const rows = Array.isArray(sheet.rows) ? sheet.rows : []
    const needle = filter.trim().toLowerCase()
    const shown = rows.filter((row) => !needle || row.some((cell) => String(cell).toLowerCase().includes(needle)))
    const visible = sortColumn === null ? shown : [...shown].sort((a, b) => String(a[sortColumn] ?? '').localeCompare(String(b[sortColumn] ?? ''), undefined, { numeric: true }))
    const columns = Math.max(sheet.totalCols || 0, ...rows.map((row) => row.length), 0)
    return <div className="dsh-fleet-structured-viewer dsh-fleet-spreadsheet"><div className="dsh-fleet-sheet-tabs">{list.map((item, index) => <button type="button" key={item.name + index} className={index === sheetIndex ? 'dsh-fleet-sheet-tab dsh-fleet-sheet-tab--active' : 'dsh-fleet-sheet-tab'} onClick={() => setSheetIndex(index)}>{item.name}</button>)}</div><div className="dsh-fleet-preview-subbar"><input type="search" className="dsh-fleet-preview-find" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="过滤表格行…" /><span className="dsh-fleet-num">{visible.length} / {sheet.totalRows || rows.length} 行 · {columns} 列</span></div><div className="dsh-fleet-csv-scroll"><table className="dsh-fleet-md-table"><thead><tr>{Array.from({ length: columns }, (_, index) => <th key={index}><button type="button" className="dsh-fleet-sheet-sort" onClick={() => setSortColumn(index)}>列 {index + 1}</button></th>)}</tr></thead><tbody>{visible.slice(0, 500).map((row, rowIndex) => <tr key={rowIndex}>{Array.from({ length: columns }, (_, column) => <td key={column}>{String(row[column] ?? '')}</td>)}</tr>)}</tbody></table></div></div>
  }
  const isCsv = meta?.kind === 'csv' || meta?.ext === 'csv' || meta?.ext === 'tsv'

  const parsedJson = useMemo(() => {
    if (isCsv) return null
    try {
      return { ok: true, data: JSON.parse(content) }
    } catch {
      return { ok: false, data: null }
    }
  }, [content, isCsv])

  const csvData = useMemo(() => {
    if (!isCsv) return null
    const delim = meta?.ext === 'tsv' ? '\t' : ','
    const rows = parseCsvRows(content, delim)
    if (rows.length === 0) return { header: [], body: [] }
    return { header: rows[0], body: rows.slice(1) }
  }, [content, isCsv, meta?.ext])

  if (isCsv && csvData) {
    const q = filter.trim().toLowerCase()
    const visibleRows = q
      ? csvData.body.filter((r) => r.some((c) => c.toLowerCase().includes(q)))
      : csvData.body
    return (
      <div className="dsh-fleet-structured-viewer">
        <div className="dsh-fleet-preview-subbar">
          <input
            type="search"
            className="dsh-fleet-preview-find"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="过滤表格行…"
          />
          <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)', marginLeft: 'auto' }}>
            {visibleRows.length} / {csvData.body.length} 行
          </span>
        </div>
        <div className="dsh-fleet-csv-scroll">
          <table className="dsh-fleet-md-table">
            <thead>
              <tr>
                {csvData.header.map((h, i) => <th key={i}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {visibleRows.slice(0, 500).map((r, ri) => (
                <tr key={ri}>
                  {csvData.header.map((_, ci) => <td key={ci}>{r[ci] ?? ''}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    )
  }

  if (parsedJson?.ok) {
    if (hasDshPrimitive('JsonTree')) return <div className="dsh-fleet-structured-viewer"><DshJsonTree data={parsedJson.data} fallback={<JsonTreeNode name={null} value={parsedJson.data} depth={0} />} /></div>
    return (
      <div className="dsh-fleet-structured-viewer">
        <div className="dsh-fleet-json-scroll">
          <JsonTreeNode name={null} value={parsedJson.data} depth={0} />
        </div>
      </div>
    )
  }

  return <CodePreview meta={meta} content={content} />
}

/* ------------------------------------------------------------------- 6. MediaDocPreview (PDF / Audio / Video) */

export function MediaDocPreview({ meta, rawUrl = '', downloadUrl = '' }) {
  const kind = meta?.kind
  const [rate, setRate] = useState(1)
  const mediaRef = useRef(null)
  useEffect(() => {
    if (mediaRef.current) mediaRef.current.playbackRate = rate
  }, [rate, rawUrl])
  if (!rawUrl) {
    return <div className="dsh-fleet-preview-empty">当前模式无法加载媒体流</div>
  }
  if (kind === 'pdf') {
    return (
      <div className="dsh-fleet-media-viewer">
        <iframe title={meta?.name || 'PDF 预览'} src={rawUrl} className="dsh-fleet-pdf-iframe" />
      </div>
    )
  }
  if (kind === 'audio') {
    return (
      <div className="dsh-fleet-media-viewer dsh-fleet-media-viewer--centered">
        <audio ref={mediaRef} controls src={rawUrl} onRateChange={(e) => setRate(e.currentTarget.playbackRate)} style={{ width: '100%', maxWidth: 420 }} />
        <div className="dsh-fleet-media-rates">{[1, 1.25, 1.5, 2].map((value) => <button type="button" key={value} className={rate === value ? 'dsh-fleet-ghost-btn dsh-fleet-ghost-btn--active' : 'dsh-fleet-ghost-btn'} onClick={() => setRate(value)}>{value}x</button>)}</div>
        <div className="dsh-fleet-preview-metabar dsh-fleet-num">
          <span>{meta?.name}</span>
          <span>{formatBytesCompact(meta?.size)}</span>
        </div>
      </div>
    )
  }
  if (kind === 'video') {
    return (
      <div className="dsh-fleet-media-viewer dsh-fleet-media-viewer--centered">
        <video ref={mediaRef} controls src={rawUrl} style={{ maxWidth: '100%', maxHeight: '100%', borderRadius: 8 }} onRateChange={(e) => setRate(e.currentTarget.playbackRate)} />
        <div className="dsh-fleet-media-rates">{[1, 1.25, 1.5, 2].map((value) => <button type="button" key={value} className={rate === value ? 'dsh-fleet-ghost-btn dsh-fleet-ghost-btn--active' : 'dsh-fleet-ghost-btn'} onClick={() => setRate(value)}>{value}x</button>)}</div>
        <div className="dsh-fleet-preview-metabar dsh-fleet-num">
          <span>{meta?.name}</span>
          <span>{formatBytesCompact(meta?.size)}</span>
          {downloadUrl && (
            <a href={downloadUrl} download={meta?.name} className="dsh-fleet-ghost-btn">
              <IconExternal size={11} />
              <span>下载</span>
            </a>
          )}
        </div>
      </div>
    )
  }
  return <BinaryFallbackPreview meta={meta} downloadUrl={downloadUrl} />
}

/* ------------------------------------------------------------------- 7. DirectoryPreview */

export function DirectoryPreview({ entries = [], onOpenFile = null }) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return <div className="dsh-fleet-preview-empty">该目录为空</div>
  }
  return (
    <div className="dsh-fleet-dir-viewer">
      {entries.map((ent) => (
        <button
          key={ent.path || ent.relPath}
          type="button"
          className="dsh-fleet-dir-row"
          onClick={() => onOpenFile?.({ target: ent.path || ent.relPath, source: 'file-tree' })}
        >
          <span className="dsh-fleet-dir-row-lead">
            {ent.isDir ? <IconFolder size={13} /> : <FileTypeIcon path={ent.name} size={13} />}
            <span className="dsh-fleet-dir-row-name">{ent.name}{ent.isDir ? '/' : ''}</span>
          </span>
          <span className="dsh-fleet-dir-row-meta dsh-fleet-num">
            {ent.gitStatus && <span className="dsh-fleet-pill">{ent.gitStatus}</span>}
            {!ent.isDir && <span>{formatBytesCompact(ent.size)}</span>}
          </span>
        </button>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------- 8. BinaryFallbackPreview */

export function BinaryFallbackPreview({ meta, hexPreview = '', downloadUrl = '' }) {
  return (
    <div className="dsh-fleet-binary-viewer">
      <div className="dsh-fleet-binary-card">
        <FileTypeIcon path={meta?.name || 'bin'} size={20} />
        <div style={{ minWidth: 0, flex: '1 1 auto' }}>
          <div style={{ fontWeight: 590, fontSize: 13 }}>{meta?.name || '二进制文件'}</div>
          <div className="dsh-fleet-num" style={{ fontSize: 11.5, color: 'var(--fleet-text-2)' }}>
            {meta?.mime || 'application/octet-stream'} · {formatBytesCompact(meta?.size)}
          </div>
        </div>
        {downloadUrl && (
          <a href={downloadUrl} download={meta?.name} className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm">
            下载文件
          </a>
        )}
      </div>
      {hexPreview && (
        <div className="dsh-fleet-binary-hex">
          <div className="dsh-fleet-section-title" style={{ marginBottom: 6 }}>文件头 Hex 预览（前 256 字节）</div>
          <pre>{hexPreview}</pre>
        </div>
      )}
    </div>
  )
}
