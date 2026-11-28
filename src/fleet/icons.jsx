/**
 * V8 macOS Sequoia Iconography System:
 *  - Preserves 100% of all V1-V7 icon exports & signatures.
 *  - Tree-shaken `lucide-react` icons wrapped with consistent SF-Symbols-grade 1.65px strokes.
 *  - `IconTile` macOS Sequoia tinted squircle icon badges (8 jewel tones).
 *  - `FileTypeIcon` extension-colored code/config/doc/shell icons.
 *  - Upgraded dual-tone / subtle-gradient `AgentGlyph` vectors.
 *  - Zero UI emojis; bundled statically by `Bun.build` (zero non-seed runtime requires).
 */
import { useRef } from 'react'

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

/**
 * Lazy-load a tree-shaken `lucide-react` icon module on first render so module evaluation
 * inside Node / non-DOM bundle loaders never invokes `React.forwardRef` at load time, while
 * `Bun.build` statically bundles ONLY the referenced subpath files with zero external requires.
 */
function lazyLucide(loader, defaultSize = 14, defaultStroke = 1.65) {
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
export const IconFlame = lazyLucide(() => require('lucide-react/dist/esm/icons/flame.js'), 14, 1.65)
export const IconZap = lazyLucide(() => require('lucide-react/dist/esm/icons/zap.js'), 14, 1.65)
export const IconCpu = lazyLucide(() => require('lucide-react/dist/esm/icons/cpu.js'), 14, 1.65)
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
export const IconGitPullRequest = lazyLucide(() => require('lucide-react/dist/esm/icons/git-pull-request.js'), 14, 1.65)
export const IconGitMerge = lazyLucide(() => require('lucide-react/dist/esm/icons/git-merge.js'), 14, 1.65)
export const IconFolderOpen = lazyLucide(() => require('lucide-react/dist/esm/icons/folder-open.js'), 14, 1.65)
export const IconCodeFile = lazyLucide(() => require('lucide-react/dist/esm/icons/file-code-2.js'), 14, 1.65)
export const IconBookmark = lazyLucide(() => require('lucide-react/dist/esm/icons/bookmark.js'), 14, 1.65)
export const IconClock = lazyLucide(() => require('lucide-react/dist/esm/icons/clock.js'), 14, 1.65)
export const IconFilter = lazyLucide(() => require('lucide-react/dist/esm/icons/funnel.js'), 14, 1.65)
export const IconPanelRight = lazyLucide(() => require('lucide-react/dist/esm/icons/panel-right.js'), 14, 1.65)
export const IconColumns = lazyLucide(() => require('lucide-react/dist/esm/icons/columns-2.js'), 14, 1.65)
export const IconRadio = lazyLucide(() => require('lucide-react/dist/esm/icons/radio.js'), 14, 1.65)
export const IconWorkflow = lazyLucide(() => require('lucide-react/dist/esm/icons/workflow.js'), 14, 1.65)
export const IconListTree = lazyLucide(() => require('lucide-react/dist/esm/icons/list-tree.js'), 14, 1.65)
export const IconBot = lazyLucide(() => require('lucide-react/dist/esm/icons/bot.js'), 14, 1.65)
export const IconEdit = lazyLucide(() => require('lucide-react/dist/esm/icons/pencil.js'), 14, 1.65)
export const IconPlus = lazyLucide(() => require('lucide-react/dist/esm/icons/plus.js'), 14, 1.8)
export const IconSearch = lazyLucide(() => require('lucide-react/dist/esm/icons/search.js'), 14, 1.7)
export const IconSparkleChart = lazyLucide(() => require('lucide-react/dist/esm/icons/sparkles.js'), 14, 1.65)
export const IconSlidersHorizontal = lazyLucide(() => require('lucide-react/dist/esm/icons/sliders-horizontal.js'), 14, 1.65)
export const IconTerminalSquare = lazyLucide(() => require('lucide-react/dist/esm/icons/square-terminal.js'), 14, 1.65)

const LazyStarBase = lazyLucide(() => require('lucide-react/dist/esm/icons/star.js'), 14, 1.65)
const LazyPinBase = lazyLucide(() => require('lucide-react/dist/esm/icons/pin.js'), 14, 1.65)
const LazyFileCode2Base = lazyLucide(() => require('lucide-react/dist/esm/icons/file-code-2.js'), 14, 1.7)
const LazyFileJson2Base = lazyLucide(() => require('lucide-react/dist/esm/icons/file-json-2.js'), 14, 1.7)
const LazyFileTextBase = lazyLucide(() => require('lucide-react/dist/esm/icons/file-text.js'), 14, 1.7)
const LazyFileTerminalBase = lazyLucide(() => require('lucide-react/dist/esm/icons/file-terminal.js'), 14, 1.7)
const LazyFileBase = lazyLucide(() => require('lucide-react/dist/esm/icons/file.js'), 14, 1.7)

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

/* ------------------------------------------------------------------------- V8 macOS Sequoia IconTile */

const ICON_TILE_TONES = {
  blue: {
    color: 'var(--fleet-tile-blue-fg, #0A84FF)',
    bg: 'var(--fleet-tile-blue-bg, linear-gradient(180deg, rgba(10, 132, 255, 0.18), rgba(10, 132, 255, 0.08)))',
    border: 'var(--fleet-tile-blue-bd, rgba(10, 132, 255, 0.28))',
  },
  indigo: {
    color: 'var(--fleet-tile-indigo-fg, #5E5CE6)',
    bg: 'var(--fleet-tile-indigo-bg, linear-gradient(180deg, rgba(94, 92, 230, 0.20), rgba(94, 92, 230, 0.09)))',
    border: 'var(--fleet-tile-indigo-bd, rgba(94, 92, 230, 0.30))',
  },
  teal: {
    color: 'var(--fleet-tile-teal-fg, #2BBAC5)',
    bg: 'var(--fleet-tile-teal-bg, linear-gradient(180deg, rgba(64, 200, 224, 0.20), rgba(64, 200, 224, 0.08)))',
    border: 'var(--fleet-tile-teal-bd, rgba(64, 200, 224, 0.30))',
  },
  emerald: {
    color: 'var(--fleet-tile-emerald-fg, #30D158)',
    bg: 'var(--fleet-tile-emerald-bg, linear-gradient(180deg, rgba(48, 209, 88, 0.19), rgba(48, 209, 88, 0.08)))',
    border: 'var(--fleet-tile-emerald-bd, rgba(48, 209, 88, 0.28))',
  },
  amber: {
    color: 'var(--fleet-tile-amber-fg, #FF9F0A)',
    bg: 'var(--fleet-tile-amber-bg, linear-gradient(180deg, rgba(255, 159, 10, 0.20), rgba(255, 159, 10, 0.09)))',
    border: 'var(--fleet-tile-amber-bd, rgba(255, 159, 10, 0.30))',
  },
  coral: {
    color: 'var(--fleet-tile-coral-fg, #FF453A)',
    bg: 'var(--fleet-tile-coral-bg, linear-gradient(180deg, rgba(255, 69, 58, 0.19), rgba(255, 69, 58, 0.08)))',
    border: 'var(--fleet-tile-coral-bd, rgba(255, 69, 58, 0.28))',
  },
  violet: {
    color: 'var(--fleet-tile-violet-fg, #BF5AF2)',
    bg: 'var(--fleet-tile-violet-bg, linear-gradient(180deg, rgba(191, 90, 242, 0.20), rgba(191, 90, 242, 0.09)))',
    border: 'var(--fleet-tile-violet-bd, rgba(191, 90, 242, 0.30))',
  },
  slate: {
    color: 'var(--fleet-tile-slate-fg, #8E8E93)',
    bg: 'var(--fleet-tile-slate-bg, linear-gradient(180deg, rgba(142, 142, 147, 0.18), rgba(142, 142, 147, 0.08)))',
    border: 'var(--fleet-tile-slate-bd, rgba(142, 142, 147, 0.26))',
  },
}

/**
 * macOS Sequoia tinted squircle icon badge (`tone`: blue | indigo | teal | emerald | amber | coral | violet | slate).
 */
export function IconTile({
  children,
  icon: IconComp,
  tone = 'blue',
  size = 22,
  className = '',
  style,
  ...rest
}) {
  const safeTone = Object.hasOwn(ICON_TILE_TONES, tone) ? tone : 'blue'
  const palette = ICON_TILE_TONES[safeTone]
  const radius = Math.max(5, Math.round(size * 0.28))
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
        border: `0.5px solid ${palette.border}`,
        boxShadow: 'inset 0 0.5px 0 rgba(255, 255, 255, 0.26)',
        ...style,
      }}
      {...rest}
    >
      {IconComp ? <IconComp size={iconSize} /> : children}
    </span>
  )
}

