/**
 * Official DSH-Grade `@xterm/xterm` v6 Terminal Surface for dsh-fleet V7.
 *
 * - Ported 1:1 from `@deepseek-ai/dsh-client-ui-sidebar-terminal`:
 *     - `FleetTerminalTheme`: OSC 4/104/10-12/110-112 protection, `minimumContrastRatio: 4.5`,
 *       auto-observes `document.documentElement` theme class/attribute & prefers-color-scheme
 *       to re-read `--dsw-alias-bg-base` and `--dsw-alias-label-primary`.
 *     - Zero-lag WCAG cursor observer (`observeFleetCursor`): NEVER runs synchronous
 *       `cursor.classList.remove` + `getComputedStyle` on every `xterm.onRender` tick!
 *       Computes cursor CSS variables on mount, theme change, and at most once per 300ms
 *       via coalesced `requestAnimationFrame` (and skips completely in `herdr` mode when hidden).
 *     - Embedded `@xterm/xterm` v6 stylesheet injected idempotently via `ensureXtermStyles()`
 *       (zero separate CSS asset so `Bun.build` emits strictly ONE JS bundle!).
 * - Dual seamless modes with FIFO serialized typing queue (`createSerialInputQueue`):
 *     1. `mode === 'herdr'`: zero-flicker DEC Mode 2026 differential ANSI patching
 *        (`buildDifferentialAnsiPatch` + `detectTuiCursorState`) — NO jarring `\x1b[2J` clear,
 *        no double-cursor ghosting, no trailing cursor jump, active selection preserved.
 *     2. `mode === 'pty'`: connects to `/plugin/fleet/pty/open` + SSE `/plugin/fleet/pty/stream`
 *        + `/plugin/fleet/pty/input` + debounced `FitAddon` `/plugin/fleet/pty/resize` + cleanup
 *        `/plugin/fleet/pty/close`, with crisp configurable cursorStyle (`bar` | `block` | `underline`),
 *        smoothScrollDuration, and clean reconnect UI on disconnect/exit.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { HttpAdapter } from '../sdk/adapters/http.js'
import {
  mapXtermDataToHerdrPayload,
  normalizeAnsiForXterm,
  parseOscColor,
} from './composer-helpers.js'
import {
  IconAlert,
  IconEye,
  IconRefresh,
  IconServer,
  IconTerminal,
  IconWifiOff,
} from './icons.jsx'
import {
  buildDifferentialAnsiPatch,
  createSerialInputQueue,
  CURSOR_STYLE_STORAGE_KEY,
  detectTuiCursorState,
  normalizeCursorStyle,
  splitAnsiLines,
} from './terminal-diff-helpers.js'
import { extractTerminalBufferLinks, parseFileRefString } from './file-link-helpers.js'

export { mapXtermDataToHerdrPayload, normalizeAnsiForXterm, parseOscColor }

let cachedXtermModules = null
function loadXtermModules() {
  if (cachedXtermModules) return cachedXtermModules
  // Lazy CJS load keeps @xterm/xterm & @xterm/addon-fit bundled inside client.js while deferring
  // @xterm/xterm's top-level `document` feature detection until a DOM actually mounts XtermTerminal.
  // eslint-disable-next-line no-undef
  const xtermPkg = require('@xterm/xterm')
  // eslint-disable-next-line no-undef
  const fitPkg = require('@xterm/addon-fit')
  cachedXtermModules = { Terminal: xtermPkg.Terminal, FitAddon: fitPkg.FitAddon }
  return cachedXtermModules
}

export const XTERM_STYLE_ID = 'dsh-fleet-xterm-css'

const TERMINAL_FONT_STACK = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
const FOCUS_REPORTS = new Set(['\x1b[I', '\x1b[O'])
const ANSI_KEYS = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
]
const SPECIAL_KEYS = ['foreground', 'background', 'cursor']
const RESIZE_DEBOUNCE_MS = 120
const WHEEL_THROTTLE_MS = 90
const CURSOR_SYNC_THROTTLE_MS = 300
const INPUT_BATCH_MS = 12

function readStoredCursorStyle() {
  try {
    const raw = globalThis.localStorage?.getItem(CURSOR_STYLE_STORAGE_KEY)
    return normalizeCursorStyle(raw, 'bar')
  } catch {
    return 'bar'
  }
}

const XTERM_BASE_CSS = `
.xterm {
  cursor: text;
  position: relative;
  user-select: none;
  -webkit-user-select: none;
}
.xterm.focus,
.xterm:focus {
  outline: none;
}
.xterm .xterm-helpers {
  position: absolute;
  top: 0;
  z-index: 5;
}
.xterm .xterm-helper-textarea {
  padding: 0;
  border: 0;
  margin: 0;
  position: absolute;
  opacity: 0;
  left: -9999em;
  top: 0;
  width: 0;
  height: 0;
  z-index: -5;
  white-space: nowrap;
  overflow: hidden;
  resize: none;
}
.xterm .composition-view {
  background: var(--dsw-alias-bg-base, #000000);
  color: var(--dsw-alias-label-primary, #ffffff);
  display: none;
  position: absolute;
  white-space: nowrap;
  z-index: 1;
}
.xterm .composition-view.active {
  display: block;
}
.xterm .xterm-viewport {
  background-color: var(--dsw-alias-bg-base, #ffffff);
  overflow-y: scroll;
  cursor: default;
  position: absolute;
  right: 0;
  left: 0;
  top: 0;
  bottom: 0;
}
.xterm .xterm-screen {
  position: relative;
}
.xterm .xterm-screen canvas {
  position: absolute;
  left: 0;
  top: 0;
}
.xterm-char-measure-element {
  display: inline-block;
  visibility: hidden;
  position: absolute;
  top: 0;
  left: -9999em;
  line-height: normal;
}
.xterm.enable-mouse-events {
  cursor: default;
}
.xterm.xterm-cursor-pointer,
.xterm .xterm-cursor-pointer {
  cursor: pointer;
}
.xterm.column-select.focus {
  cursor: crosshair;
}
.xterm .xterm-accessibility:not(.debug),
.xterm .xterm-message {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  right: 0;
  z-index: 10;
  color: transparent;
  pointer-events: none;
}
.xterm .xterm-accessibility-tree:not(.debug) *::selection {
  color: transparent;
}
.xterm .xterm-accessibility-tree {
  font-family: monospace;
  user-select: text;
  white-space: pre;
}
.xterm .xterm-accessibility-tree > div {
  transform-origin: left;
  width: fit-content;
}
.xterm .live-region {
  position: absolute;
  left: -9999px;
  width: 1px;
  height: 1px;
  overflow: hidden;
}
.xterm-dim {
  opacity: 1 !important;
}
.xterm-underline-1 { text-decoration: underline; }
.xterm-underline-2 { text-decoration: double underline; }
.xterm-underline-3 { text-decoration: wavy underline; }
.xterm-underline-4 { text-decoration: dotted underline; }
.xterm-underline-5 { text-decoration: dashed underline; }
.xterm-overline { text-decoration: overline; }
.xterm-strikethrough { text-decoration: line-through; }
.xterm-screen .xterm-decoration-container .xterm-decoration { z-index: 6; position: absolute; }
.xterm-screen .xterm-decoration-container .xterm-decoration.xterm-decoration-top-layer { z-index: 7; }
.xterm-decoration-overview-ruler { z-index: 8; position: absolute; top: 0; right: 0; pointer-events: none; }
.xterm-decoration-top { z-index: 2; position: relative; }
.xterm .xterm-scrollable-element > .scrollbar { cursor: default; }
.xterm .xterm-scrollable-element > .visible { opacity: 1; background: rgba(0, 0, 0, 0); transition: opacity 100ms linear; z-index: 11; }
.xterm .xterm-scrollable-element > .invisible { opacity: 0; pointer-events: none; }
.xterm .xterm-scrollable-element > .invisible.fade { transition: opacity 800ms linear; }
.dsh-fleet-xterm-screen .xterm { height: 100%; }
.dsh-fleet-xterm-screen .xterm-viewport { background: var(--dsw-alias-bg-base, var(--fleet-bg, #ffffff)); }
.dsh-fleet-xterm-screen .xterm-cursor { opacity: 1; }
.dsh-fleet-xterm-screen .xterm .xterm-rows .xterm-cursor.xterm-cursor-block {
  background-color: var(--terminal-cursor);
  color: var(--terminal-cursor-accent);
}
.dsh-fleet-xterm-screen .xterm .xterm-rows .xterm-cursor.xterm-cursor-block:not(.xterm-cursor-blink) {
  background-color: var(--terminal-cursor) !important;
  color: var(--terminal-cursor-accent) !important;
}
.dsh-fleet-xterm-screen .xterm .xterm-rows .xterm-cursor.xterm-cursor-outline { outline-color: var(--terminal-cursor); }
.dsh-fleet-xterm-screen .xterm .xterm-rows .xterm-cursor.xterm-cursor-bar {
  box-shadow: 2px 0 0 var(--terminal-cursor) inset;
}
.dsh-fleet-xterm-screen .xterm .xterm-rows .xterm-cursor.xterm-cursor-underline {
  border-bottom: 2px solid var(--terminal-cursor);
}
.dsh-fleet-xterm-screen .xterm .xterm-rows.xterm-focus .xterm-cursor.xterm-cursor-block.xterm-cursor-blink {
  animation: dsh-fleet-terminal-cursor-blink 1s step-end infinite;
}
.dsh-fleet-xterm-screen .xterm .xterm-rows.xterm-focus .xterm-cursor.xterm-cursor-bar.xterm-cursor-blink,
.dsh-fleet-xterm-screen .xterm .xterm-rows.xterm-focus .xterm-cursor.xterm-cursor-underline.xterm-cursor-blink {
  animation: dsh-fleet-terminal-bar-blink 1s step-end infinite;
}
@keyframes dsh-fleet-terminal-cursor-blink {
  0% { background-color: var(--terminal-cursor); color: var(--terminal-cursor-accent); }
  50% { background-color: var(--terminal-cursor-cell-background); color: var(--terminal-cursor-cell-foreground); }
}
@keyframes dsh-fleet-terminal-bar-blink {
  0% { opacity: 1; }
  50% { opacity: 0.15; }
}
`

/**
 * Idempotently inject essential xterm.js v6 base + DSH cursor styles into document head.
 */
