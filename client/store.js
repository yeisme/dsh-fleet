/** Single unified `useSyncExternalStore` store for ACP, Herdr, Cmd+K Palette & 0ms engine switch. */
import { useSyncExternalStore } from 'react'

const SEEN_KEY = 'dsh-fleet:seen:v4'
const loadSeen = () => { try { const r = JSON.parse(globalThis.localStorage?.getItem(SEEN_KEY) || '{}'); return r && typeof r === 'object' ? r : {} } catch { return {} } }
const saveSeen = (m) => { try { globalThis.localStorage?.setItem(SEEN_KEY, JSON.stringify(m)) } catch {} }

export function createFleetStore(sdk) {
  let state = {
    presets: [], bindings: new Map(), acpLoaded: false,
    machines: [], workspaces: [], agents: [], discoveredMachines: [],
    writePolicy: 'dsh-only', localOnline: false, updatedAt: 0, herdrLoaded: false, herdrError: null,
    seenMap: loadSeen(), selectedUid: null, watchedUid: null, activeFrame: null, frameLoading: false,
    shortcutLabel: '⌘K',
    palette: { open: false, view: 'jump', sessionId: null, workspaceId: null, cwd: '', query: '' },
  }
  let ctx = { sessionId: null, workspaceId: null, cwd: '' }, stopStream = null
  const ls = new Set()
  const pub = (p) => { state = { ...state, ...p }; ls.forEach((f) => { try { f() } catch {} }) }

  const onSnap = (d) => {
    if (!d) return
    const bindings = new Map()
    ;(d.bindings || []).forEach((b) => b?.sessionId && bindings.set(b.sessionId, b))
    pub({ presets: d.presets || state.presets, bindings, acpLoaded: true })
  }
  const upsertBinding = (b) => b?.sessionId && pub({ bindings: new Map(state.bindings).set(b.sessionId, b), acpLoaded: true })
  const onHerdr = (d) => {
    if (!d) return
    const agents = d.agents || [], seenMap = { ...state.seenMap }
    let dirty = false
    for (const a of agents) if (a.uid && seenMap[a.uid] === undefined && a.completionSeq > 0) { seenMap[a.uid] = a.completionSeq; dirty = true }
    if (dirty) saveSeen(seenMap)
    pub({
      machines: d.machines || state.machines, workspaces: d.workspaces || state.workspaces, agents,
      discoveredMachines: d.discoveredMachines || state.discoveredMachines, writePolicy: d.writePolicy || state.writePolicy,
      localOnline: !!d.localOnline, updatedAt: d.updatedAt || Date.now(), herdrLoaded: true, herdrError: d.error || null, seenMap,
    })
  }
  const seenOf = (uid, seq) => {
    if (!uid || !(seq > 0) || (state.seenMap[uid] || 0) >= seq) return state.seenMap
    const m = { ...state.seenMap, [uid]: seq }; saveSeen(m); return m
  }
  const onFrame = (f) => f && (!state.watchedUid || !f.uid || f.uid === state.watchedUid) && pub({ activeFrame: f, frameLoading: false, seenMap: seenOf(f.uid, f.agent?.completionSeq) })

  const refreshAcp = () => Promise.all([sdk.getAcpPresets(), sdk.getAcpBindings()]).then(([p, b]) => onSnap({ presets: p?.presets, bindings: b?.bindings })).catch(() => {})
  const refreshHerdr = (p) => sdk.getHerdrState(p).then((r) => (onHerdr(r), r)).catch((e) => (pub({ herdrLoaded: true, herdrError: String(e?.message ?? e) }), null))

  const start = () => {
    if (stopStream) return stopStream
    const stop = sdk.connectStream({ onAcpSnapshot: onSnap, onAcpBinding: upsertBinding, onHerdrState: onHerdr, onHerdrFrame: onFrame })
    const fb = setTimeout(() => { if (!state.acpLoaded) void refreshAcp(); if (!state.herdrLoaded) void refreshHerdr() }, 600)
    return (stopStream = () => { clearTimeout(fb); stop(); stopStream = null })
  }

  const watchAgent = (uid) => {
    const target = uid || null, ag = target && state.agents.find((a) => a.uid === target), chg = target !== state.watchedUid
    pub({
      ...(target ? { selectedUid: target } : {}), watchedUid: target, seenMap: seenOf(target, ag?.completionSeq),
      ...(chg ? { activeFrame: target && state.activeFrame?.uid === target ? state.activeFrame : null, frameLoading: !!target } : {}),
    })
    if (chg) void sdk.setWatch(target).then((r) => r?.frame && onFrame(r.frame)).catch(() => {})
  }

  async function switchEngine(sessionId, targetEngine, { preset, modelId, reasoningEffort } = {}) {
    if (!sessionId) throw new Error('missing sessionId')
    const prev = state.bindings.get(sessionId) || null, p = preset || state.presets.find((x) => x.id === targetEngine)
    const opt = targetEngine === 'dsh-native'
      ? { ...(prev || {}), sessionId, activeEngine: 'dsh-native', shared: true, status: 'ready', error: null }
      : { ...(prev || {}), ...(p?.cachedCatalog || {}), sessionId, presetId: p?.id || targetEngine, activeEngine: p?.id || targetEngine, engineLabel: p?.label || targetEngine, family: p?.family || 'custom', shared: true, readonly: false, status: 'ready', error: null }
    upsertBinding(opt)
    try {
      const r = await sdk.switchEngine(sessionId, { targetEngine, ...(modelId ? { modelId } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) })
      if (r?.binding) upsertBinding(r.binding)
      return r?.binding || opt
    } catch (e) {
      const b = new Map(state.bindings); prev ? b.set(sessionId, prev) : b.delete(sessionId); pub({ bindings: b }); throw e
    }
  }

  const openPalette = (o = {}) => {
    const sid = o.sessionId !== undefined ? o.sessionId : ctx.sessionId, b = sid ? state.bindings.get(sid) : null
    pub({ palette: { open: true, view: o.view || 'jump', sessionId: sid || null, workspaceId: o.workspaceId !== undefined ? o.workspaceId : (b?.workspaceId || ctx.workspaceId || null), cwd: o.cwd !== undefined ? o.cwd : (b?.cwd || ctx.cwd || ''), query: o.query ?? '' } })
  }
  const closePalette = () => state.palette.open && pub({ palette: { ...state.palette, open: false, query: '' } })

  return {
    sdk, start, upsertBinding, refreshAcp, refreshHerdr, watchAgent, switchEngine, openPalette, closePalette,
    setPaletteView: (view) => pub({ palette: { ...state.palette, view } }),
    togglePalette: (o = {}) => (state.palette.open && (!o.view || state.palette.view === o.view) ? closePalette() : openPalette(o)),
    setShortcutLabel: (shortcutLabel) => pub({ shortcutLabel }),
    setActiveSession: (sessionId, c = {}) => { if (sessionId) ctx = { sessionId, workspaceId: c.workspaceId ?? ctx.workspaceId, cwd: c.cwd ?? ctx.cwd } },
    subscribe: (f) => (ls.add(f), () => ls.delete(f)),
    getSnapshot: () => state,
    getBinding: (sid) => (sid ? state.bindings.get(sid) || null : null),
  }
}

export const useFleetStore = (store) => useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
