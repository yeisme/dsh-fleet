/** dsh-fleet v0.8.0 client entry: DSH 0.2.2-rc.5 official slots, right sidebar Herdr tab, native runtime chip & monitor console. */
import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import {
  createComposerRuntimeChip,
  createEngineModelOption,
  createHeaderBadge,
  createHerdrHeaderUtility,
  createHeroRuntimePicker,
  createInlineAlert,
  createSidebarLeading,
  installModelBridge,
} from './engine-bar.jsx'
import { HerdrMonitorConsole } from './herdr-console.jsx'
import { createHerdrRightTab, createHerdrRightTabTitle } from './herdr-right-tab.jsx'
import { bt, Btn, d as dv, Dot, ensureStyles, errText, Glyph, h, inj, SafeBoundary, s as sp } from './icons.jsx'
import { createCommandPalette } from './palette.jsx'
import { createFleetClient } from './sdk.js'
import { createFleetStore, useFleetStore } from './store.js'

export const inject = []

const createToastHost = ({ store }) => function FleetToasts() {
  const snap = useFleetStore(store)
  useEffect(() => { if (snap.toasts.length) ensureStyles() }, [snap.toasts.length > 0])
  if (!snap.toasts.length || !globalThis.document?.body) return null
  return createPortal(
    dv({ className: 'f-portal f-toasts', role: 'status', 'aria-live': 'polite' }, snap.toasts.map((t) => dv({ key: t.id, className: `f-toast f-toast--${t.tone}` },
      t.tone === 'ok' ? sp('f-ok', h(Glyph, { name: 'check', size: 13 })) : t.tone === 'err' ? sp('f-er', h(Glyph, { name: 'alert', size: 13 })) : h(Dot, { s: 'unread-done' }),
      sp('f-tr f-g', t.msg),
      t.action && bt('f-tact', { onClick: () => { store.dismissToast(t.id); t.action.run() } }, t.action.label),
      h(Btn, { icon: true, xs: true, ic: 'close', ics: 11, 'aria-label': 'Close', onClick: () => store.dismissToast(t.id) }),
    ))),
    document.body,
  )
}

const WEB_KEYS = [
  { code: 'KeyK', modifiers: ['primary', 'shift'] },
  { code: 'KeyJ', modifiers: ['primary', 'shift'] },
  { code: 'KeyE', modifiers: ['primary', 'shift'] },
]

function pickWebKey(sc) {
  for (const cand of WEB_KEYS) {
    if (typeof sc?.describeBinding !== 'function') return cand
    try { const r = sc.describeBinding(cand); if (!r?.issue && !r?.conflicts?.length) return cand } catch {}
  }
  return WEB_KEYS[0]
}

