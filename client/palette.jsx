/** Unified Cmd+K Command Palette (`shell.overlay`, 0 DOM when closed, Esc closes). */
import { useEffect, useMemo, useRef, useState } from 'react'
import { createT, t } from './i18n.js'
import { Ban, bt, Btn, Card, cleanAgentTitle, copyToast, Dot, d as dv, Empty, ensureStyles, errText, Field, fm, gl, h, IconEngine, MRow, Pill, Pills, s as sp, Tabs, TurnCard, useObj } from './icons.jsx'
import { attentionState, fmtRelative, isAudioEnabled, playCue, setAudioEnabled, shortCwd, sortAgentsByAttention } from './kit/index.js'
import { getRunTemplates, parseArgv } from './runs-view.jsx'
import { useFleetStore } from './store.js'

const TAB_KEYS = [['jump', 'ptj'], ['import', 'im'], ['handoff', 'hn'], ['create', 'ptn'], ['settings', 'st']]
const KINDS = [['agy', 'AGY'], ['claude', 'Claude'], ['codex', 'Codex'], ['pi', 'Pi'], ['opencode', 'OpenCode'], ['shell', 'Shell']]
const POL_KEYS = [['read-only', 'ro', 'ppr'], ['dsh-only', 'ppd', 'pp2'], ['all', 'ppa', 'pp3']]
const VIEW_KEYS = [['import', 'dsh', 'im', 'im'], ['handoff', 'agy', 'hn', 'hn'], ['create', 'codex', 'pvn', 'ptn'], ['settings', 'custom', 'pvs', 'st']]
const DOC_ST = { pass: ['pass', 'done', 'ps', 'f-ok'], warn: ['warn', 'needs-you', 'wn', 'f-wn'], fail: ['fail', 'err', 'er', 'f-er'] }
const TIER_L = { pro: ['Pro', 'pro'], team: ['Team', 'team'] }
const dl = (n, txt, m = 'text/markdown') => { const u = URL.createObjectURL(new Blob([txt], { type: `${m};charset=utf-8` })), a = Object.assign(document.createElement('a'), { href: u, download: n }); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 999) }
const SRow = ({ t: title, sub, mono, right }) => dv('f-sr', dv('f-c', h('strong', 'f-tr', title), sp(`${mono ? 'f-cwd' : 'f-m'} f-tr`, sub)), right)
const upsertArr = (arr, item) => [...arr.filter((x) => x.id !== item.id), item]
const openB = (r, store, getWs, msg) => {
  if (!r?.binding) return
  const sid = r.binding.sessionId
  store.upsertBinding(r.binding); store.closePalette(); getWs?.()?.openSession?.(sid)
  if (msg) store.toast(msg, 'ok', { label: t(store.getSnapshot().locale, 'op'), run: () => getWs?.()?.openSession?.(sid) })
}
const runBusy = (up, store) => async (k, fn) => { up({ busy: k, err: '' }); try { return await fn() } catch (e) { const m = errText(e); up({ err: m }); store?.toast?.(m, 'err') } finally { up({ busy: '' }) } }

function TriForm({ ph, addLabel, busy, onAdd }) {
  const [v, setV] = useState(['', '', '']), set = (i) => (x) => setV((a) => a.map((c, j) => (j === i ? x : c)))
  return fm('f-g3', () => { if (v[1].trim()) { onAdd(v); setV(['', '', '']) } },
    <Field ph={ph[0]} v={v[0]} set={set(0)} />,
    <Field ph={ph[1]} required v={v[1]} set={set(1)} />,
    dv('f-r', <Field cls="f-g" ph={ph[2]} v={v[2]} set={set(2)} />, <Btn pri type="submit" disabled={busy}>{addLabel}</Btn>),
  )
}

