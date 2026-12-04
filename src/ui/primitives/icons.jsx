/**
 * V13 Icon System V2 (Apple SF-Symbols Geometric Aesthetic):
 *  - Preserves 100% of all V1-V12 icon exports & signatures.
 *  - Unified 16x16 grid, 1.55px-1.7px stroke, round caps/joins, crisp in Light & Quartz Dark.
 *  - 38+ native SVG industry engineering / observability / Git / CI / FinOps / Infra icons.
 *  - `IconTile` macOS Sequoia tinted squircle icon badges (8 jewel tones).
 *  - `FileTypeIcon` V2 full-stack extension & special-filename icon system (Sequoia jewel palette).
 *  - `AgentGlyph` V2 dual-tone / gradient brand vector system (15 brands + alias resolution).
 *  - Zero UI emojis, 100% opaque solid rendering; bundled statically by `Bun.build`.
 */
import { useRef } from 'react'

function Svg({ size = 14, strokeWidth = 1.55, className, style, children, ...rest }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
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

/**
 * Lazy-load a tree-shaken `lucide-react` icon module on first render so module evaluation
 * inside Node / non-DOM bundle loaders never invokes `React.forwardRef` at load time, while
 * `Bun.build` statically bundles ONLY the referenced subpath files with zero external requires.
 */
function lazyLucide(loader, defaultSize = 14, defaultStroke = 1.5) {
  let Comp = null
  return function WrappedLucideIcon({ size = defaultSize, strokeWidth = defaultStroke, style, ...props }) {
    if (!Comp) {
      const mod = loader()
      Comp = mod?.default || mod || null
    }
    if (!Comp) return null
    return (
      <Comp
        size={size}
        strokeWidth={strokeWidth}
        aria-hidden="true"
        style={{ flexShrink: 0, display: 'inline-block', verticalAlign: 'middle', ...style }}
        {...props}
      />
    )
  }
}

/* ------------------------------------------------------------------------- Core V1-V4 Icon Primitives */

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

export function IconPause({ size = 14, ...props }) {
  return (
    <Svg size={size} {...props}>
      <rect x="4" y="3.5" width="2.75" height="9" rx="1" fill="currentColor" stroke="none" />
      <rect x="9.25" y="3.5" width="2.75" height="9" rx="1" fill="currentColor" stroke="none" />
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

/* ------------------------------------------------------------------------- V8 Tree-Shaken Lucide Iconography */

export const IconCube3D = lazyLucide(() => require('lucide-react/dist/esm/icons/box.js'), 14, 1.65)
export const IconOrbit = lazyLucide(() => require('lucide-react/dist/esm/icons/orbit.js'), 14, 1.65)
export const IconZap = lazyLucide(() => require('lucide-react/dist/esm/icons/zap.js'), 14, 1.65)
export const IconLayers = lazyLucide(() => require('lucide-react/dist/esm/icons/layers.js'), 14, 1.65)
export const IconNetwork = lazyLucide(() => require('lucide-react/dist/esm/icons/network.js'), 14, 1.65)
export const IconGlobe = lazyLucide(() => require('lucide-react/dist/esm/icons/globe.js'), 14, 1.65)
export const IconCompass = lazyLucide(() => require('lucide-react/dist/esm/icons/compass.js'), 14, 1.65)
export const IconMaximize = lazyLucide(() => require('lucide-react/dist/esm/icons/maximize-2.js'), 14, 1.65)
export const IconMinimize = lazyLucide(() => require('lucide-react/dist/esm/icons/minimize-2.js'), 14, 1.65)
export const IconZoomIn = lazyLucide(() => require('lucide-react/dist/esm/icons/zoom-in.js'), 14, 1.65)
export const IconZoomOut = lazyLucide(() => require('lucide-react/dist/esm/icons/zoom-out.js'), 14, 1.65)
export const IconTarget = lazyLucide(() => require('lucide-react/dist/esm/icons/target.js'), 14, 1.65)
export const IconWarningTriangle = lazyLucide(() => require('lucide-react/dist/esm/icons/triangle-alert.js'), 14, 1.65)
export const IconInfoCircle = lazyLucide(() => require('lucide-react/dist/esm/icons/info.js'), 14, 1.65)
export const IconTable = lazyLucide(() => require('lucide-react/dist/esm/icons/table-2.js'), 14, 1.65)
export const IconBarChart = lazyLucide(() => require('lucide-react/dist/esm/icons/chart-column.js'), 14, 1.65)
export const IconFolderOpen = lazyLucide(() => require('lucide-react/dist/esm/icons/folder-open.js'), 14, 1.65)
export const IconCodeFile = lazyLucide(() => require('lucide-react/dist/esm/icons/file-code-2.js'), 14, 1.65)
export const IconBookmark = lazyLucide(() => require('lucide-react/dist/esm/icons/bookmark.js'), 14, 1.65)
export const IconClock = lazyLucide(() => require('lucide-react/dist/esm/icons/clock.js'), 14, 1.65)
export const IconPanelRight = lazyLucide(() => require('lucide-react/dist/esm/icons/panel-right.js'), 14, 1.65)
export const IconColumns = lazyLucide(() => require('lucide-react/dist/esm/icons/columns-2.js'), 14, 1.65)
export const IconRadio = lazyLucide(() => require('lucide-react/dist/esm/icons/radio.js'), 14, 1.65)
export const IconWorkflow = lazyLucide(() => require('lucide-react/dist/esm/icons/workflow.js'), 14, 1.65)
export const IconListTree = lazyLucide(() => require('lucide-react/dist/esm/icons/list-tree.js'), 14, 1.65)
export const IconBot = lazyLucide(() => require('lucide-react/dist/esm/icons/bot.js'), 14, 1.65)
export const IconEdit = lazyLucide(() => require('lucide-react/dist/esm/icons/pencil.js'), 14, 1.65)
export const IconPlus = lazyLucide(() => require('lucide-react/dist/esm/icons/plus.js'), 14, 1.8)
export const IconSearch = lazyLucide(() => require('lucide-react/dist/esm/icons/search.js'), 14, 1.7)
export const IconLayoutGrid = lazyLucide(() => require('lucide-react/dist/esm/icons/layout-grid.js'), 14, 1.65)
export const IconRows = lazyLucide(() => require('lucide-react/dist/esm/icons/rows-3.js'), 14, 1.65)
export const IconSparkleChart = lazyLucide(() => require('lucide-react/dist/esm/icons/sparkles.js'), 14, 1.65)
export const IconSlidersHorizontal = lazyLucide(() => require('lucide-react/dist/esm/icons/sliders-horizontal.js'), 14, 1.65)
export const IconTerminalSquare = lazyLucide(() => require('lucide-react/dist/esm/icons/square-terminal.js'), 14, 1.65)

const LazyStarBase = lazyLucide(() => require('lucide-react/dist/esm/icons/star.js'), 14, 1.65)
const LazyPinBase = lazyLucide(() => require('lucide-react/dist/esm/icons/pin.js'), 14, 1.65)

export function IconStar({ size = 14, filled = false, strokeWidth = 1.65, style, ...props }) {
  return (
    <LazyStarBase
      size={size}
      strokeWidth={strokeWidth}
      fill={filled ? 'currentColor' : 'none'}
      style={style}
      {...props}
    />
  )
}

export function IconPin({ size = 14, filled = false, strokeWidth = 1.65, style, ...props }) {
  return (
    <LazyPinBase
      size={size}
      strokeWidth={strokeWidth}
      fill={filled ? 'currentColor' : 'none'}
      style={style}
      {...props}
    />
  )
}

/* ------------------------------------------------------------------------- V13 Industry Engineering / Observability / Git / DevOps Icons */

/* -- Perf / Cache / Concurrency -- */

export function IconCpu({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <rect x="4.5" y="4.5" width="7" height="7" rx="1.4" />
      <rect x="6.75" y="6.75" width="2.5" height="2.5" rx="0.4" />
      <path d="M6.5 2V4.5M9.5 2V4.5M6.5 11.5V14M9.5 11.5V14" />
      <path d="M2 6.5H4.5M2 9.5H4.5M11.5 6.5H14M11.5 9.5H14" />
    </Svg>
  )
}

export function IconMemory({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <rect x="2" y="4.25" width="12" height="6.25" rx="1.4" />
      <rect x="4.25" y="6.1" width="2.6" height="2.55" rx="0.45" />
      <rect x="9.15" y="6.1" width="2.6" height="2.55" rx="0.45" />
      <path d="M4.25 10.5V13M6.75 10.5V13M9.25 10.5V13M11.75 10.5V13" />
    </Svg>
  )
}

export function IconCacheHit({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <ellipse cx="7" cy="4.1" rx="4.5" ry="1.65" />
      <path d="M2.5 4.1v6.8c0 .84 1.75 1.54 4 1.63" />
      <path d="M11.5 4.1v3.2" />
      <path d="M2.5 7.5c0 .75 1.4 1.38 3.3 1.57" />
      <path d="M8.5 11.35L10.35 13.2L13.75 9.4" />
    </Svg>
  )
}

export function IconCacheMiss({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <ellipse cx="7" cy="4.1" rx="4.5" ry="1.65" />
      <path d="M2.5 4.1v6.8c0 .84 1.75 1.54 4 1.63" />
      <path d="M11.5 4.1v3.2" />
      <path d="M2.5 7.5c0 .75 1.4 1.38 3.3 1.57" />
      <path d="M9.35 9.65L13.25 13.55M13.25 9.65L9.35 13.55" />
    </Svg>
  )
}

export function IconBolt({ size = 14, strokeWidth = 1.6, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M9 1.9L3.4 8.85H7.9L7 14.1L12.6 7.15H8.1L9 1.9Z" />
    </Svg>
  )
}

export function IconFlame({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M8.4 1.95C9.4 4.15 12.6 5.45 12.6 9.15a4.6 4.6 0 1 1-9.2 0c0-1.95 1.05-3.45 2.1-4.45.2 1.25.95 2.05 1.6 2.15-.15-1.75.4-3.5 1.3-4.9Z" />
      <path d="M8 13.75a1.95 1.95 0 0 1-1.95-1.95c0-1.05.7-1.9 1.95-2.6 1.25.7 1.95 1.55 1.95 2.6A1.95 1.95 0 0 1 8 13.75Z" />
    </Svg>
  )
}

export function IconQueue({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <rect x="2.25" y="4.25" width="2.4" height="7.5" rx="0.8" />
      <rect x="6.25" y="4.25" width="2.4" height="7.5" rx="0.8" />
      <path d="M10.75 8H14" />
      <path d="M12.35 6.1L14.2 8L12.35 9.9" />
    </Svg>
  )
}

export function IconPulse({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="M3.6 8.2h2l1.25-2.75L8.75 10.7L10 8.2h2.4" />
    </Svg>
  )
}

export function IconTimer({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M6.25 2H9.75M8 2V3.6" />
      <path d="M12.3 4.3L13.35 3.25" />
      <circle cx="8" cy="8.85" r="5" />
      <path d="M8 8.85L10.4 6.75" />
    </Svg>
  )
}

export function IconCircuit({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M1.75 8.5H4.1" />
      <circle cx="5.25" cy="8.5" r="1.25" />
      <path d="M11.9 8.5H14.25" />
      <circle cx="10.75" cy="8.5" r="1.25" />
      <path d="M6.2 7.6L10.75 4.2" />
      <path d="M8 2.25v1.35" />
    </Svg>
  )
}

export function IconWaterfall({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M2.25 2.5V13.5" />
      <rect x="4.25" y="3" width="9.5" height="2.1" rx="0.7" />
      <rect x="5.75" y="6.95" width="5.2" height="2.1" rx="0.7" />
      <rect x="8.8" y="10.9" width="4.95" height="2.1" rx="0.7" />
    </Svg>
  )
}

export function IconLatency({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M2.25 13H13.75" />
      <path d="M4.25 13V9.5M7.5 13V5M10.75 13V7.5M13 13V10.5" />
      <path d="M2.25 3.75H13.75" strokeDasharray="1.8 1.8" />
    </Svg>
  )
}

export function IconDisk({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M2.75 9.25L4.1 3.75a1.25 1.25 0 0 1 1.22-.95h5.36a1.25 1.25 0 0 1 1.22.95l1.35 5.5" />
      <rect x="2.25" y="9.25" width="11.5" height="4" rx="1.25" />
      <circle cx="5" cy="11.25" r="0.65" fill="currentColor" stroke="none" />
      <path d="M8.5 11.25H11.25" />
    </Svg>
  )
}

/* -- Git / CI / Delivery -- */

export function IconGitMerge({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="10.25" r="1.5" />
      <path d="M4.5 5v6" />
      <path d="M4.5 5c0 3.2 2.2 5.25 5.5 5.25" />
    </Svg>
  )
}

export function IconGitPullRequest({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="12.5" r="1.5" />
      <path d="M4.5 5v6" />
      <path d="M9 3.5h1.25A1.25 1.25 0 0 1 11.5 4.75V11" />
      <path d="M9.9 2.25L8.4 3.5L9.9 4.75" />
    </Svg>
  )
}

export function IconGitStash({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M2.25 7.5H5.2L6.2 9.4H9.8L10.8 7.5H13.75V12.25a1.5 1.5 0 0 1-1.5 1.5H3.75a1.5 1.5 0 0 1-1.5-1.5V7.5Z" />
      <path d="M8 2.25V7.1M5.85 5.15L8 7.3L10.15 5.15" />
    </Svg>
  )
}

export function IconGitTag({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M2.25 7.55V3.5a1.25 1.25 0 0 1 1.25-1.25h4.05a1.25 1.25 0 0 1 .88.37l5.05 5.05a1.25 1.25 0 0 1 0 1.76l-4.05 4.05a1.25 1.25 0 0 1-1.76 0L2.62 8.43a1.25 1.25 0 0 1-.37-.88Z" />
      <circle cx="5.4" cy="5.4" r="0.85" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function IconGitConflict({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <circle cx="3.75" cy="3.5" r="1.4" />
      <circle cx="3.75" cy="12.5" r="1.4" />
      <path d="M3.75 4.9v6.2" />
      <circle cx="12.25" cy="12.5" r="1.4" />
      <path d="M12.25 11.1V8.5" />
      <path d="M9.6 2.5L13.4 6.3M13.4 2.5L9.6 6.3" />
    </Svg>
  )
}

export function IconGitCherryPick({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <circle cx="4.75" cy="11.25" r="2.2" />
      <circle cx="11.25" cy="11.25" r="2.2" />
      <path d="M5.1 9.05C5.6 5.9 7.1 3.9 9.5 2.5" />
      <path d="M10.9 9.05C10.5 6.3 9.9 4.3 9.5 2.5" />
      <path d="M9.5 2.5c1.6.1 2.75.75 3.3 1.75" />
    </Svg>
  )
}

export function IconGitCompare({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <circle cx="4" cy="3.75" r="1.45" />
      <circle cx="12" cy="12.25" r="1.45" />
      <path d="M8.75 3.75H10.6A1.4 1.4 0 0 1 12 5.15V10.8" />
      <path d="M9.8 2.45L8.4 3.75L9.8 5.05" />
      <path d="M7.25 12.25H5.4A1.4 1.4 0 0 1 4 10.85V5.2" />
      <path d="M6.2 10.95L7.6 12.25L6.2 13.55" />
    </Svg>
  )
}

export function IconPipeline({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <circle cx="3" cy="8" r="1.45" />
      <circle cx="8" cy="4.25" r="1.45" />
      <circle cx="8" cy="11.75" r="1.45" />
      <circle cx="13" cy="8" r="1.45" />
      <path d="M4.3 7.05L6.7 5.2M4.3 8.95L6.7 10.8M9.3 5.2L11.7 7.05M9.3 10.8L11.7 8.95" />
    </Svg>
  )
}

export function IconCheckCircle({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="M5.35 8.15L7.15 9.95L10.85 6.05" />
    </Svg>
  )
}

export function IconXCircle({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="M5.75 5.75L10.25 10.25M10.25 5.75L5.75 10.25" />
    </Svg>
  )
}

export function IconClockAlert({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M13.85 7.45A5.85 5.85 0 1 0 8.5 13.8" />
      <path d="M8 4.8V8L10 9.1" />
      <path d="M12.75 9.5V11.8" />
      <circle cx="12.75" cy="13.55" r="0.65" fill="currentColor" stroke="none" />
    </Svg>
  )
}

/* -- Infra / Protocol / FinOps / UI -- */

export function IconMcp({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M2.4 9.6L7 5a2 2 0 0 1 2.83 2.83L6.4 11.25" />
      <path d="M5.1 12.3L9.7 7.7a2 2 0 0 1 2.83 2.83L10.1 12.95" />
      <path d="M9.8 10.5L13.1 13.8" />
    </Svg>
  )
}

export function IconDocker({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <rect x="4.1" y="5.1" width="2.1" height="2" rx="0.3" />
      <rect x="6.8" y="5.1" width="2.1" height="2" rx="0.3" />
      <rect x="9.5" y="5.1" width="2.1" height="2" rx="0.3" />
      <rect x="6.8" y="2.6" width="2.1" height="2" rx="0.3" />
      <path d="M2 8.75H12.5c.85-.2 1.45-.7 1.65-1.45-.45-.35-1.1-.4-1.65-.15" />
      <path d="M2 8.75c.1 2.8 2.15 4.6 5.4 4.6 3.5 0 5.65-1.75 6.1-4.6" />
    </Svg>
  )
}

export function IconContainer({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M8 1.9L13.4 4.85V11.15L8 14.1L2.6 11.15V4.85L8 1.9Z" />
      <path d="M2.6 4.85L8 7.8L13.4 4.85" />
      <path d="M8 7.8V14.1" />
    </Svg>
  )
}

export function IconCloud({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M4.75 12.25h6.65a2.42 2.42 0 0 0 .15-4.82 3.5 3.5 0 0 0-6.7-.18 2.55 2.55 0 0 0-.1 5Z" />
    </Svg>
  )
}

export function IconWebhook({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <circle cx="8" cy="3.85" r="1.35" />
      <circle cx="3.85" cy="11.4" r="1.35" />
      <circle cx="12.15" cy="11.4" r="1.35" />
      <path d="M5.75 5.25a2.65 2.65 0 1 1 4.5 0" />
      <path d="M7.3 5.05L4.55 10.2" />
      <path d="M5.2 11.4H10.8" />
      <path d="M11.45 10.2L9.85 7.25" />
    </Svg>
  )
}

export function IconApi({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M5 3.1C3.8 3.1 3.5 3.7 3.5 4.8V6.5C3.5 7.3 3 7.8 2.25 8C3 8.2 3.5 8.7 3.5 9.5V11.2C3.5 12.3 3.8 12.9 5 12.9" />
      <path d="M11 3.1C12.2 3.1 12.5 3.7 12.5 4.8V6.5C12.5 7.3 13 7.8 13.75 8C13 8.2 12.5 8.7 12.5 9.5V11.2C12.5 12.3 12.2 12.9 11 12.9" />
      <circle cx="6.25" cy="8" r="0.85" fill="currentColor" stroke="none" />
      <circle cx="9.75" cy="8" r="0.85" fill="currentColor" stroke="none" />
      <path d="M7.1 8H8.9" />
    </Svg>
  )
}

export function IconKey({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <circle cx="5.4" cy="5.4" r="2.8" />
      <path d="M7.4 7.4L13.5 13.5" />
      <path d="M10.8 10.8L12.3 9.3M12.3 12.3L13.7 10.9" />
    </Svg>
  )
}

export function IconFilter({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M2.25 3.25H13.75L9.5 8.2V12.5L6.5 13.75V8.2L2.25 3.25Z" />
    </Svg>
  )
}

export function IconEyeOff({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M2.25 2.25L13.75 13.75" />
      <path d="M6.45 4.2A6.5 6.5 0 0 1 8 4c4 0 6.25 4 6.25 4a11.3 11.3 0 0 1-1.95 2.45" />
      <path d="M9.75 11.75A6.7 6.7 0 0 1 8 12c-4 0-6.25-4-6.25-4a11.2 11.2 0 0 1 2.4-2.75" />
      <path d="M6.75 6.85a1.75 1.75 0 0 0 2.4 2.4" />
    </Svg>
  )
}

export function IconSync({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M13.25 7.25A5.25 5.25 0 0 0 3.7 4.95" />
      <path d="M3.25 2.75V5.25H5.75" />
      <path d="M2.75 8.75a5.25 5.25 0 0 0 9.55 2.3" />
      <path d="M12.75 13.25v-2.5h-2.5" />
    </Svg>
  )
}

export function IconSparkles({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M6.75 2.1L7.85 5.65L11.4 6.75L7.85 7.85L6.75 11.4L5.65 7.85L2.1 6.75L5.65 5.65L6.75 2.1Z" />
      <path d="M12.1 9.8L12.65 11.35L14.2 11.9L12.65 12.45L12.1 14L11.55 12.45L10 11.9L11.55 11.35L12.1 9.8Z" />
    </Svg>
  )
}

export function IconCoins({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <circle cx="6.1" cy="9.6" r="3.8" />
      <path d="M6.1 7.9v3.4" />
      <path d="M6.7 5.85a3.75 3.75 0 1 1 3.3 5.25" />
    </Svg>
  )
}

export function IconShieldAlert({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M8 2.1L13 4.2v3.65c0 3.05-2.08 5.45-5 6.3-2.92-.85-5-3.25-5-6.3V4.2L8 2.1Z" />
      <path d="M8 5.45V8.45" />
      <circle cx="8" cy="10.7" r="0.65" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function IconDownload({ size = 14, strokeWidth = 1.55, ...props }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth} {...props}>
      <path d="M8 2.5V10.1" />
      <path d="M5 7.35L8 10.35L11 7.35" />
      <path d="M2.75 11.5v1a1.25 1.25 0 0 0 1.25 1.25h8a1.25 1.25 0 0 0 1.25-1.25v-1" />
    </Svg>
  )
}

/* ------------------------------------------------------------------------- V15 Restrained Hairline IconTile */

const NEUTRAL_TILE_BG = 'var(--fl-bg-sheet, #f8f9fb)'
const NEUTRAL_TILE_BD = 'var(--fl-edge, rgba(15, 23, 42, 0.09))'

const ICON_TILE_TONES = {
  blue: {
    color: 'var(--fleet-tile-blue-fg, var(--fleet-c-blue, #007AFF))',
    bg: 'var(--fleet-tile-blue-bg, ' + NEUTRAL_TILE_BG + ')',
    border: 'var(--fleet-tile-blue-bd, ' + NEUTRAL_TILE_BD + ')',
  },
  indigo: {
    color: 'var(--fleet-tile-indigo-fg, var(--fleet-c-indigo, #2563EB))',
    bg: 'var(--fleet-tile-indigo-bg, ' + NEUTRAL_TILE_BG + ')',
    border: 'var(--fleet-tile-indigo-bd, ' + NEUTRAL_TILE_BD + ')',
  },
  teal: {
    color: 'var(--fleet-tile-teal-fg, var(--fleet-c-teal, #0891B2))',
    bg: 'var(--fleet-tile-teal-bg, ' + NEUTRAL_TILE_BG + ')',
    border: 'var(--fleet-tile-teal-bd, ' + NEUTRAL_TILE_BD + ')',
  },
  emerald: {
    color: 'var(--fleet-tile-emerald-fg, var(--fleet-c-emerald, #16A34A))',
    bg: 'var(--fleet-tile-emerald-bg, ' + NEUTRAL_TILE_BG + ')',
    border: 'var(--fleet-tile-emerald-bd, ' + NEUTRAL_TILE_BD + ')',
  },
  amber: {
    color: 'var(--fleet-tile-amber-fg, var(--fleet-c-amber, #D97706))',
    bg: 'var(--fleet-tile-amber-bg, ' + NEUTRAL_TILE_BG + ')',
    border: 'var(--fleet-tile-amber-bd, ' + NEUTRAL_TILE_BD + ')',
  },
  coral: {
    color: 'var(--fleet-tile-coral-fg, var(--fleet-c-coral, #DC2626))',
    bg: 'var(--fleet-tile-coral-bg, ' + NEUTRAL_TILE_BG + ')',
    border: 'var(--fleet-tile-coral-bd, ' + NEUTRAL_TILE_BD + ')',
  },
  violet: {
    color: 'var(--fleet-tile-violet-fg, var(--fleet-c-violet, #0891B2))',
    bg: 'var(--fleet-tile-violet-bg, ' + NEUTRAL_TILE_BG + ')',
    border: 'var(--fleet-tile-violet-bd, ' + NEUTRAL_TILE_BD + ')',
  },
  slate: {
    color: 'var(--fleet-tile-slate-fg, var(--fleet-c-slate, #64748B))',
    bg: 'var(--fleet-tile-slate-bg, ' + NEUTRAL_TILE_BG + ')',
    border: 'var(--fleet-tile-slate-bd, ' + NEUTRAL_TILE_BD + ')',
  },
}

/**
 * Restrained hairline squircle icon badge (`tone`: blue | indigo | teal | emerald | amber | coral | violet | slate).
 * Uses neutral surface + 1px hairline + semantic stroke; `violet` & `indigo` map cleanly to teal/cobalt chrome.
 */
export function IconTile({
  children,
  icon: IconComp,
  tone = 'slate',
  size = 22,
  className = '',
  style,
  ...rest
}) {
  const safeTone = Object.hasOwn(ICON_TILE_TONES, tone) ? tone : 'slate'
  const palette = ICON_TILE_TONES[safeTone]
  const radius = Math.max(6, Math.round(size * 0.28))
  const iconSize = Math.max(10, Math.round(size * 0.56))
  const cls = ['dsh-fleet-icon-tile', `dsh-fleet-icon-tile--${safeTone}`, className]
    .filter(Boolean)
    .join(' ')

  return (
    <span
      className={cls}
      data-tone={safeTone}
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        color: palette.color,
        background: palette.bg,
        border: `var(--fl-hairline, 1px) solid ${palette.border}`,
        boxShadow: 'var(--fl-inset-top, none)',
        ...style,
      }}
      {...rest}
    >
      {IconComp ? <IconComp size={iconSize} /> : children}
    </span>
  )
}

/* ------------------------------------------------------------------------- V13 FileTypeIcon V2 (Full-Stack Sequoia Palette) */

function FileGlyphCode(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <path d="M3.5 2h5.5L12.5 5.5V13a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z" />
      <path d="M9 2v3.5h3.5" />
      <path d="M6.35 8.15L4.85 9.65L6.35 11.15M9.65 8.15L11.15 9.65L9.65 11.15" />
    </Svg>
  )
}

function FileGlyphJson(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <path d="M3.5 2h5.5L12.5 5.5V13a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z" />
      <path d="M9 2v3.5h3.5" />
      <path d="M6.4 7.8c-.65 0-.95.35-.95.9v.35c0 .35-.25.6-.65.65.4.05.65.3.65.65v.35c0 .55.3.9.95.9" />
      <path d="M9.6 7.8c.65 0 .95.35.95.9v.35c0 .35.25.6.65.65-.4.05-.65.3-.65.65v.35c0 .55-.3.9-.95.9" />
    </Svg>
  )
}

function FileGlyphConfig(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <path d="M3.5 2h5.5L12.5 5.5V13a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z" />
      <path d="M9 2v3.5h3.5" />
      <path d="M5 8.4h6M5 10.9h6" />
      <circle cx="6.75" cy="8.4" r="0.85" fill="currentColor" stroke="none" />
      <circle cx="9.25" cy="10.9" r="0.85" fill="currentColor" stroke="none" />
    </Svg>
  )
}

