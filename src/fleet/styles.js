/**
 * Scoped stylesheet for the Fleet Control Room UI.
 * Uses DSH CSS tokens with macOS-inspired dark/light fallbacks, 0.5px hairlines,
 * tabular-nums, 6px status dots, and prefers-reduced-motion support.
 *
 * NOTE: Done status uses `--dsw-alias-state-success-*` (never the deprecated blue token).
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
  --fleet-border: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.08));
  --fleet-border-strong: var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.14));
  --fleet-border-selected: var(--dsw-alias-border-selected, var(--dsw-alias-brand-primary, #0a84ff));
  --fleet-text: var(--dsw-alias-label-primary, #1d1d1f);
  --fleet-text-2: var(--dsw-alias-label-secondary, #515154);
  --fleet-text-3: var(--dsw-alias-label-tertiary, #86868b);
  --fleet-accent: var(--dsw-alias-brand-primary, #0a84ff);
  --fleet-btn-primary-bg: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #0a84ff));
  --fleet-btn-primary-hover: var(--dsw-alias-button-primary-hover, #0070e0);
  --fleet-btn-primary-fg: var(--dsw-alias-label-primary-inverted, #ffffff);
  --fleet-c-working: var(--dsw-alias-brand-primary, #0a84ff);
  --fleet-c-blocked: var(--dsw-alias-state-warn-primary, #ff9f0a);
  --fleet-c-success: var(--dsw-alias-state-success-primary, #30d158);
  --fleet-c-error: var(--dsw-alias-state-error-primary, #ff453a);
  --fleet-c-idle: var(--dsw-alias-state-idle-primary, #8e8e93);
  --fleet-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;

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

  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  width: 100%;
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-size: 13px;
  line-height: 1.45;
  box-sizing: border-box;
  overflow: hidden;
}

@media (prefers-color-scheme: dark) {
  .dsh-fleet-root {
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
  }
}

[data-theme="dark"] .dsh-fleet-root,
.dark .dsh-fleet-root,
.dsh-fleet-root[data-theme="dark"],
.dsh-fleet-root.dark {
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
}

[data-theme="light"] .dsh-fleet-root,
.light .dsh-fleet-root,
.dsh-fleet-root[data-theme="light"],
.dsh-fleet-root.light {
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
  padding: 6px 12px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  flex-shrink: 0;
}

.dsh-fleet-topbar-left, .dsh-fleet-topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dsh-fleet-brand {
  font-size: 14px;
  font-weight: 560;
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.dsh-fleet-stat-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--fleet-text-2);
}

.dsh-fleet-stat-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dsh-fleet-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  font-size: 12px;
  border-bottom: 0.5px solid var(--fleet-border);
  flex-shrink: 0;
}

.dsh-fleet-banner--warn {
  background: color-mix(in srgb, var(--fleet-c-blocked) 10%, var(--fleet-bg));
  color: var(--fleet-text);
}

.dsh-fleet-banner--error {
  background: color-mix(in srgb, var(--fleet-c-error) 12%, var(--fleet-bg));
  color: var(--fleet-text);
}

.dsh-fleet-banner--info {
  background: color-mix(in srgb, var(--fleet-accent) 9%, var(--fleet-bg));
  color: var(--fleet-text);
}

/* 3-pane control room body */
.dsh-fleet-body {
  display: grid;
  grid-template-columns: 268px minmax(0, 1fr) 276px;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.dsh-fleet-body--no-inspector {
  grid-template-columns: 268px minmax(0, 1fr);
}

@media (max-width: 900px) {
  .dsh-fleet-body {
    grid-template-columns: 224px minmax(0, 1fr);
  }
  .dsh-fleet-inspector {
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

.dsh-fleet-dot--done {
  background: var(--fleet-c-success);
}

.dsh-fleet-dot--idle {
  background: var(--fleet-c-idle);
}

.dsh-fleet-dot--unknown {
  background: var(--fleet-c-error);
}

@keyframes dsh-fleet-breathe {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

/* Buttons & pills */
.dsh-fleet-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: 6px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  color: var(--fleet-text);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease-out, border-color 120ms ease-out;
}

.dsh-fleet-btn:hover:not(:disabled) {
  background: var(--fleet-bg-hover);
  border-color: var(--fleet-border-strong);
}

.dsh-fleet-btn:focus-visible {
  outline: 2px solid var(--fleet-accent);
  outline-offset: 1px;
}

.dsh-fleet-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dsh-fleet-btn--primary {
  background: var(--fleet-btn-primary-bg);
  border-color: var(--fleet-btn-primary-bg);
  color: var(--fleet-btn-primary-fg);
}

.dsh-fleet-btn--primary:hover:not(:disabled) {
  background: var(--fleet-btn-primary-hover);
  border-color: var(--fleet-btn-primary-hover);
}

.dsh-fleet-btn--danger {
  color: var(--fleet-c-error);
  border-color: color-mix(in srgb, var(--fleet-c-error) 45%, transparent);
}

.dsh-fleet-btn--active {
  background: color-mix(in srgb, var(--fleet-accent) 16%, var(--fleet-bg));
  border-color: color-mix(in srgb, var(--fleet-accent) 55%, transparent);
  color: var(--fleet-text);
}

.dsh-fleet-btn--sm {
  padding: 2px 7px;
  font-size: 11px;
}

.dsh-fleet-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 1.4;
  border: 0.5px solid var(--fleet-border);
  color: var(--fleet-text-2);
  background: var(--fleet-bg-subtle);
  white-space: nowrap;
}

.dsh-fleet-pill--passed {
  color: var(--fleet-c-success);
  border-color: color-mix(in srgb, var(--fleet-c-success) 40%, transparent);
}

.dsh-fleet-pill--failed {
  color: var(--fleet-c-error);
  border-color: color-mix(in srgb, var(--fleet-c-error) 45%, transparent);
}

.dsh-fleet-pill--running {
  color: var(--fleet-c-working);
  border-color: color-mix(in srgb, var(--fleet-c-working) 40%, transparent);
}

.dsh-fleet-pill--stale {
  color: var(--fleet-c-blocked);
  border-color: color-mix(in srgb, var(--fleet-c-blocked) 40%, transparent);
}

.dsh-fleet-select {
  padding: 3px 6px;
  border-radius: 6px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  color: var(--fleet-text);
  font-size: 11px;
}

/* Roster (Left Column) */
.dsh-fleet-roster {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 0.5px solid var(--fleet-border);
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
  padding: 5px 8px;
  border-radius: 6px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  color: var(--fleet-text);
  font-size: 12px;
  outline: none;
}

.dsh-fleet-search:focus {
  border-color: var(--fleet-accent);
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
  padding: 4px 6px;
  font-size: 11px;
  font-weight: 560;
  color: var(--fleet-text-3);
  text-transform: uppercase;
  letter-spacing: 0.03em;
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
  padding: 4px 6px;
  cursor: pointer;
  text-align: left;
}

.dsh-fleet-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  padding: 7px 8px;
  margin-bottom: 2px;
  border-radius: 6px;
  border: 0.5px solid transparent;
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
  background: color-mix(in srgb, var(--fleet-accent) 12%, var(--fleet-bg));
  border-color: var(--fleet-border-selected);
}

.dsh-fleet-row--blocked:not(.dsh-fleet-row--selected) {
  background: color-mix(in srgb, var(--fleet-c-blocked) 4%, transparent);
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
  font-weight: 540;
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
  gap: 5px;
  font-size: 11px;
  color: var(--fleet-text-2);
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
  padding: 8px 14px;
  border-bottom: 0.5px solid var(--fleet-border);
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
  font-size: 15px;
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
  gap: 6px;
  flex-shrink: 0;
}

.dsh-fleet-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin: 8px 14px 4px;
  padding: 2px;
  border-radius: 8px;
  background: var(--fleet-bg-subtle);
  border: 0.5px solid var(--fleet-border);
  align-self: flex-start;
  flex-shrink: 0;
}