function JumpView({ store, snap, getLayout }) {
  const loc = snap.locale, tr = createT(loc), [q, setQ] = useState(''), [idx, setIdx] = useState(0), sid = snap.palette.sessionId
  const items = useMemo(() => {
    const go = () => { store.closePalette(); getLayout?.()?.selectPanel?.('fleet') }
    const out = [
      ...snap.runs.filter((r) => !r.archived).map((r) => ({ id: `r:${r.id}`, g: tr('wtr'), f: 'agy', dot: r.summary?.needsYou > 0 ? 'needs-you' : r.summary?.running > 0 ? 'running' : 'idle', t: r.title || tr('rut'), m: tr('plc', { d: r.summary?.done ?? 0, n: r.summary?.total ?? (r.lanes?.length || 0) }), run: () => { store.selectRun(r.id); store.setWbMode('runs'); go() } })),
      ...sortAgentsByAttention(snap.agents, snap.seenMap).map((a) => { const st = attentionState(a, snap.seenMap); return { id: `a:${a.uid}`, g: tr('pga'), f: a.family, dot: st === 'approval' ? 'needs-you' : st, t: cleanAgentTitle(a), m: a.remote ? a.machineLabel : (shortCwd(a.cwd) || a.workspaceName || 'Herdr'), run: () => { store.watchAgent(a.uid); store.setWbMode('threads'); go() } } }),
    ]
    if (sid) {
      const sw = (id, x, o) => () => { store.closePalette(); void store.switchEngine(sid, id, o).then(() => store.toast(tr('swX', { x }), 'ok')).catch((e) => store.toast(errText(e), 'err')) }
      out.push({ id: 'e:dsh', g: tr('esw'), f: 'dsh', t: tr('pst', { x: tr('nt') }), m: '0ms', run: sw('dsh-native', tr('nt')) })
      snap.presets.filter((x) => x.installed).forEach((p) => out.push({ id: `e:${p.id}`, g: tr('esw'), f: p.family, t: tr('pst', { x: p.label }), m: p.warmReady ? tr('wm') : 'ACP', warm: !!p.warmReady, run: sw(p.id, p.label, { preset: p }) }))
    }
    out.push(
      { id: 'v:wb', g: tr('act'), f: 'shell', t: tr('hcon'), m: tr('wtt'), run: go },
      { id: 'v:par', g: tr('act'), f: 'agy', t: tr('nr'), m: tr('wtr'), run: () => store.openPalette({ view: 'create', createMode: 'parallel' }) },
      { id: 'v:arena', g: tr('act'), f: 'claude', t: tr('rna'), m: 'Arena', run: () => store.openPalette({ view: 'create', createMode: 'arena' }) },
      ...VIEW_KEYS.map(([v, f, tk, mk]) => ({ id: `v:${v}`, g: tr('act'), f, t: tr(tk), m: tr(mk), run: () => store.setPaletteView(v) })),
    )
    const term = q.trim().toLowerCase()
    return term ? out.filter((x) => `${x.t} ${x.m} ${x.g}`.toLowerCase().includes(term)) : out
  }, [snap.runs, snap.agents, snap.seenMap, snap.presets, sid, q, loc])

  useEffect(() => setIdx(0), [q])
  return dv('f-c f-g f-ovh',
    dv('f-bar', gl('search', 14), h('input', { className: 'f-srch', autoFocus: true, placeholder: tr('sr'), 'aria-label': tr('sr'), value: q, onChange: (e) => setQ(e.target.value), onKeyDown: (e) => e.key === 'ArrowDown' ? (e.preventDefault(), setIdx((i) => Math.min(items.length - 1, i + 1))) : e.key === 'ArrowUp' ? (e.preventDefault(), setIdx((i) => Math.max(0, i - 1))) : e.key === 'Enter' && items[idx] && (e.preventDefault(), items[idx].run()) })),
    dv({ className: 'f-sc f-p1', role: 'listbox' }, !items.length ? <Empty s={tr('nm')} /> : items.map((it, i) => dv(['f-c', it.id], (i === 0 || items[i - 1].g !== it.g) && dv('f-jg', it.g), <MRow role="option" aria-selected={i === idx} on={i === idx} onMouseEnter={() => setIdx(i)} onClick={it.run}>{it.dot && <Dot s={it.dot} />}<IconEngine family={it.f} size={13} />{sp('f-tr f-g', it.t)}{it.warm ? sp('f-warm', h('i', 'f-wdot'), tr('wm')) : sp('f-m', it.m)}</MRow>))),
    dv('f-pkf', sp('f-m', tr('pjf')), sp('f-m', tr('pjc', { n: items.length }))),
  )
}

function ImportView({ store, snap, getUiWorkspace }) {
  const { workspaceId, cwd, query: initQ } = snap.palette, { sdk } = store, loc = snap.locale, tr = createT(loc)
  const [st, up] = useObj({ eng: 'all', q: initQ || '', ws: false, items: [], loading: false, sel: null, prev: null, prevErr: '', busy: '', err: '' }), fRef = useRef(null)
  const load = async (live = '') => { up({ loading: true, err: '' }); try { const r = await sdk.listHistory({ engine: st.eng, q: st.q, cwd: st.ws ? cwd : '', ...(live ? { live } : {}) }), next = r?.items || []; up({ items: next, loading: false, sel: st.sel && next.some((x) => x.key === st.sel) ? st.sel : next[0]?.key || null }) } catch (e) { up({ err: errText(e), loading: false }) } }
  useEffect(() => { const tm = setTimeout(() => void load(), st.q ? 120 : 0); return () => clearTimeout(tm) }, [st.eng, st.q, st.ws, cwd])
  useEffect(() => { if (!st.sel) return up({ prev: null, prevErr: '' }); let dead = false; up({ prev: null, prevErr: '' }); sdk.previewHistory(st.sel).then((prev) => !dead && up({ prev })).catch((e) => !dead && up({ prev: null, prevErr: errText(e) })); return () => { dead = true } }, [st.sel])
  const sel = st.items.find((x) => x.key === st.sel), run = runBusy(up, store)
  const imp = (mode) => sel && void run(mode, async () => openB(await sdk.importHistory({ key: sel.key, mode, workspaceId, cwd: cwd || sel.cwd || '' }), store, getUiWorkspace, tr('okD', { x: tr('im') })))
  const upload = (f) => f && !st.busy && (f.size > 2 * 1024 * 1024 ? (up({ err: tr('pfb') }), store.toast(tr('pfb'), 'err')) : void run('up', async () => openB(await sdk.uploadHistory({ filename: f.name, content: await f.text(), mode: 'continue', workspaceId, cwd }), store, getUiWorkspace, tr('okD', { x: f.name }))))

  return dv({ className: 'f-c f-g f-ovh', onDragOver: (e) => e.preventDefault(), onDrop: (e) => { e.preventDefault(); upload(e.dataTransfer?.files?.[0]) } },
    dv('f-pkb',
      <Pills items={[['all', tr('al')], ['agy', 'AGY'], ['claude', 'Claude'], ['codex', 'Codex']]} value={st.eng} onChange={(eng) => up({ eng })} />,
      <Field cls="f-g" autoFocus type="search" ph={tr('sr')} v={st.q} set={(q) => up({ q })} />,
      cwd && <Pill on={st.ws} onClick={() => up({ ws: !st.ws })}>{tr('pcw')}</Pill>,
      h('input', { ref: fRef, type: 'file', accept: '.json,.md,.jsonl,.txt', className: 'f-hid', onChange: (e) => { const f = e.target.files?.[0]; e.target.value = ''; upload(f) } }),
      <Btn disabled={!!st.busy} onClick={() => fRef.current?.click?.()}>{st.busy === 'up' ? tr('bs') : tr('piu')}</Btn>,
      <Btn icon ic="refresh" title={tr('rf')} disabled={st.loading} onClick={() => void load('1')} />,
    ),
    <Ban err={st.err || st.prevErr} />,
    dv('f-ig',
      dv({ className: 'f-sc f-p1', role: 'listbox' }, st.loading && !st.items.length ? <Empty s={tr('ld')} /> : !st.items.length ? <Empty s={tr('nm')} /> : st.items.map((it) => bt(`f-it${it.key === st.sel ? ' on' : ''}`, { key: it.key, role: 'option', 'aria-selected': it.key === st.sel, onClick: () => up({ sel: it.key }) },
        dv('f-r', <IconEngine family={it.family} size={13} />, sp('f-itt f-tr', it.title), sp('f-m', fmtRelative(it.updatedAt, loc))),
        dv('f-is', sp(null, `${it.engineLabel}${it.messageCount ? ` · ${it.messageCount}` : ''}`), sp(it.resumable ? 'f-ok' : null, it.resumable ? tr('prs') : tr('ar'))),
      ))),
      dv('f-c f-ovh', !sel ? <Empty s={tr('ppp')} /> : [
        dv(['f-c f-im', 'im'], dv('f-r f-btw', h('strong', 'f-tr', sel.title), st.prev?.totalTurns > 0 && sp('f-tag', tr('ptn2', { n: st.prev.totalTurns }))), sp('f-cwd f-tr', sel.cwd || tr('pnd'))),
        dv(['f-sc f-c f-p2', 'sc'], !(st.prev?.turns || []).length ? <Empty s={tr('pnp')} /> : st.prev.turns.slice(-10).map((turn, i) => <TurnCard key={i} role={turn.role} author={turn.role === 'user' ? tr('usr') : sel.engineLabel} text={turn.text} locale={loc} />)),
      ]),
    ),
    dv('f-pkf', sp('f-m f-tr', tr('pdp', { n: st.items.length })), dv('f-r', <Btn disabled={!sel || !!st.busy} onClick={() => imp('readonly')}>{st.busy === 'readonly' ? tr('bs') : tr('ro')}</Btn>, <Btn pri disabled={!sel || !sel.resumable || !!st.busy} onClick={() => imp('continue')}>{st.busy === 'continue' ? tr('bs') : tr('pb2')}</Btn>)),
  )
}

