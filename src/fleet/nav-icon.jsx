/**
 * Left Navigation Panel Icon (`sidebar.panellist` id='fleet', label='Agent 舰队').
 * Derived directly from the geometric constellation emblem in `icon.svg`.
 * Subscribes to the shared Fleet SSE store and shows its attention summary (shared/fleet/attention.js summarizeAttention,
 * the same numbers as every other badge), never a count of its own:
 *  - Amber count pill when someone needs you: `summary.needsYou` (blocked agents, or an agent carrying a pending approval)
 *  - Green dot (`--dsw-alias-state-success-primary`) when unread `done` agents exist
 *  - Blue dot when agents are still running (working, stalled ones included)
 */
import { useEffect } from 'react'
import { useFleetStore } from './store-client.js'
import { selectNavBadge } from '../state/selectors.js'
import { ensureFleetStyles } from './styles.js'

export function FleetNavIcon({ size = 16, active = false }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const { summary } = useFleetStore()
  const { kind, count, allBlocked } = selectNavBadge(summary)

  let badge = null
  if (kind === 'alert') {
    badge = (
      <span
        className="dsh-fleet-nav-badge dsh-fleet-nav-badge--blocked dsh-fleet-num"
        data-fleet-nav-alert-count={count}
        aria-label={allBlocked ? `${count} 个等待审批` : `${count} 个待处理`}
      >
        {count > 9 ? '9+' : count}
      </span>
    )
  } else if (kind === 'unread') {
    badge = (
      <span
        className="dsh-fleet-nav-dot dsh-fleet-nav-dot--success"
        aria-label={`${count} 个已完成未读`}
      />
    )
  } else if (kind === 'working') {
    badge = (
      <span
        className="dsh-fleet-nav-dot dsh-fleet-nav-dot--working"
        aria-label={`${count} 个运行中`}
      />
    )
  }

  return (
    <span className="dsh-fleet-nav-icon" data-active={active ? 'true' : 'false'}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {/* Formation tracks linking flagship to 3 wingmen */}
        <path d="M6.2 7.2L4.2 10.1" strokeWidth="1.2" opacity="0.58" />
        <path d="M9.8 7.2L11.8 10.1" strokeWidth="1.2" opacity="0.58" />
        <path d="M8 8.1V11.3" strokeWidth="1.2" opacity="0.58" />
        {/* Flagship diamond/chevron */}
        <path
          d="M8 2.1L11.1 5.6L8 7.8L4.9 5.6Z"
          fill={active ? 'currentColor' : 'none'}
          fillOpacity={active ? 0.18 : 0}
        />
        {/* 3 balanced constellation wingman nodes */}
        <circle cx="3.4" cy="11.1" r="1.3" />
        <circle cx="12.6" cy="11.1" r="1.3" />
        <circle cx="8" cy="12.85" r="1.3" />
      </svg>
      {badge}
    </span>
  )
}
