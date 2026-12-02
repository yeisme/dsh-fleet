/**
 * Pure mode, permission, approval, and provider-route mapping helpers
 * bridging DSH native session semantics with ACP & Herdr runtimes.
 */

export const FLEET_LLM_PROVIDERS = Object.freeze([
  'acp-claude',
  'acp-codex',
  'acp-opencode',
  'acp-dsh',
  'acp-custom',
  'fleet-herdr',
])

const PROVIDER_SET = new Set(FLEET_LLM_PROVIDERS)

const PROVIDER_DISPLAY_NAMES = Object.freeze({
  'acp-claude': 'Claude Code (ACP)',
  'acp-codex': 'Codex (ACP)',
  'acp-opencode': 'OpenCode (ACP)',
  'acp-dsh': 'DSH (ACP)',
  'acp-custom': 'ACP Agent',
  'fleet-herdr': 'Herdr Agents',
})

function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function normalizeModeList(availableModes) {
  const raw = Array.isArray(availableModes)
    ? availableModes
    : (availableModes && typeof availableModes === 'object' && Array.isArray(availableModes.availableModes)
      ? availableModes.availableModes
      : [])
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (typeof item === 'string') {
      const value = text(item)
      if (!value || seen.has(value.toLowerCase())) continue
      seen.add(value.toLowerCase())
      out.push({ value, label: value })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const value = text(item.value ?? item.id ?? item.modeId)
    if (!value || seen.has(value.toLowerCase())) continue
    seen.add(value.toLowerCase())
    out.push({ value, label: text(item.label ?? item.name, value) })
  }
  return out
}

function matchModeCandidate(modes, candidates) {
  if (!Array.isArray(modes) || modes.length === 0) return null
  for (const candidate of candidates) {
    const needle = String(candidate).toLowerCase()
    const exact = modes.find((m) => m.value.toLowerCase() === needle || m.label.toLowerCase() === needle)
    if (exact) return exact.value
  }
  for (const candidate of candidates) {
    const needle = String(candidate).toLowerCase()
    const partial = modes.find((m) => m.value.toLowerCase().includes(needle) || m.label.toLowerCase().includes(needle))
    if (partial) return partial.value
  }
  return null
}

/**
 * Resolve the DSH LLM provider route for a bridged Fleet session.
 *
 * @param {object} [input]
 * @returns {'acp-claude' | 'acp-codex' | 'acp-opencode' | 'acp-dsh' | 'acp-custom' | 'fleet-herdr'}
 */
export function resolveFleetProviderRoute(input = {}) {
  const explicit = text(input?.provider)
  if (PROVIDER_SET.has(explicit)) return explicit

  const runtime = text(input?.runtime ?? input?.engine).toLowerCase()
  if (runtime === 'herdr') return 'fleet-herdr'

  const hints = [
    input?.presetId,
    input?.agentKind,
    input?.kind,
    input?.command,
    Array.isArray(input?.argv) ? input.argv[0] : '',
    input?.paneId,
    input?.sessionId,
    input?.title,
  ]
    .filter((v) => typeof v === 'string' && v.trim() !== '')
    .join(' ')
    .toLowerCase()

  if (hints.includes('claude')) return 'acp-claude'
  if (hints.includes('codex')) return 'acp-codex'
  if (hints.includes('opencode')) return 'acp-opencode'
  if (hints.includes('dsh') || hints.includes('deepseek')) return 'acp-dsh'
  if (runtime === 'acp' || hints.includes('acp')) return 'acp-custom'
  return 'fleet-herdr'
}

/**
 * Human-readable display metadata for one Fleet bridge provider route.
 *
 * @param {string} provider
 * @returns {{ id: string, name: string }}
 */
export function fleetProviderDisplayInfo(provider) {
  const id = text(provider, 'fleet-herdr')
  return {
    id,
    name: PROVIDER_DISPLAY_NAMES[id] ?? id,
  }
}

/**
 * Resolve the initial/default model selection for a bridged binding.
 *
 * @param {object} [binding]
 * @param {object} [runtimeMeta]
 * @returns {{ provider: string, model: string }}
 */
export function resolveDefaultModelForBinding(binding = {}, runtimeMeta = null) {
  const provider = resolveFleetProviderRoute(binding)
  const runtimeModel = text(
    runtimeMeta?.currentModelId
    ?? runtimeMeta?.model
    ?? binding?.currentModelId
    ?? binding?.model,
  )
  if (runtimeModel) {
    return { provider, model: runtimeModel }
  }
  if (provider === 'fleet-herdr') {
    const kind = text(binding?.agentKind ?? binding?.kind, 'agent').toLowerCase()
    const normalizedKind = kind === 'herdr' ? 'agent' : kind
    return { provider, model: `herdr/${normalizedKind}` }
  }
  if (provider === 'acp-claude') {
    return { provider, model: 'claude/default' }
  }
  if (provider === 'acp-codex') {
    return { provider, model: 'codex/default' }
  }
  if (provider === 'acp-opencode') {
    return { provider, model: 'opencode/default' }
  }
  if (provider === 'acp-dsh') {
    return { provider, model: 'dsh-acp/default' }
  }
  return { provider, model: 'acp/default' }
}

