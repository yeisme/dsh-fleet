/** Official DSH Right Sidebar Herdr Companion Tab (`sidebar.right.pane.tab`). */
import { useEffect, useMemo, useState } from 'react'
import { createT } from './i18n.js'
import { Ban, Btn, cleanAgentTitle, d as dv, ensureStyles, errText, Field, fm, gl, h, IconEngine, Pill, Pills, s as sp, StatusTag } from './icons.jsx'
import { InspectorDrawer } from './inspector.jsx'
import {
  attentionState, EmptyHint, fmtDiffStat,
  fmtRelative, QuietMeta, SegSwitch, shortBranch, shortCwd, sortAgentsByAttention, StatusDot,
} from './kit/index.js'
import { findRunContext, herdrBadge, useFleetStore } from './store.js'

const SPAWN_KINDS = [['agy', 'AGY'], ['claude', 'Claude'], ['codex', 'Codex'], ['pi', 'Pi'], ['opencode', 'OpenCode']]
const normPath = (p) => String(p || '').trim().replace(/\/+$/, '').toLowerCase()

export function HerdrEmptyBox({ snap, isRO, emptyTitle, emptyDesc, emptyAction, onReconnect, busy, tr }) {
  if (!snap.herdrLoaded) return <EmptyHint title={tr('ld')} />
  if (!snap.localOnline && !snap.agents.length) return <EmptyHint icon={gl('agents', 20)} title={tr('wln')} desc={tr('woh')} action={<Btn ic="refresh" disabled={busy} onClick={onReconnect}>{busy ? tr('bs') : tr('wrc')}</Btn>} />
  return <EmptyHint icon={gl('agents', 20)} title={emptyTitle} desc={emptyDesc} action={!isRO ? emptyAction : null} />
}

export function HerdrRightTabTitle({ store }) {
  const snap = useFleetStore(store)
  useEffect(() => { ensureStyles() }, [])
  const { dot, label } = herdrBadge(snap)
  return sp('f-r', <StatusDot state={dot} size={6} />, h('span', null, label))
}

