/**
 * Official DSH Plugin Center Slot UI for `dsh-fleet`:
 *  - `FleetPluginConfig` (`plugins.bundle.config`, key `'dsh-fleet'`):
 *      1. Quick Launch bar (online agents, bots, remote hosts + `打开 Agent 舰队`)
 *      2. Write Policy & Safety card (read-only / dsh-only / all + approval & expectRevision guard)
 *      3. Remote Herdr Machines federation manager (discover, toggle fleetEnabled/readOnly, connect-all, reconnect, add/remove SSH host)
 *      4. External Bots summary card
 *  - `FleetPluginBadge` (`plugins.detail.badge`):
 *      Crisp subtle live status badge shown exclusively on the `dsh-fleet` bundle detail header.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AgentGlyph,
  IconAlert,
  IconCheck,
  IconClose,
  IconExternal,
  IconLock,
  IconPlug,
  IconRefresh,
  IconServer,
  IconSliders,
  IconUnlock,
  IconWifiOff,
} from './icons.jsx'
import { getSharedFleetStore, useFleetStore } from './store-client.js'
import { ensureFleetStyles } from './styles.js'

const POLICY_OPTIONS = [
  { value: 'read-only', label: '只读模式 (read-only)', desc: '所有面板仅查看，禁用所有写入、审批和终端输入。' },
  { value: 'dsh-only', label: '仅 DSH 派活可写 (dsh-only)', desc: '仅允许操作由 DSH 发起的 Agent，外部终端保持只读保护。' },
  { value: 'all', label: '全部可写 (all)', desc: '允许向所有已发现 Agent 发送指令、审批与交互（普通 Shell 始终只读）。' },
]

async function requestJson(url, init) {
  const fetchFn = globalThis.fetch
  if (typeof fetchFn !== 'function') {
    return { ok: false, message: 'fetch 不可用' }
  }
  try {
    const res = await fetchFn(url, { credentials: 'same-origin', ...init })
    const json = await res.json().catch(() => null)
    if (json && typeof json === 'object') return { status: res.status, ...json }
    return { ok: res.ok, status: res.status, message: res.ok ? '' : `HTTP ${res.status}` }
  } catch (err) {
    return { ok: false, message: String(err?.message ?? err) }
  }
}

function machineDotClass(machine) {
  if (!machine) return 'dsh-fleet-dot dsh-fleet-dot--idle'
  if (machine.status === 'connected') return 'dsh-fleet-dot dsh-fleet-dot--success'
  if (machine.status === 'connecting' || machine.status === 'degraded') return 'dsh-fleet-dot dsh-fleet-dot--blocked'
  if (machine.reachable) return 'dsh-fleet-dot dsh-fleet-dot--working'
  return 'dsh-fleet-dot dsh-fleet-dot--idle'
}

function machineStatusText(machine) {
  if (machine.status === 'connected') return '已接入'
  if (machine.status === 'connecting') return '连接中'
  if (machine.status === 'degraded') return '降级运行'
  if (machine.reachable === true) return '可达（未接入）'
  if (machine.reachable === false) return '不可达'
  return '未连接'
}

/**
 * DSH official slot `plugins.bundle.config` component (key `'dsh-fleet'`).
 */
