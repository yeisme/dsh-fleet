/** Unified Cmd+K Command Palette (`shell.overlay`, 0 DOM when closed, Esc closes). */
import { useEffect, useMemo, useRef, useState } from 'react'
import { classifyAgent, sortAgents } from '../shared/attention.js'
import { createT, t } from './i18n.js'
import { Ban, Btn, Card, cleanAgentTitle, cpText, Dot, DshMarkdown, Empty, ensureStyles, errText, Field, formatRelativeTime, Glyph, IconEngine, MRow, Pill, Pills, Tabs, useObj } from './icons.jsx'
import { getRunTemplates, parseArgv } from './runs-view.jsx'
import { useFleetStore } from './store.js'

const TAB_KEYS = [['jump', 'ptj'], ['import', 'im'], ['handoff', 'hn'], ['create', 'ptn'], ['settings', 'st']]
const KINDS = [['agy', 'AGY'], ['claude', 'Claude'], ['codex', 'Codex'], ['pi', 'Pi'], ['opencode', 'OpenCode'], ['shell', 'Shell']]
const POL_KEYS = [['read-only', 'ro', 'ppr'], ['dsh-only', 'ppd', 'pp2'], ['all', 'ppa', 'pp3']]
const VIEW_KEYS = [['import', 'dsh', 'im', 'im'], ['handoff', 'agy', 'hn', 'hn'], ['create', 'codex', 'pvn', 'ptn'], ['settings', 'custom', 'pvs', 'st']]
const dl = (n, txt, m = 'text/markdown') => { const u = URL.createObjectURL(new Blob([txt], { type: `${m};charset=utf-8` })), a = Object.assign(document.createElement('a'), { href: u, download: n }); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 999) }
const SRow = ({ t: title, sub, mono, right }) => <div className="f-sr"><div className="f-c"><strong className="f-tr">{title}</strong><span className={`${mono ? 'f-cwd' : 'f-m'} f-tr`}>{sub}</span></div>{right}</div>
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
  return (
    <form className="f-g3" onSubmit={(e) => { e.preventDefault(); if (v[1].trim()) { onAdd(v); setV(['', '', '']) } }}>
      <Field ph={ph[0]} v={v[0]} set={set(0)} /><Field ph={ph[1]} required v={v[1]} set={set(1)} />
      <div className="f-r"><Field cls="f-g" ph={ph[2]} v={v[2]} set={set(2)} /><Btn pri type="submit" disabled={busy}>{addLabel}</Btn></div>
    </form>
  )
}

function JumpView({ store, snap, getLayout }) {
  const loc = snap.locale, tr = createT(loc)
  const [q, setQ] = useState(''), [idx, setIdx] = useState(0), sid = snap.palette.sessionId
  const items = useMemo(() => {
    const go = () => { store.closePalette(); getLayout?.()?.selectPanel?.('fleet') }
    const out = [
      ...snap.runs.filter((r) => !r.archived).map((r) => ({ id: `r:${r.id}`, g: tr('wtr'), f: 'agy', dot: r.summary?.needsYou > 0 ? 'needs-you' : r.summary?.running > 0 ? 'running' : 'idle', t: r.title || tr('rut'), m: tr('plc', { d: r.summary?.done ?? 0, n: r.summary?.total ?? (r.lanes?.length || 0) }), run: () => { store.selectRun(r.id); store.setWbMode('runs'); go() } })),
      ...sortAgents(snap.agents, snap.seenMap).map((a) => ({ id: `a:${a.uid}`, g: tr('pga'), f: a.family, dot: classifyAgent(a, snap.seenMap), t: cleanAgentTitle(a), m: a.remote ? a.machineLabel : (a.workspaceName || 'Herdr'), run: () => { store.watchAgent(a.uid); store.setWbMode('threads'); go() } })),
    ]
    if (sid) {
      const sw = (id, x, o) => () => { store.closePalette(); void store.switchEngine(sid, id, o).then(() => store.toast(tr('swX', { x }), 'ok')).catch((e) => store.toast(errText(e), 'err')) }
      out.push({ id: 'e:dsh', g: tr('esw'), f: 'dsh', t: tr('pst', { x: tr('nt') }), m: '0ms', run: sw('dsh-native', tr('nt')) })
      snap.presets.filter((x) => x.installed).forEach((p) => out.push({ id: `e:${p.id}`, g: tr('esw'), f: p.family, t: tr('pst', { x: p.label }), m: p.warmReady ? tr('wm') : 'ACP', warm: !!p.warmReady, run: sw(p.id, p.label, { preset: p }) }))
    }
    out.push(
      { id: 'v:wb', g: tr('act'), f: 'shell', t: tr('wot'), m: tr('wtt'), run: go },
      { id: 'v:par', g: tr('act'), f: 'agy', t: tr('nr'), m: tr('wtr'), run: () => store.openPalette({ view: 'create', createMode: 'parallel' }) },
      { id: 'v:arena', g: tr('act'), f: 'claude', t: tr('rna'), m: 'Arena', run: () => store.openPalette({ view: 'create', createMode: 'arena' }) },
      ...VIEW_KEYS.map(([v, f, tk, mk]) => ({ id: `v:${v}`, g: tr('act'), f, t: tr(tk), m: tr(mk), run: () => store.setPaletteView(v) })),
    )
    const term = q.trim().toLowerCase()
    return term ? out.filter((x) => `${x.t} ${x.m} ${x.g}`.toLowerCase().includes(term)) : out
  }, [snap.runs, snap.agents, snap.seenMap, snap.presets, sid, q, loc])

  useEffect(() => setIdx(0), [q])
  return (
    <div className="f-c f-g f-ovh">
      <div className="f-bar"><Glyph name="search" size={14} />
        <input className="f-srch" autoFocus placeholder={tr('sr')} value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'ArrowDown' ? (e.preventDefault(), setIdx((i) => Math.min(items.length - 1, i + 1))) : e.key === 'ArrowUp' ? (e.preventDefault(), setIdx((i) => Math.max(0, i - 1))) : e.key === 'Enter' && items[idx] && (e.preventDefault(), items[idx].run())} />
      </div>
      <div className="f-sc f-p1" role="listbox">
        {!items.length ? <Empty s={tr('nm')} /> : items.map((it, i) => (
          <div key={it.id} className="f-c">
            {(i === 0 || items[i - 1].g !== it.g) && <div className="f-jg">{it.g}</div>}
            <MRow role="option" aria-selected={i === idx} on={i === idx} onMouseEnter={() => setIdx(i)} onClick={it.run}>
              {it.dot && <Dot s={it.dot} />}<IconEngine family={it.f} size={13} /><span className="f-tr f-g">{it.t}</span>
              {it.warm ? <span className="f-warm"><i className="f-wdot" />{tr('wm')}</span> : <span className="f-m">{it.m}</span>}
            </MRow>
          </div>
        ))}
      </div>
      <div className="f-pkf"><span className="f-m">{tr('pjf')}</span><span className="f-m">{tr('pjc', { n: items.length })}</span></div>
    </div>
  )
}