function HandoffView({ store, snap, getUiWorkspace }) {
  const { sessionId: sid, cwd, workspaceId } = snap.palette, { sdk } = store, loc = snap.locale, tr = createT(loc)
  const [st, up] = useObj({ data: null, loading: false, busy: '', msg: '', err: '', task: '', now: false, rec: null })
  useEffect(() => { if (!sid) return; let dead = false; up({ loading: true, err: '', msg: '', rec: null }); sdk.exportSession(sid).then((data) => !dead && up({ data })).catch((e) => !dead && up({ err: errText(e) })).finally(() => !dead && up({ loading: false })); return () => { dead = true } }, [sid])
  if (!sid) return <Empty t={tr('pns')} s={tr('pn2')} />
  const { data, loading, busy, msg, err, task, now, rec } = st, presets = snap.presets.filter((p) => p.installed), hasAgy = presets.some((p) => p.id === 'agy-acp' || p.family === 'agy')
  const slug = String(data?.title || 'chat').replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-').slice(0, 40) || 'chat'
  const copy = (txt, x) => void copyToast(txt, null, '', '').then(() => { const m = tr('cpX', { x }); up({ msg: m, err: '' }); store.toast(m, 'ok') }).catch(() => { up({ err: tr('cpE') }); store.toast(tr('cpE'), 'err') }), run = runBusy(up, store)
  return dv('f-sc f-c f-p2',
    <Ban err={err} msg={msg} />,
    loading ? <Empty s={tr('ld')} /> : !data ? <Empty s={tr('er')} /> : [
      <Card key="ex" title={tr('pex')} right={data.handoff && sp('f-tag', `${tr('ptn2', { n: data.handoff.turnCount })} · ${(data.handoff.byteLength / 1024).toFixed(1)} KB`)}>
        {dv('f-r f-w', [[tr('hn'), 1, () => copy(data.handoff?.text || '', '12 KiB')], [`${tr('cp')} MD`, 0, () => copy(data.markdown || '', 'Markdown')], [tr('pdm'), 0, () => { dl(`${slug}.md`, data.markdown || ''); store.toast(`${slug}.md`, 'info') }], [tr('pdj'), 0, () => { dl(`${slug}.dsh-chat.json`, JSON.stringify(data.bundle, null, 2), 'application/json'); store.toast(`${slug}.dsh-chat.json`, 'info') }]].map(([l, pri, fn]) => <Btn key={l} pri={!!pri} onClick={fn}>{l}</Btn>))}
      </Card>,
      presets.length > 0 && <Card key="fk" title={tr('pfk')}>{dv('f-r f-w', presets.map((p) => <Btn key={p.id} disabled={!!busy} onClick={() => void run(`f:${p.id}`, async () => openB(await sdk.forkSession({ sourceSessionId: sid, targetPresetId: p.id, workspaceId, cwd: cwd || data.cwd || '' }), store, getUiWorkspace, tr('okD', { x: p.label })))}><IconEngine family={p.family} size={12} />{busy === `f:${p.id}` ? tr('bs') : p.label}</Btn>))}</Card>,
      hasAgy && <Card key="ag" title={tr('pag')}><Field ph={tr('pr')} v={task} set={(v) => up({ task: v })} />{dv('f-r f-w', <Pill on={now} onClick={() => up({ now: !now })}>{now ? tr('pan') : tr('pao')}</Pill>, <Btn pri disabled={!!busy} onClick={() => void run('agy', async () => { const r = await sdk.sendToAgy(sid, { task, taskPrompt: task, submitNow: now, cwd: cwd || data.cwd || '' }), nr = r?.receipt || null; up({ rec: nr, msg: tr('snX', { x: 'AGY' }) }); store.toast(tr('snX', { x: 'AGY' }), 'ok', nr?.cliCommand ? { label: tr('cp'), run: () => copy(nr.cliCommand, 'CLI') } : null) })}>{busy === 'agy' ? tr('bs') : tr('pag')}</Btn>)}{rec && <SRow t={`${rec.state} · ${rec.conversationId?.slice(0, 12)}`} sub={rec.cliCommand} mono right={<Btn onClick={() => copy(rec.cliCommand, 'CLI')}>{tr('cp')}</Btn>} />}</Card>,
    ],
  )
}

