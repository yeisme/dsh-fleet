/**
 * Minimal sidebar row decorations for `fleet-acp-*` native sessions ONLY.
 * Non-ACP sessions return strictly `null` (0 DOM).
 */
import React, { useEffect } from 'react'
import { ensureStyles, IconEngine } from '../ui/primitives.jsx'
import { useAcpState } from './store.js'

export function createSidebarLeadingComponent({ acpStore }) {
  return function AcpSessionLeading({ sessionId }) {
    const snap = useAcpState(acpStore)
    useEffect(() => { ensureStyles() }, [])
    if (!sessionId || !sessionId.startsWith('fleet-acp-')) return null
    const binding = snap.bindings.get(sessionId)
    if (!binding) return null
    return (
      <span className="df-row-icon" title={binding.engineLabel}>
        <IconEngine family={binding.family} size={13} />
      </span>
    )
  }
}

export function createSidebarTrailingComponent({ acpStore }) {
  return function AcpSessionTrailing({ sessionId }) {
    const snap = useAcpState(acpStore)
    if (!sessionId || !sessionId.startsWith('fleet-acp-')) return null
    const binding = snap.bindings.get(sessionId)
    if (!binding?.readonly) return null
    return <span className="df-row-tag">只读</span>
  }
}
