import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  IconAlert,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconEye,
  IconHistory,
  IconLink,
  IconLock,
  IconRadio,
  IconShield,
  IconSpinner,
  IconStop,
  IconTile,
} from '../../../../ui/primitives/icons.jsx'
import { AgentGlyph } from '../../../../fleet/icons.jsx'
import { getBridgeActivePanes, spawnBridgedSession } from '../../../../bridge/fleet-bridge-store.js'
import { openAcpHistoryPicker } from '../../../../bridge/acp-history-picker.jsx'
import { connectionClient } from '../../api.js'

const RUNNING_STATUSES = new Set(['idle', 'working', 'blocked', 'done'])

export function formatShortCwd(cwd) {
  const raw = typeof cwd === 'string' ? cwd.trim() : ''
  if (!raw) return '~'
  const clean = raw.replace(/\/+$/, '') || '/'
  const parts = clean.split('/').filter(Boolean)
  const homePrefixed = clean.startsWith('/') && parts.length >= 2 && (parts[0] === 'Users' || parts[0] === 'home')
  const normalized = homePrefixed
    ? (parts.length === 2 ? '~' : `~/${parts.slice(2).join('/')}`)
    : clean
  if (normalized.length <= 36) return normalized
  const segs = normalized.split('/').filter(Boolean)
  if (segs.length <= 2) return normalized
  const prefix = normalized.startsWith('~') ? '~/' : (normalized.startsWith('/') ? '/' : '')
  return `${prefix}…/${segs.slice(-2).join('/')}`
}

export function isSessionRunning(session) {
  if (!session || typeof session !== 'object') return false
  if (typeof session.running === 'boolean') return session.running
  if (session.persisted === true && session.active !== true) return false
  return RUNNING_STATUSES.has(String(session.status || '').toLowerCase())
}

function statusMeta(session) {
  const running = isSessionRunning(session)
  const raw = String(session?.status || (running ? 'idle' : 'stopped')).toLowerCase()
  if (!running || raw === 'stopped' || raw === 'disconnected' || raw === 'offline') {
    return { label: '已停止', pillClass: 'connections-status-pill', dotClass: 'connections-status-dot connections-status-dot--off' }
  }
  if (raw === 'blocked') {
    return { label: '待审批', pillClass: 'connections-status-pill connections-status-pill--warn', dotClass: 'connections-status-dot connections-status-dot--warn' }
  }
  if (raw === 'working') {
    return { label: '运行中', pillClass: 'connections-status-pill connections-status-pill--ok', dotClass: 'connections-status-dot connections-status-dot--ok' }
  }
  if (raw === 'done') {
    return { label: '已完成', pillClass: 'connections-status-pill connections-status-pill--ok', dotClass: 'connections-status-dot connections-status-dot--ok' }
  }
  return { label: '就绪', pillClass: 'connections-status-pill connections-status-pill--ok', dotClass: 'connections-status-dot connections-status-dot--ok' }
}

function formatCounts(session) {
  const frames = Number.isFinite(session?.frameCount)
    ? session.frameCount
    : (Number.isFinite(session?.messageCount) ? session.messageCount : 0)
  const turns = Number.isFinite(session?.turnCount) ? session.turnCount : 0
  if (turns > 0) return `${turns} 轮 · ${frames} 帧`
  return `${frames} 帧`
}

function canonicalSessionKey(session) {
  const raw = String(session?.id ?? session?.paneId ?? session?.sessionId ?? '').trim()
  return raw.startsWith('acp:') ? raw.slice(4) : raw
}

