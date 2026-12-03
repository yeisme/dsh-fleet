/**
 * Minimal Inline Alert for `conversation.input.dock`.
 *
 * Zero-chrome philosophy:
 *  - Healthy live ACP sessions & DSH native sessions return `null` (0 DOM nodes).
 *  - A session that is merely NOT RUNNING is healthy too: sending restarts it, so it says nothing.
 *  - Renders a slim single-line inline bar ONLY for actionable states:
 *    1. `readonly` (`mode === 'archive'`): 「只读历史副本」 + 「续聊」 (a background upgrade with visible progress)
 *       & 「Fork 到 DSH 原生」 (a new native chat pre-filled with the copy's summary)
 *    2. `disconnected`: 「已断开 · 重连」, ONLY when the last send failed or the process died under a running turn
 *    3. `needs-auth`: 「需要登录认证」 + auth action button(s)
 *    4. `userQuestions` fallback: ONLY when host lacks `userQuestions` service and an active
 *       structured question (`pendingElicitation`) is pending.
 *    5. `degraded` (摘要续聊 L3) and `partial` (older history folded): one dismissible line each; a dismissal
 *       is remembered per session for the page lifetime.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AppleSelect } from '../ui/primitives/apple-select.jsx'
import {
  IconAlert,
  IconCheck,
  IconClose,
  IconGitBranch,
  IconHistory,
  IconLock,
  IconMessage,
  IconRefresh,
  IconSpinner,
  IconWifiOff,
} from '../ui/primitives/icons.jsx'
import { createFleetApiClient } from '../sdk/fleet-api-client.js'
import { ensureFleetStyles } from '../ui/styles/index.js'
import {
  authenticateBridgedAcp,
  describeImportJob,
  dismissBridgeNotice,
  extractRuntimeOptions,
  fetchBridgedAcpRuntime,
  getBridgeTransport,
  hasBridgeDisconnect,
  isAcpBridgeSession,
  isFleetBridgeSessionId,
  isReadonlyBinding,
  patchBridgeBinding,
  refreshBridgeBindings,
  requestBridgeOpenSession,
  requestBridgeStartNativeDsh,
  resumeBridgedSession,
  runBridgedHistoryImport,
  useBridgeNoticeDismissed,
  useBridgePane,
  useBridgeSessionDescriptor,
  useFleetBinding,
} from './fleet-bridge-store.js'
import { extractSpeedOptions } from './model-engine-options.jsx'

export { extractRuntimeOptions }

export const BRIDGE_HYDRATION_TIMEOUT_MS = 2500

const AGENT_LABELS = Object.freeze({
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  agy: 'AGY',
  pi: 'Pi',
  cursor: 'Cursor',
  aider: 'Aider',
  goose: 'Goose',
  qwen: 'Qwen',
  kimi: 'Kimi',
  copilot: 'Copilot',
  gemini: 'Gemini',
})

export function resolveBridgeGlyphKind(binding) {
  if (!binding || typeof binding !== 'object') return 'acp'
  const raw = String(binding.agentKind || binding.pane?.agent?.kind || binding.pane?.agentKind || '').trim().toLowerCase()
  if (raw && raw !== 'default' && raw !== 'custom') {
    if (raw.includes('claude')) return 'claude'
    if (raw.includes('codex')) return 'codex'
    if (raw.includes('opencode') || raw.includes('open-code')) return 'opencode'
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
  return 'acp'
}

export function formatBridgeRuntimeLabel(binding) {
  if (!binding || typeof binding !== 'object') return ''
  const glyph = resolveBridgeGlyphKind(binding)
  if (glyph === 'opencode') return 'OpenCode'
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

export function resolveHistoryKey(active) {
  if (!active || typeof active !== 'object') return ''
  const direct = String(active.historyKey ?? active.importKey ?? active.sourceKey ?? '').trim()
  if (direct) return direct
  const family = String(active.family ?? active.agentKind ?? '').trim().toLowerCase()
  const nativeId = String(active.nativeSessionId ?? '').trim()
  if (family && nativeId) return `${family}:${nativeId}`
  return ''
}

/** Prefer the live ACP handoff summary an engine switch left behind; a read-only copy carries its own `forkContext`. */
export function resolveForkContextText(active) {
  if (!active || typeof active !== 'object') return ''
  for (const candidate of [active.forkContext, active.pendingHandoffContext]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate
  }
  return ''
}

