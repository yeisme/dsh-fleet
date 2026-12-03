/**
 * V25 Shared Zed-Style ACP History Picker (`src/bridge/acp-history-picker.jsx`).
 *
 * - Mounted in `portal-root` when open; returns `null` when closed (0 DOM nodes).
 * - Imperative bus (`openAcpHistoryPicker` / `closeAcpHistoryPicker` / `subscribeAcpHistoryPicker`)
 *   so workspace context menus, `ModelSelect`, and 「节点与引擎」 can open it with pre-selected
 *   `workspacePath` / `engine`.
 * - Strictly uses Fleet SDK (`createFleetApiClient` + `getSharedFleetStore()`).
 */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { getSharedFleetStore } from '../fleet/store-client.js'
import { createFleetApiClient } from '../sdk/fleet-api-client.js'
import { AppleSelect } from '../ui/primitives/apple-select.jsx'
import {
  AgentGlyph,
  IconAlert,
  IconCheck,
  IconClose,
  IconEye,
  IconFolder,
  IconHistory,
  IconMessage,
  IconPlay,
  IconRefresh,
  IconSpinner,
} from '../ui/primitives/icons.jsx'
import { getPortalRoot } from '../ui/primitives/portal-root.js'
import { ensureFleetStyles } from '../ui/styles/index.js'
import { openBridgedSession, refreshBridgeBindings } from './fleet-bridge-store.js'

const ENGINE_OPTIONS = Object.freeze([
  { value: 'all', label: '全部引擎' },
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'opencode', label: 'OpenCode' },
  { value: 'agy', label: 'AGY' },
  { value: 'pi', label: 'Pi' },
])

const HISTORY_TURNS_OPTIONS = Object.freeze([
  { value: '50', label: '最近 50 轮' },
  { value: '100', label: '最近 100 轮' },
  { value: '200', label: '最近 200 轮（默认）' },
  { value: '500', label: '最近 500 轮' },
])

const DEFAULT_HISTORY_TURNS = 200
const IMPORT_POLL_INTERVAL_MS = 250
const IMPORT_POLL_MAX_ATTEMPTS = 24

/* ------------------------------------------------------------------------- Imperative Picker Bus */

let pickerState = Object.freeze({
  open: false,
  workspacePath: '',
  engine: 'all',
  openSeq: 0,
})
const pickerListeners = new Set()

function emitPickerState() {
  for (const fn of pickerListeners) {
    try { fn(pickerState) } catch { /* isolate subscriber errors */ }
  }
}

export function getAcpHistoryPickerState() {
  return pickerState
}

export function subscribeAcpHistoryPicker(fn) {
  if (typeof fn !== 'function') return () => {}
  pickerListeners.add(fn)
  return () => {
    pickerListeners.delete(fn)
  }
}

export function openAcpHistoryPicker({ workspacePath = '', engine = 'all' } = {}) {
  const cleanWs = typeof workspacePath === 'string' ? workspacePath.trim() : ''
  const cleanEngine = typeof engine === 'string' && engine.trim() ? engine.trim().toLowerCase() : 'all'
  pickerState = Object.freeze({
    open: true,
    workspacePath: cleanWs,
    engine: cleanEngine,
    openSeq: pickerState.openSeq + 1,
  })
  emitPickerState()
  return pickerState
}

export function closeAcpHistoryPicker() {
  if (!pickerState.open) return pickerState
  pickerState = Object.freeze({
    ...pickerState,
    open: false,
  })
  emitPickerState()
  return pickerState
}

/* ------------------------------------------------------------------------- Formatting & Badges */

function shortWorkspaceLabel(rawPath) {
  const clean = String(rawPath ?? '').trim().replace(/\/+$/, '')
  if (!clean) return '未指定工作区'
  const parts = clean.split(/[\\/]/).filter(Boolean)
  if (parts.length <= 2) return clean
  return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`
}

function formatRelativeTime(ts) {
  const num = Number(ts)
  if (!Number.isFinite(num) || num <= 0) return ''
  const diffMs = Math.max(0, Date.now() - num)
  const mins = Math.floor(diffMs / 60000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins} 分钟前`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs} 小时前`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days} 天前`
  const months = Math.floor(days / 30)
  return `${months} 个月前`
}

