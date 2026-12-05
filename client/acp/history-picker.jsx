/**
 * Zed-style History Import Picker modal (`shell.overlay` slot).
 * Renders 0 DOM when closed. Uses custom engine filter pills (no native select controls),
 * instant search, workspace filter toggle, native `DshMarkdown` preview, and
 * 「导入并续聊」 / 「仅导入只读副本」 actions.
 */
import React, { useEffect, useRef, useState } from 'react'
import {
  DshMarkdown,
  ensureStyles,
  formatRelativeTime,
  IconClose,
  IconEngine,
  IconRefresh,
} from '../ui/primitives.jsx'
import { useAcpState } from './store.js'

const ENGINE_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'agy', label: 'AGY' },
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
]

export function createHistoryPickerComponent({ acpStore, getUiWorkspace }) {
  return function AcpHistoryPicker() {
    const snap = useAcpState(acpStore)
    const { open, workspaceId, cwd, query: initialQuery } = snap.picker

    const [engine, setEngine] = useState('all')
    const [query, setQuery] = useState('')
    const [onlyWorkspace, setOnlyWorkspace] = useState(false)
    const [items, setItems] = useState([])
    const [loading, setLoading] = useState(false)
    const [selectedKey, setSelectedKey] = useState(null)
    const [preview, setPreview] = useState(null)
    const [previewLoading, setPreviewLoading] = useState(false)
    const [importingMode, setImportingMode] = useState(null)
    const [error, setError] = useState(null)
    const searchRef = useRef(null)
    const fileInputRef = useRef(null)

    useEffect(() => { ensureStyles() }, [])

    useEffect(() => {
      if (!open) return
      setOnlyWorkspace(Boolean(cwd))
      if (initialQuery) setQuery(initialQuery)
      setError(null)
      setTimeout(() => searchRef.current?.focus?.(), 40)
    }, [open, cwd, initialQuery])

    useEffect(() => {
      if (!open) return
      let cancelled = false
      const timer = setTimeout(async () => {
        setLoading(true)
        setError(null)
        try {
          const res = await acpStore.sdk.listAcpHistory({
            engine,
            q: query,
            cwd: onlyWorkspace ? cwd : '',
          })
          if (cancelled) return
          const next = Array.isArray(res?.items) ? res.items : []
          setItems(next)
          setSelectedKey((prev) => (prev && next.some((x) => x.key === prev) ? prev : next[0]?.key || null))
        } catch (err) {
          if (!cancelled) setError(String(err?.message ?? err))
        } finally {
          if (!cancelled) setLoading(false)
        }
      }, query ? 150 : 0)
      return () => { cancelled = true; clearTimeout(timer) }
    }, [open, engine, query, onlyWorkspace, cwd])

    useEffect(() => {
      if (!open || !selectedKey) {
        setPreview(null)
        return
      }
      let cancelled = false
      setPreviewLoading(true)
      acpStore.sdk.previewAcpHistory(selectedKey)
        .then((res) => {
          if (!cancelled) setPreview(res)
        })
        .catch(() => {
          if (!cancelled) setPreview(null)
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false)
        })
      return () => { cancelled = true }
    }, [open, selectedKey])

    useEffect(() => {
      if (!open) return
      const onKey = (ev) => {
        if (ev.key === 'Escape') acpStore.closeHistoryPicker()
      }
      window.addEventListener('keydown', onKey)
      return () => window.removeEventListener('keydown', onKey)
    }, [open])

    if (!open) return null

    const selected = items.find((x) => x.key === selectedKey) || null

    async function handleImport(mode) {
      if (!selected || importingMode) return
      setImportingMode(mode)
      setError(null)
      try {
        const res = await acpStore.sdk.importAcpHistory({
          key: selected.key,
          mode,
          workspaceId,
          cwd: cwd || selected.cwd || '',
        })
        if (res?.binding) {
          acpStore.upsertBinding(res.binding)
          acpStore.closeHistoryPicker()
          getUiWorkspace()?.openSession?.(res.binding.sessionId)
        }
      } catch (err) {
        setError(`导入失败：${String(err?.message ?? err)}`)
      } finally {
        setImportingMode(null)
      }
    }

    async function handleFileUpload(file) {
      if (!file || importingMode) return
      if (file.size > 2 * 1024 * 1024) {
        setError('导入文件不能超过 2 MB')
        return
      }
      setImportingMode('upload')
      setError(null)
      try {
        const content = await file.text()
        const res = await acpStore.sdk.uploadAcpHistory({
          filename: file.name,
          content,
          mode: 'continue',
          workspaceId,
          cwd,
        })
        if (res?.binding) {
          acpStore.upsertBinding(res.binding)
          acpStore.closeHistoryPicker()
          getUiWorkspace()?.openSession?.(res.binding.sessionId)
        }
      } catch (err) {
        setError(`文件导入失败：${String(err?.message ?? err)}`)
      } finally {
        setImportingMode(null)
      }
    }

    async function handleRefreshLive() {
      setLoading(true)
      setError(null)
      try {
        const res = await acpStore.sdk.listAcpHistory({
          engine,
          q: query,
          cwd: onlyWorkspace ? cwd : '',
          live: '1',
        })
        const next = Array.isArray(res?.items) ? res.items : []
        setItems(next)
        setSelectedKey((prev) => (prev && next.some((x) => x.key === prev) ? prev : next[0]?.key || null))
      } catch (err) {
        setError(String(err?.message ?? err))
      } finally {
        setLoading(false)
      }
    }

    const turns = Array.isArray(preview?.turns) ? preview.turns : []

    return (
      <div
        className="df-portal df-modal-backdrop"
        role="presentation"
        onMouseDown={(ev) => {
          if (ev.target === ev.currentTarget) acpStore.closeHistoryPicker()
        }}
      >
        <div
          className="df-modal"
          role="dialog"
          aria-modal="true"
          aria-label="导入历史对话"
          onDragOver={(ev) => { ev.preventDefault() }}
          onDrop={(ev) => {
            ev.preventDefault()
            const f = ev.dataTransfer?.files?.[0]
            if (f) void handleFileUpload(f)
          }}
        >
          <div className="df-modal-head">
            <div className="df-title">
              <span>导入历史对话</span>
              <span className="df-badge">{items.length} 条</span>
            </div>
            <div className="df-modal-head-actions">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.md,.jsonl,.txt"
                style={{ display: 'none' }}
                onChange={(ev) => {
                  const f = ev.target.files?.[0]
                  ev.target.value = ''
                  if (f) void handleFileUpload(f)
                }}
              />
              <button
                type="button"
                className="df-btn"
                disabled={Boolean(importingMode)}
                onClick={() => fileInputRef.current?.click?.()}
                title="从 .dsh-chat.json / .md / .jsonl 文件导入（也支持直接拖入）"
              >
                <span>{importingMode === 'upload' ? '导入中…' : '导入文件'}</span>
              </button>
              <button
                type="button"
                className="df-btn"
                disabled={loading}
                onClick={handleRefreshLive}
                title="同时查询 ACP 原生会话列表"
              >
                <IconRefresh size={12} />
                <span>同步 ACP</span>
              </button>
              <button
                type="button"
                className="df-icon-btn"
                aria-label="关闭"
                onClick={() => acpStore.closeHistoryPicker()}
              >
                <IconClose size={15} />
              </button>
            </div>
          </div>

          <div className="df-picker-bar">
            <div className="df-pill-group" role="tablist" aria-label="引擎筛选">
              {ENGINE_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={engine === f.id}
                  className={`df-pill${engine === f.id ? ' is-active' : ''}`}
                  onClick={() => setEngine(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <input
              ref={searchRef}
              type="search"
              className="df-input"
              placeholder="搜索标题、目录或会话 ID…"
              value={query}
              onChange={(ev) => setQuery(ev.target.value)}
            />

            {cwd && (
              <button
                type="button"
                className={`df-pill${onlyWorkspace ? ' is-active' : ''}`}
                aria-pressed={onlyWorkspace}
                onClick={() => setOnlyWorkspace((v) => !v)}
              >
                仅当前工作区
              </button>
            )}
          </div>

          {error && <div className="df-modal-error">{error}</div>}

          <div className="df-picker-body">
            <div className="df-picker-list" role="listbox" aria-label="历史会话列表">
              {loading && items.length === 0 ? (
                <div className="df-empty">正在扫描本地与 ACP 会话…</div>
              ) : items.length === 0 ? (
                <div className="df-empty">
                  <strong>未找到匹配的历史对话</strong>
                  <span>切换筛选条件或关闭「仅当前工作区」查看更多记录</span>
                </div>
              ) : (
                items.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="option"
                    aria-selected={item.key === selectedKey}
                    className={`df-picker-item${item.key === selectedKey ? ' is-active' : ''}`}
                    onClick={() => setSelectedKey(item.key)}
                  >
                    <div className="df-picker-item-top">
                      <IconEngine family={item.family} size={13} />
                      <span className="df-picker-item-title">{item.title}</span>
                      <span className="df-picker-item-time">{formatRelativeTime(item.updatedAt)}</span>
                    </div>
                    <div className="df-picker-item-sub">
                      <span>{item.engineLabel}</span>
                      {item.messageCount ? <span>· {item.messageCount} 条</span> : null}
                      {item.resumable ? <span className="df-tag-ok">可续聊</span> : <span className="df-tag-muted">归档</span>}
                    </div>
                  </button>
                ))
              )}
            </div>

            <div className="df-picker-preview">
              {!selected ? (
                <div className="df-empty">选择左侧会话查看最近对话预览</div>
              ) : (
                <>
                  <div className="df-preview-meta">
                    <div className="df-preview-title">{selected.title}</div>
                    <div className="df-preview-path">{selected.cwd || '未记录目录'}</div>
                  </div>
                  <div className="df-preview-turns">
                    {previewLoading ? (
                      <div className="df-empty">正在读取对话内容…</div>
                    ) : turns.length === 0 ? (
                      <div className="df-empty">
                        {selected.source === 'acp'
                          ? '该会话来自 ACP 实时列表，暂无本地日志缓存；导入时将自动经原生协议恢复或拉取历史'
                          : '此会话暂无可预览的文本记录'}
                      </div>
                    ) : (
                      turns.slice(-12).map((t, idx) => (
                        <div key={idx} className={`df-turn df-turn--${t.role}`}>
                          <div className="df-turn-role">{t.role === 'user' ? '用户' : selected.engineLabel}</div>
                          <div className="df-turn-body">
                            <DshMarkdown text={t.text} />
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="df-modal-foot">
            <span className="df-foot-hint">
              {selected
                ? selected.resumable
                  ? '优先使用 ACP 原生恢复，不支持时自动降级为摘要续聊'
                  : '该来源无原生 ACP 服务，将以只读归档导入（导入后可 Fork 续聊）'
                : '选择一条历史记录后导入到 DSH 原生对话'}
            </span>
            <div className="df-modal-foot-actions">
              <button
                type="button"
                className="df-btn"
                disabled={!selected || Boolean(importingMode)}
                onClick={() => handleImport('readonly')}
              >
                {importingMode === 'readonly' ? '导入中…' : '仅导入只读副本'}
              </button>
              <button
                type="button"
                className="df-btn df-btn--primary"
                disabled={!selected || !selected.resumable || Boolean(importingMode)}
                onClick={() => handleImport('continue')}
              >
                {importingMode === 'continue' ? '正在导入…' : '导入并续聊'}
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }
}
