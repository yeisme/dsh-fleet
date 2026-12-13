/** On-demand right SlideDrawer 4-Tab Inspector: Live, Unified/Split syntax Diff + Inline Comments, Read-Only Judge, Checkpoint Rewind. */
import { useEffect, useMemo, useRef } from 'react'
import { buildSplitRows, detectLang, tokenizeLine } from './diff-highlight.js'
import { createT, t } from './i18n.js'
import { Ban, bt, Btn, cleanAgentTitle, copyToast, cpText, d as dv, Empty, errText, Field, fm, gl, h, MRow, Pill, Pills, PrBadge, s as sp, StatusTag, TurnCard, useObj } from './icons.jsx'
import { fmtRelative, redactText, shortBranch, shortCwd, SlideDrawer } from './kit/index.js'

const C16 = ['#6b7280', '#e5534b', '#2da44e', '#d29922', '#3b82f6', '#a371f7', '#2bc4cc', '#9ca3af', '#8b949e', '#ff7b72', '#3fb950', '#e3b341', '#58a6ff', '#bc8cff', '#56d4dd', '#e5e7eb']
const c256 = (n) => n < 16 ? C16[n] : n >= 232 ? `rgb(${8 + (n - 232) * 10},${8 + (n - 232) * 10},${8 + (n - 232) * 10})` : ((i, v) => `rgb(${v(Math.floor(i / 36))},${v(Math.floor((i % 36) / 6))},${v(i % 6)})`)(n - 16, (x) => (x ? 55 + x * 40 : 0))
// eslint-disable-next-line no-control-regex
const TOK = /\x1b\[([0-9;]*)m|\x1b\[[0-?]*[ -/]*[@-ln-z~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g
const IDES = [['cursor', 'Cursor'], ['code', 'VS Code'], ['zed', 'Zed']]
const VERDICT = { approve: ['pass', 'ps'], changes_requested: ['warn', 'rjc'], high_risk: ['fail', 'rjr'] }
const SEV_META = [['critical', 'isc', 'icc', 'fail'], ['warning', 'wn', 'wn', 'warn'], ['nit', 'icn', 'icn', '']]
const CP_TRIG = { manual: 'icm', 'pre-prompt': 'icp', 'pre-rewind': 'icr' }
const INIT = {
  diff: null, loading: false, file: '', cp: '', arm: '', armAct: '', cmsg: '', gbusy: '',
  dView: 'unified', ideOpen: false, ideBusy: '', hlLine: null, comments: [], cmDraft: null, cmBusy: false,
  jList: [], jSel: '', jLoad: false, jBusy: false, jErr: '', jPreset: 'auto', jIncVer: true, jFix: '',
  cps: [], cpLoad: false, cpBusy: '', cpErr: '', cpLabel: '', armRw: '',
  liveMode: '', liveFilter: '', nudge: '', liveBusy: false, liveErr: '',
}

export function parseAnsiSegments(text) {
  const str = String(text || ''), out = []
  let st = {}, last = 0, m
  TOK.lastIndex = 0
  while ((m = TOK.exec(str)) !== null) {
    if (m.index > last) out.push({ text: str.slice(last, m.index), style: Object.keys(st).length ? { ...st } : null })
    last = TOK.lastIndex
    if (m[1] === undefined) continue
    const cs = m[1] ? m[1].split(';').map((x) => +x || 0) : [0]
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i], k = c === 38 ? 'color' : 'backgroundColor'
      if (!c) st = {}
      else if (c < 5) st[['', 'fontWeight', 'opacity', 'fontStyle', 'textDecoration'][c]] = ['', 600, 0.68, 'italic', 'underline'][c]
      else if (c === 22) { delete st.fontWeight; delete st.opacity }
      else if (c === 23 || c === 24) delete st[c === 23 ? 'fontStyle' : 'textDecoration']
      else if ((c > 29 && c < 38) || (c > 89 && c < 98)) st.color = C16[c > 89 ? c - 82 : c - 30]
      else if ((c > 39 && c < 48) || (c > 99 && c < 108)) st.backgroundColor = C16[c > 99 ? c - 92 : c - 40]
      else if (c === 39 || c === 49) delete st[c === 39 ? 'color' : 'backgroundColor']
      else if ((c === 38 || c === 48) && cs[i + 1] === 5 && cs[i + 2] !== undefined) { st[k] = c256(cs[i + 2]); i += 2 }
      else if ((c === 38 || c === 48) && cs[i + 1] === 2 && cs[i + 4] !== undefined) { st[k] = `rgb(${cs[i + 2]},${cs[i + 3]},${cs[i + 4]})`; i += 4 }
    }
  }
  if (last < str.length) out.push({ text: str.slice(last), style: Object.keys(st).length ? { ...st } : null })
  return out
}

export const AnsiScreen = ({ text, locale = 'zh' }) => {
  const segs = useMemo(() => parseAnsiSegments(text), [text])
  return text ? h('pre', 'f-an', segs.map((x, i) => (x.style ? sp({ key: i, style: x.style }, x.text) : x.text))) : <Empty s={t(locale, 'iwt')} />
}

export function parseDiffRows(patch) {
  if (!patch) return []
  const rows = []
  let oldLn = 0, newLn = 0, inHunk = false
  for (const text of String(patch).split('\n')) {
    const hm = text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (hm) { oldLn = Number(hm[1]); newLn = Number(hm[2]); inHunk = true; rows.push({ k: 'hunk', o: '', n: '', t: text }); continue }
    if (!inHunk) {
      if (text.startsWith('diff --git') || text.startsWith('index ') || text.startsWith('--- ') || text.startsWith('+++ ')) rows.push({ k: 'meta', o: '', n: '', t: text })
      else if (text) rows.push({ k: 'ctx', o: '', n: '', t: text })
      continue
    }
    if (text[0] === '+' && !text.startsWith('+++')) rows.push({ k: 'add', o: '', n: String(newLn++), t: text })
    else if (text[0] === '-' && !text.startsWith('---')) rows.push({ k: 'del', o: String(oldLn++), n: '', t: text })
    else if (text[0] === '\\') rows.push({ k: 'meta', o: '', n: '', t: text })
    else rows.push({ k: 'ctx', o: String(oldLn++), n: String(newLn++), t: text })
  }
  return rows
}

function CodeLine({ row, lang }) {
  const txt = row?.t || ''
  if (!txt) return ' '
  if (row.k !== 'add' && row.k !== 'del' && row.k !== 'ctx') return txt
  const hasSign = txt[0] === '+' || txt[0] === '-' || txt[0] === ' ', sign = hasSign ? txt[0] : '', body = hasSign ? txt.slice(1) : txt
  return [sign && sp([`f-ds f-ds--${row.k}`, 'sg'], sign), ...tokenizeLine(body, lang).map((tk, i) => (tk.c ? sp([`f-tk-${tk.c}`, i], tk.t) : tk.t))]
}

const fmtComments = (list, loc) => [t(loc, 'ich'), '', ...list.flatMap((c, i) => [`${i + 1}. ${c.file}:${c.line}${c.snippet ? ` (\`${c.snippet}\`)` : ''}`, `   - ${c.text}`])].join('\n')
const fmtFindings = (list, x, loc) => [t(loc, 'ijh', { x: x || 'Judge' }), '', ...list.flatMap((f, i) => [`${i + 1}. [${String(f.severity || 'warning').toUpperCase()}] ${f.title || 'Issue'}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''}`, ...(f.detail ? [`   ${f.detail}`] : []), ...(f.suggestedFix ? [`   ${f.suggestedFix}`] : [])])].join('\n')

export function InspectorDrawer({ mode, uid, agent, frame, frameLoading = false, frameError = null, sdk, store, locale, isRO, presets = [], diffFocus = null, runContext = null, onSwitchMode, onClose, onFocusOrAttach }) {
  const loc = locale || store?.getSnapshot?.()?.locale || 'zh', tr = createT(loc)
  const [st, up] = useObj(INIT)
  const timers = useRef({}), ideRef = useRef(null), ideMenuRef = useRef(null), paRef = useRef(null), focusSeq = useRef(0), cmSeq = useRef(0), diffReq = useRef(0), tabDone = useRef({ diff: false, judge: false, timeline: false })
  const clearArms = () => { Object.values(timers.current).forEach(clearTimeout); timers.current = {} }
  const setArm = (k, val, ms = 4000) => { clearTimeout(timers.current[k]); up({ [k]: val }); timers.current[k] = setTimeout(() => up({ [k]: '' }), ms) }
  const activeMode = mode === 'terminal' ? 'live' : mode

  const loadDiff = async (target = '', keepHl = false) => {
    if (!uid) return
    const req = ++diffReq.current; tabDone.current.diff = true; up({ loading: true, ...(!keepHl ? { hlLine: null } : {}) })
    try {
      let r = await sdk.getHerdrDiff({ uid, file: target }), file = target
      if (req !== diffReq.current) return
      if (!target && r?.files?.[0]?.path) { file = r.files[0].path; r = await sdk.getHerdrDiff({ uid, file }) }
      if (req === diffReq.current) up({ diff: r, file, loading: false })
    } catch (e) { if (req === diffReq.current) up({ diff: { files: [], patch: '', transportError: errText(e) }, loading: false }) }
  }
  const loadJudge = async () => { if (!uid) return; tabDone.current.judge = true; up({ jLoad: true, jErr: '' }); try { const r = await sdk.getJudgeReviews(uid), list = Array.isArray(r?.reviews) ? r.reviews : (r?.latest ? [r.latest] : []); up({ jList: list, jSel: r?.latest?.id || list[0]?.id || '', jLoad: false }) } catch (e) { up({ jErr: errText(e), jLoad: false }) } }
  const loadCheckpoints = async () => { if (!uid) return; tabDone.current.timeline = true; up({ cpLoad: true, cpErr: '' }); try { const r = await sdk.getCheckpoints(uid); up({ cps: Array.isArray(r?.checkpoints) ? r.checkpoints : [], cpLoad: false }) } catch (e) { up({ cpErr: errText(e), cpLoad: false }) } }

  useEffect(() => { clearArms(); diffReq.current += 1; tabDone.current = { diff: false, judge: false, timeline: false }; up({ ...INIT, dView: st.dView, ...(mode === 'terminal' ? { liveMode: 'raw' } : {}) }); return clearArms }, [uid])
  useEffect(() => {
    if (!uid || !activeMode) return
    const pend = diffFocus && diffFocus.uid === uid && diffFocus.seq !== focusSeq.current
    if (activeMode === 'diff' && !tabDone.current.diff && !pend) void loadDiff('')
    else if (activeMode === 'judge' && !tabDone.current.judge) void loadJudge()
    else if (activeMode === 'timeline' && !tabDone.current.timeline) void loadCheckpoints()
  }, [activeMode, uid, diffFocus])
  useEffect(() => {
    if (!diffFocus || !uid || diffFocus.uid !== uid || diffFocus.seq === focusSeq.current) return
    focusSeq.current = diffFocus.seq; const tf = diffFocus.file || ''
    up({ hlLine: diffFocus.line || null }); if (activeMode !== 'diff') onSwitchMode?.('diff')
    if ((tf && tf !== st.file) || !tabDone.current.diff) void loadDiff(tf, true)
  }, [diffFocus, uid, activeMode, st.file])
  useEffect(() => { if (!st.ideOpen) return; const fn = (e) => !ideRef.current?.contains(e.target) && up({ ideOpen: false }); window.addEventListener('mousedown', fn); return () => window.removeEventListener('mousedown', fn) }, [st.ideOpen])
  useEffect(() => { if (st.ideOpen) ideMenuRef.current?.querySelector?.('button[role="menuitem"]')?.focus?.() }, [st.ideOpen])

  const { diff, loading, file, cp, arm, armAct, cmsg, gbusy, dView, ideOpen, ideBusy, hlLine, comments, cmDraft, cmBusy, jList, jSel, jLoad, jBusy, jErr, jPreset, jIncVer, jFix, cps, cpLoad, cpBusy, cpErr, cpLabel, armRw, liveMode, liveFilter, nudge, liveBusy, liveErr } = st
  const rows = useMemo(() => parseDiffRows(diff?.patch), [diff?.patch]), splitRows = useMemo(() => (dView === 'split' ? buildSplitRows(rows) : []), [dView, rows]), lang = useMemo(() => detectLang(file), [file])
  const sortedCps = useMemo(() => [...cps].sort((a, b) => (b.seq || 0) - (a.seq || 0) || (b.createdAt || 0) - (a.createdAt || 0)), [cps])
  const curReview = useMemo(() => jList.find((r) => r.id === jSel) || jList[0] || null, [jList, jSel]), installedPresets = useMemo(() => (presets || []).filter((p) => p.installed), [presets])
  useEffect(() => { if (hlLine && activeMode === 'diff' && !loading) paRef.current?.querySelector?.('[data-hl="1"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }, [hlLine, activeMode, loading, rows, dView])
  if (!activeMode || !uid) return null

  const files = diff?.files || [], dirty = files.length > 0, pr = diff?.pr || frame?.diffSummary?.pr || agent?.pr || null
  const branch = diff?.branch || frame?.diffSummary?.branch || agent?.worktree?.branch || '', isGit = Boolean(diff && !diff.transportError && (branch || dirty || pr || diff.clean === true))
  const jCount = curReview?.findings?.length || 0, fileCms = comments.filter((c) => c.file === file), syncAfter = () => { void store?.refreshFrame?.(uid); void store?.refreshRuns?.() }
  const applyDiffRes = (nextDiff) => { if (!nextDiff) return false; const nf = nextDiff.files || [], target = nf.some((x) => x.path === file) ? file : (nf[0]?.path || ''); up({ diff: nextDiff, file: target }); if (nf.length && !nextDiff.patch) { tabDone.current.diff = false; void loadDiff(target) } return true }

  const actTask = async (flag, key, fn, errKey = '') => {
    if (isRO || st[flag]) return null
    up({ [flag]: key, ...(errKey ? { [errKey]: '' } : {}) })
    try { return await fn() } catch (e) { const m = errText(e); if (errKey) up({ [errKey]: m }); store?.toast?.(m, 'err'); return null } finally { up({ [flag]: typeof key === 'boolean' ? false : '' }) }
  }
  const sendLiveAct = (p, chk = true) => actTask('liveBusy', true, () => store.actAgent(uid, p, chk).then(() => true), 'liveErr')
  const sendNudge = async () => { const text = nudge.trim(); if (text && await sendLiveAct({ kind: 'prompt', text }, true)) up({ nudge: '' }) }
  const doOpenIde = (ide, x) => !agent?.remote && void actTask('ideBusy', ide, async () => { up({ ideOpen: false }); await sdk.openInIde({ uid, ide }); store?.toast?.(tr('okD', { x }), 'ok') })
  const moveIdeMenu = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); up({ ideOpen: false }); ideRef.current?.querySelector?.('button')?.focus?.(); return }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    const rows = [...(ideMenuRef.current?.querySelectorAll?.('button[role="menuitem"]:not(:disabled)') || [])]
    if (!rows.length) return
    e.preventDefault()
    const index = rows.indexOf(e.target), next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
    rows[next]?.focus?.()
  }
  const gitAct = (busyKey, action, payload, onOk) => void actTask('gbusy', busyKey, async () => { const r = await sdk.gitAction({ uid, action, ...payload }); await onOk(r); syncAfter() })
  const doRevert = (path) => { clearTimeout(timers.current.arm); up({ arm: '' }); gitAct(`rev:${path}`, 'revert-file', { file: path, confirmed: true }, async (r) => { const nf = r?.diff?.files || []; if (!nf.length && r?.diff) up({ diff: r.diff, file: '' }); else await loadDiff(nf.some((x) => x.path === file) ? file : (nf[0]?.path || '')); store?.toast?.(tr('okD', { x: path.split('/').pop() || path }), 'ok') }) }
  const doCommit = () => { const message = cmsg.trim(), n = files.length; if (message && n) gitAct('commit', 'commit', { message }, async (r) => { const sha = r?.result?.hash || r?.result?.shortHash || r?.result?.commit || ''; up({ cmsg: '' }); if (!applyDiffRes(r?.diff)) await loadDiff(''); store?.toast?.(tr('ico', { n, s: sha ? ` (${String(sha).slice(0, 7)})` : '' }), 'ok') }) }
  const doPush = () => { clearTimeout(timers.current.armAct); up({ armAct: '' }); gitAct('push', 'push', { confirmed: true }, (r) => { if (r?.diff) up({ diff: r.diff }); store?.toast?.(tr('okD', { x: `Push (${r?.result?.branch || branch || 'origin'})` }), 'ok') }) }
  const doPr = () => { clearTimeout(timers.current.armAct); up({ armAct: '' }); const msg = cmsg.trim(), action = dirty ? 'commit-push-pr' : 'create-pr', commitMsg = msg || (dirty ? `chore(${branch || 'fleet'}): update ${files.length} file${files.length > 1 ? 's' : ''}` : ''); gitAct('pr', action, { confirmed: true, ...(dirty ? { message: commitMsg } : {}), ...(msg ? { title: msg } : {}) }, async (r) => { const nextPr = r?.result?.pr || r?.diff?.pr || null, nextDiff = r?.diff || (diff ? { ...diff, ...(nextPr ? { pr: nextPr } : {}) } : null); if (dirty) up({ cmsg: '' }); if (!applyDiffRes(nextDiff) && dirty) await loadDiff(''); store?.toast?.(tr('okD', { x: nextPr?.number ? tr('ipk', { n: nextPr.number }) : 'PR' }), 'ok', nextPr?.url ? { label: tr('ipr'), run: () => globalThis.window?.open?.(nextPr.url, '_blank', 'noopener,noreferrer') } : null) }) }
  const openComment = (row, sideHint) => { if (isRO || !row || !file) return; const side = sideHint || (row.k === 'del' ? 'old' : 'new'), line = Number(side === 'old' ? (row.o || row.n) : (row.n || row.o)); if (!line) return; const snippet = String(row.t || '').replace(/^[ +-]/, '').trim().slice(0, 96), same = cmDraft && cmDraft.file === file && cmDraft.line === line && cmDraft.side === side; up({ cmDraft: same ? null : { file, line, side, snippet, text: '' } }) }
  const stageComment = () => { if (cmDraft?.text.trim()) up({ comments: [...comments, { id: ++cmSeq.current, file: cmDraft.file, line: cmDraft.line, side: cmDraft.side, snippet: cmDraft.snippet, text: cmDraft.text.trim() }], cmDraft: null }) }
  const sendComments = () => comments.length && void actTask('cmBusy', true, async () => { await store.actAgent(uid, { kind: 'prompt', text: fmtComments(comments, loc) }, true); const n = comments.length; up({ comments: [], cmDraft: null }); store?.toast?.(tr('snX', { x: tr('inn', { n }) }), 'ok') })
  const doRunJudge = () => void actTask('jBusy', true, async () => { const r = await sdk.runJudge({ uid, includeVerify: jIncVer, ...(runContext?.runId ? { runId: runContext.runId, laneId: runContext.laneId } : {}), ...(jPreset !== 'auto' ? { judgePresetId: jPreset } : {}) }); if (r?.review) { up({ jList: [r.review, ...jList.filter((x) => x.id !== r.review.id)], jSel: r.review.id }); void store?.refreshRuns?.(); const vm = VERDICT[r.review.verdict]; store?.toast?.(tr('ijd', { x: vm ? tr(vm[1]) : r.review.verdict }), r.review.verdict === 'approve' ? 'ok' : 'info') } }, 'jErr')
  const sendJudgeFix = (items, key) => items.length && void actTask('jFix', key, async () => { await store.actAgent(uid, { kind: 'prompt', text: fmtFindings(items, curReview?.judgeLabel, loc) }, true); store?.toast?.(tr('snX', { x: `${items.length}` }), 'ok') })
  const doCaptureCp = () => !agent?.remote && void actTask('cpBusy', 'cap', async () => { const r = await sdk.captureCheckpoint({ uid, trigger: 'manual', ...(cpLabel.trim() ? { label: cpLabel.trim() } : {}) }); up({ cpLabel: '', ...(Array.isArray(r?.checkpoints) ? { cps: r.checkpoints } : {}) }); store?.toast?.(r?.skipped || r?.deduplicated ? tr('icl') : tr('ick', { x: r?.checkpoint?.seq ?? '' }), r?.skipped || r?.deduplicated ? 'info' : 'ok') }, 'cpErr')
  const doRewind = (item) => { if (!agent?.remote) { clearTimeout(timers.current.armRw); up({ armRw: '' }); void actTask('cpBusy', item.id, async () => { const r = await sdk.rewindCheckpoint({ uid, checkpointId: item.id, confirmed: true }); if (Array.isArray(r?.checkpoints)) up({ cps: r.checkpoints }); if (!applyDiffRes(r?.diff)) tabDone.current.diff = false; syncAfter(); store?.toast?.(tr('iro', { x: r?.rewoundTo?.seq ?? item.seq }), 'ok') }, 'cpErr') } }

  const renderInlineCm = (ln, side) => {
    if (!ln) return null
    const list = fileCms.filter((c) => c.line === ln && c.side === side), ed = cmDraft && cmDraft.file === file && cmDraft.line === ln && cmDraft.side === side
    if (!list.length && !ed) return null
    return dv('f-cm-wrap',
      list.map((c) => dv(['f-cm-it', c.id], gl('comment', 11), sp('f-g', c.text), <Btn icon xs ic="close" ics={10} title={tr('dl')} onClick={() => up({ comments: comments.filter((x) => x.id !== c.id) })} />)),
      ed && fm('f-cm-ed', stageComment, <Field cls="sm f-g" autoFocus ph={tr('iph', { f: file.split('/').pop(), l: ln })} v={cmDraft.text} set={(text) => up({ cmDraft: { ...cmDraft, text } })} onKeyDown={(e) => e.key === 'Escape' && up({ cmDraft: null })} />, <Btn onClick={() => up({ cmDraft: null })}>{tr('no')}</Btn>, <Btn pri type="submit" disabled={!cmDraft.text.trim()}>{tr('isg')}</Btn>),
    )
  }

  const onRefresh = () => (activeMode === 'diff' ? void loadDiff(file) : activeMode === 'judge' ? void loadJudge() : activeMode === 'timeline' ? void loadCheckpoints() : void store?.refreshFrame?.(uid))
  const refreshing = frameLoading || (activeMode === 'diff' && loading) || (activeMode === 'judge' && jLoad) || (activeMode === 'timeline' && cpLoad)
  const vRaw = curReview ? VERDICT[curReview.verdict] : null, vMeta = curReview ? (vRaw ? [vRaw[0], tr(vRaw[1])] : ['warn', curReview.verdict || tr('jg')]) : null
  const turns = Array.isArray(frame?.turns) ? frame.turns : [], curLiveMode = liveMode || (frame?.transcriptBound && turns.length > 0 ? 'turns' : 'raw')
  const qLower = liveFilter.trim().toLowerCase(), filteredTurns = qLower ? turns.filter((x) => `${x.text || ''} ${x.reasoning || ''}`.toLowerCase().includes(qLower)) : turns
  const rawScreen = frame?.screen || '', filteredScreen = qLower && rawScreen ? rawScreen.split('\n').filter((l) => l.toLowerCase().includes(qLower)).join('\n') : rawScreen
  const opts = Array.isArray(frame?.options) ? frame.options : (frame?.approval?.options || [])
  const copyLastOutput = () => { const lt = [...turns].reverse().find((x) => x.role !== 'user' && x.text), raw = lt?.text || rawScreen.split('\n').filter((l) => l.trim()).slice(-18).join('\n'); if (raw) void copyToast(redactText(raw), store, tr('cpd'), tr('cpE')) }
  const gitBtns = [['push', 'warn', 'Push', 'Push', doPush], ['pr', 'pri', 'PR', dirty ? tr('ipa') : tr('ipb'), doPr]]

  return (
    <SlideDrawer open={Boolean(activeMode && uid)} wide={activeMode === 'diff' && dView === 'split'} title={agent ? cleanAgentTitle(agent) : uid}
      subtitle={[shortBranch(branch), shortCwd(agent?.cwd), agent?.remote ? (agent.machineLabel || 'SSH') : ''].filter(Boolean).join(' · ')}
      tabs={[['live', tr('hlive')], ['diff', `Diff${files.length ? ` (${files.length})` : ''}`], ['judge', `${tr('jg')}${jCount > 0 ? ` (${jCount})` : ''}`], ['timeline', `${tr('rw')}${cps.length ? ` (${cps.length})` : ''}`]]}
      activeTab={activeMode} onTab={(tId) => onSwitchMode?.(tId)} onClose={onClose}
      actions={[isRO && sp({ key: 'lk', className: 'f-tag f-r f-wn', title: tr('syLockT'), role: 'status' }, gl('shield', 10), tr('ro')), <Btn key="r" icon ic="refresh" title={tr('rf')} disabled={refreshing} onClick={onRefresh} />, <Btn key="f" onClick={() => void onFocusOrAttach?.()}>{agent?.remote ? tr('at') : tr('fc')}</Btn>]}
      footer={activeMode === 'live' ? dv('f-c f-g',
        dv('f-r f-w f-g',
          <StatusTag cls={isRO || liveBusy ? 'f-wn' : 'f-ok'} icon={isRO ? 'shield' : liveBusy ? 'refresh' : 'check'} text={tr(isRO ? 'syLock' : liveBusy ? 'syBusy' : 'syIn')} title={tr('syInTip')} />,
          <StatusTag cls={frame ? 'f-ok' : 'f-wn'} icon={frame ? 'check' : 'refresh'} text={tr(frame ? 'syLive' : 'syWait')} title={tr('sySyncTip')} />,
        ),
        fm('f-r f-g', () => void sendNudge(), <Field cls="sm f-g" ph={isRO ? tr('ro') : tr('hndg')} v={nudge} set={(v) => up({ nudge: v })} disabled={isRO || liveBusy} title={isRO ? tr('syLockT') : tr('syHint')} />, <Btn pri type="submit" disabled={isRO || liveBusy || !nudge.trim()}>{liveBusy ? tr('bs') : tr('sn')}</Btn>),
      ) : null}>
      {dv('f-c f-g f-ovh',
        activeMode === 'live' ? dv('f-c f-g f-ovh',
          dv('f-r f-btw f-w', <Pills items={[['turns', tr('htrn')], ['raw', tr('tm')]]} value={curLiveMode} onChange={(v) => up({ liveMode: v })} />, dv('f-r f-g', <Field cls="sm f-g" type="search" ph={tr('sr')} v={liveFilter} set={(v) => up({ liveFilter: v })} />, <Btn ic="copy" title={tr('hlst')} onClick={copyLastOutput}>{tr('cp')}</Btn>)),
          <Ban err={liveErr || frameError} />,
          opts.length > 0 && dv({ className: 'f-lap', role: 'region', 'aria-label': tr('wap') }, sp('f-wn', frame?.approval?.question || frame?.approvalQuestion || tr('wap')), dv('f-r f-w', opts.map((o) => <Btn key={o.key} pri={!o.danger} err={o.danger} disabled={isRO || liveBusy} onClick={() => void sendLiveAct({ kind: 'answer', keys: o.sendKeys || [o.key, 'enter'] }, true)}>{o.key}. {o.label}</Btn>))),
          dv('f-sc f-c f-g', curLiveMode === 'turns' && turns.length > 0 ? (!filteredTurns.length ? <Empty s={tr('nm')} /> : filteredTurns.map((tItem, i) => <TurnCard key={i} role={tItem.role} author={tItem.role === 'user' ? tr('usr') : (agent?.engineLabel || cleanAgentTitle(agent))} reasoning={tItem.reasoning} tools={tItem.tools} text={tItem.text} rLbl={tr('wrs')} tLbl={tr('wtl', { n: tItem.tools?.length || 0 })} locale={loc} />)) : [<AnsiScreen key="a" text={filteredScreen} locale={loc} />, frame?.truncated && dv(['f-m', 't'], tr('wtu'))]),
        ) : activeMode === 'diff' ? (
          loading && !diff ? <Empty s={tr('ld')} /> : diff?.transportError ? <Empty t={tr('ide')} s={diff.transportError} /> : [
            dv(['f-r f-btw f-w', 'dh'],
              dv('f-r f-diff-l', <Pills items={[['unified', 'Unified'], ['split', 'Split']]} value={dView} onChange={(v) => up({ dView: v })} />, dirty && sp('f-m', `${tr('fl', { n: files.length })}${diff.stagedOnly ? tr('isd') : ''}`)),
              dv('f-r f-hd-r', <PrBadge pr={pr} />, branch && sp({ className: 'f-tag f-br', title: branch }, shortBranch(branch)), !agent?.remote && dv({ className: 'f-rel', ref: ideRef }, <Btn ic="ide" disabled={isRO || !!ideBusy} title="IDE" aria-haspopup="menu" aria-expanded={ideOpen} aria-controls="dsh-ide-menu" onClick={() => up({ ideOpen: !ideOpen })}>{ideBusy ? tr('bs') : 'IDE'}</Btn>, ideOpen && dv({ ref: ideMenuRef, id: 'dsh-ide-menu', className: 'f-pop f-ide-pop', role: 'menu', 'aria-label': 'IDE', onKeyDown: moveIdeMenu }, IDES.map(([id, lbl]) => <MRow key={id} onClick={() => void doOpenIde(id, lbl)}>{gl('ide', 12)}{lbl}</MRow>)))),
            ),
            !dirty ? <Empty key="em" t={tr('ict')} s={tr('icl')} /> : [
              dv(['f-dfs', 'fs'], files.map((f) => {
                const armed = arm === f.path, revBusy = gbusy === `rev:${f.path}`, cmN = comments.filter((c) => c.file === f.path).length
                return dv({ key: f.path, role: 'button', tabIndex: 0, className: `f-df${file === f.path ? ' on' : ''}`, onClick: () => void loadDiff(f.path), onKeyDown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), void loadDiff(f.path)) },
                  sp({ className: 'f-cwd f-tr f-g', title: f.path }, f.path),
                  cmN > 0 && sp('f-tag f-ac', tr('inn', { n: cmN })),
                  sp('f-r f-cwd', f.added > 0 && sp('f-ok', `+${f.added}`), f.removed > 0 && sp('f-er', `-${f.removed}`)),
                  <Btn icon xs ic={cp === f.path ? 'check' : 'copy'} title={tr('cp')} onClick={(ev) => { ev.stopPropagation(); void cpText(f.path).then(() => { up({ cp: f.path }); store?.toast?.(tr('cpd'), 'info'); setTimeout(() => up({ cp: '' }), 1400) }).catch(() => store?.toast?.(tr('cpE'), 'err')) }} />,
                  !isRO && (armed ? bt('f-cbtn', { disabled: !!gbusy, onClick: (ev) => { ev.stopPropagation(); void doRevert(f.path) } }, revBusy ? tr('bs') : tr('ok')) : <Btn icon xs ic="undo" title={tr('irt')} disabled={!!gbusy} onClick={(ev) => { ev.stopPropagation(); setArm('arm', f.path, 3500) }} />),
                )
              })),
              dv({ key: 'pa', ref: paRef, className: `f-pa${dView === 'split' ? ' f-pa--sp' : ''}`, role: 'region', 'aria-label': 'Diff' },
                loading ? dv('f-pa-em f-m', tr('ld')) : !rows.length ? dv('f-pa-em f-m', tr('inp'))
                  : dView === 'split' ? splitRows.map((sr, i) => {
                    if (sr.kind === 'full') return dv([`f-dl f-dl--${sr.row.k}`, i], sp('f-dc', sr.row.t || ' '))
                    const sides = [['old', sr.left, sr.left?.o], ['new', sr.right, sr.right?.n]], hl = sides.some(([, r, num]) => hlLine && Number(num) === hlLine)
                    return dv(['f-sp-g', i],
                      dv({ className: 'f-sp', 'data-hl': hl ? '1' : undefined }, sides.map(([sd, r, num]) => { const n = r ? Number(num) : 0, isHl = Boolean(hlLine && n === hlLine); return dv([`f-spc${r ? ` f-dl--${r.k}` : ' f-spc--pad'}${isHl ? ' f-dl--hl' : ''}`, sd], bt('f-ln f-ln--btn', { disabled: isRO || !n, title: n ? tr('iac') : undefined, onClick: () => openComment(r, sd) }, num || ''), sp('f-dc', r ? <CodeLine row={r} lang={lang} /> : ' ')) })),
                      renderInlineCm(Number(sr.left?.o) || 0, 'old'), renderInlineCm(Number(sr.right?.n) || 0, 'new'),
                    )
                  }) : rows.map((r, i) => {
                    const side = r.k === 'del' ? 'old' : 'new', ln = Number(side === 'old' ? r.o : r.n) || 0, canCm = !isRO && (r.k === 'add' || r.k === 'del' || r.k === 'ctx') && ln > 0, isHl = Boolean(hlLine && ((r.n && Number(r.n) === hlLine) || (r.o && Number(r.o) === hlLine)))
                    return dv(['f-sp-g', i], dv({ className: `f-dl f-dl--${r.k}${isHl ? ' f-dl--hl' : ''}`, 'data-hl': isHl ? '1' : undefined }, [r.o, r.n].map((val, idx) => bt('f-ln f-ln--btn', { key: idx, disabled: !canCm, title: canCm ? tr('iac') : undefined, onClick: () => openComment(r, side) }, val)), sp('f-dc', <CodeLine row={r} lang={lang} />)), ln > 0 && renderInlineCm(ln, side))
                  }),
              ),
              comments.length > 0 && dv({ key: 'cb', className: 'f-cm-bar', role: 'region', 'aria-label': tr('ims', { n: comments.length }) }, sp('f-r f-tr', gl('comment', 12), h('strong', null, tr('ims', { n: comments.length }))), dv('f-r', <Btn disabled={cmBusy} onClick={() => up({ comments: [], cmDraft: null })}>{tr('cr')}</Btn>, <Btn pri disabled={isRO || cmBusy} onClick={() => void sendComments()}>{cmBusy ? tr('bs') : tr('sn')}</Btn>)),
            ],
            isGit && (!isRO ? dv(['f-gfoot', 'gf'],
              dirty && fm('f-cmit', doCommit, <Field cls="sm f-g" ph={tr('icp2')} v={cmsg} set={(v) => up({ cmsg: v })} disabled={!!gbusy} />, <Btn pri type="submit" disabled={!!gbusy || !cmsg.trim()}>{gbusy === 'commit' ? tr('bs') : tr('icb')}</Btn>),
              dv('f-gacts', gitBtns.map(([k, tone, armedLbl, lbl, fn]) => (armAct === k
                ? <Btn key={k} ic={k} warn={tone === 'warn'} pri={tone === 'pri'} disabled={!!gbusy} onClick={() => void fn()}>{tr('okX', { x: armedLbl })}</Btn>
                : <Btn key={k} ic={k} disabled={!!gbusy} onClick={() => setArm('armAct', k)}>{gbusy === k ? tr('bs') : lbl}</Btn>))),
            ) : dv(['f-gfoot', 'gf'], dv('f-m', tr('igr')))),
          ]
        ) : activeMode === 'judge' ? dv('f-c f-g f-ovh',
          dv('f-jctrl', dv('f-r f-btw f-w', sp('f-m', tr('ijt')), dv('f-r', <Pill on={jIncVer} disabled={jBusy} onClick={() => up({ jIncVer: !jIncVer })}>{tr('rvb')}</Pill>, <Btn pri ic="shield" disabled={isRO || jBusy} onClick={() => void doRunJudge()}>{jBusy ? tr('bs') : tr('ijr')}</Btn>)), <Pills value={jPreset} disabled={jBusy} onChange={(v) => up({ jPreset: v })} items={[['auto', tr('ija')], ...installedPresets.map((p) => [p.id, p.label])]} />),
          <Ban err={jErr} />,
          dv('f-sc f-c', jLoad && !curReview ? <Empty s={tr('ld')} /> : !curReview ? <Empty t={tr('ije')} s={tr('ijs')} /> : [
            jList.length > 1 && dv(['f-ps sm', 'jp'], jList.slice(0, 6).map((rev, idx) => <Pill key={rev.id} on={curReview.id === rev.id} onClick={() => up({ jSel: rev.id })}>#{jList.length - idx} {rev.judgeLabel || rev.judgePresetId} · {fmtRelative(rev.createdAt, loc)}</Pill>)),
            dv(['f-jhead', 'jh'],
              dv('f-r f-btw f-w', dv('f-r', sp(`f-pill f-pill--${vMeta[0]}`, vMeta[1]), h('strong', null, curReview.judgeLabel || curReview.judgePresetId), curReview.durationMs > 0 && sp('f-m', `${(curReview.durationMs / 1000).toFixed(1)}s`)), dv('f-r', curReview.diffTruncated && sp('f-tag', tr('itr')), curReview.parseError && sp('f-tag f-wn', tr('iun')))),
              curReview.summary && dv('f-jsum', curReview.summary),
              dv('f-r f-btw f-w', dv('f-r', sp('f-tag f-er', `${tr('icc')} ${curReview.findingCounts?.critical ?? 0}`), sp('f-tag f-wn', `${tr('wn')} ${curReview.findingCounts?.warning ?? 0}`), sp('f-tag', `${tr('icn')} ${curReview.findingCounts?.nit ?? 0}`)), !isRO && curReview.findings?.length > 1 && <Btn disabled={!!jFix} onClick={() => void sendJudgeFix(curReview.findings, 'all')}>{jFix === 'all' ? tr('bs') : tr('ifa')}</Btn>),
            ),
            !curReview.findings?.length ? <Empty key="em" t={tr('inc')} s={tr('ins')} /> : SEV_META.map(([sev, titleK, chipK, cls]) => {
              const group = curReview.findings.filter((f) => (f.severity === 'critical' || f.severity === 'warning' || f.severity === 'nit' ? f.severity : 'nit') === sev)
              return group.length ? dv(['f-c', sev], dv('f-jg', `${tr(titleK)} (${group.length})`), group.map((f, idx) => { const fid = f.id || `${sev}-${idx}`; return dv([`f-jcard f-jcard--${sev}`, fid], dv('f-r f-btw f-w', dv('f-r f-hd-l', sp(`f-pill${cls ? ` f-pill--${cls}` : ''}`, tr(chipK)), h('strong', { className: 'f-tr', title: f.title }, f.title)), !isRO && <Btn disabled={!!jFix} onClick={() => void sendJudgeFix([f], fid)}>{jFix === fid ? tr('bs') : tr('ifx')}</Btn>), f.file && bt('f-jlink', { onClick: () => { store?.focusDiffFile?.(uid, f.file, f.line); onSwitchMode('diff') } }, gl('diff', 11), sp('f-tr', `${f.file}${f.line ? `:${f.line}` : ''}`)), f.detail && dv('f-jdet', f.detail), f.suggestedFix && h('pre', 'f-jfix', f.suggestedFix)) })) : null
            }),
          ]),
        ) : dv('f-c f-g f-ovh', agent?.remote ? <Empty t={tr('ist')} s={tr('iss')} /> : [
          fm(['f-r', 'cf'], doCaptureCp, <Field cls="sm f-g" ph={tr('ikp')} v={cpLabel} set={(v) => up({ cpLabel: v })} disabled={isRO || !!cpBusy} />, <Btn pri ic="history" type="submit" disabled={isRO || !!cpBusy}>{cpBusy === 'cap' ? tr('bs') : tr('ikv')}</Btn>),
          <Ban key="cb" err={cpErr} />,
          dv(['f-sc f-tl-list', 'ct'], cpLoad && !sortedCps.length ? <Empty s={tr('ld')} /> : !sortedCps.length ? <Empty t={tr('ike')} s={tr('iks')} /> : sortedCps.map((item) => {
            const armed = armRw === item.id, busy = cpBusy === item.id
            return dv(['f-tl-it', item.id],
              dv('f-r f-btw', dv('f-r f-hd-l', sp('f-tag', `#${item.seq}`), sp(`f-pill${item.trigger === 'pre-rewind' ? ' f-pill--warn' : item.trigger === 'manual' ? ' f-pill--pro' : ''}`, CP_TRIG[item.trigger] ? tr(CP_TRIG[item.trigger]) : item.trigger), sp('f-m', fmtRelative(item.createdAt, loc))), !isRO && (armed ? <Btn warn ic="undo" disabled={!!cpBusy} onClick={() => void doRewind(item)}>{busy ? tr('bs') : tr('okX', { x: tr('rw') })}</Btn> : <Btn ic="undo" disabled={!!cpBusy} onClick={() => setArm('armRw', item.id)}>{tr('rw')}</Btn>)),
              dv('f-r f-btw f-w', sp('f-tr', item.label || shortBranch(item.branch) || tr('ikv')), sp('f-r f-cwd', item.filesChanged > 0 && sp('f-m', tr('fl', { n: item.filesChanged })), item.added > 0 && sp('f-ok', `+${item.added}`), item.removed > 0 && sp('f-er', `-${item.removed}`), item.treeOid && sp('f-tag', String(item.treeOid).slice(0, 7)))),
            )
          })),
        ]),
      )}
    </SlideDrawer>
  )
}
