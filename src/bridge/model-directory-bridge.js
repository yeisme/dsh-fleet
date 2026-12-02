/**
 * V22 Native DSH ModelDirectory Bridge.
 *
 * Wraps `ctx.modelDirectories.directoryFor(sessionId)` so both official DSH
 * `ModelSelect` and `/model` popup share a strictly isolated per-session model
 * directory:
 *  - ACP bridged sessions: hide all native DSH providers & other virtual
 *    providers; expose ONLY the active ACP session's single provider group with
 *    live models + official `reasoning: { defaultEffort, efforts }` mapped from
 *    `thoughtLevelOptions`. Intercepts `select()` to call `setBridgedAcpConfig`
 *    directly and NEVER calls `baseDirectory.select()` / `remote.session.selectModel`
 *    (which would pollute global `agentDefaultModel`).
 *  - Herdr bridged sessions: expose ONLY the `fleet-herdr` provider group; hide
 *    all native DSH and `acp-*` providers.
 *  - DSH native sessions: filter out all virtual Fleet providers (`acp-*`,
 *    `fleet-herdr` / `FLEET_LLM_PROVIDERS`) so native `模型 >` & `/model` stay
 *    100% pure.
 */
import {
  FLEET_LLM_PROVIDERS,
  fleetProviderDisplayInfo,
  resolveDefaultModelForBinding,
  resolveFleetProviderRoute,
} from '../../shared/contracts/mode-bridge.js'
import { getSharedFleetStore } from '../fleet/store-client.js'
import {
  extractRuntimeOptions,
  fetchBridgedAcpRuntime,
  getBridgePane,
  getBridgeSessionDescriptor,
  getRawBindingForSession,
  isAcpBridgeSession,
  isHerdrBridgeSession,
  setBridgedAcpConfig,
} from './fleet-bridge-store.js'

const VIRTUAL_PROVIDER_SET = new Set(FLEET_LLM_PROVIDERS)

function isVirtualFleetProviderId(providerId) {
  const id = String(providerId ?? '').trim().toLowerCase()
  if (!id) return false
  return VIRTUAL_PROVIDER_SET.has(id) || id.startsWith('acp-') || id === 'fleet-herdr'
}

function resolveSessionKind(sessionId, binding) {
  const engine = String(binding?.engine ?? binding?.engineType ?? '').trim().toLowerCase()
  if (engine === 'acp' || isAcpBridgeSession(sessionId)) return 'acp'
  if (engine === 'herdr' || isHerdrBridgeSession(sessionId)) return 'herdr'
  return 'dsh'
}

function buildReasoningFromRuntime(runtimeOpts) {
  const opts = Array.isArray(runtimeOpts?.thoughtLevelOptions) ? runtimeOpts.thoughtLevelOptions : []
  if (opts.length === 0) return undefined
  const efforts = opts.map((o) => ({
    id: String(o.value),
    name: String(o.label || o.value),
  }))
  const defaultEffort = runtimeOpts.currentThoughtLevel
    && efforts.some((e) => e.id === runtimeOpts.currentThoughtLevel)
    ? runtimeOpts.currentThoughtLevel
    : efforts[0].id
  return {
    defaultEffort,
    efforts,
  }
}

function toDirectoryError(res, fallbackMessage = '切换 ACP 模型配置失败') {
  const message = String(
    res?.message
    || res?.error?.message
    || (typeof res?.error === 'string' ? res.error : '')
    || res?.reason
    || fallbackMessage,
  )
  const code = String(res?.reason || res?.error?.code || 'acp_config_failed')
  return { code, message }
}

/**
 * Pure derivation of a session's `ModelDirectoryState` from the host's base
 * directory snapshot plus Fleet binding / live ACP runtime metadata.
 *
 * @param {object} baseState
 * @param {{ sessionId?: string, binding?: object | null, runtime?: object | null, overlay?: object | null }} [context]
 * @returns {object}
 */
