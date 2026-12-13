/** Cindy 0ms engine switcher, DSH-native composer runtime chip, hero picker, header utility & model bridge. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createT, t } from './i18n.js'
import { bt, Btn, d as dv, ensureStyles, errText, gl, h, IconEngine, inj, MRow, Pills, s as sp } from './icons.jsx'
import { ActionMenu, redactText, StatusDot } from './kit/index.js'
import { herdrBadge, useFleetStore } from './store.js'

const isAcp = (sid, store) => { const b = store.getBinding(sid); return b ? b.activeEngine !== 'dsh-native' : (typeof sid === 'string' && sid.startsWith('fleet-acp-')) }
const WarmMark = ({ p, sel, locale }) => [p?.warmReady && sp(['f-warm', 'w'], h('i', 'f-wdot'), t(locale, 'wm')), sel ? gl('check', 13) : !p?.warmReady ? sp(['f-m', 'r'], t(locale, 'rd')) : null]
const HERDR_KINDS = new Set(['agy', 'claude', 'codex', 'opencode', 'pi'])

function resolveWsCtx(binding, sessionId, useWorkspaces, propWsId = null, propCwd = '') {
  const wsSnap = typeof useWorkspaces === 'function' ? useWorkspaces((s) => s) : null
  const list = wsSnap?.workspaces || wsSnap?.items || [], bId = binding?.workspaceId || propWsId
  const hit = (bId && list.find((x) => x.id === bId)) || (sessionId && list.find((w) => w.sessionIds?.includes(sessionId))) || list[0]
  return { workspaceId: bId || hit?.id || null, cwd: propCwd || hit?.path || binding?.cwd || '' }
}

function switchOrSpawn({ store, getUiWorkspace, sessionId, target, preset, ws, onFail }) {
  const tr = createT(store.getSnapshot().locale), fail = (e) => { const m = errText(e); store.toast(m, 'err'); onFail?.(m) }
  const inplace = typeof sessionId === 'string' && !sessionId.startsWith('fleet-acp-')
  if (target === 'dsh-native') return inplace ? void store.switchEngine(sessionId, 'dsh-native').then(() => store.toast(tr('swX', { x: tr('nt') }), 'ok')).catch(fail) : void getUiWorkspace?.()?.startSession?.(ws?.workspaceId || undefined)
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
  const models = raw.length ? raw.map((m) => ({
    id: m.id, name: m.name || m.id, ...(m.description ? { description: m.description } : {}),
    ...(m.efforts?.length ? { reasoning: { efforts: m.efforts.map((e) => ({ id: e.id, name: e.name || e.id })), defaultEffort: m.defaultEffort || m.efforts[0].id } } : {}),
  })) : [{ id: cur, name: b?.engineLabel || cur }]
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
    const locked = new Set(); let lastLoc = ''
    const sync = () => {
      const st = store.getSnapshot(), loc = st.locale, next = new Set(), reason = t(loc, 'erb', { k: st.shortcutLabel || '⌘K' })
      for (const [sid, b] of st.bindings) if (b?.readonly) next.add(sid)
      next.forEach((sid) => (!locked.has(sid) || lastLoc !== loc) && (blocks.set(sid, { reason }), locked.add(sid)))
      ;[...locked].forEach((sid) => !next.has(sid) && (blocks.set(sid, undefined), locked.delete(sid)))
      lastLoc = loc
    }
    sync(); const un = store.subscribe(sync)
    s.effect?.(() => () => { un(); locked.forEach((sid) => { try { blocks.set(sid, undefined) } catch {} }) })
  })
}

function buildRuntimeItems({ store, snap, tr, binding, isNative, sessionId, ws, getUiWorkspace, onFail, onToggleHerdr, mode, onAfter }) {
  const inst = snap.presets.filter((p) => p.installed), miss = snap.presets.filter((p) => !p.installed)
  const modes = !isNative && !binding?.readonly && binding?.modes?.length ? binding.modes : []
  const done = (fn) => () => { onAfter?.(); fn() }
  const items = [
    { id: 'dsh-native', label: tr('nt'), icon: <IconEngine family="dsh" size={14} />, selected: isNative, hint: isNative ? gl('check', 12) : '0ms', onSelect: done(() => { if (!isNative) switchOrSpawn({ store, getUiWorkspace, sessionId, target: 'dsh-native', ws, onFail }) }) },
    ...inst.map((p, idx) => {
      const sel = !isNative && binding?.presetId === p.id
      return { id: p.id, label: p.label, icon: <IconEngine family={p.family} size={14} />, selected: sel, separatorBefore: idx === 0, hint: <WarmMark p={p} sel={sel} locale={snap.locale} />, onSelect: done(() => switchOrSpawn({ store, getUiWorkspace, sessionId, target: p.id, preset: p, ws, onFail })) }
    }),
    ...miss.map((p) => ({ id: `miss-${p.id}`, label: p.label, icon: <IconEngine family={p.family} size={14} />, disabled: true, hint: tr('ni') })),
  ]
  if (modes.length) items.push({ id: 'modes', separatorBefore: true, custom: [dv(['f-mg', 'm'], tr('emh')), <Pills key="p" items={modes.map((m) => [m.id, m.name])} value={binding?.currentModeId} onChange={(id) => { onAfter?.(); applyMode({ store, binding, modeId: id, onFail }) }} />] })
  if (mode === 'composer') {
    const bgKind = !isNative && HERDR_KINDS.has(binding?.family) ? binding.family : (inst.find((p) => HERDR_KINDS.has(p.family))?.family || 'codex')
    items.push(
      { id: 'fork', label: tr('rtfk'), icon: gl('pr', 13), separatorBefore: true, onSelect: done(() => store.openPalette({ view: 'handoff', sessionId, ...ws })) },
      { id: 'handoff', label: tr('rthn'), icon: gl('copy', 13), hint: snap.shortcutLabel, onSelect: done(() => store.openPalette({ view: 'handoff', sessionId, ...ws })) },
      { id: 'herdr-bg', label: tr('rtbg'), icon: gl('agents', 13), disabled: snap.writePolicy === 'read-only', onSelect: done(() => void store.sdk.manageHerdr({ action: 'create', kind: bgKind, cwd: ws.cwd, workspaceId: ws.workspaceId }).then((r) => { if (r?.ok === false) throw new Error(r.error || tr('er')); void store.refreshHerdr(); store.toast(tr('rtbgd', { x: bgKind.toUpperCase() }), 'ok', onToggleHerdr ? { label: tr('vw'), run: () => onToggleHerdr(sessionId) } : null) }).catch((e) => store.toast(errText(e), 'err'))) },
    )
  } else if (mode === 'badge') {
    items.push(
      { id: 'reset', label: tr('ers'), icon: gl('refresh', 13), separatorBefore: true, disabled: binding?.readonly, onSelect: done(() => void store.sdk.resetThread(sessionId).then((r) => { if (r?.binding) store.upsertBinding(r.binding); store.toast(tr('okD', { x: tr('ers') }), 'ok') }).catch((e) => store.toast(errText(e), 'err'))) },
      { id: 'handoff', label: tr('hn'), icon: gl('copy', 13), hint: snap.shortcutLabel, onSelect: done(() => store.openPalette({ view: 'handoff', sessionId, ...ws })) },
      { id: 'import', label: tr('im'), icon: gl('search', 13), hint: snap.shortcutLabel, onSelect: done(() => store.openPalette({ view: 'import', sessionId, ...ws })) },
    )
  } else if (mode === 'model') {
    items.push({ id: 'pal', label: `${tr('pl')} ${snap.shortcutLabel}…`, icon: gl('search', 13), separatorBefore: true, onSelect: done(() => store.openPalette({ view: 'jump', sessionId, ...ws })) })
  }
  return items
}

function makeRuntimePicker(mode, { store, getUiWorkspace, onToggleHerdr }) {
  return function RuntimePicker({ sessionId, locked, useWorkspaces, workspaceId, cwd }) {
    const snap = useFleetStore(store), tr = createT(snap.locale), binding = sessionId ? snap.bindings.get(sessionId) : null
    const ws = resolveWsCtx(binding, sessionId, useWorkspaces, workspaceId, cwd)
    useEffect(() => { ensureStyles(); if (sessionId) store.setActiveSession(sessionId, ws); else if (ws.cwd || ws.workspaceId) store.setActiveWorkspace(ws.cwd, ws.workspaceId) }, [sessionId, ws.cwd, ws.workspaceId])
    const isNative = !binding || binding.activeEngine === 'dsh-native', err = binding?.status === 'error' || binding?.status === 'disconnected'
    const label = isNative ? tr('nt') : (binding.engineLabel || binding.activeEngine), isHero = mode === 'hero'
    if (isHero && typeof document !== 'undefined' && document.querySelector?.('[data-rt]')) return null
    const lockedUi = Boolean(locked || binding?.readonly), stale = !isNative && (binding?.deltaStatus === 'unknown' || binding?.handoff?.state === 'unknown')
    const stateText = lockedUi ? tr('syLock') : err ? tr('er') : binding?.status === 'busy' ? tr('syBusy') : tr('rd')
    return (
      <ActionMenu ariaLabel={tr(isHero ? 'rtr' : 'esw')} items={buildRuntimeItems({ store, snap, tr, binding, isNative, sessionId, ws, getUiWorkspace, onToggleHerdr, mode })}
        trigger={bt(`f-rt-chip${!isHero && !isNative ? ' on' : ''}`, { 'data-rt': isHero ? undefined : 1, disabled: locked, title: `${tr('rtr')}: ${label} · ${stateText}${stale ? ` · ${tr('euk')}` : ''}`, 'aria-label': `${tr('syAcp')}: ${label} · ${stateText}` },
          <IconEngine family={isNative ? 'dsh' : binding.family} size={13} />,
          lockedUi && gl('shield', 11),
          stale && gl('alert', 11),
          !isHero && <StatusDot state={err ? 'error' : isNative ? 'running' : (binding?.status === 'busy' ? 'running' : 'idle')} size={5} />,
          sp('f-tr', isHero ? `${tr('rtr')}: ${label}` : label),
          sp('f-chev', gl('chevron', 10)),
        )} />
    )
  }
}

export const createComposerRuntimeChip = (opts) => makeRuntimePicker('composer', opts)
export const createHeroRuntimePicker = (opts) => makeRuntimePicker('hero', opts)

export function createHerdrHeaderUtility({ store, onToggleHerdr }) {
  return function HerdrHeaderUtility({ sessionId }) {
    const snap = useFleetStore(store), tr = createT(snap.locale)
    useEffect(() => { ensureStyles() }, [])
    const { sum, dot, label } = herdrBadge(snap)
    return bt(`f-rt-chip${sum.needsYou > 0 ? ' on' : ''}`, { 'aria-label': tr('htg'), title: sum.needsYou > 0 ? tr('hnp', { n: sum.needsYou }) : tr('htg'), onClick: () => onToggleHerdr?.(sessionId) },
      <StatusDot state={dot} size={6} />,
      h('span', null, label),
    )
  }
}

export function createEngineModelOption({ store, getUiWorkspace }) {
  return function EngineModelOption({ sessionId, locked, dismiss, reportFailure, useWorkspaces }) {
    const snap = useFleetStore(store), tr = createT(snap.locale), binding = sessionId ? snap.bindings.get(sessionId) : null
    const [open, setOpen] = useState(false), [pos, setPos] = useState({ top: -9999, left: -9999 })
    const rowRef = useRef(null), subRef = useRef(null), tRef = useRef(null), focusMenuRef = useRef(false), ws = resolveWsCtx(binding, sessionId, useWorkspaces)
    useEffect(() => { ensureStyles(); if (sessionId) store.setActiveSession(sessionId, ws) }, [sessionId, ws.cwd, ws.workspaceId])
    useEffect(() => { if (!open || !focusMenuRef.current) return; focusMenuRef.current = false; subRef.current?.querySelector?.('button[role="menuitem"]:not(:disabled)')?.focus?.() }, [open])
    useEffect(() => () => clearTimeout(tRef.current), [])
    useLayoutEffect(() => {
      if (!open || !subRef.current || !rowRef.current) return
      const s = subRef.current.getBoundingClientRect(), r = rowRef.current.getBoundingClientRect(), p = 12
      const top = Math.min(Math.max(p, window.innerHeight - s.height - p), Math.max(p, r.top > window.innerHeight * 0.5 ? r.bottom - s.height : r.top - 8))
      const left = r.left - s.width - 8 >= p ? r.left - s.width - 8 : Math.min(window.innerWidth - s.width - p, r.right + 8)
      if (Math.abs(top - pos.top) > 2 || Math.abs(left - pos.left) > 2) setPos({ top, left })
    }, [open, pos.top, pos.left, binding?.modes?.length, snap.presets.length])
    const openSub = (focusMenu = false) => { clearTimeout(tRef.current); focusMenuRef.current = focusMenu; setOpen(true) }, closeLater = () => { clearTimeout(tRef.current); tRef.current = setTimeout(() => setOpen(false), 180) }
    const moveMenu = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); rowRef.current?.focus?.(); return }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      const rows = [...(subRef.current?.querySelectorAll?.('button[role="menuitem"]:not(:disabled)') || [])]
      if (!rows.length) return
      e.preventDefault()
      const index = rows.indexOf(e.target), next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
      rows[next]?.focus?.()
    }
    const done = () => { setOpen(false); dismiss?.() }, stop = (e) => { e.preventDefault(); e.stopPropagation() }, isNative = !binding || binding.activeEngine === 'dsh-native'
    const lockedUi = Boolean(locked || binding?.readonly)
    const items = buildRuntimeItems({ store, snap, tr, binding, isNative, sessionId, ws, getUiWorkspace, onFail: reportFailure, mode: 'model', onAfter: done })
    return [
      dv(['f-ms', 's']),
      bt('f-etrg', { key: 'b', ref: rowRef, role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': open, disabled: locked, title: lockedUi ? tr('syLockT') : tr('een'), onMouseDown: stop, onPointerDown: stop, onMouseEnter: () => openSub(false), onMouseLeave: closeLater, onClick: (e) => { stop(e); openSub(e.detail === 0) } },
        h('span', null, tr('een')),
        sp('f-eval', <IconEngine family={isNative ? 'dsh' : binding.family} size={12} />, isNative ? tr('nt') : binding.engineLabel, lockedUi && gl('shield', 11), gl('chevron', 12)),
      ),
      open && document?.body && createPortal(
        dv({ ref: subRef, className: 'f-portal f-menu', style: pos, role: 'menu', 'aria-label': tr('esw'), onMouseDown: stop, onPointerDown: stop, onKeyDown: moveMenu, onMouseEnter: () => clearTimeout(tRef.current), onMouseLeave: closeLater },
          items.map((it, i) => h('span', { key: it.id || i },
            it.separatorBefore && dv('f-ms'),
            it.custom ? dv('f-mp', it.custom) : it.disabled ? dv({ className: 'f-mr dis', 'aria-disabled': 'true' }, it.icon, sp('f-tr f-g', it.label), sp('f-m', it.hint)) : <MRow sel={it.selected} onClick={it.onSelect}>{it.icon}{sp('f-tr f-g', it.label)}{it.hint}</MRow>,
          ))),
        document.body,
      ),
    ]
  }
}

export const createHeaderBadge = ({ store, getUiWorkspace }) => function AcpHeaderBadge({ sessionId }) {
  const snap = useFleetStore(store), tr = createT(snap.locale)
  useEffect(() => { ensureStyles(); if (sessionId) store.setActiveSession(sessionId) }, [sessionId])
  const b = sessionId ? snap.bindings.get(sessionId) : null
  if (!b || (b.activeEngine === 'dsh-native' && !b.readonly && b.status !== 'error' && b.status !== 'disconnected')) return null
  const activeP = snap.presets.find((p) => p.installed && (p.id === b.presetId || p.id === b.activeEngine))
  const ws = { sessionId, workspaceId: b.workspaceId || null, cwd: b.cwd || '' }
  return (
    <ActionMenu align="right" ariaLabel={tr('esw')} items={buildRuntimeItems({ store, snap, tr, binding: b, isNative: false, sessionId, ws, getUiWorkspace, mode: 'badge' })}
      trigger={bt('f-chip', { title: `ACP: ${b.engineLabel}${b.readonly ? ` · ${tr('syLock')}` : ''}`, 'aria-label': `${tr('syAcp')}: ${b.engineLabel}${b.readonly ? ` · ${tr('syLock')}` : ''}` }, <IconEngine family={b.family} size={12} />, b.readonly && gl('shield', 11), activeP?.warmReady && h('i', 'f-wdot'), h('span', null, `${b.engineLabel}${b.readonly ? ` · ${tr('ro')}` : (b.status === 'error' || b.status === 'disconnected' ? ` · ${tr('er')}` : '')}`), sp('f-chev', gl('chevron', 10)))} />
  )
}

export const createSidebarLeading = ({ store }) => function AcpSessionLeading({ sessionId, session }) {
  const snap = useFleetStore(store), sid = sessionId || session?.id, b = sid ? snap.bindings.get(sid) : null
  const active = Boolean(b && b.activeEngine !== 'dsh-native')
  useEffect(() => { if (active) ensureStyles() }, [active])
  return active ? sp({ className: 'f-sico', title: `ACP: ${b.engineLabel}` }, <IconEngine family={b.family} size={12} />) : null
}

export const createInlineAlert = ({ store }) => function AcpInlineAlert({ sessionId }) {
  const snap = useFleetStore(store), tr = createT(snap.locale), [busy, setBusy] = useState('')
  useEffect(() => { ensureStyles() }, [])
  const b = sessionId ? snap.bindings.get(sessionId) : null
  const operations = sessionId ? (store.getSessionOperations?.(sessionId) || []) : []
  const op = operations.sort((a, z) => Number(z.updatedAt || 0) - Number(a.updatedAt || 0))[0] || null
  const lock = sessionId ? store.getSessionLock?.(sessionId) : null
  const sync = sessionId ? store.getSessionSync?.(sessionId) : null
  const isNat = !b || b.activeEngine === 'dsh-native'
  const syncUnknown = sync?.state === 'unknown' && op?.conflict === 'session_revision_conflict'
  const opError = op?.state === 'error', opQueued = op?.state === 'queued'
  const foreignLock = Boolean(lock && (!lock.operationId || lock.operationId !== op?.operationId))
  const hasSessionRecovery = syncUnknown || opError || opQueued || foreignLock
  if (isNat && !hasSessionRecovery) return null
  const unk = b?.deltaStatus === 'unknown' || b?.handoff?.state === 'unknown', err = b?.status === 'error' || b?.status === 'disconnected'
  if (!unk && !err && !hasSessionRecovery) return null
  const run = async (k, fn) => { setBusy(k); try { await fn() } catch (e) { store.toast(errText(e), 'err') } finally { setBusy('') } }
  const reconcileSession = () => void run('rs', () => store.reconcileSession(sessionId))
  const retry = () => void run('rt', () => store.retrySessionOperation(op.operationId))
  if (hasSessionRecovery) {
    const message = syncUnknown ? tr('sunknown') : opError ? tr('sfailed') : opQueued ? tr('squeued') : tr('slocked')
    return dv({ className: 'f-dock', role: 'alert' }, gl(syncUnknown || opError ? 'alert' : 'refresh', 13), sp('f-tr f-g', message), dv('f-r',
      (syncUnknown || foreignLock) && <Btn disabled={!!busy} onClick={reconcileSession}>{busy === 'rs' ? tr('bs') : tr('sreconcile')}</Btn>,
      ((opError && op?.retryable !== false) || opQueued) && <Btn pri disabled={!!busy} onClick={retry}>{busy === 'rt' ? tr('bs') : tr('sretry')}</Btn>,
      (opError || opQueued) && op?.operationId && <Btn disabled={!!busy} onClick={() => store.cancelSessionOperation(op.operationId)}>{tr('no')}</Btn>,
    ))
  }
  return dv({ className: 'f-dock', role: 'alert' },
    gl('alert', 13),
    sp('f-tr f-g', unk ? tr('euk') : (b.error ? redactText(b.error) : tr('ece', { x: b.engineLabel }))),
    unk ? dv('f-r', <Btn disabled={!!busy} onClick={() => rec('confirm')}>{tr('edv')}</Btn>, <Btn pri disabled={!!busy} onClick={() => rec('retry')}>{tr('ern')}</Btn>)
      : <Btn disabled={!!busy} onClick={() => void run('x', () => store.switchEngine(sessionId, b.presetId || b.activeEngine))}>{busy ? tr('bs') : tr('ert')}</Btn>,
  )
}