export function ensureXtermStyles() {
  const doc = globalThis.document
  if (!doc || !doc.head) return
  if (doc.getElementById(XTERM_STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = XTERM_STYLE_ID
  style.textContent = XTERM_BASE_CSS
  doc.head.appendChild(style)
}

function colorIndex(value) {
  return /^\d+$/u.test(value) && Number(value) < 256 ? Number(value) : undefined
}

function colorChannels(color) {
  if (typeof color !== 'string' || !color) return [0, 0, 0, 1]
  if (color.startsWith('#')) {
    if (color.length === 4) {
      return [
        Number.parseInt(color[1] + color[1], 16),
        Number.parseInt(color[2] + color[2], 16),
        Number.parseInt(color[3] + color[3], 16),
        1,
      ]
    }
    return [
      Number.parseInt(color.slice(1, 3), 16) || 0,
      Number.parseInt(color.slice(3, 5), 16) || 0,
      Number.parseInt(color.slice(5, 7), 16) || 0,
      1,
    ]
  }
  const nums = color.match(/[\d.]+/gu)
  if (!nums || nums.length < 3) return [0, 0, 0, 1]
  return nums.map(Number)
}

function relativeLuminance(color) {
  const [r, g, b] = colorChannels(color).slice(0, 3).map((channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function opaqueColor(color, fallbackBg) {
  const channels = colorChannels(color)
  const alpha = channels[3] ?? 1
  if (alpha >= 0.999) return color
  const surface = colorChannels(fallbackBg())
  const rgb = channels.slice(0, 3).map((ch, idx) => Math.round(ch * alpha + (surface[idx] ?? 0) * (1 - alpha)))
  return `rgb(${rgb.join(', ')})`
}

function resolveDshTerminalColors(node) {
  const win = globalThis.window
  const docEl = globalThis.document?.documentElement
  const isDarkHint = Boolean(
    docEl?.classList?.contains('dark')
    || docEl?.getAttribute('data-theme') === 'dark'
    || node?.closest?.('[data-theme="dark"], .dark')
    || (win?.matchMedia?.('(prefers-color-scheme: dark)')?.matches
      && docEl?.getAttribute('data-theme') !== 'light'
      && !docEl?.classList?.contains('light')),
  )
  const fallbackBg = isDarkHint ? '#16171a' : '#ffffff'
  const fallbackFg = isDarkHint ? '#e6edf3' : '#1d1d1f'

  if (!node || typeof globalThis.getComputedStyle !== 'function') {
    return { background: fallbackBg, foreground: fallbackFg, fontFamily: TERMINAL_FONT_STACK }
  }

  const nodeStyle = globalThis.getComputedStyle(node)
  const rootStyle = docEl ? globalThis.getComputedStyle(docEl) : null

  const tokenBg = (nodeStyle.getPropertyValue('--dsw-alias-bg-base') || rootStyle?.getPropertyValue('--dsw-alias-bg-base') || '').trim()
  const tokenFg = (nodeStyle.getPropertyValue('--dsw-alias-label-primary') || rootStyle?.getPropertyValue('--dsw-alias-label-primary') || '').trim()
  const computedBg = nodeStyle.backgroundColor
  const computedFg = nodeStyle.color

  const hasOpaqueComputedBg = computedBg && computedBg !== 'transparent' && !computedBg.startsWith('rgba(0, 0, 0, 0)')
  const background = hasOpaqueComputedBg ? computedBg : (tokenBg || fallbackBg)
  const foreground = (computedFg && computedFg !== 'transparent') ? computedFg : (tokenFg || fallbackFg)

  const customFont = (
    nodeStyle.getPropertyValue('--dsw-font-terminal')
    || rootStyle?.getPropertyValue('--dsw-font-terminal')
    || nodeStyle.getPropertyValue('--fleet-mono')
    || ''
  ).trim()
  const fontFamily = customFont ? `${customFont}, ${TERMINAL_FONT_STACK}` : TERMINAL_FONT_STACK

  return { background, foreground, fontFamily }
}

/**
 * Keep program OSC 4/10/11/12 color overrides separate from DSH defaults used by OSC 104/110-112 resets,
 * and auto-observe `document.documentElement` theme mutations (Light <-> Quartz Dark).
 * Ported 1:1 from `@deepseek-ai/dsh-client-ui-sidebar-terminal/src/client/terminal-theme.ts`.
 */
export class FleetTerminalTheme {
  constructor(terminal, hostNode = null, opts = {}) {
    this.terminal = terminal
    this.hostNode = hostNode
    this.defaults = {}
    this.indexed = new Map()
    this.special = new Map()
    this.subscriptions = []
    this._mutationObserver = null
    this._mediaQuery = null
    this._mediaListener = null
    this._onThemeChange = typeof opts?.onThemeChange === 'function' ? opts.onThemeChange : null

    if (terminal?.parser?.registerOscHandler) {
      const observe = (code, change) => terminal.parser.registerOscHandler(code, (data) => {
        change(data)
        return false
      })
      this.subscriptions = [
        observe(4, (data) => {
          const parts = data.split(';')
          for (let i = 0; i + 1 < parts.length; i += 2) {
            const index = colorIndex(parts[i])
            const color = parseOscColor(parts[i + 1])
            if (index !== undefined && color !== undefined) this.indexed.set(index, color)
          }
        }),
        observe(104, (data) => {
          if (data === '') {
            this.indexed.clear()
          } else {
            for (const part of data.split(';')) {
              const index = colorIndex(part)
              if (index !== undefined) this.indexed.delete(index)
            }
          }
          this.apply()
        }),
        ...SPECIAL_KEYS.flatMap((key, offset) => [
          observe(10 + offset, (data) => {
            for (const [i, part] of data.split(';').entries()) {
              const target = SPECIAL_KEYS[offset + i]
              const color = parseOscColor(part)
              if (target !== undefined && color !== undefined) this.special.set(target, color)
            }
            this._onThemeChange?.()
          }),
          observe(110 + offset, () => {
            this.special.delete(key)
            this.apply()
          }),
        ]),
      ]
    }

    if (hostNode) {
      this.syncFromHost(hostNode)
      this.observeThemeChanges(hostNode)
    }
  }

  update(background, foreground) {
    if (!background || !foreground) return
    if (this.defaults.background === background && this.defaults.foreground === foreground) return
    this.defaults = {
      background,
      foreground,
      cursor: foreground,
      cursorAccent: background,
      selectionBackground: foreground,
      selectionForeground: background,
      selectionInactiveBackground: foreground,
    }
    this.apply()
  }

  syncFromHost(node = this.hostNode) {
    if (!node) return
    const { background, foreground, fontFamily } = resolveDshTerminalColors(node)
    this.update(background, foreground)
    if (this.terminal?.options && fontFamily && this.terminal.options.fontFamily !== fontFamily) {
      this.terminal.options.fontFamily = fontFamily
    }
  }

  observeThemeChanges(node = this.hostNode) {
    const docEl = globalThis.document?.documentElement
    const MutationObserverCtor = globalThis.MutationObserver
    if (docEl && typeof MutationObserverCtor === 'function') {
      this._mutationObserver = new MutationObserverCtor(() => {
        this.syncFromHost(node)
      })
      this._mutationObserver.observe(docEl, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'style'],
      })
    }
    const win = globalThis.window
    if (win?.matchMedia) {
      this._mediaQuery = win.matchMedia('(prefers-color-scheme: dark)')
      this._mediaListener = () => this.syncFromHost(node)
      if (typeof this._mediaQuery.addEventListener === 'function') {
        this._mediaQuery.addEventListener('change', this._mediaListener)
      }
    }
  }

  get cursor() {
    return this.special.get('cursor') ?? this.defaults.cursor ?? '#1d1d1f'
  }

  get background() {
    return this.special.get('background') ?? this.defaults.background ?? '#ffffff'
  }

  get foreground() {
    return this.special.get('foreground') ?? this.defaults.foreground ?? '#1d1d1f'
  }

  apply() {
    if (!this.terminal?.options) return
    const theme = { ...this.defaults, ...Object.fromEntries(this.special) }
    for (const [index, color] of this.indexed) {
      if (index < ANSI_KEYS.length) {
        theme[ANSI_KEYS[index]] = color
      } else {
        theme.extendedAnsi ??= []
        theme.extendedAnsi[index - ANSI_KEYS.length] = color
      }
    }
    this.terminal.options.theme = theme
    this._onThemeChange?.()
  }

  dispose() {
    for (const sub of this.subscriptions) {
      try { sub.dispose() } catch { /* ignore */ }
    }
    this.subscriptions = []
    this._mutationObserver?.disconnect()
    this._mutationObserver = null
    if (this._mediaQuery && this._mediaListener && typeof this._mediaQuery.removeEventListener === 'function') {
      this._mediaQuery.removeEventListener('change', this._mediaListener)
    }
    this._mediaQuery = null
    this._mediaListener = null
    this._onThemeChange = null
  }
}

/**
 * Zero-lag WCAG cursor CSS-variable synchronizer.
 *
 * Eliminates the V6 main-thread layout thrash: NEVER mutates `cursor.classList` or invokes
 * synchronous `getComputedStyle` inside `xterm.onRender`. Instead computes contrast-checked
 * CSS variables on mount, theme change, and at most once per `300ms` via coalesced rAF,
 * and skips completely when `shouldSkip()` is true (e.g., Herdr mode with cursor hidden).
 */
function observeFleetCursor(terminal, node, palette, { shouldSkip = () => false, minIntervalMs = CURSOR_SYNC_THROTTLE_MS } = {}) {
  if (!node) return { schedule() {}, dispose() {} }

  const raf = typeof globalThis.requestAnimationFrame === 'function'
    ? globalThis.requestAnimationFrame.bind(globalThis)
    : (cb) => setTimeout(cb, 16)
  const cancelRaf = typeof globalThis.cancelAnimationFrame === 'function'
    ? globalThis.cancelAnimationFrame.bind(globalThis)
    : clearTimeout

  let disposed = false
  let rafId = null
  let throttleTimer = null
  let lastRunAt = 0
  let lastSignature = ''

  const applyCursorVars = () => {
    if (disposed || shouldSkip()) return
    lastRunAt = Date.now()

    const fallbackBg = palette?.background || '#ffffff'
    const fallbackFg = palette?.foreground || '#1d1d1f'
    let background = fallbackBg
    let foreground = fallbackFg

    if (!palette?.background && typeof globalThis.getComputedStyle === 'function') {
      const style = globalThis.getComputedStyle(node)
      if (style.backgroundColor && style.backgroundColor !== 'transparent') {
        background = opaqueColor(style.backgroundColor, () => fallbackBg)
      }
      if (style.color && style.color !== 'transparent') {
        foreground = style.color
      }
    }

    const preferred = opaqueColor(palette?.cursor || foreground, () => background)
    const bgLum = relativeLuminance(background)
    const prefLum = relativeLuminance(preferred)
    const contrast = (Math.max(bgLum, prefLum) + 0.05) / (Math.min(bgLum, prefLum) + 0.05)
    const fill = contrast >= 3 ? preferred : (bgLum > 0.179 ? '#000000' : '#ffffff')
    const accent = relativeLuminance(fill) > 0.179 ? '#000000' : '#ffffff'

    const sig = `${fill}|${accent}|${background}|${foreground}`
    if (sig === lastSignature) return
    lastSignature = sig

    node.style.setProperty('--terminal-cursor', fill)
    node.style.setProperty('--terminal-cursor-accent', accent)
    node.style.setProperty('--terminal-cursor-cell-background', background)
    node.style.setProperty('--terminal-cursor-cell-foreground', foreground)
  }

  const schedule = (force = false) => {
    if (disposed || shouldSkip()) return
    if (rafId !== null) return

    if (!force) {
      const elapsed = Date.now() - lastRunAt
      if (elapsed < minIntervalMs) {
        if (throttleTimer === null) {
          throttleTimer = setTimeout(() => {
            throttleTimer = null
            schedule(true)
          }, Math.max(16, minIntervalMs - elapsed))
        }
        return
      }
    }

    if (throttleTimer !== null) {
      clearTimeout(throttleTimer)
      throttleTimer = null
    }

    rafId = raf(() => {
      rafId = null
      applyCursorVars()
    })
  }

  // Initial sync on mount
  schedule(true)

  const renderSub = typeof terminal?.onRender === 'function'
    ? terminal.onRender(() => schedule(false))
    : null

  return {
    schedule,
    dispose() {
      disposed = true
      if (rafId !== null) {
        cancelRaf(rafId)
        rafId = null
      }
      if (throttleTimer !== null) {
        clearTimeout(throttleTimer)
        throttleTimer = null
      }
      try { renderSub?.dispose?.() } catch { /* ignore */ }
    },
  }
}

function decodePtyChunk(payload) {
  if (typeof payload === 'string') return payload
  if (!payload || typeof payload !== 'object') return ''
  const raw = payload.data ?? payload.screen ?? payload.chunk ?? payload.text ?? ''
  if (typeof raw !== 'string') return ''
  if (payload.encoding === 'base64') {
    try {
      const bin = globalThis.atob(raw)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
      return new TextDecoder('utf-8').decode(bytes)
    } catch {
      return raw
    }
  }
  return raw
}

async function postJson(url, body, opts = {}) {
  const fetchFn = new HttpAdapter()._fetch
  if (typeof fetchFn !== 'function') return { ok: false, error: 'no-fetch', message: 'fetch 不可用' }
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(opts.keepalive ? { keepalive: true } : {}),
    })
    const json = await res.json().catch(() => ({ ok: res.ok }))
    return { status: res.status, ...json }
  } catch (err) {
    return { ok: false, error: 'network', message: err instanceof Error ? err.message : '网络请求失败' }
  }
}

