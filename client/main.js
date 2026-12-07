/** dsh-fleet v0.4 client entry: 6 host slots, Cmd+K palette, conflict-free shortcuts & `/fleet-*` commands. */
import { useEffect } from 'react'
import { createEngineModelOption, createHeaderBadge, createInlineAlert, installModelBridge } from './engine-bar.jsx'
import { ensureStyles, Glyph, inj, SafeBoundary } from './icons.jsx'
import { createCommandPalette } from './palette.jsx'
import { createFleetClient } from './sdk.js'
import { createFleetStore } from './store.js'
import { FleetWorkbench } from './workbench.jsx'

export const inject = []

const KEYS = [
  ['KeyK', 0, '⌘K', 'Ctrl+K'],
  ['KeyJ', 1, '⌘⇧J', 'Ctrl+⇧J'],
  ['KeyE', 1, '⌘⇧E', 'Ctrl+⇧E'],
  ['KeyJ', 2, '⌘⌥J', 'Ctrl+Alt+J'],
]

function pickKey(sc) {
  const mac = sc?.platform === 'mac' || sc?.platform === 'darwin'
  const mk = (c, f, isMac) => ({ code: c, [isMac ? 'meta' : 'control']: true, ...(f === 1 ? { shift: true } : f === 2 ? { alt: true } : {}) })
  for (const [c, f, ml, ol] of KEYS) {
    const m = mk(c, f, true), o = mk(c, f, false), res = { mac: m, other: o, label: mac ? ml : ol }
    if (typeof sc?.describeBinding !== 'function') return res
    try { const r = sc.describeBinding(mac ? m : o); if (!r?.issue && !r?.conflicts?.length) return res } catch {}
  }
  return null
}

export function apply(ctx) {
  const sdk = createFleetClient(), store = createFleetStore(sdk), stop = store.start()
  ctx.effect?.(() => () => stop())

  const fx = (s, fn) => s.effect?.(fn)
  let uiWs = null, layout = null
  inj(ctx, 'uiWorkspace', (s) => { uiWs = s.uiWorkspace; fx(s, () => () => { if (uiWs === s.uiWorkspace) uiWs = null }) })
  inj(ctx, 'layout', (s) => { layout = s.layout; fx(s, () => () => { if (layout === s.layout) layout = null }) })
  const getWs = () => uiWs, getLayout = () => layout

  installModelBridge(ctx, store)

  inj(ctx, 'shortcuts', (s) => {
    const ch = typeof s.shortcuts?.register === 'function' ? pickKey(s.shortcuts) : null
    if (!ch) return
    store.setShortcutLabel(ch.label)
    fx(s, () => s.shortcuts.register({
      id: 'dsh-fleet.palette', label: () => '打开 dsh-fleet 命令面板', aliases: ['fleet', 'agent', '外部 agent'],
      defaults: { mac: ch.mac, windows: ch.other, linux: ch.other }, regions: ['page', 'editable'], modals: [],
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
        if (t === 'dsh' || t === 'native') return !sid.startsWith('fleet-acp-') ? void store.switchEngine(sid, 'dsh-native').catch(() => {}) : getWs()?.startSession?.(b?.workspaceId || undefined)
        const p = store.getSnapshot().presets.find((x) => x.installed && (x.id === t || x.family === t || x.id.startsWith(`${t}-`)))
        if (!p) return
        const fork = () => sdk.forkSession({ sourceSessionId: sid, targetPresetId: p.id, workspaceId: base.workspaceId, cwd: base.cwd }).then((r) => r?.binding && (store.upsertBinding(r.binding), getWs()?.openSession?.(r.binding.sessionId))).catch(() => {})
        !sid.startsWith('fleet-acp-') ? void store.switchEngine(sid, p.id, { preset: p }).catch(fork) : void fork()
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
      ['conversation.session.header.actions', { id: 'dsh-fleet-acp-badge', order: 30 }, createHeaderBadge({ store })],
      ['shell.overlay', { id: 'dsh-fleet-palette', order: 60 }, createCommandPalette({ store, getUiWorkspace: getWs, getLayout })],
    ]) fx(s, () => s.slots.inject(name, () => s.slots.register({ name, ...meta }, comp)))
  })
}
