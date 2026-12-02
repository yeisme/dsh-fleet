/**
 * FleetBridgeLlmAdapter: DSH `LlmAdapter` registration for bridged Fleet runtimes
 * (`acp-claude`, `acp-codex`, `acp-opencode`, `acp-dsh`, `acp-custom`, `fleet-herdr`).
 *
 * Keeps DSH's global ModelSelect concise (active + representative entries, zero 86-model clutter),
 * resolves any active/discovered/arbitrary model ID immediately with `inputModalities: ['text', 'image']`
 * (eliminating DSH's "正在加载模型…" deadlock), and emits `llm/models-updated` on live discovery.
 */
import {
  FLEET_LLM_PROVIDERS,
  fleetProviderDisplayInfo,
} from '../../shared/contracts/mode-bridge.js'

const MAX_CATALOG_ENTRIES_PER_PROVIDER = 6
const DEFAULT_CONTEXT_WINDOW = 200_000
const DEFAULT_INPUT_MODALITIES = Object.freeze(['text', 'image'])

const REPRESENTATIVE_MODELS = Object.freeze({
  'acp-claude': Object.freeze([
    Object.freeze({
      id: 'claude/default',
      name: 'Claude Code Default',
      description: 'Active model configured by the Claude Code ACP session.',
    }),
  ]),
  'acp-codex': Object.freeze([
    Object.freeze({
      id: 'codex/default',
      name: 'Codex Default',
      description: 'Active model configured by the Codex ACP session.',
    }),
  ]),
  'acp-opencode': Object.freeze([
    Object.freeze({
      id: 'opencode/default',
      name: 'OpenCode Default',
      description: 'Active model configured by the OpenCode ACP session.',
    }),
  ]),
  'acp-dsh': Object.freeze([
    Object.freeze({
      id: 'dsh-acp/default',
      name: 'DSH ACP Default',
      description: 'Active model configured by the DSH ACP session.',
    }),
  ]),
  'acp-custom': Object.freeze([
    Object.freeze({
      id: 'acp/default',
      name: 'ACP Agent Default',
      description: 'Active model configured by the custom ACP session.',
    }),
  ]),
  'fleet-herdr': Object.freeze([
    Object.freeze({
      id: 'herdr/claude',
      name: 'Herdr · Claude Code',
      description: 'Bridged Claude Code session running in Herdr.',
    }),
    Object.freeze({
      id: 'herdr/codex',
      name: 'Herdr · Codex',
      description: 'Bridged Codex CLI session running in Herdr.',
    }),
    Object.freeze({
      id: 'herdr/agy',
      name: 'Herdr · AGY',
      description: 'Bridged Antigravity CLI session running in Herdr.',
    }),
    Object.freeze({
      id: 'herdr/pi',
      name: 'Herdr · Pi',
      description: 'Bridged Pi session running in Herdr.',
    }),
  ]),
})

function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function formatModelDisplayName(modelId) {
  const clean = text(modelId, 'default')
  const tail = clean.includes('/') ? clean.slice(clean.lastIndexOf('/') + 1) : clean
  return tail || clean
}

function normalizeReasoning(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rawEfforts = Array.isArray(raw.efforts) ? raw.efforts : []
  const efforts = []
  const seen = new Set()
  for (const item of rawEfforts) {
    const val = typeof item === 'string'
      ? text(item)
      : (item && typeof item === 'object' ? text(item.value ?? item.id ?? item.label) : '')
    if (!val || seen.has(val)) continue
    seen.add(val)
    efforts.push(val)
  }
  if (efforts.length === 0) return null
  const defaultEffort = text(raw.defaultEffort, efforts[0])
  return { defaultEffort, efforts }
}

