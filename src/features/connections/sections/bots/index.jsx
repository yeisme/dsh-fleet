import React, { useMemo, useState } from 'react'
import { IconBot, IconCheck, IconPlus, IconShield, IconTile, IconZap } from '../../../../ui/primitives/icons.jsx'
import { AppleSelect } from '../../../../ui/primitives/apple-select.jsx'
import { NOTIFY_CHANNELS, NOTIFY_EVENTS, privacyPreviewJson } from '../../model.js'

export function BotConnectSheet({ onRegister }) {
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [kind, setKind] = useState('webhook')
  const [token, setToken] = useState(null)
  function submit(event) { event.preventDefault(); if (id.trim()) onRegister?.({ id: id.trim(), name: name.trim() || id.trim(), kind, confirm: true }).then?.((result) => { if (result?.token) setToken(result.token) }) }
  return (
    <div className="connections-card">
      <div className="connections-card-title"><IconPlus size={13} /><span>接入新 Bot</span></div>
      <form className="connections-form" onSubmit={submit}>
        <label>Bot ID<input value={id} onChange={(event) => setId(event.target.value)} placeholder="ci-observer" /></label>
        <label>名称<input value={name} onChange={(event) => setName(event.target.value)} placeholder="构建观察员" /></label>
        <label>类型<AppleSelect value={kind} onChange={setKind} ariaLabel="Bot 类型" options={[{ value: 'webhook', label: 'webhook' }, { value: 'daemon', label: 'daemon' }, { value: 'im', label: 'im' }]} /></label>
        <button className="connections-primary" type="submit" disabled={!id.trim()}><IconPlus size={12} /><span>注册 Bot</span></button>
      </form>
      {token && <div className="connections-secret"><strong>令牌仅显示这一次</strong><code>{token}</code></div>}
    </div>
  )
}

export function NotifyRuleEditor({ onSave, onTest }) {
  const [event, setEvent] = useState('blocked')
  const [channel, setChannel] = useState('macos')
  const [onlyWhenAway, setOnlyWhenAway] = useState(true)
  const preview = useMemo(() => privacyPreviewJson({ event, project: 'demo-project', agent: 'demo-agent', kind: 'codex', status: 'blocked', title: '需要关注' }), [event])
  return (
    <div className="connections-card">
      <div className="connections-card-title"><IconShield size={13} /><span>离屏通知规则</span></div>
      <div className="connections-form">
        <label>事件<AppleSelect value={event} onChange={setEvent} ariaLabel="通知事件" options={NOTIFY_EVENTS.map((value) => ({ value, label: value }))} /></label>
        <label>渠道<AppleSelect value={channel} onChange={setChannel} ariaLabel="通知渠道" options={NOTIFY_CHANNELS.map((value) => ({ value, label: value }))} /></label>
        <label><input type="checkbox" checked={onlyWhenAway} onChange={(event) => setOnlyWhenAway(event.target.checked)} /> 仅在离屏时通知</label>
        <div className="connections-preview"><span>隐私白名单预览</span><pre>{preview}</pre></div>
        <div className="connections-actions">
          <button type="button" className="connections-primary" onClick={() => onSave?.({ id: `rule-${event}`, events: [event], channel, onlyWhenAway, confirm: true })}><IconCheck size={12} /><span>保存规则</span></button>
          <button type="button" className="connections-link" onClick={() => onTest?.({ channel, message: 'Fleet 测试通知', confirm: true })}><IconZap size={12} /><span>发送测试通知</span></button>
        </div>
      </div>
    </div>
  )
}

export function BotsSection({ bots = [], onRegister, onSaveRule, onTestNotification }) {
  return (
    <section className="connections-section" aria-labelledby="connections-bots-title">
      <header className="connections-section-head">
        <div className="connections-head-copy">
          <IconTile icon={IconBot} tone="emerald" size={32} />
          <div>
            <h2 id="connections-bots-title">外部 Bot 与通知</h2>
            <p className="connections-muted">凭据只写不读。外发预览只包含隐私白名单字段。</p>
          </div>
        </div>
        <span className="connections-count"><IconBot size={12} /><span>{bots.length} 个 Bot</span></span>
      </header>
      <div className="connections-list">
        {bots.length === 0 ? (
          <p className="connections-empty">暂无外部 Bot</p>
        ) : (
          <div className="connections-group">
            {bots.map((bot) => (
              <article className="connections-row" key={bot.id}>
                <IconTile icon={IconBot} tone={bot.status === 'ready' ? 'emerald' : 'slate'} size={22} />
                <span className={`connections-status-dot connections-status-dot--${bot.status === 'ready' ? 'ok' : 'warn'}`} />
                <strong>{bot.name || bot.id}</strong>
                <span className="connections-chip">{bot.kind || 'webhook'}</span>
                <span>{bot.status || 'unknown'}</span>
                <span>{bot.hasToken ? 'hasSecret: true' : 'hasSecret: false'}</span>
              </article>
            ))}
          </div>
        )}
      </div>
      <BotConnectSheet onRegister={onRegister} />
      <NotifyRuleEditor onSave={onSaveRule} onTest={onTestNotification} />
    </section>
  )
}
