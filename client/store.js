/** Unified `useSyncExternalStore` store for ACP sessions, Herdr, palette & 0ms engine switch. */
import { useSyncExternalStore } from 'react'
import { detectLocale, saveLocale, t } from './i18n.js'
import { playCue } from './kit/audio.js'
import { attentionState, redactText } from './kit/format.js'
import { createOperationId, normalizeSessionConflict, normalizeSyncCursor, redactOwnerLabel } from './sdk.js'

/** Session-operation states from the frozen ACP session contract. */
export const SESSION_OP_STATES = Object.freeze(['idle', 'accepted', 'sending', 'queued', 'awaiting_permission', 'switching', 'handing_off', 'resetting', 'completed', 'error', 'unknown', 'cancelled'])
/** States that own the session lock; a duplicate operationId in one of these must never re-send text. */
export const SESSION_OP_PENDING = Object.freeze(['sending', 'queued', 'awaiting_permission', 'switching', 'handing_off', 'resetting'])

const PEND = new Set(SESSION_OP_PENDING), SEEN_KEY = 'dsh-fleet:seen:v4', ATT = { approval: 1, error: 1, 'unread-done': 1, running: 1 }
const nn = (p) => Object.fromEntries(Object.entries(p || {}).filter(([, v]) => v != null))

export function summarizeAgents(agents = [], seenMap = {}) {
  const n = { approval: 0, error: 0, 'unread-done': 0, running: 0 }
  for (const a of agents) { const k = attentionState(a, seenMap); if (ATT[k]) n[k] += 1 }
  const busy = n.approval + n.error + n['unread-done'] + n.running
  return { total: agents.length, needsYou: n.approval, error: n.error, unreadDone: n['unread-done'], running: n.running, idle: agents.length - busy }
}

export function herdrBadge(snap) {
  const sum = summarizeAgents(snap.agents, snap.seenMap), n = sum.needsYou + sum.running, count = n || sum.total
  return { sum, count, dot: sum.needsYou ? 'approval' : sum.running ? 'running' : snap.localOnline ? 'idle' : 'offline', label: count ? `Herdr · ${count}` : 'Herdr' }
}

const loadSeen = () => { try { const r = JSON.parse(globalThis.localStorage?.getItem(SEEN_KEY) || '{}'); return r && typeof r === 'object' ? r : {} } catch { return {} } }
const saveSeen = (m) => { try { globalThis.localStorage?.setItem(SEEN_KEY, JSON.stringify(m)) } catch {} }

