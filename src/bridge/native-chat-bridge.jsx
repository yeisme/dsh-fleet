/**
 * V18 Unified Native Chat Bridge UI.
 *
 * Bridges ACP & Herdr sessions cleanly into DSH's native `对话` view and default Lexical `InputBar`:
 *  - `FleetBridgeInputDock` (`conversation.input.dock`): compact opaque single-line bar above DSH's
 *    native composer for `fleet-*` sessions only (returns `null` for DSH native sessions).
 *  - `FleetHerdrTerminalView` (`conversation.view` id `fleet-terminal`): lightweight 60fps
 *    `InteractiveTui` auxiliary tab strictly for Herdr sessions.
 *
 * Zero duplicate chat tab (`Herdr / ACP`), zero `conversation.composer` takeover, zero 1.8s polling.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { InteractiveTui } from '../fleet/interactive-tui.jsx'
import { AppleSelect } from '../ui/primitives/apple-select.jsx'
import { getPortalRoot } from '../ui/primitives/portal-root.js'
import {
  AgentGlyph,
  IconBolt,
  IconBookmark,
  IconCheck,
  IconChevronDown,
  IconClose,
  IconGitBranch,
  IconListTree,
  IconLock,
  IconMessage,
  IconPin,
  IconRefresh,
  IconSlash,
  IconSpinner,
  IconTarget,
  IconTerminal,
  IconTrash,
  IconWifiOff,
} from '../ui/primitives/icons.jsx'
import { createFleetApiClient } from '../sdk/fleet-api-client.js'
import { ensureFleetStyles } from '../ui/styles/index.js'
import {
  extractRuntimeOptions,
  fetchBridgedAcpRuntime,
  getBridgeTransport,
  hideBridgedSession,
  isFleetBridgeSessionId,
  refreshBridgeBindings,
  requestBridgeOpenInFleet,
  requestBridgeOpenSession,
  resumeBridgedSession,
  switchBridgedSessionEngine,
  useBridgePane,
  useBridgeSessionDescriptor,
  useFleetBinding,
} from './fleet-bridge-store.js'
import { setBridgedAcpConfig } from './fleet-bridge-store.js'
import { extractSpeedOptions } from './model-engine-options.jsx'

export { extractRuntimeOptions }

export const BRIDGE_HYDRATION_TIMEOUT_MS = 2500

const AGENT_LABELS = Object.freeze({
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  dsh: 'DSH ACP',
  agy: 'AGY',
  pi: 'Pi',
  cursor: 'Cursor',
  aider: 'Aider',
  goose: 'Goose',
  qwen: 'Qwen',
  kimi: 'Kimi',
  copilot: 'Copilot',
})

export function resolveBridgeGlyphKind(binding) {
  if (!binding || typeof binding !== 'object') return 'acp'
  const engine = String(binding.engine || binding.engineType || '').toLowerCase()
  const raw = String(binding.agentKind || binding.pane?.agent?.kind || binding.pane?.agentKind || '').trim().toLowerCase()
  if (raw && raw !== 'default' && raw !== 'custom') {
    if (raw.includes('claude')) return 'claude'
    if (raw.includes('codex')) return 'codex'
    if (raw.includes('opencode') || raw.includes('open-code')) return 'opencode'
    if (raw === 'dsh' || raw.startsWith('dsh-') || raw.includes('deepseek')) return 'dsh'
    if (raw.includes('agy')) return 'agy'
    if (raw === 'pi' || raw.startsWith('pi-')) return 'pi'
    if (raw.includes('cursor')) return 'cursor'
    if (raw.includes('aider')) return 'aider'
    if (raw.includes('goose')) return 'goose'
    if (raw.includes('qwen')) return 'qwen'
    if (raw.includes('kimi')) return 'kimi'
    if (raw.includes('copilot')) return 'copilot'
    if (raw.includes('gemini')) return 'gemini'
  }
  const sid = String(binding.sessionId || '').toLowerCase()
  if (sid.includes('claude')) return 'claude'
  if (sid.includes('codex')) return 'codex'
  if (sid.includes('opencode')) return 'opencode'
  if (sid.includes('dsh')) return 'dsh'
  return engine === 'herdr' ? 'herdr' : 'acp'
}

export function formatBridgeRuntimeLabel(binding) {
  if (!binding || typeof binding !== 'object') return ''
  const engine = String(binding.engine || binding.engineType || '').toLowerCase()
  const glyph = resolveBridgeGlyphKind(binding)
  if (engine === 'herdr') {
    if (glyph && glyph !== 'herdr' && glyph !== 'acp' && AGENT_LABELS[glyph]) {
      return `Herdr · ${AGENT_LABELS[glyph]}`
    }
    return 'Herdr'
  }
  if (glyph === 'opencode') return 'OpenCode'
  if (glyph === 'dsh') return 'DSH ACP'
  if (glyph && AGENT_LABELS[glyph]) return `${AGENT_LABELS[glyph]} ACP`
  return 'ACP'
}

export function formatBridgeBranchBadge(binding) {
  if (!binding || typeof binding !== 'object') return ''
  const branch = String(binding.branch || binding.pane?.branch || binding.pane?.git?.branch || '').trim()
  if (branch) return branch
  const wt = typeof binding.worktree === 'string' ? binding.worktree.trim().replace(/\/+$/, '') : ''
  const cwd = typeof binding.cwd === 'string' ? binding.cwd.trim().replace(/\/+$/, '') : ''
  if (wt && wt !== cwd) {
    const parts = wt.split('/').filter(Boolean)
    return parts[parts.length - 1] || ''
  }
  return ''
}

function useEffectiveBridgeState(sessionId, bridgeState) {
  const [timedOut, setTimedOut] = useState(false)

  useEffect(() => {
    setTimedOut(false)
    if (!sessionId || bridgeState !== 'hydrating') return undefined
    void refreshBridgeBindings({ reconcile: false })
    const timer = setTimeout(() => setTimedOut(true), BRIDGE_HYDRATION_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [sessionId, bridgeState])

  if (bridgeState === 'hydrating' && timedOut) return 'offline'
  return bridgeState
}

function statusDotTone(status) {
  const s = String(status || '').trim().toLowerCase()
  if (s === 'working' || s === 'running' || s === 'streaming') return 'working'
  if (s === 'blocked' || s === 'waiting' || s === 'error') return 'blocked'
  return 'idle'
}

function safePortalRoot() {
  try {
    return getPortalRoot()
  } catch {
    return null
  }
}

export function normalizeElicitationFields(elicitation) {
  if (!elicitation || typeof elicitation !== 'object') return []
  const fields = []
  if (Array.isArray(elicitation.fields) && elicitation.fields.length > 0) {
    for (const f of elicitation.fields) {
      if (!f || typeof f !== 'object') continue
      const name = String(f.name ?? f.id ?? f.key ?? '').trim()
      if (!name) continue
      const rawOpts = Array.isArray(f.options) ? f.options : (Array.isArray(f.enum) ? f.enum : null)
      const options = rawOpts
        ? rawOpts.map((o) => (typeof o === 'object' && o !== null
            ? { value: String(o.value ?? o.id ?? o.label ?? ''), label: String(o.label ?? o.name ?? o.value ?? '') }
            : { value: String(o), label: String(o) })).filter((o) => o.value)
        : []
      const kind = options.length > 0 ? 'select' : (f.type === 'boolean' || f.type === 'checkbox' ? 'boolean' : 'text')
      fields.push({
        name,
        label: String(f.label ?? f.title ?? name),
        kind,
        options,
        required: Boolean(f.required),
        defaultValue: f.default ?? f.defaultValue ?? (kind === 'boolean' ? false : (options[0]?.value ?? '')),
        placeholder: String(f.placeholder ?? f.description ?? ''),
      })
    }
    return fields
  }
  const props = elicitation.schema?.properties
  if (props && typeof props === 'object') {
    const reqSet = new Set(Array.isArray(elicitation.schema?.required) ? elicitation.schema.required : [])
    for (const [name, def] of Object.entries(props)) {
      if (!def || typeof def !== 'object') continue
      const rawOpts = Array.isArray(def.enum) ? def.enum : (Array.isArray(def.oneOf) ? def.oneOf : null)
      const options = rawOpts
        ? rawOpts.map((o) => (typeof o === 'object' && o !== null
            ? { value: String(o.const ?? o.value ?? ''), label: String(o.title ?? o.label ?? o.const ?? o.value ?? '') }
            : { value: String(o), label: String(o) })).filter((o) => o.value)
        : []
      const kind = options.length > 0 ? 'select' : (def.type === 'boolean' ? 'boolean' : 'text')
      fields.push({
        name,
        label: String(def.title ?? def.description ?? name),
        kind,
        options,
        required: reqSet.has(name),
        defaultValue: def.default ?? (kind === 'boolean' ? false : (options[0]?.value ?? '')),
        placeholder: String(def.description ?? ''),
      })
    }
    return fields
  }
  if (Array.isArray(elicitation.options) && elicitation.options.length > 0) {
    const options = elicitation.options
      .map((o) => (typeof o === 'object' && o !== null
        ? { value: String(o.value ?? o.id ?? o.label ?? ''), label: String(o.label ?? o.name ?? o.value ?? '') }
        : { value: String(o), label: String(o) }))
      .filter((o) => o.value)
    if (options.length > 0) {
      return [{ name: 'choice', label: '选择方案', kind: 'select', options, required: true, defaultValue: options[0].value, placeholder: '' }]
    }
  }
  return [{ name: 'answer', label: '回复内容', kind: 'text', options: [], required: false, defaultValue: '', placeholder: '输入补充说明…' }]
}

export function extractDockAcpV2(pane, active) {
  const runtime = pane?.runtime ?? active?.runtime ?? null
  const speed = extractSpeedOptions(runtime)
  const rawCmds = pane?.availableCommands ?? runtime?.availableCommands ?? active?.availableCommands ?? []
  const availableCommands = Array.isArray(rawCmds)
    ? rawCmds
        .map((c) => {
          if (typeof c === 'string') return { name: c.replace(/^\/+/, '').trim(), description: '' }
          if (!c || typeof c !== 'object') return null
          const name = String(c.name ?? c.command ?? c.id ?? '').replace(/^\/+/, '').trim()
          if (!name) return null
          return {
            name,
            description: String(c.description ?? c.summary ?? '').trim(),
            inputHint: String(c.input?.hint ?? c.inputHint ?? '').trim(),
          }
        })
        .filter(Boolean)
    : []

  const rawPlan = pane?.plan ?? runtime?.plan ?? active?.plan ?? null
  const rawEntries = Array.isArray(rawPlan?.entries) ? rawPlan.entries : (Array.isArray(rawPlan) ? rawPlan : [])
  const planEntries = rawEntries
    .map((entry, idx) => {
      if (!entry || typeof entry !== 'object') return null
      const title = String(entry.title ?? entry.content ?? entry.text ?? '').trim()
      if (!title) return null
      const st = String(entry.status ?? 'pending').toLowerCase()
      const status = st === 'completed' || st === 'done'
        ? 'completed'
        : (st === 'in_progress' || st === 'working' || st === 'running' ? 'in_progress' : 'pending')
      return {
        id: String(entry.id ?? `plan-${idx}`),
        title,
        status,
        priority: entry.priority ? String(entry.priority) : '',
      }
    })
    .filter(Boolean)
  const planCompleted = planEntries.filter((e) => e.status === 'completed').length

  const rawElicit = pane?.pendingElicitation ?? runtime?.pendingElicitation ?? active?.pendingElicitation ?? null
  const pendingElicitation = rawElicit && typeof rawElicit === 'object' ? rawElicit : null

  const rawAuthMethods = pane?.authMethods ?? runtime?.authMethods ?? active?.authMethods ?? []
  const authMethods = Array.isArray(rawAuthMethods)
    ? rawAuthMethods
        .map((m) => (typeof m === 'string'
          ? { id: m, name: m }
          : (m && typeof m === 'object' ? { ...m, id: String(m.id ?? m.methodId ?? m.name ?? ''), name: String(m.name ?? m.label ?? m.id ?? '登录') } : null)))
        .filter((m) => m && m.id)
    : []
  const authRequired = Boolean(pane?.authRequired ?? runtime?.authRequired ?? active?.authRequired)

  return {
    ...speed,
    availableCommands,
    planEntries,
    planCompleted,
    pendingElicitation,
    authMethods,
    authRequired,
  }
}

export function FleetBridgeInputDock({
  sessionId = '',
  matched = null,
  transport = null,
  inputActions = null,
  onInsertText = null,
  onOpenInFleet = null,
  onOpenTerminalTab = null,
  onResumeSession = null,
  onHideSession = null,
  onActiveSessionChange = null,
}) {
  const visibleBinding = useFleetBinding(sessionId)
  const descriptor = useBridgeSessionDescriptor(sessionId)
  const livePane = useBridgePane(sessionId)
  const active = matched ?? visibleBinding ?? descriptor
  const isBridged = Boolean(sessionId && (active || isFleetBridgeSessionId(sessionId)))

  const [busyAction, setBusyAction] = useState('')
  const [actionError, setActionError] = useState('')
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [switchMode, setSwitchMode] = useState('handoff')
  const [switchPresets, setSwitchPresets] = useState([])
  const [handoffNotice, setHandoffNotice] = useState('')
  const [commandsOpen, setCommandsOpen] = useState(false)
  const [commandsPos, setCommandsPos] = useState(null)
  const [planOpen, setPlanOpen] = useState(false)
  const [speedOverride, setSpeedOverride] = useState('')
  const [checkpointNotice, setCheckpointNotice] = useState('')
  const [authDone, setAuthDone] = useState(false)
  const [dismissedElicitId, setDismissedElicitId] = useState('')
  const [elicitValues, setElicitValues] = useState({})
  const cmdBtnRef = useRef(null)
  const cmdPopRef = useRef(null)

  useEffect(() => {
    ensureFleetStyles()
  }, [])

  useEffect(() => {
    setActionError('')
    setBusyAction('')
    setSwitcherOpen(false)
    setCommandsOpen(false)
    setPlanOpen(false)
    setSpeedOverride('')
    setCheckpointNotice('')
    setAuthDone(false)
    setDismissedElicitId('')
    setElicitValues({})
  }, [sessionId])

  useEffect(() => {
    if (!switcherOpen) return undefined
    let cancelled = false
    const client = createFleetApiClient()
    if (typeof client?.acp?.listAcp === 'function') {
      Promise.resolve(client.acp.listAcp()).then((res) => {
        if (cancelled) return
        const list = Array.isArray(res?.presets) ? res.presets : (Array.isArray(res?.catalog) ? res.catalog : [])
        setSwitchPresets(list.filter((p) => p && p.available !== false))
      }).catch(() => {})
    }
    return () => { cancelled = true }
  }, [switcherOpen])

  useEffect(() => {
    if (!commandsOpen) return undefined
    const updatePos = () => {
      const rect = cmdBtnRef.current?.getBoundingClientRect?.()
      if (!rect) {
        setCommandsPos({ left: 16, bottom: 72 })
        return
      }
      const vw = globalThis.innerWidth || 1024
      const vh = globalThis.innerHeight || 768
      setCommandsPos({
        left: Math.min(Math.max(8, rect.left), Math.max(8, vw - 280)),
        bottom: Math.max(8, vh - rect.top + 6),
      })
    }
    updatePos()
    const doc = globalThis.document
    const onPointerDown = (e) => {
      if (cmdBtnRef.current?.contains?.(e.target) || cmdPopRef.current?.contains?.(e.target)) return
      setCommandsOpen(false)
    }
    const onKeyDown = (e) => { if (e.key === 'Escape') setCommandsOpen(false) }
    doc?.addEventListener?.('pointerdown', onPointerDown)
    doc?.addEventListener?.('keydown', onKeyDown)
    return () => {
      doc?.removeEventListener?.('pointerdown', onPointerDown)
      doc?.removeEventListener?.('keydown', onKeyDown)
    }
  }, [commandsOpen])

  useEffect(() => {
    if (typeof onActiveSessionChange === 'function') {
      onActiveSessionChange(sessionId, active)
    }
  }, [sessionId, active?.engine, active?.bridgeState, onActiveSessionChange])

  const effectiveState = useEffectiveBridgeState(
    sessionId,
    active?.bridgeState ?? (active ? 'live' : 'offline'),
  )
  const isAcp = active?.engine === 'acp'
  const isHerdr = active?.engine === 'herdr'
  const pane = active?.pane ?? livePane ?? null

  useEffect(() => {
    if (!isBridged || !isAcp || effectiveState !== 'live') return
    if (pane?.runtime) return
    void fetchBridgedAcpRuntime(sessionId)
  }, [isBridged, isAcp, effectiveState, sessionId, Boolean(pane?.runtime)])

  const runtimeOpts = useMemo(
    () => (isAcp ? extractRuntimeOptions(pane?.runtime) : null),
    [isAcp, pane?.runtime],
  )
  const acpV2 = useMemo(
    () => (isAcp ? extractDockAcpV2(pane, active) : null),
    [isAcp, pane, active],
  )
  const activeElicitation = useMemo(() => {
    const req = acpV2?.pendingElicitation ?? null
    if (!req) return null
    const reqId = String(req.requestId ?? req.id ?? 'elicit')
    return dismissedElicitId && dismissedElicitId === reqId ? null : req
  }, [acpV2?.pendingElicitation, dismissedElicitId])
  const elicitFields = useMemo(
    () => (activeElicitation ? normalizeElicitationFields(activeElicitation) : []),
    [activeElicitation],
  )

  useEffect(() => {
    if (!activeElicitation) return
    const next = {}
    for (const f of elicitFields) {
      next[f.name] = f.defaultValue
    }
    setElicitValues(next)
  }, [activeElicitation?.requestId, activeElicitation?.id])

  if (!isBridged || !active) return null

  const resolvedTransport = transport ?? getBridgeTransport()
  const rawId = active.paneId || pane?.id || sessionId
  const glyphKind = resolveBridgeGlyphKind(active)
  const runtimeLabel = formatBridgeRuntimeLabel(active)
  const branchBadge = formatBridgeBranchBadge(active)
  const modeBadge = isAcp ? (runtimeOpts?.currentModeLabel || '') : ''
  const thoughtBadge = isAcp ? (runtimeOpts?.currentThoughtLabel || '') : ''
  const dotTone = statusDotTone(active.status ?? pane?.status)
  const speedOptions = isAcp ? (acpV2?.speedOptions ?? []) : []
  const currentSpeedValue = speedOverride || acpV2?.currentSpeed || speedOptions[0]?.value || ''
  const currentSpeedLabel = speedOptions.find((o) => o.value === currentSpeedValue)?.label || acpV2?.currentSpeedLabel || currentSpeedValue
  const availableCommands = isAcp ? (acpV2?.availableCommands ?? []) : []
  const planEntries = isAcp ? (acpV2?.planEntries ?? []) : []
  const planCompleted = isAcp ? (acpV2?.planCompleted ?? 0) : 0
  const showAuthBtn = Boolean(isAcp && acpV2?.authRequired && !authDone)
  const authMethods = isAcp ? (acpV2?.authMethods ?? []) : []

  const flashNotice = (msg) => {
    setHandoffNotice(msg)
    setTimeout(() => setHandoffNotice(''), 3200)
  }

  const handleCycleSpeed = async () => {
    if (busyAction || speedOptions.length === 0) return
    const curIdx = speedOptions.findIndex((o) => o.value === currentSpeedValue)
    const nextOpt = speedOptions[(curIdx + 1) % speedOptions.length]
    if (!nextOpt) return
    setBusyAction('speed')
    setActionError('')
    setSpeedOverride(nextOpt.value)
    try {
      let res
      if (typeof resolvedTransport?.setAcpSessionConfig === 'function') {
        res = await resolvedTransport.setAcpSessionConfig(rawId, { speed: nextOpt.value })
      } else if (typeof resolvedTransport?.setAcpConfig === 'function') {
        res = await resolvedTransport.setAcpConfig(rawId, { speed: nextOpt.value })
      } else {
        res = await setBridgedAcpConfig(sessionId, { speed: nextOpt.value })
      }
      if (res && res.ok === false) {
        setSpeedOverride('')
        setActionError(String(res.message || res.reason || '切换速度模式失败'))
      } else {
        flashNotice(`速度已切换为${nextOpt.label}`)
      }
    } catch (error) {
      setSpeedOverride('')
      setActionError(String(error?.message || error || '切换速度模式失败'))
    } finally {
      setBusyAction('')
    }
  }

  const handleSelectSlashCommand = async (cmd) => {
    const snippet = `/${cmd.name} `
    setCommandsOpen(false)
    try {
      if (typeof inputActions?.insertText === 'function') {
        inputActions.insertText(snippet)
        return
      }
      if (typeof inputActions?.setDraft === 'function') {
        inputActions.setDraft(snippet)
        return
      }
      if (typeof onInsertText === 'function') {
        onInsertText(snippet)
        return
      }
      if (globalThis.navigator?.clipboard?.writeText) {
        await globalThis.navigator.clipboard.writeText(snippet)
        flashNotice(`已复制 ${snippet.trim()}`)
        return
      }
    } catch { /* fall through to notice */ }
    flashNotice(`命令 ${snippet.trim()} 已就绪`)
  }

  const handleElicitationRespond = async (action) => {
    if (!activeElicitation || busyAction) return
    const requestId = activeElicitation.requestId ?? activeElicitation.id ?? 'elicit'
    setBusyAction(`elicit:${action}`)
    setActionError('')
    try {
      const client = createFleetApiClient()
      const fn = resolvedTransport?.respondAcpElicitation
        ?? client?.acp?.respondAcpElicitation
      const payload = {
        requestId,
        action,
        content: action === 'accept' ? { ...elicitValues } : {},
      }
      const res = typeof fn === 'function'
        ? await fn.call(resolvedTransport?.respondAcpElicitation ? resolvedTransport : client.acp, rawId, payload)
        : { ok: true }
      if (res && res.ok === false) {
        setActionError(String(res.message || res.reason || '提交回答失败'))
        return
      }
      setDismissedElicitId(String(requestId))
      flashNotice(action === 'accept' ? '已提交回答' : '已跳过提问')
    } catch (error) {
      setActionError(String(error?.message || error || '提交回答失败'))
    } finally {
      setBusyAction('')
    }
  }

  const handleAuthenticate = async () => {
    if (busyAction) return
    setBusyAction('auth')
    setActionError('')
    try {
      const client = createFleetApiClient()
      const fn = resolvedTransport?.authenticateAcpSession ?? client?.acp?.authenticateAcpSession
      const methodId = authMethods[0]?.id
      const res = typeof fn === 'function'
        ? await fn.call(resolvedTransport?.authenticateAcpSession ? resolvedTransport : client.acp, rawId, { ...(methodId ? { methodId } : {}) })
        : { ok: false, message: '当前后端暂不支持 ACP 认证接口' }
      if (!res || res.ok === false) {
        setActionError(String(res?.message || res?.hint || res?.reason || 'ACP 认证失败'))
        return
      }
      setAuthDone(true)
      flashNotice(res.hint ? `认证完成：${res.hint}` : '认证成功')
    } catch (error) {
      setActionError(String(error?.message || error || 'ACP 认证失败'))
    } finally {
      setBusyAction('')
    }
  }

  const handleQuickCheckpoint = async () => {
    if (busyAction) return
    setBusyAction('checkpoint')
    setActionError('')
    try {
      const client = createFleetApiClient()
      const fn = resolvedTransport?.createCheckpoint ?? client?.timetravel?.createCheckpoint
      const payload = {
        sessionId,
        paneId: rawId,
        cwd: active.cwd || active.workspacePath || pane?.cwd || '',
      }
      const res = typeof fn === 'function'
        ? await fn.call(resolvedTransport?.createCheckpoint ? resolvedTransport : client.timetravel, payload)
        : { ok: false, message: '快照接口暂不可用' }
      if (!res || res.ok === false) {
        setActionError(String(res?.message || res?.reason || '创建快照失败'))
        return
      }
      setCheckpointNotice('已打快照')
      setTimeout(() => setCheckpointNotice(''), 2800)
    } catch (error) {
      setActionError(String(error?.message || error || '创建快照失败'))
    } finally {
      setBusyAction('')
    }
  }

  const handleQuickSwitch = async (preset) => {
    if (!preset || busyAction) return
    setBusyAction(`switch:${preset.id}`)
    setActionError('')
    try {
      const res = await switchBridgedSessionEngine({
        sessionId,
        engine: 'acp',
        presetId: preset.id,
        agentKind: preset.kind,
        cwd: active.cwd || active.workspacePath || '',
        mode: switchMode,
      })
      if (!res || res.ok === false) {
        setActionError(String(res?.message || res?.reason || '切换运行引擎失败'))
        return
      }
      setSwitcherOpen(false)
      if (res.sessionId && res.sessionId !== sessionId) {
        requestBridgeOpenSession(res.sessionId)
      } else {
        const label = preset.name?.replace(/\s*\(ACP\)\s*$/i, '') || preset.id
        setHandoffNotice(switchMode === 'handoff' ? `已切换至 ${label} · 上下文已续接` : `已切换至 ${label}`)
        setTimeout(() => setHandoffNotice(''), 3500)
      }
    } catch (error) {
      setActionError(String(error?.message || error || '切换运行引擎失败'))
    } finally {
      setBusyAction('')
    }
  }

  const handleLocate = () => {
    if (typeof onOpenInFleet === 'function') {
      onOpenInFleet(active)
      return
    }
    requestBridgeOpenInFleet(sessionId)
  }

  const handleResume = async () => {
    if (busyAction) return
    setBusyAction('resume')
    setActionError('')
    try {
      const res = typeof onResumeSession === 'function'
        ? await onResumeSession(sessionId, active)
        : await resumeBridgedSession(sessionId, { descriptor: active })
      if (!res || res.ok === false) {
        setActionError(String(res?.message || res?.reason || '恢复会话失败，请重试'))
        return
      }
      if (res.sessionId && res.sessionId !== sessionId) {
        requestBridgeOpenSession(res.sessionId)
      }
    } catch (error) {
      setActionError(String(error?.message || error || '恢复会话失败'))
    } finally {
      setBusyAction('')
    }
  }

  const handleHide = async () => {
    if (busyAction) return
    setBusyAction('hide')
    setActionError('')
    try {
      if (typeof onHideSession === 'function') {
        await onHideSession(sessionId, active)
      } else {
        await hideBridgedSession(sessionId)
      }
    } finally {
      setBusyAction('')
    }
  }

  if (effectiveState === 'hydrating') {
    return (
      <div
        className="dsh-fleet-root fl-bd fl-bd--hydrating"
        data-fleet-bridge-dock="true"
        data-fleet-bridge-state="hydrating"
        data-fleet-engine={active.engine}
      >
        <div className="fl-bd-left">
          <IconSpinner size={12} className="dsh-fleet-spin" />
          <span className="fl-bd-pill" data-fleet-dock-runtime="true">
            <AgentGlyph kind={glyphKind} size={12} />
            <span>{runtimeLabel}</span>
          </span>
          <span className="fl-bd-note">正在同步会话状态…</span>
        </div>
        <div className="fl-bd-actions">
          <button
            type="button"
            className="fl-bd-icon-btn"
            data-fleet-dock-locate="true"
            title="在 Agent 舰队中定位"
            aria-label="在 Agent 舰队中定位"
            onClick={handleLocate}
          >
            <IconTarget size={13} />
          </button>
        </div>
      </div>
    )
  }

  if (effectiveState === 'offline') {
    return (
      <div
        className="dsh-fleet-root fl-bd fl-bd--offline"
        data-fleet-bridge-dock="true"
        data-fleet-bridge-state="offline"
        data-fleet-engine={active.engine}
      >
        <div className="fl-bd-left">
          <span className="fl-bd-off-badge">
            <IconWifiOff size={12} />
            <AgentGlyph kind={glyphKind} size={12} />
            <span>{runtimeLabel}</span>
          </span>
          <span className="fl-bd-note" role={actionError ? 'alert' : undefined}>
            {actionError || '底层进程已停止 · 直接发消息将自动恢复会话'}
          </span>
        </div>
        <div className="fl-bd-actions">
          <button
            type="button"
            className="fl-bd-btn fl-bd-btn--primary"
            data-fleet-dock-resume="true"
            disabled={Boolean(busyAction)}
            onClick={() => void handleResume()}
          >
            {busyAction === 'resume'
              ? <IconSpinner size={11} className="dsh-fleet-spin" />
              : <IconRefresh size={11} />}
            <span>{busyAction === 'resume' ? '恢复中…' : '立即恢复会话'}</span>
          </button>
          <button
            type="button"
            className="fl-bd-btn"
            data-fleet-dock-hide="true"
            disabled={Boolean(busyAction)}
            onClick={() => void handleHide()}
          >
            <IconTrash size={11} />
            <span>从侧栏移出</span>
          </button>
        </div>
      </div>
    )
  }

  const showAboveCards = Boolean(activeElicitation || (planOpen && planEntries.length > 0))
  const commandsPortalRoot = commandsOpen ? safePortalRoot() : null
  const commandsMenuNode = commandsOpen && availableCommands.length > 0 ? (
    <div
      ref={cmdPopRef}
      role="menu"
      aria-label="ACP 可用斜杠命令"
      className="fl-bd-cmd-pop"
      data-fleet-dock-commands-popover="true"
      style={commandsPos ? { left: commandsPos.left, bottom: commandsPos.bottom } : { left: 16, bottom: 72 }}
    >
      <div className="fl-bd-card-head">
        <span>斜杠命令</span>
        <span className="fl-bd-note">{availableCommands.length} 项</span>
      </div>
      <div className="fl-bd-cmd-list">
        {availableCommands.map((cmd) => (
          <button
            key={cmd.name}
            type="button"
            role="menuitem"
            className="fl-br-r"
            data-fleet-dock-cmd-item={cmd.name}
            onClick={() => void handleSelectSlashCommand(cmd)}
          >
            <code className="fl-bd-cmd-name">/{cmd.name}</code>
            {cmd.description && <span className="fl-bd-cmd-desc">{cmd.description}</span>}
          </button>
        ))}
      </div>
    </div>
  ) : null

  const liveBarContent = (
    <>
      <div className="fl-bd-left" style={{ overflow: switcherOpen ? 'visible' : 'hidden' }}>
        <span className={`fl-bd-dot fl-bd-dot--${dotTone}`} aria-hidden="true" />
        <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
          <button
            type="button"
            className="fl-bd-pill"
            data-fleet-dock-runtime="true"
            aria-expanded={switcherOpen}
            title="点击切换当前会话的运行 Agent"
            style={{ cursor: 'pointer' }}
            onClick={() => setSwitcherOpen((v) => !v)}
          >
            <AgentGlyph kind={glyphKind} size={12} />
            <span>{runtimeLabel}</span>
            <IconChevronDown size={10} />
          </button>
          {switcherOpen && (
            <div
              role="menu"
              data-fleet-dock-switcher="true"
              style={{
                position: 'absolute',
                bottom: 'calc(100% + 6px)',
                left: 0,
                zIndex: 40,
                width: 248,
                padding: 6,
                border: '1px solid var(--fl-edge-strong)',
                borderRadius: 10,
                background: 'var(--fl-bg-panel-solid, var(--fl-bg-panel))',
                boxShadow: '0 8px 24px rgba(0,0,0,.18)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 6px 4px', borderBottom: '1px solid var(--fl-edge)', fontSize: 11, color: 'var(--fl-text-2)' }}>
                <span>切换 Agent</span>
                <span style={{ display: 'inline-flex', gap: 2, padding: 2, borderRadius: 6, background: 'var(--fl-bg-sheet)' }}>
                  <button
                    type="button"
                    style={{ border: 0, borderRadius: 4, padding: '2px 6px', background: switchMode === 'handoff' ? 'var(--fl-bg-canvas)' : 'transparent', color: switchMode === 'handoff' ? 'var(--fl-text-1)' : 'var(--fl-text-2)', font: '500 10.5px inherit', cursor: 'pointer' }}
                    onClick={() => setSwitchMode('handoff')}
                  >
                    续接
                  </button>
                  <button
                    type="button"
                    style={{ border: 0, borderRadius: 4, padding: '2px 6px', background: switchMode === 'fresh' ? 'var(--fl-bg-canvas)' : 'transparent', color: switchMode === 'fresh' ? 'var(--fl-text-1)' : 'var(--fl-text-2)', font: '500 10.5px inherit', cursor: 'pointer' }}
                    onClick={() => setSwitchMode('fresh')}
                  >
                    新开
                  </button>
                </span>
              </div>
              {switchPresets.length === 0 ? (
                <div className="fl-bd-note" style={{ padding: '4px 6px' }}>正在加载可用 ACP Agent…</div>
              ) : switchPresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  role="menuitem"
                  className="fl-br-r"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleQuickSwitch(preset)}
                >
                  <AgentGlyph kind={preset.kind || preset.id} size={13} />
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {preset.name}
                  </span>
                  {preset.launchMode === 'npx' && (
                    <span className="fl-bd-chip" style={{ fontSize: 10 }}>npx</span>
                  )}
                </button>
              ))}
            </div>
          )}
        </span>
        {branchBadge && (
          <span className="fl-bd-chip" data-fleet-dock-branch="true" title={active.worktree || branchBadge}>
            <IconGitBranch size={11} />
            <span>{branchBadge}</span>
          </span>
        )}
        {modeBadge && (
          <span className="fl-bd-chip fl-bd-chip--mode" data-fleet-dock-mode="true" title={`ACP 模式: ${modeBadge}`}>
            <span>{modeBadge}</span>
          </span>
        )}
        {speedOptions.length > 0 && (
          <button
            type="button"
            className="fl-bd-chip fl-bd-chip--btn"
            data-fleet-dock-speed="true"
            data-fleet-dock-speed-value={currentSpeedValue}
            disabled={busyAction === 'speed'}
            title={`当前速度: ${currentSpeedLabel}，点击切换`}
            onClick={() => void handleCycleSpeed()}
          >
            {busyAction === 'speed' ? <IconSpinner size={10} className="dsh-fleet-spin" /> : <IconBolt size={10} />}
            <span>{currentSpeedLabel}</span>
          </button>
        )}
        {thoughtBadge && (
          <span className="fl-bd-chip" data-fleet-dock-thought="true" title={`推理强度: ${thoughtBadge}`}>
            <span>{thoughtBadge}</span>
          </span>
        )}
        {planEntries.length > 0 && (
          <button
            type="button"
            className={'fl-bd-chip fl-bd-chip--btn' + (planOpen ? ' is-active' : '')}
            data-fleet-dock-plan-toggle="true"
            aria-expanded={planOpen}
            title="展开/收起 ACP 计划清单"
            onClick={() => setPlanOpen((v) => !v)}
          >
            <IconListTree size={10} />
            <span>计划 {planCompleted}/{planEntries.length}</span>
          </button>
        )}
        {showAuthBtn && (
          <button
            type="button"
            className="fl-bd-btn fl-bd-btn--warn"
            data-fleet-dock-auth="true"
            disabled={busyAction === 'auth'}
            onClick={() => void handleAuthenticate()}
          >
            {busyAction === 'auth' ? <IconSpinner size={10} className="dsh-fleet-spin" /> : <IconLock size={10} />}
            <span>需认证 · 一键登录</span>
          </button>
        )}
        {(actionError || checkpointNotice || handoffNotice) && (
          <span
            className="fl-bd-note"
            role={actionError ? 'alert' : 'status'}
            data-fleet-dock-checkpoint-notice={checkpointNotice ? 'true' : undefined}
            data-fleet-dock-handoff-notice={handoffNotice ? 'true' : undefined}
          >
            {actionError || checkpointNotice || handoffNotice}
          </span>
        )}
      </div>
      <div className="fl-bd-actions">
        {availableCommands.length > 0 && (
          <button
            ref={cmdBtnRef}
            type="button"
            className={'fl-bd-icon-btn' + (commandsOpen ? ' is-active' : '')}
            data-fleet-dock-commands="true"
            aria-expanded={commandsOpen}
            aria-label="可用斜杠命令"
            title="可用斜杠命令"
            onClick={() => setCommandsOpen((v) => !v)}
          >
            <IconSlash size={12} />
          </button>
        )}
        <button
          type="button"
          className="fl-bd-icon-btn"
          data-fleet-dock-checkpoint="true"
          disabled={busyAction === 'checkpoint'}
          title="创建 Git 快照"
          aria-label="创建 Git 快照"
          onClick={() => void handleQuickCheckpoint()}
        >
          {busyAction === 'checkpoint' ? <IconSpinner size={11} className="dsh-fleet-spin" /> : <IconBookmark size={12} />}
        </button>
        {isHerdr && (
          <button
            type="button"
            className="fl-bd-btn"
            data-fleet-dock-terminal="true"
            title="打开 Herdr 交互终端视图"
            onClick={() => onOpenTerminalTab?.(sessionId, active)}
          >
            <IconTerminal size={12} />
            <span>终端</span>
          </button>
        )}
        <button
          type="button"
          className="fl-bd-icon-btn"
          data-fleet-dock-locate="true"
          title="在 Agent 舰队中定位"
          aria-label="在 Agent 舰队中定位"
          onClick={handleLocate}
        >
          <IconTarget size={13} />
        </button>
      </div>
      {commandsMenuNode && (commandsPortalRoot ? createPortal(commandsMenuNode, commandsPortalRoot) : commandsMenuNode)}
    </>
  )

  if (!showAboveCards) {
    return (
      <div
        className="dsh-fleet-root fl-bd fl-bd--live"
        data-fleet-bridge-dock="true"
        data-fleet-bridge-state="live"
        data-fleet-engine={active.engine}
      >
        {liveBarContent}
      </div>
    )
  }

  return (
    <div
      className="dsh-fleet-root fl-bd-stack"
      data-fleet-bridge-dock="true"
      data-fleet-bridge-state="live"
      data-fleet-engine={active.engine}
    >
      {planOpen && planEntries.length > 0 && (
        <section className="fl-bd-card" data-fleet-dock-plan-card="true" aria-label="ACP 计划任务清单">
          <header className="fl-bd-card-head">
            <span className="fl-bd-left">
              <IconListTree size={12} />
              <strong>任务计划</strong>
              <span className="fl-bd-note">{planCompleted}/{planEntries.length} 已完成</span>
            </span>
            <button
              type="button"
              className="fl-bd-icon-btn"
              aria-label="收起计划清单"
              onClick={() => setPlanOpen(false)}
            >
              <IconClose size={11} />
            </button>
          </header>
          <ul className="fl-bd-plan-list">
            {planEntries.map((item) => (
              <li key={item.id} className={`fl-bd-plan-item is-${item.status}`} data-plan-status={item.status}>
                <span className="fl-bd-plan-mark" aria-hidden="true">
                  {item.status === 'completed'
                    ? <IconCheck size={11} />
                    : item.status === 'in_progress'
                      ? <IconSpinner size={10} className="dsh-fleet-spin" />
                      : <span className="fl-bd-plan-ring" />}
                </span>
                <span className="fl-bd-plan-txt">{item.title}</span>
                {item.priority && <span className="fl-bd-chip">{item.priority}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {activeElicitation && (
        <section className="fl-bd-card fl-bd-card--elicit" data-fleet-dock-elicitation="true" aria-label="Agent 结构化提问">
          <header className="fl-bd-card-head">
            <strong>{activeElicitation.title || 'Agent 请求补充信息'}</strong>
            <span className="fl-bd-chip">等待回复</span>
          </header>
          {activeElicitation.message && (
            <p className="fl-bd-elicit-msg">{activeElicitation.message}</p>
          )}
          <div className="fl-bd-elicit-fields">
            {elicitFields.map((field) => (
              <div key={field.name} className="fl-bd-elicit-field">
                {field.kind === 'boolean' ? (
                  <label className="fl-bd-check">
                    <input
                      type="checkbox"
                      checked={Boolean(elicitValues[field.name])}
                      onChange={(e) => setElicitValues((prev) => ({ ...prev, [field.name]: e.target.checked }))}
                    />
                    <span>{field.label}</span>
                  </label>
                ) : (
                  <>
                    <span className="fl-bd-elicit-lbl">{field.label}{field.required ? ' *' : ''}</span>
                    {field.kind === 'select' ? (
                      <AppleSelect
                        size="compact"
                        value={String(elicitValues[field.name] ?? '')}
                        options={field.options}
                        ariaLabel={field.label}
                        onChange={(val) => setElicitValues((prev) => ({ ...prev, [field.name]: val }))}
                      />
                    ) : (
                      <input
                        type="text"
                        className="fl-br-q"
                        aria-label={field.label}
                        placeholder={field.placeholder || '请输入…'}
                        value={String(elicitValues[field.name] ?? '')}
                        onChange={(e) => setElicitValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
                      />
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
          <div className="fl-bd-elicit-foot">
            <button
              type="button"
              className="fl-bd-btn"
              data-fleet-elicitation-decline="true"
              disabled={Boolean(busyAction)}
              onClick={() => void handleElicitationRespond('decline')}
            >
              跳过
            </button>
            <button
              type="button"
              className="fl-bd-btn fl-bd-btn--primary"
              data-fleet-elicitation-submit="true"
              disabled={Boolean(busyAction)}
              onClick={() => void handleElicitationRespond('accept')}
            >
              {busyAction === 'elicit:accept' && <IconSpinner size={10} className="dsh-fleet-spin" />}
              <span>提交回答</span>
            </button>
          </div>
        </section>
      )}
      <div className="fl-bd fl-bd--live">
        {liveBarContent}
      </div>
    </div>
  )
}

export function FleetHerdrTerminalView({
  sessionId = '',
  openView = null,
  matched = null,
  onBackToChat = null,
  onPinToRightPane = null,
  onOpenInFleet = null,
  onOpenOfficialTerminal = null,
  onOpenFile = null,
  onResumeSession = null,
  transport = null,
}) {
  const visibleBinding = useFleetBinding(sessionId)
  const descriptor = useBridgeSessionDescriptor(sessionId)
  const livePane = useBridgePane(sessionId)
  const active = matched ?? visibleBinding ?? descriptor
  const pane = active?.pane ?? livePane ?? null
  const [resuming, setResuming] = useState(false)
  const [resumeError, setResumeError] = useState('')

  useEffect(() => {
    ensureFleetStyles()
  }, [])

  const effectiveState = useEffectiveBridgeState(
    sessionId,
    active?.bridgeState ?? (active ? 'live' : 'offline'),
  )

  const handleBackToChat = () => {
    try { openView?.('chat', '') } catch { /* ignore */ }
    onBackToChat?.(sessionId)
  }

  if (!active || active.engine !== 'herdr') {
    return (
      <div
        className="dsh-fleet-root fl-htv fl-htv--empty"
        data-fleet-terminal-view="true"
        data-fleet-terminal-unavailable="true"
      >
        <div className="fl-htv-empty-card">
          <IconTerminal size={18} />
          <div className="fl-htv-empty-title">当前会话无 Herdr 终端</div>
          <div className="fl-htv-empty-sub">交互终端标签仅适用于 Herdr 托管会话。</div>
          <button
            type="button"
            className="fl-bd-btn fl-bd-btn--primary"
            data-fleet-terminal-back="true"
            onClick={handleBackToChat}
          >
            <IconMessage size={12} />
            <span>返回对话</span>
          </button>
        </div>
      </div>
    )
  }

  const paneId = active.paneId || pane?.id || sessionId
  const glyphKind = resolveBridgeGlyphKind(active)
  const runtimeLabel = formatBridgeRuntimeLabel(active)
  const branchBadge = formatBridgeBranchBadge(active)
  const title = String(active.title || pane?.title || paneId)

  const handleResume = async () => {
    if (resuming) return
    setResuming(true)
    setResumeError('')
    try {
      const res = typeof onResumeSession === 'function'
        ? await onResumeSession(sessionId, active)
        : await resumeBridgedSession(sessionId, { descriptor: active })
      if (!res || res.ok === false) {
        setResumeError(String(res?.message || res?.reason || '恢复 Herdr 终端失败'))
        return
      }
      if (res.sessionId && res.sessionId !== sessionId) {
        requestBridgeOpenSession(res.sessionId)
      }
    } catch (error) {
      setResumeError(String(error?.message || error || '恢复 Herdr 终端失败'))
    } finally {
      setResuming(false)
    }
  }

  return (
    <div
      className="dsh-fleet-root fl-htv"
      data-fleet-terminal-view="true"
      data-fleet-bridge-state={effectiveState}
    >
      <div className="fl-htv-bar">
        <div className="fl-bd-left">
          <span className="fl-bd-pill">
            <AgentGlyph kind={glyphKind} size={12} />
            <span>{runtimeLabel}</span>
          </span>
          <span className="fl-htv-title" title={title}>{title}</span>
          {branchBadge && (
            <span className="fl-bd-chip">
              <IconGitBranch size={11} />
              <span>{branchBadge}</span>
            </span>
          )}
        </div>
        <div className="fl-bd-actions">
          <button
            type="button"
            className="fl-bd-btn"
            data-fleet-terminal-back="true"
            onClick={handleBackToChat}
          >
            <IconMessage size={12} />
            <span>返回对话</span>
          </button>
          <button
            type="button"
            className="fl-bd-btn"
            data-fleet-terminal-pin="true"
            onClick={() => onPinToRightPane?.(paneId, active)}
          >
            <IconPin size={12} />
            <span>钉到右栏</span>
          </button>
          <button
            type="button"
            className="fl-bd-icon-btn"
            data-fleet-terminal-locate="true"
            title="在 Agent 舰队中定位"
            aria-label="在 Agent 舰队中定位"
            onClick={() => {
              if (typeof onOpenInFleet === 'function') onOpenInFleet(active)
              else requestBridgeOpenInFleet(sessionId)
            }}
          >
            <IconTarget size={13} />
          </button>
        </div>
      </div>

      {effectiveState === 'offline' ? (
        <div className="fl-htv-empty-card" data-fleet-terminal-offline="true">
          <IconWifiOff size={18} />
          <div className="fl-htv-empty-title">Herdr 终端进程已停止</div>
          <div className="fl-htv-empty-sub" role={resumeError ? 'alert' : undefined}>
            {resumeError || '返回对话直接发送消息，或立即重新拉起 Herdr 会话。'}
          </div>
          <div className="fl-bd-actions">
            <button
              type="button"
              className="fl-bd-btn fl-bd-btn--primary"
              data-fleet-terminal-resume="true"
              disabled={resuming}
              onClick={() => void handleResume()}
            >
              {resuming ? <IconSpinner size={11} className="dsh-fleet-spin" /> : <IconRefresh size={11} />}
              <span>{resuming ? '恢复中…' : '立即恢复会话'}</span>
            </button>
            <button
              type="button"
              className="fl-bd-btn"
              onClick={handleBackToChat}
            >
              <IconMessage size={12} />
              <span>返回对话</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="fl-htv-body">
          <InteractiveTui
            pane={pane ?? { id: paneId, paneId, title, cwd: active.cwd, writable: true }}
            transport={transport ?? getBridgeTransport()}
            onOpenOfficialTerminal={onOpenOfficialTerminal ? () => onOpenOfficialTerminal(active) : null}
            onOpenFile={onOpenFile}
          />
        </div>
      )}
    </div>
  )
}
