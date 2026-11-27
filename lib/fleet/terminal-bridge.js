/**
 * Live Terminal Bridge for Fleet v5:
 *  - low-latency ANSI screen streaming (`subscribeScreen`) supporting `source: 'visible' | 'recent_unwrapped'`
 *    and real Herdr `pane.layout` rect (`{ x, y, width, height }`) dimensions;
 *  - real Herdr `pane.scroll({ pane_id, offset_from_bottom })` with per-pane scroll state tracking;
 *  - guarded Herdr layout actions (`layoutAction`: `zoom-toggle` via `pane.zoom` and directional `resize`
 *    via `pane.resize`) plus legacy cols/rows `resize`;
 *  - remote machine client resolution (`resolveClient(paneId)` for `m:<label>:*` panes) with read-only enforcement;
 *  - never logs `text` or `keys` content.
 */
import { FleetError } from './errors.js'
import { writability } from './writability.js'
import { mapHerdrError } from './actions.js'
import { HerdrError } from '../herdr/protocol.js'

const CTRL_LETTERS = Array.from({ length: 26 }, (_, i) => `ctrl+${String.fromCharCode(97 + i)}`)

/**
 * Expanded safe key whitelist for interactive TUI sessions.
 * All chords use `+`-separated modifiers only.
 */
export const TUI_KEYS = Object.freeze([
  'enter',
  'esc',
  'tab',
  'shift+tab',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'space',
  'backspace',
  'delete',
  ...CTRL_LETTERS,
  'y',
  'n',
  '1',
  '2',
  '3',
  '4',
])

export const SCREEN_SOURCES = Object.freeze(['visible', 'recent_unwrapped'])
export const LAYOUT_DIRECTIONS = Object.freeze(['left', 'right', 'up', 'down'])

const TUI_KEY_SET = new Set(TUI_KEYS)
const SCREEN_SOURCE_SET = new Set(SCREEN_SOURCES)
const LAYOUT_DIRECTION_SET = new Set(LAYOUT_DIRECTIONS)

const MAX_ID_CHARS = 64
const MAX_TITLE_CHARS = 80
const MAX_TEXT_CHARS = 4000
const MAX_KEYS_COUNT = 16
const MIN_COLS = 20
const MAX_COLS = 400
const MIN_ROWS = 5
const MAX_ROWS = 200
const MAX_SCROLL_LINES = 200
const MAX_SCROLL_OFFSET = 1_000_000
const MIN_RESIZE_AMOUNT = 0.01
const MAX_RESIZE_AMOUNT = 0.5
const DEFAULT_RESIZE_AMOUNT = 0.05
export const DEFAULT_COALESCE_MS = 16
const POST_INPUT_FAST_MS = 20
const POST_INPUT_FOLLOW_MS = 75
const DEFAULT_POLL_MS = 300
const DEFAULT_LAYOUT_REFRESH_MS = 2000
const SCREEN_TIMEOUT_MS = 3000

/** Control characters other than tab, LF, CR cannot be smuggled through `text`. */
const UNSAFE_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/
/** Pane titles must be single-line strings with zero control characters. */
const UNSAFE_TITLE = /[\u0000-\u001F\u007F-\u009F]/

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isAgentPane = (pane) => typeof pane?.agent === 'string' && pane.agent !== ''
const nonNegInt = (value) => (Number.isInteger(value) && value >= 0 ? value : null)
const posInt = (value) => (Number.isInteger(value) && value >= 1 ? value : null)

function assertPaneId(paneId) {
  if (typeof paneId !== 'string' || paneId === '' || paneId.length > MAX_ID_CHARS) {
    throw new FleetError('invalid-request', 'pane is required.')
  }
}

function normalizeRect(raw) {
  if (!isObject(raw)) return null
  const x = nonNegInt(raw.x)
  const y = nonNegInt(raw.y)
  const width = posInt(raw.width)
  const height = posInt(raw.height)
  if (x === null || y === null || width === null || height === null) return null
  return { x, y, width, height }
}

