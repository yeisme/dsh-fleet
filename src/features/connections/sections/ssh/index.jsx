import React, { useState } from 'react'
import { ParityBadges } from '../../../../ui/primitives/parity-badges.jsx'
import {
  IconActivity,
  IconLayers,
  IconPlus,
  IconRefresh,
  IconServer,
  IconShield,
  IconTile,
  IconZap,
} from '../../../../ui/primitives/icons.jsx'
import { buildSshCommand, diagnoseHint, DIAGNOSE_STEPS, normalizeParity, requiresConfirmation } from '../../model.js'

export function MachineForm({ onSubmit, readOnly = false }) {
  const [label, setLabel] = useState('')
  const [target, setTarget] = useState('')
  const [session, setSession] = useState('')
  function submit(event) {
    event.preventDefault()
    if (!label.trim() || !target.trim()) return
    onSubmit?.({ label: label.trim(), target: target.trim(), ...(session.trim() ? { session: session.trim() } : {}), readOnly, sshArgs: buildSshCommand(target.trim()), confirm: true })
    setLabel(''); setTarget(''); setSession('')
  }
  return (
    <form className="connections-form" onSubmit={submit}>
      <label>主机标识<input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="demo-host" /></label>
      <label>SSH 目标<input value={target} onChange={(event) => setTarget(event.target.value)} placeholder="user@example.invalid" /></label>
      <label>Herdr Session<input value={session} onChange={(event) => setSession(event.target.value)} placeholder="default" /></label>
      <button type="submit" className="connections-primary" disabled={readOnly || !label.trim() || !target.trim()}>
        <IconPlus size={12} />
        <span>添加主机</span>
      </button>
    </form>
  )
}

export function PoolStatus({ pool = {} }) {
  return (
    <div className="connections-card">
      <div className="connections-card-title"><IconLayers size={13} /><span>SSH 复用池</span></div>
      <div className="connections-pool-grid">
        <span>模式<strong>{pool.mode || 'direct'}</strong></span>
        <span>Master<strong>{pool.master || 'unknown'}</strong></span>
        <span>并发<strong>{pool.inFlight ?? 0}/{pool.limit ?? 3}</strong></span>
        <span>退避<strong>{pool.backoffMs ?? 0}ms</strong></span>
      </div>
    </div>
  )
}

export function ParityMatrix({ machine }) {
  const parity = normalizeParity(machine?.parity)
  return (
    <div className="connections-card">
      <div className="connections-card-title"><IconZap size={13} /><span>对等性 · {machine?.rttMs ?? '—'}ms RTT</span></div>
      <ParityBadges capabilities={parity} size="full" />
    </div>
  )
}

