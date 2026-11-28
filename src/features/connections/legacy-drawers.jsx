import { useMemo, useState } from 'react'
import {
  IconCheck, IconCopy, IconLock, IconRefresh, IconServer, IconUnlock,
} from '../../fleet/icons.jsx'

function MachinesDrawer({
  machines = [],
  loading = false,
  onClose,
  onRefresh,
  onToggle,
  onReconnect,
  onConnectAll,
  onAdd,
  onRemove,
}) {
  const [busyKey, setBusyKey] = useState(null)
  const [addOpen, setAddOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [target, setTarget] = useState('')
  const [session, setSession] = useState('')
  const [readOnly, setReadOnly] = useState(false)
  const [formError, setFormError] = useState(null)

  const reachableIdleCount = useMemo(
    () => machines.filter((m) => m.reachable && !m.fleetEnabled).length,
    [machines],
  )

  async function runAction(key, fn) {
    setBusyKey(key)
    setFormError(null)
    try {
      const res = await fn()
      if (res && res.ok === false) {
        setFormError(res.message || res.reason || '操作失败')
      }
      return res
    } finally {
      setBusyKey(null)
    }
  }

  async function handleAddSubmit(e) {
    e.preventDefault()
    const cleanLabel = label.trim()
    const cleanTarget = target.trim()
    if (!cleanLabel || !cleanTarget) {
      setFormError('请输入主机标识 (label) 和 SSH 目标')
      return
    }
    const res = await runAction('add', () => onAdd({
      label: cleanLabel,
      target: cleanTarget,
      ...(session.trim() ? { session: session.trim() } : {}),
      readOnly,
    }))
    if (res?.ok) {
      setLabel('')
      setTarget('')
      setSession('')
      setReadOnly(false)
      setAddOpen(false)
    }
  }

  return (
    <section className="dsh-fleet-machines-drawer" aria-label="远程 Herdr 主机管理">
      <div className="dsh-fleet-bot-drawer-head">
        <span className="dsh-fleet-cfg-card-title">
          <IconServer size={14} />
          <strong>远程 Herdr 主机</strong>
          <span className="dsh-fleet-pill dsh-fleet-num">{machines.length}</span>
        </span>
        <div className="dsh-fleet-cfg-head-actions">
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            disabled={loading || busyKey === 'connect-all' || machines.length === 0}
            onClick={() => void runAction('connect-all', () => onConnectAll())}
          >
            连接全部可达{reachableIdleCount > 0 ? ` (${reachableIdleCount})` : ''}
          </button>
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            onClick={() => setAddOpen((v) => !v)}
          >
            {addOpen ? '取消添加' : '+ 添加 SSH 主机'}
          </button>
          <button
            type="button"
            className="dsh-fleet-ghost-btn"
            disabled={loading}
            onClick={() => void onRefresh({ refresh: true })}
            aria-label="刷新远程主机"
            title="刷新远程主机发现状态"
          >
            <IconRefresh size={13} />
          </button>
          <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>

      {formError && (
        <div className="dsh-fleet-bot-error" role="alert">{formError}</div>
      )}

      {addOpen && (
        <form className="dsh-fleet-cfg-add-form" onSubmit={handleAddSubmit}>
          <div className="dsh-fleet-cfg-add-grid">
            <label className="dsh-fleet-field">
              <span>主机标识 (label) *</span>
              <input
                type="text"
                className="dsh-fleet-input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="例如 gpu-box"
                disabled={busyKey === 'add'}
              />
            </label>
            <label className="dsh-fleet-field">
              <span>SSH 目标 (user@host) *</span>
              <input
                type="text"
                className="dsh-fleet-input"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder="例如 dev@gpu-box.example"
                disabled={busyKey === 'add'}
              />
            </label>
            <label className="dsh-fleet-field">
              <span>Herdr Session (可选)</span>
              <input
                type="text"
                className="dsh-fleet-input"
                value={session}
                onChange={(e) => setSession(e.target.value)}
                placeholder="default"
                disabled={busyKey === 'add'}
              />
            </label>
          </div>
          <div className="dsh-fleet-cfg-add-foot">
            <label className="dsh-fleet-spawn-check">
              <input
                type="checkbox"
                checked={readOnly}
                onChange={(e) => setReadOnly(e.target.checked)}
                disabled={busyKey === 'add'}
              />
              <span>默认开启只读保护</span>
            </label>
            <button
              type="submit"
              className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm"
              disabled={busyKey === 'add' || !label.trim() || !target.trim()}
            >
              {busyKey === 'add' ? '保存中…' : '保存主机'}
            </button>
          </div>
        </form>
      )}

      {loading && machines.length === 0 ? (
        <div className="dsh-fleet-cfg-empty">正在发现 Herdr 远程主机…</div>
      ) : machines.length === 0 ? (
        <div className="dsh-fleet-cfg-empty">
          <IconWifiOff size={14} />
          <span>暂未发现远程 Herdr 主机，可点击「+ 添加 SSH 主机」手动接入。</span>
        </div>
      ) : (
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
                    {m.transport && <span className="dsh-fleet-pill">{m.transport}</span>}
                    {Number.isFinite(m.latencyMs) && (
                      <span className="dsh-fleet-num dsh-fleet-cfg-machine-lat">{Math.round(m.latencyMs)}ms</span>
                    )}
                  </div>
                  <div className="dsh-fleet-cfg-machine-sub dsh-fleet-num">
                    <span>{machineStatusLabel(m)}</span>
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
                      onChange={(e) => void runAction(`toggle:${m.label}`, () => onToggle(m.label, { fleetEnabled: e.target.checked }))}
                    />
                    <span>接入舰队</span>
                  </label>
                  <label className="dsh-fleet-cfg-switch">
                    <input
                      type="checkbox"
                      checked={Boolean(m.readOnly)}
                      disabled={rowBusy}
                      onChange={(e) => void runAction(`toggle:${m.label}`, () => onToggle(m.label, { readOnly: e.target.checked }))}
                    />
                    <span>{m.readOnly ? <IconLock size={11} /> : <IconUnlock size={11} />} 只读</span>
                  </label>
                  {m.fleetEnabled && (
                    <button
                      type="button"
                      className="dsh-fleet-ghost-btn"
                      disabled={rowBusy}
                      onClick={() => void runAction(`reconnect:${m.label}`, () => onReconnect(m.label))}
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
                      onClick={() => void runAction(`remove:${m.label}`, () => onRemove(m.label))}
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
  )
}


function buildBotCurlSnippet(baseUrl) {
  const origin = globalThis.location?.origin || 'https://example.invalid'
  const root = `${origin}${baseUrl || '/plugin/fleet'}`
  return [
    '# 1) 注册外部 Agent Bot',
    `curl -X POST ${root}/bots/register \\`,
    '  -H \'content-type: application/json\' \\',
    '  -d \'{"id":"my-bot","name":"my-bot","kind":"webhook","summary":"就绪，等待任务"}\'',
    '',
    '# 2) 发送心跳更新状态',
    `curl -X POST ${root}/bots/heartbeat \\`,
    '  -H \'content-type: application/json\' \\',
    '  -d \'{"id":"my-bot","status":"working","summary":"正在处理任务"}\'',
  ].join('\n')
}

function BotConnectDrawer({ baseUrl, onClose, onRegister }) {
  const [botId, setBotId] = useState('')
  const [botName, setBotName] = useState('')
  const [botKind, setBotKind] = useState('webhook')
  const [botSummary, setBotSummary] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [copiedCurl, setCopiedCurl] = useState(false)
  const [formError, setFormError] = useState(null)

  const curlSnippet = useMemo(() => buildBotCurlSnippet(baseUrl), [baseUrl])

  async function handleCopySnippet() {
    try {
      await globalThis.navigator?.clipboard?.writeText(curlSnippet)
      setCopiedCurl(true)
      setTimeout(() => setCopiedCurl(false), 1800)
    } catch {
      setFormError('无法访问剪贴板，请手动复制下方 curl 命令。')
    }
  }

  async function handleSubmit(e) {
    e.preventDefault()
    const cleanId = botId.trim()
    if (!cleanId || submitting) {
      setFormError('请输入 Bot ID（例如 review-bot）')
      return
    }
    setFormError(null)
    setSubmitting(true)
    try {
      const res = await onRegister({
        id: cleanId,
        name: botName.trim() || cleanId,
        kind: botKind.trim() || 'webhook',
        summary: botSummary.trim(),
      })
      if (res?.ok) {
        setBotId('')
        setBotName('')
        setBotSummary('')
        onClose()
      } else {
        setFormError(res?.message || `接入失败：${res?.reason ?? 'unknown'}`)
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="dsh-fleet-bot-drawer" aria-label="接入外部 Agent Bot">
      <div className="dsh-fleet-bot-drawer-head">
        <strong>接入外部 Agent Bot</strong>
        <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={onClose}>
          关闭
        </button>
      </div>
      <div className="dsh-fleet-bot-drawer-grid">
        <div className="dsh-fleet-bot-snippet">
          <div className="dsh-fleet-bot-snippet-head">
            <span>HTTP 注册与心跳示例（curl）</span>
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={handleCopySnippet}>
              {copiedCurl ? <IconCheck size={12} /> : <IconCopy size={12} />}
              <span>{copiedCurl ? '已复制' : '复制 curl'}</span>
            </button>
          </div>
          <pre className="dsh-fleet-bot-pre">{curlSnippet}</pre>
        </div>

        <form className="dsh-fleet-bot-form" onSubmit={handleSubmit}>
          <div className="dsh-fleet-bot-form-row">
            <label className="dsh-fleet-field">
              <span>Bot ID *</span>
              <input
                type="text"
                className="dsh-fleet-input"
                value={botId}
                onChange={(e) => setBotId(e.target.value)}
                placeholder="例如 ops-bot"
                disabled={submitting}
              />
            </label>
            <label className="dsh-fleet-field">
              <span>名称</span>
              <input
                type="text"
                className="dsh-fleet-input"
                value={botName}
                onChange={(e) => setBotName(e.target.value)}
                placeholder="例如 ops-helper"
                disabled={submitting}
              />
            </label>
            <label className="dsh-fleet-field">
              <span>类型 (kind)</span>
              <input
                type="text"
                className="dsh-fleet-input"
                value={botKind}
                onChange={(e) => setBotKind(e.target.value)}
                placeholder="webhook / daemon / im"
                disabled={submitting}
              />
            </label>
          </div>
          <label className="dsh-fleet-field">
            <span>初始摘要 (summary)</span>
            <input
              type="text"
              className="dsh-fleet-input"
              value={botSummary}
              onChange={(e) => setBotSummary(e.target.value)}
              placeholder="例如：监听部署告警并等待指令"
              disabled={submitting}
            />
          </label>
          {formError && (
            <div className="dsh-fleet-bot-error" role="alert">{formError}</div>
          )}
          <div className="dsh-fleet-bot-form-foot">
            <span style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
              提交后立即注册为 bot:&lt;id&gt; 面板并出现在名册中
            </span>
            <button
              type="submit"
              className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm"
              disabled={submitting || !botId.trim()}
            >
              {submitting ? '接入中…' : '立即接入测试'}
            </button>
          </div>
        </form>
      </div>
    </section>
  )
}

const SEEN_STORAGE_KEY = 'dsh-fleet:seen:v1'


export { MachinesDrawer, BotConnectDrawer }
