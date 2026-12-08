/** On-demand right slide-out Inspector Drawer (0 DOM when closed): Unified/Split syntax Diff + Inline Comments, Read-Only Judge, Checkpoint Rewind & ANSI Terminal. */
import { useEffect, useMemo, useRef } from 'react'
import { buildSplitRows, detectLang, tokenizeLine } from './diff-highlight.js'
import { createT, t } from './i18n.js'
import { Ban, Btn, cpText, Empty, errText, Field, formatRelativeTime, Glyph, MRow, Pill, Pills, PrBadge, Tabs, useObj } from './icons.jsx'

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
}

export function parseAnsiSegments(text) {
  const s = String(text || ''), out = []
  let st = {}, last = 0, m
  TOK.lastIndex = 0
  while ((m = TOK.exec(s)) !== null) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), style: Object.keys(st).length ? { ...st } : null })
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
  if (last < s.length) out.push({ text: s.slice(last), style: Object.keys(st).length ? { ...st } : null })
  return out
}

export const AnsiScreen = ({ text, locale = 'zh' }) => {
  const segs = useMemo(() => parseAnsiSegments(text), [text])
  return text ? <pre className="f-an">{segs.map((s, i) => (s.style ? <span key={i} style={s.style}>{s.text}</span> : s.text))}</pre> : <Empty s={t(locale, 'iwt')} />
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
  const hasSign = txt[0] === '+' || txt[0] === '-' || txt[0] === ' '
  const sign = hasSign ? txt[0] : '', body = hasSign ? txt.slice(1) : txt
  return <>{sign && <span className={`f-ds f-ds--${row.k}`}>{sign}</span>}{tokenizeLine(body, lang).map((tk, i) => (tk.c ? <span key={i} className={`f-tk-${tk.c}`}>{tk.t}</span> : tk.t))}</>
}