export function deriveSessionModelDirectoryState(baseState, {
  sessionId = '',
  binding = null,
  runtime = null,
  overlay = null,
} = {}) {
  const base = baseState && typeof baseState === 'object'
    ? baseState
    : { current: null, routable: null, groups: [], failures: [], status: 'idle', pending: null, error: null }
  const baseGroups = Array.isArray(base.groups) ? base.groups : []
  const baseFailures = Array.isArray(base.failures) ? base.failures : []
  const kind = resolveSessionKind(sessionId, binding)

  if (kind === 'dsh') {
    const groups = baseGroups.filter((group) => group && !isVirtualFleetProviderId(group.id))
    const failures = baseFailures.filter((failure) => failure && !isVirtualFleetProviderId(failure.id))
    const current = base.current && isVirtualFleetProviderId(base.current.provider)
      ? null
      : (base.current ?? null)
    const routable = current
      ? groups.some((g) => g.id === current.provider && Array.isArray(g.models) && g.models.some((m) => m.id === current.model))
      : base.routable ?? null
    return {
      ...base,
      current,
      routable,
      groups,
      failures,
    }
  }

  if (kind === 'herdr') {
    const providerInfo = fleetProviderDisplayInfo('fleet-herdr')
    const existingGroup = baseGroups.find((group) => group && group.id === 'fleet-herdr') || null
    const fallbackDef = resolveDefaultModelForBinding({ ...(binding || {}), runtime: 'herdr', engine: 'herdr', sessionId })
    const fallbackModelId = (base.current?.provider === 'fleet-herdr' && base.current.model)
      ? base.current.model
      : fallbackDef.model
    const models = existingGroup && Array.isArray(existingGroup.models) && existingGroup.models.length > 0
      ? existingGroup.models
      : [{ id: fallbackModelId, name: binding?.title || fallbackModelId }]
    const groups = [{
      id: providerInfo.id,
      name: existingGroup?.name || providerInfo.name,
      models,
    }]
    const failures = baseFailures.filter((failure) => failure && failure.id === 'fleet-herdr')
    const currentModelId = (base.current?.provider === 'fleet-herdr' && base.current.model)
      ? base.current.model
      : models[0].id
    const current = { provider: providerInfo.id, model: currentModelId }
    const routable = models.some((m) => m.id === current.model)
    return {
      ...base,
      current,
      routable,
      groups,
      failures,
      status: base.status === 'idle' ? 'ready' : base.status,
    }
  }

  // kind === 'acp'
  const providerId = resolveFleetProviderRoute({
    ...(binding || {}),
    runtime: 'acp',
    engine: 'acp',
    sessionId,
  })
  const providerInfo = fleetProviderDisplayInfo(providerId)
  const effectiveRuntime = runtime ?? binding?.pane?.runtime ?? null
  const runtimeOpts = extractRuntimeOptions(effectiveRuntime)
  const reasoning = buildReasoningFromRuntime(runtimeOpts)

  const existingGroup = baseGroups.find((group) => group && group.id === providerId) || null
  let models = []
  if (runtimeOpts.modelOptions.length > 0) {
    models = runtimeOpts.modelOptions.map((opt) => ({
      id: opt.value,
      name: opt.label || opt.value,
      ...(opt.description ? { description: opt.description } : {}),
      ...(reasoning ? { reasoning } : {}),
    }))
  } else if (existingGroup && Array.isArray(existingGroup.models) && existingGroup.models.length > 0) {
    models = existingGroup.models.map((m) => ({
      ...m,
      ...(reasoning ? { reasoning } : {}),
    }))
  } else {
    const fallbackId = runtimeOpts.currentModelId
      || (base.current?.provider === providerId ? base.current.model : '')
      || resolveDefaultModelForBinding({ ...(binding || {}), runtime: 'acp', engine: 'acp', sessionId }, effectiveRuntime).model
    if (fallbackId) {
      models = [{
        id: fallbackId,
        name: runtimeOpts.currentModelLabel || fallbackId,
        ...(reasoning ? { reasoning } : {}),
      }]
    }
  }

  const groups = models.length > 0
    ? [{ id: providerInfo.id, name: providerInfo.name, models }]
    : []
  const failures = baseFailures.filter((failure) => failure && failure.id === providerId)

  const activeModelId = overlay?.current?.model
    || runtimeOpts.currentModelId
    || (base.current?.provider === providerId ? base.current.model : '')
    || models[0]?.id
    || ''

  const activeEffort = overlay?.current?.reasoningEffort
    ?? (runtimeOpts.currentThoughtLevel
      || (base.current?.provider === providerId ? base.current.reasoningEffort : undefined)
      || reasoning?.defaultEffort)

  const current = activeModelId
    ? {
        provider: providerInfo.id,
        model: activeModelId,
        ...(activeEffort ? { reasoningEffort: activeEffort } : {}),
      }
    : null

  const routable = current ? models.some((m) => m.id === current.model) : null
  const retainedEffort = activeEffort
    ? (reasoning?.efforts.find((e) => e.id === activeEffort)?.name ?? activeEffort)
    : undefined

  let status = models.length > 0 ? 'ready' : (base.status || 'ready')
  let pending = null
  let error = null

  if (overlay?.status === 'selecting') {
    status = 'selecting'
    pending = overlay.pending ?? null
    error = null
  } else if (overlay?.error) {
    status = 'error'
    pending = null
    error = overlay.error
  }

  return {
    ...base,
    current,
    ...(retainedEffort === undefined ? {} : { retainedEffort }),
    routable,
    groups,
    failures,
    status,
    pending,
    error,
  }
}

