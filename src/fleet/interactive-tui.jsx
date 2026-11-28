/**
 * Official DSH-Grade Interactive Terminal Surface (V7) for dsh-fleet.
 *
 * - Primary surface powered by real `@xterm/xterm` v6 (`<XtermTerminal />`) + `FitAddon` + `FleetTerminalTheme`.
 * - Clean 3-mode toolbar + compact reflow fallback:
 *     1. `herdr`: Pane 画面 — zero-flicker DEC 2026 differential ANSI xterm rendering with
 *        serialized FIFO typing queue and `+`-separated key chords (`ctrl+c`, `shift+tab`).
 *     2. `herdr-attach`: Herdr 附着 — 1-click true 60fps PTY attachment (`ptyConfig.mode = 'herdr-attach'`
 *        or `'ssh-herdr'` for remote panes) for native cursor & 0-lag interactive TUI editing.
 *     3. `pty-shell` / `ssh-shell`: 交互 Shell / SSH 远程 — native local or `ssh -tt` interactive PTY.
 *     4. Compact `重排` toggle (`reflow`): preserves `recent_unwrapped` text reflow reading fallback.
 * - Subtle cursor-style cycler (`bar` | `block` | `underline`, persisted to `dsh-fleet:cursor-style`) in PTY mode,
 *   compact 「官方终端」 button (`onOpenOfficialTerminal`), and Herdr `<IconZoom />` toggle.
 * - Keeps backwards-compatible exports (`InteractiveTui`, `mapKeyEventToPayload`, `computeTerminalMetrics`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { HttpAdapter } from '../sdk/adapters/http.js'
import { parseAnsi, spanToReactStyle } from './ansi.js'
import { computeAutoFitMetrics, measureDisplayCols } from './composer-helpers.js'
import {
  IconArrowDown,
  IconExternal,
  IconEye,
  IconKeyboard,
  IconPlug,
  IconRefresh,
  IconServer,
  IconTerminal,
  IconWrap,
  IconZoom,
} from './icons.jsx'
import {
  CURSOR_STYLE_STORAGE_KEY,
  normalizeCursorStyle,
  VALID_CURSOR_STYLES,
} from './terminal-diff-helpers.js'
import { extractFileReferences } from './file-link-helpers.js'
import { XtermTerminal } from './xterm-terminal.jsx'

const TUI_MODE_STORAGE_KEY = 'dsh-fleet:tui-v6-mode'
const VALID_MODES = new Set(['herdr', 'herdr-attach', 'pty-shell', 'ssh-shell', 'reflow'])

const CURSOR_STYLE_LABELS = {
  bar: '竖线光标',
  block: '方块光标',
  underline: '下划线光标',
}

const SPECIAL_KEY_CHORDS = {
  Enter: 'enter',
  Escape: 'esc',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Home: 'home',
  End: 'end',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  Backspace: 'backspace',
  Delete: 'delete',
}

const MODIFIER_ONLY_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'OS',
])

// Whitelisted `+`-separated key chords (HARD RULE 3: always '+' never hyphen).
const QUICK_KEYS = [
  { key: 'enter', label: 'Enter' },
  { key: 'esc', label: 'Esc' },
  { key: 'tab', label: 'Tab' },
  { key: 'shift+tab', label: 'Shift+Tab' },
  { key: 'up', label: '↑' },
  { key: 'down', label: '↓' },
  { key: 'left', label: '←' },
  { key: 'right', label: '→' },
  { key: 'ctrl+c', label: 'Ctrl+C' },
  { key: 'ctrl+d', label: 'Ctrl+D' },
  { key: 'y', label: 'y' },
  { key: 'n', label: 'n' },
]

const MAX_PASTE_CHUNK = 4000
const WHEEL_THROTTLE_MS = 90
const REFLOW_FONT_SIZE = 12.5
const REFLOW_LINE_HEIGHT = 1.55

function loadSavedMode() {
  try {
    const raw = globalThis.localStorage?.getItem(TUI_MODE_STORAGE_KEY)
    if (raw && VALID_MODES.has(raw)) return raw
  } catch { /* ignore storage errors */ }
  return 'herdr'
}

function saveMode(mode) {
  try {
    if (VALID_MODES.has(mode)) {
      globalThis.localStorage?.setItem(TUI_MODE_STORAGE_KEY, mode)
    }
  } catch { /* ignore storage errors */ }
}

function loadSavedCursorStyle() {
  try {
    return normalizeCursorStyle(globalThis.localStorage?.getItem(CURSOR_STYLE_STORAGE_KEY), 'bar')
  } catch {
    return 'bar'
  }
}

function saveCursorStyle(style) {
  try {
    const normalized = normalizeCursorStyle(style, 'bar')
    globalThis.localStorage?.setItem(CURSOR_STYLE_STORAGE_KEY, normalized)
  } catch { /* ignore storage errors */ }
}

