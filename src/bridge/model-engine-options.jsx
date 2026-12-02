import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createFleetApiClient } from '../sdk/fleet-api-client.js'
import { AgentGlyph, IconCheck, IconSpinner } from '../ui/primitives/icons.jsx'
import { ensureFleetStyles } from '../ui/styles/index.js'
import {
  extractRuntimeOptions,
  fetchBridgedAcpRuntime,
  getBindingForSession,
  spawnBridgedSession,
  useBridgePane,
  useBridgeSessionDescriptor,
  useFleetBinding,
} from './fleet-bridge-store.js'
import { setBridgedAcpConfig } from './fleet-bridge-store.js'

const SPEED_LABEL_MAP = Object.freeze({
  fast: '极速',
  standard: '标准',
  normal: '标准',
  default: '标准',
  thorough: '深度',
  deep: '深度',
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

export const HERDR_AGENT_STORAGE_KEY = 'dsh-fleet:herdr-agent-kind'
export const HERDR_QUICK_AGENTS = Object.freeze([
  Object.freeze({ kind: 'claude', label: 'Claude' }),
  Object.freeze({ kind: 'codex', label: 'Codex' }),
  Object.freeze({ kind: 'agy', label: 'AGY' }),
])
const VALID_HERDR_AGENTS = new Set(['claude', 'codex', 'agy'])

function readStoredHerdrAgent() {
  try {
    const raw = globalThis.localStorage?.getItem?.(HERDR_AGENT_STORAGE_KEY)
    const clean = String(raw ?? '').trim().toLowerCase()
    return VALID_HERDR_AGENTS.has(clean) ? clean : ''
  } catch {
    return ''
  }
}

function writeStoredHerdrAgent(kind) {
  try {
    if (VALID_HERDR_AGENTS.has(kind)) {
      globalThis.localStorage?.setItem?.(HERDR_AGENT_STORAGE_KEY, kind)
    }
  } catch { /* localStorage is optional */ }
}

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

const SECTION_TITLE_STYLE = {
  padding: '4px 8px 2px',
  fontSize: 11,
  fontWeight: 500,
  lineHeight: '16px',
  letterSpacing: '0.02em',
  color: 'var(--fleet-text-3)',
  userSelect: 'none',
}

const LIST_STYLE = {
  display: 'flex',
  flexDirection: 'column',
  gap: 1,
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

function groupModelOptions(options, query) {
  const q = String(query ?? '').trim().toLowerCase()
  const filtered = q
    ? options.filter((opt) => (
      opt.label.toLowerCase().includes(q)
      || opt.value.toLowerCase().includes(q)
      || String(opt.group || '').toLowerCase().includes(q)
    ))
    : options
  const groups = []
  const byName = new Map()
  for (const opt of filtered) {
    const key = String(opt.group || '')
    let bucket = byName.get(key)
    if (!bucket) {
      bucket = { group: key, items: [] }
      byName.set(key, bucket)
      groups.push(bucket)
    }
    bucket.items.push(opt)
  }
  return { filteredCount: filtered.length, groups }
}

function EngineMenuRow({
  rowKey,
  role = 'menuitem',
  checked,
  glyphKind,
  label,
  subtitle,
  tag,
  busy = false,
  disabled = false,
  highlighted = false,
  onHighlight,
  onClick,
  dataEngine,
  dataPreset,
}) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={role === 'menuitemradio' ? Boolean(checked) : undefined}
      aria-busy={busy || undefined}
      disabled={disabled}
      data-fleet-engine={dataEngine}
      data-fleet-preset={dataPreset || undefined}
      onMouseEnter={() => { if (!disabled) onHighlight?.(rowKey) }}
      onMouseLeave={() => { onHighlight?.((cur) => (cur === rowKey ? null : cur)) }}
      onFocus={() => { if (!disabled) onHighlight?.(rowKey) }}
      onBlur={() => { onHighlight?.((cur) => (cur === rowKey ? null : cur)) }}
      onClick={onClick}
      style={{
        boxSizing: 'border-box',
        width: '100%',
        minHeight: 34,
        padding: subtitle ? '5px 8px' : '0 8px',
        border: 0,
        borderRadius: 6,
        outline: 'none',
        background: !disabled && highlighted ? 'var(--fleet-bg-hover)' : 'transparent',
        color: disabled ? 'var(--fleet-text-3)' : 'var(--fleet-text)',
        opacity: disabled ? 0.52 : 1,
        cursor: disabled ? 'default' : 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        textAlign: 'left',
        fontFamily: 'inherit',
        fontSize: 13,
        lineHeight: '18px',
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
        <span style={{ width: 16, height: 16, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <AgentGlyph kind={glyphKind} size={14} />
        </span>
        <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1, gap: 1 }}>
          <span style={{ fontSize: 13, fontWeight: 400, lineHeight: '18px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {label}
          </span>
          {subtitle && (
            <span style={{ fontSize: 11, lineHeight: '15px', color: 'var(--fleet-text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {subtitle}
            </span>
          )}
        </span>
      </span>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        {busy ? (
          <IconSpinner size={12} className="dsh-fleet-spin" style={{ color: 'var(--fleet-accent)' }} />
        ) : tag ? (
          <span style={TAG_STYLE}>{tag}</span>
        ) : checked ? (
          <span
            data-fleet-engine-check="true"
            style={{ width: 14, height: 14, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'var(--fleet-accent)' }}
          >
            <IconCheck size={14} />
          </span>
        ) : null}
      </span>
    </button>
  )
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
  const runtimeOpts = useMemo(
    () => (isActiveAcp ? extractRuntimeOptions(rawRuntime) : null),
    [isActiveAcp, rawRuntime],
  )
  const speedInfo = useMemo(
    () => (isActiveAcp ? extractSpeedOptions(rawRuntime) : { currentSpeed: '', currentSpeedLabel: '', speedConfigId: null, speedOptions: [] }),
    [isActiveAcp, rawRuntime],
  )
  const showAcpRuntimeSection = Boolean(
    isActiveAcp
    && runtimeOpts
    && (
      runtimeOpts.modelOptions.length > 0
      || runtimeOpts.modeOptions.length > 0
      || runtimeOpts.thoughtLevelOptions?.length > 0
      || speedInfo.speedOptions.length > 0
    ),
  )

  const [acpPresets, setAcpPresets] = useState([FALLBACK_ACP_PRESET])
  const [busyKey, setBusyKey] = useState(null)
  const [launchError, setLaunchError] = useState('')
  const [configBusyKey, setConfigBusyKey] = useState('')
  const [configError, setConfigError] = useState('')
  const [modelQuery, setModelQuery] = useState('')
  const [highlightedKey, setHighlightedKey] = useState(null)
  const [selectedHerdrAgent, setSelectedHerdrAgent] = useState(() => readStoredHerdrAgent())
  const mountedRef = useRef(true)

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
    setModelQuery('')
    if (!isActiveAcp || !sessionId || showAcpRuntimeSection) return
    const client = apiClient ?? createFleetApiClient()
    void fetchBridgedAcpRuntime(sessionId, { client })
  }, [isActiveAcp, sessionId, showAcpRuntimeSection, apiClient])

  const busy = busyKey !== null || configBusyKey !== ''
  const disabled = Boolean(locked || busy)

  const groupedModels = useMemo(
    () => (runtimeOpts ? groupModelOptions(runtimeOpts.modelOptions, modelQuery) : { filteredCount: 0, groups: [] }),
    [runtimeOpts, modelQuery],
  )

  const handleSelectDsh = () => {
    if (disabled) return
    setLaunchError('')
    dismiss?.()
    if (!isNativeDsh && typeof onSelectNativeDsh === 'function') {
      onSelectNativeDsh(cwd)
    }
  }

  const handleSelectHerdrChip = (event, kind) => {
    event?.stopPropagation?.()
    event?.preventDefault?.()
    if (disabled || !VALID_HERDR_AGENTS.has(kind)) return
    setSelectedHerdrAgent(kind)
    writeStoredHerdrAgent(kind)
    void handleSpawn(`herdr:${kind}`, { engine: 'herdr', agentKind: kind, cwd })
  }

  const handleAcpConfigChange = async (kind, value) => {
    if (disabled || !sessionId || !value) return
    const key = `${kind}:${value}`
    setConfigBusyKey(key)
    setConfigError('')
    const payload = kind === 'mode'
      ? (runtimeOpts?.modeConfigId ? { configId: runtimeOpts.modeConfigId, value } : { modeId: value })
      : kind === 'speed'
        ? { speed: value }
        : kind === 'thought'
          ? (runtimeOpts?.thoughtLevelConfigId ? { configId: runtimeOpts.thoughtLevelConfigId, value } : { thoughtLevel: value })
          : (runtimeOpts?.modelConfigId ? { configId: runtimeOpts.modelConfigId, value } : { modelId: value })
    try {
      const client = apiClient ?? createFleetApiClient()
      const res = typeof onSetAcpConfig === 'function'
        ? await onSetAcpConfig(sessionId, payload)
        : await setBridgedAcpConfig(sessionId, payload, { client })
      if (!res || res.ok === false) {
        const msg = String(res?.message || res?.error?.message || res?.reason || '切换 ACP 运行配置失败')
        if (mountedRef.current) setConfigError(msg)
        reportFailure?.(msg)
        return
      }
      if (kind === 'model') {
        dismiss?.()
      }
    } catch (error) {
      const msg = String(error?.message || error || '切换 ACP 运行配置失败')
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

  return (
    <div
      className="dsh-fleet-root"
      data-fleet-model-engine-options="true"
      style={ROOT_STYLE}
    >
      {showAcpRuntimeSection && (
        <div data-fleet-acp-runtime-section="true" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div role="separator" style={DIVIDER_STYLE} />
          <div style={SECTION_TITLE_STYLE}>当前 ACP 运行配置</div>
          {runtimeOpts.modeOptions.length > 0 && (
            <div
              data-fleet-acp-modes="true"
              role="group"
              aria-label="ACP 运行模式"
              style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, padding: '2px 8px 4px' }}
            >
              {runtimeOpts.modeOptions.map((opt) => {
                const isActive = opt.value === runtimeOpts.currentModeId
                const itemBusy = configBusyKey === `mode:${opt.value}`
                return (
                  <button
                    key={opt.value}
                    type="button"
                    data-fleet-acp-mode={opt.value}
                    aria-pressed={isActive}
                    disabled={disabled}
                    className={'fl-br-p' + (isActive ? ' is-active' : '')}
                    onClick={() => void handleAcpConfigChange('mode', opt.value)}
                  >
                    {itemBusy && <IconSpinner size={10} className="dsh-fleet-spin" />}
                    <span>{opt.label}</span>
                  </button>
                )
              })}
            </div>
          )}
          {speedInfo.speedOptions.length > 0 && (
            <div
              role="group"
              aria-label="ACP 速度模式"
              data-fleet-acp-speeds="true"
              style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, padding: '2px 8px 4px' }}
            >
              <span style={{ fontSize: 11, color: 'var(--fleet-text-3)', marginRight: 2 }}>速度</span>
              {speedInfo.speedOptions.map((opt) => {
                const isActive = opt.value === speedInfo.currentSpeed
                const itemBusy = configBusyKey === `speed:${opt.value}`
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isActive}
                    data-fleet-acp-speed={opt.value}
                    disabled={disabled}
                    className={'fl-br-p' + (isActive ? ' is-active' : '')}
                    onClick={() => void handleAcpConfigChange('speed', opt.value)}
                  >
                    {itemBusy && <IconSpinner size={10} className="dsh-fleet-spin" />}
                    <span>{opt.label}</span>
                  </button>
                )
              })}
            </div>
          )}
          {runtimeOpts.thoughtLevelOptions?.length > 0 && (
            <div
              role="group"
              aria-label="ACP 推理强度"
              data-fleet-acp-thought-levels="true"
              style={{ display: 'flex', flexWrap: 'wrap', gap: 4, padding: '2px 6px 4px' }}
            >
              {runtimeOpts.thoughtLevelOptions.map((opt) => {
                const isActive = opt.value === runtimeOpts.currentThoughtLevel
                const itemBusy = configBusyKey === `thought:${opt.value}`
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isActive}
                    data-fleet-acp-thought={opt.value}
                    disabled={disabled}
                    className={'fl-br-p' + (isActive ? ' is-active' : '')}
                    onClick={() => void handleAcpConfigChange('thought', opt.value)}
                  >
                    {itemBusy && <IconSpinner size={10} className="dsh-fleet-spin" />}
                    <span>{opt.label}</span>
                  </button>
                )
              })}
            </div>
          )}
          {runtimeOpts.modelOptions.length > 0 && (
            <div data-fleet-acp-models="true" style={{ display: 'flex', flexDirection: 'column', gap: 3, padding: '0 4px 2px' }}>
              {runtimeOpts.modelOptions.length > 6 && (
                <input
                  type="text"
                  className="fl-br-q"
                  aria-label="筛选 ACP 模型"
                  placeholder="筛选模型…"
                  value={modelQuery}
                  disabled={disabled}
                  onMouseDown={(e) => e.stopPropagation()}
                  onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation() }}
                  onChange={(e) => setModelQuery(e.target.value)}
                />
              )}
              <div style={{ maxHeight: 200, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1 }}>
                {groupedModels.filteredCount === 0 ? (
                  <div style={{ padding: '6px 8px', fontSize: 11, color: 'var(--fleet-text-3)' }}>无匹配模型</div>
                ) : groupedModels.groups.map((bucket) => (
                  <div key={bucket.group || '__ungrouped'} style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    {bucket.group && (
                      <div style={{ padding: '4px 8px 1px', fontSize: 10.5, fontWeight: 600, color: 'var(--fleet-text-3)' }}>
                        {bucket.group}
                      </div>
                    )}
                    {bucket.items.map((opt) => {
                      const isActive = opt.value === runtimeOpts.currentModelId
                      const itemBusy = configBusyKey === `model:${opt.value}`
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isActive}
                          data-fleet-acp-model={opt.value}
                          disabled={disabled}
                          className={'fl-br-r' + (isActive ? ' is-active' : '')}
                          onClick={() => void handleAcpConfigChange('model', opt.value)}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                            {opt.label}
                          </span>
                          {itemBusy ? (
                            <IconSpinner size={11} className="dsh-fleet-spin" style={{ color: 'var(--fleet-accent)' }} />
                          ) : isActive ? (
                            <IconCheck size={13} style={{ color: 'var(--fleet-accent)', flexShrink: 0 }} />
                          ) : null}
                        </button>
                      )
                    })}
                  </div>
                ))}
              </div>
            </div>
          )}
          {configError && (
            <div role="alert" data-fleet-acp-config-error="true" style={ERROR_BOX_STYLE}>
              {configError}
            </div>
          )}
        </div>
      )}

      <div role="separator" style={DIVIDER_STYLE} />
      <div style={SECTION_TITLE_STYLE}>切换 / 新开运行引擎</div>
      <div role="group" aria-label="运行引擎" style={LIST_STYLE}>
        <EngineMenuRow
          rowKey="dsh"
          role="menuitemradio"
          checked={isNativeDsh}
          glyphKind="dsh"
          label="DSH 原生"
          subtitle={!isNativeDsh && typeof onSelectNativeDsh === 'function' ? '同工作区新建原生对话' : undefined}
          disabled={disabled}
          highlighted={highlightedKey === 'dsh'}
          onHighlight={setHighlightedKey}
          dataEngine="dsh"
          onClick={handleSelectDsh}
        />
        {acpPresets.map((preset) => {
          const rowKey = `acp:${preset.id}`
          const spawnPayload = {
            engine: 'acp',
            ...(preset.isFallback ? {} : { presetId: preset.id }),
            ...(Array.isArray(preset.argv) && preset.argv.length > 0 ? { argv: preset.argv } : {}),
            cwd,
          }
          return (
            <EngineMenuRow
              key={rowKey}
              rowKey={rowKey}
              role="menuitem"
              glyphKind={preset.kind || 'acp'}
              label={preset.name}
              tag={preset.isFallback ? null : '已安装'}
              busy={busyKey === rowKey}
              disabled={disabled}
              highlighted={highlightedKey === rowKey}
              onHighlight={setHighlightedKey}
              dataEngine="acp"
              dataPreset={preset.isFallback ? '' : preset.id}
              onClick={() => void handleSpawn(rowKey, spawnPayload)}
            />
          )
        })}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <EngineMenuRow
            rowKey="herdr"
            role="menuitem"
            glyphKind="herdr"
            label="Herdr 新开 Pane"
            subtitle="当前工作区新建交互终端/Agent"
            tag={selectedHerdrAgent ? (HERDR_QUICK_AGENTS.find((a) => a.kind === selectedHerdrAgent)?.label || selectedHerdrAgent) : null}
            busy={busyKey === 'herdr'}
            disabled={disabled}
            highlighted={highlightedKey === 'herdr'}
            onHighlight={setHighlightedKey}
            dataEngine="herdr"
            onClick={() => void handleSpawn('herdr', {
              engine: 'herdr',
              ...(selectedHerdrAgent ? { agentKind: selectedHerdrAgent } : {}),
              cwd,
            })}
          />
          <div
            data-fleet-herdr-chips="true"
            role="group"
            aria-label="Herdr Agent 快捷启动"
            style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '0 8px 4px 32px', flexWrap: 'wrap' }}
          >
            {HERDR_QUICK_AGENTS.map((agent) => {
              const isSelected = selectedHerdrAgent === agent.kind
              const chipBusy = busyKey === `herdr:${agent.kind}`
              return (
                <span
                  key={agent.kind}
                  role="button"
                  tabIndex={disabled ? -1 : 0}
                  aria-disabled={disabled || undefined}
                  aria-pressed={isSelected}
                  data-fleet-herdr-agent={agent.kind}
                  className={'fl-hc' + (isSelected ? ' is-active' : '')}
                  onClick={(event) => handleSelectHerdrChip(event, agent.kind)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') handleSelectHerdrChip(event, agent.kind)
                  }}
                >
                  {chipBusy
                    ? <IconSpinner size={10} className="dsh-fleet-spin" />
                    : <AgentGlyph kind={agent.kind} size={11} />}
                  <span>{agent.label}</span>
                </span>
              )
            })}
          </div>
        </div>
        {launchError && (
          <div
            role="alert"
            data-fleet-engine-error="true"
            style={ERROR_BOX_STYLE}
          >
            {launchError}
          </div>
        )}
      </div>
    </div>
  )
}
