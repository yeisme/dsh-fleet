/**
 * Center Stage of the Fleet Control Room (V7):
 *  - DSH-native borderless underline tabs (`对话`, `交互终端`, `变更 Diff`)
 *  - De-boxed editorial dialogue stream: bare assistant prose on `--fleet-bg`,
 *    DSH right-aligned soft-blue user bubbles (`--dsw-specific-bubble`),
 *    quiet borderless collapsible reasoning & tool steps, CompactionCard, SwarmMissionCard,
 *    windowed long-transcript rendering, and Live Working Presence Bar
 *  - Zero-lag xterm.js Interactive TUI with Herdr PTY attach
 *  - Blocked Approval Fast-Path with strict expectRevision (refreshes & warns on 409, NEVER auto-retries)
 *  - DSH-native SmartComposer when writable && status !== 'blocked'; ZERO textarea/input when read-only/offline
 *  - Fixed bottom Runtime Status & Telemetry Dock (`.dsh-fleet-dock--fixed`) pinned at Stage bottom
 *  - Secondary actions (`转交`, `新会话继续`, `复制上下文`, `重启`, `关闭`) unified in header `更多` menu
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppleSelect } from '../ui/primitives/apple-select.jsx'
import { formatElapsed } from '../../shared/fleet/attention.js'
import { stripAnsi } from './ansi.js'
import { ComposerDock, DockNoticeStrip } from './composer-dock.jsx'
import { SmartComposer } from './composer.jsx'
import { GitDiffView } from './diff-view.jsx'
import { paneDisplayTitle, paneWorkBrief } from './hover-card.jsx'
import {
  AgentGlyph,
  IconAlert,
  IconArrowDown,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconCopy,
  IconExpand,
  IconExternal,
  IconEye,
  IconFile,
  IconGitBranch,
  IconMore,
  IconRefresh,
  IconServer,
  IconTerminal,
  IconTransfer,
  IconWorktree,
} from './icons.jsx'
import { InteractiveTui } from './interactive-tui.jsx'
import { OvisApprovalCard, extractPendingApproval } from './session-surface.jsx'
import { RichMarkdown, RichToolCard } from './rich-render.jsx'
import { dotClassFor, isBotPane, machineKeyOf, statusLabelFor } from './roster.jsx'
import {
  extractRuntimeFooter,
  mergeRuntimeInfo,
  parseCompactionSystemText,
  parseScreenDigest,
} from './screen-digest.js'
import { extractFileReferences } from './file-link-helpers.js'
import { CompactionCard, SwarmMissionCard } from './swarm-card.jsx'

const WRITABLE_REASON_TEXT = {
  'not-an-agent': '该面板为普通终端（非 Agent），仅支持只读查看',
  'policy-read-only': '当前写策略为只读（read-only），面板不提供输入框',
  'policy-dsh-only': '当前写策略仅允许写入 DSH 创建的 Agent，该外部会话只读',
  offline: 'herdr 已断开，当前处于只读离线状态',
}

const FRAME_REASON_TEXT = {
  'no-transcript': '未找到该 Agent 的会话记录文件',
  'not-yet': 'Agent 刚启动，暂未产生对话记录',
  'unsupported-agent': '当前 Agent 类型暂不支持对话记录解析',
  unreadable: '会话记录文件无法读取或解析失败',
}

const APPROVAL_KEYS = [
  { key: '1', label: '1' },
  { key: '2', label: '2' },
  { key: '3', label: '3' },
  { key: 'y', label: 'y' },
  { key: 'n', label: 'n' },
  { key: 'enter', label: 'Enter' },
  { key: 'esc', label: 'Esc' },
]

/* ------------------------------------------------------------------- Frame rendering (DSH Editorial Style) */

function CopyMarkdownButton({ text }) {
  const [copiedMd, setCopiedMd] = useState(false)

  async function handleCopy(e) {
    e.stopPropagation()
    try {
      await globalThis.navigator?.clipboard?.writeText(String(text ?? ''))
      setCopiedMd(true)
      setTimeout(() => setCopiedMd(false), 1500)
    } catch { /* ignore clipboard errors */ }
  }

  return (
    <button
      type="button"
      className="dsh-fleet-prose-copy-btn"
      onClick={(e) => void handleCopy(e)}
      title="复制 Markdown"
      aria-label="复制 Markdown"
    >
      {copiedMd ? <IconCheck size={11} /> : <IconCopy size={11} />}
      <span>{copiedMd ? '已复制' : '复制'}</span>
    </button>
  )
}

function AssistantMicroHeader({ pane, isBot, isRemote, modelLabel, at, now, text, badge = null }) {
  const agentKind = pane?.agent?.kind || 'agent'
  const label = modelLabel || pane?.agent?.display || pane?.agent?.name || agentKind
  return (
    <div className="dsh-fleet-prose-header">
      <div className="dsh-fleet-prose-identity">
        <AgentGlyph kind={agentKind} isBot={isBot} isRemote={isRemote} size={15} />
        <span className="dsh-fleet-prose-model" title={label}>{label}</span>
        {badge && <span className="dsh-fleet-prose-badge">{badge}</span>}
        {typeof at === 'number' && (
          <span className="dsh-fleet-prose-time dsh-fleet-num">
            {formatElapsed(Math.max(0, now - at))} 前
          </span>
        )}
      </div>
      <CopyMarkdownButton text={text} />
    </div>
  )
}

function FrameItem({ frame, now, pane = null, isBot = false, isRemote = false, modelLabel = null, onOpenFile = null, resolveRawUrl = null }) {
  if (frame.kind === 'session') {
    return (
      <div className="dsh-fleet-frame-session">
        <span>session {frame.sessionId}</span>
        <span>·</span>
        <span className="dsh-fleet-frame-session-cwd">{frame.cwd}</span>
      </div>
    )
  }
  if (frame.kind === 'text') {
    const isUser = frame.role === 'user'
    if (isUser) {
      return (
        <div className="dsh-fleet-user-turn">
          <div className="dsh-fleet-user-bubble">
            <RichMarkdown text={frame.text} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />
          </div>
          {typeof frame.at === 'number' && (
            <span className="dsh-fleet-turn-time dsh-fleet-num">
              {formatElapsed(now - frame.at)} 前
            </span>
          )}
        </div>
      )
    }
    if (frame.role === 'system') {
      const compaction = parseCompactionSystemText(frame.text)
      if (compaction) {
        return (
          <CompactionCard
            title={compaction.title}
            stats={compaction.stats}
            summary={compaction.summary}
            renderSummary={(summaryText) => (
              <RichMarkdown text={summaryText} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />
            )}
          />
        )
      }
    }
    return (
      <article className="dsh-fleet-frame-prose">
        {frame.role === 'system' ? (
          <div className="dsh-fleet-prose-tag">系统消息</div>
        ) : (
          <AssistantMicroHeader
            pane={pane}
            isBot={isBot}
            isRemote={isRemote}
            modelLabel={modelLabel}
            at={frame.at}
            now={now}
            text={frame.text}
          />
        )}
        <RichMarkdown text={frame.text} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />
      </article>
    )
  }
  if (frame.kind === 'reasoning') {
    return (
      <details className="dsh-fleet-frame-reasoning">
        <summary>
          <IconChevronRight size={12} className="dsh-fleet-reasoning-chev" />
          <span>思考过程</span>
        </summary>
        <div className="dsh-fleet-reasoning-body">
          <RichMarkdown text={frame.text} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />
        </div>
      </details>
    )
  }
  if (frame.kind === 'work') {
    return <RichToolCard frame={frame} onOpenFile={onOpenFile} />
  }
  if (frame.kind === 'final') {
    const finalBadge = typeof frame.ms === 'number'
      ? `已完成 · ${formatElapsed(frame.ms)}`
      : '已完成'
    return (
      <article className="dsh-fleet-frame-final dsh-fleet-frame-prose">
        <AssistantMicroHeader
          pane={pane}
          isBot={isBot}
          isRemote={isRemote}
          modelLabel={modelLabel}
          at={frame.at}
          now={now}
          text={frame.text}
          badge={finalBadge}
        />
        <RichMarkdown text={frame.text} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />
      </article>
    )
  }
  return null
}

