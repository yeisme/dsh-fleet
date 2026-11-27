/**
 * Product-grade rich renderers for Agent transcripts:
 * - `RichMarkdown({ text })`: zero-dependency safe Markdown renderer with headings (#-####),
 *   lists, blockquotes, inline code/bold/italic/strike, safe http/https-only links, tables,
 *   fenced code blocks with language badge + 1-click Copy button, and automatic diff highlighting.
 * - `RichToolCard({ frame })`: collapsible structured tool execution card with verb badges,
 *   summary, token count, tabular duration, and per-row outcome indicators.
 */
import { useMemo, useState } from 'react'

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
        // Unsafe protocol (e.g. javascript:, data:) rendered strictly as inert text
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
    <div
      style={{
        margin: '6px 0',
        borderRadius: 8,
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
          padding: '4px 9px',
          borderBottom: '0.5px solid var(--fleet-border)',
          background: 'var(--fleet-bg-subtle)',
          fontSize: 11,
        }}
      >
        <span
          style={{
            fontFamily: 'var(--fleet-mono)',
            color: 'var(--fleet-text-3)',
            textTransform: 'lowercase',
          }}
        >
          {lang || 'text'}
        </span>
        <button
          type="button"
          className="dsh-fleet-btn dsh-fleet-btn--sm"
          onClick={() => void handleCopy()}
        >
          {copied ? '已复制 ✓' : '复制'}
        </button>
      </div>

      <pre
        style={{
          margin: 0,
          padding: isDiff ? '6px 0' : '8px 10px',
          border: 'none',
          borderRadius: 0,
          background: 'transparent',
          overflowX: 'auto',
          fontFamily: 'var(--fleet-mono)',
          fontSize: 12,
          lineHeight: 1.48,
        }}
      >
        {isDiff ? (
          <code>
            {content.split('\n').map((line, idx) => {
              const isHunk = line.startsWith('@@')
              const isAdd = line.startsWith('+') && !line.startsWith('+++')
              const isDel = line.startsWith('-') && !line.startsWith('---')
              const bg = isHunk
                ? 'color-mix(in srgb, var(--fleet-accent) 9%, transparent)'
                : isAdd
                  ? 'color-mix(in srgb, var(--fleet-c-success) 14%, transparent)'
                  : isDel
                    ? 'color-mix(in srgb, var(--fleet-c-error) 14%, transparent)'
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
          const fontSize = b.level === 1 ? 15 : (b.level === 2 ? 14 : 13)
          return (
            <Tag key={idx} style={{ fontSize, fontWeight: 590, margin: '8px 0 4px' }}>
              {renderInline(b.content)}
            </Tag>
          )
        }
        if (b.type === 'hr') {
          return <hr key={idx} style={{ border: 'none', borderTop: '0.5px solid var(--fleet-border)', margin: '8px 0' }} />
        }
        if (b.type === 'quote') {
          return <blockquote key={idx}>{renderInline(b.content)}</blockquote>
        }
        if (b.type === 'table') {
          return (
            <div key={idx} style={{ overflowX: 'auto', margin: '6px 0' }}>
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

/* ------------------------------------------------------------------- RichToolCard */

function classifyVerb(rawVerb) {
  const v = String(rawVerb || '').trim().toLowerCase()
  if (/^(read|view|cat|open|ls|list|stat|inspect)/.test(v)) {
    return {
      label: 'Read',
      color: 'var(--fleet-accent)',
      bg: 'color-mix(in srgb, var(--fleet-accent) 10%, transparent)',
      border: 'color-mix(in srgb, var(--fleet-accent) 34%, transparent)',
    }
  }
  if (/^(edit|write|patch|apply|create|update|delete|rm|mv|replace)/.test(v)) {
    return {
      label: 'Edit',
      color: 'var(--fleet-c-blocked)',
      bg: 'color-mix(in srgb, var(--fleet-c-blocked) 10%, transparent)',
      border: 'color-mix(in srgb, var(--fleet-c-blocked) 36%, transparent)',
    }
  }
  if (/^(bash|exec|run|shell|cmd|sh|test|build|npm|bun|node|git)/.test(v)) {
    return {
      label: 'Bash',
      color: 'var(--fleet-text)',
      bg: 'var(--fleet-bg-subtle)',
      border: 'var(--fleet-border-strong)',
    }
  }
  if (/^(search|grep|rg|find|glob|web|fetch)/.test(v)) {
    return {
      label: 'Search',
      color: 'var(--fleet-c-working)',
      bg: 'color-mix(in srgb, var(--fleet-c-working) 10%, transparent)',
      border: 'color-mix(in srgb, var(--fleet-c-working) 34%, transparent)',
    }
  }
  if (/^(swarm|agent|handoff|spawn|delegate|message|board|bot)/.test(v)) {
    return {
      label: 'Swarm',
      color: 'var(--fleet-c-success)',
      bg: 'color-mix(in srgb, var(--fleet-c-success) 10%, transparent)',
      border: 'color-mix(in srgb, var(--fleet-c-success) 36%, transparent)',
    }
  }
  return {
    label: rawVerb ? String(rawVerb) : 'Tool',
    color: 'var(--fleet-text-2)',
    bg: 'var(--fleet-bg-subtle)',
    border: 'var(--fleet-border)',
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

  const overallColor = hasError
    ? 'var(--fleet-c-error)'
    : hasRunning
      ? 'var(--fleet-c-working)'
      : 'var(--fleet-c-success)'

  const overallSymbol = hasError ? '✕' : (hasRunning ? '●' : '✓')

  return (
    <div className="dsh-fleet-frame-work">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="dsh-fleet-work-head"
        style={{
          width: '100%',
          background: 'transparent',
          border: 'none',
          borderBottom: open && rows.length > 0 ? '0.5px solid var(--fleet-border)' : 'none',
          color: 'var(--fleet-text)',
          cursor: 'pointer',
          textAlign: 'left',
          gap: 8,
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flex: '1 1 auto' }}>
          <span style={{ color: 'var(--fleet-text-3)', fontSize: 10, width: 10, flexShrink: 0 }}>
            {open ? '▾' : '▸'}
          </span>
          <span style={{ color: overallColor, fontSize: 11, fontWeight: 600, flexShrink: 0 }}>
            {overallSymbol}
          </span>
          {badges.slice(0, 3).map((b) => (
            <span
              key={b.label}
              style={{
                padding: '1px 5px',
                borderRadius: 4,
                border: `0.5px solid ${b.border}`,
                background: b.bg,
                color: b.color,
                fontFamily: 'var(--fleet-mono)',
                fontSize: 10,
                fontWeight: 560,
                flexShrink: 0,
              }}
            >
              {b.label}
            </span>
          ))}
          {badges.length > 3 && (
            <span style={{ fontSize: 10, color: 'var(--fleet-text-3)', flexShrink: 0 }}>
              +{badges.length - 3}
            </span>
          )}
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontWeight: 540,
            }}
            title={frame?.summary || '工具执行'}
          >
            {frame?.summary || '工具执行'}
          </span>
        </span>

        <span
          className="dsh-fleet-row-time dsh-fleet-num"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}
        >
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
        <div>
          {rows.map((row, idx) => {
            const info = classifyVerb(row?.verb)
            const isOk = row?.outcome === 'ok'
            const isErr = row?.outcome === 'error'
            const outcomeColor = isOk
              ? 'var(--fleet-c-success)'
              : isErr
                ? 'var(--fleet-c-error)'
                : 'var(--fleet-c-working)'
            const outcomeText = isOk ? '✓ ok' : (isErr ? '✕ err' : '● …')
            return (
              <div
                key={idx}
                className="dsh-fleet-work-row"
                style={{ gridTemplateColumns: '68px minmax(0, 1fr) 54px 56px' }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '1px 5px',
                    borderRadius: 4,
                    border: `0.5px solid ${info.border}`,
                    background: info.bg,
                    color: info.color,
                    fontFamily: 'var(--fleet-mono)',
                    fontSize: 10,
                    fontWeight: 560,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={row?.verb}
                >
                  {row?.verb || info.label}
                </span>
                <span className="dsh-fleet-work-obj" title={row?.object || ''}>
                  {row?.object || '—'}
                </span>
                <span style={{ fontSize: 11, color: outcomeColor, fontFamily: 'var(--fleet-mono)' }}>
                  {outcomeText}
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
