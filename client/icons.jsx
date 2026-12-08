/** Single-path inline SVG glyphs, DSH native MarkdownText wrapper, shared UI primitives & styles. */
import { Component, useState } from 'react'
import { MarkdownText as HostMd } from '@deepseek-ai/dsh-client-ui-primitives'
import { detectLocale, t } from './i18n.js'
import cssText from './styles.css'

let injected = false
export function ensureStyles() {
  if (injected || !globalThis.document?.head) return
  const el = document.getElementById('dsh-fleet-v4-style') || document.head.appendChild(Object.assign(document.createElement('style'), { id: 'dsh-fleet-v4-style' }))
  el.textContent = cssText
  injected = true
}

export const errText = (e) => String(e?.message ?? e)
export const inj = (ctx, dep, fn) => { try { ctx.inject?.([dep], fn) } catch {} }
export const cpText = (t) => navigator.clipboard?.writeText?.(t) || Promise.reject()
export const useObj = (init) => { const [s, set] = useState(init); return [s, (p) => set((x) => ({ ...x, ...p }))] }
export const formatRelativeTime = (ts, locale = 'zh') => {
  if (!ts) return ''
  const m = Math.floor(Math.max(0, Date.now() - Number(ts)) / 60_000)
  return m < 1 ? t(locale, 'nw') : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : m < 43200 ? `${Math.floor(m / 1440)}d` : new Date(ts).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US')
}
export const shortPath = (p) => { const s = String(p || '').replace(/\/+$/, '').split('/').filter(Boolean); return s.length <= 2 ? (p || '') : s.slice(-2).join('/') }
export const cleanAgentTitle = (a) => {
  const raw = String(a?.title || a?.paneId || '').trim()
  const cleaned = raw.replace(/\s*(?:·\s*)?(?:agy\s+)?--conversation=[0-9a-f-]{6,}.*$/i, '').replace(/\s*·\s*$/, '').trim()
  return cleaned || a?.family || a?.paneId || 'Agent'
}

const mkMdLabels = (l) => Object.freeze({ code: { copyLabel: t(l, 'cp'), copiedLabel: t(l, 'cpd'), toolbarLabels: { codeLabel: t(l, 'cd'), wrapLabel: t(l, 'wp'), unwrapLabel: t(l, 'uw') } }, footnotes: t(l, 'fn') })
const MD_LABELS = { zh: mkMdLabels('zh'), en: mkMdLabels('en') }

class Guard extends Component {
  state = { e: null }
  static getDerivedStateFromError(e) { return { e } }
  componentDidUpdate(p) { if (p.reset !== this.props.reset && this.state.e) this.setState({ e: null }) }
  render() { return this.state.e ? this.props.fb(this.state.e) : this.props.children }
}

export const DshMarkdown = ({ text, locale = 'zh' }) => {
  const v = String(text ?? '')
  return !v ? null : (typeof HostMd === 'function' || (HostMd && typeof HostMd === 'object'))
    ? <Guard reset={v} fb={() => <div className="f-pre">{v}</div>}><HostMd text={v} labels={MD_LABELS[locale === 'zh' ? 'zh' : 'en']} /></Guard>
    : <div className="f-pre">{v}</div>
}
export const SafeBoundary = ({ children, locale }) => <Guard fb={(e) => <div className="f-root"><Empty t={t(locale || detectLocale(), 'rE')} s={errText(e)} /></div>}>{children}</Guard>

