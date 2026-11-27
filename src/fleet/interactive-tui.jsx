/**
 * Interactive Web TUI component for live herdr terminal panes.
 * - Streams <80ms ANSI updates over SSE (`/plugin/fleet/terminal/stream`) with graceful Fixture fallback.
 * - Full keyboard passthrough when focused and `pane.writable` (using `+`-separated key chords only).
 * - Mouse wheel scrollback (`/plugin/fleet/terminal/scroll`) and debounced ResizeObserver metrics (`/plugin/fleet/terminal/resize`).
 * - Quiet DSH-native toolbar integrating status, keyboard-bar toggle, and wrap toggle with zero emojis.
 * - Never logs typed text, pasted text, or keystrokes.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { parseAnsi, spanToReactStyle } from './ansi.js'
import { IconEye, IconKeyboard, IconWrap } from './icons.jsx'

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
const RESIZE_DEBOUNCE_MS = 200
const WHEEL_THROTTLE_MS = 110

/**
 * Map a DOM KeyboardEvent to a terminal input payload.
 * Always emits `+`-separated chords (e.g. `ctrl+c`, `shift+tab`).
 *
 * @param {KeyboardEvent | { key: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, shiftKey?: boolean, isComposing?: boolean, keyCode?: number }} e
 * @param {string} [selectedText]
 * @returns {{ type: 'keys', keys: string[] } | { type: 'text', text: string } | { type: 'copy' } | null}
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
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return await res.json().catch(() => ({ ok: res.ok }))
  } catch {
    return { ok: false, reason: 'network' }
  }
}

export function InteractiveTui({
  pane,
  baseUrl = '',
  screenData = null,
  isFixture = false,
  onStatusHint = null,
  keysOpen = false,
  onToggleKeys = null,
}) {
  const [liveScreen, setLiveScreen] = useState(null)
  const [streamMode, setStreamMode] = useState(() => (isFixture ? 'fixture' : 'connecting'))
  const [focused, setFocused] = useState(false)
  const [wrap, setWrap] = useState(false)
  const [measuredDims, setMeasuredDims] = useState({ cols: 80, rows: 24 })

  const surfaceRef = useRef(null)
  const measureRef = useRef(null)
  const lastSentResizeRef = useRef(null)
  const resizeTimerRef = useRef(null)
  const wheelAccumRef = useRef(0)
  const wheelTimerRef = useRef(null)
  const hasLiveFrameRef = useRef(false)
  const onStatusHintRef = useRef(onStatusHint)
  onStatusHintRef.current = onStatusHint

  const paneId = pane?.id ?? ''
  const writable = Boolean(pane?.writable)

  useEffect(() => {
    setLiveScreen(null)
    hasLiveFrameRef.current = false
    lastSentResizeRef.current = null
    setStreamMode(isFixture ? 'fixture' : 'connecting')
  }, [paneId, isFixture])

  useEffect(() => {
    if (!paneId) return undefined
    const EventSourceCtor = globalThis.EventSource
    if (isFixture || typeof EventSourceCtor !== 'function') {
      setStreamMode('fixture')
      return undefined
    }

    const url = `${baseUrl}/plugin/fleet/terminal/stream?pane=${encodeURIComponent(paneId)}`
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
        if (payload && typeof payload === 'object') {
          hasLiveFrameRef.current = true
          setLiveScreen(payload)
          setStreamMode('live')
        }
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
  }, [paneId, baseUrl, isFixture, Boolean(screenData)])

  const effectiveScreen = streamMode === 'live' && liveScreen
    ? liveScreen
    : (liveScreen ?? screenData)

  const displayCols = Number.isInteger(effectiveScreen?.cols) && effectiveScreen.cols > 0
    ? effectiveScreen.cols
    : measuredDims.cols
  const displayRows = Number.isInteger(effectiveScreen?.rows) && effectiveScreen.rows > 0
    ? effectiveScreen.rows
    : measuredDims.rows

  useEffect(() => {
    const el = surfaceRef.current
    if (!el || !paneId) return undefined

    const measureAndSync = () => {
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

      const next = computeTerminalMetrics(innerW, innerH, cw, lh)
      setMeasuredDims((prev) => (prev.cols === next.cols && prev.rows === next.rows ? prev : next))

      if (!writable || isFixture || streamMode === 'fixture') return
      const prevSent = lastSentResizeRef.current
      if (prevSent && prevSent.cols === next.cols && prevSent.rows === next.rows) return

      clearTimeout(resizeTimerRef.current)
      resizeTimerRef.current = setTimeout(() => {
        lastSentResizeRef.current = next
        void postJson(`${baseUrl}/plugin/fleet/terminal/resize`, {
          pane: paneId,
          cols: next.cols,
          rows: next.rows,
        })
      }, RESIZE_DEBOUNCE_MS)
    }

    measureAndSync()
    const ResizeObserverCtor = globalThis.ResizeObserver
    if (typeof ResizeObserverCtor !== 'function') {
      return () => clearTimeout(resizeTimerRef.current)
    }
    const ro = new ResizeObserverCtor(() => measureAndSync())
    ro.observe(el)
    return () => {
      ro.disconnect()
      clearTimeout(resizeTimerRef.current)
    }
  }, [paneId, baseUrl, writable, isFixture, streamMode])

  useEffect(() => () => clearTimeout(wheelTimerRef.current), [])

  const sendInput = useCallback(async (payload) => {
    if (!paneId || !writable) return
    if (isFixture || streamMode === 'fixture') {
      onStatusHintRef.current?.('Fixture 演示模式，键盘输入仅在实时连接下生效')
      return
    }
    const res = await postJson(`${baseUrl}/plugin/fleet/terminal/input`, {
      pane: paneId,
      ...payload,
    })
    if (res && res.ok === false && res.message) {
      onStatusHintRef.current?.(res.message)
    }
  }, [paneId, writable, isFixture, streamMode, baseUrl])

  const handleKeyDown = useCallback((e) => {
    if (!writable) return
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
    if (focused) {
      e.preventDefault()
    }
    wheelAccumRef.current += e.deltaY
    if (wheelTimerRef.current) return
    wheelTimerRef.current = setTimeout(() => {
      wheelTimerRef.current = null
      const delta = wheelAccumRef.current
      wheelAccumRef.current = 0
      if (delta === 0) return
      const magnitude = Math.max(1, Math.min(200, Math.round(Math.abs(delta) / 24)))
      const lines = delta > 0 ? magnitude : -magnitude
      void postJson(`${baseUrl}/plugin/fleet/terminal/scroll`, {
        pane: paneId,
        lines,
      })
    }, WHEEL_THROTTLE_MS)
  }, [paneId, baseUrl, isFixture, streamMode, focused])

  const parsedLines = useMemo(
    () => parseAnsi(effectiveScreen?.text ?? ''),
    [effectiveScreen?.text],
  )

  const modeDotClass = streamMode === 'live'
    ? 'dsh-fleet-dot dsh-fleet-dot--done'
    : streamMode === 'reconnecting'
      ? 'dsh-fleet-dot dsh-fleet-dot--blocked'
      : 'dsh-fleet-dot dsh-fleet-dot--idle'

  const modeLabel = streamMode === 'live'
    ? 'live'
    : streamMode === 'reconnecting'
      ? 'reconnecting'
      : 'fixture'

  const focusHintText = !writable
    ? '只读终端'
    : focused
      ? '键盘已接管'
      : '点击终端交互'

  return (
    <div className="dsh-fleet-screen-wrap" style={{ position: 'relative' }}>
      {/* Quiet DSH-native status strip (no boxy card wrapper) */}
      <div className="dsh-fleet-tui-bar">
        <div className="dsh-fleet-tui-bar-left">
          <span className="dsh-fleet-tui-status">
            <span className={modeDotClass} />
            <span>{modeLabel}</span>
          </span>
          <span className="dsh-fleet-num dsh-fleet-tui-dim">
            {displayCols}×{displayRows}
          </span>
          {typeof effectiveScreen?.revision === 'number' && (
            <span className="dsh-fleet-num dsh-fleet-tui-dim">
              #{effectiveScreen.revision}
            </span>
          )}
        </div>

        <div className="dsh-fleet-tui-bar-right">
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
            className={`dsh-fleet-ghost-btn ${wrap ? 'dsh-fleet-ghost-btn--active' : ''}`}
            aria-pressed={wrap}
            onClick={() => setWrap((v) => !v)}
            title="切换自动换行"
          >
            <IconWrap size={12} />
            <span>换行</span>
          </button>
        </div>
      </div>

      {/* Focusable interactive terminal surface */}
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
        className={`dsh-fleet-screen-pre ${wrap ? 'dsh-fleet-screen-pre--wrap' : ''} ${focused ? 'dsh-fleet-screen-pre--focused' : ''}`}
        style={{ cursor: writable ? 'text' : 'default' }}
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
    </div>
  )
}