const fmtComments = (list, loc) => [t(loc, 'ich'), '', ...list.flatMap((c, i) => [`${i + 1}. ${c.file}:${c.line}${c.snippet ? ` (\`${c.snippet}\`)` : ''}`, `   - ${c.text}`])].join('\n')
const fmtFindings = (list, x, loc) => [t(loc, 'ijh', { x: x || 'Judge' }), '', ...list.flatMap((f, i) => [
  `${i + 1}. [${String(f.severity || 'warning').toUpperCase()}] ${f.title || 'Issue'}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''}`,
  ...(f.detail ? [`   ${f.detail}`] : []), ...(f.suggestedFix ? [`   ${f.suggestedFix}`] : []),
])].join('\n')

export function InspectorDrawer({ mode, uid, agent, frame, sdk, store, locale, isRO, presets = [], diffFocus = null, runContext = null, onSwitchMode, onClose, onFocusOrAttach }) {
  const loc = locale || store?.getSnapshot?.()?.locale || 'zh', tr = createT(loc)
  const [st, up] = useObj(INIT)
  const timers = useRef({}), ideRef = useRef(null), paRef = useRef(null), focusSeq = useRef(0), cmSeq = useRef(0), diffReq = useRef(0), tabDone = useRef({ diff: false, judge: false, timeline: false })
  const clearArms = () => { Object.values(timers.current).forEach((tm) => clearTimeout(tm)); timers.current = {} }
  const setArm = (k, val, ms = 4000) => { clearTimeout(timers.current[k]); up({ [k]: val }); timers.current[k] = setTimeout(() => up({ [k]: '' }), ms) }

  const loadDiff = async (target = '', keepHl = false) => {
    if (!uid) return
    const req = ++diffReq.current
    tabDone.current.diff = true
    up({ loading: true, ...(!keepHl ? { hlLine: null } : {}) })
    try {
      let r = await sdk.getHerdrDiff({ uid, file: target }), file = target
      if (req !== diffReq.current) return
      if (!target && r?.files?.[0]?.path) { file = r.files[0].path; r = await sdk.getHerdrDiff({ uid, file }) }
      if (req === diffReq.current) up({ diff: r, file, loading: false })
    } catch (e) { if (req === diffReq.current) up({ diff: { files: [], patch: '', transportError: errText(e) }, loading: false }) }
  }
  const loadJudge = async () => {
    if (!uid) return
    tabDone.current.judge = true; up({ jLoad: true, jErr: '' })
    try {
      const r = await sdk.getJudgeReviews(uid), list = Array.isArray(r?.reviews) ? r.reviews : (r?.latest ? [r.latest] : [])
      up({ jList: list, jSel: r?.latest?.id || list[0]?.id || '', jLoad: false })
    } catch (e) { up({ jErr: errText(e), jLoad: false }) }
  }
  const loadCheckpoints = async () => {
    if (!uid) return
    tabDone.current.timeline = true; up({ cpLoad: true, cpErr: '' })
    try { const r = await sdk.getCheckpoints(uid); up({ cps: Array.isArray(r?.checkpoints) ? r.checkpoints : [], cpLoad: false }) }
    catch (e) { up({ cpErr: errText(e), cpLoad: false }) }
  }

  useEffect(() => {
    clearArms(); diffReq.current += 1; tabDone.current = { diff: false, judge: false, timeline: false }
    up({ ...INIT, dView: st.dView })
    return clearArms
  }, [uid])

  useEffect(() => {
    if (!uid || !mode) return
    const pend = diffFocus && diffFocus.uid === uid && diffFocus.seq !== focusSeq.current
    if (mode === 'diff' && !tabDone.current.diff && !pend) void loadDiff('')
    else if (mode === 'judge' && !tabDone.current.judge) void loadJudge()
    else if (mode === 'timeline' && !tabDone.current.timeline) void loadCheckpoints()
  }, [mode, uid, diffFocus])

  useEffect(() => {
    if (!diffFocus || !uid || diffFocus.uid !== uid || diffFocus.seq === focusSeq.current) return
    focusSeq.current = diffFocus.seq
    const targetFile = diffFocus.file || ''
    up({ hlLine: diffFocus.line || null })
    if (mode !== 'diff') onSwitchMode?.('diff')
    if ((targetFile && targetFile !== st.file) || !tabDone.current.diff) void loadDiff(targetFile, true)
  }, [diffFocus, uid, mode, st.file])

  useEffect(() => {
    if (!st.ideOpen) return
    const h = (e) => !ideRef.current?.contains(e.target) && up({ ideOpen: false })
    window.addEventListener('mousedown', h); return () => window.removeEventListener('mousedown', h)
  }, [st.ideOpen])

  const { diff, loading, file, cp, arm, armAct, cmsg, gbusy, dView, ideOpen, ideBusy, hlLine, comments, cmDraft, cmBusy, jList, jSel, jLoad, jBusy, jErr, jPreset, jIncVer, jFix, cps, cpLoad, cpBusy, cpErr, cpLabel, armRw } = st
  const rows = useMemo(() => parseDiffRows(diff?.patch), [diff?.patch])
  const splitRows = useMemo(() => (dView === 'split' ? buildSplitRows(rows) : []), [dView, rows])
  const lang = useMemo(() => detectLang(file), [file])
  const sortedCps = useMemo(() => [...cps].sort((a, b) => (b.seq || 0) - (a.seq || 0) || (b.createdAt || 0) - (a.createdAt || 0)), [cps])
  const curReview = useMemo(() => jList.find((r) => r.id === jSel) || jList[0] || null, [jList, jSel])
  const installedPresets = useMemo(() => (presets || []).filter((p) => p.installed), [presets])

  useEffect(() => {
    if (!hlLine || mode !== 'diff' || loading) return
    paRef.current?.querySelector?.('[data-hl="1"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [hlLine, mode, loading, rows, dView])

  if (!mode || !uid) return null

  const files = diff?.files || [], dirty = files.length > 0
  const pr = diff?.pr || frame?.diffSummary?.pr || agent?.pr || null
  const branch = diff?.branch || frame?.diffSummary?.branch || agent?.worktree?.branch || ''
  const isGit = Boolean(diff && !diff.transportError && (branch || dirty || pr || diff.clean === true))
  const jCount = curReview?.findings?.length || 0, fileCms = comments.filter((c) => c.file === file)
  const syncAfter = () => { void store?.refreshFrame?.(uid); void store?.refreshRuns?.() }
  const applyDiffRes = (nextDiff) => {
    if (!nextDiff) return false
    const nf = nextDiff.files || [], target = nf.some((x) => x.path === file) ? file : (nf[0]?.path || '')
    up({ diff: nextDiff, file: target })
    if (nf.length && !nextDiff.patch) { tabDone.current.diff = false; void loadDiff(target) }
    return true
  }

  const doOpenIde = async (ide, x) => {
    if (isRO || ideBusy || agent?.remote) return
    up({ ideOpen: false, ideBusy: ide })
    try { await sdk.openInIde({ uid, ide }); store?.toast?.(tr('okD', { x }), 'ok') }
    catch (e) { store?.toast?.(errText(e), 'err') } finally { up({ ideBusy: '' }) }
  }
  const doRevert = async (path) => {
    if (isRO || gbusy) return
    clearTimeout(timers.current.arm); up({ arm: '', gbusy: `rev:${path}` })
    try {
      const r = await sdk.gitAction({ uid, action: 'revert-file', file: path, confirmed: true }), nf = r?.diff?.files || []
      up({ gbusy: '' })
      if (!nf.length && r?.diff) up({ diff: r.diff, file: '' })
      else await loadDiff(nf.some((x) => x.path === file) ? file : (nf[0]?.path || ''))
      syncAfter(); store?.toast?.(tr('okD', { x: path.split('/').pop() || path }), 'ok')
    } catch (e) { up({ gbusy: '' }); store?.toast?.(errText(e), 'err') }
  }
  const doCommit = async (e) => {
    e.preventDefault(); const message = cmsg.trim(), n = files.length
    if (isRO || gbusy || !message || !n) return
    up({ gbusy: 'commit' })
    try {
      const r = await sdk.gitAction({ uid, action: 'commit', message }), sha = r?.result?.hash || r?.result?.shortHash || r?.result?.commit || ''
      up({ cmsg: '', gbusy: '' })
      if (!applyDiffRes(r?.diff)) await loadDiff('')
      syncAfter(); store?.toast?.(tr('ico', { n, s: sha ? ` (${String(sha).slice(0, 7)})` : '' }), 'ok')
    } catch (e2) { up({ gbusy: '' }); store?.toast?.(errText(e2), 'err') }
  }
  const doPush = async () => {
    if (isRO || gbusy) return
    clearTimeout(timers.current.armAct); up({ armAct: '', gbusy: 'push' })
    try {
      const r = await sdk.gitAction({ uid, action: 'push', confirmed: true })
      up({ gbusy: '', ...(r?.diff ? { diff: r.diff } : {}) }); syncAfter()
      store?.toast?.(tr('okD', { x: `Push (${r?.result?.branch || branch || 'origin'})` }), 'ok')
    } catch (e) { up({ gbusy: '' }); store?.toast?.(errText(e), 'err') }
  }
  const doPr = async () => {
    if (isRO || gbusy) return
    clearTimeout(timers.current.armAct)
    const msg = cmsg.trim(), action = dirty ? 'commit-push-pr' : 'create-pr', commitMsg = msg || (dirty ? `chore(${branch || 'fleet'}): update ${files.length} file${files.length > 1 ? 's' : ''}` : '')
    up({ armAct: '', gbusy: 'pr' })
    try {
      const r = await sdk.gitAction({ uid, action, confirmed: true, ...(dirty ? { message: commitMsg } : {}), ...(msg ? { title: msg } : {}) })
      const nextPr = r?.result?.pr || r?.diff?.pr || null, nextDiff = r?.diff || (diff ? { ...diff, ...(nextPr ? { pr: nextPr } : {}) } : null)
      up({ ...(dirty ? { cmsg: '' } : {}), gbusy: '' })
      if (!applyDiffRes(nextDiff) && dirty) await loadDiff('')
      syncAfter()
      const prAct = nextPr?.url ? { label: tr('ipr'), run: () => globalThis.window?.open?.(nextPr.url, '_blank', 'noopener,noreferrer') } : null
      store?.toast?.(tr('okD', { x: nextPr?.number ? tr('ipk', { n: nextPr.number }) : 'PR' }), 'ok', prAct)
    } catch (e) { up({ gbusy: '' }); store?.toast?.(errText(e), 'err') }
  }
  const openComment = (row, sideHint) => {
    if (isRO || !row || !file) return
    const side = sideHint || (row.k === 'del' ? 'old' : 'new'), line = Number(side === 'old' ? (row.o || row.n) : (row.n || row.o))
    if (!line) return
    const snippet = String(row.t || '').replace(/^[ +-]/, '').trim().slice(0, 96)
    const same = cmDraft && cmDraft.file === file && cmDraft.line === line && cmDraft.side === side
    up({ cmDraft: same ? null : { file, line, side, snippet, text: '' } })
  }
  const stageComment = (e) => {
    e.preventDefault()
    if (!cmDraft?.text.trim()) return
    up({ comments: [...comments, { id: ++cmSeq.current, file: cmDraft.file, line: cmDraft.line, side: cmDraft.side, snippet: cmDraft.snippet, text: cmDraft.text.trim() }], cmDraft: null })
  }
  const sendComments = async () => {
    if (isRO || cmBusy || !comments.length) return
    up({ cmBusy: true })
    try {
      await sdk.actHerdr({ uid, kind: 'prompt', text: fmtComments(comments, loc) })
      const n = comments.length; up({ comments: [], cmDraft: null, cmBusy: false }); void store?.refreshFrame?.(uid)
      store?.toast?.(tr('snX', { x: tr('inn', { n }) }), 'ok')
    } catch (e) { up({ cmBusy: false }); store?.toast?.(errText(e), 'err') }
  }
  const doRunJudge = async () => {
    if (isRO || jBusy) return
    up({ jBusy: true, jErr: '' })
    try {
      const r = await sdk.runJudge({ uid, includeVerify: jIncVer, ...(runContext?.runId ? { runId: runContext.runId, laneId: runContext.laneId } : {}), ...(jPreset !== 'auto' ? { judgePresetId: jPreset } : {}) })
      if (r?.review) {
        up({ jList: [r.review, ...jList.filter((x) => x.id !== r.review.id)], jSel: r.review.id, jBusy: false })
        void store?.refreshRuns?.()
        const vm = VERDICT[r.review.verdict]
        store?.toast?.(tr('ijd', { x: vm ? tr(vm[1]) : r.review.verdict }), r.review.verdict === 'approve' ? 'ok' : 'info')
      } else up({ jBusy: false })
    } catch (e) { const m = errText(e); up({ jBusy: false, jErr: m }); store?.toast?.(m, 'err') }
  }
  const sendJudgeFix = async (items, key) => {
    if (isRO || jFix || !items.length) return
    up({ jFix: key })
    try {
      await sdk.actHerdr({ uid, kind: 'prompt', text: fmtFindings(items, curReview?.judgeLabel, loc) })
      up({ jFix: '' }); void store?.refreshFrame?.(uid); store?.toast?.(tr('snX', { x: `${items.length}` }), 'ok')
    } catch (e) { up({ jFix: '' }); store?.toast?.(errText(e), 'err') }
  }
  const doCaptureCp = async (e) => {
    e.preventDefault()
    if (isRO || cpBusy || agent?.remote) return
    up({ cpBusy: 'cap', cpErr: '' })
    try {
      const r = await sdk.captureCheckpoint({ uid, trigger: 'manual', ...(cpLabel.trim() ? { label: cpLabel.trim() } : {}) })
      up({ cpBusy: '', cpLabel: '', ...(Array.isArray(r?.checkpoints) ? { cps: r.checkpoints } : {}) })
      store?.toast?.(r?.skipped || r?.deduplicated ? tr('icl') : tr('ick', { x: r?.checkpoint?.seq ?? '' }), r?.skipped || r?.deduplicated ? 'info' : 'ok')
    } catch (e2) { const m = errText(e2); up({ cpBusy: '', cpErr: m }); store?.toast?.(m, 'err') }
  }
  const doRewind = async (item) => {
    if (isRO || cpBusy || agent?.remote) return
    clearTimeout(timers.current.armRw); up({ armRw: '', cpBusy: item.id, cpErr: '' })
    try {
      const r = await sdk.rewindCheckpoint({ uid, checkpointId: item.id, confirmed: true })
      up({ cpBusy: '', ...(Array.isArray(r?.checkpoints) ? { cps: r.checkpoints } : {}) })
      if (!applyDiffRes(r?.diff)) tabDone.current.diff = false
      syncAfter(); store?.toast?.(tr('iro', { x: r?.rewoundTo?.seq ?? item.seq }), 'ok')
    } catch (e) { const m = errText(e); up({ cpBusy: '', cpErr: m }); store?.toast?.(m, 'err') }
  }

  const renderInlineCm = (ln, side) => {
    if (!ln) return null
    const list = fileCms.filter((c) => c.line === ln && c.side === side), ed = cmDraft && cmDraft.file === file && cmDraft.line === ln && cmDraft.side === side
    if (!list.length && !ed) return null
    return (
      <div className="f-cm-wrap">
        {list.map((c) => (
          <div key={c.id} className="f-cm-it">
            <Glyph name="comment" size={11} /><span className="f-g">{c.text}</span>
            <Btn icon xs title={tr('dl')} onClick={() => up({ comments: comments.filter((x) => x.id !== c.id) })}><Glyph name="close" size={10} /></Btn>
          </div>
        ))}
        {ed && (
          <form className="f-cm-ed" onSubmit={stageComment}>
            <Field cls="sm f-g" autoFocus ph={tr('iph', { f: file.split('/').pop(), l: ln })} v={cmDraft.text} set={(text) => up({ cmDraft: { ...cmDraft, text } })} onKeyDown={(e) => e.key === 'Escape' && up({ cmDraft: null })} />
            <Btn onClick={() => up({ cmDraft: null })}>{tr('no')}</Btn><Btn pri type="submit" disabled={!cmDraft.text.trim()}>{tr('isg')}</Btn>
          </form>
        )}
      </div>
    )
  }

  const onRefresh = () => (mode === 'diff' ? void loadDiff(file) : mode === 'judge' ? void loadJudge() : mode === 'timeline' ? void loadCheckpoints() : null)
  const refreshing = (mode === 'diff' && loading) || (mode === 'judge' && jLoad) || (mode === 'timeline' && cpLoad)
  const vRaw = curReview ? VERDICT[curReview.verdict] : null
  const vMeta = curReview ? (vRaw ? [vRaw[0], tr(vRaw[1])] : ['warn', curReview.verdict || tr('jg')]) : null

  return (
    <aside className={`f-insp${mode === 'diff' && dView === 'split' ? ' f-insp--split' : ''}`} aria-label="Inspector">
      <div className="f-bar sm">
        <Tabs value={mode} onChange={onSwitchMode} items={[['diff', `Diff${files.length ? ` (${files.length})` : ''}`], ['judge', `${tr('jg')}${jCount > 0 ? ` (${jCount})` : ''}`], ['timeline', `${tr('rw')}${cps.length ? ` (${cps.length})` : ''}`], ['terminal', tr('tm')]]} />
        <div className="f-r">
          {mode !== 'terminal' ? <Btn icon title={tr('rf')} disabled={refreshing} onClick={onRefresh}><Glyph name="refresh" size={13} /></Btn> : <Btn onClick={() => void onFocusOrAttach?.()}>{agent?.remote ? tr('at') : tr('fc')}</Btn>}
          <Btn icon aria-label={tr('cl')} onClick={onClose}><Glyph name="close" size={14} /></Btn>
        </div>
      </div>

      <div className="f-c f-g f-p2 f-ovh">
        {mode === 'diff' ? (
          loading && !diff ? <Empty s={tr('ld')} />
            : diff?.transportError ? <Empty t={tr('ide')} s={diff.transportError} />
              : (
                <>
                  <div className="f-r f-btw f-w">
                    <div className="f-r f-diff-l">
                      <Pills items={[['unified', 'Unified'], ['split', 'Split']]} value={dView} onChange={(v) => up({ dView: v })} />
                      {dirty && <span className="f-m">{tr('fl', { n: files.length })}{diff.stagedOnly ? tr('isd') : ''}</span>}
                    </div>
                    <div className="f-r f-hd-r">
                      <PrBadge pr={pr} />{branch && <span className="f-tag f-br" title={branch}>{branch}</span>}
                      {!agent?.remote && (
                        <div className="f-rel" ref={ideRef}>
                          <Btn disabled={isRO || !!ideBusy} title="IDE" onClick={() => up({ ideOpen: !ideOpen })}><Glyph name="ide" size={12} />{ideBusy ? tr('bs') : 'IDE'}</Btn>
                          {ideOpen && <div className="f-pop f-ide-pop" role="menu" aria-label="IDE">{IDES.map(([id, lbl]) => <MRow key={id} onClick={() => void doOpenIde(id, lbl)}><Glyph name="ide" size={12} />{lbl}</MRow>)}</div>}
                        </div>
                      )}
                    </div>
                  </div>

                  {!dirty ? <Empty t={tr('ict')} s={tr('icl')} /> : (
                    <>
                      <div className="f-dfs">
                        {files.map((f) => {
                          const armed = arm === f.path, revBusy = gbusy === `rev:${f.path}`, cmN = comments.filter((c) => c.file === f.path).length
                          return (
                            <div key={f.path} role="button" tabIndex={0} className={`f-df${file === f.path ? ' on' : ''}`}
                              onClick={() => void loadDiff(f.path)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), void loadDiff(f.path))}>
                              <span className="f-cwd f-tr f-g" title={f.path}>{f.path}</span>
                              {cmN > 0 && <span className="f-tag f-ac">{tr('inn', { n: cmN })}</span>}
                              <span className="f-r f-cwd">{f.added > 0 && <span className="f-ok">+{f.added}</span>}{f.removed > 0 && <span className="f-er">-{f.removed}</span>}</span>
                              <Btn icon xs title={tr('cp')} onClick={(ev) => { ev.stopPropagation(); void cpText(f.path).then(() => { up({ cp: f.path }); store?.toast?.(tr('cpd'), 'info'); setTimeout(() => up({ cp: '' }), 1400) }).catch(() => store?.toast?.(tr('cpE'), 'err')) }}><Glyph name={cp === f.path ? 'check' : 'copy'} size={11} /></Btn>
                              {!isRO && (armed
                                ? <button type="button" className="f-cbtn" disabled={!!gbusy} onClick={(ev) => { ev.stopPropagation(); void doRevert(f.path) }}>{revBusy ? tr('bs') : tr('ok')}</button>
                                : <Btn icon xs title={tr('irt')} disabled={!!gbusy} onClick={(ev) => { ev.stopPropagation(); setArm('arm', f.path, 3500) }}><Glyph name="undo" size={11} /></Btn>)}
                            </div>
                          )
                        })}
                      </div>

                      <div ref={paRef} className={`f-pa${dView === 'split' ? ' f-pa--sp' : ''}`} role="region" aria-label="Diff">
                        {loading ? <div className="f-pa-em f-m">{tr('ld')}</div>
                          : !rows.length ? <div className="f-pa-em f-m">{tr('inp')}</div>
                            : dView === 'split' ? splitRows.map((sr, i) => {
                              if (sr.kind === 'full') return <div key={i} className={`f-dl f-dl--${sr.row.k}`}><span className="f-dc">{sr.row.t || ' '}</span></div>
                              const l = sr.left, r = sr.right, lN = l ? Number(l.o) : 0, rN = r ? Number(r.n) : 0, lHl = Boolean(hlLine && lN === hlLine), rHl = Boolean(hlLine && rN === hlLine)
                              return (
                                <div key={i} className="f-sp-g">
                                  <div className="f-sp" data-hl={lHl || rHl ? '1' : undefined}>
                                    <div className={`f-spc${l ? ` f-dl--${l.k}` : ' f-spc--pad'}${lHl ? ' f-dl--hl' : ''}`}>
                                      <button type="button" className="f-ln f-ln--btn" disabled={isRO || !lN} title={lN ? tr('iac') : undefined} onClick={() => openComment(l, 'old')}>{l?.o || ''}</button>
                                      <span className="f-dc">{l ? <CodeLine row={l} lang={lang} /> : ' '}</span>
                                    </div>
                                    <div className={`f-spc${r ? ` f-dl--${r.k}` : ' f-spc--pad'}${rHl ? ' f-dl--hl' : ''}`}>
                                      <button type="button" className="f-ln f-ln--btn" disabled={isRO || !rN} title={rN ? tr('iac') : undefined} onClick={() => openComment(r, 'new')}>{r?.n || ''}</button>
                                      <span className="f-dc">{r ? <CodeLine row={r} lang={lang} /> : ' '}</span>
                                    </div>
                                  </div>
                                  {renderInlineCm(lN, 'old')}{renderInlineCm(rN, 'new')}
                                </div>
                              )
                            }) : rows.map((r, i) => {
                              const side = r.k === 'del' ? 'old' : 'new', ln = Number(side === 'old' ? r.o : r.n) || 0, canCm = !isRO && (r.k === 'add' || r.k === 'del' || r.k === 'ctx') && ln > 0
                              const isHl = Boolean(hlLine && ((r.n && Number(r.n) === hlLine) || (r.o && Number(r.o) === hlLine)))
                              return (
                                <div key={i} className="f-sp-g">
                                  <div className={`f-dl f-dl--${r.k}${isHl ? ' f-dl--hl' : ''}`} data-hl={isHl ? '1' : undefined}>
                                    <button type="button" className="f-ln f-ln--btn" disabled={!canCm} title={canCm ? tr('iac') : undefined} onClick={() => openComment(r, side)}>{r.o}</button>
                                    <button type="button" className="f-ln f-ln--btn" disabled={!canCm} title={canCm ? tr('iac') : undefined} onClick={() => openComment(r, side)}>{r.n}</button>
                                    <span className="f-dc"><CodeLine row={r} lang={lang} /></span>
                                  </div>
                                  {ln > 0 && renderInlineCm(ln, side)}
                                </div>
                              )
                            })}
                      </div>

                      {comments.length > 0 && (
                        <div className="f-cm-bar" role="region" aria-label={tr('ims', { n: comments.length })}>
                          <span className="f-r f-tr"><Glyph name="comment" size={12} /><strong>{tr('ims', { n: comments.length })}</strong></span>
                          <div className="f-r">
                            <Btn disabled={cmBusy} onClick={() => up({ comments: [], cmDraft: null })}>{tr('cr')}</Btn>
                            <Btn pri disabled={isRO || cmBusy} onClick={() => void sendComments()}>{cmBusy ? tr('bs') : tr('sn')}</Btn>
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  {isGit && (!isRO ? (
                    <div className="f-gfoot">
                      {dirty && <form className="f-cmit" onSubmit={(e) => void doCommit(e)}><Field cls="sm f-g" ph={tr('icp2')} v={cmsg} set={(v) => up({ cmsg: v })} disabled={!!gbusy} /><Btn pri type="submit" disabled={!!gbusy || !cmsg.trim()}>{gbusy === 'commit' ? tr('bs') : tr('icb')}</Btn></form>}
                      <div className="f-gacts">
                        {armAct === 'push' ? <Btn warn disabled={!!gbusy} onClick={() => void doPush()}><Glyph name="push" size={11} />{tr('okX', { x: 'Push' })}</Btn> : <Btn disabled={!!gbusy} onClick={() => setArm('armAct', 'push')}><Glyph name="push" size={11} />{gbusy === 'push' ? tr('bs') : 'Push'}</Btn>}
                        {armAct === 'pr' ? <Btn pri disabled={!!gbusy} onClick={() => void doPr()}><Glyph name="pr" size={11} />{tr('okX', { x: 'PR' })}</Btn> : <Btn disabled={!!gbusy} onClick={() => setArm('armAct', 'pr')}><Glyph name="pr" size={11} />{gbusy === 'pr' ? tr('bs') : (dirty ? tr('ipa') : tr('ipb'))}</Btn>}
                      </div>
                    </div>
                  ) : <div className="f-gfoot"><div className="f-m">{tr('igr')}</div></div>)}
                </>
              )
        ) : mode === 'judge' ? (
          <div className="f-c f-g f-ovh">
            <div className="f-jctrl">
              <div className="f-r f-btw f-w">
                <span className="f-m">{tr('ijt')}</span>
                <div className="f-r">
                  <Pill on={jIncVer} disabled={jBusy} onClick={() => up({ jIncVer: !jIncVer })}>{tr('rvb')}</Pill>
                  <Btn pri disabled={isRO || jBusy} onClick={() => void doRunJudge()}><Glyph name="shield" size={12} />{jBusy ? tr('bs') : tr('ijr')}</Btn>
                </div>
              </div>
              <Pills value={jPreset} disabled={jBusy} onChange={(v) => up({ jPreset: v })} items={[['auto', tr('ija')], ...installedPresets.map((p) => [p.id, p.label])]} />
            </div>
            <Ban err={jErr} />
            <div className="f-sc f-c">
              {jLoad && !curReview ? <Empty s={tr('ld')} />
                : !curReview ? <Empty t={tr('ije')} s={tr('ijs')} />
                  : (
                    <>
                      {jList.length > 1 && <div className="f-ps sm">{jList.slice(0, 6).map((rev, idx) => <Pill key={rev.id} on={curReview.id === rev.id} onClick={() => up({ jSel: rev.id })}>#{jList.length - idx} {rev.judgeLabel || rev.judgePresetId} · {formatRelativeTime(rev.createdAt, loc)}</Pill>)}</div>}
                      <div className="f-jhead">
                        <div className="f-r f-btw f-w">
                          <div className="f-r"><span className={`f-pill f-pill--${vMeta[0]}`}>{vMeta[1]}</span><strong>{curReview.judgeLabel || curReview.judgePresetId}</strong>{curReview.durationMs > 0 && <span className="f-m">{(curReview.durationMs / 1000).toFixed(1)}s</span>}</div>
                          <div className="f-r">{curReview.diffTruncated && <span className="f-tag">{tr('itr')}</span>}{curReview.parseError && <span className="f-tag f-wn">{tr('iun')}</span>}</div>
                        </div>
                        {curReview.summary && <div className="f-jsum">{curReview.summary}</div>}
                        <div className="f-r f-btw f-w">
                          <div className="f-r"><span className="f-tag f-er">{tr('icc')} {curReview.findingCounts?.critical ?? 0}</span><span className="f-tag f-wn">{tr('wn')} {curReview.findingCounts?.warning ?? 0}</span><span className="f-tag">{tr('icn')} {curReview.findingCounts?.nit ?? 0}</span></div>
                          {!isRO && curReview.findings?.length > 1 && <Btn disabled={!!jFix} onClick={() => void sendJudgeFix(curReview.findings, 'all')}>{jFix === 'all' ? tr('bs') : tr('ifa')}</Btn>}
                        </div>
                      </div>
                      {!curReview.findings?.length ? <Empty t={tr('inc')} s={tr('ins')} /> : SEV_META.map(([sev, titleK, chipK, cls]) => {
                        const group = curReview.findings.filter((f) => (f.severity === 'critical' || f.severity === 'warning' || f.severity === 'nit' ? f.severity : 'nit') === sev)
                        if (!group.length) return null
                        return (
                          <div key={sev} className="f-c">
                            <div className="f-jg">{tr(titleK)} ({group.length})</div>
                            {group.map((f, idx) => {
                              const fid = f.id || `${sev}-${idx}`
                              return (
                                <div key={fid} className={`f-jcard f-jcard--${sev}`}>
                                  <div className="f-r f-btw f-w">
                                    <div className="f-r f-hd-l"><span className={`f-pill${cls ? ` f-pill--${cls}` : ''}`}>{tr(chipK)}</span><strong className="f-tr" title={f.title}>{f.title}</strong></div>
                                    {!isRO && <Btn disabled={!!jFix} onClick={() => void sendJudgeFix([f], fid)}>{jFix === fid ? tr('bs') : tr('ifx')}</Btn>}
                                  </div>
                                  {f.file && <button type="button" className="f-jlink" onClick={() => { store?.focusDiffFile?.(uid, f.file, f.line); onSwitchMode('diff') }}><Glyph name="diff" size={11} /><span className="f-tr">{f.file}{f.line ? `:${f.line}` : ''}</span></button>}
                                  {f.detail && <div className="f-jdet">{f.detail}</div>}
                                  {f.suggestedFix && <pre className="f-jfix">{f.suggestedFix}</pre>}
                                </div>
                              )
                            })}
                          </div>
                        )
                      })}
                    </>
                  )}
            </div>
          </div>
        ) : mode === 'timeline' ? (
          <div className="f-c f-g f-ovh">
            {agent?.remote ? <Empty t={tr('ist')} s={tr('iss')} /> : (
              <>
                <form className="f-r" onSubmit={(e) => void doCaptureCp(e)}>
                  <Field cls="sm f-g" ph={tr('ikp')} v={cpLabel} set={(v) => up({ cpLabel: v })} disabled={isRO || !!cpBusy} />
                  <Btn pri type="submit" disabled={isRO || !!cpBusy}><Glyph name="history" size={12} />{cpBusy === 'cap' ? tr('bs') : tr('ikv')}</Btn>
                </form>
                <Ban err={cpErr} />
                <div className="f-sc f-tl-list">
                  {cpLoad && !sortedCps.length ? <Empty s={tr('ld')} />
                    : !sortedCps.length ? <Empty t={tr('ike')} s={tr('iks')} />
                      : sortedCps.map((item) => {
                        const armed = armRw === item.id, busy = cpBusy === item.id
                        return (
                          <div key={item.id} className="f-tl-it">
                            <div className="f-r f-btw">
                              <div className="f-r f-hd-l">
                                <span className="f-tag">#{item.seq}</span>
                                <span className={`f-pill${item.trigger === 'pre-rewind' ? ' f-pill--warn' : item.trigger === 'manual' ? ' f-pill--pro' : ''}`}>{CP_TRIG[item.trigger] ? tr(CP_TRIG[item.trigger]) : item.trigger}</span>
                                <span className="f-m">{formatRelativeTime(item.createdAt, loc)}</span>
                              </div>
                              {!isRO && (armed ? <Btn warn disabled={!!cpBusy} onClick={() => void doRewind(item)}><Glyph name="undo" size={11} />{busy ? tr('bs') : tr('okX', { x: tr('rw') })}</Btn> : <Btn disabled={!!cpBusy} onClick={() => setArm('armRw', item.id)}><Glyph name="undo" size={11} />{tr('rw')}</Btn>)}
                            </div>
                            <div className="f-r f-btw f-w">
                              <span className="f-tr">{item.label || item.branch || tr('ikv')}</span>
                              <span className="f-r f-cwd">
                                {item.filesChanged > 0 && <span className="f-m">{tr('fl', { n: item.filesChanged })}</span>}
                                {item.added > 0 && <span className="f-ok">+{item.added}</span>}{item.removed > 0 && <span className="f-er">-{item.removed}</span>}
                                {item.treeOid && <span className="f-tag">{String(item.treeOid).slice(0, 7)}</span>}
                              </span>
                            </div>
                          </div>
                        )
                      })}
                </div>
              </>
            )}
          </div>
        ) : (
          <><AnsiScreen text={frame?.screen || ''} locale={loc} />{frame?.truncated && <div className="f-m">{tr('wtu')}</div>}</>
        )}
      </div>
    </aside>
  )
}
