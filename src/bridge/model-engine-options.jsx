import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createFleetApiClient } from '../sdk/fleet-api-client.js'
import { DshSwitch } from '../ui/dsh-bridge.jsx'
import { AgentGlyph, IconCheck, IconChevronRight, IconHistory, IconSpinner } from '../ui/primitives/icons.jsx'
import { ensureFleetStyles } from '../ui/styles/index.js'
import { openAcpHistoryPicker } from './acp-history-picker.jsx'
import { setBridgedAcpConfig } from './fleet-bridge-store.js'
import {
  extractRuntimeOptions,
  fetchBridgedAcpRuntime,
  getBindingForSession,
  spawnBridgedSession,
  switchBridgedSessionEngine,
  useBridgePane,
  useBridgeSessionDescriptor,
  useFleetBinding,
} from './fleet-bridge-store.js'

export { extractRuntimeOptions }

const SPEED_LABEL_MAP = Object.freeze({
  fast: '极速',
  standard: '标准',
  normal: '标准',
  default: '标准',
  thorough: '深度',
  deep: '深度',
  on: '开启',
  off: '关闭',
})

export function formatSpeedLabel(value, rawLabel = '') {
  const key = String(value ?? '').trim().toLowerCase()
  const label = String(rawLabel ?? '').trim()
  if (SPEED_LABEL_MAP[key] && (!label || label.toLowerCase() === key)) {
    return SPEED_LABEL_MAP[key]
  }
  return label || SPEED_LABEL_MAP[key] || String(value ?? '').trim()
}

export function extractSpeedOptions(runtime) {
  if (!runtime || typeof runtime !== 'object') {
    return { currentSpeed: '', currentSpeedLabel: '', speedConfigId: null, speedOptions: [] }
  }
  const configOptions = Array.isArray(runtime.configOptions) ? runtime.configOptions : []
  const rawSpeedCfg = configOptions.find(
    (o) => o && typeof o === 'object' && (o.category === 'speed' || String(o.id ?? '').toLowerCase() === 'speed'),
  ) || null
  const speedConfigId = runtime.speedConfigId
    ? String(runtime.speedConfigId)
    : (rawSpeedCfg?.id ? String(rawSpeedCfg.id) : null)
  const rawList = Array.isArray(runtime.speedOptions) && runtime.speedOptions.length > 0
    ? runtime.speedOptions
    : (Array.isArray(rawSpeedCfg?.options) ? rawSpeedCfg.options : [])
  const seen = new Set()
  const speedOptions = []
  for (const entry of rawList) {
    if (!entry) continue
    const val = typeof entry === 'string'
      ? entry.trim()
      : String(entry.value ?? entry.id ?? entry.name ?? '').trim()
    if (!val || seen.has(val)) continue
    seen.add(val)
    const rawLabel = typeof entry === 'string' ? '' : String(entry.label ?? entry.name ?? '')
    speedOptions.push({ value: val, label: formatSpeedLabel(val, rawLabel) })
  }
  const currentSpeed = String(runtime.speed ?? runtime.currentSpeed ?? rawSpeedCfg?.currentValue ?? '').trim()
  const matched = currentSpeed ? speedOptions.find((o) => o.value === currentSpeed) : null
  const currentSpeedLabel = matched?.label || (currentSpeed ? formatSpeedLabel(currentSpeed) : '')
  return { currentSpeed, currentSpeedLabel, speedConfigId, speedOptions }
}

const KNOWN_PRESET_GLYPHS = new Set([
  'dsh',
  'opencode',
  'herdr',
  'acp',
  'claude',
  'codex',
  'pi',
  'agy',
  'cursor',
  'aider',
  'goose',
  'qwen',
  'kimi',
  'copilot',
  'gemini',
])

const FALLBACK_ACP_PRESET = Object.freeze({
  id: 'acp-fallback',
  name: 'ACP Agent',
  kind: 'acp',
  argv: undefined,
  isFallback: true,
})