function CreateView({ store, snap, getLayout }) {
  const { sdk } = store, loc = snap.locale, tr = createT(loc), tpls = useMemo(() => getRunTemplates(loc), [loc])
  const hosts = snap.machines.filter((m) => m.online), hostItems = (hosts.length ? hosts : [{ id: 'local', label: tr('lc') }]).map((m) => [m.id, m.label])
  const defCwd = snap.workspaces.find((w) => w.worktree?.repoRoot)?.worktree?.repoRoot || snap.palette.cwd || '', initTpl = tpls.find((x) => x.id === snap.palette.template) || tpls[0]
  const cloneLanes = (tpl) => tpl.lanes.map((l, i) => ({ ...l, _k: `${tpl.id}-${i}-${Math.random().toString(36).slice(2, 6)}` }))
  const makeArenaLanes = () => [{ name: 'claude-entry', kind: 'claude', prompt: '', _k: 'ar-1' }, { name: 'codex-entry', kind: 'codex', prompt: '', _k: 'ar-2' }]
  const wantArena = snap.palette.createMode === 'arena', parFlag = (m, tplId) => m === 'parallel' || m === 'arena' || !!tplId
  const [mode, setMode] = useState(parFlag(snap.palette.createMode, snap.palette.template) ? 'parallel' : 'single')
  const [s, setS] = useObj({ m: hostItems[0][0], k: 'agy', wt: false, cwd: defCwd, br: '', base: '', name: '', pr: '', runMode: wantArena ? 'arena' : 'parallel', title: wantArena ? 'Best-of-N Arena' : initTpl.title, pBase: 'main', pWt: true, tpl: wantArena ? '' : initTpl.id, lanes: wantArena ? makeArenaLanes() : cloneLanes(initTpl), taskPrompt: '', verifyCmd: '', syncInc: true, portIso: true, apfsCow: false, busy: '', err: '' })
  useEffect(() => {
    const ar = snap.palette.createMode === 'arena', hit = snap.palette.template && tpls.find((x) => x.id === snap.palette.template)
    setMode(parFlag(snap.palette.createMode, snap.palette.template) ? 'parallel' : 'single')
    if (ar) setS({ runMode: 'arena', pWt: true, tpl: '', title: 'Best-of-N Arena', lanes: makeArenaLanes(), err: '' })
    else if (hit) setS({ runMode: 'parallel', title: hit.title, tpl: hit.id, lanes: cloneLanes(hit), err: '' })
  }, [snap.palette.createMode, snap.palette.template])

  const up = (k) => (v) => setS({ [k]: v }), run = runBusy(setS, store), isPar = mode === 'parallel', isArena = s.runMode === 'arena'
  const patchLane = (idx, patch) => setS({ tpl: '', lanes: s.lanes.map((l, i) => (i === idx ? { ...l, ...patch } : l)) })
  const addLane = () => s.lanes.length < 6 && setS({ tpl: '', lanes: [...s.lanes, { name: `lane-${s.lanes.length + 1}`, kind: 'codex', prompt: '', _k: `l-${Date.now()}` }] })
  const rmLane = (idx) => s.lanes.length > (isArena ? 2 : 1) && setS({ tpl: '', lanes: s.lanes.filter((_, i) => i !== idx) })

  const onSubmit = () => {
    if (s.busy) return
    if (!isPar) {
      return void run('s', async () => {
        const r = await sdk.manageHerdr({ action: 'create-agent', machineId: s.m, kind: s.k, name: s.name, cwd: s.cwd, createWorktree: s.wt, branch: s.br, baseRef: s.base, initialPrompt: s.pr })
        if (r?.ok === false) throw new Error(r.error || tr('er'))
        store.setWbMode('threads'); void store.refreshHerdr(); store.closePalette(); getLayout?.()?.selectPanel?.('fleet'); store.toast(tr('okD', { x: 'Agent' }), 'ok')
      })
    }
    if (!s.cwd.trim() || !s.lanes.length) return
    if (isArena && s.lanes.length < 2) { setS({ err: tr('pam') }); return }
    let verifyArgv = null
    try { verifyArgv = parseArgv(s.verifyCmd, loc) } catch (err) { setS({ err: errText(err) }); return }
    void run('p', async () => {
      const lanes = s.lanes.map((l, i) => ({ name: l.name.trim() || `lane-${i + 1}`, kind: l.kind, ...(l.prompt.trim() ? { prompt: l.prompt.trim() } : {}) }))
      const r = await sdk.createRun({ title: s.title.trim() || `${lanes.length}-Lane ${isArena ? 'Arena' : 'Run'}`, repoCwd: s.cwd.trim(), baseRef: s.pBase.trim() || 'main', machineId: s.m, createWorktrees: isArena ? true : s.pWt, mode: s.runMode, ...(isArena && s.taskPrompt.trim() ? { taskPrompt: s.taskPrompt.trim() } : {}), ...(verifyArgv ? { verifyArgv } : {}), isolation: { syncWorktreeInclude: s.syncInc, portIsolation: s.portIso, apfsCow: s.apfsCow }, lanes })
      if (r?.ok === false) throw new Error(r.error || tr('er'))
      if (r?.run) store.upsertRun(r.run, true)
      store.setWbMode('runs'); void store.refreshHerdr(); void store.refreshRuns(); store.closePalette(); getLayout?.()?.selectPanel?.('fleet')
      store.toast(tr('okD', { x: tr('rcls', { n: lanes.length }) }), 'ok')
    })
  }

  return fm('f-c f-g f-ovh', onSubmit,
    dv('f-pkb f-btw', <Tabs items={[['single', tr('pm1')], ['parallel', tr('pm2')]]} value={mode} onChange={setMode} />, isPar && dv('f-r', sp('f-m', tr('ppe')), dv('f-ps sm', tpls.map((tpl) => <Pill key={tpl.id} on={!isArena && s.tpl === tpl.id} onClick={() => setS({ runMode: 'parallel', title: tpl.title, tpl: tpl.id, lanes: cloneLanes(tpl), err: '' })}>{tpl.chip}</Pill>)))),
    dv('f-sc f-c f-p2',
      <Ban err={s.err} />,
      !isPar ? [
        <Card key="h" title={tr('phc')}><Pills items={hostItems} value={s.m} onChange={up('m')} /><Pills items={KINDS} value={s.k} onChange={up('k')} /></Card>,
        <Card key="w" title={tr('pwc')}><Pills items={[[false, tr('pw0')], [true, tr('pw1')]]} value={s.wt} onChange={up('wt')} /><Field ph={s.wt ? tr('prp') : tr('pdr')} v={s.cwd} set={up('cwd')} required={s.wt} />{s.wt && dv('f-g2', <Field ph={tr('pbp')} v={s.br} set={up('br')} required />, <Field ph={tr('pbs')} v={s.base} set={up('base')} />)}</Card>,
        <Card key="n" title={tr('pnc')}>{dv('f-g2', <Field ph={tr('nm2')} v={s.name} set={up('name')} />, s.k !== 'shell' && <Field ph={tr('pr')} v={s.pr} set={up('pr')} />)}</Card>,
      ] : [
        <Card key="m" title={tr('pmc')} right={hostItems.length > 1 ? <Pills items={hostItems} value={s.m} onChange={up('m')} /> : null}>
          {dv('f-r f-btw f-w', <Pills items={[['parallel', tr('prm')], ['arena', 'Best-of-N Arena']]} value={s.runMode} onChange={(rm) => rm === 'arena' ? setS({ runMode: 'arena', pWt: true, tpl: '', ...(s.tpl ? { title: 'Best-of-N Arena' } : {}), lanes: s.tpl ? makeArenaLanes() : (s.lanes.length >= 2 ? s.lanes : [...s.lanes, { name: 'codex-entry', kind: s.lanes[0]?.kind === 'codex' ? 'claude' : 'codex', prompt: '', _k: `ar-${Date.now()}` }]), err: '' }) : setS({ runMode: 'parallel', err: '' })} />, <Pill on={isArena || s.pWt} disabled={isArena} onClick={() => !isArena && setS({ pWt: !s.pWt })}>{gl(isArena || s.pWt ? 'check' : 'layers', 11)}{isArena ? tr('pwa') : tr('pwi')}</Pill>)}
          {dv('f-g2', <Field ph={tr('ti')} v={s.title} set={up('title')} required />, <Field ph={tr('pbs')} v={s.pBase} set={up('pBase')} />)}
          <Field ph={tr('prp')} v={s.cwd} set={up('cwd')} required />
          {isArena && h('textarea', { className: 'f-in f-tarea', rows: 2, placeholder: tr('pak'), 'aria-label': tr('pak'), value: s.taskPrompt, onChange: (e) => up('taskPrompt')(e.target.value) })}
          {dv('f-r f-btw f-w', dv('f-ps sm', [['syncInc', '.worktreeinclude'], ['portIso', tr('ppi')], ['apfsCow', 'APFS CoW']].map(([k, lbl]) => <Pill key={k} on={s[k]} disabled={!isArena && !s.pWt} onClick={() => setS({ [k]: !s[k] })}>{lbl}</Pill>)), <Field cls="sm f-g" ph={tr('pvo')} v={s.verifyCmd} set={up('verifyCmd')} />)}
        </Card>,
        <Card key="l" title={tr(isArena ? 'pla' : 'plp', { n: s.lanes.length })} right={<Btn ic="plus" disabled={s.lanes.length >= 6} onClick={addLane}>{tr('pal')}</Btn>}>
          {s.lanes.map((l, i) => dv(['f-lrow', l._k], dv('f-r f-btw', dv('f-r f-w f-g', <Field cls="sm f-lnm" ph={tr('plh', { n: i + 1 })} v={l.name} set={(name) => patchLane(i, { name })} required />, dv('f-ps sm', KINDS.map(([id, lbl]) => <Pill key={id} on={l.kind === id} onClick={() => patchLane(i, { kind: id })}>{lbl}</Pill>))), <Btn icon xs ic="close" title={tr('dl')} disabled={s.lanes.length <= (isArena ? 2 : 1)} onClick={() => rmLane(i)} />), <Field cls="sm" ph={tr('pr')} v={l.prompt} set={(prompt) => patchLane(i, { prompt })} />))}
        </Card>,
      ],
    ),
    dv('f-pkf', sp('f-m', !isPar ? tr('psf') : isArena ? tr('paf') : tr('ppf')), <Btn pri type="submit" disabled={!!s.busy || (isPar ? (!s.cwd.trim() || s.lanes.length < (isArena ? 2 : 1)) : (s.wt && (!s.cwd.trim() || !s.br.trim())))}>{s.busy ? tr('bs') : isPar ? tr('plg', { n: s.lanes.length }) : tr('psg')}</Btn>),
  )
}

