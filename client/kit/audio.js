/**
 * dsh-fleet UI kit · optional WebAudio cues (MIT). Muted by default; safe no-op in node/headless.
 * The AudioContext is created lazily on the first enabled `playCue()` so browser autoplay policies are respected.
 */
const PREF_KEY = 'dsh_fleet_audio'
let enabled = readPref()
let ctx = null

function readPref() {
  try { return globalThis.localStorage?.getItem?.(PREF_KEY) === '1' } catch { return false }
}

export function isAudioEnabled() {
  return enabled
}

/** Persist the preference (best effort) and suspend any live context when muting. */
export function setAudioEnabled(on) {
  enabled = Boolean(on)
  try { globalThis.localStorage?.setItem?.(PREF_KEY, enabled ? '1' : '0') } catch {}
  if (!enabled && ctx) { try { ctx.suspend?.() } catch {} }
  return enabled
}

/** `[freqHz, startOffsetSec, durationSec, type, peakGain]` per cue. */
const CUES = Object.freeze({
  approval: [[660, 0, 0.09, 'sine', 0.09], [880, 0.11, 0.12, 'sine', 0.09]],
  done: [[523.25, 0, 0.14, 'triangle', 0.07]],
  error: [[196, 0, 0.16, 'square', 0.035], [155.56, 0.18, 0.2, 'square', 0.035]],
})

/** Play `'approval' | 'done' | 'error'`. Returns `true` only when tones were actually scheduled. */
export function playCue(kind) {
  const tones = CUES[kind]
  if (!enabled || !tones) return false
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext
  if (typeof AC !== 'function') return false
  try {
    ctx ||= new AC()
    if (ctx.state === 'suspended') ctx.resume?.()?.catch?.(() => {})
    const t0 = ctx.currentTime
    for (const [freq, at, dur, type, peak] of tones) {
      const osc = ctx.createOscillator(), gain = ctx.createGain()
      osc.type = type; osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, t0 + at)
      gain.gain.exponentialRampToValueAtTime(peak, t0 + at + 0.012)
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur)
      osc.connect(gain); gain.connect(ctx.destination)
      osc.start(t0 + at); osc.stop(t0 + at + dur + 0.02)
    }
    return true
  } catch { return false }
}
