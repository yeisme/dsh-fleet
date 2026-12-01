import React, { useEffect, useState } from 'react'
import { AgentGlyph, IconCheck, IconRefresh, IconTerminal } from '../fleet/icons.jsx'
import { ensureFleetStyles } from '../ui/styles/index.js'
import { getRawBindingForSession, hideBridgedSession, refreshBridgeBindings, setBridgeFilterState, useFleetBinding, useBridgeFilterState } from './fleet-bridge-store.js'

const SOLID_POPOVER = 'var(--fleet-menu-bg)'
const SOLID_SURFACE = 'var(--fleet-card)'
const BORDER_SUBTLE = 'var(--fleet-border)'
const TEXT_PRIMARY = 'var(--fleet-text)'
const TEXT_SECONDARY = 'var(--fleet-text-2)'
const ACCENT = 'var(--fleet-accent)'
const STATUS_COLORS = { working: '#0A84FF', blocked: '#FF9F0A', done: '#30D158', idle: '#8E8E93' }

function statusValue(status) {
  const value = String(status ?? 'idle').toLowerCase()
  if (value === 'running') return 'working'
  if (value === 'complete' || value === 'completed' || value === 'success') return 'done'
  return STATUS_COLORS[value] ? value : 'idle'
}

function StatusDot({ status }) {
  const normalized = statusValue(status)
  return <span aria-label={normalized} title={normalized} style={{ width: 6, height: 6, borderRadius: '50%', background: STATUS_COLORS[normalized], display: 'inline-block', flexShrink: 0 }} />
}

function solidButtonStyle(primary = false) {
  return { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4, border: '1px solid ' + (primary ? ACCENT : BORDER_SUBTLE), background: primary ? ACCENT : SOLID_SURFACE, color: primary ? '#fff' : TEXT_PRIMARY, borderRadius: 7, padding: '4px 8px', fontSize: 11, fontWeight: 500, cursor: 'pointer', lineHeight: 1.3 }
}

export function FleetSidebarSessionLeading({ sessionId }) {
  const binding = useFleetBinding(sessionId)
  if (!binding) return null
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} data-fleet-session={binding.sessionId}><AgentGlyph kind={binding.agentKind} size={13} /><StatusDot status={binding.status} /></span>
}