/* ------------------------------------------------------------------- Handoff context formatter */

export function formatHandoffContext(pane, frames) {
  const recent = (frames ?? [])
    .filter((f) => f.kind === 'text' || f.kind === 'final')
    .slice(-20)
  const lines = [
    `<外部会话上下文 pane="${pane.id}" agent="${pane.agent?.kind ?? 'shell'}" cwd="${pane.cwd}">`,
  ]
  for (const f of recent) {
    const role = f.kind === 'final' ? 'assistant' : f.role
    lines.push(`[${role}] ${f.text}`)
  }
  lines.push('</外部会话上下文>')
  const joined = lines.join('\n')
  return joined.length > 8000 ? `${joined.slice(0, 7960)}\n…（已按 8k 字符上限截断）\n</外部会话上下文>` : joined
}

export function formatAgentHandoffMessage(pane, frames) {
  const sourceName = pane.agent?.name
    ? `@${pane.agent.name}`
    : `@${pane.title || pane.id}`
  const relevant = (frames ?? []).filter((f) => f.kind === 'final' || f.kind === 'text')
  const latestFinal = [...relevant].reverse().find((f) => f.kind === 'final')
  const latestText = [...relevant].reverse().find((f) => f.kind === 'text' && f.role !== 'user')
    ?? [...relevant].reverse().find((f) => f.kind === 'text')
  const rawSummary = latestFinal?.text || latestText?.text || pane.summary || '（暂无摘要）'
  const summary = rawSummary.length > 1200 ? `${rawSummary.slice(0, 1200)}…` : rawSummary
  const lines = [
    `<来自 ${sourceName} 的交接>`,
    `来源：${pane.title || pane.id} (${pane.id})`,
    `目录：${pane.cwd || '—'}`,
    '',
    '最新进展：',
    summary,
    '',
    '请基于以上交接继续处理。',
    `</来自 ${sourceName} 的交接>`,
  ]
  const joined = lines.join('\n')
  return joined.length > 2000
    ? `${joined.slice(0, 1950)}\n…（已截断）\n</来自 ${sourceName} 的交接>`
    : joined
}

/* ------------------------------------------------------------------- Live Screen Structured Digest (De-boxed) */

function LiveScreenDigest({ blocks, onSwitchToScreen, onOpenFile = null, resolveRawUrl = null }) {
  return (
    <div className="dsh-fleet-digest-stream">
      <div className="dsh-fleet-digest-bar">
        <span>实时屏幕解析</span>
        <button
          type="button"
          className="dsh-fleet-digest-link"
          onClick={onSwitchToScreen}
        >
          <IconTerminal size={12} />
          <span>切到交互终端</span>
        </button>
      </div>

      {blocks.map((block, idx) => {
        if (block.kind === 'thought') {
          const hasDetail = Boolean(block.body && block.body !== block.title)
          return (
            <details key={idx} className="dsh-fleet-frame-reasoning dsh-fleet-frame-enter">
              <summary>
                <IconChevronRight size={12} className="dsh-fleet-reasoning-chev" />
                <span>{block.title || '思考过程'}</span>
              </summary>
              {hasDetail && (
                <div className="dsh-fleet-reasoning-body">
                  <RichMarkdown text={block.body} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />
                </div>
              )}
            </details>
          )
        }
        if (block.kind === 'tool') {
          const refs = typeof onOpenFile === 'function'
            ? extractFileReferences(block.body || '', { includeBare: true, includeDirs: false })
            : []
          return (
            <div key={idx} className="dsh-fleet-digest-tool dsh-fleet-frame-enter">
              <span className="dsh-fleet-dot dsh-fleet-dot--done" style={{ marginTop: 6 }} />
              <span className="dsh-fleet-digest-tool-verb">{block.title || 'Tool'}</span>
              {refs.length > 0 ? (
                <span className="dsh-fleet-digest-tool-body dsh-fleet-work-obj--files">
                  {refs.slice(0, 2).map((ref) => (
                    <button
                      key={ref.path}
                      type="button"
                      className="dsh-fleet-file-chip"
                      onClick={() => onOpenFile({
                        target: ref.path,
                        line: ref.line,
                        endLine: ref.endLine,
                        col: ref.col,
                        source: 'tool-read',
                      })}
                      title={`点击预览 ${ref.raw}`}
                    >
                      <IconFile size={11} />
                      <span className="dsh-fleet-file-chip-path">{ref.path}{ref.line ? `:${ref.line}` : ''}</span>
                    </button>
                  ))}
                </span>
              ) : (
                <span className="dsh-fleet-digest-tool-body">{block.body}</span>
              )}
            </div>
          )
        }
        if (block.kind === 'meta') {
          return (
            <div key={idx} className="dsh-fleet-digest-meta">
              {block.body}
            </div>
          )
        }
        if (block.kind === 'prompt') {
          return (
            <div key={idx} className="dsh-fleet-user-turn dsh-fleet-frame-enter">
              <div className="dsh-fleet-user-bubble">
                <RichMarkdown text={block.body} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />
              </div>
            </div>
          )
        }
        return (
          <article key={idx} className="dsh-fleet-frame-prose dsh-fleet-frame-enter">
            <RichMarkdown text={block.body} onOpenFile={onOpenFile} resolveRawUrl={resolveRawUrl} />
          </article>
        )
      })}
    </div>
  )
}

/* ------------------------------------------------------------------- Stage header branch/worktree dedup */

export function deduplicateBranchWorktree(branch, worktree) {
  const b = typeof branch === 'string' ? branch.trim() : ''
  const w = typeof worktree === 'string' ? worktree.trim() : ''
  if (!b && !w) return { branch: null, worktree: null, combined: false }
  if (b && !w) return { branch: b, worktree: null, combined: false }
  if (!b && w) return { branch: null, worktree: w, combined: false }
  const bNorm = b.toLowerCase()
  const wNorm = w.toLowerCase()
  if (wNorm === bNorm || wNorm.includes(bNorm)) {
    return { branch: b, worktree: null, combined: true, rawWorktree: w }
  }
  return { branch: b, worktree: w, combined: false }
}

/* ------------------------------------------------------------------- Stage component */