function clampGrid(cols, rows) {
  return {
    cols: Math.max(20, Math.min(400, Math.floor(Number.isFinite(cols) ? cols : 80))),
    rows: Math.max(5, Math.min(200, Math.floor(Number.isFinite(rows) ? rows : 24))),
  }
}

function resolveExplicitScreenCursor(screenData) {
  const c = screenData?.cursor
  if (!c || typeof c !== 'object') return null
  if (Number.isInteger(c.row) && c.row >= 1 && Number.isInteger(c.col) && c.col >= 1) {
    return { row: c.row, col: c.col }
  }
  if (Number.isInteger(c.y) && c.y >= 0 && Number.isInteger(c.x) && c.x >= 0) {
    return { row: c.y + 1, col: c.x + 1 }
  }
  return null
}

export function XtermTerminal({
  mode = 'herdr',
  pane = null,
  screenData = null,
  transport = null,
  baseUrl = '',
  ptyConfig = null,
  writable = false,
  readOnlyReason = null,
  onStatusChange = null,
  onPtyMeta = null,
  onScrollDelta = null,
  onOpenFile = null,
  fontSize = 12.5,
  visible = true,
  cursorStyle = null,
}) {
  const hostRef = useRef(null)
  const rootRef = useRef(null)
  const terminalRef = useRef(null)
  const fitRef = useRef(null)
  const themeRef = useRef(null)
  const cursorObserverRef = useRef(null)
  const inputQueueRef = useRef(null)
  const sessionIdRef = useRef(null)
  const lastFrameKeyRef = useRef('')
  const prevLinesRef = useRef([])
  const prevGridKeyRef = useRef('')
  const herdrCursorHiddenRef = useRef(true)
  const resizeTimerRef = useRef(null)
  const wheelAccumRef = useRef(0)
  const wheelTimerRef = useRef(null)
  const pointerDownRef = useRef({ x: 0, y: 0 })
  const hoverTimerRef = useRef(null)
  const hidePillTimerRef = useRef(null)

  const [ptyStatus, setPtyStatus] = useState({ phase: 'idle', message: '', exitCode: null })
  const [reconnectSeq, setReconnectSeq] = useState(0)
  const [hoverPill, setHoverPill] = useState(null) // { text, target, line, endLine, col, url, x, y, mouseCaptured }

  const paneId = pane?.id ?? ptyConfig?.paneId ?? ''
  const isFixture = transport?.kind === 'fixture'
  const normalizedBaseUrl = String(baseUrl || '').replace(/\/+$/, '')
  const resolvedCursorStyle = normalizeCursorStyle(cursorStyle ?? readStoredCursorStyle(), 'bar')

  const latestRef = useRef({
    mode,
    paneId,
    writable,
    visible,
    isFixture,
    transport,
    baseUrl: normalizedBaseUrl,
    onStatusChange,
    onPtyMeta,
    onScrollDelta,
    onOpenFile,
    screenData,
  })
  latestRef.current = {
    mode,
    paneId,
    writable,
    visible,
    isFixture,
    transport,
    baseUrl: normalizedBaseUrl,
    onStatusChange,
    onPtyMeta,
    onScrollDelta,
    onOpenFile,
    screenData,
  }

  const ptyKey = mode === 'pty'
    ? JSON.stringify({
      mode: ptyConfig?.mode || 'shell',
      paneId: ptyConfig?.paneId ?? pane?.id ?? '',
      cwd: ptyConfig?.cwd ?? pane?.cwd ?? '',
      machine: ptyConfig?.machine ?? '',
      session: ptyConfig?.session ?? '',
    })
    : ''

  // Ensure xterm v6 + DSH cursor styles are injected once
  useLayoutEffect(() => {
    ensureXtermStyles()
  }, [])

  // Mount & manage the xterm.js v6 instance
  useLayoutEffect(() => {
    const node = hostRef.current
    if (!node) return undefined

    const { Terminal, FitAddon } = loadXtermModules()

    const isMouseCaptured = (term) => {
      const mt = term?.modes?.mouseTrackingMode
      return Boolean(mt && mt !== 'none')
    }

    const scheduleShowPill = (ev, info) => {
      clearTimeout(hidePillTimerRef.current)
      clearTimeout(hoverTimerRef.current)
      const rootEl = rootRef.current
      if (!rootEl || !ev) return
      const rect = rootEl.getBoundingClientRect()
      const relX = Math.max(8, Math.min(rect.width - 240, ev.clientX - rect.left + 8))
      const rawY = ev.clientY - rect.top - 34
      const relY = rawY < 8 ? Math.min(rect.height - 34, ev.clientY - rect.top + 18) : rawY
      hoverTimerRef.current = setTimeout(() => {
        setHoverPill({ ...info, x: Math.round(relX), y: Math.round(relY) })
      }, 140)
    }

    const scheduleHidePill = () => {
      clearTimeout(hoverTimerRef.current)
      clearTimeout(hidePillTimerRef.current)
      hidePillTimerRef.current = setTimeout(() => {
        setHoverPill(null)
      }, 180)
    }

    const openLinkItem = (info) => {
      setHoverPill(null)
      if (info.url) {
        if (/^https?:\/\//i.test(info.url)) {
          try { globalThis.window?.open?.(info.url, '_blank', 'noopener,noreferrer') } catch { /* ignore */ }
        }
        return
      }
      latestRef.current.onOpenFile?.({
        target: info.target,
        line: info.line ?? null,
        endLine: info.endLine ?? null,
        col: info.col ?? null,
        source: info.source || 'tui-link',
      })
    }

    const shouldActivateFromClick = (ev, term, isHttpUrl = false) => {
      if (!ev) return false
      if (term?.hasSelection?.()) return false
      const dx = (ev.clientX ?? 0) - pointerDownRef.current.x
      const dy = (ev.clientY ?? 0) - pointerDownRef.current.y
      if (dx * dx + dy * dy >= 16) return false
      const hasMod = Boolean(ev.metaKey || ev.ctrlKey)
      if (isHttpUrl) return hasMod || !isMouseCaptured(term)
      if (hasMod) return true
      return !isMouseCaptured(term)
    }

    const xterm = new Terminal({
      minimumContrastRatio: 4.5,
      cursorStyle: mode === 'pty' ? resolvedCursorStyle : 'block',
      cursorBlink: mode === 'pty' && writable && visible,
      smoothScrollDuration: 60,
      fastScrollModifier: 'alt',
      disableStdin: !writable || !visible,
      fontSize,
      fontFamily: TERMINAL_FONT_STACK,
      scrollback: mode === 'pty' ? 5000 : 1000,
      convertEol: false,
      linkHandler: {
        allowNonHttpProtocols: true,
        activate(ev, uri) {
          const cleanUri = String(uri || '').trim()
          if (/^file:\/\//i.test(cleanUri)) {
            if (!shouldActivateFromClick(ev, xterm, false)) return
            const parsed = parseFileRefString(cleanUri)
            openLinkItem({
              target: parsed?.path || cleanUri,
              line: parsed?.line ?? null,
              endLine: parsed?.endLine ?? null,
              col: parsed?.col ?? null,
              source: 'tui-osc8',
            })
          } else if (/^https?:\/\//i.test(cleanUri)) {
            if (!shouldActivateFromClick(ev, xterm, true)) return
            openLinkItem({ url: cleanUri })
          }
        },
        hover(ev, uri) {
          const cleanUri = String(uri || '').trim()
          if (/^file:\/\//i.test(cleanUri)) {
            const parsed = parseFileRefString(cleanUri)
            scheduleShowPill(ev, {
              text: parsed?.path || cleanUri,
              target: parsed?.path || cleanUri,
              line: parsed?.line ?? null,
              endLine: parsed?.endLine ?? null,
              col: parsed?.col ?? null,
              source: 'tui-osc8',
              url: null,
              mouseCaptured: isMouseCaptured(xterm),
            })
          } else if (/^https?:\/\//i.test(cleanUri)) {
            scheduleShowPill(ev, {
              text: cleanUri,
              target: null,
              url: cleanUri,
              mouseCaptured: isMouseCaptured(xterm),
            })
          }
        },
        leave() {
          scheduleHidePill()
        },
      },
    })
    const fitAddon = new FitAddon()
    xterm.loadAddon(fitAddon)
    xterm.open(node)

    const linkProviderSub = typeof xterm.registerLinkProvider === 'function'
      ? xterm.registerLinkProvider({
        provideLinks(bufferLineNumber, callback) {
          try {
            const found = extractTerminalBufferLinks(xterm.buffer?.active, bufferLineNumber)
            if (!found || found.length === 0) {
              callback(undefined)
              return
            }
            const links = found.map((item) => ({
              range: item.range,
              text: item.text,
              decorations: { pointerCursor: true, underline: true },
              activate(ev) {
                if (item.url) {
                  if (!shouldActivateFromClick(ev, xterm, true)) return
                  openLinkItem({ url: item.url })
                  return
                }
                if (!shouldActivateFromClick(ev, xterm, false)) return
                openLinkItem({
                  target: item.ref?.path || item.text,
                  line: item.ref?.line ?? null,
                  endLine: item.ref?.endLine ?? null,
                  col: item.ref?.col ?? null,
                  source: 'tui-link',
                })
              },
              hover(ev) {
                scheduleShowPill(ev, {
                  text: item.text,
                  target: item.ref?.path || (item.url ? null : item.text),
                  line: item.ref?.line ?? null,
                  endLine: item.ref?.endLine ?? null,
                  col: item.ref?.col ?? null,
                  source: 'tui-link',
                  url: item.url || null,
                  mouseCaptured: isMouseCaptured(xterm),
                })
              },
              leave() {
                scheduleHidePill()
              },
            }))
            callback(links)
          } catch {
            callback(undefined)
          }
        },
      })
      : null

    let cursorObserver = null
    const palette = new FleetTerminalTheme(xterm, node, {
      onThemeChange: () => {
        cursorObserver?.schedule(true)
      },
    })
    cursorObserver = observeFleetCursor(xterm, node, palette, {
      shouldSkip: () => latestRef.current.mode === 'herdr' && herdrCursorHiddenRef.current,
      minIntervalMs: CURSOR_SYNC_THROTTLE_MS,
    })

    xterm.textarea?.setAttribute(
      'aria-label',
      mode === 'pty'
        ? `交互终端 ${ptyConfig?.machine || pane?.sessionTitle || pane?.title || 'Shell'}`
        : `Pane 终端 ${pane?.sessionTitle || pane?.title || paneId || '未命名'}`,
    )

    // Allow Cmd+C / Ctrl+C to copy active selection instead of interrupting
    xterm.attachCustomKeyEventHandler((ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key && ev.key.toLowerCase() === 'c' && xterm.hasSelection()) {
        if (ev.type === 'keydown') {
          try {
            void globalThis.navigator?.clipboard?.writeText(xterm.getSelection())
          } catch { /* ignore clipboard errors */ }
        }
        return false
      }
      return true
    })

    terminalRef.current = xterm
    fitRef.current = fitAddon
    themeRef.current = palette
    cursorObserverRef.current = cursorObserver
    lastFrameKeyRef.current = ''
    prevLinesRef.current = []
    prevGridKeyRef.current = ''
    herdrCursorHiddenRef.current = true

    // Serialized FIFO typing queue: coalesces rapid plain typing (12ms) and flushes
    // control/escape keys immediately in strict FIFO promise order.
    const inputQueue = createSerialInputQueue(async (chunk) => {
      const cur = latestRef.current
      if (!cur.writable) return

      if (cur.mode === 'pty') {
        const sid = sessionIdRef.current
        if (!sid) return
        if (typeof cur.transport?.ptyInput === 'function') {
          await cur.transport.ptyInput(sid, chunk)
        } else {
          await postJson(`${cur.baseUrl}/plugin/fleet/pty/input`, { id: sid, sessionId: sid, data: chunk })
        }
        return
      }

      // Herdr mode: translate xterm sequences into strict `+`-separated key chords or text
      if (!cur.paneId || cur.isFixture) return
      const payload = mapXtermDataToHerdrPayload(chunk)
      if (!payload) return
      if (payload.type === 'keys') {
        if (typeof cur.transport?.terminalKeys === 'function') {
          await cur.transport.terminalKeys(cur.paneId, payload.keys)
        } else if (typeof cur.transport?.terminalInput === 'function') {
          await cur.transport.terminalInput(cur.paneId, { keys: payload.keys })
        } else {
          await postJson(`${cur.baseUrl}/plugin/fleet/terminal/input`, { pane: cur.paneId, keys: payload.keys })
        }
      } else if (payload.type === 'text') {
        if (typeof cur.transport?.terminalInput === 'function') {
          await cur.transport.terminalInput(cur.paneId, { text: payload.text })
        } else {
          await postJson(`${cur.baseUrl}/plugin/fleet/terminal/input`, { pane: cur.paneId, text: payload.text })
        }
      }
    }, { batchMs: INPUT_BATCH_MS })

    inputQueueRef.current = inputQueue

    const dataSub = xterm.onData((data) => {
      const cur = latestRef.current
      if (!cur.writable || FOCUS_REPORTS.has(data)) return
      inputQueue.push(data)
    })

    const applyFit = () => {
      if (!node || node.clientWidth === 0 || node.clientHeight === 0) return
      let dims
      try {
        dims = fitAddon.proposeDimensions()
      } catch {
        return
      }
      if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return
      const clamped = clampGrid(dims.cols, dims.rows)
      const sizeChanged = xterm.cols !== clamped.cols || xterm.rows !== clamped.rows
      if (sizeChanged) {
        try { xterm.resize(clamped.cols, clamped.rows) } catch { /* ignore */ }
        // Force a clean differential repaint on next herdr frame after grid resize
        if (latestRef.current.mode === 'herdr') {
          prevGridKeyRef.current = ''
          lastFrameKeyRef.current = ''
        }
      }
      latestRef.current.onPtyMeta?.({
        sessionId: sessionIdRef.current,
        cols: clamped.cols,
        rows: clamped.rows,
      })

      if (latestRef.current.mode === 'pty' && sessionIdRef.current) {
        clearTimeout(resizeTimerRef.current)
        resizeTimerRef.current = setTimeout(() => {
          const sid = sessionIdRef.current
          if (!sid) return
          const cur = latestRef.current
          if (typeof cur.transport?.ptyResize === 'function') {
            void cur.transport.ptyResize(sid, clamped)
          } else {
            void postJson(`${cur.baseUrl}/plugin/fleet/pty/resize`, {
              id: sid,
              sessionId: sid,
              cols: clamped.cols,
              rows: clamped.rows,
            })
          }
        }, RESIZE_DEBOUNCE_MS)
      }
    }

    applyFit()
    const ResizeObserverCtor = globalThis.ResizeObserver
    const ro = typeof ResizeObserverCtor === 'function' ? new ResizeObserverCtor(() => applyFit()) : null
    ro?.observe(node)

    return () => {
      clearTimeout(resizeTimerRef.current)
      clearTimeout(wheelTimerRef.current)
      clearTimeout(hoverTimerRef.current)
      clearTimeout(hidePillTimerRef.current)
      ro?.disconnect()
      try { linkProviderSub?.dispose?.() } catch { /* ignore */ }
      dataSub.dispose()
      inputQueue.dispose()
      cursorObserver.dispose()
      palette.dispose()
      xterm.dispose()
      terminalRef.current = null
      fitRef.current = null
      themeRef.current = null
      cursorObserverRef.current = null
      inputQueueRef.current = null
      lastFrameKeyRef.current = ''
      prevLinesRef.current = []
      prevGridKeyRef.current = ''
      herdrCursorHiddenRef.current = true
    }
  }, [mode, paneId])

  // Keep disableStdin, cursorStyle, cursorBlink, and fontSize synchronized
  useEffect(() => {
    const xterm = terminalRef.current
    if (!xterm) return
    xterm.options.disableStdin = !writable || !visible
    xterm.options.cursorBlink = mode === 'pty' && writable && visible
    xterm.options.cursorStyle = mode === 'pty' ? resolvedCursorStyle : 'block'
    if (!visible) {
      try { xterm.blur?.() } catch { /* ignore */ }
    }
    if (xterm.options.fontSize !== fontSize) {
      xterm.options.fontSize = fontSize
      try { fitRef.current?.fit() } catch { /* ignore */ }
    }
    if (mode === 'pty' && visible) {
      cursorObserverRef.current?.schedule(true)
    }
  }, [writable, visible, mode, fontSize, resolvedCursorStyle])

  // Focus when becoming visible & writable
  useEffect(() => {
    if (visible && writable && mode === 'pty') {
      terminalRef.current?.focus()
    }
  }, [visible, writable, mode])

  // Mode A (`herdr`): zero-flicker DEC 2026 differential ANSI patching (NO `\x1b[2J`!)
  useEffect(() => {
    if (mode !== 'herdr') return
    const xterm = terminalRef.current
    if (!xterm) return
    const raw = screenData?.ansi ?? screenData?.text
    if (typeof raw !== 'string') return

    const rev = screenData?.revision ?? ''
    const gridKey = `${xterm.cols}x${xterm.rows}`
    const explicitCursor = resolveExplicitScreenCursor(screenData)
    const cursorKey = explicitCursor ? `${explicitCursor.row},${explicitCursor.col}` : ''
    const frameKey = `${paneId}:${gridKey}:${rev}:${cursorKey}:${raw.length}:${raw.slice(0, 48)}:${raw.slice(-48)}`
    if (frameKey === lastFrameKeyRef.current) return
    lastFrameKeyRef.current = frameKey

    const nextLines = splitAnsiLines(raw)
    const cursorState = detectTuiCursorState(nextLines)

    let hideCursor = cursorState.shouldHideXtermCursor
    let cursorPos = cursorState.cursorPos
    if (!cursorState.hasInverseCursor && explicitCursor) {
      hideCursor = false
      cursorPos = explicitCursor
    }

    herdrCursorHiddenRef.current = hideCursor

    const gridChanged = prevGridKeyRef.current !== gridKey
    const patch = buildDifferentialAnsiPatch(prevLinesRef.current, nextLines, {
      forceFull: gridChanged || prevLinesRef.current.length === 0,
      hideCursor,
      cursorPos,
    })

    prevLinesRef.current = nextLines
    prevGridKeyRef.current = gridKey

    if (patch.payload) {
      xterm.write(patch.payload)
    }
    if (!hideCursor) {
      cursorObserverRef.current?.schedule(false)
    }
  }, [mode, paneId, screenData?.ansi, screenData?.text, screenData?.revision, screenData?.cursor])

  // Mode B (`pty`): lifecycle for /plugin/fleet/pty/{open,stream,input,resize,close}
  useEffect(() => {
    if (mode !== 'pty') {
      setPtyStatus({ phase: 'idle', message: '', exitCode: null })
      return undefined
    }

    const updateStatus = (next) => {
      setPtyStatus(next)
      latestRef.current.onStatusChange?.(next)
    }

    if (!writable) {
      const msg = readOnlyReason || '只读模式下已禁用真交互 PTY / SSH 会话，请先允许写入或解除主机只读锁。'
      updateStatus({ phase: 'readonly', message: msg, exitCode: null })
      return undefined
    }

    if (isFixture) {
      const msg = 'Fixture 演示模式：真交互 PTY / SSH 会话仅在实时后端连接时可用。'
      updateStatus({ phase: 'fixture', message: msg, exitCode: null })
      const xterm = terminalRef.current
      if (xterm) {
        xterm.reset()
        xterm.write(`\x1b[36m[dsh-fleet PTY]\x1b[0m ${msg}\r\n`)
      }
      return undefined
    }

    let disposed = false
    let es = null
    let openedSessionId = null
    const cfg = ptyKey ? JSON.parse(ptyKey) : {}

    const closeRemoteSession = (sid) => {
      if (!sid) return
      const cur = latestRef.current
      if (typeof cur.transport?.ptyClose === 'function') {
        void cur.transport.ptyClose(sid)
      } else {
        void postJson(`${cur.baseUrl}/plugin/fleet/pty/close`, { id: sid, sessionId: sid }, { keepalive: true })
      }
    }

    const startSession = async () => {
      const connectingMsg = cfg.mode === 'herdr-attach'
        ? '正在附着 Herdr 原生 PTY…'
        : cfg.mode === 'ssh-herdr' && cfg.machine
          ? `正在附着远程 Herdr (${cfg.machine})…`
          : cfg.machine
            ? `正在连接 ${cfg.machine}…`
            : '正在启动交互终端…'

      updateStatus({ phase: 'connecting', message: connectingMsg, exitCode: null })
      let proposed = { cols: 80, rows: 24 }
      try {
        const dims = fitRef.current?.proposeDimensions()
        if (dims && Number.isFinite(dims.cols) && Number.isFinite(dims.rows)) {
          proposed = clampGrid(dims.cols, dims.rows)
        }
      } catch { /* use defaults */ }

      const isLocalMode = (cfg.mode || 'shell') === 'shell' || cfg.mode === 'herdr-attach'
      const safeLocalCwd = typeof cfg.cwd === 'string' && (!isLocalMode || cfg.cwd.startsWith('/'))
        ? cfg.cwd
        : undefined

      const openPayload = {
        mode: cfg.mode || 'shell',
        ...(cfg.paneId ? { paneId: cfg.paneId } : {}),
        ...(safeLocalCwd ? { cwd: safeLocalCwd } : {}),
        ...(cfg.machine ? { machine: cfg.machine } : {}),
        ...(cfg.session ? { session: cfg.session } : {}),
        cols: proposed.cols,
        rows: proposed.rows,
      }

      const res = typeof latestRef.current.transport?.ptyOpen === 'function'
        ? await latestRef.current.transport.ptyOpen(openPayload)
        : await postJson(`${latestRef.current.baseUrl}/plugin/fleet/pty/open`, openPayload)

      if (disposed) {
        const leakedId = res?.sessionId ?? res?.id
        if (leakedId) closeRemoteSession(leakedId)
        return
      }

      if (!res?.ok || !(res.sessionId || res.id)) {
        const errMsg = res?.message || res?.error || '无法启动 PTY 交互终端'
        updateStatus({ phase: 'error', message: errMsg, exitCode: null })
        return
      }

      const sid = String(res.sessionId || res.id)
      openedSessionId = sid
      sessionIdRef.current = sid
      const initialCols = Number.isInteger(res.cols) ? res.cols : proposed.cols
      const initialRows = Number.isInteger(res.rows) ? res.rows : proposed.rows
      latestRef.current.onPtyMeta?.({
        sessionId: sid,
        cols: initialCols,
        rows: initialRows,
        title: res.title || cfg.machine || cfg.mode,
        mode: res.mode || cfg.mode,
        machine: res.machine || cfg.machine || null,
      })

      const EventSourceCtor = globalThis.EventSource
      if (typeof EventSourceCtor !== 'function') {
        updateStatus({ phase: 'error', message: '当前环境不支持 EventSource 流式连接', exitCode: null })
        return
      }

      const streamUrl = `${latestRef.current.baseUrl}/plugin/fleet/pty/stream?id=${encodeURIComponent(sid)}`
      try {
        es = new EventSourceCtor(streamUrl)
      } catch (err) {
        updateStatus({ phase: 'error', message: err instanceof Error ? err.message : '无法建立 PTY 流', exitCode: null })
        return
      }

      const writeChunk = (rawData, isSnapshot = false) => {
        if (disposed) return
        const xterm = terminalRef.current
        if (!xterm) return
        let parsed = rawData
        if (typeof rawData === 'string') {
          try { parsed = JSON.parse(rawData) } catch { /* plain text fallback */ }
        }
        if (parsed && typeof parsed === 'object') {
          if (parsed.type === 'exit' || parsed.event === 'exit') {
            const exitCode = parsed.exitCode ?? parsed.code ?? null
            updateStatus({
              phase: 'exited',
              message: `进程已退出${exitCode !== null ? ` (code ${exitCode})` : ''}`,
              exitCode,
            })
            try { es?.close() } catch { /* ignore */ }
            return
          }
          const chunk = decodePtyChunk(parsed)
          if (isSnapshot || parsed.type === 'snapshot') {
            xterm.reset()
            if (Number.isInteger(parsed.cols) && Number.isInteger(parsed.rows)) {
              try { xterm.resize(parsed.cols, parsed.rows) } catch { /* ignore */ }
            }
            if (chunk) xterm.write(chunk)
          } else if (chunk) {
            xterm.write(chunk)
          }
          return
        }
        if (typeof parsed === 'string' && parsed.length > 0) {
          if (isSnapshot) xterm.reset()
          xterm.write(parsed)
        }
      }

      es.onopen = () => {
        if (disposed) return
        const connectedMsg = cfg.mode === 'herdr-attach'
          ? 'Herdr PTY 已附着'
          : cfg.machine
            ? `SSH · ${cfg.machine}`
            : '已连接'
        updateStatus({
          phase: 'connected',
          message: connectedMsg,
          exitCode: null,
        })
        terminalRef.current?.focus()
      }
      es.onmessage = (ev) => writeChunk(ev?.data, false)
      es.addEventListener('snapshot', (ev) => writeChunk(ev?.data, true))
      es.addEventListener('output', (ev) => writeChunk(ev?.data, false))
      es.addEventListener('data', (ev) => writeChunk(ev?.data, false))
      es.addEventListener('exit', (ev) => {
        if (disposed) return
        let parsed = {}
        try { parsed = JSON.parse(ev?.data || '{}') } catch { /* ignore */ }
        const exitCode = parsed.exitCode ?? parsed.code ?? null
        updateStatus({
          phase: 'exited',
          message: `进程已退出${exitCode !== null ? ` (code ${exitCode})` : ''}`,
          exitCode,
        })
        try { es?.close() } catch { /* ignore */ }
      })
      es.onerror = () => {
        if (disposed) return
        setPtyStatus((prev) => {
          if (prev.phase === 'exited') return prev
          const next = { phase: 'disconnected', message: '终端连接已断开', exitCode: null }
          latestRef.current.onStatusChange?.(next)
          return next
        })
      }
    }

    void startSession()

    return () => {
      disposed = true
      clearTimeout(resizeTimerRef.current)
      try { es?.close() } catch { /* ignore */ }
      if (openedSessionId) {
        if (sessionIdRef.current === openedSessionId) sessionIdRef.current = null
        closeRemoteSession(openedSessionId)
      }
    }
  }, [mode, ptyKey, writable, readOnlyReason, isFixture, reconnectSeq])

  // Herdr mode mouse wheel -> throttled `terminalScroll`
  const handleWheel = (e) => {
    const cur = latestRef.current
    if (cur.mode !== 'herdr' || !cur.paneId || cur.isFixture) return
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
      if (typeof latestRef.current.onScrollDelta === 'function') {
        latestRef.current.onScrollDelta(deltaLines)
      } else if (typeof latestRef.current.transport?.terminalScroll === 'function') {
        void latestRef.current.transport.terminalScroll(latestRef.current.paneId, { deltaLines })
      } else {
        void postJson(`${latestRef.current.baseUrl}/plugin/fleet/terminal/scroll`, {
          pane: latestRef.current.paneId,
          paneId: latestRef.current.paneId,
          deltaLines,
        })
      }
    }, WHEEL_THROTTLE_MS)
  }

  const showStatusBanner = mode === 'pty' && ptyStatus.phase !== 'idle' && ptyStatus.phase !== 'connected'
  const canReconnect = mode === 'pty' && writable && !isFixture
    && (ptyStatus.phase === 'disconnected' || ptyStatus.phase === 'exited' || ptyStatus.phase === 'error')

  return (
    <div
      ref={rootRef}
      className={`dsh-fleet-xterm-root ${mode === 'pty' ? 'dsh-fleet-xterm-root--pty' : 'dsh-fleet-xterm-root--herdr'}`}
      data-fleet-terminal=""
      data-xterm-mode={mode}
      data-xterm-cursor-style={mode === 'pty' ? resolvedCursorStyle : 'hidden'}
      data-xterm-readonly={!writable ? '' : undefined}
    >
      {showStatusBanner && (
        <div
          className={`dsh-fleet-xterm-status dsh-fleet-xterm-status--${ptyStatus.phase}`}
          role={ptyStatus.phase === 'error' ? 'alert' : 'status'}
        >
          <span className="dsh-fleet-xterm-status-lead">
            {ptyStatus.phase === 'readonly' ? (
              <IconEye size={13} />
            ) : ptyStatus.phase === 'disconnected' ? (
              <IconWifiOff size={13} />
            ) : ptyStatus.phase === 'error' ? (
              <IconAlert size={13} />
            ) : ptyConfig?.machine ? (
              <IconServer size={13} />
            ) : (
              <IconTerminal size={13} />
            )}
            <span>{ptyStatus.message || '准备终端会话…'}</span>
          </span>
          {canReconnect && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => setReconnectSeq((n) => n + 1)}
            >
              <IconRefresh size={12} />
              <span>重新连接</span>
            </button>
          )}
        </div>
      )}

      <div
        ref={hostRef}
        className="dsh-fleet-xterm-screen"
        onWheel={handleWheel}
        onPointerDown={(e) => {
          pointerDownRef.current = { x: e.clientX, y: e.clientY }
        }}
        onClick={() => {
          if (writable) terminalRef.current?.focus()
        }}
      />

      {hoverPill && (
        <div
          className="dsh-fleet-tui-link-pill"
          style={{ left: hoverPill.x, top: hoverPill.y }}
          onMouseEnter={() => clearTimeout(hidePillTimerRef.current)}
          onMouseLeave={() => {
            clearTimeout(hidePillTimerRef.current)
            hidePillTimerRef.current = setTimeout(() => setHoverPill(null), 150)
          }}
        >
          <span className="dsh-fleet-tui-link-pill-path" title={hoverPill.text}>
            {hoverPill.text}
          </span>
          <button
            type="button"
            className="dsh-fleet-tui-link-pill-btn"
            onClick={(e) => {
              e.stopPropagation()
              const info = hoverPill
              setHoverPill(null)
              if (info.url && /^https?:\/\//i.test(info.url)) {
                try { globalThis.window?.open?.(info.url, '_blank', 'noopener,noreferrer') } catch { /* ignore */ }
              } else if (info.target) {
                latestRef.current.onOpenFile?.({
                  target: info.target,
                  line: info.line ?? null,
                  endLine: info.endLine ?? null,
                  col: info.col ?? null,
                  source: info.source || 'tui-link',
                })
              }
            }}
          >
            {hoverPill.url ? '打开链接 ↗' : (hoverPill.mouseCaptured ? '⌘+点击 / 打开 ↗' : '单击预览')}
          </button>
        </div>
      )}
    </div>
  )
}
