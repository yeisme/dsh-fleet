/** Unified Cmd+K Command Palette (`shell.overlay`, 0 DOM when closed, Esc closes). */
import { useEffect, useMemo, useRef, useState } from 'react'
import { classifyAgent, sortAgents } from '../shared/attention.js'
import { Ban, Btn, Card, cleanAgentTitle, cpText, Dot, DshMarkdown, Empty, ensureStyles, errText, Field, formatRelativeTime, Glyph, IconEngine, MRow, Pill, Pills, Tabs, useObj } from './icons.jsx'
import { parseArgv, RUN_TEMPLATES } from './runs-view.jsx'
import { useFleetStore } from './store.js'

const TABS = [['jump', '快速跳转'], ['import', '导入历史'], ['handoff', '交接分叉'], ['create', '新建 Agent'], ['settings', '设置']]
const ENGS = [['all', '全部'], ['agy', 'AGY'], ['claude', 'Claude'], ['codex', 'Codex']]
const KINDS = [['agy', 'AGY'], ['claude', 'Claude'], ['codex', 'Codex'], ['pi', 'Pi'], ['opencode', 'OpenCode'], ['shell', 'Shell']]
const POLS = [['read-only', '只读观察', '仅查看，禁止写入'], ['dsh-only', '仅限 DSH', '仅允许 DSH 界面交互'], ['all', '全部放行', '允许界面与扩展控制']]
const VIEWS = [['import', 'dsh', '导入历史对话', '导入'], ['handoff', 'agy', '交接与分叉', '交接'], ['create', 'codex', '新建 Agent / Worktree', '新建'], ['settings', 'custom', '设置与集成自检', '设置']]
const dl = (n, t, m = 'text/markdown') => { const u = URL.createObjectURL(new Blob([t], { type: `${m};charset=utf-8` })), a = Object.assign(document.createElement('a'), { href: u, download: n }); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 999) }
const SRow = ({ t, sub, mono, right }) => <div className="f-sr"><div className="f-c"><strong className="f-tr">{t}</strong><span className={`${mono ? 'f-cwd' : 'f-m'} f-tr`}>{sub}</span></div>{right}</div>
const upsertArr = (arr, item) => [...arr.filter((x) => x.id !== item.id), item]
const openB = (r, store, getWs, msg) => {
  if (!r?.binding) return
  const sid = r.binding.sessionId
  store.upsertBinding(r.binding); store.closePalette(); getWs?.()?.openSession?.(sid)
  if (msg) store.toast(msg, 'ok', { label: '打开会话', run: () => getWs?.()?.openSession?.(sid) })
}
const runBusy = (up, store) => async (k, fn) => { up({ busy: k, err: '' }); try { return await fn() } catch (e) { const m = errText(e); up({ err: m }); store?.toast?.(m, 'err') } finally { up({ busy: '' }) } }

function TriForm({ ph, busy, onAdd }) {
  const [v, setV] = useState(['', '', '']), set = (i) => (x) => setV((a) => a.map((c, j) => (j === i ? x : c)))
  return (
    <form className="f-g3" onSubmit={(e) => { e.preventDefault(); if (v[1].trim()) { onAdd(v); setV(['', '', '']) } }}>
      <Field ph={ph[0]} v={v[0]} set={set(0)} /><Field ph={ph[1]} required v={v[1]} set={set(1)} />
      <div className="f-r"><Field cls="f-g" ph={ph[2]} v={v[2]} set={set(2)} /><Btn pri type="submit" disabled={busy}>添加</Btn></div>
    </form>
  )
}

function JumpView({ store, snap, getLayout }) {
  const [q, setQ] = useState(''), [idx, setIdx] = useState(0), sid = snap.palette.sessionId
  const items = useMemo(() => {
    const go = () => { store.closePalette(); getLayout?.()?.selectPanel?.('fleet') }
    const out = [
      ...snap.runs.filter((r) => !r.archived).map((r) => ({ id: `r:${r.id}`, g: '并行编排', f: 'agy', dot: r.summary?.needsYou > 0 ? 'needs-you' : r.summary?.running > 0 ? 'running' : 'idle', t: r.title || '未命名编排', m: `${r.summary?.done ?? 0}/${r.summary?.total ?? (r.lanes?.length || 0)} 泳道`, run: () => { store.selectRun(r.id); store.setWbMode('runs'); go() } })),
      ...sortAgents(snap.agents, snap.seenMap).map((a) => ({ id: `a:${a.uid}`, g: '外部 Agent', f: a.family, dot: classifyAgent(a, snap.seenMap), t: cleanAgentTitle(a), m: a.remote ? a.machineLabel : (a.workspaceName || 'Herdr'), run: () => { store.watchAgent(a.uid); store.setWbMode('threads'); go() } })),
    ]
    if (sid) {
      const sw = (id, lbl, o) => () => { store.closePalette(); void store.switchEngine(sid, id, o).then(() => store.toast(`已切换至 ${lbl}`, 'ok')).catch((e) => store.toast(errText(e), 'err')) }
      out.push({ id: 'e:dsh', g: '切换引擎', f: 'dsh', t: '切到 DSH 原生', m: '0ms', run: sw('dsh-native', 'DSH 原生') })
      snap.presets.filter((x) => x.installed).forEach((p) => out.push({ id: `e:${p.id}`, g: '切换引擎', f: p.family, t: `切到 ${p.label}`, m: p.warmReady ? '热池' : 'ACP', warm: !!p.warmReady, run: sw(p.id, p.label, { preset: p }) }))
    }
    out.push(
      { id: 'v:wb', g: '快捷操作', f: 'shell', t: '外部 Agent 工作台', m: '工作台', run: go },
      { id: 'v:par', g: '快捷操作', f: 'agy', t: '启动多路并行编排', m: '编排', run: () => store.openPalette({ view: 'create', createMode: 'parallel' }) },
      { id: 'v:arena', g: '快捷操作', f: 'claude', t: '启动 Best-of-N Arena 竞技', m: 'Arena', run: () => store.openPalette({ view: 'create', createMode: 'arena' }) },
      ...VIEWS.map(([v, f, t, m]) => ({ id: `v:${v}`, g: '快捷操作', f, t, m, run: () => store.setPaletteView(v) })),
    )
    const term = q.trim().toLowerCase()
    return term ? out.filter((x) => `${x.t} ${x.m} ${x.g}`.toLowerCase().includes(term)) : out
  }, [snap.runs, snap.agents, snap.seenMap, snap.presets, sid, q])

  useEffect(() => setIdx(0), [q])
  return (
    <div className="f-c f-g f-ovh">
      <div className="f-bar"><Glyph name="search" size={14} />
        <input className="f-srch" autoFocus placeholder="跳转 Agent、切引擎或操作…" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'ArrowDown' ? (e.preventDefault(), setIdx((i) => Math.min(items.length - 1, i + 1))) : e.key === 'ArrowUp' ? (e.preventDefault(), setIdx((i) => Math.max(0, i - 1))) : e.key === 'Enter' && items[idx] && (e.preventDefault(), items[idx].run())} />
      </div>
      <div className="f-sc f-p1" role="listbox">
        {!items.length ? <Empty s="无匹配项" /> : items.map((it, i) => (
          <div key={it.id} className="f-c">
            {(i === 0 || items[i - 1].g !== it.g) && <div className="f-jg">{it.g}</div>}
            <MRow role="option" aria-selected={i === idx} on={i === idx} onMouseEnter={() => setIdx(i)} onClick={it.run}>
              {it.dot && <Dot s={it.dot} />}<IconEngine family={it.f} size={13} /><span className="f-tr f-g">{it.t}</span>
              {it.warm ? <span className="f-warm"><i className="f-wdot" />热池</span> : <span className="f-m">{it.m}</span>}
            </MRow>
          </div>
        ))}
      </div>
      <div className="f-pkf"><span className="f-m">↑↓ 选择 · ↵ 执行 · Esc 关闭</span><span className="f-m">{items.length} 项</span></div>
    </div>
  )
}