export function Stage({
  pane,
  panes = [],
  now,
  seen,
  activeTab,
  hideInnerTabs = false,
  onTabChange,
  framesData,
  framesLoading,
  onLoadEarlier,
  screenData,
  screenLoading,
  onRefreshScreen,
  onAct,
  onHandoff,
  onHandoffContinue,
  inspectorOpen,
  onToggleInspector,
  compact = false,
  hideHeader = false,
  onOpenMain = null,
  transport = null,
  baseUrl = '',
  machines = [],
  onOpenMachines = null,
  onOpenOfficialTerminal = null,
  onOpenSshTerminal = null,
  onRenamePane = null,
  onMetricsChange = null,
  terminalInitialMode = null,
  sshMachine = null,
  onTerminalSourceChange = null,
  onOpenFile = null,
  onOpenAssets = null,
  assetsOpen = false,
  assetsCount = 0,
  externalInsertProp = null,
  diffFocusFileProp = null,
}) {
  const [answerText, setAnswerText] = useState('')
  const [answerEnter, setAnswerEnter] = useState(true)
  const [sending, setSending] = useState(false)
  const [actionNotice, setActionNotice] = useState(null) // { kind/tone: 'warn' | 'error' | 'info' | 'success', text, actionLabel?, onAction? }
  const [pendingConfirm, setPendingConfirm] = useState(null) // 'restart' | 'close' | null
  const [copied, setCopied] = useState(false)
  const [handoffOpen, setHandoffOpen] = useState(false)
  const [handoffTargetId, setHandoffTargetId] = useState('')
  const [handoffText, setHandoffText] = useState('')
  const [handoffSending, setHandoffSending] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [keysOpen, setKeysOpen] = useState(false)
  const [metrics, setMetrics] = useState(null)
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const [hasUnreadBelow, setHasUnreadBelow] = useState(false)
  const [visibleFrameLimit, setVisibleFrameLimit] = useState(80)
  const [diffFocusFile, setDiffFocusFile] = useState(null)
  const [diffBase, setDiffBase] = useState(null)
  const [externalInsert, setExternalInsert] = useState(null)
  const [mountedTabs, setMountedTabs] = useState(() => new Set(['transcript']))
  const insertSeqRef = useRef(1)
  const moreRef = useRef(null)
  const scrollRef = useRef(null)
  const stickToBottomRef = useRef(true)
  const prevFrameMetaRef = useRef({ paneId: null, count: 0, lastId: null })

  const originBase = useMemo(
    () => (baseUrl || (transport?.baseUrl ?? '')).replace(/\/plugin\/f(?:leet)\/?$/, ''),
    [baseUrl, transport?.baseUrl],
  )

  useEffect(() => {
    setActionNotice(null)
    setPendingConfirm(null)
    setCopied(false)
    setHandoffOpen(false)
    setHandoffTargetId('')
    setHandoffText('')
    setMoreOpen(false)
    setKeysOpen(false)
    setMetrics(null)
    setDiffFocusFile(null)
    setDiffBase(null)
    setExternalInsert(null)
    setMountedTabs(new Set(['transcript']))
    setVisibleFrameLimit(80)
    setHasUnreadBelow(false)
    stickToBottomRef.current = true
    prevFrameMetaRef.current = { paneId: pane?.id ?? null, count: 0, lastId: null }
    setShowScrollBottom(false)
  }, [pane?.id])

  useEffect(() => {
    const tab = activeTab === 'screen' ? 'screen' : activeTab === 'diff' ? 'diff' : 'transcript'
    setMountedTabs((previous) => previous.has(tab) ? previous : new Set([...previous, tab]))
  }, [activeTab])

  // Fetch per-pane telemetry metrics for ComposerDock & Inspector when pane / revision / status updates
  useEffect(() => {
    const paneId = pane?.id
    if (!paneId || !pane?.agent || pane?.status === 'offline') {
      setMetrics(null)
      onMetricsChange?.(paneId ?? null, null)
      return undefined
    }
    let cancelled = false
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const fetchMetrics = async () => {
      try {
        if (typeof transport?.getMetrics === 'function') {
          const res = await transport.getMetrics(paneId)
          if (!cancelled) {
            const next = res?.ok && res.available ? res : null
            setMetrics(next)
            onMetricsChange?.(paneId, next)
          }
          return
        }
        if (typeof transport?.getMetrics !== 'function') return
        const json = await transport.getMetrics(paneId)
        if (!cancelled) {
          const next = res.ok && json?.ok && json.available ? json : null
          setMetrics(next)
          onMetricsChange?.(paneId, next)
        }
      } catch {
        if (!cancelled) {
          setMetrics(null)
          onMetricsChange?.(paneId, null)
        }
      }
    }
    void fetchMetrics()
    return () => {
      cancelled = true
      controller?.abort()
    }
  }, [transport, originBase, pane?.id, pane?.revision, pane?.status, Boolean(pane?.agent), onMetricsChange])

  // Smart auto-scroll for dialogue stream
  const handleStageScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el || activeTab !== 'transcript') {
      setShowScrollBottom(false)
      return
    }
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    const atBottom = dist <= 80
    stickToBottomRef.current = atBottom
    if (atBottom) setHasUnreadBelow(false)
    setShowScrollBottom(dist > 120)
  }, [activeTab])

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollRef.current
    if (!el) return
    stickToBottomRef.current = true
    setShowScrollBottom(false)
    setHasUnreadBelow(false)
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    } else {
      el.scrollTop = el.scrollHeight
    }
  }, [])

  const frameCount = framesData?.frames?.length ?? 0
  const lastFrameId = frameCount > 0 ? framesData.frames[frameCount - 1]?.id : null

  useEffect(() => {
    const prev = prevFrameMetaRef.current
    const samePane = prev.paneId === (pane?.id ?? null)
    const arrivedNew = samePane && prev.count > 0 && (frameCount > prev.count || (lastFrameId && lastFrameId !== prev.lastId))
    prevFrameMetaRef.current = { paneId: pane?.id ?? null, count: frameCount, lastId: lastFrameId }

    if (activeTab !== 'transcript') {
      setShowScrollBottom(false)
      return
    }
    if (!stickToBottomRef.current) {
      if (arrivedNew) setHasUnreadBelow(true)
      return
    }
    const raf = globalThis.requestAnimationFrame ?? ((cb) => setTimeout(cb, 0))
    const cancelRaf = globalThis.cancelAnimationFrame ?? clearTimeout
    const id = raf(() => {
      const el = scrollRef.current
      if (!el || !stickToBottomRef.current) return
      el.scrollTop = el.scrollHeight
      setShowScrollBottom(false)
      setHasUnreadBelow(false)
    })
    return () => cancelRaf(id)
  }, [activeTab, pane?.id, frameCount, lastFrameId])

  useEffect(() => {
    if (!moreOpen) return undefined
    const doc = globalThis.document
    if (!doc) return undefined
    const onPointerDown = (e) => {
      if (moreRef.current && !moreRef.current.contains(e.target)) {
        setMoreOpen(false)
      }
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setMoreOpen(false)
    }
    doc.addEventListener('pointerdown', onPointerDown)
    doc.addEventListener('keydown', onKeyDown)
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown)
      doc.removeEventListener('keydown', onKeyDown)
    }
  }, [moreOpen])

  const handoffTargets = useMemo(
    () => (panes ?? []).filter((p) => p.id !== pane?.id && p.agent !== null && p.writable),
    [panes, pane?.id],
  )

  useEffect(() => {
    if (!handoffOpen) return
    if (handoffTargetId && handoffTargets.some((p) => p.id === handoffTargetId)) return
    const preferred = handoffTargets.find((p) => p.status !== 'blocked') ?? handoffTargets[0]
    setHandoffTargetId(preferred?.id ?? '')
  }, [handoffOpen, handoffTargets, handoffTargetId])

  const approvalExcerpt = useMemo(() => {
    if (!screenData?.text) return pane?.summary || '等待读取最新屏幕…'
    const plain = stripAnsi(screenData.text).trim()
    const lines = plain.split('\n').filter((l) => l.trim() !== '')
    return lines.slice(-10).join('\n') || pane?.summary || ''
  }, [screenData?.text, pane?.summary])

  const digestBlocks = useMemo(() => {
    if (!screenData?.ok || !screenData.text) return []
    return parseScreenDigest(screenData.text)
  }, [screenData?.ok, screenData?.text])

  const pendingApproval = useMemo(
    () => extractPendingApproval(pane, framesData?.frames ?? []),
    [pane, framesData?.frames],
  )

  const screenFooter = useMemo(
    () => extractRuntimeFooter(screenData?.ansi || screenData?.text || ''),
    [screenData?.ansi, screenData?.text],
  )

  const runtimeInfo = useMemo(
    () => mergeRuntimeInfo(screenFooter.runtime, metrics?.runtime ?? pane?.runtime ?? null),
    [screenFooter.runtime, metrics?.runtime, pane?.runtime],
  )

  const swarmInfo = useMemo(() => {
    const base = metrics?.swarm || pane?.swarm || null
    const live = screenFooter.swarm || null
    if (!base) return live
    if (!live) return base
    const basePosts = Number.isFinite(base.posts) ? base.posts : (Number.isFinite(base.postCount) ? base.postCount : null)
    const livePosts = Number.isFinite(live.posts) ? live.posts : null
    const posts = basePosts !== null && livePosts !== null ? Math.max(basePosts, livePosts) : (livePosts ?? basePosts)
    return {
      ...base,
      ...(live.state ? { state: live.state } : {}),
      ...(posts !== null ? { posts } : {}),
    }
  }, [metrics?.swarm, screenFooter.swarm, pane?.swarm])

  const liveActivity = screenFooter.liveActivity

  const handleOpenDiffFile = useCallback((target) => {
    const file = typeof target === 'string' ? target : (target?.file ?? target?.target)
    if (file) setDiffFocusFile(file)
    onTabChange('diff')
  }, [onTabChange])

  const handleSmartOpenFile = useCallback((target) => {
    if (typeof onOpenFile === 'function') {
      onOpenFile(target)
      return
    }
    handleOpenDiffFile(target)
  }, [onOpenFile, handleOpenDiffFile])

  const resolveRawUrl = useCallback((filePath) => {
    if (!pane?.id || !filePath) return ''
    if (typeof transport?.getFileRawUrl === 'function') {
      return transport.getFileRawUrl(pane.id, filePath)
    }
    return ''
  }, [pane?.id, transport, originBase])

  useEffect(() => {
    if (externalInsertProp) {
      setExternalInsert(externalInsertProp)
    }
  }, [externalInsertProp])

  useEffect(() => {
    if (diffFocusFileProp) {
      setDiffFocusFile(diffFocusFileProp)
    }
  }, [diffFocusFileProp])

  const machineKey = pane ? machineKeyOf(pane) : 'local'
  const isRemotePane = Boolean(pane && (pane.isRemote || machineKey !== 'local'))
  const isBot = pane ? isBotPane(pane) : false
  const machineInfo = useMemo(
    () => (isRemotePane ? (machines ?? []).find((m) => m.label === machineKey) ?? { label: machineKey, target: pane?.remoteTarget ?? null } : null),
    [isRemotePane, machines, machineKey, pane?.remoteTarget],
  )

  const isOfflinePane = pane?.status === 'offline'
  const canWritePane = Boolean(pane?.writable && !isOfflinePane)

  const dockNotice = useMemo(() => {
    if (actionNotice) return actionNotice
    if (copied) {
      return { tone: 'success', text: '已复制会话上下文到剪贴板', _ephemeral: true }
    }
    if (pane?.status === 'blocked' && activeTab !== 'transcript' && activeTab !== 'screen') {
      return {
        tone: 'warn',
        text: '该 Agent 正在等待审批或回答',
        actionLabel: '查看审批',
        onAction: () => onTabChange('transcript'),
        _passive: true,
      }
    }
    if (isRemotePane && !canWritePane && activeTab !== 'screen') {
      return {
        tone: 'info',
        text: `远程主机 ${machineKey} 当前只读${machineInfo?.readOnly ? '（主机已开启只读保护）' : ''}`,
        actionLabel: typeof onOpenMachines === 'function' ? '远程主机' : null,
        onAction: () => onOpenMachines?.(machineKey),
        _passive: true,
      }
    }
    return null
  }, [actionNotice, copied, pane?.status, activeTab, isRemotePane, canWritePane, machineKey, machineInfo?.readOnly, onOpenMachines, onTabChange])

  if (!pane) {
    return (
      <main className={`dsh-fleet-stage ${compact ? 'dsh-fleet-stage--compact' : ''}`}>
        <div className="dsh-fleet-empty">
          <strong>未选择面板</strong>
          <span>从左侧名册选择一个 Agent，或按 ⌘⌥A 跳到下一个需要你处理的面板。</span>
        </div>
      </main>
    )
  }

  const label = statusLabelFor(pane, now, seen)

  async function dispatchAct(req) {
    setSending(true)
    setActionNotice(null)
    try {
      const res = await onAct(req)
      if (!res?.ok) {
        if (res?.reason === 'screen-changed') {
          // NEVER auto-retry on screen-changed: refresh screen and warn user to re-verify!
          await onRefreshScreen()
          setActionNotice({
            kind: 'warn',
            tone: 'warn',
            text: `屏幕内容已变化（当前版本 #${res.detail?.revision ?? '?'}），已刷新最新画面，请确认后再重新操作（不会自动重试）。`,
            actionLabel: '刷新屏幕',
            onAction: () => { void onRefreshScreen?.() },
          })
        } else {
          setActionNotice({
            kind: 'error',
            tone: 'error',
            text: res?.message || `操作被拒绝：${res?.reason ?? 'unknown'}`,
          })
        }
      }
      return res
    } finally {
      setSending(false)
    }
  }

  async function handleSendPromptText(fullText) {
    const text = String(fullText ?? '').trim()
    if (!text || sending) return { ok: false }
    return dispatchAct({ verb: 'prompt', pane: pane.id, text })
  }

  function handleFleetCommand(cmd) {
    if (cmd === 'diff') {
      onTabChange('diff')
    } else if (cmd === 'tui') {
      onTabChange('screen')
    } else if (cmd === 'handoff') {
      if (pane.agent && pane.writable && pane.status !== 'offline') {
        if (!handoffOpen) handleToggleHandoff()
      }
    } else if (cmd === 'interrupt') {
      if (pane.writable && pane.status !== 'offline') {
        void dispatchAct({ verb: 'interrupt', pane: pane.id })
      }
    } else if (cmd === 'compact') {
      if (pane.writable && pane.status !== 'offline') {
        void handleSendPromptText('/compact')
      }
    }
  }

  function handleStageNotice(notice) {
    if (!notice || !notice.text) return
    const tone = notice.tone || notice.kind || 'info'
    setActionNotice({ kind: tone, tone, text: notice.text })
  }

  function handleInsertDiffComment(payload) {
    if (!payload) return
    const commentText = typeof payload === 'string'
      ? payload
      : [
          `关于 \`${payload.file}:${payload.line}\` 的审查批注：`,
          payload.code ? `> \`${String(payload.code).trim()}\`` : null,
          payload.comment || '',
        ].filter(Boolean).join('\n')
    const chip = typeof payload === 'object' && payload.file
      ? {
          id: `comment:${payload.file}:${payload.line}:${insertSeqRef.current}`,
          kind: 'comment',
          label: `${payload.file}:${payload.line}`,
          file: payload.file,
          line: payload.line,
          code: payload.code || '',
          comment: payload.comment || '',
        }
      : null
    setExternalInsert({
      id: `ins-${insertSeqRef.current++}`,
      ...(chip ? { chip } : {}),
      text: commentText,
      focus: true,
    })
    onTabChange('transcript')
  }

  function handleSelectDiffBase(base) {
    if (typeof base === 'string' && base.trim()) {
      setDiffBase(base.trim())
    }
    onTabChange('diff')
  }

  function handleComposerHandoff(target) {
    const targetId = typeof target === 'string' ? target : target?.id ?? target?.paneId ?? ''
    if (targetId) {
      setHandoffTargetId(targetId)
      setHandoffText(formatAgentHandoffMessage(pane, framesData?.frames ?? []))
      setHandoffOpen(true)
    } else if (!handoffOpen) {
      handleToggleHandoff()
    }
  }

  function handleRequestDiffReview(summaryText) {
    const preferred = handoffTargets.find((p) => p.status !== 'blocked') ?? handoffTargets[0]
    if (!handoffTargetId || !handoffTargets.some((p) => p.id === handoffTargetId)) {
      setHandoffTargetId(preferred?.id ?? '')
    }
    const body = typeof summaryText === 'string' && summaryText.trim()
      ? summaryText.trim()
      : `请审查 ${pane.title || pane.id} (${pane.cwd || '—'}) 当前工作区的未提交 Diff，指出潜在问题与改进建议。`
    setHandoffText(body)
    setHandoffOpen(true)
  }

  async function handleSendAnswer(e) {
    e?.preventDefault()
    const text = answerText.trim()
    if (!text || sending || typeof screenData?.revision !== 'number') return
    const res = await dispatchAct({
      verb: 'answer',
      pane: pane.id,
      text,
      enter: answerEnter,
      expectRevision: screenData.revision,
    })
    if (res?.ok) setAnswerText('')
  }

  async function handleSendKey(key) {
    const revision = typeof screenData?.revision === 'number'
      ? screenData.revision
      : typeof pendingApproval?.revision === 'number'
        ? pendingApproval.revision
        : typeof pane?.revision === 'number'
          ? pane.revision
          : null
    if (sending || revision === null) return
    await dispatchAct({
      verb: 'keys',
      pane: pane.id,
      keys: [key],
      expectRevision: revision,
    })
  }

  function handleApprovalApprove() {
    void handleSendKey('y')
  }

  function handleApprovalDeny() {
    void handleSendKey('n')
  }

  async function handleConfirmedDanger(verb) {
    setPendingConfirm(null)
    await dispatchAct({ verb, pane: pane.id, confirm: true })
  }

  async function handleCopyContext() {
    const text = formatHandoffContext(pane, framesData?.frames ?? [])
    try {
      await globalThis.navigator?.clipboard?.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      setActionNotice({ kind: 'info', text: '无法访问剪贴板，请手动复制上下文。' })
    }
  }

  function handleToggleHandoff() {
    if (handoffOpen) {
      setHandoffOpen(false)
      return
    }
    const preferred = handoffTargets.find((p) => p.status !== 'blocked') ?? handoffTargets[0]
    setHandoffTargetId(preferred?.id ?? '')
    setHandoffText(formatAgentHandoffMessage(pane, framesData?.frames ?? []))
    setHandoffOpen(true)
  }

  async function handleSubmitHandoff(e) {
    e?.preventDefault()
    const text = handoffText.trim()
    if (!text || !handoffTargetId || handoffSending) return
    setHandoffSending(true)
    try {
      const res = typeof onHandoff === 'function'
        ? await onHandoff(handoffTargetId, text)
        : await onAct?.({ verb: 'prompt', pane: handoffTargetId, text })
      if (res?.ok) {
        setHandoffOpen(false)
      } else if (res) {
        setActionNotice({
          kind: 'error',
          text: res.message || `交接失败：${res.reason ?? 'unknown'}`,
        })
      }
    } finally {
      setHandoffSending(false)
    }
  }

  const displayTitle = paneDisplayTitle(pane)
  const displayBrief = paneWorkBrief(pane)
  const gitMeta = deduplicateBranchWorktree(pane.branch, pane.worktree)
  const showComposer = activeTab !== 'screen' && canWritePane && pane.status !== 'blocked'
  const showReadonlyBar = activeTab !== 'screen' && !canWritePane
  const showHandoffDrawer = Boolean(pane.agent && canWritePane && handoffOpen)
  const showFooter = showComposer || showReadonlyBar || showHandoffDrawer || (activeTab !== 'screen' && Boolean(dockNotice))
  const allFrames = framesData?.frames ?? []
  const hiddenLocalCount = allFrames.length > 100 ? Math.max(0, allFrames.length - visibleFrameLimit) : 0
  const visibleFrames = hiddenLocalCount > 0 ? allFrames.slice(-visibleFrameLimit) : allFrames
  const workingPresenceLabel = liveActivity?.label || displayBrief || '正在处理中…'

  return (
    <main
      className={`dsh-fleet-stage ${compact ? 'dsh-fleet-stage--compact' : ''}`}
      data-pane-readonly={!canWritePane ? '' : undefined}
    >
      {/* Header */}
      {!hideHeader && <header className="dsh-fleet-stage-header">
        <div className="dsh-fleet-stage-title-wrap">
          {compact ? (
            <div className="dsh-fleet-stage-title">
              <span className={dotClassFor(pane, now)} title={label} />
              {pane.agent !== null && (
                <AgentGlyph kind={pane.agent?.kind} isBot={isBot} isRemote={isRemotePane} size={14} />
              )}
              <span className="dsh-fleet-stage-title-text" title={displayTitle}>
                {displayTitle}
              </span>
              {isRemotePane && (
                <span className="dsh-fleet-pill dsh-fleet-pill--remote" title={`远程主机 ${machineKey}`}>
                  <IconServer size={10} />
                  <span>{machineKey}</span>
                </span>
              )}
              <span className="dsh-fleet-row-time dsh-fleet-num">
                · {label} · {formatElapsed(now - pane.stateSince)}
              </span>
            </div>
          ) : (
            <>
              <div className="dsh-fleet-stage-title">
                <span className={dotClassFor(pane, now)} title={label} />
                {pane.agent !== null && (
                  <AgentGlyph kind={pane.agent?.kind} isBot={isBot} isRemote={isRemotePane} size={16} />
                )}
                <span className="dsh-fleet-stage-title-text" title={displayTitle}>{displayTitle}</span>
                <span className="dsh-fleet-pill">{label}</span>
                {isRemotePane && (
                  <span className="dsh-fleet-pill dsh-fleet-pill--remote" title={`远程主机 ${machineKey}`}>
                    <IconServer size={10} />
                    <span>{machineKey}</span>
                  </span>
                )}
                {gitMeta.branch && (
                  <span
                    className="dsh-fleet-pill dsh-fleet-stage-git-pill"
                    title={gitMeta.combined
                      ? (gitMeta.rawWorktree && gitMeta.rawWorktree !== gitMeta.branch
                        ? `Git 分支 ${gitMeta.branch} · Worktree ${gitMeta.rawWorktree}`
                        : `Git 分支 / Worktree ${gitMeta.branch}`)
                      : `Git 分支 ${gitMeta.branch}`}
                  >
                    <IconGitBranch size={10} />
                    <span>{gitMeta.branch}</span>
                  </span>
                )}
                {gitMeta.worktree && (
                  <span className="dsh-fleet-pill dsh-fleet-stage-git-pill" title={`Git Worktree ${gitMeta.worktree}`}>
                    <IconWorktree size={10} />
                    <span>{gitMeta.worktree}</span>
                  </span>
                )}
                <span className="dsh-fleet-row-time dsh-fleet-num">{formatElapsed(now - pane.stateSince)}</span>
              </div>
              <div className="dsh-fleet-stage-sub">
                {isRemotePane ? `${machineKey} · ` : ''}{pane.workspaceLabel} / {pane.tabLabel} · {pane.cwd}
                {displayBrief ? ` · ${displayBrief}` : ''}
              </div>
            </>
          )}
        </div>

        <div className="dsh-fleet-stage-actions">
          {canWritePane && (pane.status === 'working' || pane.status === 'blocked') && (
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              disabled={sending}
              onClick={() => dispatchAct({ verb: 'interrupt', pane: pane.id })}
            >
              中断
            </button>
          )}

          {/* Unified Overflow Menu (`更多`): houses Handoff, Continue, Copy Context, Restart, Close */}
          <div className="dsh-fleet-more-wrap" ref={moreRef}>
            <button
              type="button"
              className={`dsh-fleet-ghost-btn ${moreOpen ? 'dsh-fleet-ghost-btn--active' : ''}`}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              aria-label="更多操作"
              title="更多操作"
              onClick={() => setMoreOpen((v) => !v)}
            >
              {compact ? (
                <IconMore size={14} />
              ) : (
                <>
                  <span>更多</span>
                  <IconChevronDown size={11} />
                </>
              )}
            </button>
            {moreOpen && (
              <div className="dsh-fleet-more-menu" role="menu">
                {pane.agent && (
                  <>
                    {canWritePane && (
                      <button
                        type="button"
                        role="menuitem"
                        className="dsh-fleet-more-item"
                        onClick={() => {
                          setMoreOpen(false)
                          handleToggleHandoff()
                        }}
                      >
                        <span className="dsh-fleet-more-item-lead">
                          <IconTransfer size={13} />
                          <span>{handoffOpen ? '收起转交面板' : '转交给 Agent / Bot'}</span>
                        </span>
                      </button>
                    )}
                    {typeof onHandoffContinue === 'function' && (
                      <button
                        type="button"
                        role="menuitem"
                        className="dsh-fleet-more-item"
                        onClick={() => {
                          setMoreOpen(false)
                          onHandoffContinue(pane, framesData?.frames ?? [])
                        }}
                      >
                        <span className="dsh-fleet-more-item-lead">
                          <IconExternal size={13} />
                          <span>在新会话中继续</span>
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="dsh-fleet-more-item"
                      onClick={() => {
                        setMoreOpen(false)
                        void handleCopyContext()
                      }}
                    >
                      <span className="dsh-fleet-more-item-lead">
                        {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
                        <span>{copied ? '已复制上下文' : '复制上下文'}</span>
                      </span>
                    </button>
                  </>
                )}
                {pane.agent && canWritePane && <div className="dsh-fleet-more-sep" />}
                {canWritePane && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="dsh-fleet-more-item"
                      disabled={sending}
                      onClick={() => {
                        setMoreOpen(false)
                        setPendingConfirm('restart')
                      }}
                    >
                      <span className="dsh-fleet-more-item-lead">
                        <IconRefresh size={13} />
                        <span>重启面板</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="dsh-fleet-more-item dsh-fleet-more-item--danger"
                      disabled={sending}
                      onClick={() => {
                        setMoreOpen(false)
                        setPendingConfirm('close')
                      }}
                    >
                      <span className="dsh-fleet-more-item-lead">
                        <IconClose size={13} />
                        <span>关闭面板</span>
                      </span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {compact && typeof onOpenMain === 'function' && (
            <button
              type="button"
              className="dsh-fleet-ghost-btn"
              title="在全屏工作台打开"
              aria-label="在全屏工作台打开"
              onClick={() => onOpenMain(pane.id)}
            >
              <IconExpand size={13} />
            </button>
          )}

          {!compact && typeof onOpenAssets === 'function' && (
            <button
              type="button"
              className={`dsh-fleet-ghost-btn ${assetsOpen ? 'dsh-fleet-ghost-btn--active' : ''}`}
              onClick={onOpenAssets}
              title="打开本会话资产与工作区文件树"
            >
              <IconFile size={12} />
              <span>资产</span>
              {assetsCount > 0 && (
                <span className="dsh-fleet-pill dsh-fleet-num" style={{ padding: '0 5px', fontSize: 10 }}>
                  {assetsCount}
                </span>
              )}
            </button>
          )}

          {!compact && typeof onToggleInspector === 'function' && (
            <button
              type="button"
              className={`dsh-fleet-ghost-btn ${inspectorOpen ? 'dsh-fleet-ghost-btn--active' : ''}`}
              onClick={onToggleInspector}
            >
              详情
            </button>
          )}
        </div>
      </header>}

      {/* Confirm Guard Bar for restart / close */}
      {pendingConfirm && (
        <div className="dsh-fleet-confirm-bar" role="alertdialog" aria-label="确认危险操作">
          <span>
            {pendingConfirm === 'restart'
              ? `确认重新拉起 ${pane.title || pane.id}？（若进程仍在运行，请先中断）`
              : `确认关闭面板 ${pane.title || pane.id}？此操作不可撤销。`}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm"
              onClick={() => setPendingConfirm(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--danger"
              disabled={sending}
              onClick={() => handleConfirmedDanger(pendingConfirm)}
            >
              确认{pendingConfirm === 'restart' ? '重启' : '关闭'}
            </button>
          </div>
        </div>
      )}

      {/* DSH-Native Borderless Underline Tabs (3 crisp tabs: 对话 | 交互终端 | 变更 Diff) */}
      {!hideInnerTabs && <nav className="dsh-fleet-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'transcript'}
          className={`dsh-fleet-tab ${activeTab === 'transcript' ? 'dsh-fleet-tab--active' : ''}`}
          onClick={() => onTabChange('transcript')}
        >
          对话
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'screen'}
          className={`dsh-fleet-tab ${activeTab === 'screen' ? 'dsh-fleet-tab--active' : ''}`}
          onClick={() => onTabChange('screen')}
        >
          真终端
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'diff'}
          className={`dsh-fleet-tab ${activeTab === 'diff' ? 'dsh-fleet-tab--active' : ''}`}
          onClick={() => onTabChange('diff')}
        >
          Diff
        </button>
      </nav>}

      {/* Blocked Approval Fast-Path Banner */}
      {pane.status === 'blocked' && (
        <section className="dsh-fleet-approval" aria-label="审批快速通道">
          <div className="dsh-fleet-approval-head">
            <span className="dsh-fleet-approval-title">
              <IconAlert size={14} />
              <span>等待你的审批或回答</span>
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {typeof screenData?.revision === 'number' && (
                <span className="dsh-fleet-row-time dsh-fleet-num">rev #{screenData.revision}</span>
              )}
              <button
                type="button"
                className="dsh-fleet-ghost-btn"
                onClick={onRefreshScreen}
                disabled={screenLoading}
              >
                <IconRefresh size={12} />
                <span>刷新</span>
              </button>
            </div>
          </div>
          <pre className="dsh-fleet-approval-screen">{approvalExcerpt}</pre>
          {canWritePane ? (
            <>
              <div className="dsh-fleet-approval-keys">
                {APPROVAL_KEYS.map(({ key, label: btnLabel }) => (
                  <button
                    key={key}
                    type="button"
                    className="dsh-fleet-btn dsh-fleet-btn--sm"
                    disabled={sending || typeof screenData?.revision !== 'number'}
                    onClick={() => handleSendKey(key)}
                  >
                    {btnLabel}
                  </button>
                ))}
              </div>
              <form className="dsh-fleet-approval-form" onSubmit={handleSendAnswer}>
                <input
                  type="text"
                  className="dsh-fleet-approval-input"
                  value={answerText}
                  onChange={(e) => setAnswerText(e.target.value)}
                  placeholder="输入自由文本回答（绑定当前屏幕 revision）…"
                  disabled={sending || typeof screenData?.revision !== 'number'}
                />
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--fleet-text-2)' }}>
                  <input
                    type="checkbox"
                    checked={answerEnter}
                    onChange={(e) => setAnswerEnter(e.target.checked)}
                  />
                  回车
                </label>
                <button
                  type="submit"
                  className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm"
                  disabled={sending || !answerText.trim() || typeof screenData?.revision !== 'number'}
                >
                  回复
                </button>
              </form>
            </>
          ) : (
            <div className="dsh-fleet-readonly-caption">
              <IconEye size={13} />
              <span>{WRITABLE_REASON_TEXT[pane.writableReason] ?? '当前面板只读'}</span>
            </div>
          )}
        </section>
      )}

      {/* Tab Content */}
      <div className="dsh-fleet-stage-body">
        <div
          ref={scrollRef}
          className="dsh-fleet-stage-scroll"
          onScroll={handleStageScroll}
        >
          {activeTab === 'transcript' && (
            <div className="dsh-fleet-dialogue">
              {pendingApproval && (
                <OvisApprovalCard
                  approval={pendingApproval}
                  busy={sending}
                  onApprove={handleApprovalApprove}
                  onDeny={handleApprovalDeny}
                  onAlwaysAllow={handleApprovalApprove}
                />
              )}
              {hiddenLocalCount > 0 ? (
                <div style={{ display: 'flex', justifyContent: 'center', paddingBottom: 4 }}>
                  <button
                    type="button"
                    className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-load-earlier-btn"
                    onClick={() => {
                      stickToBottomRef.current = false
                      setVisibleFrameLimit((n) => n + 50)
                    }}
                  >
                    加载更早记录 (+{Math.min(50, hiddenLocalCount)} 条)
                  </button>
                </div>
              ) : framesData?.hasEarlier && (
                <div style={{ display: 'flex', justifyContent: 'center', paddingBottom: 4 }}>
                  <button
                    type="button"
                    className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-load-earlier-btn"
                    disabled={framesLoading}
                    onClick={() => {
                      stickToBottomRef.current = false
                      setVisibleFrameLimit((n) => n + 80)
                      onLoadEarlier(framesData.cursor?.start)
                    }}
                  >
                    {framesLoading ? '加载中…' : '加载更早记录 (+50 条)'}
                  </button>
                </div>
              )}

              {framesData?.partial && (
                <div className="dsh-fleet-digest-meta">
                  会话文件较大，仅展示尾部窗口
                </div>
              )}

              {framesData && framesData.source !== 'transcript' ? (
                screenData?.ok && screenData.text && digestBlocks.length > 0 ? (
                  <LiveScreenDigest
                    blocks={digestBlocks}
                    onSwitchToScreen={() => onTabChange('screen')}
                    onOpenFile={handleSmartOpenFile}
                    resolveRawUrl={resolveRawUrl}
                  />
                ) : (
                  <div className="dsh-fleet-empty">
                    <strong>{FRAME_REASON_TEXT[framesData.reason] ?? '暂无结构化对话记录'}</strong>
                    <span>source: {framesData.source} · reason: {framesData.reason ?? 'none'}</span>
                    <button
                      type="button"
                      className="dsh-fleet-btn dsh-fleet-btn--primary"
                      onClick={() => onTabChange('screen')}
                    >
                      切换到交互终端
                    </button>
                  </div>
                )
              ) : (
                <>
                  {visibleFrames.map((frame) => (
                    <div key={frame.id} className="dsh-fleet-frame-enter">
                      <FrameItem
                        frame={frame}
                        now={now}
                        pane={pane}
                        isBot={isBot}
                        isRemote={isRemotePane}
                        modelLabel={runtimeInfo?.model || null}
                        onOpenFile={handleSmartOpenFile}
                        resolveRawUrl={resolveRawUrl}
                      />
                    </div>
                  ))}
                  {!framesLoading && allFrames.length === 0 && (
                    <div className="dsh-fleet-empty">
                      <strong>暂无结构化对话帧</strong>
                      <span>可直接发送指令，或切换到实时交互终端查看原始输出。</span>
                      <button
                        type="button"
                        className="dsh-fleet-btn dsh-fleet-btn--sm"
                        onClick={() => onTabChange('screen')}
                      >
                        <IconTerminal size={12} />
                        <span>查看实时交互终端</span>
                      </button>
                    </div>
                  )}
                </>
              )}

              {swarmInfo && (
                <SwarmMissionCard swarm={swarmInfo} compact={compact} />
              )}

              {pane.status === 'working' && (
                <div className="dsh-fleet-live-presence" role="status" aria-live="polite">
                  <span className="dsh-fleet-live-presence-shimmer" aria-hidden="true" />
                  <span className="dsh-fleet-dot dsh-fleet-dot--working" />
                  <span className="dsh-fleet-live-presence-label" title={workingPresenceLabel}>
                    {workingPresenceLabel}
                  </span>
                  <span className="dsh-fleet-live-presence-elapsed dsh-fleet-num">
                    {formatElapsed(Math.max(0, now - (pane.stateSince ?? now)))}
                  </span>
                </div>
              )}

              {(framesData?.unknownFrames ?? 0) > 0 && (
                <div className="dsh-fleet-digest-meta dsh-fleet-num" style={{ textAlign: 'center' }}>
                  已跳过 {framesData.unknownFrames} 条未识别条目
                </div>
              )}
            </div>
          )}

          {mountedTabs.has('screen') && (
            <div className="dsh-fleet-screen-wrap" style={{ display: activeTab === 'screen' ? 'block' : 'none' }}>
              {pendingApproval && (
                <OvisApprovalCard
                  approval={pendingApproval}
                  busy={sending}
                  onApprove={handleApprovalApprove}
                  onDeny={handleApprovalDeny}
                  onAlwaysAllow={handleApprovalApprove}
                />
              )}
              <InteractiveTui
                pane={pane}
                transport={transport}
                baseUrl={originBase}
                screenData={screenData}
                isFixture={transport?.kind === 'fixture'}
                machines={machines}
                initialMode={terminalInitialMode}
                sshMachine={sshMachine}
                onOpenOfficialTerminal={onOpenOfficialTerminal}
                keysOpen={pane.status === 'blocked'}
                onToggleKeys={null}
                onSourceChange={onTerminalSourceChange}
                onRefresh={onRefreshScreen}
                onOpenFile={handleSmartOpenFile}
                onStatusHint={(hint) => {
                  if (hint?.text) {
                    setActionNotice({
                      kind: hint.kind === 'error' ? 'error' : 'info',
                      tone: hint.kind === 'error' ? 'error' : 'info',
                      text: hint.text,
                    })
                  }
                }}
                visible={activeTab === 'screen'}
              />
            </div>
          )}

          {activeTab === 'diff' && (
            <GitDiffView
              pane={pane}
              transport={transport}
              baseUrl={originBase}
              writable={canWritePane}
              focusFile={diffFocusFile}
              initialBase={diffBase}
              onRequestReview={handleRequestDiffReview}
              onInsertComment={handleInsertDiffComment}
              onNotice={handleStageNotice}
            />
          )}
        </div>

        {/* Floating Circular Back-to-Bottom Button (when scrolled > 120px up in dialogue) */}
        {activeTab === 'transcript' && showScrollBottom && (
          <button
            type="button"
            className="dsh-fleet-scroll-bottom-btn"
            onClick={() => scrollToBottom(true)}
            aria-label="回到底部"
            title={hasUnreadBelow ? '有新消息，点击回到底部' : '回到底部'}
          >
            <IconArrowDown size={15} />
            {hasUnreadBelow && (
              <span className="dsh-fleet-scroll-bottom-dot" aria-label="有新消息" />
            )}
          </button>
        )}
      </div>

      {/* Screen-tab action error/hint strip when bottom composer footer is hidden */}
      {!showFooter && activeTab === 'screen' && actionNotice && (
        <div className="dsh-fleet-footer">
          <DockNoticeStrip
            notice={actionNotice}
            onDismiss={() => setActionNotice(null)}
          />
        </div>
      )}

      {/* Footer: DockNoticeStrip + Floating DSH-Native SmartComposer (ZERO inputs when read-only/offline) */}
      {showFooter && (
        <footer className={`dsh-fleet-footer ${showComposer ? 'dsh-fleet-footer--composer' : ''}`}>
          {dockNotice && (
            <DockNoticeStrip
              notice={dockNotice}
              onDismiss={dockNotice._passive ? null : () => {
                setActionNotice(null)
                setCopied(false)
              }}
            />
          )}

          {showHandoffDrawer && (
            <form className="dsh-fleet-handoff-composer" onSubmit={handleSubmitHandoff}>
              <div className="dsh-fleet-handoff-composer-head">
                <label className="dsh-fleet-handoff-label">
                  <span>目标 Agent / Bot</span>
                  <AppleSelect className='dsh-fleet-select' value={handoffTargetId} onChange={setHandoffTargetId} disabled={handoffTargets.length === 0 || handoffSending} ariaLabel='选择交接目标 Agent 或 Bot' placeholder='暂无其他可写 Agent / Bot' options={handoffTargets.map((target) => { const tag = target.agent?.name ? '@' + target.agent.name : (target.title || target.id); const suffix = target.id.startsWith('bot:') ? ' [Bot]' : ''; const blockedSuffix = target.status === 'blocked' ? ' (等待审批)' : ''; return { value: target.id, label: tag + ' · ' + (target.agent?.kind ?? 'agent') + suffix + blockedSuffix } })} />
                </label>
                <button
                  type="button"
                  className="dsh-fleet-ghost-btn"
                  onClick={() => setHandoffOpen(false)}
                >
                  收起
                </button>
              </div>
              {handoffTargets.length === 0 ? (
                <div className="dsh-fleet-readonly-caption">
                  <span>当前没有其他可写的 Agent / Bot。可在左侧切换安全锁为「全部可写」，或点击「+ 接入 Bot」。</span>
                </div>
              ) : (
                <>
                  <textarea
                    className="dsh-fleet-handoff-textarea"
                    value={handoffText}
                    onChange={(e) => setHandoffText(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault()
                        void handleSubmitHandoff()
                      }
                    }}
                    rows={4}
                    disabled={handoffSending}
                    aria-label="交接消息内容"
                  />
                  <div className="dsh-fleet-handoff-composer-foot">
                    <span style={{ fontSize: 11, color: 'var(--fleet-text-3)' }}>
                      ⌘↵ 发送交接 · 长度 {handoffText.length} 字符
                    </span>
                    <button
                      type="submit"
                      className="dsh-fleet-btn dsh-fleet-btn--primary dsh-fleet-btn--sm"
                      disabled={handoffSending || !handoffTargetId || !handoffText.trim()}
                    >
                      {handoffSending ? '发送中…' : '发送交接'}
                    </button>
                  </div>
                </>
              )}
            </form>
          )}

          {showComposer && (
            <SmartComposer
              pane={pane}
              panes={panes}
              framesData={framesData}
              machines={machines}
              onSend={handleSendPromptText}
              onFleetCommand={handleFleetCommand}
              onInterrupt={() => { void dispatchAct({ verb: 'interrupt', pane: pane.id }) }}
              onOpenSshTerminal={onOpenSshTerminal}
              onSelectDiffBase={handleSelectDiffBase}
              onHandoff={handleComposerHandoff}
              externalInsert={externalInsert}
              sending={sending}
              compact={compact}
              baseUrl={originBase}
            />
          )}

          {showReadonlyBar && (
            <div className="dsh-fleet-readonly-caption">
              <IconEye size={13} />
              <span>{WRITABLE_REASON_TEXT[pane.writableReason] ?? '该面板只读，不提供输入框'}</span>
            </div>
          )}
        </footer>
      )}

      {/* Fixed Bottom Runtime Status & Telemetry Dock (always pinned at bottom of Stage) */}
      <ComposerDock
        pane={pane}
        metrics={metrics}
        runtimeInfo={runtimeInfo}
        swarmInfo={swarmInfo}
        machineInfo={machineInfo}
        onRunSlash={canWritePane ? (cmd) => { void handleSendPromptText(cmd) } : null}
        onOpenMachines={onOpenMachines}
        onInspectWarning={(warn) => {
          onTabChange('screen')
          if (warn?.count) {
            setActionNotice({
              kind: 'warn',
              tone: 'warn',
              text: `终端报告 ${warn.count} 条告警${warn.hint ? `（${warn.hint}）` : ''}，已切换到交互终端查看详情。`,
            })
          }
        }}
        compact={compact}
      />
    </main>
  )
}
