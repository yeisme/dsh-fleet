/**
 * AgentViewport — the single surface for watching and lightly taking over ONE agent (V26).
 * Used by 指挥台详情 (density 'full'), 拓扑抽屉 / 监看墙 / Teams 抽屉 (density 'compact').
 *
 *  ┌ ● 需要你  标题                     本机 · main · 12 分钟   [在对话旁打开][带上下文开新对话][中断] ┐
 *  │ 对话流 · 终端 · Diff                                                                    │
 *  │ (审批卡)                                                                                 │
 *  │ transcript / terminal / diff                                                            │
 *  │ 回复 …                                                                    Enter 发送     │
 *  └─────────────────────────────────────────────────────────────────────────────────────────┘
 *
 * Data comes from useAgentSurface (lease + fallback + screen); every write goes through /act via respondApproval /
 * TakeoverComposer / the interrupt button. Herdr stays zero-write: "带上下文开新对话" only hands text to the host,
 * which opens a NEW native session with a prefilled draft that the person sends themselves.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { formatElapsed, isStalled, isUnread } from '../../../shared/fleet/attention.js'
import { GitDiffView } from '../../fleet/diff-view.jsx'
import { FilePreviewWorkbench } from '../../fleet/file-preview-pane.jsx'
import { AgentGlyph, IconPanelRight, IconStop, IconTerminal, IconTransfer } from '../primitives/icons.jsx'
import { formatHandoffContext, isBotPane } from '../../fleet/pane-helpers.js'
import { SessionSurface } from '../../fleet/session-surface.jsx'
import { paneDisplayTitle, paneMachineKey } from '../primitives/hover-card.jsx'
import { ApprovalCard } from '../approval/approval-card.jsx'
import { TakeoverComposer } from './takeover-composer.jsx'
import { useAgentSurface } from './use-agent-surface.js'
import { useFilePreview } from './use-file-preview.js'

/** The V26 vocabulary: one word per state, everywhere. */
export function paneStateLabel(pane, { seen = {}, now = Date.now() } = {}) {
  if (!pane) return { key: 'offline', label: '离线' }
  if (pane.agent === null) return { key: 'shell', label: '终端' }
  if (pane.status === 'blocked' || (pane.pendingPermission && typeof pane.pendingPermission === 'object')) return { key: 'needs-you', label: '需要你' }
  if (pane.status === 'working' && isStalled(pane, now)) return { key: 'stalled', label: '可能卡住' }
  if (pane.status === 'working') return { key: 'working', label: '运行中' }
  if (pane.status === 'done') return { key: isUnread(pane, seen) ? 'unread' : 'done', label: '已完成' }
  if (pane.status === 'idle') return { key: 'idle', label: '空闲' }
  if (pane.status === 'offline') return { key: 'offline', label: '离线' }
  return { key: 'unknown', label: '状态未知' }
}