.dsh-fleet-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 6px;
  background: transparent;
  border: none;
  color: var(--fleet-text-2);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 120ms ease-out, color 120ms ease-out, box-shadow 120ms ease-out;
}

.dsh-fleet-tab:hover:not(.dsh-fleet-tab--active) {
  color: var(--fleet-text);
  background: var(--fleet-bg-hover);
}

.dsh-fleet-tab--active {
  color: var(--fleet-text);
  background: var(--fleet-card);
  box-shadow: var(--dsw-elevation-soft, 0 1px 2px rgba(0, 0, 0, 0.08));
}

/* Blocked Approval Fast-Path */
.dsh-fleet-approval {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: color-mix(in srgb, var(--fleet-c-blocked) 8%, var(--fleet-bg));
  flex-shrink: 0;
}

.dsh-fleet-approval-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 560;
}

.dsh-fleet-approval-screen {
  margin: 0;
  padding: 8px 10px;
  border-radius: 6px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  font-family: var(--fleet-mono);
  font-size: 11px;
  line-height: 1.4;
  max-height: 140px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.dsh-fleet-approval-keys {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.dsh-fleet-approval-form {
  display: flex;
  align-items: center;
  gap: 6px;
}

.dsh-fleet-approval-input {
  flex: 1 1 auto;
  padding: 5px 8px;
  border-radius: 6px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  color: var(--fleet-text);
  font-size: 12px;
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
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* Frames */
.dsh-fleet-frame-session {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 9px;
  border-radius: 6px;
  background: var(--fleet-bg-subtle);
  border: 0.5px solid var(--fleet-border);
  font-size: 11px;
  color: var(--fleet-text-3);
  font-family: var(--fleet-mono);
}

.dsh-fleet-frame-text {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 11px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  word-break: break-word;
  overflow-wrap: anywhere;
}

.dsh-fleet-frame-text--user {
  background: color-mix(in srgb, var(--fleet-accent) 9%, var(--fleet-bg-elev));
  border-color: color-mix(in srgb, var(--fleet-accent) 26%, transparent);
}

.dsh-fleet-frame-role {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 560;
  color: var(--fleet-text-3);
}

.dsh-fleet-md p { margin: 0 0 6px; }
.dsh-fleet-md p:last-child { margin-bottom: 0; }
.dsh-fleet-md h1, .dsh-fleet-md h2, .dsh-fleet-md h3 {
  margin: 8px 0 4px;
  font-size: 14px;
  font-weight: 590;
}
.dsh-fleet-md ul, .dsh-fleet-md ol {
  margin: 4px 0 6px;
  padding-left: 18px;
}
.dsh-fleet-md blockquote {
  margin: 6px 0;
  padding: 2px 10px;
  border-left: 2px solid var(--fleet-border);
  color: var(--fleet-text-2);
}
.dsh-fleet-md code {
  font-family: var(--fleet-mono);
  font-size: 12px;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--fleet-bg-subtle);
  word-break: break-all;
}
.dsh-fleet-md pre {
  margin: 6px 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--fleet-bg);
  border: 0.5px solid var(--fleet-border);
  overflow-x: auto;
  font-family: var(--fleet-mono);
  font-size: 12px;
  line-height: 1.45;
}
.dsh-fleet-md pre code {
  padding: 0;
  background: none;
  word-break: normal;
}
.dsh-fleet-md table {
  border-collapse: collapse;
  margin: 6px 0;
  font-size: 12px;
  width: 100%;
}
.dsh-fleet-md th, .dsh-fleet-md td {
  border: 0.5px solid var(--fleet-border);
  padding: 4px 8px;
  text-align: left;
}
.dsh-fleet-md a {
  color: var(--fleet-accent);
  text-decoration: none;
}
.dsh-fleet-md a:hover {
  text-decoration: underline;
}

.dsh-fleet-frame-reasoning {
  border: 0.5px solid var(--fleet-border);
  border-radius: 6px;
  padding: 5px 9px;
  background: var(--fleet-bg-subtle);
  font-size: 12px;
  color: var(--fleet-text-2);
}

.dsh-fleet-frame-reasoning summary {
  cursor: pointer;
  font-size: 11px;
  color: var(--fleet-text-3);
  user-select: none;
}

.dsh-fleet-frame-work {
  border: 0.5px solid var(--fleet-border);
  border-radius: 8px;
  background: var(--fleet-bg-elev);
  overflow: hidden;
}

.dsh-fleet-work-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  border-bottom: 0.5px solid var(--fleet-border);
  font-size: 12px;
  font-weight: 540;
}

