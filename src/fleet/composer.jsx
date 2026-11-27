/**
 * DSH-native SmartComposer matching DSH's `InputBar` design language 1:1:
 *  - Elevated rounded panel (`--dsw-radius-panel`, `--dsw-specific-input-major`, `--dsw-elevation-soft`)
 *  - Auto-growing borderless textarea (1..6 rows, Enter to send, Shift+Enter newline, Cmd/Ctrl+Enter also sends)
 *  - Bottom-left: minimal circular `@` trigger button + quiet agent kind label
 *  - Bottom-right: DSH circular info-blue `↑` send button (`--dsw-alias-button-info-fill`)
 *  - Real-time `@` fuzzy autocomplete across Context (`@diff`, `@checks`, `@context`),
 *    Workspace Files (`/plugin/fleet/files`), and Fleet Agents & Bots (`@<name>`)
 *  - Zero secondary action clutter (`转交` / `接着问` live cleanly in Stage's `更多` menu)
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  IconArrowUp,
  IconAt,
  IconCheck,
  IconClose,
  IconContext,
  IconDiff,
  IconFile,
  IconSpinner,
} from './icons.jsx'
import { dotClassFor } from './roster.jsx'

const CONTEXT_MENTION_ITEMS = [
  {
    id: 'ctx:diff',
    group: 'context',
    kind: 'diff',
    label: '@diff',
    title: '当前未提交 Diff 摘要',
  },
  {
    id: 'ctx:checks',
    group: 'context',
    kind: 'checks',
    label: '@checks',
    title: '最近门禁状态与失败日志',
  },
  {
    id: 'ctx:context',
    group: 'context',
    kind: 'context',
    label: '@context',
    title: '本面板最近对话摘要',
  },
]

const GROUP_LABELS = {
  context: '上下文',
  files: '工作区文件',
  agents: '舰队 Agents & Bots',
}

function renderItemIcon(kind) {
  if (kind === 'diff') return <IconDiff size={13} />
  if (kind === 'checks') return <IconCheck size={13} />
  if (kind === 'context') return <IconContext size={13} />
  return <IconFile size={13} />
}

/**
 * Detect an active `@<query>` mention trigger at the cursor position.
 *
 * @param {string} text
 * @param {number} cursorPos
 * @returns {{ start: number, end: number, query: string } | null}
 */
export function detectMentionTrigger(text, cursorPos) {
  if (typeof text !== 'string' || typeof cursorPos !== 'number') return null
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length))
  const before = text.slice(0, safeCursor)
  const m = before.match(/(^|\s)@([^\s@]*)$/)
  if (!m) return null
  const atIndex = safeCursor - m[2].length - 1
  return {
    start: atIndex,
    end: safeCursor,
    query: m[2],
  }
}

function fuzzyMatch(query, ...fields) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return true
  const haystack = fields.filter(Boolean).join(' ').toLowerCase()
  if (haystack.includes(q)) return true
  let qi = 0
  for (let i = 0; i < haystack.length && qi < q.length; i++) {
    if (haystack[i] === q[qi]) qi += 1
  }
  return qi === q.length
}

function formatChecksContext(pane) {
  const checks = pane?.checks
  if (!checks || checks.gate === 'none') {
    return '<checks gate="none">当前面板暂无门禁校验记录。</checks>'
  }
  const lines = [`<checks gate="${checks.gate}">`]
  for (const step of checks.steps ?? []) {
    lines.push(`- ${step.name}: ${step.status}${step.summary ? ` (${step.summary})` : ''}`)
  }
  if (checks.failure) {
    lines.push(`失败步骤: ${checks.failure.step} — ${checks.failure.reason}`)
    if (checks.failure.excerpt) {
      const excerpt = String(checks.failure.excerpt).slice(0, 1600)
      lines.push(excerpt)
    }
  }
  lines.push('</checks>')
  return lines.join('\n')
}

