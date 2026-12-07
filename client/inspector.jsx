/** On-demand right slide-out Inspector Drawer (0 DOM when closed), dual-gutter Diff & Commit, + ANSI SGR renderer. */
import { useEffect, useMemo, useRef } from 'react'
import { Btn, cpText, Empty, errText, Field, Glyph, PrBadge, Tabs, useObj } from './icons.jsx'

const C16 = ['#6b7280', '#e5534b', '#2da44e', '#d29922', '#3b82f6', '#a371f7', '#2bc4cc', '#9ca3af', '#8b949e', '#ff7b72', '#3fb950', '#e3b341', '#58a6ff', '#bc8cff', '#56d4dd', '#e5e7eb']
const c256 = (n) => n < 16 ? C16[n] : n >= 232 ? `rgb(${8 + (n - 232) * 10},${8 + (n - 232) * 10},${8 + (n - 232) * 10})` : ((i, v) => `rgb(${v(Math.floor(i / 36))},${v(Math.floor((i % 36) / 6))},${v(i % 6)})`)(n - 16, (x) => (x ? 55 + x * 40 : 0))
// eslint-disable-next-line no-control-regex
const TOK = /\x1b\[([0-9;]*)m|\x1b\[[0-?]*[ -/]*[@-ln-z~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g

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

export const AnsiScreen = ({ text }) => {
  const segs = useMemo(() => parseAnsiSegments(text), [text])
  return text ? <pre className="f-an">{segs.map((s, i) => (s.style ? <span key={i} style={s.style}>{s.text}</span> : s.text))}</pre> : <Empty s="等待终端输出…" />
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

export function InspectorDrawer({ mode, uid, agent, frame, sdk, store, isRO, onSwitchMode, onClose, onFocusOrAttach }) {
  const [st, up] = useObj({ diff: null, loading: false, file: '', cp: '', arm: '', armAct: '', cmsg: '', gbusy: '' })
  const armRef = useRef(null), armActRef = useRef(null)

  const load = async (target = '') => {
    if (!uid) return
    up({ loading: true })
    try {
      let r = await sdk.getHerdrDiff({ uid, file: target }), file = target
      if (!target && r?.files?.[0]?.path) { file = r.files[0].path; r = await sdk.getHerdrDiff({ uid, file }) }
      up({ diff: r, file, loading: false })
    } catch (e) { up({ diff: { files: [], patch: '', transportError: errText(e) }, loading: false }) }
  }
  useEffect(() => {
    clearTimeout(armRef.current); clearTimeout(armActRef.current)
    up({ diff: null, loading: false, file: '', cp: '', arm: '', armAct: '', cmsg: '', gbusy: '' })
    if (mode === 'diff' && uid) void load('')
    return () => { clearTimeout(armRef.current); clearTimeout(armActRef.current) }
  }, [mode, uid])

  const { diff, loading, file, cp, arm, armAct, cmsg, gbusy } = st
  const rows = useMemo(() => parseDiffRows(diff?.patch), [diff?.patch])
  if (!mode || !uid) return null

  const files = diff?.files || [], dirty = files.length > 0
  const pr = diff?.pr || frame?.diffSummary?.pr || agent?.pr || null
  const branch = diff?.branch || frame?.diffSummary?.branch || agent?.worktree?.branch || ''
  const isGit = Boolean(diff && !diff.transportError && (branch || dirty || pr || diff.clean === true))

  const armRevert = (path) => {
    clearTimeout(armRef.current)
    up({ arm: path })
    armRef.current = setTimeout(() => up({ arm: '' }), 3500)
  }
  const armGit = (kind) => {
    clearTimeout(armActRef.current)
    up({ armAct: kind })
    armActRef.current = setTimeout(() => up({ armAct: '' }), 4000)
  }
  const doRevert = async (path) => {
    if (isRO || gbusy) return
    clearTimeout(armRef.current)
    up({ arm: '', gbusy: `rev:${path}` })
    try {
      const r = await sdk.gitAction({ uid, action: 'revert-file', file: path, confirmed: true })
      const nextFiles = r?.diff?.files || []
      const nextFile = nextFiles.some((x) => x.path === file) ? file : (nextFiles[0]?.path || '')
      up({ gbusy: '' })
      if (!nextFiles.length && r?.diff) up({ diff: r.diff, file: '' })
      else await load(nextFile)
      void store?.refreshFrame?.(uid); void store?.refreshRuns?.()
      store?.toast?.(`已还原 ${path.split('/').pop() || path}`, 'ok')
    } catch (e) { up({ gbusy: '' }); store?.toast?.(errText(e), 'err') }
  }
  const doCommit = async (e) => {
    e.preventDefault()
    const message = cmsg.trim(), n = files.length
    if (isRO || gbusy || !message || !n) return
    up({ gbusy: 'commit' })
    try {
      const r = await sdk.gitAction({ uid, action: 'commit', message })
      const sha = r?.result?.hash || r?.result?.shortHash || r?.result?.commit || ''
      up({ cmsg: '', gbusy: '', ...(r?.diff ? { diff: r.diff, file: r.diff.files?.[0]?.path || '' } : {}) })
      if (!r?.diff) await load('')
      void store?.refreshFrame?.(uid); void store?.refreshRuns?.()
      store?.toast?.(`已提交 ${n} 个文件${sha ? ` (${String(sha).slice(0, 7)})` : ''}`, 'ok')
    } catch (e2) { up({ gbusy: '' }); store?.toast?.(errText(e2), 'err') }
  }
  const doPush = async () => {
    if (isRO || gbusy) return
    clearTimeout(armActRef.current)
    up({ armAct: '', gbusy: 'push' })
    try {
      const r = await sdk.gitAction({ uid, action: 'push', confirmed: true })
      up({ gbusy: '', ...(r?.diff ? { diff: r.diff } : {}) })
      void store?.refreshFrame?.(uid); void store?.refreshRuns?.()
      store?.toast?.(`已推送至 ${r?.result?.branch || branch || '远端'}`, 'ok')
    } catch (e) { up({ gbusy: '' }); store?.toast?.(errText(e), 'err') }
  }
  const doPr = async () => {
    if (isRO || gbusy) return
    clearTimeout(armActRef.current)
    const msg = cmsg.trim(), action = dirty ? 'commit-push-pr' : 'create-pr', commitMsg = msg || (dirty ? `chore(${branch || 'fleet'}): update ${files.length} file${files.length > 1 ? 's' : ''}` : '')
    up({ armAct: '', gbusy: 'pr' })
    try {
      const r = await sdk.gitAction({ uid, action, confirmed: true, ...(dirty ? { message: commitMsg } : {}), ...(msg ? { title: msg } : {}) })
      const nextPr = r?.result?.pr || r?.diff?.pr || null
      const nextDiff = r?.diff || (diff ? { ...diff, ...(nextPr ? { pr: nextPr } : {}) } : null)
      up({ ...(dirty ? { cmsg: '' } : {}), gbusy: '', ...(nextDiff ? { diff: nextDiff, file: nextDiff.files?.[0]?.path || '' } : {}) })
      if (!r?.diff && dirty) await load('')
      void store?.refreshFrame?.(uid); void store?.refreshRuns?.()
      const prAct = nextPr?.url ? { label: '打开 PR', run: () => globalThis.window?.open?.(nextPr.url, '_blank', 'noopener,noreferrer') } : null
      const txt = nextPr?.number ? `${r?.result?.created === false ? '已同步' : '已创建'} PR #${nextPr.number}` : (dirty ? '已提交并创建 PR' : '已创建 PR')
      store?.toast?.(txt, 'ok', prAct)
    } catch (e) { up({ gbusy: '' }); store?.toast?.(errText(e), 'err') }
  }

  return (
    <aside className="f-insp" aria-label="审阅抽屉">
      <div className="f-bar">
        <Tabs value={mode} onChange={onSwitchMode} items={[['diff', `Diff${files.length ? ` (${files.length})` : ''}`], ['terminal', '终端']]} />
        <div className="f-r">
          {mode === 'diff' ? <Btn icon title="刷新" disabled={loading} onClick={() => void load(file)}><Glyph name="refresh" size={13} /></Btn> : <Btn onClick={() => void onFocusOrAttach?.()}>{agent?.remote ? '复制 attach' : 'Herdr 聚焦'}</Btn>}
          <Btn icon aria-label="关闭抽屉" onClick={onClose}><Glyph name="close" size={14} /></Btn>
        </div>
      </div>
      <div className="f-c f-g f-p2 f-ovh">
        {mode === 'diff' ? (
          loading && !diff ? <Empty s="读取 Diff…" />
            : diff?.transportError ? <Empty t="无法读取 Diff" s={diff.transportError} />
              : (
                <>
                  {(branch || pr || dirty) && (
                    <div className="f-r f-btw">
                      <span className="f-tr f-m">{dirty ? `${files.length} 个变更文件${diff.stagedOnly ? ' · 暂存' : ''}` : '工作区干净'}</span>
                      <div className="f-r f-hd-r">
                        <PrBadge pr={pr} />
                        {branch && <span className="f-tag f-br" title={branch}>{branch}</span>}
                      </div>
                    </div>
                  )}
                  {!dirty ? <Empty t="工作区干净" s="当前工作区暂无未提交变更" /> : (
                    <>
                      <div className="f-dfs">
                        {files.map((f) => {
                          const armed = arm === f.path, revBusy = gbusy === `rev:${f.path}`
                          return (
                            <div key={f.path} role="button" tabIndex={0} className={`f-df${file === f.path ? ' on' : ''}`}
                              onClick={() => void load(f.path)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), void load(f.path))}>
                              <span className="f-cwd f-tr f-g" title={f.path}>{f.path}</span>
                              <span className="f-r f-cwd">{f.added > 0 && <span className="f-ok">+{f.added}</span>}{f.removed > 0 && <span className="f-er">-{f.removed}</span>}</span>
                              <Btn icon xs title="复制路径" onClick={(ev) => { ev.stopPropagation(); void cpText(f.path).then(() => { up({ cp: f.path }); store?.toast?.('已复制文件路径', 'info'); setTimeout(() => up({ cp: '' }), 1400) }).catch(() => store?.toast?.('剪贴板写入失败', 'err')) }}>
                                <Glyph name={cp === f.path ? 'check' : 'copy'} size={11} />
                              </Btn>
                              {!isRO && (armed
                                ? <button type="button" className="f-cbtn" disabled={!!gbusy} onClick={(ev) => { ev.stopPropagation(); void doRevert(f.path) }}>{revBusy ? '还原中' : '确认还原'}</button>
                                : <Btn icon xs title="还原文件变更" disabled={!!gbusy} onClick={(ev) => { ev.stopPropagation(); armRevert(f.path) }}><Glyph name="undo" size={11} /></Btn>)}
                            </div>
                          )
                        })}
                      </div>
                      <div className="f-pa" role="region" aria-label="代码差异">
                        {loading ? <div className="f-pa-em f-m">加载补丁…</div>
                          : !rows.length ? <div className="f-pa-em f-m">无文本差异</div>
                            : rows.map((r, i) => (
                              <div key={i} className={`f-dl f-dl--${r.k}`}>
                                <span className="f-ln">{r.o}</span>
                                <span className="f-ln">{r.n}</span>
                                <span className="f-dc">{r.t || ' '}</span>
                              </div>
                            ))}
                      </div>
                    </>
                  )}
                  {isGit && (!isRO ? (
                    <div className="f-gfoot">
                      {dirty && (
                        <form className="f-cmit" onSubmit={(e) => void doCommit(e)}>
                          <Field cls="sm f-g" ph="输入提交信息…" v={cmsg} set={(v) => up({ cmsg: v })} disabled={!!gbusy} />
                          <Btn pri type="submit" disabled={!!gbusy || !cmsg.trim()}>{gbusy === 'commit' ? '提交中…' : '提交'}</Btn>
                        </form>
                      )}
                      <div className="f-gacts">
                        {armAct === 'push'
                          ? <Btn warn disabled={!!gbusy} onClick={() => void doPush()}><Glyph name="push" size={11} />确认推送？</Btn>
                          : <Btn disabled={!!gbusy} onClick={() => armGit('push')}><Glyph name="push" size={11} />{gbusy === 'push' ? '推送中…' : 'Push'}</Btn>}
                        {armAct === 'pr'
                          ? <Btn pri disabled={!!gbusy} onClick={() => void doPr()}><Glyph name="pr" size={11} />确认建 PR？</Btn>
                          : <Btn disabled={!!gbusy} onClick={() => armGit('pr')}><Glyph name="pr" size={11} />{gbusy === 'pr' ? '处理中…' : (dirty ? '一键提交并建 PR' : '创建 PR')}</Btn>}
                      </div>
                    </div>
                  ) : <div className="f-gfoot"><div className="f-m">只读策略下已禁用提交、推送与建 PR</div></div>)}
                </>
              )
        ) : (
          <><AnsiScreen text={frame?.screen || ''} />{frame?.truncated && <div className="f-m">仅可见屏 · 完整滚动请聚焦 Herdr</div>}</>
        )}
      </div>
    </aside>
  )
}