.dsh-fleet-work-row {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr) 56px 56px;
  gap: 8px;
  align-items: center;
  padding: 4px 10px;
  font-size: 12px;
  border-bottom: 0.5px solid color-mix(in srgb, var(--fleet-border) 55%, transparent);
}

.dsh-fleet-work-row:last-child {
  border-bottom: none;
}

.dsh-fleet-work-verb {
  font-family: var(--fleet-mono);
  font-size: 11px;
  color: var(--fleet-text-2);
}

.dsh-fleet-work-obj {
  font-family: var(--fleet-mono);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-frame-final {
  padding: 9px 12px;
  border-radius: 8px;
  border: 0.5px solid color-mix(in srgb, var(--fleet-c-success) 40%, transparent);
  background: color-mix(in srgb, var(--fleet-c-success) 7%, var(--fleet-bg-elev));
}

/* Live Screen */
.dsh-fleet-screen-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  flex: 1 1 auto;
}

.dsh-fleet-screen-pre {
  margin: 0;
  padding: 12px;
  border-radius: 10px;
  border: 0.5px solid var(--fleet-border-strong);
  background: var(--fleet-bg-subtle);
  color: var(--fleet-text);
  font-family: var(--fleet-mono);
  font-size: 12px;
  line-height: 1.45;
  overflow-x: auto;
  overflow-y: auto;
  flex: 1 1 auto;
  min-height: 180px;
  white-space: pre;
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
  padding: 6px 0 2px;
}