function FileGlyphDoc(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <path d="M3.5 2h5.5L12.5 5.5V13a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z" />
      <path d="M9 2v3.5h3.5" />
      <path d="M5 8.25h6M5 10.75h4" />
    </Svg>
  )
}

function FileGlyphTerminal(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <path d="M3.5 2h5.5L12.5 5.5V13a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z" />
      <path d="M9 2v3.5h3.5" />
      <path d="M5 8.35L6.75 9.85L5 11.35M7.9 11.35h2.6" />
    </Svg>
  )
}

function FileGlyphDatabase(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <ellipse cx="8" cy="4.15" rx="4.75" ry="1.7" />
      <path d="M3.25 4.15v7.7c0 .94 2.13 1.7 4.75 1.7s4.75-.76 4.75-1.7v-7.7" />
      <path d="M3.25 8c0 .94 2.13 1.7 4.75 1.7s4.75-.76 4.75-1.7" />
    </Svg>
  )
}

function FileGlyphSchema(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <path d="M8 2.15L13 5v6L8 13.85L3 11V5L8 2.15Z" />
      <circle cx="8" cy="8" r="1.65" />
      <path d="M8 2.15V6.35M13 5L9.45 7.15M3 5L6.55 7.15" />
    </Svg>
  )
}

function FileGlyphEnv(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <circle cx="5.4" cy="5.4" r="2.7" />
      <path d="M7.35 7.35L13.4 13.4" />
      <path d="M10.75 10.75L12.25 9.25M12.2 12.2L13.6 10.8" />
    </Svg>
  )
}

