/**
 * Left Navigation Panel Icon (`sidebar.panellist` id='fleet', label='Agent 舰队').
 * Derived directly from the geometric constellation emblem in `icon.svg`.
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
  const { state, summary } = useFleetStore()
  const { blocked, unread, working } = summary
  const panes = Array.isArray(state?.panes) ? state.panes : []
  const attentionPanes = panes.filter((p) => (
    p && p.agent !== null && (
      p.status === 'blocked'
      || Boolean(p.pendingElicitation || p.runtime?.pendingElicitation)
    )
  )).length
  const pendingAlerts = Math.max(blocked || 0, attentionPanes)

  let badge = null
  if (pendingAlerts > 0) {
    badge = (
      <span
        className="dsh-fleet-nav-badge dsh-fleet-nav-badge--blocked dsh-fleet-num"
        data-fleet-nav-alert-count={pendingAlerts}
        aria-label={blocked > 0 && pendingAlerts === blocked ? `${blocked} 个等待审批` : `${pendingAlerts} 个待处理`}
      >
        {pendingAlerts > 9 ? '9+' : pendingAlerts}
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
