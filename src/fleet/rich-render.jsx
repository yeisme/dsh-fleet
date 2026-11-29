/**
 * Product-grade rich renderers for Agent transcripts (V8):
 * - `RichMarkdown({ text, onOpenFile })`:
 *   - Recursive inline Markdown AST (`**bold `code` bold**`, `*italic*`, `~~strike~~`, safe http/https links,
 *     clickable macOS `file://` file chips with `<FileTypeIcon />` + `:L10-20`, Unicode progress pills).
 *   - True multi-level recursive nested lists (`ul`/`ol`/tasklists + continuation lines + nested code blocks).
 *   - Native interactive Mermaid diagrams (`flowchart`/`graph`/`sequenceDiagram`/`stateDiagram`/`erDiagram`
 *     via crisp macOS SVG + `xychart-beta`/`pie` via ECharts).
 *   - GFM table superpowers: macOS rounded glass container, numeric tabular alignment, subtle inline % bars,
 *     and 1-click `表格 | 柱状图 | 折线图` switching to `<EChartsInlineTableChart />`.
 * - `RichToolCard({ frame, defaultOpen, onOpenFile })`:
 *   - Humanized tool call verbs (`humanizeToolVerb`) + macOS `<IconTile>` colored badges +
 *     `<FileTypeIcon>` clickable file chips + smart read-only coalescing & Swarm framing.
 * - Re-exports `CompactionCard`, `SwarmMissionCard`, and `parseCompactionSystemText`.
 */
import { useMemo, useState } from 'react'
import { EChartsInlineTableChart } from './echarts-suite.jsx'
import {
  FileTypeIcon,
  IconActivity,
  IconBarChart,
  IconCheck,
  IconChevronRight,
  IconCodeFile,
  IconContext,
  IconCopy,
  IconExternal,
  IconFile,
  IconInfoCircle,
  IconTable,
  IconTerminal,
  IconTile,
  IconWarningTriangle,
  IconWorkflow,
  IconWorktree,
} from './icons.jsx'
import { MermaidBlock } from './mermaid-renderer.jsx'
import {
  analyzeToolFrame,
  humanizeToolVerb,
  parseInlineTokens,
  parseRichMarkdownAst,
  tokenizeCodeLine,
} from './screen-digest.js'
import { extractFileReferences, parseFileRefString } from './file-link-helpers.js'
import { CompactionCard, SwarmMissionCard, parseCompactionSystemText } from './swarm-card.jsx'
import { fold } from '../features/workbench/trace/fold-trace.js'
import { ExplorationCapsule } from '../features/workbench/trace/exploration-capsule.jsx'
import { DshMarkdown, DshCodeBlock, hasDshPrimitive } from '../ui/dsh-bridge.jsx'

export { CompactionCard, SwarmMissionCard, parseCompactionSystemText }

const MAX_HIGHLIGHT_LINES = 300

const ALERT_META = {
  note: { title: 'Note', Icon: IconInfoCircle },
  tip: { title: 'Tip', Icon: IconCheck },
  important: { title: 'Important', Icon: IconActivity },
  warning: { title: 'Warning', Icon: IconWarningTriangle },
  caution: { title: 'Caution', Icon: IconWarningTriangle },
}

const SYNTAX_TOKEN_STYLE = {
  keyword: { color: 'var(--fleet-syn-keyword)' },
  string: { color: 'var(--fleet-syn-string)' },
  comment: { color: 'var(--fleet-syn-comment)', fontStyle: 'italic' },
  number: { color: 'var(--fleet-syn-number)' },
  type: { color: 'var(--fleet-syn-type)' },
  attr: { color: 'var(--fleet-syn-attr)' },
  heading: { color: 'var(--fleet-syn-heading)', fontWeight: 600 },
}

const TOOL_KIND_ICON = {
  bash: IconTerminal,
  read: IconCodeFile,
  edit: IconFile,
  write: IconFile,
  delete: IconWarningTriangle,
  search: IconContext,
  web: IconExternal,
  swarm: IconWorkflow,
  mcp: IconWorktree,
  other: IconActivity,
}

const TOOL_TONE_COLOR = {
  blue: 'var(--fleet-accent, #0a84ff)',
  indigo: 'var(--dsw-alias-chart-system, #5e5ce6)',
  teal: 'var(--dsw-alias-chart-messages, #30b0c7)',
  emerald: 'var(--fleet-c-success, #30d158)',
  amber: 'var(--fleet-c-blocked, #ff9f0a)',
  coral: 'var(--fleet-c-error, #ff453a)',
  violet: 'var(--dsw-alias-chart-tools, #af52de)',
  slate: 'var(--fleet-text-2)',
}

/**
 * Sanitize a Markdown link URL. Only `http:` and `https:` URLs are permitted.
 * Returns null for `javascript:`, `data:`, `vbscript:`, relative schemes, or malformed URLs.
 *
 * @param {string} raw
 * @returns {string | null}
 */
export function sanitizeUrl(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href
    }
    return null
  } catch {
    return null
  }
}