export function apply(ctx) {
  const sdk = createFleetClient(), store = createFleetStore(sdk), stop = store.start()
  ctx.effect?.(() => () => stop())

  const isMac = /mac/i.test(globalThis.navigator?.platform || '')
  store.setShortcutLabel(isMac ? '⌘K' : 'Ctrl+K')
  const onKey = (e) => {
    if (e.isComposing || e.shiftKey || e.altKey || e.code !== 'KeyK') return
    if (e.metaKey || e.ctrlKey) { e.preventDefault(); store.togglePalette({ view: 'jump' }) }
  }
  if (typeof globalThis.window?.addEventListener === 'function') {
    window.addEventListener('keydown', onKey, true)
    ctx.effect?.(() => () => window.removeEventListener('keydown', onKey, true))
  }

  const fx = (s, fn) => s?.effect?.(fn)
  let uiWs = null, layout = null, sidebarRight = null
  const safeGet = (k) => { try { return ctx[k] } catch { return null } }
  sidebarRight = safeGet('sidebarRight')
  inj(ctx, 'uiWorkspace', (s) => { uiWs = s.uiWorkspace; fx(s, () => () => { if (uiWs === s.uiWorkspace) uiWs = null }) })
  inj(ctx, 'layout', (s) => { layout = s.layout; fx(s, () => () => { if (layout === s.layout) layout = null }) })
  inj(ctx, 'sidebarRight', (s) => { sidebarRight = s.sidebarRight || sidebarRight; fx(s, () => () => { if (sidebarRight === s.sidebarRight) sidebarRight = null }) })
  const getWs = () => uiWs, getLayout = () => layout, getSidebarRight = () => sidebarRight || safeGet('sidebarRight')

  const toggleHerdr = (sid) => {
    const sr = getSidebarRight()
    if (sr && typeof sr.openTab === 'function') {
      try {
        const tabs = typeof sr.tabsIn === 'function' ? sr.tabsIn(sid) : []
        const openTab = Array.isArray(tabs) ? tabs.find((t) => t?.kind === 'dsh-fleet.herdr' || t?.id === 'dsh-fleet.herdr') : null
        if (openTab && typeof sr.hide === 'function') { sr.hide(openTab.id); return }
        sr.openTab('dsh-fleet.herdr')
        return
      } catch {}
    }
    getLayout()?.selectPanel?.('fleet')
  }

  const makeIcon = (name) => ({ size }) => { useEffect(() => { ensureStyles() }, []); return h(Glyph, { name, size: size ?? 16 }) }
  const rightTabDef = {
    id: 'dsh-fleet.herdr', kind: 'dsh-fleet.herdr', title: () => 'Herdr',
    guide: [{ id: 'herdr', order: 20, title: () => 'Herdr', description: () => 'Monitor workspace agents', icon: makeIcon('panel') }],
  }
  let rtOn = false
  const regRt = (v) => { if (rtOn || typeof v?.register !== 'function') return null; rtOn = true; const u = v.register(rightTabDef); return () => { rtOn = false; u?.() } }
  const dt = safeGet('sidebarRightTabs')
  if (dt) fx(ctx, () => regRt(dt))
  inj(ctx, 'sidebarRightTabs', (s) => fx(s, () => regRt(s.sidebarRightTabs)))

  installModelBridge(ctx, store)

  inj(ctx, 'shortcuts', (s) => {
    if (typeof s.shortcuts?.register !== 'function') return
    const mac = s.shortcuts.platform === 'macos' || s.shortcuts.platform === 'mac' || isMac
    store.setShortcutLabel(mac ? '⌘K' : 'Ctrl+K')
    const desk = { code: 'KeyK', modifiers: ['primary'] }, web = pickWebKey(s.shortcuts)
    fx(s, () => s.shortcuts.register({
      id: 'dsh-fleet.palette', label: () => 'Open dsh-fleet command palette', aliases: ['fleet', 'agent', 'herdr'],
      defaults: { 'desktop:macos': desk, 'desktop:windows': desk, 'desktop:linux': desk, 'web:macos': web, 'web:windows': web, 'web:linux': web },
      regions: ['page', 'editable'], modals: [],
      resolve: () => ({ status: 'handled', run: () => store.togglePalette({ view: 'jump' }) }),
    }))
  })

  try {
    ctx.on?.('command/executed', (sid, cmd, res) => {
      if (res?.kind !== 'success') return
      const b = store.getBinding(sid), base = { sessionId: sid, workspaceId: b?.workspaceId || null, cwd: b?.cwd || '' }, txt = String(res.text || '')
      if (cmd === 'fleet-import') store.openPalette({ view: 'import', ...base, query: txt.match(/筛选：([^）]+)/)?.[1]?.trim() || '' })
      else if (cmd === 'fleet-handoff' && sid) store.openPalette({ view: 'handoff', ...base })
      else if (cmd === 'fleet-engine' && sid) {
        const t = (txt.match(/引擎指令：(\S+)/)?.[1] || '').toLowerCase()
        if (!t) return store.openPalette({ view: 'handoff', ...base })
        if (t === 'dsh' || t === 'native') return !sid.startsWith('fleet-acp-') ? void store.switchEngine(sid, 'dsh-native').then(() => store.toast('Switched to DSH Native', 'ok')).catch((e) => store.toast(errText(e), 'err')) : getWs()?.startSession?.(b?.workspaceId || undefined)
        const p = store.getSnapshot().presets.find((x) => x.installed && (x.id === t || x.family === t || x.id.startsWith(`${t}-`)))
        if (!p) return
        const fork = () => sdk.forkSession({ sourceSessionId: sid, targetPresetId: p.id, workspaceId: base.workspaceId, cwd: base.cwd }).then((r) => { if (r?.binding) { store.upsertBinding(r.binding); getWs()?.openSession?.(r.binding.sessionId); store.toast(`Forked to ${p.label}`, 'ok') } }).catch((e) => store.toast(errText(e), 'err'))
        !sid.startsWith('fleet-acp-') ? void store.switchEngine(sid, p.id, { preset: p }).then(() => store.toast(`Switched to ${p.label}`, 'ok')).catch(fork) : void fork()
      }
    })
  } catch {}

  inj(ctx, 'contextMenus', (s) => {
    if (typeof s.contextMenus?.register !== 'function') return
    for (const m of [
      { id: 'dsh-fleet:import-history', target: 'workspace', order: 45, resolve: (t) => [{ id: 'dsh-fleet:import-history-action', label: 'Import external history…', separatorBefore: true, run: () => store.openPalette({ view: 'import', workspaceId: t?.workspaceId || null, cwd: t?.path || '' }) }] },
      { id: 'dsh-fleet:session-handoff', target: 'sessionHeader', order: 150, resolve: ({ sessionId: sid }) => (sid ? [{ id: 'dsh-fleet:session-handoff-action', label: 'Handoff & portable export…', separatorBefore: true, run: () => store.openPalette({ view: 'handoff', sessionId: sid, cwd: store.getBinding(sid)?.cwd || '' }) }] : []) },
    ]) fx(s, () => s.contextMenus.register(m))
  })

  inj(ctx, 'slots', (s) => {
    const MainPanel = () => h(SafeBoundary, null, h(HerdrMonitorConsole, { store, getUiWorkspace: getWs }))
    const RightTab = createHerdrRightTab({ store, getUiWorkspace: getWs, getLayout })
    const WrappedRightTab = (props) => h(SafeBoundary, null, h(RightTab, props))
    const RightTabTitle = createHerdrRightTabTitle({ store })
    for (const [name, meta, comp] of [
      ['sidebar.panellist', { id: 'fleet', order: 25, label: 'Herdr' }, makeIcon('agents')],
      ['main', { key: 'fleet' }, MainPanel],
      ['sidebar.right.pane.tab', { id: 'dsh-fleet.herdr', key: 'dsh-fleet.herdr' }, WrappedRightTab],
      ['sidebar.right.pane.tab.title', { id: 'dsh-fleet.herdr', key: 'dsh-fleet.herdr' }, RightTabTitle],
      ['conversation.input.left', { id: 'dsh-fleet-runtime-chip', order: 20 }, createComposerRuntimeChip({ store, getUiWorkspace: getWs, onToggleHerdr: toggleHerdr })],
      ['conversation.hero.options', { id: 'dsh-fleet-hero-runtime', order: 20 }, createHeroRuntimePicker({ store, getUiWorkspace: getWs })],
      ['conversation.session.header.utilities', { id: 'dsh-fleet-herdr-toggle', order: -6 }, createHerdrHeaderUtility({ store, onToggleHerdr: toggleHerdr })],
      ['conversation.input.model.options', { id: 'dsh-fleet-engine', order: 90 }, createEngineModelOption({ store, getUiWorkspace: getWs })],
      ['conversation.input.dock', { id: 'dsh-fleet-acp-alert', order: 20 }, createInlineAlert({ store })],
      ['conversation.session.header.actions', { id: 'dsh-fleet-acp-badge', order: 30 }, createHeaderBadge({ store, getUiWorkspace: getWs })],
      ['sidebar.session.row.leading', { id: 'dsh-fleet-acp-leading', order: 10 }, createSidebarLeading({ store })],
      ['shell.overlay', { id: 'dsh-fleet-palette', order: 60 }, createCommandPalette({ store, getUiWorkspace: getWs, getLayout })],
      ['shell.overlay', { id: 'dsh-fleet-toasts', order: 70 }, createToastHost({ store })],
    ]) fx(s, () => s.slots.inject(name, () => s.slots.register({ name, ...meta }, comp)))
  })
}