function FileGlyphLock(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <rect x="3.4" y="7.25" width="9.2" height="6.5" rx="1.5" />
      <path d="M5.6 7.25V5.25a2.4 2.4 0 0 1 4.8 0v2" />
    </Svg>
  )
}

function FileGlyphImage(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.8" />
      <circle cx="5.6" cy="6.1" r="0.95" fill="currentColor" stroke="none" />
      <path d="M3.2 12.1L6.6 8.8L9 11L10.8 9.2L13.1 11.9" />
    </Svg>
  )
}

function FileGlyphVideo(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <rect x="2" y="3" width="12" height="10" rx="1.8" />
      <path d="M6.5 5.8L10.7 8L6.5 10.2V5.8Z" />
    </Svg>
  )
}

function FileGlyphSheet(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.6" />
      <path d="M2.25 6.35H13.75M2.25 9.8H13.75M6.5 6.35V13.25" />
    </Svg>
  )
}

function FileGlyphPdf(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <path d="M3.5 2h5.5L12.5 5.5V13a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z" />
      <path d="M9 2v3.5h3.5" />
      <rect x="4.65" y="8" width="6.7" height="3.2" rx="0.65" />
    </Svg>
  )
}

function FileGlyphBuild(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <circle cx="8" cy="8" r="2.35" />
      <path d="M8 2.25V4M8 12V13.75M2.25 8H4M12 8H13.75" />
      <path d="M3.95 3.95L5.2 5.2M10.8 10.8L12.05 12.05M12.05 3.95L10.8 5.2M5.2 10.8L3.95 12.05" />
    </Svg>
  )
}