function normalizeModelEntry(provider, item) {
  if (typeof item === 'string') {
    const id = text(item)
    if (!id) return null
    return {
      provider,
      id,
      name: formatModelDisplayName(id),
      inputModalities: [...DEFAULT_INPUT_MODALITIES],
    }
  }
  if (!item || typeof item !== 'object') return null
  const id = text(item.id ?? item.modelId ?? item.value)
  if (!id) return null
  const name = text(item.name ?? item.label, formatModelDisplayName(id))
  const description = text(item.description, '')
  const contextWindow = Number.isInteger(item.contextWindow) && item.contextWindow > 0
    ? item.contextWindow
    : (Number.isInteger(item.context?.contextWindow) && item.context.contextWindow > 0
      ? item.context.contextWindow
      : null)
  const modalities = Array.isArray(item.inputModalities) && item.inputModalities.length > 0
    ? [...item.inputModalities]
    : [...DEFAULT_INPUT_MODALITIES]
  const reasoning = normalizeReasoning(item.reasoning)
  return {
    provider,
    id,
    name,
    ...(description ? { description } : {}),
    inputModalities: modalities,
    ...(contextWindow ? { contextWindow } : {}),
    ...(reasoning ? { reasoning } : {}),
  }
}

function emitModelsUpdated(ctx, provider) {
  if (!ctx || !provider) return
  try {
    if (typeof ctx.events?.dispatch === 'function') {
      for (const listener of ctx.events.dispatch('emit', ['llm/models-updated', provider])) {
        try {
          const returned = listener('llm/models-updated', provider)
          if (returned != null && typeof returned.then === 'function') {
            void Promise.resolve(returned).catch(() => {})
          }
        } catch { /* isolate observer failure */ }
      }
      return
    }
    if (typeof ctx.emit === 'function') {
      ctx.emit('llm/models-updated', provider)
    }
  } catch { /* isolate notification failure */ }
}

/**
 * DSH `LlmAdapter` implementation for bridged ACP and Herdr sessions.
 */
export class FleetBridgeLlmAdapter {
  #ctx
  #providers
  #maxCatalogEntries
  /** @type {Map<string, Map<string, object>>} provider -> (modelId -> metadata) */
  #knownModels = new Map()
  /** @type {Map<string, string[]>} provider -> ordered active model IDs */
  #activeModelIds = new Map()
  /** @type {Map<string, string>} provider -> last emitted catalog signature */
  #catalogSignatures = new Map()

  constructor({ ctx = null, providers = FLEET_LLM_PROVIDERS, maxCatalogEntries = MAX_CATALOG_ENTRIES_PER_PROVIDER } = {}) {
    this.#ctx = ctx
    this.#providers = Array.isArray(providers) && providers.length > 0 ? [...providers] : [...FLEET_LLM_PROVIDERS]
    this.#maxCatalogEntries = Number.isInteger(maxCatalogEntries) && maxCatalogEntries >= 1
      ? maxCatalogEntries
      : MAX_CATALOG_ENTRIES_PER_PROVIDER

    for (const provider of this.#providers) {
      const map = new Map()
      const defaults = REPRESENTATIVE_MODELS[provider] ?? []
      for (const entry of defaults) {
        map.set(entry.id, {
          provider,
          id: entry.id,
          name: entry.name,
          description: entry.description,
          inputModalities: [...DEFAULT_INPUT_MODALITIES],
        })
      }
      this.#knownModels.set(provider, map)
      this.#activeModelIds.set(provider, [])
      this.#catalogSignatures.set(provider, this.#computeSignature(provider))
    }
  }

