/**
 * Reusable zero-write external agent viewport (`mode: 'full' | 'compact'`).
 * Shared between the left-nav "外部 Agent" 2-pane workbench (M2) and the right-sidebar `fleet-pane` tab (M3).
 *
 * Acquires a ref-counted server ViewportLease on mount and releases it deterministically on unmount/uid change.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { stripAnsi } from '../../shared/approval-options.js'
import { classifyAgent } from '../../shared/attention.js'
import { AnsiScreen } from '../herdr/ansi.jsx'
import { DshMarkdown, ensureStyles, IconEngine, IconRefresh } from './primitives.jsx'

const QUICK_KEYS = [
  { label: 'Enter', keys: ['enter'] },
  { label: 'Esc', keys: ['escape'] },
  { label: '↑', keys: ['up'] },
  { label: '↓', keys: ['down'] },
  { label: 'Tab', keys: ['tab'] },
  { label: 'y', keys: ['y', 'enter'] },
  { label: 'n', keys: ['n', 'enter'] },
  { label: 'Ctrl+C', keys: ['ctrl+c'], danger: true },
]

function statusLabel(kind, rawStatus) {
  if (kind === 'needs-you') return '需要你'
  if (kind === 'running') return '运行中'
  if (kind === 'unread-done') return '已完成'
  return rawStatus || '空闲'
}

export function AgentViewport({
  uid,
  agentMeta = null,
  writePolicy = 'dsh-only',
  sdk,
  mode = 'full',
  initialTab = 'stream',
  onOpenInRightSidebar = null,
  onImportToDsh = null,
  onStartDshSession = null,
  onMarkSeen = null,
}) {
  const [tab, setTab] = useState(initialTab)
  const [frame, setFrame] = useState(null)
  const [loading, setLoading] = useState(true)
  const [draft, setDraft] = useState('')
  const [composing, setComposing] = useState(false)
  const [acting, setActing] = useState(false)
  const [actionError, setActionError] = useState(null)

  const [diffData, setDiffData] = useState(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [selectedFile, setSelectedFile] = useState('')

  const scrollRef = useRef(null)
  const leaseIdRef = useRef(null)

  useEffect(() => { ensureStyles() }, [])
  useEffect(() => { setTab(initialTab) }, [initialTab])

  // Acquire ref-counted viewport lease + live SSE stream; release cleanly on unmount or uid change
  useEffect(() => {
    if (!uid) return
    let cancelled = false
    let stopStream = null
    setLoading(true)
    setFrame(null)
    setActionError(null)
    setDiffData(null)
    setSelectedFile('')

    sdk.acquireViewport({ uid, tab: 'stream' })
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
            if (data?.agent?.completionSeq) {
              onMarkSeen?.(uid, data.agent.completionSeq)
            }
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

  // Auto-scroll stream/terminal gently to bottom on new frame
  useEffect(() => {
    const el = scrollRef.current
    if (!el || tab === 'diff') return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140
    if (nearBottom || el.scrollTop === 0) {
      el.scrollTop = el.scrollHeight
    }
  }, [frame?.ts, tab])

  // On-demand Git Diff fetch when Diff tab is active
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
    } catch {
      setDiffData({ files: [], patch: '', branch: '' })
    } finally {
      setDiffLoading(false)
    }
  }

  useEffect(() => {
    if (tab === 'diff' && uid) void loadDiff(selectedFile)
  }, [tab, uid])

  const agent = frame?.agent || agentMeta
  const kind = classifyAgent(agent, {})
  const turns = Array.isArray(frame?.turns) ? frame.turns : []
  const screenText = frame?.screen || ''
  const approval = frame?.approval || null
  const isReadOnly = writePolicy === 'read-only'

  async function sendAction(payload) {
    if (!uid || acting) return
    setActing(true)
    setActionError(null)
    try {
      await sdk.actHerdr({
        uid,
        expectRevision: agent?.revision,
        ...payload,
      })
    } catch (err) {
      if (err?.status === 409) {
        setActionError('终端状态已变化，请确认画面后重试')
      } else {
        setActionError(String(err?.message ?? err))
      }
    } finally {
      setActing(false)
    }
  }

  async function handleSubmitPrompt() {
    const text = draft.trim()
    if (!text || isReadOnly || acting) return
    setDraft('')
    await sendAction({ kind: 'prompt', text })
  }

  function handleStartDshWithContext() {
    if (!onStartDshSession || !agent) return
    const lastTurn = turns[turns.length - 1]
    const snippet = lastTurn?.text
      ? lastTurn.text.slice(0, 1200)
      : stripAnsi(screenText).trim().slice(-1200)
    const prompt = [
      `继续处理来自外部 Agent「${agent.title}」（${agent.machineLabel}，目录：${agent.cwd || '未知'}）的工作：`,
      '',
      snippet ? `最近上下文：\n${snippet}` : '',
    ].filter(Boolean).join('\n')
    onStartDshSession(prompt)
  }

  const diffLines = useMemo(() => {
    const patch = diffData?.patch || ''
    if (!patch) return []
    return patch.split('\n')
  }, [diffData?.patch])

  if (!uid) {
    return (
      <div className="df-vp df-vp--empty">
        <div className="df-empty">
          <strong>选择一个外部 Agent</strong>
          <span>实时查看对话流、ANSI 终端画面与 Git Diff，按需接管，绝不污染 DSH 侧栏会话。</span>
        </div>
      </div>
    )
  }

  return (
    <div className={`df-vp df-vp--${mode}`}>
      <div className="df-vp-head">
        <div className="df-vp-ident">
          <span className={`df-status-dot df-status-dot--${kind}`} />
          <IconEngine family={agent?.family || 'custom'} size={15} />
          <span className="df-vp-title">{agent?.title || uid}</span>
          <span className="df-badge">{agent?.machineLabel || '本机'}</span>
          {diffData?.branch && <span className="df-badge">{diffData.branch}</span>}
          <span className={`df-status-pill df-status-pill--${kind}`}>{statusLabel(kind, agent?.status)}</span>
        </div>

        <div className="df-vp-actions">
          {mode === 'full' && onOpenInRightSidebar && (
            <button
              type="button"
              className="df-btn"
              onClick={() => onOpenInRightSidebar(uid, tab)}
              title="在 DSH 对话右侧栏打开此 Agent"
            >
              在对话旁打开
            </button>
          )}
          {onImportToDsh ? (
            <button
              type="button"
              className="df-btn"
              disabled={acting}
              onClick={async () => {
                setActing(true)
                setActionError(null)
                try {
                  await onImportToDsh(uid, agent)
                } catch (err) {
                  setActionError(String(err?.message ?? err))
                } finally {
                  setActing(false)
                }
              }}
              title="将当前外部 Agent 对话作为独立副本导入 DSH 继续对话（未点击前绝不写入 DSH）"
            >
              导入为 DSH 对话
            </button>
          ) : onStartDshSession && (
            <button
              type="button"
              className="df-btn"
              onClick={handleStartDshWithContext}
              title="带当前上下文新建一条 DSH 原生对话"
            >
              带上下文开新对话
            </button>
          )}
          <button
            type="button"
            className="df-btn df-btn--danger"
            disabled={isReadOnly || acting}
            onClick={() => sendAction({ kind: 'keys', keys: ['ctrl+c'] })}
            title="发送 Ctrl+C 中断当前操作"
          >
            中断
          </button>
        </div>
      </div>

      <div className="df-vp-subbar">
        <div className="df-pill-group" role="tablist" aria-label="视口视图">
          <button type="button" role="tab" aria-selected={tab === 'stream'} className={`df-pill${tab === 'stream' ? ' is-active' : ''}`} onClick={() => setTab('stream')}>
            对话流
          </button>
          <button type="button" role="tab" aria-selected={tab === 'terminal'} className={`df-pill${tab === 'terminal' ? ' is-active' : ''}`} onClick={() => setTab('terminal')}>
            终端
          </button>
          <button type="button" role="tab" aria-selected={tab === 'diff'} className={`df-pill${tab === 'diff' ? ' is-active' : ''}`} onClick={() => setTab('diff')}>
            Diff{diffData?.files?.length ? ` (${diffData.files.length})` : ''}
          </button>
        </div>
        <span className="df-vp-cwd" title={agent?.cwd || ''}>{agent?.cwd || ''}</span>
      </div>

      <div ref={scrollRef} className="df-vp-body">
        {loading && !frame ? (
          <div className="df-empty">正在连接外部 Agent 视口…</div>
        ) : tab === 'stream' ? (
          turns.length > 0 ? (
            <div className="df-stream">
              {turns.map((t, idx) => (
                <div key={idx} className={`df-turn df-turn--${t.role}`}>
                  <div className="df-turn-role">{t.role === 'user' ? '用户' : (agent?.title || 'Agent')}</div>
                  {t.reasoning && (
                    <details className="df-reasoning">
                      <summary>思考过程</summary>
                      <div className="df-reasoning-body">{t.reasoning}</div>
                    </details>
                  )}
                  {Array.isArray(t.tools) && t.tools.length > 0 && (
                    <div className="df-tool-pills">
                      {t.tools.map((tl, ti) => (
                        <span key={ti} className="df-badge">{tl.name}{tl.summary ? `: ${String(tl.summary).slice(0, 42)}` : ''}</span>
                      ))}
                    </div>
                  )}
                  {t.text && (
                    <div className="df-turn-body">
                      <DshMarkdown text={t.text} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="df-stream-fallback">
              <div className="df-stream-hint">该 Agent 暂无独立 JSONL 对话日志，已自动展示实时终端输出：</div>
              <AnsiScreen text={screenText} />
            </div>
          )
        ) : tab === 'terminal' ? (
          <div className="df-term-wrap">
            <AnsiScreen text={screenText} />
          </div>
        ) : (
          <div className="df-diff-wrap">
            <div className="df-diff-bar">
              <span>{diffData?.files?.length ? `${diffData.files.length} 个变更文件` : '工作区干净（无未提交变更）'}</span>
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

      {tab === 'terminal' && (
        <div className="df-quick-keys-bar" role="toolbar" aria-label="快捷按键">
          {QUICK_KEYS.map((qk) => (
            <button
              key={qk.label}
              type="button"
              className={`df-btn${qk.danger ? ' df-btn--danger' : ''}`}
              disabled={isReadOnly || acting}
              onClick={() => sendAction({ kind: 'keys', keys: qk.keys })}
            >
              {qk.label}
            </button>
          ))}
        </div>
      )}

      {approval && (
        <div className="df-approval-card" role="region" aria-label="等待审批">
          <div className="df-approval-q">{approval.question}</div>
          <div className="df-approval-opts">
            {approval.options.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`df-btn${opt.danger ? ' df-btn--danger' : ' df-btn--primary'}`}
                disabled={isReadOnly || acting}
                onClick={() => sendAction({ kind: 'answer', keys: opt.sendKeys })}
              >
                {opt.key}. {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {actionError && <div className="df-vp-error">{actionError}</div>}

      <div className="df-composer">
        <textarea
          className="df-composer-input"
          rows={mode === 'compact' ? 1 : 2}
          disabled={isReadOnly || acting}
          placeholder={isReadOnly ? '当前为只读观察模式（可在右上角「设置」中切换写入策略）' : '向该外部 Agent 发送指令…（Enter 发送，Shift+Enter 换行）'}
          value={draft}
          onChange={(ev) => setDraft(ev.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter' && !ev.shiftKey && !composing) {
              ev.preventDefault()
              void handleSubmitPrompt()
            }
          }}
        />
        <button
          type="button"
          className="df-btn df-btn--primary"
          disabled={isReadOnly || acting || !draft.trim()}
          onClick={handleSubmitPrompt}
        >
          {acting ? '发送中…' : '发送'}
        </button>
      </div>
    </div>
  )
}