/**
 * Map DSH `plan/mode` `{ active: boolean }` to the target ACP modeId.
 *
 * @param {{ active: boolean, providerRoute?: string, availableModes?: unknown, currentModeId?: string }} input
 * @returns {string | null}
 */
export function dshPlanToAcpMode({ active, providerRoute = '', availableModes = null, currentModeId = null } = {}) {
  if (typeof active !== 'boolean') return null
  const modes = normalizeModeList(availableModes)
  const route = text(providerRoute).toLowerCase()

  if (active) {
    if (route === 'acp-codex') {
      return matchModeCandidate(modes, ['plan', 'read-only', 'readonly']) ?? 'read-only'
    }
    const matched = matchModeCandidate(modes, ['plan', 'planning', 'architect'])
    if (matched) return matched
    return 'plan'
  }

  // Exiting plan mode: choose the execution/build/default mode for this provider.
  const current = text(currentModeId).toLowerCase()
  if (current && !/\bplan\b/i.test(current) && current !== 'read-only' && modes.some((m) => m.value.toLowerCase() === current)) {
    return modes.find((m) => m.value.toLowerCase() === current).value
  }

  if (route === 'acp-claude') {
    return matchModeCandidate(modes, ['default', 'acceptEdits', 'accept-edits', 'code', 'build']) ?? 'default'
  }
  if (route === 'acp-codex') {
    return matchModeCandidate(modes, ['auto', 'workspace-write', 'default', 'on-request']) ?? 'auto'
  }
  if (route === 'acp-opencode') {
    return matchModeCandidate(modes, ['build', 'code', 'default', 'agent']) ?? 'build'
  }
  if (route === 'acp-dsh') {
    return matchModeCandidate(modes, ['default', 'build', 'code', 'agent']) ?? 'default'
  }
  return matchModeCandidate(modes, ['build', 'default', 'code', 'agent']) ?? 'default'
}

/**
 * Map an ACP modeId / modeLabel back to DSH `plan/mode` state.
 *
 * @param {{ modeId?: string | null, modeLabel?: string | null }} [input]
 * @returns {{ active: boolean } | null}
 */
export function acpModeToDshPlan({ modeId = null, modeLabel = null } = {}) {
  const raw = text(modeId) || text(modeLabel)
  if (!raw) return null
  const normalized = raw.toLowerCase()
  const active = /(?:^|[^a-z])plan(?:ning)?(?:$|[^a-z])/i.test(normalized)
  return { active }
}

/**
 * Map DSH `permission/preset` (`read-only`, `workspace-write`, `danger-full-access`, `auto`)
 * to the corresponding ACP modeId.
 *
 * @param {{ preset: string, providerRoute?: string, availableModes?: unknown }} input
 * @returns {string | null}
 */
export function dshPermissionToAcpMode({ preset, providerRoute = '', availableModes = null } = {}) {
  const key = text(preset).toLowerCase()
  if (!key || key === 'custom') return null
  const modes = normalizeModeList(availableModes)
  const route = text(providerRoute).toLowerCase()

  if (route === 'acp-claude') {
    if (key === 'danger-full-access') {
      return matchModeCandidate(modes, ['bypassPermissions', 'bypass-permissions', 'dontAsk', 'dont-ask', 'danger-full-access', 'full-access']) ?? 'bypassPermissions'
    }
    if (key === 'auto') {
      return matchModeCandidate(modes, ['acceptEdits', 'accept-edits', 'autoEdit', 'auto']) ?? 'acceptEdits'
    }
    if (key === 'read-only') {
      return matchModeCandidate(modes, ['plan', 'read-only', 'readonly']) ?? 'plan'
    }
    return matchModeCandidate(modes, ['default', 'workspace-write', 'ask']) ?? 'default'
  }

  if (route === 'acp-codex') {
    if (key === 'danger-full-access') {
      return matchModeCandidate(modes, ['full-access', 'danger-full-access', 'full access', 'never', 'bypass']) ?? 'full-access'
    }
    if (key === 'auto') {
      return matchModeCandidate(modes, ['auto-review', 'auto review', 'auto', 'on-request', 'default']) ?? 'auto'
    }
    if (key === 'read-only') {
      return matchModeCandidate(modes, ['read-only', 'read only', 'readonly', 'plan']) ?? 'read-only'
    }
    return matchModeCandidate(modes, ['workspace-access', 'workspace access', 'workspace-write', 'auto', 'default']) ?? 'workspace-write'
  }

  if (route === 'acp-opencode') {
    if (key === 'read-only') {
      return matchModeCandidate(modes, ['plan', 'read-only']) ?? 'plan'
    }
    return matchModeCandidate(modes, ['build', 'default', 'code']) ?? 'build'
  }

  // Generic / acp-dsh / acp-custom
  if (key === 'danger-full-access') {
    return matchModeCandidate(modes, ['danger-full-access', 'full-access', 'bypassPermissions', 'bypass', 'yolo', 'build', 'default'])
      ?? (route === 'acp-dsh' ? 'danger-full-access' : 'default')
  }
  if (key === 'auto') {
    return matchModeCandidate(modes, ['auto', 'acceptEdits', 'autoEdit', 'auto_edit', 'default'])
      ?? (route === 'acp-dsh' ? 'auto' : 'default')
  }
  if (key === 'read-only') {
    return matchModeCandidate(modes, ['read-only', 'plan', 'readonly']) ?? 'plan'
  }
  return matchModeCandidate(modes, ['workspace-write', 'default', 'build'])
    ?? (route === 'acp-dsh' ? 'workspace-write' : 'default')
}