/* ------------------------------------------------------------------------- V8 FileTypeIcon */

const FILE_TYPE_SPECS = [
  { exts: ['ts', 'tsx', 'mts', 'cts'], key: 'ts', color: '#3178C6', Comp: LazyFileCode2Base },
  { exts: ['js', 'jsx', 'mjs', 'cjs'], key: 'js', color: '#E5A00D', Comp: LazyFileCode2Base },
  { exts: ['py', 'pyi'], key: 'py', color: '#2BBAC5', Comp: LazyFileCode2Base },
  { exts: ['go'], key: 'go', color: '#00ADD8', Comp: LazyFileCode2Base },
  { exts: ['rs'], key: 'rs', color: '#E85D4A', Comp: LazyFileCode2Base },
  { exts: ['json', 'jsonc', 'yml', 'yaml', 'toml'], key: 'config', color: '#AF52DE', Comp: LazyFileJson2Base },
  { exts: ['md', 'mdx', 'txt'], key: 'doc', color: '#5E5CE6', Comp: LazyFileTextBase },
  { exts: ['css', 'scss', 'sass', 'less'], key: 'style', color: '#EC4899', Comp: LazyFileCode2Base },
  { exts: ['sh', 'zsh', 'bash', 'fish'], key: 'shell', color: '#30D158', Comp: LazyFileTerminalBase },
]

