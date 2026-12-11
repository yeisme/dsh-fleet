/** Single unified `useSyncExternalStore` store for ACP, Herdr, Cmd+K Palette & 0ms engine switch. */
import { useSyncExternalStore } from 'react'
import { detectLocale, saveLocale, t } from './i18n.js'
import { playCue } from './kit/audio.js'
import { attentionState } from './kit/format.js'

export function summarizeAgents(agents = [], seenMap = {}) {
  let needsYou = 0, unreadDone = 0, running = 0, idle = 0, error = 0
  for (const a of agents) {
    const k = attentionState(a, seenMap)
    if (k === 'approval') needsYou += 1
    else if (k === 'error') error += 1
    else if (k === 'unread-done') unreadDone += 1
    else if (k === 'running') running += 1
    else idle += 1
  }
  return { total: agents.length, needsYou, error, unreadDone, running, idle }
}

export function herdrBadge(snap) {
  const sum = summarizeAgents(snap.agents, snap.seenMap), count = sum.needsYou + sum.running > 0 ? sum.needsYou + sum.running : sum.total
  const dot = sum.needsYou > 0 ? 'approval' : sum.running > 0 ? 'running' : snap.localOnline ? 'idle' : 'offline'
  return { sum, count, dot, label: count > 0 ? `Herdr · ${count}` : 'Herdr' }
}

const SEEN_KEY = 'dsh-fleet:seen:v4'
const loadSeen = () => { try { const r = JSON.parse(globalThis.localStorage?.getItem(SEEN_KEY) || '{}'); return r && typeof r === 'object' ? r : {} } catch { return {} } }
const saveSeen = (m) => { try { globalThis.localStorage?.setItem(SEEN_KEY, JSON.stringify(m)) } catch {} }

export function createFleetStore(sdk) {
  let state = {
    presets: [], bindings: new Map(), acpLoaded: false,
    machines: [], workspaces: [], agents: [], discoveredMachines: [],
    runs: [], runsLoaded: false, activeRunId: null, wbMode: 'threads', locale: detectLocale(),
    activeWorkspaceCwd: '', activeWorkspaceId: null,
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
    if (state.herdrLoaded) {
      const prevMap = new Map(state.agents.map((a) => [a.uid, attentionState(a, state.seenMap)]))
      let cue = ''
      for (const a of agents) {
        const nextSt = attentionState(a, seenMap), prevSt = prevMap.get(a.uid)
        if (nextSt === 'approval' && prevSt !== 'approval') { cue = 'approval'; break }
        if (nextSt === 'error' && prevSt !== 'error' && !cue) cue = 'error'
        if (nextSt === 'unread-done' && prevSt === 'running' && !cue) cue = 'done'
      }
      if (cue) playCue(cue)
    }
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

  const actAgent = async (uid, p, chk = true) => {
    const ag = state.agents.find((a) => a.uid === uid), fr = state.activeFrame?.uid === uid ? state.activeFrame : null, rev = fr?.revision ?? ag?.revision
    try {
      const res = await sdk.actHerdr({ uid, ...(chk && rev !== undefined ? { expectRevision: rev } : {}), ...p })
      void refreshHerdr(); if (state.watchedUid === uid) void sdk.setWatch(uid).then((r) => r?.frame && onFrame(r.frame)).catch(() => {})
      return res
    } catch (e) { const msg = e?.status === 409 ? t(state.locale, 'wsl') : String(e?.message ?? e); toast(msg, 'err'); throw Object.assign(new Error(msg), { raw: e }) }
  }
  const approveAgent = (ag, allow = true) => {
    const fr = state.activeFrame?.uid === ag.uid ? state.activeFrame : null, opts = Array.isArray(fr?.options) ? fr.options : (fr?.approval?.options || ag.options || [])
    const pick = allow ? (opts.find((o) => !o.danger) || opts[0]) : (opts.find((o) => o.danger) || opts[opts.length - 1])
    return actAgent(ag.uid, { kind: 'answer', keys: pick?.sendKeys || (allow ? ['1', 'enter'] : ['n', 'enter']) }, true).then((r) => { toast(t(state.locale, 'snX', { x: t(state.locale, allow ? 'halw' : 'hdny') }), 'ok'); return r })
  }
  const takeOverAgent = async (uid, getUiWs) => {
    const r = await sdk.importHerdr({ uid })
    if (r?.binding) { upsertBinding(r.binding); getUiWs?.()?.openSession?.(r.binding.sessionId); toast(t(state.locale, 'okD', { x: t(state.locale, 'htko') }), 'ok') }
    return r
  }
  const focusAgent = async (ag) => {
    if (!ag) return
    if (!ag.remote) { await sdk.manageHerdr({ action: 'focus', uid: ag.uid }); toast(t(state.locale, 'okD', { x: t(state.locale, 'fc') }), 'ok') }
    else if (ag.attachCommand) { try { await globalThis.navigator?.clipboard?.writeText?.(ag.attachCommand); toast(t(state.locale, 'cpX', { x: ag.attachCommand }), 'ok') } catch { toast(ag.attachCommand, 'info') } }
  }
  const reconnectHerdr = async () => { const [r] = await Promise.all([refreshHerdr({ discover: '1' }), refreshRuns()]); toast(t(state.locale, r?.localOnline ? 'wlo' : 'wln'), r?.localOnline ? 'ok' : 'info'); return r }

  return {
    sdk, start, upsertBinding, refreshAcp, refreshHerdr, refreshRuns, refreshDoctor, refreshLicense, upsertRun, removeRun, watchAgent, switchEngine, openPalette, closePalette, toast, dismissToast,
    actAgent, approveAgent, takeOverAgent, focusAgent, reconnectHerdr,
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
    setActiveWorkspace: (cwd, workspaceId = null) => {
      const nextCwd = String(cwd || '').trim(), nextWsId = workspaceId ?? state.activeWorkspaceId
      if (nextCwd !== state.activeWorkspaceCwd || nextWsId !== state.activeWorkspaceId) {
        pub({ activeWorkspaceCwd: nextCwd, activeWorkspaceId: nextWsId })
      }
    },
    setActiveSession: (sessionId, c = {}) => {
      if (!sessionId) return
      const b = state.bindings.get(sessionId)
      const nextWsId = c.workspaceId !== undefined ? c.workspaceId : (b?.workspaceId ?? ctx.workspaceId)
      const nextCwd = c.cwd !== undefined && c.cwd !== '' ? c.cwd : (b?.cwd || ctx.cwd)
      ctx = { sessionId, workspaceId: nextWsId, cwd: nextCwd }
      if (nextCwd !== state.activeWorkspaceCwd || nextWsId !== state.activeWorkspaceId) {
        pub({ activeWorkspaceCwd: String(nextCwd || '').trim(), activeWorkspaceId: nextWsId ?? null })
      }
    },
    subscribe: (f) => (ls.add(f), () => ls.delete(f)),
    getSnapshot: () => state,
    getBinding: (sid) => (sid ? state.bindings.get(sid) || null : null),
  }
}

export const useFleetStore = (store) => useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
