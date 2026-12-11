/** dsh-fleet UI kit barrel (MIT). Pure formatters, DSH-native primitives and optional audio cues for any DSH plugin. */
export {
  ATTENTION_RANK, DIGEST_MAX_CHARS, attentionRank, attentionState, buildAgentContextDigest, clampText,
  fmtDiffStat, fmtDuration, fmtRelative, isZh, redactText, shortBranch, shortCwd, sortAgentsByAttention,
} from './format.js'
export { ActionMenu, CONFIRM_ARM_MS, ConfirmAction, DEFAULT_SHORTCUTS, EmptyHint, QuietMeta, SegSwitch, ShortcutSheet, SlideDrawer, StatusDot } from './primitives.jsx'
export { isAudioEnabled, playCue, setAudioEnabled } from './audio.js'
