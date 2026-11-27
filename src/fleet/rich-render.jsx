/**
 * Product-grade rich renderers for Agent transcripts:
 * - `RichMarkdown({ text })`: zero-dependency safe Markdown renderer with headings (#-####),
 *   lists, blockquotes, inline code/bold/italic/strike, safe http/https-only links, tables,
 *   fenced code blocks with language badge + 1-click Copy button, and automatic diff highlighting.
 * - `RichToolCard({ frame })`: quiet DSH-style inline collapsible tool step group with 6px status
 *   dots, subtle verb pills, tabular duration/tokens, and borderless indented detail rows.
 */
import { useMemo, useState } from 'react'
import { IconCheck, IconChevronDown, IconChevronRight, IconCopy } from './icons.jsx'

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

function renderInline(text) {
  const source = String(text ?? '')
  const tokens = []
  const re = /(`[^`]+`|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*\n]+\*|\[[^\]]+\]\(([^)\s]+)\))/g
  let last = 0
  let m
  let k = 0
  while ((m = re.exec(source)) !== null) {
    if (m.index > last) tokens.push(source.slice(last, m.index))
    const seg = m[0]
    if (seg.startsWith('`')) {
      tokens.push(<code key={k++}>{seg.slice(1, -1)}</code>)
    } else if (seg.startsWith('**')) {
      tokens.push(<strong key={k++}>{seg.slice(2, -2)}</strong>)
    } else if (seg.startsWith('~~')) {
      tokens.push(<del key={k++}>{seg.slice(2, -2)}</del>)
    } else if (seg.startsWith('*')) {
      tokens.push(<em key={k++}>{seg.slice(1, -1)}</em>)
    } else if (seg.startsWith('[')) {
      const split = seg.indexOf('](')
      const label = seg.slice(1, split)
      const rawHref = seg.slice(split + 2, -1)
      const safeHref = sanitizeUrl(rawHref)
      if (safeHref) {
        tokens.push(
          <a key={k++} href={safeHref} target="_blank" rel="noreferrer noopener">
            {label}
          </a>,
        )
      } else {
        tokens.push(<span key={k++}>{label}</span>)
      }
    }
    last = re.lastIndex
  }
  if (last < source.length) tokens.push(source.slice(last))
  return tokens
}

/**
 * Parse Markdown text into structured block nodes.
 *
 * @param {string} text
 */
export function parseMarkdownBlocks(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]

    if (line.startsWith('```')) {
      const lang = line.slice(3).trim().split(/\s+/)[0] || ''
      const codeLines = []
      i += 1
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      out.push({ type: 'code', lang, content: codeLines.join('\n') })
      continue
    }

    if (/^#{1,4}\s+/.test(line)) {
      const level = line.match(/^#+/)[0].length
      out.push({ type: 'heading', level, content: line.replace(/^#{1,4}\s+/, '') })
      i += 1
      continue
    }

    if (/^(?:---|\*\*\*|___)\s*$/.test(line)) {
      out.push({ type: 'hr' })
      i += 1
      continue
    }

    if (/^>\s?/.test(line)) {
      const quoteLines = []
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''))
        i += 1
      }
      out.push({ type: 'quote', content: quoteLines.join('\n') })
      continue
    }

    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const splitRow = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
      const header = splitRow(line)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitRow(lines[i]))
        i += 1
      }
      out.push({ type: 'table', header, rows })
      continue
    }

    if (/^[-*+]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^[-*+]\s+/, ''))
        i += 1
      }
      out.push({ type: 'ul', items })
      continue
    }

    if (/^\d+\.\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\.\s+/, ''))
        i += 1
      }
      out.push({ type: 'ol', items })
      continue
    }

    if (line.trim() === '') {
      i += 1
      continue
    }

    const para = []
    while (
      i < lines.length
      && lines[i].trim() !== ''
      && !lines[i].startsWith('```')
      && !/^#{1,4}\s+/.test(lines[i])
      && !/^(?:---|\*\*\*|___)\s*$/.test(lines[i])
      && !/^>\s?/.test(lines[i])
      && !/^[-*+]\s+/.test(lines[i])
      && !/^\d+\.\s+/.test(lines[i])
    ) {
      para.push(lines[i])
      i += 1
    }
    out.push({ type: 'p', content: para.join('\n') })
  }
  return out
}

function CodeBlock({ lang, content }) {
  const [copied, setCopied] = useState(false)
  const lowerLang = (lang || '').toLowerCase()
  const isDiff = lowerLang === 'diff' || lowerLang === 'patch'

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
        <span className="dsh-fleet-codeblock-lang">{lang || 'text'}</span>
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
        ) : (
          <code>{content}</code>
        )}
      </pre>
    </div>
  )
}

