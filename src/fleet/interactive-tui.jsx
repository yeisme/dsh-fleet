/**
 * Adaptive Web TUI Engine (V5) for live Herdr terminal panes.
 * - Three persisted layout modes (`dsh-fleet:tui-mode`):
 *     1. `fit` (default — 自适应铺满): dynamically computes `--tui-font-size` (9.5px..14.5px) via ResizeObserver
 *        + real Herdr `pane.layout` rect (fallback to East Asian `measureDisplayCols`) for zero horizontal clipping.
 *     2. `reflow` (流式重排): subscribes to Herdr `recent_unwrapped` source at comfortable 12.5px wrapping.
 *     3. `native` (1:1 原始): fixed 12px monospace grid with horizontal scroll.
 * - Real Herdr `pane.scroll` (`deltaLines` / `offsetFromBottom`) + floating scrollback return pill.
 * - Herdr `pane.zoom` toggle (`terminalLayout`) when writable.
 * - Full keyboard passthrough using `+`-separated key chords ONLY (`ctrl+c`, `shift+tab`, `ctrl+d`),
 *   IME composition safety, read-only guard, and zero logging of typed/pasted content.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { parseAnsi, spanToReactStyle } from './ansi.js'
import { computeAutoFitMetrics, measureDisplayCols } from './composer-helpers.js'
import {
  IconArrowDown,
  IconEye,
  IconFit,
  IconKeyboard,
  IconRefresh,
  IconZoom,
} from './icons.jsx'

const TUI_MODE_STORAGE_KEY = 'dsh-fleet:tui-mode'
const VALID_MODES = new Set(['fit', 'reflow', 'native'])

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

const MAX_PASTE_CHUNK = 4000
const WHEEL_THROTTLE_MS = 90
const REFLOW_FONT_SIZE = 12.5
const REFLOW_LINE_HEIGHT = 1.55
const NATIVE_FONT_SIZE = 12
const NATIVE_LINE_HEIGHT = 1.48

function loadTuiMode() {
  try {
    const raw = globalThis.localStorage?.getItem(TUI_MODE_STORAGE_KEY)
    if (raw && VALID_MODES.has(raw)) return raw
  } catch { /* ignore storage errors */ }
  return 'fit'
}