function FileGlyphGit(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <path d="M8 2.1L13.9 8L8 13.9L2.1 8L8 2.1Z" />
      <circle cx="8" cy="6.15" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="8" cy="10.15" r="0.9" fill="currentColor" stroke="none" />
      <path d="M8 6.15v4" />
    </Svg>
  )
}

function FileGlyphGeneric(props) {
  return (
    <Svg strokeWidth={1.65} {...props}>
      <path d="M3.5 2h5.5L12.5 5.5V13a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z" />
      <path d="M9 2v3.5h3.5" />
    </Svg>
  )
}

const DOCKER_FILE_SPEC = { key: 'docker', color: '#0EA5E9', Comp: IconDocker }
const BUILD_FILE_SPEC = { key: 'build', color: '#F59E0B', Comp: FileGlyphBuild }
const GIT_FILE_SPEC = { key: 'git', color: '#F05032', Comp: FileGlyphGit }
const ENV_FILE_SPEC = { key: 'env', color: '#E5A00D', Comp: FileGlyphEnv }
const LOCK_FILE_SPEC = { key: 'lock', color: '#64748B', Comp: FileGlyphLock }
const CONFIG_FILE_SPEC = { key: 'config', color: '#0891B2', Comp: FileGlyphConfig }
const DOC_FILE_SPEC = { key: 'doc', color: '#2563EB', Comp: FileGlyphDoc }
const OTHER_FILE_SPEC = { key: 'other', color: '#8E8E93', Comp: FileGlyphGeneric }

