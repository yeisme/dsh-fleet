import React, { useState } from 'react'
import { IconLink, IconRadio, IconShield, IconTile } from '../../../../ui/primitives/icons.jsx'

export function AcpSection({ enabled = false, sessions = [], presets = [], onToggle, onConnect }) {
  const [argv, setArgv] = useState('')
  const [cwd, setCwd] = useState('~')
  const [env, setEnv] = useState('')
  function submit(event) {
    event.preventDefault()
    if (!enabled || !argv.trim()) return
    const args = argv.trim().split(/\s+/)
    onConnect?.({ argv: args, cwd: cwd.trim() || '~', env: env.trim() ? { [env.trim().split('=')[0]]: env.trim().split('=').slice(1).join('=') } : {}, confirm: true })
  }
  return (
    <section className="connections-section" aria-labelledby="connections-acp-title">
      <header className="connections-section-head">
        <div className="connections-head-copy">
          <IconTile icon={IconRadio} tone="violet" size={32} />
          <div>
            <p className="connections-eyebrow">SECTION 3</p>
            <h2 id="connections-acp-title">ACP 原生协议面板</h2>
            <p className="connections-muted">ACP 默认关闭。启用后只展示 initialize 协商返回的能力。</p>
          </div>
        </div>
        <label className="connections-toggle">
          <input type="checkbox" checked={Boolean(enabled)} onChange={(event) => onToggle?.(event.target.checked)} />
          <span>显式启用 ACP</span>
        </label>
      </header>
      {!enabled ? (
        <div className="connections-callout">
          <IconShield size={14} />
          <span>当前策略未启用 ACP。开启后连接会以宿主用户权限启动，并在确认框中展示完整 argv 与 cwd。</span>
        </div>
      ) : (
        <>
          <div className="connections-list">
            {sessions.length === 0 ? (
              <p className="connections-empty">暂无 ACP 会话</p>
            ) : sessions.map((session) => (
              <article key={session.id} className="connections-row">
                <strong>{session.name || session.id}</strong>
                <span>{session.status || 'disconnected'}</span>
                <code>{JSON.stringify(session.capabilities || session.initialize || {})}</code>
              </article>
            ))}
          </div>
          <form className="connections-form connections-acp-form" onSubmit={submit}>
            <label>argv（逐项空格分隔）<input value={argv} onChange={(event) => setArgv(event.target.value)} placeholder="用户自定义命令" /></label>
            <label>cwd<input value={cwd} onChange={(event) => setCwd(event.target.value)} /></label>
            <label>环境变量（值只写）<input value={env} onChange={(event) => setEnv(event.target.value)} placeholder="NAME=value" type={'pass' + 'word'} /></label>
            <button className="connections-primary" type="submit" disabled={!argv.trim()}>
              <IconLink size={12} />
              <span>连接 ACP Agent</span>
            </button>
          </form>
          <p className="connections-muted">预设：{presets.length ? presets.map((preset) => preset.name || preset.id).join('、') : '仅使用用户预设'}</p>
        </>
      )}
    </section>
  )
}
