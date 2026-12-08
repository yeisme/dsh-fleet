/** T3 Code 3-zone External Agent Workbench: Left Inbox (248px) | Center Smart Canvas | Right Inspector Drawer. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { classifyAgent, sortAgents, summarizeAttention } from '../shared/attention.js'
import { createT, t } from './i18n.js'
import { Ban, Btn, cleanAgentTitle, cpText, Dot, DshMarkdown, Empty, ensureStyles, errText, Field, Glyph, IconEngine, MRow, Pill, shortPath, Tabs, useObj } from './icons.jsx'
import { AnsiScreen, InspectorDrawer } from './inspector.jsx'
import { RunsSidebarList, RunsView } from './runs-view.jsx'
import { useFleetStore } from './store.js'

const drafts = new Map()
const SKEYS = new Set(['Enter', 'Backspace', 'Escape', 'Delete', 'Home', 'End', 'PageUp', 'PageDown'])
const STAG = { 'needs-you': ['f-wn', 'nd'], running: ['f-ok', 'rn'], 'unread-done': ['f-ac', 'dn'] }
const CHECK_CMD = 'herdr integration status && ls ~/.config/herdr/herdr.sock'
const mapKey = (e) => e.ctrlKey && !e.metaKey && !e.altKey
  ? (e.key.length === 1 && /[a-z]/i.test(e.key) ? `ctrl+${e.key.toLowerCase()}` : (e.key === '[' || e.key === 'Escape' ? 'ctrl+[' : null))
  : e.key === 'Tab' ? (e.shiftKey ? 'shift+tab' : 'tab') : e.key.startsWith('Arrow') ? e.key.slice(5).toLowerCase() : SKEYS.has(e.key) ? e.key.toLowerCase() : null

function OnboardingCard({ store, locale, shortcutLabel, busy, onReconnect }) {
  const tr = createT(locale), [cp, setCp] = useState(false)
  const copyCmd = () => void cpText(CHECK_CMD).then(() => { setCp(true); store.toast(tr('cpX', { x: 'Herdr CLI' }), 'ok'); setTimeout(() => setCp(false), 1600) }).catch(() => store.toast(tr('cpE'), 'err'))
  return (
    <div className="f-onb">
      <div className="f-r">
        <span className="f-onb-ic"><Glyph name="agents" size={18} /></span>
        <div className="f-c"><strong className="f-onb-t">{tr('wot')}</strong><span className="f-m">{tr('wos')}</span></div>
      </div>
      <p className="f-onb-p">{tr('wop')}</p>
      <ul className="f-onb-ul">
        <li><span className="f-ok"><Glyph name="check" size={12} /></span><span>{tr('wo1')}</span></li>
        <li><span className="f-ok"><Glyph name="check" size={12} /></span><span>{tr('wo2')}</span></li>
        <li><span className="f-ok"><Glyph name="check" size={12} /></span><span>{tr('wo3')}</span></li>
      </ul>
      <div className="f-cmd">
        <code className="f-cwd f-tr f-g" title={CHECK_CMD}>{CHECK_CMD}</code>
        <Btn icon xs title={tr('cp')} onClick={copyCmd}><Glyph name={cp ? 'check' : 'copy'} size={12} /></Btn>
      </div>
      <div className="f-r f-w">
        <Btn pri disabled={busy} onClick={onReconnect}><Glyph name="refresh" size={12} />{busy ? tr('bs') : tr('wrc')}</Btn>
        <Btn onClick={() => store.openPalette({ view: 'settings' })}><Glyph name="settings" size={12} />{tr('st')} {shortcutLabel}</Btn>
      </div>
    </div>
  )
}

function buildSections(agents, workspaces, seenMap, query, locale) {
  const q = query.trim().toLowerCase(), wsMap = new Map((workspaces || []).map((w) => [`${w.machineId}:${w.workspaceId}`, w])), needs = [], proj = new Map()
  for (const a of sortAgents(agents, seenMap)) {
    if (q && !`${a.title || ''} ${a.cwd || ''} ${a.workspaceName || ''} ${a.machineLabel || ''} ${a.family || ''}`.toLowerCase().includes(q)) continue
    if (classifyAgent(a, seenMap) === 'needs-you') { needs.push(a); continue }
    const key = `${a.machineId || 'local'}:${a.workspaceId || a.cwd || 'default'}`
    if (!proj.has(key)) {
      const ws = wsMap.get(`${a.machineId}:${a.workspaceId}`), br = ws?.worktree?.branch || a.worktree?.branch || '', wt = !!(ws?.worktree?.isLinkedWorktree || a.worktree?.isLinkedWorktree)
      proj.set(key, { id: key, label: ws?.label || a.workspaceName || shortPath(a.cwd) || t(locale, 'wdw'), tag: wt ? (br || 'WT') : (a.remote ? a.machineLabel : ''), items: [] })
    }
    proj.get(key).items.push(a)
  }
  return [...(needs.length ? [{ id: 'needs-you', label: t(locale, 'nd'), warn: true, items: needs }] : []), ...proj.values()]
}

export function FleetWorkbench({ store, getUiWorkspace }) {
  const snap = useFleetStore(store), { sdk } = store, loc = snap.locale, tr = createT(loc)
  const [query, setQuery] = useState(''), [drawer, setDrawer] = useState(null), [menu, setMenu] = useState(0)
  const [rename, setRename] = useState(null), [rowRen, setRowRen] = useState(null), [armClose, setArmClose] = useState(null), [draft, setDraft] = useState('')
  const [ui, up] = useObj({ acting: false, err: '', ref: false, kbd: false, kval: '' })
  const k = useRef({ el: null, q: Promise.resolve(), buf: '', fl: null, comp: false, dComp: false }), scRef = useRef(null), mRef = useRef(null), armRef = useRef(null)

  useEffect(() => { ensureStyles(); void store.refreshHerdr({ discover: '1' }); void store.refreshRuns(); return () => { clearTimeout(armRef.current); store.watchAgent(null) } }, [store])

  const wbMode = snap.wbMode || 'threads'
  const runCount = useMemo(() => snap.runs.filter((r) => !r.archived).length || snap.runs.length, [snap.runs])
  const runOrder = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = snap.runs.filter((r) => !q || `${r.title || ''} ${r.repoCwd || ''} ${r.baseRef || ''}`.toLowerCase().includes(q))
    return [...list.filter((r) => !r.archived), ...list.filter((r) => r.archived)]
  }, [snap.runs, query])
  const sections = useMemo(() => buildSections(snap.agents, snap.workspaces, snap.seenMap, query, loc), [snap.agents, snap.workspaces, snap.seenMap, query, loc])
  const flat = useMemo(() => sections.flatMap((s) => s.items), [sections])
  const summary = useMemo(() => summarizeAttention(snap.agents, snap.seenMap), [snap.agents, snap.seenMap])
  const knownRunUid = Boolean(snap.selectedUid && snap.runs.some((r) => r.lanes?.some((l) => l.uid === snap.selectedUid)))
  const uid = useMemo(() => (snap.selectedUid && (snap.agents.some((a) => a.uid === snap.selectedUid) || knownRunUid) ? snap.selectedUid : (flat[0]?.uid || snap.agents[0]?.uid || null)), [snap.selectedUid, snap.agents, knownRunUid, flat])

  useEffect(() => { store.watchAgent(uid) }, [store, uid])
  useEffect(() => { setDraft(uid ? (drafts.get(uid) || '') : ''); k.current.buf = ''; clearTimeout(k.current.fl); setRename(null); setMenu(0); up({ kbd: false, kval: '', err: '' }) }, [uid])
  useEffect(() => { if (!menu) return; const h = (e) => !mRef.current?.contains(e.target) && setMenu(0); window.addEventListener('mousedown', h); return () => window.removeEventListener('mousedown', h) }, [menu])

  const frame = snap.activeFrame?.uid === uid ? snap.activeFrame : null, agent = frame?.agent || snap.agents.find((a) => a.uid === uid) || null
  const kind = classifyAgent(agent, snap.seenMap), isRO = snap.writePolicy === 'read-only', isBound = !!frame?.transcriptBound
  const turns = frame?.turns || [], opts = Array.isArray(frame?.options) ? frame.options : (frame?.approval?.options || [])
  const diffN = frame?.diffSummary?.changedCount ?? frame?.diffSummary?.files ?? frame?.diffSummary?.count ?? (Array.isArray(frame?.diffSummary) ? frame.diffSummary.length : 0)
  const branch = agent?.worktree?.branch || frame?.diffSummary?.branch || ''
  const offlineEmpty = snap.herdrLoaded && !snap.localOnline && snap.agents.length === 0
  const runContext = useMemo(() => {
    if (!uid) return null
    const hit = snap.runs.find((r) => r.id === snap.activeRunId && r.lanes?.some((l) => l.uid === uid))
      || snap.runs.find((r) => !r.archived && r.lanes?.some((l) => l.uid === uid))
      || snap.runs.find((r) => r.lanes?.some((l) => l.uid === uid))
    const lane = hit?.lanes?.find((l) => l.uid === uid) || null
    return hit && lane ? { runId: hit.id, laneId: lane.id, run: hit, lane } : null
  }, [snap.runs, snap.activeRunId, uid])
  const onDiffLane = (l, file = '', tab = 'diff') => {
    if (!l?.uid) return
    const same = !file && drawer === tab && uid === l.uid
    store.watchAgent(l.uid)
    if (file) store.focusDiffFile(l.uid, file, null)
    setDrawer(same ? null : tab)
  }

  useEffect(() => { if ((isRO || isBound) && ui.kbd) up({ kbd: false }) }, [isRO, isBound, ui.kbd])
  useEffect(() => { const el = scRef.current; if (el && (el.scrollHeight - el.scrollTop - el.clientHeight < 140 || !el.scrollTop)) el.scrollTop = el.scrollHeight }, [frame?.revision, turns.length, frame?.screen])

  const run = async (fn) => { try { return await fn() } catch (e) { const m = errText(e); up({ err: m }); store.toast(m, 'err'); return null } }
  const act = async (p, chk = true) => {
    if (!uid || isRO) return false
    up({ acting: true, err: '' })
    try { const rev = frame?.revision ?? agent?.revision; await sdk.actHerdr({ uid, ...(chk && rev !== undefined ? { expectRevision: rev } : {}), ...p }); return true }
    catch (e) { const m = e?.status === 409 ? tr('wsl') : errText(e); up({ err: m }); store.toast(m, 'err'); return false }
    finally { up({ acting: false }) }
  }

  const enq = (p) => uid && !isRO && (k.current.q = k.current.q.then(() => sdk.actHerdr({ uid, ...p }).then(() => up({ err: '' })).catch((e) => up({ err: errText(e), kbd: false }))))
  const flushK = () => { clearTimeout(k.current.fl); const b = k.current.buf; if (b) { k.current.buf = ''; enq({ kind: 'text', text: b }) } }
  const pushK = (s) => s && !isRO && (k.current.buf += s, clearTimeout(k.current.fl), k.current.fl = setTimeout(flushK, 40))
  const setKbd = (on) => on ? !isRO && (up({ kbd: true }), setTimeout(() => k.current.el?.focus?.(), 10)) : (flushK(), up({ kbd: false, kval: '' }), k.current.el?.blur?.())

  const sendPrompt = async () => { const text = draft.trim(); if (text && !isRO && !ui.acting && await act({ kind: 'prompt', text }, true)) { setDraft(''); if (uid) drafts.delete(uid) } }
  const focusOrAttach = async (target = agent) => {
    if (!target) return
    setMenu(0)
    if (!target.remote) await run(async () => { await sdk.manageHerdr({ action: 'focus', uid: target.uid }); store.toast(tr('okD', { x: tr('fc') }), 'ok') })
    else if (target.attachCommand) cpText(target.attachCommand).then(() => store.toast(tr('cpX', { x: target.attachCommand }), 'ok')).catch(() => store.toast(target.attachCommand, 'info'))
  }
  const doRename = (targetUid, raw) => {
    const x = String(raw || '').trim()
    if (!x) return
    void run(async () => { await sdk.manageHerdr({ action: 'rename', uid: targetUid, name: x }); await store.refreshHerdr(); store.toast(tr('okD', { x }), 'ok') })
  }
  const doClose = (targetUid) => {
    clearTimeout(armRef.current); setArmClose(null)
    void run(async () => { await sdk.manageHerdr({ action: 'close-pane', uid: targetUid, confirmed: true }); await store.refreshHerdr(); store.toast(tr('okD', { x: tr('wcp') }), 'ok') })
  }
  const armRowClose = (targetUid) => { clearTimeout(armRef.current); setArmClose(targetUid); armRef.current = setTimeout(() => setArmClose(null), 3200) }
  const doReconnect = async () => {
    up({ ref: true })
    const [r] = await Promise.all([store.refreshHerdr({ discover: '1' }), store.refreshRuns()])
    up({ ref: false })
    store.toast(r?.localOnline ? tr('wlo') : tr('wln'), r?.localOnline ? 'ok' : 'info')
  }

  return (
    <div className="f-root f-wb">
      <aside className="f-inb" aria-label="Agent Inbox" onKeyDown={(e) => {
        if (rowRen || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
        if (wbMode === 'runs') {
          if (!runOrder.length) return
          e.preventDefault()
          const i = runOrder.findIndex((r) => r.id === snap.activeRunId), n = runOrder[e.key === 'ArrowDown' ? (i + 1) % runOrder.length : (i <= 0 ? runOrder.length : i) - 1]
          if (n) store.selectRun(n.id)
          return
        }
        if (!flat.length) return
        e.preventDefault()
        const i = flat.findIndex((a) => a.uid === uid), n = flat[e.key === 'ArrowDown' ? (i + 1) % flat.length : (i <= 0 ? flat.length : i) - 1]
        if (n) store.watchAgent(n.uid)
      }}>
        <div className="f-bar sm">
          <div className="f-sw"><Glyph name="search" size={12} /><input type="search" className="f-srch" placeholder={tr('sr')} value={query} onChange={(e) => setQuery(e.target.value)} /></div>
          {!isRO && <Btn icon title={wbMode === 'runs' ? tr('nr') : tr('pvn')} onClick={() => store.openPalette({ view: 'create', createMode: wbMode === 'runs' ? 'parallel' : 'single' })}><Glyph name="plus" size={14} /></Btn>}
          <button type="button" className="f-k" title={tr('pl')} onClick={() => store.openPalette({ view: 'jump' })}>{snap.shortcutLabel}</button>
        </div>
        <div className="f-modebar">
          <Tabs value={wbMode} onChange={store.setWbMode} items={[['threads', tr('wtt')], ['runs', `${tr('wtr')}${runCount > 0 ? ` (${runCount})` : ''}`]]} />
        </div>

        {wbMode === 'runs' ? (
          <RunsSidebarList runs={snap.runs} activeRunId={snap.activeRunId} query={query} isRO={isRO} locale={loc}
            onSelect={store.selectRun} onCreate={() => store.openPalette({ view: 'create', createMode: 'parallel' })} />
        ) : (
        <div className="f-sc f-p1" role="listbox" aria-label={tr('wtt')}>
          {!snap.herdrLoaded ? <Empty s={tr('ld')} />
            : !sections.length ? <Empty t={snap.localOnline ? tr('wna') : `Herdr ${tr('of')}`} s={snap.localOnline ? tr('wah') : tr('woh')} />
              : sections.map((sec) => (
                <div key={sec.id} className="f-sec">
                  <div className={`f-shd${sec.warn ? ' w' : ''}`}>
                    <span className="f-tr" title={sec.label}>{sec.label}</span>
                    <span className="f-r">{sec.tag && <span className="f-tag">{sec.tag}</span>}{sec.items.length}</span>
                  </div>
                  {sec.items.map((a) => {
                    const st = classifyAgent(a, snap.seenMap), on = a.uid === uid, tag = STAG[st], armed = armClose === a.uid, editing = rowRen?.uid === a.uid
                    const br = a.worktree?.branch || '', isWt = !!a.worktree?.isLinkedWorktree
                    return (
                      <div key={a.uid} role="option" tabIndex={0} aria-selected={on} className={`f-it${on ? ' on' : ''}${armed ? ' arm' : ''}`}
                        onClick={() => !editing && store.watchAgent(a.uid)}
                        onKeyDown={(e) => !editing && (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), store.watchAgent(a.uid))}>
                        {editing ? (
                          <form className="f-r f-g" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); const v = rowRen.v; setRowRen(null); doRename(a.uid, v) }}>
                            <Field cls="sm f-g" autoFocus v={rowRen.v} set={(v) => setRowRen({ uid: a.uid, v })} onBlur={() => setRowRen(null)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setRowRen(null) }} />
                          </form>
                        ) : (
                          <>
                            <div className="f-r f-it-top">
                              <Dot s={st} /><IconEngine family={a.family} size={13} /><span className="f-itt f-tr" title={a.title || a.paneId}>{cleanAgentTitle(a)}</span>
                              <div className="f-iacts" onClick={(e) => e.stopPropagation()}>
                                <Btn icon xs title={a.remote ? tr('at') : tr('fc')} onClick={() => void focusOrAttach(a)}><Glyph name="focus" size={11} /></Btn>
                                {!isRO && <Btn icon xs title={tr('rm')} onClick={() => setRowRen({ uid: a.uid, v: a.title || cleanAgentTitle(a) })}><Glyph name="edit" size={11} /></Btn>}
                                {!isRO && (armed
                                  ? <button type="button" className="f-cbtn" onClick={() => doClose(a.uid)}>{tr('ok')}</button>
                                  : <Btn icon xs title={tr('wcp')} onClick={() => armRowClose(a.uid)}><Glyph name="close" size={11} /></Btn>)}
                              </div>
                            </div>
                            <div className="f-is">
                              <span className="f-r f-tr">
                                {isWt && <span className="f-wt">WT</span>}
                                {br ? <span className="f-br f-tr" title={br}>{br}</span> : <span className="f-tr">{shortPath(a.cwd) || a.paneId}</span>}
                              </span>
                              {tag ? <span className={tag[0]}>{tr(tag[1])}</span> : a.remote ? <span className="f-tag">SSH</span> : null}
                            </div>
                          </>
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
        </div>
        )}

        <div className="f-if">
          <span className="f-r f-tr"><Dot s={snap.localOnline ? 'running' : 'idle'} /><span className="f-tr">{wbMode === 'runs' ? tr('wrn', { n: runCount }) : snap.localOnline ? tr('wtn', { n: summary.total }) : tr('of')}</span>{isRO && <span className="f-tag">{tr('ro')}</span>}</span>
          <div className="f-r">
            <Btn icon title={tr('rf')} disabled={ui.ref} onClick={() => void doReconnect()}><Glyph name="refresh" size={12} /></Btn>
            <Btn icon title={tr('st')} onClick={() => store.openPalette({ view: 'settings' })}><Glyph name="settings" size={12} /></Btn>
          </div>
        </div>
      </aside>

      <main className="f-cv">
        {wbMode === 'runs' ? (
          <RunsView store={store} snap={snap} isRO={isRO} drawer={drawer} inspectedUid={uid}
            onOpenLane={(l) => { if (l?.uid) { store.watchAgent(l.uid); store.setWbMode('threads') } }}
            onDiffLane={onDiffLane} />
        ) : offlineEmpty ? <OnboardingCard store={store} locale={loc} shortcutLabel={snap.shortcutLabel} busy={ui.ref} onReconnect={() => void doReconnect()} />
          : !uid ? <Empty t={tr('wpt')} s={tr('wps')} /> : (
          <>
            <header className="f-bar">
              <div className="f-r f-hd-l">
                <Dot s={kind} /><IconEngine family={agent?.family || 'custom'} size={14} />
                {rename !== null ? (
                  <form className="f-g" onSubmit={(e) => { e.preventDefault(); const n = rename; setRename(null); doRename(uid, n) }}>
                    <Field cls="sm" autoFocus v={rename} set={setRename} onBlur={() => setRename(null)} onKeyDown={(e) => e.key === 'Escape' && setRename(null)} />
                  </form>
                ) : <strong className="f-tr" title={agent?.title || uid}>{agent ? cleanAgentTitle(agent) : uid}</strong>}
                {(branch || agent?.cwd) && <span className="f-cwd f-tr" title={agent?.cwd || ''}>{branch ? `${branch} · ${shortPath(agent?.cwd)}` : shortPath(agent?.cwd)}</span>}
              </div>

              <div className="f-r f-hd-r">
                <Btn on={drawer === 'diff'} onClick={() => setDrawer((d) => (d === 'diff' ? null : 'diff'))}>
                  <Glyph name="diff" size={12} />Diff{diffN > 0 && <span className="f-dpill">· {diffN}</span>}
                </Btn>
                <Btn on={drawer === 'judge'} onClick={() => setDrawer((d) => (d === 'judge' ? null : 'judge'))}>
                  <Glyph name="shield" size={12} />{tr('jg')}
                </Btn>
                <Btn on={drawer === 'timeline'} onClick={() => setDrawer((d) => (d === 'timeline' ? null : 'timeline'))}>
                  <Glyph name="history" size={12} />{tr('rw')}
                </Btn>
                <Btn on={drawer === 'terminal'} onClick={() => setDrawer((d) => (d === 'terminal' ? null : 'terminal'))}>
                  <Glyph name="terminal" size={12} />{tr('tm')}
                </Btn>
                <div className="f-rel" ref={mRef}>
                  <Btn icon aria-label={tr('wmr')} onClick={() => setMenu((m) => (m ? 0 : 1))}><Glyph name="more" size={14} /></Btn>
                  {menu > 0 && (
                    <div className="f-pop" role="menu">
                      {[
                        [agent?.remote ? tr('at') : tr('fc'), () => void focusOrAttach(agent)],
                        [tr('wid'), () => { setMenu(0); up({ acting: true }); void run(async () => { const r = await sdk.importHerdr({ uid }); if (r?.binding) { store.upsertBinding(r.binding); getUiWorkspace()?.openSession?.(r.binding.sessionId); store.toast(tr('okD', { x: tr('wid') }), 'ok', { label: tr('op'), run: () => getUiWorkspace()?.openSession?.(r.binding.sessionId) }) } }).finally(() => up({ acting: false })) }, ui.acting],
                        ...(!isRO ? [
                          [tr('rm'), () => { setMenu(0); setRename(agent?.title || '') }],
                          [tr('wcc'), () => { setMenu(0); void act({ kind: 'keys', keys: ['ctrl+c'] }, false).then((ok) => ok && store.toast(tr('snX', { x: 'Ctrl+C' }), 'info')) }],
                          [menu === 2 ? tr('okX', { x: tr('wcp') }) : `${tr('wcp')}…`, () => (menu === 2 ? (setMenu(0), doClose(uid)) : setMenu(2)), false, true],
                        ] : []),
                      ].map(([lbl, fn, dis, err]) => <MRow key={lbl} disabled={!!dis} err={!!err} onClick={fn}>{lbl}</MRow>)}
                    </div>
                  )}
                </div>
              </div>
            </header>

            <Ban err={ui.err} />

            <div ref={scRef} className={isBound ? 'f-sc f-p3' : 'f-c f-g f-p2 f-ovh'}>
              {snap.frameLoading && !frame ? <Empty s={tr('ld')} />
                : frame?.ok === false ? <Empty t={frame.error || tr('wua')} s={tr('wck')} />
                  : isBound ? (
                    <div className="f-st">
                      {!turns.length ? <Empty s={tr('wbe')} /> : turns.map((tItem, i) => (
                        <div key={i} className={`f-msg${tItem.role === 'user' ? ' u' : ''}`}>
                          {tItem.role === 'user' ? <div className="f-bub">{tItem.text}</div> : (
                            <div className="f-c">
                              {tItem.reasoning && <details className="f-fold"><summary>{tr('wrs')}</summary><div className="f-fb f-pre">{tItem.reasoning}</div></details>}
                              {tItem.tools?.length > 0 && <details className="f-fold"><summary>{tr('wtl', { n: tItem.tools.length })}</summary><div className="f-fb">{tItem.tools.map((tl, j) => <div key={j} className="f-tl"><code>{tl.name}</code>{tl.summary && <span className="f-tr">{String(tl.summary).slice(0, 72)}</span>}</div>)}</div></details>}
                              {tItem.text && <div className="f-md"><DshMarkdown text={tItem.text} locale={loc} /></div>}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className={`f-tm${ui.kbd ? ' k' : ''}`} onClick={() => setKbd(true)}>
                      <div className="f-tbar" onClick={(e) => e.stopPropagation()}>
                        <span className="f-r f-tr"><Dot s={ui.kbd ? 'running' : 'idle'} /><span className="f-m f-tr">{isRO ? tr('ro') : ui.kbd ? tr('wkn') : tr('wkf')}</span></span>
                        {!isRO && <Pill on={ui.kbd} onClick={() => setKbd(!ui.kbd)}>{ui.kbd ? tr('wkr') : tr('wkc')}</Pill>}
                      </div>
                      <input ref={(el) => { k.current.el = el }} type="text" className="f-ks" aria-label={tr('tm')} disabled={isRO} value={ui.kval}
                        onFocus={() => !isRO && up({ kbd: true })} onBlur={() => setKbd(false)}
                        onCompositionStart={() => { k.current.comp = true }}
                        onCompositionEnd={(e) => { k.current.comp = false; const txt = e.data || e.currentTarget.value; up({ kval: '' }); if (txt) pushK(txt) }}
                        onChange={(e) => { const v = e.target.value; if (k.current.comp) { up({ kval: v }); return } up({ kval: '' }); if (v) pushK(v) }}
                        onPaste={(e) => { const c = e.clipboardData?.getData('text'); if (c) { e.preventDefault(); flushK(); enq({ kind: 'text', text: c }) } }}
                        onKeyDown={(e) => { if (k.current.comp) return; if (e.ctrlKey && e.shiftKey && e.key === 'Escape') { e.preventDefault(); setKbd(false); return } const mk = mapKey(e); if (mk) { e.preventDefault(); flushK(); enq({ kind: 'keys', keys: [mk] }) } }}
                      />
                      <AnsiScreen text={frame?.screen || ''} locale={loc} />
                      {frame?.truncated && <div className="f-m">{tr('wtu')}</div>}
                    </div>
                  )}
            </div>

            {opts.length > 0 && (
              <div className="f-ap" role="region" aria-label={tr('wap')}>
                <strong>{frame?.approval?.question || frame?.approvalQuestion || tr('wap')}</strong>
                <div className="f-r f-w">{opts.map((o) => <Btn key={o.key} pri={!o.danger} err={o.danger} disabled={isRO || ui.acting} onClick={() => void act({ kind: 'answer', keys: o.sendKeys || [o.key, 'enter'] }, true)}>{o.key}. {o.label}</Btn>)}</div>
              </div>
            )}

            {isBound && (
              <div className="f-comp">
                <div className="f-cbox">
                  <textarea className="f-cin" rows={2} disabled={isRO || ui.acting}
                    placeholder={isRO ? tr('ro') : tr('wrp')} value={draft}
                    onChange={(e) => { const v = e.target.value; setDraft(v); if (uid) { if (v) drafts.set(uid, v); else drafts.delete(uid) } }}
                    onCompositionStart={() => { k.current.dComp = true }} onCompositionEnd={() => { k.current.dComp = false }}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !k.current.dComp) { e.preventDefault(); void sendPrompt() } }}
                  />
                  <div className="f-cfoot">
                    <span className="f-m">{isRO ? tr('ro') : tr('weh')}</span>
                    <Btn pri disabled={isRO || ui.acting || !draft.trim()} onClick={() => void sendPrompt()}>{ui.acting ? tr('bs') : tr('sn')}</Btn>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </main>

      <InspectorDrawer mode={drawer} uid={uid} agent={agent} frame={frame} sdk={sdk} store={store} locale={loc} isRO={isRO} presets={snap.presets} diffFocus={snap.diffFocus} runContext={runContext} onSwitchMode={setDrawer} onClose={() => setDrawer(null)} onFocusOrAttach={() => focusOrAttach(agent)} />
    </div>
  )
}
