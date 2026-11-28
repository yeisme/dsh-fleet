import React, { useMemo, useState } from 'react'
import { NOTIFY_CHANNELS, NOTIFY_EVENTS, privacyPreviewJson } from '../../model.js'

export function BotConnectSheet({ onRegister }) {
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [kind, setKind] = useState('webhook')
  const [token, setToken] = useState(null)
  function submit(event) { event.preventDefault(); if (id.trim()) onRegister?.({ id: id.trim(), name: name.trim() || id.trim(), kind, confirm: true }).then?.((result) => { if (result?.token) setToken(result.token) }) }
  return <div className="connections-card"><div className="connections-card-title">接入新 Bot</div><form className="connections-form" onSubmit={submit}><label>Bot ID<input value={id} onChange={(event) => setId(event.target.value)} /></label><label>名称<input value={name} onChange={(event) => setName(event.target.value)} /></label><label>类型<select value={kind} onChange={(event) => setKind(event.target.value)}><option value="webhook">webhook</option><option value="daemon">daemon</option><option value="im">im</option></select></label><button className="connections-primary" type="submit" disabled={!id.trim()}>注册 Bot</button></form>{token && <div className="connections-secret"><strong>令牌仅显示这一次</strong><code>{token}</code></div>}</div>
}

export function NotifyRuleEditor({ onSave, onTest }) {
  const [event, setEvent] = useState('blocked')
  const [channel, setChannel] = useState('macos')
  const [onlyWhenAway, setOnlyWhenAway] = useState(true)
  const preview = useMemo(() => privacyPreviewJson({ event, project: 'demo-project', agent: 'demo-agent', kind: 'codex', status: 'blocked', title: '需要关注' }), [event])
  return <div className="connections-card"><div className="connections-card-title">离屏通知规则</div><div className="connections-form"><label>事件<select value={event} onChange={(event) => setEvent(event.target.value)}>{NOTIFY_EVENTS.map((value) => <option key={value}>{value}</option>)}</select></label><label>渠道<select value={channel} onChange={(event) => setChannel(event.target.value)}>{NOTIFY_CHANNELS.map((value) => <option key={value}>{value}</option>)}</select></label><label><input type="checkbox" checked={onlyWhenAway} onChange={(event) => setOnlyWhenAway(event.target.checked)} /> 仅在离屏时通知</label><div className="connections-preview"><span>隐私白名单预览</span><pre>{preview}</pre></div><div className="connections-actions"><button type="button" className="connections-primary" onClick={() => onSave?.({ id: `rule-${event}`, events: [event], channel, onlyWhenAway, confirm: true })}>保存规则</button><button type="button" className="connections-link" onClick={() => onTest?.({ channel, message: 'Fleet 测试通知', confirm: true })}>发送测试通知</button></div></div></div>
}

export function BotsSection({ bots = [], onRegister, onSaveRule, onTestNotification }) {
  return <section className="connections-section" aria-labelledby="connections-bots-title"><header className="connections-section-head"><div><p className="connections-eyebrow">SECTION 4</p><h2 id="connections-bots-title">External Bots 与离屏通知规则</h2><p className="connections-muted">凭据只写不读。外发预览只包含隐私白名单字段。</p></div><span className="connections-count">{bots.length} 个 Bot</span></header><div className="connections-list">{bots.length === 0 ? <p className="connections-empty">暂无外部 Bot</p> : bots.map((bot) => <article className="connections-row" key={bot.id}><span className={`connections-status-dot connections-status-dot--${bot.status === 'ready' ? 'ok' : 'warn'}`} /><strong>{bot.name || bot.id}</strong><span>{bot.kind || 'webhook'}</span><span>{bot.status || 'unknown'}</span><span>{bot.hasToken ? 'hasSecret: true' : 'hasSecret: false'}</span></article>)}</div><BotConnectSheet onRegister={onRegister} /><NotifyRuleEditor onSave={onSaveRule} onTest={onTestNotification} /></section>
}
