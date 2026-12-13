/** Cindy Orca Parallel Fleet Run Board: Collision Radar, Lane Isolation/Verify/Judge Badges, Arena Scorecard & Receipt Card. */
import { useEffect, useMemo, useRef } from 'react'
import { createT, t } from './i18n.js'
import { Ban, bt, Btn, cleanAgentTitle, d as dv, Dot, errText, Field, fm, gl, h, IconEngine, PrBadge, s as sp, useObj } from './icons.jsx'
import { ActionMenu, fmtDiffStat, QuietMeta, redactText, shortBranch, shortCwd } from './kit/index.js'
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
  const out = []; let cur = '', q = ''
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
  const cnt = (k, f) => s[k] ?? ls.filter(f).length
  const sum = (k, f) => s[k] ?? ls.reduce((n, l) => n + f(l), 0)
  return {
    total: s.total ?? ls.length,
    running: cnt('running', (l) => l.attention === 'running' || l.status === 'running' || l.state === 'running'),
    needsYou: cnt('needsYou', (l) => l.attention === 'needs-you' || l.options?.length > 0),
    done: cnt('done', (l) => l.attention === 'done' || l.status === 'done' || l.state === 'done'),
    changedFiles: sum('changedFiles', (l) => l.diffSummary?.changedCount ?? l.diffSummary?.files ?? 0),
    added: sum('added', (l) => l.diffSummary?.added ?? 0),
    removed: sum('removed', (l) => l.diffSummary?.removed ?? 0),
    collisions: s.collisions ?? (Array.isArray(run?.collisions) ? run.collisions.length : 0),
  }
}

function laneVisual(lane, hasOpts, locale) {
  const att = String(lane?.attention || '').toLowerCase(), st = String(lane?.status || lane?.state || '').toLowerCase()
  if (st === 'discarded') return ['idle', 'f-m', t(locale, 'rld')]
  if (hasOpts || att === 'needs-you' || st === 'waiting' || st === 'approval') return ['needs-you', 'f-wn', t(locale, 'rla'), 1]
  if (lane?.error || st === 'error' || st === 'failed') return ['err', 'f-er', t(locale, 'er')]
  if (att === 'running' || st === 'running' || st === 'working' || st === 'creating' || st === 'pending') return ['running', 'f-ok', t(locale, st === 'creating' ? 'rls' : 'rn')]
  if (att === 'done' || att === 'unread-done' || st === 'done' || st === 'completed') return ['done', 'f-ok', t(locale, 'dn')]
  if (att === 'offline' || st === 'offline' || st === 'closed' || st === 'archived') return ['idle', 'f-m', t(locale, 'rle')]
  return ['idle', 'f-m', t(locale, 'rli')]
}