/* Composer & Read-Only Handoff Footer */
.dsh-fleet-footer {
  border-top: 0.5px solid var(--fleet-border);
  padding: 8px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--fleet-bg);
  flex-shrink: 0;
}

.dsh-fleet-prompt-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}

.dsh-fleet-prompt-textarea {
  flex: 1 1 auto;
  min-height: 36px;
  max-height: 140px;
  padding: 7px 10px;
  border-radius: 10px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  color: var(--fleet-text);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.4;
  resize: vertical;
  outline: none;
}

.dsh-fleet-prompt-textarea:focus {
  border-color: var(--fleet-accent);
}

.dsh-fleet-prompt-tools {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
  padding-top: 2px;
}

.dsh-fleet-prompt-tools-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}

.dsh-fleet-readonly-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--fleet-bg-subtle);
  border: 0.5px solid var(--fleet-border);
  font-size: 12px;
  color: var(--fleet-text-2);
}

.dsh-fleet-handoff {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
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
  padding: 7px 14px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: color-mix(in srgb, var(--fleet-c-error) 10%, var(--fleet-bg));
  font-size: 12px;
}

/* Inspector (Right Column) */
.dsh-fleet-inspector {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-left: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  overflow-y: auto;
  padding: 12px;
  gap: 14px;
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
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.dsh-fleet-kv {
  display: grid;
  grid-template-columns: 74px minmax(0, 1fr);
  gap: 4px 8px;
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
  padding: 6px 8px;
  border-radius: 6px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  font-size: 12px;
}

.dsh-fleet-check-excerpt {
  margin: 4px 0 0;
  padding: 8px;
  border-radius: 6px;
  background: var(--fleet-bg-elev);
  border: 0.5px solid color-mix(in srgb, var(--fleet-c-error) 40%, transparent);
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
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  gap: 2px;
}

.dsh-fleet-source-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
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
  background: var(--fleet-bg-subtle);
}

.dsh-fleet-source-pill--active {
  background: color-mix(in srgb, var(--fleet-accent) 18%, var(--fleet-bg));
  color: var(--fleet-text);
}

.dsh-fleet-pill--bot {
  color: var(--fleet-accent);
  border-color: color-mix(in srgb, var(--fleet-accent) 42%, transparent);
}

.dsh-fleet-policy-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 2px;
}

