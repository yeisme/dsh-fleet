import React, { useCallback, useMemo, useRef, useState } from 'react'
import { DshMarkdown, DshTooltip } from '../dsh-bridge.jsx'
import { ImAttachmentList, ImReferenceChip } from './im-attachment-cards.jsx'
import {
  IconCheck,
  IconCheckCircle,
  IconContext,
  IconEye,
  IconMessage,
  IconPin,
  IconShieldAlert,
  IconTransfer,
  IconWebhook,
} from '../../fleet/icons.jsx'

export const ACK_KINDS = [
  { kind: 'ack', label: '已确认', tone: 'blue', Icon: IconCheck },
  { kind: 'reviewing', label: '审校中', tone: 'amber', Icon: IconEye },
  { kind: 'resolved', label: '已解决', tone: 'emerald', Icon: IconCheckCircle },
  { kind: 'risk', label: '有风险', tone: 'rose', Icon: IconShieldAlert },
]

const ACK_BY_KIND = Object.fromEntries(ACK_KINDS.map((a) => [a.kind, a]))
const LONG_TEXT_LINE_LIMIT = 14
const INLINE_REF_RE = /(@all|@所有人|@bot:[\w.\-\u4e00-\u9fa5]+|@[\w./\-\u4e00-\u9fa5]+|#[A-Za-z]+-[\w-]+|#[\w\-\u4e00-\u9fa5]+)/g

function ImTip({ label, children }) {
  if (!label) return children
  return (
    <DshTooltip content={label} fallback={children}>
      {children}
    </DshTooltip>
  )
}

function toTimestampMs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (typeof val === 'string' && val.trim()) {
    const num = Number(val)
    if (Number.isFinite(num) && num > 1e10) return num
    const parsed = Date.parse(val)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

export function formatFeedTime(ms, includeDate = false) {
  if (!ms) return ''
  const d = new Date(ms)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  if (!includeDate) return `${hh}:${mm}`
  const now = new Date()
  const sameDay = now.getFullYear() === d.getFullYear()
    && now.getMonth() === d.getMonth()
    && now.getDate() === d.getDate()
  if (sameDay) return `${hh}:${mm}`
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const da = String(d.getDate()).padStart(2, '0')
  return `${mo}-${da} ${hh}:${mm}`
}

function getSenderKey(msg) {
  return String(msg?.senderId || msg?.sender || msg?.from || 'unknown')
}

export function groupMessagesForFeed(messages = [], opts = {}) {
  const timeDividerMs = opts.timeDividerMs ?? 5 * 60 * 1000
  const mergeWindowMs = opts.mergeWindowMs ?? 2 * 60 * 1000
  const list = Array.isArray(messages) ? messages.filter(Boolean) : []
  const result = []

  for (let i = 0; i < list.length; i += 1) {
    const msg = list[i]
    const prev = i > 0 ? list[i - 1] : null
    const ts = toTimestampMs(msg.at ?? msg.createdAt ?? msg.timestamp)
    const prevTs = prev ? toTimestampMs(prev.at ?? prev.createdAt ?? prev.timestamp) : 0
    const showTimeDivider = ts > 0 && (!prev || !prevTs || (ts - prevTs) >= timeDividerMs)
    const sameSender = Boolean(prev && getSenderKey(prev) === getSenderKey(msg))
    const withinMerge = ts > 0 && prevTs > 0 && (ts - prevTs) <= mergeWindowMs
    const collapsedHeader = Boolean(
      !showTimeDivider
      && sameSender
      && (withinMerge || (!ts && !prevTs))
      && !msg.pinned
      && !prev.pinned
      && !msg.replyTo,
    )
    result.push({
      message: msg,
      timestamp: ts,
      showTimeDivider,
      timeLabel: formatFeedTime(ts, showTimeDivider),
      collapsedHeader,
    })
  }
  return result
}

function inferInlineRefKind(token, mentions = []) {
  const lower = token.toLowerCase()
  const matched = Array.isArray(mentions)
    ? mentions.find((m) => {
        const lbl = String(m.label || m.id || '')
        return token === `@${lbl}` || token === `#${lbl}` || token === `@bot:${lbl}` || token === lbl
      })
    : null
  if (matched) return { kind: matched.kind, id: matched.id || matched.label, label: matched.label || token.slice(1), meta: matched.meta }
  if (lower === '@all' || token === '@所有人') return { kind: 'all', id: 'all', label: '所有人' }
  if (lower.startsWith('@bot:')) return { kind: 'bot', id: token.slice(5), label: token.slice(5) }
  if (token.startsWith('#')) {
    const body = token.slice(1)
    if (/^cp[-_]/i.test(body)) return { kind: 'checkpoint', id: body, label: body }
    return { kind: 'task', id: body, label: body }
  }
  const body = token.slice(1)
  if (body.includes('/') || /\.[a-z0-9]{1,6}$/i.test(body)) {
    return { kind: 'file', id: body, label: body }
  }
  return { kind: 'member', id: body, label: body }
}

function renderRichPlainText(text, mentions, onClickReference) {
  const str = String(text || '')
  if (!str) return null
  const parts = str.split(INLINE_REF_RE)
  if (parts.length === 1) return str
  return parts.map((part, idx) => {
    if (!part) return null
    if (part.startsWith('@') || part.startsWith('#')) {
      const ref = inferInlineRefKind(part, mentions)
      return (
        <ImReferenceChip
          key={`${part}-${idx}`}
          kind={ref.kind}
          id={ref.id}
          label={ref.label}
          meta={ref.meta}
          className="is-inline"
          onClick={onClickReference}
        />
      )
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>
  })
}

function avatarToneFor(name, isBot) {
  if (isBot) return 'indigo'
  const tones = ['blue', 'emerald', 'amber', 'purple', 'teal', 'rose']
  let hash = 0
  const s = String(name || 'u')
  for (let i = 0; i < s.length; i += 1) hash = (hash * 31 + s.charCodeAt(i)) >>> 0
  return tones[hash % tones.length]
}

function avatarInitial(name) {
  const s = String(name || '?').trim()
  if (!s) return '?'
  return s.slice(0, 1).toUpperCase()
}

function aggregateAcks(acks = [], currentUser = 'user') {
  const map = new Map()
  for (const entry of Array.isArray(acks) ? acks : []) {
    if (!entry?.kind || !ACK_BY_KIND[entry.kind]) continue
    let bucket = map.get(entry.kind)
    if (!bucket) {
      bucket = { kind: entry.kind, count: 0, by: [], mine: false }
      map.set(entry.kind, bucket)
    }
    bucket.count += 1
    if (entry.by) bucket.by.push(entry.by)
    if (entry.by === currentUser) bucket.mine = true
  }
  return Array.from(map.values())
}

function normalizeAttachments(msg) {
  const list = Array.isArray(msg?.attachments) ? [...msg.attachments] : []
  if (msg?.card && typeof msg.card === 'object' && !list.some((a) => a?.kind === 'card' && a.id === msg.card.id)) {
    list.push({ kind: 'card', ...msg.card })
  }
  if (msg?.kind === 'card' && !list.some((a) => a?.kind === 'card')) {
    list.push({ kind: 'card', ...msg })
  }
  return list
}

export function ImMessageFeed({
  messages = [],
  currentUser = 'user',
  isSelfMessage = null,
  members = [],
  bots = [],
  threadCounts = null,
  showThreadReplies = false,
  compact = false,
  emptyText = '暂无消息，输入 @ 提及成员或文件开始协同',
  onQuote = null,
  onOpenThread = null,
  onConvertToTask = null,
  onForward = null,
  onTogglePin = null,
  onToggleAck = null,
  onOpenTask = null,
  onPreviewFile = null,
  onReferenceFile = null,
  onOpenFile = null,
  onCopyPatch = null,
  onCardAction = null,
  onClickReference = null,
  onJumpToMessage = null,
}) {
  const [expandedTextIds, setExpandedTextIds] = useState({})
  const [flashedId, setFlashedId] = useState(null)
  const feedRef = useRef(null)
  const flashTimerRef = useRef(null)

  const memberLookup = useMemo(() => {
    const map = new Map()
    for (const m of Array.isArray(members) ? members : []) {
      if (m?.id) map.set(String(m.id), m)
      if (m?.name) map.set(String(m.name), m)
    }
    return map
  }, [members])

  const botLookup = useMemo(() => {
    const map = new Map()
    for (const b of Array.isArray(bots) ? bots : []) {
      if (b?.id) map.set(String(b.id), b)
      if (b?.name) map.set(String(b.name), b)
    }
    return map
  }, [bots])

  const { visibleMessages, computedThreadCounts } = useMemo(() => {
    const all = Array.isArray(messages) ? messages.filter(Boolean) : []
    const counts = { ...(threadCounts || {}) }
    const roots = []
    for (const msg of all) {
      if (msg.threadParentId) {
        counts[msg.threadParentId] = (counts[msg.threadParentId] || 0) + 1
        if (showThreadReplies) roots.push(msg)
      } else {
        roots.push(msg)
      }
    }
    return { visibleMessages: roots, computedThreadCounts: counts }
  }, [messages, threadCounts, showThreadReplies])

  const grouped = useMemo(() => groupMessagesForFeed(visibleMessages), [visibleMessages])

  const handleJumpQuote = useCallback((messageId) => {
    if (!messageId) return
    if (typeof onJumpToMessage === 'function') onJumpToMessage(messageId)
    setFlashedId(messageId)
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
    flashTimerRef.current = setTimeout(() => setFlashedId(null), 1600)
    const root = feedRef.current
    if (root && typeof root.querySelector === 'function') {
      const target = root.querySelector(`[data-im-msg-id="${String(messageId).replace(/"/g, '\\"')}"]`)
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    }
  }, [onJumpToMessage])

  const checkSelf = useCallback((msg) => {
    if (typeof isSelfMessage === 'function') return Boolean(isSelfMessage(msg))
    if (msg?.role === 'user' || msg?.direction === 'outbound' || msg?.isSelf === true) return true
    const sender = String(msg?.sender || msg?.senderId || '')
    return sender === currentUser || sender === 'user' || sender === 'me' || sender === '你'
  }, [isSelfMessage, currentUser])

  if (grouped.length === 0) {
    return (
      <div className={`fl-im-feed is-empty${compact ? ' is-compact' : ''}`} data-im-feed="true">
        <div className="fl-im-empty">{emptyText}</div>
      </div>
    )
  }

  return (
    <div
      ref={feedRef}
      className={`fl-im-feed${compact ? ' is-compact' : ''}`}
      data-im-feed="true"
    >
      {grouped.map((entry, idx) => {
        const msg = entry.message
        const msgId = msg.id || `im-msg-${idx}`
        const isSelf = checkSelf(msg)
        const senderRaw = String(msg.senderName || msg.sender || msg.from || (isSelf ? '你' : '成员'))
        const member = memberLookup.get(String(msg.senderId || msg.sender || ''))
        const bot = botLookup.get(String(msg.botId || msg.senderId || msg.sender || ''))
        const isBot = Boolean(bot || msg.isBot || msg.senderKind === 'bot')
        const rolePill = msg.runtime || msg.roleLabel || member?.runtime || member?.role || (isBot ? 'Bot' : '')
        const text = String(msg.text ?? msg.content ?? '')
        const lineCount = text ? text.split('\n').length : 0
        const isLong = lineCount > LONG_TEXT_LINE_LIMIT
        const isTextExpanded = Boolean(expandedTextIds[msgId])
        const attachments = normalizeAttachments(msg)
        const ackSummary = aggregateAcks(msg.acks, currentUser)
        const replyCount = computedThreadCounts[msgId] || msg.threadReplyCount || 0
        const isFlashed = flashedId === msgId
        const showHoverBar = Boolean(
          onQuote || onOpenThread || onConvertToTask || onForward || onTogglePin || onToggleAck,
        )

        const plainFallback = (
          <div className="fl-im-plain">
            {renderRichPlainText(text, msg.mentions, onClickReference)}
          </div>
        )

        return (
          <React.Fragment key={msgId}>
            {entry.showTimeDivider && entry.timeLabel && (
              <div className="fl-im-divider" data-im-time-divider="true">
                <span>{entry.timeLabel}</span>
              </div>
            )}

            <div
              className={`fl-im-row ${isSelf ? 'is-self' : 'is-other'}${entry.collapsedHeader ? ' is-grouped' : ''}${isFlashed ? ' is-flash' : ''}${msg.pinned ? ' is-pinned' : ''}`}
              data-im-msg-id={msgId}
              data-im-self={isSelf ? 'true' : 'false'}
              data-im-grouped={entry.collapsedHeader ? 'true' : 'false'}
            >
              {!isSelf && (
                <div className="fl-im-av-col">
                  {!entry.collapsedHeader ? (
                    <div
                      className={`fl-im-avatar fl-im-avatar--${avatarToneFor(senderRaw, isBot)}`}
                      title={senderRaw}
                      aria-hidden="true"
                    >
                      {isBot ? <IconWebhook size={13} /> : avatarInitial(senderRaw)}
                    </div>
                  ) : (
                    <span className="fl-im-av-sp" aria-hidden="true" />
                  )}
                </div>
              )}

              <div className="fl-im-col">
                {!entry.collapsedHeader && (
                  <div className="fl-im-head">
                    <span className="fl-im-sender">{senderRaw}</span>
                    {rolePill && <span className="fl-im-role-pill">{rolePill}</span>}
                    {msg.pinned && (
                      <span className="fl-im-pin-tag" data-im-pinned-badge="true">
                        <IconPin size={10} filled />
                        <span>已置顶</span>
                      </span>
                    )}
                    {entry.timestamp > 0 && (
                      <span className="fl-im-time dsh-fleet-num">{formatFeedTime(entry.timestamp)}</span>
                    )}
                  </div>
                )}

                <div className="fl-im-wrap">
                  {(text || msg.replyTo) && (
                    <div className={`fl-im-bubble ${isSelf ? 'is-self' : 'is-other'}`}>
                      {msg.replyTo && (
                        <button
                          type="button"
                          className="fl-im-quote"
                          data-im-quote-target={msg.replyTo.messageId || ''}
                          onClick={() => handleJumpQuote(msg.replyTo.messageId)}
                        >
                          <span className="fl-im-quote-sender">
                            {msg.replyTo.sender || '原消息'}
                          </span>
                          <span className="fl-im-quote-body">
                            {msg.replyTo.excerpt || ''}
                            {msg.replyTo.attachmentLabel && (
                              <span className="fl-im-quote-att"> [{msg.replyTo.attachmentLabel}]</span>
                            )}
                          </span>
                        </button>
                      )}

                      {text && (
                        <div className={`fl-im-text${isLong && !isTextExpanded ? ' is-clamped' : ''}`}>
                          <DshMarkdown text={text} fallback={plainFallback} />
                        </div>
                      )}

                      {isLong && (
                        <button
                          type="button"
                          className="fl-im-more-btn"
                          data-im-expand-text="true"
                          onClick={() => setExpandedTextIds((prev) => ({ ...prev, [msgId]: !prev[msgId] }))}
                        >
                          {isTextExpanded ? '收起正文' : `展开全文（共 ${lineCount} 行）`}
                        </button>
                      )}
                    </div>
                  )}

                  {attachments.length > 0 && (
                    <ImAttachmentList
                      attachments={attachments}
                      onPreviewFile={onPreviewFile}
                      onReferenceFile={onReferenceFile}
                      onOpenFile={onOpenFile}
                      onCopyPatch={onCopyPatch}
                      onCardAction={(act, card) => onCardAction?.(act, card, msg)}
                      onSelectRef={onClickReference}
                    />
                  )}

                  {showHoverBar && (
                    <div className="fl-im-hover-bar" data-im-hover-bar="true" role="toolbar" aria-label="消息操作">
                      {typeof onQuote === 'function' && (
                        <ImTip label="引用回复">
                          <button
                            type="button"
                            className="fl-im-hbtn"
                            aria-label="引用回复"
                            data-im-act="quote"
                            onClick={() => onQuote(msg)}
                          >
                            <IconContext size={12} />
                          </button>
                        </ImTip>
                      )}
                      {typeof onOpenThread === 'function' && (
                        <ImTip label="话题回复">
                          <button
                            type="button"
                            className="fl-im-hbtn"
                            aria-label="话题回复"
                            data-im-act="thread"
                            onClick={() => onOpenThread(msg)}
                          >
                            <IconMessage size={12} />
                          </button>
                        </ImTip>
                      )}
                      {typeof onConvertToTask === 'function' && (
                        <ImTip label="转为任务">
                          <button
                            type="button"
                            className="fl-im-hbtn"
                            aria-label="转为任务"
                            data-im-act="to-task"
                            onClick={() => onConvertToTask(msg)}
                          >
                            <IconCheckCircle size={12} />
                          </button>
                        </ImTip>
                      )}
                      {typeof onForward === 'function' && (
                        <ImTip label="转发">
                          <button
                            type="button"
                            className="fl-im-hbtn"
                            aria-label="转发"
                            data-im-act="forward"
                            onClick={() => onForward(msg)}
                          >
                            <IconTransfer size={12} />
                          </button>
                        </ImTip>
                      )}
                      {typeof onTogglePin === 'function' && (
                        <ImTip label={msg.pinned ? '取消置顶' : '置顶公告'}>
                          <button
                            type="button"
                            className={`fl-im-hbtn${msg.pinned ? ' is-active' : ''}`}
                            aria-label={msg.pinned ? '取消置顶' : '置顶公告'}
                            data-im-act="pin"
                            onClick={() => onTogglePin(msg)}
                          >
                            <IconPin size={12} filled={Boolean(msg.pinned)} />
                          </button>
                        </ImTip>
                      )}
                      {typeof onToggleAck === 'function' && (
                        <>
                          <span className="fl-im-hsep" aria-hidden="true" />
                          {ACK_KINDS.map((ack) => {
                            const AckIcon = ack.Icon
                            return (
                              <ImTip key={ack.kind} label={ack.label}>
                                <button
                                  type="button"
                                  className={`fl-im-hbtn fl-im-hbtn--${ack.tone}`}
                                  aria-label={ack.label}
                                  data-im-act={`ack:${ack.kind}`}
                                  onClick={() => onToggleAck(msg, ack.kind)}
                                >
                                  <AckIcon size={12} />
                                </button>
                              </ImTip>
                            )
                          })}
                        </>
                      )}
                    </div>
                  )}
                </div>

                {(replyCount > 0 || msg.linkedTaskId || ackSummary.length > 0) && (
                  <div className="fl-im-foot">
                    {replyCount > 0 && (
                      <button
                        type="button"
                        className="fl-im-thread-btn"
                        data-im-thread-btn={msgId}
                        onClick={() => onOpenThread?.(msg)}
                      >
                        <IconMessage size={11} />
                        <span className="dsh-fleet-num">{replyCount} 条话题回复</span>
                      </button>
                    )}

                    {msg.linkedTaskId && (
                      <ImReferenceChip
                        kind="task"
                        id={msg.linkedTaskId}
                        label={`已关联任务 #${msg.linkedTaskId}`}
                        onClick={() => onOpenTask?.(msg.linkedTaskId, msg)}
                      />
                    )}

                    {ackSummary.map((item) => {
                      const def = ACK_BY_KIND[item.kind]
                      const AckIcon = def.Icon
                      return (
                        <button
                          key={item.kind}
                          type="button"
                          className={`fl-im-ack-chip fl-im-ack-chip--${def.tone}${item.mine ? ' is-active' : ''}`}
                          data-im-ack-chip={item.kind}
                          title={item.by.length > 0 ? `${def.label}：${item.by.join('、')}` : def.label}
                          onClick={() => onToggleAck?.(msg, item.kind)}
                        >
                          <AckIcon size={11} />
                          <span>{def.label}</span>
                          <span className="dsh-fleet-num">{item.count}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          </React.Fragment>
        )
      })}
    </div>
  )
}