export function createFleetStore(sdk) {
  let st = {
    presets: [], bindings: new Map(), acpLoaded: false, acpError: null, machines: [], workspaces: [], agents: [], discoveredMachines: [], runs: [], runsLoaded: false, runsError: null,
    activeRunId: null, wbMode: 'threads', locale: detectLocale(), activeWorkspaceCwd: '', activeWorkspaceId: null, writePolicy: 'dsh-only',
    localOnline: false, updatedAt: 0, herdrLoaded: false, herdrError: null, seenMap: loadSeen(), selectedUid: null, watchedUid: null, activeFrame: null,
    frameLoading: false, frameError: null, diffFocus: null, doctor: null, license: null, shortcutLabel: '⌘K', toasts: [], sessionOps: new Map(), sessionLocks: new Map(),
    syncCursors: new Map(), sessionDrafts: new Map(), sessionSeen: new Map(),
    palette: { open: false, view: 'jump', sessionId: null, workspaceId: null, cwd: '', query: '', createMode: 'single', template: null },
  }
  let ctx = { sessionId: null, workspaceId: null, cwd: '' }, stopStream = null, tSeq = 0, fSeq = 0
  const subs = new Set(), timers = new Map()
  const pub = (p) => { st = { ...st, ...p }; subs.forEach((f) => { try { f() } catch {} }) }
  const mset = (key, fn) => (st[key] = fn(new Map(st[key])))

  const putOp = (op) => (st.sessionOps = new Map(st.sessionOps).set(op.operationId, op), op)
  const putLock = (sid, lock) => { if (!sid) return; const m = new Map(st.sessionLocks); lock ? m.set(sid, { ...lock, owner: redactOwnerLabel(lock.owner) }) : m.delete(sid); st.sessionLocks = m }
  const putSync = (sid, patch = {}) => { if (!sid) return null; const cur = st.syncCursors.get(sid) || { sessionId: sid, cursor: null, hostSeq: null, acpSeq: null, fleetSeq: null, state: null, digestHash: null, updatedAt: 0 }; const next = { ...cur, ...patch, sessionId: sid, updatedAt: Date.now() }; st.syncCursors = new Map(st.syncCursors).set(sid, next); return next }
  const seenOp = (sid, key) => { if (!sid || !key) return false; const old = st.sessionSeen.get(sid) || new Set(); if (old.has(key)) return true; st.sessionSeen = new Map(st.sessionSeen).set(sid, new Set(old).add(key)); return false }
  const putDraft = (sid, text) => { if (!sid) return ''; const m = new Map(st.sessionDrafts), v = String(text ?? ''); v ? m.set(sid, v) : m.delete(sid); st.sessionDrafts = m; return v }
  const absorb = (b) => { if (!b?.sessionId) return; if (b.lock !== undefined) putLock(b.sessionId, b.lock); if (b.sync || b.syncCursor) putSync(b.sessionId, normalizeSyncCursor(b.sync || b.syncCursor)) }

  const dismissToast = (id) => { const tm = timers.get(id); if (tm) { clearTimeout(tm); timers.delete(id) }; if (st.toasts.some((x) => x.id === id)) pub({ toasts: st.toasts.filter((x) => x.id !== id) }) }
  const toast = (msg, tone = 'info', action = null) => { const text = redactText(String(msg || '').trim()); if (!text) return null; const id = ++tSeq, act = typeof action?.run === 'function' ? { label: redactText(String(action.label || t(st.locale, 'vw'))), run: action.run } : null, next = [...st.toasts, { id, msg: text, tone: tone === 'ok' || tone === 'err' ? tone : 'info', action: act }]; while (next.length > 3) { const d = next.shift(), tm = timers.get(d.id); if (tm) { clearTimeout(tm); timers.delete(d.id) } }; pub({ toasts: next }); timers.set(id, setTimeout(() => dismissToast(id), act ? 4600 : 2800)); return id }

  const onSnap = (d) => { if (!d) return; const bindings = new Map(); for (const b of d.bindings || []) if (b?.sessionId) { bindings.set(b.sessionId, b); absorb(b) }; pub({ presets: d.presets || st.presets, bindings, acpLoaded: true, acpError: null }) }
  const upsertBinding = (b) => b?.sessionId && (absorb(b), pub({ bindings: new Map(st.bindings).set(b.sessionId, b), acpLoaded: true, acpError: null }))
  const onHerdr = (d) => {
    if (!d) return
    const agents = d.agents || [], seenMap = { ...st.seenMap }; let dirty = false
    for (const a of agents) if (a.uid && seenMap[a.uid] === undefined && a.completionSeq > 0) { seenMap[a.uid] = a.completionSeq; dirty = true }
    if (dirty) saveSeen(seenMap)
    if (st.herdrLoaded) { const prev = new Map(st.agents.map((a) => [a.uid, attentionState(a, st.seenMap)])); let cue = '' ; for (const a of agents) { const n = attentionState(a, seenMap), before = prev.get(a.uid); if (n === 'approval' && before !== 'approval') { cue = 'approval'; break }; if (n === 'error' && before !== 'error' && !cue) cue = 'error'; else if (n === 'unread-done' && before === 'running' && !cue) cue = 'done' }; if (cue) playCue(cue) }
    pub({ machines: d.machines || st.machines, workspaces: d.workspaces || st.workspaces, agents, discoveredMachines: d.discoveredMachines || st.discoveredMachines, writePolicy: d.writePolicy || st.writePolicy, localOnline: !!d.localOnline, updatedAt: d.updatedAt || Date.now(), herdrLoaded: true, herdrError: d.error ? redactText(d.error) : null, seenMap })
  }
  const seenOf = (uid, seq) => { if (!uid || !(seq > 0) || (st.seenMap[uid] || 0) >= seq) return st.seenMap; const m = { ...st.seenMap, [uid]: seq }; saveSeen(m); return m }
  const onFrame = (f) => f && (!st.watchedUid || !f.uid || f.uid === st.watchedUid) && pub({ activeFrame: f, frameLoading: false, frameError: null, seenMap: seenOf(f.uid, f.agent?.completionSeq) })
  const onRuns = (d) => { const runs = Array.isArray(d?.runs) ? d.runs : Array.isArray(d) ? d : null; if (!runs) return; const activeRunId = st.activeRunId && runs.some((r) => r.id === st.activeRunId) ? st.activeRunId : runs.find((r) => !r.archived)?.id || runs[0]?.id || null; pub({ runs, runsLoaded: true, runsError: null, activeRunId }) }
  const upsertRun = (run, select = false) => { if (!run?.id) return; const runs = st.runs.some((r) => r.id === run.id) ? st.runs.map((r) => r.id === run.id ? run : r) : [run, ...st.runs]; pub({ runs, runsLoaded: true, activeRunId: select || !st.activeRunId ? run.id : st.activeRunId }) }
  const removeRun = (id) => { const runs = st.runs.filter((r) => r.id !== id); pub({ runs, activeRunId: st.activeRunId === id ? runs.find((r) => !r.archived)?.id || runs[0]?.id || null : st.activeRunId }) }

  function sendSessionMessage(sessionId, o = {}) {
    const sid = String(sessionId || '').trim(); if (!sid) return Promise.reject(new Error('missing sessionId'))
    const existing = o.operationId && st.sessionOps.get(o.operationId), prev = !o.forceRetry && existing
    if (prev) { if (prev.state === 'completed') return Promise.resolve({ ok: true, replayed: true, ...(prev.receipt || {}), operationId: prev.operationId, sessionId: sid, state: 'completed' }); if (prev.promise) return prev.promise; if (PEND.has(prev.state)) return Promise.resolve({ ok: true, deduped: true, operationId: prev.operationId, sessionId: sid, state: prev.state, lock: st.sessionLocks.get(sid) || null, syncCursor: st.syncCursors.get(sid) || null }) }
    const text = String(o.text ?? '').trim(); if (!text) return Promise.reject(new Error('missing text'))
    const operationId = existing?.operationId || o.operationId || createOperationId(), op = { operationId, sessionId: sid, kind: o.kind || existing?.kind || 'message', text, source: o.source || existing?.source || 'host-composer', expectedRevision: o.expectedRevision ?? existing?.expectedRevision ?? null, state: 'sending', attempts: (existing?.attempts || 0) + 1, createdAt: existing?.createdAt || Date.now(), updatedAt: Date.now(), conflict: null, retryAfterMs: null, retryable: null, receipt: null, promise: null }
    putOp(op); pub({})
    const run = (async () => { try {
      const res = await sdk.sendSessionMessage(sid, { operationId, clientId: o.clientId ?? sdk.clientId, text, source: op.source, ...(op.expectedRevision !== null ? { expectedRevision: op.expectedRevision } : {}), submit: o.submit !== false }), state = SESSION_OP_STATES.includes(res?.state) && res.state !== 'idle' ? res.state : 'completed'
      putOp({ ...op, state, receipt: res || null, updatedAt: Date.now(), promise: null }); if (res?.binding) absorb(res.binding); putSync(sid, res?.syncCursor ? normalizeSyncCursor(res.syncCursor) : { state }); if (res?.lock !== undefined) putLock(sid, res.lock); putDraft(sid, ''); pub({}); return { ...(res || {}), ok: res?.ok !== false, operationId, sessionId: sid, state, deduped: false }
    } catch (e) {
      const c = normalizeSessionConflict(e), replay = c.conflict === 'operation_replay' ? c.receipt : null, state = c.conflict === 'session_busy' ? 'queued' : c.conflict === 'operation_replay' ? 'completed' : 'error'
      putOp({ ...op, state, conflict: c.conflict, retryAfterMs: c.retryAfterMs, retryable: c.retryable, receipt: replay, updatedAt: Date.now(), promise: null }); if (c.lock) putLock(sid, c.lock); if (c.conflict === 'session_revision_conflict') putSync(sid, { ...c.syncCursor, state: 'unknown' }); else if (c.syncCursor?.cursor != null) putSync(sid, c.syncCursor); pub({}); return { ok: false, replayed: !!replay, operationId, sessionId: sid, state, conflict: c.conflict || 'network_error', retryable: c.retryable, retryAfterMs: c.retryAfterMs, lock: c.lock || st.sessionLocks.get(sid) || null, syncCursor: st.syncCursors.get(sid) || null, ...(replay ? { receipt: replay } : {}) }
    } })()
    op.promise = run; return run
  }
  const retrySessionOperation = (id) => { const op = id && st.sessionOps.get(id); if (!op) return Promise.reject(new Error('unknown operationId')); if (op.state === 'completed') return Promise.resolve({ ok: true, replayed: true, ...(op.receipt || {}), operationId: id, sessionId: op.sessionId, state: 'completed' }); if (op.promise) return op.promise; return sendSessionMessage(op.sessionId, { operationId: id, text: op.text, source: op.source, expectedRevision: op.expectedRevision ?? undefined, forceRetry: true }) }
  const cancelSessionOperation = (id) => { const op = id && st.sessionOps.get(id); if (!op || op.state === 'completed') return op || null; putOp({ ...op, state: 'cancelled', updatedAt: Date.now(), promise: null }); if (st.sessionLocks.get(op.sessionId)?.operationId === id) putLock(op.sessionId, null); pub({}); return st.sessionOps.get(id) }
  function applySessionEvent(sessionId, event) {
    const ev = event && typeof event === 'object' ? event : null, sid = String(sessionId || ev?.sessionId || '').trim(); if (!sid || !ev) return false
    const seq = normalizeSyncCursor(ev), cur = st.syncCursors.get(sid); if (seq.cursor !== null && cur?.cursor != null && seq.cursor <= cur.cursor) return false; if (ev.eventId && seenOp(sid, `ev:${ev.eventId}`)) return false
    putSync(sid, seq); if (ev.operationId) { const op = st.sessionOps.get(ev.operationId), next = SESSION_OP_STATES.includes(ev.state) ? ev.state : null; if (op && next) putOp({ ...op, state: next, receipt: next === 'completed' ? ev.receipt || op.receipt : op.receipt, updatedAt: Date.now(), promise: next === 'completed' ? null : op.promise }) }; if (ev.lock !== undefined) putLock(sid, ev.lock); if (ev.binding?.sessionId) { st.bindings = new Map(st.bindings).set(ev.binding.sessionId, ev.binding); absorb(ev.binding) }; pub({}); return true
  }
  async function reconcileSession(sessionId, o = {}) {
    const sid = String(sessionId || '').trim(); if (!sid) throw new Error('missing sessionId'); const cursor = o.cursor ?? st.syncCursors.get(sid)?.cursor ?? null
    try { const res = await sdk.reconcileSession(sid, { cursor, clientId: o.clientId ?? sdk.clientId }); let applied = 0; for (const ev of Array.isArray(res?.events) ? res.events : []) if (applySessionEvent(sid, { sessionId: sid, ...ev })) applied++; if (res?.binding) absorb(res.binding); if (res?.lock !== undefined) putLock(sid, res.lock); putSync(sid, res?.syncCursor ? normalizeSyncCursor(res.syncCursor) : { state: res?.state || 'idle' }); pub({}); const sync = st.syncCursors.get(sid); return { ok: true, sessionId: sid, applied, cursor: sync?.cursor ?? cursor, state: sync?.state || 'idle', events: res?.events || [] } }
    catch (e) { const c = normalizeSessionConflict(e); putSync(sid, { state: 'unknown' }); pub({}); return { ok: false, sessionId: sid, applied: 0, cursor, state: 'unknown', conflict: c.conflict || 'network_error', retryable: c.retryable } }
  }

  const refreshAcp = () => Promise.all([sdk.getAcpPresets(), sdk.getAcpBindings()]).then(([p, b]) => onSnap({ presets: p?.presets, bindings: b?.bindings })).catch((e) => (pub({ acpError: redactText(String(e?.message ?? e)) }), null))
  const refreshHerdr = (p) => sdk.getHerdrState(p).then((r) => (onHerdr(r), r)).catch((e) => (pub({ herdrLoaded: true, herdrError: redactText(String(e?.message ?? e)) }), null))
  const refreshRuns = () => sdk.getRuns().then((r) => (onRuns(r), r)).catch((e) => (pub({ runsLoaded: true, runsError: redactText(String(e?.message ?? e)) }), null))
  const refreshDoctor = () => sdk.getDoctor().then((doctor) => (pub({ doctor }), doctor))
  const refreshLicense = () => sdk.getLicense().then((r) => { const license = r?.license || null; pub({ license }); return license })

  const start = () => {
    if (stopStream) return stopStream
    const stop = sdk.connectStream({ onAcpSnapshot: onSnap, onAcpBinding: upsertBinding, onAcpSessionEvent: (ev) => applySessionEvent(ev?.sessionId, ev), onHerdrState: onHerdr, onHerdrFrame: onFrame, onHerdrRuns: onRuns })
    const fb = setTimeout(() => { if (!st.acpLoaded) void refreshAcp(); if (!st.herdrLoaded) void refreshHerdr(); if (!st.runsLoaded) void refreshRuns() }, 600)
    return (stopStream = () => { clearTimeout(fb); timers.forEach((x) => clearTimeout(x)); timers.clear(); stop(); stopStream = null })
  }

  const refreshFrame = async (uid) => {
    if (!uid) return null
    pub({ frameLoading: true, frameError: null })
    try {
      const r = await sdk.setWatch(uid)
      if (r?.frame) onFrame(r.frame)
      else pub({ frameLoading: false, frameError: t(st.locale, 'er') })
      return r
    } catch (e) {
      const message = redactText(String(e?.message ?? e))
      pub({ frameLoading: false, frameError: message })
      return null
    }
  }
  const watchAgent = (uid) => {
    const target = uid || null, ag = target && st.agents.find((a) => a.uid === target), chg = target !== st.watchedUid
    pub({
      ...(target ? { selectedUid: target } : {}), watchedUid: target, seenMap: seenOf(target, ag?.completionSeq),
      ...(chg ? { activeFrame: target && st.activeFrame?.uid === target ? st.activeFrame : null, frameLoading: !!target } : {}),
    })
    if (chg) void refreshFrame(target)
  }

  async function switchEngine(sessionId, targetEngine, { preset, modelId, reasoningEffort } = {}) {
    if (!sessionId) throw new Error('missing sessionId')
    const prev = st.bindings.get(sessionId) || null, p = preset || st.presets.find((x) => x.id === targetEngine)
    const opt = targetEngine === 'dsh-native'
      ? { ...(prev || {}), sessionId, activeEngine: 'dsh-native', shared: true, status: 'ready', error: null }
      : { ...(prev || {}), ...(p?.cachedCatalog || {}), sessionId, presetId: p?.id || targetEngine, activeEngine: p?.id || targetEngine, engineLabel: p?.label || targetEngine, family: p?.family || 'custom', shared: true, readonly: false, status: 'ready', error: null }
    upsertBinding(opt)
    try {
      const r = await sdk.switchEngine(sessionId, { targetEngine, ...(modelId ? { modelId } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) })
      if (r?.binding) upsertBinding(r.binding)
      return r?.binding || opt
    } catch (e) {
      mset('bindings', (m) => (prev ? m.set(sessionId, prev) : m.delete(sessionId), m))
      pub({})
      throw e
    }
  }

  const openPalette = (o = {}) => {
    const sid = o.sessionId !== undefined ? o.sessionId : ctx.sessionId, b = sid ? st.bindings.get(sid) : null
    pub({ palette: { open: true, view: o.view || 'jump', sessionId: sid || null, workspaceId: o.workspaceId !== undefined ? o.workspaceId : b?.workspaceId || ctx.workspaceId || null, cwd: o.cwd !== undefined ? o.cwd : b?.cwd || ctx.cwd || '', query: o.query ?? '', createMode: o.createMode || (o.template ? 'parallel' : 'single'), template: o.template || null } })
  }
  const closePalette = () => st.palette.open && pub({ palette: { ...st.palette, open: false, query: '', template: null } })

  const actAgent = async (uid, p, chk = true) => {
    const ag = st.agents.find((a) => a.uid === uid), fr = st.activeFrame?.uid === uid ? st.activeFrame : null, rev = fr?.agent?.revision ?? ag?.revision
    try {
      const res = await sdk.actHerdr({ uid, ...(chk && rev !== undefined ? { expectRevision: rev } : {}), ...p })
      void refreshHerdr()
      if (st.watchedUid === uid) void refreshFrame(uid)
      return res
    } catch (e) {
      if (e?.status === 409) { void refreshHerdr(); if (st.watchedUid === uid) void refreshFrame(uid) }
      const msg = e?.status === 409 ? t(st.locale, 'wsl') : redactText(String(e?.message ?? e))
      toast(msg, 'err')
      throw Object.assign(new Error(msg), { raw: e })
    }
  }
  const approveAgent = (ag, allow = true) => {
    const fr = st.activeFrame?.uid === ag.uid ? st.activeFrame : null, opts = Array.isArray(fr?.options) ? fr.options : fr?.approval?.options || ag.options || []
    const pick = allow ? opts.find((o) => !o.danger) || opts[0] : opts.find((o) => o.danger) || opts[opts.length - 1]
    return actAgent(ag.uid, { kind: 'answer', keys: pick?.sendKeys || (allow ? ['1', 'enter'] : ['n', 'enter']) }, true).then((r) => { toast(t(st.locale, 'snX', { x: t(st.locale, allow ? 'halw' : 'hdny') }), 'ok'); return r })
  }
  const takeOverAgent = async (uid, getUiWs) => {
    const r = await sdk.importHerdr({ uid })
    if (r?.binding) { upsertBinding(r.binding); getUiWs?.()?.openSession?.(r.binding.sessionId); toast(t(st.locale, 'okD', { x: t(st.locale, 'htko') }), 'ok') }
    return r
  }
  const focusAgent = async (ag) => {
    if (!ag) return
    if (!ag.remote) { await sdk.manageHerdr({ action: 'focus', uid: ag.uid }); toast(t(st.locale, 'okD', { x: t(st.locale, 'fc') }), 'ok') }
    else if (ag.attachCommand) { try { await globalThis.navigator?.clipboard?.writeText?.(ag.attachCommand); toast(t(st.locale, 'cpX', { x: ag.attachCommand }), 'ok') } catch { toast(ag.attachCommand, 'info') } }
  }
  const reconnectHerdr = async () => { const [r] = await Promise.all([refreshHerdr({ discover: '1' }), refreshRuns()]); toast(t(st.locale, r?.localOnline ? 'wlo' : 'wln'), r?.localOnline ? 'ok' : 'info'); return r }

  const getMap = (key, dflt) => (id) => (id ? st[key].get(id) || dflt : dflt)
  const applyWs = (cwd, wsId) => { if (cwd !== st.activeWorkspaceCwd || wsId !== st.activeWorkspaceId) pub({ activeWorkspaceCwd: String(cwd || '').trim(), activeWorkspaceId: wsId ?? null }) }

  return {
    sdk, start, upsertBinding, refreshAcp, refreshHerdr, refreshRuns, refreshDoctor, refreshLicense, upsertRun, removeRun, watchAgent, switchEngine, openPalette, closePalette, toast, dismissToast,
    actAgent, approveAgent, takeOverAgent, focusAgent, reconnectHerdr,
    sendSessionMessage, retrySessionOperation, cancelSessionOperation, applySessionEvent, reconcileSession, createOperationId,
    getSessionOperation: getMap('sessionOps', null),
    getSessionOperations: (sid) => [...st.sessionOps.values()].filter((op) => !sid || op.sessionId === sid),
    getSessionLock: getMap('sessionLocks', null),
    getSessionSync: getMap('syncCursors', null),
    getSessionDraft: getMap('sessionDrafts', ''),
    setSessionDraft: (sid, text) => { const v = putDraft(String(sid || '').trim(), text); pub({}); return v },
    clearSessionDraft: (sid) => { putDraft(String(sid || '').trim(), ''); pub({}) },
    setLicense: (license) => pub({ license: license || null }),
    setLocale: (lang) => { const locale = saveLocale(lang); if (locale !== st.locale) pub({ locale }); return locale },
    setWbMode: (wbMode) => pub({ wbMode: wbMode === 'runs' ? 'runs' : 'threads' }),
    selectRun: (activeRunId) => pub({ activeRunId: activeRunId || null }),
    focusDiffFile: (uid, file = '', line = null) => {
      if (!uid) return
      const n = Number(line)
      pub({ diffFocus: { uid, file: String(file || ''), line: Number.isFinite(n) && n > 0 ? Math.floor(n) : null, seq: ++fSeq } })
    },
    clearDiffFocus: () => st.diffFocus && pub({ diffFocus: null }),
    refreshFrame,
    setPresets: (presets) => Array.isArray(presets) && pub({ presets, acpLoaded: true }),
    setPaletteView: (view) => pub({ palette: { ...st.palette, view } }),
    togglePalette: (o = {}) => (st.palette.open && (!o.view || st.palette.view === o.view) ? closePalette() : openPalette(o)),
    setShortcutLabel: (shortcutLabel) => pub({ shortcutLabel }),
    setActiveWorkspace: (cwd, workspaceId = null) => applyWs(String(cwd || '').trim(), workspaceId ?? st.activeWorkspaceId),
    setActiveSession: (sid, c = {}) => {
      if (!sid) return
      const b = st.bindings.get(sid), wsId = c.workspaceId !== undefined ? c.workspaceId : b?.workspaceId ?? ctx.workspaceId
      const cwd = c.cwd !== undefined && c.cwd !== '' ? c.cwd : b?.cwd || ctx.cwd
      ctx = { sessionId: sid, workspaceId: wsId, cwd }
      applyWs(cwd, wsId)
    },
    subscribe: (f) => (subs.add(f), () => subs.delete(f)),
    getSnapshot: () => st,
    getBinding: getMap('bindings', null),
  }
}

export const findRunContext = (runs, uid, activeId) => {
  const r = uid && Array.isArray(runs) && (runs.find((x) => x.id === activeId && x.lanes?.some((l) => l.uid === uid)) || runs.find((x) => x?.lanes?.some((l) => l.uid === uid)))
  return r ? { runId: r.id, laneId: r.lanes.find((l) => l.uid === uid).id } : null
}

export const useFleetStore = (store) => useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
