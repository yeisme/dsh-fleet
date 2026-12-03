import React, { useEffect, useMemo, useState } from 'react'
import {
  IconActivity,
  IconAlert,
  IconCheck,
  IconLock,
  IconPlus,
  IconRefresh,
  IconServer,
  IconSpinner,
  IconTile,
  IconTrash,
  IconUnlock,
} from '../../../../ui/primitives/icons.jsx'
import { errorText, formatAgo, hasClientMethod } from '../../model.js'
import {
  displaySocket,
  normalizeDiagnosis,
  normalizeMachines,
  normalizeSshConfigHosts,
  validateNewMachine,
} from '../../nodes-model.js'
import { EmptyState, InlineError, SectionSkeleton } from '../../ui.jsx'

const COLUMNS = 6

function StatusPill({ state }) {
  const tone = state.tone
  const pill = tone === 'ok' ? ' connections-status-pill--ok' : (tone === 'warn' ? ' connections-status-pill--warn' : '')
  const dot = tone === 'ok' ? ' connections-status-dot--ok' : (tone === 'warn' ? ' connections-status-dot--warn' : '')
  return (
    <span className={'connections-status-pill' + pill} data-node-state-label={state.key}>
      {tone === 'busy'
        ? <IconSpinner size={10} className="dsh-fleet-spin" />
        : <span className={'connections-status-dot' + dot} />}
      {state.label}
    </span>
  )
}

function LocalDaemonCard({ daemon }) {
  if (!daemon) {
    return <div className="connections-card nodes-local" data-nodes-local="loading"><SectionSkeleton rows={1} label="正在读取本机 Herdr 状态…" attr="data-nodes-local-skeleton" /></div>
  }
  const counts = `${daemon.workspaceCount} 个工作区 · ${daemon.paneCount} 个窗格 · ${daemon.agentCount} 个 Agent`
  return (
    <div className="connections-card nodes-local" data-nodes-local="true" data-nodes-local-state={daemon.connected ? 'connected' : 'offline'}>
      <span className={'connections-status-dot' + (daemon.connected ? ' connections-status-dot--ok' : ' connections-status-dot--warn')} />
      <strong>本机 Herdr</strong>
      <span className="connections-chip">{daemon.connected ? '已连接' : '未连接'}</span>
      {daemon.version ? <span className="connections-muted">{daemon.version}{daemon.protocol != null ? ` · 协议 ${daemon.protocol}` : ''}</span> : null}
      {daemon.socket ? <code title={daemon.socket}>{displaySocket(daemon.socket)}</code> : null}
      {daemon.connected
        ? <span className="connections-muted connections-end">{counts}</span>
        : <span className="connections-end nodes-fail">{daemon.error || '未能连接到 herdr socket，请先启动 herdr。'}</span>}
    </div>
  )
}

function StepMark({ status }) {
  if (status === 'pass') return <IconCheck size={12} className="nodes-ok" />
  if (status === 'fail') return <IconAlert size={12} className="nodes-fail" />
  return <span className="connections-muted">–</span>
}

function DiagnosisPanel({ label, entry, onClose }) {
  if (entry.status === 'running') {
    return <div className="nodes-diag-head"><IconSpinner size={12} className="dsh-fleet-spin" /><span>正在诊断 {label}…</span></div>
  }
  if (entry.status === 'error') {
    return <InlineError message={`诊断没有完成：${entry.error}`} attr="data-node-diagnosis-error" />
  }
  const result = entry.result
  return (
    <div className="nodes-diag" data-node-diagnosis-result={result.ok ? 'ok' : 'fail'}>
      <div className="nodes-diag-head">
        <strong>{result.ok ? '诊断通过' : '诊断发现问题'}</strong>
        <span className="connections-muted">{formatAgo(entry.at)}{result.durationMs != null ? ` · 用时 ${result.durationMs} ms` : ''}</span>
        <button type="button" className="connections-link connections-end" onClick={onClose}>收起</button>
      </div>
      <ol className="nodes-steps">
        {result.steps.map((step) => (
          <li key={step.id} data-diag-step={step.id} data-diag-status={step.status}>
            <StepMark status={step.status} />
            <span>{step.label}</span>
            <span className="connections-muted dsh-fleet-num">{step.durationMs != null && step.status !== 'skip' ? `${step.durationMs} ms` : (step.status === 'skip' ? '已跳过' : '')}</span>
            <span className="connections-muted nodes-detail" title={step.detail}>{step.status === 'skip' ? '' : step.detail}</span>
            {step.hint ? <p className="nodes-hint">{step.hint}</p> : null}
          </li>
        ))}
      </ol>
    </div>
  )
}

