import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DshTooltip } from '../dsh-bridge.jsx'
import { ImReferenceChip } from './im-attachment-cards.jsx'
import {
  IconArrowUp,
  IconAt,
  IconCheckCircle,
  IconClose,
  IconCommand,
  IconDiff,
  IconFile,
  IconGitCommit,
  IconLink,
  IconSparkles,
  IconWebhook,
} from '../../fleet/icons.jsx'

function ImTip({ label, children }) {
  if (!label) return children
  return (
    <DshTooltip content={label} fallback={children}>
      {children}
    </DshTooltip>
  )
}

export function parseTriggerAtCursor(text, cursor = null) {
  const str = String(text ?? '')
  const pos = cursor == null ? str.length : Math.max(0, Math.min(str.length, Number(cursor) || 0))
  const before = str.slice(0, pos)

  let i = before.length - 1
  while (i >= 0 && !/\s/.test(before[i])) {
    const ch = before[i]
    if (ch === '@' || ch === '#' || ch === '/') {
      const prev = i > 0 ? before[i - 1] : ''
      const boundaryOk = i === 0 || /[\s(,，(（\[]/.test(prev)
      if (!boundaryOk) return null
      if (ch === '/' && before.slice(0, i).trim().length > 0 && !before.slice(0, i).endsWith('\n')) {
        return null
      }
      return {
        trigger: ch,
        query: before.slice(i + 1),
        start: i,
        end: pos,
      }
    }
    i -= 1
  }
  return null
}

export function extractMentionsFromText(text, candidates = {}) {
  const str = String(text ?? '')
  if (!str) return []
  const members = Array.isArray(candidates.members) ? candidates.members : []
  const bots = Array.isArray(candidates.bots) ? candidates.bots : []
  const files = Array.isArray(candidates.files) ? candidates.files : []
  const tasks = Array.isArray(candidates.tasks) ? candidates.tasks : []
  const checkpoints = Array.isArray(candidates.checkpoints) ? candidates.checkpoints : []

  const found = []
  const seen = new Set()
  const add = (entry) => {
    const key = `${entry.kind}:${entry.id}`
    if (seen.has(key)) return
    seen.add(key)
    found.push(entry)
  }

  if (/(?:^|\s)(?:@all|@所有人)(?=$|\s|[,，.。!！?？])/.test(str)) {
    add({ kind: 'all', id: 'all', label: '所有人' })
  }

  const atMatches = str.match(/@(?:bot:)?[\w./\-\u4e00-\u9fa5]+/g) || []
  for (const raw of atMatches) {
    const lower = raw.toLowerCase()
    if (lower === '@all' || raw === '@所有人') continue
    if (lower.startsWith('@bot:')) {
      const token = raw.slice(5)
      const bot = bots.find((b) =>
        String(b.id || '').toLowerCase() === token.toLowerCase()
        || String(b.name || '').toLowerCase() === token.toLowerCase(),
      )
      add({
        kind: 'bot',
        id: bot?.id || token,
        label: bot?.name || token,
        meta: bot?.status || 'bot',
      })
      continue
    }
    const token = raw.slice(1)
    const tokenLower = token.toLowerCase()
    const member = members.find((m) =>
      String(m.id || '').toLowerCase() === tokenLower
      || String(m.name || '').toLowerCase() === tokenLower
      || String(m.label || '').toLowerCase() === tokenLower,
    )
    if (member) {
      add({
        kind: 'member',
        id: member.id || member.name,
        label: member.name || member.label || member.id,
        meta: member.runtime || member.role || '',
      })
      continue
    }
    const bot = bots.find((b) =>
      String(b.id || '').toLowerCase() === tokenLower
      || String(b.name || '').toLowerCase() === tokenLower,
    )
    if (bot) {
      add({
        kind: 'bot',
        id: bot.id || bot.name,
        label: bot.name || bot.id,
        meta: bot.status || 'bot',
      })
      continue
    }
    const file = files.find((f) => {
      const fp = String(typeof f === 'string' ? f : f.path || f.name || '')
      return fp.toLowerCase() === tokenLower || fp.split('/').pop()?.toLowerCase() === tokenLower
    })
    if (file) {
      const fp = typeof file === 'string' ? file : file.path || file.name
      add({
        kind: 'file',
        id: fp,
        label: fp,
      })
    }
  }

  const hashMatches = str.match(/#[\w\-\u4e00-\u9fa5]+/g) || []
  for (const raw of hashMatches) {
    const token = raw.slice(1)
    const tokenLower = token.toLowerCase()
    const task = tasks.find((t) =>
      String(t.id || '').toLowerCase() === tokenLower
      || String(t.code || '').toLowerCase() === tokenLower,
    )
    if (task) {
      add({
        kind: 'task',
        id: task.id || token,
        label: task.title ? `${task.id} ${task.title}` : String(task.id || token),
        meta: task.status || '',
      })
      continue
    }
    const cp = checkpoints.find((c) =>
      String(c.id || '').toLowerCase() === tokenLower,
    )
    if (cp) {
      add({
        kind: 'checkpoint',
        id: cp.id || token,
        label: cp.label ? `${cp.id} ${cp.label}` : String(cp.id || token),
        meta: cp.branch || '',
      })
    }
  }

  return found
}

function buildPopupGroups(triggerInfo, candidates) {
  if (!triggerInfo) return []
  const q = String(triggerInfo.query || '').trim().toLowerCase()
  const match = (s) => !q || String(s || '').toLowerCase().includes(q)
  const groups = []

  if (triggerInfo.trigger === '@') {
    if (candidates.includeAll !== false && (match('all') || match('所有人'))) {
      groups.push({
        group: '广播',
        items: [{
          kind: 'all',
          id: 'all',
          label: '所有人',
          insertText: '@所有人 ',
          meta: '全队广播',
        }],
      })
    }

    const memItems = (candidates.members || [])
      .filter((m) => match(m.name || m.label || m.id) || match(m.role) || match(m.runtime))
      .slice(0, 8)
      .map((m) => ({
        kind: 'member',
        id: m.id || m.name,
        label: m.name || m.label || m.id,
        insertText: `@${m.name || m.id} `,
        meta: [m.runtime, m.role].filter(Boolean).join(' · '),
        status: m.status || '',
      }))
    if (memItems.length > 0) groups.push({ group: '编队成员', items: memItems })

    const botItems = (candidates.bots || [])
      .filter((b) => match(b.name || b.id) || match(b.description))
      .slice(0, 6)
      .map((b) => ({
        kind: 'bot',
        id: b.id || b.name,
        label: `bot:${b.name || b.id}`,
        insertText: `@bot:${b.name || b.id} `,
        meta: b.description || b.status || '外部 Bot',
        status: b.status || '',
      }))
    if (botItems.length > 0) groups.push({ group: '外部 Bots', items: botItems })

    const fileItems = (candidates.files || [])
      .map((f) => (typeof f === 'string' ? { path: f, name: f.split('/').pop() } : f))
      .filter((f) => match(f.path || f.name))
      .slice(0, 8)
      .map((f) => ({
        kind: 'file',
        id: f.path || f.name,
        label: f.name || String(f.path || '').split('/').pop(),
        insertText: `@${f.path || f.name} `,
        meta: f.path || '',
        raw: f,
      }))
    if (fileItems.length > 0) groups.push({ group: '工作区文件', items: fileItems })
  } else if (triggerInfo.trigger === '#') {
    const taskItems = (candidates.tasks || [])
      .filter((t) => match(t.id) || match(t.title) || match(t.status))
      .slice(0, 8)
      .map((t) => ({
        kind: 'task',
        id: t.id,
        label: `${t.id} ${t.title || ''}`.trim(),
        insertText: `#${t.id} `,
        meta: t.status || '',
        raw: t,
      }))
    if (taskItems.length > 0) groups.push({ group: '共享任务', items: taskItems })

    const cpItems = (candidates.checkpoints || [])
      .filter((c) => match(c.id) || match(c.label) || match(c.branch))
      .slice(0, 6)
      .map((c) => ({
        kind: 'checkpoint',
        id: c.id,
        label: `${c.id} ${c.label || ''}`.trim(),
        insertText: `#${c.id} `,
        meta: c.branch || '',
        raw: c,
      }))
    if (cpItems.length > 0) groups.push({ group: 'Git 快照', items: cpItems })
  } else if (triggerInfo.trigger === '/') {
    const cmdItems = (candidates.commands || [])
      .filter((c) => match(c.name) || match(c.description))
      .slice(0, 10)
      .map((c) => {
        const cleanName = String(c.name || '').replace(/^\//, '')
        return {
          kind: 'command',
          id: cleanName,
          label: `/${cleanName}`,
          insertText: `/${cleanName} `,
          meta: c.description || '',
          raw: c,
        }
      })
    if (cmdItems.length > 0) groups.push({ group: '快捷指令', items: cmdItems })
  }

  return groups
}

function PopupItemIcon({ kind }) {
  if (kind === 'all') return <IconSparkles size={12} />
  if (kind === 'bot') return <IconWebhook size={12} />
  if (kind === 'file') return <IconFile size={12} />
  if (kind === 'task') return <IconCheckCircle size={12} />
  if (kind === 'checkpoint') return <IconGitCommit size={12} />
  if (kind === 'command') return <IconCommand size={12} />
  return <IconAt size={12} />
}

export function ImMentionComposer({
  value = undefined,
  defaultValue = '',
  onChange = null,
  onSend = null,
  placeholder = '输入消息，@ 提及成员/Bot/文件，# 关联任务/快照，/ 快捷指令',
  disabled = false,
  sending = false,
  compact = false,
  replyTo = null,
  onClearReply = null,
  threadParentId = null,
  pendingAttachments = undefined,
  onAttachmentsChange = null,
  members = [],
  bots = [],
  files = [],
  tasks = [],
  checkpoints = [],
  commands = [],
  includeAll = true,
  onPickFile = null,
  onAttachGitDiff = null,
  onPickTask = null,
  onPickCheckpoint = null,
  sendLabel = '发送',
}) {
  const isControlled = value !== undefined
  const [innerText, setInnerText] = useState(defaultValue)
  const text = isControlled ? String(value ?? '') : innerText

  const isAttControlled = pendingAttachments !== undefined
  const [innerAtts, setInnerAtts] = useState([])
  const attachments = isAttControlled ? (pendingAttachments || []) : innerAtts

  const [cursor, setCursor] = useState(text.length)
  const [activeIndex, setActiveIndex] = useState(0)
  const [popupDismissed, setPopupDismissed] = useState(false)
  const [attachMenuOpen, setAttachMenuOpen] = useState(false)
  const textareaRef = useRef(null)

  const setText = useCallback((nextText) => {
    if (!isControlled) setInnerText(nextText)
    onChange?.(nextText)
  }, [isControlled, onChange])

  const setAttachments = useCallback((updater) => {
    const next = typeof updater === 'function' ? updater(attachments) : updater
    if (!isAttControlled) setInnerAtts(next)
    onAttachmentsChange?.(next)
  }, [attachments, isAttControlled, onAttachmentsChange])

  const triggerInfo = useMemo(
    () => (popupDismissed ? null : parseTriggerAtCursor(text, cursor)),
    [text, cursor, popupDismissed],
  )

  const popupGroups = useMemo(
    () => buildPopupGroups(triggerInfo, { members, bots, files, tasks, checkpoints, commands, includeAll }),
    [triggerInfo, members, bots, files, tasks, checkpoints, commands, includeAll],
  )

  const flatItems = useMemo(
    () => popupGroups.flatMap((g) => g.items),
    [popupGroups],
  )

  const popupOpen = Boolean(triggerInfo && flatItems.length > 0)

  useEffect(() => {
    setActiveIndex(0)
  }, [triggerInfo?.trigger, triggerInfo?.query])

  useEffect(() => {
    const el = textareaRef.current
    if (!el || !el.style) return
    el.style.height = 'auto'
    const sh = Number(el.scrollHeight) || 36
    el.style.height = `${Math.max(36, Math.min(140, sh))}px`
  }, [text])

  const insertCandidate = useCallback((item) => {
    if (!triggerInfo || !item) return
    const nextText = `${text.slice(0, triggerInfo.start)}${item.insertText}${text.slice(triggerInfo.end)}`
    const nextPos = triggerInfo.start + item.insertText.length
    setText(nextText)
    setCursor(nextPos)
    setPopupDismissed(false)

    if (item.kind === 'file') {
      const fp = item.raw?.path || item.id
      setAttachments((prev) => (
        prev.some((a) => a.kind === 'file' && a.path === fp)
          ? prev
          : [...prev, { kind: 'file', id: fp, path: fp, title: item.label, subtitle: item.raw?.subtitle || '' }]
      ))
    } else if (item.kind === 'task') {
      setAttachments((prev) => (
        prev.some((a) => a.kind === 'task' && a.id === item.id)
          ? prev
          : [...prev, { kind: 'task', id: item.id, title: item.label, status: item.meta }]
      ))
    } else if (item.kind === 'checkpoint') {
      setAttachments((prev) => (
        prev.some((a) => a.kind === 'checkpoint' && a.id === item.id)
          ? prev
          : [...prev, { kind: 'checkpoint', id: item.id, title: item.label, subtitle: item.meta }]
      ))
    }

    const el = textareaRef.current
    if (el && typeof el.focus === 'function') {
      el.focus()
      if (typeof el.setSelectionRange === 'function') {
        el.setSelectionRange(nextPos, nextPos)
      }
    }
  }, [triggerInfo, text, setText, setAttachments])

  const handleSend = useCallback(() => {
    if (disabled || sending) return
    const trimmed = text.trim()
    if (!trimmed && attachments.length === 0) return
    const mentions = extractMentionsFromText(trimmed, { members, bots, files, tasks, checkpoints })
    const cmdMatch = trimmed.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/)
    const command = cmdMatch ? { name: cmdMatch[1], args: (cmdMatch[2] || '').trim() } : null

    onSend?.({
      text: trimmed,
      mentions,
      attachments,
      replyTo: replyTo || null,
      threadParentId: threadParentId || null,
      command,
    })

    setText('')
    setCursor(0)
    setAttachments([])
    setPopupDismissed(false)
    setAttachMenuOpen(false)
    onClearReply?.()
  }, [
    disabled, sending, text, attachments, members, bots, files, tasks, checkpoints,
    onSend, replyTo, threadParentId, setText, setAttachments, onClearReply,
  ])

  const handleKeyDown = useCallback((e) => {
    // An IME (pinyin etc.) uses Enter / arrows to pick a candidate: while composing, every key belongs to the IME.
    // V25 sent half-typed Chinese messages on the candidate-confirming Enter.
    if (e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229) return
    if (popupOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIndex((i) => (i + 1) % flatItems.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex((i) => (i - 1 + flatItems.length) % flatItems.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        insertCandidate(flatItems[activeIndex] || flatItems[0])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setPopupDismissed(true)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }, [popupOpen, flatItems, activeIndex, insertCandidate, handleSend])

  const injectTrigger = useCallback((char) => {
    setAttachMenuOpen(false)
    setPopupDismissed(false)
    const sep = text && !/\s$/.test(text) ? ' ' : ''
    const next = `${text}${sep}${char}`
    setText(next)
    setCursor(next.length)
    textareaRef.current?.focus?.()
  }, [text, setText])

  const canSend = !disabled && !sending && (text.trim().length > 0 || attachments.length > 0)

  let runningIdx = 0

  return (
    <div className={`fl-im-comp${compact ? ' is-compact' : ''}`} data-im-composer="true">
      {popupOpen && (
        <div
          className="fl-im-mention-pop"
          data-im-mention-pop="true"
          data-im-trigger={triggerInfo.trigger}
          role="listbox"
          aria-label="提及与引用候选"
        >
          {popupGroups.map((grp) => (
            <div key={grp.group} className="fl-im-mention-grp">
              <div className="fl-im-mention-ghead">{grp.group}</div>
              {grp.items.map((item) => {
                const idx = runningIdx++
                const isActive = idx === activeIndex
                return (
                  <button
                    key={`${item.kind}:${item.id}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    className={`fl-im-mention-item${isActive ? ' is-active' : ''}`}
                    data-im-mention-opt={`${item.kind}:${item.id}`}
                    onMouseDown={(e) => {
                      e.preventDefault()
                      insertCandidate(item)
                    }}
                    onClick={() => insertCandidate(item)}
                  >
                    <span className="fl-im-mention-ico"><PopupItemIcon kind={item.kind} /></span>
                    <span className="fl-im-mention-lbl">{item.label}</span>
                    {item.meta && <span className="fl-im-mention-meta">{item.meta}</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      )}

      {replyTo && (
        <div className="fl-im-comp-quote" data-im-comp-quote="true">
          <span className="fl-im-comp-qtxt">
            回复 <strong>{replyTo.sender || '原消息'}</strong>：{replyTo.excerpt || ''}
          </span>
          <button
            type="button"
            className="fl-im-fbtn"
            aria-label="取消引用"
            data-im-clear-reply="true"
            onClick={() => onClearReply?.()}
          >
            <IconClose size={11} />
          </button>
        </div>
      )}

      {attachments.length > 0 && (
        <div className="fl-im-comp-atts" data-im-comp-atts="true">
          {attachments.map((att, idx) => (
            <ImReferenceChip
              key={`${att.kind}-${att.id || att.path || idx}`}
              kind={att.kind === 'diff' ? 'file' : att.kind}
              id={att.id || att.path || String(idx)}
              label={att.title || att.path || att.id}
              onRemove={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
            />
          ))}
        </div>
      )}

      <div className="fl-im-comp-box">
        <textarea
          ref={textareaRef}
          className="fl-im-textarea"
          data-im-textarea="true"
          rows={1}
          value={text}
          disabled={disabled || sending}
          placeholder={placeholder}
          onChange={(e) => {
            setPopupDismissed(false)
            setText(e.target.value)
            setCursor(e.target.selectionStart ?? e.target.value.length)
          }}
          onSelect={(e) => {
            setCursor(e.target.selectionStart ?? text.length)
          }}
          onKeyDown={handleKeyDown}
        />

        <div className="fl-im-comp-bar">
          <div className="fl-im-attach-wrap">
            <ImTip label="附加文件、Diff 或关联对象">
              <button
                type="button"
                className={`fl-im-fbtn${attachMenuOpen ? ' is-active' : ''}`}
                aria-label="附加菜单"
                aria-expanded={attachMenuOpen}
                data-im-attach-trigger="true"
                disabled={disabled}
                onClick={() => setAttachMenuOpen((v) => !v)}
              >
                <IconLink size={13} />
              </button>
            </ImTip>

            {attachMenuOpen && (
              <div className="fl-im-attach-menu" data-im-attach-menu="true" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="fl-im-amenu-item"
                  data-im-attach-opt="file"
                  onClick={() => {
                    if (typeof onPickFile === 'function') {
                      setAttachMenuOpen(false)
                      onPickFile((att) => att && setAttachments((prev) => [...prev, att]))
                    } else {
                      injectTrigger('@')
                    }
                  }}
                >
                  <IconFile size={12} />
                  <span>附加文件</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="fl-im-amenu-item"
                  data-im-attach-opt="diff"
                  onClick={() => {
                    setAttachMenuOpen(false)
                    if (typeof onAttachGitDiff === 'function') {
                      onAttachGitDiff((att) => att && setAttachments((prev) => [...prev, att]))
                    }
                  }}
                >
                  <IconDiff size={12} />
                  <span>附加当前 Git Diff</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="fl-im-amenu-item"
                  data-im-attach-opt="task"
                  onClick={() => {
                    if (typeof onPickTask === 'function') {
                      setAttachMenuOpen(false)
                      onPickTask((att) => att && setAttachments((prev) => [...prev, att]))
                    } else {
                      injectTrigger('#')
                    }
                  }}
                >
                  <IconCheckCircle size={12} />
                  <span>关联任务</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="fl-im-amenu-item"
                  data-im-attach-opt="checkpoint"
                  onClick={() => {
                    if (typeof onPickCheckpoint === 'function') {
                      setAttachMenuOpen(false)
                      onPickCheckpoint((att) => att && setAttachments((prev) => [...prev, att]))
                    } else {
                      injectTrigger('#')
                    }
                  }}
                >
                  <IconGitCommit size={12} />
                  <span>关联快照</span>
                </button>
              </div>
            )}
          </div>

          <div className="fl-im-comp-right">
            {!compact && (
              <span className="fl-im-hint">Enter 发送 · Shift+Enter 换行 · @/#// 提及</span>
            )}
            <button
              type="button"
              className="fl-im-send"
              data-im-send-btn="true"
              disabled={!canSend}
              onClick={handleSend}
            >
              <IconArrowUp size={13} />
              <span>{sending ? '发送中' : sendLabel}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
