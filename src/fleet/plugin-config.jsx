/**
 * Official DSH Plugin Center Slot UI for `dsh-fleet`:
 *  - `FleetPluginConfig` (`plugins.bundle.config`, key `'dsh-fleet'`):
 *      1. Quick Launch bar (online agents, bots, remote hosts + `打开 Agent 舰队`)
 *      2. Write Policy & Safety card (read-only / dsh-only / all + approval & expectRevision guard)
 *      3. Unified `<ConnectionsHub />` (Local Herdr Daemon, Remote SSH hosts with sparklines /
 *         SSH terminal / 4-step diagnostics / `~/.ssh/config` import, Bots & ACP, CI/CD toolchain)
 *  - `FleetPluginBadge` (`plugins.detail.badge`):
 *      Crisp subtle live status badge shown exclusively on the `dsh-fleet` bundle detail header.
 */
import { useEffect, useMemo, useState } from 'react'
import { useResource } from '../state/hooks.js'
import { connectionClient, unwrapItems } from '../features/connections/api.js'
import { ConnectionsHub } from './connections-panel.jsx'
import {
  AgentGlyph,
  IconCheck,
  IconClose,
  IconExternal,
  IconLock,
  IconSliders,
} from './icons.jsx'
import { getSharedFleetStore, useFleetStore } from './store-client.js'
import { ensureFleetStyles } from './styles.js'

const POLICY_OPTIONS = [
  { value: 'read-only', label: '只读模式 (read-only)', desc: '所有面板仅查看，禁用所有写入、审批和终端输入。' },
  { value: 'dsh-only', label: '仅 DSH 派活可写 (dsh-only)', desc: '仅允许操作由 DSH 发起的 Agent，外部终端保持只读保护。' },
  { value: 'all', label: '全部可写 (all)', desc: '允许向所有已发现 Agent 发送指令、审批与交互（普通 Shell 始终只读）。' },
]

/**
 * DSH official slot `plugins.bundle.config` component (key `'dsh-fleet'`).
 */
export function FleetPluginConfig({
  view = null,
  form = null,
  transport = null,
  onOpenFleet = null,
  onOpenSshTerminal = null,
  baseUrl = '',
}) {
  useEffect(() => { ensureFleetStyles() }, [])

  const { state, summary } = useFleetStore()
  const client = useMemo(() => connectionClient({ transport, baseUrl }), [transport, baseUrl])
  const [policyBusy, setPolicyBusy] = useState(false)
  const [feedback, setFeedback] = useState(null)

  const machineResource = useResource(() => client.machines.getMachines({ refresh: false }), { refreshMs: 5000, initialData: null })
  const machines = unwrapItems(machineResource.data, ['machines'])

  const livePolicy = form?.values?.writePolicy
    ?? form?.value?.writePolicy
    ?? state?.policy?.write
    ?? 'dsh-only'

  const botPanes = useMemo(
    () => (state?.panes ?? []).filter((p) => p && (String(p.id || '').startsWith('bot:') || p.agent?.kind === 'acp')),
    [state?.panes],
  )

  const connectedRemoteCount = useMemo(
    () => machines.filter((m) => m.fleetEnabled && m.status === 'connected').length,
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
        : await client.policy.setPolicy(nextPolicy)
      if (res?.ok) {
        setFeedback({ tone: 'success', text: `写策略已更新为 ${nextPolicy}` })
      } else {
        setFeedback({ tone: 'error', text: res?.message || '更新写策略失败' })
      }
    } finally {
      setPolicyBusy(false)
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
            <span>外部 Bot / ACP {botPanes.length}</span>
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

      {/* Inline Policy Feedback */}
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
            onChange={(e) => void handlePolicyChange(e.target.value)}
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
            <span>高危操作（重启 / 关闭 / 丢弃修改 / CI 重跑）强制二次确认，单机只读锁隔离 SSH 交互终端</span>
          </span>
        </div>
      </section>

      {/* 3. Unified Connections Hub (Local Herdr, Remote SSH + Sparklines + Diagnostics + ~/.ssh/config Import, Bots/ACP, CI/CD Tools) */}
      <ConnectionsHub
        state={state}
        machines={machines}
        bots={botPanes}
        transport={transport}
        baseUrl={apiBase}
        onRefreshMachines={() => machineResource.refresh()}
        onOpenSshTerminal={onOpenSshTerminal}
        onOpenFleet={onOpenFleet}
        compact
      />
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
