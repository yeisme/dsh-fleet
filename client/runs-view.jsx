/** Cindy Orca Parallel Fleet Run Board: Collision Radar, Lane Isolation/Verify/Judge Badges, Arena Scorecard & Receipt Card. */
import { useEffect, useMemo, useRef } from 'react'
import { createT, t } from './i18n.js'
import { Ban, Btn, cleanAgentTitle, Dot, Empty, errText, Field, formatRelativeTime, Glyph, IconEngine, PrBadge, shortPath, useObj } from './icons.jsx'
import { ReceiptModal } from './receipt-card.jsx'

export const RUN_TEMPLATES = Object.freeze([
  { id: 'fullstack', k: '1', lanes: [{ name: 'backend', kind: 'codex', p: '后端 API 与单测', pe: 'Backend API & tests' }, { name: 'frontend', kind: 'claude', p: '前端界面与状态', pe: 'Frontend UI & states' }] },
  { id: 'impl-verify', k: '2', lanes: [{ name: 'implementer', kind: 'codex', p: '核心实现与单测', pe: 'Core feature & tests' }, { name: 'verifier', kind: 'agy', p: '边界与回归审计', pe: 'Parity & regression audit' }] },
  { id: 'three-way', k: '3', lanes: [{ name: 'core', kind: 'codex', p: '核心引擎与状态', pe: 'Core engine & state' }, { name: 'ui', kind: 'claude', p: '界面与交互打磨', pe: 'UI & polish' }, { name: 'qa', kind: 'agy', p: '测试与文档核验', pe: 'Tests & docs' }] },
])

export const getRunTemplates = (locale = 'zh') => RUN_TEMPLATES.map((tpl) => {
  const chip = t(locale, `r${tpl.k}c`)
  return { id: tpl.id, label: `${chip} (${tpl.lanes.length})`, chip, title: chip, desc: t(locale, `r${tpl.k}d`), lanes: tpl.lanes.map((l) => ({ name: l.name, kind: l.kind, prompt: locale === 'zh' ? l.p : l.pe })) }
})

