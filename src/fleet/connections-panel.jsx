/**
 * V7 Unified Connections Hub (`ConnectionsHub`):
 * 4 clean sections reusable across Fleet main view and DSH Plugin Config page:
 *  1. 本机 Herdr Daemon (status dot, socket, version/protocol, latency, reconnect)
 *  2. 远程 Herdr SSH 主机 (discovered + custom hosts, SVG LatencySparkline, transport pill,
 *     fleetEnabled & readOnly switches, 1-click「SSH 终端」, 1-click 4-step「诊断」,
 *     「从 ~/.ssh/config 导入」,「连接全部可达」, inline「+ 添加 SSH 主机」form)
 *  3. 外部 Bots & ACP (count, status, quick summary)
 *  4. Git / CLI 工具状态 (`git` / `gh` / `glab` installed & auth status pills)
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AgentGlyph,
  IconActivity,
  IconAlert,
  IconCheck,
  IconClose,
  IconExternal,
  IconGitBranch,
  IconLink,
  IconLock,
  IconPlug,
  IconRefresh,
  IconServer,
  IconSpinner,
  IconTerminal,
  IconTrash,
  IconUnlock,
  IconWifiOff,
} from './icons.jsx'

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

function formatLastOkAge(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return '—'
  const ms = Math.max(0, Date.now() - ts)
  if (ms < 2000) return '刚刚'
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s 前`
  return `${Math.floor(ms / 60_000)}m 前`
}

/**
 * Pure zero-dependency inline SVG latency sparkline for machine `latencyHistory` (up to 12 samples).
 */
export function LatencySparkline({ samples = [], width = 58, height = 18 }) {
  const clean = (Array.isArray(samples) ? samples : []).filter((n) => Number.isFinite(n) && n >= 0).slice(-12)
  if (clean.length === 0) return null

  const min = Math.min(...clean)
  const max = Math.max(...clean)
  const avg = Math.round(clean.reduce((a, b) => a + b, 0) / clean.length)
  const span = Math.max(1, max - min)
  const padX = 2
  const padY = 2.5
  const innerW = width - padX * 2
  const innerH = height - padY * 2

  const pts = clean.map((val, idx) => {
    const x = clean.length === 1 ? width / 2 : padX + (idx / (clean.length - 1)) * innerW
    const y = clean.length === 1 ? height / 2 : padY + innerH - ((val - min) / span) * innerH
    return [Number(x.toFixed(1)), Number(y.toFixed(1))]
  })

  const latest = clean[clean.length - 1]
  const stroke = latest > 450
    ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))'
    : latest > 200
      ? 'var(--fleet-c-blocked)'
      : 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))'

  const polyPoints = pts.map(([x, y]) => `${x},${y}`).join(' ')
  const lastPt = pts[pts.length - 1]

  return (
    <span
      className="dsh-fleet-conn-sparkline"
      title={`延迟趋势（近 ${clean.length} 次）：最小 ${Math.round(min)}ms / 平均 ${avg}ms / 最大 ${Math.round(max)}ms`}
      style={{ display: 'inline-flex', alignItems: 'center', verticalAlign: 'middle' }}
    >
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        {pts.length >= 2 && (
          <polyline
            fill="none"
            stroke={stroke}
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={polyPoints}
          />
        )}
        <circle cx={lastPt[0]} cy={lastPt[1]} r="2" fill={stroke} />
      </svg>
    </span>
  )
}

