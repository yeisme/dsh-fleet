/** dsh-fleet v0.5.0 client entry: 8 host slots, Parallel Runs board, Cmd+K palette, toast portal & `/fleet-*` commands. */
import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { createEngineModelOption, createHeaderBadge, createInlineAlert, createSidebarLeading, installModelBridge } from './engine-bar.jsx'
import { Btn, Dot, ensureStyles, errText, Glyph, inj, SafeBoundary } from './icons.jsx'
import { createCommandPalette } from './palette.jsx'
import { createFleetClient } from './sdk.js'
import { createFleetStore, useFleetStore } from './store.js'
import { FleetWorkbench } from './workbench.jsx'

export const inject = []

const createToastHost = ({ store }) => function FleetToasts() {
  const snap = useFleetStore(store)
  useEffect(() => { if (snap.toasts.length) ensureStyles() }, [snap.toasts.length > 0])
  if (!snap.toasts.length || !globalThis.document?.body) return null
  return createPortal(
    <div className="f-portal f-toasts" role="status" aria-live="polite">
      {snap.toasts.map((t) => (
        <div key={t.id} className={`f-toast f-toast--${t.tone}`}>
          {t.tone === 'ok' ? <span className="f-ok"><Glyph name="check" size={13} /></span>
            : t.tone === 'err' ? <span className="f-er"><Glyph name="alert" size={13} /></span>
              : <Dot s="unread-done" />}
          <span className="f-tr f-g">{t.msg}</span>
          {t.action && <button type="button" className="f-tact" onClick={() => { store.dismissToast(t.id); t.action.run() }}>{t.action.label}</button>}
          <Btn icon xs aria-label="关闭提示" onClick={() => store.dismissToast(t.id)}><Glyph name="close" size={11} /></Btn>
        </div>
      ))}
    </div>,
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
    const inTerm = !!e.target?.classList?.contains?.('f-ks')
    if (e.metaKey || (!inTerm && e.ctrlKey)) { e.preventDefault(); store.togglePalette({ view: 'jump' }) }
  }
  if (typeof globalThis.window?.addEventListener === 'function') {
    window.addEventListener('keydown', onKey, true)
    ctx.effect?.(() => () => window.removeEventListener('keydown', onKey, true))
  }

  const fx = (s, fn) => s.effect?.(fn)
  let uiWs = null, layout = null
  inj(ctx, 'uiWorkspace', (s) => { uiWs = s.uiWorkspace; fx(s, () => () => { if (uiWs === s.uiWorkspace) uiWs = null }) })
  inj(ctx, 'layout', (s) => { layout = s.layout; fx(s, () => () => { if (layout === s.layout) layout = null }) })
  const getWs = () => uiWs, getLayout = () => layout

  installModelBridge(ctx, store)

  inj(ctx, 'shortcuts', (s) => {
    if (typeof s.shortcuts?.register !== 'function') return
    const mac = s.shortcuts.platform === 'macos' || s.shortcuts.platform === 'mac' || isMac
    store.setShortcutLabel(mac ? '⌘K' : 'Ctrl+K')
    const desk = { code: 'KeyK', modifiers: ['primary'] }, web = pickWebKey(s.shortcuts)
    fx(s, () => s.shortcuts.register({
      id: 'dsh-fleet.palette', label: () => '打开 dsh-fleet 命令面板', aliases: ['fleet', 'agent', '外部 agent'],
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
        if (t === 'dsh' || t === 'native') return !sid.startsWith('fleet-acp-') ? void store.switchEngine(sid, 'dsh-native').then(() => store.toast('已切换至 DSH 原生', 'ok')).catch((e) => store.toast(errText(e), 'err')) : getWs()?.startSession?.(b?.workspaceId || undefined)
        const p = store.getSnapshot().presets.find((x) => x.installed && (x.id === t || x.family === t || x.id.startsWith(`${t}-`)))
        if (!p) return
        const fork = () => sdk.forkSession({ sourceSessionId: sid, targetPresetId: p.id, workspaceId: base.workspaceId, cwd: base.cwd }).then((r) => { if (r?.binding) { store.upsertBinding(r.binding); getWs()?.openSession?.(r.binding.sessionId); store.toast(`已分叉至 ${p.label}`, 'ok') } }).catch((e) => store.toast(errText(e), 'err'))
        !sid.startsWith('fleet-acp-') ? void store.switchEngine(sid, p.id, { preset: p }).then(() => store.toast(`已切换至 ${p.label}`, 'ok')).catch(fork) : void fork()
      }
    })
  } catch {}

  inj(ctx, 'contextMenus', (s) => {
    if (typeof s.contextMenus?.register !== 'function') return
    for (const m of [
      { id: 'dsh-fleet:import-history', target: 'workspace', order: 45, resolve: (t) => [{ id: 'dsh-fleet:import-history-action', label: '导入历史对话…', separatorBefore: true, run: () => store.openPalette({ view: 'import', workspaceId: t?.workspaceId || null, cwd: t?.path || '' }) }] },
      { id: 'dsh-fleet:session-handoff', target: 'sessionHeader', order: 150, resolve: ({ sessionId: sid }) => (sid ? [{ id: 'dsh-fleet:session-handoff-action', label: '交接与便携导出…', separatorBefore: true, run: () => store.openPalette({ view: 'handoff', sessionId: sid, cwd: store.getBinding(sid)?.cwd || '' }) }] : []) },
    ]) fx(s, () => s.contextMenus.register(m))
  })

  inj(ctx, 'slots', (s) => {
    const PanelIcon = ({ size }) => { useEffect(() => { ensureStyles() }, []); return <Glyph name="agents" size={size ?? 16} /> }
    const MainPanel = () => <SafeBoundary><FleetWorkbench store={store} getUiWorkspace={getWs} /></SafeBoundary>
    for (const [name, meta, comp] of [
      ['sidebar.panellist', { id: 'fleet', order: 25, label: '外部 Agent' }, PanelIcon],
      ['main', { key: 'fleet' }, MainPanel],
      ['conversation.input.model.options', { id: 'dsh-fleet-engine', order: 90 }, createEngineModelOption({ store, getUiWorkspace: getWs })],
      ['conversation.input.dock', { id: 'dsh-fleet-acp-alert', order: 20 }, createInlineAlert({ store })],
      ['conversation.session.header.actions', { id: 'dsh-fleet-acp-badge', order: 30 }, createHeaderBadge({ store, getUiWorkspace: getWs })],
      ['sidebar.session.row.leading', { id: 'dsh-fleet-acp-leading', order: 10 }, createSidebarLeading({ store })],
      ['shell.overlay', { id: 'dsh-fleet-palette', order: 60 }, createCommandPalette({ store, getUiWorkspace: getWs, getLayout })],
      ['shell.overlay', { id: 'dsh-fleet-toasts', order: 70 }, createToastHost({ store })],
    ]) fx(s, () => s.slots.inject(name, () => s.slots.register({ name, ...meta }, comp)))
  })
}
