import React, { useState } from 'react'
import { IconLink, IconRadio, IconShield, IconTile } from '../../../../ui/primitives/icons.jsx'
import { AgentGlyph } from '../../../../fleet/icons.jsx'

export function AcpSection({ enabled = true, sessions = [], presets = [], available = [], onToggle, onConnect }) {
  const [argv, setArgv] = useState('')
  const [cwd, setCwd] = useState('~')
  const [env, setEnv] = useState('')
  function submit(event) {
    event.preventDefault()
    if (!argv.trim()) return
    const args = argv.trim().split(/\s+/)
    onConnect?.({ argv: args, cwd: cwd.trim() || '~', env: env.trim() ? { [env.trim().split('=')[0]]: env.trim().split('=').slice(1).join('=') } : {}, confirm: true })
  }
  const detected = available.length ? available : presets
  const launchable = detected.filter((item) => item?.available !== false)
  const templates = detected.filter((item) => item?.available === false)
  return (
    <section className="connections-section" aria-labelledby="connections-acp-title">
      <header className="connections-section-head">
        <div className="connections-head-copy">
          <IconTile icon={IconRadio} tone="violet" size={32} />
          <div>
            <p className="connections-eyebrow">SECTION 2</p>
            <h2 id="connections-acp-title">ACP Agent 引擎</h2>
            <p className="connections-muted">ACP 默认启用，自动探测本机 CLI。命令以宿主用户权限启动。</p>
          </div>
        </div>
        <label className="connections-toggle">
          <input type="checkbox" checked={Boolean(enabled)} onChange={(event) => onToggle?.(event.target.checked)} />
          <span>启用 ACP</span>
        </label>
      </header>
      {!enabled ? (
        <div className="connections-callout">
          <IconShield size={14} />
          <span>ACP 启动前会展示完整 argv、cwd 和环境变量，并要求 confirm: true。</span>
        </div>
      ) : (
        <>
          <div className="connections-list"><h3 className="connections-subheading">自动探测到的本机 CLI</h3>
            {launchable.length === 0 ? <p className="connections-empty">未在本机 PATH 检出内置 ACP CLI，可使用下方自定义命令接入。</p> : launchable.map((item) => (
              <article key={item.id || item.command || item.name} className="connections-row">
                <AgentGlyph kind={item.kind || item.id || item.binary || item.command || item.label || item.name} size={18} />
                <strong>{item.name || item.command || item.id}</strong>
                <code>{Array.isArray(item.argv) ? item.argv.join(' ') : (item.command || '')}</code>
                <span className="connections-chip">已安装</span>
                <button type="button" className="connections-link" onClick={() => onConnect?.({ presetId: item.id, argv: item.argv || [item.command || item.name], cwd: item.cwd || '~', env: item.env || {}, confirm: true })}>一键启动</button>
              </article>
            ))}
            {templates.map((item) => (
              <article key={item.id || item.name} className="connections-row" style={{ opacity: 0.72 }}>
                <AgentGlyph kind={item.kind || item.id || item.binary || item.command || item.label || item.name} size={18} />
                <strong>{item.name || item.id}</strong>
                <code>{Array.isArray(item.argv) ? item.argv.join(' ') : ''}</code>
                <span className="connections-chip">未安装</span>
              </article>
            ))}
          </div>
          <div className="connections-list"><h3 className="connections-subheading">历史会话</h3>
            {sessions.length === 0 ? (
              <p className="connections-empty">暂无 ACP 会话</p>
            ) : sessions.map((session) => (
              <article key={session.id} className="connections-row">
                <AgentGlyph kind={session.kind || session.presetId || session.agent || session.command || session.label || session.name || 'acp'} size={18} />
                <strong>{session.name || session.id}</strong>
                <span>{session.status || 'disconnected'}</span>
                <code>{JSON.stringify(session.capabilities || session.initialize || {})}</code>
                <button type="button" className="connections-link" onClick={() => onConnect?.({ sessionId: session.id, resume: true, confirm: true })}>一键续聊</button>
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
          <p className="connections-muted">自定义 ACP 命令需要 argv、cwd、env，并固定携带 confirm: true。预设：{presets.length ? presets.map((preset) => preset.name || preset.id).join('、') : '暂无预设'}</p>
        </>
      )}
    </section>
  )
}
