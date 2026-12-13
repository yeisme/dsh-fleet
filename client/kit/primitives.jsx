/**
 * dsh-fleet UI kit · DSH-native primitives (MIT). Zero dependencies beyond React.
 * Hygiene: no native select element, no UI emoji, no raw HTML injection, no blur filters, no raw fetch.
 * Styling rides on the `--dsw-alias-*` tokens declared in client/styles.css (`.f-root` / `.f-portal` scope).
 */
import { cloneElement, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { isZh } from './format.js'

const body = () => globalThis.document?.body
const XIcon = () => <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
const DOT_ALIAS = Object.freeze({ approval: 'needs-you', error: 'err', running: 'running', 'unread-done': 'unread-done', done: 'done', idle: '', offline: 'off' })

/** Colored attention dot for `approval | error | running | unread-done | done | idle | offline`. */
export function StatusDot({ state = 'idle', size, className = '', label }) {
  const s = String(state || 'idle'), mod = DOT_ALIAS[s] ?? s
  const txt = label ?? s
  return <span className={`f-dot${mod ? ` f-dot--${mod}` : ''}${className ? ` ${className}` : ''}`} role="img" aria-label={txt} title={txt} style={size ? { width: size, height: size } : undefined} />
}

/** One quiet inline line separated by `·`. Items are strings/nodes or `{ text, tone: 'ok'|'wn'|'er'|'ac' }`; falsy items are dropped. */
export function QuietMeta({ items = [], className = '', sep = '·' }) {
  const parts = (Array.isArray(items) ? items : [items]).filter((x) => x !== null && x !== undefined && x !== false && x !== '')
  if (!parts.length) return null
  const kids = []
  parts.forEach((x, i) => {
    if (i > 0) kids.push(<span key={`s${i}`} className="f-qmeta-sep" aria-hidden="true">{sep}</span>)
    const obj = x && typeof x === 'object' && !Array.isArray(x) && x.type === undefined
    kids.push(obj ? <span key={i} className={`f-qmeta-b${x.tone ? ` f-${x.tone}` : ''}`}>{x.text}</span> : <span key={i}>{x}</span>)
  })
  return <span className={`f-qmeta${className ? ` ${className}` : ''}`}>{kids}</span>
}

/** Segmented switch (`role="tablist"`) with roving tabindex and ←/→ keys. `items` are `[id, label]` tuples or `{ id, label }`. */
export function SegSwitch({ items = [], value, onChange, ariaLabel, className = '' }) {
  const refs = useRef([])
  const norm = items.map((x) => (Array.isArray(x) ? { id: x[0], label: x[1] } : x))
  const onKey = (e) => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!dir || !norm.length) return
    e.preventDefault?.()
    const idx = norm.findIndex((x) => x.id === value), next = (idx + dir + norm.length) % norm.length
    onChange?.(norm[next].id)
    refs.current[next]?.focus?.()
  }
  return (
    <div className={`f-tabs f-seg${className ? ` ${className}` : ''}`} role="tablist" aria-label={ariaLabel} onKeyDown={onKey}>
      {norm.map((x, i) => { const on = x.id === value
        return <button key={String(x.id)} ref={(el) => { refs.current[i] = el }} type="button" role="tab" aria-selected={on} tabIndex={on ? 0 : -1} className={`f-tab f-seg-it${on ? ' on' : ''}`} onClick={() => onChange?.(x.id)}>{x.label}</button> })}
    </div>
  )
}

/**
 * Portal popover menu anchored to `trigger`. `items`: `{ id, label, icon?, hint?, onSelect?, danger?, disabled?, selected?, separatorBefore? }`.
 * Closes on `Esc` (restores focus), outside mousedown, or after a selection.
 */