/** "刚刚 / 3 分钟 / 2 小时 / 3 天" — the one duration format. */
export function formatSince(ms) {
  if (!Number.isFinite(ms) || ms < 0) return ''
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时`
  return `${Math.floor(hours / 24)} 天`
}

function machineLabel(pane) {
  const key = paneMachineKey(pane)
  return !key || key === 'local' ? '本机' : key
}

function defaultTab(pane, hasFrames, isAcp) {
  if (hasFrames) return 'transcript'
  return isAcp ? 'diff' : 'terminal'
}

/**
 * @param {{
 *   pane: object|null, transport: object|null, seen?: object, now?: number, density?: 'full'|'compact',
 *   owner?: string, leaseDelayMs?: number, initialTab?: string|null, focusSignal?: number,
 *   onPinRight?: (paneId: string) => void, onHandoff?: (pane: object, contextText: string) => void,
 *   onOpenOfficialTerminal?: (pane: object) => void, onOpenDshFile?: (path: string) => void,
 *   onClose?: () => void, onMarkSeen?: (paneId: string, seq: number) => void, headerExtra?: any,
 * }} props
 */
export function AgentViewport({
  pane,
  transport,
  seen = {},
  now = Date.now(),
  density = 'full',
  owner = 'viewport',
  leaseDelayMs = 0,
  initialTab = null,
  focusSignal = 0,
  onPinRight = null,
  onHandoff = null,
  onOpenOfficialTerminal = null,
  onOpenDshFile = null,
  onClose = null,
  onMarkSeen = null,
  headerExtra = null,
}) {
  const compact = density === 'compact'
  const surface = useAgentSurface({ pane, transport, owner, leaseDelayMs })
  const { frames, screenData, refreshScreen, paneIsAcp } = surface
  const [tabByPane, setTabByPane] = useState({})
  const [diffFocusFile, setDiffFocusFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)

  const explicitTab = pane ? (tabByPane[pane.id] ?? (initialTab || null)) : null
  const tab = explicitTab ?? defaultTab(pane, frames.length > 0, paneIsAcp)
  const setTab = useCallback((next) => {
    if (!pane) return
    setTabByPane((prev) => ({ ...prev, [pane.id]: next }))
  }, [pane?.id])

  const preview = useFilePreview({
    pane,
    transport,
    frames,
    screenText: screenData?.text ?? '',
    onFallbackToDiff: (file) => { setDiffFocusFile(file); setTab('diff') },
  })

  // Reading a finished agent's result clears its unread mark everywhere.
  useEffect(() => {
    if (pane?.status === 'done' && Number.isFinite(pane.completionSeq) && pane.completionSeq > 0) {
      onMarkSeen?.(pane.id, pane.completionSeq)
    }
  }, [pane?.id, pane?.status, pane?.completionSeq, onMarkSeen])

  useEffect(() => { setNotice(null) }, [pane?.id])

  const state = useMemo(() => paneStateLabel(pane, { seen, now }), [pane, seen, now])
  const needsApproval = Boolean(pane && pane.agent !== null && (pane.status === 'blocked' || (pane.pendingPermission && typeof pane.pendingPermission === 'object')))
  const canInterrupt = Boolean(pane && pane.writable !== false && pane.agent !== null && (pane.status === 'working' || pane.status === 'blocked'))

  const interrupt = async () => {
    if (!canInterrupt || busy || typeof transport?.act !== 'function') return
    setBusy(true)
    try {
      const res = await transport.act({ verb: 'interrupt', pane: pane.id })
      setNotice(res?.ok === false ? { tone: 'error', text: res.message || '中断失败' } : { tone: 'ok', text: '已发送中断（ctrl+c）' })
    } catch (error) {
      setNotice({ tone: 'error', text: error?.message || '中断失败' })
    } finally {
      setBusy(false)
    }
  }

  const handoff = () => {
    if (!pane || typeof onHandoff !== 'function') return
    onHandoff(pane, formatHandoffContext(pane, frames))
  }

  if (!pane) {
    return (
      <section className="fl-viewport fl-viewport--empty" data-agent-viewport="" data-density={density}>
        <div className="fl-viewport-empty">
          <strong>选择一个 Agent</strong>
          <span>在左侧名册中选择 Agent，即可在这里查看对话流、终端与 Diff，并直接审批或回复。</span>
        </div>
      </section>
    )
  }

  const title = paneDisplayTitle(pane)
  const since = Number.isFinite(pane.stateSince) ? formatSince(now - pane.stateSince) : ''
  const originBase = (transport?.baseUrl || '').replace(/\/plugin\/fleet\/?$/, '')
  const meta = [machineLabel(pane), pane.branch || pane.worktree || null, since || null].filter(Boolean)

  return (
    <section
      className={`fl-viewport${compact ? ' fl-viewport--compact' : ''}`}
      data-agent-viewport=""
      data-density={density}
      data-pane-id={pane.id}
      data-state={state.key}
      aria-label={`${title} 视口`}
    >
      <header className="fl-viewport-head">
        <span className="fl-state" data-state={state.key}>
          <span className="fl-state-dot" aria-hidden="true" />
          {state.label}
        </span>
        {pane.agent !== null
          ? <AgentGlyph kind={pane.agent?.kind} isBot={isBotPane(pane)} isRemote={machineLabel(pane) !== '本机'} size={14} />
          : <IconTerminal size={13} />}
        <strong className="fl-viewport-title" title={title}>{title}</strong>
        <span className="fl-viewport-meta" title={pane.cwd || ''}>{meta.join(' · ')}</span>
        <span className="fl-viewport-actions">
          {headerExtra}
          {typeof onPinRight === 'function' && (
            <button type="button" className="fl-vbtn" data-viewport-action="pin-right" onClick={() => onPinRight(pane.id)} title="回到对话，并在右栏持续查看这个 Agent">
              <IconPanelRight size={12} />
              {!compact && <span>在对话旁打开</span>}
            </button>
          )}
          {typeof onHandoff === 'function' && pane.agent !== null && (
            <button type="button" className="fl-vbtn" data-viewport-action="handoff" onClick={handoff} title="新建一个 DSH 原生对话，并预填这个 Agent 的上下文（由你确认后发送）">
              <IconTransfer size={12} />
              {!compact && <span>带上下文开新对话</span>}
            </button>
          )}
          {canInterrupt && (
            <button type="button" className="fl-vbtn fl-vbtn--danger" data-viewport-action="interrupt" disabled={busy} onClick={() => void interrupt()} title="发送 ctrl+c 中断当前运行">
              <IconStop size={12} />
              {!compact && <span>中断</span>}
            </button>
          )}
          {typeof onClose === 'function' && (
            <button type="button" className="fl-vbtn fl-vbtn--ghost" data-viewport-action="close" onClick={onClose} aria-label="关闭视口">×</button>
          )}
        </span>
      </header>

      <nav className="fl-viewport-tabs" role="tablist" aria-label="视口内容">
        {pane.agent !== null && (
          <button type="button" role="tab" aria-selected={tab === 'transcript'} data-viewport-tab="transcript" onClick={() => setTab('transcript')}>对话流</button>
        )}
        {!paneIsAcp && (
          <button type="button" role="tab" aria-selected={tab === 'terminal'} data-viewport-tab="terminal" onClick={() => setTab('terminal')}>终端</button>
        )}
        <button type="button" role="tab" aria-selected={tab === 'diff'} data-viewport-tab="diff" onClick={() => setTab('diff')}>Diff</button>
        {surface.lease.phase === 'live' && <span className="fl-viewport-live" title="实时流已连接">实时</span>}
        {notice && <span className="fl-viewport-notice" data-tone={notice.tone} role="status">{notice.text}</span>}
      </nav>

      <div className="fl-viewport-body">
        <SessionSurface
          pane={pane}
          frames={frames}
          screenData={screenData}
          transport={transport}
          baseUrl={originBase}
          activeTab={tab}
          onTabChange={setTab}
          hostMode={compact ? 'compact' : 'viewport'}
          hideTopBar
          initialMode="herdr"
          renderApproval={() => (needsApproval
            ? (
              <ApprovalCard
                pane={screenData && Number.isSafeInteger(screenData.revision) ? { ...pane, revision: screenData.revision } : pane}
                screenText={screenData?.text ?? ''}
                transport={transport}
                compact={compact}
                hotkeys={!compact}
                onNeedsRefresh={() => void refreshScreen()}
              />
            )
            : null)}
          renderComposer={() => (pane.agent !== null
            ? (
              <TakeoverComposer
                pane={pane}
                transport={transport}
                compact={compact}
                autoFocusSignal={focusSignal}
                onNeedsRefresh={() => void refreshScreen()}
              />
            )
            : null)}
          onOpenFile={preview.openFile}
          onOpenOfficialTerminal={onOpenOfficialTerminal}
          onRefresh={refreshScreen}
          renderDiff={() => (
            <GitDiffView
              pane={pane}
              transport={transport}
              baseUrl={originBase}
              focusFile={diffFocusFile}
              onOpenFile={preview.openFile}
            />
          )}
        />
      </div>

      {preview.previewOpen && (
        <FilePreviewWorkbench
          mode={preview.previewMode}
          onModeChange={preview.setPreviewMode}
          pane={pane}
          now={now}
          tabs={preview.previewTabs}
          activeTabId={preview.activePreviewId}
          onSelectTab={preview.setActivePreviewId}
          onCloseTab={preview.closeTab}
          onSwitchViewMode={preview.switchViewMode}
          onRefreshTab={preview.refreshTab}
          sessionAssets={preview.sessionAssets}
          transport={transport}
          originBase={originBase}
          onOpenFile={preview.openFile}
          onOpenInDiff={(file) => {
            preview.setPreviewOpen(false)
            setDiffFocusFile(file)
            setTab('diff')
          }}
          onOpenDshFile={onOpenDshFile}
          compact
          overlay
          onClose={() => preview.setPreviewOpen(false)}
        />
      )}
    </section>
  )
}

/** Re-exported for the roster and the wall so they speak the same words. */
export { formatElapsed }