function saveTuiMode(mode) {
  try {
    if (VALID_MODES.has(mode)) {
      globalThis.localStorage?.setItem(TUI_MODE_STORAGE_KEY, mode)
    }
  } catch { /* ignore storage errors */ }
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
  const fetchFn = globalThis.fetch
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

export function InteractiveTui({
  pane,
  transport = null,
  baseUrl = '',
  screenData = null,
  isFixture = false,
  onStatusHint = null,
  onSourceChange = null,
  onRefresh = null,
  keysOpen = false,
  onToggleKeys = null,
}) {
  const [liveScreen, setLiveScreen] = useState(null)
  const [streamMode, setStreamMode] = useState(() => (isFixture ? 'fixture' : 'connecting'))
  const [focused, setFocused] = useState(false)
  const [layoutMode, setLayoutMode] = useState(() => loadTuiMode())
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0, charAspect: 0.6 })
  const [measuredDims, setMeasuredDims] = useState({ cols: 80, rows: 24 })
  const [scrollState, setScrollState] = useState({ offsetFromBottom: 0, maxOffsetFromBottom: null, viewportRows: null })
  const [zoomBusy, setZoomBusy] = useState(false)
  const [reconnectTick, setReconnectTick] = useState(0)

  const surfaceRef = useRef(null)
  const measureRef = useRef(null)
  const wheelAccumRef = useRef(0)
  const wheelTimerRef = useRef(null)
  const hasLiveFrameRef = useRef(false)
  const onStatusHintRef = useRef(onStatusHint)
  onStatusHintRef.current = onStatusHint
  const onSourceChangeRef = useRef(onSourceChange)
  onSourceChangeRef.current = onSourceChange

  const paneId = pane?.id ?? ''
  const writable = Boolean(pane?.writable)
  const desiredSource = layoutMode === 'reflow' ? 'recent_unwrapped' : 'visible'

  const handleModeChange = useCallback((nextMode) => {
    if (!VALID_MODES.has(nextMode)) return
    setLayoutMode(nextMode)
    saveTuiMode(nextMode)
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
  }, [paneId, isFixture])

  // Live SSE or Transport terminal subscription supporting `source=visible|recent_unwrapped`
  useEffect(() => {
    if (!paneId) return undefined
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
  }, [paneId, baseUrl, transport, isFixture, desiredSource, reconnectTick, Boolean(screenData)])

  const effectiveScreen = streamMode === 'live' && liveScreen
    ? liveScreen
    : (liveScreen ?? screenData)

  // Track viewport container geometry + real monospace glyph aspect via ResizeObserver
  useEffect(() => {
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
      let charAspect = 0.6
      const probe = measureRef.current
      if (probe && typeof probe.getBoundingClientRect === 'function') {
        const rect = probe.getBoundingClientRect()
        if (rect.width > 20) {
          cw = rect.width / 10
          charAspect = Math.max(0.45, Math.min(0.85, cw / 12))
        }
        if (rect.height > 6) lh = rect.height
      }

      setContainerSize((prev) => (
        Math.abs(prev.width - innerW) < 1
        && Math.abs(prev.height - innerH) < 1
        && Math.abs(prev.charAspect - charAspect) < 0.005
          ? prev
          : { width: innerW, height: innerH, charAspect }
      ))

      const nextDims = computeTerminalMetrics(innerW, innerH, cw, lh)
      setMeasuredDims((prev) => (prev.cols === nextDims.cols && prev.rows === nextDims.rows ? prev : nextDims))
    }

    measure()
    const ResizeObserverCtor = globalThis.ResizeObserver
    if (typeof ResizeObserverCtor !== 'function') return undefined
    const ro = new ResizeObserverCtor(() => measure())
    ro.observe(el)
    return () => ro.disconnect()
  }, [paneId])

  useEffect(() => () => clearTimeout(wheelTimerRef.current), [])

  const { cols: displayCols, rows: displayRows } = useMemo(
    () => resolveGridDimensions(effectiveScreen, pane, measuredDims),
    [effectiveScreen, pane, measuredDims],
  )

  const effectiveFitCols = useMemo(() => {
    const text = effectiveScreen?.text
    if (typeof text !== 'string' || text.length === 0) return displayCols
    const contentCols = measureDisplayCols(text)
    if (contentCols <= 0) return displayCols
    // When a wide Herdr pane has narrower visible content, fit to actual content columns
    // (capped by physical grid width and floored at 40) for crisper legibility in narrow panes.
    return Math.min(displayCols, Math.max(40, contentCols))
  }, [effectiveScreen?.text, displayCols])

  const fitMetrics = useMemo(
    () => computeAutoFitMetrics({
      containerWidth: containerSize.width,
      containerHeight: containerSize.height,
      cols: effectiveFitCols,
      rows: displayRows,
      charAspect: containerSize.charAspect,
      minFont: 9.5,
      maxFont: 14.5,
    }),
    [containerSize.width, containerSize.height, containerSize.charAspect, effectiveFitCols, displayRows],
  )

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
    if (focused || layoutMode === 'fit') {
      e.preventDefault()
    }
    wheelAccumRef.current += e.deltaY
    if (wheelTimerRef.current) return
    wheelTimerRef.current = setTimeout(() => {
      wheelTimerRef.current = null
      const deltaY = wheelAccumRef.current
      wheelAccumRef.current = 0
      if (deltaY === 0) return
      const magnitude = Math.max(1, Math.min(200, Math.round(Math.abs(deltaY) / 24)))
      // Scrolling wheel UP (deltaY < 0) increases offsetFromBottom (positive deltaLines);
      // scrolling wheel DOWN (deltaY > 0) returns toward bottom (negative deltaLines).
      const deltaLines = deltaY < 0 ? magnitude : -magnitude
      void sendScroll({ deltaLines })
    }, WHEEL_THROTTLE_MS)
  }, [paneId, isFixture, streamMode, focused, layoutMode, sendScroll])

  const parsedLines = useMemo(
    () => parseAnsi(effectiveScreen?.text ?? ''),
    [effectiveScreen?.text],
  )

  const effectiveOffsetFromBottom = typeof effectiveScreen?.offsetFromBottom === 'number'
    ? Math.max(0, effectiveScreen.offsetFromBottom)
    : scrollState.offsetFromBottom

  const modeDotClass = streamMode === 'live'
    ? 'dsh-fleet-dot dsh-fleet-dot--success'
    : streamMode === 'reconnecting'
      ? 'dsh-fleet-dot dsh-fleet-dot--blocked'
      : 'dsh-fleet-dot dsh-fleet-dot--idle'

  const modeLabel = streamMode === 'live'
    ? 'live'
    : streamMode === 'reconnecting'
      ? 'reconnecting'
      : 'fixture'

  const focusHintText = !writable
    ? '只读'
    : focused
      ? '键盘已接管'
      : '点击交互'

  const activeFontSize = layoutMode === 'fit'
    ? fitMetrics.fontSize
    : layoutMode === 'reflow'
      ? REFLOW_FONT_SIZE
      : NATIVE_FONT_SIZE

  const activeLineHeight = layoutMode === 'fit'
    ? fitMetrics.lineHeight
    : layoutMode === 'reflow'
      ? REFLOW_LINE_HEIGHT
      : NATIVE_LINE_HEIGHT

  const layoutReadout = layoutMode === 'fit'
    ? `自适应 ${fitMetrics.fontSize}px`
    : layoutMode === 'reflow'
      ? `重排 ${REFLOW_FONT_SIZE}px`
      : `1:1 ${NATIVE_FONT_SIZE}px`

  const surfaceClassName = [
    'dsh-fleet-screen-pre',
    layoutMode === 'fit' ? 'dsh-fleet-screen-pre--fit' : '',
    layoutMode === 'fit' && fitMetrics.clipped ? 'dsh-fleet-screen-pre--fit-clipped' : '',
    layoutMode === 'reflow' ? 'dsh-fleet-screen-pre--reflow dsh-fleet-screen-pre--wrap' : '',
    layoutMode === 'native' ? 'dsh-fleet-screen-pre--native' : '',
    focused ? 'dsh-fleet-screen-pre--focused' : '',
  ].filter(Boolean).join(' ')

  const surfaceStyle = {
    cursor: writable ? 'text' : 'default',
    '--tui-font-size': `${activeFontSize}px`,
    '--tui-line-height': String(activeLineHeight),
    fontSize: `${activeFontSize}px`,
    lineHeight: activeLineHeight,
  }

  return (
    <div className="dsh-fleet-screen-wrap dsh-fleet-tui-shell">
      {/* Compact Adaptive TUI Top Toolbar */}
      <div className="dsh-fleet-tui-bar">
        <div className="dsh-fleet-tui-bar-left">
          <span className="dsh-fleet-tui-status">
            <span className={modeDotClass} />
            <span>{modeLabel}</span>
          </span>
          <span className="dsh-fleet-num dsh-fleet-tui-dim" title={`物理网格 ${displayCols}×${displayRows}`}>
            {displayCols}×{displayRows} · {layoutReadout}
          </span>
        </div>

        <div className="dsh-fleet-tui-bar-right">
          {/* 3-Mode Adaptive Layout Segmented Control */}
          <div className="dsh-fleet-tui-modes" role="group" aria-label="终端布局模式">
            <button
              type="button"
              className={`dsh-fleet-tui-mode-btn ${layoutMode === 'fit' ? 'dsh-fleet-tui-mode-btn--active' : ''}`}
              aria-pressed={layoutMode === 'fit'}
              onClick={() => handleModeChange('fit')}
              title="自适应铺满：自动缩放等宽字号适配容器宽度"
            >
              <IconFit size={11} />
              <span>自适应</span>
            </button>
            <button
              type="button"
              className={`dsh-fleet-tui-mode-btn ${layoutMode === 'reflow' ? 'dsh-fleet-tui-mode-btn--active' : ''}`}
              aria-pressed={layoutMode === 'reflow'}
              onClick={() => handleModeChange('reflow')}
              title="流式重排：读取无硬折行文本并自动换行"
            >
              <span>重排</span>
            </button>
            <button
              type="button"
              className={`dsh-fleet-tui-mode-btn ${layoutMode === 'native' ? 'dsh-fleet-tui-mode-btn--active' : ''}`}
              aria-pressed={layoutMode === 'native'}
              onClick={() => handleModeChange('native')}
              title="1:1 原始：固定 12px 网格与水平滚动"
            >
              <span>1:1</span>
            </button>
          </div>

          {writable && (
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

          <span className={`dsh-fleet-tui-focus ${focused && writable ? 'dsh-fleet-tui-focus--active' : ''}`}>
            {!writable ? <IconEye size={12} /> : <IconKeyboard size={12} />}
            <span>{focusHintText}</span>
          </span>

          {writable && typeof onToggleKeys === 'function' && (
            <button
              type="button"
              className={`dsh-fleet-ghost-btn ${keysOpen ? 'dsh-fleet-ghost-btn--active' : ''}`}
              aria-expanded={keysOpen}
              onClick={onToggleKeys}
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
            title="刷新终端画面流"
            aria-label="刷新终端画面流"
          >
            <IconRefresh size={12} />
          </button>
        </div>
      </div>

      {/* Focusable Interactive Terminal Surface */}
      <div className="dsh-fleet-tui-viewport">
        <div
          ref={surfaceRef}
          tabIndex={0}
          role="application"
          aria-label={`终端 ${pane?.title || paneId || '未命名'}，${focusHintText}`}
          aria-roledescription="interactive terminal"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onWheel={handleWheel}
          className={surfaceClassName}
          style={surfaceStyle}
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
                {spans.length === 0 ? '\u00a0' : spans.map((span, si) => (
                  <span key={si} style={spanToReactStyle(span.style)}>{span.text}</span>
                ))}
              </div>
            ))
          ) : (
            <div className="dsh-fleet-empty" style={{ minHeight: 140 }}>
              <span>{effectiveScreen?.message || '等待终端画面流…'}</span>
            </div>
          )}
        </div>

        {/* Floating Scrollback Return Pill */}
        {effectiveOffsetFromBottom > 0 && (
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
    </div>
  )
}