function createDerivedDirectory(baseDirectory, sessionId, deps) {
  const {
    getBinding,
    getPane,
    fetchRuntime,
    setAcpConfig,
    subscribeFleet,
  } = deps

  const listeners = new Set()
  let disposed = false
  let generation = 0
  let overlay = null
  let cachedState = null

  const readLiveInputs = () => {
    const binding = getBinding(sessionId)
    const pane = getPane(sessionId)
    const runtime = pane?.runtime ?? binding?.pane?.runtime ?? null
    return { binding, runtime }
  }

  const computeState = () => {
    const baseState = baseDirectory?.store?.getSnapshot?.() ?? null
    const { binding, runtime } = readLiveInputs()
    return deriveSessionModelDirectoryState(baseState, {
      sessionId,
      binding,
      runtime,
      overlay,
    })
  }

  cachedState = computeState()

  const emit = () => {
    if (disposed) return
    cachedState = computeState()
    for (const listener of listeners) {
      try { listener() } catch { /* isolate subscriber error */ }
    }
  }

  const unsubBase = typeof baseDirectory?.store?.subscribe === 'function'
    ? baseDirectory.store.subscribe(emit)
    : () => {}
  const unsubFleet = typeof subscribeFleet === 'function'
    ? subscribeFleet(emit)
    : () => {}

  const store = {
    getSnapshot() {
      return cachedState
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }

  const isAcpSession = () => {
    const { binding } = readLiveInputs()
    return resolveSessionKind(sessionId, binding) === 'acp'
  }

  const load = async () => {
    if (isAcpSession()) {
      try {
        await fetchRuntime(sessionId)
      } catch { /* keep cached runtime */ }
      emit()
      return store.getSnapshot()
    }
    if (typeof baseDirectory?.load === 'function') {
      await baseDirectory.load()
    }
    emit()
    return store.getSnapshot()
  }

  const select = async (selection) => {
    if (!isAcpSession()) {
      if (typeof baseDirectory?.select === 'function') {
        const res = await baseDirectory.select(selection)
        emit()
        return res
      }
      return { ok: true, value: undefined }
    }

    // ACP session: NEVER call baseDirectory.select() / remote.session.selectModel!
    const prev = store.getSnapshot().current
    const opGen = ++generation
    overlay = {
      status: 'selecting',
      pending: selection,
      error: null,
      current: prev,
    }
    emit()

    const { runtime } = readLiveInputs()
    const runtimeOpts = extractRuntimeOptions(runtime)
    const nextModel = typeof selection?.model === 'string' ? selection.model.trim() : ''
    const nextEffort = typeof selection?.reasoningEffort === 'string' ? selection.reasoningEffort.trim() : ''
    const prevModel = prev?.model || runtimeOpts.currentModelId || ''
    const prevEffort = prev?.reasoningEffort || runtimeOpts.currentThoughtLevel || ''

    const modelChanged = Boolean(nextModel && nextModel !== prevModel)
    const effortChanged = Boolean(nextEffort && nextEffort !== prevEffort)

    const payloads = []
    if (modelChanged) {
      payloads.push({ modelId: nextModel })
      if (effortChanged && runtimeOpts.thoughtLevelOptions.length > 0) {
        payloads.push({ thoughtLevel: nextEffort })
      }
    } else if (effortChanged) {
      payloads.push({ thoughtLevel: nextEffort })
    } else if (nextModel) {
      payloads.push({ modelId: nextModel })
    }

    try {
      for (const payload of payloads) {
        const res = await setAcpConfig(sessionId, payload)
        if (disposed || opGen !== generation) {
          return res && res.ok === false
            ? { ok: false, error: toDirectoryError(res) }
            : { ok: true, value: undefined }
        }
        if (!res || res.ok === false) {
          const err = toDirectoryError(res)
          overlay = {
            status: 'error',
            pending: null,
            error: `${err.code}: ${err.message}`,
            current: prev,
          }
          emit()
          return { ok: false, error: err }
        }
      }

      if (disposed || opGen !== generation) {
        return { ok: true, value: undefined }
      }

      overlay = {
        status: 'ready',
        pending: null,
        error: null,
        current: {
          provider: selection?.provider || prev?.provider || resolveFleetProviderRoute({ runtime: 'acp', sessionId }),
          model: nextModel || prevModel,
          ...(nextEffort ? { reasoningEffort: nextEffort } : (prevEffort ? { reasoningEffort: prevEffort } : {})),
        },
      }
      emit()
      return { ok: true, value: undefined }
    } catch (error) {
      const err = toDirectoryError({ message: error?.message || String(error) })
      if (!disposed && opGen === generation) {
        overlay = {
          status: 'error',
          pending: null,
          error: `${err.code}: ${err.message}`,
          current: prev,
        }
        emit()
      }
      return { ok: false, error: err }
    }
  }

  const resetConnected = () => {
    generation += 1
    overlay = null
    if (typeof baseDirectory?.resetConnected === 'function') {
      baseDirectory.resetConnected()
    }
    emit()
  }

  const dispose = () => {
    disposed = true
    listeners.clear()
    try { unsubBase() } catch { /* ignore */ }
    try { unsubFleet() } catch { /* ignore */ }
    if (typeof baseDirectory?.dispose === 'function') {
      baseDirectory.dispose()
    }
  }

  // Kick off background runtime fetch for ACP sessions if runtime isn't hydrated yet.
  if (isAcpSession()) {
    const { runtime } = readLiveInputs()
    if (!runtime) {
      Promise.resolve(fetchRuntime(sessionId))
        .then(() => emit())
        .catch(() => {})
    }
  }

  return {
    store,
    load,
    select,
    resetConnected,
    dispose,
  }
}

/**
 * Install the per-session ModelDirectory bridge on `ctx.modelDirectories`.
 * Returns a disposer that restores the original `directoryFor` method.
 *
 * @param {object} ctx
 * @param {object} [overrides] - optional dependency overrides for unit testing
 * @returns {() => void}
 */
export function installModelDirectoryBridge(ctx, overrides = {}) {
  if (!ctx || typeof ctx !== 'object') return () => {}

  const deps = {
    getBinding: overrides.getBinding ?? ((sid) => getRawBindingForSession(sid) ?? getBridgeSessionDescriptor(sid)),
    getPane: overrides.getPane ?? ((sid) => getBridgePane(sid)),
    fetchRuntime: overrides.fetchRuntime ?? ((sid) => fetchBridgedAcpRuntime(sid)),
    setAcpConfig: overrides.setAcpConfig ?? ((sid, payload) => setBridgedAcpConfig(sid, payload)),
    subscribeFleet: overrides.subscribeFleet ?? ((listener) => {
      try {
        return getSharedFleetStore().subscribe(listener)
      } catch {
        return () => {}
      }
    }),
  }

  const patchService = (modelDirectories) => {
    if (!modelDirectories || typeof modelDirectories.directoryFor !== 'function') {
      return () => {}
    }
    const originalDirectoryFor = modelDirectories.directoryFor
    const wrappedCache = new WeakMap()

    const bridgedDirectoryFor = function directoryFor(sessionId) {
      const baseDir = originalDirectoryFor.call(this, sessionId)
      if (!baseDir || typeof baseDir !== 'object') return baseDir
      let perSession = wrappedCache.get(baseDir)
      if (!perSession) {
        perSession = new Map()
        wrappedCache.set(baseDir, perSession)
      }
      const key = String(sessionId ?? '')
      if (perSession.has(key)) return perSession.get(key)
      const derived = createDerivedDirectory(baseDir, key, deps)
      perSession.set(key, derived)
      return derived
    }

    modelDirectories.directoryFor = bridgedDirectoryFor

    return () => {
      if (modelDirectories.directoryFor === bridgedDirectoryFor) {
        modelDirectories.directoryFor = originalDirectoryFor
      }
    }
  }

  if (typeof ctx.inject === 'function') {
    let restore = () => {}
    let disposed = false
    const injectDispose = ctx.inject(['modelDirectories'], (scope) => {
      if (disposed) return () => {}
      restore = patchService(scope?.modelDirectories)
      return () => {
        restore()
        restore = () => {}
      }
    })
    return () => {
      disposed = true
      try { restore() } catch { /* ignore */ }
      restore = () => {}
      if (typeof injectDispose === 'function') {
        try { injectDispose() } catch { /* ignore */ }
      }
    }
  }

  if (ctx.modelDirectories) {
    return patchService(ctx.modelDirectories)
  }

  return () => {}
}
