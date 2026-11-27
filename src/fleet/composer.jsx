/**
 * DSH-native SmartComposer V6 — 1:1 DSH Official `MenuView` + `PopupSelectView` + `RiskConfirmation`:
 *  - Full-width bottom-anchored `@` & `/` overlays (`left: 0; right: 0; bottom: calc(100% + 4px); max-height: 400px`)
 *    with dynamic top-collision `maxHeight` clamping and `data-overflow-below` bottom fade mask.
 *  - Breadcrumb header (`crumbs`) + `Tab` / `▸` drill-down for folders (`src/fleet/...`), Agents (real `sessionTitle`
 *    + drill into Summary / Diff / Screen), Worktrees, Git Commits, and Guardrail Presets / CI.
 *  - Exact DSH 34px row geometry: `[14px Icon] [Name] [Alias] ...right-aligned... [Description] [Tab ▸]`,
 *    combobox focus retention (`onMouseDown` + `preventDefault`), shared single highlight via `onMouseMove`
 *    (never `mouseenter`), and breathing skeleton rows (`32%` / `48%`) during async file/worktree fetch.
 *  - Secondary `PopupSelectView` card for parameterized slash commands (`/handoff`, `/gate`, `/ssh`, `/diff`)
 *    with auto-focused search input, sticky group headers, and `Escape`/`Shift+Tab` back to composer.
 *  - DSH `RiskConfirmation` modal before executing destructive commands (`/interrupt`, `/discard`, `/clear`, etc.)
 *    requiring explicit acknowledge checkbox before confirmation.
 *  - Optional `externalInsert` prop for injecting Diff inline line comments or Guardrails constraints cleanly.
 */
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  buildExpandedPrompt,
  buildMentionDrillRoot,
  DEFAULT_GUARDRAIL_PRESETS,
  detectMentionTrigger,
  detectSlashTrigger,
  filterPopupOptions,
  filterV6SlashCommands,
  groupPopupOptions,
  isDestructiveCommand,
  resolveMentionCrumbView,
  shouldFoldPaste,
  SLASH_POPUP_COMMANDS,
  summarizePaste,
} from './composer-helpers.js'
import {
  AgentGlyph,
  IconActivity,
  IconAlert,
  IconArrowUp,
  IconAt,
  IconCheck,
  IconChevronRight,
  IconClose,
  IconCommand,
  IconContext,
  IconDiff,
  IconFile,
  IconFolder,
  IconGitCommit,
  IconHistory,
  IconServer,
  IconShield,
  IconSlash,
  IconSpinner,
  IconStop,
  IconTerminal,
  IconWorktree,
} from './icons.jsx'
import { dotClassFor } from './roster.jsx'

export { buildExpandedPrompt, detectMentionTrigger, detectSlashTrigger }

const MENU_MAX_HEIGHT = 400
const POPUP_MAX_HEIGHT = 320
const TOP_MARGIN = 84

const SLASH_GROUP_LABELS = {
  fleet: '舰队控制',
  native: 'Agent 指令',
}

function renderItemIcon(kind, size = 14) {
  if (kind === 'diff') return <IconDiff size={size} />
  if (kind === 'git' || kind === 'commit') return <IconGitCommit size={size} />
  if (kind === 'worktree') return <IconWorktree size={size} />
  if (kind === 'checks') return <IconCheck size={size} />
  if (kind === 'ci') return <IconActivity size={size} />
  if (kind === 'folder') return <IconFolder size={size} />
  if (kind === 'preset' || kind === 'guardrail' || kind === 'guardrail-group') return <IconShield size={size} />
  if (kind === 'agent-view') return <IconHistory size={size} />
  if (kind === 'ssh' || kind === 'machine') return <IconServer size={size} />
  if (kind === 'terminal') return <IconTerminal size={size} />
  if (kind === 'comment') return <IconContext size={size} />
  if (kind === 'context' || kind === 'paste') return <IconContext size={size} />
  return <IconFile size={size} />
}

/**
 * Compute dynamic max-height for a bottom-anchored overlay above the composer card
 * so it never collides with the top navigation/header bar (1:1 DSH `useAnchoredMaxHeight`).
 */
function useAnchoredOverlayMaxHeight(anchorRef, designMax, active, depKey) {
  const [maxHeight, setMaxHeight] = useState(designMax)

  useLayoutEffect(() => {
    if (!active) return undefined
    const recompute = () => {
      const anchor = anchorRef.current
      if (!anchor || typeof anchor.getBoundingClientRect !== 'function') {
        setMaxHeight(designMax)
        return
      }
      const rect = anchor.getBoundingClientRect()
      const available = Math.floor(rect.top - TOP_MARGIN - 4)
      if (!Number.isFinite(available) || available <= 0) {
        setMaxHeight(Math.min(designMax, 180))
      } else {
        setMaxHeight(Math.max(120, Math.min(designMax, available)))
      }
    }
    recompute()
    const win = globalThis.window
    win?.addEventListener?.('resize', recompute)
    return () => { win?.removeEventListener?.('resize', recompute) }
  }, [anchorRef, designMax, active, depKey])

  return maxHeight
}

/**
 * Reusable DSH-style RiskConfirmation modal for destructive operations.
 */
