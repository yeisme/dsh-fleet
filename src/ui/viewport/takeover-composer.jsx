/**
 * V26 takeover composer: the input row under every AgentViewport (指挥台详情, 右栏, 监看墙聚焦格).
 *
 *  - Enter sends, Shift+Enter is a newline, and while an IME is composing every key belongs to the IME.
 *  - A working / idle / done agent gets a new prompt (`act { verb: 'prompt' }`, ≤ 20,000 chars per the contract).
 *    A blocked agent is waiting on a question: the host refuses `prompt` there, so the composer switches to "回答"
 *    (`answer` + Enter, ≤ 2,000 chars) — the approval card above it is the primary way to answer.
 *  - Not writable → disabled with the reason in words; never a silent no-op.
 *  - One request per send, no retry; failures keep the draft so nothing typed is lost.
 */
import { useEffect, useRef, useState } from 'react'
import { respondApproval } from '../approval/respond-approval.js'
import { paneDisplayTitle } from '../primitives/hover-card.jsx'

export const PROMPT_MAX_CHARS = 20000
export const ANSWER_MAX_CHARS = 2000

const READ_ONLY_REASONS = Object.freeze({
  'policy-read-only': '写策略为只读',
  'policy-dsh-only': '写策略仅允许 DSH 创建的 Agent',
  'not-an-agent': '普通终端不可接管',
  offline: 'herdr 当前不可达',
})

export function composerBlockReason(pane) {
  if (!pane) return '没有选中的 Agent'
  if (pane.agent === null) return READ_ONLY_REASONS['not-an-agent']
  if (pane.writable === false) {
    const reason = typeof pane.writableReason === 'string' ? pane.writableReason : ''
    return READ_ONLY_REASONS[reason] ?? (reason ? `当前不可写（${reason}）` : '当前不可写')
  }
  return null
}

function countChars(text) {
  return [...String(text ?? '')].length
}

/**
 * @param {{ pane: object, transport: object, onSent?: (result: object) => void, onNeedsRefresh?: () => void,
 *   placeholder?: string, autoFocusSignal?: number, compact?: boolean }} props
 */
export function TakeoverComposer({ pane, transport, onSent, onNeedsRefresh, placeholder, autoFocusSignal = 0, compact = false }) {
  const [draft, setDraft] = useState('')
  const [phase, setPhase] = useState('idle') // idle | sending | sent | failed
  const [message, setMessage] = useState('')
  const inputRef = useRef(null)
  const draftsRef = useRef(new Map()) // paneId -> draft, so switching agents never loses or leaks a draft

  const paneId = pane?.id ?? null
  const blocked = pane?.status === 'blocked'
  const limit = blocked ? ANSWER_MAX_CHARS : PROMPT_MAX_CHARS
  const blockReason = composerBlockReason(pane)
  const length = countChars(draft)
  const tooLong = length > limit

  useEffect(() => {
    setDraft(paneId ? (draftsRef.current.get(paneId) ?? '') : '')
    setPhase('idle')
    setMessage('')
  }, [paneId])

  useEffect(() => {
    if (autoFocusSignal > 0) inputRef.current?.focus?.()
  }, [autoFocusSignal])

  const updateDraft = (value) => {
    setDraft(value)
    if (paneId) draftsRef.current.set(paneId, value)
    if (phase !== 'sending') setPhase('idle')
  }

  const send = async () => {
    const text = draft.trim()
    if (!pane || blockReason || phase === 'sending' || text === '' || tooLong) return
    if (typeof transport?.act !== 'function') {
      setPhase('failed')
      setMessage('当前连接不支持发送')
      return
    }
    setPhase('sending')
    setMessage('')
    let result
    if (blocked) {
      result = await respondApproval({ pane, text, transport })
    } else {
      try {
        const res = await transport.act({ verb: 'prompt', pane: pane.id, text })
        result = res?.ok === false
          ? { ok: false, message: res.message || res.reason || '发送失败', needsRefresh: res.reason === 'agent-blocked' }
          : { ok: true, message: '已发送' }
      } catch (error) {
        result = {
          ok: false,
          message: error?.reason === 'agent-blocked' ? 'Agent 正在等待确认，请先处理上方的审批' : (error?.message || '发送失败'),
          needsRefresh: error?.reason === 'agent-blocked',
        }
      }
    }
    if (result.ok) {
      setPhase('sent')
      setMessage(result.message || '已发送')
      updateDraft('')
      setPhase('sent')
    } else {
      setPhase('failed')
      setMessage(result.message || '发送失败')
    }
    if (result.needsRefresh) onNeedsRefresh?.()
    onSent?.(result)
  }

  const onKeyDown = (event) => {
    if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      void send()
    }
  }

  const title = (pane ? paneDisplayTitle(pane) : '') || 'Agent'
  const hint = blockReason
    ? blockReason
    : (placeholder || (blocked ? `回答 ${title} 的问题…` : `给 ${title} 发指令…`))

  const showCompactStatus = !compact || tooLong || phase === 'failed' || phase === 'sent'
  const statusText = tooLong ? `太长了：${length} / ${limit} 字` : (message || (blocked ? 'Agent 在等你回答' : 'Enter 发送 · Shift+Enter 换行'))
  const sendButton = (
    <button
      type="submit"
      className="fl-takeover-send"
      disabled={Boolean(blockReason) || phase === 'sending' || draft.trim() === '' || tooLong}
    >
      {phase === 'sending' ? '发送中' : (blocked ? '回答' : '发送')}
    </button>
  )

  return (
    <form
      className={`fl-takeover${compact ? ' fl-takeover--compact' : ''}`}
      data-takeover-composer=""
      data-takeover-mode={blocked ? 'answer' : 'prompt'}
      data-takeover-phase={phase}
      onSubmit={(event) => { event.preventDefault(); void send() }}
    >
      <div className={compact ? 'fl-takeover-row' : undefined}>
        <textarea
          ref={inputRef}
          className="fl-takeover-input"
          rows={compact ? 1 : 2}
          value={draft}
          disabled={Boolean(blockReason) || phase === 'sending'}
          placeholder={hint}
          aria-label={blocked ? '回答 Agent' : '给 Agent 发指令'}
          onChange={(event) => updateDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {compact && sendButton}
      </div>
      {showCompactStatus && (
        <div className="fl-takeover-bar">
          <span className="fl-takeover-status" role="status" data-tone={phase === 'failed' || tooLong ? 'error' : (phase === 'sent' ? 'ok' : 'muted')}>
            {statusText}
          </span>
          {!compact && sendButton}
        </div>
      )}
    </form>
  )
}
