import { useMemo } from 'react'
import { registerDockEntry } from '../context-dock/registry.js'
import { NodeDetailSheet } from './node-detail-sheet.jsx'
import { costDisplay, coverageBadge } from '../../features/monitor/scope.js'

const TONE_LABELS = { conflict: '冲突', blocked: '待审批', stalled: '停滞', working: '运行中', done: '已完成', dormant: '休眠' }

export function PlanetDetailSheet({ project = null, onClose, onSelectSatellite = null, presentation = 'docked' }) {
  const cost = useMemo(() => costDisplay(project || {}), [project])
  const coverage = useMemo(() => coverageBadge(project?.coverage || {}, project?.satellites?.length || 0), [project])
  const satellites = Array.isArray(project?.satellites) ? project.satellites : []
  const summary = project?.statusSummary || {}
  return (
    <section className={'dsh-fleet-planet-detail-sheet dsh-fleet-planet-detail-sheet--' + presentation} aria-label="项目详情">
      <header className="dsh-fleet-planet-detail-head">
        <div><span className={'dsh-fleet-planet-tone dsh-fleet-planet-tone--' + (project?.tone || 'dormant')} aria-hidden="true" /><strong>{project?.name || '项目详情'}</strong></div>
        <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={onClose}>关闭</button>
      </header>
      <div className="dsh-fleet-planet-breadcrumb">全舰队 / {project?.name || '项目'}</div>
      <div className="dsh-fleet-planet-summary" aria-label="项目状态摘要">
        <span>运行 {summary.working || 0}</span><span>待审 {summary.blocked || 0}</span><span>冲突 {project?.conflictCount || 0}</span><span>健康 {project?.healthScore ?? '—'}</span>
      </div>
      <div className="dsh-fleet-planet-meta"><span>{TONE_LABELS[project?.tone] || '未知状态'}</span><span>{coverage.label}</span><span>{cost.label}</span></div>
      <section className="dsh-fleet-planet-section" aria-labelledby="planet-agents-title">
        <h3 id="planet-agents-title">Agent</h3>
        {satellites.length === 0 ? <p className="dsh-fleet-monitor-empty">暂无 Agent 数据</p> : (
          <div className="dsh-fleet-planet-agents">{satellites.map((satellite) => (
            <button key={satellite.id} type="button" className="dsh-fleet-planet-agent" onClick={() => onSelectSatellite?.(satellite)}>
              <span>{satellite.agent || 'agent'}</span><span>{satellite.status || 'unknown'}</span><span>{satellite.contextPercent == null ? '—' : Math.round(satellite.contextPercent) + '%'}</span>
            </button>
          ))}</div>
        )}
      </section>
      <section className="dsh-fleet-planet-section" aria-labelledby="planet-worktrees-title">
        <h3 id="planet-worktrees-title">Worktrees</h3>
        {(project?.worktrees || []).map((worktree) => <div key={worktree.id} className="dsh-fleet-planet-worktree"><span>{worktree.branch || worktree.path || worktree.id}</span><span>脏 {worktree.changedFiles ?? '—'} ↑ {worktree.ahead ?? '—'} ↓ {worktree.behind ?? '—'}</span></div>)}
      </section>
    </section>
  )
}

registerDockEntry('planet-detail', PlanetDetailSheet)
registerDockEntry('node-detail', NodeDetailSheet)