/**
 * Parse Markdown text into structured V8 block AST nodes (compatible wrapper over `parseRichMarkdownAst`).
 *
 * @param {string} text
 */
export function parseMarkdownBlocks(text) {
  return parseRichMarkdownAst(text)
}

function fileBasename(p) {
  const s = String(p || '').replace(/\/+$/, '')
  const idx = s.lastIndexOf('/')
  return idx >= 0 ? s.slice(idx + 1) : s
}

function parseLinesSpec(lines) {
  if (!lines) return { line: null, endLine: null }
  const m = String(lines).match(/L?(\d+)(?:-L?(\d+))?/i)
  if (!m) return { line: null, endLine: null }
  return {
    line: Number.parseInt(m[1], 10),
    endLine: m[2] ? Number.parseInt(m[2], 10) : null,
  }
}

function InlineFileChip({ label, path, relPath, lines, onOpenFile }) {
  const [copiedPath, setCopiedPath] = useState(false)
  const targetPath = relPath || path
  const displayName = label || fileBasename(targetPath)
  const { line, endLine } = parseLinesSpec(lines)

  async function handleClick(e) {
    e.stopPropagation()
    if (typeof onOpenFile === 'function' && targetPath) {
      onOpenFile({
        target: targetPath,
        line,
        endLine,
        source: 'chat-link',
      })
      return
    }
    if (targetPath) {
      try {
        await globalThis.navigator?.clipboard?.writeText(lines ? `${targetPath}:${lines}` : targetPath)
        setCopiedPath(true)
        setTimeout(() => setCopiedPath(false), 1400)
      } catch {
        // Clipboard unavailable
      }
    }
  }

  return (
    <button
      type="button"
      className="dsh-fleet-md-file-chip"
      onClick={(e) => void handleClick(e)}
      title={typeof onOpenFile === 'function'
        ? `点击预览 ${targetPath}${lines ? ` (${lines})` : ''}`
        : `点击复制路径 ${targetPath}${lines ? `:${lines}` : ''}`}
    >
      <FileTypeIcon path={targetPath || displayName} size={13} />
      <span className="dsh-fleet-md-file-chip-name">{displayName}</span>
      {lines && (
        <span className="dsh-fleet-md-file-chip-lines dsh-fleet-num">:{lines}</span>
      )}
      {copiedPath && <IconCheck size={10} />}
    </button>
  )
}

function renderProseTextSegment(text, onOpenFile, resolveRawUrl, keyPrefix) {
  const raw = String(text ?? '')
  if (!raw || typeof onOpenFile !== 'function') return raw

  // Handle inline Markdown images `![alt](src)` if present in text tokens
  const imgRe = /!\[([^\]]*)\]\(([^)\s]+)\)/g
  const parts = []
  let lastImg = 0
  let im
  let segIdx = 0

  const pushPlain = (chunk) => {
    if (!chunk) return
    const refs = extractFileReferences(chunk, { includeBare: false, includeDirs: false })
    if (refs.length === 0) {
      parts.push(chunk)
      return
    }
    let last = 0
    for (const ref of refs) {
      if (ref.start > last) parts.push(chunk.slice(last, ref.start))
      parts.push(
        <button
          key={`${keyPrefix}-p-${segIdx++}`}
          type="button"
          className="dsh-fleet-md-file-link"
          onClick={(e) => {
            e.stopPropagation()
            onOpenFile({
              target: ref.path,
              line: ref.line,
              endLine: ref.endLine,
              col: ref.col,
              source: 'chat-prose',
            })
          }}
          title={`点击预览 ${ref.raw}`}
        >
          {ref.raw}
        </button>,
      )
      last = ref.end
    }
    if (last < chunk.length) parts.push(chunk.slice(last))
  }

  while ((im = imgRe.exec(raw)) !== null) {
    if (im.index > lastImg) pushPlain(raw.slice(lastImg, im.index))
    const alt = im[1].trim()
    const rawSrc = im[2].trim()
    const safeHttp = sanitizeUrl(rawSrc)
    const parsedImg = !safeHttp ? parseFileRefString(rawSrc) : null
    const imgUrl = safeHttp || (parsedImg && typeof resolveRawUrl === 'function' ? resolveRawUrl(parsedImg.path) : '')
    const label = alt || fileBasename(parsedImg?.path || rawSrc)
    parts.push(
      <button
        key={`${keyPrefix}-img-${segIdx++}`}
        type="button"
        className="dsh-fleet-md-asset-card"
        onClick={(e) => {
          e.stopPropagation()
          if (parsedImg) onOpenFile({ target: parsedImg.path, source: 'chat-image' })
          else if (safeHttp) {
            try { globalThis.window?.open?.(safeHttp, '_blank', 'noopener,noreferrer') } catch { /* ignore */ }
          }
        }}
        title={`点击放大预览 ${label}`}
      >
        {imgUrl ? (
          <img src={imgUrl} alt={label} className="dsh-fleet-md-asset-thumb" loading="lazy" />
        ) : null}
        <span className="dsh-fleet-md-asset-caption">
          <FileTypeIcon path={parsedImg?.path || rawSrc} size={12} />
          <span>{label}</span>
        </span>
      </button>,
    )
    lastImg = imgRe.lastIndex
  }
  if (lastImg < raw.length) pushPlain(raw.slice(lastImg))
  return parts.length === 1 && typeof parts[0] === 'string' ? parts[0] : parts
}

