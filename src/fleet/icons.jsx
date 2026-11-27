/**
 * Uniform 14px / 1.5px-stroke monochrome SVG icon primitives + crisp runtime AgentGlyph
 * aligned with DSH UI. Zero external icon dependencies; zero UI emojis.
 */

function Svg({ size = 14, className, style, children, ...rest }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      style={{ flexShrink: 0, display: 'inline-block', verticalAlign: 'middle', ...style }}
      {...rest}
    >
      {children}
    </svg>
  )
}

export function IconArrowUp({ size = 15, ...props }) {
  return (
    <Svg size={size} strokeWidth="1.8" {...props}>
      <path d="M8 12.5V3.5" />
      <path d="M4 7.25L8 3.25L12 7.25" />
    </Svg>
  )
}

export function IconSpinner({ size = 14, ...props }) {
  return (
    <Svg size={size} strokeWidth="1.8" {...props}>
      <path d="M8 2.25A5.75 5.75 0 1 1 2.25 8" />
    </Svg>
  )
}

export function IconAt({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <circle cx="8" cy="8" r="2.6" />
      <path d="M10.6 8v.9a1.65 1.65 0 0 0 3.3 0V8a5.9 5.9 0 1 0-2.1 4.5" />
    </Svg>
  )
}

export function IconTerminal({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M3 4.75L6.5 8L3 11.25" />
      <path d="M8.5 11.25H13" />
    </Svg>
  )
}

export function IconKeyboard({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <rect x="1.75" y="3.75" width="12.5" height="8.5" rx="2" />
      <path d="M4.5 6.75h.01M7 6.75h.01M9.5 6.75h.01M11.5 6.75h.01" />
      <path d="M5.25 9.75h5.5" />
    </Svg>
  )
}

export function IconWrap({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M2.5 4.25h11" />
      <path d="M2.5 8h8a2 2 0 0 1 0 4H8.25" />
      <path d="M9.75 10.5L8 12l1.75 1.5" />
      <path d="M2.5 11.75h3" />
    </Svg>
  )
}

export function IconRefresh({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M13.25 8a5.25 5.25 0 1 1-1.35-3.5" />
      <path d="M13.25 2.75v2.75H10.5" />
    </Svg>
  )
}

export function IconCopy({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 5.5V3.75a1.25 1.25 0 0 0-1.25-1.25h-5.5A1.25 1.25 0 0 0 2.5 3.75v5.5a1.25 1.25 0 0 0 1.25 1.25H5.5" />
    </Svg>
  )
}

export function IconCheck({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M3.25 8.5L6.5 11.75L12.75 4.5" />
    </Svg>
  )
}

export function IconClose({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M4.25 4.25L11.75 11.75" />
      <path d="M11.75 4.25L4.25 11.75" />
    </Svg>
  )
}

export function IconExpand({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M9.5 2.75h3.75V6.5" />
      <path d="M13.25 2.75L8.75 7.25" />
      <path d="M6.5 13.25H2.75V9.5" />
      <path d="M2.75 13.25l4.5-4.5" />
    </Svg>
  )
}

