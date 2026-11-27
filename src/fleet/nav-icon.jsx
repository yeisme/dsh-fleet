/**
 * Left Navigation Panel Icon (`sidebar.panellist` id='fleet', label='Agent 舰队').
 * Subscribes to the shared Fleet SSE store to show live attention badges:
 *  - Amber count pill when any agent is `blocked` (waiting for approval)
 *  - Green dot (`--dsw-alias-state-success-primary`) when unread `done` agents exist
 *  - Blue dot when agents are actively `working`
 */
import { useEffect } from 'react'
import { useFleetStore } from './store-client.js'
import { ensureFleetStyles } from './styles.js'

export function FleetNavIcon({ size = 16, active = false }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const { summary } = useFleetStore()
  const { blocked, unread, working } = summary

  let badge = null
  if (blocked > 0) {
    badge = (
      <span
        className="dsh-fleet-nav-badge dsh-fleet-nav-badge--blocked dsh-fleet-num"
        aria-label={`${blocked} 个等待审批`}
      >
        {blocked > 9 ? '9+' : blocked}
      </span>
    )
  } else if (unread > 0) {
    badge = (
      <span
        className="dsh-fleet-nav-dot dsh-fleet-nav-dot--success"
        aria-label={`${unread} 个已完成未读`}
      />
    )
  } else if (working > 0) {
    badge = (
      <span
        className="dsh-fleet-nav-dot dsh-fleet-nav-dot--working"
        aria-label={`${working} 个运行中`}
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
        aria-hidden="true"
      >
        <rect
          x="1.75"
          y="2.25"
          width="12.5"
          height="11.5"
          rx="2.25"
          stroke="currentColor"
          strokeWidth="1.35"
        />
        <path d="M6.25 2.5v11" stroke="currentColor" strokeWidth="1.25" />
        <path d="M6.25 8h7.75" stroke="currentColor" strokeWidth="1.25" />
        <circle cx="4" cy="5.5" r="0.9" fill="currentColor" />
        <circle cx="4" cy="8.5" r="0.9" fill="currentColor" opacity="0.6" />
        <circle cx="4" cy="11.2" r="0.9" fill="currentColor" opacity="0.35" />
      </svg>
      {badge}
    </span>
  )
}