export function ActionMenu({ trigger, items = [], align = 'left', ariaLabel, onClose }) {
  const [open, setOpen] = useState(false), [pos, setPos] = useState(null)
  const trigRef = useRef(null), menuRef = useRef(null)
  const close = (restore) => { setOpen(false); setPos(null); onClose?.(); if (restore) trigRef.current?.focus?.() }
  const moveMenu = (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    const rows = [...(menuRef.current?.querySelectorAll?.('button[role="menuitem"]:not(:disabled)') || [])]
    if (!rows.length) return
    e.preventDefault?.()
    const index = rows.indexOf(e.target), next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
    rows[next]?.focus?.()
  }
  useLayoutEffect(() => {
    if (!open || !menuRef.current || !trigRef.current) return
    const r = trigRef.current.getBoundingClientRect(), m = menuRef.current.getBoundingClientRect(), p = 8
    const vh = globalThis.window?.innerHeight ?? 1e4, vw = globalThis.window?.innerWidth ?? 1e4
    setPos({ top: Math.max(p, Math.min(vh - m.height - p, r.bottom + 4)), left: Math.max(p, Math.min(vw - m.width - p, align === 'right' ? r.right - m.width : r.left)) })
  }, [open, align])
  useEffect(() => {
    if (!open) return
    const win = globalThis.window
    const onDown = (e) => { if (!menuRef.current?.contains?.(e.target) && !trigRef.current?.contains?.(e.target)) close(false) }
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation?.(); close(true) } }
    win?.addEventListener?.('mousedown', onDown); win?.addEventListener?.('keydown', onKey)
    menuRef.current?.querySelector?.('button:not(:disabled)')?.focus?.()
    return () => { win?.removeEventListener?.('mousedown', onDown); win?.removeEventListener?.('keydown', onKey) }
  }, [open])
  const trig = cloneElement(trigger, { ref: trigRef, 'aria-haspopup': 'menu', 'aria-expanded': open, onClick: (e) => { trigger.props.onClick?.(e); if (!e.defaultPrevented) setOpen((x) => !x) } })
  const nodes = []
  for (const [i, it] of items.entries()) {
    if (!it || (it.label == null && !it.custom)) continue
    if (it.separatorBefore) nodes.push(<div key={`s${i}`} className="f-ms" />)
    const cls = `f-mr${it.selected ? ' sel' : ''}${it.danger ? ' f-er' : ''}`
    nodes.push(it.custom
      ? <div key={it.id ?? i} className="f-mp">{it.custom}</div>
      : <button key={it.id ?? i} type="button" role="menuitem" className={cls} disabled={it.disabled} onClick={() => { close(true); it.onSelect?.(it.id) }}>{it.icon}<span className="f-tr f-g">{it.label}</span>{it.hint && <span className="f-m">{it.hint}</span>}</button>)
  }
  return <>{trig}{open && body() && createPortal(
    <div ref={menuRef} className="f-portal f-menu f-amenu" style={pos ?? { top: -9999, left: -9999 }} role="menu" aria-label={ariaLabel} onMouseDown={(e) => e.stopPropagation()} onKeyDown={moveMenu}>{nodes}</div>, body())}</>
}

export const CONFIRM_ARM_MS = 4000

/** Two-step confirm: first click arms (`armedLabel`, auto-disarm after `armMs` = 4 s, blur or `Esc`), second click runs `onConfirm`. */
export function ConfirmAction({ label, armedLabel, onConfirm, danger, disabled, title, className = '', armMs = CONFIRM_ARM_MS, icon }) {
  const [armed, setArmed] = useState(false)
  const timer = useRef(null)
  const disarm = () => { clearTimeout(timer.current); timer.current = null; setArmed(false) }
  useEffect(() => () => clearTimeout(timer.current), [])
  const onClick = () => {
    if (armed) { disarm(); onConfirm?.(); return }
    setArmed(true); clearTimeout(timer.current); timer.current = setTimeout(disarm, armMs)
  }
  return (
    <button type="button" className={`f-b f-cfirm${danger ? ' err' : ''}${armed ? ' arm' : ''}${className ? ` ${className}` : ''}`} aria-pressed={armed} aria-live="polite"
      title={title ?? (armed ? armedLabel : label)} disabled={disabled} onClick={onClick} onBlur={disarm}
      onKeyDown={(e) => { if (armed && e.key === 'Escape') { e.stopPropagation?.(); disarm() } }}>{icon}{armed ? armedLabel : label}</button>
  )
}

