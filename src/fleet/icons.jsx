/**
 * Uniform 14px / 1.5px-stroke monochrome SVG icon primitives aligned with DSH UI.
 * Zero external icon dependencies; replaces all ad-hoc emojis and unicode glyphs.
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
