/** Single-path inline SVG glyphs, DSH native MarkdownText wrapper, shared UI primitives & styles. */
import { Component, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import { MarkdownText as HostMd } from '@deepseek-ai/dsh-client-ui-primitives'
import { detectLocale, t } from './i18n.js'
import { redactText } from './kit/format.js'
import cssText from './styles.css'

export const h = (tag, p, ...k) => {
  const props = typeof p === 'string' ? { className: p } : Array.isArray(p) ? { ...(p[0] ? { className: p[0] } : {}), key: p[1], ...p[2] } : (p ? { ...p } : {})
  if (k.length === 1) props.children = k[0]
  else if (k.length > 1) props.children = k
  return (k.length > 1 ? jsxs : jsx)(tag, props)
}
export const d = (p, ...k) => h('div', p, ...k)
export const s = (p, ...k) => h('span', p, ...k)
export const bt = (c, o, ...k) => h('button', { type: 'button', ...(c ? { className: c } : {}), ...o }, ...k)
export const fm = (c, fn, ...k) => h('form', { ...(c ? { className: c } : {}), onSubmit: (e) => { e.preventDefault(); fn(e) } }, ...k)

let injected = false
export function ensureStyles() {
  if (injected || !globalThis.document?.head) return
  const el = document.getElementById('dsh-fleet-v4-style') || document.head.appendChild(Object.assign(document.createElement('style'), { id: 'dsh-fleet-v4-style' }))
  el.textContent = cssText
  injected = true
}

export const errText = (e) => redactText(String(e?.message ?? e))
export const inj = (ctx, dep, fn) => { try { ctx.inject?.([dep], fn) } catch {} }
export const cpText = (txt) => navigator.clipboard?.writeText?.(txt) || Promise.reject()
export const copyToast = (txt, store, okMsg, failMsg) => cpText(txt).then(() => okMsg && store?.toast?.(okMsg, 'ok')).catch(() => failMsg && store?.toast?.(failMsg, 'err'))
export const useObj = (init) => { const [st, set] = useState(init); return [st, (p) => set((x) => ({ ...x, ...p }))] }
export const cleanAgentTitle = (a) => {
  const s = String(a?.title || a?.paneId || '').trim().replace(/\s*(?:·\s*)?(?:agy\s+)?--conversation(?:=|\s+)[0-9a-f-]{6,}.*$/i, '').replace(/^[\w.-]+@[\w.-]+:\s*/, '').replace(/\s*·\s*$/, '').trim()
  if (!s || s === '~') return a?.family || a?.paneId || 'Agent'
  if (s.startsWith('~/') || s.startsWith('/')) { const b = s.replace(/\/+$/, '').split('/').pop(); if (b) return a?.family ? `${a.family} · ${b}` : b }
  return s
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
    ? h(Guard, { reset: v, fb: () => d('f-pre', v) }, h(HostMd, { text: v, labels: MD_LABELS[locale === 'zh' ? 'zh' : 'en'] }))
    : d('f-pre', v)
}
export const SafeBoundary = ({ children, locale }) => h(Guard, { fb: (e) => d('f-root', h(Empty, { t: t(locale || detectLocale(), 'rE'), s: errText(e) })) }, children)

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
  panel: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM15 5v14',
  keyboard: 'M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1ZM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10',
}
const E = {
  dsh: ['#3b82f6', 'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM8.5 13q3.5-3 7 0M9.5 10h.01M14.5 10h.01'],
  agy: ['#4285f4', 'M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM4 8a9 4 30 1 0 16 8 9 4 30 1 0-16-8ZM20 8a9 4-30 1 0-16 8 9 4-30 1 0 16-8Z'],
  claude: ['#d97757', 'M12 3v18M3 12h18M6 6l12 12M18 6 6 18'], codex: ['#10a37f', T],
  opencode: ['#7c5cff', 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 6l-4 12'], pi: ['#0ea5e9', 'M5 7h14M9 7v11M15 7v9c0 1.5 1 2 2 2'],
  cursor: ['#8b5cf6', 'M5 3l14 9-7 1.5L9 20Z'], shell: ['currentColor', T],
}
const Svg = ({ d: pathD, s: sz = 14, c = 'currentColor', w = 1.9 }) => h('svg', { width: sz, height: sz, viewBox: '0 0 24 24', fill: 'none', stroke: c, strokeWidth: w, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' }, h('path', { d: pathD }))
export const Glyph = ({ name, size = 14 }) => h(Svg, { d: G[name] || HEX, s: size, w: name === 'more' ? 3 : 1.9 })
export const gl = (name, size = 14) => h(Glyph, { name, size })
export const TurnCard = ({ role, author, text, reasoning, tools, rLbl, tLbl, locale }) => d(`f-pt${role === 'user' ? ' u' : ''}`,
  d('f-m', author),
  reasoning && h('details', null, h('summary', 'f-m', rLbl), d('f-pre', reasoning)),
  tools?.length > 0 && h('details', null, h('summary', 'f-m', tLbl), d('f-c', tools.map((tl, j) => d(['f-r', j], h('code', null, tl.name), tl.summary && s('f-m f-tr', String(tl.summary).slice(0, 72)))))),
  text && d('f-md', h(DshMarkdown, { text, locale })),
)
export const IconEngine = ({ family = 'dsh', size = 14 }) => {
  const f = String(family || '').toLowerCase()
  const key = f === 'gemini' ? 'agy' : (f === 'pi-coding-agent' || f.startsWith('pi-') ? 'pi' : f)
  const [c, pathD] = E[key] || ['currentColor', HEX]
  return h(Svg, { d: pathD, s: size, c, w: 1.95 })
}
export const Dot = ({ s: st }) => s(`f-dot f-dot--${st}`)
export const Btn = ({ pri, err, warn, on, icon, xs, ic, ics, children, ...r }) => bt(icon ? `f-ib${xs ? ' xs' : ''}` : `f-b${pri ? ' pri' : ''}${err ? ' err' : ''}${warn ? ' warn' : ''}${on ? ' on' : ''}`, r, ic && h(Glyph, { name: ic, size: ics || (icon ? (xs ? 11 : 13) : 11) }), children)
export const PrBadge = ({ pr }) => {
  if (!pr?.number) return null
  const st = pr.isDraft ? 'draft' : String(pr.state || 'OPEN').toLowerCase()
  const cls = st === 'merged' ? 'm' : st === 'draft' ? 'd' : st === 'closed' ? 'c' : 'o'
  const lbl = pr.isDraft ? 'DRAFT' : st === 'merged' ? 'MERGED' : st === 'closed' ? 'CLOSED' : 'OPEN'
  const title = `${pr.title ? `${pr.title} · ` : ''}PR #${pr.number} (${lbl})`
  const body = [h(Glyph, { key: 'g', name: 'pr', size: 10 }), `PR #${pr.number}`, h('span', { key: 'l' }, lbl)]
  return pr.url ? h('a', { className: `f-pr f-pr--${cls}`, href: pr.url, target: '_blank', rel: 'noopener noreferrer', title, onClick: (e) => e.stopPropagation() }, ...body) : s({ className: `f-pr f-pr--${cls}`, title }, ...body)
}
export const Pill = ({ on, ...r }) => bt(`f-p${on ? ' on' : ''}`, r)
export const MRow = ({ on, sel, err, ...r }) => bt(`f-mr${on ? ' on' : ''}${sel ? ' sel' : ''}${err ? ' f-er' : ''}`, { role: 'menuitem', ...r })
export const Field = ({ v, set, ph, cls = '', ...r }) => h('input', { className: `f-in${cls ? ` ${cls}` : ''}`, placeholder: ph, value: v, onChange: (e) => set(e.target.value), ...r, 'aria-label': r['aria-label'] ?? ph })
export const Empty = ({ t: title, s: sub }) => d('f-em', title && h('strong', null, title), sub && h('span', null, sub))
export const Ban = ({ err, msg }) => [err && d(['f-ban e', 'e'], err), msg && d(['f-ban', 'm'], msg)]
export const StatusTag = ({ cls = '', icon, text, title }) => s({ className: `f-tag f-r${cls ? ` ${cls}` : ''}`, title, role: 'status' }, gl(icon, 10), text)
export const Card = ({ title, right, children }) => h('section', 'f-card', title && d('f-r f-btw', h('strong', null, title), right), children)
export const Pills = ({ items, value, onChange, disabled, role, ariaLabel }) => d({ className: 'f-ps', role, 'aria-label': ariaLabel }, items.map(([id, l], index) => h(Pill, { key: String(id), role: role === 'tablist' ? 'tab' : undefined, 'aria-selected': role === 'tablist' ? value === id : undefined, 'aria-pressed': role === 'tablist' ? undefined : value === id, tabIndex: role === 'tablist' ? (value === id ? 0 : -1) : undefined, disabled, on: value === id, onKeyDown: role === 'tablist' ? (event) => {
  if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length
  const target = event.currentTarget.parentElement?.querySelectorAll('[role="tab"]')?.[next]
  target?.focus?.()
  onChange(items[next][0])
} : undefined, onClick: () => onChange(id) }, l)))
export const Tabs = ({ items, value, onChange, ariaLabel }) => {
  const move = (event, index) => {
    const key = event.key
    if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(key)) return
    event.preventDefault()
    const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 : (index + (key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    const target = event.currentTarget.parentElement?.querySelectorAll('[role="tab"]')?.[next]
    target?.focus()
    onChange(items[next][0])
  }
  return d({ className: 'f-tabs', role: 'tablist', 'aria-label': ariaLabel }, items.map(([id, l], index) => bt(`f-tab${value === id ? ' on' : ''}`, { key: String(id), role: 'tab', 'aria-selected': value === id, tabIndex: value === id ? 0 : -1, onKeyDown: (event) => move(event, index), onClick: () => onChange(id) }, l)))
}