const ROOT_STYLE = {
  height: 'auto',
  width: '100%',
  overflow: 'visible',
  background: 'transparent',
  color: 'var(--fleet-text)',
  display: 'flex',
  flexDirection: 'column',
}

const DIVIDER_STYLE = {
  height: 1,
  margin: '4px 4px 2px',
  background: 'var(--fleet-border)',
  flexShrink: 0,
}

const ROW_STYLE = {
  boxSizing: 'border-box',
  width: '100%',
  height: 34,
  minHeight: 34,
  padding: '0 8px',
  border: 0,
  borderRadius: 6,
  outline: 'none',
  background: 'transparent',
  color: 'var(--fleet-text)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  textAlign: 'left',
  fontFamily: 'inherit',
  fontSize: 13,
  fontWeight: 400,
  lineHeight: '18px',
}

const ROW_VALUE_STYLE = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  color: 'var(--fleet-text-2)',
  fontSize: 12,
  lineHeight: '16px',
  minWidth: 0,
  maxWidth: 168,
  flexShrink: 0,
}

const TAG_STYLE = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '1px 5px',
  borderRadius: 4,
  border: '1px solid var(--fleet-border)',
  background: 'var(--fleet-bg-subtle)',
  color: 'var(--fleet-text-2)',
  fontSize: 10,
  fontWeight: 500,
  lineHeight: '14px',
  whiteSpace: 'nowrap',
  flexShrink: 0,
}

const ERROR_BOX_STYLE = {
  margin: '4px 6px 2px',
  padding: '6px 8px',
  borderRadius: 6,
  border: '1px solid color-mix(in srgb, var(--fl-tone-blocked, #c62828) 38%, transparent)',
  background: 'color-mix(in srgb, var(--fl-tone-blocked, #c62828) 10%, var(--fl-bg-popover-solid, #fff))',
  color: 'var(--fl-tone-blocked, #c62828)',
  fontSize: 11,
  lineHeight: '15px',
  wordBreak: 'break-word',
}

const FALLBACK_MENU_STYLE = {
  marginTop: 4,
  padding: 4,
  borderRadius: 8,
  border: '1px solid var(--fleet-border)',
  background: 'var(--fl-bg-popover-solid, var(--fleet-bg))',
  display: 'flex',
  flexDirection: 'column',
  gap: 1,
}

export function resolvePresetGlyphKind(preset) {
  if (!preset || typeof preset !== 'object') return 'acp'
  const candidates = [preset.kind, preset.binary, preset.id, preset.name]
  for (const candidate of candidates) {
    const raw = String(candidate ?? '').trim().toLowerCase()
    if (!raw || raw === 'custom') continue
    if (KNOWN_PRESET_GLYPHS.has(raw)) return raw
    if (raw.includes('opencode') || raw.includes('open-code')) return 'opencode'
    if (raw.includes('gemini')) return 'gemini'
    if (raw === 'dsh' || raw.startsWith('dsh-') || raw.startsWith('dsh:') || raw.includes('deepseek')) return 'dsh'
    if (raw.includes('claude')) return 'claude'
    if (raw.includes('codex')) return 'codex'
    if (raw.includes('herdr')) return 'herdr'
    if (raw.includes('cursor')) return 'cursor'
    if (raw.includes('aider')) return 'aider'
    if (raw.includes('goose')) return 'goose'
    if (raw.includes('qwen')) return 'qwen'
    if (raw.includes('kimi')) return 'kimi'
    if (raw.includes('copilot')) return 'copilot'
    if (raw === 'pi' || raw.startsWith('pi-')) return 'pi'
  }
  return 'acp'
}

export function isRedundantDshAcpPreset(entry) {
  if (!entry || typeof entry !== 'object') return false
  const id = String(entry.id ?? '').trim().toLowerCase()
  const kind = String(entry.kind ?? '').trim().toLowerCase()
  const binary = String(entry.binary ?? '').trim().toLowerCase()
  if (id === 'dsh' || id.startsWith('dsh-') || kind === 'dsh' || binary === 'dsh') return true
  return resolvePresetGlyphKind(entry) === 'dsh'
}

