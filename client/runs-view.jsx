/** Cindy Orca Parallel Fleet Run Board: Left Run Rail + Center Mission Board & 1-Click Lane Triage. */
import { useEffect, useMemo } from 'react'
import { Ban, Btn, cleanAgentTitle, Dot, Empty, errText, Field, formatRelativeTime, Glyph, IconEngine, PrBadge, shortPath, useObj } from './icons.jsx'

export const RUN_TEMPLATES = Object.freeze([
  {
    id: 'fullstack', label: '前后端并行 (2 路)', chip: '前后端并行', title: '前后端并行开发', desc: '服务端 API 与前端界面双 Worktree 并行交付',
    lanes: [
      { name: 'backend', kind: 'codex', prompt: '实现后端 API 与契约单测，确保接口向后兼容' },
      { name: 'frontend', kind: 'claude', prompt: '实现前端界面与交互状态，完成构建与视觉核验' },
    ],
  },
  {
    id: 'impl-verify', label: '实现 + 独立验证 (2 路)', chip: '开发+验证', title: '实现与独立验证', desc: '主开发泳道配独立验证员交叉审计回归',
    lanes: [
      { name: 'implementer', kind: 'codex', prompt: '完成核心功能实现、边界处理与基础单元测试' },
      { name: 'verifier', kind: 'agy', prompt: '独立审计接口一致性、边界用例与回归风险' },
    ],
  },
  {
    id: 'three-way', label: '三路并发开发 (3 路)', chip: '三路并发', title: '三路并发交付', desc: '核心、界面、验证三路 Worktree 同步推进',
    lanes: [
      { name: 'core', kind: 'codex', prompt: '负责核心引擎、数据契约与状态层实现' },
      { name: 'ui', kind: 'claude', prompt: '负责界面组件、主题对比与交互体验打磨' },
      { name: 'qa', kind: 'agy', prompt: '负责端到端测试、守卫核验与文档更新' },
    ],
  },
])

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
  }
}

function laneVisual(lane, hasOpts) {
  const att = String(lane?.attention || '').toLowerCase(), st = String(lane?.status || lane?.state || '').toLowerCase()
  if (hasOpts || att === 'needs-you' || st === 'waiting' || st === 'approval') return { dot: 'needs-you', cls: 'f-wn', label: '待审批', warn: true }
  if (lane?.error || st === 'error' || st === 'failed') return { dot: 'err', cls: 'f-er', label: '异常' }
  if (att === 'running' || st === 'running' || st === 'working' || st === 'creating' || st === 'pending') return { dot: 'running', cls: 'f-ok', label: st === 'creating' ? '启动中' : '运行中' }
  if (att === 'done' || att === 'unread-done' || st === 'done' || st === 'completed') return { dot: 'done', cls: 'f-ok', label: '已完成' }
  if (att === 'offline' || st === 'offline' || st === 'closed' || st === 'archived') return { dot: 'idle', cls: 'f-m', label: '已结束' }
  return { dot: 'idle', cls: 'f-m', label: '空闲' }
}