.dsh-fleet-policy-label {
  font-size: 11px;
  color: var(--fleet-text-2);
  white-space: nowrap;
}

.dsh-fleet-policy-select {
  flex: 1 1 auto;
  max-width: 148px;
}

.dsh-fleet-policy-select--read-only {
  border-color: color-mix(in srgb, var(--fleet-c-blocked) 50%, transparent);
  color: var(--fleet-c-blocked);
}

.dsh-fleet-policy-select--dsh-only {
  border-color: color-mix(in srgb, var(--fleet-accent) 45%, transparent);
}

.dsh-fleet-policy-select--all {
  border-color: color-mix(in srgb, var(--fleet-c-success) 45%, transparent);
}

/* Inline Handoff Composer */
.dsh-fleet-handoff-composer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 8px;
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
  min-height: 84px;
  max-height: 180px;
  padding: 7px 9px;
  border-radius: 7px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-family: var(--fleet-mono);
  font-size: 12px;
  line-height: 1.45;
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
  padding: 7px 12px;
  font-size: 12px;
  border-bottom: 0.5px solid var(--fleet-border);
  flex-shrink: 0;
}

.dsh-fleet-toast--success {
  background: color-mix(in srgb, var(--fleet-c-success) 10%, var(--fleet-bg));
  color: var(--fleet-text);
}

.dsh-fleet-toast--error {
  background: color-mix(in srgb, var(--fleet-c-error) 12%, var(--fleet-bg));
  color: var(--fleet-text);
}

.dsh-fleet-toast--info {
  background: color-mix(in srgb, var(--fleet-accent) 10%, var(--fleet-bg));
  color: var(--fleet-text);
}

.dsh-fleet-toast-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

/* Inline External Bot Connect Drawer */
.dsh-fleet-bot-drawer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 14px;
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
  border-radius: 7px;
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
  border-radius: 6px;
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

/* Inline Spawn Agent Drawer */
.dsh-fleet-spawn-drawer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  flex-shrink: 0;
}

.dsh-fleet-spawn-grid {
  display: grid;
  grid-template-columns: 120px minmax(0, 1.4fr) minmax(0, 1fr);
  gap: 8px;
}

@media (max-width: 720px) {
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
  border-radius: 6px;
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
  color: var(--dsw-alias-label-primary-inverted, #ffffff);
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
  background: var(--dsw-alias-brand-primary, #0a84ff);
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
  border-radius: 6px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.08));
  background: var(--dsw-alias-bg-layer-2, #f1f3f5);
  color: var(--dsw-alias-label-secondary, #515154);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.dsh-fleet-composer-chip:hover,
.dsh-fleet-composer-alert:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04));
  color: var(--dsw-alias-label-primary, #1d1d1f);
  border-color: var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.14));
}

.dsh-fleet-composer-chip--blocked,
.dsh-fleet-composer-alert--blocked {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #ff9f0a) 45%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #ff9f0a) 12%, transparent);
  color: var(--dsw-alias-state-warn-primary, #ff9f0a);
}

.dsh-fleet-composer-alert--success {
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #30d158) 40%, transparent);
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
  border-radius: 12px;
  border: 0.5px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.14));
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, #ffffff));
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  color: var(--dsw-alias-label-primary, #1d1d1f);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.16));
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
  border-radius: 6px;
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

.dsh-fleet-dot--success {
  background: var(--dsw-alias-state-success-primary, #30d158);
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
  padding: 6px 10px;
  border-bottom: 0.5px solid var(--fleet-border);
  flex-shrink: 0;
}

.dsh-fleet-pane-bar-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fleet-pane-bar-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.dsh-fleet-guide-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.08));
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, #ffffff));
  color: var(--dsw-alias-label-primary, #1d1d1f);
  box-shadow: var(--dsw-elevation-soft, 0 1px 3px rgba(0, 0, 0, 0.06));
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

/* Compact overflow ("More") dropdown menu */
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
  min-width: 176px;
  padding: 4px;
  border-radius: 10px;
  border: 0.5px solid var(--fleet-border-strong);
  background: var(--fleet-card);
  color: var(--fleet-text);
  box-shadow: var(--dsw-elevation-prominent, 0 10px 28px rgba(0, 0, 0, 0.16));
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dsh-fleet-more-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--fleet-text);
  font-size: 12px;
  font-weight: 480;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease-out;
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
  margin: 3px 4px;
  background: var(--fleet-border);
}