const T = 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM8 9l3 3-3 3M13 15h3', HEX = 'M12 3l8 4.5v9L12 21l-8-4.5v-9Z'
const G = {
  agents: 'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM8 10h2M14 10h2M9 14q3 1.5 6 0M9 20h6',
  diff: 'M12 4v16M4 8h5M6.5 5.5v5M15 16h5', terminal: T, search: 'M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM20 20l-4-4',
  plus: 'M12 5v14M5 12h14', close: 'M18 6 6 18M6 6l12 12', check: 'M20 6 9 17l-5-5', chevron: 'M9 18l6-6-6-6',
  more: 'M5 12h.01M12 12h.01M19 12h.01', refresh: 'M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6',
  alert: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 8v4M12 16h.01',
  copy: 'M9 9h10v10H9ZM5 15H4V4h11v1',
  edit: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z',
  focus: 'M14 4h6v6M10 14 20 4M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  settings: 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM12 2v3M12 19v3M5 5l2 2M17 17l2 2M2 12h3M19 12h3M5 19l2-2M17 7l2-2',
  layers: 'M12 2 2 7l10 5 10-5-10-5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  pr: 'M6 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 8v8M18 16v-5a3 3 0 0 0-3-3h-3',
  push: 'M12 16V4M7 9l5-5 5 5M5 20h14',
  stop: 'M6 6h12v12H6Z',
  send: 'M22 2 11 13M22 2l-7 20-4-9-9-4Z',
  trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14',
  split: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM12 5v14',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  shield: 'M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3ZM9.5 12l2 2 3.5-4',
  ide: 'M16 18l6-6-6-6M8 6l-6 6 6 6M14 4l-4 16',
  trophy: 'M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4ZM7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3',
  comment: 'M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z',
  play: 'M6 4l14 8-14 8V4Z',
  receipt: 'M5 3h14a1 1 0 0 1 1 1v16l-3-2-2.5 2L12 18l-2.5 2L7 18l-3 2V4a1 1 0 0 1 1-1ZM8 8h8M8 12h5',
  download: 'M12 4v12M7 11l5 5 5-5M5 20h14',
}
const E = {
  dsh: ['#3b82f6', 'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM8.5 13q3.5-3 7 0M9.5 10h.01M14.5 10h.01'],
  agy: ['#4285f4', 'M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM4 8a9 4 30 1 0 16 8 9 4 30 1 0-16-8ZM20 8a9 4-30 1 0-16 8 9 4-30 1 0 16-8Z'],
  claude: ['#d97757', 'M12 3v18M3 12h18M6 6l12 12M18 6 6 18'], codex: ['#10a37f', T],
  opencode: ['#7c5cff', 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 6l-4 12'], pi: ['#0ea5e9', 'M5 7h14M9 7v11M15 7v9c0 1.5 1 2 2 2'],
  cursor: ['#8b5cf6', 'M5 3l14 9-7 1.5L9 20Z'], shell: ['currentColor', T],
}
const Svg = ({ d, s = 14, c = 'currentColor', w = 1.9 }) => <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
export const Glyph = ({ name, size = 14 }) => <Svg d={G[name] || HEX} s={size} w={name === 'more' ? 3 : 1.9} />
export const IconEngine = ({ family = 'dsh', size = 14 }) => { const f = String(family || '').toLowerCase(), [c, d] = E[f === 'gemini' ? 'agy' : f] || ['currentColor', HEX]; return <Svg d={d} s={size} c={c} w={1.95} /> }
export const Dot = ({ s }) => <span className={`f-dot f-dot--${s}`} />
export const Btn = ({ pri, err, warn, on, icon, xs, ...r }) => <button type="button" className={icon ? `f-ib${xs ? ' xs' : ''}` : `f-b${pri ? ' pri' : ''}${err ? ' err' : ''}${warn ? ' warn' : ''}${on ? ' on' : ''}`} {...r} />
export const PrBadge = ({ pr }) => {
  if (!pr?.number) return null
  const st = pr.isDraft ? 'draft' : String(pr.state || 'OPEN').toLowerCase()
  const cls = st === 'merged' ? 'm' : st === 'draft' ? 'd' : st === 'closed' ? 'c' : 'o'
  const lbl = pr.isDraft ? 'DRAFT' : st === 'merged' ? 'MERGED' : st === 'closed' ? 'CLOSED' : 'OPEN'
  const title = `${pr.title ? `${pr.title} · ` : ''}PR #${pr.number} (${lbl})`
  const body = <><Glyph name="pr" size={10} />PR #{pr.number}<span>{lbl}</span></>
  return pr.url ? <a className={`f-pr f-pr--${cls}`} href={pr.url} target="_blank" rel="noopener noreferrer" title={title} onClick={(e) => e.stopPropagation()}>{body}</a> : <span className={`f-pr f-pr--${cls}`} title={title}>{body}</span>
}
export const Pill = ({ on, ...r }) => <button type="button" className={`f-p${on ? ' on' : ''}`} {...r} />
export const MRow = ({ on, sel, err, ...r }) => <button type="button" role="menuitem" className={`f-mr${on ? ' on' : ''}${sel ? ' sel' : ''}${err ? ' f-er' : ''}`} {...r} />
export const Field = ({ v, set, ph, cls = '', ...r }) => <input className={`f-in${cls ? ` ${cls}` : ''}`} placeholder={ph} value={v} onChange={(e) => set(e.target.value)} {...r} />
export const Empty = ({ t, s }) => <div className="f-em">{t && <strong>{t}</strong>}{s && <span>{s}</span>}</div>
export const Ban = ({ err, msg }) => <>{err && <div className="f-ban e">{err}</div>}{msg && <div className="f-ban">{msg}</div>}</>
export const Card = ({ title, right, children }) => <section className="f-card">{title && <div className="f-r f-btw"><strong>{title}</strong>{right}</div>}{children}</section>
export const Pills = ({ items, value, onChange, disabled, role }) => (
  <div className="f-ps" role={role}>{items.map(([id, l]) => <Pill key={String(id)} role={role === 'tablist' ? 'tab' : undefined} aria-selected={role === 'tablist' ? value === id : undefined} disabled={disabled} on={value === id} onClick={() => onChange(id)}>{l}</Pill>)}</div>
)
export const Tabs = ({ items, value, onChange }) => (
  <div className="f-tabs" role="tablist">{items.map(([id, l]) => <button key={String(id)} type="button" role="tab" aria-selected={value === id} className={`f-tab${value === id ? ' on' : ''}`} onClick={() => onChange(id)}>{l}</button>)}</div>
)