function ImportProgress({ job }) {
  const { label, ratio } = describeImportJob(job)
  if (!label) return null
  const pct = ratio === null ? null : Math.round(ratio * 100)
  return (
    <span className="fl-bd-progress" data-fleet-inline-progress="true" role="status">
      <span className="fl-bd-note">{label}</span>
      <span
        className={'fl-hist-bar' + (pct === null ? ' is-indet' : '')}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct === null ? undefined : pct}
      >
        <span className="fl-hist-bar-fill" style={pct === null ? undefined : { width: `${pct}%` }} />
      </span>
    </span>
  )
}

export function AcpInlineAlert({
  sessionId = '',
  matched = null,
  transport = null,
  apiClient = null,
  hasHostUserQuestions = false,
  onReconnect = null,
  onAuthenticate = null,
  onContinueSession = null,
  onForkToNative = null,
}) {
  const visibleBinding = useFleetBinding(sessionId)
  const descriptor = useBridgeSessionDescriptor(sessionId)
  const livePane = useBridgePane(sessionId)
  const degradedDismissed = useBridgeNoticeDismissed(sessionId, 'degraded')
  const partialDismissed = useBridgeNoticeDismissed(sessionId, 'partial')
  const active = matched ?? visibleBinding ?? descriptor
  const isBridged = Boolean(sessionId && (active || isFleetBridgeSessionId(sessionId)))

  const [busyAction, setBusyAction] = useState('')
  const [actionError, setActionError] = useState('')
  const [authDone, setAuthDone] = useState(false)
  const [progress, setProgress] = useState(null)
  const [dismissedElicitId, setDismissedElicitId] = useState('')
  const [elicitValues, setElicitValues] = useState({})
  const mountedRef = useRef(true)

  useEffect(() => {
    ensureFleetStyles()
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    setBusyAction('')
    setActionError('')
    setAuthDone(false)
    setProgress(null)
    setDismissedElicitId('')
    setElicitValues({})
  }, [sessionId])

  const effectiveState = useEffectiveBridgeState(
    sessionId,
    active?.bridgeState ?? (active ? 'live' : 'offline'),
  )
  const isAcp = Boolean(
    active?.engine === 'acp'
    || active?.runtime === 'acp'
    || isAcpBridgeSession(sessionId),
  )
  const pane = active?.pane ?? livePane ?? null

  useEffect(() => {
    if (!isBridged || !isAcp || effectiveState !== 'live') return
    if (pane?.runtime) return
    void fetchBridgedAcpRuntime(sessionId)
  }, [isBridged, isAcp, effectiveState, sessionId, Boolean(pane?.runtime)])

  const acpState = useMemo(
    () => (isAcp ? extractDockAcpV2(pane, active) : null),
    [isAcp, pane, active],
  )
  const activeElicitation = useMemo(() => {
    if (hasHostUserQuestions) return null
    const req = acpState?.pendingElicitation ?? null
    if (!req) return null
    const reqId = String(req.requestId ?? req.id ?? 'elicit')
    return dismissedElicitId && dismissedElicitId === reqId ? null : req
  }, [hasHostUserQuestions, acpState?.pendingElicitation, dismissedElicitId])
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

  if (!isBridged || !active || !isAcp) return null

  const isReadonly = isReadonlyBinding(active)
  // Quiet idle: a session whose process is merely not running restarts on the next send, so it says nothing. Only a
  // recorded failure (the last send failed / the process died under a running turn) earns 已断开.
  const disconnected = !isReadonly && hasBridgeDisconnect(active)
  const needsAuth = !isReadonly && !disconnected && Boolean(acpState?.authRequired && !authDone)
  const showUserQuestions = !isReadonly && !disconnected && !needsAuth && Boolean(activeElicitation)
  const isDegradedL3 = !isReadonly && !disconnected && !needsAuth && !showUserQuestions && !degradedDismissed && Boolean(
    active.state === 'degraded'
    || active.recovery?.level === 'L3'
    || active.recovery?.resumedVia === 'summary'
    || active.resumedVia === 'summary',
  )
  const isPartial = !isReadonly && !disconnected && !needsAuth && !showUserQuestions && !isDegradedL3
    && !partialDismissed && active.historyState === 'partial'
  const partialNote = Number(active.truncatedTurns) > 0
    ? `较早的 ${Number(active.truncatedTurns)} 轮已折叠，仅回填最近的对话`
    : '较早的历史已折叠，仅回填最近的对话'

  // Healthy live ACP session MUST return null (0 DOM nodes)
  if (!isReadonly && !disconnected && !needsAuth && !showUserQuestions && !isDegradedL3 && !isPartial) {
    return null
  }

  const resolvedTransport = transport ?? getBridgeTransport()
  const resolvedClient = apiClient ?? (resolvedTransport ? createFleetApiClient({ adapter: resolvedTransport }) : createFleetApiClient())
  const rawId = active.paneId || pane?.id || sessionId
  const authMethods = acpState?.authMethods ?? []

  const handleReconnect = async () => {
    if (busyAction) return
    setBusyAction('reconnect')
    setActionError('')
    try {
      let res
      if (typeof onReconnect === 'function') {
        res = await onReconnect(sessionId, active)
      } else {
        const reconnectFn = resolvedClient?.acp?.reconnectSession ?? resolvedTransport?.reconnectSession
        if (typeof reconnectFn === 'function') {
          const ctx = resolvedClient?.acp?.reconnectSession ? resolvedClient.acp : resolvedTransport
          res = await reconnectFn.call(ctx, sessionId, {
            ...(active.cwd || active.workspacePath ? { cwd: active.cwd || active.workspacePath } : {}),
            ...(active.presetId ? { presetId: active.presetId } : {}),
            ...(active.nativeSessionId ? { nativeSessionId: active.nativeSessionId } : {}),
          })
        } else {
          res = await resumeBridgedSession(sessionId, { descriptor: active })
        }
      }
      if (!res || res.ok === false) {
        setActionError(String(res?.message || res?.reason || '重连失败，请重试'))
        return
      }
      // The process is back: drop the failure marker now rather than when the cached bindings read expires.
      patchBridgeBinding(sessionId, { disconnect: null })
      void refreshBridgeBindings({ reconcile: false })
      if (res.sessionId && res.sessionId !== sessionId) {
        requestBridgeOpenSession(res.sessionId)
      }
    } catch (error) {
      setActionError(String(error?.message || error || '重连失败'))
    } finally {
      setBusyAction('')
    }
  }

  const handleAuthenticate = async (methodId = '') => {
    if (busyAction) return
    setBusyAction(`auth:${methodId || 'default'}`)
    setActionError('')
    try {
      const res = await authenticateBridgedAcp(rawId, { methodId, client: resolvedClient, transport: resolvedTransport, onAuthenticate })
      if (!res || res.ok === false) {
        setActionError(String(res?.message || res?.hint || res?.reason || 'ACP 认证失败'))
        return
      }
      setAuthDone(true)
    } catch (error) {
      setActionError(String(error?.message || error || 'ACP 认证失败'))
    } finally {
      setBusyAction('')
    }
  }

  // 续聊: upgrade this very copy to a live session. Background job, with the progress shown in the bar.
  const handleContinue = async () => {
    if (busyAction) return
    setBusyAction('continue')
    setActionError('')
    setProgress(null)
    try {
      let res
      if (typeof onContinueSession === 'function') {
        res = await onContinueSession(sessionId, active)
      } else {
        const historyKey = resolveHistoryKey(active)
        const acpApi = typeof resolvedClient?.acp?.importHistory === 'function'
          ? resolvedClient.acp
          : (typeof resolvedTransport?.importHistory === 'function' ? resolvedTransport : null)
        if (historyKey && acpApi) {
          res = await runBridgedHistoryImport({
            key: historyKey,
            mode: 'continue',
            ...(active.cwd || active.workspacePath ? { workspacePath: active.cwd || active.workspacePath } : {}),
            ...(active.presetId ? { presetId: active.presetId } : {}),
          }, {
            acp: acpApi,
            onProgress: (job) => { if (mountedRef.current) setProgress(job) },
            isCancelled: () => !mountedRef.current,
          })
        } else {
          res = await resumeBridgedSession(sessionId, { descriptor: active })
        }
      }
      if (!mountedRef.current) return
      if (!res || res.ok === false) {
        setActionError(String(res?.message || res?.reason || '续聊恢复失败'))
        return
      }
      void refreshBridgeBindings({ reconcile: false })
      if (res.sessionId && res.sessionId !== sessionId) {
        requestBridgeOpenSession(res.sessionId)
      }
    } catch (error) {
      if (mountedRef.current) setActionError(String(error?.message || error || '续聊恢复失败'))
    } finally {
      if (mountedRef.current) {
        setBusyAction('')
        setProgress(null)
      }
    }
  }

  // Fork: a NEW native chat that carries the copy's summary as its draft; the user reviews it and sends.
  const handleFork = () => {
    if (busyAction) return
    const cwd = active.cwd || active.workspacePath || pane?.cwd || ''
    if (typeof onForkToNative === 'function') {
      onForkToNative({ sessionId, contextText: resolveForkContextText(active), cwd, title: String(active.title ?? '') })
      return
    }
    requestBridgeStartNativeDsh(cwd)
  }

  const handleElicitationRespond = async (action) => {
    if (!activeElicitation || busyAction) return
    const requestId = activeElicitation.requestId ?? activeElicitation.id ?? 'elicit'
    setBusyAction(`elicit:${action}`)
    setActionError('')
    try {
      const client = createFleetApiClient()
      const fn = resolvedTransport?.respondAcpElicitation ?? client?.acp?.respondAcpElicitation
      const payload = {
        requestId,
        action,
        content: action === 'accept' ? { ...elicitValues } : {},
      }
      const res = typeof fn === 'function'
        ? await fn.call(
            resolvedTransport?.respondAcpElicitation ? resolvedTransport : client.acp,
            rawId,
            payload,
          )
        : { ok: true }
      if (res && res.ok === false) {
        setActionError(String(res.message || res.reason || '提交回答失败'))
        return
      }
      setDismissedElicitId(String(requestId))
    } catch (error) {
      setActionError(String(error?.message || error || '提交回答失败'))
    } finally {
      setBusyAction('')
    }
  }

  if (isReadonly) {
    const continuing = busyAction === 'continue'
    return (
      <div
        className="dsh-fleet-root fl-bd fl-inline-alert fl-inline-alert--readonly"
        data-fleet-bridge-dock="true"
        data-fleet-inline-alert="readonly"
        data-fleet-engine="acp"
        aria-busy={continuing ? 'true' : undefined}
        role="status"
      >
        <div className="fl-bd-left">
          <IconMessage size={12} />
          {continuing && progress
            ? <ImportProgress job={progress} />
            : (
              <span className="fl-bd-note" role={actionError ? 'alert' : undefined}>
                {actionError || (active.historyState === 'partial' ? '只读历史副本 · 较早的历史已折叠' : '只读历史副本')}
              </span>
            )}
        </div>
        <div className="fl-bd-actions">
          <button
            type="button"
            className="fl-bd-btn fl-bd-btn--primary"
            data-fleet-inline-continue="true"
            disabled={Boolean(busyAction)}
            onClick={() => void handleContinue()}
          >
            {continuing
              ? <IconSpinner size={11} className="dsh-fleet-spin" />
              : <IconRefresh size={11} />}
            <span>{continuing ? '恢复中…' : '续聊'}</span>
          </button>
          <button
            type="button"
            className="fl-bd-btn"
            data-fleet-inline-fork="true"
            disabled={Boolean(busyAction)}
            onClick={handleFork}
          >
            <IconGitBranch size={11} />
            <span>Fork 到 DSH 原生</span>
          </button>
        </div>
      </div>
    )
  }

  if (disconnected) {
    const detail = String(active.disconnect?.message ?? '').trim()
    return (
      <div
        className="dsh-fleet-root fl-bd fl-bd--offline fl-inline-alert fl-inline-alert--disconnected"
        data-fleet-bridge-dock="true"
        data-fleet-inline-alert="disconnected"
        data-fleet-bridge-state="offline"
        data-fleet-engine="acp"
        role="status"
      >
        <div className="fl-bd-left">
          <IconWifiOff size={12} />
          <span className="fl-bd-note" role={actionError ? 'alert' : undefined} title={detail || undefined}>
            {actionError || '已断开'}
          </span>
        </div>
        <div className="fl-bd-actions">
          <button
            type="button"
            className="fl-bd-btn fl-bd-btn--primary"
            data-fleet-inline-reconnect="true"
            disabled={Boolean(busyAction)}
            onClick={() => void handleReconnect()}
          >
            {busyAction === 'reconnect'
              ? <IconSpinner size={11} className="dsh-fleet-spin" />
              : <IconRefresh size={11} />}
            <span>{busyAction === 'reconnect' ? '重连中…' : '重连'}</span>
          </button>
        </div>
      </div>
    )
  }

  if (needsAuth) {
    const methods = authMethods.length > 0
      ? authMethods.slice(0, 3)
      : [{ id: '', name: '立即认证' }]
    return (
      <div
        className="dsh-fleet-root fl-bd fl-inline-alert fl-inline-alert--auth"
        data-fleet-bridge-dock="true"
        data-fleet-inline-alert="needs-auth"
        data-fleet-engine="acp"
        role="status"
      >
        <div className="fl-bd-left">
          <IconLock size={12} />
          <span className="fl-bd-note" role={actionError ? 'alert' : undefined}>
            {actionError || '需要登录认证'}
          </span>
        </div>
        <div className="fl-bd-actions">
          {methods.map((method) => {
            const key = method.id || 'default'
            const isBusy = busyAction === `auth:${key}`
            return (
              <button
                key={key}
                type="button"
                className="fl-bd-btn fl-bd-btn--warn"
                data-fleet-inline-auth={key}
                disabled={Boolean(busyAction)}
                onClick={() => void handleAuthenticate(method.id)}
              >
                {isBusy ? <IconSpinner size={11} className="dsh-fleet-spin" /> : <IconLock size={11} />}
                <span>{isBusy ? '认证中…' : method.name}</span>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  if (isDegradedL3) {
    return (
      <div
        className="dsh-fleet-root fl-bd fl-inline-alert fl-inline-alert--degraded"
        data-fleet-bridge-dock="true"
        data-fleet-inline-alert="degraded"
        data-fleet-engine="acp"
        role="status"
      >
        <div className="fl-bd-left">
          <IconAlert size={12} />
          <span className="fl-bd-note" role={actionError ? 'alert' : undefined}>
            {actionError || '摘要续聊 (L3) · 首条消息将自动注入历史上下文摘要'}
          </span>
        </div>
        <div className="fl-bd-actions">
          <button
            type="button"
            className="fl-bd-icon-btn"
            aria-label="收起提示"
            data-fleet-inline-degraded-dismiss="true"
            onClick={() => dismissBridgeNotice(sessionId, 'degraded')}
          >
            <IconClose size={11} />
          </button>
        </div>
      </div>
    )
  }

  if (isPartial) {
    return (
      <div
        className="dsh-fleet-root fl-bd fl-inline-alert fl-inline-alert--partial"
        data-fleet-bridge-dock="true"
        data-fleet-inline-alert="partial"
        data-fleet-engine="acp"
        role="status"
      >
        <div className="fl-bd-left">
          <IconHistory size={12} />
          <span className="fl-bd-note">{partialNote}</span>
        </div>
        <div className="fl-bd-actions">
          <button
            type="button"
            className="fl-bd-icon-btn"
            aria-label="收起提示"
            data-fleet-inline-partial-dismiss="true"
            onClick={() => dismissBridgeNotice(sessionId, 'partial')}
          >
            <IconClose size={11} />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      className="dsh-fleet-root fl-bd-elicit fl-inline-alert fl-inline-alert--questions"
      data-fleet-bridge-dock="true"
      data-fleet-inline-alert="user-questions"
      data-fleet-engine="acp"
      role="region"
      aria-label="ACP 结构化提问"
    >
      <div className="fl-bd-elicit-head">
        <span className="fl-bd-elicit-title">
          {String(activeElicitation.title || activeElicitation.prompt || activeElicitation.message || 'Agent 需要你确认信息')}
        </span>
        <button
          type="button"
          className="fl-bd-icon-btn"
          aria-label="跳过提问"
          disabled={Boolean(busyAction)}
          onClick={() => void handleElicitationRespond('decline')}
        >
          <IconClose size={11} />
        </button>
      </div>
      <div className="fl-bd-elicit-fields">
        {elicitFields.map((field) => (
          <label key={field.name} className="fl-bd-elicit-field">
            <span className="fl-bd-elicit-label">
              {field.label}
              {field.required ? ' *' : ''}
            </span>
            {field.kind === 'select' ? (
              <AppleSelect
                size="compact"
                value={String(elicitValues[field.name] ?? '')}
                options={field.options}
                disabled={Boolean(busyAction)}
                onChange={(val) => setElicitValues((prev) => ({ ...prev, [field.name]: val }))}
              />
            ) : field.kind === 'boolean' ? (
              <input
                type="checkbox"
                checked={Boolean(elicitValues[field.name])}
                disabled={Boolean(busyAction)}
                onChange={(e) => setElicitValues((prev) => ({ ...prev, [field.name]: e.target.checked }))}
              />
            ) : (
              <input
                type="text"
                className="fl-br-q"
                value={String(elicitValues[field.name] ?? '')}
                placeholder={field.placeholder || '请输入…'}
                disabled={Boolean(busyAction)}
                onChange={(e) => setElicitValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
              />
            )}
          </label>
        ))}
      </div>
      {actionError && (
        <div className="fl-bd-note" role="alert">{actionError}</div>
      )}
      <div className="fl-bd-elicit-actions">
        <button
          type="button"
          className="fl-bd-btn fl-bd-btn--primary"
          data-fleet-inline-elicit-accept="true"
          disabled={Boolean(busyAction)}
          onClick={() => void handleElicitationRespond('accept')}
        >
          {busyAction === 'elicit:accept' ? <IconSpinner size={11} className="dsh-fleet-spin" /> : <IconCheck size={11} />}
          <span>提交回答</span>
        </button>
        <button
          type="button"
          className="fl-bd-btn"
          data-fleet-inline-elicit-decline="true"
          disabled={Boolean(busyAction)}
          onClick={() => void handleElicitationRespond('decline')}
        >
          <span>跳过</span>
        </button>
      </div>
    </div>
  )
}
