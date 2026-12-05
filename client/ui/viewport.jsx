/**
 * M7 Single-Mode Deduplicated External Agent Viewport (`mode: 'full' | 'compact'`).
 *
 * STRICT SINGLE-MODE MUTUAL EXCLUSION:
 * - `chat` (default when strong-bound structured transcript exists): DSH-native centered Chat layout
 *   (user bubble, assistant DshMarkdown, collapsible thinking, grouped collapsible tool timeline,
 *   inline ApprovalCard, and ONE bottom composer that preserves drafts across switches/errors).
 *   ZERO terminal box or quick-keys bar!
 * - `terminal` (default for plain shell / unbound TUI): Full-height ANSI visible snapshot with
 *   ZERO bottom composer textarea. Clicking the canvas activates an IME-safe native keyboard sink
 *   with strict per-pane FIFO ordering (`Esc` passes straight to the TUI; explicit "释放键盘" button
 *   or `Ctrl+Shift+Esc` releases). Always offers 1-click "在 Herdr 聚焦" / "复制 attach" for raw PTY.
 * - `diff`: Clean on-demand local/SSH Git Diff with ZERO composer clutter.
 * - `readOnlySlot`: Secondary split-comparison pin (view-only, never holds keyboard focus).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { classifyAgent } from '../../shared/attention.js'
import { AnsiScreen } from '../herdr/ansi.jsx'
import { DshMarkdown, ensureStyles, IconClose, IconEngine, IconRefresh } from './primitives.jsx'

const draftByUid = new Map()

function statusLabel(kind, rawStatus) {
  if (kind === 'needs-you') return '需要你'
  if (kind === 'running') return '运行中'
  if (kind === 'unread-done') return '已完成'
  return rawStatus || '空闲'
}

function mapDomKeyToHerdrKey(ev) {
  const k = ev.key
  if (ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    if (k.length === 1 && /[a-z]/i.test(k)) return `ctrl+${k.toLowerCase()}`
    if (k === '[' || k === 'Escape') return 'ctrl+['
  }
  switch (k) {
    case 'Enter': return 'enter'
    case 'Backspace': return 'backspace'
    case 'Tab': return ev.shiftKey ? 'shift+tab' : 'tab'
    case 'Escape': return 'escape'
    case 'ArrowUp': return 'up'
    case 'ArrowDown': return 'down'
    case 'ArrowLeft': return 'left'
    case 'ArrowRight': return 'right'
    case 'Home': return 'home'
    case 'End': return 'end'
    case 'PageUp': return 'pageup'
    case 'PageDown': return 'pagedown'
    case 'Delete': return 'delete'
    default: return null
  }
}

export function AgentViewport({
  uid,
  agentMeta = null,
  writePolicy = 'dsh-only',
  sdk,
  mode = 'full',
  initialTab = 'auto',
  readOnlySlot = false,
  onOpenInRightSidebar = null,
  onImportToDsh = null,
  onCloseSlot = null,
  onMarkSeen = null,
}) {
  const [userTab, setUserTab] = useState(initialTab === 'stream' ? 'auto' : initialTab)
  const [frame, setFrame] = useState(null)
  const [loading, setLoading] = useState(true)
  const [draft, setDraft] = useState('')
  const [composing, setComposing] = useState(false)
  const [acting, setActing] = useState(false)
  const [actionError, setActionError] = useState(null)
  const [notice, setNotice] = useState('')

  // Controlled TUI keyboard takeover state
  const [kbdActive, setKbdActive] = useState(false)
  const [kbdValue, setKbdValue] = useState('')
  const [kbdComposing, setKbdComposing] = useState(false)
  const kbdSinkRef = useRef(null)
  const kbdQueueRef = useRef(Promise.resolve())
  const pendingTextBufRef = useRef('')
  const textFlushTimerRef = useRef(null)

  const [diffData, setDiffData] = useState(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [selectedFile, setSelectedFile] = useState('')

  const scrollRef = useRef(null)
  const leaseIdRef = useRef(null)

  useEffect(() => { ensureStyles() }, [])
  useEffect(() => { setUserTab(initialTab === 'stream' ? 'auto' : initialTab) }, [initialTab, uid])

  // Restore per-pane draft when switching panes; immediately revoke keyboard takeover
  useEffect(() => {
    setDraft(uid ? (draftByUid.get(uid) || '') : '')
    setKbdActive(false)
    setKbdValue('')
    pendingTextBufRef.current = ''
    clearTimeout(textFlushTimerRef.current)
    setNotice('')
  }, [uid])

  // Revoke keyboard takeover when policy turns read-only or slot is read-only
  const isReadOnly = readOnlySlot || writePolicy === 'read-only'
  useEffect(() => {
    if (isReadOnly && kbdActive) setKbdActive(false)
  }, [isReadOnly, kbdActive])

  // Acquire ref-counted shared viewport lease + SSE stream
  useEffect(() => {
    if (!uid) return
    let cancelled = false
    let stopStream = null
    setLoading(true)
    setFrame(null)
    setActionError(null)
    setDiffData(null)
    setSelectedFile('')

    sdk.acquireViewport({ uid, tab: 'auto' })
      .then((lease) => {
        if (cancelled) {
          if (lease?.leaseId) void sdk.releaseViewport(lease.leaseId).catch(() => {})
          return
        }
        leaseIdRef.current = lease.leaseId
        stopStream = sdk.subscribeViewport(lease.leaseId, {
          frame: (data) => {
            if (cancelled) return
            setFrame(data)
            setLoading(false)
            if (data?.agent?.completionSeq) onMarkSeen?.(uid, data.agent.completionSeq)
          },
          onError: () => {
            if (!cancelled) setLoading(false)
          },
        })
      })
      .catch((err) => {
        if (!cancelled) {
          setLoading(false)
          setActionError(String(err?.message ?? err))
        }
      })

    return () => {
      cancelled = true
      stopStream?.()
      const lid = leaseIdRef.current
      leaseIdRef.current = null
      if (lid) void sdk.releaseViewport(lid).catch(() => {})
    }
  }, [uid, sdk])

  const agent = frame?.agent || agentMeta
  const kind = classifyAgent(agent, {})
  const turns = Array.isArray(frame?.turns) ? frame.turns : []
  const hasStructuredChat = turns.length > 0
  const screenText = frame?.screen || ''
  const approval = frame?.approval || null

  // Single active view mode: strictly mutually exclusive (`chat` | `terminal` | `diff`)
  const activeMode = userTab === 'diff'
    ? 'diff'
    : userTab === 'terminal'
      ? 'terminal'
      : userTab === 'chat' && hasStructuredChat
        ? 'chat'
        : (hasStructuredChat ? 'chat' : 'terminal')

  useEffect(() => {
    if (activeMode !== 'terminal' && kbdActive) setKbdActive(false)
  }, [activeMode, kbdActive])

  // Gentle auto-scroll to bottom on new frames
  useEffect(() => {
    const el = scrollRef.current
    if (!el || activeMode === 'diff') return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140
    if (nearBottom || el.scrollTop === 0) el.scrollTop = el.scrollHeight
  }, [frame?.ts, activeMode])

  const loadDiff = async (file = '') => {
    if (!uid) return
    setDiffLoading(true)
    try {
      const res = await sdk.getHerdrDiff({ uid, file })
      setDiffData(res)
      if (!file && res?.files?.[0]?.path) {
        const first = res.files[0].path
        setSelectedFile(first)
        const patchRes = await sdk.getHerdrDiff({ uid, file: first })
        setDiffData(patchRes)
      }
    } catch (err) {
      setDiffData({ files: [], patch: '', branch: '', transportError: String(err?.message ?? err) })
    } finally {
      setDiffLoading(false)
    }
  }

  useEffect(() => {
    if (activeMode === 'diff' && uid) void loadDiff(selectedFile)
  }, [activeMode, uid])

  async function sendAction(payload, { checkRevision = true } = {}) {
    if (!uid || isReadOnly) return false
    setActing(true)
    setActionError(null)
    try {
      await sdk.actHerdr({
        uid,
        ...(checkRevision && agent?.revision !== undefined ? { expectRevision: agent.revision } : {}),
        ...payload,
      })
      return true
    } catch (err) {
      if (err?.status === 409) {
        setActionError('终端状态已变化，请确认画面后重试（草稿已保留）')
      } else {
        setActionError(String(err?.message ?? err))
      }
      return false
    } finally {
      setActing(false)
    }
  }

  // Ordered per-pane FIFO queue for controlled terminal keyboard input
  function enqueueKbdOp(payload) {
    if (!uid || isReadOnly) return
    kbdQueueRef.current = kbdQueueRef.current
      .then(async () => {
        try {
          await sdk.actHerdr({ uid, ...payload })
          setActionError(null)
        } catch (err) {
          setActionError(String(err?.message ?? err))
          setKbdActive(false)
        }
      })
  }

  function flushPendingKbdText() {
    clearTimeout(textFlushTimerRef.current)
    const buf = pendingTextBufRef.current
    if (!buf) return
    pendingTextBufRef.current = ''
    enqueueKbdOp({ kind: 'text', text: buf })
  }

  function pushKbdText(str) {
    if (!str || isReadOnly) return
    pendingTextBufRef.current += str
    clearTimeout(textFlushTimerRef.current)
    textFlushTimerRef.current = setTimeout(flushPendingKbdText, 40)
  }

  function activateKeyboard() {
    if (isReadOnly) return
    setKbdActive(true)
    setTimeout(() => kbdSinkRef.current?.focus?.(), 10)
  }

  function releaseKeyboard() {
    flushPendingKbdText()
    setKbdActive(false)
    setKbdValue('')
    kbdSinkRef.current?.blur?.()
  }

  // Chat composer submit: preserves draft on error/409!
  async function handleSubmitChatPrompt() {
    const text = draft.trim()
    if (!text || isReadOnly || acting) return
    const ok = await sendAction({ kind: 'prompt', text }, { checkRevision: true })
    if (ok) {
      setDraft('')
      if (uid) draftByUid.delete(uid)
    }
  }

  async function handleFocusOrCopyAttach() {
    if (!agent) return
    if (!agent.remote) {
      try {
        await sdk.manageHerdr({ action: 'focus', uid })
        setNotice('已聚焦本机 Herdr 窗格')
        setTimeout(() => setNotice(''), 2500)
      } catch (err) {
        setActionError(String(err?.message ?? err))
      }
    } else if (agent.attachCommand) {
      try {
        await navigator.clipboard.writeText(agent.attachCommand)
        setNotice(`已复制：${agent.attachCommand}`)
        setTimeout(() => setNotice(''), 3000)
      } catch {
        setNotice(agent.attachCommand)
      }
    }
  }

  const diffLines = useMemo(() => {
    const patch = diffData?.patch || ''
    return patch ? patch.split('\n') : []
  }, [diffData?.patch])

  if (!uid) {
    return (
      <div className="df-vp df-vp--empty">
        <div className="df-empty">
          <strong>选择一个外部 Agent</strong>
          <span>结构化 Agent 以 DSH 原生对话展示，普通终端直通受控键盘，绝不污染 DSH 侧栏。</span>
        </div>
      </div>
    )
  }

  return (
    <div className={`df-vp df-vp--${mode}${readOnlySlot ? ' df-vp--ro' : ''}`}>
      <div className="df-vp-head">
        <div className="df-vp-ident">
          <span className={`df-status-dot df-status-dot--${kind}`} />
          <IconEngine family={agent?.family || 'custom'} size={15} />
          <span className="df-vp-title">{agent?.title || uid}</span>
          <span className="df-badge">{agent?.machineLabel || '本机'}</span>
          {readOnlySlot && <span className="df-badge">只读对比</span>}
          {diffData?.branch && <span className="df-badge">{diffData.branch}</span>}
          <span className={`df-status-pill df-status-pill--${kind}`}>{statusLabel(kind, agent?.status)}</span>
        </div>

        <div className="df-vp-actions">
          {!readOnlySlot && mode === 'full' && onOpenInRightSidebar && (
            <button type="button" className="df-btn" onClick={() => onOpenInRightSidebar(uid, activeMode === 'chat' ? 'stream' : activeMode)} title="在 DSH 对话右侧栏打开">
              对话旁打开
            </button>
          )}
          {!readOnlySlot && onImportToDsh && (
            <button
              type="button"
              className="df-btn"
              disabled={acting}
              onClick={async () => {
                setActing(true)
                setActionError(null)
                try { await onImportToDsh(uid, agent) } catch (err) { setActionError(String(err?.message ?? err)) } finally { setActing(false) }
              }}
              title="将当前外部 Agent 作为独立副本导入 DSH 共享对话"
            >
              导入 DSH
            </button>
          )}
          <button
            type="button"
            className="df-btn"
            onClick={handleFocusOrCopyAttach}
            title={agent?.remote ? '复制远程 herdr --remote 命令在原生终端接管完整 PTY' : '切回本机 Herdr 窗口聚焦该窗格'}
          >
            {agent?.remote ? '复制 attach' : 'Herdr 聚焦'}
          </button>
          {!readOnlySlot && (
            <button
              type="button"
              className="df-btn df-btn--danger"
              disabled={isReadOnly || acting}
              onClick={() => void sendAction({ kind: 'keys', keys: ['ctrl+c'] }, { checkRevision: false })}
              title="发送 Ctrl+C 中断当前操作"
            >
              中断
            </button>
          )}
          {onCloseSlot && (
            <button type="button" className="df-icon-btn" aria-label="关闭对比视口" onClick={onCloseSlot}>
              <IconClose size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="df-vp-subbar">
        <div className="df-pill-group" role="tablist" aria-label="视口模式">
          {hasStructuredChat && (
            <button type="button" role="tab" aria-selected={activeMode === 'chat'} className={`df-pill${activeMode === 'chat' ? ' is-active' : ''}`} onClick={() => setUserTab('chat')}>
              对话
            </button>
          )}
          <button type="button" role="tab" aria-selected={activeMode === 'terminal'} className={`df-pill${activeMode === 'terminal' ? ' is-active' : ''}`} onClick={() => setUserTab('terminal')}>
            终端
          </button>
          <button type="button" role="tab" aria-selected={activeMode === 'diff'} className={`df-pill${activeMode === 'diff' ? ' is-active' : ''}`} onClick={() => setUserTab('diff')}>
            Diff{diffData?.files?.length ? ` (${diffData.files.length})` : ''}
          </button>
        </div>
        <div className="df-inline-actions">
          {activeMode === 'terminal' && !isReadOnly && (
            kbdActive ? (
              <button type="button" className="df-pill is-active" onClick={releaseKeyboard} title="Esc 已直通终端应用；点击此处或按 Ctrl+Shift+Esc 释放键盘">
                键盘已接管 · 释放
              </button>
            ) : (
              <button type="button" className="df-btn" onClick={activateKeyboard} title="点击终端画面直接向 PTY 输入（支持中文 IME 与方向键/Esc）">
                接管键盘
              </button>
            )
          )}
          <span className="df-vp-cwd" title={agent?.cwd || ''}>{agent?.cwd || ''}</span>
        </div>
      </div>

      {notice && <div className="df-inline-bar df-inline-bar--muted">{notice}</div>}

      <div ref={scrollRef} className="df-vp-body">
        {loading && !frame ? (
          <div className="df-empty">正在连接外部 Agent 视口…</div>
        ) : frame?.ok === false ? (
          <div className="df-empty">
            <strong>{frame.error || '外部 Agent 视口不可用'}</strong>
            <span>请检查目标主机或刷新名册后重试</span>
          </div>
        ) : activeMode === 'chat' ? (
          <div className="df-chat-col">
            {turns.map((t, idx) => (
              <div key={idx} className={`df-chat-msg df-chat-msg--${t.role}`}>
                {t.role === 'user' ? (
                  <div className="df-chat-user-bubble">{t.text}</div>
                ) : (
                  <div className="df-chat-asst">
                    {t.reasoning && (
                      <details className="df-reasoning">
                        <summary>思考过程</summary>
                        <div className="df-reasoning-body">{t.reasoning}</div>
                      </details>
                    )}
                    {Array.isArray(t.tools) && t.tools.length > 0 && (
                      <details className="df-tools-group">
                        <summary>已执行 {t.tools.length} 项工具</summary>
                        <div className="df-tools-list">
                          {t.tools.map((tl, ti) => (
                            <div key={ti} className="df-tool-row">
                              <code>{tl.name}</code>
                              {tl.summary && <span>{String(tl.summary).slice(0, 72)}</span>}
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                    {t.text && (
                      <div className="df-turn-body">
                        <DshMarkdown text={t.text} />
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : activeMode === 'terminal' ? (
          <div
            className={`df-term-stage${kbdActive ? ' is-kbd' : ''}`}
            onClick={() => { if (!isReadOnly) activateKeyboard() }}
          >
            <input
              ref={kbdSinkRef}
              type="text"
              className="df-kbd-sink"
              aria-label="终端受控键盘输入"
              disabled={isReadOnly}
              value={kbdValue}
              onFocus={() => { if (!isReadOnly) setKbdActive(true) }}
              onBlur={() => {
                flushPendingKbdText()
                setKbdActive(false)
                setKbdValue('')
              }}
              onCompositionStart={() => setKbdComposing(true)}
              onCompositionEnd={(ev) => {
                setKbdComposing(false)
                const txt = ev.data || ev.currentTarget.value
                setKbdValue('')
                if (txt) pushKbdText(txt)
              }}
              onChange={(ev) => {
                const v = ev.target.value
                if (kbdComposing) {
                  setKbdValue(v)
                  return
                }
                setKbdValue('')
                if (v) pushKbdText(v)
              }}
              onPaste={(ev) => {
                const clip = ev.clipboardData?.getData('text')
                if (clip) {
                  ev.preventDefault()
                  flushPendingKbdText()
                  enqueueKbdOp({ kind: 'text', text: clip })
                }
              }}
              onKeyDown={(ev) => {
                if (kbdComposing) return
                // Explicit non-conflicting exit chord: Ctrl+Shift+Esc releases keyboard; plain Esc goes to TUI app!
                if (ev.ctrlKey && ev.shiftKey && ev.key === 'Escape') {
                  ev.preventDefault()
                  releaseKeyboard()
                  return
                }
                const mapped = mapDomKeyToHerdrKey(ev)
                if (mapped) {
                  ev.preventDefault()
                  flushPendingKbdText()
                  enqueueKbdOp({ kind: 'keys', keys: [mapped] })
                }
              }}
            />
            <AnsiScreen text={screenText} />
            {frame?.truncated && (
              <div className="df-term-note">当前为可见屏快照（历史行已截断）· 需完整交互请点击上方「{agent?.remote ? '复制 attach' : 'Herdr 聚焦'}」</div>
            )}
          </div>
        ) : (
          <div className="df-diff-wrap">
            <div className="df-diff-bar">
              <span>
                {diffData?.transportError
                  ? `读取 Diff 失败：${diffData.transportError}`
                  : diffData?.files?.length
                    ? `${diffData.files.length} 个变更文件${diffData.stagedOnly ? '（仅暂存区）' : ''}`
                    : '工作区干净（无未提交变更）'}
              </span>
              <button type="button" className="df-btn" disabled={diffLoading} onClick={() => loadDiff(selectedFile)}>
                <IconRefresh size={12} />
                <span>刷新</span>
              </button>
            </div>
            {diffData?.files?.length > 0 && (
              <div className="df-diff-split">
                <div className="df-diff-files">
                  {diffData.files.map((f) => (
                    <button
                      key={f.path}
                      type="button"
                      className={`df-diff-file${selectedFile === f.path ? ' is-active' : ''}`}
                      onClick={() => {
                        setSelectedFile(f.path)
                        void loadDiff(f.path)
                      }}
                    >
                      <span className="df-diff-file-name" title={f.path}>{f.path}</span>
                      <span className="df-diff-counts">
                        {f.added > 0 && <span className="df-diff-add">+{f.added}</span>}
                        {f.removed > 0 && <span className="df-diff-del">-{f.removed}</span>}
                      </span>
                    </button>
                  ))}
                </div>
                <pre className="df-diff-patch">
                  {diffLoading ? '正在加载 Diff…' : diffLines.length === 0 ? '无文本差异（可能为未跟踪或二进制文件）' : diffLines.map((line, i) => {
                    const cls = line.startsWith('+') && !line.startsWith('+++')
                      ? 'df-dl-add'
                      : line.startsWith('-') && !line.startsWith('---')
                        ? 'df-dl-del'
                        : line.startsWith('@@')
                          ? 'df-dl-hunk'
                          : ''
                    return <div key={i} className={cls}>{line || ' '}</div>
                  })}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>

      {!readOnlySlot && approval && activeMode !== 'diff' && (
        <div className="df-approval-card" role="region" aria-label="等待审批">
          <div className="df-approval-q">{approval.question}</div>
          <div className="df-approval-opts">
            {approval.options.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`df-btn${opt.danger ? ' df-btn--danger' : ' df-btn--primary'}`}
                disabled={isReadOnly || acting}
                onClick={() => void sendAction({ kind: 'answer', keys: opt.sendKeys }, { checkRevision: true })}
              >
                {opt.key}. {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {actionError && <div className="df-vp-error">{actionError}</div>}

      {/* STRICT DEDUPLICATION: bottom composer renders ONLY in `chat` mode (NEVER in `terminal` or `diff` or `readOnlySlot`) */}
      {!readOnlySlot && activeMode === 'chat' && (
        <div className="df-composer">
          <textarea
            className="df-composer-input"
            rows={mode === 'compact' ? 1 : 2}
            disabled={isReadOnly || acting}
            placeholder={isReadOnly ? '当前为只读观察模式（可在右上角「设置」放开写入）' : '回复此外部 Agent…（Enter 发送，Shift+Enter 换行）'}
            value={draft}
            onChange={(ev) => {
              const next = ev.target.value
              setDraft(next)
              if (uid) {
                if (next) draftByUid.set(uid, next)
                else draftByUid.delete(uid)
              }
            }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter' && !ev.shiftKey && !composing) {
                ev.preventDefault()
                void handleSubmitChatPrompt()
              }
            }}
          />
          <button
            type="button"
            className="df-btn df-btn--primary"
            disabled={isReadOnly || acting || !draft.trim()}
            onClick={() => void handleSubmitChatPrompt()}
          >
            {acting ? '发送中…' : '发送'}
          </button>
        </div>
      )}
    </div>
  )
}