/* Compact Stage Layout (360px-520px right sidebar pane) */
.dsh-fleet-stage--compact .dsh-fleet-stage-header {
  padding: 6px 10px;
  gap: 6px;
}

.dsh-fleet-stage--compact .dsh-fleet-stage-title {
  font-size: 13px;
  gap: 5px;
}

.dsh-fleet-stage--compact .dsh-fleet-tabs {
  margin: 6px 10px 2px;
}

.dsh-fleet-stage--compact .dsh-fleet-tab {
  padding: 3px 8px;
  font-size: 11px;
}

.dsh-fleet-stage--compact .dsh-fleet-stage-scroll {
  padding: 8px 10px;
  gap: 8px;
}

.dsh-fleet-stage--compact .dsh-fleet-approval {
  padding: 8px 10px;
  gap: 6px;
}

.dsh-fleet-stage--compact .dsh-fleet-footer {
  padding: 6px 10px;
  gap: 6px;
}

.dsh-fleet-stage--compact .dsh-fleet-screen-pre {
  padding: 8px 10px;
  font-size: 11px;
  min-height: 140px;
}

.dsh-fleet-stage--compact .dsh-fleet-work-row {
  grid-template-columns: 52px minmax(0, 1fr) 44px;
  gap: 6px;
  padding: 4px 8px;
}

.dsh-fleet-page-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 14px 16px;
  background: var(--fleet-bg);
}

/* V3 Smart Composer & @ Mention Autocomplete */
.dsh-fleet-smart-composer {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 12px;
  border: 0.5px solid var(--fleet-border-strong);
  background: var(--fleet-card);
  box-shadow: var(--dsw-elevation-soft, 0 1px 3px rgba(0, 0, 0, 0.06));
  transition: border-color 150ms ease, box-shadow 150ms ease, background 150ms ease;
}

.dsh-fleet-smart-composer:focus-within {
  border-color: var(--fleet-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--fleet-accent) 16%, transparent);
}

.dsh-fleet-smart-composer textarea {
  width: 100%;
  min-height: 24px;
  max-height: 144px;
  padding: 2px 2px;
  border: none;
  background: transparent;
  color: var(--fleet-text);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.45;
  resize: none;
  outline: none;
}

.dsh-fleet-smart-composer textarea::placeholder {
  color: var(--fleet-text-3);
}

.dsh-fleet-composer-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.dsh-fleet-composer-chip-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 240px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 0.5px solid color-mix(in srgb, var(--fleet-accent) 32%, var(--fleet-border));
  background: color-mix(in srgb, var(--fleet-accent) 11%, var(--fleet-bg-subtle));
  color: var(--fleet-text);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background 150ms ease, border-color 150ms ease, color 150ms ease;
}

.dsh-fleet-composer-chip-tag:hover {
  background: color-mix(in srgb, var(--fleet-accent) 17%, var(--fleet-bg-subtle));
  border-color: color-mix(in srgb, var(--fleet-accent) 48%, transparent);
}

.dsh-fleet-composer-chip-tag button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 2px;
  border: none;
  background: transparent;
  color: var(--fleet-text-3);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  border-radius: 999px;
  transition: color 150ms ease, background 150ms ease;
}

.dsh-fleet-composer-chip-tag button:hover {
  color: var(--fleet-text);
  background: var(--fleet-bg-hover);
}

.dsh-fleet-mention-menu {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 0;
  right: 0;
  max-width: 440px;
  max-height: 264px;
  overflow-y: auto;
  z-index: 80;
  padding: 5px;
  border-radius: 10px;
  border: 0.5px solid var(--fleet-border-strong);
  background: var(--fleet-card);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  color: var(--fleet-text);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.16));
  display: flex;
  flex-direction: column;
  gap: 2px;
  animation: dsh-fleet-pop-in 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-mention-group {
  padding: 5px 8px 3px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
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
  border-radius: 6px;
  background: transparent;
  color: var(--fleet-text);
  font-size: 12px;
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease;
}

