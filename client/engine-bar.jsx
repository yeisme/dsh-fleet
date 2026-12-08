/** Cindy 0ms engine switcher, per-session `ctx.modelDirectories` bridge, header badge & dock alert. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createT, t } from './i18n.js'
import { Btn, ensureStyles, errText, Glyph, IconEngine, inj, MRow, Pills } from './icons.jsx'
import { useFleetStore } from './store.js'

const isAcp = (sid, store) => { const b = store.getBinding(sid); return b ? b.activeEngine !== 'dsh-native' : (typeof sid === 'string' && sid.startsWith('fleet-acp-')) }
const WarmMark = ({ p, sel, locale }) => <>{p?.warmReady && <span className="f-warm"><i className="f-wdot" />{t(locale, 'wm')}</span>}{sel ? <Glyph name="check" size={13} /> : !p?.warmReady ? <span className="f-m">{t(locale, 'rd')}</span> : null}</>

function switchOrSpawn({ store, getUiWorkspace, sessionId, target, preset, ws, onFail }) {
  const tr = createT(store.getSnapshot().locale), fail = (e) => { const m = errText(e); store.toast(m, 'err'); onFail?.(m) }
  const inplace = typeof sessionId === 'string' && !sessionId.startsWith('fleet-acp-')
  if (target === 'dsh-native') {
    if (inplace) void store.switchEngine(sessionId, 'dsh-native').then(() => store.toast(tr('swX', { x: tr('nt') }), 'ok')).catch(fail)
    else getUiWorkspace?.()?.startSession?.(ws?.workspaceId || undefined)
    return
  }
  if (!preset?.installed) return
  const spawn = () => store.sdk.spawnAcpSession({ presetId: preset.id, workspaceId: ws?.workspaceId || null, cwd: ws?.cwd || '' }).then((r) => {
    if (!r?.binding) return
    const sid = r.binding.sessionId
    store.upsertBinding(r.binding); getUiWorkspace?.()?.openSession?.(sid)
    store.toast(tr('swX', { x: preset.label }), 'ok', { label: tr('op'), run: () => getUiWorkspace?.()?.openSession?.(sid) })
  }).catch(fail)
  inplace ? void store.switchEngine(sessionId, preset.id, { preset }).then(() => store.toast(tr('swX', { x: preset.label }), 'ok')).catch((e) => (e?.code === 'inplace_disabled' || e?.code === 'agent_not_live' ? spawn() : fail(e))) : void spawn()
}

function applyMode({ store, binding, modeId, onFail }) {
  if (!binding || !modeId) return
  store.upsertBinding({ ...binding, currentModeId: modeId })
  const x = (binding.modes || []).find((m) => m.id === modeId)?.name || modeId
  void store.sdk.setMode(binding.sessionId, modeId).then((r) => { if (r?.binding) store.upsertBinding(r.binding); store.toast(t(store.getSnapshot().locale, 'emd', { x }), 'info') }).catch((e) => { const m = errText(e); store.toast(m, 'err'); onFail?.(m) })
}

export function buildDirectorySnapshot(b, pending = null, error = null) {
  const lay = !!(b?.hasConfigModel && b?.baseModels?.length), raw = lay ? b.baseModels : (b?.models || [])
  const cur = (lay ? b.currentBaseModel : b?.currentModelId) || raw[0]?.id || b?.presetId || 'default'
  const models = raw.length
    ? raw.map((m) => ({
        id: m.id, name: m.name || m.id, ...(m.description ? { description: m.description } : {}),
        ...(m.efforts?.length ? { reasoning: { efforts: m.efforts.map((e) => ({ id: e.id, name: e.name || e.id })), defaultEffort: m.defaultEffort || m.efforts[0].id } } : {}),
      }))
    : [{ id: cur, name: b?.engineLabel || cur }]
  const hit = models.find((x) => x.id === cur)
  const eff = b?.currentThoughtLevel && (!hit?.reasoning?.efforts || hit.reasoning.efforts.some((e) => e.id === b.currentThoughtLevel)) ? b.currentThoughtLevel : hit?.reasoning?.defaultEffort
  return { current: { provider: 'acp', model: cur, ...(eff ? { reasoningEffort: eff } : {}) }, routable: true, groups: [{ id: 'acp', name: `${b?.engineLabel || 'ACP'} (ACP)`, models }], failures: [], status: pending ? 'selecting' : 'ready', pending, error }
}

function createProxyDir(sid, getHost, store) {
  let pending = null, error = null, host = null, unHost = null, snap = buildDirectorySnapshot(store.getBinding(sid))
  const ls = new Set(), emit = () => ls.forEach((f) => { try { f() } catch {} }), acp = () => isAcp(sid, store)
  const ensureHost = () => (host || (host = getHost(sid), unHost = host?.store?.subscribe?.(() => !acp() && emit()) || null, host))
  const sync = () => { snap = buildDirectorySnapshot(store.getBinding(sid), pending, error); emit() }
  const unStore = store.subscribe(sync)
  return {
    store: { getSnapshot: () => (acp() ? snap : ensureHost().store.getSnapshot()), subscribe: (f) => { ls.add(f); if (!acp()) ensureHost(); return () => ls.delete(f) } },
    async load() { return acp() ? (await store.refreshAcp(), sync(), snap) : ensureHost().load() },
    async select(sel) {
      if (!acp()) return ensureHost().select(sel)
      if (!sel?.model && !sel?.reasoningEffort) return { ok: false, error: new Error('missing model') }
      pending = sel; error = null; sync()
      try { const r = await store.sdk.setModel(sid, sel.model, sel.reasoningEffort); if (r?.binding) store.upsertBinding(r.binding); pending = null; sync(); return { ok: true, value: undefined } }
      catch (e) { pending = null; error = errText(e); sync(); return { ok: false, error: e } }
    },
    resetConnected: () => !acp() && ensureHost().resetConnected?.(),
    dispose: () => { unStore(); try { unHost?.() } catch {}; ls.clear() },
  }
}

export function installModelBridge(ctx, store) {
  inj(ctx, 'modelDirectories', (s) => {
    const r = s.modelDirectories
    if (typeof r?.directoryFor !== 'function') return
    const raw = r.directoryFor, orig = raw.bind(r), cache = new Map()
    r.directoryFor = (sid) => (typeof sid === 'string' && sid ? (cache.get(sid) || cache.set(sid, createProxyDir(sid, orig, store)).get(sid)) : orig(sid))
    s.effect?.(() => () => { r.directoryFor = raw; cache.forEach((d) => d.dispose()); cache.clear() })
  })
  inj(ctx, 'conversation', (s) => {
    const blocks = s.conversation?.blocks
    if (typeof blocks?.set !== 'function') return
    const locked = new Set()
    let lastLoc = ''
    const sync = () => {
      const st = store.getSnapshot(), loc = st.locale, next = new Set(), reason = t(loc, 'erb', { k: st.shortcutLabel || '⌘K' })
      for (const [sid, b] of st.bindings) if (b?.readonly) next.add(sid)
      next.forEach((sid) => (!locked.has(sid) || lastLoc !== loc) && (blocks.set(sid, { reason }), locked.add(sid)))
      ;[...locked].forEach((sid) => !next.has(sid) && (blocks.set(sid, undefined), locked.delete(sid)))
      lastLoc = loc
    }
    sync()
    const un = store.subscribe(sync)
    s.effect?.(() => () => { un(); locked.forEach((sid) => { try { blocks.set(sid, undefined) } catch {} }) })
  })
}

export function createEngineModelOption({ store, getUiWorkspace }) {
  return function EngineModelOption({ sessionId, locked, dismiss, reportFailure, useWorkspaces }) {
    const snap = useFleetStore(store), tr = createT(snap.locale), wsSnap = typeof useWorkspaces === 'function' ? useWorkspaces((s) => s) : null
    const binding = sessionId ? snap.bindings.get(sessionId) : null
    const [open, setOpen] = useState(false), [pos, setPos] = useState({ top: -9999, left: -9999 })
    const rowRef = useRef(null), subRef = useRef(null), tRef = useRef(null)

    const resolveWs = () => {
      const list = wsSnap?.workspaces || wsSnap?.items || [], bId = binding?.workspaceId
      const hit = (bId && list.find((x) => x.id === bId)) || (sessionId && list.find((w) => w.sessionIds?.includes(sessionId))) || list[0]
      return { workspaceId: bId || hit?.id || null, cwd: hit?.path || binding?.cwd || '' }
    }

    useEffect(() => { ensureStyles(); if (sessionId) store.setActiveSession(sessionId, resolveWs()) }, [sessionId])
    useEffect(() => {
      if (!open || !subRef.current) return
      const el = subRef.current, g = (e) => { e.preventDefault?.(); e.stopPropagation?.() }
      el.addEventListener('mousedown', g); return () => el.removeEventListener('mousedown', g)
    }, [open])
    useEffect(() => () => clearTimeout(tRef.current), [])

    useLayoutEffect(() => {
      if (!open || !subRef.current || !rowRef.current) return
      const s = subRef.current.getBoundingClientRect(), r = rowRef.current.getBoundingClientRect(), p = 12
      const top = Math.min(Math.max(p, window.innerHeight - s.height - p), Math.max(p, r.top > window.innerHeight * 0.5 ? r.bottom - s.height : r.top - 8))
      const left = r.left - s.width - 8 >= p ? r.left - s.width - 8 : Math.min(window.innerWidth - s.width - p, r.right + 8)
      if (Math.abs(top - pos.top) > 2 || Math.abs(left - pos.left) > 2) setPos({ top, left })
    }, [open, pos.top, pos.left, binding?.modes?.length, snap.presets.length])

    const openSub = () => { clearTimeout(tRef.current); setOpen(true) }
    const closeLater = () => { clearTimeout(tRef.current); tRef.current = setTimeout(() => setOpen(false), 180) }
    const done = () => { setOpen(false); dismiss?.() }, stop = (e) => { e.preventDefault(); e.stopPropagation() }
    const isNative = !binding || binding.activeEngine === 'dsh-native'

    const pickNative = () => { done(); if (!isNative) switchOrSpawn({ store, getUiWorkspace, sessionId, target: 'dsh-native', ws: resolveWs(), onFail: reportFailure }) }
    const pickPreset = (p) => { if (!p?.installed) return; done(); switchOrSpawn({ store, getUiWorkspace, sessionId, target: p.id, preset: p, ws: resolveWs(), onFail: reportFailure }) }
    const pickMode = (id) => { done(); applyMode({ store, binding, modeId: id, onFail: reportFailure }) }

    const inst = snap.presets.filter((p) => p.installed), miss = snap.presets.filter((p) => !p.installed)
    const modes = !isNative && !binding?.readonly && binding?.modes?.length ? binding.modes : []

    return (
      <>
        <div className="f-ms" />
        <button ref={rowRef} type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open} disabled={locked} className="f-etrg"
          onMouseDown={stop} onMouseEnter={openSub} onMouseLeave={closeLater} onClick={(e) => { stop(e); openSub() }}>
          <span>{tr('een')}</span>
          <span className="f-eval"><IconEngine family={isNative ? 'dsh' : binding.family} size={12} />{isNative ? tr('nt') : binding.engineLabel}<Glyph name="chevron" size={12} /></span>
        </button>
        {open && document?.body && createPortal(
          <div ref={subRef} className="f-portal f-menu" style={pos} role="menu" aria-label={tr('esw')} onMouseEnter={() => clearTimeout(tRef.current)} onMouseLeave={closeLater}>
            <MRow sel={isNative} onClick={pickNative}><IconEngine family="dsh" size={14} /><span className="f-tr f-g">{tr('nt')}</span>{isNative && <Glyph name="check" size={13} />}</MRow>
            <div className="f-ms" /><div className="f-mg">{tr('eac')}</div>
            {inst.map((p) => { const sel = !isNative && binding?.presetId === p.id; return <MRow key={p.id} sel={sel} onClick={() => pickPreset(p)}><IconEngine family={p.family} size={14} /><span className="f-tr f-g">{p.label}</span><WarmMark p={p} sel={sel} locale={snap.locale} /></MRow> })}
            {miss.map((p) => <div key={p.id} className="f-mr dis" aria-disabled="true"><IconEngine family={p.family} size={14} /><span className="f-tr f-g">{p.label}</span><span className="f-m">{tr('ni')}</span></div>)}
            {modes.length > 0 && <><div className="f-ms" /><div className="f-mg">{tr('emh')}</div><div className="f-mp"><Pills items={modes.map((m) => [m.id, m.name])} value={binding?.currentModeId} onChange={pickMode} /></div></>}
            <div className="f-ms" />
            <MRow onClick={() => { done(); store.openPalette({ view: 'jump', sessionId, ...resolveWs() }) }}><Glyph name="search" size={13} /><span className="f-tr f-g">{tr('pl')} {snap.shortcutLabel}…</span></MRow>
          </div>, document.body,
        )}
      </>
    )
  }
}

export const createHeaderBadge = ({ store, getUiWorkspace }) => function AcpHeaderBadge({ sessionId }) {
  const snap = useFleetStore(store), tr = createT(snap.locale)
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [pos, setPos] = useState({ top: -9999, left: -9999 })
  const btnRef = useRef(null), popRef = useRef(null)

  useEffect(() => { ensureStyles(); if (sessionId) store.setActiveSession(sessionId) }, [sessionId])
  useEffect(() => { setOpen(false) }, [sessionId])
  useEffect(() => {
    if (!open) return
    const onDown = (e) => { if (!btnRef.current?.contains(e.target) && !popRef.current?.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('mousedown', onDown); window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey) }
  }, [open])

  const b = sessionId ? snap.bindings.get(sessionId) : null
  useLayoutEffect(() => {
    if (!open || !btnRef.current || !popRef.current) return
    const r = btnRef.current.getBoundingClientRect(), s = popRef.current.getBoundingClientRect(), p = 10
    const top = Math.min(Math.max(p, window.innerHeight - s.height - p), r.bottom + 6)
    const left = Math.max(p, Math.min(window.innerWidth - s.width - p, r.right - s.width))
    if (Math.abs(top - pos.top) > 2 || Math.abs(left - pos.left) > 2) setPos({ top, left })
  }, [open, pos.top, pos.left, b?.modes?.length, snap.presets.length])

  if (!b || b.activeEngine === 'dsh-native') return null
  const inst = snap.presets.filter((p) => p.installed), activeP = inst.find((p) => p.id === b.presetId || p.id === b.activeEngine)
  const modes = !b.readonly && b.modes?.length ? b.modes : [], wsCtx = { sessionId, workspaceId: b.workspaceId || null, cwd: b.cwd || '' }

  const swNative = () => { setOpen(false); switchOrSpawn({ store, getUiWorkspace, sessionId, target: 'dsh-native', ws: wsCtx }) }
  const swPreset = (p) => { setOpen(false); if (p?.installed && b.presetId !== p.id) switchOrSpawn({ store, getUiWorkspace, sessionId, target: p.id, preset: p, ws: wsCtx }) }
  const swMode = (id) => applyMode({ store, binding: b, modeId: id })
  const doReset = async () => {
    if (busy || b.readonly) return
    setBusy(true)
    try {
      const r = await store.sdk.resetThread(sessionId)
      if (r?.binding) store.upsertBinding(r.binding)
      setOpen(false); store.toast(tr('okD', { x: tr('ers') }), 'ok')
    } catch (e) { store.toast(errText(e), 'err') } finally { setBusy(false) }
  }

  return (
    <>
      <button ref={btnRef} type="button" className={`f-chip${open ? ' on' : ''}`} aria-haspopup="menu" aria-expanded={open}
        title={`ACP: ${b.engineLabel}`} onClick={() => setOpen((x) => !x)}>
        <IconEngine family={b.family} size={12} />
        {activeP?.warmReady && <i className="f-wdot" />}
        <span>{b.engineLabel}{b.readonly ? ` · ${tr('ro')}` : (b.status === 'error' || b.status === 'disconnected' ? ` · ${tr('er')}` : '')}</span>
        <span className="f-chev"><Glyph name="chevron" size={10} /></span>
      </button>
      {open && document?.body && createPortal(
        <div ref={popRef} className="f-portal f-menu f-epop" style={pos} role="menu" aria-label={tr('esw')}>
          <div className="f-mg">{tr('esw')}</div>
          <MRow onClick={swNative}><IconEngine family="dsh" size={14} /><span className="f-tr f-g">{tr('nt')}</span></MRow>
          {inst.map((p) => { const sel = b.presetId === p.id; return <MRow key={p.id} sel={sel} onClick={() => swPreset(p)}><IconEngine family={p.family} size={14} /><span className="f-tr f-g">{p.label}</span><WarmMark p={p} sel={sel} locale={snap.locale} /></MRow> })}
          {modes.length > 0 && <><div className="f-ms" /><div className="f-mg">{tr('emh')}</div><div className="f-mp"><Pills items={modes.map((m) => [m.id, m.name])} value={b.currentModeId} onChange={swMode} /></div></>}
          <div className="f-ms" />
          <MRow disabled={busy || b.readonly} onClick={() => void doReset()}><Glyph name="refresh" size={13} /><span className="f-tr f-g">{busy ? tr('bs') : tr('ers')}</span></MRow>
          <MRow onClick={() => { setOpen(false); store.openPalette({ view: 'handoff', ...wsCtx }) }}><Glyph name="copy" size={13} /><span className="f-tr f-g">{tr('hn')}</span><span className="f-m">{snap.shortcutLabel}</span></MRow>
          <MRow onClick={() => { setOpen(false); store.openPalette({ view: 'import', ...wsCtx }) }}><Glyph name="search" size={13} /><span className="f-tr f-g">{tr('im')}</span><span className="f-m">{snap.shortcutLabel}</span></MRow>
        </div>, document.body,
      )}
    </>
  )
}

export const createSidebarLeading = ({ store }) => function AcpSessionLeading({ sessionId, session }) {
  const snap = useFleetStore(store), sid = sessionId || session?.id, b = sid ? snap.bindings.get(sid) : null
  const active = Boolean(b && b.activeEngine !== 'dsh-native')
  useEffect(() => { if (active) ensureStyles() }, [active])
  if (!active) return null
  return <span className="f-sico" title={`ACP: ${b.engineLabel}`}><IconEngine family={b.family} size={12} /></span>
}

export const createInlineAlert = ({ store }) => function AcpInlineAlert({ sessionId }) {
  const snap = useFleetStore(store), tr = createT(snap.locale), [busy, setBusy] = useState('')
  useEffect(() => { ensureStyles() }, [])
  const b = sessionId ? snap.bindings.get(sessionId) : null
  if (!b || b.activeEngine === 'dsh-native') return null
  const unk = b.deltaStatus === 'unknown' || b.handoff?.state === 'unknown', err = b.status === 'error' || b.status === 'disconnected'
  if (!unk && !err) return null
  const run = async (k, fn) => { setBusy(k); try { await fn() } catch {} finally { setBusy('') } }
  const rec = (a) => void run(a, () => store.sdk.reconcileHandoff(sessionId, a).then((r) => r?.binding && store.upsertBinding(r.binding)))
  return (
    <div className="f-dock" role="alert">
      <Glyph name="alert" size={13} />
      <span className="f-tr f-g">{unk ? tr('euk') : (b.error || tr('ece', { x: b.engineLabel }))}</span>
      {unk ? <div className="f-r"><Btn disabled={!!busy} onClick={() => rec('confirm')}>{tr('edv')}</Btn><Btn pri disabled={!!busy} onClick={() => rec('retry')}>{tr('ern')}</Btn></div>
        : <Btn disabled={!!busy} onClick={() => void run('x', () => store.switchEngine(sessionId, b.presetId || b.activeEngine))}>{busy ? tr('bs') : tr('ert')}</Btn>}
    </div>
  )
}
