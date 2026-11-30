/**
 * Interactive Command & Telemetry Hub (Inspector 2.0):
 *  - Session Identity Card with status pill & inline title rename
 *  - 2x3 Tactile Quick Action Grid (Interrupt / Handoff / Terminal / Diff / Pin / Copy CWD)
 *    + inline Agent Handoff target picker
 *  - Collapsible Live Mini-Screen Peek (6-line ANSI-stripped terminal pulse)
 *  - Git Changed Files Quick-Jump (click to Preview or jump to Diff)
 *  - Interactive Swarm Member Chips (click to focus member pane)
 *  - Visual Telemetry Bar (segmented Context gauge + 1-click /compact at >=80%, 2x2 stat grid)
 */
import { useEffect, useMemo, useState } from 'react'
import { AppleSelect } from '../ui/primitives/apple-select.jsx'
import { formatElapsed } from '../../shared/fleet/attention.js'
import { parseAnsi, spanToReactStyle, stripAnsi } from './ansi.js'
import { RichMarkdown } from './rich-render.jsx'
import { cleanScreenExcerpt, sanitizeWorkBrief } from './topology-helpers.js'
import { collectDetailQuickFiles, DetailCwdBar, DetailQuickFilesBar, DetailRichExcerpt, DetailRichText } from './detail-render.jsx'
import { formatTokensCompact } from './composer-helpers.js'
import {
  extractRuntimeBadge,
  extractSwarmSummary,
  paneDisplayTitle,
  paneMachineKey,
  paneWorkBrief,
} from './hover-card.jsx'
import {
  AgentGlyph,
  IconAlert,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconDiff,
  IconEdit,
  IconGitBranch,
  IconLock,
  IconPanelRight,
  IconRefresh,
  IconServer,
  IconSliders,
  IconSplit,
  IconStop,
  IconTerminal,
  IconTransfer,
  IconWorktree,
  IconZap,
} from './icons.jsx'

const AGENT_NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

const STATUS_META = {
  working: { label: '运行中', tone: 'working' },
  blocked: { label: '待审批', tone: 'blocked' },
  done: { label: '已完成', tone: 'success' },
  idle: { label: '空闲', tone: 'idle' },
  offline: { label: '离线', tone: 'idle' },
}

export function extractScreenPreviewLines(screenText, maxLines = 6) {
  return cleanScreenExcerpt(screenText, { maxLines }).map((line) => stripAnsi(line))
}

