/** T3 Code 3-zone External Agent Workbench: Left Inbox (248px) | Center Smart Canvas | Right Inspector Drawer. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { classifyAgent, sortAgents, summarizeAttention } from '../shared/attention.js'
import { Ban, Btn, cleanAgentTitle, cpText, Dot, DshMarkdown, Empty, ensureStyles, errText, Field, Glyph, IconEngine, MRow, Pill, useObj } from './icons.jsx'
import { AnsiScreen, InspectorDrawer } from './inspector.jsx'
import { useFleetStore } from './store.js'

const drafts = new Map()
const SKEYS = new Set(['Enter', 'Backspace', 'Escape', 'Delete', 'Home', 'End', 'PageUp', 'PageDown'])
const STAG = { 'needs-you': ['f-wn', '待确认'], running: ['f-ok', '运行中'], 'unread-done': ['f-ac', '新完成'] }
const mapKey = (e) => e.ctrlKey && !e.metaKey && !e.altKey
  ? (e.key.length === 1 && /[a-z]/i.test(e.key) ? `ctrl+${e.key.toLowerCase()}` : (e.key === '[' || e.key === 'Escape' ? 'ctrl+[' : null))
  : e.key === 'Tab' ? (e.shiftKey ? 'shift+tab' : 'tab') : e.key.startsWith('Arrow') ? e.key.slice(5).toLowerCase() : SKEYS.has(e.key) ? e.key.toLowerCase() : null
const shortPath = (p) => { const s = String(p || '').replace(/\/+$/, '').split('/').filter(Boolean); return s.length <= 2 ? (p || '') : s.slice(-2).join('/') }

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
  const [rename, setRename] = useState(null), [draft, setDraft] = useState('')
  const [ui, up] = useObj({ acting: false, err: '', msg: '', ref: false, kbd: false, kval: '' })
  const k = useRef({ el: null, q: Promise.resolve(), buf: '', fl: null, comp: false, dComp: false }), scRef = useRef(null), mRef = useRef(null)

  useEffect(() => { ensureStyles(); void store.refreshHerdr({ discover: '1' }); return () => store.watchAgent(null) }, [store])

  const sections = useMemo(() => buildSections(snap.agents, snap.workspaces, snap.seenMap, query), [snap.agents, snap.workspaces, snap.seenMap, query])
  const flat = useMemo(() => sections.flatMap((s) => s.items), [sections])
  const summary = useMemo(() => summarizeAttention(snap.agents, snap.seenMap), [snap.agents, snap.seenMap])
  const uid = useMemo(() => (snap.selectedUid && snap.agents.some((a) => a.uid === snap.selectedUid) ? snap.selectedUid : (flat[0]?.uid || snap.agents[0]?.uid || null)), [snap.selectedUid, snap.agents, flat])

  useEffect(() => { store.watchAgent(uid) }, [store, uid])
  useEffect(() => { setDraft(uid ? (drafts.get(uid) || '') : ''); k.current.buf = ''; clearTimeout(k.current.fl); setRename(null); setMenu(0); up({ kbd: false, kval: '', err: '', msg: '' }) }, [uid])
  useEffect(() => { if (!menu) return; const h = (e) => !mRef.current?.contains(e.target) && setMenu(0); window.addEventListener('mousedown', h); return () => window.removeEventListener('mousedown', h) }, [menu])

  const frame = snap.activeFrame?.uid === uid ? snap.activeFrame : null, agent = frame?.agent || snap.agents.find((a) => a.uid === uid) || null
  const kind = classifyAgent(agent, snap.seenMap), isRO = snap.writePolicy === 'read-only', isBound = !!frame?.transcriptBound
  const turns = frame?.turns || [], opts = Array.isArray(frame?.options) ? frame.options : (frame?.approval?.options || [])
  const diffN = frame?.diffSummary?.files ?? frame?.diffSummary?.count ?? (Array.isArray(frame?.diffSummary) ? frame.diffSummary.length : 0)
  const branch = agent?.worktree?.branch || frame?.diffSummary?.branch || ''

  useEffect(() => { if ((isRO || isBound) && ui.kbd) up({ kbd: false }) }, [isRO, isBound, ui.kbd])
  useEffect(() => { const el = scRef.current; if (el && (el.scrollHeight - el.scrollTop - el.clientHeight < 140 || !el.scrollTop)) el.scrollTop = el.scrollHeight }, [frame?.revision, turns.length, frame?.screen])

  const toast = (msg) => { up({ msg }); setTimeout(() => up({ msg: '' }), 2400) }
  const run = async (fn) => { try { return await fn() } catch (e) { up({ err: errText(e) }); return null } }
  const act = async (p, chk = true) => {
    if (!uid || isRO) return false
    up({ acting: true, err: '' })
    try { const rev = frame?.revision ?? agent?.revision; await sdk.actHerdr({ uid, ...(chk && rev !== undefined ? { expectRevision: rev } : {}), ...p }); return true }
    catch (e) { up({ err: e?.status === 409 ? '状态已变化，请重试' : errText(e) }); return false }
    finally { up({ acting: false }) }
  }

  const enq = (p) => uid && !isRO && (k.current.q = k.current.q.then(() => sdk.actHerdr({ uid, ...p }).then(() => up({ err: '' })).catch((e) => up({ err: errText(e), kbd: false }))))
  const flushK = () => { clearTimeout(k.current.fl); const b = k.current.buf; if (b) { k.current.buf = ''; enq({ kind: 'text', text: b }) } }
  const pushK = (s) => s && !isRO && (k.current.buf += s, clearTimeout(k.current.fl), k.current.fl = setTimeout(flushK, 40))
  const setKbd = (on) => on ? !isRO && (up({ kbd: true }), setTimeout(() => k.current.el?.focus?.(), 10)) : (flushK(), up({ kbd: false, kval: '' }), k.current.el?.blur?.())

  const sendPrompt = async () => { const text = draft.trim(); if (text && !isRO && !ui.acting && await act({ kind: 'prompt', text }, true)) { setDraft(''); if (uid) drafts.delete(uid) } }
  const focusOrAttach = async () => {
    if (!agent) return
    setMenu(0)
    if (!agent.remote) await run(async () => { await sdk.manageHerdr({ action: 'focus', uid }); toast('已聚焦 Herdr 窗格') })
    else if (agent.attachCommand) cpText(agent.attachCommand).then(() => toast(`已复制：${agent.attachCommand}`)).catch(() => toast(agent.attachCommand))
  }

  return (
    <div className="f-root f-wb">
      <aside className="f-inb" aria-label="外部 Agent 收件箱" onKeyDown={(e) => {
        if (!flat.length || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
        e.preventDefault()
        const i = flat.findIndex((a) => a.uid === uid), n = flat[e.key === 'ArrowDown' ? (i + 1) % flat.length : (i <= 0 ? flat.length : i) - 1]
        if (n) store.watchAgent(n.uid)
      }}>
        <div className="f-bar sm">
          <div className="f-sw"><Glyph name="search" size={12} /><input type="search" className="f-srch" placeholder="搜索 Agent…" value={query} onChange={(e) => setQuery(e.target.value)} /></div>
          {!isRO && <Btn icon title="新建 Agent / Worktree" onClick={() => store.openPalette({ view: 'create' })}><Glyph name="plus" size={14} /></Btn>}
          <button type="button" className="f-k" title="命令面板" onClick={() => store.openPalette({ view: 'jump' })}>{snap.shortcutLabel}</button>
        </div>

        <div className="f-sc f-p1" role="listbox" aria-label="Agent 列表">
          {!snap.herdrLoaded ? <Empty s="连接 Herdr…" />
            : !sections.length ? <Empty t={snap.localOnline ? '暂无外部 Agent' : '未检测到本机 Herdr'} s={snap.localOnline ? '按 + 创建 Agent 或 Worktree' : '启动 Herdr 或配置 SSH'} />
              : sections.map((sec) => (
                <div key={sec.id} className="f-sec">
                  <div className={`f-shd${sec.warn ? ' w' : ''}`}>
                    <span className="f-tr" title={sec.label}>{sec.label}</span>
                    <span className="f-r">{sec.tag && <span className="f-tag">{sec.tag}</span>}{sec.items.length}</span>
                  </div>
                  {sec.items.map((a) => {
                    const st = classifyAgent(a, snap.seenMap), on = a.uid === uid, tag = STAG[st]
                    return (
                      <button key={a.uid} type="button" role="option" aria-selected={on} className={`f-it${on ? ' on' : ''}`} onClick={() => store.watchAgent(a.uid)}>
                        <div className="f-r"><Dot s={st} /><IconEngine family={a.family} size={13} /><span className="f-itt f-tr" title={a.title || a.paneId}>{cleanAgentTitle(a)}</span></div>
                        <div className="f-is">
                          <span className="f-tr">{a.worktree?.branch || (a.worktree?.isLinkedWorktree ? 'WT' : shortPath(a.cwd) || a.paneId)}</span>
                          {tag ? <span className={tag[0]}>{tag[1]}</span> : a.remote ? <span>SSH</span> : null}
                        </div>
                      </button>
                    )
                  })}
                </div>
              ))}
        </div>

        <div className="f-if">
          <span className="f-r f-tr"><Dot s={snap.localOnline ? 'running' : 'idle'} /><span className="f-tr">{snap.localOnline ? `${summary.total} 会话` : '本机离线'}</span>{isRO && <span className="f-tag">只读</span>}</span>
          <div className="f-r">
            <Btn icon title="刷新" disabled={ui.ref} onClick={async () => { up({ ref: true }); await store.refreshHerdr({ discover: '1' }); up({ ref: false }) }}><Glyph name="refresh" size={12} /></Btn>
            <Btn icon title="设置" onClick={() => store.openPalette({ view: 'settings' })}><Glyph name="settings" size={12} /></Btn>
          </div>
        </div>
      </aside>

      <main className="f-cv">
        {!uid ? <Empty t="选择一个外部 Agent" s="已绑定展示对话流；未绑定点击即接管终端。" /> : (
          <>
            <header className="f-bar">
              <div className="f-r f-hd-l">
                <Dot s={kind} /><IconEngine family={agent?.family || 'custom'} size={14} />
                {rename !== null ? (
                  <form className="f-g" onSubmit={(e) => { e.preventDefault(); const n = rename.trim(); setRename(null); if (n) void run(async () => { await sdk.manageHerdr({ action: 'rename', uid, name: n }); await store.refreshHerdr() }) }}>
                    <Field cls="sm" autoFocus v={rename} set={setRename} onBlur={() => setRename(null)} onKeyDown={(e) => e.key === 'Escape' && setRename(null)} />
                  </form>
                ) : <strong className="f-tr" title={agent?.title || uid}>{agent ? cleanAgentTitle(agent) : uid}</strong>}
                {(branch || agent?.cwd) && <span className="f-cwd f-tr" title={agent?.cwd || ''}>{branch ? `${branch} · ${shortPath(agent?.cwd)}` : shortPath(agent?.cwd)}</span>}
              </div>

              <div className="f-r f-hd-r">
                {[['diff', `Diff${diffN > 0 ? ` ${diffN}` : ''}`], ['terminal', '终端']].map(([m, l]) => <Btn key={m} on={drawer === m} onClick={() => setDrawer((d) => (d === m ? null : m))}><Glyph name={m} size={12} />{l}</Btn>)}
                <div className="f-rel" ref={mRef}>
                  <Btn icon aria-label="更多操作" onClick={() => setMenu((m) => (m ? 0 : 1))}><Glyph name="more" size={14} /></Btn>
                  {menu > 0 && (
                    <div className="f-pop" role="menu">
                      {[
                        [agent?.remote ? '复制 attach' : 'Herdr 聚焦', () => void focusOrAttach()],
                        ['导入 DSH', () => { setMenu(0); up({ acting: true }); void run(async () => { const r = await sdk.importHerdr({ uid }); if (r?.binding) { store.upsertBinding(r.binding); getUiWorkspace()?.openSession?.(r.binding.sessionId) } }).finally(() => up({ acting: false })) }, ui.acting],
                        ...(!isRO ? [
                          ['改名', () => { setMenu(0); setRename(agent?.title || '') }],
                          ['中断 (Ctrl+C)', () => { setMenu(0); void act({ kind: 'keys', keys: ['ctrl+c'] }, false) }],
                          [menu === 2 ? '确认关闭窗格' : '关闭窗格…', () => (menu === 2 ? (setMenu(0), void run(async () => { await sdk.manageHerdr({ action: 'close-pane', uid, confirmed: true }); await store.refreshHerdr() })) : setMenu(2)), false, true],
                        ] : []),
                      ].map(([lbl, fn, dis, err]) => <MRow key={lbl} disabled={!!dis} err={!!err} onClick={fn}>{lbl}</MRow>)}
                    </div>
                  )}
                </div>
              </div>
            </header>

            <Ban err={ui.err} msg={ui.msg} />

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

      <InspectorDrawer mode={drawer} uid={uid} agent={agent} frame={frame} sdk={sdk} onSwitchMode={setDrawer} onClose={() => setDrawer(null)} onFocusOrAttach={focusOrAttach} />
    </div>
  )
}
