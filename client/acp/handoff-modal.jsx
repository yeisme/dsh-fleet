/**
 * M5 Handoff, Portable Export, Fork-to-Engine, and Local AGY / Herdr Dispatch modal (`shell.overlay`).
 * Strictly 0 DOM when closed. Reuses existing `.df-modal` styles (zero CSS bloat, zero native dropdowns).
 */
import React, { useEffect, useState } from 'react'
import { useHerdrState } from '../herdr/store.js'
import { ensureStyles, IconClose, IconEngine } from '../ui/primitives.jsx'
import { useAcpState } from './store.js'

function triggerDownload(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function safeSlug(title) {
  return String(title || 'conversation')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'conversation'
}

export function createHandoffModalComponent({ acpStore, herdrStore, getUiWorkspace }) {
  return function AcpHandoffModal() {
    const acpSnap = useAcpState(acpStore)
    const herdrSnap = useHerdrState(herdrStore)
    const { open, sessionId, cwd } = acpSnap.handoff

    const [data, setData] = useState(null)
    const [loading, setLoading] = useState(false)
    const [busy, setBusy] = useState('')
    const [notice, setNotice] = useState('')
    const [error, setError] = useState('')
    const [agyTask, setAgyTask] = useState('')
    const [agySubmitNow, setAgySubmitNow] = useState(false)
    const [agyReceipt, setAgyReceipt] = useState(null)
    const [herdrUid, setHerdrUid] = useState('')

    useEffect(() => { ensureStyles() }, [])

    useEffect(() => {
      if (!open || !sessionId) return
      let cancelled = false
      setLoading(true)
      setError('')
      setNotice('')
      setAgyReceipt(null)
      acpStore.sdk.exportSessionHandoff(sessionId)
        .then((res) => {
          if (!cancelled) setData(res)
        })
        .catch((err) => {
          if (!cancelled) setError(String(err?.message ?? err))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
      return () => { cancelled = true }
    }, [open, sessionId])

    useEffect(() => {
      if (!open) return
      const onKey = (ev) => {
        if (ev.key === 'Escape') acpStore.closeHandoffModal()
      }
      window.addEventListener('keydown', onKey)
      return () => window.removeEventListener('keydown', onKey)
    }, [open])

    if (!open || !sessionId) return null

    const installedPresets = (acpSnap.presets || []).filter((p) => p.installed)
    const agyInstalled = installedPresets.some((p) => p.id === 'agy-acp' || p.family === 'agy')
    const herdrAgents = herdrSnap.agents || []

    async function copyText(text, label) {
      try {
        await navigator.clipboard.writeText(text)
        setNotice(`已复制${label}`)
        setError('')
      } catch {
        setError('剪贴板写入失败，请尝试下载文件')
      }
    }

    async function handleFork(presetId) {
      if (busy) return
      setBusy(`fork:${presetId}`)
      setError('')
      try {
        const res = await acpStore.sdk.forkAcpSession({
          sourceSessionId: sessionId,
          targetPresetId: presetId,
          cwd: cwd || data?.cwd || '',
        })
        if (res?.binding) {
          acpStore.upsertBinding(res.binding)
          acpStore.closeHandoffModal()
          getUiWorkspace()?.openSession?.(res.binding.sessionId)
        }
      } catch (err) {
        setError(`分叉失败：${String(err?.message ?? err)}`)
      } finally {
        setBusy('')
      }
    }

    async function handleSendToAgy() {
      if (busy || !agyInstalled) return
      setBusy('agy')
      setError('')
      setNotice('')
      try {
        const res = await acpStore.sdk.sendSessionToAgy(sessionId, {
          cwd: cwd || data?.cwd || '',
          taskPrompt: agyTask,
          submitNow: agySubmitNow,
        })
        setAgyReceipt(res?.receipt || null)
        setNotice(agySubmitNow ? '已发往本机 AGY 并完成首轮交接' : '已在本机 AGY 创建会话')
      } catch (err) {
        setError(`发送到 AGY 失败：${String(err?.message ?? err)}`)
      } finally {
        setBusy('')
      }
    }

    async function handleSendToHerdr() {
      const targetUid = herdrUid || herdrAgents[0]?.uid
      if (busy || !targetUid || !data?.handoff?.text) return
      setBusy('herdr')
      setError('')
      try {
        await herdrStore.sdk.actHerdr({
          uid: targetUid,
          kind: 'prompt',
          text: data.handoff.text,
        })
        setNotice('已将交接上下文派发到所选 Herdr 面板')
      } catch (err) {
        setError(`派发到 Herdr 失败：${String(err?.message ?? err)}`)
      } finally {
        setBusy('')
      }
    }

    const slug = safeSlug(data?.title)

    return (
      <div
        className="df-portal df-modal-backdrop"
        role="presentation"
        onMouseDown={(ev) => {
          if (ev.target === ev.currentTarget) acpStore.closeHandoffModal()
        }}
      >
        <div className="df-modal df-modal--compact" role="dialog" aria-modal="true" aria-label="交接与便携导出">
          <div className="df-modal-head">
            <div className="df-title">
              <span>交接与便携导出</span>
              {data?.handoff && (
                <span className="df-badge">
                  {data.handoff.turnCount} 轮 · {(data.handoff.byteLength / 1024).toFixed(1)} KB
                </span>
              )}
            </div>
            <button type="button" className="df-icon-btn" aria-label="关闭" onClick={() => acpStore.closeHandoffModal()}>
              <IconClose size={15} />
            </button>
          </div>

          {error && <div className="df-modal-error">{error}</div>}
          {notice && <div className="df-inline-bar df-inline-bar--muted">{notice}</div>}

          <div className="df-drawer-body">
            {loading ? (
              <div className="df-empty">正在整理会话上下文…</div>
            ) : !data ? (
              <div className="df-empty">未能读取当前会话内容</div>
            ) : (
              <>
                <section className="df-section">
                  <div className="df-section-title">便携导出（零侵入外部目录）</div>
                  <div className="df-section-desc">
                    {data.handoff?.omittedTurns > 0
                      ? `交接摘要已按 12 KiB 预算裁剪（略去更早 ${data.handoff.omittedTurns} 轮）；便携 JSON 包含完整文本轮次。`
                      : '导出为 Markdown 纪要、可复导入的便携 JSON 包，或一键复制续聊上下文。'}
                  </div>
                  <div className="df-inline-actions">
                    <button type="button" className="df-btn df-btn--primary" onClick={() => copyText(data.handoff.text, '续聊交接上下文')}>
                      复制续聊上下文
                    </button>
                    <button type="button" className="df-btn" onClick={() => copyText(data.markdown, 'Markdown 纪要')}>
                      复制 Markdown
                    </button>
                    <button type="button" className="df-btn" onClick={() => triggerDownload(`${slug}.md`, data.markdown, 'text/markdown;charset=utf-8')}>
                      下载 .md
                    </button>
                    <button type="button" className="df-btn" onClick={() => triggerDownload(`${slug}.dsh-chat.json`, JSON.stringify(data.bundle, null, 2), 'application/json;charset=utf-8')}>
                      下载便携 JSON
                    </button>
                  </div>
                </section>

                {installedPresets.length > 0 && (
                  <section className="df-section">
                    <div className="df-section-title">带上下文分叉到其他引擎（保留原对话）</div>
                    <div className="df-inline-actions">
                      {installedPresets.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className="df-btn"
                          disabled={Boolean(busy)}
                          onClick={() => handleFork(p.id)}
                        >
                          <IconEngine family={p.family} size={13} />
                          <span>{busy === `fork:${p.id}` ? '分叉中…' : p.label}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {agyInstalled && (
                  <section className="df-section">
                    <div className="df-section-title">发送到本机 AGY（官方 agy acp 通道）</div>
                    <div className="df-field-row">
                      <input
                        className="df-input"
                        placeholder="可选：交给 AGY 的首条任务指令…"
                        value={agyTask}
                        onChange={(e) => setAgyTask(e.target.value)}
                      />
                    </div>
                    <div className="df-inline-actions">
                      <button
                        type="button"
                        className={`df-pill${agySubmitNow ? ' is-active' : ''}`}
                        aria-pressed={agySubmitNow}
                        onClick={() => setAgySubmitNow((v) => !v)}
                      >
                        {agySubmitNow ? '发送并立即运行' : '仅创建 AGY 会话'}
                      </button>
                      <button type="button" className="df-btn df-btn--primary" disabled={Boolean(busy)} onClick={handleSendToAgy}>
                        {busy === 'agy' ? '提交中…' : agySubmitNow ? '发送到 AGY 并运行' : '在本机 AGY 创建会话'}
                      </button>
                    </div>
                    {agyReceipt && (
                      <div className="df-host-row">
                        <div className="df-host-info">
                          <strong>状态：{agyReceipt.state} · {agyReceipt.conversationId?.slice(0, 12)}</strong>
                          <span>{agyReceipt.cliCommand}</span>
                        </div>
                        <button type="button" className="df-btn" onClick={() => copyText(agyReceipt.cliCommand, 'AGY 接手命令')}>
                          复制接手命令
                        </button>
                      </div>
                    )}
                  </section>
                )}

                {herdrAgents.length > 0 && (
                  <section className="df-section">
                    <div className="df-section-title">派发到 Herdr 外部面板</div>
                    <div className="df-pill-group">
                      {herdrAgents.slice(0, 6).map((a) => {
                        const active = (herdrUid || herdrAgents[0]?.uid) === a.uid
                        return (
                          <button
                            key={a.uid}
                            type="button"
                            className={`df-pill${active ? ' is-active' : ''}`}
                            onClick={() => setHerdrUid(a.uid)}
                          >
                            {a.title} ({a.machineLabel})
                          </button>
                        )
                      })}
                    </div>
                    <div className="df-inline-actions">
                      <button type="button" className="df-btn" disabled={Boolean(busy)} onClick={handleSendToHerdr}>
                        {busy === 'herdr' ? '派发中…' : '发送交接上下文到该面板'}
                      </button>
                    </div>
                  </section>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    )
  }
}
