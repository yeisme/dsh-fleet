/**
 * V26 host-aware shortcut picker.
 *
 * Kept out of `src/main.js` so the client bundle entry exports strictly `{ apply, inject }`
 * (no extra ESM getters that would violate `test/build.test.mjs` & `test/legacy-manifest.test.mjs`).
 */

/** Candidate chords for 「下一个需要你处理的 Agent」, ordered by ergonomics and avoiding host-reserved chords (⌘⇧A / ⌘⌥A archive). */
export const ATTENTION_SHORTCUT_CANDIDATES = Object.freeze([
  Object.freeze({ code: 'KeyJ', modifiers: Object.freeze(['primary', 'shift']) }),
  Object.freeze({ code: 'KeyE', modifiers: Object.freeze(['primary', 'shift']) }),
  Object.freeze({ code: 'KeyJ', modifiers: Object.freeze(['primary', 'alt']) }),
  Object.freeze({ code: 'Period', modifiers: Object.freeze(['primary', 'shift']) }),
])

/**
 * Pick the first candidate chord the host accepts with zero conflicts.
 * - On hosts with `shortcuts.describeBinding`, probes each candidate and returns `null` if all conflict.
 * - On hosts exposing `shortcuts.register` without `describeBinding`, falls back to the first conflict-safe candidate (`⌘⇧J`).
 */
export function pickFreeBinding(shortcuts, candidates = ATTENTION_SHORTCUT_CANDIDATES) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null
  if (typeof shortcuts?.describeBinding !== 'function') {
    if (typeof shortcuts?.register !== 'function') return null
    const first = candidates[0]
    return {
      binding: { code: first.code, modifiers: [...first.modifiers] },
      keys: [],
    }
  }
  for (const candidate of candidates) {
    try {
      const described = shortcuts.describeBinding({ code: candidate.code, modifiers: [...candidate.modifiers] })
      if (described?.issue == null && (!Array.isArray(described?.conflicts) || described.conflicts.length === 0)) {
        return {
          binding: { code: candidate.code, modifiers: [...candidate.modifiers] },
          keys: Array.isArray(described?.keys) ? [...described.keys] : [],
        }
      }
    } catch { /* code unavailable on this platform — try next candidate */ }
  }
  return null
}

/** Format a host-described `keys` array (or fallback binding) into a readable label for hints. */
export function formatShortcutLabel(keys = [], fallback = '') {
  if (Array.isArray(keys) && keys.length > 0) {
    return keys.filter((k) => typeof k === 'string' && k.trim() !== '').join('')
  }
  return fallback
}
