/**
 * Minimal single-line inline alert inside `conversation.input.dock`.
 *
 * ZERO-FLOATING GUARANTEE:
 * Returns strictly `null` (0 DOM) for all non-ACP sessions AND for healthy / quiet-idle ACP sessions.
 * Renders a single compact inline bar ONLY for error/disconnected, needs-auth, readonly archive,
 * or an undismissed L3 summary-resume notice.
 */
import React, { useEffect, useState } from 'react'
import { ensureStyles, IconAlert, IconClose } from '../ui/primitives.jsx'
import { useAcpState } from './store.js'

export function createInlineAlertComponent({ acpStore, getUiWorkspace }) {
  return function AcpInlineAlert({ sessionId }) {
    const snap = useAcpState(acpStore)
    const [busy, setBusy] = useState(null)
    const [localErr, setLocalErr] = useState(null)

    useEffect(() => { ensureStyles() }, [])

    const binding = sessionId ? snap.bindings.get(sessionId) : null
    if (!binding) return null

    const isError = binding.status === 'disconnected' || binding.status === 'error'
    const isAuth = binding.status === 'needs-auth'
    const isReadonly = Boolean(binding.readonly)
    const isUnknownHandoff = binding.handoff?.state === 'unknown' && !isReadonly
    const isSummary = binding.resumedVia === 'summary' && !isReadonly && !isError && !isAuth && !isUnknownHandoff && !snap.dismissedSummaryAlerts.has(sessionId)

    // Healthy & quiet-idle ACP sessions render STRICTLY 0 DOM
    if (!isError && !isAuth && !isReadonly && !isUnknownHandoff && !isSummary) return null

    async function handleReconcileHandoff(action) {
      setBusy(`handoff:${action}`)
      setLocalErr(null)
      try {
        const res = await acpStore.sdk.reconcileHandoff(sessionId, action)
        if (res?.binding) acpStore.upsertBinding(res.binding)
      } catch (err) {
        setLocalErr(String(err?.message ?? err))
      } finally {
        setBusy(null)
      }
    }

    async function handleReconnect() {
      setBusy('reconnect')
      setLocalErr(null)
      try {
        const res = await acpStore.sdk.reconnectAcpSession(sessionId)
        if (res?.binding) acpStore.upsertBinding(res.binding)
      } catch (err) {
        setLocalErr(String(err?.message ?? err))
      } finally {
        setBusy(null)
      }
    }

    async function handleUpgrade(fork) {
      setBusy(fork ? 'fork' : 'upgrade')
      setLocalErr(null)
      try {
        const res = await acpStore.sdk.upgradeAcpSession(sessionId, { fork })
        if (res?.binding) {
          acpStore.upsertBinding(res.binding)
          if (fork) getUiWorkspace()?.openSession?.(res.binding.sessionId)
        }
      } catch (err) {
        setLocalErr(String(err?.message ?? err))
      } finally {
        setBusy(null)
      }
    }

    if (isReadonly) {
      return (
        <div className="df-inline-bar df-inline-bar--muted" role="status">
          <IconAlert size={13} />
          <span className="df-inline-text">
            {localErr || `只读历史副本（${binding.engineLabel}）`}
          </span>
          <div className="df-inline-actions">
            <button type="button" className="df-btn" disabled={Boolean(busy)} onClick={() => handleUpgrade(false)}>
              {busy === 'upgrade' ? '连接中…' : '导入并续聊'}
            </button>
            <button type="button" className="df-btn df-btn--primary" disabled={Boolean(busy)} onClick={() => handleUpgrade(true)}>
              {busy === 'fork' ? '创建中…' : 'Fork 新对话'}
            </button>
          </div>
        </div>
      )
    }

    if (isUnknownHandoff) {
      return (
        <div className="df-inline-bar df-inline-bar--warn" role="alert">
          <IconAlert size={13} />
          <span className="df-inline-text">
            {localErr || '上次跨引擎交接结果未知（连接中断/超时）· 为防重复执行已暂停自动重发'}
          </span>
          <div className="df-inline-actions">
            <button type="button" className="df-btn" disabled={Boolean(busy)} onClick={() => handleReconcileHandoff('confirm')}>
              确认已送达
            </button>
            <button type="button" className="df-btn df-btn--primary" disabled={Boolean(busy)} onClick={() => handleReconcileHandoff('retry')}>
              下次重新附带
            </button>
          </div>
        </div>
      )
    }

    if (isAuth || isError) {
      return (
        <div className="df-inline-bar df-inline-bar--warn" role="alert">
          <IconAlert size={13} />
          <span className="df-inline-text">
            {localErr || binding.error || (isAuth ? `${binding.engineLabel} 需要重新认证` : `${binding.engineLabel} 连接已断开`)}
          </span>
          <div className="df-inline-actions">
            <button type="button" className="df-btn" disabled={Boolean(busy)} onClick={handleReconnect}>
              {busy === 'reconnect' ? '重连中…' : isAuth ? '重试连接' : '重连'}
            </button>
          </div>
        </div>
      )
    }

    // L3 summary continuation one-time info bar
    return (
      <div className="df-inline-bar df-inline-bar--muted" role="status">
        <span className="df-inline-text">
          已通过上下文摘要续聊 · 原会话不支持 ACP 原生恢复，将在你发送第一条消息时带入背景
        </span>
        <button
          type="button"
          className="df-icon-btn"
          aria-label="关闭提示"
          onClick={() => acpStore.dismissSummaryAlert(sessionId)}
        >
          <IconClose size={13} />
        </button>
      </div>
    )
  }
}
