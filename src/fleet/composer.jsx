/**
 * DSH-native SmartComposer V5 matching DSH's `InputBar` design language 1:1:
 *  - Elevated rounded panel (`--dsw-radius-panel`, `--dsw-specific-input-major`, `--dsw-elevation-soft`)
 *  - Auto-growing borderless textarea (1..6 rows, Enter to send, Shift+Enter newline, Cmd/Ctrl+Enter also sends)
 *  - `/` slash command palette (Fleet instant controls + Agent-kind native commands)
 *  - Upgraded `@` mention autocomplete (`@diff`, `@git`, `@worktree`, `@checks`, `@context`,
 *    ranked workspace files with dimmed dir + bold filename + modified dot, and `AgentGlyph` fleet agents/bots)
 *  - DSH 2-step `Backspace` chip deletion (1st press arms last chip, 2nd press deletes)
 *  - Smart Paste Folding (`>= 8` lines or `>= 600` chars -> expandable/removable `paste` chip)
 *  - Working-state circular `<IconStop />` interrupt button beside circular Send button
 *  - Zero secondary action clutter (NO `转交` / `接着问` buttons in composer)
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  buildExpandedPrompt,
  detectMentionTrigger,
  detectSlashTrigger,
  filterSlashCommands,
  fuzzyMatchFields,
  rankMentionFiles,
  shouldFoldPaste,
  summarizePaste,
} from './composer-helpers.js'
import {
  AgentGlyph,
  IconArrowUp,
  IconAt,
  IconCheck,
  IconClose,
  IconContext,
  IconDiff,
  IconFile,
  IconGitCommit,
  IconSlash,
  IconSpinner,
  IconStop,
  IconWorktree,
} from './icons.jsx'
import { dotClassFor } from './roster.jsx'

export { buildExpandedPrompt, detectMentionTrigger, detectSlashTrigger }

const CONTEXT_MENTION_ITEMS = [
  {
    id: 'ctx:diff',
    group: 'context',
    kind: 'diff',
    label: '@diff',
    title: '当前未提交 Diff 摘要',
  },
  {
    id: 'ctx:git',
    group: 'context',
    kind: 'git',
    label: '@git',
    title: '当前分支、最近提交与变更状态',
  },
  {
    id: 'ctx:worktree',
    group: 'context',
    kind: 'worktree',
    label: '@worktree',
    title: '仓库全部 Worktree 状态',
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

const SLASH_GROUP_LABELS = {
  fleet: '舰队控制',
  native: 'Agent 指令',
}

function renderItemIcon(kind) {
  if (kind === 'diff') return <IconDiff size={13} />
  if (kind === 'git') return <IconGitCommit size={13} />
  if (kind === 'worktree') return <IconWorktree size={13} />
  if (kind === 'checks') return <IconCheck size={13} />
  if (kind === 'context' || kind === 'paste') return <IconContext size={13} />
  return <IconFile size={13} />
}

export function SmartComposer({
  pane,
  panes = [],
  framesData,
  onSend,
  onFleetCommand = null,
  onInterrupt = null,
  sending = false,
  compact = false,
  baseUrl = '',
}) {
  const [text, setText] = useState('')
  const [chips, setChips] = useState([])
  const [armedChipIndex, setArmedChipIndex] = useState(null)
  const [expandedPasteId, setExpandedPasteId] = useState(null)
  const [mentionTrigger, setMentionTrigger] = useState(null) // { start, end, query }
  const [slashTrigger, setSlashTrigger] = useState(null) // { start, end, query }
  const [activeIndex, setActiveIndex] = useState(0)
  const [rawFiles, setRawFiles] = useState([])
  const [filesLoading, setFilesLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const textareaRef = useRef(null)
  const containerRef = useRef(null)
  const pasteSeqRef = useRef(1)

  const paneId = pane?.id ?? ''
  const agentKind = pane?.agent?.kind ?? null
  const isRemotePane = Boolean(pane?.isRemote || (typeof paneId === 'string' && paneId.startsWith('m:')))
  const isBotPane = typeof paneId === 'string' && paneId.startsWith('bot:')
  const busy = Boolean(sending || submitting)

  // Reset ephemeral state and chips when switching panes
  useEffect(() => {
    setChips([])
    setArmedChipIndex(null)
    setExpandedPasteId(null)
    setMentionTrigger(null)
    setSlashTrigger(null)
    setActiveIndex(0)
    setRawFiles([])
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

  const slashOpen = slashTrigger !== null
  const mentionOpen = !slashOpen && mentionTrigger !== null
  const popoverOpen = slashOpen || mentionOpen

  // Close mention/slash popover on outside click
  useEffect(() => {
    if (!popoverOpen) return undefined
    const doc = globalThis.document
    if (!doc) return undefined
    const onPointerDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setMentionTrigger(null)
        setSlashTrigger(null)
      }
    }
    doc.addEventListener('pointerdown', onPointerDown)
    return () => doc.removeEventListener('pointerdown', onPointerDown)
  }, [popoverOpen])

  // Debounced workspace files fetch when mention menu is open
  const mentionQuery = mentionTrigger?.query ?? ''

  useEffect(() => {
    if (!mentionOpen || !paneId) return undefined
    const fetchFn = globalThis.fetch
    if (typeof fetchFn !== 'function') {
      setRawFiles([])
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
          setRawFiles([])
        } else {
          setRawFiles(json.files)
        }
      } catch {
        setRawFiles([])
      } finally {
        setFilesLoading(false)
      }
    }, 110)

    return () => {
      clearTimeout(timer)
      controller?.abort()
    }
  }, [mentionOpen, mentionQuery, paneId, baseUrl])

  // Build grouped slash candidates (deduplicate native commands already covered by fleet group)
  const slashQuery = slashTrigger?.query ?? ''
  const { slashFlatItems, slashSections } = useMemo(() => {
    if (!slashOpen) return { slashFlatItems: [], slashSections: [] }
    const { fleet, native } = filterSlashCommands(agentKind, slashQuery)
    const fleetCmds = new Set(fleet.map((item) => item.cmd))
    const uniqueNative = native.filter((item) => !fleetCmds.has(item.cmd))
    const sections = []
    if (fleet.length > 0) sections.push({ key: 'fleet', label: SLASH_GROUP_LABELS.fleet, items: fleet })
    if (uniqueNative.length > 0) sections.push({ key: 'native', label: SLASH_GROUP_LABELS.native, items: uniqueNative })
    const flat = []
    for (const sec of sections) {
      for (const item of sec.items) flat.push(item)
    }
    return { slashFlatItems: flat, slashSections: sections }
  }, [slashOpen, agentKind, slashQuery])

  // Build grouped mention candidates
  const { mentionFlatItems, mentionSections } = useMemo(() => {
    if (!mentionOpen) return { mentionFlatItems: [], mentionSections: [] }

    const q = mentionQuery
    const ctxMatches = CONTEXT_MENTION_ITEMS.filter((item) => fuzzyMatchFields(q, item.label, item.title))
    const rankedFiles = rankMentionFiles(rawFiles, q).slice(0, 12).map((rf) => ({
      id: `file:${rf.path}`,
      group: 'files',
      kind: 'file',
      path: rf.path,
      dir: rf.dir,
      name: rf.name,
      modified: rf.modified,
      label: `@${rf.path}`,
      title: rf.path,
    }))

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
          agentKind: p.agent?.kind || 'agent',
          status: p.status,
          summary: p.summary || '',
          label: `@${name}`,
          title: p.agent?.kind || 'agent',
          isBot: p.id.startsWith('bot:'),
          isRemote: Boolean(p.isRemote || p.id.startsWith('m:')),
        }
      })
      .filter((item) => fuzzyMatchFields(q, item.label, item.title, item.paneId))

    const sections = []
    if (ctxMatches.length > 0) sections.push({ key: 'context', label: GROUP_LABELS.context, items: ctxMatches })
    if (rankedFiles.length > 0) sections.push({ key: 'files', label: GROUP_LABELS.files, items: rankedFiles })
    if (agentMatches.length > 0) sections.push({ key: 'agents', label: GROUP_LABELS.agents, items: agentMatches })

    const flat = []
    for (const sec of sections) {
      for (const item of sec.items) flat.push(item)
    }
    return { mentionFlatItems: flat, mentionSections: sections }
  }, [mentionOpen, mentionQuery, rawFiles, panes, paneId])

  const activeFlatItems = slashOpen ? slashFlatItems : mentionFlatItems

  useEffect(() => {
    if (activeFlatItems.length === 0) {
      setActiveIndex(0)
    } else if (activeIndex >= activeFlatItems.length) {
      setActiveIndex(0)
    }
  }, [activeFlatItems.length, activeIndex])

  function updateTriggersFromInput(nextVal, cursorPos) {
    const nextSlash = detectSlashTrigger(nextVal, cursorPos)
    if (nextSlash) {
      setSlashTrigger(nextSlash)
      setMentionTrigger(null)
      setActiveIndex(0)
      return
    }
    setSlashTrigger(null)
    const nextMention = detectMentionTrigger(nextVal, cursorPos)
    setMentionTrigger(nextMention)
    if (nextMention) setActiveIndex(0)
  }

  function handleChange(e) {
    const nextVal = e.target.value
    setText(nextVal)
    setArmedChipIndex(null)
    updateTriggersFromInput(nextVal, e.target.selectionStart ?? nextVal.length)
  }

  function focusCursor(pos) {
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el) {
        el.focus()
        try { el.setSelectionRange(pos, pos) } catch { /* ignore */ }
      }
    })
  }

  function handleSelectSlash(item) {
    if (!item) return
    const trigger = slashTrigger
    setSlashTrigger(null)
    setArmedChipIndex(null)

    if (item.group === 'fleet') {
      let nextText = text
      let nextCursor = 0
      if (trigger) {
        const before = text.slice(0, trigger.start)
        const after = text.slice(trigger.end)
        nextText = `${before}${after}`.replace(/^\s+/, (m) => (before === '' ? '' : m))
        nextCursor = Math.min(before.length, nextText.length)
      }
      setText(nextText)
      if (typeof onFleetCommand === 'function') {
        onFleetCommand(item.cmd, item)
      } else if (item.cmd === 'interrupt' && typeof onInterrupt === 'function') {
        onInterrupt()
      } else if (item.cmd === 'compact') {
        const inserted = `/${item.cmd} `
        setText(inserted)
        focusCursor(inserted.length)
        return
      }
      focusCursor(nextCursor)
      return
    }

    // Native agent command: insert `/cmd ` at trigger position
    const insert = `/${item.cmd} `
    if (trigger) {
      const before = text.slice(0, trigger.start)
      const after = text.slice(trigger.end)
      const nextText = `${before}${insert}${after.replace(/^ /, '')}`
      const nextCursor = before.length + insert.length
      setText(nextText)
      focusCursor(nextCursor)
    } else {
      const nextText = `${insert}${text}`
      setText(nextText)
      focusCursor(insert.length)
    }
  }

  function handleSelectMention(item) {
    if (!item) return
    setArmedChipIndex(null)
    setChips((prev) => (prev.some((c) => c.id === item.id) ? prev : [...prev, item]))

    // Eagerly enrich `@worktree` chip count when backend is reachable
    if (item.kind === 'worktree' && paneId && typeof globalThis.fetch === 'function') {
      void globalThis.fetch(`${baseUrl}/plugin/fleet/worktrees?pane=${encodeURIComponent(paneId)}`)
        .then((res) => (res.ok ? res.json().catch(() => null) : null))
        .then((json) => {
          if (!json?.ok || !Array.isArray(json.worktrees)) return
          setChips((prev) => prev.map((c) => (
            c.id === item.id
              ? { ...c, worktrees: json.worktrees, label: `@worktree (${json.worktrees.length})` }
              : c
          )))
        })
        .catch(() => {})
    }

    if (mentionTrigger) {
      const before = text.slice(0, mentionTrigger.start)
      const after = text.slice(mentionTrigger.end)
      const nextText = `${before}${after}`.replace(/^\s+/, (m) => (before === '' ? '' : m))
      setText(nextText)
      setMentionTrigger(null)
      focusCursor(Math.min(before.length, nextText.length))
    } else {
      setMentionTrigger(null)
      textareaRef.current?.focus()
    }
  }

  function handleRemoveChip(chipId) {
    setChips((prev) => prev.filter((c) => c.id !== chipId))
    setArmedChipIndex(null)
    if (expandedPasteId === chipId) setExpandedPasteId(null)
    textareaRef.current?.focus()
  }

  function handleExpandPasteInline(chip) {
    if (!chip || chip.kind !== 'paste') return
    const pasted = String(chip.text ?? '')
    const el = textareaRef.current
    const start = el?.selectionStart ?? text.length
    const end = el?.selectionEnd ?? text.length
    const sepBefore = start > 0 && text[start - 1] !== '\n' ? '\n' : ''
    const nextText = `${text.slice(0, start)}${sepBefore}${pasted}${text.slice(end)}`
    const nextCursor = start + sepBefore.length + pasted.length
    setText(nextText)
    setChips((prev) => prev.filter((c) => c.id !== chip.id))
    setExpandedPasteId(null)
    setArmedChipIndex(null)
    focusCursor(nextCursor)
  }

  function handlePaste(e) {
    const pasted = e.clipboardData?.getData('text/plain') ?? ''
    if (!pasted || !shouldFoldPaste(pasted)) return
    e.preventDefault()
    const summary = summarizePaste(pasted)
    const chipId = `paste:${Date.now()}:${pasteSeqRef.current++}`
    const chip = {
      id: chipId,
      group: 'paste',
      kind: 'paste',
      label: `粘贴片段 · ${summary.lines} 行`,
      lines: summary.lines,
      chars: summary.chars,
      preview: summary.preview,
      text: pasted,
    }
    setChips((prev) => [...prev, chip])
    setArmedChipIndex(null)
  }

  function handleTriggerAtButton() {
    const el = textareaRef.current
    if (!el) return
    setArmedChipIndex(null)
    const start = el.selectionStart ?? text.length
    const end = el.selectionEnd ?? text.length
    const needsSpace = start > 0 && !/\s/.test(text[start - 1])
    const insert = needsSpace ? ' @' : '@'
    const nextText = `${text.slice(0, start)}${insert}${text.slice(end)}`
    const nextCursor = start + insert.length
    setText(nextText)
    updateTriggersFromInput(nextText, nextCursor)
    focusCursor(nextCursor)
  }

  function handleTriggerSlashButton() {
    const el = textareaRef.current
    if (!el) return
    setArmedChipIndex(null)
    if (slashOpen) {
      setSlashTrigger(null)
      el.focus()
      return
    }
    if (text.trim().length === 0) {
      setText('/')
      updateTriggersFromInput('/', 1)
      focusCursor(1)
      return
    }
    const start = el.selectionStart ?? text.length
    const before = text.slice(0, start)
    const lineStart = before.lastIndexOf('\n') + 1
    const lineEmptyBefore = before.slice(lineStart).trim() === ''
    const insert = lineEmptyBefore ? '/' : '\n/'
    const nextText = `${text.slice(0, start)}${insert}${text.slice(el.selectionEnd ?? start)}`
    const nextCursor = start + insert.length
    setText(nextText)
    updateTriggersFromInput(nextText, nextCursor)
    focusCursor(nextCursor)
  }

  async function handleSubmit(e) {
    e?.preventDefault()
    if (busy) return
    const hasContent = text.trim().length > 0 || chips.length > 0
    if (!hasContent) return
    setSubmitting(true)
    setMentionTrigger(null)
    setSlashTrigger(null)
    setArmedChipIndex(null)
    setExpandedPasteId(null)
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

    // Popover keyboard navigation (`/` slash or `@` mention)
    if (popoverOpen && activeFlatItems.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIndex((idx) => (idx + 1) % activeFlatItems.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex((idx) => (idx - 1 + activeFlatItems.length) % activeFlatItems.length)
        return
      }
      if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') {
        e.preventDefault()
        const picked = activeFlatItems[activeIndex]
        if (slashOpen) handleSelectSlash(picked)
        else handleSelectMention(picked)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setMentionTrigger(null)
        setSlashTrigger(null)
        return
      }
    } else if (popoverOpen && e.key === 'Escape') {
      e.preventDefault()
      setMentionTrigger(null)
      setSlashTrigger(null)
      return
    }

    // DSH 2-step Backspace chip deletion when caret is at offset 0
    if (
      e.key === 'Backspace'
      && !e.metaKey
      && !e.ctrlKey
      && !e.altKey
      && !e.shiftKey
      && chips.length > 0
    ) {
      const selStart = e.target?.selectionStart ?? 0
      const selEnd = e.target?.selectionEnd ?? 0
      if (selStart === 0 && selEnd === 0) {
        e.preventDefault()
        const lastIdx = chips.length - 1
        if (armedChipIndex === lastIdx) {
          const removed = chips[lastIdx]
          setChips((prev) => prev.slice(0, -1))
          setArmedChipIndex(null)
          if (removed && expandedPasteId === removed.id) setExpandedPasteId(null)
        } else {
          setArmedChipIndex(lastIdx)
        }
        return
      }
    }

    // Any non-Backspace key disarms pending chip deletion
    if (armedChipIndex !== null) {
      setArmedChipIndex(null)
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
  const showInterruptBtn = pane?.status === 'working' && typeof onInterrupt === 'function'
  const expandedPasteChip = expandedPasteId ? chips.find((c) => c.id === expandedPasteId && c.kind === 'paste') : null
  const nowTs = Date.now()
  let flatIdx = -1

  return (
    <form
      ref={containerRef}
      className={`dsh-fleet-smart-composer ${compact ? 'dsh-fleet-smart-composer--compact' : ''}`}
      onSubmit={handleSubmit}
    >
      {/* `/` Slash Command Palette Popover */}
      {slashOpen && (
        <div
          className="dsh-fleet-mention-menu dsh-fleet-slash-menu"
          role="listbox"
          aria-label="斜杠命令菜单"
        >
          {slashSections.length === 0 ? (
            <div className="dsh-fleet-mention-empty">
              未找到匹配 &quot;/{slashQuery}&quot; 的命令
            </div>
          ) : (
            slashSections.map((sec) => (
              <div key={sec.key} className="dsh-fleet-mention-section">
                <div className="dsh-fleet-mention-group">{sec.label}</div>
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
                        handleSelectSlash(item)
                      }}
                    >
                      <span className="dsh-fleet-mention-item-lead">
                        <span className="dsh-fleet-mention-icon">
                          <IconSlash size={12} />
                        </span>
                        <span className="dsh-fleet-mention-label dsh-fleet-mention-label--mono">
                          {item.label}
                        </span>
                      </span>
                      <span className="dsh-fleet-mention-meta">
                        <span>{item.description}</span>
                      </span>
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>
      )}

      {/* Real-time `@` Fuzzy Autocomplete Popover */}
      {mentionOpen && (
        <div
          className="dsh-fleet-mention-menu"
          role="listbox"
          aria-label="引用补全菜单"
        >
          {mentionSections.length === 0 ? (
            <div className="dsh-fleet-mention-empty">
              {filesLoading ? '正在搜索工作区文件…' : `未找到匹配 "@${mentionQuery}" 的上下文、文件或 Agent`}
            </div>
          ) : (
            mentionSections.map((sec) => (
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
                          <>
                            <AgentGlyph
                              kind={item.agentKind}
                              isBot={item.isBot}
                              isRemote={item.isRemote}
                              size={14}
                            />
                            <span className={dotClassFor(item.paneObj, nowTs)} />
                          </>
                        ) : (
                          <span className="dsh-fleet-mention-icon">{renderItemIcon(item.kind)}</span>
                        )}

                        {item.kind === 'file' ? (
                          <span className="dsh-fleet-mention-label dsh-fleet-mention-label--mono">
                            {item.dir && (
                              <span className="dsh-fleet-mention-file-dir">{item.dir}/</span>
                            )}
                            <span className="dsh-fleet-mention-file-name">{item.name}</span>
                          </span>
                        ) : (
                          <span className="dsh-fleet-mention-label">{item.label}</span>
                        )}
                      </span>
                      <span className="dsh-fleet-mention-meta">
                        {item.kind === 'file' && item.modified && (
                          <span
                            className="dsh-fleet-mention-mod-dot"
                            title="工作区已修改"
                            aria-label="已修改"
                          />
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

      {/* Removable Context & Folded Paste Chip Strip */}
      {chips.length > 0 && (
        <div className="dsh-fleet-composer-chips">
          {chips.map((chip, idx) => {
            const isArmed = idx === armedChipIndex
            const isPaste = chip.kind === 'paste'
            return (
              <span
                key={chip.id}
                data-armed={isArmed ? 'true' : undefined}
                className={[
                  'dsh-fleet-composer-chip-tag',
                  chip.kind === 'file' ? 'dsh-fleet-composer-chip-tag--mono' : '',
                  isPaste ? 'dsh-fleet-composer-chip-tag--paste' : '',
                  isArmed ? 'dsh-fleet-composer-chip-tag--armed' : '',
                ].filter(Boolean).join(' ')}
              >
                <span className="dsh-fleet-composer-chip-icon">
                  {chip.kind === 'agent' ? (
                    <AgentGlyph kind={chip.agentKind} isBot={chip.isBot} isRemote={chip.isRemote} size={12} />
                  ) : (
                    renderItemIcon(chip.kind)
                  )}
                </span>
                {isPaste ? (
                  <button
                    type="button"
                    className="dsh-fleet-composer-chip-toggle"
                    onClick={() => setExpandedPasteId((cur) => (cur === chip.id ? null : chip.id))}
                    title={chip.preview || '点击预览粘贴片段'}
                  >
                    <span className="dsh-fleet-composer-chip-text">{chip.label}</span>
                  </button>
                ) : (
                  <span className="dsh-fleet-composer-chip-text">{chip.label}</span>
                )}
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
            )
          })}
        </div>
      )}

      {/* Collapsible Folded Paste Preview Drawer */}
      {expandedPasteChip && (
        <div className="dsh-fleet-paste-preview">
          <div className="dsh-fleet-paste-preview-head">
            <span className="dsh-fleet-num">
              {expandedPasteChip.lines} 行 · {expandedPasteChip.chars} 字符
            </span>
            <div className="dsh-fleet-paste-preview-actions">
              <button
                type="button"
                className="dsh-fleet-ghost-btn"
                onClick={() => handleExpandPasteInline(expandedPasteChip)}
              >
                展开到输入框
              </button>
              <button
                type="button"
                className="dsh-fleet-ghost-btn"
                onClick={() => setExpandedPasteId(null)}
                aria-label="收起粘贴预览"
              >
                <IconClose size={12} />
              </button>
            </div>
          </div>
          <pre className="dsh-fleet-paste-preview-body">
            {expandedPasteChip.text.slice(0, 1200)}
            {expandedPasteChip.text.length > 1200 ? '\n…（已截断预览，发送时包含完整内容）' : ''}
          </pre>
        </div>
      )}

      {/* Auto-growing Borderless Textarea (1:1 DSH InputBar rhythm) */}
      <textarea
        ref={textareaRef}
        className="dsh-fleet-composer-textarea"
        value={text}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onClick={(e) => {
          setArmedChipIndex(null)
          updateTriggersFromInput(e.target.value, e.target.selectionStart ?? e.target.value.length)
        }}
        placeholder="发消息，输入 / 执行命令，或输入 @ 引用 Diff、Git、文件、Agent…"
        rows={1}
        disabled={busy}
        aria-label="向 Agent 发送指令"
      />

      {/* DSH Native Bottom Toolbar: Circular `/` & `@` Left + Stop & Blue `↑` Right */}
      <div className="dsh-fleet-composer-bar">
        <div className="dsh-fleet-composer-left">
          <button
            type="button"
            className={`dsh-fleet-composer-circle-btn ${slashOpen ? 'dsh-fleet-composer-circle-btn--active' : ''}`}
            disabled={busy}
            onClick={handleTriggerSlashButton}
            title="斜杠命令 (/diff /tui /checks /plan …)"
            aria-label="打开斜杠命令菜单"
          >
            <IconSlash size={14} />
          </button>
          <button
            type="button"
            className={`dsh-fleet-composer-circle-btn ${mentionOpen ? 'dsh-fleet-composer-circle-btn--active' : ''}`}
            disabled={busy}
            onClick={handleTriggerAtButton}
            title="引用 @diff / @git / @worktree / @checks / 文件 / Agent"
            aria-label="引用上下文、文件或 Agent"
          >
            <IconAt size={14} />
          </button>
          {agentKind && (
            <span className="dsh-fleet-composer-meta">
              <AgentGlyph kind={agentKind} isBot={isBotPane} isRemote={isRemotePane} size={13} />
              <span>{agentKind}</span>
            </span>
          )}
        </div>

        <div className="dsh-fleet-composer-right">
          {showInterruptBtn && (
            <button
              type="button"
              className="dsh-fleet-stop-circle"
              disabled={busy}
              onClick={() => onInterrupt()}
              aria-label="中断当前任务"
              title="中断当前执行 (/interrupt)"
            >
              <IconStop size={13} />
            </button>
          )}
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