export function HerdrRightTab({ store, getUiWorkspace, getLayout, sessionId, workspaceId, cwd }) {
  const snap = useFleetStore(store), { sdk } = store, loc = snap.locale, tr = createT(loc)
  const activeCwd = cwd || (sessionId ? snap.bindings.get(sessionId)?.cwd : '') || snap.activeWorkspaceCwd || ''
  const activeWsId = workspaceId || (sessionId ? snap.bindings.get(sessionId)?.workspaceId : null) || snap.activeWorkspaceId || null

  const [scope, setScope] = useState(activeCwd || activeWsId ? 'current' : 'all')
  const [spawnOpen, setSpawnOpen] = useState(false)
  const [spawnKind, setSpawnKind] = useState('codex')
  const [spawnTask, setSpawnTask] = useState('')
  const [spawnWt, setSpawnWt] = useState(false)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [drawer, setDrawer] = useState(null)
  const [drawerUid, setDrawerUid] = useState(null)

  useEffect(() => { ensureStyles(); if (!snap.herdrLoaded) void store.refreshHerdr({ discover: '1' }) }, [store, snap.herdrLoaded])

  const isRO = snap.writePolicy === 'read-only'
  const matchesWs = (a) => {
    if (!activeCwd && !activeWsId) return true
    if (activeWsId && a?.workspaceId === activeWsId) return true
    const p1 = normPath(a?.cwd), p2 = normPath(activeCwd)
    const home1 = /^\/(?:users|home)\/[^/]+$|^~$/.test(p1)
    return Boolean(p1 && p2 && (p1 === p2 || p1.startsWith(`${p2}/`) || (!home1 && p2.startsWith(`${p1}/`))))
  }
  const sorted = useMemo(() => sortAgentsByAttention(scope === 'current' && (activeCwd || activeWsId) ? snap.agents.filter(matchesWs) : snap.agents, snap.seenMap), [snap.agents, snap.seenMap, scope, activeCwd, activeWsId])

  const drawerAgent = snap.agents.find((a) => a.uid === drawerUid) || null, drawerFrame = snap.activeFrame?.uid === drawerUid ? snap.activeFrame : null

  const run = async (k, fn) => {
    if (busy) return
    setBusy(k); setErr('')
    try { await fn() } catch (e) { setErr(errText(e)) } finally { setBusy('') }
  }
  const submitSpawn = () => {
    if (isRO || !spawnTask.trim()) return
    void run('spawn', async () => {
      const br = spawnWt && activeCwd ? `herdr/${spawnKind}-${Date.now().toString(36).slice(-4)}` : ''
      const r = await sdk.manageHerdr({ action: 'create', kind: spawnKind, cwd: activeCwd, initialPrompt: spawnTask.trim(), createWorktree: Boolean(br), ...(br ? { branch: br } : {}) })
      if (r?.ok === false) throw new Error(r.error || tr('er'))
      setSpawnTask(''); setSpawnOpen(false); await store.refreshHerdr(); store.toast(tr('okD', { x: spawnKind.toUpperCase() }), 'ok')
    })
  }
  const openFullConsole = () => { store.setWbMode('threads'); getLayout?.()?.selectPanel?.('fleet') }
  const inspect = (a, mode) => { setDrawerUid(a.uid); setDrawer(mode); store.watchAgent(a.uid) }

  return dv({ className: 'f-rtab', 'aria-label': 'Herdr' },
    h('header', 'f-rtab-hd',
      <SegSwitch items={[['current', tr('hcur')], ['all', tr('al')]]} value={scope} onChange={setScope} ariaLabel={tr('wdw')} />,
      dv({ className: 'f-r', style: { marginLeft: 'auto' } },
        !isRO && <Btn icon ic="plus" on={spawnOpen} title={tr('hspw')} onClick={() => setSpawnOpen((v) => !v)} />,
        <Btn icon ic="focus" title={tr('hcon')} onClick={openFullConsole} />,
        <Btn icon ic="refresh" title={tr('rf')} disabled={busy === 'ref'} onClick={() => void run('ref', () => store.refreshHerdr({ discover: '1' }))} />,
      ),
    ),

    <Ban err={err || snap.herdrError} />,
    isRO && dv('f-ban', <StatusTag cls="f-wn" icon="shield" text={tr('syLockT')} title={tr('syLockTip')} />),

    spawnOpen && !isRO && fm({ className: 'f-card f-p1', style: { margin: '6px 8px' } }, submitSpawn,
      dv('f-r f-btw', h('strong', 'f-m', tr('hspw')), <Btn icon xs ic="close" title={tr('cl')} onClick={() => setSpawnOpen(false)} />),
      <Pills items={SPAWN_KINDS} value={spawnKind} onChange={setSpawnKind} disabled={busy === 'spawn'} />,
      <Field cls="sm" ph={tr('htsk')} v={spawnTask} set={setSpawnTask} disabled={busy === 'spawn'} />,
      dv('f-r f-btw',
        <Pill disabled={!activeCwd || busy === 'spawn'} on={spawnWt && Boolean(activeCwd)} onClick={() => setSpawnWt((v) => !v)}>{tr('pw1')}</Pill>,
        <Btn pri type="submit" disabled={busy === 'spawn' || !spawnTask.trim()}>{busy === 'spawn' ? tr('bs') : tr('hrun')}</Btn>,
      ),
    ),

    dv({ className: 'f-rtab-body', role: 'list' }, !sorted.length
      ? <HerdrEmptyBox snap={snap} isRO={isRO} emptyTitle={tr('wna')} emptyDesc={tr('wah')} emptyAction={<Btn pri ic="plus" onClick={() => setSpawnOpen(true)}>{tr('hspw')}</Btn>} onReconnect={() => void store.reconnectHerdr()} busy={busy === 'ref'} tr={tr} />
      : sorted.map((a) => {
        const att = attentionState(a, snap.seenMap), ds = a.diffSummary || {}
        const diffStat = fmtDiffStat(ds.added, ds.removed, ds.changedCount ?? ds.files, loc), branch = a.worktree?.branch || ds.branch || ''
        const openPane = () => { store.watchAgent(a.uid); openFullConsole() }
        return dv({ key: a.uid, role: 'listitem', className: 'f-rtab-it', tabIndex: 0, onClick: openPane, onKeyDown: (e) => { if (['Enter', ' '].includes(e.key) && !e.target?.closest?.('button,a,input,textarea,select,[role="button"]')) { e.preventDefault(); openPane() } } },
          dv('f-r f-btw',
            dv('f-rtab-it-t f-g', <StatusDot state={att} />, <IconEngine family={a.family} size={13} />, h('strong', { title: a.title || a.paneId }, cleanAgentTitle(a))),
            diffStat && sp('f-m f-cwd', diffStat),
          ),
          dv({ title: a.cwd || '' }, <QuietMeta items={[shortBranch(branch), shortCwd(a.cwd), a.remote ? (a.machineLabel || 'SSH') : null, fmtRelative(a.updatedAt, loc)]} />),
          dv('f-r f-w',
            att === 'approval' && <Btn pri disabled={isRO || !!busy} onClick={(e) => { e.stopPropagation(); void run(`ans:${a.uid}`, () => store.approveAgent(a, true)) }}>{tr('halw')}</Btn>,
            att === 'running' && <Btn disabled={isRO || !!busy} onClick={(e) => { e.stopPropagation(); void run(`int:${a.uid}`, () => store.actAgent(a.uid, { kind: 'interrupt' }, true)) }}>Stop</Btn>,
            <Btn onClick={(e) => { e.stopPropagation(); inspect(a, 'live') }}>Live</Btn>,
            <Btn icon xs ic="focus" title={tr('fc')} onClick={(e) => { e.stopPropagation(); void run(`fc:${a.uid}`, () => store.focusAgent(a)) }} />,
            <Btn onClick={(e) => { e.stopPropagation(); openPane() }}>{tr('op')}</Btn>,
            <Btn ic="diff" onClick={(e) => { e.stopPropagation(); inspect(a, 'diff') }}>Diff</Btn>,
          ),
        )
      })),

    h('footer', 'f-rtab-ft',
      dv('f-r f-g',
        <StatusTag cls={isRO ? 'f-wn' : 'f-ok'} icon={isRO ? 'shield' : 'check'} text={tr(isRO ? 'syLock' : 'syIn')} title={`${tr('syInTip')} · ${tr('syPanes')}`} />,
        <StatusTag cls={snap.localOnline ? 'f-ok' : ''} icon={snap.localOnline ? 'check' : 'alert'} text={tr(snap.localOnline ? 'syLive' : 'of')} title={tr('sySyncTip')} />,
        !snap.herdrLoaded && <StatusTag cls="f-wn" icon="refresh" text={tr('sySync')} title={tr('sySyncTip')} />,
      ),
      <QuietMeta items={[activeCwd ? shortCwd(activeCwd) : null]} />,
      <Btn onClick={openFullConsole}>{tr('hcon')}</Btn>,
    ),

    <InspectorDrawer mode={drawer} uid={drawerUid} agent={drawerAgent} frame={drawerFrame} frameLoading={snap.frameLoading} frameError={snap.frameError} sdk={sdk} store={store} locale={loc} isRO={isRO} presets={snap.presets} diffFocus={snap.diffFocus} runContext={findRunContext(snap.runs, drawerUid, snap.activeRunId)} onSwitchMode={setDrawer} onClose={() => setDrawer(null)} onFocusOrAttach={() => void store.focusAgent(drawerAgent)} />,
  )
}

export const createHerdrRightTab = ({ store, getUiWorkspace, getLayout }) => (props) => h(HerdrRightTab, { store, getUiWorkspace, getLayout, ...props })
export const createHerdrRightTabTitle = ({ store }) => (props) => h(HerdrRightTabTitle, { store, ...props })