.dsh-fleet-mention-item:hover,
.dsh-fleet-mention-item--active {
  background: color-mix(in srgb, var(--fleet-accent) 14%, var(--fleet-bg-subtle));
  color: var(--fleet-text);
}

/* V3 Live Screen Structured Digest */
.dsh-fleet-digest-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 0.5px solid color-mix(in srgb, var(--fleet-accent) 28%, var(--fleet-border));
  background: color-mix(in srgb, var(--fleet-accent) 7%, var(--fleet-bg-subtle));
  color: var(--fleet-text-2);
  font-size: 11.5px;
  line-height: 1.4;
}

.dsh-fleet-digest-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 12px;
  border-radius: 8px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-card);
  color: var(--fleet-text);
  font-size: 12.5px;
  line-height: 1.5;
  word-break: break-word;
  overflow-wrap: anywhere;
}

.dsh-fleet-digest-tool {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 6px 10px;
  border-radius: 7px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg-elev);
  color: var(--fleet-text-2);
  font-family: var(--fleet-mono);
  font-size: 11.5px;
  line-height: 1.45;
  word-break: break-word;
}

.dsh-fleet-digest-thought {
  padding: 7px 10px;
  border-radius: 7px;
  border: 0.5px solid var(--fleet-border);
  border-left: 2px solid color-mix(in srgb, var(--fleet-accent) 45%, var(--fleet-border));
  background: var(--fleet-bg-subtle);
  color: var(--fleet-text-2);
  font-size: 12px;
  line-height: 1.45;
  font-style: italic;
}

/* V3 Git Diff Split View, Word-Level Highlighting, Statbar & Filter */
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
  background: color-mix(in srgb, var(--fleet-c-success) 26%, transparent);
  color: inherit;
  border-radius: 3px;
  padding: 0 1px;
}

.dsh-fleet-diff-word-del {
  background: color-mix(in srgb, var(--fleet-c-error) 26%, transparent);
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
  border-radius: 6px;
  border: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text);
  font-size: 11.5px;
  line-height: 1.35;
  outline: none;
  transition: border-color 150ms ease, background 150ms ease;
}

.dsh-fleet-diff-filter:focus {
  border-color: var(--fleet-accent);
}

.dsh-fleet-diff-filter::placeholder {
  color: var(--fleet-text-3);
}

/* V3 Interactive TUI 32px Razor-Thin Footer */
.dsh-fleet-tui-slim-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 32px;
  min-height: 32px;
  padding: 0 12px;
  border-top: 0.5px solid var(--fleet-border);
  background: var(--fleet-bg);
  color: var(--fleet-text-2);
  font-size: 11.5px;
  line-height: 1;
  flex-shrink: 0;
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
.dsh-fleet-handoff-composer {
  animation: dsh-fleet-pop-in 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.dsh-fleet-btn,
.dsh-fleet-tab,
.dsh-fleet-composer-chip,
.dsh-fleet-composer-alert {
  transition-duration: 150ms;
}

/* Compact 24px bottom keyboard hint strip */
.dsh-fleet-hintbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  height: 24px;
  padding: 0 12px;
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
  .dsh-fleet-popover,
  .dsh-fleet-more-menu,
  .dsh-fleet-mention-menu,
  .dsh-fleet-bot-drawer,
  .dsh-fleet-spawn-drawer,
  .dsh-fleet-handoff-composer {
    animation: none;
  }
  .dsh-fleet-btn,
  .dsh-fleet-row,
  .dsh-fleet-tab,
  .dsh-fleet-more-item,
  .dsh-fleet-source-pill,
  .dsh-fleet-composer-chip,
  .dsh-fleet-composer-alert,
  .dsh-fleet-smart-composer,
  .dsh-fleet-composer-chip-tag,
  .dsh-fleet-composer-chip-tag button,
  .dsh-fleet-mention-item,
  .dsh-fleet-diff-filter {
    transition: none;
  }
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