export function FleetSidebarSessionTrailing({ sessionId }) {
  const binding = useFleetBinding(sessionId)
  if (!binding) return null
  const label = binding.engine === 'acp' ? 'ACP' : 'Herdr · ' + (binding.tabLabel || binding.agentKind || 'T1')
  return <span className="dsh-fleet-root" style={{ display: 'inline-flex', alignItems: 'center', height: 'auto', width: 'auto', borderRadius: 5, padding: '1px 5px', background: 'var(--fleet-bg-subtle)', color: TEXT_SECONDARY, fontSize: 10, lineHeight: 1.3, whiteSpace: 'nowrap', maxWidth: 92, overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
}

export function FleetSidebarSessionHover({ sessionId }) {
  const binding = useFleetBinding(sessionId)
  if (!binding) return null
  return (
    <div
      data-fleet-sidebar-hover={binding.sessionId}
      style={{
        background: 'transparent',
        border: 'none',
        boxShadow: 'none',
        padding: '2px 0',
        minWidth: 200,
        color: 'inherit',
        fontSize: 12,
        lineHeight: 1.45,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
        <AgentGlyph kind={binding.agentKind} size={14} />
        <span>{binding.engine === 'acp' ? 'ACP' : 'Herdr'}</span>
        <StatusDot status={binding.status} />
      </div>
      {binding.branch && <div style={{ marginTop: 5, fontSize: 11, opacity: 0.72 }}>分支 {binding.branch}</div>}
      {binding.worktree && <div style={{ marginTop: 2, fontSize: 11, opacity: 0.72, overflowWrap: 'anywhere' }}>Worktree {binding.worktree}</div>}
      {binding.summary && <div style={{ marginTop: 6, fontSize: 12, lineHeight: 1.4 }}>{binding.summary}</div>}
    </div>
  )
}

export function FleetSidebarSessionMenuItem({ sessionId, onOpenInFleet, onOpenTerminal }) {
  const binding = useFleetBinding(sessionId)
  if (!binding) return null
  const invoke = (action) => (event) => { event?.stopPropagation?.(); action?.(binding) }
  return <div className="dsh-fleet-root" role="group" aria-label="舰队会话操作" style={{ display: 'grid', gap: 2, height: 'auto', width: 'auto', background: 'transparent' }}><button type="button" role="menuitem" onClick={invoke(onOpenTerminal)} style={{ ...solidButtonStyle(), justifyContent: 'flex-start', border: 0, textAlign: 'left' }}><IconTerminal size={13} /> 打开真终端</button><button type="button" role="menuitem" onClick={invoke(() => hideBridgedSession(sessionId))} style={{ ...solidButtonStyle(), justifyContent: 'flex-start', border: 0, textAlign: 'left' }}>在工作区中隐藏（不杀进程）</button><button type="button" role="menuitem" onClick={invoke(onOpenInFleet)} style={{ ...solidButtonStyle(), justifyContent: 'flex-start', border: 0, textAlign: 'left' }}>在 Agent 舰队中定位</button></div>
}

function FilterChoice({ value, label, selected, onSelect }) {
  return <button type="button" aria-pressed={selected} onClick={() => onSelect(value)} style={{ ...solidButtonStyle(selected), padding: '4px 8px', fontSize: 11 }}>{label}</button>
}

export function FleetWorkspaceFilterAction({ onOpenSyncHub, placement = 'down' }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const filters = useBridgeFilterState()
  const [open, setOpen] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const sync = async () => { setSyncing(true); try { await refreshBridgeBindings({ reconcile: true }) } finally { setSyncing(false) } }
  const popoverPos = placement === 'up'
    ? { bottom: 'calc(100% + 6px)', left: 0 }
    : { top: 'calc(100% + 6px)', right: 0 }
  return <div className="dsh-fleet-root" style={{ position: 'relative', display: 'inline-flex', height: 'auto', width: 'auto', overflow: 'visible', background: 'transparent' }}><button type="button" aria-expanded={open} aria-label="工作区筛选" title="引擎筛选与工作区同步" onClick={() => setOpen((value) => !value)} style={{ ...solidButtonStyle(filters.engineFilter !== 'all' || filters.activeOnly), padding: '3px 8px' }}><IconCheck size={12} /> 筛选</button>{open && <div role="dialog" aria-label="工作区筛选与同步" style={{ position: 'absolute', zIndex: 50, ...popoverPos, width: 242, padding: 12, background: SOLID_POPOVER, border: '1px solid ' + BORDER_SUBTLE, borderRadius: 11, color: TEXT_PRIMARY, boxShadow: '0 12px 32px rgba(0,0,0,.22)' }}><div style={{ fontSize: 12, fontWeight: 600, marginBottom: 7 }}>引擎筛选</div><div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}><FilterChoice value="all" label="全部" selected={filters.engineFilter === 'all'} onSelect={(value) => setBridgeFilterState({ engineFilter: value }, { persist: true })} /><FilterChoice value="dsh" label="DSH" selected={filters.engineFilter === 'dsh'} onSelect={(value) => setBridgeFilterState({ engineFilter: value }, { persist: true })} /><FilterChoice value="herdr" label="Herdr" selected={filters.engineFilter === 'herdr'} onSelect={(value) => setBridgeFilterState({ engineFilter: value }, { persist: true })} /><FilterChoice value="acp" label="ACP" selected={filters.engineFilter === 'acp'} onSelect={(value) => setBridgeFilterState({ engineFilter: value }, { persist: true })} /></div><label style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 11, fontSize: 12, cursor: 'pointer' }}><input type="checkbox" checked={filters.activeOnly} onChange={(event) => setBridgeFilterState({ activeOnly: event.target.checked }, { persist: true })} />仅看活跃</label><label style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 8, fontSize: 12, cursor: 'pointer' }}><input type="checkbox" checked={filters.hideShells} onChange={(event) => setBridgeFilterState({ hideShells: event.target.checked }, { persist: true })} />隐藏纯 Shell</label><div style={{ display: 'flex', gap: 6, marginTop: 12 }}><button type="button" onClick={sync} disabled={syncing} style={{ ...solidButtonStyle(true), flex: 1 }}>{syncing ? '同步中…' : '立即同步'}</button><button type="button" onClick={() => { setOpen(false); onOpenSyncHub?.() }} style={{ ...solidButtonStyle(), flex: 1 }}><IconRefresh size={12} /> 同步中心</button></div></div>}</div>
}

export function isBridgeSession(sessionId) { return Boolean(getRawBindingForSession(sessionId)) }
