/** Native Fleet workspace: Herdr management, pane board, and first-class chat. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { createT } from './i18n.js'
import { InspectorDrawer } from './inspector.jsx'
import { RunsView } from './runs-view.jsx'
import { Btn, Ban, cleanAgentTitle, d as dv, ensureStyles, errText, Field, gl, h, IconEngine, Pills, s as sp, StatusTag, TurnCard } from './icons.jsx'
import { attentionState, fmtDiffStat, fmtRelative, QuietMeta, shortBranch, shortCwd, StatusDot } from './kit/index.js'
import { findRunContext, summarizeAgents, useFleetStore } from './store.js'

const stateLabel = (s, tr) => tr({ running: 'rn', approval: 'nd', error: 'er', 'unread-done': 'dn', done: 'dn' }[s] || 'rli')

const Metric = ({ label, value, tone = '' }) => dv(`f-metric${tone ? ` ${tone}` : ''}`, sp('f-metric-label', label), h('strong', 'f-metric-value', value))

function PaneCard({ agent, selected, state, snap, tr, onSelect, onAction, onDiff, isRO }) {
  const ds = agent.diffSummary || {}, branch = agent.worktree?.branch || ds.branch || ''
  const prompt = agent.initialPrompt || agent.prompt || agent.task || ''
  return h('article', { className: `f-pane-card${selected ? ' selected' : ''}${state === 'approval' ? ' attention' : ''}`, tabIndex: 0, 'aria-label': cleanAgentTitle(agent), onClick: onSelect, onKeyDown: (e) => { if (['Enter', ' '].includes(e.key) && !e.target?.closest?.('button,a,input,textarea,select,[role="button"]')) { e.preventDefault(); onSelect() } } },
    dv('f-pane-card-top',
      dv('f-pane-name', <StatusDot state={state} label={stateLabel(state, tr)} />, <IconEngine family={agent.family} size={17} />, h('strong', 'f-tr', cleanAgentTitle(agent))),
      sp('f-pane-state', stateLabel(state, tr)),
    ),
    sp('f-pane-task', prompt || `${agent.engineLabel || agent.family || 'Agent'} · ${shortCwd(agent.cwd) || tr('wdw')}`),
    dv('f-pane-meta', <QuietMeta items={[agent.engineLabel || agent.family, shortBranch(branch), shortCwd(agent.cwd), agent.remote ? (agent.machineLabel || 'SSH') : null]} />),
    dv('f-pane-foot',
      <QuietMeta items={[fmtDiffStat(ds.added, ds.removed, ds.changedCount ?? ds.files, snap.locale) || null, fmtRelative(agent.updatedAt, snap.locale)]} />,
      dv('f-pane-actions',
        state === 'approval' && <Btn pri disabled={isRO} onClick={(e) => { e.stopPropagation(); onAction('approve') }}>{tr('halw')}</Btn>,
        state === 'running' && <Btn disabled={isRO} onClick={(e) => { e.stopPropagation(); onAction('interrupt') }}>Stop</Btn>,
        <Btn onClick={(e) => { e.stopPropagation(); onSelect() }}>{tr('cpk')}</Btn>,
        <Btn ic="diff" onClick={(e) => { e.stopPropagation(); onDiff() }}>Diff</Btn>,
      ),
    ),
  )
}

function ChatPanel({ agent, state, frame, snap, tr, store, isRO, onDiff, onClose, onLive }) {
  const [draft, setDraft] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), streamRef = useRef(null)
  useEffect(() => { setDraft(agent ? snap.sessionDrafts?.get(agent.uid) || '' : ''); setError('') }, [agent?.uid])
  useEffect(() => { const el = streamRef.current; if (el) el.scrollTop = el.scrollHeight }, [agent?.uid, frame?.turns?.length])
  const saveDraft = (v) => { setDraft(v); if (agent) store.setSessionDraft(agent.uid, v) }
  const turns = Array.isArray(frame?.turns) ? frame.turns : [], options = Array.isArray(frame?.options) ? frame.options : (frame?.approval?.options || [])
  const act = (p, clr = false) => {
    if (busy || isRO || !agent) return
    setBusy(true)
    return store.actAgent(agent.uid, p, true).then(() => { if (clr) saveDraft(''); setError('') }).catch((e) => setError(errText(e))).finally(() => setBusy(false))
  }
  const send = () => { const text = draft.trim(); if (text) void act({ kind: 'prompt', text }, true) }
  if (!agent) return dv('f-chat-empty', gl('agents', 28), h('strong', null, tr('pns')), sp(null, tr('pn2')))
  return dv('f-chat',
    h('header', 'f-chat-head',
      dv('f-chat-identity', <IconEngine family={agent.family} size={19} />, dv('f-c', h('strong', null, cleanAgentTitle(agent)), <QuietMeta items={[agent.engineLabel || agent.family, shortCwd(agent.cwd), shortBranch(agent.worktree?.branch || agent.diffSummary?.branch)]} />)),
      dv('f-chat-head-actions', state === 'running' && <Btn disabled={isRO || busy} onClick={() => void act({ kind: 'interrupt' })}>Stop</Btn>, <Btn onClick={onLive}>Live</Btn>, <Btn onClick={() => void store.focusAgent(agent)}>Focus</Btn>, <Btn ic="diff" onClick={onDiff}>{tr('rtd')}</Btn>, <Btn icon ic="close" title={tr('cl')} onClick={onClose} />),
    ),
    options.length > 0 && dv('f-approval', sp('f-wn', frame?.approval?.question || frame?.approvalQuestion || tr('wap')), dv('f-r f-w', options.map((o) => <Btn key={o.key} pri={!o.danger} err={o.danger} disabled={isRO || busy} onClick={() => void act({ kind: 'answer', keys: o.sendKeys || [o.key, 'enter'] })}>{o.label || o.key}</Btn>))),
    error && dv('f-ban e', sp('f-tr f-g', error), <Btn icon xs ic="close" title={tr('cl')} onClick={() => setError('')} />),
    snap.frameError && dv('f-ban e', sp('f-tr f-g', snap.frameError), <Btn onClick={() => void store.refreshFrame(agent.uid)}>{tr('ert')}</Btn>),
        dv({ className: 'f-chat-stream', ref: streamRef }, !turns.length
      ? dv('f-chat-empty', gl('chat', 26), h('strong', null, tr('iwt')))
      : turns.map((turn, i) => <TurnCard key={`${agent.uid}-${i}`} role={turn.role} author={turn.role === 'user' ? tr('usr') : (agent.engineLabel || cleanAgentTitle(agent))} reasoning={turn.reasoning} tools={turn.tools} text={turn.text} rLbl={tr('wrs')} tLbl={tr('wtl', { n: turn.tools?.length || 0 })} locale={snap.locale} />)),
    h('footer', 'f-chat-compose',
      h('textarea', { className: 'f-chat-input', rows: 2, value: draft, disabled: isRO || busy, placeholder: isRO ? tr('syLockT') : tr('hndg'), 'aria-label': tr('hndg'), onChange: (e) => saveDraft(e.target.value), onKeyDown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() } } }),
      dv('f-chat-compose-foot', sp('f-m f-tr', isRO ? tr('syLockT') : tr('syHint')), <Btn pri ic="send" disabled={isRO || busy|| !draft.trim()} onClick={() => void send()}>{busy ? tr('bs') : tr('sn')}</Btn>),
    ),
  )
}

export function HerdrMonitorConsole({ store }) {
  const snap = useFleetStore(store), tr = createT(snap.locale), isRO = snap.writePolicy === 'read-only'
  const [page, setPage] = useState(snap.wbMode === 'runs' ? 'runs' : 'overview'), [drawer, setDrawer] = useState(null), [filter, setFilter] = useState('all'), [query, setQuery] = useState(''), [chatOpen, setChatOpen] = useState(true), [err, setErr] = useState(''), [busy, setBusy] = useState('')
  useEffect(() => { ensureStyles(); void store.refreshHerdr({ discover: '1' }); void store.refreshRuns(); return () => store.watchAgent(null) }, [store])
  useEffect(() => { if (snap.wbMode === 'runs' && page !== 'runs') setPage('runs') }, [snap.wbMode])
  const summary = useMemo(() => summarizeAgents(snap.agents, snap.seenMap), [snap.agents, snap.seenMap])
  const narrowed = filter !== 'all' || query.trim() !== ''
  const agents = useMemo(() => snap.agents.filter((a) => {
    const state = attentionState(a, snap.seenMap), q = query.trim().toLowerCase()
    if (filter !== 'all' && state !== filter) return false
    return !q || `${cleanAgentTitle(a)} ${a.initialPrompt || a.prompt || a.task || ''} ${a.cwd || ''}`.toLowerCase().includes(q)
  }), [snap.agents, snap.seenMap, filter, query])
  const byUid = (uid) => snap.agents.find((a) => a.uid === uid)
  const selected = agents.find((a) => a.uid === snap.selectedUid) || agents[0] || byUid(snap.selectedUid) || null
  const frame = selected && snap.activeFrame?.uid === selected.uid ? snap.activeFrame : null
  useEffect(() => { if (chatOpen && selected?.uid && snap.watchedUid !== selected.uid) store.watchAgent(selected.uid) }, [chatOpen, selected?.uid, snap.watchedUid, store])
  const run = async (key, fn) => { if (busy) return; setBusy(key); setErr(''); try { await fn() } catch (e) { const m = errText(e); setErr(m); store.toast(m, 'err') } finally { setBusy('') } }
  const select = (a) => { setChatOpen(true); store.watchAgent(a.uid); setPage('overview') }
  const openDiff = (a = selected, tab = 'diff', file = '') => { if (!a) return; store.watchAgent(a.uid); if (file) store.focusDiffFile(a.uid, file); setDrawer(tab) }
  const openCreate = () => store.openPalette({ view: 'create', createMode: 'single' })
  const tabs = [['overview', tr('hcur')], ['panes', tr('pga')], ['runs', tr('wtr')]]
  const tabRefs = useRef([])
  const selectPage = (id) => { setPage(id); store.setWbMode(id === 'runs' ? 'runs' : 'threads') }
  const scan=e=>{const k=e.key,t=e.target;if(page==='runs'||drawer||snap.palette.open||e.metaKey||e.ctrlKey||e.altKey||e.isComposing||t?.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName)||!agents.length)return;const i=Math.max(0,agents.findIndex(a=>a.uid===selected?.uid));if(k==='j'||k==='ArrowDown'||k==='k'||k==='ArrowUp'){e.preventDefault();select(agents[(i+(k==='j'||k==='ArrowDown'?1:-1)+agents.length)%agents.length])}else if(selected&&'dlf'.includes(k)){e.preventDefault();k==='f'?store.focusAgent(selected):openDiff(selected,k==='l'?'live':'diff')}}
  const movePageTab = (e) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return
    const i = tabs.findIndex(([id]) => id === page), next = e.key === 'Home' ? 0 : e.key === 'End' ? 2 : (i + (e.key === 'ArrowRight' ? 1 : 2)) % 3
    e.preventDefault(); selectPage(tabs[next][0]); tabRefs.current[next]?.focus?.()
  }
  const pageTitle = page === 'runs' ? tr('wtr') : page === 'panes' ? tr('pga') : tr('hcon')
  const content = page === 'runs'
    ? <RunsView store={store} snap={snap} isRO={isRO} drawer={drawer} inspectedUid={selected?.uid} onOpenLane={(l) => l?.uid && select(byUid(l.uid) || l)} onDiffLane={(l, file, tab = 'diff') => l?.uid && openDiff(byUid(l.uid) || l, tab, file)} />
    : dv('f-native-body',
      page === 'overview' && dv('f-metrics', <Metric label={tr('ctot', { n: '' }).trim()} value={summary.total} />, <Metric label={tr('rn')} value={summary.running} tone="ok" />, <Metric label={tr('nd')} value={summary.needsYou} tone="warn" />, <Metric label={tr('rtd')} value={snap.agents.reduce((n, a) => n + Number(a.diffSummary?.changedCount || a.diffSummary?.files || 0), 0)} />),
      dv('f-workspace-grid',
        dv('f-pane-section',
          dv('f-section-head', dv('f-c', h('h2', null, page === 'overview' ? tr('pga') : tr('hcon')), sp('f-m', `${agents.length} panes · ${snap.localOnline ? tr('wlo') : tr('of')}`)),
            dv('f-section-actions', <Field cls="sm f-pane-search" type="search" ph={tr('sr')} v={query} set={setQuery} />, <Btn pri ic="plus" disabled={isRO} onClick={openCreate}>{tr('hspw')}</Btn>)),
          dv('f-section-filter', <Pills role="group" ariaLabel={tr('hflt')} items={[['all', tr('al')], ['approval', tr('nd')], ['running', tr('rn')], ['error', tr('er')], ['unread-done', tr('dn')], ['idle', tr('rli')], ['offline', tr('of')]]} value={filter} onChange={setFilter} />),
          err && <Ban err={err} />,
          !agents.length ? dv('f-chat-empty', gl('agents', 28), h('strong', null, narrowed ? tr('nm') : tr('wna')), sp(null, narrowed ? tr('clflt') : tr('wah')), narrowed ? <Btn onClick={() => { setFilter('all'); setQuery('') }}>{tr('cr')}</Btn> : <Btn pri ic="plus" disabled={isRO} onClick={openCreate}>{tr('hspw')}</Btn>) : dv('f-pane-board', agents.map((a) => <PaneCard key={a.uid} agent={a} selected={a.uid === selected?.uid} state={attentionState(a, snap.seenMap)} snap={snap} tr={tr} isRO={isRO} onSelect={() => select(a)} onDiff={() => openDiff(a)} onAction={(kind) => kind === 'interrupt' ? void run(`int:${a.uid}`, () => store.actAgent(a.uid, { kind: 'interrupt' }, true)) : void run(`approve:${a.uid}`, () => store.approveAgent(a, true))} />)),
        ),
        <ChatPanel agent={chatOpen ? selected : null} state={selected ? attentionState(selected, snap.seenMap) : ''} frame={frame} snap={snap} tr={tr} store={store} isRO={isRO} onDiff={() => openDiff(selected)} onLive={() => openDiff(selected, 'live')} onClose={() => { setChatOpen(false); store.watchAgent(null) }} />,
      ),
    )
  return dv({ className: 'f-root f-con f-native-workspace', onKeyDown: scan },
    h('header', 'f-native-header', dv('f-brand', sp('f-brand-mark', gl('layers', 16)), dv('f-c', h('strong', null, 'Fleet'), sp('f-m', 'Herdr workspace'))), dv({ className: 'f-native-tabs', role: 'tablist', 'aria-label': tr('hnav'), onKeyDown: movePageTab }, tabs.map(([id, label], index) => <button key={id} id={`f-native-tab-${id}`} ref={(el) => { tabRefs.current[index] = el }} type="button" role="tab" aria-selected={page === id} aria-controls="f-native-tabpanel" tabIndex={page === id ? 0 : -1} className={`f-native-tab${page === id ? ' on' : ''}`} onClick={() => selectPage(id)}>{label}</button>)), dv('f-native-actions', <StatusTag cls={snap.herdrLoaded ? (snap.herdrError ? 'f-er' : 'f-ok') : 'f-wn'} icon={snap.herdrLoaded ? (snap.herdrError ? 'alert' : 'check') : 'refresh'} text={snap.herdrLoaded ? (snap.herdrError ? tr('syErr') : tr('syLive')) : tr('sySync')} title={tr('sySyncTip')} />, <QuietMeta items={[snap.localOnline ? tr('wlo') : tr('of'), isRO ? tr('ro') : null]} />, <Btn icon ic="refresh" title={tr('rf')} disabled={busy === 'refresh'} onClick={() => void run('refresh', () => store.reconnectHerdr())} />, <Btn icon ic="settings" title={tr('st')} onClick={() => store.openPalette({ view: 'settings' })} />)),
    h('header', 'f-page-heading', dv('f-c', h('h1', null, pageTitle), sp(null, page === 'overview' ? tr('rop') : page === 'panes' ? tr('ros') : tr('rot'))), dv('f-page-heading-actions', snap.updatedAt > 0 && sp('f-m', fmtRelative(snap.updatedAt, snap.locale)), <Btn onClick={() => store.openPalette({ view: 'jump' })}>{snap.shortcutLabel}</Btn>)),
    dv({ id: 'f-native-tabpanel', role: 'tabpanel', 'aria-labelledby': `f-native-tab-${page}`, tabIndex: 0 }, content),
    <InspectorDrawer mode={drawer} uid={selected?.uid} agent={selected} frame={frame} frameLoading={snap.frameLoading} frameError={snap.frameError} sdk={store.sdk} store={store} locale={snap.locale} isRO={isRO} presets={snap.presets} diffFocus={snap.diffFocus} runContext={findRunContext(snap.runs, selected?.uid, snap.activeRunId)} onSwitchMode={setDrawer} onClose={() => setDrawer(null)} onFocusOrAttach={() => void store.focusAgent(selected)} />,
  )
}