export function parseArgv(raw, locale = 'zh') {
  const s = String(raw || '').trim()
  if (!s) return null
  if (s.includes('\0')) throw new Error(t(locale, 'ren'))
  const out = []
  let cur = '', q = ''
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]
    if (q) { if (ch === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; else if (ch === q) q = ''; else cur += ch }
    else if (ch === "'" || ch === '"') q = ch
    else if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = '' } }
    else cur += ch
  }
  if (q) throw new Error(t(locale, 'req'))
  if (cur) out.push(cur)
  if (!out.length) return null
  if (out.length > 24) throw new Error(t(locale, 'rem'))
  return out
}
const formatArgv = (argv) => (Array.isArray(argv) ? argv.map((a) => (/[\s"'\\]/.test(String(a)) ? JSON.stringify(String(a)) : String(a))).join(' ') : '')

const VERIFY_META = { idle: ['', 'rli'], running: ['pro', 'rn'], pass: ['pass', 'ps'], fail: ['fail', 'fa'], timeout: ['warn', 'rvt'], error: ['fail', 'er'] }
const JUDGE_META = { approve: ['pass', 'rja'], changes_requested: ['warn', 'rjc'], high_risk: ['fail', 'rjr'] }
const fmtDur = (ms) => (ms > 0 ? (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`) : '')

function runStats(run) {
  const s = run?.summary || {}, ls = run?.lanes || []
  return {
    total: s.total ?? ls.length,
    running: s.running ?? ls.filter((l) => l.attention === 'running' || l.status === 'running' || l.state === 'running').length,
    needsYou: s.needsYou ?? ls.filter((l) => l.attention === 'needs-you' || l.options?.length > 0).length,
    done: s.done ?? ls.filter((l) => l.attention === 'done' || l.status === 'done' || l.state === 'done').length,
    changedFiles: s.changedFiles ?? ls.reduce((n, l) => n + (l.diffSummary?.changedCount ?? l.diffSummary?.files ?? 0), 0),
    added: s.added ?? ls.reduce((n, l) => n + (l.diffSummary?.added ?? 0), 0),
    removed: s.removed ?? ls.reduce((n, l) => n + (l.diffSummary?.removed ?? 0), 0),
    collisions: s.collisions ?? (Array.isArray(run?.collisions) ? run.collisions.length : 0),
  }
}

function laneVisual(lane, hasOpts, locale) {
  const att = String(lane?.attention || '').toLowerCase(), st = String(lane?.status || lane?.state || '').toLowerCase()
  if (st === 'discarded') return { dot: 'idle', cls: 'f-m', label: t(locale, 'rld') }
  if (hasOpts || att === 'needs-you' || st === 'waiting' || st === 'approval') return { dot: 'needs-you', cls: 'f-wn', label: t(locale, 'rla'), warn: true }
  if (lane?.error || st === 'error' || st === 'failed') return { dot: 'err', cls: 'f-er', label: t(locale, 'er') }
  if (att === 'running' || st === 'running' || st === 'working' || st === 'creating' || st === 'pending') return { dot: 'running', cls: 'f-ok', label: t(locale, st === 'creating' ? 'rls' : 'rn') }
  if (att === 'done' || att === 'unread-done' || st === 'done' || st === 'completed') return { dot: 'done', cls: 'f-ok', label: t(locale, 'dn') }
  if (att === 'offline' || st === 'offline' || st === 'closed' || st === 'archived') return { dot: 'idle', cls: 'f-m', label: t(locale, 'rle') }
  return { dot: 'idle', cls: 'f-m', label: t(locale, 'rli') }
}

function laneScore(lane, live) {
  const sc = lane?.scorecard || {}, ds = lane?.diffSummary || live?.diffSummary || null, v = lane?.verify || null, j = lane?.judge || null
  return {
    verifyStatus: sc.verifyStatus || v?.status || 'idle', verifyDurationMs: sc.verifyDurationMs ?? v?.durationMs ?? 0, exitCode: sc.exitCode ?? v?.exitCode ?? null,
    filesChanged: sc.filesChanged ?? ds?.changedCount ?? ds?.files ?? ds?.count ?? 0, insertions: sc.insertions ?? ds?.added ?? 0, deletions: sc.deletions ?? ds?.removed ?? 0,
    judgeVerdict: sc.judgeVerdict ?? j?.verdict ?? null, judgeSummary: sc.judgeSummary ?? j?.summary ?? '',
    criticalCount: sc.criticalCount ?? j?.findingCounts?.critical ?? 0, warningCount: sc.warningCount ?? j?.findingCounts?.warning ?? 0,
  }
}

export function RunsSidebarList({ runs, activeRunId, query, isRO, locale = 'zh', onSelect, onCreate }) {
  const tr = createT(locale)
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = (runs || []).filter((r) => !q || `${r.title || ''} ${r.repoCwd || ''} ${r.baseRef || ''} ${r.mode || ''} ${(r.lanes || []).map((l) => `${l.name} ${l.branch || ''}`).join(' ')}`.toLowerCase().includes(q))
    return [...list.filter((r) => !r.archived), ...list.filter((r) => r.archived)]
  }, [runs, query])

  return (
    <div className="f-sc f-p1" role="listbox" aria-label={tr('wtr')}>
      {!isRO && <button type="button" className="f-b pri f-run-new" onClick={onCreate}><Glyph name="plus" size={12} />{tr('nr')}</button>}
      {!filtered.length ? <Empty t={query.trim() ? tr('nm') : tr('rnr')} s={tr('reh')} /> : filtered.map((r) => {
        const s = runStats(r), on = r.id === activeRunId, pct = s.total > 0 ? Math.min(100, Math.round((s.done / s.total) * 100)) : 0
        const dot = s.needsYou > 0 ? 'needs-you' : s.running > 0 ? 'running' : s.total > 0 && s.done >= s.total ? 'done' : 'idle'
        const pCls = s.needsYou > 0 ? 'w' : s.total > 0 && s.done >= s.total ? 'ok' : ''
        return (
          <div key={r.id} role="option" tabIndex={0} aria-selected={on} className={`f-it${on ? ' on' : ''}`}
            onClick={() => onSelect(r.id)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect(r.id))}>
            <div className="f-r f-it-top">
              <Dot s={dot} /><span className="f-itt f-tr" title={r.title}>{r.title || tr('rut')}</span>
              {r.mode === 'arena' && <span className="f-arena-tag">Arena</span>}
              {r.archived ? <span className="f-tag">{tr('ar')}</span> : r.createdAt ? <span className="f-m">{formatRelativeTime(r.createdAt, locale)}</span> : null}
            </div>
            <div className="f-r f-rprog"><span className="f-prog"><i className={`f-prog-f${pCls ? ` ${pCls}` : ''}`} style={{ width: `${pct}%` }} /></span><span className="f-cwd f-m">{s.done}/{s.total}</span></div>
            <div className="f-is">
              {s.collisions > 0 ? <span className="f-wn">{tr('rcn', { n: s.collisions })}</span> : s.needsYou > 0 ? <span className="f-wn">{tr('rpn', { n: s.needsYou })}</span> : s.running > 0 ? <span className="f-ok">{tr('rrn', { n: s.running })}</span> : <span className="f-tr">{shortPath(r.repoCwd) || r.baseRef || tr('wtr')}</span>}
              {(s.added > 0 || s.removed > 0) ? <span className="f-r f-cwd">{s.added > 0 && <span className="f-ok">+{s.added}</span>}{s.removed > 0 && <span className="f-er">-{s.removed}</span>}</span> : s.changedFiles > 0 ? <span className="f-tag">{tr('fl', { n: s.changedFiles })}</span> : null}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function RunsView({ store, snap, isRO, drawer, inspectedUid, onOpenLane, onDiffLane }) {
  const { sdk } = store, loc = snap.locale, tr = createT(loc)
  const run = useMemo(() => snap.runs.find((r) => r.id === snap.activeRunId) || snap.runs.find((r) => !r.archived) || snap.runs[0] || null, [snap.runs, snap.activeRunId])
  const [st, up] = useObj({ bcast: '', busy: '', err: '', cleanOpen: false, rmWt: false, armDel: false, verOpen: false, verCmd: '', armVer: false, armWin: '', colAll: false, outLane: '', receiptOpen: false })
  const timers = useRef({})

  useEffect(() => {
    Object.values(timers.current).forEach((tm) => clearTimeout(tm)); timers.current = {}
    up({ bcast: '', err: '', cleanOpen: false, rmWt: false, armDel: false, verOpen: false, verCmd: formatArgv(run?.verifyArgv), armVer: false, armWin: '', colAll: false, outLane: '', receiptOpen: false })
    return () => { Object.values(timers.current).forEach((tm) => clearTimeout(tm)) }
  }, [run?.id])

  const openTpl = (template, createMode = 'parallel') => store.openPalette({ view: 'create', createMode, ...(template ? { template } : {}) })
  const tpls = useMemo(() => getRunTemplates(loc), [loc])
  if (!run) {
    return (
      <div className="f-onb f-onb--wide">
        <div className="f-r"><span className="f-onb-ic"><Glyph name="layers" size={18} /></span><div className="f-c"><strong className="f-onb-t">{tr('rot')}</strong><span className="f-m">{tr('ros')}</span></div></div>
        <p className="f-onb-p">{tr('rop')}</p>
        <div className="f-tpls">{tpls.map((tpl) => <button key={tpl.id} type="button" className="f-tpl" disabled={isRO} onClick={() => openTpl(tpl.id)}><strong>{tpl.label}</strong><span className="f-m">{tpl.desc}</span></button>)}</div>
        <div className="f-r f-w">
          <Btn pri disabled={isRO} onClick={() => openTpl(null, 'parallel')}><Glyph name="plus" size={12} />{tr('rcp')}</Btn>
          <Btn disabled={isRO} onClick={() => openTpl(null, 'arena')}><Glyph name="trophy" size={12} />{tr('rna')}</Btn>
          <Btn onClick={() => store.setWbMode('threads')}>{tr('wtt')}</Btn>
        </div>
      </div>
    )
  }

  const s = runStats(run), lanes = run.lanes || [], collisions = Array.isArray(run.collisions) ? run.collisions : []
  const isArena = run.mode === 'arena', isRemote = Boolean(run.machineId && run.machineId !== 'local'), hasWt = !!(run.createWorktrees || lanes.some((l) => l.worktree?.isLinkedWorktree)), hasVerifyCmd = Array.isArray(run.verifyArgv) && run.verifyArgv.length > 0
  const exec = async (key, fn) => { up({ busy: key, err: '' }); try { return await fn() } catch (e) { const m = errText(e); up({ err: m }); store.toast(m, 'err'); return null } finally { up({ busy: '' }) } }
  const setArm = (k, val, off = '') => { clearTimeout(timers.current[k]); up({ [k]: val }); timers.current[k] = setTimeout(() => up({ [k]: off }), 4000) }

  const doBroadcast = (e) => {
    e.preventDefault(); const text = st.bcast.trim()
    if (!text || isRO || st.busy || run.archived) return
    void exec('broadcast', async () => {
      const r = await sdk.actRun(run.id, { action: 'broadcast', text }), res = Array.isArray(r?.results) ? r.results : []
      const sent = res.filter((x) => x.ok).length, fail = res.find((x) => x && x.ok === false && x.error)
      if (r?.run) store.upsertRun(r.run); up({ bcast: '' })
      if (!sent && fail) { up({ err: fail.error }); store.toast(fail.error, 'err') }
      else store.toast(sent ? tr('rbo', { n: sent }) : tr('rbn'), sent ? (fail ? 'info' : 'ok') : 'info')
    })
  }
  const doInterrupt = () => !isRO && !st.busy && void exec('interrupt', async () => { const r = await sdk.actRun(run.id, { action: 'interrupt' }); if (r?.run) store.upsertRun(r.run); store.toast(tr('okD', { x: tr('rib') }), 'info') })
  const doVerify = (explicitArgv) => {
    if (isRO || st.busy || isRemote || run.archived) return
    clearTimeout(timers.current.armVer)
    let argv = explicitArgv || null
    if (!argv) { try { argv = parseArgv(st.verCmd, loc) } catch (e) { const m = errText(e); up({ err: m }); store.toast(m, 'err'); return } }
    if (!argv?.length) { up({ verOpen: true, err: tr('rvq') }); return }
    up({ armVer: false })
    void exec('verify', async () => {
      const r = await sdk.verifyRun(run.id, { argv, confirmed: true }), res = Array.isArray(r?.results) ? r.results : [], passN = res.filter((x) => x.status === 'pass').length
      if (r?.run) store.upsertRun(r.run); up({ verOpen: false })
      store.toast(tr('rvd', { p: passN, n: res.length }), passN === res.length && res.length > 0 ? 'ok' : 'info')
    })
  }
  const doAdoptWinner = (lane) => {
    if (isRO || st.busy || run.archived || !lane?.id) return
    clearTimeout(timers.current.armWin); up({ armWin: '' })
    void exec(`win:${lane.id}`, async () => {
      const r = await sdk.actRun(run.id, { action: 'adopt-winner', winnerLaneId: lane.id, confirmed: true, closeLoserPanes: true, removeLoserWorktrees: true })
      if (r?.run) store.upsertRun(r.run); void store.refreshHerdr(); void store.refreshRuns()
      store.toast(tr('rwo', { x: lane.name }), 'ok')
    })
  }
  const doCleanup = () => !isRO && !st.busy && void exec('cleanup', async () => {
    const r = await sdk.actRun(run.id, { action: 'cleanup', confirmed: true, closePanes: true, removeWorktrees: st.rmWt }), fail = (r?.results || []).find((x) => x && x.ok === false && x.error)
    if (r?.run) store.upsertRun(r.run); up({ cleanOpen: false, rmWt: false }); void store.refreshHerdr(); void store.refreshRuns()
    if (fail) { up({ err: fail.error }); store.toast(tr('rcf', { x: fail.error }), 'err') } else store.toast(tr('okD', { x: tr('rcb') }), 'ok')
  })
  const doDelete = () => !isRO && !st.busy && void exec('delete', async () => { await sdk.deleteRun(run.id); store.removeRun(run.id); store.toast(tr('okD', { x: tr('dl') }), 'ok') })
  const answerLane = (lane, opt) => !isRO && lane.uid && !st.busy && void exec(`ans:${lane.id}:${opt.key}`, async () => { await sdk.actHerdr({ uid: lane.uid, kind: 'answer', keys: opt.sendKeys || [opt.key, 'enter'] }); void store.refreshRuns(); store.toast(tr('snX', { x: `${lane.name}: ${opt.label}` }), 'ok') })
  const jumpCollision = (col, laneId) => {
    const target = (laneId ? lanes.find((l) => l.id === laneId) : null) || lanes.find((l) => col.laneIds?.includes(l.id) && l.uid) || lanes.find((l) => col.uids?.includes(l.uid))
    if (target?.uid) onDiffLane(target, col.file, 'diff')
    else store.toast(tr('of'), 'info')
  }

  return (
    <>
      <header className="f-bar">
        <div className="f-r f-hd-l">
          <Glyph name={isArena ? 'trophy' : 'layers'} size={14} /><strong className="f-tr" title={run.title}>{run.title}</strong>
          {isArena && <span className="f-arena-tag">Arena</span>}
          {run.repoCwd && <span className="f-cwd f-tr" title={run.repoCwd}>{shortPath(run.repoCwd)}</span>}
          {run.baseRef && <span className="f-tag f-br">{run.baseRef}</span>}{run.createWorktrees && <span className="f-wt">WT</span>}{run.archived && <span className="f-tag">{tr('ar')}</span>}
        </div>
        <div className="f-r f-hd-r">
          <Btn title={tr('rctp')} onClick={() => up({ receiptOpen: true })}><Glyph name="receipt" size={11} />{tr('rcbt')}</Btn>
          {!run.archived ? (
            <>
              {(isArena || hasVerifyCmd) && !isRemote && (hasVerifyCmd && !st.verOpen
                ? (st.armVer ? <Btn warn disabled={isRO || !!st.busy} onClick={() => doVerify(run.verifyArgv)}><Glyph name="play" size={11} />{tr('okX', { x: tr('rvb') })}</Btn> : <Btn disabled={isRO || !!st.busy} title={formatArgv(run.verifyArgv)} onClick={() => setArm('armVer', true, false)}><Glyph name="play" size={11} />{st.busy === 'verify' ? tr('bs') : tr('rvb')}</Btn>)
                : <Btn on={st.verOpen} disabled={isRO || !!st.busy} onClick={() => up({ verOpen: !st.verOpen })}><Glyph name="play" size={11} />{st.busy === 'verify' ? tr('bs') : tr('rvb')}</Btn>)}
              <Btn disabled={isRO || !!st.busy || !(s.running > 0)} onClick={doInterrupt}><Glyph name="stop" size={11} />{st.busy === 'interrupt' ? tr('bs') : tr('rib')}</Btn>
              <Btn err on={st.cleanOpen} disabled={isRO || !!st.busy} onClick={() => up({ cleanOpen: !st.cleanOpen })}><Glyph name="trash" size={11} />{tr('rcb')}</Btn>
            </>
          ) : !isRO && (st.armDel ? <Btn err disabled={!!st.busy} onClick={doDelete}>{st.busy === 'delete' ? tr('bs') : tr('ok')}</Btn> : <Btn disabled={!!st.busy} onClick={() => up({ armDel: true })}><Glyph name="trash" size={11} />{tr('dl')}</Btn>)}
        </div>
      </header>

      {st.verOpen && !run.archived && (
        <form className="f-verbar" onSubmit={(e) => { e.preventDefault(); doVerify(null) }}>
          <Glyph name="play" size={12} /><Field cls="sm f-g" ph={tr('rvp')} v={st.verCmd} set={(verCmd) => up({ verCmd })} disabled={!!st.busy} />
          <Btn disabled={!!st.busy} onClick={() => up({ verOpen: false })}>{tr('no')}</Btn><Btn warn type="submit" disabled={!!st.busy || !st.verCmd.trim()}>{st.busy === 'verify' ? tr('bs') : tr('rvb')}</Btn>
        </form>
      )}
      {st.cleanOpen && (
        <div className="f-cleanbar" role="region" aria-label={tr('rct')}>
          <div className="f-r f-w"><span className="f-er"><strong>{tr('rct')}</strong></span>{hasWt && <label className="f-chk"><input type="checkbox" checked={st.rmWt} onChange={(e) => up({ rmWt: e.target.checked })} />{tr('rwt')}</label>}</div>
          <div className="f-r"><Btn disabled={!!st.busy} onClick={() => up({ cleanOpen: false, rmWt: false })}>{tr('no')}</Btn><Btn err disabled={!!st.busy} onClick={doCleanup}>{st.busy === 'cleanup' ? tr('bs') : tr('ok')}</Btn></div>
        </div>
      )}

      <div className="f-rsub">
        <div className="f-r f-w f-btw">
          <div className="f-r f-w">
            <span className={`f-tag${s.running > 0 ? ' f-ok' : ''}`}>{tr('rrn', { n: s.running })}</span><span className={`f-tag${s.needsYou > 0 ? ' f-wn' : ''}`}>{tr('rpn', { n: s.needsYou })}</span>
            <span className={`f-tag${s.total > 0 && s.done >= s.total ? ' f-ok' : ''}`}>{tr('rsd', { d: s.done, n: s.total })}</span><span className="f-tag">{tr('fl', { n: s.changedFiles })}</span>
            {s.collisions > 0 && <span className="f-tag f-wn">{tr('rcn', { n: s.collisions })}</span>}
            {(s.added > 0 || s.removed > 0) && <span className="f-r f-cwd">{s.added > 0 && <span className="f-ok">+{s.added}</span>}{s.removed > 0 && <span className="f-er">-{s.removed}</span>}</span>}
          </div>
          {!isRO && <Btn onClick={() => openTpl(null, isArena ? 'arena' : 'parallel')}><Glyph name="plus" size={11} />{tr('nr')}</Btn>}
        </div>
        {isArena && run.taskPrompt && <div className="f-atask" title={run.taskPrompt}><strong>{tr('rst')}</strong><span>{run.taskPrompt}</span></div>}
        {!run.archived && <form className="f-bcast" onSubmit={doBroadcast}><Field cls="sm f-g" ph={isRO ? tr('ro') : tr('rbp')} v={st.bcast} set={(bcast) => up({ bcast })} disabled={isRO || !!st.busy} /><Btn pri type="submit" disabled={isRO || !!st.busy || !st.bcast.trim()}><Glyph name="send" size={11} />{st.busy === 'broadcast' ? tr('bs') : tr('rbb')}</Btn></form>}
      </div>

      {run.hookNotice?.status === 'untrusted' && <div className="f-ban">{tr('rhk', { h: String(run.hookNotice.hash || '').slice(0, 8) })}</div>}
      {collisions.length > 0 && (
        <div className="f-colban" role="region" aria-label={tr('rcl', { n: collisions.length })}>
          <div className="f-r f-btw f-w">
            <span className="f-r f-wn"><Glyph name="alert" size={13} /><strong>{tr('rcl', { n: collisions.length })}</strong></span>
            {collisions.length > 5 && <Btn onClick={() => up({ colAll: !st.colAll })}>{st.colAll ? tr('rcc') : `${tr('al')} (${collisions.length})`}</Btn>}
          </div>
          <div className="f-c">
            {(st.colAll ? collisions : collisions.slice(0, 5)).map((col) => (
              <div key={col.file} className="f-colrow">
                <span className={`f-pill f-pill--${col.severity === 'high' ? 'fail' : 'warn'}`}>{col.severity === 'high' ? tr('rhi') : tr('wn')}</span>
                <button type="button" className="f-jlink" title={col.file} onClick={() => jumpCollision(col)}><Glyph name="diff" size={11} /><span className="f-tr">{col.file}</span></button>
                <div className="f-r f-w">{(col.laneNames || []).map((nm, idx) => <button key={`${col.file}-${idx}`} type="button" className="f-colchip" onClick={() => jumpCollision(col, col.laneIds?.[idx])}>{nm}</button>)}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      <Ban err={st.err} />

      <div className="f-sc f-p2 f-c">
        {isArena && (
          <section className="f-score" aria-label={tr('rsc')}>
            <div className="f-r f-btw f-w f-score-hd">
              <div className="f-r"><Glyph name="trophy" size={13} /><strong>{tr('rsc')}</strong>{hasVerifyCmd && <span className="f-tag f-cwd">{formatArgv(run.verifyArgv)}</span>}</div>
              {!run.archived && !isRO && !isRemote && <Btn disabled={!!st.busy} onClick={() => up({ verOpen: !st.verOpen })}><Glyph name="play" size={11} />{hasVerifyCmd ? tr('rve') : tr('rvc')}</Btn>}
            </div>
            <div className="f-score-sc">
              <table className="f-stbl">
                <thead><tr><th>{tr('rtl')}</th><th>{tr('rvb')}</th><th>{tr('rtd')}</th><th>{tr('jg')}</th><th>{tr('act')}</th></tr></thead>
                <tbody>
                  {lanes.map((lane) => {
                    const live = lane.uid ? snap.agents.find((a) => a.uid === lane.uid) : null, sc = laneScore(lane, live)
                    const vm = VERIFY_META[sc.verifyStatus] || VERIFY_META.idle, jmRaw = sc.judgeVerdict ? JUDGE_META[sc.judgeVerdict] : null
                    const jm = sc.judgeVerdict ? (jmRaw ? [jmRaw[0], tr(jmRaw[1])] : ['', sc.judgeVerdict]) : null
                    const isWin = run.winnerLaneId === lane.id, isDrop = lane.state === 'discarded', armed = st.armWin === lane.id, port = lane.laneEnv?.PORT || lane.laneEnv?.FLEET_PORT_BASE
                    return (
                      <tr key={lane.id || lane.name} className={isWin ? 'win' : isDrop ? 'drop' : undefined}>
                        <td><div className="f-r"><IconEngine family={lane.kind || live?.family || 'custom'} size={13} /><strong>{lane.name}</strong>{port && <span className="f-tag f-port">:{port}</span>}{isWin && <span className="f-pill f-pill--pass">{tr('rwn')}</span>}{isDrop && <span className="f-tag">{tr('rld')}</span>}</div></td>
                        <td><span className={`f-pill${vm[0] ? ` f-pill--${vm[0]}` : ''}`}>{tr(vm[1])}{sc.verifyDurationMs > 0 ? ` ${fmtDur(sc.verifyDurationMs)}` : ''}{sc.verifyStatus === 'fail' && sc.exitCode != null ? ` (${sc.exitCode})` : ''}</span></td>
                        <td className="f-cwd">{tr('fl', { n: sc.filesChanged })} {sc.insertions > 0 && <span className="f-ok">+{sc.insertions}</span>} {sc.deletions > 0 && <span className="f-er">-{sc.deletions}</span>}</td>
                        <td>{jm ? <span className={`f-pill${jm[0] ? ` f-pill--${jm[0]}` : ''}`}>{jm[1]}{(sc.criticalCount > 0 || sc.warningCount > 0) ? ` (${sc.criticalCount}/${sc.warningCount})` : ''}</span> : <span className="f-m">{tr('rur')}</span>}</td>
                        <td>
                          <div className="f-r">
                            <Btn disabled={!lane.uid || isDrop} onClick={() => onDiffLane(lane, '', 'diff')}>Diff</Btn>
                            <Btn disabled={!lane.uid || (isDrop && !lane.judge)} onClick={() => onDiffLane(lane, '', 'judge')}>{tr('jg')}</Btn>
                            {!isWin && !isDrop && !run.archived && !isRO && (armed
                              ? <Btn warn disabled={!!st.busy} onClick={() => doAdoptWinner(lane)}><Glyph name="trophy" size={11} />{st.busy === `win:${lane.id}` ? tr('bs') : tr('okX', { x: tr('rab') })}</Btn>
                              : <Btn pri disabled={!!st.busy} onClick={() => setArm('armWin', lane.id)}><Glyph name="trophy" size={11} />{tr('rab')}</Btn>)}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <div className={`f-lgrid${drawer ? ' has-d' : ''}`}>
          {lanes.map((lane) => {
            const live = lane.uid ? snap.agents.find((a) => a.uid === lane.uid) : null, opts = Array.isArray(lane.options) ? lane.options : (lane.approval?.options || [])
            const vis = laneVisual(lane, opts.length > 0, loc), sc = laneScore(lane, live), pr = lane.pr || lane.diffSummary?.pr || live?.diffSummary?.pr || null
            const br = lane.branch || lane.worktree?.branch || live?.worktree?.branch || '', isWt = Boolean(lane.worktree?.isLinkedWorktree || live?.worktree?.isLinkedWorktree || run.createWorktrees)
            const selDiff = drawer === 'diff' && !!lane.uid && inspectedUid === lane.uid, port = lane.laneEnv?.PORT || lane.laneEnv?.FLEET_PORT_BASE
            const isWin = run.winnerLaneId === lane.id, isDrop = lane.state === 'discarded', vm = sc.verifyStatus !== 'idle' ? (VERIFY_META[sc.verifyStatus] || VERIFY_META.idle) : null
            const jmRaw = sc.judgeVerdict ? JUDGE_META[sc.judgeVerdict] : null, jm = sc.judgeVerdict ? (jmRaw ? [jmRaw[0], tr(jmRaw[1])] : ['', sc.judgeVerdict]) : null
            const showOut = st.outLane === lane.id && Boolean(lane.verify?.outputTail)
            return (
              <article key={lane.id || lane.name} className={`f-lcard${vis.warn ? ' f-lcard--warn' : ''}${selDiff ? ' f-lcard--sel' : ''}${isWin ? ' f-lcard--win' : ''}${isDrop ? ' f-lcard--drop' : ''}`}>
                <div className="f-r f-btw">
                  <div className="f-r f-hd-l"><Dot s={vis.dot} /><IconEngine family={lane.kind || live?.family || 'custom'} size={14} /><strong className="f-tr" title={lane.name}>{lane.name}</strong>{isWin && <span className="f-pill f-pill--pass"><Glyph name="trophy" size={10} />{tr('rwn')}</span>}</div>
                  <span className={`${vis.cls} f-hd-r`}>{vis.label}</span>
                </div>
                <div className="f-r f-w">
                  {isWt && <span className="f-wt">WT</span>}{port && <span className="f-tag f-port" title={`PORT=${port}`}>:{port}</span>}
                  {br && <span className="f-tag f-br f-tr" title={br}>{br}</span>}<PrBadge pr={pr} />
                  {(sc.filesChanged > 0 || sc.insertions > 0 || sc.deletions > 0) && <span className="f-r f-tag f-cwd">{sc.filesChanged > 0 && <span>{tr('fl', { n: sc.filesChanged })}</span>}{sc.insertions > 0 && <span className="f-ok">+{sc.insertions}</span>}{sc.deletions > 0 && <span className="f-er">-{sc.deletions}</span>}</span>}
                  {vm && <button type="button" className={`f-pill${vm[0] ? ` f-pill--${vm[0]}` : ''}`} onClick={() => lane.verify?.outputTail && up({ outLane: showOut ? '' : lane.id })}>{tr('rvb')}: {tr(vm[1])}{sc.verifyDurationMs > 0 ? ` ${fmtDur(sc.verifyDurationMs)}` : ''}</button>}
                  {jm && <button type="button" className={`f-pill${jm[0] ? ` f-pill--${jm[0]}` : ''}`} title={sc.judgeSummary || tr('jg')} onClick={() => lane.uid && onDiffLane(lane, '', 'judge')}><Glyph name="shield" size={10} />{jm[1]}</button>}
                </div>
                {showOut && <pre className="f-vout">{lane.verify.outputTail}</pre>}
                {lane.error ? <div className="f-er f-m">{lane.error}</div> : lane.prompt ? <div className="f-lpr" title={lane.prompt}>{lane.prompt}</div> : null}
                {opts.length > 0 && <div className="f-lap" role="region" aria-label={lane.name}><span className="f-wn">{lane.approval?.question || tr('wap')}</span><div className="f-r f-w">{opts.map((o) => <Btn key={o.key} pri={!o.danger} err={o.danger} disabled={isRO || !lane.uid || !!st.busy} onClick={() => answerLane(lane, o)}>{o.key}. {o.label}</Btn>)}</div></div>}
                <div className="f-lfoot">
                  <span className="f-m f-tr f-hd-l" title={lane.cwd || live?.cwd || ''}>{live ? cleanAgentTitle(live) : (lane.title || shortPath(lane.cwd) || tr('rwp'))}</span>
                  <div className="f-r f-hd-r">
                    <Btn icon xs title={tr('jg')} disabled={!lane.uid || (isDrop && !lane.judge)} onClick={() => onDiffLane(lane, '', 'judge')}><Glyph name="shield" size={11} /></Btn>
                    <Btn disabled={!lane.uid || isDrop} onClick={() => onOpenLane(lane)}>{tr('op')}</Btn>
                    <Btn on={selDiff} disabled={!lane.uid || isDrop} onClick={() => onDiffLane(lane)}><Glyph name="diff" size={11} />Diff{sc.filesChanged > 0 ? ` · ${sc.filesChanged}` : ''}</Btn>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      </div>
      {st.receiptOpen && <ReceiptModal run={run} locale={loc} store={store} onClose={() => up({ receiptOpen: false })} />}
    </>
  )
}