function renderInlineTokenList(tokens, onOpenFile, keyPrefix = 't', resolveRawUrl = null) {
  if (!Array.isArray(tokens) || tokens.length === 0) return null
  return tokens.map((tok, idx) => {
    const key = `${keyPrefix}-${idx}`
    switch (tok.type) {
      case 'text':
        return renderProseTextSegment(tok.text, onOpenFile, resolveRawUrl, key)

      case 'code': {
        const parsed = typeof onOpenFile === 'function' ? parseFileRefString(tok.text) : null
        if (parsed) {
          return (
            <button
              key={key}
              type="button"
              className="dsh-fleet-md-file-link dsh-fleet-md-file-chip"
              onClick={(e) => {
                e.stopPropagation()
                onOpenFile({
                  target: parsed.path,
                  line: parsed.line,
                  endLine: parsed.endLine,
                  col: parsed.col,
                  source: 'chat-code',
                })
              }}
              title={`点击预览 ${tok.text}`}
            >
              <FileTypeIcon path={parsed.path} size={12} />
              <code>{tok.text}</code>
            </button>
          )
        }
        return <code key={key}>{tok.text}</code>
      }

      case 'strong':
        return <strong key={key}>{renderInlineTokenList(tok.children, onOpenFile, `${key}-b`, resolveRawUrl)}</strong>

      case 'em':
        return <em key={key}>{renderInlineTokenList(tok.children, onOpenFile, `${key}-i`, resolveRawUrl)}</em>

      case 'del':
        return <del key={key}>{renderInlineTokenList(tok.children, onOpenFile, `${key}-d`, resolveRawUrl)}</del>

      case 'file-link':
        return (
          <InlineFileChip
            key={key}
            label={tok.label}
            path={tok.path}
            relPath={tok.relPath}
            lines={tok.lines}
            onOpenFile={onOpenFile}
          />
        )

      case 'link': {
        const safeHref = sanitizeUrl(tok.href)
        if (!safeHref) {
          const parsedLink = typeof onOpenFile === 'function' ? parseFileRefString(tok.href) : null
          if (parsedLink) {
            return (
              <InlineFileChip
                key={key}
                label={tok.label}
                path={parsedLink.path}
                relPath={parsedLink.path}
                lines={parsedLink.line ? (parsedLink.endLine ? `L${parsedLink.line}-L${parsedLink.endLine}` : `L${parsedLink.line}`) : null}
                onOpenFile={onOpenFile}
              />
            )
          }
          return <span key={key}>{tok.label}</span>
        }
        return (
          <a
            key={key}
            href={safeHref}
            target="_blank"
            rel="noreferrer noopener"
            className="dsh-fleet-md-ext-link"
          >
            {tok.children && tok.children.length > 0
              ? renderInlineTokenList(tok.children, onOpenFile, `${key}-a`, resolveRawUrl)
              : tok.label}
            <IconExternal size={10} className="dsh-fleet-md-ext-icon" />
          </a>
        )
      }

      case 'bar': {
        const pct = Math.max(0, Math.min(100, Number(tok.percent) || 0))
        return (
          <span
            key={key}
            className="dsh-fleet-md-progress-pill"
            title={tok.raw || `${pct}%`}
            role="meter"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <span className="dsh-fleet-md-progress-track">
              <span className="dsh-fleet-md-progress-fill" style={{ width: `${pct}%` }} />
            </span>
            <span className="dsh-fleet-md-progress-pct dsh-fleet-num">{Math.round(pct)}%</span>
          </span>
        )
      }

      default:
        return tok.text || null
    }
  })
}

function renderInline(text, onOpenFile = null, resolveRawUrl = null) {
  const tokens = parseInlineTokens(text)
  return renderInlineTokenList(tokens, onOpenFile, 't', resolveRawUrl)
}

/* ------------------------------------------------------------------- CodeBlock */

