/** T3 Code 3-zone External Agent Workbench: Left Inbox (248px) | Center Smart Canvas | Right Inspector Drawer. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { classifyAgent, sortAgents, summarizeAttention } from '../shared/attention.js'
import { Ban, Btn, cleanAgentTitle, cpText, Dot, DshMarkdown, Empty, ensureStyles, errText, Field, Glyph, IconEngine, MRow, Pill, shortPath, Tabs, useObj } from './icons.jsx'
import { AnsiScreen, InspectorDrawer } from './inspector.jsx'
import { RunsSidebarList, RunsView } from './runs-view.jsx'
import { useFleetStore } from './store.js'

const drafts = new Map()
const SKEYS = new Set(['Enter', 'Backspace', 'Escape', 'Delete', 'Home', 'End', 'PageUp', 'PageDown'])
const STAG = { 'needs-you': ['f-wn', '待确认'], running: ['f-ok', '运行中'], 'unread-done': ['f-ac', '新完成'] }
const CHECK_CMD = 'herdr integration status && ls ~/.config/herdr/herdr.sock'
const mapKey = (e) => e.ctrlKey && !e.metaKey && !e.altKey
  ? (e.key.length === 1 && /[a-z]/i.test(e.key) ? `ctrl+${e.key.toLowerCase()}` : (e.key === '[' || e.key === 'Escape' ? 'ctrl+[' : null))
  : e.key === 'Tab' ? (e.shiftKey ? 'shift+tab' : 'tab') : e.key.startsWith('Arrow') ? e.key.slice(5).toLowerCase() : SKEYS.has(e.key) ? e.key.toLowerCase() : null

function OnboardingCard({ store, shortcutLabel, busy, onReconnect }) {
  const [cp, setCp] = useState(false)
  const copyCmd = () => void cpText(CHECK_CMD).then(() => { setCp(true); store.toast('已复制 Herdr 检测命令', 'ok'); setTimeout(() => setCp(false), 1600) }).catch(() => store.toast('剪贴板写入失败', 'err'))
  return (
    <div className="f-onb">
      <div className="f-r">
        <span className="f-onb-ic"><Glyph name="agents" size={18} /></span>
        <div className="f-c"><strong className="f-onb-t">连接外部 Agent 工作台</strong><span className="f-m">T3 Code 极净审阅 × 零写入 DSH 外部工作区</span></div>
      </div>
      <p className="f-onb-p">实时接管本机或 SSH 远程 Herdr 托管的 Claude Code、Codex、AGY 与 Git Worktree 会话，支持原生对话流、双栏 Diff 审阅与一键提交。</p>
      <ul className="f-onb-ul">
        <li><span className="f-ok"><Glyph name="check" size={12} /></span><span>事件推送驱动 · 零轮询低延迟同步画面与状态</span></li>
        <li><span className="f-ok"><Glyph name="check" size={12} /></span><span>双栏 Git Diff 审阅 · 逐文件还原与快捷提交</span></li>
        <li><span className="f-ok"><Glyph name="check" size={12} /></span><span>严格零写入不变量 · 绝不触碰 DSH 会话与工作区库</span></li>
      </ul>
      <div className="f-cmd">
        <code className="f-cwd f-tr f-g" title={CHECK_CMD}>{CHECK_CMD}</code>
        <Btn icon xs title="复制检测命令" onClick={copyCmd}><Glyph name={cp ? 'check' : 'copy'} size={12} /></Btn>
      </div>
      <div className="f-r f-w">
        <Btn pri disabled={busy} onClick={onReconnect}><Glyph name="refresh" size={12} />{busy ? '连接中…' : '重新连接'}</Btn>
        <Btn onClick={() => store.openPalette({ view: 'settings' })}><Glyph name="settings" size={12} />打开设置 {shortcutLabel}</Btn>
      </div>
    </div>
  )
}

function buildSections(agents, workspaces, seenMap, query) {
  const q = query.trim().toLowerCase(), wsMap = new Map((workspaces || []).map((w) => [`${w.machineId}:${w.workspaceId}`, w])), needs = [], proj = new Map()
  for (const a of sortAgents(agents, seenMap)) {
    if (q && !`${a.title || ''} ${a.cwd || ''} ${a.workspaceName || ''} ${a.machineLabel || ''} ${a.family || ''}`.toLowerCase().includes(q)) continue
    if (classifyAgent(a, seenMap) === 'needs-you') { needs.push(a); continue }
    const key = `${a.machineId || 'local'}:${a.workspaceId || a.cwd || 'default'}`
    if (!proj.has(key)) {
      const ws = wsMap.get(`${a.machineId}:${a.workspaceId}`), br = ws?.worktree?.branch || a.worktree?.branch || '', wt = !!(ws?.worktree?.isLinkedWorktree || a.worktree?.isLinkedWorktree)
      proj.set(key, { id: key, label: ws?.label || a.workspaceName || shortPath(a.cwd) || '默认工作区', tag: wt ? (br || 'WT') : (a.remote ? a.machineLabel : ''), items: [] })
    }
    proj.get(key).items.push(a)
  }
  return [...(needs.length ? [{ id: 'needs-you', label: '需要你', warn: true, items: needs }] : []), ...proj.values()]
}

export function FleetWorkbench({ store, getUiWorkspace }) {
  const snap = useFleetStore(store), { sdk } = store
  const [query, setQuery] = useState(''), [drawer, setDrawer] = useState(null), [menu, setMenu] = useState(0)
  const [rename, setRename] = useState(null), [rowRen, setRowRen] = useState(null), [armClose, setArmClose] = useState(null), [draft, setDraft] = useState('')
  const [ui, up] = useObj({ acting: false, err: '', ref: false, kbd: false, kval: '' })
  const k = useRef({ el: null, q: Promise.resolve(), buf: '', fl: null, comp: false, dComp: false }), scRef = useRef(null), mRef = useRef(null), armRef = useRef(null)

  useEffect(() => { ensureStyles(); void store.refreshHerdr({ discover: '1' }); void store.refreshRuns(); return () => { clearTimeout(armRef.current); store.watchAgent(null) } }, [store])

  const wbMode = snap.wbMode || 'threads'
  const runCount = useMemo(() => snap.runs.filter((r) => !r.archived).length || snap.runs.length, [snap.runs])
  const runOrder = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = snap.runs.filter((r) => !q || `${r.title || ''} ${r.repoCwd || ''} ${r.baseRef || ''}`.toLowerCase().includes(q))
    return [...list.filter((r) => !r.archived), ...list.filter((r) => r.archived)]
  }, [snap.runs, query])
  const sections = useMemo(() => buildSections(snap.agents, snap.workspaces, snap.seenMap, query), [snap.agents, snap.workspaces, snap.seenMap, query])
  const flat = useMemo(() => sections.flatMap((s) => s.items), [sections])
  const summary = useMemo(() => summarizeAttention(snap.agents, snap.seenMap), [snap.agents, snap.seenMap])
  const knownRunUid = Boolean(snap.selectedUid && snap.runs.some((r) => r.lanes?.some((l) => l.uid === snap.selectedUid)))
  const uid = useMemo(() => (snap.selectedUid && (snap.agents.some((a) => a.uid === snap.selectedUid) || knownRunUid) ? snap.selectedUid : (flat[0]?.uid || snap.agents[0]?.uid || null)), [snap.selectedUid, snap.agents, knownRunUid, flat])

  useEffect(() => { store.watchAgent(uid) }, [store, uid])
  useEffect(() => { setDraft(uid ? (drafts.get(uid) || '') : ''); k.current.buf = ''; clearTimeout(k.current.fl); setRename(null); setMenu(0); up({ kbd: false, kval: '', err: '' }) }, [uid])
  useEffect(() => { if (!menu) return; const h = (e) => !mRef.current?.contains(e.target) && setMenu(0); window.addEventListener('mousedown', h); return () => window.removeEventListener('mousedown', h) }, [menu])

  const frame = snap.activeFrame?.uid === uid ? snap.activeFrame : null, agent = frame?.agent || snap.agents.find((a) => a.uid === uid) || null
  const kind = classifyAgent(agent, snap.seenMap), isRO = snap.writePolicy === 'read-only', isBound = !!frame?.transcriptBound
  const turns = frame?.turns || [], opts = Array.isArray(frame?.options) ? frame.options : (frame?.approval?.options || [])
  const diffN = frame?.diffSummary?.changedCount ?? frame?.diffSummary?.files ?? frame?.diffSummary?.count ?? (Array.isArray(frame?.diffSummary) ? frame.diffSummary.length : 0)
  const branch = agent?.worktree?.branch || frame?.diffSummary?.branch || ''
  const offlineEmpty = snap.herdrLoaded && !snap.localOnline && snap.agents.length === 0
  const runContext = useMemo(() => {
    if (!uid) return null
    const hit = snap.runs.find((r) => r.id === snap.activeRunId && r.lanes?.some((l) => l.uid === uid))
      || snap.runs.find((r) => !r.archived && r.lanes?.some((l) => l.uid === uid))
      || snap.runs.find((r) => r.lanes?.some((l) => l.uid === uid))
    const lane = hit?.lanes?.find((l) => l.uid === uid) || null
    return hit && lane ? { runId: hit.id, laneId: lane.id, run: hit, lane } : null
  }, [snap.runs, snap.activeRunId, uid])
  const onDiffLane = (l, file = '', tab = 'diff') => {
    if (!l?.uid) return
    const same = !file && drawer === tab && uid === l.uid
    store.watchAgent(l.uid)
    if (file) store.focusDiffFile(l.uid, file, null)
    setDrawer(same ? null : tab)
  }

  useEffect(() => { if ((isRO || isBound) && ui.kbd) up({ kbd: false }) }, [isRO, isBound, ui.kbd])
  useEffect(() => { const el = scRef.current; if (el && (el.scrollHeight - el.scrollTop - el.clientHeight < 140 || !el.scrollTop)) el.scrollTop = el.scrollHeight }, [frame?.revision, turns.length, frame?.screen])

  const run = async (fn) => { try { return await fn() } catch (e) { const m = errText(e); up({ err: m }); store.toast(m, 'err'); return null } }
  const act = async (p, chk = true) => {
    if (!uid || isRO) return false
    up({ acting: true, err: '' })
    try { const rev = frame?.revision ?? agent?.revision; await sdk.actHerdr({ uid, ...(chk && rev !== undefined ? { expectRevision: rev } : {}), ...p }); return true }
    catch (e) { const m = e?.status === 409 ? '状态已变化，请重试' : errText(e); up({ err: m }); store.toast(m, 'err'); return false }
    finally { up({ acting: false }) }
  }

  const enq = (p) => uid && !isRO && (k.current.q = k.current.q.then(() => sdk.actHerdr({ uid, ...p }).then(() => up({ err: '' })).catch((e) => up({ err: errText(e), kbd: false }))))
  const flushK = () => { clearTimeout(k.current.fl); const b = k.current.buf; if (b) { k.current.buf = ''; enq({ kind: 'text', text: b }) } }
  const pushK = (s) => s && !isRO && (k.current.buf += s, clearTimeout(k.current.fl), k.current.fl = setTimeout(flushK, 40))
  const setKbd = (on) => on ? !isRO && (up({ kbd: true }), setTimeout(() => k.current.el?.focus?.(), 10)) : (flushK(), up({ kbd: false, kval: '' }), k.current.el?.blur?.())

  const sendPrompt = async () => { const text = draft.trim(); if (text && !isRO && !ui.acting && await act({ kind: 'prompt', text }, true)) { setDraft(''); if (uid) drafts.delete(uid) } }
  const focusOrAttach = async (target = agent) => {
    if (!target) return
    setMenu(0)
    if (!target.remote) await run(async () => { await sdk.manageHerdr({ action: 'focus', uid: target.uid }); store.toast('已聚焦 Herdr 窗格', 'ok') })
    else if (target.attachCommand) cpText(target.attachCommand).then(() => store.toast(`已复制：${target.attachCommand}`, 'ok')).catch(() => store.toast(target.attachCommand, 'info'))
  }
  const doRename = (targetUid, raw) => {
    const n = String(raw || '').trim()
    if (!n) return
    void run(async () => { await sdk.manageHerdr({ action: 'rename', uid: targetUid, name: n }); await store.refreshHerdr(); store.toast(`已重命名为 ${n}`, 'ok') })
  }
  const doClose = (targetUid) => {
    clearTimeout(armRef.current); setArmClose(null)
    void run(async () => { await sdk.manageHerdr({ action: 'close-pane', uid: targetUid, confirmed: true }); await store.refreshHerdr(); store.toast('已关闭外部窗格', 'ok') })
  }
  const armRowClose = (targetUid) => {
    clearTimeout(armRef.current)
    setArmClose(targetUid)
    armRef.current = setTimeout(() => setArmClose(null), 3200)
  }
  const doReconnect = async () => {
    up({ ref: true })
    const [r] = await Promise.all([store.refreshHerdr({ discover: '1' }), store.refreshRuns()])
    up({ ref: false })
    store.toast(r?.localOnline ? '已连接本机 Herdr' : '未检测到本机 Herdr，请检查状态或配置 SSH', r?.localOnline ? 'ok' : 'info')
  }

  return (
    <div className="f-root f-wb">
      <aside className="f-inb" aria-label="外部 Agent 收件箱" onKeyDown={(e) => {
        if (rowRen || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
        if (wbMode === 'runs') {
          if (!runOrder.length) return
          e.preventDefault()
          const i = runOrder.findIndex((r) => r.id === snap.activeRunId), n = runOrder[e.key === 'ArrowDown' ? (i + 1) % runOrder.length : (i <= 0 ? runOrder.length : i) - 1]
          if (n) store.selectRun(n.id)
          return
        }
        if (!flat.length) return
        e.preventDefault()
        const i = flat.findIndex((a) => a.uid === uid), n = flat[e.key === 'ArrowDown' ? (i + 1) % flat.length : (i <= 0 ? flat.length : i) - 1]
        if (n) store.watchAgent(n.uid)
      }}>
        <div className="f-bar sm">
          <div className="f-sw"><Glyph name="search" size={12} /><input type="search" className="f-srch" placeholder={wbMode === 'runs' ? '搜索编排…' : '搜索 Agent…'} value={query} onChange={(e) => setQuery(e.target.value)} /></div>
          {!isRO && <Btn icon title={wbMode === 'runs' ? '新建并行编排' : '新建 Agent / Worktree'} onClick={() => store.openPalette({ view: 'create', createMode: wbMode === 'runs' ? 'parallel' : 'single' })}><Glyph name="plus" size={14} /></Btn>}
          <button type="button" className="f-k" title="命令面板" onClick={() => store.openPalette({ view: 'jump' })}>{snap.shortcutLabel}</button>
        </div>
        <div className="f-modebar">
          <Tabs value={wbMode} onChange={store.setWbMode} items={[['threads', '会话'], ['runs', `编排${runCount > 0 ? ` (${runCount})` : ''}`]]} />
        </div>

        {wbMode === 'runs' ? (
          <RunsSidebarList runs={snap.runs} activeRunId={snap.activeRunId} query={query} isRO={isRO}
            onSelect={store.selectRun} onCreate={() => store.openPalette({ view: 'create', createMode: 'parallel' })} />
        ) : (
        <div className="f-sc f-p1" role="listbox" aria-label="Agent 列表">
          {!snap.herdrLoaded ? <Empty s="连接 Herdr…" />
            : !sections.length ? <Empty t={snap.localOnline ? '暂无外部 Agent' : '本机 Herdr 未运行'} s={snap.localOnline ? '按 + 创建 Agent 或 Worktree' : '查看右侧引导或配置 SSH'} />
              : sections.map((sec) => (
                <div key={sec.id} className="f-sec">
                  <div className={`f-shd${sec.warn ? ' w' : ''}`}>
                    <span className="f-tr" title={sec.label}>{sec.label}</span>
                    <span className="f-r">{sec.tag && <span className="f-tag">{sec.tag}</span>}{sec.items.length}</span>
                  </div>
                  {sec.items.map((a) => {
                    const st = classifyAgent(a, snap.seenMap), on = a.uid === uid, tag = STAG[st], armed = armClose === a.uid, editing = rowRen?.uid === a.uid
                    const br = a.worktree?.branch || '', isWt = !!a.worktree?.isLinkedWorktree
                    return (
                      <div key={a.uid} role="option" tabIndex={0} aria-selected={on} className={`f-it${on ? ' on' : ''}${armed ? ' arm' : ''}`}
                        onClick={() => !editing && store.watchAgent(a.uid)}
                        onKeyDown={(e) => !editing && (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), store.watchAgent(a.uid))}>
                        {editing ? (
                          <form className="f-r f-g" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); const v = rowRen.v; setRowRen(null); doRename(a.uid, v) }}>
                            <Field cls="sm f-g" autoFocus v={rowRen.v} set={(v) => setRowRen({ uid: a.uid, v })} onBlur={() => setRowRen(null)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setRowRen(null) }} />
                          </form>
                        ) : (
                          <>
                            <div className="f-r f-it-top">
                              <Dot s={st} /><IconEngine family={a.family} size={13} /><span className="f-itt f-tr" title={a.title || a.paneId}>{cleanAgentTitle(a)}</span>
                              <div className="f-iacts" onClick={(e) => e.stopPropagation()}>
                                <Btn icon xs title={a.remote ? '复制 attach' : '聚焦 Herdr 窗格'} onClick={() => void focusOrAttach(a)}><Glyph name="focus" size={11} /></Btn>
                                {!isRO && <Btn icon xs title="改名" onClick={() => setRowRen({ uid: a.uid, v: a.title || cleanAgentTitle(a) })}><Glyph name="edit" size={11} /></Btn>}
                                {!isRO && (armed
                                  ? <button type="button" className="f-cbtn" onClick={() => doClose(a.uid)}>确认</button>
                                  : <Btn icon xs title="关闭窗格" onClick={() => armRowClose(a.uid)}><Glyph name="close" size={11} /></Btn>)}
                              </div>
                            </div>
                            <div className="f-is">
                              <span className="f-r f-tr">
                                {isWt && <span className="f-wt">WT</span>}
                                {br ? <span className="f-br f-tr" title={br}>{br}</span> : <span className="f-tr">{shortPath(a.cwd) || a.paneId}</span>}
                              </span>
                              {tag ? <span className={tag[0]}>{tag[1]}</span> : a.remote ? <span className="f-tag">SSH</span> : null}
                            </div>
                          </>
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
        </div>
        )}

        <div className="f-if">
          <span className="f-r f-tr"><Dot s={snap.localOnline ? 'running' : 'idle'} /><span className="f-tr">{wbMode === 'runs' ? `${runCount} 编排` : snap.localOnline ? `${summary.total} 会话` : '本机离线'}</span>{isRO && <span className="f-tag">只读</span>}</span>
          <div className="f-r">
            <Btn icon title="刷新" disabled={ui.ref} onClick={() => void doReconnect()}><Glyph name="refresh" size={12} /></Btn>
            <Btn icon title="设置" onClick={() => store.openPalette({ view: 'settings' })}><Glyph name="settings" size={12} /></Btn>
          </div>
        </div>
      </aside>

      <main className="f-cv">
        {wbMode === 'runs' ? (
          <RunsView store={store} snap={snap} isRO={isRO} drawer={drawer} inspectedUid={uid}
            onOpenLane={(l) => { if (l?.uid) { store.watchAgent(l.uid); store.setWbMode('threads') } }}
            onDiffLane={onDiffLane} />
        ) : offlineEmpty ? <OnboardingCard store={store} shortcutLabel={snap.shortcutLabel} busy={ui.ref} onReconnect={() => void doReconnect()} />
          : !uid ? <Empty t="选择一个外部 Agent" s="已绑定展示对话流；未绑定点击即接管终端。" /> : (
          <>
            <header className="f-bar">
              <div className="f-r f-hd-l">
                <Dot s={kind} /><IconEngine family={agent?.family || 'custom'} size={14} />
                {rename !== null ? (
                  <form className="f-g" onSubmit={(e) => { e.preventDefault(); const n = rename; setRename(null); doRename(uid, n) }}>
                    <Field cls="sm" autoFocus v={rename} set={setRename} onBlur={() => setRename(null)} onKeyDown={(e) => e.key === 'Escape' && setRename(null)} />
                  </form>
                ) : <strong className="f-tr" title={agent?.title || uid}>{agent ? cleanAgentTitle(agent) : uid}</strong>}
                {(branch || agent?.cwd) && <span className="f-cwd f-tr" title={agent?.cwd || ''}>{branch ? `${branch} · ${shortPath(agent?.cwd)}` : shortPath(agent?.cwd)}</span>}
              </div>

              <div className="f-r f-hd-r">
                <Btn on={drawer === 'diff'} onClick={() => setDrawer((d) => (d === 'diff' ? null : 'diff'))}>
                  <Glyph name="diff" size={12} />Diff{diffN > 0 && <span className="f-dpill">· {diffN}</span>}
                </Btn>
                <Btn on={drawer === 'judge'} onClick={() => setDrawer((d) => (d === 'judge' ? null : 'judge'))}>
                  <Glyph name="shield" size={12} />审查
                </Btn>
                <Btn on={drawer === 'timeline'} onClick={() => setDrawer((d) => (d === 'timeline' ? null : 'timeline'))}>
                  <Glyph name="history" size={12} />回溯
                </Btn>
                <Btn on={drawer === 'terminal'} onClick={() => setDrawer((d) => (d === 'terminal' ? null : 'terminal'))}>
                  <Glyph name="terminal" size={12} />终端
                </Btn>
                <div className="f-rel" ref={mRef}>
                  <Btn icon aria-label="更多操作" onClick={() => setMenu((m) => (m ? 0 : 1))}><Glyph name="more" size={14} /></Btn>
                  {menu > 0 && (
                    <div className="f-pop" role="menu">
                      {[
                        [agent?.remote ? '复制 attach' : 'Herdr 聚焦', () => void focusOrAttach(agent)],
                        ['导入 DSH', () => { setMenu(0); up({ acting: true }); void run(async () => { const r = await sdk.importHerdr({ uid }); if (r?.binding) { store.upsertBinding(r.binding); getUiWorkspace()?.openSession?.(r.binding.sessionId); store.toast('已导入至 DSH 会话', 'ok', { label: '打开会话', run: () => getUiWorkspace()?.openSession?.(r.binding.sessionId) }) } }).finally(() => up({ acting: false })) }, ui.acting],
                        ...(!isRO ? [
                          ['改名', () => { setMenu(0); setRename(agent?.title || '') }],
                          ['中断 (Ctrl+C)', () => { setMenu(0); void act({ kind: 'keys', keys: ['ctrl+c'] }, false).then((ok) => ok && store.toast('已发送中断信号 (Ctrl+C)', 'info')) }],
                          [menu === 2 ? '确认关闭窗格' : '关闭窗格…', () => (menu === 2 ? (setMenu(0), doClose(uid)) : setMenu(2)), false, true],
                        ] : []),
                      ].map(([lbl, fn, dis, err]) => <MRow key={lbl} disabled={!!dis} err={!!err} onClick={fn}>{lbl}</MRow>)}
                    </div>
                  )}
                </div>
              </div>
            </header>

            <Ban err={ui.err} />

            <div ref={scRef} className={isBound ? 'f-sc f-p3' : 'f-c f-g f-p2 f-ovh'}>
              {snap.frameLoading && !frame ? <Empty s="读取会话…" />
                : frame?.ok === false ? <Empty t={frame.error || '外部 Agent 不可用'} s="检查连接或刷新重试" />
                  : isBound ? (
                    <div className="f-st">
                      {!turns.length ? <Empty s="会话已绑定 · 发送消息开始交互" /> : turns.map((t, i) => (
                        <div key={i} className={`f-msg${t.role === 'user' ? ' u' : ''}`}>
                          {t.role === 'user' ? <div className="f-bub">{t.text}</div> : (
                            <div className="f-c">
                              {t.reasoning && <details className="f-fold"><summary>思考过程</summary><div className="f-fb f-pre">{t.reasoning}</div></details>}
                              {t.tools?.length > 0 && <details className="f-fold"><summary>已执行 {t.tools.length} 项工具</summary><div className="f-fb">{t.tools.map((tl, j) => <div key={j} className="f-tl"><code>{tl.name}</code>{tl.summary && <span className="f-tr">{String(tl.summary).slice(0, 72)}</span>}</div>)}</div></details>}
                              {t.text && <div className="f-md"><DshMarkdown text={t.text} /></div>}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className={`f-tm${ui.kbd ? ' k' : ''}`} onClick={() => setKbd(true)}>
                      <div className="f-tbar" onClick={(e) => e.stopPropagation()}>
                        <span className="f-r f-tr"><Dot s={ui.kbd ? 'running' : 'idle'} /><span className="f-m f-tr">{isRO ? '只读终端视图' : ui.kbd ? '键盘已接管 · Esc 直通 · Ctrl+Shift+Esc 释放' : '点击终端画面接管键盘输入'}</span></span>
                        {!isRO && <Pill on={ui.kbd} onClick={() => setKbd(!ui.kbd)}>{ui.kbd ? '释放键盘' : '接管键盘'}</Pill>}
                      </div>
                      <input ref={(el) => { k.current.el = el }} type="text" className="f-ks" aria-label="终端键盘输入" disabled={isRO} value={ui.kval}
                        onFocus={() => !isRO && up({ kbd: true })} onBlur={() => setKbd(false)}
                        onCompositionStart={() => { k.current.comp = true }}
                        onCompositionEnd={(e) => { k.current.comp = false; const t = e.data || e.currentTarget.value; up({ kval: '' }); if (t) pushK(t) }}
                        onChange={(e) => { const v = e.target.value; if (k.current.comp) { up({ kval: v }); return } up({ kval: '' }); if (v) pushK(v) }}
                        onPaste={(e) => { const c = e.clipboardData?.getData('text'); if (c) { e.preventDefault(); flushK(); enq({ kind: 'text', text: c }) } }}
                        onKeyDown={(e) => { if (k.current.comp) return; if (e.ctrlKey && e.shiftKey && e.key === 'Escape') { e.preventDefault(); setKbd(false); return } const mk = mapKey(e); if (mk) { e.preventDefault(); flushK(); enq({ kind: 'keys', keys: [mk] }) } }}
                      />
                      <AnsiScreen text={frame?.screen || ''} />
                      {frame?.truncated && <div className="f-m">可见屏快照 · 完整滚动请聚焦 Herdr</div>}
                    </div>
                  )}
            </div>

            {opts.length > 0 && (
              <div className="f-ap" role="region" aria-label="审批">
                <strong>{frame?.approval?.question || frame?.approvalQuestion || '等待确认操作'}</strong>
                <div className="f-r f-w">{opts.map((o) => <Btn key={o.key} pri={!o.danger} err={o.danger} disabled={isRO || ui.acting} onClick={() => void act({ kind: 'answer', keys: o.sendKeys || [o.key, 'enter'] }, true)}>{o.key}. {o.label}</Btn>)}</div>
              </div>
            )}

            {isBound && (
              <div className="f-comp">
                <div className="f-cbox">
                  <textarea className="f-cin" rows={2} disabled={isRO || ui.acting}
                    placeholder={isRO ? '只读观察模式' : '回复外部 Agent…'} value={draft}
                    onChange={(e) => { const v = e.target.value; setDraft(v); if (uid) { if (v) drafts.set(uid, v); else drafts.delete(uid) } }}
                    onCompositionStart={() => { k.current.dComp = true }} onCompositionEnd={() => { k.current.dComp = false }}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !k.current.dComp) { e.preventDefault(); void sendPrompt() } }}
                  />
                  <div className="f-cfoot">
                    <span className="f-m">{isRO ? '只读观察' : 'Enter 发送 · Shift+Enter 换行'}</span>
                    <Btn pri disabled={isRO || ui.acting || !draft.trim()} onClick={() => void sendPrompt()}>{ui.acting ? '发送中…' : '发送'}</Btn>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </main>

      <InspectorDrawer mode={drawer} uid={uid} agent={agent} frame={frame} sdk={sdk} store={store} isRO={isRO} presets={snap.presets} diffFocus={snap.diffFocus} runContext={runContext} onSwitchMode={setDrawer} onClose={() => setDrawer(null)} onFocusOrAttach={() => focusOrAttach(agent)} />
    </div>
  )
}