export function RichMarkdown({ text }) {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text])

  return (
    <div className="dsh-fleet-md">
      {blocks.map((b, idx) => {
        if (b.type === 'code') {
          return <CodeBlock key={idx} lang={b.lang} content={b.content} />
        }
        if (b.type === 'heading') {
          const Tag = b.level === 1 ? 'h1' : (b.level === 2 ? 'h2' : (b.level === 3 ? 'h3' : 'h4'))
          return <Tag key={idx}>{renderInline(b.content)}</Tag>
        }
        if (b.type === 'hr') {
          return <hr key={idx} className="dsh-fleet-md-hr" />
        }
        if (b.type === 'quote') {
          return <blockquote key={idx}>{renderInline(b.content)}</blockquote>
        }
        if (b.type === 'table') {
          return (
            <div key={idx} style={{ overflowX: 'auto', margin: '8px 0' }}>
              <table>
                <thead>
                  <tr>
                    {b.header.map((h, hi) => <th key={hi}>{renderInline(h)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((r, ri) => (
                    <tr key={ri}>
                      {r.map((c, ci) => <td key={ci}>{renderInline(c)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
        if (b.type === 'ul') {
          return (
            <ul key={idx}>
              {b.items.map((item, ii) => <li key={ii}>{renderInline(item)}</li>)}
            </ul>
          )
        }
        if (b.type === 'ol') {
          return (
            <ol key={idx}>
              {b.items.map((item, ii) => <li key={ii}>{renderInline(item)}</li>)}
            </ol>
          )
        }
        return <p key={idx}>{renderInline(b.content)}</p>
      })}
    </div>
  )
}

/* ------------------------------------------------------------------- RichToolCard (DSH Quiet Timeline) */

function classifyVerb(rawVerb) {
  const v = String(rawVerb || '').trim().toLowerCase()
  if (/^(read|view|cat|open|ls|list|stat|inspect)/.test(v)) {
    return { label: 'Read', color: 'var(--fleet-accent)' }
  }
  if (/^(edit|write|patch|apply|create|update|delete|rm|mv|replace)/.test(v)) {
    return { label: 'Edit', color: 'var(--fleet-c-blocked)' }
  }
  if (/^(bash|exec|run|shell|cmd|sh|test|build|npm|bun|node|git)/.test(v)) {
    return { label: 'Bash', color: 'var(--fleet-text-2)' }
  }
  if (/^(search|grep|rg|find|glob|web|fetch)/.test(v)) {
    return { label: 'Search', color: 'var(--fleet-c-working)' }
  }
  if (/^(swarm|agent|handoff|spawn|delegate|message|board|bot)/.test(v)) {
    return { label: 'Swarm', color: 'var(--fleet-c-success)' }
  }
  return {
    label: rawVerb ? String(rawVerb) : 'Tool',
    color: 'var(--fleet-text-2)',
  }
}

function formatDurationMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function RichToolCard({ frame, defaultOpen = false }) {
  const rows = Array.isArray(frame?.rows) ? frame.rows : []
  const hasError = rows.some((r) => r?.outcome === 'error')
  const hasRunning = rows.some((r) => r?.outcome && r.outcome !== 'ok' && r.outcome !== 'error')

  const [open, setOpen] = useState(() => Boolean(defaultOpen || hasError || hasRunning))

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
    ? 'dsh-fleet-dot dsh-fleet-dot--unknown'
    : hasRunning
      ? 'dsh-fleet-dot dsh-fleet-dot--working'
      : 'dsh-fleet-dot dsh-fleet-dot--done'

  return (
    <div className="dsh-fleet-frame-work">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="dsh-fleet-work-head"
      >
        <span className="dsh-fleet-work-head-main">
          <span className="dsh-fleet-work-chev">
            {open ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
          </span>
          <span className={dotClass} />
          {badges.slice(0, 3).map((b) => (
            <span
              key={b.label}
              className="dsh-fleet-work-tag"
              style={{ color: b.color }}
            >
              {b.label}
            </span>
          ))}
          <span className="dsh-fleet-work-summary" title={frame?.summary || '工具执行'}>
            {frame?.summary || '工具执行'}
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

      {open && rows.length > 0 && (
        <div className="dsh-fleet-work-list">
          {rows.map((row, idx) => {
            const info = classifyVerb(row?.verb)
            const isOk = row?.outcome === 'ok'
            const isErr = row?.outcome === 'error'
            const rowDot = isOk
              ? 'dsh-fleet-dot dsh-fleet-dot--done'
              : isErr
                ? 'dsh-fleet-dot dsh-fleet-dot--unknown'
                : 'dsh-fleet-dot dsh-fleet-dot--working'
            return (
              <div key={idx} className="dsh-fleet-work-row">
                <span className="dsh-fleet-work-verb" style={{ color: info.color }} title={row?.verb}>
                  <span className={rowDot} />
                  <span>{row?.verb || info.label}</span>
                </span>
                <span className="dsh-fleet-work-obj" title={row?.object || ''}>
                  {row?.object || '—'}
                </span>
                <span className="dsh-fleet-row-time dsh-fleet-num" style={{ textAlign: 'right' }}>
                  {formatDurationMs(row?.ms)}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