function formatRecentContext(pane, framesData) {
  const recent = (framesData?.frames ?? [])
    .filter((f) => f.kind === 'text' || f.kind === 'final')
    .slice(-10)
  if (recent.length === 0) {
    return `<context pane="${pane?.id ?? ''}">${pane?.summary || '暂无对话摘要'}</context>`
  }
  const lines = [`<context pane="${pane?.id ?? ''}">`]
  for (const f of recent) {
    const role = f.kind === 'final' ? 'assistant' : (f.role || 'assistant')
    const body = String(f.text ?? '').slice(0, 500)
    lines.push(`[${role}] ${body}`)
  }
  lines.push('</context>')
  const joined = lines.join('\n')
  return joined.length > 3600 ? `${joined.slice(0, 3560)}\n…（已截断）\n</context>` : joined
}

async function fetchDiffSummary(paneId, baseUrl) {
  const fetchFn = globalThis.fetch
  if (typeof fetchFn !== 'function' || !paneId) {
    return '<diff>请结合当前工作区未提交的 Git 变更进行分析。</diff>'
  }
  try {
    const res = await fetchFn(`${baseUrl}/plugin/fleet/git?pane=${encodeURIComponent(paneId)}`)
    const json = await res.json().catch(() => null)
    if (!res.ok || !json?.ok || !json.isGit) {
      return '<diff>当前目录无可用 Git Diff 信息。</diff>'
    }
    const files = (json.files ?? []).map((f) => `${f.status || 'M'} ${f.path || f.file}`).slice(0, 30)
    const rawDiff = typeof json.diff === 'string' ? json.diff : ''
    const excerpt = rawDiff.length > 3500 ? `${rawDiff.slice(0, 3500)}\n…（已截断）` : rawDiff
    const lines = [
      `<diff branch="${json.branch || 'HEAD'}" files="${files.length}">`,
      files.length > 0 ? files.join('\n') : '（工作区干净）',
    ]
    if (excerpt.trim()) {
      lines.push('', excerpt)
    }
    lines.push('</diff>')
    return lines.join('\n')
  } catch {
    return '<diff>请结合当前工作区未提交的 Git 变更进行分析。</diff>'
  }
}

/**
 * Expand attached context chips + user message into the final prompt payload.
 */
export async function buildExpandedPrompt(text, chips, { pane, framesData, baseUrl = '' }) {
  const trimmed = String(text ?? '').trim()
  if (!Array.isArray(chips) || chips.length === 0) return trimmed

  const prefixBlocks = []
  const fileChips = chips.filter((c) => c.kind === 'file')
  const agentChips = chips.filter((c) => c.kind === 'agent')
  const ctxChips = chips.filter((c) => c.kind === 'diff' || c.kind === 'checks' || c.kind === 'context')

  if (fileChips.length > 0) {
    const lines = ['<attached_files>']
    for (const fc of fileChips) {
      lines.push(`- ${fc.path}${fc.modified ? ' (modified)' : ''}`)
    }
    lines.push('</attached_files>')
    prefixBlocks.push(lines.join('\n'))
  }

  for (const cc of ctxChips) {
    if (cc.kind === 'diff') {
      prefixBlocks.push(await fetchDiffSummary(pane?.id, baseUrl))
    } else if (cc.kind === 'checks') {
      prefixBlocks.push(formatChecksContext(pane))
    } else if (cc.kind === 'context') {
      prefixBlocks.push(formatRecentContext(pane, framesData))
    }
  }

  if (agentChips.length > 0) {
    const lines = ['<mentioned_agents>']
    for (const ac of agentChips) {
      lines.push(`- ${ac.label} (pane=${ac.paneId}, status=${ac.status || 'unknown'})${ac.summary ? `: ${ac.summary}` : ''}`)
    }
    lines.push('</mentioned_agents>')
    prefixBlocks.push(lines.join('\n'))
  }

  if (!trimmed) return prefixBlocks.join('\n\n')
  return `${prefixBlocks.join('\n\n')}\n\n${trimmed}`
}