/** Extract `{ rect, cols, rows, zoomed }` for `rawPaneId` from a Herdr `pane.layout` / `pane.zoom` / `pane.resize` response. */
function extractPaneLayout(result, rawPaneId) {
  if (!isObject(result)) return null
  const layout = isObject(result.layout)
    ? result.layout
    : isObject(result.zoom?.layout)
      ? result.zoom.layout
      : isObject(result.resize?.layout)
        ? result.resize.layout
        : result

  const zoomed = typeof layout?.zoomed === 'boolean'
    ? layout.zoomed
    : typeof result?.zoom?.zoomed === 'boolean'
      ? result.zoom.zoomed
      : null

  if (Array.isArray(layout?.panes)) {
    const match = layout.panes.find((entry) => entry?.pane_id === rawPaneId)
      ?? (layout.panes.length === 1 ? layout.panes[0] : null)
    const rect = normalizeRect(match?.rect)
    if (rect !== null) {
      return { rect, cols: rect.width, rows: rect.height, zoomed }
    }
  }

  const directRect = normalizeRect(layout?.rect ?? result.rect)
  if (directRect !== null) {
    return { rect: directRect, cols: directRect.width, rows: directRect.height, zoomed }
  }
  return null
}

/** Extract Herdr `PaneScrollInfo` (`offset_from_bottom`, `max_offset_from_bottom`, `viewport_rows`) from a response. */
function extractScrollInfo(result) {
  if (!isObject(result)) return null
  const candidates = [result.pane?.scroll, result.scroll, result]
  for (const candidate of candidates) {
    if (!isObject(candidate)) continue
    const offsetFromBottom = nonNegInt(candidate.offset_from_bottom ?? candidate.offsetFromBottom)
    const maxOffsetFromBottom = nonNegInt(candidate.max_offset_from_bottom ?? candidate.maxOffsetFromBottom)
    const viewportRows = nonNegInt(candidate.viewport_rows ?? candidate.viewportRows)
    if (offsetFromBottom !== null || maxOffsetFromBottom !== null || viewportRows !== null) {
      return { offsetFromBottom, maxOffsetFromBottom, viewportRows }
    }
  }
  return null
}

export class TerminalBridge {
  #client
  #state
  #store
  #resolveClient
  #log
  #now
  #coalesceMs
  #pollIntervalMs
  #layoutRefreshMs
  #subscriptions = new Set()
  // paneId -> Set<() => void> (immediate screen refresh triggers)
  #paneRefreshers = new Map()
  // paneId -> { fast: NodeJS.Timeout | null, follow: NodeJS.Timeout | null }
  #inputRefreshTimers = new Map()
  // paneId -> { offsetFromBottom: number, maxOffsetFromBottom: number | null, viewportRows: number | null }
  #scrollState = new Map()
  // paneId -> { rect: { x, y, width, height }, cols: number, rows: number, zoomed: boolean | null, fetchedAt: number }
  #layoutCache = new Map()

  /**
   * @param {object} deps
   * @param {{ request: Function }} deps.client
   * @param {{ snapshot: object, health: { connected: boolean }, stale: boolean, on?: Function, off?: Function }} deps.state
   * @param {{ policy: string, dshPanes: Set<string> }} deps.store
   * @param {(paneId: string) => ({ client: { request: Function }, rawPaneId?: string, readOnly?: boolean, connected?: boolean, stale?: boolean } | null)} [deps.resolveClient]
   * @param {(entry: object) => void} [deps.log]
   * @param {() => number} [deps.now]
   * @param {number} [deps.coalesceMs]
   * @param {number} [deps.pollIntervalMs]
   * @param {number} [deps.layoutRefreshMs]
   */
  constructor({
    client,
    state,
    store,
    resolveClient = null,
    log = () => {},
    now = Date.now,
    coalesceMs = DEFAULT_COALESCE_MS,
    pollIntervalMs = DEFAULT_POLL_MS,
    layoutRefreshMs = DEFAULT_LAYOUT_REFRESH_MS,
  } = {}) {
    if (typeof client?.request !== 'function') throw new TypeError('TerminalBridge: client needs a request() method')
    if (!isObject(state)) throw new TypeError('TerminalBridge: state is required')
    if (!isObject(store)) throw new TypeError('TerminalBridge: store is required')

    this.#client = client
    this.#state = state
    this.#store = store
    this.#resolveClient = typeof resolveClient === 'function' ? resolveClient : null
    this.#log = typeof log === 'function' ? log : () => {}
    this.#now = typeof now === 'function' ? now : Date.now
    this.#coalesceMs = Number.isFinite(coalesceMs) && coalesceMs >= 0 ? coalesceMs : DEFAULT_COALESCE_MS
    this.#pollIntervalMs = Number.isFinite(pollIntervalMs) && pollIntervalMs >= 10 ? pollIntervalMs : DEFAULT_POLL_MS
    this.#layoutRefreshMs = Number.isFinite(layoutRefreshMs) && layoutRefreshMs >= 50 ? layoutRefreshMs : DEFAULT_LAYOUT_REFRESH_MS
  }