function CursorStyleGlyph({ style }) {
  if (style === 'block') {
    return (
      <span
        className="dsh-fleet-tui-cursor-glyph dsh-fleet-tui-cursor-glyph--block"
        aria-hidden="true"
        style={{
          display: 'inline-block',
          width: 6,
          height: 11,
          borderRadius: 1,
          background: 'currentColor',
        }}
      />
    )
  }
  if (style === 'underline') {
    return (
      <span
        className="dsh-fleet-tui-cursor-glyph dsh-fleet-tui-cursor-glyph--underline"
        aria-hidden="true"
        style={{
          display: 'inline-block',
          width: 8,
          height: 11,
          borderBottom: '2px solid currentColor',
          boxSizing: 'border-box',
        }}
      />
    )
  }
  return (
    <span
      className="dsh-fleet-tui-cursor-glyph dsh-fleet-tui-cursor-glyph--bar"
      aria-hidden="true"
      style={{
        display: 'inline-block',
        width: 2,
        height: 11,
        borderRadius: 1,
        background: 'currentColor',
      }}
    />
  )
}

/**
 * Map a DOM KeyboardEvent to a terminal input payload.
 * Always emits `+`-separated chords (e.g. `ctrl+c`, `shift+tab`).
 */
export function mapKeyEventToPayload(e, selectedText = '') {
  if (!e || e.isComposing || e.keyCode === 229) return null
  const key = e.key
  if (!key || MODIFIER_ONLY_KEYS.has(key)) return null

  if (e.metaKey && !e.ctrlKey && !e.altKey) {
    if (key.toLowerCase() === 'c' && selectedText.length > 0) {
      return { type: 'copy' }
    }
    return null
  }
  if (e.metaKey) return null

  if (e.ctrlKey && !e.altKey && /^[a-zA-Z]$/.test(key)) {
    return { type: 'keys', keys: [`ctrl+${key.toLowerCase()}`] }
  }

  if (key === 'Tab' && !e.ctrlKey && !e.altKey) {
    return { type: 'keys', keys: [e.shiftKey ? 'shift+tab' : 'tab'] }
  }

  if (!e.ctrlKey && !e.altKey && Object.prototype.hasOwnProperty.call(SPECIAL_KEY_CHORDS, key)) {
    return { type: 'keys', keys: [SPECIAL_KEY_CHORDS[key]] }
  }

  if (key === ' ' && !e.ctrlKey && !e.altKey) {
    return { type: 'keys', keys: ['space'] }
  }

  if (key.length === 1 && !e.ctrlKey && !e.altKey) {
    return { type: 'text', text: key }
  }

  return null
}

/**
 * Compute terminal cols/rows from container pixel dimensions and monospace cell metrics.
 * Clamped to backend `TerminalBridge.resize` bounds: cols 20..400, rows 5..200.
 */
export function computeTerminalMetrics(widthPx, heightPx, charWidth = 7.2, lineHeight = 17.4) {
  const safeCw = Number.isFinite(charWidth) && charWidth > 2 ? charWidth : 7.2
  const safeLh = Number.isFinite(lineHeight) && lineHeight > 6 ? lineHeight : 17.4
  const rawCols = Number.isFinite(widthPx) && widthPx > 0 ? Math.floor(widthPx / safeCw) : 80
  const rawRows = Number.isFinite(heightPx) && heightPx > 0 ? Math.floor(heightPx / safeLh) : 24
  return {
    cols: Math.max(20, Math.min(400, rawCols)),
    rows: Math.max(5, Math.min(200, rawRows)),
  }
}

async function postJson(url, body) {
  const fetchFn = new HttpAdapter()._fetch
  if (typeof fetchFn !== 'function') return { ok: false, reason: 'no-fetch' }
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return await res.json().catch(() => ({ ok: res.ok }))
  } catch {
    return { ok: false, reason: 'network' }
  }
}

function resolveGridDimensions(effectiveScreen, pane, measuredDims) {
  const rectW = effectiveScreen?.rect?.width ?? pane?.layout?.width ?? null
  const rectH = effectiveScreen?.rect?.height ?? pane?.layout?.height ?? null

  const explicitCols = Number.isInteger(rectW) && rectW > 0
    ? rectW
    : Number.isInteger(effectiveScreen?.cols) && effectiveScreen.cols > 0
      ? effectiveScreen.cols
      : null

  const explicitRows = Number.isInteger(rectH) && rectH > 0
    ? rectH
    : Number.isInteger(effectiveScreen?.rows) && effectiveScreen.rows > 0
      ? effectiveScreen.rows
      : null

  const measuredTextCols = explicitCols === null && typeof effectiveScreen?.text === 'string' && effectiveScreen.text.length > 0
    ? Math.max(40, measureDisplayCols(effectiveScreen.text))
    : null

  const measuredTextRows = explicitRows === null && typeof effectiveScreen?.text === 'string' && effectiveScreen.text.length > 0
    ? Math.max(10, effectiveScreen.text.split('\n').length)
    : null

  return {
    cols: explicitCols ?? measuredTextCols ?? measuredDims.cols,
    rows: explicitRows ?? measuredTextRows ?? measuredDims.rows,
  }
}

function extractRemoteLabel(pane, sshMachine) {
  if (typeof sshMachine === 'string' && sshMachine.trim()) return sshMachine.trim()
  if (sshMachine && typeof sshMachine === 'object' && sshMachine.label) return String(sshMachine.label)
  if (pane?.machineLabel && pane.machineLabel !== 'local') return String(pane.machineLabel)
  if (pane?.machine && typeof pane.machine === 'string' && pane.machine !== 'local') return pane.machine
  if (typeof pane?.id === 'string' && pane.id.startsWith('m:')) {
    const rest = pane.id.slice(2)
    const idx = rest.indexOf(':')
    return idx > 0 ? rest.slice(0, idx) : rest
  }
  return ''
}