export function DiagnoseStepper({ result = null }) {
  const steps = Array.isArray(result?.steps) ? result.steps : []
  return (
    <div className="connections-card">
      <div className="connections-card-title"><IconActivity size={13} /><span>四步诊断</span></div>
      <ol className="connections-stepper">
        {DIAGNOSE_STEPS.map((step, index) => {
          const item = steps[index] || {}
          const reason = item.reason
          return (
            <li key={step.id} className={`connections-step connections-step--${item.status || 'pending'}`}>
              <span className="connections-step-index">{index + 1}</span>
              <div>
                <strong>{step.label}</strong>
                <span>{item.status || 'pending'}{item.ms != null ? ` · ${item.ms}ms` : ''}</span>
                {reason && <p>{reason}: {diagnoseHint(reason)}</p>}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

export function MachineList({ machines = [], onToggle, onReconnect, onDiagnose, onResetPool, policy = 'all' }) {
  return (
    <div className="connections-machine-list">
      {machines.length === 0 ? (
        <p className="connections-empty">暂无远程 SSH 主机</p>
      ) : machines.map((machine) => (
        <article className="connections-machine" key={machine.label || machine.id}>
          <div className="connections-machine-head">
            <IconTile icon={IconServer} tone={machine.status === 'connected' ? 'emerald' : machine.reachable === false ? 'coral' : 'amber'} size={24} />
            <span className={`connections-status-dot connections-status-dot--${machine.reachable === false ? 'off' : machine.status === 'connected' ? 'ok' : 'warn'}`} />
            <strong>{machine.label || machine.id}</strong>
            <code>{machine.target || '—'}</code>
            <span className="connections-transport">{machine.transport || machine.pool?.mode || 'direct'}</span>
          </div>
          <div className="connections-machine-meta">{machine.status || (machine.reachable === false ? 'offline' : 'reachable')} · {machine.rttMs ?? '—'}ms</div>
          <div className="connections-machine-actions">
            <label><input type="checkbox" checked={Boolean(machine.fleetEnabled)} disabled={policy === 'read-only'} onChange={(event) => onToggle?.(machine, event.target.checked)} /> 纳入 Fleet</label>
            <button type="button" className="connections-link" onClick={() => onReconnect?.(machine)}><IconRefresh size={11} /><span>重连</span></button>
            <button type="button" className="connections-link" onClick={() => onDiagnose?.(machine)}><IconActivity size={11} /><span>诊断</span></button>
            <button type="button" className="connections-link" onClick={() => onResetPool?.(machine)}><IconShield size={11} /><span>重置池</span></button>
          </div>
          <div className="connections-machine-detail">
            <PoolStatus pool={machine.pool} />
            <ParityMatrix machine={machine} />
          </div>
        </article>
      ))}
    </div>
  )
}

export function SshSection({ machines = [], onAdd, onToggle, onReconnect, onDiagnose, onResetPool, sshConnections = null, onResetSshConnection, onWarmSshConnection, policy = 'all', diagnose = null }) {
  return (
    <section className="connections-section" aria-labelledby="connections-ssh-title">
      <header className="connections-section-head">
        <div className="connections-head-copy">
          <IconTile icon={IconServer} tone="indigo" size={32} />
          <div>
            <p className="connections-eyebrow">SECTION 2</p>
            <h2 id="connections-ssh-title">远程 SSH 集群 2.0</h2>
            <p className="connections-muted">统一主机列表和表单，连接始终使用 BatchMode，绝不自动跳过主机密钥校验。</p>
          </div>
        </div>
        <span className="connections-count"><IconServer size={12} /><span>{machines.length} 台主机</span></span>
      </header>
      <MachineForm onSubmit={onAdd} readOnly={policy === 'read-only'} />
      <div className="connections-card">
        <div className="connections-card-title"><span>连接复用与缓存</span></div>
        <table><thead><tr><th>主机</th><th>Master</th><th>并发</th><th>缓存命中</th><th>最近延迟</th><th>操作</th></tr></thead><tbody>
          {(sshConnections?.hosts || machines).map((host) => {
            const master = host.master || {}
            const pool = host.pool || {}
            const cache = sshConnections?.cache || {}
            const total = Number(cache.hits || 0) + Number(cache.misses || 0)
            return <tr key={host.label || host.target}><td>{host.label || host.target || '—'}</td><td>{master.alive ? 'active' : 'idle'}</td><td>{pool.active ?? 0}/{pool.maxConcurrency ?? 0}</td><td>{total ? String(Math.round((cache.hits / total) * 100)) + '%' : '—'}</td><td>{host.lastLatencyMs ?? host.rttMs ?? '—'}{host.lastLatencyMs != null || host.rttMs != null ? 'ms' : ''}</td><td><button type="button" className="connections-link" onClick={() => onWarmSshConnection?.(host)}>预热</button><button type="button" className="connections-link" onClick={() => onResetSshConnection?.(host)} disabled={policy === 'read-only'}>重置</button></td></tr>
          })}
        </tbody></table>
      </div>
      <MachineList machines={machines} onToggle={onToggle} onReconnect={onReconnect} onDiagnose={onDiagnose} onResetPool={onResetPool} policy={policy} />
      {diagnose && <DiagnoseStepper result={diagnose} />}
    </section>
  )
}

export { requiresConfirmation }
