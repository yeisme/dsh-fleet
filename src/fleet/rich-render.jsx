/**
 * Product-grade rich renderers for Agent transcripts (V7):
 * - `RichMarkdown({ text, onOpenFile })`: zero-dependency safe Markdown renderer with headings (#-####),
 *   lists, task-list checkboxes (`- [x]`/`- [ ]`), GitHub Alerts (`[!NOTE]`/`[!TIP]`/`[!IMPORTANT]`/
 *   `[!WARNING]`/`[!CAUTION]`), blockquotes, inline code/bold/italic/strike, safe http/https-only links,
 *   clickable relative file links, tables, and syntax-highlighted fenced code blocks + Diff coloring.
 * - `RichToolCard({ frame, defaultOpen, onOpenFile })`: quiet DSH-style inline collapsible tool step
 *   group with smart read-only coalescing, Swarm orchestration framing, clickable file-to-Diff chips,
 *   smooth CSS Grid (`0fr -> 1fr`) accordion, and crisp tabular durations.
 * - Re-exports `CompactionCard`, `SwarmMissionCard`, and `parseCompactionSystemText`.
 */
import { useMemo, useState } from 'react'
import {
  IconActivity,
  IconAlert,
  IconCheck,
  IconChevronRight,
  IconContext,
  IconCopy,
  IconFile,
  IconWorktree,
} from './icons.jsx'
import {
  analyzeToolFrame,
  extractFilePathsFromText,
  extractRelativeFromFileUrl,
  extractSingleRelativeFilePath,
  tokenizeCodeLine,
} from './screen-digest.js'
import { CompactionCard, SwarmMissionCard, parseCompactionSystemText } from './swarm-card.jsx'

export { CompactionCard, SwarmMissionCard, parseCompactionSystemText }

const MAX_HIGHLIGHT_LINES = 300

const ALERT_META = {
  note: { title: 'Note', Icon: IconContext },
  tip: { title: 'Tip', Icon: IconCheck },
  important: { title: 'Important', Icon: IconActivity },
  warning: { title: 'Warning', Icon: IconAlert },
  caution: { title: 'Caution', Icon: IconAlert },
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

function renderInline(text, onOpenFile = null) {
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
      const codeBody = seg.slice(1, -1)
      const relFile = typeof onOpenFile === 'function' ? extractSingleRelativeFilePath(codeBody) : null
      if (relFile) {
        tokens.push(
          <button
            key={k++}
            type="button"
            className="dsh-fleet-md-file-link"
            onClick={() => onOpenFile(relFile)}
            title={`在变更 Diff 中查看 ${relFile}`}
          >
            <code>{codeBody}</code>
          </button>,
        )
      } else {
        tokens.push(<code key={k++}>{codeBody}</code>)
      }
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
        const relFile = typeof onOpenFile === 'function' ? extractRelativeFromFileUrl(rawHref) : null
        if (relFile) {
          tokens.push(
            <button
              key={k++}
              type="button"
              className="dsh-fleet-md-file-link"
              onClick={() => onOpenFile(relFile)}
              title={`在变更 Diff 中查看 ${relFile}`}
            >
              {label}
            </button>,
          )
        } else {
          tokens.push(<span key={k++}>{label}</span>)
        }
      }
    }
    last = re.lastIndex
  }
  if (last < source.length) tokens.push(source.slice(last))
  return tokens
}

/**
 * Parse Markdown text into structured block nodes, including GitHub Alerts and task lists.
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
      const firstLine = (quoteLines[0] || '').trim()
      const alertMatch = firstLine.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+(.*))?$/i)
      if (alertMatch) {
        const alertKind = alertMatch[1].toLowerCase()
        const inlineFirst = (alertMatch[2] || '').trim()
        const bodyLines = inlineFirst ? [inlineFirst, ...quoteLines.slice(1)] : quoteLines.slice(1)
        out.push({
          type: 'alert',
          alertKind,
          title: ALERT_META[alertKind]?.title || alertMatch[1],
          content: bodyLines.join('\n').trim(),
        })
      } else {
        out.push({ type: 'quote', content: quoteLines.join('\n') })
      }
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
      const hasTasks = items.some((item) => /^\[[ xX]\]\s+/.test(item))
      out.push({ type: 'ul', items, ...(hasTasks ? { hasTasks: true } : {}) })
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
          <code>{content}</code>
        )}
      </pre>
    </div>
  )
}

export function RichMarkdown({ text, onOpenFile = null }) {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text])

  return (
    <div className="dsh-fleet-md">
      {blocks.map((b, idx) => {
        if (b.type === 'code') {
          return <CodeBlock key={idx} lang={b.lang} content={b.content} />
        }
        if (b.type === 'heading') {
          const Tag = b.level === 1 ? 'h1' : (b.level === 2 ? 'h2' : (b.level === 3 ? 'h3' : 'h4'))
          return <Tag key={idx}>{renderInline(b.content, onOpenFile)}</Tag>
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
                    <p key={li}>{renderInline(line, onOpenFile)}</p>
                  ))}
                </div>
              )}
            </aside>
          )
        }
        if (b.type === 'quote') {
          return <blockquote key={idx}>{renderInline(b.content, onOpenFile)}</blockquote>
        }
        if (b.type === 'table') {
          return (
            <div key={idx} style={{ overflowX: 'auto', margin: '8px 0' }}>
              <table>
                <thead>
                  <tr>
                    {b.header.map((h, hi) => <th key={hi}>{renderInline(h, onOpenFile)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((r, ri) => (
                    <tr key={ri}>
                      {r.map((c, ci) => <td key={ci}>{renderInline(c, onOpenFile)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
        if (b.type === 'ul') {
          return (
            <ul key={idx} className={b.hasTasks ? 'dsh-fleet-md-tasklist' : undefined}>
              {b.items.map((item, ii) => {
                const taskMatch = item.match(/^\[([ xX])\]\s+(.*)$/)
                if (taskMatch) {
                  const checked = taskMatch[1].toLowerCase() === 'x'
                  return (
                    <li key={ii} className="dsh-fleet-md-task-item">
                      <span
                        className={`dsh-fleet-md-checkbox ${checked ? 'dsh-fleet-md-checkbox--checked' : ''}`}
                        role="checkbox"
                        aria-checked={checked}
                      >
                        {checked ? <IconCheck size={10} /> : null}
                      </span>
                      <span className={checked ? 'dsh-fleet-md-task-done' : 'dsh-fleet-md-task-label'}>
                        {renderInline(taskMatch[2], onOpenFile)}
                      </span>
                    </li>
                  )
                }
                return <li key={ii}>{renderInline(item, onOpenFile)}</li>
              })}
            </ul>
          )
        }
        if (b.type === 'ol') {
          return (
            <ol key={idx}>
              {b.items.map((item, ii) => <li key={ii}>{renderInline(item, onOpenFile)}</li>)}
            </ol>
          )
        }
        return <p key={idx}>{renderInline(b.content, onOpenFile)}</p>
      })}
    </div>
  )
}

/* ------------------------------------------------------------------- RichToolCard (DSH Quiet Timeline V7) */

