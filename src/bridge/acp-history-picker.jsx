/**
 * Shared Zed-Style ACP History Picker (`src/bridge/acp-history-picker.jsx`).
 *
 * - Mounted in `portal-root` when open; returns `null` when closed (0 DOM nodes).
 * - Imperative bus (`openAcpHistoryPicker` / `closeAcpHistoryPicker` / `subscribeAcpHistoryPicker`)
 *   so workspace context menus, `ModelSelect`, and 「节点与引擎」 can open it with pre-selected
 *   `workspacePath` / `engine`.
 * - The list is pre-filtered by workspace ONLY when it is opened from a workspace entry; opened from Nodes
 *   (`prefilter: false`) it starts unfiltered and the toggle is still there.
 * - Importing is a background job: the picker follows it (250 ms, backing off to 1 s) and shows real progress
 *   (回填 120 / 200 轮), then the way the session came back (resume / load / summary / read-only).
 * - Keyboard: ↑/↓ move the selection, Enter imports and continues, Esc closes.
 * - Strictly uses Fleet SDK (`createFleetApiClient` + `getSharedFleetStore()`).
 */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { getSharedFleetStore } from '../fleet/store-client.js'
import { createFleetApiClient } from '../sdk/fleet-api-client.js'
import { DshMarkdown } from '../ui/dsh-bridge.jsx'
import { AppleSelect } from '../ui/primitives/apple-select.jsx'
import {
  AgentGlyph,
  IconAlert,
  IconCheck,
  IconClose,
  IconEye,
  IconFolder,
  IconHistory,
  IconLock,
  IconMessage,
  IconPlay,
  IconRefresh,
  IconSpinner,
} from '../ui/primitives/icons.jsx'
import { getPortalRoot } from '../ui/primitives/portal-root.js'
import { ensureFleetStyles } from '../ui/styles/index.js'
import {
  authenticateBridgedAcp,
  describeImportJob,
  openBridgedSession,
  runBridgedHistoryImport,
} from './fleet-bridge-store.js'