export function resolveHistoryCapabilityBadge(item) {
  if (!item || typeof item !== 'object') {
    return { kind: 'readonly', label: '仅只读' }
  }
  if (item.importedSessionId) {
    return { kind: 'imported', label: '已导入' }
  }
  const resume = String(item.capabilities?.resume ?? '').trim().toLowerCase()
  const engine = String(item.engine ?? '').trim().toLowerCase()
  if (resume === 'acp-resume' || resume === 'acp-load') {
    return { kind: 'l1', label: 'L1 续聊' }
  }
  if (resume === 'summary' || resume === 'adapter-hook' || engine === 'agy') {
    return { kind: 'l3', label: '摘要续聊' }
  }
  return { kind: 'readonly', label: '仅只读' }
}

function badgeColors(kind) {
  if (kind === 'imported') {
    return {
      bg: 'color-mix(in srgb, var(--fl-tone-ok, #16a34a) 12%, transparent)',
      fg: 'var(--fl-tone-ok, #15803d)',
      border: 'color-mix(in srgb, var(--fl-tone-ok, #16a34a) 28%, transparent)',
    }
  }
  if (kind === 'l1') {
    return {
      bg: 'color-mix(in srgb, var(--fl-accent, var(--fleet-accent)) 12%, transparent)',
      fg: 'var(--fl-accent, var(--fleet-accent))',
      border: 'color-mix(in srgb, var(--fl-accent, var(--fleet-accent)) 28%, transparent)',
    }
  }
  if (kind === 'l3') {
    return {
      bg: 'color-mix(in srgb, var(--fl-tone-warn, #d97706) 12%, transparent)',
      fg: 'var(--fl-tone-warn, #b45309)',
      border: 'color-mix(in srgb, var(--fl-tone-warn, #d97706) 28%, transparent)',
    }
  }
  return {
    bg: 'var(--fleet-bg-subtle)',
    fg: 'var(--fleet-text-2)',
    border: 'var(--fleet-border)',
  }
}

function resolveDefaultClient(apiClient) {
  if (apiClient) return apiClient
  const shared = getSharedFleetStore()
  return createFleetApiClient({ adapter: shared?.transport })
}

/* ------------------------------------------------------------------------- Styles */

const OVERLAY_STYLE = {
  position: 'fixed',
  inset: 0,
  zIndex: 10020,
  background: 'rgba(15, 23, 42, 0.42)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 20,
  pointerEvents: 'auto',
}

const DIALOG_STYLE = {
  width: 'min(920px, calc(100vw - 32px))',
  height: 'min(620px, calc(100vh - 48px))',
  borderRadius: 12,
  border: '1px solid var(--fleet-border)',
  background: 'var(--fl-bg-popover-solid, var(--fleet-bg))',
  color: 'var(--fleet-text)',
  boxShadow: '0 20px 54px rgba(0, 0, 0, 0.28)',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
}

const HEADER_STYLE = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  padding: '12px 16px',
  borderBottom: '1px solid var(--fleet-border)',
  flexShrink: 0,
}

const TOOLBAR_STYLE = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '10px 16px',
  borderBottom: '1px solid var(--fleet-border)',
  flexWrap: 'wrap',
  flexShrink: 0,
}

const BODY_STYLE = {
  display: 'grid',
  gridTemplateColumns: 'minmax(290px, 1.05fr) minmax(320px, 1fr)',
  flex: 1,
  minHeight: 0,
  overflow: 'hidden',
}