const FILE_TYPE_SPECS = [
  { exts: ['ts', 'tsx', 'mts', 'cts'], key: 'ts', color: '#3178C6', Comp: FileGlyphCode },
  { exts: ['js', 'jsx', 'mjs', 'cjs'], key: 'js', color: '#E5A00D', Comp: FileGlyphCode },
  { exts: ['py', 'pyi', 'pyw'], key: 'py', color: '#2BBAC5', Comp: FileGlyphCode },
  { exts: ['rs'], key: 'rs', color: '#E85D4A', Comp: FileGlyphCode },
  { exts: ['go'], key: 'go', color: '#00ADD8', Comp: FileGlyphCode },
  { exts: ['swift'], key: 'swift', color: '#F05138', Comp: FileGlyphCode },
  { exts: ['java', 'kt', 'kts'], key: 'jvm', color: '#C054C6', Comp: FileGlyphCode },
  { exts: ['c', 'cpp', 'cc', 'cxx', 'h', 'hpp', 'hh'], key: 'cpp', color: '#6366F1', Comp: FileGlyphCode },
  { exts: ['sh', 'zsh', 'bash', 'fish', 'ps1'], key: 'shell', color: '#30D158', Comp: FileGlyphTerminal },
  { exts: ['sql', 'sqlite', 'db'], key: 'sql', color: '#0EA5E9', Comp: FileGlyphDatabase },
  { exts: ['graphql', 'gql'], key: 'graphql', color: '#E535AB', Comp: FileGlyphSchema },
  { exts: ['proto'], key: 'proto', color: '#14B8A6', Comp: FileGlyphSchema },
  { exts: ['yaml', 'yml', 'toml', 'ini', 'cfg', 'conf'], ...CONFIG_FILE_SPEC },
  { exts: ['env'], ...ENV_FILE_SPEC },
  { exts: ['lock', 'lockb'], ...LOCK_FILE_SPEC },
  { exts: ['json', 'jsonc', 'json5', 'jsonl'], key: 'json', color: '#A855F7', Comp: FileGlyphJson },
  { exts: ['md', 'mdx', 'txt', 'rst'], ...DOC_FILE_SPEC },
  { exts: ['css', 'scss', 'sass', 'less', 'html', 'htm', 'xml'], key: 'style', color: '#EC4899', Comp: FileGlyphCode },
  { exts: ['svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'avif', 'bmp'], key: 'image', color: '#10B981', Comp: FileGlyphImage },
  { exts: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'], key: 'video', color: '#F97316', Comp: FileGlyphVideo },
  { exts: ['xlsx', 'xls', 'csv', 'tsv', 'parquet'], key: 'sheet', color: '#22C55E', Comp: FileGlyphSheet },
  { exts: ['pdf'], key: 'pdf', color: '#EF4444', Comp: FileGlyphPdf },
  { exts: ['dockerfile'], ...DOCKER_FILE_SPEC },
]

export const FILE_EXT_LOOKUP = new Map()
for (const spec of FILE_TYPE_SPECS) {
  for (const ext of spec.exts) FILE_EXT_LOOKUP.set(ext, spec)
}

export const FILE_NAME_LOOKUP = new Map([
  ['dockerfile', DOCKER_FILE_SPEC],
  ['containerfile', DOCKER_FILE_SPEC],
  ['makefile', BUILD_FILE_SPEC],
  ['gnumakefile', BUILD_FILE_SPEC],
  ['cmakelists.txt', BUILD_FILE_SPEC],
  ['justfile', BUILD_FILE_SPEC],
  ['rakefile', BUILD_FILE_SPEC],
  ['gemfile', BUILD_FILE_SPEC],
  ['podfile', BUILD_FILE_SPEC],
  ['.gitignore', GIT_FILE_SPEC],
  ['.gitattributes', GIT_FILE_SPEC],
  ['.gitmodules', GIT_FILE_SPEC],
  ['.gitkeep', GIT_FILE_SPEC],
  ['.env', ENV_FILE_SPEC],
  ['.envrc', ENV_FILE_SPEC],
  ['package-lock.json', LOCK_FILE_SPEC],
  ['pnpm-lock.yaml', LOCK_FILE_SPEC],
  ['.dockerignore', DOCKER_FILE_SPEC],
  ['.editorconfig', CONFIG_FILE_SPEC],
  ['.prettierrc', CONFIG_FILE_SPEC],
  ['.eslintrc', CONFIG_FILE_SPEC],
  ['.npmrc', CONFIG_FILE_SPEC],
  ['.nvmrc', CONFIG_FILE_SPEC],
  ['readme', DOC_FILE_SPEC],
  ['license', DOC_FILE_SPEC],
  ['licence', DOC_FILE_SPEC],
  ['changelog', DOC_FILE_SPEC],
])

function cleanBaseName(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') return ''
  let clean = rawPath.trim()
  clean = clean.replace(/^file:\/\//i, '')
  const hashIdx = clean.indexOf('#')
  if (hashIdx !== -1) clean = clean.slice(0, hashIdx)
  const queryIdx = clean.indexOf('?')
  if (queryIdx !== -1) clean = clean.slice(0, queryIdx)
  clean = clean.replace(/:\d+(?::\d+)?$/, '')
  return (clean.split(/[/\\]/).pop() || '').toLowerCase()
}

export function resolveFileTypeSpec(rawPath) {
  const base = cleanBaseName(rawPath)
  if (!base) return { ext: '', spec: OTHER_FILE_SPEC }

  const exactName = FILE_NAME_LOOKUP.get(base)
  if (exactName) {
    const token = base.startsWith('.') ? base.slice(1) : base
    return { ext: token, spec: exactName }
  }

  if (base.startsWith('dockerfile.') || base.startsWith('containerfile.')) {
    return { ext: 'dockerfile', spec: DOCKER_FILE_SPEC }
  }
  if (base.startsWith('.env.')) {
    return { ext: 'env', spec: ENV_FILE_SPEC }
  }

  const dotIdx = base.lastIndexOf('.')
  if (dotIdx > 0 && dotIdx < base.length - 1) {
    const ext = base.slice(dotIdx + 1)
    const matched = FILE_EXT_LOOKUP.get(ext)
    return { ext, spec: matched ?? OTHER_FILE_SPEC }
  }

  return { ext: '', spec: OTHER_FILE_SPEC }
}

/**
 * Extension- and filename-colored file icon aligned with macOS Sequoia jewel palette.
 */
export function FileTypeIcon({ path, size = 14, className = '', style, ...rest }) {
  const { ext, spec } = resolveFileTypeSpec(path)
  const IconComp = spec.Comp
  const cls = ['dsh-fleet-file-icon', `dsh-fleet-file-icon--${spec.key}`, className]
    .filter(Boolean)
    .join(' ')

  return (
    <IconComp
      size={size}
      strokeWidth={1.65}
      aria-hidden="true"
      className={cls}
      data-file-ext={ext || 'other'}
      data-file-type={spec.key}
      style={{
        flexShrink: 0,
        display: 'inline-block',
        verticalAlign: 'middle',
        color: spec.color,
        ...style,
      }}
      {...rest}
    />
  )
}

/* ------------------------------------------------------------------------- V13 Runtime Agent Glyph System V2 (15 Brands) */

let glyphUidSeq = 0

export const AGENT_GLYPH_KINDS = Object.freeze([
  'agy',
  'claude',
  'codex',
  'pi',
  'opencode',
  'bot',
  'gemini',
  'dsh',
  'acp',
  'herdr',
  'shell',
  'cursor',
  'aider',
  'goose',
  'qwen',
  'kimi',
  'copilot',
])

const AGENT_GLYPH_PALETTE = {
  agy: { primary: '#5E5CE6', from: '#6E6CF5', to: '#0A84FF', soft: 'rgba(94, 92, 230, 0.22)' },
  claude: { primary: '#E0704A', from: '#F59367', to: '#D45732', soft: 'rgba(224, 112, 74, 0.22)' },
  codex: { primary: '#10B981', from: '#34D399', to: '#059669', soft: 'rgba(16, 185, 129, 0.18)' },
  pi: { primary: '#06B6D4', from: '#40C8E0', to: '#0284C7', soft: 'rgba(64, 200, 224, 0.20)' },
  opencode: { primary: '#9333EA', from: '#C084FC', to: '#6D28D9', soft: 'rgba(191, 90, 242, 0.20)' },
  bot: { primary: '#2563EB', from: '#38BDF8', to: '#2563EB', soft: 'rgba(37, 99, 235, 0.18)' },
  gemini: { primary: '#3B82F6', from: '#2563EB', to: '#7C3AED', soft: 'rgba(59, 130, 246, 0.20)' },
  dsh: { primary: '#3964FE', from: '#4D7CFE', to: '#0A84FF', soft: 'rgba(57, 100, 254, 0.22)' },
  acp: { primary: '#8B5CF6', from: '#A855F7', to: '#7C3AED', soft: 'rgba(139, 92, 246, 0.22)' },
  herdr: { primary: '#0EA5E9', from: '#38BDF8', to: '#0284C7', soft: 'rgba(14, 165, 233, 0.22)' },
  shell: { primary: '#787880', from: '#98989D', to: '#636366', soft: 'rgba(120, 120, 128, 0.20)' },
  cursor: { primary: '#14B8A6', from: '#2DD4BF', to: '#0D9488', soft: 'rgba(20, 184, 166, 0.20)' },
  aider: { primary: '#22C55E', from: '#4ADE80', to: '#16A34A', soft: 'rgba(34, 197, 94, 0.20)' },
  goose: { primary: '#F59E0B', from: '#FBBF24', to: '#D97706', soft: 'rgba(245, 158, 11, 0.22)' },
  qwen: { primary: '#6366F1', from: '#818CF8', to: '#4F46E5', soft: 'rgba(99, 102, 241, 0.22)' },
  kimi: { primary: '#0EA5E9', from: '#38BDF8', to: '#6366F1', soft: 'rgba(14, 165, 233, 0.20)' },
  copilot: { primary: '#8B5CF6', from: '#A78BFA', to: '#3B82F6', soft: 'rgba(139, 92, 246, 0.20)' },
  default: { primary: '#8E8E93', from: '#AEAEB2', to: '#636366', soft: 'rgba(142, 142, 147, 0.18)' },
}

export function resolveAgentGlyphKind(kind, isBot = false) {
  if (isBot) return 'bot'
  const raw = String(kind || '').trim().toLowerCase()
  if (!raw) return 'default'
  if (raw === 'agy' || raw === 'antigravity' || raw === 'antigravity-cli' || raw.startsWith('antigravity') || raw.startsWith('agy-')) return 'agy'
  if (raw === 'claude' || raw === 'claude-code' || raw === 'anthropic' || raw.startsWith('claude')) return 'claude'
  if (raw === 'codex' || raw === 'openai' || raw === 'chatgpt' || raw.startsWith('codex')) return 'codex'
  if (raw === 'pi' || raw === 'pi-cli' || raw === 'pi-agent' || raw === 'pi-acp' || raw.startsWith('pi-')) return 'pi'
  if (raw === 'opencode' || raw === 'open-code' || raw.startsWith('opencode')) return 'opencode'
  if (raw === 'gemini' || raw === 'gemini-cli' || raw === 'gemini-acp' || raw === 'google-gemini' || raw.startsWith('gemini')) return 'gemini'
  if (raw === 'dsh' || raw === 'deepseek' || raw.startsWith('deepseek') || raw.startsWith('dsh-') || raw.startsWith('dsh:')) return 'dsh'
  if (raw === 'herdr' || raw === 'tmux' || raw === 'mux' || raw.startsWith('herdr')) return 'herdr'
  if (raw === 'cursor' || raw.startsWith('cursor')) return 'cursor'
  if (raw === 'aider' || raw.startsWith('aider')) return 'aider'
  if (raw === 'goose' || raw === 'block-goose' || raw.startsWith('goose')) return 'goose'
  if (raw === 'qwen' || raw === 'tongyi' || raw.startsWith('qwen')) return 'qwen'
  if (raw === 'kimi' || raw === 'moonshot' || raw.startsWith('kimi')) return 'kimi'
  if (raw === 'copilot' || raw === 'github-copilot' || raw.startsWith('copilot')) return 'copilot'
  if (
    raw === 'shell' ||
    raw === 'sh' ||
    raw === 'bash' ||
    raw === 'zsh' ||
    raw === 'fish' ||
    raw === 'terminal' ||
    raw === 'tty' ||
    raw === 'pty' ||
    raw === 'pwsh' ||
    raw === 'nu' ||
    raw === 'nushell' ||
    raw.endsWith('/sh') ||
    raw.endsWith('/bash') ||
    raw.endsWith('/zsh') ||
    raw.endsWith('/fish')
  ) return 'shell'
  if (raw === 'acp' || raw === 'acp-bridge' || raw === 'agent-client-protocol' || raw === 'protocol' || raw.startsWith('acp-') || raw.startsWith('acp:')) return 'acp'
  if (raw === 'bot' || raw === 'webhook' || raw === 'daemon' || raw === 'im' || raw === 'external-bot') return 'bot'
  return 'default'
}

function renderGlyphMark(resolved, gradRef, pal) {
  switch (resolved) {
    case 'agy':
      return (
        <g>
          {/* Indigo-to-sapphire twin-orbit prism star */}
          <ellipse
            cx="8"
            cy="8"
            rx="6.1"
            ry="2.25"
            transform="rotate(-32 8 8)"
            stroke={gradRef}
            strokeWidth="1.15"
            opacity="0.58"
          />
          <ellipse
            cx="8"
            cy="8"
            rx="6.1"
            ry="2.25"
            transform="rotate(32 8 8)"
            stroke={gradRef}
            strokeWidth="1.15"
            opacity="0.46"
          />
          <path
            d="M8 2.2L9.55 6.45L13.8 8L9.55 9.55L8 13.8L6.45 9.55L2.2 8L6.45 6.45Z"
            fill={gradRef}
            stroke="none"
          />
          <path
            d="M8 4.4L8.75 7.25L11.6 8L8.75 8.75L8 11.6L7.25 8.75L4.4 8L7.25 7.25Z"
            fill="#FFFFFF"
            opacity="0.28"
            stroke="none"
          />
        </g>
      )

    case 'claude':
      return (
        <g strokeLinecap="round">
          {/* Warm terracotta 8-ray radiant starburst */}
          <circle cx="8" cy="8" r="4.6" fill={pal.soft} stroke="none" />
          <path d="M8 1.9V5.1M8 10.9V14.1M1.9 8H5.1M10.9 8H14.1" stroke={gradRef} strokeWidth="1.75" />
          <path d="M3.7 3.7L5.95 5.95M10.05 10.05L12.3 12.3M12.3 3.7L10.05 5.95M5.95 10.05L3.7 12.3" stroke={gradRef} strokeWidth="1.45" opacity="0.88" />
          <circle cx="8" cy="8" r="1.65" fill={gradRef} stroke="none" />
        </g>
      )

    case 'codex':
      return (
        <g strokeLinecap="round" strokeLinejoin="round">
          {/* Emerald dual-tone terminal card */}
          <rect x="1.8" y="2.4" width="12.4" height="11.2" rx="2.6" fill={pal.soft} stroke={gradRef} strokeWidth="1.45" />
          <path d="M4.7 6.1L7.35 8L4.7 9.9" stroke={gradRef} strokeWidth="1.65" />
          <path d="M8.7 9.9H11.5" stroke={gradRef} strokeWidth="1.65" />
        </g>
      )

    case 'pi':
      return (
        <g strokeLinecap="round" strokeLinejoin="round">
          {/* Ice-cyan halo + geometric pi */}
          <circle cx="8" cy="8" r="6.1" fill={pal.soft} stroke="none" />
          <path d="M2.9 4.8H13.1" stroke={gradRef} strokeWidth="1.75" />
          <path d="M5.65 4.8V12.4" stroke={gradRef} strokeWidth="1.7" />
          <path d="M10.25 4.8V11.05C10.25 11.95 10.9 12.55 11.9 12.45" stroke={gradRef} strokeWidth="1.7" />
        </g>
      )

    case 'opencode':
      return (
        <g>
          {/* Violet open brackets + luminous center prism */}
          <path
            d="M6.2 3.5L2.1 8L6.2 12.5M9.8 3.5L13.9 8L9.8 12.5"
            stroke={gradRef}
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M8 5.6L10.4 8L8 10.4L5.6 8Z" fill={gradRef} stroke="none" />
          <path d="M8 6.8L9.2 8L8 9.2L6.8 8Z" fill="#FFFFFF" opacity="0.32" stroke="none" />
        </g>
      )

    case 'bot':
      return (
        <g>
          {/* Sapphire dual-tone circuit hex node */}
          <path
            d="M8 1.8L13.2 4.85V11.15L8 14.2L2.8 11.15V4.85Z"
            fill={pal.soft}
            stroke={gradRef}
            strokeWidth="1.45"
            strokeLinejoin="round"
          />
          <path
            d="M8 5.8V3.5M6.2 9.1L4.2 10.2M9.8 9.1L11.8 10.2"
            stroke={gradRef}
            strokeWidth="1.25"
            strokeLinecap="round"
            opacity="0.78"
          />
          <circle cx="8" cy="8" r="2.0" fill={gradRef} stroke="none" />
          <circle cx="8" cy="8" r="0.75" fill="#FFFFFF" opacity="0.55" stroke="none" />
        </g>
      )

    case 'gemini':
      return (
        <g>
          {/* Blue-to-violet 4-point faceted prism star */}
          <circle cx="8" cy="8" r="5.9" fill={pal.soft} stroke="none" />
          <path
            d="M8 1.6C8.6 5.45 10.55 7.4 14.4 8C10.55 8.6 8.6 10.55 8 14.4C7.4 10.55 5.45 8.6 1.6 8C5.45 7.4 7.4 5.45 8 1.6Z"
            fill={gradRef}
            stroke="none"
          />
          <path
            d="M8 4.1C8.35 6.4 9.6 7.65 11.9 8C9.6 8.35 8.35 9.6 8 11.9C7.65 9.6 6.4 8.35 4.1 8C6.4 7.65 7.65 6.4 8 4.1Z"
            fill="#FFFFFF"
            opacity="0.28"
            stroke="none"
          />
          <circle cx="12.75" cy="3.25" r="0.95" fill={gradRef} stroke="none" />
        </g>
      )

    case 'dsh':
      return (
        <g>
          {/* DeepSeek royal-blue geometric whale/prism mark */}
          <circle cx="8" cy="8" r="6.1" fill={pal.soft} stroke="none" />
          <path
            d="M2.2 9.4C2.2 6.1 4.8 4.0 8.0 4.2C10.0 4.35 11.2 5.75 11.55 7.4L13.85 5.75C14.1 7.45 13.4 9.0 12.1 9.75C13.05 10.3 13.65 11.1 13.75 12.1L11.0 11.15C10.0 12.15 8.5 12.65 6.75 12.65C4.05 12.65 2.2 11.4 2.2 9.4Z"
            fill={gradRef}
            stroke="none"
          />
          <path
            d="M4.2 9.6C5.6 10.8 8.3 10.95 10.1 9.55"
            stroke="#FFFFFF"
            strokeWidth="1.05"
            strokeLinecap="round"
            opacity="0.45"
          />
          <circle cx="5.25" cy="7.45" r="0.85" fill="#FFFFFF" opacity="0.92" stroke="none" />
        </g>
      )

    case 'acp':
      return (
        <g strokeLinecap="round" strokeLinejoin="round">
          {/* Purple bidirectional protocol bridge link nodes */}
          <rect x="2.1" y="4.3" width="11.8" height="7.4" rx="3.7" fill={pal.soft} stroke="none" />
          <path d="M5.45 5.75C6.8 4.1 9.2 4.1 10.55 5.75" stroke={gradRef} strokeWidth="1.55" />
          <path d="M9.4 4.45L10.85 5.85L9.05 6.45" stroke={gradRef} strokeWidth="1.35" />
          <path d="M10.55 10.25C9.2 11.9 6.8 11.9 5.45 10.25" stroke={gradRef} strokeWidth="1.55" />
          <path d="M6.6 11.55L5.15 10.15L6.95 9.55" stroke={gradRef} strokeWidth="1.35" />
          <circle cx="3.6" cy="8" r="1.9" fill={gradRef} stroke="none" />
          <circle cx="12.4" cy="8" r="1.9" fill={gradRef} stroke="none" />
          <circle cx="3.6" cy="8" r="0.65" fill="#FFFFFF" opacity="0.6" stroke="none" />
          <circle cx="12.4" cy="8" r="0.65" fill="#FFFFFF" opacity="0.6" stroke="none" />
        </g>
      )

    case 'herdr':
      return (
        <g strokeLinecap="round" strokeLinejoin="round">
          {/* Sky-blue 2x2 split-pane terminal matrix glyph */}
          <rect x="1.8" y="2.1" width="12.4" height="11.8" rx="2.4" fill={pal.soft} stroke={gradRef} strokeWidth="1.45" />
          <rect x="3.5" y="3.8" width="3.2" height="2.9" rx="0.7" fill={gradRef} stroke="none" />
          <path d="M8 2.4V13.6" stroke={gradRef} strokeWidth="1.35" />
          <path d="M2.1 8H13.9" stroke={gradRef} strokeWidth="1.35" />
          <path d="M9.6 10.9H12.1" stroke={gradRef} strokeWidth="1.55" />
        </g>
      )

    case 'shell':
      return (
        <g strokeLinecap="round" strokeLinejoin="round">
          {/* Crisp slate rounded terminal shell prompt */}
          <rect x="1.8" y="2.4" width="12.4" height="11.2" rx="2.8" fill={pal.soft} stroke={gradRef} strokeWidth="1.5" />
          <path d="M4.45 5.9L7.25 8L4.45 10.1" stroke={gradRef} strokeWidth="1.7" />
          <path d="M8.55 10.35H11.8" stroke={gradRef} strokeWidth="1.7" />
        </g>
      )

    case 'cursor':
      return (
        <g strokeLinejoin="round">
          {/* Teal faceted isometric prism cube */}
          <path d="M8 1.8L13.3 4.85V11.15L8 14.2L2.7 11.15V4.85Z" fill={pal.soft} stroke={gradRef} strokeWidth="1.45" />
          <path d="M8 1.8L13.3 4.85L8 7.95L2.7 4.85Z" fill={gradRef} opacity="0.32" stroke="none" />
          <path d="M8 7.95L13.3 4.85V11.15L8 14.2Z" fill={gradRef} opacity="0.88" stroke="none" />
          <path d="M8 7.95V14.2M8 7.95L13.3 4.85M8 7.95L2.7 4.85" stroke="#FFFFFF" strokeWidth="0.95" opacity="0.55" />
        </g>
      )

    case 'aider':
      return (
        <g strokeLinecap="round" strokeLinejoin="round">
          {/* Emerald geometric pair-coding A-apex mark */}
          <path d="M8 2.1L13.4 13.1H2.6Z" fill={pal.soft} stroke="none" />
          <path d="M3.1 12.9L8 2.75L12.9 12.9" stroke={gradRef} strokeWidth="1.75" />
          <path d="M5.45 9.6H10.55" stroke={gradRef} strokeWidth="1.65" />
          <circle cx="8" cy="6.15" r="0.95" fill={gradRef} stroke="none" />
        </g>
      )

    case 'goose':
      return (
        <g strokeLinecap="round" strokeLinejoin="round">
          {/* Amber-gold geometric origami wing mark */}
          <circle cx="8" cy="8" r="5.9" fill={pal.soft} stroke="none" />
          <path
            d="M2.4 10.6L6.9 6.6L8.7 3.1L13.2 4.35L10.75 7.05L13.5 10.05L8.35 10.25L5.55 12.9Z"
            fill={gradRef}
            stroke="none"
          />
          <path d="M6.9 6.6L10.75 7.05L8.35 10.25" stroke="#FFFFFF" strokeWidth="1.0" opacity="0.45" />
          <circle cx="10.4" cy="4.7" r="0.65" fill="#FFFFFF" opacity="0.9" stroke="none" />
        </g>
      )

    case 'qwen':
      return (
        <g strokeLinecap="round" strokeLinejoin="round">
          {/* Indigo-violet faceted hexagonal crystal Q */}
          <path d="M8 2.05L12.75 4.8V10.3L8 13.05L3.25 10.3V4.8Z" fill={pal.soft} stroke={gradRef} strokeWidth="1.55" />
          <path d="M8 5.15L10.3 7.55L8 9.95L5.7 7.55Z" fill={gradRef} stroke="none" />
          <path d="M9.6 9.55L13.5 13.45" stroke={gradRef} strokeWidth="1.75" />
        </g>
      )

    case 'kimi':
      return (
        <g strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="8" r="5.5" fill={pal.soft} stroke={gradRef} strokeWidth="1.45" />
          <path d="M5.8 5.2v5.6M5.8 8l4.4-2.8M7.5 7.1l2.9 3.7" stroke={gradRef} strokeWidth="1.55" fill="none" />
        </g>
      )

    case 'copilot':
      return (
        <g strokeLinecap="round" strokeLinejoin="round">
          <rect x="2.5" y="4.5" width="11" height="7" rx="3.2" fill={pal.soft} stroke={gradRef} strokeWidth="1.45" />
          <circle cx="6.2" cy="8" r="1.15" fill={gradRef} stroke="none" />
          <circle cx="9.8" cy="8" r="1.15" fill={gradRef} stroke="none" />
        </g>
      )

    default:
      return (
        <g>
          <circle cx="8" cy="8" r="5.6" fill={pal.soft} stroke={gradRef} strokeWidth="1.45" />
          <path d="M8 5.1L10.9 8L8 10.9L5.1 8Z" fill={gradRef} stroke="none" />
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
  const gradIdRef = useRef(null)
  if (gradIdRef.current === null) {
    glyphUidSeq += 1
    gradIdRef.current = `dsh-ag-${glyphUidSeq}`
  }
  const gradId = gradIdRef.current

  const resolved = resolveAgentGlyphKind(kind, isBot)
  const pal = AGENT_GLYPH_PALETTE[resolved] || AGENT_GLYPH_PALETTE.default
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
        color: pal.primary,
        ...style,
      }}
      {...rest}
    >
      <defs>
        <linearGradient id={gradId} x1="2" y1="2" x2="14" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={pal.from} />
          <stop offset="100%" stopColor={pal.to} />
        </linearGradient>
      </defs>
      {renderGlyphMark(resolved, `url(#${gradId})`, pal)}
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
            fill="var(--dsw-alias-state-business-primary, var(--fleet-accent, #0A84FF))"
            stroke="none"
          />
        </g>
      )}
    </svg>
  )
}