export function RunsView({ store, snap, isRO, drawer, inspectedUid, onOpenLane, onDiffLane }) {
  const { sdk } = store, loc = snap.locale, tr = createT(loc)
  const run = useMemo(() => snap.runs.find((r) => r.id === snap.activeRunId) || snap.runs.find((r) => !r.archived) || snap.runs[0] || null, [snap.runs, snap.activeRunId])
  const [st, up] = useObj({ bcast: '', busy: '', err: '', cleanOpen: false, rmWt: false, armDel: false, verOpen: false, verCmd: '', armVer: false, armWin: '', colAll: false, outLane: '', receiptOpen: false })
  const timers = useRef({})
  useEffect(() => {
    Object.values(timers.current).forEach(clearTimeout); timers.current = {}
    up({ bcast: '', err: '', cleanOpen: false, rmWt: false, armDel: false, verOpen: false, verCmd: formatArgv(run?.verifyArgv), armVer: false, armWin: '', colAll: false, outLane: '', receiptOpen: false })
    return () => Object.values(timers.current).forEach(clearTimeout)
  }, [run?.id])

  const openTpl = (template, createMode = 'parallel') => store.openPalette({ view: 'create', createMode, ...(template ? { template } : {}) })
  const tpls = useMemo(() => getRunTemplates(loc), [loc])
  if (!run) {
    return dv('f-onb f-onb--wide',
      snap.runsError && <Ban err={snap.runsError} />,
      dv('f-r', sp('f-onb-ic', gl('layers', 18)), dv('f-c', h('strong', 'f-onb-t', tr('rot')), sp('f-m', tr('ros')))),
      h('p', 'f-onb-p', tr('rop')),
      dv('f-tpls', tpls.map((tpl) => bt('f-tpl', { key: tpl.id, disabled: isRO, onClick: () => openTpl(tpl.id) }, h('strong', null, tpl.label), sp('f-m', tpl.desc)))),
      dv('f-r f-w', <Btn pri ic="plus" disabled={isRO} onClick={() => openTpl(null, 'parallel')}>{tr('rcp')}</Btn>, <Btn ic="trophy" disabled={isRO} onClick={() => openTpl(null, 'arena')}>{tr('rna')}</Btn>, <Btn onClick={() => store.setWbMode('threads')}>{tr('wtt')}</Btn>),
    )
  }

  const s = runStats(run), lanes = run.lanes || [], collisions = Array.isArray(run.collisions) ? run.collisions : []
  const isArena = run.mode === 'arena', isRemote = Boolean(run.machineId && run.machineId !== 'local'), hasWt = !!(run.createWorktrees || lanes.some((l) => l.worktree?.isLinkedWorktree)), hasVerifyCmd = Array.isArray(run.verifyArgv) && run.verifyArgv.length > 0
  const exec = async (key, fn) => { up({ busy: key, err: '' }); try { return await fn() } catch (e) { const m = errText(e); up({ err: m }); store.toast(m, 'err'); return null } finally { up({ busy: '' }) } }
  const setArm = (k, val, off = '') => { clearTimeout(timers.current[k]); up({ [k]: val }); timers.current[k] = setTimeout(() => up({ [k]: off }), 4000) }
  const doVerify = (explicitArgv) => {
    if (isRO || st.busy || isRemote || run.archived) return
    clearTimeout(timers.current.armVer)
    let argv = explicitArgv || null
    if (!argv) { try { argv = parseArgv(st.verCmd, loc) } catch (e) { const m = errText(e); up({ err: m }); store.toast(m, 'err'); return } }
    if (!argv?.length) { up({ verOpen: true, err: tr('rvq') }); return }
    up({ armVer: false })
    void exec('verify', async () => { const r = await sdk.verifyRun(run.id, { argv, confirmed: true }), res = Array.isArray(r?.results) ? r.results : [], p = res.filter((x) => x.status === 'pass').length; if (r?.run) store.upsertRun(r.run); up({ verOpen: false }); store.toast(tr('rvd', { p, n: res.length }), p === res.length && res.length > 0 ? 'ok' : 'info') })
  }
  const jumpCol = (col, lid) => { const tLane = (lid ? lanes.find((l) => l.id === lid) : null) || lanes.find((l) => col.laneIds?.includes(l.id) && l.uid) || lanes.find((l) => col.uids?.includes(l.uid)); if (tLane?.uid) onDiffLane(tLane, col.file, 'diff'); else store.toast(tr('of'), 'info') }

  const enriched = lanes.map((lane) => {
    const live = lane.uid ? snap.agents.find((a) => a.uid === lane.uid) : null, sc = lane?.scorecard || {}, ds = lane?.diffSummary || live?.diffSummary || null, v = lane?.verify || null, j = lane?.judge || null
    const opts = Array.isArray(lane.options) ? lane.options : (lane.approval?.options || [])
    const [dot, cls, label, warn] = laneVisual(lane, opts.length > 0, loc)
    const verifyStatus = sc.verifyStatus || v?.status || 'idle', verifyDurationMs = sc.verifyDurationMs ?? v?.durationMs ?? 0, exitCode = sc.exitCode ?? v?.exitCode ?? null
    const filesChanged = sc.filesChanged ?? ds?.changedCount ?? ds?.files ?? ds?.count ?? 0, insertions = sc.insertions ?? ds?.added ?? 0, deletions = sc.deletions ?? ds?.removed ?? 0
    const judgeVerdict = sc.judgeVerdict ?? j?.verdict ?? null, judgeSummary = sc.judgeSummary ?? j?.summary ?? '', cc = sc.criticalCount ?? j?.findingCounts?.critical ?? 0, wc = sc.warningCount ?? j?.findingCounts?.warning ?? 0
    const vm = VERIFY_META[verifyStatus] || VERIFY_META.idle, jmR = judgeVerdict ? JUDGE_META[judgeVerdict] : null
    const jm = judgeVerdict ? (jmR ? [jmR[0], tr(jmR[1])] : ['', judgeVerdict]) : null
    return {
      lane, live, opts, dot, cls, label, warn, verifyStatus, verifyDurationMs, exitCode, filesChanged, insertions, deletions,
      judgeSummary, cc, wc, vm, jm,
      isWin: run.winnerLaneId === lane.id, isDrop: lane.state === 'discarded', port: lane.laneEnv?.PORT || lane.laneEnv?.FLEET_PORT_BASE,
      pr: lane.pr || ds?.pr || null, br: lane.branch || lane.worktree?.branch || live?.worktree?.branch || '',
      isWt: Boolean(lane.worktree?.isLinkedWorktree || live?.worktree?.isLinkedWorktree || run.createWorktrees),
    }
  })

  return [
    h('header', ['f-bar', 'hd'],
        dv('f-r f-hd-l',
          gl(isArena ? 'trophy' : 'layers', 14),
          snap.runs.length > 1 ? (
            <ActionMenu ariaLabel={tr('wtr')} items={snap.runs.map((r) => ({ id: r.id, label: r.title || tr('rut'), selected: r.id === run.id, hint: `${r.summary?.done ?? 0}/${r.summary?.total ?? (r.lanes?.length || 0)}${r.archived ? ` · ${tr('ar')}` : ''}`, onSelect: () => store.selectRun(r.id) }))}
              trigger={bt('f-b', { title: run.title }, h('strong', 'f-tr', run.title || tr('rut')), sp('f-chev', gl('chevron', 10)))} />
          ) : h('strong', { className: 'f-tr', title: run.title }, run.title),
          isArena && sp('f-arena-tag', 'Arena'),
          <QuietMeta items={[run.repoCwd ? h('span', { key: 'c', title: run.repoCwd }, shortCwd(run.repoCwd)) : null, shortBranch(run.baseRef) || null, run.createWorktrees ? 'WT' : null, run.archived ? tr('ar') : null]} />,
        ),
        dv('f-r f-hd-r',
          <Btn ic="receipt" title={tr('rctp')} onClick={() => up({ receiptOpen: true })}>{tr('rcbt')}</Btn>,
          !run.archived ? [
            (isArena || hasVerifyCmd) && !isRemote && (hasVerifyCmd && !st.verOpen
              ? (st.armVer ? <Btn key="v" warn ic="play" disabled={isRO || !!st.busy} onClick={() => doVerify(run.verifyArgv)}>{tr('okX', { x: tr('rvb') })}</Btn> : <Btn key="v" ic="play" disabled={isRO || !!st.busy} title={formatArgv(run.verifyArgv)} onClick={() => setArm('armVer', true, false)}>{st.busy === 'verify' ? tr('bs') : tr('rvb')}</Btn>)
              : <Btn key="v" ic="play" on={st.verOpen} disabled={isRO || !!st.busy} onClick={() => up({ verOpen: !st.verOpen })}>{st.busy === 'verify' ? tr('bs') : tr('rvb')}</Btn>),
            <Btn key="i" ic="stop" disabled={isRO || !!st.busy || !(s.running > 0)} onClick={() => !isRO && !st.busy && void exec('interrupt', async () => { const r = await sdk.actRun(run.id, { action: 'interrupt' }); if (r?.run) store.upsertRun(r.run); store.toast(tr('okD', { x: tr('rib') }), 'info') })}>{st.busy === 'interrupt' ? tr('bs') : tr('rib')}</Btn>,
            <Btn key="c" err ic="trash" on={st.cleanOpen} disabled={isRO || !!st.busy} onClick={() => up({ cleanOpen: !st.cleanOpen })}>{tr('rcb')}</Btn>,
          ] : (!isRO && (st.armDel ? <Btn err disabled={!!st.busy} onClick={() => void exec('delete', async () => { await sdk.deleteRun(run.id); store.removeRun(run.id); store.toast(tr('okD', { x: tr('dl') }), 'ok') })}>{st.busy === 'delete' ? tr('bs') : tr('ok')}</Btn> : <Btn ic="trash" disabled={!!st.busy} onClick={() => up({ armDel: true })}>{tr('dl')}</Btn>)),
        ),
      ),

      st.verOpen && !run.archived && fm(['f-verbar', 'vb'], () => doVerify(null), gl('play', 12), <Field cls="sm f-g" ph={tr('rvp')} v={st.verCmd} set={(verCmd) => up({ verCmd })} disabled={!!st.busy} />, <Btn disabled={!!st.busy} onClick={() => up({ verOpen: false })}>{tr('no')}</Btn>, <Btn warn type="submit" disabled={!!st.busy || !st.verCmd.trim()}>{st.busy === 'verify' ? tr('bs') : tr('rvb')}</Btn>),
      st.cleanOpen && dv({ key: 'cb', className: 'f-cleanbar', role: 'region', 'aria-label': tr('rct') },
        dv('f-r f-w', sp('f-er', h('strong', null, tr('rct'))), hasWt && h('label', 'f-chk', h('input', { type: 'checkbox', checked: st.rmWt, onChange: (e) => up({ rmWt: e.target.checked }) }), tr('rwt'))),
      dv('f-r', <Btn disabled={!!st.busy} onClick={() => up({ cleanOpen: false, rmWt: false })}>{tr('no')}</Btn>, <Btn err disabled={!!st.busy} onClick={() => !isRO && !st.busy && void exec('cleanup', async () => { const r = await sdk.actRun(run.id, { action: 'cleanup', confirmed: true, closePanes: true, removeWorktrees: st.rmWt }), fail = (r?.results || []).find((x) => x && x.ok === false && x.error), failText = fail ? redactText(fail.error) : ''; if (r?.run) store.upsertRun(r.run); up({ cleanOpen: false, rmWt: false }); void store.refreshHerdr(); void store.refreshRuns(); if (fail) { up({ err: failText }); store.toast(tr('rcf', { x: failText }), 'err') } else store.toast(tr('okD', { x: tr('rcb') }), 'ok') })}>{st.busy === 'cleanup' ? tr('bs') : tr('ok')}</Btn>),
      ),

      dv(['f-rsub', 'rs'],
        dv('f-r f-w f-btw',
          <QuietMeta items={[s.running > 0 ? { text: tr('rrn', { n: s.running }), tone: 'ok' } : null, s.needsYou > 0 ? { text: tr('rpn', { n: s.needsYou }), tone: 'wn' } : null, tr('rsd', { d: s.done, n: s.total }), fmtDiffStat(s.added, s.removed, s.changedFiles, loc) || null, s.collisions > 0 ? { text: tr('rcn', { n: s.collisions }), tone: 'wn' } : null]} />,
          !isRO && <Btn ic="plus" onClick={() => openTpl(null, isArena ? 'arena' : 'parallel')}>{tr('nr')}</Btn>,
        ),
        isArena && run.taskPrompt && dv({ className: 'f-atask', title: run.taskPrompt }, h('strong', null, tr('rst')), h('span', null, run.taskPrompt)),
        !run.archived && fm('f-bcast', () => { const text = st.bcast.trim(); if (text && !isRO && !st.busy) void exec('broadcast', async () => { const r = await sdk.actRun(run.id, { action: 'broadcast', text }), res = Array.isArray(r?.results) ? r.results : [], fail = res.find((x) => x && x.ok === false && x.error), failText = fail ? redactText(fail.error) : ''; if (r?.run) store.upsertRun(r.run); up({ bcast: '' }); if (!res.filter((x) => x.ok).length && fail) { up({ err: failText }); store.toast(failText, 'err') } else store.toast(res.filter((x) => x.ok).length ? tr('rbo', { n: res.filter((x) => x.ok).length }) : tr('rbn'), res.filter((x) => x.ok).length ? (fail ? 'info' : 'ok') : 'info') }) }, <Field cls="sm f-g" ph={isRO ? tr('ro') : tr('rbp')} v={st.bcast} set={(bcast) => up({ bcast })} disabled={isRO || !!st.busy} />, <Btn ic="send" type="submit" disabled={isRO || !!st.busy || !st.bcast.trim()}>{st.busy === 'broadcast' ? tr('bs') : tr('rbb')}</Btn>),
      ),

      run.hookNotice?.status === 'untrusted' && dv(['f-ban', 'hk'], tr('rhk', { h: String(run.hookNotice.hash || '').slice(0, 8) })),
      collisions.length > 0 && dv({ key: 'cl', className: 'f-colban', role: 'region', 'aria-label': tr('rcl', { n: collisions.length }) },
        dv('f-r f-btw f-w', sp('f-r f-wn', gl('alert', 13), h('strong', null, tr('rcl', { n: collisions.length }))), collisions.length > 5 && <Btn onClick={() => up({ colAll: !st.colAll })}>{st.colAll ? tr('rcc') : `${tr('al')} (${collisions.length})`}</Btn>),
        dv('f-c', (st.colAll ? collisions : collisions.slice(0, 5)).map((col) => dv(['f-colrow', col.file],
          sp(`f-pill f-pill--${col.severity === 'high' ? 'fail' : 'warn'}`, col.severity === 'high' ? tr('rhi') : tr('wn')),
          bt('f-jlink', { title: col.file, onClick: () => jumpCol(col) }, gl('diff', 11), sp('f-tr', col.file)),
          dv('f-r f-w', (col.laneNames || []).map((nm, idx) => bt('f-colchip', { key: `${col.file}-${idx}`, onClick: () => jumpCol(col, col.laneIds?.[idx]) }, nm))),
        ))),
      ),

      <Ban key="bn" err={st.err} />,

      dv(['f-sc f-p2 f-c', 'sc'],
        isArena && h('section', { className: 'f-score', 'aria-label': tr('rsc') },
          dv('f-r f-btw f-w f-score-hd',
            dv('f-r', gl('trophy', 13), h('strong', null, tr('rsc')), hasVerifyCmd && sp('f-tag f-cwd', formatArgv(run.verifyArgv))),
            !run.archived && !isRO && !isRemote && <Btn ic="play" disabled={!!st.busy} onClick={() => up({ verOpen: !st.verOpen })}>{hasVerifyCmd ? tr('rve') : tr('rvc')}</Btn>,
          ),
          dv('f-score-sc', h('table', 'f-stbl',
            h('thead', null, h('tr', null, ['rtl', 'rvb', 'rtd', 'jg', 'act'].map((k) => h('th', { key: k }, tr(k))))),
            h('tbody', null, enriched.map((x) => {
              const { lane, live, vm, jm, isWin, isDrop, port } = x, armed = st.armWin === lane.id
              return h('tr', { key: lane.id || lane.name, className: isWin ? 'win' : isDrop ? 'drop' : undefined },
                h('td', null, dv('f-r', <IconEngine family={lane.kind || live?.family || 'custom'} size={13} />, h('strong', null, lane.name), port && sp('f-tag f-port', `:${port}`), isWin && sp('f-pill f-pill--pass', tr('rwn')), isDrop && sp('f-tag', tr('rld')))),
                h('td', null, sp(`f-pill${vm[0] ? ` f-pill--${vm[0]}` : ''}`, `${tr(vm[1])}${x.verifyDurationMs > 0 ? ` ${fmtDur(x.verifyDurationMs)}` : ''}${x.verifyStatus === 'fail' && x.exitCode != null ? ` (${x.exitCode})` : ''}`)),
                h('td', 'f-cwd', tr('fl', { n: x.filesChanged }), ' ', x.insertions > 0 && sp('f-ok', `+${x.insertions}`), ' ', x.deletions > 0 && sp('f-er', `-${x.deletions}`)),
                h('td', null, jm ? sp(`f-pill${jm[0] ? ` f-pill--${jm[0]}` : ''}`, `${jm[1]}${(x.cc > 0 || x.wc > 0) ? ` (${x.cc}/${x.wc})` : ''}`) : sp('f-m', tr('rur'))),
                h('td', null, dv('f-r',
                  <Btn disabled={!lane.uid || isDrop} onClick={() => onDiffLane(lane, '', 'diff')}>Diff</Btn>,
                  <Btn disabled={!lane.uid || (isDrop && !lane.judge)} onClick={() => onDiffLane(lane, '', 'judge')}>{tr('jg')}</Btn>,
                  !isWin && !isDrop && !run.archived && !isRO && (armed
                    ? <Btn warn ic="trophy" disabled={!!st.busy} onClick={() => { clearTimeout(timers.current.armWin); up({ armWin: '' }); void exec(`win:${lane.id}`, async () => { const r = await sdk.actRun(run.id, { action: 'adopt-winner', winnerLaneId: lane.id, confirmed: true, closeLoserPanes: true, removeLoserWorktrees: true }); if (r?.run) store.upsertRun(r.run); void store.refreshHerdr(); void store.refreshRuns(); store.toast(tr('rwo', { x: lane.name }), 'ok') }) }}>{st.busy === `win:${lane.id}` ? tr('bs') : tr('okX', { x: tr('rab') })}</Btn>
                    : <Btn ic="trophy" disabled={!!st.busy} onClick={() => setArm('armWin', lane.id)}>{tr('rab')}</Btn>),
                )),
              )
            })),
          )),
        ),

        dv(`f-lgrid${drawer ? ' has-d' : ''}`, enriched.map((x) => {
          const { lane, live, opts, vm, jm, isWin, isDrop, port } = x, selDiff = drawer === 'diff' && !!lane.uid && inspectedUid === lane.uid, showOut = st.outLane === lane.id && Boolean(lane.verify?.outputTail)
          return h('article', { key: lane.id || lane.name, className: `f-lcard${x.warn ? ' f-lcard--warn' : ''}${selDiff ? ' f-lcard--sel' : ''}${isWin ? ' f-lcard--win' : ''}${isDrop ? ' f-lcard--drop' : ''}` },
            dv('f-r f-btw',
              dv('f-r f-hd-l', <Dot s={x.dot} />, <IconEngine family={lane.kind || live?.family || 'custom'} size={14} />, h('strong', { className: 'f-tr', title: lane.name }, lane.name), isWin && sp('f-pill f-pill--pass', gl('trophy', 10), tr('rwn'))),
              sp(`${x.cls} f-hd-r`, x.label),
            ),
            dv('f-r f-w f-btw',
              <QuietMeta items={[x.isWt ? 'WT' : null, port ? `:${port}` : null, x.br ? h('span', { key: 'b', title: x.br }, shortBranch(x.br)) : null, fmtDiffStat(x.insertions, x.deletions, x.filesChanged, loc) || null]} />,
              dv('f-r',
                <PrBadge pr={x.pr} />,
                x.verifyStatus !== 'idle' && bt(`f-pill${vm[0] ? ` f-pill--${vm[0]}` : ''}`, { onClick: () => lane.verify?.outputTail && up({ outLane: showOut ? '' : lane.id }) }, `${tr('rvb')}: ${tr(vm[1])}${x.verifyDurationMs > 0 ? ` ${fmtDur(x.verifyDurationMs)}` : ''}`),
                jm && bt(`f-pill${jm[0] ? ` f-pill--${jm[0]}` : ''}`, { title: x.judgeSummary || tr('jg'), onClick: () => lane.uid && onDiffLane(lane, '', 'judge') }, gl('shield', 10), jm[1]),
              ),
            ),
            showOut && h('pre', 'f-vout', redactText(lane.verify.outputTail)),
            lane.error ? dv('f-er f-m', redactText(lane.error)) : lane.prompt ? dv({ className: 'f-lpr', title: lane.prompt }, lane.prompt) : null,
            opts.length > 0 && dv({ className: 'f-lap', role: 'region', 'aria-label': lane.name },
              sp('f-wn', lane.approval?.question || tr('wap')),
              dv('f-r f-w', opts.map((o) => <Btn key={o.key} err={o.danger} disabled={isRO || !lane.uid || !!st.busy} onClick={() => !isRO && lane.uid && !st.busy && void exec(`ans:${lane.id}:${o.key}`, async () => { await sdk.actHerdr({ uid: lane.uid, kind: 'answer', keys: o.sendKeys || [o.key, 'enter'] }); void store.refreshRuns(); store.toast(tr('snX', { x: `${lane.name}: ${o.label}` }), 'ok') })}>{o.key}. {o.label}</Btn>)),
            ),
            dv('f-lfoot',
              sp({ className: 'f-m f-tr f-hd-l', title: lane.cwd || live?.cwd || '' }, live ? cleanAgentTitle(live) : (lane.title || shortCwd(lane.cwd) || tr('rwp'))),
              dv('f-r f-hd-r',
                <Btn icon xs ic="shield" title={tr('jg')} disabled={!lane.uid || (isDrop && !lane.judge)} onClick={() => onDiffLane(lane, '', 'judge')} />,
                <Btn disabled={!lane.uid || isDrop} onClick={() => onOpenLane(lane)}>{tr('op')}</Btn>,
                <Btn ic="diff" on={selDiff} disabled={!lane.uid || isDrop} onClick={() => onDiffLane(lane)}>Diff{x.filesChanged > 0 ? ` · ${x.filesChanged}` : ''}</Btn>,
              ),
            ),
          )
        })),
      ),
      st.receiptOpen && <ReceiptModal key="rc" run={run} locale={loc} store={store} onClose={() => up({ receiptOpen: false })} />,
  ]
}