export function SmartComposer({
  pane,
  panes = [],
  framesData,
  onSend,
  sending = false,
  compact = false,
  baseUrl = '',
}) {
  const [text, setText] = useState('')
  const [chips, setChips] = useState([])
  const [mentionTrigger, setMentionTrigger] = useState(null) // { start, end, query }
  const [activeIndex, setActiveIndex] = useState(0)
  const [fileItems, setFileItems] = useState([])
  const [filesLoading, setFilesLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const textareaRef = useRef(null)
  const containerRef = useRef(null)

  const paneId = pane?.id ?? ''
  const busy = Boolean(sending || submitting)

  // Reset ephemeral mention state and chips when switching panes
  useEffect(() => {
    setChips([])
    setMentionTrigger(null)
    setActiveIndex(0)
    setFileItems([])
  }, [paneId])

  // Auto-grow textarea height smoothly between 1 and 6 rows
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const maxHeight = compact ? 120 : 156
    const minHeight = compact ? 28 : 34
    const nextHeight = Math.max(minHeight, Math.min(el.scrollHeight, maxHeight))
    el.style.height = `${nextHeight}px`
  }, [text, compact])

  // Close mention menu on outside click
  useEffect(() => {
    if (!mentionTrigger) return undefined
    const doc = globalThis.document
    if (!doc) return undefined
    const onPointerDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setMentionTrigger(null)
      }
    }
    doc.addEventListener('pointerdown', onPointerDown)
    return () => doc.removeEventListener('pointerdown', onPointerDown)
  }, [mentionTrigger])

  // Debounced workspace files fetch when mention menu is open
  const mentionQuery = mentionTrigger?.query ?? ''
  const mentionOpen = mentionTrigger !== null

  useEffect(() => {
    if (!mentionOpen || !paneId) return undefined
    const fetchFn = globalThis.fetch
    if (typeof fetchFn !== 'function') {
      setFileItems([])
      return undefined
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    setFilesLoading(true)
    const timer = setTimeout(async () => {
      try {
        const url = `${baseUrl}/plugin/fleet/files?pane=${encodeURIComponent(paneId)}&q=${encodeURIComponent(mentionQuery)}`
        const res = await fetchFn(url, controller ? { signal: controller.signal } : undefined)
        const json = await res.json().catch(() => null)
        if (!res.ok || !json?.ok || !Array.isArray(json.files)) {
          setFileItems([])
        } else {
          setFileItems(
            json.files.slice(0, 12).map((f) => ({
              id: `file:${f.path}`,
              group: 'files',
              kind: 'file',
              path: f.path,
              modified: Boolean(f.modified),
              label: `@${f.path}`,
              title: f.path,
            })),
          )
        }
      } catch {
        setFileItems([])
      } finally {
        setFilesLoading(false)
      }
    }, 120)

    return () => {
      clearTimeout(timer)
      controller?.abort()
    }
  }, [mentionOpen, mentionQuery, paneId, baseUrl])

  // Build grouped mention candidates
  const { flatItems, groupedSections } = useMemo(() => {
    if (!mentionOpen) return { flatItems: [], groupedSections: [] }

    const q = mentionQuery
    const ctxMatches = CONTEXT_MENTION_ITEMS.filter((item) => fuzzyMatch(q, item.label, item.title))
    const fileMatches = fileItems.filter((item) => fuzzyMatch(q, item.path, item.label))

    const agentMatches = (panes ?? [])
      .filter((p) => p && p.id !== paneId && p.agent !== null)
      .map((p) => {
        const name = p.agent?.name || p.agent?.display || p.title || p.id
        return {
          id: `agent:${p.id}`,
          group: 'agents',
          kind: 'agent',
          paneId: p.id,
          paneObj: p,
          status: p.status,
          summary: p.summary || '',
          label: `@${name}`,
          title: p.agent?.kind || 'agent',
          isBot: p.id.startsWith('bot:'),
        }
      })
      .filter((item) => fuzzyMatch(q, item.label, item.title, item.paneId))

    const sections = []
    if (ctxMatches.length > 0) sections.push({ key: 'context', label: GROUP_LABELS.context, items: ctxMatches })
    if (fileMatches.length > 0) sections.push({ key: 'files', label: GROUP_LABELS.files, items: fileMatches })
    if (agentMatches.length > 0) sections.push({ key: 'agents', label: GROUP_LABELS.agents, items: agentMatches })

    const flat = []
    for (const sec of sections) {
      for (const item of sec.items) flat.push(item)
    }
    return { flatItems: flat, groupedSections: sections }
  }, [mentionOpen, mentionQuery, fileItems, panes, paneId])

  useEffect(() => {
    if (flatItems.length === 0) {
      setActiveIndex(0)
    } else if (activeIndex >= flatItems.length) {
      setActiveIndex(0)
    }
  }, [flatItems.length, activeIndex])

  function updateMentionFromInput(nextVal, cursorPos) {
    const trigger = detectMentionTrigger(nextVal, cursorPos)
    setMentionTrigger(trigger)
    if (trigger) setActiveIndex(0)
  }

  function handleChange(e) {
    const nextVal = e.target.value
    setText(nextVal)
    updateMentionFromInput(nextVal, e.target.selectionStart ?? nextVal.length)
  }

  function handleSelectMention(item) {
    if (!item) return
    setChips((prev) => (prev.some((c) => c.id === item.id) ? prev : [...prev, item]))

    if (mentionTrigger) {
      const before = text.slice(0, mentionTrigger.start)
      const after = text.slice(mentionTrigger.end)
      const nextText = `${before}${after}`.replace(/^\s+/, (m) => (before === '' ? '' : m))
      setText(nextText)
      setMentionTrigger(null)
      const nextCursor = Math.min(before.length, nextText.length)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (el) {
          el.focus()
          try { el.setSelectionRange(nextCursor, nextCursor) } catch {}
        }
      })
    } else {
      setMentionTrigger(null)
      textareaRef.current?.focus()
    }
  }

  function handleRemoveChip(chipId) {
    setChips((prev) => prev.filter((c) => c.id !== chipId))
    textareaRef.current?.focus()
  }

  function handleTriggerAtButton() {
    const el = textareaRef.current
    if (!el) return
    const start = el.selectionStart ?? text.length
    const end = el.selectionEnd ?? text.length
    const needsSpace = start > 0 && !/\s/.test(text[start - 1])
    const insert = needsSpace ? ' @' : '@'
    const nextText = `${text.slice(0, start)}${insert}${text.slice(end)}`
    const nextCursor = start + insert.length
    setText(nextText)
    updateMentionFromInput(nextText, nextCursor)
    requestAnimationFrame(() => {
      el.focus()
      try { el.setSelectionRange(nextCursor, nextCursor) } catch {}
    })
  }

  async function handleSubmit(e) {
    e?.preventDefault()
    if (busy) return
    const hasContent = text.trim().length > 0 || chips.length > 0
    if (!hasContent) return
    setSubmitting(true)
    setMentionTrigger(null)
    try {
      const fullText = await buildExpandedPrompt(text, chips, { pane, framesData, baseUrl })
      if (!fullText) return
      const res = await onSend?.(fullText)
      if (res?.ok !== false) {
        setText('')
        setChips([])
      }
    } finally {
      setSubmitting(false)
    }
  }

  function handleKeyDown(e) {
    const composing = Boolean(e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229)
    if (composing) return

    if (mentionOpen && flatItems.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIndex((idx) => (idx + 1) % flatItems.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex((idx) => (idx - 1 + flatItems.length) % flatItems.length)
        return
      }
      if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') {
        e.preventDefault()
        handleSelectMention(flatItems[activeIndex])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setMentionTrigger(null)
        return
      }
    } else if (mentionOpen && e.key === 'Escape') {
      e.preventDefault()
      setMentionTrigger(null)
      return
    }

    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      void handleSubmit()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      void handleSubmit()
    }
  }

  const canSend = !busy && (text.trim().length > 0 || chips.length > 0)
  const agentTag = pane?.agent?.kind || null
  const nowTs = Date.now()
  let flatIdx = -1

  return (
    <form
      ref={containerRef}
      className={`dsh-fleet-smart-composer ${compact ? 'dsh-fleet-smart-composer--compact' : ''}`}
      onSubmit={handleSubmit}
    >
      {/* Real-time `@` Fuzzy Autocomplete Popover */}
      {mentionOpen && (
        <div
          className="dsh-fleet-mention-menu"
          role="listbox"
          aria-label="引用补全菜单"
        >
          {groupedSections.length === 0 ? (
            <div className="dsh-fleet-mention-empty">
              {filesLoading ? '正在搜索工作区文件…' : `未找到匹配 "@${mentionQuery}" 的上下文、文件或 Agent`}
            </div>
          ) : (
            groupedSections.map((sec) => (
              <div key={sec.key} className="dsh-fleet-mention-section">
                <div className="dsh-fleet-mention-group">
                  {sec.label}
                  {sec.key === 'files' && filesLoading ? ' · 搜索中…' : ''}
                </div>
                {sec.items.map((item) => {
                  flatIdx += 1
                  const itemIndex = flatIdx
                  const isActive = itemIndex === activeIndex
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`dsh-fleet-mention-item ${isActive ? 'dsh-fleet-mention-item--active' : ''}`}
                      onMouseEnter={() => setActiveIndex(itemIndex)}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        handleSelectMention(item)
                      }}
                    >
                      <span className="dsh-fleet-mention-item-lead">
                        {item.kind === 'agent' ? (
                          <span className={dotClassFor(item.paneObj, nowTs)} />
                        ) : (
                          <span className="dsh-fleet-mention-icon">{renderItemIcon(item.kind)}</span>
                        )}
                        <span className={`dsh-fleet-mention-label ${item.kind === 'file' ? 'dsh-fleet-mention-label--mono' : ''}`}>
                          {item.label}
                        </span>
                      </span>
                      <span className="dsh-fleet-mention-meta">
                        {item.kind === 'file' && item.modified && (
                          <span className="dsh-fleet-pill dsh-fleet-pill--stale">已修改</span>
                        )}
                        {item.kind !== 'file' && (
                          <span>{item.isBot ? `${item.title} · Bot` : item.title}</span>
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>
      )}

      {/* Removable Context Chip Strip */}
      {chips.length > 0 && (
        <div className="dsh-fleet-composer-chips">
          {chips.map((chip) => (
            <span
              key={chip.id}
              className={`dsh-fleet-composer-chip-tag ${chip.kind === 'file' ? 'dsh-fleet-composer-chip-tag--mono' : ''}`}
            >
              <span className="dsh-fleet-composer-chip-icon">{renderItemIcon(chip.kind)}</span>
              <span className="dsh-fleet-composer-chip-text">{chip.label}</span>
              {chip.modified && (
                <span className="dsh-fleet-composer-chip-mod">M</span>
              )}
              <button
                type="button"
                aria-label={`移除 ${chip.label}`}
                onClick={() => handleRemoveChip(chip.id)}
              >
                <IconClose size={11} />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Auto-growing Borderless Textarea (1:1 DSH InputBar rhythm) */}
      <textarea
        ref={textareaRef}
        className="dsh-fleet-composer-textarea"
        value={text}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onClick={(e) => updateMentionFromInput(e.target.value, e.target.selectionStart ?? e.target.value.length)}
        placeholder="发消息或输入 @ 引用 Diff、文件、Agent…"
        rows={1}
        disabled={busy}
        aria-label="向 Agent 发送指令"
      />

      {/* DSH Native Bottom Toolbar: Circular `@` Left + Circular Blue `↑` Right */}
      <div className="dsh-fleet-composer-bar">
        <div className="dsh-fleet-composer-left">
          <button
            type="button"
            className={`dsh-fleet-composer-circle-btn ${mentionOpen ? 'dsh-fleet-composer-circle-btn--active' : ''}`}
            disabled={busy}
            onClick={handleTriggerAtButton}
            title="引用 @diff / @checks / 文件 / Agent"
            aria-label="引用上下文、文件或 Agent"
          >
            <IconAt size={14} />
          </button>
          {agentTag && (
            <span className="dsh-fleet-composer-meta">{agentTag}</span>
          )}
        </div>

        <div className="dsh-fleet-composer-right">
          <button
            type="submit"
            className="dsh-fleet-send-circle"
            disabled={!canSend}
            data-sending={busy ? '' : undefined}
            aria-label={busy ? '发送中' : '发送消息'}
            title="发送 (Enter / ⌘↵)"
          >
            {busy ? (
              <IconSpinner size={14} className="dsh-fleet-spin" />
            ) : (
              <IconArrowUp size={15} />
            )}
          </button>
        </div>
      </div>
    </form>
  )
}