export function RiskConfirmationModal({
  open,
  title,
  description,
  acknowledgeLabel,
  confirmLabel = '确认执行',
  cancelLabel = '取消',
  acknowledged,
  onAcknowledgedChange,
  onCancel,
  onConfirm,
}) {
  const cancelBtnRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    const doc = globalThis.document
    if (!doc) return undefined
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        onCancel?.()
      }
    }
    doc.addEventListener('keydown', onKeyDown, true)
    return () => doc.removeEventListener('keydown', onKeyDown, true)
  }, [open, onCancel])

  if (!open) return null

  return (
    <div
      className="dsh-fleet-risk-backdrop"
      role="presentation"
      onMouseDown={(ev) => {
        if (ev.target === ev.currentTarget) {
          ev.preventDefault()
          onCancel?.()
        }
      }}
    >
      <div
        className="dsh-fleet-risk-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-label={title || '高危操作确认'}
      >
        <div className="dsh-fleet-risk-head">
          <span className="dsh-fleet-risk-title">
            <IconAlert size={15} />
            <span>{title}</span>
          </span>
          <button
            type="button"
            className="dsh-fleet-ghost-btn"
            onClick={() => onCancel?.()}
            aria-label="关闭确认框"
          >
            <IconClose size={13} />
          </button>
        </div>
        {description && <p className="dsh-fleet-risk-desc">{description}</p>}
        <label className="dsh-fleet-risk-ack">
          <input
            type="checkbox"
            checked={Boolean(acknowledged)}
            onChange={(ev) => onAcknowledgedChange?.(ev.target.checked)}
          />
          <span>{acknowledgeLabel || '我已了解此操作的影响并确认继续'}</span>
        </label>
        <div className="dsh-fleet-risk-actions">
          <button
            ref={cancelBtnRef}
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm"
            onClick={() => onCancel?.()}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className="dsh-fleet-btn dsh-fleet-btn--sm dsh-fleet-btn--danger"
            disabled={!acknowledged}
            onClick={() => onConfirm?.()}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export function SmartComposer({
  pane,
  panes = [],
  framesData,
  onSend,
  onFleetCommand = null,
  onInterrupt = null,
  sending = false,
  compact = false,
  baseUrl = '',
  machines = [],
  guardrailPresets = null,
  onOpenSshTerminal = null,
  onSelectDiffBase = null,
  onRunGate = null,
  onHandoff = null,
  externalInsert = null,
}) {
  const [text, setText] = useState('')
  const [chips, setChips] = useState([])
  const [armedChipIndex, setArmedChipIndex] = useState(null)
  const [expandedPasteId, setExpandedPasteId] = useState(null)
  const [mentionTrigger, setMentionTrigger] = useState(null) // { start, end, query }
  const [mentionCrumbs, setMentionCrumbs] = useState([]) // Array<string> of drilled item ids
  const [slashTrigger, setSlashTrigger] = useState(null) // { start, end, query }
  const [activeIndex, setActiveIndex] = useState(0)
  const [hasOverflowBelow, setHasOverflowBelow] = useState(false)

  // Async workspace data for `@` MenuView
  const [rawFiles, setRawFiles] = useState([])
  const [rawWorktrees, setRawWorktrees] = useState([])
  const [rawCommits, setRawCommits] = useState([])
  const [fetchedPresets, setFetchedPresets] = useState(null)
  const [filesLoading, setFilesLoading] = useState(false)

  // Secondary DSH `PopupSelectView` card state
  const [popupState, setPopupState] = useState(null) // { cmd, spec, search, active, options }
  // DSH `RiskConfirmation` modal state
  const [riskState, setRiskState] = useState(null) // { confirmation, acknowledged, onProceed }

  const [submitting, setSubmitting] = useState(false)
  const textareaRef = useRef(null)
  const containerRef = useRef(null)
  const menuViewportRef = useRef(null)
  const popupCardRef = useRef(null)
  const popupSearchRef = useRef(null)
  const pasteSeqRef = useRef(1)
  const lastExternalIdRef = useRef(null)

  const paneId = pane?.id ?? ''
  const agentKind = pane?.agent?.kind ?? null
  const isRemotePane = Boolean(pane?.isRemote || (typeof paneId === 'string' && paneId.startsWith('m:')))
  const isBotPane = typeof paneId === 'string' && paneId.startsWith('bot:')
  const busy = Boolean(sending || submitting)

  const effectivePresets = useMemo(() => {
    if (Array.isArray(guardrailPresets) && guardrailPresets.length > 0) return guardrailPresets
    if (Array.isArray(fetchedPresets) && fetchedPresets.length > 0) return fetchedPresets
    return DEFAULT_GUARDRAIL_PRESETS
  }, [guardrailPresets, fetchedPresets])

  // Reset ephemeral state and chips when switching panes
  useEffect(() => {
    setChips([])
    setArmedChipIndex(null)
    setExpandedPasteId(null)
    setMentionTrigger(null)
    setMentionCrumbs([])
    setSlashTrigger(null)
    setPopupState(null)
    setRiskState(null)
    setActiveIndex(0)
    setRawFiles([])
    setRawWorktrees([])
    setRawCommits([])
  }, [paneId])

  // Handle `externalInsert` prop (Diff inline line comments or Guardrails「注入约束」)
  useEffect(() => {
    if (!externalInsert || typeof externalInsert !== 'object') return
    const key = externalInsert.id ?? externalInsert
    if (key === lastExternalIdRef.current) return
    lastExternalIdRef.current = key

    const incomingChips = []
    if (externalInsert.chip && typeof externalInsert.chip === 'object') {
      incomingChips.push(externalInsert.chip)
    }
    if (Array.isArray(externalInsert.chips)) {
      for (const ch of externalInsert.chips) {
        if (ch && typeof ch === 'object') incomingChips.push(ch)
      }
    }
    if (incomingChips.length > 0) {
      setChips((prev) => {
        const next = [...prev]
        for (const ch of incomingChips) {
          const cid = ch.id || `ext:${Date.now()}:${pasteSeqRef.current++}`
          if (!next.some((existing) => existing.id === cid)) {
            next.push({ ...ch, id: cid })
          }
        }
        return next
      })
    }
    if (typeof externalInsert.text === 'string' && externalInsert.text.trim()) {
      const snippet = externalInsert.text.trim()
      setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n${snippet}` : snippet))
    }
    if (externalInsert.focus !== false) {
      requestAnimationFrame(() => {
        textareaRef.current?.focus()
      })
    }
  }, [externalInsert])

  // Auto-grow textarea height smoothly between 1 and 6 rows
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const maxHeight = compact ? 120 : 156
    const minHeight = compact ? 28 : 34
    const nextHeight = Math.max(minHeight, Math.min(el.scrollHeight, maxHeight))
    el.style.height = `${nextHeight}px`
  }, [text, compact])

  const popupOpen = popupState !== null
  const slashOpen = !popupOpen && slashTrigger !== null
  const mentionOpen = !popupOpen && !slashOpen && mentionTrigger !== null
  const menuOpen = slashOpen || mentionOpen

  const menuMaxHeight = useAnchoredOverlayMaxHeight(containerRef, MENU_MAX_HEIGHT, menuOpen, `${text.length}:${mentionCrumbs.length}:${chips.length}`)
  const popupMaxHeight = useAnchoredOverlayMaxHeight(containerRef, POPUP_MAX_HEIGHT, popupOpen, `${popupState?.cmd || ''}:${chips.length}`)

  // Dismiss menu or popup on outside pointerdown (capture phase matching DSH MenuView / PopupSelectView)
  useEffect(() => {
    if (!menuOpen && !popupOpen) return undefined
    const doc = globalThis.document
    if (!doc) return undefined
    const onPointerDown = (ev) => {
      if (riskState !== null) return
      const target = ev.target
      if (popupOpen) {
        if (popupCardRef.current && popupCardRef.current.contains(target)) return
        setPopupState(null)
        return
      }
      if (containerRef.current && containerRef.current.contains(target)) return
      setMentionTrigger(null)
      setMentionCrumbs([])
      setSlashTrigger(null)
    }
    doc.addEventListener('pointerdown', onPointerDown, true)
    return () => doc.removeEventListener('pointerdown', onPointerDown, true)
  }, [menuOpen, popupOpen, riskState])

  // Focus popup search input when PopupSelectView opens
  useEffect(() => {
    if (!popupOpen || riskState !== null) return
    requestAnimationFrame(() => {
      popupSearchRef.current?.focus()
    })
  }, [popupOpen, riskState])

  // Debounced workspace files + worktrees + git commits + guardrails fetch when `@` menu is open
  const mentionQuery = mentionTrigger?.query ?? ''

  useEffect(() => {
    if (!mentionOpen || !paneId) return undefined
    const fetchFn = globalThis.fetch
    if (typeof fetchFn !== 'function') {
      setRawFiles([])
      return undefined
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const signalOpt = controller ? { signal: controller.signal } : undefined
    setFilesLoading(true)

    const timer = setTimeout(async () => {
      try {
        const filesUrl = `${baseUrl}/plugin/fleet/files?pane=${encodeURIComponent(paneId)}&q=${encodeURIComponent(mentionQuery)}`
        const res = await fetchFn(filesUrl, signalOpt)
        const json = await res.json().catch(() => null)
        if (res.ok && json?.ok && Array.isArray(json.files)) {
          setRawFiles(json.files)
        } else {
          setRawFiles([])
        }
      } catch {
        setRawFiles([])
      } finally {
        setFilesLoading(false)
      }
    }, 100)

    return () => {
      clearTimeout(timer)
      controller?.abort()
    }
  }, [mentionOpen, mentionQuery, paneId, baseUrl])

  // Load worktrees, recent commits, and guardrail presets once per `@` menu open
  useEffect(() => {
    if (!mentionOpen || !paneId) return undefined
    const fetchFn = globalThis.fetch
    if (typeof fetchFn !== 'function') return undefined
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const signalOpt = controller ? { signal: controller.signal } : undefined

    void (async () => {
      try {
        const [wtRes, gitRes, grRes] = await Promise.all([
          fetchFn(`${baseUrl}/plugin/fleet/worktrees?pane=${encodeURIComponent(paneId)}`, signalOpt).catch(() => null),
          fetchFn(`${baseUrl}/plugin/fleet/git?pane=${encodeURIComponent(paneId)}`, signalOpt).catch(() => null),
          !guardrailPresets
            ? fetchFn(`${baseUrl}/plugin/fleet/guardrails?pane=${encodeURIComponent(paneId)}`, signalOpt).catch(() => null)
            : Promise.resolve(null),
        ])
        if (wtRes?.ok) {
          const wtJson = await wtRes.json().catch(() => null)
          if (wtJson?.ok && Array.isArray(wtJson.worktrees)) setRawWorktrees(wtJson.worktrees)
        }
        if (gitRes?.ok) {
          const gitJson = await gitRes.json().catch(() => null)
          if (gitJson?.ok && Array.isArray(gitJson.commits)) setRawCommits(gitJson.commits)
        }
        if (grRes?.ok) {
          const grJson = await grRes.json().catch(() => null)
          if (grJson?.ok && Array.isArray(grJson.presets) && grJson.presets.length > 0) {
            setFetchedPresets(grJson.presets)
          }
        }
      } catch { /* ignore transient workspace metadata errors */ }
    })()

    return () => { controller?.abort() }
  }, [mentionOpen, paneId, baseUrl, guardrailPresets])

  // Build grouped V6 slash candidates
  const slashQuery = slashTrigger?.query ?? ''
  const { slashFlatItems, slashSections } = useMemo(() => {
    if (!slashOpen) return { slashFlatItems: [], slashSections: [] }
    const { fleet, native } = filterV6SlashCommands(agentKind, slashQuery)
    const fleetCmds = new Set(fleet.map((item) => item.cmd))
    const uniqueNative = native.filter((item) => !fleetCmds.has(item.cmd))
    const sections = []
    if (fleet.length > 0) sections.push({ key: 'fleet', label: SLASH_GROUP_LABELS.fleet, items: fleet })
    if (uniqueNative.length > 0) sections.push({ key: 'native', label: SLASH_GROUP_LABELS.native, items: uniqueNative })
    const flat = []
    for (const sec of sections) {
      for (const item of sec.items) flat.push(item)
    }
    return { slashFlatItems: flat, slashSections: sections }
  }, [slashOpen, agentKind, slashQuery])

  // Build hierarchical drillable `@` tree and resolve active breadcrumb view
  const mentionRoot = useMemo(() => {
    if (!mentionOpen) return []
    return buildMentionDrillRoot({
      files: rawFiles,
      panes,
      worktrees: rawWorktrees,
      presets: effectivePresets,
      commits: rawCommits,
      currentPaneId: paneId,
    })
  }, [mentionOpen, rawFiles, panes, rawWorktrees, effectivePresets, rawCommits, paneId])

  const mentionCrumbView = useMemo(() => {
    if (!mentionOpen) return { crumbs: [], items: [], activeNode: null }
    return resolveMentionCrumbView(mentionRoot, mentionCrumbs, mentionQuery)
  }, [mentionOpen, mentionRoot, mentionCrumbs, mentionQuery])

  const activeFlatItems = slashOpen ? slashFlatItems : mentionCrumbView.items

  useEffect(() => {
    if (activeFlatItems.length === 0) {
      setActiveIndex(0)
    } else if (activeIndex >= activeFlatItems.length) {
      setActiveIndex(0)
    }
  }, [activeFlatItems.length, activeIndex])

  // Update bottom overflow fade mask (`data-overflow-below`)
  const updateOverflowHint = useCallback(() => {
    const vp = menuViewportRef.current
    setHasOverflowBelow(Boolean(vp && vp.scrollTop + vp.clientHeight < vp.scrollHeight - 1))
  }, [])

  useLayoutEffect(() => {
    if (menuOpen) updateOverflowHint()
  }, [menuOpen, activeFlatItems, menuMaxHeight, mentionCrumbs, updateOverflowHint])

  // Keep keyboard-highlighted option scrolled into view (combobox pattern)
  useEffect(() => {
    if (!menuOpen || activeFlatItems.length === 0) return
    const id = `dsh-fleet-menu-opt-${activeIndex}`
    globalThis.document?.getElementById(id)?.scrollIntoView?.({ block: 'nearest' })
  }, [menuOpen, activeIndex, activeFlatItems.length])

  // Filtered + grouped PopupSelectView rows
  const popupRows = useMemo(() => {
    if (!popupState) return []
    return filterPopupOptions(popupState.options, popupState.search, popupState.spec?.searchMode || 'substring')
  }, [popupState])

  const popupGroups = useMemo(() => groupPopupOptions(popupRows), [popupRows])

  useEffect(() => {
    if (!popupOpen) return
    popupCardRef.current?.querySelector?.('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [popupOpen, popupState?.active, popupRows.length])

  function focusCursor(pos) {
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el) {
        el.focus()
        if (typeof pos === 'number') {
          try { el.setSelectionRange(pos, pos) } catch { /* ignore */ }
        }
      }
    })
  }

  function clearTriggerText(trigger) {
    if (!trigger) return
    const before = text.slice(0, trigger.start)
    const after = text.slice(trigger.end)
    const nextText = `${before}${after}`.replace(/^\s+/, (m) => (before === '' ? '' : m))
    const nextCursor = Math.min(before.length, nextText.length)
    setText(nextText)
    return nextCursor
  }

  function updateTriggersFromInput(nextVal, cursorPos) {
    const nextSlash = detectSlashTrigger(nextVal, cursorPos)
    if (nextSlash) {
      setSlashTrigger(nextSlash)
      setMentionTrigger(null)
      setMentionCrumbs([])
      setActiveIndex(0)
      return
    }
    setSlashTrigger(null)
    const nextMention = detectMentionTrigger(nextVal, cursorPos)
    setMentionTrigger(nextMention)
    if (!nextMention) {
      setMentionCrumbs([])
    } else {
      setActiveIndex(0)
    }
  }

  function handleChange(e) {
    const nextVal = e.target.value
    setText(nextVal)
    setArmedChipIndex(null)
    updateTriggersFromInput(nextVal, e.target.selectionStart ?? nextVal.length)
  }

  function buildPopupOptionsForCommand(cmd) {
    if (cmd === 'handoff') {
      const peers = (panes ?? []).filter((p) => p && p.id !== paneId && p.agent !== null && p.writable)
      return peers.map((p) => {
        const isBot = Boolean(p.isBot || String(p.id).startsWith('bot:'))
        const isRem = Boolean(p.isRemote || String(p.id).startsWith('m:'))
        const group = isBot
          ? { name: 'bots', label: '外部 Bots' }
          : isRem
            ? { name: 'remote', label: '远程 Agents' }
            : { name: 'local', label: '本机 Agents' }
        return {
          id: `handoff:${p.id}`,
          label: p.sessionTitle || p.agent?.name || p.title || p.id,
          badge: p.agent?.kind || 'agent',
          detail: p.taskBrief || p.summary || p.status || '',
          group,
          paneId: p.id,
          paneObj: p,
        }
      })
    }

    if (cmd === 'gate') {
      const actionGroup = { name: 'actions', label: '门禁操作' }
      const presetGroup = { name: 'presets', label: '注入工程约束预设' }
      return [
        {
          id: 'gate:run-local',
          label: '运行本地质量门禁流水线',
          badge: 'GATE',
          detail: '执行构建与测试门禁并记录结果',
          group: actionGroup,
          action: 'run-gate',
        },
        {
          id: 'gate:audit-diff',
          label: '静态 Diff 护栏体检',
          badge: 'AUDIT',
          detail: '检查密钥泄露、个人路径与受保护文件',
          group: actionGroup,
          action: 'audit-diff',
        },
        {
          id: 'gate:open-panel',
          label: '打开三层门禁与 CI/CD 面板',
          badge: 'CI/CD',
          detail: '查看 GitHub Actions、PR Checks 与约束管理',
          group: actionGroup,
          action: 'open-checks',
        },
        ...effectivePresets.map((p) => ({
          id: `gate:preset:${p.id}`,
          label: p.title || p.id,
          badge: p.category || 'RULE',
          detail: p.description || '',
          group: presetGroup,
          action: 'inject-preset',
          preset: p,
        })),
      ]
    }

    if (cmd === 'ssh') {
      const remoteGroup = { name: 'remote', label: '远程 SSH 主机' }
      const localGroup = { name: 'local', label: '本机交互终端' }
      const hostRows = (machines ?? []).map((m) => ({
        id: `ssh:host:${m.label}`,
        label: m.label,
        badge: m.readOnly ? '只读' : 'SSH',
        detail: m.target || m.hostName || '远程 Herdr 主机',
        group: remoteGroup,
        mode: 'ssh-shell',
        machine: m,
      }))
      return [
        ...hostRows,
        {
          id: 'ssh:local-shell',
          label: '本机交互 Shell (PTY)',
          badge: 'LOCAL',
          detail: pane?.cwd || '在当前工作目录打开本地 Shell',
          group: localGroup,
          mode: 'pty-shell',
          machine: null,
        },
      ]
    }

    if (cmd === 'diff') {
      const baseGroup = { name: 'bases', label: 'GitLens 对比基准' }
      return [
        { id: 'diff:working', label: '工作区未提交变更', badge: 'WORKING', detail: '对比工作区与暂存区/HEAD', group: baseGroup, base: 'working', active: true },
        { id: 'diff:staged', label: '已暂存变更 (Staged)', badge: 'INDEX', detail: '仅查看 git add 已暂存的改动', group: baseGroup, base: 'staged' },
        { id: 'diff:head1', label: '对比上一提交 (HEAD~1)', badge: 'HEAD~1', detail: '查看最近一次提交引入的变更', group: baseGroup, base: 'head1' },
        { id: 'diff:main', label: '对比主分支 (main)', badge: 'MAIN', detail: '对比当前分支与主分支的完整差异', group: baseGroup, base: 'main' },
      ]
    }

    return []
  }

  function openPopupForCommand(cmd, trigger) {
    const spec = SLASH_POPUP_COMMANDS[cmd]
    if (!spec) return
    clearTriggerText(trigger)
    setSlashTrigger(null)
    setMentionTrigger(null)
    setMentionCrumbs([])
    const options = buildPopupOptionsForCommand(cmd)
    const activeIdx = Math.max(0, options.findIndex((o) => o.active === true))
    setPopupState({
      cmd,
      spec,
      search: '',
      active: activeIdx,
      options,
    })
  }

  function settlePopupOption(option) {
    if (!option || !popupState) return
    const cmd = popupState.cmd
    setPopupState(null)

    if (cmd === 'handoff') {
      if (typeof onHandoff === 'function') {
        onHandoff(option.paneId, option.paneObj)
      } else if (typeof onFleetCommand === 'function') {
        onFleetCommand('handoff', { targetPaneId: option.paneId, option })
      }
      focusCursor()
      return
    }

    if (cmd === 'gate') {
      if (option.action === 'inject-preset' && option.preset) {
        const p = option.preset
        const chip = {
          id: `preset:${p.id}`,
          kind: 'preset',
          presetId: p.id,
          label: `约束 · ${p.title || p.id}`,
          description: p.description || '',
          promptSnippet: p.promptSnippet || p.description || '',
        }
        setChips((prev) => (prev.some((c) => c.id === chip.id) ? prev : [...prev, chip]))
        focusCursor()
        return
      }
      if (option.action === 'run-gate' && typeof onRunGate === 'function') {
        onRunGate('run')
      } else if (option.action === 'audit-diff' && typeof onRunGate === 'function') {
        onRunGate('audit')
      } else if (typeof onFleetCommand === 'function') {
        onFleetCommand('checks', { action: option.action })
      }
      focusCursor()
      return
    }

    if (cmd === 'ssh') {
      if (typeof onOpenSshTerminal === 'function') {
        onOpenSshTerminal(option.machine, option.mode)
      } else if (typeof onFleetCommand === 'function') {
        onFleetCommand('tui', { mode: option.mode, machine: option.machine })
      }
      focusCursor()
      return
    }

    if (cmd === 'diff') {
      if (typeof onSelectDiffBase === 'function') {
        onSelectDiffBase(option.base)
      } else if (typeof onFleetCommand === 'function') {
        onFleetCommand('diff', { base: option.base })
      }
      focusCursor()
    }
  }

  function executeSlashDirect(item, trigger) {
    if (item.group === 'fleet') {
      const nextCursor = clearTriggerText(trigger) ?? 0
      if (typeof onFleetCommand === 'function') {
        onFleetCommand(item.cmd, item)
      } else if (item.cmd === 'interrupt' && typeof onInterrupt === 'function') {
        onInterrupt()
      } else if (item.cmd === 'compact') {
        const inserted = `/${item.cmd} `
        setText(inserted)
        focusCursor(inserted.length)
        return
      }
      focusCursor(nextCursor)
      return
    }

    // Native agent command: insert `/cmd ` at trigger position
    const insert = `/${item.cmd} `
    if (trigger) {
      const before = text.slice(0, trigger.start)
      const after = text.slice(trigger.end)
      const nextText = `${before}${insert}${after.replace(/^ /, '')}`
      const nextCursor = before.length + insert.length
      setText(nextText)
      focusCursor(nextCursor)
    } else {
      const nextText = `${insert}${text}`
      setText(nextText)
      focusCursor(insert.length)
    }
  }

  function handleSelectSlash(item) {
    if (!item) return
    const trigger = slashTrigger
    setSlashTrigger(null)
    setArmedChipIndex(null)

    // 1. Destructive command -> DSH RiskConfirmation modal first
    const risk = isDestructiveCommand(item.cmd)
    if (risk) {
      setRiskState({
        confirmation: risk,
        acknowledged: false,
        onProceed: () => {
          setRiskState(null)
          executeSlashDirect(item, trigger)
        },
      })
      return
    }

    // 2. Parameterized slash command -> DSH PopupSelectView card
    if (item.group === 'fleet' && Object.prototype.hasOwnProperty.call(SLASH_POPUP_COMMANDS, item.cmd)) {
      openPopupForCommand(item.cmd, trigger)
      return
    }

    executeSlashDirect(item, trigger)
  }

  function handleDrillMention(item) {
    if (!item || !item.drill) return
    setMentionCrumbs((prev) => [...prev, item.id])
    setActiveIndex(0)
    // Clear only the query after `@` so user can immediately filter inside the drilled level
    if (mentionTrigger && mentionTrigger.query.length > 0) {
      const before = text.slice(0, mentionTrigger.start + 1)
      const after = text.slice(mentionTrigger.end)
      const nextText = `${before}${after}`
      const nextCursor = mentionTrigger.start + 1
      setText(nextText)
      setMentionTrigger({ start: mentionTrigger.start, end: nextCursor, query: '' })
      focusCursor(nextCursor)
    }
  }

  function handleCrumbClick(crumbIndex) {
    // crumbIndex 0 is '全部' (root)
    if (crumbIndex <= 0) {
      setMentionCrumbs([])
    } else {
      setMentionCrumbs((prev) => prev.slice(0, crumbIndex))
    }
    setActiveIndex(0)
  }

  function handleSelectMention(item, pickMode = 'select') {
    if (!item) return
    if (pickMode === 'drill' || item.containerOnly) {
      if (item.drill) handleDrillMention(item)
      return
    }

    setArmedChipIndex(null)

    const chipLabel = item.kind === 'file'
      ? `@${item.path}`
      : item.kind === 'folder'
        ? `@${item.path}/`
        : item.kind === 'agent'
          ? `@${item.label}`
          : item.kind === 'agent-view'
            ? `${item.section || 'Agent'} · ${item.label}`
            : item.kind === 'preset'
              ? `约束 · ${item.label}`
              : item.kind === 'commit'
                ? `@${item.label}`
                : (item.alias || item.label)

    const chip = {
      ...item,
      label: chipLabel,
    }
    setChips((prev) => (prev.some((c) => c.id === chip.id) ? prev : [...prev, chip]))

    // Eagerly enrich `@worktree` chip count when backend is reachable
    if (item.kind === 'worktree' && !Array.isArray(item.worktrees) && paneId && typeof globalThis.fetch === 'function') {
      void globalThis.fetch(`${baseUrl}/plugin/fleet/worktrees?pane=${encodeURIComponent(paneId)}`)
        .then((res) => (res.ok ? res.json().catch(() => null) : null))
        .then((json) => {
          if (!json?.ok || !Array.isArray(json.worktrees)) return
          setChips((prev) => prev.map((c) => (
            c.id === chip.id
              ? { ...c, worktrees: json.worktrees, label: `@worktree (${json.worktrees.length})` }
              : c
          )))
        })
        .catch(() => {})
    }

    if (mentionTrigger) {
      const nextCursor = clearTriggerText(mentionTrigger)
      setMentionTrigger(null)
      setMentionCrumbs([])
      focusCursor(nextCursor)
    } else {
      setMentionTrigger(null)
      setMentionCrumbs([])
      textareaRef.current?.focus()
    }
  }

  function handleRemoveChip(chipId) {
    setChips((prev) => prev.filter((c) => c.id !== chipId))
    setArmedChipIndex(null)
    if (expandedPasteId === chipId) setExpandedPasteId(null)
    textareaRef.current?.focus()
  }

  function handleExpandPasteInline(chip) {
    if (!chip || chip.kind !== 'paste') return
    const pasted = String(chip.text ?? '')
    const el = textareaRef.current
    const start = el?.selectionStart ?? text.length
    const end = el?.selectionEnd ?? text.length
    const sepBefore = start > 0 && text[start - 1] !== '\n' ? '\n' : ''
    const nextText = `${text.slice(0, start)}${sepBefore}${pasted}${text.slice(end)}`
    const nextCursor = start + sepBefore.length + pasted.length
    setText(nextText)
    setChips((prev) => prev.filter((c) => c.id !== chip.id))
    setExpandedPasteId(null)
    setArmedChipIndex(null)
    focusCursor(nextCursor)
  }

  function handlePaste(e) {
    const pasted = e.clipboardData?.getData('text/plain') ?? ''
    if (!pasted || !shouldFoldPaste(pasted)) return
    e.preventDefault()
    const summary = summarizePaste(pasted)
    const chipId = `paste:${Date.now()}:${pasteSeqRef.current++}`
    const chip = {
      id: chipId,
      group: 'paste',
      kind: 'paste',
      label: `粘贴片段 · ${summary.lines} 行`,
      lines: summary.lines,
      chars: summary.chars,
      preview: summary.preview,
      text: pasted,
    }
    setChips((prev) => [...prev, chip])
    setArmedChipIndex(null)
  }

  function handleTriggerAtButton() {
    const el = textareaRef.current
    if (!el) return
    setPopupState(null)
    setArmedChipIndex(null)
    const start = el.selectionStart ?? text.length
    const end = el.selectionEnd ?? text.length
    const needsSpace = start > 0 && !/\s/.test(text[start - 1])
    const insert = needsSpace ? ' @' : '@'
    const nextText = `${text.slice(0, start)}${insert}${text.slice(end)}`
    const nextCursor = start + insert.length
    setText(nextText)
    updateTriggersFromInput(nextText, nextCursor)
    focusCursor(nextCursor)
  }

  function handleTriggerSlashButton() {
    const el = textareaRef.current
    if (!el) return
    setPopupState(null)
    setArmedChipIndex(null)
    if (slashOpen) {
      setSlashTrigger(null)
      el.focus()
      return
    }
    if (text.trim().length === 0) {
      setText('/')
      updateTriggersFromInput('/', 1)
      focusCursor(1)
      return
    }
    const start = el.selectionStart ?? text.length
    const before = text.slice(0, start)
    const lineStart = before.lastIndexOf('\n') + 1
    const lineEmptyBefore = before.slice(lineStart).trim() === ''
    const insert = lineEmptyBefore ? '/' : '\n/'
    const nextText = `${text.slice(0, start)}${insert}${text.slice(el.selectionEnd ?? start)}`
    const nextCursor = start + insert.length
    setText(nextText)
    updateTriggersFromInput(nextText, nextCursor)
    focusCursor(nextCursor)
  }

  async function handleSubmit(e) {
    e?.preventDefault()
    if (busy) return
    const hasContent = text.trim().length > 0 || chips.length > 0
    if (!hasContent) return
    setSubmitting(true)
    setMentionTrigger(null)
    setMentionCrumbs([])
    setSlashTrigger(null)
    setPopupState(null)
    setArmedChipIndex(null)
    setExpandedPasteId(null)
    try {
      const fullText = await buildExpandedPrompt(text, chips, { pane, framesData, baseUrl })
      if (!fullText) return
      const res = await onSend?.(fullText)
      if (res?.ok !== false) {
        setText('')
        setChips([])
      }
    } finally {
      setSubmitting(false)
    }
  }

  function handlePopupKeyDown(ev) {
    if (!popupState) return
    if (ev.key === 'ArrowDown') {
      ev.preventDefault()
      if (popupRows.length === 0) return
      setPopupState((prev) => (prev ? { ...prev, active: (prev.active + 1) % popupRows.length } : null))
      return
    }
    if (ev.key === 'ArrowUp') {
      ev.preventDefault()
      if (popupRows.length === 0) return
      setPopupState((prev) => (prev ? { ...prev, active: (prev.active - 1 + popupRows.length) % popupRows.length } : null))
      return
    }
    if (ev.key === 'Enter') {
      ev.preventDefault()
      const picked = popupRows[popupState.active]
      if (picked) settlePopupOption(picked)
      return
    }
    if (ev.key === 'Tab') {
      if (!ev.shiftKey && popupRows.length === 0) return
      ev.preventDefault()
      if (ev.shiftKey) {
        setPopupState(null)
        focusCursor()
      } else {
        const picked = popupRows[popupState.active]
        if (picked) settlePopupOption(picked)
      }
      return
    }
    if (ev.key === 'Escape') {
      ev.preventDefault()
      setPopupState(null)
      focusCursor()
    }
  }

  function handleKeyDown(e) {
    const composing = Boolean(e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229)
    if (composing) return

    // DSH MenuView keyboard navigation (`/` slash or `@` mention)
    if (menuOpen) {
      if (e.key === 'ArrowDown' && activeFlatItems.length > 0) {
        e.preventDefault()
        setActiveIndex((idx) => (idx + 1) % activeFlatItems.length)
        return
      }
      if (e.key === 'ArrowUp' && activeFlatItems.length > 0) {
        e.preventDefault()
        setActiveIndex((idx) => (idx - 1 + activeFlatItems.length) % activeFlatItems.length)
        return
      }
      if (e.key === 'Tab' && !e.shiftKey && activeFlatItems.length > 0) {
        e.preventDefault()
        const picked = activeFlatItems[activeIndex]
        if (slashOpen) {
          handleSelectSlash(picked)
        } else if (picked?.drill) {
          handleDrillMention(picked)
        } else {
          handleSelectMention(picked, 'select')
        }
        return
      }
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && activeFlatItems.length > 0) {
        e.preventDefault()
        const picked = activeFlatItems[activeIndex]
        if (slashOpen) handleSelectSlash(picked)
        else handleSelectMention(picked, 'select')
        return
      }
      // Reverse drill with Backspace when `@` query is empty and user is inside a crumb
      if (
        e.key === 'Backspace'
        && mentionOpen
        && mentionCrumbs.length > 0
        && mentionQuery === ''
      ) {
        e.preventDefault()
        setMentionCrumbs((prev) => prev.slice(0, -1))
        setActiveIndex(0)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setMentionTrigger(null)
        setMentionCrumbs([])
        setSlashTrigger(null)
        return
      }
    }

    // DSH 2-step Backspace chip deletion when caret is at offset 0
    if (
      e.key === 'Backspace'
      && !e.metaKey
      && !e.ctrlKey
      && !e.altKey
      && !e.shiftKey
      && chips.length > 0
    ) {
      const selStart = e.target?.selectionStart ?? 0
      const selEnd = e.target?.selectionEnd ?? 0
      if (selStart === 0 && selEnd === 0) {
        e.preventDefault()
        const lastIdx = chips.length - 1
        if (armedChipIndex === lastIdx) {
          const removed = chips[lastIdx]
          setChips((prev) => prev.slice(0, -1))
          setArmedChipIndex(null)
          if (removed && expandedPasteId === removed.id) setExpandedPasteId(null)
        } else {
          setArmedChipIndex(lastIdx)
        }
        return
      }
    }

    // Any non-Backspace key disarms pending chip deletion
    if (armedChipIndex !== null) {
      setArmedChipIndex(null)
    }

    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      void handleSubmit()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      void handleSubmit()
    }
  }

  const canSend = !busy && (text.trim().length > 0 || chips.length > 0)
  const showInterruptBtn = pane?.status === 'working' && typeof onInterrupt === 'function'
  const expandedPasteChip = expandedPasteId ? chips.find((c) => c.id === expandedPasteId && c.kind === 'paste') : null
  const nowTs = Date.now()
  const activeOptionId = menuOpen && activeFlatItems.length > 0 ? `dsh-fleet-menu-opt-${activeIndex}` : undefined

  let slashFlatIdx = -1
  let popupOptionIdx = 0

  return (
    <form
      ref={containerRef}
      data-composer-card=""
      className={`dsh-fleet-smart-composer ${compact ? 'dsh-fleet-smart-composer--compact' : ''}`}
      onSubmit={handleSubmit}
    >
      {/* 1:1 DSH Official `MenuView` Overlay for `/` Slash Commands */}
      {slashOpen && (
        <div
          className="dsh-fleet-menu-surface dsh-fleet-mention-menu dsh-fleet-slash-menu"
          style={{ maxHeight: menuMaxHeight }}
          data-trigger-menu=""
          data-overflow-below={hasOverflowBelow ? '' : undefined}
        >
          <div
            ref={menuViewportRef}
            className="dsh-fleet-menu-viewport"
            role="listbox"
            aria-label="斜杠命令菜单"
            aria-activedescendant={activeOptionId}
            onScroll={updateOverflowHint}
          >
            {slashSections.length === 0 ? (
              <div className="dsh-fleet-mention-empty">
                未找到匹配 &quot;/{slashQuery}&quot; 的命令
              </div>
            ) : (
              slashSections.map((sec) => (
                <Fragment key={sec.key}>
                  <div className="dsh-fleet-menu-section-title" role="presentation">{sec.label}</div>
                  {sec.items.map((item) => {
                    slashFlatIdx += 1
                    const itemIndex = slashFlatIdx
                    const isActive = itemIndex === activeIndex
                    return (
                      <button
                        key={item.id}
                        id={`dsh-fleet-menu-opt-${itemIndex}`}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        className={`dsh-fleet-menu-item ${isActive ? 'dsh-fleet-menu-item--active' : ''}`}
                        onMouseDown={(ev) => {
                          ev.preventDefault()
                          handleSelectSlash(item)
                        }}
                        onMouseMove={isActive ? undefined : () => setActiveIndex(itemIndex)}
                      >
                        <span className="dsh-fleet-menu-item-icon" aria-hidden="true">
                          {item.destructive ? (
                            <IconAlert size={14} />
                          ) : item.hasPopup ? (
                            <IconCommand size={14} />
                          ) : (
                            <IconSlash size={14} />
                          )}
                        </span>
                        <span className="dsh-fleet-menu-item-name dsh-fleet-mention-label--mono">
                          {item.label}
                        </span>
                        {item.hasPopup && (
                          <span className="dsh-fleet-menu-item-alias">选择器</span>
                        )}
                        <span className="dsh-fleet-menu-item-desc">{item.description}</span>
                        {item.hasPopup && (
                          <span className="dsh-fleet-menu-trailing" aria-hidden="true">
                            <span className="dsh-fleet-menu-drill-text">打开</span>
                            <kbd className="dsh-fleet-menu-drill-key">Enter</kbd>
                            <span className="dsh-fleet-menu-drill">
                              <IconChevronRight size={12} />
                            </span>
                          </span>
                        )}
                      </button>
                    )
                  })}
                </Fragment>
              ))
            )}
          </div>
        </div>
      )}

      {/* 1:1 DSH Official `MenuView` Overlay for `@` Mentions with Breadcrumb Drill-Down */}
      {mentionOpen && (
        <div
          className="dsh-fleet-menu-surface dsh-fleet-mention-menu"
          style={{ maxHeight: menuMaxHeight }}
          data-trigger-menu=""
          data-overflow-below={hasOverflowBelow ? '' : undefined}
        >
          {/* Pinned Breadcrumb Header outside scrolling viewport */}
          {mentionCrumbView.crumbs.length > 0 && (
            <nav className="dsh-fleet-menu-crumbs" aria-label="引用层级路径">
              {mentionCrumbView.crumbs.map((crumb, idx) => (
                <Fragment key={`${idx}-${crumb.value}`}>
                  {idx > 0 && (
                    <span className="dsh-fleet-menu-crumb-sep" aria-hidden="true">
                      <IconChevronRight size={11} />
                    </span>
                  )}
                  <button
                    type="button"
                    className={`dsh-fleet-menu-crumb ${crumb.current ? 'dsh-fleet-menu-crumb--current' : ''}`}
                    aria-current={crumb.current ? 'location' : undefined}
                    disabled={crumb.current}
                    onMouseDown={(ev) => {
                      ev.preventDefault()
                      handleCrumbClick(idx)
                    }}
                  >
                    {crumb.label}
                  </button>
                </Fragment>
              ))}
            </nav>
          )}

          <div
            ref={menuViewportRef}
            className="dsh-fleet-menu-viewport"
            role="listbox"
            aria-label="引用补全菜单"
            aria-activedescendant={activeOptionId}
            onScroll={updateOverflowHint}
          >
            {filesLoading && mentionCrumbView.items.length === 0 ? (
              <div role="status" aria-label="正在加载工作区引用">
                <div className="dsh-fleet-menu-skeleton-row">
                  <span className="dsh-fleet-menu-skeleton-bar" style={{ width: '32%' }} />
                </div>
                <div className="dsh-fleet-menu-skeleton-row">
                  <span className="dsh-fleet-menu-skeleton-bar" style={{ width: '48%' }} />
                </div>
              </div>
            ) : mentionCrumbView.items.length === 0 ? (
              <div className="dsh-fleet-mention-empty">
                未找到匹配 &quot;@{mentionQuery}&quot; 的上下文、文件或 Agent
              </div>
            ) : (
              <>
                {mentionCrumbView.items.map((item, idx) => {
                  const isActive = idx === activeIndex
                  const prevSection = idx > 0 ? mentionCrumbView.items[idx - 1]?.section : undefined
                  const showSection = Boolean(item.section && item.section !== prevSection)
                  const showAlias = Boolean(item.alias && item.alias.toLowerCase() !== String(item.label || '').toLowerCase())

                  return (
                    <Fragment key={item.id}>
                      {showSection && (
                        <div className="dsh-fleet-menu-section-title" role="presentation">
                          {item.section}
                        </div>
                      )}
                      <button
                        id={`dsh-fleet-menu-opt-${idx}`}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        className={`dsh-fleet-menu-item ${isActive ? 'dsh-fleet-menu-item--active' : ''}`}
                        onMouseDown={(ev) => {
                          ev.preventDefault()
                          handleSelectMention(item, 'select')
                        }}
                        onMouseMove={isActive ? undefined : () => setActiveIndex(idx)}
                      >
                        <span className="dsh-fleet-menu-item-icon" aria-hidden="true">
                          {item.kind === 'agent' ? (
                            <AgentGlyph
                              kind={item.agentKind}
                              isBot={item.isBot}
                              isRemote={item.isRemote}
                              size={14}
                            />
                          ) : (
                            renderItemIcon(item.kind, 14)
                          )}
                        </span>

                        {item.kind === 'agent' && item.paneObj && (
                          <span className={dotClassFor(item.paneObj, nowTs)} />
                        )}

                        <span className={`dsh-fleet-menu-item-name ${item.kind === 'file' || item.kind === 'folder' || item.kind === 'commit' ? 'dsh-fleet-mention-label--mono' : ''}`}>
                          {item.label}
                        </span>

                        {showAlias && (
                          <span className="dsh-fleet-menu-item-alias">{item.alias}</span>
                        )}

                        {item.modified && (
                          <span
                            className="dsh-fleet-mention-mod-dot"
                            title="工作区已修改"
                            aria-label="已修改"
                          />
                        )}

                        {item.description && (
                          <span className="dsh-fleet-menu-item-desc">{item.description}</span>
                        )}

                        {item.drill && (
                          <span className="dsh-fleet-menu-trailing">
                            <span className="dsh-fleet-menu-drill-text" aria-hidden="true">下钻</span>
                            <kbd className="dsh-fleet-menu-drill-key" aria-hidden="true">Tab</kbd>
                            <span
                              role="button"
                              aria-label={`进入 ${item.label}`}
                              className="dsh-fleet-menu-drill"
                              onMouseDown={(ev) => {
                                ev.preventDefault()
                                ev.stopPropagation()
                                handleSelectMention(item, 'drill')
                              }}
                            >
                              <IconChevronRight size={12} />
                            </span>
                          </span>
                        )}
                      </button>
                    </Fragment>
                  )
                })}

                {filesLoading && (
                  <div role="status" aria-label="正在加载更多文件">
                    <div className="dsh-fleet-menu-skeleton-row">
                      <span className="dsh-fleet-menu-skeleton-bar" style={{ width: '32%' }} />
                    </div>
                    <div className="dsh-fleet-menu-skeleton-row">
                      <span className="dsh-fleet-menu-skeleton-bar" style={{ width: '48%' }} />
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* 1:1 DSH Official Secondary `PopupSelectView` Card (`/handoff`, `/gate`, `/ssh`, `/diff`) */}
      {popupOpen && popupState && (
        <div
          ref={popupCardRef}
          className="dsh-fleet-popup-card"
          style={{ maxHeight: popupMaxHeight }}
          aria-label={`/${popupState.cmd} 选择面板`}
          onKeyDown={handlePopupKeyDown}
        >
          <input
            ref={popupSearchRef}
            className="dsh-fleet-popup-search"
            type="text"
            placeholder={popupState.spec?.placeholder || '搜索选项…'}
            aria-label={`筛选 /${popupState.cmd} 选项`}
            value={popupState.search}
            onChange={(ev) => {
              const nextSearch = ev.currentTarget.value
              setPopupState((prev) => (prev ? { ...prev, search: nextSearch, active: 0 } : null))
            }}
          />

          {popupRows.length === 0 ? (
            <div className="dsh-fleet-popup-status">
              {popupState.options.length === 0
                ? (popupState.spec?.emptyText || '暂无可选项')
                : (popupState.spec?.noResultsText || '无匹配结果')}
            </div>
          ) : (
            <div
              className="dsh-fleet-popup-viewport"
              role="listbox"
              aria-label={popupState.spec?.title || popupState.cmd}
            >
              {popupGroups.map(({ group, rows }) => (
                <div key={group?.name || 'ungrouped'} className="dsh-fleet-popup-group">
                  {group && (
                    <div className="dsh-fleet-popup-group-label" role="presentation">
                      {group.label}
                    </div>
                  )}
                  {rows.map((option) => {
                    const rowIndex = popupOptionIdx++
                    const isActive = rowIndex === popupState.active
                    return (
                      <div
                        key={option.id}
                        role="option"
                        aria-selected={isActive}
                        className={`dsh-fleet-popup-row ${isActive ? 'dsh-fleet-popup-row--active' : ''}`}
                        onClick={() => settlePopupOption(option)}
                        onMouseMove={isActive ? undefined : () => {
                          setPopupState((prev) => (prev ? { ...prev, active: rowIndex } : null))
                        }}
                      >
                        <span className="dsh-fleet-popup-label">
                          <span className="dsh-fleet-popup-label-text">{option.label}</span>
                          {option.badge && (
                            <sup className="dsh-fleet-popup-badge">{option.badge}</sup>
                          )}
                        </span>
                        {option.detail && (
                          <span className="dsh-fleet-popup-detail">{option.detail}</span>
                        )}
                        {option.active === true && (
                          <span className="dsh-fleet-popup-check" aria-hidden="true">
                            <IconCheck size={13} />
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 1:1 DSH Official `RiskConfirmation` Modal */}
      {riskState && (
        <RiskConfirmationModal
          open
          title={riskState.confirmation.title}
          description={riskState.confirmation.description}
          acknowledgeLabel={riskState.confirmation.acknowledgeLabel}
          confirmLabel={riskState.confirmation.confirmLabel}
          cancelLabel={riskState.confirmation.cancelLabel}
          acknowledged={riskState.acknowledged}
          onAcknowledgedChange={(val) => setRiskState((prev) => (prev ? { ...prev, acknowledged: val } : null))}
          onCancel={() => {
            setRiskState(null)
            focusCursor()
          }}
          onConfirm={() => {
            if (!riskState.acknowledged) return
            riskState.onProceed?.()
          }}
        />
      )}

      {/* Removable Context & Folded Paste Chip Strip */}
      {chips.length > 0 && (
        <div className="dsh-fleet-composer-chips">
          {chips.map((chip, idx) => {
            const isArmed = idx === armedChipIndex
            const isPaste = chip.kind === 'paste'
            return (
              <span
                key={chip.id}
                data-armed={isArmed ? 'true' : undefined}
                className={[
                  'dsh-fleet-composer-chip-tag',
                  chip.kind === 'file' || chip.kind === 'folder' || chip.kind === 'commit' ? 'dsh-fleet-composer-chip-tag--mono' : '',
                  isPaste ? 'dsh-fleet-composer-chip-tag--paste' : '',
                  isArmed ? 'dsh-fleet-composer-chip-tag--armed' : '',
                ].filter(Boolean).join(' ')}
              >
                <span className="dsh-fleet-composer-chip-icon">
                  {chip.kind === 'agent' || chip.kind === 'agent-view' ? (
                    <AgentGlyph kind={chip.agentKind} isBot={chip.isBot} isRemote={chip.isRemote} size={12} />
                  ) : (
                    renderItemIcon(chip.kind, 12)
                  )}
                </span>
                {isPaste ? (
                  <button
                    type="button"
                    className="dsh-fleet-composer-chip-toggle"
                    onClick={() => setExpandedPasteId((cur) => (cur === chip.id ? null : chip.id))}
                    title={chip.preview || '点击预览粘贴片段'}
                  >
                    <span className="dsh-fleet-composer-chip-text">{chip.label}</span>
                  </button>
                ) : (
                  <span className="dsh-fleet-composer-chip-text">{chip.label}</span>
                )}
                {chip.modified && (
                  <span className="dsh-fleet-composer-chip-mod">M</span>
                )}
                <button
                  type="button"
                  aria-label={`移除 ${chip.label}`}
                  onClick={() => handleRemoveChip(chip.id)}
                >
                  <IconClose size={11} />
                </button>
              </span>
            )
          })}
        </div>
      )}

      {/* Collapsible Folded Paste Preview Drawer */}
      {expandedPasteChip && (
        <div className="dsh-fleet-paste-preview">
          <div className="dsh-fleet-paste-preview-head">
            <span className="dsh-fleet-num">
              {expandedPasteChip.lines} 行 · {expandedPasteChip.chars} 字符
            </span>
            <div className="dsh-fleet-paste-preview-actions">
              <button
                type="button"
                className="dsh-fleet-ghost-btn"
                onClick={() => handleExpandPasteInline(expandedPasteChip)}
              >
                展开到输入框
              </button>
              <button
                type="button"
                className="dsh-fleet-ghost-btn"
                onClick={() => setExpandedPasteId(null)}
                aria-label="收起粘贴预览"
              >
                <IconClose size={12} />
              </button>
            </div>
          </div>
          <pre className="dsh-fleet-paste-preview-body">
            {expandedPasteChip.text.slice(0, 1200)}
            {expandedPasteChip.text.length > 1200 ? '\n…（已截断预览，发送时包含完整内容）' : ''}
          </pre>
        </div>
      )}

      {/* Auto-growing Borderless Textarea (1:1 DSH InputBar Combobox) */}
      <textarea
        ref={textareaRef}
        role="combobox"
        aria-expanded={menuOpen}
        aria-autocomplete="list"
        aria-activedescendant={activeOptionId}
        className="dsh-fleet-composer-textarea"
        value={text}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onClick={(e) => {
          setArmedChipIndex(null)
          updateTriggersFromInput(e.target.value, e.target.selectionStart ?? e.target.value.length)
        }}
        placeholder="发消息，输入 / 执行命令，或输入 @ 下钻引用文件、Agent、约束…"
        rows={1}
        disabled={busy}
        aria-label="向 Agent 发送指令"
      />

      {/* DSH Native Bottom Toolbar: Circular `/` & `@` Left + Stop & Blue `↑` Right */}
      <div className="dsh-fleet-composer-bar">
        <div className="dsh-fleet-composer-left">
          <button
            type="button"
            className={`dsh-fleet-composer-circle-btn ${slashOpen || popupOpen ? 'dsh-fleet-composer-circle-btn--active' : ''}`}
            disabled={busy}
            onClick={handleTriggerSlashButton}
            title="斜杠命令 (/diff /gate /ssh /handoff /tui …)"
            aria-label="打开斜杠命令菜单"
          >
            <IconSlash size={14} />
          </button>
          <button
            type="button"
            className={`dsh-fleet-composer-circle-btn ${mentionOpen ? 'dsh-fleet-composer-circle-btn--active' : ''}`}
            disabled={busy}
            onClick={handleTriggerAtButton}
            title="引用 @diff / @git / @worktree / 目录 / Agent / 约束预设（Tab 下钻）"
            aria-label="引用上下文、文件或 Agent"
          >
            <IconAt size={14} />
          </button>
          {agentKind && (
            <span className="dsh-fleet-composer-meta">
              <AgentGlyph kind={agentKind} isBot={isBotPane} isRemote={isRemotePane} size={13} />
              <span>{agentKind}</span>
            </span>
          )}
        </div>

        <div className="dsh-fleet-composer-right">
          {showInterruptBtn && (
            <button
              type="button"
              className="dsh-fleet-stop-circle"
              disabled={busy}
              onClick={() => {
                const risk = isDestructiveCommand('interrupt')
                setRiskState({
                  confirmation: risk,
                  acknowledged: false,
                  onProceed: () => {
                    setRiskState(null)
                    onInterrupt()
                  },
                })
              }}
              aria-label="中断当前任务"
              title="中断当前执行 (/interrupt)"
            >
              <IconStop size={13} />
            </button>
          )}
          <button
            type="submit"
            className="dsh-fleet-send-circle"
            disabled={!canSend}
            data-sending={busy ? '' : undefined}
            aria-label={busy ? '发送中' : '发送消息'}
            title="发送 (Enter / ⌘↵)"
          >
            {busy ? (
              <IconSpinner size={14} className="dsh-fleet-spin" />
            ) : (
              <IconArrowUp size={15} />
            )}
          </button>
        </div>
      </div>
    </form>
  )
}