export function RunsSidebarList({ runs, activeRunId, query, isRO, onSelect, onCreate }) {
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = (runs || []).filter((r) => !q || `${r.title || ''} ${r.repoCwd || ''} ${r.baseRef || ''} ${(r.lanes || []).map((l) => `${l.name} ${l.branch || ''}`).join(' ')}`.toLowerCase().includes(q))
    return [...list.filter((r) => !r.archived), ...list.filter((r) => r.archived)]
  }, [runs, query])

  return (
    <div className="f-sc f-p1" role="listbox" aria-label="并行编排列表">
      {!isRO && <button type="button" className="f-b pri f-run-new" onClick={onCreate}><Glyph name="plus" size={12} />新建编排</button>}
      {!filtered.length ? <Empty t={query.trim() ? '无匹配编排' : '暂无并行编排'} s="从右侧模板或 + 新建编排一键启动多路 Worktree" /> : filtered.map((r) => {
        const s = runStats(r), on = r.id === activeRunId, pct = s.total > 0 ? Math.min(100, Math.round((s.done / s.total) * 100)) : 0
        const dot = s.needsYou > 0 ? 'needs-you' : s.running > 0 ? 'running' : s.total > 0 && s.done >= s.total ? 'done' : 'idle'
        const pCls = s.needsYou > 0 ? 'w' : s.total > 0 && s.done >= s.total ? 'ok' : ''
        return (
          <div key={r.id} role="option" tabIndex={0} aria-selected={on} className={`f-it${on ? ' on' : ''}`}
            onClick={() => onSelect(r.id)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect(r.id))}>
            <div className="f-r f-it-top">
              <Dot s={dot} /><span className="f-itt f-tr" title={r.title}>{r.title || '未命名编排'}</span>
              {r.archived ? <span className="f-tag">归档</span> : r.createdAt ? <span className="f-m">{formatRelativeTime(r.createdAt)}</span> : null}
            </div>
            <div className="f-r f-rprog">
              <span className="f-prog"><i className={`f-prog-f${pCls ? ` ${pCls}` : ''}`} style={{ width: `${pct}%` }} /></span>
              <span className="f-cwd f-m">{s.done}/{s.total}</span>
            </div>
            <div className="f-is">
              {s.needsYou > 0 ? <span className="f-wn">待确认 {s.needsYou}</span>
                : s.running > 0 ? <span className="f-ok">运行中 {s.running}</span>
                  : <span className="f-tr">{shortPath(r.repoCwd) || r.baseRef || '编排'}</span>}
              {(s.added > 0 || s.removed > 0) ? <span className="f-r f-cwd">{s.added > 0 && <span className="f-ok">+{s.added}</span>}{s.removed > 0 && <span className="f-er">-{s.removed}</span>}</span>
                : s.changedFiles > 0 ? <span className="f-tag">{s.changedFiles} 文件</span> : null}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function RunsView({ store, snap, isRO, drawer, inspectedUid, onOpenLane, onDiffLane }) {
  const { sdk } = store
  const run = useMemo(() => snap.runs.find((r) => r.id === snap.activeRunId) || snap.runs.find((r) => !r.archived) || snap.runs[0] || null, [snap.runs, snap.activeRunId])
  const [st, up] = useObj({ bcast: '', busy: '', err: '', cleanOpen: false, rmWt: false, armDel: false })
  useEffect(() => { up({ bcast: '', err: '', cleanOpen: false, rmWt: false, armDel: false }) }, [run?.id])
  const openTpl = (template) => store.openPalette({ view: 'create', createMode: 'parallel', ...(template ? { template } : {}) })

  if (!run) {
    return (
      <div className="f-onb f-onb--wide">
        <div className="f-r">
          <span className="f-onb-ic"><Glyph name="layers" size={18} /></span>
          <div className="f-c"><strong className="f-onb-t">并行 Fleet 编排看板</strong><span className="f-m">多泳道 Git Worktree 隔离 · 统一审批与指令广播</span></div>
        </div>
        <p className="f-onb-p">一键编排 2–6 路外部 Agent（AGY / Claude / Codex / Pi / OpenCode），在单块任务板实时审阅 Diff、批量处理审批与广播指令。</p>
        <div className="f-tpls">
          {RUN_TEMPLATES.map((tpl) => (
            <button key={tpl.id} type="button" className="f-tpl" disabled={isRO} onClick={() => openTpl(tpl.id)}>
              <strong>{tpl.label}</strong><span className="f-m">{tpl.desc}</span>
            </button>
          ))}
        </div>
        <div className="f-r f-w">
          <Btn pri disabled={isRO} onClick={() => openTpl(null)}><Glyph name="plus" size={12} />自定义多路编排</Btn>
          <Btn onClick={() => store.setWbMode('threads')}>返回单个会话</Btn>
        </div>
      </div>
    )
  }

  const s = runStats(run), lanes = run.lanes || [], hasWt = !!(run.createWorktrees || lanes.some((l) => l.worktree?.isLinkedWorktree))
  const exec = async (key, fn) => {
    up({ busy: key, err: '' })
    try { return await fn() } catch (e) { const m = errText(e); up({ err: m }); store.toast(m, 'err'); return null } finally { up({ busy: '' }) }
  }
  const doBroadcast = (e) => {
    e.preventDefault(); const text = st.bcast.trim()
    if (!text || isRO || st.busy || run.archived) return
    void exec('broadcast', async () => {
      const r = await sdk.actRun(run.id, { action: 'broadcast', text })
      const res = Array.isArray(r?.results) ? r.results : []
      const sent = res.filter((x) => x.ok).length, fail = res.find((x) => x && x.ok === false && x.error)
      if (r?.run) store.upsertRun(r.run); up({ bcast: '' })
      if (!sent && fail) { up({ err: fail.error }); store.toast(fail.error, 'err') }
      else store.toast(sent ? `已向 ${sent} 条泳道广播指令${fail ? '（部分失败）' : ''}` : '暂无在线泳道接收广播', sent ? (fail ? 'info' : 'ok') : 'info')
    })
  }
  const doInterrupt = () => !isRO && !st.busy && void exec('interrupt', async () => {
    const r = await sdk.actRun(run.id, { action: 'interrupt' })
    if (r?.run) store.upsertRun(r.run); store.toast('已向活跃泳道发送中断信号', 'info')
  })
  const doCleanup = () => !isRO && !st.busy && void exec('cleanup', async () => {
    const r = await sdk.actRun(run.id, { action: 'cleanup', confirmed: true, closePanes: true, removeWorktrees: st.rmWt })
    const fail = (r?.results || []).find((x) => x && x.ok === false && x.error)
    if (r?.run) store.upsertRun(r.run); up({ cleanOpen: false, rmWt: false })
    void store.refreshHerdr(); void store.refreshRuns()
    if (fail) { up({ err: fail.error }); store.toast(`清理失败：${fail.error}`, 'err') }
    else store.toast(st.rmWt ? '已清理编排窗格并移除关联 Worktree' : '已清理编排窗格', 'ok')
  })
  const doDelete = () => !isRO && !st.busy && void exec('delete', async () => {
    await sdk.deleteRun(run.id); store.removeRun(run.id); store.toast('已删除编排记录', 'ok')
  })
  const answerLane = (lane, opt) => !isRO && lane.uid && !st.busy && void exec(`ans:${lane.id}:${opt.key}`, async () => {
    await sdk.actHerdr({ uid: lane.uid, kind: 'answer', keys: opt.sendKeys || [opt.key, 'enter'] })
    void store.refreshRuns(); store.toast(`已向 ${lane.name} 发送：${opt.label}`, 'ok')
  })

  return (
    <>
      <header className="f-bar">
        <div className="f-r f-hd-l">
          <Glyph name="layers" size={14} /><strong className="f-tr" title={run.title}>{run.title}</strong>
          {run.repoCwd && <span className="f-cwd f-tr" title={run.repoCwd}>{shortPath(run.repoCwd)}</span>}
          {run.baseRef && <span className="f-tag f-br">{run.baseRef}</span>}
          {run.createWorktrees && <span className="f-wt">WT</span>}
          {run.archived && <span className="f-tag">已归档</span>}
        </div>
        <div className="f-r f-hd-r">
          {!run.archived ? (
            <>
              <Btn disabled={isRO || !!st.busy || !(s.running > 0)} onClick={doInterrupt}><Glyph name="stop" size={11} />{st.busy === 'interrupt' ? '中断中…' : '全部中断'}</Btn>
              <Btn err on={st.cleanOpen} disabled={isRO || !!st.busy} onClick={() => up({ cleanOpen: !st.cleanOpen })}><Glyph name="trash" size={11} />清理</Btn>
            </>
          ) : !isRO && (st.armDel
            ? <Btn err disabled={!!st.busy} onClick={doDelete}>{st.busy === 'delete' ? '删除中…' : '确认删除'}</Btn>
            : <Btn disabled={!!st.busy} onClick={() => up({ armDel: true })}><Glyph name="trash" size={11} />删除记录</Btn>)}
        </div>
      </header>

      {st.cleanOpen && (
        <div className="f-cleanbar" role="region" aria-label="确认清理编排">
          <div className="f-r f-w">
            <span className="f-er"><strong>清理全部泳道窗格</strong></span>
            {hasWt && <label className="f-chk"><input type="checkbox" checked={st.rmWt} onChange={(e) => up({ rmWt: e.target.checked })} />同时删除关联 Git Worktree</label>}
          </div>
          <div className="f-r">
            <Btn disabled={!!st.busy} onClick={() => up({ cleanOpen: false, rmWt: false })}>取消</Btn>
            <Btn err disabled={!!st.busy} onClick={doCleanup}>{st.busy === 'cleanup' ? '清理中…' : '确认清理'}</Btn>
          </div>
        </div>
      )}

      <div className="f-rsub">
        <div className="f-r f-w f-btw">
          <div className="f-r f-w">
            <span className={`f-tag${s.running > 0 ? ' f-ok' : ''}`}>运行中 {s.running}</span>
            <span className={`f-tag${s.needsYou > 0 ? ' f-wn' : ''}`}>待审批 {s.needsYou}</span>
            <span className={`f-tag${s.total > 0 && s.done >= s.total ? ' f-ok' : ''}`}>已完成 {s.done}/{s.total}</span>
            <span className="f-tag">变更文件 {s.changedFiles}</span>
            {(s.added > 0 || s.removed > 0) && <span className="f-r f-cwd">{s.added > 0 && <span className="f-ok">+{s.added}</span>}{s.removed > 0 && <span className="f-er">-{s.removed}</span>}</span>}
          </div>
          {!isRO && <Btn onClick={() => openTpl(null)}><Glyph name="plus" size={11} />新建编排</Btn>}
        </div>
        {!run.archived && (
          <form className="f-bcast" onSubmit={doBroadcast}>
            <Field cls="sm f-g" ph={isRO ? '只读策略下已禁用广播' : '向全部泳道追加指令…'} v={st.bcast} set={(bcast) => up({ bcast })} disabled={isRO || !!st.busy} />
            <Btn pri type="submit" disabled={isRO || !!st.busy || !st.bcast.trim()}><Glyph name="send" size={11} />{st.busy === 'broadcast' ? '广播中…' : '广播'}</Btn>
          </form>
        )}
      </div>

      <Ban err={st.err} />

      <div className="f-sc f-p2">
        <div className={`f-lgrid${drawer ? ' has-d' : ''}`}>
          {lanes.map((lane) => {
            const live = lane.uid ? snap.agents.find((a) => a.uid === lane.uid) : null
            const opts = Array.isArray(lane.options) ? lane.options : (lane.approval?.options || [])
            const vis = laneVisual(lane, opts.length > 0), ds = lane.diffSummary || live?.diffSummary || null
            const filesN = ds?.changedCount ?? ds?.files ?? ds?.count ?? 0, addN = ds?.added ?? 0, delN = ds?.removed ?? 0
            const pr = lane.pr || ds?.pr || null, br = lane.branch || lane.worktree?.branch || live?.worktree?.branch || ''
            const isWt = Boolean(lane.worktree?.isLinkedWorktree || live?.worktree?.isLinkedWorktree || run.createWorktrees)
            const selDiff = drawer === 'diff' && !!lane.uid && inspectedUid === lane.uid
            return (
              <article key={lane.id || lane.name} className={`f-lcard${vis.warn ? ' f-lcard--warn' : ''}${selDiff ? ' f-lcard--sel' : ''}`}>
                <div className="f-r f-btw">
                  <div className="f-r f-hd-l"><Dot s={vis.dot} /><IconEngine family={lane.kind || live?.family || 'custom'} size={14} /><strong className="f-tr" title={lane.name}>{lane.name}</strong></div>
                  <span className={`${vis.cls} f-hd-r`}>{vis.label}</span>
                </div>
                <div className="f-r f-w">
                  {isWt && <span className="f-wt">WT</span>}
                  {br && <span className="f-tag f-br f-tr" title={br}>{br}</span>}
                  <PrBadge pr={pr} />
                  {(filesN > 0 || addN > 0 || delN > 0) && (
                    <span className="f-r f-tag f-cwd">{filesN > 0 && <span>{filesN} 文件</span>}{addN > 0 && <span className="f-ok">+{addN}</span>}{delN > 0 && <span className="f-er">-{delN}</span>}</span>
                  )}
                </div>
                {lane.error ? <div className="f-er f-m">{lane.error}</div> : lane.prompt ? <div className="f-lpr" title={lane.prompt}>{lane.prompt}</div> : null}
                {opts.length > 0 && (
                  <div className="f-lap" role="region" aria-label={`${lane.name} 审批`}>
                    <span className="f-wn">{lane.approval?.question || '等待确认操作'}</span>
                    <div className="f-r f-w">{opts.map((o) => <Btn key={o.key} pri={!o.danger} err={o.danger} disabled={isRO || !lane.uid || !!st.busy} onClick={() => answerLane(lane, o)}>{o.key}. {o.label}</Btn>)}</div>
                  </div>
                )}
                <div className="f-lfoot">
                  <span className="f-m f-tr f-hd-l" title={lane.cwd || live?.cwd || ''}>{live ? cleanAgentTitle(live) : (lane.title || shortPath(lane.cwd) || '等待分配窗格')}</span>
                  <div className="f-r f-hd-r">
                    <Btn disabled={!lane.uid} onClick={() => onOpenLane(lane)}>打开会话</Btn>
                    <Btn on={selDiff} disabled={!lane.uid} onClick={() => onDiffLane(lane)}><Glyph name="diff" size={11} />看 Diff{filesN > 0 ? ` · ${filesN}` : ''}</Btn>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      </div>
    </>
  )
}
