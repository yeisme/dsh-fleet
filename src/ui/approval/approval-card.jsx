/**
 * V26 unified approval card. Every surface that lets a person answer an agent's question renders THIS card, and every
 * click goes through `respondApproval()` — one wire protocol, one set of refusal messages, no blind retry.
 *
 * Options come from `approvalOptionsForPane(pane, screenText)`: an ACP permission request's own options, or the menu /
 * y-n prompt parsed off a Herdr pane's visible screen ("❯ 1. Yes / 2. Yes, don't ask again / 3. No"). When nothing can be
 * parsed, the card still offers 允许 (y) / 拒绝 (n) plus a short free-text answer, which is what V25 always sent.
 *
 * `expectRevision` is the revision of the screen the options were read from, so the host refuses the click if the screen
 * moved on after the person looked (409 → "屏幕已变化，请确认后重试" + refresh, never a second send).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { approvalOptionsForPane, respondApproval } from './respond-approval.js'

const FALLBACK_OPTIONS = Object.freeze([
  Object.freeze({ key: 'y', label: '允许', intent: 'allow', selected: false }),
  Object.freeze({ key: 'n', label: '拒绝', intent: 'deny', selected: false }),
])

const INTENT_ORDER = { allow: 0, 'allow-always': 1, other: 2, deny: 3 }

function optionLabel(option) {
  const raw = String(option?.label ?? '').trim()
  const key = String(option?.key ?? '').trim()
  return key && /^[1-4]$/.test(key) ? `${key}. ${raw || key}` : (raw || key)
}

function isTyping(target) {
  const tag = String(target?.tagName ?? '').toLowerCase()
  return tag === 'input' || tag === 'textarea' || target?.isContentEditable === true
}

/**
 * @param {{
 *   pane: object, screenText?: string, transport: object, compact?: boolean,
 *   onResolved?: (result: object) => void, onNeedsRefresh?: () => void, hotkeys?: boolean,
 * }} props
 */
export function ApprovalCard({ pane, screenText = '', transport, compact = false, onResolved, onNeedsRefresh, hotkeys = false }) {
  const parsed = useMemo(() => approvalOptionsForPane(pane, screenText), [pane, screenText])
  const revisionAtRender = Number.isSafeInteger(pane?.revision) ? pane.revision : undefined
  const isAcp = parsed.style === 'acp'
  const options = useMemo(() => {
    const list = parsed.options.length > 0 ? [...parsed.options] : (isAcp ? [] : [...FALLBACK_OPTIONS])
    // Keep the agent's own numbering order for numbered menus; otherwise allow first, deny last.
    if (parsed.style !== 'numbered') list.sort((a, b) => (INTENT_ORDER[a.intent] ?? 2) - (INTENT_ORDER[b.intent] ?? 2))
    return list
  }, [parsed, isAcp])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const [answerOpen, setAnswerOpen] = useState(false)
  const [answer, setAnswer] = useState('')
  const rootRef = useRef(null)

  // A new question (new request id / new revision) clears the previous notice.
  useEffect(() => { setNotice(null) }, [pane?.id, revisionAtRender, parsed.question])

  const settle = (result) => {
    setBusy(false)
    if (result.ok) {
      setNotice({ tone: 'ok', text: result.message })
      setAnswer('')
      setAnswerOpen(false)
    } else {
      setNotice({ tone: result.kind === 'stale' || result.kind === 'not-blocked' ? 'warn' : 'error', text: result.message })
    }
    if (result.needsRefresh) onNeedsRefresh?.()
    onResolved?.(result)
  }

  const choose = async (option) => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    settle(await respondApproval({ pane, option, expectRevision: revisionAtRender, transport }))
  }

  const sendAnswer = async () => {
    if (busy || answer.trim() === '') return
    setBusy(true)
    setNotice(null)
    settle(await respondApproval({ pane, text: answer, expectRevision: revisionAtRender, transport }))
  }

  useEffect(() => {
    if (!hotkeys) return undefined
    const doc = globalThis.document
    if (!doc) return undefined
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return
      if (event.isComposing || event.keyCode === 229) return
      const key = String(event.key ?? '').toLowerCase()
      const match = options.find((option) => String(option.key ?? '').toLowerCase() === key)
      if (!match) return
      event.preventDefault()
      void choose(match)
    }
    doc.addEventListener('keydown', onKeyDown)
    return () => doc.removeEventListener('keydown', onKeyDown)
  })

  if (!pane) return null
  const writable = pane.writable !== false
  const question = parsed.question || pane.summary || (isAcp ? 'Agent 请求权限' : 'Agent 正在等待你的确认')
  const command = typeof pane.pendingPermission?.command === 'string' ? pane.pendingPermission.command : ''

  return (
    <section
      ref={rootRef}
      className={`fl-approval${compact ? ' fl-approval--compact' : ''}`}
      data-approval-card=""
      data-approval-source={isAcp ? 'acp' : 'herdr'}
      data-approval-style={parsed.style}
      aria-label="需要你确认"
    >
      <header className="fl-approval-head">
        <span className="fl-approval-dot" aria-hidden="true" />
        <span className="fl-approval-kicker">需要你</span>
        {parsed.truncated && <span className="fl-approval-meta">仅显示前 4 个选项</span>}
      </header>
      <p className="fl-approval-question">{question}</p>
      {command && <pre className="fl-approval-command">{command}</pre>}
      {!writable ? (
        <p className="fl-approval-note" data-tone="warn">{pane.writableReason ? `当前不可操作（${pane.writableReason}）` : '当前写策略不允许操作该 Agent'}</p>
      ) : (
        <div className="fl-approval-actions" role="group" aria-label="审批选项">
          {options.map((option) => (
            <button
              key={`${option.key ?? option.optionId ?? option.label}`}
              type="button"
              className={`fl-approval-btn${option.intent === 'deny' ? ' fl-approval-btn--deny' : ''}${option.intent === 'allow' ? ' fl-approval-btn--allow' : ''}`}
              data-approval-action={option.intent === 'deny' ? 'deny' : (option.intent === 'allow-always' ? 'always-allow' : (option.intent === 'allow' ? 'approve' : 'other'))}
              data-approval-key={option.key ?? ''}
              aria-pressed={option.selected === true}
              disabled={busy}
              title={option.key ? `按键 ${option.key}` : undefined}
              onClick={() => void choose(option)}
            >
              {optionLabel(option)}
            </button>
          ))}
          {!isAcp && (
            <button
              type="button"
              className="fl-approval-btn fl-approval-btn--ghost"
              data-approval-action="answer"
              disabled={busy}
              aria-expanded={answerOpen}
              onClick={() => setAnswerOpen((open) => !open)}
            >
              输入回答
            </button>
          )}
        </div>
      )}
      {answerOpen && writable && (
        <form
          className="fl-approval-answer"
          onSubmit={(event) => { event.preventDefault(); void sendAnswer() }}
        >
          <input
            className="fl-approval-input"
            value={answer}
            maxLength={2000}
            placeholder="输入要发给 Agent 的回答"
            aria-label="回答内容"
            onChange={(event) => setAnswer(event.target.value)}
            onKeyDown={(event) => {
              if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) event.stopPropagation()
            }}
            autoFocus
          />
          <button type="submit" className="fl-approval-btn fl-approval-btn--allow" disabled={busy || answer.trim() === ''}>发送</button>
        </form>
      )}
      {notice && <p className="fl-approval-note" data-tone={notice.tone} role="status">{notice.text}</p>}
    </section>
  )
}
