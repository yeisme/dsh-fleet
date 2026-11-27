/**
 * Live Terminal Bridge for Fleet v2:
 *  - low-latency ANSI screen streaming (`subscribeScreen`) driven by HerdrState change events
 *    coalesced at 60ms plus a lightweight 300ms active-viewer poll;
 *  - guarded input (`sendInput`), resize (`resize`), and scroll (`scroll`) with strict validation
 *    and writability enforcement;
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

const TUI_KEY_SET = new Set(TUI_KEYS)

const MAX_ID_CHARS = 64
const MAX_TEXT_CHARS = 4000
const MAX_KEYS_COUNT = 16
const MIN_COLS = 20
const MAX_COLS = 400
const MIN_ROWS = 5
const MAX_ROWS = 200
const MAX_SCROLL_LINES = 200
const DEFAULT_COALESCE_MS = 60
const DEFAULT_POLL_MS = 300
const SCREEN_TIMEOUT_MS = 3000

/** Control characters other than tab, LF, CR cannot be smuggled through `text`. */
const UNSAFE_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isAgentPane = (pane) => typeof pane?.agent === 'string' && pane.agent !== ''

function assertPaneId(paneId) {
  if (typeof paneId !== 'string' || paneId === '' || paneId.length > MAX_ID_CHARS) {
    throw new FleetError('invalid-request', 'pane is required.')
  }
}

export class TerminalBridge {
  #client
  #state
  #store
  #log
  #now
  #coalesceMs
  #pollIntervalMs
  #subscriptions = new Set()

  /**
   * @param {object} deps
   * @param {{ request: Function }} deps.client
   * @param {{ snapshot: object, health: { connected: boolean }, stale: boolean, on?: Function, off?: Function }} deps.state
   * @param {{ policy: string, dshPanes: Set<string> }} deps.store
   * @param {(entry: object) => void} [deps.log]
   * @param {() => number} [deps.now]
   * @param {number} [deps.coalesceMs]
   * @param {number} [deps.pollIntervalMs]
   */
  constructor({
    client,
    state,
    store,
    log = () => {},
    now = Date.now,
    coalesceMs = DEFAULT_COALESCE_MS,
    pollIntervalMs = DEFAULT_POLL_MS,
  } = {}) {
    if (typeof client?.request !== 'function') throw new TypeError('TerminalBridge: client needs a request() method')
    if (!isObject(state)) throw new TypeError('TerminalBridge: state is required')
    if (!isObject(store)) throw new TypeError('TerminalBridge: store is required')

    this.#client = client
    this.#state = state
    this.#store = store
    this.#log = typeof log === 'function' ? log : () => {}
    this.#now = typeof now === 'function' ? now : Date.now
    this.#coalesceMs = Number.isFinite(coalesceMs) && coalesceMs >= 0 ? coalesceMs : DEFAULT_COALESCE_MS
    this.#pollIntervalMs = Number.isFinite(pollIntervalMs) && pollIntervalMs >= 10 ? pollIntervalMs : DEFAULT_POLL_MS
  }

  /**
   * Stream visible ANSI frames for a pane.
   * Reads immediately, coalesces `state` `change` events at 60ms, and polls every 300ms while subscribed.
   * @returns {() => void} unsubscribe function
   */
  subscribeScreen(paneId, onFrame) {
    assertPaneId(paneId)
    if (typeof onFrame !== 'function') throw new TypeError('TerminalBridge.subscribeScreen: onFrame must be a function')

    let closed = false
    let inflight = false
    let pending = false
    let coalesceTimer = null
    let lastKey = null

    const fetchAndEmit = async () => {
      if (closed) return
      if (inflight) {
        pending = true
        return
      }
      if (this.#state.health?.connected !== true || this.#state.stale === true) return
      inflight = true
      try {
        const result = await this.#client.request(
          'pane.read',
          { pane_id: paneId, source: 'visible', format: 'ansi' },
          { timeoutMs: SCREEN_TIMEOUT_MS },
        )
        if (closed) return
        const read = result?.read
        const revision = read?.revision
        if (!Number.isSafeInteger(revision) || revision < 0) return
        const text = typeof read?.text === 'string' ? read.text : ''
        const cols = Number.isInteger(read?.cols) && read.cols >= 1 ? read.cols : null
        const rows = Number.isInteger(read?.rows) && read.rows >= 1 ? read.rows : null
        const key = `${revision}:${cols ?? ''}:${rows ?? ''}:${text}`
        if (key === lastKey) return
        lastKey = key
        try {
          onFrame({
            ok: true,
            paneId,
            revision,
            format: 'ansi',
            text,
            cols,
            rows,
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
      this.#subscriptions.delete(unsubscribe)
    }

    this.#subscriptions.add(unsubscribe)
    void fetchAndEmit()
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

      this.#checkWritable(paneId)

      if (hasText) {
        await this.#client.request('pane.send_text', { pane_id: paneId, text })
      }
      if (hasKeys) {
        await this.#client.request('pane.send_keys', { pane_id: paneId, keys: [...keys] })
      }

      this.#emitLog({ verb: 'terminal-input', pane: paneId, ok: true, reason: null, ms: Math.max(0, this.#clock() - started) })
      return { ok: true, paneId }
    } catch (error) {
      const failure = mapHerdrError(error, { write: true })
      reason = failure.reason
      this.#emitLog({ verb: 'terminal-input', pane: typeof paneId === 'string' ? paneId : null, ok: false, reason, ms: Math.max(0, this.#clock() - started) })
      throw failure
    }
  }

  /**
   * Request a terminal resize for a writable agent pane.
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
    this.#checkWritable(paneId)
    try {
      await this.#client.request('pane.resize', { pane_id: paneId, cols, rows })
      return { ok: true, applied: true, paneId, cols, rows }
    } catch {
      return { ok: true, applied: false, paneId, cols, rows }
    }
  }

  /**
   * Scroll a pane viewport by a non-zero integer number of lines (-200..200).
   */
  async scroll(paneId, { lines } = {}) {
    assertPaneId(paneId)
    if (!Number.isInteger(lines) || lines === 0 || lines < -MAX_SCROLL_LINES || lines > MAX_SCROLL_LINES) {
      throw new FleetError('invalid-request', `lines must be a non-zero integer from -${MAX_SCROLL_LINES} to ${MAX_SCROLL_LINES}.`)
    }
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
    try {
      await this.#client.request('pane.scroll', { pane_id: paneId, lines })
      return { ok: true, applied: true, paneId, lines }
    } catch (error) {
      if (error instanceof HerdrError && error.code === 'unknown_method') {
        return { ok: true, applied: false, paneId, lines }
      }
      throw mapHerdrError(error, { write: false })
    }
  }

  /** Stop all active screen subscriptions cleanly. */
  stop() {
    for (const unsub of [...this.#subscriptions]) unsub()
    this.#subscriptions.clear()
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

  #checkWritable(paneId) {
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
    if (decision.writable) return pane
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