function SettingsView({ store, snap }) {
  const { sdk } = store, loc = snap.locale, tr = createT(loc)
  const [st, up] = useObj({ cfg: null, disc: [], ints: [], tel: null, tLoad: false, tErr: '', dLoad: false, dErr: '', licLoad: true, licKey: '', probed: {}, busy: '', err: '', audioOn: isAudioEnabled() })
  const loadTel = () => { up({ tLoad: true, tErr: '' }); return sdk.getTelemetry().then((tel) => up({ tel, tLoad: false })).catch((e) => up({ tLoad: false, tErr: errText(e) })) }
  const loadDoctor = (notify = false) => { up({ dLoad: true, dErr: '' }); return store.refreshDoctor().then((r) => { up({ dLoad: false }); if (notify && r) store.toast(tr('okD', { x: tr('pdc') }), r.overall === 'fail' ? 'err' : 'ok') }).catch((e) => { const m = errText(e); up({ dLoad: false, dErr: m }); if (notify) store.toast(m, 'err') }) }
  useEffect(() => { sdk.getConfig().then((r) => up({ cfg: r?.config || { writePolicy: 'dsh-only', sshHosts: [], customAcp: [] }, disc: r?.discoveredMachines || [] })).catch((e) => up({ err: errText(e) })); sdk.getHerdrIntegrations().then((r) => up({ ints: r?.integrations || [] })).catch((e) => up({ err: errText(e) })); void loadTel(); void loadDoctor(); void store.refreshLicense().then(() => up({ licLoad: false })).catch((e) => up({ licLoad: false, err: errText(e) })) }, [store])

  const run = runBusy(up, store), patch = (p) => void run('s', async () => { const r = await sdk.updateConfig(p); if (r?.config) up({ cfg: r.config }); void store.refreshHerdr({ discover: '1' }); void store.refreshAcp(); store.toast(tr('okD', { x: tr('st') }), 'ok') })
  const { cfg, disc, ints, tel, tLoad, tErr, dLoad, dErr, licLoad, licKey, probed, busy, err } = st, setArr = (k, fn) => cfg && patch({ [k]: fn(cfg[k] || []) })
  const unadded = disc.filter((m) => !(cfg?.sshHosts || []).some((x) => x.id === m.id)), pool = tel?.acp?.pool || {}, hist = tel?.acp?.history || {}, hTel = tel?.herdr || {}
  const doc = snap.doctor, ovr = doc ? (DOC_ST[doc.overall] || DOC_ST.warn) : null, lic = snap.license, [tLabel, tCls] = TIER_L[String(lic?.tier || 'community').toLowerCase()] || ['Community', '']
  const lSt = String(lic?.status || 'community').toLowerCase(), lAct = !!lic?.valid || lSt === 'active', canClr = lAct || lSt === 'expired' || lSt === 'invalid' || lic?.source === 'file'
  const expTs = lic?.expiresAt ? new Date(lic.expiresAt) : null, expD = expTs && !Number.isNaN(expTs.getTime()) ? expTs.toISOString().slice(0, 10) : ''
  const telCards = [
    [[<Dot key="d" s={hTel.pushConnected ? 'running' : 'idle'} />, sp(['f-m', 'l'], tr('php'))], sp('f-tag', 'events.subscribe'), tel ? (hTel.pushConnected ? tr('wlo') : tr('of')) : '—', `${tr('phS', { e: hTel.eventCount ?? 0, w: hTel.activeWatchers ?? 0, l: hTel.activeLeases ?? 0 })}${hTel.activeRuns > 0 ? ` · ${tr('wrn', { n: hTel.activeRuns })}` : ''}`],
    [sp('f-m', tr('ppc')), <Btn disabled={!!busy || !(pool.count > 0)} onClick={() => void run('flush', async () => { const r = await sdk.flushAcpPool(); if (r?.pool && st.tel?.acp) up({ tel: { ...st.tel, acp: { ...st.tel.acp, pool: r.pool } } }); void loadTel(); void store.refreshAcp(); store.toast(tr('pfl', { n: r?.flushed || 0 }), 'ok') })}>{busy === 'flush' ? tr('bs') : tr('pfs')}</Btn>, `${pool.count ?? 0} / ${pool.maxProcesses ?? 4}`, `${tr('pbn', { n: tel?.acp?.activeBindings ?? 0 })}${pool.entries?.length ? ` · ${pool.entries.map((e) => e.presetId).slice(0, 2).join(', ')}` : ''}`],
    [sp('f-m', tr('phc2')), sp('f-tag f-ok', '<2ms'), hist.count ?? 0, hist.indexedAt ? tr('pha', { x: fmtRelative(hist.indexedAt, loc) }) : tr('phi')],
  ]

  return dv('f-sc f-c f-p2',
    <Ban err={err || tErr || (doc ? dErr : '') || snap.acpError} />,
    <Card title={tr('plgC')} right={<Tabs value={loc} onChange={store.setLocale} items={[['zh', '中文'], ['en', 'English']]} />}>{sp('f-m', tr('plgH'))}</Card>,
    <Card title={tr('paud')} right={<Pills items={[[false, tr('pob')], [true, tr('pon')]]} value={st.audioOn} onChange={(v) => { const n = setAudioEnabled(v); up({ audioOn: n }); if (n) playCue('done') }} />}>{sp('f-m', tr('paudh'))}</Card>,
    <Card title={tr('ptc')} right={<Btn icon xs ic="refresh" title={tr('rf')} disabled={tLoad} onClick={() => void loadTel()} />}>{dv('f-diag', telCards.map(([hd, r, v, sub], i) => dv(['f-stat', i], dv('f-r f-btw', sp('f-r', hd), r), dv('f-stat-v', v), sp('f-m f-tr', sub))))}</Card>,
    <Card title={tr('pdc')} right={dv('f-r', ovr && sp(`f-pill f-pill--${ovr[0]}`, <Dot s={ovr[1]} />, tr(ovr[2]), doc.checks?.length ? ` ${doc.summary?.pass ?? 0}/${doc.checks.length}` : ''), <Btn ic="refresh" disabled={dLoad} onClick={() => void loadDoctor(true)}>{dLoad ? tr('bs') : tr('pdr2')}</Btn>)}>
      {dErr && !doc ? sp('f-m f-er', dErr) : !doc ? sp('f-m', tr('ld')) : dv('f-g2 f-doc-g', (doc.checks || []).map((c) => { const [, dt, lb, cl] = DOC_ST[c.status] || DOC_ST.warn; return dv([`f-dck${c.status === 'warn' ? ' f-dck--warn' : c.status === 'fail' ? ' f-dck--fail' : ''}`, c.id], dv('f-r f-btw', sp('f-r f-g', <Dot s={dt} />, h('strong', { className: 'f-tr', title: c.label }, c.label)), sp(`f-m ${cl}`, tr(lb))), sp({ className: 'f-m f-tr', title: c.detail }, c.detail || '—'), c.status !== 'pass' && c.fix && bt('f-fix', { title: c.fix, onClick: () => void copyToast(c.fix, store, tr('cpd'), tr('cpE')) }, sp('f-tr', c.fix), gl('copy', 11))) }))}
    </Card>,
    <Card title={tr('plic')} right={dv('f-r', licLoad ? sp('f-tag f-wn', tr('ld')) : !lic ? sp('f-tag f-wn', tr('plu')) : sp(`f-pill${tCls ? ` f-pill--${tCls}` : ''}`, tLabel), !licLoad && lic && lSt === 'expired' && sp('f-pill f-pill--warn', tr('ple')), !licLoad && lic && lSt === 'invalid' && sp('f-pill f-pill--fail', tr('pli')), !licLoad && lic?.source === 'env' && sp('f-tag', tr('plv')))}>
      {licLoad ? sp('f-m f-wn', tr('ld')) : !lic ? sp('f-m f-wn', tr('plu')) : lAct || lic.org || lic.maskedKey ? dv('f-lic-m', [['po', lic.org], ['pls', lic.seats > 0 ? lic.seats : ''], ['pt', expD, 1], ['pm', lic.email], ['pk', lic.maskedKey, 1]].map(([k, v, m]) => v ? dv([null, k], sp(null, tr(k)), h('strong', m ? 'f-cwd' : null, v)) : null)) : sp('f-m', tr('pfr'))}
      {fm('f-r f-w', () => { const key = licKey.trim(); if (key && !busy) void run('lic', async () => { const r = await sdk.activateLicense(key); if (r?.license) store.setLicense(r.license); up({ licKey: '' }); void loadDoctor(); store.toast(tr('okD', { x: TIER_L[r?.license?.tier]?.[0] || 'Pro' }), 'ok') }) }, <Field cls="f-g sm" ph={tr('plh2')} v={licKey} set={(v) => up({ licKey: v })} aria-label={tr('plic')} />, <Btn pri type="submit" disabled={!!busy || !licKey.trim()}>{busy === 'lic' ? tr('bs') : tr('pac')}</Btn>, canClr && <Btn err disabled={!!busy} onClick={() => void run('lic-c', async () => { const r = await sdk.clearLicense(); store.setLicense(r?.license || { tier: 'community', status: 'community', valid: false, seats: 1, source: 'none' }); void loadDoctor(); store.toast(tr('okD', { x: tr('cr') }), 'ok') })}>{busy === 'lic-c' ? tr('bs') : tr('cr')}</Btn>)}
    </Card>,
    snap.presets.length > 0 && <Card title={tr('ppb')}>{dv('f-g2', snap.presets.map((p) => dv(['f-int', p.id], dv('f-r f-g', <IconEngine family={p.family} size={13} />, h('strong', 'f-tr', p.label), p.warmReady ? sp('f-warm', h('i', 'f-wdot'), tr('wm')) : p.hasCachedCatalog ? sp('f-tag', tr('pch2')) : null, probed[p.id] && sp('f-tag f-ok', probed[p.id])), p.installed ? <Btn disabled={!!busy} onClick={() => void run(`p:${p.id}`, async () => { const r = await sdk.probeAcpPreset(p.id); if (r?.presets) store.setPresets(r.presets); else void store.refreshAcp(); const v = r?.result?.agentInfo?.version ? `v${r.result.agentInfo.version}` : tr('rd'); up({ probed: { ...probed, [p.id]: v } }); void loadTel(); store.toast(tr('okD', { x: `${p.label} ${v}` }), 'ok') })}>{busy === `p:${p.id}` ? tr('bs') : tr('pp')}</Btn> : sp('f-tag', tr('ni')))))}</Card>,
    <Card title={tr('ppl')}><Pills items={POL_KEYS.map(([id, lk]) => [id, tr(lk)])} value={cfg?.writePolicy} disabled={!cfg || !!busy} onChange={(v) => patch({ writePolicy: v })} />{sp('f-m', POL_KEYS.find((x) => x[0] === cfg?.writePolicy)?.[2] ? tr(POL_KEYS.find((x) => x[0] === cfg?.writePolicy)[2]) : '')}</Card>,
    ints.length > 0 && <Card title={tr('pic2', { n: ints.length })}>{dv('f-g2', ints.map((it) => { const id = it.id || it.target, st2 = it.status || it.state || 'missing', cur = st2 === 'current' || st2 === 'installed' || st2 === 'ok', old = st2 === 'outdated' || st2 === 'stale'; return dv(['f-int', id], dv('f-r f-g', <Dot s={cur ? 'running' : old ? 'needs-you' : 'idle'} />, h('strong', 'f-tr', it.label || id)), cur ? sp('f-tag f-ok', `${tr('pis')}${it.version ? ` ${it.version}` : ''}`) : <Btn disabled={!!busy || cfg?.writePolicy === 'read-only'} onClick={() => void run(`i:${id}`, async () => { const r = await sdk.installHerdrIntegration(id); if (r?.integrations) up({ ints: r.integrations }); store.toast(tr('okD', { x: it.label || id }), 'ok') })}>{busy === `i:${id}` ? tr('bs') : old ? tr('pup') : tr('pib')}</Btn>) }))}</Card>,
    <Card title={tr('psc')}>
      {(cfg?.sshHosts || []).map((x) => <SRow key={x.id} t={x.label} sub={x.user ? `${x.user}@${x.host}` : x.host} mono right={dv('f-r', <Pill on={x.enabled !== false} disabled={!!busy} onClick={() => setArr('sshHosts', (l) => l.map((z) => (z.id === x.id ? { ...z, enabled: z.enabled === false } : z)))}>{x.enabled !== false ? tr('pon') : tr('pob')}</Pill>, <Btn disabled={!!busy} onClick={() => setArr('sshHosts', (l) => l.filter((z) => z.id !== x.id))}>{tr('dl')}</Btn>)} />)}
      {unadded.length > 0 && dv('f-r f-w', unadded.map((m) => <Btn key={m.id} disabled={!!busy} onClick={() => setArr('sshHosts', (l) => [...l, { id: m.id, label: m.label, host: m.host, ...(m.user ? { user: m.user } : {}), enabled: true }])}>+ {m.label}</Btn>))}
      <TriForm ph={[tr('nm2'), tr('pfh'), tr('usr')]} addLabel={tr('ad')} busy={!!busy} onAdd={([l, host, u]) => { const lb = (l || host).trim(); setArr('sshHosts', (a) => upsertArr(a, { id: lb.toLowerCase().replace(/[^a-z0-9_.-]/g, '-'), label: lb, host: host.trim(), ...(u.trim() ? { user: u.trim() } : {}), enabled: true })) }} />
    </Card>,
    <Card title={tr('pca')}>
      {(cfg?.customAcp || []).map((a) => <SRow key={a.id} t={a.label} sub={`${a.command} ${(a.args || []).join(' ')}`} mono right={<Btn disabled={!!busy} onClick={() => setArr('customAcp', (l) => l.filter((x) => x.id !== a.id))}>{tr('dl')}</Btn>} />)}
      <TriForm ph={[tr('nm2'), tr('pfc'), tr('pfa')]} addLabel={tr('ad')} busy={!!busy} onAdd={([l, c, a]) => { const label = (l || c.split('/').pop() || 'ACP').trim(); setArr('customAcp', (arr) => upsertArr(arr, { id: label.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 32) || `acp-${Date.now()}`, label, command: c.trim(), args: a.trim() ? a.trim().split(/\s+/) : [] })) }} />
    </Card>,
  )
}