  /**
   * Stream ANSI frames for a pane with optional `source` (`'visible' | 'recent_unwrapped'`).
   * Fetches real `pane.layout` rect dimensions (best-effort) alongside `pane.read` and includes
   * scrollback state (`offsetFromBottom`, `maxOffsetFromBottom`, `viewportRows`).
   * @returns {() => void} unsubscribe function
   */
  subscribeScreen(paneId, onFrame, opts = {}) {
    assertPaneId(paneId)
    if (typeof onFrame !== 'function') throw new TypeError('TerminalBridge.subscribeScreen: onFrame must be a function')

    const source = opts?.source ?? 'visible'
    if (typeof source !== 'string' || !SCREEN_SOURCE_SET.has(source)) {
      throw new FleetError('invalid-request', `source must be one of: ${SCREEN_SOURCES.join(', ')}.`)
    }

    let closed = false
    let inflight = false
    let pending = false
    let coalesceTimer = null
    let lastKey = null
    let seq = 0
    let layoutUnsupported = false
    let lastReadDimsKey = null

    const fetchAndEmit = async ({ forceLayout = false } = {}) => {
      if (closed) return
      if (inflight) {
        pending = true
        return
      }
      const target = this.#resolveTarget(paneId)
      if (!target.connected || target.stale) return
      inflight = true
      try {
        const now = this.#clock()
        const cachedLayout = this.#layoutCache.get(paneId) ?? null
        const needLayout = !layoutUnsupported && (
          forceLayout
          || cachedLayout === null
          || (now - cachedLayout.fetchedAt) >= this.#layoutRefreshMs
        )

        const readPromise = target.client.request(
          'pane.read',
          { pane_id: target.rawPaneId, source, format: 'ansi' },
          { timeoutMs: SCREEN_TIMEOUT_MS },
        )
        const layoutPromise = needLayout
          ? target.client.request(
            'pane.layout',
            { pane_id: target.rawPaneId },
            { timeoutMs: SCREEN_TIMEOUT_MS },
          ).then((res) => ({ ok: true, res })).catch((err) => ({ ok: false, err }))
          : Promise.resolve(null)

        const [result, layoutOutcome] = await Promise.all([readPromise, layoutPromise])
        if (closed) return

        if (layoutOutcome !== null) {
          if (layoutOutcome.ok) {
            const parsed = extractPaneLayout(layoutOutcome.res, target.rawPaneId)
            if (parsed !== null) {
              this.#layoutCache.set(paneId, { ...parsed, fetchedAt: this.#clock() })
            }
          } else if (layoutOutcome.err instanceof HerdrError && layoutOutcome.err.code === 'unknown_method') {
            layoutUnsupported = true
          }
        }

        const read = result?.read
        const revision = read?.revision
        if (!Number.isSafeInteger(revision) || revision < 0) return
        const text = typeof read?.text === 'string' ? read.text : ''
        const readCols = posInt(read?.cols)
        const readRows = posInt(read?.rows)

        // If read dimensions changed since last frame and we didn't fetch layout this tick, refresh layout next tick.
        const dimsKey = `${readCols ?? ''}:${readRows ?? ''}`
        if (lastReadDimsKey !== null && dimsKey !== lastReadDimsKey && !needLayout && !layoutUnsupported) {
          const refreshed = await this.#refreshLayoutQuietly(paneId, target)
          if (closed) return
          if (refreshed === 'unsupported') layoutUnsupported = true
        }
        lastReadDimsKey = dimsKey

        const layout = this.#layoutCache.get(paneId) ?? null
        const rect = layout?.rect ? { ...layout.rect } : null
        const cols = rect?.width ?? readCols ?? null
        const rows = rect?.height ?? readRows ?? null
        const zoomed = layout?.zoomed ?? null
        const scroll = this.#scrollState.get(paneId) ?? {
          offsetFromBottom: 0,
          maxOffsetFromBottom: null,
          viewportRows: null,
        }

        const rectKey = rect ? `${rect.x},${rect.y},${rect.width},${rect.height}` : ''
        const key = `${revision}:${source}:${cols ?? ''}:${rows ?? ''}:${rectKey}:${zoomed ?? ''}:${scroll.offsetFromBottom}:${scroll.maxOffsetFromBottom ?? ''}:${text}`
        if (key === lastKey) return
        lastKey = key
        seq += 1
        try {
          onFrame({
            ok: true,
            paneId,
            revision,
            seq,
            format: 'ansi',
            source,
            text,
            ansi: text,
            cols,
            rows,
            rect,
            zoomed,
            offsetFromBottom: scroll.offsetFromBottom,
            maxOffsetFromBottom: scroll.maxOffsetFromBottom,
            viewportRows: scroll.viewportRows,
            at: this.#clock(),
          })
        } catch { /* a failing listener must not break the bridge */ }
      } catch {
        /* transient read errors are retried on the next change or poll tick */
      } finally {
        inflight = false
        if (!closed && pending) {
          pending = false
          void fetchAndEmit()
        }
      }
    }