function isMarkdownExcerpt(text) {
  return /```|^\s{0,3}#{1,6}\s|^\s*[-*+]\s+|^\s*\d+[.)]\s+|\[[^\]]+\]\([^)]*\)/m.test(text)
}

function InspectorScreenExcerpt({ rawText, mode = 'rendered', onOpenFile = null }) {
  const lines = cleanScreenExcerpt(rawText || '', { maxLines: 18 })
  if (lines.length === 0) return null
  const text = lines.join('\n')
  if (mode === 'raw') return <pre className="dsh-fleet-screen-raw">{text}</pre>
  const plain = stripAnsi(lines.join('\n'))
  if (!/\x1b\[/.test(text) || isMarkdownExcerpt(plain)) {
    return <RichMarkdown text={plain} onOpenFile={onOpenFile} />
  }
  const parsed = parseAnsi(text)
  return <pre className="dsh-fleet-screen-ansi">{parsed.map((line, lineIndex) => <span key={lineIndex}>{line.map((span, spanIndex) => <span key={`${lineIndex}-${spanIndex}`} style={spanToReactStyle(span.style)}>{span.text}</span>)}{lineIndex < parsed.length - 1 ? '\n' : null}</span>)}</pre>
}

function resolveMetricsSummary(pane, metricsProp) {
  const src = (metricsProp && typeof metricsProp === 'object')
    ? metricsProp
    : (pane?.metrics && typeof pane.metrics === 'object' ? pane.metrics : null)
  const usage = src?.usage || pane?.usage || null
  const context = src?.context || pane?.context || null

  const turns = finite(src?.turns)
    ? src.turns
    : finite(usage?.turns)
      ? usage.turns
      : finite(pane?.turns)
        ? pane.turns
        : null

  const totalTokens = finite(usage?.totalTokens)
    ? usage.totalTokens
    : finite(src?.totalTokens)
      ? src.totalTokens
      : null

  let cacheHitPercent = null
  if (finite(usage?.cacheHitPercent)) {
    cacheHitPercent = Math.round(usage.cacheHitPercent)
  } else if (finite(src?.cacheHitPercent)) {
    cacheHitPercent = Math.round(src.cacheHitPercent)
  } else if (usage) {
    const cr = finite(usage.cacheReadTokens) ? usage.cacheReadTokens : 0
    const uc = finite(usage.uncachedInputTokens) ? usage.uncachedInputTokens : 0
    const cw = finite(usage.cacheWriteTokens) ? usage.cacheWriteTokens : 0
    const denom = cr + uc + cw
    if (denom > 0) cacheHitPercent = Math.round((cr / denom) * 100)
  }

  let contextPercent = null
  if (finite(context?.percent)) contextPercent = Math.round(context.percent)
  else if (finite(context?.usedPercent)) contextPercent = Math.round(context.usedPercent)
  else if (finite(src?.contextPercent)) contextPercent = Math.round(src.contextPercent)
  else if (finite(pane?.contextPercent)) contextPercent = Math.round(pane.contextPercent)

  const latencyP50Ms = finite(src?.latencyP50Ms) ? Math.round(src.latencyP50Ms) : null
  const tokensPerSec = finite(src?.tokensPerSec)
    ? Math.round(src.tokensPerSec * 10) / 10
    : finite(usage?.tokensPerSec)
      ? Math.round(usage.tokensPerSec * 10) / 10
      : null

  const hasAny = (
    turns !== null ||
    totalTokens !== null ||
    cacheHitPercent !== null ||
    contextPercent !== null ||
    latencyP50Ms !== null ||
    tokensPerSec !== null
  )
  return hasAny ? { turns, totalTokens, cacheHitPercent, contextPercent, latencyP50Ms, tokensPerSec } : null
}

function isBotPane(pane) {
  return Boolean(pane && (pane.id?.startsWith('bot:') || pane.workspaceId === 'bots'))
}

function gitStatusTone(status) {
  const code = String(status || '').trim().toUpperCase()
  if (code.includes('A')) return 'A'
  if (code.includes('D')) return 'D'
  if (code.includes('?')) return 'U'
  return 'M'
}

export function Inspector({
  pane,
  panes = [],
  now,
  metrics = null,
  screenData = null,
  transport = null,
  screenLoading = false,
  sessionAssets = [],
  onRefreshScreen = null,
  onAct,
  onRenamePane = null,
  onHandoff = null,
  onSelectPane = null,
  onOpenTerminal = null,
  onOpenSshTerminal = null,
  onOpenDiff = null,
  onOpenFile = null,
  onPinRight = null,
  onSplitCompare = null,
  onClose = null,
  embedded = false,
}) {
  const initialTitle = pane ? (typeof onRenamePane === 'function' ? paneDisplayTitle(pane) : (pane.agent?.name ?? '')) : ''
  const [nameInput, setNameInput] = useState(initialTitle)
  const [editingTitle, setEditingTitle] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [renameMsg, setRenameMsg] = useState('')
  const [copiedCwd, setCopiedCwd] = useState(false)
  const [peekOpen, setPeekOpen] = useState(true)
  const [peekMode, setPeekMode] = useState('rendered')
  const [handoffOpen, setHandoffOpen] = useState(false)
  const [handoffTarget, setHandoffTarget] = useState('')
  const [handoffNote, setHandoffNote] = useState('')
  const [handoffBusy, setHandoffBusy] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)

  useEffect(() => {
    const nextVal = pane ? (typeof onRenamePane === 'function' ? paneDisplayTitle(pane) : (pane.agent?.name ?? '')) : ''
    setNameInput(nextVal)
    setEditingTitle(false)
    setRenameMsg('')
    setHandoffOpen(false)
    setHandoffNote('')
    setCopiedCwd(false)
  }, [pane?.id, pane?.sessionTitle, pane?.title, pane?.agent?.name, onRenamePane])

  const handoffTargets = useMemo(
    () => (Array.isArray(panes) ? panes : []).filter((p) => p && p.id !== pane?.id && p.agent !== null && p.writable),
    [panes, pane?.id],
  )

  useEffect(() => {
    if (handoffOpen && !handoffTarget && handoffTargets.length > 0) {
      setHandoffTarget(handoffTargets[0].id)
    }
  }, [handoffOpen, handoffTarget, handoffTargets])

  const peekLines = useMemo(
    () => cleanScreenExcerpt(screenData?.text, { maxLines: 18 }),
    [screenData?.text],
  )

  const dirtyAssets = useMemo(
    () => (Array.isArray(sessionAssets) ? sessionAssets : [])
      .filter((a) => a && (a.category === 'modified' || a.gitStatus))
      .slice(0, 6),
    [sessionAssets],
  )

  if (!pane) return null

  const title = paneDisplayTitle(pane)
  const brief = sanitizeWorkBrief(paneWorkBrief(pane))
  const quickFiles = collectDetailQuickFiles({
    brief,
    screenText: screenData?.text || '',
    gitFiles: dirtyAssets,
    recentActions: pane.recentActions || [],
  })
  const resolveRawUrl = (filePath, opts = {}) => (typeof transport?.getFileRawUrl === 'function' && pane?.id ? transport.getFileRawUrl(pane.id, filePath, opts) : '')
  const machine = paneMachineKey(pane)
  const isRemote = Boolean(pane.isRemote || machine !== 'local')
  const isBot = isBotPane(pane)
  const isShell = pane.agent === null
  const runtime = extractRuntimeBadge(pane, metrics)
  const swarm = extractSwarmSummary(pane, metrics)
  const metricsSummary = resolveMetricsSummary(pane, metrics)
  const supportsTitleRename = typeof onRenamePane === 'function'
  const statusInfo = STATUS_META[pane.status] || { label: pane.status || '未知', tone: 'idle' }
  const canInterrupt = Boolean(pane.writable && (pane.status === 'working' || pane.status === 'blocked') && typeof onAct === 'function')
  const canCompact = Boolean(pane.writable && pane.agent && typeof onAct === 'function')

  async function handleRename(e) {
    e.preventDefault()
    const next = nameInput.trim()
    if (!next) {
      setRenameMsg('名称不能为空')
      return
    }
    if (!supportsTitleRename && !AGENT_NAME_RE.test(next)) {
      setRenameMsg('名称需匹配 ^[a-z][a-z0-9_-]{0,31}$')
      return
    }
    setRenaming(true)
    setRenameMsg('')
    try {
      const res = supportsTitleRename
        ? await onRenamePane(pane.id, next)
        : await onAct?.({ verb: 'rename', pane: pane.id, name: next })
      if (!res || res.ok !== false) {
        setRenameMsg('已更新名称')
        setEditingTitle(false)
      } else {
        setRenameMsg(res.message || res.reason || '重命名失败')
      }
    } finally {
      setRenaming(false)
    }
  }

  async function handleCopyCwd() {
    if (!pane.cwd) return
    try {
      await globalThis.navigator?.clipboard?.writeText(String(pane.cwd))
      setCopiedCwd(true)
      setTimeout(() => setCopiedCwd(false), 1500)
    } catch { /* ignore */ }
  }

  async function handleInterrupt() {
    if (!canInterrupt || actionBusy) return
    setActionBusy(true)
    try {
      await onAct({ verb: 'interrupt', pane: pane.id })
    } finally {
      setActionBusy(false)
    }
  }

  async function handleCompact() {
    if (!canCompact || actionBusy) return
    setActionBusy(true)
    try {
      await onAct({ verb: 'prompt', pane: pane.id, text: '/compact' })
    } finally {
      setActionBusy(false)
    }
  }

  async function handleSendHandoff(e) {
    e.preventDefault()
    if (!handoffTarget || typeof onHandoff !== 'function' || handoffBusy) return
    setHandoffBusy(true)
    try {
      const lines = [
        `[来自 ${title} (${pane.id}) 的任务交接]`,
        pane.cwd ? `目录: ${pane.cwd}` : null,
        pane.branch ? `分支: ${pane.branch}` : null,
        brief ? `当前进展: ${brief}` : null,
        handoffNote.trim() ? `交接说明: ${handoffNote.trim()}` : '请基于以上上下文继续推进后续工作。',
      ].filter(Boolean)
      const res = await onHandoff(handoffTarget, lines.join('\n'))
      if (!res || res.ok !== false) {
        setHandoffOpen(false)
        setHandoffNote('')
      }
    } finally {
      setHandoffBusy(false)
    }
  }

  function findSwarmWorkerPane(worker) {
    if (!worker) return null
    const list = Array.isArray(panes) ? panes : []
    if (worker.paneId) {
      const direct = list.find((p) => p.id === worker.paneId)
      if (direct) return direct
    }
    const needle = String(worker.name || '').trim().toLowerCase()
    if (!needle) return null
    return list.find((p) => (
      String(p.agent?.name || '').toLowerCase() === needle
      || String(p.title || '').toLowerCase().includes(needle)
      || String(p.sessionTitle || '').toLowerCase().includes(needle)
    )) || null
  }

  return (
    <aside className="dsh-fleet-inspector" aria-label="面板详情">
      {!embedded && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span className="dsh-fleet-section-title">详情 · {pane.id}</span>
          {onClose && (
            <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={onClose}>
              收起
            </button>
          )}
        </div>
      )}

      {/* 1. Identity & Status Card */}
      <section className="dsh-fleet-ins-card">
        <div className="dsh-fleet-ins-id-head">
          <span className="dsh-fleet-ins-avatar">
            {isShell ? (
              <IconTerminal size={15} style={{ color: 'var(--fleet-text-3)' }} />
            ) : (
              <AgentGlyph kind={pane.agent?.kind} isBot={isBot} isRemote={isRemote} size={17} />
            )}
          </span>
          <div className="dsh-fleet-ins-id-main">
            <div className="dsh-fleet-ins-id-row">
              <strong className="dsh-fleet-ins-title" title={title}>{title}</strong>
              {(supportsTitleRename || (pane.agent && pane.writable)) && (
                <button
                  type="button"
                  className="dsh-fleet-ghost-btn"
                  onClick={() => setEditingTitle((v) => !v)}
                  title={supportsTitleRename ? '重命名会话标题' : '重命名 Agent'}
                  aria-label="编辑名称"
                >
                  <IconEdit size={11} />
                </button>
              )}
            </div>
            <div className="dsh-fleet-ins-pills dsh-fleet-num">
              <span className={`dsh-fleet-ins-status dsh-fleet-ins-status--${statusInfo.tone}`}>
                <span className={`dsh-fleet-dot dsh-fleet-dot--${statusInfo.tone}`} />
                <span>{statusInfo.label}{pane.stalled ? '·停滞' : ''}</span>
              </span>
              <span className="dsh-fleet-pill">{formatElapsed(Math.max(0, now - pane.stateSince))}</span>
              <span className="dsh-fleet-pill" title={pane.writable ? '允许发送指令' : `只读 (${pane.writableReason ?? 'policy'})`}>
                {!pane.writable && <IconLock size={9} />}
                <span>{pane.writable ? '可写' : '只读'}</span>
              </span>
            </div>
          </div>
        </div>
        {brief && <div className="dsh-fleet-ins-brief"><DetailRichText text={brief} onOpenFile={onOpenFile} fallbackText={brief} /></div>}
        <DetailCwdBar cwd={pane.cwd} onOpenFile={onOpenFile} onCopy={handleCopyCwd} copied={copiedCwd} />
        <DetailQuickFilesBar files={quickFiles} onOpenFile={onOpenFile} onOpenDiff={onOpenDiff} />

        {editingTitle && (
          <form onSubmit={handleRename} className="dsh-fleet-ins-rename">
            <input
              id={`fleet-rename-${pane.id}`}
              type="text"
              className="dsh-fleet-approval-input"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder={supportsTitleRename ? '输入会话名称…' : 'my-agent-name'}
              disabled={renaming}
              autoFocus
            />
            <button type="submit" className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm" disabled={renaming}>
              保存
            </button>
          </form>
        )}
        {renameMsg && <div className="dsh-fleet-ins-hint">{renameMsg}</div>}
      </section>

      {/* 2. Quick Command Matrix (2x3) */}
      <section className="dsh-fleet-section">
        <div className="dsh-fleet-section-title">快捷控制</div>
        <div className="dsh-fleet-ins-actions dsh-fleet-ins-actions--toolbar">
          {canInterrupt && (
            <button
              type="button"
              className="dsh-fleet-ins-act dsh-fleet-ins-act--danger"
              disabled={actionBusy}
              onClick={() => void handleInterrupt()}
              title="发送中断信号"
            >
              {pane.status === 'blocked' ? <IconAlert size={14} /> : <IconStop size={14} />}
              <span>中断</span>
            </button>
          )}
          <button
            type="button"
            className={`dsh-fleet-ins-act${handoffOpen ? ' dsh-fleet-ins-act--active' : ''}`}
            disabled={typeof onHandoff !== 'function' || handoffTargets.length === 0}
            onClick={() => setHandoffOpen((v) => !v)}
            title={handoffTargets.length > 0 ? '将当前任务上下文交接给另一在线 Agent' : '暂无可交接的其他在线可写 Agent'}
          >
            <IconTransfer size={14} />
            <span>任务交接</span>
          </button>
          <button
            type="button"
            className="dsh-fleet-ins-act"
            disabled={typeof onOpenTerminal !== 'function'}
            onClick={() => onOpenTerminal?.(pane)}
            title="打开交互式终端 PTY"
          >
            <IconTerminal size={14} />
            <span>交互终端</span>
          </button>
          <button
            type="button"
            className="dsh-fleet-ins-act"
            disabled={typeof onOpenDiff !== 'function'}
            onClick={() => onOpenDiff?.()}
            title="查看当前工作区代码变更 Diff"
          >
            <IconDiff size={14} />
            <span>变更 Diff{dirtyAssets.length > 0 ? ` (${dirtyAssets.length})` : ''}</span>
          </button>
          <button
            type="button"
            className="dsh-fleet-ins-act"
            disabled={typeof onPinRight !== 'function' && typeof onSplitCompare !== 'function'}
            onClick={() => (onPinRight ? onPinRight(pane.id) : onSplitCompare?.(pane))}
            title={onPinRight ? '固定到 DSH 右侧常驻边栏' : '与另一 Agent 开启双屏对比'}
          >
            {onPinRight ? <IconPanelRight size={14} /> : <IconSplit size={14} />}
            <span>{onPinRight ? '钉到右栏' : '双屏对比'}</span>
          </button>
        </div>

        {(pane.cwd || onSplitCompare || (isRemote && onOpenSshTerminal)) && (
          <div className="dsh-fleet-ins-subacts">
            {pane.cwd && (
              <button type="button" className="dsh-fleet-btn dsh-fleet-btn--sm" onClick={() => void handleCopyCwd()} title={`复制目录：${pane.cwd}`}>
                {copiedCwd ? <IconCheck size={11} /> : <IconCopy size={11} />}
                <span>{copiedCwd ? '已复制目录' : '复制目录'}</span>
              </button>
            )}
            {onSplitCompare && onPinRight && (
              <button
                type="button"
                className="dsh-fleet-btn dsh-fleet-btn--sm"
                onClick={() => onSplitCompare(pane)}
              >
                <IconSplit size={11} />
                <span>双屏对比</span>
              </button>
            )}
            {isRemote && onOpenSshTerminal && (
              <button
                type="button"
                className="dsh-fleet-btn dsh-fleet-btn--sm"
                onClick={() => onOpenSshTerminal(machine)}
              >
                <IconServer size={11} />
                <span>SSH 终端 ({machine})</span>
              </button>
            )}
          </div>
        )}

        {handoffOpen && (
          <form className="dsh-fleet-ins-handoff" onSubmit={handleSendHandoff}>
            <div className="dsh-fleet-ins-handoff-head">
              <strong>交接给目标 Agent</strong>
              <button type="button" className="dsh-fleet-ghost-btn" onClick={() => setHandoffOpen(false)}>取消</button>
            </div>
            <AppleSelect className='dsh-fleet-select' value={handoffTarget} onChange={setHandoffTarget} ariaLabel='选择交接目标 Agent' options={handoffTargets.map((t) => ({ value: t.id, label: paneDisplayTitle(t) + ' (' + (t.workspaceLabel || t.id) + ')' }))} />
            <textarea
              className="dsh-fleet-approval-input"
              rows={2}
              value={handoffNote}
              onChange={(e) => setHandoffNote(e.target.value)}
              placeholder="补充交接说明（可选，将自动附带目录、分支与进展）…"
            />
            <button
              type="submit"
              className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm"
              disabled={!handoffTarget || handoffBusy}
            >
              <IconTransfer size={11} />
              <span>{handoffBusy ? '发送中…' : '立即发送交接'}</span>
            </button>
          </form>
        )}
      </section>

      {/* 3. Live Mini-Screen Peek */}
      {pane.status !== 'offline' && (
        <section className="dsh-fleet-ins-card">
          <div className="dsh-fleet-ins-card-head">
            <button
              type="button"
              className="dsh-fleet-ins-collapse"
              onClick={() => setPeekOpen((v) => !v)}
              aria-expanded={peekOpen}
            >
              {peekOpen ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
              <IconTerminal size={11} />
              <span>终端摘录</span>
            </button>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
              <div className="dsh-fleet-screen-toggle" role="group" aria-label="摘录显示模式">
                <button type="button" className={peekMode === 'rendered' ? 'is-active' : ''} onClick={() => setPeekMode('rendered')}>渲染</button>
                <button type="button" className={peekMode === 'raw' ? 'is-active' : ''} onClick={() => setPeekMode('raw')}>原文</button>
              </div>
              {typeof onRefreshScreen === 'function' && (
                <button
                  type="button"
                  className="dsh-fleet-ghost-btn"
                  disabled={screenLoading}
                  onClick={() => void onRefreshScreen()}
                  title="刷新终端屏幕"
                  aria-label="刷新终端屏幕"
                >
                  <IconRefresh size={11} />
                </button>
              )}
              {typeof onOpenTerminal === 'function' && (
                <button
                  type="button"
                  className="dsh-fleet-ghost-btn"
                  onClick={() => onOpenTerminal(pane)}
                  title="切换到完整交互终端"
                >
                  终端
                </button>
              )}
            </div>
          </div>
          {peekOpen && (
            <div className="dsh-fleet-ins-peek">
              {screenLoading && peekLines.length === 0
                ? <div className="dsh-fleet-screen-empty">正在读取终端输出…</div>
                : peekLines.length > 0
                  ? <DetailRichExcerpt rawText={screenData?.text} mode={peekMode} maxLines={18} onOpenFile={onOpenFile} />
                  : <div className="dsh-fleet-screen-empty">{screenData?.text ? '当前仅检测到终端状态栏，暂无正文输出。' : '暂无终端输出样本'}</div>}
            </div>
          )}
        </section>
      )}

      {/* 4. Git Changed Files Quick-Jump */}
      {(dirtyAssets.length > 0 || pane.branch) && (
        <section className="dsh-fleet-ins-card">
          <div className="dsh-fleet-ins-card-head">
            <span className="dsh-fleet-ins-card-title">
              <IconGitBranch size={11} />
              <span>{pane.branch || '工作区变更'}</span>
            </span>
            {dirtyAssets.length > 0 && (
              <span className="dsh-fleet-pill dsh-fleet-num">{dirtyAssets.length} 变更</span>
            )}
          </div>
          {dirtyAssets.length > 0 ? (
            <div className="dsh-fleet-ins-git-list">
              {dirtyAssets.map((item) => {
                const tone = gitStatusTone(item.gitStatus)
                return (
                  <div key={item.path} className="dsh-fleet-ins-git-row">
                    <button
                      type="button"
                      className="dsh-fleet-ins-git-open"
                      onClick={() => onOpenFile?.({ target: item.path, source: 'inspector-git' })}
                      title={`预览 ${item.path}`}
                    >
                      <span className={`dsh-fleet-wt-git dsh-fleet-wt-git--${tone}`}>
                        {item.gitStatus || 'M'}
                      </span>
                      <span className="dsh-fleet-ins-git-name">{item.name || item.path}</span>
                    </button>
                    {typeof onOpenDiff === 'function' && (
                      <button
                        type="button"
                        className="dsh-fleet-ghost-btn"
                        onClick={() => onOpenDiff(item.path)}
                        title={`在 Diff 中查看 ${item.path}`}
                        aria-label={`查看 ${item.name} Diff`}
                      >
                        <IconDiff size={11} />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="dsh-fleet-ins-hint">工作区暂无追踪到的未提交修改</div>
          )}
        </section>
      )}

      {/* 5. Interactive Swarm Collaboration Card */}
      {swarm && (
        <section className="dsh-fleet-inspector-swarm dsh-fleet-num">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 11.5 }}>
            <strong style={{ fontWeight: 580 }}>{swarm.title}</strong>
            <span className="dsh-fleet-pill">{swarm.state}</span>
          </div>
          <div style={{ fontSize: 11, color: 'var(--fleet-text-2)' }}>
            {swarm.totalWorkers > 0 ? `成员 ${swarm.totalWorkers}（运行 ${swarm.activeWorkers} · 完成 ${swarm.doneWorkers}）` : 'Swarm 协作会话'}
            {swarm.posts !== null ? ` · Board ${swarm.posts} 帖` : ''}
          </div>
          {Array.isArray(swarm.workers) && swarm.workers.length > 0 && (
            <div className="dsh-fleet-ins-swarm-chips">
              {swarm.workers.slice(0, 8).map((w, idx) => {
                const match = findSwarmWorkerPane(w)
                const st = w.state || w.status || 'idle'
                const dotTone = st === 'working' ? 'working' : st === 'done' ? 'success' : st === 'blocked' ? 'blocked' : 'idle'
                return (
                  <button
                    key={`${w.name || 'w'}-${idx}`}
                    type="button"
                    className="dsh-fleet-ins-swarm-chip"
                    disabled={!match || typeof onSelectPane !== 'function'}
                    onClick={() => match && onSelectPane?.(match.id)}
                    title={match ? `切换到成员 ${w.name}` : (w.task || w.name)}
                  >
                    <span className={`dsh-fleet-dot dsh-fleet-dot--${dotTone}`} />
                    <span>{w.name || `worker-${idx + 1}`}</span>
                  </button>
                )
              })}
            </div>
          )}
        </section>
      )}

      {/* 6. Visual Telemetry Summary */}
      <section className="dsh-fleet-ins-card">
        <div className="dsh-fleet-ins-card-head">
          <span className="dsh-fleet-ins-card-title">
            <IconSliders size={11} />
            <span>遥测与上下文</span>
          </span>
          {runtime?.effort && (
            <span className="dsh-fleet-pill dsh-fleet-num" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 10 }}>
              {runtime.effort}
            </span>
          )}
        </div>
        {metricsSummary ? (
          <div className="dsh-fleet-num" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {metricsSummary.contextPercent !== null && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 11, color: 'var(--fleet-text-2)' }}>
                  <span>上下文窗口</span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <strong
                      style={{
                        color: metricsSummary.contextPercent >= 80
                          ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))'
                          : metricsSummary.contextPercent >= 65
                            ? 'var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked))'
                            : 'var(--fleet-text)',
                      }}
                    >
                      {metricsSummary.contextPercent}%
                    </strong>
                    {metricsSummary.contextPercent >= 80 && canCompact && (
                      <button
                        type="button"
                        className="dsh-fleet-btn dsh-fleet-btn--sm"
                        disabled={actionBusy}
                        onClick={() => void handleCompact()}
                        title="上下文占用偏高，立即发送 /compact 压缩"
                      >
                        <IconZap size={10} />
                        <span>/compact</span>
                      </button>
                    )}
                  </div>
                </div>
                <div style={{ height: 5, borderRadius: 999, background: 'var(--fleet-border)', overflow: 'hidden' }}>
                  <div
                    style={{
                      height: '100%',
                      borderRadius: 999,
                      width: `${Math.max(2, Math.min(100, metricsSummary.contextPercent))}%`,
                      background: metricsSummary.contextPercent >= 80
                        ? 'var(--dsw-alias-state-error-primary, var(--fleet-c-error))'
                        : metricsSummary.contextPercent >= 65
                          ? 'var(--dsw-alias-state-warning-primary, var(--fleet-c-blocked))'
                          : 'var(--dsw-alias-state-business-primary, var(--fleet-accent))',
                    }}
                  />
                </div>
              </div>
            )}

            <div className="dsh-fleet-ins-stat-grid">
              {metricsSummary.totalTokens !== null && (
                <div className="dsh-fleet-ins-stat">
                  <span className="dsh-fleet-ins-stat-k">Token</span>
                  <strong className="dsh-fleet-ins-stat-v">{formatTokensCompact(metricsSummary.totalTokens)}</strong>
                </div>
              )}
              {metricsSummary.cacheHitPercent !== null && (
                <div className="dsh-fleet-ins-stat">
                  <span className="dsh-fleet-ins-stat-k">缓存命中</span>
                  <strong
                    className="dsh-fleet-ins-stat-v"
                    style={{
                      color: metricsSummary.cacheHitPercent >= 70
                        ? 'var(--dsw-alias-state-success-primary, var(--fleet-c-success))'
                        : 'var(--fleet-text)',
                    }}
                  >
                    {metricsSummary.cacheHitPercent}%
                  </strong>
                </div>
              )}
              {metricsSummary.tokensPerSec !== null && (
                <div className="dsh-fleet-ins-stat">
                  <span className="dsh-fleet-ins-stat-k">吞吐</span>
                  <strong className="dsh-fleet-ins-stat-v">{metricsSummary.tokensPerSec}/s</strong>
                </div>
              )}
              {metricsSummary.latencyP50Ms !== null ? (
                <div className="dsh-fleet-ins-stat">
                  <span className="dsh-fleet-ins-stat-k">P50 响应</span>
                  <strong className="dsh-fleet-ins-stat-v">{formatElapsed(metricsSummary.latencyP50Ms)}</strong>
                </div>
              ) : metricsSummary.turns !== null ? (
                <div className="dsh-fleet-ins-stat">
                  <span className="dsh-fleet-ins-stat-k">轮次</span>
                  <strong className="dsh-fleet-ins-stat-v">{metricsSummary.turns}</strong>
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="dsh-fleet-ins-hint">等待会话遥测样本</div>
        )}
      </section>

      {/* 7. Runtime & Workspace Coordinates */}
      <section className="dsh-fleet-section">
        <div className="dsh-fleet-section-title">运行态与坐标</div>
        <div className="dsh-fleet-kv">
          {runtime?.model && (
            <>
              <span className="dsh-fleet-kv-k">模型</span>
              <span className="dsh-fleet-kv-v" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11 }}>{runtime.model}</span>
            </>
          )}
          {runtime?.mode && (
            <>
              <span className="dsh-fleet-kv-k">模式</span>
              <span className="dsh-fleet-kv-v" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: runtime.modeColor }} />
                <span style={{ fontFamily: 'var(--fleet-mono)', fontSize: 11 }}>{runtime.mode}</span>
              </span>
            </>
          )}
          <span className="dsh-fleet-kv-k">主机</span>
          <span className="dsh-fleet-kv-v" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <IconServer size={11} />
            <span>{isRemote ? machine : '本机'}</span>
          </span>
          <span className="dsh-fleet-kv-k">工作区</span>
          <span className="dsh-fleet-kv-v">{pane.workspaceLabel} / {pane.tabLabel}</span>
          {pane.worktree && (
            <>
              <span className="dsh-fleet-kv-k">Worktree</span>
              <span className="dsh-fleet-kv-v" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontFamily: 'var(--fleet-mono)', fontSize: 11 }}>
                <IconWorktree size={11} />
                <span>{pane.worktree}</span>
              </span>
            </>
          )}
          <span className="dsh-fleet-kv-k">目录</span>
          <span className="dsh-fleet-kv-v" style={{ fontFamily: 'var(--fleet-mono)', fontSize: 10.5 }}>{pane.cwd}</span>
          <span className="dsh-fleet-kv-k">最近输出</span>
          <span className="dsh-fleet-kv-v dsh-fleet-num">
            {pane.outputAt !== null ? `${formatElapsed(Math.max(0, now - pane.outputAt))} 前` : '—'}
          </span>
          <span className="dsh-fleet-kv-k">Revision</span>
          <span className="dsh-fleet-kv-v dsh-fleet-num">#{pane.revision}</span>
        </div>
      </section>
    </aside>
  )
}