export function InteractiveTui({
  pane,
  transport = null,
  baseUrl = '',
  screenData = null,
  isFixture = false,
  onStatusHint = null,
  onSourceChange = null,
  onRefresh = null,
  onOpenFile = null,
  keysOpen = false,
  onToggleKeys = null,
  initialMode = null,
  sshMachine = null,
  machines = [],
  onOpenOfficialTerminal = null,
}) {
  const paneId = pane?.id ?? ''
  const remoteLabelFromPane = extractRemoteLabel(pane, sshMachine)
  const isRemotePane = Boolean(pane?.isRemote || remoteLabelFromPane)
  const writable = Boolean(pane?.writable)

  const resolveInitialMode = () => {
    if (initialMode && VALID_MODES.has(initialMode)) return initialMode
    const saved = loadSavedMode()
    if (saved === 'ssh-shell' && !isRemotePane && (!Array.isArray(machines) || machines.length === 0)) {
      return 'herdr'
    }
    if (saved === 'herdr-attach' && !writable) {
      return 'herdr'
    }
    return saved
  }

  const [termMode, setTermMode] = useState(resolveInitialMode)
  const [cursorStyle, setCursorStyle] = useState(loadSavedCursorStyle)
  const [selectedSshLabel, setSelectedSshLabel] = useState(() => remoteLabelFromPane || machines?.[0]?.label || '')
  const [liveScreen, setLiveScreen] = useState(null)
  const [streamMode, setStreamMode] = useState(() => (isFixture ? 'fixture' : 'connecting'))
  const [ptyState, setPtyState] = useState({ phase: 'idle', message: '' })
  const [ptyMeta, setPtyMeta] = useState(null)
  const [focused, setFocused] = useState(false)
  const [measuredDims, setMeasuredDims] = useState({ cols: 80, rows: 24 })
  const [scrollState, setScrollState] = useState({ offsetFromBottom: 0, maxOffsetFromBottom: null, viewportRows: null })
  const [zoomBusy, setZoomBusy] = useState(false)
  const [reconnectTick, setReconnectTick] = useState(0)
  const [localKeysOpen, setLocalKeysOpen] = useState(false)

  const lastNonReflowModeRef = useRef(termMode === 'reflow' ? 'herdr' : termMode)
  const surfaceRef = useRef(null)
  const measureRef = useRef(null)
  const wheelAccumRef = useRef(0)
  const wheelTimerRef = useRef(null)
  const hasLiveFrameRef = useRef(false)
  const onStatusHintRef = useRef(onStatusHint)
  onStatusHintRef.current = onStatusHint
  const onSourceChangeRef = useRef(onSourceChange)
  onSourceChangeRef.current = onSourceChange

  const showSshTab = Boolean(
    isRemotePane
    || initialMode === 'ssh-shell'
    || sshMachine
    || (Array.isArray(machines) && machines.length > 0),
  )

  // Keep selected SSH host synced when props change
  useEffect(() => {
    if (remoteLabelFromPane) {
      setSelectedSshLabel(remoteLabelFromPane)
    } else if (!selectedSshLabel && Array.isArray(machines) && machines.length > 0) {
      setSelectedSshLabel(machines[0].label || '')
    }
  }, [remoteLabelFromPane, machines, selectedSshLabel])

  // Switch cleanly when caller explicitly sets `initialMode` (e.g. clicking「SSH 终端」)
  useEffect(() => {
    if (initialMode && VALID_MODES.has(initialMode)) {
      if (initialMode !== 'reflow') lastNonReflowModeRef.current = initialMode
      setTermMode(initialMode)
    }
  }, [initialMode, sshMachine])

  const desiredSource = termMode === 'reflow' ? 'recent_unwrapped' : 'visible'
  const usesHerdrStream = termMode === 'herdr' || termMode === 'reflow'

  const handleModeChange = useCallback((nextMode) => {
    if (!VALID_MODES.has(nextMode)) return
    if (nextMode !== 'reflow') {
      lastNonReflowModeRef.current = nextMode
    }
    setTermMode(nextMode)
    saveMode(nextMode)
  }, [])

  const handleToggleReflow = useCallback(() => {
    setTermMode((prev) => {
      const next = prev === 'reflow' ? (lastNonReflowModeRef.current || 'herdr') : 'reflow'
      saveMode(next)
      return next
    })
  }, [])

  const handleCycleCursorStyle = useCallback(() => {
    setCursorStyle((prev) => {
      const idx = VALID_CURSOR_STYLES.indexOf(prev)
      const next = VALID_CURSOR_STYLES[(idx + 1) % VALID_CURSOR_STYLES.length]
      saveCursorStyle(next)
      return next
    })
  }, [])

  // Notify parent when terminal read source changes (`visible` <-> `recent_unwrapped`)
  useEffect(() => {
    onSourceChangeRef.current?.(desiredSource)
  }, [desiredSource])

  // Reset per-pane ephemeral state when switching panes
  useEffect(() => {
    setLiveScreen(null)
    hasLiveFrameRef.current = false
    setScrollState({ offsetFromBottom: 0, maxOffsetFromBottom: null, viewportRows: null })
    setStreamMode(isFixture ? 'fixture' : 'connecting')
    setPtyMeta(null)
  }, [paneId, isFixture])

  // Live SSE or Transport terminal subscription for Herdr modes (`herdr` | `reflow`)
  useEffect(() => {
    if (!paneId || !usesHerdrStream) return undefined
    if (isFixture || transport?.kind === 'fixture') {
      setStreamMode('fixture')
      return undefined
    }

    const applyIncomingFrame = (payload) => {
      if (!payload || typeof payload !== 'object') return
      hasLiveFrameRef.current = true
      setLiveScreen(payload)
      setStreamMode('live')
      if (typeof payload.offsetFromBottom === 'number') {
        setScrollState((prev) => ({
          offsetFromBottom: Math.max(0, payload.offsetFromBottom),
          maxOffsetFromBottom: typeof payload.maxOffsetFromBottom === 'number'
            ? payload.maxOffsetFromBottom
            : prev.maxOffsetFromBottom,
          viewportRows: typeof payload.viewportRows === 'number'
            ? payload.viewportRows
            : prev.viewportRows,
        }))
      }
    }

    if (typeof transport?.subscribeTerminal === 'function') {
      setStreamMode('connecting')
      const unsub = transport.subscribeTerminal(
        paneId,
        (frame) => {
          const payload = frame?.frame ?? frame
          applyIncomingFrame(payload)
        },
        {
          source: desiredSource,
          onOpen: () => setStreamMode('live'),
          onError: () => {
            setStreamMode(!hasLiveFrameRef.current && screenData ? 'fixture' : 'reconnecting')
          },
        },
      )
      return () => {
        try { unsub?.() } catch { /* ignore */ }
      }
    }

    const EventSourceCtor = globalThis.EventSource
    if (typeof EventSourceCtor !== 'function') {
      setStreamMode('fixture')
      return undefined
    }

    const params = new URLSearchParams({ pane: paneId, source: desiredSource })
    const url = `${baseUrl}/plugin/fleet/terminal/stream?${params.toString()}`
    let closed = false
    let es
    try {
      es = new EventSourceCtor(url)
    } catch {
      setStreamMode('fixture')
      return undefined
    }

    const handleFrame = (ev) => {
      if (closed || !ev?.data) return
      try {
        const parsed = JSON.parse(ev.data)
        const payload = parsed?.frame ?? parsed
        applyIncomingFrame(payload)
      } catch {
        // Ignore malformed SSE keepalive frames
      }
    }

    es.onopen = () => {
      if (!closed) setStreamMode('live')
    }
    es.onmessage = handleFrame
    es.addEventListener('screen', handleFrame)
    es.addEventListener('frame', handleFrame)
    es.onerror = () => {
      if (closed) return
      if (!hasLiveFrameRef.current && screenData) {
        setStreamMode('fixture')
      } else {
        setStreamMode('reconnecting')
      }
    }

    return () => {
      closed = true
      es.close()
    }
  }, [paneId, baseUrl, transport, isFixture, desiredSource, usesHerdrStream, reconnectTick, Boolean(screenData)])

  const effectiveScreen = streamMode === 'live' && liveScreen
    ? liveScreen
    : (liveScreen ?? screenData)

  // Measure viewport geometry for reflow fallback mode
  useEffect(() => {
    if (termMode !== 'reflow') return undefined
    const el = surfaceRef.current
    if (!el || !paneId) return undefined

    const measure = () => {
      const style = typeof globalThis.getComputedStyle === 'function'
        ? globalThis.getComputedStyle(el)
        : null
      const padX = style
        ? (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0)
        : 24
      const padY = style
        ? (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
        : 24
      const innerW = Math.max(0, el.clientWidth - padX)
      const innerH = Math.max(0, el.clientHeight - padY)
      if (innerW <= 0 || innerH <= 0) return

      let cw = 7.2
      let lh = 17.4
      const probe = measureRef.current
      if (probe && typeof probe.getBoundingClientRect === 'function') {
        const rect = probe.getBoundingClientRect()
        if (rect.width > 20) cw = rect.width / 10
        if (rect.height > 6) lh = rect.height
      }

      const nextDims = computeTerminalMetrics(innerW, innerH, cw, lh)
      setMeasuredDims((prev) => (prev.cols === nextDims.cols && prev.rows === nextDims.rows ? prev : nextDims))
    }

    measure()
    const ResizeObserverCtor = globalThis.ResizeObserver
    if (typeof ResizeObserverCtor !== 'function') return undefined
    const ro = new ResizeObserverCtor(() => measure())
    ro.observe(el)
    return () => ro.disconnect()
  }, [paneId, termMode])

  useEffect(() => () => clearTimeout(wheelTimerRef.current), [])

  const { cols: gridCols, rows: gridRows } = useMemo(
    () => resolveGridDimensions(effectiveScreen, pane, measuredDims),
    [effectiveScreen, pane, measuredDims],
  )

  const displayCols = ptyMeta?.cols ?? gridCols
  const displayRows = ptyMeta?.rows ?? gridRows

  const emitHint = useCallback((kind, text) => {
    const fn = onStatusHintRef.current
    if (typeof fn !== 'function') return
    fn({ kind, text })
  }, [])

  const sendInput = useCallback(async (payload) => {
    if (!paneId || !writable) return
    if (isFixture || streamMode === 'fixture') {
      emitHint('info', 'Fixture 演示模式，键盘输入仅在实时连接下生效')
      return
    }
    const res = typeof transport?.terminalInput === 'function'
      ? await transport.terminalInput(paneId, payload)
      : await postJson(`${baseUrl}/plugin/fleet/terminal/input`, {
        pane: paneId,
        ...payload,
      })
    if (res && res.ok === false && res.message) {
      emitHint('error', res.message)
    }
  }, [paneId, writable, isFixture, streamMode, transport, baseUrl, emitHint])

  const sendScroll = useCallback(async (opts) => {
    if (!paneId || isFixture || streamMode !== 'live') return null
    const body = { pane: paneId, paneId, ...opts }
    const res = typeof transport?.terminalScroll === 'function'
      ? await transport.terminalScroll(paneId, body)
      : await postJson(`${baseUrl}/plugin/fleet/terminal/scroll`, body)
    if (res && res.ok !== false && typeof res.offsetFromBottom === 'number') {
      setScrollState({
        offsetFromBottom: Math.max(0, res.offsetFromBottom),
        maxOffsetFromBottom: typeof res.maxOffsetFromBottom === 'number' ? res.maxOffsetFromBottom : null,
        viewportRows: typeof res.viewportRows === 'number' ? res.viewportRows : null,
      })
    }
    return res
  }, [paneId, isFixture, streamMode, transport, baseUrl])

  const handleJumpToBottom = useCallback(() => {
    setScrollState((prev) => ({ ...prev, offsetFromBottom: 0 }))
    void sendScroll({ offsetFromBottom: 0 })
  }, [sendScroll])

  const handleZoomToggle = useCallback(async () => {
    if (!paneId || !writable || zoomBusy) return
    if (isFixture || streamMode === 'fixture') {
      emitHint('info', 'Fixture 演示模式下不支持调整 Herdr 窗口缩放')
      return
    }
    setZoomBusy(true)
    try {
      const payload = { pane: paneId, paneId, action: 'zoom-toggle' }
      const res = typeof transport?.terminalLayout === 'function'
        ? await transport.terminalLayout(paneId, { action: 'zoom-toggle' })
        : await postJson(`${baseUrl}/plugin/fleet/terminal/layout`, payload)
      if (res && res.ok === false) {
        emitHint('error', res.message || '切换终端缩放失败')
      }
    } finally {
      setZoomBusy(false)
    }
  }, [paneId, writable, zoomBusy, isFixture, streamMode, transport, baseUrl, emitHint])

  const handleRefresh = useCallback(() => {
    if (typeof onRefresh === 'function') {
      onRefresh()
    }
    setReconnectTick((n) => n + 1)
  }, [onRefresh])

  const handleKeyDown = useCallback((e) => {
    if (!writable) return
    const composing = Boolean(e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229)
    if (composing) return
    const selectedText = globalThis.window?.getSelection?.()?.toString() ?? ''
    const mapped = mapKeyEventToPayload(e, selectedText)
    if (!mapped || mapped.type === 'copy') return
    e.preventDefault()
    e.stopPropagation()
    if (mapped.type === 'keys') {
      void sendInput({ keys: mapped.keys })
    } else if (mapped.type === 'text') {
      void sendInput({ text: mapped.text })
    }
  }, [writable, sendInput])

  const handlePaste = useCallback((e) => {
    if (!writable) return
    const raw = e.clipboardData?.getData('text/plain') ?? ''
    if (!raw) return
    e.preventDefault()
    e.stopPropagation()
    const normalized = raw.replace(/\r\n/g, '\n')
    void (async () => {
      for (let i = 0; i < normalized.length; i += MAX_PASTE_CHUNK) {
        const chunk = normalized.slice(i, i + MAX_PASTE_CHUNK)
        await sendInput({ text: chunk })
      }
    })()
  }, [writable, sendInput])

  const handleWheel = useCallback((e) => {
    if (!paneId || isFixture || streamMode !== 'live') return
    if (!Number.isFinite(e.deltaY) || e.deltaY === 0) return
    wheelAccumRef.current += e.deltaY
    if (wheelTimerRef.current) return
    wheelTimerRef.current = setTimeout(() => {
      wheelTimerRef.current = null
      const deltaY = wheelAccumRef.current
      wheelAccumRef.current = 0
      if (deltaY === 0) return
      const magnitude = Math.max(1, Math.min(200, Math.round(Math.abs(deltaY) / 24)))
      const deltaLines = deltaY < 0 ? magnitude : -magnitude
      void sendScroll({ deltaLines })
    }, WHEEL_THROTTLE_MS)
  }, [paneId, isFixture, streamMode, sendScroll])

  const parsedLines = useMemo(
    () => (termMode === 'reflow' ? parseAnsi(effectiveScreen?.text ?? '') : []),
    [termMode, effectiveScreen?.text],
  )

  // Keep computeAutoFitMetrics referenced cleanly for reflow layout diagnostics
  useMemo(() => computeAutoFitMetrics({ containerWidth: 0, cols: displayCols, rows: displayRows }), [displayCols, displayRows])

  const effectiveOffsetFromBottom = typeof effectiveScreen?.offsetFromBottom === 'number'
    ? Math.max(0, effectiveScreen.offsetFromBottom)
    : scrollState.offsetFromBottom

  // Resolve SSH host read-only protection
  const activeSshMachine = useMemo(() => {
    const label = selectedSshLabel || remoteLabelFromPane
    if (!label) return null
    if (sshMachine && typeof sshMachine === 'object' && sshMachine.label === label) return sshMachine
    return (machines ?? []).find((m) => m.label === label) ?? { label, readOnly: false }
  }, [selectedSshLabel, remoteLabelFromPane, sshMachine, machines])

  const safeLocalCwd = typeof pane?.cwd === 'string' && pane.cwd.startsWith('/')
    ? pane.cwd
    : undefined

  const ptyConfig = useMemo(() => {
    if (termMode === 'herdr-attach') {
      if (isRemotePane && activeSshMachine?.label) {
        return {
          mode: 'ssh-herdr',
          paneId,
          machine: activeSshMachine.label,
          session: pane?.herdrSession || undefined,
        }
      }
      return {
        mode: 'herdr-attach',
        paneId,
        cwd: safeLocalCwd,
        session: pane?.herdrSession || undefined,
      }
    }
    if (termMode === 'ssh-shell') {
      return {
        mode: 'ssh-shell',
        paneId,
        cwd: pane?.cwd || undefined,
        machine: activeSshMachine?.label || selectedSshLabel || '',
      }
    }
    return {
      mode: 'shell',
      paneId,
      cwd: safeLocalCwd,
    }
  }, [termMode, isRemotePane, paneId, safeLocalCwd, pane?.cwd, pane?.herdrSession, activeSshMachine?.label, selectedSshLabel])

  const effectiveWritable = useMemo(() => {
    if (termMode === 'ssh-shell' || (termMode === 'herdr-attach' && isRemotePane)) {
      if (activeSshMachine?.readOnly === true) return false
      return Boolean(pane ? pane.writable : true)
    }
    return writable
  }, [termMode, isRemotePane, activeSshMachine?.readOnly, pane, writable])

  const effectiveReadOnlyReason = useMemo(() => {
    if ((termMode === 'ssh-shell' || (termMode === 'herdr-attach' && isRemotePane)) && activeSshMachine?.readOnly === true) {
      return `远程主机 ${activeSshMachine.label} 已开启只读保护，请先在连接管理中解锁。`
    }
    if (!effectiveWritable) {
      return pane?.writableReason === 'policy-read-only'
        ? '当前写策略为只读（read-only），交互终端仅允许查看。'
        : '当前会话为只读模式，禁止向终端写入。'
    }
    return null
  }, [termMode, isRemotePane, activeSshMachine, effectiveWritable, pane?.writableReason])

  const isPtyTab = termMode === 'herdr-attach' || termMode === 'pty-shell' || termMode === 'ssh-shell'
  const effectiveStatusPhase = isPtyTab ? ptyState.phase : streamMode

  const modeDotClass = (effectiveStatusPhase === 'live' || effectiveStatusPhase === 'connected')
    ? 'dsh-fleet-dot dsh-fleet-dot--success'
    : (effectiveStatusPhase === 'reconnecting' || effectiveStatusPhase === 'connecting' || effectiveStatusPhase === 'disconnected')
      ? 'dsh-fleet-dot dsh-fleet-dot--blocked'
      : 'dsh-fleet-dot dsh-fleet-dot--idle'

  const modeLabel = isPtyTab
    ? (ptyState.phase === 'connected'
      ? (termMode === 'herdr-attach'
        ? (isRemotePane && activeSshMachine?.label ? `Herdr · ${activeSshMachine.label}` : 'Herdr PTY')
        : termMode === 'ssh-shell' && activeSshMachine?.label
          ? `SSH · ${activeSshMachine.label}`
          : 'PTY live')
      : ptyState.phase === 'connecting'
        ? 'connecting'
        : ptyState.phase === 'exited'
          ? 'exited'
          : ptyState.phase === 'readonly'
            ? '只读'
            : ptyState.phase === 'fixture'
              ? 'fixture'
              : 'disconnected')
    : (streamMode === 'live'
      ? 'live'
      : streamMode === 'reconnecting'
        ? 'reconnecting'
        : 'fixture')

  const isStandaloneKeys = typeof onToggleKeys !== 'function'
  const effectiveKeysOpen = isStandaloneKeys ? localKeysOpen : keysOpen
  const handleToggleKeys = isStandaloneKeys
    ? () => setLocalKeysOpen((v) => !v)
    : onToggleKeys

  const handleQuickKeyClick = (keyChord) => {
    if (!effectiveWritable) return
    void sendInput({ keys: [keyChord] })
  }

  const nextCursorStyle = VALID_CURSOR_STYLES[(VALID_CURSOR_STYLES.indexOf(cursorStyle) + 1) % VALID_CURSOR_STYLES.length]

  return (
    <div className="dsh-fleet-screen-wrap dsh-fleet-tui-shell">
      {/* V7 Clean 3-Mode Terminal Top Toolbar */}
      <div className="dsh-fleet-tui-bar">
        <div className="dsh-fleet-tui-bar-left">
          <span className="dsh-fleet-tui-status">
            <span className={modeDotClass} />
            <span>{modeLabel}</span>
          </span>
          <span className="dsh-fleet-num dsh-fleet-tui-dim" title={`终端网格 ${displayCols}×${displayRows}`}>
            {displayCols}×{displayRows}
          </span>

          {termMode === 'ssh-shell' && Array.isArray(machines) && machines.length > 1 && (
            <select
              className="dsh-fleet-tui-host-select"
              value={selectedSshLabel}
              onChange={(e) => setSelectedSshLabel(e.target.value)}
              aria-label="选择 SSH 远程主机"
            >
              {machines.map((m) => (
                <option key={m.label} value={m.label}>
                  {m.label}{m.readOnly ? ' (只读)' : ''}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="dsh-fleet-tui-bar-right">
          {/* V7 Primary Modes: Pane 画面 | Herdr 附着 | 交互 Shell (/ SSH 远程) */}
          <div className="dsh-fleet-tui-modes" role="tablist" aria-label="终端引擎模式">
            <button
              type="button"
              role="tab"
              aria-selected={termMode === 'herdr'}
              className={`dsh-fleet-tui-mode-btn ${termMode === 'herdr' ? 'dsh-fleet-tui-mode-btn--active' : ''}`}
              onClick={() => handleModeChange('herdr')}
              title="Pane 画面：DEC 2026 零闪烁差异行渲染 + FIFO 串行低延迟输入"
            >
              <IconTerminal size={11} />
              <span>Pane 画面</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={termMode === 'herdr-attach'}
              disabled={!writable}
              className={`dsh-fleet-tui-mode-btn dsh-fleet-tui-mode-btn--attach ${termMode === 'herdr-attach' ? 'dsh-fleet-tui-mode-btn--active' : ''}`}
              onClick={() => handleModeChange('herdr-attach')}
              title={writable
                ? 'Herdr 附着 (真 PTY)：60fps 原生字节流与原生光标，适合重度 TUI/vim 交互'
                : '只读模式下不可附着 Herdr 原生 PTY'}
            >
              <IconPlug size={11} />
              <span>Herdr 附着</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={termMode === 'pty-shell'}
              className={`dsh-fleet-tui-mode-btn ${termMode === 'pty-shell' ? 'dsh-fleet-tui-mode-btn--active' : ''}`}
              onClick={() => handleModeChange('pty-shell')}
              title="交互 Shell (PTY)：通过 DSH node-pty 在工作目录启动真交互本地 Shell"
            >
              <span>交互 Shell</span>
            </button>
            {showSshTab && (
              <button
                type="button"
                role="tab"
                aria-selected={termMode === 'ssh-shell'}
                className={`dsh-fleet-tui-mode-btn ${termMode === 'ssh-shell' ? 'dsh-fleet-tui-mode-btn--active' : ''}`}
                onClick={() => handleModeChange('ssh-shell')}
                title="SSH 远程交互：通过 ssh -tt 启动远程主机真交互终端"
              >
                <IconServer size={11} />
                <span>SSH 远程</span>
              </button>
            )}
          </div>

          {/* Compact Reflow text-wrap fallback toggle */}
          <button
            type="button"
            className={`dsh-fleet-ghost-btn dsh-fleet-tui-reflow-btn ${termMode === 'reflow' ? 'dsh-fleet-ghost-btn--active' : ''}`}
            aria-pressed={termMode === 'reflow'}
            onClick={handleToggleReflow}
            title="重排：切换无硬折行自动换行阅读模式"
            aria-label="切换重排阅读模式"
          >
            <IconWrap size={12} />
            <span>重排</span>
          </button>

          {/* Subtle Cursor Style Toggle in PTY mode (`bar` | `block` | `underline`) */}
          {isPtyTab && (
            <button
              type="button"
              className="dsh-fleet-ghost-btn dsh-fleet-tui-cursor-btn"
              onClick={handleCycleCursorStyle}
              title={`当前：${CURSOR_STYLE_LABELS[cursorStyle]}，点击切换为${CURSOR_STYLE_LABELS[nextCursorStyle]}`}
              aria-label={`切换光标样式（当前：${CURSOR_STYLE_LABELS[cursorStyle]}）`}
            >
              <CursorStyleGlyph style={cursorStyle} />
            </button>
          )}

          {typeof onOpenOfficialTerminal === 'function' && (
            <button
              type="button"
              className="dsh-fleet-ghost-btn dsh-fleet-tui-official-btn"
              onClick={() => onOpenOfficialTerminal(pane)}
              title="在 DSH 原生右侧栏打开官方终端标签页"
            >
              <IconExternal size={11} />
              <span>官方终端</span>
            </button>
          )}

          {writable && usesHerdrStream && (
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              disabled={zoomBusy || isFixture || streamMode === 'fixture'}
              onClick={handleZoomToggle}
              title="切换 Herdr 终端缩放 (pane.zoom)"
              aria-label="切换终端缩放"
            >
              <IconZoom size={12} />
            </button>
          )}

          {!effectiveWritable && (
            <span className="dsh-fleet-tui-focus">
              <IconEye size={12} />
              <span>只读</span>
            </span>
          )}

          {effectiveWritable && usesHerdrStream && (
            <button
              type="button"
              className={`dsh-fleet-ghost-btn ${effectiveKeysOpen ? 'dsh-fleet-ghost-btn--active' : ''}`}
              aria-expanded={effectiveKeysOpen}
              onClick={handleToggleKeys}
              title="展开或收起快捷按键条"
            >
              <IconKeyboard size={12} />
              <span>按键</span>
            </button>
          )}

          <button
            type="button"
            className="dsh-fleet-ghost-btn"
            onClick={handleRefresh}
            title="刷新终端连接"
            aria-label="刷新终端连接"
          >
            <IconRefresh size={12} />
          </button>
        </div>
      </div>

      {/* Primary Terminal Viewport */}
      <div className="dsh-fleet-tui-viewport">
        {termMode === 'herdr' && (
          <XtermTerminal
            key={`herdr:${paneId}:${reconnectTick}`}
            mode="herdr"
            pane={pane}
            screenData={effectiveScreen}
            transport={transport}
            baseUrl={baseUrl}
            writable={writable}
            readOnlyReason={effectiveReadOnlyReason}
            onPtyMeta={setPtyMeta}
            onOpenFile={onOpenFile}
            onScrollDelta={(deltaLines) => { void sendScroll({ deltaLines }) }}
          />
        )}

        {isPtyTab && (
          <XtermTerminal
            key={`pty:${termMode}:${activeSshMachine?.label || paneId}:${reconnectTick}`}
            mode="pty"
            pane={pane}
            transport={transport}
            baseUrl={baseUrl}
            ptyConfig={ptyConfig}
            cursorStyle={cursorStyle}
            writable={effectiveWritable}
            readOnlyReason={effectiveReadOnlyReason}
            onStatusChange={setPtyState}
            onPtyMeta={setPtyMeta}
            onOpenFile={onOpenFile}
          />
        )}

        {termMode === 'reflow' && (
          <div
            ref={surfaceRef}
            tabIndex={0}
            role="application"
            aria-label={`流式重排终端 ${pane?.sessionTitle || pane?.title || paneId || '未命名'}`}
            aria-roledescription="interactive terminal"
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onWheel={handleWheel}
            className={`dsh-fleet-screen-pre dsh-fleet-screen-pre--reflow dsh-fleet-screen-pre--wrap ${focused ? 'dsh-fleet-screen-pre--focused' : ''}`}
            style={{
              cursor: writable ? 'text' : 'default',
              '--tui-font-size': `${REFLOW_FONT_SIZE}px`,
              '--tui-line-height': String(REFLOW_LINE_HEIGHT),
              fontSize: `${REFLOW_FONT_SIZE}px`,
              lineHeight: REFLOW_LINE_HEIGHT,
            }}
          >
            <span
              ref={measureRef}
              aria-hidden="true"
              style={{
                position: 'absolute',
                visibility: 'hidden',
                pointerEvents: 'none',
                whiteSpace: 'pre',
                fontFamily: 'var(--fleet-mono)',
                fontSize: 12,
                lineHeight: 1.45,
              }}
            >
              MMMMMMMMMM
            </span>

            {effectiveScreen?.text != null ? (
              parsedLines.map((spans, li) => (
                <div key={li}>
                  {spans.length === 0 ? '\u00a0' : spans.map((span, si) => {
                    const style = spanToReactStyle(span.style)
                    if (typeof onOpenFile !== 'function' || !span.text) {
                      return <span key={si} style={style}>{span.text}</span>
                    }
                    const refs = extractFileReferences(span.text, { includeBare: true, includeDirs: true })
                    if (refs.length === 0) {
                      return <span key={si} style={style}>{span.text}</span>
                    }
                    const parts = []
                    let last = 0
                    for (let ri = 0; ri < refs.length; ri += 1) {
                      const r = refs[ri]
                      if (r.start > last) parts.push(span.text.slice(last, r.start))
                      parts.push(
                        <button
                          key={`ref-${ri}`}
                          type="button"
                          className="dsh-fleet-md-file-link dsh-fleet-tui-reflow-link"
                          style={{ color: style.color || 'inherit', fontWeight: style.fontWeight }}
                          onClick={(ev) => {
                            const sel = globalThis.window?.getSelection?.()?.toString() ?? ''
                            if (sel.length > 0) return
                            ev.stopPropagation()
                            onOpenFile({
                              target: r.path,
                              line: r.line,
                              endLine: r.endLine,
                              col: r.col,
                              source: 'tui-reflow',
                            })
                          }}
                          title={`点击预览 ${r.raw}`}
                        >
                          {r.raw}
                        </button>,
                      )
                      last = r.end
                    }
                    if (last < span.text.length) parts.push(span.text.slice(last))
                    return <span key={si} style={style}>{parts}</span>
                  })}
                </div>
              ))
            ) : (
              <div className="dsh-fleet-empty" style={{ minHeight: 140 }}>
                <span>{effectiveScreen?.message || '等待终端画面流…'}</span>
              </div>
            )}
          </div>
        )}

        {/* Floating Scrollback Return Pill */}
        {usesHerdrStream && effectiveOffsetFromBottom > 0 && (
          <button
            type="button"
            className="dsh-fleet-tui-scroll-pill"
            onClick={handleJumpToBottom}
            aria-label={`已向上翻阅 ${effectiveOffsetFromBottom} 行，点击回到最新`}
          >
            <span className="dsh-fleet-num">已向上翻阅 {effectiveOffsetFromBottom} 行 · 回到最新</span>
            <IconArrowDown size={12} />
          </button>
        )}
      </div>

      {/* Standalone Collapsible Quick-Key Bar (when parent Stage does not own the keybar) */}
      {isStandaloneKeys && effectiveWritable && usesHerdrStream && effectiveKeysOpen && (
        <div className="dsh-fleet-keybar" aria-label="终端快捷按键条">
          {QUICK_KEYS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => handleQuickKeyClick(key)}
              title={`发送按键 ${key}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
