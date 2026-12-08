/** Cindy Orca Parallel Fleet Run Board: Collision Radar, Lane Isolation/Verify/Judge Badges & Best-of-N Arena Scorecard. */
import { useEffect, useMemo, useRef } from 'react'
import { Ban, Btn, cleanAgentTitle, Dot, Empty, errText, Field, formatRelativeTime, Glyph, IconEngine, PrBadge, shortPath, useObj } from './icons.jsx'

export const RUN_TEMPLATES = Object.freeze([
  { id: 'fullstack', label: '前后端并行 (2 路)', chip: '前后端并行', title: '前后端并行开发', desc: '服务端 API 与前端界面双 Worktree 并行交付', lanes: [{ name: 'backend', kind: 'codex', prompt: '实现后端 API 与契约单测，确保接口向后兼容' }, { name: 'frontend', kind: 'claude', prompt: '实现前端界面与交互状态，完成构建与视觉核验' }] },
  { id: 'impl-verify', label: '实现 + 独立验证 (2 路)', chip: '开发+验证', title: '实现与独立验证', desc: '主开发泳道配独立验证员交叉审计回归', lanes: [{ name: 'implementer', kind: 'codex', prompt: '完成核心功能实现、边界处理与基础单元测试' }, { name: 'verifier', kind: 'agy', prompt: '独立审计接口一致性、边界用例与回归风险' }] },
  { id: 'three-way', label: '三路并发开发 (3 路)', chip: '三路并发', title: '三路并发交付', desc: '核心、界面、验证三路 Worktree 同步推进', lanes: [{ name: 'core', kind: 'codex', prompt: '负责核心引擎、数据契约与状态层实现' }, { name: 'ui', kind: 'claude', prompt: '负责界面组件、主题对比与交互体验打磨' }, { name: 'qa', kind: 'agy', prompt: '负责端到端测试、守卫核验与文档更新' }] },
])