/** Right-side slide-in drawer (portal, plain rgba scrim — no blur). `Esc`, scrim click and the close button dismiss it. */
export function SlideDrawer({ open, wide, title, subtitle, actions, tabs, activeTab, onTab, onClose, children, footer, className = '' }) {
  const panel = useRef(null), lastFocus = useRef(null)
  useEffect(() => {
    if (!open) return
    lastFocus.current = globalThis.document?.activeElement
    const win = globalThis.window, onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation?.(); onClose?.() } }
    win?.addEventListener?.('keydown', onKey)
    panel.current?.focus?.()
    return () => { win?.removeEventListener?.('keydown', onKey); lastFocus.current?.focus?.() }
  }, [open])
  if (!open || !body()) return null
  return createPortal(
    <div className="f-portal f-bg f-sdraw-wrap" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.() }}>
      <aside ref={panel} className={`f-pal f-sdraw${wide ? ' wide' : ''}${className ? ` ${className}` : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <header className="f-bar f-sdraw-hd">
          <div className="f-c f-sdraw-hd-t"><strong className="f-sdraw-title">{title}</strong>{subtitle && <QuietMeta items={[subtitle]} />}</div>
          <div className="f-r f-sdraw-acts">{actions}<button type="button" className="f-ib" aria-label="Close" onClick={onClose}><XIcon /></button></div>
        </header>
        {tabs?.length ? <div className="f-sdraw-tabs"><SegSwitch items={tabs} value={activeTab} onChange={onTab} ariaLabel={title} /></div> : null}
        <div className="f-sc f-sdraw-body">{children}</div>
        {footer ? <footer className="f-pkf f-sdraw-ft">{footer}</footer> : null}
      </aside>
    </div>, body())
}

/** Centered empty state: optional icon, one title, one line of description, at most one action. */
export function EmptyHint({ icon, title, desc, action, className = '' }) {
  return <div className={`f-em f-ehint${className ? ` ${className}` : ''}`}>{icon && <div className="f-ehint-ic" aria-hidden="true">{icon}</div>}{title && <strong>{title}</strong>}{desc && <span>{desc}</span>}{action && <div className="f-ehint-act">{action}</div>}</div>
}

const SHEET_TEXT = { en: { title: 'Keyboard shortcuts', close: 'Close' }, zh: { title: '键盘快捷键', close: '关闭' } }
const isMac = () => /mac/i.test(globalThis.navigator?.platform || '')
/** Default cheat sheet rows for `locale` (`zh`/`en`); `mod` is `⌘` on macOS and `Ctrl` elsewhere. */
export function DEFAULT_SHORTCUTS(locale = 'en') {
  const zh = isZh(locale), mod = isMac() ? '⌘' : 'Ctrl'
  return [
    { keys: [mod, 'K'], label: zh ? '打开命令面板' : 'Open command palette' },
    { keys: ['?'], label: zh ? '显示 / 隐藏快捷键' : 'Toggle this sheet' },
    { keys: ['↑', '↓'], label: zh ? '上下选择' : 'Navigate' },
    { keys: ['Enter'], label: zh ? '确认 / 发送' : 'Confirm / send' },
    { keys: ['Shift', 'Enter'], label: zh ? '输入框换行' : 'New line in composer' },
    { keys: ['Ctrl', 'Shift', 'Esc'], label: zh ? '释放终端键盘' : 'Release terminal keyboard' },
    { keys: ['Esc'], label: zh ? '关闭浮层' : 'Close overlay' },
  ]
}

/** `?` keyboard cheat sheet (portal modal). `shortcuts` is an array of `{ keys, label }` or `(locale) => rows`. */
export function ShortcutSheet({ open, locale = 'en', onClose, shortcuts, title }) {
  const T = isZh(locale) ? SHEET_TEXT.zh : SHEET_TEXT.en
  const panel = useRef(null), lastFocus = useRef(null)
  useEffect(() => {
    if (!open) return
    lastFocus.current = globalThis.document?.activeElement
    const win = globalThis.window, onKey = (e) => { if (e.key === 'Escape' || e.key === '?') { e.preventDefault?.(); onClose?.() } }
    win?.addEventListener?.('keydown', onKey)
    panel.current?.focus?.()
    return () => { win?.removeEventListener?.('keydown', onKey); lastFocus.current?.focus?.() }
  }, [open])
  if (!open || !body()) return null
  const rows = typeof shortcuts === 'function' ? shortcuts(locale) : shortcuts || DEFAULT_SHORTCUTS(locale)
  return createPortal(
    <div className="f-portal f-bg f-ksh-wrap" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.() }}>
      <div ref={panel} className="f-pal f-ksh" role="dialog" aria-modal="true" aria-label={title || T.title} tabIndex={-1}>
        <header className="f-bar f-ksh-hd"><strong>{title || T.title}</strong><button type="button" className="f-ib" aria-label={T.close} onClick={onClose}><XIcon /></button></header>
        <ul className="f-ksh-list">{rows.map((r, i) => <li key={i} className="f-ksh-row"><span>{r.label}</span><span className="f-ksh-keys">{(r.keys || []).map((k, j) => <kbd key={j}>{k}</kbd>)}</span></li>)}</ul>
      </div>
    </div>, body())
}
