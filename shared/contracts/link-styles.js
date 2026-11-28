export const LINK_KINDS = Object.freeze(['swarm', 'handoff', 'conflict', 'worktree', 'bridge'])
export const LINK_STYLES = Object.freeze({
  swarm: Object.freeze({ light: '#007AFF', dark: '#0A84FF', dash: '6 4', arrow: false, label: 'Swarm', reducedMotion: Object.freeze({ dash: null }) }),
  handoff: Object.freeze({ light: '#5856D6', dark: '#5E5CE6', dash: null, arrow: true, label: 'Handoff', reducedMotion: Object.freeze({ dash: null }) }),
  conflict: Object.freeze({ light: '#FF3B30', dark: '#FF453A', dash: '2 3', arrow: false, label: 'Conflict', reducedMotion: Object.freeze({ dash: '2 3' }) }),
  worktree: Object.freeze({ light: '#30B0C7', dark: '#40C8E0', dash: null, arrow: false, label: 'Worktree', reducedMotion: Object.freeze({ dash: null }) }),
  bridge: Object.freeze({ light: '#30B0C7', dark: '#40C8E0', dash: null, arrow: false, label: 'Bridge', reducedMotion: Object.freeze({ dash: null }) }),
})
export function linkStyle(kind, theme = 'light', reducedMotion = false) { const style = LINK_STYLES[kind] ?? LINK_STYLES.bridge; return { ...style, color: theme === 'dark' ? style.dark : style.light, dash: reducedMotion ? style.reducedMotion.dash : style.dash } }