export function FleetPluginConfig({
  view = null,
  form = null,
  transport = null,
  onOpenFleet = null,
  baseUrl = '',
}) {
  useEffect(() => { ensureFleetStyles() }, [])

  const { state, summary } = useFleetStore()
  const [machines, setMachines] = useState([])
  const [machinesLoading, setMachinesLoading] = useState(true)
  const [machinesError, setMachinesError] = useState(null)
  const [busyKey, setBusyKey] = useState(null)
  const [policyBusy, setPolicyBusy] = useState(false)
  const [feedback, setFeedback] = useState(null) // { tone: 'success' | 'error' | 'info', text }

  const [addOpen, setAddOpen] = useState(false)
  const [newLabel, setNewLabel] = useState('')
  const [newTarget, setNewTarget] = useState('')
  const [newSession, setNewSession] = useState('')
  const [newReadOnly, setNewReadOnly] = useState(false)

  const apiBase = baseUrl ? baseUrl.replace(/\/+$/, '') : ''

  const loadMachines = useCallback(async () => {
    setMachinesLoading(true)
    setMachinesError(null)
    try {
      const res = typeof transport?.listMachines === 'function'
        ? await transport.listMachines()
        : await requestJson(`${apiBase}/plugin/fleet/machines`)
      if (res?.ok && Array.isArray(res.machines)) {
        setMachines(res.machines)
      } else {
        setMachinesError(res?.message || '无法加载远程 Herdr 主机列表')
      }
    } finally {
      setMachinesLoading(false)
    }
  }, [transport, apiBase])

  useEffect(() => {
    void loadMachines()
  }, [loadMachines])

  const livePolicy = form?.values?.writePolicy
    ?? form?.value?.writePolicy
    ?? state?.policy?.write
    ?? 'dsh-only'

  const botPanes = useMemo(
    () => (state?.panes ?? []).filter((p) => p && typeof p.id === 'string' && p.id.startsWith('bot:')),
    [state?.panes],
  )

  const connectedRemoteCount = useMemo(
    () => machines.filter((m) => m.fleetEnabled && m.status === 'connected').length,
    [machines],
  )

  const reachableIdleCount = useMemo(
    () => machines.filter((m) => m.reachable && !m.fleetEnabled).length,
    [machines],
  )

  async function handlePolicyChange(nextPolicy) {
    if (policyBusy || nextPolicy === livePolicy) return
    setPolicyBusy(true)
    setFeedback(null)
    try {
      if (typeof form?.setFieldValue === 'function') {
        form.setFieldValue('writePolicy', nextPolicy)
      } else if (typeof form?.onChange === 'function') {
        form.onChange({ ...(form.value ?? {}), writePolicy: nextPolicy })
      }
      const res = typeof transport?.setPolicy === 'function'
        ? await transport.setPolicy(nextPolicy)
        : await requestJson(`${apiBase}/plugin/fleet/policy`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ write: nextPolicy }),
        })
      if (res?.ok) {
        setFeedback({ tone: 'success', text: `写策略已更新为 ${nextPolicy}` })
      } else {
        setFeedback({ tone: 'error', text: res?.message || '更新写策略失败' })
      }
    } finally {
      setPolicyBusy(false)
    }
  }

  async function handleToggleMachine(label, patch) {
    setBusyKey(`toggle:${label}`)
    setFeedback(null)
    try {
      const payload = { label, ...patch }
      const res = typeof transport?.toggleMachine === 'function'
        ? await transport.toggleMachine(label, patch)
        : await requestJson(`${apiBase}/plugin/fleet/machines/toggle`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
      if (res?.ok) {
        await loadMachines()
      } else {
        setFeedback({ tone: 'error', text: res?.message || `更新主机 ${label} 失败` })
      }
    } finally {
      setBusyKey(null)
    }
  }

  async function handleReconnectMachine(label) {
    setBusyKey(`reconnect:${label}`)
    setFeedback(null)
    try {
      const res = typeof transport?.reconnectMachine === 'function'
        ? await transport.reconnectMachine(label)
        : await requestJson(`${apiBase}/plugin/fleet/machines/reconnect`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ label }),
        })
      if (res?.ok) {
        setFeedback({ tone: 'success', text: `已触发重连主机 ${label}` })
        await loadMachines()
      } else {
        setFeedback({ tone: 'error', text: res?.message || `重连主机 ${label} 失败` })
      }
    } finally {
      setBusyKey(null)
    }
  }

  async function handleConnectAll() {
    setBusyKey('connect-all')
    setFeedback(null)
    try {
      const res = typeof transport?.connectAllMachines === 'function'
        ? await transport.connectAllMachines()
        : await requestJson(`${apiBase}/plugin/fleet/machines/connect-all`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
      if (res?.ok) {
        setFeedback({ tone: 'success', text: '已连接全部可达的远程 Herdr 主机' })
        await loadMachines()
      } else {
        setFeedback({ tone: 'error', text: res?.message || '批量连接主机失败' })
      }
    } finally {
      setBusyKey(null)
    }
  }

  async function handleAddMachine(e) {
    e.preventDefault()
    const label = newLabel.trim()
    const target = newTarget.trim()
    if (!label || !target) return
    setBusyKey('add')
    setFeedback(null)
    try {
      const body = {
        label,
        target,
        ...(newSession.trim() ? { session: newSession.trim() } : {}),
        readOnly: newReadOnly,
      }
      const res = typeof transport?.addMachine === 'function'
        ? await transport.addMachine(body)
        : await requestJson(`${apiBase}/plugin/fleet/machines/add`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      if (res?.ok) {
        setNewLabel('')
        setNewTarget('')
        setNewSession('')
        setNewReadOnly(false)
        setAddOpen(false)
        setFeedback({ tone: 'success', text: `已添加远程主机 ${label}` })
        await loadMachines()
      } else {
        setFeedback({ tone: 'error', text: res?.message || '添加主机失败' })
      }
    } finally {
      setBusyKey(null)
    }
  }

  async function handleRemoveMachine(label) {
    setBusyKey(`remove:${label}`)
    setFeedback(null)
    try {
      const res = typeof transport?.removeMachine === 'function'
        ? await transport.removeMachine(label)
        : await requestJson(`${apiBase}/plugin/fleet/machines/remove`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ label }),
        })
      if (res?.ok) {
        setFeedback({ tone: 'info', text: `已移除自定义主机 ${label}` })
        await loadMachines()
      } else {
        setFeedback({ tone: 'error', text: res?.message || `移除主机 ${label} 失败` })
      }
    } finally {
      setBusyKey(null)
    }
  }

  const currentPolicyInfo = POLICY_OPTIONS.find((opt) => opt.value === livePolicy) ?? POLICY_OPTIONS[1]

  return (
    <div className="dsh-fleet-root dsh-fleet-plugin-config" data-view={view?.mode ?? undefined}>
      {/* 1. Quick Launch Bar */}
      <section className="dsh-fleet-cfg-card dsh-fleet-cfg-launch">
        <div className="dsh-fleet-cfg-launch-meta">
          <div className="dsh-fleet-cfg-launch-title">
            <AgentGlyph kind="agy" size={16} />
            <strong>Agent 舰队控制室</strong>
            {summary.blocked > 0 && (
              <span className="dsh-fleet-pill dsh-fleet-pill--stale dsh-fleet-num">
                {summary.blocked} 待审批
              </span>
            )}
          </div>
          <div className="dsh-fleet-cfg-stats dsh-fleet-num">
            <span>在线 Agent {summary.agents}</span>
            <span>·</span>
            <span>运行中 {summary.working}</span>
            <span>·</span>
            <span>外部 Bot {botPanes.length}</span>
            <span>·</span>
            <span>远程主机 {connectedRemoteCount}/{machines.length}</span>
          </div>
        </div>
        {typeof onOpenFleet === 'function' && (
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--primary"
            onClick={() => onOpenFleet()}
          >
            <IconExternal size={13} />
            <span>打开 Agent 舰队</span>
          </button>
        )}
      </section>

      {/* Inline Action Feedback */}
      {feedback && (
        <div className={`dsh-fleet-cfg-feedback dsh-fleet-cfg-feedback--${feedback.tone}`} role="status">
          <span>{feedback.text}</span>
          <button
            type="button"
            className="dsh-fleet-ghost-btn"
            onClick={() => setFeedback(null)}
            aria-label="关闭提示"
          >
            <IconClose size={12} />
          </button>
        </div>
      )}

      {/* 2. Write Policy & Safety Card */}
      <section className="dsh-fleet-cfg-card">
        <div className="dsh-fleet-cfg-card-head">
          <span className="dsh-fleet-cfg-card-title">
            {livePolicy === 'read-only' ? <IconLock size={14} /> : <IconSliders size={14} />}
            <strong>写策略与安全护栏</strong>
          </span>
          <select
            className={`dsh-fleet-select dsh-fleet-policy-select--${livePolicy}`}
            value={livePolicy}
            disabled={policyBusy}
            onChange={(e) => handlePolicyChange(e.target.value)}
            aria-label="舰队写策略"
          >
            {POLICY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>
        <p className="dsh-fleet-cfg-desc">{currentPolicyInfo.desc}</p>
        <div className="dsh-fleet-cfg-guards">
          <span className="dsh-fleet-cfg-guard-item">
            <IconCheck size={12} />
            <span>审批与按键严格校验 <code>expectRevision</code>（409 自动刷新绝不盲重试）</span>
          </span>
          <span className="dsh-fleet-cfg-guard-item">
            <IconCheck size={12} />
            <span>重启 / 关闭强制二次确认，普通 Shell 终端始终只读隔离</span>
          </span>
        </div>
      </section>

      {/* 3. Remote Herdr Machines Management */}
      <section className="dsh-fleet-cfg-card">
        <div className="dsh-fleet-cfg-card-head">
          <span className="dsh-fleet-cfg-card-title">
            <IconServer size={14} />
            <strong>远程 Herdr 主机联邦</strong>
            <span className="dsh-fleet-pill dsh-fleet-num">{machines.length}</span>
          </span>
          <div className="dsh-fleet-cfg-head-actions">
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              disabled={machinesLoading || busyKey === 'connect-all' || machines.length === 0}
              onClick={handleConnectAll}
              title="连接全部可达且尚未接入的主机"
            >
              <span>连接全部可达主机{reachableIdleCount > 0 ? ` (${reachableIdleCount})` : ''}</span>
            </button>
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => setAddOpen((v) => !v)}
            >
              <span>{addOpen ? '取消添加' : '+ 添加 SSH 主机'}</span>
            </button>
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              disabled={machinesLoading}
              onClick={() => void loadMachines()}
              aria-label="刷新远程主机状态"
              title="刷新主机发现状态"
            >
              <IconRefresh size={13} />
            </button>
          </div>
        </div>

        {/* Inline Add SSH Host Form */}
        {addOpen && (
          <form className="dsh-fleet-cfg-add-form" onSubmit={handleAddMachine}>
            <div className="dsh-fleet-cfg-add-grid">
              <label className="dsh-fleet-field">
                <span>主机标识 (label)</span>
                <input
                  type="text"
                  className="dsh-fleet-input"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="例如 gpu-box"
                  required
                />
              </label>
              <label className="dsh-fleet-field">
                <span>SSH 目标 (user@host)</span>
                <input
                  type="text"
                  className="dsh-fleet-input"
                  value={newTarget}
                  onChange={(e) => setNewTarget(e.target.value)}
                  placeholder="例如 dev@gpu-box.example"
                  required
                />
              </label>
              <label className="dsh-fleet-field">
                <span>Herdr Session（可选）</span>
                <input
                  type="text"
                  className="dsh-fleet-input"
                  value={newSession}
                  onChange={(e) => setNewSession(e.target.value)}
                  placeholder="default"
                />
              </label>
            </div>
            <div className="dsh-fleet-cfg-add-foot">
              <label className="dsh-fleet-spawn-check">
                <input
                  type="checkbox"
                  checked={newReadOnly}
                  onChange={(e) => setNewReadOnly(e.target.checked)}
                />
                <span>默认开启只读保护</span>
              </label>
              <button
                type="submit"
                className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
                disabled={busyKey === 'add' || !newLabel.trim() || !newTarget.trim()}
              >
                {busyKey === 'add' ? '添加中…' : '保存主机'}
              </button>
            </div>
          </form>
        )}

        {machinesError && (
          <div className="dsh-fleet-cfg-empty">
            <IconWifiOff size={15} />
            <span>{machinesError}</span>
          </div>
        )}

        {!machinesError && machinesLoading && machines.length === 0 && (
          <div className="dsh-fleet-cfg-empty">
            <span>正在发现 Herdr 远程主机…</span>
          </div>
        )}

        {!machinesError && !machinesLoading && machines.length === 0 && (
          <div className="dsh-fleet-cfg-empty">
            <span>暂未发现已保存的 Herdr 远程主机，可点击「+ 添加 SSH 主机」手动接入。</span>
          </div>
        )}

        {machines.length > 0 && (
          <div className="dsh-fleet-cfg-machine-list">
            {machines.map((m) => {
              const rowBusy = busyKey === `toggle:${m.label}`
                || busyKey === `reconnect:${m.label}`
                || busyKey === `remove:${m.label}`
              return (
                <div key={m.label} className="dsh-fleet-cfg-machine-row">
                  <div className="dsh-fleet-cfg-machine-info">
                    <div className="dsh-fleet-cfg-machine-head">
                      <span className={machineDotClass(m)} />
                      <strong className="dsh-fleet-cfg-machine-label">{m.label}</strong>
                      <span className="dsh-fleet-cfg-machine-target">{m.target || '—'}</span>
                      {m.transport && (
                        <span className="dsh-fleet-pill">{m.transport}</span>
                      )}
                      {Number.isFinite(m.latencyMs) && (
                        <span className="dsh-fleet-num dsh-fleet-cfg-machine-lat">{Math.round(m.latencyMs)}ms</span>
                      )}
                    </div>
                    <div className="dsh-fleet-cfg-machine-sub dsh-fleet-num">
                      <span>{machineStatusText(m)}</span>
                      {m.fleetEnabled && (
                        <>
                          <span>·</span>
                          <span>面板 {m.paneCount ?? 0}</span>
                          <span>·</span>
                          <span>活跃 {m.activeCount ?? 0}</span>
                        </>
                      )}
                      {m.lastError && (
                        <span className="dsh-fleet-cfg-machine-err">
                          <IconAlert size={11} />
                          <span>{m.lastError}</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="dsh-fleet-cfg-machine-controls">
                    <label className="dsh-fleet-cfg-switch">
                      <input
                        type="checkbox"
                        checked={Boolean(m.fleetEnabled)}
                        disabled={rowBusy}
                        onChange={(e) => handleToggleMachine(m.label, { fleetEnabled: e.target.checked })}
                      />
                      <span>接入舰队</span>
                    </label>
                    <label className="dsh-fleet-cfg-switch">
                      <input
                        type="checkbox"
                        checked={Boolean(m.readOnly)}
                        disabled={rowBusy}
                        onChange={(e) => handleToggleMachine(m.label, { readOnly: e.target.checked })}
                      />
                      <span>{m.readOnly ? <IconLock size={11} /> : <IconUnlock size={11} />} 只读保护</span>
                    </label>
                    {m.fleetEnabled && (
                      <button
                        type="button"
                        className="dsh-fleet-ghost-btn"
                        disabled={rowBusy}
                        onClick={() => handleReconnectMachine(m.label)}
                        title={`重连 ${m.label}`}
                      >
                        <IconRefresh size={12} />
                        <span>重连</span>
                      </button>
                    )}
                    {!m.discovered && (
                      <button
                        type="button"
                        className="dsh-fleet-ghost-btn dsh-fleet-more-item--danger"
                        disabled={rowBusy}
                        onClick={() => handleRemoveMachine(m.label)}
                        title={`移除自定义主机 ${m.label}`}
                        aria-label={`移除主机 ${m.label}`}
                      >
                        <IconClose size={12} />
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* 4. External Bots Summary Card */}
      <section className="dsh-fleet-cfg-card">
        <div className="dsh-fleet-cfg-card-head">
          <span className="dsh-fleet-cfg-card-title">
            <IconPlug size={14} />
            <strong>外部 Bots 接入</strong>
            <span className="dsh-fleet-pill dsh-fleet-num">{botPanes.length}</span>
          </span>
        </div>
        {botPanes.length === 0 ? (
          <p className="dsh-fleet-cfg-desc">
            当前暂无在线外部 Bot。可在 Agent 舰队主界面通过 HTTP / SDK 接入自定义 Webhook 或协作 Bot。
          </p>
        ) : (
          <div className="dsh-fleet-cfg-bot-list">
            {botPanes.map((bot) => (
              <div key={bot.id} className="dsh-fleet-cfg-bot-row">
                <AgentGlyph kind={bot.agent?.kind} isBot size={14} />
                <strong>{bot.agent?.name || bot.title || bot.id}</strong>
                <span className="dsh-fleet-pill">{bot.agent?.kind || 'bot'}</span>
                <span className="dsh-fleet-cfg-bot-status">{bot.status || 'idle'}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

function FleetPluginBadgeInner({ store }) {
  useEffect(() => { ensureFleetStyles() }, [])
  const resolvedStore = store ?? getSharedFleetStore()
  const { state, summary } = useFleetStore(resolvedStore)

  const connected = state?.health?.connected === true
  if (summary.blocked > 0) {
    return (
      <span className="dsh-fleet-plugin-badge dsh-fleet-plugin-badge--warn dsh-fleet-num">
        <span className="dsh-fleet-dot dsh-fleet-dot--blocked" />
        <span>{summary.blocked} 待审批</span>
      </span>
    )
  }
  if (summary.agents > 0) {
    return (
      <span className="dsh-fleet-plugin-badge dsh-fleet-plugin-badge--online dsh-fleet-num">
        <span className="dsh-fleet-dot dsh-fleet-dot--success" />
        <span>{summary.agents} 在线</span>
      </span>
    )
  }
  return (
    <span className="dsh-fleet-plugin-badge dsh-fleet-plugin-badge--idle dsh-fleet-num">
      <span className="dsh-fleet-dot dsh-fleet-dot--idle" />
      <span>{connected ? '0 在线' : '未连接'}</span>
    </span>
  )
}

/**
 * DSH official slot `plugins.detail.badge` component.
 * Renders only for `dsh-fleet` bundle; returns `null` for all other plugins without subscribing to the store.
 */
export function FleetPluginBadge({ subject, store = null }) {
  if (subject?.kind !== 'bundle' || subject?.pkg?.name !== 'dsh-fleet') return null
  return <FleetPluginBadgeInner store={store} />
}