export function IconMore({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <circle cx="3.5" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r="0.9" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function IconAlert({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 5.25V8.5" />
      <circle cx="8" cy="11" r="0.65" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function IconChevronDown({ size = 12, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M4 6L8 10L12 6" />
    </Svg>
  )
}

export function IconChevronRight({ size = 12, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M6 4L10 8L6 12" />
    </Svg>
  )
}

export function IconDiff({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M8 3.5v4.5" />
      <path d="M5.75 5.75h4.5" />
      <path d="M5.75 11.75h4.5" />
    </Svg>
  )
}

export function IconGitBranch({ size = 13, ...props }) {
  return (
    <Svg size={size} {...props}>
      <circle cx="4.5" cy="3.75" r="1.5" />
      <circle cx="4.5" cy="12.25" r="1.5" />
      <circle cx="11.5" cy="6" r="1.5" />
      <path d="M4.5 5.25v5.5" />
      <path d="M11.5 7.5a3.5 3.5 0 0 1-3.5 3.5H4.5" />
    </Svg>
  )
}

export function IconFile({ size = 13, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M4 2.25h5l3 3v8.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10.5a1 1 0 0 1 1-1Z" />
      <path d="M9 2.25v3h3" />
    </Svg>
  )
}

export function IconContext({ size = 13, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M3 4.5h10" />
      <path d="M3 8h10" />
      <path d="M3 11.5h6.5" />
    </Svg>
  )
}

export function IconLock({ size = 13, ...props }) {
  return (
    <Svg size={size} {...props}>
      <rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.5" />
      <path d="M5.5 7.25V5.25a2.5 2.5 0 0 1 5 0v2" />
    </Svg>
  )
}

export function IconUnlock({ size = 13, ...props }) {
  return (
    <Svg size={size} {...props}>
      <rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.5" />
      <path d="M5.5 7.25V5.25a2.5 2.5 0 0 1 4.65-1.25" />
    </Svg>
  )
}

export function IconEye({ size = 13, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M1.75 8s2.25-4 6.25-4 6.25 4 6.25 4-2.25 4-6.25 4-6.25-4-6.25-4Z" />
      <circle cx="8" cy="8" r="1.75" />
    </Svg>
  )
}

export function IconTransfer({ size = 13, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M3 5.5h10" />
      <path d="M10.5 3L13 5.5L10.5 8" />
      <path d="M13 10.5H3" />
      <path d="M5.5 8L3 10.5L5.5 13" />
    </Svg>
  )
}

export function IconExternal({ size = 13, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M6.5 3.25h6.25V9.5" />
      <path d="M12.75 3.25L5.25 10.75" />
      <path d="M10.5 12.75H3.25V5.5" />
    </Svg>
  )
}

/* ------------------------------------------------------------------------- V5 Interaction & Telemetry Icons */

export function IconGauge({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M2.65 11.75a5.85 5.85 0 1 1 10.7 0" />
      <path d="M8 10.5L10.8 6.7" />
      <circle cx="8" cy="10.5" r="0.95" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function IconDatabase({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <ellipse cx="8" cy="4" rx="5" ry="1.85" />
      <path d="M3 4v8c0 1.02 2.24 1.85 5 1.85s5-.83 5-1.85V4" />
      <path d="M3 8c0 1.02 2.24 1.85 5 1.85s5-.83 5-1.85" />
    </Svg>
  )
}

export function IconServer({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <rect x="2.25" y="2.75" width="11.5" height="4.25" rx="1.2" />
      <rect x="2.25" y="9" width="11.5" height="4.25" rx="1.2" />
      <circle cx="4.75" cy="4.88" r="0.65" fill="currentColor" stroke="none" />
      <circle cx="4.75" cy="11.12" r="0.65" fill="currentColor" stroke="none" />
      <path d="M8.5 4.88h3" />
      <path d="M8.5 11.12h3" />
    </Svg>
  )
}

export function IconSlash({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M10.4 2.75L5.6 13.25" />
    </Svg>
  )
}

export function IconStop({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <rect x="4.25" y="4.25" width="7.5" height="7.5" rx="1.5" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function IconArrowDown({ size = 14, ...props }) {
  return (
    <Svg size={size} strokeWidth="1.8" {...props}>
      <path d="M8 3.5V12.5" />
      <path d="M4 8.75L8 12.75L12 8.75" />
    </Svg>
  )
}

export function IconGitCommit({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <circle cx="8" cy="8" r="2.25" />
      <path d="M2 8h3.75" />
      <path d="M10.25 8H14" />
    </Svg>
  )
}

export function IconWorktree({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <circle cx="4.25" cy="3.75" r="1.4" />
      <circle cx="11.75" cy="3.75" r="1.4" />
      <circle cx="8" cy="12.25" r="1.4" />
      <path d="M4.25 5.15v1.6a2 2 0 0 0 2 2h3.5a2 2 0 0 0 2-2v-1.6" />
      <path d="M8 8.75v2.1" />
    </Svg>
  )
}

export function IconFit({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M2.75 5.5V3.75a1 1 0 0 1 1-1H5.5" />
      <path d="M10.5 2.75h1.75a1 1 0 0 1 1 1V5.5" />
      <path d="M13.25 10.5v1.75a1 1 0 0 1-1 1H10.5" />
      <path d="M5.5 13.25H3.75a1 1 0 0 1-1-1V10.5" />
      <rect x="5.75" y="5.75" width="4.5" height="4.5" rx="0.8" />
    </Svg>
  )
}

export function IconZoom({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <circle cx="7.25" cy="7.25" r="4.5" />
      <path d="M10.6 10.6L13.5 13.5" />
      <path d="M7.25 5.35v3.8" />
      <path d="M5.35 7.25h3.8" />
    </Svg>
  )
}

export function IconChart({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M2.5 13h11" />
      <path d="M4.75 9.75V13" />
      <path d="M8 6.5V13" />
      <path d="M11.25 3.75V13" />
    </Svg>
  )
}

export function IconSliders({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M2.5 4.25h3.25M8.25 4.25h5.25" />
      <circle cx="7" cy="4.25" r="1.25" />
      <path d="M2.5 8h6.25M11.25 8h2.25" />
      <circle cx="10" cy="8" r="1.25" />
      <path d="M2.5 11.75h2.25M7.25 11.75h6.25" />
      <circle cx="6" cy="11.75" r="1.25" />
    </Svg>
  )
}

export function IconPlug({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M6 2.5v2.75" />
      <path d="M10 2.5v2.75" />
      <path d="M4 5.25h8v2a4 4 0 0 1-8 0v-2Z" />
      <path d="M8 11.25v2.5" />
    </Svg>
  )
}

export function IconWifiOff({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M2.25 2.25L13.75 13.75" />
      <path d="M13.25 6.35a7.5 7.5 0 0 0-5.25-2.1c-.85 0-1.67.14-2.43.4" />
      <path d="M2.75 6.35a7.5 7.5 0 0 1 1.25-.98" />
      <path d="M11.1 8.85a4.5 4.5 0 0 0-1.65-.92" />
      <path d="M4.9 8.85a4.5 4.5 0 0 1 2.2-1.2" />
      <circle cx="8" cy="12" r="0.9" fill="currentColor" stroke="none" />
    </Svg>
  )
}

/* ------------------------------------------------------------------------- V6 Guardrails, GitLens, Structure & Palette Icons */

export function IconShield({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M8 2.1L13 4.2v3.65c0 3.05-2.08 5.45-5 6.3-2.92-.85-5-3.25-5-6.3V4.2L8 2.1Z" />
      <path d="M5.75 8.15L7.35 9.75L10.5 6.45" />
    </Svg>
  )
}

export function IconHistory({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M3 8a5 5 0 1 0 1.4-3.45L2.75 6.2" />
      <path d="M2.75 3.35v2.85h2.85" />
      <path d="M8 5.25V8.1l2 1.15" />
    </Svg>
  )
}

export function IconSplit({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.6" />
      <path d="M8 2.75v10.5" />
    </Svg>
  )
}

export function IconCommand({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M5.25 5.25a1.65 1.65 0 1 1 1.65-1.65v8.8a1.65 1.65 0 1 1-1.65-1.65h5.5a1.65 1.65 0 1 1-1.65 1.65V3.6a1.65 1.65 0 1 1 1.65 1.65h-5.5Z" />
    </Svg>
  )
}

export function IconFolder({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M2.25 4.5a1.25 1.25 0 0 1 1.25-1.25h3l1.35 1.45h4.65a1.25 1.25 0 0 1 1.25 1.25v5.55a1.25 1.25 0 0 1-1.25 1.25H3.5a1.25 1.25 0 0 1-1.25-1.25V4.5Z" />
    </Svg>
  )
}

export function IconLayout({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <rect x="2.25" y="2.5" width="11.5" height="11" rx="1.6" />
      <path d="M2.25 6.25h11.5" />
      <path d="M7.25 6.25v7.25" />
    </Svg>
  )
}

export function IconActivity({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M2 8.25h2.4l1.6-4.25 2.55 8 1.7-3.75H14" />
    </Svg>
  )
}

export function IconMessage({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M3 3.25h10a1.25 1.25 0 0 1 1.25 1.25v6a1.25 1.25 0 0 1-1.25 1.25H6.6L3.5 13.75v-2H3A1.25 1.25 0 0 1 1.75 10.5v-6A1.25 1.25 0 0 1 3 3.25Z" />
    </Svg>
  )
}

export function IconPlay({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M4.5 3.25L12.5 8L4.5 12.75V3.25Z" />
    </Svg>
  )
}

export function IconTrash({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M2.75 4.5h10.5" />
      <path d="M6 4.5V3.1a.85.85 0 0 1 .85-.85h2.3a.85.85 0 0 1 .85.85v1.4" />
      <path d="M4.25 4.5l.6 8.1a1.1 1.1 0 0 0 1.1 1.05h4.1a1.1 1.1 0 0 0 1.1-1.05l.6-8.1" />
      <path d="M6.75 7.25v4M9.25 7.25v4" />
    </Svg>
  )
}

export function IconLink({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <path d="M6.75 9.25L9.25 6.75" />
      <path d="M5.7 11.45a2.65 2.65 0 0 1-3.75-3.75l1.65-1.65a2.65 2.65 0 0 1 3.75 0" />
      <path d="M10.3 4.55a2.65 2.65 0 0 1 3.75 3.75l-1.65 1.65a2.65 2.65 0 0 1-3.75 0" />
    </Svg>
  )
}

/* ------------------------------------------------------------------------- Runtime Agent Glyph System */

const AGENT_GLYPH_COLORS = {
  agy: 'var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))',
  claude: '#d97757',
  codex: 'var(--dsw-alias-state-success-primary, var(--fleet-c-success, #10a37f))',
  pi: 'var(--dsw-alias-chart-messages, #0ea5e9)',
  opencode: 'var(--dsw-alias-chart-system, #6366f1)',
  bot: 'var(--dsw-alias-chart-tools, #8b5cf6)',
  default: 'var(--fleet-text-2, currentColor)',
}

function resolveAgentGlyphKind(kind, isBot) {
  if (isBot) return 'bot'
  const raw = String(kind || '').trim().toLowerCase()
  if (!raw) return 'default'
  if (raw === 'agy' || raw === 'antigravity' || raw === 'antigravity-cli') return 'agy'
  if (raw === 'claude' || raw === 'claude-code' || raw.startsWith('claude')) return 'claude'
  if (raw === 'codex' || raw === 'openai') return 'codex'
  if (raw === 'pi') return 'pi'
  if (raw === 'opencode' || raw === 'open-code') return 'opencode'
  if (raw === 'bot' || raw === 'webhook' || raw === 'daemon' || raw === 'im') return 'bot'
  return 'default'
}

function renderGlyphMark(resolved) {
  switch (resolved) {
    case 'agy':
      return (
        <g>
          {/* Twin-orbit prism star mark */}
          <ellipse
            cx="8"
            cy="8"
            rx="6"
            ry="2.2"
            transform="rotate(-32 8 8)"
            stroke="currentColor"
            strokeWidth="1.15"
            opacity="0.52"
          />
          <ellipse
            cx="8"
            cy="8"
            rx="6"
            ry="2.2"
            transform="rotate(32 8 8)"
            stroke="currentColor"
            strokeWidth="1.15"
            opacity="0.52"
          />
          <path
            d="M8 2.6L9.45 6.55L13.4 8L9.45 9.45L8 13.4L6.55 9.45L2.6 8L6.55 6.55Z"
            fill="currentColor"
            stroke="none"
          />
        </g>
      )

    case 'claude':
      return (
        <g stroke="currentColor" strokeLinecap="round">
          {/* 8-ray radial geometric starburst */}
          <path d="M8 2.1V5.2M8 10.8V13.9M2.1 8H5.2M10.8 8H13.9" strokeWidth="1.65" />
          <path d="M3.9 3.9L6 6M10 10L12.1 12.1M12.1 3.9L10 6M6 10L3.9 12.1" strokeWidth="1.45" />
          <circle cx="8" cy="8" r="1.45" fill="currentColor" stroke="none" />
        </g>
      )

    case 'codex':
      return (
        <g stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
          {/* Sharp terminal bracket/cursor box */}
          <rect x="2" y="2.6" width="12" height="10.8" rx="2.3" />
          <path d="M4.8 6.2L7.3 8L4.8 9.8" />
          <path d="M8.8 9.8H11.4" />
        </g>
      )

    case 'pi':
      return (
        <g stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          {/* Crisp geometric pi glyph */}
          <path d="M2.8 4.8H13.2" />
          <path d="M5.6 4.8V12.5" />
          <path d="M10.3 4.8V11.1C10.3 12 10.95 12.6 11.95 12.5" />
        </g>
      )

    case 'opencode':
      return (
        <g>
          {/* Open angle code diamond */}
          <path
            d="M6.2 3.7L2.2 8L6.2 12.3M9.8 3.7L13.8 8L9.8 12.3"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M8 6.1L9.9 8L8 9.9L6.1 8Z" fill="currentColor" stroke="none" />
        </g>
      )

    case 'bot':
      return (
        <g>
          {/* Hex/circuit external bot node */}
          <path
            d="M8 1.9L13.1 4.9V11.1L8 14.1L2.9 11.1V4.9Z"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinejoin="round"
          />
          <path
            d="M8 6.1V3.6M6.4 8.9L4.3 10.1M9.6 8.9L11.7 10.1"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            opacity="0.72"
          />
          <circle cx="8" cy="8" r="1.8" fill="currentColor" stroke="none" />
        </g>
      )

    default:
      return (
        <g>
          {/* Clean agent node mark */}
          <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.45" />
          <path d="M8 5.2L10.8 8L8 10.8L5.2 8Z" fill="currentColor" stroke="none" />
        </g>
      )
  }
}

export function AgentGlyph({
  kind,
  isBot = false,
  isRemote = false,
  size = 16,
  className = '',
  style,
  ...rest
}) {
  const resolved = resolveAgentGlyphKind(kind, isBot)
  const color = AGENT_GLYPH_COLORS[resolved] || AGENT_GLYPH_COLORS.default
  const cls = [
    'dsh-fleet-agent-glyph',
    `dsh-fleet-agent-glyph--${resolved}`,
    isRemote ? 'dsh-fleet-agent-glyph--remote' : '',
    className,
  ].filter(Boolean).join(' ')

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={cls}
      data-agent-glyph={resolved}
      data-remote={isRemote ? 'true' : undefined}
      style={{
        flexShrink: 0,
        display: 'inline-block',
        verticalAlign: 'middle',
        color,
        ...style,
      }}
      {...rest}
    >
      {renderGlyphMark(resolved)}
      {isRemote && (
        <g>
          <circle
            cx="13.25"
            cy="2.75"
            r="2.45"
            fill="var(--fleet-bg, #ffffff)"
            stroke="none"
          />
          <circle
            cx="13.25"
            cy="2.75"
            r="1.55"
            fill="var(--dsw-alias-state-business-primary, var(--fleet-accent, #3964fe))"
            stroke="none"
          />
        </g>
      )}
    </svg>
  )
}
