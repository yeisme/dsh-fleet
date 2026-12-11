/** Full-width Linear-style HerdrMonitorConsole (zero second left sidebar, SlideDrawer 4-tab inspector, keyboard nav). */
import { useEffect, useMemo, useState } from 'react'
import { createT } from './i18n.js'
import { HerdrEmptyBox } from './herdr-right-tab.jsx'
import { Ban, bt, Btn, cleanAgentTitle, d as dv, ensureStyles, errText, Field, gl, h, IconEngine, PrBadge, s as sp } from './icons.jsx'
import { InspectorDrawer } from './inspector.jsx'
import {
  ActionMenu, attentionRank, attentionState, DEFAULT_SHORTCUTS, fmtDiffStat,
  fmtRelative, QuietMeta, SegSwitch, ShortcutSheet, shortBranch, shortCwd, sortAgentsByAttention, StatusDot,
} from './kit/index.js'
import { RunsView } from './runs-view.jsx'
import { summarizeAgents, useFleetStore } from './store.js'

const INSPECTOR_TABS = ['live', 'diff', 'judge', 'timeline']
const isEditable = (el) => Boolean(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable))

function groupAgentsByRepo(agents, seenMap, defaultLabel) {
  const groups = new Map()
  for (const a of sortAgentsByAttention(agents, seenMap)) {
    const label = shortCwd(a.cwd) || a.workspaceName || defaultLabel, key = label.toLowerCase()
    if (!groups.has(key)) groups.set(key, { key, label, bestRank: attentionRank(a, seenMap), items: [] })
    const g = groups.get(key)
    g.bestRank = Math.min(g.bestRank, attentionRank(a, seenMap))
    g.items.push(a)
  }
  return [...groups.values()].sort((a, b) => a.bestRank - b.bestRank || a.label.localeCompare(b.label))
}

