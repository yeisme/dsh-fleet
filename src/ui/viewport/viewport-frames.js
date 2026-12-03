/**
 * Pure frame bookkeeping for viewport transcript streams (V26).
 *
 * The server replays `transcript { reset: true, frames: last 80 }` on every (re)subscribe, then appends. Appending a
 * replay is how V25 duplicated whole conversations on each SSE connection reconnect; here `reset` replaces, and
 * everything else is an upsert by frame id (a `work` frame grows rows under the same id).
 */
export const MAX_VIEWPORT_FRAMES = 200

const frameId = (frame) => (frame && typeof frame === 'object' && (typeof frame.id === 'string' || typeof frame.id === 'number') ? String(frame.id) : null)

/**
 * @param {object[]} previous
 * @param {{ reset?: boolean, frames?: object[], frame?: object }} event
 * @param {number} [max]
 * @returns {object[]} a new array (or `previous` itself when nothing changed)
 */
export function applyTranscriptEvent(previous, event, max = MAX_VIEWPORT_FRAMES) {
  const prev = Array.isArray(previous) ? previous : []
  const incoming = Array.isArray(event?.frames) ? event.frames : (event?.frame ? [event.frame] : [])
  const clean = incoming.filter((frame) => frame && typeof frame === 'object')
  if (event?.reset === true) return clean.slice(-max)
  if (clean.length === 0) return prev
  const next = prev.slice()
  const indexById = new Map()
  next.forEach((frame, index) => {
    const id = frameId(frame)
    if (id !== null) indexById.set(id, index)
  })
  for (const frame of clean) {
    const id = frameId(frame)
    if (id !== null && indexById.has(id)) {
      next[indexById.get(id)] = frame
    } else {
      if (id !== null) indexById.set(id, next.length)
      next.push(frame)
    }
  }
  return next.length > max ? next.slice(-max) : next
}

/** Lease status `mode` values after which there is no structured stream to wait for (render the fallback instead). */
export const TERMINAL_MODES = Object.freeze(['none'])

export function isTerminalMode(mode) {
  return TERMINAL_MODES.includes(mode)
}