const FILE_EXT_LOOKUP = new Map()
for (const spec of FILE_TYPE_SPECS) {
  for (const ext of spec.exts) FILE_EXT_LOOKUP.set(ext, spec)
}

function extractFileExt(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') return ''
  let clean = rawPath.trim()
  clean = clean.replace(/^file:\/\//i, '')
  const hashIdx = clean.indexOf('#')
  if (hashIdx !== -1) clean = clean.slice(0, hashIdx)
  const queryIdx = clean.indexOf('?')
  if (queryIdx !== -1) clean = clean.slice(0, queryIdx)
  clean = clean.replace(/:\d+(?::\d+)?$/, '')
  const base = clean.split(/[/\\]/).pop() || ''
  const dotIdx = base.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === base.length - 1) return ''
  return base.slice(dotIdx + 1).toLowerCase()
}

/**
 * Extension-colored file icon aligned with macOS Sequoia jewel palette.
 */
export function FileTypeIcon({ path, size = 14, className = '', style, ...rest }) {
  const ext = extractFileExt(path)
  const spec = FILE_EXT_LOOKUP.get(ext) ?? { key: 'other', color: '#8E8E93', Comp: LazyFileBase }
  const IconComp = spec.Comp
  const cls = ['dsh-fleet-file-icon', `dsh-fleet-file-icon--${spec.key}`, className]
    .filter(Boolean)
    .join(' ')

  return (
    <IconComp
      size={size}
      strokeWidth={1.7}
      aria-hidden="true"
      className={cls}
      data-file-ext={ext || 'other'}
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

/* ------------------------------------------------------------------------- Runtime Agent Glyph System (Apple Dual-Tone / Gradient) */

let glyphUidSeq = 0

const AGENT_GLYPH_PALETTE = {
  agy: { primary: '#5E5CE6', from: '#6E6CF5', to: '#0A84FF', soft: 'rgba(94, 92, 230, 0.22)' },
  claude: { primary: '#E0704A', from: '#F59367', to: '#D45732', soft: 'rgba(224, 112, 74, 0.22)' },
  codex: { primary: '#10B981', from: '#34D399', to: '#059669', soft: 'rgba(16, 185, 129, 0.18)' },
  pi: { primary: '#06B6D4', from: '#40C8E0', to: '#0284C7', soft: 'rgba(64, 200, 224, 0.20)' },
  opencode: { primary: '#9333EA', from: '#C084FC', to: '#6D28D9', soft: 'rgba(191, 90, 242, 0.20)' },
  bot: { primary: '#2563EB', from: '#38BDF8', to: '#2563EB', soft: 'rgba(37, 99, 235, 0.18)' },
  default: { primary: '#8E8E93', from: '#AEAEB2', to: '#636366', soft: 'rgba(142, 142, 147, 0.18)' },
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