export function HerdrMonitorConsole({ store, getUiWorkspace }) {
  const snap = useFleetStore(store), { sdk } = store, loc = snap.locale, tr = createT(loc)
  const [wsFilter, setWsFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [drawer, setDrawer] = useState(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [renameRow, setRenameRow] = useState(null)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')

  useEffect(() => {
    ensureStyles(); void store.refreshHerdr({ discover: '1' }); void store.refreshRuns()
    return () => { store.watchAgent(null) }
  }, [store])

  const isRO = snap.writePolicy === 'read-only', isRunsMode = snap.wbMode === 'runs'
  const repoOptions = useMemo(() => {
    const seen = new Map()
    for (const a of snap.agents) { const l = shortCwd(a.cwd); if (l && !seen.has(l)) seen.set(l, a.cwd || l) }
    return [...seen.entries()]
  }, [snap.agents])

  const filteredAgents = useMemo(() => snap.agents.filter((a) => {
    if (wsFilter !== 'all' && shortCwd(a.cwd) !== wsFilter) return false
    const st = attentionState(a, snap.seenMap)
    return !(statusFilter === 'running' && st !== 'running') && !(statusFilter === 'approval' && st !== 'approval')
  }), [snap.agents, snap.seenMap, wsFilter, statusFilter])

  const groups = useMemo(() => groupAgentsByRepo(filteredAgents, snap.seenMap, tr('wdw')), [filteredAgents, snap.seenMap, loc])
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups])
  const uid = useMemo(() => (snap.selectedUid && snap.agents.some((a) => a.uid === snap.selectedUid) ? snap.selectedUid : (flat[0]?.uid || snap.agents[0]?.uid || null)), [snap.selectedUid, snap.agents, flat])
  const agent = snap.agents.find((a) => a.uid === uid) || null, frame = snap.activeFrame?.uid === uid ? snap.activeFrame : null
  const summary = useMemo(() => summarizeAgents(snap.agents, snap.seenMap), [snap.agents, snap.seenMap])
  const totals = useMemo(() => snap.agents.reduce((t, a) => ({ added: t.added + Number(a.diffSummary?.added || 0), removed: t.removed + Number(a.diffSummary?.removed || 0) }), { added: 0, removed: 0 }), [snap.agents])

  useEffect(() => { if (drawer && uid) store.watchAgent(uid) }, [store, drawer, uid])

  const runContext = useMemo(() => {
    if (!uid) return null
    const hit = snap.runs.find((r) => r.id === snap.activeRunId && r.lanes?.some((l) => l.uid === uid)) || snap.runs.find((r) => !r.archived && r.lanes?.some((l) => l.uid === uid)) || snap.runs.find((r) => r.lanes?.some((l) => l.uid === uid))
    const lane = hit?.lanes?.find((l) => l.uid === uid) || null
    return hit && lane ? { runId: hit.id, laneId: lane.id, run: hit, lane } : null
  }, [snap.runs, snap.activeRunId, uid])

  const openAgentDrawer = (targetUid, tab = 'live') => { if (targetUid) { store.watchAgent(targetUid); setDrawer(tab) } }
  const onDiffLane = (l, file = '', tab = 'diff') => {
    if (!l?.uid) return
    const same = !file && drawer === tab && uid === l.uid
    store.watchAgent(l.uid); if (file) store.focusDiffFile(l.uid, file, null); setDrawer(same ? null : tab)
  }

  useEffect(() => {
    const win = globalThis.window
    if (typeof win?.addEventListener !== 'function') return
    const onKey = (e) => {
      if (snap.palette.open || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
      if (isEditable(e.target) || isEditable(globalThis.document?.activeElement)) return
      if (e.key === '?') { e.preventDefault(); setSheetOpen((x) => !x); return }
      if (e.key === 'Escape') { if (sheetOpen) setSheetOpen(false); else if (drawer) setDrawer(null); return }
      if (isRunsMode) return
      if (e.key === 'j' || e.key === 'ArrowDown' || e.key === 'k' || e.key === 'ArrowUp') {
        if (!flat.length) return
        e.preventDefault()
        const step = e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1, idx = flat.findIndex((a) => a.uid === uid)
        const next = flat[(idx + step + flat.length) % flat.length]
        if (next) store.watchAgent(next.uid)
      } else if (e.key === 'd' && uid) { e.preventDefault(); setDrawer((c) => (c === 'diff' ? null : 'diff')) }
      else if (e.key === 'a') {
        const aps = flat.filter((a) => attentionState(a, snap.seenMap) === 'approval')
        if (!aps.length) return
        e.preventDefault(); openAgentDrawer(aps[(aps.findIndex((a) => a.uid === uid) + 1) % aps.length].uid, 'live')
      } else if (['1', '2', '3', '4'].includes(e.key) && uid && (drawer || flat.length)) {
        e.preventDefault(); setDrawer(INSPECTOR_TABS[Number(e.key) - 1])
      }
    }
    win.addEventListener('keydown', onKey)
    return () => win.removeEventListener('keydown', onKey)
  }, [snap.palette.open, snap.seenMap, sheetOpen, drawer, isRunsMode, flat, uid])

  const consoleShortcuts = useMemo(() => (locale) => {
    const tl = createT(locale)
    return [{ keys: ['J', 'K'], label: tl('cscj') }, { keys: ['D'], label: tl('cscd') }, { keys: ['A'], label: tl('csca') }, { keys: ['1', '2', '3', '4'], label: tl('csct') }, ...DEFAULT_SHORTCUTS(locale)]
  }, [])

  const run = async (k, fn) => {
    if (busy) return
    setBusy(k); setErr('')
    try { await fn() } catch (e) { const m = errText(e); setErr(m); store.toast(m, 'err') } finally { setBusy('') }
  }

  const doReconnect = () => void run('ref', () => store.reconnectHerdr())
  const runCount = snap.runs.filter((r) => !r.archived).length || snap.runs.length
  const statusItems = [['all', tr('al')], ['running', tr('rn')], ['approval', tr('nd')], ['runs', `${tr('wtr')}${runCount > 0 ? ` (${runCount})` : ''}`]]
  const summaryItems = [
    summary.running > 0 ? { text: tr('rrn', { n: summary.running }), tone: 'ok' } : null,
    summary.needsYou > 0 ? { text: tr('rpn', { n: summary.needsYou }), tone: 'wn' } : null,
    summary.idle > 0 ? tr('caid', { n: summary.idle }) : null,
    (totals.added > 0 || totals.removed > 0) ? `${totals.added > 0 ? `+${totals.added}` : ''} ${totals.removed > 0 ? `-${totals.removed}` : ''}`.trim() : null,
  ]

  return dv('f-root f-con',
    h('header', 'f-con-hd',
      <ActionMenu ariaLabel={tr('wdw')}
        items={[{ id: 'all', label: tr('al'), selected: wsFilter === 'all', onSelect: () => setWsFilter('all') }, ...repoOptions.map(([lbl], idx) => ({ id: lbl, label: lbl, selected: wsFilter === lbl, separatorBefore: idx === 0, onSelect: () => setWsFilter(lbl) }))]}
        trigger={bt('f-b', null, h('span', null, wsFilter === 'all' ? tr('al') : wsFilter), sp('f-chev', gl('chevron', 10)))} />,
      <SegSwitch items={statusItems} value={isRunsMode ? 'runs' : statusFilter} onChange={(next) => { if (next === 'runs') store.setWbMode('runs'); else { store.setWbMode('threads'); setStatusFilter(next) } }} ariaLabel={tr('act')} />,
      <QuietMeta items={summaryItems} />,
      dv('f-r',
        <Btn ic="search" ics={12} onClick={() => store.openPalette({ view: 'jump' })} title={tr('pl')}>{snap.shortcutLabel}</Btn>,
        <Btn icon ic="keyboard" title={tr('csho')} aria-label={tr('csho')} onClick={() => setSheetOpen(true)} />,
        !isRO && <Btn pri ic="plus" onClick={() => store.openPalette({ view: 'create', createMode: isRunsMode ? 'parallel' : 'single', cwd: wsFilter !== 'all' ? (repoOptions.find(([l]) => l === wsFilter)?.[1] || '') : (snap.activeWorkspaceCwd || '') })}>{tr('hspw')}</Btn>,
      ),
    ),

    <Ban err={err} />,

    isRunsMode
      ? dv('f-c f-g f-ovh', <RunsView store={store} snap={snap} isRO={isRO} drawer={drawer} inspectedUid={uid} onOpenLane={(l) => { if (l?.uid) { store.watchAgent(l.uid); store.setWbMode('threads'); setDrawer('live') } }} onDiffLane={onDiffLane} />)
      : dv({ className: 'f-con-list', role: 'listbox', 'aria-label': tr('pga') }, !groups.length
        ? <HerdrEmptyBox snap={snap} isRO={isRO} emptyTitle={tr('nm')} emptyDesc={tr('wah')} emptyAction={<Btn pri ic="plus" onClick={() => store.openPalette({ view: 'create', createMode: 'single' })}>{tr('hspw')}</Btn>} onReconnect={doReconnect} busy={busy === 'ref'} tr={tr} />
        : groups.map((grp) => h('section', { key: grp.key, 'aria-label': grp.label },
          dv('f-jg', `${grp.label} (${grp.items.length})`),
          ...grp.items.map((a) => {
            const att = attentionState(a, snap.seenMap), sel = a.uid === uid, ds = a.diffSummary || null
            const branch = a.worktree?.branch || ds?.branch || '', diffStat = fmtDiffStat(ds?.added, ds?.removed, ds?.changedCount ?? ds?.files, loc), editing = renameRow?.uid === a.uid
            return dv({
              key: a.uid, role: 'option', tabIndex: 0, 'aria-selected': sel, className: `f-con-row${sel ? ' on' : ''}`,
              onClick: () => !editing && openAgentDrawer(a.uid, 'live'),
              onKeyDown: (e) => !editing && (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openAgentDrawer(a.uid, 'live')),
            },
              <StatusDot state={att} />,
              dv('f-con-t',
                <IconEngine family={a.family} size={14} />,
                editing
                  ? h('form', { className: 'f-r f-g', onClick: (e) => e.stopPropagation(), onSubmit: (e) => { e.preventDefault(); const x = renameRow.v.trim(); setRenameRow(null); if (x) void run(`ren:${a.uid}`, async () => { await sdk.manageHerdr({ action: 'rename', uid: a.uid, name: x }); await store.refreshHerdr(); store.toast(tr('okD', { x }), 'ok') }) } },
                    <Field cls="sm f-g" autoFocus v={renameRow.v} set={(v) => setRenameRow({ uid: a.uid, v })} onBlur={() => setRenameRow(null)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setRenameRow(null) }} />)
                  : [h('strong', { key: 's', title: a.title || a.paneId }, cleanAgentTitle(a)), <PrBadge key="p" pr={ds?.pr || a.pr} />],
              ),
              h('div', { title: a.cwd || '' }, <QuietMeta items={[shortBranch(branch), shortCwd(a.cwd), a.remote ? (a.machineLabel || 'SSH') : null]} />),
              dv(null, <QuietMeta items={[diffStat, fmtRelative(a.updatedAt, loc)]} />),
              dv({ className: 'f-r', onClick: (e) => e.stopPropagation() },
                att === 'approval' && <Btn pri disabled={isRO || !!busy} onClick={() => void run(`ans:${a.uid}`, () => store.approveAgent(a, true))}>{tr('halw')}</Btn>,
                <Btn onClick={() => openAgentDrawer(a.uid, 'live')}>{tr('cpk')}</Btn>,
                <Btn ic="diff" onClick={() => openAgentDrawer(a.uid, 'diff')}>Diff</Btn>,
                <Btn disabled={!!busy} onClick={() => void run(`take:${a.uid}`, () => store.takeOverAgent(a.uid, getUiWorkspace))}>{tr('htko')}</Btn>,
                <ActionMenu align="right" ariaLabel={tr('act')}
                  items={[
                    { id: 'focus', label: a.remote ? tr('at') : tr('fc'), icon: gl('focus', 12), onSelect: () => void run(`foc:${a.uid}`, () => store.focusAgent(a)) },
                    ...(!isRO ? [
                      { id: 'rename', label: tr('rm'), icon: gl('edit', 12), onSelect: () => setRenameRow({ uid: a.uid, v: a.title || cleanAgentTitle(a) }) },
                      { id: 'int', label: tr('wcc'), icon: gl('stop', 12), onSelect: () => void run(`int:${a.uid}`, () => store.actAgent(a.uid, { kind: 'keys', keys: ['ctrl+c'] }, false).then(() => store.toast(tr('snX', { x: 'Ctrl+C' }), 'info'))) },
                      { id: 'close', label: tr('wcp'), icon: gl('trash', 12), danger: true, separatorBefore: true, onSelect: () => void run(`cls:${a.uid}`, async () => { await sdk.manageHerdr({ action: 'close-pane', uid: a.uid, confirmed: true }); await store.refreshHerdr(); store.toast(tr('okD', { x: tr('wcp') }), 'ok') }) },
                    ] : []),
                  ]}
                  trigger={<Btn icon xs ic="more" aria-label={tr('wmr')} />} />,
              ),
            )
          }),
        ))),

    h('footer', 'f-con-ft',
      <QuietMeta items={[snap.localOnline ? tr('wlo') : tr('of'), tr('ctot', { n: snap.agents.length }), isRO ? tr('ro') : null]} />,
      <Btn icon ic="refresh" title={tr('rf')} disabled={busy === 'ref'} onClick={doReconnect} />,
      <Btn icon ic="settings" title={tr('st')} onClick={() => store.openPalette({ view: 'settings' })} />,
    ),

    <InspectorDrawer mode={drawer} uid={uid} agent={agent} frame={frame} sdk={sdk} store={store} locale={loc} isRO={isRO} presets={snap.presets} diffFocus={snap.diffFocus} runContext={runContext} onSwitchMode={setDrawer} onClose={() => setDrawer(null)} onFocusOrAttach={() => void store.focusAgent(agent)} />,
    <ShortcutSheet open={sheetOpen} locale={loc} shortcuts={consoleShortcuts} onClose={() => setSheetOpen(false)} />,
  )
}