const BASE_ENGINE_OPTIONS = Object.freeze([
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
export const HISTORY_PAGE_SIZE = 50
export const SEARCH_DEBOUNCE_MS = 200
const RESULT_FLASH_MS = 450
const SKELETON_ROWS = 5
const MAX_PREVIEW_TITLE_CHARS = 28

/* ------------------------------------------------------------------------- Imperative Picker Bus */

let pickerState = Object.freeze({
  open: false,
  workspacePath: '',
  engine: 'all',
  prefilter: false,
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

/**
 * `prefilter` decides whether the list starts limited to `workspacePath`. It defaults to on when a path is given (a
 * workspace entry), and is switched off by callers that only pass a default path (Nodes): the toggle stays either way.
 */
export function openAcpHistoryPicker({ workspacePath = '', engine = 'all', prefilter } = {}) {
  const cleanWs = typeof workspacePath === 'string' ? workspacePath.trim() : ''
  const cleanEngine = typeof engine === 'string' && engine.trim() ? engine.trim().toLowerCase() : 'all'
  pickerState = Object.freeze({
    open: true,
    workspacePath: cleanWs,
    engine: cleanEngine,
    prefilter: Boolean(cleanWs) && prefilter !== false,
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

/** A title that tells a human nothing: empty, the native id, a UUID, a long hex id, `claude (<uuid>)`, a rollout name. */
export function isOpaqueHistoryTitle(title, nativeSessionId = '') {
  const clean = String(title ?? '').trim()
  if (!clean) return true
  const native = String(nativeSessionId ?? '').trim()
  if (native && clean.toLowerCase() === native.toLowerCase()) return true
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean)) return true
  if (/^[0-9a-f]{16,}$/i.test(clean)) return true
  if (/^rollout-\d{4}-\d{2}-\d{2}T/i.test(clean)) return true
  return /^[a-z][\w.-]* \([0-9a-f-]{8,}\)$/i.test(clean)
}

/** What the list shows for an entry: its title, else the first line of the last prompt, else 「未命名会话」. */
export function humanizeHistoryTitle(item) {
  const raw = String(item?.title ?? '').replace(/\s+/g, ' ').trim()
  if (raw && !isOpaqueHistoryTitle(raw, item?.nativeSessionId)) return raw
  const firstLine = String(item?.lastUser ?? '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? ''
  if (firstLine) {
    const chars = [...firstLine.replace(/\s+/g, ' ')]
    return chars.length > MAX_PREVIEW_TITLE_CHARS ? `${chars.slice(0, MAX_PREVIEW_TITLE_CHARS).join('').trimEnd()}…` : chars.join('')
  }
  return '未命名会话'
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

/** How the imported conversation came back, as a badge: the answer to 「到底续上了没有」. */
export function resolveResumedViaBadge(resumedVia, level = '') {
  const via = String(resumedVia ?? '').trim()
  if (via === 'session/resume' || level === 'L1a') return { kind: 'l1', label: '已续接 · resume' }
  if (via === 'session/load' || level === 'L1b') return { kind: 'l1', label: '已续接 · load' }
  if (via === 'adapter-hook' || level === 'L2') return { kind: 'l1', label: '已续接 · 适配器' }
  if (via === 'summary' || level === 'L3') return { kind: 'l3', label: '摘要续聊' }
  if (via === 'readonly' || level === 'readonly') return { kind: 'readonly', label: '只读副本' }
  if (via === 'new') return { kind: 'l3', label: '新会话 · 未续接' }
  return { kind: 'imported', label: '已导入' }
}

function badgeColors(kind) {
  if (kind === 'imported' || kind === 'l1') {
    const tone = kind === 'l1' ? 'var(--fl-accent, var(--fleet-accent))' : 'var(--fl-tone-done)'
    return {
      bg: `color-mix(in srgb, ${tone} 12%, transparent)`,
      fg: kind === 'l1' ? tone : `color-mix(in srgb, ${tone} 60%, var(--fleet-text))`,
      border: `color-mix(in srgb, ${tone} 28%, transparent)`,
    }
  }
  if (kind === 'l3') {
    return {
      bg: 'color-mix(in srgb, var(--fl-tone-stalled) 12%, transparent)',
      fg: 'color-mix(in srgb, var(--fl-tone-stalled) 72%, var(--fleet-text))',
      border: 'color-mix(in srgb, var(--fl-tone-stalled) 28%, transparent)',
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

/** A timer that degrades to "do not wait" where `setTimeout` does not exist (headless test sandboxes). */
function after(ms, fn) {
  if (typeof setTimeout !== 'function') return null
  return setTimeout(fn, ms)
}

const wait = (ms) => new Promise((resolve) => {
  if (!after(ms, resolve)) resolve()
})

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

const NOTICE_BASE_STYLE = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '7px 10px',
  borderRadius: 7,
  fontSize: 12,
}

const ERROR_STYLE = {
  ...NOTICE_BASE_STYLE,
  border: '1px solid color-mix(in srgb, var(--fl-tone-conflict) 36%, transparent)',
  background: 'color-mix(in srgb, var(--fl-tone-conflict) 10%, transparent)',
  color: 'color-mix(in srgb, var(--fl-tone-conflict) 80%, var(--fleet-text))',
}

const WARN_STYLE = {
  ...NOTICE_BASE_STYLE,
  justifyContent: 'space-between',
  border: '1px solid color-mix(in srgb, var(--fl-tone-stalled) 36%, transparent)',
  background: 'color-mix(in srgb, var(--fl-tone-stalled) 10%, transparent)',
  color: 'color-mix(in srgb, var(--fl-tone-stalled) 72%, var(--fleet-text))',
}

const SMALL_BTN_STYLE = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 26,
  padding: '0 9px',
  borderRadius: 6,
  border: '1px solid var(--fleet-border)',
  background: 'transparent',
  color: 'var(--fleet-text)',
  fontSize: 12,
  cursor: 'pointer',
  flexShrink: 0,
}

/* ------------------------------------------------------------------------- Pieces */

function ProgressBar({ ratio }) {
  const pct = ratio === null || ratio === undefined ? null : Math.round(Math.max(0, Math.min(1, ratio)) * 100)
  return (
    <span
      className={'fl-hist-bar fl-hist-bar--wide' + (pct === null ? ' is-indet' : '')}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct === null ? undefined : pct}
    >
      <span className="fl-hist-bar-fill" style={pct === null ? undefined : { width: `${pct}%` }} />
    </span>
  )
}

/** One turn of the preview. Markdown through the host primitive when it exists, plain text when it does not. */
function PreviewText({ text, testAttr }) {
  const plain = (
    <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12.5, lineHeight: 1.5 }}>{text}</div>
  )
  return (
    <div {...{ [testAttr]: 'true' }} className="fl-hist-md" style={{ fontSize: 12.5, lineHeight: 1.5, wordBreak: 'break-word' }}>
      <DshMarkdown text={text} fallback={plain} />
    </div>
  )
}

function SkeletonRows() {
  const rows = []
  for (let i = 0; i < SKELETON_ROWS; i += 1) {
    rows.push(<div key={i} className="fl-hist-skel" data-fl-hist-skeleton="true" aria-hidden="true" />)
  }
  return <div aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{rows}</div>
}

/* ------------------------------------------------------------------------- Component */

export function AcpHistoryPicker({
  apiClient = null,
  openSession = openBridgedSession,
  onClose = null,
  resultFlashMs = RESULT_FLASH_MS,
} = {}) {
  const bus = useSyncExternalStore(
    subscribeAcpHistoryPicker,
    getAcpHistoryPickerState,
    getAcpHistoryPickerState,
  )

  const [engineFilter, setEngineFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [workspaceOnly, setWorkspaceOnly] = useState(true)
  const [items, setItems] = useState([])
  const [nextCursor, setNextCursor] = useState(null)
  const [total, setTotal] = useState(null)
  const [loadingList, setLoadingList] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [listError, setListError] = useState('')
  const [selectedKey, setSelectedKey] = useState('')
  // The opening the per-open state was last reset for. Until the reset has landed (one render after the picker opens)
  // the filters in play are the ones this opening asks for, never the previous opening's leftovers.
  const [resetSeq, setResetSeq] = useState(-1)

  const [previewData, setPreviewData] = useState(null)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [previewError, setPreviewError] = useState('')

  const [historyTurns, setHistoryTurns] = useState(DEFAULT_HISTORY_TURNS)
  const [importBusyMode, setImportBusyMode] = useState('')
  const [importProgress, setImportProgress] = useState('')
  const [importJob, setImportJob] = useState(null)
  const [importResult, setImportResult] = useState(null)
  const [importError, setImportError] = useState('')
  const [authIssue, setAuthIssue] = useState(null)
  const [authBusy, setAuthBusy] = useState('')
  const [degradedNotice, setDegradedNotice] = useState(null)

  const mountedRef = useRef(true)
  const listReqIdRef = useRef(0)
  const previewReqIdRef = useRef(0)
  const listRef = useRef(null)
  const keyHandlerRef = useRef(null)
  const runSeqRef = useRef(0)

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
    setWorkspaceOnly(Boolean(bus.workspacePath) && bus.prefilter !== false)
    setQuery('')
    setDebouncedQuery('')
    setItems([])
    setNextCursor(null)
    setTotal(null)
    setListError('')
    setImportError('')
    setImportProgress('')
    setImportJob(null)
    setImportResult(null)
    setAuthIssue(null)
    setDegradedNotice(null)
    setResetSeq(bus.openSeq)
  }, [bus.open, bus.openSeq, bus.engine, bus.workspacePath, bus.prefilter])
  const settled = bus.open && resetSeq === bus.openSeq
  const activeEngine = settled ? engineFilter : (bus.engine || 'all')
  const activeWorkspaceOnly = settled ? workspaceOnly : (Boolean(bus.workspacePath) && bus.prefilter !== false)
  const activeQuery = settled ? debouncedQuery : ''

  // Dismissing the picker does not cancel an import: the job keeps running on the host and the sidebar picks the session
  // up when it lands. What it does drop is the picker's own follow-ups (opening the session, flashing a result).
  const handleClose = () => {
    runSeqRef.current += 1
    setImportBusyMode('')
    setImportProgress('')
    setImportJob(null)
    closeAcpHistoryPicker()
    onClose?.()
  }

  // Search is debounced: one request when the user stops typing, not one per keystroke.
  useEffect(() => {
    if (!bus.open || query === debouncedQuery) return undefined
    const timer = after(SEARCH_DEBOUNCE_MS, () => setDebouncedQuery(query))
    if (timer === null) {
      setDebouncedQuery(query)
      return undefined
    }
    return () => clearTimeout(timer)
  }, [bus.open, query, debouncedQuery])

  const loadHistory = async ({ refresh = false, cursor = null } = {}) => {
    const append = Boolean(cursor)
    const reqId = ++listReqIdRef.current
    if (append) setLoadingMore(true)
    else setLoadingList(true)
    setListError('')
    try {
      const client = resolveDefaultClient(apiClient)
      const listFn = client?.acp?.listHistory
      if (typeof listFn !== 'function') {
        if (mountedRef.current && reqId === listReqIdRef.current) {
          setItems([])
          setNextCursor(null)
          setListError('当前后端暂不支持历史对话索引接口')
        }
        return
      }
      const params = {
        limit: HISTORY_PAGE_SIZE,
        ...(activeWorkspaceOnly && bus.workspacePath ? { workspacePath: bus.workspacePath } : {}),
        ...(activeEngine && activeEngine !== 'all' ? { engine: activeEngine } : {}),
        ...(activeQuery.trim() ? { q: activeQuery.trim() } : {}),
        ...(cursor ? { cursor } : {}),
        ...(refresh ? { refresh: true } : {}),
      }
      const res = await listFn(params)
      if (!mountedRef.current || reqId !== listReqIdRef.current) return
      if (!res || res.ok === false) {
        if (!append) setItems([])
        setNextCursor(null)
        setListError(String(res?.message || res?.reason || '加载历史对话失败'))
        return
      }
      const pageItems = Array.isArray(res.items) ? res.items : []
      setNextCursor(typeof res.nextCursor === 'string' && res.nextCursor ? res.nextCursor : null)
      setTotal(Number.isFinite(res.total) ? res.total : null)
      if (append) {
        setItems((prev) => {
          const seen = new Set(prev.map((it) => it.key))
          return [...prev, ...pageItems.filter((it) => !seen.has(it.key))]
        })
        return
      }
      setItems(pageItems)
      setSelectedKey((prev) => {
        if (prev && pageItems.some((it) => it.key === prev)) return prev
        return pageItems[0]?.key || ''
      })
    } catch (error) {
      if (!mountedRef.current || reqId !== listReqIdRef.current) return
      if (!append) setItems([])
      setNextCursor(null)
      setListError(String(error?.message || error || '加载历史对话失败'))
    } finally {
      if (mountedRef.current && reqId === listReqIdRef.current) {
        setLoadingList(false)
        setLoadingMore(false)
      }
    }
  }

  useEffect(() => {
    if (!bus.open) return
    void loadHistory({ refresh: false })
  }, [bus.open, bus.openSeq, bus.workspacePath, activeWorkspaceOnly, activeEngine, activeQuery, apiClient])

  const selectedItem = useMemo(
    () => items.find((it) => it.key === selectedKey) || null,
    [items, selectedKey],
  )

  const engineOptions = useMemo(() => {
    const known = new Set(BASE_ENGINE_OPTIONS.map((opt) => opt.value))
    const extra = []
    for (const it of items) {
      const value = String(it?.engine ?? '').trim().toLowerCase()
      if (value && !known.has(value)) {
        known.add(value)
        extra.push({ value, label: value })
      }
    }
    return extra.length > 0 ? [...BASE_ENGINE_OPTIONS, ...extra] : BASE_ENGINE_OPTIONS
  }, [items])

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
    setAuthIssue(null)
    const client = resolveDefaultClient(apiClient)
    const previewFn = client?.acp?.previewHistory
    const fallbackPreview = () => ({
      key: selectedItem.key,
      lastUser: selectedItem.lastUser || '',
      lastAssistant: selectedItem.lastAssistant || '',
      frames: [],
    })
    if (typeof previewFn !== 'function') {
      setPreviewData(fallbackPreview())
      setLoadingPreview(false)
      return
    }
    Promise.resolve()
      .then(() => previewFn(selectedItem.key, { turns: 1 }))
      .then((res) => {
        if (!mountedRef.current || reqId !== previewReqIdRef.current) return
        if (!res || res.ok === false) {
          setPreviewData(fallbackPreview())
          setPreviewError(String(res?.message || res?.reason || ''))
          return
        }
        setPreviewData(res)
      })
      .catch((error) => {
        if (!mountedRef.current || reqId !== previewReqIdRef.current) return
        setPreviewData(fallbackPreview())
        setPreviewError(String(error?.message || error || ''))
      })
      .finally(() => {
        if (mountedRef.current && reqId === previewReqIdRef.current) {
          setLoadingPreview(false)
        }
      })
  }, [bus.open, selectedItem?.key, apiClient])

  // Keep the keyboard-selected row in view.
  useEffect(() => {
    if (!bus.open || !selectedKey) return
    const row = listRef.current?.querySelector?.(`[data-fl-hist-item="${selectedKey.replace(/["\\]/g, '\\$&')}"]`)
    if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' })
  }, [bus.open, selectedKey])

  const moveSelection = (delta) => {
    if (items.length === 0) return
    const current = items.findIndex((it) => it.key === selectedKey)
    const next = current === -1
      ? (delta > 0 ? 0 : items.length - 1)
      : Math.max(0, Math.min(items.length - 1, current + delta))
    setSelectedKey(items[next].key)
  }

  const handleImport = async (mode) => {
    if (!selectedItem || importBusyMode) return
    // A run is "live" while the picker is mounted and has not been dismissed since the run started.
    const runId = ++runSeqRef.current
    const live = () => mountedRef.current && runId === runSeqRef.current
    setImportBusyMode(mode)
    setImportError('')
    setDegradedNotice(null)
    setAuthIssue(null)
    setImportResult(null)
    setImportJob(null)
    setImportProgress(mode === 'readonly' ? '正在导入只读副本…' : '正在导入并恢复会话…')
    try {
      const client = resolveDefaultClient(apiClient)
      if (typeof client?.acp?.importHistory !== 'function') {
        setImportError('当前后端暂不支持 ACP 历史导入接口')
        return
      }
      const res = await runBridgedHistoryImport({
        key: selectedItem.key,
        mode,
        workspacePath: selectedItem.cwd || bus.workspacePath || undefined,
        presetId: selectedItem.presetId || undefined,
        historyTurns,
      }, {
        acp: client.acp,
        onProgress: (job) => { if (live()) setImportJob(job) },
        // Only an unmount stops following the job: a dismissed picker still lets the store refresh the bindings.
        isCancelled: () => !mountedRef.current,
      })
      if (!live()) return
      if (res.state === 'needs-auth' || res.reason === 'auth-required') {
        setAuthIssue({
          mode,
          message: String(res.error?.message || res.message || '目标引擎需要先完成登录认证'),
          authMethods: Array.isArray(res.error?.authMethods) ? res.error.authMethods : [],
          rawId: `acp:${selectedItem.engine || 'acp'}-${selectedItem.nativeSessionId}`,
          note: '',
        })
        return
      }
      if (res.ok === false) {
        setImportError(String(res.message || res.reason || '导入历史对话失败'))
        return
      }
      const sessionId = res.sessionId
      const level = res.recovery?.level || ''
      const resumedVia = res.resumedVia || res.recovery?.resumedVia || ''
      const historyState = res.historyState || 'full'
      const isDegradedL3 = Boolean(
        mode === 'continue'
        && (res.state === 'degraded' || level === 'L3' || resumedVia === 'summary'),
      )
      setImportResult({
        sessionId,
        mode,
        badge: resolveResumedViaBadge(resumedVia, level),
        historyState,
        truncatedTurns: Number(res.truncatedTurns) || 0,
      })
      if (sessionId) openSession?.(sessionId)
      if (isDegradedL3) {
        setDegradedNotice({
          sessionId,
          message: '目标引擎不支持原生会话恢复，已自动降级为摘要续聊 (L3)，首条消息将自动注入上下文摘要。',
        })
        return
      }
      // Let the finished bar and the way it came back register for a beat (longer when there is a note to read), then
      // get out of the way.
      const flashMs = historyState === 'partial' ? resultFlashMs * 3 : resultFlashMs
      if (flashMs > 0) await wait(flashMs)
      if (live()) handleClose()
    } catch (error) {
      if (live()) setImportError(String(error?.message || error || '导入历史对话失败'))
    } finally {
      if (live()) {
        setImportBusyMode('')
        setImportProgress('')
        setImportJob(null)
      }
    }
  }

  // 去认证: the same `authenticate` call the inline 认证 button makes. An import that failed on auth has no live engine
  // session to authenticate, so when that is the case the user is told to log in out of band and retry.
  const handleAuthenticate = async (methodId = '') => {
    if (!authIssue || authBusy) return
    setAuthBusy(methodId || 'default')
    try {
      const res = await authenticateBridgedAcp(authIssue.rawId, { methodId, client: resolveDefaultClient(apiClient) })
      if (!mountedRef.current) return
      if (res && res.ok !== false) {
        const mode = authIssue.mode
        setAuthIssue(null)
        void handleImport(mode)
        return
      }
      setAuthIssue((prev) => (prev ? {
        ...prev,
        note: String(res?.hint || res?.message || '请先在终端完成该引擎的登录，然后点击「重试导入」'),
      } : prev))
    } catch (error) {
      if (mountedRef.current) {
        setAuthIssue((prev) => (prev ? { ...prev, note: String(error?.message || error || '认证失败') } : prev))
      }
    } finally {
      if (mountedRef.current) setAuthBusy('')
    }
  }

  // The document-level key handler is registered once per open and always calls the latest closure.
  keyHandlerRef.current = (ev) => {
    if (ev.key === 'Escape') {
      if (ev.defaultPrevented) return
      ev.stopPropagation()
      handleClose()
      return
    }
    // A composing IME owns Enter and the arrows; never act on its keystrokes.
    if (ev.isComposing || ev.keyCode === 229) return
    const target = ev.target
    const inSelect = typeof target?.closest === 'function'
      && target.closest('[role="listbox"]:not([data-fl-hist-list]), [aria-haspopup="listbox"], .dsh-fleet-apple-select-popover')
    if (inSelect) return
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      moveSelection(ev.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (ev.key === 'Enter') {
      const tag = String(target?.tagName ?? '').toUpperCase()
      // Enter on a focused control means that control; Enter in the search box or on the list means "go".
      const isControl = tag === 'BUTTON' || tag === 'A' || tag === 'SELECT' || tag === 'TEXTAREA'
      const isListRow = typeof target?.closest === 'function' && target.closest('[data-fl-hist-item]')
      if (isControl && !isListRow) return
      // A search that has not run yet runs first: Enter must not import whatever the old list had selected.
      if (query !== debouncedQuery) {
        ev.preventDefault()
        setDebouncedQuery(query)
        return
      }
      if (importBusyMode || loadingList || !selectedItem) return
      ev.preventDefault()
      void handleImport('continue')
    }
  }

  useEffect(() => {
    if (!bus.open) return undefined
    const doc = globalThis.document
    if (!doc || typeof doc.addEventListener !== 'function') return undefined
    const onKeyDown = (ev) => keyHandlerRef.current?.(ev)
    doc.addEventListener('keydown', onKeyDown)
    return () => doc.removeEventListener('keydown', onKeyDown)
  }, [bus.open])

  if (!bus.open) return null

  const previewUser = String(previewData?.lastUser ?? selectedItem?.lastUser ?? '').trim()
  const previewAssistant = String(previewData?.lastAssistant ?? selectedItem?.lastAssistant ?? '').trim()
  const selectedBadge = selectedItem ? resolveHistoryCapabilityBadge(selectedItem) : null
  const jobView = importJob ? describeImportJob(importJob) : null
  const resultBadgeColors = importResult ? badgeColors(importResult.badge.kind) : null
  const countLabel = total !== null
    ? `共 ${total} 条`
    : (nextCursor ? `已加载 ${items.length}+ 条` : `共 ${items.length} 条`)
  const showSkeleton = loadingList && items.length === 0 && !listError
  const showEmpty = !loadingList && !listError && items.length === 0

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
            <span data-fl-hist-count="true" style={{ fontSize: 11.5, color: 'var(--fleet-text-2)' }}>
              本地索引优先 · {countLabel}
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
              style={{ ...SMALL_BTN_STYLE, height: 28, cursor: loadingList ? 'default' : 'pointer' }}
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
              value={activeEngine}
              options={engineOptions}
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
              aria-checked={activeWorkspaceOnly}
              data-fl-hist-ws-toggle="true"
              onClick={() => setWorkspaceOnly((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                height: 30,
                padding: '0 10px',
                borderRadius: 7,
                border: '1px solid ' + (activeWorkspaceOnly ? 'var(--fleet-accent)' : 'var(--fleet-border)'),
                background: activeWorkspaceOnly
                  ? 'color-mix(in srgb, var(--fl-accent, var(--fleet-accent)) 10%, transparent)'
                  : 'transparent',
                color: activeWorkspaceOnly ? 'var(--fleet-accent)' : 'var(--fleet-text-2)',
                fontSize: 12,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <IconFolder size={12} />
              <span>{activeWorkspaceOnly ? `当前工作区 (${shortWorkspaceLabel(bus.workspacePath)})` : '全部工作区'}</span>
            </button>
          )}
        </div>

        {/* Two-Pane Body */}
        <div style={BODY_STYLE}>
          {/* Left: History List */}
          <div ref={listRef} style={LIST_PANE_STYLE} role="listbox" aria-label="可导入的历史对话列表" data-fl-hist-list="true">
            {listError && (
              <div role="alert" data-fl-hist-list-error="true" style={{ ...ERROR_STYLE, justifyContent: 'space-between' }}>
                <span>{listError}</span>
                <button type="button" style={SMALL_BTN_STYLE} onClick={() => void loadHistory({ refresh: false })}>
                  <IconRefresh size={11} />
                  <span>重试</span>
                </button>
              </div>
            )}
            {showSkeleton && <SkeletonRows />}
            {showEmpty && (
              <div
                data-fl-hist-empty="true"
                style={{
                  padding: '36px 16px',
                  textAlign: 'center',
                  color: 'var(--fleet-text-2)',
                  fontSize: 12.5,
                  lineHeight: 1.6,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <IconHistory size={20} />
                <div style={{ color: 'var(--fleet-text)', fontWeight: 560 }}>
                  {activeQuery.trim() ? '没有匹配的历史对话' : '未发现匹配的历史对话'}
                </div>
                <div>
                  {activeQuery.trim()
                    ? '换个关键词试试，或清除搜索。'
                    : '只会列出本机引擎留下的对话；新跑过的对话可点「刷新」重新扫描。'}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                  {activeQuery.trim() && (
                    <button type="button" data-fl-hist-clear-search="true" style={SMALL_BTN_STYLE} onClick={() => { setQuery(''); setDebouncedQuery('') }}>
                      <span>清除搜索</span>
                    </button>
                  )}
                  {activeWorkspaceOnly && bus.workspacePath && (
                    <button type="button" data-fl-hist-all-workspaces="true" style={SMALL_BTN_STYLE} onClick={() => setWorkspaceOnly(false)}>
                      <IconFolder size={11} />
                      <span>查看全部工作区</span>
                    </button>
                  )}
                  <button type="button" style={SMALL_BTN_STYLE} onClick={() => void loadHistory({ refresh: true })}>
                    <IconRefresh size={11} />
                    <span>刷新</span>
                  </button>
                </div>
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
                      {humanizeHistoryTitle(item)}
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
            {nextCursor && !listError && (
              <button
                type="button"
                data-fl-hist-load-more="true"
                disabled={loadingMore}
                onClick={() => void loadHistory({ cursor: nextCursor })}
                style={{ ...SMALL_BTN_STYLE, alignSelf: 'center', margin: '4px 0', cursor: loadingMore ? 'default' : 'pointer' }}
              >
                {loadingMore ? <IconSpinner size={11} className="dsh-fleet-spin" /> : null}
                <span>{loadingMore ? '加载中…' : '加载更多'}</span>
              </button>
            )}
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
                      {humanizeHistoryTitle(selectedItem)}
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

                {/* Latest Turn Preview (Markdown through the host primitive, plain text when it is unavailable) */}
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
                      <PreviewText text={previewUser} testAttr="data-fl-hist-preview-user" />
                    </div>
                  ) : null}

                  {previewAssistant ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--fleet-text-2)' }}>助手摘要</span>
                      <PreviewText text={previewAssistant} testAttr="data-fl-hist-preview-assistant" />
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

                {/* Progress / Result / Auth / Error / Degraded-to-L3 Feedback */}
                {importProgress && (
                  <div
                    role="status"
                    data-fl-hist-progress="true"
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      padding: '7px 10px',
                      borderRadius: 7,
                      background: 'var(--fleet-bg-subtle)',
                      color: 'var(--fleet-text-2)',
                      fontSize: 12,
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <IconSpinner size={12} className="dsh-fleet-spin" />
                      <span>{jobView?.label || importProgress}</span>
                    </span>
                    {jobView && <ProgressBar ratio={jobView.ratio} />}
                  </div>
                )}

                {importResult && (
                  <div
                    role="status"
                    data-fl-hist-result="true"
                    style={{ ...NOTICE_BASE_STYLE, flexWrap: 'wrap', background: 'var(--fleet-bg-subtle)', color: 'var(--fleet-text)' }}
                  >
                    <IconCheck size={13} style={{ color: 'var(--fl-tone-done)' }} />
                    <span>{importResult.mode === 'readonly' ? '已导入只读副本' : '导入完成'}</span>
                    <span
                      data-fl-hist-resumed-via={importResult.badge.kind}
                      style={{
                        fontSize: 10.5,
                        fontWeight: 550,
                        lineHeight: '16px',
                        padding: '0 6px',
                        borderRadius: 4,
                        border: '1px solid ' + resultBadgeColors.border,
                        background: resultBadgeColors.bg,
                        color: resultBadgeColors.fg,
                      }}
                    >
                      {importResult.badge.label}
                    </span>
                    {importResult.historyState === 'partial' && (
                      <span data-fl-hist-partial="true" style={{ color: 'var(--fleet-text-2)' }}>
                        {importResult.truncatedTurns > 0
                          ? `较早的 ${importResult.truncatedTurns} 轮已折叠，仅回填最近 ${historyTurns} 轮`
                          : `较早的历史已折叠，仅回填最近 ${historyTurns} 轮`}
                      </span>
                    )}
                  </div>
                )}

                {importError && (
                  <div role="alert" data-fl-hist-error="true" style={ERROR_STYLE}>
                    <IconAlert size={13} />
                    <span>{importError}</span>
                  </div>
                )}

                {authIssue && (
                  <div role="alert" data-fl-hist-auth="true" style={{ ...WARN_STYLE, flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <IconLock size={13} />
                      <span>{authIssue.message}</span>
                    </span>
                    {authIssue.note && <span data-fl-hist-auth-note="true" style={{ color: 'var(--fleet-text-2)' }}>{authIssue.note}</span>}
                    <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {(authIssue.authMethods.length > 1 ? authIssue.authMethods.slice(0, 3) : [authIssue.authMethods[0] ?? { id: '', name: '' }]).map((method) => {
                        const methodId = String(method?.id ?? '')
                        const busy = authBusy === (methodId || 'default')
                        return (
                          <button
                            key={methodId || 'default'}
                            type="button"
                            data-fl-hist-auth-go={methodId || 'default'}
                            disabled={Boolean(authBusy)}
                            onClick={() => void handleAuthenticate(methodId)}
                            style={{ ...SMALL_BTN_STYLE, borderColor: 'var(--fl-tone-stalled)', color: 'var(--fleet-text)' }}
                          >
                            {busy ? <IconSpinner size={11} className="dsh-fleet-spin" /> : <IconLock size={11} />}
                            <span>{authIssue.authMethods.length > 1 && method?.name ? `去认证 · ${method.name}` : '去认证'}</span>
                          </button>
                        )
                      })}
                      <button
                        type="button"
                        data-fl-hist-auth-retry="true"
                        disabled={Boolean(authBusy)}
                        onClick={() => { const mode = authIssue.mode; setAuthIssue(null); void handleImport(mode) }}
                        style={SMALL_BTN_STYLE}
                      >
                        <IconRefresh size={11} />
                        <span>重试导入</span>
                      </button>
                    </span>
                  </div>
                )}

                {degradedNotice && (
                  <div role="status" data-fl-hist-degraded="true" style={WARN_STYLE}>
                    <span>{degradedNotice.message}</span>
                    <button
                      type="button"
                      onClick={handleClose}
                      style={{
                        border: 0,
                        borderRadius: 5,
                        padding: '3px 8px',
                        background: 'var(--fl-tone-stalled)',
                        color: 'var(--fl-text-on-accent, #fff)',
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
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 2 }}>
                  <span className="fl-hist-hint" aria-hidden="true">
                    <kbd className="fl-hist-kbd">↑</kbd>
                    <kbd className="fl-hist-kbd">↓</kbd>
                    <span>选择</span>
                    <kbd className="fl-hist-kbd">Enter</kbd>
                    <span>导入并续聊</span>
                    <kbd className="fl-hist-kbd">Esc</kbd>
                    <span>关闭</span>
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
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
                        color: 'var(--fl-text-on-accent, #fff)',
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
                  </span>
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