/**
 * Map an ACP modeId / modeLabel back to DSH permission preset and optional plan flag.
 *
 * @param {{ modeId?: string | null, modeLabel?: string | null, providerRoute?: string, availablePresets?: readonly string[] }} [input]
 * @returns {{ preset: string | null, planActive: boolean } | null}
 */
export function acpModeToDshPermission({
  modeId = null,
  modeLabel = null,
  availablePresets = null,
} = {}) {
  const candidates = [text(modeId), text(modeLabel)].filter(Boolean)
  if (candidates.length === 0) return null
  const presetSet = Array.isArray(availablePresets) && availablePresets.length > 0
    ? new Set(availablePresets.map((p) => String(p).toLowerCase()))
    : null
  const pickPreset = (preferred, fallback = 'workspace-write') => {
    if (!presetSet) return preferred
    if (presetSet.has(preferred)) return preferred
    if (fallback && presetSet.has(fallback)) return fallback
    return null
  }

  for (const raw of candidates) {
    const normalized = raw.toLowerCase().replace(/[\s_]+/g, '-')
    if (/(?:^|-)plan(?:ning)?(?:$|-)/.test(normalized)) {
      return { preset: null, planActive: true }
    }
    if (
      normalized === 'yolo'
      || normalized === 'dontask'
      || normalized === 'dont-ask'
      || normalized === 'bypasspermissions'
      || normalized === 'bypass-permissions'
      || normalized.includes('danger-full-access')
      || normalized.includes('full-access')
      || normalized.includes('bypass')
    ) {
      return { preset: pickPreset('danger-full-access', 'workspace-write'), planActive: false }
    }
    if (
      normalized === 'acceptedits'
      || normalized === 'accept-edits'
      || normalized === 'autoedit'
      || normalized === 'auto-edit'
      || normalized === 'auto-review'
      || normalized === 'auto'
      || normalized === 'on-request'
    ) {
      return { preset: pickPreset('auto', 'workspace-write'), planActive: false }
    }
    if (normalized === 'read-only' || normalized === 'readonly') {
      return { preset: pickPreset('read-only', 'workspace-write'), planActive: false }
    }
    if (
      normalized === 'default'
      || normalized === 'build'
      || normalized === 'code'
      || normalized === 'workspace-access'
      || normalized === 'workspace-write'
      || normalized === 'ask'
    ) {
      return { preset: pickPreset('workspace-write', null), planActive: false }
    }
  }
  return { preset: null, planActive: false }
}

/**
 * Map a DSH `ApprovalOutcome` to an ACP `respondPermission` decision payload.
 * Fails closed on `'unavailable'`.
 *
 * @param {'allowed-once' | 'rejected' | 'cancelled' | 'unavailable' | string} outcome
 * @returns {{ decision: 'allow_once' | 'reject_once' | 'cancelled' }}
 */
export function dshApprovalOutcomeToAcpDecision(outcome) {
  const key = text(outcome).toLowerCase()
  if (key === 'allowed-once' || key === 'allow_once' || key === 'allowed') {
    return { decision: 'allow_once' }
  }
  if (key === 'cancelled' || key === 'canceled') {
    return { decision: 'cancelled' }
  }
  // Both 'rejected' and 'unavailable' fail closed.
  return { decision: 'reject_once' }
}