const VIEW_MAP = { jump: JumpView, import: ImportView, handoff: HandoffView, create: CreateView, settings: SettingsView }

export const createCommandPalette = ({ store, getUiWorkspace, getLayout }) => function CommandPalette() {
  const snap = useFleetStore(store), { open, view } = snap.palette, loc = snap.locale, tr = createT(loc)
  const panel = useRef(null), lastFocus = useRef(null)
  useEffect(() => { ensureStyles() }, [])
  useEffect(() => { if (!open) return; const k = (e) => e.key === 'Escape' && store.closePalette(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k) }, [open])
  useEffect(() => {
    if (!open) return
    lastFocus.current = document.activeElement
    const first = panel.current?.querySelector?.('input:not(:disabled), textarea:not(:disabled), button:not(:disabled)')
    const target = first || panel.current
    target?.focus?.()
    return () => lastFocus.current?.focus?.()
  }, [open])
  if (!open) return null
  const Active = VIEW_MAP[view] || JumpView
  return dv({ className: 'f-portal f-bg', role: 'presentation', onMouseDown: (e) => e.target === e.currentTarget && store.closePalette() },
    dv({ ref: panel, className: 'f-pal', role: 'dialog', 'aria-modal': 'true', 'aria-label': tr('pl'), tabIndex: -1 },
      dv('f-bar p', <Tabs items={TAB_KEYS.map(([id, k]) => [id, tr(k)])} value={view} onChange={store.setPaletteView} />, <Btn icon ic="close" ics={15} aria-label={tr('cl')} onClick={store.closePalette} />),
      h(Active, { store, snap, getUiWorkspace, getLayout }),
    ),
  )
}