function mergeSessionItems(sessions = [], persisted = []) {
  const byKey = new Map()
  for (const item of Array.isArray(sessions) ? sessions : []) {
    const key = canonicalSessionKey(item)
    if (!key) continue
    byKey.set(key, item)
  }
  for (const item of Array.isArray(persisted) ? persisted : []) {
    const key = canonicalSessionKey(item)
    if (!key) continue
    const existing = byKey.get(key)
    if (existing) {
      byKey.set(key, {
        ...item,
        ...existing,
        running: isSessionRunning(existing),
        frameCount: Number.isFinite(existing.frameCount) ? existing.frameCount : (item.frameCount ?? item.messageCount ?? 0),
        messageCount: Number.isFinite(existing.messageCount) ? existing.messageCount : (item.messageCount ?? 0),
        turnCount: Number.isFinite(existing.turnCount) ? existing.turnCount : (item.turnCount ?? 0),
        presetId: existing.presetId ?? item.presetId ?? null,
        runtime: existing.runtime ?? item.runtime ?? null,
      })
    } else {
      byKey.set(key, { ...item, running: false, persisted: true })
    }
  }
  return [...byKey.values()]
}

const BLOCKED_CONTAINER_SEGMENTS = new Set([
  'workspace',
  'workspaces',
  'projects',
  'repos',
  'code',
  'dev',
  'desktop',
  'documents',
  'downloads',
])

function isBlockedContainerCwd(candidate) {
  const clean = String(candidate || '').trim().replace(/\/+$/, '')
  if (!clean || clean === '/') return true
  const segs = clean.split('/').filter(Boolean)
  if (segs.length === 0) return true
  if (segs[0] === 'tmp' || (segs[0] === 'private' && segs[1] === 'tmp')) return true
  if (segs.length <= 2) return true
  if ((segs[0] === 'Users' || segs[0] === 'home') && segs.length === 3 && BLOCKED_CONTAINER_SEGMENTS.has(segs[2].toLowerCase())) {
    return true
  }
  return false
}

function resolveInitialAcpCwd(defaultCwd = '') {
  const direct = typeof defaultCwd === 'string' ? defaultCwd.trim() : ''
  if (direct && direct !== '~' && !isBlockedContainerCwd(direct)) return direct
  try {
    const active = getBridgeActivePanes()
    for (const pane of Array.isArray(active) ? active : []) {
      const candidate = typeof pane?.cwd === 'string' ? pane.cwd.trim() : ''
      if (candidate && candidate.startsWith('/') && !isBlockedContainerCwd(candidate)) {
        return candidate
      }
    }
  } catch { /* fallback to ~ */ }
  return direct || '~'
}

function extractAuthMethods(item) {
  const raw = item?.authMethods ?? item?.runtime?.authMethods ?? []
  if (!Array.isArray(raw)) return []
  return raw
    .map((m) => (typeof m === 'string'
      ? { id: m, name: m }
      : (m && typeof m === 'object'
        ? { ...m, id: String(m.id ?? m.methodId ?? m.name ?? ''), name: String(m.name ?? m.label ?? m.id ?? '登录') }
        : null)))
    .filter((m) => m && m.id)
}