export function normalizeInstalledAcpPresets(payload) {
  const rawPresets = Array.isArray(payload?.presets)
    ? payload.presets
    : Array.isArray(payload?.catalog)
      ? payload.catalog
      : Array.isArray(payload)
        ? payload
        : []
  const seen = new Set()
  const installed = []
  for (const entry of rawPresets) {
    if (!entry || typeof entry !== 'object') continue
    if (entry.available !== true && entry.installed !== true) continue
    if (isRedundantDshAcpPreset(entry)) continue
    const id = String(entry.id ?? entry.binary ?? entry.name ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const argv = Array.isArray(entry.argv)
      ? entry.argv.filter((part) => typeof part === 'string' && part.trim() !== '')
      : undefined
    installed.push({
      id,
      name: String(entry.name || id).trim(),
      kind: resolvePresetGlyphKind(entry),
      argv: argv && argv.length > 0 ? argv : undefined,
      launchMode: entry.launchMode || 'binary',
      isFallback: false,
    })
  }
  return installed.length > 0 ? installed : [FALLBACK_ACP_PRESET]
}

function formatCurrentEngineLabel({ isNativeDsh, activeBinding }) {
  if (isNativeDsh || !activeBinding) return 'DSH 原生'
  const kind = resolvePresetGlyphKind({
    kind: activeBinding.agentKind || activeBinding.pane?.agent?.kind,
    id: activeBinding.presetId || activeBinding.sessionId,
    name: activeBinding.title,
  })
  if (kind === 'claude') return 'Claude Code (ACP)'
  if (kind === 'codex') return 'Codex (ACP)'
  if (kind === 'opencode') return 'OpenCode (ACP)'
  return activeBinding.title ? `${activeBinding.title} (ACP)` : 'ACP 智能体'
}

function resolveBinarySpeedPair(speedOptions) {
  const fastOpt = speedOptions.find(
    (o) => /^(fast|turbo|quick|on|true|1)$/i.test(o.value) || /极速|fast|开启/i.test(o.label),
  ) || speedOptions[0]
  const standardOpt = speedOptions.find((o) => o.value !== fastOpt.value) || speedOptions[1]
  return { fastOpt, standardOpt }
}

function computeSubmenuPosition(anchorEl, itemCount) {
  const win = globalThis.window
  const vw = typeof win?.innerWidth === 'number' && win.innerWidth > 0 ? win.innerWidth : 1280
  const vh = typeof win?.innerHeight === 'number' && win.innerHeight > 0 ? win.innerHeight : 800
  const menuWidth = 236
  const estHeight = Math.min(420, Math.max(96, itemCount * 32 + 16))
  const rect = typeof anchorEl?.getBoundingClientRect === 'function' ? anchorEl.getBoundingClientRect() : null
  if (!rect || (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0)) {
    return null
  }
  let left = rect.right + 6
  if (left + menuWidth > vw - 8) {
    left = Math.max(8, rect.left - menuWidth - 6)
  }
  let top = rect.bottom - estHeight
  if (top < 8) top = Math.max(8, rect.top)
  if (top + estHeight > vh - 8) {
    top = Math.max(8, vh - estHeight - 8)
  }
  return { position: 'fixed', top: Math.round(top), left: Math.round(left), zIndex: 10000 }
}

function PortaledSubmenu({ open, items, selectedId, disabled, onSelect, onClose, anchorRef, portalRef, menuTestAttr }) {
  const [hoveredId, setHoveredId] = useState(null)

  useEffect(() => {
    const el = portalRef.current
    if (!el || !open) return undefined
    const stop = (ev) => {
      ev.preventDefault?.()
      ev.stopPropagation?.()
    }
    el.addEventListener('mousedown', stop)
    return () => el.removeEventListener('mousedown', stop)
  }, [open, portalRef])

  useEffect(() => {
    if (!open) return undefined
    const doc = globalThis.document
    if (!doc || typeof doc.addEventListener !== 'function') return undefined
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        onClose?.()
      }
    }
    const onDocMouseDown = (ev) => {
      const target = ev.target
      if (portalRef.current?.contains?.(target) || anchorRef?.current?.contains?.(target)) return
      onClose?.()
    }
    doc.addEventListener('keydown', onKeyDown)
    doc.addEventListener('mousedown', onDocMouseDown)
    return () => {
      doc.removeEventListener('keydown', onKeyDown)
      doc.removeEventListener('mousedown', onDocMouseDown)
    }
  }, [open, onClose, anchorRef, portalRef])

  if (!open) return null

  const doc = globalThis.document
  const canPortal = Boolean(doc && doc.body && typeof createPortal === 'function')
  const fixedPos = canPortal ? computeSubmenuPosition(anchorRef?.current, items.length) : null
  const containerStyle = canPortal
    ? {
        position: 'fixed',
        top: fixedPos?.top ?? 8,
        left: fixedPos?.left ?? 8,
        zIndex: 10000,
        minWidth: 224,
        maxWidth: 280,
        maxHeight: 'min(420px, calc(100vh - 16px))',
        overflowY: 'auto',
        padding: 4,
        borderRadius: 10,
        border: '1px solid var(--fleet-border)',
        background: 'var(--fl-bg-popover-solid, var(--fleet-bg))',
        color: 'var(--fleet-text)',
        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.18)',
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
        pointerEvents: 'auto',
      }
    : FALLBACK_MENU_STYLE

  const menuNode = (
    <div
      ref={portalRef}
      role="menu"
      data-fl-portal="true"
      data-fleet-submenu-portal={menuTestAttr}
      data-fleet-submenu={menuTestAttr}
      style={containerStyle}
      onMouseDown={(e) => {
        e.preventDefault?.()
        e.stopPropagation?.()
      }}
    >
      {items.map((entry) => {
        if (entry.type === 'separator') {
          return <div key={entry.id} role="separator" style={DIVIDER_STYLE} />
        }
        if (entry.type === 'label') {
          return (
            <div
              key={entry.id}
              style={{
                padding: '4px 8px 2px',
                fontSize: 11,
                fontWeight: 500,
                color: 'var(--fleet-text-3)',
                userSelect: 'none',
              }}
            >
              {entry.text}
            </div>
          )
        }
        const checked = selectedId === entry.id
        const itemDisabled = Boolean(disabled || entry.disabled)
        const isHovered = !itemDisabled && hoveredId === entry.id
        return (
          <button
            key={entry.id}
            type="button"
            role="menuitemradio"
            aria-checked={checked}
            disabled={itemDisabled}
            data-fleet-menu-item={entry.id}
            onMouseEnter={() => { if (!itemDisabled) setHoveredId(entry.id) }}
            onMouseLeave={() => setHoveredId((cur) => (cur === entry.id ? null : cur))}
            onMouseDown={(e) => {
        e.preventDefault?.()
        e.stopPropagation?.()
      }}
            onClick={() => onSelect?.(entry.id)}
            style={{
              ...ROW_STYLE,
              height: 30,
              minHeight: 30,
              background: isHovered ? 'var(--fleet-bg-hover)' : 'transparent',
              cursor: itemDisabled ? 'default' : 'pointer',
              opacity: itemDisabled ? 0.52 : 1,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
              {entry.icon && (
                <span style={{ width: 16, height: 16, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  {entry.icon}
                </span>
              )}
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                {entry.label}
              </span>
            </span>
            {checked && <IconCheck size={13} style={{ color: 'var(--fleet-accent)', flexShrink: 0 }} />}
          </button>
        )
      })}
    </div>
  )

  return canPortal ? createPortal(menuNode, doc.body) : menuNode
}

export function FleetModelEngineOptions({
  locked = false,
  dismiss,
  reportFailure,
  sessionId = '',
  cwd = '',
  isBridged = false,
  matched = null,
  onOpenedSession,
  onSelectNativeDsh,
  onSetAcpConfig,
  apiClient,
  spawnSession = spawnBridgedSession,
  switchEngine = switchBridgedSessionEngine,
}) {
  const visibleBinding = useFleetBinding(sessionId)
  const bridgePane = useBridgePane(sessionId)
  const bridgeDescriptor = useBridgeSessionDescriptor(sessionId)
  const activeBinding = matched ?? visibleBinding ?? (sessionId ? getBindingForSession(sessionId) : null) ?? bridgeDescriptor
  const isNativeDsh = !isBridged && !activeBinding && !bridgePane
  const isActiveAcp = Boolean(
    activeBinding
    && activeBinding.engine === 'acp'
    && activeBinding.bridgeState !== 'offline',
  )
  const rawRuntime = activeBinding?.pane?.runtime ?? bridgePane?.runtime ?? null
  const speedInfo = useMemo(
    () => (isActiveAcp ? extractSpeedOptions(rawRuntime) : { currentSpeed: '', currentSpeedLabel: '', speedConfigId: null, speedOptions: [] }),
    [isActiveAcp, rawRuntime],
  )
  const showSpeedRow = Boolean(isActiveAcp && speedInfo.speedOptions.length > 0)

  const [acpPresets, setAcpPresets] = useState([FALLBACK_ACP_PRESET])
  const [busyKey, setBusyKey] = useState(null)
  const [launchError, setLaunchError] = useState('')
  const [configBusyKey, setConfigBusyKey] = useState('')
  const [configError, setConfigError] = useState('')
  const [engineMenuOpen, setEngineMenuOpen] = useState(false)
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false)
  const [hoveredRow, setHoveredRow] = useState(null)
  const mountedRef = useRef(true)
  const engineAnchorRef = useRef(null)
  const enginePortalRef = useRef(null)
  const speedAnchorRef = useRef(null)
  const speedPortalRef = useRef(null)

  useEffect(() => {
    ensureFleetStyles()
    mountedRef.current = true
    let cancelled = false
    const client = apiClient ?? createFleetApiClient()
    const listAcp = client?.acp?.listAcp
    if (typeof listAcp !== 'function') {
      setAcpPresets([FALLBACK_ACP_PRESET])
      return () => {
        cancelled = true
        mountedRef.current = false
      }
    }
    Promise.resolve()
      .then(() => listAcp())
      .then((res) => {
        if (cancelled) return
        if (res && res.ok === false) {
          setAcpPresets([FALLBACK_ACP_PRESET])
          return
        }
        setAcpPresets(normalizeInstalledAcpPresets(res))
      })
      .catch(() => {
        if (!cancelled) setAcpPresets([FALLBACK_ACP_PRESET])
      })
    return () => {
      cancelled = true
      mountedRef.current = false
    }
  }, [apiClient])

  useEffect(() => {
    setConfigError('')
    setEngineMenuOpen(false)
    setSpeedMenuOpen(false)
    if (!isActiveAcp || !sessionId || rawRuntime) return
    const client = apiClient ?? createFleetApiClient()
    void fetchBridgedAcpRuntime(sessionId, { client })
  }, [isActiveAcp, sessionId, rawRuntime, apiClient])

  const busy = busyKey !== null || configBusyKey !== ''
  const disabled = Boolean(locked || busy)

  const currentEngineLabel = formatCurrentEngineLabel({ isNativeDsh, activeBinding })
  const activeEngineItemId = useMemo(() => {
    if (isNativeDsh || !activeBinding) return 'dsh'
    const kind = resolvePresetGlyphKind({
      kind: activeBinding.agentKind || activeBinding.pane?.agent?.kind,
      id: activeBinding.presetId || activeBinding.sessionId,
      name: activeBinding.title,
    })
    const hit = acpPresets.find((p) => p.id === activeBinding.presetId || p.kind === kind)
    return hit ? `acp:${hit.id}` : ''
  }, [isNativeDsh, activeBinding, acpPresets])

  const handleSelectDsh = () => {
    if (disabled) return
    setLaunchError('')
    setEngineMenuOpen(false)
    dismiss?.()
    if (!isNativeDsh && typeof onSelectNativeDsh === 'function') {
      onSelectNativeDsh(cwd)
    }
  }

  const handleSpeedChange = async (value) => {
    if (disabled || !sessionId || !value) return
    setConfigBusyKey(`speed:${value}`)
    setConfigError('')
    setSpeedMenuOpen(false)
    const payload = speedInfo.speedConfigId
      ? { configId: speedInfo.speedConfigId, value }
      : { speed: value }
    try {
      const client = apiClient ?? createFleetApiClient()
      const res = typeof onSetAcpConfig === 'function'
        ? await onSetAcpConfig(sessionId, payload)
        : await setBridgedAcpConfig(sessionId, payload, { client })
      if (!res || res.ok === false) {
        const msg = String(res?.message || res?.error?.message || res?.reason || '切换极速模式失败')
        if (mountedRef.current) setConfigError(msg)
        reportFailure?.(msg)
      }
    } catch (error) {
      const msg = String(error?.message || error || '切换极速模式失败')
      if (mountedRef.current) setConfigError(msg)
      reportFailure?.(msg)
    } finally {
      if (mountedRef.current) setConfigBusyKey('')
    }
  }

  const handleSpawn = async (rowKey, payload) => {
    if (disabled) return
    setBusyKey(rowKey)
    setLaunchError('')
    setEngineMenuOpen(false)
    try {
      const result = await spawnSession(payload)
      if (!result || result.ok === false || !result.sessionId) {
        const baseMessage = String(
          result?.message
          || result?.error?.message
          || result?.error
          || result?.reason
          || '启动运行引擎失败',
        )
        const detail = typeof result?.detail === 'string' && result.detail.trim() && !baseMessage.includes(result.detail.trim())
          ? ` (${result.detail.trim()})`
          : ''
        const fullMessage = `${baseMessage}${detail}`
        if (mountedRef.current) setLaunchError(fullMessage)
        reportFailure?.(fullMessage)
        return
      }
      dismiss?.()
      void onOpenedSession?.(result.sessionId, result)
    } catch (error) {
      const message = error && typeof error.message === 'string' && error.message
        ? error.message
        : String(error || '启动运行引擎失败')
      if (mountedRef.current) setLaunchError(message)
      reportFailure?.(message)
    } finally {
      if (mountedRef.current) setBusyKey(null)
    }
  }

  const handleHandoff = async (rowKey, preset) => {
    if (disabled || !preset) return
    setBusyKey(rowKey)
    setLaunchError('')
    setEngineMenuOpen(false)
    try {
      const payload = {
        sessionId,
        engine: 'acp',
        ...(preset.isFallback ? {} : { presetId: preset.id }),
        agentKind: preset.kind,
        ...(Array.isArray(preset.argv) && preset.argv.length > 0 ? { argv: preset.argv } : {}),
        cwd,
        mode: 'handoff',
      }
      const result = await switchEngine(payload)
      if (!result || result.ok === false) {
        const message = String(
          result?.message
          || result?.error?.message
          || result?.error
          || result?.reason
          || '续接上下文切换引擎失败',
        )
        if (mountedRef.current) setLaunchError(message)
        reportFailure?.(message)
        return
      }
      dismiss?.()
      if (result.sessionId) {
        void onOpenedSession?.(result.sessionId, result)
      }
    } catch (error) {
      const message = error && typeof error.message === 'string' && error.message
        ? error.message
        : String(error || '续接上下文切换引擎失败')
      if (mountedRef.current) setLaunchError(message)
      reportFailure?.(message)
    } finally {
      if (mountedRef.current) setBusyKey(null)
    }
  }

  const engineMenuItems = useMemo(() => {
    const items = [
      {
        id: 'dsh',
        label: 'DSH 原生',
        icon: <AgentGlyph kind="dsh" size={14} />,
      },
      { type: 'separator', id: 'sep-acp' },
      { type: 'label', id: 'lbl-acp', text: 'ACP 智能体' },
    ]
    const visiblePresets = acpPresets.filter((preset) => preset && !isRedundantDshAcpPreset(preset))
    for (const preset of visiblePresets) {
      items.push({
        id: `acp:${preset.id}`,
        label: preset.isFallback ? preset.name : (
          <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%' }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{preset.name}</span>
            <span style={TAG_STYLE}>已安装</span>
          </span>
        ),
        icon: <AgentGlyph kind={preset.kind || 'acp'} size={14} />,
      })
    }
    if (visiblePresets.length > 0) {
      items.push({ type: 'separator', id: 'sep-handoff' })
      items.push({ type: 'label', id: 'lbl-handoff', text: '续接当前上下文' })
      for (const preset of visiblePresets) {
        items.push({
          id: `handoff:${preset.id}`,
          label: preset.name,
          icon: <AgentGlyph kind={preset.kind || 'acp'} size={14} />,
        })
      }
    }
    items.push({ type: 'separator', id: 'sep-history' })
    items.push({
      id: 'import-history',
      label: '导入历史对话…',
      icon: <IconHistory size={14} />,
    })
    return items
  }, [acpPresets])

  const handleEngineMenuSelect = (id) => {
    if (disabled || !id) return
    if (id === 'import-history') {
      setEngineMenuOpen(false)
      dismiss?.()
      openAcpHistoryPicker({ workspacePath: cwd })
      return
    }
    if (id === 'dsh') {
      handleSelectDsh()
      return
    }
    if (id.startsWith('acp:')) {
      const presetId = id.slice(4)
      const preset = acpPresets.find((p) => p.id === presetId)
      if (!preset) return
      void handleSpawn(id, {
        engine: 'acp',
        ...(preset.isFallback ? {} : { presetId: preset.id }),
        ...(Array.isArray(preset.argv) && preset.argv.length > 0 ? { argv: preset.argv } : {}),
        cwd,
      })
      return
    }
    if (id.startsWith('handoff:')) {
      const presetId = id.slice(8)
      const preset = acpPresets.find((p) => p.id === presetId)
      if (!preset) return
      void handleHandoff(id, preset)
    }
  }

  const speedMenuItems = useMemo(
    () => speedInfo.speedOptions.map((opt) => ({ id: opt.value, label: opt.label })),
    [speedInfo.speedOptions],
  )

  const renderSpeedRow = () => {
    if (!showSpeedRow) return null
    if (speedInfo.speedOptions.length === 2) {
      const { fastOpt, standardOpt } = resolveBinarySpeedPair(speedInfo.speedOptions)
      const isFast = speedInfo.currentSpeed === fastOpt.value
      const switchFallback = (
        <button
          type="button"
          role="switch"
          aria-checked={isFast}
          aria-label="极速模式"
          disabled={disabled}
          data-fleet-speed-switch="true"
          onClick={() => void handleSpeedChange(isFast ? standardOpt.value : fastOpt.value)}
          style={{
            width: 30,
            height: 17,
            borderRadius: 999,
            border: 0,
            padding: 2,
            background: isFast ? 'var(--fleet-accent)' : 'var(--fleet-border)',
            cursor: disabled ? 'default' : 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: isFast ? 'flex-end' : 'flex-start',
            flexShrink: 0,
          }}
        >
          <span style={{ width: 13, height: 13, borderRadius: '50%', background: '#fff' }} />
        </button>
      )
      return (
        <div
          data-fleet-speed-row="binary"
          style={{
            ...ROW_STYLE,
            opacity: disabled ? 0.56 : 1,
          }}
        >
          <span>极速模式</span>
          <DshSwitch
            checked={isFast}
            disabled={disabled}
            label="极速模式"
            onChange={(nextChecked) => void handleSpeedChange(nextChecked ? fastOpt.value : standardOpt.value)}
            fallback={switchFallback}
          />
        </div>
      )
    }

    const speedAnchor = (
      <button
        ref={speedAnchorRef}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={speedMenuOpen}
        disabled={disabled}
        data-fleet-speed-row="menu"
        onMouseEnter={() => { if (!disabled) setHoveredRow('speed') }}
        onMouseLeave={() => setHoveredRow((cur) => (cur === 'speed' ? null : cur))}
        onClick={() => {
          if (disabled) return
          setEngineMenuOpen(false)
          setSpeedMenuOpen((v) => !v)
        }}
        style={{
          ...ROW_STYLE,
          background: !disabled && hoveredRow === 'speed' ? 'var(--fleet-bg-hover)' : 'transparent',
          opacity: disabled ? 0.52 : 1,
          cursor: disabled ? 'default' : 'pointer',
        }}
      >
        <span>极速模式</span>
        <span style={ROW_VALUE_STYLE}>
          {configBusyKey.startsWith('speed:') ? (
            <IconSpinner size={12} className="dsh-fleet-spin" style={{ color: 'var(--fleet-accent)' }} />
          ) : (
            <>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {speedInfo.currentSpeedLabel || speedInfo.currentSpeed || '标准'}
              </span>
              <IconChevronRight size={12} />
            </>
          )}
        </span>
      </button>
    )

    return (
      <div>
        {speedAnchor}
        <PortaledSubmenu
          open={speedMenuOpen}
          items={speedMenuItems}
          selectedId={speedInfo.currentSpeed}
          disabled={disabled}
          onSelect={(val) => void handleSpeedChange(val)}
          onClose={() => setSpeedMenuOpen(false)}
          anchorRef={speedAnchorRef}
          portalRef={speedPortalRef}
          menuTestAttr="speed"
        />
      </div>
    )
  }

  const engineAnchor = (
    <button
      ref={engineAnchorRef}
      type="button"
      role="menuitem"
      aria-haspopup="menu"
      aria-expanded={engineMenuOpen}
      disabled={disabled}
      data-fleet-engine-trigger="true"
      onMouseEnter={() => { if (!disabled) setHoveredRow('engine') }}
      onMouseLeave={() => setHoveredRow((cur) => (cur === 'engine' ? null : cur))}
      onClick={() => {
        if (disabled) return
        setSpeedMenuOpen(false)
        setEngineMenuOpen((v) => !v)
      }}
      style={{
        ...ROW_STYLE,
        background: !disabled && hoveredRow === 'engine' ? 'var(--fleet-bg-hover)' : 'transparent',
        opacity: disabled ? 0.52 : 1,
        cursor: disabled ? 'default' : 'pointer',
      }}
    >
      <span>运行引擎</span>
      <span style={ROW_VALUE_STYLE}>
        {busyKey ? (
          <IconSpinner size={12} className="dsh-fleet-spin" style={{ color: 'var(--fleet-accent)' }} />
        ) : (
          <>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {currentEngineLabel}
            </span>
            <IconChevronRight size={12} />
          </>
        )}
      </span>
    </button>
  )

  return (
    <div
      className="dsh-fleet-root"
      data-fleet-model-engine-options="true"
      style={ROOT_STYLE}
    >
      <div role="separator" style={DIVIDER_STYLE} />
      {renderSpeedRow()}
      <div>
        {engineAnchor}
        <PortaledSubmenu
          open={engineMenuOpen}
          items={engineMenuItems}
          selectedId={activeEngineItemId}
          disabled={disabled}
          onSelect={handleEngineMenuSelect}
          onClose={() => setEngineMenuOpen(false)}
          anchorRef={engineAnchorRef}
          portalRef={enginePortalRef}
          menuTestAttr="engine"
        />
      </div>
      {(configError || launchError) && (
        <div
          role="alert"
          data-fleet-engine-error="true"
          style={ERROR_BOX_STYLE}
        >
          {configError || launchError}
        </div>
      )}
    </div>
  )
}