function ImportView({ store, snap, getUiWorkspace }) {
  const { workspaceId, cwd, query: initQ } = snap.palette, { sdk } = store, loc = snap.locale, tr = createT(loc)
  const [st, up] = useObj({ eng: 'all', q: initQ || '', ws: false, items: [], loading: false, sel: null, prev: null, busy: '', err: '' }), fRef = useRef(null)
  const engs = useMemo(() => [['all', tr('al')], ['agy', 'AGY'], ['claude', 'Claude'], ['codex', 'Codex']], [loc])

  const load = async (live = '') => {
    up({ loading: true, err: '' })
    try {
      const r = await sdk.listHistory({ engine: st.eng, q: st.q, cwd: st.ws ? cwd : '', ...(live ? { live } : {}) }), next = r?.items || []
      up({ items: next, loading: false, sel: st.sel && next.some((x) => x.key === st.sel) ? st.sel : next[0]?.key || null })
    } catch (e) { up({ err: errText(e), loading: false }) }
  }
  useEffect(() => { const tm = setTimeout(() => void load(), st.q ? 120 : 0); return () => clearTimeout(tm) }, [st.eng, st.q, st.ws, cwd])
  useEffect(() => {
    if (!st.sel) return up({ prev: null })
    let dead = false
    sdk.previewHistory(st.sel).then((prev) => !dead && up({ prev })).catch(() => !dead && up({ prev: null }))
    return () => { dead = true }
  }, [st.sel])

  const sel = st.items.find((x) => x.key === st.sel), run = runBusy(up, store)
  const imp = (mode) => sel && void run(mode, async () => openB(await sdk.importHistory({ key: sel.key, mode, workspaceId, cwd: cwd || sel.cwd || '' }), store, getUiWorkspace, tr('okD', { x: tr('im') })))
  const upload = (f) => f && !st.busy && (f.size > 2 * 1024 * 1024 ? (up({ err: tr('pfb') }), store.toast(tr('pfb'), 'err')) : void run('up', async () => openB(await sdk.uploadHistory({ filename: f.name, content: await f.text(), mode: 'continue', workspaceId, cwd }), store, getUiWorkspace, tr('okD', { x: f.name }))))

  return (
    <div className="f-c f-g f-ovh" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); upload(e.dataTransfer?.files?.[0]) }}>
      <div className="f-pkb">
        <Pills items={engs} value={st.eng} onChange={(eng) => up({ eng })} />
        <Field cls="f-g" autoFocus type="search" ph={tr('sr')} v={st.q} set={(q) => up({ q })} />
        {cwd && <Pill on={st.ws} onClick={() => up({ ws: !st.ws })}>{tr('pcw')}</Pill>}
        <input ref={fRef} type="file" accept=".json,.md,.jsonl,.txt" className="f-hid" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; upload(f) }} />
        <Btn disabled={!!st.busy} onClick={() => fRef.current?.click?.()}>{st.busy === 'up' ? tr('bs') : tr('piu')}</Btn>
        <Btn icon title={tr('rf')} disabled={st.loading} onClick={() => void load('1')}><Glyph name="refresh" size={13} /></Btn>
      </div>
      <Ban err={st.err} />
      <div className="f-ig">
        <div className="f-sc f-p1" role="listbox">
          {st.loading && !st.items.length ? <Empty s={tr('ld')} /> : !st.items.length ? <Empty s={tr('nm')} /> : st.items.map((it) => (
            <button key={it.key} type="button" role="option" aria-selected={it.key === st.sel} className={`f-it${it.key === st.sel ? ' on' : ''}`} onClick={() => up({ sel: it.key })}>
              <div className="f-r"><IconEngine family={it.family} size={13} /><span className="f-itt f-tr">{it.title}</span><span className="f-m">{formatRelativeTime(it.updatedAt, loc)}</span></div>
              <div className="f-is"><span>{it.engineLabel}{it.messageCount ? ` · ${it.messageCount}` : ''}</span><span className={it.resumable ? 'f-ok' : ''}>{it.resumable ? tr('prs') : tr('ar')}</span></div>
            </button>
          ))}
        </div>
        <div className="f-c f-ovh">
          {!sel ? <Empty s={tr('ppp')} /> : (
            <>
              <div className="f-c f-im">
                <div className="f-r f-btw"><strong className="f-tr">{sel.title}</strong>{st.prev?.totalTurns > 0 && <span className="f-tag">{tr('ptn2', { n: st.prev.totalTurns })}</span>}</div>
                <span className="f-cwd f-tr">{sel.cwd || tr('pnd')}</span>
              </div>
              <div className="f-sc f-c f-p2">
                {!(st.prev?.turns || []).length ? <Empty s={tr('pnp')} /> : st.prev.turns.slice(-10).map((turn, i) => (
                  <div key={i} className={`f-pt${turn.role === 'user' ? ' u' : ''}`}><div className="f-m">{turn.role === 'user' ? tr('usr') : sel.engineLabel}</div><div className="f-md"><DshMarkdown text={turn.text} locale={loc} /></div></div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="f-pkf">
        <span className="f-m f-tr">{tr('pdp', { n: st.items.length })}</span>
        <div className="f-r">
          <Btn disabled={!sel || !!st.busy} onClick={() => imp('readonly')}>{st.busy === 'readonly' ? tr('bs') : tr('ro')}</Btn>
          <Btn pri disabled={!sel || !sel.resumable || !!st.busy} onClick={() => imp('continue')}>{st.busy === 'continue' ? tr('bs') : tr('pb2')}</Btn>
        </div>
      </div>
    </div>
  )
}

function HandoffView({ store, snap, getUiWorkspace }) {
  const { sessionId: sid, cwd, workspaceId } = snap.palette, { sdk } = store, loc = snap.locale, tr = createT(loc)
  const [st, up] = useObj({ data: null, loading: false, busy: '', msg: '', err: '', task: '', now: false, rec: null })

  useEffect(() => {
    if (!sid) return
    let dead = false
    up({ loading: true, err: '', msg: '', rec: null })
    sdk.exportSession(sid).then((data) => !dead && up({ data })).catch((e) => !dead && up({ err: errText(e) })).finally(() => !dead && up({ loading: false }))
    return () => { dead = true }
  }, [sid])

  if (!sid) return <Empty t={tr('pns')} s={tr('pn2')} />
  const { data, loading, busy, msg, err, task, now, rec } = st
  const presets = snap.presets.filter((p) => p.installed), hasAgy = presets.some((p) => p.id === 'agy-acp' || p.family === 'agy')
  const slug = String(data?.title || 'chat').replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-').slice(0, 40) || 'chat'
  const copy = (txt, x) => void cpText(txt).then(() => { const m = tr('cpX', { x }); up({ msg: m, err: '' }); store.toast(m, 'ok') }).catch(() => { up({ err: tr('cpE') }); store.toast(tr('cpE'), 'err') }), run = runBusy(up, store)

  return (
    <div className="f-sc f-c f-p2">
      <Ban err={err} msg={msg} />
      {loading ? <Empty s={tr('ld')} /> : !data ? <Empty s={tr('er')} /> : (
        <>
          <Card title={tr('pex')} right={data.handoff && <span className="f-tag">{tr('ptn2', { n: data.handoff.turnCount })} · {(data.handoff.byteLength / 1024).toFixed(1)} KB</span>}>
            <div className="f-r f-w">
              {[[tr('hn'), 1, () => copy(data.handoff?.text || '', '12 KiB')], [`${tr('cp')} MD`, 0, () => copy(data.markdown || '', 'Markdown')], [tr('pdm'), 0, () => { dl(`${slug}.md`, data.markdown || ''); store.toast(`${slug}.md`, 'info') }], [tr('pdj'), 0, () => { dl(`${slug}.dsh-chat.json`, JSON.stringify(data.bundle, null, 2), 'application/json'); store.toast(`${slug}.dsh-chat.json`, 'info') }]].map(([l, pri, fn]) => (
                <Btn key={l} pri={!!pri} onClick={fn}>{l}</Btn>
              ))}
            </div>
          </Card>
          {presets.length > 0 && (
            <Card title={tr('pfk')}>
              <div className="f-r f-w">{presets.map((p) => (
                <Btn key={p.id} disabled={!!busy} onClick={() => void run(`f:${p.id}`, async () => openB(await sdk.forkSession({ sourceSessionId: sid, targetPresetId: p.id, workspaceId, cwd: cwd || data.cwd || '' }), store, getUiWorkspace, tr('okD', { x: p.label })))}>
                  <IconEngine family={p.family} size={12} />{busy === `f:${p.id}` ? tr('bs') : p.label}
                </Btn>
              ))}</div>
            </Card>
          )}
          {hasAgy && (
            <Card title={tr('pag')}>
              <Field ph={tr('pr')} v={task} set={(v) => up({ task: v })} />
              <div className="f-r f-w">
                <Pill on={now} onClick={() => up({ now: !now })}>{now ? tr('pan') : tr('pao')}</Pill>
                <Btn pri disabled={!!busy} onClick={() => void run('agy', async () => {
                  const r = await sdk.sendToAgy(sid, { task, taskPrompt: task, submitNow: now, cwd: cwd || data.cwd || '' })
                  const nextRec = r?.receipt || null
                  up({ rec: nextRec, msg: tr('snX', { x: 'AGY' }) })
                  store.toast(tr('snX', { x: 'AGY' }), 'ok', nextRec?.cliCommand ? { label: tr('cp'), run: () => copy(nextRec.cliCommand, 'CLI') } : null)
                })}>{busy === 'agy' ? tr('bs') : tr('pag')}</Btn>
              </div>
              {rec && <SRow t={`${rec.state} · ${rec.conversationId?.slice(0, 12)}`} sub={rec.cliCommand} mono right={<Btn onClick={() => copy(rec.cliCommand, 'CLI')}>{tr('cp')}</Btn>} />}
            </Card>
          )}
        </>
      )}
    </div>
  )
}

function CreateView({ store, snap, getLayout }) {
  const { sdk } = store, loc = snap.locale, tr = createT(loc)
  const tpls = useMemo(() => getRunTemplates(loc), [loc])
  const hosts = snap.machines.filter((m) => m.online), hostItems = (hosts.length ? hosts : [{ id: 'local', label: tr('lc') }]).map((m) => [m.id, m.label])
  const defCwd = snap.workspaces.find((w) => w.worktree?.repoRoot)?.worktree?.repoRoot || snap.palette.cwd || ''
  const initTpl = tpls.find((x) => x.id === snap.palette.template) || tpls[0]
  const cloneLanes = (tpl) => tpl.lanes.map((l, i) => ({ ...l, _k: `${tpl.id}-${i}-${Math.random().toString(36).slice(2, 6)}` }))
  const makeArenaLanes = () => [
    { name: 'claude-entry', kind: 'claude', prompt: '', _k: `ar-1-${Math.random().toString(36).slice(2, 6)}` },
    { name: 'codex-entry', kind: 'codex', prompt: '', _k: `ar-2-${Math.random().toString(36).slice(2, 6)}` },
  ]
  const wantArena = snap.palette.createMode === 'arena'

  const [mode, setMode] = useState(snap.palette.createMode === 'parallel' || wantArena || snap.palette.template ? 'parallel' : 'single')
  const [f, setF] = useObj({ m: hostItems[0][0], k: 'agy', wt: false, cwd: defCwd, br: '', base: '', name: '', pr: '', busy: false, err: '' })
  const [p, setP] = useObj({
    m: hostItems[0][0], runMode: wantArena ? 'arena' : 'parallel', title: wantArena ? 'Best-of-N Arena' : initTpl.title,
    cwd: defCwd, base: 'main', wt: true, tpl: wantArena ? '' : initTpl.id, lanes: wantArena ? makeArenaLanes() : cloneLanes(initTpl),
    taskPrompt: '', verifyCmd: '', syncInc: true, portIso: true, apfsCow: false, busy: false, err: '',
  })

  useEffect(() => {
    const ar = snap.palette.createMode === 'arena'
    setMode(snap.palette.createMode === 'parallel' || ar || snap.palette.template ? 'parallel' : 'single')
    if (ar) {
      setP({ runMode: 'arena', wt: true, tpl: '', title: 'Best-of-N Arena', lanes: makeArenaLanes(), err: '' })
    } else if (snap.palette.template) {
      const hit = tpls.find((x) => x.id === snap.palette.template)
      if (hit) setP({ runMode: 'parallel', title: hit.title, tpl: hit.id, lanes: cloneLanes(hit), err: '' })
    }
  }, [snap.palette.createMode, snap.palette.template])

  const up = (k) => (v) => setF({ [k]: v }), runSingle = runBusy(setF, store), runPar = runBusy(setP, store)
  const isArena = p.runMode === 'arena'
  const applyTpl = (tpl) => setP({ runMode: 'parallel', title: tpl.title, tpl: tpl.id, lanes: cloneLanes(tpl), err: '' })
  const switchRunMode = (rm) => {
    if (rm === 'arena') {
      const nextLanes = p.tpl ? makeArenaLanes() : (p.lanes.length >= 2 ? p.lanes : [...p.lanes, { name: 'codex-entry', kind: p.lanes[0]?.kind === 'codex' ? 'claude' : 'codex', prompt: '', _k: `ar-${Date.now()}` }])
      setP({ runMode: 'arena', wt: true, tpl: '', ...(p.tpl ? { title: 'Best-of-N Arena' } : {}), lanes: nextLanes, err: '' })
    } else setP({ runMode: 'parallel', err: '' })
  }
  const patchLane = (idx, patch) => setP({ tpl: '', lanes: p.lanes.map((l, i) => (i === idx ? { ...l, ...patch } : l)) })
  const addLane = () => p.lanes.length < 6 && setP({ tpl: '', lanes: [...p.lanes, { name: `lane-${p.lanes.length + 1}`, kind: 'codex', prompt: '', _k: `l-${Date.now()}` }] })
  const rmLane = (idx) => p.lanes.length > (isArena ? 2 : 1) && setP({ tpl: '', lanes: p.lanes.filter((_, i) => i !== idx) })

  const submitSingle = (e) => {
    e.preventDefault(); if (f.busy) return
    void runSingle(true, async () => {
      const r = await sdk.manageHerdr({ action: 'create-agent', machineId: f.m, kind: f.k, name: f.name, cwd: f.cwd, createWorktree: f.wt, branch: f.br, baseRef: f.base, initialPrompt: f.pr })
      if (r?.ok === false) throw new Error(r.error || tr('er'))
      await store.refreshHerdr(); store.setWbMode('threads'); store.closePalette(); getLayout?.()?.selectPanel?.('fleet')
      store.toast(tr('okD', { x: 'Agent' }), 'ok')
    })
  }
  const submitParallel = (e) => {
    e.preventDefault(); if (p.busy || !p.cwd.trim() || !p.lanes.length) return
    if (isArena && p.lanes.length < 2) { setP({ err: tr('pam') }); return }
    let verifyArgv = null
    try { verifyArgv = parseArgv(p.verifyCmd, loc) } catch (err) { setP({ err: errText(err) }); return }
    void runPar(true, async () => {
      const lanes = p.lanes.map((l, i) => ({ name: l.name.trim() || `lane-${i + 1}`, kind: l.kind, ...(l.prompt.trim() ? { prompt: l.prompt.trim() } : {}) }))
      const r = await sdk.createRun({
        title: p.title.trim() || `${lanes.length}-Lane ${isArena ? 'Arena' : 'Run'}`,
        repoCwd: p.cwd.trim(), baseRef: p.base.trim() || 'main', machineId: p.m, createWorktrees: isArena ? true : p.wt,
        mode: p.runMode, ...(isArena && p.taskPrompt.trim() ? { taskPrompt: p.taskPrompt.trim() } : {}),
        ...(verifyArgv ? { verifyArgv } : {}),
        isolation: { syncWorktreeInclude: p.syncInc, portIsolation: p.portIso, apfsCow: p.apfsCow },
        lanes,
      })
      if (r?.ok === false) throw new Error(r.error || tr('er'))
      if (r?.run) store.upsertRun(r.run, true)
      store.setWbMode('runs'); void store.refreshHerdr(); void store.refreshRuns()
      store.closePalette(); getLayout?.()?.selectPanel?.('fleet')
      store.toast(tr('okD', { x: tr('rcls', { n: lanes.length }) }), 'ok')
    })
  }

  return (
    <form className="f-c f-g f-ovh" onSubmit={mode === 'parallel' ? submitParallel : submitSingle}>
      <div className="f-pkb f-btw">
        <Tabs items={[['single', tr('pm1')], ['parallel', tr('pm2')]]} value={mode} onChange={setMode} />
        {mode === 'parallel' && (
          <div className="f-r">
            <span className="f-m">{tr('ppe')}</span>
            <div className="f-ps sm">{tpls.map((tpl) => <Pill key={tpl.id} on={!isArena && p.tpl === tpl.id} onClick={() => applyTpl(tpl)}>{tpl.chip}</Pill>)}</div>
          </div>
        )}
      </div>

      {mode === 'single' ? (
        <>
          <div className="f-sc f-c f-p2">
            <Ban err={f.err} />
            <Card title={tr('phc')}><Pills items={hostItems} value={f.m} onChange={up('m')} /><Pills items={KINDS} value={f.k} onChange={up('k')} /></Card>
            <Card title={tr('pwc')}>
              <Pills items={[[false, tr('pw0')], [true, tr('pw1')]]} value={f.wt} onChange={up('wt')} />
              <Field ph={f.wt ? tr('prp') : tr('pdr')} v={f.cwd} set={up('cwd')} required={f.wt} />
              {f.wt && <div className="f-g2"><Field ph={tr('pbp')} v={f.br} set={up('br')} required /><Field ph={tr('pbs')} v={f.base} set={up('base')} /></div>}
            </Card>
            <Card title={tr('pnc')}>
              <div className="f-g2"><Field ph={tr('nm2')} v={f.name} set={up('name')} />{f.k !== 'shell' && <Field ph={tr('pr')} v={f.pr} set={up('pr')} />}</div>
            </Card>
          </div>
          <div className="f-pkf"><span className="f-m">{tr('psf')}</span><Btn pri type="submit" disabled={!!f.busy}>{f.busy ? tr('bs') : tr('psg')}</Btn></div>
        </>
      ) : (
        <>
          <div className="f-sc f-c f-p2">
            <Ban err={p.err} />
            <Card title={tr('pmc')} right={hostItems.length > 1 ? <Pills items={hostItems} value={p.m} onChange={(m) => setP({ m })} /> : null}>
              <div className="f-r f-btw f-w">
                <Pills items={[['parallel', tr('prm')], ['arena', 'Best-of-N Arena']]} value={p.runMode} onChange={switchRunMode} />
                <Pill on={isArena || p.wt} disabled={isArena} onClick={() => !isArena && setP({ wt: !p.wt })}>
                  <Glyph name={isArena || p.wt ? 'check' : 'layers'} size={11} />{isArena ? tr('pwa') : tr('pwi')}
                </Pill>
              </div>
              <div className="f-g2">
                <Field ph={tr('ti')} v={p.title} set={(title) => setP({ title })} required />
                <Field ph={tr('pbs')} v={p.base} set={(base) => setP({ base })} />
              </div>
              <Field ph={tr('prp')} v={p.cwd} set={(cwd) => setP({ cwd })} required />
              {isArena && (
                <textarea className="f-in f-tarea" rows={2} placeholder={tr('pak')}
                  value={p.taskPrompt} onChange={(e) => setP({ taskPrompt: e.target.value })} />
              )}
              <div className="f-r f-btw f-w">
                <div className="f-ps sm">
                  <Pill on={p.syncInc} disabled={!isArena && !p.wt} onClick={() => setP({ syncInc: !p.syncInc })}>.worktreeinclude</Pill>
                  <Pill on={p.portIso} disabled={!isArena && !p.wt} onClick={() => setP({ portIso: !p.portIso })}>{tr('ppi')}</Pill>
                  <Pill on={p.apfsCow} disabled={!isArena && !p.wt} onClick={() => setP({ apfsCow: !p.apfsCow })}>APFS CoW</Pill>
                </div>
                <Field cls="sm f-g" ph={tr('pvo')} v={p.verifyCmd} set={(verifyCmd) => setP({ verifyCmd })} />
              </div>
            </Card>
            <Card title={tr(isArena ? 'pla' : 'plp', { n: p.lanes.length })} right={<Btn disabled={p.lanes.length >= 6} onClick={addLane}><Glyph name="plus" size={11} />{tr('pal')}</Btn>}>
              {p.lanes.map((l, i) => (
                <div key={l._k} className="f-lrow">
                  <div className="f-r f-btw">
                    <div className="f-r f-w f-g">
                      <Field cls="sm f-lnm" ph={tr('plh', { n: i + 1 })} v={l.name} set={(name) => patchLane(i, { name })} required />
                      <div className="f-ps sm">
                        {KINDS.map(([id, lbl]) => <Pill key={id} on={l.kind === id} onClick={() => patchLane(i, { kind: id })}>{lbl}</Pill>)}
                      </div>
                    </div>
                    <Btn icon xs title={tr('dl')} disabled={p.lanes.length <= (isArena ? 2 : 1)} onClick={() => rmLane(i)}><Glyph name="close" size={11} /></Btn>
                  </div>
                  <Field cls="sm" ph={tr('pr')} v={l.prompt} set={(prompt) => patchLane(i, { prompt })} />
                </div>
              ))}
            </Card>
          </div>
          <div className="f-pkf">
            <span className="f-m">{isArena ? tr('paf') : tr('ppf')}</span>
            <Btn pri type="submit" disabled={!!p.busy || !p.cwd.trim() || p.lanes.length < (isArena ? 2 : 1)}>
              {p.busy ? tr('bs') : tr('plg', { n: p.lanes.length })}
            </Btn>
          </div>
        </>
      )}
    </form>
  )
}

const DOC_ST = { pass: ['pass', 'done', 'ps', 'f-ok'], warn: ['warn', 'needs-you', 'wn', 'f-wn'], fail: ['fail', 'err', 'er', 'f-er'] }
const TIER_L = { pro: ['Pro', 'pro'], team: ['Team', 'team'] }

function SettingsView({ store, snap }) {
  const { sdk } = store, loc = snap.locale, tr = createT(loc)
  const [st, up] = useObj({ cfg: null, disc: [], ints: [], tel: null, tLoad: false, dLoad: false, dErr: '', licKey: '', probed: {}, busy: '', err: '' })

  const loadTel = () => { up({ tLoad: true }); return sdk.getTelemetry().then((tel) => up({ tel, tLoad: false })).catch(() => up({ tLoad: false })) }
  const loadDoctor = (notify = false) => {
    up({ dLoad: true, dErr: '' })
    return store.refreshDoctor().then((r) => { up({ dLoad: false }); if (notify && r) store.toast(tr('okD', { x: tr('pdc') }), r.overall === 'fail' ? 'err' : 'ok') })
      .catch((e) => { const m = errText(e); up({ dLoad: false, dErr: m }); if (notify) store.toast(m, 'err') })
  }
  useEffect(() => {
    sdk.getConfig().then((r) => up({ cfg: r?.config || { writePolicy: 'dsh-only', sshHosts: [], customAcp: [] }, disc: r?.discoveredMachines || [] })).catch((e) => up({ err: errText(e) }))
    sdk.getHerdrIntegrations().then((r) => up({ ints: r?.integrations || [] })).catch(() => {})
    void loadTel(); void loadDoctor(); void store.refreshLicense().catch(() => {})
  }, [store])

  const run = runBusy(up, store)
  const copyFix = (fix) => void cpText(fix).then(() => store.toast(tr('cpd'), 'ok')).catch(() => store.toast(tr('cpE'), 'err'))
  const activateLic = (e) => {
    e.preventDefault(); const key = st.licKey.trim(); if (!key || st.busy) return
    void run('lic', async () => { const r = await sdk.activateLicense(key); if (r?.license) store.setLicense(r.license); up({ licKey: '' }); void loadDoctor(); store.toast(tr('okD', { x: TIER_L[r?.license?.tier]?.[0] || 'Pro' }), 'ok') })
  }
  const clearLic = () => void run('lic-c', async () => { const r = await sdk.clearLicense(); store.setLicense(r?.license || { tier: 'community', status: 'community', valid: false, seats: 1, source: 'none' }); void loadDoctor(); store.toast(tr('okD', { x: tr('cr') }), 'ok') })
  const patch = (p) => void run('s', async () => { const r = await sdk.updateConfig(p); if (r?.config) up({ cfg: r.config }); void store.refreshHerdr({ discover: '1' }); void store.refreshAcp(); store.toast(tr('okD', { x: tr('st') }), 'ok') })
  const flushPool = () => void run('flush', async () => {
    const r = await sdk.flushAcpPool()
    if (r?.pool && st.tel?.acp) up({ tel: { ...st.tel, acp: { ...st.tel.acp, pool: r.pool } } })
    void loadTel(); void store.refreshAcp()
    store.toast(tr('pfl', { n: r?.flushed || 0 }), 'ok')
  })
  const probePreset = (p) => void run(`p:${p.id}`, async () => {
    const r = await sdk.probeAcpPreset(p.id)
    if (r?.presets) store.setPresets(r.presets); else void store.refreshAcp()
    const v = r?.result?.agentInfo?.version ? `v${r.result.agentInfo.version}` : tr('rd')
    up({ probed: { ...st.probed, [p.id]: v } }); void loadTel(); store.toast(tr('okD', { x: `${p.label} ${v}` }), 'ok')
  })

  const { cfg, disc, ints, tel, tLoad, dLoad, dErr, licKey, probed, busy, err } = st, setArr = (k, fn) => cfg && patch({ [k]: fn(cfg[k] || []) })
  const unadded = disc.filter((m) => !(cfg?.sshHosts || []).some((h) => h.id === m.id))
  const pool = tel?.acp?.pool || {}, hist = tel?.acp?.history || {}, hTel = tel?.herdr || {}
  const doc = snap.doctor, ovr = doc ? (DOC_ST[doc.overall] || DOC_ST.warn) : null
  const lic = snap.license, tier = String(lic?.tier || 'community').toLowerCase(), [tLabel, tCls] = TIER_L[tier] || ['Community', '']
  const lSt = String(lic?.status || 'community').toLowerCase(), lAct = !!lic?.valid || lSt === 'active', canClr = lAct || lSt === 'expired' || lSt === 'invalid' || lic?.source === 'file'
  const expTs = lic?.expiresAt ? new Date(lic.expiresAt) : null, expD = expTs && !Number.isNaN(expTs.getTime()) ? expTs.toISOString().slice(0, 10) : ''
  const curPol = POL_KEYS.find((x) => x[0] === cfg?.writePolicy)

  return (
    <div className="f-sc f-c f-p2">
      <Ban err={err} />
      <Card title={tr('plgC')} right={<Tabs value={loc} onChange={store.setLocale} items={[['zh', '中文'], ['en', 'English']]} />}>
        <span className="f-m">{tr('plgH')}</span>
      </Card>
      <Card title={tr('ptc')} right={<Btn icon xs title={tr('rf')} disabled={tLoad} onClick={() => void loadTel()}><Glyph name="refresh" size={12} /></Btn>}>
        <div className="f-diag">
          <div className="f-stat">
            <div className="f-r f-btw"><span className="f-r"><Dot s={hTel.pushConnected ? 'running' : 'idle'} /><span className="f-m">{tr('php')}</span></span><span className="f-tag">events.subscribe</span></div>
            <div className="f-stat-v">{tel ? (hTel.pushConnected ? tr('wlo') : tr('of')) : '—'}</div>
            <span className="f-m f-tr">{tr('phS', { e: hTel.eventCount ?? 0, w: hTel.activeWatchers ?? 0, l: hTel.activeLeases ?? 0 })}{hTel.activeRuns > 0 ? ` · ${tr('wrn', { n: hTel.activeRuns })}` : ''}</span>
          </div>
          <div className="f-stat">
            <div className="f-r f-btw"><span className="f-m">{tr('ppc')}</span><Btn disabled={!!busy || !(pool.count > 0)} onClick={flushPool}>{busy === 'flush' ? tr('bs') : tr('pfs')}</Btn></div>
            <div className="f-stat-v">{pool.count ?? 0} / {pool.maxProcesses ?? 4}</div>
            <span className="f-m f-tr">{tr('pbn', { n: tel?.acp?.activeBindings ?? 0 })}{pool.entries?.length ? ` · ${pool.entries.map((e) => e.presetId).slice(0, 2).join(', ')}` : ''}</span>
          </div>
          <div className="f-stat">
            <div className="f-r f-btw"><span className="f-m">{tr('phc2')}</span><span className="f-tag f-ok">&lt;2ms</span></div>
            <div className="f-stat-v">{hist.count ?? 0}</div>
            <span className="f-m f-tr">{hist.indexedAt ? tr('pha', { x: formatRelativeTime(hist.indexedAt, loc) }) : tr('phi')}</span>
          </div>
        </div>
      </Card>
      <Card title={tr('pdc')} right={<div className="f-r">{ovr && <span className={`f-pill f-pill--${ovr[0]}`}><Dot s={ovr[1]} />{tr(ovr[2])}{doc.checks?.length ? ` ${doc.summary?.pass ?? 0}/${doc.checks.length}` : ''}</span>}<Btn disabled={dLoad} onClick={() => void loadDoctor(true)}><Glyph name="refresh" size={11} />{dLoad ? tr('bs') : tr('pdr2')}</Btn></div>}>
        {dErr && !doc ? <span className="f-m f-er">{dErr}</span> : !doc ? <span className="f-m">{tr('ld')}</span> : (
          <div className="f-g2 f-doc-g">
            {(doc.checks || []).map((c) => {
              const [, dt, lb, cl] = DOC_ST[c.status] || DOC_ST.warn
              return (
                <div key={c.id} className={`f-dck${c.status === 'warn' ? ' f-dck--warn' : c.status === 'fail' ? ' f-dck--fail' : ''}`}>
                  <div className="f-r f-btw"><span className="f-r f-g"><Dot s={dt} /><strong className="f-tr" title={c.label}>{c.label}</strong></span><span className={`f-m ${cl}`}>{tr(lb)}</span></div>
                  <span className="f-m f-tr" title={c.detail}>{c.detail || '—'}</span>
                  {c.status !== 'pass' && c.fix && <button type="button" className="f-fix" title={c.fix} onClick={() => copyFix(c.fix)}><span className="f-tr">{c.fix}</span><Glyph name="copy" size={11} /></button>}
                </div>
              )
            })}
          </div>
        )}
      </Card>
      <Card title={tr('plic')} right={<div className="f-r"><span className={`f-pill${tCls ? ` f-pill--${tCls}` : ''}`}>{tLabel}</span>{lSt === 'expired' && <span className="f-pill f-pill--warn">{tr('ple')}</span>}{lSt === 'invalid' && <span className="f-pill f-pill--fail">{tr('pli')}</span>}{lic?.source === 'env' && <span className="f-tag">{tr('plv')}</span>}</div>}>
        {lAct || lic?.org || lic?.maskedKey ? (
          <div className="f-lic-m">
            {lic.org && <div><span>{tr('po')}</span><strong>{lic.org}</strong></div>}{lic.seats > 0 && <div><span>{tr('pls')}</span><strong>{lic.seats}</strong></div>}{expD && <div><span>{tr('pt')}</span><strong className="f-cwd">{expD}</strong></div>}{lic.email && <div><span>{tr('pm')}</span><strong>{lic.email}</strong></div>}{lic.maskedKey && <div><span>{tr('pk')}</span><strong className="f-cwd">{lic.maskedKey}</strong></div>}
          </div>
        ) : <span className="f-m">{tr('pfr')}</span>}
        <form className="f-r f-w" onSubmit={activateLic}>
          <Field cls="f-g sm" ph={tr('plh2')} v={licKey} set={(v) => up({ licKey: v })} aria-label={tr('plic')} />
          <Btn pri type="submit" disabled={!!busy || !licKey.trim()}>{busy === 'lic' ? tr('bs') : tr('pac')}</Btn>
          {canClr && <Btn err disabled={!!busy} onClick={clearLic}>{busy === 'lic-c' ? tr('bs') : tr('cr')}</Btn>}
        </form>
      </Card>
      {snap.presets.length > 0 && (
        <Card title={tr('ppb')}>
          <div className="f-g2">
            {snap.presets.map((p) => (
              <div key={p.id} className="f-int">
                <div className="f-r f-g">
                  <IconEngine family={p.family} size={13} />
                  <strong className="f-tr">{p.label}</strong>
                  {p.warmReady && <span className="f-warm"><i className="f-wdot" />{tr('wm')}</span>}
                  {!p.warmReady && p.hasCachedCatalog && <span className="f-tag">{tr('pch2')}</span>}
                  {probed[p.id] && <span className="f-tag f-ok">{probed[p.id]}</span>}
                </div>
                {p.installed
                  ? <Btn disabled={!!busy} onClick={() => probePreset(p)}>{busy === `p:${p.id}` ? tr('bs') : tr('pp')}</Btn>
                  : <span className="f-tag">{tr('ni')}</span>}
              </div>
            ))}
          </div>
        </Card>
      )}
      <Card title={tr('ppl')}>
        <Pills items={POL_KEYS.map(([id, lk]) => [id, tr(lk)])} value={cfg?.writePolicy} disabled={!cfg || !!busy} onChange={(v) => patch({ writePolicy: v })} />
        <span className="f-m">{curPol ? tr(curPol[2]) : ''}</span>
      </Card>
      {ints.length > 0 && (
        <Card title={tr('pic2', { n: ints.length })}>
          <div className="f-g2">
            {ints.map((it) => {
              const id = it.id || it.target, s = it.status || it.state || 'missing', cur = s === 'current' || s === 'installed' || s === 'ok', old = s === 'outdated' || s === 'stale'
              return (
                <div key={id} className="f-int">
                  <div className="f-r f-g"><Dot s={cur ? 'running' : old ? 'needs-you' : 'idle'} /><strong className="f-tr">{it.label || id}</strong></div>
                  {cur ? <span className="f-tag f-ok">{tr('pis')}{it.version ? ` ${it.version}` : ''}</span> : <Btn disabled={!!busy || cfg?.writePolicy === 'read-only'} onClick={() => void run(`i:${id}`, async () => { const r = await sdk.installHerdrIntegration(id); if (r?.integrations) up({ ints: r.integrations }); store.toast(tr('okD', { x: it.label || id }), 'ok') })}>{busy === `i:${id}` ? tr('bs') : old ? tr('pup') : tr('pib')}</Btn>}
                </div>
              )
            })}
          </div>
        </Card>
      )}
      <Card title={tr('psc')}>
        {(cfg?.sshHosts || []).map((h) => (
          <SRow key={h.id} t={h.label} sub={h.user ? `${h.user}@${h.host}` : h.host} mono right={
            <div className="f-r">
              <Pill on={h.enabled !== false} disabled={!!busy} onClick={() => setArr('sshHosts', (l) => l.map((x) => (x.id === h.id ? { ...x, enabled: x.enabled === false } : x)))}>{h.enabled !== false ? tr('pon') : tr('pob')}</Pill>
              <Btn disabled={!!busy} onClick={() => setArr('sshHosts', (l) => l.filter((x) => x.id !== h.id))}>{tr('dl')}</Btn>
            </div>
          } />
        ))}
        {unadded.length > 0 && <div className="f-r f-w">{unadded.map((m) => <Btn key={m.id} disabled={!!busy} onClick={() => setArr('sshHosts', (l) => [...l, { id: m.id, label: m.label, host: m.host, ...(m.user ? { user: m.user } : {}), enabled: true }])}>+ {m.label}</Btn>)}</div>}
        <TriForm ph={[tr('nm2'), tr('pfh'), tr('usr')]} addLabel={tr('ad')} busy={!!busy} onAdd={([l, h, u]) => {
          const lb = (l || h).trim(), id = lb.toLowerCase().replace(/[^a-z0-9_.-]/g, '-')
          setArr('sshHosts', (a) => upsertArr(a, { id, label: lb, host: h.trim(), ...(u.trim() ? { user: u.trim() } : {}), enabled: true }))
        }} />
      </Card>
      <Card title={tr('pca')}>
        {(cfg?.customAcp || []).map((a) => <SRow key={a.id} t={a.label} sub={`${a.command} ${(a.args || []).join(' ')}`} mono right={<Btn disabled={!!busy} onClick={() => setArr('customAcp', (l) => l.filter((x) => x.id !== a.id))}>{tr('dl')}</Btn>} />)}
        <TriForm ph={[tr('nm2'), tr('pfc'), tr('pfa')]} addLabel={tr('ad')} busy={!!busy} onAdd={([l, c, a]) => {
          const label = (l || c.split('/').pop() || 'ACP').trim(), id = label.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 32) || `acp-${Date.now()}`
          setArr('customAcp', (arr) => upsertArr(arr, { id, label, command: c.trim(), args: a.trim() ? a.trim().split(/\s+/) : [] }))
        }} />
      </Card>
    </div>
  )
}

const VIEW_MAP = { jump: JumpView, import: ImportView, handoff: HandoffView, create: CreateView, settings: SettingsView }

export const createCommandPalette = ({ store, getUiWorkspace, getLayout }) => function CommandPalette() {
  const snap = useFleetStore(store), { open, view } = snap.palette, loc = snap.locale, tr = createT(loc)
  useEffect(() => { ensureStyles() }, [])
  useEffect(() => { if (!open) return; const k = (e) => e.key === 'Escape' && store.closePalette(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k) }, [open])
  if (!open) return null
  const Active = VIEW_MAP[view] || JumpView
  const tabs = TAB_KEYS.map(([id, k]) => [id, tr(k)])
  return (
    <div className="f-portal f-bg" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && store.closePalette()}>
      <div className="f-pal" role="dialog" aria-modal="true" aria-label={tr('pl')}>
        <div className="f-bar p">
          <Tabs items={tabs} value={view} onChange={store.setPaletteView} />
          <Btn icon aria-label={tr('cl')} onClick={store.closePalette}><Glyph name="close" size={15} /></Btn>
        </div>
        <Active store={store} snap={snap} getUiWorkspace={getUiWorkspace} getLayout={getLayout} />
      </div>
    </div>
  )
}
