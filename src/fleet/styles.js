/**
 * Scoped stylesheet for the Fleet Control Room UI (V4 DSH-Native Edition).
 * Aligns 1:1 with DSH real theme tokens:
 *  - Business blue (`--dsw-alias-state-business-primary`, `--dsw-alias-button-info-fill`)
 *  - Native user bubbles (`--dsw-specific-bubble`) and borderless editorial prose
 *  - Native rounded composer (`--dsw-radius-panel`, `--dsw-specific-input-major`, `--dsw-elevation-soft`)
 *  - Borderless underline tabs, 0.5px hairlines, tabular-nums, 6px status dots, reduced-motion support
 *
 * NOTE: Done status uses `--dsw-alias-state-success-*` (never deprecated tokens).
 */

export const FLEET_STYLE_ID = 'dsh-fleet-control-room-styles'

export const FLEET_CSS = `
.dsh-fleet-root {
  --fleet-bg: var(--dsw-alias-bg-base, #ffffff);
  --fleet-bg-elev: var(--dsw-alias-bg-layer-1, #f7f8fa);
  --fleet-bg-subtle: var(--dsw-alias-bg-layer-2, #f1f3f5);
  --fleet-bg-hover: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04));
  --fleet-card: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, #ffffff));
  --fleet-card-hover: var(--dsw-alias-card-fill-hover, var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04)));
  --fleet-input-bg: var(--dsw-specific-input-major, var(--dsw-alias-card-fill, #ffffff));
  --fleet-menu-bg: var(--dsw-specific-menu, var(--dsw-alias-card-fill, #ffffff));
  --fleet-user-bubble: var(--dsw-specific-bubble, color-mix(in srgb, var(--dsw-alias-state-business-primary, #3964fe) 9%, transparent));
  --fleet-border: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.09));
  --fleet-border-strong: var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.13));
  --fleet-border-selected: var(--dsw-alias-state-business-primary, var(--dsw-alias-border-selected, #3964fe));
  --fleet-text: var(--dsw-alias-label-primary, #1d1d1f);
  --fleet-text-2: var(--dsw-alias-label-secondary, #515154);
  --fleet-text-3: var(--dsw-alias-label-tertiary, #86868b);
  --fleet-caption: var(--dsw-alias-label-caption, #9ca3af);
  --fleet-accent: var(--dsw-alias-state-business-primary, var(--dsw-alias-button-info-fill, #3964fe));
  --fleet-btn-primary-bg: var(--dsw-alias-button-info-fill, #3964fe);
  --fleet-btn-primary-hover: var(--dsw-alias-button-info-hover, #567cfe);
  --fleet-btn-primary-fg: var(--dsw-alias-label-on-color, var(--dsw-alias-label-primary-inverted, #ffffff));
  --fleet-c-working: var(--dsw-alias-state-business-primary, #3964fe);
  --fleet-c-blocked: var(--dsw-alias-state-warn-primary, #ff9f0a);
  --fleet-c-success: var(--dsw-alias-state-success-primary, #30d158);
  --fleet-c-error: var(--dsw-alias-state-error-primary, #ff453a);
  --fleet-c-idle: var(--dsw-alias-state-idle-primary, #8e8e93);
  --fleet-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;

  /* V8 macOS Sequoia Light Semantic Jewel Palette & Frosted Glass Surfaces */
  --fleet-c-blue: #007aff;
  --fleet-c-indigo: #5856d6;
  --fleet-c-teal: #00a3bf;
  --fleet-c-emerald: #28a745;
  --fleet-c-amber: #ff9500;
  --fleet-c-coral: #ff3b30;
  --fleet-c-violet: #af52de;
  --fleet-c-slate: #8e8e93;
  --fleet-surface-elevated: rgba(255, 255, 255, 0.88);
  --fleet-surface-glass: color-mix(in srgb, var(--dsw-alias-card-fill, #ffffff) 82%, transparent);
  --fleet-glass-sheet: color-mix(in srgb, var(--dsw-specific-menu, #ffffff) 88%, transparent);
  --fleet-glass-border: color-mix(in srgb, var(--fleet-border-strong) 86%, rgba(255, 255, 255, 0.45));
  --fleet-specular-top: inset 0 1px 0 rgba(255, 255, 255, 0.65);
  --fleet-glass-shadow: 0 2px 10px rgba(0, 0, 0, 0.045), 0 1px 2px rgba(0, 0, 0, 0.03);
  --fleet-glass-shadow-hover: 0 8px 24px rgba(0, 0, 0, 0.08), 0 2px 6px rgba(0, 0, 0, 0.04);

  /* Perceptual Light-Mode ANSI palette (high-contrast on light surfaces) */
  --fleet-ansi-black: #24292f;
  --fleet-ansi-red: #cf222e;
  --fleet-ansi-green: #1a7f37;
  --fleet-ansi-yellow: #9a6700;
  --fleet-ansi-blue: #0969da;
  --fleet-ansi-magenta: #8250df;
  --fleet-ansi-cyan: #1b7c83;
  --fleet-ansi-white: #57606a;
  --fleet-ansi-bright-black: #6e7781;
  --fleet-ansi-bright-red: #a40e26;
  --fleet-ansi-bright-green: #116329;
  --fleet-ansi-bright-yellow: #7d4e00;
  --fleet-ansi-bright-blue: #0550ae;
  --fleet-ansi-bright-magenta: #6639ba;
  --fleet-ansi-bright-cyan: #136066;
  --fleet-ansi-bright-white: #1f2328;

  /* V6 Light-Mode Syntax Highlighting palette */
  --fleet-syn-keyword: #cf222e;
  --fleet-syn-string: #0a3069;
  --fleet-syn-comment: #6e7781;
  --fleet-syn-number: #0550ae;
  --fleet-syn-type: #953800;
  --fleet-syn-attr: #8250df;
  --fleet-syn-heading: #0550ae;

  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  width: 100%;
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-size: 13px;
  line-height: 1.5;
  box-sizing: border-box;
  overflow: hidden;
}

@media (prefers-color-scheme: dark) {
  .dsh-fleet-root {
    --fleet-c-blue: #0a84ff;
    --fleet-c-indigo: #5e5ce6;
    --fleet-c-teal: #40c8e0;
    --fleet-c-emerald: #30d158;
    --fleet-c-amber: #ff9f0a;
    --fleet-c-coral: #ff453a;
    --fleet-c-violet: #bf5af2;
    --fleet-c-slate: #98989d;
    --fleet-surface-elevated: rgba(34, 36, 44, 0.86);
    --fleet-surface-glass: color-mix(in srgb, var(--dsw-alias-bg-layer-1, #1c1d22) 78%, transparent);
    --fleet-glass-sheet: color-mix(in srgb, var(--dsw-specific-menu, #1a1b20) 88%, transparent);
    --fleet-glass-border: rgba(255, 255, 255, 0.11);
    --fleet-specular-top: inset 0 1px 0 rgba(255, 255, 255, 0.11);
    --fleet-glass-shadow: 0 4px 18px rgba(0, 0, 0, 0.28), 0 1px 3px rgba(0, 0, 0, 0.2);
    --fleet-glass-shadow-hover: 0 12px 32px rgba(0, 0, 0, 0.38), 0 2px 8px rgba(0, 0, 0, 0.24);
    --fleet-ansi-black: #484f58;
    --fleet-ansi-red: #ff6961;
    --fleet-ansi-green: #3fb950;
    --fleet-ansi-yellow: #f0b429;
    --fleet-ansi-blue: #58a6ff;
    --fleet-ansi-magenta: #d2a8ff;
    --fleet-ansi-cyan: #56d4dd;
    --fleet-ansi-white: #e6edf3;
    --fleet-ansi-bright-black: #8b949e;
    --fleet-ansi-bright-red: #ff857a;
    --fleet-ansi-bright-green: #56d364;
    --fleet-ansi-bright-yellow: #ffd60a;
    --fleet-ansi-bright-blue: #79c0ff;
    --fleet-ansi-bright-magenta: #e2c5ff;
    --fleet-ansi-bright-cyan: #76e3ea;
    --fleet-ansi-bright-white: #ffffff;
    --fleet-syn-keyword: #ff7b72;
    --fleet-syn-string: #a5d6ff;
    --fleet-syn-comment: #8b949e;
    --fleet-syn-number: #79c0ff;
    --fleet-syn-type: #ffa657;
    --fleet-syn-attr: #d2a8ff;
    --fleet-syn-heading: #79c0ff;
  }
}

[data-theme="dark"] .dsh-fleet-root,
.dark .dsh-fleet-root,
.dsh-fleet-root[data-theme="dark"],
.dsh-fleet-root.dark {
  --fleet-c-blue: #0a84ff;
  --fleet-c-indigo: #5e5ce6;
  --fleet-c-teal: #40c8e0;
  --fleet-c-emerald: #30d158;
  --fleet-c-amber: #ff9f0a;
  --fleet-c-coral: #ff453a;
  --fleet-c-violet: #bf5af2;
  --fleet-c-slate: #98989d;
  --fleet-surface-elevated: rgba(34, 36, 44, 0.86);
  --fleet-surface-glass: color-mix(in srgb, var(--dsw-alias-bg-layer-1, #1c1d22) 78%, transparent);
  --fleet-glass-sheet: color-mix(in srgb, var(--dsw-specific-menu, #1a1b20) 88%, transparent);
  --fleet-glass-border: rgba(255, 255, 255, 0.11);
  --fleet-specular-top: inset 0 1px 0 rgba(255, 255, 255, 0.11);
  --fleet-glass-shadow: 0 4px 18px rgba(0, 0, 0, 0.28), 0 1px 3px rgba(0, 0, 0, 0.2);
  --fleet-glass-shadow-hover: 0 12px 32px rgba(0, 0, 0, 0.38), 0 2px 8px rgba(0, 0, 0, 0.24);
  --fleet-ansi-black: #484f58;
  --fleet-ansi-red: #ff6961;
  --fleet-ansi-green: #3fb950;
  --fleet-ansi-yellow: #f0b429;
  --fleet-ansi-blue: #58a6ff;
  --fleet-ansi-magenta: #d2a8ff;
  --fleet-ansi-cyan: #56d4dd;
  --fleet-ansi-white: #e6edf3;
  --fleet-ansi-bright-black: #8b949e;
  --fleet-ansi-bright-red: #ff857a;
  --fleet-ansi-bright-green: #56d364;
  --fleet-ansi-bright-yellow: #ffd60a;
  --fleet-ansi-bright-blue: #79c0ff;
  --fleet-ansi-bright-magenta: #e2c5ff;
  --fleet-ansi-bright-cyan: #76e3ea;
  --fleet-ansi-bright-white: #ffffff;
  --fleet-syn-keyword: #ff7b72;
  --fleet-syn-string: #a5d6ff;
  --fleet-syn-comment: #8b949e;
  --fleet-syn-number: #79c0ff;
  --fleet-syn-type: #ffa657;
  --fleet-syn-attr: #d2a8ff;
  --fleet-syn-heading: #79c0ff;
}

[data-theme="light"] .dsh-fleet-root,
.light .dsh-fleet-root,
.dsh-fleet-root[data-theme="light"],
.dsh-fleet-root.light {
  --fleet-c-blue: #007aff;
  --fleet-c-indigo: #5856d6;
  --fleet-c-teal: #00a3bf;
  --fleet-c-emerald: #28a745;
  --fleet-c-amber: #ff9500;
  --fleet-c-coral: #ff3b30;
  --fleet-c-violet: #af52de;
  --fleet-c-slate: #8e8e93;
  --fleet-surface-elevated: rgba(255, 255, 255, 0.88);
  --fleet-surface-glass: color-mix(in srgb, var(--dsw-alias-card-fill, #ffffff) 82%, transparent);
  --fleet-glass-sheet: color-mix(in srgb, var(--dsw-specific-menu, #ffffff) 88%, transparent);
  --fleet-glass-border: color-mix(in srgb, var(--fleet-border-strong) 86%, rgba(255, 255, 255, 0.45));
  --fleet-specular-top: inset 0 1px 0 rgba(255, 255, 255, 0.65);
  --fleet-glass-shadow: 0 2px 10px rgba(0, 0, 0, 0.045), 0 1px 2px rgba(0, 0, 0, 0.03);
  --fleet-glass-shadow-hover: 0 8px 24px rgba(0, 0, 0, 0.08), 0 2px 6px rgba(0, 0, 0, 0.04);
  --fleet-ansi-black: #24292f;
  --fleet-ansi-red: #cf222e;
  --fleet-ansi-green: #1a7f37;
  --fleet-ansi-yellow: #9a6700;
  --fleet-ansi-blue: #0969da;
  --fleet-ansi-magenta: #8250df;
  --fleet-ansi-cyan: #1b7c83;
  --fleet-ansi-white: #57606a;
  --fleet-ansi-bright-black: #6e7781;
  --fleet-ansi-bright-red: #a40e26;
  --fleet-ansi-bright-green: #116329;
  --fleet-ansi-bright-yellow: #7d4e00;
  --fleet-ansi-bright-blue: #0550ae;
  --fleet-ansi-bright-magenta: #6639ba;
  --fleet-ansi-bright-cyan: #136066;
  --fleet-ansi-bright-white: #1f2328;
  --fleet-syn-keyword: #cf222e;
  --fleet-syn-string: #0a3069;
  --fleet-syn-comment: #6e7781;
  --fleet-syn-number: #0550ae;
  --fleet-syn-type: #953800;
  --fleet-syn-attr: #8250df;
  --fleet-syn-heading: #0550ae;
}

.dsh-fleet-root *, .dsh-fleet-root *::before, .dsh-fleet-root *::after {
  box-sizing: border-box;
}

.dsh-fleet-num {
  font-variant-numeric: tabular-nums;
}

/* Top bar & banners */
.dsh-fleet-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 12px;
  min-height: 44px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  flex-shrink: 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.dsh-fleet-topbar::-webkit-scrollbar {
  display: none;
}

.dsh-fleet-topbar-left, .dsh-fleet-topbar-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.dsh-fleet-topbar .dsh-fleet-btn,
.dsh-fleet-topbar .dsh-fleet-pill,
.dsh-fleet-topbar .dsh-fleet-tab,
.dsh-fleet-topbar .dsh-fleet-select {
  white-space: nowrap;
  flex-shrink: 0;
}

.dsh-fleet-brand {
  font-size: 14px;
  font-weight: 590;
  letter-spacing: -0.01em;
  white-space: nowrap;
  flex-shrink: 0;
}

.dsh-fleet-stat-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--fleet-text-2);
  white-space: nowrap;
  flex-shrink: 0;
}

.dsh-fleet-stat-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  flex-shrink: 0;
}

.dsh-fleet-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  font-size: 12px;
  border-bottom: 0.5px solid var(--fleet-border);
  flex-shrink: 0;
}

.dsh-fleet-banner--warn {
  background: color-mix(in srgb, var(--fleet-c-blocked) 8%, var(--fleet-bg));
  color: var(--fleet-text);
}

.dsh-fleet-banner--error {
  background: color-mix(in srgb, var(--fleet-c-error) 10%, var(--fleet-bg));
  color: var(--fleet-text);
}

.dsh-fleet-banner--info {
  background: color-mix(in srgb, var(--fleet-accent) 7%, var(--fleet-bg));
  color: var(--fleet-text);
}

/* 3-pane control room body with resizable 4px split handles */
.dsh-fleet-body {
  display: grid;
  grid-template-columns: var(--fleet-roster-w, 268px) 4px minmax(0, 1fr) 4px var(--fleet-inspector-w, 276px);
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.dsh-fleet-body--no-inspector {
  grid-template-columns: var(--fleet-roster-w, 268px) 4px minmax(0, 1fr);
}

.dsh-fleet-split-handle {
  position: relative;
  width: 4px;
  cursor: col-resize;
  background: transparent;
  touch-action: none;
  user-select: none;
  z-index: 6;
}

.dsh-fleet-split-handle::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  transform: translateX(-50%);
  background: var(--fleet-border);
  transition: width 120ms ease-out, background 120ms ease-out;
}

.dsh-fleet-split-handle:hover::after,
.dsh-fleet-split-handle[data-dragging="true"]::after {
  width: 2px;
  background: var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

@media (max-width: 900px) {
  .dsh-fleet-body {
    grid-template-columns: 224px 4px minmax(0, 1fr);
  }
  .dsh-fleet-inspector,
  .dsh-fleet-split-handle--inspector {
    display: none;
  }
}

/* 6px status dot */
.dsh-fleet-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--fleet-c-idle);
}

.dsh-fleet-dot--working {
  background: var(--fleet-c-working);
  animation: dsh-fleet-breathe 2s ease-in-out infinite;
}

.dsh-fleet-dot--stalled {
  background: var(--fleet-c-blocked);
}

.dsh-fleet-dot--blocked {
  background: var(--fleet-c-blocked);
}

.dsh-fleet-dot--done,
.dsh-fleet-dot--success {
  background: var(--fleet-c-success);
}

.dsh-fleet-dot--idle {
  background: var(--fleet-c-idle);
}

.dsh-fleet-dot--unknown,
.dsh-fleet-dot--error {
  background: var(--fleet-c-error);
}

@keyframes dsh-fleet-breathe {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

@keyframes dsh-fleet-spin {
  to { transform: rotate(360deg); }
}

.dsh-fleet-spin {
  animation: dsh-fleet-spin 800ms linear infinite;
}

/* Buttons, ghost triggers & pills */
.dsh-fleet-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 7px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.35;
  cursor: pointer;
  white-space: nowrap;
  transition: background 140ms ease-out, border-color 140ms ease-out, color 140ms ease-out;
}

.dsh-fleet-btn:hover:not(:disabled) {
  background: var(--fleet-bg-hover);
  border-color: var(--fleet-border-strong);
}

.dsh-fleet-btn:focus-visible,
.dsh-fleet-ghost-btn:focus-visible,
.dsh-fleet-tab:focus-visible {
  outline: 2px solid var(--fleet-accent);
  outline-offset: 1px;
}

.dsh-fleet-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dsh-fleet-btn--primary {
  background: var(--fleet-btn-primary-bg);
  border-color: transparent;
  color: var(--fleet-btn-primary-fg);
}

.dsh-fleet-btn--primary:hover:not(:disabled) {
  background: var(--fleet-btn-primary-hover);
  border-color: transparent;
}

.dsh-fleet-btn--danger {
  color: var(--fleet-c-error);
  border-color: color-mix(in srgb, var(--fleet-c-error) 38%, transparent);
}

.dsh-fleet-btn--active {
  background: color-mix(in srgb, var(--fleet-accent) 11%, var(--fleet-bg));
  border-color: color-mix(in srgb, var(--fleet-accent) 42%, transparent);
  color: var(--fleet-accent);
}

.dsh-fleet-btn--sm {
  padding: 2px 8px;
  font-size: 11.5px;
}

.dsh-fleet-ghost-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 12px;
  font-weight: 480;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background 140ms ease-out, color 140ms ease-out;
}

.dsh-fleet-ghost-btn:hover:not(:disabled) {
  background: var(--fleet-bg-hover);
  color: var(--fleet-text);
}

.dsh-fleet-ghost-btn--active {
  color: var(--fleet-accent);
  background: color-mix(in srgb, var(--fleet-accent) 10%, transparent);
}

.dsh-fleet-ghost-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dsh-fleet-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 1.45;
  border: 0.5px solid var(--fleet-border);
  color: var(--fleet-text-2);
  background: var(--fleet-bg-elev);
  white-space: nowrap;
}

.dsh-fleet-pill--passed {
  color: var(--fleet-c-success);
  border-color: color-mix(in srgb, var(--fleet-c-success) 35%, transparent);
  background: color-mix(in srgb, var(--fleet-c-success) 8%, transparent);
}

.dsh-fleet-pill--failed {
  color: var(--fleet-c-error);
  border-color: color-mix(in srgb, var(--fleet-c-error) 38%, transparent);
  background: color-mix(in srgb, var(--fleet-c-error) 8%, transparent);
}

.dsh-fleet-pill--running {
  color: var(--fleet-c-working);
  border-color: color-mix(in srgb, var(--fleet-c-working) 35%, transparent);
  background: color-mix(in srgb, var(--fleet-c-working) 8%, transparent);
}

.dsh-fleet-pill--stale {
  color: var(--fleet-c-blocked);
  border-color: color-mix(in srgb, var(--fleet-c-blocked) 35%, transparent);
  background: color-mix(in srgb, var(--fleet-c-blocked) 8%, transparent);
}

.dsh-fleet-select {
  padding: 3px 7px;
  border-radius: 6px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-size: 11.5px;
}

/* Roster (Left Column) */
.dsh-fleet-roster {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: var(--fleet-bg);
}

.dsh-fleet-roster-controls {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 0.5px solid var(--fleet-border);
  flex-shrink: 0;
}

.dsh-fleet-search {
  width: 100%;
  padding: 5px 9px;
  border-radius: 7px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  color: var(--fleet-text);
  font-size: 12px;
  outline: none;
}

.dsh-fleet-search:focus {
  border-color: var(--fleet-accent);
  background: var(--fleet-bg);
}

.dsh-fleet-filter-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.dsh-fleet-roster-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 6px 10px;
}

.dsh-fleet-group {
  margin-bottom: 8px;
}

.dsh-fleet-group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 560;
  color: var(--fleet-text-3);
  letter-spacing: 0.02em;
  user-select: none;
}

.dsh-fleet-group-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  background: none;
  border: none;
  color: var(--fleet-text-3);
  font-size: 11px;
  font-weight: 560;
  padding: 4px 8px;
  cursor: pointer;
  text-align: left;
}

.dsh-fleet-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  padding: 7px 9px;
  margin-bottom: 2px;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: var(--fleet-text);
  text-align: left;
  cursor: pointer;
  transition: background 120ms ease-out;
}

.dsh-fleet-row:hover {
  background: var(--fleet-bg-hover);
}

.dsh-fleet-row--selected {
  background: color-mix(in srgb, var(--fleet-accent) 10%, transparent);
}

.dsh-fleet-row--blocked:not(.dsh-fleet-row--selected) {
  background: color-mix(in srgb, var(--fleet-c-blocked) 5%, transparent);
}

.dsh-fleet-row-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dsh-fleet-row-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  font-weight: 520;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-row-time {
  font-size: 11px;
  color: var(--fleet-text-3);
  flex-shrink: 0;
}

.dsh-fleet-row-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 5px;
  font-size: 11px;
  color: var(--fleet-text-3);
  min-width: 0;
}

.dsh-fleet-row-summary {
  font-size: 12px;
  color: var(--fleet-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-shells-footer {
  border-top: 0.5px solid var(--fleet-border);
  padding: 6px 8px;
  flex-shrink: 0;
  max-height: 180px;
  overflow-y: auto;
}

/* Center Stage */
.dsh-fleet-stage {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--fleet-bg);
}

.dsh-fleet-stage-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 16px;
  flex-shrink: 0;
}

.dsh-fleet-stage-title-wrap {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
}

.dsh-fleet-stage-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 14.5px;
  font-weight: 590;
  min-width: 0;
}

.dsh-fleet-stage-title-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-stage-sub {
  font-size: 11px;
  color: var(--fleet-text-3);
  font-family: var(--fleet-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-stage-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

/* DSH-Native Borderless Underline Tabs (matches DSH 对话 / 轨迹 / 上下文 / 编队) */
.dsh-fleet-tabs {
  display: flex;
  align-items: center;
  gap: 20px;
  margin: 0;
  padding: 0 16px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: transparent;
  flex-shrink: 0;
}

.dsh-fleet-tabs--topbar {
  border-bottom: none;
  padding: 0;
  gap: 18px;
  margin-left: 6px;
  align-self: stretch;
}

.dsh-fleet-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 7px 2px 9px;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 13px;
  font-weight: 450;
  line-height: 1.3;
  cursor: pointer;
  white-space: nowrap;
  transition: color 140ms ease-out;
}

.dsh-fleet-tabs--topbar .dsh-fleet-tab {
  padding: 12px 2px;
}

.dsh-fleet-tab:hover:not(.dsh-fleet-tab--active) {
  color: var(--fleet-text);
}

.dsh-fleet-tab--active {
  color: var(--fleet-accent);
  font-weight: 560;
}

.dsh-fleet-tab--active::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -0.5px;
  height: 2px;
  border-radius: 1px;
  background: var(--fleet-accent);
}

/* Blocked Approval Fast-Path (Calm warm amber tint, no harsh outer box) */
.dsh-fleet-approval {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 16px;
  border-bottom: 0.5px solid color-mix(in srgb, var(--fleet-c-blocked) 24%, var(--fleet-border));
  background: color-mix(in srgb, var(--fleet-c-blocked) 6%, var(--fleet-bg));
  flex-shrink: 0;
}

.dsh-fleet-approval-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
  font-weight: 560;
}

.dsh-fleet-approval-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--fleet-c-blocked);
}

.dsh-fleet-approval-screen {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  font-family: var(--fleet-mono);
  font-size: 11.5px;
  line-height: 1.45;
  max-height: 140px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.dsh-fleet-approval-keys {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.dsh-fleet-approval-form {
  display: flex;
  align-items: center;
  gap: 6px;
}

.dsh-fleet-approval-input {
  flex: 1 1 auto;
  padding: 6px 10px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-size: 12.5px;
  outline: none;
}

.dsh-fleet-approval-input:focus {
  border-color: var(--fleet-accent);
}

/* Stage scroll content */
.dsh-fleet-stage-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* Editorial De-Boxed Dialogue & Digest Stream */
.dsh-fleet-dialogue,
.dsh-fleet-digest-stream {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
  max-width: 780px;
  margin: 0 auto;
}

.dsh-fleet-frame-session {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 0 6px;
  font-size: 11px;
  color: var(--fleet-text-3);
  font-family: var(--fleet-mono);
  overflow: hidden;
}

.dsh-fleet-frame-session-cwd {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Assistant prose flows directly on canvas — ZERO outer card, ZERO border */
.dsh-fleet-frame-prose {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 2px 0;
  border: none;
  background: transparent;
  color: var(--fleet-text);
  font-size: var(--dsh-content-font-size, 14px);
  line-height: 1.65;
  word-break: break-word;
  overflow-wrap: anywhere;
}

.dsh-fleet-prose-tag {
  font-size: 11px;
  font-weight: 540;
  color: var(--fleet-text-3);
}

/* User turn: DSH right-aligned soft-blue bubble, ZERO border */
.dsh-fleet-user-turn {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  width: 100%;
}

.dsh-fleet-user-bubble {
  max-width: 86%;
  padding: 9px 14px;
  border-radius: 16px;
  border: none;
  background: var(--fleet-user-bubble);
  color: var(--fleet-text);
  font-size: var(--dsh-content-font-size, 14px);
  line-height: 1.55;
  word-break: break-word;
  overflow-wrap: anywhere;
}

.dsh-fleet-user-bubble .dsh-fleet-md p {
  margin: 0 0 4px;
}

.dsh-fleet-user-bubble .dsh-fleet-md p:last-child {
  margin-bottom: 0;
}

.dsh-fleet-user-bubble .dsh-fleet-md ul,
.dsh-fleet-user-bubble .dsh-fleet-md ol {
  margin: 0;
  padding-left: 16px;
}

.dsh-fleet-user-bubble .dsh-fleet-md li {
  margin-bottom: 2px;
}

.dsh-fleet-turn-time {
  font-size: 11px;
  color: var(--fleet-text-3);
  padding-right: 4px;
}

/* Markdown typography (DSH clean editorial scale) */
.dsh-fleet-md p {
  margin: 0 0 10px;
}

.dsh-fleet-md p:last-child {
  margin-bottom: 0;
}

.dsh-fleet-md h1, .dsh-fleet-md h2, .dsh-fleet-md h3, .dsh-fleet-md h4 {
  margin: 14px 0 6px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--fleet-text);
}

.dsh-fleet-md h1 { font-size: 16px; }
.dsh-fleet-md h2 { font-size: 15px; }
.dsh-fleet-md h3 { font-size: 14px; }
.dsh-fleet-md h4 { font-size: 13.5px; }

.dsh-fleet-md h1:first-child,
.dsh-fleet-md h2:first-child,
.dsh-fleet-md h3:first-child,
.dsh-fleet-md h4:first-child {
  margin-top: 2px;
}

.dsh-fleet-md ul, .dsh-fleet-md ol {
  margin: 4px 0 10px;
  padding-left: 20px;
}

.dsh-fleet-md li {
  margin-bottom: 3px;
}

.dsh-fleet-md blockquote {
  margin: 8px 0;
  padding: 2px 12px;
  border-left: 2px solid var(--fleet-border-strong);
  color: var(--fleet-text-2);
}

.dsh-fleet-md-hr {
  border: none;
  border-top: 0.5px solid var(--fleet-border);
  margin: 12px 0;
}

.dsh-fleet-md code {
  font-family: var(--fleet-mono);
  font-size: 12.5px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--fleet-bg-subtle);
  word-break: break-word;
}

.dsh-fleet-codeblock {
  margin: 10px 0;
  border-radius: 10px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  overflow: hidden;
}

.dsh-fleet-codeblock-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 10px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: transparent;
  font-size: 11px;
}

.dsh-fleet-codeblock-lang {
  font-family: var(--fleet-mono);
  color: var(--fleet-text-3);
  text-transform: lowercase;
}

.dsh-fleet-codeblock-pre {
  margin: 0;
  padding: 10px 12px;
  border: none;
  border-radius: 0;
  background: transparent;
  overflow-x: auto;
  font-family: var(--fleet-mono);
  font-size: 12px;
  line-height: 1.5;
}

.dsh-fleet-codeblock-pre--diff {
  padding: 6px 0;
}

.dsh-fleet-codeblock-pre code {
  padding: 0;
  background: none;
  font-size: inherit;
  word-break: normal;
}

.dsh-fleet-md table {
  border-collapse: collapse;
  margin: 8px 0;
  font-size: 12.5px;
  width: 100%;
}

.dsh-fleet-md th, .dsh-fleet-md td {
  border-bottom: 0.5px solid var(--fleet-border);
  padding: 6px 8px;
  text-align: left;
}

.dsh-fleet-md th {
  font-weight: 560;
  color: var(--fleet-text-2);
}

.dsh-fleet-md a {
  color: var(--fleet-accent);
  text-decoration: none;
}

.dsh-fleet-md a:hover {
  text-decoration: underline;
}

/* Borderless Quiet Reasoning Disclosure */
.dsh-fleet-frame-reasoning {
  border: none;
  border-radius: 0;
  padding: 0;
  background: transparent;
  font-size: 12.5px;
  color: var(--fleet-text-3);
}

.dsh-fleet-frame-reasoning summary {
  list-style: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  font-size: 12.5px;
  color: var(--fleet-text-3);
  user-select: none;
  padding: 2px 0;
  transition: color 120ms ease-out;
}

.dsh-fleet-frame-reasoning summary::-webkit-details-marker {
  display: none;
}

.dsh-fleet-frame-reasoning summary:hover {
  color: var(--fleet-text-2);
}

.dsh-fleet-reasoning-chev {
  transition: transform 140ms ease-out;
}

.dsh-fleet-frame-reasoning[open] .dsh-fleet-reasoning-chev {
  transform: rotate(90deg);
}

.dsh-fleet-reasoning-body {
  margin: 6px 0 2px 5px;
  padding: 2px 0 2px 12px;
  border-left: 1.5px solid var(--fleet-border);
  color: var(--fleet-text-2);
  font-size: 12.5px;
  line-height: 1.6;
}

/* Quiet DSH Inline Tool Steps (NO outer box card) */
.dsh-fleet-frame-work {
  border: none;
  border-radius: 0;
  background: transparent;
  overflow: visible;
}

.dsh-fleet-work-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: calc(100% + 12px);
  margin: 0 -6px;
  padding: 5px 6px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 12.5px;
  font-weight: 480;
  cursor: pointer;
  text-align: left;
  transition: background 120ms ease-out, color 120ms ease-out;
}

.dsh-fleet-work-head:hover {
  background: var(--fleet-bg-hover);
  color: var(--fleet-text);
}

.dsh-fleet-work-head-main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.dsh-fleet-work-chev {
  display: inline-flex;
  color: var(--fleet-text-3);
  flex-shrink: 0;
}

.dsh-fleet-work-tag {
  font-family: var(--fleet-mono);
  font-size: 11px;
  font-weight: 560;
  flex-shrink: 0;
}

.dsh-fleet-work-summary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fleet-text);
}

.dsh-fleet-work-stats {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.dsh-fleet-work-list {
  margin: 3px 0 2px 6px;
  padding-left: 12px;
  border-left: 1.5px solid var(--fleet-border);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dsh-fleet-work-row {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr) 52px;
  gap: 8px;
  align-items: center;
  padding: 3px 2px;
  font-size: 12px;
}

.dsh-fleet-work-verb {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--fleet-mono);
  font-size: 11.5px;
  font-weight: 520;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-work-obj {
  font-family: var(--fleet-mono);
  font-size: 11.5px;
  color: var(--fleet-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Final turn: bare prose with quiet DSH status caption */
.dsh-fleet-frame-final {
  padding: 2px 0;
  border: none;
  border-radius: 0;
  background: transparent;
  font-size: var(--dsh-content-font-size, 14px);
  line-height: 1.65;
}

.dsh-fleet-final-meta {
  display: flex;
  align-items: center;
  gap: 2px;
  font-size: 12px;
  color: var(--fleet-text-3);
  margin-bottom: 6px;
}

/* Whisper-quiet Live Screen Digest helpers */
.dsh-fleet-digest-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 0 2px;
  font-size: 11.5px;
  color: var(--fleet-text-3);
}

.dsh-fleet-digest-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 11.5px;
  cursor: pointer;
  transition: color 120ms ease-out, background 120ms ease-out;
}

.dsh-fleet-digest-link:hover {
  color: var(--fleet-accent);
  background: var(--fleet-bg-hover);
}

.dsh-fleet-digest-tool {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 1px 0;
  border: none;
  background: transparent;
  font-size: 12px;
  line-height: 1.5;
  color: var(--fleet-text-2);
}

.dsh-fleet-digest-tool-verb {
  font-family: var(--fleet-mono);
  font-size: 11.5px;
  font-weight: 560;
  color: var(--fleet-text);
  flex-shrink: 0;
}

.dsh-fleet-digest-tool-body {
  font-family: var(--fleet-mono);
  font-size: 11.5px;
  color: var(--fleet-text-2);
  white-space: pre-wrap;
  word-break: break-word;
  min-width: 0;
  flex: 1 1 auto;
}

.dsh-fleet-digest-meta {
  font-size: 11.5px;
  color: var(--fleet-text-3);
}

/* Interactive TUI */
.dsh-fleet-screen-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  flex: 1 1 auto;
}

.dsh-fleet-tui-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 0 2px;
  font-size: 11.5px;
  color: var(--fleet-text-3);
}

.dsh-fleet-tui-bar-left,
.dsh-fleet-tui-bar-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dsh-fleet-tui-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--fleet-text-2);
  font-weight: 500;
}

.dsh-fleet-tui-dim {
  font-family: var(--fleet-mono);
  color: var(--fleet-text-3);
}

.dsh-fleet-tui-focus {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--fleet-text-3);
}

.dsh-fleet-tui-focus--active {
  color: var(--fleet-accent);
  font-weight: 540;
}

.dsh-fleet-screen-pre {
  margin: 0;
  padding: 12px 14px;
  border-radius: 12px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  color: var(--fleet-text);
  font-family: var(--fleet-mono);
  font-size: 12px;
  line-height: 1.48;
  overflow-x: auto;
  overflow-y: auto;
  flex: 1 1 auto;
  min-height: 200px;
  white-space: pre;
  outline: none;
  transition: border-color 140ms ease-out, box-shadow 140ms ease-out;
}

.dsh-fleet-screen-pre--focused {
  border-color: color-mix(in srgb, var(--fleet-accent) 55%, var(--fleet-border));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--fleet-accent) 14%, transparent);
}

.dsh-fleet-screen-pre--wrap {
  white-space: pre-wrap;
  word-break: break-word;
}

.dsh-fleet-keybar {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  padding: 2px 0;
}

/* Footer & 1:1 DSH Native SmartComposer */
.dsh-fleet-footer {
  border-top: 0.5px solid var(--fleet-border);
  padding: 8px 16px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--fleet-bg);
  flex-shrink: 0;
}

.dsh-fleet-footer--composer {
  border-top: none;
  padding: 4px 16px 12px;
}

.dsh-fleet-readonly-caption {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--fleet-text-3);
  padding: 2px 0;
}

.dsh-fleet-readonly-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--fleet-bg-elev);
  border: 0.5px solid var(--fleet-border);
  font-size: 12px;
  color: var(--fleet-text-2);
}

.dsh-fleet-smart-composer {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  max-width: 780px;
  margin: 0 auto;
  padding-top: 8px;
  border: 0;
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
  border-radius: var(--dsw-radius-panel, 24px);
  background: var(--fleet-input-bg);
  box-shadow: var(--dsw-elevation-soft, 0 0 0 0.5px var(--dsw-elevation-stroke-color), 0 4px 16px rgba(0, 0, 0, 0.03));
  transition: box-shadow 140ms ease-out;
}

.dsh-fleet-smart-composer--compact {
  max-width: none;
  border-radius: min(var(--dsw-radius-panel, 22px), 22px);
}

.dsh-fleet-smart-composer:focus-within {
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.16));
}

.dsh-fleet-composer-textarea {
  width: 100%;
  min-height: 34px;
  max-height: 156px;
  padding: 4px 14px 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--fleet-text);
  caret-color: var(--fleet-accent);
  font-family: inherit;
  font-size: var(--dsh-content-font-size, 14px);
  line-height: 1.55;
  resize: none;
  overflow-y: auto;
}

.dsh-fleet-smart-composer--compact .dsh-fleet-composer-textarea {
  min-height: 28px;
  max-height: 120px;
  padding: 2px 12px 0;
  font-size: 13.5px;
}

.dsh-fleet-composer-textarea::placeholder {
  color: var(--fleet-caption);
}

.dsh-fleet-composer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 2px 8px 7px;
}

.dsh-fleet-composer-left,
.dsh-fleet-composer-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dsh-fleet-composer-circle-btn {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 999px;
  background: var(--dsw-specific-selector, var(--fleet-bg-subtle));
  color: var(--fleet-text);
  cursor: pointer;
  transition: background-color 120ms ease-out, color 120ms ease-out;
}

.dsh-fleet-composer-circle-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover-solid, var(--fleet-bg-hover));
}

.dsh-fleet-composer-circle-btn--active {
  color: var(--fleet-accent);
  background: color-mix(in srgb, var(--fleet-accent) 12%, transparent);
}

.dsh-fleet-composer-circle-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.dsh-fleet-composer-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--fleet-text-3);
  white-space: nowrap;
  user-select: none;
}

.dsh-fleet-send-circle {
  display: grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 999px;
  background: var(--dsw-alias-button-info-fill, #3964fe);
  color: var(--dsw-alias-label-on-color, #ffffff);
  cursor: pointer;
  transition: background-color 120ms ease-out, opacity 120ms ease-out;
}

.dsh-fleet-send-circle:hover:not(:disabled) {
  background: var(--dsw-alias-button-info-hover, #567cfe);
}

.dsh-fleet-send-circle:disabled {
  opacity: 0.4;
  cursor: default;
}

.dsh-fleet-send-circle[data-sending]:disabled {
  opacity: 1;
  cursor: progress;
}

.dsh-fleet-composer-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  padding: 2px 12px 0;
}

.dsh-fleet-composer-chip-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 240px;
  padding: 2px 8px;
  border-radius: 999px;
  border: none;
  background: color-mix(in srgb, var(--fleet-accent) 10%, transparent);
  color: var(--fleet-accent);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  transition: background 140ms ease-out;
}

.dsh-fleet-composer-chip-tag--mono {
  font-family: var(--fleet-mono);
}

.dsh-fleet-composer-chip-icon {
  display: inline-flex;
  flex-shrink: 0;
  opacity: 0.85;
}

.dsh-fleet-composer-chip-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-composer-chip-mod {
  color: var(--fleet-c-blocked);
  font-size: 10px;
  font-weight: 600;
}

.dsh-fleet-composer-chip-tag:hover {
  background: color-mix(in srgb, var(--fleet-accent) 15%, transparent);
}

.dsh-fleet-composer-chip-tag button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px;
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0.7;
  cursor: pointer;
  border-radius: 999px;
  transition: opacity 120ms ease-out, background 120ms ease-out;
}

.dsh-fleet-composer-chip-tag button:hover {
  opacity: 1;
  background: var(--fleet-bg-hover);
}

/* @ Mention Autocomplete Popover */
.dsh-fleet-mention-menu {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  right: 0;
  max-width: 440px;
  max-height: 264px;
  overflow-y: auto;
  z-index: 80;
  padding: 5px;
  border: 0;
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--fleet-menu-bg);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  color: var(--fleet-text);
  box-shadow: var(--dsw-elevation-prominent, 0 0 0 0.5px rgba(0, 0, 0, 0.1), 0 8px 24px rgba(0, 0, 0, 0.12));
  display: flex;
  flex-direction: column;
  gap: 2px;
  animation: dsh-fleet-pop-in 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-mention-empty {
  padding: 8px 10px;
  font-size: 12px;
  color: var(--fleet-text-3);
}

.dsh-fleet-mention-section {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.dsh-fleet-mention-group {
  padding: 5px 8px 3px;
  font-size: 10.5px;
  font-weight: 560;
  letter-spacing: 0.02em;
  color: var(--fleet-text-3);
  user-select: none;
}

.dsh-fleet-mention-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--fleet-text);
  font-size: 12.5px;
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
  transition: background 120ms ease-out;
}

.dsh-fleet-mention-item:hover,
.dsh-fleet-mention-item--active {
  background: var(--fleet-bg-hover);
}

.dsh-fleet-mention-item-lead {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  overflow: hidden;
}

.dsh-fleet-mention-icon {
  display: inline-flex;
  color: var(--fleet-text-3);
  flex-shrink: 0;
}

.dsh-fleet-mention-label {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-mention-label--mono {
  font-family: var(--fleet-mono);
  font-size: 12px;
}

.dsh-fleet-mention-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--fleet-text-3);
  flex-shrink: 0;
}

.dsh-fleet-handoff-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

/* Confirm inline bar */
.dsh-fleet-confirm-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 16px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: color-mix(in srgb, var(--fleet-c-error) 8%, var(--fleet-bg));
  font-size: 12px;
}

/* Inspector (Right Column) */
.dsh-fleet-inspector {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: var(--fleet-bg);
  overflow-y: auto;
  padding: 12px 14px;
  gap: 16px;
}

.dsh-fleet-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dsh-fleet-section-title {
  font-size: 11px;
  font-weight: 560;
  color: var(--fleet-text-3);
  letter-spacing: 0.02em;
}

.dsh-fleet-kv {
  display: grid;
  grid-template-columns: 74px minmax(0, 1fr);
  gap: 5px 8px;
  font-size: 12px;
}

.dsh-fleet-kv-k {
  color: var(--fleet-text-3);
}

.dsh-fleet-kv-v {
  color: var(--fleet-text);
  overflow: hidden;
  text-overflow: ellipsis;
  word-break: break-all;
}

.dsh-fleet-check-step {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  font-size: 12px;
}

.dsh-fleet-check-excerpt {
  margin: 4px 0 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--fleet-bg-elev);
  border: 0.5px solid color-mix(in srgb, var(--fleet-c-error) 36%, transparent);
  font-family: var(--fleet-mono);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 180px;
  overflow: auto;
}

.dsh-fleet-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 36px 20px;
  text-align: center;
  color: var(--fleet-text-2);
  flex: 1 1 auto;
}

/* Source filter pills, policy lock selector & bot badge */
.dsh-fleet-roster-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.dsh-fleet-roster-head .dsh-fleet-search {
  flex: 1 1 120px;
  min-width: 0;
}

.dsh-fleet-roster-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.dsh-fleet-source-pills {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 7px;
  background: var(--fleet-bg-subtle);
  gap: 2px;
}

.dsh-fleet-source-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: 5px;
  border: none;
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background 120ms ease-out, color 120ms ease-out;
}

.dsh-fleet-source-pill:hover {
  color: var(--fleet-text);
}

.dsh-fleet-source-pill--active {
  background: var(--fleet-bg);
  color: var(--fleet-text);
  box-shadow: 0 0.5px 2px rgba(0, 0, 0, 0.08);
}

.dsh-fleet-pill--bot {
  color: var(--fleet-accent);
  border-color: color-mix(in srgb, var(--fleet-accent) 36%, transparent);
  background: color-mix(in srgb, var(--fleet-accent) 7%, transparent);
}

.dsh-fleet-policy-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 2px;
}

.dsh-fleet-policy-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--fleet-text-2);
  white-space: nowrap;
}

.dsh-fleet-policy-select {
  flex: 1 1 auto;
  max-width: 148px;
}

.dsh-fleet-policy-select--read-only {
  border-color: color-mix(in srgb, var(--fleet-c-blocked) 45%, transparent);
  color: var(--fleet-c-blocked);
}

.dsh-fleet-policy-select--dsh-only {
  border-color: color-mix(in srgb, var(--fleet-accent) 40%, transparent);
}

.dsh-fleet-policy-select--all {
  border-color: color-mix(in srgb, var(--fleet-c-success) 40%, transparent);
}

/* Inline Handoff Composer (opened on demand from More menu or Diff Review) */
.dsh-fleet-handoff-composer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  max-width: 780px;
  margin: 0 auto;
  padding: 10px 12px;
  border-radius: 12px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
}

.dsh-fleet-handoff-composer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.dsh-fleet-handoff-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--fleet-text-2);
}

.dsh-fleet-handoff-textarea {
  width: 100%;
  min-height: 76px;
  max-height: 180px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-family: var(--fleet-mono);
  font-size: 12px;
  line-height: 1.48;
  resize: vertical;
  outline: none;
}

.dsh-fleet-handoff-textarea:focus {
  border-color: var(--fleet-accent);
}

.dsh-fleet-handoff-composer-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

/* Toast bar */
.dsh-fleet-toast {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 14px;
  font-size: 12px;
  border-bottom: 0.5px solid var(--fleet-border);
  flex-shrink: 0;
}

.dsh-fleet-toast--success {
  background: color-mix(in srgb, var(--fleet-c-success) 8%, var(--fleet-bg));
  color: var(--fleet-text);
}

.dsh-fleet-toast--error {
  background: color-mix(in srgb, var(--fleet-c-error) 10%, var(--fleet-bg));
  color: var(--fleet-text);
}

.dsh-fleet-toast--info {
  background: color-mix(in srgb, var(--fleet-accent) 8%, var(--fleet-bg));
  color: var(--fleet-text);
}

.dsh-fleet-toast-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

/* Inline Drawers (Bot Connect & Spawn Agent) */
.dsh-fleet-bot-drawer,
.dsh-fleet-spawn-drawer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  flex-shrink: 0;
}

.dsh-fleet-bot-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}

.dsh-fleet-bot-drawer-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
}

@media (max-width: 900px) {
  .dsh-fleet-bot-drawer-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.dsh-fleet-bot-snippet {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.dsh-fleet-bot-snippet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--fleet-text-2);
}

.dsh-fleet-bot-pre {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text-2);
  font-family: var(--fleet-mono);
  font-size: 11px;
  line-height: 1.45;
  overflow-x: auto;
  white-space: pre;
}

.dsh-fleet-bot-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.dsh-fleet-bot-form-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.dsh-fleet-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
  color: var(--fleet-text-2);
}

.dsh-fleet-input {
  width: 100%;
  padding: 5px 8px;
  border-radius: 7px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-size: 12px;
  outline: none;
}

.dsh-fleet-input:focus {
  border-color: var(--fleet-accent);
}

.dsh-fleet-bot-error {
  font-size: 11px;
  color: var(--fleet-c-error);
}

.dsh-fleet-bot-form-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dsh-fleet-spawn-grid {
  display: grid;
  grid-template-columns: 112px 148px minmax(0, 1.4fr) minmax(0, 1fr);
  gap: 8px;
}

@media (max-width: 860px) {
  .dsh-fleet-spawn-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 560px) {
  .dsh-fleet-spawn-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.dsh-fleet-spawn-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--fleet-text);
  cursor: pointer;
  user-select: none;
  flex-wrap: wrap;
}

.dsh-fleet-spawn-check input[type="checkbox"] {
  accent-color: var(--fleet-accent);
  margin: 0;
}

.dsh-fleet-spawn-hint {
  font-size: 11px;
  color: var(--fleet-text-3);
  font-family: var(--fleet-mono);
}

.dsh-fleet-spawn-textarea {
  width: 100%;
  min-height: 48px;
  max-height: 140px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.45;
  resize: vertical;
  outline: none;
}

.dsh-fleet-spawn-textarea:focus {
  border-color: var(--fleet-accent);
}

/* Left Nav Icon (sidebar.panellist) */
.dsh-fleet-nav-icon {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}

.dsh-fleet-nav-badge {
  position: absolute;
  top: -5px;
  right: -7px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 999px;
  font-size: 9px;
  font-weight: 600;
  line-height: 14px;
  text-align: center;
  color: var(--dsw-alias-label-on-color, #ffffff);
  background: var(--dsw-alias-state-warn-primary, #ff9f0a);
  box-shadow: 0 0 0 1.5px var(--dsw-alias-bg-base, #ffffff);
}

.dsh-fleet-nav-dot {
  position: absolute;
  top: -2px;
  right: -3px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  box-shadow: 0 0 0 1.5px var(--dsw-alias-bg-base, #ffffff);
}

.dsh-fleet-nav-dot--success {
  background: var(--dsw-alias-state-success-primary, #30d158);
}

.dsh-fleet-nav-dot--working {
  background: var(--dsw-alias-state-business-primary, #3964fe);
}

/* Composer Left Chip & Right Alert (conversation.input.left/right) */
.dsh-fleet-composer-wrap {
  display: inline-flex;
  align-items: center;
}

.dsh-fleet-composer-chip,
.dsh-fleet-composer-alert {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 9px;
  border-radius: 7px;
  border: none;
  background: var(--dsw-specific-selector, var(--dsw-alias-bg-layer-2, #f1f3f5));
  color: var(--dsw-alias-label-secondary, #515154);
  font-size: 12.5px;
  font-weight: 480;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease;
}

.dsh-fleet-composer-chip:hover,
.dsh-fleet-composer-alert:hover {
  background: var(--dsw-alias-interactive-bg-hover-solid, var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06)));
  color: var(--dsw-alias-label-primary, #1d1d1f);
}

.dsh-fleet-composer-chip--blocked,
.dsh-fleet-composer-alert--blocked {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #ff9f0a) 12%, transparent);
  color: var(--dsw-alias-state-warn-primary, #ff9f0a);
}

.dsh-fleet-composer-alert--success {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #30d158) 12%, transparent);
  color: var(--dsw-alias-state-success-primary, #30d158);
}

/* Composer Portal Glass Popover */
.dsh-fleet-popover {
  position: fixed;
  z-index: 9999;
  width: 320px;
  max-height: 360px;
  display: flex;
  flex-direction: column;
  border: 0;
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-specific-menu, var(--dsw-alias-card-fill, #ffffff));
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  color: var(--dsw-alias-label-primary, #1d1d1f);
  box-shadow: var(--dsw-elevation-prominent, 0 0 0 0.5px rgba(0, 0, 0, 0.1), 0 12px 32px rgba(0, 0, 0, 0.14));
  overflow: hidden;
  font-size: 12px;
}

.dsh-fleet-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 12px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.08));
  font-size: 12px;
}

.dsh-fleet-popover-meta {
  color: var(--dsw-alias-label-tertiary, #86868b);
  font-size: 11px;
}

.dsh-fleet-popover-list {
  overflow-y: auto;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dsh-fleet-popover-empty {
  padding: 14px 10px;
  color: var(--dsw-alias-label-secondary, #515154);
  line-height: 1.5;
}

.dsh-fleet-popover-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px;
  border-radius: 7px;
}

.dsh-fleet-popover-row:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04));
}

.dsh-fleet-popover-item {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 4px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.dsh-fleet-popover-item-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
}

.dsh-fleet-popover-item-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dsh-fleet-popover-tag {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-2, #f1f3f5);
  color: var(--dsw-alias-label-secondary, #515154);
}

.dsh-fleet-popover-item-sub {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, #86868b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dsh-fleet-popover-foot {
  display: flex;
  justify-content: flex-end;
  padding: 8px 10px;
  border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.08));
}

/* Right Sidebar Compact Pane & Tab Title & Guide Card */
.dsh-fleet-tab-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-pane-compact {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.dsh-fleet-pane-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 0.5px solid var(--fleet-border);
  flex-shrink: 0;
}

.dsh-fleet-guide-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.08));
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, #ffffff));
  color: var(--dsw-alias-label-primary, #1d1d1f);
}

.dsh-fleet-guide-main {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  border: 0;
  background: transparent;
  padding: 0;
  color: inherit;
  text-align: left;
  cursor: pointer;
  width: 100%;
}

.dsh-fleet-guide-head {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}

.dsh-fleet-guide-desc {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #515154);
}

.dsh-fleet-guide-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

/* Overflow ("More") dropdown menu */
.dsh-fleet-more-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.dsh-fleet-more-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 60;
  min-width: 184px;
  padding: 4px;
  border: 0;
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--fleet-menu-bg);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  color: var(--fleet-text);
  box-shadow: var(--dsw-elevation-prominent, 0 0 0 0.5px rgba(0, 0, 0, 0.1), 0 10px 28px rgba(0, 0, 0, 0.14));
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.dsh-fleet-more-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--fleet-text);
  font-size: 12.5px;
  font-weight: 460;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease-out;
}

.dsh-fleet-more-item-lead {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.dsh-fleet-more-item:hover:not(:disabled) {
  background: var(--fleet-bg-hover);
}

.dsh-fleet-more-item:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dsh-fleet-more-item--danger {
  color: var(--fleet-c-error);
}

.dsh-fleet-more-sep {
  height: 0.5px;
  margin: 4px 6px;
  background: var(--fleet-border);
}

/* Compact Stage Layout (360px-520px right sidebar pane) */
.dsh-fleet-stage--compact .dsh-fleet-stage-header {
  padding: 8px 12px 4px;
  gap: 6px;
}

.dsh-fleet-stage--compact .dsh-fleet-stage-title {
  font-size: 13px;
  gap: 6px;
}

.dsh-fleet-stage--compact .dsh-fleet-tabs {
  padding: 0 12px;
  gap: 16px;
}

.dsh-fleet-stage--compact .dsh-fleet-tab {
  padding: 6px 1px 8px;
  font-size: 12.5px;
}

.dsh-fleet-stage--compact .dsh-fleet-stage-scroll {
  padding: 12px 14px 16px;
  gap: 10px;
}

.dsh-fleet-stage--compact .dsh-fleet-dialogue,
.dsh-fleet-stage--compact .dsh-fleet-digest-stream {
  gap: 12px;
  max-width: none;
}

.dsh-fleet-stage--compact .dsh-fleet-frame-prose,
.dsh-fleet-stage--compact .dsh-fleet-frame-final,
.dsh-fleet-stage--compact .dsh-fleet-user-bubble {
  font-size: 13.5px;
  line-height: 1.6;
}

.dsh-fleet-stage--compact .dsh-fleet-approval {
  padding: 8px 12px;
  gap: 6px;
}

.dsh-fleet-stage--compact .dsh-fleet-footer {
  padding: 6px 12px 10px;
  gap: 6px;
}

.dsh-fleet-stage--compact .dsh-fleet-footer--composer {
  padding: 4px 10px 10px;
}

.dsh-fleet-stage--compact .dsh-fleet-screen-pre {
  padding: 10px 12px;
  font-size: 11.5px;
  min-height: 160px;
}

.dsh-fleet-stage--compact .dsh-fleet-work-row {
  grid-template-columns: 60px minmax(0, 1fr) 44px;
  gap: 6px;
}

.dsh-fleet-page-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 16px 20px;
  background: var(--fleet-bg);
}

/* Git Diff Split View, Word-Level Highlighting, Statbar & Filter */
.dsh-fleet-diff-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  width: 100%;
  font-family: var(--fleet-mono);
  font-size: 11.5px;
  line-height: 1.5;
  border-top: 0.5px solid var(--fleet-border);
}

.dsh-fleet-diff-split > * {
  min-width: 0;
}

.dsh-fleet-diff-word-add {
  background: color-mix(in srgb, var(--fleet-c-success) 24%, transparent);
  color: inherit;
  border-radius: 3px;
  padding: 0 1px;
}

.dsh-fleet-diff-word-del {
  background: color-mix(in srgb, var(--fleet-c-error) 24%, transparent);
  color: inherit;
  border-radius: 3px;
  padding: 0 1px;
}

.dsh-fleet-diff-statbar {
  display: inline-flex;
  align-items: center;
  gap: 1.5px;
  flex-shrink: 0;
  vertical-align: middle;
}

.dsh-fleet-diff-stat-add,
.dsh-fleet-diff-stat-del,
.dsh-fleet-diff-stat-empty {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 1.5px;
}

.dsh-fleet-diff-stat-add {
  background: var(--fleet-c-success);
}

.dsh-fleet-diff-stat-del {
  background: var(--fleet-c-error);
}

.dsh-fleet-diff-stat-empty {
  background: var(--fleet-border-strong);
}

.dsh-fleet-diff-filter {
  width: 100%;
  padding: 4px 8px;
  border-radius: 7px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-size: 11.5px;
  line-height: 1.35;
  outline: none;
  transition: border-color 140ms ease;
}

.dsh-fleet-diff-filter:focus {
  border-color: var(--fleet-accent);
}

.dsh-fleet-diff-filter::placeholder {
  color: var(--fleet-text-3);
}

/* =====================================================================
   V5 Design System: Glyphs, Charts, Adaptive TUI, Dock, Remote & Plugin UI
   ===================================================================== */

/* Stage scroll wrapper + floating circular back-to-bottom button */
.dsh-fleet-stage-body {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.dsh-fleet-scroll-bottom-btn {
  position: absolute;
  right: 20px;
  bottom: 14px;
  z-index: 20;
  width: 34px;
  height: 34px;
  border-radius: 999px;
  border: 0.5px solid var(--fleet-border-strong);
  background: var(--dsw-specific-menu, var(--fleet-bg));
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  color: var(--fleet-text);
  display: grid;
  place-items: center;
  cursor: pointer;
  box-shadow: var(--dsw-elevation-prominent, 0 4px 14px rgba(0, 0, 0, 0.12));
  transition: transform 140ms ease-out, background 140ms ease-out, border-color 140ms ease-out;
}

.dsh-fleet-scroll-bottom-btn:hover {
  background: var(--fleet-bg-elev);
  border-color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  transform: translateY(-1px);
}

.dsh-fleet-scroll-bottom-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, var(--fleet-accent));
  outline-offset: 2px;
}

/* Remote host badges, readonly inline label & roster machine filter pills */
.dsh-fleet-pill--remote {
  color: var(--dsw-alias-chart-system, #5856d6);
  border-color: color-mix(in srgb, var(--dsw-alias-chart-system, #5856d6) 34%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-chart-system, #5856d6) 8%, transparent);
}

.dsh-fleet-row-readonly {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--fleet-text-3);
  font-size: 11px;
}

.dsh-fleet-machine-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px;
  padding: 2px;
  border-radius: 7px;
  background: var(--fleet-bg-subtle);
}

.dsh-fleet-machines-drawer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  flex-shrink: 0;
  max-height: 340px;
  overflow-y: auto;
  animation: dsh-fleet-pop-in 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

/* Agent Glyph System */
.dsh-fleet-agent-glyph {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  line-height: 1;
}

.dsh-fleet-agent-glyph--agy {
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

.dsh-fleet-agent-glyph--claude {
  color: #d97757;
}

.dsh-fleet-agent-glyph--codex {
  color: var(--dsw-alias-state-success-primary, var(--fleet-c-success));
}

.dsh-fleet-agent-glyph--pi {
  color: var(--dsw-alias-chart-messages, #0ea5e9);
}

.dsh-fleet-agent-glyph--opencode {
  color: var(--dsw-alias-chart-system, #6366f1);
}

.dsh-fleet-agent-glyph--bot {
  color: var(--dsw-alias-chart-tools, #8b5cf6);
}

.dsh-fleet-agent-glyph--default {
  color: var(--fleet-text-2);
}

.dsh-fleet-agent-glyph--remote {
  overflow: visible;
}

/* Adaptive TUI Engine V5 */
.dsh-fleet-tui-shell {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1 1 auto;
  min-height: 0;
}

.dsh-fleet-tui-viewport {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
}

.dsh-fleet-tui-modes {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: var(--fleet-bg-subtle);
  border: 0.5px solid var(--fleet-border);
}

.dsh-fleet-tui-mode-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease-out, color 120ms ease-out;
}

.dsh-fleet-tui-mode-btn:hover:not(.dsh-fleet-tui-mode-btn--active) {
  color: var(--fleet-text);
}

.dsh-fleet-tui-mode-btn--active {
  background: var(--fleet-bg);
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  box-shadow: 0 0.5px 2px rgba(0, 0, 0, 0.08);
}

.dsh-fleet-screen-pre--fit {
  font-size: var(--tui-font-size, 12px);
  line-height: var(--tui-line-height, 1.45);
  overflow-x: hidden;
  white-space: pre;
}

.dsh-fleet-screen-pre--fit-clipped {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overflow-x: hidden;
}

.dsh-fleet-screen-pre--reflow {
  font-size: var(--tui-font-size, 12.5px);
  line-height: var(--tui-line-height, 1.55);
  white-space: pre-wrap;
  word-break: break-word;
  overflow-x: hidden;
}

.dsh-fleet-screen-pre--native {
  font-size: var(--tui-font-size, 12px);
  line-height: var(--tui-line-height, 1.48);
  white-space: pre;
  overflow-x: auto;
}

.dsh-fleet-tui-scroll-pill {
  position: absolute;
  left: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  z-index: 15;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 0.5px solid var(--fleet-border-strong);
  background: var(--dsw-specific-menu, var(--fleet-bg));
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  color: var(--fleet-text);
  font-size: 11.5px;
  font-weight: 520;
  cursor: pointer;
  box-shadow: var(--dsw-elevation-prominent, 0 6px 18px rgba(0, 0, 0, 0.14));
  transition: background 120ms ease-out, border-color 120ms ease-out;
}

.dsh-fleet-tui-scroll-pill:hover {
  border-color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

/* Composer V5: Slash Palette, File Path Ranking, 2-Step Armed Chip, Paste Folding & Stop Button */
.dsh-fleet-slash-menu {
  max-width: 420px;
}

.dsh-fleet-mention-file-dir {
  color: var(--fleet-text-3);
  font-weight: 400;
}

.dsh-fleet-mention-file-name {
  color: var(--fleet-text);
  font-weight: 580;
}

.dsh-fleet-mention-mod-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked));
  flex-shrink: 0;
}

.dsh-fleet-composer-chip-tag--armed {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 14%, transparent);
  color: var(--dsw-alias-state-error-primary, var(--fleet-c-error));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 48%, transparent);
}

.dsh-fleet-composer-chip-tag--paste {
  background: color-mix(in srgb, var(--dsw-alias-chart-system, #5856d6) 11%, transparent);
  color: var(--dsw-alias-chart-system, #5856d6);
}

.dsh-fleet-composer-chip-toggle {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.dsh-fleet-paste-preview {
  margin: 0 12px;
  border-radius: 10px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  overflow: hidden;
}

.dsh-fleet-paste-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 10px;
  border-bottom: 0.5px solid var(--fleet-border);
  font-size: 11px;
  color: var(--fleet-text-3);
}

.dsh-fleet-paste-preview-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dsh-fleet-paste-preview-body {
  margin: 0;
  padding: 8px 10px;
  max-height: 150px;
  overflow: auto;
  font-family: var(--fleet-mono);
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--fleet-text-2);
  white-space: pre-wrap;
  word-break: break-word;
}

.dsh-fleet-stop-circle {
  display: grid;
  place-items: center;
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 40%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 11%, transparent);
  color: var(--dsw-alias-state-error-primary, var(--fleet-c-error));
  cursor: pointer;
  transition: background 120ms ease-out, border-color 120ms ease-out;
}

.dsh-fleet-stop-circle:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 18%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 60%, transparent);
}

.dsh-fleet-stop-circle:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* DSH-Native Bottom Telemetry Dock & Floating Notice Strip */
.dsh-fleet-notice-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  max-width: 780px;
  min-height: 28px;
  margin: 0 auto;
  padding: 4px 10px;
  border-radius: 9px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  color: var(--fleet-text);
  font-size: 11.5px;
  line-height: 1.35;
}

.dsh-fleet-stage--compact .dsh-fleet-notice-strip,
.dsh-fleet-stage--compact .dsh-fleet-dock {
  max-width: none;
}

.dsh-fleet-notice-strip--info {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 28%, var(--fleet-border));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 7%, var(--fleet-bg));
}

.dsh-fleet-notice-strip--warn {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked)) 36%, var(--fleet-border));
  background: color-mix(in srgb, var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked)) 9%, var(--fleet-bg));
}

.dsh-fleet-notice-strip--error {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 38%, var(--fleet-border));
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 9%, var(--fleet-bg));
}

.dsh-fleet-notice-strip--success {
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--fleet-c-success)) 36%, var(--fleet-border));
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--fleet-c-success)) 8%, var(--fleet-bg));
}

.dsh-fleet-notice-icon {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  color: var(--fleet-text-2);
}

.dsh-fleet-notice-strip--warn .dsh-fleet-notice-icon {
  color: var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked));
}

.dsh-fleet-notice-strip--error .dsh-fleet-notice-icon {
  color: var(--dsw-alias-state-error-primary, var(--fleet-c-error));
}

.dsh-fleet-notice-strip--success .dsh-fleet-notice-icon {
  color: var(--dsw-alias-state-success-primary, var(--fleet-c-success));
}

.dsh-fleet-notice-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-notice-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.dsh-fleet-notice-action {
  padding: 2px 8px;
  border-radius: 6px;
  border: 0.5px solid var(--fleet-border-strong);
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-size: 11px;
  font-weight: 520;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease-out, border-color 120ms ease-out;
}

.dsh-fleet-notice-action:hover {
  background: var(--fleet-bg-hover);
  border-color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

.dsh-fleet-notice-dismiss {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--fleet-text-3);
  cursor: pointer;
}

.dsh-fleet-notice-dismiss:hover {
  background: var(--fleet-bg-hover);
  color: var(--fleet-text);
}

.dsh-fleet-dock {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  max-width: 780px;
  min-height: 24px;
  margin: 0 auto;
  padding: 0 4px;
  flex-wrap: wrap;
}

.dsh-fleet-dock-left,
.dsh-fleet-dock-right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  min-width: 0;
}

.dsh-fleet-dock-item {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.dsh-fleet-dock-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--fleet-text-3);
  font-size: 11.5px;
  font-weight: 480;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease-out, color 120ms ease-out;
}

.dsh-fleet-dock-pill:hover:not(:disabled) {
  background: var(--fleet-bg-hover);
  color: var(--fleet-text);
}

.dsh-fleet-dock-pill--active {
  background: var(--fleet-bg-hover);
  color: var(--fleet-text);
}

.dsh-fleet-dock-pill--warn {
  color: var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked));
}

.dsh-fleet-dock-pill--danger {
  color: var(--dsw-alias-state-error-primary, var(--fleet-c-error));
}

.dsh-fleet-dock-pill--machine {
  color: var(--dsw-alias-chart-system, #5856d6);
}

.dsh-fleet-dock-pill:disabled {
  cursor: default;
  opacity: 0.78;
}

.dsh-fleet-dock-popover {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  z-index: 85;
  min-width: 220px;
  padding: 10px 12px;
  border: 0;
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-specific-menu, var(--fleet-menu-bg));
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  color: var(--fleet-text);
  box-shadow: var(--dsw-elevation-prominent, 0 0 0 0.5px rgba(0, 0, 0, 0.1), 0 10px 28px rgba(0, 0, 0, 0.14));
  display: flex;
  flex-direction: column;
  gap: 8px;
  animation: dsh-fleet-pop-in 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-dock-popover--context {
  min-width: 268px;
}

.dsh-fleet-dock-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}

.dsh-fleet-dock-badge {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 560;
  color: var(--dsw-alias-state-success-primary, var(--fleet-c-success));
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--fleet-c-success)) 12%, transparent);
}

.dsh-fleet-dock-sub {
  font-size: 11px;
  color: var(--fleet-text-3);
}

.dsh-fleet-dock-kv {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 4px 12px;
  font-size: 11.5px;
  color: var(--fleet-text-2);
}

.dsh-fleet-dock-kv-strong {
  padding-top: 4px;
  border-top: 0.5px solid var(--fleet-border);
  font-weight: 580;
  color: var(--fleet-text);
}

.dsh-fleet-context-ring {
  flex-shrink: 0;
  display: block;
}

.dsh-fleet-context-bar {
  display: flex;
  height: 7px;
  width: 100%;
  border-radius: 999px;
  overflow: hidden;
  background: var(--fleet-bg-subtle);
  gap: 1px;
}

.dsh-fleet-context-seg {
  display: block;
  height: 100%;
  min-width: 2px;
}

.dsh-fleet-context-legend {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  color: var(--fleet-text-2);
}

.dsh-fleet-context-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dsh-fleet-context-swatch {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  flex-shrink: 0;
}

.dsh-fleet-context-warn {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 8px;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--fleet-text);
  background: color-mix(in srgb, var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked)) 10%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked)) 32%, transparent);
}

/* Official DSH Plugin Center Config & Detail Badge */
.dsh-fleet-plugin-config {
  height: auto;
  overflow: visible;
  background: transparent;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px 0 8px;
}

.dsh-fleet-cfg-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 12px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-card);
}

.dsh-fleet-cfg-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.dsh-fleet-cfg-card-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  color: var(--fleet-text);
}

.dsh-fleet-cfg-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.dsh-fleet-cfg-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--fleet-text-2);
}

.dsh-fleet-cfg-launch {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.dsh-fleet-cfg-launch-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.dsh-fleet-cfg-launch-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 14px;
}

.dsh-fleet-cfg-stats {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--fleet-text-3);
}

.dsh-fleet-cfg-feedback {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  border-radius: 9px;
  border: 0.5px solid var(--fleet-border);
  font-size: 12px;
}

.dsh-fleet-cfg-feedback--info {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 8%, var(--fleet-bg));
}

.dsh-fleet-cfg-feedback--success {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--fleet-c-success)) 9%, var(--fleet-bg));
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--fleet-c-success)) 32%, var(--fleet-border));
}

.dsh-fleet-cfg-feedback--error {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 9%, var(--fleet-bg));
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 35%, var(--fleet-border));
}

.dsh-fleet-cfg-guards {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-top: 2px;
}

.dsh-fleet-cfg-guard-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--fleet-text-2);
}

.dsh-fleet-cfg-guard-item code {
  font-family: var(--fleet-mono);
  font-size: 11px;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--fleet-bg-subtle);
}

.dsh-fleet-cfg-add-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
}

.dsh-fleet-cfg-add-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

@media (max-width: 720px) {
  .dsh-fleet-cfg-add-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.dsh-fleet-cfg-add-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.dsh-fleet-cfg-empty {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 12px;
  border-radius: 9px;
  border: 0.5px dashed var(--fleet-border);
  font-size: 12px;
  color: var(--fleet-text-3);
}

.dsh-fleet-cfg-machine-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dsh-fleet-cfg-machine-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 9px 11px;
  border-radius: 9px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
}

.dsh-fleet-cfg-machine-info {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1 1 220px;
}

.dsh-fleet-cfg-machine-head {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.dsh-fleet-cfg-machine-label {
  font-size: 12.5px;
  font-weight: 590;
  color: var(--fleet-text);
}

.dsh-fleet-cfg-machine-target {
  font-family: var(--fleet-mono);
  font-size: 11px;
  color: var(--fleet-text-3);
}

.dsh-fleet-cfg-machine-lat {
  font-size: 11px;
  color: var(--fleet-text-3);
}

.dsh-fleet-cfg-machine-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--fleet-text-2);
}

.dsh-fleet-cfg-machine-err {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--dsw-alias-state-error-primary, var(--fleet-c-error));
}

.dsh-fleet-cfg-machine-controls {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.dsh-fleet-cfg-switch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--fleet-text-2);
  cursor: pointer;
  user-select: none;
}

.dsh-fleet-cfg-switch input[type="checkbox"] {
  accent-color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  margin: 0;
}

.dsh-fleet-cfg-bot-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.dsh-fleet-cfg-bot-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  font-size: 12px;
}

.dsh-fleet-cfg-bot-status {
  margin-left: auto;
  font-size: 11px;
  color: var(--fleet-text-3);
}

/* Rendered outside .dsh-fleet-root inside DSH Plugin Detail Header */
.dsh-fleet-plugin-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 540;
  line-height: 1.4;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
  background: var(--dsw-alias-bg-layer-1, #f7f8fa);
  color: var(--dsw-alias-label-secondary, #515154);
  white-space: nowrap;
}

.dsh-fleet-plugin-badge--online {
  color: var(--dsw-alias-state-success-primary, #30d158);
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #30d158) 36%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #30d158) 10%, transparent);
}

.dsh-fleet-plugin-badge--warn {
  color: var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, #ff9f0a));
  border-color: color-mix(in srgb, var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, #ff9f0a)) 40%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, #ff9f0a)) 11%, transparent);
}

.dsh-fleet-plugin-badge--idle {
  color: var(--dsw-alias-label-tertiary, #86868b);
}

/* V5 Zero-Dependency Chart Suite, MonitorView & TopologyView Polish */
.dsh-fleet-chart-tooltip {
  position: absolute;
  pointer-events: none;
  z-index: 40;
  padding: 6px 9px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-border-strong);
  background: var(--dsw-specific-menu, var(--fleet-menu-bg));
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  color: var(--fleet-text);
  font-size: 11px;
  line-height: 1.45;
  box-shadow: var(--dsw-elevation-prominent, 0 6px 18px rgba(0, 0, 0, 0.12));
  white-space: nowrap;
}

.dsh-fleet-chart-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 84px;
  padding: 14px 12px;
  font-size: 12px;
  color: var(--fleet-text-3);
  text-align: center;
}

.dsh-fleet-chart-donut,
.dsh-fleet-chart-donut-ring,
.dsh-fleet-chart-donut-center,
.dsh-fleet-chart-donut-legend,
.dsh-fleet-chart-area,
.dsh-fleet-chart-area-legend,
.dsh-fleet-chart-tokens,
.dsh-fleet-chart-tokens-legend,
.dsh-fleet-chart-machines,
.dsh-fleet-chart-gate-strip,
.dsh-fleet-chart-swimlane,
.dsh-fleet-chart-swimlane-axis {
  min-width: 0;
}

.dsh-fleet-chart-legend-row,
.dsh-fleet-chart-token-row,
.dsh-fleet-chart-machine-row,
.dsh-fleet-chart-swimlane-row {
  transition: background 120ms ease-out, border-color 120ms ease-out;
}

.dsh-fleet-chart-legend-row:hover,
.dsh-fleet-chart-token-row:hover,
.dsh-fleet-chart-token-row--hover,
.dsh-fleet-chart-machine-row:hover,
.dsh-fleet-chart-swimlane-row:hover {
  background: var(--fleet-bg-hover);
}

.dsh-fleet-chart-legend-row--active,
.dsh-fleet-chart-machine-row--active {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 10%, transparent);
}

.dsh-fleet-chart-swimlane-row--blocked {
  background: color-mix(in srgb, var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked)) 6%, transparent);
}

.dsh-fleet-chart-cache-pill {
  font-variant-numeric: tabular-nums;
}

.dsh-fleet-chart-cache-pill--high {
  color: var(--dsw-alias-state-success-primary, var(--fleet-c-success));
}

.dsh-fleet-chart-cache-pill--mid {
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

.dsh-fleet-chart-cache-pill--low {
  color: var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked));
}

.dsh-fleet-chart-cache-pill--neutral {
  color: var(--fleet-text-3);
}

.dsh-fleet-chart-sla-badge {
  font-variant-numeric: tabular-nums;
}

.dsh-fleet-chart-sla-badge--warn {
  color: var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked));
}

.dsh-fleet-monitor {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.dsh-fleet-monitor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.dsh-fleet-monitor-card {
  transition: border-color 140ms ease-out;
}

.dsh-fleet-monitor-card:hover {
  border-color: var(--fleet-border-strong);
}

.dsh-fleet-monitor-grid-hero,
.dsh-fleet-monitor-grid-split {
  min-width: 0;
}

@media (max-width: 780px) {
  .dsh-fleet-monitor-grid-hero,
  .dsh-fleet-monitor-grid-split {
    grid-template-columns: minmax(0, 1fr) !important;
  }
}

.dsh-fleet-monitor-filter-chip {
  transition: background 120ms ease-out, border-color 120ms ease-out;
}

.dsh-fleet-monitor-filter-chip:hover {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 16%, transparent);
}

.dsh-fleet-monitor-events {
  scrollbar-color: var(--dsh-scrollbar-thumb, rgba(128, 128, 128, 0.3)) transparent;
}

.dsh-fleet-monitor-event-row {
  transition: background 120ms ease-out;
}

.dsh-fleet-monitor-event-row:hover:not(:disabled) {
  background: var(--fleet-bg-hover) !important;
}

.dsh-fleet-topology,
.dsh-fleet-topology-head,
.dsh-fleet-topology-machines,
.dsh-fleet-topology-canvas {
  min-width: 0;
}

.dsh-fleet-topology-ws,
.dsh-fleet-topology-node,
.dsh-fleet-topology-gate,
.dsh-fleet-topology-host-pill {
  transition: border-color 140ms ease-out, background 140ms ease-out;
}

.dsh-fleet-topology-ws:hover,
.dsh-fleet-topology-node:hover,
.dsh-fleet-topology-gate:hover {
  border-color: var(--fleet-border-strong);
}

.dsh-fleet-topology-ws--active,
.dsh-fleet-topology-node--selected {
  border-color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

.dsh-fleet-topology-host-group,
.dsh-fleet-topology-host-head {
  min-width: 0;
}

.dsh-fleet-topology-host-group--remote,
.dsh-fleet-topology-node--remote {
  border-color: color-mix(in srgb, var(--dsw-alias-chart-system, #5856d6) 28%, var(--fleet-border));
}

/* Subtle DSH scrollbar polish */
.dsh-fleet-roster-list,
.dsh-fleet-stage-scroll,
.dsh-fleet-inspector,
.dsh-fleet-page-scroll,
.dsh-fleet-screen-pre {
  scrollbar-width: thin;
  scrollbar-color: var(--dsh-scrollbar-thumb, rgba(128, 128, 128, 0.28)) transparent;
}

/* Restrained macOS Pop-in Micro-Animation */
@keyframes dsh-fleet-pop-in {
  from {
    opacity: 0;
    transform: translateY(4px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.dsh-fleet-popover,
.dsh-fleet-more-menu,
.dsh-fleet-bot-drawer,
.dsh-fleet-spawn-drawer,
.dsh-fleet-machines-drawer,
.dsh-fleet-dock-popover,
.dsh-fleet-handoff-composer {
  animation: dsh-fleet-pop-in 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

/* =====================================================================
   V6 Design System: xterm/PTY, MenuView/PopupSelectView/RiskConfirmation,
   GitLens Pro Diff, 3-Layer Guardrails & CI/CD, Hover Cards, 4-Lens
   Structure Views, 12 Charts, Command Palette, Context Menu & Split Compare
   ===================================================================== */

/* ---- V6 Roster Segmented Mode & Tree View ---- */
.dsh-fleet-roster-mode-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dsh-fleet-segmented,
.dsh-fleet-lens-switcher {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  border: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-l2, var(--fleet-bg-subtle));
}

.dsh-fleet-roster-segmented {
  flex: 0 0 auto;
}

.dsh-fleet-segmented-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.4;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease-out, color 120ms ease-out, box-shadow 120ms ease-out;
}

.dsh-fleet-segmented-btn:hover:not(.dsh-fleet-segmented-btn--active) {
  color: var(--dsw-alias-label-primary, var(--fleet-text));
  background: var(--dsw-alias-interactive-bg-hover, var(--fleet-bg-hover));
}

.dsh-fleet-segmented-btn--active {
  background: var(--dsw-alias-bg-base, var(--fleet-bg));
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  font-weight: 580;
  box-shadow: 0 0.5px 2px rgba(0, 0, 0, 0.08);
}

.dsh-fleet-roster-tree {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px 2px;
}

.dsh-fleet-roster-tree-host {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dsh-fleet-roster-tree-ws {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-left: 10px;
  margin-left: 6px;
  border-left: 1px solid var(--dsw-alias-border-l1, var(--fleet-border));
}

.dsh-fleet-roster-tree-tab {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-left: 4px;
}

.dsh-fleet-roster-tree-tab-label {
  font-size: 10.5px;
  font-weight: 540;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
  padding: 2px 6px;
}

.dsh-fleet-roster-tree-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  padding: 4px 7px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
  font-size: 11.5px;
  cursor: pointer;
  text-align: left;
  transition: background 120ms ease-out, color 120ms ease-out;
}

.dsh-fleet-roster-tree-toggle:hover {
  background: var(--dsw-alias-interactive-bg-hover, var(--fleet-bg-hover));
  color: var(--dsw-alias-label-primary, var(--fleet-text));
}

.dsh-fleet-roster-tree-toggle--host {
  font-weight: 580;
  color: var(--dsw-alias-label-primary, var(--fleet-text));
}

.dsh-fleet-roster-tree-toggle--ws {
  font-weight: 520;
}

.dsh-fleet-roster-tree-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---- V6 Split Compare Dual-Stage Workbench ---- */
.dsh-fleet-split-compare {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.dsh-fleet-split-compare-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.dsh-fleet-split-compare-pane--secondary {
  border-left: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
}

.dsh-fleet-split-compare-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-layer-1, var(--fleet-bg-elev));
  flex-shrink: 0;
}

.dsh-fleet-split-compare-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 560;
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
  white-space: nowrap;
}

.dsh-fleet-split-compare-bar .dsh-fleet-select {
  flex: 1 1 auto;
  min-width: 0;
}

@media (max-width: 960px) {
  .dsh-fleet-split-compare {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
  }
  .dsh-fleet-split-compare-pane--secondary {
    border-left: none;
    border-top: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  }
}

/* ---- V6 DSH Right-Click Context Menu ---- */
.dsh-fleet-context-menu {
  position: fixed;
  z-index: 1200;
  min-width: 204px;
  max-width: 260px;
  padding: 5px;
  border-radius: var(--dsw-radius-lg, 11px);
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.14));
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-base, #ffffff));
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  color: var(--dsw-alias-label-primary, #1d1d1f);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.16), 0 0 0 0.5px rgba(0, 0, 0, 0.08));
  display: flex;
  flex-direction: column;
  gap: 2px;
  animation: dsh-fleet-pop-in 120ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-context-menu-head {
  padding: 4px 8px 5px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
  margin-bottom: 2px;
}

.dsh-fleet-context-menu-title {
  display: block;
  font-size: 11px;
  font-weight: 600;
  color: var(--dsw-alias-label-tertiary, #86868b);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-context-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-primary, #1d1d1f);
  font-size: 12px;
  font-weight: 480;
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
  transition: background 100ms ease-out, color 100ms ease-out;
}

.dsh-fleet-context-menu-item:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
}

.dsh-fleet-context-menu-item:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.dsh-fleet-context-menu-item--danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #ff453a) 12%, transparent);
  color: var(--dsw-alias-state-error-primary, #ff453a);
}

.dsh-fleet-context-menu-sep {
  height: 0.5px;
  margin: 3px 6px;
  background: var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
}

/* ---- V6 xterm.js v6 Terminal & PTY Status ---- */
.dsh-fleet-xterm-root {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 220px;
  border-radius: 10px;
  border: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-base, var(--fleet-bg));
  overflow: hidden;
}

.dsh-fleet-xterm-root--herdr {
  background: var(--dsw-alias-bg-base, var(--fleet-bg));
}

.dsh-fleet-xterm-root--pty {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 28%, var(--fleet-border));
}

.dsh-fleet-xterm-screen {
  flex: 1 1 auto;
  min-height: 180px;
  width: 100%;
  padding: 6px 8px;
  overflow: hidden;
}

.dsh-fleet-xterm-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px;
  font-size: 11.5px;
  line-height: 1.35;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1, var(--fleet-border));
  background: var(--dsw-alias-bg-layer-1, var(--fleet-bg-elev));
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
  flex-shrink: 0;
}

.dsh-fleet-xterm-status-lead {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dsh-fleet-xterm-status--connecting {
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 7%, var(--fleet-bg));
}

.dsh-fleet-xterm-status--disconnected,
.dsh-fleet-xterm-status--exited {
  color: var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked));
  background: color-mix(in srgb, var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked)) 8%, var(--fleet-bg));
}

.dsh-fleet-xterm-status--error {
  color: var(--dsw-alias-state-error-primary, var(--fleet-c-error));
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 8%, var(--fleet-bg));
}

.dsh-fleet-xterm-status--readonly,
.dsh-fleet-xterm-status--fixture {
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
}

.dsh-fleet-tui-host-select {
  max-width: 150px;
  height: 24px;
  padding: 0 7px;
  border-radius: 6px;
  border: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-base, var(--fleet-bg));
  color: var(--dsw-alias-label-primary, var(--fleet-text));
  font-size: 11px;
}

.dsh-fleet-tui-official-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
}

.dsh-fleet-tui-official-btn:hover {
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

/* ---- V6 1:1 DSH MenuView, PopupSelectView & RiskConfirmation ---- */
@keyframes dsh-fleet-skeleton-pulse {
  0%, 100% { opacity: 0.48; }
  50% { opacity: 0.92; }
}

.dsh-fleet-menu-surface {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 8px);
  z-index: 95;
  width: 100%;
  max-width: 440px;
  border-radius: var(--dsw-radius-lg, 12px);
  border: 0.5px solid var(--dsw-alias-border-l3, var(--fleet-border-strong));
  background: var(--dsw-specific-menu, var(--fleet-menu-bg));
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  color: var(--dsw-alias-label-primary, var(--fleet-text));
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.14));
  overflow: hidden;
  display: flex;
  flex-direction: column;
  animation: dsh-fleet-pop-in 120ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-menu-surface[data-overflow-below="true"]::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 22px;
  pointer-events: none;
  background: linear-gradient(to bottom, transparent, var(--dsw-specific-menu, var(--fleet-menu-bg)));
}

.dsh-fleet-menu-crumbs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1, var(--fleet-border));
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
  flex-shrink: 0;
}

.dsh-fleet-menu-crumb {
  border: none;
  background: transparent;
  padding: 1px 4px;
  border-radius: 4px;
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
  font-size: 11px;
  cursor: pointer;
}

.dsh-fleet-menu-crumb:hover {
  background: var(--dsw-alias-interactive-bg-hover, var(--fleet-bg-hover));
  color: var(--dsw-alias-label-primary, var(--fleet-text));
}

.dsh-fleet-menu-crumb--current {
  color: var(--dsw-alias-label-primary, var(--fleet-text));
  font-weight: 580;
  cursor: default;
}

.dsh-fleet-menu-crumb-sep {
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
  user-select: none;
}

.dsh-fleet-menu-viewport {
  overflow-y: auto;
  padding: 4px;
  scrollbar-width: thin;
}

.dsh-fleet-menu-section-title {
  padding: 5px 8px 3px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
  user-select: none;
}

.dsh-fleet-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 5px 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary, var(--fleet-text));
  font-size: 12.5px;
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
  transition: background 90ms ease-out;
}

.dsh-fleet-menu-item:hover,
.dsh-fleet-menu-item--active {
  background: var(--dsw-alias-interactive-bg-hover, var(--fleet-bg-hover));
}

.dsh-fleet-menu-item-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
}

.dsh-fleet-menu-item-name {
  font-weight: 540;
  color: var(--dsw-alias-label-primary, var(--fleet-text));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-menu-item-alias {
  font-family: var(--fleet-mono);
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
  flex-shrink: 0;
}

.dsh-fleet-menu-item-desc {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-menu-trailing {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
  flex-shrink: 0;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
}

.dsh-fleet-menu-drill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 5px;
  border-radius: 5px;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
}

.dsh-fleet-menu-drill-text {
  font-size: 10.5px;
}

.dsh-fleet-menu-drill-key {
  font-family: var(--fleet-mono);
  font-size: 10px;
  padding: 0 4px;
  border-radius: 4px;
  border: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-l2, var(--fleet-bg-subtle));
}

.dsh-fleet-menu-skeleton-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
  padding: 5px 10px;
}

.dsh-fleet-menu-skeleton-bar {
  height: 11px;
  border-radius: 5px;
  background: var(--dsw-alias-bg-skeleton, var(--fleet-bg-subtle));
  animation: dsh-fleet-skeleton-pulse 1.3s ease-in-out infinite;
}

.dsh-fleet-popup-card {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 8px);
  z-index: 96;
  width: 100%;
  max-width: 440px;
  border-radius: var(--dsw-radius-lg, 12px);
  border: 0.5px solid var(--dsw-alias-border-l3, var(--fleet-border-strong));
  background: var(--dsw-specific-menu, var(--fleet-menu-bg));
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  color: var(--dsw-alias-label-primary, var(--fleet-text));
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.14));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: dsh-fleet-pop-in 120ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-popup-search {
  width: 100%;
  padding: 8px 11px;
  border: none;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1, var(--fleet-border));
  background: transparent;
  color: var(--dsw-alias-label-primary, var(--fleet-text));
  font-size: 12.5px;
  outline: none;
}

.dsh-fleet-popup-status {
  padding: 5px 11px;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
  border-bottom: 0.5px solid var(--dsw-alias-border-l1, var(--fleet-border));
}

.dsh-fleet-popup-viewport {
  overflow-y: auto;
  padding: 4px;
  scrollbar-width: thin;
}

.dsh-fleet-popup-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin-bottom: 4px;
}

.dsh-fleet-popup-group-label {
  padding: 4px 8px 2px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
}

.dsh-fleet-popup-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 32px;
  padding: 5px 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-primary, var(--fleet-text));
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.dsh-fleet-popup-row:hover,
.dsh-fleet-popup-row--active {
  background: var(--dsw-alias-interactive-bg-hover, var(--fleet-bg-hover));
}

.dsh-fleet-popup-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.dsh-fleet-popup-label-text {
  font-weight: 530;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-popup-badge {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  background: var(--dsw-alias-bg-l2, var(--fleet-bg-subtle));
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
  flex-shrink: 0;
}

.dsh-fleet-popup-detail {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 160px;
}

.dsh-fleet-popup-check {
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  flex-shrink: 0;
}

.dsh-fleet-risk-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1300;
  display: grid;
  place-items: center;
  padding: 16px;
  background: rgba(0, 0, 0, 0.36);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
}

.dsh-fleet-risk-dialog,
.dsh-fleet-risk-modal {
  width: min(440px, 100%);
  padding: 16px 18px;
  border-radius: var(--dsw-radius-lg, 14px);
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.14));
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-base, #ffffff));
  color: var(--dsw-alias-label-primary, #1d1d1f);
  box-shadow: var(--dsw-elevation-prominent, 0 18px 46px rgba(0, 0, 0, 0.24));
  display: flex;
  flex-direction: column;
  gap: 12px;
  animation: dsh-fleet-pop-in 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-risk-head {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-state-error-primary, #ff453a);
}

.dsh-fleet-risk-title {
  margin: 0;
  font-size: 14px;
  font-weight: 620;
  color: var(--dsw-alias-label-primary, #1d1d1f);
}

.dsh-fleet-risk-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary, #515154);
}

.dsh-fleet-risk-ack {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--dsw-alias-state-warning-primary, #ff9f0a) 10%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-warning-primary, #ff9f0a) 32%, transparent);
  font-size: 12px;
  color: var(--dsw-alias-label-primary, #1d1d1f);
  cursor: pointer;
}

.dsh-fleet-risk-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

/* ---- V6 Hover Summary Cards (Portal on document.body) ---- */
.dsh-fleet-hover-anchor {
  display: block;
  min-width: 0;
}

.dsh-fleet-hover-card {
  position: fixed;
  z-index: 1150;
  width: 320px;
  max-width: calc(100vw - 24px);
  padding: 12px 13px;
  border-radius: var(--dsw-radius-lg, 12px);
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.14));
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-base, #ffffff));
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  color: var(--dsw-alias-label-primary, #1d1d1f);
  box-shadow: var(--dsw-elevation-prominent, 0 14px 36px rgba(0, 0, 0, 0.18));
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
  line-height: 1.45;
  animation: dsh-fleet-pop-in 120ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-hover-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dsh-fleet-hover-card-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary, #1d1d1f);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-hover-card-status {
  font-size: 10.5px;
  font-weight: 560;
  flex-shrink: 0;
}

.dsh-fleet-hover-card-brief {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #515154);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.dsh-fleet-hover-card-brief--empty {
  color: var(--dsw-alias-label-tertiary, #86868b);
  font-style: italic;
}

.dsh-fleet-hover-card-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.dsh-fleet-hover-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border-radius: 6px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
  background: var(--dsw-alias-bg-l2, #f1f3f5);
  color: var(--dsw-alias-label-secondary, #515154);
  font-size: 10.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.dsh-fleet-hover-card-metrics {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, #86868b);
  font-variant-numeric: tabular-nums;
}

.dsh-fleet-hover-card-actions-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-top: 6px;
  border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
}

.dsh-fleet-hover-card-action-item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, #515154);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-hover-card-gate {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}

.dsh-fleet-hover-card-footer {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 6px;
  border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
}

/* ---- V6 4-Lens Structure Views & Upgraded Topology ---- */
.dsh-fleet-structure-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 28px 16px;
  border-radius: 11px;
  border: 0.5px dashed var(--dsw-alias-border-l2, var(--fleet-border));
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
  font-size: 12px;
  text-align: center;
}

.dsh-fleet-topology-node-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary, var(--fleet-text));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-topology-node-brief {
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.dsh-fleet-worktree-tree,
.dsh-fleet-wt-repo,
.dsh-fleet-wt-repo-head,
.dsh-fleet-wt-branches,
.dsh-fleet-wt-agents,
.dsh-fleet-spatial-blueprint,
.dsh-fleet-blueprint-ws,
.dsh-fleet-host-tree {
  min-width: 0;
}

.dsh-fleet-wt-collapse-btn:hover {
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

.dsh-fleet-tree-trunk,
.dsh-fleet-tree-branch-tick {
  pointer-events: none;
}

.dsh-fleet-wt-branch-node {
  transition: border-color 140ms ease-out;
}

.dsh-fleet-wt-branch-node:hover {
  border-color: var(--dsw-alias-border-l3, var(--fleet-border-strong));
}

.dsh-fleet-wt-branch-node--main {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 28%, var(--fleet-border));
}

.dsh-fleet-wt-branch-head {
  min-width: 0;
}

.dsh-fleet-wt-pane-row {
  transition: background 120ms ease-out, border-color 120ms ease-out;
}

.dsh-fleet-wt-pane-row:hover {
  background: var(--dsw-alias-interactive-bg-hover, var(--fleet-bg-hover));
  border-color: var(--dsw-alias-border-l3, var(--fleet-border-strong));
}

.dsh-fleet-wt-pane-row--selected {
  border-color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 8%, var(--fleet-bg));
}

.dsh-fleet-blueprint-ws-head {
  min-width: 0;
}

.dsh-fleet-blueprint-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
}

.dsh-fleet-blueprint-tab-card {
  transition: border-color 140ms ease-out;
}

.dsh-fleet-blueprint-tab-card:hover {
  border-color: var(--dsw-alias-border-l3, var(--fleet-border-strong));
}

.dsh-fleet-blueprint-canvas {
  position: relative;
  overflow: hidden;
  border-radius: 8px;
  background: var(--dsw-alias-bg-l2, var(--fleet-bg-subtle));
}

.dsh-fleet-blueprint-split {
  pointer-events: none;
  background: var(--dsw-alias-border-l2, var(--fleet-border-strong));
}

.dsh-fleet-blueprint-cell {
  transition: border-color 120ms ease-out, background 120ms ease-out;
}

.dsh-fleet-blueprint-cell:hover {
  border-color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

.dsh-fleet-blueprint-cell--agent {
  background: var(--dsw-alias-bg-base, var(--fleet-bg));
}

.dsh-fleet-blueprint-cell--shell {
  background: var(--dsw-alias-bg-layer-1, var(--fleet-bg-elev));
  opacity: 0.85;
}

.dsh-fleet-blueprint-cell--selected,
.dsh-fleet-blueprint-cell--focused {
  border-color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  box-shadow: inset 0 0 0 1px var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

.dsh-fleet-blueprint-zoom-btn {
  opacity: 0.78;
  transition: opacity 120ms ease-out;
}

.dsh-fleet-blueprint-zoom-btn:hover {
  opacity: 1;
}

.dsh-fleet-host-tree-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dsh-fleet-tier-host,
.dsh-fleet-tier-ws,
.dsh-fleet-tier-tab {
  min-width: 0;
}

.dsh-fleet-tier-host--remote {
  border-color: color-mix(in srgb, var(--dsw-alias-chart-system, #5856d6) 28%, var(--fleet-border));
}

.dsh-fleet-tier-row {
  transition: background 120ms ease-out;
}

.dsh-fleet-tier-row:hover {
  background: var(--dsw-alias-interactive-bg-hover, var(--fleet-bg-hover));
}

.dsh-fleet-tier-row--host {
  font-weight: 600;
}

.dsh-fleet-tier-row--ws {
  font-weight: 540;
}

.dsh-fleet-tier-row--tab {
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
}

.dsh-fleet-tier-pane {
  transition: background 120ms ease-out, border-color 120ms ease-out;
}

.dsh-fleet-tier-pane:hover {
  background: var(--dsw-alias-interactive-bg-hover, var(--fleet-bg-hover));
}

.dsh-fleet-tier-pane--selected {
  border-color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 9%, var(--fleet-bg));
}

/* ---- V6 12-Chart Mission Control Suite ---- */
.dsh-fleet-monitor-sections {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px;
  border-radius: 8px;
  border: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-l2, var(--fleet-bg-subtle));
  flex-wrap: wrap;
}

.dsh-fleet-monitor-section-pill {
  padding: 4px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 120ms ease-out, color 120ms ease-out;
}

.dsh-fleet-monitor-section-pill:hover:not(.dsh-fleet-monitor-section-pill--active) {
  color: var(--dsw-alias-label-primary, var(--fleet-text));
}

.dsh-fleet-monitor-section-pill--active {
  background: var(--dsw-alias-bg-base, var(--fleet-bg));
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  font-weight: 580;
  box-shadow: 0 0.5px 2px rgba(0, 0, 0, 0.08);
}

.dsh-fleet-chart-sankey,
.dsh-fleet-chart-radar,
.dsh-fleet-chart-heatmap,
.dsh-fleet-chart-treemap,
.dsh-fleet-chart-latency,
.dsh-fleet-chart-context-matrix {
  position: relative;
  min-width: 0;
  width: 100%;
}

/* ---- V6 ⌘K Command Palette (Portal on document.body) ---- */
.dsh-fleet-palette-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1250;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: min(14vh, 110px) 16px 24px;
  background: rgba(0, 0, 0, 0.34);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
}

.dsh-fleet-palette-surface {
  width: min(600px, 100%);
  max-height: min(72vh, 540px);
  border-radius: var(--dsw-radius-lg, 14px);
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.14));
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-base, #ffffff));
  backdrop-filter: blur(24px);
  -webkit-backdrop-filter: blur(24px);
  color: var(--dsw-alias-label-primary, #1d1d1f);
  box-shadow: var(--dsw-elevation-prominent, 0 22px 60px rgba(0, 0, 0, 0.25));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: dsh-fleet-pop-in 130ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-palette-search-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
}

.dsh-fleet-palette-input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary, #1d1d1f);
  font-size: 14px;
  line-height: 1.4;
  outline: none;
}

.dsh-fleet-palette-kbd {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 5px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  background: var(--dsw-alias-bg-l2, #f1f3f5);
  color: var(--dsw-alias-label-tertiary, #86868b);
}

.dsh-fleet-palette-list {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 6px;
  scrollbar-width: thin;
}

.dsh-fleet-palette-empty {
  padding: 28px 16px;
  text-align: center;
  font-size: 12.5px;
  color: var(--dsw-alias-label-tertiary, #86868b);
}

.dsh-fleet-palette-group {
  margin-bottom: 6px;
}

.dsh-fleet-palette-group-head {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 4px 9px;
  font-size: 10.5px;
  font-weight: 620;
  color: var(--dsw-alias-label-tertiary, #86868b);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-base, #ffffff));
}

.dsh-fleet-palette-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary, #1d1d1f);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  transition: background 90ms ease-out;
}

.dsh-fleet-palette-item:hover,
.dsh-fleet-palette-item--active {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05));
}

.dsh-fleet-palette-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, #86868b);
}

/* ---- V6 GitLens Pro Diff & Syntax Tokens ---- */
.dsh-fleet-diff-root {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.dsh-fleet-diff-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
  min-height: 36px;
}

.dsh-fleet-diff-base-bar {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.dsh-fleet-diff-mode-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: var(--dsw-alias-bg-l2, var(--fleet-bg-subtle));
  border: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
}

.dsh-fleet-diff-seg-btn {
  padding: 2px 8px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background 100ms ease-out, color 100ms ease-out;
}

.dsh-fleet-diff-seg-btn:hover:not(.dsh-fleet-diff-seg-btn--active) {
  color: var(--dsw-alias-label-primary, var(--fleet-text));
}

.dsh-fleet-diff-seg-btn--active {
  background: var(--dsw-alias-bg-base, var(--fleet-bg));
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  font-weight: 580;
  box-shadow: 0 0.5px 2px rgba(0, 0, 0, 0.08);
}

.dsh-fleet-diff-workspace {
  display: flex;
  gap: 10px;
  min-width: 0;
  align-items: flex-start;
}

.dsh-fleet-diff-tree-sidebar {
  width: 230px;
  flex-shrink: 0;
  border-radius: 9px;
  border: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-layer-1, var(--fleet-bg-elev));
  padding: 6px;
  max-height: 620px;
  overflow-y: auto;
}

.dsh-fleet-diff-tree-all,
.dsh-fleet-diff-tree-dir-row,
.dsh-fleet-diff-tree-file {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 4px 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-primary, var(--fleet-text));
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
  transition: background 100ms ease-out;
}

.dsh-fleet-diff-tree-dir {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.dsh-fleet-diff-tree-all:hover,
.dsh-fleet-diff-tree-dir-row:hover,
.dsh-fleet-diff-tree-file:hover {
  background: var(--dsw-alias-interactive-bg-hover, var(--fleet-bg-hover));
}

.dsh-fleet-diff-tree-file--active {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 11%, transparent);
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  font-weight: 560;
}

.dsh-fleet-diff-tree-act {
  opacity: 0.72;
  transition: opacity 100ms ease-out;
}

.dsh-fleet-diff-tree-act:hover {
  opacity: 1;
}

.dsh-fleet-diff-status-pill {
  font-family: var(--fleet-mono);
  font-size: 10px;
  font-weight: 600;
  padding: 0 4px;
  border-radius: 4px;
}

.dsh-fleet-diff-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dsh-fleet-diff-file-card {
  border-radius: 10px;
  border: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-base, var(--fleet-bg));
  overflow: visible;
}

.dsh-fleet-diff-file-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 11px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1, var(--fleet-border));
  background: var(--dsw-alias-bg-layer-1, var(--fleet-bg-elev));
}

.dsh-fleet-diff-hunk {
  border-top: 0.5px solid var(--dsw-alias-border-l1, var(--fleet-border));
}

.dsh-fleet-diff-hunk:first-child {
  border-top: none;
}

.dsh-fleet-diff-hunk-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 10px;
  font-family: var(--fleet-mono);
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
  background: var(--dsw-alias-bg-l2, var(--fleet-bg-subtle));
}

.dsh-fleet-diff-hunk-actions,
.dsh-fleet-diff-hunk-nav {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dsh-fleet-diff-unified {
  overflow-x: auto;
  font-family: var(--fleet-mono);
  font-size: 12px;
  line-height: 1.5;
}

.dsh-fleet-diff-split-columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  overflow: hidden;
  font-family: var(--fleet-mono);
  font-size: 12px;
  line-height: 1.5;
}

.dsh-fleet-diff-split-col {
  overflow-x: auto;
  min-width: 0;
}

.dsh-fleet-diff-split-col + .dsh-fleet-diff-split-col {
  border-left: 0.5px solid var(--dsw-alias-border-l1, var(--fleet-border));
}

.dsh-fleet-diff-line,
.dsh-fleet-diff-side-line {
  display: flex;
  align-items: stretch;
  min-height: 20px;
}

.dsh-fleet-diff-line--add {
  background: var(--dsw-alias-file-diff-added-bg, color-mix(in srgb, var(--fleet-c-success) 10%, transparent));
  box-shadow: inset 3px 0 0 var(--dsw-alias-file-diff-added-marker, var(--fleet-c-success));
}

.dsh-fleet-diff-line--del {
  background: var(--dsw-alias-file-diff-deleted-bg, color-mix(in srgb, var(--fleet-c-error) 10%, transparent));
  box-shadow: inset 3px 0 0 var(--dsw-alias-file-diff-deleted-marker, var(--fleet-c-error));
}

.dsh-fleet-diff-line--ctx {
  background: transparent;
}

.dsh-fleet-diff-line--meta {
  background: var(--dsw-alias-bg-l2, var(--fleet-bg-subtle));
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
}

.dsh-fleet-diff-line--empty {
  background: color-mix(in srgb, var(--fleet-border) 22%, transparent);
}

.dsh-fleet-diff-gutter {
  user-select: none;
  text-align: right;
  padding: 0 6px;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.dsh-fleet-diff-line--add .dsh-fleet-diff-gutter {
  background: var(--dsw-alias-file-diff-added-gutter, color-mix(in srgb, var(--fleet-c-success) 16%, transparent));
}

.dsh-fleet-diff-line--del .dsh-fleet-diff-gutter {
  background: var(--dsw-alias-file-diff-deleted-gutter, color-mix(in srgb, var(--fleet-c-error) 16%, transparent));
}

.dsh-fleet-diff-sign {
  width: 16px;
  text-align: center;
  user-select: none;
  flex-shrink: 0;
}

.dsh-fleet-diff-code {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0 8px;
}

.dsh-fleet-diff-line-add-comment {
  opacity: 0;
  transition: opacity 100ms ease-out;
}

.dsh-fleet-diff-line:hover .dsh-fleet-diff-line-add-comment,
.dsh-fleet-diff-side-line:hover .dsh-fleet-diff-line-add-comment,
.dsh-fleet-diff-line-add-comment:focus-visible {
  opacity: 1;
}

.dsh-fleet-diff-comment-box {
  padding: 8px 10px;
  border-top: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  border-bottom: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-layer-1, var(--fleet-bg-elev));
}

.dsh-fleet-diff-ghost-blame {
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--fleet-text-3));
  opacity: 0.72;
  padding: 0 10px;
  white-space: nowrap;
  cursor: pointer;
}

.dsh-fleet-diff-ghost-blame:hover {
  opacity: 1;
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

.dsh-fleet-diff-blame-card {
  border-radius: 10px;
  border: 0.5px solid var(--dsw-alias-border-l3, var(--fleet-border-strong));
  background: var(--dsw-specific-menu, var(--fleet-menu-bg));
  box-shadow: var(--dsw-elevation-prominent, 0 10px 28px rgba(0, 0, 0, 0.16));
  padding: 10px 12px;
}

.dsh-fleet-diff-history-drawer {
  border-radius: 10px;
  border: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-layer-1, var(--fleet-bg-elev));
  padding: 10px 12px;
}

.dsh-fleet-diff-history-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 260px;
  overflow-y: auto;
}

.dsh-fleet-diff-history-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 0.5px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-primary, var(--fleet-text));
  text-align: left;
  cursor: pointer;
  transition: background 100ms ease-out, border-color 100ms ease-out;
}

.dsh-fleet-diff-history-item:hover {
  background: var(--dsw-alias-interactive-bg-hover, var(--fleet-bg-hover));
}

.dsh-fleet-diff-history-item--active {
  border-color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 9%, transparent);
}

.dsh-fleet-syn-keyword { color: var(--fleet-syn-keyword); font-weight: 540; }
.dsh-fleet-syn-string { color: var(--fleet-syn-string); }
.dsh-fleet-syn-comment { color: var(--fleet-syn-comment); font-style: italic; }
.dsh-fleet-syn-number { color: var(--fleet-syn-number); }
.dsh-fleet-syn-type { color: var(--fleet-syn-type); }
.dsh-fleet-syn-attr { color: var(--fleet-syn-attr); }
.dsh-fleet-syn-heading { color: var(--fleet-syn-heading); font-weight: 600; }

/* ---- V6 Connections Hub ---- */
.dsh-fleet-conn-hub {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 1120px;
  margin: 0 auto;
  min-width: 0;
}

.dsh-fleet-conn-hub--compact {
  max-width: none;
  gap: 10px;
}

.dsh-fleet-conn-card {
  min-width: 0;
}

.dsh-fleet-conn-local-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, var(--fleet-text-2));
}

.dsh-fleet-conn-ssh-import {
  border-radius: 9px;
  border: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-layer-1, var(--fleet-bg-elev));
  padding: 10px 12px;
}

.dsh-fleet-conn-ssh-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 240px;
  overflow-y: auto;
}

.dsh-fleet-conn-ssh-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 7px;
  border: 0.5px solid var(--dsw-alias-border-l1, var(--fleet-border));
  background: var(--dsw-alias-bg-base, var(--fleet-bg));
}

.dsh-fleet-conn-machine-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dsh-fleet-conn-machine-row {
  transition: border-color 120ms ease-out;
}

.dsh-fleet-conn-machine-row:hover {
  border-color: var(--dsw-alias-border-l3, var(--fleet-border-strong));
}

.dsh-fleet-conn-sparkline {
  display: inline-block;
  vertical-align: middle;
  flex-shrink: 0;
}

.dsh-fleet-conn-diag {
  border-radius: 8px;
  border: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-layer-1, var(--fleet-bg-elev));
  padding: 8px 10px;
}

.dsh-fleet-conn-diag-steps {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 6px;
}

.dsh-fleet-conn-diag-step {
  padding: 6px 8px;
  border-radius: 7px;
  border: 0.5px solid var(--dsw-alias-border-l1, var(--fleet-border));
  background: var(--dsw-alias-bg-base, var(--fleet-bg));
  font-size: 11.5px;
}

.dsh-fleet-conn-diag-step--pass {
  border-left: 3px solid var(--dsw-alias-state-success-primary, var(--fleet-c-success));
}

.dsh-fleet-conn-diag-step--fail {
  border-left: 3px solid var(--dsw-alias-state-error-primary, var(--fleet-c-error));
}

.dsh-fleet-conn-diag-step--skip {
  opacity: 0.72;
}

.dsh-fleet-conn-tools-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 8px;
}

.dsh-fleet-conn-tool-card {
  padding: 9px 11px;
  border-radius: 9px;
  border: 0.5px solid var(--dsw-alias-border-l2, var(--fleet-border));
  background: var(--dsw-alias-bg-base, var(--fleet-bg));
}

/* ---- V7 Smooth Accordion, CompactionCard, SwarmMissionCard, RichMarkdown, Fixed Runtime Dock, Terminal, Pro Diff, Roster & Trees ---- */

@keyframes dsh-fleet-shimmer-slide {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(300%); }
}

@keyframes dsh-fleet-frame-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.dsh-fleet-accordion {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-accordion--open {
  grid-template-rows: 1fr;
}

.dsh-fleet-accordion-inner {
  overflow: hidden;
  min-height: 0;
}

/* Main Chat Dynamic Motion & Performance */
.dsh-fleet-frame-enter {
  animation: dsh-fleet-frame-in 160ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
}

.dsh-fleet-load-earlier-btn {
  border-radius: 999px;
  padding: 4px 12px;
  font-size: 11.5px;
  color: var(--fleet-text-2);
  background: var(--fleet-bg-elev);
  border: 0.5px solid var(--fleet-border);
  transition: background 120ms ease-out, border-color 120ms ease-out, color 120ms ease-out;
}

.dsh-fleet-load-earlier-btn:hover:not(:disabled) {
  background: var(--fleet-bg-hover);
  border-color: var(--fleet-border-strong);
  color: var(--fleet-text);
}

.dsh-fleet-scroll-bottom-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  box-shadow: 0 0 0 1.5px var(--dsw-specific-menu, var(--fleet-bg));
}

.dsh-fleet-live-presence {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  margin-top: 4px;
  border-radius: 10px;
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 22%, var(--fleet-border));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 4%, var(--fleet-bg-elev));
  overflow: hidden;
  font-size: 12px;
  color: var(--fleet-text-2);
}

.dsh-fleet-live-presence-shimmer {
  position: absolute;
  top: 0;
  left: 0;
  width: 36%;
  height: 1.5px;
  background: linear-gradient(
    90deg,
    transparent,
    var(--dsw-alias-state-business-primary, var(--fleet-accent)),
    transparent
  );
  animation: dsh-fleet-shimmer-slide 1.8s ease-in-out infinite;
  pointer-events: none;
}

.dsh-fleet-live-presence-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fleet-text);
  font-weight: 480;
}

.dsh-fleet-live-presence-elapsed {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--fleet-text-3);
}

/* CompactionCard */
.dsh-fleet-compaction {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 8px 0;
}

.dsh-fleet-compaction-divider {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
}

.dsh-fleet-compaction-line {
  flex: 1 1 auto;
  height: 0.5px;
  background: var(--fleet-border);
}

.dsh-fleet-compaction-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 999px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  color: var(--fleet-text-2);
  font-size: 11.5px;
  line-height: 1.3;
  white-space: nowrap;
  max-width: 100%;
  transition: background 120ms ease-out, border-color 120ms ease-out, color 120ms ease-out;
}

.dsh-fleet-compaction-pill--interactive {
  cursor: pointer;
}

.dsh-fleet-compaction-pill--interactive:hover {
  background: var(--fleet-bg-hover);
  border-color: var(--fleet-border-strong);
  color: var(--fleet-text);
}

.dsh-fleet-compaction--open .dsh-fleet-compaction-pill {
  border-color: color-mix(in srgb, var(--fleet-accent) 34%, var(--fleet-border));
  color: var(--fleet-text);
}

.dsh-fleet-compaction-icon {
  display: inline-flex;
  align-items: center;
  color: var(--fleet-accent);
  flex-shrink: 0;
}

.dsh-fleet-compaction-title {
  font-weight: 540;
}

.dsh-fleet-compaction-stats {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--fleet-text-3);
  font-size: 11px;
}

.dsh-fleet-compaction-stat {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dsh-fleet-compaction-dot {
  opacity: 0.65;
}

.dsh-fleet-compaction-chev {
  display: inline-flex;
  align-items: center;
  color: var(--fleet-text-3);
  transition: transform 160ms ease-out;
}

.dsh-fleet-compaction-chev--open {
  transform: rotate(90deg);
}

.dsh-fleet-compaction-body {
  padding: 10px 14px;
  border-radius: 10px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
}

.dsh-fleet-compaction-md {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--fleet-text-2);
}

/* SwarmMissionCard */
.dsh-fleet-swarm-card {
  display: flex;
  flex-direction: column;
  border-radius: 11px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  overflow: hidden;
  transition: border-color 140ms ease-out;
}

.dsh-fleet-swarm-card--working {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 32%, var(--fleet-border));
}

.dsh-fleet-swarm-card--done {
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--fleet-c-success)) 30%, var(--fleet-border));
}

.dsh-fleet-swarm-card--error {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 34%, var(--fleet-border));
}

.dsh-fleet-swarm-card--waiting,
.dsh-fleet-swarm-card--idle {
  border-color: var(--fleet-border);
}

.dsh-fleet-swarm-card--compact {
  border-radius: 9px;
}

.dsh-fleet-swarm-card--open {
  border-color: color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 38%, var(--fleet-border-strong));
}

.dsh-fleet-swarm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 8px 11px;
  border: none;
  background: transparent;
  color: var(--fleet-text);
  text-align: left;
  font-size: 12.5px;
}

.dsh-fleet-swarm-head--interactive {
  cursor: pointer;
  transition: background 120ms ease-out;
}

.dsh-fleet-swarm-head--interactive:hover {
  background: var(--fleet-bg-hover);
}

.dsh-fleet-swarm-head-main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.dsh-fleet-swarm-glyph {
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-chart-tools, #8b5cf6);
  flex-shrink: 0;
}

.dsh-fleet-swarm-kicker {
  font-size: 10.5px;
  font-weight: 620;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 1px 5px;
  border-radius: 5px;
  color: var(--dsw-alias-chart-tools, #8b5cf6);
  background: color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 12%, transparent);
  flex-shrink: 0;
}

.dsh-fleet-swarm-title {
  font-weight: 560;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-swarm-head-meta {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
  font-size: 11px;
  color: var(--fleet-text-3);
}

.dsh-fleet-swarm-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 520;
  background: var(--fleet-bg-subtle);
  color: var(--fleet-text-2);
}

.dsh-fleet-swarm-state--working {
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 10%, transparent);
}

.dsh-fleet-swarm-state--done {
  color: var(--dsw-alias-state-success-primary, var(--fleet-c-success));
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--fleet-c-success)) 10%, transparent);
}

.dsh-fleet-swarm-state--error {
  color: var(--dsw-alias-state-error-primary, var(--fleet-c-error));
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 10%, transparent);
}

.dsh-fleet-swarm-state--waiting,
.dsh-fleet-swarm-state--idle {
  color: var(--fleet-text-3);
}

.dsh-fleet-swarm-posts {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  color: var(--fleet-text-3);
}

.dsh-fleet-swarm-chev {
  display: inline-flex;
  align-items: center;
  color: var(--fleet-text-3);
  transition: transform 160ms ease-out;
}

.dsh-fleet-swarm-chev--open {
  transform: rotate(90deg);
}

.dsh-fleet-swarm-workers {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding: 0 11px 9px;
}

.dsh-fleet-swarm-worker {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border-radius: 6px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  font-size: 11px;
  color: var(--fleet-text-2);
  max-width: 180px;
}

.dsh-fleet-swarm-worker--working {
  border-color: color-mix(in srgb, var(--fleet-accent) 34%, var(--fleet-border));
  color: var(--fleet-text);
}

.dsh-fleet-swarm-worker--done {
  border-color: color-mix(in srgb, var(--fleet-c-success) 30%, var(--fleet-border));
}

.dsh-fleet-swarm-worker--error {
  border-color: color-mix(in srgb, var(--fleet-c-error) 34%, var(--fleet-border));
  color: var(--fleet-c-error);
}

.dsh-fleet-swarm-worker--killed,
.dsh-fleet-swarm-worker--waiting,
.dsh-fleet-swarm-worker--idle {
  opacity: 0.78;
}

.dsh-fleet-swarm-worker-name {
  font-family: var(--fleet-mono);
  font-size: 10.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-swarm-details {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 11px 10px;
  border-top: 0.5px solid var(--fleet-border);
  background: color-mix(in srgb, var(--fleet-bg) 70%, transparent);
}

.dsh-fleet-swarm-threads,
.dsh-fleet-swarm-timeline {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.dsh-fleet-swarm-thread {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font-size: 11.5px;
}

.dsh-fleet-swarm-thread .dsh-fleet-dot {
  margin-top: 5px;
}

.dsh-fleet-swarm-thread-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.dsh-fleet-swarm-thread-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.dsh-fleet-swarm-thread-title {
  font-weight: 540;
  color: var(--fleet-text);
}

.dsh-fleet-swarm-thread-owner {
  font-family: var(--fleet-mono);
  font-size: 10.5px;
  color: var(--fleet-accent);
}

.dsh-fleet-swarm-thread-goal {
  font-size: 11px;
  color: var(--fleet-text-3);
  line-height: 1.4;
}

.dsh-fleet-swarm-event {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--fleet-text-2);
  min-width: 0;
}

.dsh-fleet-swarm-seq {
  font-family: var(--fleet-mono);
  font-size: 10.5px;
  color: var(--fleet-text-3);
  flex-shrink: 0;
}

.dsh-fleet-swarm-actor {
  font-family: var(--fleet-mono);
  font-size: 10.5px;
  font-weight: 560;
  color: var(--fleet-text);
  flex-shrink: 0;
}

.dsh-fleet-swarm-event-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

/* RichMarkdown GitHub Alerts, Tasklists, File Links & RichToolCard V7 */
.dsh-fleet-md-alert {
  margin: 8px 0;
  padding: 9px 12px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-border);
  border-left: 3px solid var(--fleet-accent);
  background: var(--fleet-bg-elev);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dsh-fleet-md-alert--note {
  border-left-color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 6%, var(--fleet-bg));
}

.dsh-fleet-md-alert--tip {
  border-left-color: var(--dsw-alias-state-success-primary, var(--fleet-c-success));
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--fleet-c-success)) 6%, var(--fleet-bg));
}

.dsh-fleet-md-alert--important {
  border-left-color: var(--dsw-alias-chart-tools, #8b5cf6);
  background: color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 6%, var(--fleet-bg));
}

.dsh-fleet-md-alert--warning {
  border-left-color: var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked));
  background: color-mix(in srgb, var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked)) 7%, var(--fleet-bg));
}

.dsh-fleet-md-alert--caution {
  border-left-color: var(--dsw-alias-state-error-primary, var(--fleet-c-error));
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 7%, var(--fleet-bg));
}

.dsh-fleet-md-alert-head {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--fleet-text);
}

.dsh-fleet-md-alert--note .dsh-fleet-md-alert-head { color: var(--dsw-alias-state-business-primary, var(--fleet-accent)); }
.dsh-fleet-md-alert--tip .dsh-fleet-md-alert-head { color: var(--dsw-alias-state-success-primary, var(--fleet-c-success)); }
.dsh-fleet-md-alert--important .dsh-fleet-md-alert-head { color: var(--dsw-alias-chart-tools, #8b5cf6); }
.dsh-fleet-md-alert--warning .dsh-fleet-md-alert-head { color: var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked)); }
.dsh-fleet-md-alert--caution .dsh-fleet-md-alert-head { color: var(--dsw-alias-state-error-primary, var(--fleet-c-error)); }

.dsh-fleet-md-alert-body {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--fleet-text);
}

.dsh-fleet-md-tasklist {
  list-style: none;
  padding-left: 2px;
  margin: 6px 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dsh-fleet-md-task-item {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  line-height: 1.5;
}

.dsh-fleet-md-checkbox {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  margin-top: 3px;
  border-radius: 4px;
  border: 1px solid var(--fleet-border-strong);
  background: var(--fleet-bg);
  color: #ffffff;
  flex-shrink: 0;
}

.dsh-fleet-md-checkbox--checked {
  border-color: var(--dsw-alias-state-success-primary, var(--fleet-c-success));
  background: var(--dsw-alias-state-success-primary, var(--fleet-c-success));
}

.dsh-fleet-md-task-label {
  min-width: 0;
}

.dsh-fleet-md-task-done {
  color: var(--fleet-text-3);
  text-decoration: line-through;
}

.dsh-fleet-md-file-link {
  display: inline;
  padding: 0;
  margin: 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  cursor: pointer;
  font: inherit;
  text-decoration: none;
}

.dsh-fleet-md-file-link:hover code {
  text-decoration: underline;
  background: color-mix(in srgb, var(--fleet-accent) 12%, transparent);
}

.dsh-fleet-codeblock-line {
  display: block;
  min-height: 1.45em;
}

.dsh-fleet-frame-work--explored {
  opacity: 0.92;
}

.dsh-fleet-frame-work--swarm {
  border-left: 2px solid color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 45%, transparent);
  padding-left: 8px;
}

.dsh-fleet-frame-work--open .dsh-fleet-work-chev,
.dsh-fleet-work-chev--open {
  transform: rotate(90deg);
}

.dsh-fleet-work-tag--explored {
  color: var(--fleet-text-3);
  background: var(--fleet-bg-subtle);
}

.dsh-fleet-work-tag--swarm {
  color: var(--dsw-alias-chart-tools, #8b5cf6);
  background: color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 11%, transparent);
}

.dsh-fleet-work-list--swarm {
  gap: 4px;
}

.dsh-fleet-work-row--swarm {
  align-items: center;
}

.dsh-fleet-work-obj--files {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.dsh-fleet-work-obj--swarm {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.dsh-fleet-work-obj-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-work-obj-note {
  font-size: 11px;
  color: var(--fleet-text-3);
}

.dsh-fleet-work-swarm-tag {
  font-family: var(--fleet-mono);
  font-size: 10px;
  padding: 0 5px;
  border-radius: 4px;
  color: var(--dsw-alias-chart-tools, #8b5cf6);
  background: color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 10%, transparent);
  flex-shrink: 0;
}

.dsh-fleet-file-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 5px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  color: var(--fleet-text);
  font-family: var(--fleet-mono);
  font-size: 11px;
  line-height: 1.4;
  cursor: pointer;
  max-width: 280px;
  transition: border-color 110ms ease-out, background 110ms ease-out, color 110ms ease-out;
}

.dsh-fleet-file-chip:hover {
  border-color: var(--fleet-accent);
  color: var(--fleet-accent);
  background: color-mix(in srgb, var(--fleet-accent) 7%, var(--fleet-bg));
}

.dsh-fleet-file-chip-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-work-extra {
  font-size: 10.5px;
  color: var(--fleet-text-3);
  padding: 0 4px;
}

.dsh-fleet-work-diffstat {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: var(--fleet-mono);
  font-size: 10.5px;
  margin-left: 4px;
}

.dsh-fleet-work-diffstat-add {
  color: var(--dsw-alias-file-diff-added-marker, var(--fleet-c-success));
}

.dsh-fleet-work-diffstat-del {
  color: var(--dsw-alias-file-diff-deleted-marker, var(--fleet-c-error));
}

/* Fixed Bottom Runtime Status & Telemetry Dock */
.dsh-fleet-dock--fixed {
  max-width: none;
  margin: 0;
  padding: 4px 14px;
  min-height: 28px;
  border-top: 0.5px solid var(--fleet-border);
  background: color-mix(in srgb, var(--fleet-bg) 94%, var(--fleet-bg-elev));
  flex-shrink: 0;
  flex-wrap: nowrap;
  gap: 10px;
}

.dsh-fleet-dock--compact {
  padding: 3px 8px;
  min-height: 26px;
}

.dsh-fleet-dock-portal-popover {
  position: fixed;
  z-index: 1200;
  width: 296px;
  max-width: calc(100vw - 24px);
  padding: 11px 13px;
  border-radius: var(--dsw-radius-lg, 12px);
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.14));
  background: var(--dsw-specific-menu, var(--fleet-menu-bg, #ffffff));
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  color: var(--dsw-alias-label-primary, var(--fleet-text, #1d1d1f));
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.16));
  display: flex;
  flex-direction: column;
  gap: 8px;
  animation: dsh-fleet-pop-in 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-runtime-bar {
  display: inline-flex;
  align-items: center;
  min-width: 0;
}

.dsh-fleet-runtime-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  border: 0.5px solid transparent;
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 11.5px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  max-width: 100%;
  transition: background 120ms ease-out, border-color 120ms ease-out, color 120ms ease-out;
}

.dsh-fleet-runtime-trigger:hover,
.dsh-fleet-runtime-trigger--active {
  background: var(--fleet-bg-hover);
  border-color: var(--fleet-border);
  color: var(--fleet-text);
}

.dsh-fleet-runtime-seg {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dsh-fleet-runtime-sep {
  color: var(--fleet-text-3);
  opacity: 0.65;
  user-select: none;
}

.dsh-fleet-runtime-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.dsh-fleet-runtime-dot--success { background: var(--dsw-alias-state-success-primary, var(--fleet-c-success)); }
.dsh-fleet-runtime-dot--info { background: var(--dsw-alias-state-business-primary, var(--fleet-accent)); }
.dsh-fleet-runtime-dot--warn { background: var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked)); }
.dsh-fleet-runtime-dot--neutral { background: var(--fleet-text-3); }

.dsh-fleet-runtime-mode {
  font-family: var(--fleet-mono);
  font-size: 11px;
  font-weight: 560;
}

.dsh-fleet-runtime-mode--success { color: var(--dsw-alias-state-success-primary, var(--fleet-c-success)); }
.dsh-fleet-runtime-mode--info { color: var(--dsw-alias-state-business-primary, var(--fleet-accent)); }
.dsh-fleet-runtime-mode--warn { color: var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked)); }
.dsh-fleet-runtime-mode--neutral { color: var(--fleet-text-2); }

.dsh-fleet-runtime-profile {
  color: var(--fleet-text-2);
  font-weight: 480;
}

.dsh-fleet-runtime-model {
  color: var(--fleet-text);
  font-weight: 560;
}

.dsh-fleet-runtime-effort {
  font-family: var(--fleet-mono);
  font-size: 10px;
  font-weight: 580;
  padding: 1px 5px;
  border-radius: 4px;
  margin-left: 2px;
}

.dsh-fleet-runtime-effort--high {
  color: var(--dsw-alias-chart-tools, #8b5cf6);
  background: color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 13%, transparent);
}

.dsh-fleet-runtime-effort--mid {
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 11%, transparent);
}

.dsh-fleet-runtime-effort--low {
  color: var(--fleet-text-3);
  background: var(--fleet-bg-subtle);
}

.dsh-fleet-runtime-swarm-inline {
  color: var(--dsw-alias-chart-tools, #8b5cf6);
  font-weight: 540;
}

.dsh-fleet-runtime-swarm-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 5px;
  border-radius: 999px;
  font-size: 10px;
  margin-left: 2px;
  background: color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 12%, transparent);
  color: var(--dsw-alias-chart-tools, #8b5cf6);
}

.dsh-fleet-runtime-swarm-chip--working {
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 12%, transparent);
}

.dsh-fleet-runtime-swarm-chip--done {
  color: var(--dsw-alias-state-success-primary, var(--fleet-c-success));
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--fleet-c-success)) 12%, transparent);
}

.dsh-fleet-runtime-swarm-chip--error {
  color: var(--dsw-alias-state-error-primary, var(--fleet-c-error));
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--fleet-c-error)) 12%, transparent);
}

.dsh-fleet-runtime-swarm-chip--waiting,
.dsh-fleet-runtime-swarm-chip--idle {
  opacity: 0.8;
}

.dsh-fleet-runtime-popover-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.dsh-fleet-runtime-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  font-family: var(--fleet-mono);
  font-size: 10.5px;
  font-weight: 560;
  background: var(--fleet-bg-subtle);
}

.dsh-fleet-runtime-badge--success {
  color: var(--dsw-alias-state-success-primary, var(--fleet-c-success));
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--fleet-c-success)) 12%, transparent);
}

.dsh-fleet-runtime-badge--info {
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 12%, transparent);
}

.dsh-fleet-runtime-badge--warn {
  color: var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked));
  background: color-mix(in srgb, var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked)) 12%, transparent);
}

.dsh-fleet-runtime-badge--neutral {
  color: var(--fleet-text-2);
}

.dsh-fleet-runtime-mono {
  font-family: var(--fleet-mono);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 175px;
}

.dsh-fleet-runtime-kv-icon {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.dsh-fleet-runtime-cwd {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dsh-fleet-runtime-swarm-box {
  padding: 7px 9px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dsh-fleet-runtime-swarm-box-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11.5px;
}

.dsh-fleet-runtime-swarm-box-title {
  font-size: 12px;
  font-weight: 540;
  color: var(--fleet-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-runtime-swarm-box-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--fleet-text-3);
}

/* Terminal V7: Herdr Attach, Reflow & Cursor Style */
.dsh-fleet-tui-mode-btn--attach.dsh-fleet-tui-mode-btn--active {
  color: var(--dsw-alias-state-success-primary, var(--fleet-c-success));
}

.dsh-fleet-tui-reflow-btn,
.dsh-fleet-tui-cursor-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  border: 0.5px solid var(--fleet-border);
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 110ms ease-out, border-color 110ms ease-out, color 110ms ease-out;
}

.dsh-fleet-tui-reflow-btn:hover,
.dsh-fleet-tui-cursor-btn:hover {
  background: var(--fleet-bg-hover);
  border-color: var(--fleet-border-strong);
  color: var(--fleet-text);
}

.dsh-fleet-tui-cursor-glyph {
  display: inline-block;
  flex-shrink: 0;
  background: currentColor;
}

.dsh-fleet-tui-cursor-glyph--bar {
  width: 2px;
  height: 11px;
  border-radius: 1px;
}

.dsh-fleet-tui-cursor-glyph--block {
  width: 7px;
  height: 11px;
  border-radius: 1.5px;
}

.dsh-fleet-tui-cursor-glyph--underline {
  width: 8px;
  height: 2px;
  margin-top: 8px;
  border-radius: 1px;
}

/* Diff V7: Single-row toolbar, PR badge, Staged/Unstaged tree, Sticky headers, Context Expander, Minimap */
.dsh-fleet-diff-toolbar--single-row {
  flex-wrap: nowrap;
  flex-shrink: 0;
  min-height: 36px;
  padding: 2px 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}

.dsh-fleet-diff-toolbar--single-row > * {
  flex-shrink: 0;
}

.dsh-fleet-diff-toolbar--single-row::-webkit-scrollbar {
  display: none;
}

.dsh-fleet-diff-tree-file .dsh-fleet-diff-tree-act {
  display: none;
}

.dsh-fleet-diff-tree-file:hover .dsh-fleet-diff-tree-act,
.dsh-fleet-diff-tree-file:focus-within .dsh-fleet-diff-tree-act {
  display: inline-flex;
}

.dsh-fleet-diff-tree-file:hover .dsh-fleet-diff-statbar,
.dsh-fleet-diff-tree-file:focus-within .dsh-fleet-diff-statbar {
  display: none !important;
}

.dsh-fleet-diff-pr-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 9%, transparent);
  color: var(--dsw-alias-state-business-primary, var(--fleet-accent));
  font-family: var(--fleet-mono);
  font-size: 11px;
  font-weight: 560;
  text-decoration: none;
  white-space: nowrap;
  flex-shrink: 0;
}

.dsh-fleet-diff-pr-badge:hover {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 16%, transparent);
}

.dsh-fleet-diff-wrap-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}

.dsh-fleet-diff-tree-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 4px;
}

.dsh-fleet-diff-tree-section--staged .dsh-fleet-diff-tree-section-head {
  color: var(--dsw-alias-file-diff-added-marker, var(--fleet-c-success));
}

.dsh-fleet-diff-tree-section--unstaged .dsh-fleet-diff-tree-section-head {
  color: var(--fleet-c-blocked);
}

.dsh-fleet-diff-tree-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 6px;
  font-size: 11px;
  font-weight: 600;
}

.dsh-fleet-diff-batch-btn {
  padding: 1px 6px;
  border-radius: 5px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text-2);
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 110ms ease-out, border-color 110ms ease-out, color 110ms ease-out;
}

.dsh-fleet-diff-batch-btn:hover:not(:disabled) {
  background: var(--fleet-bg-hover);
  border-color: var(--fleet-border-strong);
  color: var(--fleet-text);
}

.dsh-fleet-diff-stage-wrap {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

.dsh-fleet-diff-scroll-wrap {
  flex: 1 1 auto;
  min-width: 0;
  overflow-y: auto;
  padding-right: 10px;
}

.dsh-fleet-diff-file-head--sticky {
  position: sticky;
  top: 0;
  z-index: 4;
  border-radius: 10px 10px 0 0;
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
}

.dsh-fleet-diff-hunk--active {
  box-shadow: inset 2px 0 0 var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

.dsh-fleet-diff-context-expander {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 3px 8px;
  border-top: 0.5px dashed var(--fleet-border);
  border-bottom: 0.5px dashed var(--fleet-border);
  background: color-mix(in srgb, var(--fleet-bg-subtle) 75%, transparent);
}

.dsh-fleet-diff-context-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 5px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text-2);
  font-size: 11px;
  cursor: pointer;
  transition: background 110ms ease-out, color 110ms ease-out, border-color 110ms ease-out;
}

.dsh-fleet-diff-context-btn:hover:not(:disabled) {
  background: var(--fleet-bg-hover);
  border-color: var(--fleet-accent);
  color: var(--fleet-accent);
}

.dsh-fleet-diff-line--ctx-expanded {
  background: color-mix(in srgb, var(--fleet-bg-subtle) 55%, transparent);
}

.dsh-fleet-diff-minimap {
  position: sticky;
  top: 6px;
  align-self: flex-start;
  width: 6px;
  height: calc(100vh - 260px);
  min-height: 160px;
  max-height: 520px;
  margin-left: 4px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fleet-border) 32%, transparent);
  flex-shrink: 0;
  overflow: hidden;
  cursor: pointer;
}

.dsh-fleet-diff-minimap-mark {
  position: absolute;
  left: 0;
  right: 0;
  min-height: 2px;
  border-radius: 1px;
}

.dsh-fleet-diff-minimap-mark--add {
  background: var(--dsw-alias-file-diff-added-marker, var(--fleet-c-success));
}

.dsh-fleet-diff-minimap-mark--del {
  background: var(--dsw-alias-file-diff-deleted-marker, var(--fleet-c-error));
}

/* Roster V7: 2-line rows, inline rename, pin star, hide-shells & hover quick actions */
.dsh-fleet-group--pinned {
  padding-bottom: 6px;
  margin-bottom: 4px;
  border-bottom: 0.5px solid var(--fleet-border);
}

.dsh-fleet-hide-shells-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--fleet-text-3);
  background: transparent;
  border: 0.5px solid transparent;
  border-radius: 6px;
  padding: 2px 6px;
  cursor: pointer;
  transition: background 110ms ease-out, color 110ms ease-out, border-color 110ms ease-out;
}

.dsh-fleet-hide-shells-btn:hover {
  background: var(--fleet-bg-hover);
  color: var(--fleet-text);
}

.dsh-fleet-row--pinned {
  border-left: 2px solid color-mix(in srgb, var(--fleet-accent) 45%, transparent);
}

.dsh-fleet-row-rename-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 22px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid var(--fleet-accent);
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-size: 12.5px;
  font-weight: 540;
  outline: none;
}

.dsh-fleet-row-right {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  margin-left: auto;
}

.dsh-fleet-row-pin-btn,
.dsh-fleet-row-quick-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--fleet-text-3);
  cursor: pointer;
  transition: opacity 110ms ease-out, background 110ms ease-out, color 110ms ease-out;
}

.dsh-fleet-row-pin-btn {
  opacity: 0;
}

.dsh-fleet-row:hover .dsh-fleet-row-pin-btn,
.dsh-fleet-row:focus-within .dsh-fleet-row-pin-btn,
.dsh-fleet-row-pin-btn--pinned {
  opacity: 1;
}

.dsh-fleet-row-pin-btn--pinned {
  color: var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked));
}

.dsh-fleet-row-pin-btn:hover,
.dsh-fleet-row-quick-btn:hover {
  background: var(--fleet-bg-hover);
  color: var(--fleet-text);
}

.dsh-fleet-row-quick-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 110ms ease-out;
}

.dsh-fleet-row:hover .dsh-fleet-row-quick-actions,
.dsh-fleet-row:focus-within .dsh-fleet-row-quick-actions {
  opacity: 1;
  pointer-events: auto;
}

.dsh-fleet-row-sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  padding-left: 14px;
}

.dsh-fleet-row-brief {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11.5px;
  color: var(--fleet-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-row-inline-tags {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.dsh-fleet-row-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 5px;
  height: 16px;
  border-radius: 4px;
  font-size: 10px;
  font-family: var(--fleet-mono);
  background: var(--fleet-bg-subtle);
  color: var(--fleet-text-3);
  max-width: 90px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-row-tag--bot {
  color: var(--dsw-alias-chart-tools, #8b5cf6);
  background: color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 11%, transparent);
}

.dsh-fleet-row-tag--branch {
  color: var(--fleet-text-2);
}

.dsh-fleet-row-tag--remote {
  color: var(--dsw-alias-chart-system, #5856d6);
  background: color-mix(in srgb, var(--dsw-alias-chart-system, #5856d6) 11%, transparent);
}

/* Interactive Trees V7: 1px hover-highlighted indent guides, focus ring, collapsed rollups */
.dsh-fleet-tree-guides {
  position: relative;
}

.dsh-fleet-tree-branch {
  position: relative;
  border-left: 1px solid var(--dsw-alias-border-l1, var(--fleet-border));
  transition: border-color 120ms ease-out;
}

.dsh-fleet-tree-branch:hover,
.dsh-fleet-tree-branch--active {
  border-left-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--fleet-accent)) 55%, var(--fleet-border-strong));
}

.dsh-fleet-tree-node {
  outline: none;
  border-radius: 7px;
  transition: box-shadow 110ms ease-out, background 110ms ease-out;
}

.dsh-fleet-tree-node--focused,
.dsh-fleet-tree-node:focus-visible {
  box-shadow: inset 0 0 0 1.5px var(--dsw-alias-state-business-primary, var(--fleet-accent));
}

.dsh-fleet-tree-rollup {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 10.5px;
  color: var(--fleet-text-3);
  flex-shrink: 0;
}

.dsh-fleet-tree-rollup-item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.dsh-fleet-tree-rollup-count {
  padding: 0 5px;
  border-radius: 999px;
  background: var(--fleet-bg-subtle);
  color: var(--fleet-text-3);
  font-size: 10.5px;
}

.dsh-fleet-roster-tree-toggle--tab {
  font-size: 11px;
  color: var(--fleet-text-3);
  padding: 3px 6px;
}

/* Hover Card, Inspector, Topology & Velocity Chart V7 */
.dsh-fleet-hover-card-runtime-wrap {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-l2, var(--fleet-bg-subtle));
}

.dsh-fleet-hover-card-runtime {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 11px;
  color: var(--dsw-alias-label-primary, var(--fleet-text));
}

.dsh-fleet-hover-card-swarm {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--dsw-alias-chart-tools, #8b5cf6);
}

.dsh-fleet-inspector-identity {
  min-width: 0;
}

.dsh-fleet-inspector-swarm {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 28%, var(--fleet-border));
  background: color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 6%, var(--fleet-bg));
  margin-top: 6px;
}

.dsh-fleet-inspector-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.dsh-fleet-topology-swarm-node {
  border-color: color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 34%, var(--fleet-border));
  background: color-mix(in srgb, var(--dsw-alias-chart-tools, #8b5cf6) 5%, var(--fleet-bg));
}

.dsh-fleet-chart-velocity-strip {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

/* Quartz Dark Portal Overrides (outside .dsh-fleet-root) */
@media (prefers-color-scheme: dark) {
  .dsh-fleet-hover-card,
  .dsh-fleet-palette-surface,
  .dsh-fleet-risk-dialog,
  .dsh-fleet-risk-modal,
  .dsh-fleet-context-menu,
  .dsh-fleet-dock-portal-popover {
    background: var(--dsw-specific-menu, #1e1f24);
    border-color: var(--dsw-alias-border-l3, rgba(255, 255, 255, 0.14));
    color: var(--dsw-alias-label-primary, #f2f2f7);
  }
  .dsh-fleet-palette-group-head {
    background: var(--dsw-specific-menu, #1e1f24);
  }
  .dsh-fleet-hover-chip,
  .dsh-fleet-palette-kbd {
    background: var(--dsw-alias-bg-l2, rgba(255, 255, 255, 0.08));
    border-color: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.12));
    color: var(--dsw-alias-label-secondary, #c7c7cc);
  }
}

[data-theme="dark"] .dsh-fleet-hover-card,
.dark .dsh-fleet-hover-card,
[data-theme="dark"] .dsh-fleet-palette-surface,
.dark .dsh-fleet-palette-surface,
[data-theme="dark"] .dsh-fleet-risk-dialog,
.dark .dsh-fleet-risk-dialog,
[data-theme="dark"] .dsh-fleet-risk-modal,
.dark .dsh-fleet-risk-modal,
[data-theme="dark"] .dsh-fleet-context-menu,
.dark .dsh-fleet-context-menu,
[data-theme="dark"] .dsh-fleet-dock-portal-popover,
.dark .dsh-fleet-dock-portal-popover {
  background: var(--dsw-specific-menu, #1e1f24);
  border-color: var(--dsw-alias-border-l3, rgba(255, 255, 255, 0.14));
  color: var(--dsw-alias-label-primary, #f2f2f7);
}

[data-theme="dark"] .dsh-fleet-palette-group-head,
.dark .dsh-fleet-palette-group-head {
  background: var(--dsw-specific-menu, #1e1f24);
}

/* =====================================================================
   V8 macOS Sequoia Light + Quartz Dark Design System
   Covers: IconTile, FileTypeIcon, Calm Shell Dot, Compact Roster,
   Mission Control ECharts 5 + Three.js 3D Galaxy, Interactive Mermaid,
   Rich Markdown (Nested Lists / file:// Chips / Chartable GFM Tables),
   Humanized Tool Badges, Editorial Assistant Micro-Header, Frosted Dock,
   2D Pan/Zoom Dot-Grid Topology + Animated Flow Edges & NodeDetailSheet
   ===================================================================== */

/* ---- Calm Shell Dot (NEVER red/coral) ---- */
.dsh-fleet-dot.dsh-fleet-dot--shell,
.dsh-fleet-dot--shell {
  background: var(--fleet-c-slate, #8e8e93) !important;
  opacity: 0.72;
  animation: none !important;
}

/* ---- macOS Sequoia Tinted Icon Tiles & File Type Icons ---- */
.dsh-fleet-icon-tile {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: transform 140ms ease-out, box-shadow 140ms ease-out;
}

.dsh-fleet-icon-tile--blue { color: var(--fleet-c-blue, #007aff); }
.dsh-fleet-icon-tile--indigo { color: var(--fleet-c-indigo, #5856d6); }
.dsh-fleet-icon-tile--teal { color: var(--fleet-c-teal, #00a3bf); }
.dsh-fleet-icon-tile--emerald { color: var(--fleet-c-emerald, #28a745); }
.dsh-fleet-icon-tile--amber { color: var(--fleet-c-amber, #ff9500); }
.dsh-fleet-icon-tile--coral { color: var(--fleet-c-coral, #ff3b30); }
.dsh-fleet-icon-tile--violet { color: var(--fleet-c-violet, #af52de); }
.dsh-fleet-icon-tile--slate { color: var(--fleet-c-slate, #8e8e93); }

.dsh-fleet-file-icon {
  flex-shrink: 0;
  display: inline-block;
  vertical-align: middle;
}

.dsh-fleet-file-icon--ts { color: #3178c6; }
.dsh-fleet-file-icon--js { color: #e5a00d; }
.dsh-fleet-file-icon--py { color: #2bbac5; }
.dsh-fleet-file-icon--go { color: #00add8; }
.dsh-fleet-file-icon--rs { color: #e85d4a; }
.dsh-fleet-file-icon--config { color: #af52de; }
.dsh-fleet-file-icon--doc { color: #5e5ce6; }
.dsh-fleet-file-icon--style { color: #ec4899; }
.dsh-fleet-file-icon--shell { color: #30d158; }
.dsh-fleet-file-icon--other { color: var(--fleet-c-slate, #8e8e93); }

/* ---- Shared macOS Sequoia Frosted Glass Surface & Pill Segmented Controls ---- */
.dsh-fleet-glass-card {
  position: relative;
  border-radius: 14px;
  border: 0.5px solid var(--fleet-glass-border, var(--fleet-border));
  background: var(--fleet-surface-glass, var(--fleet-card));
  backdrop-filter: blur(20px) saturate(165%);
  -webkit-backdrop-filter: blur(20px) saturate(165%);
  box-shadow: var(--fleet-specular-top), var(--fleet-glass-shadow);
  transition: border-color 150ms ease-out, box-shadow 150ms ease-out, transform 150ms ease-out;
}

.dsh-fleet-glass-card:hover {
  border-color: var(--fleet-border-strong);
  box-shadow: var(--fleet-specular-top), var(--fleet-glass-shadow-hover);
}

.dsh-fleet-mac-segmented {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2.5px;
  border-radius: 9px;
  border: 0.5px solid var(--fleet-border);
  background: color-mix(in srgb, var(--fleet-bg-subtle) 84%, transparent);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
}

.dsh-fleet-mac-segmented--sm {
  padding: 2px;
  border-radius: 8px;
}

.dsh-fleet-mac-seg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 4px 10px;
  border: none;
  border-radius: 6.5px;
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.3;
  cursor: pointer;
  white-space: nowrap;
  transition: background 140ms ease-out, color 140ms ease-out, box-shadow 140ms ease-out;
}

.dsh-fleet-mac-segmented--sm .dsh-fleet-mac-seg-btn {
  padding: 2.5px 8px;
  font-size: 11px;
  border-radius: 6px;
}

.dsh-fleet-mac-seg-btn:hover:not(.dsh-fleet-mac-seg-btn--active) {
  color: var(--fleet-text);
  background: color-mix(in srgb, var(--fleet-bg-hover) 70%, transparent);
}

.dsh-fleet-mac-seg-btn--active {
  background: var(--fleet-bg);
  color: var(--fleet-accent);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08), inset 0 0.5px 0 rgba(255, 255, 255, 0.5);
}

.dsh-fleet-select--sm {
  height: 24px;
  padding: 1px 7px;
  font-size: 11px;
  border-radius: 6px;
}

.dsh-fleet-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

/* ---- Compact macOS Sequoia Roster Sidebar (V8) ---- */
.dsh-fleet-roster--compact .dsh-fleet-roster-controls--compact {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 9px 7px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: color-mix(in srgb, var(--fleet-bg-elev) 58%, var(--fleet-bg));
  flex-shrink: 0;
}

.dsh-fleet-roster-row--primary,
.dsh-fleet-roster-row--secondary,
.dsh-fleet-roster-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex-wrap: nowrap;
}

.dsh-fleet-roster-row--secondary {
  flex-wrap: nowrap;
}

.dsh-fleet-roster--compact .dsh-fleet-roster-head.dsh-fleet-roster-row--primary {
  flex-wrap: nowrap;
  gap: 4px;
}

.dsh-fleet-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1 1 0%;
  min-width: 0;
}

.dsh-fleet-search-icon {
  position: absolute;
  left: 8px;
  color: var(--fleet-text-3);
  pointer-events: none;
  display: inline-flex;
  align-items: center;
}

.dsh-fleet-search-wrap .dsh-fleet-search {
  width: 100%;
  flex: 1 1 0%;
  min-width: 0;
  padding: 4px 8px 4px 25px;
  height: 27px;
  border-radius: 8px;
  font-size: 12px;
}

.dsh-fleet-roster--compact .dsh-fleet-roster-segmented {
  flex-shrink: 0;
  padding: 2px;
}

.dsh-fleet-roster--compact .dsh-fleet-roster-segmented .dsh-fleet-segmented-btn {
  padding: 2px 5px;
  font-size: 10.5px;
  white-space: nowrap;
}

.dsh-fleet-roster--compact .dsh-fleet-hide-shells-btn {
  width: 23px;
  height: 24px;
}

.dsh-fleet-btn--icon,
.dsh-fleet-roster-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 7px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text-2);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 120ms ease-out, border-color 120ms ease-out, color 120ms ease-out;
}

.dsh-fleet-btn--icon:hover:not(:disabled),
.dsh-fleet-roster-icon-btn:hover:not(:disabled) {
  background: var(--fleet-bg-hover);
  border-color: var(--fleet-border-strong);
  color: var(--fleet-text);
}

.dsh-fleet-roster-icon-btn.dsh-fleet-btn--active,
.dsh-fleet-roster-icon-btn[aria-pressed="true"] {
  background: color-mix(in srgb, var(--fleet-accent) 12%, var(--fleet-bg));
  border-color: color-mix(in srgb, var(--fleet-accent) 42%, transparent);
  color: var(--fleet-accent);
}

.dsh-fleet-host-select {
  flex: 1 1 68px;
  min-width: 58px;
  height: 24px;
  padding: 0 4px;
  border-radius: 7px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-size: 11px;
  outline: none;
  cursor: pointer;
}

.dsh-fleet-host-select:focus {
  border-color: var(--fleet-accent);
}

.dsh-fleet-needs-me-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 24px;
  padding: 0 5px;
  border-radius: 7px;
  border: 0.5px solid color-mix(in srgb, var(--fleet-c-amber, #ff9500) 40%, transparent);
  background: color-mix(in srgb, var(--fleet-c-amber, #ff9500) 11%, transparent);
  color: var(--fleet-c-amber, #ff9500);
  font-size: 10.5px;
  font-weight: 560;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background 120ms ease-out, border-color 120ms ease-out;
}

.dsh-fleet-needs-me-btn:hover {
  background: color-mix(in srgb, var(--fleet-c-amber, #ff9500) 18%, transparent);
}

.dsh-fleet-needs-me-btn[aria-pressed="true"] {
  background: var(--fleet-c-amber, #ff9500);
  color: #ffffff;
  border-color: transparent;
}

.dsh-fleet-row--shell {
  opacity: 0.84;
}

.dsh-fleet-row--shell:hover,
.dsh-fleet-row--shell.dsh-fleet-row--selected {
  opacity: 1;
}

.dsh-fleet-roster-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 9px;
  border-top: 0.5px solid var(--fleet-border);
  background: color-mix(in srgb, var(--fleet-bg-elev) 75%, var(--fleet-bg));
  flex-shrink: 0;
}

.dsh-fleet-roster-footer-count {
  font-size: 10.5px;
  color: var(--fleet-text-3);
  white-space: nowrap;
  flex-shrink: 0;
}

.dsh-fleet-policy-row--compact {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11px;
  color: var(--fleet-text-2);
}

.dsh-fleet-policy-row--compact .dsh-fleet-select {
  flex: 1 1 auto;
  min-width: 0;
  height: 23px;
  padding: 0 6px;
  font-size: 11px;
}

/* ---- V8 Mission Control Dashboard, KPI Spark Cards, ECharts 5 & Three.js 3D Scene ---- */
.dsh-fleet-monitor--v8 {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px 16px 24px;
  min-width: 0;
  position: relative;
}

.dsh-fleet-monitor-head-left,
.dsh-fleet-monitor-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.dsh-fleet-monitor-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.dsh-fleet-monitor-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
}

.dsh-fleet-monitor-title {
  font-size: 15px;
  font-weight: 640;
  letter-spacing: -0.015em;
  color: var(--fleet-text);
}

.dsh-fleet-monitor-subtitle {
  font-size: 11.5px;
  color: var(--fleet-text-3);
}

.dsh-fleet-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  min-width: 0;
}

@media (max-width: 1120px) {
  .dsh-fleet-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 640px) {
  .dsh-fleet-kpi-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.dsh-fleet-kpi-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px 10px;
  border-radius: 14px;
  border: 0.5px solid var(--fleet-glass-border, var(--fleet-border));
  background: var(--fleet-surface-glass, var(--fleet-card));
  backdrop-filter: blur(20px) saturate(165%);
  -webkit-backdrop-filter: blur(20px) saturate(165%);
  box-shadow: var(--fleet-specular-top), var(--fleet-glass-shadow);
  min-width: 0;
  transition: border-color 150ms ease-out, box-shadow 150ms ease-out, transform 150ms ease-out;
}

.dsh-fleet-kpi-card--clickable {
  cursor: pointer;
}

.dsh-fleet-kpi-card--clickable:hover {
  transform: translateY(-1px);
  border-color: var(--fleet-border-strong);
  box-shadow: var(--fleet-specular-top), var(--fleet-glass-shadow-hover);
}

.dsh-fleet-kpi-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dsh-fleet-kpi-card-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 560;
  color: var(--fleet-text-2);
  min-width: 0;
}

.dsh-fleet-kpi-delta {
  font-size: 10.5px;
  font-weight: 580;
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fleet-accent) 10%, transparent);
  color: var(--fleet-accent);
  white-space: nowrap;
  flex-shrink: 0;
}

.dsh-fleet-kpi-card-body {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.dsh-fleet-kpi-card-figures {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.dsh-fleet-kpi-value {
  font-size: 22px;
  font-weight: 660;
  letter-spacing: -0.025em;
  line-height: 1.15;
  color: var(--fleet-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-kpi-sub {
  font-size: 11px;
  color: var(--fleet-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-kpi-spark {
  width: 96px;
  min-width: 84px;
  height: 44px;
  flex-shrink: 0;
}

.dsh-fleet-monitor-grid-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.16fr) minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.dsh-fleet-monitor-grid-split {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  min-width: 0;
}

.dsh-fleet-monitor-grid-weighted {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

@media (max-width: 1040px) {
  .dsh-fleet-monitor-grid-hero,
  .dsh-fleet-monitor-grid-split,
  .dsh-fleet-monitor-grid-weighted {
    grid-template-columns: minmax(0, 1fr);
  }
}

.dsh-fleet-monitor-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px 15px 14px;
  min-width: 0;
  overflow: hidden;
}

.dsh-fleet-hero-spatial {
  padding-bottom: 13px;
}

.dsh-fleet-monitor-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.dsh-fleet-monitor-card-title-group {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex-wrap: wrap;
}

.dsh-fleet-monitor-card-title {
  font-size: 13px;
  font-weight: 620;
  letter-spacing: -0.01em;
  color: var(--fleet-text);
}

.dsh-fleet-monitor-card-meta {
  font-size: 11px;
  color: var(--fleet-text-3);
}

.dsh-fleet-monitor-card-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.dsh-fleet-monitor-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 92px;
  font-size: 12px;
  color: var(--fleet-text-3);
}

.dsh-fleet-monitor-events {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 300px;
  overflow-y: auto;
}

.dsh-fleet-monitor-event-row {
  display: grid;
  grid-template-columns: 56px auto minmax(110px, 190px) minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--fleet-text);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.dsh-fleet-monitor-event-row:disabled {
  cursor: default;
  opacity: 0.78;
}

.dsh-fleet-monitor-event-time {
  font-size: 11px;
  color: var(--fleet-text-3);
  white-space: nowrap;
}

.dsh-fleet-monitor-event-tag {
  font-size: 10.5px;
  padding: 1px 7px;
  justify-self: start;
}

.dsh-fleet-monitor-event-agent {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 540;
  min-width: 0;
}

.dsh-fleet-monitor-event-msg {
  font-size: 11.5px;
  color: var(--fleet-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---- ECharts 5 Containers ---- */
.dsh-fleet-echart-box {
  position: relative;
  width: 100%;
  min-width: 0;
  min-height: 44px;
}

.dsh-fleet-echart-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 120px;
  border-radius: 10px;
  border: 0.5px dashed var(--fleet-border);
  background: color-mix(in srgb, var(--fleet-bg-elev) 65%, transparent);
  color: var(--fleet-text-3);
  font-size: 12px;
  text-align: center;
  padding: 14px;
}

.dsh-fleet-echart-area,
.dsh-fleet-echart-donut,
.dsh-fleet-echart-sankey,
.dsh-fleet-echart-token-bar,
.dsh-fleet-echart-scatter,
.dsh-fleet-echart-treemap,
.dsh-fleet-echart-heatmap,
.dsh-fleet-echart-inline-table,
.dsh-fleet-echart-mermaid {
  width: 100%;
  min-width: 0;
}

.dsh-fleet-echart-radar-wrap,
.dsh-fleet-echart-latency-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.dsh-fleet-echart-subtoolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.dsh-fleet-echart-select-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--fleet-text-3);
}

.dsh-fleet-echart-pills {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.dsh-fleet-echart-meta {
  font-size: 11px;
  color: var(--fleet-text-3);
}

/* ---- Three.js 3D Spatial Galaxy Scene & Translucent HUD ---- */
.dsh-fleet-three-scene {
  position: relative;
  width: 100%;
  min-height: 280px;
  border-radius: 12px;
  overflow: hidden;
  border: 0.5px solid var(--fleet-border);
  user-select: none;
  touch-action: none;
}

.dsh-fleet-three-scene--light {
  background: radial-gradient(120% 100% at 50% 0%, #f5f7fb 0%, #eef1f7 62%, #e8ecf4 100%);
}

.dsh-fleet-three-scene--dark {
  background: radial-gradient(120% 100% at 50% 0%, #151924 0%, #0f121a 60%, #0b0d13 100%);
}

.dsh-fleet-three-scene--topology {
  min-height: 500px;
  border-radius: 14px;
}

.dsh-fleet-three-canvas {
  display: block;
  width: 100%;
  height: 100%;
  cursor: grab;
}

.dsh-fleet-three-canvas:active {
  cursor: grabbing;
}

.dsh-fleet-three-topbar {
  position: absolute;
  top: 10px;
  left: 10px;
  right: 10px;
  z-index: 8;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  pointer-events: none;
}

.dsh-fleet-three-hud-group {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  pointer-events: none;
}

.dsh-fleet-three-hud-group > * {
  pointer-events: auto;
}

.dsh-fleet-three-hud {
  position: absolute;
  z-index: 8;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  pointer-events: none;
}

.dsh-fleet-three-hud > * {
  pointer-events: auto;
}

.dsh-fleet-three-hud--tl { top: 10px; left: 10px; }
.dsh-fleet-three-hud--tr { top: 10px; right: 10px; }
.dsh-fleet-three-hud--bl { bottom: 10px; left: 10px; }
.dsh-fleet-three-hud--br { bottom: 10px; right: 10px; }

.dsh-fleet-three-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 0.5px solid var(--fleet-glass-border, var(--fleet-border));
  background: color-mix(in srgb, var(--fleet-bg) 78%, transparent);
  backdrop-filter: blur(14px) saturate(160%);
  -webkit-backdrop-filter: blur(14px) saturate(160%);
  color: var(--fleet-text-2);
  font-size: 11px;
  font-weight: 540;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
}

.dsh-fleet-three-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  display: inline-block;
}

.dsh-fleet-three-hud-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-glass-border, var(--fleet-border));
  background: color-mix(in srgb, var(--fleet-bg) 80%, transparent);
  backdrop-filter: blur(14px) saturate(160%);
  -webkit-backdrop-filter: blur(14px) saturate(160%);
  color: var(--fleet-text-2);
  font-size: 11px;
  font-weight: 520;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
  transition: background 130ms ease-out, color 130ms ease-out, border-color 130ms ease-out;
}

.dsh-fleet-three-hud-btn--icon {
  width: 26px;
  padding: 0;
}

.dsh-fleet-three-hud-btn:hover {
  background: var(--fleet-bg);
  color: var(--fleet-text);
  border-color: var(--fleet-border-strong);
}

.dsh-fleet-three-hud-btn--active {
  color: var(--fleet-accent);
  border-color: color-mix(in srgb, var(--fleet-accent) 45%, transparent);
  background: color-mix(in srgb, var(--fleet-accent) 14%, var(--fleet-bg));
}

.dsh-fleet-three-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fleet-bg) 74%, transparent);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border: 0.5px solid var(--fleet-border);
  font-size: 10.5px;
  color: var(--fleet-text-2);
}

.dsh-fleet-three-hint {
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fleet-bg) 72%, transparent);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  font-size: 10.5px;
  color: var(--fleet-text-3);
}

.dsh-fleet-three-empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--fleet-text-3);
  font-size: 12.5px;
  pointer-events: none;
}

.dsh-fleet-three-tooltip {
  position: absolute;
  z-index: 16;
  max-width: 250px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 0.5px solid var(--fleet-glass-border, var(--fleet-border-strong));
  background: var(--fleet-glass-sheet, var(--fleet-menu-bg));
  backdrop-filter: blur(18px) saturate(175%);
  -webkit-backdrop-filter: blur(18px) saturate(175%);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.18), var(--fleet-specular-top);
  color: var(--fleet-text);
  pointer-events: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dsh-fleet-three-tooltip-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dsh-fleet-three-tooltip-title {
  font-size: 12px;
  font-weight: 620;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-three-tooltip-meta {
  font-size: 10.5px;
  color: var(--fleet-text-3);
}

.dsh-fleet-three-tooltip-brief {
  font-size: 11px;
  line-height: 1.42;
  color: var(--fleet-text-2);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.dsh-fleet-three-tooltip-hint {
  font-size: 10px;
  color: var(--fleet-accent);
  opacity: 0.9;
}

/* ---- V8 Editorial Assistant Micro-Header (Stage Transcript) ---- */
.dsh-fleet-prose-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 22px;
  margin-bottom: 2px;
}

.dsh-fleet-prose-identity {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11.5px;
  color: var(--fleet-text-2);
}

.dsh-fleet-prose-model {
  font-weight: 590;
  color: var(--fleet-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 240px;
}

.dsh-fleet-prose-badge {
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  height: 17px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 540;
  color: var(--fleet-c-emerald, #28a745);
  background: color-mix(in srgb, var(--fleet-c-emerald, #28a745) 11%, transparent);
}

.dsh-fleet-prose-time {
  font-size: 11px;
  color: var(--fleet-text-3);
  white-space: nowrap;
}

.dsh-fleet-prose-copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  border: 0.5px solid transparent;
  background: transparent;
  color: var(--fleet-text-3);
  font-size: 11px;
  cursor: pointer;
  opacity: 0;
  transition: opacity 130ms ease-out, background 120ms ease-out, color 120ms ease-out, border-color 120ms ease-out;
}

.dsh-fleet-frame-prose:hover .dsh-fleet-prose-copy-btn,
.dsh-fleet-frame-prose:focus-within .dsh-fleet-prose-copy-btn {
  opacity: 1;
}

.dsh-fleet-prose-copy-btn:hover {
  background: var(--fleet-bg-hover);
  border-color: var(--fleet-border);
  color: var(--fleet-text);
}

/* ---- V8 Native Mermaid Diagrams & Fullscreen Modal ---- */
.dsh-fleet-mermaid-card {
  margin: 10px 0;
  border-radius: 12px;
  border: 0.5px solid var(--fleet-glass-border, var(--fleet-border));
  background: var(--fleet-surface-glass, var(--fleet-bg-elev));
  backdrop-filter: blur(16px) saturate(155%);
  -webkit-backdrop-filter: blur(16px) saturate(155%);
  box-shadow: var(--fleet-specular-top), var(--fleet-glass-shadow);
  overflow: hidden;
}

.dsh-fleet-mermaid-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 11px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: color-mix(in srgb, var(--fleet-bg-elev) 74%, transparent);
}

.dsh-fleet-mermaid-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--fleet-text);
}

.dsh-fleet-mermaid-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 580;
  color: var(--fleet-c-indigo, #5856d6);
  background: color-mix(in srgb, var(--fleet-c-indigo, #5856d6) 11%, transparent);
}

.dsh-fleet-mermaid-fallback-tag {
  font-size: 10.5px;
  color: var(--fleet-text-3);
}

.dsh-fleet-mermaid-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.dsh-fleet-mermaid-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-subtle);
}

.dsh-fleet-mermaid-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.dsh-fleet-mermaid-seg-btn--active {
  background: var(--fleet-bg);
  color: var(--fleet-accent);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.dsh-fleet-mermaid-canvas {
  padding: 12px;
  overflow-x: auto;
  display: flex;
  justify-content: center;
  background: color-mix(in srgb, var(--fleet-bg) 55%, transparent);
}

.dsh-fleet-mermaid-code-wrap {
  padding: 0;
}

.dsh-fleet-mermaid-echarts {
  width: 100%;
  min-width: 280px;
}

.dsh-fleet-mermaid-svg {
  display: block;
  max-width: 100%;
  height: auto;
}

.dsh-fleet-mermaid-subgraph {
  transition: opacity 140ms ease-out;
}

.dsh-fleet-mermaid-edge {
  transition: stroke 140ms ease-out;
}

.dsh-fleet-mermaid-node {
  transition: transform 140ms ease-out;
}

.dsh-fleet-mermaid-source {
  margin: 0;
  padding: 10px 12px;
  overflow-x: auto;
  font-family: var(--fleet-mono);
  font-size: 12px;
  line-height: 1.5;
  color: var(--fleet-text);
  background: transparent;
}

.dsh-fleet-mermaid-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1350;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.44);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.dsh-fleet-mermaid-modal {
  width: min(1040px, calc(100vw - 48px));
  max-height: calc(100vh - 64px);
  border-radius: 16px;
  border: 0.5px solid var(--fleet-glass-border, var(--fleet-border-strong));
  background: var(--fleet-glass-sheet, var(--fleet-bg));
  backdrop-filter: blur(26px) saturate(180%);
  -webkit-backdrop-filter: blur(26px) saturate(180%);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.28), var(--fleet-specular-top);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: dsh-fleet-pop-in 150ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-mermaid-modal-body {
  flex: 1 1 auto;
  overflow: auto;
  padding: 18px;
  display: flex;
  justify-content: center;
  align-items: flex-start;
}

/* ---- V8 Rich Markdown: file:// Chips, External Links, Progress Pills, Nested Lists, Chartable GFM Tables ---- */
.dsh-fleet-md-file-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  margin: 0 1px;
  border-radius: 6px;
  border: 0.5px solid color-mix(in srgb, var(--fleet-accent) 26%, var(--fleet-border));
  background: color-mix(in srgb, var(--fleet-accent) 7%, var(--fleet-bg-elev));
  color: var(--fleet-text);
  font-family: var(--fleet-mono);
  font-size: 12px;
  line-height: 1.45;
  vertical-align: baseline;
  cursor: pointer;
  max-width: 100%;
  transition: background 120ms ease-out, border-color 120ms ease-out, color 120ms ease-out;
}

.dsh-fleet-md-file-chip:hover {
  background: color-mix(in srgb, var(--fleet-accent) 14%, var(--fleet-bg));
  border-color: var(--fleet-accent);
  color: var(--fleet-accent);
}

.dsh-fleet-md-file-chip-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 300px;
}

.dsh-fleet-md-file-chip-lines {
  font-size: 10.5px;
  color: var(--fleet-text-3);
  font-variant-numeric: tabular-nums;
}

.dsh-fleet-md-ext-link {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  color: var(--fleet-accent);
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, var(--fleet-accent) 42%, transparent);
  text-underline-offset: 2px;
}

.dsh-fleet-md-ext-link:hover {
  text-decoration-color: var(--fleet-accent);
}

.dsh-fleet-md-ext-icon {
  opacity: 0.72;
  vertical-align: middle;
}

.dsh-fleet-md-progress-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 1px 8px;
  border-radius: 999px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  font-size: 11px;
  vertical-align: middle;
}

.dsh-fleet-md-progress-track {
  display: inline-block;
  width: 56px;
  height: 5px;
  border-radius: 999px;
  background: var(--fleet-bg-subtle);
  overflow: hidden;
}

.dsh-fleet-md-progress-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--fleet-c-blue, #007aff), var(--fleet-c-indigo, #5856d6));
}

.dsh-fleet-md-progress-pct {
  font-family: var(--fleet-mono);
  font-size: 10.5px;
  font-weight: 560;
  color: var(--fleet-text-2);
}

/* Multi-level Recursive Lists */
.dsh-fleet-md-list {
  margin: 5px 0 10px;
  padding-left: 20px;
}

.dsh-fleet-md-list--nested {
  margin: 4px 0 4px;
  padding-left: 18px;
  border-left: 1px solid color-mix(in srgb, var(--fleet-border) 78%, transparent);
}

.dsh-fleet-md-list--d0 { list-style-type: disc; }
ol.dsh-fleet-md-list--d0 { list-style-type: decimal; }
.dsh-fleet-md-list--d1 { list-style-type: circle; }
ol.dsh-fleet-md-list--d1 { list-style-type: lower-alpha; }
.dsh-fleet-md-list--d2,
.dsh-fleet-md-list--d3 { list-style-type: square; }
ol.dsh-fleet-md-list--d2,
ol.dsh-fleet-md-list--d3 { list-style-type: lower-roman; }

.dsh-fleet-md-list.dsh-fleet-md-tasklist {
  list-style: none;
  padding-left: 4px;
}

.dsh-fleet-md-list-item {
  margin-bottom: 4px;
  line-height: 1.6;
}

.dsh-fleet-md-list-content {
  display: inline;
}

.dsh-fleet-md-list-children {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dsh-fleet-md-task-row {
  display: flex;
  align-items: flex-start;
  gap: 7px;
}

/* GFM Chartable Tables & Inline Percent Bars */
.dsh-fleet-md-table-card {
  margin: 10px 0;
  border-radius: 12px;
  border: 0.5px solid var(--fleet-glass-border, var(--fleet-border));
  background: var(--fleet-surface-glass, var(--fleet-bg-elev));
  box-shadow: var(--fleet-specular-top), var(--fleet-glass-shadow);
  overflow: hidden;
}

.dsh-fleet-md-table-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: color-mix(in srgb, var(--fleet-bg-elev) 78%, transparent);
}

.dsh-fleet-md-table-meta {
  font-size: 11px;
  color: var(--fleet-text-3);
}

.dsh-fleet-md-table-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-subtle);
}

.dsh-fleet-md-table-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.dsh-fleet-md-table-seg-btn--active {
  background: var(--fleet-bg);
  color: var(--fleet-accent);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.dsh-fleet-md-table-scroll {
  width: 100%;
  overflow-x: auto;
}

.dsh-fleet-md-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  line-height: 1.48;
}

.dsh-fleet-md-table th {
  padding: 7px 11px;
  font-weight: 600;
  font-size: 11.5px;
  color: var(--fleet-text-2);
  background: color-mix(in srgb, var(--fleet-bg-subtle) 65%, transparent);
  border-bottom: 0.5px solid var(--fleet-border);
  white-space: nowrap;
}

.dsh-fleet-md-table td {
  padding: 7px 11px;
  border-bottom: 0.5px solid color-mix(in srgb, var(--fleet-border) 68%, transparent);
  color: var(--fleet-text);
  vertical-align: middle;
}

.dsh-fleet-md-table tbody tr:last-child td {
  border-bottom: none;
}

.dsh-fleet-md-table tbody tr:hover td {
  background: color-mix(in srgb, var(--fleet-accent) 4%, transparent);
}

.dsh-fleet-md-td-num {
  font-variant-numeric: tabular-nums;
  font-family: var(--fleet-mono);
  font-size: 12px;
}

.dsh-fleet-md-pct-cell {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  min-width: 66px;
  padding: 2px 6px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--fleet-accent) 6%, transparent);
  overflow: hidden;
}

.dsh-fleet-md-pct-bar {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--fleet-accent) 18%, transparent);
  border-radius: 5px;
  pointer-events: none;
}

.dsh-fleet-md-pct-val {
  position: relative;
  z-index: 1;
  font-weight: 560;
}

.dsh-fleet-md-table-chart {
  padding: 10px 12px;
}

/* Humanized Tool Badges */
.dsh-fleet-work-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 7px 1px 3px;
  border-radius: 7px;
  font-size: 11px;
  font-weight: 560;
  flex-shrink: 0;
}

.dsh-fleet-work-badge--blue { background: color-mix(in srgb, var(--fleet-c-blue, #007aff) 10%, transparent); color: var(--fleet-c-blue, #007aff); }
.dsh-fleet-work-badge--indigo { background: color-mix(in srgb, var(--fleet-c-indigo, #5856d6) 10%, transparent); color: var(--fleet-c-indigo, #5856d6); }
.dsh-fleet-work-badge--teal { background: color-mix(in srgb, var(--fleet-c-teal, #00a3bf) 10%, transparent); color: var(--fleet-c-teal, #00a3bf); }
.dsh-fleet-work-badge--emerald { background: color-mix(in srgb, var(--fleet-c-emerald, #28a745) 10%, transparent); color: var(--fleet-c-emerald, #28a745); }
.dsh-fleet-work-badge--amber { background: color-mix(in srgb, var(--fleet-c-amber, #ff9500) 11%, transparent); color: var(--fleet-c-amber, #ff9500); }
.dsh-fleet-work-badge--coral { background: color-mix(in srgb, var(--fleet-c-coral, #ff3b30) 11%, transparent); color: var(--fleet-c-coral, #ff3b30); }
.dsh-fleet-work-badge--violet { background: color-mix(in srgb, var(--fleet-c-violet, #af52de) 11%, transparent); color: var(--fleet-c-violet, #af52de); }
.dsh-fleet-work-badge--slate { background: color-mix(in srgb, var(--fleet-c-slate, #8e8e93) 12%, transparent); color: var(--fleet-text-2); }

.dsh-fleet-work-verb--humanized {
  font-weight: 580;
  letter-spacing: -0.005em;
}

/* ---- V8 Frosted Composer Dock: Branch, Context Footer Source & Amber Warnings ---- */
.dsh-fleet-dock--frosted {
  background: color-mix(in srgb, var(--fleet-bg) 82%, var(--fleet-bg-elev));
  backdrop-filter: blur(18px) saturate(160%);
  -webkit-backdrop-filter: blur(18px) saturate(160%);
}

.dsh-fleet-dock-badge--source {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fleet-c-indigo, #5856d6) 11%, transparent);
  color: var(--fleet-c-indigo, #5856d6);
}

.dsh-fleet-dock-badge--warn {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fleet-c-amber, #ff9500) 14%, transparent);
  color: var(--fleet-c-amber, #ff9500);
}

.dsh-fleet-context-footer-summary {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--fleet-bg-elev);
  border: 0.5px solid var(--fleet-border);
}

.dsh-fleet-dock-source-note {
  font-size: 11px;
  color: var(--fleet-text-3);
  line-height: 1.45;
}

.dsh-fleet-dock-hint-kbd {
  display: inline-block;
  padding: 0 5px;
  border-radius: 4px;
  border: 0.5px solid var(--fleet-border-strong);
  background: var(--fleet-bg-subtle);
  font-family: var(--fleet-mono);
  font-size: 10.5px;
  color: var(--fleet-text);
}

.dsh-fleet-dock-pill--branch {
  max-width: 165px;
}

.dsh-fleet-dock-branch-name {
  font-family: var(--fleet-mono);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-dock-pill--warning {
  color: var(--fleet-c-amber, #ff9500);
  border-color: color-mix(in srgb, var(--fleet-c-amber, #ff9500) 40%, transparent);
  background: color-mix(in srgb, var(--fleet-c-amber, #ff9500) 11%, transparent);
  font-weight: 560;
}

.dsh-fleet-dock-pill--warning:hover {
  background: color-mix(in srgb, var(--fleet-c-amber, #ff9500) 18%, transparent);
}

.dsh-fleet-dock-popover--warning {
  border-color: color-mix(in srgb, var(--fleet-c-amber, #ff9500) 36%, var(--fleet-border-strong));
}

.dsh-fleet-runtime-warn-text {
  color: var(--fleet-c-amber, #ff9500);
  font-weight: 560;
}

/* ---- V8 Topology 2D Infinite Dot-Grid Canvas, Flowing Edges & NodeDetailSheet ---- */
@keyframes dsh-fleet-edge-flow-dash {
  from { stroke-dashoffset: 24; }
  to { stroke-dashoffset: 0; }
}

.dsh-fleet-edge-flow {
  animation: dsh-fleet-edge-flow-dash 1.15s linear infinite;
}

.dsh-fleet-topology-hint {
  font-size: 11px;
  color: var(--fleet-text-3);
  white-space: nowrap;
}

.dsh-fleet-topology-body {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
}

.dsh-fleet-topology-3d-shell {
  width: 100%;
  min-height: 520px;
}

.dsh-fleet-topology-viewport {
  position: relative;
  width: 100%;
  height: clamp(560px, calc(100vh - 220px), 780px);
  min-height: 540px;
  border-radius: 14px;
  overflow: hidden;
  contain: layout paint;
  touch-action: none;
}

.dsh-fleet-topology-viewport--panning {
  cursor: grabbing !important;
}

.dsh-fleet-topology-stage {
  position: relative;
}

.dsh-fleet-topology-edges {
  pointer-events: none;
}

.dsh-fleet-topology-zoombar {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.dsh-fleet-topology-zoom-btn,
.dsh-fleet-topology-zoom-readout {
  min-height: 24px;
}

.dsh-fleet-topology-canvas-hint {
  user-select: none;
}

.dsh-fleet-topology-node--inspected,
.dsh-fleet-structure-node--inspected {
  border-color: var(--fleet-accent) !important;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--fleet-accent) 24%, transparent), var(--fleet-glass-shadow-hover) !important;
}

.dsh-fleet-structure-rename-btn {
  opacity: 0.72;
  transition: opacity 120ms ease-out;
}

.dsh-fleet-structure-rename-btn:hover {
  opacity: 1;
}

@keyframes dsh-fleet-sheet-slide-in {
  from {
    opacity: 0;
    transform: translateX(14px);
  }
  to {
    opacity: 1;
    transform: translateX(0);
  }
}

.dsh-fleet-node-sheet {
  animation: dsh-fleet-sheet-slide-in 170ms cubic-bezier(0.2, 0.8, 0.2, 1);
  scrollbar-width: thin;
}

.dsh-fleet-node-sheet--blue,
.dsh-fleet-node-sheet--amber,
.dsh-fleet-node-sheet--emerald,
.dsh-fleet-node-sheet--coral,
.dsh-fleet-node-sheet--slate {
  will-change: transform, opacity;
}

.dsh-fleet-node-sheet-accent { flex-shrink: 0; }
.dsh-fleet-node-sheet-head { flex-shrink: 0; }
.dsh-fleet-node-sheet-title { color: var(--fleet-text); }
.dsh-fleet-node-sheet-rename-input { font-family: inherit; }

.dsh-fleet-node-sheet-icon-btn:hover,
.dsh-fleet-node-sheet-close:hover {
  background: var(--fleet-bg-hover) !important;
  color: var(--fleet-text) !important;
}

.dsh-fleet-node-sheet-status-pill { white-space: nowrap; }

.dsh-fleet-node-sheet-body {
  scrollbar-width: thin;
  scrollbar-color: var(--dsh-scrollbar-thumb, rgba(128, 128, 128, 0.28)) transparent;
}

.dsh-fleet-node-sheet-brief-box,
.dsh-fleet-node-sheet-brief,
.dsh-fleet-node-sheet-runtime,
.dsh-fleet-node-sheet-metrics,
.dsh-fleet-node-sheet-coords,
.dsh-fleet-node-sheet-cwd,
.dsh-fleet-node-sheet-swarm,
.dsh-fleet-node-sheet-actions-trail,
.dsh-fleet-node-sheet-preview-wrap {
  min-width: 0;
}

.dsh-fleet-node-sheet-warning-pill:hover {
  background: color-mix(in srgb, var(--fleet-c-amber, #ff9500) 20%, transparent) !important;
}

.dsh-fleet-node-sheet-preview {
  scrollbar-width: thin;
}

.dsh-fleet-node-sheet-footer {
  flex-shrink: 0;
}

.dsh-fleet-node-sheet-enter-btn {
  box-shadow: 0 2px 8px color-mix(in srgb, var(--fleet-accent) 26%, transparent);
}

.dsh-fleet-node-sheet-secondary-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* Quartz Dark overrides for V8 portals / drawers / frosted pills */
@media (prefers-color-scheme: dark) {
  .dsh-fleet-node-sheet,
  .dsh-fleet-mermaid-modal {
    background: var(--dsw-specific-menu, rgba(26, 27, 34, 0.9));
    border-color: rgba(255, 255, 255, 0.14);
    color: var(--dsw-alias-label-primary, #f2f2f7);
  }
  .dsh-fleet-mac-seg-btn--active,
  .dsh-fleet-mermaid-seg-btn--active,
  .dsh-fleet-md-table-seg-btn--active {
    background: rgba(255, 255, 255, 0.11);
    color: #f2f2f7;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.28), inset 0 0.5px 0 rgba(255, 255, 255, 0.12);
  }
}

[data-theme="dark"] .dsh-fleet-node-sheet,
.dark .dsh-fleet-node-sheet,
[data-theme="dark"] .dsh-fleet-mermaid-modal,
.dark .dsh-fleet-mermaid-modal {
  background: var(--dsw-specific-menu, rgba(26, 27, 34, 0.9));
  border-color: rgba(255, 255, 255, 0.14);
  color: var(--dsw-alias-label-primary, #f2f2f7);
}

[data-theme="dark"] .dsh-fleet-mac-seg-btn--active,
.dark .dsh-fleet-mac-seg-btn--active,
[data-theme="dark"] .dsh-fleet-mermaid-seg-btn--active,
.dark .dsh-fleet-mermaid-seg-btn--active,
[data-theme="dark"] .dsh-fleet-md-table-seg-btn--active,
.dark .dsh-fleet-md-table-seg-btn--active {
  background: rgba(255, 255, 255, 0.11);
  color: #f2f2f7;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.28), inset 0 0.5px 0 rgba(255, 255, 255, 0.12);
}

/* Compact 24px bottom keyboard hint strip */
.dsh-fleet-hintbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  height: 24px;
  padding: 0 14px;
  border-top: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text-3);
  font-size: 11px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
  user-select: none;
}

@media (prefers-reduced-motion: reduce) {
  .dsh-fleet-dot--working,
  .dsh-fleet-spin,
  .dsh-fleet-edge-flow,
  .dsh-fleet-node-sheet,
  .dsh-fleet-mermaid-modal,
  .dsh-fleet-popover,
  .dsh-fleet-more-menu,
  .dsh-fleet-mention-menu,
  .dsh-fleet-bot-drawer,
  .dsh-fleet-spawn-drawer,
  .dsh-fleet-machines-drawer,
  .dsh-fleet-dock-popover,
  .dsh-fleet-handoff-composer,
  .dsh-fleet-context-menu,
  .dsh-fleet-menu-surface,
  .dsh-fleet-menu-skeleton-bar,
  .dsh-fleet-popup-card,
  .dsh-fleet-risk-dialog,
  .dsh-fleet-risk-modal,
  .dsh-fleet-hover-card,
  .dsh-fleet-palette-surface,
  .dsh-fleet-dock-portal-popover,
  .dsh-fleet-frame-enter,
  .dsh-fleet-live-presence-shimmer {
    animation: none;
  }
  .dsh-fleet-btn,
  .dsh-fleet-ghost-btn,
  .dsh-fleet-row,
  .dsh-fleet-tab,
  .dsh-fleet-more-item,
  .dsh-fleet-source-pill,
  .dsh-fleet-composer-chip,
  .dsh-fleet-composer-alert,
  .dsh-fleet-smart-composer,
  .dsh-fleet-composer-circle-btn,
  .dsh-fleet-send-circle,
  .dsh-fleet-stop-circle,
  .dsh-fleet-composer-chip-tag,
  .dsh-fleet-composer-chip-tag button,
  .dsh-fleet-mention-item,
  .dsh-fleet-reasoning-chev,
  .dsh-fleet-diff-filter,
  .dsh-fleet-split-handle::after,
  .dsh-fleet-scroll-bottom-btn,
  .dsh-fleet-tui-mode-btn,
  .dsh-fleet-tui-scroll-pill,
  .dsh-fleet-dock-pill,
  .dsh-fleet-notice-action,
  .dsh-fleet-chart-legend-row,
  .dsh-fleet-chart-token-row,
  .dsh-fleet-chart-machine-row,
  .dsh-fleet-chart-swimlane-row,
  .dsh-fleet-monitor-card,
  .dsh-fleet-monitor-filter-chip,
  .dsh-fleet-monitor-event-row,
  .dsh-fleet-topology-ws,
  .dsh-fleet-topology-node,
  .dsh-fleet-topology-gate,
  .dsh-fleet-topology-host-pill,
  .dsh-fleet-segmented-btn,
  .dsh-fleet-roster-tree-toggle,
  .dsh-fleet-context-menu-item,
  .dsh-fleet-menu-item,
  .dsh-fleet-palette-item,
  .dsh-fleet-diff-seg-btn,
  .dsh-fleet-diff-tree-file,
  .dsh-fleet-diff-line-add-comment,
  .dsh-fleet-diff-history-item,
  .dsh-fleet-guard-preset,
  .dsh-fleet-guard-finding,
  .dsh-fleet-monitor-section-pill,
  .dsh-fleet-wt-branch-node,
  .dsh-fleet-wt-pane-row,
  .dsh-fleet-blueprint-cell,
  .dsh-fleet-tier-pane,
  .dsh-fleet-conn-machine-row,
  .dsh-fleet-accordion,
  .dsh-fleet-compaction-pill,
  .dsh-fleet-compaction-chev,
  .dsh-fleet-swarm-card,
  .dsh-fleet-swarm-head--interactive,
  .dsh-fleet-swarm-chev,
  .dsh-fleet-file-chip,
  .dsh-fleet-runtime-trigger,
  .dsh-fleet-load-earlier-btn,
  .dsh-fleet-tui-reflow-btn,
  .dsh-fleet-tui-cursor-btn,
  .dsh-fleet-diff-batch-btn,
  .dsh-fleet-diff-context-btn,
  .dsh-fleet-hide-shells-btn,
  .dsh-fleet-row-pin-btn,
  .dsh-fleet-row-quick-btn,
  .dsh-fleet-row-quick-actions,
  .dsh-fleet-tree-branch,
  .dsh-fleet-tree-node,
  .dsh-fleet-icon-tile,
  .dsh-fleet-glass-card,
  .dsh-fleet-mac-seg-btn,
  .dsh-fleet-kpi-card,
  .dsh-fleet-three-hud-btn,
  .dsh-fleet-prose-copy-btn,
  .dsh-fleet-md-file-chip,
  .dsh-fleet-btn--icon,
  .dsh-fleet-roster-icon-btn,
  .dsh-fleet-needs-me-btn,
  .dsh-fleet-structure-rename-btn {
    transition: none;
  }
}

/* ---- V8 File & Asset Preview Workbench, TUI Link Pill & Inline Asset Cards ---- */

.dsh-fleet-tui-link-pill {
  position: absolute;
  z-index: 25;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 340px;
  padding: 4px 6px 4px 10px;
  border-radius: 999px;
  border: 0.5px solid var(--fleet-border-strong);
  background: var(--fleet-menu-bg);
  backdrop-filter: blur(16px) saturate(160%);
  -webkit-backdrop-filter: blur(16px) saturate(160%);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.16);
  font-size: 11.5px;
  color: var(--fleet-text);
  animation: dsh-fleet-pop-in 110ms ease-out;
}

.dsh-fleet-tui-link-pill-path {
  font-family: var(--fleet-mono);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fleet-text-2);
}

.dsh-fleet-tui-link-pill-btn {
  border: none;
  border-radius: 999px;
  padding: 2px 8px;
  background: color-mix(in srgb, var(--fleet-accent) 14%, transparent);
  color: var(--fleet-accent);
  font-size: 11px;
  font-weight: 560;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}

.dsh-fleet-tui-link-pill-btn:hover {
  background: color-mix(in srgb, var(--fleet-accent) 24%, transparent);
}

.dsh-fleet-tui-reflow-link {
  text-decoration: underline;
  text-decoration-style: dotted;
  text-underline-offset: 2px;
  cursor: pointer;
}

.dsh-fleet-tui-reflow-link:hover {
  text-decoration-style: solid;
  color: var(--fleet-accent) !important;
}

.dsh-fleet-md-asset-card {
  display: inline-flex;
  flex-direction: column;
  gap: 5px;
  margin: 6px 4px 6px 0;
  padding: 6px;
  border-radius: 10px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  cursor: pointer;
  text-align: left;
  max-width: 280px;
  vertical-align: top;
  transition: border-color 120ms ease-out, transform 120ms ease-out;
}

.dsh-fleet-md-asset-card:hover {
  border-color: var(--fleet-accent);
  transform: translateY(-1px);
}

.dsh-fleet-md-asset-thumb {
  display: block;
  max-width: 100%;
  max-height: 160px;
  border-radius: 6px;
  object-fit: contain;
  background: var(--fleet-bg);
}

.dsh-fleet-md-asset-caption {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--fleet-text-2);
  font-family: var(--fleet-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.dsh-fleet-work-diffstat--btn {
  border: none;
  background: transparent;
  padding: 1px 4px;
  border-radius: 4px;
  cursor: pointer;
}

.dsh-fleet-work-diffstat--btn:hover {
  background: var(--fleet-bg-hover);
}

/* Right Preview & Assets Workbench */
.dsh-fleet-workbench {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: var(--fleet-bg);
  border-left: 0.5px solid var(--fleet-border);
  overflow: hidden;
}

.dsh-fleet-workbench--overlay {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(560px, 92%);
  z-index: 30;
  box-shadow: -8px 0 32px rgba(0, 0, 0, 0.22);
}

.dsh-fleet-workbench--expanded {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(1080px, 84%);
  z-index: 32;
  box-shadow: -12px 0 40px rgba(0, 0, 0, 0.26);
}

.dsh-fleet-workbench--compact {
  position: absolute;
  inset: 0;
  width: 100%;
  z-index: 35;
  border-left: none;
}

.dsh-fleet-wb-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  flex-shrink: 0;
}

.dsh-fleet-wb-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: var(--fleet-bg-subtle);
}

.dsh-fleet-wb-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 11.5px;
  font-weight: 520;
  cursor: pointer;
}

.dsh-fleet-wb-seg-btn--active {
  background: var(--fleet-bg);
  color: var(--fleet-text);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.dsh-fleet-wb-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.dsh-fleet-wb-preview-wrap {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
}

.dsh-fleet-wb-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px 8px 0;
  border-bottom: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  overflow-x: auto;
  scrollbar-width: none;
  flex-shrink: 0;
}

.dsh-fleet-wb-tabs::-webkit-scrollbar {
  display: none;
}

.dsh-fleet-wb-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 170px;
  padding: 5px 7px 6px;
  border-top-left-radius: 6px;
  border-top-right-radius: 6px;
  border-bottom: 2px solid transparent;
  font-size: 11.5px;
  color: var(--fleet-text-2);
  cursor: pointer;
  flex-shrink: 0;
}

.dsh-fleet-wb-tab:hover {
  background: var(--fleet-bg-hover);
  color: var(--fleet-text);
}

.dsh-fleet-wb-tab--active {
  background: var(--fleet-bg);
  color: var(--fleet-text);
  border-bottom-color: var(--fleet-accent);
}

.dsh-fleet-wb-tab-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-wb-tab-line {
  font-family: var(--fleet-mono);
  font-size: 10.5px;
  color: var(--fleet-accent);
}

.dsh-fleet-wb-tab-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--fleet-text-3);
  cursor: pointer;
  padding: 0;
}

.dsh-fleet-wb-tab-close:hover {
  background: var(--fleet-bg-hover);
  color: var(--fleet-text);
}

.dsh-fleet-wb-filebar {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 10px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  flex-shrink: 0;
}

.dsh-fleet-wb-filebar-top,
.dsh-fleet-wb-filebar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.dsh-fleet-wb-breadcrumb {
  font-family: var(--fleet-mono);
  font-size: 11.5px;
  color: var(--fleet-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
  min-width: 0;
}

.dsh-fleet-wb-alts-menu {
  position: absolute;
  top: 100%;
  right: 0;
  z-index: 40;
  min-width: 220px;
  max-height: 220px;
  overflow-y: auto;
  padding: 4px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-border-strong);
  background: var(--fleet-menu-bg);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
}

.dsh-fleet-wb-mode-pills {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 6px;
  background: var(--fleet-bg-subtle);
}

.dsh-fleet-wb-mode-pill {
  border: none;
  border-radius: 5px;
  padding: 2px 7px;
  background: transparent;
  color: var(--fleet-text-2);
  font-size: 11px;
  cursor: pointer;
}

.dsh-fleet-wb-mode-pill--active {
  background: var(--fleet-bg);
  color: var(--fleet-accent);
  font-weight: 560;
}

.dsh-fleet-wb-body,
.dsh-fleet-wb-inspector-wrap {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.dsh-fleet-wb-inspector-wrap .dsh-fleet-inspector {
  flex: 1 1 auto;
  border-left: none;
}

/* Sub-bars & Renderers */
.dsh-fleet-preview-subbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  flex-shrink: 0;
}

.dsh-fleet-preview-find {
  flex: 1 1 120px;
  min-width: 80px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-input-bg);
  color: var(--fleet-text);
  font-size: 11.5px;
  outline: none;
}

.dsh-fleet-preview-find:focus {
  border-color: var(--fleet-accent);
}

.dsh-fleet-preview-env-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  background: color-mix(in srgb, var(--fleet-c-blocked) 10%, var(--fleet-bg));
  border-bottom: 0.5px solid var(--fleet-border);
  font-size: 11.5px;
  color: var(--fleet-text);
}

.dsh-fleet-preview-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px 20px;
  text-align: center;
  color: var(--fleet-text-2);
  font-size: 12.5px;
  flex: 1 1 auto;
}

.dsh-fleet-code-viewer,
.dsh-fleet-md-preview,
.dsh-fleet-img-viewer,
.dsh-fleet-html-viewer,
.dsh-fleet-structured-viewer,
.dsh-fleet-media-viewer,
.dsh-fleet-assets-panel {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.dsh-fleet-code-scroll {
  flex: 1 1 auto;
  overflow: auto;
  font-family: var(--fleet-mono);
  font-size: 12px;
  line-height: 1.55;
  background: var(--fleet-bg);
}

.dsh-fleet-code-scroll--wrap .dsh-fleet-code-cell {
  white-space: pre-wrap;
  word-break: break-all;
}

.dsh-fleet-code-table {
  width: 100%;
  border-collapse: collapse;
}

.dsh-fleet-code-gutter {
  width: 44px;
  min-width: 44px;
  padding: 0 8px 0 6px;
  text-align: right;
  color: var(--fleet-text-3);
  user-select: none;
  cursor: pointer;
  border-right: 0.5px solid var(--fleet-border);
  vertical-align: top;
}

.dsh-fleet-code-gutter:hover {
  color: var(--fleet-accent);
  background: var(--fleet-bg-hover);
}

.dsh-fleet-code-cell {
  padding: 0 10px;
  white-space: pre;
  color: var(--fleet-text);
}

.dsh-fleet-code-row--hl {
  background: color-mix(in srgb, var(--fleet-accent) 14%, transparent);
}

.dsh-fleet-code-row--sel {
  background: color-mix(in srgb, var(--fleet-c-success) 13%, transparent);
}

.dsh-fleet-code-row--find {
  background: color-mix(in srgb, var(--fleet-c-blocked) 12%, transparent);
}

.dsh-fleet-preview-more {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-top: 0.5px solid var(--fleet-border);
  font-size: 11.5px;
  color: var(--fleet-text-2);
}

.dsh-fleet-md-toc {
  padding: 8px 12px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  max-height: 160px;
  overflow-y: auto;
  font-size: 11.5px;
  color: var(--fleet-text-2);
}

.dsh-fleet-md-toc-item {
  padding: 2px 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-md-preview-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 14px 16px;
}

.dsh-fleet-img-canvas {
  flex: 1 1 auto;
  overflow: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}

.dsh-fleet-img-canvas--checker {
  background-image:
    linear-gradient(45deg, rgba(128, 128, 128, 0.12) 25%, transparent 25%),
    linear-gradient(-45deg, rgba(128, 128, 128, 0.12) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, rgba(128, 128, 128, 0.12) 75%),
    linear-gradient(-45deg, transparent 75%, rgba(128, 128, 128, 0.12) 75%);
  background-size: 16px 16px;
  background-position: 0 0, 0 8px, 8px -8px, -8px 0;
}

.dsh-fleet-img-canvas--dark {
  background: #141518;
}

.dsh-fleet-img-canvas--light {
  background: #f5f6f8;
}

.dsh-fleet-preview-metabar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 5px 10px;
  border-top: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  font-size: 11px;
  color: var(--fleet-text-3);
  flex-shrink: 0;
}

.dsh-fleet-html-frame-wrap {
  flex: 1 1 auto;
  display: flex;
  justify-content: center;
  overflow: auto;
  background: var(--fleet-bg-subtle);
  padding: 8px;
}

.dsh-fleet-html-iframe,
.dsh-fleet-pdf-iframe {
  flex: 1 1 auto;
  height: 100%;
  min-height: 360px;
  border: 0.5px solid var(--fleet-border);
  border-radius: 6px;
  background: #ffffff;
}

.dsh-fleet-csv-scroll,
.dsh-fleet-json-scroll {
  flex: 1 1 auto;
  overflow: auto;
  padding: 10px 12px;
  font-family: var(--fleet-mono);
  font-size: 11.5px;
}

.dsh-fleet-json-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  color: var(--fleet-text);
  font: inherit;
  cursor: pointer;
  padding: 1px 0;
}

.dsh-fleet-json-leaf {
  padding: 1px 0;
}

.dsh-fleet-media-viewer--centered {
  align-items: center;
  justify-content: center;
  padding: 20px;
  gap: 12px;
}

.dsh-fleet-dir-viewer,
.dsh-fleet-assets-scroll {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dsh-fleet-dir-row,
.dsh-fleet-asset-row,
.dsh-fleet-wt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 5px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--fleet-text);
  font-size: 12px;
  cursor: pointer;
  text-align: left;
}

.dsh-fleet-dir-row:hover,
.dsh-fleet-asset-row:hover,
.dsh-fleet-wt-row:hover {
  background: var(--fleet-bg-hover);
}

.dsh-fleet-dir-row-lead {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.dsh-fleet-dir-row-name,
.dsh-fleet-wt-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-dir-row-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--fleet-text-3);
  flex-shrink: 0;
}

.dsh-fleet-assets-filter-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--fleet-text-2);
  white-space: nowrap;
}

.dsh-fleet-assets-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dsh-fleet-assets-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-bottom: 6px;
}

.dsh-fleet-assets-group-label {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--fleet-text-3);
  padding: 2px 6px;
}

.dsh-fleet-asset-row-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
}

.dsh-fleet-asset-row-name {
  font-size: 12px;
  font-weight: 520;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-asset-row-path {
  font-family: var(--fleet-mono);
  font-size: 10.5px;
  color: var(--fleet-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-asset-row-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.dsh-fleet-wt-row {
  justify-content: flex-start;
  gap: 6px;
  padding-top: 4px;
  padding-bottom: 4px;
}

.dsh-fleet-wt-chev {
  width: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--fleet-text-3);
  flex-shrink: 0;
}

.dsh-fleet-wt-git {
  margin-left: auto;
  font-family: var(--fleet-mono);
  font-size: 10.5px;
  font-weight: 600;
  color: var(--fleet-c-blocked);
}

.dsh-fleet-wt-empty {
  padding: 6px 8px;
  font-size: 11.5px;
  color: var(--fleet-text-3);
}

.dsh-fleet-binary-viewer {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow: auto;
}

.dsh-fleet-binary-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px;
  border-radius: 10px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
}

.dsh-fleet-binary-hex pre {
  margin: 0;
  padding: 10px;
  border-radius: 8px;
  background: var(--fleet-bg-subtle);
  font-family: var(--fleet-mono);
  font-size: 11px;
  overflow-x: auto;
}

.dsh-fleet-body {
  position: relative;
}
`

export function ensureFleetStyles(doc = globalThis.document) {
  if (!doc || !doc.head) return
  if (typeof doc.getElementById === 'function' && doc.getElementById(FLEET_STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = FLEET_STYLE_ID
  style.setAttribute('data-dsh-fleet-styles', '1')
  style.textContent = FLEET_CSS
  doc.head.appendChild(style)
}
