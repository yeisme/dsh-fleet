/** On-demand right slide-out Inspector Drawer (0 DOM when closed) + pure-JS ANSI SGR renderer. */
import { useEffect, useMemo } from 'react'
import { Btn, cpText, Empty, errText, Glyph, Tabs, useObj } from './icons.jsx'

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

export function InspectorDrawer({ mode, uid, agent, frame, sdk, onSwitchMode, onClose, onFocusOrAttach }) {
  const [st, up] = useObj({ diff: null, loading: false, file: '', cp: '' })
  const load = async (target = '') => {
    if (!uid) return
    up({ loading: true })
    try {
      let r = await sdk.getHerdrDiff({ uid, file: target }), file = target
      if (!target && r?.files?.[0]?.path) { file = r.files[0].path; r = await sdk.getHerdrDiff({ uid, file }) }
      up({ diff: r, file, loading: false })
    } catch (e) { up({ diff: { files: [], patch: '', transportError: errText(e) }, loading: false }) }
  }
  useEffect(() => { up({ diff: null, loading: false, file: '', cp: '' }); if (mode === 'diff' && uid) void load('') }, [mode, uid])
  const { diff, loading, file, cp } = st, lines = useMemo(() => (diff?.patch ? diff.patch.split('\n') : []), [diff?.patch])
  if (!mode || !uid) return null

  return (
    <aside className="f-insp" aria-label="审阅抽屉">
      <div className="f-bar">
        <Tabs value={mode} onChange={onSwitchMode} items={[['diff', `Diff${diff?.files?.length ? ` (${diff.files.length})` : ''}`], ['terminal', '终端']]} />
        <div className="f-r">
          {mode === 'diff' ? <Btn icon title="刷新" disabled={loading} onClick={() => void load(file)}><Glyph name="refresh" size={13} /></Btn> : <Btn onClick={() => void onFocusOrAttach?.()}>{agent?.remote ? '复制 attach' : 'Herdr 聚焦'}</Btn>}
          <Btn icon aria-label="关闭抽屉" onClick={onClose}><Glyph name="close" size={14} /></Btn>
        </div>
      </div>
      <div className="f-c f-g f-p2 f-ovh">
        {mode === 'diff' ? (
          loading && !diff ? <Empty s="读取 Diff…" />
            : diff?.transportError ? <Empty t="无法读取 Diff" s={diff.transportError} />
              : !diff?.files?.length ? (
                <>
                  {diff?.branch && <div className="f-r f-btw"><span className="f-m">分支</span><span className="f-tag">{diff.branch}</span></div>}
                  <Empty t="工作区干净" s="当前工作区暂无未提交变更" />
                </>
              ) : (
                <>
                  <div className="f-r f-btw">
                    <span className="f-tr f-m">{diff.files.length} 个变更文件{diff.stagedOnly ? ' · 暂存' : ''}</span>
                    {diff.branch && <span className="f-tag">{diff.branch}</span>}
                  </div>
                  <div className="f-dfs">
                    {diff.files.map((f) => (
                      <div key={f.path} role="button" tabIndex={0} className={`f-df${file === f.path ? ' on' : ''}`}
                        onClick={() => void load(f.path)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), void load(f.path))}>
                        <span className="f-cwd f-tr f-g" title={f.path}>{f.path}</span>
                        <span className="f-r f-cwd">{f.added > 0 && <span className="f-ok">+{f.added}</span>}{f.removed > 0 && <span className="f-er">-{f.removed}</span>}</span>
                        <Btn icon xs title="复制路径" onClick={(ev) => { ev.stopPropagation(); void cpText(f.path).then(() => { up({ cp: f.path }); setTimeout(() => up({ cp: '' }), 1400) }).catch(() => {}) }}>
                          <Glyph name={cp === f.path ? 'check' : 'copy'} size={11} />
                        </Btn>
                      </div>
                    ))}
                  </div>
                  <pre className="f-pa">{loading ? '加载补丁…' : !lines.length ? '无文本差异' : lines.map((l, i) => <div key={i} className={l[0] === '+' && !l.startsWith('+++') ? 'f-da' : l[0] === '-' && !l.startsWith('---') ? 'f-dd' : l.startsWith('@@') ? 'f-dh' : ''}>{l || ' '}</div>)}</pre>
                </>
              )
        ) : (
          <><AnsiScreen text={frame?.screen || ''} />{frame?.truncated && <div className="f-m">仅可见屏 · 完整滚动请聚焦 Herdr</div>}</>
        )}
      </div>
    </aside>
  )
}