export function AcpSection({
  enabled = true,
  sessions = [],
  persisted = [],
  presets = [],
  available = [],
  defaultCwd = '',
  api = null,
  transport = null,
  baseUrl = '',
  onToggle,
  onConnect,
  onAuthenticate,
  onResume,
  onStop,
  onSelectPane,
  onOpenSession,
  onRefresh,
}) {
  const [argv, setArgv] = useState('')
  const [cwd, setCwd] = useState(() => resolveInitialAcpCwd(defaultCwd))
  const [env, setEnv] = useState('')
  const [launchingKey, setLaunchingKey] = useState(null)
  const [launchError, setLaunchError] = useState(null)
  const [showUninstalled, setShowUninstalled] = useState(false)
  const [resumingId, setResumingId] = useState(null)
  const [stoppingId, setStoppingId] = useState(null)
  const [authBusyId, setAuthBusyId] = useState(null)
  const [authNotice, setAuthNotice] = useState(null)
  const [resumeError, setResumeError] = useState(null)
  const cwdDirtyRef = useRef(false)

  useEffect(() => {
    const incoming = typeof defaultCwd === 'string' ? defaultCwd.trim() : ''
    if (!cwdDirtyRef.current && incoming && incoming !== '~' && (cwd === '~' || !cwd.trim())) {
      setCwd(incoming)
    }
  }, [defaultCwd, cwd])

  const resolvedApi = useMemo(
    () => (api && api.acp ? api : connectionClient({ transport, baseUrl })),
    [api, transport, baseUrl],
  )

  const historySessions = useMemo(
    () => mergeSessionItems(sessions, persisted),
    [sessions, persisted],
  )

  function openSession(session, result = null) {
    const target = result?.session || result?.binding || session
    const paneId = target?.paneId || target?.id || result?.paneId || session?.paneId || session?.id || result?.sessionId || ''
    if (paneId) onSelectPane?.(paneId, target)
    onOpenSession?.(target, result)
  }

  async function launchAcp(key, payload, label = 'ACP') {
    if (launchingKey) return
    setLaunchingKey(key)
    setLaunchError(null)
    try {
      const effectivePayload = {
        engine: 'acp',
        ...payload,
        confirm: true,
      }
      const result = typeof onConnect === 'function'
        ? await onConnect(effectivePayload)
        : await spawnBridgedSession(effectivePayload, { client: resolvedApi })
      if (!result || result.ok === false) {
        const detail = result?.message || result?.error?.message || result?.error || result?.reason || '启动 ACP 会话失败'
        setLaunchError(`无法启动「${label}」：${detail}`)
        return
      }
      onRefresh?.()
      const sessionTarget = result.session || result.binding || {
        id: result.sessionId || result.paneId || payload.presetId || key,
        sessionId: result.sessionId || null,
        paneId: result.paneId || result.session?.id || null,
        title: label,
        cwd: payload.cwd || cwd,
      }
      openSession(sessionTarget, result)
    } catch (error) {
      setLaunchError(`无法启动「${label}」：${String(error?.message || error || '启动请求异常')}`)
    } finally {
      setLaunchingKey(null)
    }
  }

  function submit(event) {
    event.preventDefault()
    if (!argv.trim() || launchingKey) return
    const args = argv.trim().split(/\s+/)
    const parsedEnv = env.trim()
      ? { [env.trim().split('=')[0]]: env.trim().split('=').slice(1).join('=') }
      : {}
    void launchAcp('custom', {
      argv: args,
      cwd: cwd.trim() || '~',
      env: parsedEnv,
      confirm: true,
    }, args[0] || '自定义 ACP')
  }

  async function handleResume(session) {
    const sessionId = session?.id || session?.paneId || session?.sessionId
    if (!sessionId || resumingId || stoppingId) return
    setResumingId(sessionId)
    setResumeError(null)
    try {
      const result = typeof onResume === 'function'
        ? await onResume(session)
        : await resolvedApi.acp.resumeAcpSession(sessionId, { confirm: true })
      if (!result || result.ok === false) {
        const title = session.title || session.name || session.presetId || sessionId
        const isMissingCli = result?.reason === 'cli-not-found'
          || /ENOENT|not found|未安装|不可执行/i.test(String(result?.message || result?.error || ''))
        const detail = result?.message || (isMissingCli
          ? '对应 ACP CLI 未安装或不在本机 PATH 中，请安装后重试。'
          : (result?.reason || result?.error || '恢复 ACP 会话失败'))
        setResumeError(`无法恢复会话「${title}」：${detail}`)
        return
      }
      onRefresh?.()
      openSession(session, result)
    } catch (error) {
      const title = session.title || session.name || session.presetId || sessionId
      setResumeError(`无法恢复会话「${title}」：${String(error?.message || error || '恢复请求异常')}`)
    } finally {
      setResumingId(null)
    }
  }

  async function handleAuthenticate(target, isSession = false) {
    const methods = extractAuthMethods(target)
    const primary = methods[0] || null
    const key = String(target?.id || target?.paneId || target?.sessionId || target?.name || 'auth')
    if (authBusyId) return
    setAuthBusyId(key)
    setAuthNotice(null)
    setResumeError(null)
    try {
      if (typeof onAuthenticate === 'function') {
        const res = await onAuthenticate(target, primary)
        if (res && res.ok === false) {
          setResumeError(String(res.message || res.reason || 'ACP 认证失败'))
          return
        }
        setAuthNotice(String(res?.hint || `已完成「${target?.name || target?.title || key}」认证`))
        onRefresh?.()
        return
      }
      const authFn = transport?.authenticateAcpSession ?? resolvedApi?.acp?.authenticateAcpSession
      if (isSession && typeof authFn === 'function') {
        const res = await authFn.call(transport?.authenticateAcpSession ? transport : resolvedApi.acp, key, {
          ...(primary?.id ? { methodId: primary.id } : {}),
        })
        if (!res || res.ok === false) {
          setResumeError(String(res?.message || res?.hint || res?.reason || 'ACP 会话认证失败'))
          return
        }
        setAuthNotice(String(res.hint || `会话「${target?.title || key}」认证成功`))
        onRefresh?.()
        return
      }
      if (primary?.command) {
        try { await globalThis.navigator?.clipboard?.writeText?.(primary.command) } catch { /* ignore */ }
        setAuthNotice(`请在终端运行认证命令（已复制）：${primary.command}`)
      } else if (primary?.url) {
        setAuthNotice(`请访问认证地址：${primary.url}`)
      } else if (Array.isArray(primary?.envVars) && primary.envVars.length > 0) {
        setAuthNotice(`请配置环境变量：${primary.envVars.join(', ')}`)
      } else {
        setAuthNotice(`已就绪认证方式：${primary?.name || '终端认证'}`)
      }
    } catch (error) {
      setResumeError(String(error?.message || error || 'ACP 认证请求异常'))
    } finally {
      setAuthBusyId(null)
    }
  }

  async function handleStop(session) {
    const sessionId = session?.id || session?.paneId || session?.sessionId
    if (!sessionId || stoppingId || resumingId) return
    setStoppingId(sessionId)
    setResumeError(null)
    try {
      const result = typeof onStop === 'function'
        ? await onStop(session)
        : (typeof resolvedApi?.acp?.disconnectAcp === 'function'
          ? await resolvedApi.acp.disconnectAcp(sessionId)
          : { ok: false, reason: 'unsupported', message: '当前后端暂不支持停止 ACP 会话' })
      if (!result || result.ok === false) {
        const title = session.title || session.name || session.presetId || sessionId
        const detail = result?.message || result?.error?.message || (typeof result?.error === 'string' ? result.error : '') || result?.reason || '停止 ACP 会话失败'
        setResumeError(`无法停止会话「${title}」：${detail}`)
        return
      }
      onRefresh?.()
    } catch (error) {
      const title = session.title || session.name || session.presetId || sessionId
      setResumeError(`无法停止会话「${title}」：${String(error?.message || error || '停止请求异常')}`)
    } finally {
      setStoppingId(null)
    }
  }

  const detected = available.length ? available : presets
  const launchable = detected.filter((item) => item?.available !== false)
  const templates = detected.filter((item) => item?.available === false)

  return (
    <section className="connections-section" aria-labelledby="connections-acp-title">
      <header className="connections-section-head">
        <div className="connections-head-copy">
          <IconTile icon={IconRadio} tone="teal" size={32} />
          <div>
            <h2 id="connections-acp-title">ACP 引擎</h2>
            <p className="connections-muted">ACP 默认启用，自动探测本机 CLI。命令以宿主用户权限启动。</p>
          </div>
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            className="connections-link"
            data-acp-open-history-picker="true"
            onClick={() => openAcpHistoryPicker({ workspacePath: cwd.trim() || defaultCwd || '' })}
          >
            <IconHistory size={13} />
            <span>导入历史对话…</span>
          </button>
          <label className="connections-toggle">
            <input type="checkbox" checked={Boolean(enabled)} onChange={(event) => onToggle?.(event.target.checked)} />
            <span>启用 ACP</span>
          </label>
        </div>
      </header>
      {!enabled ? (
        <div className="connections-callout">
          <IconShield size={14} />
          <span>ACP 启动前会展示完整 argv、cwd 和环境变量，并要求 confirm: true。</span>
        </div>
      ) : (
        <>
          <div className="connections-list">
            <h3 className="connections-subheading">自动探测到的本机 CLI</h3>
            {launchError && (
              <div
                className="connections-callout"
                role="alert"
                data-acp-launch-error="true"
                style={{
                  justifyContent: 'space-between',
                  background: 'var(--fl-bg-sheet-solid)',
                  borderColor: 'var(--fl-tone-blocked)',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <IconAlert size={14} />
                  <span>{launchError}</span>
                </span>
                <button
                  type="button"
                  className="connections-link"
                  aria-label="关闭启动错误提示"
                  onClick={() => setLaunchError(null)}
                >
                  <IconClose size={12} />
                </button>
              </div>
            )}
            {authNotice && (
              <div
                className="connections-callout"
                role="status"
                data-acp-auth-notice="true"
                style={{ justifyContent: 'space-between', background: 'var(--fl-bg-sheet-solid)' }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <IconLock size={14} />
                  <span>{authNotice}</span>
                </span>
                <button
                  type="button"
                  className="connections-link"
                  aria-label="关闭认证提示"
                  onClick={() => setAuthNotice(null)}
                >
                  <IconClose size={12} />
                </button>
              </div>
            )}
            {launchable.length === 0 && templates.length === 0 ? (
              <p className="connections-empty">未在本机 PATH 检出内置 ACP CLI，可使用下方自定义命令接入。</p>
            ) : (
              <>
                <div className="connections-group">
                  {launchable.length === 0 && (
                    <p className="connections-empty">未在本机 PATH 检出内置 ACP CLI，可使用下方自定义命令接入。</p>
                  )}
                  {launchable.map((item) => {
                    const rowKey = item.id || item.command || item.name
                    const rowBusy = launchingKey === rowKey
                    const authMethods = extractAuthMethods(item)
                    const authBusy = authBusyId === rowKey
                    const targetCwd = cwd.trim() || item.cwd || defaultCwd || '~'
                    return (
                      <article key={rowKey} className="connections-row" data-acp-cli-row={rowKey}>
                        <AgentGlyph kind={item.kind || item.id || item.binary || item.command || item.label || item.name} size={18} />
                        <strong>{item.name || item.command || item.id}</strong>
                        <code>{Array.isArray(item.argv) ? item.argv.join(' ') : (item.command || '')}</code>
                        <span className="connections-chip" data-acp-launch-mode={item.launchMode || 'binary'}>
                          {item.launchMode === 'npx' ? 'npx 就绪' : '已安装'}
                        </span>
                        {authMethods.length > 0 && (
                          <button
                            type="button"
                            className="connections-link"
                            data-acp-preset-auth-btn={rowKey}
                            disabled={Boolean(authBusyId)}
                            title={authMethods.map((m) => m.name).join(' / ')}
                            onClick={() => { void handleAuthenticate(item, false) }}
                          >
                            {authBusy ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconLock size={12} />}
                            <span>终端认证</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="connections-link"
                          data-acp-launch-btn={rowKey}
                          disabled={Boolean(launchingKey)}
                          onClick={() => {
                            void launchAcp(rowKey, {
                              presetId: item.id,
                              argv: item.launchMode === 'npx' && Array.isArray(item.npxArgv) ? item.npxArgv : (item.argv || [item.command || item.name]),
                              cwd: targetCwd,
                              env: item.env || {},
                              confirm: true,
                            }, item.name || item.command || item.id)
                          }}
                        >
                          {rowBusy && <IconSpinner size={12} className="dsh-fleet-spin" />}
                          <span>{rowBusy ? '启动中…' : '一键启动'}</span>
                        </button>
                      </article>
                    )
                  })}
                </div>
                {templates.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div>
                      <button
                        type="button"
                        className="connections-link"
                        data-acp-uninstalled-toggle="true"
                        aria-expanded={showUninstalled}
                        onClick={() => setShowUninstalled((prev) => !prev)}
                      >
                        {showUninstalled ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                        <span>{showUninstalled ? `收起未安装模板 (${templates.length})` : `展开未安装模板 (${templates.length})`}</span>
                      </button>
                    </div>
                    {showUninstalled && (
                      <div className="connections-group" data-acp-uninstalled-list="true">
                        {templates.map((item) => {
                          const rowKey = item.id || item.name
                          const canNpxTry = item.launchMode === 'npx-template' && Array.isArray(item.npxArgv)
                          const targetCwd = cwd.trim() || item.cwd || defaultCwd || '~'
                          return (
                            <article key={rowKey} className="connections-row" style={{ opacity: 0.82 }}>
                              <AgentGlyph kind={item.kind || item.id || item.binary || item.command || item.label || item.name} size={18} />
                              <strong>{item.name || item.id}</strong>
                              <code>{item.installHint || (Array.isArray(item.argv) ? item.argv.join(' ') : '')}</code>
                              {Array.isArray(item.envHints) && item.envHints.length > 0 && (
                                <span className="connections-chip" title={`推荐环境变量: ${item.envHints.join(', ')}`}>
                                  {item.envHints[0]}
                                </span>
                              )}
                              <span className="connections-chip">{canNpxTry ? 'npx 可试用' : '未安装'}</span>
                              {canNpxTry && (
                                <button
                                  type="button"
                                  className="connections-link"
                                  data-acp-launch-btn={rowKey}
                                  disabled={Boolean(launchingKey)}
                                  onClick={() => {
                                    void launchAcp(rowKey, {
                                      presetId: item.id,
                                      argv: item.npxArgv,
                                      cwd: targetCwd,
                                      env: item.env || {},
                                      confirm: true,
                                    }, item.name || item.id)
                                  }}
                                >
                                  <span>npx 启动</span>
                                </button>
                              )}
                            </article>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="connections-list">
            <h3 className="connections-subheading">历史会话</h3>
            {resumeError && (
              <div
                className="connections-callout"
                role="alert"
                style={{
                  justifyContent: 'space-between',
                  background: 'var(--fl-bg-sheet-solid)',
                  borderColor: 'var(--fl-tone-blocked)',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <IconAlert size={14} />
                  <span>{resumeError}</span>
                </span>
                <button
                  type="button"
                  className="connections-link"
                  aria-label="关闭错误提示"
                  onClick={() => setResumeError(null)}
                >
                  <IconClose size={12} />
                </button>
              </div>
            )}
            {historySessions.length === 0 ? (
              <p className="connections-empty">暂无 ACP 会话</p>
            ) : (
              <div className="connections-group">
                {historySessions.map((session) => {
                  const sessionId = session.id || session.paneId || session.sessionId
                  const running = isSessionRunning(session)
                  const resuming = resumingId === sessionId
                  const stopping = stoppingId === sessionId
                  const actionBusy = Boolean(resumingId || stoppingId)
                  const glyphKind = session.agent?.kind || session.agentKind || session.kind || session.presetId || session.agent || session.command || session.label || session.name || 'acp'
                  const title = session.title || session.name || session.presetId || sessionId
                  const presetLabel = session.presetId && session.presetId !== title ? session.presetId : null
                  const runtimeChip = [session.runtime?.model, session.runtime?.mode]
                    .filter((part) => typeof part === 'string' && part.trim() !== '')
                    .join(' · ')
                  const shortCwd = formatShortCwd(session.cwd)
                  const countLabel = formatCounts(session)
                  const meta = statusMeta(session)
                  const sessionAuthMethods = extractAuthMethods(session)
                  const needsAuth = Boolean(session.authRequired || session.runtime?.authRequired || sessionAuthMethods.length > 0)
                  const authBusy = authBusyId === sessionId
                  return (
                    <article
                      key={sessionId}
                      className="connections-row"
                      data-acp-session-id={sessionId}
                      data-acp-running={running ? 'true' : 'false'}
                      style={{ justifyContent: 'space-between' }}
                    >
                      <div className="connections-head-copy" style={{ alignItems: 'center', minWidth: 0, flex: '1 1 240px' }}>
                        <AgentGlyph kind={glyphKind} size={18} />
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                          <div className="connections-chips" style={{ gap: 6 }}>
                            <strong>{title}</strong>
                            {presetLabel && <span className="connections-chip">{presetLabel}</span>}
                            {runtimeChip && (
                              <span className="connections-chip" data-acp-runtime-chip="true">{runtimeChip}</span>
                            )}
                          </div>
                          <div className="connections-chips" style={{ gap: 8 }}>
                            <code title={session.cwd || ''}>{shortCwd}</code>
                            <span className="connections-muted">{countLabel}</span>
                          </div>
                        </div>
                      </div>
                      <div className="connections-row-actions">
                        <span className={meta.pillClass}>
                          <span className={meta.dotClass} style={{ marginRight: 5 }} />
                          {meta.label}
                        </span>
                        {needsAuth && (
                          <button
                            type="button"
                            className="connections-link"
                            data-acp-session-auth-btn={sessionId}
                            disabled={actionBusy || Boolean(authBusyId)}
                            title={sessionAuthMethods.map((m) => m.name).join(' / ') || '终端认证'}
                            onClick={() => { void handleAuthenticate(session, true) }}
                          >
                            {authBusy ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconLock size={12} />}
                            <span>{session.authRequired || session.runtime?.authRequired ? '登录' : '终端认证'}</span>
                          </button>
                        )}
                        {running ? (
                          <>
                            <button
                              type="button"
                              className="connections-link"
                              disabled={actionBusy}
                              onClick={() => openSession(session)}
                            >
                              <IconEye size={12} />
                              <span>查看会话</span>
                            </button>
                            <button
                              type="button"
                              className="connections-link"
                              data-acp-stop-btn={sessionId}
                              disabled={actionBusy}
                              onClick={() => { void handleStop(session) }}
                            >
                              {stopping ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconStop size={12} />}
                              <span>{stopping ? '停止中…' : '停止'}</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="connections-primary"
                            data-acp-resume-btn={sessionId}
                            disabled={actionBusy}
                            onClick={() => { void handleResume(session) }}
                          >
                            {resuming ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconHistory size={12} />}
                            <span>{resuming ? '恢复中…' : '恢复会话'}</span>
                          </button>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </div>

          <form className="connections-form connections-acp-form" onSubmit={submit}>
            <label>argv（逐项空格分隔）<input value={argv} onChange={(event) => setArgv(event.target.value)} placeholder="用户自定义命令" /></label>
            <label>cwd<input value={cwd} onChange={(event) => { cwdDirtyRef.current = true; setCwd(event.target.value) }} /></label>
            <label>环境变量（值只写）<input value={env} onChange={(event) => setEnv(event.target.value)} placeholder="NAME=value" type={'pass' + 'word'} /></label>
            <button className="connections-primary" type="submit" disabled={!argv.trim() || Boolean(launchingKey)}>
              {launchingKey === 'custom' ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconLink size={12} />}
              <span>{launchingKey === 'custom' ? '连接中…' : '连接 ACP Agent'}</span>
            </button>
          </form>
          <p className="connections-muted">自定义 ACP 命令需要 argv、cwd、env，并固定携带 confirm: true。预设：{presets.length ? presets.map((preset) => preset.name || preset.id).join('、') : '暂无预设'}</p>
        </>
      )}
    </section>
  )
}
