/**
 * Per-session ACP isolation for DSH native ModelSelect, `/model`, reasoningEffort, and read-only blocks.
 *
 * v0.3.1:
 * - Uses a STABLE per-session proxy directory so mounted `ModelSelect` & `/model` always see live engine
 *   and model/effort updates without losing subscriptions when a session swaps engines.
 * - Maps AGY dual-layer `baseModels` + per-model `thought_level` directly to DSH native `reasoning.efforts`.
 * - Non-ACP sessions pass straight through to the host directory untouched.
 */

export function buildDirectorySnapshot(binding, pending = null, error = null) {
  const useLayered = Boolean(binding?.hasConfigModel && Array.isArray(binding?.baseModels) && binding.baseModels.length > 0)
  const rawModels = useLayered
    ? binding.baseModels
    : (Array.isArray(binding?.models) ? binding.models : [])

  const currentModel = useLayered
    ? (binding.currentBaseModel || rawModels[0]?.id || binding?.presetId || 'default')
    : (binding?.currentModelId || rawModels[0]?.id || binding?.presetId || 'default')

  const items = rawModels.length > 0
    ? rawModels.map((m) => {
        const efforts = Array.isArray(m.efforts) && m.efforts.length > 0
          ? m.efforts.map((e) => ({ id: e.id, name: e.name || e.id }))
          : null
        return {
          id: m.id,
          name: m.name || m.id,
          ...(m.description ? { description: m.description } : {}),
          ...(efforts ? {
            reasoning: {
              efforts,
              ...(m.defaultEffort ? { defaultEffort: m.defaultEffort } : { defaultEffort: efforts[0].id }),
            },
          } : {}),
        }
      })
    : [{ id: currentModel, name: binding?.engineLabel || currentModel }]

  const currentEntry = items.find((i) => i.id === currentModel)
  const effectiveEffort = binding?.currentThoughtLevel
    && (!currentEntry?.reasoning?.efforts || currentEntry.reasoning.efforts.some((e) => e.id === binding.currentThoughtLevel))
    ? binding.currentThoughtLevel
    : currentEntry?.reasoning?.defaultEffort

  return {
    current: {
      provider: 'acp',
      model: currentModel,
      ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}),
    },
    routable: true,
    groups: [
      {
        id: 'acp',
        name: `${binding?.engineLabel || 'ACP'} (ACP)`,
        models: items,
      },
    ],
    failures: [],
    status: pending ? 'selecting' : 'ready',
    pending,
    error,
  }
}

function isAcpActiveForSession(sessionId, store) {
  const b = store.getBinding(sessionId)
  if (!b) return typeof sessionId === 'string' && sessionId.startsWith('fleet-acp-')
  if (b.activeEngine && b.activeEngine === 'dsh-native') return false
  return true
}

function createSessionProxyDirectory(sessionId, getHostDir, store, sdk) {
  let pending = null
  let error = null
  let hostDir = null
  let unsubHost = null
  let acpSnapshot = buildDirectorySnapshot(store.getBinding(sessionId), pending, error)
  const listeners = new Set()

  const emit = () => {
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  const ensureHostDir = () => {
    if (!hostDir) {
      hostDir = getHostDir(sessionId)
      if (hostDir?.store?.subscribe) {
        unsubHost = hostDir.store.subscribe(() => {
          if (!isAcpActiveForSession(sessionId, store)) emit()
        })
      }
    }
    return hostDir
  }

  const refreshAcpSnap = () => {
    acpSnapshot = buildDirectorySnapshot(store.getBinding(sessionId), pending, error)
    emit()
  }

  const unsubStore = store.subscribe(refreshAcpSnap)

  const snapshotStore = {
    getSnapshot() {
      if (isAcpActiveForSession(sessionId, store)) return acpSnapshot
      return ensureHostDir().store.getSnapshot()
    },
    subscribe(fn) {
      listeners.add(fn)
      if (!isAcpActiveForSession(sessionId, store)) ensureHostDir()
      return () => listeners.delete(fn)
    },
  }

  return {
    store: snapshotStore,
    async load() {
      if (!isAcpActiveForSession(sessionId, store)) {
        return ensureHostDir().load()
      }
      await store.refresh()
      refreshAcpSnap()
      return acpSnapshot
    },
    async select(selection) {
      if (!isAcpActiveForSession(sessionId, store)) {
        return ensureHostDir().select(selection)
      }
      const modelId = selection?.model
      const reasoningEffort = selection?.reasoningEffort
      if (!modelId && !reasoningEffort) return { ok: false, error: new Error('missing model id') }
      pending = selection
      error = null
      refreshAcpSnap()
      try {
        const res = await sdk.setAcpModel(sessionId, modelId, reasoningEffort)
        if (res?.binding) store.upsertBinding(res.binding)
        pending = null
        refreshAcpSnap()
        return { ok: true, value: undefined }
      } catch (err) {
        pending = null
        error = String(err?.message ?? err)
        refreshAcpSnap()
        return { ok: false, error: err }
      }
    },
    resetConnected() {
      if (!isAcpActiveForSession(sessionId, store)) {
        ensureHostDir().resetConnected?.()
      }
    },
    dispose() {
      unsubStore()
      try { unsubHost?.() } catch {}
      unsubHost = null
      listeners.clear()
    },
  }
}

export function installAcpModelBridge(ctx, store, sdk) {
  const disposers = []

  try {
    ctx.inject?.(['modelDirectories'], (scope) => {
      const resolver = scope.modelDirectories
      if (!resolver || typeof resolver.directoryFor !== 'function') return
      const originalDirectoryFor = resolver.directoryFor.bind(resolver)
      const cache = new Map()

      resolver.directoryFor = (sessionId) => {
        if (typeof sessionId === 'string' && sessionId) {
          let dir = cache.get(sessionId)
          if (!dir) {
            dir = createSessionProxyDirectory(sessionId, originalDirectoryFor, store, sdk)
            cache.set(sessionId, dir)
          }
          return dir
        }
        return originalDirectoryFor(sessionId)
      }

      scope.effect?.(() => () => {
        resolver.directoryFor = originalDirectoryFor
        for (const dir of cache.values()) dir.dispose()
        cache.clear()
      }, 'dsh-fleet: acp model bridge')
    })
  } catch {}

  // Sync read-only composer block via `ctx.conversation.blocks`
  try {
    ctx.inject?.(['conversation'], (scope) => {
      const blocks = scope.conversation?.blocks
      if (!blocks || typeof blocks.set !== 'function') return
      const lockedIds = new Set()

      const syncBlocks = () => {
        const snap = store.getSnapshot()
        const shouldLock = new Set()
        for (const [sid, b] of snap.bindings.entries()) {
          if (b?.readonly) shouldLock.add(sid)
        }
        for (const sid of shouldLock) {
          if (!lockedIds.has(sid)) {
            blocks.set(sid, { reason: '只读历史副本 · 点击上方「续聊」或「Fork」继续' })
            lockedIds.add(sid)
          }
        }
        for (const sid of [...lockedIds]) {
          if (!shouldLock.has(sid)) {
            blocks.set(sid, undefined)
            lockedIds.delete(sid)
          }
        }
      }

      syncBlocks()
      const unsub = store.subscribe(syncBlocks)
      scope.effect?.(() => () => {
        unsub()
        for (const sid of lockedIds) {
          try { blocks.set(sid, undefined) } catch {}
        }
        lockedIds.clear()
      }, 'dsh-fleet: acp readonly blocks')
    })
  } catch {}

  return () => {
    for (const d of disposers) {
      try { d() } catch {}
    }
  }
}