function CodeBlock({ lang, content, onOpenFile = null }) {
  const [copied, setCopied] = useState(false)
  const lowerLang = (lang || '').toLowerCase()
  const isDiff = lowerLang === 'diff' || lowerLang === 'patch'
  const isStackLike = !lowerLang || lowerLang === 'text' || lowerLang === 'txt' || lowerLang === 'log' || lowerLang === 'bash' || lowerLang === 'sh' || lowerLang === 'shell' || lowerLang === 'console'

  const highlightedLines = useMemo(() => {
    if (isDiff || !lowerLang) return null
    const lines = String(content ?? '').split('\n')
    if (lines.length === 0) return null
    return lines.map((line, idx) => {
      if (idx >= MAX_HIGHLIGHT_LINES) return [{ text: line, kind: 'plain' }]
      return tokenizeCodeLine(line, lowerLang)
    })
  }, [content, lowerLang, isDiff])

  async function handleCopy() {
    try {
      await globalThis.navigator?.clipboard?.writeText(content)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      // Clipboard unavailable in restricted context
    }
  }

  return (
    <div className="dsh-fleet-codeblock">
      <div className="dsh-fleet-codeblock-head">
        <span className="dsh-fleet-codeblock-lang">
          <IconCodeFile size={12} />
          <span>{lang || 'text'}</span>
        </span>
        <button
          type="button"
          className="dsh-fleet-ghost-btn"
          onClick={() => void handleCopy()}
        >
          {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>

      <pre className={isDiff ? 'dsh-fleet-codeblock-pre dsh-fleet-codeblock-pre--diff' : 'dsh-fleet-codeblock-pre'}>
        {isDiff ? (
          <code>
            {content.split('\n').map((line, idx) => {
              const isHunk = line.startsWith('@@')
              const isAdd = line.startsWith('+') && !line.startsWith('+++')
              const isDel = line.startsWith('-') && !line.startsWith('---')
              const bg = isHunk
                ? 'color-mix(in srgb, var(--fleet-accent) 8%, transparent)'
                : isAdd
                  ? 'color-mix(in srgb, var(--fleet-c-success) 13%, transparent)'
                  : isDel
                    ? 'color-mix(in srgb, var(--fleet-c-error) 13%, transparent)'
                    : 'transparent'
              const color = isAdd
                ? 'var(--fleet-c-success)'
                : isDel
                  ? 'var(--fleet-c-error)'
                  : isHunk
                    ? 'var(--fleet-accent)'
                    : 'var(--fleet-text)'
              return (
                <div
                  key={idx}
                  style={{
                    padding: '0 10px',
                    background: bg,
                    color,
                    minWidth: 'max-content',
                  }}
                >
                  {line || '\u00a0'}
                </div>
              )
            })}
          </code>
        ) : highlightedLines ? (
          <code>
            {highlightedLines.map((tokens, lineIdx) => (
              <span key={lineIdx} className="dsh-fleet-codeblock-line">
                {tokens.map((tok, tokIdx) => (
                  tok.kind === 'plain' ? (
                    <span key={tokIdx}>{tok.text}</span>
                  ) : (
                    <span
                      key={tokIdx}
                      className={`dsh-fleet-syn-${tok.kind}`}
                      style={SYNTAX_TOKEN_STYLE[tok.kind]}
                    >
                      {tok.text}
                    </span>
                  )
                ))}
                {lineIdx < highlightedLines.length - 1 ? '\n' : ''}
              </span>
            ))}
          </code>
        ) : (
          <code>
            {content.split('\n').map((line, lineIdx, arr) => {
              const refs = typeof onOpenFile === 'function' && isStackLike
                ? extractFileReferences(line, { includeBare: false, includeDirs: false })
                : []
              if (refs.length === 0) {
                return (
                  <span key={lineIdx} className="dsh-fleet-codeblock-line">
                    {line}
                    {lineIdx < arr.length - 1 ? '\n' : ''}
                  </span>
                )
              }
              const parts = []
              let last = 0
              for (let i = 0; i < refs.length; i += 1) {
                const r = refs[i]
                if (r.start > last) parts.push(line.slice(last, r.start))
                parts.push(
                  <button
                    key={`cb-${lineIdx}-${i}`}
                    type="button"
                    className="dsh-fleet-md-file-link"
                    onClick={() => onOpenFile({ target: r.path, line: r.line, endLine: r.endLine, col: r.col, source: 'chat-codeblock' })}
                    title={`点击预览 ${r.raw}`}
                  >
                    {r.raw}
                  </button>,
                )
                last = r.end
              }
              if (last < line.length) parts.push(line.slice(last))
              return (
                <span key={lineIdx} className="dsh-fleet-codeblock-line">
                  {parts}
                  {lineIdx < arr.length - 1 ? '\n' : ''}
                </span>
              )
            })}
          </code>
        )}
      </pre>
    </div>
  )
}

/* ------------------------------------------------------------------- GFM Table with 1-Click ECharts Toggle */

function extractPercentCellValue(raw) {
  const clean = String(raw ?? '').replace(/[*`~]/g, '').trim()
  const m = clean.match(/^(\d+(?:\.\d+)?)%$/)
  if (!m) return null
  const num = Number(m[1])
  if (!Number.isFinite(num)) return null
  return Math.max(0, Math.min(100, num))
}

function RichTableBlock({ block, onOpenFile }) {
  const [viewMode, setViewMode] = useState('table') // 'table' | 'bar' | 'line'
  const isChartable = Boolean(block.chartable)

  const numericColSet = useMemo(() => {
    const set = new Set()
    for (const vc of block.chartMeta?.valueCols || []) {
      set.add(vc.index)
    }
    return set
  }, [block.chartMeta])

  const alignments = Array.isArray(block.alignments) ? block.alignments : []

  return (
    <div className="dsh-fleet-md-table-card">
      {isChartable && (
        <div className="dsh-fleet-md-table-bar">
          <span className="dsh-fleet-md-table-meta">
            <IconTable size={12} />
            <span>数据表 · {block.rows.length} 行</span>
          </span>
          <div className="dsh-fleet-md-table-seg" role="tablist" aria-label="表格可视化模式">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'table'}
              className={`dsh-fleet-md-table-seg-btn ${viewMode === 'table' ? 'dsh-fleet-md-table-seg-btn--active' : ''}`}
              onClick={() => setViewMode('table')}
            >
              <IconTable size={11} />
              <span>表格</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'bar'}
              className={`dsh-fleet-md-table-seg-btn ${viewMode === 'bar' ? 'dsh-fleet-md-table-seg-btn--active' : ''}`}
              onClick={() => setViewMode('bar')}
            >
              <IconBarChart size={11} />
              <span>柱状图</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'line'}
              className={`dsh-fleet-md-table-seg-btn ${viewMode === 'line' ? 'dsh-fleet-md-table-seg-btn--active' : ''}`}
              onClick={() => setViewMode('line')}
            >
              <IconActivity size={11} />
              <span>折线图</span>
            </button>
          </div>
        </div>
      )}

      {viewMode === 'table' || !isChartable ? (
        <div className="dsh-fleet-md-table-scroll">
          <table className="dsh-fleet-md-table">
            <thead>
              <tr>
                {block.header.map((h, hi) => {
                  const align = alignments[hi] || (numericColSet.has(hi) ? 'right' : 'left')
                  return (
                    <th key={hi} style={{ textAlign: align }}>
                      {renderInline(h, onOpenFile)}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((r, ri) => (
                <tr key={ri}>
                  {block.header.map((_, ci) => {
                    const cell = r[ci] ?? ''
                    const isNum = numericColSet.has(ci)
                    const align = alignments[ci] || (isNum ? 'right' : 'left')
                    const pctVal = extractPercentCellValue(cell)
                    return (
                      <td
                        key={ci}
                        className={isNum ? 'dsh-fleet-md-td-num dsh-fleet-num' : undefined}
                        style={{ textAlign: align }}
                      >
                        {pctVal !== null ? (
                          <span className="dsh-fleet-md-pct-cell">
                            <span
                              className="dsh-fleet-md-pct-bar"
                              style={{ width: `${pctVal}%` }}
                              aria-hidden="true"
                            />
                            <span className="dsh-fleet-md-pct-val dsh-fleet-num">
                              {renderInline(cell, onOpenFile)}
                            </span>
                          </span>
                        ) : (
                          renderInline(cell, onOpenFile)
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="dsh-fleet-md-table-chart">
          <EChartsInlineTableChart
            headers={block.header}
            rows={block.rows}
            chartType={viewMode}
            height={240}
          />
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------- Recursive Multi-Level Nested Lists */

function RenderListBlock({ block, onOpenFile, depth = 0 }) {
  const Tag = block.type === 'ol' ? 'ol' : 'ul'
  const listClass = [
    'dsh-fleet-md-list',
    depth > 0 ? 'dsh-fleet-md-list--nested' : '',
    `dsh-fleet-md-list--d${Math.min(depth, 3)}`,
    block.hasTasks ? 'dsh-fleet-md-tasklist' : '',
  ].filter(Boolean).join(' ')

  return (
    <Tag className={listClass} start={block.type === 'ol' && block.start && block.start !== 1 ? block.start : undefined}>
      {(block.items || []).map((rawItem, ii) => {
        // Support both V8 structured items `{ text, task, children }` and legacy string items
        const item = typeof rawItem === 'string'
          ? { text: rawItem, task: null, children: [] }
          : rawItem
        const task = item.task || null
        const children = Array.isArray(item.children) ? item.children : []

        return (
          <li key={ii} className={task ? 'dsh-fleet-md-task-item' : 'dsh-fleet-md-list-item'}>
            {task ? (
              <div className="dsh-fleet-md-task-row">
                <span
                  className={`dsh-fleet-md-checkbox ${task.checked ? 'dsh-fleet-md-checkbox--checked' : ''}`}
                  role="checkbox"
                  aria-checked={Boolean(task.checked)}
                >
                  {task.checked ? <IconCheck size={10} /> : null}
                </span>
                <span className={task.checked ? 'dsh-fleet-md-task-done' : 'dsh-fleet-md-task-label'}>
                  {renderInline(item.text, onOpenFile)}
                </span>
              </div>
            ) : (
              <span className="dsh-fleet-md-list-content">{renderInline(item.text, onOpenFile)}</span>
            )}

            {children.length > 0 && (
              <div className="dsh-fleet-md-list-children">
                {children.map((child, ci) => {
                  if (child.type === 'ul' || child.type === 'ol') {
                    return <RenderListBlock key={ci} block={child} onOpenFile={onOpenFile} depth={depth + 1} />
                  }
                  if (child.type === 'mermaid') {
                    return <MermaidBlock key={ci} code={child.content} />
                  }
                  if (child.type === 'code') {
                    return <CodeBlock key={ci} lang={child.lang} content={child.content} />
                  }
                  return <p key={ci}>{renderInline(child.content || '', onOpenFile)}</p>
                })}
              </div>
            )}
          </li>
        )
      })}
    </Tag>
  )
}

/* ------------------------------------------------------------------- Public RichMarkdown */

function RichMarkdownFallback({ text, onOpenFile = null, resolveRawUrl = null }) {
  const blocks = useMemo(() => parseRichMarkdownAst(text), [text])

  return (
    <div className="dsh-fleet-md">
      {blocks.map((b, idx) => {
        if (b.type === 'mermaid') {
          return <MermaidBlock key={idx} code={b.content} />
        }
        if (b.type === 'code') {
          return <CodeBlock key={idx} lang={b.lang} content={b.content} onOpenFile={onOpenFile} />
        }
        if (b.type === 'heading') {
          const Tag = b.level === 1 ? 'h1' : (b.level === 2 ? 'h2' : (b.level === 3 ? 'h3' : 'h4'))
          return <Tag key={idx}>{renderInline(b.content, onOpenFile, resolveRawUrl)}</Tag>
        }
        if (b.type === 'hr') {
          return <hr key={idx} className="dsh-fleet-md-hr" />
        }
        if (b.type === 'alert') {
          const meta = ALERT_META[b.alertKind] || ALERT_META.note
          const AlertIcon = meta.Icon
          const alertLines = String(b.content || '').split('\n').filter((l) => l.trim().length > 0)
          return (
            <aside
              key={idx}
              className={`dsh-fleet-md-alert dsh-fleet-md-alert--${b.alertKind}`}
              role="note"
              aria-label={b.title || meta.title}
            >
              <div className="dsh-fleet-md-alert-head">
                <AlertIcon size={13} />
                <span>{b.title || meta.title}</span>
              </div>
              {alertLines.length > 0 && (
                <div className="dsh-fleet-md-alert-body">
                  {alertLines.map((line, li) => (
                    <p key={li}>{renderInline(line, onOpenFile, resolveRawUrl)}</p>
                  ))}
                </div>
              )}
            </aside>
          )
        }
        if (b.type === 'quote') {
          const quoteLines = String(b.content || '').split('\n')
          return (
            <blockquote key={idx}>
              {quoteLines.map((line, li) => (
                <p key={li}>{renderInline(line, onOpenFile, resolveRawUrl)}</p>
              ))}
            </blockquote>
          )
        }
        if (b.type === 'table') {
          return <RichTableBlock key={idx} block={b} onOpenFile={onOpenFile} />
        }
        if (b.type === 'ul' || b.type === 'ol') {
          return <RenderListBlock key={idx} block={b} onOpenFile={onOpenFile} depth={0} />
        }
        return <p key={idx}>{renderInline(b.content, onOpenFile, resolveRawUrl)}</p>
      })}
    </div>
  )
}

export function RichMarkdown({ text, onOpenFile = null, resolveRawUrl = null }) {
  if (!hasDshPrimitive('MarkdownText')) return <RichMarkdownFallback text={text} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />
  return <DshMarkdown text={text} openFile={onOpenFile} fileImages={resolveRawUrl} fallback={<RichMarkdownFallback text={text} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />} renderCode={({ code, lang }) => <DshCodeBlock code={code} lang={lang} fallback={<pre>{code}</pre>} />} />
}

/* ------------------------------------------------------------------- RichToolCard (V8 Humanized macOS Badges) */

function classifyVerb(rawVerb) {
  const info = humanizeToolVerb(rawVerb)
  return {
    label: info.label,
    tone: info.tone,
    kind: info.kind,
    color: TOOL_TONE_COLOR[info.tone] || TOOL_TONE_COLOR.slate,
    Icon: TOOL_KIND_ICON[info.kind] || IconActivity,
  }
}

function formatDurationMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function parseDiffStatHint(text) {
  const m = String(text ?? '').match(/\(\+(\d+)\s*\/\s*-(\d+)\)|\+(\d+)\s*\/\s*-(\d+)/)
  if (!m) return null
  const added = Number.parseInt(m[1] ?? m[3], 10)
  const removed = Number.parseInt(m[2] ?? m[4], 10)
  if (!Number.isFinite(added) || !Number.isFinite(removed)) return null
  return { added, removed, raw: m[0] }
}

function formatSwarmRowObject(verb, objectText) {
  const raw = String(objectText || '').trim()
  if (!raw) return { tag: null, detail: '—' }
  const seqMatch = raw.match(/#(\d+)/)
  const mentionMatch = raw.match(/@([a-z0-9][a-z0-9_-]*)/i)
  const isDone = /\[done\]/i.test(raw)
  const tag = seqMatch
    ? `#${seqMatch[1]}`
    : isDone
      ? 'done'
      : mentionMatch
        ? `@${mentionMatch[1]}`
        : null
  return { tag, detail: raw }
}

function ToolRowObject({ row, verbInfo, isSwarmMode, onOpenFile }) {
  const rawObj = String(row?.object || '').trim()
  const refs = useMemo(() => {
    const found = extractFileReferences(rawObj, { includeBare: verbInfo.kind !== 'bash', includeDirs: false })
    const dedup = []
    const seen = new Set()
    for (const r of found) {
      if (!seen.has(r.path)) {
        seen.add(r.path)
        dedup.push(r)
      }
    }
    return dedup
  }, [rawObj, verbInfo.kind])
  const diffStat = useMemo(() => parseDiffStatHint(rawObj), [rawObj])

  if (!rawObj) {
    return <span className="dsh-fleet-work-obj">—</span>
  }

  if (isSwarmMode || verbInfo.kind === 'swarm') {
    const formatted = formatSwarmRowObject(row?.verb, rawObj)
    return (
      <span className="dsh-fleet-work-obj dsh-fleet-work-obj--swarm" title={rawObj}>
        {formatted.tag && (
          <span className="dsh-fleet-work-swarm-tag dsh-fleet-num">{formatted.tag}</span>
        )}
        <span className="dsh-fleet-work-obj-text">{formatted.detail}</span>
      </span>
    )
  }

  if (refs.length > 0) {
    const canClick = typeof onOpenFile === 'function'
    const primaryRef = refs[0]
    const extraCount = refs.length - 1
    const remainder = rawObj
      .replace(primaryRef.raw, '')
      .replace(diffStat?.raw || '', '')
      .replace(/^[\s:()·,-]+|[\s:()·,-]+$/g, '')
      .trim()

    return (
      <span className="dsh-fleet-work-obj dsh-fleet-work-obj--files" title={rawObj}>
        {refs.slice(0, 2).map((ref) => (
          <button
            key={ref.path}
            type="button"
            className="dsh-fleet-file-chip"
            disabled={!canClick}
            onClick={(e) => {
              e.stopPropagation()
              onOpenFile?.({
                target: ref.path,
                line: ref.line,
                endLine: ref.endLine,
                col: ref.col,
                source: verbInfo.kind === 'edit' || verbInfo.kind === 'write' ? 'tool-edit' : 'tool-read',
                hasDiffStat: Boolean(diffStat),
              })
            }}
            title={canClick ? `点击预览 ${ref.raw}` : ref.raw}
          >
            <FileTypeIcon path={ref.path} size={12} />
            <span className="dsh-fleet-file-chip-path">{ref.path}{ref.line ? `:${ref.line}` : ''}</span>
          </button>
        ))}
        {extraCount > 1 && (
          <span className="dsh-fleet-work-extra dsh-fleet-num">+{extraCount - 1}</span>
        )}
        {diffStat && (
          <button
            type="button"
            className="dsh-fleet-work-diffstat dsh-fleet-num dsh-fleet-work-diffstat--btn"
            disabled={!canClick}
            onClick={(e) => {
              e.stopPropagation()
              onOpenFile?.({
                target: primaryRef.path,
                source: 'diff-badge',
                preferMode: 'diff',
              })
            }}
            title={canClick ? `查看 ${primaryRef.path} 的变更 Diff` : undefined}
          >
            <span className="dsh-fleet-work-diffstat-add">+{diffStat.added}</span>
            <span className="dsh-fleet-work-diffstat-del">-{diffStat.removed}</span>
          </button>
        )}
        {remainder && refs.length === 1 && remainder.length <= 48 && (
          <span className="dsh-fleet-work-obj-note">{remainder}</span>
        )}
      </span>
    )
  }

  return (
    <span className="dsh-fleet-work-obj" title={rawObj}>
      {rawObj}
    </span>
  )
}

export function RichToolCard({ frame, defaultOpen = false, onOpenFile = null }) {
  const rows = Array.isArray(frame?.rows) ? frame.rows : []
  const foldedRows = useMemo(() => fold(rows.map((row, index) => ({ ...row, id: row.id || `${frame?.id || 'tool'}-${index}`, tool: row.tool || row.verb, object: row.object }))), [rows, frame?.id])
  const hasError = rows.some((r) => r?.outcome === 'error')
  const hasRunning = rows.some((r) => r?.outcome && r.outcome !== 'ok' && r.outcome !== 'error')

  const [open, setOpen] = useState(() => Boolean(defaultOpen || hasError || hasRunning))

  const analysis = useMemo(() => analyzeToolFrame(frame), [frame])
  const isSwarm = analysis.mode === 'swarm'
  const isExplored = analysis.mode === 'explored'

  const badges = useMemo(() => {
    const seen = new Set()
    const out = []
    for (const r of rows) {
      const info = classifyVerb(r?.verb)
      if (!seen.has(info.label)) {
        seen.add(info.label)
        out.push(info)
      }
    }
    return out
  }, [rows])

  const totalMs = useMemo(() => {
    if (Number.isFinite(frame?.ms)) return frame.ms
    if (Number.isFinite(frame?.durationMs)) return frame.durationMs
    let sum = 0
    let any = false
    for (const r of rows) {
      if (Number.isFinite(r?.ms)) {
        sum += r.ms
        any = true
      }
    }
    return any ? sum : null
  }, [frame?.ms, frame?.durationMs, rows])

  const dotClass = hasError
    ? 'dsh-fleet-dot dsh-fleet-dot--error'
    : hasRunning
      ? 'dsh-fleet-dot dsh-fleet-dot--working'
      : 'dsh-fleet-dot dsh-fleet-dot--success'

  const cardClasses = [
    'dsh-fleet-frame-work',
    isExplored ? 'dsh-fleet-frame-work--explored' : '',
    isSwarm ? 'dsh-fleet-frame-work--swarm' : '',
    open ? 'dsh-fleet-frame-work--open' : '',
  ].filter(Boolean).join(' ')
  if (foldedRows.length === 1 && foldedRows[0]?.type === 'exploration-capsule') {
    return <ExplorationCapsule block={foldedRows[0]} renderStep={(step) => <span className="dsh-fleet-work-obj">{step.object || step.output || step.verb || ''}</span>} />
  }

  return (
    <div className={cardClasses}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="dsh-fleet-work-head"
      >
        <span className="dsh-fleet-work-head-main">
          <span className={`dsh-fleet-work-chev ${open ? 'dsh-fleet-work-chev--open' : ''}`}>
            <IconChevronRight size={11} />
          </span>
          <span className={dotClass} />
          {isSwarm ? (
            <span className="dsh-fleet-work-tag dsh-fleet-work-tag--swarm dsh-fleet-work-badge">
              <IconTile icon={IconWorkflow} tone="violet" size={16} />
              <span>Swarm 编排</span>
            </span>
          ) : isExplored ? (
            <span className="dsh-fleet-work-tag dsh-fleet-work-tag--explored dsh-fleet-work-badge">
              <IconTile icon={IconCodeFile} tone="blue" size={16} />
              <span>探索上下文</span>
            </span>
          ) : (
            badges.slice(0, 3).map((b) => (
              <span
                key={b.label}
                className={`dsh-fleet-work-tag dsh-fleet-work-badge dsh-fleet-work-badge--${b.tone}`}
                style={{ color: b.color }}
              >
                <IconTile icon={b.Icon} tone={b.tone} size={16} />
                <span>{b.label}</span>
              </span>
            ))
          )}
          <span className="dsh-fleet-work-summary" title={analysis.summary}>
            {analysis.summary}
          </span>
        </span>

        <span className="dsh-fleet-row-time dsh-fleet-num dsh-fleet-work-stats">
          {rows.length > 0 && <span>{rows.length} 步</span>}
          {typeof frame?.tokens === 'number' && (
            <span>{frame.tokens.toLocaleString()} tok</span>
          )}
          {totalMs !== null && (
            <span>{formatDurationMs(totalMs)}</span>
          )}
        </span>
      </button>

      {rows.length > 0 && (
        <div
          className={`dsh-fleet-accordion ${open ? 'dsh-fleet-accordion--open' : ''}`}
          style={{
            display: 'grid',
            gridTemplateRows: open ? '1fr' : '0fr',
          }}
        >
          <div className="dsh-fleet-accordion-inner" style={{ overflow: 'hidden', minHeight: 0 }}>
            <div className={`dsh-fleet-work-list ${isSwarm ? 'dsh-fleet-work-list--swarm' : ''}`}>
              {rows.map((row, idx) => {
                const info = classifyVerb(row?.verb)
                const isOk = row?.outcome === 'ok'
                const isErr = row?.outcome === 'error'
                const rowDot = isOk
                  ? 'dsh-fleet-dot dsh-fleet-dot--success'
                  : isErr
                    ? 'dsh-fleet-dot dsh-fleet-dot--error'
                    : 'dsh-fleet-dot dsh-fleet-dot--working'
                return (
                  <div
                    key={idx}
                    className={`dsh-fleet-work-row ${isSwarm ? 'dsh-fleet-work-row--swarm' : ''}`}
                  >
                    <span
                      className="dsh-fleet-work-verb dsh-fleet-work-verb--humanized"
                      style={{ color: info.color }}
                      title={row?.verb || info.label}
                    >
                      <span className={rowDot} />
                      <IconTile icon={info.Icon} tone={info.tone} size={16} />
                      <span>{info.label}</span>
                    </span>
                    <ToolRowObject
                      row={row}
                      verbInfo={info}
                      isSwarmMode={isSwarm}
                      onOpenFile={onOpenFile}
                    />
                    <span className="dsh-fleet-row-time dsh-fleet-num" style={{ textAlign: 'right' }}>
                      {formatDurationMs(row?.ms)}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
