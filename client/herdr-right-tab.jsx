/** Official DSH Right Sidebar Herdr Companion Tab (`sidebar.right.pane.tab`). */
import { useEffect, useMemo, useState } from 'react'
import { createT } from './i18n.js'
import { Ban, Btn, cleanAgentTitle, copyToast, d as dv, ensureStyles, errText, Field, fm, gl, h, IconEngine, Pill, Pills, s as sp, TurnCard } from './icons.jsx'
import { InspectorDrawer } from './inspector.jsx'
import {
  attentionState, buildAgentContextDigest, clampText, ConfirmAction, EmptyHint, fmtDiffStat,
  fmtRelative, QuietMeta, redactText, SegSwitch, shortBranch, shortCwd, sortAgentsByAttention, StatusDot,
} from './kit/index.js'
import { herdrBadge, useFleetStore } from './store.js'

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
  const [expandedUid, setExpandedUid] = useState(null)
  const [spawnOpen, setSpawnOpen] = useState(false)
  const [spawnKind, setSpawnKind] = useState('codex')
  const [spawnTask, setSpawnTask] = useState('')
  const [spawnWt, setSpawnWt] = useState(false)
  const [nudge, setNudge] = useState('')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [drawer, setDrawer] = useState(null)
  const [drawerUid, setDrawerUid] = useState(null)

  useEffect(() => { ensureStyles(); if (!snap.herdrLoaded) void store.refreshHerdr({ discover: '1' }) }, [store, snap.herdrLoaded])
  useEffect(() => {
    if (expandedUid) store.watchAgent(expandedUid)
    return () => { if (expandedUid) store.watchAgent(null) }
  }, [store, expandedUid])

  const isRO = snap.writePolicy === 'read-only'
  const matchesWs = (a) => {
    if (!activeCwd && !activeWsId) return true
    if (activeWsId && a?.workspaceId === activeWsId) return true
    const p1 = normPath(a?.cwd), p2 = normPath(activeCwd)
    const home1 = /^\/(?:users|home)\/[^/]+$|^~$/.test(p1)
    return Boolean(p1 && p2 && (p1 === p2 || p1.startsWith(`${p2}/`) || (!home1 && p2.startsWith(`${p1}/`))))
  }
  const sorted = useMemo(() => sortAgentsByAttention(scope === 'current' && (activeCwd || activeWsId) ? snap.agents.filter(matchesWs) : snap.agents, snap.seenMap), [snap.agents, snap.seenMap, scope, activeCwd, activeWsId])

  const frame = snap.activeFrame?.uid === expandedUid ? snap.activeFrame : null
  const drawerAgent = snap.agents.find((a) => a.uid === drawerUid) || null, drawerFrame = snap.activeFrame?.uid === drawerUid ? snap.activeFrame : null

  const run = async (k, fn) => {
    if (busy) return
    setBusy(k); setErr('')
    try { await fn() } catch (e) { setErr(errText(e)) } finally { setBusy('') }
  }
  const copyDigest = (agent) => {
    const f = snap.activeFrame?.uid === agent.uid ? snap.activeFrame : null
    const d = buildAgentContextDigest(agent, f, agent.diffSummary || f?.diffSummary || null, loc)
    if (d) void copyToast(d, store, tr('hdigc'), tr('cpE'))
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

  return dv({ className: 'f-rtab', 'aria-label': 'Herdr' },
    h('header', 'f-rtab-hd',
      <SegSwitch items={[['current', tr('hcur')], ['all', tr('al')]]} value={scope} onChange={setScope} ariaLabel={tr('wdw')} />,
      dv({ className: 'f-r', style: { marginLeft: 'auto' } },
        !isRO && <Btn icon ic="plus" on={spawnOpen} title={tr('hspw')} onClick={() => setSpawnOpen((v) => !v)} />,
        <Btn icon ic="focus" title={tr('hcon')} onClick={openFullConsole} />,
        <Btn icon ic="refresh" title={tr('rf')} onClick={() => void store.refreshHerdr({ discover: '1' })} />,
      ),
    ),

    <Ban err={err} />,

    spawnOpen && !isRO && fm({ className: 'f-card f-p1', style: { margin: '6px 8px' } }, submitSpawn,
      dv('f-r f-btw', h('strong', 'f-m', tr('hspw')), <Btn icon xs ic="close" onClick={() => setSpawnOpen(false)} />),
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
        const att = attentionState(a, snap.seenMap), open = expandedUid === a.uid, ds = a.diffSummary || (open ? frame?.diffSummary : null)
        const diffStat = fmtDiffStat(ds?.added, ds?.removed, ds?.changedCount ?? ds?.files, loc), branch = a.worktree?.branch || ds?.branch || ''
        const turns = open && frame?.transcriptBound && Array.isArray(frame.turns) ? frame.turns.slice(-5) : []
        const screenTail = open && frame?.screen ? clampText(redactText(frame.screen), 1200) : ''
        const toggleOpen = () => { setNudge(''); setErr(''); setExpandedUid((c) => (c === a.uid ? null : a.uid)) }

        return dv({ key: a.uid, role: 'listitem', className: `f-rtab-it${open ? ' on' : ''}` },
          dv({ className: 'f-r f-btw', role: 'button', tabIndex: 0, 'aria-expanded': open, onClick: toggleOpen, onKeyDown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggleOpen()) },
            dv('f-rtab-it-t f-g', <StatusDot state={att} />, <IconEngine family={a.family} size={13} />, h('strong', { title: a.title || a.paneId }, cleanAgentTitle(a))),
            diffStat && sp('f-m f-cwd', diffStat),
          ),
          dv({ title: a.cwd || '' }, <QuietMeta items={[shortBranch(branch), shortCwd(a.cwd), a.remote ? (a.machineLabel || 'SSH') : null, fmtRelative(a.updatedAt, loc)]} />),
          att === 'approval' && dv({ className: 'f-r', style: { marginTop: 4 }, onClick: (e) => e.stopPropagation() },
            <Btn pri disabled={isRO || !!busy} onClick={() => void run(`ans:${a.uid}`, () => store.approveAgent(a, true))}>{tr('halw')}</Btn>,
            <Btn err disabled={isRO || !!busy} onClick={() => void run(`ans:${a.uid}`, () => store.approveAgent(a, false))}>{tr('hdny')}</Btn>,
          ),
          open && dv({ className: 'f-c', style: { marginTop: 6, gap: 6 }, onClick: (e) => e.stopPropagation() },
            turns.length > 0
              ? dv({ className: 'f-c', style: { maxHeight: 200, overflowY: 'auto' } }, turns.map((turn, idx) => <TurnCard key={idx} role={turn.role} author={turn.role === 'user' ? tr('usr') : (a.engineLabel || cleanAgentTitle(a))} text={clampText(redactText(turn.text || ''), 480)} locale={loc} />))
              : (screenTail ? h('pre', { className: 'f-an', style: { maxHeight: 160 } }, screenTail) : sp('f-m', snap.frameLoading ? tr('ld') : tr('iwt'))),
            fm('f-r', () => { const txt = nudge.trim(); if (txt && !isRO) void run(`n:${a.uid}`, async () => { await store.actAgent(a.uid, { kind: 'prompt', text: txt }, true); setNudge(''); store.toast(tr('snX', { x: cleanAgentTitle(a) }), 'ok') }) },
              <Field cls="sm f-g" ph={isRO ? tr('ro') : tr('hndg')} v={nudge} set={setNudge} disabled={isRO || !!busy} />,
              <Btn ic="send" type="submit" disabled={isRO || !!busy || !nudge.trim()} />,
            ),
            dv('f-r f-w',
              <Btn ic="diff" onClick={() => { setDrawerUid(a.uid); setDrawer('diff'); store.watchAgent(a.uid) }}>Diff</Btn>,
              !isRO && <ConfirmAction label={tr('hint')} armedLabel={tr('ok')} danger disabled={!!busy} onConfirm={() => void run(`int:${a.uid}`, () => store.actAgent(a.uid, { kind: 'keys', keys: ['ctrl+c'] }, false).then(() => store.toast(tr('snX', { x: 'Ctrl+C' }), 'info')))} />,
              <Btn ic="copy" onClick={() => copyDigest(a)}>{tr('hdig')}</Btn>,
              <Btn ic="focus" disabled={!!busy} onClick={() => void run(`take:${a.uid}`, () => store.takeOverAgent(a.uid, getUiWorkspace))}>{tr('htko')}</Btn>,
            ),
          ),
        )
      })),

    h('footer', 'f-rtab-ft',
      <QuietMeta items={[snap.localOnline ? tr('wlo') : tr('of'), activeCwd ? shortCwd(activeCwd) : null, isRO ? tr('ro') : null]} />,
      <Btn onClick={openFullConsole}>{tr('hcon')}</Btn>,
    ),

    <InspectorDrawer mode={drawer} uid={drawerUid} agent={drawerAgent} frame={drawerFrame} sdk={sdk} store={store} locale={loc} isRO={isRO} presets={snap.presets} diffFocus={snap.diffFocus} onSwitchMode={setDrawer} onClose={() => setDrawer(null)} onFocusOrAttach={() => void store.focusAgent(drawerAgent)} />,
  )
}

export const createHerdrRightTab = ({ store, getUiWorkspace, getLayout }) => (props) => h(HerdrRightTab, { store, getUiWorkspace, getLayout, ...props })
export const createHerdrRightTabTitle = ({ store }) => (props) => h(HerdrRightTabTitle, { store, ...props })