export function parseArgv(raw) {
  const s = String(raw || '').trim()
  if (!s) return null
  if (s.includes('\0')) throw new Error('验证命令不能包含空字节')
  const out = []
  let cur = '', q = ''
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]
    if (q) { if (ch === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; else if (ch === q) q = ''; else cur += ch }
    else if (ch === "'" || ch === '"') q = ch
    else if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = '' } }
    else cur += ch
  }
  if (q) throw new Error('验证命令存在未闭合引号')
  if (cur) out.push(cur)
  if (!out.length) return null
  if (out.length > 24) throw new Error('验证命令参数不能超过 24 项')
  return out
}
const formatArgv = (argv) => (Array.isArray(argv) ? argv.map((a) => (/[\s"'\\]/.test(String(a)) ? JSON.stringify(String(a)) : String(a))).join(' ') : '')

const VERIFY_META = { idle: ['', '未验证'], running: ['pro', '验证中'], pass: ['pass', '通过'], fail: ['fail', '失败'], timeout: ['warn', '超时'], error: ['fail', '异常'] }
const JUDGE_META = { approve: ['pass', '审查通过'], changes_requested: ['warn', '建议修改'], high_risk: ['fail', '高风险'] }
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

function laneVisual(lane, hasOpts) {
  const att = String(lane?.attention || '').toLowerCase(), st = String(lane?.status || lane?.state || '').toLowerCase()
  if (st === 'discarded') return { dot: 'idle', cls: 'f-m', label: '已淘汰' }
  if (hasOpts || att === 'needs-you' || st === 'waiting' || st === 'approval') return { dot: 'needs-you', cls: 'f-wn', label: '待审批', warn: true }
  if (lane?.error || st === 'error' || st === 'failed') return { dot: 'err', cls: 'f-er', label: '异常' }
  if (att === 'running' || st === 'running' || st === 'working' || st === 'creating' || st === 'pending') return { dot: 'running', cls: 'f-ok', label: st === 'creating' ? '启动中' : '运行中' }
  if (att === 'done' || att === 'unread-done' || st === 'done' || st === 'completed') return { dot: 'done', cls: 'f-ok', label: '已完成' }
  if (att === 'offline' || st === 'offline' || st === 'closed' || st === 'archived') return { dot: 'idle', cls: 'f-m', label: '已结束' }
  return { dot: 'idle', cls: 'f-m', label: '空闲' }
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

export function RunsSidebarList({ runs, activeRunId, query, isRO, onSelect, onCreate }) {
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = (runs || []).filter((r) => !q || `${r.title || ''} ${r.repoCwd || ''} ${r.baseRef || ''} ${r.mode || ''} ${(r.lanes || []).map((l) => `${l.name} ${l.branch || ''}`).join(' ')}`.toLowerCase().includes(q))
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
              {r.mode === 'arena' && <span className="f-arena-tag">Arena</span>}
              {r.archived ? <span className="f-tag">归档</span> : r.createdAt ? <span className="f-m">{formatRelativeTime(r.createdAt)}</span> : null}
            </div>
            <div className="f-r f-rprog"><span className="f-prog"><i className={`f-prog-f${pCls ? ` ${pCls}` : ''}`} style={{ width: `${pct}%` }} /></span><span className="f-cwd f-m">{s.done}/{s.total}</span></div>
            <div className="f-is">
              {s.collisions > 0 ? <span className="f-wn">冲突 {s.collisions}</span> : s.needsYou > 0 ? <span className="f-wn">待确认 {s.needsYou}</span> : s.running > 0 ? <span className="f-ok">运行中 {s.running}</span> : <span className="f-tr">{shortPath(r.repoCwd) || r.baseRef || '编排'}</span>}
              {(s.added > 0 || s.removed > 0) ? <span className="f-r f-cwd">{s.added > 0 && <span className="f-ok">+{s.added}</span>}{s.removed > 0 && <span className="f-er">-{s.removed}</span>}</span> : s.changedFiles > 0 ? <span className="f-tag">{s.changedFiles} 文件</span> : null}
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
  const [st, up] = useObj({ bcast: '', busy: '', err: '', cleanOpen: false, rmWt: false, armDel: false, verOpen: false, verCmd: '', armVer: false, armWin: '', colAll: false, outLane: '' })
  const timers = useRef({})

  useEffect(() => {
    Object.values(timers.current).forEach((t) => clearTimeout(t)); timers.current = {}
    up({ bcast: '', err: '', cleanOpen: false, rmWt: false, armDel: false, verOpen: false, verCmd: formatArgv(run?.verifyArgv), armVer: false, armWin: '', colAll: false, outLane: '' })
    return () => { Object.values(timers.current).forEach((t) => clearTimeout(t)) }
  }, [run?.id])

  const openTpl = (template, createMode = 'parallel') => store.openPalette({ view: 'create', createMode, ...(template ? { template } : {}) })
  if (!run) {
    return (
      <div className="f-onb f-onb--wide">
        <div className="f-r"><span className="f-onb-ic"><Glyph name="layers" size={18} /></span><div className="f-c"><strong className="f-onb-t">并行 Fleet 编排与 Arena 竞技看板</strong><span className="f-m">多泳道 Git Worktree 隔离 · 冲突雷达 · 批量验证与胜者采纳</span></div></div>
        <p className="f-onb-p">一键编排 2–6 路外部 Agent（AGY / Claude / Codex / Pi / OpenCode），实时预警跨泳道文件冲突，并支持 Best-of-N Arena 同题竞技、独立审查与一键采纳胜者。</p>
        <div className="f-tpls">{RUN_TEMPLATES.map((tpl) => <button key={tpl.id} type="button" className="f-tpl" disabled={isRO} onClick={() => openTpl(tpl.id)}><strong>{tpl.label}</strong><span className="f-m">{tpl.desc}</span></button>)}</div>
        <div className="f-r f-w">
          <Btn pri disabled={isRO} onClick={() => openTpl(null, 'parallel')}><Glyph name="plus" size={12} />自定义多路编排</Btn>
          <Btn disabled={isRO} onClick={() => openTpl(null, 'arena')}><Glyph name="trophy" size={12} />新建 Best-of-N Arena</Btn>
          <Btn onClick={() => store.setWbMode('threads')}>返回单个会话</Btn>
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
      else store.toast(sent ? `已向 ${sent} 条泳道广播指令${fail ? '（部分失败）' : ''}` : '暂无在线泳道接收广播', sent ? (fail ? 'info' : 'ok') : 'info')
    })
  }
  const doInterrupt = () => !isRO && !st.busy && void exec('interrupt', async () => { const r = await sdk.actRun(run.id, { action: 'interrupt' }); if (r?.run) store.upsertRun(r.run); store.toast('已向活跃泳道发送中断信号', 'info') })
  const doVerify = (explicitArgv) => {
    if (isRO || st.busy || isRemote || run.archived) return
    clearTimeout(timers.current.armVer)
    let argv = explicitArgv || null
    if (!argv) { try { argv = parseArgv(st.verCmd) } catch (e) { const m = errText(e); up({ err: m }); store.toast(m, 'err'); return } }
    if (!argv?.length) { up({ verOpen: true, err: '请输入验证命令（如 bun test）' }); return }
    up({ armVer: false })
    void exec('verify', async () => {
      const r = await sdk.verifyRun(run.id, { argv, confirmed: true }), res = Array.isArray(r?.results) ? r.results : [], passN = res.filter((x) => x.status === 'pass').length
      if (r?.run) store.upsertRun(r.run); up({ verOpen: false })
      store.toast(`批量验证完成：${passN}/${res.length} 通过`, passN === res.length && res.length > 0 ? 'ok' : 'info')
    })
  }
  const doAdoptWinner = (lane) => {
    if (isRO || st.busy || run.archived || !lane?.id) return
    clearTimeout(timers.current.armWin); up({ armWin: '' })
    void exec(`win:${lane.id}`, async () => {
      const r = await sdk.actRun(run.id, { action: 'adopt-winner', winnerLaneId: lane.id, confirmed: true, closeLoserPanes: true, removeLoserWorktrees: true })
      if (r?.run) store.upsertRun(r.run); void store.refreshHerdr(); void store.refreshRuns()
      store.toast(`已采纳 ${lane.name} 为胜者并清理其余淘汰泳道`, 'ok')
    })
  }
  const doCleanup = () => !isRO && !st.busy && void exec('cleanup', async () => {
    const r = await sdk.actRun(run.id, { action: 'cleanup', confirmed: true, closePanes: true, removeWorktrees: st.rmWt }), fail = (r?.results || []).find((x) => x && x.ok === false && x.error)
    if (r?.run) store.upsertRun(r.run); up({ cleanOpen: false, rmWt: false }); void store.refreshHerdr(); void store.refreshRuns()
    if (fail) { up({ err: fail.error }); store.toast(`清理失败：${fail.error}`, 'err') } else store.toast(st.rmWt ? '已清理编排窗格并移除关联 Worktree' : '已清理编排窗格', 'ok')
  })
  const doDelete = () => !isRO && !st.busy && void exec('delete', async () => { await sdk.deleteRun(run.id); store.removeRun(run.id); store.toast('已删除编排记录', 'ok') })
  const answerLane = (lane, opt) => !isRO && lane.uid && !st.busy && void exec(`ans:${lane.id}:${opt.key}`, async () => { await sdk.actHerdr({ uid: lane.uid, kind: 'answer', keys: opt.sendKeys || [opt.key, 'enter'] }); void store.refreshRuns(); store.toast(`已向 ${lane.name} 发送：${opt.label}`, 'ok') })
  const jumpCollision = (col, laneId) => {
    const target = (laneId ? lanes.find((l) => l.id === laneId) : null) || lanes.find((l) => col.laneIds?.includes(l.id) && l.uid) || lanes.find((l) => col.uids?.includes(l.uid))
    if (target?.uid) onDiffLane(target, col.file, 'diff')
    else store.toast('该冲突泳道暂未关联在线窗格', 'info')
  }

  return (
    <>
      <header className="f-bar">
        <div className="f-r f-hd-l">
          <Glyph name={isArena ? 'trophy' : 'layers'} size={14} /><strong className="f-tr" title={run.title}>{run.title}</strong>
          {isArena && <span className="f-arena-tag">Arena</span>}
          {run.repoCwd && <span className="f-cwd f-tr" title={run.repoCwd}>{shortPath(run.repoCwd)}</span>}
          {run.baseRef && <span className="f-tag f-br">{run.baseRef}</span>}{run.createWorktrees && <span className="f-wt">WT</span>}{run.archived && <span className="f-tag">已归档</span>}
        </div>
        <div className="f-r f-hd-r">
          {!run.archived ? (
            <>
              {(isArena || hasVerifyCmd) && !isRemote && (hasVerifyCmd && !st.verOpen
                ? (st.armVer ? <Btn warn disabled={isRO || !!st.busy} onClick={() => doVerify(run.verifyArgv)}><Glyph name="play" size={11} />确认验证？</Btn> : <Btn disabled={isRO || !!st.busy} title={`执行：${formatArgv(run.verifyArgv)}`} onClick={() => setArm('armVer', true, false)}><Glyph name="play" size={11} />{st.busy === 'verify' ? '验证中…' : '批量验证'}</Btn>)
                : <Btn on={st.verOpen} disabled={isRO || !!st.busy} onClick={() => up({ verOpen: !st.verOpen })}><Glyph name="play" size={11} />{st.busy === 'verify' ? '验证中…' : '批量验证'}</Btn>)}
              <Btn disabled={isRO || !!st.busy || !(s.running > 0)} onClick={doInterrupt}><Glyph name="stop" size={11} />{st.busy === 'interrupt' ? '中断中…' : '全部中断'}</Btn>
              <Btn err on={st.cleanOpen} disabled={isRO || !!st.busy} onClick={() => up({ cleanOpen: !st.cleanOpen })}><Glyph name="trash" size={11} />清理</Btn>
            </>
          ) : !isRO && (st.armDel ? <Btn err disabled={!!st.busy} onClick={doDelete}>{st.busy === 'delete' ? '删除中…' : '确认删除'}</Btn> : <Btn disabled={!!st.busy} onClick={() => up({ armDel: true })}><Glyph name="trash" size={11} />删除记录</Btn>)}
        </div>
      </header>

      {st.verOpen && !run.archived && (
        <form className="f-verbar" onSubmit={(e) => { e.preventDefault(); doVerify(null) }}>
          <Glyph name="play" size={12} /><Field cls="sm f-g" ph="输入验证命令（如：bun test 或 npm run check）" v={st.verCmd} set={(verCmd) => up({ verCmd })} disabled={!!st.busy} />
          <Btn disabled={!!st.busy} onClick={() => up({ verOpen: false })}>取消</Btn><Btn warn type="submit" disabled={!!st.busy || !st.verCmd.trim()}>{st.busy === 'verify' ? '验证中…' : '确认批量验证'}</Btn>
        </form>
      )}
      {st.cleanOpen && (
        <div className="f-cleanbar" role="region" aria-label="确认清理编排">
          <div className="f-r f-w"><span className="f-er"><strong>清理全部泳道窗格</strong></span>{hasWt && <label className="f-chk"><input type="checkbox" checked={st.rmWt} onChange={(e) => up({ rmWt: e.target.checked })} />同时删除关联 Git Worktree</label>}</div>
          <div className="f-r"><Btn disabled={!!st.busy} onClick={() => up({ cleanOpen: false, rmWt: false })}>取消</Btn><Btn err disabled={!!st.busy} onClick={doCleanup}>{st.busy === 'cleanup' ? '清理中…' : '确认清理'}</Btn></div>
        </div>
      )}

      <div className="f-rsub">
        <div className="f-r f-w f-btw">
          <div className="f-r f-w">
            <span className={`f-tag${s.running > 0 ? ' f-ok' : ''}`}>运行中 {s.running}</span><span className={`f-tag${s.needsYou > 0 ? ' f-wn' : ''}`}>待审批 {s.needsYou}</span>
            <span className={`f-tag${s.total > 0 && s.done >= s.total ? ' f-ok' : ''}`}>已完成 {s.done}/{s.total}</span><span className="f-tag">变更文件 {s.changedFiles}</span>
            {s.collisions > 0 && <span className="f-tag f-wn">冲突 {s.collisions}</span>}
            {(s.added > 0 || s.removed > 0) && <span className="f-r f-cwd">{s.added > 0 && <span className="f-ok">+{s.added}</span>}{s.removed > 0 && <span className="f-er">-{s.removed}</span>}</span>}
          </div>
          {!isRO && <Btn onClick={() => openTpl(null, isArena ? 'arena' : 'parallel')}><Glyph name="plus" size={11} />新建编排</Btn>}
        </div>
        {isArena && run.taskPrompt && <div className="f-atask" title={run.taskPrompt}><strong>共同任务：</strong><span>{run.taskPrompt}</span></div>}
        {!run.archived && <form className="f-bcast" onSubmit={doBroadcast}><Field cls="sm f-g" ph={isRO ? '只读策略下已禁用广播' : '向全部泳道追加指令…'} v={st.bcast} set={(bcast) => up({ bcast })} disabled={isRO || !!st.busy} /><Btn pri type="submit" disabled={isRO || !!st.busy || !st.bcast.trim()}><Glyph name="send" size={11} />{st.busy === 'broadcast' ? '广播中…' : '广播'}</Btn></form>}
      </div>

      {run.hookNotice?.status === 'untrusted' && <div className="f-ban">检测到未信任的 .dsh-fleet.json 仓库钩子（{String(run.hookNotice.hash || '').slice(0, 8)}），已按安全策略跳过自动执行。</div>}
      {collisions.length > 0 && (
        <div className="f-colban" role="region" aria-label="文件冲突雷达">
          <div className="f-r f-btw f-w">
            <span className="f-r f-wn"><Glyph name="alert" size={13} /><strong>文件冲突雷达 · {collisions.length} 个文件被多条泳道同时修改</strong></span>
            {collisions.length > 5 && <Btn onClick={() => up({ colAll: !st.colAll })}>{st.colAll ? '收起' : `查看全部 (${collisions.length})`}</Btn>}
          </div>
          <div className="f-c">
            {(st.colAll ? collisions : collisions.slice(0, 5)).map((col) => (
              <div key={col.file} className="f-colrow">
                <span className={`f-pill f-pill--${col.severity === 'high' ? 'fail' : 'warn'}`}>{col.severity === 'high' ? '高危' : '冲突'}</span>
                <button type="button" className="f-jlink" title={`查看 ${col.file} Diff`} onClick={() => jumpCollision(col)}><Glyph name="diff" size={11} /><span className="f-tr">{col.file}</span></button>
                <div className="f-r f-w">{(col.laneNames || []).map((nm, idx) => <button key={`${col.file}-${idx}`} type="button" className="f-colchip" onClick={() => jumpCollision(col, col.laneIds?.[idx])}>{nm}</button>)}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      <Ban err={st.err} />

      <div className="f-sc f-p2 f-c">
        {isArena && (
          <section className="f-score" aria-label="Arena 竞技记分卡">
            <div className="f-r f-btw f-w f-score-hd">
              <div className="f-r"><Glyph name="trophy" size={13} /><strong>Arena 对比记分卡</strong>{hasVerifyCmd && <span className="f-tag f-cwd">{formatArgv(run.verifyArgv)}</span>}</div>
              {!run.archived && !isRO && !isRemote && <Btn disabled={!!st.busy} onClick={() => up({ verOpen: !st.verOpen })}><Glyph name="play" size={11} />{hasVerifyCmd ? '调整验证命令' : '配置并验证'}</Btn>}
            </div>
            <div className="f-score-sc">
              <table className="f-stbl">
                <thead><tr><th>泳道</th><th>验证</th><th>改动</th><th>交叉审查</th><th>操作</th></tr></thead>
                <tbody>
                  {lanes.map((lane) => {
                    const live = lane.uid ? snap.agents.find((a) => a.uid === lane.uid) : null, sc = laneScore(lane, live)
                    const vm = VERIFY_META[sc.verifyStatus] || VERIFY_META.idle, jm = sc.judgeVerdict ? (JUDGE_META[sc.judgeVerdict] || ['', sc.judgeVerdict]) : null
                    const isWin = run.winnerLaneId === lane.id, isDrop = lane.state === 'discarded', armed = st.armWin === lane.id, port = lane.laneEnv?.PORT || lane.laneEnv?.FLEET_PORT_BASE
                    return (
                      <tr key={lane.id || lane.name} className={isWin ? 'win' : isDrop ? 'drop' : undefined}>
                        <td><div className="f-r"><IconEngine family={lane.kind || live?.family || 'custom'} size={13} /><strong>{lane.name}</strong>{port && <span className="f-tag f-port">:{port}</span>}{isWin && <span className="f-pill f-pill--pass">胜者</span>}{isDrop && <span className="f-tag">已淘汰</span>}</div></td>
                        <td><span className={`f-pill${vm[0] ? ` f-pill--${vm[0]}` : ''}`}>{vm[1]}{sc.verifyDurationMs > 0 ? ` ${fmtDur(sc.verifyDurationMs)}` : ''}{sc.verifyStatus === 'fail' && sc.exitCode != null ? ` (${sc.exitCode})` : ''}</span></td>
                        <td className="f-cwd">{sc.filesChanged} 文件 {sc.insertions > 0 && <span className="f-ok">+{sc.insertions}</span>} {sc.deletions > 0 && <span className="f-er">-{sc.deletions}</span>}</td>
                        <td>{jm ? <span className={`f-pill${jm[0] ? ` f-pill--${jm[0]}` : ''}`}>{jm[1]}{(sc.criticalCount > 0 || sc.warningCount > 0) ? ` (${sc.criticalCount}/${sc.warningCount})` : ''}</span> : <span className="f-m">未审查</span>}</td>
                        <td>
                          <div className="f-r">
                            <Btn disabled={!lane.uid || isDrop} onClick={() => onDiffLane(lane, '', 'diff')}>Diff</Btn>
                            <Btn disabled={!lane.uid || (isDrop && !lane.judge)} onClick={() => onDiffLane(lane, '', 'judge')}>审查</Btn>
                            {!isWin && !isDrop && !run.archived && !isRO && (armed
                              ? <Btn warn disabled={!!st.busy} onClick={() => doAdoptWinner(lane)}><Glyph name="trophy" size={11} />{st.busy === `win:${lane.id}` ? '采纳中…' : '确认采纳？'}</Btn>
                              : <Btn pri disabled={!!st.busy} onClick={() => setArm('armWin', lane.id)}><Glyph name="trophy" size={11} />采纳胜者</Btn>)}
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
            const vis = laneVisual(lane, opts.length > 0), sc = laneScore(lane, live), pr = lane.pr || lane.diffSummary?.pr || live?.diffSummary?.pr || null
            const br = lane.branch || lane.worktree?.branch || live?.worktree?.branch || '', isWt = Boolean(lane.worktree?.isLinkedWorktree || live?.worktree?.isLinkedWorktree || run.createWorktrees)
            const selDiff = drawer === 'diff' && !!lane.uid && inspectedUid === lane.uid, port = lane.laneEnv?.PORT || lane.laneEnv?.FLEET_PORT_BASE
            const isWin = run.winnerLaneId === lane.id, isDrop = lane.state === 'discarded', vm = sc.verifyStatus !== 'idle' ? (VERIFY_META[sc.verifyStatus] || VERIFY_META.idle) : null
            const jm = sc.judgeVerdict ? (JUDGE_META[sc.judgeVerdict] || ['', sc.judgeVerdict]) : null, showOut = st.outLane === lane.id && Boolean(lane.verify?.outputTail)
            return (
              <article key={lane.id || lane.name} className={`f-lcard${vis.warn ? ' f-lcard--warn' : ''}${selDiff ? ' f-lcard--sel' : ''}${isWin ? ' f-lcard--win' : ''}${isDrop ? ' f-lcard--drop' : ''}`}>
                <div className="f-r f-btw">
                  <div className="f-r f-hd-l"><Dot s={vis.dot} /><IconEngine family={lane.kind || live?.family || 'custom'} size={14} /><strong className="f-tr" title={lane.name}>{lane.name}</strong>{isWin && <span className="f-pill f-pill--pass"><Glyph name="trophy" size={10} />胜者</span>}</div>
                  <span className={`${vis.cls} f-hd-r`}>{vis.label}</span>
                </div>
                <div className="f-r f-w">
                  {isWt && <span className="f-wt">WT</span>}{port && <span className="f-tag f-port" title={`独立隔离端口 PORT=${port}`}>:{port}</span>}
                  {br && <span className="f-tag f-br f-tr" title={br}>{br}</span>}<PrBadge pr={pr} />
                  {(sc.filesChanged > 0 || sc.insertions > 0 || sc.deletions > 0) && <span className="f-r f-tag f-cwd">{sc.filesChanged > 0 && <span>{sc.filesChanged} 文件</span>}{sc.insertions > 0 && <span className="f-ok">+{sc.insertions}</span>}{sc.deletions > 0 && <span className="f-er">-{sc.deletions}</span>}</span>}
                  {vm && <button type="button" className={`f-pill${vm[0] ? ` f-pill--${vm[0]}` : ''}`} title={lane.verify?.outputTail ? '点击展开/收起验证输出' : undefined} onClick={() => lane.verify?.outputTail && up({ outLane: showOut ? '' : lane.id })}>验证:{vm[1]}{sc.verifyDurationMs > 0 ? ` ${fmtDur(sc.verifyDurationMs)}` : ''}</button>}
                  {jm && <button type="button" className={`f-pill${jm[0] ? ` f-pill--${jm[0]}` : ''}`} title={sc.judgeSummary || '点击查看独立审查报告'} onClick={() => lane.uid && onDiffLane(lane, '', 'judge')}><Glyph name="shield" size={10} />{jm[1]}</button>}
                </div>
                {showOut && <pre className="f-vout">{lane.verify.outputTail}</pre>}
                {lane.error ? <div className="f-er f-m">{lane.error}</div> : lane.prompt ? <div className="f-lpr" title={lane.prompt}>{lane.prompt}</div> : null}
                {opts.length > 0 && <div className="f-lap" role="region" aria-label={`${lane.name} 审批`}><span className="f-wn">{lane.approval?.question || '等待确认操作'}</span><div className="f-r f-w">{opts.map((o) => <Btn key={o.key} pri={!o.danger} err={o.danger} disabled={isRO || !lane.uid || !!st.busy} onClick={() => answerLane(lane, o)}>{o.key}. {o.label}</Btn>)}</div></div>}
                <div className="f-lfoot">
                  <span className="f-m f-tr f-hd-l" title={lane.cwd || live?.cwd || ''}>{live ? cleanAgentTitle(live) : (lane.title || shortPath(lane.cwd) || '等待分配窗格')}</span>
                  <div className="f-r f-hd-r">
                    <Btn icon xs title="独立审查" disabled={!lane.uid || (isDrop && !lane.judge)} onClick={() => onDiffLane(lane, '', 'judge')}><Glyph name="shield" size={11} /></Btn>
                    <Btn disabled={!lane.uid || isDrop} onClick={() => onOpenLane(lane)}>打开会话</Btn>
                    <Btn on={selDiff} disabled={!lane.uid || isDrop} onClick={() => onDiffLane(lane)}><Glyph name="diff" size={11} />看 Diff{sc.filesChanged > 0 ? ` · ${sc.filesChanged}` : ''}</Btn>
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
