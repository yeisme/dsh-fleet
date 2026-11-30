import React, { useState } from 'react'
import { AgentGlyph, IconCheck, IconRefresh, IconTerminal } from '../fleet/icons.jsx'
import { getRawBindingForSession, hideBridgedSession, refreshBridgeBindings, setBridgeFilterState, useFleetBinding, useBridgeFilterState } from './fleet-bridge-store.js'

const SOLID_POPOVER = 'var(--fl-bg-popover-solid, #fff)'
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
  return { border: '1px solid ' + (primary ? 'var(--dsw-alias-accent, #0A84FF)' : 'var(--fleet-border, #d2d2d7)'), background: primary ? 'var(--dsw-alias-accent, #0A84FF)' : SOLID_POPOVER, color: primary ? '#fff' : 'var(--fleet-text, #1d1d1f)', borderRadius: 7, padding: '5px 9px', fontSize: 12, cursor: 'pointer' }
}

export function FleetSidebarSessionLeading({ sessionId }) {
  const binding = useFleetBinding(sessionId)
  if (!binding) return null
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} data-fleet-session={binding.sessionId}><AgentGlyph kind={binding.agentKind} size={13} /><StatusDot status={binding.status} /></span>
}

export function FleetSidebarSessionTrailing({ sessionId }) {
  const binding = useFleetBinding(sessionId)
  if (!binding) return null
  const label = binding.engine === 'acp' ? 'ACP' : 'Herdr · ' + (binding.agentKind || 'T1')
  return <span style={{ display: 'inline-flex', alignItems: 'center', borderRadius: 5, padding: '2px 6px', background: 'var(--fl-bg-badge-solid, #f2f2f7)', color: 'var(--fleet-text-2, #636366)', fontSize: 10, lineHeight: 1.2, whiteSpace: 'nowrap' }}>{label}</span>
}

export function FleetSidebarSessionHover({ sessionId }) {
  const binding = useFleetBinding(sessionId)
  if (!binding) return null
  return <div style={{ background: SOLID_POPOVER, border: '1px solid var(--fleet-border, #d2d2d7)', borderRadius: 9, padding: 10, minWidth: 220, color: 'var(--fleet-text, #1d1d1f)', boxShadow: '0 8px 24px rgba(0,0,0,.12)' }}><div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600 }}><AgentGlyph kind={binding.agentKind} size={14} /><span>{binding.engine === 'acp' ? 'ACP' : 'Herdr'}</span><StatusDot status={binding.status} /></div>{binding.branch && <div style={{ marginTop: 7, fontSize: 11, color: 'var(--fleet-text-2, #636366)' }}>分支 {binding.branch}</div>}{binding.worktree && <div style={{ marginTop: 3, fontSize: 11, color: 'var(--fleet-text-2, #636366)', overflowWrap: 'anywhere' }}>Worktree {binding.worktree}</div>}{binding.summary && <div style={{ marginTop: 7, fontSize: 12, lineHeight: 1.4 }}>{binding.summary}</div>}</div>
}

export function FleetSidebarSessionMenuItem({ sessionId, onOpenInFleet, onOpenTerminal }) {
  const binding = useFleetBinding(sessionId)
  if (!binding) return null
  const invoke = (action) => (event) => { event?.stopPropagation?.(); action?.(binding) }
  return <div role="group" aria-label="舰队会话操作" style={{ display: 'grid', gap: 2 }}><button type="button" role="menuitem" onClick={invoke(onOpenTerminal)} style={{ ...solidButtonStyle(), border: 0, textAlign: 'left' }}><IconTerminal size={13} /> 打开真终端</button><button type="button" role="menuitem" onClick={invoke(() => hideBridgedSession(sessionId))} style={{ ...solidButtonStyle(), border: 0, textAlign: 'left' }}>在工作区中隐藏（不杀进程）</button><button type="button" role="menuitem" onClick={invoke(onOpenInFleet)} style={{ ...solidButtonStyle(), border: 0, textAlign: 'left' }}>在 Agent 舰队中定位</button></div>
}

function FilterChoice({ value, label, selected, onSelect }) {
  return <button type="button" aria-pressed={selected} onClick={() => onSelect(value)} style={{ ...solidButtonStyle(selected), padding: '4px 8px', fontSize: 11 }}>{label}</button>
}

export function FleetWorkspaceFilterAction({ onOpenSyncHub }) {
  const filters = useBridgeFilterState()
  const [open, setOpen] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const sync = async () => { setSyncing(true); try { await refreshBridgeBindings(); onOpenSyncHub?.() } finally { setSyncing(false) } }
  return <div style={{ position: 'relative', display: 'inline-flex' }}><button type="button" aria-expanded={open} aria-label="工作区筛选" onClick={() => setOpen((value) => !value)} style={solidButtonStyle()}><IconCheck size={13} /> 筛选</button>{open && <div role="dialog" aria-label="工作区筛选与同步" style={{ position: 'absolute', zIndex: 20, top: 'calc(100% + 6px)', right: 0, width: 276, padding: 12, background: SOLID_POPOVER, border: '1px solid var(--fleet-border, #d2d2d7)', borderRadius: 11, boxShadow: '0 12px 32px rgba(0,0,0,.16)' }}><div style={{ fontSize: 12, fontWeight: 600, marginBottom: 7 }}>引擎筛选</div><div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}><FilterChoice value="all" label="全部" selected={filters.engineFilter === 'all'} onSelect={(value) => setBridgeFilterState({ engineFilter: value })} /><FilterChoice value="dsh" label="DSH" selected={filters.engineFilter === 'dsh'} onSelect={(value) => setBridgeFilterState({ engineFilter: value })} /><FilterChoice value="herdr" label="Herdr" selected={filters.engineFilter === 'herdr'} onSelect={(value) => setBridgeFilterState({ engineFilter: value })} /><FilterChoice value="acp" label="ACP" selected={filters.engineFilter === 'acp'} onSelect={(value) => setBridgeFilterState({ engineFilter: value })} /></div><label style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 12, fontSize: 12 }}><input type="checkbox" checked={filters.activeOnly} onChange={(event) => setBridgeFilterState({ activeOnly: event.target.checked })} />仅看活跃</label><label style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 8, fontSize: 12 }}><input type="checkbox" checked={filters.hideShells} onChange={(event) => setBridgeFilterState({ hideShells: event.target.checked })} />隐藏纯 Shell</label><div style={{ display: 'flex', gap: 7, marginTop: 13 }}><button type="button" onClick={sync} disabled={syncing} style={{ ...solidButtonStyle(true), flex: 1 }}>{syncing ? '同步中…' : '立即同步工作区'}</button><button type="button" onClick={() => onOpenSyncHub?.()} style={{ ...solidButtonStyle(), flex: 1 }}><IconRefresh size={13} /> 引擎与同步中心</button></div></div>}</div>
}

export function isBridgeSession(sessionId) { return Boolean(getRawBindingForSession(sessionId)) }
