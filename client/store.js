/** Single unified `useSyncExternalStore` store for ACP, Herdr, Cmd+K Palette & 0ms engine switch. */
import { useSyncExternalStore } from 'react'
import { detectLocale, saveLocale, t } from './i18n.js'

const SEEN_KEY = 'dsh-fleet:seen:v4'
const loadSeen = () => { try { const r = JSON.parse(globalThis.localStorage?.getItem(SEEN_KEY) || '{}'); return r && typeof r === 'object' ? r : {} } catch { return {} } }
const saveSeen = (m) => { try { globalThis.localStorage?.setItem(SEEN_KEY, JSON.stringify(m)) } catch {} }

export function createFleetStore(sdk) {
  let state = {
    presets: [], bindings: new Map(), acpLoaded: false,
    machines: [], workspaces: [], agents: [], discoveredMachines: [],
    runs: [], runsLoaded: false, activeRunId: null, wbMode: 'threads', locale: detectLocale(),
    writePolicy: 'dsh-only', localOnline: false, updatedAt: 0, herdrLoaded: false, herdrError: null,
    seenMap: loadSeen(), selectedUid: null, watchedUid: null, activeFrame: null, frameLoading: false, diffFocus: null,
    doctor: null, license: null, shortcutLabel: '⌘K', toasts: [],
    palette: { open: false, view: 'jump', sessionId: null, workspaceId: null, cwd: '', query: '', createMode: 'single', template: null },
  }
  let ctx = { sessionId: null, workspaceId: null, cwd: '' }, stopStream = null, tSeq = 0, fSeq = 0
  const ls = new Set(), tTimers = new Map()
  const pub = (p) => { state = { ...state, ...p }; ls.forEach((f) => { try { f() } catch {} }) }

  const dismissToast = (id) => {
    const tm = tTimers.get(id); if (tm) { clearTimeout(tm); tTimers.delete(id) }
    if (state.toasts.some((t) => t.id === id)) pub({ toasts: state.toasts.filter((t) => t.id !== id) })
  }
  const toast = (msg, tone = 'info', action = null) => {
    const text = String(msg || '').trim()
    if (!text) return null
    const id = ++tSeq, act = action && typeof action.run === 'function' ? { label: String(action.label || t(state.locale, 'vw')), run: action.run } : null
    const next = [...state.toasts, { id, msg: text, tone: tone === 'ok' || tone === 'err' ? tone : 'info', action: act }]
    while (next.length > 3) { const drop = next.shift(); const tm = tTimers.get(drop.id); if (tm) { clearTimeout(tm); tTimers.delete(drop.id) } }
    pub({ toasts: next })
    tTimers.set(id, setTimeout(() => dismissToast(id), act ? 4600 : 2800))
    return id
  }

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
  const onRuns = (d) => {
    const runs = Array.isArray(d?.runs) ? d.runs : (Array.isArray(d) ? d : null)
    if (!runs) return
    const activeRunId = state.activeRunId && runs.some((r) => r.id === state.activeRunId) ? state.activeRunId : (runs.find((r) => !r.archived)?.id || runs[0]?.id || null)
    pub({ runs, runsLoaded: true, activeRunId })
  }
  const upsertRun = (run, select = false) => {
    if (!run?.id) return
    const exists = state.runs.some((r) => r.id === run.id)
    const runs = exists ? state.runs.map((r) => (r.id === run.id ? run : r)) : [run, ...state.runs]
    pub({ runs, runsLoaded: true, activeRunId: select || !state.activeRunId ? run.id : state.activeRunId })
  }
  const removeRun = (id) => {
    const runs = state.runs.filter((r) => r.id !== id)
    pub({ runs, activeRunId: state.activeRunId === id ? (runs.find((r) => !r.archived)?.id || runs[0]?.id || null) : state.activeRunId })
  }

  const refreshAcp = () => Promise.all([sdk.getAcpPresets(), sdk.getAcpBindings()]).then(([p, b]) => onSnap({ presets: p?.presets, bindings: b?.bindings })).catch(() => {})
  const refreshHerdr = (p) => sdk.getHerdrState(p).then((r) => (onHerdr(r), r)).catch((e) => (pub({ herdrLoaded: true, herdrError: String(e?.message ?? e) }), null))
  const refreshRuns = () => sdk.getRuns().then((r) => (onRuns(r), r)).catch(() => (pub({ runsLoaded: true }), null))
  const refreshDoctor = () => sdk.getDoctor().then((doctor) => (pub({ doctor }), doctor))
  const refreshLicense = () => sdk.getLicense().then((r) => { const license = r?.license || null; pub({ license }); return license })

  const start = () => {
    if (stopStream) return stopStream
    const stop = sdk.connectStream({ onAcpSnapshot: onSnap, onAcpBinding: upsertBinding, onHerdrState: onHerdr, onHerdrFrame: onFrame, onHerdrRuns: onRuns })
    const fb = setTimeout(() => { if (!state.acpLoaded) void refreshAcp(); if (!state.herdrLoaded) void refreshHerdr(); if (!state.runsLoaded) void refreshRuns() }, 600)
    return (stopStream = () => { clearTimeout(fb); tTimers.forEach((t) => clearTimeout(t)); tTimers.clear(); stop(); stopStream = null })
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
    pub({ palette: { open: true, view: o.view || 'jump', sessionId: sid || null, workspaceId: o.workspaceId !== undefined ? o.workspaceId : (b?.workspaceId || ctx.workspaceId || null), cwd: o.cwd !== undefined ? o.cwd : (b?.cwd || ctx.cwd || ''), query: o.query ?? '', createMode: o.createMode || (o.template ? 'parallel' : 'single'), template: o.template || null } })
  }
  const closePalette = () => state.palette.open && pub({ palette: { ...state.palette, open: false, query: '', template: null } })

  return {
    sdk, start, upsertBinding, refreshAcp, refreshHerdr, refreshRuns, refreshDoctor, refreshLicense, upsertRun, removeRun, watchAgent, switchEngine, openPalette, closePalette, toast, dismissToast,
    setLicense: (license) => pub({ license: license || null }),
    setLocale: (lang) => { const locale = saveLocale(lang); if (locale !== state.locale) pub({ locale }); return locale },
    setWbMode: (wbMode) => pub({ wbMode: wbMode === 'runs' ? 'runs' : 'threads' }),
    selectRun: (activeRunId) => pub({ activeRunId: activeRunId || null }),
    focusDiffFile: (uid, file = '', line = null) => {
      if (!uid) return
      const n = Number(line)
      pub({ diffFocus: { uid, file: String(file || ''), line: Number.isFinite(n) && n > 0 ? Math.floor(n) : null, seq: ++fSeq } })
    },
    clearDiffFocus: () => state.diffFocus && pub({ diffFocus: null }),
    refreshFrame: (uid) => uid && sdk.setWatch(uid).then((r) => r?.frame && onFrame(r.frame)).catch(() => {}),
    setPresets: (presets) => Array.isArray(presets) && pub({ presets, acpLoaded: true }),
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