const LIST_PANE_STYLE = {
  borderRight: '1px solid var(--fleet-border)',
  overflowY: 'auto',
  padding: 8,
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const PREVIEW_PANE_STYLE = {
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  overflow: 'hidden',
  padding: 14,
  gap: 10,
}

/* ------------------------------------------------------------------------- Component */

export function AcpHistoryPicker({
  apiClient = null,
  openSession = openBridgedSession,
  onClose = null,
} = {}) {
  const bus = useSyncExternalStore(
    subscribeAcpHistoryPicker,
    getAcpHistoryPickerState,
    getAcpHistoryPickerState,
  )

  const [engineFilter, setEngineFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [workspaceOnly, setWorkspaceOnly] = useState(true)
  const [items, setItems] = useState([])
  const [loadingList, setLoadingList] = useState(false)
  const [listError, setListError] = useState('')
  const [selectedKey, setSelectedKey] = useState('')

  const [previewData, setPreviewData] = useState(null)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [previewError, setPreviewError] = useState('')

  const [historyTurns, setHistoryTurns] = useState(DEFAULT_HISTORY_TURNS)
  const [importBusyMode, setImportBusyMode] = useState('')
  const [importProgress, setImportProgress] = useState('')
  const [importError, setImportError] = useState('')
  const [degradedNotice, setDegradedNotice] = useState(null)

  const mountedRef = useRef(true)
  const listReqIdRef = useRef(0)
  const previewReqIdRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!bus.open) return
    ensureFleetStyles()
    setEngineFilter(bus.engine || 'all')
    setWorkspaceOnly(Boolean(bus.workspacePath))
    setQuery('')
    setListError('')
    setImportError('')
    setImportProgress('')
    setDegradedNotice(null)
  }, [bus.open, bus.openSeq, bus.engine, bus.workspacePath])

  const handleClose = () => {
    closeAcpHistoryPicker()
    onClose?.()
  }

  useEffect(() => {
    if (!bus.open) return undefined
    const doc = globalThis.document
    if (!doc || typeof doc.addEventListener !== 'function') return undefined
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        handleClose()
      }
    }
    doc.addEventListener('keydown', onKeyDown)
    return () => doc.removeEventListener('keydown', onKeyDown)
  }, [bus.open])

  const loadHistory = async ({ refresh = false } = {}) => {
    const reqId = ++listReqIdRef.current
    setLoadingList(true)
    setListError('')
    try {
      const client = resolveDefaultClient(apiClient)
      const listFn = client?.acp?.listHistory
      if (typeof listFn !== 'function') {
        if (mountedRef.current && reqId === listReqIdRef.current) {
          setItems([])
          setListError('当前后端暂不支持历史对话索引接口')
        }
        return
      }
      const params = {
        limit: 80,
        ...(workspaceOnly && bus.workspacePath ? { workspacePath: bus.workspacePath } : {}),
        ...(engineFilter && engineFilter !== 'all' ? { engine: engineFilter } : {}),
        ...(query.trim() ? { q: query.trim() } : {}),
        ...(refresh ? { refresh: true } : {}),
      }
      const res = await listFn(params)
      if (!mountedRef.current || reqId !== listReqIdRef.current) return
      if (!res || res.ok === false) {
        setItems([])
        setListError(String(res?.message || res?.reason || '加载历史对话失败'))
        return
      }
      const nextItems = Array.isArray(res.items) ? res.items : []
      setItems(nextItems)
      setSelectedKey((prev) => {
        if (prev && nextItems.some((it) => it.key === prev)) return prev
        return nextItems[0]?.key || ''
      })
    } catch (error) {
      if (!mountedRef.current || reqId !== listReqIdRef.current) return
      setItems([])
      setListError(String(error?.message || error || '加载历史对话失败'))
    } finally {
      if (mountedRef.current && reqId === listReqIdRef.current) {
        setLoadingList(false)
      }
    }
  }

  useEffect(() => {
    if (!bus.open) return
    void loadHistory({ refresh: false })
  }, [bus.open, bus.openSeq, bus.workspacePath, workspaceOnly, engineFilter, query, apiClient])

  const selectedItem = useMemo(
    () => items.find((it) => it.key === selectedKey) || null,
    [items, selectedKey],
  )

  useEffect(() => {
    if (!bus.open || !selectedItem?.key) {
      setPreviewData(null)
      setPreviewError('')
      setLoadingPreview(false)
      return
    }
    const reqId = ++previewReqIdRef.current
    setLoadingPreview(true)
    setPreviewError('')
    setDegradedNotice(null)
    setImportError('')
    const client = resolveDefaultClient(apiClient)
    const previewFn = client?.acp?.previewHistory
    if (typeof previewFn !== 'function') {
      setPreviewData({
        key: selectedItem.key,
        lastUser: selectedItem.lastUser || '',
        lastAssistant: selectedItem.lastAssistant || '',
        frames: [],
      })
      setLoadingPreview(false)
      return
    }
    Promise.resolve()
      .then(() => previewFn(selectedItem.key, { turns: 1 }))
      .then((res) => {
        if (!mountedRef.current || reqId !== previewReqIdRef.current) return
        if (!res || res.ok === false) {
          setPreviewData({
            key: selectedItem.key,
            lastUser: selectedItem.lastUser || '',
            lastAssistant: selectedItem.lastAssistant || '',
            frames: [],
          })
          setPreviewError(String(res?.message || res?.reason || ''))
          return
        }
        setPreviewData(res)
      })
      .catch((error) => {
        if (!mountedRef.current || reqId !== previewReqIdRef.current) return
        setPreviewData({
          key: selectedItem.key,
          lastUser: selectedItem.lastUser || '',
          lastAssistant: selectedItem.lastAssistant || '',
          frames: [],
        })
        setPreviewError(String(error?.message || error || ''))
      })
      .finally(() => {
        if (mountedRef.current && reqId === previewReqIdRef.current) {
          setLoadingPreview(false)
        }
      })
  }, [bus.open, selectedItem?.key, apiClient])

  if (!bus.open) return null

  const pollImportUntilSettled = async (client, initialRes) => {
    let current = initialRes
    const getImportFn = client?.acp?.getImport
    if (!current?.importId || typeof getImportFn !== 'function') return current
    for (let attempt = 0; attempt < IMPORT_POLL_MAX_ATTEMPTS; attempt += 1) {
      if (current.state !== 'importing' && current.state !== 'resolving' && current.state !== 'discovered') {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, IMPORT_POLL_INTERVAL_MS))
      if (!mountedRef.current) return current
      const next = await getImportFn(current.importId).catch(() => null)
      if (!next || next.ok === false) break
      current = next
      if (current.state === 'importing') setImportProgress('正在回填历史帧…')
      else if (current.state === 'resolving') setImportProgress('正在恢复 ACP 会话…')
    }
    return current
  }

  const handleImport = async (mode) => {
    if (!selectedItem || importBusyMode) return
    setImportBusyMode(mode)
    setImportError('')
    setDegradedNotice(null)
    setImportProgress(mode === 'readonly' ? '正在导入只读副本…' : '正在导入并恢复会话…')
    try {
      const client = resolveDefaultClient(apiClient)
      const importFn = client?.acp?.importHistory
      if (typeof importFn !== 'function') {
        setImportError('当前后端暂不支持 ACP 历史导入接口')
        return
      }
      const res = await importFn({
        key: selectedItem.key,
        mode,
        workspacePath: selectedItem.cwd || bus.workspacePath || undefined,
        presetId: selectedItem.presetId || undefined,
        historyTurns,
      })
      if (!mountedRef.current) return
      if (!res || (res.ok === false && res.state !== 'needs-auth')) {
        setImportError(String(res?.message || res?.reason || '导入历史对话失败'))
        return
      }
      if (res.state === 'needs-auth') {
        setImportError(String(res?.message || '目标引擎需要先完成登录认证，请认证后重试'))
        return
      }
      const settled = await pollImportUntilSettled(client, res)
      if (!mountedRef.current) return
      if (settled?.state === 'failed') {
        setImportError(String(settled?.message || settled?.reason || '导入历史对话失败'))
        return
      }
      const sessionId = settled?.sessionId || res.sessionId
      void refreshBridgeBindings({ reconcile: false })
      const isDegradedL3 = Boolean(
        mode === 'continue'
        && (
          settled?.state === 'degraded'
          || settled?.recovery?.level === 'L3'
          || settled?.recovery?.resumedVia === 'summary'
        ),
      )
      if (isDegradedL3) {
        setDegradedNotice({
          sessionId,
          message: '目标引擎不支持原生会话恢复，已自动降级为摘要续聊 (L3)，首条消息将自动注入上下文摘要。',
        })
        if (sessionId) openSession?.(sessionId)
        return
      }
      if (sessionId) {
        openSession?.(sessionId)
      }
      handleClose()
    } catch (error) {
      if (mountedRef.current) {
        setImportError(String(error?.message || error || '导入历史对话失败'))
      }
    } finally {
      if (mountedRef.current) {
        setImportBusyMode('')
        setImportProgress('')
      }
    }
  }

  const previewUser = String(previewData?.lastUser ?? selectedItem?.lastUser ?? '').trim()
  const previewAssistant = String(previewData?.lastAssistant ?? selectedItem?.lastAssistant ?? '').trim()
  const selectedBadge = selectedItem ? resolveHistoryCapabilityBadge(selectedItem) : null

  const modalNode = (
    <div
      className="dsh-fleet-root fl-hist-picker-backdrop"
      data-fl-history-picker="true"
      role="presentation"
      style={OVERLAY_STYLE}
      onMouseDown={(ev) => {
        if (ev.target === ev.currentTarget) handleClose()
      }}
    >
      <div
        className="fl-hist-picker-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="导入 ACP 历史对话"
        style={DIALOG_STYLE}
      >
        {/* Header */}
        <div style={HEADER_STYLE}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <IconHistory size={15} style={{ color: 'var(--fleet-accent)' }} />
            <span style={{ fontSize: 14, fontWeight: 600 }}>导入外部历史对话</span>
            <span style={{ fontSize: 11.5, color: 'var(--fleet-text-2)' }}>
              本地索引优先 · 共 {items.length} 条
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="fl-hist-picker-btn"
              data-fl-hist-refresh="true"
              disabled={loadingList}
              onClick={() => void loadHistory({ refresh: true })}
              title="刷新本地索引与 ACP 会话列表"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                height: 28,
                padding: '0 9px',
                borderRadius: 6,
                border: '1px solid var(--fleet-border)',
                background: 'transparent',
                color: 'var(--fleet-text)',
                fontSize: 12,
                cursor: loadingList ? 'default' : 'pointer',
              }}
            >
              {loadingList ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconRefresh size={12} />}
              <span>刷新</span>
            </button>
            <button
              type="button"
              aria-label="关闭历史对话选择器"
              data-fl-hist-close="true"
              onClick={handleClose}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 6,
                border: 0,
                background: 'transparent',
                color: 'var(--fleet-text-2)',
                cursor: 'pointer',
              }}
            >
              <IconClose size={14} />
            </button>
          </div>
        </div>

        {/* Filter Toolbar */}
        <div style={TOOLBAR_STYLE}>
          <div style={{ width: 148, flexShrink: 0 }} data-fl-hist-engine-filter="true">
            <AppleSelect
              size="compact"
              ariaLabel="按引擎筛选"
              value={engineFilter}
              options={ENGINE_OPTIONS}
              onChange={(val) => setEngineFilter(String(val || 'all'))}
            />
          </div>
          <input
            type="search"
            value={query}
            placeholder="搜索对话标题或摘要关键词…"
            aria-label="搜索历史对话"
            data-fl-hist-search="true"
            onChange={(ev) => setQuery(ev.target.value)}
            style={{
              flex: '1 1 200px',
              minWidth: 160,
              height: 30,
              padding: '0 10px',
              borderRadius: 7,
              border: '1px solid var(--fleet-border)',
              background: 'var(--fleet-bg-subtle)',
              color: 'var(--fleet-text)',
              fontSize: 12.5,
              outline: 'none',
            }}
          />
          {bus.workspacePath && (
            <button
              type="button"
              role="switch"
              aria-checked={workspaceOnly}
              data-fl-hist-ws-toggle="true"
              onClick={() => setWorkspaceOnly((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                height: 30,
                padding: '0 10px',
                borderRadius: 7,
                border: '1px solid ' + (workspaceOnly ? 'var(--fleet-accent)' : 'var(--fleet-border)'),
                background: workspaceOnly
                  ? 'color-mix(in srgb, var(--fl-accent, var(--fleet-accent)) 10%, transparent)'
                  : 'transparent',
                color: workspaceOnly ? 'var(--fleet-accent)' : 'var(--fleet-text-2)',
                fontSize: 12,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <IconFolder size={12} />
              <span>{workspaceOnly ? `当前工作区 (${shortWorkspaceLabel(bus.workspacePath)})` : '全部工作区'}</span>
            </button>
          )}
        </div>

        {/* Two-Pane Body */}
        <div style={BODY_STYLE}>
          {/* Left: History List */}
          <div style={LIST_PANE_STYLE} role="listbox" aria-label="可导入的历史对话列表" data-fl-hist-list="true">
            {listError && (
              <div
                role="alert"
                style={{
                  padding: '8px 10px',
                  borderRadius: 7,
                  border: '1px solid color-mix(in srgb, var(--fl-tone-blocked, #c62828) 36%, transparent)',
                  background: 'color-mix(in srgb, var(--fl-tone-blocked, #c62828) 10%, transparent)',
                  color: 'var(--fl-tone-blocked, #c62828)',
                  fontSize: 12,
                }}
              >
                {listError}
              </div>
            )}
            {!loadingList && !listError && items.length === 0 && (
              <div
                data-fl-hist-empty="true"
                style={{
                  padding: '32px 16px',
                  textAlign: 'center',
                  color: 'var(--fleet-text-2)',
                  fontSize: 12.5,
                  lineHeight: 1.6,
                }}
              >
                未发现匹配的历史对话
                {workspaceOnly && bus.workspacePath ? '，可切换为「全部工作区」查看更多记录' : ''}
              </div>
            )}
            {items.map((item) => {
              const selected = item.key === selectedKey
              const badge = resolveHistoryCapabilityBadge(item)
              const colors = badgeColors(badge.kind)
              const relTime = formatRelativeTime(item.updatedAt || item.createdAt)
              return (
                <button
                  key={item.key}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={'fl-hist-picker-row' + (selected ? ' is-selected' : '')}
                  data-fl-hist-item={item.key}
                  onClick={() => setSelectedKey(item.key)}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid ' + (selected ? 'var(--fleet-accent)' : 'transparent'),
                    background: selected
                      ? 'color-mix(in srgb, var(--fl-accent, var(--fleet-accent)) 9%, transparent)'
                      : 'transparent',
                    color: 'var(--fleet-text)',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <AgentGlyph kind={item.engine || 'acp'} size={14} />
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        fontSize: 12.5,
                        fontWeight: 560,
                      }}
                    >
                      {item.title || item.nativeSessionId}
                    </span>
                    <span
                      data-fl-hist-badge={badge.kind}
                      style={{
                        fontSize: 10.5,
                        fontWeight: 550,
                        lineHeight: '16px',
                        padding: '0 6px',
                        borderRadius: 4,
                        border: '1px solid ' + colors.border,
                        background: colors.bg,
                        color: colors.fg,
                        flexShrink: 0,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {badge.label}
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      fontSize: 11,
                      color: 'var(--fleet-text-2)',
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                      {shortWorkspaceLabel(item.cwd || item.projectRoot)}
                    </span>
                    <span style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
                      {relTime || (item.messageCount ? `${item.messageCount} 条消息` : '')}
                    </span>
                  </div>
                </button>
              )
            })}
          </div>

          {/* Right: Preview & Actions */}
          <div style={PREVIEW_PANE_STYLE} data-fl-hist-preview="true">
            {!selectedItem ? (
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--fleet-text-2)',
                  fontSize: 12.5,
                }}
              >
                选择左侧历史对话以预览最近一轮内容
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <AgentGlyph kind={selectedItem.engine || 'acp'} size={16} />
                    <span style={{ fontSize: 14, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                      {selectedItem.title || selectedItem.nativeSessionId}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--fleet-text-2)', display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                    <span>工作区：{selectedItem.cwd || selectedItem.projectRoot || '未知'}</span>
                    {typeof selectedItem.messageCount === 'number' && selectedItem.messageCount > 0 && (
                      <span>消息数：{selectedItem.messageCount}</span>
                    )}
                    {selectedBadge && <span>恢复策略：{selectedBadge.label}</span>}
                  </div>
                </div>

                {/* Latest Turn Preview */}
                <div
                  style={{
                    flex: 1,
                    minHeight: 0,
                    overflowY: 'auto',
                    borderRadius: 8,
                    border: '1px solid var(--fleet-border)',
                    background: 'var(--fleet-bg-subtle)',
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--fleet-text-2)' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 560 }}>
                      <IconMessage size={12} />
                      <span>最近一轮预览</span>
                    </span>
                    {loadingPreview && <IconSpinner size={12} className="dsh-fleet-spin" />}
                  </div>

                  {previewUser ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--fleet-text-2)' }}>用户</span>
                      <div
                        data-fl-hist-preview-user="true"
                        style={{
                          fontSize: 12.5,
                          lineHeight: 1.5,
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                        }}
                      >
                        {previewUser}
                      </div>
                    </div>
                  ) : null}

                  {previewAssistant ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--fleet-text-2)' }}>助手摘要</span>
                      <div
                        data-fl-hist-preview-assistant="true"
                        style={{
                          fontSize: 12.5,
                          lineHeight: 1.5,
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          color: 'var(--fleet-text)',
                        }}
                      >
                        {previewAssistant}
                      </div>
                    </div>
                  ) : null}

                  {!loadingPreview && !previewUser && !previewAssistant && (
                    <div style={{ fontSize: 12, color: 'var(--fleet-text-2)' }}>
                      {previewError || '暂无可预览的最近一轮正文'}
                    </div>
                  )}
                </div>

                {/* History Turns Config */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    fontSize: 12,
                    color: 'var(--fleet-text-2)',
                  }}
                >
                  <span>历史回填上限</span>
                  <div style={{ width: 170 }} data-fl-hist-turns-select="true">
                    <AppleSelect
                      size="compact"
                      ariaLabel="历史回填轮数"
                      value={String(historyTurns)}
                      options={HISTORY_TURNS_OPTIONS}
                      disabled={Boolean(importBusyMode)}
                      onChange={(val) => {
                        const parsed = Number(val)
                        if (Number.isInteger(parsed) && parsed > 0) setHistoryTurns(parsed)
                      }}
                    />
                  </div>
                </div>

                {/* Progress / Error / Degraded-to-L3 Feedback */}
                {importProgress && (
                  <div
                    role="status"
                    data-fl-hist-progress="true"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '6px 10px',
                      borderRadius: 7,
                      background: 'var(--fleet-bg-subtle)',
                      color: 'var(--fleet-text-2)',
                      fontSize: 12,
                    }}
                  >
                    <IconSpinner size={12} className="dsh-fleet-spin" />
                    <span>{importProgress}</span>
                  </div>
                )}

                {importError && (
                  <div
                    role="alert"
                    data-fl-hist-error="true"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '7px 10px',
                      borderRadius: 7,
                      border: '1px solid color-mix(in srgb, var(--fl-tone-blocked, #c62828) 36%, transparent)',
                      background: 'color-mix(in srgb, var(--fl-tone-blocked, #c62828) 10%, transparent)',
                      color: 'var(--fl-tone-blocked, #c62828)',
                      fontSize: 12,
                    }}
                  >
                    <IconAlert size={13} />
                    <span>{importError}</span>
                  </div>
                )}

                {degradedNotice && (
                  <div
                    role="status"
                    data-fl-hist-degraded="true"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '7px 10px',
                      borderRadius: 7,
                      border: '1px solid color-mix(in srgb, var(--fl-tone-warn, #d97706) 36%, transparent)',
                      background: 'color-mix(in srgb, var(--fl-tone-warn, #d97706) 10%, transparent)',
                      color: 'var(--fl-tone-warn, #b45309)',
                      fontSize: 12,
                    }}
                  >
                    <span>{degradedNotice.message}</span>
                    <button
                      type="button"
                      onClick={handleClose}
                      style={{
                        border: 0,
                        borderRadius: 5,
                        padding: '3px 8px',
                        background: 'var(--fl-tone-warn, #d97706)',
                        color: '#fff',
                        fontSize: 11.5,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      前往对话
                    </button>
                  </div>
                )}

                {/* Primary Actions */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, paddingTop: 2 }}>
                  <button
                    type="button"
                    data-fl-hist-import-readonly="true"
                    disabled={Boolean(importBusyMode)}
                    onClick={() => void handleImport('readonly')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      height: 32,
                      padding: '0 12px',
                      borderRadius: 7,
                      border: '1px solid var(--fleet-border)',
                      background: 'var(--fleet-bg-subtle)',
                      color: 'var(--fleet-text)',
                      fontSize: 12.5,
                      fontWeight: 520,
                      cursor: importBusyMode ? 'default' : 'pointer',
                      opacity: importBusyMode ? 0.6 : 1,
                    }}
                  >
                    {importBusyMode === 'readonly'
                      ? <IconSpinner size={12} className="dsh-fleet-spin" />
                      : <IconEye size={13} />}
                    <span>仅导入只读副本</span>
                  </button>
                  <button
                    type="button"
                    data-fl-hist-import-continue="true"
                    disabled={Boolean(importBusyMode)}
                    onClick={() => void handleImport('continue')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      height: 32,
                      padding: '0 14px',
                      borderRadius: 7,
                      border: 0,
                      background: 'var(--fleet-accent)',
                      color: '#fff',
                      fontSize: 12.5,
                      fontWeight: 560,
                      cursor: importBusyMode ? 'default' : 'pointer',
                      opacity: importBusyMode ? 0.6 : 1,
                    }}
                  >
                    {importBusyMode === 'continue'
                      ? <IconSpinner size={12} className="dsh-fleet-spin" />
                      : (selectedItem.importedSessionId ? <IconCheck size={13} /> : <IconPlay size={12} />)}
                    <span>{selectedItem.importedSessionId ? '打开并续聊' : '导入并续聊'}</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )

  const portalRoot = getPortalRoot()
  return portalRoot && typeof createPortal === 'function'
    ? createPortal(modalNode, portalRoot)
    : modalNode
}

export default AcpHistoryPicker
