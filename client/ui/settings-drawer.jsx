/**
 * Lightweight right-hand Settings Drawer inside the "外部 Agent" panel.
 * Manages:
 * - Write policy (`read-only` / `dsh-only` / `all`)
 * - SSH remote Herdr hosts (plus 1-click adopt from `herdr machine list`)
 * - Custom ACP engine commands
 *
 * Uses pill buttons & clean inputs (no native select controls, solid elevation).
 */
import React, { useEffect, useState } from 'react'
import { IconClose } from './primitives.jsx'

const POLICIES = [
  { id: 'read-only', label: '只读观察', desc: '仅查看对话、终端与 Diff，禁止发送指令' },
  { id: 'dsh-only', label: '仅限 DSH', desc: '允许在 DSH 界面内发送指令与审批' },
  { id: 'all', label: '全部放行', desc: '允许界面与扩展控制写入' },
]

export function SettingsDrawer({ open, onClose, sdk, onConfigSaved }) {
  const [config, setConfig] = useState(null)
  const [discovered, setDiscovered] = useState([])
  const [integrations, setIntegrations] = useState([])
  const [installingId, setInstallingId] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  const [sshLabel, setSshLabel] = useState('')
  const [sshHost, setSshHost] = useState('')
  const [sshUser, setSshUser] = useState('')

  const [acpLabel, setAcpLabel] = useState('')
  const [acpCmd, setAcpCmd] = useState('')
  const [acpArgs, setAcpArgs] = useState('')

  useEffect(() => {
    if (!open) return
    setError(null)
    sdk.getConfig()
      .then((res) => {
        setConfig(res?.config || { writePolicy: 'dsh-only', experimentalInPlaceSwitch: true, sshHosts: [], customAcp: [] })
        setDiscovered(Array.isArray(res?.discoveredMachines) ? res.discoveredMachines : [])
      })
      .catch((err) => setError(String(err?.message ?? err)))
    sdk.getHerdrIntegrations?.()
      .then((res) => setIntegrations(Array.isArray(res?.integrations) ? res.integrations : []))
      .catch(() => setIntegrations([]))
  }, [open, sdk])

  useEffect(() => {
    if (!open) return
    const onKey = (ev) => { if (ev.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  async function handleInstallIntegration(id) {
    if (installingId) return
    setInstallingId(id)
    setError(null)
    try {
      const res = await sdk.installHerdrIntegration(id)
      if (Array.isArray(res?.integrations)) setIntegrations(res.integrations)
    } catch (err) {
      setError(`安装 ${id} 集成失败：${String(err?.message ?? err)}`)
    } finally {
      setInstallingId(null)
    }
  }

  async function savePatch(patch) {
    setSaving(true)
    setError(null)
    try {
      const res = await sdk.updateConfig(patch)
      if (res?.config) {
        setConfig(res.config)
        onConfigSaved?.(res)
      }
    } catch (err) {
      setError(String(err?.message ?? err))
    } finally {
      setSaving(false)
    }
  }

  function handleAddSsh(e) {
    e.preventDefault()
    if (!sshHost.trim() || !config) return
    const nextHost = {
      id: (sshLabel || sshHost).trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '-'),
      label: (sshLabel || sshHost).trim(),
      host: sshHost.trim(),
      ...(sshUser.trim() ? { user: sshUser.trim() } : {}),
      enabled: true,
    }
    const sshHosts = [...(config.sshHosts || []).filter((h) => h.id !== nextHost.id), nextHost]
    setSshLabel('')
    setSshHost('')
    setSshUser('')
    void savePatch({ sshHosts })
  }

  function handleAdoptDiscovered(m) {
    if (!config) return
    const sshHosts = [
      ...(config.sshHosts || []).filter((h) => h.id !== m.id),
      { id: m.id, label: m.label, host: m.host, ...(m.user ? { user: m.user } : {}), enabled: true },
    ]
    void savePatch({ sshHosts })
  }

  function handleToggleSsh(id) {
    if (!config) return
    const sshHosts = (config.sshHosts || []).map((h) => (h.id === id ? { ...h, enabled: h.enabled === false } : h))
    void savePatch({ sshHosts })
  }

  function handleRemoveSsh(id) {
    if (!config) return
    const sshHosts = (config.sshHosts || []).filter((h) => h.id !== id)
    void savePatch({ sshHosts })
  }

  function handleAddAcp(e) {
    e.preventDefault()
    if (!acpCmd.trim() || !config) return
    const label = (acpLabel || acpCmd.split('/').pop() || 'Custom ACP').trim()
    const id = label.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 32) || `acp-${Date.now()}`
    const args = acpArgs.trim() ? acpArgs.trim().split(/\s+/) : []
    const customAcp = [...(config.customAcp || []).filter((a) => a.id !== id), { id, label, command: acpCmd.trim(), args }]
    setAcpLabel('')
    setAcpCmd('')
    setAcpArgs('')
    void savePatch({ customAcp })
  }

  function handleRemoveAcp(id) {
    if (!config) return
    const customAcp = (config.customAcp || []).filter((a) => a.id !== id)
    void savePatch({ customAcp })
  }

  const configuredIds = new Set((config?.sshHosts || []).map((h) => h.id))
  const unaddedMachines = discovered.filter((m) => !configuredIds.has(m.id))

  return (
    <div
      className="df-drawer-backdrop"
      role="presentation"
      onMouseDown={(ev) => {
        if (ev.target === ev.currentTarget) onClose()
      }}
    >
      <aside className="df-drawer" role="dialog" aria-label="外部 Agent 与 ACP 设置">
        <div className="df-modal-head">
          <span className="df-title">设置</span>
          <button type="button" className="df-icon-btn" aria-label="关闭设置" onClick={onClose}>
            <IconClose size={15} />
          </button>
        </div>

        <div className="df-drawer-body">
          {error && <div className="df-modal-error">{error}</div>}

          <section className="df-set-sec">
            <div className="df-set-title">外部 Agent 写入策略</div>
            <div className="df-pill-group">
              {POLICIES.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={saving || !config}
                  className={`df-pill${config?.writePolicy === p.id ? ' is-active' : ''}`}
                  onClick={() => savePatch({ writePolicy: p.id })}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="df-set-desc">
              {POLICIES.find((p) => p.id === config?.writePolicy)?.desc || ''}
            </div>
          </section>

          <section className="df-set-sec">
            <div className="df-set-title">单会话原地热切（实验性 LlmAdapter）</div>
            <div className="df-pill-group">
              <button
                type="button"
                disabled={saving || !config}
                className={`df-pill${config?.experimentalInPlaceSwitch !== false ? ' is-active' : ''}`}
                onClick={() => savePatch({ experimentalInPlaceSwitch: config?.experimentalInPlaceSwitch === false })}
              >
                {config?.experimentalInPlaceSwitch !== false ? '已开启（同会话切 DSH ↔ AGY/Codex/Claude）' : '已关闭（仅显式分叉）'}
              </button>
            </div>
          </section>

          {integrations.length > 0 && (
            <section className="df-set-sec">
              <div className="df-set-title">Herdr 对话流集成自检</div>
              <div className="df-set-desc">安装官方会话上报钩子后，外部 Agent 可在 DSH 中直接以原生对话编排展示。</div>
              <div className="df-set-list">
                {integrations.map((item) => (
                  <div key={item.id} className="df-set-row">
                    <div className="df-set-row-info">
                      <strong>{item.id}</strong>
                      <span>
                        {item.status === 'current'
                          ? `已安装${item.version ? ` (${item.version})` : ''}`
                          : item.status === 'outdated'
                            ? `可更新${item.version ? ` (${item.version})` : ''}`
                            : '未安装'}
                      </span>
                    </div>
                    {item.status !== 'current' && (
                      <button
                        type="button"
                        className="df-btn"
                        disabled={Boolean(installingId) || config?.writePolicy === 'read-only'}
                        onClick={() => handleInstallIntegration(item.id)}
                      >
                        {installingId === item.id ? '安装中…' : item.status === 'outdated' ? '更新' : '安装'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="df-set-sec">
            <div className="df-set-title">SSH 远程 Herdr 宿主机</div>
            {(config?.sshHosts || []).length === 0 ? (
              <div className="df-set-desc">尚未启用远程宿主机，可一键添加下方已发现的 Herdr 机器或手动配置 SSH 别名。</div>
            ) : (
              <div className="df-set-list">
                {(config?.sshHosts || []).map((h) => (
                  <div key={h.id} className="df-set-row">
                    <div className="df-set-row-info">
                      <strong>{h.label}</strong>
                      <span>{h.user ? `${h.user}@${h.host}` : h.host}</span>
                    </div>
                    <div className="df-inline-actions">
                      <button type="button" className={`df-pill${h.enabled !== false ? ' is-active' : ''}`} disabled={saving} onClick={() => handleToggleSsh(h.id)}>
                        {h.enabled !== false ? '已启用' : '已停用'}
                      </button>
                      <button type="button" className="df-btn" disabled={saving} onClick={() => handleRemoveSsh(h.id)}>删除</button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {unaddedMachines.length > 0 && (
              <div className="df-set-sub">
                <div className="df-set-desc">从本机 Herdr 配置发现的远程机器：</div>
                <div className="df-pill-group">
                  {unaddedMachines.map((m) => (
                    <button key={m.id} type="button" className="df-btn" disabled={saving} onClick={() => handleAdoptDiscovered(m)}>
                      + {m.label} ({m.host})
                    </button>
                  ))}
                </div>
              </div>
            )}

            <form className="df-set-form" onSubmit={handleAddSsh}>
              <input className="df-input" placeholder="名称（如 s101）" value={sshLabel} onChange={(e) => setSshLabel(e.target.value)} />
              <input className="df-input" placeholder="SSH 主机或别名" value={sshHost} onChange={(e) => setSshHost(e.target.value)} required />
              <input className="df-input" placeholder="用户名（可选）" value={sshUser} onChange={(e) => setSshUser(e.target.value)} />
              <button type="submit" className="df-btn df-btn--primary" disabled={saving || !sshHost.trim()}>添加主机</button>
            </form>
          </section>

          <section className="df-set-sec">
            <div className="df-set-title">自定义 ACP 引擎命令</div>
            <div className="df-set-desc">添加后立即出现在原生「模型选择 → 运行引擎」菜单中。</div>
            {(config?.customAcp || []).length > 0 && (
              <div className="df-set-list">
                {(config?.customAcp || []).map((a) => (
                  <div key={a.id} className="df-set-row">
                    <div className="df-set-row-info">
                      <strong>{a.label}</strong>
                      <span>{a.command} {(a.args || []).join(' ')}</span>
                    </div>
                    <button type="button" className="df-btn" disabled={saving} onClick={() => handleRemoveAcp(a.id)}>删除</button>
                  </div>
                ))}
              </div>
            )}
            <form className="df-set-form" onSubmit={handleAddAcp}>
              <input className="df-input" placeholder="显示名（如 Goose）" value={acpLabel} onChange={(e) => setAcpLabel(e.target.value)} />
              <input className="df-input" placeholder="可执行命令（如 goose）" value={acpCmd} onChange={(e) => setAcpCmd(e.target.value)} required />
              <input className="df-input" placeholder="参数（空格分隔，如 acp）" value={acpArgs} onChange={(e) => setAcpArgs(e.target.value)} />
              <button type="submit" className="df-btn df-btn--primary" disabled={saving || !acpCmd.trim()}>添加引擎</button>
            </form>
          </section>
        </div>
      </aside>
    </div>
  )
}