function ImportView({ store, snap, getUiWorkspace }) {
  const { workspaceId, cwd, query: initQ } = snap.palette, { sdk } = store
  const [st, up] = useObj({ eng: 'all', q: initQ || '', ws: false, items: [], loading: false, sel: null, prev: null, busy: '', err: '' }), fRef = useRef(null)

  const load = async (live = '') => {
    up({ loading: true, err: '' })
    try {
      const r = await sdk.listHistory({ engine: st.eng, q: st.q, cwd: st.ws ? cwd : '', ...(live ? { live } : {}) }), next = r?.items || []
      up({ items: next, loading: false, sel: st.sel && next.some((x) => x.key === st.sel) ? st.sel : next[0]?.key || null })
    } catch (e) { up({ err: errText(e), loading: false }) }
  }
  useEffect(() => { const t = setTimeout(() => void load(), st.q ? 120 : 0); return () => clearTimeout(t) }, [st.eng, st.q, st.ws, cwd])
  useEffect(() => {
    if (!st.sel) return up({ prev: null })
    let dead = false
    sdk.previewHistory(st.sel).then((prev) => !dead && up({ prev })).catch(() => !dead && up({ prev: null }))
    return () => { dead = true }
  }, [st.sel])

  const sel = st.items.find((x) => x.key === st.sel), run = runBusy(up, store)
  const imp = (mode) => sel && void run(mode, async () => openB(await sdk.importHistory({ key: sel.key, mode, workspaceId, cwd: cwd || sel.cwd || '' }), store, getUiWorkspace, mode === 'readonly' ? '已导入只读副本' : '已导入并续聊'))
  const upload = (f) => f && !st.busy && (f.size > 2 * 1024 * 1024 ? (up({ err: '文件超 2 MB' }), store.toast('文件超过 2 MB 上限', 'err')) : void run('up', async () => openB(await sdk.uploadHistory({ filename: f.name, content: await f.text(), mode: 'continue', workspaceId, cwd }), store, getUiWorkspace, `已导入文件 ${f.name}`)))

  return (
    <div className="f-c f-g f-ovh" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); upload(e.dataTransfer?.files?.[0]) }}>
      <div className="f-pkb">
        <Pills items={ENGS} value={st.eng} onChange={(eng) => up({ eng })} />
        <Field cls="f-g" autoFocus type="search" ph="搜索标题、目录或 ID…" v={st.q} set={(q) => up({ q })} />
        {cwd && <Pill on={st.ws} onClick={() => up({ ws: !st.ws })}>当前工作区</Pill>}
        <input ref={fRef} type="file" accept=".json,.md,.jsonl,.txt" className="f-hid" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; upload(f) }} />
        <Btn disabled={!!st.busy} onClick={() => fRef.current?.click?.()}>{st.busy === 'up' ? '导入中…' : '导入文件'}</Btn>
        <Btn icon title="同步 ACP" disabled={st.loading} onClick={() => void load('1')}><Glyph name="refresh" size={13} /></Btn>
      </div>
      <Ban err={st.err} />
      <div className="f-ig">
        <div className="f-sc f-p1" role="listbox">
          {st.loading && !st.items.length ? <Empty s="加载历史…" /> : !st.items.length ? <Empty s="无匹配历史" /> : st.items.map((it) => (
            <button key={it.key} type="button" role="option" aria-selected={it.key === st.sel} className={`f-it${it.key === st.sel ? ' on' : ''}`} onClick={() => up({ sel: it.key })}>
              <div className="f-r"><IconEngine family={it.family} size={13} /><span className="f-itt f-tr">{it.title}</span><span className="f-m">{formatRelativeTime(it.updatedAt)}</span></div>
              <div className="f-is"><span>{it.engineLabel}{it.messageCount ? ` · ${it.messageCount}` : ''}</span><span className={it.resumable ? 'f-ok' : ''}>{it.resumable ? '可续聊' : '归档'}</span></div>
            </button>
          ))}
        </div>
        <div className="f-c f-ovh">
          {!sel ? <Empty s="选择会话预览" /> : (
            <>
              <div className="f-c f-im">
                <div className="f-r f-btw"><strong className="f-tr">{sel.title}</strong>{st.prev?.totalTurns > 0 && <span className="f-tag">{st.prev.totalTurns} 轮</span>}</div>
                <span className="f-cwd f-tr">{sel.cwd || '未记录目录'}</span>
              </div>
              <div className="f-sc f-c f-p2">
                {!(st.prev?.turns || []).length ? <Empty s="暂无预览" /> : st.prev.turns.slice(-10).map((t, i) => (
                  <div key={i} className={`f-pt${t.role === 'user' ? ' u' : ''}`}><div className="f-m">{t.role === 'user' ? '用户' : sel.engineLabel}</div><div className="f-md"><DshMarkdown text={t.text} /></div></div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="f-pkf">
        <span className="f-m f-tr">{st.items.length} 条 · 拖入 .json/.md/.jsonl</span>
        <div className="f-r">
          <Btn disabled={!sel || !!st.busy} onClick={() => imp('readonly')}>{st.busy === 'readonly' ? '导入中…' : '仅导入只读副本'}</Btn>
          <Btn pri disabled={!sel || !sel.resumable || !!st.busy} onClick={() => imp('continue')}>{st.busy === 'continue' ? '导入中…' : '导入并续聊'}</Btn>
        </div>
      </div>
    </div>
  )
}

function HandoffView({ store, snap, getUiWorkspace }) {
  const { sessionId: sid, cwd, workspaceId } = snap.palette, { sdk } = store
  const [st, up] = useObj({ data: null, loading: false, busy: '', msg: '', err: '', task: '', now: false, rec: null })

  useEffect(() => {
    if (!sid) return
    let dead = false
    up({ loading: true, err: '', msg: '', rec: null })
    sdk.exportSession(sid).then((data) => !dead && up({ data })).catch((e) => !dead && up({ err: errText(e) })).finally(() => !dead && up({ loading: false }))
    return () => { dead = true }
  }, [sid])

  if (!sid) return <Empty t="未选中 DSH 对话" s="打开对话后再交接、分叉或导出。" />
  const { data, loading, busy, msg, err, task, now, rec } = st
  const presets = snap.presets.filter((p) => p.installed), hasAgy = presets.some((p) => p.id === 'agy-acp' || p.family === 'agy')
  const slug = String(data?.title || 'chat').replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-').slice(0, 40) || 'chat'
  const copy = (t, l) => void cpText(t).then(() => { up({ msg: `已复制 ${l}`, err: '' }); store.toast(`已复制 ${l}`, 'ok') }).catch(() => { up({ err: '剪贴板失败' }); store.toast('剪贴板写入失败', 'err') }), run = runBusy(up, store)

  return (
    <div className="f-sc f-c f-p2">
      <Ban err={err} msg={msg} />
      {loading ? <Empty s="整理会话…" /> : !data ? <Empty s="未能读取会话" /> : (
        <>
          <Card title="便携导出" right={data.handoff && <span className="f-tag">{data.handoff.turnCount} 轮 · {(data.handoff.byteLength / 1024).toFixed(1)} KB</span>}>
            <div className="f-r f-w">
              {[['复制交接摘要', 1, () => copy(data.handoff?.text || '', '12 KiB 交接包')], ['复制 Markdown', 0, () => copy(data.markdown || '', 'Markdown')], ['下载 .md', 0, () => { dl(`${slug}.md`, data.markdown || ''); store.toast('已导出 Markdown 文件', 'info') }], ['下载便携 JSON', 0, () => { dl(`${slug}.dsh-chat.json`, JSON.stringify(data.bundle, null, 2), 'application/json'); store.toast('已导出便携 JSON 文件', 'info') }]].map(([l, pri, fn]) => (
                <Btn key={l} pri={!!pri} onClick={fn}>{l}</Btn>
              ))}
            </div>
          </Card>
          {presets.length > 0 && (
            <Card title="一键分叉到引擎">
              <div className="f-r f-w">{presets.map((p) => (
                <Btn key={p.id} disabled={!!busy} onClick={() => void run(`f:${p.id}`, async () => openB(await sdk.forkSession({ sourceSessionId: sid, targetPresetId: p.id, workspaceId, cwd: cwd || data.cwd || '' }), store, getUiWorkspace, `已分叉至 ${p.label}`))}>
                  <IconEngine family={p.family} size={12} />{busy === `f:${p.id}` ? '分叉中…' : p.label}
                </Btn>
              ))}</div>
            </Card>
          )}
          {hasAgy && (
            <Card title="发送到本机 AGY（agy acp）">
              <Field ph="可选：首条任务指令…" v={task} set={(v) => up({ task: v })} />
              <div className="f-r f-w">
                <Pill on={now} onClick={() => up({ now: !now })}>{now ? '发送并立即运行' : '仅创建 AGY 会话'}</Pill>
                <Btn pri disabled={!!busy} onClick={() => void run('agy', async () => {
                  const r = await sdk.sendToAgy(sid, { task, taskPrompt: task, submitNow: now, cwd: cwd || data.cwd || '' })
                  const nextRec = r?.receipt || null
                  up({ rec: nextRec, msg: now ? '已发往本机 AGY' : '已创建 AGY 会话' })
                  store.toast(now ? '已派发至本机 AGY 并启动' : '已创建本机 AGY 会话', 'ok', nextRec?.cliCommand ? { label: '复制命令', run: () => copy(nextRec.cliCommand, 'AGY 命令') } : null)
                })}>{busy === 'agy' ? '提交中…' : '发送到本机 AGY'}</Btn>
              </div>
              {rec && <SRow t={`${rec.state} · ${rec.conversationId?.slice(0, 12)}`} sub={rec.cliCommand} mono right={<Btn onClick={() => copy(rec.cliCommand, 'AGY 命令')}>复制</Btn>} />}
            </Card>
          )}
        </>
      )}
    </div>
  )
}

function CreateView({ store, snap, getLayout }) {
  const { sdk } = store, hosts = snap.machines.filter((m) => m.online), hostItems = (hosts.length ? hosts : [{ id: 'local', label: '本机' }]).map((m) => [m.id, m.label])
  const defCwd = snap.workspaces.find((w) => w.worktree?.repoRoot)?.worktree?.repoRoot || snap.palette.cwd || ''
  const initTpl = RUN_TEMPLATES.find((t) => t.id === snap.palette.template) || RUN_TEMPLATES[0]
  const cloneLanes = (tpl) => tpl.lanes.map((l, i) => ({ ...l, _k: `${tpl.id}-${i}-${Math.random().toString(36).slice(2, 6)}` }))
  const makeArenaLanes = () => [
    { name: 'claude-entry', kind: 'claude', prompt: '', _k: `ar-1-${Math.random().toString(36).slice(2, 6)}` },
    { name: 'codex-entry', kind: 'codex', prompt: '', _k: `ar-2-${Math.random().toString(36).slice(2, 6)}` },
  ]
  const wantArena = snap.palette.createMode === 'arena'

  const [mode, setMode] = useState(snap.palette.createMode === 'parallel' || wantArena || snap.palette.template ? 'parallel' : 'single')
  const [f, setF] = useObj({ m: hostItems[0][0], k: 'agy', wt: false, cwd: defCwd, br: '', base: '', name: '', pr: '', busy: false, err: '' })
  const [p, setP] = useObj({
    m: hostItems[0][0], runMode: wantArena ? 'arena' : 'parallel', title: wantArena ? 'Best-of-N Arena 竞技' : initTpl.title,
    cwd: defCwd, base: 'main', wt: true, tpl: wantArena ? '' : initTpl.id, lanes: wantArena ? makeArenaLanes() : cloneLanes(initTpl),
    taskPrompt: '', verifyCmd: '', syncInc: true, portIso: true, apfsCow: false, busy: false, err: '',
  })

  useEffect(() => {
    const ar = snap.palette.createMode === 'arena'
    setMode(snap.palette.createMode === 'parallel' || ar || snap.palette.template ? 'parallel' : 'single')
    if (ar) {
      setP({ runMode: 'arena', wt: true, tpl: '', title: 'Best-of-N Arena 竞技', lanes: makeArenaLanes(), err: '' })
    } else if (snap.palette.template) {
      const t = RUN_TEMPLATES.find((x) => x.id === snap.palette.template)
      if (t) setP({ runMode: 'parallel', title: t.title, tpl: t.id, lanes: cloneLanes(t), err: '' })
    }
  }, [snap.palette.createMode, snap.palette.template])

  const up = (k) => (v) => setF({ [k]: v }), runSingle = runBusy(setF, store), runPar = runBusy(setP, store)
  const isArena = p.runMode === 'arena'
  const applyTpl = (t) => setP({ runMode: 'parallel', title: t.title, tpl: t.id, lanes: cloneLanes(t), err: '' })
  const switchRunMode = (rm) => {
    if (rm === 'arena') {
      const nextLanes = p.tpl ? makeArenaLanes() : (p.lanes.length >= 2 ? p.lanes : [...p.lanes, { name: 'codex-entry', kind: p.lanes[0]?.kind === 'codex' ? 'claude' : 'codex', prompt: '', _k: `ar-${Date.now()}` }])
      setP({ runMode: 'arena', wt: true, tpl: '', ...(p.tpl ? { title: 'Best-of-N Arena 竞技' } : {}), lanes: nextLanes, err: '' })
    } else {
      setP({ runMode: 'parallel', err: '' })
    }
  }
  const patchLane = (idx, patch) => setP({ tpl: '', lanes: p.lanes.map((l, i) => (i === idx ? { ...l, ...patch } : l)) })
  const addLane = () => p.lanes.length < 6 && setP({ tpl: '', lanes: [...p.lanes, { name: `lane-${p.lanes.length + 1}`, kind: 'codex', prompt: '', _k: `l-${Date.now()}` }] })
  const rmLane = (idx) => p.lanes.length > (isArena ? 2 : 1) && setP({ tpl: '', lanes: p.lanes.filter((_, i) => i !== idx) })

  const submitSingle = (e) => {
    e.preventDefault(); if (f.busy) return
    void runSingle(true, async () => {
      const r = await sdk.manageHerdr({ action: 'create-agent', machineId: f.m, kind: f.k, name: f.name, cwd: f.cwd, createWorktree: f.wt, branch: f.br, baseRef: f.base, initialPrompt: f.pr })
      if (r?.ok === false) throw new Error(r.error || '创建失败')
      await store.refreshHerdr(); store.setWbMode('threads'); store.closePalette(); getLayout?.()?.selectPanel?.('fleet')
      store.toast(`已创建${f.wt ? ' Worktree ' : ' '}外部 Agent`, 'ok')
    })
  }
  const submitParallel = (e) => {
    e.preventDefault(); if (p.busy || !p.cwd.trim() || !p.lanes.length) return
    if (isArena && p.lanes.length < 2) { setP({ err: 'Best-of-N Arena 至少需要 2 条参赛泳道' }); return }
    let verifyArgv = null
    try { verifyArgv = parseArgv(p.verifyCmd) } catch (err) { setP({ err: errText(err) }); return }
    void runPar(true, async () => {
      const lanes = p.lanes.map((l, i) => ({ name: l.name.trim() || `lane-${i + 1}`, kind: l.kind, ...(l.prompt.trim() ? { prompt: l.prompt.trim() } : {}) }))
      const r = await sdk.createRun({
        title: p.title.trim() || (isArena ? `${lanes.length} 路 Arena 竞技` : `${lanes.length} 路并行编排`),
        repoCwd: p.cwd.trim(), baseRef: p.base.trim() || 'main', machineId: p.m, createWorktrees: isArena ? true : p.wt,
        mode: p.runMode, ...(isArena && p.taskPrompt.trim() ? { taskPrompt: p.taskPrompt.trim() } : {}),
        ...(verifyArgv ? { verifyArgv } : {}),
        isolation: { syncWorktreeInclude: p.syncInc, portIsolation: p.portIso, apfsCow: p.apfsCow },
        lanes,
      })
      if (r?.ok === false) throw new Error(r.error || '启动编排失败')
      if (r?.run) store.upsertRun(r.run, true)
      store.setWbMode('runs'); void store.refreshHerdr(); void store.refreshRuns()
      store.closePalette(); getLayout?.()?.selectPanel?.('fleet')
      const hookSkip = r?.run?.hookNotice?.status === 'untrusted' ? '（未信任钩子已跳过）' : ''
      store.toast(`已启动 ${lanes.length} 路${isArena ? ' Arena 竞技' : '并行编排'}${hookSkip}`, 'ok')
    })
  }

  return (
    <form className="f-c f-g f-ovh" onSubmit={mode === 'parallel' ? submitParallel : submitSingle}>
      <div className="f-pkb f-btw">
        <Tabs items={[['single', '单个 Agent'], ['parallel', '多路编排 / Arena']]} value={mode} onChange={setMode} />
        {mode === 'parallel' && (
          <div className="f-r">
            <span className="f-m">预设：</span>
            <div className="f-ps sm">{RUN_TEMPLATES.map((t) => <Pill key={t.id} on={!isArena && p.tpl === t.id} onClick={() => applyTpl(t)}>{t.chip}</Pill>)}</div>
          </div>
        )}
      </div>

      {mode === 'single' ? (
        <>
          <div className="f-sc f-c f-p2">
            <Ban err={f.err} />
            <Card title="主机与类型"><Pills items={hostItems} value={f.m} onChange={up('m')} /><Pills items={KINDS} value={f.k} onChange={up('k')} /></Card>
            <Card title="工作区 / Git Worktree">
              <Pills items={[[false, '普通工作区'], [true, '新建 Git Worktree']]} value={f.wt} onChange={up('wt')} />
              <Field ph={f.wt ? 'Git 仓库路径' : '工作目录（可选）'} v={f.cwd} set={up('cwd')} required={f.wt} />
              {f.wt && <div className="f-g2"><Field ph="新分支名" v={f.br} set={up('br')} required /><Field ph="基准 Ref（默认 HEAD）" v={f.base} set={up('base')} /></div>}
            </Card>
            <Card title="名称与任务">
              <div className="f-g2"><Field ph="名称（可选）" v={f.name} set={up('name')} />{f.k !== 'shell' && <Field ph="首条任务（可选）" v={f.pr} set={up('pr')} />}</div>
            </Card>
          </div>
          <div className="f-pkf"><span className="f-m">Herdr 托管 · 零写入 DSH 会话库</span><Btn pri type="submit" disabled={!!f.busy}>{f.busy ? '创建中…' : '创建并启动'}</Btn></div>
        </>
      ) : (
        <>
          <div className="f-sc f-c f-p2">
            <Ban err={p.err} />
            <Card title="编排模式与仓库隔离" right={hostItems.length > 1 ? <Pills items={hostItems} value={p.m} onChange={(m) => setP({ m })} /> : null}>
              <div className="f-r f-btw f-w">
                <Pills items={[['parallel', 'Parallel 分工并行'], ['arena', 'Best-of-N Arena']]} value={p.runMode} onChange={switchRunMode} />
                <Pill on={isArena || p.wt} disabled={isArena} onClick={() => !isArena && setP({ wt: !p.wt })}>
                  <Glyph name={isArena || p.wt ? 'check' : 'layers'} size={11} />{isArena ? 'Arena 强制 Worktree 隔离' : '自动隔离 Git Worktree'}
                </Pill>
              </div>
              <div className="f-g2">
                <Field ph={isArena ? 'Arena 标题（如：算法实现对比）' : '任务标题（如：v0.7 并行交付）'} v={p.title} set={(title) => setP({ title })} required />
                <Field ph="基准分支（默认 main）" v={p.base} set={(base) => setP({ base })} />
              </div>
              <Field ph="Git 仓库路径" v={p.cwd} set={(cwd) => setP({ cwd })} required />
              {isArena && (
                <textarea className="f-in f-tarea" rows={2} placeholder="共同任务指令（自动派发给未填写专属指令的参赛泳道）…"
                  value={p.taskPrompt} onChange={(e) => setP({ taskPrompt: e.target.value })} />
              )}
              <div className="f-r f-btw f-w">
                <div className="f-ps sm">
                  <Pill on={p.syncInc} disabled={!isArena && !p.wt} onClick={() => setP({ syncInc: !p.syncInc })}>.worktreeinclude</Pill>
                  <Pill on={p.portIso} disabled={!isArena && !p.wt} onClick={() => setP({ portIso: !p.portIso })}>独立端口</Pill>
                  <Pill on={p.apfsCow} disabled={!isArena && !p.wt} onClick={() => setP({ apfsCow: !p.apfsCow })}>APFS CoW</Pill>
                </div>
                <Field cls="sm f-g" ph="验证命令（可选，如：bun test 或 npm run check）" v={p.verifyCmd} set={(verifyCmd) => setP({ verifyCmd })} />
              </div>
            </Card>
            <Card title={`${isArena ? 'Arena 参赛泳道' : '并行泳道'}（${p.lanes.length} / 6）`} right={<Btn disabled={p.lanes.length >= 6} onClick={addLane}><Glyph name="plus" size={11} />添加泳道</Btn>}>
              {p.lanes.map((l, i) => (
                <div key={l._k} className="f-lrow">
                  <div className="f-r f-btw">
                    <div className="f-r f-w f-g">
                      <Field cls="sm f-lnm" ph={`泳道 ${i + 1}`} v={l.name} set={(name) => patchLane(i, { name })} required />
                      <div className="f-ps sm">
                        {KINDS.map(([id, lbl]) => <Pill key={id} on={l.kind === id} onClick={() => patchLane(i, { kind: id })}>{lbl}</Pill>)}
                      </div>
                    </div>
                    <Btn icon xs title="移除泳道" disabled={p.lanes.length <= (isArena ? 2 : 1)} onClick={() => rmLane(i)}><Glyph name="close" size={11} /></Btn>
                  </div>
                  <Field cls="sm" ph={isArena ? '可选：该泳道补充提示（留空则采用上方共同任务）' : '专属任务指令（可选，启动后自动派发）'} v={l.prompt} set={(prompt) => patchLane(i, { prompt })} />
                </div>
              ))}
            </Card>
          </div>
          <div className="f-pkf">
            <span className="f-m">{isArena ? 'Best-of-N Arena · 同题竞技 + 记分卡 + 采纳胜者' : `Herdr 并行编排 · ${p.wt ? '自动隔离 Git Worktree' : '共享仓库目录'}`}</span>
            <Btn pri type="submit" disabled={!!p.busy || !p.cwd.trim() || p.lanes.length < (isArena ? 2 : 1)}>
              {p.busy ? '启动中…' : `启动 ${p.lanes.length} 路${isArena ? ' Arena 竞技' : '并行编排'}`}
            </Btn>
          </div>
        </>
      )}
    </form>
  )
}

const DOC_ST = { pass: ['pass', 'done', '通过', 'f-ok'], warn: ['warn', 'needs-you', '需关注', 'f-wn'], fail: ['fail', 'err', '异常', 'f-er'] }
const TIER_L = { pro: ['Pro', 'pro'], team: ['Team', 'team'] }

function SettingsView({ store, snap }) {
  const { sdk } = store, [st, up] = useObj({ cfg: null, disc: [], ints: [], tel: null, tLoad: false, dLoad: false, dErr: '', licKey: '', probed: {}, busy: '', err: '' })

  const loadTel = () => { up({ tLoad: true }); return sdk.getTelemetry().then((tel) => up({ tel, tLoad: false })).catch(() => up({ tLoad: false })) }
  const loadDoctor = (notify = false) => {
    up({ dLoad: true, dErr: '' })
    return store.refreshDoctor().then((r) => { up({ dLoad: false }); if (notify && r) store.toast(r.overall === 'pass' ? '环境体检全部通过' : '环境体检已完成', r.overall === 'fail' ? 'err' : 'ok') })
      .catch((e) => { const m = errText(e); up({ dLoad: false, dErr: m }); if (notify) store.toast(m, 'err') })
  }
  useEffect(() => {
    sdk.getConfig().then((r) => up({ cfg: r?.config || { writePolicy: 'dsh-only', sshHosts: [], customAcp: [] }, disc: r?.discoveredMachines || [] })).catch((e) => up({ err: errText(e) }))
    sdk.getHerdrIntegrations().then((r) => up({ ints: r?.integrations || [] })).catch(() => {})
    void loadTel(); void loadDoctor(); void store.refreshLicense().catch(() => {})
  }, [store])

  const run = runBusy(up, store)
  const copyFix = (fix) => void cpText(fix).then(() => store.toast('已复制修复命令', 'ok')).catch(() => store.toast('剪贴板写入失败', 'err'))
  const activateLic = (e) => {
    e.preventDefault(); const key = st.licKey.trim(); if (!key || st.busy) return
    void run('lic', async () => { const r = await sdk.activateLicense(key); if (r?.license) store.setLicense(r.license); up({ licKey: '' }); void loadDoctor(); store.toast(`已激活 ${TIER_L[r?.license?.tier]?.[0] || '商业'} 授权`, 'ok') })
  }
  const clearLic = () => void run('lic-c', async () => { const r = await sdk.clearLicense(); store.setLicense(r?.license || { tier: 'community', status: 'community', valid: false, seats: 1, source: 'none' }); void loadDoctor(); store.toast('已清除商业授权', 'ok') })
  const patch = (p) => void run('s', async () => { const r = await sdk.updateConfig(p); if (r?.config) up({ cfg: r.config }); void store.refreshHerdr({ discover: '1' }); void store.refreshAcp(); store.toast('配置已更新', 'ok') })
  const flushPool = () => void run('flush', async () => {
    const r = await sdk.flushAcpPool()
    if (r?.pool && st.tel?.acp) up({ tel: { ...st.tel, acp: { ...st.tel.acp, pool: r.pool } } })
    void loadTel(); void store.refreshAcp()
    store.toast(r?.flushed > 0 ? `已释放 ${r.flushed} 个热池进程` : '热进程池已为空', 'ok')
  })
  const probePreset = (p) => void run(`p:${p.id}`, async () => {
    const r = await sdk.probeAcpPreset(p.id)
    if (r?.presets) store.setPresets(r.presets); else void store.refreshAcp()
    const ver = r?.result?.agentInfo?.version ? `v${r.result.agentInfo.version}` : '就绪'
    up({ probed: { ...st.probed, [p.id]: ver } }); void loadTel(); store.toast(`${p.label} 探测成功（${ver}）`, 'ok')
  })

  const { cfg, disc, ints, tel, tLoad, dLoad, dErr, licKey, probed, busy, err } = st, setArr = (k, fn) => cfg && patch({ [k]: fn(cfg[k] || []) })
  const unadded = disc.filter((m) => !(cfg?.sshHosts || []).some((h) => h.id === m.id))
  const pool = tel?.acp?.pool || {}, hist = tel?.acp?.history || {}, hTel = tel?.herdr || {}
  const doc = snap.doctor, ovr = doc ? (DOC_ST[doc.overall] || DOC_ST.warn) : null
  const lic = snap.license, tier = String(lic?.tier || 'community').toLowerCase(), [tLabel, tCls] = TIER_L[tier] || ['Community', '']
  const lSt = String(lic?.status || 'community').toLowerCase(), lAct = !!lic?.valid || lSt === 'active', canClr = lAct || lSt === 'expired' || lSt === 'invalid' || lic?.source === 'file'
  const expTs = lic?.expiresAt ? new Date(lic.expiresAt) : null, expD = expTs && !Number.isNaN(expTs.getTime()) ? expTs.toISOString().slice(0, 10) : ''

  return (
    <div className="f-sc f-c f-p2">
      <Ban err={err} />
      <Card title="系统运行态" right={<Btn icon xs title="刷新运行态" disabled={tLoad} onClick={() => void loadTel()}><Glyph name="refresh" size={12} /></Btn>}>
        <div className="f-diag">
          <div className="f-stat">
            <div className="f-r f-btw"><span className="f-r"><Dot s={hTel.pushConnected ? 'running' : 'idle'} /><span className="f-m">Herdr 推送</span></span><span className="f-tag">events.subscribe</span></div>
            <div className="f-stat-v">{tel ? (hTel.pushConnected ? '已连接' : '离线') : '—'}</div>
            <span className="f-m f-tr">{hTel.eventCount ?? 0} 事件 · {hTel.activeWatchers ?? 0} 监听 · {hTel.activeLeases ?? 0} 视口{hTel.activeRuns > 0 ? ` · ${hTel.activeRuns} 编排` : ''}</span>
          </div>
          <div className="f-stat">
            <div className="f-r f-btw"><span className="f-m">ACP 热进程池</span><Btn disabled={!!busy || !(pool.count > 0)} onClick={flushPool}>{busy === 'flush' ? '释放中…' : '释放'}</Btn></div>
            <div className="f-stat-v">{pool.count ?? 0} / {pool.maxProcesses ?? 4}</div>
            <span className="f-m f-tr">{tel?.acp?.activeBindings ?? 0} 活跃绑定{pool.entries?.length ? ` · ${pool.entries.map((e) => e.presetId).slice(0, 2).join(', ')}` : ''}</span>
          </div>
          <div className="f-stat">
            <div className="f-r f-btw"><span className="f-m">历史内存索引</span><span className="f-tag f-ok">&lt;2ms</span></div>
            <div className="f-stat-v">{hist.count ?? 0} 条</div>
            <span className="f-m f-tr">{hist.indexedAt ? `索引于 ${formatRelativeTime(hist.indexedAt)}` : '增量 mtime 索引'}</span>
          </div>
        </div>
      </Card>
      <Card title="环境体检" right={<div className="f-r">{ovr && <span className={`f-pill f-pill--${ovr[0]}`}><Dot s={ovr[1]} />{ovr[2]}{doc.checks?.length ? ` ${doc.summary?.pass ?? 0}/${doc.checks.length}` : ''}</span>}<Btn disabled={dLoad} onClick={() => void loadDoctor(true)}><Glyph name="refresh" size={11} />{dLoad ? '体检中…' : '重新体检'}</Btn></div>}>
        {dErr && !doc ? <span className="f-m f-er">{dErr}</span> : !doc ? <span className="f-m">{dLoad ? '正在体检运行环境…' : '点击重新体检以检测本地环境'}</span> : (
          <div className="f-g2 f-doc-g">
            {(doc.checks || []).map((c) => {
              const [, dt, lb, cl] = DOC_ST[c.status] || DOC_ST.warn
              return (
                <div key={c.id} className={`f-dck${c.status === 'warn' ? ' f-dck--warn' : c.status === 'fail' ? ' f-dck--fail' : ''}`}>
                  <div className="f-r f-btw"><span className="f-r f-g"><Dot s={dt} /><strong className="f-tr" title={c.label}>{c.label}</strong></span><span className={`f-m ${cl}`}>{lb}</span></div>
                  <span className="f-m f-tr" title={c.detail}>{c.detail || '—'}</span>
                  {c.status !== 'pass' && c.fix && <button type="button" className="f-fix" title={`复制修复命令：${c.fix}`} onClick={() => copyFix(c.fix)}><span className="f-tr">{c.fix}</span><Glyph name="copy" size={11} /></button>}
                </div>
              )
            })}
          </div>
        )}
      </Card>
      <Card title="商业授权" right={<div className="f-r"><span className={`f-pill${tCls ? ` f-pill--${tCls}` : ''}`}>{tLabel}</span>{lSt === 'expired' && <span className="f-pill f-pill--warn">已过期</span>}{lSt === 'invalid' && <span className="f-pill f-pill--fail">无效</span>}{lic?.source === 'env' && <span className="f-tag">环境变量</span>}</div>}>
        {lAct || lic?.org || lic?.maskedKey ? (
          <div className="f-lic-m">
            {lic.org && <div><span>组织 </span><strong>{lic.org}</strong></div>}{lic.seats > 0 && <div><span>席位 </span><strong>{lic.seats}</strong></div>}{expD && <div><span>到期 </span><strong className="f-cwd">{expD}</strong></div>}{lic.email && <div><span>邮箱 </span><strong>{lic.email}</strong></div>}{lic.maskedKey && <div><span>密钥 </span><strong className="f-cwd">{lic.maskedKey}</strong></div>}
          </div>
        ) : <span className="f-m">当前为 Community 免费版，本地核心编排与 ACP 对话无限制；可输入离线授权密钥激活 Pro / Team。</span>}
        <form className="f-r f-w" onSubmit={activateLic}>
          <Field cls="f-g sm" ph="输入授权密钥 DSHF1..." v={licKey} set={(v) => up({ licKey: v })} aria-label="授权密钥" />
          <Btn pri type="submit" disabled={!!busy || !licKey.trim()}>{busy === 'lic' ? '激活中…' : '激活'}</Btn>
          {canClr && <Btn err disabled={!!busy} onClick={clearLic}>{busy === 'lic-c' ? '清除中…' : '清除授权'}</Btn>}
        </form>
      </Card>
      {snap.presets.length > 0 && (
        <Card title="ACP 引擎探测">
          <div className="f-g2">
            {snap.presets.map((p) => (
              <div key={p.id} className="f-int">
                <div className="f-r f-g">
                  <IconEngine family={p.family} size={13} />
                  <strong className="f-tr">{p.label}</strong>
                  {p.warmReady && <span className="f-warm"><i className="f-wdot" />热池</span>}
                  {!p.warmReady && p.hasCachedCatalog && <span className="f-tag">缓存</span>}
                  {probed[p.id] && <span className="f-tag f-ok">{probed[p.id]}</span>}
                </div>
                {p.installed
                  ? <Btn disabled={!!busy} onClick={() => probePreset(p)}>{busy === `p:${p.id}` ? '探测中…' : '探测'}</Btn>
                  : <span className="f-tag">未安装</span>}
              </div>
            ))}
          </div>
        </Card>
      )}
      <Card title="写入策略">
        <Pills items={POLS.map(([id, l]) => [id, l])} value={cfg?.writePolicy} disabled={!cfg || !!busy} onChange={(v) => patch({ writePolicy: v })} />
        <span className="f-m">{POLS.find((p) => p[0] === cfg?.writePolicy)?.[2] || ''}</span>
      </Card>
      {ints.length > 0 && (
        <Card title={`Herdr 集成自检（${ints.length} 项）`}>
          <div className="f-g2">
            {ints.map((it) => {
              const id = it.id || it.target, s = it.status || it.state || 'missing', cur = s === 'current' || s === 'installed' || s === 'ok', old = s === 'outdated' || s === 'stale'
              return (
                <div key={id} className="f-int">
                  <div className="f-r f-g"><Dot s={cur ? 'running' : old ? 'needs-you' : 'idle'} /><strong className="f-tr">{it.label || id}</strong></div>
                  {cur ? <span className="f-tag f-ok">已安装{it.version ? ` ${it.version}` : ''}</span> : <Btn disabled={!!busy || cfg?.writePolicy === 'read-only'} onClick={() => void run(`i:${id}`, async () => { const r = await sdk.installHerdrIntegration(id); if (r?.integrations) up({ ints: r.integrations }); store.toast(`已${old ? '更新' : '安装'} ${it.label || id} 集成`, 'ok') })}>{busy === `i:${id}` ? '安装中…' : old ? '更新' : '安装'}</Btn>}
                </div>
              )
            })}
          </div>
        </Card>
      )}
      <Card title="SSH 远程宿主机">
        {(cfg?.sshHosts || []).map((h) => (
          <SRow key={h.id} t={h.label} sub={h.user ? `${h.user}@${h.host}` : h.host} mono right={
            <div className="f-r">
              <Pill on={h.enabled !== false} disabled={!!busy} onClick={() => setArr('sshHosts', (l) => l.map((x) => (x.id === h.id ? { ...x, enabled: x.enabled === false } : x)))}>{h.enabled !== false ? '启用' : '停用'}</Pill>
              <Btn disabled={!!busy} onClick={() => setArr('sshHosts', (l) => l.filter((x) => x.id !== h.id))}>删除</Btn>
            </div>
          } />
        ))}
        {unadded.length > 0 && <div className="f-r f-w">{unadded.map((m) => <Btn key={m.id} disabled={!!busy} onClick={() => setArr('sshHosts', (l) => [...l, { id: m.id, label: m.label, host: m.host, ...(m.user ? { user: m.user } : {}), enabled: true }])}>+ 采纳 {m.label}</Btn>)}</div>}
        <TriForm ph={['名称', 'SSH 主机', '用户']} busy={!!busy} onAdd={([l, h, u]) => {
          const lb = (l || h).trim(), id = lb.toLowerCase().replace(/[^a-z0-9_.-]/g, '-')
          setArr('sshHosts', (a) => upsertArr(a, { id, label: lb, host: h.trim(), ...(u.trim() ? { user: u.trim() } : {}), enabled: true }))
        }} />
      </Card>
      <Card title="自定义 ACP 命令">
        {(cfg?.customAcp || []).map((a) => <SRow key={a.id} t={a.label} sub={`${a.command} ${(a.args || []).join(' ')}`} mono right={<Btn disabled={!!busy} onClick={() => setArr('customAcp', (l) => l.filter((x) => x.id !== a.id))}>删除</Btn>} />)}
        <TriForm ph={['名称', '命令', '参数']} busy={!!busy} onAdd={([l, c, a]) => {
          const label = (l || c.split('/').pop() || 'ACP').trim(), id = label.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 32) || `acp-${Date.now()}`
          setArr('customAcp', (arr) => upsertArr(arr, { id, label, command: c.trim(), args: a.trim() ? a.trim().split(/\s+/) : [] }))
        }} />
      </Card>
    </div>
  )
}

const VIEW_MAP = { jump: JumpView, import: ImportView, handoff: HandoffView, create: CreateView, settings: SettingsView }

export const createCommandPalette = ({ store, getUiWorkspace, getLayout }) => function CommandPalette() {
  const snap = useFleetStore(store), { open, view } = snap.palette
  useEffect(() => { ensureStyles() }, [])
  useEffect(() => { if (!open) return; const k = (e) => e.key === 'Escape' && store.closePalette(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k) }, [open])
  if (!open) return null
  const Active = VIEW_MAP[view] || JumpView
  return (
    <div className="f-portal f-bg" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && store.closePalette()}>
      <div className="f-pal" role="dialog" aria-modal="true" aria-label="dsh-fleet 命令面板">
        <div className="f-bar p">
          <Tabs items={TABS} value={view} onChange={store.setPaletteView} />
          <Btn icon aria-label="关闭" onClick={store.closePalette}><Glyph name="close" size={15} /></Btn>
        </div>
        <Active store={store} snap={snap} getUiWorkspace={getUiWorkspace} getLayout={getLayout} />
      </div>
    </div>
  )
}