export function ConnectionsHub({
  state = null,
  machines = null,
  bots = null,
  cicdTools = null,
  transport = null,
  baseUrl = '',
  onRefreshMachines = null,
  onOpenSshTerminal = null,
  onOpenFleet = null,
  compact = false,
}) {
  const apiOrigin = useMemo(
    () => (baseUrl || (transport?.baseUrl ?? '')).replace(/\/plugin\/fleet\/?$/, '').replace(/\/+$/, ''),
    [baseUrl, transport?.baseUrl],
  )

  const [localMachines, setLocalMachines] = useState(() => (Array.isArray(machines) ? machines : []))
  const [machinesLoading, setMachinesLoading] = useState(false)
  const [machinesError, setMachinesError] = useState(null)
  const [busyKey, setBusyKey] = useState(null)
  const [feedback, setFeedback] = useState(null) // { tone, text }

  // Add SSH Host form
  const [addOpen, setAddOpen] = useState(false)
  const [newLabel, setNewLabel] = useState('')
  const [newTarget, setNewTarget] = useState('')
  const [newSession, setNewSession] = useState('')
  const [newReadOnly, setNewReadOnly] = useState(false)

  // ~/.ssh/config Import drawer
  const [sshImportOpen, setSshImportOpen] = useState(false)
  const [sshConfigLoading, setSshConfigLoading] = useState(false)
  const [sshConfigError, setSshConfigError] = useState(null)
  const [sshConfigHosts, setSshConfigHosts] = useState([])
  const [selectedImportLabels, setSelectedImportLabels] = useState(() => new Set())
  const [importReadOnly, setImportReadOnly] = useState(true)

  // 4-step Diagnostics cache per machine label
  const [diagByLabel, setDiagByLabel] = useState(() => new Map())

  // CI/CD Toolchain status
  const [localTools, setLocalTools] = useState(cicdTools)
  const [toolsLoading, setToolsLoading] = useState(false)

  useEffect(() => {
    if (Array.isArray(machines)) {
      setLocalMachines(machines)
    }
  }, [machines])

  useEffect(() => {
    if (cicdTools) setLocalTools(cicdTools)
  }, [cicdTools])

  const loadMachines = useCallback(async (refresh = false) => {
    setMachinesLoading(true)
    setMachinesError(null)
    try {
      if (typeof onRefreshMachines === 'function') {
        const res = await onRefreshMachines({ refresh })
        if (Array.isArray(res)) setLocalMachines(res)
        else if (Array.isArray(res?.machines)) setLocalMachines(res.machines)
        return
      }
      const res = typeof transport?.getMachines === 'function'
        ? await transport.getMachines({ refresh })
        : typeof transport?.listMachines === 'function'
          ? await transport.listMachines({ refresh })
          : await requestJson(`${apiOrigin}/plugin/fleet/machines${refresh ? '?refresh=1' : ''}`)
      if (res?.ok && Array.isArray(res.machines)) {
        setLocalMachines(res.machines)
      } else {
        setMachinesError(res?.message || '无法加载远程 Herdr 主机列表')
      }
    } finally {
      setMachinesLoading(false)
    }
  }, [onRefreshMachines, transport, apiOrigin])

  const loadCiTools = useCallback(async () => {
    setToolsLoading(true)
    try {
      const res = await requestJson(`${apiOrigin}/plugin/fleet/cicd/tools`)
      if (res?.ok) {
        setLocalTools(res.tools ?? res)
      }
    } finally {
      setToolsLoading(false)
    }
  }, [apiOrigin])

  useEffect(() => {
    if (!Array.isArray(machines)) {
      void loadMachines(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiOrigin])

  useEffect(() => {
    if (!cicdTools) {
      void loadCiTools()
    }
  }, [cicdTools, loadCiTools])

  const botList = useMemo(() => {
    if (Array.isArray(bots)) return bots
    return (state?.panes ?? []).filter((p) => p && (String(p.id || '').startsWith('bot:') || p.agent?.kind === 'acp'))
  }, [bots, state?.panes])

  const connectedRemoteCount = useMemo(
    () => localMachines.filter((m) => m.fleetEnabled && m.status === 'connected').length,
    [localMachines],
  )

  const reachableIdleCount = useMemo(
    () => localMachines.filter((m) => m.reachable && !m.fleetEnabled).length,
    [localMachines],
  )

  async function handleReconnectLocal() {
    setBusyKey('local-reconnect')
    setFeedback(null)
    try {
      if (typeof transport?.reconnect === 'function') {
        await transport.reconnect()
        setFeedback({ tone: 'success', text: '已触发本机 Herdr Daemon 重连' })
      } else {
        await requestJson(`${apiOrigin}/plugin/fleet/state`)
        setFeedback({ tone: 'info', text: '已重新探测本机 Herdr Daemon 状态' })
      }
    } finally {
      setBusyKey(null)
    }
  }

  async function handleToggleMachine(label, patch) {
    setBusyKey(`toggle:${label}`)
    setFeedback(null)
    try {
      const res = typeof transport?.toggleMachine === 'function'
        ? await transport.toggleMachine(label, patch)
        : await requestJson(`${apiOrigin}/plugin/fleet/machines/toggle`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ label, ...patch }),
        })
      if (res?.ok) {
        if (Array.isArray(res.machines)) setLocalMachines(res.machines)
        await loadMachines(false)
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
        : await requestJson(`${apiOrigin}/plugin/fleet/machines/reconnect`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ label }),
        })
      if (res?.ok) {
        setFeedback({ tone: 'success', text: `已触发重连主机 ${label}` })
        if (Array.isArray(res.machines)) setLocalMachines(res.machines)
        await loadMachines(false)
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
        : await requestJson(`${apiOrigin}/plugin/fleet/machines/connect-all`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
      if (res?.ok) {
        setFeedback({ tone: 'success', text: '已连接全部可达的远程 Herdr 主机' })
        if (Array.isArray(res.machines)) setLocalMachines(res.machines)
        await loadMachines(false)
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
        : await requestJson(`${apiOrigin}/plugin/fleet/machines/add`, {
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
        if (Array.isArray(res.machines)) setLocalMachines(res.machines)
        await loadMachines(false)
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
        : await requestJson(`${apiOrigin}/plugin/fleet/machines/remove`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ label }),
        })
      if (res?.ok) {
        setFeedback({ tone: 'info', text: `已移除自定义主机 ${label}` })
        if (Array.isArray(res.machines)) setLocalMachines(res.machines)
        await loadMachines(false)
      } else {
        setFeedback({ tone: 'error', text: res?.message || `移除主机 ${label} 失败` })
      }
    } finally {
      setBusyKey(null)
    }
  }

  async function handleDiagnoseMachine(label) {
    setBusyKey(`diagnose:${label}`)
    setDiagByLabel((prev) => new Map(prev).set(label, { loading: true, error: null, result: null }))
    try {
      const res = await requestJson(`${apiOrigin}/plugin/fleet/machines/diagnose`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label }),
      })
      if (res?.ok || Array.isArray(res?.steps)) {
        setDiagByLabel((prev) => new Map(prev).set(label, { loading: false, error: null, result: res }))
      } else {
        setDiagByLabel((prev) => new Map(prev).set(label, { loading: false, error: res?.message || '诊断失败', result: null }))
      }
    } finally {
      setBusyKey(null)
    }
  }

  async function handleOpenSshImport() {
    if (sshImportOpen) {
      setSshImportOpen(false)
      return
    }
    setSshImportOpen(true)
    setSshConfigLoading(true)
    setSshConfigError(null)
    try {
      const res = await requestJson(`${apiOrigin}/plugin/fleet/machines/ssh-config`)
      const hosts = Array.isArray(res?.hosts) ? res.hosts : []
      if (res?.ok) {
        setSshConfigHosts(hosts)
        setSelectedImportLabels(new Set())
      } else {
        setSshConfigError(res?.message || '无法读取 ~/.ssh/config')
      }
    } finally {
      setSshConfigLoading(false)
    }
  }

  async function handleImportSelectedHosts() {
    const targets = sshConfigHosts.filter((h) => selectedImportLabels.has(h.label) && !h.alreadyManaged)
    if (targets.length === 0) return
    setBusyKey('ssh-import')
    let addedCount = 0
    const failed = []
    try {
      for (const h of targets) {
        const body = { label: h.label, target: h.target || h.label, readOnly: importReadOnly }
        const res = typeof transport?.addMachine === 'function'
          ? await transport.addMachine(body)
          : await requestJson(`${apiOrigin}/plugin/fleet/machines/add`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
        if (res?.ok) addedCount += 1
        else failed.push(`${h.label}: ${res?.message || '失败'}`)
      }
      if (addedCount > 0) {
        setFeedback({
          tone: failed.length > 0 ? 'info' : 'success',
          text: `已导入 ${addedCount} 台 SSH 主机${failed.length > 0 ? `（${failed.length} 台失败）` : ''}`,
        })
        setSshImportOpen(false)
        await loadMachines(false)
      } else if (failed.length > 0) {
        setFeedback({ tone: 'error', text: `导入失败：${failed[0]}` })
      }
    } finally {
      setBusyKey(null)
    }
  }

  const health = state?.health ?? {}
  const localConnected = health.connected === true
  const localPanesCount = (state?.panes ?? []).filter((p) => !p.isRemote && !String(p.id || '').startsWith('bot:')).length

  const toolEntries = useMemo(() => {
    const raw = localTools && typeof localTools === 'object' ? localTools : {}
    return [
      { id: 'git', label: 'Git', info: raw.git ?? null },
      { id: 'gh', label: 'GitHub CLI (gh)', info: raw.gh ?? null },
      { id: 'glab', label: 'GitLab CLI (glab)', info: raw.glab ?? null },
    ]
  }, [localTools])

  return (
    <div
      className={`dsh-fleet-conn-hub ${compact ? 'dsh-fleet-conn-hub--compact' : ''}`}
      style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}
    >
      {/* Feedback banner */}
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

      {/* ================================================================== 1. Local Herdr Daemon */}
      <section className="dsh-fleet-cfg-card dsh-fleet-conn-card" aria-label="本机 Herdr Daemon">
        <div className="dsh-fleet-cfg-card-head">
          <span className="dsh-fleet-cfg-card-title">
            <span className={`dsh-fleet-dot ${localConnected ? 'dsh-fleet-dot--success' : 'dsh-fleet-dot--idle'}`} />
            <strong>本机 Herdr Daemon</strong>
            <span className="dsh-fleet-pill">{localConnected ? '已连接' : '未连接'}</span>
            {health.version && (
              <span className="dsh-fleet-pill dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 10.5 }}>
                v{health.version}{health.protocol ? ` · p${health.protocol}` : ''}
              </span>
            )}
          </span>
          <div className="dsh-fleet-cfg-head-actions">
            {!compact && typeof onOpenFleet === 'function' && (
              <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => onOpenFleet()}>
                <IconExternal size={12} />
                <span>打开舰队</span>
              </button>
            )}
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              disabled={busyKey === 'local-reconnect'}
              onClick={() => void handleReconnectLocal()}
            >
              {busyKey === 'local-reconnect' ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconRefresh size={12} />}
              <span>重新连接</span>
            </button>
          </div>
        </div>

        <div className="dsh-fleet-conn-local-meta dsh-fleet-num" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--fleet-text-2)' }}>
          <span style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11, color: 'var(--fleet-text-3)' }}>
            Socket: {health.socket || '默认路径'}
          </span>
          <span>·</span>
          <span>最近心跳: {formatLastOkAge(health.lastOkAt)}</span>
          <span>·</span>
          <span>本机面板 {localPanesCount}</span>
          {Number.isFinite(health.latencyMs) && (
            <>
              <span>·</span>
              <span>延迟 {Math.round(health.latencyMs)}ms</span>
            </>
          )}
          {health.error && (
            <span className="dsh-fleet-cfg-machine-err">
              <IconAlert size={11} />
              <span>{health.error}</span>
            </span>
          )}
        </div>
      </section>

      {/* ================================================================== 2. Remote Herdr SSH Hosts */}
      <section className="dsh-fleet-cfg-card dsh-fleet-conn-card" aria-label="远程 Herdr SSH 主机">
        <div className="dsh-fleet-cfg-card-head">
          <span className="dsh-fleet-cfg-card-title">
            <IconServer size={14} />
            <strong>远程 Herdr SSH 主机</strong>
            <span className="dsh-fleet-pill dsh-fleet-num">
              {connectedRemoteCount}/{localMachines.length} 已接入
            </span>
          </span>
          <div className="dsh-fleet-cfg-head-actions">
            <button
              type="button"
              className={`dsh-fleet-btn dsh-fleet-btn--sm ${sshImportOpen ? 'dsh-fleet-ghost-btn--active' : ''}`}
              onClick={() => void handleOpenSshImport()}
            >
              <IconLink size={12} />
              <span>从 ~/.ssh/config 导入</span>
            </button>
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              disabled={machinesLoading || busyKey === 'connect-all' || localMachines.length === 0}
              onClick={() => void handleConnectAll()}
              title="连接全部可达且尚未接入的主机"
            >
              <span>连接全部可达{reachableIdleCount > 0 ? ` (${reachableIdleCount})` : ''}</span>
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
              onClick={() => void loadMachines(true)}
              aria-label="刷新远程主机状态"
              title="刷新主机发现与延迟状态"
            >
              <IconRefresh size={13} />
            </button>
          </div>
        </div>

        {/* ~/.ssh/config Import Checklist Panel */}
        {sshImportOpen && (
          <div
            className="dsh-fleet-conn-ssh-import"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: '10px 12px',
              borderRadius: 10,
              border: '0.5px solid var(--fleet-border-strong)',
              background: 'var(--fleet-bg-elev)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <strong style={{ fontSize: 12.5 }}>从本机 ~/.ssh/config 选择主机导入</strong>
              <button type="button" className="dsh-fleet-ghost-btn" onClick={() => setSshImportOpen(false)} aria-label="关闭导入面板">
                <IconClose size={12} />
              </button>
            </div>
            {sshConfigLoading && (
              <div style={{ fontSize: 12, color: 'var(--fleet-text-3)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <IconSpinner size={12} className="dsh-fleet-spin" />
                <span>正在解析 ~/.ssh/config…</span>
              </div>
            )}
            {sshConfigError && (
              <div style={{ fontSize: 12, color: 'var(--fleet-c-error)' }}>{sshConfigError}</div>
            )}
            {!sshConfigLoading && !sshConfigError && sshConfigHosts.length === 0 && (
              <div style={{ fontSize: 12, color: 'var(--fleet-text-3)' }}>
                未在 ~/.ssh/config 中发现可导入的非通配符 Host 条目。
              </div>
            )}
            {!sshConfigLoading && sshConfigHosts.length > 0 && (
              <>
                <div className="dsh-fleet-conn-ssh-list" style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 190, overflowY: 'auto' }}>
                  {sshConfigHosts.map((h) => {
                    const checked = selectedImportLabels.has(h.label)
                    return (
                      <label
                        key={h.label}
                        className="dsh-fleet-conn-ssh-row"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '6px 8px',
                          borderRadius: 7,
                          border: '0.5px solid var(--fleet-border)',
                          background: 'var(--fleet-bg)',
                          fontSize: 12,
                          opacity: h.alreadyManaged ? 0.65 : 1,
                          cursor: h.alreadyManaged ? 'default' : 'pointer',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                          <input
                            type="checkbox"
                            disabled={h.alreadyManaged}
                            checked={h.alreadyManaged || checked}
                            onChange={(e) => {
                              setSelectedImportLabels((prev) => {
                                const next = new Set(prev)
                                if (e.target.checked) next.add(h.label)
                                else next.delete(h.label)
                                return next
                              })
                            }}
                          />
                          <strong>{h.label}</strong>
                          <span style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11, color: 'var(--fleet-text-3)' }}>
                            {h.target || `${h.user ? `${h.user}@` : ''}${h.hostName || h.label}`}{h.port ? `:${h.port}` : ''}
                          </span>
                        </span>
                        {h.alreadyManaged && (
                          <span className="dsh-fleet-pill" style={{ fontSize: 10.5 }}>已管理</span>
                        )}
                      </label>
                    )
                  })}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <label className="dsh-fleet-cfg-switch">
                    <input
                      type="checkbox"
                      checked={importReadOnly}
                      onChange={(e) => setImportReadOnly(e.target.checked)}
                    />
                    <span>导入后默认开启只读保护</span>
                  </label>
                  <button
                    type="button"
                    className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--primary"
                    disabled={busyKey === 'ssh-import' || selectedImportLabels.size === 0}
                    onClick={() => void handleImportSelectedHosts()}
                  >
                    {busyKey === 'ssh-import' ? '正在导入…' : `导入已选主机 (${selectedImportLabels.size})`}
                  </button>
                </div>
              </>
            )}
          </div>
        )}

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

        {!machinesError && machinesLoading && localMachines.length === 0 && (
          <div className="dsh-fleet-cfg-empty">
            <span>正在发现 Herdr 远程主机…</span>
          </div>
        )}

        {!machinesError && !machinesLoading && localMachines.length === 0 && (
          <div className="dsh-fleet-cfg-empty">
            <span>暂未发现已保存的 Herdr 远程主机，可点击「从 ~/.ssh/config 导入」或「+ 添加 SSH 主机」接入。</span>
          </div>
        )}

        {localMachines.length > 0 && (
          <div className="dsh-fleet-cfg-machine-list">
            {localMachines.map((m) => {
              const rowBusy = busyKey === `toggle:${m.label}`
                || busyKey === `reconnect:${m.label}`
                || busyKey === `remove:${m.label}`
              const diagBusy = busyKey === `diagnose:${m.label}`
              const diag = diagByLabel.get(m.label)
              const historySamples = Array.isArray(m.latencyHistory) && m.latencyHistory.length > 0
                ? m.latencyHistory
                : (Number.isFinite(m.latencyMs) ? [m.latencyMs] : [])

              return (
                <div key={m.label} className="dsh-fleet-conn-machine-wrap" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div className="dsh-fleet-cfg-machine-row dsh-fleet-conn-machine-row">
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
                        <LatencySparkline samples={historySamples} />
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
                          onChange={(e) => void handleToggleMachine(m.label, { fleetEnabled: e.target.checked })}
                        />
                        <span>接入舰队</span>
                      </label>
                      <label className="dsh-fleet-cfg-switch">
                        <input
                          type="checkbox"
                          checked={Boolean(m.readOnly)}
                          disabled={rowBusy}
                          onChange={(e) => void handleToggleMachine(m.label, { readOnly: e.target.checked })}
                        />
                        <span>{m.readOnly ? <IconLock size={11} /> : <IconUnlock size={11} />} 只读</span>
                      </label>

                      {typeof onOpenSshTerminal === 'function' && (
                        <button
                          type="button"
                          className="dsh-fleet-btn dsh-fleet-btn--sm"
                          disabled={Boolean(m.readOnly)}
                          title={m.readOnly ? '主机已开启只读保护，关闭只读开关后可开启 SSH 交互终端' : `打开 ${m.label} 的 SSH 远程交互终端`}
                          onClick={() => onOpenSshTerminal(m)}
                        >
                          <IconTerminal size={12} />
                          <span>SSH 终端</span>
                        </button>
                      )}

                      <button
                        type="button"
                        className="dsh-fleet-ghost-btn"
                        disabled={diagBusy}
                        onClick={() => void handleDiagnoseMachine(m.label)}
                        title={`对 ${m.label} 执行 4 步连通与 Herdr 诊断`}
                      >
                        {diagBusy ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconActivity size={12} />}
                        <span>诊断</span>
                      </button>

                      {m.fleetEnabled && (
                        <button
                          type="button"
                          className="dsh-fleet-ghost-btn"
                          disabled={rowBusy}
                          onClick={() => void handleReconnectMachine(m.label)}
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
                          onClick={() => void handleRemoveMachine(m.label)}
                          title={`移除自定义主机 ${m.label}`}
                          aria-label={`移除主机 ${m.label}`}
                        >
                          <IconTrash size={12} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 4-Step Machine Diagnostics Result Panel */}
                  {diag && (
                    <div
                      className="dsh-fleet-conn-diag"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        padding: '9px 11px',
                        borderRadius: 8,
                        border: '0.5px solid var(--fleet-border)',
                        background: 'var(--fleet-bg-elev)',
                        fontSize: 12,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 580 }}>
                          <IconActivity size={12} />
                          <span>主机 {m.label} 分步连接诊断</span>
                          {diag.result && Number.isFinite(diag.result.durationMs) && (
                            <span className="dsh-fleet-num" style={{ fontSize: 11, color: 'var(--fleet-text-3)', fontWeight: 400 }}>
                              总耗时 {Math.round(diag.result.durationMs)}ms
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          className="dsh-fleet-ghost-btn"
                          onClick={() => setDiagByLabel((prev) => {
                            const next = new Map(prev)
                            next.delete(m.label)
                            return next
                          })}
                          aria-label="收起诊断结果"
                        >
                          <IconClose size={11} />
                        </button>
                      </div>

                      {diag.loading && (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--fleet-text-3)' }}>
                          <IconSpinner size={12} className="dsh-fleet-spin" />
                          <span>正在依次检测 SSH 连通性、免密鉴权、远端 Herdr 与快照延迟…</span>
                        </div>
                      )}

                      {diag.error && (
                        <div style={{ color: 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))' }}>{diag.error}</div>
                      )}

                      {Array.isArray(diag.result?.steps) && (
                        <div className="dsh-fleet-conn-diag-steps" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {diag.result.steps.map((st, idx) => {
                            const pass = st.status === 'pass'
                            const fail = st.status === 'fail'
                            const color = pass
                              ? 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))'
                              : fail
                                ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))'
                                : 'var(--fleet-text-3)'
                            return (
                              <div
                                key={st.id || idx}
                                className={`dsh-fleet-conn-diag-step dsh-fleet-conn-diag-step--${st.status || 'skip'}`}
                                style={{
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 2,
                                  padding: '5px 8px',
                                  borderRadius: 6,
                                  background: 'var(--fleet-bg)',
                                  border: '0.5px solid var(--fleet-border)',
                                }}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                    <span style={{ color, display: 'inline-flex' }}>
                                      {pass ? <IconCheck size={12} /> : fail ? <IconAlert size={12} /> : <span className="dsh-fleet-dot dsh-fleet-dot--idle" />}
                                    </span>
                                    <strong style={{ fontWeight: 540 }}>{idx + 1}. {st.label || st.id}</strong>
                                    {st.detail && <span style={{ color: 'var(--fleet-text-2)', fontSize: 11.5 }}>{st.detail}</span>}
                                  </span>
                                  {Number.isFinite(st.durationMs) && (
                                    <span className="dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11, color: 'var(--fleet-text-3)' }}>
                                      {Math.round(st.durationMs)}ms
                                    </span>
                                  )}
                                </div>
                                {st.hint && (
                                  <div style={{ fontSize: 11, color: 'var(--fleet-c-blocked)', paddingLeft: 18 }}>
                                    排查建议：{st.hint}
                                  </div>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* ================================================================== 3. External Bots & ACP */}
      <section className="dsh-fleet-cfg-card dsh-fleet-conn-card" aria-label="外部 Bots 与 ACP 代理">
        <div className="dsh-fleet-cfg-card-head">
          <span className="dsh-fleet-cfg-card-title">
            <IconPlug size={14} />
            <strong>外部 Bots & ACP</strong>
            <span className="dsh-fleet-pill dsh-fleet-num">{botList.length}</span>
          </span>
        </div>
        {botList.length === 0 ? (
          <p className="dsh-fleet-cfg-desc">
            当前暂无在线外部 Bot 或 ACP 会话。可在 Agent 舰队主界面通过 HTTP / SDK / ACP 接入自定义协作代理。
          </p>
        ) : (
          <div className="dsh-fleet-cfg-bot-list">
            {botList.map((bot) => (
              <div key={bot.id} className="dsh-fleet-cfg-bot-row">
                <AgentGlyph kind={bot.agent?.kind} isBot={String(bot.id || '').startsWith('bot:')} size={14} />
                <strong>{bot.agent?.name || bot.sessionTitle || bot.title || bot.id}</strong>
                <span className="dsh-fleet-pill">{bot.agent?.kind || 'bot'}</span>
                {bot.summary && (
                  <span style={{ fontSize: 11.5, color: 'var(--fleet-text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 auto' }}>
                    {bot.summary}
                  </span>
                )}
                <span className="dsh-fleet-cfg-bot-status">{bot.status || 'idle'}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ================================================================== 4. Git & CLI Toolchain Status */}
      <section className="dsh-fleet-cfg-card dsh-fleet-conn-card" aria-label="Git 与 CLI 工具状态">
        <div className="dsh-fleet-cfg-card-head">
          <span className="dsh-fleet-cfg-card-title">
            <IconGitBranch size={14} />
            <strong>Git 与 CLI 工具状态</strong>
          </span>
          <button
            type="button"
            className="dsh-fleet-ghost-btn"
            disabled={toolsLoading}
            onClick={() => void loadCiTools()}
            title="重新检测本机 git / gh / glab 工具状态"
          >
            <IconRefresh size={12} />
            <span>{toolsLoading ? '检测中…' : '重新检测'}</span>
          </button>
        </div>

        <div
          className="dsh-fleet-conn-tools-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
            gap: 8,
          }}
        >
          {toolEntries.map(({ id, label, info }) => {
            const installed = info?.installed === true || info?.available === true
            const authOk = info?.authOk === true || info?.authenticated === true
            const needsAuth = id === 'gh' || id === 'glab'
            return (
              <div
                key={id}
                className="dsh-fleet-conn-tool-card"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  padding: '8px 10px',
                  borderRadius: 9,
                  border: '0.5px solid var(--fleet-border)',
                  background: 'var(--fleet-bg)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <strong style={{ fontSize: 12 }}>{label}</strong>
                  <span
                    className="dsh-fleet-pill"
                    style={{
                      fontSize: 10.5,
                      color: info === null
                        ? 'var(--fleet-text-3)'
                        : installed
                          ? 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))'
                          : 'var(--fleet-text-3)',
                    }}
                  >
                    {info === null ? '未探测' : installed ? '已安装' : '未安装'}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 11, color: 'var(--fleet-text-2)' }}>
                  <span style={{ fontFamily: 'var(--fleet-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {info?.version || '—'}
                  </span>
                  {needsAuth && installed && (
                    <span
                      className="dsh-fleet-pill"
                      style={{
                        fontSize: 10.5,
                        color: authOk
                          ? 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))'
                          : 'var(--fleet-c-blocked)',
                      }}
                    >
                      {authOk ? (info?.user ? `已鉴权 · ${info.user}` : '已鉴权') : '未登录'}
                    </span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </section>
    </div>
  )
}