    const triggerImmediate = () => { void fetchAndEmit({ forceLayout: false }) }
    let set = this.#paneRefreshers.get(paneId)
    if (!set) {
      set = new Set()
      this.#paneRefreshers.set(paneId, set)
    }
    set.add(triggerImmediate)

    const scheduleCoalesced = () => {
      if (closed || coalesceTimer !== null) return
      coalesceTimer = setTimeout(() => {
        coalesceTimer = null
        void fetchAndEmit()
      }, this.#coalesceMs)
      coalesceTimer.unref?.()
    }

    const onStateChange = () => { scheduleCoalesced() }
    this.#state.on?.('change', onStateChange)

    const pollTimer = setInterval(() => {
      void fetchAndEmit()
    }, this.#pollIntervalMs)
    pollTimer.unref?.()

    const unsubscribe = () => {
      if (closed) return
      closed = true
      clearTimeout(coalesceTimer)
      coalesceTimer = null
      clearInterval(pollTimer)
      this.#state.off?.('change', onStateChange)
      const refreshers = this.#paneRefreshers.get(paneId)
      if (refreshers) {
        refreshers.delete(triggerImmediate)
        if (refreshers.size === 0) this.#paneRefreshers.delete(paneId)
      }
      this.#subscriptions.delete(unsubscribe)
    }

    this.#subscriptions.add(unsubscribe)
    void fetchAndEmit({ forceLayout: true })
    return unsubscribe
  }

  /**
   * Send raw text and/or whitelisted key chords to a writable agent pane.
   * Never logs `text` or `keys` content.
   */
  async sendInput(paneId, { text, keys } = {}) {
    const started = this.#clock()
    let reason = null
    try {
      assertPaneId(paneId)
      const hasText = text !== undefined
      const hasKeys = keys !== undefined
      if (!hasText && !hasKeys) {
        throw new FleetError('invalid-request', 'text or keys is required.')
      }
      if (hasText) {
        if (typeof text !== 'string' || text.length < 1 || text.length > MAX_TEXT_CHARS) {
          throw new FleetError('invalid-request', `text must be a string of 1..${MAX_TEXT_CHARS} characters.`)
        }
        if (UNSAFE_TEXT.test(text)) {
          throw new FleetError('invalid-request', 'text must not contain control characters other than tab and line breaks.')
        }
      }
      if (hasKeys) {
        if (!Array.isArray(keys) || keys.length < 1 || keys.length > MAX_KEYS_COUNT) {
          throw new FleetError('invalid-request', `keys must be an array of 1..${MAX_KEYS_COUNT} items.`)
        }
        if (keys.some((key) => typeof key !== 'string' || !TUI_KEY_SET.has(key))) {
          throw new FleetError('key-not-allowed', 'One or more keys are not on the allowed list.')
        }
      }

      const target = this.#checkWritable(paneId)

      if (hasText) {
        await target.client.request('pane.send_text', { pane_id: target.rawPaneId, text })
      }
      if (hasKeys) {
        await target.client.request('pane.send_keys', { pane_id: target.rawPaneId, keys: [...keys] })
      }

      this.#schedulePostInputRefresh(paneId)
      this.#emitLog({ verb: 'terminal-input', pane: paneId, ok: true, reason: null, ms: Math.max(0, this.#clock() - started) })
      return { ok: true, paneId }
    } catch (error) {
      const failure = mapHerdrError(error, { write: true })
      reason = failure.reason
      this.#emitLog({ verb: 'terminal-input', pane: typeof paneId === 'string' ? paneId : null, ok: false, reason, ms: Math.max(0, this.#clock() - started) })
      throw failure
    }
  }

  /** Convenience wrapper sending raw text with dual post-input fast refresh (20ms + 75ms). */
  async writeInput(paneId, text) {
    return this.sendInput(paneId, { text })
  }

  /** Convenience wrapper sending whitelisted key chords with dual post-input fast refresh (20ms + 75ms). */
  async sendKeys(paneId, keys) {
    return this.sendInput(paneId, { keys })
  }

  /**
   * Rename a writable pane via Herdr `pane.rename` with graceful parameter & unknown_method handling.
   * Never logs `title` content.
   */
  async renamePane(paneId, title) {
    const started = this.#clock()
    let reason = null
    try {
      assertPaneId(paneId)
      if (typeof title !== 'string') {
        throw new FleetError('invalid-request', `title must be a non-empty string of at most ${MAX_TITLE_CHARS} characters.`)
      }
      const cleaned = title.trim()
      if (cleaned.length === 0 || [...cleaned].length > MAX_TITLE_CHARS || UNSAFE_TITLE.test(cleaned)) {
        throw new FleetError('invalid-request', `title must be a non-empty single-line string of at most ${MAX_TITLE_CHARS} characters.`)
      }

      const target = this.#checkWritable(paneId)
      let applied = true
      try {
        await target.client.request('pane.rename', { pane_id: target.rawPaneId, name: cleaned })
      } catch (err) {
        if (err instanceof HerdrError && err.code === 'invalid_params') {
          try {
            await target.client.request('pane.rename', { pane_id: target.rawPaneId, title: cleaned })
          } catch (fallbackErr) {
            if (fallbackErr instanceof HerdrError && fallbackErr.code === 'unknown_method') {
              applied = false
            } else {
              throw fallbackErr
            }
          }
        } else if (err instanceof HerdrError && err.code === 'unknown_method') {
          applied = false
        } else {
          throw err
        }
      }

      this.#emitLog({ verb: 'pane-rename', pane: paneId, ok: true, reason: null, ms: Math.max(0, this.#clock() - started) })
      return { ok: true, paneId, title: cleaned, applied }
    } catch (error) {
      const failure = mapHerdrError(error, { write: true })
      reason = failure.reason
      this.#emitLog({ verb: 'pane-rename', pane: typeof paneId === 'string' ? paneId : null, ok: false, reason, ms: Math.max(0, this.#clock() - started) })
      throw failure
    }
  }

  /**
   * Legacy cols/rows resize request for backwards compatibility.
   * If herdr returns unsupported/error, returns `{ ok: true, applied: false }` instead of crashing.
   */
  async resize(paneId, { cols, rows } = {}) {
    assertPaneId(paneId)
    if (
      !Number.isInteger(cols) || cols < MIN_COLS || cols > MAX_COLS
      || !Number.isInteger(rows) || rows < MIN_ROWS || rows > MAX_ROWS
    ) {
      throw new FleetError('invalid-request', `cols must be an integer ${MIN_COLS}..${MAX_COLS} and rows ${MIN_ROWS}..${MAX_ROWS}.`)
    }
    const target = this.#checkWritable(paneId)
    try {
      await target.client.request('pane.resize', { pane_id: target.rawPaneId, cols, rows })
      return { ok: true, applied: true, paneId, cols, rows }
    } catch {
      return { ok: true, applied: false, paneId, cols, rows }
    }
  }

  /**
   * Execute a real Herdr layout action (`zoom-toggle` or directional `resize`),
   * refresh `pane.layout`, and immediately push a refreshed screen frame.
   */
  async layoutAction(paneId, { action, direction, amount } = {}) {
    const started = this.#clock()
    let reason = null
    try {
      assertPaneId(paneId)
      if (action !== 'zoom-toggle' && action !== 'resize') {
        throw new FleetError('invalid-request', 'action must be zoom-toggle or resize.')
      }

      let clampedAmount = DEFAULT_RESIZE_AMOUNT
      if (action === 'resize') {
        if (typeof direction !== 'string' || !LAYOUT_DIRECTION_SET.has(direction)) {
          throw new FleetError('invalid-request', `direction must be one of: ${LAYOUT_DIRECTIONS.join(', ')}.`)
        }
        if (amount !== undefined && amount !== null) {
          if (typeof amount !== 'number' || !Number.isFinite(amount)) {
            throw new FleetError('invalid-request', 'amount must be a finite number.')
          }
          clampedAmount = Math.max(MIN_RESIZE_AMOUNT, Math.min(MAX_RESIZE_AMOUNT, amount))
        }
      }

      const target = this.#checkWritable(paneId)

      let rpcResult
      if (action === 'zoom-toggle') {
        rpcResult = await target.client.request('pane.zoom', { pane_id: target.rawPaneId, mode: 'toggle' })
      } else {
        rpcResult = await target.client.request('pane.resize', {
          pane_id: target.rawPaneId,
          direction,
          amount: clampedAmount,
        })
      }

      // Refresh `pane.layout` (best-effort) with fallback to layout embedded in zoom/resize reply.
      let layout = null
      const refreshed = await this.#refreshLayoutQuietly(paneId, target)
      if (refreshed && refreshed !== 'unsupported') {
        layout = refreshed
      } else {
        const inlineLayout = extractPaneLayout(rpcResult, target.rawPaneId)
        if (inlineLayout !== null) {
          layout = { ...inlineLayout, fetchedAt: this.#clock() }
          this.#layoutCache.set(paneId, layout)
        } else {
          layout = this.#layoutCache.get(paneId) ?? null
        }
      }

      this.#triggerPaneRefresh(paneId)

      const rect = layout?.rect ? { ...layout.rect } : null
      const cols = rect?.width ?? null
      const rows = rect?.height ?? null
      const zoomed = typeof rpcResult?.zoom?.zoomed === 'boolean'
        ? rpcResult.zoom.zoomed
        : layout?.zoomed ?? null

      this.#emitLog({ verb: 'terminal-layout', pane: paneId, ok: true, reason: null, ms: Math.max(0, this.#clock() - started) })
      return {
        ok: true,
        paneId,
        action,
        rect,
        cols,
        rows,
        ...(zoomed !== null ? { zoomed } : {}),
      }
    } catch (error) {
      const failure = mapHerdrError(error, { write: true })
      reason = failure.reason
      this.#emitLog({ verb: 'terminal-layout', pane: typeof paneId === 'string' ? paneId : null, ok: false, reason, ms: Math.max(0, this.#clock() - started) })
      throw failure
    }
  }

  /**
   * Scroll a pane viewport using Herdr's real `pane.scroll({ pane_id, offset_from_bottom })` schema.
   * Accepts `{ deltaLines, lines, offsetFromBottom }`:
   *  - `offsetFromBottom`: non-negative integer absolute offset from bottom (`0` = live bottom);
   *  - `deltaLines` / `lines`: non-zero integer (-200..200), positive scrolls UP (increases offset),
   *    negative scrolls DOWN toward 0.
   */
  async scroll(paneId, { deltaLines, lines, offsetFromBottom } = {}) {
    assertPaneId(paneId)

    const prev = this.#scrollState.get(paneId) ?? {
      offsetFromBottom: 0,
      maxOffsetFromBottom: null,
      viewportRows: null,
    }

    let nextOffset
    if (offsetFromBottom !== undefined) {
      if (!Number.isInteger(offsetFromBottom) || offsetFromBottom < 0 || offsetFromBottom > MAX_SCROLL_OFFSET) {
        throw new FleetError('invalid-request', `offsetFromBottom must be an integer from 0 to ${MAX_SCROLL_OFFSET}.`)
      }
      nextOffset = offsetFromBottom
    } else {
      const delta = deltaLines !== undefined ? deltaLines : lines
      if (!Number.isInteger(delta) || delta === 0 || delta < -MAX_SCROLL_LINES || delta > MAX_SCROLL_LINES) {
        throw new FleetError('invalid-request', `deltaLines must be a non-zero integer from -${MAX_SCROLL_LINES} to ${MAX_SCROLL_LINES}.`)
      }
      nextOffset = prev.offsetFromBottom + delta
    }

    nextOffset = Math.max(0, nextOffset)
    if (prev.maxOffsetFromBottom !== null) {
      nextOffset = Math.min(prev.maxOffsetFromBottom, nextOffset)
    }

    const target = this.#resolveTarget(paneId)
    if (!target.isRemote) {
      const connected = this.#state.health?.connected === true
      const stale = this.#state.stale === true
      const pane = this.#state.snapshot?.panes?.find((candidate) => candidate.id === paneId)
      if (pane === undefined) {
        if (!connected || stale) throw new FleetError('herdr-offline', 'herdr is not reachable.')
        throw new FleetError('unknown-pane', 'There is no pane with this id (it may have been closed).')
      }
      if (!connected || stale) {
        throw new FleetError('herdr-offline', 'herdr is not reachable.')
      }
    } else if (!target.connected || target.stale) {
      throw new FleetError('herdr-offline', 'herdr is not reachable.')
    }

    try {
      const result = await target.client.request('pane.scroll', {
        pane_id: target.rawPaneId,
        offset_from_bottom: nextOffset,
      })
      const info = extractScrollInfo(result)
      const resolvedOffset = info?.offsetFromBottom ?? nextOffset
      const maxOffsetFromBottom = info?.maxOffsetFromBottom ?? prev.maxOffsetFromBottom
      const viewportRows = info?.viewportRows ?? prev.viewportRows
      const clampedOffset = maxOffsetFromBottom !== null
        ? Math.max(0, Math.min(maxOffsetFromBottom, resolvedOffset))
        : Math.max(0, resolvedOffset)

      this.#scrollState.set(paneId, {
        offsetFromBottom: clampedOffset,
        maxOffsetFromBottom,
        viewportRows,
      })
      this.#triggerPaneRefresh(paneId)
      return {
        ok: true,
        applied: true,
        paneId,
        offsetFromBottom: clampedOffset,
        maxOffsetFromBottom,
        viewportRows,
      }
    } catch (error) {
      if (error instanceof HerdrError && error.code === 'unknown_method') {
        return {
          ok: true,
          applied: false,
          paneId,
          offsetFromBottom: prev.offsetFromBottom,
          maxOffsetFromBottom: prev.maxOffsetFromBottom,
          viewportRows: prev.viewportRows,
        }
      }
      throw mapHerdrError(error, { write: false })
    }
  }

  /** Stop all active screen subscriptions cleanly. */
  stop() {
    for (const unsub of [...this.#subscriptions]) unsub()
    this.#subscriptions.clear()
    this.#paneRefreshers.clear()
    for (const timers of this.#inputRefreshTimers.values()) {
      if (timers.fast !== null) clearTimeout(timers.fast)
      if (timers.follow !== null) clearTimeout(timers.follow)
    }
    this.#inputRefreshTimers.clear()
  }

  /* ---------------------------------------------------------------------------------------------- internals */

  #clock() {
    const value = Number(this.#now())
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
  }

  #emitLog(entry) {
    try {
      this.#log(entry)
    } catch { /* a failing logger must never turn a completed write into an error */ }
  }

  #resolveTarget(paneId) {
    if (this.#resolveClient !== null) {
      const resolved = this.#resolveClient(paneId)
      if (isObject(resolved) && typeof resolved.client?.request === 'function') {
        return {
          client: resolved.client,
          rawPaneId: typeof resolved.rawPaneId === 'string' && resolved.rawPaneId !== '' ? resolved.rawPaneId : paneId,
          readOnly: resolved.readOnly === true,
          isRemote: true,
          connected: resolved.connected !== false,
          stale: resolved.stale === true,
        }
      }
    }
    return {
      client: this.#client,
      rawPaneId: paneId,
      readOnly: false,
      isRemote: false,
      connected: this.#state.health?.connected === true,
      stale: this.#state.stale === true,
    }
  }

  async #refreshLayoutQuietly(paneId, target) {
    try {
      const res = await target.client.request(
        'pane.layout',
        { pane_id: target.rawPaneId },
        { timeoutMs: SCREEN_TIMEOUT_MS },
      )
      const parsed = extractPaneLayout(res, target.rawPaneId)
      if (parsed !== null) {
        const entry = { ...parsed, fetchedAt: this.#clock() }
        this.#layoutCache.set(paneId, entry)
        return entry
      }
      return null
    } catch (error) {
      if (error instanceof HerdrError && error.code === 'unknown_method') return 'unsupported'
      return null
    }
  }

  #triggerPaneRefresh(paneId) {
    const refreshers = this.#paneRefreshers.get(paneId)
    if (!refreshers) return
    for (const fn of [...refreshers]) {
      try { fn() } catch { /* isolate */ }
    }
  }

  /** Dual post-input pulse (20ms + 75ms) so typed characters echo immediately without waiting for the poll interval. */
  #schedulePostInputRefresh(paneId) {
    if (!this.#paneRefreshers.has(paneId)) return
    let entry = this.#inputRefreshTimers.get(paneId)
    if (!entry) {
      entry = { fast: null, follow: null }
      this.#inputRefreshTimers.set(paneId, entry)
    }
    if (entry.fast === null) {
      entry.fast = setTimeout(() => {
        entry.fast = null
        if (entry.follow === null) this.#inputRefreshTimers.delete(paneId)
        this.#triggerPaneRefresh(paneId)
      }, POST_INPUT_FAST_MS)
      entry.fast.unref?.()
    }
    if (entry.follow !== null) clearTimeout(entry.follow)
    entry.follow = setTimeout(() => {
      entry.follow = null
      if (entry.fast === null) this.#inputRefreshTimers.delete(paneId)
      this.#triggerPaneRefresh(paneId)
    }, POST_INPUT_FOLLOW_MS)
    entry.follow.unref?.()
  }

  #checkWritable(paneId) {
    const target = this.#resolveTarget(paneId)
    if (target.isRemote) {
      if (target.readOnly) {
        throw new FleetError('policy-denied', 'This remote machine is read-only.', { policy: 'read-only' })
      }
      const decision = writability(
        { id: paneId, isAgent: true },
        { policy: this.#store.policy ?? null, dshPanes: this.#store.dshPanes, connected: target.connected, stale: target.stale },
      )
      if (decision.writable) return target
      switch (decision.reason) {
        case 'policy-read-only':
          throw new FleetError('policy-denied', 'The write policy (read-only) does not allow this.', { policy: 'read-only' })
        case 'policy-dsh-only':
          throw new FleetError('policy-denied', 'The write policy (dsh-only) only allows panes DSH created, and this is not one.', { policy: 'dsh-only' })
        case 'offline':
          throw new FleetError('herdr-offline', 'herdr is not reachable; the panes shown are the last known state. Nothing was sent to the pane.')
        default:
          throw new FleetError('internal', 'Internal error.')
      }
    }

    const connected = this.#state.health?.connected === true
    const stale = this.#state.stale === true
    const pane = this.#state.snapshot?.panes?.find((candidate) => candidate.id === paneId)
    if (pane === undefined) {
      if (!connected || stale) {
        throw new FleetError('herdr-offline', 'herdr is not reachable; the panes shown are the last known state. Nothing was sent to the pane.')
      }
      throw new FleetError('unknown-pane', 'There is no pane with this id (it may have been closed).')
    }
    const decision = writability(
      { id: pane.id, isAgent: isAgentPane(pane) },
      { policy: this.#store.policy ?? null, dshPanes: this.#store.dshPanes, connected, stale },
    )
    if (decision.writable) return target
    switch (decision.reason) {
      case 'not-an-agent':
        throw new FleetError('not-an-agent', 'This pane is a plain shell, not an agent. Shells are read-only.')
      case 'policy-read-only':
        throw new FleetError('policy-denied', 'The write policy (read-only) does not allow this.', { policy: 'read-only' })
      case 'policy-dsh-only':
        throw new FleetError('policy-denied', 'The write policy (dsh-only) only allows panes DSH created, and this is not one.', { policy: 'dsh-only' })
      case 'offline':
        throw new FleetError('herdr-offline', 'herdr is not reachable; the panes shown are the last known state. Nothing was sent to the pane.')
      default:
        throw new FleetError('internal', 'Internal error.')
    }
  }
}