function classifyVerb(rawVerb) {
  const v = String(rawVerb || '').trim().toLowerCase()
  if (/^(read|view|cat|open|ls|list|stat|inspect|explored)/.test(v)) {
    return { label: 'Read', kind: 'read', color: 'var(--fleet-accent)' }
  }
  if (/^(edit|write|patch|apply|create|update|delete|rm|mv|replace|multiedit)/.test(v)) {
    return { label: 'Edit', kind: 'edit', color: 'var(--fleet-c-blocked)' }
  }
  if (/^(bash|exec|run|shell|cmd|sh|test|build|npm|bun|node|git|terminal)/.test(v)) {
    return { label: 'Bash', kind: 'bash', color: 'var(--fleet-text-2)' }
  }
  if (/^(search|grep|rg|find|glob|web|fetch|codebase)/.test(v)) {
    return { label: 'Search', kind: 'search', color: 'var(--fleet-c-working)' }
  }
  if (/^(swarm|post_message|read_board|swarm_wait|invoke_subagent|send_message|define_subagent|update_steps|agent|handoff|spawn|delegate|message|board|bot)/.test(v)) {
    return { label: 'Swarm', kind: 'swarm', color: 'var(--fleet-c-success)' }
  }
  return {
    label: rawVerb ? String(rawVerb) : 'Tool',
    kind: 'other',
    color: 'var(--fleet-text-2)',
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
  const files = useMemo(() => extractFilePathsFromText(rawObj), [rawObj])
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

  if (files.length > 0 && (verbInfo.kind === 'edit' || verbInfo.kind === 'read' || verbInfo.kind === 'search' || verbInfo.kind === 'other')) {
    const canClick = typeof onOpenFile === 'function'
    const primaryFile = files[0]
    const extraCount = files.length - 1
    // If object has meaningful trailing info besides the file path and diffstat, show it subtly
    const remainder = rawObj
      .replace(primaryFile, '')
      .replace(diffStat?.raw || '', '')
      .replace(/^[\s:()·,-]+|[\s:()·,-]+$/g, '')
      .trim()

    return (
      <span className="dsh-fleet-work-obj dsh-fleet-work-obj--files" title={rawObj}>
        {files.slice(0, 2).map((fp) => (
          <button
            key={fp}
            type="button"
            className="dsh-fleet-file-chip"
            disabled={!canClick}
            onClick={(e) => {
              e.stopPropagation()
              onOpenFile?.(fp)
            }}
            title={canClick ? `在变更 Diff 中查看 ${fp}` : fp}
          >
            <IconFile size={11} />
            <span className="dsh-fleet-file-chip-path">{fp}</span>
          </button>
        ))}
        {extraCount > 1 && (
          <span className="dsh-fleet-work-extra dsh-fleet-num">+{extraCount - 1}</span>
        )}
        {diffStat && (
          <span className="dsh-fleet-work-diffstat dsh-fleet-num">
            <span className="dsh-fleet-work-diffstat-add">+{diffStat.added}</span>
            <span className="dsh-fleet-work-diffstat-del">-{diffStat.removed}</span>
          </span>
        )}
        {remainder && files.length === 1 && remainder.length <= 48 && (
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
            <span className="dsh-fleet-work-tag dsh-fleet-work-tag--swarm">
              <IconWorktree size={11} />
              <span>Swarm</span>
            </span>
          ) : isExplored ? (
            <span className="dsh-fleet-work-tag dsh-fleet-work-tag--explored">
              Explored
            </span>
          ) : (
            badges.slice(0, 3).map((b) => (
              <span
                key={b.label}
                className="dsh-fleet-work-tag"
                style={{ color: b.color }}
              >
                {b.label}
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
                    <span className="dsh-fleet-work-verb" style={{ color: info.color }} title={row?.verb}>
                      <span className={rowDot} />
                      <span>{row?.verb || info.label}</span>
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