  get providers() {
    return [...this.#providers]
  }

  /**
   * Update the context reference (e.g. if attached lazily).
   */
  setContext(ctx) {
    this.#ctx = ctx ?? null
  }

  /**
   * Record models discovered from an active ACP session (keeping catalog concise while
   * preserving full metadata for `resolveModel`) and emit `llm/models-updated` when changed.
   *
   * @param {string} provider
   * @param {Array<object | string>} [models]
   * @param {{ activeModelId?: string | null }} [opts]
   * @returns {boolean} whether the advertised catalog changed
   */
  noteDiscoveredModels(provider, models = [], { activeModelId = null } = {}) {
    const cleanProvider = text(provider)
    if (!cleanProvider) return false
    let known = this.#knownModels.get(cleanProvider)
    if (!known) {
      known = new Map()
      this.#knownModels.set(cleanProvider, known)
    }

    const list = Array.isArray(models) ? models : []
    for (const raw of list) {
      const normalized = normalizeModelEntry(cleanProvider, raw)
      if (!normalized) continue
      const existing = known.get(normalized.id)
      known.set(normalized.id, { ...(existing ?? {}), ...normalized })
    }

    const cleanActive = text(activeModelId)
    if (cleanActive) {
      if (!known.has(cleanActive)) {
        known.set(cleanActive, {
          provider: cleanProvider,
          id: cleanActive,
          name: formatModelDisplayName(cleanActive),
          inputModalities: [...DEFAULT_INPUT_MODALITIES],
        })
      }
      const activeList = this.#activeModelIds.get(cleanProvider) ?? []
      const nextActive = [cleanActive, ...activeList.filter((id) => id !== cleanActive)].slice(0, this.#maxCatalogEntries)
      this.#activeModelIds.set(cleanProvider, nextActive)
    }

    const nextSig = this.#computeSignature(cleanProvider)
    const prevSig = this.#catalogSignatures.get(cleanProvider)
    if (nextSig !== prevSig) {
      this.#catalogSignatures.set(cleanProvider, nextSig)
      emitModelsUpdated(this.#ctx, cleanProvider)
      return true
    }
    return false
  }

  /**
   * Record one active model selected on a bridged session so `listModels(provider)`
   * includes it immediately for `sessionController.selectModel` validation.
   */
  noteActiveModel(provider, modelId, meta = {}) {
    const cleanId = text(modelId)
    if (!cleanId) return false
    return this.noteDiscoveredModels(
      provider,
      [{ id: cleanId, ...(meta && typeof meta === 'object' ? meta : {}) }],
      { activeModelId: cleanId },
    )
  }

  providerInfo(provider) {
    return fleetProviderDisplayInfo(provider)
  }

  providerRetryPolicy(_provider) {
    return undefined
  }

  imageRequestPricing(_provider, _model) {
    return undefined
  }

  imageRequestTarget(_provider, _model, image) {
    return {
      width: image?.width ?? 0,
      height: image?.height ?? 0,
      maxBytes: image?.bytes ?? 0,
    }
  }

  async listModels(provider) {
    const cleanProvider = text(provider)
    if (!cleanProvider) return []
    const entries = this.#buildCatalogEntries(cleanProvider)
    return entries.map((entry) => ({
      provider: cleanProvider,
      id: entry.id,
      name: entry.name,
      ...(entry.description ? { description: entry.description } : {}),
      inputModalities: [...(entry.inputModalities ?? DEFAULT_INPUT_MODALITIES)],
      ...(entry.reasoning
        ? { reasoning: { defaultEffort: entry.reasoning.defaultEffort, efforts: [...entry.reasoning.efforts] } }
        : {}),
    }))
  }

  async resolveModel(provider, model, _signal) {
    const cleanProvider = text(provider, 'fleet-herdr')
    const cleanModel = text(model, 'default')
    const known = this.#knownModels.get(cleanProvider)?.get(cleanModel) ?? null
    const contextWindow = known?.contextWindow ?? DEFAULT_CONTEXT_WINDOW
    return {
      provider: cleanProvider,
      id: cleanModel,
      name: known?.name || formatModelDisplayName(cleanModel),
      ...(known?.description ? { description: known.description } : {}),
      inputModalities: [...(known?.inputModalities ?? DEFAULT_INPUT_MODALITIES)],
      ...(known?.reasoning
        ? { reasoning: { defaultEffort: known.reasoning.defaultEffort, efforts: [...known.reasoning.efforts] } }
        : {}),
      context: { contextWindow },
    }
  }

  async prepareCall(provider, model, signal) {
    const resolved = await this.resolveModel(provider, model, signal)
    return {
      model: resolved,
      stream: (options) => this.stream(options),
    }
  }

  // eslint-disable-next-line require-yield
  async *stream(options = {}) {
    const provider = text(options?.provider, 'fleet-bridge')
    const model = text(options?.model, 'unknown')
    throw new Error(
      `FleetBridgeLlmAdapter.stream() cannot be called directly for "${provider}/${model}"; bridged sessions execute via FleetBridgedAgent.`,
    )
  }

  #buildCatalogEntries(provider) {
    const known = this.#knownModels.get(provider) ?? new Map()
    const activeIds = this.#activeModelIds.get(provider) ?? []
    const defaults = REPRESENTATIVE_MODELS[provider] ?? []
    const out = []
    const seen = new Set()

    // 1. Active session models first so DSH ModelSelect & selectModel always recognize them.
    for (const id of activeIds) {
      if (out.length >= this.#maxCatalogEntries) break
      if (seen.has(id)) continue
      const entry = known.get(id)
      if (!entry) continue
      seen.add(id)
      out.push(entry)
    }

    // 2. Concise representative defaults for this provider.
    for (const entry of defaults) {
      if (out.length >= this.#maxCatalogEntries) break
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      out.push(known.get(entry.id) ?? {
        provider,
        id: entry.id,
        name: entry.name,
        description: entry.description,
        inputModalities: [...DEFAULT_INPUT_MODALITIES],
      })
    }

    // 3. If still empty (custom provider), include up to maxCatalogEntries known models.
    if (out.length === 0) {
      for (const entry of known.values()) {
        if (out.length >= this.#maxCatalogEntries) break
        if (seen.has(entry.id)) continue
        seen.add(entry.id)
        out.push(entry)
      }
    }

    return out
  }

  #computeSignature(provider) {
    return this.#buildCatalogEntries(provider)
      .map((entry) => `${entry.id}:${entry.name}:${entry.reasoning ? `${entry.reasoning.defaultEffort}/${entry.reasoning.efforts.join(',')}` : ''}`)
      .join('|')
  }
}

/**
 * Defensively register `FleetBridgeLlmAdapter` on `ctx.llm` for any unregistered Fleet routes.
 * Safe in unit tests without `ctx.llm` and idempotent when routes are already registered.
 *
 * @param {object | null} ctx
 * @param {{ llm?: object | null, adapter?: FleetBridgeLlmAdapter, providers?: readonly string[], logger?: object }} [opts]
 * @returns {{ adapter: FleetBridgeLlmAdapter, registeredProviders: string[], dispose: () => void }}
 */
export function registerFleetBridgeLlmAdapter(ctx, {
  llm = null,
  adapter = null,
  providers = FLEET_LLM_PROVIDERS,
  logger = null,
} = {}) {
  const effectiveLlm = llm ?? ctx?.llm ?? null
  const instance = adapter ?? new FleetBridgeLlmAdapter({ ctx, providers })
  if (ctx) instance.setContext(ctx)

  if (!effectiveLlm || typeof effectiveLlm.registerAdapter !== 'function') {
    return {
      adapter: instance,
      registeredProviders: [],
      dispose() {},
    }
  }

  const existingIds = new Set()
  try {
    const listed = typeof effectiveLlm.listProviders === 'function' ? effectiveLlm.listProviders() : []
    if (Array.isArray(listed)) {
      for (const item of listed) {
        if (typeof item?.id === 'string' && item.id) existingIds.add(item.id)
      }
    }
  } catch { /* ignore listProviders error */ }

  const candidateProviders = [...providers].filter((p) => typeof p === 'string' && p.trim() !== '' && !existingIds.has(p))
  if (candidateProviders.length === 0) {
    return {
      adapter: instance,
      registeredProviders: [],
      dispose() {},
    }
  }

  let unregister = null
  let registeredProviders = []
  try {
    unregister = effectiveLlm.registerAdapter(candidateProviders, instance)
    registeredProviders = candidateProviders
  } catch (error) {
    // Fallback: try registering remaining routes one-by-one if one collided concurrently.
    const disposers = []
    for (const provider of candidateProviders) {
      try {
        const d = effectiveLlm.registerAdapter([provider], instance)
        if (typeof d === 'function') disposers.push(d)
        registeredProviders.push(provider)
      } catch (innerError) {
        logger?.debug?.('fleet-llm-adapter: skipped route %s (%s)', provider, String(innerError?.message ?? innerError))
      }
    }
    if (disposers.length > 0) {
      unregister = () => {
        for (const d of disposers) {
          try { d() } catch { /* ignore */ }
        }
      }
    } else {
      logger?.warn?.('fleet-llm-adapter: failed to register routes: %s', String(error?.message ?? error))
    }
  }

  let disposed = false
  return {
    adapter: instance,
    registeredProviders,
    dispose() {
      if (disposed) return
      disposed = true
      try { unregister?.() } catch { /* ignore dispose failure */ }
      unregister = null
    },
  }
}