function AddHostPanel({ api, existing, canImport, onAdded, onClose }) {
  const [hosts, setHosts] = useState({ status: canImport ? 'loading' : 'off', items: [], error: '' })
  const [form, setForm] = useState({ label: '', target: '', session: '' })
  const [busyKey, setBusyKey] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (!canImport) return undefined
    let live = true
    void (async () => {
      try {
        const res = await api.machines.getSshConfig()
        if (!live) return
        if (res && res.ok === false) {
          setHosts({ status: 'error', items: [], error: errorText(res, '读取失败') })
          return
        }
        setHosts({ status: 'ready', items: normalizeSshConfigHosts(res, existing), error: '' })
      } catch (error) {
        if (live) setHosts({ status: 'error', items: [], error: errorText(error?.message ?? error, '读取失败') })
      }
    })()
    return () => { live = false }
  }, [canImport])

  async function add(payload, key) {
    if (busyKey) return
    setBusyKey(key)
    setMessage('')
    try {
      const res = await api.machines.addMachine(payload)
      if (res && res.ok === false) {
        setMessage(errorText(res, '添加失败'))
        return
      }
      onAdded(res)
      setHosts((cur) => ({ ...cur, items: cur.items.filter((host) => host.label !== payload.label) }))
      if (key === 'form') setForm({ label: '', target: '', session: '' })
    } catch (error) {
      setMessage(errorText(error?.message ?? error, '添加失败'))
    } finally {
      setBusyKey('')
    }
  }

  function submit(event) {
    event.preventDefault()
    const checked = validateNewMachine(form)
    if (!checked.ok) {
      setMessage(checked.message)
      return
    }
    void add(checked.payload, 'form')
  }

  const patch = (key) => (event) => setForm((cur) => ({ ...cur, [key]: event.target.value }))

  return (
    <div className="connections-card nodes-add" data-nodes-add-panel="true">
      <div className="connections-card-title">
        <IconPlus size={13} />
        <span>添加主机</span>
        <button type="button" className="connections-link connections-end" onClick={onClose}>关闭</button>
      </div>
      {canImport ? (
        <div className="nodes-import connections-list" data-nodes-ssh-config={hosts.status}>
          <h3 className="connections-subheading">来自 ~/.ssh/config</h3>
          {hosts.status === 'loading' ? <SectionSkeleton rows={2} attr="data-nodes-ssh-skeleton" /> : null}
          {hosts.status === 'error' ? <InlineError message={`无法读取 ~/.ssh/config：${hosts.error}`} attr="data-nodes-ssh-error" /> : null}
          {hosts.status === 'ready' && hosts.items.length === 0
            ? <p className="connections-muted">~/.ssh/config 里没有可添加的主机，或都已经添加。</p>
            : null}
          {hosts.items.length > 0 ? (
            <div className="connections-group">
              {hosts.items.map((host) => (
                <div className="connections-row" key={host.label} data-ssh-host={host.label}>
                  <strong>{host.label}</strong>
                  <code>{host.detail || host.target}</code>
                  <button
                    type="button"
                    className="connections-link connections-end"
                    data-ssh-host-add={host.label}
                    disabled={Boolean(busyKey)}
                    onClick={() => void add({ label: host.label, target: host.target, fleetEnabled: false, readOnly: false }, host.label)}
                  >
                    {busyKey === host.label ? <IconSpinner size={11} className="dsh-fleet-spin" /> : null}
                    <span>添加</span>
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      <form className="connections-form" onSubmit={submit} data-nodes-add-form="true">
        <label>名称<input value={form.label} onChange={patch('label')} placeholder="dev-box" aria-label="主机名称" /></label>
        <label>SSH 目标<input value={form.target} onChange={patch('target')} placeholder="user@host 或 ssh 别名" aria-label="SSH 目标" /></label>
        <label>会话名（可选）<input value={form.session} onChange={patch('session')} placeholder="default" aria-label="Herdr 会话名" /></label>
        <button type="submit" className="connections-primary" disabled={Boolean(busyKey) || !form.label.trim() || !form.target.trim()}>
          {busyKey === 'form' ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconPlus size={12} />}
          <span>添加主机</span>
        </button>
      </form>
      {message ? <InlineError message={message} attr="data-nodes-add-error" /> : null}
    </div>
  )
}

/**
 * 节点：本机 Herdr 守护进程（只读状态）+ 通过 SSH 接入的真实主机。
 * 每个按钮都对应一个 SDK 适配器里真实存在的方法；没有该方法就不渲染按钮，
 * 调用失败一律在对应行内给出原因，不会静默吞掉。
 */
export function NodesSection({
  machines = [],
  daemon = null,
  loading = false,
  error = null,
  api = null,
  onRefresh = null,
  onReconnect = null,
}) {
  const has = (name) => hasClientMethod(api, 'machines', name)
  const canToggle = has('toggleMachine')
  const canReconnect = typeof onReconnect === 'function' || has('reconnectMachine')
  const canDiagnose = has('diagnoseMachine')
  const canAdd = has('addMachine')
  const canRemove = has('removeMachine')
  const canImport = canAdd && has('getSshConfig')
  const canRefresh = typeof onRefresh === 'function'

  const [override, setOverride] = useState(null)
  const [busy, setBusy] = useState(null)
  const [errors, setErrors] = useState({})
  const [diag, setDiag] = useState({})
  const [confirmRemove, setConfirmRemove] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  const [addOpen, setAddOpen] = useState(false)

  const sourceRows = useMemo(() => normalizeMachines(machines), [machines])
  const rows = override && override.base === machines ? override.rows : sourceRows

  function applyResponse(res) {
    if (res && Array.isArray(res.machines)) setOverride({ base: machines, rows: normalizeMachines(res.machines) })
  }

  async function run(label, action, call, fallback) {
    if (busy) return null
    setBusy({ label, action })
    setErrors((cur) => ({ ...cur, [label]: '' }))
    try {
      const res = await call()
      if (res && res.ok === false) {
        setErrors((cur) => ({ ...cur, [label]: errorText(res, fallback) }))
        return res
      }
      applyResponse(res)
      void onRefresh?.()
      return res
    } catch (caught) {
      setErrors((cur) => ({ ...cur, [label]: errorText(caught?.message ?? caught, fallback) }))
      return null
    } finally {
      setBusy(null)
    }
  }

  const reconnectCall = (label) => (typeof onReconnect === 'function' ? onReconnect(label) : api.machines.reconnectMachine(label))
  const connect = (m) => run(m.label, 'connect', () => (canToggle ? api.machines.toggleMachine(m.label, { fleetEnabled: true }) : reconnectCall(m.label)), '连接失败')
  const disconnect = (m) => run(m.label, 'disconnect', () => api.machines.toggleMachine(m.label, { fleetEnabled: false }), '断开失败')
  const reconnect = (m) => run(m.label, 'reconnect', () => reconnectCall(m.label), '重连失败')
  const toggleReadOnly = (m) => run(m.label, 'readonly', () => api.machines.toggleMachine(m.label, { readOnly: !m.readOnly }), '切换只读保护失败')
  const remove = (m) => {
    setConfirmRemove(null)
    return run(m.label, 'remove', () => api.machines.removeMachine(m.label), '移除失败')
  }

  async function diagnose(m) {
    if (diag[m.label]?.status === 'running') return
    setDiag((cur) => ({ ...cur, [m.label]: { status: 'running' } }))
    try {
      const res = await api.machines.diagnoseMachine(m.label)
      const result = normalizeDiagnosis(res)
      if (!result) throw new Error(errorText(res, '后端没有返回诊断结果'))
      setDiag((cur) => ({ ...cur, [m.label]: { status: 'done', result, at: Date.now() } }))
    } catch (caught) {
      setDiag((cur) => ({ ...cur, [m.label]: { status: 'error', error: errorText(caught?.message ?? caught, '诊断失败'), at: Date.now() } }))
    }
  }

  async function refreshStatus() {
    if (refreshing) return
    setRefreshing(true)
    setRefreshError('')
    try {
      const res = await onRefresh({ probe: true })
      if (res && res.ok === false) setRefreshError(errorText(res, '刷新失败'))
      else applyResponse(res)
    } catch (caught) {
      setRefreshError(errorText(caught?.message ?? caught, '刷新失败'))
    } finally {
      setRefreshing(false)
    }
  }

  const noRows = rows.length === 0
  const note = (m) => errors[m.label] || (m.lastError && !m.connected ? m.lastError : '')

  return (
    <section className="connections-section" aria-labelledby="connections-nodes-title" data-nodes-section="true">
      <header className="connections-section-head">
        <div className="connections-head-copy">
          <IconTile icon={IconServer} tone="blue" size={32} />
          <div>
            <h2 id="connections-nodes-title">节点</h2>
            <p className="connections-muted">本机 Herdr 和通过 SSH 接入的远程主机。远程主机默认不连接，由你手动连接。</p>
          </div>
        </div>
        <div className="connections-actions">
          {canRefresh ? (
            <button type="button" className="connections-link" data-nodes-refresh="true" disabled={refreshing} onClick={() => void refreshStatus()}>
              {refreshing ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconRefresh size={12} />}
              <span>{refreshing ? '刷新中…' : '刷新状态'}</span>
            </button>
          ) : null}
          {canAdd ? (
            <button type="button" className="connections-link" data-nodes-add-toggle="true" aria-expanded={addOpen} onClick={() => setAddOpen((open) => !open)}>
              <IconPlus size={12} />
              <span>添加主机…</span>
            </button>
          ) : null}
        </div>
      </header>

      <LocalDaemonCard daemon={daemon} />

      {addOpen && canAdd ? (
        <AddHostPanel
          api={api}
          existing={rows.map((m) => m.label)}
          canImport={canImport}
          onAdded={(res) => { applyResponse(res); void onRefresh?.() }}
          onClose={() => setAddOpen(false)}
        />
      ) : null}

      <h3 className="connections-subheading">远程主机{rows.length > 0 ? `（${rows.length}）` : ''}</h3>
      {refreshError ? <InlineError message={`刷新状态失败：${refreshError}`} attr="data-nodes-refresh-error" /> : null}
      {noRows && loading ? <SectionSkeleton rows={3} label="正在读取主机列表…" attr="data-nodes-skeleton" /> : null}
      {noRows && !loading && error
        ? <InlineError message={`无法读取主机列表：${error}`} onRetry={canRefresh ? () => void onRefresh() : null} attr="data-nodes-error" />
        : null}
      {noRows && !loading && !error ? (
        <div className="connections-group">
          <EmptyState
            attr="data-nodes-empty"
            title="还没有接入远程主机"
            hint={canAdd ? '点「添加主机…」，可以从 ~/.ssh/config 添加，或手动填写 SSH 目标。' : '当前后端没有提供添加主机的接口。'}
          />
        </div>
      ) : null}

      {!noRows ? (
        <div className="connections-table-wrap" data-nodes-list="true">
          <table className="connections-table nodes-table">
            <thead>
              <tr>
                <th>状态</th>
                <th>主机</th>
                <th>延迟</th>
                <th>窗格</th>
                <th>只读保护</th>
                <th>操作</th>
              </tr>
            </thead>
            {rows.map((m) => {
              const working = busy && busy.label === m.label ? busy.action : ''
              const entry = diag[m.label]
              const line = note(m)
              return (
                <tbody key={m.key}>
                  <tr data-node-row={m.label} data-node-state={m.state.key}>
                    <td><StatusPill state={m.state} /></td>
                    <td>
                      <strong>{m.label}</strong>
                      <code title={m.target}>{m.target}{m.session ? ` · 会话 ${m.session}` : ''}</code>
                    </td>
                    <td className="dsh-fleet-num">{m.latencyMs != null ? `${m.latencyMs} ms` : '—'}</td>
                    <td className="dsh-fleet-num">{m.connected && m.paneCount != null ? m.paneCount : '—'}</td>
                    <td>
                      {canToggle ? (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={m.readOnly}
                          aria-label={`只读保护 ${m.label}`}
                          className={'connections-link' + (m.readOnly ? ' connections-chip--on' : '')}
                          data-node-readonly={m.label}
                          disabled={Boolean(busy)}
                          title={m.readOnly ? '已开启：这台主机只能查看，不能写入' : '未开启：这台主机允许写入'}
                          onClick={() => void toggleReadOnly(m)}
                        >
                          {working === 'readonly' ? <IconSpinner size={11} className="dsh-fleet-spin" /> : (m.readOnly ? <IconLock size={11} /> : <IconUnlock size={11} />)}
                          <span>{m.readOnly ? '只读' : '可写'}</span>
                        </button>
                      ) : <span className="connections-chip">{m.readOnly ? '只读' : '可写'}</span>}
                    </td>
                    <td>
                      <div className="connections-row-actions">
                        {!m.fleetEnabled && (canToggle || canReconnect) ? (
                          <button type="button" className="connections-link" data-node-action="connect" disabled={Boolean(busy)} onClick={() => void connect(m)}>
                            {working === 'connect' ? <IconSpinner size={11} className="dsh-fleet-spin" /> : null}
                            <span>连接</span>
                          </button>
                        ) : null}
                        {m.fleetEnabled && m.state.key !== 'connected' && m.state.key !== 'connecting' && canReconnect ? (
                          <button type="button" className="connections-link" data-node-action="reconnect" disabled={Boolean(busy)} onClick={() => void reconnect(m)}>
                            {working === 'reconnect' ? <IconSpinner size={11} className="dsh-fleet-spin" /> : <IconRefresh size={11} />}
                            <span>重连</span>
                          </button>
                        ) : null}
                        {m.fleetEnabled && canToggle ? (
                          <button type="button" className="connections-link" data-node-action="disconnect" title="停止 SSH 隧道，之后也不再自动连接" disabled={Boolean(busy)} onClick={() => void disconnect(m)}>
                            {working === 'disconnect' ? <IconSpinner size={11} className="dsh-fleet-spin" /> : null}
                            <span>断开</span>
                          </button>
                        ) : null}
                        {canDiagnose ? (
                          <button type="button" className="connections-link" data-node-action="diagnose" disabled={entry?.status === 'running'} onClick={() => void diagnose(m)}>
                            {entry?.status === 'running' ? <IconSpinner size={11} className="dsh-fleet-spin" /> : <IconActivity size={11} />}
                            <span>{entry?.status === 'running' ? '诊断中…' : '诊断'}</span>
                          </button>
                        ) : null}
                        {canRemove && !m.discovered ? (
                          confirmRemove === m.label ? (
                            <>
                              <button type="button" className="connections-link connections-danger" data-node-action="remove-confirm" disabled={Boolean(busy)} onClick={() => void remove(m)}>确认移除</button>
                              <button type="button" className="connections-link" data-node-action="remove-cancel" onClick={() => setConfirmRemove(null)}>取消</button>
                            </>
                          ) : (
                            <button type="button" className="connections-link" data-node-action="remove" disabled={Boolean(busy)} onClick={() => setConfirmRemove(m.label)}>
                              <IconTrash size={11} />
                              <span>移除</span>
                            </button>
                          )
                        ) : null}
                      </div>
                    </td>
                  </tr>
                  {line ? (
                    <tr className="nodes-note" data-node-note={m.label}>
                      <td colSpan={COLUMNS}>
                        <span className={errors[m.label] ? 'nodes-fail' : 'connections-muted'} role={errors[m.label] ? 'alert' : undefined} title={line}>
                          {errors[m.label] ? line : `最近一次错误：${line}`}
                        </span>
                      </td>
                    </tr>
                  ) : null}
                  {entry ? (
                    <tr className="nodes-diag-row" data-node-diagnosis={m.label}>
                      <td colSpan={COLUMNS}>
                        <DiagnosisPanel label={m.label} entry={entry} onClose={() => setDiag((cur) => { const next = { ...cur }; delete next[m.label]; return next })} />
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              )
            })}
          </table>
        </div>
      ) : null}
    </section>
  )
}
